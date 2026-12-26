-- The account, payment method and category of one single occurrence, when only that month changes (null follows the rule).
alter table recurring_occurrences add column own_account_id bigint;
alter table recurring_occurrences add column own_payment_method_id bigint;
alter table recurring_occurrences add column own_category_id bigint;
alter table recurring_occurrences add constraint fk_occurrence_own_account foreign key (own_account_id) references accounts (id);
alter table recurring_occurrences add constraint fk_occurrence_own_method foreign key (own_payment_method_id) references payment_methods (id) on delete set null;
alter table recurring_occurrences add constraint fk_occurrence_own_category foreign key (own_category_id) references categories (id) on delete set null;
