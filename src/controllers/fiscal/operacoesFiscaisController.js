import prisma from '../../config/prisma.js';
import { decrypt as decryptUserField } from '../../services/cryptoService.js';
import { getTenantId } from '../../modules/fiscal/shared/tenantHelper.js';
import { NFeService } from '../../modules/fiscal/services/NFeService.js';
import { NFSeService, ErroNFSe } from '../../modules/fiscal/nfse/NFSeService.js';
import { lerXmlCompra, conferirNotaCompra, sugerirVinculos } from '../../modules/fiscal/entrada/entradaXml.js';

const extractXmlTag = (xml, tag) => {
    const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    return match ? match[1].trim() : '';
};

// ============================================================================
// 📤 GET /api/fiscal/saida (Lista notas de saída para ListaNotasFiscais e DanfeView)
// ============================================================================
export const listarNotasSaida = async (req, res) => {
    try {
        const tenant_id = getTenantId(req);
        const idTenantInt = Number(tenant_id) || 1;

        const notasSaida = await prisma.notas_fiscais.findMany({
            where: { id_tenant: idTenantInt, tipo_operacao: 'SAIDA' },
            include: {
                pedidos: {
                    include: {
                        usuarios: true,
                        pedido_items: true,
                        enderecos: true
                    }
                },
                itens: true
            },
            orderBy: { data_emissao: 'desc' }
        });

        const formatadas = notasSaida.map(n => {
            if (n.pedidos?.usuarios) {
                try {
                    if (n.pedidos.usuarios.cpf_criptografado) {
                        n.pedidos.usuarios.cpf_descriptografado = decryptUserField(n.pedidos.usuarios.cpf_criptografado);
                    }
                    if (n.pedidos.usuarios.telefone_criptografado) {
                        n.pedidos.usuarios.telefone_descriptografado = decryptUserField(n.pedidos.usuarios.telefone_criptografado);
                    }
                } catch (e) {}
            }
            return n;
        });

        return res.status(200).json(formatadas);
    } catch (error) {
        console.error('Erro ao listar notas de saída:', error);
        return res.status(500).json({ message: 'Erro ao listar notas de saída.', error: error.message });
    }
};

// ============================================================================
// 📝 POST /api/fiscal/saida/rascunho (Gera rascunho de nota a partir do Pedido)
// ============================================================================
export const gerarRascunhoSaida = async (req, res) => {
    try {
        const tenant_id = getTenantId(req);
        const idTenantInt = Number(tenant_id) || 1;
        const { id_pedido, tipo_nota = 'NFCE' } = req.body;

        if (!id_pedido) {
            return res.status(400).json({ message: 'ID do pedido é obrigatório.' });
        }

        const pedido = await prisma.pedidos.findFirst({
            where: { id_pedido: Number(id_pedido), id_tenant: idTenantInt },
            include: { pedido_items: true }
        });

        if (!pedido) {
            return res.status(404).json({ message: 'Pedido não encontrado.' });
        }

        // Verifica se já existe nota vinculada a este pedido
        const existente = await prisma.notas_fiscais.findUnique({
            where: { id_pedido: Number(id_pedido) },
            include: { itens: true }
        });

        if (existente) {
            const atualizada = await prisma.notas_fiscais.update({
                where: { id_nota: existente.id_nota },
                data: {
                    tipo_nota: String(tipo_nota).toUpperCase(),
                    motivo_status: `Rascunho (${tipo_nota}) pronto para transmissão.`
                },
                include: { itens: true }
            });
            return res.status(200).json({ message: 'Rascunho atualizado.', nota: atualizada });
        }

        const itensData = (pedido.pedido_items || []).map(item => ({
            id_produto: item.id_produto || null,
            nome_produto: item.nome || 'Produto',
            quantidade: Number(item.quantidade || 1),
            valor_unitario: Number(item.preco || 0),
            valor_total: Number(item.quantidade || 1) * Number(item.preco || 0),
            cfop: '5102',
            ncm: '00000000',
            cst_icms: '102',
            cst_pis_cofins: '49'
        }));

        const novaNota = await prisma.notas_fiscais.create({
            data: {
                id_tenant: idTenantInt,
                id_pedido: Number(id_pedido),
                tipo_operacao: 'SAIDA',
                tipo_nota: String(tipo_nota).toUpperCase(),
                serie: 1,
                status: 'RASCUNHO',
                motivo_status: 'Rascunho gerado. Aguardando transmissão para a SEFAZ.',
                valor_produtos: Number(pedido.preco_itens || pedido.preco_total || 0),
                valor_frete: Number(pedido.preco_frete || 0),
                valor_total: Number(pedido.preco_total || 0),
                itens: {
                    create: itensData
                }
            },
            include: { itens: true }
        });

        return res.status(201).json({ message: 'Rascunho gerado com sucesso!', nota: novaNota });
    } catch (error) {
        console.error('Erro ao gerar rascunho de nota:', error);
        return res.status(500).json({ message: error.message || 'Erro ao gerar rascunho.' });
    }
};

