// Nota da venda: NFC-e, NF-e ou NFS-e de uma venda já feita no caixa (PDV de computador, PDV web e Gestor).
// Regras:
// - Uma venda tem no máximo UMA nota de produto (NFC-e ou NF-e). Se já tem uma, a outra é recusada
//   com a explicação do que fazer.
// - NF-e precisa de cliente com os "Dados para nota" completos (CPF/CNPJ e endereço com código IBGE).
//   Nunca inventa endereço.
// - Itens do tipo Serviço não entram na NF-e: vão na NFS-e.
// - Cada nota respeita o plano da loja (módulos FISCAL e NFSE).
import prisma from '../../../config/prisma.js';
import { lojaPodeUsarModulo } from '../../../services/planoModulosService.js';
import { NFSeService, ErroNFSe } from '../nfse/NFSeService.js';
import { processarEmissaoFiscalVendaPDV } from '../../../controllers/vendaslocais/pdvController.js';

export class ErroNotaVenda extends Error {
    constructor(message, status = 422) { super(message); this.status = status; }
}

const so = (v) => String(v ?? '').replace(/\D/g, '');
const ATIVAS_PRODUTO = ['AUTORIZADA', 'PROCESSANDO', 'CONTINGENCIA'];
const ATIVAS_NFSE = ['AUTORIZADA', 'PROCESSANDO', 'SEM_RESPOSTA'];

const nomeModelo = (m) => (String(m) === '55' ? 'NF-e' : 'NFC-e');

// Falta algum dado obrigatório da NF-e no cliente da nota?
export const faltasDestinatario = (d) => {
    if (!d) return ['cliente com os dados para nota'];
    const f = [];
    const doc = so(d.cpf_cnpj);
    if (doc.length !== 11 && doc.length !== 14) f.push('CPF ou CNPJ');
    if (!String(d.logradouro || '').trim() || /nao informado/i.test(d.logradouro)) f.push('endereço');
    if (!String(d.numero || '').trim()) f.push('número');
    if (!String(d.bairro || '').trim()) f.push('bairro');
    if (!String(d.municipio || '').trim()) f.push('cidade');
    if (String(d.uf || '').trim().length !== 2) f.push('estado');
    if (so(d.cep).length !== 8) f.push('CEP');
    if (so(d.codigo_municipio_ibge).length !== 7) f.push('código IBGE da cidade');
    if (d.tipo_contribuinte === 'CONTRIBUINTE' && !String(d.ie || '').trim()) f.push('inscrição estadual');
    return f;
};

const resumoDestinatario = (d) => d && ({
    id: d.id,
    nome: d.razao_social,
    documento: d.cpf_cnpj,
    cidade: d.municipio ? `${d.municipio}/${d.uf}` : null,
    faltando: faltasDestinatario(d),
});

async function carregarPedido(tenantId, idPedido) {
    const pedido = await prisma.pedidos.findFirst({
        where: { id_pedido: Number(idPedido), id_tenant: Number(tenantId) },
        include: { pedido_items: true, usuarios: true },
    });
    if (!pedido) throw new ErroNotaVenda('Venda não encontrada nesta loja.', 404);
    const ids = [...new Set(pedido.pedido_items.map((i) => i.id_produto).filter(Boolean))];
    const produtos = ids.length
        ? await prisma.produtos.findMany({ where: { id_produto: { in: ids }, id_tenant: Number(tenantId) }, select: { id_produto: true, tipo_produto: true } })
        : [];
    const tipo = new Map(produtos.map((p) => [p.id_produto, p.tipo_produto]));
    const itens = pedido.pedido_items.filter((i) => !i.deletado_em);
    return {
        pedido,
        itensProduto: itens.filter((i) => tipo.get(i.id_produto) !== 'SERVICO'),
        itensServico: itens.filter((i) => tipo.get(i.id_produto) === 'SERVICO'),
    };
}

async function destinatarioDoPedido(tenantId, pedido, destinatarioId) {
    const tid = String(tenantId);
    if (destinatarioId) {
        const d = await prisma.fiscal_destinatarios.findFirst({ where: { id: String(destinatarioId), tenant_id: tid } });
        if (!d) throw new ErroNotaVenda('Cliente da nota não encontrado nesta loja.', 404);
        return d;
    }
    if (!pedido.id_usuario) return null;
    return prisma.fiscal_destinatarios.findFirst({ where: { tenant_id: tid, id_usuario: pedido.id_usuario } });
}

