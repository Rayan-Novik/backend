/**
 * Conserta as contas a receber de vendas que foram lançadas repetidas.
 *
 * Até 29/12/2026 a conta a receber da venda era gravada sem o número do
 * pedido. Toda vez que a lista de Contas a Receber era aberta, o sistema
 * achava que a venda não tinha conta e lançava de novo. Resultado: a mesma
 * venda aparece 2, 3, 4 vezes e infla Entradas e o DRE.
 *
 * O que este script faz, por loja e por venda:
 *   - liga a conta ao pedido (id_pedido), pelo número na descrição;
 *   - fica com UMA conta por venda (a que tem pagamento lançado, ou a mais antiga);
 *   - apaga as cópias que NÃO têm pagamento lançado e têm o mesmo valor.
 *   Cópias com pagamento lançado nunca são apagadas: aparecem no relatório.
 *
 * Uso (na pasta backend):
 *   node src/scripts/repararRecebiveisDuplicados.js            -> só mostra o que faria
 *   node src/scripts/repararRecebiveisDuplicados.js --aplicar  -> aplica
 */
import 'dotenv/config';
import prisma from '../config/prisma.js';

const aplicar = process.argv.includes('--aplicar');
const REGEX = /^Venda(?: PDV)? #(\d+)/;

const main = async () => {
    const contas = await prisma.financeiro_contas_receber.findMany({
        where: { descricao: { startsWith: 'Venda' } },
        select: { id: true, id_tenant: true, descricao: true, id_pedido: true, valor_total: true, status: true, _count: { select: { financeiro_baixas: true } } },
        orderBy: { id: 'asc' }
    });

    const grupos = new Map();
    for (const c of contas) {
        const m = REGEX.exec(c.descricao || '');
        const numero = c.id_pedido || (m ? Number(m[1]) : null);
        if (!numero) continue;
        const chave = `${c.id_tenant}|${numero}`;
        if (!grupos.has(chave)) grupos.set(chave, []);
        grupos.get(chave).push(c);
    }

    let ligar = 0, apagar = 0, comPagamento = 0, semPedido = 0;
    const idsApagar = [];
    const ligacoes = [];
    for (const [chave, lista] of grupos) {
        const [tenant, numero] = chave.split('|').map(Number);
        const pedido = await prisma.pedidos.findFirst({ where: { id_pedido: numero, id_tenant: tenant }, select: { id_pedido: true } });
        if (!pedido) { semPedido += lista.length; continue; }

        // Uma venda paga em formas diferentes tem contas de valores diferentes: só repetidas de mesmo valor saem
        const porValor = new Map();
        for (const c of lista) {
            const k = Number(c.valor_total).toFixed(2);
            if (!porValor.has(k)) porValor.set(k, []);
            porValor.get(k).push(c);
        }
        for (const mesmas of porValor.values()) {
            const fica = mesmas.find(c => c._count.financeiro_baixas > 0) || mesmas[0];
            for (const c of mesmas) {
                if (c.id === fica.id) continue;
                if (c._count.financeiro_baixas > 0) { comPagamento++; continue; }
                idsApagar.push(c.id);
                apagar++;
            }
            if (!fica.id_pedido) { ligacoes.push({ id: fica.id, id_pedido: pedido.id_pedido }); ligar++; }
        }
    }

    console.log(`Contas de venda analisadas: ${contas.length}`);
    console.log(`Contas a ligar ao pedido:   ${ligar}`);
    console.log(`Cópias repetidas a apagar:  ${apagar}`);
    console.log(`Cópias com pagamento (mantidas, conferir à mão): ${comPagamento}`);
    console.log(`Contas cujo pedido não existe mais (mantidas): ${semPedido}`);

    if (!aplicar) {
        console.log('\nNada foi alterado. Rode com --aplicar para fazer as mudanças.');
        return;
    }
    await prisma.$transaction(async (tx) => {
        for (const l of ligacoes) await tx.financeiro_contas_receber.update({ where: { id: l.id }, data: { id_pedido: l.id_pedido } });
        if (idsApagar.length) await tx.financeiro_contas_receber.deleteMany({ where: { id: { in: idsApagar } } });
    });
    console.log('\nPronto: mudanças aplicadas.');
};

main()
    .catch(e => { console.error('Erro:', e.message); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
