// Wipe guard — the last thing between a builder typo and a permanent hole in
// the business record. This suite pins functions/wipe-guard.js, the SERVER
// copy that formspreeLead and stripeWebhook transact through.
//
// WHAT THIS SUITE EXISTS TO STOP
// ------------------------------
// On 2026-05-15 a builder read `raw.leads` (undefined — the on-disk field is
// `formspreeLeads`), `replaceById(undefined, …)` returned [], and
// `formspreeLeads: []` went to the server. Firestore has no undo. 27 leads
// were destroyed. The guard that grew out of that incident has never had a
// single automated test; the only evidence it works is that nobody has
// noticed it not working.
//
// The server guard is deliberately STRICTER than the client's: these functions
// only ever append or edit in place, so ANY shrink is provably a bug. There is
// no shrink floor and no shrink fraction here — 5 → 4 is refused.
//
// The alias seam (`leads` ⇄ `formspreeLeads`) is the incident itself and gets
// its own suite: aliasing.test.mjs. This one owns the mechanics — shrink,
// append, wipe, shape tolerance, the settings map, and the error contract.
//
// Pure node, zero deps. Run: node v2/scripts/wipeguard.test.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  GUARDED_ARRAY_FIELDS, GUARDED_MAP_FIELDS, assertNoArrayLoss
} = require('../../functions/wipe-guard.js');

let pass = 0, fail = 0;
const failures = [];
const sections = [];
function section(label) { sections.push(label); }

function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}

// `assertNoArrayLoss` communicates by throwing. These two are the whole
// vocabulary of the suite.
function blocked(name, raw, patch, label = 'test') {
  let threw = null;
  try { assertNoArrayLoss(raw, patch, label); } catch (e) { threw = e; }
  ok(name, threw !== null && threw.code === 'wipe-guard',
     threw ? `threw ${threw.code || 'no code'}: ${threw.message}` : 'no throw — THE WRITE WOULD HAVE COMMITTED');
  return threw;
}
function passes(name, raw, patch, label = 'test') {
  let threw = null;
  try { assertNoArrayLoss(raw, patch, label); } catch (e) { threw = e; }
  ok(name, threw === null, threw ? `refused a legitimate write: ${threw.message}` : '');
}

// n plausible business records. Identity doesn't matter to the guard — only
// length does — but distinct ids keep the failure messages readable.
const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: 'row ' + (i + 1) }));

// ═══════════════════════════════════════════════════════════════════════════
// 1 · EVERY GUARDED FIELD, EVERY DIRECTION
// ═══════════════════════════════════════════════════════════════════════════
// Driven off the exported list, not a hand-copy of it: a field added to the
// guard is covered by this block the moment it is added, and a field REMOVED
// from the guard silently loses its tests rather than silently keeping green
// ones (§2 pins the roster size so a removal is still caught).

section('every guarded array field');
for (const f of GUARDED_ARRAY_FIELDS) {
  blocked(`${f}: 5 → 4 is refused`,   { [f]: rows(5) },  { [f]: rows(4) });
  blocked(`${f}: 27 → 1 is refused`,  { [f]: rows(27) }, { [f]: rows(1) });
  blocked(`${f}: 27 → [] is refused`, { [f]: rows(27) }, { [f]: [] });
  blocked(`${f}: 2 → [] is refused`,  { [f]: rows(2) },  { [f]: [] });
  blocked(`${f}: 1 → [] is refused`,  { [f]: rows(1) },  { [f]: [] });
  passes(`${f}: 5 → 5 commits`,       { [f]: rows(5) },  { [f]: rows(5) });
  passes(`${f}: 5 → 6 commits`,       { [f]: rows(5) },  { [f]: rows(6) });
  passes(`${f}: 0 → 1 commits`,       { [f]: [] },       { [f]: rows(1) });
  passes(`${f}: untouched by the patch`, { [f]: rows(27) }, { notes: 'hello' });
  // `leads` is the ONE roster entry this assertion cannot hold for, and the
  // exception is the point rather than an oversight. Every other guarded field
  // may legitimately appear for the first time on a doc that did not have it.
  // A top-level `leads` array may NOT: this business stores the lead book under
  // `formspreeLeads` and aliases it to `leads` in memory, so a second array
  // under `leads` sits BESIDE the real one and permanently disarms the alias
  // every reader resolves through. 27 real leads were destroyed by exactly that
  // shape on 2026-05-15, and Firestore has no undo.
  //
  // So creating it is refused outright, and the refusal names the canonical key.
  if (f !== 'leads') {
    passes(`${f}: absent from the doc`,  {},                { [f]: rows(3) });
  } else {
    blocked(`${f}: CREATING it is refused outright`, {}, { [f]: rows(3) });
    passes('formspreeLeads: absent from the doc',    {}, { formspreeLeads: rows(3) });
  }
}

