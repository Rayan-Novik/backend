// Orientação para o lojista: o que fazer com uma nota (corrigir em vez de cancelar)
// e o que significam as recusas mais comuns da SEFAZ, em palavras simples.

// Prazos comuns de cancelamento. NF-e: 24 horas (regra nacional).
// NFC-e: 30 minutos na regra comum; alguns estados aceitam mais. Confirmar com o contador.
export const PRAZO_CANCELAMENTO_MIN = { '55': 24 * 60, '65': 30 };

export function prazoCancelamento(nota, agora = new Date()) {
  const modelo = String(nota.modelo);
  const limiteMin = PRAZO_CANCELAMENTO_MIN[modelo] ?? 24 * 60;
  const base = nota.data_autorizacao || nota.data_emissao;
  if (!base) return { limite_minutos: limiteMin, passados_minutos: null, restante_minutos: null, dentro: null };
  const passados = Math.floor((agora.getTime() - new Date(base).getTime()) / 60000);
  return {
    limite_minutos: limiteMin,
    passados_minutos: passados,
    restante_minutos: Math.max(0, limiteMin - passados),
    dentro: passados <= limiteMin
  };
}

// Recusas comuns da SEFAZ: o que quer dizer e como resolver
const REJEICOES = {
  '108': ['A SEFAZ está fora do ar no momento.', 'Espere alguns minutos e reenvie. Se continuar, emita em contingência.'],
  '109': ['A SEFAZ está parada no momento.', 'Espere alguns minutos e reenvie. Se continuar, emita em contingência.'],
  '204': ['Já existe uma nota autorizada com este número.', 'Não emita de novo a mesma venda. Consulte a nota pela chave; se ela for outra venda, reenvie que o sistema usa o próximo número.'],
  '539': ['Já existe uma nota com este número, mas com outra chave.', 'Reenvie: o sistema usa o próximo número da série.'],
  '207': ['O CNPJ do cliente está errado.', 'Corrija o CNPJ no cadastro do cliente e reenvie.'],
  '237': ['O CPF do cliente está errado.', 'Corrija o CPF no cadastro do cliente e reenvie.'],
  '209': ['A inscrição estadual da sua empresa está errada.', 'Corrija em Fiscal > Empresa e reenvie.'],
  '232': ['Falta a inscrição estadual do cliente.', 'O cliente é contribuinte: preencha a inscrição estadual dele, ou marque como não contribuinte se ele não tiver.'],
  '233': ['A inscrição estadual do cliente não existe na SEFAZ.', 'Confira a inscrição com o cliente. Se ele não tiver, marque como não contribuinte.'],
  '225': ['A nota saiu fora do padrão da SEFAZ.', 'Confira os cadastros (cliente, produto, endereço). Se não achar o problema, fale com o suporte.'],
  '228': ['A data da nota está muito antiga.', 'Use "Corrigir data" na nota e reenvie.'],
  '703': ['A data da nota está no futuro.', 'Confira o relógio do computador e use "Corrigir data" na nota.'],
  '280': ['O certificado digital não foi aceito.', 'Confira o certificado em Fiscal > Certificado.'],
  '281': ['O certificado digital está vencido.', 'Compre ou renove o certificado A1 e envie em Fiscal > Certificado.'],
  '297': ['A assinatura da nota não bateu.', 'Reenvie. Se continuar, envie o certificado de novo.'],
  '301': ['Uso denegado: a sua empresa tem pendência na SEFAZ.', 'A nota não pode ser cancelada nem reenviada. Fale com o contador.'],
  '302': ['Uso denegado: o cliente tem pendência na SEFAZ.', 'A nota não pode ser cancelada nem reenviada. Fale com o contador.'],
  '462': ['O código CSC da NFC-e não foi aceito.', 'Confira o CSC e o ID do CSC em Fiscal > Empresa (pegue no portal da SEFAZ).'],
  '464': ['O QR Code da NFC-e não bateu.', 'Confira o CSC e o ID do CSC em Fiscal > Empresa.'],
  '528': ['O valor do ICMS não bate com a base e a alíquota.', 'Use "Corrigir impostos" na nota e reenvie.'],
  '564': ['O total dos produtos não bate com a soma dos itens.', 'Use "Corrigir impostos" na nota e reenvie.'],
  '610': ['O total da nota não bate com a soma dos valores.', 'Use "Corrigir impostos" na nota e reenvie.'],
  '694': ['Falta o ICMS do estado do cliente (DIFAL).', 'Venda para consumidor de outro estado: fale com o contador sobre a regra do produto.'],
  '778': ['O NCM de um produto não existe.', 'Corrija o NCM do produto em Fiscal > Impostos dos Produtos e reenvie.'],
  '501': ['Passou do prazo para cancelar.', 'Não dá mais para cancelar. Use nota de crédito, carta de correção ou devolução, conforme o caso.'],
  '220': ['Passou do prazo para cancelar.', 'Não dá mais para cancelar. Use nota de crédito, carta de correção ou devolução, conforme o caso.'],
  '218': ['Esta nota já está cancelada.', 'Nada a fazer: ela já não vale.'],
  '1200': ['O código cClassTrib não serve para este tipo de nota de débito.', 'Fale com o contador sobre o cClassTrib do produto.'],
  '1201': ['O código cClassTrib não serve para este tipo de nota de crédito.', 'Fale com o contador sobre o cClassTrib do produto.']
};

export function explicarRejeicao(cStat, motivo = '') {
  const c = String(cStat || '').trim();
  const e = REJEICOES[c];
  if (e) return { codigo: c, o_que_houve: e[0], como_resolver: e[1] };
  if (!c) return null;
  return {
    codigo: c,
    o_que_houve: motivo ? `A SEFAZ recusou: ${motivo}` : 'A SEFAZ recusou a nota.',
    como_resolver: 'Leia o motivo, corrija o cadastro citado e reenvie. Se não entender, fale com o suporte.'
  };
}

// O que a Carta de Correção NÃO pode corrigir (regra da NF-e)
export const CCE_NAO_CORRIGE = [
  'valores, quantidades, preços e impostos',
  'CPF ou CNPJ e inscrição estadual de quem vende ou compra',
  'a data de emissão ou de saída'
];
