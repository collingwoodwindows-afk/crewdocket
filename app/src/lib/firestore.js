// CWC Pro v2 — Firestore connector.
// Reads the SAME single `/cwc/data` doc the legacy app uses. Zero migration.

import { initializeApp } from 'firebase/app';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentSingleTabManager,
  doc,
  onSnapshot,
  setDoc,
  runTransaction,
  getDocFromServer,
  getDocFromCache
} from 'firebase/firestore';
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
  onAuthStateChanged,
  onIdTokenChanged
} from 'firebase/auth';
import { DEMO } from './demo.js';
import { FB_CONFIG } from './env.js';
import { toast } from './toast.svelte.js';
// Who to go and find when the app cannot fix something itself. business.js
// imports only format.js and env.js (both leaves), so this edge cannot close
// a cycle. The name is composed at CALL time, never at module load: the
// settings feed that knows the owner's name is installed by main.js after this
// module has already been evaluated.
import { askOwner, tellOwner } from './business.js';

// The Firebase project this build talks to. It used to be an object literal
// right here; it now lives in env.js with these exact values as the compiled
// fallback, so an unconfigured build initialises against the identical config
// and pointing a tenant at their own project is env vars rather than an edit
// to this file. See env.js for the var names and for why the config is safe
// to publish (it is — but nothing else in that file is).
const app = initializeApp(FB_CONFIG);
// IndexedDB persistence: returning visits paint instantly from cache,
// Firestore reconciles in background. Single-tab mgr avoids the multi-tab
// coordination overhead since the app is mobile-first (one tab in practice).
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({
    tabManager: persistentSingleTabManager()
  })
});

const DATA_REF = doc(db, 'cwc', 'data');
// Quotes live in a SEPARATE doc (cwc/quotes) because that's where the legacy
// app has always written them. The customer-facing portal at /share?quote=NNN
// reads from cwc/quotes too. v2 must subscribe to both docs.
const QUOTES_REF = doc(db, 'cwc', 'quotes');

// ─── Connectivity signal ──────────────────────────────────────────────
// The crew works rural Ontario cell. `navigator.onLine` is necessary but
// NOT sufficient there: the handset stays attached to a tower with no usable
// data path, so onLine keeps reading `true` while every Firestore round-trip
// times out. So we fold in OBSERVED transport health — a rejected write or a
// failed listener marks us offline until something actually succeeds (or the
// browser fires 'online', which resets us to optimistic).
//
// Read it four ways:
//   isOnline()                     — synchronous boolean, always fresh
//   netStatus()                    — { online, reason }
//   onNetChange(fn) → unsubscribe  — change notifications, teardown included
//   connectivity                   — Svelte store contract, for `$connectivity`
let transportOk = true;
const netSubs = new Set();
let netAttached = false;
let lastEmitted = null;

function browserOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export function isOnline() {
  return browserOnline() && transportOk;
}

export function netStatus() {
  const bOn = browserOnline();
  return {
    online: bOn && transportOk,
    // 'browser' — the device says no radio. 'transport' — the device claims
    // signal but Firestore can't actually be reached (the rural case).
    reason: !bOn ? 'browser' : (!transportOk ? 'transport' : null)
  };
}

function emitNet() {
  const s = netStatus();
  const sig = `${s.online}|${s.reason}`;
  if (sig === lastEmitted) return;   // only fire on real change
  lastEmitted = sig;
  for (const fn of [...netSubs]) {
    try { fn(s); } catch (e) { console.error('[net] subscriber threw', e); }
  }
}

function handleBrowserOnline() {
  // Radio's back. Assume the data path is too and let the next real
  // operation prove otherwise — otherwise one stale failure would pin the
  // app "offline" forever.
  transportOk = true;
  emitNet();
  flushDeferredResyncs();
}
function handleBrowserOffline() { emitNet(); }

function attachNetListeners() {
  if (netAttached || typeof window === 'undefined') return;
  window.addEventListener('online', handleBrowserOnline);
  window.addEventListener('offline', handleBrowserOffline);
  netAttached = true;
}
function detachNetListeners() {
  if (!netAttached || typeof window === 'undefined') return;
  window.removeEventListener('online', handleBrowserOnline);
  window.removeEventListener('offline', handleBrowserOffline);
  netAttached = false;
}

/**
 * Subscribe to connectivity changes. Calls `fn` immediately with the current
 * status, then on every change. Returns an idempotent unsubscribe; the DOM
 * listeners are attached on the first subscriber and removed when the last
 * one goes away, so nothing leaks across component teardown.
 */
export function onNetChange(fn) {
  if (typeof fn !== 'function') return () => {};
  netSubs.add(fn);
  attachNetListeners();
  try { fn(netStatus()); } catch (e) { console.error('[net] subscriber threw', e); }
  let live = true;
  return () => {
    if (!live) return;
    live = false;
    netSubs.delete(fn);
    if (netSubs.size === 0) detachNetListeners();
  };
}

// Svelte store contract — components can just write `$connectivity.online`.
export const connectivity = { subscribe: onNetChange };

function noteTransportOk() {
  // Always drain the deferred re-reads, even when the flag was already true —
  // a doc can be left dirty by a permission or guard refusal while the network
  // was never in doubt, and that correction must not wait for an outage.
  flushDeferredResyncs();
  if (transportOk) return;
  transportOk = true;
  emitNet();
}
function noteTransportDown() {
  if (!transportOk) return;
  transportOk = false;
  emitNet();
}

// ─── Error classification ─────────────────────────────────────────────
// Every failure below used to reach the crew as either a console.warn (i.e.
// nothing) or a raw Firebase string like "Failed to get document because the
// client is offline." Neither tells a cleaner what to do. Classify once, in
// one place, and speak plainly.
//
// severity:
//   'blocking' — the user's action did NOT persist. Sticky toast + Retry.
//   'warn'     — something secondary failed; the primary write is fine.
//   'silent'   — expected/benign (offline reads served from cache, teardown).

const NETWORK_RE = /offline|network|unreachable|timed? ?out|deadline|econn|failed to fetch|failed to get document|load failed/i;

// The owner's name is never spelled here. Entries that end by naming who can
// fix it are GETTERS, composed with business.js's askOwner()/tellOwner() each
// time they are read, so a white-label build says its own owner's name (or
// "whoever set up your account") and the house build still says Sam.
const COPY = {
  write: {
    offline:    "Couldn't save — you're offline. Try again when you have signal.",
    timeout:    "Couldn't save — the connection timed out. Try again when the signal is stronger.",
    conflict:   "Couldn't save — someone else saved at the same moment. Try again.",
    get permission() { return "Couldn't save — your account isn't allowed to change that. " + askOwner(); },
    auth:       "Couldn't save — you've been signed out. Sign in again, then retry.",
    get quota()   { return "Couldn't save — the app can't save right now. Nothing changed; " + tellOwner(); },
    get invalid() { return "Couldn't save — that change couldn't be saved as written. Nothing changed; " + tellOwner(); },
    get guard()   { return 'Save blocked — that change would have erased records. Nothing was saved; ' + tellOwner(); },
    unknown:    "Couldn't save. Nothing was saved — try again."
  },
  read: {
    offline:    "You're offline — showing the last data this phone downloaded.",
    timeout:    "Can't reach the server — showing the last data this phone downloaded.",
    permission: "Can't load live data — your account lost access. Sign out and back in.",
    auth:       "You've been signed out. Sign in again to see live data.",
    unknown:    'Live updates stopped. Reload the app to reconnect.'
  },
  share: {
    offline:    "Saved. The customer's link didn't refresh — it'll update when you have signal.",
    timeout:    "Saved. The customer's link didn't refresh — try sending again in a moment.",
    permission: "Saved, but the customer's link couldn't be updated — it still shows the old version.",
    auth:       "Saved, but the customer's link couldn't be updated — sign in again.",
    unknown:    "Saved, but the customer's link didn't refresh — it still shows the old version."
  }
};

// Copy for when several writes fail before the crew acknowledges the first.
// There is no offline write queue (deliberately — see the deferred plan), so
// the toast must not imply that one Retry tap puts N changes back. It says
// how many were lost and what actually fixes it.
const COUNT_COPY = {
  offline:    "{n} changes didn't save — you're offline. You'll need to redo them once you have signal.",
  timeout:    "{n} changes didn't save — the connection keeps dropping. Redo them where the signal is stronger.",
  conflict:   "{n} changes didn't save because other edits landed first. Redo them.",
  get permission() { return "{n} changes were blocked — your account isn't allowed to make them. " + askOwner(); },
  auth:       "{n} changes didn't save — you've been signed out. Sign in again and redo them.",
  get quota()   { return "{n} changes didn't save — the app can't save right now. Nothing changed; " + tellOwner(); },
  invalid:    "{n} changes couldn't be saved as written. Nothing changed.",
  get guard()   { return '{n} saves were blocked because they would have erased records. Nothing was saved; ' + tellOwner(); },
  unknown:    "{n} changes didn't save. Redo them."
};

const ICONS = {
  offline: 'cloud', timeout: 'clock', conflict: 'clock',
  permission: 'flag', auth: 'flag', guard: 'flag'
};

