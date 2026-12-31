import express from 'express';
import sharedPrisma from '../config/prisma.js';
import { protect, admin } from '../middlewares/authMiddleware.js';
import { TENANT_MASTER, limparCacheModulos } from '../services/planoModulosService.js';
import {
    lerRegras, salvarRegras, limparAdicionais, competenciaAtual, competenciaValida,
    previaRevendedor, gerarFatura, gerarFaturasDoMes, cobrarNoMercadoPago, marcarFaturaPaga,
    verificarAtrasos, situacaoFatura, aplicarLimitesDaLoja
} from '../services/revendaService.js';
import { novoCodigo, PORTAL_URL } from './portalRevendaRoutes.js';
import crypto from 'node:crypto';

// ============================================================================
// REVENDA (Gestão SaaS): revendedores, lojas deles, regras de preço e faturas
// Só a loja master (Azun) acessa.
// ============================================================================

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)
const router = express.Router();

const soMaster = (req, res, next) => {
    if (Number(req.tenantId) !== TENANT_MASTER) return res.status(403).json({ message: 'Acesso negado.' });
    next();
};
router.use(protect, admin, soMaster);

const num = (v) => Number(v) || 0;
const texto = (v, max = 255) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);

// Nunca manda senha nem convite para a tela
const publico = (r) => {
    if (!r) return r;
    const { senha_hash, convite_token, aprender_progresso, ...resto } = r;
    return { ...resto, tem_senha: !!senha_hash, convite_aberto: !!(convite_token && r.convite_expira > new Date()) };
};

const erro = (res, e, msg) => {
    console.error(`[Revenda] ${msg}:`, e?.response?.data || e?.message || e);
    res.status(e?.status || 500).json({ message: e?.status ? e.message : msg });
};

const dadosRevendedor = (b = {}) => ({
    nome: texto(b.nome) || undefined,
    documento: texto(String(b.documento || '').replace(/\D/g, ''), 20),
    email: texto(b.email),
    telefone: texto(String(b.telefone || '').replace(/\D/g, ''), 20),
    chave_pix: texto(b.chave_pix),
    dia_vencimento: Math.min(28, Math.max(1, Math.floor(num(b.dia_vencimento) || 10))),
    ativo: b.ativo === undefined ? undefined : !!b.ativo,
    observacoes: texto(b.observacoes, 2000),
});

// ---------------------------------------------------------------- regras
router.get('/regras', async (req, res) => {
    try {
        const [regras, planos] = await Promise.all([
            lerRegras(),
            prisma.$queryRawUnsafe('SELECT id, nome, preco_mensal, preco_repasse, ativo FROM `Planos` ORDER BY preco_mensal ASC'),
        ]);
        res.json({ regras, planos: planos.map(p => ({ ...p, preco_mensal: num(p.preco_mensal), preco_repasse: p.preco_repasse === null ? null : num(p.preco_repasse), ativo: !!Number(p.ativo) })) });
    } catch (e) { erro(res, e, 'Erro ao ler as regras da revenda'); }
});

router.put('/regras', async (req, res) => {
    try {
        const regras = await salvarRegras(req.body?.regras || {});
        // Preço de repasse de cada plano (vazio = valor mínimo)
        for (const p of (Array.isArray(req.body?.planos) ? req.body.planos : [])) {
            const valor = p.preco_repasse === '' || p.preco_repasse === null || p.preco_repasse === undefined ? null : Math.max(0, num(p.preco_repasse));
            await prisma.$executeRawUnsafe('UPDATE `Planos` SET `preco_repasse` = ? WHERE `id` = ?', valor, Number(p.id));
        }
        res.json({ regras });
    } catch (e) { erro(res, e, 'Erro ao salvar as regras da revenda'); }
});

