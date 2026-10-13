// A fake Stripe for the emulators: just the calls CrewDocket makes.
//
//   node app/scripts/tools/fake-stripe.mjs        run it on :8766
//   import { startFakeStripe } from './tools/fake-stripe.mjs'   (the payments e2e)
//
// The functions reach it through functions/.env.demo-crewdocket
// (STRIPE_API_BASE). It checks the platform key from functions/.secret.local,
// makes Express accounts (which become ready when "onboarding" is visited),
// prices, payment links, and — on POST /_simulate/pay — completes a checkout on
// a link and delivers the signed Connect webhook the way Stripe does. Nothing
// leaves this machine.

import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const S = createRequire(import.meta.url)('../../../functions/lib/stripe.js');

export const FAKE_KEY = 'sk_test_e2e_fake_platform_key_000000';
export const FAKE_WHSEC = 'whsec_e2e_fake_webhook_secret_000000';
const WEBHOOK = 'http://127.0.0.1:5001/demo-crewdocket/us-central1/stripeWebhook';

function parseForm(body) {
  const out = {};
  for (const [k, v] of new URLSearchParams(body)) {
    const path = k.replace(/\]/g, '').split('[');
    let o = out;
    path.forEach((p, i) => {
      if (i === path.length - 1) o[p] = v;
      else o = (o[p] ||= /^\d+$/.test(path[i + 1]) ? [] : {});
    });
  }
  return out;
}

export function startFakeStripe({ port = 8766, log = false } = {}) {
  const state = { accounts: {}, prices: {}, links: {}, sessions: [], calls: [] };
  // Unique across runs, like Stripe's: a fresh fake must not reissue an id
  // an earlier run already recorded (the webhook would rightly call it a repeat).
  let n = 0;
  const run = Date.now().toString(36);
  const id = (p) => `${p}_e2e${run}${(++n).toString().padStart(4, '0')}`;

  async function deliver(event) {
    const raw = JSON.stringify(event);
    try {
      const r = await fetch(WEBHOOK, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': S.signPayload(raw, FAKE_WHSEC) }, body: raw });
      return { status: r.status, text: await r.text() };
    } catch (e) { return { status: 0, text: String(e) }; }
  }

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const url = new URL(req.url, 'http://x');
      const send = (code, json) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
      const p = parseForm(body);
      const acct = req.headers['stripe-account'] || null;
      state.calls.push({ method: req.method, path: url.pathname, account: acct, params: p });
      if (log) console.log(req.method, url.pathname, acct || '', body.slice(0, 120));

      // Test-only: "visit onboarding" — the account becomes able to charge.
      if (url.pathname.startsWith('/onboard/')) {
        const a = state.accounts[url.pathname.split('/')[2]];
        if (a) Object.assign(a, { charges_enabled: true, payouts_enabled: true, details_submitted: true, requirements: { currently_due: [] } });
        // Like Stripe: back to the business's app when onboarding is done.
        const back = url.searchParams.get('back');
        if (a && back) { res.writeHead(302, { Location: back }); return res.end(); }
        return send(200, { ok: !!a });
      }
      // Test-only: a customer pays on a link.
      if (url.pathname === '/_simulate/pay') {
        const q = JSON.parse(body || '{}');
        const link = state.links[q.link];
        if (!link) return send(404, { error: 'no link' });
        if (link.active === false) return send(409, { error: 'link inactive' });
        const session = {
          id: id('cs_test'), object: 'checkout.session', payment_status: q.status || 'paid', amount_total: q.amount ?? link._cents,
          payment_intent: id('pi'), payment_link: link.id, metadata: q.metadata || link.metadata
        };
        state.sessions.push(session);
        const delivered = await deliver({ id: id('evt'), type: q.type || 'checkout.session.completed', account: q.account || link._account, data: { object: session } });
        if (q.repeat) delivered.repeat = await deliver({ id: id('evt'), type: 'checkout.session.completed', account: q.account || link._account, data: { object: session } });
        return send(200, { session, delivered });
      }

      if (req.headers.authorization !== 'Bearer ' + FAKE_KEY) return send(401, { error: { message: 'Invalid API Key', type: 'invalid_request_error' } });
      const parts = url.pathname.replace(/^\/v1\//, '').split('/');
      if (req.method === 'POST' && url.pathname === '/v1/accounts') {
        const a = { id: id('acct'), type: p.type, country: p.country, email: p.email || null, metadata: p.metadata || {}, charges_enabled: false, payouts_enabled: false, details_submitted: false, requirements: { currently_due: ['external_account'] } };
        state.accounts[a.id] = a;
        return send(200, a);
      }
      if (req.method === 'GET' && parts[0] === 'accounts' && parts[1]) {
        const a = state.accounts[parts[1]];
        return a ? send(200, a) : send(404, { error: { message: 'No such account', code: 'resource_missing' } });
      }
      if (req.method === 'POST' && parts[0] === 'accounts' && parts[2] === 'login_links') return send(200, { url: `http://127.0.0.1:${port}/express/${parts[1]}` });
      if (req.method === 'POST' && url.pathname === '/v1/account_links') return send(200, { url: `http://127.0.0.1:${port}/onboard/${p.account}?back=${encodeURIComponent(p.return_url || '')}`, return_url: p.return_url });
      if (req.method === 'POST' && url.pathname === '/v1/prices') {
        if (!acct || !state.accounts[acct]) return send(400, { error: { message: 'Stripe-Account required' } });
        const pr = { id: id('price'), unit_amount: Number(p.unit_amount), currency: p.currency, product_data: p.product_data, _account: acct };
        state.prices[pr.id] = pr;
        return send(200, pr);
      }
      if (req.method === 'POST' && url.pathname === '/v1/payment_links') {
        const pr = state.prices[p.line_items?.[0]?.price];
        if (!pr || pr._account !== acct) return send(400, { error: { message: 'No such price on this account' } });
        const l = { id: id('plink'), url: `https://buy.stripe.test/${n}`, active: true, metadata: p.metadata || {}, application_fee_amount: Number(p.application_fee_amount), _cents: pr.unit_amount, _account: acct, restrictions: p.restrictions };
        state.links[l.id] = l;
        return send(200, l);
      }
      if (req.method === 'POST' && parts[0] === 'payment_links' && parts[1]) {
        const l = state.links[parts[1]];
        if (!l || l._account !== acct) return send(404, { error: { message: 'No such link' } });
        if (p.active === 'false') l.active = false;
        return send(200, l);
      }
      return send(404, { error: { message: 'not faked: ' + req.method + ' ' + url.pathname } });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ state, close: () => server.close() })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startFakeStripe({ log: true }).then(() => console.log('fake Stripe on :8766'));
}
