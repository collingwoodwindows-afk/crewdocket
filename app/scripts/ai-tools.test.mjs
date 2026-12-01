// Ask CrewDocket, the app's tools: lookups answer from the app's own data
// with the screens' own math; write tools are checked and worded as Confirm
// cards and never write.
//
//   node scripts/ai-tools.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as T from '../src/lib/aiTools.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

const today = '2026-10-13';
const ctx = {
  today,
  clients: [
    { id: 1, name: 'Hal Whitmore', phone: '(705) 555-0123', address: '14 Birch Lane', email: 'hal@x.ca', notes: 'Side gate sticks', access: ['Gate code 1234'] },
    { id: 2, name: 'Priya Nand', phone: '(705) 555-0181', address: '22 Orchard Cres' },
    { id: 3, name: 'Theo Brandt', phone: '(705) 555-0192', address: '9 Mill St' },
    { id: 4, name: 'Pat Priya-Smith', phone: '' },
    { id: 9, name: 'Lead Person', type: 'lead' }
  ],
  jobs: [
    { id: 1, clientId: 1, date: '2026-10-06', time: '10:00', service: 'Mow · standard lot', total: 55, cleaner: 'Jules', status: 'done', completedAt: 'x', paid: true },
    { id: 2, clientId: 1, date: '2026-10-09', service: 'Mow · standard lot', total: 55, cleaner: 'Jules', status: 'done', completedAt: 'x' },
    { id: 5, clientId: 2, date: '2026-10-16', time: '08:30', service: 'Mow · standard lot', total: 55, cleaner: 'Jules', status: 'confirmed' },
    { id: 6, clientId: 3, date: '2026-10-16', time: '10:00', service: 'Core aeration', total: 90, cleaner: 'Marcus', status: 'scheduled' },
    { id: 7, clientId: 2, date: '2026-10-16', time: '15:30', service: 'Mulch', total: 170, cleaner: 'Jules', status: 'scheduled' },
    { id: 8, clientId: 3, date: '2026-10-17', service: 'Spring cleanup', total: 180, status: 'cancelled' },
    { id: 9, clientId: 3, date: '2026-09-20', service: 'Core aeration', total: 90, cleaner: 'Marcus', status: 'done', completedAt: 'x' }
  ],
  invoices: [
    { id: 1001, num: 1001, clientId: 1, date: '2026-10-06', grand: 62.15, paid: true, paidAt: '2026-10-07' },
    { id: 1002, num: 1002, clientId: 1, date: '2026-08-20', sentAt: '2026-08-20', grand: 62.15 },
    { id: 1003, num: 1003, clientId: 3, date: '2026-10-01', grand: 101.7, amountPaid: 50 },
    { id: 1004, num: 1004, clientId: 2, date: '2026-10-10', grand: 10, void: true }
  ],
  quotes: [
    { num: 2001, clientId: 2, status: 'sent', grand: 310, sentAt: '2026-10-08' },
    { num: 2002, clientId: 3, status: 'viewed', grand: 120, viewedAt: '2026-10-12', sentAt: '2026-10-11' },
    { num: 2003, clientId: 1, status: 'accepted', grand: 200, requestedDate: '2026-10-21' },
    { num: 2004, clientId: 1, status: 'declined', grand: 99 }
  ],
  leads: [{ id: 1, name: 'Wren Okafor', service: 'Fall cleanup', status: 'new', createdAt: '2026-10-12T10:00:00Z', referredBy: { name: 'Priya Nand' } }, { id: 2, name: 'Old', status: 'lost' }],
  expenses: [{ date: '2026-10-02', amount: 80, category: 'fuel', note: 'Truck' }, { date: '2026-10-05', amount: 240, category: 'materials', note: 'Mulch' }, { date: '2026-09-01', amount: 999, category: 'equipment' }],
  series: [{ clientId: 1, active: true, service: 'Mow · standard lot', total: 55, frequency: 'weekly', nextDate: '2026-10-20' }],
  book: [
    { key: 'mow-standard', label: 'Mow · standard lot', rate: 55, unit: 'per visit', priced: true },
    { key: 'sod-install', label: 'Sod supply and install', rate: 2.25, unit: 'per sq ft', priced: true },
    { key: 'spring-cleanup', label: 'Spring cleanup', rate: 60, unit: 'per hour', priced: true },
    { key: 'overseed', label: 'Overseeding', rate: 0, unit: 'per sq ft', priced: false },
    { key: 'old', label: 'Old', rate: 5, unit: 'flat', hidden: true }
  ],
  crew: [{ name: 'Jules', role: 'crew' }, { name: 'Marcus', role: 'crew' }],
  weatherFor: (d) => (d === '2026-10-14' ? { label: 'Rain', why: 'rain likely' } : null),
  workdays: [1, 2, 3, 4, 5],
  blocked: (c) => c.id === 3
};
const run = (n, i) => T.runTool(n, i, ctx);

