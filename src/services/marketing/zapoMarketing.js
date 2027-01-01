// =============================================================================
// WhatsApp de marketing da Gestão SaaS (loja master), pelo Zapo (zapo-js).
// Número próprio de marketing, separado do WhatsApp das lojas (Baileys).
// A sessão fica em whatsapp_sessions/zapo-marketing.sqlite (volume do Docker),
// fora do banco principal, para o `prisma db push` do container não estranhar
// tabelas que não estão no schema.
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import axios from 'axios';
import QRCode from 'qrcode';
import sharedPrisma from '../../config/prisma.js';
import { registrarMensagem } from './vendasIA.js';
import { processarEntrada } from './atendimento.js';
import { guardarMidia, transcreverAudio, MAX_MIDIA } from './midiasMarketing.js';

const prisma = sharedPrisma;
const PASTA = path.resolve(process.cwd(), 'whatsapp_sessions');
const ARQUIVO = path.join(PASTA, 'zapo-marketing.sqlite');
const SESSAO = 'marketing';

// Palavras que tiram o contato da lista
const PALAVRAS_SAIR = /^\s*(sair|parar|pare|stop|cancelar|descadastrar|remover)\s*[.!]*\s*$/i;

const estado = {
    status: 'desconectado', // desconectado | conectando | aguardando_qr | conectado
    qr: null,               // data URL do QR Code
    numero: null,
    erro: null,
    atualizado: null,
};

let client = null;
let conexaoSqlite = null;
let manualStop = false;
let tentativas = 0;
let timerReconectar = null;

const marcar = (patch) => Object.assign(estado, patch, { atualizado: new Date().toISOString() });

export const statusWhatsapp = () => ({ ...estado, sessao_salva: fs.existsSync(ARQUIVO) });

export const soDigitos = (v) => String(v ?? '').replace(/\D/g, '');

// Número brasileiro: aceita com ou sem 55; devolve 55 + DDD + número, ou null
export const normalizarTelefone = (v) => {
    let d = soDigitos(v);
    if (!d) return null;
    if (d.startsWith('00')) d = d.slice(2);
    if (d.length === 10 || d.length === 11) d = '55' + d;
    if (d.length < 12 || d.length > 13) return null;
    return d;
};

// Fecha o SQLite e apaga o arquivo da sessão (o número precisa ser lido de novo)
const apagarSessao = () => {
    try { conexaoSqlite?.close(); } catch (_) {}
    conexaoSqlite = null;
    for (const f of [ARQUIVO, `${ARQUIVO}-wal`, `${ARQUIVO}-shm`]) { try { fs.rmSync(f, { force: true }); } catch (_) {} }
};

const jidDe = (telefone) => `${telefone}@s.whatsapp.net`;

const textoDaMensagem = (m) => m?.conversation
    ?? m?.extendedTextMessage?.text
    ?? m?.imageMessage?.caption
    ?? m?.videoMessage?.caption
    ?? m?.documentMessage?.caption
    ?? m?.documentWithCaptionMessage?.message?.documentMessage?.caption
    ?? '';

// Arquivo recebido (áudio, imagem ou documento): baixa, guarda e transcreve o áudio
const infoMidia = (m) => {
    if (m?.audioMessage) return { tipo: 'audio', info: m.audioMessage };
    if (m?.imageMessage) return { tipo: 'imagem', info: m.imageMessage };
    const doc = m?.documentMessage || m?.documentWithCaptionMessage?.message?.documentMessage;
    if (doc) return { tipo: 'documento', info: doc };
    if (m?.videoMessage) return { tipo: 'video', info: m.videoMessage };
    if (m?.stickerMessage) return { tipo: 'figurinha', info: m.stickerMessage };
    return null;
};
const receberMidia = async (event, idContato, tipo, info) => {
    if (!['audio', 'imagem', 'documento'].includes(tipo)) return { midia: null, transcricao: null, aviso: null };
    const tam = Number(info.fileLength || 0);
    if (tam > MAX_MIDIA) return { midia: null, transcricao: null, aviso: 'arquivo grande demais para guardar' };
    const buf = Buffer.from(await client.message.downloadBytes(event));
    if (buf.length > MAX_MIDIA) return { midia: null, transcricao: null, aviso: 'arquivo grande demais para guardar' };
    let transcricao = null;
    let aviso = null;
    if (tipo === 'audio') {
        try { transcricao = await transcreverAudio(buf, info.mimetype); } catch (e) { aviso = e.message; console.warn('[Marketing WhatsApp] não transcrevi o áudio:', e.message); }
    }
    const nome = tipo === 'documento' ? (info.fileName || info.title || 'documento') : null;
    const midia = await guardarMidia({ idContato, tipo, mime: info.mimetype, nome, buf, transcricao });
    return { midia: { ...midia, segundos: info.seconds || null, transcrito: !!transcricao }, transcricao, aviso };
};