// ---------------------------------------------------------------- revendedores
router.get('/revendedores', async (req, res) => {
    try {
        const competencia = competenciaValida(req.query.competencia) ? req.query.competencia : competenciaAtual();
        await verificarAtrasos();
        const [regras, revendedores] = await Promise.all([
            lerRegras(),
            prisma.revendedores.findMany({ orderBy: [{ status: 'asc' }, { ativo: 'desc' }, { nome: 'asc' }] }),
        ]);
        const faturas = await prisma.revenda_faturas.findMany({ where: { competencia } });
        const lista = [];
        for (const r of revendedores) {
            const previa = await previaRevendedor(r.id, competencia, { regras });
            const fatura = faturas.find(f => f.id_revendedor === r.id) || null;
            lista.push({
                ...publico(r),
                qtd_lojas: previa.qtd_lojas,
                desconto: previa.desconto,
                previa_total: previa.total,
                fatura: fatura ? { id: fatura.id, valor: num(fatura.valor), status: fatura.status, vencimento: fatura.vencimento, situacao: situacaoFatura(fatura, regras) } : null,
            });
        }
        res.json({ competencia, revendedores: lista });
    } catch (e) { erro(res, e, 'Erro ao listar os revendedores'); }
});

router.post('/revendedores', async (req, res) => {
    try {
        const dados = dadosRevendedor(req.body);
        if (!dados.nome) return res.status(400).json({ message: 'Informe o nome do revendedor.' });
        if (dados.email) dados.email = dados.email.toLowerCase();
        if (dados.email && await prisma.revendedores.findUnique({ where: { email: dados.email } })) return res.status(400).json({ message: 'Já existe um revendedor com este e-mail.' });
        const r = await prisma.revendedores.create({ data: { ...dados, ativo: dados.ativo ?? true, status: 'APROVADO', codigo: await novoCodigo() } });
        res.status(201).json(publico(r));
    } catch (e) { erro(res, e, 'Erro ao cadastrar o revendedor'); }
});

router.put('/revendedores/:id', async (req, res) => {
    try {
        const dados = dadosRevendedor(req.body);
        if (req.body.nome !== undefined && !dados.nome) return res.status(400).json({ message: 'Informe o nome do revendedor.' });
        if (dados.email) {
            dados.email = dados.email.toLowerCase();
            const outro = await prisma.revendedores.findUnique({ where: { email: dados.email } });
            if (outro && outro.id !== Number(req.params.id)) return res.status(400).json({ message: 'Já existe um revendedor com este e-mail.' });
        }
        const r = await prisma.revendedores.update({ where: { id: Number(req.params.id) }, data: dados });
        limparCacheModulos();
        res.json(publico(r));
    } catch (e) { erro(res, e, 'Erro ao salvar o revendedor'); }
});

// Apagar só sem lojas; com lojas, desative
router.delete('/revendedores/:id', async (req, res) => {
    try {
        const id = Number(req.params.id);
        const lojas = await prisma.tenants.count({ where: { id_revendedor: id } });
        if (lojas > 0) return res.status(400).json({ message: 'Este revendedor tem lojas. Tire as lojas dele ou desative o cadastro.' });
        await prisma.revendedores.delete({ where: { id } });
        res.json({ ok: true });
    } catch (e) { erro(res, e, 'Erro ao apagar o revendedor'); }
});

