// CWC Pro v2 — formatting helpers. Pure functions, no globals, no DOM.

const CAD = new Intl.NumberFormat('en-CA', {
  style: 'currency',
  currency: 'CAD',
  maximumFractionDigits: 0
});
const CAD_CENTS = new Intl.NumberFormat('en-CA', {
  style: 'currency',
  currency: 'CAD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

export const money       = (n) => CAD.format(Number(n) || 0);
export const moneyCents  = (n) => CAD_CENTS.format(Number(n) || 0);
// CUSTOMER BOUNDARY. Words a customer reads — a text, an email line — state
// the amount they will be asked to pay: "$203.40", and "$180" when it is whole.
// money() rounds to dollars for in-app density, so a quote text said "$203"
// for the $203.40 the customer's page then showed.
export const moneyExact  = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return Number.isInteger(v) ? CAD.format(v) : CAD_CENTS.format(v);
};

// ─── HST — the compiled default rate ───────────────────────────────────────
// Ontario HST, 13%. This is the DEFAULT, not the only possible value: the
// owner can override it at `tax.hstRate` in Settings, and the two functions
// below take the rate as an optional trailing argument so a caller can hand
// them the resolved one:
//
//     import { hstRate } from './settings.svelte.js';
//     const t = invoiceTotals(subtotal, includeHst, hstRate());
//
// WHY A PARAMETER AND NOT AN IMPORT. format.js must never import
// settings.svelte.js. settings.svelte.js reads `REVIEW_URL` at module-eval
// time (it is a `default:` in SETTINGS_SPECS), and pay.js — which
// settings.svelte.js also imports — imports format.js. So format → settings
// closes a cycle whose first module in is guaranteed to hit a `const` in its
// temporal dead zone and throw at boot. Taking the rate as an argument is the
// wiring settings.svelte.js's own PHASE 2 notes prescribe for pure helpers.
//
// The default argument is the literal 0.13 these functions have always used,
// so every existing call site is bit-identical: `1 + 0.13 === 1.13` exactly in
// IEEE-754 doubles, so the invoiceDue fallback multiplies by the same number
// it always did.
export const HST_RATE = 0.13;

/**
 * THE per-document tax-rate resolver, and the ONE implementation of it.
 *
 * A tax rate is usable only as a real number in 0..0.5 (the settings bound).
 * That guard is what rejects the two shapes bad data actually produces:
 *   • NaN — `typeof NaN === 'number'`, so the hand-rolled
 *     `typeof doc.hstRate === 'number' ? doc.hstRate : 0.13` several surfaces
 *     used to carry renders "HST (NaN%)" and poisons every downstream sum
 *   • 13 — a percent stored as a number rather than a fraction, which grosses
 *     a document up 1300% on whichever surface reads it raw
 * A legitimate 0 (an owner tax-exempt override) IS accepted — `Number(r) > 0`
 * tests, the other historical hand-roll, silently tax an exempt document.
 *
 * pay.documentHstRate() delegates here, so admin surfaces and the public
 * document chunk (which cannot import pay.js) resolve a rate identically.
 *
 * NOT the owner's LIVE setting — see pay.js's TAX section for why an
 * unstamped historical invoice must gross up at the compiled 13% forever.
 *
 * @param {object} doc An invoice or quote row.
 * @returns {number} 0..0.5. Never NaN.
 */
export function hstRateOf(doc) {
  const n = Number(doc?.hstRate);
  return (Number.isFinite(n) && n >= 0 && n <= 0.5) ? n : HST_RATE;
}

// Platform-aware modifier label for shortcut hints. The key bindings already
// accept both Ctrl and ⌘ (see CommandPalette onKey); this only fixes the
// DISPLAYED symbol so Sam on Windows sees "Ctrl", not a Mac ⌘ that does
// nothing. One-time read at module load, guarded for non-browser contexts.
export const MOD_KEY = (typeof navigator !== 'undefined' &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || ''))
  ? '⌘' : 'Ctrl';

// Customer-facing invoice amount due. inv.grand (HST-included) is the
// authoritative value once the breakdown is stamped; legacy rows that
// only have `total` (pre-HST) get the tax rate added unless includeHst=false.
// Use this anywhere we surface "what the customer owes" — AR aging,
// outstanding KPIs, list rows, reminder SMS amounts, share-link headlines.
//
// HISTORY IS ONLY HALF-FROZEN HERE — read before wiring a live rate in.
// An invoice with `grand` stamped returns it verbatim and is immune to a rate
// change. An invoice WITHOUT one (56 of 109 real rows are exactly that shape)
// is recomputed on every read, so passing a changed rate moves what those
// customers appear to owe. That is the `retroRisk: 'partial'` the settings
// manifest warns about on `tax.hstRate`, and it is why this function keeps the
// compiled 13% as its default rather than reading the override itself.
//
// THE RATE IS RESOLVED HERE, NOT OPTED INTO AT THE CALL SITE. This used to
// default to the compiled HST_RATE, so an unstamped invoice issued at a
// non-13% rate owed a different amount depending on which surface stated it:
// five call-site families passed documentHstRate(i) explicitly (Invoices,
// OwnerDrill, MonthDrill, CommercialDrill, computeOwnerStats) and ~fifteen did
// not — including ChaseQueue, which is the dollar figure quoted in the chase
// SMS a CUSTOMER receives. Reading the document's own clamped rate as the
// default makes every caller resolve identically with no per-site opt-in, and
// leaves the five explicit callers bit-identical (they pass the same value).
// Invoices carrying no `hstRate` — effectively all of the real data — are
// unchanged: hstRateOf() falls back to the same compiled 13%.
//
// @param {object} i     an invoice row
// @param {number} [rate] tax rate as a fraction; omit to use the document's
//   own stamped rate (clamped), which falls back to the compiled 13%
export function invoiceDue(i, rate) {
  const g = Number(i?.grand);
  if (Number.isFinite(g) && g > 0) return g;
  const t = Number(i?.total) || 0;
  if (i?.includeHst === false) return t;
  const r = rate === undefined ? hstRateOf(i) : hstRateOf({ hstRate: rate });
  return Math.round(t * (1 + r) * 100) / 100;
}

