// Rotas da nota da venda (NFC-e, NF-e e NFS-e) para o PDV web e o Gestor (login do usuário)
import {
    opcoesNotaDaVenda, emitirNotaDaVenda, buscarClientesDaNota, pdfDaNota, urlConsultaNfse, responderErroNotaVenda,
} from '../../modules/fiscal/notas/notaDaVendaService.js';

export const opcoesNotaVenda = async (req, res) => {
    try {
        const r = await opcoesNotaDaVenda(req.tenantId, req.params.id_pedido);
        res.json({ ...r, consulta_nfse: { producao: urlConsultaNfse(1), teste: urlConsultaNfse(2) } });
    } catch (e) { responderErroNotaVenda(res, e); }
};

export const emitirNotaVenda = async (req, res) => {
    try {
        const { tipo, destinatario_id, caixa_id } = req.body || {};
        const r = await emitirNotaDaVenda(req.tenantId, req.params.id_pedido, tipo, {
            destinatario_id, caixa_id, origem: req.body?.origem || 'GESTOR', ambiente: 'WEB',
        });
        res.json(r);
    } catch (e) { responderErroNotaVenda(res, e); }
};

export const clientesDaNota = async (req, res) => {
    try { res.json(await buscarClientesDaNota(req.tenantId, req.query.busca)); } catch (e) { responderErroNotaVenda(res, e); }
};

export const pdfNotaVenda = async (req, res) => {
    try {
        const { pdf, nome } = await pdfDaNota(req.tenantId, req.params.id);
        res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${nome}"` });
        res.send(pdf);
    } catch (e) { responderErroNotaVenda(res, e); }
};
