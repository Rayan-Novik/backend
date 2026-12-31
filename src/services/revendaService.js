import axios from 'axios';
import crypto from 'node:crypto';
import sharedPrisma from '../config/prisma.js';
import { MODULOS_PLANO, TENANT_MASTER, limparCacheModulos, normalizarModulos } from './planoModulosService.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

// ============================================================================
// REVENDA
// O revendedor cobra a loja quanto quiser. A Azun manda UMA fatura por mês
// para o revendedor, somando o repasse de cada loja dele:
//   repasse da loja = preço de repasse do plano (com desconto por volume),
//                     nunca abaixo do valor mínimo
//                   + adicionais (módulo avulso, caixa extra, usuário extra)
// Primeiro mês de uma loja nova é grátis (teste).
// ============================================================================

const CHAVE_REGRAS = 'REVENDA_REGRAS';

export const REGRAS_PADRAO = {
    valor_minimo: 50,
    adicionais: { modulo: 15, caixa_extra: 10, usuario_extra: 5 },
    precos_modulo: {},                                   // preço próprio por módulo (ex.: { "FISCAL": 20 })
    faixas: [{ min_lojas: 10, desconto: 10 }, { min_lojas: 30, desconto: 20 }],
    dias_aviso: 5,
    dias_bloqueio: 10,
    primeiro_mes_gratis: true,
    // Plano montado pelo revendedor: base (valor mínimo) já inclui estes módulos e limites
    base_modulos: ['PDV', 'AUTOATENDIMENTO'],
    base_caixas: 1,
    base_usuarios: 3,
};

const num = (v, padrao = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : padrao;
};
const dinheiro = (v) => Math.round(num(v) * 100) / 100;

// ---------------------------------------------------------------- regras
export const limparRegras = (entrada = {}) => {
    const r = { ...REGRAS_PADRAO, ...entrada };
    const adicionais = { ...REGRAS_PADRAO.adicionais, ...(entrada.adicionais || {}) };
    const precos_modulo = {};
    Object.entries(entrada.precos_modulo || {}).forEach(([m, v]) => {
        if (MODULOS_PLANO.includes(m) && v !== '' && v !== null && num(v, -1) >= 0) precos_modulo[m] = dinheiro(v);
    });
    const faixas = (Array.isArray(r.faixas) ? r.faixas : [])
        .map(f => ({ min_lojas: Math.max(1, Math.floor(num(f.min_lojas))), desconto: Math.min(90, Math.max(0, num(f.desconto))) }))
        .filter(f => f.min_lojas > 0 && f.desconto > 0)
        .sort((a, b) => a.min_lojas - b.min_lojas)
        .slice(0, 10);
    return {
        valor_minimo: Math.max(0, dinheiro(r.valor_minimo)),
        adicionais: {
            modulo: Math.max(0, dinheiro(adicionais.modulo)),
            caixa_extra: Math.max(0, dinheiro(adicionais.caixa_extra)),
            usuario_extra: Math.max(0, dinheiro(adicionais.usuario_extra)),
        },
        precos_modulo,
        faixas,
        dias_aviso: Math.max(0, Math.floor(num(r.dias_aviso, 5))),
        dias_bloqueio: Math.max(1, Math.floor(num(r.dias_bloqueio, 10))),
        primeiro_mes_gratis: r.primeiro_mes_gratis !== false,
        base_modulos: normalizarModulos(Array.isArray(r.base_modulos) ? r.base_modulos : REGRAS_PADRAO.base_modulos) || [],
        base_caixas: Math.max(0, Math.floor(num(r.base_caixas, 1))),
        base_usuarios: Math.max(0, Math.floor(num(r.base_usuarios, 3))),
    };
};

export const lerRegras = async () => {
    const linha = await prisma.configuracoes.findUnique({
        where: { chave_id_tenant: { chave: CHAVE_REGRAS, id_tenant: TENANT_MASTER } }
    });
    if (!linha) return limparRegras({});
    try { return limparRegras(JSON.parse(linha.valor)); } catch { return limparRegras({}); }
};

export const salvarRegras = async (entrada) => {
    const regras = limparRegras(entrada);
    const valor = JSON.stringify(regras);
    await prisma.configuracoes.upsert({
        where: { chave_id_tenant: { chave: CHAVE_REGRAS, id_tenant: TENANT_MASTER } },
        update: { valor },
        create: { chave: CHAVE_REGRAS, id_tenant: TENANT_MASTER, valor }
    });
    return regras;
};

