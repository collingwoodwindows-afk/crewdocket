// Comms data layer — Twilio threads + messages.
// Subscribes once when first used; exposes live arrays for the Comms page,
// drills, and anywhere else in the app that needs to send / read SMS.

import { db, auth, getIdToken, sendFailed } from './firestore.js';
import {
  collection, collectionGroup, onSnapshot, orderBy, query, where, limit, doc,
  updateDoc, setDoc, getDoc, deleteDoc, serverTimestamp, addDoc
} from 'firebase/firestore';
import { DEMO } from './demo.js';
import { fnUrl } from './env.js';
// The server's own ceiling, mirrored so the refusal happens where it can be
// explained rather than coming back as an HTTP 400 from Twilio.
import { SERVER_BODY_LIMIT } from './sms-encoding.js';
// Twilio's numbers, translated once. `claimKeyFor` is re-exported below so
// the send path and its callers read one sanitiser.
import { twilioKind, claimKeyFor } from './smsReasons.js';
// The one clock for a Firestore stamp, shared with the consent leaf.
import { stampMs } from './consent.js';
import { formatPhone as formatPhoneForHandoff } from './format.js';
export { claimKeyFor };

// THE ONE SENTENCE FOR A SEND THAT DID NOT LEAVE. Every throw out of sendSMS
// carries `.code` in firestore.js's kind vocabulary ('offline' | 'auth' |
// 'permission' | 'service' | 'optout' | 'badnumber' | 'blocked' | 'toolong'
// | ...) and its `.message` is firestore.js's sendFailed(e) — a sentence a
// cleaner can act on, never Twilio's prose and never an HTTP status. The two
// pre-flight refusals below (no number, nothing typed) carry their own exact
// sentence because the kind table cannot know which of the two it was.
//
// Build the Error the send path throws: the human sentence on `.message`, the
// kind on `.code`, Twilio's number on `.twilioCode`, the HTTP status on
// `.status`, and whatever the wire actually said on `.cause` for the console.
function sendError({ code = null, twilioCode = null, status = null, cause = '', message = '' } = {}) {
  const e = new Error();
  e.code = code;
  e.twilioCode = Number.isFinite(Number(twilioCode)) && Number(twilioCode) > 0 ? Number(twilioCode) : null;
  e.status = Number.isFinite(Number(status)) && Number(status) > 0 ? Number(status) : null;
  e.cause = String(cause || '');
  e.message = message || sendFailed(e);
  return e;
}

// ─────────────── State ───────────────
export const comms = $state({
  threads: [],
  threadsLoadState: 'idle',  // 'idle' | 'loading' | 'ready' | 'error'
  threadsError: null,
  activeThreadId: null,
  activeMessages: [],
  messagesLoadState: 'idle',
  // Sends pending in flight:
  //   { tempId, requestId, threadId, toPhone, body, sentAt, status, error?,
  //     netFail?, sid?, scheduledFor? }
  // status: 'sending' | 'sent' | 'failed' | 'queued' | 'scheduled'.
  // `queued` + `netFail` is the no-signal outbox — flushNetFailed() re-posts
  // those, under the SAME requestId, the moment the 'online' event fires.
  pendingSends: [],
  // Email hub — /emails collection, fed by the Gmail bridge (Apps Script →
  // emailInbound fn). Newest first.
  emails: [],
  emailsLoadState: 'idle',
  // Staged reminders across EVERY thread — the Scheduled folder's source.
  // A Set of thread ids that hold at least one 'scheduled' message doc, and
  // a Map id -> { count, nextAt, preview }. Both are replaced wholesale on
  // every snapshot so a `.has()` / `.get()` read inside a $derived re-runs.
  scheduledThreadIds: new Set(),
  scheduledByThread: new Map()
});

let unsubThreads = null;
let unsubMessages = null;
let unsubEmails = null;
let unsubScheduled = null;

// ─────────────── Staged compose ───────────────
// A draft handed from one surface to the conversation pane: the chase queue
// and the thread-intel panel used to put their text on the CLIPBOARD and
// toast "paste it". Now they stage it here, open the thread, and the pane
// takes it once. Nothing sends — the human still reads it and presses send.
export const stagedCompose = $state({ threadId: null, text: '' });
export function stageCompose(threadId, text) {
  stagedCompose.threadId = threadId;
  stagedCompose.text = String(text || '').slice(0, 1000);
}
export function takeStagedCompose(threadId) {
  if (stagedCompose.threadId !== threadId) return '';
  const t = stagedCompose.text;
  stagedCompose.threadId = null;
  stagedCompose.text = '';
  return t;
}

// ─────────────── DEMO seed ───────────────
// Sandbox conversations so the entire Comms system (threads, bubbles,
// smart scheduling suggestions, composer) is exercisable with zero
// Firestore access. Bodies are crafted to hit every smartParse path.
// Production builds tree-shake this whole branch (DEMO is a build const).
function demoTs(minsAgo) {
  const ms = Date.now() - minsAgo * 60000;
  return { toMillis: () => ms, toDate: () => new Date(ms) };
}
let demoMessages = null; // Map<threadId, msg[]>

