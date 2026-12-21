import assert from 'node:assert/strict';
import * as L from '../src/lib/logic.js';

let n = 0;
const t = (name, fn) => { fn(); n++; };

t('dates in Ontario time', () => {
  assert.equal(L.isoDay(Date.parse('2026-12-18T03:30:00Z')), '2026-12-17'); // 10:30 pm Toronto
  assert.equal(L.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(L.weekStart('2026-12-17'), '2026-12-14'); // Thursday → Monday
  assert.equal(L.weekStart('2026-12-20'), '2026-12-14'); // Sunday
  assert.equal(L.longDate('2026-12-17'), 'Thursday, Dec 17');
  assert.equal(L.shortDate('2026-12-22'), 'Tue Dec 22');
  assert.equal(L.daysBetween('2026-11-29', '2026-12-17'), 18);
});
t('clock and money', () => {
  assert.equal(L.clock('14:30'), '2:30 pm');
  assert.equal(L.clock('9:05'), '9:05 am');
  assert.equal(L.clock('afternoon'), 'afternoon');
  assert.equal(L.money(1415), '$1,415');
  assert.equal(L.money(12.5, true), '$12.50');
});
t('jobs: today in time order, cancelled left out of the total', () => {
  const jobs = [
    { date: '2026-12-17', time: '14:00', total: 220, status: 'cancelled' },
    { date: '2026-12-17', time: '08:30', total: 385 },
    { date: '2026-12-17', time: 'afternoon', total: 160 },
    { date: '2026-12-18', time: '09:00', total: 999 }
  ];
  const today = L.jobsOn(jobs, '2026-12-17');
  assert.deepEqual(today.map((j) => j.total), [385, 160, 220]);
  assert.equal(L.bookedTotal(today), 545);
});
t('invoices: owed, paid, HST', () => {
  const inv = [
    { date: '2026-11-29', grand: 385, payStatus: 'unpaid' },
    { date: '2026-12-05', grand: 400, amountPaid: 230 },
    { date: '2026-12-01', grand: 339, hst: 39, paid: true, paidAt: '2026-12-15T15:00:00Z' },
    { date: '2026-12-02', grand: 100, hst: 13, payStatus: 'void' },
    { date: '2025-12-02', grand: 113, hst: 13, paid: true, paidAt: '2025-12-03T15:00:00Z' }
  ];
  const owed = L.unpaid(inv, '2026-12-17');
  assert.deepEqual(owed.map((r) => [r.owed, r.age]), [[385, 18], [170, 12]]);
  assert.equal(L.sumOwed(owed), 555);
  assert.equal(L.paidBetween(inv, '2026-12-14', '2026-12-18'), 339);
  assert.equal(L.hstForYear(inv, 2026), 39);
});
t('the Mac', () => {
  const now = Date.parse('2026-12-17T20:30:00Z');
  assert.equal(L.macState(null, now).tone, 'off');
  assert.equal(L.macState({ live: true, devices: [{ heartbeats: true, lastSeen: now - 60000, access: true }] }, now).short, 'Mac listening');
  assert.equal(L.macState({ live: true, devices: [{ heartbeats: true, lastSeen: now - 60000, access: false }] }, now).tone, 'warn');
  const asleep = L.macState({ live: true, devices: [{ heartbeats: true, lastSeen: now - 3600000, access: true }] }, now);
  assert.equal(asleep.short, 'Mac asleep');
  assert.match(asleep.long, /2:30 pm/);
});
t('cards', () => {
  const c = { text: 'Leith: Tue Dec 22, windows, $340', date: '2026-12-22', time: '13:00', price: 340, stage: 'agreed' };
  assert.equal(L.cardTitle(c), 'Leith: Tue Dec 22, windows, $340');
  assert.deepEqual(L.cardFacts(c), [['When', 'Tue Dec 22, 1:00 pm'], ['Price', '$340', true]]);
  assert.equal(L.cardUrgent({ stage: 'cancelled' }), true);
  assert.equal(L.cardFacts({ price: null }).length, 0); // never invent a price
});
t('agent cards: batches, groups, singles', () => {
  const cards = [
    { id: 'a', status: 'waiting', kind: 'text', batch: 'Weather', createdAt: 1 },
    { id: 'b', status: 'waiting', kind: 'text', batch: 'Weather', createdAt: 2 },
    { id: 'c', status: 'waiting', kind: 'job_change', group: 'cat', createdAt: 3 },
    { id: 'd', status: 'waiting', kind: 'text', group: 'cat', createdAt: 4 },
    { id: 'e', status: 'waiting', kind: 'text', group: 'solo', createdAt: 5 },
    { id: 'f', status: 'done', kind: 'text', createdAt: 6, doneAt: Date.now() }
  ];
  const u = L.arrange(cards);
  assert.deepEqual(u.map((x) => [x.type, x.cards.map((c) => c.id).join('')]), [['batch', 'ab'], ['group', 'dc'], ['single', 'e']]);
  assert.deepEqual(L.recentlyDone(cards).map((c) => c.id), ['f']);
  const jl = L.jobLine({ before: { date: '2026-12-15', time: '09:00' }, after: { date: '2026-12-21', status: 'confirmed' } });
  assert.deepEqual(jl, { from: 'Tue Dec 15, 9:00 am', to: 'Mon Dec 21, 9:00 am', status: 'Confirmed' });
  assert.equal(L.agentState(null).tone, 'off');
  assert.equal(L.agentState({ beat: Date.now(), signedIn: false }).short, 'Needs Claude sign-in');
  assert.equal(L.agentState({ beat: Date.now(), signedIn: true, busy: 'Answering you' }).busy, true);
});

t('names lose their notes', () => {
  assert.equal(L.cleanName('Jennifer day (PART OF 25% DISCOUNT WITH ORCHARDS)'), 'Jennifer day');
  assert.equal(L.cleanName('Karen Donahue 30%'), 'Karen Donahue');
  assert.equal(L.cleanTitle("Move Jennifer day (PART OF 25% DISCOUNT WITH ORCHARDS)'s job"), "Move Jennifer day's job");
});
t('pickup context: the quoted conversation and whether CrewDocket already has it', () => {
  const prompt = 'Update the booked job. From my iMessage conversation with +14165286977:\n\nOwner: Would Tuesday work?\n+14165286977: Yes\n+14165286977: I am not there so any time works';
  const c = L.convoFromPrompt(prompt);
  assert.equal(c.length, 3); assert.equal(c[0].me, true); assert.equal(c[2].text, 'I am not there so any time works');
  const card = { jobId: 100166, date: '2026-12-22', time: 'afternoon', action: 'reschedule', stage: 'changed', customer: 'Jennifer day (PART…)' };
  const st = L.pickupState(card, [{ id: 100166, date: '2026-12-22', time: '15:30', status: 'confirmed' }]);
  assert.equal(st.done, true);
  assert.match(L.pickupMeaning(card, st), /already has the job on Tue Dec 22, 3:30 pm, so this is done/);
  assert.equal(L.pickupState(card, [{ id: 100166, date: '2026-12-16', status: 'confirmed' }]).done, false);
});
t('sending: undo window by day, texts wait for the morning in quiet hours', () => {
  const day = Date.parse('2026-12-21T19:00:00Z');   // 2 pm Toronto
  assert.equal(L.sendAt('text', {}, day).quiet, false);
  assert.equal(L.sendAt('text', {}, day).at, day + L.UNDO_MS);
  const late = Date.parse('2026-12-22T04:00:00Z');  // 11 pm Toronto
  const s = L.sendAt('text', {}, late);
  assert.equal(s.quiet, true); assert.equal(L.isoDay(s.at), '2026-12-22'); assert.equal(L.timeOfDay(s.at), '8:00 am');
  assert.equal(L.sendAt('job_change', {}, late).quiet, false);
  assert.equal(L.sendAt('text', { quietHours: false }, late).quiet, false);
});
t('day plan: waiting moves count, clashes and capacity flagged', () => {
  const jobs = [{ id: 1, date: '2026-12-22', time: '09:00', clientName: 'A', total: 600 }, { id: 2, date: '2026-12-16', time: '13:00', clientName: 'B (note)', total: 330 }];
  const ap = [{ status: 'waiting', kind: 'job_change', job: { id: 2, client: 'B (note)', total: 330, before: { date: '2026-12-16', time: '13:00' }, after: { date: '2026-12-22', time: '09:00' } } }];
  const p = L.dayPlan(jobs, ap, '2026-12-22', 800);
  assert.equal(p.rows.length, 2); assert.equal(p.rows[1].client, 'B'); assert.equal(p.rows[1].pending, 'arriving');
  assert.equal(p.total, 930); assert.equal(p.booked, 600); assert.equal(p.over, true);
  assert.equal(p.rows.every((r) => r.clash), true);
});
console.log(`hq-logic: ${n} passed`);
