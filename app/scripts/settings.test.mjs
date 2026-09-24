// settings.test.mjs — THE SETTINGS WRITER, and the two facts that ride on it.
//
// This suite exists because there used to be TWO settings writers: the one in
// `lib/settings.svelte.js` and a hand-rolled batch writer inside
// `routes/Settings.svelte` that re-implemented the owner gate, the path guard,
// the audit-entry shape and the cap under a marker asking for exactly the fold
// that has now happened. Two writers is how a settings map ends up with two
// shapes, and the price book — twelve paths in one commit — went through the
// copy.
//
// What is asserted here, and why each one is worth a test:
//
//   §1  saveSettings writes MORE THAN ONE PATH in ONE patch, with ONE audit
//       row per path. A season re-price is a dozen rate changes; twelve
//       sequential writes are twelve chances to half-apply.
//   §2  a write with no manifest entry (the price book's `label` / `unit` /
//       `order`) still goes through, because those are structure and not
//       tunables — and a write with a manifest entry is still VALIDATED, so
//       the fold did not quietly drop the range check.
//   §3  `audit: false` writes without logging, and it is used for exactly one
//       thing: the price-book order array, rewritten on every commit so the
//       stored list cannot drift from the page, logged only when the visible
//       order actually moved. A false entry in a change log the owner reads to
//       answer "what did I change" is worse than no entry.
//   §4  the batch is ALL OR NOTHING at the validation boundary: a bad ninth
//       path must not leave the first eight written.
//   §5  the owner gate still holds, and an unsafe path is still refused.
//   §6  the `forwardInbound` tunable exists with the shape the SERVER reads,
//       and its resolver spells "anything but an explicit false is on" the
//       same way `functions/index.js` does.
//   §7  `usageTenantId()` mirrors `functions/tenant.js` — same regex, same
//       legacy id — because a client that guesses a different tenant id reads
//       an empty meter and reports no traffic on a busy month.
//   §8  routes/Settings.svelte holds no writer of its own any more.
//
// Run: node v2/scripts/settings.test.mjs
//
// HARNESS: `settings.svelte.js` imports `store.svelte.js`, so it needs the
// compiler and a stubbed firebase — the same vite-dev-server shape
// `settings-identity.test.mjs` uses, lifted from `fresh-workspace.test.mjs`.
// Under vite SSR, `import.meta.env.DEV` is true and `VITE_DEMO` is unset, so
// `lib/demo.js` compiles DEMO to true and `writeDataPatchTx` returns without
// touching Firestore — which is what makes patchData's optimistic paint the
// observable result of a write here.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.resolve(HERE, '..');
const REPO = path.resolve(V2_ROOT, '..');

// ─── plumbing ──────────────────────────────────────────────────────────────
let pass = 0;
const failures = [];
const sections = new Set();

