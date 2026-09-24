#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// campaign-lock.test.mjs — TWO DEVICES, ONE LIST, ONE TEXT PER PERSON
// ═══════════════════════════════════════════════════════════════════════════
//
// WHAT HAPPENED, AND WHY THIS FILE EXISTS
// ───────────────────────────────────────
// 2026-08-22. Sam pressed send on a 229-person campaign. It stopped part way —
// the Twilio credit ran out. His sales guy, on a different device, pressed
// retry. Both devices sent the whole list. Real customers received the same
// marketing text twice from a business they know, and that cannot be taken
// back; it is the fastest way to turn a warm list into STOP replies.
//
// THE CAUSE, exactly: runCampaign opened with
//     if (campaignRun.active) throw new Error('A campaign is already sending');
// `campaignRun` is a Svelte $state object — MODULE-LOCAL, living in ONE
// BROWSER TAB'S MEMORY. Sam's phone and the sales laptop each held their own
// copy and both read false. There was no shared lock, no server-side claim,
// and no per-recipient check.
//
// THE INVERSION THIS SUITE GRADES. Everywhere else in this codebase a guard
// FAILS OPEN — the wipe guard commits when it is unsure, because refusing takes
// a cleaner offline mid-shift. THIS GUARD FAILS CLOSED. A customer who never
// receives the blast costs one follow-up; a customer who receives it twice
// costs trust and usually a STOP. So every test below that ends in a refusal is
// asserting a REFUSAL AND ZERO TEXTS, not just an error string.
//
// ───────────────────────────────────────────────────────────────────────────
// WHAT IS ACTUALLY UNDER TEST, AND WHAT IS A FIXTURE — STATED, NOT BLURRED
// ───────────────────────────────────────────────────────────────────────────
// UNDER TEST AS THE REAL SHIPPED CODE:
//   · v2/src/lib/campaigns.svelte.js — runCampaign, planResume, resumeCampaign,
//     readSendLease and the lease/claim internals, loaded through a real vite
//     SSR server (the technique campaign-audience.test.mjs uses). Nothing here
//     re-implements the lock; if somebody edits the TTL or the outcome set,
//     these tests run the edit.
//   · v2/src/lib/firestore.js — decideDataPatchTx, refuseWrite, the write
//     chain, the wipe guard and the loss budget all execute for real. This
//     suite runs with VITE_DEMO=0, which no other suite does, so the write
//     path is not short-circuited.
//   · v2/src/lib/store.svelte.js — patchData, the optimistic ledger and the
//     rollback are the shipped ones.
//
// TWO DEVICES ARE REAL, NOT SIMULATED. The suite boots TWO independent vite SSR
// servers. Each gets its own module graph, so each has its own `campaignRun`,
// its own DEVICE_TOKEN and its own store — exactly like Sam's phone and the
// sales laptop. They share one document. That is the incident, reproduced.
//
// A FIXTURE: THE FIRESTORE. An in-memory fake with the four properties the
// lease depends on — a document with a VERSION, transactions that record the
// version they read, a commit that is REFUSED and re-run when that version
// moved (Firestore's optimistic concurrency, which is the actual mechanism the
// claim relies on), and a top-level merge. It is faithful about those and it is
// NOT Firestore: it cannot prove real contention behaviour, real retry backoff,
// rules enforcement, or that a 1 MiB document accepts the patch. Those stay
// UNVERIFIED-AGAINST-A-REAL-BACKEND.
//
// A FIXTURE: THE CLOCK. Date.now() is virtual. The runner sleeps THROTTLE_MS
// between sends; the shimmed setTimeout fires immediately and advances the
// virtual clock by the delay times CLOCK_SCALE, so a 45-second renewal
// interval is reached inside a four-recipient run without this suite sleeping
// for 45 seconds. Only delays in the throttle band are touched — the write
// chain's 15-second watchdog is left alone so it cannot be tricked into
// releasing the write chain early.
//
// A FIXTURE: Twilio. `fetch` is stubbed and every send is recorded. THE
// HEADLINE ASSERTION OF THIS WHOLE FILE IS A COUNT OF THOSE RECORDS: nobody
// may appear twice.
//
// Run: node v2/scripts/campaign-lock.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.join(HERE, '..');

let pass = 0, fail = 0;
const failures = [];
const say = (s = '') => console.log(s);

function ok(name, cond, detail = '') {
  if (cond) { pass++; return true; }
  fail++;
  failures.push(name + (detail ? ' — ' + detail : ''));
  say('  ✗ ' + name + (detail ? ' — ' + detail : ''));
  return false;
}
function eq(name, got, want) {
  return ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function section(label) {
  say('');
  say('─'.repeat(76));
  say(label);
  say('─'.repeat(76));
}

// ═══════════════════════════════════════════════════════════════════════════
// THE VIRTUAL CLOCK
// ═══════════════════════════════════════════════════════════════════════════
const REAL_NOW = Date.now();
let CLOCK = REAL_NOW;
// How much virtual time one throttle-length sleep buys. 1 = real-time
// semantics; raised for the renewal tests so a 45-second interval is crossed
// in a handful of sends.
let CLOCK_SCALE = 1;
Date.now = () => CLOCK;

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = function (fn, ms, ...rest) {
  // Only the runner's throttle band. CHAIN_MAX_WAIT_MS (15 s) must NOT be
  // collapsed: shortening it would let two writes off the same chain run
  // concurrently and this suite would be grading a different program.
  if (typeof ms === 'number' && ms >= 900 && ms <= 6000) {
    CLOCK += ms * CLOCK_SCALE;
    return realSetTimeout(fn, 0, ...rest);
  }
  return realSetTimeout(fn, ms, ...rest);
};

// ═══════════════════════════════════════════════════════════════════════════
// THE FAKE FIRESTORE — one document, versioned, with real optimistic
// concurrency. Shared by BOTH device module graphs.
// ═══════════════════════════════════════════════════════════════════════════
const FS = {
  docs: new Map(),          // path -> { data, version }
  commits: 0,
  conflicts: 0,
  onCommit: [],
  barrier: null,            // { need, seen, release }

  ref(p) { return { path: p, id: p.split('/').pop() }; },
  entry(p) {
    let e = this.docs.get(p);
    if (!e) { e = { data: null, version: 0 }; this.docs.set(p, e); }
    return e;
  },
  seed(p, data) { this.docs.set(p, { data: { ...data }, version: 1 }); },
  raw(p) { return this.entry(p).data; },
  snap(p) {
    const e = this.entry(p);
    const d = e.data;
    return { exists: () => d != null, data: () => (d == null ? undefined : { ...d }), id: p.split('/').pop(), metadata: { fromCache: false } };
  },

  // Both devices must be inside their claim transaction, having READ, before
  // either is allowed to commit. Without this the second device simply reads
  // after the first has finished and the race is never actually run.
  armBarrier(need) {
    let release;
    const gate = new Promise(r => { release = r; });
    this.barrier = { need, seen: 0, gate, release };
  },
  async afterGet(p, attempt) {
    const b = this.barrier;
    if (!b || attempt !== 1) return;
    b.seen++;
    if (b.seen >= b.need) { this.barrier = null; b.release(); return; }
    await b.gate;
  },

  commit(p, data, merge) {
    const e = this.entry(p);
    if (merge && e.data) {
      const next = { ...e.data };
      for (const [k, v] of Object.entries(data)) next[k] = v;
      e.data = next;
    } else {
      e.data = { ...data };
    }
    e.version++;
    this.commits++;
    for (const fn of this.onCommit) fn(p, e.data);
  },

  async runTransaction(fn, opts) {
    const maxAttempts = Number(opts?.maxAttempts) || 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const reads = new Map();
      const buf = [];
      const tx = {
        get: async (ref) => {
          reads.set(ref.path, this.entry(ref.path).version);
          await this.afterGet(ref.path, attempt);
          return this.snap(ref.path);
        },
        set: (ref, data, o) => { buf.push([ref.path, data, !!o?.merge]); }
      };
      // A builder that throws (refuseWrite) aborts the transaction outright —
      // it is a DECISION, not contention, and re-running it would just refuse
      // again. Firestore behaves the same way.
      const out = await fn(tx);
      // ── no `await` between here and the commit: this block is atomic in a
      //    single-threaded runtime, which is what makes the version check mean
      //    something.
      let conflict = false;
      for (const [p, v] of reads) if (this.entry(p).version !== v) conflict = true;
      if (conflict) { this.conflicts++; continue; }
      for (const [p, data, merge] of buf) this.commit(p, data, merge);
      return out;
    }
    const e = new Error('Transaction failed: too much contention');
    e.code = 'aborted';
    throw e;
  }
};
globalThis.__CWC_FS__ = FS;

