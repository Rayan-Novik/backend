// =============================================================================
// Clientes e crediário para o PDV de computador (autenticado pelo token do caixa)
// GET  /api/pdv/caixas/clientes?q=            busca com a situação do crediário
// GET  /api/pdv/caixas/clientes/:id/crediario  resumo + parcelas em aberto
// POST /api/pdv/caixas/crediario/verificar     confere limite/bloqueio antes da venda
// POST /api/pdv/caixas/crediario/receber       recebe parcelas no caixa
// =============================================================================
import prisma from '../../config/prisma.js';
import { decrypt } from '../../utils/crypto.js';
import crediario from '../../services/crediarioService.js';
import { baixarContaReceber } from '../../services/financialService.js';

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const dec = (v) => { try { return v ? decrypt(v) : ''; } catch { return ''; } };
const so = (v) => String(v || '').replace(/\D/g, '');
const EM_ABERTO = ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'];

const formatarDoc = (d) => d.length === 11 ? d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')
    : d.length === 14 ? d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5') : d;

// Loja do caixa pelo token; caixa excluído/desativado não entra
const lojaDoCaixa = async (req) => {
    // PDV no navegador: usuário logado com permissão de PDV (rota com protect)
    if (req._pdvWeb) return req.tenantId ? { id_tenant: Number(req.tenantId), caixa: null } : null;
    const token = req.query.token || req.headers['x-token-caixa'] || req.headers['authorization']?.replace('Bearer ', '');
    if (!token) return null;
    const caixa = await prisma.pdv_caixas.findFirst({ where: { token_conexao: String(token), ativo: true } });
    return caixa ? { id_tenant: Number(caixa.tenant_id), caixa } : null;
};

const semCrediario = (res) => res.status(503).json({ message: crediario.MSG_PRISMA });

const resumoCrediario = async (id_tenant, id_usuario, ctx) => {
    const r = await crediario.resumoCliente(id_tenant, id_usuario, ctx);
    const liberado = r.cadastrado || r.limite > 0;
    return { liberado, limite: r.limite, usado: r.usado, disponivel: r.disponivel, bloqueado: r.bloqueado, motivo_bloqueio: r.motivo_bloqueio, parcelas_abertas: r.parcelas_abertas, parcelas_atrasadas: r.parcelas_atrasadas, valor_atrasado: r.valor_atrasado, maior_atraso_dias: r.maior_atraso_dias };
};

export const buscarClientesCaixa = async (req, res) => {
    try {
        const loja = await lojaDoCaixa(req);
        if (!loja) return res.status(401).json({ message: 'Token de caixa inválido.' });
        const { id_tenant } = loja;
        const q = String(req.query.q || '').trim();
        const qLow = q.toLowerCase(); const qDig = so(q);
        const dono = await prisma.tenants.findUnique({ where: { id: id_tenant }, select: { email: true } });
        const usuarios = await prisma.usuarios.findMany({
            where: { id_tenant, NOT: [{ email: { endsWith: '@pdv.padrao' } }, { email: { endsWith: '@sistema.interno' } }] },
            select: { id_usuario: true, nome_completo: true, email: true, cpf_criptografado: true, telefone_criptografado: true },
            orderBy: { nome_completo: 'asc' }, take: 2000
        });
        const achados = [];
        for (const u of usuarios) {
            if (dono?.email && u.email.toLowerCase() === dono.email.toLowerCase()) continue;
            const doc = so(dec(u.cpf_criptografado)); const tel = so(dec(u.telefone_criptografado));
            const ok = !q || (u.nome_completo || '').toLowerCase().includes(qLow) || u.email.toLowerCase().includes(qLow)
                || (qDig.length >= 3 && (doc.includes(qDig) || tel.includes(qDig)));
            if (!ok) continue;
            achados.push({ id_usuario: u.id_usuario, nome: u.nome_completo, cpf_cnpj: formatarDoc(doc), telefone: tel, email: /@(cliente\.sem\.email|pdv\.padrao)$/i.test(u.email) ? '' : u.email });
            if (achados.length >= 30) break;
        }
        if (crediario.crediarioDisponivel()) {
            const config = await crediario.getConfig(id_tenant);
            const fins = await crediario.finalizadorasCrediario(id_tenant);
            for (const c of achados) c.crediario = await resumoCrediario(id_tenant, c.id_usuario, { config, fins });
        }
        res.json({ clientes: achados });
    } catch (e) {
        console.error('[PDV clientes] buscar:', e);
        res.status(500).json({ message: 'Erro ao buscar clientes.' });
    }
};

