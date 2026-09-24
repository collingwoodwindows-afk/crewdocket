// The Firebase project this app talks to. CrewDocket has exactly one: every
// business lives inside it, separated by the database rules — there is no
// per-customer build and nothing here changes per customer.
//
// Everything in this file ships to the browser. The Firebase web config is
// designed to be public; secrets (Twilio, Stripe, Anthropic) live only in the
// functions' Secret Manager.

export const PRODUCT_NAME = 'CrewDocket';

export const FB_CONFIG = Object.freeze({
  apiKey:            'AIzaSyAP5MOko5gJ6PDtPa0vkj8JBJqvJlHSpvk',
  authDomain:        'crewdocket.firebaseapp.com',
  projectId:         'crewdocket',
  storageBucket:     'crewdocket.firebasestorage.app',
  messagingSenderId: '200178989458',
  appId:             '1:200178989458:web:4639276f3542753b8be94b'
});

export const FN_REGION = 'us-central1';

// VITE_FN_BASE exists only to point a dev build at the functions emulator.
function envStr(key) {
  let raw;
  try { raw = import.meta.env?.[key]; } catch { raw = undefined; }
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

export const FN_BASE = (envStr('VITE_FN_BASE') ||
  `https://${FN_REGION}-${FB_CONFIG.projectId}.cloudfunctions.net`).replace(/\/+$/, '');

export function fnUrl(name) {
  return `${FN_BASE}/${String(name || '').replace(/^\/+/, '')}`;
}

// The origin customer share links are built against.
export function appOrigin() {
  try { return location.origin; } catch { return ''; }
}