// Detalhe: lojas com o cálculo do mês e as faturas
router.get('/revendedores/:id', async (req, res) => {
    try {
        const id = Number(req.params.id);
        const competencia = competenciaValida(req.query.competencia) ? req.query.competencia : competenciaAtual();
        const r = await prisma.revendedores.findUnique({ where: { id } });
        if (!r) return res.status(404).json({ message: 'Revendedor não encontrado.' });
        const regras = await lerRegras();
        const [previa, faturas, lojas] = await Promise.all([
            previaRevendedor(id, competencia, { regras }),
            prisma.revenda_faturas.findMany({ where: { id_revendedor: id }, orderBy: { competencia: 'desc' }, take: 24 }),
            prisma.tenants.findMany({ where: { id_revendedor: id }, select: { id: true, nome_fantasia: true, slug: true, plano: true, ativo: true, revenda_preco_cliente: true, revenda_adicionais: true, criado_em: true } }),
        ]);
        res.json({
            revendedor: publico(r),
            competencia,
            previa,
            lojas: lojas.map(l => ({ ...l, revenda_preco_cliente: l.revenda_preco_cliente === null ? null : num(l.revenda_preco_cliente), revenda_adicionais: limparAdicionais(l.revenda_adicionais) })),
            faturas: faturas.map(f => ({ ...f, valor: num(f.valor), situacao: situacaoFatura(f, regras) })),
        });
    } catch (e) { erro(res, e, 'Erro ao abrir o revendedor'); }
});

// ---------------------------------------------------------------- portal: aprovar, recusar, convite
router.post('/revendedores/:id/aprovar', async (req, res) => {
    try {
        const r = await prisma.revendedores.findUnique({ where: { id: Number(req.params.id) } });
        if (!r) return res.status(404).json({ message: 'Revendedor não encontrado.' });
        const a = await prisma.revendedores.update({ where: { id: r.id }, data: { status: 'APROVADO', ativo: true, codigo: r.codigo || await novoCodigo() } });
        res.json(publico(a));
    } catch (e) { erro(res, e, 'Erro ao aprovar o revendedor'); }
});

router.post('/revendedores/:id/recusar', async (req, res) => {
    try {
        const a = await prisma.revendedores.update({ where: { id: Number(req.params.id) }, data: { status: 'RECUSADO', sessao_versao: { increment: 1 } } });
        res.json(publico(a));
    } catch (e) { erro(res, e, 'Erro ao recusar o revendedor'); }
});

// Link para o revendedor criar (ou trocar) a senha do portal. Vale 7 dias.
router.post('/revendedores/:id/convite', async (req, res) => {
    try {
        const r = await prisma.revendedores.findUnique({ where: { id: Number(req.params.id) } });
        if (!r) return res.status(404).json({ message: 'Revendedor não encontrado.' });
        if (!r.email) return res.status(400).json({ message: 'Cadastre o e-mail do revendedor antes: é o login dele.' });
        const convite = crypto.randomBytes(24).toString('hex');
        await prisma.revendedores.update({ where: { id: r.id }, data: { convite_token: convite, convite_expira: new Date(Date.now() + 7 * 86400000) } });
        res.json({ link: `${PORTAL_URL()}/#/convite/${convite}`, expira_em_dias: 7 });
    } catch (e) { erro(res, e, 'Erro ao gerar o convite'); }
});

// ---------------------------------------------------------------- lojas
// Todas as lojas (menos a Azun), para escolher qual entra no revendedor
router.get('/lojas', async (req, res) => {
    try {
        const lojas = await prisma.tenants.findMany({
            where: { id: { not: TENANT_MASTER }, deletado_em: null },
            select: { id: true, nome_fantasia: true, slug: true, plano: true, ativo: true, id_revendedor: true },
            orderBy: { nome_fantasia: 'asc' }
        });
        res.json(lojas);
    } catch (e) { erro(res, e, 'Erro ao listar as lojas'); }
});

