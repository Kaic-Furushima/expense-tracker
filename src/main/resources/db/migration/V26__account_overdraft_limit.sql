-- Limite do cheque especial (ou crédito) de uma conta. Aceita nulo: é opcional (nulo = sem limite informado), e
-- aparelhos com versão antiga do sync mandam linhas sem o campo.

alter table accounts add column overdraft_limit numeric(15, 2);
