import { Router } from 'express';
import prisma from '../../../config/prisma.js';
import { getTenantId } from '../shared/tenantHelper.js';
import { assertSafeOutboundTarget } from '../../../utils/ssrfGuard.js';

export const webhooksRouter = Router();

webhooksRouter.post('/', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const { url, eventos, estabelecimento_id, secret, ativo } = req.body;

    if (!url || !eventos) {
      return res.status(400).json({ error: 'url e eventos são obrigatórios' });
    }

    try {
      await assertSafeOutboundTarget(String(url), { requireHttpUrl: true });
    } catch (ssrfErr) {
      return res.status(400).json({ error: ssrfErr.message });
    }

    const webhook = await prisma.fiscal_webhooks.create({
      data: {
        tenant_id,
        estabelecimento_id: estabelecimento_id || null,
        url,
        eventos: Array.isArray(eventos) ? eventos.join(',') : eventos,
        secret: secret || null,
        ativo: ativo !== undefined ? ativo : true
      }
    });

    return res.status(201).json(webhook);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

webhooksRouter.get('/', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const webhooks = await prisma.fiscal_webhooks.findMany({
      where: { tenant_id: String(tenant_id) }
    });
    return res.json(webhooks);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

webhooksRouter.put('/:id', async (req, res) => {
  try {
    const currentTenantId = String(getTenantId(req));
    const { id } = req.params;
    const { tenant_id, id: _id, created_at, updated_at, ...data } = req.body;

    const existente = await prisma.fiscal_webhooks.findFirst({
      where: { id, tenant_id: currentTenantId }
    });
    if (!existente) {
      return res.status(404).json({ error: 'Webhook não encontrado.' });
    }

    if (data.url) {
      try {
        await assertSafeOutboundTarget(String(data.url), { requireHttpUrl: true });
      } catch (ssrfErr) {
        return res.status(400).json({ error: ssrfErr.message });
      }
    }

    if (data.eventos && Array.isArray(data.eventos)) {
      data.eventos = data.eventos.join(',');
    }

    const webhook = await prisma.fiscal_webhooks.update({
      where: { id: existente.id },
      data
    });
    return res.json(webhook);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

webhooksRouter.delete('/:id', async (req, res) => {
  try {
    const currentTenantId = String(getTenantId(req));
    const existente = await prisma.fiscal_webhooks.findFirst({
      where: { id: req.params.id, tenant_id: currentTenantId }
    });
    if (!existente) {
      return res.status(404).json({ error: 'Webhook não encontrado.' });
    }
    await prisma.fiscal_webhooks.delete({
      where: { id: existente.id }
    });
    return res.status(204).send();
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});
