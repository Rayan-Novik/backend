// =============================================================================
// Meta (Facebook + Instagram) do Marketing da Gestão SaaS
// - posta imagem com legenda na Página do Facebook e no Instagram comercial
// - recebe os leads dos anúncios (Lead Ads) pelo webhook e põe no funil
// Configuração na SiteConfig (chave MKT_META, loja 1); tokens criptografados.
// =============================================================================
import crypto from 'node:crypto';
import axios from 'axios';
import sharedPrisma from '../../config/prisma.js';
import { encrypt, decrypt } from '../../utils/crypto.js';
import { normalizarTelefone } from './zapoMarketing.js';

const prisma = sharedPrisma;
const CHAVE = 'MKT_META';
const MASTER = 1;
const VERSAO = 'v21.0';
const graph = (p) => `https://graph.facebook.com/${VERSAO}/${p}`;

const lerBruto = async () => {
    const row = await prisma.siteConfig.findUnique({ where: { chave: CHAVE } });
    return (row?.valor && typeof row.valor === 'object') ? row.valor : {};
};

export const lerConfigMeta = async () => {
    const c = await lerBruto();
    return {
        page_id: c.page_id || '',
        ig_user_id: c.ig_user_id || '',
        verify_token: c.verify_token || '',
        tem_token: !!c.token_enc,
        tem_app_secret: !!c.app_secret_enc,
        pagina_nome: c.pagina_nome || '',
        ig_usuario: c.ig_usuario || '',
    };
};

const segredos = async () => {
    const c = await lerBruto();
    return { ...c, token: c.token_enc ? decrypt(c.token_enc) : null, appSecret: c.app_secret_enc ? decrypt(c.app_secret_enc) : null };
};

const texto = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export const salvarConfigMeta = async (body = {}) => {
    const atual = await lerBruto();
    const novo = {
        ...atual,
        page_id: texto(body.page_id, 40).replace(/\D/g, ''),
        ig_user_id: texto(body.ig_user_id, 40).replace(/\D/g, ''),
        verify_token: atual.verify_token || crypto.randomBytes(16).toString('hex'),
    };
    if (texto(body.token, 1000)) novo.token_enc = encrypt(texto(body.token, 1000));
    if (texto(body.app_secret, 200)) novo.app_secret_enc = encrypt(texto(body.app_secret, 200));
    if (body.apagar_token) { delete novo.token_enc; delete novo.pagina_nome; delete novo.ig_usuario; }
    await prisma.siteConfig.upsert({ where: { chave: CHAVE }, update: { valor: novo }, create: { chave: CHAVE, id_tenant: MASTER, valor: novo } });
    return lerConfigMeta();
};

const erroMeta = (e) => e?.response?.data?.error?.error_user_msg || e?.response?.data?.error?.message || e.message;

// Confere o token: nome da página e Instagram ligado a ela
export const testarMeta = async () => {
    const c = await segredos();
    if (!c.token || !c.page_id) throw new Error('Preencha o ID da Página e o token.');
    try {
        const { data } = await axios.get(graph(c.page_id), { params: { fields: 'name,instagram_business_account{id,username}', access_token: c.token }, timeout: 15000 });
        const ig = data.instagram_business_account;
        const valor = { ...(await lerBruto()), pagina_nome: data.name || '', ig_usuario: ig?.username || '' };
        if (!valor.ig_user_id && ig?.id) valor.ig_user_id = ig.id;
        await prisma.siteConfig.update({ where: { chave: CHAVE }, data: { valor } });
        return { pagina: data.name, instagram: ig ? `@${ig.username}` : null, ig_user_id: valor.ig_user_id || null };
    } catch (e) {
        throw new Error(`A Meta recusou: ${erroMeta(e)}`);
    }
};

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// Imagens guardadas no banco são salvas com endereço relativo (a skill roda no computador do dono).
// Na hora de publicar ou mostrar, viram endereço completo do servidor.
export const PREFIXO_IMAGEM = '/api/saas-marketing-publico/imagem/';
export const urlAbsoluta = (url, base = process.env.BACKEND_URL) => {
    const u = String(url || '');
    if (!u.startsWith('/')) return u;
    return `${String(base || '').replace(/\/$/, '').replace(/\/api$/, '')}${u}`;
};

