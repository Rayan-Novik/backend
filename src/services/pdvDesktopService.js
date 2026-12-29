// =============================================================================
// Vendas do PDV de computador (instaladores fiscal e não fiscal)
// - cliente da venda (escolhido no caixa ou achado pelo CPF da nota)
// - sessão de caixa do próprio terminal
// - contas a receber seguindo a regra de cada finalizadora
// =============================================================================
import prisma from '../config/prisma.js';
import { encrypt } from '../utils/crypto.js';
import { gerarRecebivelDePedido } from './financialService.js';
import crediario from './crediarioService.js';

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

// Cliente da venda: id escolhido no caixa (se for desta loja) → CPF/CNPJ da nota → Consumidor Final
export const resolverClienteVenda = async (id_tenant, venda, consumidorPadrao) => {
    const id = Number(venda?.cliente_id);
    if (id > 0) {
        const u = await prisma.usuarios.findFirst({ where: { id_usuario: id, id_tenant }, select: { id_usuario: true } });
        if (u) return u.id_usuario;
    }
    const doc = String(venda?.cpf_nota || '').replace(/\D/g, '');
    if (doc.length === 11 || doc.length === 14) {
        const u = await prisma.usuarios.findFirst({
            where: { id_tenant, cpf_criptografado: encrypt(doc), NOT: { email: { endsWith: '@pdv.padrao' } } },
            select: { id_usuario: true }
        });
        if (u) return u.id_usuario;
    }
    return consumidorPadrao.id_usuario;
};

// Sessão aberta deste terminal (marcada com CAIXA_ID na abertura).
// Sessões antigas sem a marca continuam valendo, como antes.
export const acharSessaoTerminal = async (id_tenant, caixa) => {
    if (caixa?.id) {
        const minha = await prisma.caixa_pdv.findFirst({
            where: { id_tenant, status: 'ABERTO', observacoes: { contains: `|CAIXA_ID:${caixa.id}` } },
            orderBy: { data_abertura: 'desc' }
        });
        if (minha) return minha;
    }
    return prisma.caixa_pdv.findFirst({
        where: { id_tenant, status: 'ABERTO', NOT: { observacoes: { contains: '|CAIXA_ID:' } } },
        orderBy: { data_abertura: 'desc' }
    });
};

// Contas a receber da venda, pela regra de cada finalizadora usada
export const lancarFinanceiroVenda = async (pedido, id_tenant, venda) => {
    const pags = (Array.isArray(venda?.pagamentos) ? venda.pagamentos : [])
        .filter(p => Number(p.valor) > 0)
        .map(p => ({ forma_pagamento_id: p.forma_pagamento_id, descricao: p.descricao, codigo_sefaz: p.codigo_sefaz, valor: Number(p.valor) }));
    // Crediário só com cliente de verdade: o caixa confere antes, aqui fica o aviso se algo escapar
    if (pags.length) {
        const fins = await crediario.finalizadorasCrediario(id_tenant);
        const usaCrediario = pags.some(p => fins.some(f => f.id === p.forma_pagamento_id));
        if (usaCrediario) {
            const u = await prisma.usuarios.findFirst({ where: { id_usuario: pedido.id_usuario }, select: { email: true } });
            if (!u || crediario.ehConsumidorPadrao(u)) {
                console.warn(`[SYNC DESKTOP] ⚠️ Venda #${pedido.id_pedido} no crediário SEM cliente. A parcela ficou no Consumidor Final; ajuste no painel.`);
            }
        }
    }
    return gerarRecebivelDePedido(pedido, id_tenant, pags.length ? pags : null);
};

export default { resolverClienteVenda, acharSessaoTerminal, lancarFinanceiroVenda };
