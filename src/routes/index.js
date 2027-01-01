import express from 'express';
import produtoRoutes from './produtoRoutes.js';
import usuarioRoutes from './usuarioRoutes.js';
import enderecoRoutes from './enderecoRoutes.js';
import pedidoRoutes from './pedidoRoutes.js';
import webhookRoutes from './webhookRoutes.js';
import carrinhoRoutes from './carrinhoRoutes.js';
import dashboardRoutes from './dashboardRoutes.js';
import categoriaRoutes from './categoriaRoutes.js';
import carrosselRoutes from './carrosselRoutes.js';
import destaquesRoutes from './destaquesRoutes.js';
import marcaRoutes from './marcaRoutes.js';
import configuracaoRoutes from './configuracaoRoutes.js';
import uploadRoutes from './uploadRoutes.js';
import bannerRoutes from './bannerRoutes.js';
import relatorioRoutes from './relatorioRoutes.js';
import freteRoutes from './freteRoutes.js';
import avaliacaoRoutes from './avaliacaoRoutes.js';
import comunicadoRoutes from './comunicadoRoutes.js';
import apiKeysRoutes from './apiKeysRoutes.js';
import wishlistRoutes from './wishlistRoutes.js';
import socialMediaRoutes from './socialMediaRoutes.js'
import mercadoLivreRoutes from './mercadoLivreRoutes.js';
import botRoutes from './botRoutes.js';
import uploadImagesRoutes from './uploadImagesRoutes.js';
import integrationRoutes from './integrationRoutes.js'
import paymentGatewayRoutes from './paymentGatewayRoutes.js'
import imageGeneratorRoutes from './imageGeneratorRoutes.js';
import heroBannerRoutes from './heroBannerRoutes.js'
import lojaRoutes from './lojaRoutes.js';
import cupomRoutes from './cupomRoutes.js';
import footerRoutes from './footerRoutes.js';
import emailSettingsRoutes from './emailSettingsRoutes.js';
import marketingRoutes from './marketingRoutes.js';
import saasMarketingRoutes from './saasMarketingRoutes.js';
import publicRoutes from './publicRoutes.js';
import fornecedorRoutes from './fornecedorRoutes.js';
import automationRoutes from './automationRoutes.js';
import pdvRoutes from './pdvRoutes.js';
import financialRoutes from './financialRoutes.js';
import { getPaymentConfig } from '../controllers/configuracaoController.js';
import whatsappRoutes from './whatsappRoutes.js';
import tenantRoutes from './tenantRoutes.js';
import anunciosRoutes from './anunciosRoutes.js';
import faturaRoutes from './faturaRoutes.js';
import sitemapRoutes from './sitemapRoutes.js';
import { renderOgTags } from '../controllers/ogController.js';
import cargoRoutes from './cargoRoutes.js';
import ifoodRoutes from './ifoodRoutes.js';
import publicApiRoutes from './publicApiRoutes.js';
import publicIntegrationRoutes from './publicIntegrationRoutes.js';
import agendamentoRoutes from './agendamentoRoutes.js';
import modulosRoutes from './modulosRoutes.js';
import aprenderRoutes from './aprenderRoutes.js';
import revendaRoutes from './revendaRoutes.js';
import minhaRevendaRoutes from './minhaRevendaRoutes.js';
import { exigirModuloNoPlano } from '../services/planoModulosService.js';
import WhazingRoutes from './WhazingRoutes.js';
// 🟢 NOVOS IMPORTS: Comandas e Mesas
import comandaRoutes from './comandaRoutes.js';
import autoatendimentoRoutes from './autoatendimentoRoutes.js';
import mesasRoutes from './mesasRoutes.js';
import whazingConfigRoutes from './whazingConfigRoutes.js';

// 🟢 NOVO IMPORT: Impressoras
import impressoraRoutes from './impressoraRoutes.js';

import fiscalRoutes from './fiscalRoutes.js';
import tabelasFiscaisRoutes from './tabelasFiscaisRoutes.js';
import driverRoutes from './driverRoutes.js';
import clientesRoutes from './clientesRoutes.js';

const router = express.Router();

router.get('/', (req, res) => {
    res.json({ message: "API Gateway Online" });
});

// ============================================================================
// 🧩 MÓDULOS DO PLANO: recusa as rotas que o plano da loja não inclui
// (os módulos com rota própria inteira ficam junto do router.use mais abaixo)
// ============================================================================
router.use(['/admin/payables', '/admin/receivables', '/admin/dre', '/admin/contas', '/admin/categories',
    '/admin/financial/payables', '/admin/financial/receivables', '/admin/financial/dre', '/admin/financial/contas', '/admin/financial/categories'],
    exigirModuloNoPlano('FINANCEIRO'));
router.use(['/admin/crediario', '/admin/financial/crediario', '/pdv/crediario', '/pdv/caixas/crediario'], exigirModuloNoPlano('CREDIARIO'));
router.use(/^\/pdv\/(caixas\/)?clientes\/[^/]+\/crediario/, exigirModuloNoPlano('CREDIARIO'));
router.use('/tenants/dominio', exigirModuloNoPlano('DOMINIO'));
router.use(['/apikeys/public-keys', '/apikeys/webhooks'], exigirModuloNoPlano('API'));

