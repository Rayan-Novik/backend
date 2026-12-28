// =====================================================================
// iFood — Conexão (app único da Azun), Loja, Avaliações e Financeiro
// =====================================================================
import axios from 'axios';
import sharedPrisma from '../../../config/prisma.js';
import { IFOOD_API_URL, ifoodApi, erroIfood, credenciaisAppAzun, appAzunConfigurado, pedirToken } from '../ifoodService.js';

const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

const falha = (msg, status = 422) => { const e = new Error(msg); e.status = status; return e; };

// ---------------------------------------------------------------------
// CONEXÃO — fluxo de app distribuído
// 1) iniciarVinculo: pede ao iFood um código e mostra ao lojista
// 2) lojista autoriza no Portal do Parceiro e recebe um código de autorização
// 3) concluirVinculo: troca o código pelo token e descobre a loja
// ---------------------------------------------------------------------
export const iniciarVinculo = async (tenantId) => {
    if (!appAzunConfigurado()) throw falha('A conexão com o iFood ainda não foi liberada pela Azun neste servidor. Fale com o suporte.', 503);
    const { clientId } = credenciaisAppAzun();
    let data;
    try {
        const p = new URLSearchParams(); p.append('clientId', clientId);
        ({ data } = await axios.post(`${IFOOD_API_URL}/authentication/v1.0/oauth/userCode`, p, {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000
        }));
    } catch (error) {
        throw falha(erroIfood(error, 'O iFood não gerou o código de conexão. Tente de novo em instantes.'));
    }
    const expira = new Date(Date.now() + (Number(data.expiresIn) || 600) * 1000);
    await prisma.ifood_vinculos.upsert({
        where: { id_tenant: tenantId },
        update: { user_code: data.userCode, verifier: data.authorizationCodeVerifier, url: data.verificationUrlComplete || data.verificationUrl, expira_em: expira, token_temp: null, refresh_temp: null, expira_token: null },
        create: { id_tenant: tenantId, user_code: data.userCode, verifier: data.authorizationCodeVerifier, url: data.verificationUrlComplete || data.verificationUrl, expira_em: expira }
    });
    return { codigo: data.userCode, url: data.verificationUrlComplete || data.verificationUrl, expiraEm: expira };
};

