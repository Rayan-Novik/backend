-- Dados fiscais do fornecedor (preenchidos pelo XML de compra ou no Hub de Fornecedores)
ALTER TABLE `fornecedores`
    ADD COLUMN `inscricao_estadual` VARCHAR(20) NULL,
    ADD COLUMN `uf` VARCHAR(2) NULL,
    ADD COLUMN `cidade` VARCHAR(100) NULL,
    ADD COLUMN `cep` VARCHAR(9) NULL;
