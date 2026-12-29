// =============================================================================
// Crediário: limite de compra a prazo por cliente
// -----------------------------------------------------------------------------
// - Uma finalizadora marcada como "crediário" (fin_crediario) só vende para
//   cliente cadastrado e dentro do limite disponível.
// - Usado = soma do que falta pagar nas contas a receber dessas finalizadoras.
// - Juros e multa por atraso são calculados para mostrar e sugerir na baixa;
//   nada é cobrado sozinho.
// =============================================================================
import prisma from '../config/prisma.js';
import { acharFinalizadora } from './financialService.js';

const EM_ABERTO = ['PENDENTE', 'PARCIALMENTE_PAGO', 'VENCIDO'];
const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const DIA = 86400000;

export class CrediarioError extends Error {
    constructor(message) { super(message); this.crediario = true; this.status = 400; }
}

// O Prisma do servidor precisa ter sido gerado com as tabelas do crediário
export const crediarioDisponivel = () => Boolean(prisma.crediario_config && prisma.crediario_clientes && prisma.crediario_historico);
export const MSG_PRISMA = 'O crediário precisa que o servidor seja atualizado: pare o backend, rode "npx prisma generate --schema=src/prisma/schema.prisma" e inicie de novo.';
let avisado = false;

export const ehConsumidorPadrao = (usuario) => /@pdv\.padrao$/i.test(String(usuario?.email || ''));

export const getConfig = async (id_tenant) => {
    const c = await prisma.crediario_config.findUnique({ where: { id_tenant: Number(id_tenant) } });
    return {
        limite_padrao: Number(c?.limite_padrao || 0),
        bloquear_atraso_dias: c?.bloquear_atraso_dias ?? null,
        juros_mes_percent: Number(c?.juros_mes_percent || 0),
        multa_percent: Number(c?.multa_percent || 0),
        carencia_dias: Number(c?.carencia_dias || 0)
    };
};

// Nunca derruba a venda: se o banco/Prisma ainda não tiver o crediário, nenhuma finalizadora é crediário
export const finalizadorasCrediario = async (id_tenant) => {
    if (!crediarioDisponivel()) {
        if (!avisado) { console.warn('[Crediário] ' + MSG_PRISMA); avisado = true; }
        return [];
    }
    try {
        return await prisma.fiscal_formas_pagamento.findMany({
            where: { tenant_id: String(id_tenant), fin_crediario: true },
            select: { id: true, descricao: true, fin_parcelas: true, fin_dias: true }
        });
    } catch (e) {
        if (!avisado) { console.warn('[Crediário] finalizadoras:', e.message); avisado = true; }
        return [];
    }
};

const inicioHoje = () => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); };

// Juros e multa de uma parcela atrasada, na data de hoje
export const valorAtualizado = (conta, config, hoje = inicioHoje()) => {
    const saldo = Number(conta.saldo_restante || 0);
    const venc = new Date(conta.data_vencimento);
    const diasAtraso = Math.max(0, Math.floor((hoje - venc) / DIA));
    if (diasAtraso <= (config.carencia_dias || 0) || saldo <= 0) {
        return { dias_atraso: diasAtraso, multa: 0, juros: 0, total: r2(saldo) };
    }
    const multa = r2(saldo * (config.multa_percent || 0) / 100);
    const juros = r2(saldo * (config.juros_mes_percent || 0) / 100 / 30 * diasAtraso);
    return { dias_atraso: diasAtraso, multa, juros, total: r2(saldo + multa + juros) };
};

// Situação de crédito de um cliente
export const resumoCliente = async (id_tenant, id_usuario, ctx = {}) => {
    id_tenant = Number(id_tenant); id_usuario = Number(id_usuario);
    const config = ctx.config || await getConfig(id_tenant);
    const fins = ctx.fins || await finalizadorasCrediario(id_tenant);
    const cad = ctx.cadastro !== undefined ? ctx.cadastro
        : await prisma.crediario_clientes.findUnique({ where: { id_tenant_id_usuario: { id_tenant, id_usuario } } });

    const abertas = fins.length ? await prisma.financeiro_contas_receber.findMany({
        where: { id_tenant, id_usuario, id_finalizadora: { in: fins.map(f => f.id) }, status: { in: EM_ABERTO } },
        select: { id: true, saldo_restante: true, data_vencimento: true }
    }) : [];
    const hoje = inicioHoje();
    const usado = r2(abertas.reduce((a, c) => a + Number(c.saldo_restante || 0), 0));
    const atrasadas = abertas.filter(c => new Date(c.data_vencimento) < hoje);
    const maiorAtraso = atrasadas.reduce((m, c) => Math.max(m, Math.floor((hoje - new Date(c.data_vencimento)) / DIA)), 0);
    const limite = cad ? Number(cad.limite || 0) : config.limite_padrao;

    return {
        id_usuario,
        cadastrado: Boolean(cad),
        limite: r2(limite),
        usado,
        disponivel: r2(Math.max(0, limite - usado)),
        bloqueado: Boolean(cad?.bloqueado),
        motivo_bloqueio: cad?.motivo_bloqueio || null,
        dia_vencimento: cad?.dia_vencimento ?? null,
        observacao: cad?.observacao || null,
        parcelas_abertas: abertas.length,
        parcelas_atrasadas: atrasadas.length,
        valor_atrasado: r2(atrasadas.reduce((a, c) => a + Number(c.saldo_restante || 0), 0)),
        maior_atraso_dias: maiorAtraso
    };
};