/**
 * What the customer STILL owes on an invoice: invoiceDue minus what has
 * already landed against it.
 *
 * `amountPaid` is the running total the Stripe webhook stamps on a partial
 * card payment (and the deposit reconciler writes at convert-from-quote). It
 * is arithmetic on the existing definition, not a new one — invoiceDue is
 * untouched, and an invoice carrying no `amountPaid` reads exactly as it
 * always has (balance === due). Chase text, the day sheet and the drill's
 * headline figure read THIS so a customer who paid half by card is never
 * asked for the whole bill again. Every "owed" figure in the office reads it
 * too (AR total, aging, clients, inbox), so one bill has one balance.
 *
 * Never negative: an overpayment is a refund question (pay.js refundOwed),
 * not a negative balance printed in a text message.
 *
 * @param {object} i     an invoice row
 * @param {number} [rate] tax rate as a fraction; same contract as invoiceDue
 * @returns {number} dollars owing, rounded to cents, >= 0
 */
export function invoiceBalance(i, rate) {
  const d = invoiceDue(i, rate);
  // A settled deposit counts even when no running total was stamped: the
  // customer's own page (InvoicePublic paidSoFar) reads it exactly this way,
  // and the two must never name different figures for one bill.
  const pct = Number(i?.depositPct) || 0;
  const dep = i?.depositPaid === true ? (Number(i?.deposit) || (pct > 0 ? d * pct / 100 : 0)) : 0;
  const p = Number(i?.amountPaid) || dep;
  return Math.max(0, Math.round((d - p) * 100) / 100);
}

/**
 * Canonical subtotal → { total, hst, grand } breakdown for an invoice or a
 * quote. SINGLE source of truth for the 13% HST rule on the WRITE side — the
 * store's auto-invoice path, the quote denormalizer, and the InvoiceDrill's
 * inline total/line-item editors all funnel through here so the three of them
 * can never round differently on the same dollar figure.
 *
 * Convention (matches the legacy schema the customer portal reads):
 *   total = the pre-tax subtotal exactly as supplied
 *   hst   = round-to-cents(total × rate), or 0 when includeHst is false
 *   grand = round-to-cents(total + hst) — what the customer actually pays
 *
 * Rounding happens on BOTH branches: `subtotal` is frequently a float sum of
 * line-item amounts, and an unrounded grand would persist sub-cent dust to
 * Firestore and then disagree with the rendered money string.
 *
 * THIS IS THE WRITE SIDE, AND IT IS WHAT FREEZES HISTORY. The `hst`/`grand`
 * it returns get stamped onto the invoice, so a document issued at 13% keeps
 * 13% forever no matter what the owner changes the rate to later. Preserve
 * that: never recompute an issued invoice's tax from the live rate.
 *
 * NOTE: several READ surfaces (InvoiceDrill, InvoicePublic, QuoteDrill,
 * QuotePublic, ReportsDrill) honour a per-document `hstRate` override that no
 * write path ever stamps — that is a separate, older inconsistency.
 *
 * @param {number} subtotal      Pre-tax amount. Coerced; NaN/null → 0.
 * @param {boolean} [includeHst] False for tax-exempt docs. Defaults true.
 * @param {number} [rate]        Tax rate as a fraction. Defaults to the
 *   compiled HST_RATE (0.13). Pass `hstRate()` from settings.svelte.js at the
 *   call site to honour the owner's override — see HST_RATE above for why
 *   this module cannot read it itself.
 * @returns {{ total: number, hst: number, grand: number }}
 */
export function invoiceTotals(subtotal, includeHst = true, rate = HST_RATE) {
  const sub = Number(subtotal) || 0;
  if (!includeHst) return { total: sub, hst: 0, grand: Math.round(sub * 100) / 100 };
  const r     = Number.isFinite(Number(rate)) ? Number(rate) : HST_RATE;
  const hst   = Math.round(sub * r * 100) / 100;
  const grand = Math.round((sub + hst) * 100) / 100;
  return { total: sub, hst, grand };
}

// ─── Invoice line items — SINGLE normalizer for every renderer ───
// The data holds three generations of line-item shapes:
//   • v2 items:      [{description, qty, rate, amount, kind}]
//   • legacy items:  [{desc, qty, price}]           (quote-converted)
//   • legacy shares: [{desc, qty, price}] as `lines`
// …and 56 of 109 real invoices have NO array at all — just `service`
// (+ total). Renderers that read only `it.description`/`it.rate` show
// blank rows/$0 for legacy shapes, and the missing-array invoices show
// no line items anywhere (drill preview, public share, legacy portal).
//
// normalizeInvoiceItems(inv) returns canonical rows for ANY of those
// shapes, or null when the invoice has no usable array — callers then
// fall back via invoiceFallbackLine(inv) which reads `service` FIRST
// (the field legacy invoices actually carry), then notes.
export function normalizeInvoiceItems(inv) {
  const arr = [inv?.items, inv?.lines, inv?.lineItems]
    .find(a => Array.isArray(a) && a.length > 0);
  if (!arr) return null;
  const rows = arr.map(it => {
    const qty    = Number(it?.qty ?? it?.quantity) || 1;
    const rate0  = Number(it?.rate ?? it?.price ?? it?.unit);
    const amt0   = Number(it?.amount ?? it?.total);
    const amount = Number.isFinite(amt0) && amt0 !== 0
      ? amt0
      : (Number.isFinite(rate0) ? qty * rate0 : 0);
    const rate   = Number.isFinite(rate0) && rate0 !== 0
      ? rate0
      : (qty ? amount / qty : amount);
    const row = {
      description: it?.description || it?.desc || it?.label || it?.name || '',
      qty,
      rate:   Math.round(rate * 100) / 100,
      amount: Math.round(amount * 100) / 100,
      kind:   it?.kind || 'item'
    };
    // `percent` is what tells a discount row apart from "$10 off" — without it
    // a normalized 10%-off row reads as a flat $10 and subtotalOf undercharges
    // the discount by whatever the real percentage was worth. Copied only when
    // truthy so every non-discount row (i.e. effectively all of them) keeps a
    // byte-identical shape — mintInvoiceShare spreads these straight into the
    // customer's share doc.
    if (it?.percent) row.percent = true;
    // A counted line's unit WORD ("per sq ft") so the customer reads "1,800
    // sq ft × $0.35". Only a string: some legacy rows used `unit` for a unit
    // PRICE (a number), which must never print as a word. Copied only when
    // present, like `percent`.
    if (typeof it?.unit === 'string' && /[a-z]/i.test(it.unit)) row.unit = it.unit.slice(0, 24);
    return row;
  }).filter(r => r.description || r.amount !== 0);
  return rows.length > 0 ? rows : null;
}
export function invoiceFallbackLine(inv) {
  const total = Number(inv?.total) || 0;
  return [{
    description: inv?.service || inv?.notes || 'Service',
    qty: 1, rate: total, amount: total, kind: 'item'
  }];
}

