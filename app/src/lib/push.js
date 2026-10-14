// push.js — the CLOSED-app channel.
//
// notify.js is the interrupt layer while a window exists: it grades, badges,
// chimes and raises OS notifications from the page. The moment the app is
// fully closed — the normal state of a phone in a pocket — none of that runs,
// and until this module nothing reached the owner at all. This is the other
// half: a standard Web Push subscription (RFC 8030, the browser's own push
// service — no FCM SDK) registered with functions/registerPush, so
// twilioInbound / formspreeLead / stripeWebhook can wake the phone through
// v2/public/sw.js's `push` handler.
//
// DIVISION OF LABOUR, so the two layers never fight:
//   • notify.js owns everything while a window is OPEN (its OS notifications
//     fire only when isAway() — an open-but-unwatched window).
//   • This module owns nothing at delivery time at all: the server decides
//     what to push (category filters + quiet hours, enforced server-side in
//     sendPushToOwners because a closed app can't decline anything), and
//     sw.js shows it. All this file does is manage the SUBSCRIPTION.
//   • The tap lands on the SAME plumbing either way: the push payload's
//     data.id speaks notify.js's id vocabulary ('thread:<id>', 'lead:<id>')
//     and sw.js's notificationclick handler — the frozen
//     'CWC_NOTIFICATION_CLICK' protocol — is untouched.
//
// ── PERMISSION ──────────────────────────────────────────────────────────
// The same law notify.js states in its PERMISSION section, and it binds
// harder here: NOTHING in this module runs on load. `enablePush()` is
// exported for exactly one caller — the explicit toggle in
// PushSettings.svelte — and it goes through notify.js's own
// requestNotifyPermission() so the ask-count bookkeeping and the
// denied-permission toast stay one system. A permission prompt fired at
// someone who didn't just flip a switch is a permanent denial waiting to
// happen.

import { fnUrl } from './env.js';
import { getIdToken, actionFailed } from './firestore.js';
import { notifySupported, requestNotifyPermission } from './notify.js';

// ── FAILURE COPY ────────────────────────────────────────────────────────
// Two kinds of throw leave this module. A `human` one already IS the
// sentence for the toast ('On iPhone, install the app first...'); a transport
// one (fetch, the browser's push service, the server's JSON) carries a code
// or a status and needs actionFailed() to become a sentence. pushFailed()
// tells them apart so PushSettings never hands a raw message to a toast.
function human(message) {
  const e = new Error(message);
  e.human = true;
  return e;
}

export function pushFailed(action, err) {
  if (err && err.human === true) return String(err.message || '').trim();
  return actionFailed(action, err);
}

// ── The VAPID PUBLIC key ────────────────────────────────────────────────
// CrewDocket's own key pair. Public by design (it ships in every subscription
// request the browser makes); the PRIVATE half is VAPID_PRIVATE_KEY in the
// functions' Secret Manager (functions/push-fns.js). The two must be one
// pair: change them together. VITE_VAPID_PUBLIC_KEY overrides this constant.
// While both are empty, pushConfigured() is false and the Settings block says
// so instead of offering a toggle that cannot work.
const FALLBACK_VAPID_PUBLIC_KEY = 'BGXbnaAAoCqmyih329fFT35jZoicp_y6fXF09wWAH9hMJdC9uCk-GbOxGBiYWqNnTdd5If_xv4PtIfAqAVSGk-U';

function envStr(key) {
  let raw;
  try { raw = import.meta.env?.[key]; } catch { raw = undefined; }
  if (typeof raw !== 'string') return '';
  return raw.trim();
}

export function vapidPublicKey() {
  return envStr('VITE_VAPID_PUBLIC_KEY') || FALLBACK_VAPID_PUBLIC_KEY;
}

const REGISTER_URL = fnUrl('registerPush');

// Local record of this device's choices, so the Settings block can render
// state without a network read. The server copy (on the pushSubs doc) is the
// one that's enforced; this is a mirror for the UI.
const K_PREFS = 'cwc:push:prefs';   // { on, categories, quiet }

// The client half of functions/push-core.js PUSH_CATEGORIES: same keys, same
// order. v2/scripts/push.test.mjs pins the two lists against each other, so a
// category added on one side without the other fails the suite instead of
// rendering a toggle that no server event ever fires.
export const PUSH_CATEGORIES = Object.freeze([
  { key: 'sms',   label: 'New texts',   what: 'A customer texted the business line.' },
  { key: 'lead',  label: 'New leads',   what: 'Someone filled in the website form.' },
  { key: 'money', label: 'Money events', what: 'A card payment settled an invoice, or part of one.' },
  { key: 'quote', label: 'Quotes',      what: 'A customer accepted or declined a quote.' },
  { key: 'brief', label: 'Monday brief', what: 'Last week and this week in a line, Monday morning.' },
]);

export const DEFAULT_QUIET = Object.freeze({ start: '21:00', end: '07:00' });

