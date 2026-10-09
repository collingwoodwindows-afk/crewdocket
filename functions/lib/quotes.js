// Quote money and the accept rules — the pure half of quoteAccept.
//
// Copied VERBATIM from CWC Pro's live quoteAccept helpers (only comments that
// named people were neutralised): these functions mirror, line for line, how
// the customer's page (app/src/lib/QuotePublic.svelte and format.js) prices a
// quote, and the point of the accept endpoint is that the number it records is
// the number the customer read. Change one side, change the other.
//
// Nothing here reads a request price as truth: amounts are computed from the
// stored quote, and a request-supplied figure can only make an accept FAIL
// (reconcileAcceptTotal).

'use strict';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Mirrors format.hstRateOf. A rate is usable only as a real number in
// 0..0.5; NaN, a percent-shaped 13 and a missing field all fall back to the
// compiled 13%. A legitimate 0 (tax-exempt override) IS honoured.
const QUOTE_HST_RATE = 0.13;
function quoteHstRate(q) {
  const n = Number(q?.hstRate);
  return (Number.isFinite(n) && n >= 0 && n <= 0.5) ? n : QUOTE_HST_RATE;
}

// Mirrors format.lineAmountOf. A TRUTHY stamped amount wins; otherwise
// qty × rate, across every field-name generation in the data.
function quoteLineAmount(it) {
  const stamped = Number(it?.amount ?? it?.total);
  if (stamped) return stamped;
  const qty = Number(it?.qty ?? it?.quantity) || 1;
  const rate = Number(it?.rate ?? it?.price ?? it?.unit) || 0;
  return qty * rate;
}

// Mirrors format.discountValueOf. Discount rows carry POSITIVE magnitudes
// and are SUBTRACTED; percent rows resolve against the supplied gross, so two
// stacked percentages each bite the same base rather than compounding.
function quoteDiscountValue(it, gross) {
  if (it?.percent) {
    return (Number(gross) || 0) * (Number(it?.rate ?? it?.price) || 0) / 100;
  }
  return Number(it?.amount ?? it?.total) || Number(it?.rate ?? it?.price) || 0;
}

function isQuoteDiscountRow(it) {
  return (it?.kind || "item") === "discount";
}

// Mirrors format.subtotalBreakdown. Discount rows are excluded from the
// additive pass and then subtracted — summing them additively does not merely
// ignore a discount, it CHARGES it. No intermediate rounding: the page rounds
// only hst and grand, and rounding earlier drifts by a cent on long quotes.
function quoteSubtotalParts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const discountRows = [];
  let gross = 0;
  for (const it of list) {
    if (!it) continue;
    if (isQuoteDiscountRow(it)) { discountRows.push(it); continue; }
    gross += quoteLineAmount(it);
  }
  if (discountRows.length === 0) return {gross, discount: 0, subtotal: gross};
  let discount = 0;
  for (const it of discountRows) discount += quoteDiscountValue(it, gross);
  return {
    gross,
    discount,
    // Floored at 0 — an over-large discount can never produce a negative bill.
    subtotal: discount > 0 ? Math.max(0, gross - discount) : gross,
  };
}

// Mirrors format.invoiceTotals.
function quoteTaxTotals(subtotal, withHst, rate) {
  const sub = Number(subtotal) || 0;
  if (!withHst) return {subtotal: sub, hst: 0, grand: r2(sub)};
  const hst = r2(sub * rate);
  return {subtotal: sub, hst, grand: r2(sub + hst)};
}

// ── Tier / add-on line shapes — mirrors QuotePublic's module script ──────
// A flagged line's rate/amount are DERIVED, not authoritative: an inactive
// tier or add-on row is persisted as rate:0/amount:0 with its menu price
// parked in `optRate`. Reading the stamped 0 is why a ticked add-on that was
// not already selected billed nothing.
const QUOTE_TIER_KEYS = ["good", "better", "best"];

