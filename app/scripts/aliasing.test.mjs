// Lead aliasing — `leads` and `formspreeLeads` are two names for ONE array,
// and the confusion between them destroyed 27 leads on 2026-05-15.
//
// WHAT THIS SUITE EXISTS TO STOP
// ------------------------------
// The on-disk field is `formspreeLeads`. The v2 store calls the same array
// `leads`. Every guard in the codebase therefore has to measure a patch
// against BOTH names, because the failure mode is not "the guard said no" —
// it is that a doc carrying an empty-but-present `formspreeLeads` next to a
// populated `leads` reads as prevLen 0, so replacing 27 real leads with 1
// scores as GROWTH and commits. Taking the max of both names is the whole
// defence, and it used to be duplicated in THREE places:
//
//   functions/wipe-guard.js   the server module (importable — tested by behaviour)
//   functions/index.js        an inline copy the module's own header said must
//                             stay in sync until the next hardening pass
//   v2/src/lib/firestore.js   the client guard (looser shrink policy, SAME
//                             alias rule)
//
// AS OF 2026-08-02 THERE ARE TWO. index.js's inline twin is gone: it requires
// the module, and so does ai-tools.js, so the ten live call sites (twilioInbound
// consent, formspreeLead, stripeWebhook ×4, quoteAccept ×2, stripeMintLink) run
// the code wipeguard.test.mjs actually grades. §3 changed shape with it — the
// eight assertions that compared the inline copy to the module now assert that
// the inline copy DOES NOT EXIST and that index.js consumes the module instead.
// Same count, opposite claim: a re-introduced twin fails this suite.
//
// The client copy stays, deliberately and permanently. firestore.js cannot
// import a CommonJS server module and runs a looser shrink policy on purpose,
// so it is still graded by reading it off disk.
//
// IMPORTABILITY, HONESTLY
// -----------------------
// Only the first of the three can be executed by a plain node script:
//   · v2/src/lib/firestore.js calls initializeApp(firebaseConfig) at module
//     eval and imports toast.svelte.js (Svelte runes), so importing it stands
//     up a real Firebase app and then dies on `$state`.
//   · functions/index.js is a firebase-functions entrypoint; importing it
//     registers cloud functions and requires firebase-admin credentials.
//   · v2/src/lib/store.svelte.js (normalizeQuote / denormalizeQuote) is a
//     runes module that imports firestore.js — same wall, and
//     denormalizeQuote is not exported in any case.
// So §1–§2 test the alias RULE by running the one real implementation, and §3
// tests that the other two copies have not DRIFTED from it, by reading them
// off disk. Nothing here re-implements the guard: a suite that graded a copy
// of the code against itself would be worth less than no suite at all.
//
// Pure node, zero deps. Run: node v2/scripts/aliasing.test.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const { FIELD_ALIASES, prevLengthOf, assertNoArrayLoss } =
  require('../../functions/wipe-guard.js');

const HERE = dirname(fileURLToPath(import.meta.url));       // v2/scripts
const REPO = join(HERE, '..', '..');
const SRC = {
  server: join(REPO, 'functions', 'wipe-guard.js'),
  // Read for the ABSENCE checks in §3, not for drift comparison: index.js is
  // no longer a copy of the guard, it is a CONSUMER of it.
  indexjs: join(REPO, 'functions', 'index.js'),
  client: join(REPO, 'v2', 'src', 'lib', 'firestore.js')
};
// The copies that still legitimately restate the rule and must therefore be
// compared field for field. index.js is deliberately not in this list.
const COPIES = ['server', 'client'];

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
function blocked(name, raw, patch) {
  let threw = null;
  try { assertNoArrayLoss(raw, patch, 'alias-test'); } catch (e) { threw = e; }
  ok(name, threw?.code === 'wipe-guard',
     threw ? threw.message : 'no throw — THE WRITE WOULD HAVE COMMITTED');
}
function passes(name, raw, patch) {
  let threw = null;
  try { assertNoArrayLoss(raw, patch, 'alias-test'); } catch (e) { threw = e; }
  ok(name, threw === null, threw ? `refused a legitimate write: ${threw.message}` : '');
}

