import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import sharedPrisma from '../config/prisma.js';
import {
    lerRegras, limparAdicionais, competenciaAtual, previaRevendedor,
    cobrarNoMercadoPago, situacaoFatura, verificarAtrasos,
    custoPlanoRevenda, aplicarLimitesDaLoja, aplicarPlanoRevendaNaLoja
} from '../services/revendaService.js';
import { MODULOS_PLANO, normalizarModulos, limparCacheModulos } from '../services/planoModulosService.js';
import { ipDe, descreverAparelho, listarAcessos } from '../services/suporteRevendaService.js';

// ============================================================================
// PORTAL DO REVENDEDOR (site separado, ex.: Vercel)
// Cadastro com aprovação, login próprio, lojas, faturas, link de indicação e aulas.
// Não usa loja (tenant): é montado em app.js antes do tenantResolver.
// ============================================================================

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)
const router = express.Router();

export const ADMIN_URL = () => (process.env.ADMIN_PUBLIC_URL || 'https://admin.azun.com.br').replace(/\/$/, '');
export const PORTAL_URL = () => (process.env.PORTAL_REVENDA_URL || 'https://revenda.azuntecnologia.com.br').replace(/\/$/, '');
const TIPO = 'REVENDEDOR';

const limiteAcesso = rateLimit({
    windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
    message: { message: 'Muitas tentativas. Espere alguns minutos e tente de novo.' }
});

const texto = (v, max = 255) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);
const soNumeros = (v, max = 20) => texto(String(v || '').replace(/\D/g, ''), max);
const emailValido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || ''));
const num = (v) => Number(v) || 0;

// Código do link de indicação: 6 letras/números fáceis de ler
export const novoCodigo = async () => {
    const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let t = 0; t < 20; t++) {
        let c = '';
        for (let i = 0; i < 6; i++) c += letras[crypto.randomInt(letras.length)];
        if (!(await prisma.revendedores.findUnique({ where: { codigo: c } }))) return c;
    }
    throw new Error('Não foi possível gerar o código.');
};

const linkIndicacao = (codigo) => (codigo ? `${ADMIN_URL()}/register?ref=${codigo}` : null);

const token = (r) => jwt.sign({ tipo: TIPO, id: r.id, v: r.sessao_versao }, process.env.JWT_SECRET, { expiresIn: '7d' });

const perfil = (r) => ({
    id: r.id, nome: r.nome, email: r.email, telefone: r.telefone, documento: r.documento,
    cidade: r.cidade, chave_pix: r.chave_pix, dia_vencimento: r.dia_vencimento,
    bloqueado: r.bloqueado, codigo: r.codigo, link_indicacao: linkIndicacao(r.codigo),
});

// ---------------------------------------------------------------- sessão
const protegerRevendedor = async (req, res, next) => {
    try {
        const auth = req.headers.authorization || '';
        const t = auth.startsWith('Bearer ') ? auth.slice(7) : null;
        if (!t) return res.status(401).json({ message: 'Entre na sua conta.' });
        const dados = jwt.verify(t, process.env.JWT_SECRET);
        if (dados.tipo !== TIPO) return res.status(401).json({ message: 'Entre na sua conta.' });
        const r = await prisma.revendedores.findUnique({ where: { id: Number(dados.id) } });
        if (!r || r.sessao_versao !== dados.v || r.status !== 'APROVADO' || !r.ativo) {
            return res.status(401).json({ message: 'Sua sessão terminou. Entre de novo.' });
        }
        req.revendedor = r;
        next();
    } catch {
        return res.status(401).json({ message: 'Sua sessão terminou. Entre de novo.' });
    }
};

