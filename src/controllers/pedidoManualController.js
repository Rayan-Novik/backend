// =============================================================================
// Pedido manual pelo painel (tela "Novo pedido")
// -----------------------------------------------------------------------------
// O lojista monta o pedido na web (cliente, itens, entrega ou retirada,
// pagamento). Os preços SEMPRE vêm do banco: o painel só manda IDs e
// quantidades. Estoque, financeiro e aviso de "novo pedido" seguem o mesmo
// caminho dos pedidos do site e do PDV.
// NFC-e não é emitida aqui: pela regra fiscal, só depois do pagamento
// confirmado, pelos fluxos que já existem.
// =============================================================================
import crypto from 'crypto';
import prisma from '../config/prisma.js';
import crediarioService from '../services/crediarioService.js';
import { registrarEntradaFinanceira, gerarRecebivelDePedido } from '../services/financialService.js';
import { syncEstoqueIfoodAutomated } from './integration/ifood/produtoIfoodController.js';

// Usadas só se a loja ainda não cadastrou nenhuma forma em Fiscal → Finalizadoras
export const FORMAS_PAGAMENTO_MANUAL = [
    { codigo: 'DINHEIRO', nome: 'Dinheiro' },
    { codigo: 'PIX', nome: 'PIX' },
    { codigo: 'CARTAO_CREDITO', nome: 'Cartão de crédito' },
    { codigo: 'CARTAO_DEBITO', nome: 'Cartão de débito' },
    { codigo: 'DINHEIRO/CARTAO_ENTREGA', nome: 'Pagar na entrega' }
];

const num = (v) => {
    const n = Number(String(v ?? '').replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
};
const r2 = (v) => Math.round(v * 100) / 100;

const lerConfigEnvio = async (id_tenant) => {
    const cfg = await prisma.$queryRawUnsafe(
        `SELECT chave, valor FROM configuracoes WHERE id_tenant = ? AND chave IN ('RETIRADA_ATIVA','DELIVERY_ATIVO')`,
        id_tenant
    ).catch(() => []);
    const frete = await prisma.$queryRawUnsafe(
        `SELECT chave, valor FROM configuracoes_frete WHERE id_tenant = ? AND chave IN ('CUSTO_FRETE_LOCAL','VALOR_MINIMO_FRETE_GRATIS_LOCAL')`,
        id_tenant
    ).catch(() => []);
    const c = Object.fromEntries(cfg.map(x => [x.chave, String(x.valor ?? '').trim().toLowerCase()]));
    const f = Object.fromEntries(frete.map(x => [x.chave, x.valor]));
    return {
        retirada_ativa: c.RETIRADA_ATIVA !== 'false',
        delivery_ativo: c.DELIVERY_ATIVO !== 'false',
        custo_frete_local: num(f.CUSTO_FRETE_LOCAL),
        frete_gratis_acima_de: num(f.VALOR_MINIMO_FRETE_GRATIS_LOCAL)
    };
};

// Formas de pagamento da loja: as cadastradas em "Cadastrar Forma de Pagamento" (fiscal_formas_pagamento).
// codigo = id da forma; o pedido grava a descrição (igual ao PDV).
const formasDaLoja = async (id_tenant) => {
    const cadastradas = await prisma.fiscal_formas_pagamento.findMany({
        where: { tenant_id: String(id_tenant) },
        orderBy: { created_at: 'asc' }
    });
    if (cadastradas.length) {
        return cadastradas.map(f => ({ codigo: f.id, nome: f.descricao, codigo_sefaz: f.codigo_sefaz, gravar: f.descricao }));
    }
    return FORMAS_PAGAMENTO_MANUAL.map(f => ({ ...f, gravar: f.codigo }));
};

// GET /api/pedidos/manual/config — o que a tela precisa para começar
export const getConfigPedidoManual = async (req, res, next) => {
    try {
        res.json({
            envio: await lerConfigEnvio(req.tenantId),
            formas_pagamento: (await formasDaLoja(req.tenantId)).map(({ gravar, ...f }) => f)
        });
    } catch (error) { next(error); }
};

// POST /api/pedidos/manual

// Permissões do usuário logado (dono e admin podem tudo)
const permsDe = (user) => {
    let p = user?.permissoes || [];
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (_) { p = []; } }
    return Array.isArray(p) ? p.map(x => String(x).toUpperCase()) : [];
};
const temPerm = (user, ...lista) => {
    if (user?.is_dono || user?.isAdmin || user?.role === 'ADMIN') return true;
    const p = permsDe(user);
    return p.includes('ALL') || lista.some(x => p.includes(x));
};
const podeReceber = (user) => temPerm(user, 'PEDIDOS_RECEBER', 'PEDIDOS_MANAGE');
const veTodosPedidos = (user) => temPerm(user, 'PEDIDOS_TODOS', 'PEDIDOS_MANAGE');
// Quem está criando o pedido: funcionário (id) ou dono (sem id)
const vendedorDoUsuario = (user) => {
    const id = Number(user?.id_usuario);
    return { id: user?.is_dono || !Number.isFinite(id) ? null : id, nome: String(user?.nome_completo || (user?.is_dono ? 'Dono' : '') || '').slice(0, 120) || null };
};
const CANAIS_MANUAIS = ['painel', 'gestor'];

