// Live state for HQ: the signed-in owner, this fortnight's jobs, every invoice,
// the listener's pickups, the agent's cards and conversation, and the Mac.
import { onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail } from 'firebase/auth';
import { collection, query, where, onSnapshot, doc, updateDoc, addDoc, setDoc, orderBy, limit } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, fns } from './fb.js';
import { isoDay, addDays, sendAt } from './logic.js';

export const hq = $state({
  ready: false, user: null, uid: null, org: null, role: null, error: null,
  jobs: [], invoices: [], cards: [], status: null, statusAt: 0,
  approvals: [], chat: [], agent: null, settings: {},
  loaded: { jobs: false, invoices: false, cards: false, status: false, approvals: false, chat: false },
  today: isoDay(), now: Date.now(), offline: typeof navigator !== 'undefined' && navigator.onLine === false
});

let unsubs = [];
let timer = null;

onAuthStateChanged(auth, async (u) => {
  stop();
  hq.error = null;
  if (!u) { hq.user = null; hq.uid = null; hq.org = null; hq.ready = true; return; }
  hq.user = { email: u.email, name: u.displayName || '' };
  hq.uid = u.uid;
  try {
    const tok = await u.getIdTokenResult();
    hq.org = tok.claims.org || null;
    hq.role = tok.claims.role || null;
  } catch (e) { hq.error = 'Couldn’t check your login. Close HQ and open it again.'; }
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
  const me = hq.uid;
  const t = isoDay();
  hq.today = t;
  unsubs.push(onSnapshot(
    query(collection(db, 'orgs', o, 'jobs'), where('date', '>=', addDays(t, -1)), where('date', '<=', addDays(t, 21))),
    (s) => { hq.jobs = s.docs.map((d) => d.data()); hq.loaded.jobs = true; }, fail('jobs')));
  unsubs.push(onSnapshot(collection(db, 'orgs', o, 'invoices'),
    (s) => { hq.invoices = s.docs.map((d) => d.data()); hq.loaded.invoices = true; }, fail('invoices')));
  unsubs.push(onSnapshot(query(collection(db, 'orgs', o, 'sidekickInbox'), where('status', '==', 'new')),
    (s) => {
      hq.cards = s.docs.map((d) => ({ id: d.id, org: o, ...d.data() }))
        .filter((c) => c.kind === 'pickup')
        .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
      hq.loaded.cards = true;
    }, fail('approvals')));
  // The agent's cards from the last three days: waiting ones to decide, the rest as a record.
  unsubs.push(onSnapshot(query(collection(db, 'hq', me, 'approvals'), where('createdAt', '>', Date.now() - 3 * 86400000)),
    (s) => { hq.approvals = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.createdAt - b.createdAt); hq.loaded.approvals = true; },
    fail('cards')));
  unsubs.push(onSnapshot(query(collection(db, 'hq', me, 'chat'), orderBy('at', 'desc'), limit(60)),
    (s) => { hq.chat = s.docs.map((d) => ({ id: d.id, ...d.data() })).reverse(); hq.loaded.chat = true; }, fail('Talk')));
  unsubs.push(onSnapshot(doc(db, 'hq', me, 'state', 'agent'), (s) => { hq.agent = s.exists() ? s.data() : null; }, () => {}));
  unsubs.push(onSnapshot(doc(db, 'hq', me, 'state', 'settings'), (s) => { hq.settings = s.exists() ? s.data() : {}; }, () => {}));
  refreshStatus();
  timer = setInterval(() => { hq.now = Date.now(); hq.today = isoDay(); refreshStatus(); }, 30000);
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

// ── Decisions ──────────────────────────────────────────────────────────
/**
 * Approve a card. It doesn't go at once: there's a short window to undo, and a
 * text approved in quiet hours waits for the morning. The Mac does the rest.
 * edit: Sam's own changes on the card (a text's words; a job's day or time).
 */
export async function approve(card, body, edit = null, { now = false } = {}) {
  const when = now ? { at: Date.now(), quiet: false } : sendAt(card.kind, hq.settings, Date.now());
  const patch = { status: 'approved', decidedAt: Date.now(), sendAt: when.at, quiet: when.quiet };
  if (card.kind === 'text' && typeof body === 'string' && body.trim() && body !== card.text.body) patch.text = { ...card.text, body: body.trim(), edited: true };
  if (card.kind === 'job_change' && edit) patch.job = { ...card.job, after: { ...card.job.after, ...edit }, edited: true };
  if (card.kind === 'new_job' && edit) patch.newJob = { ...card.newJob, ...edit, edited: true };
  await updateDoc(doc(db, 'hq', hq.uid, 'approvals', card.id), patch);
}
/** Take back an approved card before it goes. */
export async function undo(card) {
  await updateDoc(doc(db, 'hq', hq.uid, 'approvals', card.id), { status: 'waiting', sendAt: null, quiet: false, decidedAt: null });
}
/** A text waiting for the morning: send it now instead. */
export async function sendNow(card) {
  await updateDoc(doc(db, 'hq', hq.uid, 'approvals', card.id), { sendAt: Date.now(), quiet: false });
}
export async function skip(card) {
  await updateDoc(doc(db, 'hq', hq.uid, 'approvals', card.id), { status: 'skipped', decidedAt: Date.now() });
}

/** Settings Sam changes in the app (quiet hours, day capacity, API cap, rehearsal). */
export async function saveSettings(patch) {
  await setDoc(doc(db, 'hq', hq.uid, 'state', 'settings'), { ...patch, updatedAt: Date.now() }, { merge: true });
}

/** Skip a listener pickup: it leaves Approvals here and in CrewDocket. */
export async function skipPickup(card) {
  await updateDoc(doc(db, 'orgs', card.org || hq.org, 'sidekickInbox', card.id), { status: 'dismissed', handledAt: new Date().toISOString() });
}

/** Ask the agent to finish a listener pickup: it drafts the reply and the CrewDocket change as cards. */
export async function handlePickup(card) {
  await addDoc(collection(db, 'hq', hq.uid, 'chat'), {
    role: 'user', status: 'new', at: Date.now(), kind: 'pickup',
    text: `Handle ${card.customer || card.title || 'this'}'s deal: ${card.text || ''}`.slice(0, 4000),
    pickup: { id: card.id, org: card.org || hq.org, thread: card.thread || null, customer: card.customer || '', title: card.title || '', text: card.text || '' }
  });
}

/** Say something to the agent on the Mac. */
export async function say(text) {
  const s = String(text || '').trim().slice(0, 4000);
  if (!s) return;
  await addDoc(collection(db, 'hq', hq.uid, 'chat'), { role: 'user', status: 'new', at: Date.now(), text: s });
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
