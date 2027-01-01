import express from 'express';
import { 
    getStatusCaixa, 
    abrirCaixa, 
    fecharCaixa, 
    adicionarMovimentacao, 
    registrarVendaPDV,     
    getHistoricoVendas,
    getRelatorioFechamento,
    conferirFechamento,
    getHistoricoCaixas,
    receberSaldoPendente, // 🟢 NOVA FUNÇÃO IMPORTADA AQUI
    gerarPdfA4,           // 🟢 Rota de Impressão A4
    imprimirTermicaCaixa, // 🟢 Rota de Impressão Térmica
    emitirNotaDeVendaPDV, // 🟢 Emissão Fiscal Sob Demanda no PDV
    listarCaixasPDV,
    criarCaixaPDV,
    atualizarCaixaPDV,
    excluirCaixaPDV,
    regerarTokenCaixaPDV,
    dispararCargaCaixasPDV,
    obterCargaSyncCaixa,
    vincularCaixaPDV,
    obterMesasSync,
    obterEntregasSync,
    liberarMesaCaixa,
    cancelarVendaPDV,
    obterModulosConfigPDV,
    atualizarModulosConfigPDV,
    obterModulosConfigCaixaPublico,
    validarEVincularCaixa,
    limparVinculoCaixaPublico,
    recincronizarHwidCaixa,
    desvincularHwidCaixa,
    obterVersaoPDV,
    obterStatusSessaoCaixa,
    iniciarSessaoCaixa,
    assumirSessaoCaixa,
    heartbeatSessaoCaixa,
    encerrarSessaoCaixa,
    obterComposicoesProdutoPDV
} from '../controllers/vendaslocais/pdvController.js';

import {
    getSmartPosStatus,
    getSmartPosDevices,
    setSmartPosDeviceMode,
    bindSmartPosDeviceToCaixa,
    createSmartPosCharge,
    listSmartPosTransactions,
    getSmartPosTransactionStatus,
    cancelSmartPosCharge,
    simulateSmartPosDecision
} from '../controllers/vendaslocais/posController.js';

import { protect } from '../middlewares/authMiddleware.js';
// 🟢 Importando a nossa catraca inteligente
import { requirePermission } from '../middlewares/permissionMiddleware.js';
import { opcoesNotaVenda, emitirNotaVenda, clientesDaNota, pdfNotaVenda } from '../controllers/vendaslocais/notaDaVendaController.js';

import { obterVendaAbertaCaixa, salvarVendaAbertaCaixa, obterVendaAbertaWeb, salvarVendaAbertaWeb } from '../controllers/vendaslocais/pdvVendaAbertaController.js';
import { buscarClientesCaixa, crediarioClienteCaixa, verificarCrediarioCaixa, receberCrediarioCaixa, buscarClientesWeb, crediarioClienteWeb, verificarCrediarioWeb, receberCrediarioWeb } from '../controllers/vendaslocais/pdvClientesController.js';

const router = express.Router();

// 🩺 Health Check público para checagem de conectividade do PDV Desktop
router.all('/health', (req, res) => res.json({ status: 'OK', online: true, timestamp: new Date().toISOString() }));

// --- ACESSOS GERAIS DO OPERADOR (Quem tem PDV_ACCESS pode fazer) ---
// Usamos requirePermission('PDV_ACCESS') para garantir que o cara tem o cargo certo
router.get('/status', protect, requirePermission('PDV_ACCESS'), getStatusCaixa);
router.post('/abrir', protect, requirePermission('PDV_ACCESS'), abrirCaixa);
router.post('/fechar', protect, requirePermission('PDV_ACCESS'), fecharCaixa);
router.post('/venda', protect, requirePermission('PDV_ACCESS'), registrarVendaPDV);
router.post('/venda/cancelar', protect, requirePermission('PDV_ACCESS'), cancelarVendaPDV);
router.post('/venda/:id_pedido/emitir-fiscal', protect, requirePermission('PDV_ACCESS'), emitirNotaDeVendaPDV);
// Nota da venda: NFC-e, NF-e ou NFS-e (PDV web e Gestor)
router.get('/venda/:id_pedido/notas', protect, requirePermission('PDV_ACCESS'), opcoesNotaVenda);
router.post('/venda/:id_pedido/nota', protect, requirePermission('PDV_ACCESS'), requirePermission(['FISCAL_EMITIR', 'FISCAL_MANAGE']), emitirNotaVenda);
router.get('/notas/clientes', protect, requirePermission('PDV_ACCESS'), clientesDaNota);
router.get('/notas/:id/pdf', protect, requirePermission('PDV_ACCESS'), pdfNotaVenda);
router.get('/vendas', protect, requirePermission('PDV_ACCESS'), getHistoricoVendas);

// 🟢 NOVA ROTA: RECEBER RESTANTE DO PEDIDO NO BALCÃO (Sinal Online + Restante Local)
router.post('/receber-restante/:id_pedido', protect, requirePermission('PDV_ACCESS'), receberSaldoPendente);

// 🖨️ ROTAS DE IMPRESSÃO
router.get('/imprimir/a4/:id', protect, requirePermission('PDV_ACCESS'), gerarPdfA4);
router.post('/imprimir/termica/:id', protect, requirePermission('PDV_ACCESS'), imprimirTermicaCaixa);

