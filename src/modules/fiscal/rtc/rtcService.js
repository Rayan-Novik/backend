import prisma from '../../../config/prisma.js';
import rtcClient from './rtcClient.js';
import rtcMapper from './rtcMapper.js';

/**
 * Serviço Orquestrador do Motor Fiscal RTC (Reforma Tributária - LC 214/2025)
 * 
 * Regras invioláveis:
 * 1. Com flag desativada (global ou tenant), retorna { aplicar: false } imediatamente (overhead zero).
 * 2. Em modo 'sombra', calcula e audita, mas nunca altera a nota emitida.
 * 3. Falha ou indisponibilidade da calculadora nunca derruba o serviço (fail-safe).
 * 4. Logs estruturados sem dados pessoais (LGPD).
 */

/**
 * Verifica se a integração RTC está habilitada para o tenant atual
 */
export async function isRtcHabilitado(tenantId, ctx = {}) {
  // 1. Checagem da feature flag global
  const globalEnabled = process.env.RTC_ENABLED === 'true';
  if (!globalEnabled) return false;

  // Permite override via contexto explícito (ex: testes unitários ou homologação de tenant)
  if (ctx && ctx.rtc_ativo !== undefined) {
    return Boolean(ctx.rtc_ativo);
  }

  // 2. Checagem da flag por tenant no banco (tabela configuracoes)
  if (!tenantId) return false;

  try {
    const tenantNum = parseInt(tenantId, 10);
    const configTenant = await prisma.configuracoes.findFirst({
      where: {
        chave: 'RTC_ATIVO',
        OR: [
          { id_tenant: isNaN(tenantNum) ? -1 : tenantNum },
          { id_tenant: 0 } // fallback global no banco
        ]
      }
    });

    if (!configTenant) return false;
    return configTenant.valor === 'true' || configTenant.valor === '1';
  } catch (err) {
    console.warn('[RTC-SERVICE] Falha ao consultar configuracao RTC_ATIVO do tenant:', err.message);
    return false;
  }
}

/**
 * Registra cálculo para auditoria na tabela fiscal_rtc_calculos (se existir)
 */
async function registrarAuditoria(registro) {
  try {
    if (prisma.fiscal_rtc_calculos) {
      await prisma.fiscal_rtc_calculos.create({
        data: {
          tenant_id: String(registro.tenant_id || '0'),
          nota_id: registro.nota_id ? String(registro.nota_id) : null,
          operacao_id: registro.operacao_id ? String(registro.operacao_id) : null,
          versao_calc: registro.versao_calc || process.env.RTC_VERSAO_ESPERADA || '1.6.1',
          estado: registro.estado || 'DESCONHECIDO',
          memoria_calculo: registro.memoria_calculo ? JSON.stringify(registro.memoria_calculo) : null,
          avisos: registro.avisos ? String(registro.avisos) : null,
          tempo_ms: registro.tempo_ms || 0
        }
      });
    }
  } catch {
    // Tabela pode ainda não ter sido migrada; ignora silenciosamente sem travar o fluxo
  }
}

/**
 * Orquestra o cálculo do RTC para a nota fiscal
 * 
 * @param {object} nota - Dados da nota fiscal
 * @param {Array} itens - Lista de itens
 * @param {object} ctx - Contexto (tenant_id, estabelecimento, etc.)
 * @returns {Promise<object>} Resultado com { aplicar: boolean, ... }
 */
