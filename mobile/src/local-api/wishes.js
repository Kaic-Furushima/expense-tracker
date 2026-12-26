import {badRequest, conflict, invalid, notFound} from './http.js';
import {fromCents, isIsoDate, isoDate, toCents} from './util.js';

const MAX_AMOUNT = 999999999.99;
const MAX_INSTALLMENTS = 60;

/**
 * Lista de desejos: produtos com preco estimado que nao pertencem a nenhuma conta ate serem comprados. Comprar registra
 * o preco real e a conta e cria a despesa (e, se quiser, tira o dinheiro da caixinha do item).
 */
export class Wishes {
    constructor(db, catalog, expenses, pots) {
        this.db = db;
        this.catalog = catalog;
        this.expenses = expenses;
        this.pots = pots;
    }

    response(w) {
        return {
            id: w.id, name: w.name, estimatedPrice: fromCents(w.estimated_cents), notes: w.notes, url: w.url, status: w.status,
            potId: w.pot_id, potName: w.pot_name ?? null, realPrice: fromCents(w.real_cents), purchaseDate: w.purchase_date,
            expenseId: w.expense_id, createdAt: w.created_at.slice(0, 10), currency: w.currency ?? this.catalog.mainCurrency(),
            categoryId: w.category_id
        };
    }

    select(where = '', params = []) {
        return this.db.all(`select w.*, p.name pot_name from wish_items w left join pots p on p.id = w.pot_id ${where}`, params);
    }

    row(id) {
        const row = this.select('where w.id = ?', [id])[0];
        if (!row) throw notFound(`Item da lista de desejos não encontrado: ${id}`);
        return row;
    }

    list() {
        return this.select('order by w.id desc').map(w => this.response(w));
    }

    create(body) {
        return this.db.tx(() => {
            const f = this.validate(body);
            const {lastId} = this.db.run(`insert into wish_items (uuid, name, estimated_cents, notes, url, status, pot_id, currency, category_id, created_at, updated_at)
                                          values (?, ?, ?, ?, ?, 'WISHED', ?, ?, ?, ?, ?)`,
                [this.db.newId(), f.name, f.cents, f.notes, f.url, f.potId, f.currency, f.categoryId, isoDate(this.db.clock()), this.db.now()]);
            return this.response(this.row(lastId));
        });
    }

    update(id, body) {
        return this.db.tx(() => {
            const current = this.row(id);
            const f = this.validate(body, current);
            this.db.run('update wish_items set name = ?, estimated_cents = ?, notes = ?, url = ?, pot_id = ?, currency = ?, category_id = ?, updated_at = ? where id = ?',
                [f.name, f.cents, f.notes, f.url, f.potId, f.currency, f.categoryId, this.db.now(), id]);
            return this.response(this.row(id));
        });
    }

    /** Excluir um item comprado mantem a despesa criada por ele. */
    delete(id) {
        this.row(id);
        this.db.tx(() => {
            this.db.run("delete from pot_entries where wish_item_id = ? and kind = 'PURCHASE'", [id]);
            this.db.run('delete from wish_items where id = ?', [id]);
        });
    }

    discard(id) {
        if (this.row(id).status === 'BOUGHT') throw conflict('Este item já foi comprado.');
        this.setStatus(id, 'DISCARDED');
        return this.response(this.row(id));
    }

    restore(id) {
        if (this.row(id).status !== 'DISCARDED') throw conflict('Só itens descartados podem voltar para a lista.');
        this.setStatus(id, 'WISHED');
        return this.response(this.row(id));
    }

    setStatus(id, status) {
        this.db.run('update wish_items set status = ?, updated_at = ? where id = ?', [status, this.db.now(), id]);
    }

    buy(id, body) {
        const errors = {};
        const price = body.price == null || body.price === '' ? null : Number(body.price);
        if (price == null || Number.isNaN(price)) errors.price = 'Informe o preço pago.';
        else if (price < 0.01) errors.price = 'O preço deve ser de pelo menos 0,01.';
        else if (price > MAX_AMOUNT) errors.price = 'O preço é alto demais.';
        if (body.accountId == null) errors.accountId = 'Informe em qual conta foi a compra.';
        if (body.date != null && !isIsoDate(body.date)) errors.date = 'Data inválida.';
        const installments = body.installments == null ? 1 : body.installments;
        if (!Number.isInteger(installments) || installments < 1) errors.installments = 'O número de parcelas deve ser de pelo menos 1.';
        else if (installments > MAX_INSTALLMENTS) errors.installments = 'O número de parcelas pode ser de até 60.';
        if (Object.keys(errors).length) throw invalid(errors);

        return this.db.tx(() => {
            const item = this.row(id);
            if (item.status === 'BOUGHT') throw conflict('Este item já foi comprado.');
            const cents = toCents(price);
            const date = body.date || isoDate(this.db.clock());
            const account = this.catalog.account(body.accountId);
            const main = this.catalog.mainCurrency();
            if ((account.currency ?? main) !== (item.currency ?? main)) throw badRequest('A conta precisa estar na mesma moeda do item.');
            if (body.paymentMethodId != null) this.catalog.method(body.paymentMethodId);
            this.catalog.requireKind(body.categoryId ?? null, 'EXPENSE');
            const fields = {
                name: item.name, description: item.notes, amountCents: cents, date, type: 'EXPENSE', status: 'PAID',
                categoryId: body.categoryId ?? null, accountId: account.id, accountType: account.type,
                paymentMethodId: body.paymentMethodId ?? null, tagIds: [], installments
            };
            // parcelado: o preco e o total; a primeira parcela fica paga e as outras "a pagar" (no cartao, todas ja contam)
            const expenseId = installments > 1 ? this.expenses.insertInstallments(fields)[0] : this.expenses.insert(fields);
            if (body.usePot === true && item.pot_id != null) this.pots.recordPurchase(item.pot_id, cents, date, `Compra: ${item.name}`, item.id);
            // a categoria escolhida na compra passa a ser a do item
            this.db.run("update wish_items set status = 'BOUGHT', real_cents = ?, purchase_date = ?, expense_id = ?, category_id = ?, undo_expense_id = null, updated_at = ? where id = ?",
                [cents, date, expenseId, body.categoryId ?? item.category_id, this.db.now(), id]);
            return this.response(this.row(id));
        });
    }

