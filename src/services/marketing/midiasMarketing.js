// Áudios, imagens e documentos recebidos no WhatsApp de marketing.
// Guardados em mkt_midias (acesso só com login no painel ou pela skill: têm dados pessoais).
// Áudios são transcritos pelo Groq (Whisper); a chave fica criptografada na SiteConfig (MKT_MIDIAS_CONFIG).
import crypto from 'node:crypto';
import sharedPrisma from '../../config/prisma.js';
import { encrypt, decrypt } from '../../utils/crypto.js';

const prisma = sharedPrisma;
const CHAVE = 'MKT_MIDIAS_CONFIG';
const MASTER = 1;
const GROQ = 'https://api.groq.com/openai/v1';
export const MAX_MIDIA = 16 * 1024 * 1024;
export const MODELOS_GROQ = ['whisper-large-v3-turbo', 'whisper-large-v3'];

const paraObjeto = (v) => {
    if (typeof v === 'string') { try { return JSON.parse(v); } catch (_) { return {}; } }
    return v && typeof v === 'object' ? v : {};
};
const bruto = async () => paraObjeto((await prisma.siteConfig.findUnique({ where: { chave: CHAVE } }))?.valor);

export const lerConfigMidias = async () => {
    const c = await bruto();
    return {
        tem_groq: !!c.groq_key_enc,
        transcrever: c.transcrever !== false,
        modelo: MODELOS_GROQ.includes(c.modelo) ? c.modelo : MODELOS_GROQ[0],
    };
};

export const salvarConfigMidias = async (body = {}) => {
    const atual = await bruto();
    const novo = {
        ...atual,
        transcrever: body.transcrever === undefined ? atual.transcrever !== false : !!body.transcrever,
        modelo: MODELOS_GROQ.includes(body.modelo) ? body.modelo : (atual.modelo || MODELOS_GROQ[0]),
    };
    const chave = String(body.groq_key || '').trim();
    if (chave) novo.groq_key_enc = encrypt(chave.slice(0, 200));
    if (body.apagar_groq) delete novo.groq_key_enc;
    await prisma.siteConfig.upsert({ where: { chave: CHAVE }, update: { valor: novo }, create: { chave: CHAVE, id_tenant: MASTER, valor: novo } });
    return lerConfigMidias();
};

const chaveGroq = async () => {
    const c = await bruto();
    return c.groq_key_enc ? decrypt(c.groq_key_enc) : null;
};

const erroGroq = async (r) => {
    let msg = `Groq respondeu ${r.status}`;
    try { const j = await r.json(); if (j?.error?.message) msg = j.error.message; } catch (_) { /* sem corpo */ }
    if (r.status === 401) msg = 'A chave do Groq não foi aceita. Confira e salve de novo.';
    if (r.status === 429) msg = 'O Groq pediu para esperar (limite de uso). Tente de novo em instantes.';
    return new Error(msg);
};

export const testarGroq = async () => {
    const key = await chaveGroq();
    if (!key) throw new Error('Salve a chave do Groq primeiro.');
    const r = await fetch(`${GROQ}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw await erroGroq(r);
    const j = await r.json();
    const ids = (j.data || []).map((m) => m.id);
    return { ok: true, whisper: ids.filter((i) => /whisper/.test(i)) };
};

const extensao = (mime = '') => {
    const m = String(mime).toLowerCase();
    if (m.includes('ogg') || m.includes('opus')) return 'ogg';
    if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
    if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'm4a';
    if (m.includes('wav')) return 'wav';
    if (m.includes('webm')) return 'webm';
    return 'ogg';
};

// Devolve o texto do áudio ou null (sem chave ou transcrição desligada)
export const transcreverAudio = async (buf, mime, { forcar = false } = {}) => {
    const cfg = await lerConfigMidias();
    if (!cfg.transcrever && !forcar) return null;
    const key = await chaveGroq();
    if (!key) return null;
    const form = new FormData();
    form.append('file', new Blob([buf], { type: String(mime || 'audio/ogg').split(';')[0] }), `audio.${extensao(mime)}`);
    form.append('model', cfg.modelo);
    form.append('language', 'pt');
    form.append('response_format', 'json');
    form.append('temperature', '0');
    const r = await fetch(`${GROQ}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw await erroGroq(r);
    const j = await r.json();
    return String(j.text || '').trim() || null;
};

export const guardarMidia = async ({ idContato, tipo, mime, nome, buf, transcricao = null }) => {
    const chave = crypto.randomBytes(16).toString('hex');
    await prisma.mkt_midias.create({
        data: { chave, id_contato: idContato || null, tipo, mime: String(mime || 'application/octet-stream').slice(0, 100), nome: nome ? String(nome).slice(0, 200) : null, tamanho: buf.length, dados: buf, transcricao },
    });
    return { chave, tipo, mime: String(mime || '').split(';')[0], nome: nome || null, tamanho: buf.length };
};

export const lerMidia = (chave) => (/^[a-f0-9]{32}$/.test(String(chave)) ? prisma.mkt_midias.findUnique({ where: { chave: String(chave) } }) : null);

// Transcreve de novo (ex.: a chave do Groq foi colocada depois que o áudio chegou)
export const retranscrever = async (chave) => {
    const m = await lerMidia(chave);
    if (!m) throw Object.assign(new Error('Arquivo não encontrado.'), { status: 404 });
    if (m.tipo !== 'audio') throw Object.assign(new Error('Só dá para transcrever áudio.'), { status: 400 });
    if (!(await chaveGroq())) throw Object.assign(new Error('Salve a chave do Groq em Atendimento › Setores e bot.'), { status: 400 });
    const texto = await transcreverAudio(Buffer.from(m.dados), m.mime);
    await prisma.mkt_midias.update({ where: { id: m.id }, data: { transcricao: texto } });
    return { chave, transcricao: texto };
};
