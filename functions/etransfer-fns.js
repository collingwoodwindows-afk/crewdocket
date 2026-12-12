// E-transfer inbox: the owner's own Gmail forwards each Interac notification
// to CrewDocket, so "Match e-transfers" opens with the deposits already in it
// instead of waiting on a paste.
//
//   etransferLink     callable (owner/admin)  { revoke? } → { script, connected, lastSeen }
//   etransferInbound  POST /api/etransfer/inbound  Bearer <token>  { items: [...] } → { ok, added }
//
// Only the CrewDocket team can connect it until it has been tested (the same
// gate as the ambient listener). One link per business: making a new script
// revokes the old token. Tokens are stored only as hashes. The server keeps the
// raw email text and never marks an invoice paid: the matcher runs in the app
// and the owner taps.
'use strict';

const crypto = require('crypto');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { defineString } = require('firebase-functions/params');
const H = require('./lib/http.js');
const E = require('./lib/etransfer-inbox.js');
const { sendPush, PUSH_SECRETS } = require('./push-fns.js');

const PLATFORM_ADMIN_UIDS = defineString('PLATFORM_ADMIN_UIDS', { default: '' });
const db = () => admin.firestore();
const rateLimited = (...a) => H.makeRateLimited(db())(...a);
const MANAGERS = ['owner', 'admin'];
const ENDPOINT = 'https://app.crewdocket.com/api/etransfer/inbound';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function sendJson(res, status, body) {
  res.set('Cache-Control', 'no-store');
  res.status(status).json(body);
}

exports.etransferLink = onCall(async (request) => {
  const me = H.requireMember(request);
  if (!MANAGERS.includes(me.role)) throw new HttpsError('permission-denied', 'Only the owner can connect Gmail.');
  if (!require('./lib/platform.js').isPlatformAdmin(request.auth.uid, PLATFORM_ADMIN_UIDS.value())) throw new HttpsError('permission-denied', 'Coming soon.');
  const mine = await db().collection('etransferInboxes').where('org', '==', me.org).get();
  if (request.data?.status === true) {
    const lastSeen = Math.max(0, ...mine.docs.map((d) => Number(d.get('lastSeen')) || 0));
    return { ok: true, connected: mine.size > 0, lastSeen };
  }
  await Promise.all(mine.docs.map((d) => d.ref.delete()));
  if (request.data?.revoke === true) return { ok: true, connected: false, revoked: mine.size };
  const token = crypto.randomBytes(32).toString('base64url');
  await db().doc(`etransferInboxes/${sha(token)}`).set({ org: me.org, uid: request.auth.uid, createdAt: Date.now(), lastSeen: 0 });
  return { ok: true, connected: true, lastSeen: 0, script: E.appsScript({ url: ENDPOINT, token }) };
});

exports.etransferInbound = onRequest({ invoker: 'public', secrets: [...PUSH_SECRETS], timeoutSeconds: 30, memory: '256MiB' }, async (req, res) => {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
  const token = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (token.length < 30) return sendJson(res, 401, { error: 'Not connected.' });
  const ref = db().doc(`etransferInboxes/${sha(token)}`);
  const link = await ref.get();
  if (!link.exists) return sendJson(res, 401, { error: 'This script was disconnected. Make a new one in CrewDocket.' });
  if (await rateLimited('etransferInbound', ref.id, { windowMs: 3600000, max: 30 })) return sendJson(res, 429, { error: 'Slow down.' });
  const org = link.get('org');
  ref.update({ lastSeen: Date.now() }).catch(() => {});

  const emails = E.cleanBatch(req.body?.items);
  const added = [];
  for (const e of emails) {
    try {
      // create() refuses an id that's already there, so a re-run never re-opens a matched one.
      await db().doc(`orgs/${org}/etransferInbox/${e.id}`).create({ subject: e.subject, body: e.body, receivedAt: e.receivedAt, status: 'new', createdAt: Date.now() });
      added.push(e);
    } catch (err) {
      if (err?.code !== 6 && err?.code !== 'already-exists') logger.warn('etransferInbound: store failed', { org, err: String(err?.message || err) });
    }
  }
  const push = E.pushFor(added);
  if (push) await sendPush(org, 'money', push.title, push.body, { id: 'etransfer:' + added[0].id, url: '/#/money?etransfer=1' }, { budgetMs: 4000 }).catch(() => {});
  return sendJson(res, 200, { ok: true, added: added.length });
});