// ─── Line-item money — ONE rule for turning rows into a subtotal ───
// Companion to normalizeInvoiceItems: that function answers "what are the
// rows?", these answer "what do the rows add up to?".
//
// Four call sites used to carry their own inline `items.reduce(...)`:
//   store.denormalizeQuote · store.mintInvoiceShare ·
//   InvoiceDrill.recomputeAndSave · InvoiceDrill's preview + build-tab sums
// They disagreed on two axes:
//   • DISCOUNTS — the two store copies filtered kind==='discount' out of the
//     sum; the drill copies summed them IN (see the JSDoc on
//     subtotalBreakdown for why that is a live overcharge, not a rounding nit)
//   • RATE SPELLING — `it.rate` vs `it.rate ?? it.price`, so a legacy
//     quote-converted row priced in `price` summed as $0 on some surfaces
// Net effect: a DISCOUNTED invoice showed Sam one subtotal in the drill and
// the customer a different one on their share page. Nothing in the app should
// hand-roll a line-item reduce again — import subtotalOf.

/**
 * One row's line amount, in dollars, positive.
 *
 * Coercion is deliberately IDENTICAL to normalizeInvoiceItems' own per-row
 * math (same `??` chains, same "a truthy stamped amount wins, otherwise
 * qty × rate" rule), which buys the invariant:
 *
 *   subtotalOf(rawItems) === subtotalOf(normalizeInvoiceItems({ items: rawItems }))
 *
 * up to normalizeInvoiceItems' per-row cent rounding. That matters because
 * the four historical call sites are split — two sum RAW `inv.items` /
 * `quote.items`, two sum already-normalized rows — and they must not be able
 * to drift apart again.
 *
 * A stamped `amount` of exactly 0 intentionally falls through to qty × rate:
 * every original call site used `Number(it.amount) || …`, and real rows built
 * by the catalog/percent-discount paths carry `amount: 0` with the real value
 * in `rate`.
 *
 * @param {object} it Any line-item row: v2 (`amount`/`rate`/`qty`), legacy
 *   quote-converted (`price`), or share-doc (`total`/`quantity`) shaped.
 * @returns {number} Dollars. Unrounded — rounding belongs to invoiceTotals
 *   (cents on hst/grand) and to money()/moneyCents at the point of display.
 */
export function lineAmountOf(it) {
  const stamped = Number(it?.amount ?? it?.total);
  if (stamped) return stamped;
  const qty  = Number(it?.qty  ?? it?.quantity) || 1;
  const rate = Number(it?.rate ?? it?.price ?? it?.unit) || 0;
  return qty * rate;
}

/**
 * One DISCOUNT row's magnitude, in dollars, POSITIVE (i.e. `25` means "$25
 * off"). Callers subtract it; renderers print it with a leading minus.
 *
 * Two flavours, both written by QuoteDrill.addDiscount and carried verbatim
 * onto the invoice at quote→invoice conversion:
 *   • flat    { kind:'discount', rate:25, amount:25 }        → $25 off
 *   • percent { kind:'discount', percent:true, rate:10, amount:0 } → 10% off
 *
 * Percent rows are resolved against `gross` — the sum of the NON-discount
 * lines only — never against a running total, so two stacked percent
 * discounts each bite the same base instead of compounding. This matches
 * QuoteDrill/QuotePublic, which are the surfaces the customer actually saw
 * and accepted.
 *
 * @param {object} it     A row whose kind is 'discount'.
 * @param {number} gross  Sum of the non-discount rows, for percent discounts.
 * @returns {number} Positive dollars to subtract.
 */
export function discountValueOf(it, gross = 0) {
  if (it?.percent) return (Number(gross) || 0) * (Number(it?.rate ?? it?.price) || 0) / 100;
  return Number(it?.amount ?? it?.total) || Number(it?.rate ?? it?.price) || 0;
}

/**
 * Gross / discount / net breakdown for a set of line-item rows. Use this when
 * a surface needs to SHOW the discount as its own row (the builder totals
 * cards do); use subtotalOf when you just need the number.
 *
 * WHY DISCOUNT ROWS ARE EXCLUDED FROM THE ADDITIVE PASS
 * -----------------------------------------------------
 * A discount is stored as a POSITIVE magnitude, not a negative line. A "$25
 * off" row is literally `{ kind:'discount', rate:25, amount:25 }`. So a naive
 * `rows.reduce((s, it) => s + lineAmount(it), 0)` does not merely ignore the
 * discount — it CHARGES it, turning $25 off into $25 on, a $50 swing against
 * the customer. Percent discounts are worse: they carry `amount: 0, rate: 10`
 * meaning "10% off", and a naive sum adds a flat $10 that corresponds to
 * nothing at all.
 *
 * Excluding them from the additive pass and then subtracting their resolved
 * value is therefore the only reading that is correct in both directions. It
 * is also the only one that RECONCILES: quote→invoice conversion stamps
 * `inv.total` = the quote's NET subtotal, so a gross-only subtotal makes the
 * customer's share document fail its own arithmetic — subtotal + HST ≠ grand,
 * which is exactly the "where did the discount go?" call Sam has to field.
 *
 * Float note: with no discount rows present, `subtotal` is returned as the
 * bare accumulation — no Math.max, no subtraction — so it is bit-identical to
 * the plain reduce every call site ran before. That is what makes this swap
 * verifiably a no-op for the ~all of real data that carries no discounts.
 *
 * @param {Array<object>|null|undefined} rows Line-item rows, raw or normalized.
 * @returns {{ gross: number, discount: number, subtotal: number }}
 *   gross    — sum of non-discount lines
 *   discount — total positive discount to subtract
 *   subtotal — what to hand invoiceTotals(); floored at 0 so an over-large
 *              discount can never produce a negative bill (matches QuoteDrill)
 */
