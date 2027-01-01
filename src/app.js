import express from 'express';
import dotenv from 'dotenv';
import { createServer } from 'http'; 
import { Server } from 'socket.io';  
import path from 'path';
import { fileURLToPath } from 'url'; 
import fs from 'fs'; 
import rateLimit from 'express-rate-limit'; 
import helmet from 'helmet';

// --- IMPORTANDO O NOVO MIDDLEWARE SAAS ---
import { tenantResolver } from './middlewares/tenantMiddleware.js';

import apiRoutes from './routes/index.js'; 

// 🚀 IMPORTANDO AS ROTAS DA API PÚBLICA EXTERNA
import publicApiRoutes from './routes/publicApiRoutes.js';

import errorHandler from './middlewares/errorHandler.js';
import corsMiddleware from './middlewares/corsMiddleware.js';
import portalRevendaRoutes from './routes/portalRevendaRoutes.js';
import saasMarketingWebhookRoutes from './routes/saasMarketingWebhookRoutes.js';
import { handleAbacateWebhook } from './controllers/webhookController.js';

// 🟢 IMPORTANDO A FUNÇÃO DE RESTAURAÇÃO DE SESSÃO
import { connectWhatsApp, restoreWhatsAppSessions } from './services/whatsapp/connection.js';

// --- IMPORTANDO O SERVIÇO DE CRON ---
import { initMPRefreshCron, initIfoodPollingCron, initRevendaCron } from './services/cronManager.js';
import { exigirModuloNoPlano } from './services/planoModulosService.js'; // 🧩 módulos do plano (API pública) // 🟢 CRON DO IFOOD ADICIONADO AQUI

import sharedPrisma from './config/prisma.js';
import { obterCargaSyncCaixa, processarEmissaoFiscalVendaPDV, obterIdUsuarioReal } from './controllers/vendaslocais/pdvController.js';
import { verifyPrintAgentToken, pollPendingPrintJobs, ackPrintJob } from './services/printQueueService.js';
import { pdvEdicaoMiddleware } from './middleware/pdvEdicaoMiddleware.js';
import pdvDesktop from './services/pdvDesktopService.js';
import * as notaDaVenda from './modules/fiscal/notas/notaDaVendaService.js';
import { cancelarFinanceiroDoPedido } from './services/financialService.js';
const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

dotenv.config();

const app = express();
app.set('trust proxy', 1);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const imagesPath = path.join(__dirname, '../images'); 
if (!fs.existsSync(imagesPath)){
    fs.mkdirSync(imagesPath, { recursive: true });
}

const server = createServer(app); 
const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] }
});
global.io = io; 
app.set('socketio', io); 
app.set('io', io); 

const driverLocationsMemoria = {}; 

io.on('connection', (socket) => {
    console.log(`🔌 Cliente conectado via Socket: ${socket.id}`);
    
    socket.on('join_order', (id_pedido) => {
        const room = `order_${id_pedido}`;
        socket.join(room);
        if (driverLocationsMemoria[id_pedido]) {
            socket.emit('location_updated', driverLocationsMemoria[id_pedido]);
        }
    });

    socket.on('update_location', (data) => {
        driverLocationsMemoria[data.id_pedido] = {
            lat: data.lat, lng: data.lng, timestamp: new Date()
        };
        io.to(`order_${data.id_pedido}`).emit('location_updated', {
            lat: data.lat, lng: data.lng
        });
    });

    socket.on('delivery_completed', (id_pedido) => {
        delete driverLocationsMemoria[id_pedido];
    });

    socket.on('disconnect', () => console.log(`❌ Desconectado: ${socket.id}`));
});

// Configuração do Helmet atualizada para permitir visualização de mídias em Popups
app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: {
        directives: {
            ...helmet.contentSecurityPolicy.getDefaultDirectives(),
            // Permite que o conteúdo seja incorporado pelo seu frontend
            "frame-ancestors": ["'self'", "*"], 
            "img-src": ["'self'", "data:", "*"],
            "media-src": ["'self'", "data:", "*"],
        },
    },
    // Desativa o bloqueio rígido de frames para navegadores antigos
    xFrameOptions: false, 
}));
app.use(corsMiddleware);
app.use(express.json({
    limit: '50mb',
    // Guarda o corpo cru só do webhook da Meta (assinatura X-Hub-Signature-256)
    verify: (req, res, buf) => { if (req.originalUrl.includes('saas-marketing-webhook')) req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Captura requisições com JSON malformado e evita logar exceções de sintaxe
app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({ success: false, error: "JSON inválido na requisição." });
    }
    next(err);
});

// =========================================================
// 🛡️ REGRAS DE BLOQUEIO (RATE LIMIT)
// =========================================================

const shouldSkipLimit = (req) => {
    // Aceita localhost com IPv4 e IPv6
    if (req.ip === '127.0.0.1' || req.ip === '::1' || req.ip.includes('127.0.0.1')) return true;
    if (process.env.NODE_ENV === 'development') return true;

    // 🔒 SEGURANÇA: as rotas de sincronização e de caixa do PDV já exigem token
    // válido; são isentas do limite por IP só para não travar um caixa movimentado.
    // (Antes, QUALQUER header "Authorization: Bearer" — mesmo inválido — ou a
    // string "/webhooks" na URL pulava o limite, abrindo força bruta de login.)
    if (req.path.startsWith('/api/sync') || req.path.startsWith('/sync') ||
        req.path.startsWith('/api/pdv') || req.path.startsWith('/pdv') ||
        req.path.startsWith('/api/impressoras/fila') || req.path.startsWith('/impressoras/fila')) return true;

    return false;
};

const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutos
    max: 2000, // Generoso para loja/admin no mesmo IP; apenas barra flood/abuso.
    message: { message: "Muitas requisições, tente mais tarde." },
    standardHeaders: true,
    legacyHeaders: false,
    skip: shouldSkipLimit
});

