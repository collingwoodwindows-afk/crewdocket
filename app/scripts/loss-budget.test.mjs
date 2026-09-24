// GATES 2.4 AND 2.5 — the two data-loss holes, graded.
//
// WHAT THIS SUITE EXISTS TO STOP
// ------------------------------
// Two failures that share a shape: both are silent, both are unrecoverable, and
// both were previously prevented by CONVENTION rather than by structure.
//
//   2.4  THE FOSSIL LEAD KEY. This business stores its lead book under
//        `formspreeLeads` and aliases it to `leads` in memory. The alias has one
//        precondition — no top-level `leads` array on the document — so the
//        moment anything writes that key it lands BESIDE the real array and
//        permanently disarms the aliasing. Every builder in the app then reads a
//        fossil, forever, with no undo. 27 real leads were destroyed by that
//        exact shape on 2026-05-15.
//        The known caller was fixed (ai-tools.js:883,912 return the canonical
//        key). That was convention: `writeDataPatch` forwards whatever key a
//        builder returns, and the guard had NO refusal on it. Now it does, and
//        §1 grades the refusal rather than the caller's manners.
//
//   2.5  THE SLOW DRAIN. Every check used to be per-write against the
//        immediately preceding read, so a loop removing three rows a call was
//        legal on every single write and drained a 181-client book to zero in
//        about sixty of them — no refusal, no toast, nothing in the trip log,
//        because nothing ever tripped. §3 runs the drain for real, in the
//        shapes that are most plausible rather than the most dramatic, and §4
//        grades whether a human can SEE the counter before it refuses.
//
// WHAT IS GRADED WHERE, AND WHY THE TWO GUARDS DISAGREE
// ----------------------------------------------------
// There are two implementations on purpose and they have OPPOSITE policies on
// the same key, which is the kind of thing that looks like drift and is not:
//
//   functions/wipe-guard.js   REFUSES. Its callers are webhooks — Stripe,
//                             Twilio, Formspree — with retry semantics and no
//                             human in front of them, and it tolerates NO row
//                             loss at all, which is why it needs no cumulative
//                             budget (§2 proves the bound is zero).
//   v2/src/lib/firestore.js   REWRITES. Its caller is a cleaner on a roof who
//                             just tapped Save. A refusal there takes them
//                             offline for a bug that has a safe, complete,
//                             automatic fix. It DOES tolerate per-write loss —
//                             real deletions happen one at a time — which is
//                             exactly why it is the one that needs a session
//                             budget (§3).
//
// §5 pins that divergence as deliberate, so the next person to "unify" them has
// to read the reason first.
//
// HOW IT RUNS THE REAL CODE
// -------------------------
// The server module is a plain CommonJS require. The client guard cannot be
// imported by node — firestore.js calls initializeApp() at module eval and pulls
// in a Svelte-runes module — so, exactly as guard-idset.test.mjs already does,
// this suite EXTRACTS the guard's declarations out of that file by name and
// evaluates them in a sandbox with `localStorage` and `console` supplied. It is
// the real implementation, not a copy. §0 fails loudly if a refactor breaks the
// extraction, rather than letting the rest of the suite pass against nothing.
//
// FAIL SAFE IS A GRADED PROPERTY, NOT A COMMENT. A guard that false-positives
// takes Sam offline mid-shift, which is worse than the bug it prevents. Every
// section here carries the writes that must still COMMIT alongside the ones that
// must be refused, and §2's and §3's known limits are written down as passing
// tests rather than left for someone to discover in the data.
//
// Pure node, zero deps. Run: node v2/scripts/loss-budget.test.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));       // v2/scripts
const REPO = join(HERE, '..', '..');
const CLIENT_PATH = join(REPO, 'v2', 'src', 'lib', 'firestore.js');
const SERVER_PATH = join(REPO, 'functions', 'wipe-guard.js');
const AITOOLS_PATH = join(REPO, 'functions', 'ai-tools.js');
const INDEX_PATH = join(REPO, 'functions', 'index.js');

const clientSrc = readFileSync(CLIENT_PATH, 'utf8');
const serverSrc = readFileSync(SERVER_PATH, 'utf8');
const aiToolsSrc = readFileSync(AITOOLS_PATH, 'utf8');
const indexSrc = readFileSync(INDEX_PATH, 'utf8');

const S = require('../../functions/wipe-guard.js');

let pass = 0, fail = 0;
const failures = [];
const sections = [];
function section(label) { sections.push(label); }

function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// n plausible records, ids `from`…`from+n-1`.
const rows = (n, from = 1) =>
  Array.from({ length: n }, (_, i) => ({ id: from + i, name: 'row ' + (from + i) }));

