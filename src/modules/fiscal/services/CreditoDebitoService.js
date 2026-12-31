// Nota de crédito (finNFe 5) e nota de débito (finNFe 6) da Reforma Tributária (NT 2025.002).
// A nota sai a partir de uma NF-e (modelo 55) autorizada da própria loja, para o mesmo cliente,
// e leva só o IBS/CBS (sem ICMS, PIS e COFINS), sem cobrança (tPag 90).
// Tipos oferecidos: os que uma loja comum usa no dia a dia. Os demais (cooperativas, sucessão,
// Zona Franca, Simples, perdas) dependem do contador e não são emitidos por aqui.
import prisma from '../../../config/prisma.js';
import { NFePhpAdapter } from '../adapters/NFePhpAdapter.js';
import { getTrueDate } from '../shared/time-sync.js';
import { decrypt } from '../shared/encryption.js';
import { NFeService } from './NFeService.js';

export const TIPOS_CREDITO_DEBITO = {
  CREDITO: {
    '04': { nome: 'Redução de valores', ajuda: 'Desconto, abatimento ou valor cobrado a mais, depois da nota emitida.', modo: 'valor', referencia: 'nota', cfop: '949' },
    '03': { nome: 'Recusa na entrega (total)', ajuda: 'O cliente recusou toda a mercadoria ou não foi encontrado na entrega.', modo: 'todos', referencia: 'nota', cfop: '202' },
    '06': { nome: 'Recusa parcial na entrega', ajuda: 'O cliente recusou só parte da mercadoria na entrega.', modo: 'quantidade', referencia: 'item', cfop: '202' },
    '01': { nome: 'Multa e juros', ajuda: 'Devolver ao cliente multa ou juros cobrados.', modo: 'valor', referencia: 'nota', cfop: '949' }
  },
  DEBITO: {
    '04': { nome: 'Multa e juros', ajuda: 'Cobrar do cliente multa ou juros por atraso no pagamento.', modo: 'valor', referencia: 'nota', cfop: '949' }
  }
};

// Tipos que existem na lei mas que a loja não emite por aqui (dependem do contador)
export const TIPOS_SO_COM_CONTADOR = {
  CREDITO: { '02': 'Crédito presumido de IBS na Zona Franca (só a partir de 2029)', '05': 'Transferência de crédito na sucessão' },
  DEBITO: {
    '01': 'Transferência de créditos para cooperativas', '02': 'Anulação de crédito por saídas imunes ou isentas',
    '03': 'Débitos de notas não processadas na apuração', '05': 'Transferência de crédito na sucessão',
    '06': 'Pagamento antecipado', '07': 'Perda em estoque (perecimento, furto, roubo)', '08': 'Desenquadramento do Simples Nacional'
  }
};

export class ErroCreditoDebito extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const so = (v) => String(v || '').replace(/\D/g, '');

// Valor que já saiu em notas de crédito (autorizadas ou em andamento) para esta nota
export async function creditadoAte(tenantStr, chave) {
  const refs = await prisma.fiscal_documentos_referenciados.findMany({
    where: { tenant_id: tenantStr, chave_acesso: chave },
    include: { nota: { select: { finalidade: true, status: true, valor_total_nota: true } } }
  });
  return r2(refs
    .filter((r) => r.nota && r.nota.finalidade === 5 && ['AUTORIZADA', 'PROCESSANDO'].includes(r.nota.status))
    .reduce((a, r) => a + Number(r.nota.valor_total_nota || 0), 0));
}

// Notas de crédito e débito já feitas a partir da nota original
export async function notasLigadas(tenantStr, chave) {
  const refs = await prisma.fiscal_documentos_referenciados.findMany({
    where: { tenant_id: tenantStr, chave_acesso: chave },
    include: { nota: { select: { id: true, numero: true, finalidade: true, status: true, valor_total_nota: true, natureza_operacao: true, data_emissao: true } } }
  });
  return refs.map((r) => r.nota).filter((n) => n && [5, 6].includes(n.finalidade));
}