const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: 'lead ' + (i + 1) }));

// ═══════════════════════════════════════════════════════════════════════════
// 1 · prevLengthOf — the whole alias rule, as a truth table
// ═══════════════════════════════════════════════════════════════════════════
// "How many records does the document actually hold under this name?" The
// answer is max(own, aliased), and every zero in this table is a doorway.

section('prevLengthOf truth table');
eq('own name only',                 prevLengthOf({ formspreeLeads: rows(27) }, 'formspreeLeads'), 27);
eq('alias name only',               prevLengthOf({ leads: rows(27) }, 'formspreeLeads'), 27);
eq('alias resolves the other way',  prevLengthOf({ formspreeLeads: rows(27) }, 'leads'), 27);
eq('both present, own is larger',   prevLengthOf({ leads: rows(9), formspreeLeads: rows(3) }, 'leads'), 9);
eq('both present, alias is larger', prevLengthOf({ leads: rows(3), formspreeLeads: rows(9) }, 'leads'), 9);
// THE 2026-05-15 SHAPE. An empty-but-present own field beside a populated
// alias. A naive `raw[field]?.length ?? 0` answers 0 here and every wipe that
// follows scores as growth.
eq('empty own field beside a populated alias', prevLengthOf({ formspreeLeads: [], leads: rows(27) }, 'formspreeLeads'), 27);
eq('…and the mirror image',                    prevLengthOf({ leads: [], formspreeLeads: rows(27) }, 'leads'), 27);
eq('both empty',                    prevLengthOf({ leads: [], formspreeLeads: [] }, 'leads'), 0);
eq('neither present',               prevLengthOf({}, 'leads'), 0);
eq('missing doc',                   prevLengthOf(null, 'leads'), 0);
eq('undefined doc',                 prevLengthOf(undefined, 'leads'), 0);
// Junk shapes count as nothing rather than throwing — the guard runs inside a
// transaction on the hot SMS path and must not be the thing that crashes.
eq('own field is a string',         prevLengthOf({ leads: 'nope' }, 'leads'), 0);
eq('own field is an object',        prevLengthOf({ leads: { 0: 'a' } }, 'leads'), 0);
eq('own field is null',             prevLengthOf({ leads: null }, 'leads'), 0);
eq('junk own field, real alias',    prevLengthOf({ leads: 'nope', formspreeLeads: rows(5) }, 'leads'), 5);
// Un-aliased fields resolve to themselves and nothing else. `jobs` must never
// pick up a length from a neighbouring array.
eq('un-aliased field: own',         prevLengthOf({ jobs: rows(80) }, 'jobs'), 80);
eq('un-aliased field: absent',      prevLengthOf({ leads: rows(27) }, 'jobs'), 0);
eq('un-aliased field: no cross-talk', prevLengthOf({ clients: rows(40) }, 'jobs'), 0);

