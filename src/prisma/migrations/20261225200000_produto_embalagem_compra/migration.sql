-- Embalagem de compra do produto (ex.: compra em CX com 12 UN)
ALTER TABLE `produtos`
    ADD COLUMN `unidade_compra` VARCHAR(6) NULL,
    ADD COLUMN `fator_compra` DECIMAL(10, 3) NULL;

-- Vínculo item do fornecedor -> produto da loja (lembrado na entrada de notas)
CREATE TABLE `produto_fornecedor_vinculos` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `id_tenant` INTEGER NOT NULL,
    `id_produto` INTEGER NOT NULL,
    `cnpj_fornecedor` VARCHAR(14) NOT NULL,
    `codigo_fornecedor` VARCHAR(60) NOT NULL,
    `ean` VARCHAR(14) NULL,
    `unidade_compra` VARCHAR(6) NULL,
    `fator` DECIMAL(10, 3) NOT NULL DEFAULT 1.000,
    `atualizado_em` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `uk_vinculo_fornecedor_item`(`id_tenant`, `cnpj_fornecedor`, `codigo_fornecedor`),
    INDEX `idx_vinculo_produto`(`id_produto`),
    PRIMARY KEY (`id`),
    CONSTRAINT `produto_fornecedor_vinculos_id_produto_fkey` FOREIGN KEY (`id_produto`) REFERENCES `produtos`(`id_produto`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
