-- Pagamento automático passa a ser escolha de cada pagamento recorrente (antes era uma opção geral). Aceita nulo de
-- propósito: aparelhos com versão antiga do sync mandam linhas sem esse campo (nulo vale desligado). Quem já usava a
-- opção geral ligada mantém o comportamento nos pagamentos que já existem.

alter table recurring_payments add column auto_pay boolean default false;
update recurring_payments set auto_pay = true
    where exists (select 1 from app_settings where setting_key = 'autoPayRecurring' and setting_value = 'true');
