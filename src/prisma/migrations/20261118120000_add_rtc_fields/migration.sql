-- AlterTable
ALTER TABLE `fiscal_notas` 
  ADD COLUMN `rtc_payload` JSON NULL,
  ADD COLUMN `rtc_versao` VARCHAR(20) NULL,
  ADD COLUMN `rtc_estado` VARCHAR(30) NULL;

-- CreateTable
CREATE TABLE IF NOT EXISTS `fiscal_rtc_calculos` (
  `id` VARCHAR(191) NOT NULL,
  `tenant_id` VARCHAR(191) NOT NULL,
  `nota_id` VARCHAR(191) NULL,
  `operacao_id` VARCHAR(191) NULL,
  `versao_calc` VARCHAR(20) NULL,
  `estado` VARCHAR(30) NULL,
  `memoria_calculo` LONGTEXT NULL,
  `avisos` TEXT NULL,
  `tempo_ms` INTEGER NULL,
  `criado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  INDEX `fiscal_rtc_calculos_tenant_id_idx`(`tenant_id`),
  INDEX `fiscal_rtc_calculos_nota_id_idx`(`nota_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
