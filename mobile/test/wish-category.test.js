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
const category = kind => ok('GET', '/categories').find(c => c.kind === kind);

beforeEach(() => {
    api = createApi(new SQL.Database(), {clock: () => new Date(2026, 4, 15, 12), newId: () => `w-${++n}`});
});

describe('categoria no item da lista de desejos', () => {
    it('salva, troca e limpa a categoria; categoria de receita e recusada', () => {
        const expense = category('EXPENSE');
        const wish = ok('POST', '/wishes', {name: 'Fone', categoryId: expense.id});
        assert.equal(wish.categoryId, expense.id);
        assert.equal(ok('PUT', `/wishes/${wish.id}`, {name: 'Fone', categoryId: null}).categoryId, null);
        assert.equal(api.handle('POST', '/wishes', {name: 'X', categoryId: category('INCOME').id}).status, 400);
    });

    it('a categoria escolhida na compra vale para o item', () => {
        const [first, second] = ok('GET', '/categories').filter(c => c.kind === 'EXPENSE');
        const account = ok('GET', '/accounts')[0];
        const wish = ok('POST', '/wishes', {name: 'Fone', categoryId: first.id});
        const bought = ok('POST', `/wishes/${wish.id}/buy`, {price: 10, accountId: account.id, categoryId: second.id});
        assert.equal(bought.categoryId, second.id);
    });

    it('lancamento anotado como meta leva a categoria dele', () => {
        const expense = category('EXPENSE');
        const tx = ok('POST', '/expenses', {name: 'Mesa', amount: 50, date: '2026-05-02', categoryId: expense.id});
        assert.equal(ok('POST', `/wishes/from-expense/${tx.id}`, {}).categoryId, expense.id);
    });

    it('excluir a categoria mantem o item, sem categoria', () => {
        const expense = category('EXPENSE');
        ok('POST', '/wishes', {name: 'Fone', categoryId: expense.id});
        ok('DELETE', `/categories/${expense.id}`);
        assert.equal(ok('GET', '/wishes')[0].categoryId, null);
    });
});
