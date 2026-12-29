// =============================================================================
// Contas a Pagar e Receber — ações de manutenção
// -----------------------------------------------------------------------------
// Opções da tela (fornecedores, categorias, finalizadoras), nova conta a
// receber manual, editar, cancelar e estornar baixa. Tudo sempre dentro da
// própria loja (id_tenant).
// =============================================================================
import { v4 as uuidv4 } from 'uuid';
import prisma from '../config/prisma.js';
import financeiroService from '../services/financialService.js';

const tenantDe = (req) => Number(req.tenantId);
const criadoPor = (req) => {
    const id = req.user?.id_usuario;
    return (!id || isNaN(Number(id))) ? null : Number(id);
};
const dinheiro = (v) => Math.round(Number(v) * 100) / 100;
const dataSemHora = (ymd) => new Date(`${String(ymd).split('T')[0]}T00:00:00.000Z`);
const ymdValida = (v) => /^\d{4}-\d{2}-\d{2}/.test(String(v || ''));

// Categorias iniciais para a loja não começar com a lista vazia
const CATEGORIAS_PADRAO = [
    ['Compra de mercadorias', 'DESPESA'], ['Aluguel', 'DESPESA'], ['Água, luz e internet', 'DESPESA'],
    ['Salários e pró-labore', 'DESPESA'], ['Impostos', 'DESPESA'], ['Taxas de cartão e bancárias', 'DESPESA'],
    ['Outras despesas', 'DESPESA'], ['Outras receitas', 'RECEITA']
];

const garantirCategorias = async (id_tenant) => {
    const temDespesa = await prisma.financeiro_categorias.count({ where: { id_tenant, tipo: 'DESPESA' } });
    if (temDespesa > 0) return;
    for (const [nome, tipo] of CATEGORIAS_PADRAO) {
        const existe = await prisma.financeiro_categorias.findFirst({ where: { id_tenant, nome, tipo } });
        if (!existe) await prisma.financeiro_categorias.create({ data: { id_tenant, nome, tipo, ativo: true } });
    }
};

// Vendas antigas ficaram sem categoria por um erro já corrigido: liga pelo nome da descrição
const repararCategoriasDeVendas = async (id_tenant) => {
    for (const nome of ['Vendas PDV', 'Vendas E-commerce']) {
        const cat = await prisma.financeiro_categorias.findFirst({ where: { id_tenant, nome, tipo: 'RECEITA' } });
        if (!cat) continue;
        await prisma.financeiro_contas_receber.updateMany({
            where: { id_tenant, id_categoria: null, descricao: { contains: `(${nome})` } },
            data: { id_categoria: cat.id }
        });
    }
};

const validarCategoria = async (id_categoria, id_tenant, tipo) => {
    if (!id_categoria) return null;
    const cat = await prisma.financeiro_categorias.findFirst({ where: { id: Number(id_categoria), id_tenant, tipo } });
    if (!cat) throw new Error('Categoria não encontrada nesta loja.');
    return cat.id;
};
const validarFornecedor = async (id_fornecedor, id_tenant) => {
    if (!id_fornecedor) return null;
    const f = await prisma.fornecedores.findFirst({ where: { id_fornecedor: Number(id_fornecedor), id_tenant } });
    if (!f) throw new Error('Fornecedor não encontrado nesta loja.');
    return f.id_fornecedor;
};
const validarCliente = async (id_usuario, id_tenant) => {
    if (!id_usuario) return null;
    const u = await prisma.usuarios.findFirst({ where: { id_usuario: Number(id_usuario), id_tenant } });
    if (!u) throw new Error('Cliente não encontrado nesta loja.');
    return u.id_usuario;
};

const modelo = (tipo) => tipo === 'receber' ? prisma.financeiro_contas_receber : prisma.financeiro_contas_pagar;
const campoPago = (tipo) => tipo === 'receber' ? 'valor_recebido' : 'valor_pago';

