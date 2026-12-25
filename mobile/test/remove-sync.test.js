import assert from 'node:assert/strict';
import {it} from 'node:test';
import initSqlJs from 'sql.js';
import {createApi} from '../src/local-api/index.js';
import {MIGRATIONS} from '../src/local-api/schema.js';

const SQL = await initSqlJs();
const leftovers = db => db.all("select name from sqlite_master where name like 'sync%' or sql like '%sync_%'").map(r => r.name);

it('um banco da versao com sincronizacao perde so o que era dela: os dados ficam e continuam editaveis', () => {
    const old = new SQL.Database();
    for (const sql of MIGRATIONS.slice(0, 12)) old.exec(sql);
    old.exec('pragma user_version = 12');
    old.exec(`insert into accounts (uuid, name, type, color, initial_cents, archived, updated_at) values ('a-1', 'Antiga', 'CHECKING', '#fff', 0, 0, '2026-01-01T00:00:00.000');
        insert into expenses (uuid, name, amount_cents, date, type, status, account_id, created_at, updated_at)
        values ('e-1', 'Pao', 500, '2026-05-01', 'EXPENSE', 'PAID', 1, '2026-05-01T00:00:00.000', '2026-05-01T00:00:00.000')`);
    assert.ok(old.exec('select count(*) from sync_outbox')[0].values[0][0] > 0, 'o banco antigo tinha a caixa de saida');

    const api = createApi(old);
    assert.deepEqual(leftovers(api.db), []);
    const [pao] = api.handle('GET', '/expenses').body;
    assert.equal(pao.name, 'Pao');
    assert.equal(api.handle('PUT', `/expenses/${pao.id}`, {...pao, amount: 7, tags: ['x']}).status, 200);
    assert.equal(api.handle('DELETE', `/expenses/${pao.id}`).status, 204);
});

it('um banco novo tambem nasce sem nada do sync', () => {
    assert.deepEqual(leftovers(createApi(new SQL.Database()).db), []);
});
