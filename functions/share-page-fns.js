// A customer's link, served with its preview: sharePage.
//
//   GET /s/<token>     (hosting rewrites /s/** here — firebase.json)
//
// Answers the app's own index.html with the link-preview tags filled in from
// the share doc (lib/sharePage.js): "Quote #1001 from Northside Lawn Care ·
// $84.00". The page itself is the ordinary app: main.js sees the /s/ path and
// mounts the customer view, exactly as for the older /?share= links.
//
// The shell is read from the site's own /index.html (a real file, so hosting
// serves it without coming back here) and kept for five minutes. If anything
// goes wrong — unknown token, the shell unreachable — the customer is sent to
// /?share=<token>, the plain app page: a link never breaks because its
// preview could not be made.

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const P = require('./lib/sharePage.js');

const db = () => admin.firestore();

// Where to read the shell from. Blank = the host the request came in on
// (production). The emulators point it at the dev server.
const SHELL_ORIGIN = defineString('SHARE_SHELL_ORIGIN', { default: '' });
const SHELL_TTL_MS = 5 * 60 * 1000;
const SITE_HOSTS = new Set(['crewdocket.web.app', 'crewdocket.firebaseapp.com', 'crewdocket.com', 'app.crewdocket.com']);
const DEFAULT_HOST = 'crewdocket.web.app';
let shell = { html: '', at: 0, origin: '' };

async function shellHtml(origin) {
  const now = Date.now();
  if (shell.html && shell.origin === origin && now - shell.at < SHELL_TTL_MS) return shell.html;
  const res = await fetch(origin + '/index.html', { headers: { 'Cache-Control': 'no-cache' } });
  if (!res.ok) throw new Error('shell ' + res.status);
  const html = await res.text();
  if (!/<\/head>/i.test(html)) throw new Error('shell has no head');
  shell = { html, at: now, origin };
  return html;
}

exports.sharePage = onRequest({ invoker: 'public' }, async (req, res) => {
  if (/^\/r\//.test(req.path || '')) return formPage(req, res);
  const token = P.tokenFromPath(req.path);
  const fallback = token ? '/?share=' + encodeURIComponent(token) : '/';
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).send('GET only');
  if (!token) return res.redirect(302, fallback);
  try {
    const snap = await db().doc(`publicShares/${token}`).get();
    const asked = String(req.get('x-forwarded-host') || req.hostname || '').toLowerCase();
    const share = snap.exists ? snap.data() : null;
    let branded = false;
    if (!SITE_HOSTS.has(asked) && /^[a-z0-9.-]+$/.test(asked) && share?.org) {
      const owner = await db().doc('orgs/' + share.org).get();
      const domain = owner.get('customerShareDomain');
      branded = domain?.active === true && domain.host === asked;
    }
    if (asked.startsWith('billing.') && !branded) {
      const canonical = new URL(token ? '/s/' + encodeURIComponent(token) : '/', 'https://app.crewdocket.com');
      if (req.query?.preview === '1') canonical.searchParams.set('preview', '1');
      return res.redirect(302, canonical.href);
    }
    const preview = P.previewFor(token, share);
    if (!preview) return res.redirect(302, fallback);
    // Branded links use the canonical app shell, even when the page URL uses the business domain.
    const host = branded || SITE_HOSTS.has(asked) ? asked : DEFAULT_HOST;
    const shellHost = branded ? 'app.crewdocket.com' : host;
    const origin = (SHELL_ORIGIN.value() || `https://${shellHost}`).replace(/\/+$/, '');
    const html = P.injectPreview(await shellHtml(origin), preview, `https://${host}/s/${encodeURIComponent(token)}`);
    // Private: the preview names a business and an amount. Short, so a paid
    // invoice's preview catches up quickly.
    res.set('Cache-Control', 'private, max-age=60');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    return res.status(200).type('html').send(html);
  } catch (err) {
    logger.warn('sharePage: served the plain page instead', { err: err.message, kind: token.split('_')[0] });
    return res.redirect(302, fallback);
  }
});

// The request form, /r/<id>: same shell, the business's preview. Falls back
// to /?form=<id> (the form page itself, without a preview) on anything odd.
async function formPage(req, res) {
  const id = P.formIdFromPath(req.path);
  const fallback = id ? '/?form=' + encodeURIComponent(id) : '/';
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).send('GET only');
  if (!id) return res.redirect(302, fallback);
  try {
    const snap = await db().doc(`publicForms/${id}`).get();
    const preview = P.formPreviewFor(id, snap.exists ? snap.data() : null);
    if (!preview) return res.redirect(302, fallback);
    const asked = String(req.get('x-forwarded-host') || req.hostname || '').toLowerCase();
    const host = SITE_HOSTS.has(asked) ? asked : DEFAULT_HOST;
    const origin = (SHELL_ORIGIN.value() || `https://${host}`).replace(/\/+$/, '');
    const html = P.injectPreview(await shellHtml(origin), preview, `https://${host}/r/${id}`);
    // Public by design (it is the business's own advert), so it may be cached
    // a little longer than a quote; a renamed business catches up in minutes.
    res.set('Cache-Control', 'public, max-age=300');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    return res.status(200).type('html').send(html);
  } catch (err) {
    logger.warn('sharePage: served the plain form instead', { err: err.message });
    return res.redirect(302, fallback);
  }
}