// ── Lookups ────────────────────────────────────────────────────────────────
const s = run('search_clients', { query: 'priya' });
eq('search: best match first, leads left out', s.matches.map((m) => m.name), ['Priya Nand', 'Pat Priya-Smith']);
eq('…with what they owe and their next visit', [s.matches[0].owing, s.matches[0].next_visit], [0, '2026-10-16']);
eq('search by phone digits', run('search_clients', { query: '555-0192' }).matches.map((m) => m.id), [3]);
ok(/No customer matches/.test(run('search_clients', { query: 'zzz' }).note), 'nothing found says so');

const o = run('client_overview', { client_id: 1 });
eq('overview: lifetime, owing (paid and void bills left out), plan, access notes', [o.lifetime_billed, o.jobs_done, o.owing, o.unpaid_bills.map((b) => b.number), o.standing_plan.every, o.access],
  [110, 2, 62.15, [1002], 'weekly', ['Gate code 1234']]);
eq('…open quotes exclude declined', o.open_quotes.map((q) => q.number), [2003]);
ok(/No customer/.test(run('client_overview', { client_id: 77 }).error), 'an unknown customer is an error the model can act on');

const sch = run('schedule', { from: '2026-10-16', to: '2026-10-17' });
eq('schedule: in time order, cancelled left out, with addresses', sch.jobs.map((j) => [j.id, j.time, j.client]), [[5, '08:30', 'Priya Nand'], [6, '10:00', 'Theo Brandt'], [7, '15:30', 'Priya Nand']]);
eq('…and the day\'s total', [sch.count, sch.total], [3, 315]);
eq('one crew member\'s day', run('schedule', { from: '2026-10-16', to: '2026-10-16', crew: 'jules' }).jobs.map((j) => j.id), [5, 7]);
ok(/YYYY-MM-DD/.test(run('schedule', { from: 'friday', to: 'x' }).error), 'bad days are an error');

const m = run('money_owed', {});
eq('owed: oldest first, part-paid counts what\'s left, void and paid left out', m.bills.map((b) => [b.number, b.owing, b.days]), [[1002, 62.15, 54], [1003, 51.7, 12]]);
eq('…totals and aging', [m.total, m.over_30_days, m.over_60_days], [113.85, 62.15, 0]);
eq('only old bills', run('money_owed', { older_than_days: 30 }).bills.map((b) => b.number), [1002]);

const rev = run('revenue', { from: '2026-10-01', to: '2026-10-31', group_by: 'crew' });
eq('revenue: done work billed, payments received', [rev.jobs_done, rev.billed_before_tax, rev.payments_received], [2, 110, 62.15]);
eq('…by crew', rev.by, [{ name: 'Jules', jobs: 2, billed: 110 }]);
eq('by month, in order', run('revenue', { from: '2026-09-01', to: '2026-10-31', group_by: 'month' }).by.map((b) => b.name), ['2026-09', '2026-10']);

