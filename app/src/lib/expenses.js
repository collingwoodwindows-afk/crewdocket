// expenses.js — money OUT that isn't crew pay: materials, fuel, dump fees,
// equipment. Until this existed the Profit page could only subtract the crew,
// so a business that spent $400 on mulch read "100% margin".
//
// One record per spend:
//   { id, date: 'YYYY-MM-DD', amount: 12.5, category: 'materials',
//     note: 'Mulch, 20 bags', jobId?: 3, createdAt, createdBy }
// A spend tied to a job (jobId) is that job's cost — job costing subtracts it
// (jobcost.js jobEconomics). Every spend in a period comes off that period's
// profit (routes/Admin.svelte). Pure: no store, no runes, testable in node.

export const EXPENSE_CATEGORIES = Object.freeze([
  Object.freeze({ key: 'materials', label: 'Materials & supplies' }),
  Object.freeze({ key: 'fuel',      label: 'Fuel' }),
  Object.freeze({ key: 'disposal',  label: 'Dump & disposal' }),
  Object.freeze({ key: 'equipment', label: 'Equipment & repairs' }),
  Object.freeze({ key: 'vehicle',   label: 'Vehicle' }),
  Object.freeze({ key: 'insurance', label: 'Insurance & licences' }),
  Object.freeze({ key: 'marketing', label: 'Advertising' }),
  Object.freeze({ key: 'other',     label: 'Other' })
]);

const BY_KEY = new Map(EXPENSE_CATEGORIES.map((c) => [c.key, c]));

/** "Materials & supplies" for 'materials'; an unknown key reads "Other". */
export function categoryLabel(key) {
  return BY_KEY.get(String(key || ''))?.label || 'Other';
}

/** The spend in dollars, rounded to cents; anything unreadable is 0. */
export function expenseAmount(e) {
  const n = Number(e?.amount);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

/**
 * The sales tax printed on the receipt — what the business can claim back
 * (an input tax credit). Never more than the spend itself; 0 when not given.
 */
export function expenseTax(e) {
  const n = Number(e?.tax);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.round(n * 100) / 100, expenseAmount(e));
}

/** Tax on a list of spends, to the cent. */
export function sumExpenseTax(list) {
  let cents = 0;
  for (const e of list || []) cents += Math.round(expenseTax(e) * 100);
  return cents / 100;
}

/** The tax inside a tax-included amount at a rate: 113 at 13% → 13. */
export function taxInside(amount, rate) {
  const a = Number(amount), r = Number(rate);
  if (!Number.isFinite(a) || a <= 0 || !Number.isFinite(r) || r <= 0 || r > 0.5) return 0;
  return Math.round((a - a / (1 + r)) * 100) / 100;
}

/** Sum of a list of spends, to the cent. */
export function sumExpenses(list) {
  let cents = 0;
  for (const e of list || []) cents += Math.round(expenseAmount(e) * 100);
  return cents / 100;
}

/** Spends dated between two ISO days, inclusive. Either end may be null. */
export function expensesBetween(list, fromISO = null, toISO = null) {
  return (list || []).filter((e) => {
    const d = String(e?.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    if (fromISO && d < fromISO) return false;
    if (toISO && d > toISO) return false;
    return true;
  });
}

/** The spends booked against one job (ids compared as strings). */
export function jobExpenses(list, jobId) {
  if (jobId == null || jobId === '') return [];
  const k = String(jobId);
  return (list || []).filter((e) => e?.jobId != null && String(e.jobId) === k);
}

/** Totals per category, biggest first; categories with nothing are left out. */
export function byCategory(list) {
  const rows = new Map();
  for (const e of list || []) {
    const amt = expenseAmount(e);
    if (!amt) continue;
    const key = BY_KEY.has(e?.category) ? e.category : 'other';
    const row = rows.get(key) || { key, label: categoryLabel(key), total: 0, count: 0 };
    row.total = Math.round((row.total + amt) * 100) / 100;
    row.count += 1;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.total - a.total);
}

/** Why a spend can't be saved, in a sentence — or '' when it can. */
export function expenseProblem({ amount, date, category } = {}) {
  const n = Number(String(amount ?? '').replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return 'Put in what it cost.';
  if (n > 1_000_000) return 'That amount is over a million — check the number.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return 'Pick the day it was spent.';
  if (category && !BY_KEY.has(category)) return 'Pick what it was for.';
  return '';
}

/** "$12.50" typed as "12.5", "$12.50" or "1,250" → a number, or NaN. */
export function parseAmount(input) {
  const s = String(input ?? '').replace(/[$,\s]/g, '');
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}
