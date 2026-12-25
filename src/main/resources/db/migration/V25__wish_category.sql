-- Categoria (opcional) do item da lista de desejos. Aceita nulo: é opcional, e aparelhos com versão antiga do sync
-- mandam linhas sem o campo.

alter table wish_items add column category_id bigint;
alter table wish_items add constraint fk_wish_category foreign key (category_id) references categories (id) on delete set null;
