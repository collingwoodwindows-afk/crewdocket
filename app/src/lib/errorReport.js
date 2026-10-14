// Crash reports: send each NEW error this phone hits to the CrewDocket team
// (functions/error-fns.js clientError → the platform console), once per
// session, at most a handful. main.js files every error in its own log first
// and loads this module only when there is one to send, so it costs the boot
// path nothing.
//
// Nothing personal leaves the phone: emails and phone numbers are blanked
// here AND on the server, a customer link's path is cut to /s or /r, and no
// business, user or record id is attached.
import { fnUrl } from './env.js';
// demo.js's DEMO, worked out from the same build-time flags rather than
// imported: importing it here split demo.js into its own startup file.
const SAMPLE = import.meta.env.VITE_DEMO === '0' ? false : (import.meta.env.VITE_DEMO === '1' || !!import.meta.env.DEV);

const MAX_PER_SESSION = 6;
const sent = new Set();

const scrub = (s) => String(s == null ? '' : s)
  .replace(/[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/gi, '[email]')
  .replace(/\b(quote|inv|bundle|hub)_\d+_[a-z0-9]{8,}\b/gi, '[link]');

/** Where in the app it happened: the hash route, or /s and /r for customer pages. */
export function reportRoute(loc = location) {
  const path = String(loc.pathname || '');
  if (/^\/s\//.test(path)) return '/s';
  if (/^\/r\//.test(path)) return '/r';
  const hash = String(loc.hash || '').replace(/^#/, '').split('?')[0];
  return /^\/?[\w/-]{0,59}$/.test(hash) ? hash : '';
}

function build() {
  try { return (document.querySelector('script[type="module"][src]')?.getAttribute('src') || '').split('/').pop() || ''; }
  catch { return ''; }
}

/** @param {{sig: string, source: string, name: string, message: string, frame: string, stack: string}} entry */
export function reportError(entry) {
  try {
    if (!entry || !entry.sig || sent.has(entry.sig) || sent.size >= MAX_PER_SESSION) return;
    if (entry.source === 'resource') return;   // a failed image is not a crash
    if (SAMPLE) return;                        // the sample business reports to nobody
    sent.add(entry.sig);
    const body = JSON.stringify({
      source: entry.source,
      name: String(entry.name || '').slice(0, 60),
      message: scrub(entry.message).slice(0, 300),
      frame: scrub(entry.frame).slice(0, 200),
      stack: scrub(entry.stack).slice(0, 1500),
      v: build(),
      route: reportRoute(),
      ua: String(navigator.userAgent || '').slice(0, 200),
      standalone: !!(window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone)
    });
    const url = fnUrl('clientError');
    if (navigator.sendBeacon && navigator.sendBeacon(url, body)) return;
    fetch(url, { method: 'POST', body, keepalive: true, mode: 'no-cors' }).catch(() => {});
  } catch { /* reporting must never become the next error */ }
}