class ErroPedido extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}

// Valida o pedido (itens com preço do banco, entrega, desconto, pagamento e cliente). Usado ao criar e ao editar.
const montarPedido = async (id_tenant, body = {}) => {
        const {
            id_cliente, nome_cliente, telefone_cliente,
            itens = [], metodo_envio = 'RETIRADA', endereco = {},
            preco_frete, metodo_pagamento,
            desconto = 0
        } = body;

        // ---------- 1. Itens (preços do banco) ----------
        if (!Array.isArray(itens) || itens.length === 0) {
            throw new ErroPedido('Adicione pelo menos um produto.');
        }
        const idsProdutos = [...new Set(itens.map(i => Number(i.id_produto)).filter(Boolean))];
        const produtos = await prisma.produtos.findMany({
            where: { id_produto: { in: idsProdutos }, id_tenant },
            include: {
                produto_variacoes: true,
                grupos_complemento: { include: { complementos: { include: { produto_add: { select: { id_produto: true, nome: true } } } } } }
            }
        });
        const mapaProd = new Map(produtos.map(p => [p.id_produto, p]));

        const itensFinais = [];
        for (const [idx, it] of itens.entries()) {
            const prod = mapaProd.get(Number(it.id_produto));
            if (!prod) throw new ErroPedido(`Produto do item ${idx + 1} não encontrado nesta loja.`);
            if (prod.ativo === false) throw new ErroPedido(`"${prod.nome}" está desativado para venda.`);

            const quantidade = num(it.quantidade);
            if (quantidade <= 0) throw new ErroPedido(`Quantidade inválida em "${prod.nome}".`);

            let precoUnit = num(prod.preco);
            let variacao = null;
            if (it.id_variacao) {
                variacao = prod.produto_variacoes.find(v => v.id_variacao === Number(it.id_variacao));
                if (!variacao) throw new ErroPedido(`Variação inválida em "${prod.nome}".`);
                precoUnit += num(variacao.preco_adicional);
            }

            // Complementos: só os que pertencem aos grupos deste produto, respeitando mínimo e máximo
            const escolhidos = Array.isArray(it.complementos) ? it.complementos : [];
            const complementosFinais = [];
            for (const grupo of prod.grupos_complemento) {
                let totalGrupo = 0;
                for (const opc of grupo.complementos) {
                    const esc = escolhidos.find(e => Number(e.id_complemento) === opc.id_complemento);
                    const q = esc ? Math.max(0, Math.floor(num(esc.quantidade || 1))) : 0;
                    if (!q) continue;
                    if (q > Number(opc.maximo || 1)) {
                        throw new ErroPedido(`"${opc.produto_add?.nome}" passa do máximo permitido em "${prod.nome}".`);
                    }
                    totalGrupo += q;
                    complementosFinais.push({
                        id_complemento: opc.id_complemento,
                        id_produto_add: opc.id_produto_add,
                        id_grupo: grupo.id_grupo,
                        grupo: grupo.nome,
                        nome: opc.produto_add?.nome || 'Adicional',
                        preco_adicional: num(opc.preco_adicional),
                        quantidade: q
                    });
                    precoUnit += num(opc.preco_adicional) * q;
                }
                if (totalGrupo < Number(grupo.minimo || 0)) {
                    throw new ErroPedido(`Em "${prod.nome}", escolha pelo menos ${grupo.minimo} em "${grupo.nome}".`);
                }
                if (Number(grupo.maximo || 0) > 0 && totalGrupo > Number(grupo.maximo)) {
                    throw new ErroPedido(`Em "${prod.nome}", escolha no máximo ${grupo.maximo} em "${grupo.nome}".`);
                }
            }
            const idsValidos = new Set(complementosFinais.map(c => c.id_complemento));
            if (escolhidos.some(e => !idsValidos.has(Number(e.id_complemento)) && num(e.quantidade || 1) > 0)) {
                throw new ErroPedido(`Há um adicional que não pertence a "${prod.nome}".`);
            }

            itensFinais.push({
                prod, variacao, quantidade,
                preco: r2(precoUnit),
                complementos: complementosFinais.length ? complementosFinais : null,
                observacao: it.observacao ? String(it.observacao).slice(0, 500) : null
            });
        }
        const precoItens = r2(itensFinais.reduce((s, i) => s + i.preco * i.quantidade, 0));

        // ---------- 2. Entrega ou retirada ----------
        const cfgEnvio = await lerConfigEnvio(id_tenant);
        const ehEntrega = String(metodo_envio).toUpperCase() === 'ENTREGA';
        let freteFinal = 0;
        let end = {};
        if (ehEntrega) {
            end = {
                cep: String(endereco.cep || '').replace(/\D/g, '').slice(0, 8) || null,
                logradouro: String(endereco.logradouro || '').trim(),
                numero: String(endereco.numero || '').trim(),
                complemento: String(endereco.complemento || '').trim() || null,
                bairro: String(endereco.bairro || '').trim(),
                cidade: String(endereco.cidade || '').trim(),
                estado: String(endereco.estado || '').trim().toUpperCase().slice(0, 2) || null
            };
            if (!end.logradouro || !end.numero || !end.bairro) {
                throw new ErroPedido('Para entrega, informe rua, número e bairro.');
            }
            if (preco_frete !== undefined && preco_frete !== null && preco_frete !== '') {
                freteFinal = Math.max(0, r2(num(preco_frete)));          // valor digitado pelo lojista
            } else {
                const gratis = cfgEnvio.frete_gratis_acima_de > 0 && precoItens >= cfgEnvio.frete_gratis_acima_de;
                freteFinal = gratis ? 0 : cfgEnvio.custo_frete_local;    // regra da loja
            }
        }

        const descontoFinal = Math.max(0, Math.min(r2(num(desconto)), precoItens));
        const precoTotal = r2(Math.max(0, precoItens - descontoFinal + freteFinal));
        if (precoTotal <= 0) throw new ErroPedido('O total do pedido precisa ser maior que zero.');

        const formas = await formasDaLoja(id_tenant);
        const forma = formas.find(f => f.codigo === String(metodo_pagamento || '')) || (!metodo_pagamento ? formas[0] : null);
        if (!forma) throw new ErroPedido('Escolha uma das finalizadoras cadastradas na loja.');

        // ---------- 3. Cliente ----------
        let idUsuario = null;
        let nomeAvulso = null;
        if (id_cliente) {
            const cli = await prisma.usuarios.findFirst({ where: { id_usuario: Number(id_cliente), id_tenant } });
            if (!cli) throw new ErroPedido('Cliente não encontrado nesta loja.');
            idUsuario = cli.id_usuario;
        } else {
            // Cliente sem cadastro: usa o "Consumidor Final" da loja (o mesmo do PDV) e guarda o nome no pedido
            const emailPadrao = `consumidor_${id_tenant}@pdv.padrao`;
            let consumidor = await prisma.usuarios.findFirst({ where: { email: emailPadrao, id_tenant } });
            if (!consumidor) {
                consumidor = await prisma.usuarios.create({
                    data: { nome_completo: 'Consumidor Final', email: emailPadrao, hash_senha: 'pdv_password_safe', id_tenant }
                });
            }
            idUsuario = consumidor.id_usuario;
            const nome = String(nome_cliente || '').trim();
            const tel = String(telefone_cliente || '').replace(/\D/g, '');
            nomeAvulso = (nome || tel) ? [nome || 'Cliente', tel ? `(${tel})` : ''].join(' ').trim().slice(0, 120) : null;
        }


        return { itensFinais, precoItens, ehEntrega, end, freteFinal, descontoFinal, precoTotal, forma, idUsuario, nomeAvulso, clienteCadastrado: !!id_cliente };
};

