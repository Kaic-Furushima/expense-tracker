'use strict';

/* ---------- Back button (Android) and browser back ----------
   Every "layer" the person can go back out of (a form or calendar over the page, a page inside "Mais", a tab other than
   Início) adds one history entry, so the system back button (and the browser's) closes the top layer instead of leaving
   the app. Closing a layer with the on-screen button removes its entry again. */
const backNav = {ignore: 0, layers: []};
const layerHas = kind => backNav.layers.some(l => l.kind === kind);
function layerOpen(kind, close) {
    backNav.layers.push({kind, close});
    history.pushState({layer: backNav.layers.length}, '');
}
function layerClose(kind) {
    const i = backNav.layers.map(l => l.kind).lastIndexOf(kind);
    if (i < 0) return;
    if (i === backNav.layers.length - 1) {
        backNav.layers.pop();
        backNav.ignore++;
        history.back();
    } else {
        backNav.layers[i] = {kind: 'spent', close: () => {}}; // not on top: its entry stays until back is pressed
    }
}
window.addEventListener('popstate', () => {
    if (backNav.ignore > 0) { backNav.ignore--; return; }
    const top = backNav.layers.pop();
    if (top) top.close();
});
/** Keeps the layers for "a page inside Mais" and "a tab other than Início" in step with what is on the screen. */
function syncBackLayers() {
    const want = {
        tab: state.tab !== 'home',
        sub: state.tab === 'more' && !!state.sub
    };
    const close = {sub: () => { state.sub = null; render(); window.scrollTo({top: 0}); }, tab: () => goTo('home')};
    // the page inside Mais sits on top of its tab: leave in the reverse order, enter in this one
    for (const kind of ['sub', 'tab']) if (!want[kind] && layerHas(kind)) layerClose(kind);
    for (const kind of ['tab', 'sub']) if (want[kind] && !layerHas(kind)) layerOpen(kind, close[kind]);
}

/* ---------- Helpers ---------- */
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

/** Display currency chosen in the settings (values are never converted, only formatted). */
const currencyFormats = {};
const currencyCode = () => (typeof state !== 'undefined' && state.settings && state.settings.currency) || 'BRL';
function currencyFormat(code = currencyCode()) {
    if (!currencyFormats[code]) currencyFormats[code] = new Intl.NumberFormat(LOCALE, {style: 'currency', currency: code});
    return currencyFormats[code];
}
/** On the screens an account filter applies to, the numbers are in that account's currency; elsewhere, the main one. */
function viewCurrency() {
    if (typeof state === 'undefined' || state.sub) return currencyCode();
    if (state.tab === 'budgets') return state.budgetCurrency || currencyCode();
    if (!['home', 'transactions'].includes(state.tab)) return currencyCode();
    if (state.accountFilter) {
        const account = state.accounts.find(a => a.id === state.accountFilter);
        return (account && account.currency) || currencyCode();
    }
    return state.currencyFilter || currencyCode();
}
/** Money in a currency; without one, the currency of the view (see above). */
const money = (v, code) => currencyFormat(code || viewCurrency()).format(Number(v || 0));
const currencySymbol = code => (currencyFormat(code || viewCurrency()).formatToParts(0).find(p => p.type === 'currency') || {value: ''}).value;
/** The currency of an account (by id or by name); the main one when it is not known. */
const currencyOfAccount = id => ((typeof state !== 'undefined' && state.accounts.find(a => a.id === id)) || {}).currency || currencyCode();
const currencyOfAccountName = name => ((typeof state !== 'undefined' && state.accounts.find(a => a.name === name)) || {}).currency || currencyCode();
const moneyOf = (accountId, v) => money(v, currencyOfAccount(accountId));

