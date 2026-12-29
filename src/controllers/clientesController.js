// =============================================================================
// Cadastro único de clientes (tela "Cadastro de clientes")
// -----------------------------------------------------------------------------
// O cliente é o mesmo do site, do PDV, do Novo pedido e do crediário (usuarios).
// Os dados para nota fiscal ficam em fiscal_destinatarios, ligados por id_usuario,
// e continuam aparecendo em "Emitir NF-e".
// =============================================================================
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { cpf as validaCpf, cnpj as validaCnpj } from 'cpf-cnpj-validator';
import prisma from '../config/prisma.js';
import { Prisma } from '@prisma/client';
import { encrypt, decrypt } from '../utils/crypto.js';
import crediario from '../services/crediarioService.js';
import { buscarEnderecoPorCep } from '../services/viacepService.js';

const EMAIL_FICTICIO = /@(cliente\.sem\.email|pdv\.padrao)$/i;
const so = (v) => String(v || '').replace(/\D/g, '');
const txt = (v, max = 255) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const erro = (status, message) => Object.assign(new Error(message), { status });
const falha = (res, e, ctx) => {
    if (e.status) return res.status(e.status).json({ message: e.message });
    console.error(`[Clientes] ${ctx}:`, e);
    return res.status(500).json({ message: 'Erro no cadastro de clientes.' });
};
// O Prisma do servidor precisa ter sido gerado com o campo novo (id_usuario em fiscal_destinatarios)
const prismaAtualizado = () => {
    try { return Prisma.dmmf.datamodel.models.find(m => m.name === 'fiscal_destinatarios').fields.some(c => c.name === 'id_usuario'); }
    catch { return true; }
};
const MSG_PRISMA = 'O cadastro de clientes precisa que o servidor seja atualizado: pare o backend, rode "npx prisma generate --schema=src/prisma/schema.prisma" e inicie de novo.';

const dec = (v) => { try { return v ? decrypt(v) : null; } catch { return null; } };

const documentoValido = (doc) => (doc.length === 11 ? validaCpf.isValid(doc) : doc.length === 14 ? validaCnpj.isValid(doc) : false);
const formatarDoc = (doc) => doc.length === 11
    ? doc.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')
    : doc.length === 14 ? doc.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5') : doc;

// Liga os "clientes para nota" antigos ao cliente da loja (pelo CPF/CNPJ). Se não existir, cria.
export const sincronizarDestinatarios = async (id_tenant) => {
    const soltos = await prisma.fiscal_destinatarios.findMany({ where: { tenant_id: String(id_tenant), id_usuario: null } });
    for (const d of soltos) {
        const doc = so(d.cpf_cnpj);
        let u = doc ? await prisma.usuarios.findFirst({ where: { id_tenant, cpf_criptografado: encrypt(doc) } }) : null;
        if (!u) {
            const emailLivre = d.email && !(await prisma.usuarios.findFirst({ where: { id_tenant, email: d.email } }));
            u = await prisma.usuarios.create({
                data: {
                    id_tenant, nome_completo: d.razao_social,
                    email: emailLivre ? d.email : `cliente.${doc || crypto.randomUUID().slice(0, 8)}.${Date.now()}@cliente.sem.email`,
                    hash_senha: await bcrypt.hash(crypto.randomUUID(), 10),
                    cpf_criptografado: doc ? encrypt(doc) : null, score_reputacao: 50, criado_em: new Date()
                }
            });
        }
        await prisma.fiscal_destinatarios.update({ where: { id: d.id }, data: { id_usuario: u.id_usuario } });
    }
    return soltos.length;
};

const montarCliente = (u, dest, cred) => {
    const doc = so(dec(u.cpf_criptografado));
    return {
        id_usuario: u.id_usuario,
        nome: u.nome_completo,
        email: EMAIL_FICTICIO.test(u.email) ? '' : u.email,
        cpf_cnpj: doc ? formatarDoc(doc) : '',
        telefone: dec(u.telefone_criptografado) || '',
        criado_em: u.criado_em || u.data_criacao,
        total_pedidos_pagos: u.total_pedidos_pagos || 0,
        nota: dest ? {
            id: dest.id, ie: dest.ie || '', tipo_contribuinte: dest.tipo_contribuinte,
            logradouro: dest.logradouro, numero: dest.numero, bairro: dest.bairro, cep: dest.cep,
            municipio: dest.municipio, uf: dest.uf, codigo_municipio_ibge: dest.codigo_municipio_ibge
        } : null,
        crediario: cred
    };
};

