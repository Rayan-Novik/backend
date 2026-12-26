-- Integração iFood completa: app único (distribuído), pedidos e eventos
ALTER TABLE `IfoodAuth`
    ADD COLUMN `tipo_app` VARCHAR(20) NOT NULL DEFAULT 'CENTRALIZADO',
    ADD COLUMN `merchantName` VARCHAR(255) NULL,
    ADD COLUMN `ultimo_polling` DATETIME(0) NULL,
    ADD COLUMN `ultimo_erro` VARCHAR(500) NULL;

CREATE TABLE `ifood_vinculos` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `id_tenant` INTEGER NOT NULL,
    `user_code` VARCHAR(50) NOT NULL,
    `verifier` TEXT NOT NULL,
    `url` VARCHAR(500) NOT NULL,
    `expira_em` DATETIME(0) NOT NULL,
    `token_temp` TEXT NULL,
    `refresh_temp` TEXT NULL,
    `expira_token` DATETIME(0) NULL,
    `criado_em` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    UNIQUE INDEX `ifood_vinculos_id_tenant_key`(`id_tenant`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ifood_pedidos` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `id_tenant` INTEGER NOT NULL,
    `id_pedido` INTEGER NULL,
    `ifood_order_id` VARCHAR(64) NOT NULL,
    `merchant_id` VARCHAR(64) NOT NULL,
    `display_id` VARCHAR(20) NULL,
    `status` VARCHAR(40) NOT NULL DEFAULT 'PLACED',
    `status_logistica` VARCHAR(40) NULL,
    `order_type` VARCHAR(20) NULL,
    `order_timing` VARCHAR(20) NULL,
    `entregue_por` VARCHAR(20) NULL,
    `codigo_coleta` VARCHAR(20) NULL,
    `agendado_para` DATETIME(0) NULL,
    `confirmar_ate` DATETIME(0) NULL,
    `total` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `a_receber` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `is_test` BOOLEAN NOT NULL DEFAULT false,
    `cancelamento` JSON NULL,
    `disputa` JSON NULL,
    `estoque_baixado` BOOLEAN NOT NULL DEFAULT false,
    `dados` JSON NOT NULL,
    `criado_em` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `atualizado_em` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    UNIQUE INDEX `ifood_pedidos_ifood_order_id_key`(`ifood_order_id`),
    INDEX `idx_ifood_pedidos_tenant_status`(`id_tenant`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ifood_eventos` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `id_tenant` INTEGER NOT NULL,
    `event_id` VARCHAR(64) NOT NULL,
    `order_id` VARCHAR(64) NULL,
    `code` VARCHAR(10) NOT NULL,
    `full_code` VARCHAR(60) NULL,
    `criado_ifood` DATETIME(3) NULL,
    `dados` JSON NULL,
    `processado_em` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    UNIQUE INDEX `ifood_eventos_event_id_key`(`event_id`),
    INDEX `idx_ifood_eventos_pedido`(`id_tenant`, `order_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
