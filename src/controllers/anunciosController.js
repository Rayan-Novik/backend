// =============================================================================
// Anúncios da Gestão SaaS
// A loja master (tenant 1) escreve anúncios (faixa, cartão ou popup) que
// aparecem no Início do painel de todas as lojas, ou só das lojas de alguns planos.
// Guardados como uma lista JSON na tabela SiteConfig (chave SAAS_ANUNCIOS),
// então não precisa de tabela nova no banco.
// =============================================================================
import sharedPrisma from '../config/prisma.js';

const prisma = sharedPrisma;

const MASTER_TENANT_ID = 1;
const CHAVE = 'SAAS_ANUNCIOS';
const MAX_ANUNCIOS = 50;

const TIPOS = ['banner', 'card', 'popup'];
const CORES = ['olho', 'arara', 'anil', 'papel', 'ok', 'erro'];
const ESTILOS_BOTAO = ['primario', 'secundario'];
const ANIMACOES = ['nenhuma', 'palavras', 'carimbo', 'lado', 'subir', 'quique', 'letreiro'];

// Só a loja master gerencia os anúncios
export const somenteMaster = (req, res, next) => {
    const tenant = Number(req.user?.id_tenant ?? req.tenantId);
    const ehAdmin = req.user && (req.user.is_dono || req.user.isAdmin || req.user.role === 'ADMIN');
    if (tenant === MASTER_TENANT_ID && ehAdmin) return next();
    return res.status(403).json({ message: 'Apenas a administração da Azun pode gerenciar anúncios.' });
};

const texto = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Link aceito: https://, http://, mailto:, tel:, wa.me ou caminho interno do painel (/algo)
const linkSeguro = (v) => {
    const s = texto(v, 500);
    if (!s) return '';
    if (/^(https?:\/\/|mailto:|tel:)/i.test(s)) return s;
    if (s.startsWith('/') && !s.startsWith('//')) return s;
    return '';
};

