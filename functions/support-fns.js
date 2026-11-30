// supportMessage — "Message Sam" from inside the app (HelpSheet). Anyone on a
// team can send one; it lands in supportTickets (server-only), shows on
// /platform, and buzzes the platform admins' phones. Replies go back by the
// sender's own email or phone, which the ticket carries.

'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { requireMember, makeRateLimited } = require('./lib/http.js');
const { alertPlatformAdmins } = require('./admin-alert.js');
const { PUSH_SECRETS } = require('./push-fns.js');

const db = () => admin.firestore();
let rateLimited = null;

exports.supportMessage = onCall({ secrets: PUSH_SECRETS }, async (request) => {
  const me = requireMember(request);
  const text = String(request.data?.text || '').replace(/\s+\n/g, '\n').trim().slice(0, 2000);
  const route = String(request.data?.route || '').slice(0, 80);
  const phone = String(request.data?.phone || '').replace(/[^0-9+()\-\s]/g, '').slice(0, 24);
  if (text.length < 2) throw new HttpsError('invalid-argument', 'Write a few words first.');
  rateLimited = rateLimited || makeRateLimited(db());
  if (await rateLimited('support', me.uid, { windowMs: 3600e3, max: 6 })) {
    throw new HttpsError('resource-exhausted', 'That’s a lot of messages in an hour — Sam has them. Give it a little while.');
  }
  const [orgSnap, memberSnap] = await Promise.all([
    db().doc(`orgs/${me.org}`).get(),
    db().doc(`orgs/${me.org}/members/${me.uid}`).get()
  ]);
  const business = String(orgSnap.get('name') || '').slice(0, 80);
  const name = String(memberSnap.get('name') || request.auth?.token?.name || '').slice(0, 80);
  const email = String(request.auth?.token?.email || '').slice(0, 120);
  const ref = db().collection('supportTickets').doc();
  await ref.set({
    org: me.org, uid: me.uid, role: me.role, business, name, email, phone, text, route,
    status: 'open', createdAt: Date.now()
  });
  await alertPlatformAdmins('lead', `Support: ${business || 'a business'}${name ? ` · ${name}` : ''}`, text.slice(0, 140));
  logger.info('supportMessage', { org: me.org, id: ref.id });
  return { ok: true, id: ref.id };
});
