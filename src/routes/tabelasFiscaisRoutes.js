import express from 'express';
import prisma from '../config/prisma.js';
import { protect } from '../middlewares/authMiddleware.js';
import { injectFiscalTenant } from '../modules/fiscal/shared/tenantHelper.js';
import { tabelasRouter } from '../modules/fiscal/tabelas-fiscais/tabelas.routes.js';
import { regrasRouter } from '../modules/fiscal/regras-tributarias/regras.routes.js';
import * as rtcDadosAbertos from '../modules/fiscal/rtc/rtcDadosAbertos.js';
import * as rtcClient from '../modules/fiscal/rtc/rtcClient.js';
import {
    cleanDigits,
    diagnosticarProduto,
    montarRecomendacaoFiscal
} from '../modules/fiscal/ia/productFiscalClassifier.js';

const router = express.Router();

router.use(protect, injectFiscalTenant);

// ============================================================================
// ROTAS PROXY: DADOS ABERTOS DA CALCULADORA RTC (Serpro / Receita Federal)
// Nunca lançam HTTP 500; em caso de falha/timeout retornam HTTP 200 com { ok: false, items: [] }
// ============================================================================

// GET /api/tabelas-fiscais/rtc/versao
router.get('/rtc/versao', async (req, res) => {
    try {
        const result = await rtcClient.versao();
        return res.status(200).json(result);
    } catch (err) {
        return res.status(200).json({ ok: false, erro: err.message });
    }
});

// POST /api/tabelas-fiscais/rtc/simular
router.post('/rtc/simular', async (req, res) => {
    try {
        const { ncm, nbs, cst, cClassTrib, valor, quantidade, uf, municipio } = req.body || {};

        let ufDef = uf;
        let municipioDef = municipio;

        // Se não fornecido, busca do primeiro estabelecimento do tenant
        if (!ufDef || !municipioDef) {
            try {
                const estab = await prisma.fiscal_estabelecimentos.findFirst({
                    where: { tenant_id: req.tenantId },
                    select: { uf: true, codigo_municipio_ibge: true }
                });
                if (estab) {
                    if (!ufDef && estab.uf) ufDef = estab.uf;
                    if (!municipioDef && estab.codigo_municipio_ibge) municipioDef = estab.codigo_municipio_ibge;
                }
            } catch (errDb) {
                // Silencioso
            }
        }

        // Padrão fallback Manaus/AM (IBGE 1302603)
        ufDef = (ufDef || 'AM').trim().toUpperCase();
        municipioDef = parseInt(municipioDef || '1302603', 10);

        const valorNum = parseFloat(String(valor || '100').replace(',', '.')) || 100;
        const qtdNum = parseFloat(String(quantidade || '1').replace(',', '.')) || 1;
        const cstStr = String(cst || '000').padStart(3, '0');
        const cClassStr = String(cClassTrib || '000001');

        const dataIso = new Date().toISOString().split('T')[0];
        const dhFatoGerador = `${dataIso}T12:00:00-03:00`;
        const ano = parseInt(dataIso.split('-')[0], 10);

        const item = {
            numero: 1,
            cst: cstStr,
            cClassTrib: cClassStr,
            baseCalculo: valorNum,
            quantidade: qtdNum,
            unidade: 'UN'
        };

        if (nbs) {
            item.nbs = String(nbs).replace(/\D/g, '');
        } else {
            item.ncm = String(ncm || '22021000').replace(/\D/g, '');
        }

        if (ano >= 2027) {
            item.aliquotasNominais = {
                cbs: 8.8,
                ibsEstadual: 0.05,
                ibsMunicipal: 0.05
            };
        }

        const operacao = {
            id: `simulacao-${Date.now()}`,
            versao: '1.0.0',
            dhFatoGerador,
            municipio: municipioDef,
            uf: ufDef,
            itens: [item]
        };

        const resRtc = await rtcClient.calcularObservabilidade(operacao);

        if (!resRtc.ok || !resRtc.data) {
            return res.status(200).json({
                ok: false,
                ibs: 0,
                cbs: 0,
                is: 0,
                total: 0,
                aliquotas: { ibs: 0, cbs: 0, is: 0, total: 0 },
                erro: resRtc.mensagem || resRtc.motivo || 'Calculadora fiscal indisponível'
            });
        }

        const dataRtc = resRtc.data;
        const objItem = dataRtc.objetos?.[0] || {};
        const gIBSCBS = objItem.tribCalc?.IBSCBS?.gIBSCBS || {};
        const gIS = objItem.tribCalc?.IS || {};
        const totalTot = dataRtc.total?.tribCalc || {};

        const ibsVal = parseFloat(totalTot.IBSCBSTot?.gIBS?.vIBS || gIBSCBS.vIBS || 0);
        const cbsVal = parseFloat(totalTot.IBSCBSTot?.gCBS?.vCBS || gIBSCBS.gCBS?.vCBS || 0);
        const isVal = parseFloat(totalTot.ISTot?.vIS || gIS.vIS || 0);
        const totalVal = Math.round((ibsVal + cbsVal + isVal) * 100) / 100;

        const pIbsUf = parseFloat(gIBSCBS.gIBSUF?.pIBSUF || 0);
        const pIbsMun = parseFloat(gIBSCBS.gIBSMun?.pIBSMun || 0);
        const pCbs = parseFloat(gIBSCBS.gCBS?.pCBS || 0);
        const pIs = parseFloat(gIS.pIS || 0);
        const pTotal = Math.round((pIbsUf + pIbsMun + pCbs + pIs) * 100) / 100;

        return res.status(200).json({
            ok: true,
            baseCalculo: valorNum,
            uf: ufDef,
            municipio: municipioDef,
            ibs: ibsVal,
            cbs: cbsVal,
            is: isVal,
            total: totalVal,
            aliquotas: {
                ibs: Math.round((pIbsUf + pIbsMun) * 100) / 100,
                ibsUf: pIbsUf,
                ibsMun: pIbsMun,
                cbs: pCbs,
                is: pIs,
                total: pTotal
            },
            memoria: dataRtc,
            explicacao: {
                ibsUf: gIBSCBS.gIBSUF?.memoriaCalculo || null,
                ibsMun: gIBSCBS.gIBSMun?.memoriaCalculo || null,
                cbs: gIBSCBS.gCBS?.memoriaCalculo || null
            }
        });
    } catch (err) {
        return res.status(200).json({
            ok: false,
            ibs: 0,
            cbs: 0,
            is: 0,
            total: 0,
            aliquotas: { ibs: 0, cbs: 0, is: 0, total: 0 },
            erro: err.message
        });
    }
});

