// Cliente da API da Sefin Nacional (NFS-e Padrão Nacional), com certificado A1 da loja (mTLS).
// O XML vai compactado (GZip) e em Base64 dentro de um JSON. Endereços oficiais (gov.br/nfse,
// "Documentação Atual"): produção v1.02 em https://sefin.nfse.gov.br/v2. Podem ser trocados por
// variável de ambiente sem mudar o código.
import axios from 'axios';
import https from 'https';
import zlib from 'zlib';

export const URL_SEFIN = {
  1: process.env.NFSE_SEFIN_URL_PRODUCAO || 'https://sefin.nfse.gov.br/v2',
  2: process.env.NFSE_SEFIN_URL_HOMOLOGACAO || 'https://sefin.producaorestrita.nfse.gov.br/SefinNacional',
};

// A Receita exige a declaração de UTF-8 no início do XML (rejeição E1229)
const comDeclaracao = (xml) => (String(xml).startsWith('<?xml') ? xml : `<?xml version="1.0" encoding="UTF-8"?>${xml}`);
export const gzipB64 = (xml) => zlib.gzipSync(Buffer.from(comDeclaracao(xml), 'utf8')).toString('base64');
export const deGzipB64 = (b64) => (b64 ? zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8') : null);

// Campo de um objeto sem diferenciar maiúsculas (a API devolve "Codigo"/"codigo" conforme a rota)
const campo = (obj, nome) => {
  if (!obj || typeof obj !== 'object') return undefined;
  const k = Object.keys(obj).find((x) => x.toLowerCase() === nome.toLowerCase());
  return k ? obj[k] : undefined;
};

// Junta os erros da resposta ("erros" na emissão, "erro" nas consultas e eventos) em texto simples
export function lerErros(data) {
  const lista = [];
  const add = (e) => {
    if (!e) return;
    if (Array.isArray(e)) return e.forEach(add);
    if (typeof e === 'string') return lista.push({ codigo: null, descricao: e });
    lista.push({
      codigo: campo(e, 'Codigo') || null,
      descricao: [campo(e, 'Descricao'), campo(e, 'Complemento')].filter(Boolean).join(' - ') || JSON.stringify(e),
    });
  };
  add(campo(data, 'erros'));
  add(campo(data, 'erro'));
  if (!lista.length && typeof data === 'string' && data.trim()) lista.push({ codigo: null, descricao: data.trim().slice(0, 500) });
  return lista;
}

function cliente(ambiente, pfxBase64, senha) {
  const httpsAgent = new https.Agent({
    pfx: Buffer.from(pfxBase64, 'base64'),
    passphrase: senha,
    // Por padrão confere o certificado do servidor da Receita; NFSE_TLS_INSEGURO=1 desliga (só para teste)
    rejectUnauthorized: process.env.NFSE_TLS_INSEGURO !== '1',
  });
  return axios.create({
    baseURL: URL_SEFIN[ambiente === 1 ? 1 : 2],
    httpsAgent,
    timeout: Number(process.env.NFSE_TIMEOUT_MS || 30000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    validateStatus: () => true,
  });
}

// Resultado padronizado: { ok, http, semResposta, data, erros }
async function chamar(fn) {
  try {
    const r = await fn();
    const ok = r.status >= 200 && r.status < 300;
    return { ok, http: r.status, semResposta: false, data: r.data, erros: ok ? [] : lerErros(r.data) };
  } catch (e) {
    // Sem resposta (tempo esgotado, rede, TLS): a nota pode ter sido gerada; consultar antes de reenviar
    return { ok: false, http: null, semResposta: true, data: null, erros: [{ codigo: e.code || null, descricao: e.message }] };
  }
}

export const SefinNacional = {
  emitir: (ambiente, pfx, senha, xmlDpsAssinado) =>
    chamar(() => cliente(ambiente, pfx, senha).post('/nfse', { dpsXmlGZipB64: gzipB64(xmlDpsAssinado) })),

  consultarNFSe: (ambiente, pfx, senha, chave) =>
    chamar(() => cliente(ambiente, pfx, senha).get(`/nfse/${encodeURIComponent(chave)}`)),

  // A consulta pela DPS usa o Id sem o prefixo "DPS" (42 posições); com o prefixo a API devolve E2400
  consultarDps: (ambiente, pfx, senha, idDps) =>
    chamar(() => cliente(ambiente, pfx, senha).get(`/dps/${encodeURIComponent(String(idDps).replace(/^DPS/, ''))}`)),

  registrarEvento: (ambiente, pfx, senha, chave, xmlPedidoAssinado) =>
    chamar(() => cliente(ambiente, pfx, senha).post(`/nfse/${encodeURIComponent(chave)}/eventos`, {
      pedidoRegistroEventoXmlGZipB64: gzipB64(xmlPedidoAssinado),
    })),

  campo,
};
