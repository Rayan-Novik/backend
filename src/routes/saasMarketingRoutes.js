// =============================================================================
// Marketing da Gestão SaaS (só a loja master, tenant 1)
// /api/saas-marketing/...   (o Marketing das lojas é outro: /api/marketing)
// =============================================================================
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import sharp from 'sharp';
import sharedPrisma from '../config/prisma.js';
import { protect } from '../middlewares/authMiddleware.js';
import { somenteMaster } from '../controllers/anunciosController.js';
import { encrypt } from '../utils/crypto.js';
import { statusWhatsapp, conectarWhatsapp, desconectarWhatsapp, enviarWhatsapp, normalizarTelefone } from '../services/marketing/zapoMarketing.js';
import { personalizar, enviadosHoje, dentroDoHorario } from '../services/marketing/disparosMarketing.js';
import { lerConfigMeta, salvarConfigMeta, testarMeta, publicarPost, urlAbsoluta } from '../services/marketing/metaMarketing.js';
import { lerConfigMidias, salvarConfigMidias, testarGroq, lerMidia, retranscrever, MODELOS_GROQ, transcreverAudio } from '../services/marketing/midiasMarketing.js';
import { aparelhoDoToken, gerarCodigo, listarAparelhos, removerAparelho } from '../services/marketing/appSaas.js';
import { renovarAssinaturaManual } from '../controllers/tenantController.js';
import { pedirAoAssistente, verPedido, listarPedidos, decidirAcao, avisosDesde, NOMES_AGENTE } from '../services/marketing/assistente.js';
import { atualizarTextoMidia, lerFila, decidirRascunho, lerConversa, lerRodadas, pedirRodada, cancelarRodada, reenviarRodada, statusRunner, AGENTES } from '../services/marketing/vendasIA.js';
import { lerConfigAtendimento, salvarConfigAtendimento, registrarSaida, SETOR_IDS, SITUACOES, menuTexto } from '../services/marketing/atendimento.js';

const prisma = sharedPrisma;
const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

export const ETAPAS = ['NOVO', 'EM_CONVERSA', 'DEMONSTRACAO', 'PROPOSTA', 'FECHADO', 'PERDIDO'];
const ORIGENS = ['IMPORTACAO', 'META', 'WHATSAPP', 'MANUAL'];

// Painel (login do dono) ou app Azun SaaS do celular (acesso por pareamento)
const authSaas = async (req, res, next) => {
    try {
        const ap = await aparelhoDoToken(req);
        if (ap?.revogado) return res.status(401).json({ forceLogout: true, message: 'Este celular foi desconectado. Pareie de novo pelo painel.' });
        if (ap) {
            req.user = { id_tenant: 1, is_dono: true, isAdmin: true, role: 'ADMIN', nome_completo: 'Dono (celular)', app_aparelho: ap };
            req.tenantId = 1;
            return next();
        }
    } catch (e) { return next(e); }
    return protect(req, res, () => somenteMaster(req, res, next));
};
const soPainel = (req, res, next) => (req.user?.app_aparelho ? res.status(403).json({ message: 'Faça isso pelo painel no computador.' }) : next());
router.use(authSaas);

// ---------------------------------------------------------------- App Azun SaaS (celular)
router.post('/app/codigo', soPainel, async (req, res) => res.json(await gerarCodigo(req.user?.nome_completo)));
router.get('/app/aparelhos', async (req, res) => res.json(await listarAparelhos()));
router.delete('/app/aparelhos/:id', soPainel, async (req, res) => res.json(await removerAparelho(String(req.params.id))));
router.get('/app/eu', (req, res) => res.json({ nome: req.user?.nome_completo, aparelho: req.user?.app_aparelho || null }));
router.get('/app/lojas', async (req, res) => {
    const lojas = await prisma.tenants.findMany({
        where: { deletado_em: null }, orderBy: { id: 'desc' }, take: 300,
        select: { id: true, nome_fantasia: true, slug: true, plano: true, status_assinatura: true, data_vencimento: true, ativo: true, telefone_contato: true, email: true, id_revendedor: true, criado_em: true },
    });
    const ids = lojas.map((l) => l.id);
    const pendentes = ids.length ? await prisma.faturas_saas.groupBy({ by: ['tenant_id'], where: { tenant_id: { in: ids }, status: 'PENDENTE' }, _count: { _all: true }, _sum: { valor: true } }) : [];
    const porLoja = Object.fromEntries(pendentes.map((p) => [p.tenant_id, { qtd: p._count._all, valor: p._sum.valor || 0 }]));
    res.json(lojas.map((l) => ({ ...l, faturas_pendentes: porLoja[l.id] || null })));
});
router.get('/app/lojas/:id/faturas', async (req, res) => {
    res.json(await prisma.faturas_saas.findMany({ where: { tenant_id: Number(req.params.id) || 0 }, orderBy: { id: 'desc' }, take: 24, select: { id: true, descricao: true, valor: true, status: true, criado_em: true, pago_em: true } }));
});
router.post('/app/lojas/:id/renovar', (req, res) => renovarAssinaturaManual(req, res));
router.get('/app/revenda', async (req, res) => {
    const competencia = new Date().toISOString().slice(0, 7);
    const [revs, faturas] = await Promise.all([
        prisma.revendedores.findMany({ orderBy: [{ status: 'asc' }, { nome: 'asc' }], select: { id: true, nome: true, telefone: true, status: true, ativo: true, bloqueado: true, _count: { select: { lojas: true } } } }),
        prisma.revenda_faturas.findMany({ where: { competencia }, select: { id: true, id_revendedor: true, valor: true, status: true, vencimento: true, pago_em: true } }),
    ]);
    const fat = Object.fromEntries(faturas.map((f) => [f.id_revendedor, { ...f, valor: Number(f.valor) }]));
    res.json({ competencia, revendedores: revs.map((r) => ({ ...r, lojas: r._count?.lojas ?? 0, _count: undefined, fatura: fat[r.id] || null })) });
});