const pad = n => String(n).padStart(2, '0');
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const monthOf = (iso) => iso.slice(0, 7);
const daysInMonth = ym => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); };
/** The given day of the month "yyyy-mm" as yyyy-mm-dd (a day the month does not have becomes its last day). */
const dayInMonth = (ym, day) => `${ym}-${pad(Math.min(Math.max(1, day), daysInMonth(ym)))}`;
/** Adds months to a date, keeping the day (or the last day of a shorter month). */
const addMonthsIso = (iso, n) => dayInMonth(shiftMonth(iso.slice(0, 7), n), Number(iso.slice(8, 10)));
/** The nth business day (Monday to Friday) of a month; past the last one it is the last one. */
function nthBusinessDay(ym, n) {
    const [y, m] = ym.split('-').map(Number);
    let count = 0, last = 1;
    for (let d = 1; d <= daysInMonth(ym); d++) {
        const weekday = new Date(y, m - 1, d).getDay();
        if (weekday > 0 && weekday < 6) { count++; last = d; if (count === n) return d; }
    }
    return last;
}
/** The first, second, third, fourth (1-4) or last (5) given weekday (0 = Sunday) of a month. */
function nthWeekday(ym, weekday, ordinal) {
    const [y, m] = ym.split('-').map(Number);
    const days = [];
    for (let d = 1; d <= daysInMonth(ym); d++) if (new Date(y, m - 1, d).getDay() === weekday) days.push(d);
    return ordinal >= 5 ? days[days.length - 1] : (days[ordinal - 1] ?? days[days.length - 1]);
}
/** The JavaFX WebView renders <input type="date"> as a plain text box, so it gets its own dd/mm/aaaa field. */
const nativeDatePicker = !/JavaFX/i.test(navigator.userAgent);
const isoToBr = iso => iso.split('-').reverse().join('/');
function brToIso(text) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
    if (!m) return '';
    const [, d, mo, y] = m;
    const date = new Date(Number(y), Number(mo) - 1, Number(d));
    return date.getFullYear() === Number(y) && date.getMonth() === Number(mo) - 1 && date.getDate() === Number(d) ? `${y}-${mo}-${d}` : '';
}
function shiftIso(iso, days) {
    const [y, m, d] = iso.split('-').map(Number);
    const date = new Date(y, m - 1, d + days);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** "2026-11-01T10:25:03.12" -> "01/11/2026 10:25" */
function dateTimeBr(iso) {
    if (!iso) return '';
    return `${isoToBr(iso.slice(0, 10))} ${iso.slice(11, 16)}`;
}
/** The tab being viewed lives only as long as the app is open: closing the app completely brings back the home screen. */
const SESSION_KEYS = ['tab'];
const storeFor = k => (SESSION_KEYS.includes(k) ? sessionStorage : localStorage);
const safeStorage = {
    get: k => { try { return storeFor(k).getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { storeFor(k).setItem(k, v); } catch (e) { /* storage unavailable */ } }
};

/* ---------- Money typing (U3) ----------
   The amount is typed by digits, as on a calculator: "1234" shows "12,34" and "123456" shows "1.234,56" (in the
   language's own separators). parseAmount() reads the same text back. */
const amountFormat = () => new Intl.NumberFormat(LOCALE, {minimumFractionDigits: 2, maximumFractionDigits: 2});
/** A stored amount shown the way the money fields type it ("1234.5" -> "1.234,50"); empty when there is none. */
const moneyText = v => (v == null || v === '' || Number.isNaN(Number(v)) ? '' : amountFormat().format(Number(v)));
/** With `signed`, a minus typed anywhere makes the amount negative (balances can be below zero). */
function bindAmountInput(input, {signed = false} = {}) {
    input.addEventListener('input', () => {
        const negative = signed && /[-−]/.test(input.value);
        const digits = input.value.replace(/\D/g, '').slice(0, 12);
        input.value = digits ? (negative ? '-' : '') + amountFormat().format(Number(digits) / 100) : (negative ? '-' : '');
    });
}

/* ---------- Chart colours (U11) ----------
   A category colour that is too faint on the card (WCAG 3:1 for graphics) is darkened in the light theme and
   lightened in the dark one, so pale yellows and greens stay visible. The stored colour is not changed. */
function accentFor(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return hex;
    const dark = currentTheme() === 'dark';
    const background = dark ? [24, 28, 32] : [255, 255, 255];
    const channel = c => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const luminance = rgb => 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
    const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    let out = rgb;
    for (let step = 1; step <= 6 && contrast(out, background) < 3; step++) {
        const target = dark ? 255 : 0;
        out = rgb.map(c => Math.round(c + (target - c) * step * 0.1));
    }
    return `rgb(${out.join(',')})`;
}

/* ---------- Busy indicator (U12) ----------
   Shows a thin bar while a change or a file is being prepared, and keeps the open form from being sent twice. */
let busyCount = 0;
async function busy(work, label = 'Aguarde…') {
    const bar = $('#busy');
    const submits = () => $$('#sheet-root button[type="submit"], #confirm-root button[type="submit"]');
    busyCount++;
    if (bar) { bar.querySelector('span').textContent = label; bar.hidden = false; }
    submits().forEach(b => { b.disabled = true; });
    try {
        return await work();
    } finally {
        busyCount--;
        if (bar && busyCount === 0) bar.hidden = true;
        submits().forEach(b => { b.disabled = busyCount > 0; });
    }
}

/** A regra tem ocorrência neste mês? Do mês inicial em diante, a cada `everyMonths` meses. */
function ruleHits(rule, ym) {
    const diff = (Number(ym.slice(0, 4)) - Number(rule.startMonth.slice(0, 4))) * 12 + Number(ym.slice(5)) - Number(rule.startMonth.slice(5));
    return diff >= 0 && diff % Math.max(1, rule.everyMonths || 1) === 0;
}

function monthLabel(ym) {
    const [y, m] = ym.split('-').map(Number);
    return cap(new Date(y, m - 1, 1).toLocaleDateString(LOCALE, {month: 'long', year: 'numeric'}).replace(' de ', ' '));
}
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function shortMonth(ym) {
    const [y, m] = ym.split('-').map(Number);
    return cap(new Date(y, m - 1, 1).toLocaleDateString(LOCALE, {month: 'short'}).replace('.', ''));
}
function shiftMonth(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
function dayLabel(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return cap(new Date(y, m - 1, d).toLocaleDateString(LOCALE, {weekday: 'short', day: '2-digit', month: 'short'}).replace(/\./g, ''));
}
/** Accepts "1.234,56", "1234,56" or "1234.56". */
function parseAmount(text) {
    let t = String(text).trim().replace(/[^\d.,-]/g, '');
    const comma = t.lastIndexOf(','), dot = t.lastIndexOf('.');
    if (comma >= 0 && dot >= 0) {
        // both present: whichever comes last is the decimal separator ("1.234,56" or "1,234.56")
        t = comma > dot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
    } else if (comma >= 0) {
        // only commas: a decimal comma, except English thousands such as "1,234" or "1,234,567"
        t = LANG === 'en' && /^-?\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.');
    }
    const n = Number(t);
    return Number.isFinite(n) ? n : NaN;
}

/* ---------- Offline copy (F24) ----------
   Every successful GET is also kept in IndexedDB, per profile. When the computer cannot be reached (the phone is away
   from its network, or the computer is off), the screens show that copy and say when it was saved. Changes still need
   the computer: they are not queued. */
const offlineCopy = (() => {
    const NAME = 'expense-tracker-offline';
    let database = null;
    const open = () => {
        if (!database) {
            database = new Promise((resolve, reject) => {
                const req = indexedDB.open(NAME, 1);
                req.onupgradeneeded = () => req.result.createObjectStore('responses');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
        }
        return database;
    };
    const run = async (mode, action) => {
        const db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('responses', mode);
            const req = action(tx.objectStore('responses'));
            tx.oncomplete = () => resolve(req.result);
            tx.onerror = () => reject(tx.error);
        });
    };
    return {
        save: (key, value) => run('readwrite', s => s.put({value, savedAt: Date.now()}, key)).catch(() => { /* storage unavailable */ }),
        load: key => run('readonly', s => s.get(key)).catch(() => null)
    };
})();
const profileOf = () => (document.cookie.match(/(?:^|;\s*)profile=([^;]+)/) || [])[1] || 'main';
const OFFLINE_MESSAGE = 'Sem conexão com o computador. Para alterar dados, conecte-o à mesma rede.';

/** Shows (or hides, with null) the notice that the screens are using the saved copy. */
function setOfflineNotice(savedAt) {
    const bar = $('#offline-bar');
    if (!bar) return;
    bar.hidden = savedAt == null;
    if (savedAt != null) {
        const when = new Date(savedAt).toLocaleString(LOCALE, {day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'});
        bar.textContent = `Sem conexão. Exibindo dados salvos em ${when}; ligue o computador para alterar.`;
    }
}

async function request(path, options) {
    const res = await fetch(path, {
        headers: options.body ? {'Content-Type': 'application/json'} : {},
        ...options,
        body: options.body ? JSON.stringify(options.body) : undefined
    });
    if (res.status === 204) return null;
    const isJson = (res.headers.get('content-type') || '').includes('json');
    const data = isJson ? await res.json() : null;
    if (!res.ok) {
        const fields = data && data.errors ? Object.entries(data.errors).map(([f, m]) => `${f}: ${m}`).join(' · ') : '';
        throw new Error(fields || (data && (data.detail || data.title)) || `Erro ${res.status}`);
    }
    return data;
}

async function api(path, options = {}) {
    if (!options.method || options.method === 'GET') {
        const key = `${profileOf()}|${path}`;
        try {
            const data = await request(path, options);
            offlineCopy.save(key, data);
            setOfflineNotice(null);
            return data;
        } catch (e) {
            if (!(e instanceof TypeError)) throw e; // the server answered with an error: not a missing connection
            const copy = await offlineCopy.load(key);
            if (!copy) throw new Error(OFFLINE_MESSAGE);
            setOfflineNotice(copy.savedAt);
            return copy.value;
        }
    }
    try {
        return await busy(() => request(path, options));
    } catch (e) {
        if (e instanceof TypeError) throw new Error(OFFLINE_MESSAGE);
        throw e;
    }
}

let toastTimer;
/** Shows a message; with {@code undo} it also offers a "Desfazer" button for a few seconds. */
function toast(message, undo, actionLabel) {
    const el = $('#toast');
    el.innerHTML = '';
    const text = document.createElement('span');
    text.textContent = message;
    el.appendChild(text);
    el.classList.toggle('has-action', !!undo);
    if (undo) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'toast-action';
        button.textContent = actionLabel || 'Desfazer';
        button.onclick = () => { el.classList.remove('show'); undo(); };
        el.appendChild(button);
    }
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), undo ? 7000 : 2800);
}

/* ---------- State ---------- */
const state = {
    tab: safeStorage.get('tab') || 'home',
    month: todayIso().slice(0, 7),
    categories: [],
    summary: null,
    summaryAll: null,
    transactions: [],
    transfers: [],
    pendingAll: [],
    tags: [],
    filter: {q: '', type: '', categoryId: '', methodId: '', min: '', max: '', from: '', to: '', sort: 'date,desc', open: false, all: false},
    rangeTx: null,
    lateDue: [], // pending recurring payments of the months before the one on screen
    rangeDue: [], // the pending recurring payments of the period list (see loadRangeDue)
    rangePage: 0,
    rangeMore: false,
    sel: {on: false, items: new Map()},
    attachCounts: {},
    templates: [],
    profiles: null,
    upcoming: null,
    upcomingError: null,
    upcomingOpen: false,
    futureOpen: false,
    upcomingRange: {mode: safeStorage.get('upcomingMode') || '1m', from: '', to: ''},
    reminders: [],
    accounts: [],
    methods: [],
    settings: {autoPayRecurring: false, budgetRollover: false, budgetRolloverFrom: null, currency: 'BRL', remindersEnabled: true, reminderDays: 3, autoBackup: false},
    occurrences: [],
    pots: [],
    wishes: [],
    accountFilter: Number(safeStorage.get('account')) || null,
    currencyFilter: safeStorage.get('currencyFilter') || null, // "all accounts in this currency" (instead of one account)
    budgetCurrency: null, // the currency shown on the budgets screen (null = the main one)
    sub: null,
    wishTab: 'WISHED'
};

const catById = id => state.categories.find(c => c.id === id);

/** "Alimentação › Restaurante" for a subcategory, just the name otherwise. */
function catLabel(category) {
    if (!category) return 'Sem categoria';
    const parent = category.parentId ? catById(category.parentId) : null;
    return parent ? `${parent.name} › ${category.name}` : category.name;
}
function txCategoryLabel(t) {
    if (!t.categoryId) return 'Sem categoria';
    return catLabel(catById(t.categoryId) || {name: t.categoryName, parentId: t.categoryParentId});
}
/**
 * Categories in display order: each top-level one followed by its subcategories. With a {@code kind} (EXPENSE or
 * INCOME) only the categories of that kind; expense and income categories are separate lists.
 */
function orderedCategories(kind = null) {
    const all = kind ? state.categories.filter(c => c.kind === kind) : state.categories;
    const roots = all.filter(c => !c.parentId).sort((a, b) => a.name.localeCompare(b.name, LOCALE));
    const result = [];
    roots.forEach(r => {
        result.push(r);
        all.filter(c => c.parentId === r.id).sort((a, b) => a.name.localeCompare(b.name, LOCALE)).forEach(c => result.push(c));
    });
    // a subcategory whose parent is missing should never disappear
    all.filter(c => c.parentId && !all.some(p => p.id === c.parentId)).forEach(c => result.push(c));
    return result;
}
/** The kind of category a transaction type takes. */
const kindOf = type => (type === 'INCOME' ? 'INCOME' : 'EXPENSE');
/** In lists that mix both kinds, income categories are marked (the same name may exist in both). */
const catOptionLabel = c => catLabel(c) + (c.kind === 'INCOME' ? ` (${T('receita')})` : '');
/** {@code <option>}s with the categories of one kind (the one a type of transaction takes). */
function categoryOptions(type, selected, none = 'Sem categoria') {
    return `<option value="">${esc(none)}</option>` + orderedCategories(kindOf(type)).map(c =>
        `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(catLabel(c))}</option>`).join('');
}

/**
 * The category picker with icons: a row of the categories of one kind, plus "Nova" and, with one chosen, its removal.
 * {@code pick} receives the new choice (null for none) and is expected to paint the picker again.
 */
function paintCategoryPicker(box, kind, selected, pick) {
    const choices = [{id: null, name: 'Nenhuma', icon: 'minus', color: '#9E9E9E'}, ...orderedCategories(kind)];
    box.dataset.kind = kind;
    box.innerHTML = choices.map(c =>
        `<button type="button" class="cat-opt ${c.id === (selected ?? null) ? 'active' : ''}" data-id="${c.id ?? ''}" title="${esc(catLabel(c))}">${avatar(c.icon, c.color)}<span>${c.parentId ? '↳ ' : ''}${esc(c.name)}</span></button>`).join('')
        + `<button type="button" class="cat-opt cat-new">${avatar('plus', '#9E9E9E')}<span>Nova</span></button>`;
    const chosen = catById(selected);
    if (chosen) {
        const del = document.createElement('button');
        del.type = 'button'; del.className = 'btn danger'; del.style.gridColumn = '1 / -1';
        del.textContent = T('Excluir categoria “{}”').replace('{}', chosen.name);
        del.onclick = async () => {
            if (!await confirmDialog(`Excluir a categoria “${chosen.name}”?`, {okLabel: 'Excluir'})) return;
            try {
                await api(`/categories/${chosen.id}`, {method: 'DELETE'});
                state.categories = await api('/categories');
                pick(null);
                toast('Categoria excluída');
            } catch (err) { toast(err.message); }
        };
        box.appendChild(del);
    }
    $$('.cat-opt[data-id]', box).forEach(b => b.onclick = () => pick(b.dataset.id ? Number(b.dataset.id) : null));
    $('.cat-new', box).onclick = async () => {
        const created = await quickCreate('category', {categoryKind: kind});
        if (created) pick(created.id);
    };
}

/** A picker of expense categories in a form; returns a function with the current choice. */
function expenseCategoryPicker(box, selected) {
    let current = catById(selected) ? selected : null;
    const paint = () => paintCategoryPicker(box, 'EXPENSE', current, id => { current = id; paint(); });
    paint();
    return () => current;
}

/* ---------- Theme ---------- */
function currentTheme() {
    const saved = document.documentElement.dataset.theme;
    if (saved) return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    safeStorage.set('theme', theme);
    $('#theme-btn').innerHTML = ico(theme === 'dark' ? 'sun' : 'moon');
    $('meta[name="theme-color"]').content = theme === 'dark' ? '#0e1113' : '#2f7d6d';
    // In the Windows window the title bar is drawn by the system: the program darkens it too.
    if (window.desktop && window.desktop.setDarkTitleBar) window.desktop.setDarkTitleBar(theme === 'dark');
}

/* ---------- Data loading ---------- */
/** Reloads the month's data and redraws. Saving keeps the scroll position (U15); moving to another month starts at the top. */
let loadNumber = 0, lastLoad = null;
/** Changing months quickly starts several loads: only the last one reaches the screen, whatever order the answers come in. */
function loadAll(options) {
    lastLoad = loadScreen(++loadNumber, options);
    return lastLoad;
}

async function loadScreen(number, {keepScroll = true} = {}) {
    const stale = () => number !== loadNumber;
    const scrollY = window.scrollY;
    $('#month-label').textContent = monthLabel(state.month);
    try {
        // Occurrences first: loading them creates (and, when enabled, pays) what is due, which the lists below must show.
        const occurrences = await api(`/recurring/occurrences?month=${state.month}`);
        if (stale()) return lastLoad;
        const rules = await api('/recurring');
        if (stale()) return lastLoad;
        const accountParam = state.accountFilter ? `&accountId=${state.accountFilter}` : state.currencyFilter ? `&currency=${state.currencyFilter}` : '';
        const [categories, accounts, methods, settings, pots, wishes, tags, pending, summary, transactions, transfers, attachCounts, templates, profiles] = await Promise.all([
            api('/categories'),
            api('/accounts'),
            api('/payment-methods'),
            api('/api/settings'),
            api('/pots'),
            api('/wishes'),
            api('/tags'),
            api('/expenses?status=PENDING'),
            api(`/api/summary?month=${state.month}${accountParam}`),
            api(`/expenses?month=${state.month}${accountParam}`),
            api(`/transfers?month=${state.month}${accountParam}`),
            api('/attachments/counts'),
            api('/templates'),
            api('/profiles')
        ]);
        if (stale()) return lastLoad;
        state.occurrences = occurrences;
        state.rules = rules;
        state.categories = categories;
        state.accounts = accounts;
        state.methods = methods;
        state.settings = settings;
        state.pots = pots;
        state.wishes = wishes;
        state.tags = tags;
        state.attachCounts = attachCounts;
        state.templates = templates;
        state.profiles = profiles;
        if (profiles.language !== LANG) { // the language is chosen for the whole app (also on the other devices)
            safeStorage.set('lang', profiles.language);
            location.reload();
            return;
        }
        state.pendingAll = pending;
        if (state.currencyFilter && !accounts.some(a => !a.archived && a.currency === state.currencyFilter)) {
            state.currencyFilter = null; // no account in that currency any more
            safeStorage.set('currencyFilter', '');
            return loadAll();
        }
        if (state.budgetCurrency && !accounts.some(a => a.currency === state.budgetCurrency)) state.budgetCurrency = null;
        if (state.accountFilter && !accounts.some(a => a.id === state.accountFilter)) {
            state.accountFilter = null; // the saved account no longer exists
            safeStorage.set('account', '');
            return loadAll();
        }
        state.summary = summary;
        state.rangeTx = null; // reloaded on demand: it may be stale after a change
        // "all accounts in a currency": the lists only keep what belongs to that currency
        const inFilterCurrency = id => currencyOfAccount(id) === state.currencyFilter;
        const byCurrency = !state.accountFilter && state.currencyFilter;
        state.transactions = byCurrency ? transactions.filter(t => inFilterCurrency(t.accountId)) : transactions;
        state.transfers = byCurrency ? transfers.filter(t => inFilterCurrency(t.fromAccountId) || inFilterCurrency(t.toAccountId)) : transfers;
        // Budgets are per category, across every account of one currency, so they keep using a summary of their own.
        const summaryAll = state.accountFilter || state.currencyFilter || state.budgetCurrency
            ? await api(`/api/summary?month=${state.month}${state.budgetCurrency ? `&currency=${state.budgetCurrency}` : ''}`) : summary;
        // like the entries still to be paid, a recurring payment left behind in an earlier month stays on the home screen
        const before = dayInMonth(shiftMonth(state.month, -1), 31), today = todayIso();
        const until = [before, today, addMonthsIso(today, 36)].sort()[1]; // the forecast covers from today to 36 months ahead
        const lateDue = await fetchDue('', before, until);
        if (stale()) return lastLoad;
        state.summaryAll = summaryAll;
        state.lateDue = lateDue;
        render();
        window.scrollTo({top: keepScroll ? scrollY : 0});
        loadReminders();
        consumeWidgetAction();
    } catch (e) {
        if (stale()) return lastLoad;
        $('#view').innerHTML = `<div class="card empty"><div class="big">${ico('wifi-off')}</div>Não foi possível carregar os dados.<br><span class="small">${esc(e.message)}</span><br><br><button class="btn primary" id="retry">Tentar de novo</button></div>`;
        $('#retry').onclick = () => loadAll();
    }
}

/** Android: the "+" button of a home-screen widget asks for a new entry; it runs once the app is open. */
function consumeWidgetAction() {
    if (!window.nativeWidgets || !state.categories.length) return;
    if (window.nativeWidgets.takeAction() === 'new') openTransactionSheet(null);
}
window.consumeWidgetAction = consumeWidgetAction;

/* ---------- Motion ---------- */
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let lastScreen = null, enterUntil = 0, enterTimer = null;
/**
 * Plays the entry animation on #view when another screen is shown (tab, page, month, account or currency). Redrawing the
 * same screen after an edit does not animate, so working through a list does not keep moving it.
 */
function playEnter(screen) {
    if (screen === lastScreen) return;
    lastScreen = screen;
    const view = $('#view');
    view.classList.remove('view-enter');
    void view.offsetWidth; // restarts the animation
    view.classList.add('view-enter');
    enterUntil = performance.now() + 500;
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => view.classList.remove('view-enter'), 1200);
    staggerIn(view);
}
/** Cards, headings and rows come in one after another; content drawn a moment later (a loaded list) joins in. */
function staggerIn(root) {
    if (!root || performance.now() > enterUntil || reducedMotion()) return;
    let i = 0;
    $$('.card, .section-title, .day-head, .chart-stats, .list > *', root).forEach(el => {
        if (el.parentElement.closest('.enter-item') || el.classList.contains('enter-item')) return;
        el.classList.add('enter-item');
        el.style.setProperty('--i', Math.min(i++, 10));
    });
}
let shownBalance = null;
/** Set by the "+" button so the sheet it opens turns the "+" into an "×". */
let fabOpening = false;
/** The big balance counts up to its value the first time, and from the old value to the new one when it changes. */
function countUp(el, value, currency) {
    const from = shownBalance && shownBalance.currency === currency ? shownBalance.value : 0;
    shownBalance = {value, currency};
    if (!el || from === value || reducedMotion()) return;
    const start = performance.now(), duration = 600;
    const step = now => {
        if (!el.isConnected) return;
        const t = Math.min(1, (now - start) / duration);
        el.textContent = money(t < 1 ? from + (value - from) * (1 - Math.pow(1 - t, 3)) : value, currency);
        if (t < 1) requestAnimationFrame(step);
    };
    el.textContent = money(from, currency);
    requestAnimationFrame(step);
    // a hidden page gets no animation frames: the right value must still end up on screen
    setTimeout(() => { if (el.isConnected) el.textContent = money(value, currency); }, duration + 100);
}
/** Lets a sheet or dialog slide away: a copy of the layer fades out on its own while the real root is already empty. */
function fadeOutLayer(root) {
    const overlay = root.firstElementChild;
    if (!overlay || reducedMotion()) return;
    if (overlay.contains(document.activeElement)) document.activeElement.blur();
    overlay.setAttribute('aria-hidden', 'true');
    overlay.classList.add('closing');
    document.body.appendChild(overlay);
    setTimeout(() => overlay.remove(), 200);
}
const EASE_OUT = 'cubic-bezier(.2, .7, .3, 1)';
/** Opens a block that was just drawn: it grows from nothing and its rows come in one after another. */
function expandIn(el) {
    if (!el || reducedMotion()) return;
    const cs = getComputedStyle(el);
    const end = {height: `${el.offsetHeight}px`, marginTop: cs.marginTop, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, opacity: 1};
    const start = {height: '0px', marginTop: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0};
    el.style.overflow = 'hidden';
    const anim = el.animate([start, end], {duration: 260, easing: EASE_OUT});
    anim.onfinish = anim.oncancel = () => { el.style.overflow = ''; };
    flashIn([...el.children], 60);
}
/** Closes a block: it shrinks to nothing, then `done` runs (usually a redraw without it). `done` runs once. */
function collapseOut(el, done) {
    let ran = false;
    const finish = () => { if (!ran) { ran = true; done(); } };
    if (!el || reducedMotion()) return finish();
    const cs = getComputedStyle(el);
    el.style.overflow = 'hidden';
    el.animate([{height: `${el.offsetHeight}px`, marginTop: cs.marginTop, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, opacity: 1},
        {height: '0px', marginTop: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0}],
    {duration: 200, easing: 'ease-in', fill: 'forwards'}).onfinish = finish;
    setTimeout(finish, 260); // a hidden page may not finish the animation
}
/** New content in a place that stays on screen (other numbers, another list): it fades and rises in. */
function flashIn(els, delay = 0) {
    if (reducedMotion()) return;
    els.filter(Boolean).slice(0, 12).forEach((el, i) => el.animate(
        [{opacity: 0, transform: 'translateY(6px)'}, {opacity: 1, transform: 'none'}],
        {duration: 240, delay: delay + i * 30, easing: EASE_OUT, fill: 'backwards'}));
}

/* ---------- Views ---------- */
function render() {
    $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === state.tab));
    if (state.tab !== 'transactions' && state.sel.on) setSelecting0();
    if (state.tab !== 'home') homeEditing = false;
    $('.main').dataset.tab = state.tab; // on a wide screen only the home uses the whole width
    $('#fab').hidden = state.tab === 'more' || state.tab === 'goals' || state.sel.on;
    paintBell();
    paintProfileButton();
    paintAccountButton();
    // The month only matters where data is grouped by month; the account filter only where lists and totals use it.
    const monthScreen = ['home', 'transactions', 'budgets'].includes(state.tab) || (state.tab === 'more' && state.sub === 'recurring');
    const accountScreen = state.tab === 'home' || state.tab === 'transactions';
    $('.month-switch').hidden = !monthScreen;
    $('#account-btn').hidden = !accountScreen;
    ({home: renderHome, transactions: renderTransactions, budgets: renderBudgets, goals: renderGoals, more: renderMore})[state.tab]();
    playEnter([state.tab, state.sub, monthScreen ? state.month : '', state.accountFilter, state.currencyFilter].join('|'));
    syncBackLayers();
}

function avatar(icon, color, extra = '') {
    return `<span class="avatar" style="background:${esc(color || '#9E9E9E')}33;${extra}">${ico(icon || 'package')}</span>`;
}

/**
 * What the recurring payments still have to pay or receive in the month on screen: the pending occurrences that exist and,
 * from the current month on, the ones the rules will create (they do not exist yet, so they cannot be paid). Each one has a
 * `key` to find it again (the id, or "p", the rule's id and the month when it is only a projection).
 */
function recurringDue() {
    const inScope = id => (state.accountFilter ? id === state.accountFilter : state.currencyFilter ? currencyOfAccount(id) === state.currencyFilter : true);
    const paused = new Set((state.rules || []).filter(r => !r.active).map(r => r.id));
    const items = state.occurrences.filter(o => o.status === 'PENDING' && !paused.has(o.recurringId) && inScope(o.accountId)).map(o => ({...o, key: String(o.id)}));
    if (state.month >= todayIso().slice(0, 7)) {
        const [y, m] = state.month.split('-').map(Number);
        const have = new Set(state.occurrences.map(o => o.recurringId));
        (state.rules || []).filter(r => r.active && !have.has(r.id) && r.startMonth <= state.month && ruleHits(r, state.month) && (!r.endMonth || r.endMonth >= state.month) && inScope(r.accountId))
            .forEach(r => items.push({
                id: null, projected: true, key: `p${r.id}-${state.month}`, recurringId: r.id, name: r.name, type: r.type, status: 'PENDING',
                amount: r.variableAmount ? null : r.amount, variableAmount: r.variableAmount,
                dueDate: `${state.month}-${String(Math.min(r.dayOfMonth, new Date(y, m, 0).getDate())).padStart(2, '0')}`,
                accountId: r.accountId, accountName: r.accountName, paymentMethodId: r.paymentMethodId, paymentMethodName: r.paymentMethodName,
                categoryId: r.categoryId, categoryName: r.categoryName, categoryIcon: r.categoryIcon, categoryColor: r.categoryColor
            }));
    }
    return items;
}
/** A pending recurring payment shaped like an entry, so it is listed (and sorted) together with the others. */
function occAsTx(o) {
    return {
        occKey: o.key, occId: o.id, recurringId: o.recurringId, projected: !!o.projected, name: o.name, date: o.dueDate, type: o.type, status: 'PENDING', amount: o.amount ?? 0, amountUnknown: o.amount == null,
        accountId: o.accountId, accountName: o.accountName, paymentMethodId: o.paymentMethodId, paymentMethodName: o.paymentMethodName,
        categoryId: o.categoryId ?? null, categoryName: o.categoryName ?? null, categoryIcon: o.categoryIcon, categoryColor: o.categoryColor, tags: []
    };
}

