// Tenant registry, read side — run: node v2/scripts/tenantRegistry.test.mjs
//
// TWO QUESTIONS, AND THE SECOND ONE IS THE REASON THIS FILE EXISTS.
//
// 1. Does the console read a registry record honestly? A tenant that stopped
//    reporting must never render as healthy, and a field that was never
//    reported must never render as a zero. Those are requirement (b) of scope
//    CP-1 and §3.1's absence rule, and they are the difference between a
//    fleet screen an operator trusts and one he learns to ignore.
//
// 2. HAVE THE TWO HALVES OF THE CONTRACT DRIFTED? `functions/controlPlane.js`
//    is CommonJS, requires node:crypto, and deploys into a different Firebase
//    project; a browser bundle cannot import it. So four contract constants
//    and the envelope's field list are duplicated in
//    `v2/src/lib/tenantRegistry.svelte.js` — and duplication in this codebase
//    has a body count. On 2026-05-15, three copies of the wipe guard drifted
//    and the one that was wrong destroyed 27 leads
//    (`v2/scripts/aliasing.test.mjs`). The technique used there is used here:
//    read both files, compare the copies, and run BOTH implementations of
//    staleness over the same table asserting they agree state for state and
//    label for label. Nothing below re-implements either side.
//
// IMPORTABILITY, HONESTLY. `tenantRegistry.svelte.js` is a runes module, so
// plain node cannot evaluate `$state`. It is written so that every rune lives
// inside `createRegistryStore()`'s body and nothing runs at import time —
// which is why the pure two thirds of the module (staleness, figure,
// normalisation, placement, links) are covered here with zero dependencies.
// `createRegistryStore()` itself is NOT executable from node and is not
// pretended to be; it is exercised by the console's own build. The parts that
// carry the security and honesty properties are all on this side of that line,
// deliberately.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as R from '../src/lib/tenantRegistry.svelte.js';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));      // v2/scripts
const REPO = join(HERE, '..', '..');
const SERVER_PATH = join(REPO, 'functions', 'controlPlane.js');
const CLIENT_PATH = join(REPO, 'v2', 'src', 'lib', 'tenantRegistry.svelte.js');
const CP = require(SERVER_PATH);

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

const NOW = Date.parse('2026-08-02T18:00:00.000Z');
const TID = 't_a1b2c3d4e5';

function rec(over) {
  const base = {
    tenantId: TID,
    identity: { businessName: 'Acme Exterior', shortCode: 'ACME' },
    placement: { mode: 'dedicated', projectId: 'crewdocket-t-acme', dataPrefix: 'cwc', region: 'northamerica-northeast1', appOrigin: 'https://acme.crewdocket.com' },
    report: { serviceAccountEmail: 'platform-report@crewdocket-t-acme.iam.gserviceaccount.com', lastReportAt: new Date(NOW - 300000).toISOString() },
    health: { docPct: 74.5, docBytes: 781000, jobsOpen: 0, convosAnswered7d: 6 },
    usage: { smsOut30d: 412 },
    errors: { count24h: 0 },
    flags: { a2pState: 'approved' },
  };
  return Object.assign(base, over || {});
}
const ago = (ms) => rec({ report: { lastReportAt: new Date(NOW - ms).toISOString() } });

