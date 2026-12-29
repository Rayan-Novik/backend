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
export const criarPedidoManual = async (req, res, next) => {
    try {
        const id_tenant = Number(req.tenantId);
        const {
            id_cliente, nome_cliente, telefone_cliente,
            itens = [], metodo_envio = 'RETIRADA', endereco = {},
            preco_frete, metodo_pagamento, pago = false,
            desconto = 0, observacao
        } = req.body || {};

        // ---------- 1. Itens (preços do banco) ----------
        if (!Array.isArray(itens) || itens.length === 0) {
            return res.status(400).json({ message: 'Adicione pelo menos um produto.' });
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
            if (!prod) return res.status(400).json({ message: `Produto do item ${idx + 1} não encontrado nesta loja.` });
            if (prod.ativo === false) return res.status(400).json({ message: `"${prod.nome}" está desativado para venda.` });

            const quantidade = num(it.quantidade);
            if (quantidade <= 0) return res.status(400).json({ message: `Quantidade inválida em "${prod.nome}".` });

            let precoUnit = num(prod.preco);
            let variacao = null;
            if (it.id_variacao) {
                variacao = prod.produto_variacoes.find(v => v.id_variacao === Number(it.id_variacao));
                if (!variacao) return res.status(400).json({ message: `Variação inválida em "${prod.nome}".` });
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
                        return res.status(400).json({ message: `"${opc.produto_add?.nome}" passa do máximo permitido em "${prod.nome}".` });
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
                    return res.status(400).json({ message: `Em "${prod.nome}", escolha pelo menos ${grupo.minimo} em "${grupo.nome}".` });
                }
                if (Number(grupo.maximo || 0) > 0 && totalGrupo > Number(grupo.maximo)) {
                    return res.status(400).json({ message: `Em "${prod.nome}", escolha no máximo ${grupo.maximo} em "${grupo.nome}".` });
                }
            }
            const idsValidos = new Set(complementosFinais.map(c => c.id_complemento));
            if (escolhidos.some(e => !idsValidos.has(Number(e.id_complemento)) && num(e.quantidade || 1) > 0)) {
                return res.status(400).json({ message: `Há um adicional que não pertence a "${prod.nome}".` });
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
                return res.status(400).json({ message: 'Para entrega, informe rua, número e bairro.' });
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
        if (precoTotal <= 0) return res.status(400).json({ message: 'O total do pedido precisa ser maior que zero.' });

        const formas = await formasDaLoja(id_tenant);
        const forma = formas.find(f => f.codigo === String(metodo_pagamento || '')) || (!metodo_pagamento ? formas[0] : null);
        if (!forma) return res.status(400).json({ message: 'Escolha uma das finalizadoras cadastradas na loja.' });

        // ---------- 3. Cliente ----------
        let idUsuario = null;
        let nomeAvulso = null;
        if (id_cliente) {
            const cli = await prisma.usuarios.findFirst({ where: { id_usuario: Number(id_cliente), id_tenant } });
            if (!cli) return res.status(400).json({ message: 'Cliente não encontrado nesta loja.' });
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
                    canal_venda: 'painel',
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

            for (const i of itensFinais) {
                const motivo = `Pedido manual #${novo.id_pedido}`;
                if (i.variacao) {
                    const v = await tx.produto_variacoes.update({
                        where: { id_variacao: i.variacao.id_variacao },
                        data: { estoque: { decrement: i.quantidade } }
                    });
                    await tx.movimentacaoEstoque.create({ data: {
                        id_produto: i.prod.id_produto, id_variacao: i.variacao.id_variacao, quantidade: i.quantidade,
                        tipo: 'SAIDA', saldo_momento: Number(v.estoque), motivo, origem_destino: 'PAINEL', usuario_id: usuarioLogado
                    } });
                } else {
                    const p = await tx.produtos.update({
                        where: { id_produto: i.prod.id_produto },
                        data: { estoque: { decrement: i.quantidade } }
                    });
                    await tx.movimentacaoEstoque.create({ data: {
                        id_produto: i.prod.id_produto, quantidade: i.quantidade, tipo: 'SAIDA',
                        saldo_momento: Number(p.estoque), motivo, origem_destino: 'PAINEL', usuario_id: usuarioLogado
                    } });
                }
                for (const c of i.complementos || []) {
                    const qtd = c.quantidade * i.quantidade;
                    const pa = await tx.produtos.updateMany({
                        where: { id_produto: c.id_produto_add, id_tenant },
                        data: { estoque: { decrement: qtd } }
                    });
                    if (pa.count) {
                        const atual = await tx.produtos.findUnique({ where: { id_produto: c.id_produto_add }, select: { estoque: true } });
                        await tx.movimentacaoEstoque.create({ data: {
                            id_produto: c.id_produto_add, quantidade: qtd, tipo: 'SAIDA',
                            saldo_momento: Number(atual?.estoque || 0), motivo: `${motivo} (adicional)`, origem_destino: 'PAINEL', usuario_id: usuarioLogado
                        } });
                    }
                }
            }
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