section('alias map shape');
{
  const keys = Object.keys(FIELD_ALIASES).sort();
  ok('exactly two names are aliased', keys.length === 2 && keys[0] === 'formspreeLeads' && keys[1] === 'leads',
     JSON.stringify(keys));
  // An alias map that is not an involution has a one-way door in it: a patch
  // keyed by the un-mapped name walks straight through.
  for (const k of keys) {
    eq(`${k} round-trips through the alias map`, FIELD_ALIASES[FIELD_ALIASES[k]], k);
    ok(`${k} does not alias itself`, FIELD_ALIASES[k] !== k);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE INCIDENT, REPLAYED — both directions, against the real guard
// ═══════════════════════════════════════════════════════════════════════════
// Every case here is a write that a length-of-one-field guard would have
// committed.

section('incident replay');
blocked('27 leads replaced by 1, keyed formspreeLeads, hidden behind an empty own field',
        { formspreeLeads: [], leads: rows(27) }, { formspreeLeads: rows(1) });
blocked('…the same write keyed `leads`',
        { leads: [], formspreeLeads: rows(27) }, { leads: rows(1) });
blocked('total wipe hidden behind the alias',
        { formspreeLeads: [], leads: rows(27) }, { formspreeLeads: [] });
blocked('partial loss hidden behind the alias (27 → 24)',
        { formspreeLeads: [], leads: rows(27) }, { formspreeLeads: rows(24) });
blocked('patch under one name must clear the OTHER name\'s bar',
        { leads: rows(3), formspreeLeads: rows(9) }, { leads: rows(5) });
blocked('…and symmetrically',
        { leads: rows(9), formspreeLeads: rows(3) }, { formspreeLeads: rows(5) });

// The rule has to leave real work alone, or it gets turned off. These are the
// writes formspreeLead actually makes.
section('legitimate cross-name writes');
passes('append under the other name (27 → 28)',
       { leads: rows(27) }, { formspreeLeads: rows(28) });
passes('a migration writing the canonical name at equal length',
       { leads: rows(27) }, { formspreeLeads: rows(27) });
passes('patch clears the higher bar of the two',
       { leads: rows(3), formspreeLeads: rows(9) }, { leads: rows(9) });
passes('first lead ever, doc has neither field',
       { clients: rows(40) }, { formspreeLeads: rows(1) });
passes('editing a lead in place',
       { formspreeLeads: rows(27) }, { formspreeLeads: rows(27).map((r, i) => (i === 3 ? { ...r, status: 'booked' } : r)) });

// ═══════════════════════════════════════════════════════════════════════════
// 3 · THE REMAINING COPIES MUST NOT DRIFT — AND THE TWIN MUST STAY DEAD
// ═══════════════════════════════════════════════════════════════════════════
// index.js's roster comment used to record that the server list HAD silently
// drifted behind the client's, leaving campaigns / contractorBatches /
// crewRoster / recurringSeries undefended on the server. Drift is not
// hypothetical here — it happened once and the only thing that caught it was
// someone reading both files.
//
// The server twin is gone (2026-08-02), so there is nothing left to drift on
// that side and the checks that used to compare it now assert its ABSENCE:
// index.js must require the module and must not re-declare any part of it.
// The client copy cannot be removed — it is ESM inside a Svelte bundle and it
// enforces a deliberately different policy — so it is still read off disk and
// compared field for field.

// Pull `const NAME = [ … ];` and return the quoted strings, comments stripped.
function arrayConst(src, name) {
  const at = src.indexOf(`const ${name} = [`);
  if (at < 0) return null;
  const start = src.indexOf('[', at);
  const end = src.indexOf('];', start);
  if (end < 0) return null;
  const body = src.slice(start + 1, end).replace(/\/\/[^\n]*/g, '');
  return [...body.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
}
// Pull `const NAME = { key: 'value', … };` — flat, no nested braces.
function objectConst(src, name) {
  const at = src.indexOf(`const ${name} = {`);
  if (at < 0) return null;
  const start = src.indexOf('{', at);
  const end = src.indexOf('}', start);
  if (end < 0) return null;
  const body = src.slice(start + 1, end).replace(/\/\/[^\n]*/g, '');
  const out = {};
  for (const m of body.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*['"]([^'"]+)['"]/g)) out[m[1]] = m[2];
  return out;
}
function setConst(src, name) {
  const m = src.match(new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]\\)`));
  if (!m) return null;
  return [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
}
// Everything from `function NAME(` to the line that closes it at column 0,
// normalised so quote style and indentation cannot cause a false alarm.
function fnBody(src, name) {
  const at = src.indexOf(`function ${name}(`);
  if (at < 0) return null;
  const end = src.indexOf('\n}', at);
  if (end < 0) return null;
  return src.slice(at, end + 2)
    .replace(/['"]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const text = {};
for (const [k, p] of Object.entries(SRC)) {
  try { text[k] = readFileSync(p, 'utf8'); }
  catch (e) { text[k] = null; failures.push(`could not read ${k} (${p}): ${e.message}`); fail++; }
}

section('copy parity');
{
  const arrays = {};
  const maps = {};
  const aliases = {};
  for (const k of COPIES) {
    if (!text[k]) continue;
    arrays[k] = arrayConst(text[k], 'GUARDED_ARRAY_FIELDS');
    maps[k] = arrayConst(text[k], 'GUARDED_MAP_FIELDS');
    aliases[k] = objectConst(text[k], 'FIELD_ALIASES');
    ok(`${k}: GUARDED_ARRAY_FIELDS is parseable`, Array.isArray(arrays[k]) && arrays[k].length > 0);
    ok(`${k}: GUARDED_MAP_FIELDS is parseable`, Array.isArray(maps[k]) && maps[k].length > 0);
    ok(`${k}: FIELD_ALIASES is parseable`, aliases[k] && Object.keys(aliases[k]).length === 2,
       JSON.stringify(aliases[k]));
  }

  // Validates the reader before it is trusted: the text pulled out of
  // wipe-guard.js must equal what that module actually exports. If this fails,
  // every parity claim below is meaningless — so it is checked first.
  const { GUARDED_ARRAY_FIELDS, GUARDED_MAP_FIELDS } = require('../../functions/wipe-guard.js');
  ok('the source reader agrees with the live export (arrays)',
     JSON.stringify(arrays.server) === JSON.stringify(GUARDED_ARRAY_FIELDS),
     `parsed ${JSON.stringify(arrays.server)}`);
  ok('the source reader agrees with the live export (maps)',
     JSON.stringify(maps.server) === JSON.stringify(GUARDED_MAP_FIELDS),
     `parsed ${JSON.stringify(maps.server)}`);
  ok('the source reader agrees with the live export (aliases)',
     JSON.stringify(aliases.server) === JSON.stringify(FIELD_ALIASES),
     `parsed ${JSON.stringify(aliases.server)}`);

  const sorted = (a) => (Array.isArray(a) ? [...a].sort().join(',') : 'UNPARSED');
  for (const other of COPIES.filter((k) => k !== 'server')) {
    ok(`${other} guards the same arrays as the server module`,
       sorted(arrays[other]) === sorted(arrays.server),
       `server=${sorted(arrays.server)} ${other}=${sorted(arrays[other])}`);
    ok(`${other} guards the same maps as the server module`,
       sorted(maps[other]) === sorted(maps.server),
       `server=${sorted(maps.server)} ${other}=${sorted(maps[other])}`);
    ok(`${other} aliases leads the same way`,
       JSON.stringify(aliases[other]) === JSON.stringify(aliases.server),
       `server=${JSON.stringify(aliases.server)} ${other}=${JSON.stringify(aliases[other])}`);
  }

  // prevLengthOf is the alias rule itself. Both remaining copies are supposed
  // to be the same eight lines; if one is edited alone, the doorway reopens in
  // exactly one of the two writers.
  const bodies = {};
  for (const k of COPIES) {
    if (!text[k]) continue;
    bodies[k] = fnBody(text[k], 'prevLengthOf');
    ok(`${k}: prevLengthOf is present`, typeof bodies[k] === 'string' && bodies[k].includes('Math.max'));
  }
  ok('client copy of prevLengthOf is identical to the module',
     bodies.client === bodies.server, `\n    server: ${bodies.server}\n    client: ${bodies.client}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 3b · THE SERVER TWIN MUST STAY DEAD
// ═══════════════════════════════════════════════════════════════════════════
// functions/index.js carried a full inline copy of the guard for months while
// the module it duplicated was required only by ai-tools.js — so the behaviour
// suite graded the AI path and NOT the ten sites that actually transact on the
// fat doc. The copy was removed on 2026-08-02. These eight assertions replace
// the eight that used to compare the twin against the module: same count,
// opposite claim. Re-declaring any of these names in index.js fails here, which
// is the only thing that stops the twin growing back the next time someone
// wants a guarded write and does not know the module exists.
//
// `leadsOf` is asserted as an EXPORT as well as an import because index.js and
// ai-tools.js now destructure it at require time. If a future edit to
// wipe-guard.js drops it, both files load fine and then throw
// "leadsOf is not a function" inside a live webhook — the exact shape of
// failure the fail-safe rule for this codebase forbids. It must break here
// instead.
section('the server twin stays dead');
{
  const src = text.indexjs || '';
  const mod = require('../../functions/wipe-guard.js');

  ok('index.js requires the shared wipe-guard module',
     /require\(["']\.\/wipe-guard(\.js)?["']\)/.test(src),
     'index.js no longer reaches the guard at all');
  ok('index.js imports assertNoArrayLoss rather than defining it',
     src.includes('assertNoArrayLoss') && !/function\s+assertNoArrayLoss\s*\(/.test(src));
  ok('index.js imports prevLengthOf rather than defining it',
     src.includes('prevLengthOf') && !/function\s+prevLengthOf\s*\(/.test(src));
  ok('index.js imports leadsOf rather than defining it',
     src.includes('leadsOf') && !/function\s+leadsOf\s*\(/.test(src));
  ok('index.js does not re-declare GUARDED_ARRAY_FIELDS',
     !/const\s+GUARDED_ARRAY_FIELDS\s*=/.test(src));
  ok('index.js does not re-declare GUARDED_MAP_FIELDS or FIELD_ALIASES',
     !/const\s+GUARDED_MAP_FIELDS\s*=/.test(src) && !/const\s+FIELD_ALIASES\s*=/.test(src));
  ok('index.js does not re-declare wipeGuardError',
     !/function\s+wipeGuardError\s*\(/.test(src));
  ok('the module still exports leadsOf for its two consumers',
     typeof mod.leadsOf === 'function',
     'index.js and ai-tools.js destructure it at require time — dropping it is a live webhook TypeError');
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · CLIENT-GUARD POLICY — the parts no importable code can reach
// ═══════════════════════════════════════════════════════════════════════════
// v2/src/lib/firestore.js cannot be executed here (Firebase init + runes at
// module eval), and its assertNotWiping is not exported. These are SOURCE
// pins, not behaviour tests, and they are labelled as such: they catch the
// silent-policy-change class of edit — a waiver added for a field nobody
// guards, a refusal message with no wording, a shrink allowance quietly
// widened from a tenth of a collection to a half.

section('client policy pins');
if (text.client) {
  const clientArrays = arrayConst(text.client, 'GUARDED_ARRAY_FIELDS') || [];
  const clientMaps = arrayConst(text.client, 'GUARDED_MAP_FIELDS') || [];

  // `templates` is an override list whose empty state is a real choice — the
  // "Back to the built-in templates" button writes exactly `templates: []`.
  // A waiver naming a field that is not guarded waives nothing.
  const emptiable = setConst(text.client, 'EMPTIABLE_FIELDS');
  ok('EMPTIABLE_FIELDS is parseable', Array.isArray(emptiable) && emptiable.length > 0, JSON.stringify(emptiable));
  for (const f of emptiable || []) {
    ok(`waived field ${f} is actually in the guarded roster`, clientArrays.includes(f),
       'the waiver is dead code, or the field name is a typo');
  }
  eq('templates is still the only waived field', (emptiable || []).join(','), 'templates');

  // Every refusal reaches a human as "that change would have deleted N of M
  // <label>". A field with no label prints its raw key at the crew.
  const labels = objectConst(text.client, 'FIELD_LABEL') || {};
  for (const f of [...clientArrays, ...clientMaps]) {
    ok(`FIELD_LABEL covers ${f}`, typeof labels[f] === 'string' && labels[f].length > 0,
       'the refusal toast would show the raw field key');
  }

  // The shrink allowance. "Real deletions in this app are one record at a
  // time" is the entire justification for a client guard looser than the
  // server's; widening these numbers is a policy decision, not a tweak.
  const floor = text.client.match(/const SHRINK_FLOOR = (\d+)/);
  const fraction = text.client.match(/const SHRINK_FRACTION = ([\d.]+)/);
  eq('SHRINK_FLOOR is still 3', floor?.[1], '3');
  eq('SHRINK_FRACTION is still a tenth', fraction?.[1], '0.10');

  // The server module is stricter on purpose — it has no floor at all. If a
  // floor ever appears there, formspreeLead starts tolerating losses.
  ok('the server module has no shrink floor', !/SHRINK_FLOOR/.test(text.server || ''),
     'the server guard has grown a tolerance it is documented not to have');
}

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nlead aliasing: ${pass} passed, ${fail} failed  (${sections.length} sections)\n`);
process.exit(fail ? 1 : 0);
