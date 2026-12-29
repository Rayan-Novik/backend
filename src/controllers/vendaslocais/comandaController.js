import sharedPrisma from '../../config/prisma.js';
import crediarioService from '../../services/crediarioService.js';
import { registrarEntradaFinanceira, gerarRecebivelDePedido } from '../../services/financialService.js';
import { obterIdUsuarioReal, processarEmissaoFiscalVendaPDV } from './pdvController.js'; 
import { enqueuePrintJobs, isPrintAgentOnline } from '../../services/printQueueService.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

// 🟢 1. LISTAR COMANDAS ABERTAS
export const listarComandas = async (req, res, next) => {
    try {
        const id_tenant = req.tenantId;
        const comandas = await prisma.pedidos.findMany({
            where: {
                id_tenant,
                canal_venda: 'COMANDA',
                // 🟢 CORREÇÃO: Agora ele traz tanto as abertas quanto as que o garçom pediu a conta!
                status_comanda: { in: ['ABERTA', 'FECHANDO'] } 
            },
            include: {
                pedido_items: true
            },
            orderBy: { data_pedido: 'asc' }
        });
        res.status(200).json(comandas);
    } catch (error) {
        next(error);
    }
};

// 🟢 2. ABRIR NOVA COMANDA (Alterada para fixar o ID da Mesa e Criar Usuário)
export const abrirComanda = async (req, res, next) => {
    try {
        const { codigo_comanda, nome_cliente } = req.body;
        const id_tenant = req.tenantId;

        const comandaExistente = await prisma.pedidos.findFirst({
            where: { id_tenant, codigo_comanda, status_comanda: { in: ['ABERTA', 'FECHANDO'] } }
        });

        if (comandaExistente) {
            return res.status(400).json({ message: `A comanda ${codigo_comanda} já está ativa.` });
        }

        const mesa = await prisma.mesas.findFirst({ where: { nome: codigo_comanda, id_tenant } });

        let nomeDoAtendente = 'Atendente';
        const idBruto = req.user.id_usuario || req.user.id;

        if (idBruto === 'DONO' || req.user.role === 'PROPRIETÁRIO') {
            const dono = await prisma.tenants.findUnique({ where: { id: id_tenant } });
            nomeDoAtendente = dono ? dono.nome_fantasia : 'Proprietário';
        } else {
            const idUsuarioReal = await obterIdUsuarioReal(req.user, id_tenant);
            const funcionario = await prisma.funcionarios.findUnique({ where: { id_funcionario: idUsuarioReal } });
            nomeDoAtendente = funcionario ? funcionario.nome_completo : 'Atendente';
        }

        const emailPadrao = `consumidor_${id_tenant}@pdv.padrao`;
        let consumidorPadrao = await prisma.usuarios.findFirst({ where: { email: emailPadrao, id_tenant } });

        // 🟢 SEGURANÇA: Cria o consumidor padrão caso o banco tenha sido resetado
        if (!consumidorPadrao) {
            consumidorPadrao = await prisma.usuarios.create({
                data: {
                    nome_completo: 'Consumidor Local',
                    email: emailPadrao,
                    hash_senha: 'pdv_safe_pass',
                    id_tenant
                }
            });
        }

        const novaComanda = await prisma.pedidos.create({
            data: {
                id_tenant,
                id_usuario: consumidorPadrao.id_usuario,
                id_mesa: mesa ? mesa.id_mesa : null,
                codigo_comanda,
                nome_cliente_comanda: nome_cliente || '',
                canal_venda: 'COMANDA', 
                metodo_envio: 'Consumo no Local',
                status_comanda: 'ABERTA',
                status_pagamento: 'PENDENTE',
                status_entrega: 'Pendente',
                preco_total: 0,
                preco_itens: 0,
                preco_frete: 0,
                metodo_pagamento: 'A DEFINIR',
                nome_atendente: nomeDoAtendente
            }
        });
        
        if (mesa) {
            await prisma.mesas.update({
                where: { id_mesa: mesa.id_mesa },
                data: { status: 'OCUPADA' }
            });
        }

        res.status(201).json({ message: "Comanda aberta com sucesso!", comanda: novaComanda });
    } catch (error) {
        next(error);
    }
};

