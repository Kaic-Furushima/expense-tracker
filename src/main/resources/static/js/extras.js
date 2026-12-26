'use strict';

/* Selection and batch actions, custom charts, statements (PDF/Excel), receipts, favorites, autocomplete,
   "Por vir" and reminders. Loaded after tools.js; it reuses the helpers of the other scripts. */

/* ---------- Binary files (attachments, reports) ---------- */
function bytesToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

/** Saves bytes as a file: "save as" dialog in the desktop app, a download elsewhere. */
function saveBinary(name, buffer, type) {
    if (window.desktop && window.desktop.saveBytes) {
        if (window.desktop.saveBytes(name, bytesToBase64(buffer))) toast('Arquivo salvo');
        return;
    }
    if (window.nativeFiles) { // Android: abre o menu Compartilhar do sistema
        window.nativeFiles.saveBytes(name, bytesToBase64(buffer)).catch(e => toast(`Não foi possível salvar: ${e.message}`));
        return;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([buffer], {type: type || 'application/octet-stream'}));
    link.download = name;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 1000);
}

/** Large photos are shrunk (JPEG, at most 1600 px) before they are stored; PDFs and small files go as they are. */
function shrinkImage(name, base64, type) {
    if (!/^image\/(jpeg|png|webp)$/.test(type) || base64.length < 1.2 * 1024 * 1024) return Promise.resolve({name, data: base64});
    return new Promise(resolve => {
        const img = new Image();
        img.onload = () => {
            try {
                const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve({name: name.replace(/\.\w+$/, '') + '.jpg', data: canvas.toDataURL('image/jpeg', 0.85).split(',')[1]});
            } catch (e) { resolve({name, data: base64}); }
        };
        img.onerror = () => resolve({name, data: base64});
        img.src = `data:${type};base64,${base64}`;
    });
}

const guessType = name => /\.png$/i.test(name) ? 'image/png' : /\.webp$/i.test(name) ? 'image/webp'
    : /\.gif$/i.test(name) ? 'image/gif' : /\.pdf$/i.test(name) ? 'application/pdf' : 'image/jpeg';

/** Asks for a photo or PDF; resolves with {name, data (base64)} or null. */
function pickAttachment() {
    if (window.desktop && window.desktop.openAttachment) {
        return new Promise(resolve => {
            const json = window.desktop.openAttachment();
            if (!json) return resolve(null);
            const file = JSON.parse(json);
            shrinkImage(file.name, file.data, guessType(file.name)).then(resolve);
        });
    }
    return new Promise(resolve => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*,application/pdf';
        input.onchange = () => {
            const file = input.files && input.files[0];
            if (!file) return resolve(null);
            const reader = new FileReader();
            reader.onload = () => shrinkImage(file.name, bytesToBase64(reader.result), file.type || guessType(file.name)).then(resolve);
            reader.onerror = () => resolve(null);
            reader.readAsArrayBuffer(file);
        };
        input.click();
    });
}

/* ---------- Selection and batch actions ---------- */
function toggleSelect(tx) {
    const items = state.sel.items, key = selKey(tx);
    if (items.has(key)) items.delete(key); else items.set(key, tx);
    paintTransactions();
    paintSelBar();
}

/** The selected entries that are saved transactions (the batch actions only work on these). */
const selectedTx = () => [...state.sel.items.values()].filter(t => !t.occKey);
/** The selected pending recurring payments. */
const selectedOcc = () => [...state.sel.items.values()].filter(t => t.occKey);

/** The sum of the selection, per currency: incomes add, expenses subtract. Recurring payments of variable value are left out. */
function selectionSum() {
    const byCurrency = new Map();
    let unknown = 0;
    state.sel.items.forEach(t => {
        if (t.amountUnknown) { unknown++; return; }
        const cur = currencyOfAccount(t.accountId);
        const s = byCurrency.get(cur) || {income: 0, expense: 0};
        if (t.type === 'INCOME') s.income += Number(t.amount); else s.expense += Number(t.amount);
        byCurrency.set(cur, s);
    });
    const parts = [...byCurrency].map(([cur, s]) => {
        const net = s.income - s.expense;
        const total = `<strong class="${net < 0 ? 'expense' : net > 0 ? 'income' : ''}">${net < 0 ? '− ' : net > 0 ? '+ ' : ''}${money(Math.abs(net), cur)}</strong>`;
        const detail = s.income && s.expense ? ` <span class="small muted">(+ ${money(s.income, cur)} · − ${money(s.expense, cur)})</span>` : '';
        return total + detail;
    });
    return `<span class="sel-sum"><span class="small muted">Soma:</span> ${parts.length ? parts.join(' <span class="muted">·</span> ') : money(0)}${unknown
        ? ` <span class="small muted">· ${unknown} de valor variável fora da conta</span>` : ''}</span>`;
}

function setSelecting(on) {
    state.sel.on = on;
    if (!on) state.sel.items.clear();
    render();
}

/** The transactions currently listed (after search and filters), which "select all" refers to. */
function visibleTransactions() {
    return $$('#tx-list .row[data-id], #tx-list .row[data-occ]')
        .map(r => (r.dataset.occ ? findOccTx(r.dataset.occ) : findTx(r.dataset.id))).filter(Boolean);
}

function paintSelBar() {
    const bar = $('#sel-bar');
    if (!bar) return;
    const n = state.sel.items.size, saved = selectedTx().length;
    const payable = selectedTx().some(t => t.status === 'PENDING') || selectedOcc().some(t => !t.amountUnknown);
    bar.innerHTML = `<span class="sel-count">${n === 1 ? '1 selecionado' : n + ' selecionados'}</span>
        ${n ? selectionSum() : ''}
        <button class="chip" id="sel-all">Todos da lista</button>
        <button class="chip" data-batch="chart" ${n ? '' : 'disabled'}>${ico('trending')} Gráfico</button>
        <button class="chip" data-batch="edit" ${n ? '' : 'disabled'}>${ico('pencil')} Editar</button>
        <button class="chip" data-batch="tag" ${saved ? '' : 'disabled'}>Tag</button>
        <button class="chip" data-batch="paid" ${payable ? '' : 'disabled'}>Marcar como pago</button>
        <button class="chip danger" data-batch="delete" ${saved ? '' : 'disabled'}>${ico('trash')} Excluir</button>
        <button class="chip" id="sel-cancel">Sair da seleção</button>`;
    $('#sel-all', bar).onclick = () => { visibleTransactions().forEach(t => state.sel.items.set(selKey(t), t)); paintTransactions(); paintSelBar(); };
    $('#sel-cancel', bar).onclick = () => setSelecting(false);
    $$('[data-batch]', bar).forEach(b => b.onclick = () => runBatch(b.dataset.batch));
}

