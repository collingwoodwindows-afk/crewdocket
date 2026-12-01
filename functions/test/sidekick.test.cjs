// The truck sidekick: what an owner can text their business number.
//
//   node functions/test/sidekick.test.cjs

'use strict';
const S = require('../lib/sidekick.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

// ── Reading a text ────────────────────────────────────────────────────────
eq(S.parse('Today'), { kind: 'day', when: 'today' }, 'today');
eq(S.parse('tomorrow?'), { kind: 'day', when: 'tomorrow' }, 'tomorrow, with a question mark');
eq(S.parse("who's on tomorrow"), { kind: 'day', when: 'tomorrow' }, "who's on tomorrow");
eq(S.parse('tmrw'), { kind: 'day', when: 'tomorrow' }, 'tmrw');
eq(S.parse('done Miller'), { kind: 'done', name: 'Miller' }, 'done Miller');
eq(S.parse('Done at Dave Miller.'), { kind: 'done', name: 'Dave Miller' }, 'done at, full name, full stop');
eq(S.parse('spent $45 gas'), { kind: 'spent', amount: 45, item: 'gas' }, 'spent $45 gas');
eq(S.parse('Spent 12.5 on squeegee rubber'), { kind: 'spent', amount: 12.5, item: 'squeegee rubber' }, 'spent with cents and on');
eq(S.parse('spent $0 gas').kind, 'ask', 'a zero spend is not an expense');
eq(S.parse('help'), { kind: 'help' }, 'help');
eq(S.parse(''), { kind: 'help' }, 'empty text is help');
eq(S.parse('', 1), { kind: 'photo', text: '' }, 'a bare screenshot');
eq(S.parse('book this', 2), { kind: 'photo', text: 'book this' }, 'a screenshot with words');
eq(S.parse('move tomorrow to friday'), { kind: 'ask', text: 'move tomorrow to friday' }, 'anything else goes to the AI');

// ── Clock ─────────────────────────────────────────────────────────────────
eq(S.clock('09:00'), '9', '9 am');
eq(S.clock('13:30'), '1:30', '1:30 pm');
eq(S.clock('12:00'), '12', 'noon');
eq(S.clock(''), '', 'no time');

// ── A day's stops ─────────────────────────────────────────────────────────
const jobs = [
  { time: '13:30', clientName: 'Amy Lee', total: 220 },
  { time: '09:00', clientId: 7, total: 380 },
  { time: '15:00', clientName: 'Raj Patel', total: 180 },
  { time: '10:00', clientName: 'Gone Guy', status: 'cancelled', total: 999 }
];
eq(S.dayReply(jobs, 'tomorrow', new Map([['7', 'Dave Miller']])), 'Tomorrow, 3 stops: 9 Miller, 1:30 Lee, 3 Patel · $780', 'tomorrow, sorted, names from ids, cancelled left out');
eq(S.dayReply([], 'today'), 'Today: nothing booked.', 'empty day');
const many = Array.from({ length: 30 }, (_, i) => ({ time: `${String(7 + (i % 10)).padStart(2, '0')}:00`, clientName: 'Customer Longername' + i, total: 100 }));
const r = S.dayReply(many, 'today');
ok(r.length <= S.MAX_SMS, 'a long day fits one text', `${r.length}: ${r}`);
ok(/\+\d+ more/.test(r), 'a long day says how many more');
ok(/\$3,000$/.test(r), 'a long day still totals');

// ── Queued replies and prompts ────────────────────────────────────────────
eq(S.queuedReply({ kind: 'done', name: 'Miller' }), 'Mark Miller done. Tap Confirm in CrewDocket: app.crewdocket.com/#/tell', 'done reply');
eq(S.queuedReply({ kind: 'spent', amount: 45, item: 'gas' }), 'Log $45.00 gas. Tap Confirm in CrewDocket: app.crewdocket.com/#/tell', 'spent reply');
ok(S.HELP.length <= S.MAX_SMS, 'help fits one text');
ok(/Mark today's job for Miller/.test(S.promptFor({ kind: 'done', name: 'Miller' })), 'done prompt');
ok(/\$45\.00 for gas/.test(S.promptFor({ kind: 'spent', amount: 45, item: 'gas' })), 'spent prompt');
ok(/screenshot/.test(S.promptFor({ kind: 'photo', text: '' })), 'photo prompt');

// ── TwiML ─────────────────────────────────────────────────────────────────
eq(S.twimlMessage('A & B <c>'), '<?xml version="1.0" encoding="UTF-8"?><Response><Message>A &amp; B &lt;c&gt;</Message></Response>', 'reply is escaped');
const norm = (p) => String(p || '').replace(/\D/g, '').replace(/^1?(\d{10})$/, '+1$1');
ok(S.isSidekick('+17055550100', ['(705) 555-0100'], norm), 'owner phone matches however it was typed');
ok(!S.isSidekick('+17055550199', ['(705) 555-0100'], norm), 'a customer is not the sidekick');
ok(!S.isSidekick('+17055550100', undefined, norm), 'no phones set, no sidekick');

console.log(`sidekick: ${pass} passed, ${fail} failed`);
for (const f of failures) console.log('  ✗ ' + f);
process.exit(fail ? 1 : 0);
