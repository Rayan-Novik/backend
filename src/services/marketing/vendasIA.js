// =============================================================================
// Vendedores IA do Marketing (Claude e Antigravity pelo Motor de skills)
// Sem tabela nova: usa a SiteConfig (loja 1), como os Anúncios.
//   MKT_CONVERSA_<id_contato> -> últimas 200 mensagens do WhatsApp de marketing
//   MKT_IA_FILA               -> respostas escritas pela IA esperando o dono aprovar
// A IA nunca envia sozinha: o dono aprova no painel e só então o backend envia.
// O Motor de skills grava na mesma SiteConfig; as duas pontas travam a linha
// (SELECT ... FOR UPDATE) antes de mexer, para não perder alterações.
// =============================================================================
import crypto from 'node:crypto';
import sharedPrisma from '../../config/prisma.js';

const prisma = sharedPrisma;
const MASTER = 1;
export const CHAVE_FILA = 'MKT_IA_FILA';
export const chaveConversa = (idContato) => `MKT_CONVERSA_${idContato}`;
const MAX_MENSAGENS = 200;
const MAX_FILA = 500;

const paraObjeto = (v) => {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string') { try { return JSON.parse(v); } catch (_) { return null; } }
    return v;
};

// Lê a linha travada, aplica `mudar` e grava. `mudar` recebe a lista e devolve a nova.
export const comTrava = async (chave, mudar) => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT IGNORE INTO SiteConfig (id_tenant, chave, valor) VALUES (${MASTER}, ${chave}, CAST('[]' AS JSON))`;
    const [linha] = await tx.$queryRaw`SELECT valor FROM SiteConfig WHERE chave = ${chave} FOR UPDATE`;
    const atual = paraObjeto(linha?.valor);
    const lista = Array.isArray(atual) ? atual : [];
    const resultado = await mudar(lista);
    const nova = resultado?.lista ?? resultado;
    await tx.$executeRaw`UPDATE SiteConfig SET valor = CAST(${JSON.stringify(nova)} AS JSON) WHERE chave = ${chave}`;
    return resultado?.retorno ?? nova;
}, { timeout: 15000 });

export const lerLista = async (chave) => {
    const row = await prisma.siteConfig.findUnique({ where: { chave } });
    const v = paraObjeto(row?.valor);
    return Array.isArray(v) ? v : [];
};

// ---------------------------------------------------------------- Conversas
export const registrarMensagem = async (idContato, { direcao, texto, autor = null, tipo = 'texto', midia = null }) => {
    if (!idContato || !texto) return;
    const msg = { id: crypto.randomUUID(), direcao, texto: String(texto).slice(0, 4000), autor, tipo, em: new Date().toISOString(), ...(midia ? { midia } : {}) };
    try {
        await comTrava(chaveConversa(idContato), (lista) => [...lista, msg].slice(-MAX_MENSAGENS));
    } catch (e) {
        console.error('[Marketing IA] não guardei a mensagem:', e.message);
    }
};

export const lerConversa = (idContato) => lerLista(chaveConversa(idContato));

// Troca o texto da mensagem de um áudio depois de transcrever de novo
export const atualizarTextoMidia = (idContato, chaveMidia, texto) => comTrava(chaveConversa(idContato), (lista) =>
    lista.map((m) => (m.midia?.chave === chaveMidia ? { ...m, texto: String(texto).slice(0, 4000), midia: { ...m.midia, transcrito: true } } : m)));

// ---------------------------------------------------------------- Fila de aprovação
export const lerFila = () => lerLista(CHAVE_FILA);

export const criarRascunho = ({ id_contato, telefone, texto, autor }) => comTrava(CHAVE_FILA, (lista) => {
    const item = { id: crypto.randomUUID(), id_contato, telefone, texto: String(texto).slice(0, 4000), autor: autor || 'ia', status: 'AGUARDANDO', criado_em: new Date().toISOString() };
    return { lista: [...lista, item].slice(-MAX_FILA), retorno: item };
});

// Aprova (com texto editado opcional) ou recusa. Devolve o item atualizado.
export const decidirRascunho = (id, { aprovar, texto, quem }) => comTrava(CHAVE_FILA, (lista) => {
    const i = lista.findIndex((x) => x.id === id);
    if (i < 0) throw Object.assign(new Error('Rascunho não encontrado.'), { status: 404 });
    if (lista[i].status !== 'AGUARDANDO') throw Object.assign(new Error('Esse rascunho já foi decidido.'), { status: 409 });
    const item = {
        ...lista[i],
        texto: aprovar && texto ? String(texto).slice(0, 4000) : lista[i].texto,
        editado: !!(aprovar && texto && texto !== lista[i].texto),
        status: aprovar ? 'APROVADA' : 'RECUSADA',
        decidido_por: quem || null,
        decidido_em: new Date().toISOString(),
    };
    const nova = [...lista];
    nova[i] = item;
    return { lista: nova, retorno: item };
});

// Pega a próxima aprovada (marca ENVIANDO) para o worker enviar
export const pegarProximaAprovada = () => comTrava(CHAVE_FILA, (lista) => {
    const i = lista.findIndex((x) => x.status === 'APROVADA');
    if (i < 0) return { lista, retorno: null };
    const nova = [...lista];
    nova[i] = { ...nova[i], status: 'ENVIANDO' };
    return { lista: nova, retorno: nova[i] };
});

export const concluirEnvio = (id, { ok, erro }) => comTrava(CHAVE_FILA, (lista) => lista.map((x) => (x.id === id
    ? { ...x, status: ok ? 'ENVIADA' : 'ERRO', erro: ok ? null : String(erro || '').slice(0, 250), enviado_em: new Date().toISOString() }
    : x)));

// ---------------------------------------------------------------- Rodadas do vendedor IA (botão no painel)
// O painel pede uma rodada; o programa "vendedor-ia" do Motor de skills, rodando no computador
// do dono, pega o pedido, executa o Claude Code ou o Antigravity com a skill vendas e grava o resultado.
export const CHAVE_RODADAS = 'MKT_IA_RODADAS';
export const CHAVE_RUNNER = 'MKT_IA_RUNNER';
export const AGENTES = ['claude', 'antigravity'];

export const lerRodadas = () => lerLista(CHAVE_RODADAS);

const TIPOS_RODADA = ['vendas', 'posts', 'assistente'];
// Vendas e posts: uma rodada por vez. Pedido do assistente de voz entra na fila mesmo com outra rodada
// rodando (o programa atende o assistente primeiro), mas só um pedido de voz por vez.
export const pedirRodada = ({ agente, tarefa, quem, tipo = 'vendas', extra = {} }) => comTrava(CHAVE_RODADAS, (lista) => {
    const t = TIPOS_RODADA.includes(tipo) ? tipo : 'vendas';
    const abertas = lista.filter((r) => ['PENDENTE', 'RODANDO'].includes(r.status));
    const bloqueia = t === 'assistente' ? abertas.some((r) => r.tipo === 'assistente') : abertas.some((r) => r.tipo !== 'assistente');
    if (bloqueia) {
        const e = new Error(t === 'assistente' ? 'Ainda estou terminando o pedido anterior. Tente de novo em instantes.' : 'Já tem uma rodada esperando ou em andamento. Aguarde ela terminar.');
        e.status = 409;
        throw e;
    }
    const item = { id: crypto.randomUUID(), agente, tipo: t, tarefa: tarefa || null, status: 'PENDENTE', pedido_por: quem || null, pedido_em: new Date().toISOString(), ...extra };
    return { lista: [...lista, item].slice(-50), retorno: item };
});

export const cancelarRodada = (id) => comTrava(CHAVE_RODADAS, (lista) => {
    const r = lista.find((x) => x.id === id);
    if (!r) { const e = new Error('Rodada não encontrada.'); e.status = 404; throw e; }
    if (r.status !== 'PENDENTE') { const e = new Error('Só dá para cancelar a rodada que ainda não começou.'); e.status = 409; throw e; }
    const novo = { ...r, status: 'CANCELADA', terminou_em: new Date().toISOString() };
    return { lista: lista.map((x) => (x.id === id ? novo : x)), retorno: novo };
});

// Reenvia uma rodada que deu erro: cria outra igual (pode trocar a IA), respeitando a fila
export const reenviarRodada = (id, { quem, agente } = {}) => comTrava(CHAVE_RODADAS, (lista) => {
    const r = lista.find((x) => x.id === id);
    if (!r) { const e = new Error('Rodada não encontrada.'); e.status = 404; throw e; }
    if (!['ERRO', 'CANCELADA'].includes(r.status)) { const e = new Error('Só dá para reenviar a rodada que deu erro ou foi cancelada.'); e.status = 409; throw e; }
    const abertas = lista.filter((x) => ['PENDENTE', 'RODANDO'].includes(x.status));
    const assistente = r.tipo === 'assistente';
    if (assistente ? abertas.some((x) => x.tipo === 'assistente') : abertas.some((x) => x.tipo !== 'assistente')) {
        const e = new Error('Já tem uma rodada esperando ou em andamento. Tente de novo quando ela terminar.'); e.status = 409; throw e;
    }
    const { id: _i, status: _s, saida: _o, erro: _e, comecou_em: _c, terminou_em: _t, computador: _p, pedido_em: _pe, pedido_por: _pp, reenviada_em: _r, ...resto } = r;
    const item = { ...resto, id: crypto.randomUUID(), agente: AGENTES.includes(agente) ? agente : r.agente, status: 'PENDENTE', pedido_por: quem || r.pedido_por || null, pedido_em: new Date().toISOString(), reenvio_de: r.id };
    const nova = lista.map((x) => (x.id === id ? { ...x, reenviada_em: item.pedido_em } : x));
    return { lista: [...nova, item].slice(-50), retorno: item };
});

export const statusRunner = async () => {
    const row = await prisma.siteConfig.findUnique({ where: { chave: CHAVE_RUNNER } });
    const v = paraObjeto(row?.valor) || {};
    const visto = v.visto_em ? new Date(v.visto_em) : null;
    return { ligado: !!visto && Date.now() - visto.getTime() < 60000, visto_em: v.visto_em || null, agentes: Array.isArray(v.agentes) ? v.agentes : [], computador: v.computador || null, tipos: Array.isArray(v.tipos) ? v.tipos : ['vendas'] };
};
