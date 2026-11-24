import express from 'express';
import { 
    ativarCaixa, 
    sincronizarMovimentoOffline, 
    sincronizarCatalogo 
} from './syncController.js';

const router = express.Router();

// Rotas públicas do PDV Desktop (autenticação feita por Token do Caixa / HWID)
router.post('/ativar-caixa', ativarCaixa);
router.post('/movimento', sincronizarMovimentoOffline);
router.get('/catalogo', sincronizarCatalogo);
router.get('/health', (req, res) => res.json({ status: 'ONLINE', timestamp: new Date() }));

export default router;
