import crypto from 'crypto';

// Fila em memória multi-tenant para entrega garantida ao serviço Windows AzunImpressora (services.msc).
// Permite impressão silenciosa em segundo plano MESMO COM O NAVEGADOR/SITE COMPLETAMENTE FECHADO.
const queuesByTenant = new Map();     // tenantId -> Array<QueueEntry>
const historyByTenant = new Map();    // tenantId -> Array<HistoryEntry>
const heartbeatByTenant = new Map();  // tenantId -> { lastSeen, host, version, printersCount }

const JOB_TTL_MS = 10 * 60 * 1000;        // 10 minutos na fila
const CLAIM_RETRY_MS = 45 * 1000;         // Reentrega se não houver ACK em 45s (máx 2 tentativas)
const AGENT_ONLINE_WINDOW_MS = 15 * 1000; // Considera online se fez polling nos últimos 15s
const MAX_QUEUE_PER_TENANT = 100;
const MAX_HISTORY_PER_TENANT = 20;

function getSigningSecret() {
    return (
        process.env.AZUN_PRINT_SECRET ||
        process.env.JWT_SECRET ||
        process.env.ENCRYPTION_KEY ||
        'azun-impressora-cloud-secret-v1'
    );
}

export function generatePrintAgentToken(tenantId) {
    const id = Number(tenantId);
    if (!Number.isFinite(id) || id <= 0) {
        throw new Error('tenantId inválido para geração de token de impressão.');
    }
    const sig = crypto
        .createHmac('sha256', getSigningSecret())
        .update(`azun-impressora-v1:${id}`)
        .digest('hex')
        .slice(0, 32);
    return `azimp_${id}_${sig}`;
}

export function verifyPrintAgentToken(token) {
    if (!token || typeof token !== 'string') return null;
    const trimmed = token.trim();
    const parts = trimmed.split('_');
    if (parts.length !== 3 || parts[0] !== 'azimp') return null;

    const id = Number(parts[1]);
    if (!Number.isFinite(id) || id <= 0) return null;

    try {
        const expected = generatePrintAgentToken(id);
        const bufA = Buffer.from(trimmed, 'utf8');
        const bufB = Buffer.from(expected, 'utf8');
        if (bufA.length !== bufB.length) return null;
        if (!crypto.timingSafeEqual(bufA, bufB)) return null;
        return id;
    } catch {
        return null;
    }
}

function pruneTenantQueue(tenantId) {
    const id = Number(tenantId);
    const list = queuesByTenant.get(id);
    if (!list) return [];
    const now = Date.now();
    const alive = list.filter((entry) => {
        if (entry.status === 'PRINTED') return false;
        if (entry.status === 'FAILED' && entry.attempts >= 2) return false;
        return now - entry.createdAt <= JOB_TTL_MS;
    });
    queuesByTenant.set(id, alive);
    return alive;
}

function recordHistory(tenantId, item) {
    const id = Number(tenantId);
    const hist = historyByTenant.get(id) || [];
    const existingIdx = hist.findIndex((h) => h.jobId === item.jobId);
    if (existingIdx >= 0) {
        hist[existingIdx] = { ...hist[existingIdx], ...item };
    } else {
        hist.unshift(item);
        if (hist.length > MAX_HISTORY_PER_TENANT) hist.length = MAX_HISTORY_PER_TENANT;
    }
    historyByTenant.set(id, hist);
}

export function enqueuePrintJobs(tenantId, jobId, jobs) {
    const id = Number(tenantId);
    if (!Number.isFinite(id) || id <= 0 || !Array.isArray(jobs) || jobs.length === 0) {
        return null;
    }

    const finalJobId = jobId || `job-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const list = pruneTenantQueue(id);

    // Evita duplicar mesmo jobId
    if (list.some((e) => e.jobId === finalJobId)) {
        return finalJobId;
    }

    const entry = {
        jobId: finalJobId,
        id_tenant: id,
        jobs,
        status: 'PENDING',
        attempts: 0,
        createdAt: Date.now(),
        claimedAt: null,
        error: null
    };

    list.push(entry);
    if (list.length > MAX_QUEUE_PER_TENANT) {
        list.splice(0, list.length - MAX_QUEUE_PER_TENANT);
    }
    queuesByTenant.set(id, list);

    recordHistory(id, {
        jobId: finalJobId,
        tipo: jobs[0]?.tipo || 'COZINHA',
        mesa: jobs[0]?.mesa || '-',
        impressoras: jobs.map((j) => j?.impressora?.nome || j?.impressora?.endereco_ip || 'Impressora'),
        status: 'PENDING',
        createdAt: new Date(entry.createdAt).toISOString(),
        error: null
    });

    return finalJobId;
}

export function pollPendingPrintJobs(tenantId, agentInfo = {}) {
    const id = Number(tenantId);
    const now = Date.now();

    heartbeatByTenant.set(id, {
        lastSeen: now,
        host: String(agentInfo.host || '').slice(0, 80),
        version: String(agentInfo.version || '').slice(0, 32),
        printersCount: Number.isFinite(Number(agentInfo.printersCount)) ? Number(agentInfo.printersCount) : null
    });

    const list = pruneTenantQueue(id);
    const toDeliver = [];

    for (const entry of list) {
        const isPending = entry.status === 'PENDING';
        const isStaleClaim =
            entry.status === 'CLAIMED' &&
            entry.claimedAt &&
            now - entry.claimedAt > CLAIM_RETRY_MS &&
            entry.attempts < 2;

        if (isPending || isStaleClaim) {
            entry.status = 'CLAIMED';
            entry.claimedAt = now;
            entry.attempts += 1;
            toDeliver.push({
                jobId: entry.jobId,
                createdAt: entry.createdAt,
                jobs: entry.jobs
            });
            recordHistory(id, {
                jobId: entry.jobId,
                status: 'CLAIMED'
            });
        }
    }

    return toDeliver;
}

export function ackPrintJob(tenantId, jobId, result = {}) {
    const id = Number(tenantId);
    const list = queuesByTenant.get(id) || [];
    const entry = list.find((e) => e.jobId === jobId);

    const ok = Boolean(result.ok);
    const errMsg = result.error ? String(result.error).slice(0, 400) : null;

    if (entry) {
        entry.status = ok ? 'PRINTED' : 'FAILED';
        entry.error = errMsg;
        entry.finishedAt = Date.now();
    }

    recordHistory(id, {
        jobId,
        status: ok ? 'PRINTED' : 'FAILED',
        finishedAt: new Date().toISOString(),
        error: errMsg
    });

    pruneTenantQueue(id);
    return true;
}

export function isPrintAgentOnline(tenantId) {
    const hb = heartbeatByTenant.get(Number(tenantId));
    if (!hb || !hb.lastSeen) return false;
    return Date.now() - hb.lastSeen <= AGENT_ONLINE_WINDOW_MS;
}

export function getPrintAgentStatus(tenantId) {
    const id = Number(tenantId);
    const hb = heartbeatByTenant.get(id) || null;
    const alive = pruneTenantQueue(id);
    const online = isPrintAgentOnline(id);

    return {
        agent_online: online,
        agent_host: hb?.host || null,
        agent_version: hb?.version || null,
        printers_count: hb?.printersCount ?? null,
        last_seen_at: hb?.lastSeen ? new Date(hb.lastSeen).toISOString() : null,
        pending_count: alive.length,
        recent_history: historyByTenant.get(id) || []
    };
}