const p = run('pipeline', {});
eq('pipeline: new requests (with who referred them), quotes waiting, accepted to book', [p.new_requests, p.requests[0].referred_by, p.quotes_waiting, p.waiting_total, p.accepted_to_book.map((q) => [q.number, q.day_they_picked])],
  [1, 'Priya Nand', 2, 430, [[2003, '2026-10-21']]]);

const d = run('open_days', { from: '2026-10-14', count: 4 });
eq('open days: working days only, with load and forecast', d.days.map((x) => [x.date, x.jobs, x.forecast || '']), [['2026-10-14', 0, 'Rain, rain likely'], ['2026-10-15', 0, ''], ['2026-10-16', 3, ''], ['2026-10-19', 0, '']]);
eq('price book: hidden left out, unpriced has no price', run('price_book', {}).services.map((x) => [x.key, x.price]), [['mow-standard', 55], ['sod-install', 2.25], ['spring-cleanup', 60], ['overseed', null]]);
eq('crew', run('crew_list', {}).crew.map((c) => [c.name, c.jobs_next_7_days]), [['Jules', 2], ['Marcus', 1]]);
const ex = run('expenses_summary', { from: '2026-10-01', to: '2026-10-31' });
eq('expenses: by category, largest first', [ex.total, ex.by_category.map((c) => c.category)], [320, ['materials', 'fuel']]);
ok(/Unknown tool/.test(run('drop_tables', {}).error), 'an unknown tool is an error, not a crash');

// ── Confirm cards ──────────────────────────────────────────────────────────
const pv = (n, i) => T.previewFor(n, i, ctx);
const b = pv('book_job', { client_id: 2, date: '2026-10-20', time: '9:00', service: 'mow · standard lot', crew: 'jules' });
eq('book: the price-book name and price, the crew as written on the roster', [b.ok, b.input.service, b.input.total, b.input.cleaner, b.input.time], [true, 'Mow · standard lot', 55, 'Jules', '09:00']);
eq('…worded for the card', b.summary, 'Book Mow · standard lot for Priya Nand — Tue, Oct 20 at 9am · $55.00 · Jules');
eq('an hourly service isn\'t given a flat price', pv('book_job', { client_id: 2, date: '2026-10-20', service: 'Spring cleanup' }).input.total, 0);
eq('the owner\'s own price wins', pv('book_job', { client_id: 2, date: '2026-10-20', service: 'Spring cleanup', price: 240 }).input.total, 240);
ok(/search_clients first/.test(pv('book_job', { client_id: 99, date: '2026-10-20', service: 'x' }).error), 'book: an unknown customer');
ok(/passed/.test(pv('book_job', { client_id: 2, date: '2026-10-01', service: 'x' }).error), 'book: not in the past');
const nb = pv('book_job', { new_client: { name: 'Jen', phone: '705-555-0199', address: '12 Elm St' }, date: '2026-10-20', service: 'Windows', price: 180 });
ok(nb.ok && nb.input.clientId == null && nb.input.newClient.name === 'Jen' && nb.input.total === 180, 'book: a new customer rides on the same card (first name is enough)');
{ const tx = pv('send_text', { to_phone: '705-555-0177', to_name: 'Sarah', message: 'See you Thursday at 10!' }); ok(tx.ok && tx.input.clientId == null && tx.input.phone === '705-555-0177' && /Sarah/.test(tx.summary), 'text: a new customer can be texted by number on the same reply'); }
ok(!pv('send_text', { message: 'hi' }).ok, 'text: nobody to send to is refused');
ok(pv('book_job', { new_client: { phone: '705-555-0123' }, date: '2026-10-20', service: 'x' }).input.clientName === '705-555-0123', 'book: a number alone is a customer, named by the number');
ok(/new_client/.test(pv('book_job', { date: '2026-10-20', service: 'x' }).error), 'book: no customer at all says how to give one');
const nq = pv('create_quote', { new_client: { name: 'Jen' }, lines: [{ description: 'Gutters', qty: 1, price: 220 }] });
ok(nq.ok && nq.input.newClient && nq.input.clientName === 'Jen', 'quote: a new customer rides on the same card');
ok(/No one on the crew is called Bob/.test(pv('book_job', { client_id: 2, date: '2026-10-20', service: 'x', crew: 'Bob' }).error), 'book: an unknown crew member, with the real names');

