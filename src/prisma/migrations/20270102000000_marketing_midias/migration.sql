-- Áudios, imagens e documentos recebidos no WhatsApp de marketing (dados pessoais: acesso só com login)
CREATE TABLE `mkt_midias` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `chave` VARCHAR(40) NOT NULL,
    `id_contato` INTEGER NULL,
    `tipo` VARCHAR(20) NOT NULL,
    `mime` VARCHAR(100) NOT NULL,
    `nome` VARCHAR(200) NULL,
    `tamanho` INTEGER NOT NULL DEFAULT 0,
    `dados` LONGBLOB NOT NULL,
    `transcricao` TEXT NULL,
    `criado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `mkt_midias_chave_key`(`chave`),
    INDEX `idx_mkt_midias_contato`(`id_contato`, `criado_em`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