// ---------------------------------------------------------------- adicionais da loja
export const limparAdicionais = (entrada) => {
    let a = entrada;
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
    a = a || {};
    return {
        modulos: normalizarModulos(a.modulos) || [],
        caixas_extra: Math.min(99, Math.max(0, Math.floor(num(a.caixas_extra)))),
        usuarios_extra: Math.min(999, Math.max(0, Math.floor(num(a.usuarios_extra)))),
    };
};

// ---------------------------------------------------------------- competência
export const competenciaAtual = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
export const competenciaValida = (c) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(c || ''));

const vencimentoDa = (competencia, dia) => {
    const [ano, mes] = competencia.split('-').map(Number);
    const d = Math.min(28, Math.max(1, Math.floor(num(dia, 10))));
    return new Date(Date.UTC(ano, mes - 1, d, 12));
};

const lojaNovaNoMes = (loja, competencia) => {
    if (!loja.criado_em) return false;
    const c = new Date(loja.criado_em);
    return `${c.getFullYear()}-${String(c.getMonth() + 1).padStart(2, '0')}` === competencia;
};

const descontoPorVolume = (regras, qtdLojas) => {
    let d = 0;
    regras.faixas.forEach(f => { if (qtdLojas >= f.min_lojas) d = f.desconto; });
    return d;
};

// ---------------------------------------------------------------- cálculo
export const precoModulo = (regras, m) => regras.precos_modulo[m] ?? regras.adicionais.modulo;

// Quanto custa ao revendedor, por mês, uma loja num plano montado por ele (sem desconto)
export const custoPlanoRevenda = (plano, regras) => {
    const modulos = (normalizarModulos(plano?.modulos) || []).filter(m => !regras.base_modulos.includes(m));
    const caixas = Math.max(0, num(plano?.limite_caixas, 1) - regras.base_caixas);
    const usuarios = Math.max(0, num(plano?.limite_usuarios, 3) - regras.base_usuarios);
    const itens = [
        ...modulos.map(m => ({ tipo: 'MODULO', codigo: m, qtd: 1, unitario: precoModulo(regras, m), total: precoModulo(regras, m) })),
        ...(caixas ? [{ tipo: 'CAIXA_EXTRA', qtd: caixas, unitario: regras.adicionais.caixa_extra, total: dinheiro(caixas * regras.adicionais.caixa_extra) }] : []),
        ...(usuarios ? [{ tipo: 'USUARIO_EXTRA', qtd: usuarios, unitario: regras.adicionais.usuario_extra, total: dinheiro(usuarios * regras.adicionais.usuario_extra) }] : []),
    ];
    return { base: regras.valor_minimo, itens, total: dinheiro(regras.valor_minimo + itens.reduce((t, i) => t + i.total, 0)) };
};
const planosPorNome = async () => {
    const planos = await prisma.$queryRawUnsafe('SELECT id, nome, preco_mensal, preco_repasse, limite_caixas, limite_usuarios, limite_produtos, modulos FROM `Planos`');
    const mapa = {};
    planos.forEach(p => { mapa[String(p.nome).toLowerCase()] = p; });
    return mapa;
};

