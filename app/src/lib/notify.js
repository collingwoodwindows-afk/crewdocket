// notify.js — the interrupt layer.
//
// One place that answers two questions and nothing else:
//
//   1. Is this worth interrupting a person about?
//   2. Given the answer, which channel actually reaches them right now?
//
// Everything that wants to reach the owner — inbound texts, web leads, a
// damage report — hands this module a fact and gets out of the way. Sources
// (inboundNotifier) know what happened; this module decides how loud that is
// and which door to knock on. Keeping the two apart is the whole point: the
// day a second source appears (email hub, Stripe webhook), it does not get to
// invent its own idea of "urgent". The email hub is that day — `rankEmail`
// below grades it with the same two maps as a text, and the only two places
// it differs are written down beside it. Its source is the email effect in
// inboundNotifier.svelte.js, which hands in the same insight object the
// EmailDeck row renders.
//
// ── WHAT IS WORTH INTERRUPTING ───────────────────────────────────────────
// Three tiers, and only the top one is allowed to leave the app:
//
//   interrupt  reaches the OS. Something is broken, someone said it can't
//              wait, or money is standing at the door: damage, complaint,
//              an urgent read, a first-ever text from a number the CRM
//              doesn't know, a new web lead.
//   notice     stays in the app: toast, badge, soft chime. A real ask —
//              reschedule, cancel, eta, a date, a price question — plus
//              anything raised one step because there's aged money owing.
//   ambient    a toast that times out. Thanks, praise, "e-transfer sent".
//              No sound, no badge, never the OS.
//
// The grading comes from the brain (threadInsight → kind + urgent), not from
// a second vocabulary invented here that could disagree with the chip already
// showing on that row in the inbox. The ONE judgement this file adds is the
// tier map above — which is a decision about a person's attention, not about
// what a message means.
//
// ── PERMISSION ───────────────────────────────────────────────────────────
// `Notification.requestPermission()` is NEVER called on load. A browser
// permission prompt fired at a stranger is a prompt that gets denied
// permanently, and a permanent denial is unrecoverable from inside the page.
// So:
//   • The ask is offered as a toast, in plain words, naming what just
//     happened and exactly what alerts would cover — the browser's own modal
//     only ever appears after the user has read that and tapped "Turn on".
//   • It is offered only after an interrupt-tier event was ACTUALLY missed
//     while the app was away, which is the one moment the question answers
//     something the user just lived through.
//   • A dismissed browser dialog is not a "no". It backs the ask off, it
//     does not bury it forever (the old code wrote the literal string
//     'default' into localStorage and then treated any stored value as
//     "already asked" — one accidental Esc silently disabled the offer for
//     the life of that browser profile).
//   • Three asks, ever. Then we stop and leave it to Settings.
//
// ── DELIVERY ─────────────────────────────────────────────────────────────
// `new Notification()` THROWS on Chrome for Android — "Illegal constructor" —
// and that is the platform the owner is actually holding at 8pm. The previous
// implementation wrapped it in a try/catch that swallowed the throw, so on a
// phone the OS notification path had never once fired. Delivery now tries the
// constructor (desktop, where it also carries its own onclick) and falls back
// to the service worker's showNotification (Android, installed iOS PWA),
// remembering which one works so it isn't a throw per message.
//
// The app badge — the dot on the installed PWA's icon — needs no permission
// at all on desktop Chrome/Edge, and it is the only channel that survives the
// tab being closed. It is set here alongside everything else.

import { toast, dismissKey } from './toast.svelte.js';
import { threadInsight, parseMessage } from './comms/smartParse.js';
// Identity seam (lib/business.js — a LEAF; imports only format.js, so this
// edge is acyclic). OS notification titles are CLASS P: they name the
// SOFTWARE, never the operator. A homeowner never sees one of these, and a
// crew member on a landscaping company's phone should not see "CWC Pro" in
// their notification shade. Uninstalled resolvers return the compiled literal,
// so this is byte-for-byte today's string.
//
// NOT TOUCHED, deliberately: 'CWC_NOTIFICATION_CLICK' below is a service-worker
// postMessage PROTOCOL string, not branding. Renaming it is a self-inflicted
// outage on the exact deploy that changes it — an installed worker posts the
// old string while the fresh page listens for the new one. See
// docs/crewdocket-rollout.md §7.
import { productName } from './business.js';

// ─────────────────────────────────────────────────────────────────────────
// Tiers
// ─────────────────────────────────────────────────────────────────────────

export const LEVELS = ['ambient', 'notice', 'interrupt'];
const LEVEL_N = { ambient: 0, notice: 1, interrupt: 2 };
export const levelRank = (l) => LEVEL_N[l] ?? 0;
const louder = (a, b) => (levelRank(a) >= levelRank(b) ? a : b);

// Brain kinds that leave the app. `complaint` is here and `payment` is not:
// an unhappy customer decays if it waits, a payment confirmation does not.
const INTERRUPT_KINDS = new Set(['damage', 'complaint']);

// Brain kinds that are a real ask but survive an hour on the badge.
const NOTICE_KINDS = new Set(['cancel', 'reschedule', 'eta', 'book', 'price', 'referral']);

