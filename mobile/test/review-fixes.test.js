import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';
import initSqlJs from 'sql.js';
import {createApi} from '../src/local-api/index.js';

const SQL = await initSqlJs();
let n = 0;
let api;
let now;

const ok = (method, url, body) => {
    const res = api.handle(method, url, body);
    assert.ok(res.status >= 200 && res.status < 300, `${method} ${url} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
};
const rule = (extra = {}) => ok('POST', '/recurring', {name: 'Aluguel', amount: 1000, dayOfMonth: 20, startMonth: '2026-05', ...extra});
const occurrence = (month, id) => ok('GET', `/recurring/occurrences?month=${month}`).find(o => o.recurringId === id);

beforeEach(() => {
    now = new Date(2026, 4, 15, 12, 0, 0); // 15/05/2026
    api = createApi(new SQL.Database(), {clock: () => now, newId: () => `v-${++n}`});
});

describe('recorrentes', () => {
    it('encurtar o mes final tira as pendentes depois dele', () => {
        const r = rule({startMonth: '2026-03'});
        ok('POST', `/recurring/${r.id}/occurrences?month=2026-06`); // aberta adiantada
        ok('PUT', `/recurring/${r.id}`, {...r, endMonth: '2026-04'});
        assert.equal(occurrence('2026-05', r.id), undefined);
        assert.equal(occurrence('2026-06', r.id), undefined);
        assert.equal(occurrence('2026-04', r.id).status, 'PENDING');
    });

    it('encurtar o mes final mantem a que ja foi paga', () => {
        const r = rule();
        ok('POST', `/recurring/occurrences/${occurrence('2026-05', r.id).id}/pay`, {});
        ok('PUT', `/recurring/${r.id}`, {...r, startMonth: '2026-04', endMonth: '2026-04'});
        assert.equal(occurrence('2026-05', r.id).status, 'PAID');
    });

    it('regra pausada nao entra na previsao do mes', () => {
        const r = rule();
        assert.equal(ok('GET', '/api/summary?month=2026-05').pendingExpense, 1000);
        ok('PUT', `/recurring/${r.id}`, {...r, active: false});
        assert.equal(ok('GET', '/api/summary?month=2026-05').pendingExpense, 0);
    });

    it('restaurar da lixeira volta a marcar a ocorrencia como paga', () => {
        const r = rule();
        const paid = ok('POST', `/recurring/occurrences/${occurrence('2026-05', r.id).id}/pay`, {date: '2026-05-14'});
        const other = ok('POST', '/expenses', {name: 'Outro', amount: 5, date: '2026-05-14'});
        ok('POST', '/expenses/batch', {ids: [paid.expenseId, other.id], action: 'DELETE'});
        assert.equal(occurrence('2026-05', r.id).status, 'SKIPPED');
        ok('POST', `/trash/EXPENSE/${other.id}/restore`);
        assert.equal(occurrence('2026-05', r.id).status, 'SKIPPED', 'outro lancamento nao mexe na ocorrencia');
        ok('POST', `/trash/EXPENSE/${paid.expenseId}/restore`);
        const back = occurrence('2026-05', r.id);
        assert.deepEqual([back.status, back.paidDate, back.expenseId], ['PAID', '2026-05-14', paid.expenseId]);
    });

    it('restaurar nao mexe numa ocorrencia que ja foi paga de novo', () => {
        const r = rule();
        const id = occurrence('2026-05', r.id).id;
        const first = ok('POST', `/recurring/occurrences/${id}/pay`, {});
        ok('DELETE', `/expenses/${first.expenseId}`);
        now = new Date(2026, 4, 15, 13, 0, 0);
        const second = ok('POST', `/recurring/occurrences/${id}/pay`, {});
        ok('POST', `/trash/EXPENSE/${first.expenseId}/restore`);
        assert.equal(occurrence('2026-05', r.id).expenseId, second.expenseId);
    });

    it('editar o lancamento pago atualiza a data e o valor da ocorrencia', () => {
        const r = rule();
        const paid = ok('POST', `/recurring/occurrences/${occurrence('2026-05', r.id).id}/pay`, {});
        ok('PUT', `/expenses/${paid.expenseId}`, {name: 'Aluguel', amount: 990, date: '2026-05-10'});
        const o = occurrence('2026-05', r.id);
        assert.deepEqual([o.paidDate, o.amount], ['2026-05-10', 990]);
    });
});

describe('orcamentos', () => {
    const limit = (id, month) => ok('GET', `/budgets?month=${month}`).find(b => b.categoryId === id)?.amount;
    it('"este mes e os seguintes" vale mesmo depois de um "so este mes"', () => {
        const id = ok('GET', '/categories').find(c => c.kind === 'EXPENSE').id;
        ok('PUT', `/budgets/${id}?month=2026-01`, {amount: 500, scope: 'FROM_MONTH'});
        ok('PUT', `/budgets/${id}?month=2026-05`, {amount: 600, scope: 'ONLY_MONTH'});
        assert.equal(limit(id, '2026-06'), 500);
        ok('PUT', `/budgets/${id}?month=2026-05`, {amount: 800, scope: 'FROM_MONTH'});
        assert.deepEqual([limit(id, '2026-04'), limit(id, '2026-05'), limit(id, '2026-06')], [500, 800, 800]);
        ok('DELETE', `/budgets/${id}?month=2026-04`);
        assert.deepEqual([limit(id, '2026-03'), limit(id, '2026-04'), limit(id, '2026-06')], [500, undefined, undefined]);
    });
});

describe('lembretes', () => {
    it('avisa das contas a pagar em outra moeda, com o valor nela', () => {
        const usd = ok('POST', '/accounts', {name: 'Wise', currency: 'USD'});
        ok('POST', '/expenses', {name: 'Hosting', amount: 20, date: '2026-05-16', status: 'PENDING', accountId: usd.id});
        const r = ok('GET', '/api/reminders').find(x => x.title.includes('Hosting'));
        assert.ok(r, 'sem lembrete');
        assert.match(r.detail, /US\$/);
    });
});

describe('relatorio', () => {
    it('correcao de saldo entra so no saldo, nao em receitas, despesas ou categorias', () => {
        const [account] = ok('GET', '/accounts');
        ok('POST', '/expenses', {name: 'Mercado', amount: 40, date: '2026-05-10'});
        ok('POST', `/accounts/${account.id}/adjust-balance`, {balance: 100});
        const d = api.services.reports.collect('2026-05-01', '2026-05-31');
        assert.deepEqual([d.income, d.expense, d.adjustment, d.balance], [0, 4000, 14000, 10000]);
        assert.deepEqual(d.byCategory.map(([, cents]) => cents), [4000]);
    });
});

describe('desfazer a exclusao de uma compra da lista de desejos', () => {
    let account, pot, wish;
    const item = () => ok('GET', '/wishes').find(w => w.id === wish.id);
    const potBalance = () => ok('GET', '/pots').find(p => p.id === pot.id).balance;
    const buy = (extra = {}) => ok('POST', `/wishes/${wish.id}/buy`, {price: 750, date: '2026-05-10', accountId: account.id, usePot: true, ...extra});
    const back = id => ok('POST', `/trash/EXPENSE/${id}/restore`);
    beforeEach(() => {
        [account] = ok('GET', '/accounts');
        pot = ok('POST', '/pots', {name: 'Eletrônicos', mode: 'VARIABLE'});
        ok('POST', `/pots/${pot.id}/deposit`, {amount: 1000});
        wish = ok('POST', '/wishes', {name: 'Monitor', estimatedPrice: 800, potId: pot.id});
    });

    it('volta a comprado e tira de novo o dinheiro da caixinha, quantas vezes for', () => {
        const {expenseId} = buy();
        for (let i = 0; i < 2; i++) {
            ok('DELETE', `/expenses/${expenseId}`);
            assert.deepEqual([item().status, potBalance()], ['WISHED', 1000]);
            back(expenseId);
            const w = item();
            assert.deepEqual([w.status, w.realPrice, w.purchaseDate, w.expenseId, potBalance()], ['BOUGHT', 750, '2026-05-10', expenseId, 250]);
        }
    });

    it('compra parcelada volta com o preco total', () => {
        const {expenseId} = buy({installments: 3});
        const {ids} = ok('DELETE', `/expenses/${expenseId}?scope=FOLLOWING`);
        ids.forEach(back);
        assert.deepEqual([item().status, item().realPrice, potBalance()], ['BOUGHT', 750, 250]);
    });

    it('sem a caixinha na compra, ela nao e mexida', () => {
        const {expenseId} = buy({usePot: false});
        ok('DELETE', `/expenses/${expenseId}`);
        back(expenseId);
        assert.deepEqual([item().status, potBalance()], ['BOUGHT', 1000]);
    });

    it('nao mexe no item comprado de novo ou descartado', () => {
        const first = buy();
        ok('DELETE', `/expenses/${first.expenseId}`);
        const second = buy({price: 700});
        back(first.expenseId);
        assert.deepEqual([item().expenseId, potBalance()], [second.expenseId, 300]);
        ok('DELETE', `/expenses/${second.expenseId}`);
        ok('POST', `/wishes/${wish.id}/discard`);
        back(second.expenseId);
        assert.deepEqual([item().status, potBalance()], ['DISCARDED', 1000]);
    });

    it('caixinha sem dinheiro ou excluida: so a compra volta', () => {
        const {expenseId} = buy();
        ok('DELETE', `/expenses/${expenseId}`);
        ok('POST', `/pots/${pot.id}/withdraw`, {amount: 900});
        back(expenseId);
        assert.deepEqual([item().status, potBalance()], ['BOUGHT', 100]);
        ok('DELETE', `/expenses/${expenseId}`);
        ok('DELETE', `/pots/${pot.id}`);
        back(expenseId);
        assert.equal(item().status, 'BOUGHT');
    });

    it('continua valendo depois de restaurar um backup', () => {
        const {expenseId} = buy();
        ok('DELETE', `/expenses/${expenseId}`);
        api.services.backup.restore(api.services.backup.dump());
        back(expenseId);
        assert.deepEqual([item().status, potBalance()], ['BOUGHT', 250]);
    });
});
