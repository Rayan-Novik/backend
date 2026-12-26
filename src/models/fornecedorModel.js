import prisma from '../config/prisma.js';

const soDigitos = (v) => String(v || '').replace(/\D/g, '');
const texto = (v, max) => {
    if (v === undefined) return undefined;
    const t = String(v ?? '').trim();
    return t ? t.slice(0, max) : null;
};

// Campos que a tela pode gravar (o resto é ignorado)
const montarDados = (data) => ({
    nome_loja: texto(data.nome_loja, 255) ?? undefined,
    documento: data.documento !== undefined ? (soDigitos(data.documento) || null) : undefined,
    contato_whats: data.contato_whats !== undefined ? (soDigitos(data.contato_whats).slice(0, 20) || null) : undefined,
    email: texto(data.email, 100),
    responsavel: texto(data.responsavel, 100),
    endereco: texto(data.endereco, 255),
    inscricao_estadual: data.inscricao_estadual !== undefined
        ? (/^isento$/i.test(String(data.inscricao_estadual).trim()) ? 'ISENTO' : (soDigitos(data.inscricao_estadual).slice(0, 20) || null))
        : undefined,
    uf: data.uf !== undefined ? (String(data.uf || '').trim().toUpperCase().slice(0, 2) || null) : undefined,
    cidade: texto(data.cidade, 100),
    cep: data.cep !== undefined ? (soDigitos(data.cep).slice(0, 8) || null) : undefined,
    status: texto(data.status, 20) ?? undefined,
    reputacao: data.reputacao !== undefined && data.reputacao !== '' ? parseFloat(data.reputacao) : undefined,
    prazo_medio: data.prazo_medio !== undefined ? (data.prazo_medio === '' || data.prazo_medio === null ? null : parseInt(data.prazo_medio, 10)) : undefined,
});

const Fornecedor = {
    create: async (data, id_tenant) => {
        const dados = montarDados(data);
        return prisma.fornecedores.create({
            data: { ...dados, status: dados.status || 'Ativo', reputacao: dados.reputacao ?? 0, id_tenant },
        });
    },

    findAll: async (id_tenant) => {
        return prisma.fornecedores.findMany({
            where: { id_tenant },
            orderBy: { nome_loja: 'asc' },
            include: {
                _count: { select: { produtos: true, notas_fiscais: true } },
            },
        });
    },

    findById: async (id, id_tenant) => {
        return prisma.fornecedores.findFirst({ where: { id_fornecedor: id, id_tenant } });
    },

    // Outro fornecedor da mesma loja com o mesmo CPF/CNPJ
    findDuplicado: async (documento, id_tenant, ignorarId = null) => {
        const doc = soDigitos(documento);
        if (!doc) return null;
        return prisma.fornecedores.findFirst({
            where: { id_tenant, documento: doc, ...(ignorarId ? { NOT: { id_fornecedor: ignorarId } } : {}) },
            select: { id_fornecedor: true, nome_loja: true },
        });
    },

    update: async (id, data, id_tenant) => {
        return prisma.fornecedores.updateMany({
            where: { id_fornecedor: id, id_tenant },
            data: montarDados(data),
        });
    },

    // Notas de compra (XML importado) deste fornecedor
    notas: async (id, id_tenant) => {
        const notas = await prisma.notas_fiscais.findMany({
            where: { id_fornecedor: id, id_tenant, tipo_operacao: 'ENTRADA' },
            orderBy: { data_emissao: 'desc' },
            select: {
                id_nota: true, numero_nota: true, serie: true, chave_acesso: true, status: true,
                valor_total: true, data_emissao: true, protocolo_sefaz: true,
                _count: { select: { itens: true } },
            },
        });
        const total = notas.reduce((s, n) => s + Number(n.valor_total || 0), 0);
        return { notas, total_comprado: total, quantidade: notas.length };
    },

    remove: async (id, id_tenant) => {
        return prisma.fornecedores.deleteMany({ where: { id_fornecedor: id, id_tenant } });
    },
};

export default Fornecedor;
