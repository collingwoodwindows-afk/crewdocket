// Asking from the customer page: what's accepted, whose visit, the stamp on
// the job, the request in Leads, the office's notification.
//
//   node functions/test/hubAsk.test.cjs
'use strict';
const H = require('../lib/hubAsk.js');
const hub = require('../lib/hub.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

const T = 'hub_7_abcdefghijkl0123';
eq(H.readAsk({ token: T, kind: 'days' }), { token: T, kind: 'days' }, 'days');
eq(H.readAsk({ token: T, kind: 'move', job: 12, date: '2026-10-20', note: '  kids   home ' }), { token: T, kind: 'move', jobId: '12', date: '2026-10-20', note: 'kids home' }, 'move: job, day, a tidied note');
eq(H.readAsk({ token: T, kind: 'move', job: '../x', date: '2026-10-20' }).error, 'bad-ask', 'a job id with a path in it');
eq(H.readAsk({ token: T, kind: 'move', job: 12, date: 'tuesday' }).error, 'bad-day', 'a day that isn\'t a date');
eq(H.readAsk({ token: T, kind: 'again', service: 'x'.repeat(200) }).service.length, 80, 'again: the service clipped');
eq(H.readAsk({ token: T, kind: 'again', service: '  ' }).error, 'bad-ask', 'again with nothing named');
eq(H.readAsk({ token: 'inv_1_abcdefghijkl', kind: 'days' }).error, 'bad-link', 'only a customer-page link');
eq(H.readAsk({ token: T, kind: 'drop' }).error, 'bad-ask', 'an unknown ask');
eq(H.readAsk(null).error, 'bad-link', 'no body');

const today = '2026-10-13';
const job = { clientId: 7, date: '2026-10-16', status: 'scheduled' };
ok(H.movable(job, 7, today), 'their own upcoming visit can be asked about');
ok(H.movable({ ...job, clientId: '7' }, 7, today), 'an id stored as text is still theirs');
ok(!H.movable({ ...job, clientId: 8 }, 7, today), 'someone else\'s visit cannot');
ok(!H.movable({ ...job, date: '2026-10-12' }, 7, today), 'a visit in the past cannot');
ok(!H.movable({ ...job, status: 'done' }, 7, today) && !H.movable({ ...job, completedAt: 'x' }, 7, today) && !H.movable({ ...job, status: 'cancelled' }, 7, today), 'a finished or cancelled visit cannot');
ok(!H.movable(null, 7, today), 'a visit that isn\'t there');

eq(H.changeAskOf(job, '2026-10-20', 'kids home', 'T'), { date: '2026-10-20', from: '2026-10-16', note: 'kids home', at: 'T' }, 'the stamp on the job');

const page = { done: [{ service: 'Gutter cleaning' }], upcoming: [{ service: 'Mow · standard lot' }] };
ok(H.serviceOnPage(page, 'gutter cleaning') && H.serviceOnPage(page, 'Mow · standard lot'), 'again: something done or coming up on their page');
ok(!H.serviceOnPage(page, 'Roof replacement'), 'not something made up');

const lead = H.againLead(31, { id: 7, name: 'Priya Nand', phone: '(705) 555-0181', email: 'p@x.ca', address: '22 Orchard Cres' }, { service: 'Gutter cleaning', note: 'same as last fall', nowIso: '2026-10-13T15:00:00Z', token: T });
eq([lead.id, lead.status, lead.source, lead.clientId, lead._convertedTo, lead.service, lead._phone], [31, 'new', 'customer page', 7, 7, 'Gutter cleaning', '7055550181'], 'a request in Leads, tied to their client record');
eq(lead.notes, 'Oct 13, 2026 — Asked from their page: Gutter cleaning again. same as last fall', 'their words in the notes');

const pm = H.pushFor('move', 'Priya Nand', { service: 'Mow', from: '2026-10-16', date: '2026-10-20' });
ok(pm.title === 'Priya Nand asks for another day' && /Fri, Oct 16 → Tue, Oct 20/.test(pm.body), 'the office\'s phone: who, which visit, from → to', pm.body);
eq(H.pushFor('again', '', { service: 'Mow' }).title, 'A customer wants it done again', 'no name: still says what happened');

// The page shows an unanswered ask on the visit.
const doc = hub.hubDoc({ client: { id: 7, name: 'Priya Nand' }, jobs: [
  { id: 5, clientId: 7, date: '2099-10-16', time: '08:30', service: 'Mow', status: 'scheduled', changeAsk: { date: '2099-10-20', from: '2099-10-16' } },
  { id: 6, clientId: 7, date: '2099-10-21', service: 'Mulch', status: 'scheduled', changeAsk: { date: '2099-10-22', from: '2099-10-18' } }
] });
eq(doc.upcoming.map((u) => [u.id, u.asked]), [['5', '2099-10-20'], ['6', '']], 'each visit has its id; an ask shows until the visit moves');
ok(hub.hubRelevantChange({ changeAsk: null }, { changeAsk: { date: 'x' } }), 'an ask rebuilds their page');

console.log(`hub ask: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
