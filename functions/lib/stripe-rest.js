// A small Stripe REST client: exactly the calls CrewDocket makes, over fetch.
//
// Same reasoning as twilio-rest.js: every call is one form POST or one GET,
// and a client whose base URL is a parameter can be pointed at a fake Stripe
// on the emulators (app/scripts/tools/fake-stripe.mjs), so connect → card
// link → paid is tested end to end without a Stripe account or a real card.
//
// The PLATFORM secret key authenticates everything. A call made on behalf of
// a business's connected account carries its id in the Stripe-Account header
// (a "direct charge": the money and the customer's receipt are the business's).

'use strict';

const { formEncode } = require('./stripe.js');

class StripeError extends Error {
  constructor(message, { status = null, code = null, type = null } = {}) {
    super(message);
    this.name = 'StripeError';
    this.status = status;
    this.code = code;
    this.type = type;
  }
}

/**
 * @param {{ secretKey: string, apiBase?: string, fetchImpl?: Function }} cfg
 */
function createStripe({ secretKey, apiBase = 'https://api.stripe.com', fetchImpl = globalThis.fetch }) {
  if (!secretKey || /^placeholder/i.test(secretKey)) throw new StripeError('Stripe is not configured.', { status: 503, code: 'not-configured' });
  const base = String(apiBase).replace(/\/+$/, '');

  async function call(method, path, params, { account = null, idempotencyKey = null } = {}) {
    const headers = { Authorization: 'Bearer ' + secretKey, Accept: 'application/json' };
    if (account) headers['Stripe-Account'] = account;
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let url = `${base}/v1${path}`;
    const init = { method, headers };
    const q = params ? formEncode(params) : '';
    if (method === 'GET') { if (q) url += '?' + q; }
    else { headers['Content-Type'] = 'application/x-www-form-urlencoded'; init.body = q; }
    const res = await fetchImpl(url, init);
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const err = (json && json.error) || {};
      throw new StripeError(err.message || `Stripe answered ${res.status}`, { status: res.status, code: err.code || null, type: err.type || null });
    }
    return json;
  }

  return {
    /** A new Express account for a business (Canada by default). */
    // Stripe owns the risk on these accounts (losses: stripe) and charges the
    // business its own processing fees (fees: account), with the Express
    // dashboard for payouts. CrewDocket's cut rides as an application fee. A
    // bad charge on a business's account is never CrewDocket's to cover.
    createAccount: ({ email, businessName, country = 'CA', org }) => call('POST', '/accounts', {
      controller: {
        losses: { payments: 'stripe' },
        fees: { payer: 'account' },
        stripe_dashboard: { type: 'express' },
        requirement_collection: 'stripe'
      },
      country,
      ...(email ? { email } : {}),
      business_profile: { ...(businessName ? { name: businessName } : {}), product_description: 'Outdoor service work (CrewDocket)' },
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      metadata: { org }
    }, { idempotencyKey: 'acct-' + org }),
    /** The Stripe-hosted onboarding page for that account. */
    accountLink: (account, { returnUrl, refreshUrl }) => call('POST', '/account_links', {
      account, type: 'account_onboarding', return_url: returnUrl, refresh_url: refreshUrl
    }),
    getAccount: (account) => call('GET', `/accounts/${encodeURIComponent(account)}`),
    /** A one-time sign-in to the business's Express dashboard. */
    loginLink: (account) => call('POST', `/accounts/${encodeURIComponent(account)}/login_links`, {}),
    createPrice: (account, { cents, name, currency = 'cad' }) => call('POST', '/prices', {
      currency, unit_amount: cents, product_data: { name: String(name).slice(0, 250) }
    }, { account }),
    createPaymentLink: (account, params, idempotencyKey) => call('POST', '/payment_links', params, { account, idempotencyKey }),
    deactivatePaymentLink: (account, id) => call('POST', `/payment_links/${encodeURIComponent(id)}`, { active: false }, { account }),

    // ── CrewDocket's own subscription (the platform account, no Stripe-Account) ──
    createCustomer: ({ email, name, org }) => call('POST', '/customers', {
      ...(email ? { email } : {}), ...(name ? { name } : {}), metadata: { org }
    }, { idempotencyKey: 'cust-' + org }),
    createCheckoutSession: (params) => call('POST', '/checkout/sessions', params),
    createPortalSession: ({ customer, returnUrl }) => call('POST', '/billing_portal/sessions', { customer, return_url: returnUrl }),
    getSubscription: (id) => call('GET', `/subscriptions/${encodeURIComponent(id)}`)
  };
}

module.exports = { createStripe, StripeError };