// ═══════════════════════════════════════════════════════════════════════════
// 0 · THE EXTRACTOR — same convention guard-idset.test.mjs relies on
// ═══════════════════════════════════════════════════════════════════════════
// Every top-level function in these files closes with `}` in column 0. Consts
// are read by balancing brackets from the `=` to the first `;` at depth zero.

function declOf(src, name) {
  const re = new RegExp(`^(?:export\\s+)?(?:async\\s+)?(function|const)\\s+${name}\\b`, 'm');
  const m = re.exec(src);
  if (!m) return null;
  const start = m.index;
  if (m[1] === 'function') {
    const end = src.indexOf('\n}', start);
    if (end < 0) return null;
    return { start, text: src.slice(start, end + 2).replace(/^export\s+/, '') };
  }
  let depth = 0;
  for (let i = src.indexOf('=', start); i >= 0 && i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ';' && depth === 0) return { start, text: src.slice(start, i + 1).replace(/^export\s+/, '') };
  }
  return null;
}

const NEEDED = [
  'GUARDED_ARRAY_FIELDS', 'GUARDED_MAP_FIELDS', 'EMPTIABLE_FIELDS',
  'FIELD_ALIASES', 'FIELD_LABEL',
  'SHRINK_FLOOR', 'SHRINK_FRACTION', 'allowedDrop',
  'LOSS_BUDGET_FRACTION', 'LOSS_BUDGET_FLOOR', 'lossHiWater', 'lossSpent',
  'idKeyOf', 'idCensus', 'prevRowsOf', 'provableRemovals',
  'budgetKeyOf', 'lossBudgetFor', 'getLossBudgets', 'resetLossBudgets', 'commitLossTally',
  'GUARD_LOG_KEY', 'GUARD_LOG_MAX', 'recordGuardTrip', 'getGuardTrips',
  'prevLengthOf', 'refuse', 'assertNotWiping', 'canonicalizeLeadsKey'
];
const EXPORTED = [
  'assertNotWiping', 'prevLengthOf', 'provableRemovals', 'allowedDrop',
  'budgetKeyOf', 'lossBudgetFor', 'getLossBudgets', 'resetLossBudgets',
  'commitLossTally', 'getGuardTrips', 'canonicalizeLeadsKey',
  'GUARDED_ARRAY_FIELDS', 'LOSS_BUDGET_FLOOR', 'LOSS_BUDGET_FRACTION'
];

section('extraction');
const chunks = [];
for (const name of NEEDED) {
  const d = declOf(clientSrc, name);
  ok(`extracted ${name} from firestore.js`, d !== null,
     'the client guard was refactored out of the shape this suite can read — fix the extractor, do not delete the test');
  if (d) chunks.push(d);
}
chunks.sort((a, b) => a.start - b.start);

// A fresh guard per group: the loss budget is SESSION state, and a suite that
// shared one session between cases would grade later tests against earlier
// ones' spending.
function newClient() {
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
  const warned = [];
  const con = {
    error: () => {}, warn: (...a) => warned.push(a.join(' ')),
    info: () => {}, log: () => {}
  };
  const body = chunks.map((c) => c.text).join('\n\n');
  // eslint-disable-next-line no-new-func
  const factory = new Function('localStorage', 'console',
    `${body}\nreturn { ${EXPORTED.join(', ')} };`);
  const api = factory(localStorage, con);
  api.__warned = warned;
  return api;
}

let CLIENT_OK = true;
try { newClient(); }
catch (e) { CLIENT_OK = false; ok('the extracted client guard evaluates', false, e.message); }
if (CLIENT_OK) ok('the extracted client guard evaluates', true);
ok('the server module exports the lead-key rule', typeof S.assertCanonicalLeadsKey === 'function');

