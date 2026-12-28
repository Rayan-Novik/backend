import crypto from 'crypto';
import sharedPrisma from '../../config/prisma.js';
import ConfiguracaoModel from '../../models/configuracaoModel.js';
import { registrarEntradaFinanceira } from '../financialService.js';
import { renovarTokenMercadoPago } from '../../controllers/webhooks/oauthWebhooks.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)
const MP_API_BASE = 'https://api.mercadopago.com';
let tabelaGarantida = false;

/**
 * Garante a tabela pdv_pos_transacoes e colunas opcionais de vínculo POS em pdv_caixas
 * sem quebrar o schema Prisma existente.
 */
export async function garantirTabelaPosTransacoes() {
    if (tabelaGarantida) return;
    try {
        await prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS pdv_pos_transacoes (
                id VARCHAR(64) NOT NULL PRIMARY KEY,
                id_tenant INT NOT NULL,
                caixa_id VARCHAR(64) NULL,
                caixa_nome VARCHAR(120) NULL,
                origem VARCHAR(32) DEFAULT 'AZUN_SERVICE',
                provider VARCHAR(32) NOT NULL DEFAULT 'MERCADOPAGO',
                channel VARCHAR(32) NOT NULL DEFAULT 'GATEWAY_PIX',
                device_id VARCHAR(120) NULL,
                method VARCHAR(32) NOT NULL,
                amount DECIMAL(12,2) NOT NULL,
                installments INT NOT NULL DEFAULT 1,
                description VARCHAR(255) NULL,
                status VARCHAR(32) NOT NULL DEFAULT 'WAITING_PAYMENT',
                status_detail VARCHAR(255) NULL,
                gateway_payment_id VARCHAR(120) NULL,
                point_intent_id VARCHAR(120) NULL,
                qr_code TEXT NULL,
                qr_code_base64 LONGTEXT NULL,
                ticket_url VARCHAR(500) NULL,
                authorization_code VARCHAR(80) NULL,
                brand VARCHAR(64) NULL,
                fee_amount DECIMAL(12,2) NULL,
                net_amount DECIMAL(12,2) NULL,
                fiscal_json TEXT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_pos_tenant (id_tenant),
                INDEX idx_pos_gateway_id (gateway_payment_id),
                INDEX idx_pos_intent_id (point_intent_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);

        // Coluna opcional para vincular uma maquininha Point a cada caixa
        await prisma.$executeRawUnsafe(
            `ALTER TABLE pdv_caixas ADD COLUMN pos_device_id VARCHAR(120) NULL;`
        ).catch(() => {});
        await prisma.$executeRawUnsafe(
            `ALTER TABLE pdv_caixas ADD COLUMN pos_provider VARCHAR(40) NULL DEFAULT 'MERCADOPAGO';`
        ).catch(() => {});

        tabelaGarantida = true;
    } catch (err) {
        console.warn('[SMART POS] Aviso ao garantir estrutura SQL:', err.message);
    }
}

export function mapFiscalData({ method, brand, authorizationCode }) {
    const tPagMap = {
        DINHEIRO: '01',
        CREDIT_CARD: '03',
        DEBIT_CARD: '04',
        PIX: '17'
    };
    const tBandMap = {
        visa: '01',
        debvisa: '01',
        master: '02',
        mastercard: '02',
        debmaster: '02',
        amex: '03',
        elo: '06',
        debelo: '06',
        hipercard: '07'
    };
    const cleanBrand = String(brand || '').toLowerCase();
    const isCard = method === 'CREDIT_CARD' || method === 'DEBIT_CARD';

    return {
        tPag: tPagMap[method] || '99',
        tpIntegra: isCard || method === 'PIX' ? '1' : '2',
        CNPJ: '10573521000191', // Mercado Pago Instituição de Pagamento Ltda
        tBand: isCard ? (tBandMap[cleanBrand] || '99') : null,
        cAut: authorizationCode || null
    };
}

export function normalizePosMethod(raw) {
    const m = String(raw || '').toUpperCase().replace(/[^A-Z_]/g, '');
    if (m === 'PIX') return 'PIX';
    if (['DEBITO', 'DEBIT', 'DEBITCARD', 'DEBIT_CARD'].includes(m)) return 'DEBIT_CARD';
    if (['CREDITO', 'CREDIT', 'CREDITCARD', 'CREDIT_CARD'].includes(m)) return 'CREDIT_CARD';
    if (['DINHEIRO', 'CASH'].includes(m)) return 'DINHEIRO';
    return m;
}

function normalizeMpPaymentStatus(mpStatus) {
    const s = String(mpStatus || '').toLowerCase();
    if (s === 'approved') return 'APPROVED';
    if (s === 'rejected') return 'REJECTED';
    if (s === 'cancelled' || s === 'refunded' || s === 'charged_back') return 'CANCELLED';
    if (s === 'in_process') return 'PROCESSING';
    return 'WAITING_PAYMENT';
}

function extractFeeAmount(payment) {
    if (!payment || !Array.isArray(payment.fee_details)) return 0;
    return Number(
        payment.fee_details.reduce((acc, f) => acc + Number(f.amount || 0), 0).toFixed(2)
    );
}

async function getMpTokenForTenant(id_tenant) {
    const token = await ConfiguracaoModel.get('MERCADOPAGO_ACCESS_TOKEN', Number(id_tenant));
    if (!token || !String(token).trim()) {
        throw new Error('Mercado Pago não está conectado em /settings/gateways para esta loja.');
    }
    return String(token).trim();
}

async function getWebhookNotificationUrl(id_tenant) {
    const customUrl = await ConfiguracaoModel.get('BACKEND_URL', Number(id_tenant)).catch(() => null);
    const base = (customUrl && !customUrl.includes('localhost') && !customUrl.includes('127.0.0.1'))
        ? customUrl.trim().replace(/\/$/, '')
        : 'https://backcore.azun.com.br';
    return `${base}/api/webhooks/mercadopago`;
}

async function mpApiFetch(id_tenant, method, endpoint, body = null, extraHeaders = {}, isRetry = false) {
    const token = await getMpTokenForTenant(id_tenant);
    const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...extraHeaders
    };
    const opts = { method, headers };
    if (body !== null && method !== 'GET' && method !== 'DELETE') {
        opts.body = JSON.stringify(body);
    }

    const resp = await fetch(`${MP_API_BASE}${endpoint}`, opts);
    const raw = await resp.text();
    let parsed = {};
    try {
        parsed = raw ? JSON.parse(raw) : {};
    } catch (_) {
        parsed = { raw };
    }

    // Se o token OAuth expirou (401), tenta renovar automaticamente usando o MERCADOPAGO_REFRESH_TOKEN
    if (resp.status === 401 && !isRetry) {
        const renovado = await renovarTokenMercadoPago(Number(id_tenant)).catch(() => false);
        if (renovado) {
            return await mpApiFetch(id_tenant, method, endpoint, body, extraHeaders, true);
        }
    }

    if (!resp.ok) {
        const msg = parsed?.message || parsed?.error || (Array.isArray(parsed?.cause) && parsed.cause[0]?.description) || `HTTP ${resp.status}`;
        const err = new Error(`Mercado Pago (${resp.status}): ${msg}`);
        err.status = resp.status;
        err.details = parsed;
        throw err;
    }
    return parsed;
}