function ok(cond, msg, section) {
  sections.add(section);
  if (cond) { pass++; return true; }
  failures.push(`[${section}] ${msg}`);
  return false;
}
function eq(actual, expected, msg, section) {
  return ok(
    Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected),
    `${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    section
  );
}
async function throws(fn, msg, section) {
  try { await fn(); } catch (e) { pass++; sections.add(section); return e; }
  sections.add(section);
  failures.push(`[${section}] ${msg} — nothing was thrown`);
  return null;
}

// ─── the firebase stub ─────────────────────────────────────────────────────
const FB_STUB_ID = '\0cwc-settings:firebase-stub';
const FB_STUB_SRC = `
const noop = () => {};
export const initializeApp = () => ({ name: 'settings-test' });
export const initializeFirestore = () => ({ type: 'stub-db' });
export const persistentLocalCache = () => ({});
export const persistentSingleTabManager = () => ({});
export const doc = (...a) => ({ path: a.slice(1).join('/') });
export const collection = (...a) => ({ path: a.slice(1).join('/') });
export const collectionGroup = (...a) => ({ path: a.slice(1).join('/') });
export const onSnapshot = () => noop;
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const deleteDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const getDoc = async () => ({ exists: () => false, data: () => null });
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
export const getDocs = async () => ({ docs: [], empty: true });
export const runTransaction = async () => {};
export const writeBatch = () => ({ set: noop, update: noop, delete: noop, commit: async () => {} });
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const where = () => ({});
export const orderBy = () => ({});
export const limit = () => ({});
export const getAuth = () => ({ currentUser: null });
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const signOut = async () => {};
export const onAuthStateChanged = () => noop;
export const onIdTokenChanged = () => noop;
export const getStorage = () => ({});
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const getMetadata = async () => ({});
export const deleteObject = async () => {};
export const listAll = async () => ({ items: [], prefixes: [] });
`;
const firebaseStub = {
  name: 'cwc-settings-firebase-stub',
  enforce: 'pre',
  resolveId(id) { return /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_STUB_ID : null; },
  load(id) { return id === FB_STUB_ID ? FB_STUB_SRC : null; }
};

function installMinimalGlobals() {
  const noop = () => {};
  if (!globalThis.location) {
    globalThis.location = {
      hash: '#/', pathname: '/', search: '', host: 'localhost',
      origin: 'http://localhost', href: 'http://localhost/'
    };
  }
  if (!globalThis.window) {
    globalThis.window = {
      addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
      matchMedia: () => ({ matches: false, media: '', addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
      clearInterval: (id) => clearInterval(id),
      clearTimeout: (id) => clearTimeout(id),
      get location() { return globalThis.location; }
    };
  }
  if (!globalThis.localStorage) {
    const mem = new Map();
    globalThis.localStorage = {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)); },
      removeItem: (k) => { mem.delete(k); },
      clear: () => mem.clear()
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §8 — SOURCE. There is no second writer left in the route.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'one-writer';
  const src = readFileSync(path.join(V2_ROOT, 'src', 'routes', 'Settings.svelte'), 'utf8');

  ok(!/\bfunction\s+commitSettings\b/.test(src),
    'routes/Settings.svelte no longer declares its own batch writer', S);
  // The needle is BUILT rather than written, so this assertion does not itself
  // put the marker it forbids into the tree for the next repo-wide grep.
  const MARKER = 'TO' + 'DO(settings)';
  ok(!src.includes(MARKER),
    'and the marker that asked for the fold is gone with it', S);
  ok(!/\bfunction\s+setIn\s*\(/.test(src),
    'the duplicated dotted-path setter is gone', S);
  ok(!/const\s+FORBIDDEN_KEYS\s*=/.test(src),
    'and so is the duplicated forbidden-key list', S);
  ok(/saveSettings\(/.test(src),
    'the page calls the shared writer instead', S);
  ok(/import\s*\{[^}]*\bsaveSettings\b[^}]*\}\s*from\s*'\.\.\/lib\/settings\.svelte\.js'/s.test(src),
    '...imported from the settings module, not redefined', S);

  // The two raw-message toasts named in the error-copy sweep.
  ok(!/Price book didn't save — \$\{e\.message\}/.test(src),
    'the price-book save no longer pastes a raw exception into a toast', S);
  ok(/actionFailed\('save the price book', e\)/.test(src),
    '...it speaks the one error voice', S);
  ok(/actionFailed\('reset the price book', e\)/.test(src),
    'and so does the reset', S);

  // The starter kit, and the guard that makes it safe on a live book.
  ok(/kitBlockers\(/.test(src), 'the trade panel asks kitBlockers() before offering a kit', S);
  ok(/unpricedServices\(/.test(src), '...lists the services that need a price', S);
  ok(/kitApplyPlan\(/.test(src), '...and writes exactly the plan the kit module builds', S);
  ok(/inputmode="decimal"/.test(src), 'the per-service price box is a decimal keypad on a phone', S);

  const panel = readFileSync(path.join(V2_ROOT, 'src', 'lib', 'SupportAccessPanel.svelte'), 'utf8');
  ok(/configureSupportTransport\(\{\s*endpoint:\s*fnUrl\('support'\)/.test(panel),
    'the support panel takes its endpoint from env.js fnUrl, never a literal', S);
  ok(/consentCopy\(/.test(panel) && /grantState\(/.test(panel) && /bannerFor\(/.test(panel),
    '...and renders the module\'s own copy rather than writing its own', S);

  // THE ONLY-IMPORTER RULE. supportAccess.svelte.js stays loadable in plain
  // node, which is what lets support.test.mjs compare it to functions/support.js.
  const importers = [];
  const scanDirs = [path.join(V2_ROOT, 'src')];
  const { readdirSync, statSync } = await import('node:fs');
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules') continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (!/\.(js|svelte)$/.test(name)) continue;
      if (full.endsWith(path.join('lib', 'supportAccess.svelte.js'))) continue;
      const text = readFileSync(full, 'utf8');
      if (/from\s*['"][^'"]*supportAccess\.svelte\.js['"]/.test(text)) {
        importers.push(path.relative(REPO, full).split(path.sep).join('/'));
      }
    }
  };
  for (const d of scanDirs) walk(d);
  eq(importers, ['app/src/lib/SupportAccessPanel.svelte'],
    'SupportAccessPanel is the ONLY importer of supportAccess.svelte.js', S);
}

// ═══════════════════════════════════════════════════════════════════════════
// §7 — the tenant id the meter is keyed on, mirrored from the server.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'meter-id';
  const server = readFileSync(path.join(REPO, 'reference', 'cwc-functions', 'tenant.js'), 'utf8');
  const client = readFileSync(path.join(V2_ROOT, 'src', 'lib', 'settings.svelte.js'), 'utf8');

  const serverId = server.match(/const LEGACY_TENANT_ID = "([^"]+)"/)?.[1] || null;
  const clientId = client.match(/const LEGACY_TENANT_ID = '([^']+)'/)?.[1] || null;
  ok(serverId !== null, 'reference/cwc-functions/tenant.js still compiles a legacy tenant id', S);
  eq(clientId, serverId, 'the client mirror of the legacy tenant id matches the server', S);

  const serverRe = server.match(/const TENANT_ID_RE = (\/[^\n]+\/);/)?.[1] || null;
  ok(serverRe !== null, 'reference/cwc-functions/tenant.js still compiles a tenant-id shape', S);
  ok(client.includes(serverRe.slice(1, -1)),
    'and the client uses the SAME shape — a looser one would read another tenant\'s meter', S);

  // The meter's own paths, so a rename on the server fails here rather than
  // rendering "not measured" forever on the settings screen.
  const metering = readFileSync(path.join(REPO, 'reference', 'cwc-functions', 'metering.js'), 'utf8');
  ok(/monthDocPath\(tenantId, monthKey\) \{ return `usage\/\$\{tenantId\}\/months\/\$\{monthKey\}`; \}/.test(metering),
    'the month document is still usage/{tenantId}/months/{YYYY-MM}', S);
  const route = readFileSync(path.join(V2_ROOT, 'src', 'routes', 'Settings.svelte'), 'utf8');
  ok(/doc\(db, 'usage', tenant, 'months', usageMonth\)/.test(route),
    '...and the settings screen reads exactly that path', S);
  ok(/not measured/.test(route),
    'a meter it cannot read says "not measured", never 0', S);
}

// ═══════════════════════════════════════════════════════════════════════════
// §1–§6 — the writer itself. Needs the store, so it needs vite.
// ═══════════════════════════════════════════════════════════════════════════
async function writerSuite() {
  installMinimalGlobals();
  const server = await createServer({
    root: V2_ROOT,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: [firebaseStub, svelte()]
  });

  try {
    const settings = await server.ssrLoadModule('/src/lib/settings.svelte.js');
    const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
    const store = storeMod.store;

    // A workspace the owner is signed into, with a loaded (empty) document.
    // patchData refuses without `store.raw`, and requireOwner() refuses
    // without an admin/owner viewer — both of which are the point.
    const reset = () => {
      store.settings = {};
      store.raw = { settings: {} };
      store.currentUser = { uid: 'u1', role: 'owner', email: 'owner@test.ca', displayName: 'Test Owner' };
      store.viewAsOverride = null;
    };
    reset();

    // ── §1. Two paths, one write, one audit row each ──────────────────────
    const S1 = 'batch';
    await settings.saveSettings([
      { path: 'tax.hstRate', value: 0.15 },
      { path: 'pay.defaultCleanerPct', value: 0.35 }
    ], { reason: 'season re-price' });

    eq(store.settings.tax?.hstRate, 0.15, 'the first path landed', S1);
    eq(store.settings.pay?.defaultCleanerPct, 0.35, 'the second path landed in the same write', S1);

    const log1 = store.settings.auditLog || [];
    eq(log1.length, 2, 'one audit row per path — not one per batch, not none', S1);
    eq(log1.map(e => e.path).sort(), ['pay.defaultCleanerPct', 'tax.hstRate'],
      'and each row names its own path', S1);
    ok(log1.every(e => e.reason === 'season re-price'),
      'the call-level reason reaches every row that has none of its own', S1);
    ok(log1.every(e => e.by === 'Test Owner'), 'every row is attributed to the viewer', S1);
    ok(log1.every(e => typeof e.at === 'string' && e.at.length > 0), '...and stamped', S1);
    eq(log1.find(e => e.path === 'tax.hstRate').from, 0.13,
      'the `from` side is the EFFECTIVE value, so the log answers "what was it running on"', S1);
    eq(log1.find(e => e.path === 'tax.hstRate').to, 0.15, '...and `to` is what was stored', S1);
    eq(log1[0].at, log1[1].at, 'both rows carry the same timestamp — it was one write', S1);

    // ── §2. Manifest paths validate; structural paths pass through ────────
    const S2 = 'validation';
    reset();
    const e1 = await throws(
      () => settings.saveSettings([{ path: 'tax.hstRate', value: 3 }]),
      'a rate outside its manifest range is refused', S2
    );
    ok(/between/i.test(String(e1?.message || '')),
      '...with the same plain-English range sentence a single save gives', S2);
    eq(store.settings.tax?.hstRate, undefined, 'and nothing was written', S2);

    reset();
    await settings.saveSettings([
      { path: 'pricing.catalog.wc-int.rate', value: 9 },
      { path: 'pricing.catalog.wc-int.label', value: 'Inside glass' },
      { path: 'pricing.order', value: ['wc-int', 'wc-ext'], audit: false }
    ]);
    eq(store.settings.pricing?.catalog?.['wc-int']?.rate, 9,
      'a collection-expanded manifest path validates and lands', S2);
    eq(store.settings.pricing?.catalog?.['wc-int']?.label, 'Inside glass',
      'a STRUCTURAL price-book key has no manifest entry and still lands', S2);
    eq(store.settings.pricing?.order, ['wc-int', 'wc-ext'],
      'and so does the order array', S2);

    // ── §3. audit:false writes without logging ────────────────────────────
    const S3 = 'audit-opt-out';
    const log3 = store.settings.auditLog || [];
    eq(log3.length, 2, 'the two logged writes are logged', S3);
    ok(!log3.some(e => e.path === 'pricing.order'),
      'and the order rewrite is NOT logged — logging a move that did not happen ' +
      'is a false entry in the record the owner reads', S3);

    // ── §4. A bad path aborts the whole batch ─────────────────────────────
    const S4 = 'all-or-nothing';
    reset();
    await throws(
      () => settings.saveSettings([
        { path: 'tax.hstRate', value: 0.14 },
        { path: 'pay.defaultCleanerPct', value: 0.31 },
        { path: 'thresholds.staleLeadDays', value: -4 }
      ]),
      'a batch with one bad value throws', S4
    );
    eq(store.settings.tax?.hstRate, undefined,
      'and the GOOD paths in front of it were not written either', S4);
    eq(store.settings.pay?.defaultCleanerPct, undefined, '...neither of them', S4);
    eq(store.settings.auditLog, undefined, 'and nothing was logged', S4);

    // ── §5. The gates ─────────────────────────────────────────────────────
    const S5 = 'gates';
    reset();
    await throws(
      () => settings.saveSettings([{ path: 'pricing.catalog.__proto__.rate', value: 1 }]),
      'a prototype-walking path is refused', S5
    );
    eq(store.settings.pricing, undefined, 'and writes nothing', S5);

    reset();
    store.currentUser = { uid: 'u2', role: 'cleaner', email: 'crew@test.ca', displayName: 'Crew' };
    await throws(
      () => settings.saveSettings([{ path: 'tax.hstRate', value: 0.14 }]),
      'a crew member cannot change a setting', S5
    );
    eq(store.settings.tax?.hstRate, undefined, '...and nothing moved', S5);

    reset();
    store.viewAsOverride = 'duk';
    await throws(
      () => settings.saveSettings([{ path: 'pay.defaultCleanerPct', value: 0.9 }]),
      'an owner IMPERSONATING a crew member cannot move a pay rate either', S5
    );
    reset();

    // saveSetting and resetSetting are the same writer.
    const S1b = 'single';
    const stored = await settings.saveSetting('tax.hstRate', 0.14);
    eq(stored, 0.14, 'saveSetting returns the coerced value it stored', S1b);
    eq(store.settings.tax.hstRate, 0.14, '...and it is in the map', S1b);
    eq((store.settings.auditLog || []).length, 1, 'one path, one audit row', S1b);

    await throws(
      () => settings.saveSetting('tax.hstRate', null),
      'saveSetting refuses a null — an emptied box is mid-edit, not a reset', S1b
    );
    eq(store.settings.tax.hstRate, 0.14, '...and the value the owner was editing is untouched', S1b);

    const back = await settings.resetSetting('tax.hstRate');
    eq(back, 0.13, 'resetSetting returns the compiled default now in force', S1b);
    eq(store.settings.tax.hstRate, null,
      'and clears with an explicit null — a merge write cannot delete by omission', S1b);
    eq((store.settings.auditLog || [])[0].reason, 'reset to default',
      'the reset says so in the log', S1b);

    // ── §6. forwardInbound — the shape the server reads ───────────────────
    const S6 = 'forward-inbound';
    reset();
    const spec = settings.manifestFor('forwardInbound');
    ok(!!spec, 'forwardInbound is a real manifest row, not a hidden key', S6);
    eq(spec.kind, 'toggle', 'it is a toggle', S6);
    eq(spec.default, true, 'and it defaults ON, so an untouched workspace behaves as it does today', S6);
    eq(spec.group, 'comms', 'it lives in its own Texts group', S6);
    ok(/reply/i.test(spec.help) && /Comms/.test(spec.help),
      'and its copy promises the reply still lands in Comms either way', S6);

    eq(settings.forwardInbound(), true, 'with nothing saved, forwarding is on', S6);
    await settings.saveSetting('forwardInbound', false);
    eq(store.settings.forwardInbound, false,
      'the value is written at the TOP level of settings — the shape twilioInbound destructures', S6);
    eq(settings.forwardInbound(), false, 'and the resolver reads it', S6);
    await settings.saveSetting('forwardInbound', true);
    eq(settings.forwardInbound(), true, 'and back on again', S6);

    // The server's rule, spelled out: anything but an explicit false is ON.
    const index = readFileSync(path.join(REPO, 'reference', 'cwc-functions', 'index.js'), 'utf8');
    ok(/s\.forwardInbound\s*!==\s*false/.test(index),
      'reference/cwc-functions/index.js reads settings.forwardInbound with the "anything but false is on" rule', S6);

    // ── §7 runtime half. usageTenantId on the house build. ────────────────
    const S7 = 'meter-id';
    reset();
    eq(settings.usageTenantId(), 't_cwc0000000',
      'with no marker on the house build, the meter id is the legacy one', S7);
    store.settings = { tenant: { id: 'not-a-tenant-id' } };
    eq(settings.usageTenantId(), 't_cwc0000000',
      'a malformed marker is ignored rather than guessed at', S7);
    store.settings = { tenant: { id: 't_abc234567x' } };
    eq(settings.usageTenantId(), 't_abc234567x', 'a minted marker wins', S7);
    reset();
  } finally {
    await server.close();
  }
}

await writerSuite();

console.log('');
console.log('settings — ' + [...sections].sort().join(', '));
if (failures.length) {
  console.log('');
  for (const f of failures) console.log('  ✗ ' + f);
  console.log('');
  console.log(`FAILED — ${pass} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`PASSED — ${pass} assertions`);
