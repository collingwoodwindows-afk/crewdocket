// Speed to lead, the AI half: who gets a draft, what the model is told, and
// the guard that throws away a draft that names a price nobody showed.
//
//   node functions/test/aireply.test.cjs
'use strict';
const R = require('../lib/aireply.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

ok(R.wantsReply({ source: 'web', phone: '7055550100' }) && R.wantsReply({ source: 'customer page', email: 'a@b.ca' }), 'requests from the form and customer pages get one');
ok(!R.wantsReply({ source: 'direct', phone: '1' }), 'a lead the office typed in doesn\'t');
ok(!R.wantsReply({ source: 'web' }), 'nor one with no way to reach them');
ok(!R.wantsReply({ source: 'web', phone: '1', aiReply: { text: 'x' } }) && !R.wantsReply({ source: 'web', phone: '1', lastContacted: 'x' }), 'nor one already drafted or contacted');

const lead = { name: 'Alex Moreau', service: 'Mow', estimate: { total: 145.4 }, timing: 'this-week', notes: '[2026-10-13] Asked about: Mow. Estimate shown: $145.40 before HST — 1 visit · Mow. Two storeys, dog in the yard.' };
const p = R.replyPrompt({ lead, business: 'Northfield Lawn', owner: 'Dana', trade: 'lawn-care', days: ['2026-10-15', '2026-10-16'], today: '2026-10-13' });
ok(/Open days: 2026-10-15, 2026-10-16/.test(p) && /estimate of \$145 before tax/.test(p) && /Two storeys, dog in the yard/.test(p), 'the model sees the days, the estimate and what they wrote', p);
ok(!/Estimate shown/.test(p) && !/\[2026/.test(p), 'without the app\'s bookkeeping lines');
ok(/Never state any other price/.test(R.SYSTEM) && /Under 320 characters/.test(R.SYSTEM), 'the rules are in the system prompt');

eq(R.cleanReply('  Hi Alex,  thanks! The form showed about $145 before tax. — Dana ', lead), 'Hi Alex, thanks! The form showed about $145 before tax. — Dana', 'the estimate they saw may be named');
eq(R.cleanReply('Hi Alex, we can do it for $999 flat. — Dana', lead), null, 'any other price throws the draft away');
eq(R.cleanReply('Hi Alex, it\'ll be $60 an hour. — Dana', { name: 'Alex' }), null, 'no estimate shown: no prices at all');
eq(R.cleanReply('Hi Alex, I can give you 10% off this week! — Dana', lead), null, 'no discounts');
eq(R.cleanReply('Hi', lead), null, 'too short to be a reply');
ok(R.cleanReply('x'.repeat(900) + ' — Dana', lead).length === 480, 'long ones are clipped');

console.log(`ai reply: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