// ─── vocabulary ────────────────────────────────────────────────────────────
function sBlocked(name, raw, patch, label = 'test') {
  let threw = null;
  try { S.assertNoArrayLoss(raw, patch, label); } catch (e) { threw = e; }
  ok(name, threw !== null && threw.code === 'wipe-guard',
     threw ? `threw ${threw.code || 'no code'}: ${threw.message}` : 'no throw — THE WRITE WOULD HAVE COMMITTED');
  return threw;
}
function sPasses(name, raw, patch, label = 'test') {
  let threw = null;
  try { S.assertNoArrayLoss(raw, patch, label); } catch (e) { threw = e; }
  ok(name, threw === null, threw ? `refused a legitimate write: ${threw.message}` : '');
  return threw;
}
function cBlocked(g, name, raw, patch, label = 'test', opts) {
  let threw = null;
  try { g.assertNotWiping(raw, patch, label, opts); } catch (e) { threw = e; }
  ok(name, threw !== null && threw.code === 'wipe-guard',
     threw ? `threw ${threw.code || 'no code'}: ${threw.message}` : 'no throw — THE WRITE WOULD HAVE COMMITTED');
  return threw;
}
function cPasses(g, name, raw, patch, label = 'test', opts) {
  let threw = null;
  try { g.assertNotWiping(raw, patch, label, opts); } catch (e) { threw = e; }
  ok(name, threw === null, threw ? `refused a legitimate write: ${threw.message}` : '');
  return threw;
}
// A write that COMMITS: check, then charge the session the way writeDataPatchTx
// does once the transaction resolves. Throws if the guard refused.
function cCommit(g, raw, patch, label = 'test', opts) {
  const losses = g.assertNotWiping(raw, patch, label, opts);
  g.commitLossTally(losses);
  return losses;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 · GATE 2.4 — THE FOSSIL LEAD KEY IS REFUSED BY STRUCTURE
// ═══════════════════════════════════════════════════════════════════════════
// The refusal has to live in the guard, not in the callers. A caller that writes
// the canonical key is a caller behaving well; the next one need not.

section('2.4 · the lead key is refused, not merely avoided');
{
  // THE HEADLINE: on the live document shape — a real lead book under the
  // canonical name — a `leads` patch is refused even though it is LONGER.
  // Rule 1 cannot see this and never could: 28 > 27 scores as growth.
  eq('a `leads` patch is measured against the canonical array', S.prevLengthOf({ formspreeLeads: rows(27) }, 'leads'), 27);
  const live = sBlocked('a `leads` array beside a real lead book is refused',
                        { formspreeLeads: rows(27), clients: rows(40) }, { leads: rows(28) });
  eq('the refusal names the rule', live?.guardKind, 'leads-key');
  eq('…and the field it refused', live?.field, 'leads');
  eq('…and hands back the key to use instead', live?.canonicalField, 'formspreeLeads');
  ok('the message names the canonical key', /formspreeLeads/.test(live?.message || ''), live?.message);
  ok('…and says what the damage is', /disarms the alias/.test(live?.message || ''), live?.message);
  ok('it is a real Error carrying the guard code', live instanceof Error && live.code === 'wipe-guard');

  // CREATION IS THE HAZARD, so an empty document is not a safe place to do it.
  // A brand-new tenant's cwc/data is exactly `{}`.
  sBlocked('creating it on an empty document is refused', {}, { leads: rows(3) });
  sBlocked('…on a document with a business record but no leads', { clients: rows(40) }, { leads: rows(1) });
  sBlocked('…and an EMPTY array disarms the alias just as well', { formspreeLeads: rows(27) }, { leads: [] });

  // RULE 0 RUNS FIRST. A patch that both mints the key and truncates something
  // must report the mint: the truncation is refused and forgotten, the mint
  // would have been permanent.
  const both = sBlocked('a patch that mints AND truncates reports the mint',
                        { formspreeLeads: rows(27), clients: rows(40) },
                        { clients: rows(1), leads: rows(30) });
  eq('…by name', both?.guardKind, 'leads-key');
}

section('2.4 · and it does not refuse honest work');
{
  // The canonical write — every write today's code makes.
  sPasses('the canonical key is untouched by the rule', { formspreeLeads: rows(27) }, { formspreeLeads: rows(28) });
  sPasses('a first-ever canonical write on an empty doc', {}, { formspreeLeads: rows(1) });
  sPasses('the migration write: legacy rows moved onto the canonical name',
          { leads: rows(27) }, { formspreeLeads: rows(27) });

  // CARVE-OUT 1 — only an ARRAY disarms aliasLeadsIn. A FieldValue.delete()
  // sentinel is how anyone will ever REPAIR a document that has the fossil, and
  // the rule that exists to prevent the fossil must not block its removal.
  const sentinel = { _methodName: 'deleteField' };
  sPasses('a delete sentinel under `leads` is not the hazard', { formspreeLeads: rows(27) }, { leads: sentinel });
  sPasses('nor is a scalar', { formspreeLeads: rows(27) }, { leads: null });

  // CARVE-OUT 2 — a document that ALREADY carries the array. Refusing cannot
  // un-mint the key, and it WOULD break the live consent stamp at
  // functions/index.js:585, which writes `patch.leads` in place on any doc
  // that has that array. A refusal there drops a real STOP reply on the floor.
  sPasses('the twilioInbound consent stamp on a doc that already has `leads`',
          { leads: rows(9), formspreeLeads: rows(9), clients: rows(40) },
          { leads: rows(9).map((r, i) => (i === 2 ? { ...r, smsOptOut: true } : r)) });
  sPasses('a pure legacy document editing its only lead array in place',
          { leads: rows(27) }, { leads: rows(27).map((r, i) => (i === 0 ? { ...r, status: 'booked' } : r)) });

  // And loss under the fossil name is still rules 1 and 2's job on such a doc.
  sBlocked('loss under `leads` is still refused on a doc that has it',
           { leads: rows(27) }, { leads: rows(20) });
  sBlocked('…including a same-length swap', { leads: rows(27) }, { leads: rows(27, 900) });
}

section('2.4 · every server writer inherits it');
{
  // STRUCTURE, NOT CONVENTION: the claim is that no server write path can carry
  // the key, which is only true if the rule sits inside the one function they
  // all call. These are source pins and are labelled as such.
  const assertBody = declOf(serverSrc, 'assertNoArrayLoss')?.text || '';
  ok('assertNoArrayLoss was found', assertBody.length > 0);
  ok('assertNoArrayLoss calls the lead-key rule',
     /assertCanonicalLeadsKey\(raw, patch, label\)/.test(assertBody),
     'the rule exists but nothing runs it — every caller is back to convention');
  const firstGuardLine = assertBody.indexOf('assertCanonicalLeadsKey');
  const firstLoop = assertBody.indexOf('for (const f of');
  ok('…before any counting happens', firstGuardLine > 0 && firstGuardLine < firstLoop,
     'a patch that mints the key AND shrinks an array would report the wrong rule');

  // Both ai-tools writers route through it, so no assistant tool can bypass it
  // by returning a `leads` key — which is precisely what this file did until
  // 2026-08-02.
  const dataWriter = declOf(aiToolsSrc, 'writeDataPatch')?.text || '';
  const quotesWriter = declOf(aiToolsSrc, 'writeQuotesPatch')?.text || '';
  ok('ai-tools writeDataPatch guards every builder it runs', /assertNoArrayLoss\(raw, patch, label\)/.test(dataWriter));
  ok('ai-tools writeQuotesPatch guards every builder it runs', /assertNoArrayLoss\(raw, patch, label\)/.test(quotesWriter));
  ok('ai-tools imports the shared module rather than its own copy',
     /require\(["']\.\/wipe-guard\.js["']\)/.test(aiToolsSrc) && !/function\s+assertNoArrayLoss\s*\(/.test(aiToolsSrc));
  ok('no ai-tools builder returns a top-level `leads` key',
     !/return\s*\{\s*leads\s*:/.test(aiToolsSrc),
     'a builder is writing the fossil name again — the guard now refuses it, but the tool is broken');

  // The fat-doc webhooks. The count is not pinned to an exact number because
  // call sites legitimately come and go; what is pinned is that they exist and
  // that index.js reaches the guard through the module.
  const calls = (indexSrc.match(/assertNoArrayLoss\(/g) || []).length;
  ok('index.js guards its fat-doc writes', calls >= 8, `found ${calls} call sites`);
  ok('…through the shared module', /require\(["']\.\/wipe-guard(\.js)?["']\)/.test(indexSrc));
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · GATE 2.5 ON THE SERVER — the cumulative bound is ZERO, by construction
// ═══════════════════════════════════════════════════════════════════════════
// The server needs no session budget, and adding one would be dead machinery in
// a Cloud Functions instance shared across invocations. The reason is stronger
// than "nobody drains it": it tolerates NO per-write loss at all, so there is
// nothing for a counter to accumulate. That claim is worth proving rather than
// asserting, because it is the whole argument for not building the thing.

section('2.5 · the server tolerates no loss at all');
{
  // Every roster field, one row at a time, refused every time.
  let refusals = 0;
  for (const f of S.GUARDED_ARRAY_FIELDS) {
    let threw = null;
    try { S.assertNoArrayLoss({ [f]: rows(181) }, { [f]: rows(180) }, 'test'); } catch (e) { threw = e; }
    if (threw && threw.code === 'wipe-guard') refusals++;
  }
  eq('a single-row removal is refused on every guarded field', refusals, S.GUARDED_ARRAY_FIELDS.length);

  // THE DRAIN, run against the server the way §3 runs it against the client.
  // 200 attempts to remove one row. The array must never move.
  let arr = rows(181);
  let committed = 0;
  let refused = 0;
  for (let i = 0; i < 200; i++) {
    const next = arr.slice(0, arr.length - 1);
    try { S.assertNoArrayLoss({ clients: arr }, { clients: next }, 'drain'); arr = next; committed++; }
    catch (e) { if (e.code !== 'wipe-guard') throw e; refused++; }
  }
  eq('every one of 200 drain writes is refused', refused, 200);
  eq('…none committed', committed, 0);
  eq('…so the book never moved', arr.length, 181);

  // The length-neutral drain — three out, three in — which is the shape a
  // session budget exists to catch on the client. The server's identity rule
  // catches it on the first write, so it never accumulates either.
  let jobs = rows(120);
  let neutralRefused = 0;
  for (let i = 0; i < 50; i++) {
    const next = [...jobs.slice(3), ...rows(3, 900 + i * 3)];
    try { S.assertNoArrayLoss({ jobs }, { jobs: next }, 'drain'); jobs = next; }
    catch (e) { if (e.code !== 'wipe-guard') throw e; neutralRefused++; }
  }
  eq('a length-neutral drain is refused on every attempt', neutralRefused, 50);
  eq('…and the jobs book never moved', jobs.length, 120);

  // The guard has no tolerance to widen, and aliasing.test.mjs already pins
  // that the server carries no shrink floor. This is the behavioural half of
  // the same claim.
  sBlocked('even one row of a two-row array', { payments: rows(2) }, { payments: rows(1) });
  sPasses('while an append of one is ordinary work', { payments: rows(2) }, { payments: rows(3) });
  sPasses('and an in-place edit removes nothing',
          { payments: rows(40) }, { payments: rows(40).map((r, i) => (i === 9 ? { ...r, paid: true } : r)) });
}

section('2.5 · what the server still cannot see — pinned, not papered over');
{
  // These PASS, and each is a deliberate consequence of failing safe. A guard
  // that refuses what it cannot prove takes a webhook down; the id rule is only
  // ever allowed to REFUSE on evidence.
  sPasses('KNOWN HOLE: 27 rows replaced by 27 rows carrying no ids at all',
          { formspreeLeads: rows(27) },
          { formspreeLeads: Array.from({ length: 27 }, () => ({ name: 'x' })) });
  sPasses('KNOWN HOLE: overlapping id spaces hide a wrong-collection map',
          { invoices: rows(109), jobs: rows(800) }, { invoices: rows(800) });
  // …and the same mistake IS caught the moment the id spaces are disjoint.
  sBlocked('the disjoint-id-space version is caught',
           { invoices: rows(109) }, { invoices: rows(109, 5001) });
  // A non-array patch value is not a replacement of the array and is skipped
  // rather than guessed at — a FieldValue sentinel must reach the SDK.
  sPasses('a sentinel under a guarded field is skipped, not guessed at',
          { jobs: rows(40) }, { jobs: { _methodName: 'arrayUnion' } });
}

// ═══════════════════════════════════════════════════════════════════════════
// 3 · GATE 2.5 ON THE CLIENT — the drain the guard is actually for
// ═══════════════════════════════════════════════════════════════════════════
// The client DOES tolerate per-write loss, because real deletions happen one
// record at a time and a guard that refuses them is a guard that gets turned
// off. That tolerance is the hole: with no memory, every write in a drain is
// individually legal. These are the drain shapes most likely to happen for
// real — a $effect that re-fires, a retry loop, a filter with an inverted
// predicate — rather than the most dramatic.

section('2.5 · the slowest plausible drain is still bounded');
if (CLIENT_OK) {
  // ONE ROW AT A TIME is the hardest case for a budget to catch, because every
  // single write is indistinguishable from a human deleting a client.
  const g = newClient();
  let arr = rows(181);
  let refusedAt = null;
  let removed = 0;
  for (let i = 1; i <= 400 && refusedAt === null; i++) {
    const next = arr.slice(0, arr.length - 1);
    try { cCommit(g, { clients: arr }, { clients: next }); arr = next; removed++; }
    catch (e) { if (e.code !== 'wipe-guard') throw e; refusedAt = i; }
  }
  ok('a one-row-a-write drain is refused', refusedAt !== null, '400 writes ran and nothing said no');
  eq('…on the eleventh write', refusedAt, 11);
  eq('…having lost 10 of 181 clients', removed, 10);
  eq('…and the book is still 171 rows', arr.length, 171);
  // A loop cannot retry its way past the refusal: the budget is spent state,
  // not a rate limit, so the same write is refused every time it is attempted.
  for (let i = 0; i < 25; i++) cBlocked(g, `retry ${i + 1} is refused too`, { clients: arr }, { clients: arr.slice(1) });
  eq('…and nothing was spent by the retries', g.getLossBudgets().clients?.removed, 10);
}

section('2.5 · the book cannot reach zero by any mixture of shapes');
if (CLIENT_OK) {
  // The claim on DONE.md 2.5 is that a 181-client book drains to zero across
  // enough small writes. This runs 500 writes cycling through every shape the
  // per-write allowance permits — one out, three out, a length-neutral swap —
  // and asserts the floor holds.
  const g = newClient();
  let arr = rows(181);
  let committed = 0;
  let swapSeed = 900;
  for (let i = 0; i < 500; i++) {
    let next;
    if (i % 3 === 0) next = arr.slice(0, arr.length - 1);
    else if (i % 3 === 1) next = arr.slice(0, arr.length - 3);
    else { next = [...arr.slice(1), { id: swapSeed++, name: 'swap' }]; }
    if (next.length === 0) next = arr;                     // never test the empty case here
    try { cCommit(g, { clients: arr }, { clients: next }); arr = next; committed++; }
    catch (e) { if (e.code !== 'wipe-guard') throw e; }
  }
  ok('some writes did commit — this is not green because everything was refused', committed > 0, `committed ${committed}`);
  ok('the book never fell past its budget', arr.length >= 171, `ended at ${arr.length}`);
  // THE COUNTER IS NOT `181 - arr.length`, and the difference is the point. The
  // length-neutral swap in the mix removes a record and appends a different one,
  // so the array does not shorten while a real row leaves. Counting net length
  // would make that drain free forever — which is exactly why the budget counts
  // provable id removals and takes the LARGER of the two measurements.
  const spent = g.getLossBudgets().clients?.removed || 0;
  ok('the counter caught more than the length did', spent > 181 - arr.length,
     `counter ${spent}, net length loss ${181 - arr.length} — the swap writes were free`);
  ok('…and it never exceeded the budget', spent <= 10, `spent ${spent}`);
  eq('…with the high-water anchor intact', g.getLossBudgets().clients?.highWater, 181);
}

section('2.5 · the budget scales with the book, and cannot be ratcheted down');
if (CLIENT_OK) {
  const g = newClient();
  // A bigger book buys a bigger budget: 5% of 300 is 15, not the floor.
  cPasses(g, 'a 300-row book is seen', { jobs: rows(300) }, { jobs: rows(299) });
  eq('300 jobs buy a budget of 15', g.lossBudgetFor('jobs'), 15);
  // …and the denominator is the HIGH-WATER length, so a drain cannot shrink its
  // own allowance as it eats. After eating down to 285 the budget is still 15.
  let arr = rows(300);
  for (let i = 0; i < 5; i++) { const next = arr.slice(0, arr.length - 3); cCommit(g, { jobs: arr }, { jobs: next }); arr = next; }
  eq('fifteen rows gone', g.getLossBudgets().jobs?.removed, 15);
  eq('…the high-water anchor held', g.getLossBudgets().jobs?.highWater, 300);
  eq('…and the budget did not follow the array down', g.lossBudgetFor('jobs'), 15);
  cBlocked(g, 'the sixteenth row is refused', { jobs: arr }, { jobs: arr.slice(1) });
  // The escape hatch, which is what makes the refusal safe to ship: a human can
  // reload, a loop cannot.
  g.resetLossBudgets();
  cPasses(g, 'a reload restores the allowance', { jobs: arr }, { jobs: arr.slice(1) });
  eq('…and the counters start over', Object.keys(g.getLossBudgets()).length, 0);
}

section('2.5 · one patch, many arrays — each keeps its own budget');
if (CLIENT_OK) {
  const g = newClient();
  cCommit(g, { clients: rows(100), jobs: rows(100), invoices: rows(100), payments: rows(100) },
             { clients: rows(98), jobs: rows(97), invoices: rows(99), payments: rows(96) });
  const b = g.getLossBudgets();
  eq('clients charged its own loss', b.clients?.removed, 2);
  eq('jobs charged its own loss', b.jobs?.removed, 3);
  eq('invoices charged its own loss', b.invoices?.removed, 1);
  eq('payments charged its own loss', b.payments?.removed, 4);
  // Draining one array to its ceiling must not spend another's budget — a
  // guard that pooled them would refuse an honest invoice deletion because
  // somebody pruned clients.
  let clients = rows(98);
  for (let i = 0; i < 10; i++) {
    try { cCommit(g, { clients }, { clients: clients.slice(1) }); clients = clients.slice(1); }
    catch (e) { if (e.code !== 'wipe-guard') throw e; break; }
  }
  cBlocked(g, 'clients is spent', { clients }, { clients: clients.slice(1) });
  cPasses(g, 'and invoices is not', { invoices: rows(99) }, { invoices: rows(98) });
  cPasses(g, 'nor payments', { payments: rows(96) }, { payments: rows(95) });
}

section('2.5 · fail safe — the budget never refuses what it cannot measure');
if (CLIENT_OK) {
  const g = newClient();
  // An append-only session never charges anything, no matter how long it runs.
  let arr = rows(50);
  for (let i = 0; i < 100; i++) {
    const next = [...arr, { id: 1000 + i, name: 'appended' }];
    cCommit(g, { jobs: arr }, { jobs: next });
    arr = next;
  }
  eq('100 appends spend nothing', Object.keys(g.getLossBudgets()).length, 0);
  // In-place edits are not removals.
  cCommit(g, { clients: rows(181) }, { clients: rows(181).map((r) => ({ ...r, seen: true })) });
  eq('an in-place edit of every row spends nothing', Object.keys(g.getLossBudgets()).length, 0);
  // Reordering is not removal.
  cCommit(g, { clients: rows(40) }, { clients: [...rows(40)].reverse() });
  eq('a reorder spends nothing', Object.keys(g.getLossBudgets()).length, 0);
  // Junk in, no throw out, nothing charged.
  g.commitLossTally(null);
  g.commitLossTally(undefined);
  g.commitLossTally({});
  g.commitLossTally({ clients: 0 });
  g.commitLossTally({ clients: -5 });
  g.commitLossTally({ clients: NaN });
  eq('null, zero, negative and NaN losses are all no-ops', Object.keys(g.getLossBudgets()).length, 0);
  // Unprovable loss is not charged: rows arriving without ids might BE the same
  // records rewritten, so the id rule says nothing and the length rule leads.
  const noIds = (n) => Array.from({ length: n }, () => ({ name: 'row' }));
  cPasses(g, 'id-less rows are not read as deletions', { clients: rows(40) }, { clients: noIds(40) });
  eq('…and nothing was charged for them', g.getLossBudgets().clients, undefined);
  // The id backfill: rows arrive WITHOUT ids and leave WITH them.
  cPasses(g, 'the boot-time id backfill is not a drain',
          { clients: [...rows(37), { name: 'no id' }, { name: 'nor here' }, { name: 'nor here' }] },
          { clients: rows(40) });
  eq('…and it is not charged', g.getLossBudgets().clients, undefined);
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · OBSERVABLE, NOT SILENT — the second half of 2.5
// ═══════════════════════════════════════════════════════════════════════════
// "Nothing in the trip log, because nothing ever trips" is only half fixed by
// making it trip. A counter that is only readable AFTER the refusal tells Sam
// what he already knows. The half-drained state is the one worth catching.

section('2.5 · the counter is readable before the refusal');
if (CLIENT_OK) {
  const g = newClient();
  eq('nothing removed, nothing reported', Object.keys(g.getLossBudgets()).length, 0);
  cCommit(g, { clients: rows(181) }, { clients: rows(178) });
  const mid = g.getLossBudgets();
  eq('the counter exists at three rows gone', mid.clients?.removed, 3);
  eq('…next to the budget that will refuse', mid.clients?.budget, 10);
  eq('…and the denominator it is measured against', mid.clients?.highWater, 181);
  ok('…and it is a plain readable object, not a class', Object.getPrototypeOf(mid) === Object.prototype);
}

section('2.5 · budget pressure lands in the log Sam reads tomorrow');
if (CLIENT_OK) {
  const g = newClient();
  cCommit(g, { clients: rows(181) }, { clients: rows(178) });   // 3 of 10 — under half
  eq('a small deletion leaves no breadcrumb', g.getGuardTrips().length, 0);
  cCommit(g, { clients: rows(178) }, { clients: rows(175) });   // 6 of 10 — over half
  const trips = g.getGuardTrips();
  eq('crossing half the budget records one', trips.length, 1);
  eq('…named as pressure, not a refusal', trips[0]?.kind, 'pressure');
  eq('…carrying the array', trips[0]?.field, 'clients');
  eq('…the session spend', trips[0]?.sessionRemoved, 6);
  eq('…the budget it is spending', trips[0]?.sessionBudget, 10);
  eq('…and the high-water it is measured against', trips[0]?.had, 181);
  ok('…and the warning also reached the console', g.__warned.some((w) => /6 of 10 removals/.test(w)), JSON.stringify(g.__warned));
  // ONCE PER ARRAY. A breadcrumb on every write would push the real refusals
  // out of a 25-entry log, which is the one thing the log must never do.
  cCommit(g, { clients: rows(175) }, { clients: rows(174) });
  eq('it does not repeat as the drain continues', g.getGuardTrips().filter((t) => t.kind === 'pressure').length, 1);
  // A different array gets its own.
  cCommit(g, { jobs: rows(100) }, { jobs: rows(94) });
  eq('a second array records its own pressure mark',
     g.getGuardTrips().filter((t) => t.kind === 'pressure').length, 2);
  // AND IT MUST NOT DISPLACE THE REFUSAL. The refusal is the more important
  // record and is written last, so it stays at the front of the log.
  // Seven clients are spent at this point; the budget refuses at the write that
  // would take the total PAST ten, so this one asks for four.
  cBlocked(g, 'the drain is refused', { clients: rows(174) }, { clients: rows(170) });
  eq('the refusal is still the newest entry', g.getGuardTrips()[0]?.kind, 'drain');
  eq('…and it carries the session numbers too', g.getGuardTrips()[0]?.sessionBudget, 10);
}

section('2.5 · the counters are reachable from a device with no devtools');
{
  // No route in the app renders getLossBudgets() or getGuardTrips() — that is
  // the honest reason the drain was silent even once the counter existed. Until
  // a surface mounts them, the console handle is the surface, so it is graded.
  ok('firestore.js installs a console handle', /window\.cwcGuard\s*=/.test(clientSrc),
     'the only way to read the session counters on the actual device is gone');
  ok('…guarded so a non-browser import cannot throw', /typeof window !== 'undefined'/.test(clientSrc));
  for (const fn of ['budgets', 'trips', 'clearTrips', 'reset']) {
    ok(`the handle exposes ${fn}`, new RegExp(`${fn}:\\s*(getLossBudgets|getGuardTrips|clearGuardTrips|resetLossBudgets)`).test(clientSrc));
  }
  ok('both counters are exported for a real surface to import',
     /export function getLossBudgets\(/.test(clientSrc) && /export function getGuardTrips\(/.test(clientSrc));
  // The handoff is written down in the file rather than only in a report, so
  // the pass that owns Admin.svelte finds it where the code is.
  ok('the handoff to a real surface is recorded next to the code',
     /HANDOFF/.test(clientSrc) && /Admin\.svelte/.test(clientSrc));
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 · THE TWO GUARDS DISAGREE ON PURPOSE
// ═══════════════════════════════════════════════════════════════════════════
// Same key, opposite policies. This is the kind of difference that looks like
// drift to the next reader, so it is pinned with its reason attached: unifying
// them either takes a webhook's refusal away or puts a cleaner offline.

section('the client rewrites where the server refuses');
if (CLIENT_OK) {
  const g = newClient();
  // The client never throws for this key — it moves the rows and commits.
  const out = g.canonicalizeLeadsKey({ leads: rows(27), jobs: rows(3) });
  ok('the client rewrites `leads` rather than refusing it', !('leads' in out) && out.formspreeLeads?.length === 27);
  eq('…losing nothing on the way', out.formspreeLeads?.length, 27);
  eq('…and touching nothing else', out.jobs?.length, 3);
  let threw = null;
  try { g.assertNotWiping({ formspreeLeads: rows(27) }, { leads: rows(28) }, 'cwc/data'); } catch (e) { threw = e; }
  ok('the client guard itself does not refuse the key', threw === null,
     'a refusal here takes a cleaner offline for a bug the rewrite already fixes');
  // …while the server, on the identical shape, refuses.
  sBlocked('the server refuses the identical shape', { formspreeLeads: rows(27) }, { leads: rows(28) });

  // BOTH TRANSACTIONAL PATHS canonicalise now, not just the backfill merge.
  // writeDataPatchTx relied on store.svelte.js:1372 wrapping every builder in
  // aliasLeadsOut — correct, and convention. Source pin: buildPatch is where
  // the tx path can be closed structurally.
  const build = declOf(clientSrc, 'buildPatch')?.text || '';
  ok('buildPatch was found', build.length > 0);
  ok('buildPatch canonicalises the builder output', /canonicalizeLeadsKey\(built\)/.test(build),
     'the transactional path is back to trusting its callers to alias');
  const at = build.indexOf('canonicalizeLeadsKey');
  const guardAt = build.indexOf('assertNotWiping');
  ok('…before the guard measures it', at > 0 && at < guardAt);
  ok('…and the canonicalised patch is what gets returned', /return patch;/.test(build));
  const backfill = declOf(clientSrc, 'writeDataPatch')?.text || '';
  ok('the non-transactional merge still canonicalises too',
     /const safe = canonicalizeLeadsKey\(patch\);/.test(backfill));
}

section('policy pins — a widening must be a visible change');
{
  const floor = clientSrc.match(/const LOSS_BUDGET_FLOOR = (\d+)/);
  const fraction = clientSrc.match(/const LOSS_BUDGET_FRACTION = ([\d.]+)/);
  eq('LOSS_BUDGET_FLOOR is 10', floor?.[1], '10');
  eq('LOSS_BUDGET_FRACTION is a twentieth', fraction?.[1], '0.05');
  // The server has no budget and must not grow one: a per-instance counter in a
  // Cloud Function is shared across invocations and would refuse a stranger's
  // honest write because of what a previous request did.
  ok('the server module carries no session budget', !/LOSS_BUDGET/.test(serverSrc),
     'a warm Cloud Functions instance would bill one request for another request\'s deletions');
  ok('…because it has no per-write tolerance to accumulate',
     /next\.length < prevLen/.test(serverSrc));
  // The lead-key rule must stay wired, and stay exported for its own suite.
  ok('the lead-key rule is exported', typeof S.assertCanonicalLeadsKey === 'function');
  eq('the canonical field name is the on-disk one', S.CANONICAL_LEADS_FIELD, 'formspreeLeads');
  eq('…and the fossil name is the logical one', S.FOSSIL_LEADS_FIELD, 'leads');
  ok('the module header records all four rules', /0\. LEAD KEY/.test(serverSrc) && /3\. KEYS/.test(serverSrc));
}

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nloss budget + lead key: ${pass} passed, ${fail} failed  (${sections.length} sections)\n`);
process.exit(fail ? 1 : 0);
