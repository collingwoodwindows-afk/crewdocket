// CrewDocket's own subscription — what a business pays CrewDocket.
//
//   billingStatus     callable (anyone on the team)  the plan, the price, whether billing is on
//   billingCheckout   callable (owner)                a Stripe Checkout page to subscribe
//   billingPortal     callable (owner)                Stripe's page to change card, see receipts, cancel
//   billingWebhook    POST from Stripe (platform events) keeps orgs/{o}.billing in step
//
// Off until BILLING_OPEN=true (functions/.env.<project>). While off, billingStatus
// answers { open: false } and the app shows nothing about plans. The price is
// BILLING_MONTHLY_CENTS in BILLING_CURRENCY, per business per month, every
// crew member included. The free trial is the one every business got at
// signup (orgs/{o}.trialEndsAt); subscribing mid-trial keeps the free days.
//
// Nothing is enforced by locking anyone out: an ended trial shows a banner
// and a way to subscribe. A business's data is never held hostage.
//
// Setup (one time, on the CrewDocket Stripe account):
//   1. STRIPE_SECRET_KEY is the same platform key card payments use.
//   2. Developers → Webhooks → Add endpoint, "Listen to: Events on your account":
//      https://us-central1-crewdocket.cloudfunctions.net/billingWebhook
//      events: checkout.session.completed, customer.subscription.created,
//      customer.subscription.updated, customer.subscription.deleted
//      firebase functions:secrets:set STRIPE_BILLING_WEBHOOK_SECRET  (whsec_…)
//   3. Settings → Billing → Customer portal: turn it on (cancel, update card).
//   4. BILLING_OPEN=true and deploy.

'use strict';

const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret, defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const S = require('./lib/stripe.js');
const B = require('./lib/billing.js');
const { createStripe } = require('./lib/stripe-rest.js');
const { requireMember } = require('./lib/http.js');

const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
const STRIPE_BILLING_WEBHOOK_SECRET = defineSecret('STRIPE_BILLING_WEBHOOK_SECRET');
const STRIPE_API_BASE = defineString('STRIPE_API_BASE', { default: 'https://api.stripe.com' });
const APP_ORIGIN = defineString('APP_ORIGIN', { default: 'https://app.crewdocket.com' });
const BILLING_OPEN = defineString('BILLING_OPEN', { default: 'false' });
const BILLING_MONTHLY_CENTS = defineString('BILLING_MONTHLY_CENTS', { default: '4900' });
const BILLING_CURRENCY = defineString('BILLING_CURRENCY', { default: 'cad' });

const db = () => admin.firestore();
const open = () => BILLING_OPEN.value() === 'true';
// CrewDocket's own team never pays for CrewDocket: a business owned by one of
// the platform admins (the same list /platform uses) is on the house.
const PLATFORM_ADMIN_UIDS = defineString('PLATFORM_ADMIN_UIDS', { default: '' });
const onTheHouse = (org) => !!org.ownerUid && String(PLATFORM_ADMIN_UIDS.value() || '').split(',').map((u) => u.trim()).includes(org.ownerUid);
const keyOk = () => /^(sk|rk)_(live|test)_/.test(String(STRIPE_SECRET_KEY.value() || '').trim());
const stripe = () => createStripe({ secretKey: String(STRIPE_SECRET_KEY.value() || '').trim(), apiBase: STRIPE_API_BASE.value() });
const back = () => `${String(APP_ORIGIN.value()).replace(/\/+$/, '')}/#/settings?s=set-plan`;
const currency = () => (/^[a-z]{3}$/.test(BILLING_CURRENCY.value()) ? BILLING_CURRENCY.value() : 'cad');

function ownerOnly(me) {
  if (!['owner', 'admin'].includes(me.role)) throw new HttpsError('permission-denied', 'Only the owner manages the CrewDocket plan.');
}

exports.billingStatus = onCall({ secrets: [STRIPE_SECRET_KEY] }, async (request) => {
  const me = requireMember(request);
  if (!open()) return { ok: true, open: false };
  const org = (await db().doc(`orgs/${me.org}`).get()).data() || {};
  const now = Date.now();
  return {
    ok: true, open: true, configured: keyOk(),
    priceCents: B.priceCents(BILLING_MONTHLY_CENTS.value()), currency: currency(),
    hasCustomer: !!(org.billing && org.billing.customerId),
    // Signed up after cards became required and hasn't added one yet: the
    // app shows "add a card to start your free trial" until they do.
    cardNeeded: org.cardRequired === true && !onTheHouse(org) && !(org.billing && org.billing.subscriptionId) && keyOk(),
    checkoutTrialEnd: B.checkoutTrialEnd(org, now),
    ...B.planState(onTheHouse(org) ? { ...org, billing: { ...(org.billing || {}), free: true } } : org, now)
  };
});

