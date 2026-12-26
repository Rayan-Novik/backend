// =============================================================================
// CFOP POR DESTINO
// O lojista cadastra o Tipo de Venda com o CFOP de dentro do estado (ex.: 5102).
// Na hora da nota o sistema escolhe o CFOP certo pelo endereço do cliente:
//   mesmo estado ............................ 5xxx  (ex.: 5102)
//   outro estado, empresa com IE ............ 6xxx  (ex.: 6102)
//   outro estado, consumidor final .......... 6108/6107 (venda a não contribuinte)
//   exterior ................................ 7xxx  (ex.: 7102)
// O Tipo de Venda pode trocar qualquer um desses (campos cfop_interestadual,
// cfop_interestadual_nao_contrib e cfop_exterior). Produto com ICMS já retido
// por substituição tributária (CST 60 / CSOSN 500) vira 5405 / 6404.
// =============================================================================

const so4 = (v) => {
  const d = String(v || '').replace(/\D/g, '');
  return d.length === 4 ? d : null;
};

// Correspondências que não seguem a regra simples "troca o 1º dígito"
// [contribuinte, não contribuinte]
const INTERESTADUAL_ESPECIAL = {
  '5101': ['6101', '6107'], // venda de produção própria
  '5102': ['6102', '6108'], // venda de mercadoria de terceiros (revenda)
  '5405': ['6404', '6404'], // ST já retida anteriormente
  '5403': ['6403', '6403']
};

// CST/CSOSN de ICMS que indicam "ST já retida anteriormente"
const CST_ST_RETIDA = new Set(['60', '500']);

export function tipoDestino({ ufOrigem, ufDestino, modelo }) {
  if (String(modelo) === '65') return 'INTERNA'; // NFC-e é sempre venda presencial no estado
  const o = String(ufOrigem || '').toUpperCase();
  const d = String(ufDestino || '').toUpperCase();
  if (d === 'EX') return 'EXTERIOR';
  if (d && o && d !== o) return 'INTERESTADUAL';
  return 'INTERNA';
}

// Primeiro dígito do CFOP conforme o destino: saída 5/6/7, entrada 1/2/3
function trocarGrupo(cfop, destino) {
  const saida = ['5', '6', '7'].includes(cfop[0]);
  const grupos = saida ? { INTERNA: '5', INTERESTADUAL: '6', EXTERIOR: '7' } : { INTERNA: '1', INTERESTADUAL: '2', EXTERIOR: '3' };
  return grupos[destino] + cfop.slice(1);
}

function paraInterno(cfop) {
  const mapa = { '6': '5', '7': '5', '2': '1', '3': '1' };
  return mapa[cfop[0]] ? mapa[cfop[0]] + cfop.slice(1) : cfop;
}

/** CFOPs sugeridos para um CFOP interno (usado pela tela para pré-preencher). */
export function sugerirCfops(cfopInterno) {
  const base = paraInterno(so4(cfopInterno) || '5102');
  const esp = INTERESTADUAL_ESPECIAL[base];
  return {
    interno: base,
    interestadual: esp ? esp[0] : trocarGrupo(base, 'INTERESTADUAL'),
    interestadual_nao_contrib: esp ? esp[1] : trocarGrupo(base, 'INTERESTADUAL'),
    exterior: trocarGrupo(base, 'EXTERIOR')
  };
}

/**
 * Escolhe o CFOP do item.
 * @returns {{ cfop: string, destino: string, motivo: string }}
 */
export function resolverCfop({ cenario, ufOrigem, ufDestino, tipoCliente, modelo, cstIcms }) {
  const destino = tipoDestino({ ufOrigem, ufDestino, modelo: modelo ?? cenario?.modelo });
  let base = paraInterno(so4(cenario?.cfop_padrao) || '5102');

  // Produto com ST já retida: a venda comum vira 5405 (e os CFOPs do tipo de venda não valem para ele)
  const st = CST_ST_RETIDA.has(String(cstIcms || '')) && ['5101', '5102'].includes(base);
  if (st) base = '5405';

  const sug = sugerirCfops(base);
  const contribuinte = String(tipoCliente || '').toUpperCase() === 'CONTRIBUINTE';

  if (destino === 'INTERNA') {
    return { cfop: base, destino, motivo: st ? 'mesmo estado, produto com ST já retida' : 'mesmo estado' };
  }
  if (destino === 'EXTERIOR') {
    const cfop = (!st && so4(cenario?.cfop_exterior)) || sug.exterior;
    return { cfop, destino, motivo: 'cliente no exterior' };
  }
  const cfop = contribuinte
    ? ((!st && so4(cenario?.cfop_interestadual)) || sug.interestadual)
    : ((!st && so4(cenario?.cfop_interestadual_nao_contrib)) || sug.interestadual_nao_contrib);
  return {
    cfop,
    destino,
    motivo: `outro estado (${String(ufDestino).toUpperCase()}), ${contribuinte ? 'empresa com inscrição estadual' : 'consumidor final / não contribuinte'}${st ? ', produto com ST já retida' : ''}`
  };
}