async function carregarOriginal(tenantStr, notaId) {
  const original = await prisma.fiscal_notas.findFirst({
    where: { id: String(notaId), tenant_id: tenantStr },
    include: { itens: { orderBy: { numero_item: 'asc' } }, serie: true }
  });
  if (!original) throw new ErroCreditoDebito('Nota não encontrada.', 404);
  if (String(original.modelo) !== '55') {
    throw new ErroCreditoDebito('Nota de crédito e de débito só pode ser feita a partir de uma NF-e (modelo 55). Para NFC-e, cancele dentro do prazo ou faça a devolução.');
  }
  if (original.status !== 'AUTORIZADA' || !original.chave_acesso) {
    throw new ErroCreditoDebito('A nota original precisa estar autorizada pela SEFAZ.');
  }
  if (![1, 2].includes(Number(original.finalidade))) {
    throw new ErroCreditoDebito('Só dá para fazer nota de crédito ou de débito a partir de uma nota de venda (normal ou complementar).');
  }
  if (!original.destinatario_id) throw new ErroCreditoDebito('A nota original não tem cliente (destinatário).');
  return original;
}

// Monta os itens da nova nota a partir dos itens da original
function montarItens({ natureza, codigo, tipo, original, itensReq, cfopPrefixo, chave }) {
  const originais = original.itens;
  const porNumero = new Map(originais.map((i) => [Number(i.numero_item), i]));
  let escolhidos;
  if (tipo.modo === 'todos') {
    escolhidos = originais.map((i) => ({ orig: i, quantidade: Number(i.quantidade), valor: r2(Number(i.valor_total) - Number(i.valor_desconto || 0)) }));
  } else {
    if (!Array.isArray(itensReq) || itensReq.length === 0) throw new ErroCreditoDebito('Escolha pelo menos um item.');
    escolhidos = itensReq.map((x) => {
      const orig = porNumero.get(Number(x.numero_item));
      if (!orig) throw new ErroCreditoDebito(`O item ${x.numero_item} não existe na nota original.`);
      const liquido = r2(Number(orig.valor_total) - Number(orig.valor_desconto || 0));
      if (tipo.modo === 'quantidade') {
        const q = Number(x.quantidade);
        if (!(q > 0)) throw new ErroCreditoDebito(`Informe a quantidade recusada do item ${orig.numero_item}.`);
        if (q > Number(orig.quantidade)) throw new ErroCreditoDebito(`O item ${orig.numero_item} (${orig.descricao_produto}) tem só ${Number(orig.quantidade)} na nota original.`);
        const valor = r2(liquido * (q / Number(orig.quantidade)));
        return { orig, quantidade: q, valor };
      }
      const valor = r2(x.valor);
      if (!(valor > 0)) throw new ErroCreditoDebito(`Informe o valor do item ${orig.numero_item}.`);
      if (natureza === 'CREDITO' && codigo === '04' && valor > liquido) {
        throw new ErroCreditoDebito(`A redução do item ${orig.numero_item} (R$ ${valor.toFixed(2)}) é maior que o valor dele na nota (R$ ${liquido.toFixed(2)}).`);
      }
      return { orig, quantidade: 1, valor };
    });
  }

  return escolhidos.map((e, idx) => {
    const o = e.orig;
    const pIbs = Number(o.ibs_aliquota || 0);
    const pCbs = Number(o.cbs_aliquota || 0);
    const cst = String(o.ibs_cst || '000').padStart(3, '0');
    const cClass = /^\d{6}$/.test(String(o.cClassTrib || '')) ? String(o.cClassTrib) : `${cst}001`;
    const vUn = tipo.modo === 'quantidade' || tipo.modo === 'todos'
      ? Number((e.valor / e.quantidade).toFixed(4))
      : e.valor;
    return {
      numero_item: idx + 1,
      produto: { id: o.produto_id, codigo_interno: o.codigo_produto, descricao: o.descricao_produto, ncm: o.ncm, cest: o.cest, origem: o.origem },
      quantidade: e.quantidade,
      valor_unitario: vUn,
      valor_total: e.valor,
      valor_desconto: 0,
      valor_frete: 0,
      cfop: `${cfopPrefixo}${tipo.cfop}`,
      numero_item_original: Number(o.numero_item),
      dfe_referenciado: tipo.referencia === 'item' ? { chave, n_item: Number(o.numero_item) } : undefined,
      tributacao: {
        ibs: { cst, cClassTrib: cClass, base: e.valor, aliquota: pIbs, valor: r2(e.valor * pIbs / 100) },
        cbs: { cst, aliquota: pCbs, valor: r2(e.valor * pCbs / 100) }
      }
    };
  });
}

