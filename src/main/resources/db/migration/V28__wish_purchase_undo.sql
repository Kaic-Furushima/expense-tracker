-- A compra desfeita quando o lancamento dela vai para a lixeira: restaurar o lancamento devolve o item a "comprado" e tira de
-- novo o dinheiro da caixinha. Sao so anotacoes (sem chave estrangeira): o lancamento ou a caixinha podem deixar de existir.
alter table wish_items add column undo_expense_id bigint;
alter table wish_items add column undo_real_price decimal(15, 2);
alter table wish_items add column undo_purchase_date date;
alter table wish_items add column undo_pot_id bigint;
alter table wish_items add column undo_pot_amount decimal(15, 2);
