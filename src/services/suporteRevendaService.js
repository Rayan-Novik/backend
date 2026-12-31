import sharedPrisma from '../config/prisma.js';

// ============================================================================
// REGISTRO DO ACESSO DE SUPORTE DO REVENDEDOR
// Quem entrou, de onde (IP e aparelho), quando usou, quando saiu e como,
// e cada mudança feita na loja durante o acesso.
// ============================================================================

const prisma = sharedPrisma;

export const ipDe = (req) => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '')
    .split(',')[0].trim().replace(/^::ffff:/, '').slice(0, 64) || null;

// "Chrome no Windows", "Safari no iPhone"... a partir do user-agent
export const descreverAparelho = (ua = '') => {
    const u = String(ua);
    if (!u) return null;
    const nav = /Edg\//.test(u) ? 'Edge' : /OPR\/|Opera/.test(u) ? 'Opera' : /SamsungBrowser/.test(u) ? 'Samsung Internet'
        : /Firefox\//.test(u) ? 'Firefox' : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : 'Navegador';
    const so = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android'
        : /Windows/.test(u) ? 'Windows' : /Mac OS X|Macintosh/.test(u) ? 'Mac' : /Linux/.test(u) ? 'Linux' : 'sistema desconhecido';
    return `${nav} no ${so}`.slice(0, 255);
};

export const SAIDA = {
    SAIU: 'Saiu pelo botão Sair do suporte',
    ENCERRADO_PELA_LOJA: 'A loja encerrou o acesso',
    AUTORIZACAO_REMOVIDA: 'A loja tirou a autorização',
    EXPIROU: 'O tempo de 2 horas acabou',
};

// Primeiro uso grava de onde o painel foi aberto; depois, no máximo 1 gravação por minuto
export const registrarUso = async (req, acesso) => {
    const agora = new Date();
    if (acesso.ultimo_uso_em && agora - new Date(acesso.ultimo_uso_em) < 60 * 1000) return;
    const data = { ultimo_uso_em: agora };
    if (!acesso.entrou_em) {
        data.entrou_em = agora;
        data.ip_painel = ipDe(req);
        data.aparelho_painel = descreverAparelho(req.headers['user-agent']);
    }
    await prisma.revenda_suporte_acessos.update({ where: { id: acesso.id }, data }).catch(() => {});
};

// Acesso que passou do prazo sem ninguém sair: fecha com a hora em que expirou
export const fecharExpirados = async (where = {}) => {
    await prisma.$executeRawUnsafe(
        'UPDATE `revenda_suporte_acessos` SET encerrado_em = expira_em, saida_tipo = \'EXPIROU\' WHERE encerrado_em IS NULL AND expira_em <= NOW()' +
        (where.id_tenant ? ' AND id_tenant = ' + Number(where.id_tenant) : '') +
        (where.id_revendedor ? ' AND id_revendedor = ' + Number(where.id_revendedor) : '')
    ).catch(() => {});
};

export const encerrarAcessos = async (where, tipo) => prisma.revenda_suporte_acessos.updateMany({
    where: { ...where, encerrado_em: null },
    data: { encerrado_em: new Date(), saida_tipo: tipo }
});

