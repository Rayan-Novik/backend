import jwt from 'jsonwebtoken';
import sharedPrisma from '../config/prisma.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

// ============================================================================
// MÓDULOS POR PLANO
// Cada plano (tabela Planos, coluna `modulos`) diz quais módulos inclui.
// - modulos = null  -> plano antigo, sem lista: libera todos.
// - A loja master (id 1) nunca é bloqueada pelo plano.
// - A manutenção global é o que a loja master salva em controle_modulos.
// ============================================================================

export const TENANT_MASTER = 1;

// Mesma lista do painel (admin/src/services/modulosLoja.js)
export const MODULOS_PLANO = [
    'PDV', 'MESAS', 'AUTOATENDIMENTO',                  // vendas no balcão
    'ENTREGADOR', 'IFOOD', 'MERCADO_LIVRE', 'AGENDA',   // delivery e canais
    'FISCAL', 'NFSE', 'FINANCEIRO', 'CREDIARIO',        // fiscal e financeiro
    'FORNECEDORES',                                     // estoque e compras
    'WHATSAPP', 'CRM', 'MARKETING', 'IA',               // atendimento e marketing
    'DOMINIO', 'API'                                    // loja virtual e integrações
];

const TEMPO_CACHE_MS = 30 * 1000;
const cache = new Map(); // chave -> { valor, expira }

const lerCache = (chave) => {
    const item = cache.get(chave);
    if (item && item.expira > Date.now()) return item.valor;
    cache.delete(chave);
    return undefined;
};
const gravarCache = (chave, valor) => cache.set(chave, { valor, expira: Date.now() + TEMPO_CACHE_MS });

// Chamar depois de salvar um plano ou trocar o plano de uma loja
export const limparCacheModulos = () => cache.clear();

// Normaliza o que vier do banco/da tela para uma lista válida (ou null)
export const normalizarModulos = (valor) => {
    if (valor === null || valor === undefined) return null;
    let lista = valor;
    if (typeof lista === 'string') {
        try { lista = JSON.parse(lista); } catch { return null; }
    }
    if (!Array.isArray(lista)) return null;
    return [...new Set(lista.map(m => String(m).toUpperCase()).filter(m => MODULOS_PLANO.includes(m)))];
};

// A coluna é lida e gravada com SQL direto para funcionar mesmo antes do `prisma generate`
export const lerModulosDosPlanos = async () => {
    const linhas = await prisma.$queryRawUnsafe('SELECT id, modulos FROM `Planos`');
    const mapa = {};
    linhas.forEach(l => { mapa[l.id] = normalizarModulos(l.modulos); });
    return mapa;
};

export const gravarModulosDoPlano = async (idPlano, modulos) => {
    const lista = normalizarModulos(modulos);
    await prisma.$executeRawUnsafe(
        'UPDATE `Planos` SET `modulos` = ? WHERE `id` = ?',
        lista === null ? null : JSON.stringify(lista),
        Number(idPlano)
    );
    limparCacheModulos();
    return lista;
};

