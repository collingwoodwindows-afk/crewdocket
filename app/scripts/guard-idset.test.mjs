// The CLIENT wipe guard — identity, not count. And the session it lives in.
//
// WHAT THIS SUITE EXISTS TO STOP
// ------------------------------
// wipeguard.test.mjs pins the SERVER module. aliasing.test.mjs pins the alias
// rule and reads the client's policy constants off disk. Neither one has ever
// EXECUTED the client guard, and the client guard is the one every tap in the
// app goes through. Three holes were sitting in it:
//
//   1. maybeBackfillIds read `leads` off the raw snapshot with no alias, and
//      wrote through writeDataPatch — the one client write path that did not
//      alias out. A `leads` patch there lands as a SECOND top-level array
//      beside `formspreeLeads`, which permanently disarms aliasLeadsIn and
//      points every builder in the app at the fossil. That is the 2026-05-15
//      incident, rebuilt and armed.
//   2. assertNotWiping compared `.length` AND NOTHING ELSE, so a SAME-LENGTH
//      REPLACEMENT was invisible: fifty stale rows over forty live ones scored
//      as growth and committed. No refusal, no toast, no log line.
//   3. The shrink allowance had no memory across writes, so a loop dropping
//      three rows a call drained a 181-row collection to nothing in ~60 writes
//      without one refusal.
//
// HOW IT RUNS THE REAL CODE
// -------------------------
// v2/src/lib/firestore.js cannot be imported by node — it calls
// initializeApp() at module eval and pulls in a Svelte-runes module. So this
// suite EXTRACTS the guard's own declarations out of that file by name and
// evaluates them in a sandbox with `localStorage` and `console` supplied. It is
// the real implementation, not a copy: edit the guard and these tests move with
// it, and §1 fails loudly if a refactor ever breaks the extraction rather than
// letting the rest of the suite pass against nothing.
//
// What CANNOT be executed here is honestly separated into §9: the store and the
// write wrappers are pinned by reading their source, and those checks say so.
//
// Pure node, zero deps. Run: node v2/scripts/guard-idset.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));       // v2/scripts
const REPO = join(HERE, '..', '..');
const CLIENT_PATH = join(REPO, 'v2', 'src', 'lib', 'firestore.js');
const STORE_PATH = join(REPO, 'v2', 'src', 'lib', 'store.svelte.js');

const clientSrc = readFileSync(CLIENT_PATH, 'utf8');
const storeSrc = readFileSync(STORE_PATH, 'utf8');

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

// ═══════════════════════════════════════════════════════════════════════════
// 0 · THE EXTRACTOR
// ═══════════════════════════════════════════════════════════════════════════
// Same convention aliasing.test.mjs already relies on: every top-level function
// in these files closes with `}` in column 0. Consts are read by balancing
// brackets from the `=` to the first `;` at depth zero.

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

// Everything assertNotWiping transitively needs, in no particular order — the
// chunks are re-sorted into FILE order below so const initialisers still run
// before anything reads them.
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
  'assertNotWiping', 'prevLengthOf', 'provableRemovals', 'idKeyOf', 'idCensus',
  'allowedDrop', 'budgetKeyOf', 'lossBudgetFor', 'getLossBudgets',
  'resetLossBudgets', 'commitLossTally', 'getGuardTrips', 'canonicalizeLeadsKey',
  'GUARDED_ARRAY_FIELDS', 'EMPTIABLE_FIELDS', 'LOSS_BUDGET_FLOOR', 'LOSS_BUDGET_FRACTION'
];

section('extraction');
const chunks = [];
for (const name of NEEDED) {
  const d = declOf(clientSrc, name);
  ok(`extracted ${name} from firestore.js`, d !== null,
     'the guard was refactored out of the shape this suite can read — fix the extractor, do not delete the test');
  if (d) chunks.push(d);
}
chunks.sort((a, b) => a.start - b.start);

// A fresh guard per test group: the loss budget is SESSION state, and a suite
// that shared one session between cases would grade later tests against
// earlier ones' spending.
function newGuard() {
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
  const logged = [];
  const con = {
    error: (...a) => logged.push(['error', ...a]),
    warn: (...a) => logged.push(['warn', ...a]),
    info: () => {},
    log: () => {}
  };
  const body = chunks.map((c) => c.text).join('\n\n');
  // eslint-disable-next-line no-new-func
  const factory = new Function('localStorage', 'console',
    `${body}\nreturn { ${EXPORTED.join(', ')} };`);
  const api = factory(localStorage, con);
  api.__logged = logged;
  return api;
}

