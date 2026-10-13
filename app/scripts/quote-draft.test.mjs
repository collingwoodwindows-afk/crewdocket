// A New quote closed with nothing on it is thrown away; anything a person
// put on it keeps it.
//
// Every tap of New quote writes a quote, so an abandoned one used to sit in
// the list for good: "Unnamed #1002 · Nothing on it yet · $0".
//
//   node scripts/quote-draft.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { isEmptyDraft, staleEmptyDrafts, STALE_DRAFT_MS } from '../src/lib/quoteDraft.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

let pass = 0;
const failures = [];
const ok = (cond, name) => { if (cond) pass++; else failures.push(name); };

// What createQuote writes, untouched.
const fresh = () => ({
  num: 1002, id: 1002, clientId: null, clientName: '', clientPhone: '', clientEmail: '', clientAddress: '',
  service: '', lines: [], items: [], subtotal: 0, hst: 0, grand: 0, deposit: 0, depositPct: 0, balance: 0,
  hstRate: 0.13, includeHst: true, date: '2026-10-07', expires: '2026-11-06', notes: '', status: 'draft',
  createdAt: 1, updatedAt: 1, createdBy: 'Dana Northfield'
});

ok(isEmptyDraft(fresh()) === true, 'a quote exactly as New quote made it is an empty draft');
ok(isEmptyDraft({ ...fresh(), lastEditedBy: 'Dana', lastEditedAt: 'x', expires: '2026-12-01' }) === true, 'moving the expiry alone is not content');

const keeps = [
  ['a linked client', { clientId: 'c1' }],
  ['a lead', { leadId: 'l1' }],
  ['a typed name', { clientName: 'Owen Pratt' }],
  ['a line', { items: [{ desc: 'Mow', qty: 1, rate: 50 }] }],
  ['a legacy line', { lines: [{ desc: 'Mow', price: 50 }] }],
  ['a price', { grand: 56.5 }],
  ['a deposit', { depositPct: 25 }],
  ['customer notes', { notes: 'Gate code 1234' }],
  ['internal notes', { internalNotes: 'hold the price' }],
  ['terms', { terms: 'Due on completion' }],
  ['bullets', { bullets: ['Beds edged'] }],
  ['a service', { service: 'Spring cleanup' }],
  ['being sent', { status: 'sent' }],
  ['a minted link', { shareId: 'q_abc' }]
];
for (const [what, patch] of keeps) ok(isEmptyDraft({ ...fresh(), ...patch }) === false, `${what} keeps the quote`);
ok(isEmptyDraft(fresh(), { shareId: 'q_session' }) === false, 'a link minted this session keeps the quote');
ok(isEmptyDraft(null) === false, 'no quote is nothing to throw away');

// Wiring: the builder's close discards through the store, which re-checks
// inside the write.
const qd = read('lib/QuoteDrill.svelte');
ok(/isEmptyDraft\(leaving, \{ shareId: shareIdForQuote\(leaving\) \}\)[\s\S]{0,120}discardEmptyQuote\(/.test(qd), 'closing the builder discards an empty draft');
const store = read('lib/store.svelte.js');
const fn = store.slice(store.indexOf('export async function discardEmptyQuote('), store.indexOf('export async function deleteQuote('));
ok(/if \(!row \|\| !isEmptyDraft\(row\)\) return \{\};/.test(fn), 'the store re-checks inside the write (another device may have added a line)');
ok(!/nextQuoteNum/.test(fn), 'the counter is left alone — a quote number is never reused');

// A v2 quote's stored grand is NOT a typed override. Read as one, every quote
// showed "Total override $0" when new, and a bundle link (which carries the
// override) switched off package choice and extras for the customer.
ok(/totalOverride: q\.totalOverride !== undefined\s+\? q\.totalOverride\s+: \(!Array\.isArray\(q\.items\) && typeof q\.grand === 'number' \? q\.grand : null\)/.test(store),
  'only a legacy row (no items) reads its grand as an override');


// A blank draft left behind by a reload: tidied from the list once it's half
// an hour old and not open; anything with something on it, or still young,
// or open, stays.
{
  const now = Date.parse('2026-10-13T20:00:00Z');
  const old = now - STALE_DRAFT_MS - 1000;
  const rows = [
    { id: 1001, status: 'draft', createdAt: old },
    { id: 1002, status: 'draft', createdAt: old, clientId: 7 },
    { id: 1003, status: 'draft', createdAt: now - 60 * 1000 },
    { id: 1004, status: 'draft', createdAt: old },
    { id: 1005, status: 'draft', createdAt: new Date(old).toISOString() },
    { id: 1006, status: 'draft' },
    { id: 1007, status: 'draft', createdAt: old, items: [{ desc: 'x' }] },
    { id: 1008, status: 'sent', createdAt: old }
  ];
  const got = staleEmptyDrafts(rows, { now, openId: 1004 });
  ok(JSON.stringify(got) === JSON.stringify([1001, 1005]), 'stale blank drafts: old, empty, not open (ISO dates too); no age, no tidy', JSON.stringify(got));
  ok(staleEmptyDrafts(rows, { now, shareIdFor: (q) => (q.id === 1001 ? 'quote_1001_abc' : '') }).includes(1001) === false, 'a draft with a link minted stays');
  const qs = read('routes/Quotes.svelte');
  ok(/staleEmptyDrafts\(store\.quotes, \{ openId: drills\.quoteId, shareIdFor: shareIdForQuote \}\)/.test(qs) && /discardEmptyQuote\(id\)/.test(qs), 'the Quotes list tidies them through the store (which re-checks in the write)');
}

console.log(`quote draft: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
