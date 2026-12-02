// CrewDocket's own plan: trial, subscription states, checkout trial carry-over.
//
//   node functions/test/billing.test.cjs

'use strict';
const B = require('../lib/billing.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

const NOW = Date.parse('2026-12-01T12:00:00Z');
const DAY = 86400e3;
const iso = (ms) => new Date(ms).toISOString();

// ── Trial from signup ─────────────────────────────────────────────────────
let p = B.planState({ createdAt: iso(NOW - 5 * DAY), trialEndsAt: iso(NOW + 25 * DAY) }, NOW);
eq(p.state, 'trial', 'a new business is on its trial');
eq(p.daysLeft, 25, 'trial days left counted');
p = B.planState({ createdAt: iso(NOW - 40 * DAY), trialEndsAt: iso(NOW - 10 * DAY) }, NOW);
eq(p.state, 'expired', 'trial over with no plan → expired');
p = B.planState({ createdAt: iso(NOW - 10 * DAY) }, NOW);
eq([p.state, p.daysLeft], ['trial', 20], 'no trialEndsAt → 30 days from createdAt');
p = B.planState({}, NOW);
eq(p.state, 'trial', 'a record with nothing still gets a trial (fail open)');
p = B.planState({ trialEndsAt: 'garbage', createdAt: 'junk' }, NOW);
eq(p.state, 'trial', 'junk dates fail open');

// ── Free accounts ─────────────────────────────────────────────────────────
eq(B.planState({ billing: { free: true }, trialEndsAt: iso(NOW - DAY) }, NOW).state, 'free', 'free flag wins over an ended trial');

// ── Subscriptions ─────────────────────────────────────────────────────────
const sub = (status, extra = {}) => ({ billing: { subscriptionId: 'sub_1', status, currentPeriodEnd: iso(NOW + 20 * DAY), ...extra } });
eq(B.planState(sub('active'), NOW).state, 'active', 'active');
eq(B.planState(sub('past_due'), NOW).state, 'past_due', 'past due');
eq(B.planState(sub('unpaid'), NOW).state, 'past_due', 'unpaid → past due');
eq(B.planState(sub('trialing', { trialEnd: iso(NOW + 3 * DAY) }), NOW), { state: 'trial', trialEndsAt: iso(NOW + 3 * DAY), daysLeft: 3, paidThrough: iso(NOW + 20 * DAY), cancelAtPeriodEnd: false }, 'subscribed during trial');
p = B.planState(sub('canceled'), NOW);
eq([p.state, p.cancelAtPeriodEnd], ['active', true], 'cancelled still runs to the end of the paid period');
p = B.planState(sub('canceled', { currentPeriodEnd: iso(NOW - DAY) }), NOW);
eq(p.state, 'expired', 'cancelled and past the period → expired');
eq(B.planState(sub('weird_new_status'), NOW).state, 'expired', 'an unknown Stripe status is not treated as paid');

// ── Checkout trial carry-over ─────────────────────────────────────────────
eq(B.checkoutTrialEnd({ trialEndsAt: iso(NOW + 10 * DAY) }, NOW), Math.floor((NOW + 10 * DAY) / 1000), 'mid-trial checkout keeps the free days');
eq(B.checkoutTrialEnd({ trialEndsAt: iso(NOW + DAY) }, NOW), null, 'under 48h left: bill now (Stripe minimum)');
eq(B.checkoutTrialEnd({ trialEndsAt: iso(NOW - DAY) }, NOW), null, 'trial over: bill now');
eq(B.checkoutTrialEnd({ trialEndsAt: iso(NOW + 10 * DAY), billing: { subscriptionId: 'x', status: 'canceled' } }, NOW), Math.floor((NOW + 10 * DAY) / 1000), 'an old subscription does not cost the remaining trial');

// ── Stripe subscription → stored fields ───────────────────────────────────
eq(B.fromSubscription({ id: 'sub_9', customer: 'cus_1', status: 'active', trial_end: null, current_period_end: 1800000000, cancel_at_period_end: false, items: { data: [{ price: { unit_amount: 4900 } }] } }),
  { subscriptionId: 'sub_9', customerId: 'cus_1', status: 'active', trialEnd: null, currentPeriodEnd: iso(1800000000 * 1000), cancelAtPeriodEnd: false, priceCents: 4900 }, 'subscription fields');
eq(B.fromSubscription({ id: 's', customer: { id: 'cus_2' }, status: 'trialing', items: { data: [{ current_period_end: 1800000000, price: {} }] } }).currentPeriodEnd, iso(1800000000 * 1000), 'period end read from the item (newer API)');
eq(B.fromSubscription({ id: 's', customer: { id: 'cus_2' } }).customerId, 'cus_2', 'expanded customer');

// ── Org from metadata ─────────────────────────────────────────────────────
eq(B.orgOf({ metadata: { org: 'abc_123' } }), 'abc_123', 'org from metadata');
eq(B.orgOf({ client_reference_id: 'xyz' }), 'xyz', 'org from client reference');
eq(B.orgOf({ metadata: { org: '../evil' } }), null, 'a malformed org is refused');
eq(B.orgOf(null), null, 'nothing → null');

// ── Price setting ─────────────────────────────────────────────────────────
eq(B.priceCents('4900'), 4900, 'price from a string');
eq(B.priceCents('abc'), 4900, 'junk → default');
eq(B.priceCents('5'), 4900, 'under $1 → default');

// ── Team alerts when billing moves ────────────────────────────────────────
eq(B.billingAlert({}, { status: 'trialing', priceCents: 4900 }, 'Clear View').title, 'Card added: trial started', 'card added → trial alert');
eq(B.billingAlert({ status: 'trialing' }, { status: 'active', priceCents: 4900 }, 'Clear View').title, 'New paying customer', 'first payment → paying alert');
eq(B.billingAlert({ status: 'active' }, { status: 'active', cancelAtPeriodEnd: true }, 'X').title, 'Cancellation', 'cancel at period end → alert');
eq(B.billingAlert({ status: 'active' }, { status: 'past_due' }, 'X').title, 'Payment failed', 'past due → alert');
eq(B.billingAlert({ status: 'active' }, { status: 'active' }, 'X'), null, 'no change → no alert');
eq(B.billingAlert({ status: 'active' }, { status: 'active', priceCents: 4900 }, 'X'), null, 'a renewal at the same status is quiet');

if (fail) { console.error(failures.map((f) => '  ✗ ' + f).join('\n')); }
console.log(`billing: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
