// CrewDocket account functions.
//
//   createOrg      POST, public   — a new owner: their login + their business
//   redeemInvite   POST, public   — a crew member's join code → a signed-in session
//   createInvite   callable       — an owner/admin adds a person and gets a code
//   updateMember   callable       — change a member's role
//   removeMember   callable       — take a member's access away
//   …and texting (textingNumbersAvailable, textingClaimNumber, twilioSend,
//   twilioInbound, twilioStatus) from ./texting-fns.js
//
// Membership lives in custom claims { org, role, key }, which only this code
// sets. Firestore rules read them (firestore.rules), and the app reads them
// from the ID token (app/src/lib/firestore.js watchAuth).

'use strict';

const { onRequest, onCall, HttpsError } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');
const { defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const crypto = require('node:crypto');
const O = require('./lib/orgs.js');

admin.initializeApp();
const db = admin.firestore();
setGlobalOptions({ region: 'us-central1', maxInstances: 10 });

// Signup is on unless this is set to 'false' (functions/.env). The client has
// its own flag; this one is the one that actually protects the endpoint.
const SIGNUP_OPEN = defineString('SIGNUP_OPEN', { default: 'true' });
// Signups and join-code tries allowed per caller IP per hour. The emulator
// project raises these (functions/.env.demo-crewdocket) because every test
// run signs up from 127.0.0.1.
const SIGNUPS_PER_HOUR = defineString('SIGNUPS_PER_HOUR', { default: '5' });
const REDEEMS_PER_HOUR = defineString('REDEEMS_PER_HOUR', { default: '20' });
const perHour = (p, fallback) => Math.max(1, parseInt(p.value(), 10) || fallback);

const H = require('./lib/http.js');
const { cors, fail, callerIp, requireMember } = H;
const rateLimited = H.makeRateLimited(db);
const rand = (n) => crypto.randomInt(n);

// ─── createOrg ────────────────────────────────────────────────────────────
// Who hears about every new business: the platform admins (Sam).
const { alertPlatformAdmins } = require('./admin-alert.js');
function tellPlatformAdmins(value) {
  const trade = value.trade ? ` · ${value.trade}` : '';
  const from = value.source ? ` · from ${String(value.source).slice(0, 40)}` : '';
  return alertPlatformAdmins('lead', 'New CrewDocket signup', `${value.businessName} (${value.ownerName})${trade}${from}`);
}

exports.createOrg = onRequest({ invoker: 'public', secrets: require('./push-fns.js').PUSH_SECRETS }, async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return fail(res, 405, 'method');
  if (SIGNUP_OPEN.value() === 'false') return fail(res, 501, 'not-enabled');
  if (JSON.stringify(req.body || {}).length > 4000) return fail(res, 413, 'too-large');

  // Two ways in: an email and a password (we make the login), or a Google
  // sign-in the browser already did (we're handed its ID token). Google's
  // email is verified by Google, and it is the only email we accept then.
  let google = null;
  if (typeof req.body?.idToken === 'string' && req.body.idToken) {
    try {
      const t = await admin.auth().verifyIdToken(req.body.idToken, true);
      if (t.firebase?.sign_in_provider !== 'google.com' || t.email_verified !== true || !t.email) return fail(res, 400, 'invalid-email');
      if (t.org) return fail(res, 409, 'email-taken');
      google = { uid: t.uid, email: t.email, name: t.name || '' };
    } catch (e) {
      logger.warn('createOrg: bad Google token', { err: e?.message });
      return fail(res, 401, 'auth');
    }
  }
  const checked = O.validateSignup(google
    ? { ...req.body, email: google.email, ownerName: req.body.ownerName || google.name, password: '' }
    : req.body, { passwordless: !!google });
  if (checked.error) return fail(res, 400, checked.error);
  const value = checked.value;

  if (await rateLimited('signup', callerIp(req), { windowMs: 3600e3, max: perHour(SIGNUPS_PER_HOUR, 5) })) {
    return fail(res, 429, 'rate-limit');
  }

  let uid = null;
  const orgRef = db.collection('orgs').doc();
  const orgId = orgRef.id;
  if (google) {
    uid = google.uid;
    // One business per login: a Google account already in a business is refused above.
    const existing = await db.doc(`users/${uid}`).get();
    if (existing.exists && existing.get('org')) return fail(res, 409, 'email-taken');
  } else try {
    const user = await admin.auth().createUser({
      email: value.email, password: value.password, displayName: value.ownerName
    });
    uid = user.uid;
  } catch (e) {
    if (e?.code === 'auth/email-already-exists') return fail(res, 409, 'email-taken');
    if (e?.code === 'auth/invalid-password') return fail(res, 400, 'weak-password');
    if (e?.code === 'auth/invalid-email') return fail(res, 400, 'invalid-email');
    logger.error('createOrg: createUser failed', e);
    return fail(res, 500, 'unknown');
  }

  try {
    const plan = O.planOrg({ orgId, uid, value });
    const batch = db.batch();
    for (const [path, data] of plan.writes) batch.set(db.doc(path), data);
    await batch.commit();
    await admin.auth().setCustomUserClaims(uid, plan.claims);
    logger.info('createOrg: business created', { orgId, uid });
    await tellPlatformAdmins(value);
    return res.status(200).json({ ok: true, org: orgId });
  } catch (e) {
    // Undo the login so the same email can try again cleanly.
    logger.error('createOrg: setup failed — rolling back', { orgId, uid, err: e?.message });
    // A login we made is undone; a Google login is the person's own and stays.
    if (!google) { try { await admin.auth().deleteUser(uid); } catch (e2) { logger.error('createOrg: rollback deleteUser failed', e2); } }
    try {
      const plan = O.planOrg({ orgId, uid, value });
      const batch = db.batch();
      for (const [path] of plan.writes) batch.delete(db.doc(path));
      await batch.commit();
    } catch (e3) { logger.error('createOrg: rollback docs failed', e3); }
    return fail(res, 500, 'unknown');
  }
});

