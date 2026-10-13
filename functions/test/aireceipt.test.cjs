// Receipt scan: what the model read, checked before it fills the sheet.
//
//   node functions/test/aireceipt.test.cjs
'use strict';
const R = require('../lib/aireceipt.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

const today = '2026-10-13';
const good = { is_receipt: true, vendor: '  Home   Hardware ', date: '2026-10-10', total: 84.749, tax: 9.75, category: 'materials', note: 'Squeegee rubbers and soap' };
eq(R.cleanReceipt(good, today), { isReceipt: true, vendor: 'Home Hardware', date: '2026-10-10', total: 84.75, tax: 9.75, category: 'materials', note: 'Home Hardware — Squeegee rubbers and soap' }, 'a good read, tidied');
eq(R.cleanReceipt({ ...good, tax: 90 }, today).tax, null, 'tax bigger than the total is dropped');
eq(R.cleanReceipt({ ...good, total: -3 }, today).total, null, 'a negative total is dropped');
eq(R.cleanReceipt({ ...good, total: null, tax: 5 }, today).tax, null, 'no total, no tax');
eq(R.cleanReceipt({ ...good, date: '2027-01-01' }, today).date, null, 'a day in the future is dropped');
eq(R.cleanReceipt({ ...good, date: '10/10/2026' }, today).date, null, 'only YYYY-MM-DD');
eq(R.cleanReceipt({ ...good, category: 'snacks' }, today).category, 'other', 'an unknown category is other');
eq(R.cleanReceipt({ is_receipt: false }, today), { isReceipt: false }, 'not a receipt');
eq(R.cleanReceipt(null, today), { isReceipt: false }, 'nothing read');
ok(/never guess a number/.test(R.SYSTEM) && /PST and QST/.test(R.SYSTEM), 'the model is told not to guess and to leave out PST/QST');
ok(R.SCHEMA.additionalProperties === false && R.SCHEMA.required.length === 7, 'a strict schema');
eq(R.SCHEMA.properties.category.enum, R.CATEGORIES, 'categories are the app\'s');

(async () => {
  const app = await import('../../app/src/lib/expenses.js');
  eq(app.EXPENSE_CATEGORIES.map((c) => c.key), R.CATEGORIES, 'the same categories the expense sheet has');
  console.log(`ai receipt: ${pass} passed, ${fail} failed`);
  if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
})();
