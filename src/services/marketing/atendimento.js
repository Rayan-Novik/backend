// =============================================================================
// Atendimento por setores do WhatsApp de marketing (canal / CRM da Azun)
// Quem escreve recebe o menu do bot (Comercial, Suporte, Financeiro, Revenda),
// escolhe um número e cai na fila do setor. O dono atende pelo painel; a IA
// (skill vendas) só enxerga os setores marcados "IA pode ver".
// Configuração na SiteConfig MKT_ATENDIMENTO_CONFIG (loja 1).
// Situações do contato (mkt_contatos.atendimento):
//   ENCERRADO -> sem conversa aberta (a próxima mensagem abre o menu)
//   MENU      -> o bot mandou o menu e espera a escolha
//   AGUARDANDO-> no setor, esperando alguém assumir
//   EM_ATENDIMENTO -> alguém (dono, equipe ou IA) está respondendo
// =============================================================================
import sharedPrisma from '../../config/prisma.js';
import { registrarMensagem, pedirRodada, statusRunner, AGENTES } from './vendasIA.js';

const prisma = sharedPrisma;
const CHAVE = 'MKT_ATENDIMENTO_CONFIG';
const MASTER = 1;
const DIAS_CAMPANHA = 7;

export const SETOR_IDS = ['COMERCIAL', 'SUPORTE', 'FINANCEIRO', 'REVENDA'];
export const SITUACOES = ['ENCERRADO', 'MENU', 'AGUARDANDO', 'EM_ATENDIMENTO'];

export const CONFIG_PADRAO = {
    bot_ativo: true,
    saudacao: 'Olá! Aqui é a Azun. Para te atender mais rápido, escolha uma opção:',
    rodape_menu: 'Responda só com o número.',
    nao_entendi: 'Não entendi. Responda só com o número da opção:',
    campanha_direto_comercial: true,
    encerramento: 'Atendimento encerrado. Se precisar de algo, é só mandar uma mensagem.',
    // IA automática: roda o vendedor IA sozinha quando chega mensagem num setor liberado
    ia_automatica: false,
    ia_agente: 'claude',
    ia_espera_s: 45,
    setores: [
        { id: 'COMERCIAL', nome: 'Comercial', descricao: 'Conhecer a Azun, planos e preços', ativo: true, ia: true, funil: true, ia_envia: false, mensagem: 'Certo! Já vou te passar para o comercial. Me conta: qual é o seu tipo de negócio?' },
        { id: 'SUPORTE', nome: 'Suporte', descricao: 'Ajuda com o sistema', ativo: true, ia: false, funil: false, ia_envia: false, mensagem: 'Certo! O suporte já vai falar com você. Se puder, descreva o problema e mande um print da tela.' },
        { id: 'FINANCEIRO', nome: 'Financeiro', descricao: 'Faturas, boletos e pagamentos', ativo: true, ia: false, funil: false, ia_envia: false, mensagem: 'Certo! O financeiro já vai falar com você. Me diga o nome da sua loja, por favor.' },
        { id: 'REVENDA', nome: 'Revenda', descricao: 'Quero revender a Azun', ativo: true, ia: false, funil: true, ia_envia: false, mensagem: 'Que bom! A equipe de revenda já vai falar com você. De qual cidade você é?' },
    ],
};

const texto = (v, max, padrao = '') => (typeof v === 'string' ? v.trim().slice(0, max) : padrao);
const bool = (v, padrao) => (typeof v === 'boolean' ? v : padrao);