// ─── createInvite ─────────────────────────────────────────────────────────

// `data.reissueFor` (a member's uid) makes a code that signs an EXISTING
// member in on a new phone, instead of adding a new person.
exports.createInvite = onCall(async (request) => {
  const me = requireMember(request);
  const sharedRef = db.doc(`orgs/${me.org}/meta/shared`);
  const reissueFor = typeof request.data?.reissueFor === 'string' ? request.data.reissueFor : '';

  return db.runTransaction(async (tx) => {
    const shared = (await tx.get(sharedRef)).data() || {};
    let planned;
    if (reissueFor) {
      if (!['owner', 'admin'].includes(me.role)) throw new HttpsError('permission-denied', 'Only the owner can add people.');
      const mSnap = await tx.get(db.doc(`orgs/${me.org}/members/${reissueFor}`));
      const m = mSnap.exists ? mSnap.data() : null;
      if (!m || m.active === false) throw new HttpsError('not-found', "That person isn't on this team.");
      if (m.role === 'owner') throw new HttpsError('failed-precondition', 'The owner signs in with their email.');
      planned = { value: { key: m.key, name: m.name, role: m.role, entry: null, uid: reissueFor } };
    } else {
      const membersSnap = await tx.get(db.collection(`orgs/${me.org}/members`));
      const memberKeys = membersSnap.docs.filter((d) => d.get('active') !== false).map((d) => d.get('key'));
      planned = O.planInvite({ body: request.data, roster: shared.crewRoster, memberKeys, callerRole: me.role });
    }
    if (planned.error === 'permission-denied') throw new HttpsError('permission-denied', 'Only the owner can add people.');
    if (planned.error === 'already-member') throw new HttpsError('already-exists', 'That person already has a login.');
    if (planned.error) throw new HttpsError('invalid-argument', 'Give them a name that isn\'t already on the team.');

    // A fresh code nobody else is holding.
    let code = null;
    for (let i = 0; i < 8 && !code; i++) {
      const c = O.makeCode(rand);
      const s = await tx.get(db.doc(`invites/${c}`));
      if (!s.exists || O.checkInvite(s.data()).error) code = c;
    }
    if (!code) throw new HttpsError('resource-exhausted', 'Try again in a moment.');

    const now = Date.now();
    const link = O.makeLinkToken(rand);
    tx.set(db.doc(`invites/${code}`), {
      org: me.org, key: planned.value.key, name: planned.value.name, role: planned.value.role,
      ...(planned.value.uid ? { uid: planned.value.uid } : {}),
      link, createdBy: me.uid, createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + O.INVITE_TTL_MS).toISOString()
    });
    if (planned.value.entry) {
      tx.set(sharedRef, { crewRoster: O.withRosterEntry(shared.crewRoster, planned.value.entry) }, { merge: true });
    }
    return { code, link, expiresAt: new Date(now + O.INVITE_TTL_MS).toISOString(), name: planned.value.name, key: planned.value.key };
  });
});