// 🟢 3. ADICIONAR ITEM NA COMANDA (ATUALIZADO COM JSON PARA COMPLEMENTOS)
export const adicionarItem = async (req, res, next) => {
    try {
        const { id_pedido } = req.params;
        const { id_produto, id_variacao, quantidade, complementos, observacao } = req.body;
        const id_tenant = req.tenantId;
        
        let nomeDoAtendente = 'Atendente';
        const idBruto = req.user.id_usuario || req.user.id;
        const idUsuarioLogadoReal = await obterIdUsuarioReal(req.user, id_tenant);

        if (idBruto === 'DONO' || req.user.role === 'PROPRIETÁRIO') {
            const dono = await prisma.tenants.findUnique({ where: { id: id_tenant } });
            nomeDoAtendente = dono ? dono.nome_fantasia : 'Proprietário';
        } else {
            const funcionario = await prisma.funcionarios.findUnique({ where: { id_funcionario: idUsuarioLogadoReal } });
            nomeDoAtendente = funcionario ? funcionario.nome_completo : 'Atendente';
        }

        const quantidadeNum = Number(quantidade);

        const comanda = await prisma.pedidos.findFirst({
            where: { id_pedido: Number(id_pedido), id_tenant, status_comanda: { in: ['ABERTA', 'FECHANDO'] } }
        });

        if (!comanda) return res.status(404).json({ message: "Comanda não encontrada ou finalizada." });

        const produto = await prisma.produtos.findUnique({ where: { id_produto: Number(id_produto) } });
        if (!produto) return res.status(404).json({ message: "Produto não encontrado." });

        await prisma.$transaction(async (tx) => {
            let precoBasePrincipal = Number(produto.preco);
            let nomeFinalPrincipal = produto.nome;

            // Tratamento de Variação (Tamanho/Cor)
            if (id_variacao) {
                const variacao = await tx.produto_variacoes.findUnique({ where: { id_variacao: Number(id_variacao) } });
                if (variacao) {
                    precoBasePrincipal += Number(variacao.preco_adicional);
                    nomeFinalPrincipal += ` (${variacao.tamanho || variacao.cor || 'Var'})`;
                }
            }

            const subtotalPrincipal = precoBasePrincipal * quantidadeNum;
            let subtotalGeral = subtotalPrincipal;

            // 🟢 1. PREPARA OS COMPLEMENTOS E DÁ BAIXA NO ESTOQUE ANTES DE CRIAR O ITEM PRINCIPAL
            const complementosArray = complementos || [];
            let complementosParaSalvar = [];

            for (const comp of complementosArray) {
                const prodAdic = await tx.produtos.findUnique({ where: { id_produto: Number(comp.id_produto_add) } });
                if (!prodAdic) continue;

                const qtdAdic = Number(comp.quantidade) || 1;
                const qtdTotalAdic = qtdAdic * quantidadeNum;
                const precoAdic = Number(comp.preco_adicional) || 0;
                
                const subtotalAdic = (precoAdic * qtdAdic) * quantidadeNum;
                subtotalGeral += subtotalAdic;

                // Guarda os dados no array que será jogado no campo JSON
                complementosParaSalvar.push({
                    id_produto_add: prodAdic.id_produto,
                    nome: prodAdic.nome,
                    quantidade: qtdAdic,
                    preco_adicional: precoAdic
                });

                // Baixa no estoque do adicional independentemente
                await tx.produtos.update({
                    where: { id_produto: prodAdic.id_produto },
                    data: { estoque: { decrement: qtdTotalAdic } }
                });

                await tx.movimentacaoEstoque.create({
                    data: {
                        id_produto: prodAdic.id_produto, 
                        quantidade: qtdTotalAdic, 
                        tipo: 'SAIDA',
                        saldo_momento: Number(prodAdic.estoque) - qtdTotalAdic,
                        motivo: `Adicional lançado por ${nomeDoAtendente} (Comanda #${comanda.codigo_comanda})`,
                        origem_destino: 'COMANDA', 
                        usuario_id: idUsuarioLogadoReal
                    }
                });
            }

            // 🟢 2. CRIA APENAS 1 LINHA NO BANCO COM O ITEM PRINCIPAL + JSON DOS COMPLEMENTOS
            await tx.pedido_items.create({
                data: {
                    id_pedido: comanda.id_pedido, 
                    id_produto: produto.id_produto, 
                    id_variacao: id_variacao || null,
                    nome: nomeFinalPrincipal, 
                    quantidade: quantidadeNum, 
                    preco: precoBasePrincipal,
                    imagem_url: produto.imagem_url, 
                    id_tenant, 
                    nome_atendente: nomeDoAtendente,
                    observacao: observacao || null,
                    complementos: complementosParaSalvar.length > 0 ? complementosParaSalvar : null
                }
            });

            // 3. Atualiza os Totais da Comanda e Baixa Estoque do Principal
            await tx.pedidos.update({
                where: { id_pedido: comanda.id_pedido },
                data: {
                    preco_total: { increment: subtotalGeral },
                    preco_itens: { increment: subtotalGeral },
                    status_comanda: 'ABERTA'
                }
            });

            await tx.produtos.update({
                where: { id_produto: produto.id_produto },
                data: { estoque: { decrement: quantidadeNum } }
            });

            await tx.movimentacaoEstoque.create({
                data: {
                    id_produto: produto.id_produto, 
                    quantidade: quantidadeNum, 
                    tipo: 'SAIDA',
                    saldo_momento: Number(produto.estoque) - quantidadeNum,
                    motivo: `Lançado por ${nomeDoAtendente} na Comanda #${comanda.codigo_comanda}`,
                    origem_destino: 'COMANDA', 
                    usuario_id: idUsuarioLogadoReal
                }
            });
        });

        res.status(200).json({ message: "Item e adicionais lançados com sucesso!" });
    } catch (error) { next(error); }
};

