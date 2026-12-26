-- Reforma Tributária: guarda o CST do IBS/CBS e o NBS do produto
-- (antes a tela enviava esses campos, mas eles eram descartados).
-- Colunas opcionais: não afetam produtos já cadastrados.
ALTER TABLE `produtos`
  ADD COLUMN `cst_ibs_cbs` VARCHAR(3) NULL,
  ADD COLUMN `nbs` VARCHAR(20) NULL;

ALTER TABLE `fiscal_produtos`
  ADD COLUMN `cst_ibs_cbs` VARCHAR(3) NULL,
  ADD COLUMN `nbs` VARCHAR(20) NULL;