// The roster itself. A field silently dropped from the list is a field that
// goes back to being writable to zero, which is how campaigns / crewRoster /
// recurringSeries / contractorBatches spent their whole lives undefended.
section('guarded roster');
{
  const expected = [
    'clients', 'jobs', 'invoices', 'formspreeLeads', 'leads',
    'payments', 'commercialJobs', 'quotes', 'templates',
    'cleanerExtras', 'payoutRecords',
    'campaigns', 'contractorBatches', 'crewRoster', 'recurringSeries'
  ];
  for (const f of expected) {
    ok(`roster still guards ${f}`, GUARDED_ARRAY_FIELDS.includes(f));
  }
  ok('roster has no extras beyond the pinned 15',
     GUARDED_ARRAY_FIELDS.length === expected.length,
     `list is ${GUARDED_ARRAY_FIELDS.length}: ${GUARDED_ARRAY_FIELDS.join(', ')} — if this is a deliberate addition, add it to the pin above`);
  ok('settings is the only guarded map',
     GUARDED_MAP_FIELDS.length === 1 && GUARDED_MAP_FIELDS[0] === 'settings',
     JSON.stringify(GUARDED_MAP_FIELDS));
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · SHAPE TOLERANCE — the guard must never be the thing that crashes
// ═══════════════════════════════════════════════════════════════════════════
// It runs inside a transaction on the hot SMS path. A TypeError here fails a
// customer's inbound text, so every junk shape has to be a quiet no-op rather
// than a throw of the wrong kind.

section('shape tolerance');
passes('null raw',              null,      { jobs: rows(1) });
passes('undefined raw',         undefined, { jobs: rows(1) });
passes('raw is a string',       'nope',    { jobs: rows(1) });
passes('raw is an array',       [1, 2, 3], { jobs: rows(1) });
passes('null patch',            { jobs: rows(27) }, null);
passes('undefined patch',       { jobs: rows(27) }, undefined);
passes('patch is a string',     { jobs: rows(27) }, 'nope');
passes('empty patch',           { jobs: rows(27) }, {});
// A patch value that is not an array is not a replacement of the array — it is
// something else entirely (a FieldValue sentinel, a scalar). Skipped, not
// guessed at.
passes('patch field is a string',    { jobs: rows(27) }, { jobs: 'oops' });
passes('patch field is a number',    { jobs: rows(27) }, { jobs: 0 });
passes('patch field is null',        { jobs: rows(27) }, { jobs: null });
passes('patch field is undefined',   { jobs: rows(27) }, { jobs: undefined });
passes('patch field is an object',   { jobs: rows(27) }, { jobs: { 0: 'a' } });
// …and the mirror: a doc whose field is junk has nothing measurable to lose.
passes('raw field is a string', { jobs: 'corrupt' }, { jobs: [] });
passes('raw field is an object', { jobs: { a: 1 } }, { jobs: [] });
passes('raw field is null',     { jobs: null },      { jobs: [] });

// ═══════════════════════════════════════════════════════════════════════════
// 3 · UNGUARDED FIELDS ARE UNGUARDED — on purpose, and visibly so
// ═══════════════════════════════════════════════════════════════════════════
// These pass. That is not a bug in the guard, it is the reason the roster in
// §1 has to be extended in the same commit that introduces a new array.

section('unguarded fields');
{
  const unguarded = ['messages', 'threads', 'photos', 'publicShares', 'notifications', 'auditLog'];
  for (const f of unguarded) {
    ok(`${f} is genuinely outside the roster`, !GUARDED_ARRAY_FIELDS.includes(f),
       'it IS guarded now — delete this line and add per-field coverage in §1');
    passes(`${f}: 50 → [] is NOT refused`, { [f]: rows(50) }, { [f]: [] });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · THE SETTINGS MAP — destruction that looks like nothing on screen
// ═══════════════════════════════════════════════════════════════════════════
// `settings` is the pay-rate map. Emptying it reverts every cleaner's cut to
// the code default and the payout numbers stay plausible, so the guard counts
// KEYS the way it counts records.

section('settings map');
const pay = { duk: 0.30, chris: 0.30, shiro: 0.35, jess: 0.25 };
blocked('settings: 4 keys → 3 is refused', { settings: pay }, { settings: { duk: 0.30, chris: 0.30, shiro: 0.35 } });
blocked('settings: 4 keys → {} is refused', { settings: pay }, { settings: {} });
blocked('settings: 1 key → {} is refused',  { settings: { duk: 0.30 } }, { settings: {} });
passes('settings: same keys, new rates',    { settings: pay }, { settings: { ...pay, duk: 0.35 } });
passes('settings: a new cleaner is added',  { settings: pay }, { settings: { ...pay, ian: 0.30 } });
passes('settings: absent from the doc',     {},                { settings: pay });
passes('settings: patch is an array',       { settings: pay }, { settings: [] });
passes('settings: patch is null',           { settings: pay }, { settings: null });
passes('settings: patch is a string',       { settings: pay }, { settings: 'reset' });
passes('settings: patch is a number',       { settings: pay }, { settings: 0 });
// KNOWN HOLE, pinned so a fix is a visible change and not a surprise: a doc
// whose `settings` is an ARRAY measures as 0 prior keys, so any map replaces
// it. Real data has never carried that shape.
passes('settings: array-shaped prior state measures as 0 keys',
       { settings: ['duk', 'chris'] }, { settings: {} });

// ═══════════════════════════════════════════════════════════════════════════
// 5 · THE ERROR CONTRACT — what the caller and the log actually receive
// ═══════════════════════════════════════════════════════════════════════════
// Callers branch on `err.code === 'wipe-guard'` to tell a refusal from a
// Firestore fault. The message is the only forensic record of what almost
// happened, so the counts have to be IN it.

section('error contract');
{
  const e = blocked('refusal is raised', { formspreeLeads: rows(27) }, { formspreeLeads: rows(1) }, 'formspreeLead');
  ok('error carries code wipe-guard', e?.code === 'wipe-guard', String(e?.code));
  ok('message names the caller',      /\[formspreeLead\]/.test(e?.message || ''), e?.message);
  ok('message names the field',       /"formspreeLeads"/.test(e?.message || ''), e?.message);
  ok('message carries the prior count', /had 27/.test(e?.message || ''), e?.message);
  ok('message carries the patch count', /patch has 1/.test(e?.message || ''), e?.message);
  ok('array refusals count records',  /27 records/.test(e?.message || ''), e?.message);
  ok('error is a real Error',         e instanceof Error);
}
{
  const e = blocked('map refusal is raised', { settings: pay }, { settings: {} }, 'stripeWebhook');
  ok('map refusals count keys', /4 keys/.test(e?.message || ''), e?.message);
  ok('map message names settings', /"settings"/.test(e?.message || ''), e?.message);
}
// Arrays are checked before maps, and the first offending field in roster
// order is the one reported — so a patch that breaks several things names the
// one nearest the top of the list rather than an arbitrary one.
{
  const e = blocked('a multi-field disaster reports the first roster hit',
                    { clients: rows(40), jobs: rows(80), settings: pay },
                    { clients: rows(1), jobs: rows(1), settings: {} });
  ok('reports clients, not jobs or settings', /"clients"/.test(e?.message || ''), e?.message);
}

// ═══════════════════════════════════════════════════════════════════════════
// 6 · REPLAYS — the two functions that actually transact on the fat doc
// ═══════════════════════════════════════════════════════════════════════════

section('function replays');
{
  // formspreeLead, working correctly: append one lead, touch nothing else.
  const doc = { formspreeLeads: rows(27), clients: rows(40), invoices: rows(109), settings: pay };
  passes('formspreeLead appends a lead',
         doc, { formspreeLeads: [...rows(27), { id: 28, name: 'new enquiry' }] });
  // formspreeLead, with the May bug: builder read the wrong key, replaceById
  // returned [], one lead is written over twenty-seven.
  blocked('formspreeLead with the 2026-05-15 bug', doc, { formspreeLeads: [{ id: 1, name: 'new enquiry' }] });

  // stripeWebhook: append a payment, edit one invoice in place.
  const paidInvoices = rows(109).map((r, i) => (i === 4 ? { ...r, status: 'paid' } : r));
  passes('stripeWebhook reconciles a payment',
         doc, { payments: [{ id: 1, amount: 452 }], invoices: paidInvoices });
  ok('the reconciled invoice list is the same length', paidInvoices.length === 109);
  // A webhook handler that filtered instead of mapping.
  blocked('stripeWebhook that filtered instead of mapping',
          doc, { invoices: rows(109).filter((_, i) => i === 4) });
}

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nwipe guard: ${pass} passed, ${fail} failed  (${sections.length} sections)\n`);
process.exit(fail ? 1 : 0);
