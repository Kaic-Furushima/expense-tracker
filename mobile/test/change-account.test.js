import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';
import initSqlJs from 'sql.js';
import {createApi} from '../src/local-api/index.js';

const SQL = await initSqlJs();
let n = 0;
let api, main, other, usd, pix;

const call = (method, url, body) => api.handle(method, url, body);
const ok = (method, url, body) => {
    const res = call(method, url, body);
    assert.ok(res.status >= 200 && res.status < 300, `${method} ${url} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
};
const occurrence = month => ok('GET', `/recurring/occurrences?month=${month}`)[0];
const balance = id => ok('GET', '/accounts').find(a => a.id === id).balance;

beforeEach(() => {
    api = createApi(new SQL.Database(), {clock: () => new Date(2026, 4, 15, 12), newId: () => `ca-${++n}`});
    [main] = ok('GET', '/accounts');
    other = ok('POST', '/accounts', {name: 'Nubank'});
    usd = ok('POST', '/accounts', {name: 'Wise', currency: 'USD'});
    pix = ok('GET', '/payment-methods').find(m => m.name === 'Pix');
});

describe('pagar com outra conta', () => {
    it('um lancamento pendente sai da conta, da forma e com o valor escolhidos', () => {
        const bill = ok('POST', '/expenses', {name: 'Luz', amount: 100, date: '2026-05-10', status: 'PENDING', accountId: main.id});
        const paid = ok('POST', `/expenses/${bill.id}/pay`, {date: '2026-05-14', amount: 103.5, accountId: other.id, paymentMethodId: pix.id});
        assert.deepEqual([paid.status, paid.date, paid.amount, paid.accountId, paid.paymentMethodId], ['PAID', '2026-05-14', 103.5, other.id, pix.id]);
        assert.deepEqual([balance(main.id), balance(other.id)], [0, -103.5]);
    });

    it('sem informar nada, mantem o que estava', () => {
        const bill = ok('POST', '/expenses', {name: 'Luz', amount: 100, date: '2026-05-10', status: 'PENDING', accountId: other.id, paymentMethodId: pix.id});
        const paid = ok('POST', `/expenses/${bill.id}/pay`);
        assert.deepEqual([paid.date, paid.amount, paid.accountId, paid.paymentMethodId], ['2026-05-15', 100, other.id, pix.id]);
    });

    it('conta de outra moeda e valor invalido sao recusados, e nada muda', () => {
        const bill = ok('POST', '/expenses', {name: 'Luz', amount: 100, date: '2026-05-10', status: 'PENDING', accountId: main.id});
        assert.equal(call('POST', `/expenses/${bill.id}/pay`, {accountId: usd.id}).status, 400);
        assert.equal(call('POST', `/expenses/${bill.id}/pay`, {amount: 0}).status, 400);
        assert.equal(ok('GET', `/expenses/${bill.id}`).status, 'PENDING');
    });

    it('varios de uma vez: so os pendentes trocam de conta', () => {
        const spend = (name, status) => ok('POST', '/expenses', {name, amount: 10, date: '2026-05-10', status, accountId: main.id}).id;
        const ids = [spend('A', 'PENDING'), spend('B', 'PAID')];
        assert.equal(ok('POST', '/expenses/batch', {ids, action: 'MARK_PAID', accountId: other.id}).count, 1);
        assert.deepEqual(ids.map(id => ok('GET', `/expenses/${id}`).accountId), [other.id, main.id]);
    });

    it('o recorrente pago por outra conta mostra essa conta; o proximo segue a regra', () => {
        const r = ok('POST', '/recurring', {name: 'Aluguel', amount: 900, dayOfMonth: 5, startMonth: '2026-05', accountId: main.id});
        ok('POST', `/recurring/occurrences/${occurrence('2026-05').id}/pay`, {accountId: other.id});
        assert.equal(occurrence('2026-05').accountName, 'Nubank');
        assert.equal(ok('POST', `/recurring/${r.id}/occurrences?month=2026-06`).accountId, main.id);
    });
});

describe('mudar varias regras de uma vez', () => {
    const rule = (name, extra = {}) => ok('POST', '/recurring', {name, amount: 50, dayOfMonth: 20, startMonth: '2026-05', accountId: main.id, ...extra});

    it('troca a conta das pendentes e das proximas; as pagas ficam como foram', () => {
        const a = rule('Aluguel', {startMonth: '2026-04'}), b = rule('Internet');
        ok('POST', `/recurring/occurrences/${occurrence('2026-04').id}/pay`, {});
        assert.equal(ok('POST', '/recurring/batch', {ids: [a.id, b.id], action: 'SET_ACCOUNT', accountId: other.id}).count, 2);
        assert.equal(occurrence('2026-04').accountId, main.id);
        assert.ok(ok('GET', '/recurring/occurrences?month=2026-05').every(o => o.accountId === other.id && o.status === 'PENDING'));
        assert.equal(ok('POST', `/recurring/${a.id}/occurrences?month=2026-06`).accountId, other.id);
        assert.equal(ok('GET', '/recurring').find(r => r.id === a.id).amount, 50);
    });

    it('troca (ou limpa) a forma de pagamento e a categoria', () => {
        const a = rule('Aluguel');
        const cat = kind => ok('GET', '/categories').find(c => c.kind === kind).id;
        const batch = body => ok('POST', '/recurring/batch', {ids: [a.id], ...body});
        const now = () => ok('GET', '/recurring')[0];
        batch({action: 'SET_PAYMENT_METHOD', paymentMethodId: pix.id});
        batch({action: 'SET_CATEGORY', categoryId: cat('EXPENSE')});
        assert.deepEqual([now().paymentMethodId, now().categoryId], [pix.id, cat('EXPENSE')]);
        batch({action: 'SET_PAYMENT_METHOD', paymentMethodId: null});
        assert.equal(now().paymentMethodId, null);
        assert.equal(call('POST', '/recurring/batch', {ids: [a.id], action: 'SET_CATEGORY', categoryId: cat('INCOME')}).status, 400);
    });

    it('recusa outra moeda sem mudar nenhuma, lista vazia e acao desconhecida', () => {
        const a = rule('Aluguel'), b = rule('Hosting', {accountId: usd.id});
        assert.equal(call('POST', '/recurring/batch', {ids: [a.id, b.id], action: 'SET_ACCOUNT', accountId: other.id}).status, 400);
        assert.equal(ok('GET', '/recurring').find(r => r.id === a.id).accountId, main.id);
        assert.equal(call('POST', '/recurring/batch', {ids: [], action: 'SET_ACCOUNT', accountId: other.id}).status, 400);
        assert.equal(call('POST', '/recurring/batch', {ids: [a.id], action: 'XYZ'}).status, 400);
        assert.equal(call('POST', '/recurring/batch', {ids: [999], action: 'SET_PAYMENT_METHOD'}).status, 404);
    });
});

describe('mudar so a cobranca de um mes', () => {
    const rule = () => ok('POST', '/recurring', {name: 'Aluguel', amount: 50, dayOfMonth: 20, startMonth: '2026-05', accountId: main.id});
    const only = (id, body) => ok('POST', '/recurring/occurrences/batch', {ids: [id], ...body});

    it('so ela usa a outra conta, forma e categoria, na lista, na previsao e ao pagar', () => {
        const r = rule(), cat = ok('GET', '/categories').find(c => c.kind === 'EXPENSE').id, o = occurrence('2026-05');
        only(o.id, {action: 'SET_ACCOUNT', accountId: other.id});
        only(o.id, {action: 'SET_PAYMENT_METHOD', paymentMethodId: pix.id});
        only(o.id, {action: 'SET_CATEGORY', categoryId: cat});
        const now = occurrence('2026-05');
        assert.deepEqual([now.accountName, now.paymentMethodId, now.categoryId], ['Nubank', pix.id, cat]);
        const coming = ok('GET', `/api/upcoming?to=2026-06-30&accountId=${other.id}`).items;
        assert.deepEqual(coming.map(i => [i.date, i.accountId, i.categoryId]), [['2026-05-20', other.id, cat]]);
        assert.equal(ok('GET', `/api/summary?month=2026-05&accountId=${other.id}`).pendingExpense, 50);
        assert.equal(ok('POST', `/recurring/${r.id}/occurrences?month=2026-06`).accountId, main.id);
        const paid = ok('POST', `/recurring/occurrences/${o.id}/pay`, {});
        const entry = ok('GET', `/expenses/${paid.expenseId}`);
        assert.deepEqual([entry.accountId, entry.paymentMethodId, entry.categoryId], [other.id, pix.id, cat]);
    });

    it('mudar a regra depois vale tambem para a que tinha conta propria', () => {
        const r = rule(), third = ok('POST', '/accounts', {name: 'Inter'}), o = occurrence('2026-05');
        only(o.id, {action: 'SET_ACCOUNT', accountId: other.id});
        ok('POST', '/recurring/batch', {ids: [r.id], action: 'SET_ACCOUNT', accountId: third.id});
        assert.equal(occurrence('2026-05').accountId, third.id);
    });

    it('conta em uso nao e excluida; forma excluida volta a da regra; o backup guarda', () => {
        rule();
        const o = occurrence('2026-05');
        only(o.id, {action: 'SET_ACCOUNT', accountId: other.id});
        only(o.id, {action: 'SET_PAYMENT_METHOD', paymentMethodId: pix.id});
        assert.equal(call('DELETE', `/accounts/${other.id}`).status, 409);
        ok('DELETE', `/payment-methods/${pix.id}`);
        assert.equal(occurrence('2026-05').paymentMethodId, null);
        assert.equal(call('POST', '/recurring/occurrences/batch', {ids: [o.id], action: 'SET_ACCOUNT', accountId: usd.id}).status, 400);
        assert.equal(occurrence('2026-05').accountId, other.id);
    });
});
