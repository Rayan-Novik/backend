// NFS-e Padrão Nacional: emissão pela Sefin Nacional, consulta e cancelamento.
// Fluxo: monta a DPS com os dados da loja e do pedido, confere no XSD oficial, reserva o número,
// assina com o certificado A1 da loja e envia. A nota só fica AUTORIZADA quando a Receita devolve a
// chave de acesso. Sem resposta, a DPS é consultada antes de qualquer reenvio (nunca duplica a nota).
import prisma from '../../../config/prisma.js';
import { decrypt } from '../shared/encryption.js';
import { decrypt as decryptUserField } from '../../../services/cryptoService.js';
import { ambienteDaLoja } from '../shared/ambiente.js';
import { montarDps, montarPedidoCancelamento, ErroNFSe, dataHoraLocal } from './dps.js';
import { lerCertificadoA1, assinarElemento } from './assinatura.js';
import { SefinNacional, deGzipB64 } from './sefin.js';
import { validarXsd } from './xsd.js';
import { lojaPodeUsarModulo } from '../../../services/planoModulosService.js';

const digitos = (s) => String(s ?? '').replace(/\D/g, '');
// Situações em que a nota do pedido já existe ou ainda pode existir na Receita (não emitir outra)
const ATIVAS = ['AUTORIZADA', 'PROCESSANDO', 'SEM_RESPOSTA'];

export { ErroNFSe };

export async function obterConfig(tenantId) {
  const tid = String(tenantId);
  const existente = await prisma.fiscal_nfse_config.findUnique({ where: { tenant_id: tid } });
  if (existente) return existente;
  const empresa = await prisma.fiscal_empresas.findFirst({ where: { tenant_id: tid } }).catch(() => null);
  return prisma.fiscal_nfse_config.create({
    data: { tenant_id: tid, op_simp_nac: !empresa || empresa.crt === 'SIMPLES_NACIONAL' ? 3 : 1 },
  });
}

const CAMPOS_CONFIG = {
  ativo: (v) => !!v,
  serie: (v) => Math.min(Math.max(parseInt(v, 10) || 1, 1), 89999),
  op_simp_nac: (v) => ([1, 2, 3].includes(Number(v)) ? Number(v) : 3),
  reg_ap_trib_sn: (v) => ([1, 2, 3].includes(Number(v)) ? Number(v) : null),
  reg_esp_trib: (v) => ([0, 1, 2, 3, 4, 5, 6, 9].includes(Number(v)) ? Number(v) : 0),
  p_tot_trib_sn: (v) => (v === '' || v === null || v === undefined ? null : Math.min(Math.max(Number(v) || 0, 0), 99.99)),
  aliquota_iss: (v) => (v === '' || v === null || v === undefined ? null : Math.min(Math.max(Number(v) || 0, 0), 5)),
  c_trib_nac_padrao: (v) => (digitos(v).length === 6 ? digitos(v) : null),
  c_nbs_padrao: (v) => (digitos(v).length === 9 ? digitos(v) : null),
  c_ind_op_padrao: (v) => (digitos(v).length === 6 ? digitos(v) : null),
  cst_ibs_cbs_padrao: (v) => (digitos(v).length === 3 ? digitos(v) : null),
  cclass_trib_padrao: (v) => (digitos(v).length === 6 ? digitos(v) : null),
  descricao_padrao: (v) => (String(v || '').trim().slice(0, 2000) || null),
};

export async function salvarConfig(tenantId, body = {}) {
  const atual = await obterConfig(tenantId);
  const data = {};
  for (const [k, fn] of Object.entries(CAMPOS_CONFIG)) if (k in body) data[k] = fn(body[k]);
  if (data.op_simp_nac && data.op_simp_nac !== 3) data.reg_ap_trib_sn = null;
  return prisma.fiscal_nfse_config.update({ where: { id: atual.id }, data });
}