// Uma linha da fatura: quanto a Azun cobra do revendedor por esta loja
export const calcularLoja = ({ loja, plano, planoRevenda, regras, desconto, competencia }) => {
    const adicionais = limparAdicionais(loja.revenda_adicionais);
    const gratis = regras.primeiro_mes_gratis && lojaNovaNoMes(loja, competencia);

    // Plano montado pelo revendedor: base + módulos e limites além da base. Senão, repasse do plano Azun.
    const custoRevenda = planoRevenda ? custoPlanoRevenda(planoRevenda, regras) : null;
    const repasseCheio = custoRevenda ? custoRevenda.total
        : (plano && plano.preco_repasse !== null && plano.preco_repasse !== undefined ? num(plano.preco_repasse) : regras.valor_minimo);
    const repassePlano = dinheiro(Math.max(regras.valor_minimo, repasseCheio * (1 - desconto / 100)));
    const jaNoPlano = custoRevenda ? (normalizarModulos(planoRevenda.modulos) || []) : [];

    const itens = [];
    adicionais.modulos.filter(m => !jaNoPlano.includes(m)).forEach(m => {
        const unit = precoModulo(regras, m);
        itens.push({ tipo: 'MODULO', codigo: m, qtd: 1, unitario: unit, total: unit });
    });
    if (adicionais.caixas_extra) itens.push({ tipo: 'CAIXA_EXTRA', qtd: adicionais.caixas_extra, unitario: regras.adicionais.caixa_extra, total: dinheiro(adicionais.caixas_extra * regras.adicionais.caixa_extra) });
    if (adicionais.usuarios_extra) itens.push({ tipo: 'USUARIO_EXTRA', qtd: adicionais.usuarios_extra, unitario: regras.adicionais.usuario_extra, total: dinheiro(adicionais.usuarios_extra * regras.adicionais.usuario_extra) });

    const totalAdicionais = dinheiro(itens.reduce((s, i) => s + i.total, 0));
    return {
        id_loja: loja.id,
        loja: loja.nome_fantasia,
        plano: planoRevenda ? planoRevenda.nome : (loja.plano || null),
        plano_revenda: !!planoRevenda,
        detalhe_plano: custoRevenda ? custoRevenda.itens : null,
        preco_cliente: loja.revenda_preco_cliente !== null && loja.revenda_preco_cliente !== undefined ? num(loja.revenda_preco_cliente) : null,
        repasse_cheio: dinheiro(repasseCheio),
        desconto,
        repasse_plano: repassePlano,
        adicionais: itens,
        total_adicionais: totalAdicionais,
        primeiro_mes_gratis: gratis,
        total: gratis ? 0 : dinheiro(repassePlano + totalAdicionais),
    };
};

const lojasDoRevendedor = (idRevendedor) => prisma.tenants.findMany({
    where: { id_revendedor: Number(idRevendedor), ativo: true, deletado_em: null, id: { not: TENANT_MASTER } },
    select: { id: true, nome_fantasia: true, slug: true, plano: true, criado_em: true, revenda_preco_cliente: true, revenda_adicionais: true, status_assinatura: true, revenda_plano: true },
    orderBy: { nome_fantasia: 'asc' }
});

// Prévia do mês de um revendedor (não grava nada)
export const previaRevendedor = async (idRevendedor, competencia = competenciaAtual(), cache = {}) => {
    const regras = cache.regras || await lerRegras();
    const planos = cache.planos || await planosPorNome();
    const lojas = await lojasDoRevendedor(idRevendedor);
    const desconto = descontoPorVolume(regras, lojas.length);
    const linhas = lojas.map(loja => calcularLoja({ loja, plano: planos[String(loja.plano || '').toLowerCase()], planoRevenda: loja.revenda_plano, regras, desconto, competencia }));
    return {
        competencia,
        qtd_lojas: lojas.length,
        desconto,
        linhas,
        total: dinheiro(linhas.reduce((s, l) => s + l.total, 0)),
    };
};

// ---------------------------------------------------------------- faturas
export const gerarFatura = async (idRevendedor, competencia = competenciaAtual()) => {
    const revendedor = await prisma.revendedores.findUnique({ where: { id: Number(idRevendedor) } });
    if (!revendedor) throw new Error('Revendedor não encontrado.');
    const existente = await prisma.revenda_faturas.findUnique({
        where: { id_revendedor_competencia: { id_revendedor: revendedor.id, competencia } }
    });
    if (existente && existente.status === 'PAGO') return { fatura: existente, mudou: false, motivo: 'já paga' };

    const regras = await lerRegras();
    const previa = await previaRevendedor(revendedor.id, competencia, { regras });
    if (previa.qtd_lojas === 0) return { fatura: existente, mudou: false, motivo: 'sem lojas' };

    // Vencimento: o dia combinado do mês. Se esse dia já passou quando a fatura nasce
    // (gerada à mão no fim do mês), dá ao menos alguns dias para pagar antes de contar atraso.
    let vencimento = existente?.vencimento || vencimentoDa(competencia, revendedor.dia_vencimento);
    if (!existente) {
        const minimo = new Date();
        minimo.setUTCHours(12, 0, 0, 0);
        minimo.setUTCDate(minimo.getUTCDate() + Math.max(5, regras.dias_aviso));
        if (vencimento < minimo) vencimento = minimo;
    }

    const dados = {
        valor: previa.total,
        vencimento,
        itens: { desconto: previa.desconto, qtd_lojas: previa.qtd_lojas, linhas: previa.linhas },
        status: previa.total > 0 ? 'PENDENTE' : 'PAGO',
        pago_em: previa.total > 0 ? null : new Date(),
    };
    // Valor mudou: o Pix antigo deixa de valer
    if (existente && num(existente.valor) !== previa.total) Object.assign(dados, { external_id: null, pix_copia_cola: null, url_pagamento: null });

    const fatura = existente
        ? await prisma.revenda_faturas.update({ where: { id: existente.id }, data: dados })
        : await prisma.revenda_faturas.create({ data: { id_revendedor: revendedor.id, competencia, ...dados } });
    return { fatura, mudou: true };
};