// Liga/desliga a loja do revendedor e salva preço informado e adicionais
router.put('/lojas/:id', async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (id === TENANT_MASTER) return res.status(400).json({ message: 'A loja da Azun não entra na revenda.' });
        const b = req.body || {};
        const data = {};
        if (b.id_revendedor !== undefined) {
            if (b.id_revendedor === null || b.id_revendedor === '') data.id_revendedor = null;
            else {
                const r = await prisma.revendedores.findUnique({ where: { id: Number(b.id_revendedor) } });
                if (!r) return res.status(400).json({ message: 'Revendedor não encontrado.' });
                data.id_revendedor = r.id;
            }
        }
        if (b.revenda_preco_cliente !== undefined) data.revenda_preco_cliente = b.revenda_preco_cliente === '' || b.revenda_preco_cliente === null ? null : Math.max(0, num(b.revenda_preco_cliente));
        if (b.adicionais !== undefined) data.revenda_adicionais = limparAdicionais(b.adicionais);
        if (data.id_revendedor === null) data.revenda_adicionais = null;

        const anterior = await prisma.tenants.findUnique({ where: { id }, select: { revenda_adicionais: true } });
        if (!anterior) return res.status(404).json({ message: 'Loja não encontrada.' });
        const loja = await prisma.tenants.update({
            where: { id }, data,
            select: { id: true, nome_fantasia: true, plano: true, id_revendedor: true, revenda_preco_cliente: true, revenda_adicionais: true }
        });
        if (data.revenda_adicionais !== undefined) await aplicarLimitesDaLoja(id, anterior.revenda_adicionais, data.revenda_adicionais);
        limparCacheModulos();
        res.json({ ...loja, revenda_adicionais: limparAdicionais(loja.revenda_adicionais) });
    } catch (e) { erro(res, e, 'Erro ao salvar a loja'); }
});

// ---------------------------------------------------------------- faturas
router.get('/faturas', async (req, res) => {
    try {
        const competencia = competenciaValida(req.query.competencia) ? req.query.competencia : competenciaAtual();
        await verificarAtrasos();
        const regras = await lerRegras();
        const faturas = await prisma.revenda_faturas.findMany({
            where: { competencia },
            include: { revendedor: { select: { id: true, nome: true, telefone: true, email: true, bloqueado: true } } },
            orderBy: { vencimento: 'asc' }
        });
        const lista = faturas.map(f => ({ ...f, valor: num(f.valor), situacao: situacaoFatura(f, regras) }));
        const soma = (st) => lista.filter(f => f.status === st).reduce((s, f) => s + f.valor, 0);
        res.json({ competencia, faturas: lista, resumo: { total: soma('PENDENTE') + soma('PAGO'), pago: soma('PAGO'), aberto: soma('PENDENTE') } });
    } catch (e) { erro(res, e, 'Erro ao listar as faturas'); }
});

router.post('/faturas/gerar', async (req, res) => {
    try {
        const competencia = competenciaValida(req.body?.competencia) ? req.body.competencia : competenciaAtual();
        const resultado = req.body?.id_revendedor
            ? [{ id_revendedor: Number(req.body.id_revendedor), ...(await gerarFatura(req.body.id_revendedor, competencia)) }]
            : await gerarFaturasDoMes(competencia);
        await verificarAtrasos();
        res.json({ competencia, resultado });
    } catch (e) { erro(res, e, 'Erro ao gerar as faturas'); }
});

router.post('/faturas/:id/cobrar', async (req, res) => {
    try {
        const f = await cobrarNoMercadoPago(req.params.id, req.body?.metodo === 'BOLETO' ? 'BOLETO' : 'PIX');
        res.json({ ...f, valor: num(f.valor) });
    } catch (e) { erro(res, e, 'Erro ao gerar a cobrança no Mercado Pago'); }
});

router.post('/faturas/:id/pagar', async (req, res) => {
    try {
        const f = await marcarFaturaPaga(req.params.id);
        res.json({ ...f, valor: num(f.valor) });
    } catch (e) { erro(res, e, 'Erro ao marcar a fatura como paga'); }
});

router.post('/faturas/:id/cancelar', async (req, res) => {
    try {
        const f = await prisma.revenda_faturas.update({ where: { id: Number(req.params.id) }, data: { status: 'CANCELADA' } });
        await verificarAtrasos(f.id_revendedor);
        res.json({ ...f, valor: num(f.valor) });
    } catch (e) { erro(res, e, 'Erro ao cancelar a fatura'); }
});

export default router;
