// Assinatura XMLDSig da DPS e do pedido de evento da NFS-e Nacional.
// Assina o elemento com Id (infDPS ou infPedReg); a Signature fica logo depois dele, dentro da raiz.
// Algoritmo: RSA-SHA1 com C14N (o padrão do leiaute). NFSE_ASSINATURA=sha256 troca para RSA-SHA256.
import forge from 'node-forge';
import { SignedXml } from 'xml-crypto';

const ALG = {
  sha1: {
    assinatura: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
    digest: 'http://www.w3.org/2000/09/xmldsig#sha1',
  },
  sha256: {
    assinatura: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    digest: 'http://www.w3.org/2001/04/xmlenc#sha256',
  },
};
const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';

// Lê o certificado A1 (.pfx em base64) e devolve a chave privada e o certificado em PEM
export function lerCertificadoA1(pfxBase64, senha) {
  let p12;
  try {
    const der = forge.util.createBuffer(Buffer.from(pfxBase64, 'base64').toString('binary'));
    p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), false, senha);
  } catch (e) {
    const err = new Error('Não foi possível abrir o certificado digital. Confira a senha do certificado em Configurações Fiscais.');
    err.status = 422;
    throw err;
  }
  const chaves = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || [];
  const chavesSimples = p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || [];
  const certs = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  const chave = (chaves[0] || chavesSimples[0])?.key;
  if (!chave || !certs.length) {
    const err = new Error('O certificado digital não tem chave privada. Envie o arquivo .pfx (A1) completo.');
    err.status = 422;
    throw err;
  }
  // Certificado do titular: o que corresponde à chave privada
  const modulo = chave.n.toString(16);
  const certTitular = certs.map((b) => b.cert).find((c) => c?.publicKey?.n?.toString(16) === modulo) || certs[0].cert;
  return {
    chavePem: forge.pki.privateKeyToPem(chave),
    certPem: forge.pki.certificateToPem(certTitular),
    validade: certTitular.validity,
    titular: certTitular.subject.getField('CN')?.value || '',
  };
}

export function assinarElemento(xml, nomeElemento, { chavePem, certPem }) {
  const alg = ALG[String(process.env.NFSE_ASSINATURA || 'sha1').toLowerCase()] || ALG.sha1;
  const sig = new SignedXml({
    privateKey: chavePem,
    publicCert: certPem,
    signatureAlgorithm: alg.assinatura,
    canonicalizationAlgorithm: C14N,
  });
  const xpath = `//*[local-name(.)='${nomeElemento}']`;
  sig.addReference({ xpath, transforms: [ENVELOPED, C14N], digestAlgorithm: alg.digest });
  sig.computeSignature(xml, { location: { reference: xpath, action: 'after' } });
  return sig.getSignedXml();
}