// ============================================================================
// 🚀 POST /api/fiscal/saida/:id/emitir (Transmite nota do Pedido via NFeService)
// ============================================================================
export const emitirNotaSaida = async (req, res) => {
    try {
        const tenant_id = getTenantId(req);
        const idTenantInt = Number(tenant_id) || 1;
        const id_nota = Number(req.params.id);

        const notaLocal = await prisma.notas_fiscais.findFirst({
            where: { id_nota, id_tenant: idTenantInt },
            include: {
                pedidos: {
                    include: {
                        pedido_items: true,
                        usuarios: true,
                        enderecos: true
                    }
                },
                itens: true
            }
        });

        if (!notaLocal) {
            return res.status(404).json({ message: 'Nota fiscal não encontrada.' });
        }

        // Nota de serviço: vai para a NFS-e Nacional (Sefin), nunca como NF-e modelo 55
        if (notaLocal.tipo_nota === 'NFSE') {
            if (!notaLocal.id_pedido) {
                return res.status(400).json({ message: 'Para NFS-e sem pedido, use Fiscal > Notas de Serviço.' });
            }
            try {
                const r = await NFSeService.emitir(tenant_id, { id_pedido: notaLocal.id_pedido }, { idNotaLegada: notaLocal.id_nota });
                const n = r.nota;
                const notaAtualizada = await prisma.notas_fiscais.update({
                    where: { id_nota: notaLocal.id_nota },
                    data: {
                        status: n.status === 'SEM_RESPOSTA' ? 'PROCESSANDO' : n.status,
                        motivo_status: String(n.motivo || '').slice(0, 255),
                        numero_nota: n.numero_nfse ? Number(n.numero_nfse) : n.numero,
                        chave_acesso: n.chave_acesso || undefined,
                        xml_gerado: n.xml_nfse || n.xml_dps || null,
                    },
                    include: { itens: true },
                });
                const mensagem = r.ja_existia
                    ? 'Este pedido já tem uma NFS-e. Veja em Fiscal > Notas de Serviço.'
                    : n.status === 'AUTORIZADA' ? 'NFS-e autorizada pela Receita!' : (n.motivo || 'NFS-e processada');
                return res.status(200).json({ message: mensagem, nota: notaAtualizada, nfse: { id: n.id, status: n.status, chave_acesso: n.chave_acesso, numero_nfse: n.numero_nfse } });
            } catch (e) {
                if (e instanceof ErroNFSe || e.status) return res.status(e.status || 422).json({ message: e.message });
                throw e;
            }
        }

        const estab = await prisma.fiscal_estabelecimentos.findFirst({
            where: { tenant_id },
            include: { empresa: true }
        });

        if (!estab) {
            return res.status(400).json({ message: 'Configure os Dados da Empresa Emitente em Configurações Fiscais antes de transmitir.' });
        }

        const modeloAlvo = notaLocal.tipo_nota === 'NFCE' ? '65' : '55';
        let cenario = await prisma.fiscal_cenarios_fiscais.findFirst({
            where: { tenant_id, modelo: modeloAlvo }
        });
        if (!cenario) {
            cenario = await prisma.fiscal_cenarios_fiscais.findFirst({ where: { tenant_id, modelo: { in: ['55', '65'] } } });
        }
        if (!cenario) {
            return res.status(400).json({ message: 'Cadastre ao menos um Cenário Fiscal (Natureza de Operação) antes de emitir.' });
        }

        let destinatarioId = null;
        const pedido = notaLocal.pedidos;
        if (pedido?.usuarios) {
            let cpfCnpj = '';
            try {
                if (pedido.usuarios.cpf_criptografado) {
                    cpfCnpj = decryptUserField(pedido.usuarios.cpf_criptografado).replace(/\D/g, '');
                }
            } catch (e) {}

            if (cpfCnpj || modeloAlvo === '55') {
                const docFinal = cpfCnpj || '00000000000';
                let dest = await prisma.fiscal_destinatarios.findFirst({
                    where: { tenant_id, cpf_cnpj: docFinal }
                });
                if (!dest) {
                    dest = await prisma.fiscal_destinatarios.create({
                        data: {
                            tenant_id,
                            cpf_cnpj: docFinal,
                            razao_social: pedido.usuarios.nome_completo || 'Consumidor Final',
                            email: pedido.usuarios.email || null,
                            tipo_contribuinte: 'NAO_CONTRIBUINTE',
                            logradouro: pedido.entrega_logradouro || pedido.enderecos?.logradouro || estab.logradouro || 'Centro',
                            numero: pedido.entrega_numero || pedido.enderecos?.numero || 'S/N',
                            bairro: pedido.entrega_bairro || pedido.enderecos?.bairro || estab.bairro || 'Centro',
                            codigo_municipio_ibge: estab.codigo_municipio_ibge || '1302603',
                            municipio: pedido.entrega_cidade || pedido.enderecos?.cidade || estab.municipio || 'Manaus',
                            uf: (pedido.entrega_estado || pedido.enderecos?.estado || estab.uf || 'AM').substring(0, 2).toUpperCase(),
                            cep: (pedido.entrega_cep || pedido.enderecos?.cep || estab.cep || '69000000').replace(/\D/g, '')
                        }
                    });
                }
                destinatarioId = dest.id;
            }
        }

        const itensOriginais = notaLocal.itens?.length > 0 ? notaLocal.itens : (pedido?.pedido_items || []);
        const itensPayload = itensOriginais.map(item => ({
            produto_id: String(item.id_produto || item.id_item || '1'),
            quantidade: Number(item.quantidade || 1),
            valor_unitario: Number(item.valor_unitario || item.preco || 0),
            valor_desconto: 0,
            valor_frete: 0
        }));

        const resultado = await NFeService.emitir({
            tenant_id,
            estabelecimento_id: estab.id,
            cenario_id: cenario.id,
            destinatario_id: destinatarioId,
            itens: itensPayload,
            // ambiente: o da Configuração Fiscal da loja (resolvido no NFeService)
            id_pedido: notaLocal.id_pedido ? Number(notaLocal.id_pedido) : undefined
        });

        const fiscalNotaGerada = await prisma.fiscal_notas.findUnique({
            where: { id: resultado.nota_id }
        });

        const notaAtualizada = await prisma.notas_fiscais.update({
            where: { id_nota: notaLocal.id_nota },
            data: {
                numero_nota: resultado.numero || fiscalNotaGerada?.numero || 1,
                serie: 1,
                chave_acesso: resultado.chave_acesso || fiscalNotaGerada?.chave_acesso || null,
                status: resultado.status || 'AUTORIZADA',
                motivo_status: resultado.motivo_rejeicao || resultado.motivo || (resultado.status === 'AUTORIZADA' ? 'Autorizado o uso da NF-e' : 'Processado pela SEFAZ'),
                xml_gerado: fiscalNotaGerada?.xml_autorizado || fiscalNotaGerada?.xml_assinado || fiscalNotaGerada?.xml_gerado || null,
                protocolo_sefaz: resultado.protocolo || fiscalNotaGerada?.protocolo_autorizacao || null,
                url_danfe: `/api/fiscal/notas/${resultado.nota_id}/pdf`
            },
            include: { itens: true }
        });

        return res.status(200).json({
            message: resultado.status === 'AUTORIZADA' ? 'Nota fiscal autorizada com sucesso!' : (resultado.motivo_rejeicao || 'Nota processada'),
            nota: notaAtualizada,
            fiscal_nota: resultado
        });
    } catch (error) {
        console.error('Erro ao emitir nota de saída:', error);
        return res.status(500).json({ message: error.message || 'Erro ao emitir nota para a SEFAZ.' });
    }
};

