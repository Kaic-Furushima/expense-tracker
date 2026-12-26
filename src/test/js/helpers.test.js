// Unit tests for the pure helpers of the front end (T6). app.js is a browser script, so each helper is read from its
// source and run in its own context. Run with: node --test src/test/js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'main', 'resources', 'static', 'js', 'app.js'), 'utf8');

/** The source of a top-level helper: a one-line function or const, or a function up to its closing brace. */
function snippet(name) {
    const oneLine = new RegExp(`^const ${name} = .*$`, 'm').exec(source);
    if (oneLine) return oneLine[0];
    const start = source.search(new RegExp(`^function ${name}\\(`, 'm'));
    assert.notEqual(start, -1, `${name} not found in app.js`);
    const lineEnd = source.indexOf('\n', start);
    if (source.slice(start, lineEnd).trimEnd().endsWith('}')) return source.slice(start, lineEnd);
    return source.slice(start, source.indexOf('\n}', start) + 2);
}

/** Runs the named helpers in a fresh context and returns them (const helpers are only visible through an export). */
function load(names, globals = {}) {
    const context = vm.createContext({LANG: 'pt', LOCALE: 'pt-BR', catById: () => null, exports: {}, ...globals});
    const exported = names.map(name => `exports.${name} = ${name};`);
    vm.runInContext([...names.map(snippet), ...exported].join('\n'), context);
    return context.exports;
}

const helpers = load(['esc', 'cap', 'parseAmount', 'monthLabel', 'dayLabel', 'catLabel']);

test('parseAmount reads Brazilian, plain and negative numbers', () => {
    assert.equal(helpers.parseAmount('1.234,56'), 1234.56);
    assert.equal(helpers.parseAmount('1234,5'), 1234.5);
    assert.equal(helpers.parseAmount('1234.56'), 1234.56);
    assert.equal(helpers.parseAmount('R$ -10'), -10);
    assert.equal(helpers.parseAmount('abc'), 0, 'letras são ignoradas');
});

test('parseAmount reads English thousands when the app is in English', () => {
    const english = load(['parseAmount'], {LANG: 'en'});
    assert.equal(english.parseAmount('1,234'), 1234);
    assert.equal(english.parseAmount('1,234.5'), 1234.5);
});

test('esc escapes the characters that would break out of HTML', () => {
    assert.equal(helpers.esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
    assert.equal(helpers.esc(null), '');
});

test('monthLabel shows the month name capitalised, with the year', () => {
    assert.equal(helpers.monthLabel('2026-11'), 'Novembro 2026');
});

test('dayLabel shows the weekday, day and month without dots', () => {
    const label = helpers.dayLabel('2026-11-01');
    assert.match(label, /^[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/);
    assert.match(label, /01/);
    assert.doesNotMatch(label, /\./);
});

test('catLabel shows the parent before a subcategory', () => {
    const withParents = load(['catLabel'], {catById: id => (id === 1 ? {name: 'Pai'} : null)});
    assert.equal(withParents.catLabel({name: 'Filho', parentId: 1}), 'Pai › Filho');
    assert.equal(withParents.catLabel({name: 'Solta', parentId: null}), 'Solta');
    assert.equal(withParents.catLabel(null), 'Sem categoria');
});

test('money fields put the comma in by themselves, as a calculator does', () => {
    const {bindAmountInput, moneyText} = load(['amountFormat', 'moneyText', 'bindAmountInput']);
    const typing = (options, ...texts) => {
        let handler;
        const input = {value: '', addEventListener: (type, fn) => { handler = fn; }};
        bindAmountInput(input, options);
        return texts.map(text => { input.value = text; handler(); return input.value; });
    };
    assert.deepEqual(typing(undefined, '1', '12', '123', '1234', '123456'), ['0,01', '0,12', '1,23', '12,34', '1.234,56']);
    assert.deepEqual(typing(undefined, '12,3', 'abc', ''), ['1,23', '', ''], 'letters are ignored; empty stays empty');
    assert.deepEqual(typing(undefined, '-5'), ['0,05'], 'a plain amount has no sign');
    assert.deepEqual(typing({signed: true}, '-', '-1', '-1234', '-0,12-3', '5'), ['-', '-0,01', '-12,34', '-1,23', '0,05'], 'balances may be negative');
    assert.equal(moneyText(1234.5), '1.234,50');
    assert.equal(moneyText('12'), '12,00');
    assert.equal(moneyText(-3.2), '-3,20');
    assert.equal(moneyText(null), '');
    assert.equal(moneyText(''), '');
    assert.equal(helpers.parseAmount(moneyText(-1234.56)), -1234.56, 'what the field shows is read back');
});

test('the period list shows recurring payments up to a sensible date', () => {
    const {rangeDueEnd} = load(['pad', 'daysInMonth', 'dayInMonth', 'shiftMonth', 'addMonthsIso', 'rangeDueEnd']);
    const today = '2026-12-26';
    assert.equal(rangeDueEnd('', '', today, []), '2027-01-31', 'at least to the end of next month');
    assert.equal(rangeDueEnd('', '', today, [{date: '2027-02-04'}, {date: '2027-01-01'}]), '2027-02-04', 'as far as the last entry to pay');
    assert.equal(rangeDueEnd('', '', today, [{date: '2030-01-01'}]), '2027-12-26', 'at most a year');
    assert.equal(rangeDueEnd('2028-03-10', '', today, []), '2028-04-10', 'a start further ahead still shows something');
    assert.equal(rangeDueEnd('', '2027-06-30', today, []), '2027-06-30', 'the final date chosen');
    assert.equal(rangeDueEnd('', '2026-10-31', today, []), today, 'a period in the past asks until today');
    assert.equal(rangeDueEnd('', '2050-01-01', today, []), '2029-12-26', 'the forecast limit');
});