    /**
     * O lancamento da compra voltou da lixeira: o item volta a "comprado" e o dinheiro sai de novo da caixinha. Se o item foi
     * comprado de novo ou descartado, fica como esta; se a caixinha ja nao tem o dinheiro (ou nao existe), so a compra volta.
     */
    relinkPurchase(expenseId) {
        const item = this.db.get("select * from wish_items where undo_expense_id = ? and status = 'WISHED'", [expenseId]);
        if (!item) return;
        const pot = item.undo_pot_id == null ? null : this.pots.select('where p.id = ?', [item.undo_pot_id])[0];
        if (pot && !this.pots.isMirrored(pot) && this.pots.balanceOf(pot.id) >= item.undo_pot_cents) {
            this.pots.recordPurchase(pot.id, item.undo_pot_cents, item.undo_purchase_date, `Compra: ${item.name}`, item.id);
        }
        this.db.run(`update wish_items set status = 'BOUGHT', expense_id = undo_expense_id, real_cents = undo_real_cents,
                         purchase_date = undo_purchase_date, undo_expense_id = null, updated_at = ? where id = ?`, [this.db.now(), item.id]);
    }

    /**
     * Anota como meta uma compra que foi lancada direto: o item entra na lista como ja comprado, ligado ao lancamento,
     * com o preco esperado (opcional) ao lado do que custou. Compra parcelada: o custo e a compra toda e o link e a 1a parcela.
     */
    fromExpense(expenseId, body) {
        return this.db.tx(() => {
            const expense = this.db.get('select * from expenses where id = ? and deleted_at is null', [expenseId]);
            if (!expense) throw notFound(`Lançamento não encontrado: ${expenseId}`);
            if (expense.type === 'INCOME' || expense.adjustment) throw badRequest('Só uma despesa pode virar meta.');
            const group = expense.installment_group == null ? [expense]
                : this.db.all('select * from expenses where installment_group = ? and deleted_at is null order by installment_number', [expense.installment_group]);
            const first = group[0];
            const ids = group.map(e => e.id);
            if (this.db.get(`select id from wish_items where expense_id in (${ids.map(() => '?').join(',')})`, ids)) {
                throw conflict('Este lançamento já está nas metas.');
            }
            const account = this.catalog.account(first.account_id);
            const f = this.validate({...body, name: body.name && String(body.name).trim() ? body.name : expense.name,
                currency: account.currency ?? this.catalog.mainCurrency(), categoryId: first.category_id});
            const real = group.reduce((sum, e) => sum + e.amount_cents, 0);
            const {lastId} = this.db.run(`insert into wish_items (uuid, name, estimated_cents, notes, url, status, pot_id, currency,
                                              category_id, real_cents, purchase_date, expense_id, created_at, updated_at)
                                          values (?, ?, ?, ?, ?, 'BOUGHT', ?, ?, ?, ?, ?, ?, ?, ?)`,
                [this.db.newId(), f.name, f.cents, f.notes, f.url, f.potId, f.currency, f.categoryId, real, first.date, first.id,
                    isoDate(this.db.clock()), this.db.now()]);
            return this.response(this.row(lastId));
        });
    }

    validate(body, current = null) {
        const errors = {};
        const name = body.name == null ? '' : String(body.name).trim();
        if (!name) errors.name = 'Informe o nome do produto.';
        else if (name.length > 120) errors.name = 'O nome pode ter até 120 caracteres.';
        const price = body.estimatedPrice == null || body.estimatedPrice === '' ? null : Number(body.estimatedPrice);
        if (price != null && (Number.isNaN(price) || price < 0.01)) errors.estimatedPrice = 'O preço deve ser de pelo menos 0,01.';
        else if (price != null && price > MAX_AMOUNT) errors.estimatedPrice = 'O preço é alto demais.';
        if (body.notes != null && String(body.notes).length > 255) errors.notes = 'A observação pode ter até 255 caracteres.';
        if (body.url != null && String(body.url).length > 500) errors.url = 'O link pode ter até 500 caracteres.';
        if (Object.keys(errors).length) throw invalid(errors);
        const currency = body.currency === undefined ? current?.currency ?? null : this.catalog.storedCurrency(body.currency);
        if (body.potId != null) {
            const pot = this.pots.response(this.pots.row(body.potId));
            if (pot.currency !== (currency ?? this.catalog.mainCurrency())) throw badRequest('A caixinha precisa estar na mesma moeda do item.');
        }
        if (body.categoryId != null && this.catalog.category(body.categoryId).kind !== 'EXPENSE') {
            throw badRequest('Esta categoria é de receita; escolha uma categoria de despesa.');
        }
        const text = v => (v == null || !String(v).trim() ? null : String(v).trim());
        return {name, cents: price == null ? null : toCents(price), notes: text(body.notes), url: text(body.url), potId: body.potId ?? null, currency, categoryId: body.categoryId ?? null};
    }
}