// GET /clientes?q=
export const listarClientes = async (req, res) => {
    try {
        if (!prismaAtualizado()) return res.status(503).json({ message: MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        await sincronizarDestinatarios(id_tenant);
        const q = String(req.query.q || '').trim();
        // Fora da lista: "Consumidor Final", usuários internos do sistema e o login do dono da loja
        const loja = await prisma.tenants.findUnique({ where: { id: id_tenant }, select: { email: true } });
        const usuarios = (await prisma.usuarios.findMany({
            where: { id_tenant, NOT: [{ email: { endsWith: '@pdv.padrao' } }, { email: { endsWith: '@sistema.interno' } }] },
            orderBy: { nome_completo: 'asc' }, take: 1000
        })).filter(u => !loja?.email || u.email.toLowerCase() !== String(loja.email).toLowerCase());
        const dests = await prisma.fiscal_destinatarios.findMany({ where: { tenant_id: String(id_tenant), id_usuario: { not: null } } });
        const credOk = crediario.crediarioDisponivel();
        const [config, fins, cadastros] = credOk
            ? await Promise.all([crediario.getConfig(id_tenant), crediario.finalizadorasCrediario(id_tenant), prisma.crediario_clientes.findMany({ where: { id_tenant } })])
            : [null, [], []];

        let lista = usuarios.map(u => ({ u, dest: dests.find(d => d.id_usuario === u.id_usuario) || null, cad: cadastros.find(c => c.id_usuario === u.id_usuario) || null }));
        if (q) {
            const qn = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            const qd = so(q);
            lista = lista.filter(({ u }) => {
                const nome = `${u.nome_completo} ${u.email}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                if (nome.includes(qn)) return true;
                if (qd.length >= 3) return so(dec(u.cpf_criptografado)).includes(qd) || so(dec(u.telefone_criptografado)).includes(qd);
                return false;
            });
        }
        const clientes = [];
        for (const { u, dest, cad } of lista) {
            let cred = null;
            if (credOk && cad) {
                const r = await crediario.resumoCliente(id_tenant, u.id_usuario, { config, fins, cadastro: cad });
                cred = { limite: r.limite, usado: r.usado, disponivel: r.disponivel, bloqueado: r.bloqueado, parcelas_atrasadas: r.parcelas_atrasadas };
            }
            clientes.push(montarCliente(u, dest, cred));
        }
        res.json({
            crediario_disponivel: credOk,
            totais: {
                clientes: usuarios.length,
                com_nota: dests.length,
                no_crediario: cadastros.length
            },
            clientes
        });
    } catch (e) { return falha(res, e, 'listar'); }
};

// GET /clientes/:id
export const obterCliente = async (req, res) => {
    try {
        if (!prismaAtualizado()) return res.status(503).json({ message: MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const u = await prisma.usuarios.findFirst({ where: { id_usuario: Number(req.params.id), id_tenant } });
        if (!u || EMAIL_FICTICIO.test(u.email) && u.email.endsWith('@pdv.padrao')) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        const dest = await prisma.fiscal_destinatarios.findFirst({ where: { tenant_id: String(id_tenant), id_usuario: u.id_usuario } });
        let cred = null;
        if (crediario.crediarioDisponivel()) {
            const r = await crediario.resumoCliente(id_tenant, u.id_usuario);
            cred = r.cadastrado ? r : null;
        }
        res.json({ ...montarCliente(u, dest, cred), crediario_disponivel: crediario.crediarioDisponivel() });
    } catch (e) { return falha(res, e, 'obter'); }
};

// Valida e monta os dados vindos da tela
const lerDados = async (body, id_tenant, idAtual = null) => {
    const nome = txt(body.nome, 255);
    if (!nome) throw erro(400, 'Informe o nome do cliente.');
    const doc = so(body.cpf_cnpj);
    if (doc && !documentoValido(doc)) throw erro(400, 'CPF ou CNPJ inválido.');
    if (doc) {
        const outro = await prisma.usuarios.findFirst({ where: { id_tenant, cpf_criptografado: encrypt(doc), ...(idAtual && { NOT: { id_usuario: idAtual } }) } });
        if (outro) throw erro(409, `Já existe um cliente com este CPF/CNPJ: ${outro.nome_completo}.`);
    }
    const email = txt(body.email, 255)?.toLowerCase() || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw erro(400, 'E-mail inválido.');
    if (email) {
        const outro = await prisma.usuarios.findFirst({ where: { id_tenant, email, ...(idAtual && { NOT: { id_usuario: idAtual } }) } });
        if (outro) throw erro(409, `Este e-mail já é de outro cliente: ${outro.nome_completo}.`);
    }
    const telefone = so(body.telefone);
    let nota = null;
    if (body.nota) {
        const n = body.nota;
        if (!doc) throw erro(400, 'Para emitir nota, informe o CPF ou CNPJ.');
        const obrig = { logradouro: 'endereço', numero: 'número', bairro: 'bairro', municipio: 'cidade', uf: 'estado', cep: 'CEP', codigo_municipio_ibge: 'código IBGE da cidade' };
        for (const [k, nomeCampo] of Object.entries(obrig)) if (!txt(n[k])) throw erro(400, `Dados para nota: falta o ${nomeCampo}.`);
        if (so(n.codigo_municipio_ibge).length !== 7) throw erro(400, 'Código IBGE da cidade deve ter 7 números (busque pelo CEP).');
        const tipo = ['NAO_CONTRIBUINTE', 'CONTRIBUINTE', 'ISENTO'].includes(n.tipo_contribuinte) ? n.tipo_contribuinte : 'NAO_CONTRIBUINTE';
        if (tipo === 'CONTRIBUINTE' && !txt(n.ie)) throw erro(400, 'Contribuinte precisa da Inscrição Estadual.');
        nota = {
            cpf_cnpj: doc, razao_social: nome, ie: txt(n.ie, 20), tipo_contribuinte: tipo, email,
            logradouro: txt(n.logradouro), numero: txt(n.numero, 20), bairro: txt(n.bairro, 100),
            municipio: txt(n.municipio, 100), uf: String(n.uf).trim().toUpperCase().slice(0, 2),
            cep: so(n.cep).slice(0, 8), codigo_municipio_ibge: so(n.codigo_municipio_ibge)
        };
    }
    return { nome, doc, email, telefone, nota };
};

const gravarNota = async (id_tenant, id_usuario, nota, doc) => {
    const atual = await prisma.fiscal_destinatarios.findFirst({ where: { tenant_id: String(id_tenant), id_usuario } });
    if (!nota) {
        if (atual) await prisma.fiscal_destinatarios.delete({ where: { id: atual.id } });
        return;
    }
    // CPF/CNPJ é único por loja na tabela de notas: reaproveita registro antigo solto
    const mesmoDoc = await prisma.fiscal_destinatarios.findFirst({ where: { tenant_id: String(id_tenant), cpf_cnpj: doc } });
    const alvo = atual || mesmoDoc;
    if (alvo && mesmoDoc && atual && mesmoDoc.id !== atual.id) await prisma.fiscal_destinatarios.delete({ where: { id: mesmoDoc.id } });
    if (alvo) await prisma.fiscal_destinatarios.update({ where: { id: alvo.id }, data: { ...nota, id_usuario } });
    else await prisma.fiscal_destinatarios.create({ data: { ...nota, tenant_id: String(id_tenant), id_usuario } });
};

// POST /clientes
export const criarCliente = async (req, res) => {
    try {
        if (!prismaAtualizado()) return res.status(503).json({ message: MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const d = await lerDados(req.body || {}, id_tenant);
        const u = await prisma.usuarios.create({
            data: {
                id_tenant, nome_completo: d.nome,
                email: d.email || `cliente.${d.doc || 'sem-doc'}.${Date.now()}@cliente.sem.email`,
                hash_senha: await bcrypt.hash(crypto.randomUUID(), 10),
                cpf_criptografado: d.doc ? encrypt(d.doc) : null,
                telefone_criptografado: d.telefone ? encrypt(d.telefone) : null,
                score_reputacao: 50, criado_em: new Date()
            }
        });
        await gravarNota(id_tenant, u.id_usuario, d.nota, d.doc);
        res.status(201).json({ message: `Cliente ${d.nome} cadastrado.`, id_usuario: u.id_usuario });
    } catch (e) { return falha(res, e, 'criar'); }
};

// PUT /clientes/:id
export const atualizarCliente = async (req, res) => {
    try {
        if (!prismaAtualizado()) return res.status(503).json({ message: MSG_PRISMA });
        const id_tenant = Number(req.tenantId);
        const u = await prisma.usuarios.findFirst({ where: { id_usuario: Number(req.params.id), id_tenant } });
        if (!u || u.email.endsWith('@pdv.padrao')) return res.status(404).json({ message: 'Cliente não encontrado nesta loja.' });
        const d = await lerDados(req.body || {}, id_tenant, u.id_usuario);
        await prisma.usuarios.update({
            where: { id_usuario: u.id_usuario },
            data: {
                nome_completo: d.nome,
                // e-mail em branco mantém o atual (o cliente pode usar para entrar no site)
                ...(d.email && { email: d.email }),
                // campo que não veio na requisição fica como está
                ...(req.body.cpf_cnpj !== undefined && { cpf_criptografado: d.doc ? encrypt(d.doc) : null }),
                ...(req.body.telefone !== undefined && { telefone_criptografado: d.telefone ? encrypt(d.telefone) : null })
            }
        });
        await gravarNota(id_tenant, u.id_usuario, d.nota, d.doc);
        res.json({ message: `Cliente ${d.nome} atualizado.` });
    } catch (e) { return falha(res, e, 'atualizar'); }
};

// GET /clientes/cep/:cep — endereço e código IBGE
export const consultarCep = async (req, res) => {
    try {
        const r = await buscarEnderecoPorCep(String(req.params.cep || ''));
        res.json(r);
    } catch (e) {
        res.status(400).json({ message: e.message || 'CEP não encontrado.' });
    }
};
