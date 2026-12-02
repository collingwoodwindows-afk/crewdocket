// siteHit — the crewdocket.com visit counter (see lib/visits.js).
// Served at crewdocket.com/hit through a Hosting rewrite, so the page's own
// CSP (img-src 'self') allows it. Always answers with a 1x1 GIF, even when it
// counts nothing, so a page never shows a broken image.
'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const V = require('./lib/visits.js');

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

exports.siteHit = onRequest({ invoker: 'public', memory: '128MiB', maxInstances: 5 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Content-Type', 'image/gif');
  try {
    const hit = V.hitOf(req.query, req.get('user-agent'));
    if (hit) {
      const inc = FieldValue.increment(1);
      const update = { views: inc, [`page.${hit.page}`]: inc };
      if (hit.newSession) {
        update.sessions = inc;
        update[`ref.${hit.ref}`] = inc;
        if (hit.source) update[`source.${hit.source}`] = inc;
        if (hit.campaign) update[`campaign.${hit.campaign}`] = inc;
      }
      const ref = admin.firestore().doc(`siteDays/${V.dayKey()}`);
      await ref.update(update).catch(async (e) => {
        if (e && (e.code === 5 || /NOT_FOUND/i.test(String(e.message)))) {
          // First hit of the day: create the doc, then count.
          await ref.set({ day: V.dayKey() }, { merge: true });
          await ref.update(update);
        } else throw e;
      });
    }
  } catch (e) {
    logger.warn('siteHit: not counted', { err: e?.message });
  }
  res.status(200).send(GIF);
});
