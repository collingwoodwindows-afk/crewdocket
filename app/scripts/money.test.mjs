// Money math — the rules that decide what a customer is CHARGED and what a
// crew member is PAID. This is the end-to-end pin for the invoice/quote total
// ladder and the pay precedence chain.
//
// Companion suites:
//   discount.test.mjs   — the line-item discount rule in isolation
//   smartParse.test.mjs — the NL date/intent engine
//
// WHAT THIS SUITE EXISTS TO STOP
// ------------------------------
// Every money figure in the app is supposed to come from four pure functions:
//   subtotalOf()    lines           → pre-tax subtotal, net of discounts
//   invoiceTotals() subtotal        → { total, hst, grand }   [WRITE side]
//   invoiceDue()    invoice row     → what the customer owes  [READ side]
//   ownerRevenue()  job row         → what lands in the business
//   jobCut()        job row         → what the crew member is owed
// Historically each surface hand-rolled its own copy and they disagreed: a
// discounted invoice billed MORE than the quote the customer accepted, the
// drill and the share page printed different subtotals, and a contractor
// sub-job counted at full gross in one place and at the split in another.
// The library is now one implementation each. These tests fix the answers so
// a renderer can be checked against them instead of re-deriving them.
//
// Pure node, zero deps. Run: node v2/scripts/money.test.mjs
import {
  invoiceTotals, subtotalOf, subtotalBreakdown, invoiceDue, invoiceBalance,
  normalizeInvoiceItems, invoiceFallbackLine, lineAmountOf, HST_RATE,
  fmtWhen, recentPaymentFor
} from '../src/lib/format.js';
import {
  ownerRevenue, jobCut, cleanerPayBasis, pctForCleaner,
  contractorOwnerPctFor, salesCut, pctForSale,
  installPayResolvers, resetPayResolvers, payResolverStatus,
  isJobDone, isJobPaid, computeOwnerStats, isInvoicePaid, refundOwed, isCardLinkLive
} from '../src/lib/pay.js';
import {
  jobEconomics, jobMinutes, economicsTotals,
  rollupByService, rollupByClient, rollupByCrew,
  MAX_PLAUSIBLE_JOB_MINUTES
} from '../src/lib/jobcost.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let pass = 0, fail = 0;
const failures = [];

