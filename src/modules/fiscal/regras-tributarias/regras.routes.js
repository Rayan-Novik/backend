import { Router } from 'express';
import prisma from '../../../config/prisma.js';
import { calcularImpostosItem } from './calcular.js';
import { getTenantId } from '../shared/tenantHelper.js';

export const regrasRouter = Router();

// Só deixa alterar/excluir regras da própria loja
const regraDaLoja = async (modelName, id, tenant_id) => {
  const r = await prisma[modelName].findUnique({ where: { id: String(id) } });
  return r && r.tenant_id === String(tenant_id) ? r : null;
};

const makeRegrasCrud = (modelName) => {
  const router = Router();

  router.get('/', async (req, res) => {
    try {
      const tenant_id = getTenantId(req);
      const records = await prisma[modelName].findMany({
        where: { tenant_id: String(tenant_id) },
        orderBy: { created_at: 'desc' }
      });
      res.json(records);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  router.post('/', async (req, res) => {
    try {
      const tenant_id = getTenantId(req);
      const { tenant_id: _t, validade_inicio, validade_fim, validado_por, id, ...data } = req.body;

      const cleanData = {};
      for (const [key, value] of Object.entries(data)) {
        if (value === '') {
          cleanData[key] = null;
        } else if (
          key.includes('aliquota') ||
          key.includes('mva') ||
          key === 'base_calculo' ||
          key === 'finalidade' ||
          key === 'reducao_percentual_ibs' ||
          key === 'reducao_percentual_cbs'
        ) {
          cleanData[key] = Number(value);
        } else if (value === 'true' || value === 'false') {
          cleanData[key] = value === 'true';
        } else {
          cleanData[key] = value;
        }
      }

      if (modelName === 'fiscal_regras_icms') {
        if (cleanData.aliquota_icms !== undefined && cleanData.aliquota_icms !== null) cleanData.aliquota = cleanData.aliquota_icms;
        if (cleanData.aliquota_icms_st !== undefined && cleanData.aliquota_icms_st !== null) cleanData.aliquota_st = cleanData.aliquota_icms_st;
        if (cleanData.base_calculo === undefined || cleanData.base_calculo === null) cleanData.base_calculo = 100.0;

        if (cleanData.uf_origem === null || cleanData.uf_origem === undefined) cleanData.uf_origem = '';
        if (cleanData.uf_destino === null || cleanData.uf_destino === undefined) cleanData.uf_destino = '';
        if (cleanData.cst_csosn === null || cleanData.cst_csosn === undefined) cleanData.cst_csosn = '00';
        if (cleanData.aliquota === null || cleanData.aliquota === undefined) cleanData.aliquota = 0;
        if (cleanData.aliquota_st === null) cleanData.aliquota_st = 0;
        if (cleanData.mva_st === null) cleanData.mva_st = 0;

        delete cleanData.aliquota_icms;
        delete cleanData.aliquota_icms_st;
      }

      if (cleanData.aliquota === null) cleanData.aliquota = 0;
      if (cleanData.aliquota_pis === null) cleanData.aliquota_pis = 0;
      if (cleanData.aliquota_cofins === null) cleanData.aliquota_cofins = 0;
      if (cleanData.aliquota_ibs === null) cleanData.aliquota_ibs = 0;
      if (cleanData.aliquota_cbs === null) cleanData.aliquota_cbs = 0;
      if (cleanData.aliquota_ipi === null) cleanData.aliquota_ipi = 0;

      const dataIni = validade_inicio ? new Date(validade_inicio) : new Date();
      const dataFim = validade_fim ? new Date(validade_fim) : null;

      let record;
      if (id) {
        if (!(await regraDaLoja(modelName, id, tenant_id))) {
          return res.status(404).json({ error: 'Regra não encontrada.' });
        }
        record = await prisma[modelName].update({
          where: { id },
          data: {
            ...cleanData,
            validado_por: validado_por || null,
            validado_em: validado_por ? new Date() : null,
            validade_inicio: dataIni,
            validade_fim: dataFim
          }
        });
      } else {
        record = await prisma[modelName].create({
          data: {
            tenant_id,
            ...cleanData,
            validado_por: validado_por || null,
            validado_em: validado_por ? new Date() : null,
            validade_inicio: dataIni,
            validade_fim: dataFim
          }
        });
      }
      res.status(id ? 200 : 201).json(record);
    } catch (e) {
      console.error('ERRO NO POST REGRAS:', e);
      res.status(500).json({ error: e.message });
    }
  });

  router.put('/:id', async (req, res) => {
    try {
      const { id } = req.params;
      if (!(await regraDaLoja(modelName, id, getTenantId(req)))) {
        return res.status(404).json({ error: 'Regra não encontrada.' });
      }
      const { tenant_id, validade_inicio, validade_fim, validado_por, ...data } = req.body;

      const payload = { ...data };
      if (validade_inicio) payload.validade_inicio = new Date(validade_inicio);
      if (validade_fim) payload.validade_fim = new Date(validade_fim);

      const record = await prisma[modelName].update({
        where: { id },
        data: payload
      });
      res.json(record);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.delete('/:id', async (req, res) => {
    try {
      if (!(await regraDaLoja(modelName, req.params.id, getTenantId(req)))) {
        return res.status(404).json({ error: 'Regra não encontrada.' });
      }
      await prisma[modelName].delete({ where: { id: req.params.id } });
      res.status(204).send();
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  return router;
};

// =============================================================================
// MODO SIMPLES PARA O COMERCIANTE
//  GET  /diagnostico                 -> "Posso vender?": lista o que pode dar errado na nota
//  POST /configuracao-recomendada    -> cria as regras gerais básicas do regime da loja
// =============================================================================
const REGIME_LABEL = {
  SIMPLES_NACIONAL: 'Simples Nacional',
  SIMPLES_EXCESSO: 'Simples Nacional (acima do sublimite)',
  REGIME_NORMAL: 'Regime Normal',
  LUCRO_PRESUMIDO: 'Lucro Presumido',
  LUCRO_REAL: 'Lucro Real'
};
const ehSimples = (r) => r === 'SIMPLES_NACIONAL';
const vazio = (v) => v === null || v === undefined || String(v).trim() === '';

const vigenteEm = (data) => ({
  validade_inicio: { lte: data },
  OR: [{ validade_fim: null }, { validade_fim: { gte: data } }]
});
// Regra "geral" = vale para todos os produtos (sem filtro de NCM, CFOP, CEST ou estado)
const ehGeral = (r) => vazio(r.ncm) && vazio(r.cfop) && vazio(r.cest) && vazio(r.uf_origem) && vazio(r.uf_destino);

async function carregarRegras(tenant_id, data) {
  const where = { tenant_id: String(tenant_id), ...vigenteEm(data) };
  const [icms, pis, ibs] = await Promise.all([
    prisma.fiscal_regras_icms.findMany({ where }),
    prisma.fiscal_regras_pis_cofins.findMany({ where }),
    prisma.fiscal_regras_ibs_cbs.findMany({ where })
  ]);
  return { icms, pis, ibs };
}

regrasRouter.get('/diagnostico', async (req, res) => {
  try {
    const tenant_id = String(getTenantId(req));
    const agora = new Date();
    const itens = [];
    const add = (item) => itens.push(item);

    // 1. Empresas (CNPJs) e regime — uma loja pode ter mais de um CNPJ
    const empresas = await prisma.fiscal_empresas.findMany({ where: { tenant_id }, orderBy: { created_at: 'asc' } });
    const empresa = empresas[0] || null;
    const regime = empresa?.crt || null;
    if (!empresa) {
      add({ id: 'empresa', nivel: 'erro', titulo: 'Dados fiscais da empresa não cadastrados',
        detalhe: 'Sem CNPJ, inscrição estadual e regime tributário, nenhuma nota pode ser emitida.',
        acao: { label: 'Cadastrar dados fiscais', link: '/admin/config-fiscal' } });
    } else {
      const regimes = [...new Set(empresas.map(e => e.crt))];
      if (regimes.length > 1) {
        add({ id: 'empresa', nivel: 'aviso', titulo: 'Seus CNPJs estão em regimes diferentes',
          detalhe: `${empresas.map(e => `${e.razao_social}: ${REGIME_LABEL[e.crt] || e.crt}`).join(' · ')}. As regras gerais valem para a loja toda; peça ao contador regras separadas por regime.`,
          acao: { label: 'Ver dados fiscais', link: '/admin/config-fiscal' } });
      } else {
        add({ id: 'empresa', nivel: 'ok',
          titulo: empresas.length > 1 ? `${empresas.length} CNPJs cadastrados: ${REGIME_LABEL[regime] || regime}` : `Empresa cadastrada: ${REGIME_LABEL[regime] || regime}`,
          detalhe: `${empresas.map(e => e.razao_social).join(' · ')}. Se o regime estiver errado, corrija antes de vender.`,
          acao: { label: 'Ver dados fiscais', link: '/admin/config-fiscal' } });
      }
    }

    // 2. Cada unidade (estabelecimento): certificado digital e CSC (NFC-e) num item só
    const estabs = await prisma.fiscal_estabelecimentos.findMany({
      where: { tenant_id },
      include: { certificados: { where: { ativo: true }, orderBy: { validade_fim: 'desc' }, take: 1 } }
    });
    if (empresa && estabs.length === 0) {
      add({ id: 'estabelecimento', nivel: 'erro', titulo: 'Nenhuma unidade (estabelecimento) cadastrada no fiscal',
        detalhe: 'A nota precisa do endereço e da inscrição de onde a venda acontece.',
        acao: { label: 'Cadastrar', link: '/admin/config-fiscal' } });
    }
    const certValido = (e) => e.certificados[0] && new Date(e.certificados[0].validade_fim) > agora;
    const algumaUnidadePronta = estabs.some(e => certValido(e) && !vazio(e.csc) && !vazio(e.id_token_csc));
    const raiz = (v) => String(v || '').replace(/\D/g, '').slice(0, 8);
    const dataBR = (d) => new Date(d).toLocaleDateString('pt-BR');
    for (const e of estabs) {
      const cert = e.certificados[0];
      const emp = empresas.find(x => x.id === e.empresa_id);
      const nome = `${e.nome || e.cnpj || 'Unidade'}${emp && !String(e.nome || "").includes(emp.razao_social) ? ` (${emp.razao_social})` : ''}`;
      const faltas = [];
      let nivel = 'ok';
      let extra = '';
      if (!cert) faltas.push('certificado digital');
      else {
        const dias = Math.floor((new Date(cert.validade_fim) - agora) / 86400000);
        const cnpjCert = String(cert.titular || '').split(':').pop();
        if (raiz(cnpjCert).length === 8 && raiz(e.cnpj).length === 8 && raiz(cnpjCert) !== raiz(e.cnpj)) {
          faltas.push(`certificado da própria empresa (o enviado é do CNPJ ${cnpjCert})`);
        } else if (dias < 0) faltas.push(`certificado renovado (venceu em ${dataBR(cert.validade_fim)})`);
        else if (dias <= 30) { nivel = 'aviso'; extra = `O certificado vence em ${dias} dia(s), em ${dataBR(cert.validade_fim)}. Renove antes para não parar de emitir notas.`; }
      }
      if (vazio(e.csc) || vazio(e.id_token_csc)) faltas.push('CSC (código do cupom fiscal, gerado no site da SEFAZ)');

      if (faltas.length) {
        nivel = algumaUnidadePronta ? 'aviso' : 'erro';
        add({ id: `unidade-${e.id}`, nivel, titulo: `${nome}: ainda não emite notas`,
          detalhe: `Falta: ${faltas.join(' e ')}.${algumaUnidadePronta ? ' Se você não vende por esta unidade, pode ignorar.' : ''}`,
          acao: { label: 'Completar cadastro', link: '/admin/config-fiscal' } });
      } else if (nivel === 'aviso') {
        add({ id: `unidade-${e.id}`, nivel, titulo: `${nome}: certificado perto de vencer`, detalhe: extra,
          acao: { label: 'Ver certificado', link: '/admin/config-fiscal' } });
      } else {
        add({ id: `unidade-${e.id}`, nivel: 'ok', titulo: `${nome}: pronta para emitir notas`,
          detalhe: `Certificado válido até ${dataBR(cert.validade_fim)} e CSC informado.` });
      }
    }

    // 3. Regras de imposto
    const regras = await carregarRegras(tenant_id, agora);
    const doRegime = (lista) => lista.filter(r => !r.regime || !regime || r.regime === regime);
    const icmsGerais = doRegime(regras.icms).filter(ehGeral);
    const pisGerais = doRegime(regras.pis).filter(ehGeral);
    const ibsGerais = doRegime(regras.ibs).filter(ehGeral);

    if (icmsGerais.length === 0) {
      add({ id: 'regra-icms', nivel: ehSimples(regime) ? 'aviso' : 'erro', titulo: 'Sem regra geral de ICMS',
        detalhe: ehSimples(regime)
          ? 'O sistema usa o padrão do Simples (CSOSN 102). Use a configuração recomendada para deixar isso registrado.'
          : 'Sem regra, o ICMS sai com alíquota 0%, e isso pode gerar imposto a menos. Informe a alíquota com seu contador.',
        acao: { label: 'Configurar agora', acao_local: 'configuracao-recomendada' } });
    } else if (icmsGerais.length > 1) {
      add({ id: 'regra-icms', nivel: 'aviso', titulo: `${icmsGerais.length} regras gerais de ICMS ao mesmo tempo`,
        detalhe: 'Quando há mais de uma regra geral, fica difícil saber qual vale. Deixe só uma e apague as outras.',
        acao: { label: 'Ver regras de ICMS', acao_local: 'aba-icms' } });
    } else {
      add({ id: 'regra-icms', nivel: 'ok', titulo: `ICMS configurado: ${icmsGerais[0].nome_regra}` });
    }

    // CST incompatível com o regime (erro comum que gera rejeição ou imposto errado)
    if (regime) {
      const errados = doRegime(regras.icms).filter(r => {
        const c = String(r.cst_csosn || '').trim();
        return ehSimples(regime) ? c.length === 2 : c.length === 3;
      });
      if (errados.length) {
        add({ id: 'cst-regime', nivel: 'erro',
          titulo: ehSimples(regime) ? 'Regra de ICMS com código de empresa do Regime Normal' : 'Regra de ICMS com código do Simples Nacional',
          detalhe: `${errados.map(r => `"${r.nome_regra}" (${r.cst_csosn})`).join(', ')}. ${ehSimples(regime) ? 'Empresas do Simples usam CSOSN de 3 dígitos (ex.: 102).' : 'Empresas fora do Simples usam CST de 2 dígitos (ex.: 00).'}`,
          acao: { label: 'Corrigir regras de ICMS', acao_local: 'aba-icms' } });
      }
    }

    // A partir de 2027 o PIS e a COFINS deixam de existir (LC 214/2025)
    if (agora.getFullYear() >= 2027) {
      // nada a checar
    } else if (pisGerais.length === 0) {
      add({ id: 'regra-pis', nivel: ehSimples(regime) ? 'aviso' : 'erro', titulo: 'Sem regra geral de PIS e COFINS',
        detalhe: ehSimples(regime)
          ? 'No Simples, PIS e COFINS já são pagos no DAS; a regra só registra isso na nota.'
          : 'Sem regra, PIS e COFINS saem zerados na nota.',
        acao: { label: 'Configurar agora', acao_local: 'configuracao-recomendada' } });
    } else {
      add({ id: 'regra-pis', nivel: 'ok', titulo: `PIS e COFINS configurados: ${pisGerais[0].nome_regra}` });
    }

    const assinatura = (r) => [r.cst, Number(r.aliquota_pis ?? r.aliquota_ibs ?? 0), Number(r.aliquota_cofins ?? r.aliquota_cbs ?? 0), r.cClassTrib || ''].join('|');
    for (const [rotulo, lista, aba] of [['PIS e COFINS', pisGerais, 'pis-cofins'], ['IBS/CBS', ibsGerais, 'ibs-cbs']]) {
      if (new Set(lista.map(assinatura)).size > 1) {
        add({ id: `conflito-${aba}`, nivel: 'aviso', titulo: `Regras gerais de ${rotulo} diferentes entre si`,
          detalhe: `${lista.map(r => `"${r.nome_regra}"`).join(', ')} valem para todos os produtos mas têm valores diferentes. Deixe só a correta.`,
          acao: { label: `Ver regras de ${rotulo}`, acao_local: `aba-${aba}` } });
      }
    }
    const zeram = doRegime(regras.ibs).filter(r => !ehGeral(r) && /^(4|5|6)/.test(String(r.cst || '')));
    if (zeram.length) {
      add({ id: 'ibs-especificas', nivel: 'aviso', titulo: `${zeram.length} regra(s) que zeram o IBS/CBS de alguns produtos`,
        detalhe: `${zeram.map(r => `"${r.nome_regra}" (CST ${r.cst}${r.ncm ? `, NCM ${r.ncm}` : ''})`).join(', ')}. Isenção ou imunidade só vale para os produtos que a lei prevê; se estiver errada, a partir de 2027 o imposto sai a menos. Confirme com o contador.`,
        acao: { label: 'Ver Reforma Tributária', acao_local: 'aba-ibs-cbs' } });
    }

    if (ibsGerais.length === 0) {
      add({ id: 'regra-ibs', nivel: 'aviso', titulo: 'Sem regra da Reforma Tributária (IBS/CBS) para hoje',
        detalhe: 'O sistema usa o padrão de teste de 2026 (IBS 0,1% e CBS 0,9%).',
        acao: { label: 'Configurar agora', acao_local: 'configuracao-recomendada' } });
    } else {
      add({ id: 'regra-ibs', nivel: 'ok', titulo: `Reforma Tributária configurada: ${ibsGerais[0].nome_regra}` });
    }
    // Virada de 2027
    if (agora.getFullYear() <= 2026) {
      const regras2027 = await carregarRegras(tenant_id, new Date('2027-01-02T12:00:00Z'));
      const gerais2027 = doRegime(regras2027.ibs).filter(ehGeral);
      const soTeste = gerais2027.length > 0 && gerais2027.every(r => !r.validade_fim && Number(r.aliquota_cbs) <= 0.9 && Number(r.aliquota_ibs) <= 0.1);
      if (soTeste) {
        add({ id: 'ibs-2027', nivel: 'aviso', titulo: 'Sua regra de IBS/CBS não termina em 2026',
          detalhe: `"${gerais2027[0].nome_regra}" usa as alíquotas de teste (IBS ${Number(gerais2027[0].aliquota_ibs)}% e CBS ${Number(gerais2027[0].aliquota_cbs)}%) e não tem data de fim. Em 01/01/2027 a CBS passa a ser cobrada de verdade: com o seu contador, defina o fim dessa regra em 31/12/2026 e cadastre as alíquotas de 2027.`,
          acao: { label: 'Ver Reforma Tributária', acao_local: 'aba-ibs-cbs' } });
      } else if (gerais2027.length === 0) {
        add({ id: 'ibs-2027', nivel: 'aviso', titulo: 'Falta a regra de IBS/CBS para 2027',
          detalhe: 'Em 01/01/2027 a CBS passa a ser cobrada de verdade e o PIS e a COFINS acabam (LC 214/2025). Peça ao seu contador as alíquotas de 2027 e cadastre uma regra que comece nessa data.',
          acao: { label: 'Ver Reforma Tributária', acao_local: 'aba-ibs-cbs' } });
      }
    }

    // 4. Produtos
    const produtos = await prisma.produtos.findMany({
      where: { id_tenant: Number(tenant_id), ativo: true, tipo_produto: { in: ['FINAL', 'MISTO'] } },
      select: { id_produto: true, nome: true, ncm: true, cClassTrib: true }
    });
    const ncmLimpo = (n) => String(n || '').replace(/\D/g, '');
    const semNcm = produtos.filter(p => ncmLimpo(p.ncm).length !== 8 || /^0+$/.test(ncmLimpo(p.ncm)));
    const amostra = (lista) => lista.slice(0, 8).map(p => ({ id: p.id_produto, nome: p.nome, ncm: p.ncm || '' }));
    if (semNcm.length) {
      add({ id: 'produtos-sem-ncm', nivel: 'erro', titulo: `${semNcm.length} produto(s) sem NCM válido`,
        detalhe: 'O NCM (8 dígitos) é obrigatório na nota. Sem ele, o sistema usa um código genérico, e a SEFAZ pode rejeitar ou o imposto pode sair errado.',
        amostra: amostra(semNcm), acao: { label: 'Ver produtos', link: '/products' } });
    }
    const totalOficial = await prisma.fiscal_ncms.count({ where: { tenant_id: 'GLOBAL' } });
    if (totalOficial > 0) {
      const comNcm = produtos.filter(p => !semNcm.includes(p));
      const codigos = [...new Set(comNcm.map(p => ncmLimpo(p.ncm)))];
      const existentes = new Set((await prisma.fiscal_ncms.findMany({
        where: { tenant_id: 'GLOBAL', codigo: { in: codigos }, validade_fim: null }, select: { codigo: true }
      })).map(n => n.codigo));
      const invalidos = comNcm.filter(p => !existentes.has(ncmLimpo(p.ncm)));
      if (invalidos.length) {
        add({ id: 'produtos-ncm-invalido', nivel: 'erro', titulo: `${invalidos.length} produto(s) com NCM que não existe na tabela oficial`,
          detalhe: 'NCM inexistente ou desatualizado faz a SEFAZ rejeitar a nota. Corrija o código no cadastro do produto.',
          amostra: amostra(invalidos), acao: { label: 'Ver produtos', link: '/products' } });
      }
    }
    if (produtos.length && !semNcm.length) {
      add({ id: 'produtos-ncm', nivel: 'ok', titulo: `Todos os ${produtos.length} produtos à venda têm NCM` });
    }

    const resumo = { erros: itens.filter(i => i.nivel === 'erro').length, avisos: itens.filter(i => i.nivel === 'aviso').length };
    const ordem = { erro: 0, aviso: 1, ok: 2 };
    itens.sort((a, b) => ordem[a.nivel] - ordem[b.nivel]);
    res.json({ regime, regime_label: REGIME_LABEL[regime] || null, pode_vender: resumo.erros === 0, resumo, itens, produtos_analisados: produtos.length });
  } catch (e) {
    console.error('Erro no diagnóstico fiscal:', e);
    res.status(500).json({ error: e.message });
  }
});

// Cria só o que falta. Nunca altera nem apaga regra existente.
regrasRouter.post('/configuracao-recomendada', async (req, res) => {
  try {
    const tenant_id = String(getTenantId(req));
    const empresa = await prisma.fiscal_empresas.findFirst({ where: { tenant_id } });
    if (!empresa) return res.status(400).json({ error: 'Cadastre primeiro os dados fiscais da empresa (regime tributário).' });
    const regime = empresa.crt;
    const agora = new Date();
    const aliqIcms = req.body?.aliquota_icms_interna;
    const regras = await carregarRegras(tenant_id, agora);
    const doRegime = (lista) => lista.filter(r => !r.regime || r.regime === regime);
    const criadas = [], ignoradas = [], pendentes = [];
    const base = { tenant_id, regime, validade_inicio: agora, validado_por: 'Configuração recomendada (Azun)', validado_em: agora };

    // ICMS
    if (doRegime(regras.icms).some(ehGeral)) ignoradas.push('ICMS (já existe regra geral)');
    else if (ehSimples(regime)) {
      await prisma.fiscal_regras_icms.create({ data: { ...base, nome_regra: 'Venda comum — Simples Nacional (CSOSN 102)',
        uf_origem: '', uf_destino: '', cst_csosn: '102', base_calculo: 100, aliquota: 0, mva_st: 0, aliquota_st: 0 } });
      criadas.push('ICMS: CSOSN 102 (Simples Nacional, sem destaque de ICMS)');
    } else if (aliqIcms !== undefined && aliqIcms !== null && aliqIcms !== '' && Number(aliqIcms) > 0 && Number(aliqIcms) <= 40) {
      await prisma.fiscal_regras_icms.create({ data: { ...base, nome_regra: `Venda comum — ICMS ${Number(aliqIcms)}%`,
        uf_origem: '', uf_destino: '', cst_csosn: '00', base_calculo: 100, aliquota: Number(aliqIcms), mva_st: 0, aliquota_st: 0 } });
      criadas.push(`ICMS: CST 00 com ${Number(aliqIcms)}%`);
    } else pendentes.push('ICMS: informe a alíquota interna do seu estado (confirme com o contador)');

    // PIS / COFINS
    const pisPorRegime = {
      SIMPLES_NACIONAL: { cst: '49', pis: 0, cofins: 0, nome: 'Simples Nacional — PIS/COFINS pagos no DAS' },
      LUCRO_PRESUMIDO: { cst: '01', pis: 0.65, cofins: 3.0, nome: 'Lucro Presumido — cumulativo (0,65% e 3%)' },
      LUCRO_REAL: { cst: '01', pis: 1.65, cofins: 7.6, nome: 'Lucro Real — não cumulativo (1,65% e 7,6%)' }
    };
    if (doRegime(regras.pis).some(ehGeral)) ignoradas.push('PIS/COFINS (já existe regra geral)');
    else if (pisPorRegime[regime]) {
      const p = pisPorRegime[regime];
      await prisma.fiscal_regras_pis_cofins.create({ data: { ...base, nome_regra: p.nome, cst: p.cst, aliquota_pis: p.pis, aliquota_cofins: p.cofins,
        validade_fim: new Date('2026-12-31T23:59:59-04:00') } });
      criadas.push(`PIS/COFINS: CST ${p.cst} (${p.pis}% e ${p.cofins}%), válido até 31/12/2026`);
    } else pendentes.push('PIS/COFINS: seu regime precisa da orientação do contador');

    // IBS / CBS (teste 2026)
    if (agora.getFullYear() <= 2026) {
      if (doRegime(regras.ibs).some(ehGeral)) ignoradas.push('IBS/CBS (já existe regra geral)');
      else {
        await prisma.fiscal_regras_ibs_cbs.create({ data: { ...base, nome_regra: 'Reforma Tributária — ano de teste 2026',
          cst: '000', cClassTrib: '000001', aliquota_ibs: 0.1, aliquota_cbs: 0.9, validade_fim: new Date('2026-12-31T23:59:59-04:00') } });
        criadas.push('IBS/CBS: teste de 2026 (IBS 0,1% e CBS 0,9%), válido até 31/12/2026');
      }
    }
    pendentes.push('IBS/CBS de 2027: as alíquotas devem ser confirmadas com o contador');

    res.json({ regime, criadas, ignoradas, pendentes });
  } catch (e) {
    console.error('Erro na configuração recomendada:', e);
    res.status(500).json({ error: e.message });
  }
});

regrasRouter.use('/icms', makeRegrasCrud('fiscal_regras_icms'));
regrasRouter.use('/ipi', makeRegrasCrud('fiscal_regras_ipi'));
regrasRouter.use('/pis-cofins', makeRegrasCrud('fiscal_regras_pis_cofins'));
regrasRouter.use('/ibs-cbs', makeRegrasCrud('fiscal_regras_ibs_cbs'));

regrasRouter.get('/sugerir', async (req, res) => {
  try {
    const { ncm } = req.query;
    const tenant_id = getTenantId(req);

    const sugestao = {};

    if (ncm) {
      const ncmString = String(ncm).replace(/\D/g, '');

      const regraIcms = await prisma.fiscal_regras_icms.findFirst({
        where: { tenant_id: String(tenant_id), ncm: ncmString },
        orderBy: { created_at: 'desc' }
      });
      if (regraIcms) {
        sugestao.cst_csosn_padrao = regraIcms.cst_csosn;
        sugestao.aliquota_icms = regraIcms.aliquota;
      } else {
        const ncmDb = await prisma.fiscal_ncms.findFirst({
          where: { tenant_id: String(tenant_id), codigo: ncmString }
        });
        if (ncmDb && ncmDb.aliquota_estadual) {
          sugestao.aliquota_icms = ncmDb.aliquota_estadual;
        }
      }

      const regraIpi = await prisma.fiscal_regras_ipi.findFirst({
        where: { tenant_id: String(tenant_id), ncm: ncmString },
        orderBy: { created_at: 'desc' }
      });
      if (regraIpi) sugestao.aliquota_ipi = regraIpi.aliquota;

      const regraPisCofins = await prisma.fiscal_regras_pis_cofins.findFirst({
        where: { tenant_id: String(tenant_id), ncm: ncmString },
        orderBy: { created_at: 'desc' }
      });
      if (regraPisCofins) {
        sugestao.aliquota_pis = regraPisCofins.aliquota_pis;
        sugestao.aliquota_cofins = regraPisCofins.aliquota_cofins;
      }

      const regraIbsCbs = await prisma.fiscal_regras_ibs_cbs.findFirst({
        where: { tenant_id: String(tenant_id), ncm: ncmString },
        orderBy: { created_at: 'desc' }
      });
      if (regraIbsCbs) {
        sugestao.cClassTrib = regraIbsCbs.cClassTrib;
        sugestao.aliquota_ibs = regraIbsCbs.aliquota_ibs;
        sugestao.aliquota_cbs = regraIbsCbs.aliquota_cbs;
      }
    }

    res.json(sugestao);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

regrasRouter.post('/calcular-item', async (req, res) => {
  try {
    const tenant_id = getTenantId(req);
    const result = await calcularImpostosItem({ ...req.body, tenant_id });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
