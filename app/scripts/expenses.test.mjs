// Expenses — money out that isn't crew pay, and what it does to profit.
//
// The Profit page could only subtract the crew: a business that spent $400 on
// mulch read "100% margin". This pins the expense math, the job-cost
// subtraction, and that the data layer, rules, backup and Profit page all
// carry the new collection.
//
//   node scripts/expenses.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  EXPENSE_CATEGORIES, categoryLabel, expenseAmount, sumExpenses, expensesBetween,
  jobExpenses, byCategory, expenseProblem, parseAmount
} from '../src/lib/expenses.js';
import { jobEconomics } from '../src/lib/jobcost.js';
import { COLLECTIONS } from '../src/lib/data/core.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

let pass = 0;
const failures = [];
const ok = (cond, name, detail = '') => { if (cond) pass++; else failures.push(name + (detail ? ' — ' + detail : '')); };
const eq = (name, got, want) => ok(Object.is(got, want) || got === want, name, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ─── 1. The pure math ─────────────────────────────────────────────────────
const list = [
  { id: 1, date: '2026-10-01', amount: 120.5, category: 'materials', jobId: 3 },
  { id: 2, date: '2026-10-05', amount: '40', category: 'fuel' },
  { id: 3, date: '2026-09-28', amount: 75.25, category: 'materials', jobId: 3 },
  { id: 4, date: '2026-10-06', amount: 0, category: 'other' },
  { id: 5, date: 'not a date', amount: 10, category: 'fuel' },
  { id: 6, date: '2026-10-07', amount: 19.99, category: 'mystery' }
];
eq('amounts round to cents', expenseAmount({ amount: 12.345 }), 12.35);
eq('a zero or junk amount is 0', expenseAmount({ amount: 'x' }), 0);
eq('sums to the cent', sumExpenses(list), 265.74);
eq('a date range is inclusive', expensesBetween(list, '2026-10-01', '2026-10-06').length, 3);
eq('open ends work', expensesBetween(list, null, '2026-09-30').length, 1);
eq('a bad date is never in a range', expensesBetween(list).some((e) => e.id === 5), false);
eq("a job's costs are found by id", jobExpenses(list, '3').length, 2);
eq('no job, no costs', jobExpenses(list, null).length, 0);
{
  const cats = byCategory(list);
  eq('categories biggest first', cats[0].key, 'materials');
  eq('…with their totals', cats[0].total, 195.75);
  ok(cats.some((c) => c.key === 'other' && c.total === 19.99), 'an unknown category counts as Other');
  ok(!cats.some((c) => c.total === 0), 'empty categories are left out');
}
eq('labels read in words', categoryLabel('disposal'), 'Dump & disposal');
eq('an unknown key reads Other', categoryLabel('nope'), 'Other');
ok(EXPENSE_CATEGORIES.length >= 6, 'there is a real list of categories');
eq('"$1,250.5" parses', parseAmount('$1,250.5'), 1250.5);
ok(Number.isNaN(parseAmount('')), 'empty is not a number');
eq('a good spend has no problem', expenseProblem({ amount: '12.50', date: '2026-10-08', category: 'fuel' }), '');
ok(/cost/.test(expenseProblem({ amount: '0', date: '2026-10-08' })), 'a $0 spend is refused, in words');
ok(/day/.test(expenseProblem({ amount: '5', date: '' })), 'a missing day is refused');

// ─── 2. Job costing subtracts the job's own costs ─────────────────────────
{
  const job = { id: 3, total: 300, status: 'done', cleaner: '' };
  const base = jobEconomics(job);
  const costed = jobEconomics(job, 195.75);
  eq('costs come off gross profit', Math.round((base.grossProfit - costed.grossProfit) * 100) / 100, 195.75);
  eq('…and are named', costed.costs, 195.75);
  eq('no costs, nothing changes', jobEconomics(job).costs, 0);
}

// ─── 3. The new collection is carried everywhere it must be ───────────────
eq('the data layer has an expenses collection', COLLECTIONS.expenses, 'expenses');
ok(/'expenses'/.test(read('lib/data/backends.js').match(/CREW_HIDDEN = new Set\(\[[^\]]*\]\)/)?.[0] || ''), 'crew phones never subscribe to it');
const store = read('lib/store.svelte.js');
ok(/if \(want\('expenses'\)\)\s+store\.expenses = L\.rows\('expenses'\)/.test(store), 'the store loads it');
const writes = read('lib/expenseWrites.js');
ok(/export async function createExpense\(/.test(writes) && /export async function deleteExpense\(/.test(writes), 'the app can add and remove one');
ok(!/function createExpense\(/.test(store), 'the writers stay off the boot path (not in the store)');
ok(/key: 'expenses'/.test(read('lib/backup.js')), 'backup includes it');
const rules = readFileSync(join(ROOT, 'firestore.rules'), 'utf8');
ok(/match \/expenses\/\{id\}\s*\{\s*allow read, write: if manager\(o\); \}/.test(rules), 'rules: the office reads and writes expenses, crew cannot');
const admin = read('routes/Admin.svelte');
ok(/expensesTotal/.test(admin) && /revenueCollected - cleanerPayoutsCollected - salesCommissionsCollected - bonusesNet - expensesTotal/.test(admin), 'Profit subtracts the period\'s expenses');

console.log(`expenses: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