function txRow(t) {
    const income = t.type === 'INCOME';
    const pending = t.status === 'PENDING';
    const late = pending && t.date < todayIso();
    const flag = pending ? `<span class="tag ${late ? 'late' : 'wait'}">${late ? 'Vencida' : income ? 'A receber' : 'A pagar'}</span>` : '';
    const recurring = t.occKey ? `<span class="tag recur">${ico('repeat')} Recorrente</span>` : '';
    const parcel = t.installmentTotal ? `<span class="tag">${t.installmentNumber}/${t.installmentTotal}</span>` : '';
    const clip = state.attachCounts[t.id] ? `<span class="tag" title="Tem comprovante">${ico('paperclip')}</span>` : '';
    const tags = recurring + parcel + clip + (t.tags || []).map(x => `<span class="tag">#${esc(x)}</span>`).join('');
    const picked = state.sel.on && state.sel.items.has(selKey(t));
    return `<button class="row ${pending ? 'is-pending' : ''} ${picked ? 'picked' : ''}" ${t.occKey ? `data-occ="${esc(t.occKey)}"` : `data-id="${t.id}"`}>
        ${state.sel.on ? `<span class="sel-box ${picked ? 'on' : ''}">${picked ? ico('check') : ''}</span>` : ''}
        ${avatar(t.categoryIcon, t.categoryColor)}
        <span class="grow"><span class="title">${esc(t.name)}</span>
        <span class="small muted">${esc(t.adjustment ? 'Correção de saldo' : txCategoryLabel(t))} · ${esc(t.accountName || '')}${t.paymentMethodName ? ' · ' + esc(t.paymentMethodName) : ''}<span class="tags">${flag}${tags}</span></span></span>
        <span class="amount ${income ? 'income' : 'expense'}">${t.amountUnknown ? 'a informar' : `${income ? '+' : '−'} ${moneyOf(t.accountId, t.amount)}`}</span>
    </button>`;
}

function transferRow(t) {
    return `<button class="row" data-transfer="${t.id}">
        <span class="avatar" style="background:var(--surface-2)">${ico('transfer')}</span>
        <span class="grow"><span class="title">${esc(t.description || 'Transferência')}</span>
        <span class="small muted">${esc(t.fromAccountName)} → ${esc(t.toAccountName)}</span></span>
        <span class="amount transfer">${money(t.amount, currencyOfAccount(t.fromAccountId))}${t.toAmount != null ? ` → ${money(t.toAmount, currencyOfAccount(t.toAccountId))}` : ''}</span>
    </button>`;
}

/** How an entry is kept in the selection: its id, or "occ:" and the key of a pending recurring payment. */
const selKey = t => (t.occKey ? 'occ:' + t.occKey : t.id);
/** The pending recurring payments of the list on screen: the ones of the period, or of the month. */
const listedDue = () => (state.tab === 'transactions' ? (rangeActive() ? state.rangeDue : recurringDue())
    : state.tab === 'home' ? [...state.lateDue, ...recurringDue()] : recurringDue());
/** A pending recurring payment on screen, shaped like an entry. */
const findOccTx = key => listedDue().map(occAsTx).find(t => t.occKey === key);

const findTx = id => state.transactions.find(t => String(t.id) === String(id))
    || state.pendingAll.find(t => String(t.id) === String(id))
    || (state.rangeTx || []).find(t => String(t.id) === String(id));

function bindTxRows(root) {
    $$('.row[data-id]', root).forEach(r => r.onclick = () => {
        const tx = findTx(r.dataset.id);
        if (!tx) return;
        if (state.sel.on) toggleSelect(tx); else openTransactionSheet(tx);
    });
    bindDueRows(root);
    $$('.row[data-transfer]', root).forEach(r => r.onclick = () => {
        if (state.sel.on) return toast('Transferências não entram na seleção.');
        const transfer = state.transfers.find(t => String(t.id) === r.dataset.transfer);
        if (transfer) openTransactionSheet(transfer);
    });
}

/** Groups the per-category totals by top-level category (subcategories are folded into their parent). */
function rootGroups(categories, total) {
    const groups = new Map();
    categories.filter(c => Number(c.total) > 0).forEach(c => {
        const cat = c.categoryId ? catById(c.categoryId) : null;
        const root = cat && cat.parentId ? catById(cat.parentId) : cat;
        const key = root ? root.id : 'none';
        if (!groups.has(key)) {
            groups.set(key, {id: root ? root.id : null, name: root ? root.name : 'Sem categoria', icon: root ? root.icon : 'package',
                color: root ? root.color : '#9E9E9E', total: 0, children: []});
        }
        const group = groups.get(key);
        group.total += Number(c.total);
        if (cat && cat.parentId) group.children.push({name: cat.name, total: Number(c.total)});
    });
    return [...groups.values()].sort((a, b) => b.total - a.total)
        .map(g => ({...g, percent: total > 0 ? (g.total / total) * 100 : 0}));
}

function donut(groups, total) {
    let offset = 25;
    const slices = groups.map(c => {
        const pct = total > 0 ? (c.total / total) * 100 : 0;
        const el = `<circle cx="21" cy="21" r="15.9155" stroke="${esc(accentFor(c.color))}" stroke-dasharray="${pct.toFixed(2)} ${(100 - pct).toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>`;
        offset -= pct;
        return el;
    }).join('');
    return `<svg class="donut" viewBox="0 0 42 42" role="img" aria-label="Gastos por categoria">
        <circle class="track" cx="21" cy="21" r="15.9155"/>${slices}
        <text x="21" y="20" font-size="2.6" opacity=".6">Gastos</text>
        <text x="21" y="24.6" font-size="3.4" font-weight="800">${esc(money(total))}</text>
    </svg>`;
}

/** The big number on the home screen: what is in the accounts right now (or in the chosen account), not the month's result. */
function homeTotal() {
    const picked = state.accountFilter ? accountById(state.accountFilter) : null;
    if (picked) {
        // the parts of this account marked as saved money (its piggy banks) show small below, not added to the balance
        const parts = state.accounts.filter(a => a.parentId === picked.id && a.saved && !a.archived);
        const saved = parts.reduce((sum, a) => sum + Number(a.balance), 0);
        return {label: `Saldo de ${esc(picked.name)}`, value: Number(picked.balance), sub: parts.length ? `Guardado: ${esc(money(saved, picked.currency))}` : '', others: '', currency: picked.currency, color: normalizeHex(picked.color)};
    }
    // the big number is what is available in the currency being viewed (the main one, or the one chosen); what is saved
    // inside accounts (piggy banks, investments) shows small below, and so does each other currency
    const view = state.currencyFilter || currencyCode();
    const active = activeAccounts();
    const sums = accountTotalsByCurrency(active);
    const mine = sums.get(view) || {available: 0, saved: 0, hasSaved: false};
    const others = [...sums.entries()].filter(([code]) => code !== view)
        .map(([code, t]) => `${esc(money(t.available, code))}${t.hasSaved ? ` (guardado ${esc(money(t.saved, code))})` : ''}`).join(' · ');
    return {label: state.currencyFilter ? `Saldo em ${esc(view)}` : 'Saldo total', value: mine.available, currency: view,
        sub: mine.hasSaved ? `Guardado: ${esc(money(mine.saved, view))}` : '', others: others ? `Outras moedas: ${others}` : '', color: ''};
}

/* ---------- Home layout (wide screens): columns, order and double-width blocks, chosen by the person and kept on this device ---------- */
const HOME_WIDGETS = ['welcome', 'balance', 'upcoming', 'due', 'categories', 'trend'];
const HOME_LAYOUT_KEY = 'desktopHomeLayout';
let homeLayoutMedia, homeWideMedia, homeResize;
const HOME_GAP = 20; // px between two blocks, one above the other
let homeEditing = false; // outlives a repaint (another month, new data); leaving the home screen ends it

function readHomeLayout() {
    let saved;
    try { saved = JSON.parse(safeStorage.get(HOME_LAYOUT_KEY)); } catch (error) { saved = null; }
    const known = values => Array.isArray(values) ? [...new Set(values.filter(id => HOME_WIDGETS.includes(id)))] : [];
    const order = known(saved?.order);
    return {columns: [1, 2, 3].includes(saved?.columns) ? saved.columns : 2,
        order: [...order, ...HOME_WIDGETS.filter(id => !order.includes(id))], wide: known(saved?.wide)};
}

function homeWidget(id, title, content) {
    if (!content) return '';
    return `<section class="stack home-widget" data-widget="${id}">
        <div class="home-widget-tools">
            <span class="home-grip" draggable="true" title="Arrastar bloco" aria-hidden="true">${ico('grip')}</span>
            <strong>${title}</strong>
            <button type="button" data-step="-1" title="Mover para antes" aria-label="Mover para antes">${ico('chevron-left')}</button>
            <button type="button" data-step="1" title="Mover para depois" aria-label="Mover para depois">${ico('chevron-right')}</button>
            <button type="button" data-span title="Largura dupla" aria-label="Largura dupla" aria-pressed="false">${ico('columns')}</button>
        </div>${content}</section>`;
}

function bindHomeLayout(root) {
    const grid = $('.home-grid', root), toolbar = $('.home-layout', root);
    const toggle = $('[data-layout-edit]', toolbar);
    const widgets = new Map($$('[data-widget]', grid).map(widget => [widget.dataset.widget, widget]));
    const media = homeLayoutMedia ??= matchMedia('(min-width: 900px)');
    const wideMedia = homeWideMedia ??= matchMedia('(min-width: 1200px)');
    let layout = readHomeLayout(), dragged, highlighted;
    // Each block takes as many 1px rows as it is tall, so a short one leaves no hole below it; the columns are given in
    // reading order, so a block that grows ("Ver itens") never sends another one to a different column.
    const fit = widget => { widget.style.gridRowEnd = `span ${Math.ceil(widget.offsetHeight) + HOME_GAP}`; };
    const place = (order, columns) => {
        let column = 0;
        order.forEach(id => {
            const widget = widgets.get(id), span = columns > 1 && layout.wide.includes(id) ? 2 : 1;
            if (column + span > columns) column = 0;
            widget.style.gridColumn = `${column + 1} / span ${span}`;
            column = (column + span) % columns;
            fit(widget);
        });
    };
    const apply = () => {
        const order = (media.matches ? layout.order : HOME_WIDGETS).filter(id => widgets.has(id));
        const columns = wideMedia.matches ? layout.columns : Math.min(layout.columns, 2);
        const focused = document.activeElement;
        order.forEach((id, index) => {
            const widget = widgets.get(id);
            if (grid.children[index] !== widget) grid.insertBefore(widget, grid.children[index]);
            $('[data-span]', widget).setAttribute('aria-pressed', layout.wide.includes(id));
            $('[data-span]', widget).disabled = columns === 1;
            $('[data-step="-1"]', widget).disabled = index === 0;
            $('[data-step="1"]', widget).disabled = index === order.length - 1;
        });
        grid.dataset.columns = columns;
        root.classList.toggle('home-layout-editing', homeEditing && media.matches);
        toggle.setAttribute('aria-expanded', homeEditing && media.matches);
        toggle.innerHTML = `${ico(homeEditing ? 'check' : 'settings')}<span>${homeEditing ? 'Concluir edição' : 'Personalizar painel'}</span>`;
        place(order, columns);
        if (grid.contains(focused) && document.activeElement !== focused) {
            const target = focused.disabled ? $('button:not(:disabled)', focused.closest('.home-widget-tools')) : focused;
            target?.focus({preventScroll: true});
        }
        $$('[data-columns]', toolbar).forEach(button => {
            const count = Number(button.dataset.columns);
            button.disabled = count === 3 && !wideMedia.matches;
            button.setAttribute('aria-pressed', count === columns);
        });
    };
    const save = () => { safeStorage.set(HOME_LAYOUT_KEY, JSON.stringify(layout)); apply(); };
    const move = (from, to) => {
        if (!to || from === to) return;
        const index = layout.order.indexOf(to);
        layout.order.splice(layout.order.indexOf(from), 1);
        layout.order.splice(index, 0, from);
        save();
    };
    const clearDrag = () => {
        highlighted?.classList.remove('home-drop-target');
        highlighted = dragged = null;
    };
    toggle.onclick = () => { homeEditing = !homeEditing; apply(); };
    $$('[data-columns]', toolbar).forEach(button => button.onclick = () => { layout.columns = Number(button.dataset.columns); save(); });
    $('[data-layout-reset]', toolbar).onclick = () => {
        layout = {columns: 2, order: [...HOME_WIDGETS], wide: []};
        save();
    };
    grid.onclick = event => {
        const button = event.target.closest('button[data-step], button[data-span]');
        if (!homeEditing || !button) return;
        const widget = button.closest('[data-widget]'), id = widget.dataset.widget;
        if (button.hasAttribute('data-span')) {
            layout.wide = layout.wide.includes(id) ? layout.wide.filter(key => key !== id) : [...layout.wide, id];
            save();
        } else {
            const neighbor = Number(button.dataset.step) < 0 ? widget.previousElementSibling : widget.nextElementSibling;
            move(id, neighbor?.dataset.widget);
        }
    };
    grid.ondragstart = event => {
        const handle = event.target.closest('.home-grip');
        if (!homeEditing || !handle) return;
        dragged = handle.closest('[data-widget]');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', dragged.dataset.widget);
        event.dataTransfer.setDragImage(dragged, 20, 20); // the whole block follows the pointer, not just the handle
    };
    grid.ondragover = event => {
        if (!dragged) return;
        const target = event.target.closest('[data-widget]');
        if (target !== highlighted) highlighted?.classList.remove('home-drop-target');
        highlighted = target;
        if (!target || target === dragged) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        target.classList.add('home-drop-target');
    };
    grid.ondragleave = event => {
        if (!grid.contains(event.relatedTarget)) highlighted?.classList.remove('home-drop-target');
    };
    grid.ondrop = event => {
        if (!dragged) return;
        event.preventDefault();
        move(dragged.dataset.widget, event.target.closest('[data-widget]')?.dataset.widget);
        clearDrag();
    };
    grid.ondragend = clearDrag;
    media.onchange = wideMedia.onchange = () => { if (grid.isConnected) apply(); };
    homeResize?.disconnect();
    homeResize = new ResizeObserver(entries => entries.forEach(entry => fit(entry.target)));
    widgets.forEach(widget => homeResize.observe(widget));
    apply();
}