// Nome legível da tela/assunto a partir da rota da API
const ASSUNTOS = [
    [/^\/(products|produtos)/, 'Produtos'], [/^\/(categorias|categories)/, 'Categorias'], [/^\/(estoque|stock)/, 'Estoque'],
    [/^\/(insumos|receitas|fichas?)/, 'Receitas e insumos'], [/^\/(suppliers|fornecedores)/, 'Fornecedores'], [/^\/(notas-entrada|entrada)/, 'Entrada de notas'],
    [/^\/(orders|pedidos)/, 'Pedidos'], [/^\/(clientes|users\/clientes|customers)/, 'Clientes'], [/^\/(users|usuarios|funcionarios)/, 'Usuários'],
    [/^\/(cargos|permissoes|roles)/, 'Cargos e permissões'], [/^\/pdv/, 'Frente de caixa (PDV)'], [/^\/caixas?/, 'Caixas do PDV'],
    [/^\/(mesas|comandas)/, 'Mesas e comandas'], [/^\/(fiscal|nfce|nfe|tabelas-fiscais|series|finalizadoras|regras|cenarios)/, 'Fiscal'],
    [/^\/(financeiro|financial|contas|gestao-financeira)/, 'Financeiro'], [/^\/crediario/, 'Crediário'], [/^\/ifood/, 'iFood'],
    [/^\/(whatsapp|chat|respostas)/, 'WhatsApp'], [/^\/(kanban|crm)/, 'Kanban / CRM'], [/^\/(marketing|campanhas)/, 'Campanhas'],
    [/^\/(shipping|frete|entregas|driver)/, 'Entregas e frete'], [/^\/(gateways|pagamentos|payment)/, 'Meios de pagamento'],
    [/^\/(api-keys|public-api|integracoes|integrations)/, 'Integrações'], [/^\/(domain|dominio)/, 'Domínio próprio'],
    [/^\/minha-revenda/, 'Acesso de suporte'], [/^\/(impressoras|printers)/, 'Impressoras'], [/^\/(stores|unidades)/, 'Unidades'], [/^\/(config|settings|configuracoes|site-config|customizer|perfil)/, 'Configurações da loja'],
];
const VERBO = { POST: 'Criou ou enviou', PUT: 'Alterou', PATCH: 'Alterou', DELETE: 'Apagou' };

export const descreverAcao = (metodo, rota) => {
    const r = rota.replace(/^\/api(\/v1)?/, '');
    const assunto = ASSUNTOS.find(([re]) => re.test(r))?.[1] || 'Outra tela';
    return `${VERBO[metodo] || metodo} · ${assunto}`;
};

// Middleware: guarda cada mudança (não as consultas) feita com o token de suporte
export const registrarAcoesDoSuporte = (req, res, next) => {
    const s = req.user?.suporte_revenda;
    if (!s || ['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req._acaoSuporteRegistrada) return next();
    const rota = String(req.originalUrl || req.url || '').split('?')[0].slice(0, 255);
    if (rota.endsWith('/minha-revenda/suporte/sair')) return next();
    req._acaoSuporteRegistrada = true; // protect pode rodar mais de uma vez na mesma requisição
    res.on('finish', () => {
        prisma.revenda_suporte_acoes.create({
            data: { id_acesso: s.id_acesso, metodo: req.method, rota, descricao: descreverAcao(req.method, rota), status: res.statusCode }
        }).catch(() => {});
    });
    next();
};

// Formato usado pela loja (Minha Assinatura) e pelo revendedor (portal)
export const listarAcessos = async (where, take = 30) => {
    await fecharExpirados(where);
    const acessos = await prisma.revenda_suporte_acessos.findMany({
        where, orderBy: { criado_em: 'desc' }, take,
        include: {
            revendedor: { select: { nome: true } },
            acoes: { orderBy: { criado_em: 'asc' }, take: 200, select: { metodo: true, rota: true, descricao: true, status: true, criado_em: true } },
        }
    });
    return acessos.map(a => ({
        id: a.id,
        quem: a.nome_revendedor || a.revendedor?.nome,
        motivo: a.motivo,
        pedido_em: a.criado_em,
        pedido_de: { ip: a.ip, aparelho: a.aparelho },
        entrou_em: a.entrou_em,
        entrou_de: { ip: a.ip_painel, aparelho: a.aparelho_painel },
        ultimo_uso_em: a.ultimo_uso_em,
        expira_em: a.expira_em,
        saiu_em: a.encerrado_em,
        como_saiu: a.saida_tipo ? (SAIDA[a.saida_tipo] || a.saida_tipo) : null,
        aberto: !a.encerrado_em && a.expira_em > new Date(),
        acoes: a.acoes.map(x => ({ quando: x.criado_em, o_que: x.descricao || `${x.metodo} ${x.rota}`, rota: x.rota, deu_certo: x.status < 400 })),
    }));
};