export const crediarioClienteCaixa = async (req, res) => {
    try {
        const loja = await lojaDoCaixa(req);
        if (!loja) return res.status(401).json({ message: 'Token de caixa inválido.' });
        if (!crediario.crediarioDisponivel()) return semCrediario(res);
        const { id_tenant } = loja;
        const id_usuario = Number(req.params.id);
        const u = await prisma.usuarios.findFirst({ where: { id_usuario, id_tenant }, select: { id_usuario: true, nome_completo: true } });
        if (!u) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        const config = await crediario.getConfig(id_tenant);
        const fins = await crediario.finalizadorasCrediario(id_tenant);
        const resumo = await resumoCrediario(id_tenant, id_usuario, { config, fins });
        const contas = fins.length ? await prisma.financeiro_contas_receber.findMany({
            where: { id_tenant, id_usuario, id_finalizadora: { in: fins.map(f => f.id) }, status: { in: EM_ABERTO } },
            orderBy: { data_vencimento: 'asc' }
        }) : [];
        const parcelas = contas.map(c => {
            const v = crediario.valorAtualizado(c, config);
            return { id: c.id, descricao: c.descricao, vencimento: c.data_vencimento, saldo: r2(c.saldo_restante), multa: v.multa, juros: v.juros, total: v.total, dias_atraso: v.dias_atraso };
        });
        res.json({ cliente: { id_usuario, nome: u.nome_completo }, resumo, parcelas, total_devido: r2(parcelas.reduce((a, p) => a + p.total, 0)) });
    } catch (e) {
        console.error('[PDV clientes] crediário:', e);
        res.status(500).json({ message: 'Erro ao consultar o crediário.' });
    }
};

export const verificarCrediarioCaixa = async (req, res) => {
    try {
        const loja = await lojaDoCaixa(req);
        if (!loja) return res.status(401).json({ message: 'Token de caixa inválido.' });
        if (!crediario.crediarioDisponivel()) return semCrediario(res);
        const r = await crediario.verificarCompra(loja.id_tenant, req.body?.id_usuario, req.body?.valor);
        res.json({ ok: true, disponivel: r.disponivel, limite: r.limite });
    } catch (e) {
        if (e.crediario || e instanceof crediario.CrediarioError) return res.status(400).json({ ok: false, message: e.message });
        console.error('[PDV clientes] verificar:', e);
        res.status(500).json({ ok: false, message: 'Erro ao conferir o crediário.' });
    }
};

