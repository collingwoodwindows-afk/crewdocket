// Card payments (Stripe Connect) — the pure half, tested in node.
//
// Each business connects its OWN Stripe account (an Express account under
// CrewDocket's platform); a card link for an invoice is created on that
// account, so the money lands with the business, and CrewDocket's fee rides
// along as an application fee. stripe-fns.js does the I/O; this file decides:
// request encoding, webhook signatures, the fee, and what a settled checkout
// does to an invoice.

'use strict';

const crypto = require('crypto');

/** Stripe's form encoding: nested objects as a[b][c]=v, arrays as a[0][x]=v. */
function formEncode(obj, prefix = '') {
  const out = [];
  const add = (k, v) => out.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
  const walk = (val, key) => {
    if (val === undefined || val === null) return;
    if (Array.isArray(val)) { val.forEach((v, i) => walk(v, `${key}[${i}]`)); return; }
    if (typeof val === 'object') { for (const [k, v] of Object.entries(val)) walk(v, key ? `${key}[${k}]` : k); return; }
    add(key, typeof val === 'boolean' ? String(val) : String(val));
  };
  walk(obj, prefix);
  return out.join('&');
}

/**
 * Is this webhook really from Stripe? Header "t=…,v1=…[,v1=…]"; v1 is
 * HMAC-SHA256(secret, `${t}.${rawBody}`). Rejects anything older than the
 * tolerance (a replayed delivery).
 */
function verifySignature(rawBody, header, secret, { toleranceSec = 300, now = Date.now() } = {}) {
  if (!secret || !header) return false;
  const parts = String(header).split(',').map((s) => s.trim().split('='));
  const t = Number((parts.find(([k]) => k === 't') || [])[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v).filter(Boolean);
  if (!Number.isFinite(t) || !sigs.length) return false;
  if (Math.abs(now / 1000 - t) > toleranceSec) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  const want = Buffer.from(expected, 'hex');
  return sigs.some((s) => {
    const got = Buffer.from(String(s), 'hex');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  });
}

/** A header a test (or the fake Stripe) can sign a payload with. */
function signPayload(rawBody, secret, t = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${sig}`;
}

/** CrewDocket's fee on a charge, in cents: a percentage (and optional fixed part), never more than the charge. */
function platformFeeCents(cents, { pct = 1, fixedCents = 0 } = {}) {
  const c = Math.max(0, Math.round(Number(cents) || 0));
  const p = Number(pct);
  const fee = Math.round(c * (Number.isFinite(p) && p > 0 ? p : 0) / 100) + Math.max(0, Math.round(Number(fixedCents) || 0));
  return Math.min(fee, c);
}

/** What a card link may charge: $1 to $50,000. Returns cents or null. */
function chargeCents(amount) {
  const cents = Math.round(Number(amount) * 100);
  return Number.isFinite(cents) && cents >= 100 && cents <= 5000000 ? cents : null;
}

/** What the invoice is for, in dollars (its stamped grand, else its total). */
function invoiceDue(inv) {
  const g = Number(inv && inv.grand);
  if (Number.isFinite(g) && g > 0) return Math.round(g * 100) / 100;
  const t = Number(inv && inv.total);
  return Number.isFinite(t) && t > 0 ? Math.round(t * 100) / 100 : 0;
}

/**
 * What a settled card checkout does to its invoice.
 *   - pays it in full → paid, paidAt, payMethod card, amountPaid, link spent
 *   - pays part of it → amountPaid moves, the invoice stays open
 *   - lands on one already paid → recorded as an overpayment to refund; the
 *     invoice is not touched (its real paidAt is kept)
 * @returns {{ outcome: 'paid'|'partial'|'overpaid'|'unmatched', invoicePatch: object|null, payment: object, owing: number }}
 */
function settlement({ inv, paidDollars, session, nowIso }) {
  const paid = Math.round((Number(paidDollars) || 0) * 100) / 100;
  const payment = {
    id: 'stripe-' + String(session.id || '').slice(-24),
    invoiceId: inv ? (inv.num ?? inv.id) : (session.metadata && session.metadata.invoiceId) || null,
    amount: paid,
    method: 'card',
    processor: 'stripe',
    sessionId: session.id || null,
    paymentIntent: typeof session.payment_intent === 'string' ? session.payment_intent : (session.payment_intent && session.payment_intent.id) || null,
    paymentLinkId: typeof session.payment_link === 'string' ? session.payment_link : null,
    date: nowIso,
    _createdBy: 'stripe-webhook'
  };
  if (!inv) return { outcome: 'unmatched', invoicePatch: null, payment, owing: 0 };
  const alreadyPaid = inv.paid === true || String(inv.payStatus || '').toLowerCase() === 'paid';
  if (alreadyPaid) return { outcome: 'overpaid', invoicePatch: null, payment: { ...payment, overpayment: true, needsRefund: true }, owing: 0 };
  const due = invoiceDue(inv);
  const received = Math.round(((Number(inv.amountPaid) || 0) + paid) * 100) / 100;
  const settles = due <= 0 || received >= due - 0.05;
  const base = { amountPaid: received, stripeLinkActive: false, stripeLinkSessionId: session.id || null, lastEditedAt: nowIso, lastEditedBy: 'stripe-webhook' };
  if (settles) {
    return {
      outcome: 'paid',
      invoicePatch: { ...base, paid: true, paidAt: nowIso, payStatus: 'paid', payMethod: 'card', stripeLinkSettledAt: nowIso },
      payment,
      owing: 0
    };
  }
  return {
    outcome: 'partial',
    invoicePatch: { ...base, payStatus: 'partial', lastPartialAt: nowIso },
    payment,
    owing: Math.max(0, Math.round((due - received) * 100) / 100)
  };
}

/** What a connected account's state means for the business. */
function accountState(acct) {
  const a = acct && typeof acct === 'object' ? acct : {};
  const due = (a.requirements && Array.isArray(a.requirements.currently_due)) ? a.requirements.currently_due.length : 0;
  return {
    chargesEnabled: a.charges_enabled === true,
    payoutsEnabled: a.payouts_enabled === true,
    detailsSubmitted: a.details_submitted === true,
    needsInfo: due > 0,
    status: a.charges_enabled === true ? 'ready' : a.details_submitted === true ? 'review' : 'setup'
  };
}

module.exports = { formEncode, verifySignature, signPayload, platformFeeCents, chargeCents, invoiceDue, settlement, accountState };
