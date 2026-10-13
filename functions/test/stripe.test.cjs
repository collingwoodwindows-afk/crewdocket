// Card payments: encoding, signatures, the platform fee, and what a settled
// checkout does to an invoice.
//
//   node functions/test/stripe.test.cjs

'use strict';
const S = require('../lib/stripe.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// ── Encoding ─────────────────────────────────────────────────────────────
eq(S.formEncode({ type: 'express', capabilities: { card_payments: { requested: true } }, metadata: { org: 'a b' } }),
  'type=express&capabilities%5Bcard_payments%5D%5Brequested%5D=true&metadata%5Borg%5D=a%20b', 'nested objects');
eq(S.formEncode({ line_items: [{ price: 'price_1', quantity: 1 }] }), 'line_items%5B0%5D%5Bprice%5D=price_1&line_items%5B0%5D%5Bquantity%5D=1', 'arrays of objects');
eq(S.formEncode({ a: null, b: undefined, c: 0 }), 'c=0', 'nothing for null or undefined; zero kept');

// ── Signatures ───────────────────────────────────────────────────────────
const secret = 'whsec_test_123';
const body = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });
const NOW = 1_800_000_000_000;
const header = S.signPayload(body, secret, NOW / 1000);
ok(S.verifySignature(body, header, secret, { now: NOW }), 'a correctly signed delivery passes');
ok(S.verifySignature(Buffer.from(body), header, secret, { now: NOW }), '…as a raw buffer too');
ok(!S.verifySignature(body + ' ', header, secret, { now: NOW }), 'a changed body fails');
ok(!S.verifySignature(body, header, 'whsec_other', { now: NOW }), 'the wrong secret fails');
ok(!S.verifySignature(body, header, secret, { now: NOW + 600e3 }), 'a replay ten minutes later fails');
ok(!S.verifySignature(body, '', secret, { now: NOW }) && !S.verifySignature(body, 't=1', secret, { now: NOW }) && !S.verifySignature(body, header, '', { now: NOW }), 'missing pieces fail');
ok(S.verifySignature(body, header.replace('v1=', 'v1=deadbeef,v1='), secret, { now: NOW }), 'one good signature among several passes (secret rotation)');

// ── Fee and amounts ──────────────────────────────────────────────────────
eq(S.platformFeeCents(10000, { pct: 1 }), 100, '1% of $100 is $1');
eq(S.platformFeeCents(6215, { pct: 1 }), 62, 'rounded to the cent');
eq(S.platformFeeCents(10000, { pct: 0.5, fixedCents: 25 }), 75, 'a percentage plus a fixed part');
eq(S.platformFeeCents(100, { pct: 1, fixedCents: 500 }), 100, 'never more than the charge');
eq(S.platformFeeCents(10000, { pct: -5 }), 0, 'a negative rate is no fee');
eq([S.chargeCents(62.15), S.chargeCents(0.5), S.chargeCents(60000), S.chargeCents('x')], [6215, null, null, null], 'charges from $1 to $50,000');

// ── Settlement ───────────────────────────────────────────────────────────
const nowIso = '2026-10-08T20:00:00Z';
const session = { id: 'cs_test_abc123', payment_intent: 'pi_1', payment_link: 'plink_1', metadata: { invoiceId: '1002' } };
const inv = { num: 1002, grand: 62.15, paid: false };
const full = S.settlement({ inv, paidDollars: 62.15, session, nowIso });
eq([full.outcome, full.invoicePatch.paid, full.invoicePatch.payMethod, full.invoicePatch.amountPaid, full.invoicePatch.stripeLinkActive], ['paid', true, 'card', 62.15, false], 'paid in full');
eq([full.payment.amount, full.payment.method, full.payment.paymentIntent, full.payment.invoiceId], [62.15, 'card', 'pi_1', 1002], 'with a payment row that can be matched to a refund later');
const part = S.settlement({ inv, paidDollars: 30, session, nowIso });
eq([part.outcome, part.invoicePatch.paid, part.invoicePatch.payStatus, part.invoicePatch.amountPaid, part.owing], ['partial', undefined, 'partial', 30, 32.15], 'part paid: stays open, says what is still owed');
const rest = S.settlement({ inv: { ...inv, amountPaid: 30 }, paidDollars: 32.15, session, nowIso });
eq([rest.outcome, rest.invoicePatch.amountPaid], ['paid', 62.15], 'the rest arriving settles it');
const over = S.settlement({ inv: { ...inv, paid: true, paidAt: '2026-10-01' }, paidDollars: 62.15, session, nowIso });
eq([over.outcome, over.invoicePatch, over.payment.overpayment, over.payment.needsRefund], ['overpaid', null, true, true], 'already paid: the invoice is untouched, the money is flagged to refund');
eq(S.settlement({ inv: null, paidDollars: 10, session, nowIso }).outcome, 'unmatched', 'no such invoice: recorded, unmatched');
eq(S.settlement({ inv: { num: 1, total: 100 }, paidDollars: 99.97, session, nowIso }).outcome, 'paid', 'a few cents of rounding still settles');

// ── Account state ────────────────────────────────────────────────────────
eq(S.accountState({ charges_enabled: true, payouts_enabled: true, details_submitted: true }).status, 'ready', 'ready to take cards');
eq(S.accountState({ details_submitted: true, requirements: { currently_due: ['x'] } }), { chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: true, needsInfo: true, status: 'review' }, 'submitted, Stripe still checking');
eq(S.accountState(null).status, 'setup', 'nothing yet');

console.log(`stripe: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
