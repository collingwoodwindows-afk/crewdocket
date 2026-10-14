// The Monday brief: the week's figures from the books, when it's due, and
// the short form a phone shows.
//
//   node functions/test/brief.test.cjs
'use strict';
const B = require('../lib/brief.js');
const fs = require('node:fs');
const path = require('node:path');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

// ── Weeks ─────────────────────────────────────────────────────────────────
eq(B.mondayOf('2026-10-19'), '2026-10-19', 'a Monday is its own week');
eq(B.mondayOf('2026-10-25'), '2026-10-19', 'Sunday belongs to the week before it starts');
eq(B.mondayOf('2027-01-01'), '2026-12-28', 'across a new year');

// ── When it's due (where the business is) ─────────────────────────────────
const at = (s) => Date.parse(s);
eq(B.briefDue(at('2026-10-19T11:30:00Z'), 'America/Toronto'), { due: true, week: '2026-10-19', today: '2026-10-19' }, 'Monday 7:30am in Toronto: due');
eq(B.briefDue(at('2026-10-19T10:30:00Z'), 'America/Toronto').due, false, 'Monday 6:30am in Toronto: not yet');
eq(B.briefDue(at('2026-10-19T11:30:00Z'), 'America/Vancouver').due, false, 'the same moment is 4:30am in Vancouver');
eq(B.briefDue(at('2026-10-19T14:30:00Z'), 'America/Vancouver').due, true, '7:30am in Vancouver');
eq(B.briefDue(at('2026-10-20T03:30:00Z'), 'America/Vancouver').due, true, 'still Monday evening in Vancouver (sent once a week by the stamp)');
eq(B.briefDue(at('2026-10-20T11:30:00Z'), 'America/Toronto').due, false, 'Tuesday: not due');
eq(B.briefDue(at('2026-10-19T11:30:00Z'), 'Not/AZone').due, true, 'a bad zone falls back to Toronto');

// ── The figures ───────────────────────────────────────────────────────────
const today = '2026-10-19';
const jobs = [
  { id: 1, date: '2026-10-13', status: 'done', total: 120 },
  { id: 2, date: '2026-10-15', completedAt: '2026-10-15T18:00:00Z', total: 200 },
  { id: 3, date: '2026-10-16', status: 'cancelled', completedAt: 'x', total: 999 },   // cancelled: never counts
  { id: 4, date: '2026-10-11', status: 'done', total: 500 },                         // the week before last
  { id: 5, date: '2026-10-20', status: 'scheduled', total: 150 },
  { id: 6, date: '2026-10-24', status: 'scheduled', total: 90 },
  { id: 7, date: '2026-10-25', status: 'scheduled', total: 60 },                     // Sunday: this week
  { id: 8, date: '2026-10-26', status: 'scheduled', total: 75 },                     // next week
  { id: 9, date: '2026-10-21', status: 'skipped', total: 40 },
  { id: 10, date: '2026-10-17', status: 'scheduled', total: 55 }                    // last week, never marked done
];
const invoices = [
  { num: 1, grand: 135.6, paid: true, paidAt: '2026-10-14T15:00:00Z' },
  { num: 2, total: 200, includeHst: true, payStatus: 'paid', paidAt: '2026-10-19T02:00:00Z' },   // Sunday 10pm in Toronto: last week
  { num: 3, grand: 100, paid: true, paidAt: '2026-10-19T13:00:00Z' },                            // Monday morning: this week
  { num: 4, grand: 300, paid: false },
  { num: 5, grand: 250, paid: false, amountPaid: 100 },
  { num: 6, grand: 80, status: 'void' },
  { num: 7, grand: 0, total: 0 }
];
const quotes = [
  { num: 1, status: 'sent', grand: 450 },
  { num: 2, status: 'viewed', total: 300 },
  { num: 3, status: 'accepted', grand: 999 },
  { num: 4, status: 'draft', grand: 50 }
];
const b = B.weekBrief({ jobs, invoices, quotes, today, tz: 'America/Toronto' });
eq(b.week, '2026-10-19', 'the week it is for');
eq(b.numbers, { done: 2, doneValue: 320, notDone: 1, paid: 2, cameIn: 361.6, booked: 3, bookedValue: 300, unpaid: 2, owed: 450, waiting: 2, waitingValue: 750 }, 'the figures, the way the app counts them');
eq(b.lines, [
  'Last week: 2 jobs done, $362 came in.',
  'Not marked done: 1 job from last week.',
  'This week: 3 jobs booked, $300.',
  'Owed to you: $450 on 2 invoices.',
  '2 quotes waiting on an answer ($750).'
], 'the sentences');
eq(b.body, 'Last week 2 done, $362 in · 1 not marked done · This week 3 booked, $300 · $450 owed · 2 quotes waiting', 'the short form for a phone');
eq(b.title, 'Your week', 'the title');
ok(b.body.length <= 180, 'fits a notification');

