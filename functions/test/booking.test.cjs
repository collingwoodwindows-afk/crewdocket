// Online booking: which days a customer may pick.
//
//   node functions/test/booking.test.cjs

'use strict';
const B = require('../lib/booking.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

// ── Settings ─────────────────────────────────────────────────────────────
eq(B.bookingConfig({}), { enabled: false, days: [1, 2, 3, 4, 5, 6], perDay: 4, noticeDays: 1, horizonDays: 21, closed: [] }, 'off by default, Monday to Saturday, four a day, a day\'s notice');
eq(B.bookingConfig({ booking: { enabled: true, days: [5, 1, 1, 9, 'x'], perDay: 2, noticeDays: 0 } }), { enabled: true, days: [1, 5], perDay: 2, noticeDays: 0, horizonDays: 21, closed: [] }, 'days cleaned, sorted, unique');
eq(B.bookingConfig({ booking: { perDay: 0, noticeDays: 99, days: [] } }).perDay, 4, 'a zero capacity falls back');
eq(B.bookingConfig({ booking: { noticeDays: 99 } }).noticeDays, 1, 'absurd notice falls back');
eq(B.bookingConfig({ booking: { days: [] } }).days, [1, 2, 3, 4, 5, 6], 'no working days at all falls back to the default week');

// ── Days ─────────────────────────────────────────────────────────────────
eq(B.weekdayOf('2026-10-12'), 1, '2026-10-12 is a Monday');
eq(B.addDays('2026-12-30', 3), '2027-01-02', 'adding days crosses the year');
const cfg = B.bookingConfig({ booking: { enabled: true, days: [1, 2, 3, 4, 5], perDay: 2, noticeDays: 1 } });
const days = B.availableDays({ today: '2026-10-12', counts: { '2026-10-13': 2, '2026-10-14': 1 }, cfg });
eq(days[0], { date: '2026-10-14', left: 1 }, 'tomorrow (Tue) is full; Wednesday has one spot left');
ok(days.every((d) => ![0, 6].includes(B.weekdayOf(d.date))), 'no weekends for a Monday-to-Friday business');
ok(!days.some((d) => d.date <= '2026-10-12'), 'never today or before (a day\'s notice)');
eq(days.length, B.MAX_OFFERED, 'no more than a dozen offered');
const same = B.availableDays({ today: '2026-10-12', counts: {}, cfg: { ...cfg, noticeDays: 0 } });
eq(same[0].date, '2026-10-12', 'same-day booking when notice is 0');
const closedCfg = { ...cfg, closed: ['2026-10-14'] };
ok(!B.availableDays({ today: '2026-10-12', cfg: closedCfg }).some((d) => d.date === '2026-10-14'), 'a closed day is never offered');
eq(B.availableDays({ today: 'nope', cfg }), [], 'a bad today offers nothing');
const last = B.availableDays({ today: '2026-10-12', counts: {}, cfg: { ...cfg, days: [0] } });
ok(last.every((d) => d.date <= B.addDays('2026-10-12', 21)), 'nothing past three weeks out');

// ── Counting ─────────────────────────────────────────────────────────────
eq(B.countByDay([{ date: '2026-10-14' }, { date: '2026-10-14T09:00' }, { date: '2026-10-14', status: 'cancelled' }, { date: '2026-10-15', status: 'skipped' }, null, { date: 5 }]), { '2026-10-14': 2 }, 'cancelled and skipped jobs leave room');

console.log(`booking: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