function buildDemoComms() {
  const clients = (store.clients || []).filter(c => c.phone);
  const leads = (store.leads || []).filter(l => l.phone);
  const pick = (arr, i) => arr[i % Math.max(1, arr.length)] || null;
  const c1 = pick(clients, 0), c2 = pick(clients, 1), c3 = pick(clients, 2);
  const l1 = pick(leads, 0);
  if (!c1) return null;

  const th = (rec, kind, mins, preview, dir, unread = 0) => ({
    id: threadIdForPhone(normalizePhone(rec.phone)),
    phone: normalizePhone(rec.phone),
    matchedKind: kind, matchedId: rec.id, matchedName: rec.name,
    lastMsgAt: demoTs(mins), lastMsgPreview: preview, lastMsgDirection: dir,
    unread: { any: unread }
  });
  const msg = (dir, body, mins) => ({
    id: 'demo-' + Math.random().toString(36).slice(2, 9),
    direction: dir, body, ts: demoTs(mins),
    from: dir === 'in' ? 'them' : 'us', to: dir === 'in' ? 'us' : 'them',
    status: dir === 'out' ? 'delivered' : 'received'
  });

  const threads = [];
  const messages = new Map();

  threads.push(th(c1, 'client', 4, 'thursday at 9? side gate open, dog is friendly', 'in', 1));
  messages.set(threads[0].id, [
    msg('out', `Hi ${(c1.name || '').split(' ')[0]}, it's Jordan from Riverside. We're overdue for your exterior windows - want me to get you on the calendar?`, 95),
    msg('in', 'Can you do thursday at 9? side gate will be open, dog is friendly', 4)
  ]);

  if (c2) {
    threads.push(th(c2, 'client', 42, 'sounds good, see you then!', 'in', 1));
    messages.set(threads[1].id, [
      msg('out', `Hi ${(c2.name || '').split(' ')[0]}, quick reminder - we've got your window cleaning scheduled tomorrow at 10am. Reply YES to confirm.`, 60),
      msg('in', 'sounds good, see you then!', 42)
    ]);
  }
  if (c3) {
    threads.push(th(c3, 'client', 130, 'can we reschedule? something came up', 'in', 1));
    messages.set(threads[2].id, [
      msg('in', 'can we reschedule? something came up - maybe friday morning instead?', 130)
    ]);
  }
  if (l1) {
    threads.push(th(l1, 'lead', 300, 'how much for gutters on a 2 storey?', 'in'));
    messages.set(threads[threads.length - 1].id, [
      msg('in', 'hi, saw your sign on the highway - how much for gutters on a 2 storey?', 300)
    ]);
  }
  // Extended-brain showcases — complaint+urgent, payment+access, referral.
  const c4 = pick(clients, 3), c5 = pick(clients, 4);
  if (c4 && c4 !== c1 && c4 !== c2 && c4 !== c3) {
    threads.push(th(c4, 'client', 18, 'still streaky upstairs — can someone come back asap?', 'in', 1));
    messages.set(threads[threads.length - 1].id, [
      msg('out', `Hi ${(c4.name || '').split(' ')[0]}, all wrapped up today — let us know if anything needs a touch-up!`, 240),
      msg('in', 'honestly not happy — the windows are still streaky and you missed a couple upstairs. can someone come back asap?', 18)
    ]);
  }
  if (c5 && c5 !== c1 && c5 !== c2 && c5 !== c3 && c5 !== c4) {
    threads.push(th(c5, 'client', 70, 'sent the e-transfer, gate code is 1234 next time', 'in'));
    messages.set(threads[threads.length - 1].id, [
      msg('in', 'just sent the e-transfer for the invoice, thanks! gate code is 1234 for next time, and watch for the two dogs', 70)
    ]);
  }
  const l2 = pick(leads, 1);
  if (l2 && l2 !== l1) {
    threads.push(th(l2, 'lead', 190, 'my neighbour wants a quote too, gave them your number', 'in', 1));
    messages.set(threads[threads.length - 1].id, [
      msg('in', 'my neighbour saw you doing our place and wants a quote too — I gave them your number, hope that\'s ok!', 190)
    ]);
  }
  // SW 108 brain reads — damage (loudest alert) + praise (review goldmine).
  const c6 = pick(clients, 5), c7 = pick(clients, 6);
  if (c6 && c6 !== c1 && c6 !== c2 && c6 !== c3 && c6 !== c4 && c6 !== c5) {
    threads.push(th(c6, 'client', 9, 'one of your guys cracked a screen on the deck', 'in', 1));
    messages.set(threads[threads.length - 1].id, [
      msg('out', `Hi ${(c6.name || '').split(' ')[0]}, all done for today — thanks again!`, 220),
      msg('in', 'hey, one of your guys cracked a screen on the deck door while cleaning today', 9)
    ]);
  }
  if (c7 && c7 !== c1 && c7 !== c2 && c7 !== c3 && c7 !== c4 && c7 !== c5 && c7 !== c6) {
    threads.push(th(c7, 'client', 33, "windows look amazing — best they've ever looked!", 'in'));
    messages.set(threads[threads.length - 1].id, [
      msg('out', `Hi ${(c7.name || '').split(' ')[0]}, all wrapped up — enjoy the clean view!`, 200),
      msg('in', "wow the windows look amazing, honestly the best they've ever looked. thank you so much!", 33)
    ]);
  }
  // Day-of ops showcases — the ETA ping (customer standing at their window)
  // + a booking reply that carries a time-window constraint AND access intel,
  // so the eta chip, window entity chip and access scrape all demo at once.
  const c8 = pick(clients, 7), c9 = pick(clients, 8);
  if (c8 && c8 !== c1 && c8 !== c2 && c8 !== c3 && c8 !== c4 && c8 !== c5 && c8 !== c6 && c8 !== c7) {
    threads.push(th(c8, 'client', 6, 'what time will you guys be here today?', 'in', 1));
    messages.set(threads[threads.length - 1].id, [
      msg('out', `Hi ${(c8.name || '').split(' ')[0]}, quick reminder — your windows are on our schedule for today. See you then!`, 180),
      msg('in', 'what time will you guys be here today?', 6)
    ]);
  }
  if (c9 && c9 !== c1 && c9 !== c2 && c9 !== c3 && c9 !== c4 && c9 !== c5 && c9 !== c6 && c9 !== c7 && c9 !== c8) {
    threads.push(th(c9, 'client', 26, 'thursday could work but only after 2pm — gate code is 4482', 'in'));
    messages.set(threads[threads.length - 1].id, [
      msg('out', `Hi ${(c9.name || '').split(' ')[0]}, it's Jordan from Riverside — we're due for your exterior windows. Does this week work?`, 110),
      msg('in', 'thursday could work but only after 2pm — gate code is 4482', 26)
    ]);
  }
  return { threads, messages };
}

export function startThreadsSubscription() {
  if (unsubThreads) return;
  if (DEMO) {
    unsubThreads = () => {};
    comms.threadsLoadState = 'loading';
    // Wait for the seed store to land, then build conversations from it.
    const tryBuild = (attempt = 0) => {
      const built = buildDemoComms();
      if (!built) {
        if (attempt < 20) setTimeout(() => tryBuild(attempt + 1), 250);
        else comms.threadsLoadState = 'ready';
        return;
      }
      demoMessages = built.messages;
      comms.threads = built.threads;
      comms.threadsLoadState = 'ready';
      if (!comms.activeThreadId && built.threads.length) selectThread(built.threads[0].id);
    };
    tryBuild();
    return;
  }
  comms.threadsLoadState = 'loading';
  const ref = query(collection(db, ...orgBase(), 'threads'), orderBy('lastMsgAt', 'desc'), limit(200));
  unsubThreads = onSnapshot(ref,
    (snap) => {
      comms.threads = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      comms.threadsLoadState = 'ready';
      // Auto-select most recent if none selected
      if (!comms.activeThreadId && comms.threads.length > 0) {
        selectThread(comms.threads[0].id);
      }
    },
    (err) => {
      console.warn('[comms] threads subscription error', err);
      comms.threadsError = err;
      comms.threadsLoadState = 'error';
    }
  );
  subscribeScheduledReminders();
}

export function stopThreadsSubscription() {
  if (unsubThreads) { unsubThreads(); unsubThreads = null; }
  if (unsubMessages) { unsubMessages(); unsubMessages = null; }
  if (unsubEmails) { unsubEmails(); unsubEmails = null; }
  if (unsubScheduled) { unsubScheduled(); unsubScheduled = null; }
}