function batchAction(body, success) {
    const ids = selectedTx().map(t => t.id);
    return run(async () => { await api('/expenses/batch', {method: 'POST', body: {ids, ...body}}); state.sel.on = false; state.sel.items.clear(); }, success);
}

function runBatch(kind) {
    if (!state.sel.items.size) return;
    if (kind === 'chart') return openChartSheet([...state.sel.items.values()].filter(t => !t.amountUnknown));
    const ids = selectedTx().map(t => t.id), n = ids.length;
    const skippedOcc = selectedOcc().length;
    if (kind === 'paid') {
        // recurring payments with a value are paid today (one of a month still to come is created first); variable ones are left alone
        const occ = selectedOcc().filter(t => !t.amountUnknown), entries = selectedTx().filter(t => t.status === 'PENDING');
        const left = skippedOcc - occ.length, total = entries.length + occ.length;
        return openPaySheet({title: 'Marcar como pago', entries, occ, success: 'Lançamentos marcados como pagos',
            sub: `${total === 1 ? '1 lançamento a pagar' : total + ' lançamentos a pagar'}. A data vira hoje.`,
            note: left ? `${left === 1 ? '1 recorrente fica' : left + ' recorrentes ficam'} de fora (valor variável).` : ''});
    }
    if (kind === 'edit') return openEditSheet({entries: selectedTx(), occ: selectedOcc()});
    if (!n) return;
    if (skippedOcc) toast(`${skippedOcc === 1 ? '1 recorrente fica' : skippedOcc + ' recorrentes ficam'} de fora: edite pela recorrência.`);
    if (kind === 'delete') {
        return confirmDialog(`Mover ${n === 1 ? '1 lançamento' : n + ' lançamentos'} para a lixeira?`, {okLabel: 'Mover para a lixeira'}).then(ok => {
            if (!ok) return;
            let deleted = ids;
            run(async () => {
                deleted = ((await api('/expenses/batch', {method: 'POST', body: {ids, action: 'DELETE'}})) || {}).ids || ids;
                state.sel.on = false; state.sel.items.clear();
            }, {text: `${n === 1 ? '1 lançamento' : n + ' lançamentos'} na lixeira`,
                undo: async () => { for (const id of deleted) await api(`/trash/EXPENSE/${id}/restore`, {method: 'POST'}); }});
        });
    }
    const sheet = openSheet(`<h2>Adicionar uma tag</h2>
        <p class="small muted sheet-sub">Vale para os ${n} lançamentos selecionados.</p>
        <form id="batch-form" novalidate>
            <div class="field"><label for="b-value">Tag</label><input id="b-value" maxlength="40" placeholder="#reembolso" autocomplete="off"></div>
            <div class="form-actions"><button type="button" class="btn" id="b-cancel">Cancelar</button><button type="submit" class="btn primary">Aplicar</button></div>
        </form>`);
    $('#b-cancel', sheet).onclick = closeSheet;
    $('#batch-form', sheet).onsubmit = e => {
        e.preventDefault();
        const value = $('#b-value', sheet).value.trim();
        if (!value) return toast('Informe a tag.');
        batchAction({action: 'ADD_TAG', tag: value}, 'Lançamentos atualizados');
    };
}

/* ---------- Paying with another account, and changing several at once ---------- */
const currenciesOf = list => new Set(list.map(t => currencyOfAccount(t.accountId)));
const ruleIdsOf = occ => [...new Set(occ.map(t => t.recurringId))];

/** The installments still to pay that come after these ones, in the same purchases. */
function nextInstallments(entries) {
    const given = new Set(entries.map(t => t.id)), first = new Map();
    entries.filter(t => t.installmentGroup).forEach(t =>
        first.set(t.installmentGroup, Math.min(first.get(t.installmentGroup) ?? Infinity, t.installmentNumber)));
    return state.pendingAll.filter(t => first.has(t.installmentGroup) && t.installmentNumber > first.get(t.installmentGroup) && !given.has(t.id)).map(t => t.id);
}

/** The id of a recurring payment of one month (created now when the month is still to come). */
const occurrenceId = async t => t.occId ?? (await api(`/recurring/${t.recurringId}/occurrences?month=${t.date.slice(0, 7)}`, {method: 'POST'})).id;

/**
 * Changes the account, method and/or category of entries, of recurring rules (which counts for all that is not paid yet and the
 * next months) and of single recurring payments (only that month).
 */
async function changeMany(ids, ruleIds, {accountId, paymentMethodId, categoryId}, occIds = []) {
    const steps = [];
    if (accountId !== undefined) steps.push({action: 'SET_ACCOUNT', accountId});
    if (paymentMethodId !== undefined) steps.push({action: 'SET_PAYMENT_METHOD', paymentMethodId});
    if (categoryId !== undefined) steps.push({action: 'SET_CATEGORY', categoryId});
    for (const step of steps) {
        if (ruleIds.length) await api('/recurring/batch', {method: 'POST', body: {ids: ruleIds, ...step}});
        if (occIds.length) await api('/recurring/occurrences/batch', {method: 'POST', body: {ids: occIds, ...step}});
        for (let i = 0; i < ids.length; i += 500) await api('/expenses/batch', {method: 'POST', body: {ids: ids.slice(i, i + 500), ...step}});
    }
}

