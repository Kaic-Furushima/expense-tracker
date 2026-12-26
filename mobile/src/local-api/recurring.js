import {badRequest, conflict, invalid, notFound} from './http.js';
import {addMonths, fromCents, isIsoDate, isYearMonth, isoDate, lastDay, toCents} from './util.js';

const MAX_AMOUNT = 999999999.99;
/** O pagamento automatico so recupera o mes atual e o anterior; os mais antigos pedem confirmacao. */
const AUTO_PAY_LOOKBACK_MONTHS = 1;

const pad = n => String(n).padStart(2, '0');

/** Dia 30 ou 31 num mes mais curto cai no ultimo dia do mes. */
/** Meses entre dois "aaaa-mm". */
const monthsBetween = (from, to) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5));

/** A regra tem ocorrencia neste mes? Do mes inicial em diante, a cada "every_months" meses (nulo vale 1). */
export const hits = (rule, month) => {
    const diff = monthsBetween(rule.start_month, month);
    return diff >= 0 && diff % Math.max(1, rule.every_months || 1) === 0;
};

export const dueDate = (month, day) => `${month}-${pad(Math.min(day, Number(lastDay(month).slice(8, 10))))}`;

const RULE_SELECT = `select r.*, a.name acc_name, m.name pm_name, c.name cat_name, c.icon cat_icon, c.color cat_color
    from recurring_payments r join accounts a on a.id = r.account_id
    left join payment_methods m on m.id = r.payment_method_id left join categories c on c.id = r.category_id`;

const OCCURRENCE_SELECT = `select o.*, r.name, r.type, r.variable_amount, r.auto_pay,
    coalesce(o.own_account_id, r.account_id) account_id, coalesce(o.own_payment_method_id, r.payment_method_id) payment_method_id,
    coalesce(o.own_category_id, r.category_id) category_id, a.name acc_name, m.name pm_name, c.name cat_name, c.icon cat_icon, c.color cat_color, r.amount_cents rule_cents, r.active,
    e.account_id paid_account_id, ea.name paid_acc_name, e.payment_method_id paid_method_id, em.name paid_pm_name
    from recurring_occurrences o left join expenses e on e.id = o.expense_id left join accounts ea on ea.id = e.account_id
    left join payment_methods em on em.id = e.payment_method_id join recurring_payments r on r.id = o.recurring_id
    join accounts a on a.id = coalesce(o.own_account_id, r.account_id)
    left join payment_methods m on m.id = coalesce(o.own_payment_method_id, r.payment_method_id)
    left join categories c on c.id = coalesce(o.own_category_id, r.category_id)`;

/**
 * Pagamentos recorrentes: uma regra (nome, valor, dia do mes) e uma ocorrencia por mes. A ocorrencia fica pendente ate
 * ser paga, pela pessoa ("pagar agora", ate antes do vencimento) ou sozinha quando o "pagamento automatico" esta ligado.
 */
export class Recurring {
    constructor(db, catalog, expenses, settings) {
        this.db = db;
        this.catalog = catalog;
        this.expenses = expenses;
        this.settings = settings;
    }

    today() { return isoDate(this.db.clock()); }
    currentMonth() { return this.today().slice(0, 7); }

    // ---- regras ----

    ruleResponse(r) {
        return {
            id: r.id, name: r.name, type: r.type, amount: fromCents(r.amount_cents), variableAmount: !!r.variable_amount, autoPay: !!r.auto_pay && !r.variable_amount, everyMonths: Math.max(1, r.every_months || 1),
            dayOfMonth: r.day_of_month, accountId: r.account_id, accountName: r.acc_name,
            paymentMethodId: r.payment_method_id, paymentMethodName: r.pm_name ?? null,
            categoryId: r.category_id, categoryName: r.cat_name ?? null, categoryIcon: r.cat_icon ?? null, categoryColor: r.cat_color ?? null,
            active: !!r.active, startMonth: r.start_month, endMonth: r.end_month, createdCount: this.createdCount(r.id)
        };
    }

    /** Quantos lancamentos vivos a regra ja criou (ocorrencias pagas cujo lancamento nao esta na lixeira). */
    createdCount(ruleId) {
        return this.db.value('select count(*) from recurring_occurrences where recurring_id = ? and expense_id is not null', [ruleId]);
    }