// Baixa (SAIDA) ou devolve (ENTRADA) o estoque dos itens, com o registro da movimentação
const movimentarEstoque = async (tx, itensFinais, id_tenant, motivoBase, usuarioLogado, tipo = 'SAIDA') => {
    const op = tipo === 'SAIDA' ? 'decrement' : 'increment';
    for (const i of itensFinais) {
        const motivo = motivoBase;
        if (i.variacao) {
            const v = await tx.produto_variacoes.update({ where: { id_variacao: i.variacao.id_variacao }, data: { estoque: { [op]: i.quantidade } } });
            await tx.movimentacaoEstoque.create({ data: {
                id_produto: i.prod.id_produto, id_variacao: i.variacao.id_variacao, quantidade: i.quantidade,
                tipo, saldo_momento: Number(v.estoque), motivo, origem_destino: 'PAINEL', usuario_id: usuarioLogado
            } });
        } else {
            const pr = await tx.produtos.update({ where: { id_produto: i.prod.id_produto }, data: { estoque: { [op]: i.quantidade } } });
            await tx.movimentacaoEstoque.create({ data: {
                id_produto: i.prod.id_produto, quantidade: i.quantidade, tipo,
                saldo_momento: Number(pr.estoque), motivo, origem_destino: 'PAINEL', usuario_id: usuarioLogado
            } });
        }
        for (const c of i.complementos || []) {
            const qtd = c.quantidade * i.quantidade;
            const pa = await tx.produtos.updateMany({ where: { id_produto: c.id_produto_add, id_tenant }, data: { estoque: { [op]: qtd } } });
            if (pa.count) {
                const atual = await tx.produtos.findUnique({ where: { id_produto: c.id_produto_add }, select: { estoque: true } });
                await tx.movimentacaoEstoque.create({ data: {
                    id_produto: c.id_produto_add, quantidade: qtd, tipo,
                    saldo_momento: Number(atual?.estoque || 0), motivo: `${motivo} (adicional)`, origem_destino: 'PAINEL', usuario_id: usuarioLogado
                } });
            }
        }
    }
};

