import jwt from 'jsonwebtoken';
import sharedPrisma from '../config/prisma.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

export const tenantResolver = async (req, res, next) => {
    // =======================================================
    // 🤖 LIBERA O ROBÔ DO WHATSAPP E FACEBOOK PARA PASSAR
    // Vai direto para o ogController sem gastar processamento!
    // =======================================================
    if (req.originalUrl.includes('/render-og')) {
        return next();
    }

    try {
        // Os headers limpinhos que nosso api.js do frontend agora envia!
        let slug = req.headers['x-tenant-slug'];
        const domain = req.headers['x-tenant-domain'];

        // 🛠️ CORREÇÃO: Se o frontend enviar o domínio completo no slug, pegamos apenas a primeira parte
        if (slug && slug !== 'undefined' && slug.includes('.')) {
            slug = slug.split('.')[0]; // Transforma "santos-streetwear.azun.com.br" em "santos-streetwear"
        }
        const headerId = req.headers['x-tenant-id'];

        let tenant = null;

        // 🥇 PRIORIDADE 1: Busca pelo Slug Exato (Enviado pelo React)
        if (slug && slug !== 'undefined' && slug !== 'null' && slug !== 'localhost') {
            tenant = await prisma.tenants.findUnique({
                where: { slug: String(slug) }
            });
        }

        // 🥈 PRIORIDADE 2: Busca pelo Domínio Customizado
        if (!tenant && domain && domain !== 'localhost' && domain !== '127.0.0.1') {
            const dominioLimpo = String(domain).replace(/^www\./, '');
            tenant = await prisma.tenants.findFirst({
                where: { dominio_customizado: { contains: dominioLimpo } }
            });
        }

        // 🥉 PRIORIDADE 3: Busca pelo ID direto (Usado pelo Painel Admin)
        if (!tenant && headerId && headerId !== 'undefined' && headerId !== 'null') {
            tenant = await prisma.tenants.findUnique({
                where: { id: Number(headerId) }
            });
        }

        // 🚨 PRIORIDADE 4: Fallback do Token JWT
        // (SÓ usamos isso se o Frontend não mandou NENHUM dos cabeçalhos acima)
        if (!tenant && req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
            try {
                const token = req.headers.authorization.split(' ')[1];
                const decoded = jwt.verify(token, process.env.JWT_SECRET);
                if (decoded.id_tenant) {
                    tenant = await prisma.tenants.findUnique({
                        where: { id: Number(decoded.id_tenant) }
                    });
                }
            } catch (err) {
                // Ignora erro de token
            }
        }

        // 🔹 PRIORIDADE 5: Busca pelo Token do Caixa PDV / Dispositivo
        let tokenCaixa = req.body?.codigo || req.body?.token_caixa || req.query?.token || req.body?.token || req.headers['x-token-caixa'] || req.headers['x-token-dispositivo'];
        if (!tokenCaixa && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
            const rawToken = req.headers.authorization.split(' ')[1];
            if (rawToken && (rawToken.toUpperCase().startsWith('CX-') || rawToken.length < 50)) {
                tokenCaixa = rawToken;
            }
        }
        if (!tenant && tokenCaixa) {
            try {
                const tokenLimpo = String(tokenCaixa).trim().toUpperCase();
                const caixaFound = await prisma.pdv_caixas.findFirst({
                    where: { token_conexao: tokenLimpo }
                });
                if (caixaFound && caixaFound.tenant_id) {
                    tenant = await prisma.tenants.findUnique({
                        where: { id: Number(caixaFound.tenant_id) }
                    });
                }
            } catch (err) {
                // Silencioso
            }
        }

        // =========================================================
        // 🛑 A BARREIRA DE SEGURANÇA (Adeus vazamento de dados!)
        // =========================================================

        // 🚀 AQUI ESTÁ A CORREÇÃO: Adicionamos '/kanban', '/apikeys' e '/whazing-config' 
        // Eles já são protegidos pelo Token JWT (protect) lá nas rotas, 
        // então não precisam que o tenantResolver bloqueie se faltar o slug.
        const rotasLivres = [
            '/register', 
            '/planos-publicos', 
            '/admin-login', 
            '/staff-login', 
            '/webhooks', 
            '/public/', 
            '/api/v2', 
            '/v1',
            '/kanban',            // 🟢 LIBERADO (O JWT FAZ A SEGURANÇA)
            '/apikeys',           // 🟢 LIBERADO (O JWT FAZ A SEGURANÇA)
            '/whazing-config',    // 🟢 LIBERADO (O JWT FAZ A SEGURANÇA)
            '/integracao',        // 🟢 LIBERADO (O JWT FAZ A SEGURANÇA)
            '/api/pdv/health',
            '/api/pdv/versao',
            '/caixas/validar-vincular',
            '/api/pdv/caixas/validar-vincular',
            '/caixas/recincronizar-hwid',
            '/api/pdv/caixas/recincronizar-hwid',
            '/caixas/limpar-vinculo',
            '/api/pdv/caixas/limpar-vinculo',
            '/caixas/carga-sync',
            '/api/pdv/caixas/carga-sync',
            '/caixas/vincular',
            '/api/pdv/caixas/vincular',
            '/caixas/mesas',
            '/api/pdv/caixas/mesas',
            '/caixas/entregas',
            '/api/pdv/caixas/entregas',
            '/caixas/disparar-carga',
            '/api/pdv/caixas/disparar-carga',
            '/caixas/modulos',
            '/api/pdv/caixas/modulos',
            '/caixas/status-sessao',
            '/api/pdv/caixas/status-sessao',
            '/caixas/iniciar-sessao',
            '/api/pdv/caixas/iniciar-sessao',
            '/caixas/assumir',
            '/api/pdv/caixas/assumir',
            '/caixas/heartbeat',
            '/api/pdv/caixas/heartbeat',
            '/caixas/desconectar',
            '/api/pdv/caixas/desconectar',
            '/api/pdv/produtos/',
            '/api/pdv/pos/',
            '/pdv/pos/',
            '/modulos-config',
            '/api/sync/movimento',
            '/sync/movimento',
            '/api/sync/catalogo',
            '/sync/catalogo',
            '/fiscal',
            '/tabelas-fiscais',
            '/driver',
            '/entregas',
            '/pedidos'
        ];
        
        const isPublicRoute = rotasLivres.some(rota => req.originalUrl.includes(rota));

        if (!tenant || !tenant.ativo) {
            if (isPublicRoute) {
                // Se for rota de Admin (que usa JWT) ou API Externa, deixa passar!
                return next();
            }

            console.log(`❌ [Segurança] Bloqueado no tenantResolver. Slug[${slug}] Domain[${domain}] Rota[${req.originalUrl}]`);
            return res.status(404).json({ error: "Loja não encontrada ou inativa." });
        }

        // 💉 INJEÇÃO MÁGICA: Coloca a loja correta e validada na requisição
        req.tenantId = tenant.id;
        req.tenant_id = tenant.id; // Salvamos com underline também por precaução com outras rotas
        req.tenantSlug = tenant.slug;

        next();
    } catch (error) {
        console.error("Erro no tenantResolver:", error);
        return res.status(500).json({ error: "Erro interno ao validar a loja." });
    }
};