// GET /api/tabelas-fiscais/rtc/cst-ibs
router.get('/rtc/cst-ibs', async (req, res) => {
    try {
        const data = req.query.data || undefined;
        const siglaDfe = req.query.siglaDfe || 'NFE';
        const result = await rtcDadosAbertos.listarCstIbsCbs(data, siglaDfe);
        return res.status(200).json(result);
    } catch (err) {
        return res.status(200).json({ ok: false, items: [], erro: err.message });
    }
});

// GET /api/tabelas-fiscais/rtc/classtrib?cst=...
router.get('/rtc/classtrib', async (req, res) => {
    try {
        const { cst, data } = req.query;
        if (!cst) {
            return res.status(200).json({ ok: false, items: [], mensagem: 'Parâmetro cst é obrigatório' });
        }
        const result = await rtcDadosAbertos.listarClassTribPorCst(cst, data);
        return res.status(200).json(result);
    } catch (err) {
        return res.status(200).json({ ok: false, items: [], erro: err.message });
    }
});

// GET /api/tabelas-fiscais/rtc/classtrib/:cClassTrib
router.get('/rtc/classtrib/:cClassTrib', async (req, res) => {
    try {
        const { cClassTrib } = req.params;
        const { data } = req.query;
        const result = await rtcDadosAbertos.validarClassTrib(cClassTrib, data);
        return res.status(200).json(result);
    } catch (err) {
        return res.status(200).json({ ok: false, data: null, erro: err.message });
    }
});

// GET /api/tabelas-fiscais/rtc/nbs?cClassTrib=...
router.get('/rtc/nbs', async (req, res) => {
    try {
        const { cClassTrib, data } = req.query;
        if (!cClassTrib) {
            return res.status(200).json({ ok: false, items: [], mensagem: 'Parâmetro cClassTrib é obrigatório' });
        }
        const result = await rtcDadosAbertos.listarNbsAplicaveis(cClassTrib, data);
        return res.status(200).json(result);
    } catch (err) {
        return res.status(200).json({ ok: false, items: [], erro: err.message });
    }
});