export const criarPedidoManual = async (req, res, next) => {
    try {
        const id_tenant = Number(req.tenantId);
        const { pago: pagoPedido = false, observacao } = req.body || {};
        // Vendedor sem permissão de receber cria o pedido sempre "a receber"
        const pago = pagoPedido && podeReceber(req.user);
        let dados;
        try { dados = await montarPedido(id_tenant, req.body || {}); }
        catch (e) { if (e instanceof ErroPedido) return res.status(e.status).json({ message: e.message }); throw e; }
        const { itensFinais, precoItens, ehEntrega, end, freteFinal, descontoFinal, precoTotal, forma, idUsuario, nomeAvulso, clienteCadastrado } = dados;
        const id_cliente = clienteCadastrado ? idUsuario : null;
        const vendedor = vendedorDoUsuario(req.user);

        // ---------- 4. Grava pedido + itens + estoque (tudo junto) ----------
        const statusPagamento = pago ? 'PAGO' : 'PENDENTE';
        // Crediário: confere cliente e limite
        const valorCrediario = await crediarioService.valorNoCrediario(id_tenant, forma.gravar, null, precoTotal);
        if (valorCrediario > 0) {
            try { await crediarioService.verificarCompra(id_tenant, id_cliente ? idUsuario : null, valorCrediario); }
            catch (e) { if (e.crediario) return res.status(400).json({ message: e.message }); throw e; }
        }
        const usuarioLogado = Number(req.user?.id_usuario) || null;
        const pedido = await prisma.$transaction(async (tx) => {
            const novo = await tx.pedidos.create({
                data: {
                    usuarios: { connect: { id_usuario: idUsuario } },
                    tenants: { connect: { id: id_tenant } },
                    preco_itens: precoItens,
                    preco_frete: freteFinal,
                    preco_total: precoTotal,
                    metodo_pagamento: forma.gravar,
                    status_pagamento: statusPagamento,
                    status_entrega: 'Pendente',
                    metodo_envio: ehEntrega ? 'Delivery' : 'Retirada na Loja',
                    canal_venda: req.body?.canal === 'gestor' ? 'gestor' : 'painel',
                    id_vendedor: vendedor.id,
                    vendedor_nome: vendedor.nome,
                    nome_cliente_comanda: nomeAvulso,
                    delivery_pin: ehEntrega ? String(crypto.randomInt(1000, 10000)) : null,
                    entrega_cep: end.cep || null,
                    entrega_logradouro: end.logradouro || null,
                    entrega_numero: end.numero || null,
                    entrega_complemento: end.complemento || null,
                    entrega_bairro: end.bairro || null,
                    entrega_cidade: end.cidade || null,
                    entrega_estado: end.estado || null,
                    data_pedido: new Date(),
                    pedido_items: {
                        create: itensFinais.map(i => ({
                            id_produto: i.prod.id_produto,
                            id_variacao: i.variacao?.id_variacao || null,
                            nome: i.prod.nome,
                            quantidade: i.quantidade,
                            preco: i.preco,
                            imagem_url: i.prod.imagem_url || null,
                            id_tenant,
                            observacao: [i.observacao, observacao && i === itensFinais[0] ? `Pedido: ${String(observacao).slice(0, 300)}` : null].filter(Boolean).join(' | ') || null,
                            complementos: i.complementos
                        }))
                    }
                },
                include: { pedido_items: true }
            });

            await movimentarEstoque(tx, itensFinais, id_tenant, `Pedido manual #${novo.id_pedido}`, usuarioLogado, 'SAIDA');
            return novo;
        });

        // ---------- 5. Depois de gravar (falhas aqui não desfazem o pedido) ----------
        try {
            if (statusPagamento === 'PAGO') {
                await registrarEntradaFinanceira({
                    id_pedido: pedido.id_pedido, id_usuario: idUsuario,
                    gateway_provider: 'MANUAL', gateway_id: `manual-${pedido.id_pedido}`,
                    valor_bruto: precoTotal, valor_taxa_real: 0, id_tenant
                });
            }
            await gerarRecebivelDePedido(pedido, id_tenant);
        } catch (e) { console.error('[Pedido manual] financeiro:', e.message); }

        try {
            for (const i of itensFinais) {
                const atual = await prisma.produtos.findUnique({ where: { id_produto: i.prod.id_produto }, select: { estoque: true } });
                if (atual) await syncEstoqueIfoodAutomated(id_tenant, i.prod.id_produto, atual.estoque);
            }
        } catch (e) { /* iFood é opcional */ }

        try {
            const io = req.app.get('socketio');
            if (io) io.emit('novo_pedido', {
                id: pedido.id_pedido, total: precoTotal, cliente: nomeAvulso || 'Cliente',
                status: statusPagamento, canal: 'painel', id_tenant
            });
        } catch (e) { /* aviso é opcional */ }

        res.status(201).json({
            message: `Pedido #${pedido.id_pedido} criado.`,
            pedido: {
                id_pedido: pedido.id_pedido,
                preco_itens: precoItens, desconto: descontoFinal, preco_frete: freteFinal, preco_total: precoTotal,
                status_pagamento: statusPagamento, metodo_envio: pedido.metodo_envio, delivery_pin: pedido.delivery_pin
            }
        });
    } catch (error) {
        next(error);
    }
};