// Confere tudo e devolve um resumo, sem emitir nada
export async function conferirCreditoDebito(tenantId, dados) {
  const tenantStr = String(tenantId);
  const natureza = String(dados.natureza || '').toUpperCase();
  const codigo = String(dados.codigo || '').padStart(2, '0');
  const tipo = TIPOS_CREDITO_DEBITO[natureza]?.[codigo];
  if (!tipo) {
    const soContador = TIPOS_SO_COM_CONTADOR[natureza]?.[codigo];
    throw new ErroCreditoDebito(soContador
      ? `"${soContador}" depende do contador e não é emitida por aqui.`
      : 'Escolha o tipo da nota de crédito ou de débito.');
  }
  const motivo = String(dados.motivo || '').trim();
  if (motivo.length < 15) throw new ErroCreditoDebito('Escreva o motivo com pelo menos 15 letras. Ele sai impresso na nota.');

  const original = await carregarOriginal(tenantStr, dados.nota_id);
  const estab = await prisma.fiscal_estabelecimentos.findFirst({
    where: { id: original.estabelecimento_id, tenant_id: tenantStr },
    include: { empresa: true, certificados: { where: { ativo: true } } }
  });
  if (!estab) throw new ErroCreditoDebito('Estabelecimento da nota original não encontrado.');
  const destinatario = await prisma.fiscal_destinatarios.findFirst({ where: { id: original.destinatario_id, tenant_id: tenantStr } });
  if (!destinatario) throw new ErroCreditoDebito('Cliente (destinatário) da nota original não encontrado.');

  const ufOrigem = estab.uf || estab.empresa?.uf || '';
  const mesmaUF = !destinatario.uf || destinatario.uf === ufOrigem;
  const cfopPrefixo = natureza === 'CREDITO' ? (mesmaUF ? '1' : '2') : (mesmaUF ? '5' : '6');
  const itens = montarItens({ natureza, codigo, tipo, original, itensReq: dados.itens, cfopPrefixo, chave: original.chave_acesso });
  const total = r2(itens.reduce((a, i) => a + i.valor_total, 0));

  const avisos = [];
  if (natureza === 'CREDITO' && ['03', '04', '06'].includes(codigo)) {
    const ja = await creditadoAte(tenantStr, original.chave_acesso);
    const totalOriginal = r2(original.valor_total_nota);
    if (r2(ja + total) > totalOriginal) {
      throw new ErroCreditoDebito(`Esta nota já tem R$ ${ja.toFixed(2)} em notas de crédito. Com mais R$ ${total.toFixed(2)}, passaria do valor da nota (R$ ${totalOriginal.toFixed(2)}).`);
    }
    if (ja > 0) avisos.push(`Esta nota já tem R$ ${ja.toFixed(2)} em notas de crédito.`);
  }
  const crt = String(estab.empresa?.crt || 'SIMPLES_NACIONAL').toUpperCase();
  if (!['SIMPLES_NACIONAL', 'SIMPLES_EXCESSO', '1', '2'].includes(crt)) {
    avisos.push('Sua empresa é do regime normal: a nota sai só com IBS/CBS. Confirme com o contador o ajuste do ICMS, do PIS e da COFINS.');
  }
  if (tipo.modo === 'todos' || tipo.modo === 'quantidade') {
    avisos.push('Se a mercadoria voltou para a loja, confira o estoque: a nota não mexe no estoque sozinha.');
  }

  return { original, estab, destinatario, natureza, codigo, tipo, motivo, itens, total, cfopPrefixo, avisos };
}

