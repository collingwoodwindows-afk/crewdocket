// The real store, server-rendered with the Firebase SDK stubbed out — for
// suites that drive it the way the app does (store-smoke, hourly-pay).
//
//   import { loadStore } from './tools/ssr-store.mjs';
//   const { S, memoryBackend, pay, server } = await loadStore();
//   … S.startWithBackend(memoryBackend(seed), 'org_a') …
//   await server.close();

import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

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
export const sendEmailVerification = async () => {};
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

export async function loadStore() {
  const server = await createServer({
    root: ROOT, configFile: false, logLevel: 'silent', appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: [firebaseStub, svelte()]
  });
  const S = await server.ssrLoadModule('/src/lib/store.svelte.js');
  const { memoryBackend } = await server.ssrLoadModule('/src/lib/data/backends.js');
  const pay = await server.ssrLoadModule('/src/lib/pay.js');
  return { server, S, memoryBackend, pay };
}

/** Start the store on an empty in-memory business and wait until it is ready. */
export async function startBusiness(S, memoryBackend, { org = 'org_a', user = { uid: 'u1', org: 'org_a', role: 'owner', key: 'robin', displayName: 'Robin' }, shared = null } = {}) {
  S.store.currentUser = user;
  S.startWithBackend(memoryBackend({ shared: shared || { settings: {}, crewRoster: [{ key: 'robin', name: 'Robin', role: 'owner' }] } }), org);
  for (let i = 0; i < 60 && S.store.loadState !== 'ready'; i++) await new Promise((r) => setTimeout(r, 30));
  return S.store.loadState === 'ready';
}
