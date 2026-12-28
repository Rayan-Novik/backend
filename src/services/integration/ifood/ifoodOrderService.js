// =====================================================================
// iFood — Pedidos e eventos (módulos Events + Order)
// Regras seguidas (critérios de homologação do iFood):
//  - polling a cada 30 s; ACK de todo evento só depois de gravar;
//  - eventos podem vir repetidos e fora de ordem → deduplicar e ordenar;
//  - status mudado por outro sistema (Gestor de Pedidos) atualiza o nosso;
//  - Plataforma de negociação (HSD/HSS) registrada para a loja responder.
// =====================================================================
import sharedPrisma from '../../../config/prisma.js';
import { ifoodApi, erroIfood } from '../ifoodService.js';
import { syncEstoqueIfoodAutomated } from '../../../controllers/integration/ifood/produtoIfoodController.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

// Status do iFood → status_entrega usado no resto do sistema
const STATUS_ENTREGA = {
    PLACED: 'Pendente',
    CONFIRMED: 'Em Preparo',
    PREPARATION_STARTED: 'Em Preparo',
    READY_TO_PICKUP: 'Pronto para Retirada',
    DISPATCHED: 'Em Rota de Entrega',
    CONCLUDED: 'Entregue',
    CANCELLED: 'Cancelado'
};

// Código curto do evento → status do pedido no iFood
const EVENTO_STATUS = {
    PLC: 'PLACED', CFM: 'CONFIRMED', PRS: 'PREPARATION_STARTED', SPS: 'PREPARATION_STARTED',
    RTP: 'READY_TO_PICKUP', SPE: 'READY_TO_PICKUP', DSP: 'DISPATCHED', CON: 'CONCLUDED', CAN: 'CANCELLED'
};

// Ordem dos status (nunca voltar um pedido para trás por evento atrasado)
const ORDEM = ['PLACED', 'CONFIRMED', 'PREPARATION_STARTED', 'READY_TO_PICKUP', 'DISPATCHED', 'CONCLUDED'];

// Eventos logísticos (entrega iFood) → texto para a loja
const LOGISTICA = {
    ADR: 'Entregador a caminho da loja', GTO: 'Entregador a caminho da loja', AAO: 'Entregador chegou na loja',
    CLT: 'Pedido coletado', AAD: 'Entregador chegou no cliente', DRGO: 'Entregador voltando com o pedido',
    DRDO: 'Pedido devolvido à loja', DRCR: 'Entregador pediu código de devolução'
};

const METODOS = {
    CASH: 'Dinheiro', CREDIT: 'Crédito', DEBIT: 'Débito', MEAL_VOUCHER: 'Vale-refeição', FOOD_VOUCHER: 'Vale-alimentação',
    GIFT_CARD: 'Vale-presente', DIGITAL_WALLET: 'Carteira digital', PIX: 'Pix', OTHER: 'Outro'
};

const n = (v) => Number(v || 0);

// Texto do pagamento para a lista de pedidos (ex.: "iFood · Crédito VISA (pago no app)")
export const descreverPagamento = (payments) => {
    const metodos = payments?.methods || [];
    if (!metodos.length) return 'iFood';
    const partes = metodos.map((m) => {
        let t = METODOS[m.method] || m.method || 'Outro';
        if (m.card?.brand && m.method !== 'PIX') t += ` ${m.card.brand}`;
        if (m.wallet?.name) t += ` (${m.wallet.name})`;
        t += m.type === 'OFFLINE' ? ' — cobrar na entrega' : ' — pago no app';
        if (m.method === 'CASH' && n(m.cash?.changeFor) > 0) t += `, troco para R$ ${n(m.cash.changeFor).toFixed(2)}`;
        return t;
    });
    return `iFood · ${partes.join(' + ')}`.slice(0, 50);
};

// Cliente padrão "Cliente iFood" da loja (o pedido precisa de um usuário)
const clienteIfood = async (tenantId) => {
    const email = `ifood_${tenantId}@ifood.padrao`;
    let u = await prisma.usuarios.findFirst({ where: { email, id_tenant: tenantId } });
    if (!u) {
        u = await prisma.usuarios.create({
            data: { nome_completo: 'Cliente iFood', email, hash_senha: 'ifood_sem_login', id_tenant: tenantId }
        });
    }
    return u.id_usuario;
};