// ─────────────── Staged reminders, across every thread ───────────────
// The Scheduled folder used to see only the ACTIVE thread's staged docs, so a
// reminder saved from an invoice drill vanished the moment the operator
// opened a different conversation. This is one listener over every thread's
// messages subcollection (the (status, scheduledFor) collectionGroup index
// already exists) feeding comms.scheduledThreadIds / comms.scheduledByThread.
//
// It needs the rules clause `match /{path=**}/messages/{id} { allow read: if
// isStaff(); }`. Until that deploys the listener is refused: the Set stays
// empty, the folder falls back to what the active thread shows, and the
// refusal is logged once — never toasted, never a crash.
let scheduledWarned = false;
function clearScheduled() {
  if (comms.scheduledThreadIds.size) comms.scheduledThreadIds = new Set();
  if (comms.scheduledByThread.size) comms.scheduledByThread = new Map();
}
// One fold for both runtimes: rows of { threadId, m } -> the Set and the Map,
// replaced wholesale so a `.has()` / `.get()` inside a $derived re-runs.
function foldScheduled(rows) {
  const ids = new Set();
  const by = new Map();
  for (const { threadId, m } of rows) {
    if (!threadId || !m) continue;
    const at = stampMs(m.scheduledFor);
    ids.add(threadId);
    const cur = by.get(threadId) || { count: 0, nextAt: null, preview: '' };
    cur.count += 1;
    if (at && (cur.nextAt == null || at < cur.nextAt)) {
      cur.nextAt = at;
      cur.preview = String(m.body || '').slice(0, 90);
    } else if (!cur.preview) {
      cur.preview = String(m.body || '').slice(0, 90);
    }
    by.set(threadId, cur);
  }
  comms.scheduledThreadIds = ids;
  comms.scheduledByThread = by;
}
// The sandbox has no listener: re-fold the demo messages whenever a staged
// reminder is written or removed there.
function refoldDemoScheduled() {
  const rows = [];
  for (const [threadId, list] of (demoMessages || new Map())) {
    for (const m of (list || [])) if (m?.status === 'scheduled') rows.push({ threadId, m });
  }
  foldScheduled(rows);
}
export function subscribeScheduledReminders() {
  if (unsubScheduled) return;
  if (DEMO) { unsubScheduled = () => {}; refoldDemoScheduled(); return; }
  let ref;
  try {
    ref = query(collectionGroup(db, 'messages'), where('org', '==', orgBase()[1]), where('status', '==', 'scheduled'));
  } catch (err) {
    if (!scheduledWarned) { scheduledWarned = true; console.warn('[comms] scheduled reminders unavailable', err); }
    clearScheduled();
    return;
  }
  unsubScheduled = onSnapshot(ref,
    (snap) => {
      foldScheduled(snap.docs.map(d => ({ threadId: d.ref?.parent?.parent?.id, m: d.data() || {} })));
    },
    (err) => {
      if (!scheduledWarned) { scheduledWarned = true; console.warn('[comms] scheduled reminders subscription error', err); }
      clearScheduled();
    }
  );
}

// What a staged reminder is called, everywhere it is shown: the pane's
// pending row, the composer's send state, the scheduled folder's why-line.
// "you send it" is the covenant in three words — nothing fires this but a
// person pressing Send now.
export function reminderLabel(scheduledFor) {
  return 'Reminder · you send it · ' + whenText(scheduledFor);
}
// The same en-CA shape format.js's fmtWhen renders ("Thu, Sep 10, 9:00 a.m.").
// '' on anything that is not a date.
function whenText(v) {
  if (!v) return '';
  const d = new Date(typeof v === 'object' && typeof v.toDate === 'function' ? v.toDate() : v);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-CA', {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit'
  });
}

// Read one staged reminder doc off the thread, in either runtime.
async function readStagedReminder(threadId, msgId) {
  if (DEMO) {
    const list = demoMessages?.get(threadId) || [];
    const m = list.find(x => x.id === msgId) || null;
    return m && m.status === 'scheduled' ? m : null;
  }
  const snap = await getDoc(doc(db, ...orgBase(), 'threads', threadId, 'messages', msgId));
  if (!snap.exists()) return null;
  const m = { id: snap.id, ...snap.data() };
  return m.status === 'scheduled' ? m : null;
}
async function removeStagedReminder(threadId, msgId) {
  if (DEMO) {
    const list = demoMessages?.get(threadId) || [];
    const i = list.findIndex(x => x.id === msgId);
    if (i >= 0) list.splice(i, 1);
    if (comms.activeThreadId === threadId) comms.activeMessages = [...list];
    refoldDemoScheduled();
    return;
  }
  await deleteDoc(doc(db, ...orgBase(), 'threads', threadId, 'messages', msgId));
}

// A refusal, not a failure: the send never left, the reminder is still there,
// and nothing is queued behind the operator's back. Written here rather than
// resolved through the kind table because that table's offline sentence is
// about a send that TRIED — this one deliberately did not.
const REMINDER_OFFLINE = "Can't send that reminder while you're offline — it stays staged until you have signal.";

/**
 * A human pressed "Send now" on a staged reminder. Sends the text through the
 * ordinary path, then removes the staged doc so it cannot be sent twice.
 * Refuses offline: the outbox would send it later without a person's finger
 * on it, and the staged doc would still be sitting there to fire again.
 */
export async function fireStagedReminder(threadId, msgId) {
  const m = await readStagedReminder(threadId, msgId);
  if (!m) {
    const e = new Error("That reminder isn't here any more — it was sent or discarded from another screen.");
    e.code = 'invalid';
    throw e;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw sendError({ code: 'offline', cause: 'offline: staged reminder kept', message: REMINDER_OFFLINE });
  }
  const t = comms.threads.find(x => x.id === threadId);
  const r = await sendSMS({
    toPhone: m.to || t?.phone || threadId,
    body: m.body,
    clientId: m.clientId ?? null,
    leadId: m.leadId ?? null,
    jobId: m.jobId ?? null,
    invoiceId: m.invoiceId ?? null,
    sender: 'v2-app'
  });
  if (r?.queued) {
    // Signal dropped between the check and the POST. Pull the queued copy so
    // the outbox cannot send what the staged doc will offer to send again.
    removePending(r.tempId);
    throw sendError({ code: 'offline', cause: 'offline: staged reminder kept', message: REMINDER_OFFLINE });
  }
  await removeStagedReminder(threadId, msgId);
  return r;
}

/** A human decided the reminder should not go out. Nothing is sent. */
export async function discardStagedReminder(threadId, msgId) {
  await removeStagedReminder(threadId, msgId);
}

// ─────────────── Email hub ───────────────
export function startEmailSubscription() {
  if (unsubEmails) return;
  if (DEMO) {
    unsubEmails = () => {};
    // Synthetic inbox — exercises match states + the intelligence chips.
    const em = (minsAgo, o) => ({
      id: 'demo-em-' + Math.random().toString(36).slice(2, 8),
      receivedAt: Date.now() - minsAgo * 60000,
      read: false, archived: false, gmailThreadId: '', messageId: 'demo',
      ...o
    });
    const c = (store.clients || []).find(x => x.email) || (store.clients || [])[0] || {};
    comms.emails = [
      em(18, {
        fromEmail: (c.email || 'client@example.com').toLowerCase(), fromName: c.name || 'A Client',
        subject: 'Windows before the party?',
        snippet: 'Hi Jordan, we have family coming — any chance you could do the windows next friday morning?',
        bodyText: 'Hi Jordan,\n\nWe have family coming into town. Any chance you could do the windows next friday morning?\n\nThanks!\n' + (c.name || ''),
        matchedKind: 'client', matchedId: c.id ?? null, matchedName: c.name || ''
      }),
      em(240, {
        fromEmail: 'newperson@gmail.com', fromName: 'Dana Whitfield',
        subject: 'Quote for eaves + windows',
        snippet: 'Hello, how much would it cost for eaves and exterior windows on a 2-storey in Riverbend? 705-555-0142',
        bodyText: 'Hello,\n\nHow much would it cost for eaves and exterior windows on a 2-storey in Riverbend?\n\nDana\n705-555-0142',
        matchedKind: 'unknown', matchedId: null, matchedName: ''
      })
    ];
    comms.emailsLoadState = 'ready';
    return;
  }
  comms.emailsLoadState = 'loading';
  const ref = query(collection(db, ...orgBase(), 'emails'), orderBy('receivedAt', 'desc'), limit(100));
  unsubEmails = onSnapshot(ref,
    (snap) => {
      comms.emails = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      comms.emailsLoadState = 'ready';
    },
    (err) => {
      console.warn('[comms] emails subscription error', err);
      comms.emailsLoadState = 'error';
    }
  );
}

