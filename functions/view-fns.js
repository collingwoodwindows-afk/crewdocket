// "They opened it": shareViewed.
//
//   POST { token }        the ?share= token off the customer's own link
//
// The public quote / invoice / proposal page calls this once when a customer
// opens it (never for the office's own preview — the app adds preview=1 to
// its links and the page stays quiet). The token is the only credential: the
// share doc names the business and the record, never the request.
//
// Records, per lib/views.js: viewedAt (first look), lastViewedAt, viewCount,
// and a sent/draft quote moves to its 'viewed' stage. The first look at a
// quote pings the office ("Jordan opened quote #1001"). Settled records —
// accepted/declined quotes, paid invoices — are left alone.
//
// Answers { ok: true, recorded } or { ok: false, code }. The page ignores the
// answer: a customer's view never waits on, or fails because of, this.

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const V = require('./lib/views.js');
const { cors, callerIp } = require('./lib/http.js');
const { sendPush, PUSH_SECRETS } = require('./push-fns.js');

const db = () => admin.firestore();

// In memory, before any Firestore read (see quote-fns.js for the reasoning).
const WINDOW_MS = 10 * 60 * 1000;
const VIEWS_PER_IP = defineString('SHARE_VIEWS_PER_IP', { default: '60' });
const MAX_PER_TOKEN = 20;
const perIp = () => { const n = Number(VIEWS_PER_IP.value()); return Number.isFinite(n) && n > 0 ? n : 60; };
const buckets = new Map();
function limited(key, max) {
  const now = Date.now();
  let hits = buckets.get(key);
  if (!hits) { hits = []; buckets.set(key, hits); }
  while (hits.length && now - hits[0] > WINDOW_MS) hits.shift();
  if (hits.length >= max) return true;
  hits.push(now);
  if (buckets.size > 2000) {
    for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > WINDOW_MS) buckets.delete(k);
    if (buckets.size > 4000) buckets.clear();
  }
  return false;
}
const tokenKind = (t) => String(t || '').split('_')[0] + '_…';

/** The invoice's doc: its number is its id; older imports are looked up. */
async function invoiceRef(org, num) {
  const direct = db().doc(`orgs/${org}/invoices/${num}`);
  const snap = await direct.get();
  if (snap.exists) return direct;
  const q = await db().collection(`orgs/${org}/invoices`).where('num', '==', num).limit(1).get();
  return q.empty ? null : q.docs[0].ref;
}

exports.shareViewed = onRequest({ invoker: 'public', secrets: PUSH_SECRETS }, async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false, code: 'method' });
  try {
    const ip = callerIp(req);
    if (limited('ip:' + ip, perIp())) return res.status(429).json({ ok: false, code: 'rate-limited' });
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const token = String(body.token || '').trim();
    if (!V.TOKEN_RE.test(token)) return res.status(400).json({ ok: false, code: 'bad-token' });
    if (limited('tok:' + token, MAX_PER_TOKEN)) return res.status(429).json({ ok: false, code: 'rate-limited' });

    const shareSnap = await db().doc(`publicShares/${token}`).get();
    const share = shareSnap.exists ? shareSnap.data() || {} : null;
    const org = share && typeof share.org === 'string' ? share.org : '';
    if (!share || !org || share.retired === true || share.kind === 'retired') {
      return res.status(404).json({ ok: false, code: 'bad-token' });
    }
    const kind = V.shareKind(token, share);
    const targets = [];
    if (kind === 'quote' && Number.isFinite(Number(share.num))) {
      targets.push({ kind: 'quote', num: Number(share.num), ref: db().doc(`orgs/${org}/quotes/${Number(share.num)}`) });
    } else if (kind === 'invoice' && Number.isFinite(Number(share.num))) {
      const ref = await invoiceRef(org, Number(share.num));
      if (ref) targets.push({ kind: 'invoice', num: Number(share.num), ref });
    } else if (kind === 'bundle' && Array.isArray(share.quotes)) {
      for (const x of share.quotes.slice(0, 10)) {
        const n = Number(x && (x.num ?? x.id));
        if (Number.isFinite(n)) targets.push({ kind: 'quote', num: n, ref: db().doc(`orgs/${org}/quotes/${n}`) });
      }
    }
    if (!targets.length) return res.status(404).json({ ok: false, code: 'not-found' });

    const nowIso = new Date().toISOString();
    const firstQuotes = [];
    let recorded = 0;
    for (const t of targets) {
      await db().runTransaction(async (tx) => {
        const snap = await tx.get(t.ref);
        if (!snap.exists) return;
        const rec = snap.data() || {};
        const r = V.viewPatch(rec, t.kind, nowIso);
        if (!r) return;
        tx.update(t.ref, r.patch);
        recorded++;
        if (r.first && t.kind === 'quote') firstQuotes.push({ num: t.num, who: rec.contactName || rec.clientName || '' });
      });
    }

    // The first look at a quote is worth a tap on the shoulder: they are
    // reading it now, and a call in the next hour lands differently.
    for (const q of firstQuotes) {
      await sendPush(org, 'quote', `${q.who || 'Your customer'} opened quote #${q.num}`,
        'They are looking at it now.',
        { id: 'quote-view:' + q.num, url: '/#/quotes?id=' + encodeURIComponent(String(q.num)) });
    }
    if (recorded) logger.info('shareViewed', { org, kind, recorded, token: tokenKind(token) });
    return res.json({ ok: true, recorded });
  } catch (err) {
    logger.error('shareViewed failed', { err: err.message });
    return res.status(500).json({ ok: false, code: 'error' });
  }
});
