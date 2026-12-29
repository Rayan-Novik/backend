import express from 'express';
import { protect } from '../middlewares/authMiddleware.js';
import { requirePermission } from '../middlewares/permissionMiddleware.js';
import { listarClientes, obterCliente, criarCliente, atualizarCliente, consultarCep } from '../controllers/clientesController.js';

// Cadastro único de clientes (site, PDV, Novo pedido, crediário e nota fiscal)
const router = express.Router();
router.get('/', protect, requirePermission('CLIENTES_MANAGE'), listarClientes);
router.get('/cep/:cep', protect, requirePermission('CLIENTES_MANAGE'), consultarCep);
router.get('/:id', protect, requirePermission('CLIENTES_MANAGE'), obterCliente);
router.post('/', protect, requirePermission('CLIENTES_MANAGE'), criarCliente);
router.put('/:id', protect, requirePermission('CLIENTES_MANAGE'), atualizarCliente);
export default router;
