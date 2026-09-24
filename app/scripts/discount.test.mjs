// Discount math — the rule that decides what a customer is actually charged.
// Regression guard for the 2026-07-31 overcharge bug: discount rows are stored
// as POSITIVE magnitudes, so an unfiltered reduce ADDED them to the bill
// ($400 job with $25 off billed $425), and the "fix" of filtering them out
// silently dropped the discount instead of applying it.
// Run: node v2/scripts/discount.test.mjs
import { subtotalOf, subtotalBreakdown, discountValueOf } from '../src/lib/format.js';

let pass = 0, fail = 0;
function t(name, rows, want) {
  const got = subtotalOf(rows);
  if (Math.abs(got - want) < 0.005) { pass++; }
  else { fail++; console.log('FAIL:', name, '— want', want, 'got', got); }
}

t('flat $25 off a $400 job',        [{ description: 'Clean', qty: 1, rate: 400, amount: 400 }, { kind: 'discount', rate: 25, amount: 25 }], 375);
t('10% off a $1,200 job',           [{ description: 'Clean', qty: 1, rate: 1200, amount: 1200 }, { kind: 'discount', percent: true, rate: 10, amount: 0 }], 1080);
t('no discount is unchanged',       [{ description: 'Clean', qty: 2, rate: 150, amount: 300 }], 300);
t('legacy {desc, price} shape',     [{ desc: 'Clean', qty: 2, price: 160 }], 320);
t('qty x rate with no amount',      [{ description: 'Windows', qty: 3, rate: 40 }], 120);
t('discount larger than the job',   [{ description: 'x', qty: 1, rate: 50, amount: 50 }, { kind: 'discount', rate: 80, amount: 80 }], 0);
t('two discounts stack flat',       [{ description: 'x', qty: 1, rate: 500, amount: 500 }, { kind: 'discount', rate: 50, amount: 50 }, { kind: 'discount', rate: 25, amount: 25 }], 425);
t('percent never compounds',        [{ description: 'x', qty: 1, rate: 1000, amount: 1000 }, { kind: 'discount', percent: true, rate: 10, amount: 0 }, { kind: 'discount', percent: true, rate: 10, amount: 0 }], 800);
t('empty list',                     [], 0);
t('commercial $0 scope lines',      [{ description: 'Scope note', qty: 1, rate: 0, amount: 0 }], 0);

// The breakdown must explain itself: gross - discount === subtotal.
{
  const b = subtotalBreakdown([{ description: 'x', qty: 1, rate: 400, amount: 400 }, { kind: 'discount', rate: 25, amount: 25 }]);
  if (b.gross === 400 && b.discount === 25 && b.subtotal === 375) pass++;
  else { fail++; console.log('FAIL: breakdown parts —', JSON.stringify(b)); }
}
// A percent row's displayed magnitude resolves against gross, not its own rate.
{
  const v = discountValueOf({ kind: 'discount', percent: true, rate: 10 }, 1200);
  if (Math.abs(v - 120) < 0.005) pass++;
  else { fail++; console.log('FAIL: discountValueOf percent — want 120 got', v); }
}

console.log(`\ndiscount math: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
