-- A sincronizacao entre aparelhos deixou de existir: saem as tabelas que so ela usava (V14, V15 e V16). As colunas uuid e
-- updated_at das outras tabelas ficam: os backups do computador e do celular as levam.
drop table if exists sync_tombstones;
drop table if exists sync_state;
drop table if exists sync_sent;
drop table if exists sync_alias;
drop table if exists sync_pending;
