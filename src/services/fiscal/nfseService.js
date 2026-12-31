// Substituído pela NFS-e Padrão Nacional (src/modules/fiscal/nfse). Manaus e os demais municípios
// emitem pela Sefin Nacional desde 01/01/2026; o envio antigo (ABRASF/Nota Manaus) foi desativado.
// Mantido só para quem ainda importar processarNFSe: repassa ao serviço novo.
import { NFSeService } from '../../modules/fiscal/nfse/NFSeService.js';

export const processarNFSe = async (pedido, _config, id_tenant) => {
  const r = await NFSeService.emitir(id_tenant, { id_pedido: pedido.id_pedido });
  return r.nota;
};
