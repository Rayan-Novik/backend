// =============================================================================
// Venda em andamento de cada caixa (carrinho, cliente, CPF na nota, desconto).
// O PDV de computador e o PDV web guardam aqui a venda aberta, para que ela
// continue no outro lado. Cada gravação aumenta a "versao"; quem grava manda a
// versão que conhecia, e se alguém gravou antes recebe 409 com a venda atual.
// =============================================================================
import prisma from '../../config/prisma.js';

const r2 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
const txt = (v, max = 255) => (v === undefined || v === null ? '' : String(v)).slice(0, max);

// Normaliza a venda vinda de qualquer lado (exe ou web) para um formato só
const normalizar = (d = {}) => {
    const itens = (Array.isArray(d.itens) ? d.itens : []).slice(0, 500)
        .map(i => ({
            id_produto: txt(i.id_produto, 64),
            nome: txt(i.nome, 255),
            codigo_barras: txt(i.codigo_barras, 64),
            unidade: txt(i.unidade || 'UN', 10),
            quantidade: r2(i.quantidade),
            preco: r2(i.preco),
            observacao: txt(i.observacao, 255),
            imagem_url: txt(i.imagem_url, 500),
            avulso: Boolean(i.avulso),
            complementos: (Array.isArray(i.complementos) ? i.complementos : []).slice(0, 50).map(c => ({
                id_complemento: Number(c.id_complemento) || 0,
                id_produto_add: Number(c.id_produto_add) || 0,
                nome: txt(c.nome, 255),
                quantidade: r2(c.quantidade || 1),
                preco_adicional: r2(c.preco_adicional)
            }))
        }))
        .filter(i => i.quantidade > 0 && (i.id_produto || i.avulso));
    const c = d.cliente && Number(d.cliente.id_usuario) > 0
        ? { id_usuario: Number(d.cliente.id_usuario), nome: txt(d.cliente.nome, 255), cpf_cnpj: txt(d.cliente.cpf_cnpj, 20) }
        : null;
    return { itens, cliente: c, cpf_nota: txt(d.cpf_nota, 20).replace(/\D/g, ''), desconto: Math.max(0, r2(d.desconto)) };
};

const vazia = (d) => d.itens.length === 0 && !d.cliente && !d.cpf_nota;

const ler = async (caixaId) => {
    const rows = await prisma.$queryRawUnsafe('SELECT tenant_id, dados_json, origem, versao, atualizado_em FROM pdv_vendas_abertas WHERE caixa_id = ?', String(caixaId));
    if (!rows.length) return null;
    const r = rows[0];
    let dados; try { dados = JSON.parse(r.dados_json); } catch { dados = normalizar({}); }
    return { tenant_id: r.tenant_id, versao: Number(r.versao), origem: r.origem, atualizado_em: r.atualizado_em, dados };
};

const resposta = (v) => v
    ? { versao: v.versao, origem: v.origem, atualizado_em: v.atualizado_em, vazia: vazia(v.dados), ...v.dados }
    : { versao: 0, origem: null, atualizado_em: null, vazia: true, ...normalizar({}) };

// Grava com controle de versão. versaoBase null/undefined = grava sem conferir.
const gravar = async (tenantId, caixaId, origem, dadosBrutos, versaoBase) => {
    const dados = normalizar(dadosBrutos);
    return prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRawUnsafe('SELECT versao, tenant_id FROM pdv_vendas_abertas WHERE caixa_id = ? FOR UPDATE', String(caixaId));
        const atual = rows.length ? Number(rows[0].versao) : 0;
        if (rows.length && String(rows[0].tenant_id) !== String(tenantId)) return { erro: 404 };
        if (versaoBase !== undefined && versaoBase !== null && Number(versaoBase) !== atual) return { conflito: true };
        const nova = atual + 1;
        await tx.$executeRawUnsafe(
            `INSERT INTO pdv_vendas_abertas (caixa_id, tenant_id, dados_json, origem, versao, atualizado_em) VALUES (?, ?, ?, ?, ?, NOW())
             ON DUPLICATE KEY UPDATE dados_json = VALUES(dados_json), origem = VALUES(origem), versao = VALUES(versao), atualizado_em = NOW()`,
            String(caixaId), String(tenantId), JSON.stringify(dados), origem, nova
        );
        return { versao: nova };
    });
};

const responderGravacao = async (res, tenantId, caixaId, origem, body) => {
    const r = await gravar(tenantId, caixaId, origem, body?.dados || body, body?.versao_base);
    if (r.erro) return res.status(r.erro).json({ message: 'Caixa não encontrado.' });
    const atual = await ler(caixaId);
    if (r.conflito) return res.status(409).json({ message: 'A venda deste caixa foi alterada em outro lugar.', ...resposta(atual) });
    return res.json(resposta(atual));
};

// ---------- PDV de computador (token do caixa) ----------
const caixaDoToken = async (req) => {
    const token = req.headers['x-token-caixa'] || req.query.token;
    if (!token) return null;
    return prisma.pdv_caixas.findFirst({ where: { token_conexao: String(token), ativo: true } });
};

export const obterVendaAbertaCaixa = async (req, res) => {
    try {
        const caixa = await caixaDoToken(req);
        if (!caixa) return res.status(401).json({ message: 'Token de caixa inválido.' });
        const v = await ler(caixa.id);
        return res.json(resposta(v && String(v.tenant_id) === String(caixa.tenant_id) ? v : null));
    } catch (e) {
        console.error('[Venda aberta] caixa obter:', e.message);
        return res.status(500).json({ message: 'Não foi possível ler a venda aberta.' });
    }
};

export const salvarVendaAbertaCaixa = async (req, res) => {
    try {
        const caixa = await caixaDoToken(req);
        if (!caixa) return res.status(401).json({ message: 'Token de caixa inválido.' });
        return await responderGravacao(res, caixa.tenant_id, caixa.id, 'EXE', req.body || {});
    } catch (e) {
        console.error('[Venda aberta] caixa salvar:', e.message);
        return res.status(500).json({ message: 'Não foi possível guardar a venda aberta.' });
    }
};

// ---------- PDV web (usuário logado) ----------
const caixaDaLoja = async (req) => {
    const id = String(req.params.caixaId || '');
    if (!id || !req.tenantId) return null;
    return prisma.pdv_caixas.findFirst({ where: { id, tenant_id: String(req.tenantId), ativo: true } });
};

export const obterVendaAbertaWeb = async (req, res) => {
    try {
        const caixa = await caixaDaLoja(req);
        if (!caixa) return res.status(404).json({ message: 'Caixa não encontrado.' });
        const v = await ler(caixa.id);
        return res.json(resposta(v && String(v.tenant_id) === String(caixa.tenant_id) ? v : null));
    } catch (e) {
        console.error('[Venda aberta] web obter:', e.message);
        return res.status(500).json({ message: 'Não foi possível ler a venda aberta.' });
    }
};

export const salvarVendaAbertaWeb = async (req, res) => {
    try {
        const caixa = await caixaDaLoja(req);
        if (!caixa) return res.status(404).json({ message: 'Caixa não encontrado.' });
        return await responderGravacao(res, caixa.tenant_id, caixa.id, 'WEB', req.body || {});
    } catch (e) {
        console.error('[Venda aberta] web salvar:', e.message);
        return res.status(500).json({ message: 'Não foi possível guardar a venda aberta.' });
    }
};
