import {
    obterStatusSmartPos,
    listarMaquininhasPoint,
    alterarModoMaquininhaPoint,
    vincularMaquininhaCaixa,
    criarCobrancaSmartPos,
    listarTransacoesPos,
    consultarEAtualizarTransacaoPos,
    cancelarCobrancaPos,
    simularDecisaoPos
} from '../../services/gateways/mercadoPagoPointService.js';

export const getSmartPosStatus = async (req, res) => {
    try {
        const status = await obterStatusSmartPos(req.tenantId);
        return res.json({ success: true, ...status });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
};

export const getSmartPosDevices = async (req, res) => {
    try {
        const result = await listarMaquininhasPoint(req.tenantId);
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
};

export const setSmartPosDeviceMode = async (req, res) => {
    try {
        const { deviceId } = req.params;
        const { operating_mode } = req.body || {};
        const result = await alterarModoMaquininhaPoint(req.tenantId, deviceId, operating_mode || 'PDV');
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(err.status || 400).json({ success: false, error: err.message });
    }
};

export const bindSmartPosDeviceToCaixa = async (req, res) => {
    try {
        const { caixa_id, device_id, provider } = req.body || {};
        if (!caixa_id) {
            return res.status(400).json({ success: false, error: 'caixa_id é obrigatório.' });
        }
        const result = await vincularMaquininhaCaixa(req.tenantId, caixa_id, device_id, provider || 'MERCADOPAGO');
        return res.json(result);
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
};

export const createSmartPosCharge = async (req, res) => {
    try {
        const { caixa_id, caixa_nome, device_id, amount, method, installments, description, payer, origem } = req.body || {};
        const io = req.app?.get('io') || global.io;
        const tokenCaixaHeader = req.headers['x-token-caixa'] || req.headers['x-token-dispositivo'] || null;

        const tx = await criarCobrancaSmartPos({
            id_tenant: req.tenantId,
            caixaId: caixa_id || tokenCaixaHeader,
            caixaNome: caixa_nome || req.user?.nome_completo || 'PDV',
            deviceId: device_id || null,
            amount,
            method,
            installments: installments || 1,
            description,
            payer: payer || {},
            origem: origem || (tokenCaixaHeader ? 'AZUN_SERVICE' : 'WEBPDV'),
            io
        });

        return res.status(201).json({ success: true, transaction: tx });
    } catch (err) {
        return res.status(err.status || 400).json({ success: false, error: err.message });
    }
};

export const listSmartPosTransactions = async (req, res) => {
    try {
        const limit = Number(req.query.limit || 40);
        const transactions = await listarTransacoesPos(req.tenantId, limit);
        return res.json({ success: true, transactions });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
};

export const getSmartPosTransactionStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const io = req.app?.get('io') || global.io;
        const tx = await consultarEAtualizarTransacaoPos(req.tenantId, id, io);
        return res.json({ success: true, transaction: tx });
    } catch (err) {
        return res.status(err.status || 404).json({ success: false, error: err.message });
    }
};

export const cancelSmartPosCharge = async (req, res) => {
    try {
        const { id } = req.params;
        const io = req.app?.get('io') || global.io;
        const tx = await cancelarCobrancaPos(req.tenantId, id, io);
        return res.json({ success: true, transaction: tx });
    } catch (err) {
        return res.status(err.status || 400).json({ success: false, error: err.message });
    }
};

export const simulateSmartPosDecision = async (req, res) => {
    try {
        const { id } = req.params;
        const io = req.app?.get('io') || global.io;
        const tx = await simularDecisaoPos(req.tenantId, id, req.body || {}, io);
        return res.json({ success: true, transaction: tx });
    } catch (err) {
        return res.status(err.status || 400).json({ success: false, error: err.message });
    }
};
