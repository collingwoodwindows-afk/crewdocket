// Who marked it paid — the trail reads `paidBy`, and says the method in the
// app's own words.
//
// Every payment's trail row read "unknown": the store never stamped who
// marked a job or invoice paid, and the same-write fallback only works until
// the record is edited again. markJobPaid / markInvoicePaid / markJobDone /
// the auto-invoice now stamp `paidBy`; this pins that the read side uses it.
//
//   node scripts/audit-paid.test.mjs
import { auditForJob, auditForInvoice } from '../src/lib/audit.js';

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}

const paidRow = (events) => events.find((e) => e.kind === 'paid' || /paid/i.test(e.label || ''));

// ─── 1. A stamped payment names the person ────────────────────────────────
{
  const job = {
    id: '7', date: '2026-10-06', total: 55, status: 'done', completedAt: '2026-10-06T18:00:00Z',
    payStatus: 'paid', paid: true, payMethod: 'etransfer',
    paidAt: '2026-10-06T20:37:31Z', paidBy: 'Dana Northfield',
    // Edited later — the old same-write rule alone would answer "unknown".
    lastEditedBy: 'Jules', lastEditedAt: '2026-10-07T09:00:00Z'
  };
  const row = paidRow(auditForJob(job, {}));
  ok(!!row, 'a paid job has a paid row');
  ok(row?.actorKnown === true && row?.actor === 'Dana Northfield', 'the paid row names who marked it paid, even after a later edit', JSON.stringify(row?.actor));
  ok(/e-transfer/i.test(String(row?.detail || '')) && !/Etransfer/.test(String(row?.detail || '')), 'the method reads "E-transfer", not "Etransfer"', row?.detail);
}

// ─── 2. An invoice too ────────────────────────────────────────────────────
{
  const inv = {
    id: '1002', num: 1002, date: '2026-10-06', total: 55, hst: 7.15, grand: 62.15,
    paid: true, payStatus: 'paid', payMethod: 'cash', cashCollector: 'Jules',
    paidAt: '2026-10-07T10:00:00Z', paidBy: 'Jules'
  };
  const row = paidRow(auditForInvoice(inv, {}));
  ok(row?.actorKnown === true && row?.actor === 'Jules', 'an invoice paid row names who marked it paid', JSON.stringify(row?.actor));
}

// ─── 3. Old records without the stamp still never guess ───────────────────
{
  const job = {
    id: '8', date: '2026-09-01', total: 40, status: 'done',
    payStatus: 'paid', paid: true, payMethod: 'cash',
    paidAt: '2026-09-01T20:00:00Z',
    lastEditedBy: 'Jules', lastEditedAt: '2026-09-05T09:00:00Z'
  };
  const row = paidRow(auditForJob(job, {}));
  ok(row && row.actorKnown === false, 'no paidBy and a later edit: the actor stays unknown, never the later editor');
}

console.log(`audit paid: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
