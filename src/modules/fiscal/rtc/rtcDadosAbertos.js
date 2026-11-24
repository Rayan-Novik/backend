import { executeRequest, getBaseUrl } from './rtcClient.js';

/**
 * Módulo de Dados Abertos da Calculadora RTC (Receita Federal / Serpro)
 * Fornece tabelas de CST (IBS/CBS e IS), Classificações Tributárias (cClassTrib),
 * NBS aplicáveis, validação de NCM e fundamentações legais da LC 214/2025.
 * 
 * Implementação resiliente com cache em memória (TTL 6 horas) e zero exceptions não tratadas.
 */

const cache = new Map();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas

function getHojeISO() {
  return new Date().toISOString().split('T')[0];
}

function getFromCache(key) {
  const cached = cache.get(key);
  if (!cached) return null;
  if (Date.now() > cached.expiresAt) {
    cache.delete(key);
    return null;
  }
  return cached.data;
}

function setToCache(key, data) {
  cache.set(key, {
    data,
    expiresAt: Date.now() + CACHE_TTL_MS
  });
}

/**
 * Consulta genérica com cache em memória
 */
async function cachedGet(pathWithQuery) {
  const cached = getFromCache(pathWithQuery);
  if (cached) {
    return { ok: true, data: cached, fromCache: true };
  }

  const baseUrl = getBaseUrl();
  const url = `${baseUrl}${pathWithQuery}`;

  const res = await executeRequest({
    method: 'GET',
    url,
    headers: { 'Accept': 'application/json' }
  });

  if (res.ok && res.data !== undefined) {
    setToCache(pathWithQuery, res.data);
    return { ok: true, data: res.data, fromCache: false };
  }

  return res;
}

/**
 * 1) Listar CST de CBS e IBS
 * GET /dados-abertos/situacoes-tributarias/cbs-ibs?siglaDfe=NFE&data=AAAA-MM-DD
 */
export async function listarCstIbsCbs(data = getHojeISO(), siglaDfe = 'NFE') {
  try {
    const path = `/dados-abertos/situacoes-tributarias/cbs-ibs?siglaDfe=${encodeURIComponent(siglaDfe)}&data=${encodeURIComponent(data)}`;
    const res = await cachedGet(path);

    if (!res.ok || !Array.isArray(res.data)) {
      return { ok: false, items: [], motivo: res.motivo || 'FALHA_CONSULTA' };
    }

    const items = res.data.map((c) => ({
      codigo: c.codigo,
      descricao: c.descricao,
      value: c.codigo,
      label: `${c.codigo} - ${c.descricao}`,
      classificacoesTributarias: Array.isArray(c.classificacoesTributarias)
        ? c.classificacoesTributarias.map((ct) => ({
            codigo: ct.codigo,
            descricao: ct.descricao,
            value: ct.codigo,
            label: `${ct.codigo} - ${ct.descricao}`
          }))
        : []
    }));

    return { ok: true, items, data: items };
  } catch (err) {
    return { ok: false, items: [], erro: err.message };
  }
}

/**
 * 2) Listar Classificações Tributárias por CST de CBS/IBS
 * GET /dados-abertos/classificacoes-tributarias/cbs-ibs/{cst}?data=AAAA-MM-DD
 */
export async function listarClassTribPorCst(cst, data = getHojeISO()) {
  try {
    if (!cst) {
      return { ok: false, items: [], mensagem: 'CST não informado' };
    }

    const path = `/dados-abertos/classificacoes-tributarias/cbs-ibs/${encodeURIComponent(cst)}?data=${encodeURIComponent(data)}`;
    const res = await cachedGet(path);

    if (!res.ok || !Array.isArray(res.data)) {
      return { ok: false, items: [], motivo: res.motivo || 'FALHA_CONSULTA' };
    }

    const items = res.data.map((ct) => ({
      ...ct,
      value: ct.codigo,
      label: `${ct.codigo} - ${ct.descricao}`
    }));

    return { ok: true, items, data: items };
  } catch (err) {
    return { ok: false, items: [], erro: err.message };
  }
}

/**
 * Helper interno: Obter tabela de Fundamentações Legais da LC 214
 * GET /dados-abertos/fundamentacoes-legais?data=AAAA-MM-DD
 */
export async function obterFundamentacoes(data = getHojeISO()) {
  try {
    const path = `/dados-abertos/fundamentacoes-legais?data=${encodeURIComponent(data)}`;
    const res = await cachedGet(path);

    if (!res.ok || !Array.isArray(res.data)) {
      return {};
    }

    const map = {};
    for (const f of res.data) {
      if (f.codigoClassificacaoTributaria) {
        map[f.codigoClassificacaoTributaria] = {
          texto: f.texto,
          textoCurto: f.textoCurto,
          referenciaNormativa: f.referenciaNormativa,
          codigoSituacaoTributaria: f.codigoSituacaoTributaria,
          descricaoSituacaoTributaria: f.descricaoSituacaoTributaria
        };
      }
    }
    return map;
  } catch {
    return {};
  }
}

/**
 * 3) Validar e obter detalhes da Classificação Tributária (cClassTrib)
 * GET /dados-abertos/classificacoes-tributarias/cbs-ibs/class-trib/{cClassTrib}?data=AAAA-MM-DD
 */
