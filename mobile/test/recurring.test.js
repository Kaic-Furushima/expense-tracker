import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';
import initSqlJs from 'sql.js';
import {createApi} from '../src/local-api/index.js';

const SQL = await initSqlJs();
let n = 0;
let api;
let main;

const call = (method, url, body) => api.handle(method, url, body);
const ok = (method, url, body) => {
    const res = call(method, url, body);
    assert.ok(res.status >= 200 && res.status < 300, `${method} ${url} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
};
const rule = (extra = {}) => ok('POST', '/recurring', {name: 'Aluguel', amount: 1000, dayOfMonth: 5, startMonth: '2026-05', ...extra});
const occurrences = month => ok('GET', `/recurring/occurrences?month=${month}`);
/** O pagamento automatico e escolha de cada regra: liga nas que existem. */
const autoPayAll = () => { for (const r of ok('GET', '/recurring')) ok('PUT', `/recurring/${r.id}`, {...r, autoPay: true}); };

beforeEach(() => {
    api = createApi(new SQL.Database(), {clock: () => new Date(2026, 4, 15, 12, 0, 0), newId: () => `r-${++n}`}); // 15/05/2026
    main = ok('GET', '/accounts')[0];
});

describe('regras', () => {
    it('cria a regra com valores padrao e gera a ocorrencia do mes', () => {
        const r = ok('POST', '/recurring', {name: ' Internet ', amount: 99.9, dayOfMonth: 10});
        assert.deepEqual([r.name, r.type, r.amount, r.variableAmount, r.active, r.accountName, r.startMonth, r.endMonth],
            ['Internet', 'EXPENSE', 99.9, false, true, 'Conta principal', '2026-05', null]);
        const [o] = occurrences('2026-05');
        assert.deepEqual([o.name, o.dueDate, o.status, o.amount, o.recurringId], ['Internet', '2026-05-10', 'PENDING', 99.9, r.id]);
        assert.equal(occurrences('2026-06').length, 0); // meses futuros so existem depois de chegar
    });

    it('cria as ocorrencias atrasadas desde o inicio da regra, uma so vez', () => {
        rule({startMonth: '2026-03'});
        assert.deepEqual(occurrences('2026-03').map(o => o.dueDate), ['2026-03-05']);
        assert.equal(occurrences('2026-04').length, 1);
        assert.equal(occurrences('2026-05').length, 1);
        assert.equal(api.db.value('select count(*) from recurring_occurrences'), 3);
    });

    it('dia 31 cai no ultimo dia de meses curtos; mes final limita; regra inativa nao gera', () => {
        rule({name: 'Fim do mês', dayOfMonth: 31, startMonth: '2026-02'});
        assert.equal(occurrences('2026-02')[0].dueDate, '2026-02-28');
        assert.equal(occurrences('2026-04')[0].dueDate, '2026-04-30');
        rule({name: 'Acabou', startMonth: '2026-02', endMonth: '2026-03'});
        assert.equal(occurrences('2026-05').filter(o => o.name === 'Acabou').length, 0);
        assert.equal(occurrences('2026-03').filter(o => o.name === 'Acabou').length, 1);
        rule({name: 'Parada', active: false});
        assert.equal(occurrences('2026-05').filter(o => o.name === 'Parada').length, 0);
    });

    it('um pagamento do mes seguinte pode ser pago adiantado', () => {
        const r = rule({name: 'Faculdade', amount: 230.71, dayOfMonth: 1});
        const o = ok('POST', `/recurring/${r.id}/occurrences?month=2026-06`);
        assert.deepEqual([o.dueDate, o.status, o.amount], ['2026-06-01', 'PENDING', 230.71]);
        assert.equal(ok('POST', `/recurring/${r.id}/occurrences?month=2026-06`).id, o.id); // nao cria de novo
        assert.equal(ok('POST', `/recurring/occurrences/${o.id}/pay`, {date: '2026-05-26'}).status, 'PAID');
        assert.equal(occurrences('2026-06').length, 1);
        assert.equal(call('POST', `/recurring/${r.id}/occurrences?month=2026-04`).status, 400); // antes do inicio
    });

    it('valida os campos', () => {
        const res = call('POST', '/recurring', {name: ' ', dayOfMonth: 40});
        assert.equal(res.status, 400);
        assert.equal(res.body.errors.name, 'Informe o nome do pagamento.');
        assert.equal(res.body.errors.dayOfMonth, 'O dia deve estar entre 1 e 31.');
        assert.equal(call('POST', '/recurring', {name: 'x', dayOfMonth: 5}).body.detail, 'Informe o valor ou marque como variável.');
        assert.equal(call('POST', '/recurring', {name: 'x', dayOfMonth: 5, amount: 1, startMonth: '05/2026'}).status, 400);
        assert.equal(call('POST', '/recurring', {name: 'x', dayOfMonth: 5, amount: 1, startMonth: '2026-05', endMonth: '2026-04'}).status, 400);
        assert.equal(call('POST', '/recurring', {name: 'x', dayOfMonth: 5, amount: 1, accountId: 99}).status, 404);
        assert.equal(call('PUT', '/recurring/99', {name: 'x', dayOfMonth: 5, amount: 1}).status, 404);
    });

    it('valor variavel nao tem valor fixo', () => {
        const r = rule({name: 'Luz', variableAmount: true, amount: undefined});
        assert.deepEqual([r.amount, r.variableAmount], [null, true]);
        assert.equal(occurrences('2026-05')[0].amount, null);
    });

    it('alterar a regra muda so as pendentes; as pagas mantem o valor', () => {
        const r = rule({startMonth: '2026-04'});
        const april = occurrences('2026-04')[0];
        ok('POST', `/recurring/occurrences/${april.id}/pay`, {});
        ok('PUT', `/recurring/${r.id}`, {name: 'Aluguel novo', amount: 1200, dayOfMonth: 8, startMonth: '2026-04'});
        const paid = occurrences('2026-04')[0];
        const pending = occurrences('2026-05')[0];
        assert.deepEqual([paid.status, paid.amount, paid.dueDate], ['PAID', 1000, '2026-04-05']);
        assert.deepEqual([pending.status, pending.amount, pending.dueDate, pending.name], ['PENDING', 1200, '2026-05-08', 'Aluguel novo']);
    });

    it('excluir a regra apaga as ocorrencias mas mantem os lancamentos', () => {
        const r = rule();
        ok('POST', `/recurring/occurrences/${occurrences('2026-05')[0].id}/pay`, {});
        assert.equal(call('DELETE', `/recurring/${r.id}`).status, 204);
        assert.equal(ok('GET', '/recurring').length, 0);
        assert.equal(occurrences('2026-05').length, 0);
        assert.equal(ok('GET', '/expenses').length, 1);
        assert.equal(call('DELETE', `/recurring/${r.id}`).status, 404);
    });

    it('conta e categoria usadas pela regra nao somem sem aviso', () => {
        const cat = ok('GET', '/categories')[0];
        const r = rule({categoryId: cat.id});
        assert.equal(r.categoryName, cat.name);
        ok('DELETE', `/categories/${cat.id}`);
        assert.equal(ok('GET', '/recurring')[0].categoryId, null);
        assert.equal(call('DELETE', `/accounts/${main.id}`).status, 409);
    });
});

describe('ocorrencias', () => {
    it('pagar cria o lancamento com os dados da regra', () => {
        const cat = ok('GET', '/categories')[1];
        const pix = ok('GET', '/payment-methods').find(m => m.name === 'Pix');
        rule({categoryId: cat.id, paymentMethodId: pix.id});
        const o = occurrences('2026-05')[0];
        const paid = ok('POST', `/recurring/occurrences/${o.id}/pay`, {});
        assert.deepEqual([paid.status, paid.paidDate, paid.amount], ['PAID', '2026-05-15', 1000]);
        const e = ok('GET', `/expenses/${paid.expenseId}`);
        assert.deepEqual([e.name, e.description, e.amount, e.date, e.status, e.type, e.categoryId, e.paymentMethodName, e.accountName],
            ['Aluguel', 'Pagamento recorrente', 1000, '2026-05-15', 'PAID', 'EXPENSE', cat.id, 'Pix', 'Conta principal']);
        assert.equal(call('POST', `/recurring/occurrences/${o.id}/pay`, {}).status, 409);
    });

    it('pode pagar em outra data, com outro valor, outra conta e outra forma de pagamento', () => {
        const wallet = ok('POST', '/accounts', {name: 'Carteira', type: 'WALLET'});
        const cash = ok('GET', '/payment-methods').find(m => m.name === 'Dinheiro');
        rule();
        const o = occurrences('2026-05')[0];
        const paid = ok('POST', `/recurring/occurrences/${o.id}/pay`, {date: '2026-05-03', amount: 950.5, accountId: wallet.id, paymentMethodId: cash.id});
        assert.deepEqual([paid.paidDate, paid.amount, paid.accountName === undefined], ['2026-05-03', 950.5, false]);
        const e = ok('GET', `/expenses/${paid.expenseId}`);
        assert.deepEqual([e.date, e.amount, e.accountName, e.paymentMethodName], ['2026-05-03', 950.5, 'Carteira', 'Dinheiro']);
    });

    it('variavel exige o valor; receita vira receita', () => {
        rule({name: 'Luz', variableAmount: true, amount: undefined});
        rule({name: 'Salário', type: 'INCOME', amount: 5000});
        const luz = occurrences('2026-05').find(o => o.name === 'Luz');
        assert.equal(call('POST', `/recurring/occurrences/${luz.id}/pay`, {}).status, 400);
        assert.equal(call('POST', `/recurring/occurrences/${luz.id}/pay`, {amount: 0}).status, 400);
        assert.equal(ok('POST', `/recurring/occurrences/${luz.id}/pay`, {amount: 87.3}).amount, 87.3);
        const salary = occurrences('2026-05').find(o => o.name === 'Salário');
        const paid = ok('POST', `/recurring/occurrences/${salary.id}/pay`, null);
        assert.equal(ok('GET', `/expenses/${paid.expenseId}`).type, 'INCOME');
        assert.equal(ok('GET', '/accounts')[0].balance, 4912.7);
    });

    it('pular e reabrir', () => {
        rule();
        const o = occurrences('2026-05')[0];
        assert.equal(ok('POST', `/recurring/occurrences/${o.id}/skip`).status, 'SKIPPED');
        assert.equal(call('POST', `/recurring/occurrences/${o.id}/pay`, {}).status, 200); // pulada ainda pode ser paga
        const paid = occurrences('2026-05')[0];
        assert.equal(call('POST', `/recurring/occurrences/${paid.id}/skip`).status, 409);
        assert.equal(call('POST', `/recurring/occurrences/${paid.id}/reopen`).status, 409);
        assert.equal(call('POST', '/recurring/occurrences/999/skip').status, 404);
    });

    it('reabrir traz de volta uma ocorrencia pulada', () => {
        rule();
        const o = occurrences('2026-05')[0];
        ok('POST', `/recurring/occurrences/${o.id}/skip`);
        assert.equal(ok('POST', `/recurring/occurrences/${o.id}/reopen`).status, 'PENDING');
    });

    it('excluir o lancamento pago pula a ocorrencia (para o automatico nao recriar)', () => {
        rule();
        const paid = ok('POST', `/recurring/occurrences/${occurrences('2026-05')[0].id}/pay`, {});
        ok('DELETE', `/expenses/${paid.expenseId}`);
        const o = occurrences('2026-05')[0];
        assert.deepEqual([o.status, o.expenseId, o.paidDate], ['SKIPPED', null, null]);
    });
});

describe('desfazer o pagamento', () => {
    const balance = () => ok('GET', '/accounts')[0].balance;

    it('manda o lancamento para a lixeira, tira o valor do saldo e a ocorrencia volta a pendente', () => {
        rule();
        const o = occurrences('2026-05')[0];
        const paid = ok('POST', `/recurring/occurrences/${o.id}/pay`, {});
        assert.equal(balance(), -1000);

        const back = ok('POST', `/recurring/occurrences/${o.id}/unpay`);
        assert.deepEqual([back.status, back.expenseId, back.paidDate, back.amount], ['PENDING', null, null, 1000]);
        assert.equal(balance(), 0);
        assert.equal(ok('GET', '/expenses').length, 0);
        assert.equal(call('GET', `/expenses/${paid.expenseId}`).status, 404);
        assert.equal(call('POST', `/recurring/occurrences/${o.id}/unpay`).status, 409); // nada mais a desfazer
        assert.equal(call('POST', '/recurring/occurrences/999/unpay').status, 404);
        // e da para pagar de novo
        assert.equal(ok('POST', `/recurring/occurrences/${o.id}/pay`, {}).status, 'PAID');
        assert.equal(balance(), -1000);
    });

    it('um valor variavel volta a pedir o valor', () => {
        rule({name: 'Luz', variableAmount: true, amount: undefined});
        const o = occurrences('2026-05')[0];
        ok('POST', `/recurring/occurrences/${o.id}/pay`, {amount: 87.3});
        const back = ok('POST', `/recurring/occurrences/${o.id}/unpay`);
        assert.deepEqual([back.status, back.amount], ['PENDING', null]);
    });

    it('com o automatico ligado e o vencimento passado fica pendente (atrasada) e o automatico nao paga de novo', () => {
        rule({dayOfMonth: 1});
        autoPayAll();
        const o = occurrences('2026-05')[0];
        assert.equal(o.status, 'PAID');
        const back = ok('POST', `/recurring/occurrences/${o.id}/unpay`);
        assert.deepEqual([back.status, back.paidDate, back.dueDate], ['PENDING', null, '2026-05-01']);
        assert.equal(occurrences('2026-05')[0].status, 'PENDING'); // continua atrasada, nao e paga sozinha
        assert.equal(balance(), 0);
        assert.equal(ok('GET', '/expenses').length, 0);
        // paga na mao quando quiser
        assert.equal(ok('POST', `/recurring/occurrences/${o.id}/pay`, {}).status, 'PAID');
        assert.equal(balance(), -1000);
    });

    it('com o automatico ligado e o vencimento ainda por vir, volta a pendente', () => {
        rule({dayOfMonth: 20});
        autoPayAll();
        const o = occurrences('2026-05')[0];
        ok('POST', `/recurring/occurrences/${o.id}/pay`, {});
        assert.equal(ok('POST', `/recurring/occurrences/${o.id}/unpay`).status, 'PENDING');
        assert.equal(occurrences('2026-05')[0].status, 'PENDING'); // o vencimento (dia 20) ainda nao chegou
    });

    it('regra criada no proprio dia de vencimento e paga sozinha: mudar o dia e desfazer deixa pendente no dia novo', () => {
        const r = rule({name: 'Criada hoje', dayOfMonth: 15}); // hoje e dia 15
        autoPayAll();
        const paid = occurrences('2026-05').find(x => x.name === 'Criada hoje');
        assert.deepEqual([paid.status, paid.paidDate], ['PAID', '2026-05-15']);
        ok('PUT', `/recurring/${r.id}`, {...r, dayOfMonth: 18}); // uma ocorrencia paga nao muda com a regra
        assert.equal(occurrences('2026-05').find(x => x.name === 'Criada hoje').dueDate, '2026-05-15');

        const back = ok('POST', `/recurring/occurrences/${paid.id}/unpay`);
        assert.deepEqual([back.status, back.dueDate], ['PENDING', '2026-05-18']);
        assert.equal(balance(), 0);
        assert.equal(occurrences('2026-05').find(x => x.name === 'Criada hoje').status, 'PENDING'); // o automatico espera o dia 18
    });

    it('excluir a regra pode levar junto os lancamentos que ela criou', () => {
        const keep = rule({name: 'Fica'});
        const gone = rule({name: 'Some', amount: 70});
        occurrences('2026-05').forEach(o => ok('POST', `/recurring/occurrences/${o.id}/pay`, {}));
        assert.equal(balance(), -1070);
        assert.deepEqual(ok('GET', '/recurring').map(r => [r.name, r.createdCount]), [['Fica', 1], ['Some', 1]]);

        assert.equal(call('DELETE', `/recurring/${keep.id}`).status, 204); // padrao: o lancamento fica
        assert.equal(balance(), -1070);
        assert.equal(call('DELETE', `/recurring/${gone.id}?withTransactions=true`).status, 204);
        assert.equal(balance(), -1000);
        assert.equal(ok('GET', '/expenses').length, 1);
        assert.equal(ok('GET', '/recurring').length, 0);
    });
});

describe('pagamento automatico', () => {
    it('paga o que venceu (mes atual e anterior), nao o variavel, o inativo nem os muito antigos', () => {
        rule({name: 'Fixa venceu', dayOfMonth: 10, startMonth: '2026-03'});
        rule({name: 'Fixa depois', dayOfMonth: 20, startMonth: '2026-05'});
        rule({name: 'Variável', variableAmount: true, amount: undefined, dayOfMonth: 1, startMonth: '2026-05'});
        const off = rule({name: 'Inativa', dayOfMonth: 1, startMonth: '2026-05'});
        ok('PUT', `/recurring/${off.id}`, {...off, active: false});

        autoPayAll();

        const status = (month, name) => occurrences(month).find(o => o.name === name)?.status;
        assert.equal(status('2026-05', 'Fixa venceu'), 'PAID');
        assert.equal(status('2026-04', 'Fixa venceu'), 'PAID');
        assert.equal(status('2026-03', 'Fixa venceu'), 'PENDING'); // mais de um mes atras: pede confirmacao
        assert.equal(status('2026-05', 'Fixa depois'), 'PENDING');
        assert.equal(status('2026-05', 'Variável'), 'PENDING');
        assert.equal(status('2026-05', 'Inativa'), 'PENDING');
        const expense = ok('GET', '/expenses?q=Fixa venceu').find(e => e.date === '2026-05-10');
        assert.ok(expense, 'o lancamento usa a data de vencimento');
        // chamar de novo nao duplica
        occurrences('2026-05');
        assert.equal(ok('GET', '/expenses?q=Fixa venceu').length, 2);
    });

    it('mudar o mes inicial: adiar tira as pendentes anteriores, adiantar cria as que faltam', () => {
        const r = rule({name: 'Plano', dayOfMonth: 20, startMonth: '2026-03'});
        assert.equal(occurrences('2026-03').length, 1);
        ok('PUT', `/recurring/${r.id}`, {...r, startMonth: '2026-05'});
        assert.equal(occurrences('2026-03').length, 0);
        assert.equal(occurrences('2026-05').length, 1);
        ok('PUT', `/recurring/${r.id}`, {...r, startMonth: '2026-04'});
        assert.equal(occurrences('2026-04').length, 1);
    });

    it('adiar o inicio de uma regra que ja foi paga sozinha apaga a ocorrencia e manda o lancamento para a lixeira', () => {
        const r = rule({name: 'Dentista', dayOfMonth: 11, startMonth: '2026-05', autoPay: true}); // hoje e dia 15: ja venceu e foi paga
        assert.equal(occurrences('2026-05')[0].status, 'PAID');
        assert.equal(ok('GET', '/expenses').length, 1);
        ok('PUT', `/recurring/${r.id}`, {...r, startMonth: '2026-06'});
        assert.equal(occurrences('2026-05').length, 0);
        assert.equal(ok('GET', '/expenses').length, 0);
    });

    it('a cada 3 meses: so tem ocorrencia de 3 em 3 meses a partir do inicio', () => {
        const r = rule({name: 'Seguro', dayOfMonth: 10, startMonth: '2026-02', everyMonths: 3});
        assert.equal(r.everyMonths, 3);
        const has = m => occurrences(m).filter(o => o.name === 'Seguro').length;
        assert.deepEqual(['2026-02', '2026-03', '2026-04', '2026-05'].map(has), [1, 0, 0, 1]);
        ok('PUT', `/recurring/${r.id}`, {...r, everyMonths: 2});
        assert.equal(has('2026-05'), 0); // a pendente de maio saiu do novo calendario (fev, abr, jun)
        assert.equal(has('2026-04'), 1);
    });

    it('por padrao a regra nao e automatica: vencida, continua pendente; so a que foi ligada e paga sozinha', () => {
        const manual = rule({name: 'Manual', dayOfMonth: 1});
        rule({name: 'Auto', dayOfMonth: 1, autoPay: true});
        assert.equal(manual.autoPay, false);
        const status = name => occurrences('2026-05').find(x => x.name === name).status;
        assert.deepEqual([status('Manual'), status('Auto')], ['PENDING', 'PAID']);
        const variable = rule({name: 'Var', variableAmount: true, amount: undefined, autoPay: true});
        assert.equal(variable.autoPay, false); // valor variavel sempre pede confirmacao
    });

    it('nao paga antes do vencimento (dia 18 no dia 15 continua pendente)', () => {
        rule({name: 'Conta do dia 18', dayOfMonth: 18, startMonth: '2026-05'});
        autoPayAll();
        const o = occurrences('2026-05').find(x => x.name === 'Conta do dia 18');
        assert.deepEqual([o.status, o.dueDate], ['PENDING', '2026-05-18']);
        assert.equal(ok('GET', '/expenses').length, 0);
    });

    it('desligado, nada e pago sozinho', () => {
        rule({dayOfMonth: 1});
        occurrences('2026-05');
        assert.equal(ok('GET', '/expenses').length, 0);
    });
});

describe('resumo e "Por vir"', () => {
    it('as pendentes entram na previsao do mes', () => {
        rule({name: 'Aluguel', amount: 1000});
        rule({name: 'Salário', type: 'INCOME', amount: 3000});
        rule({name: 'Variável', variableAmount: true, amount: undefined});
        const s = ok('GET', '/api/summary?month=2026-05');
        assert.deepEqual([s.pendingExpense, s.pendingIncome, s.projectedBalance], [1000, 3000, 2000]);
        assert.equal(ok('GET', `/api/summary?month=2026-05&accountId=${main.id}`).pendingExpense, 1000);
    });

    it('lista as pendentes e as dos proximos meses que ainda nao existem', () => {
        rule({name: 'Aluguel', dayOfMonth: 5, amount: 1000, startMonth: '2026-04'});
        rule({name: 'Luz', variableAmount: true, amount: undefined, dayOfMonth: 20, startMonth: '2026-05'});
        rule({name: 'Acaba em junho', dayOfMonth: 25, amount: 50, startMonth: '2026-05', endMonth: '2026-06'});
        const u = ok('GET', '/api/upcoming?from=2026-05-15&to=2026-07-31');
        assert.deepEqual(u.items.map(i => [i.name, i.date, i.amount, i.overdue]), [
            ['Aluguel', '2026-04-05', 1000, true], // atrasada desde abril
            ['Aluguel', '2026-05-05', 1000, true],
            ['Luz', '2026-05-20', null, false],
            ['Acaba em junho', '2026-05-25', 50, false],
            ['Aluguel', '2026-06-05', 1000, false],
            ['Luz', '2026-06-20', null, false],
            ['Acaba em junho', '2026-06-25', 50, false],
            ['Aluguel', '2026-07-05', 1000, false],
            ['Luz', '2026-07-20', null, false]
        ]);
        assert.equal(u.unknownAmounts, 3);
        assert.equal(u.outgoing, 1000 + 1000 + 50 + 1000 + 50 + 1000);
        assert.equal(call('GET', '/api/upcoming?from=2026-05-15&to=2026-07-31&accountId=99').body.items.length, 0);
    });

    it('com inicio no futuro, o que vence antes entra no saldo inicial (valor variavel conta zero)', () => {
        rule({name: 'Aluguel', dayOfMonth: 5, amount: 1000, startMonth: '2026-05'});
        rule({name: 'Luz', variableAmount: true, amount: undefined, dayOfMonth: 20, startMonth: '2026-05'});
        const u = ok('GET', '/api/upcoming?from=2026-06-01&to=2026-06-30');
        assert.equal(u.startBalance, -1000);
        assert.deepEqual(u.items.map(i => i.date), ['2026-06-05', '2026-06-20']);
        assert.equal(Number.isNaN(u.endBalance), false);
    });
});

describe('a pagar e a receber no resumo', () => {
    it('conta os recorrentes do mes atual, mesmo antes de a ocorrencia existir, e dos meses futuros', () => {
        rule({name: 'Aluguel', amount: 1000});
        rule({name: 'Salario extra', type: 'INCOME', amount: 300, dayOfMonth: 8});
        rule({name: 'Agua', amount: null, variableAmount: true, dayOfMonth: 20}); // valor variavel: desconhecido, fica de fora
        // o resumo e pedido antes de qualquer sincronizacao: ainda nao ha ocorrencias
        api.db.run('delete from recurring_occurrences');
        const may = ok('GET', '/api/summary?month=2026-05');
        assert.deepEqual([may.pendingExpense, may.pendingIncome], [1000, 300]);
        const july = ok('GET', '/api/summary?month=2026-07'); // mes futuro: nenhuma ocorrencia criada
        assert.deepEqual([july.pendingExpense, july.pendingIncome], [1000, 300]);
        assert.deepEqual([ok('GET', '/api/summary?month=2026-04').pendingExpense], [0]); // antes de comecar
    });

    it('nao conta duas vezes quando a ocorrencia ja existe, nem depois de paga', () => {
        rule({amount: 1000});
        assert.equal(ok('GET', '/api/summary?month=2026-05').pendingExpense, 1000);
        const [o] = occurrences('2026-05');
        assert.equal(ok('GET', '/api/summary?month=2026-05').pendingExpense, 1000);
        ok('POST', `/recurring/occurrences/${o.id}/pay`, {});
        assert.equal(ok('GET', '/api/summary?month=2026-05').pendingExpense, 0);
    });

    it('respeita o fim da regra e a conta escolhida', () => {
        rule({amount: 500, endMonth: '2026-06'});
        assert.equal(ok('GET', '/api/summary?month=2026-07').pendingExpense, 0);
        assert.equal(ok('GET', '/api/summary?month=2026-06').pendingExpense, 500);
        const other = ok('POST', '/accounts', {name: 'Outra'});
        assert.equal(ok('GET', `/api/summary?month=2026-06&accountId=${other.id}`).pendingExpense, 0);
    });
});
