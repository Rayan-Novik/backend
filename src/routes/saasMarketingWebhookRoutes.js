// Webhook público da Meta para o Marketing da Gestão SaaS (Lead Ads).
// Montado antes do tenantResolver: a Meta não manda loja.
import express from 'express';
import { verificarWebhook, assinaturaValida, receberLeads } from '../services/marketing/metaMarketing.js';
import prisma from '../config/prisma.js';
import { entrarComCodigo } from '../services/marketing/appSaas.js';

const router = express.Router();

// Imagem de post guardada no banco. Pública porque a Meta baixa daqui; a chave é aleatória.
router.get('/imagem/:arquivo', async (req, res) => {
    const chave = String(req.params.arquivo || '').replace(/\.jpe?g$/i, '');
    if (!/^[a-f0-9]{16,40}$/.test(chave)) return res.sendStatus(404);
    let img = null;
    try { img = await prisma.mkt_imagens.findUnique({ where: { chave } }); } catch (_) { img = null; }
    if (!img) return res.sendStatus(404);
    res.set({ 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'Cross-Origin-Resource-Policy': 'cross-origin' });
    res.send(Buffer.from(img.dados));
});

// App Azun SaaS: troca o código de 6 números (gerado no painel) por um acesso do celular
router.post('/app/entrar', async (req, res) => {
    try { res.json(await entrarComCodigo(req.body?.codigo, req.body?.aparelho)); } catch (e) { res.status(e.status || 500).json({ message: e.status ? e.message : 'Não consegui entrar agora.' }); }
});

// Verificação do endereço (a Meta chama uma vez ao cadastrar o webhook)
router.get('/meta', async (req, res) => {
    const desafio = await verificarWebhook(req.query).catch(() => null);
    if (desafio === null) return res.sendStatus(403);
    res.status(200).type('text/plain').send(desafio);
});

// Leads novos: só aceita se a assinatura bater com o App Secret
router.post('/meta', async (req, res) => {
    const ok = await assinaturaValida(req.rawBody, req.get('x-hub-signature-256')).catch(() => false);
    if (!ok) return res.sendStatus(401);
    res.sendStatus(200); // responde logo; a Meta reenvia se demorar
    receberLeads(req.body).catch((e) => console.error('[Marketing Meta] webhook:', e.message));
});

export default router;