// Junta etiquetas sem repetir ("a, b" + "b, c" = "a, b, c")
const juntarEtiquetas = (...listas) => {
    const vistas = new Map();
    listas.filter(Boolean).join(',').split(',').map((e) => e.trim()).filter(Boolean).forEach((e) => { if (!vistas.has(e.toLowerCase())) vistas.set(e.toLowerCase(), e); });
    return vistas.size ? [...vistas.values()].join(', ').slice(0, 500) : null;
};

const txt = (v, max) => (v === undefined || v === null ? null : (String(v).trim().slice(0, max) || null));
const erro = (res, status, message) => res.status(status).json({ message });

// ---------------------------------------------------------------- CSV
const semAcento = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const COLUNAS = {
    id: 'id_externo', nome: 'nome', numero: 'telefone', telefone: 'telefone', celular: 'telefone', whatsapp: 'telefone',
    email: 'email', cpf: 'cpf', datanascimento: 'data_nascimento', nascimento: 'data_nascimento',
    primeironome: 'primeiro_nome', ultimonome: 'ultimo_nome', sobrenome: 'ultimo_nome',
    empresa: 'empresa', carteira: 'carteira', etiquetas: 'etiquetas', tags: 'etiquetas',
};

const decodificar = (buf) => {
    const utf = buf.toString('utf8');
    const s = utf.includes('\uFFFD') ? buf.toString('latin1') : utf;
    return s.replace(/^\uFEFF/, '');
};

