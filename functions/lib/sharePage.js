// The link preview for a customer link — pure, so it is tested without
// Firebase. sharePage (share-page-fns.js) serves the app's own index.html with
// these tags put in, so a texted link previews as
//   "Quote #1001 from Northside Lawn Care" · "$84.00 · valid until Oct 29"
// instead of "CrewDocket". Messaging apps read these tags from the HTML
// without running any script, which is why they have to be in the page the
// server sends, not added by the app afterwards.
//
// What goes in a preview is what anyone the link is forwarded to would see
// on the page anyway, minus the customer's name: previews show up in group
// chats and lock screens. And the page asks search engines to stay out.

'use strict';

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const money = (n) => '$' + (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const TOKEN_RE = /^(quote|inv|bundle|hub)_\w{1,120}$/i;

function niceDate(iso) {
  const s = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const d = new Date(s + 'T12:00:00Z');
  return d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/**
 * Title + description for a share doc. Returns null when the token or doc is
 * not something we preview (the page then gets the plain app shell).
 */
function previewFor(token, share) {
  if (!TOKEN_RE.test(String(token || '')) || !share || typeof share !== 'object') return null;
  if (share.retired === true || share.kind === 'retired') return null;
  const biz = String((share.business && share.business.name) || '').trim();
  const from = biz ? ` from ${biz}` : '';
  const t = String(token).toLowerCase();
  // The customer page: no amounts or dates in the preview — it shows on a
  // lock screen and in whatever chat the link is forwarded to.
  if (share.kind === 'hub' || t.startsWith('hub_')) {
    return {
      siteName: biz,
      title: biz ? `Your page with ${biz}` : 'Your page',
      description: 'Your visits, bills and quotes in one place.'
    };
  }
  if (share.kind === 'bundle' || t.startsWith('bundle_')) {
    const n = Array.isArray(share.quotes) ? share.quotes.length : 0;
    return {
      siteName: biz,
      title: `${n === 1 ? 'Your quote' : n + ' quotes'}${from}`,
      description: 'Tap to see the options and accept from your phone.'
    };
  }
  const num = share.num != null ? '#' + share.num : '';
  const amount = Number(share.grand ?? share.total) || 0;
  if (t.startsWith('inv_')) {
    const paid = share.paid === true || String(share.status || '').toLowerCase() === 'paid';
    return {
      siteName: biz,
      title: `Invoice ${num}${from}`.replace(/\s+/g, ' ').trim(),
      description: paid ? 'Paid — thank you.' : (amount > 0 ? `${money(amount)} due. Tap to view and pay.` : 'Tap to view.')
    };
  }
  const status = String(share.status || '').toLowerCase();
  const until = niceDate(share.expires);
  const tail = status === 'accepted' ? 'Accepted — thank you.'
    : status === 'declined' ? 'Declined.'
    : `Tap to view and accept${until ? ` · valid until ${until}` : ''}.`;
  return {
    siteName: biz,
    title: `Quote ${num}${from}`.replace(/\s+/g, ' ').trim(),
    description: amount > 0 ? `${money(amount)} · ${tail}` : tail
  };
}

/**
 * The app shell with the preview tags in. Replaces the <title>, removes any
 * existing description/og/twitter tags the shell carries, and adds ours plus
 * noindex just before </head>. Returns the html unchanged when there is no
 * </head> to anchor on.
 */
function injectPreview(html, p, url) {
  const src = String(html || '');
  if (!p || !/<\/head>/i.test(src)) return src;
  const tags = [
    `<meta name="robots" content="noindex, nofollow">`,
    `<meta name="description" content="${esc(p.description)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${esc(p.title)}">`,
    `<meta property="og:description" content="${esc(p.description)}">`,
    p.siteName ? `<meta property="og:site_name" content="${esc(p.siteName)}">` : '',
    url ? `<meta property="og:url" content="${esc(url)}">` : '',
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${esc(p.title)}">`,
    `<meta name="twitter:description" content="${esc(p.description)}">`
  ].filter(Boolean).join('\n    ');
  return src
    .replace(/<meta\s+(?:name|property)=["'](?:description|robots|og:[^"']*|twitter:[^"']*)["'][^>]*>\s*/gi, '')
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(p.title)}</title>`)
    .replace(/<\/head>/i, `    ${tags}\n  </head>`);
}

// ─── The request form: /r/<id> ─────────────────────────────────────────────
// A business posts this on Facebook, Google and its website. It used to
// preview as plain "CrewDocket"; it previews as the business now. Everything
// in it is on the public form page already (name + the services it offers).
const FORM_ID_RE = /^[a-z0-9]{12,40}$/;

/** The form id from /r/<id> (optionally with a trailing /), else ''. */
function formIdFromPath(path) {
  const m = /^\/r\/([^/?#]+)\/?$/.exec(String(path || ''));
  if (!m) return '';
  const id = m[1].toLowerCase();
  return FORM_ID_RE.test(id) ? id : '';
}

/** Title + description for a publicForms doc, or null (plain shell). */
function formPreviewFor(id, form) {
  if (!FORM_ID_RE.test(String(id || '')) || !form || typeof form !== 'object') return null;
  if (form.active === false) return null;
  const biz = String((form.business && form.business.name) || '').trim();
  const services = (Array.isArray(form.services) ? form.services : [])
    .map((s) => String(s || '').trim()).filter(Boolean);
  // Three names read as a menu; the rest is "and more", not a wall.
  const shown = services.slice(0, 3).join(' · ');
  const more = services.length > 3 ? ' and more' : '';
  return {
    siteName: biz,
    title: biz ? `Request a quote from ${biz}` : 'Request a quote',
    description: shown
      ? `${shown}${more}. Tell us what you need — it takes a minute.`
      : 'Tell us what you need — it takes a minute.'
  };
}

/** The token from the request path: /s/<token> (optionally with a trailing /). */
function tokenFromPath(path) {
  const m = /^\/s\/([^/?#]+)\/?$/.exec(String(path || ''));
  if (!m) return '';
  let t = m[1];
  try { t = decodeURIComponent(t); } catch (_) { /* keep raw */ }
  return TOKEN_RE.test(t) ? t : '';
}

module.exports = { previewFor, injectPreview, tokenFromPath, TOKEN_RE, esc, formIdFromPath, formPreviewFor, FORM_ID_RE };