// Recebe um valor do cliente e quita as parcelas mais antigas primeiro (com multa e juros do atraso)
export const receberCrediarioCaixa = async (req, res) => {
    try {
        const loja = await lojaDoCaixa(req);
        if (!loja) return res.status(401).json({ message: 'Token de caixa inválido.' });
        if (!crediario.crediarioDisponivel()) return semCrediario(res);
        const { id_tenant, caixa } = loja;
        const id_usuario = Number(req.body?.id_usuario);
        let restante = r2(req.body?.valor);
        const id_finalizadora = String(req.body?.id_finalizadora || '');
        const registro = String(req.body?.registro_id || '').slice(0, 60);
        if (!(restante > 0)) return res.status(400).json({ message: 'Informe o valor recebido.' });

        const u = await prisma.usuarios.findFirst({ where: { id_usuario, id_tenant }, select: { id_usuario: true, nome_completo: true } });
        if (!u) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        const fin = await prisma.fiscal_formas_pagamento.findFirst({ where: { id: id_finalizadora, tenant_id: String(id_tenant) } });
        if (!fin) return res.status(400).json({ message: 'Escolha a forma de pagamento do recebimento.' });
        if (fin.fin_crediario) return res.status(400).json({ message: 'Não dá para pagar o crediário com o próprio crediário.' });

        // Mesmo recebimento enviado de novo (ex.: internet caiu na resposta): não recebe duas vezes
        const marca = registro ? `PDV-REC:${registro}` : '';
        if (marca) {
            const ja = await prisma.financeiro_baixas.findFirst({ where: { id_tenant, observacao: { contains: marca } } });
            if (ja) return res.json({ message: 'Recebimento já registrado.', repetido: true });
        }

        const config = await crediario.getConfig(id_tenant);
        const fins = await crediario.finalizadorasCrediario(id_tenant);
        const contas = fins.length ? await prisma.financeiro_contas_receber.findMany({
            where: { id_tenant, id_usuario, id_finalizadora: { in: fins.map(f => f.id) }, status: { in: EM_ABERTO } },
            orderBy: { data_vencimento: 'asc' }
        }) : [];
        const devido = r2(contas.reduce((a, c) => a + crediario.valorAtualizado(c, config).total, 0));
        if (!contas.length) return res.status(400).json({ message: `${u.nome_completo} não deve nada no crediário.` });
        if (restante > devido + 0.009) return res.status(400).json({ message: `O valor é maior que a dívida (R$ ${devido.toFixed(2).replace('.', ',')}).` });

        const obs = [caixa ? `Recebido no ${caixa.nome || `Caixa ${caixa.numero_caixa}`}` : 'Recebido no PDV web', req.body?.operador ? `operador ${String(req.body.operador).slice(0, 60)}` : '', marca].filter(Boolean).join(' · ');
        // PDV web: recebimento em dinheiro entra na gaveta do caixa aberto informado
        const caixaWeb = req._pdvWeb && fin.codigo_sefaz === '01' && Number(req.body?.id_caixa_pdv) > 0 ? Number(req.body.id_caixa_pdv) : null;
        const quitadas = [];
        for (const c of contas) {
            if (restante <= 0.009) break;
            const v = crediario.valorAtualizado(c, config);
            if (restante + 0.009 >= v.total) {
                await baixarContaReceber(c.id, { valor: r2(c.saldo_restante), juros: v.juros, multa: v.multa, id_finalizadora: fin.id, observacao: obs, id_caixa_pdv: caixaWeb }, null, id_tenant);
                restante = r2(restante - v.total);
                quitadas.push(c.id);
            } else {
                // Parcial: abate do valor da parcela; multa e juros do atraso continuam sobre o que faltar
                await baixarContaReceber(c.id, { valor: r2(Math.min(restante, Number(c.saldo_restante))), id_finalizadora: fin.id, observacao: obs, id_caixa_pdv: caixaWeb }, null, id_tenant);
                restante = 0;
            }
        }
        await prisma.crediario_historico.create({
            data: { id_tenant, id_usuario, tipo: 'RECEBIMENTO', valor_anterior: devido, valor_novo: r2(devido - r2(req.body.valor)), motivo: obs.slice(0, 250) }
        }).catch(() => {});
        const resumo = await resumoCrediario(id_tenant, id_usuario, { config, fins });
        res.json({ message: `Recebido R$ ${r2(req.body.valor).toFixed(2).replace('.', ',')} de ${u.nome_completo}.`, parcelas_quitadas: quitadas.length, resumo, dinheiro: fin.codigo_sefaz === '01' });
    } catch (e) {
        console.error('[PDV clientes] receber:', e);
        res.status(400).json({ message: e.message || 'Erro ao receber.' });
    }
};

// Mesmas funções para o PDV no navegador (usuário logado com PDV_ACCESS)
const web = (fn) => (req, res) => { req._pdvWeb = true; return fn(req, res); };
export const buscarClientesWeb = web(buscarClientesCaixa);
export const crediarioClienteWeb = web(crediarioClienteCaixa);
export const verificarCrediarioWeb = web(verificarCrediarioCaixa);
export const receberCrediarioWeb = web(receberCrediarioCaixa);
