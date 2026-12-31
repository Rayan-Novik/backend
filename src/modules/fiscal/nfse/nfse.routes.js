// Rotas da NFS-e Padrão Nacional (montadas em /api/fiscal/nfse, já com login e loja do módulo fiscal)
import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import prisma from '../../../config/prisma.js';
import { getTenantId } from '../shared/tenantHelper.js';
import { NFSeService, ErroNFSe } from './NFSeService.js';
import { ambienteDaLoja } from '../shared/ambiente.js';
import { URL_SEFIN } from './sefin.js';

export const nfseRouter = Router();

const TABELAS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tabelas-nfse.json');
const digitos = (s) => String(s ?? '').replace(/\D/g, '');

const SEM_XML = {
  id: true, id_pedido: true, ambiente: true, serie: true, numero: true, id_dps: true, chave_acesso: true,
  numero_nfse: true, status: true, motivo: true, codigo_retorno: true, c_trib_nac: true, c_nbs: true,
  descricao: true, tomador_doc: true, tomador_nome: true, valor_servicos: true, aliquota_iss: true,
  iss_retido: true, data_competencia: true, data_emissao: true, data_autorizacao: true,
  data_cancelamento: true, motivo_cancelamento: true,
};

// Erro de regra (ErroNFSe) vira mensagem para o lojista; o resto é erro interno
const rota = (fn) => async (req, res) => {
  try {
    await fn(req, res, getTenantId(req));
  } catch (e) {
    if (e instanceof ErroNFSe || e.status) return res.status(e.status || 422).json({ message: e.message, campo: e.campo || null });
    console.error('[NFS-e]', e);
    return res.status(500).json({ message: 'Erro interno ao processar a NFS-e. Tente de novo ou fale com o suporte.' });
  }
};

// Tabelas oficiais: lista nacional de serviços, NBS e indicador da operação do IBS/CBS
nfseRouter.get('/tabelas', (req, res) => {
  res.set('Cache-Control', 'private, max-age=86400');
  res.type('application/json').send(fs.readFileSync(TABELAS));
});

nfseRouter.get('/config', rota(async (req, res, tid) => {
  const [config, ambiente] = await Promise.all([NFSeService.obterConfig(tid), ambienteDaLoja(tid)]);
  // Situação dos cadastros que a NFS-e usa, para a tela avisar o que falta
  const estab = await prisma.fiscal_estabelecimentos.findFirst({
    where: { tenant_id: String(tid) },
    select: { cnpj: true, codigo_municipio_ibge: true, municipio: true, empresa: { select: { im: true } }, certificados: { where: { ativo: true }, select: { validade_fim: true }, take: 1 } },
  });
  res.json({
    ...config,
    ambiente,
    servidor: URL_SEFIN[ambiente === 1 ? 1 : 2],
    loja: estab ? {
      cnpj: estab.cnpj, municipio: estab.municipio, codigo_municipio: estab.codigo_municipio_ibge,
      inscricao_municipal: estab.empresa?.im || null, certificado_validade: estab.certificados?.[0]?.validade_fim || null,
    } : null,
  });
}));

nfseRouter.put('/config', rota(async (req, res, tid) => {
  res.json(await NFSeService.salvarConfig(tid, req.body));
}));

// Serviços da loja (produtos do tipo Serviço) com os códigos da NFS-e
nfseRouter.get('/servicos', rota(async (req, res, tid) => {
  const servicos = await prisma.produtos.findMany({
    where: { id_tenant: Number(tid), tipo_produto: 'SERVICO' },
    select: { id_produto: true, nome: true, preco: true, ativo: true, c_trib_nac: true, nbs: true, c_ind_op: true, cst_ibs_cbs: true, cClassTrib: true, aliq_iss: true },
    orderBy: { nome: 'asc' },
  });
  res.json(servicos);
}));