// Mensagem recebida: SAIR tira da lista; qualquer outra resposta põe o lead "Em conversa"
const aoReceber = async (event) => {
    try {
        const key = event?.key;
        if (!key || key.fromMe || key.isGroup) return;
        // Contas novas do WhatsApp chegam por LID (@lid); o número vem em remoteJidAlt
        const jid = String(key.remoteJid || '');
        const pn = [jid, String(key.remoteJidAlt || '')].find((j) => j.endsWith('@s.whatsapp.net'));
        if (!pn) { // grupos, status e LIDs sem número conhecido
            if (jid.endsWith('@lid')) console.warn('[Marketing WhatsApp] mensagem ignorada: chegou por LID sem o número junto.');
            return;
        }
        const telefone = normalizarTelefone(pn.split('@')[0].split(':')[0]);
        if (!telefone) return;
        const texto = String(textoDaMensagem(event.message) || '').trim();
        console.log(`[Marketing WhatsApp] mensagem recebida de ...${telefone.slice(-4)}`);
        const agora = new Date();

        const contato = await prisma.mkt_contatos.findUnique({ where: { telefone } });

        if (PALAVRAS_SAIR.test(texto)) {
            if (contato) {
                await prisma.mkt_contatos.update({ where: { id: contato.id }, data: { optout: true, optout_em: agora, ultima_interacao: agora, atendimento: 'ENCERRADO', atendente: null } });
            } else {
                await prisma.mkt_contatos.create({ data: { telefone, nome: event.pushName || null, origem: 'WHATSAPP', optout: true, optout_em: agora, ultima_interacao: agora } });
            }
            await prisma.mkt_envios.updateMany({ where: { status: 'PENDENTE', contato: { telefone } }, data: { status: 'PULADO', erro: 'Pediu para sair' } });
            const c2 = contato || await prisma.mkt_contatos.findUnique({ where: { telefone } });
            if (c2) await registrarMensagem(c2.id, { direcao: 'ENTRADA', texto });
            await client?.message.send(jid, 'Pronto, você não vai mais receber nossas mensagens. Se mudar de ideia, é só mandar um oi.').catch(() => {});
            return;
        }

        // Quem escreve de novo depois de pedir para sair volta a receber atendimento (não campanhas)
        const atual = contato || await prisma.mkt_contatos.create({ data: { telefone, nome: event.pushName || null, origem: 'WHATSAPP', etapa: 'NOVO', ultima_interacao: agora } });
        if (!atual.nome && event.pushName) await prisma.mkt_contatos.update({ where: { id: atual.id }, data: { nome: String(event.pushName).slice(0, 150) } });
        const achado = infoMidia(event.message);
        const tipo = achado ? achado.tipo : 'texto';
        let midia = null;
        let transcricao = null;
        let aviso = null;
        if (achado) {
            try { ({ midia, transcricao, aviso } = await receberMidia(event, atual.id, achado.tipo, achado.info)); } catch (e) { aviso = 'não consegui baixar o arquivo'; console.warn('[Marketing WhatsApp] não baixei o arquivo:', e.message); }
        }
        let conteudo;
        if (tipo === 'audio') conteudo = transcricao ? `[áudio] ${transcricao}` : `[áudio sem transcrição${aviso ? `: ${aviso}` : ''}]`;
        else if (tipo === 'imagem') conteudo = texto ? `[imagem] ${texto}` : '[imagem]';
        else if (tipo === 'documento') conteudo = `[documento: ${midia?.nome || achado.info.fileName || 'arquivo'}]${texto ? ` ${texto}` : ''}`;
        else if (tipo === 'video') conteudo = texto ? `[vídeo, ver no celular] ${texto}` : '[vídeo, ver no celular]';
        else if (tipo === 'figurinha') conteudo = '[figurinha]';
        else conteudo = texto || '[mensagem sem texto]';
        if (achado && !midia && ['audio', 'imagem', 'documento'].includes(tipo) && aviso) conteudo += ` (${aviso})`;
        await registrarMensagem(atual.id, { direcao: 'ENTRADA', texto: conteudo, tipo, midia });
        // Bot de menu e setores (responde pelo mesmo número). Áudio conta pelo que foi dito.
        await processarEntrada(atual, tipo === 'audio' && transcricao ? transcricao : conteudo, (t) => client.message.send(jid, t));
    } catch (e) {
        console.error('[Marketing WhatsApp] erro ao tratar mensagem recebida:', e.message);
    }
};