// Confere se o cliente pode comprar este valor no crediário. Lança CrediarioError com o motivo.
export const verificarCompra = async (id_tenant, id_usuario, valor) => {
    id_tenant = Number(id_tenant);
    valor = r2(valor);
    if (!id_usuario) throw new CrediarioError('Crediário: escolha o cliente da venda.');
    const usuario = await prisma.usuarios.findFirst({ where: { id_usuario: Number(id_usuario), id_tenant }, select: { id_usuario: true, email: true, nome_completo: true } });
    if (!usuario) throw new CrediarioError('Crediário: cliente não encontrado nesta loja.');
    if (ehConsumidorPadrao(usuario)) throw new CrediarioError('Crediário: escolha um cliente cadastrado (não dá para vender fiado para "Consumidor Final").');

    const config = await getConfig(id_tenant);
    const r = await resumoCliente(id_tenant, usuario.id_usuario, { config });
    const nome = usuario.nome_completo || 'O cliente';
    if (!r.cadastrado && r.limite <= 0) throw new CrediarioError(`Crediário: ${nome} não tem crediário liberado. Libere em Financeiro → Crediário.`);
    if (r.bloqueado) throw new CrediarioError(`Crediário: ${nome} está bloqueado${r.motivo_bloqueio ? ` (${r.motivo_bloqueio})` : ''}.`);
    if (config.bloquear_atraso_dias !== null && r.parcelas_atrasadas > 0 && r.maior_atraso_dias > config.bloquear_atraso_dias) {
        throw new CrediarioError(`Crediário: ${nome} tem parcela atrasada há ${r.maior_atraso_dias} dia(s). Receba o atraso antes de vender de novo.`);
    }
    if (valor > r.disponivel + 0.001) {
        throw new CrediarioError(`Crediário: limite insuficiente. ${nome} tem R$ ${r.disponivel.toFixed(2).replace('.', ',')} disponível e a compra é de R$ ${valor.toFixed(2).replace('.', ',')}.`);
    }
    return r;
};

// Quanto da venda vai para o crediário (0 se nenhuma forma usada é crediário)
export const valorNoCrediario = async (id_tenant, metodo, pagamentos, total) => {
    const fins = await finalizadorasCrediario(id_tenant);
    if (!fins.length) return 0;
    const lista = Array.isArray(pagamentos) && pagamentos.length > 1
        ? pagamentos.map(p => ({ metodo: p.descricao || p.metodo || p.forma, valor: Number(p.valor || 0) }))
        : [{ metodo, valor: Number(total || 0) }];
    let soma = 0;
    for (const p of lista) {
        const f = await acharFinalizadora(id_tenant, p.metodo);
        if (f && fins.some(x => x.id === f.id)) soma += p.valor;
    }
    return r2(Math.min(soma, Number(total || soma)));
};

// Vencimentos no dia fixo do cliente (ex.: todo dia 10)
export const vencimentosDiaFixo = (dia, parcelas, base = new Date()) => {
    const lista = [];
    let ano = base.getFullYear(), mes = base.getMonth();
    if (base.getDate() >= dia) mes += 1;
    for (let i = 0; i < parcelas; i++) {
        lista.push(new Date(Date.UTC(ano, mes + i, dia)));
    }
    return lista;
};

export default { crediarioDisponivel, MSG_PRISMA, getConfig, finalizadorasCrediario, valorAtualizado, resumoCliente, verificarCompra, valorNoCrediario, vencimentosDiaFixo, ehConsumidorPadrao, CrediarioError };
