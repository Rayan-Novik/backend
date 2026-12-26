// =============================================================================
// PACOTE DO CONTADOR
// Junta, por mês ou ano, tudo o que o contador precisa para o Simples Nacional
// (PGDAS-D / DEFIS) e para conferir a escrita fiscal:
//   - XMLs de distribuição das notas emitidas (NF-e / NFC-e, com protocolo)
//   - XMLs oficiais de cancelamento e carta de correção (procEventoNFe)
//   - XMLs das notas de compra importadas
//   - Resumo por CFOP e CST/CSOSN (calculado a partir dos próprios XMLs)
//   - Lista de notas, inutilizações e pendências
// =============================================================================
import prisma from '../../../config/prisma.js';
import { NFePhpAdapter } from '../adapters/NFePhpAdapter.js';
import { decrypt } from '../shared/encryption.js';
import { criarZip } from './zip.js';

// ---------- Período e fuso ----------
const FUSO_UF = { AC: '-05:00', AM: '-04:00', RR: '-04:00', RO: '-04:00', MT: '-04:00', MS: '-04:00' };
const fusoDaUf = (uf) => FUSO_UF[String(uf || '').toUpperCase()] || '-03:00';

export function interpretarPeriodo(periodo, uf) {
  const p = String(periodo || '').trim();
  const fuso = fusoDaUf(uf);
  let inicio, fim, tipo;
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) {
    const [a, m] = p.split('-').map(Number);
    const prox = m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`;
    inicio = new Date(`${p}-01T00:00:00${fuso}`);
    fim = new Date(`${prox}-01T00:00:00${fuso}`);
    tipo = 'MENSAL';
  } else if (/^\d{4}$/.test(p)) {
    inicio = new Date(`${p}-01-01T00:00:00${fuso}`);
    fim = new Date(`${Number(p) + 1}-01-01T00:00:00${fuso}`);
    tipo = 'ANUAL';
  } else {
    throw new Error('Período inválido. Use AAAA-MM (mensal) ou AAAA (anual).');
  }
  return { periodo: p, tipo, inicio, fim, fuso };
}

const mesLocal = (data, fuso) => {
  const h = Number(fuso.slice(0, 3));
  const d = new Date(new Date(data).getTime() + h * 3600000);
  return d.toISOString().slice(0, 7);
};
const dataLocal = (data, fuso) => {
  const h = Number(fuso.slice(0, 3));
  const d = new Date(new Date(data).getTime() + h * 3600000);
  const iso = d.toISOString();
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 19)}`;
};

// ---------- Leitura do XML ----------
const bloco = (xml, tag) => {
  const m = String(xml || '').match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  return m ? m[1] : '';
};
const valor = (xml, tag) => {
  const v = bloco(xml, tag);
  return v ? Number(v) : 0;
};
const texto = (xml, tag) => bloco(xml, tag).trim();
const centavos = (n) => Math.round(Number(n || 0) * 100);

/** Lê os itens e totais de uma NF-e/NFC-e direto do XML (a fonte oficial). */
export function lerXmlNota(xml) {
  const itens = [];
  for (const m of String(xml).matchAll(/<det\s[^>]*>([\s\S]*?)<\/det>/g)) {
    const det = m[1];
    const prod = bloco(det, 'prod');
    const icms = bloco(det, 'ICMS');
    const ibscbs = bloco(det, 'IBSCBS');
    itens.push({
      cfop: texto(prod, 'CFOP'),
      cst: texto(icms, 'CSOSN') || texto(icms, 'CST'),
      cstIbs: texto(ibscbs, 'CST'),
      cClassTrib: texto(ibscbs, 'cClassTrib'),
      vProd: valor(prod, 'vProd'),
      vDesc: valor(prod, 'vDesc'),
      vFrete: valor(prod, 'vFrete'),
      vOutro: valor(prod, 'vOutro'),
      vSeg: valor(prod, 'vSeg'),
      vBC: valor(icms, 'vBC'),
      vICMS: valor(icms, 'vICMS'),
      vICMSST: valor(icms, 'vICMSST'),
      vPIS: valor(bloco(det, 'PIS'), 'vPIS'),
      vCOFINS: valor(bloco(det, 'COFINS'), 'vCOFINS'),
      vIPI: valor(bloco(det, 'IPI'), 'vIPI'),
      vIBS: valor(ibscbs, 'vIBS'),
      vCBS: valor(ibscbs, 'vCBS')
    });
  }
  const tot = bloco(xml, 'ICMSTot');
  return {
    itens,
    vNF: valor(tot, 'vNF'),
    vProd: valor(tot, 'vProd'),
    dhEmi: texto(bloco(xml, 'ide'), 'dhEmi'),
    temProtocolo: /<nfeProc[\s>]/.test(xml) && /<protNFe[\s>]/.test(xml),
    chave: (String(xml).match(/Id="NFe(\d{44})"/) || [])[1] || null
  };
}

