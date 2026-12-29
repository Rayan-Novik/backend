-- Cadastro único de clientes: dados para nota ligados ao cliente da loja
ALTER TABLE `fiscal_destinatarios` ADD COLUMN `id_usuario` INTEGER NULL;
CREATE INDEX `fiscal_destinatarios_tenant_id_id_usuario_idx` ON `fiscal_destinatarios`(`tenant_id`, `id_usuario`);