// Liga o item do iFood ao produto da loja: código PDV (externalCode) → id do item no iFood → EAN
const acharProduto = async (tenantId, item) => {
    const cod = item.externalCode ? String(item.externalCode).trim() : '';
    if (cod) {
        if (/^\d+$/.test(cod)) {
            const p = await prisma.produtos.findFirst({ where: { id_produto: Number(cod), id_tenant: tenantId }, select: { id_produto: true } });
            if (p) return p.id_produto;
        }
        const p2 = await prisma.produtos.findFirst({ where: { id_externo: cod, id_tenant: tenantId }, select: { id_produto: true } }).catch(() => null);
        if (p2) return p2.id_produto;
    }
    if (item.id) {
        const p3 = await prisma.produtos.findFirst({ where: { ifood_id: String(item.id), id_tenant: tenantId }, select: { id_produto: true } });
        if (p3) return p3.id_produto;
    }
    if (item.ean) {
        // Código de barras fica no cadastro fiscal (codigo_interno = id do produto)
        const p4 = await prisma.fiscal_produtos.findFirst({ where: { ean_gtin: String(item.ean), tenant_id: String(tenantId) }, select: { codigo_interno: true } }).catch(() => null);
        if (p4 && /^\d+$/.test(p4.codigo_interno)) {
            const p5 = await prisma.produtos.findFirst({ where: { id_produto: Number(p4.codigo_interno), id_tenant: tenantId }, select: { id_produto: true } });
            if (p5) return p5.id_produto;
        }
    }
    return null;
};

const montarItens = async (tenantId, pedidoIfood) => {
    const itens = [];
    for (const it of pedidoIfood.items || []) {
        const qtd = n(it.quantity) || 1;
        const complementos = (it.options || []).map((o) => ({
            nome: o.name, grupo: o.groupName, quantidade: n(o.quantity), preco: n(o.price),
            customizacoes: (o.customization || o.customizations || []).map((c) => ({ nome: c.name, quantidade: n(c.quantity), preco: n(c.price) }))
        }));
        itens.push({
            id_produto: await acharProduto(tenantId, it),
            nome: String(it.name || 'Item iFood').slice(0, 255),
            quantidade: qtd,
            preco: Number((n(it.totalPrice || it.price) / qtd).toFixed(2)),
            imagem_url: it.imageUrl || null,
            observacao: it.observations || null,
            complementos: complementos.length ? complementos : null,
            id_tenant: tenantId
        });
    }
    return itens;
};

const statusEntregaDe = (status) => STATUS_ENTREGA[status] || 'Pendente';

// Baixa (ou devolve) estoque dos produtos ligados ao pedido
const movimentarEstoque = async (tenantId, idPedido, sinal, motivo) => {
    const itens = await prisma.pedido_items.findMany({ where: { id_pedido: idPedido, id_tenant: tenantId, id_produto: { not: null } } });
    for (const item of itens) {
        try {
            const produto = await prisma.produtos.findFirst({ where: { id_produto: item.id_produto, id_tenant: tenantId }, select: { id_produto: true, estoque: true } });
            if (!produto) continue;
            const qtd = n(item.quantidade) * sinal;
            const atualizado = await prisma.produtos.update({
                where: { id_produto: produto.id_produto },
                data: { estoque: { increment: qtd } }
            });
            await prisma.log_estoque.create({
                data: {
                    id_produto: produto.id_produto,
                    quantidade_anterior: produto.estoque,
                    quantidade_alterada: qtd,
                    quantidade_nova: atualizado.estoque,
                    motivo
                }
            }).catch(() => {});
            await syncEstoqueIfoodAutomated(tenantId, produto.id_produto, atualizado.estoque).catch(() => {});
        } catch (e) {
            console.warn(`[iFood] Estoque não movimentado para o item ${item.id_item}:`, e.message);
        }
    }
};

