// The control plane's contract, all three copies of it.
//   run: node v2/src/lib/ops/contract.test.mjs
//
// ═══════════════════════════════════════════════════════════════════════════
// WHY THIS FILE EXISTS, AND WHY IT IS HERE RATHER THAN IN v2/scripts/
// ═══════════════════════════════════════════════════════════════════════════
// `docs/WIRING.md` §6 found TWO independent console data layers that never
// imported each other and both answered "is this tenant healthy". Resolved
// 2026-08-03 — the argument is in the header of `attention.js`, the outcome is
// that `tenantRegistry.svelte.js` is the source and `lib/ops/` reads it.
//
// ONE copy therefore remains on the client, and one on the server. The server's
// cannot be removed: `functions/controlPlane.js` is CommonJS, requires
// `node:crypto`, and deploys into a different Firebase project — a browser
// bundle cannot import it and the console will not ship the Admin SDK.
//
// So the remaining duplication is GUARDED rather than trusted, twice over:
// `v2/scripts/tenantRegistry.test.mjs` guards server-against-pin, and this file
// guards the thing that suite cannot see — that `lib/ops/` did not quietly grow
// a THIRD opinion next door. Both are needed. The first would stay green
// through a private ladder in `attention.js`, and that private ladder is
// exactly what was here this morning.
//
// The technique is borrowed from `v2/scripts/aliasing.test.mjs` §3, which
// exists because on 2026-05-15 three copies of a wipe guard drifted and the one
// that was wrong destroyed 27 leads.
//
// It lives in `lib/ops/` rather than `v2/scripts/` for the same reason
// everything else in this directory does: the whole console is one `git mv`
// from `control/`, and a test that would be left behind by that move is a test
// that stops running on the day the move happens.
//
// WHAT IT CANNOT PROVE: that the ladder is the RIGHT ladder. It proves the
// copies agree and that there are no others, which is the failure that
// actually happens.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import * as A from './attention.js';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));           // v2/src/lib/ops
const REPO = join(HERE, '..', '..', '..', '..');

const SERVER_PATH = join(REPO, 'functions', 'controlPlane.js');
const PIN_PATH = join(REPO, 'v2', 'src', 'lib', 'tenantRegistry.svelte.js');
const OPS_ATTENTION = join(HERE, 'attention.js');
const OPS_REGISTRY = join(HERE, 'registry.svelte.js');

const CP = require(SERVER_PATH);
const M0 = require(join(REPO, 'functions', 'metering.js'));
const PIN = await import('../tenantRegistry.svelte.js');

const server = readFileSync(SERVER_PATH, 'utf8');
const pin = readFileSync(PIN_PATH, 'utf8');
const attention = readFileSync(OPS_ATTENTION, 'utf8');
const opsRegistry = readFileSync(OPS_REGISTRY, 'utf8');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; return; }
  fail++; failures.push(name + (detail ? '  — ' + detail : ''));
}
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  ok(name, g === w, 'got ' + g + ' want ' + w);
}
function section(t) { console.log('\n── ' + t + ' ' + '─'.repeat(Math.max(0, 66 - t.length))); }