router.use('/produtos', produtoRoutes);
router.use('/usuarios', usuarioRoutes);
router.use('/clientes', clientesRoutes);
router.use('/enderecos', enderecoRoutes);
router.use('/pedidos', pedidoRoutes);
router.use('/meuspedidos', pedidoRoutes);
router.use('/webhooks', webhookRoutes);
router.use('/carrinho', carrinhoRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/categorias', categoriaRoutes);
router.use('/carrossel', carrosselRoutes);
router.use('/destaques', destaquesRoutes);
router.use('/marcas', marcaRoutes);
router.use('/configuracoes', configuracaoRoutes);
router.use('/upload', uploadRoutes);
router.use('/uploadimages', uploadImagesRoutes);
router.use('/banners', bannerRoutes);
router.use('/relatorios', relatorioRoutes);
router.use('/frete', freteRoutes);
router.use('/lojas', lojaRoutes);
router.use('/comunicados', comunicadoRoutes);
router.use('/bot', botRoutes);
router.use('/apikeys', apiKeysRoutes);
router.use('/mercadolivre', exigirModuloNoPlano('MERCADO_LIVRE'), mercadoLivreRoutes);
router.use('/produtos', avaliacaoRoutes);
router.use('/images', exigirModuloNoPlano('IA'), imageGeneratorRoutes);
router.use('/social-media', socialMediaRoutes);
router.use('/wishlist', wishlistRoutes);
router.use('/payment-gateways', paymentGatewayRoutes);
router.use('/hero-banner', heroBannerRoutes);
router.use('/integracao', integrationRoutes);
router.use('/cupons', cupomRoutes);
router.use('/footer', footerRoutes);
router.use('/config', emailSettingsRoutes);
router.use('/marketing', exigirModuloNoPlano('MARKETING'), marketingRoutes);
router.use('/saas-marketing', saasMarketingRoutes); // Gestão SaaS (só loja master)
router.use('/public', publicRoutes);
router.use('/fornecedores', exigirModuloNoPlano('FORNECEDORES'), fornecedorRoutes);
router.use('/automation', automationRoutes);
router.use('/admin', financialRoutes);
router.use('/admin/financial', financialRoutes);
router.use('/admin/modulos', modulosRoutes);
router.use('/minha-revenda', minhaRevendaRoutes); // loja de revenda: autorizar suporte e ver acessos
router.use('/revenda', revendaRoutes); // revendedores e faturas da revenda (Gestão SaaS)
router.use('/aprender', aprenderRoutes); // 🎓 progresso do Aprenda a Azun por pessoa
router.use('/pdv', exigirModuloNoPlano('PDV'), pdvRoutes);

// 🟢 NOVAS ROTAS REGISTRADAS AQUI:
router.use('/comandas', exigirModuloNoPlano('MESAS'), comandaRoutes);
router.use('/mesas', exigirModuloNoPlano('MESAS'), mesasRoutes);
router.use('/autoatendimento', exigirModuloNoPlano('AUTOATENDIMENTO'), autoatendimentoRoutes);
router.use('/impressoras', impressoraRoutes);
router.use('/fiscal/nfse', exigirModuloNoPlano('NFSE'));
router.use('/fiscal', exigirModuloNoPlano('FISCAL'), fiscalRoutes);
router.use('/tabelas-fiscais', exigirModuloNoPlano('FISCAL'), tabelasFiscaisRoutes);

router.get('/public-keys', getPaymentConfig);
router.use('/whatsapp', exigirModuloNoPlano('WHATSAPP'), whatsappRoutes);
router.use('/tenants', tenantRoutes);
router.use('/anuncios', anunciosRoutes);
router.use('/fatura', faturaRoutes);
router.use('/sitemap.xml', sitemapRoutes);
router.use('/cargos', cargoRoutes);
router.use('/ifood', exigirModuloNoPlano('IFOOD'), ifoodRoutes);
router.use('/agendamentos', exigirModuloNoPlano('AGENDA'), agendamentoRoutes);
router.use('/kanban', exigirModuloNoPlano('CRM'), WhazingRoutes);
router.use('/driver', exigirModuloNoPlano('ENTREGADOR'), driverRoutes);

// 🟢 ROTA DA CONFIGURAÇÃO DO WHAZING/KANBAN
router.use('/whazing-config', exigirModuloNoPlano('CRM'), whazingConfigRoutes);

// ============================================================================
// 🚀 ROTA DA API PÚBLICA EXTERNA (Acessada via x-api-key)
// ============================================================================
router.use('/v1', exigirModuloNoPlano('API'), publicApiRoutes);
router.use('/v2', exigirModuloNoPlano('API'), publicIntegrationRoutes);

router.get('/public/render-og', renderOgTags);

router.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    res.send("User-agent: *\nDisallow: /");
});

export default router;