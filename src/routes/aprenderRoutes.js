import express from 'express';
import sharedPrisma from '../config/prisma.js';
import { protect } from '../middlewares/authMiddleware.js';

// ============================================================================
// APRENDA A AZUN: progresso de cada pessoa (aulas marcadas como aprendidas)
// Fica na tabela `configuracoes`, uma linha por pessoa da loja:
//   chave = APRENDER_PROGRESSO:DONO  ou  APRENDER_PROGRESSO:F<id do funcionário>
//   valor = {"feitas":["como-funciona",...],"funcao":"caixa","atualizado_em":"..."}
// ============================================================================

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)
const router = express.Router();

const LIMITE_AULAS = 500;
const ID_VALIDO = /^[a-z0-9-]{1,80}$/;

// Quem é a pessoa: o dono ou um funcionário (clientes e caixas não têm progresso)
const chaveDaPessoa = (user) => {
    if (!user || user.isCaixaToken || user.role === 'CLIENTE') return null;
    if (user.is_dono || user.id_usuario === 'DONO') return 'APRENDER_PROGRESSO:DONO';
    const id = Number(user.id_usuario);
    return id ? `APRENDER_PROGRESSO:F${id}` : null;
};

const limpar = (body) => {
    const feitas = Array.isArray(body?.feitas)
        ? [...new Set(body.feitas.map(String).filter(id => ID_VALIDO.test(id)))].slice(0, LIMITE_AULAS)
        : [];
    const funcao = typeof body?.funcao === 'string' && /^[a-z0-9-]{0,40}$/.test(body.funcao) ? body.funcao : '';
    return { feitas, funcao };
};

// GET: progresso salvo da pessoa logada (salvo: false = ainda não tem nada no servidor)
router.get('/progresso', protect, async (req, res) => {
    try {
        const chave = chaveDaPessoa(req.user);
        if (!chave) return res.status(403).json({ message: 'Progresso disponível só para a equipe da loja.' });
        const linha = await prisma.configuracoes.findUnique({
            where: { chave_id_tenant: { chave, id_tenant: Number(req.user.id_tenant) } }
        });
        if (!linha) return res.json({ salvo: false, feitas: [], funcao: '' });
        let dados = {};
        try { dados = JSON.parse(linha.valor); } catch { dados = {}; }
        res.json({ salvo: true, ...limpar(dados), atualizado_em: dados.atualizado_em || null });
    } catch (error) {
        console.error('Erro ao ler progresso do Aprenda a Azun:', error);
        res.status(500).json({ message: 'Erro ao buscar o seu progresso.' });
    }
});

// PUT: grava o progresso da pessoa logada
router.put('/progresso', protect, async (req, res) => {
    try {
        const chave = chaveDaPessoa(req.user);
        if (!chave) return res.status(403).json({ message: 'Progresso disponível só para a equipe da loja.' });
        const id_tenant = Number(req.user.id_tenant);
        const dados = { ...limpar(req.body), atualizado_em: new Date().toISOString() };
        const valor = JSON.stringify(dados);
        await prisma.configuracoes.upsert({
            where: { chave_id_tenant: { chave, id_tenant } },
            update: { valor },
            create: { chave, id_tenant, valor }
        });
        res.json({ salvo: true, ...dados });
    } catch (error) {
        console.error('Erro ao salvar progresso do Aprenda a Azun:', error);
        res.status(500).json({ message: 'Erro ao salvar o seu progresso.' });
    }
});

export default router;
