// =============================================================================
// Crediário — tela Financeiro → Crediário
// =============================================================================
import prisma from '../config/prisma.js';
import crediario from '../services/crediarioService.js';

const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const EM_ABERTO = ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'];

const dinheiro = (v, campo) => {
    const n = Number(String(v ?? '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 10000000) throw Object.assign(new Error(`${campo} inválido.`), { status: 400 });
    return r2(n);
};
const diaVenc = (v) => {
    if (v === '' || v === null || v === undefined) return null;
    const n = parseInt(v, 10);
    if (!(n >= 1 && n <= 28)) throw Object.assign(new Error('Dia de vencimento deve ser de 1 a 28.'), { status: 400 });
    return n;
};
const autor = (req) => Number(req.user?.id_usuario) || null;
const falha = (res, e, ctx) => {
    if (e.status) return res.status(e.status).json({ message: e.message });
    console.error(`[Crediário] ${ctx}:`, e);
    return res.status(500).json({ message: 'Erro no crediário.' });
};

const clienteDaLoja = async (id_tenant, id_usuario) =>
    prisma.usuarios.findFirst({ where: { id_usuario: Number(id_usuario), id_tenant }, select: { id_usuario: true, nome_completo: true, email: true } });

// GET /crediario — lista, totais e regras
export const listarCrediario = async (req, res) => {
    try {
        if (!crediario.crediarioDisponivel()) return res.status(503).json({ message: crediario.MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const [config, fins, cadastros] = await Promise.all([
            crediario.getConfig(id_tenant),
            crediario.finalizadorasCrediario(id_tenant),
            prisma.crediario_clientes.findMany({ where: { id_tenant } })
        ]);
        // Clientes com conta em aberto no crediário entram na lista mesmo sem cadastro (limite padrão)
        const comConta = fins.length ? await prisma.financeiro_contas_receber.findMany({
            where: { id_tenant, id_finalizadora: { in: fins.map(f => f.id) }, status: { in: EM_ABERTO }, id_usuario: { not: null } },
            distinct: ['id_usuario'], select: { id_usuario: true }
        }) : [];
        const ids = [...new Set([...cadastros.map(c => c.id_usuario), ...comConta.map(c => c.id_usuario)])];
        const usuarios = ids.length ? await prisma.usuarios.findMany({ where: { id_tenant, id_usuario: { in: ids } }, select: { id_usuario: true, nome_completo: true, email: true } }) : [];

        const clientes = [];
        for (const u of usuarios) {
            const cadastro = cadastros.find(c => c.id_usuario === u.id_usuario) || null;
            const r = await crediario.resumoCliente(id_tenant, u.id_usuario, { config, fins, cadastro });
            clientes.push({ ...r, nome: u.nome_completo, email: crediario.ehConsumidorPadrao(u) ? null : u.email });
        }
        clientes.sort((a, b) => (b.valor_atrasado - a.valor_atrasado) || (b.usado - a.usado) || String(a.nome).localeCompare(String(b.nome)));

        const soma = (k) => r2(clientes.reduce((a, c) => a + c[k], 0));
        res.json({
            config,
            finalizadoras: fins.map(f => ({ id: f.id, descricao: f.descricao, parcelas: f.fin_parcelas, dias: f.fin_dias })),
            totais: {
                clientes: clientes.length, limite: soma('limite'), usado: soma('usado'),
                disponivel: soma('disponivel'), atrasado: soma('valor_atrasado'),
                clientes_atrasados: clientes.filter(c => c.parcelas_atrasadas > 0).length
            },
            clientes
        });
    } catch (e) { return falha(res, e, 'listar'); }
};

// PUT /crediario/config
export const salvarConfigCrediario = async (req, res) => {
    try {
        if (!crediario.crediarioDisponivel()) return res.status(503).json({ message: crediario.MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const b = req.body || {};
        const bloq = b.bloquear_atraso_dias === '' || b.bloquear_atraso_dias === null || b.bloquear_atraso_dias === undefined
            ? null : Math.min(Math.max(parseInt(b.bloquear_atraso_dias, 10) || 0, 0), 365);
        const pct = (v, campo, max) => { const n = dinheiro(v ?? 0, campo); if (n > max) throw Object.assign(new Error(`${campo} acima do permitido.`), { status: 400 }); return n; };
        const data = {
            limite_padrao: dinheiro(b.limite_padrao ?? 0, 'Limite padrão'),
            bloquear_atraso_dias: bloq,
            juros_mes_percent: pct(b.juros_mes_percent, 'Juros ao mês', 20),
            multa_percent: pct(b.multa_percent, 'Multa', 20),
            carencia_dias: Math.min(Math.max(parseInt(b.carencia_dias, 10) || 0, 0), 60)
        };
        await prisma.crediario_config.upsert({ where: { id_tenant }, update: data, create: { id_tenant, ...data } });
        res.json({ message: 'Regras do crediário salvas.', config: await crediario.getConfig(id_tenant) });
    } catch (e) { return falha(res, e, 'config'); }
};

// POST /crediario/clientes — libera crediário para um cliente
export const adicionarClienteCrediario = async (req, res) => {
    try {
        if (!crediario.crediarioDisponivel()) return res.status(503).json({ message: crediario.MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const { id_usuario, limite, dia_vencimento, observacao } = req.body || {};
        const u = await clienteDaLoja(id_tenant, id_usuario);
        if (!u) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        if (crediario.ehConsumidorPadrao(u)) return res.status(400).json({ message: 'Escolha um cliente cadastrado.' });
        const ja = await prisma.crediario_clientes.findUnique({ where: { id_tenant_id_usuario: { id_tenant, id_usuario: u.id_usuario } } });
        if (ja) return res.status(409).json({ message: `${u.nome_completo} já está no crediário. Use "Ajustar limite".` });
        const lim = dinheiro(limite, 'Limite');
        await prisma.$transaction([
            prisma.crediario_clientes.create({ data: { id_tenant, id_usuario: u.id_usuario, limite: lim, dia_vencimento: diaVenc(dia_vencimento), observacao: observacao ? String(observacao).slice(0, 2000) : null } }),
            prisma.crediario_historico.create({ data: { id_tenant, id_usuario: u.id_usuario, tipo: 'CADASTRO', valor_novo: lim, motivo: 'Crediário liberado', criado_por: autor(req) } })
        ]);
        res.status(201).json({ message: `Crediário liberado para ${u.nome_completo}.` });
    } catch (e) { return falha(res, e, 'adicionar'); }
};

// PUT /crediario/clientes/:id_usuario — limite, dia de vencimento, observação
export const atualizarClienteCrediario = async (req, res) => {
    try {
        if (!crediario.crediarioDisponivel()) return res.status(503).json({ message: crediario.MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const u = await clienteDaLoja(id_tenant, req.params.id_usuario);
        if (!u) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        const { limite, dia_vencimento, observacao, motivo } = req.body || {};
        const config = await crediario.getConfig(id_tenant);
        const atual = await prisma.crediario_clientes.findUnique({ where: { id_tenant_id_usuario: { id_tenant, id_usuario: u.id_usuario } } });
        const limiteAnterior = atual ? Number(atual.limite) : config.limite_padrao;
        const data = {};
        const hist = [];
        if (limite !== undefined) {
            data.limite = dinheiro(limite, 'Limite');
            if (data.limite !== r2(limiteAnterior)) hist.push({ tipo: 'LIMITE', valor_anterior: limiteAnterior, valor_novo: data.limite, motivo: motivo ? String(motivo).slice(0, 255) : null });
        }
        if (dia_vencimento !== undefined) {
            data.dia_vencimento = diaVenc(dia_vencimento);
            if ((atual?.dia_vencimento ?? null) !== data.dia_vencimento) hist.push({ tipo: 'VENCIMENTO', valor_anterior: atual?.dia_vencimento ?? null, valor_novo: data.dia_vencimento, motivo: data.dia_vencimento ? `Vencimento todo dia ${data.dia_vencimento}` : 'Vencimento pelo prazo da finalizadora' });
        }
        if (observacao !== undefined) data.observacao = observacao ? String(observacao).slice(0, 2000) : null;

        await prisma.$transaction([
            prisma.crediario_clientes.upsert({
                where: { id_tenant_id_usuario: { id_tenant, id_usuario: u.id_usuario } },
                update: data,
                create: { id_tenant, id_usuario: u.id_usuario, limite: data.limite ?? limiteAnterior, ...data }
            }),
            ...hist.map(h => prisma.crediario_historico.create({ data: { id_tenant, id_usuario: u.id_usuario, criado_por: autor(req), ...h } }))
        ]);
        const r = await crediario.resumoCliente(id_tenant, u.id_usuario, { config });
        res.json({ message: 'Crediário atualizado.', cliente: r, aviso: r.usado > r.limite ? `O cliente já deve R$ ${r.usado.toFixed(2).replace('.', ',')}, acima do novo limite. Ele não compra no crediário até pagar a diferença.` : null });
    } catch (e) { return falha(res, e, 'atualizar'); }
};

// POST /crediario/clientes/:id_usuario/bloqueio { bloqueado, motivo }
export const bloquearClienteCrediario = async (req, res) => {
    try {
        if (!crediario.crediarioDisponivel()) return res.status(503).json({ message: crediario.MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const u = await clienteDaLoja(id_tenant, req.params.id_usuario);
        if (!u) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        const bloqueado = Boolean(req.body?.bloqueado);
        const motivo = req.body?.motivo ? String(req.body.motivo).slice(0, 255) : null;
        if (bloqueado && !motivo) return res.status(400).json({ message: 'Informe o motivo do bloqueio.' });
        const config = await crediario.getConfig(id_tenant);
        await prisma.$transaction([
            prisma.crediario_clientes.upsert({
                where: { id_tenant_id_usuario: { id_tenant, id_usuario: u.id_usuario } },
                update: { bloqueado, motivo_bloqueio: bloqueado ? motivo : null },
                create: { id_tenant, id_usuario: u.id_usuario, limite: config.limite_padrao, bloqueado, motivo_bloqueio: bloqueado ? motivo : null }
            }),
            prisma.crediario_historico.create({ data: { id_tenant, id_usuario: u.id_usuario, tipo: bloqueado ? 'BLOQUEIO' : 'DESBLOQUEIO', motivo, criado_por: autor(req) } })
        ]);
        res.json({ message: bloqueado ? `${u.nome_completo} bloqueado no crediário.` : `${u.nome_completo} desbloqueado.` });
    } catch (e) { return falha(res, e, 'bloqueio'); }
};

// DELETE /crediario/clientes/:id_usuario — tira do crediário (só sem dívida)
export const removerClienteCrediario = async (req, res) => {
    try {
        if (!crediario.crediarioDisponivel()) return res.status(503).json({ message: crediario.MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const u = await clienteDaLoja(id_tenant, req.params.id_usuario);
        if (!u) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        const r = await crediario.resumoCliente(id_tenant, u.id_usuario);
        if (r.usado > 0) return res.status(400).json({ message: `${u.nome_completo} ainda deve R$ ${r.usado.toFixed(2).replace('.', ',')}. Bloqueie em vez de remover.` });
        await prisma.crediario_clientes.deleteMany({ where: { id_tenant, id_usuario: u.id_usuario } });
        await prisma.crediario_historico.create({ data: { id_tenant, id_usuario: u.id_usuario, tipo: 'LIMITE', valor_anterior: r.limite, valor_novo: 0, motivo: 'Removido do crediário', criado_por: autor(req) } });
        res.json({ message: `${u.nome_completo} saiu do crediário.` });
    } catch (e) { return falha(res, e, 'remover'); }
};

// GET /crediario/clientes/:id_usuario — extrato do cliente
export const extratoClienteCrediario = async (req, res) => {
    try {
        if (!crediario.crediarioDisponivel()) return res.status(503).json({ message: crediario.MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const u = await clienteDaLoja(id_tenant, req.params.id_usuario);
        if (!u) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        const [config, fins] = await Promise.all([crediario.getConfig(id_tenant), crediario.finalizadorasCrediario(id_tenant)]);
        const resumo = await crediario.resumoCliente(id_tenant, u.id_usuario, { config, fins });
        const idsFin = fins.map(f => f.id);
        const [abertas, pagas, historico] = await Promise.all([
            idsFin.length ? prisma.financeiro_contas_receber.findMany({
                where: { id_tenant, id_usuario: u.id_usuario, id_finalizadora: { in: idsFin }, status: { in: EM_ABERTO } },
                orderBy: { data_vencimento: 'asc' }
            }) : [],
            idsFin.length ? prisma.financeiro_contas_receber.findMany({
                where: { id_tenant, id_usuario: u.id_usuario, id_finalizadora: { in: idsFin }, status: 'PAGO' },
                orderBy: { data_liquidacao: 'desc' }, take: 20
            }) : [],
            prisma.crediario_historico.findMany({ where: { id_tenant, id_usuario: u.id_usuario }, orderBy: { criado_em: 'desc' }, take: 50 })
        ]);
        const hoje = new Date(); const h0 = new Date(Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate()));
        res.json({
            cliente: { id_usuario: u.id_usuario, nome: u.nome_completo, email: crediario.ehConsumidorPadrao(u) ? null : u.email },
            resumo, config,
            abertas: abertas.map(c => {
                const at = crediario.valorAtualizado(c, config, h0);
                return { ...c, vencida: at.dias_atraso > 0, dias_atraso: at.dias_atraso, juros_sugerido: at.juros, multa_sugerida: at.multa, valor_atualizado: at.total };
            }),
            pagas,
            historico
        });
    } catch (e) { return falha(res, e, 'extrato'); }
};

// GET /crediario/consulta/:id_usuario — para o caixa mostrar o disponível
export const consultarCrediario = async (req, res) => {
    try {
        if (!crediario.crediarioDisponivel()) return res.status(503).json({ message: crediario.MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const u = await clienteDaLoja(id_tenant, req.params.id_usuario);
        if (!u) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        const r = await crediario.resumoCliente(id_tenant, u.id_usuario);
        res.json({ nome: u.nome_completo, ...r });
    } catch (e) { return falha(res, e, 'consulta'); }
};
