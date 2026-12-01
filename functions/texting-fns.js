// CrewDocket texting: each business its own number.
//
//   textingNumbersAvailable  callable (owner/admin) — local numbers to pick from
//   textingClaimNumber       callable (owner)       — buy one into the business's subaccount
//   twilioSend               POST + ID token        — send one text from the business number
//   twilioInbound            Twilio webhook         — a customer texted a business number
//   twilioStatus             Twilio webhook         — delivery updates for a sent text
//
// ONE TWILIO ACCOUNT, ONE SUBACCOUNT PER BUSINESS. The master credentials are
// the only secret (TWILIO_MASTER_SID / TWILIO_MASTER_TOKEN). Each business's
// numbers, texts and usage live in its own subaccount, so one business can be
// suspended, metered or closed without touching another. A subaccount's own
// auth token (needed to check the signature on its webhooks) is fetched from
// Twilio when needed and never stored.
//
// Nothing here is reachable until the business has claimed a number, and
// claiming is shut until TEXTING_OPEN is 'true' — a number costs money every
// month and a free trial must not be able to buy one (functions/.env).
//
// Wire shapes match what the app already speaks: app/src/lib/comms.svelte.js
// sendSMS posts { toPhone, body, clientId, jobId, leadId, invoiceId, sender,
// campaignId, requestId } with a Bearer ID token and reads { ok, sid, status }
// or { ok:false, error, code, twilioStatus }.

'use strict';