const listarLojasDoToken = async (token) => {
    const { data } = await axios.get(`${IFOOD_API_URL}/merchant/v1.0/merchants`, { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
    return (data || []).map((m) => ({ id: m.id, nome: m.name, razaoSocial: m.corporateName }));
};

const salvarConexao = async (tenantId, loja, token, refresh, expira) => {
    const outra = await prisma.ifoodAuth.findUnique({ where: { merchantId: loja.id } });
    if (outra && outra.id_tenant && outra.id_tenant !== tenantId) {
        throw falha('Esta loja do iFood já está conectada a outra loja da Azun.', 409);
    }
    // Uma loja da Azun = uma loja do iFood
    await prisma.ifoodAuth.deleteMany({ where: { id_tenant: tenantId, NOT: { merchantId: loja.id } } });
    await prisma.ifoodAuth.upsert({
        where: { merchantId: loja.id },
        update: { id_tenant: tenantId, accessToken: token, refreshToken: refresh || '', expiresIn: expira, updatedAt: new Date(), tipo_app: 'DISTRIBUIDO', clientId: null, clientSecret: null, merchantName: loja.nome || null, ultimo_erro: null },
        create: { id_tenant: tenantId, merchantId: loja.id, accessToken: token, refreshToken: refresh || '', expiresIn: expira, tipo_app: 'DISTRIBUIDO', merchantName: loja.nome || null }
    });
    await prisma.ifood_vinculos.deleteMany({ where: { id_tenant: tenantId } });
};

export const concluirVinculo = async (tenantId, codigoAutorizacao) => {
    const vinculo = await prisma.ifood_vinculos.findUnique({ where: { id_tenant: tenantId } });
    if (!vinculo) throw falha('Gere um código de conexão primeiro.', 400);
    if (!codigoAutorizacao || String(codigoAutorizacao).trim().length < 4) throw falha('Digite o código de autorização que o Portal do iFood mostrou.', 400);
    const { clientId, clientSecret } = credenciaisAppAzun();
    let resp;
    try {
        resp = await pedirToken({
            grantType: 'authorization_code', clientId, clientSecret,
            authorizationCode: String(codigoAutorizacao).trim(), authorizationCodeVerifier: vinculo.verifier
        });
    } catch (error) {
        throw falha(erroIfood(error, 'Código de autorização não aceito. Confira o código ou gere um novo.'), 400);
    }
    const expira = new Date(Date.now() + (Number(resp.expiresIn) || 21600) * 1000);
    let lojas = [];
    try { lojas = await listarLojasDoToken(resp.accessToken); } catch (e) { throw falha('Conectado, mas não foi possível ler as lojas autorizadas no iFood.'); }
    if (!lojas.length) throw falha('A autorização não incluiu nenhuma loja. No Portal do Parceiro, autorize a loja certa.', 400);

    if (lojas.length === 1) {
        await salvarConexao(tenantId, lojas[0], resp.accessToken, resp.refreshToken, expira);
        return { conectado: true, loja: lojas[0] };
    }
    // Várias lojas no mesmo acesso: guarda e pede para escolher
    await prisma.ifood_vinculos.update({ where: { id_tenant: tenantId }, data: { token_temp: resp.accessToken, refresh_temp: resp.refreshToken || '', expira_token: expira } });
    return { conectado: false, escolherLoja: lojas };
};

export const escolherLoja = async (tenantId, merchantId) => {
    const vinculo = await prisma.ifood_vinculos.findUnique({ where: { id_tenant: tenantId } });
    if (!vinculo?.token_temp) throw falha('Conexão expirou. Gere um novo código.', 400);
    const lojas = await listarLojasDoToken(vinculo.token_temp);
    const loja = lojas.find((l) => l.id === merchantId);
    if (!loja) throw falha('Loja não encontrada nesta autorização.', 400);
    await salvarConexao(tenantId, loja, vinculo.token_temp, vinculo.refresh_temp, vinculo.expira_token);
    return { conectado: true, loja };
};

export const statusConexao = async (tenantId) => {
    const auth = await prisma.ifoodAuth.findFirst({ where: { id_tenant: tenantId } });
    const vinculo = await prisma.ifood_vinculos.findUnique({ where: { id_tenant: tenantId } });
    return {
        connected: Boolean(auth),
        merchantId: auth?.merchantId || null,
        lojaNome: auth?.merchantName || null,
        tipo: auth?.tipo_app || null,
        ultimoPolling: auth?.ultimo_polling || null,
        erro: auth?.ultimo_erro || null,
        appDisponivel: appAzunConfigurado(),
        vinculoPendente: vinculo && vinculo.expira_em > new Date() && !vinculo.token_temp
            ? { codigo: vinculo.user_code, url: vinculo.url, expiraEm: vinculo.expira_em } : null
    };
};

export const desconectar = async (tenantId) => {
    await prisma.ifoodAuth.deleteMany({ where: { id_tenant: tenantId } });
    await prisma.ifood_vinculos.deleteMany({ where: { id_tenant: tenantId } });
};

// ---------------------------------------------------------------------
// LOJA — status, pausas e horários (módulo Merchant)
// ---------------------------------------------------------------------
export const statusLoja = async (tenantId) => {
    const { http, merchantId } = await ifoodApi(tenantId);
    const [st, pausas, horarios] = await Promise.allSettled([
        http.get(`/merchant/v1.0/merchants/${merchantId}/status`),
        http.get(`/merchant/v1.0/merchants/${merchantId}/interruptions`),
        http.get(`/merchant/v1.0/merchants/${merchantId}/opening-hours`)
    ]);
    const operacoes = st.status === 'fulfilled' ? (Array.isArray(st.value.data) ? st.value.data : [st.value.data]).filter(Boolean) : [];
    const turnos = horarios.status === 'fulfilled'
        ? (Array.isArray(horarios.value.data) ? horarios.value.data.flatMap((h) => h.shifts || []) : (horarios.value.data?.shifts || []))
        : [];
    return {
        aberta: operacoes.some((o) => o.available),
        operacoes: operacoes.map((o) => ({
            operacao: o.operation, canal: o.salesChannel, disponivel: Boolean(o.available), estado: o.state,
            titulo: o.message?.title || null, detalhe: o.message?.subtitle || o.message?.description || null,
            validacoes: (o.validations || []).filter((v) => v.state !== 'OK').map((v) => ({ codigo: v.code, titulo: v.message?.title, detalhe: v.message?.subtitle || v.message?.description }))
        })),
        pausas: pausas.status === 'fulfilled' ? (pausas.value.data || []) : [],
        horarios: turnos.map((t) => ({ dia: t.dayOfWeek, inicio: t.start, duracao: t.duration })),
        erro: st.status === 'rejected' ? erroIfood(st.reason, 'Não foi possível ler o status da loja no iFood.') : null
    };
};

export const pausarLoja = async (tenantId, minutos, motivo) => {
    const m = Number(minutos);
    if (!m || m < 1 || m > 7 * 24 * 60) throw falha('Escolha uma pausa entre 1 minuto e 7 dias.', 400);
    const { http, merchantId } = await ifoodApi(tenantId);
    const inicio = new Date(Date.now() + 5000);
    const fim = new Date(inicio.getTime() + m * 60000);
    try {
        const { data } = await http.post(`/merchant/v1.0/merchants/${merchantId}/interruptions`, {
            description: String(motivo || 'Pausa pelo painel Azun').slice(0, 255),
            start: inicio.toISOString(), end: fim.toISOString()
        });
        return data;
    } catch (error) {
        if (error.response?.status === 409) throw falha('Já existe uma pausa nesse horário. Encerre a pausa atual antes.', 409);
        throw falha(erroIfood(error, 'O iFood não aceitou a pausa.'));
    }
};

export const encerrarPausa = async (tenantId, pausaId) => {
    const { http, merchantId } = await ifoodApi(tenantId);
    try {
        await http.delete(`/merchant/v1.0/merchants/${merchantId}/interruptions/${encodeURIComponent(pausaId)}`);
    } catch (error) {
        throw falha(erroIfood(error, 'Não foi possível encerrar a pausa.'));
    }
};

const DIAS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
export const salvarHorarios = async (tenantId, turnos) => {
    if (!Array.isArray(turnos) || !turnos.length) throw falha('Informe pelo menos um horário de funcionamento.', 400);
    const shifts = turnos.map((t) => {
        if (!DIAS.includes(t.dia)) throw falha('Dia da semana inválido.', 400);
        if (!/^\d{2}:\d{2}(:\d{2})?$/.test(t.inicio || '')) throw falha('Horário de abertura inválido.', 400);
        const duracao = Number(t.duracao);
        if (!duracao || duracao <= 0 || duracao > 1440) throw falha('Duração do turno inválida.', 400);
        return { dayOfWeek: t.dia, start: t.inicio.length === 5 ? `${t.inicio}:00` : t.inicio, duration: duracao };
    });
    const { http, merchantId } = await ifoodApi(tenantId);
    try {
        await http.put(`/merchant/v1.0/merchants/${merchantId}/opening-hours`, { storeId: merchantId, shifts });
    } catch (error) {
        throw falha(erroIfood(error, 'O iFood não aceitou os horários (confira se não há turnos sobrepostos).'));
    }
};

// ---------------------------------------------------------------------
// AVALIAÇÕES (módulo Review v2)
// ---------------------------------------------------------------------
export const listarAvaliacoes = async (tenantId, pagina = 1) => {
    const { http, merchantId } = await ifoodApi(tenantId);
    try {
        const [lista, resumo] = await Promise.allSettled([
            http.get(`/review/v2.0/merchants/${merchantId}/reviews`, { params: { page: Number(pagina) || 1, pageSize: 20, addCount: true, sort: 'DESC', sortBy: 'CREATED_AT' } }),
            http.get(`/review/v2.0/merchants/${merchantId}/summary`)
        ]);
        if (lista.status === 'rejected') throw lista.reason;
        const d = lista.value.data || {};
        return {
            pagina: d.page || 1,
            totalPaginas: d.pageCount || 1,
            total: d.total || 0,
            resumo: resumo.status === 'fulfilled' ? resumo.value.data : null,
            avaliacoes: (d.reviews || []).map((r) => ({
                id: r.id, nota: r.score, notaAnterior: r.previousScore, status: r.status, comentario: r.comment,
                respostas: r.replies || [], criadaEm: r.createdAt, pedido: r.order?.shortId || null, visibilidade: r.visibility
            }))
        };
    } catch (error) {
        throw falha(erroIfood(error, 'Não foi possível buscar as avaliações do iFood.'));
    }
};

export const responderAvaliacao = async (tenantId, reviewId, texto) => {
    const t = String(texto || '').trim();
    if (t.length < 10 || t.length > 300) throw falha('A resposta precisa ter entre 10 e 300 caracteres.', 400);
    const { http, merchantId } = await ifoodApi(tenantId);
    try {
        const { data } = await http.post(`/review/v2.0/merchants/${merchantId}/reviews/${encodeURIComponent(reviewId)}/answers`, { text: t });
        return data;
    } catch (error) {
        if (error.response?.status === 422) throw falha('O iFood recusou a resposta (linguagem, dados pessoais ou links não são permitidos) ou a avaliação está em moderação.', 422);
        throw falha(erroIfood(error, 'Não foi possível enviar a resposta.'));
    }
};

// ---------------------------------------------------------------------
// FINANCEIRO (módulo Financial v3)
// ---------------------------------------------------------------------
const dataISO = (v, padrao) => {
    const d = v ? new Date(`${v}T12:00:00`) : padrao;
    if (Number.isNaN(d.getTime())) throw falha('Data inválida.', 400);
    return d.toISOString().slice(0, 10);
};

const dataBR = (v) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10).split('-').reverse().join('/') : (v || ''));