// 🟢 4. REMOVER ITEM DA COMANDA (Estorna Estoque)
export const removerItem = async (req, res, next) => {
    try {
        const { id_pedido, id_item } = req.params;
        const id_tenant = req.tenantId;
        const id_usuario_logado = await obterIdUsuarioReal(req.user, id_tenant);

        const item = await prisma.pedido_items.findFirst({
            where: { id_item: Number(id_item), id_pedido: Number(id_pedido), id_tenant }
        });

        if (!item) return res.status(404).json({ message: "Item não encontrado nesta comanda." });

        // Aqui, calcula o estorno também considerando se houver adicionais atrelados
        // Se item.complementos for um array JSON, precisaremos somar os valores deles caso não venha no "item.preco" direto
        // Supondo que item.preco já reflete o valor correto ou o front resolva, mantemos a lógica ou calculamos com os complementos:
        
        let subtotalComplementos = 0;
        let complementosArray = [];
        
        if (item.complementos && typeof item.complementos === 'object') {
            complementosArray = Array.isArray(item.complementos) ? item.complementos : Object.values(item.complementos);
            complementosArray.forEach(comp => {
                subtotalComplementos += (Number(comp.preco_adicional) * Number(comp.quantidade)) * Number(item.quantidade);
            });
        }

        const subtotal = (Number(item.preco) * Number(item.quantidade)) + subtotalComplementos;

        await prisma.$transaction(async (tx) => {
            await tx.pedido_items.delete({
                where: { id_item: item.id_item }
            });

            await tx.pedidos.update({
                where: { id_pedido: Number(id_pedido) },
                data: {
                    preco_total: { decrement: subtotal },
                    preco_itens: { decrement: subtotal }
                }
            });

            if (item.id_produto) {
                const prod = await tx.produtos.findUnique({ where: { id_produto: item.id_produto } });
                
                await tx.produtos.update({
                    where: { id_produto: item.id_produto },
                    data: { estoque: { increment: item.quantidade } }
                });

                await tx.movimentacaoEstoque.create({
                    data: {
                        id_produto: item.id_produto,
                        quantidade: item.quantidade,
                        tipo: 'ENTRADA',
                        saldo_momento: Number(prod.estoque) + Number(item.quantidade),
                        motivo: `Removido da Comanda (Estorno)`,
                        origem_destino: 'COMANDA',
                        usuario_id: id_usuario_logado
                    }
                });
            }

            // Estorno do estoque dos complementos vinculados
            if (complementosArray.length > 0) {
                for (const comp of complementosArray) {
                    const qtdTotalEstornar = Number(comp.quantidade) * Number(item.quantidade);
                    const prodAdic = await tx.produtos.findUnique({ where: { id_produto: Number(comp.id_produto_add) } });
                    
                    if (prodAdic) {
                        await tx.produtos.update({
                            where: { id_produto: prodAdic.id_produto },
                            data: { estoque: { increment: qtdTotalEstornar } }
                        });
                        
                        await tx.movimentacaoEstoque.create({
                            data: {
                                id_produto: prodAdic.id_produto,
                                quantidade: qtdTotalEstornar,
                                tipo: 'ENTRADA',
                                saldo_momento: Number(prodAdic.estoque) + qtdTotalEstornar,
                                motivo: `Adicional removido da Comanda (Estorno)`,
                                origem_destino: 'COMANDA',
                                usuario_id: id_usuario_logado
                            }
                        });
                    }
                }
            }
        });

        res.status(200).json({ message: "Item removido e estoque estornado." });
    } catch (error) {
        next(error);
    }
};