function renderHome() {
    const s = state.summary;
    const total = homeTotal();
    const spent = Number(s.expense);
    const groups = rootGroups(s.categories, spent);
    const maxTrend = Math.max(1, ...s.trend.flatMap(t => [Number(t.income), Number(t.expense)]));
    const hasForecast = Number(s.pendingExpense) > 0 || Number(s.pendingIncome) > 0;
    // What is still to pay / to receive this month: it gives the profit expected for the month and, for the current month,
    // the total that will be left in the accounts once it is all settled.
    const pending = `<span>(${Number(s.pendingExpense) > 0 ? `a pagar ${money(s.pendingExpense)}` : ''}${Number(s.pendingExpense) > 0 && Number(s.pendingIncome) > 0 ? ' · ' : ''}${Number(s.pendingIncome) > 0 ? `a receber ${money(s.pendingIncome)}` : ''})</span>`;
    const thisMonth = state.month === todayIso().slice(0, 7);
    const leftTotal = total.value + Number(s.pendingIncome) - Number(s.pendingExpense);
    const forecast = hasForecast
        ? `${thisMonth ? `<div class="hero-note forecast">Previsto no fim do mês: <strong>${money(leftTotal)}</strong> ${pending}</div>` : ''}
        <div class="hero-note forecast">Lucro previsto do mês: <strong>${money(s.projectedBalance)}</strong> ${thisMonth ? '' : pending}</div>`
        : '';

    $('#view').innerHTML = `<div class="home-layout">
        <div class="home-layout-options" role="group" aria-label="Colunas do painel">
            <button type="button" data-columns="1" aria-label="1 coluna">1</button>
            <button type="button" data-columns="2" aria-label="2 colunas">2</button>
            <button type="button" data-columns="3" aria-label="3 colunas">3</button>
        </div>
        <button type="button" data-layout-reset title="Restaurar layout" aria-label="Restaurar layout">${ico('reset')}</button>
        <button type="button" data-layout-edit aria-expanded="false"></button>
    </div><div class="home-grid">
        ${homeWidget('welcome', 'Bem-vindo ao Pocketful', welcomeCard())}
        ${homeWidget('balance', 'Saldo total', `<div class="card hero" ${total.color ? `style="--primary:${total.color};--on-primary:${readableOn(total.color)}"` : ''}>
            <div class="label">${total.label}</div>
            <div class="balance ${total.sub || total.others ? 'has-sub' : ''}">${money(total.value, total.currency)}</div>
            ${total.sub ? `<div class="hero-sub" ${total.others ? 'style="margin-bottom:2px"' : ''}>${total.sub}</div>` : ''}
            ${total.others ? `<div class="hero-sub">${total.others}</div>` : ''}
            <div class="hero-row">
                <div class="hero-pill"><div class="label">${ico('arrow-up')} Receitas</div><div class="v">${money(s.income)}</div></div>
                <div class="hero-pill"><div class="label">${ico('arrow-down')} Despesas</div><div class="v">${money(s.expense)}</div></div>
                <div class="hero-pill wide" title="Receitas pagas menos despesas pagas no mês."><div class="label">Resultado do mês</div><div class="v">${Number(s.balance) > 0 ? '+ ' : Number(s.balance) < 0 ? '− ' : ''}${money(Math.abs(Number(s.balance)))}</div></div>
                ${Number(s.adjustment) ? `<div class="hero-pill wide" title="Correção de saldo: a diferença entre o saldo do app e o saldo real, anotada à parte (não é receita nem despesa)"><div class="label">${ico('pencil')} Correções</div><div class="v">${Number(s.adjustment) > 0 ? '+ ' : '− '}${money(Math.abs(Number(s.adjustment)))}</div></div>` : ''}
            </div>
            ${forecast}
        </div>`)}
        ${homeWidget('upcoming', 'Por vir', '<div id="upcoming-box"></div>')}
        ${homeWidget('due', 'A pagar e a receber', dueSection())}
        ${homeWidget('categories', 'Por categoria', `<h2 class="section-title">Por categoria</h2>
        <div class="card">${groups.length ? `<div class="donut-wrap">${donut(groups, spent)}
            <div class="legend">${categoryLegend(groups)}</div></div>`
            : `<div class="empty"><div class="big">${ico('leaf')}</div>Nenhuma despesa neste mês.</div>`}</div>`)}
        ${homeWidget('trend', 'Últimos 6 meses', `<h2 class="section-title">Últimos 6 meses</h2>
        <div class="card"><div class="trend">${s.trend.map(t => `<div class="trend-col ${t.month === state.month ? 'current' : ''}">
            <div class="trend-bars" title="${esc(monthLabel(t.month))}: receitas ${esc(money(t.income))}, despesas ${esc(money(t.expense))}">
                <i class="inc" style="height:${(Number(t.income) / maxTrend) * 100}%"></i>
                <i class="exp" style="height:${(Number(t.expense) / maxTrend) * 100}%"></i></div>
            <span class="m">${esc(shortMonth(t.month))}</span></div>`).join('')}</div>
            <div class="small muted" style="margin-top:8px"><span class="income">●</span> Receitas &nbsp; <span class="expense">●</span> Despesas</div></div>`)}
    </div>`;
    bindHomeLayout($('#view'));
    countUp($('.hero .balance'), total.value, total.currency);
    bindTxRows($('#view'));
    bindDueRows($('#view'));
    bindCategoryLinks($('#view'));
    bindWelcome($('#view'));
    paintUpcoming();
    loadUpcoming();
}

/** Category filter value for the entries that have no category (the API reads 0 the same way). */
const NO_CATEGORY = '0';

/** The "Por categoria" legend. Each category, "Sem categoria" included, opens its entries when tapped (U6). */
function categoryLegend(groups) {
    return groups.map(c => {
        const row = `<span class="dot" style="background:${esc(accentFor(c.color))}"></span>
                <span class="grow">${ico(c.icon)} ${esc(c.name)}</span>
                <span class="small muted">${c.percent.toFixed(0)}%</span>
                <strong>${money(c.total)}</strong>`;
        const head = `<button type="button" class="legend-row legend-link" data-root="${c.id ?? NO_CATEGORY}" ${c.id ? `data-hold="category:${c.id}"` : ''} title="Ver os lançamentos desta categoria">${row}</button>`;
        return head + c.children.map(k => `<div class="legend-row sub"><span class="grow">↳ ${esc(k.name)}</span><span class="small muted">${money(k.total)}</span></div>`).join('');
    }).join('');
}

function bindCategoryLinks(root) {
    $$('[data-root]', root).forEach(b => b.onclick = () => {
        // a category is already only for expenses or only for income; "Sem categoria" has both, and the legend counts expenses
        Object.assign(state.filter, {categoryId: b.dataset.root, type: b.dataset.root === NO_CATEGORY ? 'EXPENSE' : '', from: '', to: '', all: false, open: false});
        state.rangeTx = null;
        goTo('transactions');
    });
}

/* ---------- First run (U9) ---------- */
/** An app with no entries yet (and not dismissed) shows the steps to get started. */
function isFirstRun() {
    return !safeStorage.get('welcomeDone') && !state.transactions.length && !state.pendingAll.length
        && state.summary.trend.every(t => Number(t.income) === 0 && Number(t.expense) === 0);
}
function welcomeCard() {
    if (!isFirstRun()) return '';
    const step = (key, icon, title, detail) => `<button class="row" data-welcome="${key}"><span class="avatar" style="background:var(--surface-2)">${ico(icon)}</span>
        <span class="grow"><span class="title">${esc(title)}</span><span class="small muted">${esc(detail)}</span></span><span class="muted">${ico('chevron-right')}</span></button>`;
    return `<div class="card welcome">
        <h2>Bem-vindo ao Pocketful</h2>
        <p class="small muted">Em quatro passos você organiza tudo. Pode fazer na ordem que quiser.</p>
        <div class="list">
            ${step('categories', 'tag', 'Revise as categorias', 'Já vêm algumas prontas; ajuste como quiser.')}
            ${step('accounts', 'bank', 'Crie suas contas', 'Banco, carteira ou cartão. O saldo de cada uma é calculado.')}
            ${step('budgets', 'target', 'Defina um orçamento', 'Quanto pode gastar por categoria em cada mês.')}
            ${step('add', 'plus', 'Adicione um lançamento', 'Ou importe um extrato ou planilha em Mais → Importar.')}
        </div>
        <div class="form-actions"><button class="btn" id="welcome-hide">Entendi, esconder</button></div>
    </div>`;
}
function bindWelcome(root) {
    $$('[data-welcome]', root).forEach(b => b.onclick = () => {
        const step = b.dataset.welcome;
        if (step === 'add') openTransactionSheet(null);
        else if (step === 'budgets') goTo('budgets');
        else goTo('more', step);
    });
    const hide = $('#welcome-hide', root);
    if (hide) hide.onclick = () => { safeStorage.set('welcomeDone', '1'); render(); };
}

/** Opens a main tab (or a page inside "Mais") and starts it at the top. */
function goTo(tab, sub = null) {
    state.tab = tab;
    state.sub = sub;
    safeStorage.set('tab', tab);
    render();
    window.scrollTo({top: 0});
}

const FILTERS = [['', 'Todos'], ['EXPENSE', 'Despesas'], ['INCOME', 'Receitas'], ['TRANSFER', 'Transferências'], ['PENDING', 'A pagar']];
const SORTS = [['date,desc', 'Data: mais recentes'], ['date,asc', 'Data: mais antigas'], ['amount,desc', 'Maior valor'],
    ['amount,asc', 'Menor valor'], ['name,asc', 'Nome (A–Z)']];

const rangeActive = () => !!(state.filter.from || state.filter.to || state.filter.all);
/** How many of the extra filters (category, payment method, values, period, order) are in use. */
function extraFilterCount() {
    const f = state.filter;
    return [f.categoryId, f.methodId, f.min, f.max, f.from || f.to, f.sort !== 'date,desc'].filter(Boolean).length;
}

/** Rows per page of the period and all-months list; "Carregar mais" asks for the next page. */
const RANGE_PAGE = 50;
let rangeRequest = 0;

/**
 * Until when the period list shows recurring payments still to come. They repeat with no end, so without a final date they go
 * as far as the last entry still to be paid, at least to the end of next month and at most a year ahead.
 */
function rangeDueEnd(from, to, today, pending) {
    const furthest = addMonthsIso(today, 36); // the forecast goes no further than this
    const latest = (a, b) => (a > b ? a : b), earliest = (a, b) => (a < b ? a : b);
    if (to) return earliest(latest(to, today), furthest);
    const nextMonth = dayInMonth(shiftMonth(today.slice(0, 7), 1), 31);
    const last = pending.reduce((max, t) => latest(max, t.date), nextMonth);
    const end = earliest(last, addMonthsIso(today, 12));
    return earliest(from ? latest(end, addMonthsIso(from, 1)) : end, furthest);
}

/** The recurring payments still to be paid in the period of the list. */
function loadRangeDue() {
    const {from, to} = state.filter;
    return fetchDue(from, to, rangeDueEnd(from, to, todayIso(), state.pendingAll));
}

/**
 * The recurring payments still to be paid (overdue or to come) between two dates (either may be empty), shaped like the
 * ones of recurringDue. `until`: how far the forecast is asked for (today or later).
 */
async function fetchDue(from, to, until) {
    const params = {to: until};
    // the forecast is of one currency at a time
    const currencies = state.currencyFilter ? [state.currencyFilter] : [...new Set(state.accounts.map(a => a.currency))];
    const forecasts = state.accountFilter
        ? [await api(`/api/upcoming?${new URLSearchParams({...params, accountId: state.accountFilter})}`)]
        : await Promise.all(currencies.map(currency => api(`/api/upcoming?${new URLSearchParams({...params, currency})}`)));
    const rules = new Map((state.rules || []).map(r => [r.id, r]));
    return forecasts.flatMap(u => u.items.filter(i => i.kind === 'OCCURRENCE' && rules.has(i.recurringId)
        && currencyOfAccount(rules.get(i.recurringId).accountId) === u.currency
        && (!from || i.date >= from) && (!to || i.date <= to)).map(i => {
        const r = rules.get(i.recurringId), cat = catById(i.categoryId); // this month may have its own account, method or category
        return {
            id: i.id, projected: i.id == null, key: i.id == null ? `p${r.id}-${i.date.slice(0, 7)}` : String(i.id), recurringId: r.id,
            name: i.name, type: i.type, status: 'PENDING', amount: i.amount, variableAmount: r.variableAmount, dueDate: i.date,
            accountId: i.accountId, accountName: i.accountName, paymentMethodId: i.paymentMethodId,
            paymentMethodName: state.methods.find(m => m.id === i.paymentMethodId)?.name ?? null,
            categoryId: i.categoryId, categoryName: cat?.name ?? null, categoryIcon: cat?.icon ?? null, categoryColor: cat?.color ?? null
        };
    }));
}

/**
 * The period and all-months list is filtered by the server, a page at a time, so it never loads every transaction.
 * The client still applies the same filters to what came back, which keeps the list right while the filters change.
 */
async function loadRange(more = false) {
    const f = state.filter;
    if (f.type === 'TRANSFER') { // transfers are not part of the period list
        state.rangeTx = [];
        state.rangeDue = [];
        state.rangeMore = false;
        return;
    }
    const request = ++rangeRequest;
    const page = more ? state.rangePage + 1 : 0;
    const params = new URLSearchParams({page, size: RANGE_PAGE, sort: f.sort});
    if (f.from) params.set('from', f.from);
    if (f.to) params.set('to', f.to);
    if (state.accountFilter) params.set('accountId', state.accountFilter);
    if (f.type === 'PENDING') params.set('status', 'PENDING');
    else if (f.type) params.set('type', f.type);
    if (f.q.trim()) params.set('q', f.q.trim());
    if (f.categoryId) params.set('categoryId', f.categoryId);
    if (f.methodId) params.set('paymentMethodId', f.methodId);
    const min = f.min ? parseAmount(f.min) : NaN, max = f.max ? parseAmount(f.max) : NaN;
    if (Number.isFinite(min)) params.set('minAmount', min.toFixed(2));
    if (Number.isFinite(max)) params.set('maxAmount', max.toFixed(2));
    const [rows, due] = await Promise.all([api(`/expenses?${params}`), more ? state.rangeDue : loadRangeDue()]);
    if (request !== rangeRequest) return; // a newer filter is already on its way
    // "all accounts in a currency" is applied here: when a page has none of them, the next one is asked for
    const mine = !state.accountFilter && state.currencyFilter ? rows.filter(t => currencyOfAccount(t.accountId) === state.currencyFilter) : rows;
    state.rangeTx = more ? [...(state.rangeTx || []), ...mine] : mine;
    state.rangeDue = due;
    state.rangePage = page;
    state.rangeMore = rows.length === RANGE_PAGE;
    if (state.rangeMore && !mine.length) await loadRange(true);
}

let listTimer = null;
/**
 * A filter the server applies (search, values, category, order…) reloads the period list. While typing, it waits a
 * moment first, so each pause makes one request instead of one per letter.
 */
function soonRefresh() {
    clearTimeout(listTimer);
    listTimer = setTimeout(() => { state.rangeTx = null; paintTransactions(); }, rangeActive() ? 300 : 0);
}