const mv = pv('move_jobs', { job_ids: [5, 7], date: '2026-10-19' });
eq('move: several jobs', [mv.ok, mv.input.jobIds, mv.summary], [true, [5, 7], 'Move 2 jobs (Priya Nand, Priya Nand) to Mon, Oct 19']);
ok(/already done/.test(pv('move_jobs', { job_ids: [1], date: '2026-10-19' }).error), 'move: not a finished job');
ok(/one job at a time/.test(pv('move_jobs', { job_ids: [5, 7], date: '2026-10-19', time: '10:00' }).error), 'move: a new time only for one job');

ok(/Already a customer: Hal Whitmore/.test(pv('create_client', { name: 'H Whitmore', phone: '705 555 0123' }).error), 'new customer: the duplicate is named');
eq('new customer', pv('create_client', { name: 'Alex Moreau', phone: '613-555-0142' }).summary, 'Add Alex Moreau as a customer · 613-555-0142');

const q = pv('create_quote', { client_id: 2, lines: [{ service_key: 'sod-install', description: 'Sod out back', qty: 400 }, { service_key: 'overseed', description: 'Overseed', qty: 300 }, { description: 'Remove wasp nest', qty: 1 }] });
eq('quote: price-book prices only, unpriced and custom lines to price', q.input.items.map((x) => [x.description, x.rate, x.amount, x.serviceKey || null]), [['Sod out back', 2.25, 900, 'sod-install'], ['Overseed', 0, 0, 'overseed'], ['Remove wasp nest', 0, 0, null]]);
ok(/\$900\.00 before tax \(2 lines to price\)/.test(q.summary), 'quote: worded with what\'s left to price', q.summary);
ok(/No price-book service with key/.test(pv('create_quote', { lines: [{ service_key: 'gold', description: 'x', qty: 1 }] }).error), 'quote: a made-up key');

