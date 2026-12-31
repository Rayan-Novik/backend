import jwt from 'jsonwebtoken';
import { registrarUso, registrarAcoesDoSuporte, fecharExpirados } from '../services/suporteRevendaService.js';
import sharedPrisma from '../config/prisma.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

export const protect = async (req, res, next) => {
    let token;

    // 0. Autenticação Direta por Token do Caixa PDV Desktop
    let tokenCaixa = req.headers['x-token-caixa'] || req.headers['x-token-dispositivo'] || req.query.tokenCaixa || (req.query.token && (String(req.query.token).toUpperCase().startsWith('CX-') || req.query.token.length >= 8) ? req.query.token : null);
    if (!tokenCaixa && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
        const rawToken = req.headers.authorization.split(' ')[1];
        if (rawToken && (rawToken.toUpperCase().startsWith('CX-') || rawToken.length < 50)) {
            tokenCaixa = rawToken;
        }
    }
    if (tokenCaixa) {
        try {
            const tokenCaixaUpper = String(tokenCaixa).trim().toUpperCase();
            const caixaFound = await prisma.pdv_caixas.findFirst({
                where: { token_conexao: tokenCaixaUpper, ativo: true }
            });
            if (caixaFound) {
                req.tenantId = Number(caixaFound.tenant_id);
                req.user = {
                    id_usuario: 'PDV_CAIXA',
                    isCaixaToken: true,
                    is_dono: false,
                    isAdmin: true,
                    role: 'ADMIN',
                    id_tenant: req.tenantId,
                    nome_completo: caixaFound.nome || 'PDV Desktop',
                    email: 'pdv@azun.com.br',
                    cargoNome: 'Terminal PDV Caixa',
                    permissoes: ['ALL', 'ENTREGAS_MAPA_VIEW', 'PEDIDOS_VIEW', 'PEDIDOS_MANAGE', 'PDV_ENTREGAS_MAPA', 'PDV_ACCESS']
                };
                return next();
            }
        } catch (e) {
            console.error('[AUTH] Erro ao validar token do caixa:', e.message);
        }
    }

    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
        try {
            token = req.headers.authorization.split(' ')[1];
            
            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            const tenantIdDoToken = Number(decoded.id_tenant);
            const sessaoTokenDoToken = decoded.sessao_token; // 🟢 Lendo a sessão do Token

            if (!tenantIdDoToken) {
                 return res.status(401).json({ message: 'Identificador da loja ausente no token.' });
            }

            if (req.tenantId && req.tenantId !== tenantIdDoToken) {
                return res.status(403).json({ 
                    message: 'Conflito de Sessão! Você está logado com os dados de outra loja.' 
                });
            }

            req.tenantId = tenantIdDoToken; 

            // 🔒 SEGURANÇA: separa estritamente tokens de DONO, STAFF e CLIENTE
            // evitando escalação de privilégio por colisão de ID entre usuarios e funcionarios
            // e exigindo sessao_token válido sempre que o banco possuir sessão ativa.
            const rawId = decoded.id_usuario ?? decoded.id;
            const tipoToken = decoded.tipo || (rawId === 'DONO' ? 'DONO' : (sessaoTokenDoToken ? 'STAFF' : 'CLIENTE'));

            // ==============================================================
            // SUPORTE DO REVENDEDOR: entra na loja como o dono, por tempo limitado,
            // só se a loja autorizou e com o acesso registrado (pode ser encerrado pela loja)
            // ==============================================================
            if (tipoToken === 'SUPORTE_REVENDA') {
                const acesso = await prisma.revenda_suporte_acessos.findUnique({
                    where: { id: Number(decoded.id_acesso) },
                    include: { revendedor: { select: { id: true, nome: true, ativo: true, status: true } }, loja: true }
                });
                const loja = acesso?.loja;
                const valido = acesso && !acesso.encerrado_em && acesso.expira_em > new Date()
                    && acesso.id_tenant === req.tenantId && loja?.ativo
                    && loja.id_revendedor === acesso.id_revendedor && loja.revenda_suporte_autorizado
                    && acesso.revendedor?.ativo && acesso.revendedor?.status === 'APROVADO';
                if (!valido) {
                    if (acesso && !acesso.encerrado_em && acesso.expira_em <= new Date()) await fecharExpirados({ id_tenant: acesso.id_tenant });
                    return res.status(401).json({ forceLogout: true, message: 'O acesso de suporte terminou ou foi encerrado pela loja.' });
                }
                await registrarUso(req, acesso);

                req.user = {
                    id_usuario: 'DONO',
                    is_dono: true,
                    id_tenant: req.tenantId,
                    nome_completo: `Suporte: ${acesso.revendedor.nome}`,
                    email: loja.email,
                    isAdmin: true,
                    role: 'ADMIN',
                    cargoNome: 'Suporte do revendedor',
                    suporte_revenda: { id_acesso: acesso.id, id_revendedor: acesso.id_revendedor },
                    permissoes: ['ALL', 'DRIVER_APP_ACCESS', 'ENTREGAS_MANAGE', 'ENTREGAS_MAPA_VIEW']
                };
                return registrarAcoesDoSuporte(req, res, next);
            }

            // ==============================================================
            // 👑 MÁGICA DO DONO
            // ==============================================================
            if (tipoToken === 'DONO' && (decoded.id_usuario === 'DONO' || decoded.id === 'DONO')) {
                const loja = await prisma.tenants.findUnique({
                    where: { id: req.tenantId }
                });

                if (!loja || !loja.ativo) return res.status(401).json({ message: 'Loja não encontrada ou inativa.' });

                // 🛑 TRAVA DE SESSÃO ÚNICA (DONO) — exige match exato quando sessao_token está ativa
                if (loja.sessao_token && (!sessaoTokenDoToken || loja.sessao_token !== sessaoTokenDoToken)) {
                    return res.status(401).json({ forceLogout: true, message: 'Sua conta foi acessada em outro dispositivo ou a sessão foi revogada.' });
                }

                req.user = {
                    id_usuario: 'DONO', 
                    is_dono: true, 
                    id_tenant: req.tenantId,
                    nome_completo: loja.nome_fantasia || 'Proprietário',
                    email: loja.email,
                    isAdmin: true,
                    role: 'ADMIN',
                    cargoNome: 'Dono / Administrador',
                    permissoes: ['ALL', 'DRIVER_APP_ACCESS', 'ENTREGAS_MANAGE', 'ENTREGAS_MAPA_VIEW']
                };

                return next(); 
            }

            const userId = Number(rawId);
            if (!Number.isInteger(userId) || userId <= 0) {
                return res.status(401).json({ message: 'Identificador de usuário inválido no token.' });
            }

            // ==============================================================
            // 💼 EQUIPE (FUNCIONÁRIOS) — SOMENTE para tokens explicitamente STAFF
            // ==============================================================
            if (tipoToken === 'STAFF') {
                const staff = await prisma.funcionarios.findFirst({
                    where: { id_funcionario: userId, id_tenant: req.tenantId, ativo: true },
                    include: { cargos: true }
                });

                if (!staff) {
                    return res.status(401).json({ message: 'Funcionário não encontrado ou inativo nesta loja.' });
                }

                // 🛑 TRAVA DE SESSÃO ÚNICA (FUNCIONÁRIO) — exige match exato quando sessao_token está ativa
                if (staff.sessao_token && (!sessaoTokenDoToken || staff.sessao_token !== sessaoTokenDoToken)) {
                    return res.status(401).json({ forceLogout: true, message: 'Sua conta foi acessada em outro dispositivo ou a sessão foi revogada.' });
                }

                let permissoes = staff.cargos ? staff.cargos.permissoes : [];
                if (typeof permissoes === 'string') {
                    try { permissoes = JSON.parse(permissoes); } catch (_) { permissoes = []; }
                }
                if (!Array.isArray(permissoes)) {
                    permissoes = [];
                }

                const cargoNome = staff.cargos?.nome || '';
                const cargoNomeLower = cargoNome.toLowerCase().trim();
                const roleLower = String(staff.role || '').toLowerCase().trim();
                const isEntregador = cargoNomeLower.includes('entregador') ||
                                     cargoNomeLower.includes('motoboy') ||
                                     cargoNomeLower.includes('motorista') ||
                                     cargoNomeLower.includes('delivery') ||
                                     roleLower.includes('entregador') ||
                                     roleLower.includes('motoboy') ||
                                     roleLower.includes('motorista') ||
                                     roleLower.includes('delivery');

                if (isEntregador && !permissoes.some(p => String(p).toUpperCase() === 'DRIVER_APP_ACCESS')) {
                    permissoes.push('DRIVER_APP_ACCESS');
                }

                req.user = {
                    id_usuario: staff.id_funcionario, 
                    id_tenant: staff.id_tenant,
                    nome_completo: staff.nome_completo,
                    email: staff.email,
                    isAdmin: staff.isAdmin,
                    role: staff.role,
                    id_cargo: staff.id_cargo,
                    cargoNome: cargoNome,
                    cargos: staff.cargos,
                    permissoes: permissoes 
                };
                return next();
            }

            // ==============================================================
            // 🛍️ CLIENTES (Isolados — NUNCA consultam tabela de funcionarios)
            // ==============================================================
            const cliente = await prisma.usuarios.findFirst({
                where: { id_usuario: userId, id_tenant: req.tenantId }, 
                select: { id_usuario: true, id_tenant: true, nome_completo: true, email: true }
            });

            if (cliente) {
                req.user = {
                    id_usuario: cliente.id_usuario,
                    id_tenant: cliente.id_tenant,
                    nome_completo: cliente.nome_completo,
                    email: cliente.email,
                    isAdmin: false, 
                    role: 'CLIENTE' 
                };
                return next();
            }

            return res.status(403).json({ message: 'Acesso negado: Usuário não encontrado nesta loja.' });

        } catch (error) {
            console.error("Erro no token auth:", error.message);
            res.status(401).json({ message: 'Sessão expirada ou token inválido.' });
        }
    } else {
        res.status(401).json({ message: 'Não autorizado, nenhum token fornecido.' });
    }
};

// --- 2. Middleware de Admin (Flexível para não quebrar rotas antigas) ---
export const admin = (req, res, next) => {
    if (req.user && (req.user.isAdmin || req.user.role === 'ADMIN' || req.user.is_dono)) {
        next();
    } else {
        res.status(403).json({ message: 'Acesso negado. Apenas Administradores.' });
    }
};

// --- 3. Middleware para Caixa ou Admin ---
export const caixaOrAdmin = (req, res, next) => {
    if (req.user && (req.user.isAdmin || req.user.role === 'ADMIN' || req.user.role === 'CAIXA' || req.user.is_dono)) {
        next();
    } else {
        res.status(403).json({ message: 'Acesso restrito a Caixas ou Administradores.' });
    }
};

// --- 4. Middleware para Equipe PDV ---
export const acessoPDV = (req, res, next) => {
    const cargosPermitidos = ['ADMIN', 'CAIXA', 'ATENDENTE', 'GERENTE'];
    
    if (req.user && (req.user.isAdmin || req.user.is_dono || cargosPermitidos.includes(req.user.role))) {
        next();
    } else {
        res.status(403).json({ message: 'Acesso restrito à equipe do PDV.' });
    }
};