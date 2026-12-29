-- Baixa automática configurada na finalizadora
ALTER TABLE `fiscal_formas_pagamento`
    ADD COLUMN `fin_modo` VARCHAR(12) NULL,
    ADD COLUMN `fin_dias` INTEGER NULL,
    ADD COLUMN `fin_dias_uteis` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `fin_parcelas` INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN `fin_intervalo_dias` INTEGER NOT NULL DEFAULT 30,
    ADD COLUMN `fin_taxa_percent` DECIMAL(6, 3) NOT NULL DEFAULT 0,
    ADD COLUMN `fin_taxa_fixa` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `fin_taxa_tratamento` VARCHAR(10) NULL,
    ADD COLUMN `fin_baixa_auto` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `fin_id_categoria` INTEGER NULL;

ALTER TABLE `financeiro_contas_receber`
    ADD COLUMN `origem_regra` VARCHAR(12) NULL,
    ADD COLUMN `id_finalizadora` VARCHAR(36) NULL;