// ---------------------------------------------------------------------------
// Pedidos do vendedor (Gestor): listar, abrir e editar pedidos abertos
// ---------------------------------------------------------------------------

// Por que este pedido não pode ser editado (ou null se pode)
const motivoNaoEditavel = async (ped, user, id_tenant) => {
    if (!ped) return { status: 404, message: 'Pedido não encontrado nesta loja.' };
    const vendedor = vendedorDoUsuario(user);
    if (!veTodosPedidos(user) && ped.id_vendedor !== vendedor.id) return { status: 403, message: 'Este pedido é de outro vendedor.' };
    if (!CANAIS_MANUAIS.includes(ped.canal_venda)) return { status: 409, message: 'Só pedidos feitos pelo painel ou pelo Gestor podem ser editados. Pedidos do site, do caixa e do iFood não.' };
    if (ped.status_pagamento === 'CANCELADO' || /cancel/i.test(ped.status_entrega || '')) return { status: 409, message: 'Pedido cancelado não pode ser editado.' };
    if (ped.status_pagamento === 'PAGO') return { status: 409, message: 'Pedido já pago não pode ser editado. Para mudar, cancele e faça um novo.' };
    if (ped.status_entrega !== 'Pendente') return { status: 409, message: `O pedido já está "${ped.status_entrega}". Só pedido pendente pode ser editado.` };
    const nota = await prisma.fiscal_notas.findFirst({ where: { id_pedido: ped.id_pedido, tenant_id: String(id_tenant), status: { in: ['AUTORIZADA', 'PROCESSANDO', 'CONTINGENCIA'] } }, select: { id: true } });
    if (nota) return { status: 409, message: 'Pedido com nota fiscal não pode ser editado.' };
    const recebido = await prisma.financeiro_contas_receber.findFirst({ where: { id_tenant, id_pedido: ped.id_pedido, valor_recebido: { gt: 0 } }, select: { id: true } });
    if (recebido) return { status: 409, message: 'Este pedido já tem pagamento recebido no financeiro. Não pode ser editado.' };
    const noCrediario = await crediarioService.valorNoCrediario(id_tenant, ped.metodo_pagamento, null, Number(ped.preco_total)).catch(() => 0);
    if (noCrediario > 0) return { status: 409, message: 'Pedido no crediário não pode ser editado. Cancele e faça um novo.' };
    return null;
};