// ─── redeemInvite ─────────────────────────────────────────────────────────
exports.redeemInvite = onRequest({ invoker: 'public' }, async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== 'POST') return fail(res, 405, 'method');

  // Six digits is a million codes; this is what keeps them unguessable.
  if (await rateLimited('redeem', callerIp(req), { windowMs: 3600e3, max: perHour(REDEEMS_PER_HOUR, 20) })) {
    return fail(res, 429, 'rate-limit');
  }

  const code = String(req.body?.code || '').replace(/\D/g, '');
  const link = String(req.body?.invite || '').trim();
  let ref = null;
  if (code.length === O.CODE_LEN) {
    ref = db.doc(`invites/${code}`);
  } else if (/^[a-z2-9]{22}$/.test(link)) {
    const q = await db.collection('invites').where('link', '==', link).limit(1).get();
    ref = q.empty ? null : q.docs[0].ref;
  }
  if (!ref) return fail(res, 404, 'no-such-code');

  let claimed;
  try {
    claimed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const inv = snap.exists ? snap.data() : null;
      const ok = O.checkInvite(inv);
      if (ok.error) return ok;
      tx.update(ref, { usedAt: new Date().toISOString() });
      return { invite: inv };
    });
  } catch (e) {
    logger.error('redeemInvite: claim failed', e);
    return fail(res, 500, 'unknown');
  }
  if (claimed.error) return fail(res, claimed.status, claimed.error);

  const inv = claimed.invite;
  // A re-issued code signs an existing member in on a new phone.
  if (inv.uid) {
    try {
      const m = (await db.doc(`orgs/${inv.org}/members/${inv.uid}`).get()).data();
      if (!m || m.active === false) return fail(res, 404, 'no-such-code');
      await ref.update({ usedBy: inv.uid });
      const token = await admin.auth().createCustomToken(inv.uid, { org: inv.org, role: m.role, key: m.key });
      return res.status(200).json({ ok: true, token });
    } catch (e) {
      logger.error('redeemInvite: re-issue failed — releasing the code', e);
      try { await ref.update({ usedAt: admin.firestore.FieldValue.delete() }); } catch { /* best effort */ }
      return fail(res, 500, 'unknown');
    }
  }
  try {
    const user = await admin.auth().createUser({ displayName: inv.name });
    const claims = { org: inv.org, role: inv.role, key: inv.key };
    await admin.auth().setCustomUserClaims(user.uid, claims);
    const at = new Date().toISOString();
    const sharedRef = db.doc(`orgs/${inv.org}/meta/shared`);
    await db.runTransaction(async (tx) => {
      const shared = (await tx.get(sharedRef)).data() || {};
      const entry = (shared.crewRoster || []).find((m) => O.keyFor(m?.key || m?.name) === inv.key) ||
        { key: inv.key, name: inv.name, role: inv.role };
      tx.set(db.doc(`orgs/${inv.org}/members/${user.uid}`), {
        key: inv.key, name: inv.name, role: inv.role, active: true, joinedAt: at
      });
      tx.set(db.doc(`users/${user.uid}`), { org: inv.org, createdAt: at });
      tx.set(sharedRef, { crewRoster: O.withRosterEntry(shared.crewRoster, { ...entry, uid: user.uid }) }, { merge: true });
      tx.update(ref, { usedBy: user.uid });
    });
    const token = await admin.auth().createCustomToken(user.uid, claims);
    logger.info('redeemInvite: member joined', { org: inv.org, uid: user.uid, role: inv.role });
    return res.status(200).json({ ok: true, token });
  } catch (e) {
    logger.error('redeemInvite: join failed — releasing the code', e);
    try { await ref.update({ usedAt: admin.firestore.FieldValue.delete() }); } catch { /* best effort */ }
    return fail(res, 500, 'unknown');
  }
});

