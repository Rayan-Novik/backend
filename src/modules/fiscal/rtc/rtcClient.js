import axios from 'axios';

/**
 * Cliente HTTP resiliente para a Calculadora RTC (Receita Federal) - Regime Regular
 * Compatível com LC 214/2025.
 * 
 * Regras:
 * - Não lança exceção não tratada para cima; sempre retorna { ok: boolean, ... }
 * - Timeout configurável via RTC_TIMEOUT_MS
 * - 1 retry com backoff curto
 * - Circuit Breaker simples para fail-fast quando o serviço estiver fora
 */

class CircuitBreaker {
  constructor(threshold = 5, resetTimeoutMs = 30000) {
    this.threshold = threshold;
    this.resetTimeoutMs = resetTimeoutMs;
    this.failureCount = 0;
    this.state = 'CLOSED'; // 'CLOSED' | 'OPEN' | 'HALF_OPEN'
    this.nextAttempt = 0;
  }

  canRequest() {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      if (Date.now() >= this.nextAttempt) {
        this.state = 'HALF_OPEN';
        return true;
      }
      return false;
    }
    return true; // HALF_OPEN permite tentar
  }

  recordSuccess() {
    this.failureCount = 0;
    this.state = 'CLOSED';
  }

  recordFailure() {
    this.failureCount++;
    if (this.failureCount >= this.threshold) {
      this.state = 'OPEN';
      this.nextAttempt = Date.now() + this.resetTimeoutMs;
    }
  }

  getStatus() {
    return {
      state: this.state,
      failureCount: this.failureCount,
      nextAttempt: this.nextAttempt
    };
  }
}

const circuitBreaker = new CircuitBreaker();

export function getBaseUrl() {
  const envUrl = process.env.RTC_CALCULADORA_URL || 'http://calculadora-rtc:8080/api/calculadora';
  return envUrl.replace(/\/+$/, '');
}

export function getTimeoutMs() {
  return parseInt(process.env.RTC_TIMEOUT_MS || '4000', 10);
}

/**
 * Executa requisição HTTP com 1 retry e proteção por circuit breaker
 */
export async function executeRequest(config, retries = 1) {
  if (!circuitBreaker.canRequest()) {
    return {
      ok: false,
      motivo: 'CIRCUIT_BREAKER_OPEN',
      mensagem: 'Circuito aberto devido a falhas consecutivas da calculadora RTC.'
    };
  }

  const timeout = getTimeoutMs();

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await axios({
        ...config,
        timeout,
        validateStatus: (status) => status < 500 // 2xx, 3xx, 4xx retornam normalmente
      });

      circuitBreaker.recordSuccess();

      return {
        ok: response.status >= 200 && response.status < 300,
        status: response.status,
        data: response.data,
        headers: response.headers
      };
    } catch (err) {
      const isLastAttempt = attempt === retries;
      if (!isLastAttempt) {
        // Backoff de 250ms antes da 2ª tentativa
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }

      circuitBreaker.recordFailure();

      return {
        ok: false,
        motivo: err.code === 'ECONNABORTED' ? 'TIMEOUT' : (err.code || 'HTTP_ERROR'),
        mensagem: err.message,
        status: err.response?.status || null,
        detalhes: err.response?.data || null
      };
    }
  }
}

/**
 * Cálculo completo e observabilidade do Regime Geral (IBS/CBS/IS)
 * POST /api/calculadora/observabilidade/regime-geral
 */
export async function calcularObservabilidade(operacao) {
  const baseUrl = getBaseUrl();
  return executeRequest({
    method: 'POST',
    url: `${baseUrl}/observabilidade/regime-geral`,
    data: operacao,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    }
  });
}

/**
 * Cálculo de Base de Cálculo Unificada
 * POST /api/calculadora/base-calculo/base-calculo-unificada
 */
export async function baseCalculoUnificada(payload) {
  const baseUrl = getBaseUrl();
  return executeRequest({
    method: 'POST',
    url: `${baseUrl}/base-calculo/base-calculo-unificada`,
    data: payload,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    }
  });
}

/**
 * Validação de XML oficial contra XSD da Receita
 * POST /api/calculadora/xml/validate?tipo={nfe|nfce}&subtipo={nota}
 */
export async function validarXml(xmlString, tipo = 'nfe', subtipo = 'nota') {
  const baseUrl = getBaseUrl();
  return executeRequest({
    method: 'POST',
    url: `${baseUrl}/xml/validate?tipo=${encodeURIComponent(tipo)}&subtipo=${encodeURIComponent(subtipo)}`,
    data: xmlString,
    headers: {
      'Content-Type': 'application/xml',
      'Accept': 'application/json'
    }
  });
}

/**
 * Consulta versão da calculadora RTC local
 * GET /api/versao/status
 */
export async function versao() {
  const baseUrl = getBaseUrl();
  // Se baseUrl terminar em /calculadora, remove para bater no /api/versao/status
  const apiRoot = baseUrl.replace(/\/calculadora$/, '');
  const res = await executeRequest({
    method: 'GET',
    url: `${apiRoot}/versao/status`,
    headers: { 'Accept': 'application/json' }
  });

  if (res.ok && res.data) {
    return {
      ok: true,
      versao: res.data.versaoAplicacaoLocal || res.data.versao || null,
      data: res.data
    };
  }
  return res;
}

export function getCircuitBreakerStatus() {
  return circuitBreaker.getStatus();
}

export default {
  calcularObservabilidade,
  baseCalculoUnificada,
  validarXml,
  versao,
  getCircuitBreakerStatus
};
