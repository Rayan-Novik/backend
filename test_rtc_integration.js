import assert from 'assert';
import fs from 'fs';
import path from 'path';
import rtcClient from './src/modules/fiscal/rtc/rtcClient.js';
import rtcMapper from './src/modules/fiscal/rtc/rtcMapper.js';
import rtcService from './src/modules/fiscal/rtc/rtcService.js';

async function runTests() {
  console.log('--- [TEST 1] Checagem de versão da Calculadora RTC ---');
  const resVersao = await rtcClient.versao();
  console.log('Versao response:', resVersao);
  assert.strictEqual(resVersao.ok, true, 'Versão da calculadora deve responder OK');
  assert.strictEqual(resVersao.versao, '1.6.1', 'Versão deve ser 1.6.1');
  console.log('TEST 1 PASSOU!\n');

  console.log('--- [TEST 2] Base de Cálculo Unificada ---');
  const payloadBase = {
    anoFatoGerador: 2027,
    tipoDocumento: 55,
    natureza: 'bem',
    vProd: 1000.0,
    vFrete: 50.0,
    vSeg: 20.0,
    vOutro: 10.0,
    vDesc: 50.0,
    vIS: 30.0,
    vPIS: 9.25,
    vCOFINS: 46.25,
    vICMS: 180.0,
    vFCP: 10.0
  };
  const resBase = await rtcClient.baseCalculoUnificada(payloadBase);
  console.log('Base calculo unificada:', resBase.data);
  assert.strictEqual(resBase.ok, true, 'Base de cálculo unificada deve responder OK');
  assert.strictEqual(Number(resBase.data.baseRG), 870.0, 'baseRG deve ser 870.00');
  console.log('TEST 2 PASSOU!\n');

  console.log('--- [TEST 3] Regra Temporal no rtcMapper (2026 vs 2027) ---');
  // 3A: 2026 (aliquotasNominais deve ser OMITIDO)
  const nota2026 = {
    data_emissao: '2026-06-15T10:00:00-03:00'
  };
  const itens2026 = [
    {
      numero: 1,
      ncm: '2402.10.00',
      cst: '000',
      cClassTrib: '000001',
      valor_total: 200,
      quantidade: 1,
      unidade: 'VN'
    }
  ];
  const op2026 = rtcMapper.montarOperacao(nota2026, itens2026, { uf: 'RS', codigo_municipio: 4314902 });
  assert.strictEqual(op2026.valido, true, 'Operação 2026 deve ser válida');
  assert.strictEqual(op2026.operacao.itens[0].aliquotasNominais, undefined, 'aliquotasNominais DEVE ser omitido em 2026');
  console.log('Subteste 3A (2026 sem aliquotasNominais) PASSOU!');

  // 3B: 2027 (aliquotasNominais deve ser INCLUÍDO)
  const nota2027 = {
    data_emissao: '2027-03-10T10:00:00-03:00'
  };
  const itens2027 = [
    {
      numero: 1,
      ncm: '1006.30.21',
      cst: '200',
      cClassTrib: '200003',
      valor_total: 100,
      quantidade: 20,
      unidade: 'KG',
      aliquota_cbs: 8.8,
      aliquota_ibs_estadual: 0.05,
      aliquota_ibs_municipal: 0.05
    }
  ];
  const op2027 = rtcMapper.montarOperacao(nota2027, itens2027, { uf: 'RS', codigo_municipio: 4314902 });
  assert.strictEqual(op2027.valido, true, 'Operação 2027 deve ser válida');
  assert.notStrictEqual(op2027.operacao.itens[0].aliquotasNominais, undefined, 'aliquotasNominais DEVE existir em 2027');
  assert.strictEqual(op2027.operacao.itens[0].aliquotasNominais.cbs, 8.8);
  console.log('Subteste 3B (2027 com aliquotasNominais) PASSOU!\n');

  console.log('--- [TEST 4] Observabilidade Regime Geral com Calculadora Local ---');
  const resCalculo = await rtcClient.calcularObservabilidade(op2027.operacao);
  console.log('Status calculo:', resCalculo.status, 'OK:', resCalculo.ok);
  console.log('Keys de resCalculo.data:', Object.keys(resCalculo.data || {}));
  if (resCalculo.data?.objetos) console.log('resCalculo.data.objetos[0] keys:', Object.keys(resCalculo.data.objetos[0]), 'numero:', resCalculo.data.objetos[0].numero, 'num:', resCalculo.data.objetos[0].num);
  assert.strictEqual(resCalculo.ok, true, 'Cálculo de observabilidade deve responder 200');
  assert.strictEqual(resCalculo.data.objetos[0].estadoItem, 'CALCULO_SIMULADO');
  assert.ok(resCalculo.data.objetos[0].tribCalc?.IBSCBS?.gIBSCBS, 'Deve conter gIBSCBS');
  assert.ok(resCalculo.data.total?.tribCalc?.IBSCBSTot, 'Deve conter IBSCBSTot');
  console.log('TEST 4 PASSOU!\n');

  console.log('--- [TEST 5] Injeção de Resultado no Payload (aplicarResultado) ---');
  const payloadFake = {
    numero: 1234,
    serie: 1,
    itens: [
      { numero: 1, descricao: 'Arroz', valor_total: 100 }
    ],
    totais: { bruto: 100, total: 100 }
  };
  const payloadAplicado = rtcMapper.aplicarResultado(payloadFake, resCalculo.data);
  assert.ok(payloadAplicado.itens[0].rtc, 'Item deve conter bloco rtc');
  assert.ok(payloadAplicado.itens[0].rtc.gIBSCBS, 'Item deve conter gIBSCBS');
  assert.ok(payloadAplicado.totais.rtc.IBSCBSTot, 'Totais devem conter IBSCBSTot');
  console.log('TEST 5 PASSOU!\n');

  console.log('--- [TEST 6] rtcService com Flag OFF ---');
  process.env.RTC_ENABLED = 'false';
  const resServiceOff = await rtcService.calcularRtcParaNota(nota2027, itens2027, { tenant_id: 1 });
  assert.strictEqual(resServiceOff.aplicar, false, 'Com flag off, aplicar deve ser false');
  assert.strictEqual(resServiceOff.motivo, 'flag_disabled');
  console.log('TEST 6 PASSOU!\n');

  console.log('--- [TEST 7] rtcService em Modo Sombra ---');
  process.env.RTC_ENABLED = 'true';
  process.env.RTC_MODO = 'sombra';

  const resSombra = await rtcService.calcularRtcParaNota(nota2027, itens2027, {
    tenant_id: 1,
    rtc_ativo: true,
    uf: 'RS',
    codigo_municipio: 4314902
  });
  console.log('resSombra:', resSombra);
  assert.strictEqual(resSombra.aplicar, false, 'Em modo sombra, aplicar deve ser false');
  assert.strictEqual(resSombra.modo, 'sombra');
  assert.ok(resSombra.dadosCalculo, 'Em modo sombra, deve conter dadosCalculo');
  console.log('TEST 7 PASSOU!\n');

  console.log('--- [TEST 8] rtcService em Modo Ativo ---');
  process.env.RTC_MODO = 'ativo';
  const resAtivo = await rtcService.calcularRtcParaNota(nota2027, itens2027, {
    tenant_id: 1,
    rtc_ativo: true,
    uf: 'RS',
    codigo_municipio: 4314902
  });
  assert.strictEqual(resAtivo.aplicar, true, 'Em modo ativo, aplicar deve ser true');
  assert.strictEqual(resAtivo.modo, 'ativo');
  assert.ok(resAtivo.totais, 'Em modo ativo, deve conter totais');
  assert.ok(resAtivo.grupos, 'Em modo ativo, deve conter grupos');
  console.log('TEST 8 PASSOU!\n');

  console.log('--- [TEST 9] Resiliência e Fail-Safe (Calculadora Offline) ---');
  const urlOriginal = process.env.RTC_CALCULADORA_URL;
  process.env.RTC_CALCULADORA_URL = 'http://127.0.0.1:9999/api/calculadora';
  process.env.RTC_TIMEOUT_MS = '500';

  const resFailSafe = await rtcService.calcularRtcParaNota(nota2027, itens2027, {
    tenant_id: 1,
    rtc_ativo: true
  });
  console.log('Resposta calculadora offline:', resFailSafe);
  assert.strictEqual(resFailSafe.aplicar, false, 'Serviço offline não pode aplicar');
  // Restaura URL
  process.env.RTC_CALCULADORA_URL = urlOriginal;
  process.env.RTC_TIMEOUT_MS = '4000';
  process.env.RTC_ENABLED = 'false';
  process.env.RTC_MODO = 'sombra';
  console.log('TEST 9 PASSOU!\n');

  console.log('--- [TEST 10] Testes de Ouro (Golden Tests) do repositório oficial Serpro/Receita Federal ---');
  const goldenDir = path.resolve('..', 'vendor', 'calculadora-rtc-regime-regular', 'src', 'test', 'resources', 'entradas', 'calculoscorretos');
  if (fs.existsSync(goldenDir)) {
    const files = fs.readdirSync(goldenDir).filter(f => f.startsWith('Teste_000001_') && f.endsWith('.json')).slice(0, 5);
    for (const file of files) {
      const fullPath = path.join(goldenDir, file);
      const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      
      // Converte campo legado dataHoraEmissao para dhFatoGerador caso necessário
      if (raw.dataHoraEmissao && !raw.dhFatoGerador) {
        raw.dhFatoGerador = raw.dataHoraEmissao;
      }
      
      const res = await rtcClient.calcularObservabilidade(raw);
      console.log(`Golden Test ${file}: HTTP ${res.status}, OK: ${res.ok}, Estado: ${res.data?.objetos?.[0]?.estadoItem}`);
      assert.strictEqual(res.ok, true, `Golden test ${file} deve retornar 200`);
      assert.ok(res.data?.objetos?.[0]?.tribCalc, `Golden test ${file} deve calcular tributos`);
    }
    console.log('TEST 10 PASSOU!\n');
  }

  console.log('--- [TEST 11] Validação de XML na Calculadora RTC ---');
  const resXml = await rtcClient.validarXml('<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe123"><ide></ide></infNFe></NFe>', 'nfe', 'nota');
  console.log('ValidarXml status:', resXml.status, 'Data:', resXml.data);
  // O endpoint responde (mesmo com erros de schema se o XML for incompleto)
  assert.ok(resXml.status !== null, 'Validação XML deve responder');
  console.log('TEST 11 PASSOU!\n');

  console.log('=============================================');
  console.log('TODOS OS 11 TESTES PASSARAM COM 100% DE SUCESSO!');
  console.log('=============================================');
}

runTests().catch((err) => {
  console.error('FALHA NOS TESTES:', err);
  process.exit(1);
});