const nomeCliente = (ped) => ped.nome_cliente_comanda || (ped.usuarios && !/@pdv\.padrao$/i.test(ped.usuarios.email || '') ? ped.usuarios.nome_completo : null) || 'Consumidor final';

// GET /api/pedidos/vendedor — pedidos feitos pelo painel/Gestor (o vendedor vê só os dele)
export const listarPedidosVendedor = async (req, res, next) => {
    try {
        const id_tenant = Number(req.tenantId);
        const todos = veTodosPedidos(req.user);
        const vendedor = vendedorDoUsuario(req.user);
        const where = { id_tenant, canal_venda: { in: CANAIS_MANUAIS } };
        if (!todos) where.id_vendedor = vendedor.id ?? -1;
        const pedidos = await prisma.pedidos.findMany({
            where,
            orderBy: { data_pedido: 'desc' },
            take: Math.min(Number(req.query.limite) || 50, 200),
            include: { usuarios: { select: { nome_completo: true, email: true } }, pedido_items: { select: { quantidade: true, deletado_em: true } } },
        });
        res.json({
            ve_todos: todos,
            pedidos: pedidos.map(p => ({
                id_pedido: p.id_pedido,
                data_pedido: p.data_pedido,
                cliente: nomeCliente(p),
                vendedor: p.vendedor_nome,
                preco_total: Number(p.preco_total),
                status_pagamento: p.status_pagamento,
                status_entrega: p.status_entrega,
                metodo_envio: p.metodo_envio,
                metodo_pagamento: p.metodo_pagamento,
                itens: p.pedido_items.filter(i => !i.deletado_em).length,
                aberto: p.status_entrega === 'Pendente' && p.status_pagamento !== 'PAGO' && p.status_pagamento !== 'CANCELADO',
            })),
        });
    } catch (error) { next(error); }
};

