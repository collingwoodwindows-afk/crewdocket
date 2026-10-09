// Sales tax for a period: the figure to report is the tax on every invoice
// dated in it (CRA counts tax when invoiced), split into paid and not yet
// paid; and the accountant's CSV.
//
//   node scripts/tax-report.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { taxSummary, invoicesCsv } from '../src/lib/taxReport.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

let pass = 0;
const failures = [];
const ok = (cond, name, detail = '') => { if (cond) pass++; else failures.push(name + (detail ? ' — ' + detail : '')); };
const eq = (name, got, want) => ok(JSON.stringify(got) === JSON.stringify(want), name, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const taxOf = (i) => (i.includeHst === false ? 0 : Number(i.hst) || 0);
const isPaid = (i) => i.paid === true;
const invs = [
  { num: 1001, date: '2026-07-03', total: 100, hst: 13, grand: 113, paid: true, paidAt: '2026-07-05T12:00:00Z', clientName: 'Hal Whitmore' },
  { num: 1002, date: '2026-08-10', total: 200, hst: 26, grand: 226, paid: false, clientName: 'Ann, "Annie" Ruiz' },
  { num: 1003, date: '2026-09-01', total: 50, includeHst: false, grand: 50, paid: true, clientName: '=HYPERLINK("x")' },
  { num: 1004, date: '2026-09-02', total: 80, hst: 10.4, grand: 90.4, paid: false, status: 'void' },
  null
];

const s = taxSummary(invs, taxOf, isPaid);
eq('tax to report: every invoice dated in the period, paid or not', s.tax, 39);
eq('of which collected', s.taxPaid, 13);
eq('of which clients have not paid yet', s.taxUnpaid, 26);
eq('sales before tax, tax-free invoices included', s.salesBeforeTax, 350);
eq('void invoices are not sales', [s.count, s.unpaidCount], [3, 1]);
eq('nothing in the period', taxSummary([], taxOf, isPaid), { tax: 0, taxPaid: 0, taxUnpaid: 0, salesBeforeTax: 0, count: 0, unpaidCount: 0 });

const csv = invoicesCsv(invs, { taxOf, isPaid, clientName: (i) => i.clientName, taxLabel: 'HST' });
const lines = csv.trim().split('\r\n');
eq('a header and one row per real invoice', lines.length, 4);
eq('the header names the tax', lines[0], 'Invoice,Date,Client,Before tax,HST,Total,Paid,Paid on');
eq('a paid invoice row', lines[1], '1001,2026-07-03,Hal Whitmore,100.00,13.00,113.00,yes,2026-07-05');
eq('commas and quotes in a name are escaped', lines[2], '1002,2026-08-10,"Ann, ""Annie"" Ruiz",200.00,26.00,226.00,no,');
ok(lines[3].includes(`"'=HYPERLINK(""x"")"`), 'a name that looks like a formula is kept as text', lines[3]);

const X = await import('../src/lib/expenses.js');
eq('tax inside a tax-included price', X.taxInside(113, 0.13), 13);
eq('…at 5%', X.taxInside(52.5, 0.05), 2.5);
eq('no rate or amount, no tax', [X.taxInside(0, 0.13), X.taxInside(100, 0), X.taxInside(100, 2)], [0, 0, 0]);
eq('receipt tax is never more than the spend', X.expenseTax({ amount: 10, tax: 50 }), 10);
eq('no tax given reads as none', X.expenseTax({ amount: 10 }), 0);
eq('credits add to the cent', X.sumExpenseTax([{ amount: 113, tax: 13 }, { amount: 10.1, tax: 1.16 }, { amount: 5 }]), 14.16);
const writes = read('lib/expenseWrites.js');
ok(/tax:\s+Math\.min\(Math\.max\(0,/.test(writes), 'the writer clamps the receipt tax between 0 and the spend');

const { expensesCsv } = await import('../src/lib/taxReport.js');
const xcsv = expensesCsv([
  { id: 2, date: '2026-09-02', category: 'fuel', note: 'Gas, truck', amount: 60, tax: 6.9, jobId: 4 },
  { id: 1, date: '2026-09-01', category: 'materials', note: '', amount: 113, tax: 13 },
  { id: 3, date: '2026-09-03', category: 'other', amount: 0 }
], { categoryLabel: (k) => ({ fuel: 'Fuel', materials: 'Materials & supplies' })[k] || 'Other', taxLabel: 'HST', jobLabel: (id) => 'Hal · Mow · ' + id }).trim().split('\r\n');
eq('expenses CSV: header, then oldest first, nothing empty', xcsv, ['Date,Category,Note,Amount,HST on receipt,Job', '2026-09-01,Materials & supplies,,113.00,13.00,', '2026-09-02,Fuel,"Gas, truck",60.00,6.90,Hal · Mow · 4']);

const admin = read('routes/Admin.svelte');
ok(/sumExpenseTax\(scopedExpenses\)/.test(admin) && /taxPeriod\.tax - taxCredits/.test(admin), 'the page nets expense tax off what is reported');
ok(!/not owed until they pay/.test(admin), 'the page no longer says unpaid tax is not owed');
ok(!/materials and fuel are not tracked/.test(admin), 'the copied P&L no longer says expenses are not tracked');
ok(/taxSummary\(scopedInvoices, hstOf, isInvoicePaid\)/.test(admin), 'the Profit page reports tax with its own per-invoice rule');
ok(/invoicesCsv\(/.test(admin), 'the accountant CSV is offered');

console.log(`tax report: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
