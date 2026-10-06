// Where a new business came from — read off the link that brought the owner
// to signup, so the platform view can say which promotion worked.
//
// A link carries it as ?ref=… (our own links: the website's buttons, "Made
// with CrewDocket" on customer pages, an owner's referral link) and/or the
// usual utm_source / utm_medium / utm_campaign. The FIRST touch wins and is
// kept on this device for 30 days, so someone who looks today and signs up
// next week is still counted for what brought them. Nothing personal is read
// or stored: tags and the referring site's host name only.

const KEY = 'cd:signupSource';
const KEEP_MS = 30 * 86400e3;
const FIELDS = ['ref', 'utm_source', 'utm_medium', 'utm_campaign'];

// Tags are short, plain words: anything else is dropped, never stored.
const clean = (v) => {
  const s = String(v == null ? '' : v).trim().toLowerCase().slice(0, 40);
  return /^[a-z0-9][a-z0-9._-]*$/.test(s) ? s : '';
};

function paramsFromLocation(loc) {
  const out = new URLSearchParams(loc.search || '');
  const hash = String(loc.hash || '');
  const q = hash.indexOf('?');
  if (q !== -1) for (const [k, v] of new URLSearchParams(hash.slice(q + 1))) if (!out.has(k)) out.set(k, v);
  return out;
}

/** The tags on this URL plus the referring host, or null if there are none. */
export function sourceFromUrl(loc, referrer = '') {
  const p = paramsFromLocation(loc);
  const src = {};
  for (const f of FIELDS) { const v = clean(p.get(f)); if (v) src[f] = v; }
  let host = '';
  try { host = referrer ? new URL(referrer).hostname.replace(/^www\./, '') : ''; } catch { host = ''; }
  if (host && !/(^|\.)crewdocket\.(com|web\.app|firebaseapp\.com)$/.test(host) && host !== 'localhost') {
    src.referrer = clean(host.replace(/[^a-z0-9.-]/gi, ''));
    if (!src.referrer) delete src.referrer;
  }
  return Object.keys(src).length ? src : null;
}

/** Remember this visit's source unless an earlier one is still fresh. */
export function captureSignupSource(loc = location, referrer = document.referrer) {
  const now = sourceFromUrl(loc, referrer);
  if (!now) return;
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (kept && Date.now() - kept.at < KEEP_MS) return;
    localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), src: now }));
  } catch { /* no storage: the URL still carries it on this visit */ }
}

/** The source to send with signup: the kept first touch, else this URL's. */
export function signupSource(loc = location, referrer = document.referrer) {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (kept && kept.src && Date.now() - kept.at < KEEP_MS) return kept.src;
  } catch { /* fall through */ }
  return sourceFromUrl(loc, referrer);
}