// 🟢 5. FECHAR E PAGAR COMANDA NO CAIXA
export const fecharPagamentoComanda = async (req, res, next) => {
    try {
        const { id_pedido } = req.params;
        const {
            metodo_pagamento,
            pagamentos_multiplos = null,
            desconto = 0,
            taxa_servico = 0,
            valor_recebido = null,
            cpf_cnpj_nota = null,
            nome_nota = null,
            emitir_fiscal = false,
            imprimir_cupom = false
        } = req.body || {};
        const id_tenant = req.tenantId;

        const comanda = await prisma.pedidos.findFirst({
            where: { id_pedido: Number(id_pedido), id_tenant },
            include: { pedido_items: true }
        });

        if (!comanda) return res.status(404).json({ message: "Comanda não encontrada." });

        const caixaAtivo = await prisma.caixa_pdv.findFirst({
            where: { id_tenant, status: 'ABERTO' },
            orderBy: { data_abertura: 'desc' }
        });

        if (!caixaAtivo) {
            return res.status(400).json({ message: "Caixa fechado. Abra o caixa para receber a comanda." });
        }

        const subtotalOriginal = Number(comanda.preco_total || 0);
        const descontoVal = Math.max(0, Number(desconto || 0));
        const taxaServicoVal = Math.max(0, Number(taxa_servico || 0));
        const totalFinal = Number(Math.max(0, subtotalOriginal - descontoVal + taxaServicoVal).toFixed(2));

        const listaPagamentos = Array.isArray(pagamentos_multiplos) && pagamentos_multiplos.length > 0
            ? pagamentos_multiplos
                .filter((p) => Number(p.valor || 0) > 0)
                .map((p) => ({
                    metodo: String(p.metodo || p.forma || 'DINHEIRO').trim().toUpperCase(),
                    valor: Number(Number(p.valor).toFixed(2))
                }))
            : null;

        const descricaoPagamento = listaPagamentos
            ? listaPagamentos.map((p) => p.metodo).join(' + ')
            : String(metodo_pagamento || 'DINHEIRO').trim().toUpperCase();

        const totalRecebido = valor_recebido !== null && valor_recebido !== undefined && valor_recebido !== ''
            ? Number(valor_recebido)
            : (listaPagamentos ? listaPagamentos.reduce((acc, p) => acc + p.valor, 0) : totalFinal);
        const troco = Number(Math.max(0, totalRecebido - totalFinal).toFixed(2));

        // Crediário: confere cliente e limite antes de fechar
        const valorCrediario = await crediarioService.valorNoCrediario(id_tenant, descricaoPagamento, listaPagamentos, totalFinal);
        if (valorCrediario > 0) {
            try { await crediarioService.verificarCompra(id_tenant, comanda.id_usuario, valorCrediario); }
            catch (e) { if (e.crediario) return res.status(400).json({ message: e.message }); throw e; }
        }

        let pedidoAtualizado = null;

        await prisma.$transaction(async (tx) => {
            // 1. Atualiza o Pedido com o valor final e forma(s) de pagamento
            pedidoAtualizado = await tx.pedidos.update({
                where: { id_pedido: comanda.id_pedido },
                data: {
                    status_comanda: 'FINALIZADO',
                    status_pagamento: 'PAGO',
                    status_entrega: 'Entregue',
                    metodo_pagamento: descricaoPagamento,
                    preco_total: totalFinal,
                    id_caixa_pdv: caixaAtivo.id_caixa
                }
            });

            // 2. Incrementa visualizações dos produtos
            const itensVendidos = comanda.pedido_items || [];
            for (const item of itensVendidos) {
                if (item.id_produto) {
                    await tx.produtos.updateMany({
                        where: { id_produto: item.id_produto, id_tenant },
                        data: { visualizacoes: { increment: 1 } }
                    });
                }
            }

            // 3. Atualiza o saldo do caixa com o valor final recebido
            await tx.caixa_pdv.updateMany({
                where: { id_caixa: caixaAtivo.id_caixa, id_tenant },
                data: { saldo_sistema: { increment: totalFinal } }
            });

            // 4. Libera TODAS as mesas que fizeram parte dessa comanda (inclusive agrupadas "03 + 02")
            const codigoStr = String(comanda.codigo_comanda || '');
            const nomesMesas = codigoStr ? codigoStr.split('+').map(n => n.replace(/[()]/g, '').trim()).filter(Boolean) : [];
            const nomesVariantes = [...nomesMesas];
            nomesMesas.forEach(n => {
                const num = n.replace(/\D/g, '');
                if (num) {
                    nomesVariantes.push(num);
                    nomesVariantes.push('Mesa ' + num);
                    nomesVariantes.push(num.padStart(2, '0'));
                    nomesVariantes.push('Mesa ' + num.padStart(2, '0'));
                }
            });

            const condicoesMesa = [];
            if (nomesVariantes.length > 0) {
                condicoesMesa.push({ nome: { in: nomesVariantes } });
                condicoesMesa.push({ mesa_agrupada: { in: nomesVariantes } });
            }
            if (comanda.id_mesa) {
                condicoesMesa.push({ id_mesa: comanda.id_mesa });
            }

            if (condicoesMesa.length > 0) {
                await tx.mesas.updateMany({
                    where: { id_tenant, OR: condicoesMesa },
                    data: { status: 'LIVRE', mesa_agrupada: null }
                });
            }
        });

        // 5. Integração com o Financeiro (suporta pagamento único ou múltiplo)
        try {
            await gerarRecebivelDePedido(pedidoAtualizado || { ...comanda, preco_total: totalFinal }, id_tenant, listaPagamentos && listaPagamentos.length > 1 ? listaPagamentos : null);
            if (listaPagamentos && listaPagamentos.length > 0) {
                for (let idx = 0; idx < listaPagamentos.length; idx++) {
                    const pg = listaPagamentos[idx];
                    await registrarEntradaFinanceira({
                        id_pedido: comanda.id_pedido,
                        id_usuario: comanda.id_usuario,
                        gateway_provider: pg.metodo,
                        gateway_id: `COMANDA-${comanda.id_pedido}-${idx + 1}`,
                        valor_bruto: pg.valor,
                        valor_taxa_real: 0,
                        id_tenant
                    });
                }
            } else {
                await registrarEntradaFinanceira({
                    id_pedido: comanda.id_pedido,
                    id_usuario: comanda.id_usuario,
                    gateway_provider: descricaoPagamento,
                    gateway_id: `PDV-${comanda.id_pedido}`,
                    valor_bruto: totalFinal,
                    valor_taxa_real: 0,
                    id_tenant
                });
            }
        } catch (finErr) {
            console.warn('[COMANDA FECHAR] Aviso financeiro:', finErr.message);
        }

        // 6. Emissão Fiscal NFC-e opcional (usando motor fiscal oficial do PDV)
        let notaFiscal = null;
        let avisoFiscal = null;
        if (emitir_fiscal) {
            try {
                const itensParaFiscal = (comanda.pedido_items || []).map((i) => ({
                    id_produto: i.id_produto || null,
                    nome: i.nome || 'Produto',
                    quantidade: Number(i.quantidade || 1),
                    preco: Number(i.preco || 0)
                }));
                notaFiscal = await processarEmissaoFiscalVendaPDV({
                    id_tenant,
                    pedido: pedidoAtualizado || { ...comanda, preco_total: totalFinal },
                    itensParaSalvar: itensParaFiscal,
                    metodo_pagamento: descricaoPagamento,
                    cpf_cnpj_nota: cpf_cnpj_nota || null,
                    nome_nota: nome_nota || null,
                    tipo_documento_fiscal: 'NFCE',
                    descontoVenda: descontoVal,
                    pagamentos_multiplos: listaPagamentos,
                    origem: 'WEB',
                    ambiente: 'GESTOR_MOBILE'
                });
            } catch (fiscErr) {
                avisoFiscal = fiscErr.message || 'Não foi possível emitir NFC-e automaticamente.';
                console.warn('[COMANDA FECHAR] Aviso fiscal:', avisoFiscal);
            }
        }

        // 7. Impressão opcional do cupom de fechamento na fila em nuvem (AzunImpressora)
        let impressao = { enviada: false };
        if (imprimir_cupom) {
            try {
                const impPadrao = await prisma.impressoras.findFirst({
                    where: { id_tenant, is_padrao: true, ativo: true }
                }) || await prisma.impressoras.findFirst({
                    where: { id_tenant, ativo: true },
                    orderBy: { id_impressora: 'asc' }
                });

                if (impPadrao) {
                    const jobId = `gestor-${comanda.id_pedido}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                    const printJob = {
                        jobId,
                        tipo: 'CONTA',
                        mesa: comanda.codigo_comanda || `Comanda #${comanda.id_pedido}`,
                        id_pedido: comanda.id_pedido,
                        impressora: impPadrao,
                        total: totalFinal,
                        desconto: descontoVal,
                        taxa_servico: taxaServicoVal,
                        troco,
                        itens: (comanda.pedido_items || []).map((i) => ({
                            nome: i.nome,
                            quantidade: Number(i.quantidade || 1),
                            preco: Number(i.preco || 0),
                            complementos: i.complementos || []
                        })),
                        pagamentos: listaPagamentos
                            ? listaPagamentos.map((p) => ({ label: 'Pgto', metodo: p.metodo, valor: p.valor }))
                            : [{ label: 'Pgto', metodo: descricaoPagamento, valor: totalFinal }]
                    };
                    const cloudAgentOnline = isPrintAgentOnline(id_tenant);
                    enqueuePrintJobs(id_tenant, jobId, [printJob]);
                    if (req.app.get('io')) {
                        req.app.get('io').emit('NOVA_IMPRESSAO', {
                            id_tenant,
                            jobId,
                            cloudAgentOnline,
                            jobs: [printJob]
                        });
                    }
                    impressao = { enviada: true, jobId, cloudAgentOnline, impressora: impPadrao.nome };
                }
            } catch (impErr) {
                console.warn('[COMANDA FECHAR] Aviso impressão:', impErr.message);
            }
        }

        if (req.app.get('io')) {
            req.app.get('io').emit('ATUALIZAR_COMANDAS', { id_tenant });
            req.app.get('io').emit('ATUALIZAR_MESAS', { id_tenant });
        }

        res.status(200).json({
            message: "Comanda encerrada com sucesso e lançada no fluxo de caixa!",
            id_pedido: comanda.id_pedido,
            codigo_comanda: comanda.codigo_comanda,
            subtotal: subtotalOriginal,
            desconto: descontoVal,
            taxa_servico: taxaServicoVal,
            total_final: totalFinal,
            troco,
            metodo_pagamento: descricaoPagamento,
            pagamentos: listaPagamentos || [{ metodo: descricaoPagamento, valor: totalFinal }],
            nota_fiscal: notaFiscal,
            aviso_fiscal: avisoFiscal,
            impressao
        });
    } catch (error) {
        next(error);
    }
};

