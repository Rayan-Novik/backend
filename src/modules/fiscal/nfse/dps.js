// NFS-e Padrão Nacional: montagem da DPS (Declaração de Prestação de Serviço) e do pedido de cancelamento.
// Leiaute oficial v1.02 (Portal NFS-e, gov.br/nfse): XSD em backend/nfse-nacional/oficial/xsd/1.02 e
// regras de negócio do Anexo I (RN DPS_NFS-e 1.02). A ordem dos elementos segue o XSD (TCInfDPS).

export const NS_NFSE = 'http://www.sped.fazenda.gov.br/nfse';
export const VERSAO_DPS = '1.02';
export const VER_APLIC = 'Azun-1.0';

export class ErroNFSe extends Error {
  constructor(mensagem, campo) {
    super(mensagem);
    this.name = 'ErroNFSe';
    this.campo = campo;
    this.status = 422;
  }
}

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const digitos = (s) => String(s ?? '').replace(/\D/g, '');
// Texto sem quebras e sem espaços nas pontas (o XSD não aceita espaço inicial/final nem elemento vazio)
const texto = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const tag = (nome, valor) => (valor === undefined || valor === null || valor === '' ? '' : `<${nome}>${esc(valor)}</${nome}>`);
const grupo = (nome, conteudo) => (conteudo ? `<${nome}>${conteudo}</${nome}>` : '');
export const dec2 = (n) => (Math.round(Number(n || 0) * 100) / 100).toFixed(2);

// Fuso da loja pela UF (o XSD exige o deslocamento no dhEmi: -02:00 a -05:00)
export function fusoDaUF(uf) {
  const u = String(uf || '').toUpperCase();
  if (u === 'AC') return -5;
  if (['AM', 'RR', 'RO', 'MT', 'MS'].includes(u)) return -4;
  return -3;
}

// Data e hora local no formato do XSD (AAAA-MM-DDThh:mm:ss-04:00). Um minuto para trás evita a
// rejeição E0008 (dhEmi à frente do relógio da Receita).
export function dataHoraLocal(uf, agora = new Date()) {
  const fuso = fusoDaUF(uf);
  const local = new Date(agora.getTime() - 60_000 + fuso * 3_600_000);
  const sinal = fuso < 0 ? '-' : '+';
  return `${local.toISOString().slice(0, 19)}${sinal}${String(Math.abs(fuso)).padStart(2, '0')}:00`;
}