nfseRouter.put('/servicos/:idProduto', rota(async (req, res, tid) => {
  const id = Number(req.params.idProduto);
  const produto = await prisma.produtos.findFirst({ where: { id_produto: id, id_tenant: Number(tid), tipo_produto: 'SERVICO' } });
  if (!produto) return res.status(404).json({ message: 'Serviço não encontrado nesta loja.' });
  const b = req.body || {};
  const data = {};
  const codigo = (campo, tamanho, destino = campo) => {
    if (!(campo in b)) return;
    const v = digitos(b[campo]);
    if (v && v.length !== tamanho) throw new ErroNFSe(`O campo ${campo} deve ter ${tamanho} números.`, campo);
    data[destino] = v || null;
  };
  codigo('c_trib_nac', 6);
  codigo('nbs', 9);
  codigo('c_ind_op', 6);
  codigo('cst_ibs_cbs', 3);
  codigo('cClassTrib', 6);
  if (data.cClassTrib && (data.cst_ibs_cbs || produto.cst_ibs_cbs) && !data.cClassTrib.startsWith(data.cst_ibs_cbs || produto.cst_ibs_cbs)) {
    throw new ErroNFSe('A classificação tributária (cClassTrib) deve começar pelo CST do IBS/CBS.', 'cClassTrib');
  }
  if ('aliq_iss' in b) {
    const a = b.aliq_iss === '' || b.aliq_iss === null ? 0 : Number(b.aliq_iss);
    if (!(a >= 0 && a <= 5)) throw new ErroNFSe('A alíquota do ISS vai de 0% a 5%.', 'aliq_iss');
    data.aliq_iss = a;
  }
  const atualizado = await prisma.produtos.update({
    where: { id_produto: id },
    data,
    select: { id_produto: true, nome: true, c_trib_nac: true, nbs: true, c_ind_op: true, cst_ibs_cbs: true, cClassTrib: true, aliq_iss: true },
  });
  res.json(atualizado);
}));

nfseRouter.get('/', rota(async (req, res, tid) => {
  const where = { tenant_id: String(tid) };
  if (req.query.status) where.status = String(req.query.status);
  if (req.query.id_pedido) where.id_pedido = Number(req.query.id_pedido);
  const take = Math.min(Number(req.query.limite) || 50, 200);
  const skip = Math.max(Number(req.query.pagina) - 1 || 0, 0) * take;
  const [notas, total] = await Promise.all([
    prisma.fiscal_nfse.findMany({ where, select: SEM_XML, orderBy: { created_at: 'desc' }, take, skip }),
    prisma.fiscal_nfse.count({ where }),
  ]);
  res.json({ notas, total });
}));

nfseRouter.post('/previa', rota(async (req, res, tid) => {
  res.json(await NFSeService.previa(tid, req.body || {}));
}));

nfseRouter.post('/emitir', rota(async (req, res, tid) => {
  const r = await NFSeService.emitir(tid, req.body || {});
  const nota = await prisma.fiscal_nfse.findUnique({ where: { id: r.nota.id }, select: SEM_XML });
  res.status(r.ja_existia ? 200 : 201).json({ ja_existia: r.ja_existia, nota });
}));

nfseRouter.get('/:id', rota(async (req, res, tid) => {
  const nota = await prisma.fiscal_nfse.findFirst({ where: { id: req.params.id, tenant_id: String(tid) }, select: SEM_XML });
  if (!nota) return res.status(404).json({ message: 'Nota de serviço não encontrada.' });
  res.json(nota);
}));

nfseRouter.get('/:id/xml', rota(async (req, res, tid) => {
  const nota = await prisma.fiscal_nfse.findFirst({ where: { id: req.params.id, tenant_id: String(tid) } });
  if (!nota) return res.status(404).json({ message: 'Nota de serviço não encontrada.' });
  const tipo = req.query.tipo === 'evento' ? nota.xml_evento : req.query.tipo === 'dps' ? nota.xml_dps : (nota.xml_nfse || nota.xml_dps);
  if (!tipo) return res.status(404).json({ message: 'Esta nota não tem esse XML.' });
  const nome = `${nota.chave_acesso || nota.id_dps}${req.query.tipo === 'evento' ? '-cancelamento' : ''}.xml`;
  res.set('Content-Disposition', `attachment; filename="${nome}"`);
  res.type('application/xml').send(tipo);
}));

const acao = (fn) => rota(async (req, res, tid) => {
  const nota = await fn(tid, req.params.id, req.body || {});
  res.json(await prisma.fiscal_nfse.findUnique({ where: { id: nota.id }, select: SEM_XML }));
});

nfseRouter.post('/:id/consultar', acao((tid, id) => NFSeService.consultar(tid, id)));
nfseRouter.post('/:id/descartar', acao((tid, id) => NFSeService.descartar(tid, id)));
nfseRouter.post('/:id/cancelar', acao((tid, id, b) => NFSeService.cancelar(tid, id, { cMotivo: b.cMotivo, xMotivo: b.xMotivo })));