/**
 * Pays entries and recurring payments, choosing where the money leaves from. With `single` (its amount, account and method) the
 * date and the amount can change too; several at once are paid today and keep each one's account unless another is chosen.
 * When something changes, a switch offers to use it on the next ones: the other installments to pay and the recurring rules.
 */
function openPaySheet({title, sub = '', note = '', entries = [], occ = [], single = null, success = null}) {
    const all = [...entries, ...occ], income = all.every(t => t.type === 'INCOME');
    const codes = currenciesOf(all), currency = codes.size === 1 ? [...codes][0] : null;
    const next = nextInstallments(entries), ruleIds = ruleIdsOf(occ);
    const each = '<option value="">Manter a de cada um</option>';
    const sheet = openSheet(`<h2>${esc(title)}</h2>
        ${sub ? `<p class="small muted sheet-sub">${esc(sub)}</p>` : ''}${note ? `<p class="small muted">${esc(note)}</p>` : ''}
        <form id="pay-form" novalidate>
            ${single ? `<input class="amount-input" id="pay-amount" inputmode="numeric" placeholder="0,00" autocomplete="off" value="${moneyText(single.amount)}" aria-label="Valor">
            ${dateField('pay-date', todayIso(), income ? 'Data do recebimento' : 'Data do pagamento')}` : ''}
            <div class="grid2">
                <div class="field"><label for="pay-account">Conta</label><select id="pay-account">${single ? '' : each}${single || currency ? accountOptions(single?.accountId, {currency}) : ''}</select></div>
                <div class="field"><label for="pay-method">Forma de pagamento</label><select id="pay-method">${single ? '' : each}${options(state.methods, single?.methodId, {none: single && !single.methodId ? '—' : null})}</select></div>
            </div>
            <label class="switch-row" id="pay-follow-row" hidden><input type="checkbox" id="pay-follow"><span>Usar também nas próximas cobranças</span></label>
            <div class="form-actions"><button type="button" class="btn" id="pay-cancel">Cancelar</button>
                <button type="submit" class="btn primary">${income ? 'Receber' : 'Pagar'}</button></div>
        </form>`);
    const dateValue = single ? bindDate(sheet, 'pay-date') : todayIso;
    if (single) bindAmountInput($('#pay-amount', sheet));
    const account = $('#pay-account', sheet), method = $('#pay-method', sheet);
    const changes = () => {
        const accountId = nextId(account.value), paymentMethodId = nextId(method.value);
        return {...(accountId && all.some(t => t.accountId !== accountId) ? {accountId} : {}),
            ...(paymentMethodId && all.some(t => t.paymentMethodId !== paymentMethodId) ? {paymentMethodId} : {})};
    };
    const paint = () => { $('#pay-follow-row', sheet).hidden = !(next.length || ruleIds.length) || !Object.keys(changes()).length; };
    account.onchange = method.onchange = paint;
    paint();
    $('#pay-cancel', sheet).onclick = closeSheet;
    $('#pay-form', sheet).onsubmit = e => {
        e.preventDefault();
        const amount = single ? parseAmount($('#pay-amount', sheet).value) : null, date = dateValue();
        if (single && !(amount > 0)) return toast('Informe um valor maior que zero.');
        if (!date) return toast('Informe uma data válida.');
        const chosen = {accountId: nextId(account.value), paymentMethodId: nextId(method.value)};
        const follow = $('#pay-follow', sheet).checked ? changes() : {};
        run(async () => {
            if (single) await api(`/expenses/${entries[0].id}/pay`, {method: 'POST', body: {date, amount, ...chosen}});
            else if (entries.length) await api('/expenses/batch', {method: 'POST', body: {ids: entries.map(t => t.id), action: 'MARK_PAID', ...chosen}});
            for (const t of occ) {
                await api(`/recurring/occurrences/${await occurrenceId(t)}/pay`, {method: 'POST', body: {date, ...chosen}});
            }
            await changeMany(next, ruleIds, follow);
            state.sel.on = false; state.sel.items.clear();
        }, success || (income ? 'Recebimento registrado' : 'Pagamento registrado'));
    };
}

/**
 * Edits the account, payment method and category of everything given at once; what is left on "Não mudar" stays as each one has it.
 * For recurring payments and installments a switch chooses between only these and also the next ones. `rules`: whole recurring
 * payments (from their page), which always count for the next ones.
 */