const dataOuNull = (v) => {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const limpar = (entrada, existente = {}) => {
    const tipo = TIPOS.includes(entrada.tipo) ? entrada.tipo : 'card';
    const cor = CORES.includes(entrada.cor) ? entrada.cor : 'olho';
    const botoes = (Array.isArray(entrada.botoes) ? entrada.botoes : [])
        .slice(0, 3)
        .map((b) => ({
            texto: texto(b?.texto, 40),
            link: linkSeguro(b?.link),
            estilo: ESTILOS_BOTAO.includes(b?.estilo) ? b.estilo : 'primario',
            nova_aba: !!b?.nova_aba,
        }))
        .filter((b) => b.texto && b.link);
    const planos = (Array.isArray(entrada.planos) ? entrada.planos : [])
        .map((p) => texto(p, 50).toUpperCase())
        .filter(Boolean)
        .slice(0, 20);

    return {
        id: existente.id,
        titulo: texto(entrada.titulo, 120),
        texto: texto(entrada.texto, 1200),
        etiqueta: texto(entrada.etiqueta, 30),
        imagem_url: linkSeguro(entrada.imagem_url),
        tipo,
        cor,
        animacao: ANIMACOES.includes(entrada.animacao) ? entrada.animacao : 'nenhuma',
        botoes,
        planos,
        inicio: dataOuNull(entrada.inicio),
        fim: dataOuNull(entrada.fim),
        ativo: entrada.ativo !== false,
        ordem: Number.isFinite(Number(entrada.ordem)) ? Number(entrada.ordem) : 0,
        criado_em: existente.criado_em || new Date().toISOString(),
        atualizado_em: new Date().toISOString(),
    };
};

const lerLista = async () => {
    const reg = await prisma.siteConfig.findFirst({ where: { chave: CHAVE } });
    return Array.isArray(reg?.valor) ? reg.valor : [];
};

const salvarLista = async (lista) => {
    const reg = await prisma.siteConfig.findFirst({ where: { chave: CHAVE } });
    if (reg) {
        await prisma.siteConfig.update({ where: { id: reg.id }, data: { valor: lista } });
    } else {
        await prisma.siteConfig.create({ data: { chave: CHAVE, id_tenant: MASTER_TENANT_ID, valor: lista } });
    }
};

const ordenar = (lista) => [...lista].sort((a, b) => (a.ordem - b.ordem) || String(b.criado_em).localeCompare(String(a.criado_em)));

// GET /anuncios/saas  (master) - todos, inclusive desativados e fora do prazo
export const listarTodos = async (req, res) => {
    try {
        res.json(ordenar(await lerLista()));
    } catch (e) {
        console.error('[anuncios] listarTodos', e);
        res.status(500).json({ message: 'Erro ao carregar os anúncios.' });
    }
};

// POST /anuncios/saas  (master)
export const criar = async (req, res) => {
    try {
        const lista = await lerLista();
        if (lista.length >= MAX_ANUNCIOS) return res.status(400).json({ message: `Limite de ${MAX_ANUNCIOS} anúncios. Apague algum antes.` });
        const novo = limpar(req.body || {});
        if (!novo.titulo && !novo.texto) return res.status(400).json({ message: 'Escreva um título ou um texto.' });
        novo.id = `an_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        lista.push(novo);
        await salvarLista(lista);
        res.status(201).json(novo);
    } catch (e) {
        console.error('[anuncios] criar', e);
        res.status(500).json({ message: 'Erro ao salvar o anúncio.' });
    }
};

// PUT /anuncios/saas/:id  (master)
export const atualizar = async (req, res) => {
    try {
        const lista = await lerLista();
        const i = lista.findIndex((a) => a.id === req.params.id);
        if (i < 0) return res.status(404).json({ message: 'Anúncio não encontrado.' });
        const atualizado = limpar(req.body || {}, lista[i]);
        if (!atualizado.titulo && !atualizado.texto) return res.status(400).json({ message: 'Escreva um título ou um texto.' });
        lista[i] = atualizado;
        await salvarLista(lista);
        res.json(atualizado);
    } catch (e) {
        console.error('[anuncios] atualizar', e);
        res.status(500).json({ message: 'Erro ao salvar o anúncio.' });
    }
};

// DELETE /anuncios/saas/:id  (master)
export const apagar = async (req, res) => {
    try {
        const lista = await lerLista();
        const nova = lista.filter((a) => a.id !== req.params.id);
        if (nova.length === lista.length) return res.status(404).json({ message: 'Anúncio não encontrado.' });
        await salvarLista(nova);
        res.json({ ok: true });
    } catch (e) {
        console.error('[anuncios] apagar', e);
        res.status(500).json({ message: 'Erro ao apagar o anúncio.' });
    }
};

// GET /anuncios/ativos  (qualquer usuário logado) - só o que vale para a loja agora
export const listarAtivos = async (req, res) => {
    try {
        const lista = await lerLista();
        if (!lista.length) return res.json([]);

        const idTenant = Number(req.user?.id_tenant ?? req.tenantId);
        let plano = '';
        if (idTenant) {
            const loja = await prisma.tenants.findUnique({ where: { id: idTenant }, select: { plano: true } });
            plano = String(loja?.plano || '').trim().toUpperCase();
        }
        const agora = Date.now();

        const ativos = lista.filter((a) => {
            if (!a.ativo) return false;
            if (a.inicio && new Date(a.inicio).getTime() > agora) return false;
            if (a.fim && new Date(a.fim).getTime() < agora) return false;
            if (Array.isArray(a.planos) && a.planos.length && !a.planos.includes(plano)) return false;
            return true;
        });
        // A loja não precisa saber para quais planos o anúncio foi mirado
        res.json(ordenar(ativos).map(({ planos, ...resto }) => resto));
    } catch (e) {
        console.error('[anuncios] listarAtivos', e);
        res.json([]);
    }
};
