import crypto from 'crypto';

/**
 * Mapeador de dados para a Calculadora RTC (Receita Federal) - Regime Regular
 * 
 * Responsável por:
 * 1. Traduzir o modelo de notas/itens do sistema para o JSON esperado pela Calculadora RTC.
 * 2. Aplicar regras temporais (ex: aliquotasNominais obrigatórias a partir de 2027; proibidas antes).
 * 3. Aplicar os resultados calculados (gIBSCBS, gIS, totais) no payload de emissão da NF-e / NFC-e.
 */

/**
 * Formata data e hora com fuso horário ISO 8601 (ex: 2027-03-10T10:00:00-03:00)
 */
export function formatarDhFatoGerador(dataInput) {
  if (typeof dataInput === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(dataInput)) {
    return dataInput;
  }
  const d = dataInput ? new Date(dataInput) : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  
  const yyyy = d.getFullYear();
  const mm = pad(d.getMonth() + 1);
  const dd = pad(d.getDate());
  const hh = pad(d.getHours());
  const mi = pad(d.getMinutes());
  const ss = pad(d.getSeconds());

  // Fuso horário do Brasil (-03:00) ou local
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const offH = pad(Math.floor(Math.abs(offsetMin) / 60));
  const offM = pad(Math.abs(offsetMin) % 60);

  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}${sign}${offH}:${offM}`;
}

/**
 * Limpa NCM mantendo apenas números (8 dígitos)
 */
export function normalizarNcm(ncm) {
  if (!ncm) return null;
  const digits = String(ncm).replace(/\D/g, '');
  return digits.length > 0 ? digits : null;
}

/**
 * Monta o JSON de operação para POST /api/calculadora/observabilidade/regime-geral
 * 
 * @param {object} nota - Dados da nota fiscal
 * @param {Array} itens - Itens da nota
 * @param {object} contexto - Estabelecimento, empresa, etc.
 * @returns {{ operacao: object, valido: boolean, pendencias: Array<string> }}
 */
export function montarOperacao(nota = {}, itens = [], contexto = {}) {
  const pendencias = [];
  const dhFatoGerador = formatarDhFatoGerador(nota.data_emissao || contexto.data_emissao);
  const anoMatch = String(dhFatoGerador).match(/^(\d{4})/);
  const anoFatoGerador = anoMatch ? parseInt(anoMatch[1], 10) : new Date(dhFatoGerador).getFullYear();

  const estabelecimento = contexto.estabelecimento || nota.estabelecimento || {};
  const codigoMunicipioRaw = estabelecimento.codigo_municipio || estabelecimento.ibge_municipio || contexto.codigo_municipio || nota.codigo_municipio;
  const codigoMunicipio = codigoMunicipioRaw ? parseInt(codigoMunicipioRaw, 10) : null;
  if (!codigoMunicipio || isNaN(codigoMunicipio)) {
    pendencias.push('Estabelecimento sem código de município (IBGE)');
  }

  const ufRaw = estabelecimento.uf || contexto.uf || nota.uf;
  const uf = ufRaw ? String(ufRaw).trim().toUpperCase() : null;
  if (!uf || uf.length !== 2) {
    pendencias.push('Estabelecimento sem UF');
  }

  const itensMapeados = [];

  itens.forEach((item, index) => {
    const numero = item.numero || item.numero_item || index + 1;
    const produto = item.produto || {};
    const descricao = produto.descricao || item.descricao || `Item ${numero}`;
    
    // NCM ou NBS
    const isServico = Boolean(item.is_servico || produto.is_servico || item.nbs || produto.nbs);
    const nbsRaw = item.nbs || produto.nbs;
    const nbs = isServico && nbsRaw ? String(nbsRaw).replace(/\D/g, '') || null : null;
    const ncm = !isServico ? normalizarNcm(item.ncm || produto.ncm) : null;

    if (!isServico && !ncm) {
      pendencias.push(`Item ${numero} (${descricao}): NCM não cadastrado`);
    }
    if (isServico && !nbs) {
      pendencias.push(`Item ${numero} (${descricao}): NBS não informado para serviço`);
    }

    // CST do IBS/CBS (ex: '200', '000', '0001') - Nunca inventar default
    const cstRaw = item.cst_ibs_cbs ||
      item.cst_csosn ||
      produto.cst_ibs_cbs ||
      produto.cst_csosn_padrao ||
      item.cst;
    const cst = (cstRaw !== undefined && cstRaw !== null && String(cstRaw).trim() !== '' && String(cstRaw) !== 'null' && String(cstRaw) !== 'undefined')
      ? String(cstRaw).trim()
      : null;
    if (!cst) {
      pendencias.push(`Item ${numero} (${descricao}): CST do IBS/CBS não cadastrado`);
    }

    // cClassTrib (Classificação tributária nacional, 6 dígitos) - Nunca inventar default
    const cClassTribRaw = item.cClassTrib ||
      item.c_class_trib ||
      produto.cClassTrib;
    const cClassTrib = (cClassTribRaw !== undefined && cClassTribRaw !== null && String(cClassTribRaw).trim() !== '' && String(cClassTribRaw) !== 'null' && String(cClassTribRaw) !== 'undefined')
      ? String(cClassTribRaw).trim()
      : null;
    if (!cClassTrib) {
      pendencias.push(`Item ${numero} (${descricao}): cClassTrib não cadastrado`);
    }

    // Base de cálculo e quantidades
    const baseCalculo = Number(
      item.base_calculo ?? item.baseCalculo ?? item.valor_total ?? (Number(item.quantidade || 1) * Number(item.valor_unitario || 0))
    );
    const quantidade = Number(item.quantidade || 1);
    const unidade = String(item.unidade || produto.unidade || 'UN').toUpperCase().slice(0, 6);

    const itemRtc = {
      numero,
      ...(isServico ? (nbs ? { nbs } : {}) : (ncm ? { ncm } : {})),
      ...(cst ? { cst } : {}),
      ...(cClassTrib ? { cClassTrib } : {}),
      baseCalculo: Number(baseCalculo.toFixed(2)),
      quantidade: Number(quantidade.toFixed(4)),
      unidade
    };

    // Regra temporal LC 214/2025:
    // A partir de 2027: aliquotasNominais é obrigatório.
    // Antes de 2027: aliquotasNominais é PROIBIDO.
    if (anoFatoGerador >= 2027) {
      // TODO: Buscar alíquotas nominais de referência das configurações fiscais do tenant/tabelas dinamicamente
      itemRtc.aliquotasNominais = {
        cbs: Number(item.aliquota_cbs ?? item.aliquotaCbs ?? 8.8),
        ibsEstadual: Number(item.aliquota_ibs_estadual ?? item.aliquotaIbsEstadual ?? 0.05),
        ibsMunicipal: Number(item.aliquota_ibs_municipal ?? item.aliquotaIbsMunicipal ?? 0.05)
      };

      if (item.imposto_seletivo || item.impostoSeletivo) {
        const is = item.imposto_seletivo || item.impostoSeletivo;
        const isCst = is.cst ? String(is.cst).trim() : '000';
        const isCClassTrib = is.cClassTrib ? String(is.cClassTrib).trim() : cClassTrib;
        itemRtc.impostoSeletivo = {
          cst: isCst,
          baseCalculo: Number(is.baseCalculo || baseCalculo),
          quantidade: Number(is.quantidade || quantidade),
          unidade: String(is.unidade || unidade),
          impostoInformado: Number(is.impostoInformado || 0),
          ...(isCClassTrib ? { cClassTrib: isCClassTrib } : {})
        };
        if (is.aliquotaAdValorem || is.aliquotaAdRem) {
          itemRtc.aliquotasNominais.impostoSeletivo = {
            ...(is.aliquotaAdValorem !== undefined ? { adValorem: Number(is.aliquotaAdValorem) } : {}),
            ...(is.aliquotaAdRem !== undefined ? { adRem: Number(is.aliquotaAdRem) } : {})
          };
        }
      }
    }

    itensMapeados.push(itemRtc);
  });

  const operacao = {
    id: nota.uuid || contexto.uuid || crypto.randomUUID(),
    versao: '1.0.0',
    dhFatoGerador,
    ...(codigoMunicipio ? { municipio: codigoMunicipio } : {}),
    ...(uf ? { uf } : {}),
    itens: itensMapeados
  };

  return {
    operacao,
    valido: pendencias.length === 0,
    pendencias
  };
}

/**
 * Injeta o resultado do cálculo RTC no payload da NF-e / NFC-e sem alterar outros tributos
 * 
 * @param {object} builderPayload - Payload que será passado ao gerador de NF-e
 * @param {object} respostaRtc - Resposta retornada pela Calculadora RTC
 * @returns {object} builderPayload enriquecido
 */
export function aplicarResultado(builderPayload, respostaRtc) {
  if (!builderPayload || !respostaRtc || !Array.isArray(respostaRtc.objetos)) {
    return builderPayload;
  }

  // Mapeia objetos por número de item (nObj no padrão RTC da Receita ou numero)
  const objetosPorNumero = new Map();
  respostaRtc.objetos.forEach((obj, idx) => {
    const num = obj.nObj !== undefined ? Number(obj.nObj) : (obj.numero !== undefined ? Number(obj.numero) : idx + 1);
    objetosPorNumero.set(num, obj);
  });

  // Injeta tribCalc em cada item correspondente
  if (Array.isArray(builderPayload.itens)) {
    builderPayload.itens.forEach((item, index) => {
      const numero = Number(item.numero || item.numero_item || index + 1);
      const rtcItem = objetosPorNumero.get(numero) || respostaRtc.objetos[index];

      if (rtcItem && rtcItem.tribCalc) {
        item.rtc = {
          estadoItem: rtcItem.estadoItem,
          tribCalc: rtcItem.tribCalc,
          gIBSCBS: rtcItem.tribCalc.IBSCBS?.gIBSCBS || null,
          gIS: rtcItem.tribCalc.IS || null
        };
      }
    });
  }

  // Injeta totais do RTC
  if (respostaRtc.total && respostaRtc.total.tribCalc) {
    if (!builderPayload.totais) builderPayload.totais = {};
    builderPayload.totais.rtc = {
      IBSCBSTot: respostaRtc.total.tribCalc.IBSCBSTot || null,
      ISTot: respostaRtc.total.tribCalc.ISTot || null
    };
  }

  return builderPayload;
}

export default {
  formatarDhFatoGerador,
  normalizarNcm,
  montarOperacao,
  aplicarResultado
};
