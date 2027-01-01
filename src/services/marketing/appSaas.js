// App "Azun SaaS" do dono (celular). O login do dono no painel é sessão única (entrar de novo derruba
// o outro aparelho), então o app entra por pareamento: o painel mostra um código de 6 números (10 min)
// e o app troca esse código por um acesso próprio do celular, que o dono desconecta quando quiser.
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import sharedPrisma from '../../config/prisma.js';

const prisma = sharedPrisma;
const CHAVE = 'MKT_APP_SAAS';
const MASTER = 1;
const VALIDADE_CODIGO_MS = 10 * 60 * 1000;
const MAX_TENTATIVAS = 5;
const MAX_APARELHOS = 5;

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const paraObjeto = (v) => {
    if (typeof v === 'string') { try { return JSON.parse(v); } catch (_) { return {}; } }
    return v && typeof v === 'object' ? v : {};
};
const ler = async (tx = prisma) => {
    const c = paraObjeto((await tx.siteConfig.findUnique({ where: { chave: CHAVE } }))?.valor);
    return { dispositivos: Array.isArray(c.dispositivos) ? c.dispositivos : [], pareamento: c.pareamento || null };
};
const gravar = (tx, valor) => tx.siteConfig.upsert({ where: { chave: CHAVE }, update: { valor }, create: { chave: CHAVE, id_tenant: MASTER, valor } });

export const listarAparelhos = async () => (await ler()).dispositivos.map(({ segredo_hash, ...d }) => d);

export const gerarCodigo = async (quem) => prisma.$transaction(async (tx) => {
    const atual = await ler(tx);
    const codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const expira = new Date(Date.now() + VALIDADE_CODIGO_MS).toISOString();
    await gravar(tx, { ...atual, pareamento: { codigo_hash: hash(codigo), expira, tentativas: 0, pedido_por: quem || null } });
    return { codigo, expira };
});

export const entrarComCodigo = async (codigo, nomeAparelho) => prisma.$transaction(async (tx) => {
    const atual = await ler(tx);
    const p = atual.pareamento;
    if (!p || new Date(p.expira) < new Date()) { if (p) await gravar(tx, { ...atual, pareamento: null }); throw Object.assign(new Error('Código vencido. Gere outro no painel.'), { status: 401 }); }
    const limpo = String(codigo || '').replace(/\D/g, '');
    const certo = limpo.length === 6 && crypto.timingSafeEqual(Buffer.from(hash(limpo)), Buffer.from(p.codigo_hash));
    if (!certo) {
        // A transação é desfeita no erro; grava a tentativa fora dela
        throw Object.assign(new Error('Código incorreto.'), { status: 401, contar: true });
    }
    const id = crypto.randomUUID();
    const segredo = crypto.randomBytes(32).toString('hex');
    const agora = new Date().toISOString();
    const nome = String(nomeAparelho || 'Celular').trim().slice(0, 60) || 'Celular';
    const dispositivos = [...atual.dispositivos, { id, nome, segredo_hash: hash(segredo), criado_em: agora, visto_em: agora }].slice(-MAX_APARELHOS);
    await gravar(tx, { dispositivos, pareamento: null });
    const token = jwt.sign({ tipo: 'SAAS_APP', id_dispositivo: id, seg: segredo, id_tenant: MASTER }, process.env.JWT_SECRET, { expiresIn: '365d' });
    return { token, aparelho: { id, nome } };
}).catch(async (e) => {
    if (e.contar) {
        await prisma.$transaction(async (tx) => {
            const atual = await ler(tx);
            const p = atual.pareamento;
            if (!p) return;
            const n = (p.tentativas || 0) + 1;
            await gravar(tx, { ...atual, pareamento: n >= MAX_TENTATIVAS ? null : { ...p, tentativas: n } });
        });
        if (e.status) delete e.contar;
    }
    throw e;
});

export const removerAparelho = async (id) => prisma.$transaction(async (tx) => {
    const atual = await ler(tx);
    await gravar(tx, { ...atual, dispositivos: atual.dispositivos.filter((d) => d.id !== id) });
    return { ok: true };
});

// Token do app? Devolve o aparelho (ou null). Atualiza "visto_em" no máximo 1 vez por minuto.
const ultimaBatida = new Map();
export const aparelhoDoToken = async (req) => {
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) return null;
    let dados;
    try { dados = jwt.verify(h.slice(7), process.env.JWT_SECRET); } catch (_) { return null; }
    if (dados?.tipo !== 'SAAS_APP' || !dados.id_dispositivo || !dados.seg) return null;
    const { dispositivos } = await ler();
    const d = dispositivos.find((x) => x.id === dados.id_dispositivo);
    if (!d || d.segredo_hash !== hash(dados.seg)) return { revogado: true };
    const agora = Date.now();
    if (agora - (ultimaBatida.get(d.id) || 0) > 60000) {
        ultimaBatida.set(d.id, agora);
        prisma.$transaction(async (tx) => {
            const atual = await ler(tx);
            await gravar(tx, { ...atual, dispositivos: atual.dispositivos.map((x) => (x.id === d.id ? { ...x, visto_em: new Date().toISOString() } : x)) });
        }).catch(() => {});
    }
    return { id: d.id, nome: d.nome };
};
