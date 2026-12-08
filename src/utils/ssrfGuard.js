import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
    'localhost',
    'localhost.localdomain',
    'ip6-localhost',
    'ip6-loopback',
    'metadata.google.internal',
    'metadata',
    'host.docker.internal',
    'gateway.docker.internal',
    'mysql',
    'azun_mysql',
    'azun_backend',
    'azun_proxy',
    'azun_phpmyadmin',
    'phpmyadmin',
    'redis',
    'postgres',
    'db'
]);

const BLOCKED_PORTS = new Set([1, 7, 19, 22, 23, 53, 111, 135, 137, 138, 139, 445, 2375, 2376, 3306, 3307, 5005, 5432, 6379, 8081, 9200, 11211, 27017]);

function ipv4ToInt(ip) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some(p => Number.isNaN(p) || p < 0 || p > 255)) return null;
    return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function inCidr4(ipInt, baseIp, prefixLen) {
    const baseInt = ipv4ToInt(baseIp);
    if (baseInt === null || ipInt === null) return false;
    const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
    return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrReservedIp(ip) {
    if (!ip || typeof ip !== 'string') return true;
    const cleaned = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');

    if (cleaned.startsWith('::ffff:')) {
        return isPrivateOrReservedIp(cleaned.slice(7));
    }

    const version = net.isIP(cleaned);
    if (version === 4) {
        const ipInt = ipv4ToInt(cleaned);
        if (ipInt === null) return true;
        return (
            inCidr4(ipInt, '0.0.0.0', 8) ||        // "This" network
            inCidr4(ipInt, '10.0.0.0', 8) ||       // RFC1918
            inCidr4(ipInt, '100.64.0.0', 10) ||    // CGNAT
            inCidr4(ipInt, '127.0.0.0', 8) ||      // Loopback
            inCidr4(ipInt, '169.254.0.0', 16) ||   // Link-local / Cloud metadata
            inCidr4(ipInt, '172.16.0.0', 12) ||    // RFC1918 / Docker bridge
            inCidr4(ipInt, '192.0.0.0', 24) ||     // IETF protocol
            inCidr4(ipInt, '192.0.2.0', 24) ||     // TEST-NET-1
            inCidr4(ipInt, '192.168.0.0', 16) ||   // RFC1918
            inCidr4(ipInt, '198.18.0.0', 15) ||    // Benchmark
            inCidr4(ipInt, '224.0.0.0', 4) ||      // Multicast
            inCidr4(ipInt, '240.0.0.0', 4)         // Reserved / Broadcast
        );
    }

    if (version === 6) {
        return (
            cleaned === '::' ||
            cleaned === '::1' ||
            cleaned.startsWith('fc') ||
            cleaned.startsWith('fd') ||
            cleaned.startsWith('fe80') ||
            cleaned.startsWith('fe9') ||
            cleaned.startsWith('fea') ||
            cleaned.startsWith('feb') ||
            cleaned.startsWith('ff')
        );
    }

    return true;
}

/**
 * Valida host ou URL contra ataques SSRF (bloqueia loopback, redes privadas,
 * metadados de nuvem, servicos internos Docker e portas sensiveis).
 */
export async function assertSafeOutboundTarget(target, { requireHttpUrl = false, port = null } = {}) {
    if (!target || typeof target !== 'string') {
        throw new Error('Endereço de destino inválido.');
    }

    let hostname = target.trim();
    let effectivePort = port !== null && port !== undefined && port !== '' ? Number(port) : null;

    if (requireHttpUrl) {
        let parsed;
        try {
            parsed = new URL(hostname);
        } catch {
            throw new Error('URL inválida.');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('Apenas URLs http:// ou https:// são permitidas.');
        }
        if (parsed.username || parsed.password) {
            throw new Error('Credenciais embutidas na URL não são permitidas.');
        }
        hostname = parsed.hostname;
        if (parsed.port) effectivePort = Number(parsed.port);
    } else if (/^https?:\/\//i.test(hostname)) {
        try {
            const parsed = new URL(hostname);
            hostname = parsed.hostname;
            if (!effectivePort && parsed.port) effectivePort = Number(parsed.port);
        } catch {
            throw new Error('Host inválido.');
        }
    }

    hostname = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!hostname || hostname.length > 253) {
        throw new Error('Host inválido.');
    }

    if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal') || hostname.endsWith('.localhost')) {
        throw new Error('Destino interno/privado bloqueado por segurança (anti-SSRF).');
    }

    if (effectivePort !== null) {
        if (!Number.isInteger(effectivePort) || effectivePort < 1 || effectivePort > 65535) {
            throw new Error('Porta inválida.');
        }
        if (BLOCKED_PORTS.has(effectivePort)) {
            throw new Error(`Porta ${effectivePort} bloqueada por segurança.`);
        }
    }

    if (net.isIP(hostname)) {
        if (isPrivateOrReservedIp(hostname)) {
            throw new Error('Endereço IP privado ou reservado bloqueado por segurança (anti-SSRF).');
        }
        return { hostname, port: effectivePort };
    }

    // Rejeita hostnames sem ponto (ex.: nomes curtos de containers Docker na rede bridge)
    if (!hostname.includes('.')) {
        throw new Error('Host interno bloqueado por segurança (anti-SSRF).');
    }

    let records;
    try {
        records = await dns.lookup(hostname, { all: true });
    } catch {
        throw new Error('Não foi possível resolver o host informado.');
    }

    if (!records || records.length === 0) {
        throw new Error('Host sem endereço IP válido.');
    }

    for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
            throw new Error('O host informado resolve para IP privado/interno e foi bloqueado (anti-SSRF).');
        }
    }

    return { hostname, port: effectivePort };
}