// GET /api/pedidos/manual/:id — pedido para abrir e editar
export const obterPedidoManual = async (req, res, next) => {
    try {
        const id_tenant = Number(req.tenantId);
        const ped = await prisma.pedidos.findFirst({
            where: { id_pedido: Number(req.params.id), id_tenant },
            include: { pedido_items: true, usuarios: { select: { id_usuario: true, nome_completo: true, email: true } } },
        });
        if (!ped) return res.status(404).json({ message: 'Pedido não encontrado nesta loja.' });
        if (!veTodosPedidos(req.user) && ped.id_vendedor !== vendedorDoUsuario(req.user).id) return res.status(403).json({ message: 'Este pedido é de outro vendedor.' });
        const bloqueio = await motivoNaoEditavel(ped, req.user, id_tenant);
        const consumidor = /@pdv\.padrao$/i.test(ped.usuarios?.email || '');
        res.json({
            id_pedido: ped.id_pedido,
            data_pedido: ped.data_pedido,
            editavel: !bloqueio,
            motivo_nao_editavel: bloqueio?.message || null,
            cliente: consumidor ? null : { id_usuario: ped.usuarios?.id_usuario, nome: ped.usuarios?.nome_completo },
            nome_cliente: ped.nome_cliente_comanda,
            vendedor: ped.vendedor_nome,
            metodo_envio: ped.metodo_envio === 'Delivery' ? 'ENTREGA' : 'RETIRADA',
            endereco: { cep: ped.entrega_cep, logradouro: ped.entrega_logradouro, numero: ped.entrega_numero, complemento: ped.entrega_complemento, bairro: ped.entrega_bairro, cidade: ped.entrega_cidade, estado: ped.entrega_estado },
            preco_itens: Number(ped.preco_itens),
            preco_frete: Number(ped.preco_frete || 0),
            preco_total: Number(ped.preco_total),
            desconto: Math.max(0, r2(Number(ped.preco_itens) + Number(ped.preco_frete || 0) - Number(ped.preco_total))),
            metodo_pagamento: ped.metodo_pagamento,
            status_pagamento: ped.status_pagamento,
            status_entrega: ped.status_entrega,
            itens: ped.pedido_items.filter(i => !i.deletado_em).map(i => ({
                id_produto: i.id_produto,
                id_variacao: i.id_variacao,
                nome: i.nome,
                quantidade: Number(i.quantidade),
                preco: Number(i.preco),
                observacao: i.observacao,
                complementos: Array.isArray(i.complementos) ? i.complementos.map(c => ({ id_complemento: c.id_complemento, quantidade: c.quantidade, nome: c.nome })) : [],
            })),
        });
    } catch (error) { next(error); }
};