// ── EVENTS THAT ARE NOT MESSAGES ─────────────────────────────────────────
// Two facts reach the owner without anybody writing a sentence, and both were
// silent in the app while the SERVER already texted the owner's phone about
// them (functions/index.js sendPushToOwners on quote accept and on payment).
// A person holding the app open learned less than the same person with the
// app closed. The tiers, stated once here so the source cannot invent them:
//
//   quote accepted / declined -> interrupt. A decision on money that was
//     asked for. Accepted needs scheduling today; declined changes what the
//     week is worth. Either way it is the customer's move, not ours.
//   invoice paid by card      -> notice. Money landing is good news, and good
//     news does not get to buzz a pocket. Badge and a line; the ledger has
//     it either way. (Cash and e-transfer are marked BY a person in this app,
//     so they are never news to the person who marked them.)
//
// Neither of these ever contacts a customer. They are the app telling its
// owner what already happened.

// How many second asks a grade will carry into its copy. The brain reports at
// most one today; the cap is here so a future brain that reports three cannot
// turn a notification title into a list.
const ALSO_CAP = 2;

// Human-readable, in the same order the tiers are applied. Exported so a
// Settings screen can state the policy instead of describing it twice.
export const INTERRUPT_REASONS = Object.freeze([
  'they said it is urgent',
  'a damage report',
  'an unhappy customer',
  'a first text from a number you do not have',
  'a new lead from the website'
]);

// ─────────────────────────────────────────────────────────────────────────
// Small storage helpers. Every read is fail-soft: private mode, a full disk
// and a locked-down profile all throw on localStorage, and none of them are
// a reason for the app to stop telling someone their customer texted.
// ─────────────────────────────────────────────────────────────────────────

const K_ASK = 'cwc:notify:ask';       // { at, asks, state }
const K_OFF = 'cwc:notify:off';       // '1' = user switched the layer off
const K_LEDGER = 'cwc:notify:seen';   // { [id]: { at, level } } — interrupt history

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : fallback;
  } catch (e) { return fallback; }
}

function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
}

// ─────────────────────────────────────────────────────────────────────────
// Capability
// ─────────────────────────────────────────────────────────────────────────

function hasWindow() { return typeof window !== 'undefined'; }

export function notifySupported() {
  if (!hasWindow()) return false;
  if (typeof Notification === 'undefined') return false;
  // Notifications are a secure-context API. On http:// the constructor exists
  // but permission can never move off 'default', so offering is a dead end.
  return window.isSecureContext !== false;
}

/** Master switch. Defaults ON; the OS channel still needs permission on top. */
export function notifyEnabled() {
  try { return localStorage.getItem(K_OFF) !== '1'; } catch (e) { return true; }
}

export function setNotifyEnabled(on) {
  try {
    if (on) localStorage.removeItem(K_OFF);
    else localStorage.setItem(K_OFF, '1');
  } catch (e) {}
  if (!on) clearBadge();
}

/**
 * Everything a Settings row needs in one read.
 *   supported   the browser can do OS notifications at all
 *   permission  'granted' | 'denied' | 'default' | 'unsupported'
 *   enabled     the app's own switch
 *   live        OS notifications will actually fire right now
 *   canAsk      an ask would show a browser prompt (vs. being a no-op)
 *   asks        how many times we've offered
 */