// ---------------------------------------------------------------- público
// Cadastro: fica aguardando a Azun aprovar
router.post('/cadastro', limiteAcesso, async (req, res) => {
    try {
        const b = req.body || {};
        const nome = texto(b.nome);
        const email = texto(b.email)?.toLowerCase();
        const telefone = soNumeros(b.telefone);
        const senha = String(b.senha || '');
        if (!nome || !email || !telefone) return res.status(400).json({ message: 'Preencha nome, e-mail e WhatsApp.' });
        if (!emailValido(email)) return res.status(400).json({ message: 'E-mail inválido.' });
        if (senha.length < 8) return res.status(400).json({ message: 'A senha precisa ter pelo menos 8 caracteres.' });
        if (await prisma.revendedores.findUnique({ where: { email } })) {
            return res.status(400).json({ message: 'Já existe um cadastro com este e-mail. Entre ou fale com a Azun.' });
        }
        await prisma.revendedores.create({
            data: {
                nome, email, telefone,
                documento: soNumeros(b.documento),
                cidade: texto(b.cidade, 120),
                apresentacao: texto(b.apresentacao, 2000),
                senha_hash: await bcrypt.hash(senha, 10),
                status: 'PENDENTE',
            }
        });
        console.log(`[Portal revenda] Novo cadastro aguardando aprovação: ${nome} <${email}>`);
        res.status(201).json({ message: 'Cadastro recebido! A Azun vai analisar e avisar você pelo WhatsApp.' });
    } catch (e) {
        console.error('[Portal revenda] cadastro:', e.message);
        res.status(500).json({ message: 'Não foi possível enviar o cadastro agora.' });
    }
});

router.post('/entrar', limiteAcesso, async (req, res) => {
    try {
        const email = texto(req.body?.email)?.toLowerCase();
        const senha = String(req.body?.senha || '');
        const r = email ? await prisma.revendedores.findUnique({ where: { email } }) : null;
        const ok = r?.senha_hash ? await bcrypt.compare(senha, r.senha_hash) : false;
        if (!ok) return res.status(401).json({ message: 'E-mail ou senha incorretos.' });
        if (r.status === 'PENDENTE') return res.status(403).json({ code: 'PENDENTE', message: 'Seu cadastro ainda está em análise. A Azun avisa você assim que for aprovado.' });
        if (r.status === 'RECUSADO') return res.status(403).json({ code: 'RECUSADO', message: 'Seu cadastro não foi aprovado. Fale com a Azun para saber mais.' });
        if (!r.ativo) return res.status(403).json({ code: 'INATIVO', message: 'Seu acesso está desativado. Fale com a Azun.' });
        await prisma.revendedores.update({ where: { id: r.id }, data: { ultimo_acesso: new Date() } });
        res.json({ token: token(r), revendedor: perfil(r) });
    } catch (e) {
        console.error('[Portal revenda] entrar:', e.message);
        res.status(500).json({ message: 'Não foi possível entrar agora.' });
    }
});

// Convite (criado pela Azun): ver de quem é e criar a senha
router.get('/convite/:token', limiteAcesso, async (req, res) => {
    const r = await prisma.revendedores.findUnique({ where: { convite_token: String(req.params.token) } }).catch(() => null);
    if (!r || !r.convite_expira || r.convite_expira < new Date()) return res.status(404).json({ message: 'Este convite não vale mais. Peça um novo à Azun.' });
    res.json({ nome: r.nome, email: r.email });
});

router.post('/convite/:token', limiteAcesso, async (req, res) => {
    try {
        const senha = String(req.body?.senha || '');
        if (senha.length < 8) return res.status(400).json({ message: 'A senha precisa ter pelo menos 8 caracteres.' });
        const r = await prisma.revendedores.findUnique({ where: { convite_token: String(req.params.token) } });
        if (!r || !r.convite_expira || r.convite_expira < new Date()) return res.status(404).json({ message: 'Este convite não vale mais. Peça um novo à Azun.' });
        const atualizado = await prisma.revendedores.update({
            where: { id: r.id },
            data: {
                senha_hash: await bcrypt.hash(senha, 10),
                convite_token: null, convite_expira: null,
                status: 'APROVADO',
                codigo: r.codigo || await novoCodigo(),
                sessao_versao: { increment: 1 },
                ultimo_acesso: new Date(),
            }
        });
        res.json({ token: token(atualizado), revendedor: perfil(atualizado) });
    } catch (e) {
        console.error('[Portal revenda] convite:', e.message);
        res.status(500).json({ message: 'Não foi possível criar a senha agora.' });
    }
});

