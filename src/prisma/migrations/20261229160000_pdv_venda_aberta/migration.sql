-- Venda em andamento de cada caixa (carrinho e cliente), compartilhada entre o PDV de computador e o PDV web
CREATE TABLE IF NOT EXISTS `pdv_vendas_abertas` (
    `caixa_id` VARCHAR(64) NOT NULL,
    `tenant_id` VARCHAR(64) NOT NULL,
    `dados_json` LONGTEXT NOT NULL,
    `origem` VARCHAR(10) NOT NULL,
    `versao` INTEGER NOT NULL DEFAULT 1,
    `atualizado_em` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    INDEX `idx_venda_aberta_tenant`(`tenant_id`),
    PRIMARY KEY (`caixa_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