// Lista de módulos do plano da loja (null = todos liberados)
export const modulosDoPlanoDaLoja = async (tenantId) => {
    const id = Number(tenantId);
    if (!id || id === TENANT_MASTER) return { plano: null, incluidos: null, revenda: null };

    const chave = `loja:${id}`;
    const emCache = lerCache(chave);
    if (emCache !== undefined) return emCache;

    let resultado = { plano: null, incluidos: null, revenda: null };
    // SQL direto: funciona mesmo antes do `prisma generate`
    const [loja] = await prisma.$queryRawUnsafe(
        `SELECT t.plano, t.revenda_adicionais, t.revenda_suspensa, rp.nome AS rp_nome, rp.modulos AS rp_modulos,
                r.id AS rev_id, r.nome AS rev_nome, r.telefone AS rev_telefone, r.bloqueado AS rev_bloqueado
           FROM tenants t LEFT JOIN revendedores r ON r.id = t.id_revendedor
           LEFT JOIN revenda_planos rp ON rp.id = t.id_revenda_plano AND rp.id_revendedor = t.id_revendedor
          WHERE t.id = ? LIMIT 1`,
        id
    );
    if (loja) {
        let incluidos = null;
        if (loja.plano) {
            const linhas = await prisma.$queryRawUnsafe('SELECT nome, modulos FROM `Planos` WHERE nome = ? LIMIT 1', loja.plano);
            incluidos = linhas[0] ? normalizarModulos(linhas[0].modulos) : null;
        }
        let revenda = null;
        if (loja.rev_id) {
            revenda = { id: Number(loja.rev_id), nome: loja.rev_nome, telefone: loja.rev_telefone || null, bloqueado: !!Number(loja.rev_bloqueado), suspensa: !!Number(loja.revenda_suspensa), plano: loja.rp_nome || null };
            // Plano montado pelo revendedor: os módulos dele valem no lugar dos do plano Azun
            if (loja.rp_nome) {
                let mods = loja.rp_modulos;
                if (typeof mods === 'string') { try { mods = JSON.parse(mods); } catch { mods = []; } }
                incluidos = normalizarModulos(mods) || [];
            }
            // Módulos avulsos que o revendedor contratou para a loja
            let adicionais = loja.revenda_adicionais;
            if (typeof adicionais === 'string') { try { adicionais = JSON.parse(adicionais); } catch { adicionais = null; } }
            const extras = normalizarModulos(adicionais?.modulos) || [];
            if (incluidos !== null && extras.length) incluidos = [...new Set([...incluidos, ...extras])];
        }
        resultado = { plano: loja.rp_nome || loja.plano || null, incluidos, revenda };
    }
    gravarCache(chave, resultado);
    return resultado;
};

// Módulos desligados pela manutenção global (Gestão SaaS > Controle de módulos)
export const manutencaoGlobal = async () => {
    const emCache = lerCache('manutencao');
    if (emCache !== undefined) return emCache;
    const linhas = await prisma.controle_modulos.findMany({
        where: { id_tenant: TENANT_MASTER, ativo: false },
        select: { modulo: true, mensagem_erro: true }
    });
    gravarCache('manutencao', linhas);
    return linhas;
};

// Junta plano + manutenção: o que a loja pode usar agora
export const modulosAtivosDaLoja = async (tenantId) => {
    const [{ plano, incluidos, revenda }, manutencao] = await Promise.all([
        modulosDoPlanoDaLoja(tenantId),
        manutencaoGlobal()
    ]);
    const foraDoPlano = incluidos === null ? [] : MODULOS_PLANO.filter(m => !incluidos.includes(m));
    const emManutencao = manutencao.map(m => m.modulo);
    const ativos = MODULOS_PLANO.filter(m => !foraDoPlano.includes(m) && !emManutencao.includes(m));
    return {
        plano,
        ativos,
        foraDoPlano,
        revenda,
        manutencao: manutencao.map(m => ({ modulo: m.modulo, mensagem: m.mensagem_erro || null }))
    };
};

// Loja dona de um token de caixa do PDV de computador (CX-...)
const lojaDoTokenCaixa = async (token) => {
    const chave = `caixa:${token}`;
    const emCache = lerCache(chave);
    if (emCache !== undefined) return emCache;
    const caixa = await prisma.pdv_caixas.findFirst({
        where: { token_conexao: token, ativo: true },
        select: { tenant_id: true }
    });
    const id = caixa ? Number(caixa.tenant_id) || null : null;
    gravarCache(chave, id);
    return id;
};

// Loja dona de uma chave da API pública (x-api-key)
const lojaDaChaveApi = async (chave) => {
    const k = `apikey:${chave}`;
    const emCache = lerCache(k);
    if (emCache !== undefined) return emCache;
    const registro = await prisma.api_keys.findFirst({ where: { chave, ativo: true }, select: { tenant_id: true } });
    const id = registro ? Number(registro.tenant_id) || null : null;
    gravarCache(k, id);
    return id;
};

