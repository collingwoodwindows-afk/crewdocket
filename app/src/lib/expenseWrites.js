// Expenses: the only writers. Money out that isn't crew pay; expenses.js
// holds the rules. Kept out of store.svelte.js because the store is on the
// boot path (scripts/mobile-standard.test.mjs boot-budget) and only the
// office ever logs a spend — ExpenseSheet and the Profit page load these.
import { patchData, viewerName } from './store.svelte.js';
import { todayISO } from './format.js';

/**
 * MONEY. Record a spend. WRITES: one row in `expenses[]`.
 * GUARANTEES: amount rounded to cents and refused unless positive; the day is
 * the operator's calendar day (same rule as the crew ledgers); an optional
 * jobId ties it to that job's cost.
 * @throws with a sentence when the spend can't be saved.
 */
export async function createExpense({ amount, category = 'other', note = '', date = null, jobId = null, tax = 0 } = {}) {
  const amt = Math.round(Number(amount) * 100) / 100;
  const day = date || todayISO();
  if (!Number.isFinite(amt) || amt <= 0) throw new Error('Put in what it cost.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) throw new Error('Pick the day it was spent.');
  const nowIso = new Date().toISOString();
  const rec = {
    id:        (Date.now() * 100) + Math.floor(Math.random() * 100),
    date:      day,
    amount:    amt,
    // The tax on the receipt (an input tax credit), never more than the spend.
    tax:       Math.min(Math.max(0, Math.round((Number(tax) || 0) * 100) / 100), amt),
    category:  String(category || 'other'),
    note:      String(note || '').trim().slice(0, 200),
    jobId:     jobId == null || jobId === '' ? null : jobId,
    createdAt: nowIso,
    createdBy: viewerName()
  };
  await patchData((raw) => ({ expenses: [...(raw.expenses || []), rec] }));
  return rec;
}

/**
 * MONEY. Remove a spend logged in error. WRITES: `expenses[]` minus the row.
 * @throws if the id isn't found (a miss never rewrites the list).
 */
export async function deleteExpense(id) {
  if (id == null) throw new Error('deleteExpense: id required');
  let removed = null;
  await patchData((raw) => {
    const arr = Array.isArray(raw.expenses) ? raw.expenses : [];
    removed = arr.find((e) => e?.id === id) || null;
    if (!removed) throw new Error('That expense is already gone.');
    return { expenses: arr.filter((e) => e?.id !== id) };
  });
  return removed;
}

/** MONEY. Undo for deleteExpense: the exact row goes back, once. */
export async function restoreExpense(snapshot) {
  if (!snapshot || snapshot.id == null) throw new Error('Nothing to restore');
  await patchData((raw) => {
    const rows = Array.isArray(raw.expenses) ? raw.expenses : [];
    if (rows.some((e) => e?.id === snapshot.id)) return {};
    return { expenses: [...rows, snapshot] };
  });
}