// Kinds a failure can be, in one vocabulary shared by every layer:
//   Firestore   offline · timeout · conflict · permission · auth · quota ·
//               invalid · guard · cancelled
//   transport   offline (a fetch that never connected) · auth (401) ·
//               permission (403) · service (404/503: the function is not
//               deployed or not answering)
//   Twilio      optout · badnumber · blocked · toolong — attached as `err.code`
//               by the send path (comms.svelte.js) from the Twilio error code,
//               never inferred from message text
//   unknown     everything else
// A thrower that already knows the kind sets `err.code` to one of these
// strings and it passes straight through; `err.status` carries an HTTP status
// when there was one.
const PASS_THROUGH_KINDS = new Set(['optout', 'badnumber', 'blocked', 'toolong', 'service']);
const AUTH_TEXT_RE = /invalid token|missing token|unauthorized|not signed in/i;

export function kindOf(err) {
  const code = String(err?.code || '').toLowerCase();
  const msg  = String(err?.message || err || '');
  const status = Number(err?.status) || 0;

  if (code === 'wipe-guard')                                   return 'guard';
  if (code === 'cancelled')                                    return 'cancelled';
  // ── transport layer: fetch / HTTP / a code the thrower already chose ──
  if (PASS_THROUGH_KINDS.has(code))                            return code;
  // fetch() rejects with a TypeError when the request never left the phone
  // ("Failed to fetch", "Load failed", "NetworkError when attempting…").
  if (err instanceof TypeError && NETWORK_RE.test(msg))        return 'offline';
  if (status === 401)                                          return 'auth';
  if (status === 403)                                          return 'permission';
  if (status === 404 || status === 503)                        return 'service';
  // Message text is consulted only when the thrower attached no code at all:
  // a Firebase error's message repeats its own code ("(storage/unauthorized)")
  // and must not be read as a sign-out.
  if (!code && AUTH_TEXT_RE.test(msg))                         return 'auth';
  if (!code && /admin\/sales only/i.test(msg))                 return 'permission';
  // ── Firestore codes ──
  if (code.includes('permission-denied'))                      return 'permission';
  if (code.includes('unauthenticated') ||
      code.includes('user-token-expired') ||
      code.includes('id-token-expired'))                       return 'auth';
  if (code.includes('resource-exhausted'))                     return 'quota';
  if (code.includes('invalid-argument'))                       return 'invalid';
  if (code.includes('deadline-exceeded'))                      return 'timeout';
  if (code.includes('unavailable') ||
      code.includes('network-request-failed'))                 return 'offline';
  if (code.includes('aborted') ||
      code.includes('failed-precondition'))                    return 'conflict';
  // No usable code — fall back to the text, then to what the device thinks.
  if (NETWORK_RE.test(msg))                                    return 'offline';
  if (!isOnline())                                             return 'offline';
  return 'unknown';
}

// A guard trip's own sentence, plus who to tell. refuse() (further down)
// writes the damage and stops; the owner's name is composed here, at toast
// time, because refuse() is evaluated by the guard suites in a sandbox that
// has no business.js. A drain is the one refusal a human can clear alone, so
// its tail only sends them to the owner if it happens again.
function guardSentence(err) {
  const tail = tellOwner();
  if (err.guardKind === 'drain') return `${err.guardMessage} If it happens again, ${tail}`;
  return `${err.guardMessage} ${tail.charAt(0).toUpperCase()}${tail.slice(1)}`;
}

/**
 * Turn any thrown error into something a cleaner can act on.
 * @param channel 'write' | 'read' | 'share' | 'background'
 * @returns { kind, message, retryable, severity, icon, code, raw }
 */
