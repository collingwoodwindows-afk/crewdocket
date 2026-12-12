// Shared plumbing for the HTTP and callable functions: CORS for the app's
// origins, the error shape the app reads, the caller's IP, a fixed-window
// rate limit, and "who is calling, and in which business".

'use strict';

const crypto = require('node:crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const { rateStep } = require('./orgs.js');

const ALLOWED_ORIGINS = new Set([
  'https://crewdocket.web.app',
  'https://crewdocket.firebaseapp.com',
  'https://crewdocket.com',
  'https://app.crewdocket.com'
]);
// Under the emulators (npm run dev:local, the e2e suites) any local dev server
// may call in. Never true in production.
const EMULATED = process.env.FUNCTIONS_EMULATOR === 'true';
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/;

/** CORS for the app. Answers the preflight itself; returns true when it did. */
function cors(req, res, { headers = 'Content-Type' } = {}) {
  const origin = req.get('origin') || '';
  if (ALLOWED_ORIGINS.has(origin) || (EMULATED && LOCAL_ORIGIN.test(origin))) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', headers);
    res.set('Access-Control-Max-Age', '3600');
  }
  if (req.method === 'OPTIONS') { res.status(204).send(''); return true; }
  return false;
}

/**
 * CORS for a public endpoint that any business's own website may post to —
 * today only leadSubmit, whose credential is the form id in the body, not a
 * cookie or a sign-in. Any https page may call in (an owner's site can live on
 * any domain); no credentials are allowed, so a page can never act as a
 * signed-in user. Plain http and opaque origins ('null') get no pass.
 * Answers the preflight itself; returns true when it did.
 */
const PUBLIC_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i;
function corsPublic(req, res) {
  const origin = req.get('origin') || '';
  if (PUBLIC_ORIGIN.test(origin) || ALLOWED_ORIGINS.has(origin) || (EMULATED && LOCAL_ORIGIN.test(origin))) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Max-Age', '3600');
  }
  if (req.method === 'OPTIONS') { res.status(204).send(''); return true; }
  return false;
}

function fail(res, status, error, extra = {}) {
  res.status(status).json({ ok: false, error, ...extra });
}

function callerIp(req) {
  const fwd = String(req.get('x-forwarded-for') || '').split(',')[0].trim();
  return fwd || req.ip || 'unknown';
}

/** A fixed-window rate limiter bound to one Firestore. Resolves true when limited. */
function makeRateLimited(db) {
  return async function rateLimited(action, who, { windowMs, max }) {
    const id = crypto.createHash('sha256').update(`${action}:${who}`).digest('hex').slice(0, 32);
    const ref = db.doc(`rateLimits/${id}`);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const step = rateStep(snap.exists ? snap.data() : null, { windowMs, max });
      tx.set(ref, { ...step.next, action, expireAt: new Date(step.next.start + windowMs) });
      return !step.allowed;
    });
  };
}

/** The signed-in caller of a callable, with their business. Throws if none. */
function requireMember(request) {
  const t = request.auth?.token;
  if (!request.auth || !t?.org) throw new HttpsError('unauthenticated', 'Sign in first.');
  return { uid: request.auth.uid, org: t.org, role: t.role || 'cleaner', key: t.key || '', email: t.email || '' };
}

module.exports = { ALLOWED_ORIGINS, EMULATED, cors, corsPublic, fail, callerIp, makeRateLimited, requireMember };