let G;
try { G = newGuard(); }
catch (e) { ok('the extracted guard evaluates', false, e.message); G = null; }
if (!G) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
  console.log(`\nclient guard (identity): ${pass} passed, ${fail} failed\n`);
  process.exit(1);
}
ok('the extracted guard evaluates', true);
ok('assertNotWiping came out callable', typeof G.assertNotWiping === 'function');
ok('the roster came out populated', Array.isArray(G.GUARDED_ARRAY_FIELDS) && G.GUARDED_ARRAY_FIELDS.length === 15,
   JSON.stringify(G.GUARDED_ARRAY_FIELDS));

// ─── vocabulary ────────────────────────────────────────────────────────────
// The guard communicates by throwing. `blocked` also hands back the error so
// the refusal contract can be read.
function blocked(g, name, raw, patch, label = 'test', opts) {
  let threw = null;
  try { g.assertNotWiping(raw, patch, label, opts); } catch (e) { threw = e; }
  ok(name, threw !== null && threw.code === 'wipe-guard',
     threw ? `threw ${threw.code || 'no code'}: ${threw.message}` : 'no throw — THE WRITE WOULD HAVE COMMITTED');
  return threw;
}
function passes(g, name, raw, patch, label = 'test', opts) {
  let threw = null;
  try { g.assertNotWiping(raw, patch, label, opts); } catch (e) { threw = e; }
  ok(name, threw === null, threw ? `refused a legitimate write: ${threw.message}` : '');
  return threw;
}
// A write that commits: check, then charge the session budget the way
// writeDataPatchTx does once the transaction resolves.
function commit(g, raw, patch, label = 'test', opts) {
  const losses = g.assertNotWiping(raw, patch, label, opts);
  g.commitLossTally(losses);
  return losses;
}

// n plausible records, ids `from`…`from+n-1`.
const rows = (n, from = 1) =>
  Array.from({ length: n }, (_, i) => ({ id: from + i, name: 'row ' + (from + i) }));

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE SAME-LENGTH REPLACEMENT — the hole this suite was written for
// ═══════════════════════════════════════════════════════════════════════════
// Every case here is a write the length-only guard committed in silence.

section('same-length replacement');
{
  const g = newGuard();
  // THE HEADLINE. Fifty stale fossil rows over forty live ones. Net length
  // says GROWTH; forty records are gone.
  blocked(g, '50 fossil rows replacing 40 live clients (scores as growth)',
          { clients: rows(40) }, { clients: rows(50, 101) });
  blocked(g, 'exactly one-for-one: 40 rows, none of them the same records',
          { clients: rows(40) }, { clients: rows(40, 101) });
  // An inverted `.filter()` that happens to preserve length.
  blocked(g, 'inverted filter keeping the count (20 → 20, all different)',
          { jobs: rows(20) }, { jobs: rows(20, 500) });
  // The May bug's shape with the count faked back up.
  blocked(g, '27 leads replaced by 27 different rows',
          { formspreeLeads: rows(27) }, { formspreeLeads: rows(27, 900) });
  // Half swapped: 20 of 40 ids gone, count unchanged. allowedDrop(40) is 4.
  blocked(g, 'half the records swapped out with the count intact',
          { invoices: rows(40) }, { invoices: [...rows(20), ...rows(20, 500)] });
  // And the shape that gets caught only because ids are checked: a shrink of
  // one that also swaps out twenty.
  blocked(g, 'a shrink of one that quietly swaps twenty others',
          { jobs: rows(40) }, { jobs: [...rows(19), ...rows(20, 700)] });
}