function serializeTxRow(row) {
    if (!row) return null;
    let fiscal = null;
    if (row.fiscal_json) {
        try { fiscal = JSON.parse(row.fiscal_json); } catch (_) {}
    }
    return {
        id: row.id,
        id_tenant: Number(row.id_tenant),
        caixa_id: row.caixa_id,
        caixa_nome: row.caixa_nome,
        origem: row.origem,
        provider: row.provider,
        channel: row.channel,
        device_id: row.device_id,
        method: row.method,
        amount: Number(row.amount || 0),
        installments: Number(row.installments || 1),
        description: row.description,
        status: row.status,
        status_detail: row.status_detail,
        gateway_payment_id: row.gateway_payment_id,
        point_intent_id: row.point_intent_id,
        pix_data: row.qr_code ? {
            qr_code: row.qr_code,
            qr_code_base64: row.qr_code_base64 || '',
            ticket_url: row.ticket_url || ''
        } : null,
        authorization_code: row.authorization_code,
        brand: row.brand,
        fee_amount: row.fee_amount !== null && row.fee_amount !== undefined ? Number(row.fee_amount) : null,
        net_amount: row.net_amount !== null && row.net_amount !== undefined ? Number(row.net_amount) : null,
        fiscal,
        created_at: row.created_at,
        updated_at: row.updated_at
    };
}