export function validarCPF(cpf) {
  const c = digitos(cpf);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const dv = (n) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(c[i]) * (n + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === Number(c[9]) && dv(10) === Number(c[10]);
}

export function validarCNPJ(cnpj) {
  const c = digitos(cnpj);
  if (c.length !== 14 || /^(\d)\1{13}$/.test(c)) return false;
  const dv = (n) => {
    const pesos = n === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = pesos.reduce((acc, p, i) => acc + Number(c[i]) * p, 0);
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return dv(12) === Number(c[12]) && dv(13) === Number(c[13]);
}

// Id da DPS (TSIdDPS): "DPS" + município (7) + tipo de inscrição (1 = CPF, 2 = CNPJ) + inscrição (14)
// + série (5) + número (15)
export function montarIdDps({ cLocEmi, cnpj, cpf, serie, nDPS }) {
  const insc = cnpj ? `2${digitos(cnpj).padStart(14, '0')}` : `1${digitos(cpf).padStart(14, '0')}`;
  return `DPS${digitos(cLocEmi)}${insc}${String(serie).padStart(5, '0')}${String(nDPS).padStart(15, '0')}`;
}

function obrigatorio(valor, mensagem, campo) {
  if (valor === undefined || valor === null || valor === '') throw new ErroNFSe(mensagem, campo);
  return valor;
}

function montarPessoa(p) {
  const doc = digitos(p.cnpj || p.cpf);
  const docTag = doc.length === 14 ? tag('CNPJ', doc) : tag('CPF', doc);
  const e = p.endereco;
  let end = '';
  if (e && digitos(e.cMun).length === 7 && digitos(e.cep).length === 8 && e.xLgr && e.nro && e.xBairro) {
    end = grupo('end',
      grupo('endNac', tag('cMun', digitos(e.cMun)) + tag('CEP', digitos(e.cep)))
      + tag('xLgr', texto(e.xLgr, 255)) + tag('nro', texto(e.nro, 60))
      + tag('xCpl', texto(e.xCpl, 156)) + tag('xBairro', texto(e.xBairro, 60)));
  }
  const fone = digitos(p.fone);
  return docTag
    + tag('IM', texto(p.im, 15))
    + tag('xNome', texto(p.nome, 300))
    + end
    + (fone.length >= 6 && fone.length <= 20 ? tag('fone', fone) : '')
    + (p.email && /^\S+@\S+\.\S+$/.test(p.email) ? tag('email', texto(p.email, 80)) : '');
}

// Monta a DPS sem assinatura. Aplica as regras do Anexo I que dependem do regime da loja:
// - regApTribSN só para ME/EPP (opSimpNac 3); regEspTrib 0 para MEI
// - pAliq só quando a regra manda (ME/EPP com apuração pelo Simples e ISS retido)
// - total de tributos: MEI usa indTotTrib, ME/EPP usa pTotTribSN, não optante usa pTotTrib
// - grupo IBS/CBS obrigatório desde a competência 01/10/2026, e então o NBS também
export function montarDps(d) {
  const p = d.prestador || {};
  const s = d.servico || {};
  const iss = d.iss || {};
  const opSimpNac = Number(p.opSimpNac || 1);
  const regEspTrib = opSimpNac === 2 ? 0 : Number(p.regEspTrib || 0);
  const regApTribSN = opSimpNac === 3 ? Number(p.regApTribSN || 1) : null;
  const tribISSQN = Number(iss.tribISSQN || 1);
  const tpRetISSQN = tribISSQN === 1 && opSimpNac !== 2 && regEspTrib === 0 ? Number(iss.tpRetISSQN || 1) : 1;

  const cLocEmi = digitos(obrigatorio(d.cLocEmi, 'Informe o código IBGE do município da loja (Dados da Empresa).', 'cLocEmi'));
  if (cLocEmi.length !== 7) throw new ErroNFSe('O código IBGE do município da loja deve ter 7 números.', 'cLocEmi');
  const cnpj = digitos(p.cnpj);
  const cpf = digitos(p.cpf);
  if (!cnpj && !cpf) throw new ErroNFSe('Informe o CNPJ da loja (Dados da Empresa).', 'prestador');
  if (cnpj && !validarCNPJ(cnpj)) throw new ErroNFSe('O CNPJ da loja está inválido. Confira em Dados da Empresa.', 'prestador');

  const serie = Number(d.serie || 1);
  const nDPS = Number(obrigatorio(d.nDPS, 'Número da DPS não reservado.', 'nDPS'));
  const dCompet = obrigatorio(d.dCompet, 'Informe a data de competência.', 'dCompet');
  const dhEmi = d.dhEmi || dataHoraLocal(p.uf);
  if (dCompet > dhEmi.slice(0, 10)) throw new ErroNFSe('A data de competência não pode ser depois da data de emissão.', 'dCompet');

  const cTribNac = digitos(s.cTribNac);
  if (cTribNac.length !== 6) throw new ErroNFSe('Escolha o código do serviço (lista nacional, 6 números) no serviço ou na configuração da NFS-e.', 'cTribNac');
  const cNBS = digitos(s.cNBS);
  const xDescServ = texto(s.xDescServ, 2000);
  if (!xDescServ) throw new ErroNFSe('Escreva a descrição do serviço prestado.', 'xDescServ');
  const cTribMun = digitos(s.cTribMun);
  const cLocPrestacao = digitos(s.cLocPrestacao || cLocEmi);

  const vServ = Number(d.valores?.vServ || 0);
  if (!(vServ > 0)) throw new ErroNFSe('O valor do serviço precisa ser maior que zero.', 'vServ');
  const vDescIncond = Number(d.valores?.vDescIncond || 0);
  if (vDescIncond < 0 || vDescIncond >= vServ) throw new ErroNFSe('O desconto não pode ser igual ou maior que o valor do serviço.', 'vDescIncond');

  // Alíquota do ISS (pAliq): só nos casos em que o Anexo I exige (convênio do município ativo)
  const informarAliq = tribISSQN === 1 && regEspTrib === 0 && opSimpNac === 3 && regApTribSN === 1 && tpRetISSQN !== 1;
  let pAliq = null;
  if (informarAliq) {
    pAliq = Number(iss.pAliq || 0);
    if (!(pAliq >= 1.8 && pAliq <= 5)) throw new ErroNFSe('Com ISS retido, informe a alíquota do ISS entre 1,80% e 5,00%.', 'pAliq');
  }

  // Total aproximado de tributos (Lei 12.741)
  let totTrib;
  if (opSimpNac === 2) {
    totTrib = tag('indTotTrib', '0');
  } else if (opSimpNac === 3) {
    const pSN = d.totTrib?.pTotTribSN;
    if (pSN === undefined || pSN === null || pSN === '') {
      throw new ErroNFSe('Informe a alíquota do Simples Nacional da loja (em Configurar NFS-e). Ela sai na nota como total aproximado de tributos.', 'pTotTribSN');
    }
    totTrib = tag('pTotTribSN', dec2(pSN));
  } else {
    const t = d.totTrib || {};
    totTrib = grupo('pTotTrib', tag('pTotTribFed', dec2(t.fed)) + tag('pTotTribEst', dec2(t.est)) + tag('pTotTribMun', dec2(t.mun)));
  }

  // IBS/CBS (Reforma Tributária)
  const ib = d.ibscbs || {};
  const obrigaIbsCbs = dCompet >= '2026-10-01';
  let ibscbs = '';
  if (obrigaIbsCbs || ib.cst) {
    const cst = digitos(ib.cst);
    const cClassTrib = digitos(ib.cClassTrib);
    const cIndOp = digitos(ib.cIndOp);
    if (cst.length !== 3) throw new ErroNFSe('Informe o CST do IBS/CBS do serviço (3 números).', 'cst');
    if (cClassTrib.length !== 6 || !cClassTrib.startsWith(cst)) throw new ErroNFSe('A classificação tributária do IBS/CBS (cClassTrib) deve ter 6 números e começar pelo CST.', 'cClassTrib');
    if (cIndOp.length !== 6) throw new ErroNFSe('Escolha o tipo da operação do IBS/CBS (indicador da operação) no serviço ou na configuração da NFS-e.', 'cIndOp');
    if (cNBS.length !== 9) throw new ErroNFSe('Informe o código NBS do serviço (9 números). Ele é obrigatório junto com o IBS/CBS.', 'cNBS');
    ibscbs = grupo('IBSCBS',
      tag('indFinal', ib.indFinal === 0 ? '0' : '1')
      + tag('cIndOp', cIndOp)
      + grupo('valores', grupo('trib', tag('CST', cst) + tag('cClassTrib', cClassTrib))));
  } else if (cNBS && cNBS.length !== 9) {
    throw new ErroNFSe('O código NBS do serviço deve ter 9 números.', 'cNBS');
  }

  // Tomador (cliente): opcional para consumidor não identificado
  let toma = '';
  const t = d.tomador;
  if (t && digitos(t.cnpj || t.cpf)) {
    const doc = digitos(t.cnpj || t.cpf);
    if (doc.length === 11 && !validarCPF(doc)) throw new ErroNFSe('O CPF do cliente está inválido.', 'tomador');
    if (doc.length === 14 && !validarCNPJ(doc)) throw new ErroNFSe('O CNPJ do cliente está inválido.', 'tomador');
    if (doc.length !== 11 && doc.length !== 14) throw new ErroNFSe('O documento do cliente deve ser um CPF ou CNPJ.', 'tomador');
    if (doc === cnpj) throw new ErroNFSe('O cliente não pode ter o mesmo CNPJ da loja.', 'tomador');
    toma = grupo('toma', montarPessoa({ ...t, nome: t.nome || 'Cliente' }));
  } else if (tpRetISSQN !== 1) {
    throw new ErroNFSe('Com ISS retido pelo cliente, informe o CPF ou CNPJ do cliente.', 'tomador');
  }

  const idDps = montarIdDps({ cLocEmi, cnpj, cpf, serie, nDPS });

  const prest = grupo('prest',
    (cnpj ? tag('CNPJ', cnpj) : tag('CPF', cpf))
    + tag('IM', texto(digitos(p.im) ? p.im : '', 15))
    + (digitos(p.fone).length >= 6 ? tag('fone', digitos(p.fone).slice(0, 20)) : '')
    + (p.email && /^\S+@\S+\.\S+$/.test(p.email) ? tag('email', texto(p.email, 80)) : '')
    + grupo('regTrib', tag('opSimpNac', opSimpNac) + (regApTribSN ? tag('regApTribSN', regApTribSN) : '') + tag('regEspTrib', regEspTrib)));

  const serv = grupo('serv',
    grupo('locPrest', tag('cLocPrestacao', cLocPrestacao))
    + grupo('cServ',
      tag('cTribNac', cTribNac)
      + (cTribMun && cTribMun !== '000' && opSimpNac !== 2 ? tag('cTribMun', cTribMun.padStart(3, '0').slice(-3)) : '')
      + (cNBS ? tag('cNBS', cNBS) : '')
      + (s.cIntContrib ? tag('cIntContrib', String(s.cIntContrib).replace(/[^a-zA-Z0-9]/g, '').slice(0, 20)) : '')
      + tag('xDescServ', xDescServ)));

  const valores = grupo('valores',
    grupo('vServPrest', tag('vServ', dec2(vServ)))
    + (vDescIncond > 0 ? grupo('vDescCondIncond', tag('vDescIncond', dec2(vDescIncond))) : '')
    + grupo('trib',
      grupo('tribMun', tag('tribISSQN', tribISSQN) + tag('tpRetISSQN', tpRetISSQN) + (pAliq !== null ? tag('pAliq', dec2(pAliq)) : ''))
      + grupo('totTrib', totTrib)));

  const infDPS = `<infDPS Id="${idDps}">`
    + tag('tpAmb', Number(d.tpAmb) === 1 ? '1' : '2')
    + tag('dhEmi', dhEmi)
    + tag('verAplic', VER_APLIC)
    + tag('serie', serie)
    + tag('nDPS', nDPS)
    + tag('dCompet', dCompet)
    + tag('tpEmit', '1')
    + tag('finNFSe', '0')
    + tag('cLocEmi', cLocEmi)
    + prest
    + toma
    + tag('indDest', '0')
    + serv
    + valores
    + ibscbs
    + '</infDPS>';

  const xml = `<DPS xmlns="${NS_NFSE}" versao="${VERSAO_DPS}">${infDPS}</DPS>`;
  return { xml, idDps, pAliq, tpRetISSQN, vServ };
}

// Pedido de registro do evento de cancelamento (e101101). cMotivo: 1 erro na emissão, 2 serviço não
// prestado, 9 outros. xMotivo: de 15 a 255 caracteres.
export function montarPedidoCancelamento({ tpAmb, chave, cnpjAutor, cpfAutor, cMotivo, xMotivo, uf }) {
  const ch = String(chave || '');
  if (!/^[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]$/.test(ch)) throw new ErroNFSe('Chave de acesso da NFS-e inválida.', 'chave');
  const motivo = texto(xMotivo, 255);
  if (motivo.length < 15) throw new ErroNFSe('Escreva o motivo do cancelamento com pelo menos 15 letras.', 'xMotivo');
  const cod = String(cMotivo || '1');
  if (!['1', '2', '9'].includes(cod)) throw new ErroNFSe('Motivo de cancelamento inválido.', 'cMotivo');
  const id = `PRE${ch}101101`;
  const autor = cnpjAutor ? tag('CNPJAutor', digitos(cnpjAutor)) : tag('CPFAutor', digitos(cpfAutor));
  const inf = `<infPedReg Id="${id}">`
    + tag('tpAmb', Number(tpAmb) === 1 ? '1' : '2')
    + tag('verAplic', VER_APLIC)
    + tag('dhEvento', dataHoraLocal(uf))
    + autor
    + tag('chNFSe', ch)
    + grupo('e101101', tag('xDesc', 'Cancelamento de NFS-e') + tag('cMotivo', cod) + tag('xMotivo', motivo))
    + '</infPedReg>';
  return { xml: `<pedRegEvento xmlns="${NS_NFSE}" versao="${VERSAO_DPS}">${inf}</pedRegEvento>`, id };
}