export async function calcularRtcParaNota(nota = {}, itens = [], ctx = {}) {
  const t0 = Date.now();
  const tenantId = ctx.tenant_id || nota.tenant_id;
  const modo = (process.env.RTC_MODO || 'sombra').toLowerCase();

  try {
    // 1. Checa flags efetivas (Global E Tenant)
    const ativo = await isRtcHabilitado(tenantId, ctx);
    if (!ativo) {
      return { aplicar: false, motivo: 'flag_disabled' };
    }

    // 2. Mapeia modelo de nota/itens para operação RTC
    const { operacao, valido, pendencias } = rtcMapper.montarOperacao(nota, itens, ctx);

    if (!valido) {
      console.warn('[RTC-SERVICE] Dados incompletos para calculo RTC:', pendencias);
      if (modo === 'ativo') {
        return {
          aplicar: false,
          bloqueante: true,
          erro: 'DADOS_RTC_INCOMPLETOS',
          mensagem: `Dados fiscais incompletos para cálculo RTC: ${pendencias.join('; ')}`,
          pendencias
        };
      }
      return { aplicar: false, motivo: 'dados_rtc_incompletos', pendencias };
    }

    // 3. Executa cálculo via cliente HTTP resiliente
    const res = await rtcClient.calcularObservabilidade(operacao);
    const tempoMs = Date.now() - t0;

    if (!res.ok) {
      console.warn(`[RTC-SERVICE] Falha na calculadora RTC (${tempoMs}ms):`, res.motivo, res.mensagem);

      await registrarAuditoria({
        tenant_id: tenantId,
        nota_id: nota.id,
        operacao_id: operacao.id,
        estado: 'INDISPONIVEL',
        avisos: `${res.motivo}: ${res.mensagem}`,
        tempo_ms: tempoMs
      });

      // Em modo sombra ou se RTC ainda não for obrigatório, segue fluxo normal
      if (modo === 'sombra') {
        return { aplicar: false, motivo: res.motivo, erro: res.mensagem };
      }

      // Em modo ativo: se obrigatório, bloqueia nota; se transitório, pode permitir fallback
      return {
        aplicar: false,
        bloqueante: false,
        motivo: 'rtc_offline_fallback',
        mensagem: 'Calculadora RTC indisponível; emitindo pelo regime padrão de transição.'
      };
    }

    // 4. Analisa resposta e inconsistências nos itens
    const data = res.data || {};
    const objetos = data.objetos || [];
    const inconsistencias = [];
    let todosValidos = true;

    for (const item of objetos) {
      const estado = item.estadoItem;
      if (estado === 'INCONSISTENCIA_ENTRADA') {
        todosValidos = false;
        inconsistencias.push({
          numero: item.nObj !== undefined ? item.nObj : item.numero,
          inconsistencias: item.inconsistencias || []
        });
      } else if (estado === 'NAO_IMPLEMENTADO' || estado === 'FALHA_TECNICA') {
        todosValidos = false;
      }
    }

    const avisosHeader = res.headers?.['x-warning-dados-simulados'] || null;
    const estadoGeral = !todosValidos ? 'INCONSISTENCIA' : (avisosHeader ? 'SIMULADO' : 'CALCULADO');

    await registrarAuditoria({
      tenant_id: tenantId,
      nota_id: nota.id,
      operacao_id: operacao.id,
      estado: estadoGeral,
      memoria_calculo: data,
      avisos: avisosHeader,
      tempo_ms: tempoMs
    });

    console.info(`[RTC-SERVICE] Calculo concluido em ${tempoMs}ms. Estado: ${estadoGeral}, Modo: ${modo}`);

    if (!todosValidos) {
      if (modo === 'ativo') {
        return {
          aplicar: false,
          bloqueante: true,
          erro: 'INCONSISTENCIA_ENTRADA',
          mensagem: 'Inconsistência cadastral RTC detectada nos itens da nota.',
          inconsistencias
        };
      }
      return {
        aplicar: false,
        motivo: 'inconsistencia_entrada',
        inconsistencias,
        dadosCalculo: data
      };
    }

    // 5. Sucesso no cálculo
    if (modo === 'sombra') {
      return {
        aplicar: false,
        modo: 'sombra',
        dadosCalculo: data,
        memoriaCalculo: data,
        tempoMs
      };
    }

    // Modo ativo
    return {
      aplicar: true,
      modo: 'ativo',
      dadosCalculo: data,
      grupos: objetos,
      totais: data.total?.tribCalc || null,
      memoriaCalculo: data,
      avisos: avisosHeader,
      tempoMs
    };
  } catch (err) {
    console.error('[RTC-SERVICE] Erro inesperado capturado com seguranca:', err.message);
    return { aplicar: false, motivo: 'erro_interno_capturado', erro: err.message };
  }
}

export default {
  isRtcHabilitado,
  calcularRtcParaNota
};
