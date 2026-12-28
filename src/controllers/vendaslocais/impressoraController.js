import sharedPrisma from '../../config/prisma.js';
import { generatePrintAgentToken, getPrintAgentStatus } from '../../services/printQueueService.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

// 🟢 0. CREDENCIAIS E STATUS DO SERVIÇO WINDOWS AzunImpressora (Pareamento automático 1-clique)
export const obterCredenciaisAgente = async (req, res, next) => {
    try {
        const id_tenant = req.tenantId;
        const token = generatePrintAgentToken(id_tenant);
        const status = getPrintAgentStatus(id_tenant);

        const tenant = await prisma.tenants.findUnique({
            where: { id_tenant: Number(id_tenant) },
            select: { nome_fantasia: true, razao_social: true, slug: true }
        }).catch(() => null);

        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
        const host = req.headers['x-forwarded-host'] || req.get('host');
        const apiUrl = host ? `${proto}://${host}/api` : 'https://backcore.azun.com.br/api';

        res.status(200).json({
            ok: true,
            id_tenant: Number(id_tenant),
            store_name: tenant?.nome_fantasia || tenant?.razao_social || tenant?.slug || `Loja #${id_tenant}`,
            api_url: apiUrl,
            token,
            ...status
        });
    } catch (error) {
        next(error);
    }
};

// 🟢 1. LISTAR TODAS AS IMPRESSORAS
export const listarImpressoras = async (req, res, next) => {
    try {
        const impressoras = await prisma.impressoras.findMany({
            where: { id_tenant: req.tenantId, ativo: true },
            orderBy: { id_impressora: 'asc' }
        });
        res.status(200).json(impressoras);
    } catch (error) {
        next(error);
    }
};

// 🟢 2. CADASTRAR NOVA IMPRESSORA
export const criarImpressora = async (req, res, next) => {
    try {
        const { nome, tipo_conexao, endereco_ip, largura_papel, is_padrao } = req.body;
        const id_tenant = req.tenantId;

        // Se a nova impressora for marcada como padrão, tira o padrão das outras
        if (is_padrao) {
            await prisma.impressoras.updateMany({
                where: { id_tenant, is_padrao: true },
                data: { is_padrao: false }
            });
        }

        const novaImpressora = await prisma.impressoras.create({
            data: {
                id_tenant,
                nome,
                tipo_conexao,
                endereco_ip: endereco_ip || null,
                largura_papel: Number(largura_papel) || 80,
                is_padrao: Boolean(is_padrao)
            }
        });

        res.status(201).json({ message: "Impressora cadastrada!", impressora: novaImpressora });
    } catch (error) {
        next(error);
    }
};

// 🟢 2.5. ATUALIZAR IMPRESSORA EXISTENTE (EDITAR NOME, IP, USB, LARGURA, PADRÃO)
export const atualizarImpressora = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { nome, tipo_conexao, endereco_ip, largura_papel, is_padrao } = req.body;
        const id_tenant = req.tenantId;

        const existente = await prisma.impressoras.findFirst({
            where: { id_impressora: Number(id), id_tenant }
        });
        if (!existente) {
            return res.status(404).json({ message: 'Impressora não encontrada.' });
        }

        if (is_padrao === true) {
            await prisma.impressoras.updateMany({
                where: { id_tenant, is_padrao: true },
                data: { is_padrao: false }
            });
        }

        const atualizada = await prisma.impressoras.update({
            where: { id_impressora: Number(id) },
            data: {
                ...(nome !== undefined && { nome: String(nome).trim() }),
                ...(tipo_conexao !== undefined && { tipo_conexao: String(tipo_conexao).toUpperCase() }),
                ...(endereco_ip !== undefined && { endereco_ip: endereco_ip ? String(endereco_ip).trim() : null }),
                ...(largura_papel !== undefined && { largura_papel: Number(largura_papel) || 80 }),
                ...(is_padrao !== undefined && { is_padrao: Boolean(is_padrao) })
            }
        });

        res.status(200).json({ message: "Impressora atualizada!", impressora: atualizada });
    } catch (error) {
        next(error);
    }
};

// 🟢 3. REMOVER IMPRESSORA
export const removerImpressora = async (req, res, next) => {
    try {
        const { id } = req.params;
        const id_tenant = req.tenantId;

        await prisma.categorias.updateMany({
            where: { id_tenant, id_impressora: Number(id) },
            data: { id_impressora: null }
        });

        await prisma.impressoras.deleteMany({
            where: { id_impressora: Number(id), id_tenant }
        });

        res.status(200).json({ message: "Impressora removida com sucesso!" });
    } catch (error) {
        next(error);
    }
};

// 🟢 4. ROTEAMENTO: VINCULAR CATEGORIA À IMPRESSORA
// (Essa rota será chamada quando você mudar o select na aba de "Regras")
export const vincularCategoriaImpressora = async (req, res, next) => {
    try {
        const { id_categoria } = req.params;
        const { id_impressora } = req.body; // Se vier vazio, é para "desvincular"
        const id_tenant = req.tenantId;

        await prisma.categorias.updateMany({
            where: { 
                id_categoria: Number(id_categoria),
                id_tenant // Segurança para não alterar categoria de outra loja
            },
            data: { 
                id_impressora: id_impressora ? Number(id_impressora) : null 
            }
        });

        res.status(200).json({ message: "Regra de roteamento atualizada!" });
    } catch (error) {
        next(error);
    }
};