// 🟢 6. JUNTAR COMANDAS (MERGE) - Atualizado e Seguro!
export const juntarComandas = async (req, res, next) => {
    try {
        const { id_mesa_origem, id_comanda_destino, tipo_juncao } = req.body;
        const id_tenant = req.tenantId;

        if (!id_mesa_origem || !id_comanda_destino) {
            return res.status(400).json({ message: "Dados incompletos para juntar as mesas." });
        }

        const destino = await prisma.pedidos.findFirst({
            where: { id_pedido: Number(id_comanda_destino), id_tenant, status_comanda: 'ABERTA' }
        });

        if (!destino) return res.status(404).json({ message: "A mesa destino não está aberta." });

        const mesaOrigem = await prisma.mesas.findFirst({
            where: { id_mesa: Number(id_mesa_origem), id_tenant }
        });

        if (!mesaOrigem) return res.status(404).json({ message: "Mesa de origem não encontrada." });

        // 🟢 ACHA A MESA DESTINO FÍSICA PARA AMARRAR CORRETAMENTE NO AUTOATENDIMENTO
        let nomeMesaDestinoFisica = destino.codigo_comanda; // Fallback
        if (destino.id_mesa) {
            const md = await prisma.mesas.findFirst({ where: { id_mesa: destino.id_mesa } });
            if (md) nomeMesaDestinoFisica = md.nome;
        } else {
            // Se a destino for fantasma, o codigo_comanda é o próprio nome original
            nomeMesaDestinoFisica = destino.codigo_comanda.split(' + ')[0]; 
        }

        if (mesaOrigem.nome === nomeMesaDestinoFisica) return res.status(400).json({ message: "Não pode juntar a mesa com ela mesma." });

        // 🟢 MÁGICA: Buscar a comanda da mesa de origem de forma "blindada" (Fantasmas incluídas)
        const origemComanda = await prisma.pedidos.findFirst({
            where: { 
                OR: [
                    { id_mesa: mesaOrigem.id_mesa },
                    { codigo_comanda: mesaOrigem.nome }
                ],
                id_tenant, 
                status_comanda: { in: ['ABERTA', 'FECHANDO'] } 
            },
            include: { pedido_items: true }
        });

        await prisma.$transaction(async (tx) => {
            if (tipo_juncao === 'UNIR_CONTAS') {
                // 🟢 OPÇÃO 1: Juntar TUDO em 1 comanda só
                const novoNomeDestino = `${destino.codigo_comanda} + ${mesaOrigem.nome}`;

                if (origemComanda) {
                    // Se tinha itens na mesa 1, joga todos para a mesa 2
                    if (origemComanda.pedido_items.length > 0) {
                        await tx.pedido_items.updateMany({
                            where: { id_pedido: origemComanda.id_pedido },
                            data: { id_pedido: destino.id_pedido }
                        });
                    }

                    // Atualiza a comanda destino com os valores e novo nome
                    await tx.pedidos.update({
                        where: { id_pedido: destino.id_pedido },
                        data: {
                            preco_total: { increment: origemComanda.preco_total },
                            preco_itens: { increment: origemComanda.preco_itens },
                            codigo_comanda: novoNomeDestino
                        }
                    });

                    // Invalida a comanda antiga para não contar duas vezes
                    await tx.pedidos.update({
                        where: { id_pedido: origemComanda.id_pedido },
                        data: { status_comanda: 'MESCLADA', preco_total: 0, preco_itens: 0 }
                    });
                } else {
                    // Se não tinha pedido, só atualiza o nome
                    await tx.pedidos.update({
                        where: { id_pedido: destino.id_pedido },
                        data: { codigo_comanda: novoNomeDestino }
                    });
                }

                // Bloqueia a mesa origem e amarra à MESA FÍSICA de destino
                await tx.mesas.update({
                    where: { id_mesa: mesaOrigem.id_mesa },
                    data: { status: 'AGRUPADA', mesa_agrupada: nomeMesaDestinoFisica }
                });

            } else {
                // 🟢 OPÇÃO 2: Contas Separadas (Apenas visual)
                if (origemComanda) {
                    await tx.pedidos.update({
                        where: { id_pedido: origemComanda.id_pedido },
                        data: { codigo_comanda: `${mesaOrigem.nome} (+${nomeMesaDestinoFisica})` }
                    });
                }
                await tx.pedidos.update({
                    where: { id_pedido: destino.id_pedido },
                    data: { codigo_comanda: `${destino.codigo_comanda} (+${mesaOrigem.nome})` }
                });
            }
        });

        if (req.app.get('io')) {
            req.app.get('io').emit('ATUALIZAR_COMANDAS', { id_tenant });
        }

        res.status(200).json({ message: "Mesas organizadas com sucesso!" });
    } catch (error) {
        next(error);
    }
};