// ============================================================================
// 📥 POST /api/fiscal/entrada/importar (Lê arquivo XML de Fornecedor)
// Só lê e confere: nada é gravado aqui.
// ============================================================================
const tenantNumerico = (req) => {
    const t = Number(req.tenantId ?? req.user?.id_tenant ?? req.tenant_id);
    return Number.isInteger(t) && t > 0 ? t : null;
};

export const importarXmlEntrada = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'Nenhum arquivo XML enviado.' });
        }
        const tenantId = tenantNumerico(req);
        if (!tenantId) return res.status(400).json({ message: 'Loja não identificada. Entre de novo no painel.' });

        const xmlContent = req.file.buffer.toString('utf-8');
        const nota = lerXmlCompra(xmlContent);
        const { erros, avisos } = await conferirNotaCompra(prisma, tenantId, nota);

        // Fornecedor já cadastrado na loja?
        const fornecedorExistente = nota.fornecedor.cnpj
            ? await prisma.fornecedores.findFirst({
                where: { id_tenant: tenantId, documento: nota.fornecedor.cnpj },
                select: { id_fornecedor: true, nome_loja: true },
            })
            : null;

        const sugestoes = await sugerirVinculos(prisma, tenantId, nota);
        nota.itens = nota.itens.map((item, i) => ({ ...item, ...sugestoes[i] }));

        return res.status(200).json({
            ...nota,
            xml_gerado: xmlContent,
            fornecedor: { ...nota.fornecedor, id_fornecedor: fornecedorExistente?.id_fornecedor || null, ja_cadastrado: !!fornecedorExistente },
            erros,
            avisos,
            pode_lancar: erros.length === 0,
        });
    } catch (error) {
        console.error('Erro ao ler XML de entrada:', error);
        return res.status(400).json({ message: 'Não foi possível ler o XML: ' + error.message });
    }
};