async function notasDaVenda(tenantId, idPedido) {
    const tid = String(tenantId);
    const [produto, servico] = await Promise.all([
        prisma.fiscal_notas.findMany({
            where: { tenant_id: tid, id_pedido: Number(idPedido) },
            orderBy: { created_at: 'desc' },
            select: { id: true, modelo: true, numero: true, status: true, chave_acesso: true, ambiente: true, motivo_status_sefaz: true, data_autorizacao: true, created_at: true },
        }),
        prisma.fiscal_nfse.findMany({
            where: { tenant_id: tid, id_pedido: Number(idPedido) },
            orderBy: { created_at: 'desc' },
            select: { id: true, numero: true, numero_nfse: true, status: true, chave_acesso: true, ambiente: true, motivo: true, data_autorizacao: true, created_at: true },
        }),
    ]);
    return [
        ...produto.map((n) => ({
            tipo: String(n.modelo) === '55' ? 'NFE' : 'NFCE', id: n.id, numero: n.numero, status: n.status,
            chave_acesso: n.chave_acesso, ambiente: n.ambiente, motivo: n.motivo_status_sefaz || null,
            data_autorizacao: n.data_autorizacao, criada_em: n.created_at,
        })),
        ...servico.map((n) => ({
            tipo: 'NFSE', id: n.id, numero: n.numero_nfse ? Number(n.numero_nfse) : n.numero, status: n.status,
            chave_acesso: n.chave_acesso, ambiente: n.ambiente, motivo: n.motivo || null,
            data_autorizacao: n.data_autorizacao, criada_em: n.created_at,
        })),
    ];
}

// O que esta venda pode receber de nota, e por quê não quando não pode
export async function opcoesNotaDaVenda(tenantId, idPedido) {
    const { pedido, itensProduto, itensServico } = await carregarPedido(tenantId, idPedido);
    const notas = await notasDaVenda(tenantId, idPedido);
    const [fiscal, nfse] = await Promise.all([lojaPodeUsarModulo(tenantId, 'FISCAL'), lojaPodeUsarModulo(tenantId, 'NFSE')]);
    const produtoAtiva = notas.find((n) => n.tipo !== 'NFSE' && ATIVAS_PRODUTO.includes(n.status));
    const servicoAtiva = notas.find((n) => n.tipo === 'NFSE' && ATIVAS_NFSE.includes(n.status));
    const dest = await destinatarioDoPedido(tenantId, pedido, null);

    const motivoProduto = !fiscal.ok ? fiscal.message
        : !itensProduto.length ? 'Esta venda só tem serviços: use a NFS-e.'
            : produtoAtiva ? `Esta venda já tem ${produtoAtiva.tipo === 'NFE' ? 'NF-e' : 'NFC-e'} nº ${produtoAtiva.numero} (${produtoAtiva.status.toLowerCase()}). Uma venda tem só uma nota de produto.`
                : null;

    let motivoNfse = !nfse.ok ? nfse.message
        : !itensServico.length ? 'Esta venda não tem serviços. Marque o produto como "Serviço" no cadastro para emitir NFS-e.'
            : servicoAtiva ? `Esta venda já tem NFS-e nº ${servicoAtiva.numero} (${servicoAtiva.status.toLowerCase()}).`
                : null;
    if (!motivoNfse) {
        const cfg = await NFSeService.obterConfig(String(tenantId)).catch(() => null);
        if (!cfg?.ativo) motivoNfse = 'A emissão de NFS-e está desligada. Ligue em Fiscal › Notas de Serviço › Configurar.';
    }

    return {
        id_pedido: pedido.id_pedido,
        notas,
        cliente: resumoDestinatario(dest),
        opcoes: {
            NFCE: { pode: !motivoProduto, motivo: motivoProduto },
            NFE: { pode: !motivoProduto, motivo: motivoProduto, precisa_cliente: true },
            NFSE: { pode: !motivoNfse, motivo: motivoNfse },
        },
    };
}