function isQuoteOptionLine(it) {
  return it?.optional === true && !isQuoteDiscountRow(it);
}
function isQuoteTierLine(it) {
  return !!it && QUOTE_TIER_KEYS.includes(it.tier) &&
    !isQuoteDiscountRow(it) && it.optional !== true;
}
// Mirrors QuotePublic.menuRateOf — optRate wins for flagged lines so an
// inactive row's zeroed rate can never be mistaken for its price.
function quoteMenuRate(it) {
  const r = Number(it?.optRate);
  if (Number.isFinite(r)) return r;
  return Number(it?.rate ?? it?.price) || 0;
}

// Mirrors QuotePublic.quoteTierKeys / activeTierOf. The stamped
// q.selectedTier wins when its lines exist; otherwise the package whose lines
// carry money (bundle share docs copy items but not selectedTier); otherwise
// the first package present. Null when the quote has no tier lines at all.
function quoteTierKeysOf(items) {
  const list = Array.isArray(items) ? items : [];
  const present = new Set();
  for (const it of list) if (isQuoteTierLine(it)) present.add(it.tier);
  return QUOTE_TIER_KEYS.filter((k) => present.has(k));
}
function activeQuoteTier(q, items) {
  const keys = quoteTierKeysOf(items);
  if (keys.length === 0) return null;
  if (keys.includes(q?.selectedTier)) return q.selectedTier;
  const list = Array.isArray(items) ? items : [];
  const live = keys.find((k) => list.some((it) =>
    isQuoteTierLine(it) && it.tier === k &&
    ((Number(it.rate) || 0) !== 0 || (Number(it.amount) || 0) !== 0)));
  return live || keys[0];
}

// The identity an optional line answers to when the customer ticks it. This
// is the contract with the public page: send back `key`, falling back to
// `id`, falling back to the description string.
function optionalLineKey(it) {
  return String(it?.key ?? it?.id ?? it?.description ?? "");
}

// Mirrors QuotePublic.activeQuoteItems: the rows a given selection actually
// bills, MENU-priced, so a drifted doc still prices the way the page does.
// `addOnKeys === null` means "read the persisted `selected` flags" — that is
// the DEFAULT configuration, i.e. the one the stamped grand was computed from.
// An array (even an empty one) is the customer's explicit, complete tick set.
function activeQuoteRows(items, tier, addOnKeys) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  for (const it of list) {
    if (!it) continue;
    if (!isQuoteDiscountRow(it)) {
      if (isQuoteTierLine(it) && it.tier !== tier) continue;
      if (isQuoteOptionLine(it)) {
        const on = addOnKeys
          ? addOnKeys.includes(optionalLineKey(it))
          : it.selected === true;
        if (!on) continue;
      }
    }
    if (isQuoteTierLine(it) || isQuoteOptionLine(it)) {
      const qty = Number(it.qty) || 1;
      const rate = quoteMenuRate(it);
      out.push({...it, rate, amount: qty * rate});
    } else {
      out.push(it);
    }
  }
  return out;
}