export function emitirEventoPos(io, tx) {
    const emitter = io || global.io;
    if (!emitter || !tx) return;
    emitter.emit('pos_pagamento_atualizado', tx);
    if (tx.status === 'APPROVED') {
        emitter.emit('pagamento_confirmado', {
            id_tenant: tx.id_tenant,
            transaction_id: tx.id,
            caixa_id: tx.caixa_id,
            method: tx.method,
            amount: tx.amount,
            authorization_code: tx.authorization_code
        });
    }
}

export async function obterStatusSmartPos(id_tenant) {
    await garantirTabelaPosTransacoes();
    const tenantNum = Number(id_tenant);
    const token = await ConfiguracaoModel.get('MERCADOPAGO_ACCESS_TOKEN', tenantNum).catch(() => null);
    const publicKey = await ConfiguracaoModel.get('MERCADOPAGO_PUBLIC_KEY', tenantNum).catch(() => null);
    const webhookUrl = await getWebhookNotificationUrl(tenantNum);

    let mpAccount = null;
    let mpConnected = false;
    let mpEnvironment = 'NOT_CONFIGURED';
    let mpError = null;

    if (token && String(token).trim()) {
        mpEnvironment = String(token).trim().startsWith('TEST-') ? 'SANDBOX_TEST' : 'PRODUCTION';
        try {
            const user = await mpApiFetch(tenantNum, 'GET', '/users/me');
            mpConnected = true;
            mpAccount = {
                id: user.id,
                nickname: user.nickname,
                email: user.email,
                first_name: user.first_name,
                last_name: user.last_name
            };
        } catch (err) {
            mpError = err.message;
        }
    }

    const caixas = await prisma.$queryRawUnsafe(
        `SELECT id, nome, numero_caixa, token_conexao, ativo, pos_device_id, pos_provider
         FROM pdv_caixas WHERE tenant_id = ? ORDER BY numero_caixa ASC`,
        String(tenantNum)
    ).catch(() => []);

    return {
        id_tenant: tenantNum,
        mercadopago_configured: Boolean(token && String(token).trim()),
        mercadopago_connected: mpConnected,
        mercadopago_environment: mpEnvironment,
        mercadopago_public_key_configured: Boolean(publicKey && String(publicKey).trim()),
        mercadopago_account: mpAccount,
        mercadopago_error: mpError,
        webhook_url: webhookUrl,
        caixas
    };
}

export async function listarMaquininhasPoint(id_tenant) {
    await garantirTabelaPosTransacoes();
    const tenantNum = Number(id_tenant);
    const mockDevices = [
        {
            id: 'MOCK_POINT_SMART_01',
            provider: 'MOCK_POINT',
            operating_mode: 'PDV',
            label: 'Point Smart Virtual #01 (Simulador Crédito/Débito)'
        }
    ];

    let mpDevices = [];
    let mpError = null;
    try {
        const data = await mpApiFetch(tenantNum, 'GET', '/point/integration-api/devices?limit=50&offset=0');
        const list = Array.isArray(data?.devices) ? data.devices : [];
        mpDevices = list.map(d => ({
            id: d.id,
            provider: 'MERCADOPAGO',
            pos_id: d.pos_id,
            store_id: d.store_id,
            external_pos_id: d.external_pos_id,
            operating_mode: d.operating_mode || 'STANDALONE',
            label: `${d.id} (${d.operating_mode || 'STANDALONE'})`
        }));
    } catch (err) {
        mpError = err.message;
    }

    return {
        mercadopago_devices: mpDevices,
        mercadopago_error: mpError,
        mock_devices: mockDevices
    };
}