// 🟢 7. SEPARAR COMANDA (SPLIT)
export const separarComanda = async (req, res, next) => {
    try {
        const { id_comanda_origem, itens_para_mover, nome_cliente_novo } = req.body;
        const id_tenant = req.tenantId;

        if (!itens_para_mover || itens_para_mover.length === 0) {
            return res.status(400).json({ message: "Nenhum item selecionado para separar." });
        }

        const origem = await prisma.pedidos.findFirst({
            where: { id_pedido: Number(id_comanda_origem), id_tenant, status_comanda: 'ABERTA' }
        });

        if (!origem) return res.status(404).json({ message: "Comanda de origem não encontrada." });

        const itens = await prisma.pedido_items.findMany({
            where: { 
                id_item: { in: itens_para_mover },
                id_pedido: origem.id_pedido 
            }
        });

        if (itens.length === 0) return res.status(400).json({ message: "Itens inválidos." });

        const valorTransferido = itens.reduce((acc, item) => acc + (Number(item.preco) * Number(item.quantidade)), 0);

        await prisma.$transaction(async (tx) => {
            const novaComanda = await tx.pedidos.create({
                data: {
                    id_tenant,
                    id_usuario: origem.id_usuario, 
                    id_mesa: origem.id_mesa, 
                    codigo_comanda: `${origem.codigo_comanda} (Parcial)`,
                    nome_cliente_comanda: nome_cliente_novo || 'Cliente Separado',
                    canal_venda: 'COMANDA',
                    status_comanda: 'ABERTA',
                    status_pagamento: 'PENDENTE',
                    status_entrega: 'Pendente',
                    preco_total: valorTransferido,
                    preco_itens: valorTransferido,
                    preco_frete: 0,
                    metodo_pagamento: 'A DEFINIR'
                }
            });

            await tx.pedido_items.updateMany({
                where: { id_item: { in: itens_para_mover } },
                data: { id_pedido: novaComanda.id_pedido }
            });

            await tx.pedidos.update({
                where: { id_pedido: origem.id_pedido },
                data: {
                    preco_total: { decrement: valorTransferido },
                    preco_itens: { decrement: valorTransferido }
                }
            });
        });

        res.status(200).json({ message: "Comanda dividida com sucesso!" });
    } catch (error) {
        next(error);
    }
};

