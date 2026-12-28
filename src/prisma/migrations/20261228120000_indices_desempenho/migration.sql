-- Índices compostos para as consultas mais usadas (só adiciona, não altera nem apaga dados)
CREATE INDEX `idx_pedidos_tenant_data` ON `pedidos`(`id_tenant`, `data_pedido`);
CREATE INDEX `idx_pedidos_tenant_entrega` ON `pedidos`(`id_tenant`, `status_entrega`);
CREATE INDEX `idx_pedidos_tenant_canal` ON `pedidos`(`id_tenant`, `canal_venda`);
CREATE INDEX `idx_produtos_tenant_ativo` ON `produtos`(`id_tenant`, `ativo`);
CREATE INDEX `idx_nf_tenant_data` ON `notas_fiscais`(`id_tenant`, `data_emissao`);
CREATE INDEX `idx_transacoes_tenant_data` ON `transacoes_financeiras`(`id_tenant`, `data_criacao`);
CREATE INDEX `idx_whats_msg_contato_data` ON `WhatsappMensagens`(`remoteJid`, `id_tenant`, `data_envio`);
CREATE INDEX `idx_log_estoque_produto_data` ON `log_estoque`(`id_produto`, `data_movimentacao`);
