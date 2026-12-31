-- NFS-e Padrão Nacional (Sefin Nacional, leiaute DPS v1.02)
-- Código de tributação nacional e indicador da operação (IBS/CBS) no produto do tipo serviço
ALTER TABLE `produtos`
    ADD COLUMN `c_trib_nac` VARCHAR(6) NULL,
    ADD COLUMN `c_ind_op` VARCHAR(6) NULL;

-- Configuração da NFS-e de cada loja (série, numeração da DPS e regime perante o Simples)
CREATE TABLE `fiscal_nfse_config` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `ativo` BOOLEAN NOT NULL DEFAULT true,
    `serie` INTEGER NOT NULL DEFAULT 1,
    `ultimo_numero_homologacao` INTEGER NOT NULL DEFAULT 0,
    `ultimo_numero_producao` INTEGER NOT NULL DEFAULT 0,
    `op_simp_nac` INTEGER NOT NULL DEFAULT 3,
    `reg_ap_trib_sn` INTEGER NULL DEFAULT 1,
    `reg_esp_trib` INTEGER NOT NULL DEFAULT 0,
    `p_tot_trib_sn` DECIMAL(5, 2) NULL,
    `aliquota_iss` DECIMAL(5, 2) NULL,
    `c_trib_nac_padrao` VARCHAR(6) NULL,
    `c_nbs_padrao` VARCHAR(9) NULL,
    `c_ind_op_padrao` VARCHAR(6) NULL,
    `cst_ibs_cbs_padrao` VARCHAR(3) NULL DEFAULT '000',
    `cclass_trib_padrao` VARCHAR(6) NULL DEFAULT '000001',
    `descricao_padrao` VARCHAR(2000) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `fiscal_nfse_config_tenant_id_key`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Notas de serviço emitidas (DPS enviada e NFS-e devolvida pela Sefin Nacional)
CREATE TABLE `fiscal_nfse` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `estabelecimento_id` VARCHAR(191) NULL,
    `id_pedido` INTEGER NULL,
    `id_nota_legada` INTEGER NULL,
    `ambiente` INTEGER NOT NULL,
    `serie` INTEGER NOT NULL,
    `numero` INTEGER NOT NULL,
    `id_dps` VARCHAR(45) NOT NULL,
    `chave_acesso` VARCHAR(50) NULL,
    `numero_nfse` VARCHAR(20) NULL,
    `status` VARCHAR(30) NOT NULL DEFAULT 'PROCESSANDO',
    `motivo` TEXT NULL,
    `codigo_retorno` VARCHAR(20) NULL,
    `c_trib_nac` VARCHAR(6) NOT NULL,
    `c_nbs` VARCHAR(9) NULL,
    `descricao` TEXT NOT NULL,
    `tomador_doc` VARCHAR(14) NULL,
    `tomador_nome` VARCHAR(300) NULL,
    `valor_servicos` DECIMAL(15, 2) NOT NULL,
    `aliquota_iss` DECIMAL(5, 2) NULL,
    `iss_retido` BOOLEAN NOT NULL DEFAULT false,
    `xml_dps` LONGTEXT NULL,
    `xml_nfse` LONGTEXT NULL,
    `xml_evento` LONGTEXT NULL,
    `data_competencia` DATE NOT NULL,
    `data_emissao` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `data_autorizacao` DATETIME(3) NULL,
    `data_cancelamento` DATETIME(3) NULL,
    `motivo_cancelamento` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `fiscal_nfse_chave_acesso_key`(`chave_acesso`),
    UNIQUE INDEX `fiscal_nfse_tenant_ambiente_serie_numero_key`(`tenant_id`, `ambiente`, `serie`, `numero`),
    INDEX `fiscal_nfse_tenant_id_idx`(`tenant_id`),
    INDEX `fiscal_nfse_id_pedido_idx`(`id_pedido`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
