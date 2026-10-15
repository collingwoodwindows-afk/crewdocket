// hubAsk — what a customer asks for from their own page.
//
//   POST { token, kind: 'days' }                        → { ok, days: [{ date }] }
//   POST { token, kind: 'move', job, date, note? }      → { ok }   (a request on the job)
//   POST { token, kind: 'again', service, note? }       → { ok }   (a request in Leads)
//
// Public (the customer isn't signed in): the hub token is the credential and
// names the business and the customer. A move is only to a day with room
// (lib/booking.js, whether or not online booking is switched on — the office
// still says yes); "again" only for a service on their page. Each is a
// request: the office's dashboard and phone hear about it, and the office
// decides.

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const B = require('./lib/booking.js');
const H = require('./lib/hubAsk.js');
const L = require('./lib/leads.js');
const { todayIn } = require('./lib/hub.js');
const { cors, callerIp } = require('./lib/http.js');
const { sendPush } = require('./push-fns.js');

const db = () => admin.firestore();

const WINDOW_MS = 10 * 60 * 1000;
const buckets = new Map();
function limited(key, max) {
  const now = Date.now();
  let hits = buckets.get(key);
  if (!hits) { hits = []; buckets.set(key, hits); }
  while (hits.length && now - hits[0] > WINDOW_MS) hits.shift();
  if (hits.length >= max) return true;
  hits.push(now);
  if (buckets.size > 4000) buckets.clear();
  return false;
}

/** Days with room at this business, booking switched on or not. */
async function openDays(org, settings, today) {
  const cfg = { ...B.bookingConfig(settings || {}), noticeDays: Math.max(1, B.bookingConfig(settings || {}).noticeDays) };
  const { from, to } = B.bookingWindow(today, cfg);
  const snap = await db().collection('orgs').doc(org).collection('jobs')
    .where('date', '>=', from).where('date', '<=', to).select('date', 'status').get();
  return B.availableDays({ today, counts: B.countByDay(snap.docs.map((d) => d.data())), cfg });
}

const MESSAGES = {
  'bad-link': 'This link has expired — ask for a new one.',
  'bad-ask': 'That request didn\'t come through right — try again.',
  'bad-day': 'That day isn\'t open any more — pick another.',
  'gone': 'That visit has changed — refresh the page.',
  'rate-limited': 'Too many requests — try again in a few minutes.',
  error: 'Something went wrong — try again, or text us instead.'
};
const fail = (res, status, code) => res.status(status).json({ ok: false, code, message: MESSAGES[code] });

exports.hubAsk = onRequest({ invoker: 'public', maxInstances: 10 }, async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  try {
    if (limited('ip:' + callerIp(req), 60)) return fail(res, 429, 'rate-limited');
    const ask = H.readAsk(req.body);
    if (ask.error) return fail(res, ask.error === 'bad-link' ? 404 : 400, ask.error);
    if (ask.kind !== 'days' && limited('hub:' + ask.token, 8)) return fail(res, 429, 'rate-limited');

    const share = await db().doc(`publicShares/${ask.token}`).get();
    const hub = share.exists ? share.data() : null;
    if (!hub || hub.kind !== 'hub' || hub.retired === true || !hub.org || hub.clientId == null) return fail(res, 404, 'bad-link');
    const org = String(hub.org);
    const shared = (await db().doc(`orgs/${org}/meta/shared`).get()).data() || {};
    const settings = shared.settings || {};
    const today = todayIn(settings.business && settings.business.timeZone);

    if (ask.kind === 'days') {
      const days = await openDays(org, settings, today);
      return res.json({ ok: true, days: days.map((d) => ({ date: d.date })) });
    }

    const clientSnap = await db().doc(`orgs/${org}/clients/${String(hub.clientId)}`).get();
    const client = clientSnap.exists ? clientSnap.data() : null;
    if (!client) return fail(res, 404, 'bad-link');
    const nowIso = new Date().toISOString();

    if (ask.kind === 'move') {
      const days = await openDays(org, settings, today);
      if (!days.some((d) => d.date === ask.date)) return fail(res, 409, 'bad-day');
      const ref = db().doc(`orgs/${org}/jobs/${ask.jobId}`);
      let job = null;
      const okMove = await db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        job = snap.exists ? snap.data() : null;
        if (!H.movable(job, hub.clientId, today) || String(job.date).slice(0, 10) === ask.date) return false;
        tx.update(ref, { changeAsk: H.changeAskOf(job, ask.date, ask.note, nowIso), updatedAt: Date.now() });
        return true;
      });
      if (!okMove) return fail(res, 409, 'gone');
      const p = H.pushFor('move', client.name, { service: job.service, date: ask.date, from: job.date });
      await sendPush(org, 'lead', p.title, p.body, { id: 'ask:' + ask.jobId, url: '/#/jobs?id=' + ask.jobId });
      logger.info('hubAsk: move', { org, job: ask.jobId });
      return res.json({ ok: true });
    }

    // again
    if (!H.serviceOnPage(hub, ask.service)) return fail(res, 400, 'bad-ask');
    const leadsCol = db().collection(`orgs/${org}/leads`);
    const countersRef = db().doc(`orgs/${org}/meta/counters`);
    let id = 0;
    await db().runTransaction(async (tx) => {
      const counters = await tx.get(countersRef);
      const counter = counters.exists ? Number(counters.data().leads) || 0 : 0;
      const taken = new Set();
      for (let n = counter + 1; n <= counter + 5; n++) {
        const s = await tx.get(leadsCol.doc(String(n)));
        if (s.exists) taken.add(n);
      }
      id = L.nextLeadId(counter, (n) => taken.has(n), 5);
      tx.set(leadsCol.doc(String(id)), H.againLead(id, { ...client, id: hub.clientId }, { service: ask.service, note: ask.note, nowIso, token: ask.token, tz: settings.business && settings.business.timeZone }));
      tx.set(countersRef, { leads: id }, { merge: true });
    });
    const p = H.pushFor('again', client.name, { service: ask.service });
    await sendPush(org, 'lead', p.title, p.body, { id: 'lead:' + id, url: '/#/leads?id=' + id });
    logger.info('hubAsk: again', { org, lead: id });
    return res.json({ ok: true });
  } catch (e) {
    logger.error('hubAsk failed', { err: e.message });
    return fail(res, 500, 'error');
  }
});
exports.openDays = openDays;