// Descobre a loja da requisição: login (JWT), token do caixa, chave de API, depois o tenantResolver
const lojaDaRequisicao = async (req) => {
    if (req.user?.id_tenant) return Number(req.user.id_tenant);
    const auth = req.headers.authorization;
    const bearer = auth && auth.startsWith('Bearer ') ? auth.split(' ')[1] : null;
    if (bearer && bearer.length >= 50) {
        try {
            const decoded = jwt.verify(bearer, process.env.JWT_SECRET);
            if (decoded?.id_tenant) return Number(decoded.id_tenant);
        } catch { /* token inválido: segue pelos outros caminhos */ }
    }
    const tokenCaixa = req.headers['x-token-caixa'] || req.headers['x-token-dispositivo'] || req.query?.tokenCaixa
        || (bearer && (bearer.toUpperCase().startsWith('CX-') || bearer.length < 50) ? bearer : null);
    if (tokenCaixa) {
        const id = await lojaDoTokenCaixa(String(tokenCaixa).trim().toUpperCase());
        if (id) return id;
    }
    if (req.headers['x-api-key']) {
        const id = await lojaDaChaveApi(String(req.headers['x-api-key']));
        if (id) return id;
    }
    return Number(req.tenantId || req.tenant_id) || null;
};

// A loja pode usar este módulo agora? (plano, revenda e manutenção global)
// Usado por quem não passa por rota, como o botão "Gerar NFS-e" do pedido.
export const lojaPodeUsarModulo = async (tenantId, modulo) => {
    const id = Number(tenantId);
    if (!id || id === TENANT_MASTER) return { ok: true };
    const { incluidos, revenda } = await modulosDoPlanoDaLoja(id);
    if (revenda?.suspensa || revenda?.bloqueado) {
        return { ok: false, code: 'REVENDA_BLOQUEADA', message: `Acesso suspenso. Fale com o seu revendedor (${revenda.nome}).` };
    }
    if (incluidos !== null && !incluidos.includes(modulo)) {
        return {
            ok: false,
            code: 'MODULO_FORA_DO_PLANO',
            message: revenda
                ? `Seu plano não inclui este módulo. Fale com o seu revendedor (${revenda.nome}) para incluir.`
                : 'Seu plano não inclui este módulo. Fale com a Azun para incluir.'
        };
    }
    const manut = (await manutencaoGlobal()).find(m => m.modulo === modulo);
    if (manut) return { ok: false, code: 'MODULO_EM_MANUTENCAO', message: manut.mensagem_erro || 'Este módulo está em manutenção. Tente mais tarde.' };
    return { ok: true };
};

// Middleware: recusa as rotas de um módulo que o plano da loja não inclui
export const exigirModuloNoPlano = (modulo) => async (req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    try {
        const tenantId = await lojaDaRequisicao(req);
        if (!tenantId || tenantId === TENANT_MASTER) return next();

        const { incluidos, revenda } = await modulosDoPlanoDaLoja(tenantId);

        // Revendedor com fatura atrasada além do prazo: os módulos das lojas dele param
        if (revenda?.suspensa && !revenda?.bloqueado) {
            return res.status(403).json({
                code: 'REVENDA_SUSPENSA',
                modulo,
                message: `Acesso suspenso. Fale com o seu revendedor (${revenda.nome}).`
            });
        }
        if (revenda?.bloqueado) {
            return res.status(403).json({
                code: 'REVENDA_BLOQUEADA',
                modulo,
                message: `Acesso bloqueado. Fale com o seu revendedor (${revenda.nome}).`
            });
        }
        if (incluidos === null || incluidos.includes(modulo)) return next();

        return res.status(403).json({
            code: 'MODULO_FORA_DO_PLANO',
            modulo,
            message: revenda
                ? `Seu plano não inclui este módulo. Fale com o seu revendedor (${revenda.nome}) para incluir.`
                : 'Seu plano não inclui este módulo. Fale com a Azun para incluir.'
        });
    } catch (error) {
        console.error(`Erro ao verificar o módulo ${modulo} no plano:`, error);
        return next(); // em caso de erro no banco, não derruba a loja
    }
};
