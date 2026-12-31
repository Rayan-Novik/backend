-- Revenda: revendedores, faturas mensais deles e o vínculo da loja com o revendedor

CREATE TABLE IF NOT EXISTS `revendedores` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `nome` VARCHAR(255) NOT NULL,
    `documento` VARCHAR(20) NULL,
    `email` VARCHAR(255) NULL,
    `telefone` VARCHAR(20) NULL,
    `chave_pix` VARCHAR(255) NULL,
    `dia_vencimento` INTEGER NOT NULL DEFAULT 10,
    `ativo` BOOLEAN NOT NULL DEFAULT true,
    `bloqueado` BOOLEAN NOT NULL DEFAULT false,
    `observacoes` TEXT NULL,
    `criado_em` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `atualizado_em` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `revenda_faturas` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `id_revendedor` INTEGER NOT NULL,
    `competencia` VARCHAR(7) NOT NULL,
    `valor` DECIMAL(10, 2) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
    `vencimento` DATE NOT NULL,
    `itens` JSON NOT NULL,
    `external_id` VARCHAR(255) NULL,
    `pix_copia_cola` TEXT NULL,
    `url_pagamento` VARCHAR(500) NULL,
    `pago_em` TIMESTAMP(0) NULL,
    `criado_em` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `atualizado_em` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    UNIQUE INDEX `revenda_faturas_external_id_key`(`external_id`),
    UNIQUE INDEX `uk_revenda_fatura_competencia`(`id_revendedor`, `competencia`),
    INDEX `idx_revenda_fatura_status`(`status`),
    PRIMARY KEY (`id`),
    CONSTRAINT `revenda_faturas_id_revendedor_fkey` FOREIGN KEY (`id_revendedor`) REFERENCES `revendedores`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `tenants`
    ADD COLUMN `id_revendedor` INTEGER NULL,
    ADD COLUMN `revenda_preco_cliente` DECIMAL(10, 2) NULL,
    ADD COLUMN `revenda_adicionais` JSON NULL,
    ADD INDEX `idx_tenants_revendedor`(`id_revendedor`),
    ADD CONSTRAINT `tenants_id_revendedor_fkey` FOREIGN KEY (`id_revendedor`) REFERENCES `revendedores`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `Planos` ADD COLUMN `preco_repasse` DECIMAL(10, 2) NULL;