    rule(id) {
        const row = this.db.get(`${RULE_SELECT} where r.id = ?`, [id]);
        if (!row) throw notFound(`Pagamento recorrente não encontrado: ${id}`);
        return row;
    }

    rules() {
        return this.db.all(`${RULE_SELECT} order by r.name collate nocase`).map(r => this.ruleResponse(r));
    }

    create(body) {
        return this.db.tx(() => {
            const f = this.validate(body);
            const {lastId} = this.db.run(`insert into recurring_payments (uuid, name, type, amount_cents, variable_amount, day_of_month, account_id,
                payment_method_id, category_id, active, start_month, end_month, auto_pay, every_months, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [this.db.newId(), f.name, f.type, f.cents, f.variable, f.day, f.accountId, f.methodId, f.categoryId, f.active, f.start, f.end, f.autoPay, f.every, this.db.now()]);
            this.sync();
            return this.ruleResponse(this.rule(lastId));
        });
    }

    update(id, body) {
        return this.db.tx(() => {
            this.rule(id);
            const f = this.validate(body);
            this.db.run(`update recurring_payments set name = ?, type = ?, amount_cents = ?, variable_amount = ?, day_of_month = ?, account_id = ?,
                payment_method_id = ?, category_id = ?, active = ?, start_month = ?, end_month = ?, auto_pay = ?, every_months = ?, updated_at = ? where id = ?`,
                [f.name, f.type, f.cents, f.variable, f.day, f.accountId, f.methodId, f.categoryId, f.active, f.start, f.end, f.autoPay, f.every, this.db.now(), id]);
            // Adiar o mes inicial tira todas as ocorrencias anteriores a ele; os lancamentos que elas criaram (por exemplo
            // pagos sozinhos na criacao) vao para a lixeira e o valor sai do saldo.
            for (const o of this.db.all('select expense_id from recurring_occurrences where recurring_id = ? and occurrence_month < ? and expense_id is not null', [id, f.start])) {
                this.expenses.trash(o.expense_id);
            }
            this.db.run('delete from recurring_occurrences where recurring_id = ? and occurrence_month < ?', [id, f.start]);
            // Um mes inicial, final ou intervalo novo tira tambem as pendentes que sairam do calendario da regra.
            const row = {start_month: f.start, every_months: f.every};
            for (const o of this.db.all("select id, occurrence_month from recurring_occurrences where recurring_id = ? and status = 'PENDING'", [id])) {
                if (!hits(row, o.occurrence_month) || (f.end && o.occurrence_month > f.end)) this.db.run('delete from recurring_occurrences where id = ?', [o.id]);
            }
            // Um valor novo vale daqui para a frente: as pendentes seguem a regra, as pagas mantem o que foram.
            for (const o of this.db.all("select id, occurrence_month from recurring_occurrences where recurring_id = ? and status = 'PENDING'", [id])) {
                this.db.run('update recurring_occurrences set amount_cents = ?, due_date = ?, updated_at = ? where id = ?',
                    [f.cents, dueDate(o.occurrence_month, f.day), this.db.now(), o.id]);
            }
            this.sync();
            return this.ruleResponse(this.rule(id));
        });
    }

    /**
     * Troca a conta, a forma de pagamento ou a categoria de varias regras de uma vez. Vale para as cobrancas ainda nao pagas e
     * as proximas (elas seguem a regra); o que ja foi pago fica como foi. A conta nova precisa ser da mesma moeda.
     */
    batch({ids, action, categoryId, accountId, paymentMethodId}) {
        const list = ids ?? [];
        if (!list.length || list.length > 500) throw badRequest('Selecione de 1 a 500 pagamentos recorrentes.');
        return this.db.tx(() => {
            const rules = list.map(id => this.rule(id));
            // uma pendente que tinha o seu proprio valor volta a seguir a regra
            const set = (column, value) => rules.forEach(r => {
                this.db.run(`update recurring_payments set ${column} = ?, updated_at = ? where id = ?`, [value, this.db.now(), r.id]);
                this.db.run(`update recurring_occurrences set own_${column} = null, updated_at = ? where recurring_id = ? and status = 'PENDING' and own_${column} is not null`,
                    [this.db.now(), r.id]);
            });
            switch (String(action ?? '').toUpperCase()) {
                case 'SET_ACCOUNT':
                    if (accountId == null) throw badRequest('Informe a conta.');
                    rules.forEach(r => this.catalog.requireSameCurrency(r.account_id, accountId));
                    set('account_id', accountId);
                    break;
                case 'SET_PAYMENT_METHOD':
                    if (paymentMethodId != null) this.catalog.method(paymentMethodId);
                    set('payment_method_id', paymentMethodId ?? null);
                    break;
                case 'SET_CATEGORY':
                    rules.forEach(r => this.catalog.requireKind(categoryId ?? null, r.type));
                    set('category_id', categoryId ?? null);
                    break;
                default:
                    throw badRequest(`Ação desconhecida: ${action}`);
            }
            return {count: rules.length};
        });
    }

    /**
     * Excluir a regra apaga as ocorrencias. Os lancamentos ja criados por elas ficam, a menos que `withTransactions`:
     * eles vao para a lixeira e o valor sai do saldo.
     */
    delete(id, withTransactions = false) {
        this.rule(id);
        this.db.tx(() => {
            if (withTransactions) {
                const created = this.db.all('select expense_id from recurring_occurrences where recurring_id = ? and expense_id is not null', [id]);
                for (const row of created) this.expenses.trash(row.expense_id);
            }
            this.db.run('delete from recurring_occurrences where recurring_id = ?', [id]);
            this.db.run('delete from recurring_payments where id = ?', [id]);
        });
    }

    validate(body) {
        const errors = {};
        const name = body.name == null ? '' : String(body.name).trim();
        if (!name) errors.name = 'Informe o nome do pagamento.';
        else if (name.length > 120) errors.name = 'O nome pode ter até 120 caracteres.';
        const day = Number(body.dayOfMonth ?? 0);
        if (!Number.isInteger(day) || day < 1 || day > 31) errors.dayOfMonth = 'O dia deve estar entre 1 e 31.';
        const amount = body.amount == null || body.amount === '' ? null : Number(body.amount);
        if (amount != null && amount > MAX_AMOUNT) errors.amount = 'O valor é alto demais.';
        if (Object.keys(errors).length) throw invalid(errors);

        const variable = body.variableAmount === true;
        if (!variable && (amount == null || !(amount > 0))) throw badRequest('Informe o valor ou marque como variável.');
        const type = body.type ?? 'EXPENSE';
        if (!['EXPENSE', 'INCOME'].includes(type)) throw badRequest(`Tipo inválido: ${type}`);
        const start = body.startMonth ? this.month(body.startMonth) : this.currentMonth();
        const end = body.endMonth ? this.month(body.endMonth) : null;
        if (end && end < start) throw badRequest('O mês final não pode ser anterior ao inicial.');

        const account = body.accountId == null ? this.catalog.defaultAccount() : this.catalog.account(body.accountId);
        if (body.paymentMethodId != null) this.catalog.method(body.paymentMethodId);
        this.catalog.requireKind(body.categoryId ?? null, type);
        return {
            name, type, variable: variable ? 1 : 0, cents: variable ? null : toCents(amount), day, accountId: account.id,
            methodId: body.paymentMethodId ?? null, categoryId: body.categoryId ?? null,
            active: body.active === false ? 0 : 1, start, end, autoPay: body.autoPay === true && !variable ? 1 : 0,
            every: Math.min(120, Math.max(1, Math.trunc(Number(body.everyMonths)) || 1))
        };
    }

    month(text) {
        if (!isYearMonth(text)) throw badRequest(`Mês inválido: ${text} (use aaaa-mm).`);
        return text;
    }

    // ---- ocorrencias ----

    /** A paga mostra a conta e a forma com que foi paga (podem ser outras); a pendente, as proprias dela ou as da regra. */
    occurrenceResponse(o) {
        const paid = o.status === 'PAID' && o.paid_account_id != null;
        return {
            id: o.id, recurringId: o.recurring_id, name: o.name, type: o.type, month: o.occurrence_month, dueDate: o.due_date,
            status: o.status, paidDate: o.status === 'PAID' ? o.paid_date : null, amount: fromCents(o.amount_cents), variableAmount: !!o.variable_amount,
            expenseId: o.expense_id, accountId: paid ? o.paid_account_id : o.account_id, accountName: paid ? o.paid_acc_name : o.acc_name,
            paymentMethodId: paid ? o.paid_method_id : o.payment_method_id, paymentMethodName: (paid ? o.paid_pm_name : o.pm_name) ?? null,
            categoryId: o.category_id ?? null, categoryName: o.cat_name ?? null, categoryIcon: o.cat_icon ?? null, categoryColor: o.cat_color ?? null
        };
    }

    occurrence(id) {
        const row = this.db.get(`${OCCURRENCE_SELECT} where o.id = ?`, [id]);
        if (!row) throw notFound(`Ocorrência não encontrada: ${id}`);
        return row;
    }

    /**
     * Troca a conta, a forma ou a categoria so destas cobrancas (os outros meses continuam seguindo a regra); nulo volta a
     * seguir a regra. As que ja foram pagas ficam como estao: o lancamento delas e que se edita.
     */
    batchOccurrences({ids, action, categoryId, accountId, paymentMethodId}) {
        const list = ids ?? [];
        if (!list.length || list.length > 500) throw badRequest('Selecione de 1 a 500 pagamentos recorrentes.');
        return this.db.tx(() => {
            const open = list.map(id => this.occurrence(id)).filter(o => o.status !== 'PAID');
            const set = (column, value) => open.forEach(o =>
                this.db.run(`update recurring_occurrences set ${column} = ?, updated_at = ? where id = ?`, [value ?? null, this.db.now(), o.id]));
            switch (String(action ?? '').toUpperCase()) {
                case 'SET_ACCOUNT':
                    if (accountId != null) open.forEach(o => this.catalog.requireSameCurrency(o.account_id, accountId));
                    set('own_account_id', accountId);
                    break;
                case 'SET_PAYMENT_METHOD':
                    if (paymentMethodId != null) this.catalog.method(paymentMethodId);
                    set('own_payment_method_id', paymentMethodId);
                    break;
                case 'SET_CATEGORY':
                    open.forEach(o => this.catalog.requireKind(categoryId ?? null, o.type));
                    set('own_category_id', categoryId);
                    break;
                default:
                    throw badRequest(`Ação desconhecida: ${action}`);
            }
            return {count: open.length};
        });
    }

    /** O que vence num mes (criando antes o que falta), inclusive o que ja foi pago ou pulado. */
    occurrencesOf(month) {
        if (!isYearMonth(month)) throw badRequest(`Mês inválido: ${month}`);
        this.sync();
        return this.db.all(`${OCCURRENCE_SELECT} where o.occurrence_month = ? order by o.due_date, o.id`, [month])
            .map(o => this.occurrenceResponse(o));
    }

    /**
     * A ocorrencia de uma regra num mes, criada agora se ainda nao existe: deixa pagar (ou pular) adiantado um mes que
     * ainda nao chegou, por exemplo no dia 26 um pagamento que vence no dia 1 do mes seguinte.
     */
    occurrenceFor(ruleId, month) {
        if (!isYearMonth(month)) throw badRequest(`Mês inválido: ${month}`);
        return this.db.tx(() => {
            const rule = this.rule(ruleId);
            if (!rule.active || month < rule.start_month || (rule.end_month && month > rule.end_month) || !hits(rule, month)) {
                throw badRequest('Este pagamento não acontece neste mês.');
            }
            let row = this.db.get('select id from recurring_occurrences where recurring_id = ? and occurrence_month = ?', [rule.id, month]);
            if (!row) {
                this.db.run(`insert into recurring_occurrences (uuid, recurring_id, occurrence_month, due_date, status, amount_cents, updated_at)
                             values (?, ?, ?, ?, 'PENDING', ?, ?)`,
                    [this.db.newId(), rule.id, month, dueDate(month, rule.day_of_month), rule.variable_amount ? null : rule.amount_cents, this.db.now()]);
                row = this.db.get('select id from recurring_occurrences where recurring_id = ? and occurrence_month = ?', [rule.id, month]);
            }
            return this.occurrenceResponse(this.occurrence(row.id));
        });
    }

    /**
     * Cria as ocorrencias que faltam, do inicio de cada regra ate o mes atual, e, com o pagamento automatico ligado,
     * paga as que ja venceram. Pode ser chamada varias vezes (e depois de dias sem abrir o app).
     */
    sync() {
        this.db.tx(() => {
            const now = this.currentMonth();
            const today = this.today();
            for (const rule of this.db.all('select * from recurring_payments where active = 1')) {
                const last = rule.end_month && rule.end_month < now ? rule.end_month : now;
                const existing = new Set(this.db.all('select occurrence_month m from recurring_occurrences where recurring_id = ?', [rule.id]).map(r => r.m));
                for (let m = rule.start_month; m <= last; m = addMonths(m, 1)) {
                    if (existing.has(m) || !hits(rule, m)) continue;
                    this.db.run(`insert into recurring_occurrences (uuid, recurring_id, occurrence_month, due_date, status, amount_cents, updated_at)
                                 values (?, ?, ?, ?, 'PENDING', ?, ?)`,
                        [this.db.newId(), rule.id, m, dueDate(m, rule.day_of_month), rule.variable_amount ? null : rule.amount_cents, this.db.now()]);
                }
            }
            {
                const oldest = addMonths(now, -AUTO_PAY_LOOKBACK_MONTHS);
                const due = this.db.all(`${OCCURRENCE_SELECT} where o.status = 'PENDING' and o.due_date <= ? order by o.due_date, o.id`, [today]);
                for (const o of due) {
                    // pendente com data de pagamento = desfeita pela pessoa: fica atrasada ate ser paga na mao
                    if (o.active && o.auto_pay && !o.variable_amount && o.occurrence_month >= oldest && o.paid_date == null) this.payRow(o, o.due_date, null, null, null);
                }
            }
        });
    }

    /** Paga uma ocorrencia agora ou na data escolhida (por exemplo dia 28 para um vencimento no 30). Variavel exige valor. */
    pay(id, body = {}) {
        const errors = {};
        const amount = body.amount == null || body.amount === '' ? null : Number(body.amount);
        if (amount != null && (Number.isNaN(amount) || amount < 0.01)) errors.amount = 'O valor deve ser de pelo menos 0,01.';
        else if (amount != null && amount > MAX_AMOUNT) errors.amount = 'O valor é alto demais.';
        if (body.date != null && !isIsoDate(body.date)) errors.date = 'Data inválida.';
        if (Object.keys(errors).length) throw invalid(errors);
        return this.db.tx(() => {
            const o = this.occurrence(id);
            if (o.status === 'PAID') throw conflict('Este pagamento já foi feito.');
            this.payRow(o, body.date || this.today(), amount, body.accountId ?? null, body.paymentMethodId ?? null);
            return this.occurrenceResponse(this.occurrence(id));
        });
    }

    payRow(o, date, amount, accountId, methodId) {
        const cents = amount != null ? toCents(amount) : o.amount_cents ?? o.rule_cents;
        if (cents == null || cents <= 0) throw badRequest('Informe o valor deste pagamento.');
        const rule = this.db.get('select * from recurring_payments where id = ?', [o.recurring_id]);
        const account = accountId == null ? this.catalog.account(o.account_id) : this.catalog.account(accountId);
        if (methodId != null) this.catalog.method(methodId);
        const expenseId = this.expenses.insert({
            name: rule.name, description: 'Pagamento recorrente', amountCents: cents, date, type: rule.type, status: 'PAID',
            categoryId: o.category_id, accountId: account.id, paymentMethodId: methodId ?? o.payment_method_id, tagIds: []
        });
        this.db.run("update recurring_occurrences set status = 'PAID', paid_date = ?, amount_cents = ?, expense_id = ?, updated_at = ? where id = ?",
            [date, cents, expenseId, this.db.now(), o.id]);
    }

    skip(id) {
        return this.db.tx(() => {
            if (this.occurrence(id).status === 'PAID') throw conflict('Este pagamento já foi feito.');
            this.db.run("update recurring_occurrences set status = 'SKIPPED', updated_at = ? where id = ?", [this.db.now(), id]);
            return this.occurrenceResponse(this.occurrence(id));
        });
    }

    /**
     * Desfaz um pagamento: o lancamento vai para a lixeira (o valor sai do saldo) e a ocorrencia volta a pendente (atrasada,
     * se o vencimento ja passou). Com o pagamento automatico ligado e ja vencida ela seria paga de novo na hora; entao
     * guarda o dia do desfazer como "data de pagamento" enquanto pendente, e o automatico le isso como "nao pague esta"
     * (nada aparece como pago).
     */
    unpay(id) {
        return this.db.tx(() => {
            const o = this.occurrence(id);
            if (o.status !== 'PAID') throw conflict('Este pagamento ainda não foi feito.');
            // o vencimento segue a regra como ela esta agora (o dia pode ter mudado depois de este ser pago)
            const due = dueDate(o.occurrence_month, this.rule(o.recurring_id).day_of_month);
            const paidAgain = !!o.auto_pay && o.active && !o.variable_amount && due <= this.today();
            if (o.expense_id != null) this.expenses.trash(o.expense_id); // solta a ocorrencia (vira "pulada") e manda o lancamento para a lixeira
            this.db.run("update recurring_occurrences set status = 'PENDING', paid_date = ?, expense_id = null, due_date = ?, amount_cents = ?, updated_at = ? where id = ?",
                [paidAgain ? this.today() : null, due, o.variable_amount ? null : o.rule_cents, this.db.now(), id]);
            return this.occurrenceResponse(this.occurrence(id));
        });
    }

    reopen(id) {
        return this.db.tx(() => {
            if (this.occurrence(id).status !== 'SKIPPED') throw conflict('Só é possível reabrir um pagamento pulado.');
            this.db.run("update recurring_occurrences set status = 'PENDING', updated_at = ? where id = ?", [this.db.now(), id]);
            return this.occurrenceResponse(this.occurrence(id));
        });
    }

    // ---- "Por vir" ----

    /** O que falta pagar/receber ate `end`: ocorrencias pendentes de regras ativas e as de meses futuros que ainda nao existem. */
    upcoming(end, accountId, today) {
        this.sync();
        const items = [];
        const unknownOrRule = o => o.amount_cents ?? (o.variable_amount ? null : o.rule_cents);
        for (const o of this.db.all(`${OCCURRENCE_SELECT} where o.status = 'PENDING' and o.due_date <= ? order by o.due_date, o.id`, [end])) {
            if (!o.active || (accountId != null && accountId !== o.account_id)) continue;
            items.push({kind: 'OCCURRENCE', id: o.id, date: o.due_date, name: o.name, type: o.type, cents: unknownOrRule(o),
                accountName: o.acc_name, overdue: o.due_date < today, recurringId: o.recurring_id,
                accountId: o.account_id, paymentMethodId: o.payment_method_id, categoryId: o.category_id});
        }
        const current = today.slice(0, 7);
        for (const r of this.db.all(`${RULE_SELECT} where r.active = 1`)) {
            if (accountId != null && accountId !== r.account_id) continue;
            const lastMonth = !r.end_month || r.end_month > end.slice(0, 7) ? end.slice(0, 7) : r.end_month;
            const existing = new Set(this.db.all('select occurrence_month m from recurring_occurrences where recurring_id = ?', [r.id]).map(x => x.m));
            for (let m = addMonths(current, 1); m <= lastMonth; m = addMonths(m, 1)) {
                const due = dueDate(m, r.day_of_month);
                if (!hits(r, m) || due > end || existing.has(m)) continue;
                items.push({kind: 'OCCURRENCE', id: null, date: due, name: r.name, type: r.type, cents: r.variable_amount ? null : r.amount_cents,
                    accountName: r.acc_name, overdue: false, recurringId: r.id,
                    accountId: r.account_id, paymentMethodId: r.payment_method_id, categoryId: r.category_id});
            }
        }
        return items;
    }
}
