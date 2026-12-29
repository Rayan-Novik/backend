import { Router } from 'express';
import prisma from '../../../config/prisma.js';
import { getTenantId } from '../shared/tenantHelper.js';
import { getAvailableStrategies } from '../../../services/paymentFactory.js';

export const formasPagamentoRouter = Router();

// =============================================================================
// Finalizadoras (formas de pagamento da loja)
// -----------------------------------------------------------------------------
// Cada finalizadora pode ser ligada a uma integração (ex.: Mercado Pago) e a um
// tipo de pagamento dela (ex.: PIX com QR Code). O vínculo é gravado em
// gateway_rules — a mesma tabela que o checkout do site e o PDV já usam —,
// então o site passa a cobrar por essa integração e a nota sai com esta
// finalizadora.
// =============================================================================

// Tipos de pagamento que uma integração pode fazer (nome simples para o lojista)
const TIPOS_INTEGRACAO = [
  { method: 'PIX', nome: 'PIX com QR Code', descricao: 'Gera o QR Code e o "copia e cola" na hora; o pedido é confirmado sozinho quando o cliente paga.', online: true },
  { method: 'CREDIT_CARD', nome: 'Cartão de crédito online', descricao: 'O cliente digita o cartão no site e o pagamento é aprovado na hora.', online: true },
  { method: 'DEBIT_CARD', nome: 'Cartão de débito online', descricao: 'Débito digitado no site.', online: true },
  { method: 'BOLETO', nome: 'Boleto', descricao: 'Gera o boleto; o pedido é confirmado quando o banco compensa.', online: true },
  { method: 'WALLET', nome: 'Carteira digital', descricao: 'O cliente paga pela conta dele na integração (ex.: saldo Mercado Pago).', online: true },
  { method: 'OFFLINE_CASH', nome: 'Dinheiro na entrega', descricao: 'O cliente paga em dinheiro ao receber.', online: false },
  { method: 'OFFLINE_CREDIT', nome: 'Crédito na maquininha (entrega)', descricao: 'O entregador leva a maquininha.', online: false },
  { method: 'OFFLINE_DEBIT', nome: 'Débito na maquininha (entrega)', descricao: 'O entregador leva a maquininha.', online: false },
  { method: 'OFFLINE_PIX', nome: 'PIX na maquininha (entrega)', descricao: 'PIX pela maquininha na hora da entrega.', online: false }
];

const NOMES_INTEGRACAO = {
  MERCADOPAGO: 'Mercado Pago', STRIPE: 'Stripe', ASAAS: 'Asaas',
  ABACATEPAY: 'AbacatePay', CIELO: 'Cielo', OFFLINE: 'Sem integração (pago na entrega)'
};
// Chave que precisa estar preenchida para a integração contar como conectada
const CHAVE_CONECTADA = {
  MERCADOPAGO: 'MERCADOPAGO_ACCESS_TOKEN', STRIPE: 'STRIPE_SECRET_KEY',
  ASAAS: 'ASAAS_API_KEY', ABACATEPAY: 'ABACATEPAY_API_KEY', CIELO: 'CIELO_MERCHANT_ID'
};

const integracoesConectadas = async (id_tenant) => {
  const cfg = await prisma.configuracoes.findMany({
    where: { id_tenant: Number(id_tenant), chave: { in: Object.values(CHAVE_CONECTADA) } },
    select: { chave: true, valor: true }
  });
  const preenchidas = new Set(cfg.filter(c => String(c.valor || '').trim()).map(c => c.chave));
  const conectadas = new Set(['OFFLINE']);
  for (const [prov, chave] of Object.entries(CHAVE_CONECTADA)) if (preenchidas.has(chave)) conectadas.add(prov);
  return conectadas;
};

// Integrações que sabem fazer cada tipo (vem do motor de pagamentos)
const integracoesPorTipo = () => {
  const estrategias = getAvailableStrategies(); // { PIX: [{value,label}], CREDITCARD: [...], OFFLINE_CASH: [...] }
  const mapa = {};
  for (const t of TIPOS_INTEGRACAO) {
    const lista = estrategias[t.method] || estrategias[t.method.replace(/_/g, '')] || [];
    mapa[t.method] = lista.map(o => o.value);
  }
  return mapa;
};

const nomeTipo = (method) => TIPOS_INTEGRACAO.find(t => t.method === method)?.nome || method;