// ============================================================================
// ✅ POST /api/fiscal/entrada/confirmar (Confirma entrada do XML e atualiza estoque)
// O XML é lido de novo aqui: a chave, o fornecedor e os valores vêm do XML,
// e do navegador só se aceita o vínculo item → produto e o fator de conversão.
// ============================================================================
export const confirmarXmlEntrada = async (req, res) => {
    try {
        const tenantId = tenantNumerico(req);
        if (!tenantId) return res.status(400).json({ message: 'Loja não identificada. Entre de novo no painel.' });

        const corpo = req.body || {};
        if (!corpo.xml_gerado || !Array.isArray(corpo.itens)) {
            return res.status(400).json({ message: 'Envie o XML e os itens da nota.' });
        }

        const nota = lerXmlCompra(corpo.xml_gerado);
        const { erros } = await conferirNotaCompra(prisma, tenantId, nota);
        if (erros.length) return res.status(400).json({ message: erros.join(' '), erros });

        if (corpo.itens.length !== nota.itens.length) {
            return res.status(400).json({ message: 'A lista de itens não corresponde ao XML. Leia o arquivo de novo.' });
        }

        // Vínculos vindos da tela: só produtos desta loja
        const vinculos = nota.itens.map((item, i) => {
            const enviado = corpo.itens[i] || {};
            const idProd = enviado.id_produto_vinculado ? Number(enviado.id_produto_vinculado) : null;
            const fator = Number(enviado.fator_conversao) > 0 ? Math.round(Number(enviado.fator_conversao) * 1000) / 1000 : 1;
            const cfop = /^[123]\d{3}$/.test(String(enviado.cfop || '')) ? String(enviado.cfop) : item.cfop;
            return { item, idProd, fator, cfop };
        });
        const idsVinculados = [...new Set(vinculos.map(v => v.idProd).filter(Boolean))];
        if (idsVinculados.length) {
            const daLoja = await prisma.produtos.findMany({
                where: { id_produto: { in: idsVinculados }, id_tenant: tenantId },
                select: { id_produto: true },
            });
            if (daLoja.length !== idsVinculados.length) {
                return res.status(400).json({ message: 'Um dos produtos escolhidos não pertence a esta loja.' });
            }
        }

        const dataEmissao = nota.data_emissao ? new Date(nota.data_emissao) : new Date();

        const resultado = await prisma.$transaction(async (tx) => {
            // Fornecedor: procura pelo CNPJ/CPF na loja; cria ou completa os dados que faltam
            let fornecedorId = null;
            const f = nota.fornecedor;
            if (f.cnpj) {
                const existente = await tx.fornecedores.findFirst({
                    where: { id_tenant: tenantId, documento: f.cnpj },
                });
                if (existente) {
                    const completar = {};
                    for (const campo of ['inscricao_estadual', 'uf', 'cidade', 'cep', 'endereco']) {
                        if (!existente[campo] && f[campo]) completar[campo] = f[campo];
                    }
                    if (!existente.contato_whats && f.telefone) completar.contato_whats = f.telefone.slice(0, 20);
                    if (Object.keys(completar).length) {
                        await tx.fornecedores.update({ where: { id_fornecedor: existente.id_fornecedor }, data: completar });
                    }
                    fornecedorId = existente.id_fornecedor;
                } else {
                    const novo = await tx.fornecedores.create({
                        data: {
                            id_tenant: tenantId,
                            nome_loja: f.nome_loja.slice(0, 255),
                            documento: f.cnpj,
                            responsavel: f.razao_social ? f.razao_social.slice(0, 100) : null,
                            inscricao_estadual: f.inscricao_estadual,
                            uf: f.uf,
                            cidade: f.cidade,
                            cep: f.cep,
                            endereco: f.endereco ? f.endereco.slice(0, 255) : null,
                            contato_whats: f.telefone ? f.telefone.slice(0, 20) : null,
                        },
                    });
                    fornecedorId = novo.id_fornecedor;
                }
            }

            for (const { item, idProd, fator } of vinculos) {
                if (!idProd) continue;

                // Lembra o vínculo deste item do fornecedor para as próximas notas
                const codigoItem = String(item.codigo || '').slice(0, 60);
                if (f.cnpj && codigoItem) {
                    const unCompra = String(item.unidade || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || null;
                    await tx.produto_fornecedor_vinculos.upsert({
                        where: { id_tenant_cnpj_fornecedor_codigo_fornecedor: { id_tenant: tenantId, cnpj_fornecedor: f.cnpj, codigo_fornecedor: codigoItem } },
                        create: { id_tenant: tenantId, id_produto: idProd, cnpj_fornecedor: f.cnpj, codigo_fornecedor: codigoItem, ean: item.ean || null, unidade_compra: unCompra, fator },
                        update: { id_produto: idProd, ean: item.ean || null, unidade_compra: unCompra, fator },
                    });
                    // Produto sem embalagem de compra configurada: aprende com esta nota
                    if (fator !== 1 && unCompra) {
                        await tx.produtos.updateMany({
                            where: { id_produto: idProd, id_tenant: tenantId, unidade_compra: null },
                            data: { unidade_compra: unCompra, fator_compra: fator },
                        });
                    }
                }
                // Estoque aceita 3 casas decimais (venda em KG, L, M)
                const entradaReal = Math.round(item.quantidade * fator * 1000) / 1000;
                const custoUnReal = item.valor_unitario / fator;

                const prodAtualizado = await tx.produtos.update({
                    where: { id_produto: idProd },
                    data: {
                        estoque: { increment: entradaReal },
                        preco_custo: custoUnReal,
                        ...(item.ncm ? { ncm: String(item.ncm).replace(/\D/g, '') } : {}),
                        ...(fornecedorId ? { id_fornecedor: fornecedorId } : {}),
                    },
                });

                await tx.movimentacaoEstoque.create({
                    data: {
                        id_produto: idProd,
                        quantidade: entradaReal,
                        tipo: 'ENTRADA',
                        saldo_momento: prodAtualizado.estoque,
                        motivo: `Entrada XML Nota #${nota.numero_nota || 'S/N'}`,
                        origem_destino: `${f.nome_loja || 'Fornecedor XML'} · custo un. R$ ${custoUnReal.toFixed(2)}`.slice(0, 255),
                    },
                });
            }

            return tx.notas_fiscais.create({
                data: {
                    id_tenant: tenantId,
                    id_fornecedor: fornecedorId,
                    tipo_operacao: 'ENTRADA',
                    tipo_nota: 'NFE',
                    numero_nota: nota.numero_nota || 0,
                    serie: nota.serie,
                    chave_acesso: nota.chave_acesso,
                    status: 'AUTORIZADA',
                    motivo_status: `Nota de compra importada via XML${nota.ambiente === '2' ? ' (homologação)' : ''}`,
                    protocolo_sefaz: nota.protocolo,
                    xml_gerado: corpo.xml_gerado,
                    valor_produtos: nota.valor_produtos,
                    valor_total: nota.valor_total,
                    data_emissao: Number.isNaN(dataEmissao.getTime()) ? new Date() : dataEmissao,
                    itens: {
                        create: vinculos.map(({ item, idProd, cfop }) => ({
                            id_produto: idProd,
                            nome_produto: item.nome || 'Item XML',
                            quantidade: item.quantidade,
                            valor_unitario: item.valor_unitario,
                            valor_total: item.valor_total,
                            cfop,
                            ncm: item.ncm || '00000000',
                            cest: item.cest || null,
                        })),
                    },
                },
            });
        });

        return res.status(200).json({
            message: 'Nota de compra lançada e estoque atualizado.',
            nota: { id_nota: resultado.id_nota, numero_nota: resultado.numero_nota, id_fornecedor: resultado.id_fornecedor },
        });
    } catch (error) {
        if (error.code === 'P2002') {
            return res.status(409).json({ message: 'Esta nota já foi lançada antes.' });
        }
        console.error('Erro ao confirmar XML de entrada:', error);
        return res.status(500).json({ message: 'Erro ao salvar a nota: ' + error.message });
    }
};