export async function validarClassTrib(cClassTrib, data = getHojeISO()) {
  try {
    if (!cClassTrib) {
      return { ok: false, data: null, mensagem: 'cClassTrib não informado' };
    }

    const path = `/dados-abertos/classificacoes-tributarias/cbs-ibs/class-trib/${encodeURIComponent(cClassTrib)}?data=${encodeURIComponent(data)}`;
    const [res, fundMap] = await Promise.all([
      cachedGet(path),
      obterFundamentacoes(data)
    ]);

    if (!res.ok || !res.data) {
      return { ok: false, data: null, motivo: res.motivo || 'NAO_ENCONTRADO' };
    }

    const detalhes = res.data;
    const fundamentacao = fundMap[cClassTrib] || null;

    // Determina se exige preenchimento do grupo IBS/CBS na NF-e/NFC-e
    // De acordo com a NT 2025.002 e LC 214, se exigir grupo de desoneração específica ou se for
    // operação tributada/reduzida/alíquota zero, exige gIBSCBS. Apenas não-incidências totais dispensam.
    const exigeGrupoIbsCbs = !detalhes.exigeGrupoDesoneracao && detalhes.tipoAliquota !== 'Sem incidência';

    const enriched = {
      ...detalhes,
      fundamentacao,
      exigeGrupoIbsCbs
    };

    return { ok: true, data: enriched };
  } catch (err) {
    return { ok: false, data: null, erro: err.message };
  }
}

/**
 * 4) Listar NBS Aplicáveis a uma Classificação Tributária
 * GET /dados-abertos/nbs-aplicaveis?cClassTrib={cClassTrib}&data=AAAA-MM-DD
 */
export async function listarNbsAplicaveis(cClassTrib, data = getHojeISO()) {
  try {
    if (!cClassTrib) {
      return { ok: false, items: [], mensagem: 'cClassTrib não informado' };
    }

    const path = `/dados-abertos/nbs-aplicaveis?cClassTrib=${encodeURIComponent(cClassTrib)}&data=${encodeURIComponent(data)}`;
    const res = await cachedGet(path);

    if (!res.ok || !Array.isArray(res.data)) {
      return { ok: false, items: [], motivo: res.motivo || 'FALHA_CONSULTA' };
    }

    const items = res.data.map((n) => ({
      codigo: n.codigo,
      descricao: n.descricao,
      value: n.codigo,
      label: `${n.codigo} - ${n.descricao}`
    }));

    return { ok: true, items, data: items };
  } catch (err) {
    return { ok: false, items: [], erro: err.message };
  }
}

/**
 * 5) Validar código NCM
 * GET /dados-abertos/ncm?ncm={ncm}&data=AAAA-MM-DD
 */
export async function validarNcm(ncm, data = getHojeISO()) {
  try {
    const rawNcm = String(ncm || '').replace(/\D/g, '');
    if (!rawNcm || rawNcm.length < 8) {
      return { ok: true, valido: false, mensagem: 'NCM deve conter 8 dígitos numéricos' };
    }

    const path = `/dados-abertos/ncm?ncm=${encodeURIComponent(rawNcm)}&data=${encodeURIComponent(data)}`;
    const res = await cachedGet(path);

    if (res.ok && res.data) {
      return {
        ok: true,
        valido: true,
        data: res.data,
        mensagem: 'NCM válida na base oficial da Receita Federal'
      };
    }

    if (res.status === 404) {
      return {
        ok: true,
        valido: false,
        data: null,
        mensagem: 'NCM não encontrada para a data informada na base da RTC'
      };
    }

    // Se houve erro de conexão com a calculadora, informar sem explodir
    return {
      ok: false,
      valido: null,
      motivo: res.motivo || 'INDISPONIVEL',
      mensagem: res.mensagem || 'Calculadora RTC indisponível para validação'
    };
  } catch (err) {
    return { ok: false, valido: null, erro: err.message };
  }
}

/**
 * 6) Listar CST do Imposto Seletivo (IS)
 * GET /dados-abertos/situacoes-tributarias/imposto-seletivo?data=AAAA-MM-DD
 */
export async function listarCstIS(data = getHojeISO()) {
  try {
    const path = `/dados-abertos/situacoes-tributarias/imposto-seletivo?data=${encodeURIComponent(data)}`;
    const res = await cachedGet(path);

    if (!res.ok || !Array.isArray(res.data)) {
      return { ok: false, items: [] };
    }

    const items = res.data.map((c) => ({
      codigo: c.codigo,
      descricao: c.descricao,
      value: c.codigo,
      label: `${c.codigo} - ${c.descricao}`
    }));

    return { ok: true, items, data: items };
  } catch (err) {
    return { ok: false, items: [], erro: err.message };
  }
}

/**
 * 7) Listar Classificações do Imposto Seletivo (IS)
 * GET /dados-abertos/classificacoes-tributarias/imposto-seletivo?data=AAAA-MM-DD
 */
export async function listarClassTribIS(data = getHojeISO()) {
  try {
    const path = `/dados-abertos/classificacoes-tributarias/imposto-seletivo?data=${encodeURIComponent(data)}`;
    const res = await cachedGet(path);

    if (!res.ok || !Array.isArray(res.data)) {
      return { ok: false, items: [] };
    }

    const items = res.data.map((c) => ({
      codigo: c.codigo,
      descricao: c.descricao,
      value: c.codigo,
      label: `${c.codigo} - ${c.descricao}`
    }));

    return { ok: true, items, data: items };
  } catch (err) {
    return { ok: false, items: [], erro: err.message };
  }
}

export function limparCacheDadosAbertos() {
  cache.clear();
}

export default {
  listarCstIbsCbs,
  listarClassTribPorCst,
  validarClassTrib,
  listarNbsAplicaveis,
  validarNcm,
  listarCstIS,
  listarClassTribIS,
  limparCacheDadosAbertos
};