// =====================================================================
// Importa (ou atualiza) um pedido a partir dos detalhes do iFood
// =====================================================================
export const importarPedido = async (tenantId, orderId, http, statusInicial = 'PLACED') => {
    const { data: p } = await http.get(`/order/v1.0/orders/${orderId}`);

    const existente = await prisma.ifood_pedidos.findUnique({ where: { ifood_order_id: String(p.id) } });
    if (existente && existente.id_tenant !== tenantId) throw new Error('Pedido pertence a outra loja.');

    const end = p.delivery?.deliveryAddress || {};
    const total = p.total || {};
    const pagamentos = p.payments || {};
    const aReceber = n(pagamentos.pending);
    const agendadoPara = p.schedule?.deliveryDateTimeStart ? new Date(p.schedule.deliveryDateTimeStart) : null;

    let metodoEnvio = 'iFood';
    if (p.orderType === 'DELIVERY') metodoEnvio = p.delivery?.deliveredBy === 'MERCHANT' ? 'iFood · Entrega própria' : 'iFood · Entrega iFood';
    else if (p.orderType === 'TAKEOUT') metodoEnvio = 'iFood · Retirada';
    else if (p.orderType === 'DINE_IN') metodoEnvio = 'iFood · Consumo no local';

    const dadosResumo = {
        id_tenant: tenantId,
        merchant_id: String(p.merchant?.id || ''),
        display_id: p.displayId ? String(p.displayId) : null,
        order_type: p.orderType || null,
        order_timing: p.orderTiming || null,
        entregue_por: p.delivery?.deliveredBy || null,
        codigo_coleta: p.delivery?.pickupCode || null,
        agendado_para: agendadoPara,
        confirmar_ate: p.createdAt ? new Date(new Date(p.createdAt).getTime() + 8 * 60 * 1000) : null,
        total: n(total.orderAmount),
        a_receber: aReceber,
        is_test: Boolean(p.isTest),
        dados: p
    };

    let registro;
    if (existente) {
        registro = await prisma.ifood_pedidos.update({ where: { id: existente.id }, data: dadosResumo });
    } else {
        registro = await prisma.ifood_pedidos.create({ data: { ...dadosResumo, ifood_order_id: String(p.id), status: statusInicial } });
    }

    const camposPedido = {
        metodo_pagamento: descreverPagamento(pagamentos),
        preco_itens: n(total.subTotal),
        preco_frete: n(total.deliveryFee),
        preco_total: n(total.orderAmount),
        metodo_envio: metodoEnvio,
        entrega_logradouro: end.streetName ? String(end.streetName).slice(0, 255) : null,
        entrega_numero: end.streetNumber ? String(end.streetNumber).slice(0, 20) : null,
        entrega_complemento: [end.complement, end.reference ? `Ref.: ${end.reference}` : null].filter(Boolean).join(' · ').slice(0, 100) || null,
        entrega_bairro: end.neighborhood ? String(end.neighborhood).slice(0, 100) : null,
        entrega_cidade: end.city ? String(end.city).slice(0, 100) : null,
        entrega_estado: end.state ? String(end.state).slice(0, 50) : null,
        entrega_cep: end.postalCode && !/^0+$/.test(end.postalCode) ? String(end.postalCode).slice(0, 10) : null,
        ifood_display_id: dadosResumo.display_id,
        prazo_entrega: agendadoPara ? `Agendado ${agendadoPara.toLocaleString('pt-BR', { timeZone: 'America/Manaus' })}` : null
    };

    const itens = await montarItens(tenantId, p);

    if (registro.id_pedido) {
        // Pedido alterado (ORDER_PATCHED): substitui itens e valores
        await prisma.$transaction([
            prisma.pedido_items.deleteMany({ where: { id_pedido: registro.id_pedido, id_tenant: tenantId } }),
            prisma.pedidos.update({ where: { id_pedido: registro.id_pedido }, data: camposPedido }),
            prisma.pedido_items.createMany({ data: itens.map((i) => ({ ...i, id_pedido: registro.id_pedido })) })
        ]);
    } else {
        const idUsuario = await clienteIfood(tenantId);
        const pedido = await prisma.pedidos.create({
            data: {
                ...camposPedido,
                id_tenant: tenantId,
                id_usuario: idUsuario,
                status_pagamento: aReceber > 0 ? 'PENDENTE' : 'PAGO',
                status_entrega: statusEntregaDe(registro.status),
                canal_venda: 'ifood',
                gateway_provider: 'IFOOD',
                ifood_order_id: String(p.id),
                nome_cliente_comanda: p.customer?.name ? String(p.customer.name).slice(0, 100) : 'Cliente iFood',
                pedido_items: { create: itens }
            }
        });
        registro = await prisma.ifood_pedidos.update({ where: { id: registro.id }, data: { id_pedido: pedido.id_pedido } });
        console.log(`[iFood] 📦 Pedido #${p.displayId} importado (tenant ${tenantId}).`);
    }
    return registro;
};

