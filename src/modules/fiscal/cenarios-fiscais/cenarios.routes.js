import { Router } from 'express';
import prisma from '../../../config/prisma.js';
import { getTenantId } from '../shared/tenantHelper.js';
import { sugerirCfops } from './cfopPorDestino.js';

export const cenariosRouter = Router();

const cfop4 = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 4 ? d : null; };
const cenarioDaLoja = async (id, tenant_id) => {
  const c = await prisma.fiscal_cenarios_fiscais.findUnique({ where: { id: String(id) } });
  return c && c.tenant_id === String(tenant_id) ? c : null;
};

// GET /cenarios/sugestao-cfop?cfop=5102 -> CFOPs para outro estado e exterior, com descrição oficial
cenariosRouter.get('/sugestao-cfop', async (req, res) => {
  try {
    const sug = sugerirCfops(req.query.cfop);
    const codigos = [...new Set(Object.values(sug))];
    const tabela = await prisma.fiscal_cfops.findMany({
      where: { codigo: { in: codigos }, tenant_id: { in: ['GLOBAL', String(getTenantId(req))] } },
      select: { codigo: true, descricao: true }
    });
    const desc = Object.fromEntries(tabela.map(t => [t.codigo, t.descricao]));
    return res.json(Object.fromEntries(Object.entries(sug).map(([k, c]) => [k, { codigo: c, descricao: desc[c] || null }])));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

cenariosRouter.post('/', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const { operacao, documento, finalidade, modelo, cfop_padrao, movimenta_estoque, gera_financeiro,
      cfop_interestadual, cfop_interestadual_nao_contrib, cfop_exterior } = req.body;

    const cenario = await prisma.fiscal_cenarios_fiscais.create({
      data: {
        tenant_id,
        operacao,
        documento: documento || (String(modelo) === '65' ? 'NFC-e' : 'NF-e'),
        finalidade: Number(finalidade || 1),
        modelo: String(modelo || '55'),
        cfop_padrao,
        cfop_interestadual: cfop4(cfop_interestadual),
        cfop_interestadual_nao_contrib: cfop4(cfop_interestadual_nao_contrib),
        cfop_exterior: cfop4(cfop_exterior),
        movimenta_estoque: Boolean(movimenta_estoque),
        gera_financeiro: Boolean(gera_financeiro)
      }
    });
    return res.status(201).json(cenario);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

cenariosRouter.get('/', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);

    const cenarios = await prisma.fiscal_cenarios_fiscais.findMany({
      where: { tenant_id: String(tenant_id) }
    });
    return res.json(cenarios);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

cenariosRouter.put('/:id', async (req, res) => {
  try {
    if (!(await cenarioDaLoja(req.params.id, getTenantId(req)))) {
      return res.status(404).json({ error: 'Tipo de venda não encontrado.' });
    }
    const { tenant_id, id, created_at, updated_at, ...updateData } = req.body;
    if (updateData.finalidade !== undefined) updateData.finalidade = Number(updateData.finalidade);
    for (const k of ['cfop_interestadual', 'cfop_interestadual_nao_contrib', 'cfop_exterior']) {
      if (k in updateData) updateData[k] = cfop4(updateData[k]);
    }
    const result = await prisma.fiscal_cenarios_fiscais.update({
      where: { id: req.params.id },
      data: updateData
    });
    return res.json(result);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

cenariosRouter.delete('/:id', async (req, res) => {
  try {
    if (!(await cenarioDaLoja(req.params.id, getTenantId(req)))) {
      return res.status(404).json({ error: 'Tipo de venda não encontrado.' });
    }
    await prisma.fiscal_cenarios_fiscais.delete({ where: { id: req.params.id } });
    return res.status(204).send();
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});