function renderTransactions() {
    const f = state.filter;
    const count = extraFilterCount();
    $('#view').innerHTML = `<div class="stack">
        <input class="search" id="q" type="search" placeholder="Buscar por nome, categoria, conta, forma de pagamento ou #tag" value="${esc(f.q)}">
        <div class="chips">
            ${FILTERS.map(([v, l]) => `<button class="chip ${f.type === v ? 'active' : ''}" data-type="${v}">${l}</button>`).join('')}
            <button class="chip ${f.open || count ? 'active' : ''}" id="more-filters">${ico('sliders')} Filtros${count ? ` (${count})` : ''}</button>
        </div>
        <div class="chips">
            <button class="chip ${f.all ? 'active' : ''}" id="all-months" title="Buscar em todos os meses">${ico('search')} Todos os meses</button>
            <button class="chip ${state.sel.on ? 'active' : ''}" id="select-mode">${ico('check')} Selecionar</button>
            <button class="chip" id="report-btn">${ico('download')} Relatório</button>
        </div>
        ${f.open ? `<div class="card filters">
            <div class="grid2">
                <div class="field"><label for="fl-cat">Categoria</label><select id="fl-cat"><option value="">Todas</option><option value="${NO_CATEGORY}" ${f.categoryId === NO_CATEGORY ? 'selected' : ''}>Sem categoria</option>${orderedCategories().map(c =>
                    `<option value="${c.id}" ${String(c.id) === String(f.categoryId) ? 'selected' : ''}>${esc(catOptionLabel(c))}</option>`).join('')}</select></div>
                <div class="field"><label for="fl-method">Forma de pagamento</label><select id="fl-method"><option value="">Todas</option>${state.methods.map(m =>
                    `<option value="${m.id}" ${String(m.id) === String(f.methodId) ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></div>
            </div>
            <div class="grid2">
                <div class="field"><label for="fl-min">Valor mínimo</label><input id="fl-min" inputmode="numeric" placeholder="0,00" autocomplete="off" value="${esc(f.min)}"></div>
                <div class="field"><label for="fl-max">Valor máximo</label><input id="fl-max" inputmode="numeric" placeholder="sem limite" autocomplete="off" value="${esc(f.max)}"></div>
            </div>
            <div class="grid2">${dateField('fl-from', f.from, 'Período: de', true)}${dateField('fl-to', f.to, 'até', true)}</div>
            <div class="field"><label for="fl-sort">Ordenar por</label><select id="fl-sort">${SORTS.map(([v, l]) =>
                `<option value="${v}" ${v === f.sort ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
            <p class="small muted" id="range-note">${rangeActive() ? 'Com período, a lista ignora o mês e oculta transferências.' : 'Sem período, a lista mostra o mês do topo.'}</p>
            <button class="btn block" id="clear-filters" ${count ? '' : 'hidden'}>Limpar filtros</button>
        </div>` : ''}
        <div id="tx-list"></div>
        ${state.sel.on ? '<div id="sel-bar" class="sel-bar"></div>' : ''}
    </div>`;
    $('#q').oninput = e => { f.q = e.target.value; soonRefresh(); };
    $$('.chip[data-type]').forEach(c => c.onclick = () => {
        f.type = c.dataset.type; state.rangeTx = null; renderTransactions();
        flashIn([...$$('#tx-list > *, #tx-list .list > *')]);
    });
    $('#more-filters').onclick = () => {
        if (f.open) { collapseOut($('.filters'), () => { f.open = false; renderTransactions(); }); return; }
        f.open = true;
        renderTransactions();
        expandIn($('.filters'));
    };
    $('#all-months').onclick = () => { f.all = !f.all; state.rangeTx = null; renderTransactions(); };
    $('#select-mode').onclick = () => setSelecting(!state.sel.on);
    $('#report-btn').onclick = openReportSheet;
    paintSelBar();
    if (f.open) {
        const refresh = () => soonRefresh();
        $('#fl-cat').onchange = e => { f.categoryId = e.target.value; refresh(); };
        $('#fl-method').onchange = e => { f.methodId = e.target.value; refresh(); };
        bindAmountInput($('#fl-min'));
        bindAmountInput($('#fl-max'));
        $('#fl-min').oninput = e => { f.min = e.target.value; refresh(); };
        $('#fl-max').oninput = e => { f.max = e.target.value; refresh(); };
        $('#fl-sort').onchange = e => { f.sort = e.target.value; refresh(); };
        const view = $('#view');
        ['from', 'to'].forEach(key => {
            const read = bindDate(view, `fl-${key}`);
            const input = $(`#fl-${key}`);
            const apply = async () => {
                const typed = input.value.trim();
                if (typed && !read()) return; // still typing
                f[key] = typed ? read() : '';
                state.rangeTx = null;
                await paintTransactions();
            };
            input.addEventListener('input', apply);
            const quick = $(`.date-quick[data-for="fl-${key}"]`, view);
            if (quick) quick.addEventListener('click', apply);
        });
        const clear = $('#clear-filters');
        if (clear) clear.onclick = () => {
            Object.assign(f, {categoryId: '', methodId: '', min: '', max: '', from: '', to: '', sort: 'date,desc'});
            state.rangeTx = null;
            renderTransactions();
        };
    }
    paintTransactions();
}

/** Keeps the filter button label, the explanation and the "clear" button in step with the filters in use. */
function refreshFilterChrome() {
    const count = extraFilterCount();
    const button = $('#more-filters');
    if (button) button.innerHTML = `${ico('sliders')} Filtros${count ? ` (${count})` : ''}`;
    if (button) button.classList.toggle('active', state.filter.open || count > 0);
    const clear = $('#clear-filters');
    if (clear) clear.hidden = count === 0;
    const note = $('#range-note');
    if (note) note.textContent = rangeActive() ? 'Com período ou busca, a lista ignora o mês e oculta transferências.' : 'Sem período, a lista mostra o mês do topo.';
}

/** Income, expenses and balance of the entries on screen (U5). Only paid entries count: pending ones and transfers do not. */
function totalsStrip(items) {
    if (!items.some(it => it.tx)) return '';
    let income = 0, expense = 0, adjustment = 0;
    const view = viewCurrency();
    const inView = it => currencyOfAccount(it.tx.accountId) === view;
    const mixed = items.some(it => it.tx && !inView(it));
    items.forEach(it => {
        if (!it.tx || it.tx.status === 'PENDING' || !inView(it)) return;
        // a balance correction is neither income nor expense, but it is part of the balance (as on the home screen)
        if (it.tx.adjustment) adjustment += (it.tx.type === 'INCOME' ? 1 : -1) * Number(it.tx.amount);
        else if (it.tx.type === 'INCOME') income += Number(it.tx.amount);
        else expense += Number(it.tx.amount);
    });
    return `<div class="chart-stats tx-totals">
        <div><span class="small muted">Receitas</span><strong class="income">${money(income)}</strong></div>
        <div><span class="small muted">Despesas</span><strong class="expense">${money(expense)}</strong></div>
        <div><span class="small muted">Saldo</span><strong>${money(income - expense + adjustment)}</strong></div></div>${mixed ? `
        <p class="small muted tx-totals-note">Contas em outras moedas ficam de fora.</p>` : ''}`;
}

async function paintTransactions() {
    const f = state.filter;
    const box = $('#tx-list');
    if (!box) return;
    refreshFilterChrome();
    if (rangeActive() && state.rangeTx === null) {
        try { await loadRange(); } catch (e) { box.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; return; }
        if (state.rangeTx === null) return; // the filter changed meanwhile: the newer request paints the list
    }
    const q = f.q.trim().toLowerCase();
    const type = f.type;
    const tagQuery = q.replace(/^#/, '');
    const min = f.min ? parseAmount(f.min) : NaN, max = f.max ? parseAmount(f.max) : NaN;
    const categoryId = f.categoryId ? Number(f.categoryId) : null, methodId = f.methodId ? Number(f.methodId) : null;
    const byDate = f.sort.startsWith('date');
    const items = [];
    if (type !== 'TRANSFER') {
        (rangeActive() ? state.rangeTx : state.transactions).filter(t =>
            (!type || (type === 'PENDING' ? t.status === 'PENDING' : t.type === type)) &&
            (!q || [t.name, t.description, t.accountName, t.paymentMethodName, txCategoryLabel(t)].some(v => (v || '').toLowerCase().includes(q))
                || (t.tags || []).some(x => x.includes(tagQuery))) &&
            (categoryId == null || (t.categoryId ?? 0) === categoryId || t.categoryParentId === categoryId) &&
            (methodId == null || t.paymentMethodId === methodId) &&
            (Number.isNaN(min) || Number(t.amount) >= min) &&
            (Number.isNaN(max) || Number(t.amount) <= max)
        ).forEach(t => items.push({date: t.date, tx: t}));
    }
    // pending recurring payments sit with the other entries. While the period list has more pages, the ones past its last
    // entry wait for the page they belong to.
    const lastLoaded = rangeActive() && state.rangeMore && byDate ? state.rangeTx[state.rangeTx.length - 1]?.date : null;
    const loaded = date => !lastLoaded || (f.sort === 'date,asc' ? date <= lastLoaded : date >= lastLoaded);
    if ((!type || type === 'PENDING' || type === 'EXPENSE' || type === 'INCOME') && Number.isNaN(min) && Number.isNaN(max)) {
        listedDue().map(occAsTx).filter(t => loaded(t.date) &&
            (!type || type === 'PENDING' || t.type === type) &&
            (!q || [t.name, t.accountName, t.paymentMethodName, txCategoryLabel(t)].some(v => (v || '').toLowerCase().includes(q))) &&
            (categoryId == null || (t.categoryId ?? 0) === categoryId || catById(t.categoryId)?.parentId === categoryId) &&
            (methodId == null || t.paymentMethodName === (state.methods.find(m => m.id === methodId) || {}).name)
        ).forEach(t => items.push({date: t.date, tx: t}));
    }
    const transfersAllowed = !rangeActive() && categoryId == null && methodId == null && Number.isNaN(min) && Number.isNaN(max);
    if ((!type || type === 'TRANSFER') && transfersAllowed) {
        state.transfers.filter(t => !q || [t.description, t.fromAccountName, t.toAccountName, 'transferência']
            .some(v => (v || '').toLowerCase().includes(q))).forEach(t => items.push({date: t.date, transfer: t}));
    }
    if (!items.length) {
        box.innerHTML = `<div class="card empty"><div class="big">${ico('search')}</div>Nada encontrado ${f.all && !f.from && !f.to ? 'em nenhum mês' : rangeActive() ? 'neste período' : `em ${esc(monthLabel(state.month))}`}.</div>`;
        return;
    }
    if (!byDate) {
        // sorted by value or name: one flat list, no day headings
        const dir = f.sort.endsWith('asc') ? 1 : -1;
        const key = it => f.sort.startsWith('amount') ? Number((it.tx || it.transfer).amount) : (it.tx ? it.tx.name : (it.transfer.description || 'Transferência')).toLowerCase();
        items.sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * (f.sort.startsWith('name') ? 1 : dir); });
        box.innerHTML = `${totalsStrip(items)}<div class="list">${items.map(it => it.tx ? txRow(it.tx) : transferRow(it.transfer)).join('')}</div>`;
        finishList(box);
        return;
    }
    const asc = f.sort === 'date,asc';
    items.sort((a, b) => asc ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date));
    // what has not happened yet goes into its own closed block, so it does not push what already happened off the screen.
    // A search or the pending filter asks for these entries, so there they stay in the list.
    const today = todayIso();
    const isFuture = it => it.tx ? it.tx.status === 'PENDING' && it.date >= today : it.date > today;
    const future = !q && type !== 'PENDING' ? items.filter(isFuture) : [];
    const groups = new Map();
    items.filter(it => !future.includes(it)).forEach(it => groups.set(it.date, [...(groups.get(it.date) || []), it]));
    const days = [...groups].map(([date, list]) => {
        // the day total only counts what was paid; transfers just move money between accounts
        const net = list.reduce((a, it) => it.tx && it.tx.status !== 'PENDING' && currencyOfAccount(it.tx.accountId) === viewCurrency() ? a + (it.tx.type === 'INCOME' ? 1 : -1) * Number(it.tx.amount) : a, 0);
        return `<div class="day-head"><span>${esc(dayLabel(date))}</span><span>${money(net)}</span></div>
                <div class="list">${list.map(it => it.tx ? txRow(it.tx) : transferRow(it.transfer)).join('')}</div>`;
    }).join('');
    // the block keeps the order of the list: on top with the newest first, at the end with the oldest first
    box.innerHTML = totalsStrip(items) + (asc ? days + futureBlock(future) : futureBlock(future) + days);
    finishList(box);
    const toggle = $('#future-toggle', box);
    if (toggle) toggle.onclick = async () => {
        state.futureOpen = !state.futureOpen;
        await paintTransactions();
        flashIn([...$$('.future .day-head, .future .list > *', box)]);
    };
}

/**
 * The entries still to be paid or received, in the order of the list, behind a bar that starts closed.
 * While selecting it is always open, so nothing selected stays out of sight.
 */
function futureBlock(future) {
    if (!future.length) return '';
    const open = state.futureOpen || state.sel.on;
    const groups = new Map();
    if (open) future.forEach(it => groups.set(it.date, [...(groups.get(it.date) || []), it]));
    const body = [...groups].map(([date, list]) => `<div class="day-head"><span>${esc(dayLabel(date))}</span></div>
        <div class="list">${list.map(it => it.tx ? txRow(it.tx) : transferRow(it.transfer)).join('')}</div>`).join('');
    return `<section class="future ${open ? 'open' : ''}">
        <button class="future-toggle" id="future-toggle" aria-expanded="${open}" ${state.sel.on ? 'disabled' : ''}>
            <strong>Próximos lançamentos</strong><span class="tag">${future.length}</span>${ico('chevron-right')}</button>${body}</section>`;
}

/** Binds the rows and, on the period list, adds "Carregar mais" while the server has more rows for the filters. */
function finishList(box) {
    staggerIn(box);
    bindTxRows(box);
    if (!state.rangeMore || !rangeActive()) return;
    box.insertAdjacentHTML('beforeend', `<p class="small muted center">Mostrando ${state.rangeTx.length} lançamentos; os totais valem só para eles.</p>
        <button class="btn block" id="load-more">Carregar mais</button>`);
    $('#load-more', box).onclick = async () => {
        $('#load-more', box).disabled = true;
        try { await loadRange(true); } catch (e) { toast(e.message); }
        paintTransactions();
    };
}

function renderBudgets() {
    const s = state.summaryAll;
    const main = currencyCode();
    const budgetCodes = [...new Set([main, ...state.accounts.map(a => a.currency)])];
    const currencyChips = budgetCodes.length > 1 ? `<div class="chips">${budgetCodes.map(c =>
        `<button class="chip ${c === (state.budgetCurrency || main) ? 'active' : ''}" data-bcur="${c}">${esc(c)}</button>`).join('')}</div>` : '';
    // "Valor" of a budget: its monthly limit
    const budgetArr = arrangeList('budgets', s.categories.filter(c => c.budget != null), {value: c => c.budget, id: c => c.categoryId});
    const withBudget = budgetArr.items;
    const budgetedIds = new Set(withBudget.map(c => c.categoryId));
    const free = orderedCategories('EXPENSE').filter(c => !budgetedIds.has(c.id));
    const carryText = c => {
        const carry = Number(c.carry || 0);
        if (!s.budgetRollover || carry === 0) return '';
        return carry > 0 ? `Sobra de meses anteriores: +${money(carry)}` : `Estouro de meses anteriores: −${money(-carry)}`;
    };
    const card = (c) => {
        const spent = Number(c.budgetSpent ?? c.total);
        const pct = Number(c.budget) > 0 ? (spent / Number(c.budget)) * 100 : (spent > 0 ? 100 : 0);
        const cls = pct >= 100 ? 'over' : pct >= 80 ? 'warn' : '';
        const left = Number(c.budget) - spent;
        const extra = carryText(c);
        return `<button class="card row" style="display:block;width:100%;text-align:left" data-cat="${c.categoryId}" data-hold="category:${c.categoryId}">
            <span style="display:flex;gap:12px;align-items:center">${avatar(c.icon, c.color)}
            <span class="grow"><strong>${esc(c.parentId ? catLabel(catById(c.categoryId)) : c.name)}</strong><span class="small muted" style="display:block">${money(spent)} de ${money(c.budget)}</span></span>
            <strong class="${left < 0 ? 'expense' : ''}">${pct.toFixed(0)}%</strong></span>
            <span class="progress ${cls}"><i style="width:${Math.min(100, pct)}%"></i></span>
            <span class="budget-meta"><span>${left >= 0 ? `Restam ${money(left)}` : `Estourou em ${money(-left)}`}</span>${extra ? `<span>${esc(extra)}</span>` : ''}</span></button>`;
    };
    let totalCard;
    if (s.totalBudget != null) {
        const spent = Number(s.totalSpent), limit = Number(s.totalBudget);
        const pct = limit > 0 ? (spent / limit) * 100 : 0;
        const cls = pct >= 100 ? 'over' : pct >= 80 ? 'warn' : '';
        const left = limit - spent;
        const extra = carryText({carry: s.totalCarry});
        totalCard = `<button class="card row" style="display:block;width:100%;text-align:left" id="total-budget">
            <span class="small muted">Limite geral de ${esc(monthLabel(state.month))}</span>
            <span style="display:block;font-size:1.5rem;font-weight:800">${money(spent)} <span class="muted" style="font-size:1rem;font-weight:600">de ${money(limit)}</span></span>
            <span class="progress ${cls}"><i style="width:${Math.min(100, pct)}%"></i></span>
            <span class="budget-meta"><span>${left >= 0 ? `Restam ${money(left)}` : `Estourou em ${money(-left)}`}</span>${extra ? `<span>${esc(extra)}</span>` : ''}</span></button>`;
    } else {
        totalCard = `<button class="card row" style="display:block;width:100%;text-align:left" id="total-budget">
            <span class="small muted">Limite geral do mês</span>
            <span style="display:block;font-weight:700">Defina quanto pode gastar no total</span></button>`;
    }

    $('#view').innerHTML = `<div class="stack">
        ${currencyChips}        ${totalCard}
        ${sortBar('budgets', budgetArr.mode, withBudget.length)}
        ${withBudget.length ? `<div class="stack" data-order-list="budgets">${withBudget.map(c => (budgetArr.mode === 'manual' ? manualWrap(c.categoryId, card(c), 'budgets') : card(c))).join('')}</div>` : `<div class="card empty"><div class="big">${ico('target')}</div>Defina limites mensais por categoria<br>e acompanhe quanto ainda pode gastar.</div>`}
        ${free.length ? `<button class="btn block" id="add-budget">${ico('plus')} Novo orçamento</button>` : ''}${s.budgetRollover ? `
        <p class="small muted center">A sobra (ou o estouro) de cada mês passa para o seguinte.</p>` : ''}
    </div>`;
    const budgetIds = withBudget.map(c => c.categoryId);
    bindSortBar('budgets', budgetIds, renderBudgets);
    bindManual('budgets', $('[data-order-list="budgets"]'), budgetIds, budgetIds, renderBudgets);
    $$('[data-cat]').forEach(b => b.onclick = () => openBudgetSheet(Number(b.dataset.cat)));
    $$('[data-bcur]').forEach(b => b.onclick = () => { state.budgetCurrency = b.dataset.bcur === currencyCode() ? null : b.dataset.bcur; loadAll({keepScroll: false}); });
    $('#total-budget').onclick = () => openBudgetSheet('total');
    const add = $('#add-budget');
    if (add) add.onclick = () => openBudgetSheet(null);
}

/* ---------- Confirmation dialog ---------- */
/** Resolves true when the user confirms. Replaces window.confirm(), which embedded WebViews ignore. */
/** Resolves true (the main button), false (cancel), or 'alt' when `altLabel` adds a second way to go ahead. */
function confirmDialog(message, {okLabel = 'Confirmar', danger = true, altLabel = null} = {}) {
    return new Promise(resolve => {
        const root = $('#confirm-root');
        root.innerHTML = `<div class="overlay confirm-overlay"><div class="sheet confirm" role="alertdialog" aria-modal="true">
            <p class="confirm-text">${esc(message)}</p>
            ${altLabel ? `<div class="form-actions stack">
                <button type="button" class="btn danger-fill" id="confirm-alt">${esc(altLabel)}</button>
                <button type="button" class="btn danger" id="confirm-yes">${esc(okLabel)}</button>
                <button type="button" class="btn" id="confirm-no">Cancelar</button>
            </div>` : `<div class="form-actions">
                <button type="button" class="btn" id="confirm-no">Cancelar</button>
                <button type="button" class="btn ${danger ? 'danger-fill' : 'primary'}" id="confirm-yes">${esc(okLabel)}</button>
            </div>`}</div></div>`;
        const done = value => { layerClose('confirm'); fadeOutLayer(root); root.innerHTML = ''; document.removeEventListener('keydown', onKey, true); resolve(value); };
        const onKey = e => {
            if (e.key === 'Escape') { e.stopPropagation(); done(false); }
            if (e.key === 'Enter' && !altLabel) { e.preventDefault(); done(true); }
        };
        document.addEventListener('keydown', onKey, true);
        layerOpen('confirm', () => done(false));
        $('#confirm-no', root).onclick = () => done(false);
        $('#confirm-yes', root).onclick = () => done(true);
        if (altLabel) $('#confirm-alt', root).onclick = () => done('alt');
        $('.overlay', root).addEventListener('mousedown', e => { if (e.target.classList.contains('overlay')) done(false); });
        $('#confirm-no', root).focus();
    });
}

/* ---------- Sheets ---------- */
/* The element that had the focus before the sheet opened (kept while one sheet replaces another). */
let sheetOpener = null;
/** The sheet on top: a confirmation or calendar over a form, else the form itself. */
const topSheet = () => $('#confirm-root .sheet') || $('#sheet-root .sheet');
function openSheet(html) {
    const opener = sheetOpener || document.activeElement;
    const root = $('#sheet-root');
    root.innerHTML = `<div class="overlay"><div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div></div>`;
    sheetOpener = opener;
    $('#fab').classList.toggle('open', fabOpening);
    fabOpening = false;
    if (!layerHas('sheet')) layerOpen('sheet', closeSheet);
    $('.overlay', root).addEventListener('mousedown', e => { if (e.target.classList.contains('overlay')) closeSheet(); });
    return $('.sheet', root);
}
function closeSheet() {
    layerClose('sheet');
    $('#fab').classList.remove('open');
    fadeOutLayer($('#sheet-root'));
    $('#sheet-root').innerHTML = '';
    const opener = sheetOpener;
    sheetOpener = null;
    // back to where the user was, when that element is still on the screen (a re-drawn list is not)
    if (opener && document.body.contains(opener) && !topSheet() && opener.focus) opener.focus();
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
/* Keeps Tab inside the sheet on top, so keyboard and screen-reader users do not reach the page behind it (U11). */
document.addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const sheet = topSheet();
    if (!sheet) return;
    const items = [...sheet.querySelectorAll('button, input, select, textarea, a[href]')]
        .filter(el => !el.disabled && el.tabIndex >= 0 && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1], active = document.activeElement;
    if (e.shiftKey && (active === first || !sheet.contains(active))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (active === last || !sheet.contains(active))) { e.preventDefault(); first.focus(); }
});

