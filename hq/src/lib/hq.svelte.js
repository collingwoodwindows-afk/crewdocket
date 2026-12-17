// Live state for HQ: the signed-in owner, this fortnight's jobs, every invoice,
// the cards the listener caught, and the Mac's status. All read-only except Skip.
import { onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail } from 'firebase/auth';
import { collection, query, where, onSnapshot, doc, updateDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, fns } from './fb.js';
import { isoDay, addDays } from './logic.js';

export const hq = $state({
  ready: false, user: null, org: null, role: null, error: null,
  jobs: [], invoices: [], cards: [], status: null, statusAt: 0,
  loaded: { jobs: false, invoices: false, cards: false, status: false },
  today: isoDay(), now: Date.now(), offline: typeof navigator !== 'undefined' && navigator.onLine === false
});

let unsubs = [];
let timer = null;

onAuthStateChanged(auth, async (u) => {
  stop();
  hq.error = null;
  if (!u) { hq.user = null; hq.org = null; hq.ready = true; return; }
  hq.user = { email: u.email, name: u.displayName || '' };
  try {
    const tok = await u.getIdTokenResult();
    hq.org = tok.claims.org || null;
    hq.role = tok.claims.role || null;
  } catch (e) { hq.error = 'Couldn’t check your login. Pull down to try again.'; }
  hq.ready = true;
  if (!hq.org) { hq.error = hq.error || 'This login isn’t connected to a business in CrewDocket.'; return; }
  if (!['owner', 'admin'].includes(hq.role)) { hq.error = 'HQ is for the owner’s login.'; return; }
  start();
});

function fail(where) {
  return (e) => { console.warn('[hq]', where, e); if (!hq.error) hq.error = `Couldn’t load ${where}. It will retry when you’re back online.`; };
}

function start() {
  const o = hq.org;
  const t = isoDay();
  hq.today = t;
  unsubs.push(onSnapshot(
    query(collection(db, 'orgs', o, 'jobs'), where('date', '>=', addDays(t, -1)), where('date', '<=', addDays(t, 21))),
    (s) => { hq.jobs = s.docs.map((d) => d.data()); hq.loaded.jobs = true; }, fail('jobs')));
  unsubs.push(onSnapshot(collection(db, 'orgs', o, 'invoices'),
    (s) => { hq.invoices = s.docs.map((d) => d.data()); hq.loaded.invoices = true; }, fail('invoices')));
  unsubs.push(onSnapshot(query(collection(db, 'orgs', o, 'sidekickInbox'), where('status', '==', 'new')),
    (s) => {
      hq.cards = s.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((c) => c.kind === 'pickup')
        .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
      hq.loaded.cards = true;
    }, fail('approvals')));
  refreshStatus();
  timer = setInterval(() => { hq.now = Date.now(); hq.today = isoDay(); refreshStatus(); }, 60000);
}

function stop() {
  unsubs.forEach((u) => { try { u(); } catch {} });
  unsubs = [];
  if (timer) clearInterval(timer);
  timer = null;
}

let statusBusy = false;
export async function refreshStatus() {
  if (statusBusy || !hq.org) return;
  statusBusy = true;
  try {
    const r = await httpsCallable(fns, 'hqStatus')({});
    hq.status = r.data;
    hq.statusAt = Date.now();
    hq.loaded.status = true;
  } catch (e) {
    console.warn('[hq] status', e);
  } finally {
    statusBusy = false;
  }
}

/** Skip a card: it leaves Approvals here and in CrewDocket. */
export async function skipCard(card) {
  await updateDoc(doc(db, 'orgs', hq.org, 'sidekickInbox', card.id), { status: 'dismissed', handledAt: new Date().toISOString() });
}

export const signIn = (email, password) => signInWithEmailAndPassword(auth, email.trim(), password);
export const signOutNow = () => signOut(auth);
export const resetPassword = (email) => sendPasswordResetEmail(auth, email.trim());

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { hq.offline = false; refreshStatus(); });
  window.addEventListener('offline', () => { hq.offline = true; });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { hq.now = Date.now(); hq.today = isoDay(); refreshStatus(); }
  });
}