exports.billingCheckout = onCall({ secrets: [STRIPE_SECRET_KEY] }, async (request) => {
  const me = requireMember(request);
  ownerOnly(me);
  if (!open() || !keyOk()) throw new HttpsError('failed-precondition', 'not-configured', { reason: 'not-configured' });
  const ref = db().doc(`orgs/${me.org}`);
  const org = (await ref.get()).data() || {};
  const now = Date.now();
  const plan = B.planState(org, now);
  const trialEnd = B.checkoutTrialEnd(org, now);
  if (request.data?.requireTrial === true && !trialEnd) {
    throw new HttpsError('failed-precondition', 'trial-unavailable', { reason: 'trial-unavailable' });
  }
  if (plan.state === 'active' && !plan.cancelAtPeriodEnd) throw new HttpsError('already-exists', 'already-subscribed', { reason: 'already-subscribed' });
  const sp = stripe();
  try {
    let customer = org.billing && org.billing.customerId;
    if (!customer) {
      const c = await sp.createCustomer({ email: request.auth?.token?.email || '', name: org.name || '', org: me.org });
      customer = c.id;
      await ref.set({ billing: { customerId: customer } }, { merge: true });
    }
    const session = await sp.createCheckoutSession({
      mode: 'subscription',
      customer,
      client_reference_id: me.org,
      line_items: [{ quantity: 1, price_data: {
        currency: currency(), unit_amount: B.priceCents(BILLING_MONTHLY_CENTS.value()),
        recurring: { interval: 'month' },
        product_data: { name: 'CrewDocket', description: 'Jobs, quotes, invoices and crew — the whole team included.' }
      } }],
      subscription_data: { metadata: { org: me.org }, ...(trialEnd ? { trial_end: trialEnd } : {}) },
      metadata: { org: me.org },
      allow_promotion_codes: true,
      automatic_tax: { enabled: false },
      success_url: back() + '&billing=done',
      cancel_url: back() + '&billing=cancel'
    });
    logger.info('billingCheckout', { org: me.org, trialEnd });
    return { ok: true, url: session.url };
  } catch (e) {
    if (e instanceof HttpsError) throw e;
    logger.error('billingCheckout failed', { org: me.org, err: e.message, code: e.code });
    throw new HttpsError('unavailable', 'stripe-failed', { reason: e.code || 'stripe' });
  }
});

exports.billingPortal = onCall({ secrets: [STRIPE_SECRET_KEY] }, async (request) => {
  const me = requireMember(request);
  ownerOnly(me);
  if (!open() || !keyOk()) throw new HttpsError('failed-precondition', 'not-configured', { reason: 'not-configured' });
  const org = (await db().doc(`orgs/${me.org}`).get()).data() || {};
  const customer = org.billing && org.billing.customerId;
  if (!customer) throw new HttpsError('failed-precondition', 'no-customer', { reason: 'no-customer' });
  try {
    const s = await stripe().createPortalSession({ customer, returnUrl: back() });
    return { ok: true, url: s.url };
  } catch (e) {
    logger.error('billingPortal failed', { org: me.org, err: e.message, code: e.code });
    throw new HttpsError('unavailable', 'stripe-failed', { reason: e.code || 'stripe' });
  }
});

exports.billingWebhook = onRequest({ secrets: [STRIPE_SECRET_KEY, STRIPE_BILLING_WEBHOOK_SECRET, ...require('./push-fns.js').PUSH_SECRETS], invoker: 'public' }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('POST only');
  const secret = String(STRIPE_BILLING_WEBHOOK_SECRET.value() || '').trim();
  if (!/^whsec_/.test(secret)) return res.status(503).send('not configured');
  if (!S.verifySignature(req.rawBody, req.get('stripe-signature') || '', secret)) {
    logger.warn('billingWebhook: bad signature');
    return res.status(400).send('bad signature');
  }
  let event;
  try { event = JSON.parse(Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody)); }
  catch (_) { return res.status(400).send('bad body'); }
  if (event.account) return res.status(200).send('connected-account event: not billing');

  const obj = (event.data && event.data.object) || {};
  try {
    let sub = null;
    if (event.type === 'checkout.session.completed') {
      if (obj.mode !== 'subscription' || !obj.subscription) return res.status(200).send('ignored');
      sub = await stripe().getSubscription(typeof obj.subscription === 'string' ? obj.subscription : obj.subscription.id);
    } else if (/^customer\.subscription\.(created|updated|deleted)$/.test(event.type)) {
      sub = obj;
    } else {
      return res.status(200).send('ignored');
    }
    const org = B.orgOf(sub) || B.orgOf(obj);
    if (!org) { logger.warn('billingWebhook: no org on subscription', { sub: sub && sub.id }); return res.status(200).send('no org'); }
    const ref = db().doc(`orgs/${org}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(200).send('unknown org');
    const fields = B.fromSubscription(sub);
    // The customer on file must be the one paying: metadata alone isn't proof.
    const onFile = snap.get('billing.customerId');
    if (onFile && fields.customerId && onFile !== fields.customerId) {
      logger.warn('billingWebhook: customer mismatch', { org });
      return res.status(200).send('customer mismatch');
    }
    const before = snap.get('billing') || {};
    await ref.set({ billing: { ...fields, updatedAt: new Date().toISOString() } }, { merge: true });
    logger.info('billingWebhook', { org, type: event.type, status: fields.status });
    // Tell the CrewDocket team (Sam's phone) when money moves. Best effort.
    const news = B.billingAlert(before, fields, snap.get('name'));
    if (news) await require('./admin-alert.js').alertPlatformAdmins('lead', news.title, news.body);
    return res.status(200).send(fields.status || 'ok');
  } catch (e) {
    logger.error('billingWebhook failed', { err: e.message });
    return res.status(500).send('error');
  }
});