/* ---------- Keyboard shortcuts (U10) ----------
   Ctrl+N new entry, / search, ← → previous and next month. None of them fire while typing or while a sheet is open. */
function showSearch() {
    if (state.tab !== 'transactions' || state.sub) {
        state.tab = 'transactions';
        state.sub = null;
        safeStorage.set('tab', 'transactions');
        render();
    }
    const search = $('#q');
    if (search) search.focus();
}
document.addEventListener('keydown', e => {
    if (!state.summary) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'n' && !topSheet()) {
        e.preventDefault();
        openTransactionSheet(null);
        return;
    }
    const typing = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]');
    if (topSheet() || typing || mod || e.altKey) return;
    if (e.key === '/') {
        e.preventDefault();
        showSearch();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && ['home', 'transactions', 'budgets'].includes(state.tab)) {
        state.month = shiftMonth(state.month, e.key === 'ArrowLeft' ? -1 : 1);
        loadAll({keepScroll: false});
    }
});

/**
 * Runs an action, closes the sheet, reloads the data and reports the result. {@code success} is a message, or
 * {@code {text, undo}} to offer an "undo" button (used when something was sent to the trash).
 */
async function run(action, success) {
    try {
        await action();
        closeSheet();
        await loadAll();
        if (success) {
            if (typeof success === 'string') toast(success);
            else toast(success.text, async () => {
                try { await success.undo(); await loadAll(); toast('Desfeito'); } catch (err) { toast(err.message); }
            });
        }
    } catch (e) {
        toast(e.message);
    }
}

/** Account preselected in a new transaction: the one being viewed, else the last one used, else the first. */
function defaultAccountId() {
    const active = state.accounts.filter(a => !a.archived);
    const last = Number(safeStorage.get('lastAccount'));
    if (state.accountFilter) return state.accountFilter;
    if (active.some(a => a.id === last)) return last;
    return mainAccountId();
}

/** Parses "#viagem, trabalho  reembolso" into a list of tag names. */
const parseTags = text => text.split(/[,\s]+/).map(t => t.trim()).filter(Boolean);

/**
 * New or edit form for an expense, an income or a transfer. {@code item} is null (new), a transaction, or a transfer
 * (recognised by {@code fromAccountId}).
 */