export const verificarCaixaLoja = async (req, res, next) => {
    try {
        const id_tenant = req.tenantId;
        // Procura se tem QUALQUER caixa aberto neste tenant
        const caixaAberto = await prisma.caixa_pdv.findFirst({
            where: { id_tenant, status: 'ABERTO' }
        });
        
        res.status(200).json({ isAberto: !!caixaAberto });
    } catch (error) {
        next(error);
    }
};

export const cancelarComanda = async (req, res, next) => {
    try {
        const { id_pedido } = req.params;
        const id_tenant = req.tenantId;

        const comanda = await prisma.pedidos.findFirst({
            where: { id_pedido: Number(id_pedido), id_tenant, status_comanda: { in: ['ABERTA', 'FECHANDO', 'MESCLADA'] } },
            include: { pedido_items: true }
        });

        if (!comanda) return res.status(404).json({ message: "Comanda não encontrada." });
        
        if (comanda.pedido_items && comanda.pedido_items.length > 0) {
            return res.status(400).json({ message: "Não é possível cancelar uma comanda que possui itens." });
        }

        await prisma.$transaction(async (tx) => {
            await tx.pedidos.delete({ where: { id_pedido: comanda.id_pedido } });
            
            // 🟢 MÁGICA DE DESBLOQUEIO TAMBÉM NO CANCELAMENTO
            const nomesMesas = comanda.codigo_comanda.split('+').map(n => n.replace(/[()]/g, '').trim());

            await tx.mesas.updateMany({
                where: {
                    id_tenant,
                    OR: [
                        { nome: { in: nomesMesas } },
                        { mesa_agrupada: { in: nomesMesas } },
                        { id_mesa: comanda.id_mesa || -1 }
                    ]
                },
                data: { status: 'LIVRE', mesa_agrupada: null }
            });
        });

        if (req.app.get('io')) req.app.get('io').emit('ATUALIZAR_COMANDAS', { id_tenant });

        res.status(200).json({ message: "Atendimento cancelado e mesa liberada." });
    } catch (error) {
        next(error);
    }
};


// ==========================================================
// 🖨️ ROTEAMENTO DE IMPRESSÃO VIA SOCKET.IO (P/ O COMPUTADOR DO CAIXA)
// ==========================================================