const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eqN(name, got, want) {
  ok(name, near(got, want), `want ${want}, got ${got}`);
}
function eqT(name, got, want) {
  const hit = near(got?.total, want.total) && near(got?.hst, want.hst) && near(got?.grand, want.grand);
  ok(name, hit, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function section(label) { lines.push(label); }
const lines = [];

// ═══════════════════════════════════════════════════════════════════════════
// 1 · invoiceTotals — THE tax rule, and the only thing that freezes history
// ═══════════════════════════════════════════════════════════════════════════
// The hst/grand it returns get STAMPED onto the document, which is what makes
// a 2026 invoice keep 2026's rate forever. Anything that recomputes tax on a
// read is re-taxing history.

section('invoiceTotals');
eqT('taxable $375 subtotal',        invoiceTotals(375),                { total: 375, hst: 48.75, grand: 423.75 });
eqT('tax-exempt keeps subtotal',    invoiceTotals(375, false),         { total: 375, hst: 0,     grand: 375 });
eqT('hst rounds to cents',          invoiceTotals(333.33),             { total: 333.33, hst: 43.33, grand: 376.66 });
eqT('grand rounds to cents',        invoiceTotals(1234.56),            { total: 1234.56, hst: 160.49, grand: 1395.05 });
eqT('explicit 5% rate honoured',    invoiceTotals(100, true, 0.05),    { total: 100, hst: 5, grand: 105 });
eqT('explicit 0% is a real rate',   invoiceTotals(100, true, 0),       { total: 100, hst: 0, grand: 100 });
eqT('junk rate falls back to 13%',  invoiceTotals(100, true, 'abc'),   { total: 100, hst: 13, grand: 113 });
eqT('null subtotal is $0',          invoiceTotals(null),               { total: 0, hst: 0, grand: 0 });
eqT('NaN subtotal is $0',           invoiceTotals(NaN),                { total: 0, hst: 0, grand: 0 });
// Float dust must never reach Firestore: the exempt branch rounds `grand` too.
eqN('exempt branch rounds grand',   invoiceTotals(0.1 + 0.2, false).grand, 0.3);
// The compiled default IS 13% — the settings layer must never silently move it.
eqN('HST_RATE is the compiled 13%', HST_RATE, 0.13);
// total + hst === grand, on every taxable document. This is the arithmetic the
// customer checks with their thumb; if it fails they phone Sam.
for (const sub of [0, 1, 19.99, 375, 960.5, 4251, 11074.37]) {
  const t = invoiceTotals(sub);
  ok(`ladder adds up @ ${sub}`, near(Math.round((t.total + t.hst) * 100) / 100, t.grand),
     `${t.total} + ${t.hst} != ${t.grand}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · subtotalOf — the line rule, across all three historical item shapes
// ═══════════════════════════════════════════════════════════════════════════
// discount.test.mjs owns the discount cases. This block owns the SHAPE cases:
// the data carries v2 items, legacy quote-converted {desc,price}, and share-doc
// {quantity,total}. A renderer that reads only one spelling shows $0 lines.

section('subtotalOf shapes');
eqN('v2 amount wins',               subtotalOf([{ description: 'Clean', qty: 2, rate: 150, amount: 300 }]), 300);
eqN('legacy desc/price',            subtotalOf([{ desc: 'Clean', qty: 2, price: 160 }]), 320);
eqN('share-doc quantity/total',     subtotalOf([{ desc: 'Clean', quantity: 3, total: 90 }]), 90);
eqN('qty x rate when no amount',    subtotalOf([{ description: 'Windows', qty: 3, rate: 40 }]), 120);
eqN('amount: 0 falls to qty x rate', subtotalOf([{ description: 'x', qty: 2, rate: 25, amount: 0 }]), 50);
eqN('null rows are $0',             subtotalOf(null), 0);
eqN('undefined rows are $0',        subtotalOf(undefined), 0);
eqN('mixed shapes in one doc',      subtotalOf([
  { description: 'Exterior', qty: 1, rate: 400, amount: 400 },
  { desc: 'Screens', qty: 10, price: 8 },
  { desc: 'Tracks', quantity: 2, total: 45 }
]), 400 + 80 + 45);

// normalizeInvoiceItems must not change the money. Two of the four historical
// call sites sum RAW rows and two sum NORMALIZED rows; if the two passes ever
// disagree the drill and the share page drift apart again.
section('normalize equivalence');
{
  const cases = [
    [{ description: 'Deep clean', qty: 1, rate: 1200, amount: 1200 },
     { kind: 'discount', description: '10% off', percent: true, rate: 10, amount: 0 }],
    [{ desc: 'Legacy line', qty: 4, price: 62.5 }],
    [{ description: 'Gutters', qty: 1, rate: 300, amount: 300 },
     { kind: 'discount', description: '$25 off', rate: 25, amount: 25 }],
    [{ desc: 'Share line', quantity: 2, total: 175 }]
  ];
  for (const raw of cases) {
    const norm = normalizeInvoiceItems({ items: raw });
    eqN('raw === normalized: ' + (raw[0].description || raw[0].desc), subtotalOf(raw), subtotalOf(norm));
  }
}
// 56 of 109 real invoices carry NO items array — just `service` + `total`.
// The fallback line must reproduce the invoice's own subtotal exactly, or the
// customer's itemised bill contradicts its own total.
{
  const legacy = { service: 'Window cleaning — exterior', total: 452.5 };
  eqN('no-items invoice normalizes to null', normalizeInvoiceItems(legacy) === null ? 1 : 0, 1);
  eqN('fallback line reproduces total', subtotalOf(invoiceFallbackLine(legacy)), 452.5);
}
// lineAmountOf and subtotalOf must agree row-for-row on non-discount lines.
eqN('lineAmountOf stamped total',   lineAmountOf({ quantity: 2, total: 50 }), 50);
eqN('lineAmountOf qty x price',     lineAmountOf({ qty: 3, price: 12 }), 36);
eqN('lineAmountOf empty row',       lineAmountOf({}), 0);

// ═══════════════════════════════════════════════════════════════════════════
// 3 · invoiceDue — THE read side. AR, reminder SMS, share headline, chase queue
// ═══════════════════════════════════════════════════════════════════════════
// A stamped `grand` is authoritative and immune to any rate change. A row
// WITHOUT one is grossed up live, which is the half of history that is NOT
// frozen — see the note on format.invoiceDue before wiring a live rate in.

section('invoiceDue');
eqN('stamped grand wins',           invoiceDue({ total: 375, hst: 48.75, grand: 423.75 }), 423.75);
eqN('stamped grand beats a rate arg', invoiceDue({ total: 100, grand: 113 }, 0.05), 113);
eqN('legacy total grosses up 13%',  invoiceDue({ total: 400 }), 452);
eqN('legacy honours a passed rate', invoiceDue({ total: 100 }, 0.05), 105);
eqN('includeHst:false is bare total', invoiceDue({ total: 400, includeHst: false }), 400);
eqN('grand: 0 falls through',       invoiceDue({ total: 400, grand: 0 }), 452);
eqN('missing invoice is $0',        invoiceDue(null), 0);
eqN('empty invoice is $0',          invoiceDue({}), 0);
// invoiceDue must never disagree with what invoiceTotals stamped.
{
  const t = invoiceTotals(960.5);
  eqN('stamped doc reads back its own grand', invoiceDue({ ...t, includeHst: true }), t.grand);
}

// =========================================================================
// 3b · WHAT IS STILL OWED — invoiceBalance, and the refund the server flagged
// =========================================================================
// A card can settle for LESS than the bill (a link minted for the balance, a
// customer paying what they had), and the Stripe webhook stamps the running
// total on the invoice as `amountPaid`. Nothing on the client read it, so the
// chase text, the day sheet and the drill all kept quoting the full invoiceDue
// at a customer who had already paid half. invoiceBalance is that read. It is
// ARITHMETIC ON invoiceDue, not a second definition of what is owed: strip the
// amountPaid and every case below equals its own invoiceDue exactly.
section('invoiceBalance');
eqN('no amountPaid is the full due',   invoiceBalance({ total: 400 }), invoiceDue({ total: 400 }));
eqN('half of a $400+HST bill',         invoiceBalance({ total: 400, amountPaid: 200 }), 252);
eqN('stamped grand, half paid',        invoiceBalance({ total: 375, grand: 423.75, amountPaid: 200 }), 223.75);
eqN('paid in full is zero',            invoiceBalance({ total: 400, amountPaid: 452 }), 0);
eqN('an overpayment is zero, never negative', invoiceBalance({ total: 400, amountPaid: 600 }), 0);
eqN('includeHst:false balances on the bare total', invoiceBalance({ total: 400, includeHst: false, amountPaid: 150 }), 250);
eqN('a passed rate flows through',     invoiceBalance({ total: 100, amountPaid: 5 }, 0.05), 100);
eqN('junk amountPaid reads as nothing paid', invoiceBalance({ total: 400, amountPaid: 'lots' }), 452);
eqN('null amountPaid reads as nothing paid', invoiceBalance({ total: 400, amountPaid: null }), 452);
eqN('missing invoice is $0',           invoiceBalance(null), 0);
eqN('cents survive the round trip',    invoiceBalance({ total: 100, amountPaid: 33.33 }), 79.67);
ok('balance never exceeds due',
   [0, 1, 200, 452, 900].every(p => invoiceBalance({ total: 400, amountPaid: p }) <= invoiceDue({ total: 400 })));

// The customer's own copy of that balance. InvoicePublic prints TWO ladders —
// "deposit due now / balance on completion" and "paid to date / balance now
// due" — as independent {#if} blocks. They used to be mutually exclusive by
// construction (one required !depositSettled, the other required
// depositSettled). Once a stamped `amountPaid` alone lights the settled
// ladder, only `paidSoFar <= 0` on the still-owing one keeps them apart; drop
// it and a customer who part-paid a deposit invoice is told to send the
// deposit AND handed a different balance, on the same screen, under the
// business's own name. Source pin, because this is a template condition and
// there is no component harness here.
section('InvoicePublic ladder exclusivity');
{
  const src = readFileSync(resolve('v2/src/lib/InvoicePublic.svelte'), 'utf8');
  const ladder  = /const hasLadder\s*=\s*\$derived\(([^;]*)\);/.exec(src)?.[1] || '';
  const settled = /const hasSettled\s*=\s*\$derived\(([^;]*)\);/.exec(src)?.[1] || '';
  ok('the still-owing ladder is read', !!ladder);
  ok('the settled ladder is read', !!settled);
  ok('a stamped partial lights the settled ladder', /paidSoFar\s*>\s*0/.test(settled), settled);
  ok('nothing landed is required for the still-owing ladder', /paidSoFar\s*<=\s*0/.test(ladder), ladder);
  ok('the still-owing ladder still needs an unsettled deposit', /!depositSettled/.test(ladder), ladder);
  ok('neither ladder shows on a paid invoice', /!paid/.test(ladder) && /!paid/.test(settled));
}

// The same page's Pay-by-card button. The Stripe link is minted for ONE fixed
// amount and Stripe closes it when a session completes, so the moment any
// money lands the link both overcharges (the overpayment the webhook flags
// needsRefund and a human refunds by hand) and is already dead. The webhook
// retires it on the invoice row; the customer's page must not keep offering
// it. Source pins: a template condition and a share-doc field, neither of
// which a node process can execute.
section('the card link retires when it is spent');
{
  const url = 'https://buy.stripe.com/test_abc';
  ok('a fresh link is live', isCardLinkLive({ id: 1, stripeUrl: url }));
  ok('a spent link is not', !isCardLinkLive({ id: 1, stripeUrl: url, stripeLinkActive: false }));
  ok('a re-minted link is live again', isCardLinkLive({ id: 1, stripeUrl: url, stripeLinkActive: null }));
  ok('no link at all is not live', !isCardLinkLive({ id: 1 }) && !isCardLinkLive({ id: 1, stripeUrl: '' }));
  ok('a paid invoice never offers one', !isCardLinkLive({ id: 1, stripeUrl: url, paid: true }));
  ok('no invoice at all is not live', !isCardLinkLive(null) && !isCardLinkLive(undefined));

  const src = readFileSync(resolve('v2/src/lib/InvoicePublic.svelte'), 'utf8');
  const live = /const cardLinkLive\s*=\s*\$derived\(([^;]*)\);/.exec(src)?.[1] || '';
  ok('the customer page asks the shared rule, not its own', /isCardLinkLive\(/.test(live), live);
  ok('...and also refuses once money has landed', /!hasSettled/.test(live), live);
  ok('the CTA renders off that decision, not off the raw url',
     /\{#if cardLinkLive\}/.test(src) && !/\{#if inv\.stripeUrl\}/.test(src));

  const storeSrcPin = readFileSync(resolve('v2/src/lib/store.svelte.js'), 'utf8');
  ok('the share doc carries the retired flag to the customer',
     /stripeLinkActive:\s*inv\.stripeLinkActive !== false/.test(storeSrcPin),
     'mintInvoiceShare publishes stripeUrl but not whether it is still live');
}

// The overpayment the balance refuses to print is a refund question. The
// webhook writes the payment row with needsRefund; this is the only client
// read of it, so the drill can show a refund row instead of the money going
// quiet in the Stripe dashboard.
section('refundOwed');
{
  const inv = { id: 118, num: 118 };
  const payments = [
    { invoiceId: 118, amount: 500, needsRefund: true, overpayment: true },
    { invoiceId: 118, amount: 200 },
    { invoiceId: 119, amount: 900, needsRefund: true },
    { invoiceId: '118', amount: 40, needsRefund: true },
    null
  ];
  const owed = refundOwed(inv, payments);
  eqN('two rows on this invoice need a refund', owed.length, 2);
  ok('a refund on another invoice is not borrowed', owed.every(p => String(p.invoiceId) === '118'));
  ok('a settled payment is not a refund', owed.every(p => p.needsRefund === true));
  eqN('a clean invoice owes nothing back', refundOwed({ id: 200 }, payments).length, 0);
  eqN('no payments at all is empty', refundOwed(inv, null).length, 0);
  eqN('no invoice at all is empty', refundOwed(null, payments).length, 0);
  // The link is minted against `num` and the webhook echoes that back, so a
  // legacy row whose num and id differ must still find its own refund.
  eqN('num is matched as well as id', refundOwed({ id: 7, num: 118 }, payments).length, 2);
}

// =========================================================================
// 3c · TWO SHARED READS THE DRILLS USED TO HAND-ROLL
// =========================================================================
// fmtWhen is the ONE spelling of a moment — a reminder stamp, a scheduled
// send, a delivery receipt. The composer, the bubble and the inbox row cannot
// disagree about the same instant if they all call this.
section('fmtWhen');
{
  const s1 = fmtWhen('2026-09-10T13:05:00');
  ok('a real moment reads as a sentence', /Thu/.test(s1) && /Sep/.test(s1) && /10/.test(s1) && /05/.test(s1), s1);
  ok('a Date object reads the same as its ISO string', fmtWhen(new Date('2026-09-10T13:05:00')) === s1);
  ok('epoch ms reads the same', fmtWhen(new Date('2026-09-10T13:05:00').getTime()) === s1);
  ok('nothing is empty, never "Invalid Date"', fmtWhen(null) === '' && fmtWhen(undefined) === '' && fmtWhen('') === '');
  ok('unparseable is empty', fmtWhen('next tuesday') === '' && fmtWhen('not a date') === '');
  ok('a bare day still reads', fmtWhen('2026-09-10') !== '');
}

// recentPaymentFor is the money-arrived fact a conversation thread never
// learns on its own: the operator chases a bill in the thread for weeks, the
// e-transfer lands, and the rail keeps saying "Owed $285" unless something
// surfaces the payment. isPaid is INJECTED because pay.js imports format.js
// and the reverse import would cycle.
section('recentPaymentFor');
{
  const now = Date.parse('2026-09-09T12:00:00Z');
  const day = 864e5;
  const invoices = [
    { id: 1, clientId: 'c1', total: 100, paid: true, paidAt: new Date(now - 2 * day).toISOString() },
    { id: 2, clientId: 'c1', total: 200, paid: true, paidAt: new Date(now - 9 * day).toISOString() },
    { id: 3, clientId: 'c1', total: 300, paid: true, paidAt: new Date(now - 40 * day).toISOString() },
    { id: 4, clientId: 'c1', total: 400 },
    { id: 5, clientId: 'c2', total: 500, paid: true, paidAt: new Date(now - 1 * day).toISOString() },
    { id: 6, clientId: 'c3', total: 600, paid: true, date: new Date(now - 3 * day).toISOString() },
    null
  ];
  const r1 = recentPaymentFor('c1', invoices, isInvoicePaid, now);
  ok('the newest paid invoice in the window wins', r1 && r1.inv.id === 1, String(r1 && r1.inv.id));
  eqN('paidAt comes back as epoch ms', r1.paidAt, now - 2 * day);
  ok('a payment on another client is never borrowed', recentPaymentFor('c2', invoices, isInvoicePaid, now)?.inv?.id === 5);
  ok('an unpaid invoice is not a payment', recentPaymentFor('c1', invoices, isInvoicePaid, now)?.inv?.id !== 4);
  ok('outside the window is not recent',
     recentPaymentFor('c1', invoices, isInvoicePaid, now, 5 * day)?.inv?.id === 1 &&
     recentPaymentFor('c1', invoices, isInvoicePaid, now, 1 * day) === null);
  ok('a legacy row with no paidAt still counts by its own day',
     recentPaymentFor('c3', invoices, isInvoicePaid, now)?.inv?.id === 6);
  ok('a client with nothing paid is null', recentPaymentFor('c9', invoices, isInvoicePaid, now) === null);
  ok('no client id is null', recentPaymentFor(null, invoices, isInvoicePaid, now) === null &&
     recentPaymentFor('', invoices, isInvoicePaid, now) === null);
  ok('no invoices is null', recentPaymentFor('c1', null, isInvoicePaid, now) === null);
  ok('no isPaid is null, never a crash', recentPaymentFor('c1', invoices, null, now) === null);
  ok('ids compare as strings',
     recentPaymentFor('1', [{ id: 9, clientId: 1, paid: true, paidAt: new Date(now).toISOString() }], isInvoicePaid, now)?.inv?.id === 9);
}


// ═══════════════════════════════════════════════════════════════════════════
// 4 · SCENARIO A — a normal residential job, job → invoice → customer document
// ═══════════════════════════════════════════════════════════════════════════
// Duk cleans a $400 house. Sam marks it done; the store auto-invoices it.
// Every surface below must print the same three numbers.

section('scenario A · normal job');
{
  const job = { id: 5001, total: 400, cleaner: 'Duk', status: 'done', date: '2026-07-14' };
  const items = [{ description: 'Window Cleaning', qty: 1, rate: 400, amount: 400 }];
  const sub = subtotalOf(items);
  const t   = invoiceTotals(sub, true);
  const inv = { id: 900, jobId: job.id, total: t.total, hst: t.hst, grand: t.grand, includeHst: true, items };

  eqN('A · owner revenue is the full total', ownerRevenue(job), 400);
  eqN('A · crew cut is 30%',                 jobCut(job), 120);
  eqN('A · owner keeps 280',                 ownerRevenue(job) - jobCut(job), 280);
  eqT('A · stamped ladder',                  t, { total: 400, hst: 52, grand: 452 });
  eqN('A · customer owes the grand',         invoiceDue(inv), 452);
  eqN('A · share-doc subtotal === total',    subtotalOf(inv.items), inv.total);
  // The invariant every renderer must satisfy: the line items, the subtotal
  // row and the grand row are three views of ONE sum.
  eqN('A · lines − hst reconcile to grand',  Math.round((subtotalOf(inv.items) + inv.hst) * 100) / 100, inv.grand);
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 · SCENARIO B — a contractor sub-job (Dazzle 60% · Northern flat)
// ═══════════════════════════════════════════════════════════════════════════
// The contractor split is NOT stamped on any job, so it is recomputed on every
// read — the one rate in the app that rewrites history when it changes.

section('scenario B · contractor sub-job');
{
  const dazzle = { id: 100341, total: 200, cleaner: 'Duk', contractorId: 'dazzle',
                   contractorBatchId: 'b_2026_07', clientId: null, status: 'done' };
  eqN('B · Dazzle take is 60%',        ownerRevenue(dazzle), 120);
  eqN('B · crew still gets 30% of gross', jobCut(dazzle), 60);
  eqN('B · owner nets 60 on the house', ownerRevenue(dazzle) - jobCut(dazzle), 60);
  eqN('B · split resolves for dazzle',  contractorOwnerPctFor('dazzle'), 0.6);
  eqN('B · casing/whitespace tolerated', contractorOwnerPctFor(' Dazzle '), 0.6);

  // Northern: flat payout typed in by Sam beats every percentage.
  const northern = { id: 100422, total: 1800, cleaner: 'Shiro', contractorId: 'northern',
                     cleanerPayoutOverride: 400, status: 'done' };
  eqN('B · Northern take is 100%',      ownerRevenue(northern), 1800);
  eqN('B · flat override is the pay',   jobCut(northern), 400);
  ok('B · flat override reads as frozen', cleanerPayBasis(northern).reason === 'flat-override' &&
     cleanerPayBasis(northern).live === false);

  // An unknown contractor must NOT silently zero or double the revenue.
  const unknown = { id: 7, total: 500, contractorId: 'someone-else', cleaner: 'Duk' };
  eqN('B · unknown contractor keeps full total', ownerRevenue(unknown), 500);
  ok('B · unknown contractor pct is null', contractorOwnerPctFor('someone-else') === null);
  ok('B · empty contractorId is null',     contractorOwnerPctFor('') === null);
  // Prototype-chain safety: a lookup for money must not walk Object.prototype.
  ok('B · "constructor" is not a contractor', contractorOwnerPctFor('constructor') === null);

  eqN('B · rounds to cents',            ownerRevenue({ total: 199.99, contractorId: 'dazzle' }), 119.99);
  eqN('B · $0 job is $0 revenue',       ownerRevenue({ total: 0, contractorId: 'dazzle' }), 0);
  eqN('B · missing job is $0',          ownerRevenue(null), 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// 6 · SCENARIO C — a DISCOUNTED quote converted to an invoice
// ═══════════════════════════════════════════════════════════════════════════
// The regression that overcharged real customers. Discount rows are stored as
// POSITIVE magnitudes, so any surface that sums them additively bills the
// discount instead of applying it. The quote the customer ACCEPTED is the
// contract; the converted invoice and its share document must match it exactly.

section('scenario C · discounted conversion');
{
  const quoteItems = [
    { description: 'Full exterior — house + garage', qty: 1, rate: 400, amount: 400 },
    { kind: 'discount', description: '$25 off — repeat customer', rate: 25, amount: 25 }
  ];
  const b = subtotalBreakdown(quoteItems);
  eqN('C · gross before discount',    b.gross, 400);
  eqN('C · discount applied',         b.discount, 25);
  eqN('C · net subtotal',             b.subtotal, 375);

  // What QuoteDrill showed and QuotePublic printed:
  const qt = invoiceTotals(b.subtotal, true);
  eqT('C · quote ladder',             qt, { total: 375, hst: 48.75, grand: 423.75 });

  // convertToInvoice copies q.items verbatim and stamps the quote's ladder.
  const inv = { id: 1101, quoteId: 500, total: qt.total, hst: qt.hst, grand: qt.grand,
                includeHst: true, items: quoteItems.map(it => ({ ...it })) };

  eqN('C · invoice due === quote grand', invoiceDue(inv), qt.grand);
  eqN('C · re-summing lines gives the SAME subtotal', subtotalOf(inv.items), inv.total);
  // THE bug, pinned: the naive additive reduce charges the discount.
  const naive = inv.items.reduce((s, it) => s + (Number(it.amount) || (Number(it.qty) || 1) * (Number(it.rate) || 0)), 0);
  eqN('C · a naive reduce would say 425', naive, 425);
  ok('C · subtotalOf is NOT the naive reduce', !near(subtotalOf(inv.items), naive),
     'a renderer summing lines inline overcharges by the discount');
  // SURFACE PARITY. Every renderer of this document — drill preview, build
  // totals card, share doc, legacy portal — must satisfy this. The one that
  // does not today is InvoicePublic.svelte:72, whose inline reduce prints
  // $425 as the subtotal against a $423.75 total and then hides the Subtotal
  // and HST rows entirely because the ladder no longer adds up.
  eqN('C · lines + hst === grand',    Math.round((subtotalOf(inv.items) + inv.hst) * 100) / 100, inv.grand);

  // Percent discounts carry amount: 0 and rate: <pct>. A naive reduce adds a
  // flat $10 that corresponds to nothing; two stacked percents must each bite
  // the ORIGINAL gross, never compound.
  const pctItems = [
    { description: 'Whole property', qty: 1, rate: 1200, amount: 1200 },
    { kind: 'discount', description: '10% off — winter rate', percent: true, rate: 10, amount: 0 }
  ];
  eqN('C · 10% off $1,200 is $1,080',  subtotalOf(pctItems), 1080);
  eqN('C · percent discount magnitude', subtotalBreakdown(pctItems).discount, 120);
  const pt = invoiceTotals(subtotalOf(pctItems), true);
  eqT('C · percent ladder',            pt, { total: 1080, hst: 140.4, grand: 1220.4 });

  // A discount larger than the bill floors at $0 — never a negative invoice.
  eqN('C · over-large discount floors at 0', subtotalOf([
    { description: 'x', qty: 1, rate: 50, amount: 50 },
    { kind: 'discount', rate: 80, amount: 80 }
  ]), 0);
  eqT('C · $0 subtotal still stamps a ladder', invoiceTotals(0, true), { total: 0, hst: 0, grand: 0 });
}

// ═══════════════════════════════════════════════════════════════════════════
// 7 · jobCut — the pay precedence chain, in order
// ═══════════════════════════════════════════════════════════════════════════
// 1. cleanerPayoutOverride  (flat $ Sam typed in — beats everything)
// 2. cleanerPctApplied >= 0.99  (legacy 100% corruption — snapshot DISCARDED,
//                                recomputed live, together with cleanerPayout)
// 3. cleanerPayout          (done-time snapshot — frozen)
// 4. total x pctForCleaner  (live, rounded to cents)
// cleanerPayBasis() reports which branch fires; the two are one contract in
// two places and must never disagree.

section('jobCut precedence');
{
  const basisOf = (j) => cleanerPayBasis(j).reason;

  // 1 — flat override beats a snapshot AND a bad snapshot.
  const flat = { total: 1800, cleaner: 'Duk', cleanerPayoutOverride: 200,
                 cleanerPayout: 540, cleanerPctApplied: 1 };
  eqN('1 · flat override wins',        jobCut(flat), 200);
  ok('1 · basis says flat-override',   basisOf(flat) === 'flat-override');
  eqN('1 · a flat $0 is honoured',     jobCut({ total: 500, cleaner: 'Duk', cleanerPayoutOverride: 0 }), 0);
  ok('1 · flat $0 is still frozen',    basisOf({ total: 500, cleaner: 'Duk', cleanerPayoutOverride: 0 }) === 'flat-override');
  // A non-numeric override must fall THROUGH, not become NaN pay.
  eqN('1 · junk override falls through', jobCut({ total: 500, cleaner: 'Duk', cleanerPayoutOverride: 'x' }), 150);

  // 2 — the Windfall `_comm_*` rows the old admin stamped at 100%.
  const bad = { total: 836, cleaner: 'Duk', cleanerPctApplied: 1, cleanerPayout: 836 };
  eqN('2 · 100% snapshot is discarded', jobCut(bad), 250.8);
  ok('2 · basis says bad-snapshot',     basisOf(bad) === 'bad-snapshot');
  ok('2 · bad snapshot reads LIVE',     cleanerPayBasis(bad).live === true);
  eqN('2 · 0.99 is the boundary',       jobCut({ total: 100, cleaner: 'Duk', cleanerPctApplied: 0.99, cleanerPayout: 99 }), 30);
  eqN('2 · 0.98 is a real snapshot',    jobCut({ total: 100, cleaner: 'Duk', cleanerPctApplied: 0.98, cleanerPayout: 98 }), 98);

  // 3 — the frozen done-time snapshot. A later rate change must not move it.
  const snap = { total: 400, cleaner: 'Duk', cleanerPctApplied: 0.3, cleanerPayout: 120 };
  eqN('3 · snapshot is the pay',        jobCut(snap), 120);
  ok('3 · basis says snapshot',         basisOf(snap) === 'snapshot');
  ok('3 · snapshot is frozen',          cleanerPayBasis(snap).live === false);
  // A snapshot that DISAGREES with the live rate still wins — that is the point.
  eqN('3 · stale snapshot still wins',  jobCut({ total: 400, cleaner: 'Duk', cleanerPayout: 95 }), 95);
  eqN('3 · a snapshotted $0 is honoured', jobCut({ total: 400, cleaner: 'Duk', cleanerPayout: 0 }), 0);

  // 4 — no snapshot at all: legacy rows and anything marked done outside
  // markJobDone. These read the live rate forever.
  const live = { total: 400, cleaner: 'Duk' };
  eqN('4 · live 30% of 400',            jobCut(live), 120);
  ok('4 · basis says no-snapshot',      basisOf(live) === 'no-snapshot');
  eqN('4 · Shiro is 25%',               jobCut({ total: 400, cleaner: 'Shiro' }), 100);
  eqN('4 · Sam is 35%',                 jobCut({ total: 400, cleaner: 'Me (Owner)' }), 140);
  eqN('4 · "Me" folds to Sam',          jobCut({ total: 400, cleaner: 'Me' }), 140);
  eqN('4 · "Owner" folds to Sam',       jobCut({ total: 400, cleaner: 'Owner' }), 140);
  eqN('4 · Ian does not clean',         jobCut({ total: 400, cleaner: 'Ian' }), 0);
  eqN('4 · unknown crew defaults to 30%', jobCut({ total: 400, cleaner: 'Jess' }), 120);
  eqN('4 · rounds to cents',            jobCut({ total: 333.33, cleaner: 'Duk' }), 100);
  eqN('4 · no cleaner still defaults',  jobCut({ total: 400 }), 120);
  eqN('4 · $0 job pays $0',             jobCut({ total: 0, cleaner: 'Duk' }), 0);
  eqN('4 · missing job pays $0',        jobCut(null), 0);
  // Prototype-chain safety: `CLEANER_PCT['constructor']` used to hand back a
  // FUNCTION as a pay rate (total x fn === NaN).
  eqN('4 · "constructor" is not a rate', jobCut({ total: 400, cleaner: 'constructor' }), 120);
  eqN('4 · "toString" is not a rate',    jobCut({ total: 400, cleaner: 'toString' }), 120);
  eqN('pctForCleaner("duk")',            pctForCleaner('duk'), 0.3);
  eqN('pctForCleaner(unknown)',          pctForCleaner('nobody'), 0.3);
}

// ═══════════════════════════════════════════════════════════════════════════
// 8 · salesCut — commission, and the strictness that stops silent overpay
// ═══════════════════════════════════════════════════════════════════════════
// Only a fully-qualified `<person>-<channel>` earns. A bare 'ian' used to be
// read as 'direct' and paid 40%.

section('salesCut');
eqN('online is 30%',                 salesCut({ total: 1000, soldBy: 'ian-online' }), 300);
eqN('direct is 40%',                 salesCut({ total: 1000, soldBy: 'ian-direct' }), 400);
eqN('bare "ian" earns nothing',      salesCut({ total: 1000, soldBy: 'ian' }), 0);
eqN('sam sold it → no commission',   salesCut({ total: 1000, soldBy: 'sam' }), 0);
eqN('no soldBy → no commission',     salesCut({ total: 1000 }), 0);
eqN('unknown channel → nothing',     salesCut({ total: 1000, soldBy: 'ian-referral' }), 0);
eqN('unknown person → nothing',      salesCut({ total: 1000, soldBy: 'bob-online' }), 0);
eqN('prototype key → nothing',       salesCut({ total: 1000, soldBy: 'constructor-online' }), 0);
eqN('snapshot beats the live rate',  salesCut({ total: 1000, soldBy: 'ian-direct', salesCommissionApplied: 275 }), 275);
eqN('a snapshotted $0 is honoured',  salesCut({ total: 1000, soldBy: 'ian-direct', salesCommissionApplied: 0 }), 0);
eqN('pctForSale ian-online',         pctForSale('ian-online'), 0.3);
eqN('pctForSale garbage',            pctForSale('???'), 0);

// ═══════════════════════════════════════════════════════════════════════════
// 9 · The settings read-through layer — injection, fallback, and reset
// ═══════════════════════════════════════════════════════════════════════════
// pay.js is a leaf: the owner's saved rates reach it by INJECTION, never by an
// import (settings.svelte.js imports pay.js, so the reverse is a hard ESM
// cycle). The contract is absolute: a resolver that is missing, that throws, or
// that returns anything but a real 0..1 fraction must fall back to the compiled
// constant. A corrupt settings document can slow the app down; it must never
// produce a wrong money number.
//
// NOTE FOR WHOEVER WIRES THIS UP: nothing in the app calls
// installPayResolvers() today, so every rate below currently reads compiled.
// These tests are the pin for the day it is wired at boot.

section('pay resolvers');
{
  ok('nothing installed by default', payResolverStatus().installed === false);
  eqN('compiled duk before install',  pctForCleaner('duk'), 0.3);

  // A full, healthy install: the owner raised Duk to 35% and Dazzle to 65%.
  installPayResolvers({
    cleanerPct: (name) => (String(name).toLowerCase().trim() === 'duk' ? 0.35 : undefined),
    salesTable: () => ({ ian: { online: 0.25, direct: 0.4 } }),
    contractorOwnerPct: (id) => (id === 'dazzle' ? 0.65 : undefined),
    staleLeadDays: () => 10,
    overdueCadenceMultiplier: () => 1.5,
    overdueMinDays: () => 21,
    maxPlausibleGapDays: () => 400
  });
  ok('status reports fully installed', payResolverStatus().installed === true);
  eqN('override moves the crew rate',  pctForCleaner('duk'), 0.35);
  eqN('override moves the live jobCut', jobCut({ total: 400, cleaner: 'Duk' }), 140);
  eqN('a SNAPSHOT still does not move', jobCut({ total: 400, cleaner: 'Duk', cleanerPayout: 120 }), 120);
  eqN('override moves the split',       contractorOwnerPctFor('dazzle'), 0.65);
  eqN('override moves owner revenue',   ownerRevenue({ total: 200, contractorId: 'dazzle' }), 130);
  eqN('override moves commission',      salesCut({ total: 1000, soldBy: 'ian-online' }), 250);
  eqN('unmapped crew falls back',       pctForCleaner('shiro'), 0.25);
  eqN('unmapped contractor falls back', contractorOwnerPctFor('northern'), 1);

  // Hostile resolvers: every one of these must degrade to compiled behaviour.
  installPayResolvers({
    cleanerPct: () => { throw new Error('settings doc is corrupt'); },
    salesTable: () => 'not an object',
    contractorOwnerPct: () => 42,          // out of 0..1
    staleLeadDays: () => -5,
    overdueCadenceMultiplier: () => NaN,
    overdueMinDays: () => null,
    maxPlausibleGapDays: () => 'soon'
  });
  eqN('a throwing resolver falls back',  pctForCleaner('duk'), 0.3);
  eqN('an out-of-range pct falls back',  contractorOwnerPctFor('dazzle'), 0.6);
  eqN('a junk sales table falls back',   salesCut({ total: 1000, soldBy: 'ian-online' }), 300);
  eqN('junk resolvers keep jobCut sane', jobCut({ total: 400, cleaner: 'Duk' }), 120);

  // A partial install must report itself as NOT installed — a settings UI has
  // to refuse the save rather than show a rate the app is not reading.
  installPayResolvers({ cleanerPct: () => 0.5 });
  ok('a partial install is not "installed"', payResolverStatus().installed === false);
  ok('missing names are named', payResolverStatus().missing.includes('contractorOwnerPct'));

  resetPayResolvers();
  ok('reset restores compiled status', payResolverStatus().installed === false);
  eqN('reset restores the compiled rate', pctForCleaner('duk'), 0.3);
  eqN('reset restores the compiled split', contractorOwnerPctFor('dazzle'), 0.6);
}

// ═══════════════════════════════════════════════════════════════════════════
// 10 · Cross-surface reconciliation — the batch/owner/crew rollups agree
// ═══════════════════════════════════════════════════════════════════════════
// contractors.rollupBatch reports myTake/crewPay/myNet; computeOwnerStats
// reports revenue/payout/profit over the same jobs. They are two summations of
// the same two functions and must land on the same dollars.

section('rollup parity');
{
  const batch = [
    { id: 1, total: 200, cleaner: 'Duk',   contractorId: 'dazzle', status: 'done', payMethod: 'cash' },
    { id: 2, total: 240, cleaner: 'Shiro', contractorId: 'dazzle', status: 'done' },
    { id: 3, total: 180, cleaner: 'Duk',   contractorId: 'dazzle', status: 'scheduled' }
  ];
  const myTake  = batch.reduce((s, j) => s + ownerRevenue(j), 0);
  const crewPay = batch.reduce((s, j) => s + jobCut(j), 0);
  eqN('take is 60% of the whole list', myTake, (200 + 240 + 180) * 0.6);
  eqN('crew pay mixes 30% and 25%',    crewPay, 60 + 60 + 54);
  eqN('net is take − crew',            myTake - crewPay, 372 - 174);
  // Sam's take must never fall below what he owes the crew on a % contractor:
  // 60% gross vs 30%/25% gross is a structural margin, and a regression that
  // flips the split is an instant negative-margin batch.
  for (const j of batch) {
    ok(`margin holds on job ${j.id}`, ownerRevenue(j) - jobCut(j) > 0,
       `take ${ownerRevenue(j)} <= pay ${jobCut(j)}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 11 · jobcost — per-job gross profit, and the rollups that must trace to pay.js
// ═══════════════════════════════════════════════════════════════════════════
// jobcost.js is FORBIDDEN from carrying money rules of its own: revenue is
// ownerRevenue, crew cost is jobCut (zeroed on owner-run jobs, same as the
// Profit page), sales cost is salesCut. These tests pin (a) the per-job
// numbers, (b) the honesty rules around time-on-site, and (c) that the
// rollups reconcile with computeOwnerStats over the same jobs.

section('jobcost · per-job economics');
{
  // The competitor-report case: same crew rate → same margin, so the DOLLARS
  // are the decision. A $190 screens job keeps $133; a $580 house keeps $406.
  const screens = { id: 1, total: 190, cleaner: 'Duk', status: 'done' };
  const house   = { id: 2, total: 580, cleaner: 'Duk', status: 'done' };
  eqN('screens job keeps $133',        jobEconomics(screens).grossProfit, 133);
  eqN('screens margin is 70%',         jobEconomics(screens).margin, 0.7);
  eqN('house keeps $406 at the same margin', jobEconomics(house).grossProfit, 406);

  // A sold job bleeds commission off the top: 580 − 174 crew − 232 ian-direct.
  const sold = { id: 3, total: 580, cleaner: 'Duk', soldBy: 'ian-direct', status: 'done' };
  eqN('commission comes off gross profit', jobEconomics(sold).grossProfit, 174);
  eqN('sold margin drops to 30%',          jobEconomics(sold).margin, 0.3);

  // Owner-run: Sam's cut stays in the company — crewCost 0, crewPay still real.
  const samJob = { id: 4, total: 400, cleaner: 'Me (Owner)', status: 'done' };
  eqN('owner-run job costs the business nothing', jobEconomics(samJob).crewCost, 0);
  eqN('owner-run job keeps the full revenue',     jobEconomics(samJob).grossProfit, 400);
  eqN('crewPay still reports the 35% owed a payslip', jobEconomics(samJob).crewPay, 140);
  ok('ownerRun flag is set',            jobEconomics(samJob).ownerRun === true);

  // Contractor sub-job: revenue at the split, crew paid on gross — margin honest.
  const dz = { id: 5, total: 200, cleaner: 'Duk', contractorId: 'dazzle', status: 'done' };
  eqN('dazzle revenue is the 60% take', jobEconomics(dz).revenue, 120);
  eqN('dazzle GP is take − crew',       jobEconomics(dz).grossProfit, 60);
  eqN('dazzle margin is 50%',           jobEconomics(dz).margin, 0.5);

  // Trace pins: jobEconomics may never disagree with the pay.js primitives.
  for (const j of [screens, sold, samJob, dz]) {
    const e = jobEconomics(j);
    ok(`traces ownerRevenue on job ${j.id}`, near(e.revenue, ownerRevenue(j)));
    ok(`traces jobCut on job ${j.id}`,       near(e.crewPay, jobCut(j)));
    ok(`traces salesCut on job ${j.id}`,     near(e.salesCost, salesCut(j)));
  }

  eqN('$0 job keeps $0',               jobEconomics({ total: 0, cleaner: 'Duk' }).grossProfit, 0);
  ok('$0 job has no margin',           jobEconomics({ total: 0, cleaner: 'Duk' }).margin === null);
  eqN('missing job is all zeros',      jobEconomics(null).grossProfit, 0);
}

section('jobcost · time on site');
{
  eqN('arrive→done is the measure', jobMinutes({
    arrivedAt: '2026-07-14T13:00:00.000Z', completedAt: '2026-07-14T15:30:00.000Z'
  }), 150);
  eqN('startedAt is the fallback start', jobMinutes({
    startedAt: '2026-07-14T13:00:00.000Z', completedAt: '2026-07-14T13:45:00.000Z'
  }), 45);
  eqN('arrivedAt beats startedAt when both exist', jobMinutes({
    arrivedAt: '2026-07-14T13:00:00.000Z', startedAt: '2026-07-14T13:10:00.000Z',
    completedAt: '2026-07-14T14:00:00.000Z'
  }), 60);
  ok('no stamps → untimed',            jobMinutes({}) === null);
  ok('arrive without done → untimed (in progress is not a measurement)',
     jobMinutes({ arrivedAt: '2026-07-14T13:00:00.000Z' }) === null);
  ok('done before arrive → untimed',   jobMinutes({
    arrivedAt: '2026-07-14T15:00:00.000Z', completedAt: '2026-07-14T13:00:00.000Z'
  }) === null);
  ok('a 3-day span is an artifact, not a visit', jobMinutes({
    arrivedAt: '2026-07-11T13:00:00.000Z', completedAt: '2026-07-14T13:00:00.000Z'
  }) === null);
  ok('junk timestamps → untimed',      jobMinutes({ arrivedAt: 'yesterdayish', completedAt: 'later' }) === null);
  ok('exactly the cap still counts',   jobMinutes({
    arrivedAt: '2026-07-14T06:00:00.000Z', completedAt: '2026-07-14T18:00:00.000Z'
  }) === MAX_PLAUSIBLE_JOB_MINUTES);
  ok('missing job → untimed',          jobMinutes(null) === null);
}

section('jobcost · rollups reconcile');
{
  const jobs = [
    // Duk: one timed house (2h), one untimed screens job. Same client.
    { id: 1, total: 400, cleaner: 'Duk', service: 'Window Cleaning', clientId: 'c1',
      status: 'done', payStatus: 'paid',
      arrivedAt: '2026-07-10T13:00:00.000Z', completedAt: '2026-07-10T15:00:00.000Z' },
    { id: 2, total: 190, cleaner: 'Duk', service: 'Screens', clientId: 'c1',
      status: 'done', payStatus: 'paid' },
    // Sam: owner-run, timed 1h, sold by ian-online. Different client.
    { id: 3, total: 300, cleaner: 'Me (Owner)', service: 'Window Cleaning', clientId: 'c2',
      status: 'done', payStatus: 'paid', soldBy: 'ian-online',
      arrivedAt: '2026-07-11T13:00:00.000Z', completedAt: '2026-07-11T14:00:00.000Z' },
    // Unassigned cleaner: still a real cost at the default 30%.
    { id: 4, total: 100, cleaner: '', service: 'Screens', clientId: 'c2',
      status: 'done', payStatus: 'paid' },
    // Done but UNPAID — in the done rollup, out of the paid reconciliation.
    { id: 5, total: 250, cleaner: 'Shiro', service: 'Window Cleaning', clientId: 'c1',
      status: 'done' },
    // Scheduled — a forecast, excluded from every rollup.
    { id: 6, total: 900, cleaner: 'Duk', service: 'Window Cleaning', clientId: 'c1',
      status: 'scheduled' },
    // No client — in service/crew rollups, skipped by the client rollup.
    { id: 7, total: 80, cleaner: 'Duk', service: 'Other', status: 'done', payStatus: 'paid' }
  ];

  const done = jobs.filter(isJobDone);
  const t = economicsTotals(jobs);
  eqN('totals count done jobs only', t.count, 6);
  // Per-job sums: rev 400+190+300+100+250+80; crew 120+57+0+30+62.5+24; sales 90.
  eqN('totals revenue',      t.revenue, 1320);
  eqN('totals crew cost',    t.crewCost, 293.5);
  eqN('totals sales cost',   t.salesCost, 90);
  eqN('totals gross profit', t.grossProfit, 936.5);
  // Only jobs 1 (2h, GP 280) and 3 (1h, GP 210 owner-run minus commission).
  eqN('totals timed jobs',   t.timedCount, 2);
  eqN('totals timed minutes', t.timedMinutes, 180);
  eqN('totals $/hr uses timed GP over timed hours', t.profitPerHour, 163.33); // 490 / 3h

  // THE reconciliation pin: over the same PAID jobs, the rollup's gross profit
  // must equal the P&L's revenue − crew − commission (before bonuses, which
  // are not per-job-attributable).
  const donePaid = jobs.filter(j => isJobDone(j) && isJobPaid(j));
  const os = computeOwnerStats(jobs, [], '2026-07-15');
  const tp = economicsTotals(donePaid);
  eqN('paid rollup GP === P&L before bonuses', tp.grossProfit,
      os.revenueCollected - os.cleanerPayoutPaid - os.salesCommissionsCollected);

  // By service: buckets match the /admin mix, sums reconcile to the totals.
  const bySvc = rollupByService(jobs);
  ok('three service buckets', bySvc.length === 3);
  eqN('service GPs sum to the totals', bySvc.reduce((s, r) => s + r.grossProfit, 0), t.grossProfit);
  const winSvc = bySvc.find(r => r.key === 'Window Cleaning');
  eqN('window cleaning GP', winSvc.grossProfit, 280 + 210 + 187.5);
  ok('services rank by gross profit', bySvc[0].key === 'Window Cleaning');

  // By client: clientless jobs skipped, everything else reconciles.
  const byClient = rollupByClient(jobs);
  ok('two client buckets', byClient.length === 2);
  eqN('client GPs sum to totals minus clientless work',
      byClient.reduce((s, r) => s + r.grossProfit, 0), t.grossProfit - 56);
  const c1 = byClient.find(r => r.key === 'c1');
  eqN('c1 keeps its three done jobs', c1.count, 3);
  eqN('c1 gross profit', c1.grossProfit, 280 + 133 + 187.5);

  // By crew: aliases fold, unassigned bucketed, per-hour only where timed.
  const byCrew = rollupByCrew(jobs);
  const duk = byCrew.find(r => r.key === 'duk');
  const sam = byCrew.find(r => r.key === 'sam');
  const un  = byCrew.find(r => r.key === '_unassigned');
  const shiro = byCrew.find(r => r.key === 'shiro');
  ok('unassigned bucket exists', !!un);
  eqN('unassigned still charged at the default', un.crewCost, 30);
  eqN('duk timed on 1 of 3 jobs', duk.timedCount, 1);
  eqN('duk $/hr from the timed job only', duk.profitPerHour, 140);
  ok('duk untimed jobs still count in profit', near(duk.grossProfit, 280 + 133 + 56));
  ok('sam row is flagged owner-run', sam.ownerRun === true);
  eqN('sam $/hr is the business take (labour free)', sam.profitPerHour, 210);
  ok('shiro has no stamps → no rate', shiro.profitPerHour === null && shiro.timedCount === 0);
  ok('measured rows outrank unmeasured ones',
     byCrew.indexOf(duk) < byCrew.indexOf(shiro) && byCrew.indexOf(sam) < byCrew.indexOf(un));

  // Rollups must stay resolver-aware exactly as far as pay.js is: an override
  // moves live-rate jobs, never the snapshot-frozen ones.
  installPayResolvers({
    cleanerPct: (name) => (String(name).toLowerCase().trim() === 'duk' ? 0.35 : undefined),
    salesTable: () => null, contractorOwnerPct: () => undefined,
    staleLeadDays: () => 7, overdueCadenceMultiplier: () => 1.25,
    overdueMinDays: () => 14, maxPlausibleGapDays: () => 400
  });
  eqN('a rate override flows through to GP', jobEconomics({ total: 400, cleaner: 'Duk', status: 'done' }).grossProfit, 260);
  resetPayResolvers();
  eqN('reset restores the compiled GP', jobEconomics({ total: 400, cleaner: 'Duk', status: 'done' }).grossProfit, 280);
}

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nmoney math: ${pass} passed, ${fail} failed  (${lines.length} sections)\n`);
process.exit(fail ? 1 : 0);
