import express from 'express';
import prisma from '../config/prisma.js';
import { protect } from '../middlewares/authMiddleware.js';
import { injectFiscalTenant } from '../modules/fiscal/shared/tenantHelper.js';
import { tabelasRouter } from '../modules/fiscal/tabelas-fiscais/tabelas.routes.js';
import { regrasRouter } from '../modules/fiscal/regras-tributarias/regras.routes.js';
import * as rtcDadosAbertos from '../modules/fiscal/rtc/rtcDadosAbertos.js';
import * as rtcClient from '../modules/fiscal/rtc/rtcClient.js';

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