import { Router } from 'express';
import { getTenantId } from '../shared/tenantHelper.js';
import { montarResumo, gerarPacote, completarXmls } from './contador.service.js';

export const contadorRouter = Router();

const ambienteDe = (req) => (String(req.query.ambiente || req.body?.ambiente || '1') === '2' ? 2 : 1);

// GET /fiscal/contador/resumo?periodo=2026-12&ambiente=1
contadorRouter.get('/resumo', async (req, res) => {
  try {
    const r = await montarResumo(getTenantId(req), req.query.periodo, ambienteDe(req));
    delete r._interno;
    res.json(r);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// GET /fiscal/contador/pacote?periodo=2026-12&ambiente=1  -> arquivo .zip
contadorRouter.get('/pacote', async (req, res) => {
  try {
    const { nomeArquivo, zip } = await gerarPacote(getTenantId(req), req.query.periodo, ambienteDe(req));
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${nomeArquivo}"`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.send(zip);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// POST /fiscal/contador/completar-xmls { periodo, ambiente } -> busca protocolos na SEFAZ (até 40 por vez)
contadorRouter.post('/completar-xmls', async (req, res) => {
  try {
    res.json(await completarXmls(getTenantId(req), req.body?.periodo, ambienteDe(req)));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