// Muda o status local (só para frente, exceto cancelamento)
export const aplicarStatus = async (tenantId, orderId, novoStatus) => {
    const reg = await prisma.ifood_pedidos.findFirst({ where: { ifood_order_id: orderId, id_tenant: tenantId } });
    if (!reg) return null;
    if (reg.status === 'CANCELLED' || reg.status === 'CONCLUDED') {
        if (novoStatus !== 'CANCELLED' || reg.status === 'CANCELLED') return reg;
    }
    if (novoStatus !== 'CANCELLED' && ORDEM.indexOf(novoStatus) <= ORDEM.indexOf(reg.status)) return reg;

    const dados = { status: novoStatus };
    const pedidoUpd = { status_entrega: statusEntregaDe(novoStatus) };
    if (novoStatus === 'CONCLUDED' && n(reg.a_receber) > 0) pedidoUpd.status_pagamento = 'PAGO';
    if (novoStatus === 'CANCELLED') pedidoUpd.status_pagamento = 'CANCELADO';

    // Estoque: baixa ao confirmar; devolve se cancelar depois da baixa
    if (reg.id_pedido && novoStatus === 'CONFIRMED' && !reg.estoque_baixado) {
        await movimentarEstoque(tenantId, reg.id_pedido, -1, `Venda iFood #${reg.display_id || ''}`);
        dados.estoque_baixado = true;
    }
    if (reg.id_pedido && novoStatus === 'CANCELLED' && reg.estoque_baixado) {
        await movimentarEstoque(tenantId, reg.id_pedido, 1, `Cancelamento iFood #${reg.display_id || ''}`);
        dados.estoque_baixado = false;
    }

    const atualizado = await prisma.ifood_pedidos.update({ where: { id: reg.id }, data: dados });
    if (reg.id_pedido) await prisma.pedidos.update({ where: { id_pedido: reg.id_pedido }, data: pedidoUpd }).catch(() => {});
    return atualizado;
};