// Loja emitente, certificado e configuração
async function contexto(tenantId) {
  const tid = String(tenantId);
  const modulo = await lojaPodeUsarModulo(tid, 'NFSE');
  if (!modulo.ok) throw new ErroNFSe(modulo.message, 'modulo');
  const inc = { empresa: true, certificados: { where: { ativo: true }, orderBy: { validade_fim: 'desc' }, take: 1 } };
  const estab = await prisma.fiscal_estabelecimentos.findFirst({ where: { tenant_id: tid, certificados: { some: { ativo: true } } }, include: inc })
    || await prisma.fiscal_estabelecimentos.findFirst({ where: { tenant_id: tid }, include: inc });
  if (!estab) throw new ErroNFSe('Cadastre os Dados da Empresa em Configurações Fiscais antes de emitir NFS-e.', 'empresa');
  const cert = estab.certificados?.[0];
  if (!cert) throw new ErroNFSe('Envie o certificado digital A1 da loja em Configurações Fiscais.', 'certificado');
  if (cert.validade_fim && new Date(cert.validade_fim) < new Date()) {
    throw new ErroNFSe(`O certificado digital venceu em ${new Date(cert.validade_fim).toLocaleDateString('pt-BR')}. Envie um novo em Configurações Fiscais.`, 'certificado');
  }
  // A Receita só aceita a assinatura do próprio emitente ou de matriz/filial (mesma raiz do CNPJ)
  const cnpjCert = String(cert.titular || '').match(/(\d{14})\s*$/)?.[1];
  const cnpjLoja = digitos(estab.cnpj || estab.empresa?.cnpj);
  if (cnpjCert && cnpjLoja.length === 14 && cnpjCert.slice(0, 8) !== cnpjLoja.slice(0, 8)) {
    throw new ErroNFSe('O certificado digital enviado é de outra empresa (raiz do CNPJ diferente da loja). Envie o certificado A1 do CNPJ da loja.', 'certificado');
  }
  const pfx = decrypt(cert.certificado_base64, cert.certificado_iv, cert.certificado_auth_tag);
  const senha = decrypt(cert.senha_criptografada, cert.senha_iv, cert.senha_auth_tag);
  const config = await obterConfig(tid);
  if (!config.ativo) throw new ErroNFSe('A emissão de NFS-e está desligada em Configurar NFS-e.', 'config');
  const ambiente = await ambienteDaLoja(tid);
  const empresa = estab.empresa || {};
  const prestador = {
    cnpj: digitos(estab.cnpj || empresa.cnpj),
    im: empresa.im || null,
    uf: estab.uf || empresa.uf,
    email: empresa.email || null,
    fone: empresa.telefone || null,
    opSimpNac: config.op_simp_nac,
    regApTribSN: config.reg_ap_trib_sn,
    regEspTrib: config.reg_esp_trib,
  };
  return {
    tid, estab, empresa, config, ambiente, prestador,
    cLocEmi: digitos(estab.codigo_municipio_ibge || empresa.codigo_municipio_ibge),
    cert: { pfx, senha },
  };
}

function tomadorDoUsuario(usuario) {
  if (!usuario) return null;
  let doc = '';
  try { if (usuario.cpf_criptografado) doc = digitos(decryptUserField(usuario.cpf_criptografado)); } catch { doc = ''; }
  if (doc.length !== 11 && doc.length !== 14) return null;
  return { [doc.length === 14 ? 'cnpj' : 'cpf']: doc, nome: usuario.nome_completo || null, email: usuario.email || null };
}

// Dados da DPS a partir dos itens de serviço do pedido
async function dadosDoPedido(ctx, idPedido) {
  const pedido = await prisma.pedidos.findFirst({
    where: { id_pedido: Number(idPedido), id_tenant: Number(ctx.tid) },
    include: { pedido_items: true, usuarios: true },
  });
  if (!pedido) throw Object.assign(new ErroNFSe('Pedido não encontrado nesta loja.', 'pedido'), { status: 404 });
  const ids = [...new Set(pedido.pedido_items.map((i) => i.id_produto).filter(Boolean))];
  const produtos = ids.length
    ? await prisma.produtos.findMany({ where: { id_produto: { in: ids }, id_tenant: Number(ctx.tid) } })
    : [];
  const porId = new Map(produtos.map((p) => [p.id_produto, p]));
  const itens = pedido.pedido_items
    .filter((i) => !i.deletado_em)
    .map((i) => ({ i, p: porId.get(i.id_produto) }))
    .filter(({ p }) => p?.tipo_produto === 'SERVICO');
  if (!itens.length) {
    throw new ErroNFSe('Este pedido não tem serviços. Marque o produto como "Serviço" no cadastro ou emita uma NFS-e avulsa.', 'itens');
  }
  const c = ctx.config;
  const codigos = new Set(itens.map(({ p }) => digitos(p.c_trib_nac) || c.c_trib_nac_padrao || ''));
  if (codigos.size > 1) {
    throw new ErroNFSe('Os serviços deste pedido têm códigos de serviço diferentes. Cada NFS-e aceita um código: emita uma nota avulsa para cada serviço.', 'cTribNac');
  }
  const p0 = itens[0].p;
  const vServ = itens.reduce((s, { i }) => s + Number(i.quantidade) * Number(i.preco), 0);
  const lista = itens.map(({ i }) => `${Number(i.quantidade) % 1 === 0 ? Number(i.quantidade) : Number(i.quantidade).toFixed(3)}x ${i.nome}`).join('; ');
  return {
    pedido,
    servico: {
      cTribNac: [...codigos][0],
      cNBS: digitos(p0.nbs) || c.c_nbs_padrao,
      xDescServ: [c.descricao_padrao, `Pedido ${pedido.id_pedido}: ${lista}`].filter(Boolean).join(' - '),
    },
    valores: { vServ: Math.round(vServ * 100) / 100 },
    ibscbs: {
      cst: digitos(p0.cst_ibs_cbs) || c.cst_ibs_cbs_padrao,
      cClassTrib: digitos(p0.cClassTrib) || c.cclass_trib_padrao,
      cIndOp: digitos(p0.c_ind_op) || c.c_ind_op_padrao,
    },
    aliquotaIss: p0.aliq_iss != null && Number(p0.aliq_iss) > 0 ? Number(p0.aliq_iss) : (c.aliquota_iss != null ? Number(c.aliquota_iss) : null),
    tomador: tomadorDoUsuario(pedido.usuarios),
  };
}