// sel: { optionKey, addOns, tier } — all validated by validateSelection.
// Pass {} for the DEFAULT/persisted configuration (the baseline the stamped
// grand and the customer's snapshot were computed from).
function computeQuoteMoney(q, sel) {
  const s = sel || {};
  const items = Array.isArray(q?.items) ? q.items : [];
  const hstRate = quoteHstRate(q);
  const withHst = q?.includeHst !== false;
  const addOnKeys = Array.isArray(s.addOns) ? s.addOns : null;

  // Chosen package on the q.options channel (a separate vocabulary from the
  // items-level `tier` flags below — see validateSelection). Its `grand` is
  // stored tax-in; when absent, compute from the option's own items.
  const opt = s.optionKey && Array.isArray(q?.options)
    ? q.options.find((o) => o && String(o.key ?? o.label) === s.optionKey)
    : null;

  let total;
  if (opt) {
    const ticked = items.filter((it) => isQuoteOptionLine(it) && (addOnKeys
      ? addOnKeys.includes(optionalLineKey(it))
      : it.selected === true));
    // Menu-priced, for the same reason activeQuoteRows is: an inactive add-on
    // carries a zeroed rate/amount with its real price in optRate.
    const tickedNet = ticked.reduce(
      (sum, it) => sum + (Number(it.qty) || 1) * quoteMenuRate(it), 0);
    const g = Number(opt.grand);
    let base;
    if (Number.isFinite(g) && g > 0) {
      base = g;
    } else {
      const parts = quoteSubtotalParts(Array.isArray(opt.items) ? opt.items : []);
      base = quoteTaxTotals(parts.subtotal, withHst, hstRate).grand;
    }
    // The package total already carries its own tax, so the add-ons are taxed
    // separately rather than folded into a second gross.
    total = r2(base + tickedNet + (withHst ? r2(tickedNet * hstRate) : 0));
  } else if (q?.totalOverride != null) {
    // Parity with QuotePublic: an override IS the grand, full stop. The page
    // hides the package/add-on choosers whenever an override is in play
    // (`interactive` requires totalOverride == null), so the customer cannot
    // have ticked anything on top of it — the old "add-ons ride on top" rule
    // billed persisted-selected add-ons the customer never re-agreed to.
    // `!= null` with a `|| 0` coercion, not a finiteness test: that is the
    // page's own rule, and an override of exactly $0 (a freebie / warranty
    // re-do) is a legitimate answer.
    total = r2(Number(q.totalOverride) || 0);
  } else if (items.length > 0) {
    const tier = s.tier != null ? s.tier : activeQuoteTier(q, items);
    const parts = quoteSubtotalParts(activeQuoteRows(items, tier, addOnKeys));
    total = quoteTaxTotals(parts.subtotal, withHst, hstRate).grand;
  } else {
    // Legacy rows with no items array — the stamped grand is all there is,
    // and it is also exactly what the customer's page shows: PublicApp pins
    // the displayed figure to the snapshot's grand via totalOverride whenever
    // the rows it can reconstruct don't reach it (PublicApp.svelte:184-195).
    total = r2(Number(q?.grand) || Number(q?.totalOverride) || 0);
  }

  // Deposit ladder — same precedence as the page (QuotePublic depositAmt): a
  // stamped PERCENTAGE wins so the deposit moves with an upgraded total, and
  // only then the flat stamped amount. The old order was inverted, so a quote
  // carrying both billed a deposit computed for a different configuration.
  const depositPct = Number(q?.depositPct) || 0;
  const deposit = depositPct > 0
    ? r2(total * depositPct / 100)
    : r2(Number(q?.deposit) || 0);
  const hasLadder = deposit > 0 && deposit < total;
  return {
    total,
    deposit: hasLadder ? deposit : 0,
    balance: hasLadder ? r2(total - deposit) : 0,
    hasLadder,
  };
}

// ── Selection validation ────────────────────────────────────────────────
// Everything the customer ticked is validated against what the QUOTE
// actually carries — unknown keys are silently dropped, so nothing
// customer-typed lands on the quote doc except their name (clamped) and the
// decline note (clamped). A request cannot invent an option, a price, or a
// field the quote never offered.
function validateSelection(q, body) {
  const sel = {optionKey: null, addOns: [], tier: null};
  const rawKey = typeof body?.optionKey === "string" ? body.optionKey.slice(0, 80) : "";
  if (rawKey && Array.isArray(q?.options)) {
    const hit = q.options.find((o) => o && String(o.key ?? o.label) === rawKey);
    if (hit) sel.optionKey = String(hit.key ?? hit.label);
  }
  const rawAdd = Array.isArray(body?.addOns) ? body.addOns.slice(0, 24) : [];
  const optionalKeys = (Array.isArray(q?.items) ? q.items : [])
    .filter((it) => it && it.optional === true)
    .map(optionalLineKey);
  for (const a of rawAdd) {
    const key = String(a == null ? "" : a).slice(0, 160);
    if (optionalKeys.includes(key) && !sel.addOns.includes(key)) sel.addOns.push(key);
  }
  // The items-level package the customer chose. QuoteDrill encodes tiers as
  // `tier` flags ON THE LINES, not as q.options entries, so for those quotes
  // the page can only report the choice through its audit copy
  // (`body.selection.tier` — QuotePublic serverTierKey returns null when
  // q.options is absent). This is a SELECTION, not a price: it is validated
  // against the tier keys the quote's own items carry and dropped otherwise,
  // exactly like addOns. Without it the server billed the DEFAULT package
  // while the customer read the one they picked.
  const rawTier = typeof body?.selection?.tier === "string"
    ? body.selection.tier.slice(0, 40) : "";
  if (rawTier && quoteTierKeysOf(q?.items).includes(rawTier)) sel.tier = rawTier;
  return sel;
}

