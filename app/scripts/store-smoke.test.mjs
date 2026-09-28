// The store, for real: every "create" button works, and signing out leaves
// nothing of the business behind.
//
//   node app/scripts/store-smoke.test.mjs
//
// The real store module, server-rendered with the Firebase SDK stubbed out,
// running a brand-new business on the in-memory backend (the same layer and
// write path Firestore uses).
//
//   CREATE. Each create* the app's buttons call, on an empty business. The
//   lead one threw a ReferenceError for weeks ("Couldn't create a lead") —
//   a refactor dropped a line — and no suite called it.
//
//   SIGN-OUT. stopSubscription() runs on every sign-out (App.svelte). It stops
//   the listeners and returns the store to a cold boot — so the next person to
//   sign in on this phone, maybe into another business, never sees the last
//   one's clients or money. A throw before its last line skips the reset; that
//   happened once (the share-token cache lost its .clear()).

import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}

const FB_STUB_ID = '\0crewdocket-signout:firebase-stub';
const FB_STUB_SRC = `
const noop = () => {};
export const initializeApp = () => ({ name: 'sign-out-test' });
export const initializeFirestore = () => ({ type: 'stub-db' });
export const getFirestore = () => ({ type: 'stub-db' });
export const persistentLocalCache = () => ({});
export const persistentSingleTabManager = () => ({});
export const persistentMultipleTabManager = () => ({});
export const doc = (...a) => ({ path: a.slice(1).join('/') });
export const collection = (...a) => ({ path: a.slice(1).join('/') });
export const onSnapshot = () => noop;
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const getDoc = async () => ({ exists: () => false, data: () => null });
export const getDocs = async () => ({ docs: [], empty: true });
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
export const runTransaction = async () => {};
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const where = () => ({});
export const orderBy = () => ({});
export const limit = () => ({});
export const connectFirestoreEmulator = noop;
export const getAuth = () => ({ currentUser: null });
export const connectAuthEmulator = noop;
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const signOut = async () => {};
export const onAuthStateChanged = () => noop;
export const onIdTokenChanged = () => noop;
export const getStorage = () => ({});
export const connectStorageEmulator = noop;
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const getMetadata = async () => ({});
export const deleteObject = async () => {};
export const listAll = async () => ({ items: [], prefixes: [] });
export const getFunctions = () => ({});
export const connectFunctionsEmulator = noop;
export const httpsCallable = () => async () => ({ data: {} });
`;
const firebaseStub = {
  name: 'crewdocket-signout-firebase-stub',
  enforce: 'pre',
  resolveId(id) { return /^firebase\/(app|firestore|auth|storage|functions)$/.test(id) ? FB_STUB_ID : null; },
  load(id) { return id === FB_STUB_ID ? FB_STUB_SRC : null; }
};

const noop = () => {};
globalThis.location ??= { hash: '#/', pathname: '/', search: '', host: 'localhost', origin: 'http://localhost', href: 'http://localhost/' };
globalThis.window ??= {
  addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true, innerHeight: 900,
  matchMedia: () => ({ matches: false, media: '', addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
  get location() { return globalThis.location; }
};

const server = await createServer({
  root: ROOT, configFile: false, logLevel: 'silent', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  plugins: [firebaseStub, svelte()]
});

try {
  const S = await server.ssrLoadModule('/src/lib/store.svelte.js');
  const { memoryBackend } = await server.ssrLoadModule('/src/lib/data/backends.js');
  ok(typeof S.stopSubscription === 'function', 'the store exports stopSubscription');

  // ── A brand-new business, and every create button ──
  S.store.currentUser = { uid: 'u1', org: 'org_a', role: 'owner', key: 'robin', displayName: 'Robin' };
  S.startWithBackend(memoryBackend({ shared: { settings: {}, crewRoster: [{ key: 'robin', name: 'Robin', role: 'owner' }] } }), 'org_a');
  const settle = () => new Promise((r) => setTimeout(r, 30));
  for (let i = 0; i < 50 && S.store.loadState !== 'ready'; i++) await settle();
  ok(S.store.loadState === 'ready', 'an empty business loads', S.store.loadState);

  const tries = {
    createClient: () => S.createClient({ name: 'Dana Whitfield', phone: '705-555-0142' }),
    createLead: () => S.createLead({ name: 'Pat Doyle', phone: '705-555-0143', service: 'Gutter clean' }),
    createQuote: () => S.createQuote({ clientName: 'Dana Whitfield' }),
    createInvoice: () => S.createInvoice({ billToName: 'Dana Whitfield' }),
    createJob: () => S.createJob({ clientId: 1, date: '2026-10-01', service: 'Gutter clean', total: 180 })
  };
  const made = {};
  for (const [name, run] of Object.entries(tries)) {
    try { made[name] = await run(); ok(true, name); }
    catch (e) { ok(false, `${name} works on a new business`, e && (e.message || e)); }
  }
  await settle();
  ok(S.store.clients.length === 1 && S.store.clients[0].name === 'Dana Whitfield', 'the client is in the book');
  ok(S.store.leads.length === 1 && S.store.leads[0].name === 'Pat Doyle' && S.store.leads[0].status === 'new', 'the lead is in the pipeline',
    JSON.stringify(S.store.leads));
  ok(S.store.quotes.length === 1 && S.store.quotes[0].num === 1001, 'the first quote is #1001');
  ok(S.store.invoices.length === 1 && S.store.invoices[0].num === 1001, 'the first invoice is #1001');
  ok(S.store.jobs.length === 1, 'the job is booked');
  const secondLead = await S.createLead({ name: 'Ali Chen' }).catch((e) => e);
  ok(secondLead === made.createLead + 1, 'lead numbers count up', String(secondLead));

  // A signed-in session's leftovers: records on the store, a share token
  // minted this session.

  let threw = null;
  try { S.stopSubscription(); } catch (e) { threw = e; }
  ok(!threw, 'signing out does not throw', threw && threw.message);
  ok(S.store.loadState === 'loading', 'the store is back to a cold boot');
  ok(Array.isArray(S.store.clients) && S.store.clients.length === 0, "the last business's clients are gone");
  ok(Array.isArray(S.store.invoices) && S.store.invoices.length === 0, "…and its invoices");
  ok(S.shareIdForQuote({ num: 1001 }) === '', 'no share link is remembered across sign-in');
} catch (e) {
  ok(false, 'the suite itself could not run', e.stack || e.message);
} finally {
  await server.close();
}

console.log(`store smoke: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
process.exit(0);