// GET /api/tabelas-fiscais/rtc/ncm/validar?ncm=...
router.get('/rtc/ncm/validar', async (req, res) => {
    try {
        const { ncm, data } = req.query;
        const result = await rtcDadosAbertos.validarNcm(ncm, data);
        return res.status(200).json(result);
    } catch (err) {
        return res.status(200).json({ ok: false, valido: null, erro: err.message });
    }
});

// GET /api/tabelas-fiscais/rtc/imposto-seletivo
router.get('/rtc/imposto-seletivo', async (req, res) => {
    try {
        const { data } = req.query;
        const [resCst, resClassTrib] = await Promise.all([
            rtcDadosAbertos.listarCstIS(data),
            rtcDadosAbertos.listarClassTribIS(data)
        ]);
        return res.status(200).json({
            ok: true,
            cst: resCst.items || [],
            classTrib: resClassTrib.items || []
        });
    } catch (err) {
        return res.status(200).json({ ok: false, cst: [], classTrib: [], erro: err.message });
    }
});

// ============================================================================
// ✨ PREENCHIMENTO INTELIGENTE POR I.A (Identificação Tributária — SEFAZ & RTC)
// POST /api/tabelas-fiscais/ia/preencher
// ============================================================================
router.post('/ia/preencher', async (req, res) => {
    try {
        const tenantStr = String(req.tenantId);
        const tenantNum = Number(req.tenantId);
        const body = req.body || {};

        if (!body.nome && !body.ncm) {
            return res.status(400).json({
                ok: false,
                message: 'Preencha pelo menos o Nome do Produto (ou NCM) antes de usar o Preencher I.A.'
            });
        }

        // 1. Contexto fiscal da empresa emitente (CRT, UF, Município IBGE)
        let empresa = {
            razao_social: '',
            crt: 'SIMPLES_NACIONAL',
            uf: 'AM',
            municipio: 'Manaus',
            codigo_municipio_ibge: '1302603'
        };
        try {
            const estab = await prisma.fiscal_estabelecimentos.findFirst({
                where: { tenant_id: tenantStr },
                include: { empresa: true }
            });
            if (estab) {
                empresa = {
                    razao_social: estab.empresa?.razao_social || estab.nome || '',
                    crt: estab.empresa?.crt || 'SIMPLES_NACIONAL',
                    uf: estab.uf || estab.empresa?.uf || 'AM',
                    municipio: estab.municipio || estab.empresa?.municipio || 'Manaus',
                    codigo_municipio_ibge: estab.codigo_municipio_ibge || estab.empresa?.codigo_municipio_ibge || '1302603'
                };
            }
        } catch (_) {}

        // 2. Resolve nome da categoria se o cliente selecionou id_categoria
        let categoriaNome = body.categoria_nome || '';
        const idCategoriaNum = body.id_categoria ? Number(body.id_categoria) : null;
        if (!categoriaNome && idCategoriaNum) {
            try {
                const cat = await prisma.categorias.findFirst({
                    where: { id_categoria: idCategoriaNum, id_tenant: tenantNum },
                    select: { nome: true }
                });
                if (cat?.nome) categoriaNome = cat.nome;
            } catch (_) {}
        }

        const produtoInput = {
            id_produto: body.id_produto ? Number(body.id_produto) : null,
            nome: String(body.nome || '').trim(),
            descricao: String(body.descricao || '').trim(),
            categoria_nome: categoriaNome,
            tipo_produto: String(body.tipo_produto || 'FINAL').toUpperCase(),
            preco: Number(String(body.preco || '100').replace(',', '.')) || 100,
            origem: body.origem,
            ncm: body.ncm || '',
            cest: body.cest || '',
            cfop_padrao: body.cfop_padrao || '',
            cst_csosn_padrao: body.cst_csosn_padrao || body.cst_icms || '',
            cClassTrib: body.cClassTrib || '',
            aliq_iss: body.aliq_iss || 0,
            nbs: body.nbs || ''
        };

        // 3. Produto similar já configurado na mesma categoria do tenant
        let similarTenant = null;
        if (idCategoriaNum) {
            try {
                similarTenant = await prisma.produtos.findFirst({
                    where: {
                        id_tenant: tenantNum,
                        id_categoria: idCategoriaNum,
                        ...(produtoInput.id_produto ? { id_produto: { not: produtoInput.id_produto } } : {}),
                        ncm: { not: null },
                        cfop_padrao: { startsWith: '5' },
                        cst_icms: { not: null }
                    },
                    orderBy: { atualizado_em: 'desc' },
                    select: { id_produto: true, nome: true, ncm: true, cest: true, cfop_padrao: true, cst_icms: true, cClassTrib: true }
                });
            } catch (_) {}
        }

        // 4. Carrega regras fiscais do tenant
        const carregarRegras = async (ncmAlvo) => {
            const n = cleanDigits(ncmAlvo);
            const [icms, ipi, pis, ibsEsp, ibsPad] = await Promise.all([
                n ? prisma.fiscal_regras_icms.findFirst({ where: { tenant_id: tenantStr, ncm: n }, orderBy: { created_at: 'desc' } }).catch(() => null) : null,
                n ? prisma.fiscal_regras_ipi.findFirst({ where: { tenant_id: tenantStr, ncm: n }, orderBy: { created_at: 'desc' } }).catch(() => null) : null,
                n ? prisma.fiscal_regras_pis_cofins.findFirst({ where: { tenant_id: tenantStr, ncm: n }, orderBy: { created_at: 'desc' } }).catch(() => null) : null,
                n ? prisma.fiscal_regras_ibs_cbs.findFirst({ where: { tenant_id: tenantStr, ncm: n }, orderBy: { created_at: 'desc' } }).catch(() => null) : null,
                prisma.fiscal_regras_ibs_cbs.findFirst({
                    where: { tenant_id: tenantStr, OR: [{ ncm: null }, { ncm: '' }] },
                    orderBy: { created_at: 'desc' }
                }).catch(() => null)
            ]);
            return { icms, ipi, pis, ibsEspecifica: ibsEsp, ibsPadrao: ibsPad };
        };

        const diagnosticoAtual = diagnosticarProduto(produtoInput, empresa);
        let regrasTenant = await carregarRegras(produtoInput.ncm);
        let rec = montarRecomendacaoFiscal({ produto: produtoInput, empresa, regrasTenant, similarTenant });

        if (rec.campos.ncm && rec.campos.ncm !== cleanDigits(produtoInput.ncm)) {
            const regrasInferido = await carregarRegras(rec.campos.ncm);
            if (regrasInferido.icms || regrasInferido.pis || regrasInferido.ipi || regrasInferido.ibsEspecifica) {
                regrasTenant = regrasInferido;
                rec = montarRecomendacaoFiscal({ produto: produtoInput, empresa, regrasTenant, similarTenant });
            }
        }

        // 5. Validação e simulação ao vivo na Calculadora Oficial RTC (Receita Federal)
        const rtcInfo = { disponivel: false, ncmValido: null, simulacaoOk: false, aliquotas: null };
        try {
            if (rec.campos.ncm && cleanDigits(rec.campos.ncm).length === 8) {
                const vNcm = await rtcDadosAbertos.validarNcm(rec.campos.ncm);
                if (vNcm?.ok) {
                    rtcInfo.disponivel = true;
                    rtcInfo.ncmValido = Boolean(vNcm.valido);
                }
            }
            if (rec.campos.ncm || rec.campos.nbs) {
                const dataIso = new Date().toISOString().split('T')[0];
                const itemRtc = {
                    numero: 1,
                    cst: String(rec.campos.cst_ibs_cbs || '000').padStart(3, '0'),
                    cClassTrib: String(rec.campos.cClassTrib || '000001'),
                    baseCalculo: produtoInput.preco > 0 ? produtoInput.preco : 100,
                    quantidade: 1,
                    unidade: 'UN'
                };
                if (rec.campos.nbs) itemRtc.nbs = cleanDigits(rec.campos.nbs);
                else itemRtc.ncm = cleanDigits(rec.campos.ncm);

                const resSim = await rtcClient.calcularObservabilidade({
                    id: `ia-preencher-${Date.now()}`,
                    versao: '1.0.0',
                    dhFatoGerador: `${dataIso}T12:00:00-03:00`,
                    municipio: parseInt(empresa.codigo_municipio_ibge || '1302603', 10),
                    uf: (empresa.uf || 'AM').toUpperCase(),
                    itens: [itemRtc]
                });
                if (resSim?.ok && resSim.data) {
                    const obj0 = resSim.data.objetos?.[0] || {};
                    const gIBSCBS = obj0.tribCalc?.IBSCBS?.gIBSCBS || {};
                    const pIbsUf = parseFloat(gIBSCBS.gIBSUF?.pIBSUF || 0);
                    const pIbsMun = parseFloat(gIBSCBS.gIBSMun?.pIBSMun || 0);
                    const pCbs = parseFloat(gIBSCBS.gCBS?.pCBS || 0);
                    rtcInfo.disponivel = true;
                    rtcInfo.simulacaoOk = true;
                    rtcInfo.aliquotas = {
                        ibs: Math.round((pIbsUf + pIbsMun) * 100) / 100,
                        cbs: pCbs
                    };
                    rec = montarRecomendacaoFiscal({ produto: produtoInput, empresa, regrasTenant, similarTenant, rtcValidacao: rtcInfo });
                }
            }
        } catch (_) {}

        // 6. Garante NCM, CEST e CFOP nas tabelas auxiliares do tenant para o autocomplete do Admin exibir descrição
        try {
            if (rec.campos.ncm && cleanDigits(rec.campos.ncm).length === 8) {
                await prisma.fiscal_ncms.upsert({
                    where: { tenant_id_codigo: { tenant_id: tenantStr, codigo: rec.campos.ncm } },
                    update: {},
                    create: { tenant_id: tenantStr, codigo: rec.campos.ncm, descricao: rec.ncm_descricao || `NCM ${rec.campos.ncm}` }
                });
            }
            if (rec.campos.cest && cleanDigits(rec.campos.cest).length >= 7) {
                await prisma.fiscal_cests.upsert({
                    where: { tenant_id_codigo: { tenant_id: tenantStr, codigo: rec.campos.cest } },
                    update: {},
                    create: { tenant_id: tenantStr, codigo: rec.campos.cest, descricao: rec.cest_descricao || `CEST ${rec.campos.cest}` }
                });
            }
            if (rec.campos.cfop_padrao && cleanDigits(rec.campos.cfop_padrao).length === 4) {
                const descCfop = {
                    '5102': 'Venda de mercadoria adquirida ou recebida de terceiros',
                    '5405': 'Venda de mercadoria sujeita a substituição tributária',
                    '5101': 'Venda de produção do estabelecimento'
                };
                await prisma.fiscal_cfops.upsert({
                    where: { tenant_id_codigo: { tenant_id: tenantStr, codigo: rec.campos.cfop_padrao } },
                    update: {},
                    create: {
                        tenant_id: tenantStr,
                        codigo: rec.campos.cfop_padrao,
                        descricao: descCfop[rec.campos.cfop_padrao] || `CFOP ${rec.campos.cfop_padrao} - Saída Interna`,
                        tipo_operacao: 'SAIDA',
                        aplicacao: 'INTERNA'
                    }
                });
            }
        } catch (_) {}

        return res.status(200).json({
            ok: true,
            form_payload: rec.campos,
            confianca: rec.confianca,
            fonte: rec.fonte,
            ncm_descricao: rec.ncm_descricao,
            cest_descricao: rec.cest_descricao,
            empresa: {
                razao_social: empresa.razao_social,
                crt: empresa.crt,
                uf: empresa.uf
            },
            diagnostico_atual: diagnosticoAtual,
            justificativas: rec.justificativas,
            rtc: rtcInfo
        });
    } catch (err) {
        return res.status(500).json({ ok: false, message: 'Erro ao classificar tributação com I.A: ' + err.message });
    }
});

// /api/tabelas-fiscais/sugerir?ncm=... -> redireciona para /sugerir do regrasRouter
router.get('/sugerir', (req, res, next) => {
    req.url = '/sugerir' + (req.url.includes('?') ? req.url.substring(req.url.indexOf('?')) : '');
    regrasRouter(req, res, next);
});

// /api/tabelas-fiscais/regras/:tipo (GET, POST, PUT, DELETE)
router.use('/regras', regrasRouter);

// /api/tabelas-fiscais/:tabela (cfop, ncm, cest, cst, csosn, origem, class-trib-ibs, etc.)
router.use('/', tabelasRouter);

export default router;