export const financeiro = async (tenantId, inicio, fim) => {
    const hoje = new Date();
    const ini = dataISO(inicio, new Date(hoje.getTime() - 7 * 86400000));
    const fi = dataISO(fim, hoje);
    const { http, merchantId } = await ifoodApi(tenantId);

    const [vendasR, repassesR] = await Promise.allSettled([
        http.get(`/financial/v3.0/merchants/${merchantId}/sales`, { params: { beginSalesDate: ini, endSalesDate: fi, page: 1 } }),
        http.get(`/financial/v3.0/merchants/${merchantId}/settlements`, { params: { beginPaymentDate: ini, endPaymentDate: fi } })
    ]);

    let vendas = [];
    if (vendasR.status === 'fulfilled') {
        const pags = Array.isArray(vendasR.value.data) ? vendasR.value.data : [vendasR.value.data];
        vendas = pags.flatMap((p) => p?.sales || []).map((s) => ({
            id: s.id, numero: s.shortId, data: s.createdAt, status: s.currentStatus,
            bruto: Number(s.saleGrossValue?.bag || 0) + Number(s.saleGrossValue?.deliveryFee || 0) + Number(s.saleGrossValue?.serviceFee || 0),
            saldo: Number(s.billingSummary?.saleBalance || 0)
        }));
    }
    let repasses = []; let saldo = null;
    if (repassesR.status === 'fulfilled') {
        const d = repassesR.value.data || {};
        saldo = d.balance ?? null;
        repasses = (d.settlements || []).flatMap((s) => (s.closingItems || []).map((c) => ({
            id: c.id, tipo: c.type, valor: Number(c.amount || 0), status: c.status, pagoEm: c.paymentDate,
            periodo: `${dataBR(s.startDateCalculation)} a ${dataBR(s.endDateCalculation)}`, banco: c.accountDetails?.bankName || null
        })));
    }
    return {
        inicio: ini, fim: fi, vendas, repasses, saldo,
        totais: {
            vendasBrutas: vendas.filter((v) => v.status !== 'CANCELLED').reduce((a, v) => a + v.bruto, 0),
            aReceber: vendas.filter((v) => v.status !== 'CANCELLED').reduce((a, v) => a + v.saldo, 0),
            repassado: repasses.filter((r) => ['SUCCEED', 'PAID'].includes(r.status)).reduce((a, r) => a + r.valor, 0)
        },
        avisos: [
            vendasR.status === 'rejected' ? erroIfood(vendasR.reason, 'Vendas indisponíveis no iFood.') : null,
            repassesR.status === 'rejected' ? erroIfood(repassesR.reason, 'Repasses indisponíveis no iFood.') : null
        ].filter(Boolean)
    };
};