/** Pull `const NAME = <expr>;` out of a source file, comments and all. */
function grab(text, name) {
  const m = new RegExp('(?:export\\s+)?const\\s+' + name + '\\s*=\\s*([^;]+);').exec(text);
  return m ? m[1].trim() : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// §1 — THE LADDER IS ONE LADDER
// ═══════════════════════════════════════════════════════════════════════════
section('§1 the ladder — one on the client, one on the server, no others');
{
  const serverLadder = grab(server, 'STALE_THRESHOLDS');
  const pinLadder = grab(pin, 'STALE_THRESHOLDS');
  ok('STALE_THRESHOLDS is declared in functions/controlPlane.js', serverLadder !== null);
  ok('STALE_THRESHOLDS is declared in v2/src/lib/tenantRegistry.svelte.js', pinLadder !== null);
  eq('the two have not drifted, textually', pinLadder, serverLadder);

  // THE ONE THIS FILE EXISTS FOR: lib/ops must not declare its own.
  ok('attention.js declares NO ladder of its own',
    !/^\s*(export\s+)?const\s+STALE_THRESHOLDS\s*=/m.test(attention),
    'it must import the ladder from tenantRegistry.svelte.js — see its header');
  ok('registry.svelte.js declares NO ladder of its own',
    !/^\s*(export\s+)?const\s+STALE_THRESHOLDS\s*=/m.test(opsRegistry));
  ok('attention.js re-exports the pin rather than re-implementing it',
    /from '\.\.\/tenantRegistry\.svelte\.js'/.test(attention));

  eq('…and they agree at runtime (server vs the console)', A.STALE_THRESHOLDS, CP.STALE_THRESHOLDS);
  eq('…and (pin vs the console — same object, by construction)', A.STALE_THRESHOLDS, PIN.STALE_THRESHOLDS);
  eq('STALE_HOURS is derived from the ladder, not declared beside it',
    A.STALE_HOURS, CP.STALE_THRESHOLDS.stale / 3600000);

  // The id shape, same argument, and lib/ops must not re-declare it either.
  eq('TENANT_ID_RE has not drifted', grab(pin, 'TENANT_ID_RE'), grab(server, 'TENANT_ID_RE'));
  ok('registry.svelte.js declares no TENANT_ID_RE of its own',
    !/^\s*(export\s+)?const\s+TENANT_ID_RE\s*=/m.test(opsRegistry));
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 — STALENESS PARITY. Three implementations, one table, same answers.
//
// The failure this catches: the fleet SORT reads one definition of dark and
// the alerting reads another, they disagree by an hour, and Sam believes
// whichever he read last.
// ═══════════════════════════════════════════════════════════════════════════
section('§2 staleness parity — server vs the one client copy');
{
  const NOW = Date.parse('2026-08-03T18:00:00.000Z');
  const MIN = 60000, HOUR = 3600000, DAY = 86400000;
  const ages = [
    0, MIN, 45 * MIN, 89 * MIN, 90 * MIN, 91 * MIN,
    2 * HOUR, 5 * HOUR, 6 * HOUR, 6 * HOUR + MIN,
    12 * HOUR, 23 * HOUR, 24 * HOUR, 24 * HOUR + MIN,
    2 * DAY, 3 * DAY, 30 * DAY, 400 * DAY
  ];
  const rec = (ms) => ({ report: { lastReportAt: new Date(NOW - ms).toISOString() } });

  for (const ms of ages) {
    const r = rec(ms);
    const s = CP.stalenessOf(r, NOW);
    const o = A.stalenessOf(r, NOW);      // === PIN.staleness, by construction
    const label = '@' + Math.round(ms / MIN) + 'm';
    eq('state agrees, server vs console ' + label, o.state, s.state);
    eq('label agrees, server vs console ' + label, o.label, s.label);
    eq('trusted agrees ' + label, o.trusted, s.trusted);
    eq('sortsFirst agrees ' + label, o.sortsFirst, s.sortsFirst);
    ok('the console reads the pin and not a copy ' + label, A.stalenessOf === PIN.staleness);
  }

  // THE ABSENCE RULE. A tenant that has never reported is its own state, is
  // untrusted, and sorts first — in all three. This is the case Northshore is
  // in today, and the one a console gets wrong by rendering it as healthy.
  for (const missing of [{}, { report: {} }, { report: { lastReportAt: null } }]) {
    const s = CP.stalenessOf(missing, NOW);
    const o = A.stalenessOf(missing, NOW);
    const p = PIN.staleness(missing, NOW);
    eq('never-reported is `never` (server)', s.state, 'never');
    eq('never-reported is `never` (ops)', o.state, 'never');
    eq('never-reported is `never` (pin)', p.state, 'never');
    ok('never-reported sorts first', s.sortsFirst && o.sortsFirst && p.sortsFirst);
    ok('never-reported is not healthy', !s.healthy && !o.healthy && !p.healthy);
    ok('never-reported is not trusted', !s.trusted && !o.trusted && !p.trusted);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §3 — THE ENVELOPE. A field the server accepts and the console does not name
// would be invisible on every screen, forever, with nothing failing.
// ═══════════════════════════════════════════════════════════════════════════
section('§3 the envelope, field for field');
{
  ok('registry.svelte.js declares no REPORT_FIELDS of its own',
    !/^\s*export\s+const\s+REPORT_FIELDS\s*=/m.test(opsRegistry),
    'the field list belongs to the pin — a second one is a second record shape');

  const pinLeaves = PIN.REPORT_BLOCKS.flatMap((b) => PIN.REPORT_FIELDS[b].map((f) => b + '.' + f));
  eq('and so does the pin', pinLeaves.slice().sort(), CP.schemaLeafPaths().slice().sort());

  // meterCoverage is the field that makes a null in `usage` readable. If it is
  // ever dropped, every blank on the fleet screen becomes ambiguous again.
  ok('usage.meterCoverage is on the envelope',
    CP.schemaLeafPaths().includes('usage.meterCoverage'));
  const M = require(join(REPO, 'functions', 'metering.js'));
  eq('and the meter emits it', typeof M.usageBlock({}, {}).meterCoverage, 'number');
  ok('an unwired counter is null, never 0', M.usageBlock({}, {}).aiCalls30d === null);

  // THE UNKNOWN IS EXPLICIT, NOT INFERRED. Every null in the block has a
  // declaration behind it — a write point that is not installed, or an entry in
  // UNMETERED — and a field with neither is reported as `unexplained` rather
  // than shrugged at.
  const unknowns = M.usageUnknowns(M.usageBlock({}, {}));
  const nulls = M.USAGE_BLOCK_KEYS
    .filter((k) => !M.USAGE_META_KEYS.includes(k))
    .filter((k) => M.usageBlock({}, {})[k] === null);
  eq('every blank in the block is accounted for', unknowns.map((u) => u.field).sort(), nulls.sort());
  ok('…and every account names a basis',
    unknowns.every((u) => typeof u.basis === 'string' && u.basis.length > 0));

  // `figureOf` is where the console meets that fact: a usage blank on a tenant
  // whose coverage is under 100 is UNMEASURED, and must not render as a zero.
  const partial = { report: { lastReportAt: new Date().toISOString() }, usage: { meterCoverage: 18, aiCalls30d: null } };
  const f = A.figureOf(partial, 'usage.aiCalls30d', Date.now());
  ok('an unmetered usage blank is flagged unmeasured', f.unmeasured === true && f.value === null);
  eq('…and carries the coverage that says why', f.coverage, 18);
  const full = { report: { lastReportAt: new Date().toISOString() }, usage: { meterCoverage: 100, aiCalls30d: 0 } };
  ok('a MEASURED zero is not flagged unmeasured', A.figureOf(full, 'usage.aiCalls30d', Date.now()).unmeasured === false);
}

// ═══════════════════════════════════════════════════════════════════════════
// §4 — ONE DEFINITION INSIDE lib/ops. The duplicate is resolved only for as
// long as nobody adds a second threshold next door.
// ═══════════════════════════════════════════════════════════════════════════
section('§4 the console has exactly one health definition');
{
  ok('registry.svelte.js answers nothing about health',
    !/\bfunction\s+(staleness|stalenessOf|darkSignal|verdictOf)\b/.test(opsRegistry),
    'health belongs to the pin — registry.svelte.js holds the feed, the state and the links');
  ok('registry.svelte.js implements no normaliser of its own',
    !/\bexport function normalizeTenant(Record)?\s*\(/.test(opsRegistry),
    'a second record shape is a second answer to "what is a tenant"');
  ok('attention() reads the ladder rather than re-deriving dark',
    /const age = staleness\(t, now\)/.test(attention));
  ok('the pin normalises absent fields to null, never 0',
    /v === undefined \? null : v/.test(pin));

  // The URL builder, same rule. Two places computing a Firebase console link
  // is how one of them keeps pointing at a project that moved.
  ok('registry.svelte.js builds no console.firebase.google.com URL of its own',
    !/console\.firebase\.google\.com/.test(opsRegistry),
    'it must compose the pin\'s consoleLinks() instead');
  const links = A.STALE_HOURS && PIN.consoleLinks({ projectId: 'crewdocket-staging' });
  ok('the pin computes the deep links from placement', /crewdocket-staging/.test(links.firestore));

  // Rule 1 of §2.1: nothing outside `placement` may contain a project id.
  const row = CP.newTenantRecord({
    tenantId: 't_788sewzc5e', businessName: 'Northshore Exterior Care',
    placement: { projectId: 'crewdocket-staging' }
  });
  eq('a project id appears nowhere outside placement',
    CP.findProjectIdLeaks(row, { knownProjectIds: ['crewdocket-staging'] }).length, 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// §5 — THE GOVERNING INVARIANT, MECHANISED. Numbers, timestamps and closed
// enums only. An error report carries a code and a fingerprint, never a
// message.
// ═══════════════════════════════════════════════════════════════════════════
section('§5 no tenant-customer PII, enforced in code');
{
  const row = CP.newTenantRecord({
    tenantId: 't_788sewzc5e',
    businessName: 'Northshore Exterior Care',
    trade: 'pressure-washing',
    ownerEmail: 'owner@example.ca',
    placement: { projectId: 'crewdocket-staging', dataPrefix: 'cwc' },
    identityGaps: ['etransferEmail', 'phoneE164']
  });
  ok('a clean registry row is accepted', CP.assertRegistryRowIsClean(row, row.tenantId));

  // The exact accident PART 3b exists to catch: a helpful `lastError` stamp
  // carrying an exception string that was thrown while formatting a customer's
  // address.
  const leaky = { ...row, provisioning: { ...row.provisioning, lastError: "Cannot read 'x' at 4165 Osler Bluff Rd, Blair Weston" } };
  let threw = null;
  try { CP.assertRegistryRowIsClean(leaky, row.tenantId); } catch (e) { threw = e.message; }
  ok('a free-form string anywhere in the row is refused', !!threw);
  ok('…and the refusal names the path, never the value',
    /provisioning\.lastError/.test(threw || '') && !/Osler/.test(threw || ''));

  // An invented gap key does not widen the vocabulary.
  const wide = CP.newTenantRecord({ tenantId: 't_788sewzc5e', identityGaps: ['etransferEmail', 'customerAddress'] });
  eq('an unknown identity gap is dropped, not stored', wide.provisioning.identityGaps, ['etransferEmail']);

  // The error path: a code and a fingerprint, and no message anywhere.
  const sig = CP.errorSignal(new Error('failed for client Blair Weston at 4165 Osler Bluff Rd'));
  ok('errorSignal returns only a code and a fingerprint',
    Object.keys(sig).sort().join(',') === 'topCode,topFingerprint');
  ok('…and neither carries the message', !JSON.stringify(sig).includes('Osler'));
}

// ═══════════════════════════════════════════════════════════════════════════
// §6 — THE ROW createTenant ACTUALLY WRITES.
//
// `functions/tenant.js` builds the registry row WITHOUT importing
// `controlPlane.js`, and that is not laziness — `reachability.test.cjs`
// enforces that the receiver's source can never reach a tenant project's
// deploy bundle, and `functions/index.js` pulls tenant.js in on every live
// money path. So the row shape is duplicated there, deliberately, exactly the
// way `mintTenantId` already is.
//
// A TEST MAY LOAD BOTH MODULES; A DEPLOY MAY NOT. This section is that test.
// It is the reason the duplication is a decision rather than a hazard.
// ═══════════════════════════════════════════════════════════════════════════
section('§6 the registry row: tenant.js against the registry it feeds');
{
  const T = require(join(REPO, 'functions', 'tenant.js'));

  const row = T.registryRowFor({
    tenantId: 't_788sewzc5e',
    businessName: 'Northshore Exterior Care',
    trade: 'pressure-washing',
    ownerEmail: 'owner@example.ca',
    placement: { projectId: 'crewdocket-staging', dataPrefix: 'cwc' },
    identityGaps: ['etransferEmail', 'phoneE164', 'ownerName'],
    now: '2026-08-03T19:00:00.000Z'
  });

  // THE ASSERTION THAT MAKES THE DUPLICATION SAFE: the real allowlist, run
  // over the real output of the real builder.
  let clean = null;
  try { clean = CP.assertRegistryRowIsClean(row, row.tenantId); } catch (e) { clean = e.message; }
  ok('the row createTenant writes passes the registry\'s own no-PII check', clean === true, String(clean));

  // Shape parity with `newTenantRecord`, block by block.
  const canonical = CP.newTenantRecord({ tenantId: 't_788sewzc5e', businessName: 'Northshore Exterior Care' });
  eq('the top-level keys match newTenantRecord', Object.keys(row).sort(), Object.keys(canonical).sort());
  for (const block of CP.REPORT_BLOCKS) {
    eq('the ' + block + ' block matches the envelope', Object.keys(row[block]).sort(), Object.keys(canonical[block]).sort());
    ok('every ' + block + ' field starts null, never 0',
      Object.values(row[block]).every((v) => v === null));
  }
  eq('the provisioning checklist matches', Object.keys(row.provisioning.checklist).sort(), CP.CHECKLIST_KEYS.slice().sort());
  eq('the contract version matches', row.report.contractVersion, CP.CONTRACT_VERSION);
  eq('the placement keys match', Object.keys(row.placement).sort(), Object.keys(canonical.placement).sort());

  // THE HONEST TENANT. Northshore has never reported and owes nine fields;
  // the console must render both of those and neither as health.
  eq('a brand-new tenant has never reported', row.report.lastReportAt, null);
  eq('…so it sorts first, in the loudest state', CP.stalenessOf(row, Date.now()).state, 'never');
  ok('…and the console agrees', A.stalenessOf(row, Date.now()).sortsFirst === true);
  eq('the identity gaps are carried, deduped and sorted',
    row.provisioning.identityGaps, ['etransferEmail', 'ownerName', 'phoneE164']);

  // The gap vocabulary cannot drift apart without this saying so.
  eq('every intake key has a home in the registry vocabulary',
    T.identityGapDrift(CP.IDENTITY_GAP_KEYS), []);

  // The shape guard is the runtime half. An unexpected PATH is refused — which
  // is the form that catches the accident (a helpful `lastError` stamp), where
  // a content heuristic cannot.
  let shapeThrew = null;
  try {
    T.assertRegistryShape({ ...row, provisioning: { ...row.provisioning, lastError: 'anything at all' } });
  } catch (e) { shapeThrew = e.message; }
  ok('an unexpected field on the row is refused at write time', !!shapeThrew);
  ok('…and the refusal names the path, not the value', /provisioning\.lastError/.test(shapeThrew || ''));

  // The error path, both implementations, same answers — and no message in
  // either. This is the invariant the emitter carries across the wire.
  const cases = [
    Object.assign(new Error('boom at 4165 Osler Bluff Rd'), { code: 'permission-denied' }),
    Object.assign(new Error('client Blair Weston not found'), { code: 'not-found' }),
    Object.assign(new Error('socket hang up for jsmith@example.ca'), { code: 'ECONNREFUSED' }),
    new Error('plain failure while writing 705-555-0147')
  ];
  for (const err of cases) {
    const mine = T.reportFailure(err);
    const theirs = CP.errorSignal(err);
    eq('errorCodeOf agrees with errorSignal for ' + (err.code || 'no code'), mine.topCode, theirs.topCode);
    ok('the code is a member of the closed enum',
      CP.REPORT_SCHEMA.errors.topCode.values.includes(mine.topCode), mine.topCode);
    const dump = JSON.stringify(mine) + JSON.stringify(theirs);
    ok('no part of the message survives',
      !/Osler|Blair|jsmith|555-0147|boom|hang up|plain failure/.test(dump));
  }
  ok('the fingerprint is shape-checked hex', /^[0-9a-f]{1,64}$/.test(T.stackShape(cases[0]) || ''));
  eq('the same bug fingerprints the same twice', T.stackShape(cases[0]), T.stackShape(cases[0]));

  // The emitter refuses to pretend. Without a validator it says so.
  const unverified = T.buildTenantReport({ tenantId: 't_788sewzc5e', usage: M0.usageBlock({}, {}) });
  eq('an unvalidated envelope reports checked:false', unverified.checked, false);
  const verified = T.buildTenantReport({
    tenantId: 't_788sewzc5e', usage: M0.usageBlock({}, {}), validate: CP.validateReport
  });
  ok('…and with the real validator it passes', verified.checked === true && verified.ok === true);
  eq('…dropping nothing from the usage block', verified.dropped.filter((d) => d.startsWith('usage.')), []);

  // No receiver configured is NOT an error and NOT a silent success.
  const emitter = T.makeReportEmitter({ url: '', logger: { info() {}, warn() {}, error() {} } });
  const res = await emitter.send({ tenantId: 't_788sewzc5e' });
  eq('with no receiver the emitter reports no-receiver, not failure', res.reason, 'no-receiver');
  eq('…and claims nothing was sent', res.sent, false);
}

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  x ' + f);
}
console.log('\n' + '═'.repeat(70));
console.log(`control-plane contract: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