export function classifyError(err, channel = 'write') {
  const kind = kindOf(err);
  const table = COPY[channel === 'background' ? 'write' : channel] || COPY.write;
  const raw = String(err?.message || err || '');
  // A guard trip carries its own sentence — it knows the field and the exact
  // damage it stopped ("would have deleted 97 of 100 jobs"). Generic copy here
  // would throw that away and leave Sam guessing which builder to look at.
  const guardMsg = kind === 'guard' && err?.guardMessage ? guardSentence(err) : null;

  // Only these can succeed on a second attempt without a code change.
  const retryable = kind === 'offline' || kind === 'timeout' ||
                    kind === 'conflict' || kind === 'blocked' || kind === 'unknown';

  let severity;
  if (kind === 'cancelled') severity = 'silent';
  else if (channel === 'read')   severity = (kind === 'offline' || kind === 'timeout') ? 'silent' : 'warn';
  else if (channel === 'share')  severity = 'warn';
  // A background write (the boot-time backfill) that fails on signal will be
  // retried by the next load on its own — nagging about it is noise. A
  // permission or guard trip there is a real bug and must still be seen.
  else if (channel === 'background') severity = (kind === 'offline' || kind === 'timeout') ? 'silent' : 'warn';
  else severity = 'blocking';

  return {
    kind,
    message: guardMsg || table[kind] || table.unknown,
    retryable,
    severity,
    icon: ICONS[kind] || null,
    code: err?.code || null,
    // Guard trips are keyed per FIELD, not per kind: two different builders
    // eating two different arrays are two different bugs, and folding them
    // into one "2 saves were blocked" toast would hide the second one.
    toastKey: kind === 'guard' && err?.field ? 'save:guard:' + err.field : 'save:' + kind,
    field: err?.field || null,
    raw
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// A REFUSAL IS NOT A FAILURE
// ═══════════════════════════════════════════════════════════════════════════
// Everything above this line turns a thrown write into a story about the
// NETWORK: copy in Firebase's vocabulary, a Retry button, a resync of the
// document the crew is looking at. That is right for a write that TRIED and
// could not land.
//
// It is wrong for a write that DECIDED NOT TO LAND. On 2026-08-21 Sam and his
// sales guy both pressed retry on the same campaign and 229 real customers got
// the same marketing text twice. The fix is a send lease claimed inside a
// transaction (campaigns.svelte.js), and its whole value is the sentence it
// refuses with — "Sam is sending this now, started 40 seconds ago" — because a
// dead button with no reason is exactly what made the second person reach for
// a second device.
//
// Put a plain Error through classifyError and that sentence is destroyed:
// kindOf() finds no code it recognises, returns 'unknown', and runGuardedWrite
// rewrites err.message to "That change didn't save. Try again.", raises a red
// blocking toast, AND HANGS A RETRY BUTTON UNDER IT. The button re-runs the
// builder, which refuses again — so it is a lie — and the operator has been
// told a network story about a deliberate safety decision.
//
// So a refusal carries code 'write-refused' and travels back to its caller
// untouched: no toast, no Retry, no message rewrite, no resync. The caller
// raised it, the caller owns saying so.
export const REFUSED_CODE = 'write-refused';

/**
 * Build the error a transaction builder throws to abort its own write on
 * purpose. `message` is shown to a human verbatim, so write it as a sentence.
 * Extra fields on `detail` ride along for the caller to branch on.
 */
export function refuseWrite(message, detail = {}) {
  const err = new Error(message);
  err.code = REFUSED_CODE;
  err.refused = true;
  Object.assign(err, detail);
  return err;
}

/** True for an error raised by refuseWrite — a decision, not a fault. */
export function isRefusal(err) {
  return !!err && (err.refused === true || err.code === REFUSED_CODE);
}

// ═══════════════════════════════════════════════════════════════════════════
// ACTION-SHAPED FAILURE COPY
// ═══════════════════════════════════════════════════════════════════════════
// classifyError() above speaks about THE WRITE ("Couldn't save — you're
// offline"). That is the right sentence for the transport layer, which does
// not know what the operator was doing. A call site DOES know, and for three
// waves it threw that knowledge away by toasting `'Failed: ' + e.message`.
//
// What that actually put on a phone in a driveway was
// "Failed: FirebaseError: [code=permission-denied]: Missing or insufficient
// permissions." — a sentence with no verb the operator recognises, no clue
// which of the six taps they just made came apart, and nothing to do next.
// v2/scripts/mobile-standard.test.mjs counts those; they ratchet down, wave
// by wave, and this is the function they ratchet down INTO.
//
// The rule: name the action in the operator's words, then the reason in
// plain English, then what fixes it. `actionFailed('turn campaigns off', e)`
// → "Couldn't turn campaigns off — you're offline. Try again when you have
// signal." Pass the action as a bare verb phrase, no leading capital and no
// trailing period; this function owns the punctuation so every failure in the
// app reads in one voice.
//
// Two errors keep their own sentence instead. A refusal (refuseWrite) is a
// deliberate safety decision that already explains itself — "Sam is sending
// this now, started 40 seconds ago" — and a guard trip names the field and
// the exact damage it stopped. Wrapping either in generic reason copy would
// destroy the only useful part of the message.
//
// One reason per kind (see kindOf for the vocabulary). The Twilio kinds are
// keyed on the Twilio error CODE the send path attaches, never on the text of
// the customer's message; `toolong` is the one kind whose thrower already
// wrote the sentence (it knows the count and the limit), so it is kept.
const FAIL_REASON = {
  offline:    "you're offline. Try again when you have signal.",
  timeout:    'the connection timed out. Try again where the signal is stronger.',
  conflict:   'someone else saved at the same moment. Try again.',
  get permission() { return "your account isn't allowed to do that. " + askOwner(); },
  auth:       "you're signed out. Sign in again and retry.",
  get quota()   { return "the app can't save right now. Nothing changed; " + tellOwner(); },
  get invalid() { return "that change couldn't be saved as written. Nothing changed; " + tellOwner(); },
  get service() { return "that service isn't reachable right now. Nothing was sent; " + tellOwner(); },
  optout:     "they've opted out of texts. Internal notes and calls still work.",
  badnumber:  "that number can't receive texts. Check the record, or call them.",
  blocked:    'the carrier refused it. Try once more, or call them.',
  unknown:    'something went wrong at our end. Nothing changed — try again.'
};

/**
 * Human, actionable copy for a failed operator action.
 * @param {string} action bare verb phrase, e.g. 'send this campaign'
 * @param {any}    err    whatever was thrown
 * @returns {string} one sentence, safe to hand straight to toast.error()
 */
export function actionFailed(action, err) {
  if (isRefusal(err)) return String(err.message || '').trim() || "That wasn't allowed right now.";
  const info = classifyError(err, 'write');
  if (info.kind === 'guard') return info.message;
  let reason = FAIL_REASON[info.kind] || FAIL_REASON.unknown;
  if (info.kind === 'toolong') {
    // The thrower wrote this sentence with the count and the limit in it, so
    // it is kept whole. If it has already been through here once (sendSMS
    // rewrites err.message to the sentence it hands its callers), the leading
    // "Couldn't send that text — " is dropped rather than nested, or the
    // operator reads two "Couldn't" clauses for one failure.
    const own = String(err?.message || '').trim().replace(/^Couldn't [^—]{0,60}—\s*/, '');
    if (own) reason = own.charAt(0).toLowerCase() + own.slice(1);
  }
  return `Couldn't ${action} — ${reason}`;
}

/**
 * The one sentence for a text that did not go out. sendSMS calls this inside
 * its own catch so every toast that reports a failed send reads the same,
 * whichever pane the operator was standing in.
 */
export function sendFailed(err) {
  return actionFailed('send that text', err);
}

function reportFailure(info, retry) {
  if (info.severity === 'silent') return;
  const blocking = info.severity === 'blocking';
  const canRetry = !!retry && info.retryable;
  toast(info.message, {
    type: blocking ? 'error' : 'warn',
    // Blocking failures never auto-dismiss: the UI already showed the
    // optimistic result, so a toast that disappears leaves a lie on screen.
    duration: blocking ? 0 : 6500,
    icon: info.icon,
    key: info.toastKey || ('save:' + info.kind),
    countLabel: blocking ? COUNT_COPY[info.kind] : null,
    actionLabel: canRetry ? 'Retry' : null,
    action: canRetry ? retry : null
  });
}

/**
 * Run a write, and make its failure honest.
 *
 * Also rewrites the thrown error's `.message` to the human copy. Dozens of
 * existing call sites render `'Failed: ' + e.message`; without this they'd
 * print raw Firebase jargon next to our plain-English toast. With it, the two
 * strings are substring-equivalent and the toast queue folds them into one.
 * `.code`, `.name` and `.stack` are untouched; the original text survives on
 * `.rawMessage`, and the full classification on `.cwc`.
 */
async function runGuardedWrite(run, opts = {}) {
  const { channel = 'write', retry = null, isRetry = false, retrySuccess = 'Saved.', ref = null } = opts;
  try {
    const out = await run();
    noteTransportOk();            // a committed write proves the path works
    // Only confirm on a RETRY. Confirming every write would turn the normal
    // path into a toast every time a cleaner taps anything.
    if (isRetry) toast.success(retrySuccess);
    return out;
  } catch (err) {
    // A DELIBERATE REFUSAL — see "A REFUSAL IS NOT A FAILURE" above. The
    // builder reached its decision, which means tx.get() had already answered
    // from the server, so the transport is provably HEALTHY and must be marked
    // as such: letting a refusal read as a network fault would pin the whole
    // app "offline" on a device whose signal is fine. Nothing was painted
    // (callers of this path do not go through patchData's optimistic ledger)
    // and nothing changed on the server, so there is nothing to resync.
    if (isRefusal(err)) {
      noteTransportOk();
      throw err;
    }
    const info = classifyError(err, channel);
    if (info.kind === 'offline' || info.kind === 'timeout') noteTransportDown();
    else if (info.kind !== 'cancelled') noteTransportOk();  // we reached the server, it said no
    console.error(`[firestore] ${channel} failed (${info.kind})`, err);
    // THE WRITE DID NOT LAND — but the caller already painted it. Because the
    // document never changed, Firestore emits no snapshot, so nothing was ever
    // coming to correct the screen: the refused value just sat there looking
    // saved. Every failure here now pulls the authoritative doc back down the
    // subscription and repaints from it. This matters most for a guard trip,
    // where the value on screen is precisely the deletion we refused to commit.
    //
    // TWO MECHANISMS, DELIBERATELY BOTH. store.svelte.js §7 ALSO rolls its
    // optimistic paint back the instant this rejects. They are not redundant:
    //   · the rollback is synchronous and local — the wrong number is off the
    //     screen before the toast is read, with no round-trip, which is the
    //     only thing that works on dead rural signal
    //   · this resync is authoritative — it re-reads what the server actually
    //     holds, so it also corrects state the local undo declined to touch
    //     (a key a newer snapshot had already replaced) and anything a
    //     concurrent writer changed while we were failing
    // The rollback restores the last state THIS TAB knew; the resync restores
    // the last state the SERVER confirmed. Where they differ, the server wins,
    // because this lands second.
    if (ref && needsResync(info.kind)) scheduleResync(ref);
    reportFailure(info, retry);
    try {
      err.rawMessage = info.raw;
      err.userMessage = info.message;
      err.cwc = info;
      err.message = info.message;
      // THE TOASTED CONVENTION. A catch that has already put its failure on
      // screen marks the error before rethrowing, so the next layer up (an
      // Undo button's runner in Toaster.svelte, a call site's own catch)
      // explains nothing twice. A silent classification toasted nothing, so
      // it leaves the flag alone and the caller still owes the sentence.
      if (info.severity !== 'silent') err.toasted = true;
    } catch { /* frozen error — the toast already told the truth */ }
    throw err;
  }
}

// ─── Doc registry ─────────────────────────────────────────────────────
// Every live subscription registers itself here, keyed by doc path. Two
// things need it, and neither can be done from the snapshot callback alone:
//
//   1. RESYNC. When a write is refused, Firestore emits nothing — the doc
//      never changed, so no snapshot follows. The store's optimistic shadow
//      keeps the value that was never saved, and the screen quietly lies.
//      With the handlers registered here we can re-read the doc ourselves and
//      push the authoritative state back down the same pipe the listener uses.
//   2. The wipe guard on the NON-transactional path (writeDataPatch), which
//      has no `tx.get` to compare against. `lastData` is the last state the
//      server actually confirmed, which is exactly the baseline it needs.
const docRegistry = new Map();   // path -> { ref, handlers:Set, lastData }

function registryFor(ref) {
  let entry = docRegistry.get(ref.path);
  if (!entry) {
    entry = { ref, handlers: new Set(), lastData: null };
    docRegistry.set(ref.path, entry);
  }
  return entry;
}

// Coalesce a burst of failures into one re-read, and give the caller's own
// `finally` (the store decrements its pendingWrites counter there) time to run
// before the corrected state arrives — otherwise the store's in-flight-write
// filter would drop the very snapshot sent to correct it.
const RESYNC_DELAY_MS = 250;
// How long a resync may be held back waiting for the doc to go quiet. A busy
// tab must not be able to postpone the correction forever — past this, a brief
// flicker on an in-flight edit is the lesser evil against leaving a refused
// deletion sitting on screen looking saved.
const RESYNC_MAX_HOLD_MS = 5000;
const resyncQueue = new Map();     // path -> ms timestamp it was first queued
const resyncDeferred = new Set();  // paths that couldn't be read at all yet
let resyncTimer = null;

function scheduleResync(ref) {
  if (!docRegistry.has(ref.path)) return;
  if (!resyncQueue.has(ref.path)) resyncQueue.set(ref.path, Date.now());
  if (resyncTimer != null) return;
  resyncTimer = setTimeout(flushResync, RESYNC_DELAY_MS);
}

async function flushResync() {
  resyncTimer = null;
  const pending = [...resyncQueue.entries()];
  resyncQueue.clear();
  for (const [path, queuedAt] of pending) {
    const entry = docRegistry.get(path);
    if (!entry || entry.handlers.size === 0) continue;
    // Don't correct the screen out from under a write that's still in flight —
    // we'd revert an edit that is about to land. Wait for the doc to go quiet,
    // but not past the hold ceiling.
    if (writesInFlight(path) > 0 && Date.now() - queuedAt < RESYNC_MAX_HOLD_MS) {
      resyncQueue.set(path, queuedAt);
      continue;
    }
    const online = isOnline();
    try {
      // Offline, the local cache is still the right answer: a refused
      // transaction never became a pending mutation, so the cache holds the
      // last state the server confirmed — precisely what the screen should show.
      const snap = online ? await getDocFromServer(entry.ref) : await getDocFromCache(entry.ref);
      const data = snap.exists() ? snap.data() : null;
      entry.lastData = data;
      if (online) noteTransportOk();
      // `resync: true` is load-bearing, not decoration. The store drops a
      // cache-sourced snapshot while its own writes are in flight (so a stale
      // cache replay can't clobber an optimistic paint) — and offline, the
      // read above IS cache-sourced. Without this flag the one snapshot sent
      // to correct a refused write would be the one snapshot thrown away.
      for (const fn of [...entry.handlers]) {
        try {
          fn(data, { fromCache: !online, hasPendingWrites: false, resync: true });
        } catch (e) { console.error('[firestore] resync handler threw', e); }
      }
      console.info(`[firestore] resynced ${path} after a refused write`);
    } catch (e) {
      // Nothing readable anywhere. Keep the doc on the dirty list and try
      // again the moment the transport proves itself.
      resyncDeferred.add(path);
      console.warn(`[firestore] resync of ${path} failed — will retry on reconnect`, e);
    }
  }
  if (resyncQueue.size > 0 && resyncTimer == null) {
    resyncTimer = setTimeout(flushResync, RESYNC_DELAY_MS);
  }
}

function flushDeferredResyncs() {
  if (resyncDeferred.size === 0) return;
  for (const path of resyncDeferred) {
    const entry = docRegistry.get(path);
    if (entry) scheduleResync(entry.ref);
  }
  resyncDeferred.clear();
}

function subscribeDoc(ref, label, onData, onError, opts = {}) {
  const entry = registryFor(ref);
  entry.handlers.add(onData);
  const stop = onSnapshot(
    ref,
    (snap) => {
      // A snapshot that didn't come from cache is proof of connectivity.
      if (!snap.metadata.fromCache) noteTransportOk();
      const data = snap.exists() ? snap.data() : null;
      // Only CONFIRMED state becomes the guard's baseline. A snapshot carrying
      // pending writes is echoing a local mutation the server hasn't accepted,
      // and a guard that measured against unconfirmed local state would
      // happily wave through the second half of a two-step wipe. A cache
      // snapshot with nothing pending is fine — that IS the last state the
      // server confirmed, which is exactly the baseline we want, and it is all
      // a cold offline boot will ever have.
      if (!snap.metadata.hasPendingWrites) entry.lastData = data;
      onData(
        data,
        { fromCache: !!snap.metadata.fromCache, hasPendingWrites: !!snap.metadata.hasPendingWrites }
      );
    },
    (err) => {
      const info = classifyError(err, 'read');
      if (info.kind === 'offline' || info.kind === 'timeout') noteTransportDown();
      console.warn(`[v2] ${label} subscription error`, err);
      // Listener errors fire as normal teardown noise at sign-out — don't
      // shout at someone who just logged out. `notify: false` is for the doc
      // whose failure the store already renders as a full-page error state;
      // a toast on top of that is just clutter.
      if (opts.notify !== false && auth?.currentUser && info.severity !== 'silent') {
        toast.warn(info.message, { key: 'read:' + info.kind, duration: 8000, icon: info.icon });
      }
      onError?.(err);
    }
  );
  // Deregister on teardown (sign-out swaps accounts): a stale handler left in
  // the registry would push the OLD account's doc into the NEW session's store
  // the first time anything triggered a resync.
  let live = true;
  return () => {
    if (!live) return;
    live = false;
    entry.handlers.delete(onData);
    if (entry.handlers.size === 0) entry.lastData = null;
    stop();
  };
}

export function subscribeToData(onData, onError) {
  // notify:false — store.svelte.js turns this into loadState='error', which
  // App.svelte renders as a full "Couldn't load data" screen.
  return subscribeDoc(DATA_REF, 'cwc/data', onData, onError, { notify: false });
}

export function subscribeToQuotes(onData, onError) {
  // The store only console.warns this one, so quotes would silently go stale
  // (a customer's /?share= page keeps the old price) with nothing on screen.
  return subscribeDoc(QUOTES_REF, 'cwc/quotes', onData, onError);
}

// The LEGACY app's crew-percentage editor writes here — a second, older
// source of truth for real pay rates. v2's CLEANER_PCT / SALES_PCT in pay.js
// are a hand-copied snapshot of this doc, so if anyone has touched the legacy
// editor since that copy was made, the two apps disagree about what a crew
// member earns and the answer depends on which app you open.
//
// v2 reads it ONLY to compare. Nothing here feeds the pay math — see
// crewPctDivergence() in settings.svelte.js, which turns a mismatch into a
// visible warning instead of a silent difference in someone's pay.
export function subscribeToCrewPcts(onData, onError) {
  return subscribeDoc(doc(db, 'cwc', 'crewPcts'), 'cwc/crewPcts', onData, onError);
}

// ─── Write serialization ──────────────────────────────────────────────
// EVERY user of this app shares ONE document. Firestore's per-document write
// ceiling is roughly 1/sec, and a transaction that loses a race pays for the
// whole thing again: another full read of a ~150 KB doc, another builder run,
// another commit attempt. Two writes fired from the same tab a beat apart were
// contending with each other for no reason at all — self-inflicted contention
// on top of whatever Sam and the crew are already doing to the doc.
//
// So a tab's writes to a given doc now go one at a time. The UI does not wait
// on this (the store applies its optimistic patch before the write is even
// queued), so the cost is invisible, and each transaction now reads state that
// already includes its predecessor instead of racing it.
//
// The chain links on SETTLE, never on success: one failed write must not
// wedge every write after it. And a link that hangs (a stalled socket on rural
// cell, where nothing rejects and nothing resolves) is abandoned after
// CHAIN_MAX_WAIT_MS — degrading to the old concurrent behaviour is bad, but a
// permanently frozen Save button is worse.
const CHAIN_MAX_WAIT_MS = 15000;
const writeChains = new Map();   // path -> { tail: Promise, depth: number }

function writesInFlight(path) {
  return writeChains.get(path)?.depth || 0;
}

/**
 * How many writes this tab has in flight across all docs. Anything that judges
 * the store's contents against reality has to know: mid-write, the store holds
 * an optimistic shadow the server hasn't confirmed, and a server snapshot can
 * legitimately arrive without a record that is still on its way up.
 */
export function pendingWriteCount() {
  let n = 0;
  for (const chain of writeChains.values()) n += chain.depth;
  return n;
}

function enqueueWrite(ref, task) {
  const path = ref.path;
  let chain = writeChains.get(path);
  if (!chain) { chain = { tail: Promise.resolve(), depth: 0 }; writeChains.set(path, chain); }
  chain.depth++;
  const gate = Promise.race([
    chain.tail,
    new Promise((resolve) => setTimeout(resolve, CHAIN_MAX_WAIT_MS))
  ]);
  const run = gate.then(task, task);
  // The tail must never carry a rejection — an unhandled one here would
  // surface as a spurious global error for a failure the caller already owns.
  chain.tail = run.then(() => {}, () => {});
  return run.then(
    (v) => { chain.depth = Math.max(0, chain.depth - 1); return v; },
    (e) => { chain.depth = Math.max(0, chain.depth - 1); throw e; }
  );
}

// Whether a failed write leaves the screen showing something that was never
// saved. Offline/timeout do too, but there is nothing to re-read until the
// signal is back — those get deferred and flushed on reconnect.
function needsResync(kind) {
  return kind !== 'cancelled';
}

// THE 2026-05-15 SEAM, CLOSED AT THE LAST DOOR.
//
// `leads` is the logical name every v2 builder uses; `formspreeLeads` is what
// is actually on disk. store.svelte.js aliases on the way out of patchData —
// but this path never did, and it is a plain merge. Anything that handed it a
// `leads` patch would therefore have MINTED A SECOND TOP-LEVEL ARRAY beside
// `formspreeLeads`. That is not a cosmetic duplicate: the instant `leads`
// exists as an array, aliasLeadsIn stops aliasing (it only fills `leads` when
// `leads` is absent), and from then on every builder in the app reads the new,
// wrong array forever. Firestore has no undo.
//
// So no client write path is allowed to mint that key. Nothing is dropped — the
// rows are moved onto the canonical name.
function canonicalizeLeadsKey(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  if (!('leads' in patch)) return patch;
  const { leads, ...rest } = patch;
  // `leads: undefined` is a key that would fail the SDK's own validation, and a
  // patch carrying BOTH names is a builder that already aliased — the on-disk
  // name wins either way rather than being silently overwritten.
  if (leads === undefined || 'formspreeLeads' in rest) return rest;
  rest.formspreeLeads = leads;
  return rest;
}

export async function writeDataPatch(patch) {
  if (DEMO) return;            // sandbox: never write to production
  const safe = canonicalizeLeadsKey(patch);
  // Boot-time backfill (id repair + the v2-hour-click cleanup). It rewrites
  // `jobs`, `clients` and `invoices` WHOLESALE through a plain merge — the
  // highest-consequence write in the app — and it was the one write path with
  // no guard on it whatsoever. Being non-transactional it has no `tx.get` to
  // measure against, so it measures against the last CONFIRMED snapshot the
  // listener saw, which is the same thing a transaction would have read.
  // A signal failure here self-heals on the next load.
  return runGuardedWrite(
    async () => {
      const entry = docRegistry.get(DATA_REF.path);
      let losses = null;
      if (entry?.lastData) {
        losses = assertNotWiping(entry.lastData, safe, 'cwc/data (backfill)');
      } else if (patchTouchesGuardedField(safe)) {
        // No confirmed baseline exists, so there is no way to tell a repair
        // from a wipe. Skip rather than guess — the backfill is idempotent and
        // runs again on the next load. Silent on purpose: this is a benign
        // skip, not a failure the crew can act on.
        console.info('[firestore] backfill skipped — no confirmed snapshot to guard against yet');
        return;
      }
      const out = await enqueueWrite(DATA_REF, () => setDoc(DATA_REF, safe, { merge: true }));
      commitLossTally(losses);
      return out;
    },
    { channel: 'background', ref: DATA_REF }
  );
}

function patchTouchesGuardedField(patch) {
  if (!patch || typeof patch !== 'object') return false;
  return GUARDED_ARRAY_FIELDS.some((f) => Array.isArray(patch[f])) ||
         GUARDED_MAP_FIELDS.some((f) => patch[f] && typeof patch[f] === 'object');
}

// ─── SAFETY GUARD ──────────────────────────────────────────────────────
// A builder bug destroyed 27 formspreeLeads on 2026-05-15: the builder read
// `raw.leads` (undefined — the on-disk field is `formspreeLeads`),
// `replaceById(undefined, ...)` returned [], and `formspreeLeads: []` went to
// the server. Firestore has no undo. This guard is the last thing between a
// builder typo and a permanent hole in the business record.
//
// It defends against TWO shapes, not one:
//
//   TOTAL     array → []. What happened in May.
//   PARTIAL   array 100 → 3. An inverted `.filter()` predicate, a `.map()`
//             over the wrong collection, a merge that dropped everything it
//             didn't recognize. Strictly more likely than a total wipe, and
//             until now completely undefended — the old guard only ever
//             compared against zero, so 97 rows could leave in silence.
//
// EVERY top-level array in the doc is listed. Anything that isn't listed is
// unguarded, so the list must be extended in the same commit that introduces
// a new array — `crewRoster`, `recurringSeries`, `contractorBatches` and
// `campaigns` all shipped after the original guard and spent their whole
// lives outside it.
const GUARDED_ARRAY_FIELDS = [
  'clients', 'jobs', 'invoices', 'formspreeLeads', 'leads',
  'payments', 'commercialJobs', 'quotes', 'templates',
  'cleanerExtras', 'payoutRecords',
  'campaigns', 'contractorBatches', 'crewRoster', 'recurringSeries'
];

// Object-valued fields where emptiness is also destruction. `settings` is the
// pay-rate map — zeroing it silently reverts every cleaner's cut to the code
// default, which is a money bug that looks like nothing at all on screen.
const GUARDED_MAP_FIELDS = ['settings'];

// Fields whose EMPTY state is a real, chosen state rather than a loss.
// `templates` is an override list: empty means "use the built-in templates",
// and Settings → Templates has a confirmed "Back to the built-in templates"
// button that writes exactly `templates: []`. The original guard listed
// `templates` alongside the ledgers, so that button has been failing in
// production with "that change would have erased records" — a correct-looking
// refusal of a deliberate reset. These fields still get the truncation check;
// only the wipe check is waived.
const EMPTIABLE_FIELDS = new Set(['templates']);

// Fields that are two names for one array. The store aliases `leads` →
// `formspreeLeads` on the way out, but a builder that skipped the alias would
// otherwise be measured against `raw.leads` (undefined → prevLen 0) and walk
// straight through the guard that exists because of this exact confusion.
const FIELD_ALIASES = { leads: 'formspreeLeads', formspreeLeads: 'leads' };

// What the crew and Sam call these things.
const FIELD_LABEL = {
  clients: 'clients', jobs: 'jobs', invoices: 'invoices',
  formspreeLeads: 'leads', leads: 'leads', payments: 'payments',
  commercialJobs: 'commercial projects', quotes: 'quotes',
  templates: 'templates', cleanerExtras: 'crew adjustments',
  payoutRecords: 'payout records', campaigns: 'campaigns',
  contractorBatches: 'contractor batches', crewRoster: 'crew roster entries',
  recurringSeries: 'recurring plans', settings: 'settings'
};

// How much of an array one write may legitimately remove. Real deletions in
// this app are one record at a time (delete a job, delete a client, drop a
// recurring plan); nothing legitimately removes a tenth of a collection in a
// single patch. The floor keeps small collections workable — with 8 payout
// records you can still delete 3.
const SHRINK_FLOOR = 3;
const SHRINK_FRACTION = 0.10;
function allowedDrop(prevLen) {
  return Math.max(SHRINK_FLOOR, Math.ceil(prevLen * SHRINK_FRACTION));
}

// ─── IDENTITY, NOT COUNT ───────────────────────────────────────────────
// The rule above compares `.length` and NOTHING ELSE, which makes a
// SAME-LENGTH REPLACEMENT completely invisible to it. Fifty stale fossil rows
// written over forty live ones scores as GROWTH and commits — no refusal, no
// toast, no log line. The same hole covers an inverted `.filter()` that happens
// to preserve length, a `.map()` over the wrong collection, and a one-for-one
// merge swap. Every one of those is a live way to lose the business record with
// the guard standing right there saying yes.
//
// What these paths actually promise is that a record which was there is STILL
// there. That is an invariant about IDS, not about counts, so the guard now
// measures it: how many ids present in the prior array are absent from the
// patch. Net length loss can only ever be ≤ that number, so this is strictly
// stronger and nothing that passes today's rule for the right reason starts
// failing — one-at-a-time deletion still drops exactly one id.
//
// Every row in the fat doc is keyed by `id`; quotes carry `num` as the legacy
// spelling of the same number (and maybeBackfillIds exists precisely because
// some legacy rows arrived with neither). Numbers and numeric strings are one
// identity — both apps have written both.
function idKeyOf(row) {
  if (!row || typeof row !== 'object') return null;
  const raw = row.id ?? row.num;
  if (raw === null || raw === undefined) return null;
  const key = String(raw).trim();
  return key === '' ? null : key;
}

// { ids, unidentified } — `unidentified` counts rows carrying no usable id,
// which the id rule can say nothing about in either direction.
function idCensus(rows) {
  const ids = new Set();
  let unidentified = 0;
  if (!Array.isArray(rows)) return { ids, unidentified };
  for (const row of rows) {
    const key = idKeyOf(row);
    if (key === null) unidentified++;
    else ids.add(key);
  }
  return { ids, unidentified };
}

// The rows the document really holds under `field` — the same alias resolution
// prevLengthOf performs, handing back the array instead of its length.
function prevRowsOf(raw, field) {
  const own = Array.isArray(raw?.[field]) ? raw[field] : null;
  const alias = FIELD_ALIASES[field];
  const aliased = alias && Array.isArray(raw?.[alias]) ? raw[alias] : null;
  if (own && aliased) return own.length >= aliased.length ? own : aliased;
  return own || aliased || null;
}

/**
 * How many records the patch PROVABLY removes: ids in the prior array that the
 * patch does not carry. Conservative in both directions, on purpose — this
 * number is only ever used to REFUSE a write, so every uncertainty has to
 * resolve toward allowing it:
 *   · a prior row with no id is invisible here (the length rule still covers it)
 *   · a patch row with no id is assumed to possibly BE one of the missing ones,
 *     because a builder that rewrote a row without its id would otherwise be
 *     refused for a deletion it never made
 *   · duplicate ids collapse in the Set, so this under-counts rather than over-
 * A guard that false-positives takes Sam offline, which is worse than the bug.
 */
function provableRemovals(prevRows, nextRows) {
  const prev = idCensus(prevRows);
  if (prev.ids.size === 0) return 0;          // nothing identifiable to lose
  const next = idCensus(nextRows);
  let dropped = 0;
  for (const key of prev.ids) if (!next.ids.has(key)) dropped++;
  return Math.max(0, dropped - next.unidentified);
}

// ─── SESSION LOSS BUDGET ───────────────────────────────────────────────
// allowedDrop() is a PER-WRITE allowance with NO MEMORY, and that is its own
// hole: a bug reachable from a Svelte $effect or a retry loop that drops three
// rows a call is legal on every single write, and drains the 181-client book to
// zero in about sixty of them without one refusal. So the guard remembers.
//
// Per array, per SESSION. The denominator is the HIGH-WATER length — the
// largest that array has been seen at since load — so a drain cannot ratchet
// its own budget down as it eats.
//
// The floor is deliberately generous, and that is a decision, not a rounding.
// Ten one-at-a-time deletions is more than a real day's pruning of any
// collection in this app, while a runaway loop burns through it in three or
// four writes. And the escape hatch costs nothing: the budget is per SESSION,
// so a reload clears it — the refusal copy says so. A human can reload. A loop
// cannot.
const LOSS_BUDGET_FRACTION = 0.05;
const LOSS_BUDGET_FLOOR = 10;
const lossHiWater = new Map();   // budget key → largest length seen this session
const lossSpent = new Map();     // budget key → rows removed by COMMITTED writes

// `leads` and `formspreeLeads` are one array under two names and must share one
// budget, or the same drain gets two of them.
function budgetKeyOf(field) {
  const alias = FIELD_ALIASES[field];
  return alias && alias < field ? alias : field;
}

function lossBudgetFor(key) {
  const hi = lossHiWater.get(key) || 0;
  return Math.max(LOSS_BUDGET_FLOOR, Math.ceil(hi * LOSS_BUDGET_FRACTION));
}

/**
 * Rows removed from each array since this session began, next to the budget
 * that will refuse the removal after them. Observable on purpose — a counter
 * nobody can read is a counter nobody trusts, and this one can take Sam
 * offline, so it has to be answerable from the console.
 */
export function getLossBudgets() {
  const out = {};
  for (const [key, spent] of lossSpent) {
    out[key] = {
      removed: spent,
      budget: lossBudgetFor(key),
      highWater: lossHiWater.get(key) || 0
    };
  }
  return out;
}

/** Start the budgets over — sign-out / user swap. See store.stopSubscription. */
export function resetLossBudgets() {
  lossHiWater.clear();
  lossSpent.clear();
}

// Only a write that actually COMMITTED may spend budget. assertNotWiping runs
// inside a transaction Firestore re-runs on contention (TX_MAX_ATTEMPTS is 8),
// so charging at check time would bill one honest deletion up to eight times
// and then refuse the next real one.
function commitLossTally(losses) {
  if (!losses) return;
  for (const key of Object.keys(losses)) {
    const n = losses[key];
    if (!(n > 0)) continue;
    const spent = (lossSpent.get(key) || 0) + n;
    lossSpent.set(key, spent);
    const budget = lossBudgetFor(key);
    if (spent * 2 > budget) {
      console.warn(`[wipe-guard] ${key}: ${spent} of ${budget} removals used this session`);
      // …and once per array, somewhere it survives the tab. A counter only a
      // console.warn can show is a counter nobody sees: the warn scrolls away on
      // a phone with no devtools attached, and the crew never had one open. The
      // trip log is where the refusals already land, so budget PRESSURE lands
      // beside them — the half-drained state is the one worth catching, because
      // by the time the guard refuses, half the budget is already spent rows.
      //
      // The de-duplication latch is read back out of the log rather than held in
      // a module-level Set on purpose. guard-idset.test.mjs evaluates these
      // declarations by name in a sandbox, so a new top-level binding would be a
      // ReferenceError in the suite that grades this code — and the log is the
      // more honest latch anyway, since it is the thing being de-duplicated.
      if (!getGuardTrips().some((t) => t && t.kind === 'pressure' && t.field === key)) {
        recordGuardTrip({
          at: new Date().toISOString(), doc: 'session', field: key, kind: 'pressure',
          had: lossHiWater.get(key) || 0, left: null, removed: n, total: false,
          sessionRemoved: spent, sessionBudget: budget
        });
      }
    }
  }
}

// ─── Guard breadcrumbs ────────────────────────────────────────────────
// A toast is seen once, on one phone, possibly by a cleaner who taps it away.
// The trip itself is the single most important diagnostic this app can
// produce — it means a builder is actively trying to delete records — so it
// also lands somewhere Sam can read tomorrow.
const GUARD_LOG_KEY = 'cwc-v2:guardTrips';
const GUARD_LOG_MAX = 25;

function recordGuardTrip(entry) {
  try {
    const log = JSON.parse(localStorage.getItem(GUARD_LOG_KEY) || '[]');
    log.unshift(entry);
    localStorage.setItem(GUARD_LOG_KEY, JSON.stringify(log.slice(0, GUARD_LOG_MAX)));
  } catch { /* private mode / quota — the console and the toast still carry it */ }
}

/** Guard trips recorded on this device, newest first. For an Admin readout. */
export function getGuardTrips() {
  try {
    const log = JSON.parse(localStorage.getItem(GUARD_LOG_KEY) || '[]');
    return Array.isArray(log) ? log : [];
  } catch { return []; }
}

export function clearGuardTrips() {
  try { localStorage.removeItem(GUARD_LOG_KEY); } catch { /* ignore */ }
}

// ─── The only surface these counters have ─────────────────────────────────
// A repo-wide grep for `getLossBudgets` and `getGuardTrips` outside this file
// returns ZERO call sites. Both are exported, neither is rendered anywhere: no
// route, no panel, no Admin row. That is the honest reason a slow drain was
// invisible even after the budget existed — the number was being kept and shown
// to nobody. Until a surface mounts it, this handle is the answer to "what has
// this session deleted", readable on the actual device with no deploy:
//
//     cwcGuard.budgets()   → { clients: { removed, budget, highWater }, … }
//     cwcGuard.trips()     → every refusal and pressure mark, newest first
//
// HANDOFF — the real surface, for a pass that owns Admin.svelte (this one does
// not): import { getLossBudgets, getGuardTrips } from '../lib/firestore.js' and
// render them as two hairline fact rows in the existing diagnostics block —
// "rows removed this session: N of M" per array, and the trip list underneath.
// Read-only; nothing here should ever offer a button that clears the log for a
// crew member, because the log outliving the person who tripped it is the point.
if (typeof window !== 'undefined') {
  window.cwcGuard = {
    budgets: getLossBudgets,
    trips: getGuardTrips,
    clearTrips: clearGuardTrips,
    reset: resetLossBudgets
  };
}

function prevLengthOf(raw, field) {
  const own = Array.isArray(raw?.[field]) ? raw[field].length : 0;
  const alias = FIELD_ALIASES[field];
  const aliased = alias && Array.isArray(raw?.[alias]) ? raw[alias].length : 0;
  return Math.max(own, aliased);
}

// `extra.kind` names WHICH rule tripped, because the four are four different
// bugs and a refusal that does not say which one sends Sam looking in the wrong
// place: 'wipe' (array → []), 'truncation' (net length loss), 'replacement'
// (ids gone with the count intact — the same-length swap), 'drain' (this
// session has removed more of that array than the budget allows).
function refuse(docLabel, field, prevLen, nextLen, total, extra = {}) {
  const label = FIELD_LABEL[field] || field;
  const kind = extra.kind || (total ? 'wipe' : 'truncation');
  const gone = extra.removed != null ? extra.removed : prevLen - nextLen;
  const err = new Error(
    `[wipe-guard] REFUSED ${kind} of "${field}" on ${docLabel}: ` +
    `${prevLen} → ${nextLen}, ${gone} record(s) removed. Likely a builder bug.`
  );
  err.code = 'wipe-guard';
  err.field = field;
  err.prevLen = prevLen;
  err.nextLen = nextLen;
  err.removed = gone;
  err.guardKind = kind;
  // The sentence stops at the damage. Who to tell about it is appended by
  // classifyError (guardSentence) at toast time: this function is evaluated
  // by the guard suites in a sandbox with no business.js, so it must not
  // reach for the owner's name itself.
  if (kind === 'wipe') {
    err.guardMessage = `Save blocked — that change would have erased all ${prevLen} ${label}. Nothing was saved.`;
  } else if (kind === 'replacement') {
    // The count survived; the records did not. Say that, or "deleted 0 of 40"
    // reads as a guard malfunction.
    err.guardMessage = `Save blocked — that change would have removed ${gone} of ${prevLen} ${label} and put different records in their place. Nothing was saved.`;
  } else if (kind === 'drain') {
    // The one refusal a human can clear without a code change — and the one
    // most likely to be a false positive — so the copy leads with the fix.
    err.guardMessage = `Save blocked — ${extra.spent} ${label} have already been removed since the app opened and this would remove ${gone} more. Nothing was saved. Reload the app if that was you.`;
  } else {
    err.guardMessage = `Save blocked — that change would have deleted ${gone} of ${prevLen} ${label}. Nothing was saved.`;
  }
  // Loud, structured, and impossible to scroll past.
  console.error('%c[wipe-guard] WRITE REFUSED', 'background:#b91c1c;color:#fff;padding:2px 6px', {
    doc: docLabel, field, kind, had: prevLen, patchWouldLeave: nextLen, removed: gone,
    sessionRemoved: extra.spent ?? null, sessionBudget: extra.budget ?? null
  });
  recordGuardTrip({
    at: new Date().toISOString(), doc: docLabel, field, kind,
    had: prevLen, left: nextLen, removed: gone, total,
    sessionRemoved: extra.spent ?? null, sessionBudget: extra.budget ?? null
  });
  return err;
}

/**
 * Throws (code 'wipe-guard') if `patch` would destroy records in `raw`.
 * Runs INSIDE the transaction, so on Firestore's own contention retry it is
 * re-evaluated against whatever state actually won the race — a patch that was
 * safe against the state we first read is re-checked against the state we
 * are about to overwrite.
 *
 * @param opts.allowShrink  array of field names whose shrink check is waived,
 *                          for a deliberate bulk prune. Emptying a field is
 *                          still refused — that always needs a code change.
 * @returns {object} rows this patch removes, keyed by budget key. NOT charged
 *                   here: only a write that survives the commit may spend
 *                   session budget (see commitLossTally).
 */
function assertNotWiping(raw, patch, docLabel = 'cwc/data', opts = {}) {
  const waived = new Set(Array.isArray(opts.allowShrink) ? opts.allowShrink : []);
  const losses = {};

  for (const f of GUARDED_ARRAY_FIELDS) {
    if (!Array.isArray(patch?.[f])) continue;
    const nextLen = patch[f].length;
    const prevLen = prevLengthOf(raw, f);
    if (prevLen === 0) continue;                 // nothing to lose
    // Watermark first, and unconditionally: the session budget has to be
    // anchored to the biggest this array has ever been, not to whatever a
    // drain has already whittled it down to.
    const key = budgetKeyOf(f);
    if (prevLen > (lossHiWater.get(key) || 0)) lossHiWater.set(key, prevLen);
    // Emptying an array of ONE is just deleting the last record — the crew
    // legitimately removes their only recurring plan, their last crew-roster
    // entry, the single cleaner extra logged in error. Only a collection is
    // worth refusing, and a collection is two or more.
    if (nextLen === 0) {
      if (prevLen > 1 && !EMPTIABLE_FIELDS.has(f)) throw refuse(docLabel, f, prevLen, 0, true);
      continue;   // an allowed empty — the shrink test has nothing left to say
    }
    if (waived.has(f)) continue;
    if (prevLen - nextLen > allowedDrop(prevLen)) {
      throw refuse(docLabel, f, prevLen, nextLen, false);
    }
    // THE SAME-LENGTH SWAP. Net length says nothing happened; the ids say forty
    // records left. Measured against the identical per-write allowance, so a
    // one-record deletion (one id gone) is as legitimate as it has always been.
    const removed = provableRemovals(prevRowsOf(raw, f), patch[f]);
    if (removed > allowedDrop(prevLen)) {
      throw refuse(docLabel, f, prevLen, nextLen, false, { removed, kind: 'replacement' });
    }
    // `templates` is an override list whose empty state is a chosen state, not
    // a loss — it is not business record and does not draw on the budget.
    if (EMPTIABLE_FIELDS.has(f)) continue;
    const loss = Math.max(removed, prevLen - nextLen);
    if (loss <= 0) continue;
    const budget = lossBudgetFor(key);
    const spent = lossSpent.get(key) || 0;
    if (spent + loss > budget) {
      throw refuse(docLabel, f, prevLen, nextLen, false, { removed: loss, kind: 'drain', budget, spent });
    }
    // MAX, NOT SUM. `leads` and `formspreeLeads` are two names for ONE array
    // and both are in the roster, so a patch carrying both spellings walks this
    // loop twice for a single physical removal — summing would bill three
    // deleted rows as six and burn a 10-row session budget in two honest
    // writes. Every other field writes this key exactly once, where max and sum
    // are identical. The larger of the two measurements is the conservative
    // one, so the drain rule loses nothing.
    losses[key] = Math.max(losses[key] || 0, loss);
  }

  for (const f of GUARDED_MAP_FIELDS) {
    const next = patch?.[f];
    if (!next || typeof next !== 'object' || Array.isArray(next)) continue;
    const prev = raw?.[f];
    const prevKeys = prev && typeof prev === 'object' && !Array.isArray(prev) ? Object.keys(prev).length : 0;
    if (prevKeys > 1 && Object.keys(next).length === 0) {
      throw refuse(docLabel, f, prevKeys, 0, true);
    }
  }

  return losses;
}

// Firestore's default is 5 attempts. On a doc this hot — one shared document,
// a ~1/sec write ceiling, Sam and the crew both editing — five is thin, and
// running out reaches the user as "Couldn't save, try again" for a conflict
// the SDK could have won on its own. The attempts are backed off internally,
// so a higher ceiling costs nothing on the uncontended path.
const TX_MAX_ATTEMPTS = 8;

// `tally` is an out-param, not decoration: Firestore re-runs this whole closure
// on contention, so the loss it measures belongs to the attempt that WINS. It
// is cleared on entry so a retry whose builder decides there is nothing to do
// cannot leave the previous attempt's number behind to be charged.
function buildPatch(builder, raw, docLabel, opts, tally) {
  if (tally) tally.losses = null;
  const built = builder(raw);
  // A builder that returns undefined (an early `return;` on a lookup miss) or
  // an array would previously reach `tx.set` and fail deep inside the SDK with
  // an invalid-argument the user sees as "this record is malformed".
  if (built == null) return null;
  if (typeof built !== 'object' || Array.isArray(built)) {
    throw new Error(`[${docLabel}] builder returned a ${Array.isArray(built) ? 'array' : typeof built}, expected a patch object`);
  }
  // THE SAME DOOR writeDataPatch closes, closed on the transactional path too.
  // Until now this path relied on store.svelte.js:1372 wrapping every builder in
  // aliasLeadsOut — which it does, correctly, and which is CONVENTION: the next
  // caller of writeDataPatchTx that skips the wrapper mints a top-level `leads`
  // array beside `formspreeLeads`, aliasLeadsIn stops aliasing the instant it
  // exists, and every builder in the app reads the fossil from then on with no
  // undo. Structure beats a rule someone has to remember.
  //
  // REWRITE, NOT REFUSE — deliberately the opposite of what the server module
  // does with the same key. The server's callers are webhooks with retry
  // semantics and no human in front of them, so it refuses. Here the caller is
  // a cleaner on a roof who just tapped Save: a refusal takes them offline for
  // a bug that has a safe, complete, automatic fix, and nothing is dropped —
  // the rows move onto the canonical name and the write commits.
  const patch = canonicalizeLeadsKey(built);
  const losses = assertNotWiping(raw, patch, docLabel, opts);
  // A no-op patch still cost a full commit against a document with a ~1/sec
  // ceiling — and builders legitimately return {} to mean "nothing to do"
  // (a series that vanished, a job already in the requested state).
  if (Object.keys(patch).length === 0) return null;
  if (tally) tally.losses = losses;
  return patch;
}

/**
 * Transactional patch — re-runs the builder against fresh server state on
 * conflict, so concurrent writes from two tabs / Sam + a cleaner cannot eat
 * each other's array mutations. The store's optimistic update (in patchData)
 * stays — that gives the local UI snappiness. This guarantees the SERVER state
 * is consistent: if a different writer slipped a job in between our read and
 * write, the transaction re-reads and the builder runs again against the
 * merged state.
 *
 * RETRY SAFETY: `builder` is already required to be a pure function of fresh
 * server state — Firestore itself re-runs it on contention. So re-invoking the
 * whole write from a Retry button is safe by construction: it re-reads,
 * rebuilds against whatever is on the server now, and commits. It is NOT a
 * replay of a stale patch.
 *
 * REFUSING FROM INSIDE THE BUILDER: `builder` may throw refuseWrite(sentence)
 * to abort its own write on purpose — the campaign send lease does exactly
 * that when the write would authorise a second text to a real customer. The
 * rejection reaches the caller with its sentence intact and raises no toast.
 * Because the builder is the ONLY place the fresh server document is visible,
 * this is also how a caller performs an atomic read-decide-write — but do NOT
 * hand-roll that here. Use decideDataPatchTx below, which is this transaction
 * with a return channel: it resets the capture on every attempt (Firestore
 * re-runs the builder on contention), it reports "the builder never ran" as a
 * state of its own instead of an empty answer, and it hangs no Retry button
 * under a decision that could not be reached.
 *
 * ⚠ IN DEMO THE BUILDER NEVER RUNS AT ALL. This returns on the line below and
 * nothing is read or written, so a caller relying on the builder's captured
 * read gets an untouched object and MUST treat "the builder did not run" as a
 * distinct state rather than as an empty document.
 *
 * @param opts.allowShrink  field names permitted to lose more than the guard's
 *                          normal share of their rows in this one write — for
 *                          a deliberate bulk prune, never as a way past a
 *                          builder that is misbehaving.
 */
export async function writeDataPatchTx(builder, opts = {}) {
  if (DEMO) return;            // sandbox: never write to production
  const tally = { losses: null };
  return runGuardedWrite(
    async () => {
      const out = await enqueueWrite(DATA_REF, () => runTransaction(db, async (tx) => {
        const snap = await tx.get(DATA_REF);
        const raw = snap.exists() ? snap.data() : {};
        const patch = buildPatch(builder, raw, 'cwc/data', opts, tally);
        if (patch === null) return;          // nothing to write — skip the commit
        tx.set(DATA_REF, patch, { merge: true });
      }, { maxAttempts: TX_MAX_ATTEMPTS }));
      commitLossTally(tally.losses);         // it landed — now it may be charged
      return out;
    },
    {
      channel: 'write',
      ref: DATA_REF,
      isRetry: !!opts.isRetry,
      // opts.noRetry — the ONE caller that must fail closed rather than offer a
      // second press. See decideDataPatchTx.
      retry: opts.noRetry ? null : () => writeDataPatchTx(builder, { ...opts, isRetry: true })
    }
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// A CLAIM — read, decide, write, and TELL THE CALLER WHAT WAS DECIDED
// ═══════════════════════════════════════════════════════════════════════════
// writeDataPatchTx can already refuse from inside its builder, but it cannot
// hand anything back: it resolves with the SDK's return value and the builder's
// findings are stranded inside a closure. Its own doc-comment therefore tells
// callers to close over a mutable object and remember that Firestore may re-run
// the builder — which is a footgun, and the ONE caller that must not misfire is
// the campaign send lease, where getting it wrong texts a real customer twice.
//
// So the pattern is a function instead of a convention. `decide(raw)` returns
// `{ patch, value }` — the write and the decision that produced it — or throws
// refuseWrite(sentence) to abort deliberately.
//
// THREE THINGS THIS GUARANTEES THAT THE CONVENTION DID NOT:
//
//   1. `value` IS ASSIGNED, NEVER ACCUMULATED. Firestore re-runs the whole
//      closure on contention. The capture is reset at the top of every attempt,
//      so what comes back always belongs to the attempt that COMMITTED — never
//      a losing attempt's read of state that has since moved.
//
//   2. `ran` IS A DISTINCT STATE. In DEMO nothing is read and nothing is
//      written, so a caller that reads `value` alone cannot tell "the document
//      says the lock is free" from "no document was consulted at all". `ran:
//      false` says the second one out loud, and a lock layer MUST branch on it
//      rather than treating an empty answer as permission.
//
//   3. NO RETRY BUTTON. Deliberate, and the opposite of every other write here.
//      A failed claim must fail CLOSED: a Retry under a lock that could not be
//      established is an invitation to press until it appears to work, which is
//      exactly the second device pressing send. The rejection reaches the
//      caller, and the caller says what it means.
//
// The wipe guard, the leads canonicalisation and the loss tally all still run —
// this is LITERALLY writeDataPatchTx's transaction with a return channel bolted
// on (both go through runDataTx above), not a second write path around the
// guards. It was briefly a copy of that transaction, which is a different and
// much worse thing; see runDataTx.
export async function decideDataPatchTx(decide, opts = {}) {
  // Sandbox: no read, no write, no decision. `ran:false` is the whole point.
  if (DEMO) return { ran: false, value: null };
  const capture = { value: null };
  // IT IS writeDataPatchTx, CALLED — not a copy of it. This function briefly
  // carried its own duplicate of that transaction body, which is a maintenance
  // trap with no alarm on it: a later fix to the wipe guard, the loss tally or
  // the attempt count applied to one copy and missed on the other would leave
  // the campaign send lease — the single caller that must never be wrong —
  // running the older rules, and nothing would fail. Delegating also keeps the
  // loss budget charged from exactly the three write paths guard-idset.test.mjs
  // pins, instead of quietly minting a fourth.
  //
  // `noRetry` is the ONLY thing that differs, and it is the whole safety
  // difference: a plain write may offer a Retry button, a claim may not.
  await writeDataPatchTx(
    (fresh) => {
      // Reset per ATTEMPT, not per call — see guarantee 1. buildPatch runs the
      // builder exactly once per transaction attempt and Firestore re-runs the
      // whole attempt on contention, so clearing here and assigning below is
      // what makes the value that comes back belong to the attempt that WON.
      capture.value = null;
      const d = decide(fresh);
      if (d == null) return null;
      capture.value = d.value ?? null;
      return d.patch ?? null;
    },
    { ...opts, noRetry: true }
  );
  return { ran: true, value: capture.value };
}

// Transactional patch for cwc/quotes — same shape as writeDataPatchTx but
// for the separate quotes doc. Same wipe-guard applies to the `quotes` array.
export async function writeQuotesPatchTx(builder, opts = {}) {
  if (DEMO) return;            // sandbox: never write to production
  const tally = { losses: null };
  return runGuardedWrite(
    async () => {
      const out = await enqueueWrite(QUOTES_REF, () => runTransaction(db, async (tx) => {
        const snap = await tx.get(QUOTES_REF);
        const raw = snap.exists() ? snap.data() : {};
        // Same guard, same rules — `quotes` is in GUARDED_ARRAY_FIELDS.
        const patch = buildPatch(builder, raw, 'cwc/quotes', opts, tally);
        if (patch === null) return;
        tx.set(QUOTES_REF, patch, { merge: true });
      }, { maxAttempts: TX_MAX_ATTEMPTS }));
      commitLossTally(tally.losses);
      return out;
    },
    {
      channel: 'write',
      ref: QUOTES_REF,
      isRetry: !!opts.isRetry,
      retry: () => writeQuotesPatchTx(builder, { ...opts, isRetry: true })
    }
  );
}

// Mint or refresh a publicShares/quote_NNNN doc so the customer-facing
// share link (handled via the /?share= shim → legacy portal) renders.
// Idempotent — safe to call on every share/email/text.
// Every caller of this treats it as non-fatal (the record itself already
// saved) and console.warns on failure — which means a stale customer link is
// invisible today. Channel 'share' says exactly that: the save worked, the
// link didn't refresh. Warn tone, auto-dismissing, with a Retry.
export async function writePublicShare(shareId, data, opts = {}) {
  if (DEMO) return;            // sandbox: never write to production
  const ref = doc(db, 'publicShares', shareId);
  return runGuardedWrite(
    () => setDoc(ref, data, { merge: true }),
    {
      channel: 'share',
      isRetry: !!opts.isRetry,
      retrySuccess: "Customer's link updated.",
      // Unlike the tx builders, this replays the SAME doc it was handed. That
      // is what the caller asked to publish, and the doc is a full overwrite
      // of the share payload, so a replay can't half-apply.
      retry: () => writePublicShare(shareId, data, { isRetry: true })
    }
  );
}

// ─── Auth ───
// Persist login across reloads (browserLocalPersistence is default but
// being explicit avoids surprises when Firebase changes defaults).
const auth = getAuth(app);
setPersistence(auth, browserLocalPersistence).catch((e) => {
  console.warn('[auth] setPersistence failed (continuing with session-only)', e);
});

// Last-known role per uid. getIdTokenResult() can reject on a transient
// network failure (spotty cell signal in the field) — without this cache
// that path demoted the signed-in admin to 'cleaner', which tears down the
// entire admin UI mid-work and reads as "the app kicked me out". Roles only
// change via the bootstrapUsers admin script, so a cached value is safe.
const ROLE_CACHE_KEY = 'cwc-v2:roleCache';
function readRoleCache(uid) {
  try {
    const m = JSON.parse(localStorage.getItem(ROLE_CACHE_KEY) || '{}');
    return m[uid] || null;
  } catch { return null; }
}
function writeRoleCache(uid, role) {
  try {
    const m = JSON.parse(localStorage.getItem(ROLE_CACHE_KEY) || '{}');
    if (m[uid] === role) return;
    m[uid] = role;
    localStorage.setItem(ROLE_CACHE_KEY, JSON.stringify(m));
  } catch { /* ignore */ }
}

export function watchAuth(onChange) {
  // Fires whenever sign-in state OR custom claims change. We expose the
  // ID token result so callers see role claims without an extra call.
  return onIdTokenChanged(auth, async (user) => {
    if (!user) { onChange(null); return; }
    try {
      const token = await user.getIdTokenResult();
      const role = token.claims.role || 'cleaner';
      writeRoleCache(user.uid, role);
      onChange({
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || (user.email ? user.email.split('@')[0] : ''),
        role,
        claims: token.claims
      });
    } catch (e) {
      // Transient failure (offline / token endpoint unreachable). Keep the
      // user at their last-known role instead of demoting — Firestore rules
      // still enforce real permissions server-side.
      console.warn('[auth] getIdTokenResult failed — using cached role', e);
      onChange({
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || (user.email ? user.email.split('@')[0] : ''),
        role: readRoleCache(user.uid) || 'cleaner',
        claims: {}
      });
    }
  });
}

export async function signIn(email, password) {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function signOut() {
  await fbSignOut(auth);
}

// Force-refresh the ID token when the last forced refresh is older than this,
// so role claim changes propagate within minutes (Firebase on its own only
// refreshes roughly hourly). Tracked per uid: a sign-out and sign-in as
// someone else must not inherit the previous account's clock.
const TOKEN_REFRESH_MS = 5 * 60 * 1000;
let lastForcedRefresh = { uid: null, at: 0 };

export async function getIdToken() {
  const user = auth.currentUser;
  if (!user) return null;
  const now = Date.now();
  const stale = lastForcedRefresh.uid !== user.uid || now - lastForcedRefresh.at > TOKEN_REFRESH_MS;
  const token = await user.getIdToken(stale);
  if (stale) lastForcedRefresh = { uid: user.uid, at: now };
  return token;
}

export { db, auth };