// -----------------------------------------------------------------------------
// GET /admin/financial/opcoes — fornecedores, categorias e finalizadoras
// -----------------------------------------------------------------------------
export const getOpcoesContas = async (req, res) => {
    try {
        const id_tenant = tenantDe(req);
        await garantirCategorias(id_tenant);
        await repararCategoriasDeVendas(id_tenant);
        const [fornecedores, categorias, finalizadoras] = await Promise.all([
            prisma.fornecedores.findMany({ where: { id_tenant }, select: { id_fornecedor: true, nome_loja: true }, orderBy: { nome_loja: 'asc' } }),
            prisma.financeiro_categorias.findMany({ where: { id_tenant, ativo: true }, select: { id: true, nome: true, tipo: true }, orderBy: { nome: 'asc' } }),
            prisma.fiscal_formas_pagamento.findMany({ where: { tenant_id: String(id_tenant) }, select: { id: true, descricao: true, codigo_sefaz: true }, orderBy: { descricao: 'asc' } })
        ]);
        res.json({ fornecedores, categorias, finalizadoras });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// GET /admin/financial/clientes?q= — busca simples para a conta a receber
export const buscarClientesConta = async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        if (q.length < 2) return res.json([]);
        const clientes = await prisma.usuarios.findMany({
            where: { id_tenant: tenantDe(req), OR: [{ nome_completo: { contains: q } }, { email: { contains: q } }] },
            select: { id_usuario: true, nome_completo: true, email: true },
            take: 15, orderBy: { nome_completo: 'asc' }
        });
        res.json(clientes);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// -----------------------------------------------------------------------------
// POST /admin/financial/payables — nova conta a pagar (com validação da loja)
// -----------------------------------------------------------------------------
export const criarContaPagarValidada = async (req, res) => {
    try {
        const id_tenant = tenantDe(req);
        const b = req.body || {};
        const parcelas = Math.min(Math.max(parseInt(b.parcelas || 1, 10) || 1, 1), 60);
        if (!String(b.descricao || '').trim()) return res.status(400).json({ message: 'Informe a descrição.' });
        if (!(Number(b.valor_total) > 0)) return res.status(400).json({ message: 'Informe um valor maior que zero.' });
        if (!ymdValida(b.data_vencimento)) return res.status(400).json({ message: 'Informe o vencimento.' });
        const dados = {
            descricao: String(b.descricao).trim(),
            valor_total: dinheiro(b.valor_total),
            data_vencimento: dataSemHora(b.data_vencimento),
            data_competencia: ymdValida(b.data_competencia) ? dataSemHora(b.data_competencia) : undefined,
            id_fornecedor: await validarFornecedor(b.id_fornecedor, id_tenant),
            id_categoria: await validarCategoria(b.id_categoria, id_tenant, 'DESPESA')
        };
        const contas = await financeiroService.criarContaPagar(dados, parcelas, 30, req.user?.id_usuario, id_tenant);
        res.status(201).json({ message: parcelas > 1 ? `${parcelas} parcelas criadas.` : 'Conta criada.', contas });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

// -----------------------------------------------------------------------------
// POST /admin/financial/receivables — nova conta a receber manual
// -----------------------------------------------------------------------------
export const criarContaReceber = async (req, res) => {
    try {
        const id_tenant = tenantDe(req);
        const b = req.body || {};
        const parcelas = Math.min(Math.max(parseInt(b.parcelas || 1, 10) || 1, 1), 60);
        const descricao = String(b.descricao || '').trim();
        const total = dinheiro(b.valor_total);
        if (!descricao) return res.status(400).json({ message: 'Informe a descrição.' });
        if (!(total > 0)) return res.status(400).json({ message: 'Informe um valor maior que zero.' });
        if (!ymdValida(b.data_vencimento)) return res.status(400).json({ message: 'Informe o vencimento.' });

        const id_usuario = await validarCliente(b.id_usuario, id_tenant);
        const id_categoria = await validarCategoria(b.id_categoria, id_tenant, 'RECEITA');
        const valorParcela = dinheiro(total / parcelas);
        const valorUltima = dinheiro(total - valorParcela * (parcelas - 1));
        const primeira = dataSemHora(b.data_vencimento);
        const competencia = ymdValida(b.data_competencia) ? dataSemHora(b.data_competencia) : primeira;

        const contas = await prisma.$transaction(async (tx) => {
            const criadas = [];
            for (let i = 0; i < parcelas; i++) {
                const valor = i === parcelas - 1 ? valorUltima : valorParcela;
                const venc = new Date(primeira);
                venc.setUTCDate(venc.getUTCDate() + i * 30);
                criadas.push(await tx.financeiro_contas_receber.create({
                    data: {
                        id_tenant, descricao: parcelas > 1 ? `${descricao} (${i + 1}/${parcelas})` : descricao,
                        valor_total: valor, valor_recebido: 0, saldo_restante: valor,
                        data_competencia: competencia, data_vencimento: venc, status: 'PENDENTE',
                        id_usuario, id_categoria, parcela_numero: i + 1, parcela_total: parcelas
                    }
                }));
            }
            return criadas;
        });
        res.status(201).json({ message: parcelas > 1 ? `${parcelas} parcelas criadas.` : 'Conta a receber criada.', contas, grupo: uuidv4() });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

// -----------------------------------------------------------------------------
// PUT /admin/financial/:tipo/:id — editar (payables | receivables)
// -----------------------------------------------------------------------------
export const editarConta = (tipo) => async (req, res) => {
    try {
        const id_tenant = tenantDe(req);
        const conta = await modelo(tipo).findFirst({ where: { id: Number(req.params.id), id_tenant } });
        if (!conta) return res.status(404).json({ message: 'Conta não encontrada.' });
        if (conta.status === 'CANCELADO') return res.status(400).json({ message: 'Conta cancelada não pode ser editada.' });

        const b = req.body || {};
        const data = { atualizado_em: new Date() };
        if (b.descricao !== undefined) {
            if (!String(b.descricao).trim()) return res.status(400).json({ message: 'Informe a descrição.' });
            data.descricao = String(b.descricao).trim();
        }
        if (b.data_vencimento !== undefined) {
            if (!ymdValida(b.data_vencimento)) return res.status(400).json({ message: 'Vencimento inválido.' });
            data.data_vencimento = dataSemHora(b.data_vencimento);
        }
        if (b.id_categoria !== undefined) data.id_categoria = await validarCategoria(b.id_categoria, id_tenant, tipo === 'receber' ? 'RECEITA' : 'DESPESA');
        if (tipo === 'pagar' && b.id_fornecedor !== undefined) data.id_fornecedor = await validarFornecedor(b.id_fornecedor, id_tenant);
        if (tipo === 'receber' && b.id_usuario !== undefined && !conta.id_pedido) data.id_usuario = await validarCliente(b.id_usuario, id_tenant);

        if (b.valor_total !== undefined && dinheiro(b.valor_total) !== dinheiro(conta.valor_total)) {
            const novo = dinheiro(b.valor_total);
            if (!(novo > 0)) return res.status(400).json({ message: 'Informe um valor maior que zero.' });
            if (tipo === 'receber' && conta.id_pedido) return res.status(400).json({ message: 'O valor de uma conta que veio de um pedido não pode ser mudado aqui.' });
            if (Number(conta[campoPago(tipo)]) > 0) return res.status(400).json({ message: 'Esta conta já tem pagamento. Estorne o pagamento antes de mudar o valor.' });
            data.valor_total = novo;
            data.saldo_restante = novo;
        }

        const atualizada = await modelo(tipo).update({ where: { id: conta.id }, data });
        res.json({ message: 'Conta atualizada.', conta: atualizada });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

// -----------------------------------------------------------------------------
// POST /admin/financial/:tipo/:id/cancel — cancelar conta sem pagamento
// -----------------------------------------------------------------------------
export const cancelarConta = (tipo) => async (req, res) => {
    try {
        const id_tenant = tenantDe(req);
        const conta = await modelo(tipo).findFirst({ where: { id: Number(req.params.id), id_tenant } });
        if (!conta) return res.status(404).json({ message: 'Conta não encontrada.' });
        if (conta.status === 'CANCELADO') return res.status(400).json({ message: 'Esta conta já está cancelada.' });
        if (tipo === 'receber' && conta.id_pedido) return res.status(400).json({ message: 'Esta conta veio de um pedido. Cancele o pedido em vez da conta.' });
        if (Number(conta[campoPago(tipo)]) > 0 || conta.status === 'PAGO') {
            return res.status(400).json({ message: 'Esta conta já tem pagamento. Estorne o pagamento antes de cancelar.' });
        }
        await modelo(tipo).update({ where: { id: conta.id }, data: { status: 'CANCELADO', saldo_restante: 0, atualizado_em: new Date() } });
        res.json({ message: 'Conta cancelada.' });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

// -----------------------------------------------------------------------------
// POST /admin/financial/baixas/:id/estornar — desfaz um pagamento/recebimento
// A baixa original fica marcada e é criada uma baixa de estorno (valores
// negativos), para o histórico mostrar o que aconteceu.
// -----------------------------------------------------------------------------
const MARCA_ESTORNO = '[ESTORNADA';

export const estornarBaixa = async (req, res) => {
    try {
        const id_tenant = tenantDe(req);
        const motivo = String(req.body?.motivo || '').trim();
        const resultado = await prisma.$transaction(async (tx) => {
            const baixa = await tx.financeiro_baixas.findFirst({ where: { id: Number(req.params.id), id_tenant } });
            if (!baixa) throw Object.assign(new Error('Pagamento não encontrado.'), { status: 404 });
            if (Number(baixa.valor) <= 0) throw new Error('Este lançamento já é um estorno.');
            if (String(baixa.observacao || '').startsWith(MARCA_ESTORNO)) throw new Error('Este pagamento já foi estornado.');
            if (baixa.id_transacao) throw new Error('Este recebimento veio do pagamento do pedido (site ou maquininha). Estorne pelo pedido.');

            const tipo = baixa.id_conta_pagar ? 'pagar' : 'receber';
            const idConta = baixa.id_conta_pagar || baixa.id_conta_receber;
            const m = tipo === 'pagar' ? tx.financeiro_contas_pagar : tx.financeiro_contas_receber;
            const conta = await m.findFirst({ where: { id: idConta, id_tenant } });
            if (!conta) throw new Error('Conta do pagamento não encontrada.');

            // Dinheiro que saiu/entrou de um caixa do PDV volta para ele
            if (baixa.id_caixa_pdv) {
                const caixa = await tx.caixa_pdv.findFirst({ where: { id_caixa: baixa.id_caixa_pdv, id_tenant } });
                if (!caixa || caixa.status !== 'ABERTO') throw new Error('O caixa deste pagamento já foi fechado. Faça o ajuste no caixa aberto.');
                const vlr = Number(baixa.valor_total_movimento);
                await tx.movimentacao_caixa.create({
                    data: {
                        id_tenant, id_caixa: caixa.id_caixa, tipo: tipo === 'pagar' ? 'ENTRADA' : 'SAIDA', valor: vlr,
                        motivo: `Estorno ${tipo === 'pagar' ? 'pagto' : 'receb.'} conta #${conta.id}`, data_hora: new Date()
                    }
                });
                await tx.caixa_pdv.update({
                    where: { id_caixa: caixa.id_caixa },
                    data: { saldo_sistema: tipo === 'pagar' ? { increment: vlr } : { decrement: vlr } }
                });
            }

            const campo = campoPago(tipo);
            const novoPago = Math.max(dinheiro(Number(conta[campo]) - Number(baixa.valor)), 0);
            const novoSaldo = dinheiro(Number(conta.valor_total) - novoPago);
            await m.update({
                where: { id: conta.id },
                data: {
                    [campo]: novoPago, saldo_restante: novoSaldo,
                    status: novoPago > 0.009 ? 'PARCIALMENTE_PAGO' : 'PENDENTE',
                    data_liquidacao: null, atualizado_em: new Date()
                }
            });

            const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Manaus' });
            await tx.financeiro_baixas.update({
                where: { id: baixa.id },
                data: { observacao: `${MARCA_ESTORNO} em ${quando}] ${baixa.observacao || ''}`.trim() }
            });
            const estorno = await tx.financeiro_baixas.create({
                data: {
                    id_tenant, tipo: baixa.tipo,
                    valor: -Number(baixa.valor), juros: -Number(baixa.juros), multa: -Number(baixa.multa),
                    desconto: -Number(baixa.desconto), valor_total_movimento: -Number(baixa.valor_total_movimento),
                    forma_pagamento: baixa.forma_pagamento, data_baixa: new Date(),
                    id_conta_pagar: baixa.id_conta_pagar, id_conta_receber: baixa.id_conta_receber,
                    id_caixa_pdv: baixa.id_caixa_pdv,
                    observacao: `Estorno do pagamento #${baixa.id}${motivo ? `: ${motivo}` : ''}`,
                    criado_por: null
                }
            });
            return { estorno, conta_id: conta.id };
        });
        res.json({ message: 'Pagamento estornado. A conta voltou a ficar em aberto.', ...resultado });
    } catch (error) {
        res.status(error.status || 400).json({ message: error.message });
    }
};
