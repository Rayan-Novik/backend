-- Módulos que cada plano inclui (ex.: ["FISCAL","PDV","IFOOD"]).
-- NULL = plano antigo, sem lista: libera todos os módulos.
ALTER TABLE `Planos` ADD COLUMN `modulos` JSON NULL;