section('the id rule and the alias seam');
{
  const g = newGuard();
  // The 2026-05-15 document shape: an empty own field beside a populated
  // alias. prevRowsOf has to resolve the alias or the id rule sees nothing.
  blocked(g, 'replacement hidden behind an empty `formspreeLeads`',
          { formspreeLeads: [], leads: rows(27) }, { formspreeLeads: rows(27, 900) });
  blocked(g, '…and the mirror image',
          { leads: [], formspreeLeads: rows(27) }, { leads: rows(27, 900) });
  // When both names hold rows, the LONGER one is the record of truth — same
  // rule prevLengthOf already applies to the count.
  blocked(g, 'both names present: the longer array is what must survive',
          { leads: rows(3, 900), formspreeLeads: rows(9) }, { leads: rows(9, 900) });
  passes(g, 'appending under the other name is still fine',
         { leads: rows(27) }, { formspreeLeads: [...rows(27), { id: 28, name: 'new enquiry' }] });
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · REAL WORK STILL COMMITS — the regression fence
// ═══════════════════════════════════════════════════════════════════════════
// A guard that false-positives takes Sam offline mid-shift, which is worse than
// the bug. Everything the app legitimately does has to walk through.

section('legitimate writes');
{
  const g = newGuard();
  passes(g, 'delete one job of 800',        { jobs: rows(800) }, { jobs: rows(799) });
  passes(g, 'delete one client of 181',     { clients: rows(181) }, { clients: rows(180) });
  passes(g, 'delete the only recurring plan', { recurringSeries: rows(1) }, { recurringSeries: [] });
  passes(g, 'append an invoice',            { invoices: rows(109) }, { invoices: rows(110) });
  passes(g, 'edit a job in place',          { jobs: rows(80) },
         { jobs: rows(80).map((r, i) => (i === 3 ? { ...r, status: 'done' } : r)) });
  passes(g, 'stripe reconcile: one invoice marked paid, one payment appended',
         { invoices: rows(109), payments: rows(4) },
         { invoices: rows(109).map((r, i) => (i === 4 ? { ...r, status: 'paid' } : r)),
           payments: rows(5) });
  passes(g, 'a patch that touches nothing guarded', { jobs: rows(80) }, { notes: 'hello' });
  passes(g, 'reordering rows changes no identity',
         { jobs: rows(40) }, { jobs: [...rows(40)].reverse() });
  // maybeBackfillIds: rows arrive WITHOUT ids and leave WITH them. Nothing is
  // removed, and the guard must not read the new ids as forty strangers.
  passes(g, 'id backfill: null ids filled in, nothing removed',
         { clients: [...rows(37), { name: 'no id yet' }, { name: 'nor here' }, { name: 'nor here' }] },
         { clients: rows(40) });
  // The `templates: []` reset button, which the guard has to keep allowing.
  passes(g, 'Back to the built-in templates writes []', { templates: rows(12) }, { templates: [] });
  // clearDemo's deliberate two-pass shape (seed.js): peel all but one, then
  // remove the last. Both passes are legitimate.
  passes(g, 'clearDemo pass 1 — 2 demo jobs down to 1', { jobs: rows(2) }, { jobs: rows(1) });
  passes(g, 'clearDemo pass 2 — the last one goes',     { jobs: rows(1) }, { jobs: [] });
  // A deliberate bulk prune still has its documented waiver.
  passes(g, 'allowShrink waives the id rule too, not just the length rule',
         { campaigns: rows(40) }, { campaigns: rows(40, 500) }, 'test', { allowShrink: ['campaigns'] });
}

// ═══════════════════════════════════════════════════════════════════════════
// 3 · FAIL SAFE — every uncertainty resolves toward ALLOWING the write
// ═══════════════════════════════════════════════════════════════════════════
// The id rule is only ever used to refuse. Anything it cannot prove, it must
// not act on, and it must never be the thing that throws.

section('fail safe');
{
  const g = newGuard();
  const noIds = (n) => Array.from({ length: n }, (_, i) => ({ name: 'row ' + i }));
  passes(g, 'prior rows carry no ids at all — nothing provable, length rule only',
         { clients: noIds(40) }, { clients: noIds(40) });
  passes(g, 'patch rows carry no ids — they might BE the same records rewritten',
         { clients: rows(40) }, { clients: noIds(40) });
  passes(g, 'a builder that stripped ids off four rows is not a deletion of four',
         { jobs: rows(40) }, { jobs: [...rows(36), ...noIds(4)] });
  passes(g, 'prior array is junk',    { jobs: 'corrupt' }, { jobs: rows(5) });
  passes(g, 'prior array is null',    { jobs: null }, { jobs: rows(5) });
  passes(g, 'patch rows are strings', { jobs: rows(40) }, { jobs: ['a', 'b', 'c'].concat(rows(37)) });
  passes(g, 'patch rows are null',    { jobs: rows(40) }, { jobs: rows(37).concat([null, null, null]) });
  passes(g, 'null raw',               null, { jobs: rows(5) });
  passes(g, 'undefined raw',          undefined, { jobs: rows(5) });
  passes(g, 'null patch',             { jobs: rows(40) }, null);
  passes(g, 'patch field is not an array', { jobs: rows(40) }, { jobs: 'oops' });
  // Numeric strings and numbers are ONE identity — both apps have written both.
  passes(g, 'id 7 and id "7" are the same record',
         { jobs: rows(40) }, { jobs: rows(40).map((r) => ({ ...r, id: String(r.id) })) });
  // Quotes carry `num` as the legacy spelling of `id`.
  passes(g, 'a quote keyed `num` on disk and `id` in the patch is one record',
         { quotes: [{ num: 1001 }, { num: 1002 }, { num: 1003 }, { num: 1004 }] },
         { quotes: [{ id: 1001, num: 1001 }, { id: 1002, num: 1002 }, { id: 1003, num: 1003 }, { id: 1004, num: 1004 }] });
  eq('idKeyOf reads id first', G.idKeyOf({ id: 5, num: 9 }), '5');
  eq('idKeyOf falls back to num', G.idKeyOf({ num: 9 }), '9');
  eq('idKeyOf treats id 0 as real', G.idKeyOf({ id: 0 }), '0');
  eq('idKeyOf rejects an empty string id', G.idKeyOf({ id: '  ' }), null);
  eq('idKeyOf rejects a non-object', G.idKeyOf('nope'), null);
  eq('provableRemovals on junk is 0', G.provableRemovals(null, null), 0);
  eq('provableRemovals discounts unidentified patch rows',
     G.provableRemovals(rows(10), noIds(10)), 0);
  eq('provableRemovals counts a real drop', G.provableRemovals(rows(10), rows(6)), 4);
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · WHAT THE ID RULE STILL CANNOT SEE — pinned, not papered over
// ═══════════════════════════════════════════════════════════════════════════
// These PASS. Each one is a deliberate consequence of failing safe, and each is
// written down so a future reader finds the limit here instead of in the data.

section('known limits');
{
  const g = newGuard();
  // Every collection in this app numbers from 1, so a `.map()` over the WRONG
  // collection can hand over ids that all exist in the target. Nothing is
  // provably removed, and the length only grows.
  passes(g, 'KNOWN HOLE: jobs written into `invoices` — overlapping id spaces hide it',
         { invoices: rows(109), jobs: rows(800) }, { invoices: rows(800) });
  // …but when the id spaces are disjoint (quotes start at 1001) it is caught.
  blocked(g, 'the same mistake with disjoint id spaces IS caught',
          { invoices: rows(109) },
          { invoices: Array.from({ length: 109 }, (_, i) => ({ id: 1001 + i })) });
  // A single one-for-one swap is indistinguishable from one delete plus one
  // add, which is ordinary work. The per-write allowance covers it on purpose.
  passes(g, 'KNOWN TOLERANCE: a single row swapped one-for-one',
         { clients: rows(40) }, { clients: [...rows(39), { id: 999, name: 'other' }] });
  // Wholesale replacement by rows that carry NO ids: unprovable in both
  // directions, so the length rule is all that is left.
  passes(g, 'KNOWN HOLE: 40 rows replaced by 40 id-less rows',
         { clients: rows(40) },
         { clients: Array.from({ length: 40 }, () => ({ name: 'x' })) });
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 · THE SESSION LOSS BUDGET — a slow drain is still a wipe
// ═══════════════════════════════════════════════════════════════════════════
// The per-write allowance has no memory. Three rows a call, sixty calls, and a
// 181-client book is gone with every individual write legal.

section('session loss budget');
{
  const g = newGuard();
  eq('the budget floor is 10', g.LOSS_BUDGET_FLOOR, 10);
  eq('the budget fraction is a twentieth', g.LOSS_BUDGET_FRACTION, 0.05);
  eq('181 clients buy a budget of 10', (() => {
    passes(g, 'first drain write of three is allowed', { clients: rows(181) }, { clients: rows(178) });
    return g.lossBudgetFor('clients');
  })(), 10);
}
{
  // THE DRAIN, run for real.
  const g = newGuard();
  let arr = rows(181);
  let refusedAt = null;
  let removed = 0;
  for (let i = 1; i <= 60 && refusedAt === null; i++) {
    const next = arr.slice(0, arr.length - 3);       // a loop eating three a call
    try {
      commit(g, { clients: arr }, { clients: next });
      arr = next;
      removed += 3;
    } catch (e) {
      if (e.code !== 'wipe-guard') throw e;
      refusedAt = i;
    }
  }
  ok('the drain is refused', refusedAt !== null, 'sixty writes ran and nothing said no');
  eq('…on the fourth write', refusedAt, 4);
  eq('…having lost 9 of 181 rows, not 181', removed, 9);
  const state = g.getLossBudgets();
  eq('the counter is observable: removed', state.clients?.removed, 9);
  eq('the counter is observable: budget', state.clients?.budget, 10);
  eq('the counter is observable: high-water', state.clients?.highWater, 181);
  // A drain must not be able to ratchet its own budget down as it eats: the
  // denominator is the HIGH-WATER length, not the current one.
  eq('the high-water anchor survives the shrink', g.lossBudgetFor('clients'), 10);
  // The escape hatch. A human can reload; a loop cannot.
  g.resetLossBudgets();
  eq('a reload clears the budget', Object.keys(g.getLossBudgets()).length, 0);
  passes(g, 'and the next honest deletion goes through', { clients: arr }, { clients: arr.slice(1) });
}
{
  // TRANSACTION RETRIES MUST NOT BE BILLED. Firestore re-runs the builder up to
  // TX_MAX_ATTEMPTS times on contention; charging at check time would bill one
  // honest deletion eight times and refuse the ninth real one of the day.
  const g = newGuard();
  const raw = { clients: rows(181) };
  const patch = { clients: rows(178) };
  for (let i = 0; i < 8; i++) passes(g, `retry attempt ${i + 1} is not charged`, raw, patch);
  eq('nothing was spent by the un-committed attempts', Object.keys(g.getLossBudgets()).length, 0);
  commit(g, raw, patch);
  eq('only the committed attempt spends', g.getLossBudgets().clients?.removed, 3);
}
{
  // The budget counts PROVABLE id removals, not just net length — otherwise a
  // drain that adds a row for every one it eats is free.
  const g = newGuard();
  let arr = rows(120);
  let writes = 0;
  let refused = false;
  while (writes < 20 && !refused) {
    const next = [...arr.slice(3), ...rows(3, 900 + writes * 3)];   // 3 out, 3 in
    try { commit(g, { jobs: arr }, { jobs: next }); arr = next; writes++; }
    catch (e) { if (e.code !== 'wipe-guard') throw e; refused = true; }
  }
  ok('a length-neutral drain is refused too', refused);
  eq('…after the same three writes', writes, 3);
}
{
  // Two names, ONE array, ONE budget — or the same drain gets two of them.
  const g = newGuard();
  eq('leads and formspreeLeads share a budget key',
     g.budgetKeyOf('leads'), g.budgetKeyOf('formspreeLeads'));
  eq('…and it is the on-disk name', g.budgetKeyOf('leads'), 'formspreeLeads');
  commit(g, { formspreeLeads: rows(60) }, { formspreeLeads: rows(54) });
  commit(g, { leads: rows(54) }, { leads: rows(50) });
  eq('both spellings charge one counter', g.getLossBudgets().formspreeLeads?.removed, 10);
  blocked(g, 'and the budget refuses the next removal under either name',
          { leads: rows(50) }, { leads: rows(49) });
}
{
  // ONE ARRAY, ONE CHARGE — even when a patch carries BOTH names at once.
  // Both spellings are in the roster, so such a patch walks the loop twice for
  // a single physical removal. Summing billed three deleted rows as six and
  // burned the whole session budget in two honest writes — an over-charge, and
  // an over-charge refuses a legitimate write, which takes Sam offline mid-shift.
  // Neither live door can produce this shape today (aliasLeadsOut deletes
  // `leads`, canonicalizeLeadsKey rewrites it), so this pins the guard's own
  // defensive behaviour against the next write path someone adds.
  const g = newGuard();
  commit(g, { formspreeLeads: rows(60), leads: rows(60) },
            { formspreeLeads: rows(57), leads: rows(57) });
  eq('a both-names patch is charged once, not twice',
     g.getLossBudgets().formspreeLeads?.removed, 3);
  // …and the budget it did not burn is still there to spend on real deletions.
  passes(g, 'the honest deletions after it still go through',
         { formspreeLeads: rows(57) }, { formspreeLeads: rows(54) });
}
{
  // The max/sum change must not weaken a single-spelling charge, which is every
  // other field in the roster and the overwhelmingly common case.
  const g = newGuard();
  commit(g, { jobs: rows(200) }, { jobs: rows(197) });
  eq('one field, one write, still charges its full loss', g.getLossBudgets().jobs?.removed, 3);
  commit(g, { jobs: rows(197) }, { jobs: rows(194) });
  eq('…and successive writes still ACCUMULATE across the session', g.getLossBudgets().jobs?.removed, 6);
  // Two DIFFERENT arrays in one patch keep their own separate counters.
  commit(g, { clients: rows(100), invoices: rows(100) },
            { clients: rows(98), invoices: rows(97) });
  eq('separate fields keep separate counters (clients)', g.getLossBudgets().clients?.removed, 2);
  eq('separate fields keep separate counters (invoices)', g.getLossBudgets().invoices?.removed, 3);
  eq('…and neither leaked into jobs', g.getLossBudgets().jobs?.removed, 6);
}
{
  // `templates` is an override list, not business record — its deliberate
  // reset must never eat a budget the crew then cannot spend on real records.
  const g = newGuard();
  passes(g, 'the templates reset is not charged', { templates: rows(12) }, { templates: [] });
  eq('…and leaves no counter behind', g.getLossBudgets().templates, undefined);
  // Deleting the last record of a collection stays legal and uncharged.
  passes(g, 'deleting the last crew-roster entry', { crewRoster: rows(1) }, { crewRoster: [] });
  eq('…is not charged either', g.getLossBudgets().crewRoster, undefined);
}
{
  // Small collections must stay workable. Five deletions out of a six-row crew
  // roster is a real afternoon, and a 5%-of-six budget would be one row.
  const g = newGuard();
  let arr = rows(6);
  for (let i = 0; i < 5; i++) {
    const next = arr.slice(0, arr.length - 1);
    passes(g, `crew roster deletion ${i + 1} of 5 is allowed`, { crewRoster: arr }, { crewRoster: next });
    commit(g, { crewRoster: arr }, { crewRoster: next });
    arr = next;
  }
  eq('the floor kept a small collection workable', g.getLossBudgets().crewRoster?.removed, 5);
}

// ═══════════════════════════════════════════════════════════════════════════
// 6 · THE REFUSAL CONTRACT — four rules, four different bugs
// ═══════════════════════════════════════════════════════════════════════════
// Callers branch on `err.code`; the crew reads `err.guardMessage`; Sam reads
// the localStorage breadcrumb tomorrow. A refusal that does not name WHICH rule
// tripped sends him looking in the wrong place.

section('refusal contract');
{
  const g = newGuard();
  const e = blocked(g, 'a replacement is refused', { clients: rows(40) }, { clients: rows(50, 101) }, 'cwc/data');
  eq('code is wipe-guard', e?.code, 'wipe-guard');
  eq('kind names the rule', e?.guardKind, 'replacement');
  eq('field is carried', e?.field, 'clients');
  eq('the removal count is carried', e?.removed, 40);
  ok('the message says records were replaced, not deleted',
     /different records in their place/.test(e?.guardMessage || ''), e?.guardMessage);
  ok('the message counts what would have gone', /removed 40 of 40 clients/.test(e?.guardMessage || ''), e?.guardMessage);
  ok('the message never reads "deleted 0"', !/deleted 0 /.test(e?.guardMessage || ''), e?.guardMessage);
  ok('the developer message names the doc', /cwc\/data/.test(e?.message || ''), e?.message);
  ok('it is a real Error', e instanceof Error);

  const trips = g.getGuardTrips();
  ok('the trip is recorded for Sam to read tomorrow', trips.length === 1, JSON.stringify(trips));
  eq('the breadcrumb carries the rule', trips[0]?.kind, 'replacement');
  eq('the breadcrumb carries the field', trips[0]?.field, 'clients');
}
{
  const g = newGuard();
  const wipe = blocked(g, 'a total wipe still says wipe', { jobs: rows(27) }, { jobs: [] });
  eq('wipe kind', wipe?.guardKind, 'wipe');
  ok('wipe copy is unchanged', /erased all 27 jobs/.test(wipe?.guardMessage || ''), wipe?.guardMessage);

  const trunc = blocked(g, 'a truncation still says truncation', { jobs: rows(100) }, { jobs: rows(3) });
  eq('truncation kind', trunc?.guardKind, 'truncation');
  ok('truncation copy is unchanged', /deleted 97 of 100 jobs/.test(trunc?.guardMessage || ''), trunc?.guardMessage);
}
{
  const g = newGuard();
  commit(g, { clients: rows(181) }, { clients: rows(172) });      // spends 9 of 10
  const e = blocked(g, 'the budget refusal is raised', { clients: rows(172) }, { clients: rows(169) });
  eq('drain kind', e?.guardKind, 'drain');
  ok('the copy leads with the fix a human can apply',
     /Reload the app if that was you/.test(e?.guardMessage || ''), e?.guardMessage);
  ok('the copy says how much has already gone', /9 clients have already been removed/.test(e?.guardMessage || ''), e?.guardMessage);
  const trip = g.getGuardTrips()[0];
  eq('the breadcrumb carries the session spend', trip?.sessionRemoved, 9);
  eq('the breadcrumb carries the session budget', trip?.sessionBudget, 10);
}

// ═══════════════════════════════════════════════════════════════════════════
// 7 · NO CLIENT WRITE PATH MAY MINT A TOP-LEVEL `leads` KEY
// ═══════════════════════════════════════════════════════════════════════════
// writeDataPatch is a plain merge. A `leads` patch through it creates a SECOND
// array beside `formspreeLeads`, and the instant that key exists aliasLeadsIn
// stops aliasing — every builder in the app then reads the fossil, forever,
// with no undo. canonicalizeLeadsKey is the door.

section('leads key canonicalisation');
{
  const g = newGuard();
  const out = g.canonicalizeLeadsKey({ leads: rows(27), jobs: rows(3) });
  ok('a `leads` patch is rewritten to `formspreeLeads`', !('leads' in out), JSON.stringify(Object.keys(out)));
  eq('…carrying the same rows', out.formspreeLeads?.length, 27);
  eq('…and touching nothing else', out.jobs?.length, 3);

  const both = g.canonicalizeLeadsKey({ leads: rows(1), formspreeLeads: rows(27) });
  ok('a patch with BOTH names drops the logical one', !('leads' in both));
  eq('…and the on-disk rows win', both.formspreeLeads?.length, 27);

  const undef = g.canonicalizeLeadsKey({ leads: undefined, jobs: rows(2) });
  ok('`leads: undefined` is removed, not forwarded to the SDK', !('leads' in undef) && !('formspreeLeads' in undef),
     JSON.stringify(Object.keys(undef)));

  const original = { leads: rows(4) };
  g.canonicalizeLeadsKey(original);
  ok('the caller\'s patch object is never mutated', Array.isArray(original.leads));

  const untouched = { jobs: rows(2) };
  ok('a patch with no leads key is passed through unchanged', g.canonicalizeLeadsKey(untouched) === untouched);
  eq('null patch survives', g.canonicalizeLeadsKey(null), null);
  eq('non-object patch survives', g.canonicalizeLeadsKey('nope'), 'nope');
}

// ═══════════════════════════════════════════════════════════════════════════
// 8 · THE POLICY PINS — a widening must be a visible change
// ═══════════════════════════════════════════════════════════════════════════

section('policy pins');
{
  const floor = clientSrc.match(/const LOSS_BUDGET_FLOOR = (\d+)/);
  const fraction = clientSrc.match(/const LOSS_BUDGET_FRACTION = ([\d.]+)/);
  eq('LOSS_BUDGET_FLOOR is 10', floor?.[1], '10');
  eq('LOSS_BUDGET_FRACTION is 0.05', fraction?.[1], '0.05');
  // aliasing.test.mjs pins the per-write numbers; this is the cross-check that
  // the session budget can never be tighter than one legitimate write, which
  // would refuse the FIRST deletion of the day on a small collection.
  ok('the floor is at least the per-write shrink floor', G.LOSS_BUDGET_FLOOR >= 3);
  ok('the guard is the only thing that spends budget',
     (clientSrc.match(/commitLossTally\(/g) || []).length === 4,
     'commitLossTally should be defined once and called from exactly the three write paths');
}

// ═══════════════════════════════════════════════════════════════════════════
// 9 · SOURCE PINS — the parts no node process can execute
// ═══════════════════════════════════════════════════════════════════════════
// store.svelte.js is a runes module that imports firestore.js, and the write
// wrappers need a live Firestore. These are SOURCE checks and are labelled as
// such: they catch the silent-removal class of edit, not behaviour.

section('source pins (store + write wrappers)');
{
  const backfill = declOf(storeSrc, 'maybeBackfillIds')?.text || '';
  ok('maybeBackfillIds was found', backfill.length > 0);
  ok('maybeBackfillIds aliases the raw doc IN', /aliasLeadsIn\(d\)/.test(backfill),
     'the loop would read `d.leads` — undefined on the live doc — and repair nothing');
  ok('…and reads the aliased copy, not the raw one',
     /Array\.isArray\(src\?\.\[key\]\) \? src\[key\]/.test(backfill), backfill.slice(0, 400));
  ok('maybeBackfillIds aliases the patch OUT before writing',
     /writeDataPatch\(aliasLeadsOut\(/.test(backfill),
     'a `leads` patch would land as a second top-level array beside formspreeLeads');
  ok('the v2-hour-click cleanup reads the aliased copy too', /\(patch\.jobs \|\| src\.jobs\)/.test(backfill));
  ok('the optimistic shadow mirrors both lead spellings',
     /nextRaw\.formspreeLeads = patch\.leads/.test(backfill) && /nextRaw\.leads = patch\.leads/.test(backfill));

  ok('the boot-time fossil assertion exists', /function assertNoLeadsFossil\(/.test(storeSrc));
  ok('…and applyData calls it', /assertNoLeadsFossil\(d\);/.test(storeSrc));
  ok('…and it shouts on the console rather than whispering',
     /TOP-LEVEL `leads` KEY ON cwc\/data/.test(storeSrc));
  ok('stopSubscription clears the session budgets', /resetLossBudgets\(\);/.test(storeSrc),
     'the outgoing account\'s deletions would be charged against the incoming one');
  ok('stopSubscription clears the fossil warning latch', /leadsFossilWarned = false;/.test(storeSrc));
  ok('resetLossBudgets is actually imported', /resetLossBudgets,? ?/.test(storeSrc.split('\n').find((l) => l.includes("from './firestore.js'")) || ''));

  // The tally may only be charged AFTER the write resolves. Pinned by shape,
  // because getting this wrong bills a contended write up to eight times.
  const txPath = declOf(clientSrc, 'writeDataPatchTx')?.text || '';
  ok('writeDataPatchTx awaits the commit before charging',
     /await enqueueWrite\([\s\S]*commitLossTally\(tally\.losses\)/.test(txPath), 'ordering changed');
  const quotesPath = declOf(clientSrc, 'writeQuotesPatchTx')?.text || '';
  ok('writeQuotesPatchTx awaits the commit before charging',
     /await enqueueWrite\([\s\S]*commitLossTally\(tally\.losses\)/.test(quotesPath), 'ordering changed');
  const backfillPath = declOf(clientSrc, 'writeDataPatch')?.text || '';
  ok('writeDataPatch canonicalises the leads key before anything else',
     /const safe = canonicalizeLeadsKey\(patch\);/.test(backfillPath), backfillPath.slice(0, 300));
  ok('…and guards the CANONICALISED patch, not the original',
     /assertNotWiping\(entry\.lastData, safe,/.test(backfillPath));
  ok('…and writes the canonicalised patch', /setDoc\(DATA_REF, safe, \{ merge: true \}\)/.test(backfillPath));
  ok('…and charges only after the write resolves',
     /await enqueueWrite\([\s\S]*commitLossTally\(losses\)/.test(backfillPath));
  const build = declOf(clientSrc, 'buildPatch')?.text || '';
  ok('buildPatch clears the tally on entry so a retry cannot inherit one',
     /if \(tally\) tally\.losses = null;/.test(build));
}

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nclient guard (identity + session): ${pass} passed, ${fail} failed  (${sections.length} sections)\n`);
process.exit(fail ? 1 : 0);