function openTransactionSheet(item, prefill) {
    const editing = !!item;
    const src = item || prefill || null; // what the fields start with: the item itself, or what a copy / template gives
    const isTransfer = !!item && item.fromAccountId !== undefined;
    let mode = isTransfer ? 'TRANSFER' : (src ? src.type : 'EXPENSE');
    let status = item && !isTransfer ? item.status : 'PAID';
    let statusTouched = editing; // until the person picks "Pago" or "A pagar" themselves, a future date means "A pagar"
    let categoryId = src && !isTransfer ? src.categoryId : null;
    let repeat = false; // "Repetir todo mês": the entry becomes a recurring payment instead of a one-off
    const date = item ? item.date : (monthOf(todayIso()) === state.month ? todayIso() : `${state.month}-01`);
    const fromDefault = isTransfer ? item.fromAccountId : defaultAccountId();
    const toDefault = isTransfer ? item.toAccountId : (() => {
        const children = state.accounts.filter(a => a.parentId === fromDefault && !a.archived);
        const other = activeAccounts().find(a => a.id !== fromDefault);
        return (children[0] || other || {}).id;
    })();
    const showModes = !editing ? ['EXPENSE', 'INCOME', 'TRANSFER'] : (isTransfer ? [] : ['EXPENSE', 'INCOME']);
    const modeLabels = {EXPENSE: 'Despesa', INCOME: 'Receita', TRANSFER: 'Transferência'};
    const suggestions = state.tags.slice(0, 12);

    const sheet = openSheet(`
        <h2 id="f-title"></h2>
        ${showModes.length ? `<div class="seg ${showModes.length === 3 ? 'three' : ''}">${showModes.map(m =>
            `<button type="button" data-mode="${m}" class="${m === 'EXPENSE' ? 'exp' : m === 'INCOME' ? 'inc' : ''}">${modeLabels[m]}</button>`).join('')}</div>` : ''}
        ${!editing && state.templates.length ? `<div class="tpl-row" data-for="tx"><span class="small muted">Modelos</span>${state.templates.slice(0, 8).map(t =>
            `<button type="button" class="chip" data-tpl="${t.id}">${ico('star')} ${esc(t.name)}</button>`).join('')}</div>` : ''}
        <form id="tx-form" novalidate>
            <input class="amount-input" id="f-amount" inputmode="numeric" placeholder="0,00" autocomplete="off"
                   value="${src && src.amount != null ? esc(amountFormat().format(Number(src.amount))) : ''}" aria-label="Valor">
            <div class="field suggest-host"><label for="f-name" id="f-name-label">Descrição</label><input id="f-name" maxlength="120" autocomplete="off" value="${esc(isTransfer ? item.description : src?.name)}">
                <div class="suggest-list" id="f-suggest" hidden></div></div>
            <div class="field" data-for="tx"><label>Categoria</label><div class="cat-picker" id="f-cats"></div></div>
            <div class="field" data-for="tx"><label for="f-account">Conta</label><select id="f-account" data-create="account">${accountOptions(!isTransfer && src && src.accountId ? src.accountId : fromDefault)}</select></div>
            <div class="grid2" data-for="transfer">
                <div class="field"><label for="f-from">De</label><select id="f-from" data-create="account">${accountOptions(fromDefault)}</select></div>
                <div class="field"><label for="f-to">Para</label><select id="f-to" data-create="account">${accountOptions(toDefault)}</select></div>
            </div>
            <div class="field" data-for="transfer" id="f-toamount-field" hidden><label for="f-toamount" id="f-toamount-label">Valor que chegou</label>
                <input id="f-toamount" inputmode="numeric" placeholder="0,00" autocomplete="off" value="${isTransfer && item.toAmount != null ? esc(amountFormat().format(Number(item.toAmount))) : ''}"></div>
            <div data-for="transfer"></div>
            ${dateField('f-date', date, 'Data')}
            <div data-for="repeat" hidden>
                <label class="switch-row"><input type="checkbox" id="f-repeat"><span>Repetir todo mês${info('Gerencie em Mais → Pagamentos recorrentes. Cada um pode ser descontado sozinho ou esperar sua confirmação.')}</span></label>
                <div id="f-repeat-opts" hidden>
                    <div class="field"><label for="f-repeat-end">Termina em</label><select id="f-repeat-end"></select></div>
                    <span class="small muted" id="f-repeat-hint"></span>
                </div>
            </div>
            <div class="field" data-for="tx" data-once><label>Situação</label>
                <div class="chips" id="f-status"><button type="button" class="chip" data-status="PAID" id="f-paid-chip">Pago</button><button type="button" class="chip" data-status="PENDING" id="f-pending-chip">A pagar</button></div></div>
            <div class="field" data-for="installments"><label for="f-inst">Parcelas</label>
                <input id="f-inst" inputmode="numeric" maxlength="2" value="${!editing && prefill && prefill.installments > 1 ? prefill.installments : 1}" autocomplete="off">
                <div class="chips" id="f-inst-basis" hidden><button type="button" class="chip active" data-basis="total">Valor total</button><button type="button" class="chip" data-basis="each">Valor de cada parcela</button></div>
                <span class="small muted" id="f-inst-hint">À vista</span>
                <div id="f-plan" class="plan" hidden>
                    <div class="chips" id="f-plan-mode"></div>
                    <div id="f-plan-opts"></div>
                    <div id="f-plan-rows" class="plan-rows"></div>
                    <span class="small muted" id="f-plan-sum"></span>
                </div></div>
            ${editing && !isTransfer && item.installmentTotal ? `<p class="small muted audit">Parcela ${item.installmentNumber} de ${item.installmentTotal} desta compra. Alterar aqui muda só esta parcela.</p>` : ''}
            <div class="field" data-for="tx"><label for="f-method">Forma de pagamento</label><select id="f-method" data-create="method">${options(state.methods, src?.paymentMethodId, {none: '—'})}</select></div>
            <div class="field" data-for="tx" data-once><label for="f-tags">Tags</label><input id="f-tags" maxlength="200" placeholder="#viagem, trabalho" autocomplete="off" value="${esc((src?.tags || []).map(t => '#' + t).join(' '))}">
                ${suggestions.length ? `<span class="tag-suggest">${suggestions.map(t => `<button type="button" data-tag="${esc(t)}">#${esc(t)}</button>`).join('')}</span>` : ''}</div>
            <div class="field" data-for="tx" data-once><label for="f-desc">Observação</label><textarea id="f-desc" rows="2" maxlength="255">${esc(src?.description && !isTransfer ? src.description : '')}</textarea></div>
            ${editing && !isTransfer ? '<div class="field" data-for="tx"><label>Comprovantes</label><div id="f-attachments"></div></div>' : ''}
            ${editing ? `<p class="small muted audit">Adicionado em ${esc(dateTimeBr(item.createdAt))}${item.updatedAt && item.updatedAt.slice(0, 16) !== (item.createdAt || '').slice(0, 16) ? ` · alterado em ${esc(dateTimeBr(item.updatedAt))}` : ''}</p>` : ''}
            <div class="form-actions sub-actions" data-for="tx">
                ${editing && !isTransfer ? `<button type="button" class="btn" id="f-dup">${ico('copy')} Duplicar</button>` : ''}
                ${editing && !isTransfer && item.type === 'EXPENSE' && !item.adjustment
                    ? ((state.wishes || []).some(w => w.expenseId === item.id)
                        ? `<button type="button" class="btn" id="f-goal-see">${ico('gift')} Ver nas metas</button>`
                        : `<button type="button" class="btn" id="f-goal">${ico('gift')} Anotar como meta</button>`) : ''}
                <button type="button" class="btn" id="f-tpl">${ico('star')} Salvar como modelo</button>
            </div>
            <div class="form-actions">
                ${editing ? '<button type="button" class="btn danger" id="f-del">Excluir</button>' : ''}
                ${editing && !isTransfer && item.status === 'PENDING' ? `<button type="button" class="btn" id="f-pay">${item.type === 'INCOME' ? 'Receber' : 'Pagar'}</button>` : ''}
                ${editing && !isTransfer && item.installmentTotal && item.installmentNumber < item.installmentTotal ? '<button type="button" class="btn danger" id="f-del-following">Excluir esta e as próximas</button>' : ''}
                <button type="submit" class="btn primary">Salvar</button>
            </div>
        </form>`);

    const dateValue = bindDate(sheet, 'f-date');
    /** The "amount that arrived" field only shows for a transfer between accounts in different currencies. */
    function paintToAmount() {
        const from = Number($('#f-from', sheet).value), to = Number($('#f-to', sheet).value);
        const different = currencyOfAccount(from) !== currencyOfAccount(to);
        $('#f-toamount-field', sheet).hidden = !different || mode !== 'TRANSFER';
        if (different) $('#f-toamount-label', sheet).textContent = T(`Valor que chegou (${currencySymbol(currencyOfAccount(to))})`);
    }
    const paintMode = () => {
        $$('.seg button', sheet).forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
        const transfer = mode === 'TRANSFER';
        $$('[data-for="tx"]', sheet).forEach(el => { el.hidden = transfer; });
        $$('[data-for="transfer"]', sheet).forEach(el => { el.hidden = !transfer; });
        paintToAmount();
        $$('[data-for="installments"]', sheet).forEach(el => { el.hidden = editing || mode !== 'EXPENSE' || repeat; });
        $$('[data-for="repeat"]', sheet).forEach(el => { el.hidden = editing || transfer; });
        $$('[data-once]', sheet).forEach(el => { el.hidden = transfer || repeat; }); // a recurring payment has no status, tags or note of its own
        $('#f-repeat-opts', sheet).hidden = !repeat;
        $('#f-title', sheet).textContent = editing ? (transfer ? 'Editar transferência' : 'Editar lançamento') : (transfer ? 'Nova transferência' : 'Novo lançamento');
        $('#f-name-label', sheet).textContent = transfer ? 'Descrição (opcional)' : 'Descrição';
        $('#f-name', sheet).placeholder = transfer ? 'Ex.: Aporte na caixinha' : 'Ex.: Almoço';
        // paid / to pay read differently for income: received / to receive
        $('#f-paid-chip', sheet).textContent = T(mode === 'INCOME' ? 'Recebido' : 'Pago');
        $('#f-pending-chip', sheet).textContent = T(mode === 'INCOME' ? 'A receber' : 'A pagar');
        const kind = kindOf(mode);
        const chosen = catById(categoryId);
        if (chosen && chosen.kind !== kind) categoryId = null; // an expense category does not fit an income, and vice versa
        if ($('#f-cats', sheet).dataset.kind !== kind) paintCats();
    };
    const paintStatus = () => {
        $$('#f-status .chip', sheet).forEach(b => b.classList.toggle('active', b.dataset.status === status));
        const label = $('label[for="f-date"]', sheet);
        if (label) label.textContent = repeat ? 'Começa em' : status === 'PENDING' && mode !== 'TRANSFER' ? 'Vencimento' : 'Data';
    };
    const paintCats = () => paintCategoryPicker($('#f-cats', sheet), kindOf(mode), categoryId, id => { categoryId = id; paintCats(); });
    $$('.seg button', sheet).forEach(b => b.onclick = () => { mode = b.dataset.mode; paintMode(); autoStatus(); paintStatus(); });
    /** "Repetir todo mês": the date gives the day of the month and the first month; the end month list starts there. */
    function paintRepeat() {
        const first = (dateValue() || date).slice(0, 7);
        const end = $('#f-repeat-end', sheet);
        const keep = end.value;
        end.innerHTML = monthOptions(monthRange(first, 61), keep && keep >= first ? keep : '', {none: 'Sem data final'});
        $('#f-repeat-hint', sheet).textContent = T('Repete todo dia {} de cada mês, a partir de {}.')
            .replace('{}', Number((dateValue() || date).slice(8))).replace('{}', monthLabel(first));
    }
    $('#f-repeat', sheet).onchange = e => {
        repeat = e.target.checked;
        if (repeat) {
            $('#f-inst', sheet).value = '1'; // installments and repeating do not mix
            if (typeof refreshPlan === 'function') refreshPlan();
            paintRepeat();
        }
        paintMode();
        paintStatus();
    };
    $('#f-date', sheet).addEventListener('input', () => { if (repeat) paintRepeat(); });
    $('#f-date', sheet).addEventListener('change', () => { if (repeat) paintRepeat(); });
    $$('#f-status .chip', sheet).forEach(b => b.onclick = () => { statusTouched = true; status = b.dataset.status; paintStatus(); if (installments() > 1) refreshPlan(); });
    /** A new entry dated in the future is "A pagar" by default (it has not happened yet); today or the past is "Pago". */
    const autoStatus = () => {
        if (statusTouched || repeat || mode === 'TRANSFER') return;
        const picked = dateValue();
        if (!picked) return; // still typing
        const wanted = picked > todayIso() ? 'PENDING' : 'PAID';
        if (wanted === status) return;
        status = wanted;
        paintStatus();
        if (installments() > 1) refreshPlan();
    };
    $('#f-date', sheet).addEventListener('input', autoStatus);
    $('#f-date', sheet).addEventListener('change', autoStatus);
    $$('[data-tag]', sheet).forEach(b => b.onclick = () => {
        const input = $('#f-tags', sheet);
        if (!parseTags(input.value).includes(b.dataset.tag)) input.value = `${input.value.trim()} #${b.dataset.tag}`.trim();
    });
    const installments = () => {
        const n = Number($('#f-inst', sheet).value);
        return Number.isInteger(n) && n >= 1 ? Math.min(n, 60) : 1;
    };

    /* Installment plan: each installment has its own date, amount and situation. The rule picked (same day every month,
       a cycle of days, "5th business day" / "last Saturday", or one by one) only fills the dates; every row stays editable. */
    let planMode = 'same';
    let plan = [];
    let perInstallment = false; // false: the amount above is the purchase total, split; true: it is what each installment costs
    const planOpts = {days: '', rule: 'business', nth: 5, ordinal: 1, weekday: 6};
    const PLAN_MODES = [['same', 'Mesmo dia todo mês'], ['cycle', 'Ciclo de dias'], ['rule', 'Dia do mês'], ['manual', 'Uma por uma']];
    const isCard = () => (state.accounts.find(x => x.id === Number($('#f-account', sheet).value)) || {}).type === 'CREDIT_CARD';
    const defaultPlanStatus = i => (i === 0 || isCard() ? status : 'PENDING');
    const firstDate = () => dateValue() || date;
    const planDate = (i, first) => {
        const ym = shiftMonth(first.slice(0, 7), i);
        if (planMode === 'cycle') {
            const days = planOpts.days.split(/[^0-9]+/).map(Number).filter(d => d >= 1 && d <= 31);
            return dayInMonth(ym, days.length ? days[i % days.length] : Number(first.slice(8)));
        }
        if (planMode === 'rule') {
            return planOpts.rule === 'business' ? dayInMonth(ym, nthBusinessDay(ym, planOpts.nth))
                : dayInMonth(ym, nthWeekday(ym, planOpts.weekday, planOpts.ordinal));
        }
        return addMonthsIso(first, i);
    };
    const rebuildPlan = () => {
        const n = installments();
        if (n < 2) { plan = []; return; }
        const first = firstDate();
        const next = [];
        for (let i = 0; i < n; i++) {
            const old = plan[i];
            let when;
            if (planMode === 'manual') {
                const last = next.length ? brToIso(next[next.length - 1].date) : first;
                when = old ? old.date : isoToBr(addMonthsIso(last || first, next.length ? 1 : 0));
            } else {
                when = isoToBr(planDate(i, first));
            }
            next.push({date: when, amount: old ? old.amount : '', touched: !!(old && old.touched),
                status: old && old.touched ? old.status : defaultPlanStatus(i)});
        }
        plan = next;
    };
    const planCents = text => (text && text.trim() ? Math.round(parseAmount(text) * 100) : null);
    /** Cents each row gets: its own amount, or an equal share of what is left (the odd cents go to the first one).
        With "Valor de cada parcela" a blank row costs the amount typed above and the total is the sum of the rows. */
    const planShares = () => {
        const typed = Math.round(parseAmount($('#f-amount', sheet).value) * 100) || 0;
        const given = plan.map(p => planCents(p.amount));
        if (perInstallment) {
            const shares = given.map(g => (g != null ? g : typed));
            return {total: shares.reduce((sum, v) => sum + v, 0), given, shares, blank: 0, each: typed};
        }
        const total = typed;
        const blank = given.filter(g => g == null).length;
        const rest = total - given.reduce((sum, g) => sum + (g || 0), 0);
        const each = blank ? Math.floor(rest / blank) : 0;
        let first = true;
        return {total, given, shares: given.map(g => {
            if (g != null) return g;
            const v = each + (first ? rest - each * blank : 0);
            first = false;
            return v;
        }), blank};
    };
    const paintPlanHints = () => {
        const n = installments();
        const hint = $('#f-inst-hint', sheet), sum = $('#f-plan-sum', sheet);
        $('#f-inst-basis', sheet).hidden = n < 2;
        if (n < 2) { hint.textContent = T('À vista'); return; }
        const {total, shares, blank, each} = planShares();
        hint.textContent = perInstallment
            ? (each > 0 ? T('{}× de {} — total da compra: {}.').replace('{}', n).replace('{}', money(each / 100)).replace('{}', money(total / 100))
                : T('Informe o valor acima: é o valor de cada parcela.'))
            : (total > 0 ? T('{}× — o valor acima é o total da compra.').replace('{}', n) : T('Informe o valor acima: é o total da compra.'));
        $$('.plan-amount', sheet).forEach((input, i) => { input.placeholder = money((shares[i] || 0) / 100); });
        const planned = shares.reduce((s, v) => s + v, 0);
        sum.textContent = T('Soma das parcelas: {} · Compra: {}').replace('{}', money(planned / 100)).replace('{}', money(total / 100));
        sum.classList.toggle('plan-bad', !blank && planned !== total);
    };
    const paintPlanRows = () => {
        const box = $('#f-plan-rows', sheet);
        box.innerHTML = plan.map((p, i) => `<div class="plan-row" data-i="${i}">
            <span class="plan-n">${i + 1}/${plan.length}</span>
            <input class="plan-date" inputmode="numeric" maxlength="10" placeholder="dd/mm/aaaa" autocomplete="off" value="${esc(p.date)}" aria-label="${esc(T('Vencimento da parcela'))} ${i + 1}">
            <input class="plan-amount" inputmode="numeric" autocomplete="off" value="${esc(p.amount)}" aria-label="${esc(T('Valor da parcela'))} ${i + 1}">
            <button type="button" class="chip plan-status ${p.status === 'PAID' ? 'active' : ''}">${T(p.status === 'PAID' ? (mode === 'INCOME' ? 'Recebido' : 'Pago') : 'A pagar')}</button></div>`).join('');
        $$('.plan-row', box).forEach(row => {
            const i = Number(row.dataset.i);
            const dateInput = $('.plan-date', row), amountInput = $('.plan-amount', row);
            bindAmountInput(amountInput);
            dateInput.addEventListener('input', () => {
                const digits = dateInput.value.replace(/\D/g, '').slice(0, 8);
                dateInput.value = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join('/');
                plan[i].date = dateInput.value;
                if (planMode !== 'manual') { planMode = 'manual'; paintPlanMode(); } // changing a date by hand means "one by one"
            });
            amountInput.addEventListener('input', () => { plan[i].amount = amountInput.value; paintPlanHints(); });
            $('.plan-status', row).onclick = () => {
                plan[i].status = plan[i].status === 'PAID' ? 'PENDING' : 'PAID';
                plan[i].touched = true;
                paintPlanRows();
            };
        });
        paintPlanHints();
    };
    const paintPlanOptions = () => {
        const box = $('#f-plan-opts', sheet);
        if (planMode === 'cycle') {
            box.innerHTML = `<div class="field"><label for="f-cycle">Dias do vencimento, em ciclo</label>
                <input id="f-cycle" inputmode="numeric" maxlength="40" placeholder="Ex.: 2, 3" autocomplete="off" value="${esc(planOpts.days)}">
                <span class="small muted">Os dias da lista se repetem em ciclo (2, 3, 2, 3…).</span></div>`;
            $('#f-cycle', sheet).oninput = e => { planOpts.days = e.target.value; rebuildPlan(); paintPlanRows(); };
        } else if (planMode === 'rule') {
            const weekdays = Array.from({length: 7}, (_, d) => new Date(2024, 0, 7 + d).toLocaleDateString(LOCALE, {weekday: 'long'}));
            box.innerHTML = `<div class="field"><label for="f-rule">O vencimento cai no</label>
                <select id="f-rule"><option value="business" ${planOpts.rule === 'business' ? 'selected' : ''}>N-ésimo dia útil do mês</option>
                    <option value="weekday" ${planOpts.rule === 'weekday' ? 'selected' : ''}>Certo dia da semana do mês</option></select></div>
                ${planOpts.rule === 'business'
                    ? `<div class="field"><label for="f-nth">Qual dia útil (segunda a sexta)</label><input id="f-nth" type="number" min="1" max="23" inputmode="numeric" value="${planOpts.nth}"></div>`
                    : `<div class="grid2">
                        <div class="field"><label for="f-ordinal">Qual</label><select id="f-ordinal">${[[1, 'Primeiro'], [2, 'Segundo'], [3, 'Terceiro'], [4, 'Quarto'], [5, 'Último']].map(([v, l]) =>
                            `<option value="${v}" ${planOpts.ordinal === v ? 'selected' : ''}>${T(l)}</option>`).join('')}</select></div>
                        <div class="field"><label for="f-weekday">Dia da semana</label><select id="f-weekday">${weekdays.map((w, d) =>
                            `<option value="${d}" ${planOpts.weekday === d ? 'selected' : ''}>${esc(w)}</option>`).join('')}</select></div></div>`}`;
            $('#f-rule', sheet).onchange = e => { planOpts.rule = e.target.value; paintPlanOptions(); rebuildPlan(); paintPlanRows(); };
            const nth = $('#f-nth', sheet);
            if (nth) nth.oninput = () => { planOpts.nth = Math.min(23, Math.max(1, Number(nth.value) || 1)); rebuildPlan(); paintPlanRows(); };
            const ordinal = $('#f-ordinal', sheet), weekday = $('#f-weekday', sheet);
            if (ordinal) ordinal.onchange = () => { planOpts.ordinal = Number(ordinal.value); rebuildPlan(); paintPlanRows(); };
            if (weekday) weekday.onchange = () => { planOpts.weekday = Number(weekday.value); rebuildPlan(); paintPlanRows(); };
        } else {
            box.innerHTML = planMode === 'same' ? '' : `<span class="small muted">${T('Ajuste a data, o valor e a situação de cada parcela.')}</span>`;
        }
    };
    const paintPlanMode = () => {
        $('#f-plan-mode', sheet).innerHTML = PLAN_MODES.map(([k, l]) => `<button type="button" class="chip ${k === planMode ? 'active' : ''}" data-plan="${k}">${T(l)}</button>`).join('');
        $$('[data-plan]', sheet).forEach(b => b.onclick = () => { planMode = b.dataset.plan; paintPlanMode(); rebuildPlan(); paintPlanRows(); });
        paintPlanOptions();
    };
    /** Shows or hides the plan when the number of installments, the date, the status or the account changes. */
    const refreshPlan = () => {
        const many = installments() > 1;
        $('#f-plan', sheet).hidden = !many;
        rebuildPlan();
        if (many) { paintPlanRows(); if (!$('#f-plan-mode', sheet).children.length) paintPlanMode(); } else paintPlanHints();
    };
    const paintInstallments = paintPlanHints;
    $('#f-inst', sheet).oninput = refreshPlan;
    $$('#f-inst-basis [data-basis]', sheet).forEach(b => b.onclick = () => {
        perInstallment = b.dataset.basis === 'each';
        $$('#f-inst-basis [data-basis]', sheet).forEach(x => x.classList.toggle('active', x === b));
        paintPlanHints();
    });
    $('#f-date', sheet).addEventListener('input', () => { if (installments() > 1) refreshPlan(); });
    $('#f-account', sheet).addEventListener('change', () => { if (installments() > 1) refreshPlan(); });
    bindAmountInput($('#f-amount', sheet));
    bindAmountInput($('#f-toamount', sheet));
    // between accounts in different currencies the person gives both sides (there is no automatic rate)
    const fromSel = $('#f-from', sheet), toSel = $('#f-to', sheet);
    let lastFrom = fromSel.value, lastTo = toSel.value;
    /** Picking on one side the account already on the other swaps the two, so a transfer never goes to its own account. */
    const onTransferAccount = changed => {
        if (fromSel.value === toSel.value) {
            const other = changed === fromSel ? toSel : fromSel;
            const previous = changed === fromSel ? lastFrom : lastTo;
            const options = [...other.options].filter(o => o.value !== changed.value);
            // an archived account is only listed on the side it was saved on: then any other account will do
            const next = options.find(o => o.value === previous) || options[0];
            if (next) other.value = next.value;
        }
        lastFrom = fromSel.value;
        lastTo = toSel.value;
        paintToAmount();
    };
    fromSel.addEventListener('change', () => onTransferAccount(fromSel));
    toSel.addEventListener('change', () => onTransferAccount(toSel));
    $('#f-amount', sheet).addEventListener('input', paintPlanHints);
    paintMode();
    autoStatus();
    paintStatus();
    paintCats();
    if (installments() > 1) refreshPlan();
    if (!editing) setTimeout(() => $('#f-amount', sheet).focus(), 60);

    /** Fills the form from an earlier transaction, a copy or a template. */
    const fillFrom = (p, {overwriteAmount = true} = {}) => {
        if (p.type === 'EXPENSE' || p.type === 'INCOME') mode = p.type;
        categoryId = p.categoryId ?? null;
        const accountSelect = $('#f-account', sheet);
        if (p.accountId && [...accountSelect.options].some(o => o.value === String(p.accountId))) accountSelect.value = String(p.accountId);
        $('#f-method', sheet).value = p.paymentMethodId ? String(p.paymentMethodId) : '';
        $('#f-tags', sheet).value = (p.tags || []).map(t => '#' + t).join(' ');
        $('#f-desc', sheet).value = p.description || '';
        if (p.name) $('#f-name', sheet).value = p.name;
        const amountInput = $('#f-amount', sheet);
        if (p.amount != null && (overwriteAmount || !amountInput.value.trim())) amountInput.value = amountFormat().format(Number(p.amount));
        paintMode(); paintStatus(); paintCats(); paintInstallments();
    };
    $$('[data-tpl]', sheet).forEach(b => b.onclick = () => fillFrom(state.templates.find(t => String(t.id) === b.dataset.tpl)));
    if (!editing) {
        const nameInput = $('#f-name', sheet), suggestBox = $('#f-suggest', sheet);
        let timer;
        nameInput.addEventListener('input', () => {
            clearTimeout(timer);
            const q = nameInput.value.trim();
            if (mode === 'TRANSFER' || q.length < 2) { suggestBox.hidden = true; return; }
            timer = setTimeout(async () => {
                try {
                    const found = await api(`/expenses/suggestions?q=${encodeURIComponent(q)}`);
                    if (nameInput.value.trim() !== q) return;
                    suggestBox.innerHTML = found.map((s, i) => `<button type="button" data-s="${i}"><strong>${esc(s.name)}</strong>
                        <span class="small muted">${esc(txCategoryLabel(s))} · ${money(s.amount)}</span></button>`).join('');
                    suggestBox.hidden = !found.length;
                    $$('[data-s]', suggestBox).forEach(b => b.onclick = () => { fillFrom(found[Number(b.dataset.s)], {overwriteAmount: false}); suggestBox.hidden = true; });
                } catch (e) { suggestBox.hidden = true; }
            }, 200);
        });
        nameInput.addEventListener('blur', () => setTimeout(() => { suggestBox.hidden = true; }, 250));
    }
    const goal = $('#f-goal', sheet);
    if (goal) goal.onclick = () => { closeSheet(); openGoalFromExpenseSheet(item); };
    const goalSee = $('#f-goal-see', sheet);
    if (goalSee) goalSee.onclick = () => { closeSheet(); showBoughtGoals(); };
    const dup = $('#f-dup', sheet);
    if (dup) dup.onclick = () => { closeSheet(); openTransactionSheet(null, item); };
    $('#f-tpl', sheet).onclick = () => {
        const name = $('#f-name', sheet).value.trim();
        if (!name) return toast('Preencha a descrição: ela vira o nome do modelo.');
        const amount = parseAmount($('#f-amount', sheet).value);
        saveAsTemplate({name, type: mode === 'INCOME' ? 'INCOME' : 'EXPENSE', amount: amount > 0 ? amount : null, categoryId,
            accountId: Number($('#f-account', sheet).value), paymentMethodId: nextId($('#f-method', sheet).value),
            description: $('#f-desc', sheet).value.trim() || null, tags: parseTags($('#f-tags', sheet).value)});
    };
    if (editing && !isTransfer) mountAttachments(sheet, item.id);

    if (editing) {
        $('#f-del', sheet).onclick = async () => {
            const what = isTransfer ? 'esta transferência' : `“${item.name}”`;
            if (!await confirmDialog(`Mover ${what} para a lixeira?`, {okLabel: 'Mover para a lixeira'})) return;
            const kind = isTransfer ? 'TRANSFER' : 'EXPENSE';
            run(() => api(isTransfer ? `/transfers/${item.id}` : `/expenses/${item.id}`, {method: 'DELETE'}),
                {text: 'Movido para a lixeira', undo: () => api(`/trash/${kind}/${item.id}/restore`, {method: 'POST'})});
        };
        const following = $('#f-del-following', sheet);
        if (following) following.onclick = async () => {
            const left = item.installmentTotal - item.installmentNumber + 1;
            if (!await confirmDialog(`Mover esta parcela e as próximas (${left} no total) para a lixeira?`, {okLabel: 'Mover para a lixeira'})) return;
            let ids = [];
            run(async () => { ids = ((await api(`/expenses/${item.id}?scope=FOLLOWING`, {method: 'DELETE'})) || {}).ids || []; },
                {text: `${left} parcelas foram para a lixeira`,
                 undo: async () => { for (const id of ids) await api(`/trash/EXPENSE/${id}/restore`, {method: 'POST'}); }});
        };
        const pay = $('#f-pay', sheet);
        if (pay) pay.onclick = () => {
            // what is already chosen on the form (another account, say) comes along
            const typed = parseAmount($('#f-amount', sheet).value);
            openPaySheet({title: item.name, entries: [item], single: {amount: typed > 0 ? typed : item.amount,
                accountId: Number($('#f-account', sheet).value), methodId: nextId($('#f-method', sheet).value)}});
        };
    }

    $('#tx-form', sheet).onsubmit = e => {
        e.preventDefault();
        const amount = parseAmount($('#f-amount', sheet).value);
        const name = $('#f-name', sheet).value.trim();
        if (!(amount > 0)) return toast('Informe um valor maior que zero.');
        if (!dateValue()) return toast('Informe uma data válida.');
        if (mode === 'TRANSFER') {
            const fromAccountId = Number($('#f-from', sheet).value), toAccountId = Number($('#f-to', sheet).value);
            if (fromAccountId === toAccountId) return toast('Escolha contas diferentes para a origem e o destino.');
            const body = {fromAccountId, toAccountId, amount, date: dateValue(), description: name || null};
            if (currencyOfAccount(fromAccountId) !== currencyOfAccount(toAccountId)) {
                const received = parseAmount($('#f-toamount', sheet).value);
                if (!(received > 0)) return toast('Informe o valor que chegou na conta de destino.');
                body.toAmount = received;
            }
            return run(() => api(isTransfer ? `/transfers/${item.id}` : '/transfers', {method: isTransfer ? 'PUT' : 'POST', body}),
                editing ? 'Transferência atualizada' : 'Transferência salva');
        }
        if (!name) return toast('Informe uma descrição.');
        if (repeat && !editing) {
            const first = dateValue();
            const rule = {name, type: mode, amount, variableAmount: false, dayOfMonth: Number(first.slice(8)),
                accountId: Number($('#f-account', sheet).value), paymentMethodId: nextId($('#f-method', sheet).value), categoryId,
                active: true, startMonth: first.slice(0, 7), endMonth: $('#f-repeat-end', sheet).value || null};
            safeStorage.set('lastAccount', String(rule.accountId));
            return run(() => api('/recurring', {method: 'POST', body: rule}), 'Pagamento recorrente criado');
        }
        const body = {
            name, amount, type: mode, categoryId, status,
            date: dateValue(),
            accountId: Number($('#f-account', sheet).value),
            paymentMethodId: nextId($('#f-method', sheet).value),
            description: $('#f-desc', sheet).value.trim() || null,
            tags: parseTags($('#f-tags', sheet).value)
        };
        if (!editing && mode === 'EXPENSE' && installments() > 1) {
            const slots = [];
            for (let i = 0; i < plan.length; i++) {
                const when = brToIso(plan[i].date);
                if (!when) return toast(T('Parcela {}: informe uma data válida.').replace('{}', i + 1));
                const cents = planCents(plan[i].amount);
                if (cents != null && !(cents > 0)) return toast(T('Parcela {}: o valor deve ser maior que zero.').replace('{}', i + 1));
                slots.push({date: when, status: plan[i].status, amount: cents == null ? null : cents / 100});
            }
            const {total, blank, shares} = planShares();
            if (perInstallment) {
                // every installment gets its amount spelled out; the purchase total is their sum
                slots.forEach((slot, i) => { slot.amount = shares[i] / 100; });
                body.amount = total / 100;
            } else {
                if (!blank && shares.reduce((s, v) => s + v, 0) !== total) return toast(T('A soma das parcelas é diferente do total da compra.'));
                if (blank && shares.some(v => v <= 0)) return toast(T('O valor é pequeno demais para tantas parcelas.'));
            }
            body.installmentPlan = slots;
        }
        safeStorage.set('lastAccount', String(body.accountId));
        run(() => api(editing ? `/expenses/${item.id}` : '/expenses', {method: editing ? 'PUT' : 'POST', body}),
            editing ? 'Lançamento atualizado' : 'Lançamento salvo');
    };
}

