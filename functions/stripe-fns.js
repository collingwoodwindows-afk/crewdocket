// Card payments — Stripe Connect, one connected account per business.
//
//   stripeConnect             callable (owner) { action: status|start|refresh|dashboard }
//   stripeCreatePaymentLink   POST, office sign-in: a card link for one invoice
//   stripeWebhook             POST from Stripe (Connect endpoint): settles invoices
//
// The money goes to the BUSINESS: links are created on its connected account
// (Stripe-Account header), so the charge, the receipt and the bank statement
// are its own. CrewDocket's fee rides along as an application fee
// (PLATFORM_FEE_PCT, default 1%). Nothing here sees a card number.
//
// Inert until configured. Setup (Sam, one time):
//   1. Stripe dashboard (the CrewDocket platform account) → Connect → enable
//      Express accounts for Canada.
//   2. firebase functions:secrets:set STRIPE_SECRET_KEY      (sk_live_…)
//   3. Developers → Webhooks → Add endpoint, "Listen to: Events on Connected
//      accounts": https://us-central1-crewdocket.cloudfunctions.net/stripeWebhook
//      events: checkout.session.completed, checkout.session.async_payment_succeeded,
//      checkout.session.async_payment_failed, charge.refunded, charge.dispute.created
//      firebase functions:secrets:set STRIPE_WEBHOOK_SECRET  (whsec_…)
//   4. Redeploy these three functions.

'use strict';

const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret, defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const S = require('./lib/stripe.js');
const { createStripe } = require('./lib/stripe-rest.js');
const { cors, requireMember } = require('./lib/http.js');
const { sendPush, PUSH_SECRETS } = require('./push-fns.js');

const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
const STRIPE_WEBHOOK_SECRET = defineSecret('STRIPE_WEBHOOK_SECRET');
const STRIPE_API_BASE = defineString('STRIPE_API_BASE', { default: 'https://api.stripe.com' });
const PLATFORM_FEE_PCT = defineString('PLATFORM_FEE_PCT', { default: '1' });
const APP_ORIGIN = defineString('APP_ORIGIN', { default: 'https://app.crewdocket.com' });

const db = () => admin.firestore();
const OFFICE = ['owner', 'admin', 'sales'];
const acctRef = (org) => db().doc(`stripeAccounts/${org}`);

function configured() {
  const k = String(STRIPE_SECRET_KEY.value() || '').trim();
  return /^(sk|rk)_(live|test)_/.test(k);
}
function stripe() {
  return createStripe({ secretKey: String(STRIPE_SECRET_KEY.value() || '').trim(), apiBase: STRIPE_API_BASE.value() });
}
const feePct = () => { const n = Number(PLATFORM_FEE_PCT.value()); return Number.isFinite(n) && n >= 0 && n <= 10 ? n : 1; };

/** Write the account's state where the app reads it (settings.payments.card). */
async function publishState(org, accountId, state) {
  const batch = db().batch();
  batch.set(acctRef(org), { accountId, ...state, checkedAt: FieldValue.serverTimestamp() }, { merge: true });
  batch.update(db().doc(`orgs/${org}/meta/shared`), {
    'settings.payments.card': { connected: true, enabled: state.chargesEnabled, status: state.status, needsInfo: state.needsInfo }
  });
  await batch.commit();
}

exports.stripeConnect = onCall({ secrets: [STRIPE_SECRET_KEY] }, async (request) => {
  const me = requireMember(request);
  if (!OFFICE.includes(me.role)) throw new HttpsError('permission-denied', 'Only the office can see card payments.');
  const action = String(request.data?.action || 'status');
  const acct = (await acctRef(me.org).get()).data() || {};
  if (action === 'status') {
    return { ok: true, configured: configured(), feePct: feePct(), accountId: acct.accountId ? true : false,
      status: acct.status || (acct.accountId ? 'setup' : 'none'), chargesEnabled: acct.chargesEnabled === true, needsInfo: acct.needsInfo === true };
  }
  if (me.role !== 'owner') throw new HttpsError('permission-denied', 'Only the owner can connect card payments.');
  if (!configured()) throw new HttpsError('failed-precondition', 'not-configured', { reason: 'not-configured' });
  const sp = stripe();
  try {
    if (action === 'start') {
      let accountId = acct.accountId;
      if (!accountId) {
        const shared = (await db().doc(`orgs/${me.org}/meta/shared`).get()).data() || {};
        const biz = (shared.settings && shared.settings.business) || {};
        const created = await sp.createAccount({ email: me.email || undefined, businessName: biz.name || '', country: 'CA', org: me.org });
        accountId = created.id;
        await acctRef(me.org).set({ accountId, createdAt: FieldValue.serverTimestamp(), createdBy: me.uid, status: 'setup' }, { merge: true });
        await db().doc(`orgs/${me.org}/meta/shared`).update({ 'settings.payments.card': { connected: true, enabled: false, status: 'setup' } });
      }
      const back = `${String(APP_ORIGIN.value()).replace(/\/+$/, '')}/#/settings?s=set-payments`;
      const link = await sp.accountLink(accountId, { returnUrl: back + '&stripe=return', refreshUrl: back + '&stripe=refresh' });
      logger.info('stripeConnect: onboarding link', { org: me.org });
      return { ok: true, url: link.url };
    }
    if (!acct.accountId) throw new HttpsError('failed-precondition', 'not-connected', { reason: 'not-connected' });
    if (action === 'refresh') {
      const state = S.accountState(await sp.getAccount(acct.accountId));
      await publishState(me.org, acct.accountId, state);
      return { ok: true, ...state };
    }
    if (action === 'dashboard') {
      const link = await sp.loginLink(acct.accountId);
      return { ok: true, url: link.url };
    }
    throw new HttpsError('invalid-argument', 'Unknown action.');
  } catch (e) {
    if (e instanceof HttpsError) throw e;
    logger.error('stripeConnect failed', { org: me.org, action, err: e.message, code: e.code });
    throw new HttpsError('unavailable', 'stripe-failed', { reason: e.code || 'stripe' });
  }
});