export async function emitirCreditoDebito(tenantId, dados) {
  const tenantStr = String(tenantId);
  const c = await conferirCreditoDebito(tenantId, dados);
  const { original, estab, destinatario, natureza, codigo, tipo, motivo, itens, total } = c;

  const cert = estab.certificados?.[0] || await prisma.fiscal_certificados.findFirst({ where: { tenant_id: tenantStr, estabelecimento_id: estab.id, ativo: true } });
  if (!cert) throw new ErroCreditoDebito('Nenhum certificado digital ativo para este estabelecimento.');
  const pfxBase64 = Buffer.from(decrypt(cert.certificado_base64, cert.certificado_iv, cert.certificado_auth_tag), 'base64').toString('base64');
  const senha = decrypt(cert.senha_criptografada, cert.senha_iv, cert.senha_auth_tag);

  const finalidade = natureza === 'CREDITO' ? 5 : 6;
  const natOp = `NOTA DE ${natureza === 'CREDITO' ? 'CREDITO' : 'DEBITO'} - ${tipo.nome.toUpperCase()}`.slice(0, 60);
  const ambiente = Number(original.ambiente) === 1 ? 1 : 2; // mesmo ambiente da nota original
  const { serieRec, numeroGerado } = await NFeService.obterProximoNumeroSerie(tenantStr, estab.id, '55', Number(original.serie?.serie || 1));
  const dataEmissao = await getTrueDate();
  const infCpl = `${natureza === 'CREDITO' ? 'Nota de credito' : 'Nota de debito'} (${codigo} - ${tipo.nome}) referente a NF-e ${original.numero}, chave ${original.chave_acesso}. Motivo: ${motivo}`;

  const nota = await prisma.fiscal_notas.create({
    data: {
      tenant_id: tenantStr,
      estabelecimento_id: estab.id,
      cenario_id: original.cenario_id,
      destinatario_id: destinatario.id,
      modelo: '55',
      serie_id: serieRec.id,
      numero: numeroGerado,
      ambiente,
      tipo: finalidade === 5 ? 0 : 1,
      finalidade,
      natureza_operacao: natOp,
      data_emissao: dataEmissao,
      status: 'PROCESSANDO',
      valor_total_produtos: total,
      valor_frete: 0, valor_seguro: 0, valor_desconto: 0, valor_outras: 0,
      valor_total_nota: total,
      referenciados: { create: [{ tenant_id: tenantStr, chave_acesso: original.chave_acesso, tipo_referencia: 'AJUSTE' }] },
      itens: {
        create: itens.map((it) => ({
          tenant_id: tenantStr,
          numero_item: it.numero_item,
          produto_id: it.produto.id,
          codigo_produto: it.produto.codigo_interno,
          descricao_produto: it.produto.descricao,
          cfop: it.cfop,
          ncm: it.produto.ncm,
          cest: it.produto.cest,
          origem: it.produto.origem,
          quantidade: it.quantidade,
          valor_unitario: it.valor_unitario,
          valor_total: it.valor_total,
          valor_desconto: 0, valor_frete: 0, valor_seguro: 0, valor_outras: 0,
          icms_cst_csosn: '', icms_base: 0, icms_aliquota: 0, icms_valor: 0,
          icms_st_base: 0, icms_st_aliquota: 0, icms_st_valor: 0,
          ipi_cst: '', ipi_base: 0, ipi_aliquota: 0, ipi_valor: 0,
          pis_cst: '', pis_base: 0, pis_aliquota: 0, pis_valor: 0,
          cofins_cst: '', cofins_base: 0, cofins_aliquota: 0, cofins_valor: 0,
          ibs_cst: it.tributacao.ibs.cst, ibs_base: it.tributacao.ibs.base, ibs_aliquota: it.tributacao.ibs.aliquota, ibs_valor: it.tributacao.ibs.valor,
          cbs_cst: it.tributacao.cbs.cst, cbs_base: it.tributacao.ibs.base, cbs_aliquota: it.tributacao.cbs.aliquota, cbs_valor: it.tributacao.cbs.valor,
          cClassTrib: it.tributacao.ibs.cClassTrib
        }))
      }
    }
  });

  const emitCNPJ = so(estab.cnpj).padStart(14, '0').substring(0, 14);
  const ufOrigem = estab.uf || estab.empresa?.uf || '';
  const config = {
    atualizacao: dataEmissao.toISOString(), tpAmb: ambiente, razaosocial: estab.empresa.razao_social,
    siglaUF: ufOrigem, cnpj: emitCNPJ, schemes: 'PL_010_V1.30', versao: '4.00', tokenIBPT: '',
    CSC: estab.csc || '', CSCid: estab.id_token_csc || ''
  };
  const payload = {
    empresa: { ...estab.empresa },
    estabelecimento: { ...estab },
    destinatario: { ...destinatario },
    cenario: { modelo: '55', operacao: natOp, finalidade },
    tipo_credito_debito: codigo,
    numero: numeroGerado,
    serie: serieRec.serie,
    data_emissao: dataEmissao.toISOString(),
    itens,
    totais: { bruto: total, frete: 0, desconto: 0, total },
    modalidade_frete: 9,
    // A referência vai no cabeçalho, ou item a item (recusa parcial); nunca nos dois
    referenciados: tipo.referencia === 'nota' ? [{ chave_acesso: original.chave_acesso }] : [],
    informacoes_complementares: infCpl,
    apenas_salvar: Boolean(dados.apenas_salvar),
    password: senha
  };
  // mantém o indicador de consumidor final da nota original
  const ind = (original.xml_autorizado || original.xml_assinado || '').match(/<indFinal>(\d)<\/indFinal>/);
  if (ind) payload.ind_final = Number(ind[1]);

  let res;
  try {
    res = await NFePhpAdapter.callAdapter('emitir', payload, config, pfxBase64);
  } catch (e) {
    res = { status: 'error', message: e.message };
  }
  if (res.status === 'error') {
    await prisma.fiscal_notas.update({ where: { id: nota.id }, data: { status: 'REJEITADA', motivo_status_sefaz: res.message } });
    throw new ErroCreditoDebito(`A nota não foi montada: ${res.message}`, 422);
  }

  const infProt = res.sefaz_response?.protNFe?.infProt || res.sefaz_response?.retEnviNFe?.protNFe?.infProt;
  const cStat = infProt?.cStat || res.sefaz_response?.cStat || null;
  const motivoSefaz = infProt?.xMotivo || res.sefaz_response?.xMotivo || res.message || '';
  const protocolo = infProt?.nProt || null;
  let status;
  if (res.is_draft) status = 'RASCUNHO';
  else if (res.status === 'success' && String(cStat) === '100') status = 'AUTORIZADA';
  else if (res.status === 'success') status = 'REJEITADA';
  else status = 'REJEITADA';

  const chave = res.chave_acesso || infProt?.chNFe || null;
  await prisma.fiscal_notas.update({
    where: { id: nota.id },
    data: {
      xml_gerado: res.xml_gerado || null,
      xml_assinado: res.xml_assinado || null,
      xml_autorizado: status === 'AUTORIZADA' ? (res.xml_autorizado || res.xml_assinado) : null,
      status,
      codigo_status_sefaz: cStat ? String(cStat) : null,
      motivo_status_sefaz: motivoSefaz,
      protocolo_autorizacao: protocolo,
      data_autorizacao: protocolo ? await getTrueDate() : null,
      chave_acesso: chave
    }
  });

  return {
    id: nota.id, numero: numeroGerado, serie: serieRec.serie, status,
    success: status === 'AUTORIZADA', codigo_status: cStat, motivo: motivoSefaz,
    chave_acesso: chave, total, xml: res.xml_assinado || null
  };
}