const quiet = B.weekBrief({ jobs: [{ id: 1, date: '2026-10-21', total: 0 }], invoices: [], quotes: [], today });
eq(quiet.lines, ['This week: 1 job booked.'], 'one job, no price: no $0 said');
eq(B.weekBrief({ jobs: [], invoices: [], quotes: [], today }), null, 'nothing in or out: no brief at all');
eq(B.weekBrief({ jobs: [{ id: 1, date: '2026-09-01', status: 'done', total: 9 }], invoices: [{ grand: 50, paid: true, paidAt: '2026-09-02T12:00:00Z' }], quotes: [{ status: 'accepted' }], today }), null, 'only old history: nothing to say this week');
const unbooked = B.weekBrief({ jobs: [], invoices: [{ grand: 40, paid: false }], quotes: [], today });
eq(unbooked.lines, ['This week: nothing booked yet.', 'Owed to you: $40 on 1 invoice.'], 'nothing booked is said plainly');
eq(B.money(1234.5), '$1,235', 'whole dollars');

const long = B.weekBrief({ jobs: Array.from({ length: 300 }, (_, i) => ({ id: i, date: '2026-10-21', total: 123456 })), invoices: Array.from({ length: 300 }, () => ({ grand: 99999, paid: false })), quotes: Array.from({ length: 300 }, () => ({ status: 'sent', grand: 77777 })), today });
ok(long.body.length <= 180, 'a big week still fits', String(long.body.length));

// ── Wiring ────────────────────────────────────────────────────────────────
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
const fns = read('functions/brief-fns.js');
ok(/schedule: '0 9-16 \* \* 1'/.test(fns) && /timeZone: 'Etc\/UTC'/.test(fns), 'runs hourly through Monday morning across Canada');
ok(/briefDue\(now, tz\)/.test(fns) && /meta\.week === due\.week/.test(fns), 'once a week per business, at 7am where they are');
ok(/sendPush\(org, 'brief'/.test(fns) && /roles: OWNER_ROLES/.test(fns), 'to the owner and admins only');
ok(/if \(!sent && quiet\) return \{ org, skipped: 'quiet-hours' \};/.test(fns), 'an owner still in quiet hours gets it next hour, not never');
ok(/quiet\+\+; return;/.test(read('functions/push-fns.js')) && /return \{ sent, quiet \};/.test(read('functions/push-fns.js')), 'sendPush says how many were held back by quiet hours');
ok(/exports\.mondayBrief = require\('\.\/brief-fns\.js'\)\.mondayBrief/.test(read('functions/index.js')), 'the function is exported');
const core = require('../lib/push-core.js');
ok(core.PUSH_CATEGORIES.includes('brief'), 'brief is a push category');
ok(/key: 'brief'/.test(read('app/src/lib/push.js')), 'with its own switch in the app');

console.log(`brief: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
