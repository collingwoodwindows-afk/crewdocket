// Card payments end to end on the emulators, against the fake Stripe.
//
//   node app/scripts/payments.e2e.mjs      (emulators running; fake Stripe is started here)
//
// Connect → onboard → card link → paid (once, even when Stripe delivers
// twice) → the invoice, its payment row and the customer's page all say so.
// And the refusals: a spoofed account, a bad signature, a pending bank debit,
// a business that hasn't connected.

import { createRequire } from 'node:module';
import { startFakeStripe, FAKE_WHSEC } from './tools/fake-stripe.mjs';

const require = createRequire(import.meta.url);
const owners = require('../../.emulator-local/local-owners.json');
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FN = 'http://127.0.0.1:5001/demo-crewdocket/us-central1';
const FS = 'http://127.0.0.1:8080/v1/projects/demo-crewdocket/databases/(default)/documents';
const ADMIN = { authorization: 'Bearer owner', 'content-type': 'application/json' };

let pass = 0, fail = 0;
const ok = (c, n, d = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (d ? ' — ' + d : '')); } };

async function signIn(o) {
  const r = await fetch(`${AUTH}/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: o.email, password: o.password, returnSecureToken: true }) });
  const j = await r.json();
  return { token: j.idToken, org: JSON.parse(Buffer.from(j.idToken.split('.')[1], 'base64url').toString()).org };
}
async function callable(token, name, data) {
  const r = await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ data }) });
  const j = await r.json();
  return j.result !== undefined ? j.result : { error: j.error && j.error.message, status: j.error && j.error.status };
}
const val = (f) => f == null ? undefined : ('stringValue' in f ? f.stringValue : 'integerValue' in f ? Number(f.integerValue) : 'doubleValue' in f ? f.doubleValue : 'booleanValue' in f ? f.booleanValue : 'mapValue' in f ? Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, val(x)])) : undefined);
async function get(path) {
  const r = await fetch(`${FS}/${path}`, { headers: ADMIN });
  if (!r.ok) return null;
  const j = await r.json();
  return Object.fromEntries(Object.entries(j.fields || {}).map(([k, f]) => [k, val(f)]));
}
async function setInvoice(org, num, fields) {
  const mask = Object.keys(fields).map((k) => 'updateMask.fieldPaths=' + k).join('&');
  const enc = (v) => typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { doubleValue: v } : v === null ? { nullValue: null } : { stringValue: String(v) };
  await fetch(`${FS}/orgs/${org}/invoices/${num}?${mask}`, { method: 'PATCH', headers: ADMIN, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, enc(v)])) }) });
}

const fake = await startFakeStripe({ port: 8766 });
try {
  const me = await signIn(owners[1]);
  const org = me.org;
  console.log('payments e2e');
  // Each run starts unconnected: the fake Stripe forgets everything between runs.
  await fetch(`${FS}/stripeAccounts/${org}`, { method: 'DELETE', headers: ADMIN });

  const st0 = await callable(me.token, 'stripeConnect', { action: 'status' });
  ok(st0.configured === true, 'the platform key is configured', JSON.stringify(st0));
  ok(typeof st0.feePct === 'number', 'the fee is stated');

  const start = await callable(me.token, 'stripeConnect', { action: 'start' });
  ok(typeof start.url === 'string' && start.url.includes('/onboard/acct_'), 'start: a Stripe onboarding link', JSON.stringify(start));
  const acctCall = fake.state.calls.find((c) => c.path === '/v1/accounts');
  ok(acctCall && acctCall.params.type === 'express' && acctCall.params.country === 'CA' && acctCall.params.metadata.org === org, 'an Express account in Canada, tagged with the business');
  const again = await callable(me.token, 'stripeConnect', { action: 'start' });
  ok(fake.state.calls.filter((c) => c.path === '/v1/accounts').length === 1 && again.url, 'starting again reuses the same account');

  const early = await callable(me.token, 'stripeConnect', { action: 'refresh' });
  ok(early.chargesEnabled === false && early.status === 'setup', 'before onboarding: not ready', JSON.stringify(early));
  const done = await fetch(start.url, { redirect: 'manual' });   // the owner finishes Stripe's onboarding
  ok(done.status === 302 && String(done.headers.get('location')).includes('#/settings?s=set-payments&stripe=return'), 'Stripe sends the owner back to Settings', String(done.headers.get('location')));
  const ready = await callable(me.token, 'stripeConnect', { action: 'refresh' });
  ok(ready.chargesEnabled === true && ready.status === 'ready', 'after onboarding: ready to take cards', JSON.stringify(ready));
  const shared = await get(`orgs/${org}/meta/shared`);
  ok(shared.settings.payments.card.enabled === true, 'the app is told (settings.payments.card)');

  // A clean unpaid invoice to charge.
  await setInvoice(org, 1002, { paid: false, payStatus: 'unpaid', grand: 62.15, amountPaid: 0, payMethod: '' });
  const linkRes = await fetch(`${FN}/stripeCreatePaymentLink`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + me.token, origin: 'http://localhost:5321' }, body: JSON.stringify({ invoiceId: 1002, amount: 62.15, label: 'Invoice #1002', clientName: 'Hal Whitmore' }) });
  const link = await linkRes.json();
  ok(link.ok && link.url && link.linkId, 'a card link for the invoice', JSON.stringify(link));
  const L = fake.state.links[link.linkId];
  ok(L._account && L._account.startsWith('acct_'), 'on the business\'s own account (a direct charge)');
  ok(L.application_fee_amount === 62, 'CrewDocket\'s 1% fee rides along', String(L.application_fee_amount));
  ok(L.metadata.org === org && L.metadata.invoiceId === '1002', 'tagged with the business and the invoice');
  ok(L.restrictions && L.restrictions.completed_sessions && L.restrictions.completed_sessions.limit === '1', 'one link, one payment');

  // Paid — and Stripe delivers the same event twice.
  const paid = await (await fetch('http://127.0.0.1:8766/_simulate/pay', { method: 'POST', body: JSON.stringify({ link: link.linkId, repeat: true }) })).json();
  ok(paid.delivered.status === 200 && paid.delivered.text === 'paid', 'the webhook settles it', JSON.stringify(paid.delivered));
  ok(paid.delivered.repeat && paid.delivered.repeat.text === 'duplicate', 'a second delivery of the same payment is ignored', JSON.stringify(paid.delivered.repeat));
  const inv = await get(`orgs/${org}/invoices/1002`);
  ok(inv.paid === true && inv.payStatus === 'paid' && inv.payMethod === 'card' && inv.amountPaid === 62.15, 'the invoice is paid by card', JSON.stringify({ paid: inv.paid, payStatus: inv.payStatus, payMethod: inv.payMethod, amountPaid: inv.amountPaid }));
  const pay = await get(`orgs/${org}/payments/stripe-${paid.session.id.slice(-24)}`);
  ok(pay && pay.amount === 62.15 && pay.method === 'card', 'one payment row');
  if (inv.shareId) {
    const share = await get(`publicShares/${inv.shareId}`);
    ok(share.paid === true && share.payMethod === 'card', "the customer's page says paid");
  }
  ok(fake.state.links[link.linkId].active === false, 'the spent link is switched off');

  // A spoof: the right org in the metadata, the wrong account sending it.
  await setInvoice(org, 1003, { paid: false, payStatus: 'unpaid', grand: 62.15, amountPaid: 0 });
  const l2 = await (await fetch(`${FN}/stripeCreatePaymentLink`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + me.token }, body: JSON.stringify({ invoiceId: 1003, amount: 62.15 }) })).json();
  const spoof = await (await fetch('http://127.0.0.1:8766/_simulate/pay', { method: 'POST', body: JSON.stringify({ link: l2.linkId, account: 'acct_someone_else' }) })).json();
  ok(spoof.delivered.text === 'not ours' && (await get(`orgs/${org}/invoices/1003`)).paid === false, "a payment from another business's Stripe account changes nothing");

  // A bank debit that hasn't cleared: nothing recorded.
  const pending = await (await fetch('http://127.0.0.1:8766/_simulate/pay', { method: 'POST', body: JSON.stringify({ link: l2.linkId, status: 'unpaid' }) })).json();
  ok(pending.delivered.text === 'pending' && (await get(`orgs/${org}/invoices/1003`)).paid === false, 'a pending bank payment marks nothing paid');

  // Part of it by card.
  const part = await (await fetch('http://127.0.0.1:8766/_simulate/pay', { method: 'POST', body: JSON.stringify({ link: l2.linkId, amount: 3000 }) })).json();
  const inv3 = await get(`orgs/${org}/invoices/1003`);
  ok(part.delivered.text === 'partial' && inv3.paid === false && inv3.amountPaid === 30 && inv3.payStatus === 'partial', 'a part payment is recorded and the invoice stays open', JSON.stringify(part.delivered));

  // Forged and unsigned deliveries.
  const forged = await fetch(`${FN}/stripeWebhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=1,v1=00' }, body: '{}' });
  ok(forged.status === 400, 'a forged webhook is refused', String(forged.status));

  // A business that never connected.
  const other = await signIn(owners[0]);
  const no = await fetch(`${FN}/stripeCreatePaymentLink`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + other.token }, body: JSON.stringify({ invoiceId: 1001, amount: 10 }) });
  ok(no.status === 409, 'a business that has not connected gets no card link', String(no.status));
  const unauth = await fetch(`${FN}/stripeCreatePaymentLink`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invoiceId: 1001, amount: 10 }) });
  ok(unauth.status === 401, 'signed out: refused');

  // Put the test invoices back the way the walk-throughs expect.
  await setInvoice(org, 1002, { paid: false, payStatus: 'unpaid', amountPaid: 0, payMethod: '' });
  await setInvoice(org, 1003, { paid: false, payStatus: 'unpaid', amountPaid: 0 });
  await fetch(`${FS}/stripeAccounts/${org}`, { method: 'DELETE', headers: ADMIN });
  await fetch(`${FS}/orgs/${org}/meta/shared?updateMask.fieldPaths=settings.payments`, { method: 'PATCH', headers: ADMIN, body: JSON.stringify({ fields: {} }) });
} finally {
  fake.close();
}
console.log(`\npayments e2e: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
void FAKE_WHSEC;