export function subtotalBreakdown(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let gross = 0;
  let discountRows = null;
  for (const it of list) {
    if ((it?.kind || 'item') === 'discount') { (discountRows ||= []).push(it); continue; }
    gross += lineAmountOf(it);
  }
  if (!discountRows) return { gross, discount: 0, subtotal: gross };
  let discount = 0;
  for (const it of discountRows) discount += discountValueOf(it, gross);
  return { gross, discount, subtotal: discount > 0 ? Math.max(0, gross - discount) : gross };
}

/**
 * THE subtotal of a set of line items — the pre-tax figure to hand
 * invoiceTotals(), to stamp as `total`, and to show as the document subtotal.
 * Thin alias for subtotalBreakdown(rows).subtotal; see that JSDoc for the
 * discount rule and the equivalence argument.
 *
 * @param {Array<object>|null|undefined} rows Raw or normalized line items.
 *   Null/undefined/empty → 0, so `subtotalOf(normalizeInvoiceItems(inv))` is
 *   safe on the 56-of-109 invoices that have no items array at all.
 * @returns {number} Pre-tax dollars, net of discounts, never negative.
 */
export function subtotalOf(rows) {
  return subtotalBreakdown(rows).subtotal;
}

/**
 * THE customer-facing value of a QUOTE, HST included. The quote-side twin of
 * invoiceDue(): one rule, so no surface can price the same proposal
 * differently from the drill Sam opens.
 *
 * Precedence, and the order is the whole point:
 *   1. `totalOverride` when it is a real number — the figure a human typed and
 *      the one QuoteDrill's hero, the customer's share page and the converted
 *      invoice all use. Checked FIRST because an override of exactly $0 (a
 *      freebie, a warranty re-do) is a legitimate answer, and a `grand`-first
 *      read resolves it to the stale computed grand instead.
 *   2. the stamped `grand` — written by store.denormalizeQuote on every save,
 *      from subtotalOf() + invoiceTotals(). Frozen at issue.
 *   3. computed from the lines through those same two helpers, at the
 *      document's own clamped rate.
 *
 * Step 3 is what stops a proposal hiding at zero. Four surfaces (ChaseQueue,
 * comms/ContextRail, Dashboard, ClientDrill) still hand-roll
 * `Number(q.grand) || Number(q.totalOverride) || 0`, which reads $0 for any
 * quote whose `grand` was never stamped — a quote written in the legacy app,
 * or one whose items have not been through a v2 save. A $4,000 proposal
 * sitting in the pipeline as $0 silently drops out of the pipeline totals, the
 * rail total and the amount ChaseQueue's own chase row carries. Import this
 * instead of writing that reduce again.
 *
 * @param {object} qt A quote row.
 * @returns {number} Dollars, HST included.
 */
export function quoteValue(qt) {
  if (qt?.totalOverride != null && Number.isFinite(Number(qt.totalOverride))) {
    return Number(qt.totalOverride);
  }
  const stamped = Number(qt?.grand);
  if (Number.isFinite(stamped) && stamped > 0) return stamped;
  const rows = Array.isArray(qt?.items) ? qt.items : (Array.isArray(qt?.lines) ? qt.lines : null);
  if (!rows || rows.length === 0) return 0;
  return invoiceTotals(subtotalOf(rows), qt?.includeHst !== false, hstRateOf(qt)).grand;
}

/**
 * WHAT ONE CLIENT IS WORTH — one function, so two screens cannot disagree.
 *
 * THE BUG THIS DELETES, which was live and daily: the Comms ContextRail
 * printed "Lifetime" as `ctxAllJobs.reduce(+j.total)` — every job, any
 * status, cancelled work included — and the button sitting DIRECTLY UNDER
 * that number opened ClientDrill, whose "lifetime" was
 * `filter(isJobDone && isJobPaid)`: money actually collected. Same word,
 * same customer, one tap apart, and the rail's figure was always the larger
 * by exactly the unpaid + cancelled work. "Jobs" had the same split: all
 * jobs on the rail, completed cleans in the drill.
 *
 * This is the same class of bug quoteValue() above exists to have already
 * fixed, and it is fixed the same way — not by editing the two expressions
 * until they agree today, but by deleting both and leaving ONE. Two
 * expressions that agree on the day they were written is how this happened.
 *
 * WHY THE TESTS ARE INJECTED. `isJobDone` / `isJobPaid` are the tolerant
 * truth-tests in pay.js (status OR completedAt; payStatus OR paid OR
 * paidAt — legacy data writes all three shapes). format.js IMPORTS NOTHING,
 * on purpose: pay.js imports this file, and the public customer document
 * chunk imports this file and must never pull the crew-pay tables in behind
 * it. So the two rules stay in pay.js and arrive as arguments — the same
 * move campaignsForPhone makes with `sidAt`, and it leaves this function
 * testable with no module graph at all.
 *
 * EVERY FIGURE IS NAMED, because the whole failure was one word meaning two
 * things. Read the field, not a synonym of it:
 *   booked      — every job on the books, any status. What was SOLD.
 *   collected   — done jobs marked paid. Money that actually ARRIVED.
 *   gap         — booked − collected: scheduled, unpaid and cancelled work.
 *                 Never label this "outstanding"; AR is invoiceDue over
 *                 unpaid invoices, and this is not that.
 *   jobs        — count of every job. cleans — count of DONE jobs.
 *   paidJobs    — the done+paid rows themselves, so a caller wanting an
 *                 average ticket divides by the same set it summed.
 *
 * @param {object[]} jobs Every job for ONE client, any status.
 * @param {(j:object)=>boolean} isDone pay.js isJobDone.
 * @param {(j:object)=>boolean} isPaid pay.js isJobPaid.
 * @returns {{booked:number,collected:number,gap:number,jobs:number,cleans:number,paidJobs:object[]}}
 */