// Processa um evento. Retorna true quando pode dar ACK.
export const processarEvento = async (tenantId, evento, http) => {
    const code = evento.code;
    const orderId = evento.orderId ? String(evento.orderId) : null;
    const status = EVENTO_STATUS[code];

    // Garante que o pedido existe localmente (evento pode chegar antes do PLC)
    if (orderId && code !== 'KEEPALIVE') {
        const tem = await prisma.ifood_pedidos.findUnique({ where: { ifood_order_id: orderId } });
        if (!tem) await importarPedido(tenantId, orderId, http, code === 'PLC' ? 'PLACED' : 'PLACED');
    }

    if (status) {
        if (status === 'CANCELLED') {
            const reg = await prisma.ifood_pedidos.findFirst({ where: { ifood_order_id: orderId, id_tenant: tenantId } });
            const md = evento.metadata || {};
            await prisma.ifood_pedidos.update({
                where: { id: reg.id },
                data: {
                    cancelamento: {
                        ...(reg.cancelamento || {}),
                        situacao: 'CANCELADO',
                        codigo: md.CANCEL_CODE || null,
                        motivo: md.CANCEL_CODE_DESCRIPTION || md.CANCEL_REASON || null,
                        origem: md.CANCEL_ORIGIN || null,
                        em: evento.createdAt || new Date().toISOString()
                    }
                }
            });
        }
        await aplicarStatus(tenantId, orderId, status);
        return true;
    }

    if (code === 'OPA') { // pedido alterado pelo cliente/iFood
        await importarPedido(tenantId, orderId, http);
        return true;
    }

    if (code === 'CAR' || code === 'CARF') {
        const reg = await prisma.ifood_pedidos.findFirst({ where: { ifood_order_id: orderId, id_tenant: tenantId } });
        const md = evento.metadata || {};
        await prisma.ifood_pedidos.update({
            where: { id: reg.id },
            data: {
                cancelamento: {
                    ...(reg.cancelamento || {}),
                    situacao: code === 'CAR' ? 'SOLICITADO' : 'RECUSADO',
                    motivo: md.details || md.reason || md.CANCEL_REASON || reg.cancelamento?.motivo || null,
                    origem: md.ORIGIN || null,
                    em: evento.createdAt || new Date().toISOString()
                }
            }
        });
        return true;
    }

    if (code === 'HSD') { // cliente abriu negociação — loja precisa responder até expiresAt
        const reg = await prisma.ifood_pedidos.findFirst({ where: { ifood_order_id: orderId, id_tenant: tenantId } });
        await prisma.ifood_pedidos.update({ where: { id: reg.id }, data: { disputa: { ...(evento.metadata || {}), situacao: 'ABERTA' } } });
        return true;
    }

    if (code === 'HSS') { // negociação resolvida
        const reg = await prisma.ifood_pedidos.findFirst({ where: { ifood_order_id: orderId, id_tenant: tenantId } });
        await prisma.ifood_pedidos.update({
            where: { id: reg.id },
            data: { disputa: { ...(reg.disputa || {}), situacao: 'RESOLVIDA', resultado: evento.metadata || {} } }
        });
        return true;
    }

    if (LOGISTICA[code]) {
        await prisma.ifood_pedidos.updateMany({ where: { ifood_order_id: orderId, id_tenant: tenantId }, data: { status_logistica: LOGISTICA[code] } });
        return true;
    }

    // Demais eventos (RPS, DGAC, DAR, RFI...) ficam só registrados
    return true;
};

// =====================================================================
// 🟢 Polling (chamado pelo cron a cada 30 s)
// =====================================================================
const falhas = new Map(); // event_id → tentativas (evita travar a fila com um evento problemático)

const lendo = new Set(); // trava por loja: cron e botão "buscar agora" nunca rodam juntos

export const lerFilaDeEventos = async (tenantId) => {
    if (lendo.has(tenantId)) return [];
    lendo.add(tenantId);
    try {
        return await lerFila(tenantId);
    } finally {
        lendo.delete(tenantId);
    }
};

const lerFila = async (tenantId) => {
    let api;
    try {
        api = await ifoodApi(tenantId);
    } catch (e) {
        return [];
    }
    const { http, merchantId } = api;

    let eventos = [];
    try {
        const resp = await http.get('/events/v1.0/events:polling', { headers: { 'x-polling-merchants': merchantId } });
        eventos = resp.status === 204 ? [] : (Array.isArray(resp.data) ? resp.data : []);
        await prisma.ifoodAuth.updateMany({ where: { id_tenant: tenantId }, data: { ultimo_polling: new Date() } });
    } catch (error) {
        if (error.response?.status === 204) return [];
        const msg = typeof error.response?.data === 'string' && error.response.data.includes('<')
            ? `bloqueio do iFood (HTTP ${error.response.status})`
            : (error.response?.data?.message || error.message);
        console.warn(`[iFood Polling] Tenant ${tenantId}: ${msg}`);
        return [];
    }
    if (!eventos.length) return [];

    eventos.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    const paraAck = [];

    for (const ev of eventos) {
        const ja = await prisma.ifood_eventos.findUnique({ where: { event_id: String(ev.id) } });
        if (ja) { paraAck.push({ id: ev.id }); continue; } // duplicado: só confirma

        try {
            await processarEvento(tenantId, ev, http);
            await prisma.ifood_eventos.create({
                data: {
                    id_tenant: tenantId,
                    event_id: String(ev.id),
                    order_id: ev.orderId ? String(ev.orderId) : null,
                    code: String(ev.code || '').slice(0, 10),
                    full_code: ev.fullCode ? String(ev.fullCode).slice(0, 60) : null,
                    criado_ifood: ev.createdAt ? new Date(ev.createdAt) : null,
                    dados: ev
                }
            });
            paraAck.push({ id: ev.id });
            falhas.delete(ev.id);
        } catch (e) {
            const t = (falhas.get(ev.id) || 0) + 1;
            falhas.set(ev.id, t);
            console.error(`[iFood] Erro no evento ${ev.code} do pedido ${ev.orderId} (tentativa ${t}):`, e.response?.data || e.message);
            if (t >= 5) { paraAck.push({ id: ev.id }); falhas.delete(ev.id); } // desiste para não ser bloqueado
        }
    }

    if (paraAck.length) {
        for (let i = 0; i < paraAck.length; i += 1000) {
            await http.post('/events/v1.0/events/acknowledgment', paraAck.slice(i, i + 1000), { headers: { 'Content-Type': 'application/json' } })
                .catch((e) => console.error(`[iFood] Falha no ACK (tenant ${tenantId}):`, e.response?.data || e.message));
        }
    }
    return eventos;
};