// ═══════════════════════════════════════════════════════════════════════════
// §1 — DRIFT. The two copies of the contract must be the same contract.
// ═══════════════════════════════════════════════════════════════════════════
{
  const server = readFileSync(SERVER_PATH, 'utf8');
  const client = readFileSync(CLIENT_PATH, 'utf8');

  // Textual comparison of the four constants, so a drift is caught at the
  // source line even when both sides happen to behave the same on the day.
  const grab = (text, name) => {
    const m = new RegExp('(?:export\\s+)?const\\s+' + name + '\\s*=\\s*([^;]+);').exec(text);
    return m ? m[1].trim() : null;
  };
  for (const name of ['CONTRACT_VERSION', 'REPORT_CADENCE_MS', 'STALE_THRESHOLDS', 'TENANT_ID_RE']) {
    const a = grab(server, name), b = grab(client, name);
    ok(name + ' is declared on both sides', a !== null && b !== null);
    eq(name + ' has not drifted', b, a);
  }

  // Values, not just text.
  eq('CONTRACT_VERSION agrees at runtime', R.CONTRACT_VERSION, CP.CONTRACT_VERSION);
  eq('REPORT_CADENCE_MS agrees at runtime', R.REPORT_CADENCE_MS, CP.REPORT_CADENCE_MS);
  eq('STALE_THRESHOLDS agree at runtime', R.STALE_THRESHOLDS, CP.STALE_THRESHOLDS);

  // The envelope's field list. A field added server-side without a home on a
  // screen fails here rather than quietly never being displayed.
  const clientLeaves = R.REPORT_BLOCKS.flatMap((b) => R.REPORT_FIELDS[b].map((f) => b + '.' + f));
  eq('the client knows exactly the envelope the receiver accepts',
    clientLeaves.sort(), CP.schemaLeafPaths().sort());
  eq('the block list agrees', R.REPORT_BLOCKS, CP.REPORT_BLOCKS);

  // The console module must stay portable to control/src/lib — see its header.
  ok('the client module imports nothing',
    !/^\s*import\s/m.test(client), 'an import appeared; the console would now depend on a tenant bundle');
  ok('the client module holds no firebase config or credential',
    !/apiKey|firebaseConfig|serviceAccount:|PRIVATE KEY/.test(client));
  // Runes must stay inside createRegistryStore(), or plain-node coverage of
  // every pure function above dies and this suite quietly stops running.
  const beforeFactory = client.slice(0, client.indexOf('export function createRegistryStore'));
  ok('no rune is evaluated at import time', !/\$state|\$derived|\$effect/.test(beforeFactory));
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 — STALENESS PARITY. Both implementations, same table, same answers.
//
// Two definitions of "dark" is how the fleet sort and the alerting end up
// disagreeing, and how Sam ends up believing the wrong one.
// ═══════════════════════════════════════════════════════════════════════════
{
  const ages = [0, 60000, 89 * 60000, 91 * 60000, 3 * 3600000, 6 * 3600000,
    7 * 3600000, 23 * 3600000, 25 * 3600000, 3 * 86400000, 40 * 86400000];
  for (const ms of ages) {
    const r = ago(ms);
    const a = R.staleness(r, NOW), b = CP.stalenessOf(r, NOW);
    eq('staleness parity at ' + Math.round(ms / 60000) + 'm', a, b);
  }
  const never = rec({ report: {} });
  eq('never-reported parity', R.staleness(never, NOW), CP.stalenessOf(never, NOW));
  eq('darkSignal parity (dark)', R.darkSignal(ago(3 * 86400000), NOW), CP.darkSignal(ago(3 * 86400000), NOW));
  eq('darkSignal parity (fresh)', R.darkSignal(ago(60000), NOW), CP.darkSignal(ago(60000), NOW));
}

// ═══════════════════════════════════════════════════════════════════════════
// §3 — SILENCE NEVER READS AS HEALTHY, AND A BLANK IS NEVER A ZERO.
//
// The live precedent for the first: `functions/index.js:3924` — the /health
// endpoint returns {ok:true} without touching Firestore, so it is green
// during a total data outage. A console rendering a three-day-old `doc 74%`
// with no marking is the same bug with better typography, and worse, because
// the number is specific and plausible and an operator acts on it.
// ═══════════════════════════════════════════════════════════════════════════
{
  for (const [label, r, healthy] of [
    ['fresh', ago(60000), true],
    ['late', ago(3 * 3600000), false],
    ['stale', ago(9 * 3600000), false],
    ['dark', ago(3 * 86400000), false],
    ['never', rec({ report: {} }), false],
  ]) {
    eq('healthy? ' + label, R.staleness(r, NOW).healthy, healthy);
  }
  ok('a dark tenant sorts first', R.staleness(ago(3 * 86400000), NOW).sortsFirst);
  ok('a never-reported tenant sorts first', R.staleness(rec({ report: {} }), NOW).sortsFirst);
  eq('dark carries its age in words', R.staleness(ago(3 * 86400000), NOW).label, 'no report · 3d');
  eq('never is its own state', R.staleness(rec({ report: {} }), NOW).label, 'no report yet');

  // figure(): the only supported way to read a number off a record.
  const fresh = R.figure(ago(60000), 'health.docPct', NOW);
  eq('a fresh figure is trusted', [fresh.value, fresh.trusted, fresh.reason], [74.5, true, null]);
  const dark = R.figure(ago(3 * 86400000), 'health.docPct', NOW);
  eq('a dark figure keeps its value but loses its trust',
    [dark.value, dark.trusted, dark.reason], [74.5, false, 'no report · 3d']);
  const missing = R.figure(ago(60000), 'usage.aiCostMicros30d', NOW);
  eq('an unreported field is null, never 0', [missing.value, missing.trusted], [null, false]);
  const genuineZero = R.figure(ago(60000), 'health.jobsOpen', NOW);
  eq('a genuine zero is a trusted 0, distinct from absence', [genuineZero.value, genuineZero.trusted], [0, true]);
  eq('a never-reported tenant yields no trusted figure at all',
    R.figure(rec({ report: {}, health: {} }), 'health.docPct', NOW).trusted, false);

  // Normalisation is hostile-tolerant: the record has two writers and a
  // console that throws on a half-written document is down during exactly the
  // incident it was built for.
  for (const junk of [null, undefined, 42, 'nope', [], { health: 'not-an-object' }, { health: [] }, { tenantId: 'cwc-pro-34d0f' }]) {
    const n = R.normalizeTenantRecord(junk);
    eq('junk normalises to nulls: ' + JSON.stringify(junk), n.health.docPct, null);
    eq('junk yields no tenant id: ' + JSON.stringify(junk), n.tenantId, null);
  }
  const n = R.normalizeTenantRecord(rec());
  eq('normalisation fills every envelope field', Object.keys(n.usage).sort(), R.REPORT_FIELDS.usage.slice().sort());
  eq('an absent field becomes null, not 0', n.usage.aiCostMicros30d, null);
  eq('a reported field survives', n.usage.smsOut30d, 412);
}

// ═══════════════════════════════════════════════════════════════════════════
// §4 — PLACEMENT. One field decides where the data is; nothing else knows.
//
// Keying the registry by project id is invisible at ten tenants and
// catastrophic at the eleventh: it loses continuity of health history, usage
// trend, support notes, and the audit log of every time anyone looked at that
// tenant's data — the one artefact that must survive a migration untouched.
// ═══════════════════════════════════════════════════════════════════════════
{
  eq('dedicated resolves to the fat doc',
    R.dataRootFor({ mode: 'dedicated', projectId: 'crewdocket-t-acme', dataPrefix: 'cwc' }),
    CP.dataRootFor({ mode: 'dedicated', projectId: 'crewdocket-t-acme', dataPrefix: 'cwc' }));
  eq('shared resolves under the tenant prefix',
    R.dataRootFor({ mode: 'shared', projectId: 'crewdocket-shared', dataPrefix: 'tenants/' + TID }),
    CP.dataRootFor({ mode: 'shared', projectId: 'crewdocket-shared', dataPrefix: 'tenants/' + TID }));
  eq('a garbage placement falls back to dedicated/cwc rather than throwing',
    R.dataRootFor(null), { projectId: '', root: 'cwc', doc: 'cwc/data', shared: false });

  // Deep links are COMPUTED, never stored.
  const links = R.consoleLinks(rec().placement);
  ok('the firebase link is computed from placement', links.firestore.includes('crewdocket-t-acme'));
  eq('the app link is the tenant origin', links.app, 'https://acme.crewdocket.com');
  eq('an unprovisioned tenant gets no links rather than broken ones',
    R.consoleLinks({}).firestore, null);
  ok('a project id with url-hostile characters is encoded',
    R.consoleLinks({ projectId: 'a/b?c' }).firestore.includes('a%2Fb%3Fc'));

  // The CI rule, both sides.
  eq('a clean record has no project id outside placement', R.findProjectIdLeaks(rec(), ['crewdocket-t-acme']), []);
  const dirty = rec();
  dirty.identity.consoleUrl = 'https://console.firebase.google.com/project/crewdocket-t-acme';
  eq('a denormalised deep link is caught', R.findProjectIdLeaks(dirty, ['crewdocket-t-acme']).map((h) => h.path), ['identity.consoleUrl']);
  eq('the client and server leak scanners agree on a clean record',
    R.findProjectIdLeaks(rec(), ['crewdocket-t-acme']).map((h) => h.path),
    CP.findProjectIdLeaks(rec(), { knownProjectIds: ['crewdocket-t-acme'] }).map((h) => h.path));
  eq('…and on a dirty one',
    R.findProjectIdLeaks(dirty, ['crewdocket-t-acme']).map((h) => h.path),
    CP.findProjectIdLeaks(dirty, { knownProjectIds: ['crewdocket-t-acme'] }).map((h) => h.path));
}

// ═══════════════════════════════════════════════════════════════════════════
// §5 — THE CONSOLE WRITES NOTHING DIRECTLY.
//
// §5.1 of the design: every console action is a server callable that writes
// its audit line in the same transaction, and if the log write fails the
// action fails. A client-side Firestore write from the console would be an
// action with no audit line — the exact class of event the ops log exists to
// make impossible. The absence of a write path is the feature; this is how it
// stays absent.
// ═══════════════════════════════════════════════════════════════════════════
{
  eq('the console has no writable paths', R.CONSOLE_WRITABLE_PATHS, []);
  let threw = null;
  try { R.assertConsoleWriteForbidden('tenants/' + TID); } catch (e) { threw = e.message; }
  ok('attempting a direct write throws', !!threw);
  ok('…and the message says where the write belongs', /audited callable/.test(threw || ''));
  const client = readFileSync(CLIENT_PATH, 'utf8');
  for (const verb of ['setDoc', 'updateDoc', 'addDoc', 'deleteDoc', 'writeBatch', 'runTransaction']) {
    ok('the module contains no ' + verb, !new RegExp('\\b' + verb + '\\s*\\(').test(client));
  }
}

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  x ' + f);
}
console.log(`\ntenant registry (read side): ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