export async function patchEmail(id, fields) {
  const i = comms.emails.findIndex(e => e.id === id);
  if (i >= 0) comms.emails[i] = { ...comms.emails[i], ...fields }; // optimistic
  if (DEMO) return;
  await updateDoc(doc(db, ...orgBase(), 'emails', id), fields);
}

export function selectThread(id) {
  if (comms.activeThreadId === id) return;
  comms.activeThreadId = id;
  comms.activeMessages = [];
  // Null it out as well as calling it — otherwise deselecting (id = null)
  // leaves a dead handle that stopThreadsSubscription calls a second time.
  unsubMessages?.();
  unsubMessages = null;
  if (!id) { comms.messagesLoadState = 'idle'; return; }

  if (DEMO) {
    comms.activeMessages = demoMessages?.get(id) || [];
    comms.messagesLoadState = 'ready';
    markThreadRead(id);
    return;
  }

  comms.messagesLoadState = 'loading';
  const ref = query(collection(db, ...orgBase(), 'threads', id, 'messages'), orderBy('ts', 'asc'), limit(500));
  unsubMessages = onSnapshot(ref,
    (snap) => {
      const messages = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      comms.activeMessages = messages;
      comms.messagesLoadState = 'ready';
      // Reconcile pending sends: drop any pending whose Twilio sid now
      // appears in the live messages list. Prevents the double-bubble
      // flash between fetch resolve and snapshot arrival.
      if (comms.pendingSends.length) {
        const seenSids = new Set(messages.map(m => m.twilioSid).filter(Boolean));
        comms.pendingSends = comms.pendingSends.filter(p => !(p.sid && seenSids.has(p.sid)));
      }
    },
    (err) => {
      console.warn('[comms] messages subscription error', err);
      comms.messagesLoadState = 'error';
    }
  );

  markThreadRead(id);
}

// Every numeric unread key zeroed, the rest carried through — one rule for
// the read stamp and the resolve stamp, so per-owner counts never drift
// positive across reads on one path and not the other.
function zeroedUnread(unread) {
  const zeroed = {};
  if (unread && typeof unread === 'object') {
    for (const k of Object.keys(unread)) {
      zeroed[k] = typeof unread[k] === 'number' ? 0 : unread[k];
    }
  } else {
    zeroed.any = 0;
  }
  return zeroed;
}
function hasUnread(unread) {
  return !!unread && Object.values(unread).some(v => typeof v === 'number' && v > 0);
}

/**
 * The thread has been READ. Zeroes every numeric unread key on the thread
 * doc (best-effort; the snapshot echoes it back). selectThread calls this;
 * the route calls it too when a thread is already open and a new inbound
 * lands while the operator is looking at it.
 */
export function markThreadRead(id) {
  if (!id) return;
  const t = comms.threads.find(x => x.id === id);
  if (!hasUnread(t?.unread)) return;
  const zeroed = zeroedUnread(t.unread);
  if (DEMO) { t.unread = zeroed; return; }
  updateDoc(doc(db, ...orgBase(), 'threads', id), { unread: zeroed }).catch(() => {});
}

// ─────────────── Phone helpers ───────────────
export function normalizePhone(raw) {
  if (!raw) return '';
  const d = String(raw).replace(/\D/g, '');
  if (d.length === 10)                       return '+1' + d;
  if (d.length === 11 && d.startsWith('1'))  return '+' + d;
  if (String(raw).trim().startsWith('+'))    return '+' + d;
  return d ? '+' + d : '';
}
// formatPhone moved to format.js (dependency-free) so the public customer
// chunk can render phones without pulling this module — and, through its
// store import below, the entire admin data layer. Re-exported here so the
// twenty-odd admin callers keep their existing import path.
export { formatPhone } from './format.js';
export function threadIdForPhone(e164) {
  return String(e164).replace(/[^\d+]/g, '');
}

// Format-agnostic phone search. Strips non-digits from BOTH the stored value
// and the query before comparing — so "(705) 555-0331" matches "705-555-0331",
// "7055550331", "+17055550331", and any other formatting. Sam's book has
// phones stored in parens format from legacy imports; v2 search was doing
// raw substring matches and missing legitimate hits.
//
// Falls back to plain substring when the term has fewer than 3 digits, so
// typing "55" still works as the user expects.
export function phoneMatches(storedPhone, term) {
  if (!storedPhone || !term) return false;
  const tDigits = String(term).replace(/\D/g, '');
  if (tDigits.length < 3) {
    return String(storedPhone).toLowerCase().includes(String(term).toLowerCase());
  }
  const sDigits = String(storedPhone).replace(/\D/g, '');
  return sDigits.includes(tDigits);
}

// ─────────────── Templates ───────────────
// Default templates ship with the app. The Templates editor saves custom
// templates to firestore under data.templates which take precedence.
//
// TWO TOKEN NAMESPACES, one flat {token} syntax (see business.js):
//   • CONTEXT — {name}, {date}, {time}, {service}, {total}: facts about the
//     CUSTOMER, supplied per send by the call site via `ctx`.
//   • IDENTITY — {business}, {owner}, {etransfer}, {phone}, {website},
//     {review}: facts about the BUSINESS, resolved through business.js from
//     the owner's saved settings with today's compiled literals as fallback.
//     No literal name, address or link belongs in a body below — a second
//     operator's invoice reminder must never tell their customer to pay Sam.
import { store } from './store.svelte.js';

// Every conversation and email lives under the signed-in business:
// orgs/{org}/threads/{id}/messages/{id}, orgs/{org}/emails/{id}.
function orgBase() {
  const org = store.currentUser?.org;
  if (!org) throw new Error('Not signed in to a business.');
  return ['orgs', org];
}
import { identity, ownerFirstName, businessName } from './business.js';

