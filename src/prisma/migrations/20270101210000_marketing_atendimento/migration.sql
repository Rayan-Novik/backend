-- Atendimento por setores no WhatsApp de marketing (bot de menu + canal/CRM)
ALTER TABLE `mkt_contatos`
  ADD COLUMN `setor` VARCHAR(20) NULL,
  ADD COLUMN `atendimento` VARCHAR(20) NOT NULL DEFAULT 'ENCERRADO',
  ADD COLUMN `atendente` VARCHAR(120) NULL,
  ADD COLUMN `nao_lidas` INT NOT NULL DEFAULT 0,
  ADD COLUMN `ultima_mensagem` VARCHAR(300) NULL,
  ADD COLUMN `ultima_mensagem_em` DATETIME(3) NULL,
  ADD COLUMN `ultima_campanha_em` DATETIME(3) NULL,
  ADD INDEX `idx_mkt_contatos_atendimento` (`atendimento`, `setor`, `ultima_mensagem_em`);