// Página de cadastro de loja: mostra "indicado por X"
router.get('/indicacao/:codigo', async (req, res) => {
    const r = await prisma.revendedores.findUnique({ where: { codigo: String(req.params.codigo).toUpperCase() } }).catch(() => null);
    if (!r || r.status !== 'APROVADO' || !r.ativo) return res.status(404).json({ message: 'Código não encontrado.' });
    res.json({ nome: r.nome });
});

// ---------------------------------------------------------------- área do revendedor
router.use(protegerRevendedor);

router.get('/eu', async (req, res) => {
    try {
        const r = req.revendedor;
        const [regras, planos, previa] = await Promise.all([
            lerRegras(),
            prisma.$queryRawUnsafe('SELECT nome, preco_mensal, preco_repasse FROM `Planos` WHERE ativo = 1 ORDER BY preco_mensal ASC'),
            previaRevendedor(r.id, competenciaAtual()),
        ]);
        const precos = planos.filter(p => num(p.preco_mensal) > 0).map(p => ({
            plano: p.nome,
            preco_site: num(p.preco_mensal),
            repasse: Math.max(regras.valor_minimo, p.preco_repasse === null ? regras.valor_minimo : num(p.preco_repasse)),
        }));
        res.json({
            revendedor: perfil(r),
            mes: { competencia: previa.competencia, lojas: previa.qtd_lojas, desconto: previa.desconto, total: previa.total },
            tabela: {
                valor_minimo: regras.valor_minimo, precos, adicionais: regras.adicionais, precos_modulo: regras.precos_modulo,
                faixas: regras.faixas, dias_bloqueio: regras.dias_bloqueio, primeiro_mes_gratis: regras.primeiro_mes_gratis,
                base_modulos: regras.base_modulos, base_caixas: regras.base_caixas, base_usuarios: regras.base_usuarios,
            },
        });
    } catch (e) {
        console.error('[Portal revenda] eu:', e.message);
        res.status(500).json({ message: 'Não foi possível carregar seus dados.' });
    }
});

router.put('/eu', async (req, res) => {
    try {
        const b = req.body || {};
        const data = {};
        if (b.telefone !== undefined) data.telefone = soNumeros(b.telefone);
        if (b.cidade !== undefined) data.cidade = texto(b.cidade, 120);
        if (b.chave_pix !== undefined) data.chave_pix = texto(b.chave_pix);
        if (b.nova_senha) {
            const ok = await bcrypt.compare(String(b.senha_atual || ''), req.revendedor.senha_hash || '');
            if (!ok) return res.status(400).json({ message: 'A senha atual está errada.' });
            if (String(b.nova_senha).length < 8) return res.status(400).json({ message: 'A nova senha precisa ter pelo menos 8 caracteres.' });
            data.senha_hash = await bcrypt.hash(String(b.nova_senha), 10);
            data.sessao_versao = { increment: 1 };
        }
        const r = await prisma.revendedores.update({ where: { id: req.revendedor.id }, data });
        res.json({ revendedor: perfil(r), token: data.senha_hash ? token(r) : undefined });
    } catch (e) {
        console.error('[Portal revenda] salvar perfil:', e.message);
        res.status(500).json({ message: 'Não foi possível salvar.' });
    }
});

router.get('/lojas', async (req, res) => {
    try {
        const previa = await previaRevendedor(req.revendedor.id, competenciaAtual());
        const lojas = await prisma.tenants.findMany({
            where: { id_revendedor: req.revendedor.id, deletado_em: null },
            select: {
                id: true, nome_fantasia: true, slug: true, plano: true, ativo: true, criado_em: true, revenda_preco_cliente: true, revenda_adicionais: true,
                id_revenda_plano: true, revenda_suspensa: true, revenda_suporte_autorizado: true, limite_caixas: true, limite_usuarios: true,
                revenda_plano: { select: { nome: true } }
            },
            orderBy: { nome_fantasia: 'asc' }
        });
        res.json(lojas.map(l => {
            const linha = previa.linhas.find(x => x.id_loja === l.id);
            return {
                id: l.id, nome: l.nome_fantasia, slug: l.slug, plano: l.revenda_plano?.nome || l.plano, plano_azun: l.plano, ativo: l.ativo, criado_em: l.criado_em,
                id_revenda_plano: l.id_revenda_plano, suspensa: l.revenda_suspensa, suporte_autorizado: l.revenda_suporte_autorizado,
                limite_caixas: l.limite_caixas, limite_usuarios: l.limite_usuarios,
                preco_cliente: l.revenda_preco_cliente === null ? null : num(l.revenda_preco_cliente),
                adicionais: limparAdicionais(l.revenda_adicionais),
                repasse_mes: linha ? linha.total : 0,
                primeiro_mes_gratis: !!linha?.primeiro_mes_gratis,
            };
        }));
    } catch (e) {
        console.error('[Portal revenda] lojas:', e.message);
        res.status(500).json({ message: 'Não foi possível carregar suas lojas.' });
    }
});