function readPrefs() {
  try {
    const v = JSON.parse(localStorage.getItem(K_PREFS) || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

function writePrefs(p) {
  try { localStorage.setItem(K_PREFS, JSON.stringify(p)); } catch { /* fail-soft */ }
}

// ── Capability ──────────────────────────────────────────────────────────

export function pushSupported() {
  return notifySupported() &&
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator &&
    typeof window !== 'undefined' && 'PushManager' in window;
}

export function pushConfigured() {
  return !!vapidPublicKey();
}

/**
 * iOS reality check, stated honestly in Settings: Safari only exposes Web
 * Push to an INSTALLED PWA (Add to Home Screen), and only on iOS 16.4+.
 * In a plain Safari tab `PushManager` simply doesn't exist, so
 * pushSupported() is already false there — this only names WHY.
 */
export function iosNeedsInstall() {
  if (typeof navigator === 'undefined') return false;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!ios) return false;
  const installed = window.matchMedia?.('(display-mode: standalone)')?.matches ||
    navigator.standalone === true;
  return !installed;
}

/**
 * Everything PushSettings needs in one read.
 *   supported    this browser can hold a push subscription at all
 *   configured   a VAPID public key is compiled in / set
 *   subscribed   this device currently holds a live subscription
 *   prefs        { on, categories, quiet } — the local mirror
 */
export async function pushState() {
  const supported = pushSupported();
  let subscribed = false;
  if (supported) {
    try {
      const reg = await navigator.serviceWorker.ready;
      subscribed = !!(await reg.pushManager.getSubscription());
    } catch { subscribed = false; }
  }
  const prefs = readPrefs() || { on: false, categories: null, quiet: { ...DEFAULT_QUIET } };
  return { supported, configured: pushConfigured(), subscribed, prefs };
}

// ── The wire ────────────────────────────────────────────────────────────

// applicationServerKey wants raw bytes; the generated key is base64url.
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function postRegister(payload) {
  const idToken = await getIdToken();
  if (!idToken) throw new Error('Not signed in');
  const res = await fetch(REGISTER_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + idToken,
    },
    body: JSON.stringify(payload),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 404) {
    // The registerPush function is not live on this project. Deploying it is
    // an owner step, not a toggle the phone can flip.
    throw human('Push is not set up on the server yet.');
  }
  if (!json.ok) {
    // The server's text is provenance for the console, not the toast: the
    // status is what actionFailed() classifies (401 auth, 403 permission,
    // 5xx service).
    const e = new Error(String(json.error || 'Push registration failed'));
    e.status = res.status;
    e.cause = json.error || null;
    throw e;
  }
  return json;
}

// ── The four verbs ──────────────────────────────────────────────────────

/**
 * Turn push ON for this device. MUST be called from a user gesture — it is
 * wired to the master toggle in PushSettings.svelte and nothing else. Walks
 * the whole chain: permission (via notify.js, so the ask bookkeeping stays
 * one system) → pushManager.subscribe → registerPush POST. Throws with a
 * human sentence on every failure so the toggle can say why it snapped back.
 */
export async function enablePush(categories = null, quiet = null) {
  if (!pushSupported()) {
    throw human(iosNeedsInstall()
      ? 'On iPhone, install the app first: Share, then Add to Home Screen.'
      : 'This browser cannot receive push notifications.');
  }
  const key = vapidPublicKey();
  if (!key) throw human('Push is not set up on the server yet.');

  const perm = await requestNotifyPermission();
  if (perm !== 'granted') {
    throw human(perm === 'denied'
      ? 'The browser has alerts blocked for this site.'
      : 'Permission was not granted.');
  }

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      // Required-true on every browser that ships Web Push: each push MUST
      // show a notification. That is also the honest contract — a silent
      // data push from a CRM would be surveillance, not an alert.
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });
  }

  const q = quiet || DEFAULT_QUIET;
  await postRegister({ action: 'subscribe', sub: sub.toJSON(), categories, quiet: q });
  writePrefs({ on: true, categories, quiet: q });
  return true;
}

/**
 * Re-POST the current subscription with new preferences (category toggles,
 * quiet-hours times). The server stores them on the subscription doc and
 * enforces them at send time.
 */
export async function updatePushPrefs(categories = null, quiet = null) {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) throw human('Push is not on for this device.');
  const q = quiet || DEFAULT_QUIET;
  await postRegister({ action: 'subscribe', sub: sub.toJSON(), categories, quiet: q });
  writePrefs({ on: true, categories, quiet: q });
  return true;
}

/**
 * Turn push OFF for this device: unsubscribe from the push service AND
 * remove the server doc. Order matters — the server row goes first, so a
 * failure leaves an extra doc that prunes itself (three dead sends) rather
 * than a live subscription the server no longer knows the preferences of.
 */
export async function disablePush() {
  let sub = null;
  try {
    const reg = await navigator.serviceWorker.ready;
    sub = await reg.pushManager.getSubscription();
  } catch { sub = null; }
  if (sub) {
    try { await postRegister({ action: 'unsubscribe', sub: sub.toJSON() }); }
    catch { /* server row will prune itself on dead sends */ }
    try { await sub.unsubscribe(); } catch { /* already gone */ }
  }
  const prev = readPrefs();
  writePrefs({ ...(prev || {}), on: false });
  return true;
}