export async function alterarModoMaquininhaPoint(id_tenant, deviceId, operatingMode = 'PDV') {
    const mode = String(operatingMode).toUpperCase() === 'STANDALONE' ? 'STANDALONE' : 'PDV';
    if (String(deviceId).startsWith('MOCK_')) {
        return { device_id: deviceId, operating_mode: mode };
    }
    const res = await mpApiFetch(
        Number(id_tenant),
        'PATCH',
        `/point/integration-api/devices/${encodeURIComponent(deviceId)}`,
        { operating_mode: mode }
    );
    return {
        device_id: deviceId,
        operating_mode: res.operating_mode || mode
    };
}

export async function vincularMaquininhaCaixa(id_tenant, caixaId, deviceId, provider = 'MERCADOPAGO') {
    await garantirTabelaPosTransacoes();
    await prisma.$executeRawUnsafe(
        `UPDATE pdv_caixas SET pos_device_id = ?, pos_provider = ? WHERE id = ? AND tenant_id = ?`,
        deviceId || null,
        provider || 'MERCADOPAGO',
        String(caixaId),
        String(id_tenant)
    );
    return { success: true, caixa_id: caixaId, pos_device_id: deviceId || null, pos_provider: provider || 'MERCADOPAGO' };
}

export async function criarCobrancaSmartPos({
    id_tenant,
    caixaId = null,
    caixaNome = 'PDV',
    deviceId = null,
    amount,
    method,
    installments = 1,
    description = 'Venda Azun PDV',
    payer = {},
    origem = 'AZUN_SERVICE',
    io = null
}) {
    await garantirTabelaPosTransacoes();
    const tenantNum = Number(id_tenant);
    const valor = Number(parseFloat(amount).toFixed(2));
    if (!valor || valor <= 0) {
        throw new Error('O valor da cobrança deve ser maior que zero.');
    }

    const normMethod = normalizePosMethod(method);
    const txId = `POS-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    // Resolve caixa e maquininha vinculada (se houver)
    let resolvedDeviceId = deviceId || null;
    let resolvedCaixaNome = caixaNome;
    if (caixaId) {
        const rows = await prisma.$queryRawUnsafe(
            `SELECT id, nome, pos_device_id FROM pdv_caixas WHERE (id = ? OR token_conexao = ?) AND tenant_id = ? LIMIT 1`,
            String(caixaId), String(caixaId), String(tenantNum)
        ).catch(() => []);
        if (rows && rows[0]) {
            resolvedCaixaNome = rows[0].nome || caixaNome;
            if (!resolvedDeviceId && rows[0].pos_device_id) {
                resolvedDeviceId = rows[0].pos_device_id;
            }
        }
    }

    const hasRealPointDevice = Boolean(resolvedDeviceId && !String(resolvedDeviceId).startsWith('MOCK_'));

    // 1. Dinheiro -> aprovação local imediata
    if (normMethod === 'DINHEIRO') {
        const fiscal = mapFiscalData({ method: 'DINHEIRO' });
        await prisma.$executeRawUnsafe(
            `INSERT INTO pdv_pos_transacoes
             (id, id_tenant, caixa_id, caixa_nome, origem, provider, channel, method, amount, installments, description, status, status_detail, brand, fee_amount, net_amount, fiscal_json)
             VALUES (?, ?, ?, ?, ?, 'CASH', 'CASH_LOCAL', 'DINHEIRO', ?, 1, ?, 'APPROVED', 'Recebido em dinheiro no balcão', 'dinheiro', 0, ?, ?)`,
            txId, tenantNum, caixaId, resolvedCaixaNome, origem, valor, description, valor, JSON.stringify(fiscal)
        );
        const tx = await buscarTransacaoPos(tenantNum, txId);
        emitirEventoPos(io, tx);
        return tx;
    }

    // 2. Maquininha Mercado Pago Point Física vinculada -> envia direto para a tela da Point (PIX, Débito ou Crédito)
    if (hasRealPointDevice) {
        const amountCents = Math.round(valor * 100);
        if (amountCents < 100) {
            throw new Error('Na maquininha Mercado Pago Point o valor mínimo é R$ 1,00.');
        }

        let paymentBlock;
        if (normMethod === 'CREDIT_CARD') {
            paymentBlock = {
                type: 'credit_card',
                installments: Math.max(1, Math.min(12, parseInt(installments, 10) || 1)),
                installments_cost: 'seller'
            };
        } else if (normMethod === 'DEBIT_CARD') {
            paymentBlock = { type: 'debit_card' };
        } else if (normMethod === 'PIX') {
            paymentBlock = { type: 'qr' };
        } else {
            throw new Error(`Modalidade ${normMethod} não suportada na maquininha Point.`);
        }

        const intent = await mpApiFetch(
            tenantNum,
            'POST',
            `/point/integration-api/devices/${encodeURIComponent(resolvedDeviceId)}/payment-intents`,
            {
                amount: amountCents,
                description: String(description || 'Venda Azun PDV').slice(0, 150),
                payment: paymentBlock,
                additional_info: {
                    external_reference: txId,
                    print_on_terminal: true
                }
            }
        );

        await prisma.$executeRawUnsafe(
            `INSERT INTO pdv_pos_transacoes
             (id, id_tenant, caixa_id, caixa_nome, origem, provider, channel, device_id, method, amount, installments, description, status, status_detail, point_intent_id)
             VALUES (?, ?, ?, ?, ?, 'MERCADOPAGO', 'POINT_DEVICE', ?, ?, ?, ?, ?, 'ON_TERMINAL', 'Cobrança enviada para a tela da maquininha Point', ?)`,
            txId, tenantNum, caixaId, resolvedCaixaNome, origem, resolvedDeviceId, normMethod, valor,
            normMethod === 'CREDIT_CARD' ? Math.max(1, parseInt(installments, 10) || 1) : 1,
            description, String(intent.id)
        );

        const tx = await buscarTransacaoPos(tenantNum, txId);
        emitirEventoPos(io, tx);
        return tx;
    }

    // 3. PIX Real via API Gateway Mercado Pago (usando credencial do /settings/gateways + Webhook oficial!)
    if (normMethod === 'PIX') {
        const notificationUrl = await getWebhookNotificationUrl(tenantNum);
        const cpfLimpo = String(payer?.cpf || '').replace(/\D/g, '');
        const expDate = new Date(Date.now() + 15 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, '.000-00:00');

        const body = {
            transaction_amount: valor,
            description: String(description || 'Venda Azun PDV').slice(0, 200),
            payment_method_id: 'pix',
            external_reference: txId,
            notification_url: notificationUrl,
            date_of_expiration: expDate,
            payer: {
                email: (payer?.email && String(payer.email).includes('@')) ? payer.email.trim() : 'cliente.pdv@azun.com.br',
                first_name: payer?.firstName || 'Cliente',
                last_name: payer?.lastName || 'Balcao',
                ...(cpfLimpo.length === 11 ? { identification: { type: 'CPF', number: cpfLimpo } } : {})
            },
            metadata: {
                tenant_id: tenantNum,
                pos_transaction_id: txId,
                caixa_id: caixaId || 'PDV'
            }
        };

        let mpRes;
        try {
            mpRes = await mpApiFetch(tenantNum, 'POST', '/v1/payments', body, {
                'X-Idempotency-Key': crypto.randomUUID()
            });
        } catch (err) {
            if (err.details?.cause?.some(c => c.code === 23)) {
                delete body.date_of_expiration;
                mpRes = await mpApiFetch(tenantNum, 'POST', '/v1/payments', body, {
                    'X-Idempotency-Key': crypto.randomUUID()
                });
            } else {
                throw err;
            }
        }

        const txData = mpRes?.point_of_interaction?.transaction_data || {};
        const normStatus = normalizeMpPaymentStatus(mpRes.status);
        const fiscal = mapFiscalData({
            method: 'PIX',
            brand: 'pix',
            authorizationCode: String(mpRes.id)
        });

        await prisma.$executeRawUnsafe(
            `INSERT INTO pdv_pos_transacoes
             (id, id_tenant, caixa_id, caixa_nome, origem, provider, channel, method, amount, installments, description, status, status_detail, gateway_payment_id, qr_code, qr_code_base64, ticket_url, fiscal_json)
             VALUES (?, ?, ?, ?, ?, 'MERCADOPAGO', 'GATEWAY_PIX', 'PIX', ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
            txId, tenantNum, caixaId, resolvedCaixaNome, origem, valor, description,
            normStatus, mpRes.status_detail || 'Aguardando pagamento PIX...',
            String(mpRes.id), txData.qr_code || '', txData.qr_code_base64 || '', txData.ticket_url || '',
            JSON.stringify(fiscal)
        );

        const tx = await buscarTransacaoPos(tenantNum, txId);
        emitirEventoPos(io, tx);
        return tx;
    }

    // 4. Crédito / Débito quando ainda não há maquininha Point física vinculada -> modo Simulador Preparado
    const mockIntentId = `MOCK-INTENT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const parc = normMethod === 'CREDIT_CARD' ? Math.max(1, Math.min(12, parseInt(installments, 10) || 1)) : 1;

    await prisma.$executeRawUnsafe(
        `INSERT INTO pdv_pos_transacoes
         (id, id_tenant, caixa_id, caixa_nome, origem, provider, channel, device_id, method, amount, installments, description, status, status_detail, point_intent_id)
         VALUES (?, ?, ?, ?, ?, 'MOCK_POINT', 'MOCK_TERMINAL', 'MOCK_POINT_SMART_01', ?, ?, ?, ?, 'ON_TERMINAL', ?, ?)`,
        txId, tenantNum, caixaId, resolvedCaixaNome, origem, normMethod, valor, parc, description,
        `Aguardando cartão (${normMethod === 'CREDIT_CARD' ? `Crédito ${parc}x` : 'Débito'}) — Modo Simulador até vincular Point física.`,
        mockIntentId
    );

    const tx = await buscarTransacaoPos(tenantNum, txId);
    emitirEventoPos(io, tx);
    return tx;
}

export async function buscarTransacaoPos(id_tenant, txId) {
    await garantirTabelaPosTransacoes();
    const rows = await prisma.$queryRawUnsafe(
        `SELECT * FROM pdv_pos_transacoes WHERE id = ? AND id_tenant = ? LIMIT 1`,
        String(txId), Number(id_tenant)
    );
    return rows && rows[0] ? serializeTxRow(rows[0]) : null;
}

export async function listarTransacoesPos(id_tenant, limit = 40) {
    await garantirTabelaPosTransacoes();
    const rows = await prisma.$queryRawUnsafe(
        `SELECT * FROM pdv_pos_transacoes WHERE id_tenant = ? ORDER BY created_at DESC LIMIT ?`,
        Number(id_tenant), Number(limit)
    );
    return (rows || []).map(serializeTxRow);
}

export async function consultarEAtualizarTransacaoPos(id_tenant, txId, io = null) {
    const tx = await buscarTransacaoPos(id_tenant, txId);
    if (!tx) throw new Error(`Transação POS ${txId} não encontrada.`);

    const isPending = ['WAITING_PAYMENT', 'ON_TERMINAL', 'PROCESSING', 'PENDING'].includes(tx.status);
    if (!isPending || tx.provider !== 'MERCADOPAGO') {
        return tx;
    }

    const tenantNum = Number(id_tenant);
    let patch = null;

    if (tx.channel === 'GATEWAY_PIX' && tx.gateway_payment_id) {
        const payment = await mpApiFetch(tenantNum, 'GET', `/v1/payments/${encodeURIComponent(tx.gateway_payment_id)}`);
        const newStatus = normalizeMpPaymentStatus(payment.status);
        const feeAmount = extractFeeAmount(payment);
        const netAmount = payment.transaction_details?.net_received_amount ?? Number((tx.amount - feeAmount).toFixed(2));
        const authCode = payment.authorization_code || String(payment.id);
        const fiscal = mapFiscalData({ method: 'PIX', brand: 'pix', authorizationCode: authCode });

        patch = {
            status: newStatus,
            status_detail: payment.status_detail || payment.status,
            authorization_code: authCode,
            brand: payment.payment_method_id || 'pix',
            fee_amount: feeAmount,
            net_amount: netAmount,
            fiscal_json: JSON.stringify(fiscal)
        };
    } else if (tx.channel === 'POINT_DEVICE' && tx.point_intent_id) {
        const intent = await mpApiFetch(tenantNum, 'GET', `/point/integration-api/payment-intents/${encodeURIComponent(tx.point_intent_id)}`);
        const state = String(intent.state || '').toUpperCase();

        if (state === 'PROCESSING') {
            patch = { status: 'PROCESSING', status_detail: 'Processando pagamento na maquininha Point...' };
        } else if (state === 'CANCELED' || state === 'ABANDONED') {
            patch = { status: 'CANCELLED', status_detail: `Cancelado na maquininha (${state})` };
        } else if (state === 'ERROR') {
            patch = { status: 'REJECTED', status_detail: 'Pagamento recusado ou erro na maquininha Point' };
        } else if (state === 'FINISHED') {
            const paymentId = intent.payment?.id;
            if (paymentId) {
                const payment = await mpApiFetch(tenantNum, 'GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
                const newStatus = normalizeMpPaymentStatus(payment.status);
                const feeAmount = extractFeeAmount(payment);
                const netAmount = payment.transaction_details?.net_received_amount ?? Number((tx.amount - feeAmount).toFixed(2));
                const authCode = payment.authorization_code || String(payment.id);
                const fiscal = mapFiscalData({
                    method: tx.method,
                    brand: payment.payment_method_id,
                    authorizationCode: authCode
                });

                patch = {
                    status: newStatus,
                    status_detail: payment.status_detail || payment.status,
                    gateway_payment_id: String(payment.id),
                    authorization_code: authCode,
                    brand: payment.payment_method_id || tx.method,
                    fee_amount: feeAmount,
                    net_amount: netAmount,
                    fiscal_json: JSON.stringify(fiscal)
                };
            }
        }
    }

    if (patch && (patch.status !== tx.status || patch.status_detail !== tx.status_detail)) {
        await prisma.$executeRawUnsafe(
            `UPDATE pdv_pos_transacoes
             SET status = ?, status_detail = ?,
                 gateway_payment_id = COALESCE(?, gateway_payment_id),
                 authorization_code = COALESCE(?, authorization_code),
                 brand = COALESCE(?, brand),
                 fee_amount = COALESCE(?, fee_amount),
                 net_amount = COALESCE(?, net_amount),
                 fiscal_json = COALESCE(?, fiscal_json),
                 updated_at = NOW()
             WHERE id = ? AND id_tenant = ?`,
            patch.status,
            patch.status_detail || tx.status_detail,
            patch.gateway_payment_id || null,
            patch.authorization_code || null,
            patch.brand || null,
            patch.fee_amount !== undefined ? patch.fee_amount : null,
            patch.net_amount !== undefined ? patch.net_amount : null,
            patch.fiscal_json || null,
            tx.id,
            tenantNum
        );

        const updated = await buscarTransacaoPos(tenantNum, tx.id);
        emitirEventoPos(io, updated);
        return updated;
    }

    return tx;
}

export async function cancelarCobrancaPos(id_tenant, txId, io = null) {
    const tx = await buscarTransacaoPos(id_tenant, txId);
    if (!tx) throw new Error(`Transação POS ${txId} não encontrada.`);

    const tenantNum = Number(id_tenant);
    if (tx.provider === 'MERCADOPAGO') {
        if (tx.channel === 'GATEWAY_PIX' && tx.gateway_payment_id) {
            await mpApiFetch(tenantNum, 'PUT', `/v1/payments/${encodeURIComponent(tx.gateway_payment_id)}`, {
                status: 'cancelled'
            }).catch(() => {});
        } else if (tx.channel === 'POINT_DEVICE' && tx.device_id && tx.point_intent_id) {
            await mpApiFetch(
                tenantNum,
                'DELETE',
                `/point/integration-api/devices/${encodeURIComponent(tx.device_id)}/payment-intents/${encodeURIComponent(tx.point_intent_id)}`
            ).catch(() => {});
        }
    }

    await prisma.$executeRawUnsafe(
        `UPDATE pdv_pos_transacoes SET status = 'CANCELLED', status_detail = 'Cancelado pelo operador do PDV', updated_at = NOW() WHERE id = ? AND id_tenant = ?`,
        tx.id, tenantNum
    );

    const updated = await buscarTransacaoPos(tenantNum, tx.id);
    emitirEventoPos(io, updated);
    return updated;
}

export async function simularDecisaoPos(id_tenant, txId, { action = 'APPROVE', brand = 'visa', reason = 'cc_rejected_insufficient_amount' }, io = null) {
    const tx = await buscarTransacaoPos(id_tenant, txId);
    if (!tx) throw new Error(`Transação POS ${txId} não encontrada.`);
    if (tx.provider !== 'MOCK_POINT') {
        throw new Error('Simulação manual só é permitida para transações no Simulador POS.');
    }

    const tenantNum = Number(id_tenant);
    const act = String(action).toUpperCase();

    if (act === 'REJECT') {
        await prisma.$executeRawUnsafe(
            `UPDATE pdv_pos_transacoes SET status = 'REJECTED', status_detail = ?, updated_at = NOW() WHERE id = ? AND id_tenant = ?`,
            `Recusado na maquininha (${reason})`, tx.id, tenantNum
        );
    } else if (act === 'CANCEL') {
        await prisma.$executeRawUnsafe(
            `UPDATE pdv_pos_transacoes SET status = 'CANCELLED', status_detail = 'Cancelado na maquininha virtual', updated_at = NOW() WHERE id = ? AND id_tenant = ?`,
            tx.id, tenantNum
        );
    } else {
        const feeRate = tx.method === 'PIX' ? 0.0049 : (tx.method === 'DEBIT_CARD' ? 0.0199 : 0.0399);
        const feeAmount = Number((tx.amount * feeRate).toFixed(2));
        const netAmount = Number((tx.amount - feeAmount).toFixed(2));
        const authCode = String(Math.floor(100000 + Math.random() * 900000));
        const finalBrand = tx.method === 'PIX' ? 'pix' : (brand || 'visa');
        const fiscal = mapFiscalData({ method: tx.method, brand: finalBrand, authorizationCode: authCode });

        await prisma.$executeRawUnsafe(
            `UPDATE pdv_pos_transacoes
             SET status = 'APPROVED', status_detail = 'accredited', gateway_payment_id = ?, authorization_code = ?, brand = ?, fee_amount = ?, net_amount = ?, fiscal_json = ?, updated_at = NOW()
             WHERE id = ? AND id_tenant = ?`,
            String(Date.now()), authCode, finalBrand, feeAmount, netAmount, JSON.stringify(fiscal), tx.id, tenantNum
        );
    }

    const updated = await buscarTransacaoPos(tenantNum, tx.id);
    emitirEventoPos(io, updated);
    return updated;
}

/**
 * Chamado pelo Webhook oficial /api/webhooks/mercadopago quando chega confirmação de PIX ou Point!
 * Atualiza a transação POS e empurra em tempo real via Socket.IO para o AzunService e WebPDV.
 */
export async function processarWebhookSmartPos(paymentId, io = null) {
    if (!paymentId) return null;
    await garantirTabelaPosTransacoes();

    const rows = await prisma.$queryRawUnsafe(
        `SELECT * FROM pdv_pos_transacoes WHERE gateway_payment_id = ? OR point_intent_id = ? LIMIT 1`,
        String(paymentId), String(paymentId)
    ).catch(() => []);

    if (!rows || rows.length === 0) return null;
    const tx = serializeTxRow(rows[0]);
    const updated = await consultarEAtualizarTransacaoPos(tx.id_tenant, tx.id, io);

    if (updated && updated.status === 'APPROVED' && tx.status !== 'APPROVED') {
        console.log(`✅ [WEBHOOK SMART POS] Transação ${updated.id} (Tenant ${updated.id_tenant}) APROVADA via Webhook MP!`);
        try {
            await registrarEntradaFinanceira({
                id_pedido: null,
                id_usuario: null,
                gateway_provider: 'MERCADOPAGO',
                gateway_id: String(updated.gateway_payment_id || paymentId),
                valor_bruto: updated.amount,
                valor_taxa_real: updated.fee_amount || 0,
                id_tenant: updated.id_tenant
            });
        } catch (err) {
            console.warn('[WEBHOOK SMART POS] Aviso ao registrar financeiro:', err.message);
        }
    }

    return updated;
}