// ── Snapshot reconciliation — the accept must bill the page that was read ─
// The customer's document renders from the publicShares SNAPSHOT, never from
// the stored quote, and PublicApp pins the displayed figure to that snapshot's
// stamped `grand` whenever the rows it can reconstruct don't reach it
// (PublicApp.svelte:184-195, a 2-cent threshold — the same threshold used
// here, since both sides are cent-quantized and "more than a cent" apart
// means 2 cents apart). So for the DEFAULT configuration the number on the
// customer's screen is the snapshot's grand, always.
//
// If the live quote no longer prices to that figure, the quote was edited
// after the link went out — and per Round-1 P1-6 a sales-role re-mint of the
// share doc silently fails, so the customer is still holding the old page.
// Accepting would stamp an acceptedTotal, ring the owner with a number, and mint a
// Stripe deposit link for cents the customer never agreed to. That is the one
// outcome worth failing closed on: refuse, tell them the pricing changed and
// name a human, and ring the owner so the job is not lost to a dead end.
function snapshotGrandOf(share, isBundle, num) {
  if (!share) return null;
  let g;
  if (isBundle) {
    const row = (Array.isArray(share.quotes) ? share.quotes : [])
      .find((x) => x && Number(x.num ?? x.id) === num);
    g = Number(row?.grand);
  } else {
    g = Number(share.grand);
  }
  // 0 / missing / NaN → no usable baseline. Fail OPEN: a legacy snapshot with
  // no stamped grand must not become an un-acceptable quote.
  return (Number.isFinite(g) && g > 0) ? g : null;
}

// "More than a cent" on cent-quantized money.
function centsApart(a, b) {
  return Math.abs(Math.round((Number(a) || 0) * 100) -
                  Math.round((Number(b) || 0) * 100));
}

// Returns null when the accept may proceed, or {kind, server, customer} when
// it must be refused.
//
// TWO INDEPENDENT CHECKS, BOTH REFUSAL-ONLY:
//  1. baseline vs snapshot — server-side both ends (the live quote's default
//     configuration against the frozen share doc). This is the load-bearing
//     one and it reads nothing from the request.
//  2. this accept's total vs the page's own audit copy of what it displayed
//     (`body.selection.grand`, which QuotePublic has always sent for exactly
//     this purpose — "in place so a stricter one can refuse on drift without
//     this page changing"). THE REQUEST STILL CANNOT NAME A PRICE: this value
//     is never assigned to anything, never stamped, never sent to Stripe. It
//     can only make the accept FAIL. A caller who lies about it refuses their
//     own acceptance, which is not an attack.
function reconcileAcceptTotal(preQ, share, isBundle, num, money, body) {
  const snapGrand = snapshotGrandOf(share, isBundle, num);
  if (snapGrand != null) {
    const baseline = computeQuoteMoney(preQ, {});
    if (centsApart(baseline.total, snapGrand) > 1) {
      return {kind: "snapshot", server: baseline.total, customer: snapGrand};
    }
  }
  const pageGrand = Number(body?.selection?.grand);
  if (Number.isFinite(pageGrand) && pageGrand > 0 &&
      centsApart(money.total, pageGrand) > 1) {
    return {kind: "page", server: money.total, customer: pageGrand};
  }
  return null;
}

// ── Expiry — mirrors QuotePublic's validity logic ───────────────────────
// Explicit `expires` date wins; otherwise issue date + 30 days. The caller
// compares it with today in the BUSINESS's time zone (todayIn below): the page
// compares in the customer's local day, the function runs in UTC, and a
// business's customers live where the business works.