// 🔒 SEGURANÇA: limite estrito nas rotas de login/senha (anti força bruta).
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: { message: "Muitas tentativas de login. Tente novamente em alguns minutos." },
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => (req.ip === '127.0.0.1' || req.ip === '::1' || (req.ip && req.ip.includes('127.0.0.1')))
});
const CAMINHOS_LOGIN = [
    ...['store-login', 'staff-login', 'admin-login', 'google-login', 'forgot-password', 'reset-password']
        .flatMap(r => [`/api/usuarios/${r}`, `/usuarios/${r}`]),
    '/api/driver/login',
    '/driver/login'
];

// 🔒 SEGURANÇA: limite estrito para cadastro público de novos tenants (evita spam/flood de lojas falsas)
const registerTenantLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hora
    max: 5,
    message: { message: "Muitas tentativas de cadastro. Tente novamente mais tarde." },
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => (req.ip === '127.0.0.1' || req.ip === '::1' || (req.ip && req.ip.includes('127.0.0.1')))
});

// =========================================================
// 🌐 ROTAS PÚBLICAS GERAIS (Fora do controle de Tenant)
// =========================================================

app.get('/', (req, res) => {
    res.send(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>Ararinha Backend</title>
            <style>
                body{
                    margin:0;
                    height:100vh;
                    display:flex;
                    align-items:center;
                    justify-content:center;
                    font-family:Arial, sans-serif;
                    color:white;
                    flex-direction:column;
                }
                img{
                    max-width:400px;
                    height:auto;
                }
                h1{
                    margin-top:20px;
                    font-size:20px;
                    opacity:0.8;
                    color:black;
                }
            </style>
        </head>
        <body>
            <img src="/images/ararinha.png" alt="Ararinha Backend"/>
        </body>
        </html>
    `);
});

app.get('/api', (req, res) => {
    res.status(200).json({ status: 'API Online', version: 'SaaS 1.0' });
});

// --- ROTA DE SITEMAP DINÂMICO PARA SEO ---
app.get(['/api/sitemap.xml', '/sitemap.xml'], async (req, res) => {
    try {
        const tenants = await prisma.tenants.findMany({
            where: { ativo: true }, 
            select: { slug: true, dominio_customizado: true }
        });

        let xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://ararinhacloud.shop</loc>
    <priority>1.0</priority>
  </url>`;

        tenants.forEach(t => {
            const urlLoja = t.dominio_customizado 
                ? `https://${t.dominio_customizado}` 
                : `https://${t.slug}.ararinhacloud.shop`;
            xml += `
  <url>
    <loc>${urlLoja}</loc>
    <priority>0.8</priority>
  </url>`;
        });

        xml += '\n</urlset>';
        res.header('Content-Type', 'application/xml');
        return res.status(200).send(xml);
    } catch (error) {
        console.error('Erro ao gerar sitemap:', error);
        return res.status(500).send('Erro ao gerar sitemap');
    }
});

// Arquivos Estáticos (Imagens)
app.use('/images', (req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*"); 
    next();
}, express.static(imagesPath));

// BLOCO DOS UPLOADS:
const uploadsPath = path.join(__dirname, '../uploads'); 
if (!fs.existsSync(uploadsPath)){
    fs.mkdirSync(uploadsPath, { recursive: true });
}

// Suporte direto para downloads de executáveis e APKs
const downloadsStaticPath = path.join(uploadsPath, 'downloads');
if (!fs.existsSync(downloadsStaticPath)) {
    fs.mkdirSync(downloadsStaticPath, { recursive: true });
}
app.use(['/downloads', '/uploads/downloads'], (req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Expose-Headers", "Content-Disposition, Content-Length");
    next();
}, express.static(downloadsStaticPath));

app.use('/uploads', (req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*"); 
    res.header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges");
    
    // 🛡️ Permissões específicas para o Firefox carregar PDF/Vídeo no Modal
    res.header("Content-Security-Policy", "frame-ancestors *");
    res.header("X-Frame-Options", "ALLOWALL");
    
    next();
}, express.static(uploadsPath));

app.get('/favicon.ico', (req, res) => res.status(204).end());

// Webhooks de Pagamento
app.post(['/api/webhooks/abacatepay', '/webhooks/abacatepay'], handleAbacateWebhook);

app.get(['/api/tenants/verify/:domain', '/tenants/verify/:domain'], async (req, res) => {
    try {
        const domain = req.params.domain;

        let slug = domain.split('.')[0];
        if (slug === 'www') slug = domain.split('.')[1];

        const tenant = await prisma.tenants.findUnique({ where: { slug: slug } });

        if (tenant && tenant.ativo) {
            return res.json({ tenantId: tenant.id, slug: tenant.slug });
        } else {
            return res.status(404).json({ error: 'Loja não encontrada ou inativa' });
        }
    } catch (error) {
        console.error("Erro ao verificar loja no verify:", error);
        return res.status(500).json({ error: 'Erro interno no servidor' });
    }
});

// =========================================================
// 🚀 ROTA DA API PÚBLICA (Para integrações externas)
// Bypassa o tenantResolver, usa o apiKeyAuth interno para achar a loja
// =========================================================
app.use('/api/v1', globalLimiter, exigirModuloNoPlano('API'), publicApiRoutes);
app.use('/v1', globalLimiter, exigirModuloNoPlano('API'), publicApiRoutes);

// =========================================================
// 🛠️ CORREÇÃO DE URL PARA DOMÍNIOS CUSTOMIZADOS
// =========================================================
app.use((req, res, next) => {
    // Se a requisição for para as configurações públicas, removemos o domínio para deixar só o slug
    if (req.url.includes('/configuracoes/public/')) {
        req.url = req.url.replace(/\.azun\.com\.br/g, '')
                         .replace(/\.ararinhacloud\.shop/g, '');
    }
    next();
});

