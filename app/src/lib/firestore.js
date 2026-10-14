// The Firebase connection: app, Firestore, Auth, and the calls that sit
// directly on them. Records are read and written by lib/data/ (the data
// layer); this file owns the connection and the signed-in person.

import { initializeApp } from 'firebase/app';
import {
  initializeFirestore,
  connectFirestoreEmulator,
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
  connectAuthEmulator,
  setPersistence,
  browserLocalPersistence,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
  onAuthStateChanged,
  onIdTokenChanged
} from 'firebase/auth';
import { DEMO } from './demo.js';
import { FB_CONFIG, FN_REGION, USE_EMULATORS, EMULATOR_HOST, EMULATOR_PORTS } from './env.js';
import { toast } from './toast.svelte.js';
// Who to go and find when the app cannot fix something itself. business.js
// imports only format.js and env.js (both leaves), so this edge cannot close
// a cycle. The name is composed at CALL time, never at module load: the
// settings feed that knows the owner's name is installed by main.js after this
// module has already been evaluated.
import { askOwner, tellOwner } from './business.js';

// The one Firebase project every business lives in (env.js).
const app = initializeApp(FB_CONFIG);
// IndexedDB persistence: returning visits paint instantly from cache,
// Firestore reconciles in background. Single-tab mgr avoids the multi-tab
// coordination overhead since the app is mobile-first (one tab in practice).
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({
    tabManager: persistentSingleTabManager()
  }),
  // Records are written whole; a field left undefined is simply absent.
  ignoreUndefinedProperties: true
});
if (USE_EMULATORS) connectFirestoreEmulator(db, EMULATOR_HOST, EMULATOR_PORTS.firestore);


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
export async function guardedWrite(run, opts = {}) {
  const { channel = 'write', retry = null, isRetry = false, retrySuccess = 'Saved.' } = opts;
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

// How many writes this tab has in flight. The data layer (store.svelte.js)
// installs the probe; drills read it to avoid judging an optimistic view.
let pendingProbe = () => 0;
export function setPendingProbe(fn) { pendingProbe = typeof fn === 'function' ? fn : () => 0; }
export function pendingWriteCount() { return pendingProbe(); }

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
  return guardedWrite(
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
if (USE_EMULATORS) {
  connectAuthEmulator(auth, `http://${EMULATOR_HOST}:${EMULATOR_PORTS.auth}`, { disableWarnings: true });
}
setPersistence(auth, browserLocalPersistence).catch((e) => {
  console.warn('[auth] setPersistence failed (continuing with session-only)', e);
});

// Last-known membership per uid. getIdTokenResult() can reject on a transient
// network failure (spotty cell signal in the field); without this cache that
// path would drop an owner to a crew view mid-work. The rules enforce the real
// permissions server-side either way.
const MEMBER_CACHE_KEY = 'cd:memberCache';
function readMemberCache(uid) {
  try {
    const m = JSON.parse(localStorage.getItem(MEMBER_CACHE_KEY) || '{}');
    return m[uid] || null;
  } catch { return null; }
}
function writeMemberCache(uid, member) {
  try {
    const m = JSON.parse(localStorage.getItem(MEMBER_CACHE_KEY) || '{}');
    m[uid] = member;
    localStorage.setItem(MEMBER_CACHE_KEY, JSON.stringify(m));
  } catch { /* ignore */ }
}

// A signed-in person's membership comes from their token's custom claims,
// which only the server can set (functions: createOrg / acceptInvite):
//   org  — the business they belong to
//   role — owner | admin | sales | cleaner
//   key  — their crew key, the lowercase name the pay math and job
//          assignment use (see pay.js normCleaner)
// A signed-in account with no `org` claim has not finished signing up.
function userFrom(user, claims) {
  const displayName = user.displayName || (user.email ? user.email.split('@')[0] : '');
  return {
    uid: user.uid,
    email: user.email || '',
    displayName,
    org: claims.org || null,
    role: claims.role || 'cleaner',
    key: claims.key || displayName.toLowerCase().trim(),
    claims
  };
}

export function watchAuth(onChange) {
  return onIdTokenChanged(auth, async (user) => {
    if (!user) { onChange(null); return; }
    try {
      const token = await user.getIdTokenResult();
      const c = token.claims || {};
      writeMemberCache(user.uid, { org: c.org || null, role: c.role || null, key: c.key || null });
      onChange(userFrom(user, c));
    } catch (e) {
      console.warn('[auth] getIdTokenResult failed — using cached membership', e);
      onChange(userFrom(user, readMemberCache(user.uid) || {}));
    }
  });
}

// After the server changes this person's claims (signup, accepting an
// invite), pull a fresh token so the new membership takes effect now rather
// than within the hour.
export async function refreshMembership() {
  const user = auth.currentUser;
  if (!user) return null;
  await user.getIdToken(true);
  const token = await user.getIdTokenResult();
  return userFrom(user, token.claims || {});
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

// Call one of our callable functions (functions/index.js onCall). The SDK is
// loaded on first use so it stays off the boot path; it attaches the signed-in
// person's token for us. Rejects with the function's own message.
let _fns = null;
export async function callFunction(name, data = {}) {
  // The sample business has no server behind it: say so, the way a refusal
  // reads (actionFailed passes it through), instead of a sign-in error.
  if (DEMO) { const e = new Error('That needs your own workspace — this is the sample business.'); e.refused = true; throw e; }
  const { getFunctions, httpsCallable, connectFunctionsEmulator } = await import('firebase/functions');
  if (!_fns) {
    _fns = getFunctions(app, FN_REGION);
    if (USE_EMULATORS) connectFunctionsEmulator(_fns, EMULATOR_HOST, EMULATOR_PORTS.functions);
  }
  const res = await httpsCallable(_fns, name)(data);
  return res.data;
}

export { db, auth };