router.get('/faturas', async (req, res) => {
    try {
        await verificarAtrasos(req.revendedor.id);
        const regras = await lerRegras();
        const faturas = await prisma.revenda_faturas.findMany({
            where: { id_revendedor: req.revendedor.id, status: { not: 'CANCELADA' } },
            orderBy: { competencia: 'desc' }, take: 24
        });
        res.json(faturas.map(f => ({
            id: f.id, competencia: f.competencia, valor: num(f.valor), status: f.status, vencimento: f.vencimento, pago_em: f.pago_em,
            pix_copia_cola: f.status === 'PENDENTE' ? f.pix_copia_cola : null,
            url_pagamento: f.status === 'PENDENTE' ? f.url_pagamento : null,
            linhas: (f.itens?.linhas || []).map(l => ({ loja: l.loja, plano: l.plano, total: l.total, gratis: l.primeiro_mes_gratis })),
            situacao: situacaoFatura(f, regras),
        })));
    } catch (e) {
        console.error('[Portal revenda] faturas:', e.message);
        res.status(500).json({ message: 'Não foi possível carregar suas faturas.' });
    }
});

router.post('/faturas/:id/pix', async (req, res) => {
    try {
        const f = await prisma.revenda_faturas.findUnique({ where: { id: Number(req.params.id) } });
        if (!f || f.id_revendedor !== req.revendedor.id) return res.status(404).json({ message: 'Fatura não encontrada.' });
        const pago = await cobrarNoMercadoPago(f.id, 'PIX');
        res.json({ pix_copia_cola: pago.pix_copia_cola, url_pagamento: pago.url_pagamento });
    } catch (e) {
        console.error('[Portal revenda] pix:', e?.response?.data || e.message);
        res.status(e.status || 500).json({ message: e.status ? e.message : 'Não foi possível gerar o Pix agora.' });
    }
});

// ---------------------------------------------------------------- planos do revendedor
const dadosPlano = (b = {}, regras) => {
    const modulos = [...new Set([...(normalizarModulos(b.modulos) || []), ...regras.base_modulos])].filter(m => MODULOS_PLANO.includes(m));
    return {
        nome: texto(b.nome, 120),
        descricao: texto(b.descricao, 1000),
        preco_cliente: b.preco_cliente === '' || b.preco_cliente === null || b.preco_cliente === undefined ? null : Math.max(0, num(b.preco_cliente)),
        modulos,
        limite_caixas: Math.min(50, Math.max(1, Math.floor(num(b.limite_caixas) || 1))),
        limite_usuarios: Math.min(200, Math.max(1, Math.floor(num(b.limite_usuarios) || 1))),
        limite_produtos: b.limite_produtos === '' || b.limite_produtos === null || b.limite_produtos === undefined ? null : Math.max(1, Math.floor(num(b.limite_produtos))),
        ativo: b.ativo === undefined ? true : !!b.ativo,
    };
};

