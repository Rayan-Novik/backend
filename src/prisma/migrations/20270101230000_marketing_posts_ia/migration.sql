-- Imagens de marketing guardadas no banco (a skill de posts roda no computador do dono)
CREATE TABLE `mkt_imagens` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `chave` VARCHAR(40) NOT NULL,
    `mime` VARCHAR(30) NOT NULL DEFAULT 'image/jpeg',
    `dados` LONGBLOB NOT NULL,
    `largura` INTEGER NULL,
    `altura` INTEGER NULL,
    `origem` VARCHAR(20) NOT NULL DEFAULT 'IA',
    `criado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `mkt_imagens_chave_key`(`chave`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Quem criou o post (IA ou pessoa) e o tema, para a fila de publicações
ALTER TABLE `mkt_posts` ADD COLUMN `origem` VARCHAR(20) NULL, ADD COLUMN `tema` VARCHAR(150) NULL;
