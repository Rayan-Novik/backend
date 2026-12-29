import sharedPrisma from '../config/prisma.js';
import { v4 as uuidv4 } from 'uuid';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

const ESTIMATIVAS_TAXAS = {
    MERCADOPAGO: { porcentagem: 4.99, fixo: 0.00 },
    STRIPE: { porcentagem: 3.99, fixo: 0.39 },
    ASAAS: { porcentagem: 1.99, fixo: 0.00 },
    ABACATEPAY: { porcentagem: 2.00, fixo: 0.00 },
    MERCADOLIVRE: { porcentagem: 16.00, fixo: 0.00 },
    MAQUININHA_CREDITO: { porcentagem: 4.50, fixo: 0.00 },
    MAQUININHA_DEBITO: { porcentagem: 1.99, fixo: 0.00 },  
    MAQUININHA_PIX: { porcentagem: 0.00, fixo: 0.00 },     
    DINHEIRO: { porcentagem: 0.00, fixo: 0.00 }            
};

export const registrarEntradaFinanceira = async ({
    id_pedido,
    id_usuario,
    gateway_provider,
    gateway_id,
    valor_bruto,
    valor_taxa_real = null,
    id_tenant
}) => {
    try {
        const bruto = Number(valor_bruto);
        let valorFinal = bruto;

        if (isNaN(valorFinal) || valorFinal === 0) {
            const pedidoBackup = await prisma.pedidos.findFirst({
                where: { id_pedido: Number(id_pedido), id_tenant },
                select: { preco_total: true }
            });
            if (pedidoBackup) valorFinal = Number(pedidoBackup.preco_total);
        }

        let taxa = 0;

        if (valor_taxa_real !== null && !isNaN(Number(valor_taxa_real))) {
            taxa = Number(valor_taxa_real);
        } else {
            const taxConfig = await prisma.SiteConfig.findUnique({
                where: { chave: 'GATEWAY_TAXES' }
            });

            const taxasCustomizadas = taxConfig ? taxConfig.valor : ESTIMATIVAS_TAXAS;
            const regra = taxasCustomizadas[gateway_provider] || { porcentagem: 0, fixo: 0 };
            taxa = (valorFinal * (Number(regra.porcentagem) / 100)) + Number(regra.fixo);
        }

        taxa = Math.round(taxa * 100) / 100;
        const liquido = Math.round((valorFinal - taxa) * 100) / 100;

        const transacao = await prisma.transacoes_financeiras.create({
            data: {
                id_pedido: Number(id_pedido),
                id_usuario: Number(id_usuario),
                id_tenant: id_tenant,
                gateway_provider: gateway_provider || 'DESCONHECIDO',
                gateway_id: String(gateway_id),
                tipo: 'ENTRADA',
                valor_bruto: valorFinal,
                valor_taxa: taxa,
                valor_liquido: liquido,
                data_criacao: new Date()
            }
        });

        console.log(`💰 [FINANCEIRO] ${gateway_provider} | Pedido #${id_pedido} | Bruto: ${valorFinal} | Taxa: ${taxa} | Líq: ${liquido}`);

        try {
            // Contas criadas pela regra da finalizadora (a prazo, fiado) não são baixadas aqui
            const contaReceber = await prisma.financeiro_contas_receber.findFirst({
                where: { id_pedido: Number(id_pedido), id_tenant: Number(id_tenant), origem_regra: null, status: { in: ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'] } }
            });

            if (contaReceber && contaReceber.status !== 'PAGO') {
                let formaPagamento = 'OUTRO';
                if (['MERCADOPAGO', 'STRIPE', 'ABACATEPAY', 'ASAAS', 'MAQUININHA_PIX'].includes(gateway_provider)) formaPagamento = 'PIX'; 
                if (['MAQUININHA_CREDITO', 'MAQUININHA_DEBITO'].includes(gateway_provider)) formaPagamento = 'CARTAO_CREDITO'; 

                const obsDetalhada = `Recebimento Auto via ${gateway_provider}. ID: ${gateway_id}. Bruto: R$${valorFinal.toFixed(2)} - Taxa: R$${taxa.toFixed(2)} = Líq: R$${liquido.toFixed(2)}`;

                await baixarContaReceber(contaReceber.id, {
                    valor: valorFinal,      
                    juros: 0,
                    multa: 0,
                    desconto: taxa, 
                    forma_pagamento: formaPagamento,
                    id_transacao: transacao.id_transacao,
                    observacao: obsDetalhada
                }, null, id_tenant);
                
                console.log(`✅ [ERP] Conta a Receber #${contaReceber.id} conciliada com sucesso.`);
            }
        } catch (baixaError) {
            console.warn(`⚠️ [ERP] Falha ao conciliar conta automática: ${baixaError.message}`);
        }

        return transacao;
    } catch (error) {
        console.error("❌ Erro CRÍTICO ao registrar financeiro:", error);
        return null; 
    }
};

export const criarContaPagar = async (dados, parcelas = 1, intervaloDias = 30, userId, id_tenant) => {
    id_tenant = Number(id_tenant);
    const grupoUuid = uuidv4();
    const valorTotal = Number(dados.valor_total);
    const valorParcela = parseFloat((valorTotal / parcelas).toFixed(2));
    const valorUltimaParcela = parseFloat((valorTotal - (valorParcela * (parcelas - 1))).toFixed(2));

    const dataCompetencia = dados.data_competencia ? new Date(dados.data_competencia) : (dados.data_vencimento ? new Date(dados.data_vencimento) : new Date());

    const idFornecedor = dados.id_fornecedor && dados.id_fornecedor !== "" ? Number(dados.id_fornecedor) : null;
    const idCategoria = dados.id_categoria && dados.id_categoria !== "" ? Number(dados.id_categoria) : null;

    const contasCriadas = [];

    await prisma.$transaction(async (tx) => {
        for (let i = 0; i < parcelas; i++) {
            const isLast = i === (parcelas - 1);
            const valorAtual = isLast ? valorUltimaParcela : valorParcela;

            const vencimento = new Date(dados.data_vencimento);
            vencimento.setDate(vencimento.getDate() + (i * intervaloDias));

            const novaConta = await tx.financeiro_contas_pagar.create({
                data: {
                    id_tenant: id_tenant,
                    id_loja: dados.id_loja || null,
                    descricao: parcelas > 1 ? `${dados.descricao} (${i + 1}/${parcelas})` : dados.descricao,
                    valor_total: valorAtual,
                    valor_pago: 0,
                    saldo_restante: valorAtual,
                    data_competencia: dataCompetencia,
                    data_vencimento: vencimento,
                    status: 'PENDENTE',
                    id_fornecedor: idFornecedor,
                    id_categoria: idCategoria,
                    parcela_numero: i + 1,
                    parcela_total: parcelas,
                    grupo_uuid: grupoUuid,
                    criado_por: (!userId || isNaN(Number(userId)) || userId === 'DONO') ? null : Number(userId),
                    atualizado_em: new Date()
                }
            });
            contasCriadas.push(novaConta);
        }
    });

    return contasCriadas;
};

// Converte a finalizadora escolhida (código SEFAZ) na forma gravada na baixa
const FORMAS_VALIDAS = ['DINHEIRO', 'PIX', 'BOLETO', 'CARTAO_CREDITO', 'CARTAO_DEBITO', 'TRANSFERENCIA', 'OUTRO'];
const FORMA_POR_SEFAZ = { '01': 'DINHEIRO', '17': 'PIX', '20': 'PIX', '15': 'BOLETO', '03': 'CARTAO_CREDITO', '04': 'CARTAO_DEBITO', '16': 'TRANSFERENCIA', '18': 'TRANSFERENCIA' };
export const prepararBaixa = async (dadosBaixa, id_tenant) => {
    const d = { ...dadosBaixa };
    if (d.id_finalizadora) {
        const fin = await prisma.fiscal_formas_pagamento.findFirst({ where: { id: String(d.id_finalizadora), tenant_id: String(id_tenant) } });
        if (!fin) throw new Error('Finalizadora não encontrada nesta loja.');
        d.forma_pagamento = FORMA_POR_SEFAZ[fin.codigo_sefaz] || 'OUTRO';
        d.observacao = [`Finalizadora: ${fin.descricao}`, d.observacao].filter(Boolean).join(' · ');
    }
    if (!FORMAS_VALIDAS.includes(d.forma_pagamento)) d.forma_pagamento = 'OUTRO';
    for (const k of ['valor', 'juros', 'multa', 'desconto']) {
        const v = Number(d[k] || 0);
        if (!Number.isFinite(v) || v < 0) throw new Error('Valores da baixa inválidos.');
    }
    if (!(Number(d.valor) > 0)) throw new Error('Informe um valor maior que zero.');
    return d;
};

export const baixarContaPagar = async (idConta, dadosBaixaBruto, userId, id_tenant) => {
    id_tenant = Number(id_tenant);
    const dadosBaixa = await prepararBaixa(dadosBaixaBruto, id_tenant);
    return await prisma.$transaction(async (tx) => {
        const conta = await tx.financeiro_contas_pagar.findFirst({ 
            where: { id: Number(idConta), id_tenant: id_tenant } 
        });

        if (!conta) throw new Error('Conta a pagar não encontrada nesta loja.');
        if (conta.status === 'PAGO' || conta.status === 'CANCELADO') throw new Error('Conta já liquidada/cancelada.');

        const valorAmortizado = Number(dadosBaixa.valor);
        const juros = Number(dadosBaixa.juros || 0);
        const multa = Number(dadosBaixa.multa || 0);
        const desconto = Number(dadosBaixa.desconto || 0);
        const valorTotalMovimento = (valorAmortizado + juros + multa) - desconto;

        const novoValorPago = Number(conta.valor_pago) + valorAmortizado;
        const novoSaldo = Number(conta.valor_total) - novoValorPago;

        if (novoSaldo < -0.01) throw new Error(`Valor da baixa excede o saldo.`);

        let novoStatus = 'PARCIALMENTE_PAGO';
        let dataLiquidacao = null;
        if (Math.abs(novoSaldo) <= 0.01) {
            novoStatus = 'PAGO';
            dataLiquidacao = new Date();
        }

        const contaAtualizada = await tx.financeiro_contas_pagar.update({
            where: { id: conta.id },
            data: {
                valor_pago: novoValorPago,
                saldo_restante: novoSaldo <= 0.01 ? 0 : novoSaldo,
                status: novoStatus,
                data_liquidacao: dataLiquidacao,
                atualizado_em: new Date()
            }
        });

        const baixa = await tx.financeiro_baixas.create({
            data: {
                id_tenant: id_tenant,
                tipo: 'DESPESA',
                valor: valorAmortizado,
                juros, multa, desconto,
                valor_total_movimento: valorTotalMovimento,
                forma_pagamento: dadosBaixa.forma_pagamento,
                data_baixa: new Date(dadosBaixa.data_baixa || Date.now()),
                id_conta_pagar: conta.id,
                id_caixa_pdv: dadosBaixa.id_caixa_pdv ? Number(dadosBaixa.id_caixa_pdv) : null,
                observacao: dadosBaixa.observacao,
                criado_por: (!userId || isNaN(Number(userId)) || userId === 'DONO') ? null : Number(userId)
            }
        });

        if (dadosBaixa.id_caixa_pdv) {
            const caixa = await tx.caixa_pdv.findFirst({ 
                where: { id_caixa: Number(dadosBaixa.id_caixa_pdv), id_tenant: id_tenant } 
            });
            if (!caixa || caixa.status !== 'ABERTO') throw new Error('Caixa PDV fechado ou não encontrado.');

            await tx.movimentacao_caixa.create({
                data: {
                    id_caixa: caixa.id_caixa,
                    tipo: 'SAIDA',
                    valor: valorTotalMovimento,
                    motivo: `Pagto Conta #${conta.id} - ${conta.descricao}`,
                    data_hora: new Date()
                }
            });

            await tx.caixa_pdv.update({
                where: { id_caixa: caixa.id_caixa },
                data: { saldo_sistema: { decrement: valorTotalMovimento } }
            });
        }

        return { conta: contaAtualizada, baixa };
    });
};

export const baixarContaReceber = async (idConta, dadosBaixaBruto, userId, id_tenant) => {
    id_tenant = Number(id_tenant);
    const dadosBaixa = await prepararBaixa(dadosBaixaBruto, id_tenant);
    return await prisma.$transaction(async (tx) => {
        const conta = await tx.financeiro_contas_receber.findFirst({ 
            where: { id: Number(idConta), id_tenant: id_tenant } 
        });

        if (!conta) throw new Error('Conta não encontrada nesta loja.');
        if (conta.status === 'PAGO') throw new Error('Conta já recebida.');
        if (conta.status === 'CANCELADO') throw new Error('Conta cancelada.');

        const valorAmortizado = Number(dadosBaixa.valor);
        const juros = Number(dadosBaixa.juros || 0);
        const multa = Number(dadosBaixa.multa || 0);
        const desconto = Number(dadosBaixa.desconto || 0); 
        
        const valorTotalMovimento = (valorAmortizado + juros + multa) - desconto;

        const novoValorRecebido = Number(conta.valor_recebido) + valorAmortizado;
        const novoSaldo = Number(conta.valor_total) - novoValorRecebido;
        if (novoSaldo < -0.01) throw new Error('Valor do recebimento maior que o saldo da conta.');

        let novoStatus = Math.abs(novoSaldo) <= 0.01 ? 'PAGO' : 'PARCIALMENTE_PAGO';
        let dataLiquidacao = novoStatus === 'PAGO' ? new Date() : null;

        const contaAtualizada = await tx.financeiro_contas_receber.update({
            where: { id: conta.id },
            data: {
                valor_recebido: novoValorRecebido,
                saldo_restante: novoSaldo <= 0.01 ? 0 : novoSaldo,
                status: novoStatus,
                data_liquidacao: dataLiquidacao,
                atualizado_em: new Date()
            }
        });

        const baixa = await tx.financeiro_baixas.create({
            data: {
                id_tenant: id_tenant,
                tipo: 'RECEITA',
                valor: valorAmortizado,
                juros, multa, desconto,
                valor_total_movimento: valorTotalMovimento,
                forma_pagamento: dadosBaixa.forma_pagamento,
                data_baixa: new Date(dadosBaixa.data_baixa || Date.now()),
                id_conta_receber: conta.id,
                id_transacao: dadosBaixa.id_transacao ? Number(dadosBaixa.id_transacao) : null,
                id_caixa_pdv: dadosBaixa.id_caixa_pdv ? Number(dadosBaixa.id_caixa_pdv) : null,
                observacao: dadosBaixa.observacao, 
                criado_por: (!userId || isNaN(Number(userId)) || userId === 'DONO') ? null : Number(userId)
            }
        });

        if (dadosBaixa.id_caixa_pdv) {
            const caixa = await tx.caixa_pdv.findFirst({ 
                where: { id_caixa: Number(dadosBaixa.id_caixa_pdv), id_tenant: id_tenant } 
            });
            if (!caixa || caixa.status !== 'ABERTO') throw new Error('Caixa fechado ou não encontrado.');

            await tx.movimentacao_caixa.create({
                data: {
                    id_caixa: caixa.id_caixa,
                    tipo: 'ENTRADA',
                    valor: valorTotalMovimento,
                    motivo: `Receb. Conta #${conta.id}`,
                    data_hora: new Date()
                }
            });

            await tx.caixa_pdv.update({
                where: { id_caixa: caixa.id_caixa },
                data: { saldo_sistema: { increment: valorTotalMovimento } }
            });
        }

        return { conta: contaAtualizada, baixa };
    });
};

export const inicioDeHojeUTC = () => {
    const d = new Date();
    const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return new Date(`${ymd}T00:00:00.000Z`);
};

// -----------------------------------------------------------------------------
// Conta a receber da venda, seguindo a regra da finalizadora (baixa automática)
// -----------------------------------------------------------------------------
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
const SINONIMOS_SEFAZ = {
    DINHEIRO: '01', OFFLINE_CASH: '01', PIX: '17', OFFLINE_PIX: '17',
    CARTAO_CREDITO: '03', CREDITO: '03', CREDIT_CARD: '03', CREDITCARD: '03', OFFLINE_CREDIT: '03',
    CARTAO_DEBITO: '04', DEBITO: '04', DEBIT_CARD: '04', DEBITCARD: '04', OFFLINE_DEBIT: '04',
    BOLETO: '15'
};
const dinheiro2 = (v) => Math.round(Number(v) * 100) / 100;

// Acha a finalizadora pelo que a venda gravou: id, nome, tipo do site ou nome comum
export const acharFinalizadora = async (id_tenant, metodo) => {
    if (!metodo) return null;
    const fins = await prisma.fiscal_formas_pagamento.findMany({ where: { tenant_id: String(id_tenant) } });
    if (!fins.length) return null;
    const m = semAcento(metodo);
    let f = fins.find(x => x.id === metodo) || fins.find(x => semAcento(x.descricao) === m);
    if (f) return f;
    const chave = m.replace(/[\s/-]+/g, '_');
    const regra = await prisma.gateway_rules.findFirst({ where: { id_tenant: Number(id_tenant), method: chave, fiscal_payment_id: { not: null } } });
    if (regra) {
        f = fins.find(x => x.id === regra.fiscal_payment_id);
        if (f) return f;
    }
    const cod = SINONIMOS_SEFAZ[chave];
    return cod ? (fins.find(x => x.codigo_sefaz === cod) || null) : null;
};

// Soma dias corridos ou úteis (segunda a sexta)
export const somarDias = (data, dias, uteis = false) => {
    const d = new Date(data);
    const n = Math.max(Number(dias) || 0, 0);
    if (!uteis) { d.setDate(d.getDate() + n); return d; }
    let faltam = n;
    while (faltam > 0) {
        d.setDate(d.getDate() + 1);
        if (d.getDay() !== 0 && d.getDay() !== 6) faltam--;
    }
    return d;
};
const soData = (d) => new Date(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T00:00:00.000Z`);

const categoriaPorNome = async (id_tenant, nome, tipo) => {
    let cat = await prisma.financeiro_categorias.findFirst({ where: { id_tenant, nome, tipo } });
    if (!cat) cat = await prisma.financeiro_categorias.create({ data: { id_tenant, nome, tipo, ativo: true } });
    return cat.id;
};

// Taxa da maquininha/integração lançada como despesa já paga
const lancarTaxaComoDespesa = async ({ id_tenant, taxa, fin, idPedido }) => {
    if (!(taxa > 0)) return;
    const id_categoria = await categoriaPorNome(id_tenant, 'Taxas de cartão e bancárias', 'DESPESA');
    const hoje = new Date();
    const conta = await prisma.financeiro_contas_pagar.create({
        data: {
            id_tenant, descricao: `Taxa ${fin.descricao}${idPedido ? ` — venda #${idPedido}` : ''}`,
            valor_total: taxa, valor_pago: taxa, saldo_restante: 0,
            data_competencia: soData(hoje), data_vencimento: soData(hoje), data_liquidacao: hoje,
            status: 'PAGO', id_categoria, parcela_numero: 1, parcela_total: 1, atualizado_em: hoje
        }
    });
    await prisma.financeiro_baixas.create({
        data: {
            id_tenant, tipo: 'DESPESA', valor: taxa, valor_total_movimento: taxa,
            forma_pagamento: 'OUTRO', data_baixa: hoje, id_conta_pagar: conta.id,
            observacao: `Baixa automática da taxa (finalizadora ${fin.descricao})`
        }
    });
};

const criarRecebivelSimples = async ({ id_tenant, idPedido, descricao, valor, isPago, id_categoria, id_usuario, id_finalizadora }) =>
    prisma.financeiro_contas_receber.create({
        data: {
            descricao, valor_total: valor,
            saldo_restante: isPago ? 0 : valor, valor_recebido: isPago ? valor : 0,
            data_competencia: new Date(), data_vencimento: new Date(), data_liquidacao: isPago ? new Date() : null,
            status: isPago ? 'PAGO' : 'PENDENTE', parcela_numero: 1, parcela_total: 1,
            id_usuario: id_usuario || null, id_categoria, id_tenant, id_pedido: idPedido,
            id_finalizadora: id_finalizadora || null
        }
    });

// Aplica a regra de uma finalizadora a uma parte do pagamento
const aplicarRegraFinalizadora = async ({ fin, valor, pedido, idPedido, id_tenant, isPago, categoriaPadrao, rotulo }) => {
    const id_categoria = fin.fin_id_categoria || categoriaPadrao;
    const taxa = dinheiro2(valor * Number(fin.fin_taxa_percent || 0) / 100 + Number(fin.fin_taxa_fixa || 0));
    const liquido = fin.fin_taxa_tratamento === 'LIQUIDO';
    const base = { id_tenant, id_pedido: idPedido, id_usuario: pedido.id_usuario || null, id_categoria, id_finalizadora: fin.id, origem_regra: fin.fin_modo };
    const desc = `Venda #${idPedido ?? '?'} (${rotulo}) · ${fin.descricao}`;

    // Venda ainda não paga (ex.: PIX do site aguardando): fica em aberto como sempre
    if (fin.fin_modo !== 'EM_ABERTO' && !isPago) {
        return [await criarRecebivelSimples({ id_tenant, idPedido, descricao: desc, valor, isPago: false, id_categoria, id_usuario: pedido.id_usuario, id_finalizadora: fin.id })];
    }

    if (fin.fin_modo === 'NA_HORA') {
        const conta = await prisma.financeiro_contas_receber.create({
            data: {
                ...base, descricao: desc, valor_total: valor, valor_recebido: valor, saldo_restante: 0,
                data_competencia: new Date(), data_vencimento: soData(new Date()), data_liquidacao: new Date(),
                status: 'PAGO', parcela_numero: 1, parcela_total: 1
            }
        });
        const desconto = liquido ? taxa : 0;
        await prisma.financeiro_baixas.create({
            data: {
                id_tenant, tipo: 'RECEITA', valor, desconto, valor_total_movimento: dinheiro2(valor - desconto),
                forma_pagamento: FORMA_POR_SEFAZ[fin.codigo_sefaz] || 'OUTRO', data_baixa: new Date(),
                id_conta_receber: conta.id, observacao: `Baixa automática (finalizadora ${fin.descricao})`
            }
        });
        if (!liquido) await lancarTaxaComoDespesa({ id_tenant, taxa, fin, idPedido });
        return [conta];
    }

    // A_PRAZO (cartão: cai em X dias) ou EM_ABERTO (fiado, boleto): parcelas em aberto
    const parcelas = Math.min(Math.max(Number(fin.fin_parcelas) || 1, 1), 60);
    const totalParcelar = liquido ? dinheiro2(valor - taxa) : valor;
    const vParcela = dinheiro2(totalParcelar / parcelas);
    const diasPrimeira = fin.fin_dias ?? (fin.fin_modo === 'A_PRAZO' ? 30 : 30);
    const criadas = [];
    // Crediário com dia fixo de vencimento do cliente (ex.: todo dia 10)
    let diaFixo = null;
    if (fin.fin_crediario && pedido.id_usuario) {
        const cad = await prisma.crediario_clientes.findUnique({ where: { id_tenant_id_usuario: { id_tenant, id_usuario: Number(pedido.id_usuario) } } });
        if (cad?.dia_vencimento >= 1 && cad.dia_vencimento <= 28) diaFixo = cad.dia_vencimento;
    }
    const hojeD = new Date();
    let venc = somarDias(hojeD, diasPrimeira, fin.fin_dias_uteis);
    for (let i = 0; i < parcelas; i++) {
        if (i > 0) venc = somarDias(venc, fin.fin_intervalo_dias || 30, fin.fin_dias_uteis);
        if (diaFixo) venc = new Date(hojeD.getFullYear(), hojeD.getMonth() + (hojeD.getDate() >= diaFixo ? 1 : 0) + i, diaFixo);
        const v = i === parcelas - 1 ? dinheiro2(totalParcelar - vParcela * (parcelas - 1)) : vParcela;
        criadas.push(await prisma.financeiro_contas_receber.create({
            data: {
                ...base, descricao: parcelas > 1 ? `${desc} (${i + 1}/${parcelas})` : desc,
                valor_total: v, valor_recebido: 0, saldo_restante: v,
                data_competencia: new Date(), data_vencimento: soData(venc), status: 'PENDENTE',
                parcela_numero: i + 1, parcela_total: parcelas
            }
        }));
    }
    if (!liquido && fin.fin_modo === 'A_PRAZO') await lancarTaxaComoDespesa({ id_tenant, taxa, fin, idPedido });
    return criadas;
};

// pagamentos (opcional): [{ descricao|metodo, valor }] quando a venda teve mais de uma forma
export const gerarRecebivelDePedido = async (pedido, id_tenant, pagamentos = null) => {
    try {
        id_tenant = Number(id_tenant);
        const idPedido = Number(pedido.id_pedido || pedido.id) || null;

        // Uma venda gera conta a receber uma vez só
        if (idPedido) {
            const ja = await prisma.financeiro_contas_receber.findFirst({ where: { id_tenant, id_pedido: idPedido } });
            if (ja) return ja;
        }

        const isPDV = pedido.canal_venda === 'PDV' || pedido.canal_venda === 'COMANDA';
        const rotulo = isPDV ? 'Vendas PDV' : 'Vendas E-commerce';
        const categoriaPadrao = await categoriaPorNome(id_tenant, rotulo, 'RECEITA');
        const isPago = pedido.status_pagamento === 'PAGO';
        const total = dinheiro2(pedido.preco_total);

        // Partes do pagamento (sem o troco)
        // O PDV de computador manda o id da finalizadora em cada pagamento (forma_pagamento_id)
        const usarLista = Array.isArray(pagamentos) && (pagamentos.length > 1 || (pagamentos.length === 1 && (pagamentos[0]?.forma_pagamento_id || pagamentos[0]?.forma_id)));
        let partes = usarLista
            ? pagamentos.map(p => ({ metodo: p.forma_pagamento_id || p.forma_id || p.descricao || p.metodo || p.forma, nome: p.descricao || p.metodo || p.forma || "", dinheiro: String(p.codigo_sefaz || "") === "01", valor: dinheiro2(p.valor) })).filter(p => p.valor > 0)
            : [{ metodo: pedido.metodo_pagamento, nome: pedido.metodo_pagamento, valor: total }];
        const ehDinheiro = (p) => p.dinheiro || semAcento(p.nome || p.metodo).includes("DINHEIRO");
        let excesso = dinheiro2(partes.reduce((a, p) => a + p.valor, 0) - total);
        if (excesso > 0) {
            const ordem = [...partes].sort((a, b) => (ehDinheiro(a) ? -1 : 1) - (ehDinheiro(b) ? -1 : 1));
            for (const p of ordem) { const tira = Math.min(p.valor, excesso); p.valor = dinheiro2(p.valor - tira); excesso = dinheiro2(excesso - tira); if (excesso <= 0) break; }
            partes = partes.filter(p => p.valor > 0);
        }

        const criadas = [];
        for (const parte of partes) {
            const fin = await acharFinalizadora(id_tenant, parte.metodo);
            if (fin?.fin_modo) {
                criadas.push(...await aplicarRegraFinalizadora({ fin, valor: parte.valor, pedido, idPedido, id_tenant, isPago, categoriaPadrao, rotulo }));
            } else {
                criadas.push(await criarRecebivelSimples({
                    id_tenant, idPedido, valor: parte.valor, isPago, id_categoria: categoriaPadrao, id_usuario: pedido.id_usuario, id_finalizadora: fin?.id,
                    descricao: partes.length > 1 ? `Venda #${idPedido} (${rotulo}) · ${parte.nome || parte.metodo}` : `Venda #${idPedido} (${rotulo})`
                }));
            }
        }
        return criadas[0];
    } catch (error) {
        console.error("❌ Erro em gerarRecebivelDePedido:", error);
        throw error;
    }
};

// Venda cancelada (ex.: no PDV de computador): estorna o que já foi recebido e cancela as contas da venda,
// inclusive a taxa do cartão lançada como despesa. O histórico fica com o estorno.
export const cancelarFinanceiroDoPedido = async (id_tenant, idPedido, motivo = "Venda cancelada") => {
    id_tenant = Number(id_tenant); idPedido = Number(idPedido);
    if (!idPedido) return 0;
    const quando = new Date().toLocaleString("pt-BR", { timeZone: "America/Manaus" });
    return prisma.$transaction(async (tx) => {
        const receber = await tx.financeiro_contas_receber.findMany({ where: { id_tenant, id_pedido: idPedido, status: { not: "CANCELADO" } }, select: { id: true } });
        const pagar = await tx.financeiro_contas_pagar.findMany({ where: { id_tenant, status: { not: "CANCELADO" }, descricao: { startsWith: "Taxa " }, AND: [{ descricao: { endsWith: `venda #${idPedido}` } }] }, select: { id: true } });
        const estornar = async (filtro) => {
            const baixas = await tx.financeiro_baixas.findMany({ where: { id_tenant, ...filtro, valor: { gt: 0 } } });
            for (const b of baixas) {
                if (String(b.observacao || "").startsWith("[ESTORNADA")) continue;
                await tx.financeiro_baixas.update({ where: { id: b.id }, data: { observacao: `[ESTORNADA em ${quando}] ${b.observacao || ""}`.trim() } });
                await tx.financeiro_baixas.create({ data: {
                    id_tenant, tipo: b.tipo, valor: -Number(b.valor), juros: -Number(b.juros), multa: -Number(b.multa), desconto: -Number(b.desconto),
                    valor_total_movimento: -Number(b.valor_total_movimento), forma_pagamento: b.forma_pagamento, data_baixa: new Date(),
                    id_conta_pagar: b.id_conta_pagar, id_conta_receber: b.id_conta_receber, observacao: `Estorno: ${motivo}`.slice(0, 250)
                } });
            }
        };
        for (const c of receber) {
            await estornar({ id_conta_receber: c.id });
            await tx.financeiro_contas_receber.update({ where: { id: c.id }, data: { status: "CANCELADO", saldo_restante: 0, atualizado_em: new Date() } });
        }
        for (const c of pagar) {
            await estornar({ id_conta_pagar: c.id });
            await tx.financeiro_contas_pagar.update({ where: { id: c.id }, data: { status: "CANCELADO", saldo_restante: 0, atualizado_em: new Date() } });
        }
        return receber.length + pagar.length;
    });
};

// Cartão que cai na conta: baixa sozinho no vencimento quando a finalizadora pede
export const baixarRecebiveisAutomaticos = async (id_tenant) => {
    try {
        id_tenant = Number(id_tenant);
        const hoje = inicioDeHojeUTC();
        const fins = await prisma.fiscal_formas_pagamento.findMany({ where: { tenant_id: String(id_tenant), fin_baixa_auto: true }, select: { id: true, descricao: true } });
        if (!fins.length) return 0;
        const contas = await prisma.financeiro_contas_receber.findMany({
            where: { id_tenant, origem_regra: 'A_PRAZO', id_finalizadora: { in: fins.map(f => f.id) }, status: { in: ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'] }, data_vencimento: { lte: hoje } },
            take: 200
        });
        for (const c of contas) {
            const fin = fins.find(f => f.id === c.id_finalizadora);
            await baixarContaReceber(c.id, {
                valor: Number(c.saldo_restante), id_finalizadora: c.id_finalizadora,
                data_baixa: c.data_vencimento, observacao: `Baixa automática no vencimento (${fin?.descricao || 'finalizadora'})`
            }, null, id_tenant);
        }
        return contas.length;
    } catch (e) {
        console.warn('[Financeiro] baixa automática no vencimento:', e.message);
        return 0;
    }
};

export const getDashboardFinanceiro = async (startDate, endDate, id_tenant) => {
    id_tenant = Number(id_tenant);
    const inicio = new Date(startDate);
    const fim = new Date(endDate);
    const hoje = inicioDeHojeUTC();
    const EM_ABERTO = ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'];

    const totalReceitas = await prisma.financeiro_baixas.aggregate({
        _sum: { valor_total_movimento: true },
        where: { tipo: 'RECEITA', data_baixa: { gte: inicio, lte: fim }, id_tenant: id_tenant }
    });

    const totalDespesas = await prisma.financeiro_baixas.aggregate({
        _sum: { valor_total_movimento: true },
        where: { tipo: 'DESPESA', data_baixa: { gte: inicio, lte: fim }, id_tenant: id_tenant }
    });

    const contasPagarAtrasadas = await prisma.financeiro_contas_pagar.aggregate({
        _sum: { saldo_restante: true },
        _count: { id: true },
        where: { id_tenant: id_tenant, status: { in: EM_ABERTO }, data_vencimento: { lt: hoje } }
    });

    const contasReceberAtrasadas = await prisma.financeiro_contas_receber.aggregate({
        _sum: { saldo_restante: true },
        where: { id_tenant: id_tenant, status: { in: EM_ABERTO }, data_vencimento: { lt: hoje } }
    });

    // Vendas que já nasceram pagas (PDV, site) não têm baixa: entram pelo valor da conta
    const recebidasSemBaixa = await prisma.financeiro_contas_receber.aggregate({
        _sum: { valor_total: true },
        where: { id_tenant: id_tenant, status: 'PAGO', data_liquidacao: { gte: inicio, lte: fim }, financeiro_baixas: { none: {} } }
    });

    const aReceberFuturo = await prisma.financeiro_contas_receber.aggregate({
        _sum: { saldo_restante: true },
        where: { id_tenant: id_tenant, status: { in: EM_ABERTO }, data_vencimento: { gte: hoje } }
    });

    const fluxoEntradas = await prisma.financeiro_baixas.groupBy({
        by: ['data_baixa'],
        where: { tipo: 'RECEITA', data_baixa: { gte: inicio, lte: fim }, id_tenant: id_tenant },
        _sum: { valor_total_movimento: true }
    });

    const fluxoSaidas = await prisma.financeiro_baixas.groupBy({
        by: ['data_baixa'],
        where: { tipo: 'DESPESA', data_baixa: { gte: inicio, lte: fim }, id_tenant: id_tenant },
        _sum: { valor_total_movimento: true }
    });

    const entradas = Number(totalReceitas._sum.valor_total_movimento || 0) + Number(recebidasSemBaixa._sum.valor_total || 0);
    const saidas = Number(totalDespesas._sum.valor_total_movimento || 0);
    return {
        resumo: {
            total_entradas: entradas,
            total_saidas: saidas,
            saldo_periodo: entradas - saidas,
            divida_atrasada: Number(contasPagarAtrasadas._sum.saldo_restante || 0),
            contas_pagar_atrasadas: contasPagarAtrasadas._count?.id || 0,
            a_receber_atrasado: Number(contasReceberAtrasadas._sum.saldo_restante || 0),
            a_receber_futuro: Number(aReceberFuturo._sum.saldo_restante || 0)
        },
        grafico: { entradas: fluxoEntradas, saidas: fluxoSaidas }
    };
};

export default {
    cancelarFinanceiroDoPedido,
    registrarEntradaFinanceira, criarContaPagar, baixarContaPagar,
    gerarRecebivelDePedido, baixarContaReceber, getDashboardFinanceiro,
    prepararBaixa, inicioDeHojeUTC, acharFinalizadora, baixarRecebiveisAutomaticos
};