// The AI quote writer, the app's half: what is sent, what lands on the
// quote, the sentences for failures, and the demo's stand-in.
//
//   node scripts/ai-draft.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as A from '../src/lib/aiDraft.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

const book = [
  { key: 'mow-standard', label: 'Mow · standard lot', unit: 'per visit', rate: 55, priced: true, icon: 'leaf', defaultRate: 55 },
  { key: 'sod-install', label: 'Sod supply and install', unit: 'per sq ft', rate: 2.25, priced: true },
  { key: 'aeration', label: 'Core aeration', unit: 'per visit', rate: 90, priced: true },
  { key: 'overseed', label: 'Overseeding', unit: 'per sq ft', rate: 0, priced: false },
  { key: 'old', label: 'Old service', unit: 'flat', rate: 10, priced: true, hidden: true }
];

// ── What is sent ──────────────────────────────────────────────────────────
const sent = A.bookForAi(book);
eq('hidden services stay home; only key, name, unit, price and whether it is priced go', sent.map((s) => Object.keys(s).join()), Array(4).fill('key,label,unit,rate,priced'));
eq('an unpriced service says so', sent.find((s) => s.key === 'overseed').priced, false);

// ── What lands on the quote ───────────────────────────────────────────────
let n = 0;
const items = A.draftItems([
  { key: 'sod-install', description: 'Sod — 400 sq ft', qty: 400, rate: 2.25, amount: 900, priced: true },
  { key: null, description: 'Remove wasp nest', qty: 1, rate: 0, amount: 0, priced: false },
  { key: 'aeration', description: '', qty: 1, rate: 90 },
  { key: 'gone', description: 'A service since deleted', qty: 2, rate: 10 }
], book, () => 'k' + (++n));
eq('builder lines: description, qty, rate, amount; a price-book line keeps its unit and service', items.map((i) => [i._key, i.kind, i.description, i.qty, i.rate, i.amount, i.unit || null, i.serviceKey || null]), [
  ['k1', 'item', 'Sod — 400 sq ft', 400, 2.25, 900, 'per sq ft', 'sod-install'],
  ['k2', 'item', 'Remove wasp nest', 1, 0, 0, null, null],
  ['k3', 'item', 'A service since deleted', 2, 10, 20, null, null]
]);

// ── Where a lead's words start it ─────────────────────────────────────────
eq('a lead\'s notes, without the date stamps or the estimate line', A.leadSeed({ notes: '[2026-10-08] Asked about: Mow. Estimate shown: $216.00 before HST — 18 windows · Window cleaning, both sides. Big corner lot, dog in the yard.', service: 'Mow' }), 'Asked about: Mow. Big corner lot, dog in the yard.');
eq('no notes: what they asked about', A.leadSeed({ service: 'Core aeration' }), 'Asked about: Core aeration.');
eq('no lead, no seed', A.leadSeed(null), '');

// ── Failures, in plain words ──────────────────────────────────────────────
eq('not switched on', A.aiErrorText({ code: 'functions/failed-precondition', message: 'not-configured', details: { reason: 'not-configured' } }), "The AI writer isn't switched on for this account yet.");
ok(/resets tomorrow/.test(A.aiErrorText({ message: 'daily-cap', details: { reason: 'daily-cap' } })), 'the daily cap');
ok(/price book first/.test(A.aiErrorText({ message: 'no-price-book' })), 'no price book');
ok(/by hand/.test(A.aiErrorText(new Error('internal'))), 'anything else: add the lines by hand');

// ── The demo ──────────────────────────────────────────────────────────────
const demo = A.demoDraft('Mow the front, lay 400 sq ft of sod, core aeration and overseed the back', book);
eq('the demo matches services by name, a number before one is its quantity', demo.lines.map((l) => [l.key, l.qty, l.amount]), [['mow-standard', 1, 55], ['sod-install', 400, 900], ['aeration', 1, 90]]);
ok(demo.questions.some((q) => /overseeding/.test(q)), 'and asks how much where it has no number', JSON.stringify(demo.questions));
eq('nothing matched, nothing drafted', A.demoDraft('paint the fence', book).lines, []);

// ── Wiring ───────────────────────────────────────────────────────────────
const qd = read('lib/QuoteDrill.svelte');
ok(/<AiQuoteDraft book=\{serviceBook\}/.test(qd), 'the quote builder has the box, fed the live price book');
ok(/expanded=\{items\.length === 0\}/.test(qd) && /leadSeed\(l\)/.test(qd), 'open on an empty quote, starting from the lead\'s words');
ok(/toast\.undo\(/.test(qd.slice(qd.indexOf('async function addDraftLines'), qd.indexOf('async function addDiscount'))), 'one undo takes the drafted lines back off');
const box = read('lib/AiQuoteDraft.svelte');
ok(/\{#if on\}/.test(box) && /probe: true/.test(box), 'hidden where the AI isn\'t switched on (asked once)');
ok(/book: bookForAi\(book\)/.test(box), 'sends the live price book');
ok(/demoDraft\(/.test(box), 'the demo drafts without an AI');
const idx = readFileSync(fileURLToPath(new URL('../../functions/index.js', import.meta.url)), 'utf8');
ok(/exports\.aiQuoteDraft = require\('\.\/ai-fns\.js'\)\.aiQuoteDraft/.test(idx), 'the function is exported');

console.log(`ai draft: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
