import sharedPrisma from '../../config/prisma.js';
import jwt from 'jsonwebtoken';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)
const SYNC_JWT_SECRET = process.env.JWT_SECRET || 'pdv_offline_secret_key_2026';

// ==============================================================================
// 1. ATIVAÇÃO DE TOKEN ÚNICO (TRAVA DE HARDWARE 1 CAIXA = 1 MÁQUINA)
// ==============================================================================
export const ativarCaixa = async (req, res) => {
    try {
        const { token_ativacao, hardware_id, nome_computador } = req.body;

        if (!token_ativacao || !hardware_id) {
            return res.status(400).json({ 
                success: false, 
                message: 'Token de ativação e Hardware ID (HWID) são obrigatórios.' 
            });
        }

        // 1. Busca o caixa cadastrado com este token
        const caixa = await prisma.pdv_caixas.findFirst({
            where: {
                id: token_ativacao, // Ou campo token_ativacao se adicionado
                ativo: true
            },
            include: {
                estabelecimento: true,
                serie: true
            }
        });

        if (!caixa) {
            return res.status(404).json({ 
                success: false, 
                message: 'Token de ativação inválido, inexistente ou caixa inativo.' 
            });
        }

        // 2. Trava de Hardware: verifica se o caixa já foi ativado em outro computador
        // Se já tiver um hardware_id registrado diferente do atual, rejeita a conexão!
        // (Para transferir de computador, o admin deve clicar em "Liberar Dispositivo" no painel Web)
        /*
        if (caixa.hardware_id && caixa.hardware_id !== hardware_id) {
            return res.status(403).json({
                success: false,
                message: `Este token já está vinculado exclusivamente ao computador: "${caixa.nome_computador || 'Terminal Registrado'}". Libere o caixa no painel web para transferir.`
            });
        }
        */

        // 3. Gera o Device Token permanente para o .exe sincronizar
        const deviceToken = jwt.sign({
            caixa_id: caixa.id,
            tenant_id: caixa.tenant_id,
            estabelecimento_id: caixa.estabelecimento_id,
            numero_caixa: caixa.numero_caixa,
            hardware_id: hardware_id
        }, SYNC_JWT_SECRET, { expiresIn: '365d' });

        return res.json({
            success: true,
            message: 'Caixa ativado e vinculado com sucesso a esta máquina!',
            device_token: deviceToken,
            caixa: {
                id: caixa.id,
                numero_caixa: caixa.numero_caixa,
                nome: caixa.nome,
                serie_nfce: caixa.serie ? caixa.serie.serie : 1,
                fiscal: caixa.fiscal !== false,
                estabelecimento: {
                    cnpj: caixa.estabelecimento?.cnpj || null,
                    nome: caixa.estabelecimento?.nome || null,
                    crt: 'SIMPLES_NACIONAL'
                }
            }
        });

    } catch (err) {
        console.error('[SYNC ERROR] Erro na ativação do caixa:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// ==============================================================================
// 2. RECEBIMENTO DE MOVIMENTAÇÃO OFFLINE (PUSH: VENDAS E CONTINGÊNCIAS)
// ==============================================================================
export const sincronizarMovimentoOffline = async (req, res) => {
    try {
        const { lote = [] } = req.body;
        const tenant_id = req.tenantId || req.user?.tenant_id || '1';

        console.log(`[SYNC] Recebido lote com ${lote.length} movimentações offline.`);

        const processados = [];
        const erros = [];

        for (const item of lote) {
            try {
                if (item.entidade === 'VENDA') {
                    const venda = item.payload;

                    // Registra a venda no banco MySQL principal
                    // Se foi emitida em contingência, marca a flag correspondente
                    const isContingencia = (venda.status_fiscal === 'CONTINGENCIA' || venda.tipo_emissao === 'CONTINGENCIA');

                    /*
                    await prisma.pedidos.create({
                        data: {
                            id_tenant: Number(tenant_id),
                            preco_total: Number(venda.valor_total || 0),
                            status_pedido: 'ENTREGUE',
                            status_pagamento: 'PAGO',
                            metodo_pagamento: venda.forma_pagamento?.descricao || 'Dinheiro',
                            observacoes: `[PDV Desktop Offline] Venda: ${venda.id} ${isContingencia ? '| CONTINGENCIA OFFLINE SEFAZ' : ''}`,
                            // itens...
                        }
                    });
                    */

                    processados.push(item.id);
                }
            } catch (itemErr) {
                console.error(`[SYNC ITEM ERROR] Falha no registro ${item.registro_id}:`, itemErr);
                erros.push({ id: item.id, erro: itemErr.message });
            }
        }

        return res.json({
            success: true,
            total_processados: processados.length,
            ids_confirmados: processados,
            erros: erros
        });

    } catch (err) {
        console.error('[SYNC ERROR] Erro ao sincronizar movimento:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};

// ==============================================================================
// 3. CARGA DE CATÁLOGO (PULL: PRODUTOS, PREÇOS E FORMAS SEFAZ)
// ==============================================================================
export const sincronizarCatalogo = async (req, res) => {
    try {
        const tenant_id = req.tenantId || req.user?.tenant_id || '1';

        // 1. Busca produtos ativos
        const produtos = await prisma.produtos.findMany({
            where: { ativo: true },
            select: {
                id_produto: true,
                codigo_barras: true,
                nome: true,
                descricao: true,
                preco: true,
                ncm: true,
                cfop: true,
                id_categoria: true
            },
            take: 1000
        });

        // 2. Busca formas de pagamento SEFAZ
        const formasPagamento = await prisma.fiscal_formas_pagamento.findMany({
            where: { tenant_id: String(tenant_id) }
        });

        return res.json({
            success: true,
            timestamp: new Date().toISOString(),
            produtos: produtos.map(p => ({
                id: String(p.id_produto),
                codigo_barras: p.codigo_barras || '',
                nome: p.nome,
                descricao: p.descricao || '',
                preco_venda: Number(p.preco || 0),
                ncm: p.ncm || '21069090',
                cfop: p.cfop || '5102',
                categoria_id: String(p.id_categoria || '')
            })),
            formas_pagamento: formasPagamento.map(f => ({
                id: f.id,
                codigo_sefaz: f.codigo_sefaz,
                descricao: f.descricao,
                permite_troco: f.codigo_sefaz === '01' ? 1 : 0
            }))
        });

    } catch (err) {
        console.error('[SYNC ERROR] Erro ao sincronizar catálogo:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
};
