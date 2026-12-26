import express from 'express';
import * as ifoodController from '../controllers/integration/ifood/ifoodController.js';
import * as produtoIfoodController from '../controllers/integration/ifood/produtoIfoodController.js';
import { protect } from '../middlewares/authMiddleware.js';
import { requirePermission } from '../middlewares/permissionMiddleware.js';

const router = express.Router();

// Todas as rotas exigem login (garante req.tenantId)
router.use(protect);

const ver = requirePermission(['IFOOD_VIEW', 'IFOOD_MANAGER']);
const gerir = requirePermission('IFOOD_MANAGER');

// ---------------- Conexão (app único da Azun) ----------------
router.get('/status', ver, ifoodController.checkAuthStatus);
router.post('/vinculo/iniciar', gerir, ifoodController.iniciarVinculo);
router.post('/vinculo/concluir', gerir, ifoodController.concluirVinculo);
router.post('/vinculo/loja', gerir, ifoodController.escolherLoja);
router.delete('/auth', gerir, ifoodController.disconnectIfood);

// ---------------- Pedidos ----------------
router.get('/pedidos', ver, ifoodController.listarPedidos);
router.post('/pedidos/sincronizar', ver, ifoodController.sincronizarAgora);
router.get('/pedidos/:orderId', ver, ifoodController.verPedido);
router.get('/pedidos/:orderId/motivos-cancelamento', gerir, ifoodController.motivosCancelamento);
router.post('/pedidos/:orderId/cancelar', gerir, ifoodController.cancelarPedido);
router.post('/pedidos/:orderId/disputa', gerir, ifoodController.responderDisputa);
router.post('/pedidos/:orderId/codigo', gerir, ifoodController.validarCodigo);
router.get('/pedidos/:orderId/rastreio', ver, ifoodController.rastrear);
router.post('/pedidos/:orderId/acao/:acao', gerir, ifoodController.acaoPedido); // confirmar | preparar | pronto | despachar

// ---------------- Loja (aberta, pausas e horários) ----------------
router.get('/loja', ver, ifoodController.statusLoja);
router.post('/loja/pausas', gerir, ifoodController.pausarLoja);
router.delete('/loja/pausas/:id', gerir, ifoodController.encerrarPausa);
router.put('/loja/horarios', gerir, ifoodController.salvarHorarios);

// ---------------- Avaliações e financeiro ----------------
router.get('/avaliacoes', ver, ifoodController.listarAvaliacoes);
router.post('/avaliacoes/:id/responder', gerir, ifoodController.responderAvaliacao);
router.get('/financeiro', ver, ifoodController.financeiro);

// ---------------- Cardápio ----------------
router.post('/produtos/:id/sync', gerir, produtoIfoodController.syncProdutoToIfood);     // cria/atualiza produto e oferta
router.post('/produtos/:id/foto', gerir, produtoIfoodController.syncFotoIfood);          // atualiza só a foto
router.patch('/produtos/:id/status', gerir, produtoIfoodController.updateIfoodStatus);   // pausa/retoma
router.post('/produtos/:id/combo', gerir, produtoIfoodController.syncComboIfood);
router.get('/produtos/:id/combo', ver, produtoIfoodController.getComboIfood);
router.delete('/produtos/:id/combo', gerir, produtoIfoodController.deleteComboIfood);

export default router;
