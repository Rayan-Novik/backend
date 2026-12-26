/**
 * Importa as tabelas fiscais PÚBLICAS (NCM, CFOP e CEST) para todas as lojas.
 *
 * Os registros são gravados com tenant_id = "GLOBAL". As rotas de
 * /tabelas-fiscais juntam esses registros com os da própria loja, então
 * nenhuma loja precisa cadastrar NCM/CFOP/CEST um a um.
 *
 * Fonte: arquivos abertos de https://tabelasfiscais.com.br/downloads
 *   (compilam Siscomex/Portal Único para NCM e CONFAZ para CFOP e CEST;
 *    o site informa "uso livre, inclusive comercial").
 * Usamos só os arquivos de download (não a API, que o robots.txt deles pede
 * para robôs não acessarem).
 *
 * Como rodar (no servidor, dentro da pasta backend):
 *   node src/scripts/importarTabelasFiscaisPublicas.js            -> baixa e importa
 *   node src/scripts/importarTabelasFiscaisPublicas.js --simular  -> só mostra o que faria
 *   node src/scripts/importarTabelasFiscaisPublicas.js --pasta=/caminho/dos/csv
 *        (usa ncm.csv, cfop.csv e cest.csv já baixados, sem internet)
 *
 * Pode rodar de novo sempre que quiser atualizar: códigos novos são criados,
 * descrições alteradas são atualizadas e nada da loja é tocado.
 * Códigos que saírem da tabela oficial NÃO são apagados: recebem validade_fim.
 */
import fs from 'fs';
import path from 'path';
import prisma from '../config/prisma.js';

const GLOBAL_TENANT = 'GLOBAL';
const BASE_URL = 'https://tabelasfiscais.com.br/public/downloads';

const args = process.argv.slice(2);
const SIMULAR = args.includes('--simular');
const PASTA = (args.find(a => a.startsWith('--pasta=')) || '').split('=')[1] || null;

const soDigitos = (v) => String(v || '').replace(/\D/g, '');

async function lerCsv(nome) {
    let texto;
    if (PASTA) {
        texto = fs.readFileSync(path.join(PASTA, `${nome}.csv`), 'utf8');
    } else {
        const resp = await fetch(`${BASE_URL}/${nome}.csv`, { headers: { 'User-Agent': 'azun-importador-tabelas/1.0' } });
        if (!resp.ok) throw new Error(`Falha ao baixar ${nome}.csv: HTTP ${resp.status}`);
        texto = await resp.text();
    }
    texto = texto.replace(/^\uFEFF/, '');
    const linhas = parseCsv(texto, ';');
    const cabecalho = linhas.shift().map(c => c.trim());
    return linhas
        .filter(cols => cols.some(c => c.trim() !== ''))
        .map(cols => {
            const obj = {};
            cabecalho.forEach((c, i) => { obj[c] = (cols[i] ?? '').trim(); });
            return obj;
        });
}

// CSV com campos entre aspas (a descrição do NCM pode ter ";" e quebras de linha)
function parseCsv(texto, sep) {
    const linhas = [];
    let linha = [], campo = '', aspas = false;
    for (let i = 0; i < texto.length; i++) {
        const ch = texto[i];
        if (aspas) {
            if (ch === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
            else if (ch === '"') aspas = false;
            else campo += ch;
        } else if (ch === '"') aspas = true;
        else if (ch === sep) { linha.push(campo); campo = ''; }
        else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && texto[i + 1] === '\n') i++;
            linha.push(campo); linhas.push(linha); linha = []; campo = '';
        } else campo += ch;
    }
    if (campo !== '' || linha.length) { linha.push(campo); linhas.push(linha); }
    return linhas;
}

function dataOuNull(v) {
    if (!v || v.startsWith('9999')) return null;
    const d = new Date(`${v}T00:00:00Z`);
    return isNaN(d.getTime()) ? null : d;
}

// ---------- Conversores de cada tabela para o formato do banco ----------