// Publica um post (mkt_posts) nas redes marcadas. Atualiza o registro.
export const publicarPost = async (id) => {
    const bruto = await prisma.mkt_posts.findUnique({ where: { id } });
    if (!bruto) throw new Error('Post não encontrado.');
    const post = { ...bruto, imagem_url: urlAbsoluta(bruto.imagem_url) };
    const c = await segredos();
    if (!c.token || !c.page_id) throw new Error('Conecte a Meta antes de publicar.');
    if (!/^https:\/\//i.test(post.imagem_url) || /localhost|127\.0\.0\.1/.test(post.imagem_url)) {
        throw new Error('A imagem precisa estar num endereço público (https) para a Meta baixar. No servidor local isso não funciona.');
    }
    await prisma.mkt_posts.update({ where: { id }, data: { status: 'PUBLICANDO', erro: null } });
    const redes = String(post.redes || '').split(',');
    const erros = [];
    const dados = {};

    if (redes.includes('facebook') && !post.fb_post_id) {
        try {
            const { data } = await axios.post(graph(`${c.page_id}/photos`), null, { params: { url: post.imagem_url, caption: post.legenda, access_token: c.token }, timeout: 60000 });
            dados.fb_post_id = data.post_id || data.id;
        } catch (e) { erros.push(`Facebook: ${erroMeta(e)}`); }
    }
    if (redes.includes('instagram') && !post.ig_media_id) {
        try {
            if (!c.ig_user_id) throw new Error('Instagram comercial não ligado à Página.');
            const { data: cont } = await axios.post(graph(`${c.ig_user_id}/media`), null, { params: { image_url: post.imagem_url, caption: post.legenda, access_token: c.token }, timeout: 60000 });
            // espera o Instagram processar a imagem
            for (let i = 0; i < 10; i += 1) {
                const { data: st } = await axios.get(graph(cont.id), { params: { fields: 'status_code', access_token: c.token }, timeout: 15000 });
                if (st.status_code === 'FINISHED') break;
                if (st.status_code === 'ERROR') throw new Error('O Instagram não aceitou a imagem (use JPG).');
                await esperar(3000);
            }
            const { data: pub } = await axios.post(graph(`${c.ig_user_id}/media_publish`), null, { params: { creation_id: cont.id, access_token: c.token }, timeout: 60000 });
            dados.ig_media_id = pub.id;
        } catch (e) { erros.push(`Instagram: ${erroMeta(e)}`); }
    }

    const algum = dados.fb_post_id || dados.ig_media_id || post.fb_post_id || post.ig_media_id;
    return prisma.mkt_posts.update({
        where: { id },
        data: {
            ...dados,
            status: erros.length ? (algum ? 'PARCIAL' : 'ERRO') : 'PUBLICADO',
            erro: erros.length ? erros.join(' | ').slice(0, 500) : null,
            publicado_em: algum ? new Date() : null,
        },
    });
};

// Posts agendados que chegaram na hora (chamado a cada minuto)
let rodandoAgenda = false;
export const publicarAgendados = async () => {
    if (rodandoAgenda) return;
    rodandoAgenda = true;
    try {
        const posts = await prisma.mkt_posts.findMany({ where: { status: 'AGENDADO', agendado_para: { lte: new Date() } }, take: 5 });
        for (const p of posts) {
            await publicarPost(p.id).catch((e) => prisma.mkt_posts.update({ where: { id: p.id }, data: { status: 'ERRO', erro: String(e.message).slice(0, 500) } }));
        }
    } finally { rodandoAgenda = false; }
};

// ---------- Webhook (Lead Ads) ----------
export const verificarWebhook = async (query) => {
    const c = await lerBruto();
    if (query['hub.mode'] === 'subscribe' && c.verify_token && query['hub.verify_token'] === c.verify_token) return String(query['hub.challenge'] || '');
    return null;
};

export const assinaturaValida = async (rawBody, assinatura) => {
    const { appSecret } = await segredos();
    if (!appSecret || !rawBody || !assinatura) return false;
    const esperado = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
    const a = Buffer.from(esperado);
    const b = Buffer.from(String(assinatura));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const campo = (fieldData, ...nomes) => {
    for (const n of nomes) {
        const f = fieldData.find((x) => String(x.name).toLowerCase() === n);
        if (f?.values?.[0]) return String(f.values[0]);
    }
    return null;
};

export const receberLeads = async (body) => {
    const c = await segredos();
    if (!c.token) return 0;
    let n = 0;
    for (const entry of body?.entry || []) {
        for (const ch of entry.changes || []) {
            if (ch.field !== 'leadgen' || !ch.value?.leadgen_id) continue;
            try {
                const { data } = await axios.get(graph(ch.value.leadgen_id), { params: { fields: 'field_data,created_time,ad_name,form_id', access_token: c.token }, timeout: 15000 });
                const fd = data.field_data || [];
                const telefone = normalizarTelefone(campo(fd, 'phone_number', 'telefone', 'whatsapp'));
                if (!telefone) continue;
                const nome = campo(fd, 'full_name', 'nome', 'nome_completo');
                const email = campo(fd, 'email');
                const empresa = campo(fd, 'company_name', 'empresa');
                const obs = `Lead do anúncio${data.ad_name ? ` "${data.ad_name}"` : ''} em ${new Date(data.created_time || Date.now()).toLocaleString('pt-BR', { timeZone: 'America/Manaus' })}`;
                await prisma.mkt_contatos.upsert({
                    where: { telefone },
                    update: { ultima_interacao: new Date(), ...(nome ? { nome } : {}), ...(email ? { email } : {}), ...(empresa ? { empresa } : {}) },
                    create: { telefone, nome, email, empresa, origem: 'META', etapa: 'NOVO', observacao: obs, ultima_interacao: new Date() },
                });
                n += 1;
            } catch (e) {
                console.error('[Marketing Meta] lead não lido:', erroMeta(e));
            }
        }
    }
    return n;
};