// VOICE: the owner texting a neighbour. Plain sentences, no exclamation spam,
// no jargon. Every template answers "what happens next?" for the person
// reading it — and the money ones carry the amount AND how to pay, because a
// text that says "your invoice is ready" and nothing else just creates a reply.
//
// NOTE ON {name}: some callers pass a full name. Keep the placeholder in the
// greeting slot ("Hi {name}, …") — that degrades to "Hi Jane Robertson," which
// is survivable. Mid-sentence ("thanks {name}!") does not.
// NOTE ON 'omw': DaySheet appends an ETA sentence (" Should be about 20 min.")
// after this body, so it has to end on a complete, closable sentence.
//
// ═════════════════ ASCII HYPHENS, NOT EM DASHES. THIS IS A PRICE. ═════════
// Every body below is billed by SEGMENT, and a segment holds 160 characters
// only while the WHOLE body fits the GSM 03.38 alphabet. U+2014 (—) is in
// neither the basic table nor the extension table, so one of them anywhere
// flips the entire message to UCS-2 and the segment shrinks to 70. Nine of
// these eleven templates were UCS-2 for exactly that reason and were billing
// roughly double, on every send, forever.
//
// So the separator here is " - ", ASCII 0x2D, and it must stay that way.
// sms-encoding.js knows the real tables; scripts/sms-encoding.test.mjs asserts
// every body in this array is GSM-7 and fails the build if a dash comes back.
// This rule applies to MESSAGE BODIES ONLY — the em dash is better typography
// and stays put in comments, UI labels and operator-facing errors, none of
// which cost anything.
export const DEFAULT_TEMPLATES = [
  { key: 'greet',      label: 'Intro',              body: "Hi {name}, it's {owner} from {business}. How can I help?" },
  { key: 'omw',        label: 'On the way',         body: "Hi {name}, it's {owner} - on our way to you now." },
  { key: 'late',       label: 'Running late',       body: "Hi {name}, we're running about 15 minutes behind. Sorry about that - we'll be there shortly." },
  { key: 'tmw',        label: "Tomorrow's job",     body: "Hi {name}, reminder that your {service} is booked for tomorrow at {time}. We'll see you then - if that no longer works, just text back." },
  // {date} is a long date from NightBoard ("Thursday, August 6") but a
  // RELATIVE day from JobDrill ("tomorrow"), so "on {date}" read as "on
  // tomorrow". A dash takes the preposition out and both callers read right.
  { key: 'confirm',    label: 'Confirm',            body: "Hi {name}, can you confirm your {service} - {date} at {time}? Reply yes and I'll lock it in." },
  { key: 'done',       label: 'Done',               body: "Hi {name}, all finished at your place - thanks again. If we missed anything, just text back and we'll come sort it out." },
  { key: 'quote',      label: 'Quote',              body: "Hi {name}, your {service} comes to {total}. If that works, text me back a day that suits you and I'll get you booked in." },
  { key: 'invoice',    label: 'Invoice ready',      body: "Hi {name}, your invoice is ready - {total}. E-transfer to {etransfer} is easiest. Cash or cheque work too. Any questions, just text back." },
  { key: 'reminder',   label: 'Invoice reminder',   body: "Hi {name}, just a nudge - {total} is still owing on your invoice. E-transfer to {etransfer} is easiest. If it's already on its way, ignore this and thanks." },
  { key: 'review',     label: 'Review request',     body: "Hi {name}, thanks again for having us out. If you were happy with the work, a quick Google review helps a small local crew like ours a lot: {review} - appreciate it. - {owner}" },
  { key: 'reschedule', label: 'Reschedule',         body: "Hi {name}, sorry - we need to move your {service}. What day works best for you?" },
  // The rebook nudge and lead follow-up used to point at Intro ("How can I
  // help?"), which reads as a stranger texting a regular.
  { key: 'rebook',     label: 'Time to rebook',     body: "Hi {name}, it's {owner} from {business} - you're about due again. Want me to get you on the schedule? Just text back a day that works." },
  { key: 'followup',   label: 'Following up',       body: "Hi {name}, it's {owner} from {business} - just following up on your enquiry. Still interested? Happy to get you a price or a time, whichever is easier." }
];

// Use store.templates when present, else defaults. Components should call
// this in a $derived to get reactive updates.
export function getTemplates() {
  return (store.templates && store.templates.length > 0) ? store.templates : DEFAULT_TEMPLATES;
}
// Legacy export — kept as an alias for older imports; consumers should
// migrate to getTemplates() for reactivity.
export const TEMPLATES = DEFAULT_TEMPLATES;

/** A template a CREW member sends is signed by them: the person on the way
 *  is Jules, so "it's {owner}" must not read "it's Dana" — least of all from
 *  Jules's own phone, which is where a Messages hand-off sends it. "{owner}"
 *  becomes "Jules from <business>" (just "Jules" when the body already names
 *  the business). Callers pass a first name only on a crew device. */
export function signAs(body, first) {
  const s = String(body || '');
  const me = String(first || '').trim();
  if (!me || me === 'there') return s;
  const biz = businessName();
  const who = biz && !/\{business\}/.test(s) ? `${me} from ${biz}` : me;
  return s.replace(/\{owner\}/g, who);
}

/** A service name as it reads inside a sentence to a customer: "your house
 *  wash, soft wash", not "your House wash · soft wash". Lower case unless a
 *  word is all capitals ("BBQ"), and the price book's " · " becomes a comma —
 *  the middle dot is outside GSM-7 and turned every text using it into the
 *  70-character kind. */
export function serviceInText(label) {
  const s = String(label || '').trim();
  if (!s) return '';
  const plain = s.replace(/\s*·\s*/g, ', ');
  return /\b[A-Z]{2,}\b/.test(plain) ? plain : plain.toLowerCase();
}

export function renderTemplate(body, ctx) {
  // IDENTITY pass first — {business}, {owner}, {etransfer}, {phone},
  // {website}, {review} resolve through business.js (owner's saved settings,
  // compiled literals as fallback). Deliberately NOT suppliable via ctx: a
  // template that tells a customer where to send money must never have that
  // address chosen by whichever screen happened to render it. A token
  // identity() cannot fill survives visibly — a bug the operator sees before
  // the customer does. Reads store.settings, so a $derived calling this
  // re-runs the moment the owner saves a new name.
  const ids = identity();
  const withIdentity = String(body || '').replace(/\{([a-z][a-z0-9_]*)\}/g, (m, t) =>
    Object.prototype.hasOwnProperty.call(ids, t) ? ids[t] : m
  );
  // CONTEXT pass — facts about the customer, supplied per send by the caller.
  return withIdentity
    .replace(/\{name\}/g,    ctx?.name    || 'there')
    .replace(/\{date\}/g,    ctx?.date    || '')
    .replace(/\{time\}/g,    ctx?.time    || '')
    .replace(/\{service\}/g, serviceInText(ctx?.service) || 'service')
    .replace(/\{total\}/g,   ctx?.total   || '');
}

// ─────────────── Send / Schedule ───────────────
// THE SMS SEND ENDPOINT. This one URL is the difference between a text
// reaching a customer and a cleaner staring at "send failed" with nothing in
// Cloud Logging to explain it, so it is worth saying what it resolves to:
// env.js's FN_BASE falls back to the compiled project and region, making this
// exactly 'https://us-central1-cwc-pro-34d0f.cloudfunctions.net/twilioSend',
// the literal that was here before. A tenant repoints it with VITE_FB_PROJECT_ID
// (or VITE_FN_BASE) and must re-verify a real send — and check the function's
// CORS allowlist carries their origin, which is a separate, server-side change.
const TWILIO_SEND_URL = fnUrl('twilioSend');