function openCategorySheet(cat, newKind = null) {
    const kind = cat ? cat.kind : (newKind || state.catKind || 'EXPENSE');
    const hasChildren = !!cat && state.categories.some(c => c.parentId === cat.id);
    const parents = state.categories.filter(c => c.kind === kind && !c.parentId && (!cat || c.id !== cat.id));
    const otherName = kind === 'EXPENSE' ? 'Receitas' : 'Despesas';
    const sheet = openSheet(`
        <h2>${cat ? (kind === 'INCOME' ? 'Editar categoria de receita' : 'Editar categoria de despesa') : (kind === 'INCOME' ? 'Nova categoria de receita' : 'Nova categoria de despesa')}</h2>
        <form id="cat-form" novalidate>
            <div class="field"><label for="c-name">Nome</label><input id="c-name" maxlength="60" value="${esc(cat?.name)}"></div>
            <div class="field"><label>Cor</label><div class="swatches" id="c-colors"></div></div>
            <div class="field"><label for="c-parent">Subcategoria de</label>
                <select id="c-parent" ${hasChildren ? 'disabled' : ''}>${options(parents, cat?.parentId, {none: 'Nenhuma (categoria principal)'})}</select>
                ${hasChildren ? '<span class="small muted">Esta categoria tem subcategorias, então não pode ficar dentro de outra.</span>' : ''}</div>
            <div class="field"><label>Ícone</label><div class="icon-picker" id="c-icons"></div>
                ${nativeDatePicker ? '<input id="c-emoji" class="emoji-input" maxlength="16" placeholder="ou um emoji, ex.: 🐶" autocomplete="off" aria-label="Emoji">' : ''}</div>
            <div class="form-actions">
                ${cat ? '<button type="button" class="btn danger" id="c-del">Excluir</button>' : ''}
                <button type="submit" class="btn primary">Salvar</button>
            </div>
            ${cat ? `<div class="form-actions sub-actions"><button type="button" class="btn" id="c-copy">${ico('copy')} ${kind === 'EXPENSE' ? 'Copiar para Receitas' : 'Copiar para Despesas'}</button></div>` : ''}
        </form>`);
    const colorOf = colorPicker(sheet, '#c-colors', cat?.color || '#6750A4');
    let icon = iconKey(cat?.icon) || cat?.icon || 'tag';
    const paintIcons = () => {
        // a stored or typed emoji is shown first; the picker's own icons follow
        const choices = PICKABLE_ICONS.includes(icon) ? PICKABLE_ICONS : [icon, ...PICKABLE_ICONS];
        $('#c-icons', sheet).innerHTML = choices.map(k =>
            `<button type="button" class="icon-opt ${k === icon ? 'active' : ''}" data-icon="${esc(k)}" aria-label="${esc(k)}">${ico(k)}</button>`).join('');
        $$('.icon-opt', sheet).forEach(b => b.onclick = () => { icon = b.dataset.icon; paintIcons(); });
    };
    paintIcons();
    const emoji = $('#c-emoji', sheet);
    if (emoji) emoji.oninput = () => {
        const typed = emoji.value.trim();
        if (typed) { icon = typed; paintIcons(); }
    };
    if (cat) {
        $('#c-copy', sheet).onclick = () => run(() => api(`/categories/${cat.id}/copy`, {method: 'POST'}), `Copiada para ${otherName}`);
        $('#c-del', sheet).onclick = async () => {
            if (await confirmDialog(`Excluir a categoria “${cat.name}”?`, {okLabel: 'Excluir'}))
                run(() => api(`/categories/${cat.id}`, {method: 'DELETE'}), 'Categoria excluída');
        };
    }
    $('#cat-form', sheet).onsubmit = e => {
        e.preventDefault();
        const name = $('#c-name', sheet).value.trim();
        if (!name) return toast('Informe o nome da categoria.');
        const body = {name, icon, color: colorOf(), kind, parentId: hasChildren ? null : nextId($('#c-parent', sheet).value)};
        run(() => api(cat ? `/categories/${cat.id}` : '/categories', {method: cat ? 'PUT' : 'POST', body}), 'Categoria salva');
    };
}

/**
 * Budget form. {@code target} is a category id (edit), null (new, pick a category) or 'total' (the overall monthly
 * limit). A limit applies from the viewed month on, or only to that month.
 */
function openBudgetSheet(target) {
    const budgetView = state.budgetCurrency || currencyCode();
    const isTotal = target === 'total';
    const s = state.summaryAll;
    const budgeted = new Map(s.categories.filter(c => c.budget != null).map(c => [c.categoryId, c]));
    const choices = target && !isTotal ? state.categories.filter(c => c.id === target) : orderedCategories('EXPENSE').filter(c => !budgeted.has(c.id));
    const currentBase = isTotal ? s.totalBudgetBase : (target ? budgeted.get(target)?.budgetBase : null);
    const exists = currentBase != null;
    const monthName = monthLabel(state.month);
    const sheet = openSheet(`
        <h2>${isTotal ? 'Limite geral do mês' : exists ? 'Editar orçamento' : 'Novo orçamento'}</h2>
        <form id="b-form" novalidate>
            ${isTotal ? '' : `<div class="field"><label for="b-cat">Categoria</label>
                <select id="b-cat" ${target ? 'disabled' : ''}>${choices.map(c => `<option value="${c.id}">${esc(catLabel(c))}</option>`).join('')}</select></div>`}
            <div class="field"><label for="b-currency">Moeda</label><select id="b-currency">${currencyOptions(budgetView)}</select></div>
            <div class="field"><label for="b-amount" id="b-amount-label">Limite mensal (${esc(currencySymbol())})</label>
                <input id="b-amount" inputmode="numeric" placeholder="0,00" value="${exists ? esc(amountFormat().format(Number(currentBase))) : ''}"></div>
            <div class="field"><label for="b-scope">Vale para</label>
                <select id="b-scope"><option value="FROM_MONTH">${esc(monthName)} e os meses seguintes</option><option value="ONLY_MONTH">Só ${esc(monthName)}</option></select>
                <span class="small muted">Os meses anteriores não mudam.</span></div>
            <div class="form-actions">
                ${exists ? '<button type="button" class="btn danger" id="b-del">Remover</button>' : ''}
                <button type="submit" class="btn primary">Salvar</button>
            </div>
        </form>`);
    bindAmountInput($('#b-amount', sheet));
    $('#b-currency', sheet).onchange = e => { $('#b-amount-label', sheet).textContent = T(`Limite mensal (${currencySymbol(e.target.value)})`); };
    const base = () => isTotal ? '/budgets/total' : `/budgets/${target || Number($('#b-cat', sheet).value)}`;
    if (exists) {
        $('#b-del', sheet).onclick = async () => {
            if (await confirmDialog(`Remover o limite a partir de ${monthName}? Os meses anteriores não mudam.`, {okLabel: 'Remover'}))
                run(() => api(`${base()}?month=${state.month}`, {method: 'DELETE'}), 'Limite removido');
        };
    }
    $('#b-form', sheet).onsubmit = e => {
        e.preventDefault();
        const amount = parseAmount($('#b-amount', sheet).value);
        if (!(amount > 0)) return toast('Informe um limite maior que zero.');
        run(() => api(`${base()}?month=${state.month}`, {method: 'PUT', body: {amount, scope: $('#b-scope', sheet).value, currency: $('#b-currency', sheet).value}}), 'Orçamento salvo');
    };
}

/* ---------- Wiring ---------- */
$$('.nav-item').forEach(b => b.onclick = () => {
    state.tab = b.dataset.tab;
    state.sub = null;
    safeStorage.set('tab', state.tab);
    if (state.summary) render();
    window.scrollTo({top: 0});
});
$('#prev-month').onclick = () => { state.month = shiftMonth(state.month, -1); loadAll({keepScroll: false}); };
$('#next-month').onclick = () => { state.month = shiftMonth(state.month, 1); loadAll({keepScroll: false}); };
$('#month-label').onclick = () => { state.month = todayIso().slice(0, 7); loadAll({keepScroll: false}); };
$('#fab').onclick = () => { fabOpening = true; openTransactionSheet(null); fabOpening = false; };
$('#theme-btn').onclick = () => {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
    if (state.summary) render(); // the chart colours depend on the theme
};

$$('[data-ico]').forEach(el => { el.innerHTML = ico(el.dataset.ico); });
applyTheme(currentTheme());
$('#view').innerHTML = '<div class="stack"><div class="skeleton"></div><div class="skeleton"></div></div>';
loadAll();

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* PWA is optional */ });
}

/** Leaves the selection mode without re-rendering (used while another screen is being drawn). */
function setSelecting0() { state.sel.on = false; state.sel.items.clear(); }
