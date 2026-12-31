-- Planos montados pelo revendedor, controle das lojas dele e acesso de suporte
CREATE TABLE `revenda_planos` (
    `id` INT NOT NULL AUTO_INCREMENT,
    `id_revendedor` INT NOT NULL,
    `nome` VARCHAR(120) NOT NULL,
    `descricao` TEXT NULL,
    `preco_cliente` DECIMAL(10, 2) NULL,
    `modulos` JSON NULL,
    `limite_caixas` INT NOT NULL DEFAULT 1,
    `limite_usuarios` INT NOT NULL DEFAULT 3,
    `limite_produtos` INT NULL,
    `ativo` BOOLEAN NOT NULL DEFAULT true,
    `criado_em` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `atualizado_em` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    INDEX `idx_revenda_planos_revendedor`(`id_revendedor`),
    PRIMARY KEY (`id`),
    CONSTRAINT `revenda_planos_id_revendedor_fkey` FOREIGN KEY (`id_revendedor`) REFERENCES `revendedores`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `tenants`
    ADD COLUMN `id_revenda_plano` INT NULL,
    ADD COLUMN `revenda_suspensa` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `revenda_suporte_autorizado` BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX `idx_tenants_revenda_plano` ON `tenants`(`id_revenda_plano`);
ALTER TABLE `tenants` ADD CONSTRAINT `tenants_id_revenda_plano_fkey` FOREIGN KEY (`id_revenda_plano`) REFERENCES `revenda_planos`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE `revenda_suporte_acessos` (
    `id` INT NOT NULL AUTO_INCREMENT,
    `id_revendedor` INT NOT NULL,
    `id_tenant` INT NOT NULL,
    `motivo` VARCHAR(255) NULL,
    `ip` VARCHAR(64) NULL,
    `criado_em` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `expira_em` DATETIME(0) NOT NULL,
    `encerrado_em` DATETIME(0) NULL,
    INDEX `idx_suporte_acessos_tenant`(`id_tenant`, `criado_em`),
    INDEX `idx_suporte_acessos_revendedor`(`id_revendedor`),
    PRIMARY KEY (`id`),
    CONSTRAINT `revenda_suporte_acessos_id_revendedor_fkey` FOREIGN KEY (`id_revendedor`) REFERENCES `revendedores`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `revenda_suporte_acessos_id_tenant_fkey` FOREIGN KEY (`id_tenant`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
