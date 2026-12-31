import express from 'express';
import sharedPrisma from '../config/prisma.js';
import { protect, admin } from '../middlewares/authMiddleware.js';
import { limparCacheModulos } from '../services/planoModulosService.js';
import { listarAcessos, encerrarAcessos } from '../services/suporteRevendaService.js';

// ============================================================================
// LOJA DE REVENDA: o dono vê quem é o revendedor, autoriza ou não o acesso
// de suporte e vê/encerra cada acesso que o revendedor fez.
// ============================================================================

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)
const router = express.Router();
router.use(protect, admin);

// Só o dono de verdade decide (o próprio suporte do revendedor não pode)
const soDono = (req, res, next) => {
    if (!req.user?.is_dono || req.user?.suporte_revenda) return res.status(403).json({ message: 'Só o dono da loja pode mudar isso.' });
    next();
};

router.get('/', async (req, res) => {
    try {
        const loja = await prisma.tenants.findUnique({
            where: { id: Number(req.tenantId) },
            select: { id_revendedor: true, revenda_suporte_autorizado: true, revendedor: { select: { nome: true, telefone: true, email: true } } }
        });
        if (!loja?.id_revendedor) return res.json({ revenda: null });
        res.json({
            revenda: loja.revendedor,
            suporte_autorizado: loja.revenda_suporte_autorizado,
            em_suporte_agora: !!req.user?.suporte_revenda,
            acessos: await listarAcessos({ id_tenant: Number(req.tenantId) }),
        });
    } catch (e) {
        console.error('[Minha revenda]', e.message);
        res.status(500).json({ message: 'Não foi possível carregar.' });
    }
});

router.put('/suporte', soDono, async (req, res) => {
    try {
        const autorizado = !!req.body?.autorizado;
        await prisma.tenants.update({ where: { id: Number(req.tenantId) }, data: { revenda_suporte_autorizado: autorizado } });
        // Tirou a autorização: encerra na hora os acessos abertos
        if (!autorizado) await encerrarAcessos({ id_tenant: Number(req.tenantId) }, 'AUTORIZACAO_REMOVIDA');
        limparCacheModulos();
        res.json({ suporte_autorizado: autorizado });
    } catch (e) {
        console.error('[Minha revenda] suporte:', e.message);
        res.status(500).json({ message: 'Não foi possível salvar.' });
    }
});

router.post('/suporte/encerrar', soDono, async (req, res) => {
    const r = await encerrarAcessos({ id_tenant: Number(req.tenantId) }, 'ENCERRADO_PELA_LOJA');
    res.json({ encerrados: r.count });
});

// O próprio revendedor sai do modo suporte (botão "Sair do suporte" no painel)
router.post('/suporte/sair', async (req, res) => {
    const s = req.user?.suporte_revenda;
    if (!s) return res.status(400).json({ message: 'Você não está em modo suporte.' });
    await encerrarAcessos({ id: s.id_acesso }, 'SAIU');
    res.json({ ok: true });
});

export default router;
