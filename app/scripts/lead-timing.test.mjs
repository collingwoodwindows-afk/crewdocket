// When a customer would like it done: the request form's one-tap answer.
// The app's list and the server's (functions/lib/leads.js TIMINGS) must be
// the same keys and words, or the form offers an answer the server drops.
//
//   node scripts/lead-timing.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { LEAD_TIMINGS, timingShort, timingUrgent } from '../src/lib/leadTiming.js';

const require = createRequire(import.meta.url);
const L = require('../../functions/lib/leads.js');
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

let pass = 0;
const failures = [];
const ok = (cond, name, detail = '') => { if (cond) pass++; else failures.push(name + (detail ? ' — ' + detail : '')); };
const eq = (name, got, want) => ok(JSON.stringify(got) === JSON.stringify(want), name, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

eq('the app offers exactly the answers the server keeps', LEAD_TIMINGS.map((t) => t.key), Object.keys(L.TIMINGS));
eq('in the same words', LEAD_TIMINGS.map((t) => t.label), Object.values(L.TIMINGS));
eq('short words for a lead row', ['asap', 'pricing', 'nope', undefined].map(timingShort), ['ASAP', 'Price only', '', '']);
eq('soon means as soon as possible or this week', LEAD_TIMINGS.filter((t) => timingUrgent(t.key)).map((t) => t.key), ['asap', 'this-week']);

const form = read('lib/LeadFormPublic.svelte');
ok(/services: picked, timing,/.test(form), 'the form sends the answer');
ok(/role="radiogroup"/.test(form) && /timing === t\.key \? '' : t\.key/.test(form), 'one answer at a time, and a second tap clears it');
const leads = read('routes/Leads.svelte');
ok((leads.match(/timingShort\(l\.timing\)/g) || []).length >= 3, 'every lead row layout shows it');
ok(/timingShort\(lead\.timing\)/.test(read('lib/LeadDrill.svelte')), 'the lead sheet shows it');

console.log(`lead timing: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
