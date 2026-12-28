import sharedPrisma from '../../../config/prisma.js';
import * as loja from '../../../services/integration/ifood/ifoodLojaService.js';
import * as pedidos from '../../../services/integration/ifood/ifoodOrderService.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

// Erros dos serviços já vêm com mensagem em português e status HTTP
const responder = (fn) => async (req, res) => {
    try {
        const tenantId = Number(req.tenantId);
        const resultado = await fn(req, tenantId);
        res.status(200).json(resultado ?? { ok: true });
    } catch (error) {
        const status = error.status || (String(error.message || '').includes('não está integrada') ? 409 : 500);
        if (status >= 500) console.error('[iFood]', error);
        res.status(status).json({ message: error.message || 'Erro na integração com o iFood.' });
    }
};

// ---------------- Conexão ----------------
export const checkAuthStatus = responder((req, t) => loja.statusConexao(t));
export const iniciarVinculo = responder((req, t) => loja.iniciarVinculo(t));
export const concluirVinculo = responder((req, t) => loja.concluirVinculo(t, req.body?.codigo));
export const escolherLoja = responder((req, t) => loja.escolherLoja(t, req.body?.merchantId));
export const disconnectIfood = responder(async (req, t) => { await loja.desconectar(t); return { message: 'iFood desconectado.' }; });

// ---------------- Loja ----------------
export const statusLoja = responder((req, t) => loja.statusLoja(t));
export const pausarLoja = responder((req, t) => loja.pausarLoja(t, req.body?.minutos, req.body?.motivo));
export const encerrarPausa = responder(async (req, t) => { await loja.encerrarPausa(t, req.params.id); return { ok: true }; });
export const salvarHorarios = responder(async (req, t) => { await loja.salvarHorarios(t, req.body?.turnos); return { ok: true }; });

// ---------------- Avaliações e financeiro ----------------
export const listarAvaliacoes = responder((req, t) => loja.listarAvaliacoes(t, req.query.pagina));
export const responderAvaliacao = responder((req, t) => loja.responderAvaliacao(t, req.params.id, req.body?.texto));
export const financeiro = responder((req, t) => loja.financeiro(t, req.query.inicio, req.query.fim));

// ---------------- Pedidos ----------------
const resumoPedido = (r) => {
    const d = r.dados || {};
    const pag = d.payments || {};
    const benef = (d.benefits || []).map((b) => ({
        valor: Number(b.value || 0),
        alvo: b.target,
        pagoPor: (b.sponsorshipValues || []).filter((s) => Number(s.value) > 0).map((s) => ({ quem: s.name, valor: Number(s.value), descricao: s.description }))
    }));
    return {
        orderId: r.ifood_order_id,
        idPedido: r.id_pedido,
        numero: r.display_id,
        status: r.status,
        logistica: r.status_logistica,
        tipo: r.order_type,
        agendado: r.order_timing === 'SCHEDULED',
        agendadoPara: r.agendado_para,
        entreguePor: r.entregue_por,
        codigoColeta: r.codigo_coleta,
        confirmarAte: r.confirmar_ate,
        total: Number(r.total),
        aReceber: Number(r.a_receber),
        teste: r.is_test,
        criadoEm: d.createdAt || r.criado_em,
        cancelamento: r.cancelamento,
        disputa: r.disputa,
        cliente: {
            nome: d.customer?.name || 'Cliente iFood',
            telefone: d.customer?.phone?.number || null,
            localizador: d.customer?.phone?.localizer || null,
            documento: d.customer?.documentNumber || null,
            pedidosNaLoja: d.customer?.ordersCountOnMerchant ?? null
        },
        endereco: d.delivery?.deliveryAddress || null,
        observacaoEntrega: d.delivery?.observations || d.takeout?.observations || null,
        itens: (d.items || []).map((i) => ({
            nome: i.name, quantidade: Number(i.quantity || 0), unidade: i.unit, total: Number(i.totalPrice || i.price || 0),
            observacao: i.observations || null,
            complementos: (i.options || []).map((o) => ({ nome: o.name, grupo: o.groupName, quantidade: Number(o.quantity || 0), preco: Number(o.price || 0) }))
        })),
        valores: d.total || {},
        taxas: (d.additionalFees || []).map((f) => ({ descricao: f.description, valor: Number(f.value || 0) })),
        cupons: benef,
        pagamentos: (pag.methods || []).map((m) => ({
            metodo: m.method, tipo: m.type, valor: Number(m.value || 0), bandeira: m.card?.brand || null,
            carteira: m.wallet?.name || null, trocoPara: m.cash?.changeFor ? Number(m.cash.changeFor) : null
        })),
        pago: Number(pag.prepaid || 0),
        cobrarNaEntrega: Number(pag.pending || 0),
        extra: d.extraInfo || null
    };
};

export const listarPedidos = responder(async (req, t) => {
    const filtro = req.query.filtro || 'ativos';
    const where = { id_tenant: t };
    if (filtro === 'ativos') where.status = { notIn: ['CONCLUDED', 'CANCELLED'] };
    else if (filtro === 'concluidos') where.status = 'CONCLUDED';
    else if (filtro === 'cancelados') where.status = 'CANCELLED';
    const registros = await prisma.ifood_pedidos.findMany({ where, orderBy: { criado_em: 'desc' }, take: filtro === 'ativos' ? 200 : 100 });
    return registros.map(resumoPedido);
});

export const verPedido = responder(async (req, t) => {
    const r = await prisma.ifood_pedidos.findFirst({ where: { ifood_order_id: req.params.orderId, id_tenant: t } });
    if (!r) { const e = new Error('Pedido não encontrado.'); e.status = 404; throw e; }
    return resumoPedido(r);
});

export const acaoPedido = responder(async (req, t) => resumoPedido(await pedidos.executarAcao(t, req.params.orderId, req.params.acao)));
export const motivosCancelamento = responder((req, t) => pedidos.motivosCancelamento(t, req.params.orderId));
export const cancelarPedido = responder(async (req, t) => resumoPedido(await pedidos.pedirCancelamento(t, req.params.orderId, req.body?.codigo, req.body?.descricao)));
export const responderDisputa = responder(async (req, t) => resumoPedido(await pedidos.responderDisputa(t, req.params.orderId, req.body || {})));
export const validarCodigo = responder((req, t) => pedidos.validarCodigo(t, req.params.orderId, req.body?.tipo, req.body?.codigo));
export const rastrear = responder((req, t) => pedidos.rastrearEntregador(t, req.params.orderId));

// Busca pedidos novos agora (sem esperar os 30 s do ciclo automático)
export const sincronizarAgora = responder(async (req, t) => {
    const eventos = await pedidos.lerFilaDeEventos(t);
    return { eventos: eventos.length };
});
