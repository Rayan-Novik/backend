import rtcMapper from '../src/modules/fiscal/rtc/rtcMapper.js';
import rtcService from '../src/modules/fiscal/rtc/rtcService.js';

describe('Auditoria da Calculadora RTC (Reforma Tributária LC 214/2025)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  // (a) item sem cClassTrib → entra em pendencias e valido:false; em modo ativo, a nota é bloqueada com mensagem clara
  test('(a) Item sem cClassTrib deve gerar pendência, valido:false e bloquear emissão em modo ativo', async () => {
    const nota = { data_emissao: '2027-01-15T10:00:00-03:00' };
    const itensSemCClassTrib = [
      {
        numero: 1,
        ncm: '1006.30.21',
        cst: '200',
        // cClassTrib omitido
        valor_total: 100,
        quantidade: 1,
        produto: { descricao: 'Arroz Parboilizado' }
      }
    ];
    const contexto = {
      estabelecimento: { codigo_municipio: 4314902, uf: 'RS' }
    };

    const mapeamento = rtcMapper.montarOperacao(nota, itensSemCClassTrib, contexto);

    // Validações do mapper
    expect(mapeamento.valido).toBe(false);
    expect(mapeamento.pendencias.some(p => p.includes('cClassTrib não cadastrado'))).toBe(true);
    expect(mapeamento.operacao.itens[0].cClassTrib).toBeUndefined(); // Nunca inventar '200003'

    // Validação no rtcService em modo ativo
    process.env.RTC_ENABLED = 'true';
    process.env.RTC_MODO = 'ativo';

    const resultadoAtivo = await rtcService.calcularRtcParaNota(nota, itensSemCClassTrib, {
      tenant_id: 1,
      rtc_ativo: true,
      ...contexto
    });

    expect(resultadoAtivo.aplicar).toBe(false);
    expect(resultadoAtivo.bloqueante).toBe(true);
    expect(resultadoAtivo.erro).toBe('DADOS_RTC_INCOMPLETOS');
    expect(resultadoAtivo.mensagem).toContain('cClassTrib não cadastrado');
  });

  // (b) estabelecimento sem municipio/uf → pendência e sem dados falsos
  test('(b) Estabelecimento sem município ou UF deve gerar pendências sem inventar dados', () => {
    const nota = { data_emissao: '2027-01-15T10:00:00-03:00' };
    const itens = [
      {
        numero: 1,
        ncm: '1006.30.21',
        cst: '200',
        cClassTrib: '200003',
        valor_total: 100,
        quantidade: 1
      }
    ];

    // Contexto e nota sem município nem UF
    const mapeamento = rtcMapper.montarOperacao(nota, itens, { estabelecimento: {} });

    expect(mapeamento.valido).toBe(false);
    expect(mapeamento.pendencias).toContain('Estabelecimento sem código de município (IBGE)');
    expect(mapeamento.pendencias).toContain('Estabelecimento sem UF');
    expect(mapeamento.operacao.municipio).toBeUndefined(); // Nunca inventar 3550308
    expect(mapeamento.operacao.uf).toBeUndefined();        // Nunca inventar 'SP'
  });

  // (c) regra temporal 2026 (omite aliquotasNominais) × 2027 (inclui)
  test('(c) Regra temporal LC 214/2025: omite aliquotasNominais em 2026 e inclui em 2027', () => {
    const itemBase = {
      numero: 1,
      ncm: '1006.30.21',
      cst: '200',
      cClassTrib: '200003',
      valor_total: 100,
      quantidade: 1,
      aliquota_cbs: 8.8,
      aliquota_ibs_estadual: 0.05,
      aliquota_ibs_municipal: 0.05
    };
    const contexto = { estabelecimento: { codigo_municipio: 4314902, uf: 'RS' } };

    // 2026: PROIBIDO aliquotasNominais
    const nota2026 = { data_emissao: '2026-07-01T12:00:00-03:00' };
    const op2026 = rtcMapper.montarOperacao(nota2026, [itemBase], contexto);
    expect(op2026.valido).toBe(true);
    expect(op2026.operacao.itens[0].aliquotasNominais).toBeUndefined();

    // 2027: OBRIGATÓRIO aliquotasNominais
    const nota2027 = { data_emissao: '2027-01-01T00:00:00-03:00' };
    const op2027 = rtcMapper.montarOperacao(nota2027, [itemBase], contexto);
    expect(op2027.valido).toBe(true);
    expect(op2027.operacao.itens[0].aliquotasNominais).toBeDefined();
    expect(op2027.operacao.itens[0].aliquotasNominais.cbs).toBe(8.8);
    expect(op2027.operacao.itens[0].aliquotasNominais.ibsEstadual).toBe(0.05);
    expect(op2027.operacao.itens[0].aliquotasNominais.ibsMunicipal).toBe(0.05);
  });

  // (d) aplicarResultado não altera ICMS/PIS/COFINS
  test('(d) aplicarResultado não altera valores ou grupos de ICMS, PIS e COFINS', () => {
    const builderPayload = {
      numero: 100,
      serie: 1,
      itens: [
        {
          numero: 1,
          descricao: 'Produto Teste',
          tributacao: {
            icms: { cst: '00', base: 100.0, valor: 18.0, aliquota: 18.0 },
            pis: { cst: '01', base: 100.0, valor: 1.65, aliquota: 1.65 },
            cofins: { cst: '01', base: 100.0, valor: 7.6, aliquota: 7.6 }
          }
        }
      ],
      totais: {
        bruto: 100.0,
        icms: 18.0,
        pis: 1.65,
        cofins: 7.6,
        total: 100.0
      }
    };

    const respostaRtcSimulada = {
      objetos: [
        {
          nObj: 1,
          estadoItem: 'CALCULADO',
          tribCalc: {
            IBSCBS: {
              gIBSCBS: { cst: '200', vBC: 100.0, vIBS: 0.1, vCBS: 8.8 }
            }
          }
        }
      ],
      total: {
        tribCalc: {
          IBSCBSTot: { vIBS: 0.1, vCBS: 8.8 }
        }
      }
    };

    const cloneAntes = JSON.parse(JSON.stringify(builderPayload));
    const resultado = rtcMapper.aplicarResultado(builderPayload, respostaRtcSimulada);

    // ICMS, PIS, COFINS devem continuar exatamente idênticos
    expect(resultado.itens[0].tributacao.icms).toEqual(cloneAntes.itens[0].tributacao.icms);
    expect(resultado.itens[0].tributacao.pis).toEqual(cloneAntes.itens[0].tributacao.pis);
    expect(resultado.itens[0].tributacao.cofins).toEqual(cloneAntes.itens[0].tributacao.cofins);
    expect(resultado.totais.icms).toBe(cloneAntes.totais.icms);
    expect(resultado.totais.pis).toBe(cloneAntes.totais.pis);
    expect(resultado.totais.cofins).toBe(cloneAntes.totais.cofins);

    // RTC injetado sem interferir no legado
    expect(resultado.itens[0].rtc).toBeDefined();
    expect(resultado.itens[0].rtc.gIBSCBS.vCBS).toBe(8.8);
    expect(resultado.totais.rtc.IBSCBSTot.vCBS).toBe(8.8);
  });

  // (e) flag OFF → calcularRtcParaNota retorna aplicar:false sem chamar HTTP
  test('(e) Flag OFF (RTC_ENABLED=false) deve retornar aplicar:false sem chamar HTTP', async () => {
    process.env.RTC_ENABLED = 'false';
    // Porta inacessível intencional para garantir que nenhuma requisição HTTP é tentada
    process.env.RTC_CALCULADORA_URL = 'http://127.0.0.1:9999/api/calculadora';

    const nota = { data_emissao: '2027-01-15T10:00:00-03:00' };
    const itens = [
      {
        numero: 1,
        ncm: '1006.30.21',
        cst: '200',
        cClassTrib: '200003',
        valor_total: 100,
        quantidade: 1
      }
    ];

    const resultado = await rtcService.calcularRtcParaNota(nota, itens, { tenant_id: 1, rtc_ativo: true });

    expect(resultado.aplicar).toBe(false);
    expect(resultado.motivo).toBe('flag_disabled');
  });
});