// Divide uma linha CSV respeitando aspas
const dividir = (linha, sep) => {
    const out = [];
    let cur = '';
    let aspas = false;
    for (let i = 0; i < linha.length; i += 1) {
        const ch = linha[i];
        if (aspas) {
            if (ch === '"' && linha[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') aspas = false; else cur += ch;
        } else if (ch === '"') aspas = true;
        else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.map((c) => c.trim());
};

const dataBR = (v) => {
    const s = String(v || '').trim();
    let m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return null;
};

export const lerCsv = (buf) => {
    const linhas = decodificar(buf).split(/\r?\n/).filter((l) => l.trim() !== '');
    if (linhas.length < 2) return { erro: 'O arquivo não tem contatos (precisa do cabeçalho e de pelo menos uma linha).' };
    const sep = (linhas[0].match(/;/g) || []).length >= (linhas[0].match(/,/g) || []).length ? ';' : ',';
    const cab = dividir(linhas[0], sep).map((h) => COLUNAS[semAcento(h)] || null);
    if (!cab.includes('telefone')) return { erro: 'Não achei a coluna "Número" no cabeçalho.' };
    const registros = linhas.slice(1).map((l, i) => {
        const cols = dividir(l, sep);
        const r = { _linha: i + 2 };
        cab.forEach((k, j) => { if (k && cols[j] !== undefined && cols[j] !== '') r[k] = cols[j]; });
        return r;
    });
    return { registros };
};

router.post('/contatos/importar', upload.single('arquivo'), async (req, res) => {
    if (!req.file) return erro(res, 400, 'Envie o arquivo CSV.');
    if (req.body?.consentimento !== 'true') return erro(res, 400, 'Confirme que esses contatos autorizaram receber mensagens da Azun.');
    const { registros, erro: msg } = lerCsv(req.file.buffer);
    if (msg) return erro(res, 400, msg);
    if (registros.length > 20000) return erro(res, 400, 'Máximo de 20.000 contatos por arquivo.');

    const etiquetaExtra = txt(req.body?.etiqueta, 60);
    const resultado = { novos: 0, atualizados: 0, ignorados: 0, problemas: [] };
    const vistos = new Set();
    const anotar = (linha, motivo) => { resultado.ignorados += 1; if (resultado.problemas.length < 50) resultado.problemas.push({ linha, motivo }); };

    for (const r of registros) {
        const telefone = normalizarTelefone(r.telefone);
        if (!telefone) { anotar(r._linha, `Número inválido: ${r.telefone || '(vazio)'}`); continue; }
        if (vistos.has(telefone)) { anotar(r._linha, 'Número repetido no arquivo'); continue; }
        vistos.add(telefone);

        const etiquetas = juntarEtiquetas(r.etiquetas, etiquetaExtra);
        const cpf = String(r.cpf || '').replace(/\D/g, '');
        const dados = {
            id_externo: txt(r.id_externo, 60),
            nome: txt(r.nome, 160),
            primeiro_nome: txt(r.primeiro_nome, 80),
            ultimo_nome: txt(r.ultimo_nome, 80),
            email: txt(r.email, 160),
            cpf_criptografado: cpf.length === 11 ? encrypt(cpf) : null,
            data_nascimento: dataBR(r.data_nascimento),
            empresa: txt(r.empresa, 160),
            carteira: txt(r.carteira, 120),
            etiquetas,
        };
        const preenchidos = Object.fromEntries(Object.entries(dados).filter(([, v]) => v !== null && v !== undefined));
        try {
            const existe = await prisma.mkt_contatos.findUnique({ where: { telefone }, select: { id: true, etiquetas: true } });
            if (existe) {
                if (preenchidos.etiquetas) preenchidos.etiquetas = juntarEtiquetas(existe.etiquetas, preenchidos.etiquetas);
                await prisma.mkt_contatos.update({ where: { id: existe.id }, data: preenchidos });
                resultado.atualizados += 1;
            } else {
                await prisma.mkt_contatos.create({ data: { telefone, ...preenchidos, origem: 'IMPORTACAO' } });
                resultado.novos += 1;
            }
        } catch (_) {
            anotar(r._linha, 'Erro ao salvar');
        }
    }
    res.json(resultado);
});

router.get('/contatos/modelo.csv', (req, res) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="modelo-contatos.csv"');
    res.send('\uFEFFID;Nome;Número;Email;CPF;Data Nascimento;Primeiro Nome;Último Nome;Empresa;Carteira;Etiquetas\n1;Maria Souza;5592999998888;maria@email.com;;10/05/1990;Maria;Souza;Lanchonete da Maria;;restaurante\n');
});

// ---------------------------------------------------------------- Contatos e funil
const filtroContatos = (q = {}) => {
    const where = {};
    if (ETAPAS.includes(q.etapa)) where.etapa = q.etapa;
    if (ORIGENS.includes(q.origem)) where.origem = q.origem;
    if (q.optout === 'true') where.optout = true;
    if (q.optout === 'false') where.optout = false;
    if (q.etiqueta) where.etiquetas = { contains: String(q.etiqueta).slice(0, 60) };
    const busca = String(q.busca || '').trim().slice(0, 80);
    if (busca) {
        const dig = busca.replace(/\D/g, '');
        where.OR = [{ nome: { contains: busca } }, { email: { contains: busca } }, { empresa: { contains: busca } }, ...(dig.length >= 4 ? [{ telefone: { contains: dig } }] : [])];
    }
    return where;
};

const publico = (c) => {
    const { cpf_criptografado: cpf, ...resto } = c;
    return { ...resto, tem_cpf: !!cpf };
};

router.get('/contatos', async (req, res) => {
    const pagina = Math.max(1, Number(req.query.pagina) || 1);
    const por = Math.min(100, Math.max(10, Number(req.query.por) || 50));
    const where = filtroContatos(req.query);
    const [total, itens] = await Promise.all([
        prisma.mkt_contatos.count({ where }),
        prisma.mkt_contatos.findMany({ where, orderBy: { atualizado_em: 'desc' }, skip: (pagina - 1) * por, take: por }),
    ]);
    res.json({ total, pagina, por, itens: itens.map(publico) });
});

router.get('/funil', async (req, res) => {
    const base = filtroContatos({ ...req.query, etapa: undefined });
    const colunas = await Promise.all(ETAPAS.map(async (etapa) => {
        const where = { ...base, etapa };
        const [total, itens] = await Promise.all([
            prisma.mkt_contatos.count({ where }),
            prisma.mkt_contatos.findMany({ where, orderBy: [{ ultima_interacao: 'desc' }, { atualizado_em: 'desc' }], take: 40 }),
        ]);
        return { etapa, total, itens: itens.map(publico) };
    }));
    res.json({ colunas });
});

router.post('/contatos', async (req, res) => {
    const telefone = normalizarTelefone(req.body?.telefone);
    if (!telefone) return erro(res, 400, 'Número de WhatsApp inválido. Use DDD + número.');
    const existe = await prisma.mkt_contatos.findUnique({ where: { telefone } });
    if (existe) return erro(res, 409, 'Esse número já está nos contatos.');
    const c = await prisma.mkt_contatos.create({ data: {
        telefone, origem: 'MANUAL',
        nome: txt(req.body.nome, 160), email: txt(req.body.email, 160), empresa: txt(req.body.empresa, 160),
        etiquetas: txt(req.body.etiquetas, 500), observacao: txt(req.body.observacao, 2000),
        etapa: ETAPAS.includes(req.body.etapa) ? req.body.etapa : 'NOVO',
    } });
    res.status(201).json(publico(c));
});

router.patch('/contatos/:id', async (req, res) => {
    const id = Number(req.params.id);
    const data = {};
    if (req.body.etapa !== undefined) {
        if (!ETAPAS.includes(req.body.etapa)) return erro(res, 400, 'Etapa inválida.');
        data.etapa = req.body.etapa;
    }
    for (const [k, max] of [['nome', 160], ['email', 160], ['empresa', 160], ['etiquetas', 500], ['observacao', 2000]]) {
        if (req.body[k] !== undefined) data[k] = txt(req.body[k], max);
    }
    if (req.body.optout !== undefined) { data.optout = !!req.body.optout; data.optout_em = req.body.optout ? new Date() : null; }
    try {
        const c = await prisma.mkt_contatos.update({ where: { id }, data });
        res.json(publico(c));
    } catch (_) { erro(res, 404, 'Contato não encontrado.'); }
});

router.delete('/contatos/:id', async (req, res) => {
    try { await prisma.mkt_contatos.delete({ where: { id: Number(req.params.id) } }); res.json({ ok: true }); } catch (_) { erro(res, 404, 'Contato não encontrado.'); }
});

router.get('/etiquetas', async (req, res) => {
    const linhas = await prisma.mkt_contatos.findMany({ where: { etiquetas: { not: null } }, select: { etiquetas: true }, distinct: ['etiquetas'], take: 2000 });
    const set = new Set();
    linhas.forEach((l) => String(l.etiquetas).split(',').map((s) => s.trim()).filter(Boolean).forEach((e) => set.add(e)));
    res.json([...set].sort((a, b) => a.localeCompare(b, 'pt-BR')).slice(0, 300));
});

// ---------------------------------------------------------------- WhatsApp (Zapo)
router.get('/whatsapp/status', async (req, res) => {
    res.json({ ...statusWhatsapp(), enviados_hoje: await enviadosHoje(), dentro_do_horario: dentroDoHorario() });
});
router.post('/whatsapp/conectar', async (req, res) => {
    try { res.json(await conectarWhatsapp()); } catch (e) { erro(res, 500, `Não consegui iniciar o WhatsApp: ${e.message}`); }
});
router.post('/whatsapp/desconectar', async (req, res) => {
    res.json(await desconectarWhatsapp({ esquecer: req.body?.esquecer === true }));
});
router.post('/whatsapp/teste', async (req, res) => {
    const telefone = normalizarTelefone(req.body?.telefone);
    if (!telefone) return erro(res, 400, 'Número inválido.');
    const mensagem = txt(req.body?.mensagem, 4000);
    if (!mensagem) return erro(res, 400, 'Escreva a mensagem.');
    try {
        const texto = personalizar(mensagem, { nome: 'Maria Souza', primeiro_nome: 'Maria', empresa: 'Lanchonete da Maria' });
        await enviarWhatsapp(telefone, texto, txt(req.body?.imagem_url, 500));
        res.json({ ok: true });
    } catch (e) { erro(res, 400, e.message); }
});

// ---------------------------------------------------------------- Campanhas de WhatsApp
const filtroCampanha = (f = {}) => {
    const where = { optout: false };
    const etapas = Array.isArray(f.etapas) ? f.etapas.filter((e) => ETAPAS.includes(e)) : [];
    if (etapas.length) where.etapa = { in: etapas };
    if (f.etiqueta) where.etiquetas = { contains: String(f.etiqueta).slice(0, 60) };
    if (ORIGENS.includes(f.origem)) where.origem = f.origem;
    return where;
};

router.post('/campanhas/previa', async (req, res) => {
    const total = await prisma.mkt_contatos.count({ where: filtroCampanha(req.body?.filtro) });
    res.json({ total });
});

router.get('/campanhas', async (req, res) => {
    res.json(await prisma.mkt_campanhas.findMany({ orderBy: { id: 'desc' }, take: 50 }));
});

router.get('/campanhas/:id/envios', async (req, res) => {
    const envios = await prisma.mkt_envios.findMany({
        where: { id_campanha: Number(req.params.id), ...(req.query.status ? { status: String(req.query.status) } : {}) },
        include: { contato: { select: { nome: true, telefone: true } } }, orderBy: { id: 'asc' }, take: 200,
    });
    res.json(envios);
});

router.post('/campanhas', async (req, res) => {
    const b = req.body || {};
    const nome = txt(b.nome, 120);
    const mensagem = txt(b.mensagem, 4000);
    if (!nome || !mensagem) return erro(res, 400, 'Dê um nome e escreva a mensagem.');
    const imagem = txt(b.imagem_url, 500);
    if (imagem && !/^https?:\/\//i.test(imagem)) return erro(res, 400, 'Link da imagem inválido.');
    const min = Math.min(600, Math.max(15, Number(b.intervalo_min_s) || 20));
    const max = Math.min(900, Math.max(min, Number(b.intervalo_max_s) || 60));
    const limite = Math.min(1000, Math.max(1, Number(b.limite_dia) || 150));
    const agendada = b.agendada_para ? new Date(b.agendada_para) : null;
    if (agendada && Number.isNaN(agendada.getTime())) return erro(res, 400, 'Data de agendamento inválida.');

    const contatos = await prisma.mkt_contatos.findMany({ where: filtroCampanha(b.filtro), select: { id: true } });
    if (!contatos.length) return erro(res, 400, 'Nenhum contato nesse filtro (quem pediu para sair fica de fora).');

    const campanha = await prisma.$transaction(async (tx) => {
        const c = await tx.mkt_campanhas.create({ data: {
            nome, mensagem, imagem_url: imagem, filtro: b.filtro || {}, intervalo_min_s: min, intervalo_max_s: max, limite_dia: limite,
            agendada_para: agendada, status: 'RASCUNHO', total: contatos.length,
        } });
        for (let i = 0; i < contatos.length; i += 1000) {
            await tx.mkt_envios.createMany({ data: contatos.slice(i, i + 1000).map((k) => ({ id_campanha: c.id, id_contato: k.id })), skipDuplicates: true });
        }
        return c;
    }, { timeout: 60000 });
    res.status(201).json(campanha);
});

router.post('/campanhas/:id/iniciar', async (req, res) => {
    const c = await prisma.mkt_campanhas.findUnique({ where: { id: Number(req.params.id) } });
    if (!c) return erro(res, 404, 'Campanha não encontrada.');
    if (!['RASCUNHO', 'PAUSADA', 'AGENDADA'].includes(c.status)) return erro(res, 409, 'Essa campanha não pode ser iniciada agora.');
    const status = c.agendada_para && c.agendada_para > new Date() ? 'AGENDADA' : 'ENVIANDO';
    res.json(await prisma.mkt_campanhas.update({ where: { id: c.id }, data: { status } }));
});

router.post('/campanhas/:id/pausar', async (req, res) => {
    const c = await prisma.mkt_campanhas.findUnique({ where: { id: Number(req.params.id) } });
    if (!c) return erro(res, 404, 'Campanha não encontrada.');
    if (!['ENVIANDO', 'AGENDADA'].includes(c.status)) return erro(res, 409, 'A campanha não está enviando.');
    res.json(await prisma.mkt_campanhas.update({ where: { id: c.id }, data: { status: 'PAUSADA' } }));
});

router.delete('/campanhas/:id', async (req, res) => {
    const c = await prisma.mkt_campanhas.findUnique({ where: { id: Number(req.params.id) } });
    if (!c) return erro(res, 404, 'Campanha não encontrada.');
    if (c.status === 'ENVIANDO') return erro(res, 409, 'Pause a campanha antes de apagar.');
    await prisma.mkt_campanhas.delete({ where: { id: c.id } });
    res.json({ ok: true });
});

// ---------------------------------------------------------------- Imagens (JPG público, aceito pela Meta e pelo WhatsApp)
const PASTA_IMG = path.resolve(process.cwd(), 'uploads', 'marketing');
const urlPublica = (req) => (process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '').replace(/\/api$/, '');

router.post('/imagens', upload.single('imagem'), async (req, res) => {
    if (!req.file) return erro(res, 400, 'Envie a imagem.');
    try {
        fs.mkdirSync(PASTA_IMG, { recursive: true });
        const nome = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.jpg`;
        await sharp(req.file.buffer).rotate().resize({ width: 1440, height: 1800, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toFile(path.join(PASTA_IMG, nome));
        res.status(201).json({ url: `${urlPublica(req)}/uploads/marketing/${nome}` });
    } catch (_) { erro(res, 400, 'Não consegui ler essa imagem. Use JPG ou PNG.'); }
});

// ---------------------------------------------------------------- Assistente de voz (app do dono): Íris = Claude, Atlas = Antigravity
router.post('/assistente/pedido', upload.single('audio'), async (req, res) => {
    try {
        let frase = txt(req.body?.texto, 1500);
        let transcricao = null;
        if (req.file) {
            transcricao = await transcreverAudio(req.file.buffer, req.file.mimetype, { forcar: true });
            if (transcricao === null) return erro(res, 400, 'Para entender áudio, salve a chave do Groq em Atendimento › Setores e bot.');
            frase = transcricao;
        }
        if (!frase) return erro(res, 400, 'Fale ou escreva o pedido.');
        const agentePadrao = req.body?.agente === 'antigravity' ? 'antigravity' : 'claude';
        const r = await pedirAoAssistente({ frase, agentePadrao, quem: req.user?.nome_completo || 'Dono' });
        res.status(201).json({ id: r.id, nome: NOMES_AGENTE[r.agente], pedido: r.tarefa, transcricao });
    } catch (e) { erro(res, e.status || 500, e.message); }
});
router.get('/assistente/pedidos', async (req, res) => res.json(await listarPedidos()));
router.get('/assistente/pedidos/:id', async (req, res) => {
    const p = await verPedido(req.params.id);
    if (!p) return erro(res, 404, 'Pedido não encontrado.');
    res.json(p);
});
router.post('/assistente/acoes/:id/:decisao', async (req, res) => {
    if (!['confirmar', 'cancelar'].includes(req.params.decisao)) return erro(res, 404, 'Rota não encontrada.');
    try { res.json(await decidirAcao(req.params.id, { confirmar: req.params.decisao === 'confirmar', quem: req.user?.nome_completo })); } catch (e) { erro(res, e.status || 500, e.message); }
});
router.get('/assistente/avisos', async (req, res) => res.json(await avisosDesde(req.query.desde)));

// ---------------------------------------------------------------- Arquivos recebidos no WhatsApp (só com login)
router.get('/midias/config', async (req, res) => res.json({ ...(await lerConfigMidias()), modelos: MODELOS_GROQ }));
router.put('/midias/config', async (req, res) => res.json(await salvarConfigMidias(req.body)));
router.post('/midias/testar-groq', async (req, res) => {
    try { res.json(await testarGroq()); } catch (e) { erro(res, 400, e.message); }
});
router.get('/midias/:chave', async (req, res) => {
    const m = await lerMidia(req.params.chave);
    if (!m) return erro(res, 404, 'Arquivo não encontrado.');
    const nome = (m.nome || `${m.tipo}-${m.id}`).replace(/[^\w.\- ]+/g, '_');
    res.set({ 'Content-Type': m.mime.split(';')[0], 'Content-Disposition': `inline; filename="${nome}"`, 'Cache-Control': 'private, max-age=3600' });
    res.send(Buffer.from(m.dados));
});
router.post('/midias/:chave/transcrever', async (req, res) => {
    try {
        const r = await retranscrever(req.params.chave);
        const m = await lerMidia(req.params.chave);
        if (m?.id_contato && r.transcricao) await atualizarTextoMidia(m.id_contato, m.chave, `[áudio] ${r.transcricao}`);
        res.json(r);
    } catch (e) { erro(res, e.status || 400, e.message); }
});

// ---------------------------------------------------------------- Meta
router.get('/meta/config', async (req, res) => {
    const cfg = await lerConfigMeta();
    res.json({ ...cfg, webhook_url: `${urlPublica(req)}/api/saas-marketing-webhook/meta` });
});
router.put('/meta/config', async (req, res) => res.json(await salvarConfigMeta(req.body)));
router.post('/meta/testar', async (req, res) => {
    try { res.json(await testarMeta()); } catch (e) { erro(res, 400, e.message); }
});

const CHAVE_POSTS_CFG = 'MKT_POSTS_CONFIG';
const lerCfgPosts = async () => {
    const row = await prisma.siteConfig.findUnique({ where: { chave: CHAVE_POSTS_CFG } });
    let v = row?.valor; if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { v = null; } }
    return { ia_publica: !!v?.ia_publica, redes_padrao: Array.isArray(v?.redes_padrao) && v.redes_padrao.length ? v.redes_padrao : ['facebook', 'instagram'] };
};
const comUrl = (req, p) => ({ ...p, imagem_url: urlAbsoluta(p.imagem_url, urlPublica(req)) });

router.get('/posts', async (req, res) => {
    const posts = await prisma.mkt_posts.findMany({ orderBy: { id: 'desc' }, take: 60 });
    res.json(posts.map((p) => comUrl(req, p)));
});

// Plano de publicações: rascunhos e agendados, na ordem das datas
router.get('/posts/plano', async (req, res) => {
    const itens = await prisma.mkt_posts.findMany({ where: { status: { in: ['RASCUNHO', 'AGENDADO'] } }, orderBy: [{ agendado_para: 'asc' }, { id: 'asc' }], take: 100 });
    res.json({ config: await lerCfgPosts(), itens: itens.map((p) => comUrl(req, p)) });
});

router.put('/posts/config', async (req, res) => {
    const atual = await lerCfgPosts();
    const redes = (Array.isArray(req.body?.redes_padrao) ? req.body.redes_padrao : atual.redes_padrao).filter((r) => ['facebook', 'instagram'].includes(r));
    const valor = { ia_publica: req.body?.ia_publica === undefined ? atual.ia_publica : !!req.body.ia_publica, redes_padrao: redes.length ? redes : ['facebook', 'instagram'] };
    await prisma.siteConfig.upsert({ where: { chave: CHAVE_POSTS_CFG }, update: { valor }, create: { chave: CHAVE_POSTS_CFG, id_tenant: 1, valor } });
    res.json(valor);
});

// Editar um post que ainda não saiu (legenda, redes, data)
router.put('/posts/:id', async (req, res) => {
    const p = await prisma.mkt_posts.findUnique({ where: { id: Number(req.params.id) || 0 } });
    if (!p) return erro(res, 404, 'Post não encontrado.');
    if (!['RASCUNHO', 'AGENDADO', 'ERRO'].includes(p.status)) return erro(res, 409, 'Esse post já foi publicado.');
    const b = req.body || {};
    const data = {};
    if (b.legenda !== undefined) { const l = txt(b.legenda, 2200); if (!l) return erro(res, 400, 'Escreva a legenda.'); data.legenda = l; }
    if (b.redes !== undefined) { const r = (Array.isArray(b.redes) ? b.redes : []).filter((x) => ['facebook', 'instagram'].includes(x)); if (!r.length) return erro(res, 400, 'Escolha Facebook, Instagram ou os dois.'); data.redes = r.join(','); }
    if (b.agendado_para !== undefined) {
        const d = b.agendado_para ? new Date(b.agendado_para) : null;
        if (d && Number.isNaN(d.getTime())) return erro(res, 400, 'Data inválida.');
        if (d && p.status === 'AGENDADO' && d < new Date(Date.now() - 60000)) return erro(res, 400, 'Escolha uma data no futuro.');
        data.agendado_para = d;
    }
    res.json(comUrl(req, await prisma.mkt_posts.update({ where: { id: p.id }, data })));
});

// Aprovar o agendamento de um rascunho (passa a sair sozinho na data) ou voltar para rascunho
router.post('/posts/:id/agendar', async (req, res) => {
    const p = await prisma.mkt_posts.findUnique({ where: { id: Number(req.params.id) || 0 } });
    if (!p) return erro(res, 404, 'Post não encontrado.');
    if (p.status !== 'RASCUNHO') return erro(res, 409, 'Só dá para agendar um rascunho.');
    if (!p.agendado_para || p.agendado_para < new Date(Date.now() - 60000)) return erro(res, 400, 'Escolha uma data no futuro antes de agendar.');
    res.json(comUrl(req, await prisma.mkt_posts.update({ where: { id: p.id }, data: { status: 'AGENDADO' } })));
});
router.post('/posts/:id/desagendar', async (req, res) => {
    const p = await prisma.mkt_posts.findUnique({ where: { id: Number(req.params.id) || 0 } });
    if (!p) return erro(res, 404, 'Post não encontrado.');
    if (p.status !== 'AGENDADO') return erro(res, 409, 'Esse post não está agendado.');
    res.json(comUrl(req, await prisma.mkt_posts.update({ where: { id: p.id }, data: { status: 'RASCUNHO' } })));
});

// Trocar a data de dois posts da fila (subir/descer)
router.post('/posts/trocar', async (req, res) => {
    const [a, b] = await Promise.all([Number(req.body?.a) || 0, Number(req.body?.b) || 0].map((id) => prisma.mkt_posts.findUnique({ where: { id } })));
    if (!a || !b) return erro(res, 404, 'Post não encontrado.');
    if (![a, b].every((p) => ['RASCUNHO', 'AGENDADO'].includes(p.status))) return erro(res, 409, 'Só dá para reordenar posts que ainda não saíram.');
    await prisma.$transaction([
        prisma.mkt_posts.update({ where: { id: a.id }, data: { agendado_para: b.agendado_para } }),
        prisma.mkt_posts.update({ where: { id: b.id }, data: { agendado_para: a.agendado_para } }),
    ]);
    res.json({ ok: true });
});

// Pedir para a IA gerar posts (roda no programa do vendedor IA, no computador do dono)
router.post('/posts/gerar', async (req, res) => {
    const agente = AGENTES.includes(req.body?.agente) ? req.body.agente : 'claude';
    const quantos = Math.min(Math.max(Number(req.body?.quantidade) || 4, 1), 14);
    const dias = Math.min(Math.max(Number(req.body?.dias) || 14, 1), 60);
    const tema = txt(req.body?.tema, 600);
    const runner = await statusRunner();
    if (!runner.ligado) return erro(res, 409, 'O programa do vendedor IA não está ligado no seu computador. Abra o terminal e rode: node "Motor de skills/bin/vendedor-ia.js"');
    if (!runner.agentes.includes(agente)) return erro(res, 409, `O ${agente === 'claude' ? 'Claude Code' : 'Antigravity'} não foi encontrado no computador do programa.`);
    if (!runner.tipos.includes('posts')) return erro(res, 409, 'O programa do vendedor IA está numa versão antiga. Feche ele (Ctrl+C) e abra de novo.');
    try {
        const rodada = await pedirRodada({
            agente, tipo: 'posts', quem: req.user?.nome_completo || 'Dono',
            tarefa: `Monte ${quantos} posts para os próximos ${dias} dias.${tema ? ` Tema ou pedido do dono: ${tema}` : ''}`,
        });
        res.status(201).json(rodada);
    } catch (e) { erro(res, e.status || 500, e.message); }
});

router.post('/posts', async (req, res) => {
    const b = req.body || {};
    const legenda = txt(b.legenda, 2200);
    const imagem = txt(b.imagem_url, 500);
    const redes = (Array.isArray(b.redes) ? b.redes : []).filter((r) => ['facebook', 'instagram'].includes(r));
    if (!legenda || !imagem) return erro(res, 400, 'Envie a imagem e escreva a legenda.');
    if (!redes.length) return erro(res, 400, 'Escolha Facebook, Instagram ou os dois.');
    const agendado = b.agendado_para ? new Date(b.agendado_para) : null;
    if (agendado && (Number.isNaN(agendado.getTime()) || agendado < new Date(Date.now() - 60000))) return erro(res, 400, 'Escolha uma data no futuro.');
    const post = await prisma.mkt_posts.create({ data: { legenda, imagem_url: imagem, redes: redes.join(','), agendado_para: agendado, status: agendado ? 'AGENDADO' : 'RASCUNHO' } });
    if (agendado) return res.status(201).json(post);
    try { res.status(201).json(await publicarPost(post.id)); } catch (e) {
        const p = await prisma.mkt_posts.update({ where: { id: post.id }, data: { status: 'ERRO', erro: String(e.message).slice(0, 500) } });
        res.status(201).json(p);
    }
});

router.post('/posts/:id/publicar', async (req, res) => {
    try { res.json(await publicarPost(Number(req.params.id))); } catch (e) { erro(res, 400, e.message); }
});

router.delete('/posts/:id', async (req, res) => {
    const p = await prisma.mkt_posts.findUnique({ where: { id: Number(req.params.id) } });
    if (!p) return erro(res, 404, 'Post não encontrado.');
    if (p.status === 'PUBLICANDO') return erro(res, 409, 'O post está sendo publicado agora.');
    await prisma.mkt_posts.delete({ where: { id: p.id } });
    res.json({ ok: true, aviso: p.fb_post_id || p.ig_media_id ? 'Apagado só daqui: o post continua no Facebook e no Instagram.' : null });
});

// ---------------------------------------------------------------- Atendimento (canal / CRM por setores)
const quemAtende = (req) => String(req.user?.nome_completo || req.user?.nome || req.user?.email || 'Dono').slice(0, 120);
const acharContato = async (req, res) => {
    const c = await prisma.mkt_contatos.findUnique({ where: { id: Number(req.params.id) || 0 } });
    if (!c) erro(res, 404, 'Contato não encontrado.');
    return c;
};

router.get('/atendimento/config', async (req, res) => {
    const cfg = await lerConfigAtendimento();
    res.json({ ...cfg, previa_menu: menuTexto(cfg) });
});
router.put('/atendimento/config', async (req, res) => {
    const cfg = await salvarConfigAtendimento(req.body || {});
    res.json({ ...cfg, previa_menu: menuTexto(cfg) });
});

router.get('/atendimento/conversas', async (req, res) => {
    const setor = String(req.query.setor || '');
    const situacao = String(req.query.situacao || 'ABERTAS');
    const busca = txt(req.query.busca, 80);
    const where = {};
    if (setor === 'SEM_SETOR') where.setor = null;
    else if (SETOR_IDS.includes(setor)) where.setor = setor;
    if (situacao === 'ABERTAS') where.atendimento = { in: ['MENU', 'AGUARDANDO', 'EM_ATENDIMENTO'] };
    else if (SITUACOES.includes(situacao)) where.atendimento = situacao;
    else where.ultima_mensagem_em = { not: null };
    if (busca) {
        const dig = busca.replace(/\D/g, '');
        where.OR = [{ nome: { contains: busca } }, { empresa: { contains: busca } }, ...(dig.length >= 4 ? [{ telefone: { contains: dig } }] : [])];
    }
    const [itens, contagem] = await Promise.all([
        prisma.mkt_contatos.findMany({
            where, take: 100,
            orderBy: [{ ultima_mensagem_em: { sort: 'desc', nulls: 'last' } }],
            select: { id: true, nome: true, telefone: true, empresa: true, etapa: true, setor: true, atendimento: true, atendente: true, nao_lidas: true, ultima_mensagem: true, ultima_mensagem_em: true, optout: true, etiquetas: true },
        }),
        prisma.mkt_contatos.groupBy({ by: ['setor', 'atendimento'], where: { atendimento: { in: ['MENU', 'AGUARDANDO', 'EM_ATENDIMENTO'] } }, _count: { _all: true }, _sum: { nao_lidas: true } }),
    ]);
    const porSetor = {};
    for (const g of contagem) {
        const k = g.setor || (g.atendimento === 'MENU' ? 'MENU' : 'SEM_SETOR');
        porSetor[k] = porSetor[k] || { abertas: 0, nao_lidas: 0 };
        porSetor[k].abertas += g._count._all;
        porSetor[k].nao_lidas += g._sum.nao_lidas || 0;
    }
    res.json({ itens, por_setor: porSetor });
});

router.post('/atendimento/:id/responder', async (req, res) => {
    const c = await acharContato(req, res); if (!c) return;
    const texto = txt(req.body?.texto, 4000);
    if (!texto) return erro(res, 400, 'Escreva a mensagem.');
    try {
        await enviarWhatsapp(c.telefone, texto);
        await registrarSaida(c, texto, quemAtende(req), { assumir: true });
        res.json({ ok: true });
    } catch (e) { erro(res, 400, e.message); }
});

router.post('/atendimento/:id/assumir', async (req, res) => {
    const c = await acharContato(req, res); if (!c) return;
    res.json(await prisma.mkt_contatos.update({ where: { id: c.id }, data: { atendimento: 'EM_ATENDIMENTO', atendente: quemAtende(req), nao_lidas: 0 } }));
});

router.post('/atendimento/:id/transferir', async (req, res) => {
    const c = await acharContato(req, res); if (!c) return;
    const setor = String(req.body?.setor || '');
    if (!SETOR_IDS.includes(setor)) return erro(res, 400, 'Setor inválido.');
    const cfg = await lerConfigAtendimento();
    const nome = cfg.setores.find((x) => x.id === setor)?.nome || setor;
    const nota = `[${new Date().toLocaleString('pt-BR', { timeZone: 'America/Manaus' })} - ${quemAtende(req)}] Transferido para ${nome}`;
    res.json(await prisma.mkt_contatos.update({
        where: { id: c.id },
        data: { setor, atendimento: 'AGUARDANDO', atendente: null, observacao: c.observacao ? `${c.observacao}\n${nota}` : nota },
    }));
});

router.post('/atendimento/:id/encerrar', async (req, res) => {
    const c = await acharContato(req, res); if (!c) return;
    const cfg = await lerConfigAtendimento();
    let aviso = null;
    if (req.body?.avisar !== false && cfg.encerramento && !c.optout) {
        try { await enviarWhatsapp(c.telefone, cfg.encerramento); await registrarSaida(c, cfg.encerramento, 'bot'); } catch (e) { aviso = `Encerrado, mas a mensagem de encerramento não saiu: ${e.message}`; }
    }
    const atualizado = await prisma.mkt_contatos.update({ where: { id: c.id }, data: { atendimento: 'ENCERRADO', atendente: null, nao_lidas: 0 } });
    res.json({ ...atualizado, aviso });
});

router.post('/atendimento/:id/lida', async (req, res) => {
    const c = await acharContato(req, res); if (!c) return;
    await prisma.mkt_contatos.update({ where: { id: c.id }, data: { nao_lidas: 0 } });
    res.json({ ok: true });
});

// ---------------------------------------------------------------- Vendedores IA (Claude e Antigravity)
router.get('/contatos/:id/conversa', async (req, res) => {
    res.json(await lerConversa(Number(req.params.id)));
});

router.get('/ia/fila', async (req, res) => {
    const fila = await lerFila();
    const ids = [...new Set(fila.map((f) => f.id_contato))];
    const contatos = ids.length ? await prisma.mkt_contatos.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true, telefone: true, etapa: true, empresa: true, optout: true } }) : [];
    const porId = Object.fromEntries(contatos.map((c) => [c.id, c]));
    const status = String(req.query.status || '');
    const itens = fila
        .filter((f) => !status || f.status === status)
        .sort((a, b) => String(b.criado_em).localeCompare(String(a.criado_em)))
        .slice(0, 100)
        .map((f) => ({ ...f, contato: porId[f.id_contato] || null }));
    res.json({ aguardando: fila.filter((f) => f.status === 'AGUARDANDO').length, itens });
});

const decidir = (aprovar) => async (req, res) => {
    try {
        const quem = req.user?.nome_completo || req.user?.email || 'dono';
        const texto = aprovar ? txt(req.body?.texto, 4000) : null;
        res.json(await decidirRascunho(String(req.params.id), { aprovar, texto, quem }));
    } catch (e) { erro(res, e.status || 500, e.message); }
};
router.post('/ia/fila/:id/aprovar', decidir(true));
router.post('/ia/fila/:id/recusar', decidir(false));

// Botão "Rodar vendedor IA"
router.get('/ia/rodadas', async (req, res) => {
    const [rodadas, runner] = await Promise.all([lerRodadas(), statusRunner()]);
    res.json({ runner, rodadas: rodadas.slice(-15).reverse() });
});
router.post('/ia/rodadas', async (req, res) => {
    const agente = String(req.body?.agente || '');
    if (!AGENTES.includes(agente)) return erro(res, 400, 'Escolha o Claude ou o Antigravity.');
    const runner = await statusRunner();
    if (!runner.ligado) return erro(res, 409, 'O programa do vendedor IA não está ligado no seu computador. Abra o terminal e rode: node "Motor de skills/bin/vendedor-ia.js"');
    if (!runner.agentes.includes(agente)) return erro(res, 409, `O ${agente === 'claude' ? 'Claude Code' : 'Antigravity'} não foi encontrado no computador onde o programa está rodando.`);
    try {
        res.status(201).json(await pedirRodada({ agente, tarefa: txt(req.body?.tarefa, 500), quem: req.user?.nome_completo || 'Dono' }));
    } catch (e) { erro(res, e.status || 500, e.message); }
});
// Nova abordagem: o dono informa um número e a IA inicia a conversa de venda
router.post('/ia/abordagem', async (req, res) => {
    const telefone = normalizarTelefone(req.body?.telefone);
    if (!telefone) return erro(res, 400, 'Número inválido. Use DDD + número, por exemplo (92) 99999-9999.');
    const agente = AGENTES.includes(req.body?.agente) ? req.body.agente : 'claude';
    const nome = txt(req.body?.nome, 150);
    const empresa = txt(req.body?.empresa, 150);
    const contexto = txt(req.body?.contexto, 800);
    const runner = await statusRunner();
    if (!runner.ligado) return erro(res, 409, 'O programa do vendedor IA não está ligado no seu computador. Abra o terminal e rode: node "Motor de skills/bin/vendedor-ia.js"');
    if (!runner.agentes.includes(agente)) return erro(res, 409, `O ${agente === 'claude' ? 'Claude Code' : 'Antigravity'} não foi encontrado no computador do programa.`);

    let contato = await prisma.mkt_contatos.findUnique({ where: { telefone } });
    if (contato?.optout) return erro(res, 409, 'Este número pediu para não receber mensagens da Azun.');
    if (contato?.atendimento === 'EM_ATENDIMENTO' && contato.atendente && !AGENTES.includes(String(contato.atendente).toLowerCase())) {
        return erro(res, 409, `${contato.atendente} já está atendendo este número.`);
    }
    const quem = req.user?.nome_completo || 'Dono';
    const nota = `[${new Date().toLocaleString('pt-BR', { timeZone: 'America/Manaus' })} - ${quem}] Nova abordagem pela IA (${agente}).${contexto ? ` Contexto: ${contexto}` : ''}`;
    const dados = { setor: 'COMERCIAL', atendimento: 'EM_ATENDIMENTO', atendente: agente, ...(nome ? { nome } : {}), ...(empresa ? { empresa } : {}) };
    contato = contato
        ? await prisma.mkt_contatos.update({ where: { id: contato.id }, data: { ...dados, observacao: contato.observacao ? `${contato.observacao}\n${nota}` : nota } })
        : await prisma.mkt_contatos.create({ data: { telefone, origem: 'MANUAL', etapa: 'NOVO', observacao: nota, ...dados } });
    try {
        const rodada = await pedirRodada({
            agente, quem,
            tarefa: `Inicie a abordagem do lead #${contato.id} (ele ainda não conversou com a Azun). Siga a seção "Nova abordagem" do manual.${contexto ? ` O que o dono sabe dele: ${contexto}` : ''}`,
        });
        res.status(201).json({ contato, rodada });
    } catch (e) { erro(res, e.status || 500, e.status === 409 ? 'O vendedor IA está ocupado com outra rodada. Tente de novo em 1 minuto.' : e.message); }
});

router.post('/ia/rodadas/:id/reenviar', async (req, res) => {
    const runner = await statusRunner();
    if (!runner.ligado) return erro(res, 409, 'O programa do vendedor IA não está ligado no seu computador.');
    const agente = AGENTES.includes(req.body?.agente) ? req.body.agente : undefined;
    if (agente && !runner.agentes.includes(agente)) return erro(res, 409, `O ${agente === 'claude' ? 'Claude Code' : 'Antigravity'} não foi encontrado no computador do programa.`);
    try { res.status(201).json(await reenviarRodada(String(req.params.id), { quem: req.user?.nome_completo || 'Dono', agente })); } catch (e) { erro(res, e.status || 500, e.message); }
});

router.post('/ia/rodadas/:id/cancelar', async (req, res) => {
    try { res.json(await cancelarRodada(String(req.params.id))); } catch (e) { erro(res, e.status || 500, e.message); }
});

router.get('/resumo', async (req, res) => {
    const [porEtapa, total, optout, campanhasAtivas, fila, naoLidas] = await Promise.all([
        prisma.mkt_contatos.groupBy({ by: ['etapa'], _count: { _all: true } }),
        prisma.mkt_contatos.count(),
        prisma.mkt_contatos.count({ where: { optout: true } }),
        prisma.mkt_campanhas.count({ where: { status: { in: ['ENVIANDO', 'AGENDADA'] } } }),
        lerFila(),
        prisma.mkt_contatos.aggregate({ where: { atendimento: { in: ['MENU', 'AGUARDANDO', 'EM_ATENDIMENTO'] } }, _sum: { nao_lidas: true } }),
    ]);
    res.json({ total, optout, campanhas_ativas: campanhasAtivas, ia_aguardando: fila.filter((f) => f.status === 'AGUARDANDO').length, nao_lidas: naoLidas._sum.nao_lidas || 0, etapas: Object.fromEntries(porEtapa.map((e) => [e.etapa, e._count._all])) });
});

export default router;
