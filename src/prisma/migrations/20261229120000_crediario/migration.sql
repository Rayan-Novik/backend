-- Crediário: limite de compra a prazo por cliente
ALTER TABLE `fiscal_formas_pagamento` ADD COLUMN `fin_crediario` BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE `crediario_config` (
    `id_tenant` INTEGER NOT NULL,
    `limite_padrao` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `bloquear_atraso_dias` INTEGER NULL,
    `juros_mes_percent` DECIMAL(6, 3) NOT NULL DEFAULT 0,
    `multa_percent` DECIMAL(6, 3) NOT NULL DEFAULT 0,
    `carencia_dias` INTEGER NOT NULL DEFAULT 0,
    `atualizado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id_tenant`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `crediario_clientes` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `id_tenant` INTEGER NOT NULL,
    `id_usuario` INTEGER NOT NULL,
    `limite` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `bloqueado` BOOLEAN NOT NULL DEFAULT false,
    `motivo_bloqueio` VARCHAR(255) NULL,
    `dia_vencimento` INTEGER NULL,
    `observacao` TEXT NULL,
    `criado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `atualizado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `crediario_clientes_id_tenant_id_usuario_key`(`id_tenant`, `id_usuario`),
    INDEX `crediario_clientes_id_tenant_idx`(`id_tenant`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `crediario_historico` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `id_tenant` INTEGER NOT NULL,
    `id_usuario` INTEGER NOT NULL,
    `tipo` VARCHAR(20) NOT NULL,
    `valor_anterior` DECIMAL(10, 2) NULL,
    `valor_novo` DECIMAL(10, 2) NULL,
    `motivo` VARCHAR(255) NULL,
    `criado_por` INTEGER NULL,
    `criado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `crediario_historico_id_tenant_id_usuario_idx`(`id_tenant`, `id_usuario`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