// 🩺 Health Check direto do PDV Desktop
app.all(['/api/pdv/health', '/pdv/health'], (req, res) => res.json({ status: 'OK', online: true, timestamp: new Date().toISOString() }));

// 🔒 PDV fiscal só aceita token de caixa fiscal; PDV não fiscal só de caixa não fiscal.
app.use(['/api/pdv', '/pdv', '/api/sync', '/sync'], pdvEdicaoMiddleware);

// 📦 Recebimento de Vendas e Movimentações Offline do PDV Desktop
// Consulta da NFC-e de uma venda do PDV de computador (pelo id local da venda). O PDV só imprime
// a chave e o QR Code que o servidor devolve aqui, depois que a SEFAZ autorizou.
app.get(['/api/sync/nfce/:vendaId', '/sync/nfce/:vendaId'], async (req, res) => {
    try {
        const token = req.query.token || req.headers['x-token-caixa'] || req.headers['x-token-dispositivo'] || req.headers['authorization']?.replace('Bearer ', '');
        const caixa = token ? await prisma.pdv_caixas.findFirst({ where: { token_conexao: String(token) } }) : null;
        if (!caixa) return res.status(401).json({ error: 'Token de caixa inválido ou ausente.' });
        const id_tenant = Number(caixa.tenant_id);
        const pedido = await prisma.pedidos.findFirst({ where: { sync_id: String(req.params.vendaId), id_tenant }, select: { id_pedido: true } });
        if (!pedido) return res.json({ status: 'AGUARDANDO_SINCRONISMO' });
        const nota = await prisma.fiscal_notas.findFirst({
            where: { id_pedido: pedido.id_pedido, tenant_id: String(id_tenant), modelo: '65' },
            orderBy: { created_at: 'desc' },
            include: { serie: { select: { serie: true } } }
        });
        if (!nota) return res.json({ status: 'SEM_NOTA', id_pedido: pedido.id_pedido });
        const xml = nota.xml_autorizado || '';
        const tirar = (tag) => (xml.match(new RegExp('<' + tag + '>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</' + tag + '>')) || [])[1] || '';
        return res.json({
            status: nota.status,
            id_pedido: pedido.id_pedido,
            chave_acesso: nota.status === 'AUTORIZADA' ? nota.chave_acesso : null,
            numero: nota.numero,
            serie: nota.serie?.serie ?? null,
            protocolo: nota.protocolo_autorizacao,
            data_autorizacao: nota.data_autorizacao,
            ambiente: nota.ambiente,
            qrcode: nota.status === 'AUTORIZADA' ? tirar('qrCode').trim() : '',
            url_consulta: nota.status === 'AUTORIZADA' ? tirar('urlChave').trim() : '',
            motivo: nota.motivo_status_sefaz || ''
        });
    } catch (e) {
        return res.status(500).json({ error: e.message });
    }
});

// Nota da venda pelo PDV de computador (token do caixa): NFC-e, NF-e ou NFS-e de uma venda já sincronizada.
// O PDV pede ao servidor; quem emite e transmite é o servidor (com o certificado da loja).
const caixaDoToken = async (req) => {
    const token = req.query.token || req.headers['x-token-caixa'] || req.headers['x-token-dispositivo'] || req.headers['authorization']?.replace('Bearer ', '');
    return token ? prisma.pdv_caixas.findFirst({ where: { token_conexao: String(token) } }) : null;
};
const pedidoDaVendaCaixa = async (caixa, vendaId) => prisma.pedidos.findFirst({
    where: { sync_id: String(vendaId), id_tenant: Number(caixa.tenant_id) }, select: { id_pedido: true }
});
app.get(['/api/sync/venda/:vendaId/notas', '/sync/venda/:vendaId/notas'], async (req, res) => {
    try {
        const caixa = await caixaDoToken(req);
        if (!caixa) return res.status(401).json({ message: 'Token de caixa inválido ou ausente.' });
        const pedido = await pedidoDaVendaCaixa(caixa, req.params.vendaId);
        if (!pedido) return res.json({ status: 'AGUARDANDO_SINCRONISMO', message: 'A venda ainda não chegou ao servidor. Aguarde alguns segundos.' });
        const r = await notaDaVenda.opcoesNotaDaVenda(Number(caixa.tenant_id), pedido.id_pedido);
        return res.json({ status: 'OK', ...r, consulta_nfse: { producao: notaDaVenda.urlConsultaNfse(1), teste: notaDaVenda.urlConsultaNfse(2) } });
    } catch (e) { return notaDaVenda.responderErroNotaVenda(res, e); }
});
app.post(['/api/sync/venda/:vendaId/nota', '/sync/venda/:vendaId/nota'], async (req, res) => {
    try {
        const caixa = await caixaDoToken(req);
        if (!caixa) return res.status(401).json({ message: 'Token de caixa inválido ou ausente.' });
        if (caixa.fiscal === false) return res.status(403).json({ message: 'Este caixa é NÃO FISCAL: não emite nota.' });
        const pedido = await pedidoDaVendaCaixa(caixa, req.params.vendaId);
        if (!pedido) return res.status(409).json({ message: 'A venda ainda não chegou ao servidor. Aguarde alguns segundos e tente de novo.' });
        const r = await notaDaVenda.emitirNotaDaVenda(Number(caixa.tenant_id), pedido.id_pedido, req.body?.tipo, {
            destinatario_id: req.body?.destinatario_id || null, caixa_id: caixa.id, origem: 'BALCAO', ambiente: 'EXE',
        });
        return res.json(r);
    } catch (e) { return notaDaVenda.responderErroNotaVenda(res, e); }
});
app.get(['/api/sync/notas/clientes', '/sync/notas/clientes'], async (req, res) => {
    try {
        const caixa = await caixaDoToken(req);
        if (!caixa) return res.status(401).json({ message: 'Token de caixa inválido ou ausente.' });
        return res.json(await notaDaVenda.buscarClientesDaNota(Number(caixa.tenant_id), req.query.busca));
    } catch (e) { return notaDaVenda.responderErroNotaVenda(res, e); }
});
app.get(['/api/sync/notas/:id/pdf', '/sync/notas/:id/pdf'], async (req, res) => {
    try {
        const caixa = await caixaDoToken(req);
        if (!caixa) return res.status(401).json({ message: 'Token de caixa inválido ou ausente.' });
        const { pdf, nome } = await notaDaVenda.pdfDaNota(Number(caixa.tenant_id), req.params.id);
        res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${nome}"` });
        return res.send(pdf);
    } catch (e) { return notaDaVenda.responderErroNotaVenda(res, e); }
});