// 📦 GESTÃO DE TERMINAIS E CAIXAS DO PDV (COM SÉRIES NFC-E)
router.get('/versao', obterVersaoPDV);
router.post('/caixas/validar-vincular', validarEVincularCaixa);
router.post('/caixas/limpar-vinculo', limparVinculoCaixaPublico);
router.post('/caixas/recincronizar-hwid', recincronizarHwidCaixa);
// Venda aberta do PDV de computador (antes das rotas /caixas/:id)
router.get('/caixas/venda-aberta', obterVendaAbertaCaixa);
router.put('/caixas/venda-aberta', salvarVendaAbertaCaixa);
router.post('/caixas/:id/desvincular-hwid', protect, requirePermission('PDV_ACCESS'), desvincularHwidCaixa);
router.get('/caixas', protect, requirePermission('PDV_ACCESS'), listarCaixasPDV);
router.post('/caixas', protect, requirePermission('PDV_ACCESS'), criarCaixaPDV);
router.put('/caixas/:id', protect, requirePermission('PDV_ACCESS'), atualizarCaixaPDV);
router.delete('/caixas/:id', protect, requirePermission('PDV_ACCESS'), excluirCaixaPDV);
router.post('/caixas/:id/regerar-token', protect, requirePermission('PDV_ACCESS'), regerarTokenCaixaPDV);
router.post('/caixas/disparar-carga', protect, requirePermission('PDV_ACCESS'), dispararCargaCaixasPDV);
router.get('/caixas/carga-sync', obterCargaSyncCaixa);
// Clientes e crediário no PDV de computador (token do caixa)
// Venda aberta compartilhada entre o PDV de computador e o PDV web
router.get('/venda-aberta/:caixaId', protect, requirePermission('PDV_ACCESS'), obterVendaAbertaWeb);
router.put('/venda-aberta/:caixaId', protect, requirePermission('PDV_ACCESS'), salvarVendaAbertaWeb);
router.get('/caixas/clientes', buscarClientesCaixa);
router.get('/caixas/clientes/:id/crediario', crediarioClienteCaixa);
router.post('/caixas/crediario/verificar', verificarCrediarioCaixa);
router.post('/caixas/crediario/receber', receberCrediarioCaixa);
// Clientes e crediário no PDV web (usuário logado)
router.get('/clientes', protect, requirePermission('PDV_ACCESS'), buscarClientesWeb);
router.get('/clientes/:id/crediario', protect, requirePermission('PDV_ACCESS'), crediarioClienteWeb);
router.post('/crediario/verificar', protect, requirePermission('PDV_ACCESS'), verificarCrediarioWeb);
router.post('/crediario/receber', protect, requirePermission('PDV_ACCESS'), receberCrediarioWeb);
router.get('/produtos/:id/composicoes', protect, requirePermission('PDV_ACCESS'), obterComposicoesProdutoPDV);
router.post('/caixas/vincular', vincularCaixaPDV);
router.get('/caixas/mesas', obterMesasSync);
router.get('/caixas/entregas', obterEntregasSync);
router.post('/caixas/mesas/liberar', liberarMesaCaixa);
router.get('/caixas/modulos', obterModulosConfigCaixaPublico);
router.get('/modulos-config', protect, requirePermission('PDV_ACCESS'), obterModulosConfigPDV);
router.put('/modulos-config', protect, requirePermission('PDV_ACCESS'), atualizarModulosConfigPDV);

// 🔒 GESTÃO DE SESSÕES EXCLUSIVAS (DESKTOP .EXE vs PDV WEB)
router.get('/caixas/status-sessao', obterStatusSessaoCaixa);
router.get('/caixas/status-sessao/:id', obterStatusSessaoCaixa);
router.post('/caixas/iniciar-sessao', iniciarSessaoCaixa);
router.post('/caixas/assumir', assumirSessaoCaixa);
router.post('/caixas/heartbeat', heartbeatSessaoCaixa);
router.post('/caixas/desconectar', encerrarSessaoCaixa);


// 💳 SMART POS / MAQUININHAS MERCADO PAGO POINT & PIX GATEWAY (Via AzunService / WebPDV)
router.get('/pos/status', protect, getSmartPosStatus);
router.get('/pos/devices', protect, getSmartPosDevices);
router.post('/pos/devices/:deviceId/mode', protect, setSmartPosDeviceMode);
router.post('/pos/caixas/vincular-device', protect, bindSmartPosDeviceToCaixa);
router.post('/pos/cobrar', protect, createSmartPosCharge);
router.get('/pos/transacoes', protect, listSmartPosTransactions);
router.get('/pos/transacoes/:id', protect, getSmartPosTransactionStatus);
router.post('/pos/transacoes/:id/cancelar', protect, cancelSmartPosCharge);
router.post('/pos/transacoes/:id/simular', protect, simulateSmartPosDecision);

// --- ACESSOS FINANCEIROS (Ações sensíveis no caixa) ---

// Sangria e Suprimento exigem permissão de gestão financeira
router.post('/movimentacao', protect, requirePermission('FINANCEIRO_MANAGE'), adicionarMovimentacao);

// Conferência de fechamento e relatórios exigem visualização financeira
router.post('/conferir', protect, requirePermission('FINANCEIRO_VIEW'), conferirFechamento);
router.get('/historico-caixas', protect, requirePermission('FINANCEIRO_VIEW'), getHistoricoCaixas);
router.get('/relatorio/:id_caixa', protect, requirePermission('FINANCEIRO_VIEW'), getRelatorioFechamento);

export default router;