export const gerarFaturasDoMes = async (competencia = competenciaAtual()) => {
    const revendedores = await prisma.revendedores.findMany({ where: { ativo: true }, select: { id: true, nome: true } });
    const resultado = [];
    for (const r of revendedores) {
        try {
            const { fatura, mudou, motivo } = await gerarFatura(r.id, competencia);
            resultado.push({ id_revendedor: r.id, nome: r.nome, id_fatura: fatura?.id || null, valor: fatura ? num(fatura.valor) : 0, mudou, motivo: motivo || null });
        } catch (e) {
            resultado.push({ id_revendedor: r.id, nome: r.nome, erro: e.message });
        }
    }
    return resultado;
};

// Pix ou boleto no Mercado Pago (mesma conta da cobrança das lojas)
export const cobrarNoMercadoPago = async (idFatura, metodo = 'PIX') => {
    const token = process.env.MP_ACCESS_TOKEN_SAAS;
    if (!token) throw Object.assign(new Error('Access Token do Mercado Pago não configurado no servidor.'), { status: 400 });

    const fatura = await prisma.revenda_faturas.findUnique({ where: { id: Number(idFatura) }, include: { revendedor: true } });
    if (!fatura) throw Object.assign(new Error('Fatura não encontrada.'), { status: 404 });
    if (fatura.status !== 'PENDENTE') throw Object.assign(new Error('Esta fatura não está pendente.'), { status: 400 });
    if (fatura.pix_copia_cola && metodo === 'PIX') return fatura;

    const r = fatura.revendedor;
    const doc = String(r.documento || '').replace(/\D/g, '') || '00000000000';
    const venc = new Date(Math.max(Date.now() + 24 * 3600 * 1000, new Date(fatura.vencimento).getTime() + 12 * 3600 * 1000));
    const { data: pagamento } = await axios.post('https://api.mercadopago.com/v1/payments', {
        transaction_amount: num(fatura.valor),
        description: `Azun revenda ${fatura.competencia} - ${r.nome}`,
        payment_method_id: metodo === 'BOLETO' ? 'bolbradesco' : 'pix',
        date_of_expiration: venc.toISOString(),
        external_reference: `revenda:${fatura.id}`,
        payer: {
            email: r.email || 'revenda@azun.com.br',
            first_name: r.nome,
            identification: { type: doc.length > 11 ? 'CNPJ' : 'CPF', number: doc }
        }
    }, { headers: { Authorization: `Bearer ${token}`, 'X-Idempotency-Key': crypto.randomUUID() } });

    const pix = pagamento.point_of_interaction?.transaction_data;
    return prisma.revenda_faturas.update({
        where: { id: fatura.id },
        data: {
            external_id: String(pagamento.id),
            pix_copia_cola: pagamento.payment_method_id === 'pix' ? pix?.qr_code || null : null,
            url_pagamento: pagamento.payment_method_id === 'pix' ? pix?.ticket_url || null : pagamento.transaction_details?.external_resource_url || null,
        }
    });
};

export const marcarFaturaPaga = async (idFatura) => {
    const fatura = await prisma.revenda_faturas.update({
        where: { id: Number(idFatura) },
        data: { status: 'PAGO', pago_em: new Date() }
    });
    await verificarAtrasos(fatura.id_revendedor);
    return fatura;
};

// Webhook do Mercado Pago: true se o pagamento era de uma fatura de revenda
export const pagamentoAprovadoRevenda = async (externalId) => {
    const fatura = await prisma.revenda_faturas.findUnique({ where: { external_id: String(externalId) } });
    if (!fatura) return false;
    if (fatura.status !== 'PAGO') {
        await marcarFaturaPaga(fatura.id);
        console.log(`✅ [Revenda] Fatura ${fatura.competencia} do revendedor ${fatura.id_revendedor} paga.`);
    }
    return true;
};

