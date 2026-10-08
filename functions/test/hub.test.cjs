// The customer page: what a customer's one link shows, built from their
// records — and what it must never carry.
//
//   node functions/test/hub.test.cjs

'use strict';
const H = require('../lib/hub.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// Thursday 2026-10-08, mid-afternoon in Toronto.
const NOW = Date.parse('2026-10-08T19:00:00Z');
const settings = {
  business: { name: 'Harbour Lawn Co', phone: '705-555-0100', email: 'office@example.com', ownerFirstName: 'Sasha', timeZone: 'America/Toronto',
    reviewUrl: 'https://g.page/r/example', secretNote: 'never public', etransferEmail: 'pay@example.com' },
  leadForm: { id: '744rasurns9n7rtt' },
  pricing: { catalog: { mow: { rate: 55 } } }
};
const client = { id: 7, name: 'Hal Whitmore', phone: '705-555-0142', email: 'hal@example.com', address: '12 Bay St', notes: 'gate code 1234', type: 'residential' };
const INV = (n) => `inv_${n}_k3n8vq2p9xrtab`;
const QT = (n) => `quote_${n}_k3n8vq2p9xrtab`;
const jobs = [
  { id: 1, clientId: 7, date: '2026-10-06', service: 'Mow', status: 'done', completedAt: 'x', cleaner: 'Jules', cleanerPayout: 16.5, notes: 'dog in yard' },
  { id: 2, clientId: 7, date: '2026-10-07', service: 'Mow', status: 'done', completedAt: 'x' },
  { id: 3, clientId: 7, date: '2026-10-09', time: '09:00', service: 'Mow', status: 'scheduled' },
  { id: 4, clientId: 7, date: '2026-10-08', time: '15:30', service: 'Leaf cleanup', status: 'scheduled' },
  { id: 5, clientId: 7, date: '2026-10-05', time: '09:00', service: 'Missed', status: 'scheduled' },
  { id: 6, clientId: 7, date: '2026-10-12', service: 'Aeration', status: 'cancelled' },
  { id: 7, clientId: 7, date: '2026-10-16', time: 'whenever', service: 'Mow', status: 'scheduled' }
];
const invoices = [
  { num: 1001, clientId: 7, date: '2026-10-06', grand: 62.15, paid: true, payStatus: 'paid', paidAt: '2026-10-06T20:00:00Z', shareId: INV(1001) },
  { num: 1002, clientId: 7, date: '2026-10-06', grand: 62.15, paid: false, payStatus: 'unpaid', shareId: INV(1002) },
  { num: 1003, clientId: 7, date: '2026-10-07', grand: 62.15, paid: false, payStatus: 'partial', shareId: INV(1003) },
  { num: 1004, clientId: 7, date: '2026-10-07', grand: 99, paid: false, payStatus: 'unpaid' },
  { num: 1005, clientId: 7, date: '2026-10-07', grand: 40, paid: false, status: 'void', shareId: INV(1005) },
  { num: 990, clientId: 7, date: '2026-03-01', grand: 50, paid: true, paidAt: '2026-03-02', shareId: INV(990) },
  { num: 1006, clientId: 7, date: '2026-10-07', grand: 12, paid: false, shareId: 'inv_1006' }
];
const quotes = [
  { num: 1004, clientId: 7, service: 'Spring cleanup', grand: 689.3, status: 'viewed', expires: '2026-11-01', shareId: QT(1004) },
  { num: 1005, clientId: 7, service: 'Fall cleanup', grand: 300, status: 'sent', expires: '2026-10-01', shareId: QT(1005) },
  { num: 1006, clientId: 7, service: 'Re-do', grand: 120, totalOverride: 0, status: 'accepted', shareId: QT(1006) },
  { num: 1007, clientId: 7, service: 'Booked', grand: 80, status: 'accepted', convertedJobId: 9, shareId: QT(1007) },
  { num: 1008, clientId: 7, service: 'Draft', grand: 80, status: 'draft', shareId: QT(1008) },
  { num: 1009, clientId: 7, service: 'Declined', grand: 80, status: 'declined', shareId: QT(1009) },
  { num: 1010, clientId: 7, service: 'Not sent', grand: 80, status: 'sent' }
];

const hub = H.hubDoc({ client, jobs, invoices, quotes, settings, now: NOW });

// ── Who and whose ────────────────────────────────────────────────────────
eq([hub.kind, hub.clientId, hub.firstName], ['hub', 7, 'Hal'], 'a hub for client 7, greeting by first name');
eq(H.greetingName({ name: 'Bayview Condos', type: 'commercial' }), 'Bayview Condos', 'a business customer is greeted by its whole name');
eq(H.greetingName({ name: '' }), '', 'no name, no greeting');
eq(hub.business.name, 'Harbour Lawn Co', 'carries the letterhead');
eq(hub.business.reviewUrl, 'https://g.page/r/example', 'and the review link');
ok(!('secretNote' in hub.business), 'only the public letterhead keys');
eq(hub.formId, '744rasurns9n7rtt', 'links the request form');

// ── Never on the page ───────────────────────────────────────────────────
const flat = JSON.stringify(hub);
for (const [what, s] of [['address', '12 Bay St'], ['phone', '555-0142'], ['email', 'hal@example.com'], ['notes', 'gate code'], ['job notes', 'dog in yard'], ['crew', 'Jules'], ['pay', '16.5'], ['surname', 'Whitmore'], ['price book', 'catalog']]) {
  ok(!flat.includes(s), `the page never carries the customer's ${what}`);
}

// ── Coming up ───────────────────────────────────────────────────────────
eq(hub.upcoming.map((u) => [u.date, u.time, u.service]), [['2026-10-08', '15:30', 'Leaf cleanup'], ['2026-10-09', '09:00', 'Mow'], ['2026-10-16', '', 'Mow']],
  "today and later, in order; done, missed-in-the-past and cancelled visits are not 'coming up'; a time that isn't a time is dropped");
eq(hub.done.map((d) => d.date), ['2026-10-07', '2026-10-06'], 'done lately, newest first');
const early = H.hubDoc({ client, jobs: [{ clientId: 7, date: '2026-10-09', service: 'Mow', status: 'done', completedAt: '2026-10-08T15:00:00Z' }, { clientId: 7, date: '2026-10-12', service: 'Mow', status: 'done', completedAt: true }], settings, now: NOW });
eq(early.done.map((d) => d.date), ['2026-10-08', '2026-10-08'], 'a visit done early reads as the day it was done (or today), never a future day');

// ── Money ───────────────────────────────────────────────────────────────
eq(hub.due.map((d) => [d.num, d.amount, d.partial]), [[1002, 62.15, false], [1003, 62.15, true]],
  'to pay: sent and unpaid only — never an unsent bill, a void one, or one with an id that is not a real share');
eq(hub.totalDue, 124.3, 'the total due adds up');
eq(hub.due[0].token, INV(1002), 'each bill links to the page the business sent');
eq(hub.paid.map((p) => p.num), [1001], 'paid receipts from the last few months only');

// ── Quotes ──────────────────────────────────────────────────────────────
eq(hub.quotes.map((q) => [q.num, q.status, q.amount]), [[1006, 'accepted', 0], [1004, 'waiting', 689.3]],
  'waiting and accepted-not-yet-booked; not expired, booked, draft, declined or unsent; an override of $0 is $0');

// ── Today is the business's today ──────────────────────────────────────
eq(H.todayIn('America/Toronto', Date.parse('2026-10-09T02:00:00Z')), '2026-10-08', "10pm in Toronto is still the 8th there");
eq(H.todayIn('Not/AZone', Date.parse('2026-10-09T02:00:00Z')), '2026-10-08', 'a bad zone falls back to Toronto');
eq(H.todayIn('America/Vancouver', Date.parse('2026-10-09T05:00:00Z')), '2026-10-08', 'Vancouver');

// ── Empty and odd records ───────────────────────────────────────────────
const empty = H.hubDoc({ client: { id: 3, name: 'Ann' }, now: NOW });
eq([empty.upcoming.length, empty.due.length, empty.quotes.length, empty.totalDue, empty.formId], [0, 0, 0, 0, ''], 'a customer with nothing yet');
ok(Array.isArray(H.hubDoc({ client: { id: 3 }, jobs: [null, {}, { date: 'soon' }], invoices: [null], quotes: [null], now: NOW }).upcoming), 'junk records are skipped, not thrown on');
eq(H.businessSnapshot({ business: { reviewUrl: 'javascript:alert(1)' } }).reviewUrl, null, 'a review link must be a web address');

// ── Tokens ─────────────────────────────────────────────────────────────
const t = H.newHubToken(7);
ok(H.HUB_TOKEN_RE.test(t), 'a new token has the hub shape', t);
ok(t !== H.newHubToken(7), 'and is different every time');
let threw = false; try { H.newHubToken('x'); } catch (_) { threw = true; }
ok(threw, 'a bad client id is refused');

// ── Which writes matter ─────────────────────────────────────────────────
eq(H.touchedClients({ clientId: 7 }, { clientId: 9 }), [7, 9], 'moving a job between customers refreshes both');
eq(H.touchedClients(null, { clientId: '7' }), [7], 'a new record, client id as text');
eq(H.touchedClients({}, null), [], 'no client, nothing to refresh');
ok(!H.hubRelevantChange({ clientId: 7, date: 'a', viewCount: 1 }, { clientId: 7, date: 'a', viewCount: 2 }), 'a view stamp does not rebuild the page');
ok(H.hubRelevantChange({ clientId: 7, paid: false }, { clientId: 7, paid: true }), 'getting paid does');
ok(H.hubRelevantChange(null, { clientId: 7 }), 'a new record does');

// ── Letterhead and customer changes ────────────────────────────────────
ok(!H.letterheadChanged({ business: { name: 'A' }, templates: { x: 1 } }, { business: { name: 'A' }, templates: { x: 2 } }), 'a template edit does not rebuild every page');
ok(H.letterheadChanged({ business: { name: 'A' } }, { business: { name: 'B' } }), 'a new business name does');
ok(H.letterheadChanged({ business: { name: 'A' } }, { business: { name: 'A' }, leadForm: { id: 'k3n8vq2p9xrtab12' } }), 'a new request form does');
ok(!H.letterheadChanged({ business: { name: 'A', secret: 1 } }, { business: { name: 'A', secret: 2 } }), 'a non-public field does not');
const tk = 'hub_7_k3n8vq2p9xrtab12';
eq(H.clientHubAction({ hubShareId: tk, name: 'Hal W' }, null), 'retire', 'a deleted customer: their page stops working');
eq(H.clientHubAction({ name: 'Hal W' }, null), null, 'deleted without a page: nothing to do');
eq(H.clientHubAction({ hubShareId: tk, name: 'Hal W' }, { hubShareId: tk, name: 'Harold W' }), 'rebuild', 'renamed: the greeting is rebuilt');
eq(H.clientHubAction({ hubShareId: tk, name: 'Hal W', phone: '1' }, { hubShareId: tk, name: 'Hal Whitmore', phone: '2' }), null, 'a surname or phone change shows nowhere on the page');
eq(H.clientHubAction({ name: 'Hal' }, { hubShareId: tk, name: 'Hal' }), null, 'a page being made is built by clientHubLink, not here');

console.log(`hub: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