// Dados da DPS digitados na tela (NFS-e avulsa, sem pedido)
function dadosAvulsos(ctx, e = {}) {
  const c = ctx.config;
  const doc = digitos(e.tomador?.documento || e.tomador?.cpf || e.tomador?.cnpj);
  return {
    pedido: null,
    servico: {
      cTribNac: digitos(e.c_trib_nac) || c.c_trib_nac_padrao,
      cNBS: digitos(e.c_nbs) || c.c_nbs_padrao,
      xDescServ: e.descricao || c.descricao_padrao,
    },
    valores: { vServ: Number(e.valor || 0), vDescIncond: Number(e.desconto || 0) },
    ibscbs: {
      cst: digitos(e.cst_ibs_cbs) || c.cst_ibs_cbs_padrao,
      cClassTrib: digitos(e.cclass_trib) || c.cclass_trib_padrao,
      cIndOp: digitos(e.c_ind_op) || c.c_ind_op_padrao,
    },
    aliquotaIss: e.aliquota_iss != null && e.aliquota_iss !== '' ? Number(e.aliquota_iss) : (c.aliquota_iss != null ? Number(c.aliquota_iss) : null),
    issRetido: !!e.iss_retido,
    tomador: doc ? { [doc.length === 14 ? 'cnpj' : 'cpf']: doc, nome: e.tomador?.nome || null, email: e.tomador?.email || null } : null,
  };
}

function entradaDps(ctx, dados, nDPS, dhEmi) {
  const aliq = dados.aliquotaIss;
  return {
    tpAmb: ctx.ambiente,
    serie: ctx.config.serie,
    nDPS,
    dhEmi,
    dCompet: dhEmi.slice(0, 10),
    cLocEmi: ctx.cLocEmi,
    prestador: ctx.prestador,
    tomador: dados.tomador,
    servico: dados.servico,
    valores: dados.valores,
    iss: { tribISSQN: 1, tpRetISSQN: dados.issRetido ? 2 : 1, pAliq: aliq },
    totTrib: { pTotTribSN: ctx.config.p_tot_trib_sn, fed: 0, est: 0, mun: aliq || 0 },
    ibscbs: { ...dados.ibscbs, indFinal: dados.tomador?.cnpj ? 0 : 1 },
  };
}

async function conferirLeiaute(xml, arquivo = 'DPS_v1.02.xsd') {
  const r = await validarXsd(xml, arquivo);
  if (r.ok === false) {
    throw new ErroNFSe(`A nota não passou na conferência do leiaute oficial: ${r.erros.slice(0, 3).join(' | ')}`, 'xsd');
  }
  return r.ok;
}

async function reservarNumero(ctx) {
  const campo = ctx.ambiente === 1 ? 'ultimo_numero_producao' : 'ultimo_numero_homologacao';
  const cfg = await prisma.fiscal_nfse_config.update({ where: { id: ctx.config.id }, data: { [campo]: { increment: 1 } } });
  return cfg[campo];
}

