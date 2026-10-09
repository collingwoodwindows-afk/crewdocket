// When the customer would like it done, picked as they accept a quote: the
// app's list and the server's must be the same keys and words.
//
//   node scripts/accept-timing.test.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ACCEPT_TIMINGS, wantsItLine } from '../src/lib/acceptTiming.js';

const require = createRequire(import.meta.url);
const Q = require('../../functions/lib/quotes.js');
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

eq('the page offers exactly what the server keeps', ACCEPT_TIMINGS.map((t) => t.key), Object.keys(Q.ACCEPT_TIMINGS));
eq('in the same words', ACCEPT_TIMINGS.map((t) => t.label), Object.values(Q.ACCEPT_TIMINGS));
eq('the office line', ['asap', 'this-week', 'next-weeks', 'flexible', 'nope'].map(wantsItLine), ['Wants it ASAP', 'Wants it this week', 'Wants it next 2 weeks', 'Any time suits them', '']);
eq('extras: a known timing and a tidied note', Q.acceptExtras({ when: 'this-week', acceptNote: '  gate   code 1234 ' }), { timing: 'this-week', note: 'gate code 1234' });
eq('extras: anything else is dropped', Q.acceptExtras({ when: 'tuesday', acceptNote: 5 }), { timing: '', note: '' });
eq('extras: a prototype name is not a timing', Q.acceptExtras({ when: '__proto__' }).timing, '');
eq('extras: a long note is clipped', Q.acceptExtras({ acceptNote: 'x'.repeat(500) }).note.length, 300);
const pub = read('lib/QuotePublic.svelte');
ok(/if \(acceptWhen\) body\.when = acceptWhen;/.test(pub) && /body\.acceptNote = extra/.test(pub), 'the quote page sends both');
ok(/wantsItLine\(q\.acceptedTiming\)/.test(read('lib/QuoteDrill.svelte')), 'the quote sheet shows it');
ok(/wantsItLine\(top\.acceptedTiming\)/.test(read('routes/Dashboard.svelte')), 'the "Accepted — book it" row shows it');

console.log(`accept timing: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
