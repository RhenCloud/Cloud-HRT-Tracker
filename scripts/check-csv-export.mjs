/**
 * The CSV export escapes its cells.
 *
 * The export used to join columns with a bare comma, so a value containing a comma
 * or a newline would shift every column after it, and a value beginning with `=`
 * would reach Excel as a formula. Neither can happen with today's enum-and-number
 * columns, which is exactly why the regression would be invisible — pinned here so
 * a future free-text column cannot reopen it.
 *
 * The test targets `csvCell` directly rather than the whole export service: the
 * service sits on top of the PDF/JSX half of the feature, and dragging that into a
 * check script would test the loader hook more than the escaping. The wiring is a
 * single `.map(csvCell)` in `src/services/export.ts`, asserted here by reading the
 * file, so a refactor that drops it fails too.
 *
 *   node --import ./scripts/lib/ts-hook-register.mjs \
 *     scripts/check-csv-export.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { csvCell } from '../src/utils/csv.ts';

const checks = [];
const check = (name, fn) => {
    try {
        fn();
        checks.push({ name, ok: true });
    } catch (error) {
        checks.push({ name, ok: false, error });
    }
};

check('plain values pass through untouched', () => {
    assert.equal(csvCell('injection - EV'), 'injection - EV');
    assert.equal(csvCell(5), '5');
    assert.equal(csvCell(0), '0', 'zero is a value, not a missing one');
    assert.equal(csvCell(''), '');
});

check('null and undefined are the empty cell', () => {
    assert.equal(csvCell(null), '');
    assert.equal(csvCell(undefined), '');
});

check('a comma-bearing value is quoted', () => {
    assert.equal(csvCell('pg/ml,weird'), '"pg/ml,weird"');
});

check('a quote-bearing value is quoted with the quote doubled', () => {
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
});

check('a newline-bearing value is quoted, so it cannot add a row', () => {
    assert.equal(csvCell('one\ntwo'), '"one\ntwo"');
    assert.equal(csvCell('one\r\ntwo'), '"one\r\ntwo"');
});

check('a formula-shaped value is defused with a leading apostrophe', () => {
    assert.equal(csvCell('=1+1'), "'=1+1");
    assert.equal(csvCell('+cmd'), "'+cmd");
    assert.equal(csvCell('-2'), "'-2", 'even a negative number as text is defused — numbers arrive as numbers');
    assert.equal(csvCell('@sum'), "'@sum");
    assert.equal(csvCell('\t=1'), "'\t=1", 'a leading tab does not smuggle the formula past the first character');
});

check('the apostrophe and the quoting compose correctly', () => {
    // Defused first, then quoted for its comma: the apostrophe must survive inside.
    assert.equal(csvCell('=1,2'), `"'=1,2"`);
});

check('digits and ordinary text are not defused', () => {
    assert.equal(csvCell('5'), '5');
    assert.equal(csvCell('pg/ml'), 'pg/ml');
    assert.equal(csvCell('a=b'), 'a=b', 'only a leading trigger character matters');
});

check('the export service routes every cell through the escaping', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/services/export.ts', import.meta.url)), 'utf8');
    assert.ok(source.includes('r.map(csvCell)'), 'the row join is the escaping one');
    assert.ok(!/rows\.map\(r => r\.join\(','\)\)/.test(source), 'the bare join is gone');
});

const failed = checks.filter((c) => !c.ok);
for (const c of checks) {
    console.log(`${c.ok ? 'ok' : 'FAIL'} ${c.name}${c.ok ? '' : ` — ${c.error?.message}`}`);
}
console.log(`\ncheck-csv-export: ${checks.length} checks, ${failed.length} failed`);
process.exit(failed.length === 0 ? 0 : 1);
