-- A cada quantos meses o pagamento recorrente se repete (1 = todo mês, 2 = bimestral, 3 = trimestral, 12 = anual…). Aceita
-- nulo de propósito: aparelhos com versão antiga do sync mandam linhas sem esse campo (nulo vale 1).

alter table recurring_payments add column every_months integer default 1;
