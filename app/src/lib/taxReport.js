// Sales tax for a period — what goes on a GST/HST (or GST + PST) return, and
// the invoice list an accountant asks for.
//
// CRA counts GST/HST when it is invoiced (or paid, if that comes first), not
// only once the client pays. So the figure to report for a period is the tax
// on every invoice DATED in it; how much of that clients have actually paid
// is shown beside it, because it is money the owner may still be waiting on.
// (A business on the Quick Method works from total sales instead — the
// "sales before tax" line is there for that, and for line 101 of the return.)
//
// Pure: the Profit page passes its own per-invoice tax rule (hstOf) and paid
// test, so this never disagrees with the figures beside it.

/**
 * @param {object[]} invoices invoices dated in the period
 * @param {(inv: object) => number} taxOf the page's per-invoice tax rule
 * @param {(inv: object) => boolean} isPaid
 */
export function taxSummary(invoices, taxOf, isPaid) {
  let tax = 0, taxPaid = 0, taxUnpaid = 0, salesBeforeTax = 0, count = 0, unpaidCount = 0;
  for (const i of Array.isArray(invoices) ? invoices : []) {
    if (!i || i.deleted === true || String(i.status || '').toLowerCase() === 'void') continue;
    const t = Number(taxOf(i)) || 0;
    const sub = Number(i.total);
    const before = Number.isFinite(sub) ? sub : Math.max(0, (Number(i.grand) || 0) - t);
    count++;
    salesBeforeTax += before;
    tax += t;
    if (isPaid(i)) taxPaid += t;
    else { taxUnpaid += t; unpaidCount++; }
  }
  const r = (n) => Math.round(n * 100) / 100;
  return { tax: r(tax), taxPaid: r(taxPaid), taxUnpaid: r(taxUnpaid), salesBeforeTax: r(salesBeforeTax), count, unpaidCount };
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  // A leading = + - @ would run as a formula in Excel; quote it as text.
  const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
  return /[",\r\n]/.test(safe) || safe !== s ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

/**
 * The period's invoices as CSV, oldest first: number, date, client, amount
 * before tax, tax, total, paid, paid on.
 * @param {object[]} invoices
 * @param {{ taxOf: Function, isPaid: Function, clientName: (inv) => string, taxLabel?: string }} opts
 */
export function invoicesCsv(invoices, { taxOf, isPaid, clientName, taxLabel = 'Tax' }) {
  const rows = [['Invoice', 'Date', 'Client', 'Before tax', taxLabel, 'Total', 'Paid', 'Paid on']];
  const list = (Array.isArray(invoices) ? invoices : [])
    .filter((i) => i && i.deleted !== true && String(i.status || '').toLowerCase() !== 'void')
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (Number(a.num ?? a.id) - Number(b.num ?? b.id)));
  for (const i of list) {
    const t = Number(taxOf(i)) || 0;
    const sub = Number(i.total);
    const before = Number.isFinite(sub) ? sub : Math.max(0, (Number(i.grand) || 0) - t);
    const grand = Number.isFinite(Number(i.grand)) && Number(i.grand) > 0 ? Number(i.grand) : before + t;
    const paidAt = i.paidAt ? String(typeof i.paidAt === 'string' ? i.paidAt : '').slice(0, 10) : '';
    rows.push([i.num ?? i.id, String(i.date || '').slice(0, 10), clientName(i) || '', before.toFixed(2), t.toFixed(2), grand.toFixed(2), isPaid(i) ? 'yes' : 'no', paidAt]);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * The period's expenses as CSV, oldest first: date, category, note,
 * amount, tax on the receipt, the job it was a cost of.
 * @param {object[]} expenses
 * @param {{ categoryLabel: Function, taxLabel?: string, jobLabel?: (id) => string }} opts
 */
export function expensesCsv(expenses, { categoryLabel, taxLabel = 'Tax', jobLabel = () => '' }) {
  const rows = [['Date', 'Category', 'Note', 'Amount', taxLabel + ' on receipt', 'Job']];
  const list = (Array.isArray(expenses) ? expenses : [])
    .filter((e) => e && Number(e.amount) > 0)
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (Number(a.id) - Number(b.id)));
  for (const e of list) {
    const amt = Math.round(Number(e.amount) * 100) / 100;
    const t = Math.min(Math.max(0, Number(e.tax) || 0), amt);
    rows.push([String(e.date || '').slice(0, 10), categoryLabel(e.category), e.note || '', amt.toFixed(2), t.toFixed(2), e.jobId != null ? jobLabel(e.jobId) : '']);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