eq('paid', pv('mark_invoice_paid', { invoice_number: 1003, method: 'etransfer' }).summary, 'Mark bill #1003 (Theo Brandt) paid — $51.70 by e-transfer');
ok(/already paid/.test(pv('mark_invoice_paid', { invoice_number: 1001, method: 'cash' }).error), 'paid: not twice');
ok(/No bill #1004/.test(pv('mark_invoice_paid', { invoice_number: 1004, method: 'cash' }).error), 'paid: not a void bill');
ok(/opted out/.test(pv('send_text', { client_id: 3, message: 'hi' }).error), 'text: never to someone who opted out');
ok(/no mobile number/.test(pv('send_text', { client_id: 4, message: 'hi' }).error), 'text: needs a number');
eq('text', pv('send_text', { client_id: 2, message: 'See you Friday!' }).summary, 'Text Priya Nand: “See you Friday!”');
eq('expense', pv('log_expense', { amount: 84.5, category: 'fuel', note: 'Truck', tax: 9.72 }).summary, 'Log $84.50 for fuel — Truck (Tue, Oct 13) · $9.72 tax');
ok(/future/.test(pv('log_expense', { amount: 5, category: 'fuel', date: '2026-12-01' }).error), 'expense: not in the future');
ok(/already marked done/.test(pv('mark_job_done', { job_id: 1 }).error), 'done: not twice');
// ── Money and edits the assistant can now prepare (each behind a Confirm card) ──
ok(/already marked paid/.test(pv('mark_job_paid', { job_id: 1, method: 'cash' }).error), 'job paid: not twice');
ok(/Hal Whitmore paid — \$55\.00 by cash · Jules collected the cash/.test(pv('mark_job_paid', { job_id: 2, method: 'cash', cash_collector: 'jules' }).summary), 'job paid: cash with a collector');
ok(/No one on the crew/.test(pv('mark_job_paid', { job_id: 2, method: 'cash', cash_collector: 'Bob' }).error), 'job paid: unknown collector refused');
ok(/back to UNPAID/.test(pv('unmark_paid', { job_id: 1 }).summary), 'unpaid: a paid job');
ok(/already unpaid/.test(pv('unmark_paid', { job_id: 2 }).error), 'unpaid: not an unpaid job');
ok(/bill #1001 .* back to UNPAID/.test(pv('unmark_paid', { invoice_number: 1001 }).summary), 'unpaid: a bill by number');
ok(/clear who collected/.test(pv('set_cash_collector', { job_id: 1, collector: '' }).error || '') || /No one is set/.test(pv('set_cash_collector', { job_id: 1, collector: '' }).error || ''), 'collector: clearing when none is set says so');
ok(/Jules collected the cash/.test(pv('set_cash_collector', { job_id: 1, collector: 'Jules' }).summary), 'collector: set');
ok(/price \$70\.00 \(was \$55\.00\)/.test(pv('update_job', { job_id: 5, price: 70 }).summary), 'update job: price says what it was');
ok(/What should change/.test(pv('update_job', { job_id: 5 }).error), 'update job: nothing to change');
ok(/Cancel Priya Nand's Mulch/.test(pv('cancel_job', { job_id: 7 }).summary), 'cancel: a booked job');
ok(/done/.test(pv('cancel_job', { job_id: 1 }).error), 'cancel: not a finished job');
ok(/Update Hal Whitmore: phone → \(705\) 555-9999/.test(pv('update_client', { client_id: 1, phone: '(705) 555-9999' }).summary), 'update client');
ok(/Record \$300\.00 paid to Jules by e-Transfer/.test(pv('record_crew_payout', { crew: 'jules', amount: 300 }).summary), 'crew payout');
ok(/Take \$40\.00 off Marcus's pay — cash he kept/.test(pv('adjust_crew_pay', { crew: 'Marcus', amount: 40, kind: 'deduction', note: 'cash he kept' }).summary), 'crew deduction');
{ const r = T.runTool('payments', { job_ids: [1] }, ctx); ok(r.jobs.length === 1 && r.jobs[0].paid === true && r.jobs[0].bill_number === undefined || r.jobs[0].job_id === 1, 'payments: by job id'); }
{ const r = T.runTool('payments', { cash_collector: 'nobody' }, ctx); ok(r.note === 'Nothing matched.', 'payments: nothing matched says so'); }
ok(/Mark Priya Nand \(Fri, Oct 16\) confirmed with the customer/.test(pv('confirm_jobs', { job_ids: [5] }).summary) || /already confirmed/.test(pv('confirm_jobs', { job_ids: [5] }).error || ''), 'confirm: job 5 (already confirmed in the fixture is fine)');
ok(/Mark Theo Brandt \(Fri, Oct 16\) confirmed/.test(pv('confirm_jobs', { job_ids: [6] }).summary), 'confirm: a scheduled job');
ok(/Which jobs/.test(pv('confirm_jobs', { job_ids: [999] }).error), 'confirm: unknown job refused');
ok(/Put Marcus on 2 jobs/.test(pv('assign_crew', { job_ids: [5, 7], crew: 'marcus' }).summary), 'assign: several jobs');
ok(/Book quote #2003 for Hal Whitmore — Tue, Oct 20 at 10am · \$200\.00 · Jules/.test(pv('book_quote', { quote_number: 2003, date: '2026-10-20', time: '10:00', crew: 'jules' }).summary), 'book quote: accepted quote');
ok(/passed/.test(pv('book_quote', { quote_number: 2003, date: '2026-01-01' }).error), 'book quote: not in the past');
ok(/Mark quote #2001 .* ACCEPTED/.test(pv('set_quote_status', { quote_number: 2001, status: 'accepted' }).summary), 'quote status');
ok(/already declined/.test(pv('set_quote_status', { quote_number: 2004, status: 'declined' }).error), 'quote status: not twice');
ok(/Text Priya Nand quote #2001/.test(pv('send_quote', { quote_number: 2001 }).summary), 'send quote');
ok(/Text Hal Whitmore bill #1002/.test(pv('send_invoice', { invoice_number: 1002 }).summary), 'send bill');
ok(/Make Wren Okafor a customer — Fall cleanup/.test(pv('convert_lead', { lead_id: 1 }).summary), 'convert lead');
ok(/Mark Old lost — no answer/.test(pv('set_lead_status', { lead_id: 2, status: 'lost', reason: 'no answer' }).summary), 'lead status');
{ const p = T.previewFor('book_job', { client_id: 2, date: '2026-10-20', time: '13:00', service: 'Mulch', price: 285, crew: 'jules' }, { ...ctx, taxRate: 0.13, taxName: 'HST' });
  ok(p.card.title === 'New booking' && p.card.verb === 'Confirm & book', 'card: booking title + verb', JSON.stringify(p.card));
  ok(p.card.rows.some((r) => r.label === 'Client' && r.value === 'Priya Nand') && p.card.rows.some((r) => r.label === 'Address' && r.value === '22 Orchard Cres'), 'card: client + address rows');
  ok(p.card.money && p.card.money.sub === 285 && p.card.money.tax === 37.05 && p.card.money.total === 322.05 && p.card.money.taxName === 'HST 13%', 'card: subtotal, HST 13%, total', JSON.stringify(p.card.money)); }
{ const p = T.previewFor('create_client', { name: 'Sarah Kowalski', phone: '705 555 0111', address: '48 Bayfield St' }, ctx); ok(p.card.rows[0].tag === 'New', 'card: a new client is tagged NEW'); }
ok(T.stepLabel('search_clients', { query: 'priya' }, { clients: [{ name: 'Priya Nand' }] }, ctx) === 'Found Priya Nand', 'step: found one client');
ok(T.stepLabel('price_book', {}, {}, ctx) === 'Priced it from your price book', 'step: priced');

ok(/in the future/.test(pv('mark_job_done', { job_id: 6 }).error), 'done: not a future job');
ok(/No booked job/.test(pv('mark_job_done', { job_id: 8 }).error), 'done: not a cancelled job');
eq('done', T.previewFor('mark_job_done', { job_id: 6 }, { ...ctx, today: '2026-10-16' }).summary, 'Mark Theo Brandt done — Core aeration (Fri, Oct 16) · $90.00');

ok(/Today is Tuesday 2026-10-13 \(America\/Toronto\)/.test(T.contextLine({ business: 'Northfield Lawn', today, timeZone: 'America/Toronto', crew: ['Jules'] })), 'the conversation\'s first line: business, today, zone, crew');

// ── Wiring ───────────────────────────────────────────────────────────────
const eng = read('lib/ai.svelte.js');
ok(/callFunction\('aiChat', \{ messages: api \}\)/.test(eng), 'the engine sends the whole history to aiChat');
ok(/READ_TOOLS\.includes\(call\.name\)/.test(eng) && /previewFor\(call\.name/.test(eng), 'reads run here; writes become Confirm cards');
ok(!/api\.splice|api\.shift|api = api\.slice/.test(eng), 'the history is append-only (thinking blocks stay valid)');
ok(/import\('\.\/aiActions\.js'\)/.test(eng), 'only a Confirm tap loads the writer');
const act = read('lib/aiActions.js');
ok(/createJob\(/.test(act) && /moveJobs\(/.test(act) && /markInvoicePaid\(/.test(act) && /handoff: true/.test(act), 'confirmed actions go through the app\'s own write paths');

console.log(`ai tools: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