// =====================================================================
// 🟢 Ações da loja sobre o pedido
// =====================================================================
const ACOES = {
    confirmar: { rota: 'confirm', status: 'CONFIRMED', erro: 'Não foi possível confirmar o pedido no iFood.' },
    preparar: { rota: 'startPreparation', status: 'PREPARATION_STARTED', erro: 'Não foi possível iniciar o preparo no iFood.' },
    pronto: { rota: 'readyToPickup', status: 'READY_TO_PICKUP', erro: 'Não foi possível avisar que o pedido está pronto.' },
    despachar: { rota: 'dispatch', status: 'DISPATCHED', erro: 'Não foi possível despachar o pedido no iFood.' }
};

const pedidoDaLoja = async (tenantId, orderId) => {
    const reg = await prisma.ifood_pedidos.findFirst({ where: { ifood_order_id: String(orderId), id_tenant: tenantId } });
    if (!reg) { const e = new Error('Pedido do iFood não encontrado nesta loja.'); e.status = 404; throw e; }
    return reg;
};

export const executarAcao = async (tenantId, orderId, acao) => {
    const cfg = ACOES[acao];
    if (!cfg) { const e = new Error('Ação inválida.'); e.status = 400; throw e; }
    const reg = await pedidoDaLoja(tenantId, orderId);
    if (acao === 'despachar' && reg.entregue_por !== 'MERCHANT') {
        const e = new Error('Despachar só vale para pedidos com entrega própria. Na entrega iFood, o entregador do iFood retira o pedido.'); e.status = 400; throw e;
    }
    const { http } = await ifoodApi(tenantId);
    try {
        await http.post(`/order/v1.0/orders/${reg.ifood_order_id}/${cfg.rota}`, acao === 'despachar' ? { deliveredBy: 'MERCHANT' } : {});
    } catch (error) {
        const e = new Error(erroIfood(error, cfg.erro)); e.status = 422; throw e;
    }
    // O iFood confirma pelo próximo evento; já mostramos o novo status para a loja.
    return aplicarStatus(tenantId, reg.ifood_order_id, cfg.status);
};

export const motivosCancelamento = async (tenantId, orderId) => {
    const reg = await pedidoDaLoja(tenantId, orderId);
    const { http } = await ifoodApi(tenantId);
    try {
        const { data, status } = await http.get(`/order/v1.0/orders/${reg.ifood_order_id}/cancellationReasons`);
        if (status === 204 || !data) return [];
        const lista = Array.isArray(data) ? data : (data.reasons || []);
        return lista.map((m) => ({ codigo: String(m.cancelCodeId || m.code), descricao: m.description }));
    } catch (error) {
        const e = new Error(erroIfood(error, 'Não foi possível buscar os motivos de cancelamento.')); e.status = 422; throw e;
    }
};

