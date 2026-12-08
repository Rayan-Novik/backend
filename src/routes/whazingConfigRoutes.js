import { Router } from 'express';
import { getWhazingConfig, updateWhazingConfig } from '../controllers/integration/whazing/WhazingConfigController.js';
import { protect } from '../middlewares/authMiddleware.js';
import { requirePermission } from '../middlewares/permissionMiddleware.js';

const router = Router();

// 🔒 Aplica autenticação + bloqueio de clientes da loja + permissão de gerenciamento
router.use(protect);
router.use((req, res, next) => {
    if (req.user && req.user.role === 'CLIENTE') {
        return res.status(403).json({ message: 'Acesso restrito à equipe da loja.' });
    }
    next();
});
router.use(requirePermission('SETTINGS_MANAGE'));

router.get('/', getWhazingConfig);
router.post('/', updateWhazingConfig);

export default router;