function isoDay(v) {
  if (v == null || v === "") return "";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v));
  if (m) return m[1];
  const d = new Date(v);
  return isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}
function quoteExpiryDay(q) {
  const explicit = isoDay(q?.expires);
  if (explicit) return explicit;
  const issue = isoDay(q?.date) || isoDay(q?._createdAt) || isoDay(q?.createdAt);
  if (!issue) return null; // no dates at all — treat as evergreen, accept it
  const d = new Date(issue + "T12:00:00Z");
  if (isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + 30);
  return d.toISOString().slice(0, 10);
}


/** Today's date (YYYY-MM-DD) in a business's time zone. */
function todayIn(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'America/Toronto' }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
  }
}

/** "Call or text Riley at (705) 555-0100" — whatever of it the business has set. */
function contactSentence({ ownerName = '', businessName = '', phone = '' } = {}) {
  const first = String(ownerName || '').trim().split(/\s+/)[0] || '';
  const who = first || String(businessName || '').trim();
  const ph = String(phone || '').trim();
  if (who && ph) return `Call or text ${who} at ${ph}`;
  if (ph) return `Call or text ${ph}`;
  if (who) return `Get in touch with ${who}`;
  return 'Get in touch with us';
}

/** The customer-facing sentences, naming the business where it can. */
function acceptMessages(profile) {
  const contact = contactSentence(profile);
  const midContact = contact.charAt(0).toLowerCase() + contact.slice(1);
  return {
    badLink: `This link doesn't match a quote we can find. ${contact} and we'll sort it out.`,
    notFound: `We can't find this quote any more. ${contact} and we'll sort it out.`,
    expired: `This quote has passed its valid-until date, so the pricing needs a quick refresh. ${contact} — usually same-day.`,
    declinedAlready: `This quote was already declined. If circumstances have changed, ${midContact}.`,
    acceptedNoDecline: `This quote was already accepted. If something's changed, ${midContact}.`,
    acceptedAlready: "Already accepted — you're on the books. Nothing more to do.",
    acceptedThanks: "Thank you — your acceptance is in. We'll be in touch to confirm a date.",
    declinedThanks: 'Understood — thanks for letting us know.',
    nameRequired: 'Please add your name so we know who this is from.',
    priceChanged: `The pricing on this quote has been updated since this link was sent, so we can't lock it in at the figure shown here. ${contact} and we'll send you a current copy — usually same-day.`,
    rateLimited: 'Too many attempts from this connection. Give it a few minutes and try again.',
    error: `Something went wrong on our end. ${contact} and we'll take care of it.`
  };
}

// When the customer would like the work done, picked as they accept, and
// anything the crew should know. Keep in step with app/src/lib/acceptTiming.js.
const ACCEPT_TIMINGS = Object.freeze({
  asap: 'As soon as possible',
  'this-week': 'This week',
  'next-weeks': 'In the next couple of weeks',
  flexible: 'Any time that suits you'
});
/** The accept's optional extras, cleaned: { timing, note }. */
function acceptExtras(body) {
  const b = body && typeof body === 'object' ? body : {};
  const timing = typeof b.when === 'string' && Object.prototype.hasOwnProperty.call(ACCEPT_TIMINGS, b.when) ? b.when : '';
  const note = typeof b.acceptNote === 'string' ? b.acceptNote.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return { timing, note };
}

module.exports = {
  ACCEPT_TIMINGS, acceptExtras,
  r2, quoteHstRate, quoteSubtotalParts, quoteTaxTotals, QUOTE_TIER_KEYS,
  isQuoteOptionLine, isQuoteTierLine, quoteMenuRate, quoteTierKeysOf, activeQuoteTier,
  optionalLineKey, activeQuoteRows, computeQuoteMoney, validateSelection,
  snapshotGrandOf, centsApart, reconcileAcceptTotal, isoDay, quoteExpiryDay,
  todayIn, contactSentence, acceptMessages
};