function openEditSheet({entries = [], occ = [], rules = []}) {
    const all = [...entries, ...occ, ...rules], codes = currenciesOf(all), kinds = new Set(all.map(t => kindOf(t.type)));
    const next = nextInstallments(entries), keep = '<option value="">Não mudar</option>';
    const sheet = openSheet(`<h2>Editar</h2>
        <p class="small muted sheet-sub">${rules.length ? (all.length === 1 ? 'Vale para 1 pagamento recorrente.' : `Vale para ${all.length} pagamentos recorrentes.`)
            : all.length === 1 ? 'Vale para 1 lançamento.' : `Vale para ${all.length} lançamentos.`}</p>
        <form id="edit-form" novalidate>
            <div class="field"><label for="e-account">Conta</label><select id="e-account" ${codes.size > 1 ? 'disabled' : ''}>${keep}${codes.size > 1 ? '' : accountOptions(null, {currency: [...codes][0]})}</select>
                ${codes.size > 1 ? '<span class="small muted">Para mudar a conta, selecione só cobranças da mesma moeda.</span>' : ''}</div>
            <div class="field"><label for="e-method">Forma de pagamento</label><select id="e-method">${keep}<option value="0">Sem forma de pagamento</option>${options(state.methods, null)}</select></div>
            <div class="field"><label for="e-category">Categoria</label><select id="e-category" ${kinds.size > 1 ? 'disabled' : ''}>${keep}${kinds.size > 1 ? '' : `<option value="0">Sem categoria</option>${
                orderedCategories([...kinds][0]).map(c => `<option value="${c.id}">${esc(catOptionLabel(c))}</option>`).join('')}`}</select>
                ${kinds.size > 1 ? '<span class="small muted">Para mudar a categoria, selecione só despesas ou só receitas.</span>' : ''}</div>
            ${occ.length || next.length ? `<label class="switch-row"><input type="checkbox" id="e-next"><span>Mudar também os próximos<br>
                <span class="small muted">${occ.length ? 'Desmarcado, muda só os selecionados. Marcado, muda tudo que falta pagar destes recorrentes e os próximos meses.'
                    : 'Desmarcado, muda só os selecionados. Marcado, muda também as parcelas seguintes.'}</span></span></label>` : ''}
            ${rules.length ? '<p class="small muted">Vale para o que falta pagar e para os próximos meses.</p>' : ''}
            <div class="form-actions"><button type="button" class="btn" id="e-cancel">Cancelar</button><button type="submit" class="btn primary">Salvar</button></div>
        </form>`);
    $('#e-cancel', sheet).onclick = closeSheet;
    $('#edit-form', sheet).onsubmit = e => {
        e.preventDefault();
        const change = {}, read = (id, field) => { const v = $(id, sheet).value; if (v !== '') change[field] = Number(v) || null; };
        read('#e-account', 'accountId');
        read('#e-method', 'paymentMethodId');
        read('#e-category', 'categoryId');
        if (!Object.keys(change).length) return toast('Escolha o que mudar.');
        const follow = !!$('#e-next', sheet)?.checked;
        // a single month without its own value follows the rule, so it cannot be left empty on its own
        if (occ.length && !follow && Object.values(change).includes(null)) return toast('Para tirar a forma ou a categoria de um recorrente, marque “Mudar também os próximos”.');
        run(async () => {
            const occIds = [];
            if (!follow) for (const t of occ) occIds.push(await occurrenceId(t));
            await changeMany([...entries.map(t => t.id), ...(follow ? next : [])], [...rules.map(r => r.id), ...(follow ? ruleIdsOf(occ) : [])], change, occIds);
            state.sel.on = false; state.sel.items.clear();
        }, rules.length ? 'Pagamentos recorrentes atualizados' : 'Lançamentos atualizados');
    };
}

/** Moves what an account still has to pay or receive (recurring rules and pending entries) to another one; what was paid stays. */
function openMoveAccountSheet(account) {
    const rules = (state.rules || []).filter(r => r.accountId === account.id), pending = state.pendingAll.filter(t => t.accountId === account.id);
    const targets = accountOptions(null, {exclude: account.id, currency: currencyOfAccount(account.id)});
    if (!rules.length && !pending.length) return toast('Esta conta não tem recorrentes nem nada a pagar.');
    if (!targets) return toast('Não há outra conta na mesma moeda.');
    const sheet = openSheet(`<h2>Passar cobranças para outra conta</h2>
        <p class="small muted sheet-sub">${esc(account.name)}</p>
        <form id="move-form" novalidate>
            <div class="field"><label for="m-to">Nova conta</label><select id="m-to">${targets}</select></div>
            ${rules.length ? `<label class="switch-row"><input type="checkbox" id="m-rules" checked><span>Pagamentos recorrentes (${rules.length})</span></label>` : ''}
            ${pending.length ? `<label class="switch-row"><input type="checkbox" id="m-pending" checked><span>Lançamentos e parcelas a pagar (${pending.length})</span></label>` : ''}
            <p class="small muted">O que já foi pago continua nesta conta.</p>
            <div class="form-actions"><button type="button" class="btn" id="m-cancel">Cancelar</button><button type="submit" class="btn primary">Mudar</button></div>
        </form>`);
    $('#m-cancel', sheet).onclick = closeSheet;
    $('#move-form', sheet).onsubmit = e => {
        e.preventDefault();
        const ruleIds = $('#m-rules', sheet)?.checked ? rules.map(r => r.id) : [];
        const ids = $('#m-pending', sheet)?.checked ? pending.map(t => t.id) : [];
        if (!ruleIds.length && !ids.length) return toast('Nada marcado');
        const accountId = Number($('#m-to', sheet).value);
        run(() => changeMany(ids, ruleIds, {accountId}), {text: 'Cobranças passadas para a outra conta',
            undo: () => changeMany(ids, ruleIds, {accountId: account.id})});
    };
}

/** Recurring payments page: marks which ones to edit together. */
function openRulesEditSheet(rules) {
    const sheet = openSheet(`<h2>Editar várias</h2>
        <form id="rules-form" novalidate>
            <button type="button" class="chip" id="rc-all">Marcar todas</button>
            <div style="margin:10px 0">${rules.map(r => `<label class="switch-row"><input type="checkbox" data-pick="${r.id}">
                <span class="grow">${esc(r.name)}<br><span class="small muted">${[r.accountName, r.paymentMethodName, r.categoryName].filter(Boolean).map(esc).join(' · ')}</span></span></label>`).join('')}</div>
            <div class="form-actions"><button type="button" class="btn" id="rc-cancel">Cancelar</button><button type="submit" class="btn primary">Editar</button></div>
        </form>`);
    const boxes = $$('[data-pick]', sheet);
    $('#rc-all', sheet).onclick = () => boxes.forEach(b => { b.checked = true; });
    $('#rc-cancel', sheet).onclick = closeSheet;
    $('#rules-form', sheet).onsubmit = e => {
        e.preventDefault();
        const picked = rules.filter(r => boxes.some(b => b.checked && Number(b.dataset.pick) === r.id));
        if (!picked.length) return toast('Marque pelo menos um pagamento.');
        openEditSheet({rules: picked});
    };
}

/* ---------- Custom chart of the selected transactions ---------- */
const CHART_GROUPS = [['root', 'Categoria principal'], ['category', 'Categoria (com subcategorias)'], ['month', 'Mês'],
    ['account', 'Conta'], ['method', 'Forma de pagamento'], ['tag', 'Tag']];
const CHART_COLORS = ['#2F7D6D', '#E57373', '#64B5F6', '#FFB74D', '#BA68C8', '#81C784', '#F06292', '#7986CB', '#4DB6AC', '#A1887F', '#AED581', '#FFD54F'];