// Bloqueia o revendedor com fatura atrasada além do prazo; libera quando não há mais atraso
export const verificarAtrasos = async (idRevendedor = null) => {
    const regras = await lerRegras();
    const limite = new Date();
    limite.setDate(limite.getDate() - regras.dias_bloqueio);
    const revendedores = await prisma.revendedores.findMany({
        where: idRevendedor ? { id: Number(idRevendedor) } : {},
        select: { id: true, bloqueado: true }
    });
    const mudaram = [];
    for (const r of revendedores) {
        const atrasada = await prisma.revenda_faturas.count({
            where: { id_revendedor: r.id, status: 'PENDENTE', vencimento: { lt: limite } }
        });
        const bloquear = atrasada > 0;
        if (bloquear !== r.bloqueado) {
            await prisma.revendedores.update({ where: { id: r.id }, data: { bloqueado: bloquear } });
            mudaram.push({ id: r.id, bloqueado: bloquear });
        }
    }
    if (mudaram.length) limparCacheModulos();
    return mudaram;
};

// Situação de uma fatura para a tela: em dia, vence logo, atrasada, bloqueia em X dias
export const situacaoFatura = (fatura, regras) => {
    if (!fatura) return null;
    if (fatura.status === 'PAGO') return { codigo: 'PAGA', texto: 'Paga' };
    if (fatura.status === 'CANCELADA') return { codigo: 'CANCELADA', texto: 'Cancelada' };
    // O vencimento é uma data (sem hora): compara dia com dia, sem fuso
    const agora = new Date();
    const hoje = Date.UTC(agora.getFullYear(), agora.getMonth(), agora.getDate());
    const v = new Date(fatura.vencimento);
    const venc = Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate());
    const dias = Math.round((venc - hoje) / 86400000);
    if (dias >= 0) return { codigo: dias <= regras.dias_aviso ? 'VENCE_LOGO' : 'ABERTA', texto: dias === 0 ? 'Vence hoje' : `Vence em ${dias} dia(s)` };
    const atraso = -dias;
    const faltam = regras.dias_bloqueio - atraso;
    return faltam > 0
        ? { codigo: 'ATRASADA', texto: `Atrasada há ${atraso} dia(s) · bloqueia em ${faltam}` }
        : { codigo: 'BLOQUEIO', texto: `Atrasada há ${atraso} dia(s) · lojas bloqueadas` };
};

// Caixas e usuários extras somam ao limite da loja. Ajusta só a diferença,
// para não apagar um limite que a Azun mudou à mão.
export const aplicarLimitesDaLoja = async (idLoja, antes, depois) => {
    const a = limparAdicionais(antes);
    const d = limparAdicionais(depois);
    const difCaixas = d.caixas_extra - a.caixas_extra;
    const difUsuarios = d.usuarios_extra - a.usuarios_extra;
    if (!difCaixas && !difUsuarios) return;
    const loja = await prisma.tenants.findUnique({ where: { id: Number(idLoja) }, select: { limite_caixas: true, limite_usuarios: true } });
    if (!loja) return;
    await prisma.tenants.update({
        where: { id: Number(idLoja) },
        data: {
            limite_caixas: Math.max(1, num(loja.limite_caixas, 1) + difCaixas),
            limite_usuarios: Math.max(1, num(loja.limite_usuarios, 1) + difUsuarios),
        }
    });
};

// Plano do revendedor define os limites da loja (mais os extras avulsos)
export const aplicarPlanoRevendaNaLoja = async (idLoja) => {
    const loja = await prisma.tenants.findUnique({ where: { id: Number(idLoja) }, select: { plano: true, revenda_adicionais: true, revenda_plano: true } });
    if (!loja) return;
    const a = limparAdicionais(loja.revenda_adicionais);
    let base;
    if (loja.revenda_plano) {
        base = { caixas: loja.revenda_plano.limite_caixas, usuarios: loja.revenda_plano.limite_usuarios, produtos: loja.revenda_plano.limite_produtos };
    } else {
        const planos = await planosPorNome();
        const p = planos[String(loja.plano || '').toLowerCase()];
        if (!p) return;
        base = { caixas: num(p.limite_caixas, 1), usuarios: num(p.limite_usuarios, 1), produtos: p.limite_produtos ? num(p.limite_produtos, 0) : null };
    }
    await prisma.tenants.update({
        where: { id: Number(idLoja) },
        data: {
            limite_caixas: Math.max(1, base.caixas + a.caixas_extra),
            limite_usuarios: Math.max(1, base.usuarios + a.usuarios_extra),
            ...(base.produtos ? { limite_produtos: base.produtos } : {}),
        }
    });
};
