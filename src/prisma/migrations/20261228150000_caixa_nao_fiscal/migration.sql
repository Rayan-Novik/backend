-- Caixa não fiscal: vende sem NFC-e e não precisa de empresa/certificado. Só adiciona coluna e libera estabelecimento vazio, nenhum dado é apagado.
-- AlterTable
ALTER TABLE `pdv_caixas` ADD COLUMN `fiscal` BOOLEAN NOT NULL DEFAULT true,
    MODIFY `estabelecimento_id` VARCHAR(191) NULL;