// ---------- CSV (Excel em português: ";" e vírgula decimal) ----------
const num = (n) => (Math.round(Number(n || 0) * 100) / 100).toFixed(2).replace('.', ',');
const cel = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (cabecalho, linhas) => '\uFEFF' + [cabecalho, ...linhas].map(l => l.map(cel).join(';')).join('\r\n') + '\r\n';

const MODELO_NOME = { '55': 'NF-e', '65': 'NFC-e' };
const SITUACAO = { AUTORIZADA: 'Autorizada', CANCELADA: 'Cancelada', DENEGADA: 'Denegada' };

// ---------- Coleta ----------
async function carregarDados(tenant_id, periodo, ambiente) {
  const empresa = await prisma.fiscal_empresas.findFirst({ where: { tenant_id: String(tenant_id) } });
  if (!empresa) throw new Error('Cadastre os dados fiscais da empresa antes de gerar o pacote.');
  const P = interpretarPeriodo(periodo, empresa.uf);

  const notas = await prisma.fiscal_notas.findMany({
    where: {
      tenant_id: String(tenant_id),
      ambiente: Number(ambiente),
      data_emissao: { gte: P.inicio, lt: P.fim }
    },
    include: { eventos: true, serie: { select: { serie: true } } },
    orderBy: [{ modelo: 'asc' }, { numero: 'asc' }]
  });

  // Compras: a data que vale é a de emissão do XML do fornecedor (dhEmi); a busca usa uma janela maior
  const janelaIni = new Date(P.inicio.getTime() - 120 * 86400000);
  const entradasBrutas = await prisma.notas_fiscais.findMany({
    where: { id_tenant: Number(tenant_id), tipo_operacao: 'ENTRADA', data_emissao: { gte: janelaIni } },
    include: { fornecedores: true },
    orderBy: { data_emissao: 'asc' }
  });
  const entradas = entradasBrutas
    .map(e => {
      const dh = texto(bloco(e.xml_gerado || '', 'ide'), 'dhEmi');
      const emissao = dh ? new Date(dh) : e.data_emissao;
      return { ...e, emissao_xml: emissao };
    })
    .filter(e => e.emissao_xml >= P.inicio && e.emissao_xml < P.fim);

  const inutBrutas = await prisma.fiscal_inutilizacoes.findMany({
    where: { tenant_id: String(tenant_id), created_at: { gte: P.inicio, lt: P.fim } }
  });
  const series = inutBrutas.length
    ? await prisma.fiscal_series.findMany({ where: { id: { in: [...new Set(inutBrutas.map(i => i.serie_id))] } }, select: { id: true, serie: true, modelo: true } })
    : [];
  const inutilizacoes = inutBrutas.map(i => ({ ...i, serie: series.find(x => x.id === i.serie_id) || null }));

  return { empresa, P, notas, entradas, inutilizacoes };
}

const eventoProtocolado = (nota, tipo) =>
  (nota.eventos || []).find(e => e.tipo === tipo && /<procEventoNFe[\s>]/.test(e.payload_xml_retorno || ''));

