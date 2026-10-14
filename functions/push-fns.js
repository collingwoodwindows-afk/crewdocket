// Web Push: the phone buzzes when the app is closed.
//
//   registerPush  POST + ID token — this device's subscription (or its removal)
//   sendPush      called by other functions — notify one business's office
//
// Ported from CWC Pro, per business: subscriptions live at
// orgs/{org}/pushSubs/{sha256(endpoint)} and carry who registered them and
// their role, so a customer's text buzzes the office (owner, admin, sales) of
// THAT business and nobody else. Each subscription's categories and quiet hours
// are enforced here, because a closed app cannot decline anything; quiet hours
// run in the business's own time zone (settings.business.timeZone).
//
// Keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (Secret Manager; the public half
// is also compiled into app/src/lib/push.js). Unset keys are a normal state:
// push is simply off.

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const pushCore = require('./lib/push-core.js');
const { cors } = require('./lib/http.js');

const VAPID_PUBLIC_KEY = defineSecret('VAPID_PUBLIC_KEY');
const VAPID_PRIVATE_KEY = defineSecret('VAPID_PRIVATE_KEY');
const PUSH_SECRETS = [VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY];
// Who a push service may contact about our traffic. A URL is allowed here.
const PUSH_CONTACT = 'https://crewdocket.com';
const OFFICE_ROLES = new Set(['owner', 'admin', 'sales']);

const db = () => admin.firestore();
const subsOf = (org) => db().collection(`orgs/${org}/pushSubs`);

exports.registerPush = onRequest({ invoker: 'public' }, async (req, res) => {
  if (cors(req, res, { headers: 'Content-Type, Authorization' })) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  try {
    const bearer = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!bearer) return res.status(401).json({ ok: false, error: 'missing token' });
    let me;
    try {
      const d = await admin.auth().verifyIdToken(bearer);
      if (!d.org) return res.status(403).json({ ok: false, error: 'no-org' });
      me = { uid: d.uid, org: d.org, role: d.role || 'cleaner', key: d.key || '', email: d.email || '' };
    } catch {
      return res.status(401).json({ ok: false, error: 'invalid token' });
    }

    const { action, sub, categories, quiet } = req.body || {};
    const endpoint = sub && typeof sub.endpoint === 'string' ? sub.endpoint : '';
    const docId = pushCore.endpointDocId(endpoint);
    if (!docId) return res.status(400).json({ ok: false, error: 'missing subscription endpoint' });
    const ref = subsOf(me.org).doc(docId);

    if (action === 'unsubscribe') {
      await ref.delete();
      return res.json({ ok: true, removed: true });
    }
    const keys = (sub && sub.keys) || {};
    if (typeof keys.p256dh !== 'string' || !keys.p256dh || typeof keys.auth !== 'string' || !keys.auth) {
      return res.status(400).json({ ok: false, error: 'malformed subscription (missing keys)' });
    }
    const now = FieldValue.serverTimestamp();
    const existing = await ref.get();
    const row = {
      uid: me.uid, role: me.role, key: me.key, email: me.email,
      // Exactly the shape web-push consumes; nothing else from the body.
      sub: { endpoint, expirationTime: sub.expirationTime ?? null, keys: { p256dh: keys.p256dh, auth: keys.auth } },
      categories: pushCore.normalizeCategories(categories),
      quiet: pushCore.normalizeQuiet(quiet),
      lastSeenAt: now,
      failCount: 0
    };
    if (!existing.exists) row.createdAt = now;
    await ref.set(row, { merge: true });
    logger.info('registerPush: saved', { org: me.org, doc: docId.slice(0, 8), role: me.role });
    return res.json({ ok: true });
  } catch (err) {
    logger.error('registerPush failed', { err: err.message });
    return res.status(500).json({ ok: false, error: err.message });
  }
});

/**
 * Notify a business's office. Never throws, and gives up after `budgetMs` so
 * a slow push service cannot eat a webhook's deadline. The caller must list
 * PUSH_SECRETS in its own function options for the keys to be readable.
 */
async function sendPush(org, category, title, body, data = {}, { budgetMs = 5000, roles = OFFICE_ROLES } = {}) {
  const pub = String(VAPID_PUBLIC_KEY.value() || '');
  const priv = String(VAPID_PRIVATE_KEY.value() || '');
  if (!pub || !priv) { logger.info('sendPush: no VAPID keys — push is off', { org, category }); return { sent: 0 }; }

  let snap, tz = pushCore.DEFAULT_TZ;
  try {
    snap = await subsOf(org).get();
    if (snap.empty) return { sent: 0 };
    const shared = (await db().doc(`orgs/${org}/meta/shared`).get()).data() || {};
    const set = shared.settings?.business?.timeZone;
    if (typeof set === 'string' && set) tz = set;
  } catch (e) {
    logger.warn('sendPush: subscriptions unreadable', { org, err: e.message });
    return { sent: 0 };
  }

  let webpush;
  try {
    webpush = require('web-push');
    webpush.setVapidDetails(PUSH_CONTACT, pub, priv);
  } catch (e) {
    logger.error('sendPush: web-push unavailable', { err: e.message });
    return { sent: 0 };
  }

  const payload = JSON.stringify(pushCore.shapePushPayload(category, title, body, data));
  const nowMs = Date.now();
  let sent = 0;
  let quiet = 0;   // wanted it, but it's their quiet hours — a scheduled send can try again later
  const work = Promise.all(snap.docs.map(async (doc) => {
    const d = doc.data() || {};
    if (!roles.has(d.role)) return;
    if (!pushCore.wantsCategory(d, category)) return;
    if (pushCore.inQuietHours(nowMs, d.quiet, d.tz || tz)) { quiet++; return; }
    if (!d.sub || typeof d.sub.endpoint !== 'string' || !d.sub.endpoint) return;
    try {
      // An hour: a text about a customer message is history after that.
      await webpush.sendNotification(d.sub, payload, { TTL: 3600 });
      sent++;
      if (Number(d.failCount) > 0) await doc.ref.set({ failCount: 0 }, { merge: true }).catch(() => {});
    } catch (e) {
      const decision = pushCore.pruneDecision(e && e.statusCode, Number(d.failCount) || 0);
      if (decision.action === 'delete') {
        await doc.ref.delete().catch(() => {});
        logger.warn('sendPush: pruned a dead subscription', { org, doc: doc.id.slice(0, 8) });
      } else if (decision.action === 'fail') {
        await doc.ref.set({ failCount: decision.failCount }, { merge: true }).catch(() => {});
      } else {
        logger.warn('sendPush: send failed', { org, status: (e && e.statusCode) || null, err: e && e.message });
      }
    }
  }));

  let timer = null;
  try {
    await Promise.race([work, new Promise((r) => { timer = setTimeout(r, budgetMs); })]);
  } catch (e) {
    logger.warn('sendPush: batch error', { err: e.message });
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { sent, quiet };
}

module.exports = { registerPush: exports.registerPush, sendPush, PUSH_SECRETS };