const { onRequest, onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineString, defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const T = require('./lib/texting.js');
const S = require('./lib/sidekick.js');
const B = require('./lib/brief.js');
const { createTwilio } = require('./lib/twilio-rest.js');
const { cors, requireMember } = require('./lib/http.js');
const { sendPush, PUSH_SECRETS } = require('./push-fns.js');

const TWILIO_MASTER_SID = defineSecret('TWILIO_MASTER_SID');
const TWILIO_MASTER_TOKEN = defineSecret('TWILIO_MASTER_TOKEN');
const TWILIO_API_BASE = defineString('TWILIO_API_BASE', { default: 'https://api.twilio.com' });
const TEXTING_OPEN = defineString('TEXTING_OPEN', { default: 'false' });
// Where Twilio reaches our webhooks. Blank means this project's own functions
// host; the emulator sets it (functions/.env.demo-crewdocket).
const PUBLIC_FN_BASE = defineString('PUBLIC_FN_BASE', { default: '' });

const SECRETS = [TWILIO_MASTER_SID, TWILIO_MASTER_TOKEN];
const db = () => admin.firestore();
const { FieldValue } = require('firebase-admin/firestore');

function fnBase() {
  const set = String(PUBLIC_FN_BASE.value() || '').replace(/\/+$/, '');
  if (set) return set;
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
  return `https://us-central1-${project}.cloudfunctions.net`;
}

function masterSid() { return String(TWILIO_MASTER_SID.value() || '').trim(); }
function configured() {
  const sid = masterSid();
  const tok = String(TWILIO_MASTER_TOKEN.value() || '').trim();
  return sid.startsWith('AC') && tok.length >= 16 && tok !== 'unset';
}
function twilio() {
  return createTwilio({ accountSid: masterSid(), authToken: TWILIO_MASTER_TOKEN.value(), apiBase: TWILIO_API_BASE.value() });
}

// Subaccount auth tokens: fetched, cached for ten minutes, never written down.
const tokenCache = new Map();
async function subaccountToken(subSid) {
  const hit = tokenCache.get(subSid);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.token;
  const acct = await twilio().getAccount(subSid);
  const token = acct && acct.auth_token;
  if (token) tokenCache.set(subSid, { token, at: Date.now() });
  return token || '';
}

const accountRef = (org) => db().doc(`textingAccounts/${org}`);
const numberRef = (e164) => db().doc(`textingNumbers/${e164}`);
const threadRef = (org, threadId) => db().doc(`orgs/${org}/threads/${threadId}`);

/** The client or lead a number belongs to (by the stamped `_phone`), or null. */
async function recordForPhone(org, e164) {
  for (const [kind, col] of [['client', 'clients'], ['lead', 'leads']]) {
    const snap = await db().collection(`orgs/${org}/${col}`).where('_phone', '==', e164).limit(1).get();
    if (!snap.empty) {
      const doc = snap.docs[0];
      const r = doc.data() || {};
      return { kind, ref: doc.ref, id: r.id ?? doc.id, name: r.name || '', ownerId: r.ownerId || r.assignedTo || null };
    }
  }
  return null;
}

function requireManager(me) {
  if (!['owner', 'admin'].includes(me.role)) throw new HttpsError('permission-denied', 'Only the owner can set up texting.');
}
// Open to every business (TEXTING_OPEN), or to this one because the team
// allowed it from the platform console (lib/texting.js textingAccess).
function accessFor(acct) {
  return T.textingAccess({ open: String(TEXTING_OPEN.value()) === 'true', configured: configured(), acct });
}
async function requireOpen(org) {
  const acct = (await accountRef(org).get()).data() || {};
  const access = accessFor(acct);
  if (access.reason === 'not-configured') throw new HttpsError('unavailable', 'not-configured', { reason: 'not-configured' });
  if (access.reason === 'suspended') throw new HttpsError('failed-precondition', 'suspended', { reason: 'suspended' });
  if (!access.canClaim && access.reason !== 'active') throw new HttpsError('failed-precondition', 'not-open', { reason: 'not-open' });
  return acct;
}

// ─── textingNumbersAvailable ──────────────────────────────────────────────
exports.textingNumbersAvailable = onCall({ secrets: SECRETS }, async (request) => {
  const me = requireMember(request);
  requireManager(me);
  // `probe`: is the door open at all? No search, no Twilio call — Comms and
  // Settings ask once so they can say "coming soon" before anyone types.
  if (request.data?.probe === true) {
    const acct = (await accountRef(me.org).get()).data() || {};
    const access = accessFor(acct);
    return { ok: true, open: access.canClaim || access.canSend, reason: access.reason, requested: !!acct.requestedAt };
  }
  // `request`: the door is shut for this business, and the owner wants in.
  // Recorded on the server-only account doc; the CrewDocket team sees it in
  // the platform console and opens the door (platformTexting 'allow').
  if (request.data?.request === true) {
    if (me.role !== 'owner') throw new HttpsError('permission-denied', 'Only the owner can ask for a business number.');
    const area = String(request.data?.areaCode || '').replace(/\D/g, '').slice(0, 3);
    await accountRef(me.org).set({
      requestedAt: FieldValue.serverTimestamp(), requestedBy: me.uid, ...(area ? { requestedArea: area } : {})
    }, { merge: true });
    logger.info('textingNumbersAvailable: number requested', { org: me.org });
    return { ok: true, requested: true };
  }
  await requireOpen(me.org);
  const areaCode = String(request.data?.areaCode || '').replace(/\D/g, '').slice(0, 3);
  const country = request.data?.country === 'US' ? 'US' : 'CA';
  try {
    let list = await twilio().searchLocalNumbers(masterSid(), { country, areaCode, limit: 6 });
    // Nothing free in that area code: say so, and offer the rest of the country.
    let nearby = false;
    if (!list.length && areaCode) {
      list = await twilio().searchLocalNumbers(masterSid(), { country, limit: 6 });
      nearby = true;
    }
    return {
      ok: true,
      nearby,
      numbers: list.map((n) => ({ number: n.phone_number, locality: n.locality || '', region: n.region || '' }))
        .filter((n) => T.claimableNumber(n.number))
    };
  } catch (e) {
    logger.error('textingNumbersAvailable failed', { org: me.org, err: e.message, code: e.code });
    throw new HttpsError('unavailable', 'search-failed');
  }
});

// ─── textingClaimNumber ───────────────────────────────────────────────────
exports.textingClaimNumber = onCall({ secrets: SECRETS }, async (request) => {
  const me = requireMember(request);
  if (me.role !== 'owner') throw new HttpsError('permission-denied', 'Only the owner can get the business a number.');
  await requireOpen(me.org);
  const wanted = T.claimableNumber(request.data?.number);
  if (!wanted) throw new HttpsError('invalid-argument', 'invalid-number');

  const ref = accountRef(me.org);
  const existing = (await ref.get()).data() || {};
  if (existing.number && existing.status === 'active') {
    throw new HttpsError('already-exists', 'has-number', { number: existing.number });
  }
  const orgSnap = await db().doc(`orgs/${me.org}`).get();
  const orgName = (orgSnap.data() || {}).name || 'Business';
  const tw = twilio();

  // The subaccount is made once and kept; a failed purchase is retried into it.
  let subSid = existing.subSid || null;
  if (!subSid) {
    const sub = await tw.createSubaccount(T.subaccountName(orgName, me.org));
    subSid = sub.sid;
    await ref.set({ subSid, status: 'pending', createdAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  // Intent before money: if the write after the purchase fails, this says
  // which number was being bought, so it can be found and reconciled.
  await ref.set({ pendingNumber: wanted, pendingAt: FieldValue.serverTimestamp() }, { merge: true });

  let bought;
  try {
    bought = await tw.buyNumber(subSid, { phoneNumber: wanted, smsUrl: `${fnBase()}/twilioInbound`, friendlyName: orgName.slice(0, 64) });
  } catch (e) {
    logger.warn('textingClaimNumber: purchase refused', { org: me.org, code: e.code, err: e.message });
    throw new HttpsError('failed-precondition', 'number-taken', { reason: 'number-taken' });
  }
  const number = T.normalizePhone(bought.phone_number || wanted);
  const now = FieldValue.serverTimestamp();
  const batch = db().batch();
  batch.set(numberRef(number), { org: me.org, subSid, numberSid: bought.sid, at: now });
  batch.set(ref, {
    subSid, number, numberSid: bought.sid, status: 'active', dailyCap: T.DEFAULT_DAILY_CAP,
    claimedAt: now, claimedBy: me.uid, pendingNumber: FieldValue.delete(), pendingAt: FieldValue.delete()
  }, { merge: true });
  batch.update(db().doc(`orgs/${me.org}/meta/shared`), { 'settings.texting': { number, status: 'active' } });
  await batch.commit();
  logger.info('textingClaimNumber: number live', { org: me.org, tail: T.phoneTail(number) });
  return { ok: true, number };
});

// ─── textingAdoptNumber ───
// A platform admin moving a number they ALREADY own on the master Twilio
// account (e.g. the CWC Pro business line) into one of their own businesses,
// so customers keep texting the same number. Platform-admin + owner of the
// target business only; everyone else claims a new number.
const PLATFORM_ADMIN_UIDS = defineString('PLATFORM_ADMIN_UIDS', { default: '' });
exports.textingAdoptNumber = onCall({ secrets: SECRETS }, async (request) => {
  const me = requireMember(request);
  const admins = String(PLATFORM_ADMIN_UIDS.value() || '').split(',').map((u) => u.trim());
  if (me.role !== 'owner' || !admins.includes(me.uid)) throw new HttpsError('permission-denied', 'Only the platform owner can move an existing number.');
  const wanted = T.normalizePhone(request.data?.number);
  if (!wanted) throw new HttpsError('invalid-argument', 'invalid-number');
  const taken = (await numberRef(wanted).get()).data();
  if (taken && taken.org && taken.org !== me.org) throw new HttpsError('already-exists', 'That number belongs to another business here.');

  const ref = accountRef(me.org);
  const existing = (await ref.get()).data() || {};
  if (existing.number && existing.status === 'active' && existing.number !== wanted) {
    throw new HttpsError('already-exists', 'has-number', { number: existing.number });
  }
  const tw = twilio();
  const owned = (await tw.listNumbers(masterSid(), wanted))[0];
  if (!owned) throw new HttpsError('not-found', 'That number is not on the main Twilio account.');
  const orgName = ((await db().doc(`orgs/${me.org}`).get()).data() || {}).name || 'Business';
  let subSid = existing.subSid || null;
  if (!subSid) {
    subSid = (await tw.createSubaccount(T.subaccountName(orgName, me.org))).sid;
    await ref.set({ subSid, status: 'pending', createdAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  const moved = await tw.moveNumber(masterSid(), owned.sid, { toSid: subSid, smsUrl: `${fnBase()}/twilioInbound`, friendlyName: orgName.slice(0, 64) });
  const now = FieldValue.serverTimestamp();
  const batch = db().batch();
  batch.set(numberRef(wanted), { org: me.org, subSid, numberSid: moved.sid || owned.sid, at: now, adopted: true });
  batch.set(ref, { subSid, number: wanted, numberSid: moved.sid || owned.sid, status: 'active', dailyCap: T.DEFAULT_DAILY_CAP, claimedAt: now, claimedBy: me.uid, adopted: true }, { merge: true });
  batch.update(db().doc(`orgs/${me.org}/meta/shared`), { 'settings.texting': { number: wanted, status: 'active' } });
  await batch.commit();
  logger.info('textingAdoptNumber: moved in', { org: me.org, tail: T.phoneTail(wanted) });
  return { ok: true, number: wanted };
});

// ─── twilioSend ───────────────────────────────────────────────────────────
exports.twilioSend = onRequest({ secrets: SECRETS, invoker: 'public' }, async (req, res) => {
  if (cors(req, res, { headers: 'Content-Type, Authorization' })) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });

  let me;
  try {
    const bearer = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!bearer) return res.status(401).json({ ok: false, error: 'unauthenticated' });
    const decoded = await admin.auth().verifyIdToken(bearer);
    if (!decoded.org) return res.status(403).json({ ok: false, error: 'no-org' });
    me = { uid: decoded.uid, org: decoded.org, role: decoded.role || 'cleaner', key: decoded.key || '', email: decoded.email || '' };
  } catch (e) {
    return res.status(401).json({ ok: false, error: 'invalid token' });
  }

  let claim = null;
  try {
    if (!configured()) return res.status(503).json({ ok: false, error: 'not-configured' });
    const acct = (await accountRef(me.org).get()).data() || {};
    if (acct.suspended === true) {
      return res.status(403).json({ ok: false, error: 'Texting is paused for this business. Contact CrewDocket.', code: 'suspended' });
    }
    if (!acct.number || acct.status !== 'active' || !acct.subSid) {
      return res.status(409).json({ ok: false, error: 'no-number' });
    }

    const { toPhone, body, clientId, jobId, leadId, invoiceId, sender, campaignId, requestId } = req.body || {};
    const to = T.normalizePhone(toPhone);
    const text = String(body || '').trim();
    if (!to || !text) return res.status(400).json({ ok: false, error: 'Missing toPhone or body' });
    if (text.length > 1600) return res.status(400).json({ ok: false, error: 'Body too long (max 1600 chars)' });
    const threadId = T.threadIdForPhone(to);

    // Opted out on this thread: refused here as well as in the app, with the
    // code the carrier itself would answer (21610).
    const tSnap = await threadRef(me.org, threadId).get();
    if (tSnap.exists && tSnap.data().smsOptOut === true) {
      return res.status(409).json({ ok: false, error: 'This person has texted STOP.', code: 21610, twilioStatus: 400 });
    }

    // The daily cap, counted before the send so a runaway loop stops at the cap.
    const dayRef = db().doc(`orgs/${me.org}/usage/${T.dayKey()}`);
    const allowed = await db().runTransaction(async (tx) => {
      const d = await tx.get(dayRef);
      const step = T.capStep(d.exists ? d.data().sent : 0, acct.dailyCap);
      if (step.allowed) tx.set(dayRef, { sent: step.next, at: FieldValue.serverTimestamp() }, { merge: true });
      return step.allowed;
    });
    if (!allowed) return res.status(429).json({ ok: false, error: 'daily-cap' });

    // One text per client request id: a retry after a lost response answers
    // with the first send instead of texting the customer twice.
    const claimKey = T.claimKeyOf(requestId);
    if (claimKey) {
      claim = db().doc(`sendClaims/${me.org}_${claimKey}`);
      const row = { uid: me.uid, to, at: new Date().toISOString() };
      try {
        await claim.create(row);
      } catch (e) {
        if (e && (e.code === 6 || e.code === 'already-exists')) {
          const prior = (await claim.get()).data() || {};
          const age = Date.now() - (Date.parse(prior.at || '') || 0);
          if (!prior.sid && age > T.SEND_CLAIM_STALE_MS) {
            await claim.set(row);
          } else {
            claim = null;
            return res.json({ ok: true, sid: prior.sid || null, status: 'queued', dedup: true });
          }
        } else {
          throw e;
        }
      }
    }

    let sent;
    try {
      sent = await twilio().sendMessage(acct.subSid, {
        from: acct.number, to, body: text,
        statusCallback: `${fnBase()}/twilioStatus?org=${encodeURIComponent(me.org)}`
      });
    } catch (e) {
      if (claim) { try { await claim.delete(); } catch { /* the stale takeover covers it */ } claim = null; }
      throw e;
    }
    if (claim) { try { await claim.set({ sid: sent.sid }, { merge: true }); } catch { /* best effort */ } }

    const segments = Number(sent.num_segments) || 1;
    const monthRef = db().doc(`orgs/${me.org}/usage/${T.monthKey()}`);
    await monthRef.set({ textsOut: FieldValue.increment(1), segmentsOut: FieldValue.increment(segments), at: FieldValue.serverTimestamp() }, { merge: true });

    // Everything below records a text that has ALREADY left: it must not throw.
    const now = FieldValue.serverTimestamp();
    try {
      const identity = {};
      if (!tSnap.exists) {
        const match = await recordForPhone(me.org, to);
        identity.createdAt = now;
        identity.matchedKind = match ? match.kind : 'unknown';
        identity.matchedId = match ? match.id : null;
        identity.matchedName = match ? match.name : '';
        identity.ownerId = match ? match.ownerId : null;
      }
      await threadRef(me.org, threadId).set({
        org: me.org, phone: to, lastMsgAt: now, lastMsgPreview: T.previewSnippet(text), lastMsgDirection: 'out', ...identity
      }, { merge: true });
      const provenance = {};
      for (const [k, v] of Object.entries({ leadId, invoiceId, campaignId, sender })) {
        const s = T.scalarId(v);
        if (s != null) provenance[k] = k === 'sender' ? String(s).slice(0, 40) : (k === 'campaignId' ? String(s).slice(0, 64) : s);
      }
      if (claimKey) provenance.requestId = claimKey;
      await threadRef(me.org, threadId).collection('messages').doc(sent.sid).set({
        org: me.org, direction: 'out', body: text, twilioSid: sent.sid, from: acct.number, to, ts: now,
        status: sent.status || 'queued', segments,
        sentBy: { uid: me.uid, email: me.email, role: me.role, key: me.key },
        clientId: T.scalarId(clientId), jobId: T.scalarId(jobId), ...provenance
      });
    } catch (e) {
      logger.error('twilioSend: sent, but the record failed', { org: me.org, sid: sent.sid, err: e.message });
    }
    logger.info('twilioSend: sent', { org: me.org, toTail: T.phoneTail(to), sid: sent.sid });
    return res.json({ ok: true, sid: sent.sid, status: sent.status || 'queued' });
  } catch (err) {
    logger.error('twilioSend failed', { org: me && me.org, err: err.message, code: err.code });
    return res.status(Number(err && err.status) || 500).json({
      ok: false, error: err.message, code: (err && err.code) || null, twilioStatus: (err && err.status) || null
    });
  }
});

// ─── twilioInbound ────────────────────────────────────────────────────────
const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

// ─── The truck sidekick ───
// Reads answer by text at once; anything that changes the books is queued in
// orgs/{org}/sidekickInbox for a Confirm on Tell CrewDocket (lib/sidekick.js).
async function sidekick({ org, from, body, sid, media, mediaCount, tz }) {
  const cmd = S.parse(body, mediaCount);
  if (cmd.kind === 'help') return S.HELP;
  if (cmd.kind === 'day') {
    const today = B.localParts(Date.now(), typeof tz === 'string' && tz ? tz : 'America/Toronto').date;
    const date = cmd.when === 'tomorrow' ? B.addDays(today, 1) : today;
    const snap = await db().collection(`orgs/${org}/jobs`).where('date', '==', date).get();
    const jobs = snap.docs.map((d) => d.data());
    const ids = [...new Set(jobs.filter((j) => !j.clientName && j.clientId != null).map((j) => String(j.clientId)))].slice(0, 30);
    const names = new Map();
    for (const id of ids) {
      const c = (await db().doc(`orgs/${org}/clients/${id}`).get()).data();
      if (c && c.name) names.set(id, c.name);
    }
    return S.dayReply(jobs, cmd.when, names);
  }
  let mediaUrls = [];
  if (media.length) {
    try {
      const { rehostMediaUrls } = require('./lib/media-rehost.js');
      mediaUrls = await rehostMediaUrls(media, {
        accountSid: masterSid(), authToken: TWILIO_MASTER_TOKEN.value(),
        bucket: admin.storage().bucket(), org, threadId: 'sidekick', sid, logger
      });
    } catch (e) {
      logger.warn('sidekick: photo copy unavailable', { org, err: e.message });
      return 'Couldn’t save that photo. Open CrewDocket and paste it on Tell CrewDocket.';
    }
  }
  const ref = db().collection(`orgs/${org}/sidekickInbox`).doc(sid || db().collection('_').doc().id);
  if (sid && (await ref.get()).exists) return S.queuedReply(cmd);   // a Twilio retry
  await ref.set({ kind: cmd.kind, prompt: S.promptFor(cmd), text: String(body || '').slice(0, 600), mediaUrls, fromTail: T.phoneTail(from), status: 'new', ts: FieldValue.serverTimestamp() }, { merge: true });
  logger.info('sidekick: queued', { org, kind: cmd.kind, media: mediaUrls.length });
  return S.queuedReply(cmd);
}

exports.twilioInbound = onRequest({ secrets: [...SECRETS, ...PUSH_SECRETS], invoker: 'public' }, async (req, res) => {
  const twiml = () => res.status(200).type('text/xml').send(EMPTY_TWIML);
  if (req.method !== 'POST') return res.status(405).send('Method Not Allowed');
  try {
    const p = req.body || {};
    const to = T.normalizePhone(p.To);
    const route = to ? (await numberRef(to).get()).data() : null;
    // A number we do not route (released, or never ours): acknowledge so
    // Twilio stops retrying, and keep nothing.
    if (!route || !route.org || !route.subSid) {
      logger.warn('twilioInbound: unrouted number', { toTail: T.phoneTail(to) });
      return twiml();
    }
    if (p.AccountSid !== route.subSid) {
      logger.warn('twilioInbound: account mismatch', { org: route.org });
      return res.status(403).send('Forbidden');
    }
    const token = await subaccountToken(route.subSid);
    const sig = req.get('X-Twilio-Signature') || '';
    if (!T.validTwilioSignature(token, sig, `${fnBase()}/twilioInbound`, p)) {
      logger.warn('twilioInbound: bad signature', { org: route.org });
      return res.status(403).send('Forbidden');
    }

    const org = route.org;
    const from = T.normalizePhone(p.From);
    const threadId = T.threadIdForPhone(from);
    if (!threadId) return res.status(400).send('Bad From');
    const body = String(p.Body || '');
    const sid = String(p.MessageSid || '');
    const mediaCount = parseInt(p.NumMedia || '0', 10) || 0;
    const media = [];
    for (let i = 0; i < mediaCount; i++) if (p['MediaUrl' + i]) media.push(String(p['MediaUrl' + i]));

    // The owner texting their own number from the truck: the sidekick, not a
    // customer thread. Only phones the owner listed on Tell CrewDocket count.
    const sk = (await db().doc(`orgs/${org}/meta/sidekick`).get()).data() || {};
    if (S.isSidekick(from, sk.phones, T.normalizePhone)) {
      const shared = (await db().doc(`orgs/${org}/meta/shared`).get()).data() || {};
      const reply = await sidekick({ org, from, body, sid, media, mediaCount, tz: shared.settings && shared.settings.business && shared.settings.business.timeZone });
      return res.status(200).type('text/xml').send(S.twimlMessage(reply));
    }
    const hint = T.detectConsentKeyword(body);

    // Photos: copied into the business's own storage now, because Twilio's
    // links need a password the app does not have and expire on their own.
    // Fails open — a photo left on Twilio beats a dropped message.
    let mediaUrls = media;
    if (media.length) {
      try {
        const { rehostMediaUrls } = require('./lib/media-rehost.js');
        mediaUrls = await rehostMediaUrls(media, {
          accountSid: masterSid(), authToken: TWILIO_MASTER_TOKEN.value(),
          bucket: admin.storage().bucket(), org, threadId, sid, logger
        });
      } catch (e) {
        logger.warn('twilioInbound: photo copy unavailable', { org, err: e.message });
      }
    }

    // Who is this: every card carrying the number, clients and leads alike —
    // a STOP belongs to the number, not the card it landed on.
    const cards = [];
    for (const [kind, col] of [['client', 'clients'], ['lead', 'leads']]) {
      const snap = await db().collection(`orgs/${org}/${col}`).where('_phone', '==', from).get();
      snap.forEach((d) => cards.push({ kind, ref: d.ref, data: d.data() || {} }));
    }
    const first = cards[0] || null;
    const matchedKind = first ? first.kind : 'unknown';
    const matchedId = first ? (first.data.id ?? first.ref.id) : null;
    const matchedName = first ? (first.data.name || '') : '';

    const tRef = threadRef(org, threadId);
    const msgRef = tRef.collection('messages').doc(sid || db().collection('_').doc().id);
    let fresh = false;
    let optedOutNow = false;
    await db().runTransaction(async (tx) => {
      fresh = false;
      optedOutNow = false;
      if (sid) {
        const dup = await tx.get(msgRef);
        if (dup.exists) return;  // Twilio retried a message we already have
      }
      fresh = true;
      const cur = await tx.get(tRef);
      const curData = cur.exists ? (cur.data() || {}) : {};
      const consent = T.honourConsent(hint, curData.smsOptOut === true);
      const now = FieldValue.serverTimestamp();
      const unread = { ...(curData.unread || {}) };
      unread.any = (unread.any || 0) + 1;

      const upd = {
        org, phone: from, lastMsgAt: now, lastInboundAt: now,
        lastMsgPreview: T.previewSnippet(body || (mediaCount ? '📷 Photo' : '')), lastMsgDirection: 'in', unread,
        matchedKind, matchedId
      };
      if (matchedName) upd.matchedName = matchedName;
      if (!cur.exists) upd.createdAt = now;
      if (consent) {
        const out = consent.action === 'opt-out';
        optedOutNow = out;
        Object.assign(upd, { smsOptOut: out, smsConsentKeyword: consent.keyword, smsConsentAt: now, smsConsentSource: 'inbound-sms' });
        if (out) upd.smsOptOutAt = now;
        const nowIso = new Date().toISOString();
        const via = 'sms-' + consent.keyword.toLowerCase();
        for (const c of cards) {
          if (!!c.data.smsOptOut === out) continue;
          tx.update(c.ref, out
            ? { smsOptOut: true, smsOptOutAt: nowIso, smsOptOutVia: via }
            : { smsOptOut: false, smsOptInAt: nowIso, smsOptOutVia: via });
        }
        tx.set(tRef.collection('consentEvents').doc(sid || msgRef.id), {
          org, action: consent.action, keyword: consent.keyword, direction: 'in', source: 'sms-inbound',
          phone: from, twilioSid: sid || null, matchedKind, matchedId, ts: now
        });
      }
      tx.set(tRef, upd, { merge: true });
      tx.set(msgRef, {
        org, direction: 'in', body, mediaCount, mediaUrls,
        twilioSid: sid || null, from, to, ts: now, status: 'received'
      });
    });
    logger.info('twilioInbound: received', { org, fromTail: T.phoneTail(from), matched: matchedKind, keyword: hint ? hint.keyword : null });

    // Buzz the office — once per real message, never for a Twilio retry.
    // Awaited before answering (a function is frozen after it responds), and
    // bounded, so a slow push service cannot hold up Twilio.
    if (fresh) {
      const who = matchedName || from;
      const what = optedOutNow ? 'Texted STOP — no more texts to this number.'
        : (body ? T.previewSnippet(body) : (mediaCount ? 'Sent a photo' : ''));
      await sendPush(org, 'sms', who, what, { id: 'thread:' + threadId, url: '/#/comms' }, { budgetMs: 4000 });
    }
    return twiml();
  } catch (e) {
    // A 500 makes Twilio retry, and the dedupe above makes a retry safe.
    logger.error('twilioInbound failed', { err: e.message });
    return res.status(500).send('Error');
  }
});

// ─── twilioStatus ─────────────────────────────────────────────────────────
exports.twilioStatus = onRequest({ secrets: SECRETS, invoker: 'public' }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('Method Not Allowed');
  try {
    const org = String(req.query.org || '');
    const acct = org ? (await accountRef(org).get()).data() : null;
    if (!acct || !acct.subSid) return res.status(200).send('');
    const p = req.body || {};
    if (p.AccountSid !== acct.subSid) return res.status(403).send('Forbidden');
    const token = await subaccountToken(acct.subSid);
    const url = `${fnBase()}/twilioStatus?org=${encodeURIComponent(org)}`;
    if (!T.validTwilioSignature(token, req.get('X-Twilio-Signature') || '', url, p)) {
      logger.warn('twilioStatus: bad signature', { org });
      return res.status(403).send('Forbidden');
    }
    const sid = String(p.MessageSid || '');
    const status = String(p.MessageStatus || '').toLowerCase();
    const to = T.normalizePhone(p.To);
    if (!sid || !status || !to) return res.status(200).send('');
    const msgRef = threadRef(org, T.threadIdForPhone(to)).collection('messages').doc(sid);
    await db().runTransaction(async (tx) => {
      const cur = await tx.get(msgRef);
      if (!cur.exists) return;  // a callback that beat the send's own write, or not ours
      if (!T.statusMovesUp(cur.data().status, status)) return;
      const upd = { status, statusAt: FieldValue.serverTimestamp() };
      if (p.ErrorCode) upd.errorCode = String(p.ErrorCode).slice(0, 10);
      tx.update(msgRef, upd);
    });
    return res.status(200).send('');
  } catch (e) {
    logger.error('twilioStatus failed', { err: e.message });
    return res.status(500).send('Error');
  }
});

// The photos on a queued sidekick text, as data URLs for the AI on Tell
// CrewDocket. The bucket has no CORS for the browser to fetch the stored
// copies itself, and the AI wants the bytes anyway.
exports.sidekickImages = onCall({ memory: '512MiB' }, async (request) => {
  const me = requireMember(request);
  if (!['owner', 'admin', 'sales'].includes(me.role)) throw new HttpsError('permission-denied', 'For the office.');
  const id = String(request.data?.id || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new HttpsError('invalid-argument', 'Bad id');
  const item = (await db().doc(`orgs/${me.org}/sidekickInbox/${id}`).get()).data();
  if (!item) throw new HttpsError('not-found', 'That text is gone.');
  const bucket = admin.storage().bucket();
  const images = [];
  for (const url of (item.mediaUrls || []).slice(0, 4)) {
    const m = /\/o\/([^?]+)/.exec(String(url));
    const path = m ? decodeURIComponent(m[1]) : '';
    if (!path.startsWith(`orgs/${me.org}/`)) continue;
    const file = bucket.file(path);
    const [meta] = await file.getMetadata();
    const type = String(meta.contentType || '');
    if (!/^image\/(jpeg|png|gif|webp)$/.test(type) || Number(meta.size) > 4.5e6) continue;
    const [buf] = await file.download();
    images.push(`data:${type};base64,${buf.toString('base64')}`);
  }
  return { ok: true, images };
});