const agendarReconexao = () => {
    if (manualStop || timerReconectar) return;
    tentativas += 1;
    const espera = Math.min(5 * 60_000, 5_000 * 2 ** Math.min(tentativas, 6));
    timerReconectar = setTimeout(() => { timerReconectar = null; conectarWhatsapp().catch(() => {}); }, espera);
};

export const conectarWhatsapp = async () => {
    if (client && ['conectado', 'conectando', 'aguardando_qr'].includes(estado.status)) return statusWhatsapp();
    manualStop = false;
    fs.mkdirSync(PASTA, { recursive: true });

    const { WaClient, createStore } = await import('zapo-js');
    const { createSqliteStore, openSqliteConnection } = await import('@zapo-js/store-sqlite');
    if (!conexaoSqlite) conexaoSqlite = await openSqliteConnection({ path: ARQUIVO });
    const store = createStore({
        backends: { sqlite: createSqliteStore({ connection: conexaoSqlite }) },
        providers: {
            auth: 'sqlite', signal: 'sqlite', preKey: 'sqlite', session: 'sqlite', identity: 'sqlite',
            senderKey: 'sqlite', appState: 'sqlite', privacyToken: 'sqlite',
            // histórico de conversas não é guardado (só precisamos enviar e ler respostas)
            messages: 'none', threads: 'none', contacts: 'none',
        },
    });

    client = new WaClient({ store, sessionId: SESSAO });
    marcar({ status: 'conectando', qr: null, erro: null });

    client.on('auth_qr', async ({ qr }) => {
        try { marcar({ status: 'aguardando_qr', qr: await QRCode.toDataURL(qr, { margin: 1, width: 300 }) }); } catch (_) {}
    });
    client.on('auth_paired', ({ credentials }) => {
        marcar({ numero: String(credentials?.meJid || '').split(/[:@]/)[0] || null, qr: null });
    });
    client.on('connection', (ev) => {
        if (ev.status === 'open') {
            tentativas = 0;
            const me = client?.getCredentials?.()?.meJid;
            marcar({ status: 'conectado', qr: null, erro: null, numero: me ? String(me).split(/[:@]/)[0] : estado.numero });
            console.log('[Marketing WhatsApp] conectado');
            return;
        }
        if (ev.status === 'close') {
            const ant = client;
            client = null;
            if (ev.isLogout) {
                marcar({ status: 'desconectado', qr: null, numero: null, erro: 'O aparelho foi desconectado. Leia o QR Code de novo.' });
                apagarSessao();
                return;
            }
            marcar({ status: 'desconectado', qr: null, erro: manualStop ? null : `Conexão caiu (${ev.reason}). Tentando de novo...` });
            if (ant && !manualStop) agendarReconexao();
        }
    });
    client.on('message', aoReceber);

    client.connect().catch((e) => {
        marcar({ status: 'desconectado', erro: e.message });
        client = null;
        agendarReconexao();
    });
    return statusWhatsapp();
};

export const desconectarWhatsapp = async ({ esquecer = false } = {}) => {
    manualStop = true;
    if (timerReconectar) { clearTimeout(timerReconectar); timerReconectar = null; }
    const c = client;
    client = null;
    try {
        if (c && esquecer) await c.logout();
        else if (c) await c.disconnect();
    } catch (_) {}
    if (esquecer) apagarSessao();
    marcar({ status: 'desconectado', qr: null, erro: null, ...(esquecer ? { numero: null } : {}) });
    return statusWhatsapp();
};

// Envia texto ou imagem com legenda. Lança erro com mensagem clara.
export const enviarWhatsapp = async (telefone, texto, imagemUrl = null) => {
    if (!client || estado.status !== 'conectado') throw new Error('WhatsApp de marketing desconectado.');
    const numero = normalizarTelefone(telefone);
    if (!numero) throw new Error('Número inválido.');
    const jid = jidDe(numero);
    if (imagemUrl) {
        const r = await axios.get(imagemUrl, { responseType: 'arraybuffer', timeout: 20000, maxContentLength: 8 * 1024 * 1024 });
        const mimetype = String(r.headers['content-type'] || 'image/jpeg').split(';')[0];
        const res = await client.message.send(jid, { type: 'image', media: new Uint8Array(r.data), mimetype, caption: texto || undefined });
        return res?.id || null;
    }
    const res = await client.message.send(jid, texto);
    return res?.id || null;
};

// Liga sozinho se já havia um número conectado antes
export const iniciarWhatsappMarketing = () => {
    if (fs.existsSync(ARQUIVO)) conectarWhatsapp().catch((e) => console.error('[Marketing WhatsApp]', e.message));
};
