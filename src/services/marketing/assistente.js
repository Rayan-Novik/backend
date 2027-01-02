// Assistente de voz da Gestão SaaS (app do dono): "Íris" chama o Claude e "Atlas" chama o Antigravity.
// O pedido vira uma rodada tipo 'assistente' que o programa do vendedor IA (no computador do dono) executa.
// Ações que saem para fora (responder cliente, publicar post) ficam em MKT_ASSISTENTE_ACOES esperando
// o dono confirmar no celular; só depois o programa executa o comando exato que a IA propôs.
import crypto from 'node:crypto';
import sharedPrisma from '../../config/prisma.js';
import { comTrava, lerLista, lerRodadas, pedirRodada, statusRunner, CHAVE_RODADAS, lerFila } from './vendasIA.js';

const prisma = sharedPrisma;
export const CHAVE_ACOES = 'MKT_ASSISTENTE_ACOES';
export const NOMES_AGENTE = { claude: 'Íris', antigravity: 'Atlas' };
const MAX_ACOES = 60;

const sem = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// "Íris, quantos leads..." → { agente: 'claude', texto: 'quantos leads...' }
export const lerChamado = (frase, padrao = 'claude') => {
    const original = String(frase || '').trim();
    const m = sem(original).match(/^\s*(?:(?:ei|oi|ok|ola|hey)[\s,]+)?(iris|atlas)\b[\s,.!:;-]*/);
    if (!m) return { agente: padrao, texto: original, chamou: false };
    return { agente: m[1] === 'atlas' ? 'antigravity' : 'claude', texto: original.slice(m[0].length).trim(), chamou: true };
};

export const pedirAoAssistente = async ({ frase, agentePadrao, quem }) => {
    const { agente, texto } = lerChamado(frase, agentePadrao);
    const nome = NOMES_AGENTE[agente];
    if (!texto || texto.length < 2) { const e = new Error(`Não entendi o pedido. Fale "${nome}" e depois o que precisa.`); e.status = 400; throw e; }
    const runner = await statusRunner();
    if (!runner.ligado) { const e = new Error('O computador com o programa da IA está desligado. Ligue o programa do vendedor IA e tente de novo.'); e.status = 409; throw e; }
    if (!runner.agentes.includes(agente)) { const e = new Error(`${nome} não está instalado no computador do programa.`); e.status = 409; throw e; }
    if (!runner.tipos.includes('assistente')) { const e = new Error('O programa do vendedor IA está numa versão antiga. Feche e abra de novo no computador.'); e.status = 409; throw e; }
    return pedirRodada({ agente, tipo: 'assistente', quem, tarefa: texto.slice(0, 1500), extra: { nome_chamado: nome } });
};

// Resposta curta para falar: a IA termina com "RESPOSTA: ..."
export const respostaFalada = (saida) => {
    const t = String(saida || '');
    const i = t.lastIndexOf('RESPOSTA:');
    const trecho = (i >= 0 ? t.slice(i + 9) : t.split(/\n\s*\n/).filter((p) => p.trim()).pop() || '').trim();
    return trecho.replace(/[*_#`>]/g, '').replace(/\s+/g, ' ').slice(0, 700);
};

export const verPedido = async (id) => {
    const r = (await lerRodadas()).find((x) => x.id === id && x.tipo === 'assistente');
    if (!r) return null;
    const acoes = (await lerLista(CHAVE_ACOES)).filter((a) => a.id_rodada === id);
    return {
        id: r.id, agente: r.agente, nome: NOMES_AGENTE[r.agente] || r.agente, pedido: r.tarefa, status: r.status,
        pedido_em: r.pedido_em, terminou_em: r.terminou_em || null,
        resposta: r.status === 'CONCLUIDA' ? respostaFalada(r.saida) : null,
        erro: r.erro || null, relatorio: r.status === 'CONCLUIDA' ? (r.saida || null) : null, acoes,
    };
};

export const listarPedidos = async () => {
    const rodadas = (await lerRodadas()).filter((r) => r.tipo === 'assistente').slice(-15).reverse();
    const acoes = await lerLista(CHAVE_ACOES);
    return rodadas.map((r) => ({
        id: r.id, nome: NOMES_AGENTE[r.agente] || r.agente, pedido: r.tarefa, status: r.status, pedido_em: r.pedido_em,
        resposta: r.status === 'CONCLUIDA' ? respostaFalada(r.saida) : null, erro: r.erro || null,
        agente: r.agente, reenviada_em: r.reenviada_em || null,
        acoes: acoes.filter((a) => a.id_rodada === r.id),
    }));
};

export const lerAcoes = () => lerLista(CHAVE_ACOES);

export const decidirAcao = (id, { confirmar, quem }) => comTrava(CHAVE_ACOES, (lista) => {
    const i = lista.findIndex((a) => a.id === id);
    if (i < 0) throw Object.assign(new Error('Ação não encontrada.'), { status: 404 });
    if (lista[i].status !== 'AGUARDANDO') throw Object.assign(new Error('Essa ação já foi decidida.'), { status: 409 });
    const novo = { ...lista[i], status: confirmar ? 'CONFIRMADA' : 'CANCELADA', decidido_por: quem || 'Dono', decidido_em: new Date().toISOString() };
    const copia = [...lista]; copia[i] = novo;
    return { lista: copia.slice(-MAX_ACOES), retorno: novo };
});

// Avisos para o celular: o que chegou depois de "desde"
export const avisosDesde = async (desde) => {
    const d = desde ? new Date(desde) : new Date(Date.now() - 5 * 60000);
    const limite = Number.isNaN(d.getTime()) ? new Date(Date.now() - 5 * 60000) : d;
    const [mensagens, fila, rodadas, acoes, rascunhos] = await Promise.all([
        prisma.mkt_contatos.findMany({ where: { ultima_mensagem_em: { gt: limite }, nao_lidas: { gt: 0 } }, select: { id: true, nome: true, telefone: true, setor: true, ultima_mensagem: true, nao_lidas: true }, take: 10, orderBy: { ultima_mensagem_em: 'desc' } }),
        lerFila(),
        lerRodadas(),
        lerLista(CHAVE_ACOES),
        prisma.mkt_posts.count({ where: { status: 'RASCUNHO', origem: { in: ['claude', 'antigravity'] } } }),
    ]);
    const depois = (iso) => iso && new Date(iso) > limite;
    return {
        agora: new Date().toISOString(),
        mensagens,
        respostas_ia: fila.filter((f) => f.status === 'AGUARDANDO' && depois(f.criado_em)).length,
        respostas_ia_total: fila.filter((f) => f.status === 'AGUARDANDO').length,
        rodadas: rodadas.filter((r) => r.tipo !== 'assistente' && ['CONCLUIDA', 'ERRO'].includes(r.status) && depois(r.terminou_em))
            .map((r) => ({ id: r.id, tipo: r.tipo, status: r.status, erro: r.erro || null })),
        acoes_aguardando: acoes.filter((a) => a.status === 'AGUARDANDO').length,
        posts_rascunho_ia: rascunhos,
    };
};

export const novoIdAcao = () => crypto.randomUUID();
export { CHAVE_RODADAS };