export function clientLedger(jobs, isDone, isPaid) {
  const rows = Array.isArray(jobs) ? jobs : [];
  const done = typeof isDone === 'function' ? isDone : () => false;
  const paid = typeof isPaid === 'function' ? isPaid : () => false;
  let booked = 0, collected = 0, cleans = 0, jobCount = 0;
  const paidJobs = [];
  for (const j of rows) {
    if (!j) continue;
    jobCount++;
    const amt = Number(j.total) || 0;
    booked += amt;
    if (!done(j)) continue;
    cleans++;
    if (!paid(j)) continue;
    collected += amt;
    paidJobs.push(j);
  }
  return { booked, collected, gap: booked - collected, jobs: jobCount, cleans, paidJobs };
}

/**
 * Any stamp the data carries -> epoch milliseconds, or 0 when it is nothing.
 * ISO strings, bare days, epoch numbers, Date objects and Firestore
 * Timestamps (toMillis / seconds) all land here; the drills read paidAt in
 * every one of those shapes. 0, never NaN, so a caller can `||` past it.
 *
 * @param {*} v
 * @returns {number}
 */
export function stampMs(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : 0;
  }
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isFinite(t) ? t : 0;
  }
  try {
    if (typeof v.toMillis === 'function') {
      const t = v.toMillis();
      return Number.isFinite(t) ? t : 0;
    }
    if (typeof v.toDate === 'function') {
      const t = v.toDate()?.getTime();
      return Number.isFinite(t) ? t : 0;
    }
    if (typeof v.seconds === 'number') return v.seconds * 1000;
  } catch {}
  return 0;
}

/**
 * The newest invoice for ONE client that was marked paid inside the window
 * (three weeks by default) — the "money that arrived" fact a conversation
 * thread never learns on its own. The operator chases a bill in a thread for
 * weeks, the e-transfer lands, and the rail keeps reading "Owed $285" unless
 * something surfaces the payment; this is that read.
 *
 * `isPaid` is injected (pay.js isInvoicePaid) because pay.js imports this
 * file and a format.js -> pay.js import would cycle. Recency is paidAt when
 * stamped, else the invoice date, so a legacy row marked paid without a
 * timestamp still counts by its own day.
 *
 * @param {number|string} clientId
 * @param {object[]} invoices every invoice, any client
 * @param {(inv:object)=>boolean} isPaid pay.js isInvoicePaid
 * @param {number} [now] epoch ms
 * @param {number} [windowMs] how far back counts as recent
 * @returns {{inv:object, paidAt:number}|null} paidAt is epoch ms
 */
export function recentPaymentFor(clientId, invoices, isPaid, now = Date.now(), windowMs = 21 * 864e5) {
  if (clientId == null || clientId === '') return null;
  const paid = typeof isPaid === 'function' ? isPaid : () => false;
  const cid = String(clientId);
  let best = null;
  for (const i of (Array.isArray(invoices) ? invoices : [])) {
    if (!i || i.clientId == null || String(i.clientId) !== cid || !paid(i)) continue;
    const ms = stampMs(i.paidAt) || stampMs(i.date);
    if (!ms || now - ms > windowMs) continue;
    if (!best || ms > best.paidAt) best = { inv: i, paidAt: ms };
  }
  return best;
}

