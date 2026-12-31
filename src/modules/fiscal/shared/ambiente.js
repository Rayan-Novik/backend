import prisma from '../../../config/prisma.js';

// Ambiente da SEFAZ da loja: 1 = produção, 2 = homologação (teste, sem valor fiscal).
// Vem sempre da Configuração Fiscal da loja; nunca de um padrão fixo no código.
export async function ambienteDaLoja(tenantId) {
  const cfg = await prisma.configuracoes_fiscais.findUnique({ where: { id_tenant: Number(tenantId) } }).catch(() => null);
  return cfg?.ambiente === 'PRODUCAO' ? 1 : 2;
}