// 🟢 9. GARÇOM SOLICITA O FECHAMENTO DA CONTA
export const solicitarFechamentoComanda = async (req, res, next) => {
    try {
        const { id_pedido } = req.params;
        const id_tenant = req.tenantId;

        const comanda = await prisma.pedidos.findFirst({
            where: { id_pedido: Number(id_pedido), id_tenant, status_comanda: { in: ['ABERTA', 'FECHANDO'] } },
            include: { pedido_items: true }
        });

        if (!comanda) return res.status(404).json({ message: "Comanda não encontrada ou já fechada." });
        if (Number(comanda.preco_total) <= 0) return res.status(400).json({ message: "Comanda vazia, cancele os itens." });

        await prisma.pedidos.update({
            where: { id_pedido: comanda.id_pedido },
            data: { 
                status_comanda: 'FECHANDO',
                canal_venda: 'COMANDA',
                metodo_envio: 'Consumo no Local'
            }
        });

        // 🟢 PREPARA O PACOTE DE IMPRESSÃO (Envia a conta inteira para a Impressora Padrão)
        const impressorasAtivas = await prisma.impressoras.findMany({
            where: { id_tenant, ativo: true },
            orderBy: { id_impressora: 'asc' }
        });
        const impPadrao = impressorasAtivas.find(i => i.is_padrao) || impressorasAtivas[0];

        const jobId = `conta-${comanda.id_pedido}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        let printJobs = [];
        if (impPadrao && comanda.pedido_items.length > 0) {
            printJobs.push({
                jobId,
                tipo: 'CONTA',
                mesa: comanda.codigo_comanda,
                id_pedido: comanda.id_pedido,
                impressora: impPadrao,
                total: comanda.preco_total,
                itens: comanda.pedido_items.map(i => {
                    let comps = [];
                    try { comps = typeof i.complementos === 'string' ? JSON.parse(i.complementos) : (i.complementos || []); } catch (e) {}
                    return {
                        nome: i.nome,
                        quantidade: i.quantidade,
                        preco: i.preco,
                        observacao: i.observacao || '',
                        complementos: comps
                    };
                })
            });
        }

        const cloudAgentOnline = isPrintAgentOnline(id_tenant);
        if (printJobs.length > 0) {
            enqueuePrintJobs(id_tenant, jobId, printJobs);
        }

        // 📣 AVISA O COMPUTADOR PRINCIPAL VIA SOCKET.IO PARA IMPRIMIR
        if (req.app.get('io') && printJobs.length > 0) {
            req.app.get('io').emit('NOVA_IMPRESSAO', {
                id_tenant: id_tenant,
                jobId,
                cloudAgentOnline,
                jobs: printJobs
            });
        }

        res.status(200).json({
            message: "Conta solicitada! O caixa foi notificado e a impressão iniciada.",
            jobId,
            cloudAgentOnline,
            jobs: printJobs
        });
    } catch (error) {
        next(error);
    }
};

// 🟢 11. IMPRIMIR PEDIDO PARA A COZINHA E BAR (Roteamento Inteligente)
export const imprimirCozinha = async (req, res, next) => {
    try {
        const { id_pedido } = req.params;
        const id_tenant = req.tenantId;
        const reimpressao = Boolean(req.body?.reimpressao);

        // 1. Busca a comanda apenas com os itens
        const comanda = await prisma.pedidos.findFirst({
            where: { id_pedido: Number(id_pedido), id_tenant, status_comanda: { in: ['ABERTA', 'FECHANDO'] } },
            include: { pedido_items: true }
        });

        if (!comanda) return res.status(404).json({ message: "Comanda não encontrada." });
        if (comanda.pedido_items.length === 0) return res.status(400).json({ message: "A comanda está vazia." });

        // 2. Extrai os IDs dos produtos e busca eles separadamente junto com as categorias
        const idsProdutos = comanda.pedido_items.map(i => i.id_produto).filter(id => id !== null && id !== undefined);
        const produtosDb = idsProdutos.length > 0
            ? await prisma.produtos.findMany({
                where: { id_produto: { in: idsProdutos }, id_tenant },
                include: { categorias: true }
            })
            : [];

        // 3. Busca todas as impressoras ativas da loja
        const impressoras = await prisma.impressoras.findMany({
            where: { id_tenant, ativo: true },
            orderBy: { id_impressora: 'asc' }
        });
        if (impressoras.length === 0) {
            return res.status(400).json({ message: "Nenhuma impressora cadastrada/ativa na loja. Cadastre em /admin/impressoras." });
        }

        const impPadrao = impressoras.find(i => i.is_padrao) || impressoras[0];

        // Verifica se a loja já vinculou alguma categoria a uma impressora específica.
        // Caso nenhuma categoria esteja vinculada ainda, usa uma impressora cujo nome indique cozinha como fallback inteligente!
        const categoriasVinculadasCount = await prisma.categorias.count({
            where: { id_tenant, id_impressora: { not: null } }
        });
        const impCozinhaFallback = categoriasVinculadasCount === 0
            ? impressoras.find(i => /cozinha|produc|kitchen|churras|forno|bar/i.test(String(i.nome || '')))
            : null;

        // 4. Agrupa os itens por impressora (respeitando o vínculo Categoria -> Impressora)
        const jobId = `coz-${comanda.id_pedido}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const jobs = {};

        comanda.pedido_items.forEach(item => {
            const produtoReal = produtosDb.find(p => Number(p.id_produto) === Number(item.id_produto));

            // Descobre o ID da impressora amarrada na categoria do produto
            const idImp = produtoReal?.categorias?.id_impressora;
            const printer =
                (idImp ? impressoras.find(i => Number(i.id_impressora) === Number(idImp)) : null) ||
                impCozinhaFallback ||
                impPadrao;

            if (!printer) return;

            if (!jobs[printer.id_impressora]) {
                jobs[printer.id_impressora] = {
                    jobId,
                    tipo: 'COZINHA',
                    reimpressao,
                    id_pedido: comanda.id_pedido,
                    mesa: comanda.codigo_comanda,
                    nome_cliente: comanda.nome_cliente || '',
                    impressora: printer,
                    itens: []
                };
            }

            let comps = [];
            try {
                comps = typeof item.complementos === 'string'
                    ? JSON.parse(item.complementos)
                    : (Array.isArray(item.complementos) ? item.complementos : []);
            } catch (e) {
                comps = [];
            }

            jobs[printer.id_impressora].itens.push({
                nome: item.nome,
                quantidade: item.quantidade,
                observacao: item.observacao || '',
                nome_atendente: item.nome_atendente || '',
                complementos: comps
            });
        });

        const pacotesDeImpressao = Object.values(jobs);
        const cloudAgentOnline = isPrintAgentOnline(id_tenant);

        // 🖨️ ENFILEIRA NA NUVEM PARA O SERVIÇO WINDOWS AzunImpressora (funciona com site fechado!)
        if (pacotesDeImpressao.length > 0) {
            enqueuePrintJobs(id_tenant, jobId, pacotesDeImpressao);
        }

        // 📣 AVISA O COMPUTADOR PRINCIPAL VIA SOCKET.IO PARA IMPRIMIR
        if (req.app.get('io') && pacotesDeImpressao.length > 0) {
            req.app.get('io').emit('NOVA_IMPRESSAO', {
                id_tenant: id_tenant,
                jobId,
                cloudAgentOnline,
                jobs: pacotesDeImpressao
            });
        }

        res.status(200).json({
            message: reimpressao
                ? "Reimpressão enviada para a cozinha!"
                : "Pedido enviado para a produção! A central de impressão foi notificada.",
            jobId,
            cloudAgentOnline,
            jobs: pacotesDeImpressao
        });
    } catch (error) {
        next(error);
    }
};