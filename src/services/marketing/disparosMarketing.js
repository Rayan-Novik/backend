// =============================================================================
// Fila de disparos de WhatsApp do Marketing (uma mensagem por vez, devagar)
// - intervalo aleatório entre mensagens (padrão 20 a 60 s)
// - limite de mensagens por dia (soma de todas as campanhas)
// - só envia das 8h às 20h (horário de Manaus)
// - quem respondeu SAIR fica de fora
// =============================================================================
import sharedPrisma from '../../config/prisma.js';
import { enviarWhatsapp, statusWhatsapp } from './zapoMarketing.js';
import { registrarMensagem, pegarProximaAprovada, concluirEnvio, CHAVE_FILA } from './vendasIA.js';
import { registrarSaida } from './atendimento.js';

const prisma = sharedPrisma;
const FUSO = 'America/Manaus';
const HORA_INICIO = 8;
const HORA_FIM = 20;
export const RODAPE_SAIR = 'Para não receber mais mensagens, responda SAIR.';

let ocupado = false;
let proximoEnvio = 0;
let timer = null;

const horaLocal = (d = new Date()) => Number(new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', hour12: false }).format(d));

// Início do dia em Manaus (UTC-4), em UTC
const inicioDoDia = () => {
    const agora = new Date();
    const [a, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(agora).split('-').map(Number);
    return new Date(Date.UTC(a, m - 1, d, 4, 0, 0));
};

export const dentroDoHorario = () => { const h = horaLocal(); return h >= HORA_INICIO && h < HORA_FIM; };

export const personalizar = (mensagem, contato) => {
    const primeiro = contato.primeiro_nome || String(contato.nome || '').trim().split(/\s+/)[0] || '';
    const texto = String(mensagem)
        .replace(/\{primeiro_nome\}/gi, primeiro)
        .replace(/\{nome\}/gi, contato.nome || primeiro)
        .replace(/\{empresa\}/gi, contato.empresa || '')
        .replace(/[ \t]+([,.!?])/g, '$1')
        .trim();
    return `${texto}\n\n${RODAPE_SAIR}`;
};

export const enviadosHoje = () => prisma.mkt_envios.count({ where: { status: 'ENVIADO', enviado_em: { gte: inicioDoDia() } } });

// Respostas da IA que o dono aprovou (vão antes das campanhas, com pausa curta)
let proximaResposta = 0;
const enviarRespostaAprovada = async () => {
    if (Date.now() < proximaResposta || statusWhatsapp().status !== 'conectado') return false;
    const item = await pegarProximaAprovada();
    if (!item) return false;
    try {
        const contato = await prisma.mkt_contatos.findUnique({ where: { id: item.id_contato } });
        if (!contato || contato.optout) throw new Error('Contato pediu para sair ou não existe mais.');
        await enviarWhatsapp(contato.telefone, item.texto);
        await concluirEnvio(item.id, { ok: true });
        await registrarSaida(contato, item.texto, item.autor, { assumir: true });
    } catch (e) {
        await concluirEnvio(item.id, { ok: false, erro: e.message });
    }
    proximaResposta = Date.now() + 8000 + Math.random() * 7000;
    return true;
};

const passo = async () => {
    if (ocupado) return;
    ocupado = true;
    try {
        if (await enviarRespostaAprovada()) return;
        if (Date.now() < proximoEnvio) return;
        // Campanhas agendadas que chegaram na hora
        await prisma.mkt_campanhas.updateMany({ where: { status: 'AGENDADA', agendada_para: { lte: new Date() } }, data: { status: 'ENVIANDO' } });

        const campanha = await prisma.mkt_campanhas.findFirst({ where: { status: 'ENVIANDO' }, orderBy: { atualizado_em: 'asc' } });
        if (!campanha) return;
        if (statusWhatsapp().status !== 'conectado' || !dentroDoHorario()) return;
        if (await enviadosHoje() >= campanha.limite_dia) return;

        const envio = await prisma.mkt_envios.findFirst({ where: { id_campanha: campanha.id, status: 'PENDENTE' }, include: { contato: true }, orderBy: { id: 'asc' } });
        if (!envio) {
            await prisma.mkt_campanhas.update({ where: { id: campanha.id }, data: { status: 'CONCLUIDA' } });
            return;
        }
        if (envio.contato.optout) {
            await prisma.mkt_envios.update({ where: { id: envio.id }, data: { status: 'PULADO', erro: 'Pediu para sair' } });
            return;
        }

        try {
            const textoFinal = personalizar(campanha.mensagem, envio.contato);
            const waId = await enviarWhatsapp(envio.contato.telefone, textoFinal, campanha.imagem_url);
            await registrarMensagem(envio.contato.id, { direcao: 'SAIDA', texto: textoFinal, autor: `campanha: ${campanha.nome}`, tipo: campanha.imagem_url ? 'imagem' : 'texto' });
            await prisma.mkt_contatos.update({ where: { id: envio.contato.id }, data: { ultima_campanha_em: new Date(), ultima_mensagem: textoFinal.replace(/\s+/g, ' ').slice(0, 300), ultima_mensagem_em: new Date() } });
            await prisma.mkt_envios.update({ where: { id: envio.id }, data: { status: 'ENVIADO', wa_id: waId, enviado_em: new Date(), erro: null } });
            await prisma.mkt_campanhas.update({ where: { id: campanha.id }, data: { enviados: { increment: 1 } } });
        } catch (e) {
            await prisma.mkt_envios.update({ where: { id: envio.id }, data: { status: 'ERRO', erro: String(e.message || e).slice(0, 250), enviado_em: new Date() } });
            await prisma.mkt_campanhas.update({ where: { id: campanha.id }, data: { erros: { increment: 1 } } });
        }
        const min = Math.max(10, campanha.intervalo_min_s);
        const max = Math.max(min, campanha.intervalo_max_s);
        proximoEnvio = Date.now() + (min + Math.random() * (max - min)) * 1000;
    } catch (e) {
        console.error('[Marketing disparos]', e.message);
    } finally {
        ocupado = false;
    }
};

export const iniciarFilaDisparos = () => {
    if (timer) return;
    // Se o servidor caiu no meio de um envio, a resposta volta para a fila de aprovadas
    prisma.$executeRaw`UPDATE SiteConfig SET valor = CAST(REPLACE(CAST(valor AS CHAR), '"status": "ENVIANDO"', '"status": "APROVADA"') AS JSON) WHERE chave = ${CHAVE_FILA}`.catch(() => {});
    timer = setInterval(passo, 5000);
};