export const pedirCancelamento = async (tenantId, orderId, codigo, descricao) => {
    const reg = await pedidoDaLoja(tenantId, orderId);
    const { http } = await ifoodApi(tenantId);
    try {
        // Guia atual: { reason: "<código>" }. Versão antiga: { reason, cancellationCode }. Mandamos os dois com o código.
        await http.post(`/order/v1.0/orders/${reg.ifood_order_id}/requestCancellation`, {
            reason: String(codigo), cancellationCode: String(codigo)
        }, { headers: { "Content-Type": "application/json" } });
    } catch (error) {
        const e = new Error(erroIfood(error, 'O iFood não aceitou o pedido de cancelamento.')); e.status = 422; throw e;
    }
    return prisma.ifood_pedidos.update({
        where: { id: reg.id },
        data: { cancelamento: { situacao: 'SOLICITADO_PELA_LOJA', codigo: String(codigo), motivo: descricao || null, em: new Date().toISOString() } }
    });
};

// Plataforma de negociação: aceitar / recusar / contraproposta
export const responderDisputa = async (tenantId, orderId, resposta) => {
    const reg = await pedidoDaLoja(tenantId, orderId);
    const disputa = reg.disputa || {};
    if (!disputa.id || disputa.situacao !== 'ABERTA') { const e = new Error('Não há negociação aberta neste pedido.'); e.status = 400; throw e; }
    const { http } = await ifoodApi(tenantId);
    let url; let corpo;
    if (resposta.tipo === 'aceitar') {
        url = `/order/v1.0/disputes/${disputa.id}/accept`;
        corpo = { reason: resposta.motivo || (disputa.acceptCancellationReasons || [])[0] || 'CUSTOMER_SATISFACTION', detailReason: (resposta.detalhe || '').slice(0, 250) || undefined };
    } else if (resposta.tipo === 'recusar') {
        url = `/order/v1.0/disputes/${disputa.id}/reject`;
        corpo = { reason: resposta.motivo || 'UNKNOWN_ISSUE' };
    } else if (resposta.tipo === 'proposta') {
        const alt = (disputa.alternatives || []).find((a) => a.id === resposta.alternativaId);
        if (!alt) { const e = new Error('Escolha uma das propostas oferecidas pelo iFood.'); e.status = 400; throw e; }
        url = `/order/v1.0/disputes/${disputa.id}/alternatives/${alt.id}`;
        corpo = { type: alt.type, metadata: {} };
        if (alt.type === 'ADDITIONAL_TIME') {
            corpo.metadata.additionalTimeInMinutes = Number(resposta.minutos);
            corpo.metadata.reason = resposta.motivo || 'HIGH_STORE_DEMAND';
        } else {
            corpo.metadata.amount = { value: String(Math.round(Number(resposta.valor) * 100)), currency: 'BRL' };
        }
    } else { const e = new Error('Resposta inválida.'); e.status = 400; throw e; }

    try {
        await http.post(url, corpo, { headers: { 'Content-Type': 'application/json' } });
    } catch (error) {
        const e = new Error(erroIfood(error, 'O iFood não aceitou a resposta da negociação.')); e.status = 422; throw e;
    }
    return prisma.ifood_pedidos.update({ where: { id: reg.id }, data: { disputa: { ...disputa, situacao: 'RESPONDIDA', resposta: resposta.tipo } } });
};

export const validarCodigo = async (tenantId, orderId, tipo, codigo) => {
    const reg = await pedidoDaLoja(tenantId, orderId);
    const { http } = await ifoodApi(tenantId);
    const rota = tipo === 'coleta' ? 'validatePickupCode' : 'verifyDeliveryCode';
    try {
        const { data } = await http.post(`/order/v1.0/orders/${reg.ifood_order_id}/${rota}`, { code: String(codigo) });
        return { valido: data?.valid !== false && data?.success !== false };
    } catch (error) {
        const e = new Error(erroIfood(error, 'Código não aceito pelo iFood.')); e.status = 422; throw e;
    }
};

export const rastrearEntregador = async (tenantId, orderId) => {
    const reg = await pedidoDaLoja(tenantId, orderId);
    const { http } = await ifoodApi(tenantId);
    try {
        const { data } = await http.get(`/order/v1.0/orders/${reg.ifood_order_id}/tracking`);
        return data;
    } catch (error) {
        if (error.response?.status === 404) return null;
        const e = new Error(erroIfood(error, 'Rastreio ainda não disponível.')); e.status = 422; throw e;
    }
};