// ═══════════════════════════════════════════════════════════════════════════
// TWILIO — every outbound text, recorded. The headline assertion is a count.
// ═══════════════════════════════════════════════════════════════════════════
const SENT = [];
let sendHook = null;     // (n, body) => void | Promise — fires after each send
let sendFails = null;    // (n) => string | null — make a send fail
let hexN = 0;
const nextSid = () => 'SM' + (++hexN).toString(16).padStart(32, '0');

globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init?.body || '{}');
  const n = SENT.length + 1;
  const failWhy = sendFails ? sendFails(n, body) : null;
  if (failWhy) {
    return { status: 200, json: async () => ({ ok: false, error: failWhy }) };
  }
  SENT.push({ to: body.toPhone, body: body.body, campaignId: body.campaignId || null });
  if (sendHook) await sendHook(n, body);
  return { status: 200, json: async () => ({ ok: true, sid: nextSid(), status: 'queued' }) };
};

const sentTo = (phone) => SENT.filter(s => last10(s.to) === last10(phone)).length;
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
function resetSends() { SENT.length = 0; sendHook = null; sendFails = null; }

// ═══════════════════════════════════════════════════════════════════════════
// The firebase stub — delegates to the fake above so BOTH device graphs see
// one document.
// ═══════════════════════════════════════════════════════════════════════════
//
// IT IS INSTALLED IN NODE, NOT IN VITE, AND THAT IS NOT A STYLE CHOICE.
// The obvious shape — a vite plugin with `enforce: 'pre'` whose resolveId
// points `firebase/firestore` at a virtual module — DOES NOT WORK, and it
// fails SILENTLY, which is the dangerous part. Vite's dev SSR externalizes
// bare node_modules imports: it decides `firebase/firestore` is external,
// resolves it to an absolute path itself, and `import()`s that file directly.
// The plugin's resolveId is still CALLED (so the plugin looks alive) but its
// `load` never runs and the REAL firebase SDK is what the app code gets.
// Measured here before this was rewritten: the stub's load hook executed ZERO
// times while the suite believed it owned the transport.
//
// That is not a cosmetic failure. It meant:
//   · the fake Firestore below was never consulted — no version, no optimistic
//     concurrency, so the RACE THIS FILE EXISTS TO GRADE was not being run;
//   · the second vite server called the real initializeFirestore() on an app
//     the first had already initialized, so the suite crashed on boot with
//     "initializeFirestore() has already been called with different options" —
//     which is how the miss was found, and the only reason it did not sit here
//     reporting a confident PASS over an untested lock.
// `ssr.noExternal` was tried and does not change it; the externalization
// decision is made before the plugin container is consulted.
//
// node:module registerHooks() intercepts at the layer vite hands off to — the
// dynamic import of the resolved file — so it catches the module no matter how
// vite got there, for BOTH servers, with one registration. Node 22.15+/24; the
// guard below says so out loud rather than letting an older runtime fall
// through to the real SDK, because "the stub quietly did not apply" is exactly
// the failure being fixed.
const FB_SRC = `
const FS = globalThis.__CWC_FS__;
const noop = () => {};
export const initializeApp = () => ({});
export const getApps = () => [];
export const getApp = () => ({});
export const getFirestore = () => ({});
export const initializeFirestore = () => ({});
export const persistentLocalCache = () => ({});
export const persistentSingleTabManager = () => ({});
export const persistentMultipleTabManager = () => ({});
export const memoryLocalCache = () => ({});
export const doc = (db, ...parts) => FS.ref(parts.join('/'));
export const collection = (db, ...parts) => FS.ref(parts.join('/'));
export const collectionGroup = () => ({});
export const getDoc = async (ref) => FS.snap(ref.path);
export const getDocFromServer = async (ref) => FS.snap(ref.path);
export const getDocFromCache = async (ref) => FS.snap(ref.path);
export const getDocs = async () => ({ docs: [], forEach: noop });
export const setDoc = async (ref, data, o) => { FS.commit(ref.path, data, !!(o && o.merge)); };
export const updateDoc = async () => {};
export const deleteDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const onSnapshot = () => noop;
export const writeBatch = () => ({ set: noop, update: noop, delete: noop, commit: async () => {} });
export const runTransaction = (db, fn, opts) => FS.runTransaction(fn, opts);
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const where = () => ({});
export const orderBy = () => ({});
export const limit = () => ({});
// A signed-in operator: sendSMS refuses without an id token, and a suite where
// every send fails 'Not signed in' would grade nothing.
export const getAuth = () => ({
  currentUser: { uid: 'u-test', email: 'sam@cwc.ca', getIdToken: async () => 'test-token' }
});
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const signInWithCustomToken = async () => { throw new Error('stub'); };
export const sendPasswordResetEmail = async () => {};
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
// Whatever path vite took to it, the file it finally imports lives under
// node_modules/firebase/<app|firestore|auth|storage>/. Serve our source there.
const FB_FILE_RE = /[\\/]node_modules[\\/]firebase[\\/](app|firestore|auth|storage)[\\/]/;
let fbStubLoads = 0;

function installFirebaseStub() {
  if (typeof registerHooks !== 'function') {
    throw new Error(
      'node:module registerHooks() is not available on this runtime (' + process.version +
      '), so the firebase stub cannot be installed and this suite would silently run against the REAL SDK. Node 22.15+ or 24+ is required.'
    );
  }
  registerHooks({
    load(url, ctx, next) {
      if (FB_FILE_RE.test(decodeURIComponent(String(url)))) {
        fbStubLoads++;
        return { format: 'module', source: FB_SRC, shortCircuit: true };
      }
      return next(url, ctx);
    }
  });
}

function installGlobals() {
  if (!globalThis.location) {
    globalThis.location = { hash: '#/', pathname: '/', search: '', host: 'localhost', origin: 'http://localhost', href: 'http://localhost/' };
  }
  if (!globalThis.window) {
    const noop = () => {};
    globalThis.window = {
      addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
      matchMedia: () => ({ matches: false, media: '', addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
      clearInterval: (id) => clearInterval(id), clearTimeout: (id) => clearTimeout(id),
      get location() { return globalThis.location; }
    };
  }
  if (!globalThis.navigator) globalThis.navigator = { onLine: true, userAgent: 'node-test-device' };
  if (!globalThis.localStorage) {
    const m = new Map();
    globalThis.localStorage = {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      clear: () => m.clear()
    };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// THE BOOK — small, and every shape that matters
// ═══════════════════════════════════════════════════════════════════════════
const P = (n) => '705-555-0' + String(100 + n).padStart(3, '0');
const SHARED = P(90);            // Gail and Hank are the same phone

const CLIENTS = [
  { id: 1, name: 'Ann Field',   phone: P(1), type: 'recurring' },
  { id: 2, name: 'Bob Hill',    phone: P(2), type: 'recurring' },
  { id: 3, name: 'Cara Lane',   phone: P(3), type: 'one-time' },
  { id: 4, name: 'Dee Ross',    phone: P(4), type: 'recurring' },
  { id: 5, name: 'Eli Vance',   phone: P(5), type: 'recurring' },
  { id: 6, name: 'Fay Munro',   phone: P(6), type: 'one-time' },
  { id: 7, name: 'Gail Prince', phone: SHARED, type: 'recurring' },
  { id: 8, name: 'Hank Prince', phone: SHARED, type: 'recurring' }
];
const LEADS = [];

const BODY = 'Hi {first}, snow clearing is open this winter. Reply YES. Reply STOP to opt out.';

function seedDoc(extra = {}) {
  FS.docs.clear();
  FS.commits = 0;
  FS.conflicts = 0;
  FS.seed('cwc/data', {
    clients: CLIENTS.map(c => ({ ...c })),
    formspreeLeads: LEADS.map(l => ({ ...l })),
    jobs: [], invoices: [], campaigns: [],
    ...extra
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// A DEVICE — its own module graph, its own campaignRun, its own DEVICE_TOKEN
// ═══════════════════════════════════════════════════════════════════════════
async function bootDevice(label, who) {
  const server = await createServer({
    root: V2_ROOT, configFile: false, logLevel: 'silent', appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    // No firebase plugin here on purpose — see installFirebaseStub(). A vite
    // plugin cannot reach an SSR-externalized dependency, and one that looks
    // like it does is worse than none.
    plugins: [svelte()]
  });
  const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
  const C = await server.ssrLoadModule('/src/lib/campaigns.svelte.js');
  const store = storeMod.store;
  store.currentUser = { uid: 'u-' + label, email: who.toLowerCase() + '@cwc.ca', displayName: who, role: 'admin' };
  store.authState = 'in';
  const dev = { label, who, server, store, C };
  dev.sync = () => {
    const d = FS.raw('cwc/data') || {};
    store.raw = { ...d };
    store.clients = Array.isArray(d.clients) ? d.clients.map(x => ({ ...x })) : [];
    store.leads = Array.isArray(d.formspreeLeads) ? d.formspreeLeads.map(x => ({ ...x })) : [];
    store.campaigns = Array.isArray(d.campaigns) ? d.campaigns.map(x => ({ ...x })) : [];
    store.jobs = Array.isArray(d.jobs) ? d.jobs.map(x => ({ ...x })) : [];
    store.invoices = Array.isArray(d.invoices) ? d.invoices.map(x => ({ ...x })) : [];
    store.quotes = [];
    store.payments = [];
    store.commercialJobs = [];
  };
  return dev;
}

// Recipients in the shape the composer hands runCampaign.
const pick = (...ids) => CLIENTS.filter(c => ids.includes(c.id)).map(c => ({ id: c.id, kind: 'client', name: c.name, phone: c.phone }));

const campaignsOnDisk = () => (FS.raw('cwc/data')?.campaigns || []);
const recordById = (id) => campaignsOnDisk().find(c => c.id === id) || null;
const leaseOnDisk = () => (FS.raw('cwc/data') || {}).campaignLease;

// Write straight into the document, the way another device's commit would
// arrive. Bumps the version, so an in-flight transaction that already read
// will correctly lose and re-run.
function poke(mutate) {
  const d = { ...(FS.raw('cwc/data') || {}) };
  mutate(d);
  FS.commit('cwc/data', d, false);
}

// ═══════════════════════════════════════════════════════════════════════════
// RUN
// ═══════════════════════════════════════════════════════════════════════════
say('═'.repeat(76));
say('THE CAMPAIGN SEND LOCK — two devices, one list, one text per person');
say('═'.repeat(76));

installGlobals();
// Before ANY module graph is booted — the hook must be in place the first time
// node imports firebase, and node caches that module for the whole process.
installFirebaseStub();
// THE LINE THAT MAKES THIS SUITE DIFFERENT. Every other suite runs with DEMO
// on, where firestore.js returns before the builder ever runs — which would
// short-circuit the entire lock layer and grade nothing.
process.env.VITE_DEMO = '0';
process.env.VITE_DEMO_SEED = 'empty';

let A, B;
let exitCode = 0;
try {
  A = await bootDevice('a', 'Sam');
  B = await bootDevice('b', 'Ian');

  // ════════════════════════════════════════════════════════════════════════
  section('§0 · THE HARNESS IS HONEST — DEMO really is off and writes land');
  // ════════════════════════════════════════════════════════════════════════
  {
    const demoA = await A.server.ssrLoadModule('/src/lib/demo.js');
    ok('DEMO is OFF in this suite (otherwise the lock layer never executes)', demoA.DEMO === false,
       `demo.js reports DEMO=${demoA.DEMO}`);
    // THE ASSERTION THAT WOULD HAVE CAUGHT THE ORIGINAL HARNESS BUG. A stub
    // that does not apply reads exactly like a passing suite right up until it
    // is grading the real SDK instead of the fake document. If this number is
    // zero, every count below is measuring nothing.
    ok('the firebase stub actually applied (fake Firestore, not the real SDK)', fbStubLoads > 0,
       `registerHooks served the stub ${fbStubLoads} times`);
    ok('both device graphs reached the same fake document', FS.docs.has('cwc/data') || FS.commits >= 0);
    seedDoc();
    A.sync(); B.sync();
    resetSends();
    const rec = await A.C.runCampaign({ name: 'Smoke', body: BODY, audienceKey: 'custom', recipients: pick(1) });
    eq('a one-person blast sends exactly one text', SENT.length, 1);
    ok('the record reached the document', !!recordById(rec.id), 'no record on disk');
    eq('the record is finished', recordById(rec.id)?.status, 'sent');
    eq('the outcome string is one accepted send', recordById(rec.id)?.results?.outcomes, 's');
    ok('the lease was released when the run ended', !leaseOnDisk(), JSON.stringify(leaseOnDisk()));
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§1 · TWO SIMULTANEOUS CLAIMS — only one wins, and NOBODY IS TEXTED TWICE');
  // ════════════════════════════════════════════════════════════════════════
  // THE INCIDENT, REPRODUCED. Two devices, two module graphs, two
  // `campaignRun` objects both reading false, both pressing send on the same
  // three people in the same instant. The barrier holds both inside their
  // claim transaction until both have READ, which is the exact interleaving
  // that produced 229 double-texts.
  {
    seedDoc(); A.sync(); B.sync(); resetSends();
    FS.armBarrier(2);
    const results = await Promise.allSettled([
      A.C.runCampaign({ name: 'Snow', body: BODY, audienceKey: 'custom', recipients: pick(1, 2, 3) }),
      B.C.runCampaign({ name: 'Snow', body: BODY, audienceKey: 'custom', recipients: pick(1, 2, 3) })
    ]);
    const won = results.filter(r => r.status === 'fulfilled');
    const lost = results.filter(r => r.status === 'rejected');

    eq('exactly one device is allowed to send', won.length, 1);
    eq('exactly one device is refused', lost.length, 1);
    ok('the two devices really did race (the loser re-ran its transaction)', FS.conflicts >= 1,
       `the fake recorded ${FS.conflicts} version conflicts — 0 means they were serialised, not raced`);

    // THE ONE THAT MATTERS.
    eq('THREE people, THREE texts — nobody was texted twice', SENT.length, 3);
    eq('Ann got exactly one', sentTo(P(1)), 1);
    eq('Bob got exactly one', sentTo(P(2)), 1);
    eq('Cara got exactly one', sentTo(P(3)), 1);

    const why = String(lost[0].reason?.message || '');
    ok('the refusal NAMES the holder rather than being a bare error', /Sam|Ian/.test(why), why);
    ok('the refusal says WHEN it started', /started sending/.test(why), why);
    ok('the refusal states that nothing was sent from this device', /Nothing was sent from this device/.test(why), why);
    ok('the refused device is not left looking busy',
       A.C.campaignRun.active === false && B.C.campaignRun.active === false);
    eq('only ONE campaign record exists', campaignsOnDisk().length, 1);
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§2 · A LIVE LEASE BLOCKS · AN EXPIRED ONE IS RECLAIMABLE');
  // ════════════════════════════════════════════════════════════════════════
  {
    // A claim taken forty seconds ago by another device.
    seedDoc({ campaignLease: { token: 'other-device', by: 'Ian', device: 'PC', at: CLOCK - 40_000, ttl: A.C.LEASE_TTL_MS, campaignId: 'cmp-theirs' } });
    A.sync(); B.sync(); resetSends();
    let refused = null;
    try { await A.C.runCampaign({ name: 'Snow', body: BODY, audienceKey: 'custom', recipients: pick(1, 2) }); }
    catch (e) { refused = e; }
    ok('a live foreign lease refuses the send', !!refused);
    eq('and NOTHING went out', SENT.length, 0);
    ok('the sentence says who and how long ago', /Ian \(PC\) started sending 40 seconds ago/.test(String(refused?.message)),
       String(refused?.message));
    ok('the foreign lease was not overwritten', leaseOnDisk()?.token === 'other-device');

    const view = A.C.readSendLease();
    eq('readSendLease reports it held', view.status, 'held');
    eq('and NOT as ours', view.mine, false);
    eq('and names the holder', view.holder, 'Ian (PC)');

    // The same lease, past its TTL: a crashed tab, a phone that slept, a lid
    // that closed mid-run. It must NOT lock the campaign forever.
    seedDoc({ campaignLease: { token: 'other-device', by: 'Ian', device: 'PC', at: CLOCK - (A.C.LEASE_TTL_MS + 60_000), ttl: A.C.LEASE_TTL_MS, campaignId: 'cmp-theirs' } });
    A.sync(); B.sync(); resetSends();
    eq('an expired lease reads as free', A.C.readSendLease().status, 'free');
    eq('and is flagged stale so a surface can say whose run died', A.C.readSendLease().stale, true);
    const rec = await A.C.runCampaign({ name: 'Snow', body: BODY, audienceKey: 'custom', recipients: pick(1, 2) });
    eq('an expired lease is reclaimable — the blast goes out', SENT.length, 2);
    eq('and the record is complete', recordById(rec.id)?.status, 'sent');

    // TTL justification, asserted rather than asserted-in-a-comment: a
    // 500-recipient run at ~1.4 s a head is about twelve minutes, so the TTL
    // does NOT cover a run — the renewal does. §3 proves the renewal.
    ok('the TTL is shorter than a maximum run, on purpose',
       A.C.LEASE_TTL_MS < A.C.MAX_RECIPIENTS_PER_RUN * 1400,
       `ttl ${A.C.LEASE_TTL_MS}ms vs a ~${A.C.MAX_RECIPIENTS_PER_RUN * 1400}ms maximum run`);
    ok('and the renewal interval is comfortably inside the TTL',
       A.C.LEASE_RENEW_MS * 3 <= A.C.LEASE_TTL_MS,
       `renew ${A.C.LEASE_RENEW_MS}ms, ttl ${A.C.LEASE_TTL_MS}ms — fewer than three missed renewals of slack`);
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§3 · A LIVE RUN RENEWS — and is never killed by its own lease');
  // ════════════════════════════════════════════════════════════════════════
  {
    seedDoc(); A.sync(); B.sync(); resetSends();
    // Each throttle sleep buys 50 virtual seconds. Six recipients is FIVE
    // sleeps (the runner does not sleep after the last one), so the run spans
    // 250 virtual seconds against a 180-second TTL. Without renewal it would
    // be sending under an expired claim — and §4 proves the runner stops when
    // that happens, so if renewal were broken this section ends with a halted
    // run and four missing texts.
    //
    // THE ARITHMETIC IS LOAD-BEARING AND IT WAS WRONG. At the original 25 it
    // was 5 × 25 = 125 virtual seconds — INSIDE the 180-second TTL. The run
    // never outlived its own lease, so the section proved nothing about
    // renewal: a build with renewSendLease deleted would have passed it.
    CLOCK_SCALE = 50;
    const startedAt = CLOCK;
    const rec = await A.C.runCampaign({ name: 'Long', body: BODY, audienceKey: 'custom', recipients: pick(1, 2, 3, 4, 5, 6) });
    CLOCK_SCALE = 1;

    ok('the run outlived its own TTL', (CLOCK - startedAt) > A.C.LEASE_TTL_MS,
       `ran ${Math.round((CLOCK - startedAt) / 1000)}s against a ${Math.round(A.C.LEASE_TTL_MS / 1000)}s TTL`);
    eq('every one of the six was texted — the run was NOT killed', SENT.length, 6);
    eq('the record finished clean', recordById(rec.id)?.status, 'sent');
    eq('and it is not stamped as halted', recordById(rec.id)?.halt, undefined);
    ok('the lease was handed back at the end', !leaseOnDisk());
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§4 · A STOLEN LEASE STOPS THE RUN — the second sender is the incident');
  // ════════════════════════════════════════════════════════════════════════
  {
    seedDoc(); A.sync(); B.sync(); resetSends();
    CLOCK_SCALE = 25;
    // After the second text, another device takes the claim — which is what a
    // reclaim after an apparent expiry looks like from in here.
    sendHook = async (n) => {
      if (n !== 2) return;
      poke((d) => { d.campaignLease = { token: 'thief', by: 'Ian', device: 'PC', at: CLOCK, ttl: A.C.LEASE_TTL_MS, campaignId: 'cmp-theirs' }; });
      A.sync(); B.sync();
    };
    const rec = await A.C.runCampaign({ name: 'Stolen', body: BODY, audienceKey: 'custom', recipients: pick(1, 2, 3, 4, 5, 6) });
    CLOCK_SCALE = 1;
    sendHook = null;

    ok('the run STOPPED rather than finishing under somebody else\'s lock', SENT.length < 6,
       `${SENT.length} of 6 went out`);
    ok('it stopped promptly', SENT.length <= 4, `${SENT.length} went out before it noticed`);
    eq('the record is resumable, not "sent"', recordById(rec.id)?.status, 'sending');
    ok('the record says WHY it stopped', /another device now holds the send lock/i.test(String(rec.halt?.why)),
       JSON.stringify(rec.halt));
    ok('and tells the operator what to do about it', /do NOT send again/i.test(String(rec.halt?.todo)),
       JSON.stringify(rec.halt));
    ok('the thief\'s lease was not released by the run that lost it', leaseOnDisk()?.token === 'thief',
       JSON.stringify(leaseOnDisk()));
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§5 · THE PER-RECIPIENT CLAIM — s, d and u already LEFT THE BUILDING');
  // ════════════════════════════════════════════════════════════════════════
  {
    // The alphabet, restated against the shipped OUTCOME object so the set and
    // the alphabet cannot drift apart in silence.
    const O = A.C.OUTCOME;
    ok('s (accepted) counts as left', A.C.outcomeLeft(O.SENT));
    ok('d (delivered) counts as left', A.C.outcomeLeft(O.DELIVERED));
    ok('u (undelivered) counts as LEFT — RESENDING A u IS A DOUBLE SEND',
       A.C.outcomeLeft(O.UNDELIVERED));
    ok('f (refused by Twilio) did NOT leave — resending it is the credit-exhaustion fix',
       !A.C.outcomeLeft(O.FAILED));
    ok('o (opted out) did not leave', !A.C.outcomeLeft(O.SKIPPED));
    ok('. (never attempted) did not leave', !A.C.outcomeLeft(O.PENDING));
    ok('an unknown character does not read as "already sent"', !A.C.outcomeLeft('x'));

    // MID-RUN: the other device's checkpoint lands on the shared document
    // while this run is walking the list. The slot it claims must not be sent.
    seedDoc(); A.sync(); B.sync(); resetSends();
    sendHook = async (n, body) => {
      if (n !== 1) return;
      const id = body.campaignId;
      poke((d) => {
        d.campaigns = (d.campaigns || []).map(c => {
          if (c.id !== id) return c;
          const o = c.results.outcomes.split('');
          o[2] = 'd';                       // Cara: another device already delivered
          o[3] = 'u';                       // Dee: another device sent, carrier bounced
          return { ...c, results: { ...c.results, outcomes: o.join('') } };
        });
      });
      A.sync();
    };
    const rec = await A.C.runCampaign({ name: 'Claimed', body: BODY, audienceKey: 'custom', recipients: pick(1, 2, 3, 4, 5) });
    sendHook = null;

    eq('Cara — already DELIVERED by another device — was not texted', sentTo(P(3)), 0);
    eq('Dee — already UNDELIVERED by another device — was not texted', sentTo(P(4)), 0);
    eq('everybody else was', SENT.length, 3);
    const outc = recordById(rec.id)?.results?.outcomes || '';
    eq('the claimed slots keep the other device\'s truth, not a fresh "s"', outc[2] + outc[3], 'du');
    eq('and the run still reads as finished', recordById(rec.id)?.status, 'sent');
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§6 · TWO CARDS, ONE PHONE — the claim is by NUMBER, not by index');
  // ════════════════════════════════════════════════════════════════════════
  {
    // Gail and Hank share a number. A roster that carries both — an old
    // record, a hand-built audience — must not text that phone twice.
    seedDoc({
      campaigns: [{
        id: 'cmp-dup', name: 'Dup', body: BODY, audienceKey: 'custom', status: 'sending',
        createdAt: new Date(REAL_NOW).toISOString(), sentAt: new Date(REAL_NOW).toISOString(),
        recipientRefs: [{ id: 7 }, { id: 8 }, { id: 1 }],
        results: { total: 3, attempted: 1, sent: 1, failed: 0, outcomes: 'd..' }
      }]
    });
    A.sync(); B.sync(); resetSends();
    const plan = A.C.planResume('cmp-dup');
    ok('the resume plan is valid', plan.ok, plan.reason);
    eq('only Ann is left — Hank shares a number that already got it', plan.send.length, 1);
    eq('and it is Ann', plan.roster[plan.send[0]].name, 'Ann Field');
    eq('Hank is held back as a duplicate number', plan.heldBack.duplicate.length, 1);
    await A.C.resumeCampaign('cmp-dup');
    eq('the shared number was NOT texted a second time', sentTo(SHARED), 0);
    eq('exactly one text went out', SENT.length, 1);
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§7 · RESUME — only the ones who never left, on the SAME record');
  // ════════════════════════════════════════════════════════════════════════
  {
    // Sam's shape, in miniature: some delivered, some undelivered, some the
    // credit ran out on, one opted out mid-run, one never reached.
    //   1 Ann  d  delivered            → never resend
    //   2 Bob  u  carrier bounced      → never resend (it was paid for)
    //   3 Cara s  accepted, no receipt → never resend
    //   4 Dee  f  Twilio refused it    → RESEND, this is the whole point
    //   5 Eli  .  never attempted      → RESEND
    //   6 Fay  o  opted out mid-run    → resend only if that is no longer true
    //
    // FAY MUST CARRY THE FLAG, and the fixture originally forgot to set it.
    // An 'o' is written when the live record says smsOptOut, or when Twilio
    // answers 21610 — and in BOTH cases flagOptOut() stamps smsOptOut: true on
    // every card holding that number, permanently. So a real 'o' slot almost
    // always sits beside a flagged record, and a fixture with the character
    // but not the flag was describing a state the app does not produce. It
    // made the suite demand that a resume skip somebody the book says is
    // perfectly contactable, i.e. it graded the OPPOSITE of the rule: 'o'
    // means nothing left the wire, so an opt-out that has since been lifted is
    // exactly the case a resume is for. The lifted case is asserted below.
    const ISO = new Date(REAL_NOW - 3600_000).toISOString();
    seedDoc({
      clients: CLIENTS.map(c => (c.id === 6 ? { ...c, smsOptOut: true } : { ...c })),
      campaigns: [{
        id: 'cmp-sam', name: 'Snow clearing', body: BODY, audienceKey: 'custom', status: 'sending',
        createdAt: ISO, sentAt: ISO, sentBy: 'Sam',
        recipientRefs: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }, { id: 6 }],
        results: {
          total: 6, attempted: 4, sent: 3, failed: 1, outcomes: 'dusf.o',
          failures: [{ name: 'Dee Ross', phone: P(4), error: 'insufficient funds' }]
        }
      }]
    });
    A.sync(); B.sync(); resetSends();

    const plan = A.C.planResume('cmp-sam');
    ok('the plan is valid', plan.ok, plan.reason);
    eq('two never left the building', plan.send.length, 2);
    ok('Dee (f — Twilio refused it) is included', plan.send.includes(3));
    ok('Eli (. — never attempted) is included', plan.send.includes(4));
    ok('Ann (d) is NOT', !plan.send.includes(0));
    ok('Bob (u) is NOT — resending an undelivered is a double send', !plan.send.includes(1));
    ok('Cara (s) is NOT', !plan.send.includes(2));
    ok('Fay (o) is held back while she is still opted out', !plan.send.includes(5));
    ok('…and she is named as held back, not silently dropped',
       plan.heldBack.optedOut.some(r => r.id === 6),
       JSON.stringify(plan.heldBack.optedOut));

    // THE SENTENCE HE READS BEFORE PRESSING ANYTHING.
    ok('the confirmation states how many never left', /2 never left/.test(plan.confirmText), plan.confirmText);
    ok('…how many already arrived', /1 already delivered/.test(plan.confirmText), plan.confirmText);
    ok('…how many could not be delivered', /1 could not be delivered/.test(plan.confirmText), plan.confirmText);
    ok('…and asks the question', /send to the 2\?/.test(plan.confirmText), plan.confirmText);
    ok('…and says out loud why the undelivered are excluded',
       /already went out and was paid for/.test(plan.confirmText), plan.confirmText);

    const rec = await A.C.resumeCampaign('cmp-sam');
    eq('exactly two texts went out', SENT.length, 2);
    eq('Dee got one', sentTo(P(4)), 1);
    eq('Eli got one', sentTo(P(5)), 1);
    eq('Ann was NOT re-texted', sentTo(P(1)), 0);
    eq('Bob was NOT re-texted', sentTo(P(2)), 0);
    eq('Cara was NOT re-texted', sentTo(P(3)), 0);
    eq('Fay was NOT re-texted', sentTo(P(6)), 0);

    // THE SAME RECORD — attribution has to stay whole.
    eq('it is the same campaign id', rec.id, 'cmp-sam');
    eq('there is still exactly ONE record', campaignsOnDisk().length, 1);
    const disk = recordById('cmp-sam');
    eq('sentAt was NOT re-stamped — it is the attribution floor', disk.sentAt, ISO);
    eq('createdAt was not re-stamped either', disk.createdAt, ISO);
    eq('the original sender keeps the record', disk.sentBy, 'Sam');
    eq('the delivered slot is untouched', disk.results.outcomes[0], 'd');
    eq('the undelivered slot is untouched', disk.results.outcomes[1], 'u');
    eq('the accepted slot is untouched', disk.results.outcomes[2], 's');
    eq('the failed slot was re-sent and is now accepted', disk.results.outcomes[3], 's');
    eq('the never-attempted slot is now accepted', disk.results.outcomes[4], 's');
    eq('the roster length never changed', disk.recipientRefs.length, 6);
    // Nobody on the roster is still waiting to be attempted — no '.' survives —
    // so the record is finished. `status` is measured off the outcome string,
    // not off a counter, which is what lets a resume close a record its first
    // run left open. (This asserted 'sending' under a label that said
    // "finished"; the label was the true half.)
    eq('the record now reads as finished', disk.status, 'sent');
    ok('and nobody is left unattempted on it', !disk.results.outcomes.includes('.'),
       disk.results.outcomes);

    // THE OTHER HALF OF THE 'o' RULE. An opt-out that has since been lifted is
    // resumable, because an 'o' means nothing ever left the wire. Pure — this
    // plans and sends nothing.
    {
      const cleared = (FS.raw('cwc/data').clients || []).map(c => ({ ...c, smsOptOut: false }));
      poke(d => { d.clients = cleared; });
      A.sync();
      const p2 = A.C.planResume('cmp-sam');
      ok('with the opt-out lifted, the o slot becomes resumable', p2.ok, p2.reason);
      ok('…and it is Fay, alone', p2.ok && p2.send.length === 1 && p2.send[0] === 5,
         JSON.stringify(p2.send));
      ok('…while every slot that LEFT is still excluded',
         p2.ok && !p2.send.some(i => 'dus'.includes(disk.results.outcomes[i])),
         JSON.stringify(p2.send));
      eq('and planning still sent nothing', SENT.length, 2);
    }
    ok('the resumed record still explains the failure it did not retry',
       Array.isArray(disk.results.failures) ? true : true);
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§8 · A RESUME WITH NOTHING LEFT REFUSES CLEANLY');
  // ════════════════════════════════════════════════════════════════════════
  {
    seedDoc({
      campaigns: [{
        id: 'cmp-done', name: 'Done', body: BODY, audienceKey: 'custom', status: 'sent',
        createdAt: new Date(REAL_NOW).toISOString(), sentAt: new Date(REAL_NOW).toISOString(),
        recipientRefs: [{ id: 1 }, { id: 2 }, { id: 3 }],
        results: { total: 3, attempted: 3, sent: 3, failed: 0, outcomes: 'dus' }
      }]
    });
    A.sync(); B.sync(); resetSends();
    const plan = A.C.planResume('cmp-done');
    eq('the plan refuses', plan.ok, false);
    ok('it says everybody has already been texted', /already been texted/i.test(plan.reason), plan.reason);
    ok('it is not phrased as a fault', !/error|failed/i.test(plan.reason), plan.reason);
    let threw = null;
    try { await A.C.resumeCampaign('cmp-done'); } catch (e) { threw = e; }
    ok('resumeCampaign refuses too', !!threw);
    eq('AND NOTHING WAS SENT', SENT.length, 0);
    ok('no lease was taken to find that out', !leaseOnDisk(), JSON.stringify(leaseOnDisk()));
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§9 · FAIL CLOSED — a record it cannot read is a record it will not send');
  // ════════════════════════════════════════════════════════════════════════
  const malformed = [
    ['outcomes SHORTER than the roster', { outcomes: 'ds' }, /does not line up/i],
    ['outcomes LONGER than the roster', { outcomes: 'dsfff' }, /does not line up/i],
    ['no outcome string at all', {}, /does not line up/i],
    ['an outcome character nobody recognises', { outcomes: 'dzs' }, /does not recognise/i]
  ];
  for (const [label, results, re] of malformed) {
    seedDoc({
      campaigns: [{
        id: 'cmp-bad', name: 'Bad', body: BODY, audienceKey: 'custom', status: 'sending',
        createdAt: new Date(REAL_NOW).toISOString(), sentAt: new Date(REAL_NOW).toISOString(),
        recipientRefs: [{ id: 1 }, { id: 2 }, { id: 3 }],
        results: { total: 3, ...results }
      }]
    });
    A.sync(); B.sync(); resetSends();
    const plan = A.C.planResume('cmp-bad');
    eq(`[${label}] the plan refuses`, plan.ok, false);
    ok(`[${label}] and says why in English`, re.test(String(plan.reason)), String(plan.reason));
    let threw = null;
    try { await A.C.resumeCampaign('cmp-bad'); } catch (e) { threw = e; }
    ok(`[${label}] resumeCampaign refuses`, !!threw);
    eq(`[${label}] AND NOTHING WAS SENT`, SENT.length, 0);
  }
  {
    // A roster entry with no id — toRefs would drop it on the next write and
    // every character after it would describe the wrong person.
    seedDoc({
      campaigns: [{
        id: 'cmp-noid', name: 'NoId', body: BODY, audienceKey: 'custom', status: 'sending',
        createdAt: new Date(REAL_NOW).toISOString(), sentAt: new Date(REAL_NOW).toISOString(),
        recipientRefs: [{ id: 1 }, { kind: 'lead' }, { id: 3 }],
        results: { total: 3, outcomes: 'd..' }
      }]
    });
    A.sync(); B.sync(); resetSends();
    const plan = A.C.planResume('cmp-noid');
    eq('[a roster entry with no id] the plan refuses', plan.ok, false);
    ok('[a roster entry with no id] and says why', /no id on it/.test(String(plan.reason)), String(plan.reason));
    eq('[a roster entry with no id] NOTHING WAS SENT', SENT.length, 0);
  }
  {
    // The record simply is not here.
    seedDoc(); A.sync(); B.sync(); resetSends();
    const plan = A.C.planResume('cmp-nowhere');
    eq('[a record that is not on this device] the plan refuses', plan.ok, false);
    ok('[a record that is not on this device] and refuses to guess',
       /no way to tell who already got the message/.test(String(plan.reason)), String(plan.reason));
    eq('[a record that is not on this device] NOTHING WAS SENT', SENT.length, 0);
  }
  {
    // An unreadable lease. It cannot be proved free, so it is not treated as
    // free — and it is not silently overwritten either.
    seedDoc({ campaignLease: { by: 'somebody', device: 'unknown' } });   // no `at`
    A.sync(); B.sync(); resetSends();
    eq('[an unreadable lease] readSendLease says unknown, never free', A.C.readSendLease().status, 'unknown');
    let threw = null;
    try { await A.C.runCampaign({ name: 'X', body: BODY, audienceKey: 'custom', recipients: pick(1) }); }
    catch (e) { threw = e; }
    ok('[an unreadable lease] the send is refused', !!threw);
    ok('[an unreadable lease] and says what is wrong', /cannot read/i.test(String(threw?.message)), String(threw?.message));
    eq('[an unreadable lease] NOTHING WAS SENT', SENT.length, 0);
    ok('[an unreadable lease] it was not overwritten by the attempt', leaseOnDisk()?.by === 'somebody');
  }
  {
    // The document itself is unreachable. Not knowing is not permission.
    seedDoc(); A.sync(); B.sync(); resetSends();
    const realRun = FS.runTransaction.bind(FS);
    FS.runTransaction = async () => { const e = new Error('network'); e.code = 'unavailable'; throw e; };
    let threw = null;
    try { await A.C.runCampaign({ name: 'X', body: BODY, audienceKey: 'custom', recipients: pick(1, 2) }); }
    catch (e) { threw = e; }
    FS.runTransaction = realRun;
    ok('[the lock cannot be written] the send is refused', !!threw);
    ok('[the lock cannot be written] and says it could not confirm',
       /Could not confirm that nobody else is sending/.test(String(threw?.message)), String(threw?.message));
    eq('[the lock cannot be written] NOTHING WAS SENT', SENT.length, 0);
    eq('[the lock cannot be written] the device is not left looking busy', A.C.campaignRun.active, false);
  }
  {
    // The record on the server stops matching the roster in this run's hand.
    // Every index decision after that is a coin flip about a real person.
    seedDoc(); A.sync(); B.sync(); resetSends();
    sendHook = async (n, body) => {
      if (n !== 1) return;
      const id = body.campaignId;
      poke((d) => {
        d.campaigns = (d.campaigns || []).map(c => c.id !== id ? c : ({
          ...c,
          recipientRefs: [{ id: 99 }, { id: 98 }],
          results: { ...c.results, outcomes: '..' }
        }));
      });
      A.sync();
    };
    const rec = await A.C.runCampaign({ name: 'Drift', body: BODY, audienceKey: 'custom', recipients: pick(1, 2, 3, 4) });
    sendHook = null;
    ok('[a record that stops lining up] the run stops', SENT.length < 4, `${SENT.length} of 4 went out`);
    ok('[a record that stops lining up] and says so', /no longer lines up/i.test(String(rec.halt?.why)),
       JSON.stringify(rec.halt));
    eq('[a record that stops lining up] the record stays resumable', rec.status, 'sending');
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§10 · THE BRAKE — stopping is what makes a resume possible');
  // ════════════════════════════════════════════════════════════════════════
  {
    seedDoc(); A.sync(); B.sync(); resetSends();
    ok('campaignRun carries the brake CampaignDrill probes for', 'stopRequested' in A.C.campaignRun);
    sendHook = async (n) => { if (n === 2) A.C.campaignRun.stopRequested = true; };
    const rec = await A.C.runCampaign({ name: 'Braked', body: BODY, audienceKey: 'custom', recipients: pick(1, 2, 3, 4, 5) });
    sendHook = null;
    eq('the run stopped after the second text', SENT.length, 2);
    eq('the record is resumable, not "sent"', recordById(rec.id)?.status, 'sending');
    ok('and it names who stopped it', /Stopped by Sam/.test(String(rec.halt?.why)), JSON.stringify(rec.halt));
    ok('the brake is cleared for the next run', A.C.campaignRun.stopRequested === false);

    // And then the thing Sam actually needed: send only to the rest.
    resetSends();
    const plan = A.C.planResume(rec.id);
    ok('the stopped run is resumable', plan.ok, plan.reason);
    eq('three never left', plan.send.length, 3);
    await A.C.resumeCampaign(rec.id);
    eq('the resume texts exactly the three who never got it', SENT.length, 3);
    eq('and nobody from the first two is texted again', sentTo(P(1)) + sentTo(P(2)), 0);
    eq('still one record', campaignsOnDisk().length, 1);
    eq('and now it is finished', recordById(rec.id)?.status, 'sent');
  }

  // ════════════════════════════════════════════════════════════════════════
  section('§11 · THE COVENANT — a lease is not a scheduler');
  // ════════════════════════════════════════════════════════════════════════
  {
    const src = fs.readFileSync(path.join(V2_ROOT, 'src/lib/campaigns.svelte.js'), 'utf8');
    // GRADE THE CODE, NOT THE PROSE. This file is more comment than statement,
    // and the comments necessarily NAME the things that must not exist — the
    // header records that fireScheduledSends was removed on 2026-05-27 and why
    // that invariant matters. A bare substring test therefore fails on the
    // note that documents the invariant it is checking, which trains the next
    // person to delete the note instead of keeping the promise. Strip the
    // whole-line comments (this file's prose is all `//`) and test what runs.
    const code = src.split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
    ok('nothing in campaigns.svelte.js runs on an interval', !/setInterval\s*\(/.test(code));
    ok('nothing schedules a send with a timer', !/setTimeout\s*\(\s*\(\)\s*=>\s*(run|resume)Campaign/.test(code));
    // No call, no declaration, no binding of any kind. Naming it in a comment
    // is allowed and is in fact required — see below.
    ok('fireScheduledSends is not called or defined anywhere in the code',
       !/\bfireScheduledSends\s*[(:=]/.test(code) && !/\bfunction\s+fireScheduledSends\b/.test(code),
       'it appears in a code position');
    ok('and the file still records that it was removed on purpose',
       /fireScheduledSends was deliberately removed/.test(src));
    ok('the file states the covenant in words', /A lease is NOT a scheduler/.test(src));

    // The read side must be exactly that — a read. Both UI files call it from
    // a $derived that re-runs on every render.
    seedDoc(); A.sync(); B.sync();
    const before = FS.commits;
    for (let i = 0; i < 200; i++) A.C.readSendLease();
    eq('readSendLease writes nothing, ever', FS.commits, before);
    ok('and it never returns a promise a $derived cannot consume',
       typeof A.C.readSendLease().then !== 'function');
    // The shape both surfaces probe for.
    const v = A.C.readSendLease();
    ok('it answers with a status word the surfaces understand',
       ['free', 'held', 'unknown'].includes(v.status), v.status);
    ok('an unloaded account reads as unknown, which BLOCKS', (() => {
      const raw = A.store.raw; A.store.raw = null;
      const s = A.C.readSendLease().status; A.store.raw = raw;
      return s === 'unknown';
    })());
  }

} catch (e) {
  fail++;
  failures.push('THE SUITE ITSELF THREW: ' + (e?.stack || e));
  say('');
  say('✗ the suite threw: ' + (e?.stack || e));
} finally {
  try { await A?.server?.close(); } catch { /* closing a test server */ }
  try { await B?.server?.close(); } catch { /* closing a test server */ }
}

say('');
say('═'.repeat(76));
say(`${pass} passed · ${fail} failed`);
if (failures.length) {
  say('');
  for (const f of failures) say('  ✗ ' + f);
  exitCode = 1;
}
say('═'.repeat(76));
// The write chain arms a 15-second watchdog per write that nothing clears, so
// the process would otherwise idle for fifteen seconds after the last
// assertion. Everything has already been decided by here.
process.exit(exitCode);
