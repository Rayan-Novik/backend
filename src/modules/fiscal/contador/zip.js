// Gerador de arquivo ZIP simples (sem dependências): DEFLATE via zlib + CRC32.
// Suficiente para o pacote do contador (centenas/milhares de XMLs pequenos).
import zlib from 'zlib';

const TABELA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = TABELA_CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dataDos(d) {
  const ano = Math.max(1980, d.getFullYear());
  return {
    hora: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    data: ((ano - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  };
}

/**
 * @param {{ nome: string, conteudo: string|Buffer }[]} arquivos
 * @returns {Buffer}
 */
export function criarZip(arquivos) {
  const partes = [];
  const central = [];
  let offset = 0;
  const { hora, data } = dataDos(new Date());

  for (const arq of arquivos) {
    const nome = Buffer.from(arq.nome.replace(/\\/g, '/'), 'utf8');
    const dados = Buffer.isBuffer(arq.conteudo) ? arq.conteudo : Buffer.from(String(arq.conteudo), 'utf8');
    const comprimido = zlib.deflateRawSync(dados, { level: 9 });
    const usarDeflate = comprimido.length < dados.length;
    const corpo = usarDeflate ? comprimido : dados;
    const crc = crc32(dados);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);            // versão mínima
    local.writeUInt16LE(0x0800, 6);        // bit 11: nomes em UTF-8
    local.writeUInt16LE(usarDeflate ? 8 : 0, 8);
    local.writeUInt16LE(hora, 10);
    local.writeUInt16LE(data, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(corpo.length, 18);
    local.writeUInt32LE(dados.length, 22);
    local.writeUInt16LE(nome.length, 26);
    local.writeUInt16LE(0, 28);
    partes.push(local, nome, corpo);

    const cab = Buffer.alloc(46);
    cab.writeUInt32LE(0x02014b50, 0);
    cab.writeUInt16LE(20, 4);
    cab.writeUInt16LE(20, 6);
    cab.writeUInt16LE(0x0800, 8);
    cab.writeUInt16LE(usarDeflate ? 8 : 0, 10);
    cab.writeUInt16LE(hora, 12);
    cab.writeUInt16LE(data, 14);
    cab.writeUInt32LE(crc, 16);
    cab.writeUInt32LE(corpo.length, 20);
    cab.writeUInt32LE(dados.length, 24);
    cab.writeUInt16LE(nome.length, 28);
    cab.writeUInt16LE(0, 30);
    cab.writeUInt16LE(0, 32);
    cab.writeUInt16LE(0, 34);
    cab.writeUInt16LE(0, 36);
    cab.writeUInt32LE(0, 38);
    cab.writeUInt32LE(offset, 42);
    central.push(cab, nome);

    offset += local.length + nome.length + corpo.length;
  }

  const tamCentral = central.reduce((s, b) => s + b.length, 0);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0);
  fim.writeUInt16LE(0, 4);
  fim.writeUInt16LE(0, 6);
  fim.writeUInt16LE(arquivos.length, 8);
  fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(tamCentral, 12);
  fim.writeUInt32LE(offset, 16);
  fim.writeUInt16LE(0, 20);

  if (arquivos.length > 65535 || offset > 0xfffffff0) {
    throw new Error('Pacote grande demais para um único ZIP. Gere por mês.');
  }
  return Buffer.concat([...partes, ...central, fim]);
}
