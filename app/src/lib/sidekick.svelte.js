// The truck sidekick, app side: the texts the owner sent their business
// number that wait for a Confirm (orgs/{org}/sidekickInbox, written by
// functions twilioInbound), and the owner's own cell numbers that make a text
// a command (orgs/{org}/meta/sidekick). Loaded by Tell CrewDocket only.
import { collection, doc, getDoc, setDoc, updateDoc, onSnapshot, query, where, limit } from 'firebase/firestore';
import { db, callFunction } from './firestore.js';
import { store } from './store.svelte.js';
import { ai } from './ai.svelte.js';

const org = () => store.currentUser?.org || null;

export const sidekick = $state({ items: [], phones: null, running: null, following: [] });

let unsub = null;
/** Watch the queue while the page is open. Returns the stop function. */
export function watchInbox() {
  const o = org();
  if (!o || unsub) return stop;
  unsub = onSnapshot(query(collection(db, 'orgs', o, 'sidekickInbox'), where('status', '==', 'new'), limit(20)),
    (snap) => {
      sidekick.items = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.ts?.toMillis?.() || 0) - (b.ts?.toMillis?.() || 0));
    },
    () => { sidekick.items = []; });
  return stop;
}
function stop() { unsub?.(); unsub = null; stopFollow?.(); stopFollow = null; }

// The conversations the Android listener is following that aren't ready yet
// (still negotiating, a new lead, a price asked) — "it's paying attention".
let stopFollow = null;
export function watchFollowing() {
  const o = org();
  if (!o || stopFollow) return;
  const since = Date.now() - 3 * 86400000;
  stopFollow = onSnapshot(query(collection(db, 'orgs', o, 'ambientThreads'), where('updatedAt', '>', since), limit(30)),
    (snap) => {
      sidekick.following = snap.docs.map((d) => ({ id: d.id, title: d.get('title'), deal: d.get('deal') || null, updatedAt: d.get('updatedAt') || 0 }))
        .filter((t) => t.deal && ['negotiating', 'inquiry', 'quote_requested'].includes(t.deal.stage))
        .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8);
    },
    () => { sidekick.following = []; });
}

/** Hand a queued text to the AI (with its photos), then mark it handled. */
export async function runItem(item) {
  if (sidekick.running || ai.busy) return;
  sidekick.running = item.id;
  try {
    let images = [];
    if (item.mediaUrls?.length) {
      const out = await callFunction('sidekickImages', { id: item.id });
      images = out?.images || [];
    }
    await mark(item.id, 'done');
    await ai.send(item.prompt || item.text || '', images);
  } finally {
    sidekick.running = null;
  }
}

export const dismissItem = (item) => mark(item.id, 'dismissed');
function mark(id, status) {
  return updateDoc(doc(db, 'orgs', org(), 'sidekickInbox', id), { status, handledAt: new Date().toISOString() });
}

/** The owner's own cells (owner/admin only — the rules refuse anyone else). */
export async function loadPhones() {
  try { sidekick.phones = ((await getDoc(doc(db, 'orgs', org(), 'meta', 'sidekick'))).data()?.phones) || []; }
  catch { sidekick.phones = []; }
  return sidekick.phones;
}

/** '(705) 555-0100' → '+17055550100'; null when it isn't a North American number. */
export function toE164(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return null;
}

export async function savePhones(list) {
  const phones = [...new Set(list.map(toE164).filter(Boolean))].slice(0, 3);
  await setDoc(doc(db, 'orgs', org(), 'meta', 'sidekick'), { phones, updatedAt: new Date().toISOString() });
  sidekick.phones = phones;
  return phones;
}