// ─── updateMember / removeMember ──────────────────────────────────────────
async function loadMember(org, uid) {
  const snap = await db.doc(`orgs/${org}/members/${uid}`).get();
  if (!snap.exists) throw new HttpsError('not-found', 'That person isn\'t on this team.');
  return snap.data();
}

exports.updateMember = onCall(async (request) => {
  const me = requireMember(request);
  if (!['owner', 'admin'].includes(me.role)) throw new HttpsError('permission-denied', 'Only the owner can change roles.');
  const uid = String(request.data?.uid || '');
  const role = request.data?.role;
  if (!O.INVITABLE_ROLES.includes(role)) throw new HttpsError('invalid-argument', 'Unknown role.');
  if (role === 'admin' && me.role !== 'owner') throw new HttpsError('permission-denied', 'Only the owner can make an admin.');
  const m = await loadMember(me.org, uid);
  if (m.role === 'owner') throw new HttpsError('failed-precondition', 'The owner\'s role can\'t be changed here.');
  await db.doc(`orgs/${me.org}/members/${uid}`).update({ role });
  await admin.auth().setCustomUserClaims(uid, { org: me.org, role, key: m.key });
  return { ok: true };
});

exports.removeMember = onCall(async (request) => {
  const me = requireMember(request);
  if (!['owner', 'admin'].includes(me.role)) throw new HttpsError('permission-denied', 'Only the owner can remove people.');
  const uid = String(request.data?.uid || '');
  if (uid === me.uid) throw new HttpsError('failed-precondition', 'You can\'t remove yourself.');
  const m = await loadMember(me.org, uid);
  if (m.role === 'owner') throw new HttpsError('failed-precondition', 'The owner can\'t be removed.');
  // Claims cleared and refresh tokens revoked: the next token they get carries
  // no business, and the rules refuse everything.
  await db.doc(`orgs/${me.org}/members/${uid}`).update({ active: false, removedAt: new Date().toISOString() });
  await admin.auth().setCustomUserClaims(uid, null);
  await admin.auth().revokeRefreshTokens(uid);
  await admin.auth().updateUser(uid, { disabled: true });
  return { ok: true };
});

// ─── Texting (each business its own number) ──────────────────────────────
Object.assign(exports, require('./texting-fns.js'));

// ─── Web Push ────────────────────────────────────────────────────────────
exports.registerPush = require('./push-fns.js').registerPush;

// ─── A customer's answer to a quote ──────────────────────────────────────
exports.quoteAccept = require('./quote-fns.js').quoteAccept;

// ─── A customer asking for a quote (the request form) ────────────────────
exports.leadSubmit = require('./lead-fns.js').leadSubmit;

// ─── A customer opening their quote / invoice link ───────────────────────
exports.shareViewed = require('./view-fns.js').shareViewed;