export function notifyState() {
  const supported = notifySupported();
  const permission = supported ? Notification.permission : 'unsupported';
  const ask = readJson(K_ASK, {});
  return {
    supported,
    permission,
    enabled: notifyEnabled(),
    live: supported && permission === 'granted' && notifyEnabled(),
    canAsk: supported && permission === 'default',
    asks: Number(ask.asks) || 0,
    lastAskedAt: Number(ask.at) || 0
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Permission — asked in words first, by the browser second
// ─────────────────────────────────────────────────────────────────────────

const OFFER_KEY = 'notify:offer';
const OFFER_GAP_MS = 14 * 86400000;   // a dismissed ask waits a fortnight
const MAX_ASKS = 3;
let offeredThisSession = false;

/**
 * Raise the browser's permission prompt.
 *
 * MUST be called from a user gesture — it is wired to the "Turn on" button in
 * the offer below and is exported for a Settings toggle. Calling it from a
 * timer or on load does nothing on some browsers and auto-denies on others.
 */
export async function requestNotifyPermission() {
  if (!notifySupported()) return 'unsupported';
  const before = Notification.permission;
  let result = before;
  try {
    // Called synchronously so the click's user activation is still live.
    result = await Notification.requestPermission();
  } catch (e) {
    result = 'denied';
  }

  const ask = readJson(K_ASK, {});
  writeJson(K_ASK, {
    // 'default' means they closed the dialog without answering. Recorded as a
    // timestamp so we back off, NOT as a decision — it is not a no.
    state: result,
    at: Date.now(),
    asks: (Number(ask.asks) || 0) + 1
  });

  if (result === 'granted') {
    setNotifyEnabled(true);
    dismissKey(OFFER_KEY);
    toast.success('Alerts on. You\'ll hear about urgent texts, damage and new leads — nothing else.', { duration: 6000 });
  } else if (result === 'denied') {
    // Say it plainly. A silent failure here is how someone ends up believing
    // alerts are on for a week.
    toast('Your browser blocked alerts. You can turn them back on in the site settings beside the address bar.', {
      type: 'warn', icon: 'bell', duration: 9000
    });
  }
  return result;
}

/**
 * Offer alerts, in words, once. `reason` is the concrete thing that just
 * happened — it goes in the first sentence, because an ask that can't name
 * why it's asking is an ask that deserves to be dismissed.
 *
 * Never fires on load. inboundNotifier calls this only after an
 * interrupt-tier event was missed while the app was away.
 */
export function offerNotifyPermission(reason) {
  if (offeredThisSession) return false;
  const s = notifyState();
  if (!s.supported || !s.enabled || s.permission !== 'default') return false;
  if (s.asks >= MAX_ASKS) return false;
  if (s.lastAskedAt && Date.now() - s.lastAskedAt < OFFER_GAP_MS) return false;

  offeredThisSession = true;
  const lead = reason ? `${reason} while you were away from the app.` : 'Something came in while you were away from the app.';
  toast(`${lead} Want your phone to tell you next time? Urgent texts, damage and new leads only — nothing routine.`, {
    type: 'info',
    icon: 'bell',
    // Its own fold lane, alone in it: a fold strips actions, and this row IS
    // its action. There is no version of this toast worth showing without it.
    group: 'notify-offer',
    key: OFFER_KEY,
    duration: 0,
    actionLabel: 'Turn on',
    action: requestNotifyPermission
  });
  return true;
}

// If permission is granted somewhere else — the browser's own site settings,
// another tab — stop offering and take the offer down.
if (hasWindow() && navigator.permissions && navigator.permissions.query) {
  try {
    navigator.permissions.query({ name: 'notifications' }).then((status) => {
      status.onchange = () => {
        if (status.state === 'granted') {
          offeredThisSession = true;
          dismissKey(OFFER_KEY);
        }
      };
    }).catch(() => {});
  } catch (e) {}
}

// ─────────────────────────────────────────────────────────────────────────
// Badge — the only channel that survives the tab being closed
// ─────────────────────────────────────────────────────────────────────────

let baseTitle = '';
let pending = 0;

function applyBadge() {
  // Installed PWA / dock icon. No permission needed on desktop Chrome/Edge;
  // silently unsupported elsewhere, which is fine — it's additive. Both calls
  // return a promise that REJECTS on iOS without notification permission, so
  // the catch is load-bearing: an unhandled rejection here would surface in
  // the console as an app error for a channel that is pure upside.
  try {
    if (navigator.setAppBadge) {
      const p = pending > 0
        ? navigator.setAppBadge(pending)
        : (navigator.clearAppBadge ? navigator.clearAppBadge() : null);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  } catch (e) {}

  // Tab strip. Only meaningful when a tab exists AND is not the one being
  // looked at; an installed PWA has no tab strip and gets the badge above.
  if (typeof document === 'undefined') return;
  if (pending > 0) {
    if (!baseTitle) baseTitle = document.title.replace(/^\(\d+\)\s+/, '');
    document.title = `(${pending}) ${baseTitle}`;
  } else if (baseTitle) {
    document.title = baseTitle;
    baseTitle = '';
  }
}

/** Count n unseen things. Ambient events never call this. Respects the
 *  master switch like every other channel here — setNotifyEnabled(false)
 *  clears the badge, and without this gate the next event simply put it
 *  back, which made the off switch look broken within the minute. */
export function addBadge(n = 1) {
  if (!(n > 0) || !notifyEnabled()) return;
  pending += n;
  applyBadge();
}

export function clearBadge() {
  pending = 0;
  applyBadge();
}

// ─────────────────────────────────────────────────────────────────────────
// Sound
// ─────────────────────────────────────────────────────────────────────────
// One AudioContext for the life of the tab. Browsers cap concurrent contexts,
// so a context per ding meant later dings in a burst failed silently — the
// exact case where a sound matters most.

let audioCtx = null;
let lastChimeAt = 0;
const CHIME_GAP_MS = 2500;

function ctx() {
  if (audioCtx) return audioCtx;
  const Ctx = hasWindow() && (window.AudioContext || window.webkitAudioContext);
  if (!Ctx) return null;
  try { audioCtx = new Ctx(); } catch (e) { return null; }
  return audioCtx;
}

/**
 * Autoplay policy suspends a context created without a gesture, which would
 * make every chime a silent no-op. Prime it on the first real interaction.
 */
export function primeAudioOnGesture() {
  if (!hasWindow()) return;
  const go = () => {
    const c = ctx();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
    window.removeEventListener('pointerdown', go);
    window.removeEventListener('keydown', go);
  };
  window.addEventListener('pointerdown', go, { once: true, passive: true });
  window.addEventListener('keydown', go, { once: true });
}

/** Two-tone ding. `interrupt` widens the interval and holds a touch longer —
 *  the same sound said more firmly, not a second unrelated alarm. Ambient is
 *  silent: a "thanks!" is not worth a noise. */
export function chime(level) {
  if (level === 'ambient' || !notifyEnabled()) return;
  const loud = level === 'interrupt';
  const now = Date.now();
  if (now - lastChimeAt < CHIME_GAP_MS) return;
  const c = ctx();
  if (!c) return;
  lastChimeAt = now;
  try {
    if (c.state === 'suspended') c.resume().catch(() => {});
    const t0 = c.currentTime;
    const tail = loud ? 0.46 : 0.35;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(loud ? 0.22 : 0.16, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + tail);
    gain.connect(c.destination);

    const o1 = c.createOscillator();
    o1.type = 'sine'; o1.frequency.value = 880;
    o1.connect(gain); o1.start(t0); o1.stop(t0 + 0.12);

    const o2 = c.createOscillator();
    o2.type = 'sine'; o2.frequency.value = loud ? 1480 : 1320;
    o2.connect(gain); o2.start(t0 + 0.08); o2.stop(t0 + tail - 0.04);

    o2.onended = () => { try { gain.disconnect(); } catch (e) {} };
  } catch (e) { /* audio is a courtesy, never a failure path */ }
}

// ─────────────────────────────────────────────────────────────────────────
// OS notifications
// ─────────────────────────────────────────────────────────────────────────

// Which delivery path this browser actually honours. Resolved on first use so
// Android doesn't throw once per message.
let osPath = null;   // null = untried | 'ctor' | 'sw' | 'none'

// What tapping a given notification should do. Keyed by the event id so a
// click arriving back from the service worker can still find its handler.
const openHandlers = new Map();
const OPEN_CAP = 60;

function rememberOpen(id, fn) {
  if (!id || typeof fn !== 'function') return;
  openHandlers.set(id, fn);
  if (openHandlers.size > OPEN_CAP) {
    // Map preserves insertion order — drop the oldest.
    const oldest = openHandlers.keys().next().value;
    openHandlers.delete(oldest);
  }
}

function runOpen(id) {
  const fn = openHandlers.get(id);
  if (!fn) return false;
  try { fn(); } catch (e) { console.error('[notify] open handler threw', e); }
  return true;
}

/**
 * The destination an event id names, for the tap that arrives with no handler
 * to run.
 *
 * A handler only exists while the page that registered it is alive. Tap a
 * push notification against a window that has been open since this morning —
 * or one that reloaded, or one whose handler aged out of the 60-entry map —
 * and `runOpen` returns false: the app focuses and stays exactly where it
 * was, which reads as a notification that did nothing. The id already carries
 * the destination (it is the same vocabulary the server stamps on the push
 * payload), so this turns it back into a route.
 *
 * @param {string} id  'thread:<phone>' | 'lead:<id>' | 'invoice:<id>' |
 *                    'quote:<id>' | 'email:<id>'
 * @returns {string} a hash route, or '' when the id names nothing routable
 */
export function hashForPushId(id) {
  const s = String(id || '');
  const at = s.indexOf(':');
  if (at < 1) return '';
  const rest = s.slice(at + 1);
  if (!rest) return '';
  const key = s.slice(0, at);
  // The first four are the vocabulary the server stamps on a push payload.
  // `email` is raised by the app itself rather than the server, and it needs
  // this path more than the others do: an email interrupt fires while the
  // owner is away, which is exactly when the window it came from has been
  // sitting idle long enough for its handler to have aged out.
  const base = key === 'thread' ? '#/comms?t='
    : key === 'ambient' ? '#/tell?card='
    : key === 'lead' ? '#/leads?id='
    : key === 'ask' || key === 'job' ? '#/jobs?id='
    : key === 'quote-view' ? '#/quotes?id='
    : key === 'invoice' ? '#/invoices?id='
    : key === 'quote' ? '#/quotes?id='
    : key === 'email' ? '#/comms?f=email&e='
    : '';
  return base ? base + encodeURIComponent(rest) : '';
}

// The service-worker path can't call a page function directly. When sw.js
// grows a `notificationclick` handler it posts the id back here and the tap
// lands on the same thread the toast would have opened. Until then this
// listener is inert — and harmless.
if (hasWindow() && navigator.serviceWorker) {
  try {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const d = event && event.data;
      if (!d || d.type !== 'CWC_NOTIFICATION_CLICK') return;
      try { window.focus(); } catch (e) {}
      if (runOpen(d.id)) return;
      // No live handler — a long-lived window, a reload since the event, or an
      // id that aged out of the map. The id still names where to go.
      const hash = hashForPushId(d.id);
      if (hash) { try { location.hash = hash; } catch (e) {} }
    });
  } catch (e) {}
}

// Rate limit. A reconnect after a dead zone can deliver a dozen threads at
// once; a dozen OS notifications is not information, it's an assault. Beyond
// the budget everything collapses into one replaceable "N more" row.
const OS_BUDGET = 4;
const OS_WINDOW_MS = 60000;
let osStamps = [];
let osSpilled = 0;

function osBudgetOk() {
  const now = Date.now();
  osStamps = osStamps.filter((t) => now - t < OS_WINDOW_MS);
  if (osStamps.length >= OS_BUDGET) return false;
  osStamps.push(now);
  return true;
}

// ─── WHO IS ALLOWED TO MAKE THE NOISE ────────────────────────────────────
// `silent: true` used to be unconditional, on the reasoning that chime() is the
// single sound source and letting the OS ring too meant two dings for one text.
// That reasoning holds on a desktop and is exactly backwards on a phone.
//
// An OS notification only ever fires when isAway() is true. On a phone "away"
// means the app is backgrounded — and a backgrounded page has its AudioContext
// suspended and its timers throttled, so chime() makes NO SOUND AT ALL. Per the
// Notifications API a silent notification must also not vibrate, and Chrome
// enforces that: `vibrate` on the interrupt branch below was being discarded.
//
// Net effect, every time it mattered most: a damage report arriving at 5am with
// the phone in a pocket raised a notification that was silent AND did not
// buzz. The one channel built to reach someone who is not looking at the screen
// arrived without a sound. That is not a notification, it is a log entry.
//
// So the sound belongs to whichever layer can actually produce it:
//   page visible (desktop, window merely unfocused) → chime() runs → stay
//     silent, and the old two-dings argument is honoured exactly as written.
//   page hidden (phone in a pocket — the case this exists for) → chime() is
//     frozen → the OS rings and vibrates, because nothing else can.
function pageCanChime() {
  if (typeof document === 'undefined') return false;
  // Not hasFocus(): an unfocused-but-visible window still runs its audio clock.
  // Only true hidden/frozen state silences chime().
  return document.visibilityState === 'visible';
}

function osOptions(ev) {
  const opts = {
    body: ev.body || '',
    // Tagged per event id: a chatty customer replaces their own notification
    // instead of building a tower of them in the OS tray.
    tag: 'cwc-' + (ev.id || ev.channel || 'event'),
    renotify: true,
    silent: pageCanChime(),
    // PNG, not SVG, and the monochrome badge — the same pair the service
    // worker's push handler uses (public/sw.js): mobile browsers don't draw an
    // SVG notification icon, and Android tints the badge for the status bar.
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    data: { id: ev.id || null, url: ev.url || '/' }
  };
  if (ev.level === 'interrupt') {
    // Don't let the one that mattered evaporate off the screen unseen.
    opts.requireInteraction = true;
    // Honoured only because `silent` is now false on a hidden page. Left on the
    // interrupt branch alone: a buzz is the loudest thing this module owns and
    // a notice has never been worth one.
    opts.vibrate = [70, 40, 70];
  }
  return opts;
}

function osViaConstructor(ev) {
  const n = new Notification(ev.title, osOptions(ev));
  n.onclick = () => {
    try { window.focus(); } catch (e) {}
    runOpen(ev.id);
    try { n.close(); } catch (e) {}
  };
  if (ev.level !== 'interrupt') setTimeout(() => { try { n.close(); } catch (e) {} }, 25000);
  return true;
}

function osViaServiceWorker(ev) {
  if (!navigator.serviceWorker || !navigator.serviceWorker.ready) return false;
  navigator.serviceWorker.ready
    .then((reg) => reg && reg.showNotification(ev.title, osOptions(ev)))
    .catch(() => {});
  return true;
}

function showOs(ev) {
  const s = notifyState();
  if (!s.live) return false;
  if (!osBudgetOk()) {
    // Spill: one replaceable row that says how much is being held back.
    osSpilled++;
    try {
      const spill = { id: 'spill', title: `${osSpilled} more waiting`, body: `Open ${productName()} to read them.`, level: 'notice', url: '/' };
      if (osPath === 'sw') osViaServiceWorker(spill);
      else if (osPath === 'ctor') osViaConstructor(spill);
    } catch (e) {}
    return false;
  }
  osSpilled = 0;
  rememberOpen(ev.id, ev.open);

  if (osPath === 'sw') return osViaServiceWorker(ev);
  if (osPath === 'none') return false;
  try {
    const ok = osViaConstructor(ev);
    osPath = 'ctor';
    return ok;
  } catch (e) {
    // Chrome for Android: `new Notification()` is an illegal constructor and
    // the ONLY way through is the service worker's registration. This is the
    // branch the owner's phone has always taken — previously into a swallowed
    // throw and total silence.
    osPath = navigator.serviceWorker ? 'sw' : 'none';
    return osPath === 'sw' ? osViaServiceWorker(ev) : false;
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Away — is a person actually looking at this?
// ─────────────────────────────────────────────────────────────────────────
// Not just `document.hidden`. A window that is visible but sitting behind the
// mail client is, to the human in the room, exactly as unwatched as a
// minimised one — and that is the case an OS notification exists for.

export function isAway() {
  if (typeof document === 'undefined') return true;
  if (document.visibilityState !== 'visible') return true;
  return typeof document.hasFocus === 'function' ? !document.hasFocus() : false;
}

// ─────────────────────────────────────────────────────────────────────────
// The interrupt ledger — how we avoid saying the same thing twice
// ─────────────────────────────────────────────────────────────────────────
// Persisted, because the question "have I already interrupted someone about
// this thread?" has to survive a reload. Pruned on every read so it can't
// grow into a junk drawer.

const LEDGER_TTL_MS = 24 * 3600000;
const LEDGER_CAP = 200;
const INTERRUPT_COOLDOWN_MS = 10 * 60000;

// Parsed once and held. rankInbound() runs per inbound thread per snapshot
// and asks this twice, so re-parsing + re-sorting localStorage on every call
// would put a JSON.parse in the hot path of a morning rush for no gain.
let _ledger = null;

function ledger() {
  if (_ledger) return _ledger;
  const raw = readJson(K_LEDGER, {});
  const now = Date.now();
  const out = {};
  const rows = Object.keys(raw)
    .map((k) => [k, raw[k]])
    .filter(([, v]) => v && now - (Number(v.at) || 0) < LEDGER_TTL_MS)
    .sort((a, b) => (Number(b[1].at) || 0) - (Number(a[1].at) || 0))
    .slice(0, LEDGER_CAP);
  for (const [k, v] of rows) out[k] = v;
  _ledger = out;
  return out;
}

/** Have we ever raised an OS notification for this id (within a day)? */
export function alreadyInterrupted(id) {
  if (!id) return false;
  return !!ledger()[id];
}

function recordInterrupt(id, level) {
  if (!id) return;
  const l = ledger();
  l[id] = { at: Date.now(), level };
  _ledger = l;
  writeJson(K_LEDGER, l);
}

function cooledDown(id, level) {
  if (!id) return true;
  const row = ledger()[id];
  if (!row) return true;
  // An escalation always gets through: a chatty thread whose next message is
  // a damage report is not "the same notification again".
  if (levelRank(level) > levelRank(row.level || 'ambient')) return true;
  return Date.now() - (Number(row.at) || 0) > INTERRUPT_COOLDOWN_MS;
}

// ─────────────────────────────────────────────────────────────────────────
// Ranking — reads the brain, adds nothing to it
// ─────────────────────────────────────────────────────────────────────────

// threadInsight only attaches its `urgent` flag to a chip that already exists
// — no intent matched, no chip, and the urgency goes on the floor with it.
// "need someone urgently, water is pouring in" would otherwise grade the same
// as "thanks!". Consulted ONLY when the insight is null, so this can never
// disagree with a chip the inbox is showing, and it reads the brain's own
// URGENT_RE via parseMessage rather than a second rule invented here.
function bareUrgency(thread) {
  const ms = thread.lastMsgAt && thread.lastMsgAt.toMillis ? thread.lastMsgAt.toMillis() : 0;
  if (!ms || Date.now() - ms > 86400000) return false;
  try { return !!parseMessage(thread.lastMsgPreview, ms).urgent; }
  catch (e) { return false; }
}

// ── The second ask ───────────────────────────────────────────────────────
// threadInsight reports ONE kind — the one its priority order named first —
// and, since the multi-intent work landed, every OTHER intent genuinely
// present in the same message as `secondaryKinds`. Grading on the primary
// alone is a real miss, not a cosmetic one: "can we move friday? also the
// screen in the back door is smashed" reads as `reschedule`, which is a
// notice, and the damage report never leaves the building.
//
// So the tier a message deserves is the LOUDEST thing in it. This walks the
// secondaries through the SAME two maps the primary uses — no second
// vocabulary, no new kinds — and can only ever raise a grade. Kinds outside
// both maps (praise, payment, service, recurring) are still real reads and
// still show as a chip in the inbox; they simply do not move a tier, exactly
// as they do not when they are the primary.
function walkSecondary(insight, st) {
  const kinds = (insight && insight.secondaryKinds) || [];
  for (const k of kinds) {
    if (INTERRUPT_KINDS.has(k)) {
      st.level = louder(st.level, 'interrupt');
      st.tone = 'error';
    } else if (NOTICE_KINDS.has(k)) {
      st.level = louder(st.level, 'notice');
      if (st.tone === 'info') st.tone = 'warn';
    } else {
      continue;
    }
    st.reasons.push(k);
    if (st.also.length < ALSO_CAP) st.also.push(k);
  }
}

/**
 * Grade one inbound thread.
 *
 * opts.ar  — { owed, days } if this customer is sitting on aged unpaid work.
 *            Supplied by the caller because reading invoices is the store's
 *            job, not this module's.
 *
 * Returns { level, tone, sticky, reasons, also, insight, urgent, stranger }.
 * `also` is the second ask in the same message (kinds, capped) — what a
 * notification headline needs to say "damage + reschedule" instead of
 * "damage", which is the difference between a dispatcher opening the app and
 * a dispatcher opening the app twice.
 */
export function rankInbound(thread, opts = {}) {
  const insight = opts.insight !== undefined ? opts.insight : threadInsight(thread);
  const urgent = insight ? !!insight.urgent : !!(thread.lastMsgPreview && bareUrgency(thread));
  const kind = insight ? insight.kind : null;
  const matched = thread.matchedKind || 'unknown';
  const stranger = matched === 'unknown' || matched === 'lead';

  const reasons = [];
  const also = [];
  let level = 'ambient';
  let tone = 'info';

  if (urgent) { level = 'interrupt'; tone = 'error'; reasons.push('urgent'); }
  if (kind && INTERRUPT_KINDS.has(kind)) {
    level = 'interrupt';
    tone = 'error';
    reasons.push(kind);
  }

  // A number the CRM doesn't recognise is a possible new customer — the same
  // read the inbox already renders as its "New" chip. The FIRST text from one
  // is a lead walking in the door and leaves the app; the eighth is a
  // conversation and stays in it.
  if (stranger) {
    reasons.push('new number');
    if (!alreadyInterrupted('thread:' + thread.id)) {
      level = louder(level, 'interrupt');
      if (tone === 'info') tone = 'warn';
    } else {
      level = louder(level, 'notice');
      if (tone === 'info') tone = 'warn';
    }
  }

  if (level === 'ambient' && kind && NOTICE_KINDS.has(kind)) {
    level = 'notice';
    tone = 'warn';
    reasons.push(kind);
  }

  // The second ask in the same message — same maps, raise only.
  {
    const st = { level, tone, reasons, also };
    walkSecondary(insight, st);
    level = st.level;
    tone = st.tone;
  }

  // Money on the table raises the floor one step. "Can you come Friday" from
  // someone sitting on a 40-day-old invoice is not the same message as the
  // same words from someone square with you. It never LOWERS a read, and it
  // can never reach interrupt on its own: owing money is loud, but it is not
  // an emergency, and a phone that buzzes for it will be silenced for
  // everything.
  if (opts.ar && level === 'ambient') { level = 'notice'; tone = 'warn'; }

  // The only two reads that refuse to time out on screen: something broke, or
  // they said it can't wait. Damage reported as the SECOND ask is still
  // damage — the toast that carries it must not evaporate either.
  const sticky = urgent || kind === 'damage' || also.includes('damage');

  return { level, tone, sticky, reasons, also, insight, urgent, stranger };
}

/**
 * Grade a lead row. A web lead is somebody filling in a form at 8pm — the one
 * thing in this app with a shelf life measured in minutes.
 */
export function rankLead(lead) {
  const reasons = ['new lead'];
  if (lead && lead.webLead) reasons.push('website');
  return { level: 'interrupt', tone: 'warn', sticky: false, reasons };
}

// ─────────────────────────────────────────────────────────────────────────
// Email — the third source, graded against the SAME policy
// ─────────────────────────────────────────────────────────────────────────
// The Gmail bridge has been landing mail in Firestore for weeks and nothing
// in the app has ever said a word about it: no badge, no toast, no buzz. An
// email that says "cancel tomorrow, we're away" is invisible unless somebody
// opens Comms AND switches folders. That is the exact failure this whole
// module exists to prevent, arriving down a different pipe.
//
// The header of this file promised that when a second source appeared it
// would NOT get to invent its own idea of urgent. So email is graded by the
// two maps above and nothing else — same kinds, same words, same three tiers
// the inbox chip already shows. Two honest differences, both stated:
//
//   1. FRESHNESS GATES THE OS. SMS arrives the second it is sent. Email
//      arrives when a polling Apps Script next runs, so "just now" in this
//      collection can mean an hour ago. An interrupt is a claim that
//      something is happening NOW; past EMAIL_FRESH_MS the same message is
//      history and grades one step down. A buzz about history is how a
//      person learns to ignore buzzes.
//   2. A STRANGER'S EMAIL IS NOT A STRANGER'S TEXT. An unknown NUMBER
//      texting a cleaning company is a customer — that is what rankInbound's
//      stranger rule is reading. An unknown ADDRESS emailing one is as
//      likely to be a newsletter, a supplier or spam. So an unrecognised
//      sender is worth a badge and a line and is never allowed to reach the
//      OS on its own. It still shows as "New" on the row, exactly as today.
//
// Everything else is deliberately identical: damage and complaint leave the
// app, an explicit urgent read leaves the app, real asks stay in it as a
// notice, aged money owing raises the floor one step, and thanks/praise/
// receipts are ambient.
const EMAIL_FRESH_MS = 6 * 3600000;

// WIRED. The source is the email effect in inboundNotifier.svelte.js: it
// primes on the first snapshot (a collection that has been filling for weeks
// is history, not events), diffs against its own persisted high-water mark,
// skips anything already read or archived, and hands in the insight the
// EmailDeck row computed with the same emailInsight() call. If a second
// freshness rule is ever wanted, it does not go here: EMAIL_FRESH_MS below is
// the only one, and it grades DOWN, never up.
/**
 * Grade one inbound email.
 *
 * email    — an /emails doc: { id, receivedAt, matchedKind, read, archived… }
 * opts.insight — the threadInsight the EmailDeck row already computed for
 *            this message (subject + snippet, shaped as a thread). Passed in
 *            for the same reason rankInbound takes one: the toast and the
 *            chip must provably be reading the same object.
 * opts.ar  — { owed, days } if this sender is sitting on aged unpaid work.
 *
 * Returns the same shape as rankInbound:
 *   { level, tone, sticky, reasons, also, insight, urgent, stranger }
 */
export function rankEmail(email, opts = {}) {
  const insight = opts.insight || null;
  const kind = insight ? insight.kind : null;
  const urgent = insight ? !!insight.urgent : false;
  const matched = (email && email.matchedKind) || 'unknown';
  const stranger = matched === 'unknown';
  const at = Number(email && email.receivedAt) || 0;
  const fresh = at > 0 && Date.now() - at < EMAIL_FRESH_MS;

  const reasons = ['email'];
  const also = [];
  let level = 'ambient';
  let tone = 'info';

  if (urgent) { level = 'interrupt'; tone = 'error'; reasons.push('urgent'); }
  if (kind && INTERRUPT_KINDS.has(kind)) {
    level = 'interrupt';
    tone = 'error';
    reasons.push(kind);
  }

  if (level === 'ambient' && kind && NOTICE_KINDS.has(kind)) {
    level = 'notice';
    tone = 'warn';
    reasons.push(kind);
  }

  // The second ask — the same walk the SMS grade takes.
  {
    const st = { level, tone, reasons, also };
    walkSecondary(insight, st);
    level = st.level;
    tone = st.tone;
  }

  // Difference 2 — never on its own, and never past a notice.
  if (stranger) {
    reasons.push('new sender');
    level = louder(level, 'notice');
    if (tone === 'info') tone = 'warn';
  }

  // Aged money owing raises the floor exactly one step, as it does for texts.
  if (opts.ar && level === 'ambient') { level = 'notice'; tone = 'warn'; }

  // Difference 1 — the freshness gate, applied LAST so it can only lower a
  // read the maps already made, never raise one.
  if (level === 'interrupt' && !fresh) {
    level = 'notice';
    reasons.push('older than today');
  }

  const sticky = fresh && (urgent || kind === 'damage' || also.includes('damage'));

  return { level, tone, sticky, reasons, also, insight, urgent, stranger };
}

// ─────────────────────────────────────────────────────────────────────────
// notify() — the single door
// ─────────────────────────────────────────────────────────────────────────

const TOAST_LIFE = { interrupt: 20000, notice: 12000, ambient: 7000 };

/**
 * Deliver one event across whichever channels are honest right now.
 *
 * ev:
 *   id          stable identity. Drives OS tag, toast key and the interrupt
 *               ledger, so the same subject replaces itself instead of
 *               stacking. REQUIRED for anything above ambient.
 *   level       'interrupt' | 'notice' | 'ambient'
 *   tone        toast type: 'error' | 'warn' | 'info' | 'success'
 *   channel     fold lane for the toast queue ('inbound', 'lead', …). Keeps
 *               a customer text from being folded into an unrelated warning
 *               that happens to wear the same tone.
 *   title       who / what. Used as the OS notification headline.
 *   body        the line under it (already clipped by the caller).
 *   message     full toast copy; falls back to "title — body".
 *   countLabel  toast copy once this row has collapsed repeats ('{n}').
 *   sticky      toast never auto-dismisses
 *   icon        Icon name for the toast
 *   open        what tapping does, in BOTH the toast and the OS notification
 *   url         deep link recorded for the service-worker click path
 *
 * Returns { toastId, os, badged }.
 */
export function notify(ev) {
  const level = LEVELS.includes(ev.level) ? ev.level : 'ambient';
  const id = ev.id || null;
  const message = ev.message || (ev.body ? `${ev.title} — ${ev.body}` : ev.title || '');
  const away = isAway();

  // ── In-app: always. The toast is the channel that never needs permission
  // and never lies about whether it was delivered.
  const toastId = toast(message, {
    type: ev.tone || (level === 'interrupt' ? 'error' : level === 'notice' ? 'warn' : 'info'),
    icon: ev.icon || 'bell',
    group: ev.channel || 'notify',
    key: id ? `${ev.channel || 'notify'}:${id}:${level}` : undefined,
    countLabel: ev.countLabel,
    duration: ev.sticky ? 0 : TOAST_LIFE[level],
    onclick: typeof ev.open === 'function' ? ev.open : undefined
  });

  // ── Badge: anything that outlives a glance. Ambient never counts — a badge
  // that includes "thanks!" is a badge nobody clears.
  let badged = false;
  if (level !== 'ambient' && away) { addBadge(1); badged = true; }

  // ── OS: interrupt only, and only when nobody is looking. This is the line
  // the whole module exists to hold. A reschedule request is not worth a
  // buzz in someone's pocket; a damage report is.
  let os = false;
  if (level === 'interrupt') {
    if (away && cooledDown(id, level)) {
      os = showOs({
        id,
        title: ev.title || productName(),
        body: ev.body || '',
        level,
        url: ev.url || '/',
        open: ev.open
      });
    }
    // Recorded on DELIVERY, not on reaching the OS. The ledger answers "has
    // the app already said this once?", and a toast that landed in front of a
    // watching user — or while the OS channel had no permission — is exactly
    // as said as a buzz. Recording only OS successes left two loops open: a
    // stranger texting while Sam watched re-graded as a brand-new lead on
    // every single message, and a denied-permission browser did the same
    // forever. Either way the next text is a conversation, not a doorbell.
    recordInterrupt(id, level);
  }

  return { toastId, os, badged };
}

/** Called when the user comes back — the badge has done its job. */
export function notifySeen() {
  clearBadge();
  osSpilled = 0;
}

// Test / teardown seam. Exported so a user swap can drop a previous
// identity's interrupt history instead of grading the new one against it.
export function resetNotifyMemory() {
  openHandlers.clear();
  osStamps = [];
  osSpilled = 0;
  offeredThisSession = false;
  osPath = null;
  _ledger = null;
  clearBadge();
  try { localStorage.removeItem(K_LEDGER); } catch (e) {}
}