// ---------- Análise ----------
export async function montarResumo(tenant_id, periodo, ambiente = 1) {
  const { empresa, P, notas, entradas, inutilizacoes } = await carregarDados(tenant_id, periodo, ambiente);
  const validas = notas.filter(n => ['AUTORIZADA', 'CANCELADA', 'DENEGADA'].includes(n.status));
  const pendentes = notas.filter(n => !['AUTORIZADA', 'CANCELADA', 'DENEGADA', 'INUTILIZADA'].includes(n.status));

  const grupos = new Map();
  const porMes = new Map();
  const problemas = [];
  let totalVendas = 0, totalCanceladas = 0, qtdAut = 0, qtdCanc = 0, semProtocolo = 0, cancSemEvento = 0;

  for (const n of validas) {
    const xml = n.xml_autorizado || n.xml_assinado || '';
    const nomeNota = `${MODELO_NOME[n.modelo] || n.modelo} nº ${n.numero}`;
    if (!xml) {
      problemas.push({ nivel: 'erro', nota: nomeNota, problema: 'Nota sem XML salvo no sistema.' });
      continue;
    }
    const lido = lerXmlNota(xml);
    if (!lido.temProtocolo) semProtocolo++;
    if (n.status === 'CANCELADA') {
      qtdCanc++;
      totalCanceladas += lido.vNF;
      if (!eventoProtocolado(n, 'CANCELAMENTO')) cancSemEvento++;
      continue; // nota cancelada não entra no faturamento
    }
    if (n.status === 'DENEGADA') continue;

    qtdAut++;
    totalVendas += lido.vNF;
    // Conferência: soma dos itens bate com o total da nota?
    const somaItens = lido.itens.reduce((s, i) => s + centavos(i.vProd) - centavos(i.vDesc) + centavos(i.vFrete) + centavos(i.vSeg) + centavos(i.vOutro) + centavos(i.vICMSST) + centavos(i.vIPI), 0);
    if (Math.abs(somaItens - centavos(lido.vNF)) > 1) {
      problemas.push({ nivel: 'aviso', nota: nomeNota, problema: `Total da nota (${num(lido.vNF)}) diferente da soma dos itens (${num(somaItens / 100)}). Confira o XML.` });
    }
    if (Math.abs(centavos(lido.vNF) - centavos(n.valor_total_nota)) > 1) {
      problemas.push({ nivel: 'aviso', nota: nomeNota, problema: `Valor no sistema (${num(n.valor_total_nota)}) diferente do XML (${num(lido.vNF)}). O pacote usa o valor do XML.` });
    }

    const mes = mesLocal(n.data_emissao, P.fuso);
    const m = porMes.get(mes) || { mes, qtd: 0, valor: 0 };
    m.qtd++; m.valor += lido.vNF; porMes.set(mes, m);

    const notaNoGrupo = new Set();
    for (const it of lido.itens) {
      const chave = `${n.modelo}|${it.cfop}|${it.cst}|${it.cstIbs}|${it.cClassTrib}`;
      const g = grupos.get(chave) || {
        modelo: MODELO_NOME[n.modelo] || n.modelo, cfop: it.cfop, cst: it.cst, cst_ibs_cbs: it.cstIbs, cClassTrib: it.cClassTrib, notas: 0, itens: 0,
        vProd: 0, vDesc: 0, vFrete: 0, vBC: 0, vICMS: 0, vICMSST: 0, vIPI: 0, vPIS: 0, vCOFINS: 0, vIBS: 0, vCBS: 0
      };
      if (!notaNoGrupo.has(chave)) { g.notas++; notaNoGrupo.add(chave); }
      g.itens++;
      for (const k of ['vProd', 'vDesc', 'vFrete', 'vBC', 'vICMS', 'vICMSST', 'vIPI', 'vPIS', 'vCOFINS', 'vIBS', 'vCBS']) g[k] += it[k];
      grupos.set(chave, g);
    }
  }

  if (semProtocolo) problemas.push({ nivel: 'aviso', nota: `${semProtocolo} nota(s)`, problema: 'XML salvo sem o protocolo da SEFAZ. Use "Buscar protocolos na SEFAZ" antes de enviar ao contador.' });
  if (cancSemEvento) problemas.push({ nivel: 'aviso', nota: `${cancSemEvento} cancelada(s)`, problema: 'Cancelamento sem o XML oficial do evento. Use "Buscar protocolos na SEFAZ".' });
  for (const n of pendentes) {
    problemas.push({
      nivel: n.status === 'CONTINGENCIA' ? 'erro' : 'aviso',
      nota: `${MODELO_NOME[n.modelo] || n.modelo} nº ${n.numero}`,
      problema: n.status === 'CONTINGENCIA'
        ? 'Emitida em contingência e ainda não transmitida à SEFAZ.'
        : `Situação "${n.status}": não é nota válida e ficou fora do pacote.${n.motivo_status_sefaz ? ' Motivo: ' + n.motivo_status_sefaz : ''}`
    });
  }
  const comprasSemXml = entradas.filter(e => !e.xml_gerado).length;
  if (comprasSemXml) problemas.push({ nivel: 'aviso', nota: `${comprasSemXml} compra(s)`, problema: 'Nota de compra registrada sem o XML do fornecedor.' });

  return {
    empresa: { razao_social: empresa.razao_social, cnpj: empresa.cnpj, uf: empresa.uf, regime: empresa.crt },
    periodo: P.periodo, tipo: P.tipo, ambiente: Number(ambiente),
    totais: {
      notas_autorizadas: qtdAut, valor_vendas: Math.round(totalVendas * 100) / 100,
      notas_canceladas: qtdCanc, valor_canceladas: Math.round(totalCanceladas * 100) / 100,
      compras: entradas.length, valor_compras: Math.round(entradas.reduce((s, e) => s + Number(e.valor_total || 0), 0) * 100) / 100,
      inutilizacoes: inutilizacoes.length, pendentes: pendentes.length,
      xml_sem_protocolo: semProtocolo, canceladas_sem_evento: cancSemEvento
    },
    por_cfop: [...grupos.values()].sort((a, b) => (a.modelo + a.cfop + a.cst + a.cst_ibs_cbs).localeCompare(b.modelo + b.cfop + b.cst + b.cst_ibs_cbs)),
    por_mes: [...porMes.values()].sort((a, b) => a.mes.localeCompare(b.mes)),
    problemas,
    _interno: { empresa, P, notas: validas, pendentes, entradas, inutilizacoes }
  };
}

