import express from 'express';
import { protect } from '../middlewares/authMiddleware.js';
import { requirePermission } from '../middlewares/permissionMiddleware.js';
import { 
    obterCredenciaisAgente,
    listarImpressoras, 
    criarImpressora, 
    atualizarImpressora,
    removerImpressora, 
    vincularCategoriaImpressora 
} from '../controllers/vendaslocais/impressoraController.js';

const router = express.Router();

// Todas as rotas exigem usuário logado
router.use(protect);

// Credenciais e status do serviço AzunImpressora (liberado para qualquer operador logado parear o caixa)
router.get('/agente/credenciais', obterCredenciaisAgente);

// Gerenciamento de impressoras e regras exige permissão da unidade
router.use(requirePermission('CONFIG_UNIDADES'));

router.get('/', listarImpressoras);
router.post('/', criarImpressora);
router.put('/:id', atualizarImpressora);
router.delete('/:id', removerImpressora);

// Rota híbrida para gerenciar a regra na tabela de categorias
router.put('/categorias/:id_categoria', vincularCategoriaImpressora);

export default router;