// The app's card-link button (app/src/lib/stripeLink.js) posts here.
exports.stripeCreatePaymentLink = onRequest({ secrets: [STRIPE_SECRET_KEY], invoker: 'public' }, async (req, res) => {
  if (cors(req, res, { headers: 'Content-Type, Authorization' })) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  let me;
  try {
    const bearer = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const decoded = await admin.auth().verifyIdToken(bearer);
    me = { uid: decoded.uid, org: decoded.org, role: decoded.role || 'cleaner' };
    if (!me.org) throw new Error('no org');
  } catch (_) {
    return res.status(401).json({ ok: false, error: 'Sign in first.', code: 'auth' });
  }
  if (!OFFICE.includes(me.role)) return res.status(403).json({ ok: false, error: 'Only the office can make card links.', code: 'forbidden' });
  if (!configured()) return res.status(503).json({ ok: false, error: 'Card payments are not set up yet.', code: 'not-configured' });
  try {
    const acct = (await acctRef(me.org).get()).data() || {};
    if (!acct.accountId || acct.chargesEnabled !== true) {
      return res.status(409).json({ ok: false, error: 'Connect card payments in Settings first.', code: 'not-connected' });
    }
    const { invoiceId, amount, label, clientName } = req.body || {};
    const cents = S.chargeCents(amount);
    if (!invoiceId || cents == null) return res.status(400).json({ ok: false, error: 'An invoice and an amount from $1 to $50,000.', code: 'invalid' });
    const invSnap = await db().doc(`orgs/${me.org}/invoices/${String(invoiceId)}`).get();
    if (!invSnap.exists) return res.status(404).json({ ok: false, error: 'No such invoice.', code: 'invalid' });

    const shared = (await db().doc(`orgs/${me.org}/meta/shared`).get()).data() || {};
    const bizName = String((shared.settings && shared.settings.business && shared.settings.business.name) || '').slice(0, 80);
    const sp = stripe();
    const price = await sp.createPrice(acct.accountId, { cents, name: String(label || `Invoice #${invoiceId}`).slice(0, 250) });
    const params = {
      line_items: [{ price: price.id, quantity: 1 }],
      application_fee_amount: S.platformFeeCents(cents, { pct: feePct() }),
      metadata: { org: me.org, invoiceId: String(invoiceId), clientName: String(clientName || '').slice(0, 100) },
      after_completion: { type: 'hosted_confirmation', hosted_confirmation: { custom_message: `Payment received — thank you!${bizName ? ' ' + bizName : ''}` } },
      // One link, one payment: Stripe refuses a second checkout on it.
      restrictions: { completed_sessions: { limit: 1 } }
    };
    const link = await sp.createPaymentLink(acct.accountId, params, `plink-${me.org}-${invoiceId}-${cents}-${Date.now() >> 16}`);
    logger.info('stripeCreatePaymentLink', { org: me.org, invoiceId, cents });
    return res.json({ ok: true, url: link.url, linkId: link.id, amount: cents / 100 });
  } catch (e) {
    logger.error('stripeCreatePaymentLink failed', { org: me.org, err: e.message, code: e.code });
    return res.status(Number(e.status) >= 400 && Number(e.status) < 600 ? Number(e.status) : 502).json({ ok: false, error: 'The card link could not be created.', code: e.code || 'stripe' });
  }
});

