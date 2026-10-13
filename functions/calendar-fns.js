// Calendar sync — the schedule in your phone's own calendar.
//
//   callable calendarLink { }            → { ok, url, webcal, scope }   (makes one, or hands back yours)
//   callable calendarLink { reset: true } → a new link; the old one stops working
//   GET /cal/<token>.ics  (calendarFeed) → text/calendar
//
// One private link per person. The office's shows every job; a crew
// member's only the jobs they're on. Google, Apple and Outlook re-read it on
// their own schedule (usually every few hours), so a moved job moves there
// too. The token is the credential — reset it and the old link is dead.

'use strict';

const crypto = require('crypto');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const ICS = require('./lib/ics.js');
const { todayIn } = require('./lib/hub.js');
const { requireMember, EMULATED } = require('./lib/http.js');

const db = () => admin.firestore();
const OFFICE = ['owner', 'admin', 'sales'];
const appOrigin = () => String(process.env.APP_ORIGIN || 'https://app.crewdocket.com').replace(/\/+$/, '');

function feedUrl(token) {
  if (EMULATED) return `http://127.0.0.1:5001/${process.env.GCLOUD_PROJECT || 'demo-crewdocket'}/us-central1/calendarFeed/cal/${token}.ics`;
  return `${appOrigin()}/cal/${token}.ics`;
}

exports.calendarLink = onCall(async (request) => {
  const me = requireMember(request);
  const scope = OFFICE.includes(me.role) ? 'all' : 'crew';
  if (scope === 'crew' && !me.key) throw new HttpsError('failed-precondition', 'Your sign-in has no crew name yet — ask the office to re-invite you.');
  const mine = await db().collection('calendarFeeds').where('uid', '==', me.uid).get();
  const current = mine.docs.find((d) => d.data().org === me.org && d.data().scope === scope);
  if (current && request.data?.reset !== true) {
    return { ok: true, url: feedUrl(current.id), webcal: feedUrl(current.id).replace(/^https?:/, 'webcal:'), scope };
  }
  const batch = db().batch();
  for (const d of mine.docs) batch.delete(d.ref);   // a reset (or a role change) retires the old link
  const token = ICS.newToken(crypto.randomBytes);
  batch.set(db().doc(`calendarFeeds/${token}`), { org: me.org, uid: me.uid, scope, key: scope === 'crew' ? me.key : '', createdAt: Date.now() });
  await batch.commit();
  logger.info('calendarLink', { org: me.org, scope, reset: request.data?.reset === true });
  return { ok: true, url: feedUrl(token), webcal: feedUrl(token).replace(/^https?:/, 'webcal:'), scope };
});

exports.calendarFeed = onRequest({ invoker: 'public', maxInstances: 20 }, async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).send('');
  try {
    const m = /\/cal\/(cal_[a-z0-9]{24})(?:\.ics)?\/?$/.exec(String(req.path || req.url || '').split('?')[0]);
    const token = m ? m[1] : '';
    if (!ICS.TOKEN_RE.test(token)) return res.status(404).send('Not found');
    const feed = (await db().doc(`calendarFeeds/${token}`).get()).data();
    if (!feed || !feed.org) return res.status(404).send('Not found');
    const org = String(feed.org);

    const shared = (await db().doc(`orgs/${org}/meta/shared`).get()).data() || {};
    const business = (shared.settings && shared.settings.business) || {};
    const tz = ICS.validZone(business.timeZone) ? business.timeZone : 'America/Toronto';
    const { from, to } = ICS.feedWindow(todayIn(tz));
    const snap = await db().collection('orgs').doc(org).collection('jobs').where('date', '>=', from).where('date', '<=', to + '').get();
    const jobs = ICS.feedJobs(snap.docs.map((d) => ({ id: d.id, ...d.data() })), { scope: feed.scope, key: feed.key, from, to });

    const ids = [...new Set(jobs.map((j) => j.clientId).filter((c) => c != null && c !== ''))].slice(0, 500);
    const clients = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      const refs = ids.slice(i, i + 100).map((c) => db().doc(`orgs/${org}/clients/${String(c)}`));
      if (!refs.length) continue;
      for (const d of await db().getAll(...refs)) if (d.exists) clients.set(String(d.id), d.data());
    }
    const nowMs = Date.now();
    const events = jobs.map((j) => ICS.eventLines(j, { org, tz, appOrigin: appOrigin(), client: clients.get(String(j.clientId)) || null, nowMs }));
    const bizName = String(business.name || 'CrewDocket').trim();
    const text = ICS.calendarText({ name: feed.scope === 'crew' ? `${bizName} — my jobs` : `${bizName} — jobs`, tz, events });

    res.set('Content-Type', 'text/calendar; charset=utf-8');
    res.set('Content-Disposition', 'inline; filename="crewdocket.ics"');
    res.set('Cache-Control', 'private, max-age=900');
    return res.status(200).send(req.method === 'HEAD' ? '' : text);
  } catch (e) {
    logger.error('calendarFeed failed', { err: e.message });
    return res.status(500).send('Try again later');
  }
});
