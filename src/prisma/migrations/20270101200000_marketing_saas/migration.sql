-- Marketing da Gestão SaaS (loja master): contatos/funil, disparos de WhatsApp (Zapo) e posts da Meta
CREATE TABLE `mkt_contatos` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `id_externo` VARCHAR(60) NULL,
  `nome` VARCHAR(160) NULL,
  `primeiro_nome` VARCHAR(80) NULL,
  `ultimo_nome` VARCHAR(80) NULL,
  `telefone` VARCHAR(20) NOT NULL,
  `email` VARCHAR(160) NULL,
  `cpf_criptografado` VARCHAR(255) NULL,
  `data_nascimento` DATE NULL,
  `empresa` VARCHAR(160) NULL,
  `carteira` VARCHAR(120) NULL,
  `etiquetas` VARCHAR(500) NULL,
  `etapa` VARCHAR(20) NOT NULL DEFAULT 'NOVO',
  `origem` VARCHAR(20) NOT NULL DEFAULT 'IMPORTACAO',
  `observacao` TEXT NULL,
  `optout` BOOLEAN NOT NULL DEFAULT false,
  `optout_em` DATETIME(3) NULL,
  `ultima_interacao` DATETIME(3) NULL,
  `criado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `atualizado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_mkt_contatos_telefone` (`telefone`),
  INDEX `idx_mkt_contatos_etapa` (`etapa`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `mkt_campanhas` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `nome` VARCHAR(120) NOT NULL,
  `mensagem` TEXT NOT NULL,
  `imagem_url` VARCHAR(500) NULL,
  `filtro` JSON NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'RASCUNHO',
  `intervalo_min_s` INT NOT NULL DEFAULT 20,
  `intervalo_max_s` INT NOT NULL DEFAULT 60,
  `limite_dia` INT NOT NULL DEFAULT 150,
  `agendada_para` DATETIME(3) NULL,
  `total` INT NOT NULL DEFAULT 0,
  `enviados` INT NOT NULL DEFAULT 0,
  `erros` INT NOT NULL DEFAULT 0,
  `criado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `atualizado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `mkt_envios` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `id_campanha` INT NOT NULL,
  `id_contato` INT NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
  `erro` VARCHAR(255) NULL,
  `wa_id` VARCHAR(120) NULL,
  `enviado_em` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_mkt_envios_campanha_contato` (`id_campanha`, `id_contato`),
  INDEX `idx_mkt_envios_status` (`id_campanha`, `status`),
  INDEX `idx_mkt_envios_data` (`enviado_em`),
  CONSTRAINT `fk_mkt_envios_campanha` FOREIGN KEY (`id_campanha`) REFERENCES `mkt_campanhas`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_mkt_envios_contato` FOREIGN KEY (`id_contato`) REFERENCES `mkt_contatos`(`id`) ON DELETE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `mkt_posts` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `legenda` TEXT NOT NULL,
  `imagem_url` VARCHAR(500) NOT NULL,
  `redes` VARCHAR(40) NOT NULL DEFAULT 'facebook,instagram',
  `agendado_para` DATETIME(3) NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'RASCUNHO',
  `fb_post_id` VARCHAR(80) NULL,
  `ig_media_id` VARCHAR(80) NULL,
  `erro` VARCHAR(500) NULL,
  `publicado_em` DATETIME(3) NULL,
  `criado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `idx_mkt_posts_status` (`status`, `agendado_para`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
