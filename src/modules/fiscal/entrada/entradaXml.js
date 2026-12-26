// =============================================================================
// Entrada de notas de compra (XML do fornecedor)
// Lê o XML no servidor (nunca confia nos dados que vêm do navegador), confere se
// a nota é da loja, se está autorizada e se já foi importada, e converte o CFOP
// de saída do fornecedor no CFOP de entrada da loja.
// =============================================================================

const tag = (xml, nome) => {
    if (!xml) return '';
    const m = xml.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${nome}>`, 'i'));
    return m ? m[1].trim() : '';
};
const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const soDigitos = (v) => String(v || '').replace(/\D/g, '');

// Decodifica entidades XML comuns (nomes com &amp; etc.)
const texto = (v) => String(v || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");

// -----------------------------------------------------------------------------
// CFOP de entrada a partir do CFOP de saída do fornecedor.
// Mesmo estado 5→1, outro estado 6→2, exterior 7→3.
// Venda de mercadoria (5101..5106 / 6101..6108) → compra para comercialização (x102).
// Venda com ST (x401..x405) → compra para comercialização com ST (x403).
// Os demais trocam só o primeiro dígito (ex.: bonificação 5910 → 1910).
// O contador pode ajustar; é uma sugestão segura para lojas que revendem.
// -----------------------------------------------------------------------------
export function cfopEntrada(cfopSaida) {
    const c = soDigitos(cfopSaida);
    if (c.length !== 4) return '';
    const grupo = { 5: '1', 6: '2', 7: '3' }[c[0]];
    if (!grupo) return c; // já é um CFOP de entrada (1/2/3) ou inválido: mantém
    const resto = Number(c.slice(1));
    if (resto >= 101 && resto <= 108) return `${grupo}102`;
    if (resto >= 401 && resto <= 405) return `${grupo}403`;
    return grupo + c.slice(1);
}

// Valida CNPJ (dígitos verificadores)
export function cnpjValido(v) {
    const c = soDigitos(v);
    if (c.length !== 14 || /^(\d)\1{13}$/.test(c)) return false;
    const dv = (base) => {
        let soma = 0;
        let peso = base.length - 7;
        for (const d of base) {
            soma += Number(d) * peso--;
            if (peso < 2) peso = 9;
        }
        const r = soma % 11;
        return r < 2 ? 0 : 11 - r;
    };
    const d1 = dv(c.slice(0, 12));
    const d2 = dv(c.slice(0, 12) + d1);
    return c.endsWith(`${d1}${d2}`);
}

// Valida CPF
export function cpfValido(v) {
    const c = soDigitos(v);
    if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
    const dv = (n) => {
        let soma = 0;
        for (let i = 0; i < n; i++) soma += Number(c[i]) * (n + 1 - i);
        const r = (soma * 10) % 11;
        return r === 10 ? 0 : r;
    };
    return dv(9) === Number(c[9]) && dv(10) === Number(c[10]);
}

// -----------------------------------------------------------------------------
// Lê o XML de uma NF-e de compra
// -----------------------------------------------------------------------------
export function lerXmlCompra(xml) {
    const conteudo = String(xml || '');
    if (!/<infNFe[\s>]/i.test(conteudo)) {
        throw new Error('O arquivo não é o XML de uma NF-e (não tem o grupo infNFe).');
    }
    const ide = tag(conteudo, 'ide');
    const emit = tag(conteudo, 'emit');
    const enderEmit = tag(emit, 'enderEmit');
    const dest = tag(conteudo, 'dest');
    const tot = tag(conteudo, 'ICMSTot');
    const prot = tag(conteudo, 'infProt');

    const chave = (conteudo.match(/Id="NFe(\d{44})"/i) || [])[1] || tag(prot, 'chNFe') || null;
    const modelo = tag(ide, 'mod');

    const itens = [...conteudo.matchAll(/<det\s[^>]*>([\s\S]*?)<\/det>/gi)].map((m) => {
        const det = m[1];
        const prod = tag(det, 'prod');
        const ean = tag(prod, 'cEAN');
        const cfop = tag(prod, 'CFOP');
        return {
            codigo: texto(tag(prod, 'cProd')),
            ean: ean && !/SEM GTIN/i.test(ean) ? ean : '',
            nome: texto(tag(prod, 'xProd')),
            ncm: tag(prod, 'NCM'),
            cest: tag(prod, 'CEST'),
            cfop_fornecedor: cfop,
            cfop: cfopEntrada(cfop),
            unidade: tag(prod, 'uCom') || 'UN',
            quantidade: num(tag(prod, 'qCom')) || 1,
            valor_unitario: num(tag(prod, 'vUnCom')),
            valor_total: num(tag(prod, 'vProd')),
        };
    });

    return {
        chave_acesso: chave,
        modelo,
        tipo_nf: tag(ide, 'tpNF'), // 1 = saída do fornecedor (venda para a loja)
        ambiente: tag(ide, 'tpAmb'),
        numero_nota: Number(tag(ide, 'nNF')) || null,
        serie: Number(tag(ide, 'serie')) || 0,
        data_emissao: tag(ide, 'dhEmi') || tag(ide, 'dEmi') || null,
        natureza: texto(tag(ide, 'natOp')),
        protocolo: tag(prot, 'nProt') || null,
        status_sefaz: tag(prot, 'cStat') || null,
        fornecedor: {
            cnpj: soDigitos(tag(emit, 'CNPJ') || tag(emit, 'CPF')),
            nome_loja: texto(tag(emit, 'xFant') || tag(emit, 'xNome')) || 'Fornecedor XML',
            razao_social: texto(tag(emit, 'xNome')),
            inscricao_estadual: soDigitos(tag(emit, 'IE')) || null,
            uf: tag(enderEmit, 'UF') || null,
            cidade: texto(tag(enderEmit, 'xMun')) || null,
            cep: soDigitos(tag(enderEmit, 'CEP')) || null,
            endereco: [texto(tag(enderEmit, 'xLgr')), tag(enderEmit, 'nro'), texto(tag(enderEmit, 'xBairro'))].filter(Boolean).join(', ') || null,
            telefone: soDigitos(tag(enderEmit, 'fone')) || null,
        },
        destinatario_cnpj: soDigitos(tag(dest, 'CNPJ') || tag(dest, 'CPF')),
        valor_produtos: num(tag(tot, 'vProd')),
        valor_total: num(tag(tot, 'vNF')),
        itens,
    };
}

// -----------------------------------------------------------------------------
// Confere a nota contra a loja. Devolve { erros: [], avisos: [] }.
// Erros impedem a entrada; avisos só informam.
// -----------------------------------------------------------------------------
export async function conferirNotaCompra(prisma, tenantId, nota) {
    const erros = [];
    const avisos = [];

    if (nota.modelo && nota.modelo !== '55') {
        erros.push(`Este XML é de modelo ${nota.modelo}${nota.modelo === '65' ? ' (NFC-e, cupom de consumidor)' : ''}. Só notas de compra NF-e (modelo 55) entram aqui.`);
    }
    if (!nota.chave_acesso) erros.push('O XML não tem a chave de acesso da nota.');
    if (nota.tipo_nf === '0') erros.push('Esta nota é de ENTRADA do emitente (devolução ou compra dele), não uma venda para a sua loja.');
    if (!nota.itens.length) erros.push('O XML não tem itens.');

    if (!nota.protocolo) {
        erros.push('O XML não tem o protocolo de autorização da SEFAZ. Peça ao fornecedor o XML autorizado (arquivo "procNFe").');
    } else if (!['100', '150'].includes(String(nota.status_sefaz))) {
        erros.push(`A SEFAZ não autorizou esta nota (situação ${nota.status_sefaz}).`);
    }
    if (nota.ambiente === '2') avisos.push('Esta é uma nota de TESTE (homologação), sem valor fiscal.');

    // A nota precisa ter sido emitida para o CNPJ da loja
    const empresas = await prisma.fiscal_empresas.findMany({
        where: { tenant_id: String(tenantId) },
        select: { cnpj: true, razao_social: true },
    });
    if (!empresas.length) {
        erros.push('Cadastre a empresa da loja em Configuração Fiscal antes de lançar notas de compra.');
    } else if (!empresas.some((e) => soDigitos(e.cnpj) === nota.destinatario_cnpj)) {
        erros.push(`Esta nota foi emitida para outro CNPJ/CPF (${nota.destinatario_cnpj || 'sem destinatário'}), não para a sua empresa.`);
    }

    // Já importada?
    if (nota.chave_acesso) {
        const existente = await prisma.notas_fiscais.findFirst({
            where: { chave_acesso: nota.chave_acesso },
            select: { id_tenant: true },
        }).catch(() => null);
        if (existente) {
            erros.push(Number(existente.id_tenant) === Number(tenantId)
                ? 'Esta nota já foi lançada antes. Lançar de novo dobraria o estoque.'
                : 'Esta nota já está cadastrada em outra loja.');
        }
    }

    if (nota.fornecedor.cnpj && nota.fornecedor.cnpj.length === 14 && !cnpjValido(nota.fornecedor.cnpj)) {
        avisos.push('O CNPJ do fornecedor no XML não é válido.');
    }

    const soma = nota.itens.reduce((s, i) => s + i.valor_total, 0);
    if (Math.abs(soma - nota.valor_produtos) > 0.05) {
        avisos.push(`A soma dos itens (${soma.toFixed(2)}) não bate com o total de produtos da nota (${nota.valor_produtos.toFixed(2)}).`);
    }

    return { erros, avisos };
}

// -----------------------------------------------------------------------------
// Sugestão de produto e fator para cada item da nota.
// Ordem: vínculo lembrado (fornecedor + código do item) → código de barras → nome igual.
// Fator: o lembrado no vínculo; senão a embalagem de compra do produto
// (ex.: produto "compra em CX com 12") quando a unidade da nota for a mesma; senão 1.
// -----------------------------------------------------------------------------
const normalizar = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const unidadeNota = (u) => String(u || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);

export function fatorPara(produto, unidadeDaNota, vinculo) {
    if (vinculo && Number(vinculo.fator) > 0) return Number(vinculo.fator);
    const un = unidadeNota(unidadeDaNota);
    if (produto?.unidade_compra && Number(produto.fator_compra) > 0 && unidadeNota(produto.unidade_compra) === un) {
        return Number(produto.fator_compra);
    }
    return 1;
}

export async function sugerirVinculos(prisma, tenantId, nota) {
    const cnpj = nota.fornecedor.cnpj;
    const codigos = nota.itens.map(i => String(i.codigo || '').slice(0, 60)).filter(Boolean);
    const eans = nota.itens.map(i => i.ean).filter(Boolean);

    const [vinculos, porEan, todos] = await Promise.all([
        cnpj && codigos.length
            ? prisma.produto_fornecedor_vinculos.findMany({ where: { id_tenant: tenantId, cnpj_fornecedor: cnpj, codigo_fornecedor: { in: codigos } } })
            : [],
        eans.length
            ? prisma.produtos.findMany({ where: { id_tenant: tenantId, id_externo: { in: eans } }, select: { id_produto: true, id_externo: true } })
            : [],
        prisma.produtos.findMany({
            where: { id_tenant: tenantId },
            select: { id_produto: true, nome: true, unidade: true, unidade_compra: true, fator_compra: true },
        }),
    ]);
    const produtoPorId = new Map(todos.map(p => [p.id_produto, p]));
    const produtoPorNome = new Map(todos.map(p => [normalizar(p.nome), p]));

    return nota.itens.map((item) => {
        const vinc = vinculos.find(v => v.codigo_fornecedor === String(item.codigo || '').slice(0, 60));
        let produto = null;
        let origem = null;
        if (vinc && produtoPorId.has(vinc.id_produto)) { produto = produtoPorId.get(vinc.id_produto); origem = 'vinculo'; }
        if (!produto && item.ean) {
            const p = porEan.find(x => x.id_externo === item.ean);
            if (p) { produto = produtoPorId.get(p.id_produto); origem = 'ean'; }
        }
        if (!produto) {
            const p = produtoPorNome.get(normalizar(item.nome));
            if (p) { produto = p; origem = 'nome'; }
        }
        return {
            id_produto_vinculado: produto ? produto.id_produto : '',
            origem_vinculo: origem,
            fator_conversao: produto ? fatorPara(produto, item.unidade, origem === 'vinculo' ? vinc : null) : 1,
            unidade_venda: produto ? produto.unidade : null,
        };
    });
}
