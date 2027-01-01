-- Quem criou o pedido pelo Gestor ou pelo painel (vendedor). Pedidos antigos ficam sem vendedor.
ALTER TABLE `pedidos` ADD COLUMN `id_vendedor` INT NULL, ADD COLUMN `vendedor_nome` VARCHAR(120) NULL;
CREATE INDEX `idx_pedidos_tenant_vendedor` ON `pedidos`(`id_tenant`, `id_vendedor`);