export const compactNum  = (n) => {
  const v = Number(n) || 0;
  // Millions get their own letter: a big commercial week read "6301k".
  if (Math.abs(v) >= 999500) return (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M';
  if (Math.abs(v) >= 1000) return (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k';
  return String(v);
};

export function todayISO() {
  const d = new Date();
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

// THE DATE LAW, in one place. A calendar day in this app is the day the
// OPERATOR'S PHONE shows — the day the crew turned up, the day the money
// moved. It is never "whatever day UTC happens to be on". Same parts todayISO
// uses above, so a value coerced here and a value stamped there can never
// disagree about which day it is.
function localDayOf(d) {
  if (!(d instanceof Date) || !Number.isFinite(d.getTime())) return '';
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

// Coerce any date-ish input into a YYYY-MM-DD string. Accepts:
//   - 'YYYY-MM-DD'
//   - 'YYYY-MM-DDTHH:mm:ssZ' (ISO)
//   - Firestore Timestamp objects ({ toDate() } or { seconds })
//   - Date instances
//   - undefined / null / '' → ''
// Reason: legacy data has paidAt / lastEditedAt as either strings or
// Firestore Timestamp objects. Calling `.slice(0,10)` on a Timestamp
// throws TypeError and tears down whatever drill is rendering.
//
// THE SPLIT THAT MATTERS — this is the app's ONE date coercer and it feeds
// money surfaces (mintInvoiceShare's customer receipt date, ReportsDrill's HST
// remittance date, OwnerDrill's collection spans, ClientDrill's statement):
//
//   · An INSTANT (a Date, a Firestore Timestamp, or a string carrying a
//     HH:MM time) is a moment on a clock. It resolves to the LOCAL calendar
//     day. Every paidAt in the system is `new Date().toISOString()`, so a
//     payment settled at 8pm EDT is stored as tomorrow-in-UTC — slicing that
//     string printed the customer a receipt dated the next day, and shifted
//     that dollar into the wrong HST quarter on Dec 31.
//   · A BARE DAY ('2026-08-02', or any string with no time component) is
//     ALREADY a calendar day with no timezone attached. It passes through
//     untouched. Re-parsing it would land on UTC midnight and slide the day
//     BACKWARDS everywhere west of Greenwich — the same bug, mirrored.
//
// daysSince() and isoOffsetDays() below anchor bare days to LOCAL noon for
// exactly this reason; toDateString was the outlier. If a caller genuinely
// wants the UTC day (nothing in the app does today), toUtcDateString is the
// explicit way to ask for it.
export function toDateString(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    // No clock in the string → it is already a calendar day. Untouched.
    if (!/\d{1,2}:\d{2}/.test(val)) return val.slice(0, 10);
    const t = Date.parse(val);
    // Unparseable-but-timey falls back to the historical slice rather than
    // returning '' — a drill showing a weird string beats a drill showing
    // nothing where a date belongs.
    return Number.isFinite(t) ? localDayOf(new Date(t)) : val.slice(0, 10);
  }
  if (val instanceof Date)                return localDayOf(val);
  if (typeof val.toDate === 'function')   return localDayOf(val.toDate());
  if (typeof val.toMillis === 'function') return localDayOf(new Date(val.toMillis()));
  if (typeof val.seconds === 'number')    return localDayOf(new Date(val.seconds * 1000));
  return '';
}

// The UTC day of an instant. The ESCAPE HATCH from toDateString's local-day
// contract, for anything that must line up with a UTC-keyed external system
// (a bank statement cut in UTC, a provider's daily export). NOTHING in the app
// calls this today, and a new caller should have to justify itself: if it is a
// day a human in a small town experienced, it is toDateString.
export function toUtcDateString(val) {
  if (!val) return '';
  let t;
  if (typeof val === 'string')                 t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(val) ? val + 'T00:00:00Z' : val);
  else if (val instanceof Date)                t = val.getTime();
  else if (typeof val.toDate === 'function')   t = val.toDate()?.getTime();
  else if (typeof val.toMillis === 'function') t = val.toMillis();
  else if (typeof val.seconds === 'number')    t = val.seconds * 1000;
  else                                         t = NaN;
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '';
}

/** A whole-day gap in words: 0 → "Today", 1 → "Yesterday", 5 → "5 days ago".
 *  "0d ago" on a client seen this morning read as a glitch. */
export function daysAgo(n) {
  const d = Math.max(0, Math.round(Number(n) || 0));
  return d === 0 ? 'Today' : d === 1 ? 'Yesterday' : `${d} days ago`;
}
/** "1 day" / "4 days". */
export function inDays(n) {
  const d = Math.max(0, Math.round(Number(n) || 0));
  return d === 1 ? '1 day' : `${d} days`;
}

/** How to greet this person, from whatever the record actually holds:
 *  "Hal Whitmore" → "Hal". Texts open "Hi {name}," and a full name there
 *  reads as a mail merge. */
export function greetName(name) {
  const s = String(name || '').trim();
  if (!s || s.includes('@')) return 'there';
  const parts = s.split(/\s+/);
  const t = parts[0].replace(/[,.]+$/, '');
  // "Mrs. McCrae" — the first token is a title, not a name. Greeting her as
  // "Hi Mrs" is worse than the broken mail merge it looks like, so a titled
  // record keeps the title AND the surname: "Hi Mrs. McCrae".
  if (/^(mr|mrs|ms|miss|mx|dr|prof|rev|sir|fr|capt|sgt)$/i.test(t)) {
    const rest = parts.slice(1).join(' ').replace(/[,.]+$/, '');
    return rest ? parts[0].replace(/,+$/, '') + ' ' + rest : 'there';
  }
  // Address-shaped records ("141 Craigleith Road") and percentage-suffixed
  // names ("Karen Donahue 30%") are real rows in this book. A greeting built
  // from one reads as a mail merge that broke, which is worse than 'there'.
  if (!t || /^\d/.test(t) || t.length < 2) return 'there';
  return t;
}

/** The greeting for a client record: a company is "there", never "Hi Harbour". */
export function greetClient(c, fallbackName = '') {
  if (c?.type === 'commercial') return 'there';
  return greetName(c?.name || fallbackName);
}

/** relativeDay() for the middle of a sentence: "opened today", "sent
 *  yesterday", but "opened Sat, Oct 17" — lower-casing the whole thing
 *  made "sat, oct 17". */
export function dayInSentence(input) {
  const d = relativeDay(input);
  return /^(Today|Tomorrow|Yesterday)$/.test(d) ? d.toLowerCase() : d;
}

// relativeDay runs for every row of every list (inbox, schedule, money), and
// toLocaleDateString builds a fresh formatter each call — it was the single
// biggest cost of drawing a 250-conversation inbox. The answer only depends
// on (day, today), so it's remembered; the cache resets when the day turns.
const _relDayCache = new Map();
let _relDayFor = '';
export function relativeDay(input) {
  const ds = toDateString(input);
  if (!ds) return '';
  const today = todayISO();
  if (ds === today) return 'Today';
  if (_relDayFor !== today) { _relDayCache.clear(); _relDayFor = today; }
  const hit = _relDayCache.get(ds);
  if (hit !== undefined) return hit;
  const out = relativeDayUncached(ds, today);
  if (_relDayCache.size > 4000) _relDayCache.clear();
  _relDayCache.set(ds, out);
  return out;
}
function relativeDayUncached(ds, today) {
  const d1 = new Date(ds + 'T12:00:00');
  const d0 = new Date(today + 'T12:00:00');
  if (isNaN(d1.getTime())) return '';
  const diff = Math.round((d1 - d0) / 86_400_000);
  if (diff === 1)  return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff > 1 && diff < 7) return d1.toLocaleDateString('en-CA', { weekday: 'long' });
  // Another year says so: "Fri, Aug 1" read as this August for an invoice
  // from last year.
  const otherYear = d1.getFullYear() !== d0.getFullYear();
  return d1.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', ...(otherYear ? { year: 'numeric' } : {}) });
}

/**
 * A moment as a person reads it: "Thu, Sep 10, 9:00 a.m." (en-CA). The one
 * spelling for "when" on a reminder stamp, a scheduled send, a delivery
 * receipt — so the composer, the bubble and the inbox row can never disagree
 * about the same instant. Accepts anything Date can parse; '' when it cannot.
 *
 * @param {string|number|Date} v
 * @returns {string}
 */
export function fmtWhen(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-CA', {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit'
  });
}

export function fmtTime(t) {
  if (!t) return '';
  const [hh, mm = '00'] = String(t).split(':');
  const h = parseInt(hh, 10);
  const ampm = h >= 12 ? 'pm' : 'am';
  const h12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return h12 + (mm === '00' ? '' : ':' + mm) + ampm;
}

