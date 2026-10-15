// Raising prices: neat rounding, which services and plans go up, the undo.
//
//   node scripts/price-raise.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as P from '../src/lib/priceRaise.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

eq('neat: quarters under $10, dollars under $100, fives above', [P.neatRound(6.3), P.neatRound(2.36), P.neatRound(57.75), P.neatRound(183.75), P.neatRound(0)], [6.25, 2.25, 58, 185, 0]);
eq('5% on the price book, neatly', [P.raiseRate(55, 5), P.raiseRate(2.25, 5), P.raiseRate(175, 5), P.raiseRate(12, 5)], [58, 2.25, 185, 13]);
eq('exactly, to the cent', [P.raiseRate(55, 5, { neat: false }), P.raiseRate(2.25, 5, { neat: false })], [57.75, 2.36]);
eq('rounding never takes a price down', P.raiseRate(2.25, 1), 2.25);
eq('no price, no raise', [P.raiseRate(0, 5), P.raiseRate(55, 0)], [0, 55]);
eq('percent typed: 0.5–50, "%" allowed', [P.parsePct('5'), P.parsePct('7.5%'), P.parsePct(' 3 '), P.parsePct('0'), P.parsePct('80'), P.parsePct('abc')].map((x) => (Number.isNaN(x) ? 'NaN' : x)), [5, 7.5, 3, 'NaN', 'NaN', 'NaN']);

const rows = [
  { id: 'mow', label: 'Mow', rate: '55', priced: true },
  { id: 'sod', label: 'Sod', rate: '2.25', priced: true },
  { id: 'new', label: 'No price yet', rate: '', priced: false },
  { id: 'gone', label: 'Removed', rate: '40', hidden: true },
  { id: 'big', label: 'Install', rate: '175' }
];
eq('the price book: priced and kept services only; unchanged ones dropped', P.bookRaise(rows, 5).map((c) => [c.id, c.from, c.to]), [['mow', 55, 58], ['big', 175, 185]]);

const series = [
  { id: 's1', active: true, total: 55, frequency: 'weekly' },
  { id: 's2', active: false, total: 90, frequency: 'monthly' },
  { id: 's3', active: true, total: 0, frequency: 'weekly' },
  { id: 's4', active: true, total: 120, frequency: 'monthly', deletedAt: 'x' },
  { id: 's5', active: true, total: 300, frequency: 'monthly' }
];
const plans = P.plansRaise(series, 5);
eq('standing plans: running ones with a price', plans.map((c) => [c.id, c.from, c.to]), [['s1', 55, 58], ['s5', 300, 315]]);
eq('what it adds a year', P.yearlyGain(plans, series, (f) => (f === 'weekly' ? 52 : 12)), 3 * 52 + 15 * 12);
const up = P.applyPlans(series, plans, { at: 'T' });
eq('applied', up.map((s) => s.total), [58, 90, 0, 120, 315]);
const edited = up.map((s) => (s.id === 's5' ? { ...s, total: 320 } : s));
eq('undo puts back only the plans still at the raised price', P.applyPlans(edited, plans, { back: true }).map((s) => s.total), [55, 90, 0, 120, 320]);
ok(P.applyPlans(series, plans)[1] === series[1], 'untouched plans are the same objects');

// Wiring.
const settings = read('routes/Settings.svelte');
ok(/<PriceRaise rows=\{pbRows\} onraise=\{applyRaise\}/.test(settings), 'the price book has Raise prices');
ok(/editRow\(row, \{ rate: rateInput\(/.test(settings), 'the raise lands in the draft (the usual review and Save)');
ok(/\{#if allowed && !raiseOpen && !pbDirty && savedPriced\}/.test(settings), 'owner only, and only over saved prices');
ok(/const savedPriced = \$derived\(liveBook\.some\(r => !r\.hidden && r\.priced\)\)/.test(settings), '...read from the saved book, not the draft');
ok(/toast\.undo\(/.test(read('lib/PriceRaise.svelte')), 'raising plans can be undone');

console.log(`price raise: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