const textoErros = (erros) => erros.map((e) => (e.codigo ? `${e.codigo}: ${e.descricao}` : e.descricao)).join(' | ').slice(0, 2000);

// Guarda o retorno de NFS-e autorizada
async function gravarAutorizada(nota, data, ctx) {
  const chave = SefinNacional.campo(data, 'chaveAcesso') || null;
  const xmlNfse = deGzipB64(SefinNacional.campo(data, 'nfseXmlGZipB64'));
  const alertas = SefinNacional.campo(data, 'alertas');
  const atual = await prisma.fiscal_nfse.update({
    where: { id: nota.id },
    data: {
      status: 'AUTORIZADA',
      chave_acesso: chave,
      numero_nfse: xmlNfse?.match(/<nNFSe>(\d+)<\/nNFSe>/)?.[1] || null,
      xml_nfse: xmlNfse,
      data_autorizacao: new Date(),
      codigo_retorno: null,
      motivo: Array.isArray(alertas) && alertas.length ? `Autorizada com avisos: ${textoErros(alertas.map((a) => ({ codigo: SefinNacional.campo(a, 'Codigo'), descricao: SefinNacional.campo(a, 'Descricao') })))}` : 'NFS-e autorizada pela Receita',
    },
  });
  await atualizarNotaLegada(atual);
  return atual;
}

// Mantém a tabela antiga de notas do pedido (tela do pedido) em dia com a NFS-e
async function atualizarNotaLegada(nota) {
  if (!nota.id_nota_legada) return;
  await prisma.notas_fiscais.update({
    where: { id_nota: nota.id_nota_legada },
    data: {
      status: nota.status === 'SEM_RESPOSTA' ? 'PROCESSANDO' : nota.status,
      motivo_status: String(nota.motivo || '').slice(0, 255),
      numero_nota: nota.numero_nfse ? Number(nota.numero_nfse) : nota.numero,
      chave_acesso: nota.chave_acesso || undefined,
      xml_gerado: nota.xml_nfse || nota.xml_dps,
    },
  }).catch(() => null);
}

// Sem resposta ou DPS já usada: pergunta à Receita se a nota existe antes de qualquer reenvio
async function recuperarPelaDps(nota, ctx) {
  const r = await SefinNacional.consultarDps(ctx.ambiente, ctx.cert.pfx, ctx.cert.senha, nota.id_dps);
  const chave = r.ok ? SefinNacional.campo(r.data, 'chaveAcesso') : null;
  if (!chave) return null;
  const n = await SefinNacional.consultarNFSe(ctx.ambiente, ctx.cert.pfx, ctx.cert.senha, chave);
  // Só é a mesma nota se a DPS guardada na Receita tem a mesma data e hora de emissão da nossa.
  // Senão o número foi usado por outra DPS (ex.: numeração reiniciada) e esta nota não existe.
  const xmlNfse = n.ok ? deGzipB64(SefinNacional.campo(n.data, 'nfseXmlGZipB64')) : null;
  const dhNosso = nota.xml_dps?.match(/<dhEmi>([^<]+)<\/dhEmi>/)?.[1];
  const dhReceita = xmlNfse?.match(/<dhEmi>([^<]+)<\/dhEmi>/)?.[1];
  if (!xmlNfse || !dhNosso || dhNosso !== dhReceita) return null;
  return gravarAutorizada(nota, n.data, ctx);
}

async function tratarResposta(nota, r, ctx) {
  if (r.ok) return gravarAutorizada(nota, r.data, ctx);
  const codigos = r.erros.map((e) => e.codigo);
  if (r.semResposta || codigos.includes('E0014')) {
    const recuperada = await recuperarPelaDps(nota, ctx).catch(() => null);
    if (recuperada) return recuperada;
    if (r.semResposta) {
      const atual = await prisma.fiscal_nfse.update({
        where: { id: nota.id },
        data: { status: 'SEM_RESPOSTA', motivo: `A Receita não respondeu (${textoErros(r.erros)}). Use "Consultar" para conferir. A nota não é reenviada sozinha, para não sair em dobro.` },
      });
      await atualizarNotaLegada(atual);
      return atual;
    }
  }
  const atual = await prisma.fiscal_nfse.update({
    where: { id: nota.id },
    data: {
      status: 'REJEITADA',
      codigo_retorno: codigos.find(Boolean) || (r.http ? `HTTP ${r.http}` : null),
      motivo: codigos.includes('E0014')
        ? `O número ${nota.numero} da série já tinha sido usado na Receita. Emita de novo: o próximo número será usado.`
        : (textoErros(r.erros) || `A Receita recusou a nota (HTTP ${r.http}).`),
    },
  });
  await atualizarNotaLegada(atual);
  return atual;
}