// ---------- ZIP ----------
export async function gerarPacote(tenant_id, periodo, ambiente = 1) {
  const r = await montarResumo(tenant_id, periodo, ambiente);
  const { empresa, P, notas, pendentes, entradas, inutilizacoes } = r._interno;
  const arquivos = [];
  const pasta = (n) => `XML/${MODELO_NOME[n.modelo] || 'modelo-' + n.modelo}`;

  // XMLs das notas emitidas
  for (const n of notas) {
    const xml = n.xml_autorizado || n.xml_assinado;
    if (!xml) continue;
    const chave = n.chave_acesso || lerXmlNota(xml).chave || `numero-${n.numero}`;
    const sufixo = /<nfeProc[\s>]/.test(xml) ? 'procNFe' : 'NFe-SEM-PROTOCOLO';
    const sub = n.status === 'CANCELADA' ? 'canceladas' : n.status === 'DENEGADA' ? 'denegadas' : 'autorizadas';
    const mes = P.tipo === 'ANUAL' ? `${mesLocal(n.data_emissao, P.fuso)}/` : '';
    arquivos.push({ nome: `${pasta(n)}/${mes}${sub}/${chave}-${sufixo}.xml`, conteudo: xml });
    for (const ev of n.eventos || []) {
      if (!/<procEventoNFe[\s>]/.test(ev.payload_xml_retorno || '')) continue;
      const tipo = ev.tipo === 'CANCELAMENTO' ? 'cancelamento' : ev.tipo === 'CC_E' ? `carta-correcao-${ev.sequencial || 1}` : ev.tipo.toLowerCase();
      arquivos.push({ nome: `${pasta(n)}/${mes}${sub}/${chave}-${tipo}-procEventoNFe.xml`, conteudo: ev.payload_xml_retorno });
    }
  }
  // XMLs de compra
  for (const e of entradas) {
    if (!e.xml_gerado) continue;
    const mes = P.tipo === 'ANUAL' ? `${mesLocal(e.emissao_xml, P.fuso)}/` : '';
    arquivos.push({ nome: `XML/Compras/${mes}${e.chave_acesso || 'nota-' + e.numero_nota + '-' + e.id_nota}.xml`, conteudo: e.xml_gerado });
  }

  // Planilhas
  const cabGrupo = ['Modelo', 'CFOP', 'CST/CSOSN ICMS', 'CST IBS/CBS', 'cClassTrib', 'Qtd notas', 'Qtd itens', 'Valor produtos', 'Descontos', 'Frete', 'Base ICMS', 'ICMS', 'ICMS ST', 'IPI', 'PIS', 'COFINS', 'IBS', 'CBS'];
  arquivos.push({
    nome: 'resumo-por-cfop.csv',
    conteudo: csv(cabGrupo, r.por_cfop.map(g => [g.modelo, g.cfop, g.cst, g.cst_ibs_cbs, g.cClassTrib, g.notas, g.itens, num(g.vProd), num(g.vDesc), num(g.vFrete), num(g.vBC), num(g.vICMS), num(g.vICMSST), num(g.vIPI), num(g.vPIS), num(g.vCOFINS), num(g.vIBS), num(g.vCBS)]))
  });
  if (P.tipo === 'ANUAL') {
    arquivos.push({ nome: 'resumo-por-mes.csv', conteudo: csv(['Mês', 'Notas autorizadas', 'Valor vendido'], r.por_mes.map(m => [m.mes, m.qtd, num(m.valor)])) });
  }
  const destinatario = (xml) => {
    const d = bloco(xml, 'dest');
    return { doc: texto(d, 'CNPJ') || texto(d, 'CPF'), nome: texto(d, 'xNome'), uf: texto(bloco(d, 'enderDest'), 'UF') };
  };
  arquivos.push({
    nome: 'notas-emitidas.csv',
    conteudo: csv(
      ['Modelo', 'Série', 'Número', 'Data de emissão', 'Situação', 'Chave de acesso', 'Protocolo', 'Valor da nota', 'CPF/CNPJ do cliente', 'Nome do cliente', 'UF do cliente', 'Natureza da operação', 'XML com protocolo'],
      notas.map(n => {
        const xml = n.xml_autorizado || n.xml_assinado || '';
        const l = lerXmlNota(xml);
        const d = destinatario(xml);
        return [MODELO_NOME[n.modelo] || n.modelo, n.serie?.serie ?? '', n.numero, dataLocal(n.data_emissao, P.fuso), SITUACAO[n.status] || n.status,
          n.chave_acesso || l.chave || '', n.protocolo_autorizacao || '', num(l.vNF || n.valor_total_nota), d.doc, d.nome, d.uf, n.natureza_operacao, l.temProtocolo ? 'Sim' : 'NÃO'];
      })
    )
  });
  arquivos.push({
    nome: 'compras.csv',
    conteudo: csv(['Data de emissão (XML)', 'Data de entrada no sistema', 'Fornecedor', 'CNPJ fornecedor', 'Número', 'Série', 'Chave de acesso', 'Valor', 'XML'],
      entradas.map(e => [dataLocal(e.emissao_xml, P.fuso), dataLocal(e.data_emissao, P.fuso), e.fornecedores?.nome_loja || '', e.fornecedores?.cnpj || '', e.numero_nota ?? '', e.serie ?? '', e.chave_acesso || '', num(e.valor_total), e.xml_gerado ? 'Sim' : 'NÃO']))
  });
  if (inutilizacoes.length) {
    arquivos.push({
      nome: 'inutilizacoes.csv',
      conteudo: csv(['Modelo', 'Série', 'Número inicial', 'Número final', 'Justificativa', 'Protocolo', 'Situação', 'Data'],
        inutilizacoes.map(i => [MODELO_NOME[i.serie?.modelo] || i.serie?.modelo || '', i.serie?.serie ?? '', i.numero_inicial, i.numero_final, i.justificativa, i.protocolo_sefaz || '', i.status, dataLocal(i.created_at, P.fuso)]))
    });
  }
  if (r.problemas.length) {
    arquivos.push({ nome: 'pendencias.csv', conteudo: csv(['Gravidade', 'Nota', 'Problema'], r.problemas.map(p => [p.nivel === 'erro' ? 'ERRO' : 'Aviso', p.nota, p.problema])) });
  }

  const t = r.totais;
  const cnpjFmt = String(empresa.cnpj || '').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  const leia = [
    'PACOTE FISCAL PARA O CONTADOR',
    '=============================',
    `Empresa: ${empresa.razao_social} — CNPJ ${cnpjFmt} — ${empresa.uf}`,
    `Regime: ${empresa.crt}`,
    `Período: ${P.periodo} (${P.tipo === 'ANUAL' ? 'anual' : 'mensal'}), pela data de emissão, horário de ${empresa.uf} (UTC${P.fuso})`,
    `Ambiente: ${Number(ambiente) === 1 ? 'PRODUÇÃO' : 'HOMOLOGAÇÃO (TESTE — SEM VALOR FISCAL)'}`,
    `Gerado em: ${dataLocal(new Date(), P.fuso)}`,
    '',
    'TOTAIS (calculados a partir dos XMLs autorizados)',
    `  Notas autorizadas: ${t.notas_autorizadas}  — valor total: R$ ${num(t.valor_vendas)}`,
    `  Notas canceladas:  ${t.notas_canceladas}  — valor: R$ ${num(t.valor_canceladas)} (fora do faturamento)`,
    `  Notas de compra:   ${t.compras}  — valor: R$ ${num(t.valor_compras)}`,
    `  Inutilizações:     ${t.inutilizacoes}`,
    '',
    'CONTEÚDO',
    '  XML/NF-e e XML/NFC-e: XMLs das notas (autorizadas, canceladas) e eventos (procEventoNFe).',
    '  XML/Compras: XMLs das notas de compra importadas no sistema.',
    '  resumo-por-cfop.csv: totais por modelo, CFOP, CST/CSOSN do ICMS e CST/cClassTrib do IBS/CBS (só notas autorizadas).',
    P.tipo === 'ANUAL' ? '  resumo-por-mes.csv: faturamento mês a mês.' : null,
    '  notas-emitidas.csv: lista de todas as notas do período.',
    '  compras.csv: lista das notas de compra.',
    inutilizacoes.length ? '  inutilizacoes.csv: faixas de numeração inutilizadas.' : null,
    r.problemas.length ? `  pendencias.csv: ${r.problemas.length} ponto(s) a conferir — LEIA ANTES DE USAR.` : '  Nenhuma pendência encontrada.',
    '',
    'OBSERVAÇÕES',
    '  - Os valores do resumo são somados direto dos XMLs; em caso de dúvida, o XML é o documento oficial.',
    '  - Notas de compra só aparecem se foram importadas em "Entrada de Notas (XML)".',
    '  - Este pacote não substitui a apuração do contador (PGDAS-D, DEFIS ou EFD).'
  ].filter(l => l !== null).join('\r\n');
  arquivos.unshift({ nome: 'LEIA-ME.txt', conteudo: '\uFEFF' + leia + '\r\n' });

  const cnpj = String(empresa.cnpj || '').replace(/\D/g, '');
  const nomeArquivo = `contador-${cnpj}-${P.periodo}${Number(ambiente) === 1 ? '' : '-HOMOLOGACAO'}.zip`;
  return { nomeArquivo, zip: criarZip(arquivos), totalArquivos: arquivos.length };
}

