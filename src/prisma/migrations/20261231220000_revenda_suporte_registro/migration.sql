-- Registro completo do acesso de suporte do revendedor: de onde entrou, quando saiu e como,
-- e cada mudança feita na loja durante o acesso
ALTER TABLE `revenda_suporte_acessos`
    ADD COLUMN `nome_revendedor` VARCHAR(150) NULL,
    ADD COLUMN `aparelho` VARCHAR(255) NULL,
    ADD COLUMN `entrou_em` DATETIME(0) NULL,
    ADD COLUMN `ip_painel` VARCHAR(64) NULL,
    ADD COLUMN `aparelho_painel` VARCHAR(255) NULL,
    ADD COLUMN `ultimo_uso_em` DATETIME(0) NULL,
    ADD COLUMN `saida_tipo` VARCHAR(30) NULL;

CREATE TABLE `revenda_suporte_acoes` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `id_acesso` INTEGER NOT NULL,
    `metodo` VARCHAR(10) NOT NULL,
    `rota` VARCHAR(255) NOT NULL,
    `descricao` VARCHAR(255) NULL,
    `status` INTEGER NULL,
    `criado_em` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    INDEX `idx_suporte_acoes_acesso`(`id_acesso`, `criado_em`),
    PRIMARY KEY (`id`),
    CONSTRAINT `revenda_suporte_acoes_id_acesso_fkey` FOREIGN KEY (`id_acesso`) REFERENCES `revenda_suporte_acessos`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