// ---------------------------------------------------------------------------
// GET /fiscal/formas-pagamento — lista, com a integração de cada uma
// ---------------------------------------------------------------------------
formasPagamentoRouter.get('/', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const [formas, regras] = await Promise.all([
      prisma.fiscal_formas_pagamento.findMany({ where: { tenant_id: String(tenant_id) }, orderBy: { descricao: 'asc' } }),
      prisma.gateway_rules.findMany({ where: { id_tenant: Number(tenant_id), is_active: true, fiscal_payment_id: { not: null } } })
    ]);
    return res.json(formas.map(f => {
      const r = regras.find(x => x.fiscal_payment_id === f.id);
      return {
        ...f,
        integracao: r ? {
          provider: r.provider, method: r.method,
          nome_integracao: NOMES_INTEGRACAO[r.provider] || r.provider,
          nome_tipo: nomeTipo(r.method)
        } : null
      };
    }));
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// GET /fiscal/formas-pagamento/integracoes — opções para a tela
// ---------------------------------------------------------------------------
formasPagamentoRouter.get('/integracoes', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const conectadas = await integracoesConectadas(tenant_id);
    const porTipo = integracoesPorTipo();
    const regras = await prisma.gateway_rules.findMany({ where: { id_tenant: Number(tenant_id), is_active: true } });
    const categorias_receita = await prisma.financeiro_categorias.findMany({ where: { id_tenant: Number(tenant_id), tipo: 'RECEITA', ativo: true }, select: { id: true, nome: true }, orderBy: { nome: 'asc' } });
    return res.json({
      categorias_receita,
      tipos: TIPOS_INTEGRACAO.map(t => ({
        ...t,
        integracoes: (porTipo[t.method] || []).map(p => ({ provider: p, nome: NOMES_INTEGRACAO[p] || p, conectada: conectadas.has(p) })),
        // qual finalizadora usa este tipo hoje (o site usa uma por tipo)
        em_uso_por: regras.find(r => r.method === t.method)?.fiscal_payment_id || null
      })),
      nenhuma_conectada: conectadas.size === 1,
      // ligados no site mas sem finalizadora (configurados antes, na tela antiga de Gateways)
      sem_finalizadora: regras.filter(r => !r.fiscal_payment_id && TIPOS_INTEGRACAO.some(t => t.method === r.method && t.online))
        .map(r => ({ method: r.method, nome_tipo: nomeTipo(r.method), nome_integracao: NOMES_INTEGRACAO[r.provider] || r.provider }))
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// PUT /fiscal/formas-pagamento/:id/integracao  { provider, method } ou { method: null }
// ---------------------------------------------------------------------------
formasPagamentoRouter.put('/:id/integracao', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const idTenantNum = Number(tenant_id);
    const forma = await prisma.fiscal_formas_pagamento.findFirst({ where: { id: req.params.id, tenant_id: String(tenant_id) } });
    if (!forma) return res.status(404).json({ message: 'Finalizadora não encontrada.' });

    const method = req.body?.method ? String(req.body.method) : null;
    const provider = req.body?.provider ? String(req.body.provider).toUpperCase() : null;

    // Valida antes de mexer em qualquer coisa
    let tipo = null;
    let prov = null;
    if (method) {
      tipo = TIPOS_INTEGRACAO.find(t => t.method === method);
      if (!tipo) return res.status(400).json({ message: 'Tipo de pagamento inválido.' });
      prov = tipo.online ? provider : 'OFFLINE';
      if (!prov) return res.status(400).json({ message: 'Escolha a integração.' });
      if (!(integracoesPorTipo()[method] || []).includes(prov)) {
        return res.status(400).json({ message: `${NOMES_INTEGRACAO[prov] || prov} não faz "${tipo.nome}".` });
      }
      if (!(await integracoesConectadas(tenant_id)).has(prov)) {
        return res.status(400).json({ message: `${NOMES_INTEGRACAO[prov] || prov} ainda não está conectado. Conecte em Integrações → Meios de Pagamento.` });
      }
    }

    // Tira esta finalizadora de qualquer tipo que ela usava antes
    await prisma.gateway_rules.updateMany({
      where: { id_tenant: idTenantNum, fiscal_payment_id: forma.id },
      data: { is_active: false, fiscal_payment_id: null }
    });

    if (!method) {
      return res.json({ message: `"${forma.descricao}" ficou sem integração.`, integracao: null });
    }

    // O site usa uma finalizadora por tipo: se outra usava este tipo, ela perde o vínculo
    const anterior = await prisma.gateway_rules.findUnique({ where: { method_id_tenant: { method, id_tenant: idTenantNum } } });
    let substituida = null;
    if (anterior?.is_active && anterior.fiscal_payment_id && anterior.fiscal_payment_id !== forma.id) {
      substituida = (await prisma.fiscal_formas_pagamento.findFirst({ where: { id: anterior.fiscal_payment_id, tenant_id: String(tenant_id) } }))?.descricao || null;
    }

    await prisma.gateway_rules.upsert({
      where: { method_id_tenant: { method, id_tenant: idTenantNum } },
      update: { provider: prov, is_active: true, fiscal_payment_id: forma.id, updated_at: new Date() },
      create: { method, provider: prov, is_active: true, fiscal_payment_id: forma.id, id_tenant: idTenantNum }
    });

    return res.json({
      message: `"${forma.descricao}" agora usa ${NOMES_INTEGRACAO[prov] || prov} · ${tipo.nome}.` +
        (substituida ? ` "${substituida}" deixou de usar esse tipo.` : ''),
      integracao: { provider: prov, method, nome_integracao: NOMES_INTEGRACAO[prov] || prov, nome_tipo: tipo.nome },
      substituida
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// ---------------------------------------------------------------------------
// Baixa automática no financeiro: lê e valida os campos fin_*
// ---------------------------------------------------------------------------
const MODOS_FIN = ['NA_HORA', 'A_PRAZO', 'EM_ABERTO'];
const lerConfigFinanceira = async (body, tenant_id) => {
  if (!body || body.fin_modo === undefined) return {};
  const modo = body.fin_modo ? String(body.fin_modo) : null;
  if (modo && !MODOS_FIN.includes(modo)) throw new Error('Modo de baixa inválido.');
  const int = (v, min, max, padrao) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : padrao; };
  const dec = (v, max) => { const n = Number(String(v ?? 0).replace(',', '.')); if (!Number.isFinite(n) || n < 0 || n > max) throw new Error('Taxa inválida.'); return Math.round(n * 1000) / 1000; };
  let fin_id_categoria = null;
  if (body.fin_id_categoria) {
    const cat = await prisma.financeiro_categorias.findFirst({ where: { id: Number(body.fin_id_categoria), id_tenant: Number(tenant_id), tipo: 'RECEITA' } });
    if (!cat) throw new Error('Categoria de receita não encontrada nesta loja.');
    fin_id_categoria = cat.id;
  }
  return {
    fin_modo: modo,
    fin_dias: modo && modo !== 'NA_HORA' ? int(body.fin_dias, 0, 365, 30) : null,
    fin_dias_uteis: Boolean(body.fin_dias_uteis),
    fin_parcelas: modo && modo !== 'NA_HORA' ? int(body.fin_parcelas, 1, 60, 1) : 1,
    fin_intervalo_dias: int(body.fin_intervalo_dias, 1, 365, 30),
    fin_taxa_percent: dec(body.fin_taxa_percent, 100),
    fin_taxa_fixa: Math.round(dec(body.fin_taxa_fixa, 100000) * 100) / 100,
    fin_taxa_tratamento: body.fin_taxa_tratamento === 'LIQUIDO' ? 'LIQUIDO' : 'DESPESA',
    fin_baixa_auto: modo === 'A_PRAZO' ? Boolean(body.fin_baixa_auto) : false,
    fin_id_categoria,
    fin_crediario: modo === 'EM_ABERTO' ? Boolean(body.fin_crediario) : false
  };
};

// ---------------------------------------------------------------------------
// Cadastro (sempre dentro da própria loja)
// ---------------------------------------------------------------------------
formasPagamentoRouter.post('/', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const { id, descricao, codigo_sefaz } = req.body;
    let fin;
    try { fin = await lerConfigFinanceira(req.body, tenant_id); } catch (e) { return res.status(400).json({ message: e.message }); }

    let forma;
    if (id) {
      const atual = await prisma.fiscal_formas_pagamento.findFirst({ where: { id, tenant_id: String(tenant_id) } });
      if (!atual) return res.status(404).json({ message: 'Finalizadora não encontrada.' });
      forma = await prisma.fiscal_formas_pagamento.update({
        where: { id },
        data: { descricao, codigo_sefaz, ...fin }
      });
    } else {
      forma = await prisma.fiscal_formas_pagamento.create({
        data: { tenant_id: String(tenant_id), descricao, codigo_sefaz, ...fin }
      });
    }
    return res.status(201).json(forma);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

formasPagamentoRouter.put('/:id', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const atual = await prisma.fiscal_formas_pagamento.findFirst({ where: { id: req.params.id, tenant_id: String(tenant_id) } });
    if (!atual) return res.status(404).json({ message: 'Finalizadora não encontrada.' });
    const { descricao, codigo_sefaz } = req.body;
    let fin;
    try { fin = await lerConfigFinanceira(req.body, tenant_id); } catch (e) { return res.status(400).json({ message: e.message }); }
    const result = await prisma.fiscal_formas_pagamento.update({
      where: { id: req.params.id },
      data: { ...(descricao !== undefined && { descricao }), ...(codigo_sefaz !== undefined && { codigo_sefaz }), ...fin }
    });
    return res.json(result);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

formasPagamentoRouter.delete('/:id', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const atual = await prisma.fiscal_formas_pagamento.findFirst({ where: { id: req.params.id, tenant_id: String(tenant_id) } });
    if (!atual) return res.status(404).json({ message: 'Finalizadora não encontrada.' });
    await prisma.fiscal_formas_pagamento.delete({ where: { id: req.params.id } });
    // Desliga no site o tipo que dependia desta finalizadora
    await prisma.gateway_rules.updateMany({
      where: { id_tenant: Number(tenant_id), fiscal_payment_id: atual.id },
      data: { is_active: false, fiscal_payment_id: null }
    });
    return res.json({ success: true });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});