// ─── The CrewDocket team's view of every business ────────────────────────
exports.platformOverview = require('./platform-fns.js').platformOverview;
exports.platformTexting = require('./platform-fns.js').platformTexting;
exports.platformErrors = require('./platform-fns.js').platformErrors;
exports.platformSupport = require('./platform-fns.js').platformSupport;
exports.siteHit = require('./visit-fns.js').siteHit;
exports.ambientPair = require('./ambient-fns.js').ambientPair;
exports.ambientClaim = require('./ambient-fns.js').ambientClaim;
exports.ambientIngest = require('./ambient-fns.js').ambientIngest;
exports.ambientDigest = require('./ambient-fns.js').ambientDigest;
exports.ambientWatchdog = require('./ambient-fns.js').ambientWatchdog;
exports.ambientBench = require('./ambient-fns.js').ambientBench;
exports.ambientBrain = require('./ambient-fns.js').ambientBrain;

// ─── The AI quote writer: a description in, price-book lines out ─────────
exports.aiQuoteDraft = require('./ai-fns.js').aiQuoteDraft;
exports.aiReceipt = require('./ai-fns.js').aiReceipt;
exports.leadReplyDraft = require('./lead-reply-fns.js').leadReplyDraft;

// ─── Ask CrewDocket: the assistant (the app runs the tools) ──────────────
exports.aiChat = require('./assistant-fns.js').aiChat;

// ─── Online booking: the days a customer may pick on a quote ─────────────
exports.bookingDays = require('./booking-fns.js').bookingDays;

// ─── Job photos on the customer's invoice page ──────────────────────────
exports.sharePhotos = require('./share-photos-fns.js').sharePhotos;

// ─── The customer page's asks: another day, the same again ──────────────
exports.hubAsk = require('./hub-ask-fns.js').hubAsk;

// ─── Calendar sync: the schedule in each person's phone calendar ─────────
exports.calendarLink = require('./calendar-fns.js').calendarLink;
exports.calendarFeed = require('./calendar-fns.js').calendarFeed;

// ─── Card payments: Stripe Connect, one account per business ─────────────
exports.stripeConnect = require('./stripe-fns.js').stripeConnect;
exports.stripeCreatePaymentLink = require('./stripe-fns.js').stripeCreatePaymentLink;
exports.stripeWebhook = require('./stripe-fns.js').stripeWebhook;

// ─── Crash reports from phones (shown in the platform console) ───────────
exports.clientError = require('./error-fns.js').clientError;

// ─── A customer link, served with its link preview (/s/<token>) ──────────
exports.sharePage = require('./share-page-fns.js').sharePage;

// ─── The customer page: one link per customer, kept fresh by triggers ────
exports.clientHubLink = require('./hub-fns.js').clientHubLink;
exports.hubOnJob = require('./hub-fns.js').hubOnJob;
exports.hubOnInvoice = require('./hub-fns.js').hubOnInvoice;
exports.hubOnQuote = require('./hub-fns.js').hubOnQuote;
exports.hubOnClient = require('./hub-fns.js').hubOnClient;
exports.hubOnSettings = require('./hub-fns.js').hubOnSettings;

// ─── The Monday brief: the week in a line, to the owner's phone ──────────
exports.mondayBrief = require('./brief-fns.js').mondayBrief;
exports.billingStatus = require('./billing-fns.js').billingStatus;
exports.billingCheckout = require('./billing-fns.js').billingCheckout;
exports.billingPortal = require('./billing-fns.js').billingPortal;
exports.billingWebhook = require('./billing-fns.js').billingWebhook;
exports.supportMessage = require('./support-fns.js').supportMessage;
exports.hqStatus = require('./hq-fns.js').hqStatus;

// Customer invoice pages follow payments made anywhere.
exports.syncInvoiceShare = require('./share-sync-fns.js').syncInvoiceShare;
