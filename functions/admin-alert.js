// A push to the platform admins' own phones (Sam): new signups, new kinds of
// crash. Admins get it through the business they belong to, on whichever
// phones they turned alerts on for. Best effort: never throws, small budget.

'use strict';

const { defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');

const PLATFORM_ADMIN_UIDS = defineString('PLATFORM_ADMIN_UIDS', { default: '' });

async function alertPlatformAdmins(category, title, body, data = { id: 'platform', url: '/#/platform' }) {
  try {
    const { sendPush } = require('./push-fns.js');
    const db = admin.firestore();
    const uids = String(PLATFORM_ADMIN_UIDS.value() || '').split(',').map((u) => u.trim()).filter(Boolean);
    const orgs = new Set();
    for (const u of uids) {
      const snap = await db.doc(`users/${u}`).get();
      const org = snap.exists ? snap.get('org') : null;
      if (typeof org === 'string' && org) orgs.add(org);
    }
    await Promise.all([...orgs].map((org) => sendPush(org, category, title, body, data,
      { budgetMs: 3000, roles: new Set(['owner', 'admin']) })));
  } catch (e) {
    logger.warn('alertPlatformAdmins: not sent', { err: e?.message, title });
  }
}

module.exports = { alertPlatformAdmins };