// Junta o que está salvo com o padrão (setor novo no padrão aparece sozinho)
const mesclar = (salvo = {}) => {
    const porId = Object.fromEntries((Array.isArray(salvo.setores) ? salvo.setores : []).map((s) => [s.id, s]));
    return {
        bot_ativo: bool(salvo.bot_ativo, CONFIG_PADRAO.bot_ativo),
        saudacao: texto(salvo.saudacao, 500) || CONFIG_PADRAO.saudacao,
        rodape_menu: texto(salvo.rodape_menu, 200) || CONFIG_PADRAO.rodape_menu,
        nao_entendi: texto(salvo.nao_entendi, 300) || CONFIG_PADRAO.nao_entendi,
        campanha_direto_comercial: bool(salvo.campanha_direto_comercial, CONFIG_PADRAO.campanha_direto_comercial),
        encerramento: texto(salvo.encerramento, 500, CONFIG_PADRAO.encerramento),
        ia_automatica: bool(salvo.ia_automatica, CONFIG_PADRAO.ia_automatica),
        ia_agente: AGENTES.includes(salvo.ia_agente) ? salvo.ia_agente : CONFIG_PADRAO.ia_agente,
        ia_espera_s: Math.min(600, Math.max(15, Number(salvo.ia_espera_s) || CONFIG_PADRAO.ia_espera_s)),
        setores: CONFIG_PADRAO.setores.map((p) => {
            const s = porId[p.id] || {};
            return {
                id: p.id,
                nome: texto(s.nome, 40) || p.nome,
                descricao: texto(s.descricao, 120, p.descricao),
                mensagem: texto(s.mensagem, 500, p.mensagem),
                ativo: bool(s.ativo, p.ativo),
                ia: bool(s.ia, p.ia),
                funil: bool(s.funil, p.funil),
                // Só envia sem aprovação se a IA puder ver o setor
                ia_envia: bool(s.ia_envia, p.ia_envia) && bool(s.ia, p.ia) && bool(s.ativo, p.ativo),
            };
        }),
    };
};

export const lerConfigAtendimento = async () => {
    const row = await prisma.siteConfig.findUnique({ where: { chave: CHAVE } });
    const v = typeof row?.valor === 'string' ? JSON.parse(row.valor) : row?.valor;
    return mesclar(v && typeof v === 'object' ? v : {});
};

export const salvarConfigAtendimento = async (body = {}) => {
    const cfg = mesclar(body);
    await prisma.siteConfig.upsert({ where: { chave: CHAVE }, update: { valor: cfg }, create: { chave: CHAVE, id_tenant: MASTER, valor: cfg } });
    return cfg;
};

export const setoresAtivos = (cfg) => cfg.setores.filter((s) => s.ativo);
export const setoresDaIA = (cfg) => cfg.setores.filter((s) => s.ativo && s.ia).map((s) => s.id);
export const setoresForaDoFunil = (cfg) => cfg.setores.filter((s) => !s.funil).map((s) => s.id);

export const menuTexto = (cfg, cabecalho = cfg.saudacao) => {
    const linhas = setoresAtivos(cfg).map((s, i) => `${i + 1} - ${s.nome}${s.descricao ? `: ${s.descricao}` : ''}`);
    return `${cabecalho}\n\n${linhas.join('\n')}\n\n${cfg.rodape_menu}`;
};

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// "2", "2)", "opção 2", "suporte" -> setor
export const escolherSetor = (cfg, resposta) => {
    const ativos = setoresAtivos(cfg);
    const t = semAcento(resposta);
    const num = t.match(/^\D{0,8}(\d{1,2})\D{0,3}$/);
    if (num) return ativos[Number(num[1]) - 1] || null;
    return ativos.find((s) => t === semAcento(s.nome) || (t.length <= 30 && t.includes(semAcento(s.nome)))) || null;
};

const resumo = (t) => String(t || '').replace(/\s+/g, ' ').slice(0, 300);

// Mensagem que saiu (dono, IA, bot ou campanha): guarda na conversa e atualiza o contato
export const registrarSaida = async (contato, textoMsg, autor, { assumir = false, tipo = 'texto' } = {}) => {
    await registrarMensagem(contato.id, { direcao: 'SAIDA', texto: textoMsg, autor, tipo });
    await prisma.mkt_contatos.update({
        where: { id: contato.id },
        data: {
            ultima_mensagem: resumo(textoMsg),
            ultima_mensagem_em: new Date(),
            ultima_interacao: new Date(),
            ...(assumir ? { atendimento: 'EM_ATENDIMENTO', atendente: String(autor).slice(0, 120), nao_lidas: 0 } : {}),
        },
    });
};

// ---------------------------------------------------------------- IA automática
// Espera alguns segundos sem mensagem nova do contato (a pessoa costuma mandar várias seguidas)
// e pede uma rodada do vendedor IA só para esse contato. Se já houver rodada em andamento, tenta de novo.
const timersIA = new Map();
const NOMES_IA = ['claude', 'antigravity', 'ia'];