// ─── Texting without a business number ────────────────────────────────────
// A business texts from the app once it has its own texting number (set up
// by the server, recorded at settings.texting.number). Until then — and for a
// business that never wants one — a text to ONE person is handed to the
// phone's own Messages app, written and addressed, and the owner presses send
// there. Nothing is sent behind their back and nothing needs setting up.
//
// Only single, user-initiated sends opt in (`handoff: true`). Group sends,
// scheduled texts and the offline outbox cannot be handed to a phone one at a
// time, so without a number they are refused with a sentence that says why.
export function inAppTexting() {
  if (DEMO) return true;
  const t = store.settings?.texting;
  // A paused number (the CrewDocket team's platform console) sends nothing:
  // every Text button falls back to the phone until it is resumed.
  return !!(t && typeof t === 'object' && typeof t.number === 'string' && t.number.trim() && t.status !== 'suspended');
}

function onPhoneDevice() {
  try {
    if (navigator.userAgentData?.mobile === true) return true;
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  } catch { return false; }
}

/** An sms: link that opens Messages addressed and written, on iOS and Android. */
export function smsHandoffUri(phone, body) {
  const to = String(phone || '').replace(/[^\d+]/g, '');
  return `sms:${to}?&body=${encodeURIComponent(String(body || ''))}`;
}

async function handOffText(phone, body) {
  if (onPhoneDevice()) {
    try { location.href = smsHandoffUri(phone, body); return 'messages'; } catch { /* fall through */ }
  }
  try { await navigator.clipboard.writeText(body); return 'copied'; } catch { return 'none'; }
}

/** What to tell the owner after a hand-off, in place of "Sent". */
export function handoffSentence(result, phone) {
  const who = formatPhoneForHandoff(phone) || 'them';
  if (result?.handedOff === 'messages') return 'Opened in Messages — press send there.';
  if (result?.handedOff === 'copied') return `Message copied — text it to ${who} from your phone.`;
  return `Text ${who} from your phone.`;
}

