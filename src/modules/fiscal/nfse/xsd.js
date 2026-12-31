// Confere um XML da NFS-e contra o XSD oficial (backend/nfse-nacional/oficial/xsd/1.02) antes do envio.
// Usa o PHP que o emissor de NF-e já exige (DOMDocument::schemaValidate). Sem PHP, a conferência é
// pulada ({ ok: null }) e a Receita continua validando no envio.
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const PASTA_XSD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../nfse-nacional/oficial/xsd/1.02');

const CODIGO_PHP = [
  '$x = stream_get_contents(STDIN);',
  'libxml_use_internal_errors(true);',
  '$d = new DOMDocument();',
  '$ok = $d->loadXML($x) && $d->schemaValidate($argv[1]);',
  '$erros = array_map(function ($e) { return trim($e->message); }, libxml_get_errors());',
  'echo json_encode(["ok" => (bool)$ok, "erros" => array_values(array_unique($erros))]);',
].join(' ');

export function validarXsd(xml, arquivo = 'DPS_v1.02.xsd') {
  return new Promise((resolve) => {
    let saida = '';
    let terminou = false;
    const fim = (r) => { if (!terminou) { terminou = true; resolve(r); } };
    let php;
    try {
      php = spawn(process.env.PHP_BIN || 'php', ['-r', CODIGO_PHP, '--', path.join(PASTA_XSD, arquivo)], { windowsHide: true });
    } catch {
      return fim({ ok: null, erros: [] });
    }
    const timer = setTimeout(() => { php.kill(); fim({ ok: null, erros: [] }); }, 15000);
    php.on('error', () => { clearTimeout(timer); fim({ ok: null, erros: [] }); });
    php.stdout.on('data', (b) => { saida += b; });
    php.on('close', () => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(saida);
        fim({ ok: !!r.ok, erros: r.erros || [] });
      } catch {
        fim({ ok: null, erros: [] });
      }
    });
    php.stdin.end(xml);
  });
}
