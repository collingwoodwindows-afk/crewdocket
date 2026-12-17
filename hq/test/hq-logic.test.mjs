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
console.log(`hq-logic: ${n} passed`);