// Emite a nota pedida para a venda. tipo: NFCE | NFE | NFSE
export async function emitirNotaDaVenda(tenantId, idPedido, tipo, { destinatario_id = null, caixa_id = null, origem = null, ambiente = null, cpf_cnpj_nota = null, nome_nota = null } = {}) {
    const t = String(tipo || '').toUpperCase();
    if (!['NFCE', 'NFE', 'NFSE'].includes(t)) throw new ErroNotaVenda('Tipo de nota inválido. Use NFC-e, NF-e ou NFS-e.', 400);
    const op = await opcoesNotaDaVenda(tenantId, idPedido);
    const opcao = op.opcoes[t];
    if (!opcao.pode) throw new ErroNotaVenda(opcao.motivo, 409);

    if (t === 'NFSE') {
        try {
            const r = await NFSeService.emitir(String(tenantId), { id_pedido: Number(idPedido) });
            return { tipo: 'NFSE', ja_existia: r.ja_existia, nota: { id: r.nota.id, numero: r.nota.numero_nfse || r.nota.numero, status: r.nota.status, chave_acesso: r.nota.chave_acesso, ambiente: r.nota.ambiente, motivo: r.nota.motivo } };
        } catch (e) {
            if (e instanceof ErroNFSe) throw new ErroNotaVenda(e.message, e.status || 422);
            throw e;
        }
    }

    const { pedido, itensProduto } = await carregarPedido(tenantId, idPedido);
    let destinatarioId = null;
    if (t === 'NFE') {
        const dest = await destinatarioDoPedido(tenantId, pedido, destinatario_id);
        const faltas = faltasDestinatario(dest);
        if (faltas.length) {
            throw new ErroNotaVenda(dest
                ? `Para a NF-e, o cliente ${dest.razao_social} precisa de: ${faltas.join(', ')}. Complete em Clientes › Dados para nota.`
                : 'A NF-e precisa de um cliente com CPF/CNPJ e endereço completo. Escolha o cliente da nota ou cadastre em Clientes › Dados para nota.');
        }
        destinatarioId = dest.id;
    }

    const itensParaSalvar = itensProduto.map((it) => ({ id_produto: it.id_produto, nome: it.nome, quantidade: Number(it.quantidade), preco: Number(it.preco) }));
    const totalItens = itensParaSalvar.reduce((s, i) => s + i.preco * i.quantidade, 0);
    // Desconto da venda proporcional aos itens de produto (os serviços ficam de fora)
    const descontoTotal = Math.max(0, Number(pedido.preco_itens) - Number(pedido.preco_total));
    const descontoVenda = Number(pedido.preco_itens) > 0 ? Number((descontoTotal * totalItens / Number(pedido.preco_itens)).toFixed(2)) : 0;

    const r = await processarEmissaoFiscalVendaPDV({
        id_tenant: Number(tenantId),
        pedido: { ...pedido, preco_itens: totalItens },
        itensParaSalvar,
        metodo_pagamento: pedido.metodo_pagamento,
        caixa_id,
        cliente_id: t === 'NFE' ? destinatarioId : pedido.id_usuario,
        cpf_cnpj_nota,
        nome_nota: nome_nota || pedido.usuarios?.nome_completo,
        tipo_documento_fiscal: t,
        descontoVenda,
        origem,
        ambiente,
    });
    const nota = r?.nota || r;
    return {
        tipo: t,
        ja_existia: !!r?.ja_existia,
        nota: {
            id: nota?.id || r?.nota_id || null,
            numero: nota?.numero ?? r?.numero ?? null,
            status: nota?.status || r?.status || null,
            chave_acesso: nota?.chave_acesso || r?.chave_acesso || null,
            motivo: nota?.motivo_status_sefaz || r?.motivo || r?.message || null,
        },
    };
}

// Busca de clientes com dados para nota (para escolher o cliente da NF-e no caixa ou no Gestor)
export async function buscarClientesDaNota(tenantId, busca = '') {
    const q = String(busca || '').trim();
    const doc = so(q);
    const where = { tenant_id: String(tenantId) };
    if (q) {
        where.OR = [{ razao_social: { contains: q } }];
        if (doc.length >= 3) where.OR.push({ cpf_cnpj: { contains: doc } });
    }
    const lista = await prisma.fiscal_destinatarios.findMany({ where, orderBy: { razao_social: 'asc' }, take: 20 });
    return lista.map(resumoDestinatario);
}

// PDF da nota de produto (DANFE da NF-e ou DANFCE da NFC-e), só da loja dona
export async function pdfDaNota(tenantId, notaId) {
    const nota = await prisma.fiscal_notas.findFirst({ where: { id: String(notaId), tenant_id: String(tenantId) } });
    const xml = nota?.xml_autorizado;
    if (!nota || !xml || nota.status !== 'AUTORIZADA') throw new ErroNotaVenda('O PDF só existe para nota autorizada.', 404);
    const spedPdf = await import('node-sped-pdf');
    const { DANFe, DANFCe } = spedPdf.default || spedPdf;
    const pdf = String(nota.modelo) === '65' ? await DANFCe({ xml }) : await DANFe({ xml });
    return { pdf: Buffer.from(pdf), nome: `${String(nota.modelo) === '65' ? 'DANFCE' : 'DANFE'}_${nota.chave_acesso || nota.numero}.pdf` };
}

// Link da Consulta Pública da NFS-e (a Receita mostra e imprime a nota pela chave)
export const urlConsultaNfse = (ambiente) => (Number(ambiente) === 1
    ? 'https://www.nfse.gov.br/ConsultaPublica'
    : 'https://www.producaorestrita.nfse.gov.br/ConsultaPublica');

// Respostas HTTP comuns às rotas (caixa, PDV web e Gestor)
export function responderErroNotaVenda(res, e) {
    if (e instanceof ErroNotaVenda) return res.status(e.status).json({ message: e.message });
    console.error('[Nota da venda]', e);
    return res.status(400).json({ message: e.message || 'Não foi possível emitir a nota.' });
}