router.get('/planos', async (req, res) => {
    try {
        const regras = await lerRegras();
        const planos = await prisma.revenda_planos.findMany({
            where: { id_revendedor: req.revendedor.id },
            include: { _count: { select: { lojas: true } } },
            orderBy: [{ ativo: 'desc' }, { nome: 'asc' }]
        });
        res.json(planos.map(p => ({
            id: p.id, nome: p.nome, descricao: p.descricao, preco_cliente: p.preco_cliente === null ? null : num(p.preco_cliente),
            modulos: normalizarModulos(p.modulos) || [], limite_caixas: p.limite_caixas, limite_usuarios: p.limite_usuarios, limite_produtos: p.limite_produtos,
            ativo: p.ativo, lojas: p._count.lojas, custo: custoPlanoRevenda(p, regras),
        })));
    } catch (e) {
        console.error('[Portal revenda] planos:', e.message);
        res.status(500).json({ message: 'Não foi possível carregar seus planos.' });
    }
});

router.post('/planos', async (req, res) => {
    try {
        const regras = await lerRegras();
        const dados = dadosPlano(req.body, regras);
        if (!dados.nome) return res.status(400).json({ message: 'Dê um nome ao plano.' });
        if (await prisma.revenda_planos.count({ where: { id_revendedor: req.revendedor.id } }) >= 30) return res.status(400).json({ message: 'Limite de 30 planos.' });
        const p = await prisma.revenda_planos.create({ data: { ...dados, id_revendedor: req.revendedor.id } });
        res.status(201).json({ id: p.id });
    } catch (e) {
        console.error('[Portal revenda] criar plano:', e.message);
        res.status(500).json({ message: 'Não foi possível criar o plano.' });
    }
});

router.put('/planos/:id', async (req, res) => {
    try {
        const p = await prisma.revenda_planos.findUnique({ where: { id: Number(req.params.id) } });
        if (!p || p.id_revendedor !== req.revendedor.id) return res.status(404).json({ message: 'Plano não encontrado.' });
        const dados = dadosPlano(req.body, await lerRegras());
        if (!dados.nome) return res.status(400).json({ message: 'Dê um nome ao plano.' });
        await prisma.revenda_planos.update({ where: { id: p.id }, data: dados });
        // As lojas neste plano recebem os novos limites e módulos
        const lojas = await prisma.tenants.findMany({ where: { id_revenda_plano: p.id }, select: { id: true } });
        for (const l of lojas) await aplicarPlanoRevendaNaLoja(l.id);
        limparCacheModulos();
        res.json({ id: p.id, lojas_atualizadas: lojas.length });
    } catch (e) {
        console.error('[Portal revenda] salvar plano:', e.message);
        res.status(500).json({ message: 'Não foi possível salvar o plano.' });
    }
});

router.delete('/planos/:id', async (req, res) => {
    const p = await prisma.revenda_planos.findUnique({ where: { id: Number(req.params.id) }, include: { _count: { select: { lojas: true } } } });
    if (!p || p.id_revendedor !== req.revendedor.id) return res.status(404).json({ message: 'Plano não encontrado.' });
    if (p._count.lojas > 0) return res.status(400).json({ message: 'Há lojas neste plano. Troque o plano delas antes de apagar.' });
    await prisma.revenda_planos.delete({ where: { id: p.id } });
    res.json({ ok: true });
});

// ---------------------------------------------------------------- controle das lojas dele
const minhaLoja = async (req, res) => {
    const loja = await prisma.tenants.findUnique({ where: { id: Number(req.params.id) }, select: { id: true, id_revendedor: true, revenda_adicionais: true, slug: true, nome_fantasia: true, revenda_suporte_autorizado: true, ativo: true } });
    if (!loja || loja.id_revendedor !== req.revendedor.id) { res.status(404).json({ message: 'Loja não encontrada.' }); return null; }
    return loja;
};

