// Speed to lead: the first reply written from the request, the days it
// offers, and the AI's draft taking its place when there is one.
//
//   node scripts/lead-reply.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as R from '../src/lib/leadReply.js';
import { smsParts } from '../src/lib/sms-encoding.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

const today = '2026-10-13';   // a Tuesday
const jobs = Array.from({ length: 4 }, (_, i) => ({ id: i, date: '2026-10-14' })).concat([{ id: 9, date: '2026-10-15', status: 'cancelled' }]);
eq('open days: from tomorrow, skipping a full day and Sundays', R.nextOpenDays(jobs, {}, today, 3), ['2026-10-15', '2026-10-16', '2026-10-17']);
eq('the business\'s own days, room and notice', R.nextOpenDays([], { booking: { days: [1, 3], perDay: 2, noticeDays: 3 } }, today, 2), ['2026-10-19', '2026-10-21']);

const lead = { name: 'Alex Moreau', service: 'Mow, Core aeration', estimate: { total: 145.4 } };
eq('the reply from the request: first name, what they asked, the estimate, two days, signed',
  R.templateReply({ lead, business: 'Northfield Lawn', owner: 'Dana', days: ['2026-10-15', '2026-10-21'], today }),
  "Hi Alex, thanks for getting in touch about your mow and core aeration! The form showed about $145 before tax - I'll confirm it once I've had a look. I could come by Thursday or Wednesday the 21st - would either work? - Dana, Northfield Lawn");
eq('no days, no estimate, no name', R.templateReply({ lead: { name: '705-555-0100' }, days: [], today }), 'Hi there, thanks for getting in touch about the work! When would suit you for a visit?');
eq('plain text, so it bills at 160 characters a text', smsParts(R.templateReply({ lead, business: 'Northfield Lawn', owner: 'Dana', days: ['2026-10-15', '2026-10-21'], today })).encoding, 'GSM-7');
eq('tomorrow reads as tomorrow', /come by tomorrow/.test(R.templateReply({ lead, days: ['2026-10-14'], today })), true);

eq('the AI\'s draft wins when there is one', R.replyFor({ lead: { ...lead, aiReply: { text: '  Hi Alex — Dana  ' } }, today, days: [] }), { text: 'Hi Alex — Dana', source: 'ai' });
eq('…else the plain one', R.replyFor({ lead, today, days: [] }).source, 'template');

const ui = read('lib/LeadReply.svelte');
ok(/<LeadReply \{lead\} \/>/.test(read('lib/LeadDrill.svelte')), 'the lead shows its first reply');
ok(/!lead\.lastContacted/.test(ui) && /lastContacted: new Date\(\)\.toISOString\(\)/.test(ui), 'shown until they\'re contacted; sending stamps them contacted');
ok(/handoff: true/.test(ui) && /reach\.blocked/.test(ui), 'texts go one tap at a time, never to an opted-out number');

console.log(`lead reply: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