async function carregarNcm() {
    const hoje = new Date();
    const linhas = await lerCsv('ncm');
    // Descrições de todos os níveis (posição, subposição, item) para montar o texto completo
    const descPorNivel = new Map(linhas.map(r => [soDigitos(r.codigo), r.descricao]));
    const limpar = (t) => String(t || '').replace(/^[-–\s]+/, '').replace(/[:\s]+$/, '');
    const generico = (t) => /^(outr[oa]s?|demais)\b/i.test(limpar(t)) || limpar(t).length < 20;

    // Ex.: 1902.19.00 "Outras" vira "Massas alimentícias não cozidas, nem recheadas... — Outras"
    const descricaoCompleta = (codigo, folha) => {
        const partes = [];
        for (const tam of [5, 6, 7]) {
            const d = descPorNivel.get(codigo.slice(0, tam));
            if (d && !partes.includes(limpar(d))) partes.push(limpar(d));
        }
        if (!partes.length && generico(folha)) {
            const posicao = descPorNivel.get(codigo.slice(0, 4));
            if (posicao) partes.push(limpar(posicao).slice(0, 160));
        }
        partes.push(limpar(folha));
        return partes.join(' — ');
    };

    const out = new Map();
    for (const r of linhas) {
        const codigo = soDigitos(r.codigo);
        if (codigo.length !== 8) continue; // só o código completo usado na nota (8 dígitos)
        const fim = dataOuNull(r.data_fim);
        if (r.vigente === '0' || (fim && fim < hoje)) continue;
        out.set(codigo, {
            codigo,
            descricao: descricaoCompleta(codigo, r.descricao),
            validade_inicio: dataOuNull(r.data_inicio) || new Date('2022-04-01T00:00:00Z'),
        });
    }
    return [...out.values()];
}

async function carregarCfop() {
    const linhas = await lerCsv('cfop');
    const out = new Map();
    for (const r of linhas) {
        const codigo = soDigitos(r.cfop);
        if (codigo.length !== 4) continue;
        if (codigo.endsWith('00')) continue; // títulos de grupo (ex.: 5.100), não são CFOP de uso
        const d = codigo[0];
        out.set(codigo, {
            codigo,
            descricao: r.descricao,
            tipo_operacao: ['1', '2', '3'].includes(d) ? 'ENTRADA' : 'SAIDA',
            aplicacao: ['1', '5'].includes(d) ? 'INTERNA' : ['2', '6'].includes(d) ? 'INTERESTADUAL' : 'EXTERIOR',
        });
    }
    return [...out.values()];
}

async function carregarCest() {
    const linhas = await lerCsv('cest');
    const out = new Map();
    for (const r of linhas) {
        const codigo = soDigitos(r.cest);
        if (codigo.length !== 7) continue;
        out.set(codigo, { codigo, descricao: r.descricao });
    }
    return [...out.values()];
}

// ---------- Gravação: cria novos, atualiza descrições, marca os que saíram ----------

async function sincronizar(modelName, rotulo, registros) {
    const existentes = await prisma[modelName].findMany({
        where: { tenant_id: GLOBAL_TENANT },
        select: { id: true, codigo: true, descricao: true, validade_fim: true },
    });
    const porCodigo = new Map(existentes.map(e => [e.codigo, e]));
    const codigosNovos = new Set(registros.map(r => r.codigo));

    const criar = registros.filter(r => !porCodigo.has(r.codigo));
    const atualizar = registros.filter(r => {
        const e = porCodigo.get(r.codigo);
        return e && (e.descricao !== r.descricao || e.validade_fim !== null);
    });
    const encerrar = existentes.filter(e => !codigosNovos.has(e.codigo) && e.validade_fim === null);

    console.log(`${rotulo}: ${registros.length} na fonte | ${criar.length} novos | ${atualizar.length} a atualizar | ${encerrar.length} fora de vigência`);
    if (SIMULAR) return;

    for (let i = 0; i < criar.length; i += 1000) {
        await prisma[modelName].createMany({
            data: criar.slice(i, i + 1000).map(r => ({ tenant_id: GLOBAL_TENANT, ...r })),
            skipDuplicates: true,
        });
    }
    for (const r of atualizar) {
        await prisma[modelName].update({
            where: { id: porCodigo.get(r.codigo).id },
            data: { descricao: r.descricao, validade_fim: null },
        });
    }
    if (encerrar.length) {
        await prisma[modelName].updateMany({
            where: { id: { in: encerrar.map(e => e.id) } },
            data: { validade_fim: new Date() },
        });
    }
}

async function main() {
    console.log(`Importando tabelas fiscais públicas ${SIMULAR ? '(SIMULAÇÃO, nada será gravado)' : ''}`);
    console.log(PASTA ? `Lendo CSV da pasta ${PASTA}` : `Baixando de ${BASE_URL}`);

    await sincronizar('fiscal_ncms', 'NCM', await carregarNcm());
    await sincronizar('fiscal_cfops', 'CFOP', await carregarCfop());
    await sincronizar('fiscal_cests', 'CEST', await carregarCest());

    console.log('Concluído.');
}

main()
    .catch((e) => {
        console.error('Erro na importação:', e.message);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
