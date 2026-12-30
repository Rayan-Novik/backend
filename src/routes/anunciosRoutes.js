// Anúncios da Gestão SaaS (ver controllers/anunciosController.js)
import express from 'express';
import { protect } from '../middlewares/authMiddleware.js';
import {
    somenteMaster,
    listarTodos,
    criar,
    atualizar,
    apagar,
    listarAtivos,
} from '../controllers/anunciosController.js';

const router = express.Router();

// Qualquer usuário logado: anúncios que valem para a loja dele agora
router.get('/ativos', protect, listarAtivos);

// Só a loja master (tenant 1): gerenciar
router.get('/saas', protect, somenteMaster, listarTodos);
router.post('/saas', protect, somenteMaster, criar);
router.put('/saas/:id', protect, somenteMaster, atualizar);
router.delete('/saas/:id', protect, somenteMaster, apagar);

export default router;
