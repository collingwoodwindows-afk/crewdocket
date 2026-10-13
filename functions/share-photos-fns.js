// sharePhotos — the job's photos on the customer's invoice page.
//
//   POST { token }        the inv_… token off the customer's own invoice link
//   POST { token, job }   a hub_… customer-page token and one of its done visits
//   → { ok, photos: [{ url, w, h, caption }] }
//
// Public (the customer isn't signed in): the share token is the credential.
// lib/sharePhotos.js decides whether this share may show photos and which
// folder; only that job's photos come back, as view links (each object's own
// download token — objects the app didn't upload have none and are skipped).

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const SP = require('./lib/sharePhotos.js');
const { cors, callerIp } = require('./lib/http.js');

const db = () => admin.firestore();

const WINDOW_MS = 10 * 60 * 1000;
const PER_IP = 120;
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

exports.sharePhotos = onRequest({ invoker: 'public', maxInstances: 10 }, async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  try {
    if (limited('ip:' + callerIp(req))) return res.status(429).json({ ok: false, code: 'rate-limited' });
    const token = String((req.body && req.body.token) || '').trim();
    if (!SP.TOKEN_RE.test(token) && !SP.HUB_RE.test(token)) return res.status(404).json({ ok: false, code: 'bad-link' });
    const share = await db().doc(`publicShares/${token}`).get();
    const doc = share.exists ? share.data() : null;
    const prefix = SP.HUB_RE.test(token) ? SP.hubPhotoPrefix(token, doc, req.body && req.body.job) : SP.photoPrefix(token, doc);
    if (!prefix) return res.json({ ok: true, photos: [] });

    const bucket = admin.storage().bucket();
    const [files] = await bucket.getFiles({ prefix, maxResults: 80 });
    const picked = SP.pickPhotos(files.map((f) => ({
      name: f.name,
      contentType: f.metadata && f.metadata.contentType,
      size: Number(f.metadata && f.metadata.size),
      meta: (f.metadata && f.metadata.metadata) || {},
      created: f.metadata && f.metadata.timeCreated
    })), prefix);
    const emu = process.env.FIREBASE_STORAGE_EMULATOR_HOST || '';
    const photos = picked.map((p) => ({ url: SP.viewUrl(bucket.name, p.name, p.token, emu), w: p.w, h: p.h, caption: p.caption }));
    res.set('Cache-Control', 'private, max-age=300');
    return res.json({ ok: true, photos });
  } catch (e) {
    logger.error('sharePhotos failed', { err: e.message });
    return res.status(500).json({ ok: false, code: 'error' });
  }
});