export const NFSeService = {
  obterConfig,
  salvarConfig,

  // Monta e confere a nota sem reservar número nem enviar (botão "Conferir")
  async previa(tenantId, entrada = {}) {
    const ctx = await contexto(tenantId);
    const dados = entrada.id_pedido ? await dadosDoPedido(ctx, entrada.id_pedido) : dadosAvulsos(ctx, entrada);
    const dhEmi = dataHoraLocal(ctx.prestador.uf);
    const { xml, vServ, pAliq } = montarDps(entradaDps(ctx, dados, 1, dhEmi));
    const leiaute = await conferirLeiaute(assinarElemento(xml, 'infDPS', lerCertificadoA1(ctx.cert.pfx, ctx.cert.senha)));
    return {
      ok: true,
      ambiente: ctx.ambiente,
      leiaute_conferido: leiaute,
      resumo: {
        prestador: ctx.prestador.cnpj,
        tomador: dados.tomador ? { documento: dados.tomador.cpf || dados.tomador.cnpj, nome: dados.tomador.nome } : null,
        servico: dados.servico,
        valor: vServ,
        desconto: dados.valores.vDescIncond || 0,
        aliquota_iss: pAliq,
        ibscbs: dados.ibscbs,
      },
    };
  },

  async emitir(tenantId, entrada = {}, { idNotaLegada = null } = {}) {
    const ctx = await contexto(tenantId);
    if (entrada.id_pedido) {
      const existente = await prisma.fiscal_nfse.findFirst({
        where: { tenant_id: ctx.tid, id_pedido: Number(entrada.id_pedido), status: { in: ATIVAS } },
        orderBy: { created_at: 'desc' },
      });
      if (existente) return { ja_existia: true, nota: existente };
    }
    const dados = entrada.id_pedido ? await dadosDoPedido(ctx, entrada.id_pedido) : dadosAvulsos(ctx, entrada);
    const certPem = lerCertificadoA1(ctx.cert.pfx, ctx.cert.senha);
    const dhEmi = dataHoraLocal(ctx.prestador.uf);

    // Confere tudo com um número provisório antes de gastar um número da série
    const provisoria = montarDps(entradaDps(ctx, dados, 1, dhEmi));
    await conferirLeiaute(assinarElemento(provisoria.xml, 'infDPS', certPem));

    const nDPS = await reservarNumero(ctx);
    const { xml, idDps, pAliq, tpRetISSQN, vServ } = montarDps(entradaDps(ctx, dados, nDPS, dhEmi));
    const xmlAssinado = assinarElemento(xml, 'infDPS', certPem);

    const nota = await prisma.fiscal_nfse.create({
      data: {
        tenant_id: ctx.tid,
        estabelecimento_id: ctx.estab.id,
        id_pedido: dados.pedido?.id_pedido ?? null,
        id_nota_legada: idNotaLegada,
        ambiente: ctx.ambiente,
        serie: ctx.config.serie,
        numero: nDPS,
        id_dps: idDps,
        status: 'PROCESSANDO',
        motivo: 'Enviando para a Receita (Sefin Nacional)',
        c_trib_nac: dados.servico.cTribNac,
        c_nbs: dados.servico.cNBS || null,
        descricao: String(dados.servico.xDescServ || '').slice(0, 2000),
        tomador_doc: dados.tomador ? (dados.tomador.cpf || dados.tomador.cnpj) : null,
        tomador_nome: dados.tomador?.nome || null,
        valor_servicos: vServ,
        aliquota_iss: pAliq,
        iss_retido: tpRetISSQN !== 1,
        xml_dps: xmlAssinado,
        data_competencia: new Date(`${dhEmi.slice(0, 10)}T12:00:00Z`),
      },
    });

    const r = await SefinNacional.emitir(ctx.ambiente, ctx.cert.pfx, ctx.cert.senha, xmlAssinado);
    return { ja_existia: false, nota: await tratarResposta(nota, r, ctx) };
  },

  // Atualiza a situação na Receita (nota sem resposta, ou conferência de uma autorizada)
  async consultar(tenantId, id) {
    const nota = await prisma.fiscal_nfse.findFirst({ where: { id: String(id), tenant_id: String(tenantId) } });
    if (!nota) throw Object.assign(new ErroNFSe('Nota de serviço não encontrada.', 'id'), { status: 404 });
    const ctx = await contexto(tenantId);
    if (['SEM_RESPOSTA', 'PROCESSANDO'].includes(nota.status)) {
      const recuperada = await recuperarPelaDps(nota, ctx);
      if (recuperada) return recuperada;
      return prisma.fiscal_nfse.update({ where: { id: nota.id }, data: { motivo: 'A Receita ainda não tem esta nota. Se continuar assim, emita de novo: um novo número será usado.' , status: 'SEM_RESPOSTA' } });
    }
    if (nota.chave_acesso) {
      const r = await SefinNacional.consultarNFSe(ctx.ambiente, ctx.cert.pfx, ctx.cert.senha, nota.chave_acesso);
      if (r.ok) {
        const xmlNfse = deGzipB64(SefinNacional.campo(r.data, 'nfseXmlGZipB64'));
        if (xmlNfse) return prisma.fiscal_nfse.update({ where: { id: nota.id }, data: { xml_nfse: xmlNfse } });
      }
    }
    return nota;
  },

  // Desiste de uma nota que a Receita não tem (sem resposta): libera o pedido para emitir de novo
  async descartar(tenantId, id) {
    const nota = await prisma.fiscal_nfse.findFirst({ where: { id: String(id), tenant_id: String(tenantId) } });
    if (!nota) throw Object.assign(new ErroNFSe('Nota de serviço não encontrada.', 'id'), { status: 404 });
    if (nota.status !== 'SEM_RESPOSTA') throw new ErroNFSe('Só dá para descartar uma nota que ficou sem resposta da Receita.', 'status');
    const ctx = await contexto(tenantId);
    const recuperada = await recuperarPelaDps(nota, ctx);
    if (recuperada) return recuperada;
    const atual = await prisma.fiscal_nfse.update({ where: { id: nota.id }, data: { status: 'DESCARTADA', motivo: 'A Receita confirmou que não recebeu esta nota. Ela foi descartada.' } });
    await atualizarNotaLegada({ ...atual, status: 'REJEITADA' });
    return atual;
  },

  async cancelar(tenantId, id, { cMotivo = '1', xMotivo } = {}) {
    const nota = await prisma.fiscal_nfse.findFirst({ where: { id: String(id), tenant_id: String(tenantId) } });
    if (!nota) throw Object.assign(new ErroNFSe('Nota de serviço não encontrada.', 'id'), { status: 404 });
    if (nota.status !== 'AUTORIZADA' || !nota.chave_acesso) throw new ErroNFSe('Só dá para cancelar uma NFS-e autorizada.', 'status');
    const ctx = await contexto(tenantId);
    if (ctx.ambiente !== nota.ambiente) throw new ErroNFSe('Esta nota foi emitida em outro ambiente (teste ou produção) do que o atual da loja.', 'ambiente');
    const ped = montarPedidoCancelamento({
      tpAmb: nota.ambiente, chave: nota.chave_acesso, cnpjAutor: ctx.prestador.cnpj, cMotivo, xMotivo, uf: ctx.prestador.uf,
    });
    const assinado = assinarElemento(ped.xml, 'infPedReg', lerCertificadoA1(ctx.cert.pfx, ctx.cert.senha));
    await conferirLeiaute(assinado, 'pedRegEvento_v1.02.xsd');
    const r = await SefinNacional.registrarEvento(ctx.ambiente, ctx.cert.pfx, ctx.cert.senha, nota.chave_acesso, assinado);
    if (!r.ok) {
      const motivo = r.semResposta ? 'A Receita não respondeu ao cancelamento. Tente de novo em alguns minutos.' : `Cancelamento recusado pela Receita: ${textoErros(r.erros)}`;
      throw Object.assign(new ErroNFSe(motivo, 'cancelamento'), { status: r.semResposta ? 504 : 422 });
    }
    const atual = await prisma.fiscal_nfse.update({
      where: { id: nota.id },
      data: {
        status: 'CANCELADA',
        data_cancelamento: new Date(),
        motivo_cancelamento: String(xMotivo).slice(0, 255),
        xml_evento: deGzipB64(SefinNacional.campo(r.data, 'eventoXmlGZipB64')) || assinado,
        motivo: 'NFS-e cancelada na Receita',
      },
    });
    await atualizarNotaLegada(atual);
    return atual;
  },
};
