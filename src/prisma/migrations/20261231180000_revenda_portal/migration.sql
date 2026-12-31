-- Portal do revendedor: login próprio, cadastro com aprovação, código de indicação e progresso das aulas
ALTER TABLE `revendedores`
    ADD COLUMN `status` VARCHAR(20) NOT NULL DEFAULT 'APROVADO',
    ADD COLUMN `senha_hash` VARCHAR(255) NULL,
    ADD COLUMN `codigo` VARCHAR(20) NULL,
    ADD COLUMN `sessao_versao` INT NOT NULL DEFAULT 0,
    ADD COLUMN `convite_token` VARCHAR(64) NULL,
    ADD COLUMN `convite_expira` DATETIME NULL,
    ADD COLUMN `ultimo_acesso` DATETIME NULL,
    ADD COLUMN `cidade` VARCHAR(120) NULL,
    ADD COLUMN `apresentacao` TEXT NULL,
    ADD COLUMN `aprender_progresso` JSON NULL;

CREATE UNIQUE INDEX `revendedores_codigo_key` ON `revendedores`(`codigo`);
CREATE UNIQUE INDEX `revendedores_email_key` ON `revendedores`(`email`);
CREATE UNIQUE INDEX `revendedores_convite_token_key` ON `revendedores`(`convite_token`);
CREATE INDEX `idx_revendedores_status` ON `revendedores`(`status`);
