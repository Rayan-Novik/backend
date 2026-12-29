import express from 'express';
import { listarCrediario, salvarConfigCrediario, adicionarClienteCrediario, atualizarClienteCrediario, bloquearClienteCrediario, removerClienteCrediario, extratoClienteCrediario, consultarCrediario } from '../controllers/crediarioController.js';
import { protect } from '../middlewares/authMiddleware.js';
// 🟢 Importando a nossa catraca inteligente! ADEUS ADMIN!
import { requirePermission } from '../middlewares/permissionMiddleware.js';
import {
    getDashboardFinanceiro,
    getRelatorioTransacoes,
    listarContasPagar,
    criarContaPagar,
    baixarContaPagar,
    listarContasReceber,
    baixarContaReceber,
    listarCategorias,
    criarCategoria,
    getContaPagarById,
    getContaReceberById,
    getDRE,
    getRelatorioFlashCaixa,
    getDetalhesSessaoCaixa,
} from '../controllers/financialController.js';
import {
    getOpcoesContas, buscarClientesConta, criarContaPagarValidada, criarContaReceber,
    editarConta, cancelarConta, estornarBaixa
} from '../controllers/financeiroContasController.js';

const router = express.Router();

// ============================================================
// 📊 1. DASHBOARD & RELATÓRIOS (Requer Auditoria Financeira)
// ============================================================

// Fluxo de caixa, resumo de entradas/saídas e previsões
router.get('/dashboard', protect, requirePermission('FINANCEIRO_VIEW'), getDashboardFinanceiro);

// Relatório detalhado de transações (Gateway/PDV)
router.get('/transactions', protect, requirePermission('FINANCEIRO_VIEW'), getRelatorioTransacoes);

// Rota de compatibilidade
router.get('/financeiro', protect, requirePermission('FINANCEIRO_VIEW'), getRelatorioTransacoes); 

router.get('/dre', protect, requirePermission('FINANCEIRO_VIEW'), getDRE);

// ⚡ Relatório Flash de Caixa (Vendas, Métodos, Operadores, Caixas e Horários)
router.get('/flash-caixa', protect, requirePermission('FINANCEIRO_VIEW'), getRelatorioFlashCaixa);

// 🔍 Detalhes completos de uma sessão/fechamento de caixa
router.get('/caixa-detalhes/:id_caixa', protect, requirePermission('FINANCEIRO_VIEW'), getDetalhesSessaoCaixa);


// ============================================================
// 💸 2. CONTAS A PAGAR (Requer Gestão de Contas)
// ============================================================

router.get('/payables', protect, requirePermission('CONTAS_MANAGE'), listarContasPagar);
router.get('/payables/:id', protect, requirePermission('CONTAS_MANAGE'), getContaPagarById);
router.post('/payables', protect, requirePermission('CONTAS_MANAGE'), criarContaPagarValidada);
router.put('/payables/:id', protect, requirePermission('CONTAS_MANAGE'), editarConta('pagar'));
router.post('/payables/:id/cancel', protect, requirePermission('CONTAS_MANAGE'), cancelarConta('pagar'));
router.post('/payables/:id/pay', protect, requirePermission('CONTAS_MANAGE'), baixarContaPagar);


// ============================================================
// 💰 3. CONTAS A RECEBER (Requer Gestão de Contas)
// ============================================================

router.get('/receivables', protect, requirePermission('CONTAS_MANAGE'), listarContasReceber);
router.get('/receivables/:id', protect, requirePermission('CONTAS_MANAGE'), getContaReceberById);
router.post('/receivables/:id/receive', protect, requirePermission('CONTAS_MANAGE'), baixarContaReceber);
router.post('/receivables', protect, requirePermission('CONTAS_MANAGE'), criarContaReceber);
router.put('/receivables/:id', protect, requirePermission('CONTAS_MANAGE'), editarConta('receber'));
router.post('/receivables/:id/cancel', protect, requirePermission('CONTAS_MANAGE'), cancelarConta('receber'));

// Opções da tela e estorno de pagamento
// Crediário
router.get('/crediario', protect, requirePermission('CONTAS_MANAGE'), listarCrediario);
router.put('/crediario/config', protect, requirePermission('CONTAS_MANAGE'), salvarConfigCrediario);
router.post('/crediario/clientes', protect, requirePermission('CONTAS_MANAGE'), adicionarClienteCrediario);
router.get('/crediario/clientes/:id_usuario', protect, requirePermission('CONTAS_MANAGE'), extratoClienteCrediario);
router.put('/crediario/clientes/:id_usuario', protect, requirePermission('CONTAS_MANAGE'), atualizarClienteCrediario);
router.post('/crediario/clientes/:id_usuario/bloqueio', protect, requirePermission('CONTAS_MANAGE'), bloquearClienteCrediario);
router.delete('/crediario/clientes/:id_usuario', protect, requirePermission('CONTAS_MANAGE'), removerClienteCrediario);
router.get('/crediario/consulta/:id_usuario', protect, consultarCrediario);
router.get('/contas/opcoes', protect, requirePermission('CONTAS_MANAGE'), getOpcoesContas);
router.get('/contas/clientes', protect, requirePermission('CONTAS_MANAGE'), buscarClientesConta);
router.post('/contas/baixas/:id/estornar', protect, requirePermission('CONTAS_MANAGE'), estornarBaixa);


// ============================================================
// 🏷️ 4. CATEGORIAS FINANCEIRAS (Requer Gestão de Contas)
// ============================================================

router.get('/categories', protect, requirePermission('CONTAS_MANAGE'), listarCategorias);
router.post('/categories', protect, requirePermission('CONTAS_MANAGE'), criarCategoria);

export default router;