/** Groups transactions: [{key, name, color, total, count}] sorted by value (months in time order). */
function groupForChart(list, by) {
    const groups = new Map();
    const add = (key, name, color, t) => {
        if (!groups.has(key)) groups.set(key, {key, name, color, total: 0, count: 0});
        const g = groups.get(key);
        g.total += Number(t.amount);
        g.count++;
    };
    list.forEach(t => {
        const cat = t.categoryId ? catById(t.categoryId) : null;
        if (by === 'root') {
            const root = cat && cat.parentId ? catById(cat.parentId) : cat;
            add(root ? root.id : 'none', root ? root.name : 'Sem categoria', root ? root.color : '#9E9E9E', t);
        } else if (by === 'category') {
            add(cat ? cat.id : 'none', cat ? catLabel(cat) : 'Sem categoria', cat ? cat.color : '#9E9E9E', t);
        } else if (by === 'month') add(monthOf(t.date), monthLabel(monthOf(t.date)), null, t);
        else if (by === 'account') add(t.accountId, t.accountName, t.accountColor, t);
        else if (by === 'method') add(t.paymentMethodId || 'none', t.paymentMethodName || 'Sem forma de pagamento', null, t);
        else if ((t.tags || []).length) t.tags.forEach(tag => add(tag, '#' + tag, null, t));
        else add('none', 'Sem tag', '#9E9E9E', t);
    });
    const result = [...groups.values()];
    if (by === 'month') result.sort((a, b) => a.key.localeCompare(b.key));
    else result.sort((a, b) => b.total - a.total);
    result.forEach((g, i) => { if (!g.color) g.color = CHART_COLORS[i % CHART_COLORS.length]; });
    return result;
}

