// Crew spotted work: the note, which ones the office still has to act on,
// and the quote it starts.
//
//   node scripts/spotted.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as S from '../src/lib/spotted.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

eq('the note, tidied, with who and when', S.spottedNote('  Gutters   overflowing at the back ', 'Jules', 'T'), { text: 'Gutters overflowing at the back', by: 'Jules', at: 'T' });
eq('too short to mean anything', S.spottedNote('ok', 'Jules', 'T'), null);
ok(S.spottedNote('x'.repeat(500), 'J', 'T').text.length === 280, 'clipped');

const today = '2026-10-13';
const jobs = [
  { id: 1, spotted: { text: 'Gutters full', at: '2026-10-12T10:00:00Z' } },
  { id: 2, spotted: { text: 'Deck wash', at: '2026-10-13T09:00:00Z' } },
  { id: 3, spotted: { text: 'Quoted already', at: '2026-10-12T10:00:00Z', quoteNum: 1004 } },
  { id: 4, spotted: { text: 'Set aside', at: '2026-10-12T10:00:00Z', dismissed: true } },
  { id: 5, spotted: { text: 'Long ago', at: '2026-07-01T10:00:00Z' } },
  { id: 6 }
];
eq('open: not quoted, not set aside, last 45 days, newest first', S.openSpotted(jobs, today).map((j) => j.id), [2, 1]);

const book = [
  { key: 'gutter-cleaning', label: 'Gutter cleaning', rate: 175, unit: 'flat', priced: true },
  { key: 'deck-wash', label: 'Deck washing', rate: 2, unit: 'per sq ft', priced: true },
  { key: 'mow', label: 'Mow', rate: 55, unit: 'per visit', priced: true }
];
let n = 0;
const q = S.quoteFromSpotted({ id: 7, clientId: 2, spotted: { text: 'Gutters overflowing at the back, deck needs a wash', by: 'Jules' } }, { id: 2, name: 'Priya Nand', phone: '705', address: '22 Orchard' }, book, () => 'k' + (++n));
eq('the quote: price-book lines the note names, priced from the book', q.items.map((i) => [i.description, i.qty, i.rate, i.amount]), [['Gutter cleaning', 1, 175, 175]]);
eq('…for the customer, with the crew\'s words kept for the office', [q.fields.clientId, q.fields.clientName, q.fields.spottedJobId, /Crew spotted on job #7 \(Jules\)/.test(q.fields.internalNotes)], [2, 'Priya Nand', 7, true]);
eq('the AI box starts from the note', q.fields.spottedNote, 'Gutters overflowing at the back, deck needs a wash');

ok(/<SpottedWork \{job\} client=\{c\} \/>/.test(read('lib/JobDrill.svelte')), 'the job has "Spotted more work here?"');
ok(/key: 'crew-spotted'/.test(read('routes/Dashboard.svelte')), 'the dashboard says the crew spotted work');
ok(/q\?\.spottedNote/.test(read('lib/QuoteDrill.svelte')), 'the quote builder starts the AI box from the crew\'s note');

console.log(`spotted: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