// PUT /api/pedidos/manual/:id — edita pedido aberto: devolve o estoque antigo, grava os itens novos e refaz a conta a receber
export const editarPedidoManual = async (req, res, next) => {
    try {
        const id_tenant = Number(req.tenantId);
        const id = Number(req.params.id);
        const ped = await prisma.pedidos.findFirst({ where: { id_pedido: id, id_tenant }, include: { pedido_items: true } });
        const bloqueio = await motivoNaoEditavel(ped, req.user, id_tenant);
        if (bloqueio) return res.status(bloqueio.status).json({ message: bloqueio.message });

        let dados;
        try { dados = await montarPedido(id_tenant, req.body || {}); }
        catch (e) { if (e instanceof ErroPedido) return res.status(e.status).json({ message: e.message }); throw e; }
        const { itensFinais, precoItens, ehEntrega, end, freteFinal, precoTotal, forma, idUsuario, nomeAvulso } = dados;
        if (await crediarioService.valorNoCrediario(id_tenant, forma.gravar, null, precoTotal) > 0) {
            return res.status(409).json({ message: 'Na edição não dá para passar o pedido para o crediário. Cancele e faça um novo pedido no crediário.' });
        }
        const pago = !!req.body?.pago && podeReceber(req.user);
        const observacao = req.body?.observacao;
        const usuarioLogado = Number(req.user?.id_usuario) || null;
        const itensAntigos = ped.pedido_items.filter(i => !i.deletado_em && i.id_produto).map(i => ({
            prod: { id_produto: i.id_produto },
            variacao: i.id_variacao ? { id_variacao: i.id_variacao } : null,
            quantidade: Number(i.quantidade),
            complementos: Array.isArray(i.complementos) ? i.complementos.filter(c => c.id_produto_add) : null,
        }));

        const atualizado = await prisma.$transaction(async (tx) => {
            // Confere de novo dentro da transação: ninguém despachou ou pagou no meio
            const agora = await tx.pedidos.findUnique({ where: { id_pedido: id }, select: { status_entrega: true, status_pagamento: true } });
            if (agora.status_entrega !== 'Pendente' || agora.status_pagamento === 'PAGO') throw new ErroPedido('O pedido mudou enquanto você editava. Abra de novo.', 409);
            await movimentarEstoque(tx, itensAntigos, id_tenant, `Pedido #${id} editado (devolve itens antigos)`, usuarioLogado, 'ENTRADA');
            await tx.pedido_items.deleteMany({ where: { id_pedido: id } });
            const upd = await tx.pedidos.update({
                where: { id_pedido: id },
                data: {
                    usuarios: { connect: { id_usuario: idUsuario } },
                    preco_itens: precoItens,
                    preco_frete: freteFinal,
                    preco_total: precoTotal,
                    metodo_pagamento: forma.gravar,
                    status_pagamento: pago ? 'PAGO' : 'PENDENTE',
                    metodo_envio: ehEntrega ? 'Delivery' : 'Retirada na Loja',
                    nome_cliente_comanda: nomeAvulso,
                    delivery_pin: ehEntrega ? (ped.delivery_pin || String(crypto.randomInt(1000, 10000))) : null,
                    entrega_cep: end.cep || null,
                    entrega_logradouro: end.logradouro || null,
                    entrega_numero: end.numero || null,
                    entrega_complemento: end.complemento || null,
                    entrega_bairro: end.bairro || null,
                    entrega_cidade: end.cidade || null,
                    entrega_estado: end.estado || null,
                    pedido_items: {
                        create: itensFinais.map(i => ({
                            id_produto: i.prod.id_produto,
                            id_variacao: i.variacao?.id_variacao || null,
                            nome: i.prod.nome,
                            quantidade: i.quantidade,
                            preco: i.preco,
                            imagem_url: i.prod.imagem_url || null,
                            id_tenant,
                            observacao: [i.observacao, observacao && i === itensFinais[0] ? `Pedido: ${String(observacao).slice(0, 300)}` : null].filter(Boolean).join(' | ') || null,
                            complementos: i.complementos
                        }))
                    }
                },
            });
            await movimentarEstoque(tx, itensFinais, id_tenant, `Pedido #${id} editado`, usuarioLogado, 'SAIDA');
            // A conta a receber antiga (sem nada recebido) é refeita com o valor novo
            await tx.financeiro_contas_receber.deleteMany({ where: { id_tenant, id_pedido: id, valor_recebido: 0 } });
            return upd;
        });

        try {
            if (atualizado.status_pagamento === 'PAGO') {
                await registrarEntradaFinanceira({
                    id_pedido: id, id_usuario: idUsuario, gateway_provider: 'MANUAL', gateway_id: `manual-${id}`,
                    valor_bruto: precoTotal, valor_taxa_real: 0, id_tenant
                });
            }
            await gerarRecebivelDePedido(atualizado, id_tenant);
        } catch (e) { console.error('[Pedido manual] financeiro na edição:', e.message); }
        try {
            const ids = new Set([...itensAntigos, ...itensFinais].map(i => i.prod.id_produto));
            for (const idp of ids) {
                const atual = await prisma.produtos.findUnique({ where: { id_produto: idp }, select: { estoque: true } });
                if (atual) await syncEstoqueIfoodAutomated(id_tenant, idp, atual.estoque);
            }
        } catch (e) { /* iFood é opcional */ }
        try { req.app.get('socketio')?.emit('pedido_atualizado', { id, id_tenant }); } catch (e) { /* aviso é opcional */ }

        res.json({ message: `Pedido #${id} atualizado.`, pedido: { id_pedido: id, preco_total: precoTotal, status_pagamento: atualizado.status_pagamento } });
    } catch (error) {
        if (error instanceof ErroPedido) return res.status(error.status).json({ message: error.message });
        next(error);
    }
};