// ---------- Completar XMLs pela SEFAZ ----------
// Para notas antigas salvas sem o protocolo: consulta a chave na SEFAZ e guarda
// o XML de distribuição (nfeProc) e os eventos oficiais (procEventoNFe).
export async function completarXmls(tenant_id, periodo, ambiente = 1, limite = 40) {
  const { notas } = await carregarDados(tenant_id, periodo, ambiente);
  const alvo = notas.filter(n =>
    n.chave_acesso && ['AUTORIZADA', 'CANCELADA'].includes(n.status) && (
      !/<nfeProc[\s>]/.test(n.xml_autorizado || '') ||
      (n.status === 'CANCELADA' && !eventoProtocolado(n, 'CANCELAMENTO'))
    )
  );
  const lote = alvo.slice(0, limite);
  const resultado = { analisadas: alvo.length, processadas: 0, xml_completados: 0, eventos_completados: 0, erros: [] };
  const credCache = new Map();

  for (const n of lote) {
    try {
      let cred = credCache.get(n.estabelecimento_id);
      if (!cred) {
        const estab = await prisma.fiscal_estabelecimentos.findUnique({ where: { id: n.estabelecimento_id }, include: { empresa: true } });
        const cert = await prisma.fiscal_certificados.findFirst({ where: { estabelecimento_id: n.estabelecimento_id, ativo: true }, orderBy: { validade_fim: 'desc' } });
        if (!estab || !cert) throw new Error('Unidade sem certificado digital ativo.');
        cred = {
          pfx: Buffer.from(decrypt(cert.certificado_base64, cert.certificado_iv, cert.certificado_auth_tag), 'base64').toString('base64'),
          senha: decrypt(cert.senha_criptografada, cert.senha_iv, cert.senha_auth_tag),
          estab
        };
        credCache.set(n.estabelecimento_id, cred);
      }
      const config = {
        atualizacao: new Date().toISOString(),
        tpAmb: n.ambiente,
        razaosocial: cred.estab.empresa.razao_social,
        siglaUF: cred.estab.uf || cred.estab.empresa.uf,
        cnpj: String(cred.estab.cnpj || '').replace(/\D/g, '').padStart(14, '0'),
        schemes: 'PL_010_V1.30',
        versao: '4.00'
      };
      const res = await NFePhpAdapter.callAdapter('consultar_chave', {
        chave_acesso: n.chave_acesso, modelo: n.modelo, password: cred.senha,
        xml_assinado: (n.xml_autorizado && !/<nfeProc[\s>]/.test(n.xml_autorizado)) ? n.xml_autorizado : n.xml_assinado
      }, config, cred.pfx);
      if (res.status !== 'success') throw new Error(res.message || 'Falha na consulta');
      resultado.processadas++;

      if (res.xml_autorizado && /<nfeProc[\s>]/.test(res.xml_autorizado) && !/<nfeProc[\s>]/.test(n.xml_autorizado || '')) {
        await prisma.fiscal_notas.update({ where: { id: n.id }, data: { xml_autorizado: res.xml_autorizado } });
        resultado.xml_completados++;
      }
      const evCanc = (res.eventos || []).find(e => e.tpEvento === '110111');
      if (n.status === 'CANCELADA' && evCanc && !eventoProtocolado(n, 'CANCELAMENTO')) {
        const existente = (n.eventos || []).find(e => e.tipo === 'CANCELAMENTO');
        if (existente) {
          await prisma.fiscal_eventos.update({ where: { id: existente.id }, data: { payload_xml_retorno: evCanc.xml } });
        } else {
          await prisma.fiscal_eventos.create({
            data: { tenant_id: String(tenant_id), nota_id: n.id, tipo: 'CANCELAMENTO', sequencial: 1, payload_xml_retorno: evCanc.xml, codigo_status_sefaz: '135', motivo_status_sefaz: 'Recuperado da SEFAZ (consulta por chave)' }
          });
        }
        resultado.eventos_completados++;
      }
      if (!res.xml_autorizado && !/<nfeProc[\s>]/.test(n.xml_autorizado || '')) {
        resultado.erros.push({ nota: `${MODELO_NOME[n.modelo]} nº ${n.numero}`, erro: `SEFAZ respondeu ${res.cStat || '?'}, mas o protocolo não confere com o XML salvo.` });
      }
    } catch (e) {
      resultado.erros.push({ nota: `${MODELO_NOME[n.modelo] || n.modelo} nº ${n.numero}`, erro: e.message });
    }
  }
  resultado.restantes = Math.max(0, alvo.length - lote.length);
  return resultado;
}
