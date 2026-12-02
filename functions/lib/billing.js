// CrewDocket's own subscription: what a business's plan is right now, and
// what a Stripe subscription event means for it. Pure: no network, no clock
// except the one passed in. Used by billing-fns.js and tested by
// test/billing.test.cjs.

'use strict';

const DAY = 86400e3;

// Stripe subscription statuses → the plan states the app shows.
const STRIPE_TO_STATE = Object.freeze({
  trialing: 'trial', active: 'active', past_due: 'past_due', unpaid: 'past_due',
  incomplete: 'past_due', incomplete_expired: 'expired', canceled: 'expired', paused: 'expired'
});

/** Whole dollars and cents, from a setting that may be missing or junk. */
function priceCents(raw, fallback = 4900) {
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n >= 100 && n <= 100000 ? n : fallback;
}

/**
 * The plan a business is on now.
 *   org: the orgs/{o} document ({ createdAt, trialEndsAt, billing })
 * Returns { state, trialEndsAt, daysLeft, paidThrough, cancelAtPeriodEnd }
 *   state: 'trial' | 'active' | 'past_due' | 'expired' | 'free'
 * 'free' = a business marked free by the platform (billing.free === true).
 */
function planState(org, nowMs) {
  const o = org || {};
  const b = o.billing || {};
  const ms = (v) => { const t = Date.parse(v); return Number.isNaN(t) ? null : t; };
  if (b.free === true) return { state: 'free', trialEndsAt: null, daysLeft: null, paidThrough: null, cancelAtPeriodEnd: false };

  const periodEnd = ms(b.currentPeriodEnd);
  if (b.subscriptionId && b.status) {
    const state = STRIPE_TO_STATE[b.status] || 'expired';
    // A cancelled plan still runs to the end of what was paid for.
    if (b.status === 'canceled' && periodEnd && periodEnd > nowMs) {
      return { state: 'active', trialEndsAt: null, daysLeft: Math.ceil((periodEnd - nowMs) / DAY), paidThrough: new Date(periodEnd).toISOString(), cancelAtPeriodEnd: true };
    }
    const trialEnd = ms(b.trialEnd);
    return {
      state,
      trialEndsAt: state === 'trial' && trialEnd ? new Date(trialEnd).toISOString() : null,
      daysLeft: state === 'trial' && trialEnd ? Math.max(0, Math.ceil((trialEnd - nowMs) / DAY)) : null,
      paidThrough: periodEnd ? new Date(periodEnd).toISOString() : null,
      cancelAtPeriodEnd: b.cancelAtPeriodEnd === true
    };
  }

  // No subscription yet: the free trial from signup.
  const end = ms(o.trialEndsAt) ?? ((ms(o.createdAt) ?? nowMs) + 30 * DAY);
  if (end > nowMs) {
    return { state: 'trial', trialEndsAt: new Date(end).toISOString(), daysLeft: Math.ceil((end - nowMs) / DAY), paidThrough: null, cancelAtPeriodEnd: false };
  }
  return { state: 'expired', trialEndsAt: new Date(end).toISOString(), daysLeft: 0, paidThrough: null, cancelAtPeriodEnd: false };
}

/**
 * The trial_end to give Stripe at checkout, so subscribing mid-trial keeps the
 * free days: the org's trial end, if it is at least two days away (Stripe
 * refuses one under 48 hours). Seconds since the epoch, or null.
 */
function checkoutTrialEnd(org, nowMs) {
  const p = planState({ ...(org || {}), billing: {} }, nowMs);
  if (p.state !== 'trial' || !p.trialEndsAt) return null;
  const end = Date.parse(p.trialEndsAt);
  return end - nowMs >= 2 * DAY + 3600e3 ? Math.floor(end / 1000) : null;
}

/** A Stripe subscription object → the billing fields stored on orgs/{o}. */
function fromSubscription(sub) {
  const s = sub || {};
  const iso = (sec) => (Number.isFinite(Number(sec)) && Number(sec) > 0 ? new Date(Number(sec) * 1000).toISOString() : null);
  const item = (s.items && Array.isArray(s.items.data) && s.items.data[0]) || {};
  return {
    subscriptionId: String(s.id || ''),
    customerId: typeof s.customer === 'string' ? s.customer : (s.customer && s.customer.id) || null,
    status: String(s.status || ''),
    trialEnd: iso(s.trial_end),
    currentPeriodEnd: iso(s.current_period_end ?? item.current_period_end),
    cancelAtPeriodEnd: s.cancel_at_period_end === true,
    priceCents: Number.isFinite(Number(item.price && item.price.unit_amount)) ? Number(item.price.unit_amount) : null
  };
}

/** The org id a billing event is about, from the metadata CrewDocket set. */
function orgOf(obj) {
  const m = (obj && obj.metadata) || {};
  const org = m.org || (obj && obj.client_reference_id) || null;
  return typeof org === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(org) ? org : null;
}

/**
 * The one-line news for the CrewDocket team when a business's billing moves:
 * a card added (trial started), a first payment, a cancel, a failed payment.
 * prev and next are the stored billing fields before and after this event.
 * Returns { title, body } or null when nothing worth a ping changed.
 */
function billingAlert(prev, next, businessName) {
  const p = prev || {}, n = next || {};
  const who = String(businessName || 'A business').slice(0, 60);
  const money = Number.isFinite(n.priceCents) && n.priceCents > 0 ? ` · $${(n.priceCents / 100).toFixed(2)}/mo` : '';
  if (n.status === p.status && n.cancelAtPeriodEnd === p.cancelAtPeriodEnd) return null;
  if (n.status === 'trialing' && p.status !== 'trialing') return { title: 'Card added: trial started', body: `${who} started their 30 days${money}` };
  if (n.status === 'active' && p.status !== 'active') return { title: 'New paying customer', body: `${who} is now paying${money}` };
  if (n.cancelAtPeriodEnd && !p.cancelAtPeriodEnd) return { title: 'Cancellation', body: `${who} cancelled; access runs to the end of the period` };
  if ((n.status === 'canceled' || n.status === 'incomplete_expired') && p.status !== n.status) return { title: 'Subscription ended', body: `${who} is no longer subscribed` };
  if ((n.status === 'past_due' || n.status === 'unpaid') && p.status !== n.status) return { title: 'Payment failed', body: `${who}'s card was declined` };
  return null;
}

module.exports = { planState, checkoutTrialEnd, fromSubscription, orgOf, priceCents, STRIPE_TO_STATE, billingAlert };
