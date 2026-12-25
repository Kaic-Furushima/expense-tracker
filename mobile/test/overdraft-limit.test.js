import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';
import initSqlJs from 'sql.js';
import {createApi} from '../src/local-api/index.js';

const SQL = await initSqlJs();
let n = 0;
let api;

const ok = (method, url, body) => {
    const res = api.handle(method, url, body);
    assert.ok(res.status >= 200 && res.status < 300, `${method} ${url} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
};

beforeEach(() => {
    api = createApi(new SQL.Database(), {clock: () => new Date(2026, 4, 15, 12), newId: () => `o-${++n}`});
});

describe('limite do cheque especial', () => {
    it('guarda o limite, deixa o saldo ficar negativo e aceita limpar', () => {
        const acc = ok('POST', '/accounts', {name: 'Banco X', initialBalance: -150.5, overdraftLimit: 1000});
        assert.equal(acc.overdraftLimit, 1000);
        assert.equal(acc.balance, -150.5);
        ok('POST', '/expenses', {name: 'Mercado', amount: 80, date: '2026-05-10', accountId: acc.id, status: 'PAID'});
        assert.equal(ok('GET', '/accounts').find(a => a.id === acc.id).balance, -230.5);
        assert.equal(ok('PUT', `/accounts/${acc.id}`, {name: 'Banco X', initialBalance: -150.5, overdraftLimit: 0}).overdraftLimit, null);
    });

    it('cliente antigo (sem o campo) nao apaga o limite; limite negativo e recusado', () => {
        const acc = ok('POST', '/accounts', {name: 'Banco Y', overdraftLimit: 500});
        assert.equal(ok('PUT', `/accounts/${acc.id}`, {name: 'Banco Y'}).overdraftLimit, 500);
        assert.equal(api.handle('POST', '/accounts', {name: 'Banco Z', overdraftLimit: -1}).status, 400);
    });

    it('a previsao por conta mostra quando o saldo volta ao positivo', () => {
        const acc = ok('POST', '/accounts', {name: 'Banco W', initialBalance: -300});
        ok('POST', '/expenses', {name: 'Salario', type: 'INCOME', amount: 1000, date: '2026-05-20', accountId: acc.id, status: 'PENDING'});
        const up = ok('GET', `/api/upcoming?from=2026-05-15&to=2026-08-15&accountId=${acc.id}`);
        assert.equal(up.startBalance, -300);
        assert.equal(up.endBalance, 700);
    });
});
