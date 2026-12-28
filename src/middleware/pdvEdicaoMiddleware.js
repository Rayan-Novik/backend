import prisma from '../config/prisma.js';

// ============================================================================
// 🔒 TOKEN DO CAIXA x EDIÇÃO DO PDV DESKTOP
// O PDV FISCAL só aceita token de caixa FISCAL; o PDV NÃO FISCAL só aceita token
// de caixa NÃO FISCAL. O PDV desktop se identifica pelo cabeçalho "x-pdv-edicao".
// PDVs antigos não mandam o cabeçalho: todos eram fiscais, então valem como FISCAL.
// Navegador (PDV web), impressoras e SmartTEF não passam por esta regra.
// ============================================================================

const ehPdvDesktop = (req) => String(req.headers['user-agent'] || '').startsWith('AzunPDV-');

const normalizarToken = (t) => String(t || '').trim().toUpperCase();

export const edicaoDoPdv = (req) =>
    String(req.headers['x-pdv-edicao'] || 'FISCAL').trim().toUpperCase() === 'NAO_FISCAL' ? 'NAO_FISCAL' : 'FISCAL';

export const mensagemEdicaoIncompativel = (edicao) => (edicao === 'FISCAL'
    ? 'Este token é de um caixa NÃO FISCAL. Use o instalador "Azun PDV Não Fiscal" ou gere o token de um caixa fiscal.'
    : 'Este token é de um caixa FISCAL. Use o instalador "Azun PDV" (fiscal) ou gere o token de um caixa não fiscal.');

export const pdvEdicaoMiddleware = async (req, res, next) => {
    try {
        if (!ehPdvDesktop(req)) return next();

        const token = req.headers['x-token-caixa'] || req.headers['x-token-dispositivo']
            || req.body?.codigo || req.body?.token || req.body?.token_caixa
            || req.query?.token || req.query?.codigo;
        const tokenLimpo = normalizarToken(token);
        if (!tokenLimpo) return next();

        const caixa = await prisma.pdv_caixas.findFirst({
            where: { token_conexao: tokenLimpo },
            select: { id: true, fiscal: true }
        });
        if (!caixa) return next(); // a própria rota responde "token inválido"

        const edicao = edicaoDoPdv(req);
        const caixaFiscal = caixa.fiscal !== false;
        if ((edicao === 'FISCAL') !== caixaFiscal) {
            return res.status(403).json({
                success: false,
                code: 'EDICAO_INCOMPATIVEL',
                error: mensagemEdicaoIncompativel(edicao),
                message: mensagemEdicaoIncompativel(edicao)
            });
        }
        return next();
    } catch (e) {
        console.warn('[PDV] Aviso ao conferir edição do PDV:', e.message);
        return next();
    }
};
