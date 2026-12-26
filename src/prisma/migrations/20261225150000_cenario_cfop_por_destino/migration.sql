-- CFOP por destino no Tipo de Venda (cenário fiscal)
ALTER TABLE `fiscal_cenarios_fiscais` ADD COLUMN `cfop_interestadual` VARCHAR(4) NULL;
ALTER TABLE `fiscal_cenarios_fiscais` ADD COLUMN `cfop_interestadual_nao_contrib` VARCHAR(4) NULL;
ALTER TABLE `fiscal_cenarios_fiscais` ADD COLUMN `cfop_exterior` VARCHAR(4) NULL;