// A stored calendar day ("2026-10-06") as a person reads it: "Tue, Oct 6,
// 2026". Editable date fields showed the raw ISO string until tapped.
export function dayLabel(iso) {
  const s = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return iso ? String(iso) : '';
  const d = new Date(s + 'T12:00:00');
  if (isNaN(d.getTime())) return s;
  return d.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

/** A ledger row's day: "Oct 6", or "Oct 6, 2025" outside this year. The rows
 *  that listed jobs and invoices by date printed "2026-10-06" in mono. */
export function shortDate(iso) {
  const s = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return iso ? String(iso) : '';
  const d = new Date(s + 'T12:00:00');
  if (isNaN(d.getTime())) return s;
  const otherYear = d.getFullYear() !== new Date().getFullYear();
  return d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', ...(otherYear ? { year: 'numeric' } : {}) });
}

/** A span of days in words: "Jan 1 – Oct 7, 2026", "Dec 1, 2025 – Jan 31,
 *  2026", "From Jan 1, 2026", "Up to Oct 7, 2026". A pay statement printed
 *  "2026-01-01 → 2026-10-07". Either end may be blank (an open end). */
export function dateRange(from, to) {
  const day = (iso) => {
    const s = String(iso || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const d = new Date(s + 'T12:00:00');
    return isNaN(d.getTime()) ? null : d;
  };
  const md = (d) => d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
  const mdy = (d) => d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
  const a = day(from), b = day(to);
  if (a && b) return a.getFullYear() === b.getFullYear() ? `${md(a)} – ${mdy(b)}` : `${mdy(a)} – ${mdy(b)}`;
  if (a) return `From ${mdy(a)}`;
  if (b) return `Up to ${mdy(b)}`;
  return 'All time';
}

// The wall-clock time of a MOMENT (a Date, ISO string or ms), in the same
// one style fmtTime() gives a booked HH:MM: "6:30pm", "9am". Stamps used
// toLocaleTimeString('en-CA'), which reads "6:30 p.m." — so a job sheet said
// "Today · 6:30pm" in its header and "11:45 p.m." in its own activity list.
export function clockTime(input) {
  const d = input instanceof Date ? input : new Date(input);
  if (isNaN(d.getTime())) return '';
  return fmtTime(d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'));
}

// Whole CALENDAR days between `iso` and today. Accepts the same date-ish
// inputs as toDateString (YYYY-MM-DD strings, full ISO timestamps, Date,
// Firestore Timestamps). A bare YYYY-MM-DD is anchored to LOCAL noon, and
// "now" is anchored to local noon today, so the result is a stable integer
// regardless of the current time of day — the whole app counts in calendar
// days, not elapsed hours. Negative when `iso` is in the future (used for
// quote-expiry countdowns). Returns Infinity for missing/unparseable input so
// age/staleness callers can use a fixed threshold (`age >= 7`, `age > 330`)
// without a separate branch; call sites that need a "no history" sentinel
// test Number.isFinite() instead of comparing to null.
export function daysSince(iso) {
  if (!iso) return Infinity;
  let t;
  if (typeof iso === 'string') {
    // Bare date → local noon so the diff is a whole-day integer; full
    // timestamps (with a time component) parse as-is.
    const s = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso + 'T12:00:00' : iso;
    t = Date.parse(s);
  }
  else if (iso instanceof Date)                t = iso.getTime();
  else if (typeof iso.toMillis === 'function') t = iso.toMillis();
  else if (typeof iso.seconds === 'number')    t = iso.seconds * 1000;
  else                                         t = NaN;
  if (!Number.isFinite(t)) return Infinity;
  // Re-anchor to LOCAL NOON on the calendar day the input fell on. Bare dates
  // already arrive at local noon above, so this only moves INSTANTS — and it
  // is what makes the count exact rather than approximately right. Without it
  // an instant near local midnight sat ~11.5h from today's noon, which rounds
  // correctly on 363 days a year and wrongly on the two DST transitions, where
  // the gap becomes 12.5h and a payment made at 00:30 this morning reads as
  // "1 day ago". Noon-to-noon is 23h or 25h across a transition, both of which
  // round to a whole day, which is the whole reason this function anchors at
  // noon in the first place.
  const at = new Date(t);
  at.setHours(12, 0, 0, 0);
  const todayNoon = new Date();
  todayNoon.setHours(12, 0, 0, 0);
  return Math.round((todayNoon.getTime() - at.getTime()) / 86_400_000);
}

// ─── Payment terms ────────────────────────────────────────────────────────
// An invoice is DUE on its issue date + NET_DAYS, and OVERDUE from the day
// after. This constant used to live privately inside InvoicePublic, which
// computed "days past due" correctly, while the invoice drill and the
// Dashboard each counted days since ISSUE and printed that number as
// "overdue". Measured on one real invoice: issued June 15, due June 29 — the
// customer's own document said "Overdue · 76 days" and the drill header,
// on the same record, said "90d overdue". Two weeks of lateness that did not
// happen, on the screen Sam reads before chasing someone for money.
export const NET_DAYS = 14;

/** Whole days past an invoice's due date. Positive means late; zero or
 *  negative means still inside terms. Returns null for an undated invoice,
 *  because daysSince() answers Infinity there and "Infinity days overdue" is
 *  not a fact anyone should read. */
export function daysPastDue(issueDate) {
  const age = daysSince(issueDate);
  return Number.isFinite(age) ? age - NET_DAYS : null;
}

// Human "x ago" string. Matches the legacy-style ladder used in the
// dashboard activity feed and the lead-drill "Last touch" subtitle.
export function timeAgo(iso, nowMs = Date.now()) {
  const t = typeof iso === 'string' ? Date.parse(iso) :
            typeof iso === 'number' ? iso :
            iso instanceof Date ? iso.getTime() :
            iso?.toMillis ? iso.toMillis() : NaN;
  if (!Number.isFinite(t)) return '';
  // In words — "1w ago" / "3h ago" read as shorthand beside dates that say
  // "Wed, Oct 7". `nowMs` lets a ticking clock keep a feed fresh.
  const m = Math.round((nowMs - t) / 60_000);
  if (m < 1)  return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? 'an hour ago' : h + ' hours ago';
  const d = Math.round(h / 24);
  if (d < 7)  return d === 1 ? 'yesterday' : d + ' days ago';
  if (d < 30) { const w = Math.round(d / 7); return w === 1 ? 'a week ago' : w + ' weeks ago'; }
  const mo = Math.round(d / 30);
  return mo === 1 ? 'a month ago' : mo + ' months ago';
}

// Shift an ISO date by N days. Used in calendar offset, recurring scheduler,
// 14-day forecast, etc. — keeps the legacy noon-anchored math in one place.
export function isoOffsetDays(iso, days) {
  const base = String(iso || todayISO()).slice(0, 10);
  const d = new Date(base + 'T12:00:00');
  d.setDate(d.getDate() + Number(days || 0));
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

// E.164 helper for tel:/sms: hrefs. Wraps comms.normalizePhone without
// importing comms here (format.js stays dependency-free, comms imports
// format.js — avoid the cycle). 10-digit numbers get +1; 11-digit numbers
// starting with 1 get +; anything else passes through as-is with a + prefix.
export function toE164(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return d ? '+' + d : '';
}

// Display formatting for phone numbers — "(705) 555-0331". Lives HERE, not
// in comms.svelte.js, because the customer-facing public chunk
// (QuotePublic/InvoicePublic) renders phones and must not pull comms — whose
// store import drags the whole admin data layer into the public graph.
// comms.svelte.js re-exports this for its existing admin callers.
export function formatPhone(p) {
  if (!p) return '';
  const d = String(p).replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) return `(${d.slice(1,4)}) ${d.slice(4,7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}`;
  return p;
}

/**
 * Who a person record is, for a label: their name, else their number, else
 * their email, else `fallback`. A lead from a quick "New lead" or a call
 * often has only a phone — "Unnamed lead" told the office nothing it could
 * act on; "(705) 555-0143" is someone to call.
 */
/**
 * How a payment method reads to a person: 'etransfer' → 'e-transfer'.
 * Stored values stay as they are (they're data); only the words change.
 */
const PAY_METHOD_WORDS = { etransfer: 'e-transfer', 'e-transfer': 'e-transfer', cash: 'cash', cheque: 'cheque', check: 'cheque', card: 'card', stripe: 'card' };
export function payMethodLabel(m) {
  const k = String(m || '').trim().toLowerCase();
  return PAY_METHOD_WORDS[k] || k;
}

export function whoLabel(r, fallback = 'No name yet') {
  const name = String(r?.name || '').trim();
  if (name) return name;
  if (r?.phone) return formatPhone(r.phone);
  const email = String(r?.email || '').trim();
  return email || fallback;
}

// ── Settings-value coercion, string kinds ────────────────────────────────
// These live HERE — the one dependency-free module — because BOTH
// settings.svelte.js (which imports store) and business.js (which must stay a
// leaf so the customer-facing public chunk can import it) need the identical
// rules. settings.svelte.js re-exports them, so the two layers can never
// disagree about what a valid string is.

/** Trimmed non-empty single-line string, ≤ 200 chars. Else null. */
export function coerceText(v) {
  if (v == null || typeof v === 'object') return null;
  const s = String(v).replace(/[\r\n\t]+/g, ' ').trim();
  if (!s || s.length > 200) return null;
  return s;
}

/**
 * An absolute http(s) URL, normalised.
 *
 * Protocol allow-list, not a blocklist: this value ends up in an href and in
 * outbound SMS bodies (the review ask), so `javascript:` / `data:` must never
 * survive validation.
 */
export function coerceUrl(v) {
  if (v == null || typeof v === 'object') return null;
  const s = String(v).trim();
  if (!s || s.length > 500) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  return u.toString();
}

// Avatar helpers shared by Crew/Cleaner/Comms/Calendar etc. Stable per-name
// color from a tiny string hash; reasonable 2-letter initials. Both used to
// live as inline duplicates in 6+ files.
//
// Palette is intentionally low-saturation, deep-tone — the bright neons we
// had before (cyan/lime/red) clashed with the dark UI and read as toy-like.
// Pro CRMs (Linear, Pulse, Stripe) use muted brand-y tones for avatars so
// the data stays the visual hero, not the chrome.
//
// IMPORTANT: returns a single CSS color string (not a gradient) — the value
// feeds avatar fills and other CSS `background:`/`color:` slots directly, so
// anything other than a plain hex/named color breaks those consumers. There is
// no gradient variant and there must not be one: CARBON law is flat muted-slate
// avatar fills, no gradients anywhere.
// Chroma diet (2026-07-08): the old 600-level Tailwind fills turned every
// list into a bag of Skittles. Same 12 hue slots (hash stability preserved
// — nobody's avatar changes hue, only intensity), desaturated to slate-tinted
// versions that sit INTO the dark surface instead of on top of it.
const AVATAR_COLORS = [
  '#4a4f8c',  // indigo, muted
  '#5f4a8c',  // violet, muted
  '#3d6b7d',  // cyan, muted
  '#3d7261',  // emerald, muted
  '#7d6140',  // amber, muted
  '#7d4359',  // rose, muted
  '#3d5580',  // blue, muted
  '#476b4a',  // green, muted
  '#7d4a44',  // red, muted
  '#59477d',  // purple, muted
  '#3d6b66',  // teal, muted
  '#7d5340'   // orange, muted
];
function hashIndex(s) {
  let h = 0;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(h) % AVATAR_COLORS.length;
}
export function colorFor(s) {
  return AVATAR_COLORS[hashIndex(s)];
}
export function initials(s) {
  if (!s) return '?';
  const p = String(s).trim().split(/\s+/);
  // First CODE POINT, not first code unit: a name that starts with an emoji
  // would otherwise yield half a surrogate pair, which renders as a broken
  // glyph and makes encodeURIComponent() throw.
  const first = (w) => (w ? [...w][0] : '') || '';
  return ((first(p[0]) || '?') + first(p[1])).toUpperCase();
}

// Display-case a crew name from raw data. Legacy data has 'duk'/'DUK'/'Duk'
// stored interchangeably; this collapses every variant to title-case so the
// chip / pill always reads cleanly. Use this any time you render a cleaner
// name pulled directly from `j.cleaner` etc., to avoid the lowercase 'duk'
// dotting the UI alongside the canonical 'Duk'.
export function displayCleaner(s) {
  if (s == null) return '';
  const t = String(s).trim();
  if (!t) return '';
  // Already mixed-case like 'Me (Owner)' or 'Ian - Online' — preserve.
  if (/[A-Z]/.test(t) && /[a-z]/.test(t)) return t;
  // Title-case each whitespace-separated segment.
  return t.split(/(\s+)/).map(seg => {
    if (/^\s+$/.test(seg) || !seg) return seg;
    return seg.charAt(0).toUpperCase() + seg.slice(1).toLowerCase();
  }).join('');
}