const money = (n) => '$' + Number(n || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

exports.stripeWebhook = onRequest({ secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, ...PUSH_SECRETS], invoker: 'public' }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('POST only');
  const secret = String(STRIPE_WEBHOOK_SECRET.value() || '').trim();
  if (!/^whsec_/.test(secret)) return res.status(503).send('not configured');
  if (!S.verifySignature(req.rawBody, req.get('stripe-signature') || '', secret)) {
    logger.warn('stripeWebhook: bad signature');
    return res.status(400).send('bad signature');
  }
  let event;
  try { event = JSON.parse(Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody)); }
  catch (_) { return res.status(400).send('bad body'); }

  const obj = (event.data && event.data.object) || {};
  const account = event.account || null;
  const meta = obj.metadata || {};
  const org = typeof meta.org === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(meta.org) ? meta.org : null;

  // The account that sent this must be the one connected to that business:
  // a connected account can put any org in its own links' metadata.
  async function ownerOk() {
    if (!org || !account) return false;
    const a = (await acctRef(org).get()).data() || {};
    return a.accountId === account;
  }

  try {
    if (event.type === 'account.updated' && account) {
      const snap = await db().collection('stripeAccounts').where('accountId', '==', account).limit(1).get();
      if (!snap.empty) await publishState(snap.docs[0].id, account, S.accountState(obj));
      return res.status(200).send('account');
    }

    if (event.type === 'checkout.session.async_payment_failed') {
      if (await ownerOk()) await sendPush(org, 'money', `Card payment failed — invoice ${meta.invoiceId || ''}`.trim(), 'The bank payment did not go through. Nothing was marked paid.', { kind: 'invoice', id: meta.invoiceId || '' });
      return res.status(200).send('failed noted');
    }

    if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
      // Logged and the office told; the books are corrected by hand for now.
      logger.warn('stripeWebhook: money going back', { type: event.type, account, charge: obj.id || obj.charge || null });
      const snap = account ? await db().collection('stripeAccounts').where('accountId', '==', account).limit(1).get() : null;
      if (snap && !snap.empty) {
        const o = snap.docs[0].id;
        await sendPush(o, 'money', event.type === 'charge.refunded' ? 'A card payment was refunded' : 'A card payment is disputed',
          `${money((obj.amount_refunded || obj.amount || 0) / 100)} — check the invoice and your Stripe dashboard.`, { kind: 'stripe' });
      }
      return res.status(200).send('noted');
    }

    if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') {
      return res.status(200).send('ignored');
    }
    if (obj.payment_status && obj.payment_status !== 'paid') {
      if (await ownerOk()) await sendPush(org, 'money', `Card payment pending — invoice ${meta.invoiceId || ''}`.trim(), 'A bank payment was started and has not cleared yet. The invoice will be marked paid when it does.', { kind: 'invoice', id: meta.invoiceId || '' });
      return res.status(200).send('pending');
    }
    if (!(await ownerOk())) {
      logger.warn('stripeWebhook: session from an account not connected to that business', { org, account });
      return res.status(200).send('not ours');
    }
    const invoiceId = String(meta.invoiceId || '');
    if (!/^[0-9]{1,9}$/.test(invoiceId)) return res.status(200).send('no invoice');

    const nowIso = new Date().toISOString();
    const paidDollars = Math.round(Number(obj.amount_total || 0)) / 100;
    const invRef = db().doc(`orgs/${org}/invoices/${invoiceId}`);
    const payRef = db().doc(`orgs/${org}/payments/stripe-${String(obj.id).slice(-24)}`);
    let result = null;
    await db().runTransaction(async (tx) => {
      result = null;
      const [paySnap, invSnap] = await Promise.all([tx.get(payRef), tx.get(invRef)]);
      if (paySnap.exists) { result = { outcome: 'duplicate' }; return; }   // Stripe retries; once only
      const inv = invSnap.exists ? invSnap.data() : null;
      const st = S.settlement({ inv, paidDollars, session: obj, nowIso });
      tx.set(payRef, { ...st.payment, id: payRef.id });
      if (st.invoicePatch) {
        tx.update(invRef, st.invoicePatch);
        // The customer's own page says paid without anyone re-sending it.
        if (inv && inv.shareId) {
          tx.set(db().doc(`publicShares/${inv.shareId}`), st.outcome === 'paid'
            ? { paid: true, payStatus: 'paid', paidAt: nowIso, amountPaid: st.invoicePatch.amountPaid, payMethod: 'card', updatedAt: Date.now() }
            : { amountPaid: st.invoicePatch.amountPaid, payStatus: 'partial', updatedAt: Date.now() }, { merge: true });
        }
      }
      result = st;
    });
    if (result.outcome === 'duplicate') return res.status(200).send('duplicate');

    // The link has collected its payment: switch it off (best effort).
    if (typeof obj.payment_link === 'string') {
      try { await stripe().deactivatePaymentLink(account, obj.payment_link); } catch (e) { logger.warn('stripeWebhook: could not deactivate link', { err: e.message }); }
    }
    const title = result.outcome === 'paid' ? `Invoice ${invoiceId} paid by card`
      : result.outcome === 'partial' ? `Part payment on invoice ${invoiceId}`
      : result.outcome === 'overpaid' ? `Invoice ${invoiceId} was already paid — refund needed`
      : `Card payment for an unknown invoice`;
    const body = `${money(paidDollars)}${result.outcome === 'partial' ? ` · ${money(result.owing)} still owing` : ''}${meta.clientName ? ' · ' + meta.clientName : ''}`;
    await sendPush(org, 'money', title, body, { kind: 'invoice', id: invoiceId });
    logger.info('stripeWebhook: settled', { org, invoiceId, outcome: result.outcome, paid: paidDollars });
    return res.status(200).send(result.outcome);
  } catch (e) {
    logger.error('stripeWebhook failed', { err: e.message });
    return res.status(500).send('error');   // Stripe retries
  }
});