router.put('/lojas/:id', async (req, res) => {
    try {
        const loja = await minhaLoja(req, res);
        if (!loja) return;
        const b = req.body || {};
        const data = {};
        if (b.id_revenda_plano !== undefined) {
            if (b.id_revenda_plano === null || b.id_revenda_plano === '') data.id_revenda_plano = null;
            else {
                const p = await prisma.revenda_planos.findUnique({ where: { id: Number(b.id_revenda_plano) } });
                if (!p || p.id_revendedor !== req.revendedor.id || !p.ativo) return res.status(400).json({ message: 'Plano não encontrado.' });
                data.id_revenda_plano = p.id;
            }
        }
        if (b.preco_cliente !== undefined) data.revenda_preco_cliente = b.preco_cliente === '' || b.preco_cliente === null ? null : Math.max(0, num(b.preco_cliente));
        if (b.adicionais !== undefined) data.revenda_adicionais = limparAdicionais(b.adicionais);
        if (b.suspensa !== undefined) data.revenda_suspensa = !!b.suspensa;

        await prisma.tenants.update({ where: { id: loja.id }, data });
        if (data.id_revenda_plano !== undefined) await aplicarPlanoRevendaNaLoja(loja.id);
        else if (data.revenda_adicionais !== undefined) await aplicarLimitesDaLoja(loja.id, loja.revenda_adicionais, data.revenda_adicionais);
        limparCacheModulos();
        res.json({ ok: true });
    } catch (e) {
        console.error('[Portal revenda] salvar loja:', e.message);
        res.status(500).json({ message: 'Não foi possível salvar a loja.' });
    }
});

// Entrar na loja para dar suporte: só se a loja autorizou; vale 2 horas e fica registrado
router.post('/lojas/:id/suporte', async (req, res) => {
    try {
        const loja = await minhaLoja(req, res);
        if (!loja) return;
        if (!loja.ativo) return res.status(400).json({ message: 'Esta loja está inativa.' });
        if (!loja.revenda_suporte_autorizado) return res.status(403).json({ code: 'SEM_AUTORIZACAO', message: 'A loja ainda não autorizou o acesso de suporte. Peça ao dono para ligar em "Minha Assinatura".' });
        const motivo = texto(req.body?.motivo, 255);
        if (!motivo) return res.status(400).json({ message: 'Diga o motivo do acesso. Ele fica registrado para a loja ver.' });
        const acesso = await prisma.revenda_suporte_acessos.create({
            data: {
                id_revendedor: req.revendedor.id, id_tenant: loja.id, motivo,
                nome_revendedor: String(req.revendedor.nome || '').slice(0, 150),
                ip: ipDe(req),
                aparelho: descreverAparelho(req.headers['user-agent']),
                expira_em: new Date(Date.now() + 2 * 3600 * 1000),
            }
        });
        const t = jwt.sign({ tipo: 'SUPORTE_REVENDA', id_tenant: loja.id, id_acesso: acesso.id, id_revendedor: req.revendedor.id }, process.env.JWT_SECRET, { expiresIn: '2h' });
        const dados = new URLSearchParams({ t, tenant: String(loja.id), slug: loja.slug || '', loja: loja.nome_fantasia || '', quem: req.revendedor.nome });
        console.log(`[Portal revenda] Suporte: ${req.revendedor.nome} entrou na loja ${loja.id} (${motivo})`);
        res.json({ url: `${ADMIN_URL()}/suporte-revenda#${dados.toString()}`, expira_em: acesso.expira_em });
    } catch (e) {
        console.error('[Portal revenda] suporte:', e.message);
        res.status(500).json({ message: 'Não foi possível abrir o acesso de suporte.' });
    }
});

// Histórico dos acessos de suporte que ele fez nesta loja
router.get('/lojas/:id/suportes', async (req, res) => {
    try {
        const loja = await minhaLoja(req, res);
        if (!loja) return;
        res.json(await listarAcessos({ id_tenant: loja.id, id_revendedor: req.revendedor.id }));
    } catch (e) {
        console.error('[Portal revenda] histórico de suporte:', e.message);
        res.status(500).json({ message: 'Não foi possível carregar o histórico.' });
    }
});

// Progresso das aulas
const ID_AULA = /^[a-z0-9-]{1,80}$/;
router.get('/aprender', (req, res) => {
    let p = req.revendedor.aprender_progresso;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch { p = null; } }
    res.json({ feitas: Array.isArray(p?.feitas) ? p.feitas : [] });
});
router.put('/aprender', async (req, res) => {
    const feitas = [...new Set((Array.isArray(req.body?.feitas) ? req.body.feitas : []).map(String).filter(x => ID_AULA.test(x)))].slice(0, 300);
    await prisma.revendedores.update({ where: { id: req.revendedor.id }, data: { aprender_progresso: { feitas, atualizado_em: new Date().toISOString() } } });
    res.json({ feitas });
});

export default router;
