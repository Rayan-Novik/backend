import Fornecedor from '../models/fornecedorModel.js';
import prisma from '../config/prisma.js';
import { cnpjValido, cpfValido } from '../modules/fiscal/entrada/entradaXml.js';

const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];

const tenantDe = (req) => {
    const t = Number(req.tenantId ?? req.user?.id_tenant);
    return Number.isInteger(t) && t > 0 ? t : null;
};

// Confere os dados antes de gravar. Devolve a mensagem de erro ou null.
const validar = async (body, tenantId, idAtual = null) => {
    if (body.nome_loja !== undefined && !String(body.nome_loja || '').trim()) return 'Informe o nome do fornecedor.';
    if (body.documento !== undefined) {
        const doc = String(body.documento || '').replace(/\D/g, '');
        if (doc) {
            if (doc.length === 14 && !cnpjValido(doc)) return 'CNPJ inválido. Confira os números.';
            if (doc.length === 11 && !cpfValido(doc)) return 'CPF inválido. Confira os números.';
            if (doc.length !== 11 && doc.length !== 14) return 'O documento precisa ser um CPF (11 dígitos) ou CNPJ (14 dígitos).';
            const dup = await Fornecedor.findDuplicado(doc, tenantId, idAtual);
            if (dup) return `Já existe um fornecedor com este documento: ${dup.nome_loja}.`;
        }
    }
    if (body.uf && !UFS.includes(String(body.uf).trim().toUpperCase())) return 'UF inválida.';
    if (body.cep && String(body.cep).replace(/\D/g, '').length !== 8) return 'CEP precisa ter 8 números.';
    return null;
};

export const createFornecedor = async (req, res) => {
    try {
        const tenantId = tenantDe(req);
        if (!tenantId) return res.status(400).json({ message: 'Loja não identificada.' });
        if (!String(req.body?.nome_loja || '').trim()) return res.status(400).json({ message: 'Informe o nome do fornecedor.' });
        const erro = await validar(req.body, tenantId);
        if (erro) return res.status(400).json({ message: erro });
        const fornecedor = await Fornecedor.create(req.body, tenantId);
        res.status(201).json(fornecedor);
    } catch (error) {
        console.error('Erro createFornecedor:', error.message);
        res.status(500).json({ message: 'Erro ao criar fornecedor no banco de dados.' });
    }
};

export const getAllFornecedores = async (req, res) => {
    try {
        const tenantId = tenantDe(req);
        if (!tenantId) return res.status(400).json({ message: 'Loja não identificada.' });
        res.json(await Fornecedor.findAll(tenantId));
    } catch (error) {
        console.error('Erro getAllFornecedores:', error.message);
        res.status(500).json({ message: 'Erro ao buscar fornecedores.' });
    }
};

export const getFornecedorById = async (req, res) => {
    try {
        const fornecedor = await Fornecedor.findById(Number(req.params.id), tenantDe(req));
        if (!fornecedor) return res.status(404).json({ message: 'Fornecedor não encontrado nesta loja.' });
        res.json(fornecedor);
    } catch (error) {
        console.error('Erro getFornecedorById:', error.message);
        res.status(500).json({ message: 'Erro ao buscar fornecedor.' });
    }
};

// GET /fornecedores/:id/notas — notas de compra lançadas deste fornecedor
export const getNotasFornecedor = async (req, res) => {
    try {
        const tenantId = tenantDe(req);
        const id = Number(req.params.id);
        const fornecedor = await Fornecedor.findById(id, tenantId);
        if (!fornecedor) return res.status(404).json({ message: 'Fornecedor não encontrado nesta loja.' });
        res.json(await Fornecedor.notas(id, tenantId));
    } catch (error) {
        console.error('Erro getNotasFornecedor:', error.message);
        res.status(500).json({ message: 'Erro ao buscar as notas do fornecedor.' });
    }
};

export const updateFornecedor = async (req, res) => {
    try {
        const tenantId = tenantDe(req);
        const id = Number(req.params.id);
        if (!Number.isInteger(id)) return res.status(400).json({ message: 'ID do fornecedor inválido.' });
        const existente = await Fornecedor.findById(id, tenantId);
        if (!existente) return res.status(404).json({ message: 'Fornecedor não encontrado nesta loja.' });
        // Documento sem mudança não é revalidado (cadastros antigos podem estar fora do padrão)
        const corpo = { ...req.body };
        if (String(corpo.documento ?? '').replace(/\D/g, '') === String(existente.documento || '')) delete corpo.documento;
        const erro = await validar(corpo, tenantId, id);
        if (erro) return res.status(400).json({ message: erro });
        await Fornecedor.update(id, req.body, tenantId);
        res.json(await Fornecedor.findById(id, tenantId));
    } catch (error) {
        console.error('Erro updateFornecedor:', error.message);
        res.status(500).json({ message: 'Erro ao atualizar dados do fornecedor.' });
    }
};

export const deleteFornecedor = async (req, res) => {
    try {
        const tenantId = tenantDe(req);
        const id = Number(req.params.id);
        const existente = await Fornecedor.findById(id, tenantId);
        if (!existente) return res.status(404).json({ message: 'Fornecedor não encontrado nesta loja.' });

        // Notas de compra são documento fiscal: o fornecedor não pode sumir delas
        const notas = await prisma.notas_fiscais.count({ where: { id_fornecedor: id, id_tenant: tenantId } });
        if (notas > 0) {
            return res.status(400).json({ message: `Este fornecedor tem ${notas} nota(s) de compra lançada(s) e não pode ser excluído. Mude o status para "Suspenso".` });
        }
        await Fornecedor.remove(id, tenantId);
        res.json({ message: 'Fornecedor removido com sucesso.' });
    } catch (error) {
        console.error('Erro deleteFornecedor:', error.message);
        if (error.code === 'P2003' || String(error.message).includes('Foreign key constraint')) {
            return res.status(400).json({
                message: 'Não é possível excluir este fornecedor pois existem produtos ou contas vinculados a ele. Mude o status para "Suspenso".',
            });
        }
        res.status(500).json({ message: 'Erro ao deletar fornecedor.' });
    }
};