function openChartSheet(items) {
    const view = {by: 'root', kind: 'EXPENSE', shape: 'donut'};
    if (!items.some(t => t.type === 'EXPENSE')) view.kind = 'INCOME';
    const sheet = openSheet('<div id="chart-body"></div>');
    const paint = () => {
        const list = items.filter(t => t.type === view.kind);
        const groups = groupForChart(list, view.by);
        const total = groups.reduce((a, g) => a + g.total, 0);
        const max = Math.max(1, ...groups.map(g => g.total));
        const withPct = groups.map(g => ({...g, percent: total ? (g.total / total) * 100 : 0, icon: 'tag', children: []}));
        const mixed = items.some(t => t.type !== view.kind);
        $('#chart-body', sheet).innerHTML = `<h2>Gráfico dos selecionados</h2>
            <p class="small muted sheet-sub">${items.length} lançamentos selecionados${mixed ? ` · o gráfico mostra só as ${view.kind === 'EXPENSE' ? 'despesas' : 'receitas'}` : ''}</p>
            <div class="chips" style="margin-bottom:10px">
                ${items.some(t => t.type === 'EXPENSE') ? `<button class="chip ${view.kind === 'EXPENSE' ? 'active' : ''}" data-kind="EXPENSE">Despesas</button>` : ''}
                ${items.some(t => t.type === 'INCOME') ? `<button class="chip ${view.kind === 'INCOME' ? 'active' : ''}" data-kind="INCOME">Receitas</button>` : ''}
                <button class="chip ${view.shape === 'donut' ? 'active' : ''}" data-shape="donut">Rosca</button>
                <button class="chip ${view.shape === 'bars' ? 'active' : ''}" data-shape="bars">Barras</button>
            </div>
            <div class="field"><label for="chart-by">Agrupar por</label><select id="chart-by">${CHART_GROUPS.map(([v, l]) =>
                `<option value="${v}" ${v === view.by ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
            ${!groups.length ? '<div class="card empty">Nada para mostrar.</div>' : `
                <div class="card">
                    ${view.shape === 'donut' ? `<div class="donut-wrap">${donut(withPct, total)}<div class="legend">${withPct.map(g => `<div class="legend-row">
                        <span class="dot" style="background:${esc(accentFor(g.color))}"></span><span class="grow">${esc(g.name)}</span>
                        <span class="small muted">${g.percent.toFixed(0)}%</span><strong>${money(g.total)}</strong></div>`).join('')}</div></div>`
                    : `<div class="hbars">${groups.map(g => `<div class="hbar"><div class="hbar-head"><span>${esc(g.name)}</span><strong>${money(g.total)}</strong></div>
                        <div class="progress"><i style="width:${(g.total / max) * 100}%;background:${esc(accentFor(g.color))}"></i></div></div>`).join('')}</div>`}
                </div>
                <div class="chart-stats"><div><span class="small muted">Total</span><strong>${money(total)}</strong></div>
                    <div><span class="small muted">Lançamentos</span><strong>${list.length}</strong></div>
                    <div><span class="small muted">Média</span><strong>${money(list.length ? total / list.length : 0)}</strong></div>
                    <div><span class="small muted">Maior</span><strong>${money(Math.max(0, ...list.map(t => Number(t.amount))))}</strong></div></div>`}
            <div class="form-actions"><button type="button" class="btn" id="chart-close">Fechar</button></div>`;
        $('#chart-by', sheet).onchange = e => { view.by = e.target.value; paint(); };
        $$('[data-kind]', sheet).forEach(b => b.onclick = () => { view.kind = b.dataset.kind; paint(); });
        $$('[data-shape]', sheet).forEach(b => b.onclick = () => { view.shape = b.dataset.shape; paint(); });
        $('#chart-close', sheet).onclick = closeSheet;
    };
    paint();
}

/* ---------- Statements (PDF / Excel) ---------- */
function openReportSheet() {
    const f = state.filter;
    const from = f.from || `${state.month}-01`;
    const lastDay = new Date(Number(state.month.slice(0, 4)), Number(state.month.slice(5, 7)), 0).getDate();
    const to = f.to || `${state.month}-${pad(lastDay)}`;
    const sheet = openSheet(`<h2>Relatório</h2>
        <p class="small muted sheet-sub">Relatório do período: resumo, despesas por categoria, lançamentos e transferências.</p>
        <div class="grid2">${dateField('r-from', from, 'De')}${dateField('r-to', to, 'Até')}</div>
        <div class="field"><label for="r-account">Conta</label><select id="r-account"><option value="">Todas as contas</option>${[...new Set(activeAccounts().map(a => a.currency))].filter(code => code !== currencyCode()).map(code =>
            `<option value="cur:${code}" ${!state.accountFilter && state.currencyFilter === code ? 'selected' : ''}>${esc(T('Contas em {}').replace('{}', code))}</option>`).join('')}${orderedAccounts(activeAccounts()).map(a =>
            `<option value="${a.id}" ${a.id === state.accountFilter ? 'selected' : ''}>${esc(accountLabel(a))}</option>`).join('')}</select></div>
        <div class="form-actions"><button type="button" class="btn primary" id="r-pdf">${ico('download')} Baixar PDF</button><button type="button" class="btn" id="r-xlsx">${ico('download')} Baixar Excel</button></div>`);
    const readFrom = bindDate(sheet, 'r-from'), readTo = bindDate(sheet, 'r-to');
    const download = async format => {
        if (!readFrom() || !readTo()) return toast('Informe as duas datas.');
        const params = new URLSearchParams({from: readFrom(), to: readTo()});
        const account = $('#r-account', sheet).value;
        if (account.startsWith('cur:')) params.set('currency', account.slice(4));
        else if (account) params.set('accountId', account);
        try {
            const res = await busy(() => fetch(`/reports/statement.${format}?${params}`), 'Preparando o arquivo…');
            if (!res.ok) {
                const problem = await res.json().catch(() => null);
                throw new Error((problem && (problem.detail || problem.title)) || `Erro ${res.status}`);
            }
            saveBinary(`extrato-${readFrom()}_a_${readTo()}.${format}`, await res.arrayBuffer(),
                format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        } catch (e) { toast(`Não foi possível gerar o relatório: ${e.message}`); }
    };
    $('#r-pdf', sheet).onclick = () => download('pdf');
    $('#r-xlsx', sheet).onclick = () => download('xlsx');
}

/* ---------- Receipts (attachments) ---------- */
function openAttachmentViewer(a) {
    const sheet = openSheet(`<h2>${esc(a.fileName)}</h2>
        ${a.contentType.startsWith('image/') ? `<img class="attach-full" src="/attachments/${a.id}" alt="${esc(a.fileName)}">` : `<div class="notice">${ico('file')} Arquivo PDF · ${sizeLabel(a.sizeBytes)}</div>`}
        <div class="form-actions"><button type="button" class="btn" id="a-save">${ico('download')} Salvar cópia</button><button type="button" class="btn" id="a-close">Fechar</button></div>`);
    $('#a-close', sheet).onclick = closeSheet;
    $('#a-save', sheet).onclick = async () => {
        try {
            const res = await busy(() => fetch(`/attachments/${a.id}`), 'Preparando o arquivo…');
            if (!res.ok) throw new Error(`Erro ${res.status}`);
            saveBinary(a.fileName, await res.arrayBuffer(), a.contentType);
        } catch (e) { toast(`Não foi possível salvar: ${e.message}`); }
    };
}

/** The "Comprovantes" block of the edit form: thumbnails, add and remove. */
async function mountAttachments(sheet, expenseId) {
    const box = $('#f-attachments', sheet);
    if (!box) return;
    const paint = async () => {
        let list = [];
        try { list = await api(`/expenses/${expenseId}/attachments`); } catch (e) { /* shown empty */ }
        box.innerHTML = `<div class="attach-grid">${list.map(a => `<div class="attach" data-aid="${a.id}">
            <button type="button" class="attach-open" data-open="${a.id}" aria-label="Abrir ${esc(a.fileName)}">${a.contentType.startsWith('image/')
                ? `<img src="/attachments/${a.id}" alt="">` : `<span class="attach-file">${ico('file')}<small>PDF</small></span>`}</button>
            <button type="button" class="attach-del" data-del="${a.id}" aria-label="Excluir anexo">${ico('trash')}</button></div>`).join('')}
            ${list.length < 5 ? `<button type="button" class="attach add" id="f-attach-add">${ico('plus')}<small>Foto ou PDF</small></button>` : ''}</div>
            ${list.length ? '' : '<span class="small muted">Anexe foto da nota ou comprovante (imagem/PDF até 5 MB; máximo 5 por lançamento).</span>'}`;
        $$('[data-open]', box).forEach(b => b.onclick = () => openAttachmentViewer(list.find(a => String(a.id) === b.dataset.open)));
        $$('[data-del]', box).forEach(b => b.onclick = async () => {
            if (!await confirmDialog('Excluir este anexo?', {okLabel: 'Excluir'})) return;
            try { await api(`/attachments/${b.dataset.del}`, {method: 'DELETE'}); await paint(); } catch (e) { toast(e.message); }
        });
        const add = $('#f-attach-add', box);
        if (add) add.onclick = async () => {
            const file = await pickAttachment();
            if (!file) return;
            try {
                await api(`/expenses/${expenseId}/attachments`, {method: 'POST', body: {fileName: file.name, data: file.data}});
                await paint();
            } catch (e) { toast(e.message); }
        };
    };
    await paint();
}

/* ---------- Favorites (templates) and autocomplete ---------- */
async function saveAsTemplate(body) {
    try {
        await api('/templates', {method: 'POST', body});
        state.templates = await api('/templates');
        toast(`Modelo “${body.name}” salvo`);
    } catch (e) { toast(e.message); }
}

function renderTemplatesPage() {
    const arr = arrangeList('templates', state.templates, {value: t => t.amount});
    const tplRow = t => `<div class="row static"><span class="avatar" style="background:var(--surface-2)">${ico('star')}</span>
            <span class="grow"><span class="title">${esc(t.name)}</span><span class="small muted">${t.type === 'INCOME' ? 'Receita' : 'Despesa'}${t.amount != null ? ' · ' + money(t.amount) : ''}${t.categoryName ? ' · ' + esc(t.categoryName) : ''}${t.accountName ? ' · ' + esc(t.accountName) : ''}</span></span>
            <button class="btn danger" data-del="${t.id}">Excluir</button></div>`;
    $('#view').innerHTML = `<div class="stack">${pageHeader('Modelos favoritos')}
        ${sortBar('templates', arr.mode, arr.items.length)}
        <div class="list" data-order-list="templates">${arr.items.length ? arr.items.map(t => (arr.mode === 'manual' ? manualWrap(t.id, tplRow(t), 'templates') : tplRow(t))).join('')
            : '<div class="card empty"><div class="big">' + ico('star') + '</div>Nenhum modelo ainda.</div>'}</div></div>`;
    bindBack();
    const tplIds = arr.items.map(t => t.id);
    bindSortBar('templates', tplIds, renderTemplatesPage);
    bindManual('templates', $('[data-order-list="templates"]'), tplIds, tplIds, renderTemplatesPage);
    $$('[data-del]').forEach(b => b.onclick = async () => {
        if (!await confirmDialog('Excluir este modelo? Os lançamentos já feitos não mudam.', {okLabel: 'Excluir'})) return;
        try { await api(`/templates/${b.dataset.del}`, {method: 'DELETE'}); state.templates = await api('/templates'); renderTemplatesPage(); } catch (e) { toast(e.message); }
    });
}

/* ---------- Por vir ---------- */
const UPCOMING_RANGES = [['7d', '7 dias'], ['1m', '1 mês'], ['3m', '3 meses'], ['6m', '6 meses'], ['custom', 'Período…']];

function upcomingDates() {
    const r = state.upcomingRange, today = todayIso();
    const d = new Date();
    const plus = (days, months) => { const x = new Date(d.getFullYear(), d.getMonth() + months, d.getDate() + days); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
    if (r.mode === '7d') return {from: today, to: plus(7, 0)};
    if (r.mode === '3m') return {from: today, to: plus(0, 3)};
    if (r.mode === '6m') return {from: today, to: plus(0, 6)};
    if (r.mode === 'custom' && r.from && r.to) return {from: r.from, to: r.to};
    return {from: today, to: plus(0, 1)};
}

/** With `flash`, the new totals (and the open list) fade in, so a change of period is seen. */
async function loadUpcoming({flash = false} = {}) {
    const {from, to} = upcomingDates();
    const params = new URLSearchParams({from, to});
    if (state.accountFilter) params.set('accountId', state.accountFilter);
    else if (state.currencyFilter) params.set('currency', state.currencyFilter);
    try { state.upcoming = await api(`/api/upcoming?${params}`); state.upcomingError = null; }
    catch (e) { state.upcoming = null; state.upcomingError = e.message; }
    paintUpcoming();
    if (flash) flashIn([...$$('#upcoming-box .up-grid > *, #upcoming-box .up-list > *')]);
}

function paintUpcoming() {
    const box = $('#upcoming-box');
    if (!box) return;
    const r = state.upcomingRange, u = state.upcoming;
    const open = state.upcomingOpen;
    box.innerHTML = `<h2 class="section-title">Por vir</h2><div class="card upcoming">
        <div class="chips">${UPCOMING_RANGES.map(([v, l]) => `<button class="chip ${r.mode === v ? 'active' : ''}" data-range="${v}">${l}</button>`).join('')}</div>
        ${r.mode === 'custom' ? `<div class="grid2" style="margin-top:10px">${dateField('up-from', r.from || todayIso(), 'De')}${dateField('up-to', r.to || '', 'Até')}</div>` : ''}
        ${state.upcomingError ? `<div class="small expense" style="margin-top:8px">${esc(state.upcomingError)}</div>` : !u ? '<div class="skeleton" style="height:70px;margin-top:10px"></div>' : `
        <div class="small muted" style="margin-top:8px">${isoToBr(u.from)} a ${isoToBr(u.to)}${state.accountFilter ? '' : ' · todas as contas (sem cartões e dinheiro guardado)'}</div>
        <div class="up-grid">
            <div><strong class="income">+ ${money(u.incoming, u.currency)}</strong></div>
            <div><strong class="expense">− ${money(u.outgoing, u.currency)}</strong></div>
            <div><strong class="${Number(u.endBalance) < 0 ? 'expense' : ''}">${money(u.endBalance, u.currency)}</strong></div>
        </div>
        <div class="small muted">${u.unknownAmounts ? `${u.unknownAmounts} pagamento${u.unknownAmounts === 1 ? '' : 's'} de valor variável não ${u.unknownAmounts === 1 ? 'entrou' : 'entraram'} na conta` : ''}</div>
        ${u.items.length ? `<button class="btn block" id="up-toggle" style="margin-top:10px">${open ? 'Esconder' : 'Ver'} ${u.items.length === 1 ? '1 item' : u.items.length + ' itens'}</button>` : ""}
        ${open ? `<div class="list up-list" style="margin-top:10px">${u.items.map((it, i) => `<button class="row" data-up="${i}">
            <span class="avatar" style="background:var(--surface-2)">${ico(it.kind === 'INVOICE' ? 'credit-card' : it.kind === 'OCCURRENCE' ? 'repeat' : 'receipt')}</span>
            <span class="grow"><span class="title">${esc(it.name)}</span><span class="small ${it.overdue ? 'expense' : 'muted'}">${it.overdue ? 'Venceu em ' : ''}${isoToBr(it.date)} · ${esc(it.accountName)}</span></span>
            <span class="amount ${it.type === 'INCOME' ? 'income' : 'expense'}">${it.amount == null ? 'a informar' : (it.type === 'INCOME' ? '+ ' : '− ') + money(it.amount, u.currency)}</span></button>`).join('')}</div>` : ''}`}
    </div>`;
    $$('[data-range]', box).forEach(b => b.onclick = () => {
        state.upcomingRange.mode = b.dataset.range;
        safeStorage.set('upcomingMode', b.dataset.range);
        if (b.dataset.range === 'custom') { state.upcoming = null; paintUpcoming(); } else loadUpcoming({flash: true});
    });
    if (r.mode === 'custom') {
        const readFrom = bindDate(box, 'up-from'), readTo = bindDate(box, 'up-to');
        const apply = () => {
            const from = readFrom(), to = readTo();
            if (!from || !to) return;
            Object.assign(state.upcomingRange, {from, to});
            loadUpcoming();
        };
        ['up-from', 'up-to'].forEach(id => {
            $('#' + id, box).addEventListener('input', apply);
            const quick = $(`.date-quick[data-for="${id}"]`, box);
            if (quick) quick.addEventListener('click', apply);
        });
        if (r.from && r.to && !u) loadUpcoming();
    }
    const toggle = $('#up-toggle', box);
    if (toggle) toggle.onclick = () => {
        if (state.upcomingOpen) { collapseOut($('.up-list', box), () => { state.upcomingOpen = false; paintUpcoming(); }); return; }
        state.upcomingOpen = true;
        paintUpcoming();
        expandIn($('.up-list', box));
    };
    $$('[data-up]', box).forEach(b => b.onclick = () => {
        const it = u.items[Number(b.dataset.up)];
        if (it.kind === 'EXPENSE') { const tx = findTx(it.id); if (tx) openTransactionSheet(tx); }
        else if (it.kind === 'INVOICE') { const acc = accountById(it.id); if (acc) openInvoices(acc); }
        else if (it.kind === 'OCCURRENCE') openUpcomingOccurrence(it);
    });
}

/**
 * A recurring payment of "Por vir" opens the sheet to pay it (or skip it); one of a month still to come is created
 * first, so it can be paid ahead of time.
 */
async function openUpcomingOccurrence(it) {
    const rule = (state.rules || []).find(r => r.id === it.recurringId);
    if (it.id == null) {
        if (it.recurringId != null) openFutureOccurrence(it.recurringId, it.date.slice(0, 7));
        else if (rule) openRecurringSheet(rule);
        return;
    }
    try {
        const month = it.date.slice(0, 7);
        const o = (await api(`/recurring/occurrences?month=${month}`)).find(x => x.id === it.id);
        if (o) openOccurrenceSheet(o); else if (rule) openRecurringSheet(rule);
    } catch (e) { toast(e.message); }
}

/* ---------- Reminders ---------- */
function paintBell() {
    const bell = $('#bell-btn');
    if (!bell) return;
    bell.hidden = !state.settings.remindersEnabled;
    const n = state.reminders.length;
    bell.innerHTML = `${ico('bell')}${n ? `<span class="badge">${n > 9 ? '9+' : n}</span>` : ''}`;
    bell.onclick = openRemindersSheet;
}

async function loadReminders() {
    if (!state.settings.remindersEnabled) { state.reminders = []; paintBell(); return; }
    try { state.reminders = await api('/api/reminders'); } catch (e) { state.reminders = []; }
    paintBell();
    browserNotify();
}

/** Shows each new reminder once as a browser notification (only while the page is open, only if allowed). */
function browserNotify() {
    if (window.desktop || window.nativeNotifications || !('Notification' in window) || Notification.permission !== 'granted') return; // Android: the app schedules its own
    let shown = [];
    try { shown = JSON.parse(safeStorage.get('notified') || '[]'); } catch (e) { shown = []; }
    const fresh = state.reminders.filter(r => r.level !== 'INFO' && !shown.includes(r.key));
    fresh.slice(0, 3).forEach(r => { try { new Notification(r.title, {body: r.detail}); } catch (e) { /* not allowed here */ } });
    if (fresh.length) safeStorage.set('notified', JSON.stringify([...shown, ...fresh.map(r => r.key)].slice(-200)));
}

function openRemindersSheet() {
    const canNotify = !window.desktop && !window.nativeNotifications && 'Notification' in window;
    const sheet = openSheet(`<h2>Lembretes</h2>
        ${state.reminders.length ? `<div class="list">${state.reminders.map(r => `<div class="row static reminder ${r.level.toLowerCase()}">
            <span class="avatar" style="background:var(--surface-2)">${ico(r.kind === 'BUDGET' ? 'target' : r.kind === 'MONTH_END' ? 'clock' : 'receipt')}</span>
            <span class="grow"><span class="title">${esc(r.title)}</span><span class="small muted">${esc(r.detail)}</span></span></div>`).join('')}</div>`
            : '<div class="card empty"><div class="big">' + ico('check') + '</div>Nada pedindo atenção agora.</div>'}
        ${canNotify && Notification.permission === 'default' ? '<button class="btn block" id="allow-notify">Ativar notificações do navegador</button>' : ''}
        ${canNotify && Notification.permission === 'denied' ? '<p class="small muted">Notificações bloqueadas. Libere nas configurações do site.</p>' : ''}
        <div id="native-notify"></div>
        <div class="form-actions"><button type="button" class="btn" id="rem-close">Fechar</button></div>`);
    $('#rem-close', sheet).onclick = closeSheet;
    if (window.nativeNotifications) paintNativeNotify(sheet);
    const allow = $('#allow-notify', sheet);
    if (allow) allow.onclick = async () => { await Notification.requestPermission(); closeSheet(); browserNotify(); toast('Notificações do navegador ativadas'); };
}

/** Android: shows whether the phone's notifications are on, or offers to turn them on. */
async function paintNativeNotify(sheet) {
    const box = $('#native-notify', sheet);
    let status = 'denied';
    try { status = await window.nativeNotifications.status(); } catch (e) { /* treated as off */ }
    if (status === 'granted') {
        box.innerHTML = '';
        return;
    }
    box.innerHTML = '<button class="btn block" id="allow-native">Ativar notificações</button>';
    $('#allow-native', box).onclick = async () => {
        try { status = await window.nativeNotifications.requestPermission(); } catch (e) { status = 'denied'; }
        if (status === 'granted') { toast('Notificações ativadas'); paintNativeNotify(sheet); }
        else box.innerHTML = '<p class="small muted">Notificações bloqueadas. Libere nas configurações do celular.</p>';
    };
}

setInterval(() => { if (state.summary) loadReminders(); }, 15 * 60 * 1000);