export async function sendSMS({ toPhone, body, clientId = null, jobId = null, leadId = null, invoiceId = null, sender = 'v2-app', campaignId = null, scheduledFor = null, requestId = null, handoff = false }) {
  const phone = normalizePhone(toPhone);
  if (!phone) {
    throw sendError({ code: 'badnumber', cause: 'missing phone', message: "Couldn't send that text — there's no phone number on file." });
  }
  if (!body || !body.trim()) {
    throw sendError({ code: 'invalid', cause: 'empty body', message: "Couldn't send that text — there's nothing to send yet." });
  }

  // ═══ REFUSE HERE, IN ENGLISH, RATHER THAN THERE, IN HTTP ═══════════════
  // twilioSend answers a body over its ceiling with `{ok:false, error:"Body
  // too long (max 1600 chars)"}` — which this function faithfully rethrows and
  // every caller renders as its own generic "Send failed" / "Couldn't send".
  // That is a real morning lost: the day sheet hit it on every busy day and the
  // crew was told nothing they could act on.
  //
  // The check is character-for-character the server's: `.trim()` first (the
  // server trims before measuring), then `.length`, which is UTF-16 code units
  // in both runtimes. Callers that can split a long body (DaySheet) do so
  // before they get here; this is the floor under everyone else, and it names
  // the overage so an operator can cut exactly that much.
  const trimmed = body.trim();
  if (trimmed.length > SERVER_BODY_LIMIT) {
    throw sendError({
      code: 'toolong', cause: 'body over limit',
      message: `Message is ${trimmed.length} characters — ${trimmed.length - SERVER_BODY_LIMIT} over the ${SERVER_BODY_LIMIT}-character limit for one text. Shorten it and send again.`
    });
  }

  if (!inAppTexting()) {
    if (scheduledFor) {
      throw sendError({ code: 'no-number', cause: 'no business number: schedule',
        message: "Scheduling a text needs your business texting number, which isn't set up yet." });
    }
    if (handoff) {
      const how = await handOffText(phone, trimmed);
      return { ok: true, handedOff: how, queued: false };
    }
    throw sendError({ code: 'no-number', cause: 'no business number',
      message: "Texting from the app needs your business texting number, which isn't set up yet. Send this one from your phone." });
  }

  const threadId = threadIdForPhone(phone);
  const tempId   = 'pending-' + Math.random().toString(36).slice(2, 9);
  // ═══ ONE KEY PER COMPOSED MESSAGE ═══════════════════════════════════════
  // Minted here on the first attempt and carried on the pending row, so the
  // offline flush and the pane's retry re-POST the SAME key and the server's
  // sendClaims can answer a duplicate with the sid it already minted instead
  // of texting the customer twice. A deliberate "Send again" on a
  // carrier-failed bubble passes nothing and gets a fresh key: that one IS a
  // second message, on purpose.
  const claim = claimKeyFor(requestId) || tempId;

  // Sandbox: no Twilio, no Firestore — append the message locally so the
  // full compose→send→bubble loop is demoable and testable.
  if (DEMO) {
    const ms = Date.now();
    const m = {
      id: 'demo-' + Math.random().toString(36).slice(2, 9),
      direction: 'out', body: trimmed,
      ts: { toMillis: () => ms, toDate: () => new Date(ms) },
      from: 'us', to: phone,
      status: scheduledFor ? 'scheduled' : 'delivered',
      scheduledFor: scheduledFor || null,
      // Same provenance the live path posts, so a demo/test blast produces
      // bubbles that know they came from a campaign instead of a shape the
      // real one does not have.
      ...(campaignId ? { campaignId: String(campaignId) } : {}),
      ...(sender && sender !== 'v2-app' ? { sender: String(sender) } : {})
    };
    if (!demoMessages) demoMessages = new Map();
    const list = demoMessages.get(threadId) || [];
    list.push(m);
    demoMessages.set(threadId, list);
    if (comms.activeThreadId === threadId) comms.activeMessages = [...list];
    const t = comms.threads.find(x => x.id === threadId);
    if (t) { t.lastMsgAt = m.ts; t.lastMsgDirection = 'out'; t.lastMsgPreview = m.body.slice(0, 90); }
    if (scheduledFor) refoldDemoScheduled();
    return { ok: true, demo: true };
  }

  // Optimistic insert into pending list so the conversation reflects it instantly.
  comms.pendingSends.push({
    tempId, requestId: claim, threadId, toPhone: phone, body: trimmed,
    sentAt: Date.now(), status: scheduledFor ? 'scheduled' : 'sending',
    scheduledFor: scheduledFor || null
  });
  const patchPending = (fields) => {
    const i = comms.pendingSends.findIndex(p => p.tempId === tempId);
    if (i >= 0) comms.pendingSends[i] = { ...comms.pendingSends[i], ...fields };
  };

  try {
    if (scheduledFor) {
      // Reminder doc — a human fires it from the Scheduled folder; nothing
      // sends it. `from` is null because no line has sent it and none will
      // until fireStagedReminder() runs under somebody's finger; `staged`
      // says so to every reader that finds the doc.
      await addDoc(collection(db, ...orgBase(), 'threads', threadId, 'messages'), {
        org: orgBase()[1],
        direction: 'out',
        body: trimmed,
        from: null,
        to: phone,
        ts: serverTimestamp(),
        status: 'scheduled',
        staged: true,
        scheduledFor: scheduledFor,
        sentBy: sender,
        clientId, jobId, leadId, invoiceId,
        v2: true
      });
      removePending(tempId);
      return { ok: true, scheduled: true };
    }

    // Auth: attach the current user's Firebase ID token. Server verifies it
    // and uses uid/email/role from the decoded claims for the sentBy stamp.
    let idToken = await getIdToken();
    if (!idToken) {
      removePending(tempId);
      // status 401 is what kindOf() reads as a sign-out; 'auth' alone is
      // not one of its pass-through kinds.
      throw sendError({ code: 'auth', status: 401, cause: 'no id token' });
    }

    // ═══ PROVENANCE — WHY THIS TEXT EXISTS, CARRIED TO THE SERVER ═════════
    // This line used to post four keys. `leadId`, `invoiceId` and `sender`
    // were accepted by the signature above, filled in by real callers, and
    // then dropped on the floor here — so a message doc could never say which
    // lead it was about, which invoice it was chasing, or that it was one of
    // 229 identical texts from a blast. In the thread a campaign send was
    // pixel-identical to something Sam typed, and "did that blast make money"
    // had no record to read. It was inferred from clocks instead.
    //
    // OMITTED, NOT NULL. Every key is spread in only when it has a value, so
    // an ordinary send posts exactly the shape it posted before and nothing on
    // the wire grows. The scheduled-send branch above already writes all four
    // to the message doc; this brings the live path level with it.
    //
    // BACKWARD COMPATIBLE IN BOTH DIRECTIONS. An older deployed twilioSend
    // ignores keys it does not destructure, so a new client against an old
    // function still sends. A new function reading an old client's four-key
    // body simply finds these undefined and writes nothing. Messages already
    // on disk have none of these fields and every reader must keep treating
    // their absence as "unknown", never as "not a campaign".
    //
    // `sender` is written only when it is NOT the 'v2-app' default, because
    // "a person typed this in the composer" is the overwhelming majority and
    // does not need a field. Read an absent `sender` as exactly that.
    //
    // `requestId` rides the same way: the server that knows it dedupes on it,
    // the server that does not ignores it.
    const provenance = {
      ...(leadId    != null && leadId    !== '' ? { leadId } : {}),
      ...(invoiceId != null && invoiceId !== '' ? { invoiceId } : {}),
      ...(campaignId ? { campaignId: String(campaignId) } : {}),
      ...(sender && sender !== 'v2-app' ? { sender: String(sender) } : {}),
      requestId: claim
    };
    const post = (token) => fetch(TWILIO_SEND_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify({ toPhone: phone, body: body.trim(), clientId, jobId, ...provenance })
    });
    let res;
    try {
      res = await post(idToken);
    } catch (netErr) {
      // Fetch threw before reaching the function. TWO very different worlds
      // land here and they must not share a message:
      //
      //   1. THE PHONE HAS NO SIGNAL (navigator.onLine false) — the normal
      //      job-site case. The bubble stays as a queued pending (status
      //      'queued', netFail marker) and flushNetFailed() below re-posts it
      //      under the same requestId the moment the 'online' event fires.
      //      This is NOT a failure and does not throw: the caller gets
      //      { ok:true, queued:true } and says so in grey, not red.
      //   2. The function genuinely isn't reachable while online — deploy /
      //      DNS / CORS. The operator reads "the texting service isn't
      //      answering"; the deploy hint goes to the console, where the
      //      person who can act on it will look.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        patchPending({ status: 'queued', netFail: true, error: null });
        return { ok: true, queued: true, tempId };
      }
      removePending(tempId);
      const hint = 'twilioSend is not reachable from this origin (deploy, DNS or CORS): ' + String(netErr?.message || netErr);
      console.error('[comms] ' + hint);
      const e = sendError({ code: 'service', cause: String(netErr?.message || netErr) });
      e.detail = hint;
      throw e;
    }
    // ═══ ONE REFRESH ON 401, THEN THE HONEST SENTENCE ═══════════════════════
    // A token can go stale between the read above and the server's check
    // (role claims changed, an hour ticked over). One forced refresh and the
    // same body under the same requestId; a second 401 is a real sign-out.
    if (res.status === 401) {
      let fresh = null;
      try { fresh = await auth.currentUser?.getIdToken(true); } catch (_) { fresh = null; }
      if (fresh) {
        idToken = fresh;
        try { res = await post(idToken); } catch (_) { /* fall through to the status branch */ }
      }
    }
    // Tolerates both wire shapes: the old `{ok:false, error}` and the new
    // `{ok:false, error, code, twilioStatus}`. A dedupe answer
    // `{ok:true, sid, status:'queued', dedup:true}` is an ordinary ok.
    const json = await res.json().catch(() => ({}));
    if (res.status === 404) {
      removePending(tempId);
      const hint = 'twilioSend answered 404: the function is not deployed on this project';
      console.error('[comms] ' + hint);
      const e = sendError({ code: 'service', status: 404, cause: json.error || 'HTTP 404' });
      e.detail = hint;
      throw e;
    }
    if (!json.ok) {
      removePending(tempId);
      const twilioCode = Number(json.code) || null;
      const kind = twilioKind(twilioCode)
        || (res.status === 401 ? 'auth'
          : res.status === 403 ? 'permission'
          : (res.status === 404 || res.status === 503) ? 'service'
          : null);
      throw sendError({
        code: kind, twilioCode, status: res.status,
        cause: json.error || ('HTTP ' + res.status)
      });
    }
    // Mark the pending with its real Twilio sid so the message-snapshot
    // reconciler can swap it out atomically (no double-bubble flash).
    patchPending({ status: 'sent', sid: json.sid, error: null });
    return json;
  } catch (e) {
    // Mark the pending one as failed so the UI can surface a retry. `error`
    // is the sentence on e.message, never the wire text — that goes to the
    // console, where the person who can act on it will look.
    patchPending({ status: 'failed', error: e.message });
    console.warn('[comms] send failed: ' + (e.cause || e.message));
    throw e;
  }
}

function removePending(tempId) {
  const i = comms.pendingSends.findIndex(p => p.tempId === tempId);
  if (i >= 0) comms.pendingSends.splice(i, 1);
}

