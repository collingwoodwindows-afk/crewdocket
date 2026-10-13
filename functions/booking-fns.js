// bookingDays — the days a customer may pick when accepting a quote.
//
//   POST { token }   the quote_… token off the customer's own link
//   → { ok, enabled, days: [{ date }] }
//
// Public (the customer isn't signed in): the share token is the credential,
// it names the business. Only whether a day has room is returned — never how
// busy the business is. lib/booking.js decides; quoteAccept re-checks the
// picked day through daysForOrg() so a stale page can't book a full day.

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const B = require('./lib/booking.js');
const { todayIn } = require('./lib/hub.js');
const { cors, callerIp } = require('./lib/http.js');

const db = () => admin.firestore();

const WINDOW_MS = 10 * 60 * 1000;
const PER_IP = 60;
const buckets = new Map();
function limited(key) {
  const now = Date.now();
  let hits = buckets.get(key);
  if (!hits) { hits = []; buckets.set(key, hits); }
  while (hits.length && now - hits[0] > WINDOW_MS) hits.shift();
  if (hits.length >= PER_IP) return true;
  hits.push(now);
  if (buckets.size > 4000) buckets.clear();
  return false;
}

/** The days open for booking at a business right now (empty when booking is off). */
async function daysForOrg(org, settings) {
  const cfg = B.bookingConfig(settings || {});
  if (!cfg.enabled) return { enabled: false, days: [] };
  const today = todayIn(settings && settings.business && settings.business.timeZone);
  const { from, to } = B.bookingWindow(today, cfg);
  const snap = await db().collection('orgs').doc(org).collection('jobs')
    .where('date', '>=', from).where('date', '<=', to + '').select('date', 'status').get();
  const counts = B.countByDay(snap.docs.map((d) => d.data()));
  return { enabled: true, days: B.availableDays({ today, counts, cfg }) };
}

exports.bookingDays = onRequest({ invoker: 'public' }, async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  try {
    if (limited('ip:' + callerIp(req))) return res.status(429).json({ ok: false, code: 'rate-limited' });
    const token = String((req.body && req.body.token) || '').trim();
    if (!/^quote_[0-9]+_[a-z0-9]{12,40}$/.test(token)) return res.status(404).json({ ok: false, code: 'bad-link' });
    const share = await db().doc(`publicShares/${token}`).get();
    const s = share.exists ? share.data() : null;
    if (!s || !s.org || s.retired === true) return res.status(404).json({ ok: false, code: 'bad-link' });
    if (String(s.status || '').toLowerCase() === 'declined') return res.json({ ok: true, enabled: false, days: [] });
    const shared = (await db().doc(`orgs/${s.org}/meta/shared`).get()).data() || {};
    const out = await daysForOrg(s.org, shared.settings || {});
    return res.json({ ok: true, enabled: out.enabled, days: out.days.map((d) => ({ date: d.date })) });
  } catch (e) {
    logger.error('bookingDays failed', { err: e.message });
    return res.status(500).json({ ok: false, code: 'error' });
  }
});

exports.daysForOrg = daysForOrg;