export const iaPodeAtender = (cfg, contato) => {
    if (!cfg.ia_automatica || contato.optout) return false;
    if (!['AGUARDANDO', 'EM_ATENDIMENTO'].includes(contato.atendimento)) return false;
    if (contato.atendimento === 'EM_ATENDIMENTO' && contato.atendente && !NOMES_IA.includes(String(contato.atendente).toLowerCase())) return false; // uma pessoa está atendendo
    const setor = cfg.setores.find((x) => x.id === (contato.setor || 'COMERCIAL'));
    return !!(setor && setor.ativo && setor.ia);
};

export const agendarIA = (cfg, contato, tentativas = 0) => {
    clearTimeout(timersIA.get(contato.id));
    const espera = tentativas ? 60_000 : cfg.ia_espera_s * 1000;
    timersIA.set(contato.id, setTimeout(async () => {
        timersIA.delete(contato.id);
        try {
            const atual = await prisma.mkt_contatos.findUnique({ where: { id: contato.id } });
            const cfgAgora = await lerConfigAtendimento();
            if (!atual || !iaPodeAtender(cfgAgora, atual)) return;
            const runner = await statusRunner();
            if (!runner.ligado || !runner.agentes.includes(cfgAgora.ia_agente)) {
                console.warn('[Vendedor IA] mensagem nova, mas o programa do vendedor IA não está ligado.');
                return;
            }
            await pedirRodada({ agente: cfgAgora.ia_agente, quem: 'automático', tarefa: `Chegou mensagem nova do lead #${atual.id}. Leia a conversa dele e responda só ele.` });
        } catch (e) {
            if (e.status === 409 && tentativas < 10) agendarIA(cfg, contato, tentativas + 1); // outra rodada em andamento
            else console.error('[Vendedor IA] não consegui pedir a rodada:', e.message);
        }
    }, espera));
};

/**
 * Mensagem que chegou. `enviar(texto)` manda a resposta do bot pelo WhatsApp.
 * Devolve o contato atualizado.
 */
export const processarEntrada = async (contato, textoMsg, enviar) => {
    const cfg = await lerConfigAtendimento();
    const agora = new Date();
    const dados = { nao_lidas: { increment: 1 }, ultima_mensagem: resumo(textoMsg), ultima_mensagem_em: agora, ultima_interacao: agora };
    const bot = async (t) => {
        try { await enviar(t); await registrarMensagem(contato.id, { direcao: 'SAIDA', texto: t, autor: 'bot' }); } catch (e) { console.error('[Atendimento] bot não enviou:', e.message); }
    };
    const entrarNoSetor = (setor) => {
        dados.setor = setor?.id || null;
        dados.atendimento = 'AGUARDANDO';
        dados.atendente = null;
        if (setor?.id === 'COMERCIAL' && contato.etapa === 'NOVO') dados.etapa = 'EM_CONVERSA';
    };
    let respostaBot = null;

    if (contato.atendimento === 'ENCERRADO' || !SITUACOES.includes(contato.atendimento)) {
        const comercial = cfg.setores.find((s) => s.id === 'COMERCIAL' && s.ativo);
        const veioDeCampanha = contato.ultima_campanha_em && (agora - new Date(contato.ultima_campanha_em)) < DIAS_CAMPANHA * 86400000;
        if (cfg.campanha_direto_comercial && veioDeCampanha && comercial) {
            entrarNoSetor(comercial);
        } else if (cfg.bot_ativo && setoresAtivos(cfg).length) {
            dados.atendimento = 'MENU';
            dados.setor = null;
            dados.atendente = null;
            respostaBot = menuTexto(cfg);
        } else {
            entrarNoSetor(null);
        }
    } else if (contato.atendimento === 'MENU') {
        const setor = escolherSetor(cfg, textoMsg);
        if (setor) {
            entrarNoSetor(setor);
            respostaBot = setor.mensagem || null;
        } else if (!cfg.bot_ativo) {
            entrarNoSetor(null);
        } else {
            respostaBot = menuTexto(cfg, cfg.nao_entendi);
        }
    }
    // AGUARDANDO / EM_ATENDIMENTO: o bot fica quieto

    const atualizado = await prisma.mkt_contatos.update({ where: { id: contato.id }, data: dados });
    if (respostaBot) await bot(respostaBot);
    if (iaPodeAtender(cfg, atualizado)) agendarIA(cfg, atualizado);
    return atualizado;
};