// ─── The offline outbox flush ──────────────────────────────────────────────
// Pendings that never left for LACK OF SIGNAL (netFail, stamped above) send
// themselves when connectivity returns — the job-site dead-zone case. Only
// netFail rows flush: a server reject ("body too long", STOP'd number) would
// fail identically on retry and correctly stays a manual-retry bubble.
// Serial, oldest first, so a multi-message backlog lands in the order it was
// written. Each row is pulled from pendingSends BEFORE resending — sendSMS
// mints a fresh pending for the attempt, so there is no double-bubble — and
// the resend carries the row's ORIGINAL requestId, so a first attempt that
// did leave (response lost, not request) is answered as a duplicate by the
// server instead of texting the customer again.
let flushingNetFailed = false;
async function flushNetFailed() {
  if (flushingNetFailed) return;
  flushingNetFailed = true;
  try {
    while (true) {
      const p = comms.pendingSends.find(x => x.netFail);
      if (!p) break;
      removePending(p.tempId);
      const t = comms.threads.find(x => x.id === p.threadId);
      try {
        const r = await sendSMS({
          toPhone: p.toPhone || t?.phone,
          body: p.body,
          clientId: t?.matchedKind === 'client' ? t?.matchedId : null,
          leadId:   t?.matchedKind === 'lead'   ? t?.matchedId : null,
          sender: 'v2-offline-flush',
          requestId: p.requestId
        });
        // Signal flapped: the resend is queued again under a new pending.
        // Stop here rather than spin on it; the next 'online' event resumes.
        if (r?.queued) break;
      } catch (e) {
        // Still failing (signal flapped, or a real reject surfaced now that
        // the wire works). sendSMS has already marked its own new pending;
        // stop the loop so a dead connection doesn't spin through the rest.
        break;
      }
    }
  } finally {
    flushingNetFailed = false;
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { flushNetFailed(); });
}

// ─────────────── Thread actions ───────────────
export async function pinThread(threadId, value = true) {
  await updateDoc(doc(db, ...orgBase(), 'threads', threadId), { pinned: !!value });
}
export async function snoozeThread(threadId, untilMs) {
  await updateDoc(doc(db, ...orgBase(), 'threads', threadId), { snoozedUntil: untilMs || null });
}
export async function archiveThread(threadId, value = true) {
  await updateDoc(doc(db, ...orgBase(), 'threads', threadId), { archived: !!value });
}
export async function markResolved(threadId, value = true) {
  // Zero every numeric unread key so per-owner counts also reset — the same
  // rule markThreadRead() writes, so the two paths can never drift.
  const t = comms.threads.find(x => x.id === threadId);
  await updateDoc(doc(db, ...orgBase(), 'threads', threadId), {
    resolved: !!value,
    unread: zeroedUnread(t?.unread)
  });
}

// Internal notes — visible to admins only, never sent to Twilio.
// Stored as a message-subcollection doc with direction='note'.
export async function addInternalNote(threadId, body, author = null) {
  if (!threadId || !body || !body.trim()) throw new Error('Note body required');
  await addDoc(collection(db, ...orgBase(), 'threads', threadId, 'messages'), {
    org: orgBase()[1],
    direction: 'note',
    body: body.trim(),
    ts: serverTimestamp(),
    author: author || 'admin',
    v2: true
  });
}

/**
 * Delete an internal note. ONLY a note: the message must be in the open
 * thread and carry direction 'note' — a sent or received text is a record
 * of what a customer was told and is never deleted from here.
 */
export async function deleteInternalNote(threadId, msgId) {
  if (!threadId || !msgId) {
    throw new Error("That note isn't here any more — it was already deleted.");
  }
  const m = comms.activeMessages.find(x => x.id === msgId);
  if (!m || m.direction !== 'note') {
    throw new Error('Only an internal note can be deleted — a sent or received text stays.');
  }
  if (DEMO) {
    const list = demoMessages?.get(threadId) || [];
    const i = list.findIndex(x => x.id === msgId);
    if (i >= 0) list.splice(i, 1);
    if (comms.activeThreadId === threadId) comms.activeMessages = [...list];
    return;
  }
  await deleteDoc(doc(db, ...orgBase(), 'threads', threadId, 'messages', msgId));
}

// ─────────────── Smart replies ───────────────
// Quick one-tap replies surfaced above the composer. Per-context aware.
//
// These render as their own button label, so each one is doing two jobs: it
// has to read as a chip AND stand on its own as a whole sent message. Keep
// them short, complete sentences — no fragments like "Confirming for
// tomorrow" that land in someone's phone as half a thought. No internal
// shorthand either: a stranger does not know what "CWC" is.
//
// ASCII HYPHENS for the same reason DEFAULT_TEMPLATES uses them: applySmartReply
// drops the chip's text into the composer verbatim, so every string here is a
// sent SMS body and an em dash in one doubles its price.
export const SMART_REPLIES = {
  // Each client line says WHEN it fits. They used to show on every client
  // conversation in this order, so the first thing offered under a complaint
  // about streaky windows was "On our way now." The pane shows only the
  // lines the moment calls for (ConversationPane smartRepliesForActive).
  // No apostrophes in these comments: the encoding test scans this block.
  client: [
    { when: 'sorry',    text: "So sorry about that - we'll make it right. When can we come back?" },
    { when: 'today',    text: "On our way now." },
    { when: 'today',    text: "Running about 15 min behind - sorry." },
    { when: 'done',     text: "All done for today - thanks!" },
    { when: 'tomorrow', text: "Confirmed for tomorrow, see you then." },
    { when: 'any',      text: "Thanks!" },
    { when: 'booked',   text: "Sorry - can we move this to another day?" }
  ],
  lead: [
    "Thanks for reaching out - happy to help.",
    "What day works best for a quote?",
    "What's the address? I'll price it up.",
    "We're booking about two weeks out."
  ],
  // `unknown` is a getter, not a frozen array: the intro chip names the owner
  // and the business, and those are settings-backed (business.js) — a second
  // operator must never introduce themselves as somebody else. With an empty
  // settings map the resolvers return today's compiled literals, so the chip
  // is byte-identical for the current business. Reading it inside a $derived
  // tracks store.settings like any other read, so the chip re-renders the
  // moment the owner saves a new name.
  get unknown() {
    return [
      "Hi, sorry - who's this?",
      "Thanks - can you tell me a bit more?",
      `Hi, it's ${ownerFirstName()} from ${businessName()} - how can I help?`
    ];
  }
};

// Find or create a thread for an outbound first-message to a phone that
// doesn't have one yet (rare; usually inbound creates it).
export async function ensureThreadForPhone(phone) {
  const e164 = normalizePhone(phone);
  if (!e164) return null;
  const id = threadIdForPhone(e164);
  const ref = doc(db, ...orgBase(), 'threads', id);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      phone: e164,
      createdAt: serverTimestamp(),
      matchedKind: 'unknown',
      lastMsgAt: serverTimestamp()
    }, { merge: true });
  }
  return id;
}

// ─────────────── Derived utilities ───────────────
// Find a thread by matched client/lead id (helpful from drills).
export function threadForClient(clientId) {
  if (clientId == null) return null;
  return comms.threads.find(t => t.matchedKind === 'client' && t.matchedId === clientId) || null;
}
export function threadForLead(leadId) {
  if (leadId == null) return null;
  return comms.threads.find(t => t.matchedKind === 'lead' && t.matchedId === leadId) || null;
}
export function threadForPhone(phone) {
  const id = threadIdForPhone(normalizePhone(phone));
  return comms.threads.find(t => t.id === id) || null;
}
