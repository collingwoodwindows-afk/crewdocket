// clientError — crash reports from the app (lib/clientErrors.js decides what
// is kept). POST { source, name, message, frame, stack, v, route, ua }.
//
// Public on purpose: a crash can happen before anyone signs in, and the app
// sends it with navigator.sendBeacon, which cannot carry a sign-in token. So
// it trusts nothing: the origin must be the app's, each connection may send a
// handful per window, every text field is scrubbed, and past DAILY_CAP a day
// the reports are counted but not stored — a flood costs a counter, not a
// bill. Always answers 204; the page never waits on it.

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const E = require('./lib/clientErrors.js');
const { ALLOWED_ORIGINS, EMULATED, callerIp } = require('./lib/http.js');
const { alertPlatformAdmins } = require('./admin-alert.js');
const { PUSH_SECRETS } = require('./push-fns.js');

const db = () => admin.firestore();

// In memory, before any Firestore read.
const WINDOW_MS = 10 * 60 * 1000;
const PER_IP = 20;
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

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

exports.clientError = onRequest({ invoker: 'public', memory: '256MiB', maxInstances: 5, secrets: PUSH_SECRETS }, async (req, res) => {
  const origin = req.get('origin') || '';
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).send('');
  if (!(ALLOWED_ORIGINS.has(origin) || (EMULATED && LOCAL_ORIGIN.test(origin)))) return res.status(204).send('');
  try {
    if (limited('ip:' + callerIp(req))) return res.status(204).send('');
    const report = E.cleanReport(req.body);
    if (!report) return res.status(204).send('');

    const now = Date.now();
    const dayRef = db().doc(`clientErrorDays/${E.dayKey(now)}`);
    const day = await dayRef.get();
    if ((day.exists ? Number(day.data().stored) || 0 : 0) >= E.DAILY_CAP) {
      await dayRef.set({ dropped: FieldValue.increment(1) }, { merge: true });
      return res.status(204).send('');
    }

    const fp = E.fingerprint(report);
    const ref = db().doc(`clientErrors/${fp}`);
    // The first sighting keeps its stack and time; later ones only count.
    const first = !(await ref.get()).exists;
    const batch = db().batch();
    batch.set(ref, {
      source: report.source, name: report.name, message: report.message, frame: report.frame,
      count: FieldValue.increment(1), lastAt: now,
      lastVersion: report.v, lastRoute: report.route, lastUa: report.ua, lastStandalone: report.standalone,
      ...(first ? { firstAt: now, stack: report.stack } : {})
    }, { merge: true });
    batch.set(dayRef, { stored: FieldValue.increment(1) }, { merge: true });
    await batch.commit();
    // A crash nobody has seen before: Sam hears about it now, not when a
    // customer complains. Repeats only count.
    if (first) {
      await alertPlatformAdmins('brief', `New app error: ${String(report.name || 'Error').slice(0, 40)}`,
        `${String(report.message || '').slice(0, 120)}${report.route ? ` · on ${String(report.route).slice(0, 40)}` : ''}`);
    }
    return res.status(204).send('');
  } catch (e) {
    logger.error('clientError failed', { err: e.message });
    return res.status(204).send('');
  }
});
