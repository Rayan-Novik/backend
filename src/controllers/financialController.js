import financeiroService from '../services/financialService.js';
import sharedPrisma from '../config/prisma.js';

// Nome de quem abriu o turno: o que o caixa informou (|OPERADOR:...) ou o colaborador ligado.
const nomeOperadorCaixa = (cx) => {
    const m = String(cx?.observacoes || '').match(/\|OPERADOR:([^|]+)/);
    return (m && m[1].trim()) || cx?.funcionarios?.nome_completo || null;
};

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

export const getDashboardFinanceiro = async (req, res) => {
    try {
        const { startDate, endDate } = req.query;
        await financeiroService.baixarRecebiveisAutomaticos(req.tenantId);
        const dados = await financeiroService.getDashboardFinanceiro(startDate, endDate, req.tenantId);
        res.json(dados);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

export const getRelatorioTransacoes = async (req, res) => {
    try {
        const { startDate, endDate, gateway } = req.query;
        const id_tenant = Number(req.tenantId);

        let whereClause = { id_tenant: id_tenant };

        // 1. Aplica o filtro de Datas
        if (startDate && endDate) {
            whereClause.data_criacao = {
                gte: new Date(startDate),
                lte: new Date(endDate) // O React já manda com T23:59:59
            };
        }

        // 2. Aplica o filtro de Gateway/Origem
        if (gateway && gateway !== 'ALL') {
            whereClause.gateway_provider = gateway;
        }

        // 3. Busca no banco incluindo os itens do pedido e dados de caixa
        const transacoes = await prisma.transacoes_financeiras.findMany({
            where: whereClause,
            orderBy: { data_criacao: 'desc' },
            include: {
                usuarios: { select: { nome_completo: true } },
                pedidos: { 
                    include: { 
                        pedido_items: {
                            select: { nome: true, quantidade: true, preco: true }
                        },
                        caixa_pdv: {
                            include: { funcionarios: { select: { nome_completo: true } } }
                        }
                    } 
                }
            }
        });

        // 4. Busca pedidos pagos (como vendas PDV/balcão) que ainda não tenham transação financeira gravada
        const idsPedidosComTransacao = new Set(transacoes.map(t => t.id_pedido).filter(Boolean));
        let wherePedidos = {
            id_tenant: id_tenant,
            status_pagamento: 'PAGO'
        };
        if (startDate && endDate) {
            wherePedidos.data_pedido = {
                gte: new Date(startDate),
                lte: new Date(endDate)
            };
        }
        if (gateway && gateway !== 'ALL') {
            if (gateway === 'PDV') {
                wherePedidos.canal_venda = 'PDV';
            } else {
                wherePedidos.gateway_provider = gateway;
            }
        }

        const pedidosSemTransacao = await prisma.pedidos.findMany({
            where: {
                ...wherePedidos,
                id_pedido: { notIn: Array.from(idsPedidosComTransacao) }
            },
            include: {
                usuarios: { select: { nome_completo: true } },
                pedido_items: { select: { nome: true, quantidade: true, preco: true } },
                caixa_pdv: { include: { funcionarios: { select: { nome_completo: true } } } }
            },
            orderBy: { data_pedido: 'desc' }
        });

        const transacoesSinteticas = pedidosSemTransacao.map(p => ({
            id_transacao: `PED-${p.id_pedido}`,
            id_pedido: p.id_pedido,
            id_usuario: p.id_usuario,
            id_tenant: p.id_tenant,
            gateway_provider: p.canal_venda === 'PDV' ? 'PDV' : (p.gateway_provider || 'PDV'),
            gateway_id: p.id_pagamento_gateway || `PDV-${p.id_pedido}`,
            tipo: 'ENTRADA',
            valor_bruto: Number(p.preco_total),
            valor_taxa: 0,
            valor_liquido: Number(p.preco_total),
            data_criacao: p.data_pedido,
            usuarios: p.usuarios,
            pedidos: p
        }));

        // 5. Unifica transações mantendo unicidade por ID de transação (e não por pedido, para não apagar pagamentos múltiplos)
        const mapaTransacoes = new Map();
        for (const tx of transacoes) {
            mapaTransacoes.set(`TX-${tx.id_transacao}`, tx);
        }
        for (const st of transacoesSinteticas) {
            if (!idsPedidosComTransacao.has(st.id_pedido)) {
                mapaTransacoes.set(st.id_transacao, st);
            }
        }

        const transacoesCompletas = Array.from(mapaTransacoes.values()).sort(
            (a, b) => new Date(b.data_criacao) - new Date(a.data_criacao)
        );

        // 6. Recalcula os totais com base na lista consolidada
        const summary = {
            bruto: transacoesCompletas.reduce((acc, tx) => acc + Number(tx.valor_bruto || 0), 0),
            taxas: transacoesCompletas.reduce((acc, tx) => acc + Number(tx.valor_taxa || 0), 0),
            liquido: transacoesCompletas.reduce((acc, tx) => acc + Number(tx.valor_liquido || 0), 0),
            total_transacoes: transacoesCompletas.length
        };

        res.json({ summary, history: transacoesCompletas });
    } catch (error) {
        console.error("Erro no getRelatorioTransacoes:", error);
        res.status(500).json({ message: error.message });
    }
};

// Situação para a tela: conta em aberto com vencimento antes de hoje é "VENCIDO"
const EM_ABERTO = ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'];
const situacao = (c, hoje) => {
    const vencida = EM_ABERTO.includes(c.status) && new Date(c.data_vencimento) < hoje;
    return { vencida, status_exibicao: vencida ? 'VENCIDO' : (c.status === 'VENCIDO' ? 'PENDENTE' : c.status) };
};

export const listarContasPagar = async (req, res) => {
    try {
        const { startDate, endDate, status } = req.query;
        
        // Garante que o tenantId é número (Evita falha silenciosa do Prisma)
        let where = { id_tenant: Number(req.tenantId) };
        
        const hoje = financeiroService.inicioDeHojeUTC();
        if (status === 'VENCIDO') {
            // Vencidas: em aberto e com vencimento antes de hoje (qualquer período)
            where.status = { in: ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'] };
            where.data_vencimento = { lt: hoje };
        } else if (status === 'ABERTO') {
            where.status = { in: ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'] };
        } else if (status && status !== 'TODOS') {
            where.status = status;
            
            // Se filtrou por status específico (ex: PAGO), só olha as datas do filtro
            if (startDate && endDate) {
                where.data_vencimento = {
                    gte: new Date(`${startDate.split('T')[0]}T00:00:00.000Z`),
                    lte: new Date(`${endDate.split('T')[0]}T23:59:59.999Z`)
                };
            }
        } else {
            // LÓGICA DE ERP: Traz contas do mês + Dívidas antigas em aberto
            if (startDate && endDate) {
                const start = new Date(`${startDate.split('T')[0]}T00:00:00.000Z`);
                const end = new Date(`${endDate.split('T')[0]}T23:59:59.999Z`);
                
                where.OR = [
                    { 
                        // Dívidas em aberto (não importa o mês)
                        status: { in: ['PENDENTE', 'VENCIDO', 'PARCIALMENTE_PAGO'] } 
                    },
                    {
                        // Contas pagas ou canceladas (APENAS se for do mês filtrado)
                        status: { in: ['PAGO', 'CANCELADO'] },
                        data_vencimento: { gte: start, lte: end } 
                    }
                ];
            }
        }


        const contas = await prisma.financeiro_contas_pagar.findMany({
            where,
            include: {
                // 🟢 CORRIGIDO AQUI: "fornecedores" no plural conforme seu banco de dados
                fornecedores: { select: { nome_loja: true } },
                financeiro_categorias: true 
            },
            orderBy: { data_vencimento: 'asc' }
        });


        const contasFormatadas = contas.map(c => ({
            ...c,
            // 🟢 CORRIGIDO AQUI: Adaptando o nome de volta para o frontend
            fornecedor: c.fornecedores ? { nome_loja: c.fornecedores.nome_loja } : null,
            categoria: c.financeiro_categorias,
            ...situacao(c, hoje)
        }));

        res.json(contasFormatadas);
    } catch (error) {
        console.error("❌ ERRO FATAL (LISTAR PAGAR):", error);
        res.status(500).json({ message: error.message });
    }
};

export const criarContaPagar = async (req, res) => {
    try {
        const userId = req.user.id_usuario;
        
        const contas = await financeiroService.criarContaPagar(req.body, req.body.parcelas || 1, 30, userId, req.tenantId);
        res.status(201).json({ message: "Contas geradas com sucesso", contas });
    } catch (error) {
        console.error("❌ Erro criar conta pagar:", error);
        res.status(400).json({ message: error.message });
    }
};

export const baixarContaPagar = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id_usuario;
        
        const resultado = await financeiroService.baixarContaPagar(id, req.body, userId, req.tenantId);
        res.json({ message: "Baixa realizada com sucesso", ...resultado });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

export const getContaPagarById = async (req, res) => {
    try {
        const { id } = req.params;
        const conta = await prisma.financeiro_contas_pagar.findFirst({
            where: { 
                id: Number(id),
                id_tenant: Number(req.tenantId)
            },
            include: {
                financeiro_baixas: true, 
                // 🟢 CORRIGIDO AQUI: "fornecedores" no plural
                fornecedores: { select: { nome_loja: true } },
                financeiro_categorias: true 
            }
        });

        if (!conta) return res.status(404).json({ message: "Conta não encontrada." });

        const response = {
            ...conta,
            // 🟢 CORRIGIDO AQUI: Adaptando o nome
            fornecedor: conta.fornecedores ? { nome_loja: conta.fornecedores.nome_loja } : null,
            baixas: conta.financeiro_baixas || [],
            categoria: conta.financeiro_categorias || null
        };

        res.json(response);
    } catch (error) {
        console.error("Erro ao buscar conta pagar:", error);
        res.status(500).json({ message: error.message });
    }
};

const vincularRecebiveisAntigos = async (id_tenant) => {
    try {
        const soltas = await prisma.financeiro_contas_receber.findMany({
            where: { id_tenant, id_pedido: null, descricao: { startsWith: 'Venda' } },
            select: { id: true, descricao: true }, take: 500
        });
        for (const c of soltas) {
            const m = /^Venda(?: PDV)? #(\d+)/.exec(c.descricao || '');
            if (!m) continue;
            const pedido = await prisma.pedidos.findFirst({ where: { id_pedido: Number(m[1]), id_tenant }, select: { id_pedido: true } });
            if (pedido) await prisma.financeiro_contas_receber.update({ where: { id: c.id }, data: { id_pedido: pedido.id_pedido } });
        }
    } catch (e) { console.warn('[Financeiro] vincular contas antigas:', e.message); }
};

export const listarContasReceber = async (req, res) => {
    try {
        const { startDate, endDate, status } = req.query;
        const id_tenant = Number(req.tenantId);
        
        let where = { id_tenant: id_tenant };
        
        const hoje = financeiroService.inicioDeHojeUTC();
        if (status === 'VENCIDO') {
            // Vencidas: em aberto e com vencimento antes de hoje (qualquer período)
            where.status = { in: ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'] };
            where.data_vencimento = { lt: hoje };
        } else if (status === 'ABERTO') {
            where.status = { in: ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'] };
        } else if (status && status !== 'TODOS') {
            where.status = status;
            
            if (startDate && endDate) {
                where.data_vencimento = {
                    gte: new Date(`${startDate.split('T')[0]}T00:00:00.000Z`),
                    lte: new Date(`${endDate.split('T')[0]}T23:59:59.999Z`)
                };
            }
        } else {
            // LÓGICA DE ERP PARA RECEBIMENTOS
            if (startDate && endDate) {
                const start = new Date(`${startDate.split('T')[0]}T00:00:00.000Z`);
                const end = new Date(`${endDate.split('T')[0]}T23:59:59.999Z`);

                where.OR = [
                    { 
                        // Recebimentos atrasados/pendentes (não importa a data)
                        status: { in: ['PENDENTE', 'VENCIDO', 'PARCIALMENTE_PAGO'] } 
                    },
                    {
                        // Recebimentos baixados (APENAS se for do mês filtrado)
                        status: { in: ['PAGO', 'CANCELADO'] },
                        data_vencimento: { gte: start, lte: end }
                    }
                ];
            }
        }

        // Contas antigas sem o número do pedido: liga pela descrição (evita lançar a venda de novo)
        await vincularRecebiveisAntigos(id_tenant);
        // Cartões que já caíram: baixa automática no vencimento
        await financeiroService.baixarRecebiveisAutomaticos(id_tenant);

        // Sincroniza vendas do Caixa/PDV que ainda não tenham conta a receber criada
        try {
            const pedidosSemConta = await prisma.pedidos.findMany({
                where: {
                    id_tenant: id_tenant,
                    OR: [
                        { id_caixa_pdv: { not: null } },
                        { canal_venda: 'PDV' }
                    ],
                    financeiro_contas_receber: { none: {} }
                },
                take: 100
            });
            for (const p of pedidosSemConta) {
                await financeiroService.gerarRecebivelDePedido(p, id_tenant);
            }
        } catch (syncErr) {
            console.warn("⚠️ Aviso sincronização de pedidos no receber:", syncErr.message);
        }


        const contas = await prisma.financeiro_contas_receber.findMany({
            where,
            include: {
                usuarios: { select: { id_usuario: true, nome_completo: true, email: true } },
                financeiro_categorias: true,
                financeiro_baixas: {
                    include: {
                        caixa_pdv: {
                            include: { funcionarios: { select: { nome_completo: true } } }
                        }
                    }
                },
                pedidos: {
                    include: {
                        caixa_pdv: {
                            include: { funcionarios: { select: { nome_completo: true } } }
                        }
                    }
                }
            },
            orderBy: { data_vencimento: 'asc' }
        });


        const contasFormatadas = contas.map(c => {
            const isOrigemCaixa = Boolean(
                c.pedidos?.id_caixa_pdv || 
                c.pedidos?.canal_venda === 'PDV' || 
                c.descricao?.includes('PDV') ||
                c.financeiro_baixas?.some(b => b.id_caixa_pdv)
            );
            const idCaixa = c.pedidos?.id_caixa_pdv || c.financeiro_baixas?.find(b => b.id_caixa_pdv)?.id_caixa_pdv || null;
            const operadorCaixa = c.pedidos?.caixa_pdv?.funcionarios?.nome_completo || 
                                  c.financeiro_baixas?.find(b => b.caixa_pdv?.funcionarios)?.caixa_pdv?.funcionarios?.nome_completo || null;
            const statusPagamentoPedido = c.pedidos?.status_pagamento;
            const foiPago = c.status === 'PAGO' || statusPagamentoPedido === 'PAGO';

            return {
                ...c,
                ...situacao(c, hoje),
                categoria: c.financeiro_categorias,
                origem_caixa: isOrigemCaixa,
                id_caixa_pdv: idCaixa,
                operador_caixa: operadorCaixa,
                metodo_pagamento: c.pedidos?.metodo_pagamento || c.financeiro_baixas?.[0]?.forma_pagamento || 'N/A',
                status_caixa: foiPago ? 'PAGO' : 'PENDENTE',
                foi_pago_no_caixa: isOrigemCaixa && foiPago,
                pendente_no_caixa: isOrigemCaixa && !foiPago
            };
        });

        res.json(contasFormatadas);
    } catch (error) {
        console.error("❌ ERRO FATAL (LISTAR RECEBER):", error);
        res.status(500).json({ message: error.message });
    }
};

export const baixarContaReceber = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id_usuario;
        
        const resultado = await financeiroService.baixarContaReceber(id, req.body, userId, req.tenantId);
        res.json({ message: "Recebimento registrado com sucesso", ...resultado });
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

export const getContaReceberById = async (req, res) => {
    try {
        const { id } = req.params;
        const conta = await prisma.financeiro_contas_receber.findFirst({
            where: { 
                id: Number(id),
                id_tenant: Number(req.tenantId)
            },
            include: {
                financeiro_baixas: true, 
                usuarios: { select: { nome_completo: true } },
                financeiro_categorias: true 
            }
        });

        if (!conta) return res.status(404).json({ message: "Conta não encontrada." });

        const response = {
            ...conta,
            baixas: conta.financeiro_baixas || [],
            categoria: conta.financeiro_categorias || null
        };

        res.json(response);
    } catch (error) {
        console.error("Erro ao buscar conta receber:", error);
        res.status(500).json({ message: error.message });
    }
};

export const listarCategorias = async (req, res) => {
    try {
        const categorias = await prisma.financeiro_categorias.findMany({
            where: { ativo: true, id_tenant: Number(req.tenantId) },
            orderBy: [{ tipo: 'asc' }, { nome: 'asc' }]
        });
        res.json(categorias);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

export const criarCategoria = async (req, res) => {
    try {
        const nome = String(req.body?.nome || '').trim();
        const tipo = req.body?.tipo === 'RECEITA' ? 'RECEITA' : 'DESPESA';
        if (!nome) return res.status(400).json({ message: 'Informe o nome da categoria.' });
        const existe = await prisma.financeiro_categorias.findFirst({ where: { id_tenant: Number(req.tenantId), nome, tipo } });
        if (existe) return res.status(201).json(existe);
        const nova = await prisma.financeiro_categorias.create({
            data: { nome, tipo, descricao: req.body?.descricao || null, ativo: true, id_tenant: Number(req.tenantId) }
        });
        res.status(201).json(nova);
    } catch (error) {
        res.status(400).json({ message: error.message });
    }
};

export const getDRE = async (req, res) => {
    try {
        const { startDate, endDate } = req.query;
        const id_tenant = Number(req.tenantId);
        await financeiroService.baixarRecebiveisAutomaticos(id_tenant);

        // Define o início e fim do dia para a busca
        const start = new Date(`${startDate.split('T')[0]}T00:00:00.000Z`);
        const end = new Date(`${endDate.split('T')[0]}T23:59:59.999Z`);

        // 1. Busca todas as Receitas (Entradas) PAGAS agrupadas por categoria
        const receitas = await prisma.financeiro_contas_receber.groupBy({
            by: ['id_categoria'],
            where: { 
                id_tenant, 
                status: 'PAGO', 
                data_liquidacao: { gte: start, lte: end } // 🟢 CORRIGIDO AQUI
            },
            _sum: { valor_recebido: true, valor_total: true }
        });

        // 2. Busca todas as Despesas (Saídas) PAGAS agrupadas por categoria
        const despesas = await prisma.financeiro_contas_pagar.groupBy({
            by: ['id_categoria'],
            where: { 
                id_tenant, 
                status: 'PAGO', 
                data_liquidacao: { gte: start, lte: end } // 🟢 CORRIGIDO AQUI
            },
            _sum: { valor_pago: true, valor_total: true }
        });

        // 3. Busca os Nomes das Categorias para montar a tabela
        const categorias = await prisma.financeiro_categorias.findMany({
            where: { id_tenant }
        });

        let receitaBruta = 0;
        let totalDespesas = 0;

        // 4. Monta o DRE cruzando os valores com os nomes das categorias
        // Contas sem categoria aparecem numa linha própria
        const linhas = [...categorias.map(c => ({ id: c.id, nome: c.nome })), { id: null, nome: 'Sem categoria' }];
        const detalhamento = linhas.map(cat => {
            const rec = receitas.find(r => r.id_categoria === cat.id);
            const desp = despesas.find(d => d.id_categoria === cat.id);

            // Vendas que nasceram pagas podem ter valor_recebido zerado: usa o total
            const valorReceita = rec ? Number(rec._sum.valor_recebido || 0) || Number(rec._sum.valor_total || 0) : 0;
            const valorDespesa = desp ? Number(desp._sum.valor_pago || 0) || Number(desp._sum.valor_total || 0) : 0;
            
            receitaBruta += valorReceita;
            totalDespesas += valorDespesa;

            return {
                id_categoria: cat.id ?? 'sem',
                categoria: cat.nome,
                receitas: valorReceita,
                despesas: valorDespesa,
                saldo: valorReceita - valorDespesa
            };
        }).filter(item => item.receitas > 0 || item.despesas > 0); // Remove categorias sem movimento no mês

        const lucroLiquido = receitaBruta - totalDespesas;
        const margemLucro = receitaBruta > 0 ? ((lucroLiquido / receitaBruta) * 100) : 0;

        res.json({
            resumo: {
                receitaBruta,
                totalDespesas,
                lucroLiquido,
                margemLucro: margemLucro.toFixed(2) + '%'
            },
            detalhamento: detalhamento.sort((a, b) => b.saldo - a.saldo) // Ordena do maior pro menor
        });

    } catch (error) {
        console.error("❌ Erro ao gerar DRE:", error);
        res.status(500).json({ message: "Erro ao compilar o Demonstrativo de Resultados." });
    }
};

// ============================================================
// ⚡ 5. RELATÓRIO FLASH DE CAIXA (Fechamento e Vendas Operacionais)
// ============================================================
export const getRelatorioFlashCaixa = async (req, res) => {
    try {
        const id_tenant = Number(req.tenantId);
        const { startDate, endDate, startHour = '00:00', endHour = '23:59', id_caixa, id_operador } = req.query;

        const sDate = (startDate || new Date().toISOString().split('T')[0]).split('T')[0];
        const eDate = (endDate || sDate).split('T')[0];

        // Monta limites de data e hora
        const startIso = new Date(`${sDate}T${startHour || '00:00'}:00`);
        const endIso = new Date(`${eDate}T${endHour || '23:59'}:59.999`);

        // 1. Busca os Terminais Físicos de Caixa (Caixa 1, Caixa 2, ...)
        const caixasTerminais = await prisma.pdv_caixas.findMany({
            where: { tenant_id: String(id_tenant) },
            orderBy: { numero_caixa: 'asc' }
        });

        // 2. Opções de Caixas para o Select do Filtro
        let opcoesCaixas = [];
        if (caixasTerminais && caixasTerminais.length > 0) {
            opcoesCaixas = caixasTerminais.map(c => ({
                id_caixa: c.numero_caixa,
                numero_caixa: c.numero_caixa,
                id: c.numero_caixa,
                nome: c.nome ? `${c.nome} (Caixa ${c.numero_caixa})` : `Caixa ${c.numero_caixa}`
            }));
        } else {
            opcoesCaixas = [
                { id_caixa: 1, numero_caixa: 1, id: 1, nome: 'Caixa 1 - Principal' }
            ];
        }

        const parsedIdCaixa = parseInt(id_caixa, 10);
        const filtrarCaixa = !isNaN(parsedIdCaixa) && parsedIdCaixa > 0 && String(id_caixa).toUpperCase() !== 'TODOS' && String(id_caixa).toUpperCase() !== 'ALL';

        const parsedIdOperador = parseInt(id_operador, 10);
        const filtrarOperador = !isNaN(parsedIdOperador) && parsedIdOperador > 0 && String(id_operador).toUpperCase() !== 'TODOS' && String(id_operador).toUpperCase() !== 'ALL';

        // Helper para extrair o número do caixa de uma sessão de caixa
        const extrairNumeroCaixa = (cx) => {
            if (cx.observacoes) {
                const match = cx.observacoes.match(/CAIXA_NUMERO:(\d+)/);
                if (match) return parseInt(match[1], 10);
            }
            if (caixasTerminais.length === 1) return caixasTerminais[0].numero_caixa;
            return 1; // Padrão Caixa 1
        };

        // 3. Busca sessões no período
        let whereCaixas = { id_tenant };
        if (filtrarOperador) {
            whereCaixas.id_usuario = parsedIdOperador;
        }

        const todasSessoes = await prisma.caixa_pdv.findMany({
            where: whereCaixas,
            include: {
                funcionarios: { select: { id_funcionario: true, nome_completo: true } }
            },
            orderBy: { data_abertura: 'desc' }
        });

        // Filtra por número de caixa individual se selecionado
        const caixasSessao = todasSessoes.filter(cx => {
            if (!filtrarCaixa) return true;
            return extrairNumeroCaixa(cx) === parsedIdCaixa;
        });

        const sessoesIdsPermitidos = caixasSessao.map(s => s.id_caixa);

        // 4. Filtro de Pedidos (Vendas)
        let wherePedidos = {
            id_tenant,
            data_pedido: {
                gte: startIso,
                lte: endIso
            },
            status_pagamento: 'PAGO'
        };

        if (filtrarCaixa) {
            wherePedidos.id_caixa_pdv = { in: sessoesIdsPermitidos.length > 0 ? sessoesIdsPermitidos : [-1] };
        }

        if (filtrarOperador) {
            wherePedidos.caixa_pdv = {
                is: {
                    id_usuario: parsedIdOperador
                }
            };
        }

        const vendas = await prisma.pedidos.findMany({
            where: wherePedidos,
            include: {
                pedido_items: {
                    select: { nome: true, quantidade: true, preco: true }
                },
                usuarios: { select: { nome_completo: true } },
                caixa_pdv: {
                    include: {
                        funcionarios: { select: { id_funcionario: true, nome_completo: true } }
                    }
                }
            },
            orderBy: { data_pedido: 'asc' }
        });

        // 5. Filtro de Movimentações (Sangrias e Suprimentos)
        let whereCaixaPdvMov = { id_tenant };
        if (filtrarOperador) {
            whereCaixaPdvMov.id_usuario = parsedIdOperador;
        }

        let whereMov = {
            data_hora: {
                gte: startIso,
                lte: endIso
            },
            caixa_pdv: whereCaixaPdvMov
        };

        if (filtrarCaixa) {
            whereMov.id_caixa = { in: sessoesIdsPermitidos.length > 0 ? sessoesIdsPermitidos : [-1] };
        }

        const movimentacoes = await prisma.movimentacao_caixa.findMany({
            where: whereMov,
            include: {
                caixa_pdv: {
                    include: {
                        funcionarios: { select: { id_funcionario: true, nome_completo: true } }
                    }
                }
            },
            orderBy: { data_hora: 'asc' }
        });

        // Totais e Cálculos
        let totalBruto = 0;
        let totalLiquido = 0;
        const vendasPorMetodo = {};
        const vendasPorOperador = {};
        const vendasPorHora = {};

        for (const v of vendas) {
            const vBruto = Number(v.preco_itens || v.preco_total || 0);
            const vLiquido = Number(v.preco_total || 0);
            totalBruto += vBruto;
            totalLiquido += vLiquido;

            // Agrupa por Método de Pagamento
            const metodo = (v.metodo_pagamento || 'DINHEIRO').toUpperCase();
            if (!vendasPorMetodo[metodo]) {
                vendasPorMetodo[metodo] = { metodo, total: 0, count: 0 };
            }
            vendasPorMetodo[metodo].total += vLiquido;
            vendasPorMetodo[metodo].count += 1;

            // Agrupa por Operador
            const opNome = nomeOperadorCaixa(v.caixa_pdv) || 'Balcão / Caixa Geral';
            if (!vendasPorOperador[opNome]) {
                vendasPorOperador[opNome] = { operador: opNome, total: 0, count: 0 };
            }
            vendasPorOperador[opNome].total += vLiquido;
            vendasPorOperador[opNome].count += 1;

            // Agrupa por Faixa de Hora (ex: "14:00")
            const horaStr = new Date(v.data_pedido).getHours().toString().padStart(2, '0') + ':00';
            if (!vendasPorHora[horaStr]) {
                vendasPorHora[horaStr] = { hora: horaStr, total: 0, count: 0 };
            }
            vendasPorHora[horaStr].total += vLiquido;
            vendasPorHora[horaStr].count += 1;
        }

        let totalSuprimentos = 0;
        let totalSangrias = 0;
        for (const m of movimentacoes) {
            const val = Number(m.valor || 0);
            if (m.tipo === 'ENTRADA') totalSuprimentos += val;
            if (m.tipo === 'SAIDA') totalSangrias += val;
        }

        const qtdVendas = vendas.length;
        const ticketMedio = qtdVendas > 0 ? (totalLiquido / qtdVendas) : 0;
        const totalDescontos = Math.max(0, totalBruto - totalLiquido);

        // Lista de vendas detalhada
        const listaVendas = vendas.map(v => {
            const itensTexto = (v.pedido_items || [])
                .map(item => `${Number(item.quantidade)}x ${item.nome}`)
                .join(', ');

            return {
                id_pedido: v.id_pedido,
                data_pedido: v.data_pedido,
                hora: new Date(v.data_pedido).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
                caixa_id: v.id_caixa_pdv,
                // Campos que a tela usa (data, número/nome do caixa e forma de pagamento)
                data: v.data_pedido,
                id_caixa: v.caixa_pdv ? extrairNumeroCaixa(v.caixa_pdv) : null,
                caixa_nome: v.caixa_pdv ? (caixasTerminais.find(t => t.numero_caixa === extrairNumeroCaixa(v.caixa_pdv))?.nome || `Caixa ${extrairNumeroCaixa(v.caixa_pdv)}`) : null,
                metodo: v.metodo_pagamento,
                operador: nomeOperadorCaixa(v.caixa_pdv) || 'Não identificado',
                cliente: v.usuarios?.nome_completo || 'Consumidor Final',
                metodo_pagamento: v.metodo_pagamento,
                valor_bruto: Number(v.preco_itens || v.preco_total),
                desconto: Math.max(0, Number(v.preco_itens || v.preco_total) - Number(v.preco_total)),
                valor_liquido: Number(v.preco_total),
                itens_resumo: itensTexto || 'Venda direta PDV'
            };
        });

        // Lista de Operadores para o Select do filtro
        const operadoresSelect = await prisma.funcionarios.findMany({
            where: { id_tenant, ativo: true },
            select: { id_funcionario: true, nome_completo: true, role: true },
            orderBy: { nome_completo: 'asc' }
        });

        // Detalhamento dos Caixas com saldo inicial, vendas e movimentações
        const detalhamentoCaixas = caixasSessao.map(cx => {
            const vendasDoCaixa = vendas.filter(v => v.id_caixa_pdv === cx.id_caixa);
            const totalVendasCx = vendasDoCaixa.reduce((acc, v) => acc + Number(v.preco_total || 0), 0);
            const vendasDinheiroCx = vendasDoCaixa
                .filter(v => String(v.metodo_pagamento).toUpperCase().includes('DINHEIRO'))
                .reduce((acc, v) => acc + Number(v.preco_total || 0), 0);
            const sangriasCx = movimentacoes.filter(m => m.id_caixa === cx.id_caixa && m.tipo === 'SAIDA').reduce((acc, m) => acc + Number(m.valor || 0), 0);
            const suprimentosCx = movimentacoes.filter(m => m.id_caixa === cx.id_caixa && m.tipo === 'ENTRADA').reduce((acc, m) => acc + Number(m.valor || 0), 0);
            
            const numCx = extrairNumeroCaixa(cx);
            const terminal = caixasTerminais.find(t => t.numero_caixa === numCx);
            const nomeCx = terminal?.nome || `Caixa ${numCx}`;

            const diferenca = cx.saldo_final !== null ? (Number(cx.saldo_final) - Number(cx.saldo_sistema)) : null;

            return {
                id_caixa: cx.id_caixa,
                numero_caixa: numCx,
                nome_caixa: nomeCx,
                operador: nomeOperadorCaixa(cx) || 'N/A',
                data_abertura: cx.data_abertura,
                data_fechamento: cx.data_fechamento,
                status: cx.status,
                saldo_inicial: Number(cx.saldo_inicial || 0),
                total_vendas: totalVendasCx,
                qtd_vendas: vendasDoCaixa.length,
                vendas_dinheiro: vendasDinheiroCx,
                vendas_outros: Math.max(0, totalVendasCx - vendasDinheiroCx),
                total_suprimentos: suprimentosCx,
                total_sangrias: sangriasCx,
                saldo_sistema: Number(cx.saldo_sistema || 0),
                saldo_final: cx.saldo_final !== null ? Number(cx.saldo_final) : null,
                diferenca: diferenca
            };
        });

        res.json({
            periodo: {
                startDate: sDate,
                endDate: eDate,
                startHour,
                endHour
            },
            resumo: {
                total_bruto: totalBruto,
                totalVendasBruto: totalBruto,
                total_liquido: totalLiquido,
                totalVendasLiquido: totalLiquido,
                total_descontos: totalDescontos,
                totalDescontos: totalDescontos,
                qtd_vendas: qtdVendas,
                quantidadeVendas: qtdVendas,
                ticket_medio: ticketMedio,
                ticketMedio: ticketMedio,
                total_suprimentos: totalSuprimentos,
                totalSuprimentos: totalSuprimentos,
                total_sangrias: totalSangrias,
                totalSangrias: totalSangrias
            },
            formasPagamento: Object.values(vendasPorMetodo).map(p => ({
                forma: p.metodo,
                metodo: p.metodo,
                total: p.total,
                quantidade: p.count,
                count: p.count,
                percentual: totalLiquido > 0 ? Number(((p.total / totalLiquido) * 100).toFixed(1)) : 0
            })),
            pagamentos: Object.values(vendasPorMetodo).map(p => ({
                forma: p.metodo,
                metodo: p.metodo,
                total: p.total,
                quantidade: p.count,
                count: p.count,
                percentual: totalLiquido > 0 ? ((p.total / totalLiquido) * 100).toFixed(1) : '0.0'
            })),
            vendasPorOperador: Object.values(vendasPorOperador).map(op => ({
                nome: op.operador,
                operador: op.operador,
                total: op.total,
                quantidade: op.count,
                ticketMedio: op.count > 0 ? (op.total / op.count) : 0
            })),
            operadores: Object.values(vendasPorOperador),
            vendas_por_hora: Object.values(vendasPorHora).sort((a, b) => a.hora.localeCompare(b.hora)),
            vendasPorHora: Object.values(vendasPorHora).sort((a, b) => a.hora.localeCompare(b.hora)),
            caixas: detalhamentoCaixas,
            caixasSessoes: detalhamentoCaixas,
            vendas: listaVendas,
            opcoes: {
                caixas: opcoesCaixas,
                operadores: operadoresSelect.map(o => ({
                    id_funcionario: o.id_funcionario,
                    id: o.id_funcionario,
                    nome: `${o.nome_completo} (${o.role})`
                }))
            },
            filtros_disponiveis: {
                caixas: opcoesCaixas.map(c => ({
                    id: c.numero_caixa,
                    id_caixa: c.numero_caixa,
                    label: c.nome
                })),
                operadores: operadoresSelect.map(o => ({
                    id: o.id_funcionario,
                    id_funcionario: o.id_funcionario,
                    label: `${o.nome_completo} (${o.role})`
                }))
            }
        });

    } catch (error) {
        console.error("❌ Erro ao gerar Flash de Caixa:", error);
        res.status(500).json({ message: "Erro ao gerar o relatório Flash de Caixa." });
    }
};

// 🔍 Endpoint para buscar todos os detalhes de um turno/fechamento específico de caixa
export const getDetalhesSessaoCaixa = async (req, res) => {
    try {
        const id_tenant = Number(req.tenantId);
        const id_caixa = parseInt(req.params.id_caixa, 10);

        if (isNaN(id_caixa)) {
            return res.status(400).json({ message: "ID da sessão de caixa inválido." });
        }

        const caixa = await prisma.caixa_pdv.findFirst({
            where: { id_caixa, id_tenant },
            include: {
                funcionarios: { select: { id_funcionario: true, nome_completo: true, role: true } }
            }
        });

        if (!caixa) {
            return res.status(404).json({ message: "Sessão de caixa não encontrada." });
        }

        // Vendas ocorridas nesta sessão
        const vendas = await prisma.pedidos.findMany({
            where: { id_caixa_pdv: id_caixa, id_tenant, status_pagamento: 'PAGO' },
            include: {
                pedido_items: { select: { nome: true, quantidade: true, preco: true } },
                usuarios: { select: { nome_completo: true } }
            },
            orderBy: { data_pedido: 'desc' }
        });

        // Agrupamento por Forma de Pagamento
        const formasMap = {};
        for (const v of vendas) {
            const m = (v.metodo_pagamento || 'DINHEIRO').toUpperCase();
            if (!formasMap[m]) formasMap[m] = { metodo: m, total: 0, count: 0 };
            formasMap[m].total += Number(v.preco_total || 0);
            formasMap[m].count += 1;
        }

        // Movimentações ocorridas nesta sessão (Sangrias e Suprimentos)
        const movimentacoes = await prisma.movimentacao_caixa.findMany({
            where: { id_caixa },
            orderBy: { data_hora: 'asc' }
        });

        let totalSuprimentos = 0;
        let totalSangrias = 0;
        for (const m of movimentacoes) {
            const val = Number(m.valor || 0);
            if (m.tipo === 'ENTRADA') totalSuprimentos += val;
            if (m.tipo === 'SAIDA') totalSangrias += val;
        }

        const totalVendas = vendas.reduce((acc, v) => acc + Number(v.preco_total || 0), 0);
        const diferenca = caixa.saldo_final !== null ? (Number(caixa.saldo_final) - Number(caixa.saldo_sistema)) : null;

        // Extrai o número do caixa
        let numCaixa = 1;
        if (caixa.observacoes) {
            const match = caixa.observacoes.match(/CAIXA_NUMERO:(\d+)/);
            if (match) numCaixa = parseInt(match[1], 10);
        }

        res.json({
            info: {
                id_caixa: caixa.id_caixa,
                numero_caixa: numCaixa,
                nome_caixa: `Caixa ${numCaixa}`,
                operador: nomeOperadorCaixa(caixa) || 'Operador',
                data_abertura: caixa.data_abertura,
                data_fechamento: caixa.data_fechamento,
                status: caixa.status,
                observacoes: caixa.observacoes
            },
            financeiro: {
                saldo_inicial: Number(caixa.saldo_inicial || 0),
                total_vendas: totalVendas,
                qtd_vendas: vendas.length,
                total_suprimentos: totalSuprimentos,
                total_sangrias: totalSangrias,
                saldo_sistema: Number(caixa.saldo_sistema || 0),
                saldo_final: caixa.saldo_final !== null ? Number(caixa.saldo_final) : null,
                diferenca: diferenca
            },
            formasPagamento: Object.values(formasMap),
            movimentacoes: movimentacoes.map(m => ({
                id_movimentacao: m.id_movimentacao,
                tipo: m.tipo,
                valor: Number(m.valor || 0),
                motivo: m.motivo || '-',
                data_hora: m.data_hora
            })),
            vendas: vendas.map(v => ({
                id_pedido: v.id_pedido,
                data_pedido: v.data_pedido,
                hora: new Date(v.data_pedido).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
                cliente: v.usuarios?.nome_completo || 'Consumidor Final',
                metodo_pagamento: v.metodo_pagamento,
                valor_total: Number(v.preco_total || 0),
                itens_resumo: (v.pedido_items || []).map(it => `${Number(it.quantidade)}x ${it.nome}`).join(', ') || 'Venda PDV'
            }))
        });

    } catch (error) {
        console.error("❌ Erro ao buscar detalhes da sessão de caixa:", error);
        res.status(500).json({ message: "Erro ao buscar detalhes da sessão de caixa." });
    }
};