app.post(['/api/sync/movimento', '/sync/movimento'], async (req, res) => {
    try {
        const token = req.query.token || req.headers['x-token-caixa'] || req.headers['x-token-dispositivo'] || req.headers['authorization']?.replace('Bearer ', '');
        const lote = Array.isArray(req.body) ? req.body : (req.body?.lote || []);
        console.log(`[SYNC DESKTOP] Recebidas ${lote.length} movimentações offline do PDV.`);

        let caixa = null;
        if (token) {
            caixa = await prisma.pdv_caixas.findFirst({
                where: { token_conexao: String(token) }
            });
            if (caixa && !caixa.hardware_id) {
                const hwid = req.headers['x-hwid'] || req.query.hwid || 'PAREADO';
                const comp = req.headers['x-computador'] || req.query.computador;
                const hwidStr = comp ? `${hwid} (${comp})` : String(hwid);
                await prisma.pdv_caixas.update({
                    where: { id: caixa.id },
                    data: { hardware_id: hwidStr, updated_at: new Date() }
                });
            }
        }

        // 🔒 SEGURANÇA: só aceita movimentações (vendas, caixa, NFC-e) de um
        // caixa com token válido. Antes, sem token caía no tenant 1 e qualquer
        // um conseguia gravar vendas/estoque/fiscal sem autenticação.
        if (!caixa) {
            return res.status(401).json({ success: false, error: "Token de caixa inválido ou ausente." });
        }

        const id_tenant = req.tenantId || Number(caixa.tenant_id);

        // Busca ou cria o consumidor padrão para o tenant
        const emailPadrao = `consumidor_${id_tenant}@pdv.padrao`;
        let consumidorPadrao = await prisma.usuarios.findFirst({
            where: { email: emailPadrao, id_tenant }
        });
        if (!consumidorPadrao) {
            consumidorPadrao = await prisma.usuarios.create({
                data: {
                    nome_completo: 'Consumidor Final',
                    email: emailPadrao,
                    hash_senha: 'pdv_password_safe',
                    id_tenant
                }
            });
        }

        // Sessão de caixa aberta DESTE terminal (sessões antigas sem marca continuam valendo)
        let caixaAberto = await pdvDesktop.acharSessaoTerminal(id_tenant, caixa);

        const processados = [];
        const erros = [];

        for (const item of lote) {
            try {
                if (item.entidade === 'VENDA') {
                    let venda = item.payload;
                    if (typeof venda === 'string') {
                        try {
                            venda = JSON.parse(venda);
                        } catch (e) {
                            venda = JSON.parse(venda.replace(/\\"/g, '"'));
                        }
                    }

                    if (!venda || !venda.itens) {
                        processados.push(item.id);
                        continue;
                    }

                    const totalLiquido = Number(venda.valor_total || 0);
                    const descPag = venda.descricao_pagamento || (Array.isArray(venda.pagamentos) && venda.pagamentos.length > 0 ? venda.pagamentos.map(p => p.descricao || 'DINHEIRO').join(' + ') : 'DINHEIRO');

                    // Idempotência: verifica se esta venda já foi gravada no MySQL anteriormente
                    if (item.registro_id) {
                        const pedidoExistente = await prisma.pedidos.findFirst({
                            where: { sync_id: String(item.registro_id) }
                        });
                        if (pedidoExistente) {
                            console.log(`[SYNC DESKTOP] ℹ️ Venda ${item.registro_id} já cadastrada no MySQL (Pedido ID: ${pedidoExistente.id_pedido}). Confirmando sincronização.`);
                            processados.push(item.id);
                            continue;
                        }
                    }

                    // Cliente da venda: escolhido no caixa, ou achado pelo CPF da nota
                    const idClienteVenda = await pdvDesktop.resolverClienteVenda(id_tenant, venda, consumidorPadrao);

                    // Cria o pedido no MySQL
                    const novoPedido = await prisma.pedidos.create({
                        data: {
                            id_tenant: id_tenant,
                            id_usuario: idClienteVenda,
                            id_caixa_pdv: caixaAberto ? caixaAberto.id_caixa : null,
                            sync_id: item.registro_id || undefined,
                            preco_itens: totalLiquido,
                            preco_frete: 0,
                            preco_total: totalLiquido,
                            metodo_pagamento: descPag,
                            status_pagamento: 'PAGO',
                            status_entrega: 'Entregue',
                            canal_venda: 'PDV',
                            origem_criacao: 'DESKTOP',
                            sincronizado_cloud: true,
                            data_pedido: new Date(venda.data_hora || Date.now()),
                            pedido_items: {
                                create: (venda.itens || []).map(it => {
                                    const rawId = it.id || it.produto_id;
                                    const prodId = rawId && !isNaN(Number(rawId)) ? Number(rawId) : null;
                                    return {
                                        id_produto: prodId,
                                        nome: it.nome || it.descricao || 'Produto',
                                        quantidade: Number(it.quantidade || 1),
                                        preco: Number(it.preco ?? it.preco_unitario ?? 0),
                                        id_tenant: id_tenant,
                                        observacao: it.observacao || null,
                                        complementos: it.complementos && it.complementos.length > 0 ? it.complementos : undefined
                                    };
                                })
                            }
                        }
                    });

                    // Dá baixa no estoque de cada produto vendido e seus complementos/opções
                    for (const it of (venda.itens || [])) {
                        const rawId = it.id || it.produto_id;
                        const qtdPrincipal = Number(it.quantidade || 1);
                        if (rawId && !isNaN(Number(rawId))) {
                            await prisma.produtos.updateMany({
                                where: { id_produto: Number(rawId), id_tenant },
                                data: { estoque: { decrement: qtdPrincipal } }
                            }).catch(() => {});
                        }
                        if (it.complementos && Array.isArray(it.complementos)) {
                            for (const comp of it.complementos) {
                                const compId = Number(comp.id_produto_add);
                                const compQtd = (Number(comp.quantidade) || 1) * qtdPrincipal;
                                if (compId && !isNaN(compId)) {
                                    await prisma.produtos.updateMany({
                                        where: { id_produto: compId, id_tenant },
                                        data: { estoque: { decrement: compQtd } }
                                    }).catch(() => {});
                                }
                            }
                        }
                    }

                    // Saldo do caixa: total da venda (todas as formas), igual ao cálculo do próprio PDV no fechamento
                    if (caixaAberto) {
                        await prisma.caixa_pdv.update({
                            where: { id_caixa: caixaAberto.id_caixa },
                            data: { saldo_sistema: { increment: totalLiquido } }
                        }).catch(() => {});
                    }

                    // Contas a receber na hora, pela regra de cada finalizadora (taxa, prazo, crediário)
                    try {
                        await pdvDesktop.lancarFinanceiroVenda(novoPedido, id_tenant, venda);
                    } catch (finErr) {
                        console.warn(`[SYNC DESKTOP] ⚠️ Venda ${novoPedido.id_pedido} salva, mas o financeiro não foi lançado: ${finErr.message}`);
                    }

                    // 🪑 Libera a Mesa e finaliza comanda associada caso a venda tenha vindo de uma mesa
                    const origemMesa = venda.origem_mesa || ((venda.origem_mesa_id || venda.origem_mesa_nome) ? { id_mesa: venda.origem_mesa_id, nome: venda.origem_mesa_nome } : null);
                    if (origemMesa) {
                        try {
                            const om = origemMesa;
                            if (om.id_pedido && Number(om.id_pedido) > 0) {
                                await prisma.pedidos.updateMany({
                                    where: { id_pedido: Number(om.id_pedido), id_tenant },
                                    data: { status_comanda: 'FINALIZADO', status_pagamento: 'PAGO', status_entrega: 'Entregue' }
                                }).catch(() => {});
                            }
                            const condicoesMesa = [];
                            if (om.id_mesa && Number(om.id_mesa) > 0) condicoesMesa.push({ id_mesa: Number(om.id_mesa) });
                            if (om.nome) {
                                condicoesMesa.push({ nome: String(om.nome) });
                                condicoesMesa.push({ mesa_agrupada: String(om.nome) });
                            }
                            if (condicoesMesa.length > 0) {
                                await prisma.mesas.updateMany({
                                    where: { id_tenant, OR: condicoesMesa },
                                    data: { status: 'LIVRE', mesa_agrupada: null }
                                }).catch(() => {});
                            }
                            if (global.io) {
                                global.io.emit('ATUALIZAR_MESAS', { id_tenant });
                                global.io.emit('ATUALIZAR_COMANDAS', { id_tenant });
                            }
                        } catch (errMesa) {
                            console.error('[SYNC MESA ERROR]:', errMesa.message);
                        }
                    }

                    // 🧾 Emissão Fiscal Automática (NFC-e) para SEFAZ e registro na tabela fiscal_notas (Notas de Saída)
                    if (venda.modo_fiscal !== 'NAO_FISCAL') {
                        try {
                            const itensParaFiscal = (venda.itens || []).map(it => {
                                const rawId = it.id || it.produto_id;
                                return {
                                    id_produto: rawId && !isNaN(Number(rawId)) ? Number(rawId) : null,
                                    nome: it.nome || it.descricao || 'Produto',
                                    quantidade: Number(it.quantidade || 1),
                                    preco: Number(it.preco ?? it.preco_unitario ?? 0)
                                };
                            });

                            await processarEmissaoFiscalVendaPDV({
                                id_tenant,
                                pedido: novoPedido,
                                itensParaSalvar: itensParaFiscal,
                                metodo_pagamento: descPag,
                                pagamentos_multiplos: Array.isArray(venda.pagamentos) && venda.pagamentos.length > 1 ? venda.pagamentos : null,
                                caixa_id: caixa ? caixa.id : null,
                                serie_numero: venda.serie_nfce || (caixa ? caixa.numero_caixa : 1),
                                cpf_cnpj_nota: venda.cpf_nota || null,
                                tipo_documento_fiscal: 'NFCE',
                                descontoVenda: Number(venda.valor_desconto || 0),
                                origem: 'DESKTOP',
                                ambiente: 'EXE'
                            });
                            console.log(`[SYNC DESKTOP] 📜 NFC-e gerada e vinculada com sucesso ao Pedido ID: ${novoPedido.id_pedido} na tabela fiscal_notas.`);
                        } catch (fiscErr) {
                            console.warn(`[SYNC DESKTOP] ⚠️ Venda ${novoPedido.id_pedido} salva no banco, mas aviso fiscal:`, fiscErr.message);
                        }
                    }

                    if (global.io) {
                        global.io.emit('novo_pedido', {
                            id: novoPedido.id_pedido,
                            id_tenant,
                            total: totalLiquido,
                            canal_venda: 'PDV',
                            origem_criacao: 'DESKTOP'
                        });
                    }

                    console.log(`[SYNC DESKTOP] ✅ Venda ${item.registro_id} inserida no MySQL com sucesso! Pedido ID: ${novoPedido.id_pedido}, Total: R$ ${totalLiquido}`);
                    processados.push(item.id);
                } else if (item.entidade === 'TURNO_ABERTURA') {
                    let turnoData = item.payload;
                    if (typeof turnoData === 'string') {
                        try { turnoData = JSON.parse(turnoData); } catch (e) { turnoData = JSON.parse(turnoData.replace(/\\"/g, '"')); }
                    }
                    const saldoIni = Number(turnoData?.saldo_inicial || 0);
                    // Operador de verdade: quem entrou no caixa. Procura pelo id, depois pelo código e pelo nome;
                    // se não achar, fica no dono da loja (nunca num colaborador qualquer).
                    const opNomeInformado = String(turnoData?.operador_nome || '').replace(/\|/g, '/').trim().slice(0, 80);
                    let opId = null;
                    const opIdNum = Number(turnoData?.operador_id);
                    if (opIdNum > 0) {
                        const f = await prisma.funcionarios.findFirst({ where: { id_funcionario: opIdNum, id_tenant } });
                        if (f) opId = f.id_funcionario;
                    }
                    const opCod = String(turnoData?.operador_codigo || '').trim();
                    if (!opId && opCod) {
                        const f = await prisma.funcionarios.findFirst({ where: { id_tenant, codigo_acesso: opCod } });
                        if (f) opId = f.id_funcionario;
                    }
                    if (!opId && opNomeInformado && !['operador', 'operador web'].includes(opNomeInformado.toLowerCase())) {
                        const f = await prisma.funcionarios.findFirst({ where: { id_tenant, nome_completo: opNomeInformado } });
                        if (f) opId = f.id_funcionario;
                    }
                    if (!opId) opId = await obterIdUsuarioReal({ id: 'DONO' }, id_tenant);
                    const tagOperador = opNomeInformado && opNomeInformado.toLowerCase() !== 'operador' ? `|OPERADOR:${opNomeInformado}` : '';

                    // Verifica se este terminal já tem uma sessão aberta
                    let caixaJaAberto = caixa?.id
                        ? await prisma.caixa_pdv.findFirst({ where: { id_tenant, status: 'ABERTO', observacoes: { contains: `|CAIXA_ID:${caixa.id}` } }, orderBy: { data_abertura: 'desc' } })
                        : await prisma.caixa_pdv.findFirst({ where: { id_tenant, status: 'ABERTO' }, orderBy: { data_abertura: 'desc' } });

                    if (!caixaJaAberto) {
                        const numCx = caixa ? caixa.numero_caixa : (Number(turnoData?.numero_caixa) || 1);
                        const nomeCx = caixa ? (caixa.nome || `Caixa ${numCx}`) : `Caixa ${numCx}`;
                        caixaJaAberto = await prisma.caixa_pdv.create({
                            data: {
                                id_tenant,
                                id_usuario: opId,
                                saldo_inicial: saldoIni,
                                saldo_sistema: saldoIni,
                                status: 'ABERTO',
                                data_abertura: new Date(turnoData?.data_abertura || Date.now()),
                                observacoes: `CAIXA_NUMERO:${numCx}|CAIXA_NOME:${nomeCx}${caixa?.id ? `|CAIXA_ID:${caixa.id}` : ''}${tagOperador}`
                            }
                        });
                        console.log(`[SYNC DESKTOP] 🔓 Turno aberto registrado no MySQL! Caixa #${numCx} (Sessão ID: ${caixaJaAberto.id_caixa}), Saldo: R$ ${saldoIni}`);
                    } else {
                        console.log(`[SYNC DESKTOP] ℹ️ Caixa já se encontra ABERTO no MySQL (ID: ${caixaJaAberto.id_caixa}). Mantendo turno ativo.`);
                    }
                    processados.push(item.id);
                } else if (item.entidade === 'TURNO_FECHAMENTO') {
                    let fechData = item.payload;
                    if (typeof fechData === 'string') {
                        try { fechData = JSON.parse(fechData); } catch (e) { fechData = JSON.parse(fechData.replace(/\\"/g, '"')); }
                    }
                    const saldoFim = Number(fechData?.saldo_final || 0);
                    
                    // Fecha a sessão deste terminal (ou, se não houver marca, as abertas sem marca, como antes)
                    const sessaoFechar = await pdvDesktop.acharSessaoTerminal(id_tenant, caixa);
                    const fechados = await prisma.caixa_pdv.updateMany({
                        where: sessaoFechar ? { id_caixa: sessaoFechar.id_caixa } : { id_tenant, status: 'ABERTO', NOT: { observacoes: { contains: '|CAIXA_ID:' } } },
                        data: {
                            status: 'FECHADO',
                            saldo_final: saldoFim,
                            data_fechamento: new Date()
                        }
                    });
                    console.log(`[SYNC DESKTOP] 🔒 Turno(s) fechado(s) no MySQL! (${fechados.count} caixas atualizados com status FECHADO, Saldo Final: R$ ${saldoFim})`);
                    processados.push(item.id);
                } else if (item.entidade === 'SANGRIA' || item.entidade === 'SUPRIMENTO') {
                    let movData = item.payload;
                    if (typeof movData === 'string') {
                        try { movData = JSON.parse(movData); } catch (e) { movData = JSON.parse(movData.replace(/\\"/g, '"')); }
                    }
                    const val = Number(movData?.valor || 0);
                    const delta = item.entidade === 'SUPRIMENTO' ? val : -val;
                    if (caixaAberto) {
                        await prisma.caixa_pdv.update({
                            where: { id_caixa: caixaAberto.id_caixa },
                            data: { saldo_sistema: { increment: delta } }
                        }).catch(() => {});
                    }
                    console.log(`[SYNC DESKTOP] 💵 ${item.entidade} de R$ ${val} registrada no caixa aberto.`);
                    processados.push(item.id);
                } else if (item.entidade === 'CANCELAMENTO_NFC_E' || item.entidade === 'CANCELAMENTO') {
                    let cancelData = item.payload;
                    if (typeof cancelData === 'string') {
                        try { cancelData = JSON.parse(cancelData); } catch (e) { cancelData = JSON.parse(cancelData.replace(/\\"/g, '"')); }
                    }
                    const vendaId = cancelData?.venda_id || cancelData?.registro_id || cancelData?.id;
                    const motivo = cancelData?.motivo || cancelData?.justificativa || 'Cancelamento solicitado pelo PDV Desktop';
                    console.log(`[SYNC DESKTOP] 🚫 Processando cancelamento de venda/nota: ${vendaId}`);

                    let pedido = null;
                    if (vendaId) {
                        const idPedNum = Number(vendaId);
                        if (!isNaN(idPedNum) && idPedNum > 0) {
                            pedido = await prisma.pedidos.findFirst({
                                where: { id_pedido: idPedNum, id_tenant }
                            });
                        }
                        if (!pedido) {
                            pedido = await prisma.pedidos.findFirst({
                                where: { sync_id: String(vendaId), id_tenant }
                            });
                        }
                    }

                    if (pedido) {
                        await prisma.pedidos.update({
                            where: { id_pedido: pedido.id_pedido },
                            data: {
                                status_pagamento: 'CANCELADO',
                                status_entrega: 'Cancelado'
                            }
                        });

                        // Estorna estoque
                        const itens = await prisma.pedido_items.findMany({ where: { id_pedido: pedido.id_pedido } });
                        for (const it of itens) {
                            if (it.id_produto) {
                                await prisma.produtos.updateMany({
                                    where: { id_produto: it.id_produto, id_tenant },
                                    data: { estoque: { increment: Number(it.quantidade || 1) } }
                                }).catch(() => {});
                            }
                        }

                        // Estorna o saldo do caixa (total da venda, como foi somado)
                        if (caixaAberto && Number(pedido.preco_total) > 0) {
                            await prisma.caixa_pdv.update({
                                where: { id_caixa: caixaAberto.id_caixa },
                                data: { saldo_sistema: { decrement: Number(pedido.preco_total) } }
                            }).catch(() => {});
                        }
                        // Cancela as contas a receber da venda (e a taxa do cartão), com estorno no histórico
                        await cancelarFinanceiroDoPedido(id_tenant, pedido.id_pedido, `Venda ${pedido.id_pedido} cancelada no PDV`).catch(e => console.warn('[SYNC DESKTOP] cancelamento financeiro:', e.message));

                        // Atualiza tabela notas_fiscais
                        await prisma.notas_fiscais.updateMany({
                            where: { id_pedido: pedido.id_pedido },
                            data: { status: 'CANCELADA', motivo_status: String(motivo).substring(0, 250) }
                        }).catch(() => {});
                    }

                    // Localiza e cancela nota na SEFAZ e em fiscal_notas
                    let fiscalNota = null;
                    if (pedido) {
                        fiscalNota = await prisma.fiscal_notas.findFirst({
                            where: { id_pedido: pedido.id_pedido, tenant_id: String(id_tenant) }
                        });
                    }
                    if (!fiscalNota && vendaId) {
                        fiscalNota = await prisma.fiscal_notas.findFirst({
                            where: {
                                tenant_id: String(id_tenant),
                                OR: [
                                    { chave_acesso: String(vendaId) },
                                    { id: String(vendaId) }
                                ]
                            }
                        });
                    }

                    if (fiscalNota) {
                        if (fiscalNota.status === 'AUTORIZADA' && fiscalNota.chave_acesso && fiscalNota.protocolo_autorizacao) {
                            try {
                                const { NFeEventosService } = await import('./modules/fiscal/services/NFeEventosService.js');
                                const retCanc = await NFeEventosService.processarEvento(
                                    String(id_tenant),
                                    fiscalNota.id,
                                    'CANCELAMENTO',
                                    {
                                        chave_acesso: fiscalNota.chave_acesso,
                                        protocolo_autorizacao: fiscalNota.protocolo_autorizacao,
                                        justificativa: motivo.length >= 15 ? motivo : (motivo + ' - Cancelamento pelo PDV')
                                    }
                                );
                                // Só o evento homologado pela SEFAZ (135/155) cancela; o serviço já grava CANCELADA nesse caso
                                if (!retCanc?.success) {
                                    await prisma.fiscal_notas.update({
                                        where: { id: fiscalNota.id },
                                        data: { motivo_status_sefaz: `Cancelamento pendente: a SEFAZ recusou (${retCanc?.cStat || '?'} ${retCanc?.xMotivo || ''}). Venda cancelada no PDV: ${motivo}`.slice(0, 1000) }
                                    }).catch(() => {});
                                    console.warn(`[SYNC DESKTOP] Cancelamento da nota ${fiscalNota.numero} recusado pela SEFAZ: ${retCanc?.cStat} ${retCanc?.xMotivo}`);
                                } else {
                                    console.log(`[SYNC DESKTOP] Nota fiscal ${fiscalNota.numero} cancelada na SEFAZ via sync.`);
                                }
                            } catch (e) {
                                // Falhou o envio: a nota continua AUTORIZADA na SEFAZ. Não marca CANCELADA sem protocolo.
                                console.warn('[SYNC DESKTOP] Falha ao cancelar nota na SEFAZ via sync:', e.message);
                                await prisma.fiscal_notas.update({
                                    where: { id: fiscalNota.id },
                                    data: { motivo_status_sefaz: `Cancelamento pendente: falha ao enviar à SEFAZ (${e.message}). Venda cancelada no PDV: ${motivo}`.slice(0, 1000) }
                                }).catch(() => {});
                            }
                        } else if (['PROCESSANDO', 'CONTINGENCIA'].includes(fiscalNota.status)) {
                            // Pode já estar autorizada na SEFAZ: não marcar como cancelada sem o evento
                            await prisma.fiscal_notas.update({
                                where: { id: fiscalNota.id },
                                data: { motivo_status_sefaz: `Cancelamento pendente: venda cancelada no PDV antes da autorização. Cancele na SEFAZ quando a nota for autorizada. Motivo: ${motivo}`.slice(0, 1000) }
                            }).catch(() => {});
                        } else if (['RASCUNHO', 'REJEITADA'].includes(fiscalNota.status)) {
                            // Nunca foi autorizada: não há o que cancelar na SEFAZ (a numeração pode precisar de inutilização)
                            await prisma.fiscal_notas.update({
                                where: { id: fiscalNota.id },
                                data: { motivo_status_sefaz: `Venda cancelada no PDV (nota não autorizada; avalie inutilizar o número). Motivo: ${motivo}`.slice(0, 1000) }
                            }).catch(() => {});
                        }
                    }

                    processados.push(item.id);
                } else {
                    processados.push(item.id);
                }
            } catch (itemErr) {
                if (itemErr.code === 'P2002' && (itemErr.meta?.target?.includes('sync_id') || String(itemErr.message).includes('pedidos_sync_id_key'))) {
                    console.log(`[SYNC DESKTOP] ℹ️ Venda ${item.registro_id} já gravada no MySQL (conflito P2002 tratado com sucesso). Confirmando.`);
                    processados.push(item.id);
                } else {
                    console.error(`[SYNC ITEM ERROR] Falha no item ${item.id}:`, itemErr);
                    erros.push({ id: item.id, erro: itemErr.message });
                }
            }
        }

        return res.json({
            success: erros.length === 0 || processados.length > 0,
            message: `Lote de ${processados.length} movimentações sincronizado com sucesso no MySQL!`,
            total_processados: processados.length,
            ids_confirmados: processados,
            erros
        });
    } catch (err) {
        console.error("[SYNC DESKTOP ERROR]:", err);
        return res.status(500).json({ success: false, error: err.message });
    }
});

// 📦 Carga de Catálogo para o PDV Desktop
app.all(['/api/sync/catalogo', '/sync/catalogo'], obterCargaSyncCaixa);

// 🖨️ FILA EM NUVEM DO SERVIÇO WINDOWS AzunImpressora (funciona com o navegador FECHADO!)
app.get(['/api/impressoras/fila/pendentes', '/impressoras/fila/pendentes'], (req, res) => {
    const token = req.headers['x-azun-print-token'] || req.query.token;
    const tenantId = verifyPrintAgentToken(token);
    if (!tenantId) {
        return res.status(401).json({ ok: false, error: 'Token AzunImpressora inválido ou ausente.' });
    }
    const items = pollPendingPrintJobs(tenantId, {
        host: req.headers['x-azun-host'] || '',
        version: req.headers['x-azun-version'] || '',
        printersCount: req.headers['x-azun-printers']
    });
    return res.status(200).json({ ok: true, id_tenant: tenantId, items });
});

app.post(['/api/impressoras/fila/:jobId/ack', '/impressoras/fila/:jobId/ack'], (req, res) => {
    const token = req.headers['x-azun-print-token'] || req.query.token;
    const tenantId = verifyPrintAgentToken(token);
    if (!tenantId) {
        return res.status(401).json({ ok: false, error: 'Token AzunImpressora inválido ou ausente.' });
    }
    ackPrintJob(tenantId, req.params.jobId, {
        ok: Boolean(req.body?.ok),
        error: req.body?.error || null
    });
    return res.status(200).json({ ok: true });
});

// =========================================================
// ✅ ROTAS PRINCIPAIS SAAS (Painel e Loja Virtual)
// =========================================================
// APLICA O LIMITER AQUI. ELE VAI FILTRAR QUEM ENTRA E QUEM PASSA DIRETO.
// Portal do revendedor (site separado): sem loja, por isso antes do tenantResolver
app.use(['/api/portal-revenda', '/portal-revenda'], globalLimiter, portalRevendaRoutes);
// Webhook da Meta do Marketing da Gestão SaaS (sem loja)
app.use(['/api/saas-marketing-webhook', '/saas-marketing-webhook', '/api/saas-marketing-publico'], globalLimiter, saasMarketingWebhookRoutes);

app.use(CAMINHOS_LOGIN, loginLimiter); // 🔒 limite estrito de login antes do router
app.use(['/api/tenants/register', '/tenants/register'], registerTenantLimiter); // 🔒 limite estrito de cadastro de tenant
app.use('/api', globalLimiter, tenantResolver, apiRoutes);
app.use('/', globalLimiter, tenantResolver, apiRoutes);

// --- TRATAMENTO DE ERROS ---
app.use((req, res, next) => {
    if (req.originalUrl.startsWith('/images')) return res.status(404).send('Arquivo não encontrado');
    if (!req.originalUrl.includes('.map') && !req.originalUrl.includes('favicon')) {
        console.error(`❌ 404: ${req.method} ${req.originalUrl}`);
    }
    const error = new Error(`Rota não encontrada - ${req.originalUrl}`);
    res.status(404);
    next(error);
});

app.use(errorHandler);

setTimeout(() => {
    console.log("🤖 Iniciando robô do WhatsApp e agendamentos...");
    
    try {
        initMPRefreshCron();
        console.log("✅ Sistema de renovação de tokens MP ativado.");

        // 🟢 INICIA O CRON GLOBAL DE PEDIDOS DO IFOOD
        initIfoodPollingCron();

        // FATURAS E BLOQUEIOS DA REVENDA
        initRevendaCron();
        console.log("✅ Sistema Multi-Tenant de Polling do iFood ativado.");
        
        // 🟢 RESTAURADOR AUTOMÁTICO DE SESSÕES DO WHATSAPP
        restoreWhatsAppSessions();
        
    } catch (cronError) {
        console.error("⚠️ Erro ao iniciar Cron MP/WhatsApp/iFood:", cronError);
    }
}, 15000); 

export { app, server }; 
export default server;