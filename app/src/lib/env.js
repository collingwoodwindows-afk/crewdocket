// The Firebase project this app talks to. CrewDocket has exactly one: every
// business lives inside it, separated by the database rules — there is no
// per-customer build and nothing here changes per customer.
//
// Everything in this file ships to the browser. The Firebase web config is
// designed to be public; secrets (Twilio, Stripe, Anthropic) live only in the
// functions' Secret Manager.

export const PRODUCT_NAME = 'CrewDocket';

function envStr(key) {
  let raw;
  try { raw = import.meta.env?.[key]; } catch { raw = undefined; }
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}
function isDevServer() {
  try { return import.meta.env?.DEV === true; } catch { return false; }
}

// `npm run dev:local` runs the app against the Firebase emulators on this
// machine, under a throwaway `demo-` project id the emulators never send
// anywhere. Only the dev server honours the switch: a production build
// ignores it, so a shipped app can never be pointed at a laptop.
export const USE_EMULATORS = isDevServer() && envStr('VITE_EMULATORS') === '1';
export const EMULATOR_HOST = '127.0.0.1';
export const EMULATOR_PORTS = Object.freeze({ auth: 9099, firestore: 8080, functions: 5001, storage: 9199 });

// Google sign-in runs its helper page on authDomain. On a phone (iOS Safari,
// and every home-screen install) a helper on a DIFFERENT site than the app
// can't hand the login back, so Google sign-in silently went nowhere. Served
// from one of our own hosting domains, the helper is same-site. All three are
// authorized redirect URIs on the OAuth client.
const SAME_SITE_AUTH = ['app.crewdocket.com', 'crewdocket.web.app', 'crewdocket.firebaseapp.com'];
const here = typeof location !== 'undefined' ? location.hostname : '';
const LIVE_CONFIG = {
  apiKey:            'AIzaSyAP5MOko5gJ6PDtPa0vkj8JBJqvJlHSpvk',
  authDomain:        SAME_SITE_AUTH.includes(here) ? here : 'crewdocket.firebaseapp.com',
  projectId:         'crewdocket',
  storageBucket:     'crewdocket.firebasestorage.app',
  messagingSenderId: '200178989458',
  appId:             '1:200178989458:web:4639276f3542753b8be94b'
};
const EMULATOR_CONFIG = {
  apiKey:            'demo-key',
  authDomain:        'demo-crewdocket.firebaseapp.com',
  projectId:         'demo-crewdocket',
  storageBucket:     'demo-crewdocket.appspot.com',
  messagingSenderId: '0',
  appId:             '1:0:web:0'
};

export const FB_CONFIG = Object.freeze(USE_EMULATORS ? EMULATOR_CONFIG : LIVE_CONFIG);

export const FN_REGION = 'us-central1';

// VITE_FN_BASE points a dev build at some other functions host by hand.
export const FN_BASE = (envStr('VITE_FN_BASE') ||
  (USE_EMULATORS
    ? `http://${EMULATOR_HOST}:${EMULATOR_PORTS.functions}/${FB_CONFIG.projectId}/${FN_REGION}`
    : `https://${FN_REGION}-${FB_CONFIG.projectId}.cloudfunctions.net`)).replace(/\/+$/, '');

export function fnUrl(name) {
  return `${FN_BASE}/${String(name || '').replace(/^\/+/, '')}`;
}

// The origin customer share links are built against.
export function appOrigin() {
  try { return location.origin; } catch { return ''; }
}

let customerShareHost = '';

export function setCustomerShareHost(host) {
  customerShareHost = typeof host === 'string' && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)
    ? host.toLowerCase() : '';
}

// ─── Customer links ────────────────────────────────────────────────────────
// A customer's quote / invoice / proposal link: `/s/<token>`. Hosting sends
// that path to the sharePage function, which serves the app with the
// business's name and the amount in the link-preview tags (so a texted link
// previews as "Northside Lawn Care — Quote #1001 · $84.00", not "CrewDocket").
// Links already sent as `/?share=<token>` keep working: every reader below
// accepts both. `preview` marks the office's own look (no "they opened it").
export function shareLink(token, { preview = false } = {}) {
  const t = String(token || '');
  if (!t) return '';
  const origin = customerShareHost ? 'https://' + customerShareHost : appOrigin();
  return `${origin}/s/${encodeURIComponent(t)}${preview ? '?preview=1' : ''}`;
}

/** The share token this page was opened with — `/s/<token>` or `?share=<token>` — else ''. */
export function shareTokenFromLocation(loc) {
  try {
    const l = loc || location;
    const p = /^\/s\/([^/?#]+)\/?$/.exec(l.pathname || '');
    const q = /[?&]share=([^&#]+)/.exec(l.search || '');
    const raw = p ? p[1] : q ? q[1] : '';
    if (!raw) return '';
    try { return decodeURIComponent(raw); } catch { return raw; }
  } catch { return ''; }
}

/** True when this page load is a customer link (either form). */
export function isShareLocation(loc) {
  return !!shareTokenFromLocation(loc);
}

// ─── The request form ──────────────────────────────────────────────────────
// `/r/<id>`: hosting sends it to sharePage too, which fills the preview with
// "Request a quote from <business>" and its services — the link an owner
// posts on Facebook and Google used to preview as plain "CrewDocket". Links
// already handed out as `/?form=<id>` keep working.
const FORM_ID_RE = /^[a-z0-9]{12,40}$/;

/** True when the page was opened as a request form (either link shape). */
export function isFormLocation(loc) {
  try {
    const l = loc || location;
    return /^\/r\/[^/?#]+\/?$/.test(l.pathname || '') || /[?&]form=/.test(l.search || '');
  } catch { return false; }
}

/** The form id in the link, lower-cased — '' when absent or malformed. */
export function formIdFromLocation(loc) {
  try {
    const l = loc || location;
    const p = /^\/r\/([^/?#]+)\/?$/.exec(l.pathname || '');
    const q = /[?&]form=([^&#]+)/.exec(l.search || '');
    const id = String(p ? p[1] : q ? q[1] : '').toLowerCase();
    return FORM_ID_RE.test(id) ? id : '';
  } catch { return ''; }
}
