<script module>
  // ═══ QUOTE OPTIONS — tiers + optional add-ons: THE shared money rule ═════
  //
  // A quote line may carry, in addition to the classic
  // { description, qty, rate, amount, kind } shape:
  //
  //   tier:     'good' | 'better' | 'best'  — the line belongs to ONE package;
  //             it is billed only when that package is the selected one.
  //   optional: true                        — a customer-tickable add-on;
  //             billed only when selected === true.
  //   selected: boolean                     — for optional lines: is it in?
  //   optRate:  number                      — the MENU unit price of a tier /
  //             optional line. Source of truth for those lines' pricing.
  //
  // `q.selectedTier` (scalar on the quote doc) names the package in force.
  //
  // WHY rate/amount ARE DERIVED, NOT AUTHORITATIVE, ON FLAGGED LINES.
  // Everything outside these two components — store.denormalizeQuote (which
  // stamps subtotal/hst/grand on every save), Quotes.svelte's fallback
  // valuation, mintQuoteShare/mintBundleShare — sums quote items through
  // format.subtotalOf, which bills every non-discount row at
  // `amount || qty × rate`. None of those call sites know about tiers. So the
  // ONLY encoding that keeps every stamped total equal to what the customer
  // sees is: an ACTIVE flagged line carries rate = optRate and
  // amount = qty × optRate; an INACTIVE one carries rate: 0, amount: 0 with
  // its menu price parked in optRate. applyQuoteSelection() below enforces
  // exactly that, and every items write in QuoteDrill funnels through it.
  //
  // ─── ACCEPT WRITE-BACK (LIVE — the quoteAccept endpoint) ────────────────
  // The customer's ticks live in page state only until they accept ON the
  // page: the instance script POSTs to the deployed quoteAccept function
  // (full contract: docs/quote-acceptance.md). The ?share= token off the
  // customer's own link is the credential; the server recomputes every
  // dollar from ITS copy of the quote — a request cannot name a price.
  // Two selection vocabularies travel with an accept:
  //   • the endpoint's own ({ optionKey, addOns }) — addOns identified by
  //     `key ?? id ?? description` (optionalLineKey, functions/index.js),
  //     optionKey validated against q.options (key ?? label);
  //   • this page's audit copy ({ tier, optionKeys, subtotal, hst, grand },
  //     optionKeys = optionKeyOf() values) sent under `selection` — ignored
  //     by today's server, in place so a stricter one can refuse on drift
  //     without this page changing.
  // The response's total/deposit/balance render as the settled record; when
  // they differ from what the page showed, the page SAYS so out loud.
  // `onselection` still reports the live selection upward on every change.
  import { subtotalBreakdown, invoiceTotals } from './format.js';

  export const QUOTE_TIERS = [
    { key: 'good',   label: 'Good' },
    { key: 'better', label: 'Better' },
    { key: 'best',   label: 'Best' }
  ];
  const TIER_KEYS = QUOTE_TIERS.map(t => t.key);

  /** Display label for a tier key. Junk keys echo back so nothing blanks. */
  export function tierLabel(key) {
    return QUOTE_TIERS.find(t => t.key === key)?.label || String(key || '');
  }

  /** Tier keys actually present on the items, in good→better→best order.
   *  Counts true tier lines only (isTierLine), so a stray tier value on an
   *  optional or discount row can't conjure a phantom empty package. */
  export function quoteTierKeys(items) {
    const present = new Set();
    for (const it of (Array.isArray(items) ? items : [])) {
      if (isTierLine(it)) present.add(it.tier);
    }
    return TIER_KEYS.filter(k => present.has(k));
  }

  /**
   * The package in force for a quote: the stamped q.selectedTier when its
   * lines exist, else INFERRED from the derived rows (the active tier is the
   * one whose lines carry money — bundle share docs copy items but not
   * selectedTier), else the first tier present. Null when the quote has no
   * tiers at all.
   */
  export function activeTierOf(q, items) {
    const keys = quoteTierKeys(items);
    if (keys.length === 0) return null;
    if (keys.includes(q?.selectedTier)) return q.selectedTier;
    const list = Array.isArray(items) ? items : [];
    const live = keys.find(k => list.some(it =>
      isTierLine(it) && it.tier === k && ((Number(it.rate) || 0) !== 0 || (Number(it.amount) || 0) !== 0)));
    return live || keys[0];
  }

  /** Stable identity for a customer-tickable line. `_key` when present
   *  (QuoteDrill stamps one on every line it creates), else index-based. */
  export function optionKeyOf(it, i) {
    return it?._key != null && it._key !== '' ? String(it._key) : 'i' + i;
  }

  /** The MENU unit price of a line — optRate for flagged lines (surviving the
   *  zeroing of inactive rows), rate/price otherwise. */
  export function menuRateOf(it) {
    const r = Number(it?.optRate);
    if (Number.isFinite(r)) return r;
    return Number(it?.rate ?? it?.price) || 0;
  }
  /** The MENU line amount: qty × menu rate. */
  export function menuAmountOf(it) {
    return (Number(it?.qty) || 1) * menuRateOf(it);
  }

  export function isOptionLine(it) {
    return it?.optional === true && (it?.kind || 'item') !== 'discount';
  }
  export function isTierLine(it) {
    return !!it && TIER_KEYS.includes(it.tier) && (it.kind || 'item') !== 'discount' && it.optional !== true;
  }

  /** Is this row billed under the given selection? Discounts always apply;
   *  optionKeys === null means "read the persisted selected flags". */
  function itemActive(it, i, tier, optionKeys) {
    if ((it?.kind || 'item') === 'discount') return true;
    if (isTierLine(it) && it.tier !== tier) return false;
    if (isOptionLine(it)) {
      return optionKeys ? optionKeys.has(optionKeyOf(it, i)) : it.selected === true;
    }
    return true;
  }

  /**
   * The rows a given selection actually bills, menu-priced. Flagged rows come
   * back with real rate/amount regardless of their persisted (possibly
   * zeroed) values, so this is safe on drifted docs too.
   */
  export function activeQuoteItems(items, tier, optionKeys = null) {
    const list = Array.isArray(items) ? items : [];
    const out = [];
    list.forEach((it, i) => {
      if (!it || !itemActive(it, i, tier, optionKeys)) return;
      if (isTierLine(it) || isOptionLine(it)) {
        const qty = Number(it.qty) || 1;
        const rate = menuRateOf(it);
        out.push({ ...it, rate, amount: qty * rate });
      } else {
        out.push(it);
      }
    });
    return out;
  }

  /**
   * THE write shape. Returns the full items array with `selected` stamped
   * from optionKeys (when given) and rate/amount derived from optRate +
   * selection state: active → (optRate, qty × optRate), inactive → (0, 0).
   * Persisting anything else breaks the stamped-totals invariant above.
   */
  export function applyQuoteSelection(items, tier, optionKeys = null) {
    const list = Array.isArray(items) ? items : [];
    return list.map((it, i) => {
      if (!it || (it.kind || 'item') === 'discount') return it;
      if (!isTierLine(it) && !isOptionLine(it)) return it;
      const rate = menuRateOf(it);
      const qty  = Number(it.qty) || 1;
      const next = { ...it, optRate: rate };
      if (isOptionLine(next)) {
        next.selected = optionKeys ? optionKeys.has(optionKeyOf(it, i)) : it.selected === true;
      }
      const active = itemActive(next, i, tier, null);
      next.rate   = active ? rate : 0;
      next.amount = active ? qty * rate : 0;
      return next;
    });
  }

  /** The rate this document was issued at — mirrors pay.documentHstRate
   *  (usableTaxRate: finite, 0 ≤ r ≤ 0.5) without pulling pay.js into the
   *  public bundle. */
  export function docHstRateOf(q) {
    const r = Number(q?.hstRate);
    return Number.isFinite(r) && r >= 0 && r <= 0.5 ? r : 0.13;
  }

  /**
   * Totals for a selection, through the SAME two helpers the store's write
   * side uses (format.subtotalBreakdown + format.invoiceTotals) — this is
   * what makes the customer's number and the owner's number one number.
   * Omit `sel` entirely to read the persisted selection.
   * @returns {{gross,discount,subtotal,hst,computedGrand,grand}} grand
   *   honours q.totalOverride; computedGrand is what the parts add to.
   */
  export function computeQuoteTotals(q, items, sel = {}) {
    const tier = sel.tier !== undefined ? sel.tier : activeTierOf(q, items);
    const optionKeys = sel.optionKeys !== undefined ? sel.optionKeys : null;
    const rows = activeQuoteItems(items, tier, optionKeys);
    const b = subtotalBreakdown(rows);
    const t = invoiceTotals(b.subtotal, q?.includeHst !== false, docHstRateOf(q));
    const grand = q?.totalOverride != null ? (Number(q.totalOverride) || 0) : t.grand;
    return { gross: b.gross, discount: b.discount, subtotal: b.subtotal,
             hst: t.hst, computedGrand: t.grand, grand };
  }
</script>

<script>
  import { tick } from 'svelte';
  // Customer-facing quote document.
  // Identical render whether shown inside the admin drill (Preview tab), at
  // /share/quote/:id, or embedded per-proposal inside BundlePublic. NO admin
  // UI in here.
  //
  // Same three rules as InvoicePublic: exact cents, dates in plain English,
  // and an unambiguous next step. The last one used to be missing entirely —
  // a customer reached the end of this document and had nothing to act on.

  import { moneyCents as money, daysSince, toDateString, todayISO, formatPhone, initials } from './format.js';
  import { isWholeJob, unitWord, unitPlural } from './unitPrice.js';
  // "1,800 sq ft × $0.25", not "1800 × $0.25" — the count in the customer's
  // words, with its thousands comma and its unit.
  const countWords = (it) => {
    const n = Number(it.qty) || 0;
    const u = it.unit && !isWholeJob(it.unit) ? ' ' + (n === 1 ? unitWord(it.unit) : unitPlural(it.unit)) : '';
    return n.toLocaleString('en-CA') + u;
  };
  // The Qty column: "1,800" with its unit set small underneath, so a printed
  // page never reads a bare "1800" against "$0.35".
  const qtyFigure = (it) => (Number(it.qty) || 1).toLocaleString('en-CA');
  const qtyUnit = (it) => {
    if (!it.unit || isWholeJob(it.unit)) return '';
    return (Number(it.qty) || 1) === 1 ? unitWord(it.unit) : unitPlural(it.unit);
  };
  import { letterhead, ownerFirstName, taxLabel, website, websiteUrl } from './business.js';
  import { fnUrl, shareTokenFromLocation } from './env.js';
  import Icon from './Icon.svelte';
  import { ACCEPT_TIMINGS } from './acceptTiming.js';
  import { FEATURES } from './features.js';

  // `onselection` — fired on mount and on every tick/package change with
  // { tier, optionKeys, subtotal, hst, grand }. The accept flow reads it to
  // know exactly what configuration the customer is saying yes to (see the
  // write-back contract in the module script above). Optional; pure callback.
  // `sticky`: the customer's own page (PublicApp) — pin the accept action.
  let { quote, client, hostUrl = '', onselection = null, sticky = false } = $props();

  const q = $derived(quote);
  const c = $derived(client);

  // ─── Business identity — single source for letterhead + accept routes ──
  // Resolved through business.js, the ONE seam that answers "who is this
  // business" (letterhead() returns exactly the shape this const used to hold,
  // smsNum included). On the customer-facing public chunk no settings reader is
  // installed, so every resolver falls through to the compiled literal that was
  // typed here — the rendered bytes are unchanged today, and a second operator's
  // quote carries THEIR name, number and business number the day they set them.
  const BIZ        = $derived(letterhead());
  // THE NAME THAT GOES IN A SENTENCE — see the matching note in
  // InvoicePublic. This file interpolates it into roughly twenty-five pieces
  // of prose in both grammatical positions ("Call {x}", "{x} will text you"),
  // and it resolves to '' on any build that is not the house's, so unset it
  // produced "Not going ahead? Let  know" and " will text you to confirm
  // timing" on the one document whose whole job is to be said yes to. The
  // trading name reads correctly in both positions. Unchanged for the house,
  // where ownerFirstName() is always 'Sam'.
  const firstName  = $derived(ownerFirstName() || BIZ.name || 'us');
  const taxName    = $derived(taxLabel());
  const siteHost   = $derived(website());
  const siteUrl    = $derived(websiteUrl());
  const smsPlain   = $derived(BIZ.sms);

  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  function longDate(v) {
    const s = toDateString(v);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return s || '';
    return MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]) + ', ' + m[1];
  }
  const plural = (n, one, many) => (Math.abs(n) === 1 ? one : many);
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  // ─── In-page accept flow state ─────────────────────────────────────────
  // `flow` is the visible step: idle → accept (name) / decline (reason) →
  // done. `blocked` is the terminal typed-refusal state (settled elsewhere,
  // expired, dead link) — the server's copy renders verbatim, never a raw
  // error. `outcome` is the endpoint's 200 body: THE settled record for this
  // session; on a later reload the share doc (stamped server-side) takes
  // over, so the settled state survives both ways.
  let flow = $state('idle');
  let sending = $state(false);
  let typedName = $state('');
  // Optional, asked as they accept: when they'd like it done, and anything
  // the crew should know. Saves the office a "when suits you?" text.
  let acceptWhen = $state('');
  let acceptNote = $state('');
  let nameErr = $state(false);
  let nameEl = $state(null);
  let declineReason = $state('');
  let declineNote = $state('');
  let failMsg = $state('');       // retryable — offline / 500 / 429 / no JSON
  let blockMsg = $state('');      // terminal — the endpoint's typed refusal
  let blockTone = $state('lapsed');
  let outcome = $state(null);
  let sentPageGrand = $state(0);  // what the page showed when the yes was sent
  let linkFetching = $state(false);
  let linkErr = $state('');
  let fetchedPayUrl = $state(null);

  // A decision made on THIS page settles the document immediately — stamp,
  // validity line, notices and choosers all follow, exactly as they will on
  // the next load once the share doc mirror is read back.
  const stage = $derived(outcome?.status || q?.status || 'draft');

  function lineAmount(it) {
    if (Number.isFinite(Number(it.amount))) return Number(it.amount);
    return (Number(it.qty) || 1) * (Number(it.rate) || 0);
  }

  const rawItems = $derived(Array.isArray(q?.items) ? q.items : []);

  // What an UNLABELLED line is called, and the neutral name for the work when
  // the quote carries no title of its own. Was "window cleaning" / "Window
  // cleaning service" in four places — a literal that is wrong on Sam's own
  // snow quotes and wrong on every tenant's. Two of those four places compose
  // a message that lands in the CUSTOMER's outbox, so the wrong trade was
  // being sent under the customer's own name.
  const LINE_FALLBACK = 'Service';

  // ─── Tiers + optional add-ons — the customer's live selection ─────────
  // The persisted quote carries the DEFAULT configuration (see the module
  // script). The customer's taps live in page state only — nothing here
  // writes anywhere; the accept flow is what carries the choice back.
  const tierKeys   = $derived(quoteTierKeys(rawItems));
  const hasTiers   = $derived(tierKeys.length > 0);
  const optionRows = $derived(rawItems
    .map((it, i) => ({ it, i, key: optionKeyOf(it, i) }))
    .filter(r => isOptionLine(r.it)));
  const hasOptions = $derived(optionRows.length > 0);
  const baseCount  = $derived(rawItems.filter(it =>
    it && (it.kind || 'item') !== 'discount' && !isTierLine(it) && !isOptionLine(it)).length);

  // Default-plus-override pattern (no $effect, no first-paint flash): the
  // persisted selection is the default; a tap overrides it for this page
  // view. In the admin preview an edit re-derives `q`, and the defaults
  // follow, exactly like a customer refreshing the link.
  let chosenTier = $state(null);
  let chosenOpts = $state(null);   // Set of optionKeyOf values, or null = follow persisted
  const defaultOpts = $derived(new Set(optionRows.filter(r => r.it.selected === true).map(r => r.key)));
  const selTier = $derived(chosenTier != null && tierKeys.includes(chosenTier)
    ? chosenTier
    : activeTierOf(q, rawItems));
  const selOpts = $derived(chosenOpts ?? defaultOpts);
  function toggleOpt(key) {
    const next = new Set(selOpts);
    if (next.has(key)) next.delete(key); else next.add(key);
    chosenOpts = next;
  }

  // ─── Money — ONE rule, shared verbatim with QuoteDrill ─────────────────
  // computeQuoteTotals runs the selection through format.subtotalBreakdown +
  // format.invoiceTotals — the same two helpers the store's write side stamps
  // subtotal/hst/grand with — so this page and the owner's drill cannot
  // disagree on a dollar figure.
  const totals = $derived(computeQuoteTotals(q, rawItems, { tier: selTier, optionKeys: selOpts }));
  const grossSubtotal = $derived(totals.gross);
  const discountAmt   = $derived(totals.discount);
  const netSubtotal   = $derived(totals.subtotal);
  const hstRate     = $derived(docHstRateOf(q));
  const includesHst = $derived(q?.includeHst !== false);
  // The chooser says "Prices include HST", and the package totals do — so an
  // extra shows what ticking it adds to that total (+$203.40), not its
  // pre-tax line price (+$180.00) that no total ever moved by.
  const withTax = (x) => (includesHst ? Math.round((Number(x) || 0) * (1 + (Number(hstRate) || 0)) * 100) / 100 : (Number(x) || 0));
  const hst   = $derived(totals.hst);
  const total = $derived(totals.grand);
  // When an override is in play the parts may not reconcile to the total.
  // Show the customer one authoritative number rather than a broken ladder.
  const ladderAddsUp = $derived(Math.abs(totals.computedGrand - total) < 0.02);

  // A quote with no line items used to render an empty four-column table
  // under the header "Description / Qty / Rate / Amount" followed by the
  // words "No line items yet." — which reads like a half-finished draft on
  // the one document meant to win the job. It now falls back to a single
  // line describing the work, exactly the way InvoicePublic does.
  //
  // With tiers/options in play the table shows the SELECTED configuration —
  // it rewrites itself as the customer chooses, so the itemized record
  // always proves the hero total.
  const items = $derived.by(() => {
    const act = activeQuoteItems(rawItems, selTier, selOpts);
    if (act.length > 0) return act;
    if (total > 0) {
      // Trade-neutral last resort — see LINE_FALLBACK below. "Window cleaning
      // service" named the wrong trade on a snow quote and another company's
      // trade on a tenant's.
      return [{ description: q?.title || q?.service || LINE_FALLBACK, qty: 1, rate: total, amount: total, kind: 'item' }];
    }
    return [];
  });

  // Deposit ladder. When a depositPct is stamped, the dollar figures derive
  // from the LIVE total — a customer upgrading to the Best package must see
  // the deposit move with the price, not the number stamped for the default
  // configuration. (For a selection matching the persisted one this equals
  // the stamped deposit to the cent — QuoteDrill stamps with the same math.)
  const depositPct = $derived(Number(q?.depositPct) || 0);
  const depositAmt = $derived(depositPct > 0
    ? round2((Number(total) || 0) * depositPct / 100)
    : round2(Number(q?.deposit) || 0));
  const balanceAmt = $derived(depositAmt > 0 ? round2((Number(total) || 0) - depositAmt) : 0);
  const hasLadder  = $derived(depositAmt > 0 && depositAmt < total);

  const contactName = $derived(c?.name || q?.contactName || '');
  const contactPhone = $derived(c?.phone || q?.contactPhone || '');
  const contactEmail = $derived(c?.email || q?.contactEmail || '');
  const contactAddress = $derived(c?.address || '');

  // ─── Validity ────────────────────────────────────────────────────────
  // Quotes carry an explicit `expires` date (QuoteDrill writes it, the
  // bundle share doc copies it). This document used to ignore it and always
  // print issue+30 — so the hero of a bundle and the quote inside it could
  // advertise two different expiry dates on the same page.
  const expiryDate = $derived.by(() => {
    const explicit = toDateString(q?.expires);
    if (explicit) return explicit;
    const issue = toDateString(q?.date) || toDateString(q?._createdAt) || todayISO();
    const d = new Date(issue + 'T12:00:00');
    if (isNaN(d.getTime())) return null;
    d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  });
  const daysLeft = $derived(expiryDate ? -daysSince(expiryDate) : null);
  const settled  = $derived(stage === 'accepted' || stage === 'declined');
  const lapsed   = $derived(!settled && (stage === 'expired' || (daysLeft != null && daysLeft < 0)));
  const expiringSoon = $derived(!settled && !lapsed && daysLeft != null && daysLeft <= 7);
  // An accept CTA on a quote the customer already accepted, already
  // declined, or that has run out is noise at best and misleading at worst.
  const canAccept = $derived(!settled && !lapsed);

  const shownStage = $derived(settled ? stage : lapsed ? 'expired' : stage);
  // A customer holding the link is being asked for an answer, whatever the
  // office's own status says; "Quote" under "Quote #1001" said nothing.
  const stageLabel = $derived({
    draft: 'Awaiting your decision',
    sent: 'Awaiting your decision',
    viewed: 'Awaiting your decision',
    accepted: 'Accepted',
    declined: 'Declined',
    expired: 'Expired'
  }[shownStage] || 'Quote');

  const validityLine = $derived.by(() => {
    if (stage === 'accepted') return 'Accepted — thank you';
    if (stage === 'declined') return '';
    if (!expiryDate) return '';
    if (lapsed) return 'Expired ' + longDate(expiryDate);
    if (daysLeft === 0) return 'Valid through today, ' + longDate(expiryDate);
    if (expiringSoon) return 'Valid until ' + longDate(expiryDate) + ' · ' + daysLeft + ' ' + plural(daysLeft, 'day', 'days') + ' left';
    return 'Valid until ' + longDate(expiryDate);
  });

  // The choosers render only while the quote is still open. A totalOverride
  // freezes the number by definition, so options can't honestly recompute it
  // — the document falls back to the static render.
  const interactive = $derived(canAccept && q?.totalOverride == null && (hasTiers || hasOptions));

  // Human-readable record of the configuration — baked into the accept
  // messages so even the manual email/text path tells Sam exactly what was
  // chosen, and printed under the hero so a saved PDF names its package.
  const selectionSummary = $derived.by(() => {
    const parts = [];
    if (hasTiers && selTier) parts.push(tierLabel(selTier) + ' package');
    for (const r of optionRows) {
      if (selOpts.has(r.key)) parts.push(r.it.description || 'add-on');
    }
    return parts.join(' + ');
  });

  // Report the live selection upward (accept flow, analytics). Fires once on
  // mount and again on every change. Reads state only — writes nothing.
  $effect(() => {
    if (typeof onselection !== 'function') return;
    onselection({
      tier: hasTiers ? selTier : null,
      optionKeys: [...selOpts],
      subtotal: netSubtotal,
      hst,
      grand: total
    });
  });

  // ─── Accept routes ───────────────────────────────────────────────────
  // Every one of these opens the CUSTOMER's own phone/mail app, pre-filled.
  // Nothing is sent from this page.
  const quoteRef = $derived('#' + (q?.id ?? q?.num ?? ''));
  // The quote's own words for the work. NO TRADE FALLBACK: every use below
  // already guards on it being non-empty, so an untitled quote now says
  // nothing rather than saying "window cleaning" — which is what a snow quote
  // and every tenant's quote used to put in their customer's own outbox.
  const jobLabel = $derived(String(q?.title || q?.service || '').trim());
  const acceptSubject = $derived('Accepting quote ' + quoteRef + (jobLabel ? ' — ' + jobLabel : ''));
  const acceptBody = $derived(
    'Hi ' + firstName + ',\n\n' +
    "I'd like to go ahead with quote " + quoteRef + (jobLabel ? ' (' + jobLabel + ')' : '') +
    (selectionSummary ? ' — ' + selectionSummary + ' —' : '') +
    ' for ' + money(total) + '.\n\n' +
    'Thanks,\n' + (contactName || '')
  );
  const acceptMailto = $derived(
    'mailto:' + BIZ.email +
    '?subject=' + encodeURIComponent(acceptSubject) +
    '&body=' + encodeURIComponent(acceptBody)
  );
  // `?&body=` is the form both iOS Messages and Android SMS handlers accept.
  const acceptSms = $derived(
    smsPlain ? smsPlain + '?&body=' + encodeURIComponent(
      'Hi ' + firstName + " — I'd like to accept quote " + quoteRef +
      (selectionSummary ? ' (' + selectionSummary + ', ' + money(total) + ')' : '') + '.'
    ) : ''
  );
  // A NEUTRAL text. The idle block's second button is labelled "Or just text
  // {owner}" beside "Questions? Call {owner}" — it used to carry the ACCEPT
  // body, so a customer who tapped it to ask a question got a pre-written
  // acceptance of a price they had not agreed to sitting in their message box.
  // Accepting by text is not lost: the in-page accept above is the fast path,
  // and the settled/lapsed rails below carry their own worded messages.
  const questionSms = $derived(
    smsPlain ? smsPlain + '?&body=' + encodeURIComponent(
      'Hi ' + firstName + ' — a question about quote ' + quoteRef +
      (jobLabel ? ' (' + jobLabel + ')' : '') + ':'
    ) : ''
  );
  // ─── Terminal-state routes — the dead-end fix ─────────────────────────
  // Expired, declined and already-accepted quotes hid the whole accept block,
  // which meant a customer who read to the end of one had a sentence and no
  // action. Each state now gets the message a person in it would actually
  // want to send, pre-written. All three open the CUSTOMER's own app — nothing
  // sends from this page.
  const refreshSms = $derived(
    smsPlain ? smsPlain + '?&body=' + encodeURIComponent(
      'Hi ' + firstName + ' — quote ' + quoteRef + (jobLabel ? ' (' + jobLabel + ')' : '') +
      ' has passed its valid-until date. Could you send me updated pricing?'
    ) : ''
  );
  const reopenSms = $derived(
    smsPlain ? smsPlain + '?&body=' + encodeURIComponent(
      'Hi ' + firstName + " — about quote " + quoteRef + ", I'd like to pick this back up."
    ) : ''
  );
  const refreshMailto = $derived(
    'mailto:' + BIZ.email +
    '?subject=' + encodeURIComponent('Quote ' + quoteRef + ' — updated pricing') +
    '&body=' + encodeURIComponent(
      'Hi ' + firstName + ',\n\nQuote ' + quoteRef + (jobLabel ? ' (' + jobLabel + ')' : '') +
      ' has expired. Could you send me a fresh one?\n\nThanks,\n' + (contactName || '')
    )
  );
  const questionMailto = $derived(
    'mailto:' + BIZ.email +
    '?subject=' + encodeURIComponent('Quote ' + quoteRef + ' — a question') +
    '&body=' + encodeURIComponent('Hi ' + firstName + ',\n\nA question about quote ' + quoteRef + ':\n\n')
  );

  // ─── The in-page accept — wiring to the deployed quoteAccept endpoint ──
  // (docs/quote-acceptance.md). The token IS the credential: it only exists
  // in the customer's own URL, so in the admin drill preview there is no
  // token and the flow renders identically but says so instead of firing —
  // the preview stays honest with the live page.
  // functions/quote-fns.js. This runs on the CUSTOMER's phone from a texted
  // link: the accept button is the whole point of the page.
  const QUOTE_ACCEPT_FN = fnUrl('quoteAccept');

  function readShareToken() {
    // `/s/<token>` or `?share=<token>`; only a quote or bundle token can
    // accept. In the office's in-app preview there is none (null).
    const t = shareTokenFromLocation();
    return /^(quote|bundle)_/i.test(t) ? t : null;
  }
  // Static on purpose — customers always arrive via a fresh full-page load
  // from a texted/emailed link; there is no in-app re-navigation to track.
  const shareToken = readShareToken();
  const isBundleShare = /^bundle_/i.test(shareToken || '');
  const acceptNum = $derived(Number(q?.num ?? q?.id));
  // A bundle token must name WHICH quote; a non-numeric id would 400 at the
  // endpoint, so those (and token-less previews) fall back to the text/call
  // paths with a plain-English note rather than a dead button.
  const endpointReady = $derived(!!shareToken && (!isBundleShare || Number.isFinite(acceptNum)));

  const MSG_OFFLINE = $derived("You look to be offline, so nothing was sent. Reconnect and try again — or call " + firstName + ' at ' + BIZ.phone + '.');
  const MSG_NETWORK = $derived("That didn't go through — nothing was recorded, and it's safe to try again. Or text " + firstName + ' at ' + BIZ.phone + '; that works too.');
  const MSG_PREVIEW = "This is the in-app preview — accepting happens on the customer's own share link.";

  // Customer-facing reason chips — the endpoint's exact enum, warmer words.
  const DECLINE_REASONS = [
    { key: 'price',      label: 'The price' },
    { key: 'competitor', label: 'Went with someone else' },
    { key: 'timing',     label: 'Not right now' },
    { key: 'other',      label: 'Something else' }
  ];

  // ── The pinned accept (customer's page only) ──
  let acceptEl = $state(null);
  let acceptBtnEl = $state(null);
  let acceptInView = $state(true);
  // Watch the BUTTON, not the section: the section's eyebrow peeking over
  // the bottom edge is not "the customer can accept from here".
  $effect(() => {
    const target = acceptBtnEl || acceptEl;
    if (!sticky || !target || typeof IntersectionObserver !== 'function') return;
    const io = new IntersectionObserver(([e]) => { acceptInView = e.isIntersecting; }, { threshold: 0.6 });
    io.observe(target);
    return () => { io.disconnect(); acceptInView = true; };
  });
  // A plain quote starts accepting right away; one with choices goes to
  // the choices first (the Accept there carries what they picked).
  async function stickyAccept() {
    if (!interactive) openAccept();
    await tick();
    acceptEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function openAccept() {
    if (!typedName && contactName) typedName = contactName;
    nameErr = false; failMsg = '';
    flow = 'accept';
    loadBookingDays();
  }

  // ── Online booking: the days this business has room on (bookingDays). ──
  // Asked once, when the customer starts accepting. Nothing shows if the
  // business doesn't take online booking or the call fails — accepting never
  // waits on it.
  let bookDays = $state([]);
  let bookDate = $state('');
  let bookAsked = false;
  async function loadBookingDays() {
    if (bookAsked || !shareToken || !/^quote_/.test(shareToken)) return;
    bookAsked = true;
    try {
      const res = await fetch(fnUrl('bookingDays'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: shareToken }) });
      const out = await res.json().catch(() => null);
      if (out && out.ok && out.enabled && Array.isArray(out.days)) bookDays = out.days.slice(0, 12);
    } catch { /* booking is optional */ }
  }
  const dayChip = (iso) => {
    const d = new Date(iso + 'T12:00:00');
    return { wd: d.toLocaleDateString('en-CA', { weekday: 'short' }), md: d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) };
  };
  const longDay = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });
  function openDecline() {
    if (!typedName && contactName) typedName = contactName;
    failMsg = '';
    flow = 'decline';
  }
  function backToIdle() {
    if (sending) return;
    flow = 'idle'; failMsg = ''; nameErr = false;
  }

  // Put the keyboard where the signature goes the moment the step opens.
  $effect(() => {
    if (flow === 'accept' && nameEl) nameEl.focus();
  });

  // The endpoint's add-on identity is `key ?? id ?? description`
  // (optionalLineKey in functions/index.js) — NOT this page's optionKeyOf().
  // Translate the live ticks into the language the server validates against.
  function serverAddOnKeys() {
    const out = [];
    for (const r of optionRows) {
      if (!selOpts.has(r.key)) continue;
      const k = String(r.it.key ?? r.it.id ?? r.it.description ?? '');
      if (k && !out.includes(k)) out.push(k);
    }
    return out.slice(0, 24);
  }
  // The tier channel the endpoint understands is q.options (key ?? label).
  // QuoteDrill's tier encoding lives on the items instead, so this matches
  // only when a quote actually carries q.options — otherwise it is omitted
  // and the response-total check below is what keeps the money honest.
  function serverTierKey() {
    if (!hasTiers || !selTier || !Array.isArray(q?.options)) return null;
    return q.options.some(o => o && String(o.key ?? o.label) === selTier) ? selTier : null;
  }

  async function postDecision(body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    try {
      const res = await fetch(QUOTE_ACCEPT_FN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      let out = null;
      try { out = await res.json(); } catch (e) { /* non-JSON → retryable below */ }
      return { http: res.status, out };
    } finally { clearTimeout(timer); }
  }

  async function submit(kind) {
    if (sending || outcome) return;
    failMsg = ''; nameErr = false;
    const name = typedName.trim().slice(0, 120);
    if (kind === 'accept' && !name) { nameErr = true; nameEl?.focus(); return; }
    if (!endpointReady) { failMsg = shareToken ? MSG_NETWORK : MSG_PREVIEW; return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { failMsg = MSG_OFFLINE; return; }

    const body = { token: shareToken, decision: kind };
    if (name) body.name = name;
    if (Number.isFinite(acceptNum)) body.num = acceptNum;
    if (kind === 'accept') {
      const tierKey = serverTierKey();
      if (tierKey) body.optionKey = tierKey;
      const addOns = serverAddOnKeys();
      if (addOns.length) body.addOns = addOns;
      // Audit copy of exactly what the page showed (module-script contract).
      // Today's endpoint ignores it; a stricter one can refuse on drift.
      body.selection = {
        tier: hasTiers ? selTier : null,
        optionKeys: [...selOpts],
        subtotal: netSubtotal, hst, grand: total
      };
      if (acceptWhen) body.when = acceptWhen;
      if (bookDate) body.bookDate = bookDate;
      const extra = acceptNote.trim().slice(0, 300);
      if (extra) body.acceptNote = extra;
    } else {
      if (declineReason) body.reason = declineReason;
      const note = declineNote.trim().slice(0, 300);
      if (note) body.note = note;
    }

    sending = true;
    sentPageGrand = total;
    let res = null;
    try {
      res = await postDecision(body);
    } catch (e) {
      failMsg = (typeof navigator !== 'undefined' && navigator.onLine === false) ? MSG_OFFLINE : MSG_NETWORK;
      return;
    } finally {
      sending = false;
    }
    if (res.out && res.out.ok) {
      // Includes recorded:'quarantined' — the customer's answer WAS received
      // (by a human, with Sam's phone rung); the page treats it as settled.
      outcome = res.out;
      flow = 'done';
      return;
    }
    // 5xx / 429 / unparseable are safe to retry — the transition is
    // transactional and idempotent server-side. A clean 4xx is final.
    if (!res.out || res.http >= 500 || res.http === 429) {
      failMsg = res.out?.message || MSG_NETWORK;
      return;
    }
    if (res.out.code === 'name-required') {
      flow = 'accept'; nameErr = true; failMsg = res.out.message || '';
      return;
    }
    // settled / expired / bad-token / bad-quote / not-found / bad-decision —
    // the endpoint's copy is customer-ready and names a human. Verbatim.
    blockTone = res.out.code === 'expired' ? 'lapsed' : res.out.code === 'settled' ? 'settled' : 'missing';
    blockMsg = res.out.message || MSG_NETWORK;
    flow = 'blocked';
  }

  // Reload path for bundle links: the server mirrors status/acceptedBy onto
  // the bundle share doc but not the deposit link URL (quote_* tokens get it
  // as a scalar). The endpoint's idempotent repeat hands the same link back
  // — no second SMS, no state change — so an accepted quote can re-surface
  // its own payment link on any later open.
  async function fetchDepositLink() {
    if (linkFetching || fetchedPayUrl) return;
    linkErr = '';
    if (!endpointReady) { linkErr = MSG_PREVIEW; return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { linkErr = MSG_OFFLINE; return; }
    linkFetching = true;
    try {
      const res = await postDecision({
        token: shareToken,
        decision: 'accept',
        name: String(q?.acceptedBy || contactName || 'Customer').slice(0, 120),
        ...(Number.isFinite(acceptNum) ? { num: acceptNum } : {})
      });
      if (res.out && res.out.ok) {
        fetchedPayUrl = res.out.depositUrl || null;
        if (!fetchedPayUrl) linkErr = 'No payment link is attached yet — ' + firstName + ' will text you one shortly.';
      } else {
        linkErr = res.out?.message || MSG_NETWORK;
      }
    } catch (e) {
      linkErr = (typeof navigator !== 'undefined' && navigator.onLine === false) ? MSG_OFFLINE : MSG_NETWORK;
    } finally {
      linkFetching = false;
    }
  }

  // ─── The settled record — server numbers outrank page numbers ─────────
  // A fresh accept's response carries the endpoint's recomputed ladder;
  // idempotent repeats don't, so the page's own (persisted-config) figures
  // stand in. When the two disagree by a cent or more the page says so —
  // the number beside the pay button is ALWAYS the recorded one.
  const recordedTotal = $derived(outcome && Number.isFinite(Number(outcome.total)) ? Number(outcome.total) : null);
  const totalsDiverge = $derived(recordedTotal != null && Math.abs(recordedTotal - sentPageGrand) >= 0.01);
  const doneTotal = $derived(recordedTotal != null ? recordedTotal : total);
  const doneDeposit = $derived.by(() => {
    const d = Number(outcome?.deposit);
    if (Number.isFinite(d) && d > 0) return d;
    return hasLadder ? depositAmt : 0;
  });
  const doneBalance = $derived.by(() => {
    const b = Number(outcome?.balance);
    if (Number.isFinite(b) && b > 0) return b;
    return hasLadder ? balanceAmt : 0;
  });
  const payUrl = $derived(outcome?.depositUrl || null);
  const acceptedDay = $derived(q?.acceptedAt ? longDate(q.acceptedAt) : '');
  const declinedDay = $derived(q?.declinedAt ? longDate(q.declinedAt) : '');
</script>

{#if q}
<article class="doc quote-doc" data-stage={shownStage}>

  <!-- Print button — top-right, hidden in the printed output via @media print.
       Customer can save a clean PDF copy from their browser without us
       needing to host PDF files on Firebase Storage. -->
  <button class="doc-print" type="button" onclick={() => window.print()} title="Print or save as PDF" aria-label="Print this quote">
    <Icon name="printer" size={14} /> Print / Save PDF
  </button>

  <!-- Brand header — the business's own monogram + name. (It was CrewDocket's
       fork's window-pane glyph: a window-cleaning logo on a lawn company's
       quote.) -->
  <header class="doc-head">
    <div class="doc-brand">
      <span class="doc-mark" aria-hidden="true">{BIZ.name ? initials(BIZ.name) : ''}</span>
      <div class="doc-co">
        <p class="doc-co-name">{BIZ.name}</p>
        <p class="doc-co-tag">{BIZ.tag}</p>
      </div>
    </div>
    <div class="doc-meta">
      <p class="doc-kind">Quote</p>
      <p class="doc-num num">#{q.id}</p>
      {#if q.date}<p class="doc-date">Prepared {longDate(q.date)}</p>{/if}
      <span class="doc-stamp" data-stage={shownStage}>{stageLabel}</span>
    </div>
  </header>

  <!-- Prepared-for + amount -->
  <section class="doc-billed">
    <div class="doc-billed-who">
      <p class="doc-label">Prepared for</p>
      <p class="doc-name">{contactName || 'Valued client'}</p>
      {#if q.title && !/^(window cleaning )?quote$/i.test(q.title)}<p class="doc-subtitle">{q.title}</p>{/if}
      {#if contactAddress}<p class="doc-contact"><Icon name="map-pin" size={11} /> <span>{contactAddress}</span></p>{/if}
      {#if contactPhone}<p class="doc-contact"><Icon name="phone" size={11} /> <span>{formatPhone(contactPhone)}</span></p>{/if}
      {#if contactEmail}<p class="doc-contact"><Icon name="mail" size={11} /> <span>{contactEmail}</span></p>{/if}
    </div>
    <div class="doc-due">
      <p class="doc-label">Quote total</p>
      <p class="doc-amount num">{money(total)}</p>
      {#if hasTiers && selTier}
        <!-- Names the configuration the hero number belongs to — on screen,
             in the saved PDF, and after acceptance. -->
        <p class="doc-package">{tierLabel(selTier)} package</p>
      {/if}
      {#if validityLine}
        <p class="doc-duedate" class:is-lapsed={lapsed} class:is-soon={expiringSoon} class:is-accepted={stage === 'accepted'}>{validityLine}</p>
      {/if}
      {#if includesHst}<p class="doc-taxnote">{taxName} included</p>{/if}
    </div>
  </section>

  <!-- Lapsed / settled notice. A quote that has run out or been decided
       should say so in plain English rather than quietly contradicting its
       own "valid until" line. -->
  {#if lapsed}
    <section class="doc-notice" data-tone="lapsed">
      <Icon name="clock" size={14} />
      <!-- `firstName`, not a second private way of splitting BIZ.owner: the
           two disagreed the moment either was unset, and the split form left
           "Call or text  at ." with a link that pointed nowhere. The whole
           call-to-action drops when there is no number to call. -->
      <p>The pricing below has passed its valid-until date.{#if BIZ.tel && BIZ.phone}{' '}Call or text {firstName} at <a href={BIZ.tel}>{BIZ.phone}</a> and we'll refresh it for you.{:else}{' '}Get in touch and we'll refresh it for you.{/if}</p>
    </section>
  {:else if stage === 'accepted' && !outcome}
    <!-- Settled on a PREVIOUS open — the endpoint mirrored the outcome onto
         the share doc, so this renders from q alone. The deposit payment
         link rides along: quote_* tokens carry it as a scalar; bundle
         tokens re-surface it through the endpoint's idempotent repeat. -->
    <section class="doc-notice" data-tone="accepted">
      <Icon name="check-circle" size={14} />
      <div class="doc-notice-body">
        <p>
          {q.acceptedBy ? 'Accepted by ' + q.acceptedBy : 'Accepted'}{acceptedDay ? ' on ' + acceptedDay : ''} — thank you.
          We'll be in touch to lock in a date{hasLadder ? ' once the deposit is received' : ''}.
        </p>
        {#if hasLadder && (q.depositLinkUrl || fetchedPayUrl)}
          <a class="doc-pay-cta" href={fetchedPayUrl || q.depositLinkUrl} target="_blank" rel="noopener">
            <Icon name="credit-card" size={14} /> Pay your {money(depositAmt)} deposit
          </a>
          <p class="doc-pay-note">Secure card payment — paying the deposit books your date.</p>
        {:else if hasLadder && endpointReady && FEATURES.cardPayments}
          <button class="doc-pay-cta" type="button" onclick={fetchDepositLink} disabled={linkFetching}>
            <Icon name="credit-card" size={14} /> {linkFetching ? 'Getting your payment link…' : 'Pay your ' + money(depositAmt) + ' deposit'}
          </button>
          <p class="doc-pay-note">Secure card payment — paying the deposit books your date.</p>
          {#if linkErr}<p class="dacc-err" role="alert">{linkErr}</p>{/if}
        {:else if hasLadder}
          <!-- No card payments for this business: a "Pay your deposit" button
               could only end in "no payment link is attached yet". -->
          <p class="doc-pay-note">{firstName} will send you how to pay the {money(depositAmt)} deposit.</p>
        {/if}
      </div>
    </section>
  {:else if stage === 'declined' && !outcome}
    <section class="doc-notice" data-tone="declined">
      <Icon name="close" size={14} />
      <p>This quote was declined{declinedDay ? ' on ' + declinedDay : ''}. If that was a mistake, or circumstances have changed, {#if BIZ.tel && BIZ.phone}call or text {firstName} at <a href={BIZ.tel}>{BIZ.phone}</a>.{:else}get in touch and we'll put it right.{/if}</p>
    </section>
  {/if}

  <!-- ─── Choose your service ──────────────────────────────────────────
       The whole reason this page exists as software and not paper: the
       customer picks a package and ticks the extras they want, and every
       number on the document — the hero, the table, the ladder, the deposit
       — recomputes in front of them. Selection lives in page state only;
       nothing is sent or saved until they accept. -->
  {#if interactive}
    <section class="doc-options">
      {#if hasTiers}
        <p class="doc-label">Choose your package</p>
        <div class="opt-tiers" role="radiogroup" aria-label="Service package">
          {#each tierKeys as k (k)}
            {@const tt = computeQuoteTotals(q, rawItems, { tier: k, optionKeys: selOpts })}
            {@const tierLines = rawItems.filter(x => isTierLine(x) && x.tier === k)}
            <!-- A package that is one line priced that line twice: $519.80 on
                 top (with tax and the extras ticked below) and $280.00 beside
                 the line — two prices for one choice. Line prices only show
                 when a package is made of parts. -->
            {@const showLineAmts = tierLines.length + (baseCount > 0 ? 1 : 0) > 1}
            <button
              type="button"
              class="opt-tier"
              class:sel={selTier === k}
              role="radio"
              aria-checked={selTier === k}
              onclick={() => chosenTier = k}
            >
              <span class="ot-head">
                <span class="ot-pick" aria-hidden="true">{#if selTier === k}<Icon name="check" size={11} />{/if}</span>
                <span class="ot-name">{tierLabel(k)}</span>
                <span class="ot-price num">{money(tt.grand)}</span>
              </span>
              <ul class="ot-lines">
                {#if baseCount > 0}
                  <li class="ot-base"><span class="ot-chev" aria-hidden="true">›</span><span>Everything in the standard scope</span></li>
                {/if}
                {#each tierLines as ln, li (li)}
                  <li>
                    <span class="ot-chev" aria-hidden="true">›</span>
                    <span class="ot-desc">{ln.description || 'Service'}</span>
                    {#if showLineAmts}<span class="ot-amt num">{money(menuAmountOf(ln))}</span>{/if}
                  </li>
                {/each}
              </ul>
            </button>
          {/each}
        </div>
      {/if}
      {#if hasOptions}
        <p class="doc-label" class:mt-opt={hasTiers}>Optional extras</p>
        <div class="opt-extras">
          {#each optionRows as r (r.key)}
            <label class="opt-extra">
              <input
                type="checkbox"
                checked={selOpts.has(r.key)}
                onchange={() => toggleOpt(r.key)}
              />
              <span class="oe-box" aria-hidden="true"><Icon name="check" size={12} /></span>
              <span class="oe-text">
                <span class="oe-desc">{r.it.description || 'Add-on'}</span>
                {#if r.it.unit || (Number(r.it.qty) || 1) > 1}
                  <span class="oe-unit">{(Number(r.it.qty) || 1) > 1 ? (Number(r.it.qty) || 1) + ' × ' + money(withTax(menuRateOf(r.it))) : r.it.unit}</span>
                {/if}
              </span>
              <span class="oe-price num">+{money(withTax(menuAmountOf(r.it)))}</span>
            </label>
          {/each}
        </div>
      {/if}
      <p class="doc-options-note">{includesHst ? 'Prices include ' + taxName + '. ' : ''}Your total updates as you choose — nothing is sent, booked or charged until you accept below.</p>
    </section>
  {/if}

  <!-- Line items -->
  {#if items.length > 0}
    <section class="doc-items" role="table" aria-label="Quote line items">
      <header class="doc-row doc-row-head" role="row">
        <span role="columnheader">Description</span>
        <span class="right cell-qr" role="columnheader">Qty</span>
        <span class="right cell-qr" role="columnheader">Rate</span>
        <span class="right" role="columnheader">Amount</span>
      </header>
      {#each items as it, i (i)}
        {@const isDisc = it.kind === 'discount'}
        {@const amt = isDisc
          ? (it.percent ? -(grossSubtotal * (Number(it.rate) || 0) / 100) : -(Number(it.amount) || Number(it.rate) || 0))
          : lineAmount(it)}
        <div class="doc-row" class:is-discount={isDisc} role="row">
          <span class="doc-desc" role="cell">
            <span class="doc-desc-text">{it.description || LINE_FALLBACK}</span>
            <!-- A counted unit already sits under the Qty figure ("1,800 / sq ft");
                 only a whole-job unit ("flat") still labels the description. -->
            {#if it.unit && !isDisc && !qtyUnit(it)}<span class="doc-unit">{it.unit}</span>{/if}
            {#if isTierLine(it)}<span class="doc-unit">{tierLabel(it.tier)} package</span>{/if}
            {#if isOptionLine(it)}<span class="doc-unit">add-on</span>{/if}
            {#if isDisc && it.percent}<span class="doc-unit">({Number(it.rate) || 0}%)</span>{/if}
            {#if !isDisc && (Number(it.qty) || 1) > 1 && Number(it.rate) > 0}<span class="doc-sub num">{countWords(it)} × {money(it.rate)}</span>{/if}
          </span>
          <!-- Tabular figures in the document's own face: in mono, the line
               amounts were the one column set in a different font from the
               subtotal and total right under them. -->
          <span class="right num cell-qr" role="cell">{#if isDisc}—{:else}{qtyFigure(it)}{#if qtyUnit(it)}<span class="doc-qunit">{qtyUnit(it)}</span>{/if}{/if}</span>
          <span class="right num cell-qr" role="cell">{isDisc ? (it.percent ? (Number(it.rate) || 0) + '%' : money(Number(it.rate) || 0)) : money(it.rate)}</span>
          <span class="right num" role="cell">{money(amt)}</span>
        </div>
      {/each}
    </section>
  {/if}

  <!-- Totals + deposit ladder.
       When a deposit % is stored on the quote, we surface it as a structured
       sub-block under the grand total so the client sees the upfront amount
       and the remaining balance in plain English — not buried in scope text. -->
  <section class="doc-totals">
    {#if ladderAddsUp}
      <div class="doc-trow"><span>Subtotal</span><span class="num">{money(grossSubtotal)}</span></div>
      {#if discountAmt > 0}
        <div class="doc-trow doc-disc-row"><span>Discount</span><span class="num">−{money(discountAmt)}</span></div>
        <div class="doc-trow"><span>Subtotal after discount</span><span class="num">{money(netSubtotal)}</span></div>
      {/if}
      {#if includesHst}<div class="doc-trow"><span>{taxName} ({(hstRate * 100).toFixed(0)}%)</span><span class="num">{money(hst)}</span></div>{/if}
    {/if}
    <div class="doc-trow doc-grand"><span>Total</span><span class="num">{money(total)}</span></div>
    {#if hasLadder}
      <div class="doc-deposit">
        <div class="doc-trow doc-dep-row">
          <span>Deposit to schedule{depositPct > 0 ? ` (${depositPct}%)` : ''}</span>
          <span class="num">{money(depositAmt)}</span>
        </div>
        <div class="doc-trow doc-bal-row">
          <span>Balance on completion</span>
          <span class="num">{money(balanceAmt)}</span>
        </div>
        <p class="doc-dep-note">Nothing is owed until you accept. The deposit books your date; the balance is invoiced when the work is finished.</p>
      </div>
    {/if}
  </section>

  <!-- ─── The next step ────────────────────────────────────────────────
       This document exists to be accepted, and the yes now happens HERE:
       tap Accept, type your name, confirm. The endpoint behind it
       (quoteAccept — docs/quote-acceptance.md) validates the share token,
       recomputes the money from its own copy of the quote, flips the
       status exactly once, and hands back the deposit payment link when
       one applies. Text / call / email stay as the human-speed paths —
       some customers will always rather talk, and that must stay easy. -->
  {#if outcome}
    <!-- Settled on THIS page, this session. The server's 200 is the record:
         its message renders verbatim, its money outranks the page's. -->
    <section class="doc-accept" data-mode="done">
      <div class="dacc-done" role="status">
        <span class="dacc-done-mark" data-tone={outcome.status === 'accepted' ? 'accepted' : 'declined'} aria-hidden="true">
          <Icon name="check" size={18} />
        </span>
        {#if outcome.status === 'accepted'}
          <h3 class="dacc-done-title">You're booked</h3>
          <p class="dacc-done-sub">
            {#if outcome.already}{outcome.message || 'Already accepted — nothing more to do.'}{:else}{firstName} will be in touch to confirm timing.{/if}
          </p>
          <div class="dacc-recap">
            <div class="dacc-recap-head">
              <span class="dacc-recap-quote">Quote {quoteRef}</span>
              {#if selectionSummary || jobLabel}<span class="dacc-recap-what">{selectionSummary || jobLabel}</span>{/if}
            </div>
            <div class="dacc-recap-row"><span>Total{includesHst ? ' (' + taxName + ' included)' : ''}</span><span class="num">{money(doneTotal)}</span></div>
            {#if doneDeposit > 0}
              <div class="dacc-recap-row"><span>Deposit to book your date</span><span class="num">{money(doneDeposit)}</span></div>
              <div class="dacc-recap-row dim"><span>Balance on completion</span><span class="num">{money(doneBalance)}</span></div>
            {/if}
            {#if !outcome.already && typedName.trim()}
              <div class="dacc-recap-row dim"><span>Accepted by</span><span class="wrapv">{typedName.trim()} · {longDate(todayISO())}</span></div>
            {/if}
            {#if outcome.requestedDate}
              <div class="dacc-recap-row"><span>Day you picked</span><span class="wrapv">{longDay(outcome.requestedDate)} · {firstName} will confirm</span></div>
            {:else if acceptWhen && !bookDate && !outcome.already}
              <div class="dacc-recap-row"><span>When</span><span class="wrapv">{ACCEPT_TIMINGS.find((t) => t.key === acceptWhen)?.label || acceptWhen} · {firstName} will confirm</span></div>
            {:else if bookDate && !outcome.already}
              <div class="dacc-recap-row dim"><span>Day you picked</span><span class="wrapv">That day just filled up — {firstName} will be in touch to find another.</span></div>
            {/if}
          </div>
          {#if totalsDiverge}
            <p class="dacc-diverge">
              One number to flag: the recorded total came back {money(recordedTotal)} against the {money(sentPageGrand)} shown for your selection.
              {firstName} will confirm the final figure with you before anything goes ahead — nothing is charged until you say so.
            </p>
          {/if}
          {#if payUrl}
            <a class="doc-accept-cta dacc-pay" href={payUrl} target="_blank" rel="noopener">
              <span class="dac-main"><Icon name="credit-card" size={15} /> Pay your {doneDeposit > 0 ? money(doneDeposit) + ' ' : ''}deposit</span>
              <span class="dac-sub">Secure card payment — this locks in your date</span>
            </a>
            <p class="dacc-fine">No rush — the link keeps working, and e-transfer is fine too. {firstName} will sort the details in the confirmation text.</p>
          {:else if doneDeposit > 0}
            <p class="dacc-fine">{firstName} will send you how to pay the {money(doneDeposit)} deposit — paying it locks in your date.</p>
          {/if}
        {:else}
          <h3 class="dacc-done-title">Thanks for letting us know</h3>
          <p class="dacc-done-sub">{outcome.message || 'Understood — thanks for letting us know.'}</p>
          <p class="dacc-fine">If anything changes — timing, budget, scope — {firstName} is one text away. No hard feelings either way.</p>
        {/if}
        <!-- With no number on file this read "Call or text Dana at ." — the
             route that exists, or no line at all. -->
        {#if BIZ.tel && BIZ.phone}
          <p class="dacc-contact">Questions? Call or text {firstName} at <a href={BIZ.tel}>{BIZ.phone}</a>.</p>
        {:else if BIZ.email}
          <p class="dacc-contact">Questions? Email {firstName} at <a href="mailto:{BIZ.email}?subject={encodeURIComponent('Quote ' + quoteRef)}">{BIZ.email}</a>.</p>
        {/if}
      </div>
    </section>
  {:else if flow === 'blocked'}
    <!-- The endpoint said no, with a typed reason — settled elsewhere,
         expired, or a link that names nothing. Its copy is customer-ready
         and names a human; render it verbatim, keep a human reachable. -->
    <section class="doc-accept" data-mode="blocked">
      <div class="dacc-blocked" data-tone={blockTone} role="alert">
        <Icon name={blockTone === 'lapsed' ? 'clock' : 'close'} size={14} />
        <p>{blockMsg}</p>
      </div>
      <div class="doc-accept-alt">
        {#if BIZ.tel}
          <a class="daa-btn" href={BIZ.tel}>
            <Icon name="phone" size={13} />
            <span class="daa-text"><span class="daa-label">Call {firstName}</span><span class="daa-value">{BIZ.phone}</span></span>
          </a>
        {/if}
        {#if questionSms || smsPlain}
          <a class="daa-btn" href={questionSms || smsPlain}>
            <Icon name="messages" size={13} />
            <span class="daa-text"><span class="daa-label">Text instead</span><span class="daa-value">{BIZ.phone}</span></span>
          </a>
        {:else if BIZ.email}
          <a class="daa-btn" href={questionMailto}>
            <Icon name="mail" size={13} />
            <span class="daa-text"><span class="daa-label">Email instead</span><span class="daa-value daa-em">{BIZ.email}</span></span>
          </a>
        {/if}
      </div>
    </section>
  {:else if canAccept}
    <section class="doc-accept" bind:this={acceptEl}>
      {#if flow === 'accept'}
        <!-- The signature step: recap what's being agreed to, take the name,
             one confirming tap. One column, one thumb, 375px first. -->
        <p class="doc-accept-eyebrow">Almost done</p>
        <div class="dacc-recap">
          <div class="dacc-recap-head">
            <span class="dacc-recap-quote">Quote {quoteRef}</span>
            <span class="dacc-recap-what">{selectionSummary || jobLabel}</span>
          </div>
          <div class="dacc-recap-row"><span>Total{includesHst ? ' (' + taxName + ' included)' : ''}</span><span class="num">{money(total)}</span></div>
          {#if hasLadder}
            <div class="dacc-recap-row"><span>Deposit to book your date</span><span class="num">{money(depositAmt)}</span></div>
            <div class="dacc-recap-row dim"><span>Balance on completion</span><span class="num">{money(balanceAmt)}</span></div>
          {/if}
        </div>
        <label class="dacc-field">
          <span class="dacc-field-label">Your full name</span>
          <input
            class="dacc-input"
            class:is-err={nameErr}
            type="text"
            bind:value={typedName}
            bind:this={nameEl}
            maxlength="120"
            autocomplete="name"
            enterkeyhint="done"
            placeholder="First and last name"
            disabled={sending}
            onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit('accept'); } }}
          />
          <span class="dacc-hint">Typing your name here is your signature on this quote.</span>
        </label>
        {#if bookDays.length}
          <div class="dacc-field">
            <span class="dacc-field-label">Pick a day that suits you <span class="dacc-optional">(optional)</span></span>
            <div class="dacc-days" role="radiogroup" aria-label="Pick a day">
              {#each bookDays as d (d.date)}
                {@const c = dayChip(d.date)}
                <button type="button" class="dacc-day" class:sel={bookDate === d.date} role="radio" aria-checked={bookDate === d.date}
                  disabled={sending} onclick={() => (bookDate = bookDate === d.date ? '' : d.date)}>
                  <span class="dd-wd">{c.wd}</span><span class="dd-md">{c.md}</span>
                </button>
              {/each}
            </div>
            <span class="dacc-hint">Days {firstName} has room on. {firstName} confirms the time with you.</span>
          </div>
        {/if}
        <div class="dacc-field" class:dacc-hidden={!!bookDate}>
          <span class="dacc-field-label">{bookDays.length ? 'Or tell us roughly when' : 'When would you like it done?'} <span class="dacc-optional">(optional)</span></span>
          <div class="dacc-reasons" role="radiogroup" aria-label="When you'd like it done">
            {#each ACCEPT_TIMINGS as t (t.key)}
              <button type="button" class="dacc-reason" class:sel={acceptWhen === t.key} role="radio" aria-checked={acceptWhen === t.key}
                disabled={sending} onclick={() => (acceptWhen = acceptWhen === t.key ? '' : t.key)}>{t.label}</button>
            {/each}
          </div>
        </div>
        <label class="dacc-field">
          <span class="dacc-field-label">Anything we should know? <span class="dacc-optional">(optional)</span></span>
          <!-- Two lines, like the decline note: a single line cut its own
               hint off at "a dog in the" on a phone, and a gate code plus
               the best days rarely fits one. -->
          <textarea class="dacc-input dacc-note" bind:value={acceptNote} maxlength="300" rows="2" autocomplete="off"
            placeholder="Gate code, best days, a dog in the yard…" disabled={sending}></textarea>
        </label>
        {#if nameErr && !failMsg}<p class="dacc-err" role="alert">Please add your name so we know who this is from.</p>{/if}
        {#if failMsg}<p class="dacc-err" role="alert">{failMsg}</p>{/if}
        <button class="doc-accept-cta" type="button" onclick={() => submit('accept')} disabled={sending} aria-busy={sending}>
          <span class="dac-main">
            {#if sending}<span class="dacc-spin" aria-hidden="true"></span> Sending your acceptance…{:else}<Icon name="check" size={15} /> Confirm · {money(total)}{/if}
          </span>
          {#if !sending}<span class="dac-sub">Nothing is charged now{hasLadder ? ' — the deposit is a separate, secure step' : ''}</span>{/if}
        </button>
        <button class="dacc-back" type="button" onclick={backToIdle} disabled={sending}>Go back</button>
      {:else if flow === 'decline'}
        <!-- Declining must feel as safe as accepting — polite, optional
             everything, and never styled like an error. -->
        <p class="doc-accept-eyebrow">No problem at all</p>
        <p class="doc-accept-lead">Mind saying why? It helps {firstName} quote better next time — every part of this is optional.</p>
        <div class="dacc-reasons" role="radiogroup" aria-label="Reason for declining">
          {#each DECLINE_REASONS as r (r.key)}
            <button
              type="button"
              class="dacc-reason"
              class:sel={declineReason === r.key}
              role="radio"
              aria-checked={declineReason === r.key}
              onclick={() => declineReason = declineReason === r.key ? '' : r.key}
              disabled={sending}
            >{r.label}</button>
          {/each}
        </div>
        <textarea
          class="dacc-input dacc-note"
          bind:value={declineNote}
          maxlength="300"
          rows="3"
          placeholder="Anything else {firstName} should know? (optional)"
          disabled={sending}
        ></textarea>
        <label class="dacc-field">
          <span class="dacc-field-label">Your name <span class="dacc-optional">(optional)</span></span>
          <input class="dacc-input" type="text" bind:value={typedName} maxlength="120" autocomplete="name" disabled={sending} />
        </label>
        {#if failMsg}<p class="dacc-err" role="alert">{failMsg}</p>{/if}
        <button class="dacc-send-decline" type="button" onclick={() => submit('decline')} disabled={sending} aria-busy={sending}>
          {#if sending}<span class="dacc-spin dacc-spin-ink" aria-hidden="true"></span> Sending…{:else}Send — decline quote {quoteRef}{/if}
        </button>
        <button class="dacc-back" type="button" onclick={backToIdle} disabled={sending}>Go back</button>
      {:else}
        <!-- Idle: the ask. One solid cobalt moment, money on the button so
             the customer knows exactly what their tap means. -->
        <p class="doc-accept-eyebrow">Ready to go ahead?</p>
        <p class="doc-accept-lead">
          <span class="dal-screen">Accept right here — it takes about ten seconds.</span>
          {#if hasLadder}A {money(depositAmt)} deposit locks in your date — {firstName} will send you the details — and the balance is invoiced when the work is done.{:else}{firstName} will be in touch to confirm timing, and the invoice comes after the work is finished.{/if}
        </p>
        <button class="doc-accept-cta" type="button" onclick={openAccept} bind:this={acceptBtnEl}>
          <!-- "Accept quote #1001 — $56.50" wrapped to two lines; the number
               is the office's, the money is the customer's. -->
          <span class="dac-main"><Icon name="check" size={15} /> Accept · {money(total)}</span>
          {#if selectionSummary || jobLabel}<span class="dac-sub">{selectionSummary || jobLabel}</span>{/if}
        </button>
        <div class="doc-accept-alt">
          {#if BIZ.tel}
            <a class="daa-btn" href={BIZ.tel}>
              <Icon name="phone" size={13} />
              <span class="daa-text"><span class="daa-label">Questions? Call {firstName}</span><span class="daa-value">{BIZ.phone}</span></span>
            </a>
          {/if}
          <!-- A NEUTRAL text. This button sits under the label "text
               {firstName}" beside "Questions? Call" — it must not hand the
               customer a pre-written acceptance of a price they have not
               agreed to. Accepting by text is one row down, labelled as such.

               GUARDED: with no number set this rendered `href=""` — a button
               that reloads the page, under a label promising to open a text. -->
          {#if questionSms || smsPlain}
            <a class="daa-btn" href={questionSms || smsPlain}>
              <Icon name="messages" size={13} />
              <span class="daa-text"><span class="daa-label">Or text a question</span><span class="daa-value">{BIZ.phone}</span></span>
            </a>
          {/if}
        </div>
        <div class="dacc-foot">
          <!-- `acceptMailto` is built from BIZ.email, so with no inbox set it
               was `mailto:?subject=…` — an acceptance addressed to nobody, on
               the one control this document exists to have pressed. -->
          {#if BIZ.email}<a class="dacc-mail" href={acceptMailto}>Prefer email? An acceptance is already written for you</a>{/if}
          {#if acceptSms}<a class="dacc-mail" href={acceptSms}>Or accept by text — same, already written</a>{/if}
          <button class="dacc-decline-link" type="button" onclick={openDecline}>Not going ahead? Let {firstName} know</button>
        </div>
      {/if}
      <!-- PRINT-ONLY, and the printed quote's only route to a human. Composed
           from whichever routes exist so it never reads "email  or call ". -->
      {#if BIZ.email || BIZ.phone}
        <p class="doc-accept-print" aria-hidden="true">
          To accept, {[BIZ.email ? 'email ' + BIZ.email : '', BIZ.phone ? 'call ' + BIZ.phone : ''].filter(Boolean).join(' or ')} and quote {quoteRef}.
        </p>
      {/if}
    </section>
  {:else}
    <!-- ─── The terminal states ──────────────────────────────────────────
         Expired, declined and already-accepted quotes used to hide this whole
         block, so a customer reading one to the end arrived at a single
         sentence and nothing to do — on a document whose entire job is to be
         acted on. Each state now closes with the thing a person in it actually
         wants: refreshed pricing, a way back in, or a line to the crew. Every
         route opens the CUSTOMER's own app with the message written; nothing
         is sent, booked or charged from this page. -->
    <section class="doc-accept" data-mode="next">
      {#if lapsed}
        <p class="doc-accept-eyebrow">This pricing has aged out</p>
        <p class="doc-accept-lead">
          A quote holds for a set window so the numbers stay honest. Ask {firstName} for a fresh one — it commits you to nothing.
        </p>
        {#if refreshSms}
          <a class="doc-accept-cta" href={refreshSms}>
            <span class="dac-main"><Icon name="messages" size={15} /> Ask {firstName} for updated pricing</span>
            <span class="dac-sub">Opens your messages with it already written</span>
          </a>
        {/if}
      {:else if stage === 'declined'}
        <p class="doc-accept-eyebrow">Nothing owing, nothing pending</p>
        <p class="doc-accept-lead">
          This one is closed{declinedDay ? ' as of ' + declinedDay : ''} — no follow-up, no invoice. If timing, budget or scope has moved since, {firstName} will happily reissue it at today's prices.
        </p>
        {#if reopenSms}
          <a class="doc-accept-cta" href={reopenSms}>
            <span class="dac-main"><Icon name="messages" size={15} /> Pick this back up</span>
            <span class="dac-sub">Opens your messages with it already written</span>
          </a>
        {/if}
      {:else}
        <p class="doc-accept-eyebrow">You're booked</p>
        <p class="doc-accept-lead">
          <!-- The examples used to end "a window that sticks". This component
               prints Sam's snow proposals too, where the crew arrives at 4am
               in a Toolcat and the useful warnings are about where the piles
               go — so the list stays with the ones true of any visit. -->
          <!-- "Straight to the crew" was the wrong promise from a one-person
               business, and asking for a note they already left read as if it
               got lost. Their note is echoed back; the ask stays for the rest. -->
          {firstName} will be in touch to lock in a date{hasLadder ? ' once the deposit is in' : ''}.
          {#if q?.acceptedNote}
            Your note is on the job: “{q.acceptedNote}”. Anything else worth knowing before we arrive, send it any time.
          {:else}
            Anything worth flagging before we arrive — gate codes, parking, a dog in the yard, somewhere to avoid — send it now and it goes on the job.
          {/if}
        </p>
        {#if questionSms}
          <a class="doc-accept-cta" href={questionSms}>
            <span class="dac-main"><Icon name="messages" size={15} /> Text {firstName} about the job</span>
            {#if selectionSummary || jobLabel}<span class="dac-sub">{selectionSummary || jobLabel}</span>{/if}
          </a>
        {/if}
      {/if}
      <div class="doc-accept-alt">
        {#if BIZ.tel}
          <a class="daa-btn" href={BIZ.tel}>
            <Icon name="phone" size={13} />
            <span class="daa-text"><span class="daa-label">Rather talk? Call {firstName}</span><span class="daa-value">{BIZ.phone}</span></span>
          </a>
        {/if}
        <!-- Both mailtos are built from BIZ.email; with none set the button
             offered "Or email" over a blank line and opened the customer's
             mail app addressed to nobody. -->
        {#if BIZ.email}
          <a class="daa-btn" href={lapsed ? refreshMailto : questionMailto}>
            <Icon name="mail" size={13} />
            <span class="daa-text"><span class="daa-label">{BIZ.tel ? 'Or email' : 'Email'}</span><span class="daa-value daa-em">{BIZ.email}</span></span>
          </a>
        {/if}
      </div>
      <!-- PRINT-ONLY — the printed page's only route to a human. -->
      {#if BIZ.phone || BIZ.email}
        {@const route = [BIZ.phone ? 'call ' + BIZ.phone : '', BIZ.email ? 'email ' + BIZ.email : ''].filter(Boolean).join(' or ')}
        <p class="doc-accept-print" aria-hidden="true">
          {#if lapsed}For updated pricing on quote {quoteRef}, {route}.
          {:else}Questions about quote {quoteRef}? To reach us, {route}.{/if}
        </p>
      {/if}
    </section>
  {/if}

  {#if q.notes}
    <section class="doc-notes">
      <p class="doc-label">Scope of work</p>
      <p class="doc-body">{q.notes}</p>
    </section>
  {/if}

  {#if Array.isArray(q.bullets) && q.bullets.length > 0}
    <!-- Structured "What's included" / "Specialized method" list. Matches the
         polish of the Monaco proposal PDFs — each line gets a chevron and
         clean spacing, far easier for clients to scan than a paragraph. -->
    <section class="doc-notes doc-bullets">
      <p class="doc-label">{q.bulletsTitle || "What's included"}</p>
      <ul class="bullet-list">
        {#each q.bullets as line, idx (idx)}
          {#if line}<li><span class="bullet-chev" aria-hidden="true">›</span><span>{line}</span></li>{/if}
        {/each}
      </ul>
    </section>
  {/if}

  {#if q.terms}
    <section class="doc-notes">
      <p class="doc-label">Terms</p>
      <p class="doc-body">{q.terms}</p>
    </section>
  {/if}

  <!-- Footer — see the long note on InvoicePublic's footer. Every segment
       resolves to '' on a build that is not the house's, so the separators
       are drawn by CSS between adjacent segments rather than typed as text
       between them. Typed, they survived their own missing field: an operator
       part-way through Settings shipped "· ·  · " and a bare "Business #" on
       the document a stranger uses to judge whether the company is real.
       Byte-identical on the house build. -->
  <footer class="doc-foot">
    <p class="doc-foot-line">
      {#if BIZ.name}<span class="doc-foot-seg"><strong>{BIZ.name}</strong></span>{/if}
      {#if BIZ.owner}<span class="doc-foot-seg">{BIZ.owner}</span>{/if}
      {#if BIZ.tel && BIZ.phone}<span class="doc-foot-seg"><a href={BIZ.tel}>{BIZ.phone}</a></span>{/if}
      {#if BIZ.email}<span class="doc-foot-seg"><a href="mailto:{BIZ.email}?subject={encodeURIComponent('Quote ' + quoteRef)}">{BIZ.email}</a></span>{/if}
    </p>
    <p class="doc-foot-line dim">
      {#if siteUrl}<span class="doc-foot-seg"><a href={siteUrl} target="_blank" rel="noopener" data-print-url="off">{siteHost}</a></span>{/if}
      {#if !['accepted', 'won', 'declined', 'lost'].includes(stage)}<span class="doc-foot-seg">{expiryDate ? 'This quote is valid until ' + longDate(expiryDate) : 'Quote valid 30 days from issue date'}</span>{/if}
      {#if BIZ.bizNum}<span class="doc-foot-seg">Business # {BIZ.bizNum}</span>{/if}
    </p>
    {#if hostUrl}<p class="doc-foot-line doc-foot-url">{hostUrl}</p>{/if}
  </footer>

</article>
{:else}
  <p class="doc-empty">Quote not found.</p>
{/if}

{#if sticky && canAccept && flow === 'idle' && !acceptInView}
  <div class="sticky-cta">
    <button class="sticky-btn" type="button" onclick={stickyAccept}>
      <Icon name="check" size={16} /> {interactive ? 'Choose and accept' : 'Accept · ' + money(total)}
    </button>
  </div>
{/if}

<style>
  .doc {
    max-width: 880px;
    margin-inline: auto;
    padding: clamp(20px, 4vw, 48px);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-xl);
    background: var(--panel-fill);
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
    color: var(--ink-0);
    font-family: var(--font-sans);
    font-feature-settings: "ss01", "ss03";
    line-height: 1.5;
    position: relative;
  }
  /* Print button — floats in the corner, hidden when printing so the
     customer's PDF only contains the actual document. */
  .doc-print {
    appearance: none;
    position: absolute;
    top: 14px;
    right: 14px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 6px 12px;
    border-radius: var(--r-pill);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .doc-print:hover {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    color: var(--cwc-cobalt-2);
  }
  .doc-empty { text-align: center; color: var(--ink-3); padding: var(--s-9); }

  /* Header */
  .doc-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--s-4);
    padding-bottom: var(--s-4);
    border-bottom: 1px solid var(--line-3);
  }
  .doc-brand { display: flex; align-items: center; gap: var(--s-3); min-width: 0; }
  /* The business's monogram — a flat square with its initials, the same on
     the quote, the invoice and the proposal bundle. */
  .doc-mark {
    width: 52px; height: 52px;
    border-radius: 10px;
    background: var(--accent-solid);
    position: relative;
    flex-shrink: 0;
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.264) inset;
    display: grid;
    place-items: center;
    color: #fff;
    font-family: var(--font-display);
    font-weight: 700;
    letter-spacing: 0.02em;
    font-size: 19px;
  }
  .doc-co-name {
    font-family: var(--font-display);
    font-weight: 600;
    font-size: var(--t-lg);
    letter-spacing: -0.02em;
    margin: 0;
  }
  .doc-co-tag  { font-size: var(--t-xs); color: var(--ink-2); margin: 3px 0 0; }
  .doc-meta { text-align: right; flex-shrink: 0; }
  /* Sentence case — see InvoicePublic. */
  .doc-kind  { font-size: var(--t-label); color: var(--ink-3); letter-spacing: 0.01em; font-weight: 600; margin: 0; }
  /* The reference, not the headline: "#1001" in a 2xl code font was the
     biggest thing on the page a customer opens to see a price. */
  .doc-num   {
    font-size: var(--t-lg);
    font-weight: 600;
    margin: 4px 0 2px;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
    color: var(--ink-0);
  }
  .doc-date  { font-size: var(--t-label); color: var(--ink-2); margin: 0 0 8px; }
  .doc-stamp {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 600;
    padding: 4px 10px;
    border-radius: var(--r-pill);
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  /* Tone dot — stage colour lives here, not in the numbers. */
  .doc-stamp::before {
    content: '';
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
    flex-shrink: 0;
  }
  .doc-stamp[data-stage="draft"]    { color: var(--cwc-cobalt-2); background: rgba(5, 150, 105,0.10); border: 1px solid rgba(5, 150, 105,0.28); }
  .doc-stamp[data-stage="sent"]     { color: var(--cwc-cobalt-2); background: rgba(5, 150, 105,0.10); border: 1px solid rgba(5, 150, 105,0.28); }
  .doc-stamp[data-stage="viewed"]   { color: var(--cwc-cobalt-2); background: rgba(5, 150, 105,0.10); border: 1px solid rgba(5, 150, 105,0.28); }
  .doc-stamp[data-stage="accepted"] { color: var(--green); background: rgba(76,183,130,0.10); border: 1px solid rgba(76,183,130,0.30); }
  .doc-stamp[data-stage="declined"] { color: var(--negative); background: rgba(221,122,110,0.10); border: 1px solid rgba(221,122,110,0.30); }
  .doc-stamp[data-stage="expired"]  { color: var(--ink-3); background: rgba(15, 23, 42, 0.06); border: 1px solid var(--line); }

  /* Billed-to + amount band */
  .doc-billed {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--s-5);
    padding: var(--s-5) 0;
    border-bottom: 1px solid var(--line);
  }
  .doc-billed-who { min-width: 0; }
  .doc-label { font-size: var(--t-label); color: var(--ink-3); letter-spacing: 0.01em; font-weight: 600; margin: 0 0 6px; }
  .doc-name  {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    margin: 0 0 4px;
    color: var(--ink-0);
  }
  .doc-subtitle { font-size: var(--t-sm); color: var(--ink-2); margin: 0 0 8px; overflow-wrap: anywhere; }
  .doc-contact {
    display: grid;
    grid-template-columns: 14px minmax(0, 1fr);
    align-items: start;
    gap: 7px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    margin: 3px 0;
  }
  .doc-contact span { min-width: 0; overflow-wrap: anywhere; }
  .doc-contact :global(svg) { margin-top: 2px; }
  .doc-due { text-align: right; }
  /* Hero quote total — always ink. Stage tone lives in the header stamp,
     never in the number itself. */
  .doc-amount {
    font-family: var(--font-display);
    font-size: var(--t-3xl);
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1;
    margin: 0;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
  }
  .doc-duedate { font-size: var(--t-label); color: var(--ink-2); margin: 8px 0 0; font-variant-numeric: tabular-nums; }
  .doc-duedate.is-soon     { color: var(--amber); }
  .doc-duedate.is-lapsed   { color: var(--ink-3); }
  .doc-duedate.is-accepted { color: var(--green); }
  .doc-taxnote { font-size: var(--t-xs); color: var(--ink-3); margin: 3px 0 0; }
  .doc-package {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-1);
    margin: 8px 0 0;
  }

  /* ─── Choose your service — package cards + extras ─────────────────────
     One hairline-ruled band, same rhythm as the rest of the document. The
     tier cards are true choices (they own state), so they get panels; the
     selected one is marked by the accent edge + a filled pick dot — no
     washes, no glows. */
  .doc-options {
    padding: var(--s-5) 0 var(--s-4);
    border-top: 1px solid var(--line);
    margin-top: var(--s-4);
  }
  /* Straight after the billed-to block, whose own bottom rule already
     closes it: two hairlines 16px apart read as an empty section. */
  .doc-billed + .doc-options { border-top: 0; margin-top: 0; }
  .doc-options .doc-label { margin-bottom: 10px; }
  .doc-options .doc-label.mt-opt { margin-top: var(--s-5); }
  .opt-tiers {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: var(--s-3);
    align-items: stretch;
  }
  .opt-tier {
    appearance: none;
    font: inherit;
    text-align: left;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 44px;
    padding: var(--s-4);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: var(--panel-2-fill);
    color: var(--ink-1);
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .opt-tier:hover { border-color: var(--line-3); }
  .opt-tier.sel { border-color: var(--accent); }
  .opt-tier:focus-visible { outline: 2px solid var(--cwc-cobalt-2); outline-offset: 2px; }
  .ot-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
  /* Pick dot — hollow ring until chosen; the check rides a solid cobalt
     fill (--accent-solid clears AA under white). */
  .ot-pick {
    width: 18px; height: 18px;
    flex-shrink: 0;
    border-radius: 50%;
    border: 1.5px solid var(--line-3);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .opt-tier.sel .ot-pick { background: var(--accent-solid); border-color: var(--accent-solid); }
  .ot-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); flex: 1; min-width: 0; }
  .ot-price {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .ot-lines {
    list-style: none;
    margin: 0;
    padding: 10px 0 0;
    border-top: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .ot-lines li {
    display: flex;
    align-items: baseline;
    gap: 7px;
    font-size: var(--t-xs);
    color: var(--ink-1);
    line-height: 1.45;
  }
  .ot-chev { color: var(--cwc-cobalt-2); font-weight: 600; flex-shrink: 0; }
  .ot-base { color: var(--ink-3); }
  .ot-base .ot-chev { color: var(--ink-3); }
  .ot-desc { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .ot-amt {
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }

  /* Extras — full-width tap rows, native checkbox driving a drawn box. */
  .opt-extras { display: flex; flex-direction: column; }
  .opt-extra {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    padding: 8px 2px;
    border-top: 1px solid var(--line);
    cursor: pointer;
  }
  .opt-extra:first-of-type { border-top: none; }
  .opt-extra input {
    position: absolute;
    opacity: 0;
    width: 1px; height: 1px;
    pointer-events: none;
  }
  .oe-box {
    width: 20px; height: 20px;
    flex-shrink: 0;
    border-radius: 6px;
    border: 1.5px solid var(--line-3);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: transparent;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .opt-extra:hover .oe-box { border-color: var(--ink-3); }
  .opt-extra input:checked + .oe-box {
    background: var(--accent-solid);
    border-color: var(--accent-solid);
    color: #fff;
  }
  .opt-extra input:focus-visible + .oe-box { outline: 2px solid var(--cwc-cobalt-2); outline-offset: 2px; }
  .oe-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .oe-desc { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); overflow-wrap: anywhere; }
  .oe-unit { font-size: var(--t-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .oe-price {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .opt-extra input:checked ~ .oe-price { color: var(--ink-0); }
  .doc-options-note {
    margin: var(--s-3) 0 0;
    font-size: var(--t-label);
    color: var(--ink-3);
    line-height: 1.5;
  }

  /* Stage notice — one hairline-ruled strip, no card. */
  .doc-notice {
    display: grid;
    grid-template-columns: 16px minmax(0, 1fr);
    align-items: start;
    gap: 10px;
    margin-top: var(--s-4);
    padding: var(--s-3) 0 0;
    border-top: 1px solid var(--line);
  }
  .doc-notice p { margin: 0; font-size: var(--t-sm); color: var(--ink-2); line-height: 1.55; }
  .doc-notice a { color: var(--cwc-cobalt-2); text-decoration: none; font-weight: 600; }
  .doc-notice a:hover { text-decoration: underline; }
  .doc-notice :global(svg) { margin-top: 2px; }
  .doc-notice[data-tone="lapsed"]   { color: var(--amber); }
  .doc-notice[data-tone="accepted"] { color: var(--green); }
  .doc-notice[data-tone="declined"] { color: var(--ink-3); }

  /* Line items — magazine-style: each row gets a hairline divider, generous
     vertical rhythm, tabular nums on numbers, ink-1 description text. */
  .doc-items { padding: var(--s-5) 0; border-bottom: 1px solid var(--line); }
  .doc-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 60px 110px 120px;
    gap: var(--s-3);
    padding: 12px 0;
    align-items: center;
    font-size: var(--t-sm);
    border-bottom: 1px solid var(--line);
  }
  .doc-row:last-child { border-bottom: none; padding-bottom: 4px; }
  .doc-row-head {
    color: var(--ink-3);
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 0 0 var(--s-2);
    border-bottom: 1px solid var(--line-2);
    margin-bottom: 4px;
  }
  .right { text-align: right; }
  .doc-desc { display: block; font-weight: 600; color: var(--ink-0); min-width: 0; }
  .doc-desc-text { overflow-wrap: anywhere; }
  .doc-unit { font-size: var(--t-xs); color: var(--ink-3); font-weight: 400; margin-left: 6px; }
  /* qty × rate sub-line — only rendered when qty > 1; only shown on phones
     where the Qty/Rate columns collapse away. */
  .doc-sub { display: none; }
  .doc-qunit { display: block; font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); line-height: 1.2; }
  /* Discount tone rides on the figures only — the description stays ink. */
  .doc-row.is-discount .num { color: var(--negative); }
  .doc-row .num { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; color: var(--ink-1); }

  /* Totals — labels size to content, value column is a fixed 140px rail so
     every figure shares one right edge (the container right-aligns rows). */
  .doc-totals { padding-top: var(--s-4); display: flex; flex-direction: column; gap: 6px; align-items: flex-end; }
  .doc-trow {
    display: grid;
    grid-template-columns: auto 140px;
    gap: var(--s-3);
    font-size: var(--t-sm);
  }
  .doc-trow span:first-child { text-align: right; color: var(--ink-2); }
  .doc-trow span:last-child  {
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .doc-disc-row { color: var(--negative); }
  .doc-disc-row span:first-child { color: var(--negative); }
  .doc-grand {
    padding-top: var(--s-3);
    border-top: 1px solid var(--line-2);
    margin-top: var(--s-2);
    font-size: var(--t-lg);
    font-weight: 600;
  }
  .doc-grand span:first-child { color: var(--ink-0); font-weight: 600; }
  .doc-grand span:last-child  {
    font-family: var(--font-display);
    color: var(--ink-0);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
  }
  /* Deposit ladder — sits below the grand total in a quiet stepped panel.
     The upfront amount is the action the client must take; the balance is
     the closing payment. Both get tabular nums, both stay ink. */
  .doc-deposit {
    margin-top: var(--s-3);
    padding: var(--s-4);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--panel-2-fill);
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
    align-items: flex-end;
  }
  .doc-dep-row span:first-child { color: var(--ink-1); font-weight: 600; }
  .doc-dep-row span:last-child  {
    color: var(--ink-0);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
  }
  .doc-bal-row span:first-child { color: var(--ink-2); }
  .doc-bal-row span:last-child  {
    color: var(--ink-1);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
  }
  .doc-dep-note {
    margin: 2px 0 0;
    align-self: stretch;
    font-size: var(--t-label);
    color: var(--ink-3);
    line-height: 1.45;
    padding-top: 8px;
    border-top: 1px solid var(--line);
  }

  /* ─── Accept block ─────────────────────────────────────────────────── */
  .doc-accept {
    margin-top: var(--s-5);
    padding: var(--s-5);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    background: var(--panel-2-fill);
  }
  .doc-accept-eyebrow {
    font-size: var(--t-label);
    color: var(--cwc-cobalt-2);
    letter-spacing: 0.01em;
    font-weight: 600;
    margin: 0 0 8px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .doc-accept-eyebrow::before {
    content: '';
    width: 14px;
    height: 1.5px;
    background: var(--cwc-cobalt-2);
    flex-shrink: 0;
  }
  .doc-accept-lead { margin: 0 0 var(--s-4); font-size: var(--t-sm); color: var(--ink-2); line-height: 1.55; }
  /* The one solid cobalt moment on the quote. --accent-solid clears AA
     against the white label; --cwc-cobalt does not. */
  .doc-accept-cta {
    appearance: none;
    border: none;
    font: inherit;
    cursor: pointer;
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 2px;
    align-items: center;
    justify-content: center;
    text-align: center;
    text-decoration: none;
    min-height: 52px;
    padding: 13px 18px;
    border-radius: var(--r-md);
    color: #fff;
    background: var(--accent-solid);
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.168) inset;
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  /* No hover lift — same rule as InvoicePublic's pay button. The customer's
     accept control is the most consequential button in the product; the
     colour step is the affordance. */
  .doc-accept-cta:hover { background: var(--accent-solid-hover); }
  .doc-accept-cta:active { background: var(--accent-solid-press); transform: none; }
  .dac-main { display: inline-flex; align-items: center; gap: 8px; font-size: var(--t-md); font-weight: 600; letter-spacing: -0.01em; }
  .dac-sub  { font-size: var(--t-label); font-weight: 500; opacity: 0.88; overflow-wrap: anywhere; }

  .doc-accept-alt { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); margin-top: var(--s-3); }
  .daa-btn {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 10px 14px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: var(--panel-fill);
    color: var(--ink-1);
    text-decoration: none;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .daa-btn:hover { background: var(--accent-fill); border-color: var(--accent-edge); }
  .daa-text { display: flex; flex-direction: column; min-width: 0; }
  .daa-label { font-size: var(--t-label); color: var(--ink-3); font-weight: 600; }
  .daa-value { font-size: var(--t-sm); color: var(--ink-0); font-weight: 600; font-variant-numeric: tabular-nums; }
  /* Truncation rail — an email address is long and must not break mid-word
     inside a 375px button. Ellipsis beats a two-line wrap here; the address is
     spelled out in full in the footer and in the printed restatement. */
  .daa-em { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* Print-only restatement — tel:/mailto: links are dead on paper. */
  .doc-accept-print { display: none; }
  /* "Accept right here" points at a button paper doesn't have. */
  @media print { .dal-screen { display: none; } }

  /* ─── In-page accept flow ── the yes, captured where it happens ────────
     Same paper identity as the rest of the document: hairlines, panel
     fills, ink type. Cobalt stays reserved for the one primary action and
     focus rings; declining is deliberately quiet, never error-red. */
  .dacc-foot { display: flex; flex-direction: column; align-items: center; gap: 2px; margin-top: var(--s-3); }
  .dacc-mail, .dacc-decline-link {
    appearance: none;
    background: none;
    border: none;
    cursor: pointer;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-decoration: none;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    padding: 0 10px;
  }
  .dacc-mail:hover, .dacc-decline-link:hover { color: var(--cwc-cobalt-2); text-decoration: underline; }

  /* Recap ledger — what the tap agrees to, in document vocabulary. */
  .dacc-recap {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: var(--s-3) var(--s-4);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--panel-fill);
    margin-bottom: var(--s-4);
  }
  .dacc-recap-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--s-3);
    font-size: var(--t-sm);
    align-items: baseline;
  }
  .dacc-recap-row span:first-child { color: var(--ink-2); min-width: 0; overflow-wrap: anywhere; }
  .dacc-recap-row span:last-child {
    color: var(--ink-0);
    font-weight: 600;
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .dacc-recap-row .wrapv { white-space: normal; overflow-wrap: anywhere; min-width: 0; }
  /* A long value ("Priya Raman · October 17, 2026") took the auto track and
     crushed its label to "Acc / ept / ed / by". Rows that wrap their value
     keep the label whole and let the value take the rest. */
  .dacc-recap-row:has(.wrapv) { grid-template-columns: auto minmax(0, 1fr); }
  .dacc-recap-row:has(.wrapv) span:first-child { white-space: nowrap; overflow-wrap: normal; }
  .dacc-recap-row.dim span:first-child { color: var(--ink-3); }
  .dacc-recap-row.dim span:last-child  { color: var(--ink-1); }
  /* What's being agreed to — quote ref as an eyebrow, configuration in ink. */
  .dacc-recap-head {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--line);
  }
  .dacc-recap-quote { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .dacc-recap-what  { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); overflow-wrap: anywhere; }

  /* The signature field. 16px input text keeps iOS Safari from zooming the
     whole page when the keyboard opens — this flow is one-handed on 375px. */
  .dacc-field { display: block; margin-bottom: var(--s-3); }
  .dacc-field-label { display: block; font-size: var(--t-label); font-weight: 600; color: var(--ink-2); margin-bottom: 6px; }
  .dacc-optional { color: var(--ink-3); font-weight: 400; }
  .dacc-input {
    width: 100%;
    min-height: 48px;
    padding: 12px 14px;
    font: inherit;
    font-size: var(--t-md);
    color: var(--ink-0);
    background: var(--panel-fill);
    border: 1px solid var(--line-3);
    border-radius: var(--r-md);
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .dacc-input::placeholder { color: var(--ink-3); }
  .dacc-input:focus { outline: none; border-color: var(--cwc-cobalt-2); }
  .dacc-input.is-err { border-color: var(--negative); }
  .dacc-input:disabled { opacity: 0.6; }
  .dacc-note { resize: vertical; min-height: 76px; line-height: 1.5; margin-bottom: var(--s-3); }
  .dacc-hint { display: block; margin-top: 6px; font-size: var(--t-label); color: var(--ink-3); line-height: 1.45; }
  .dacc-err { margin: 0 0 var(--s-3); font-size: var(--t-xs); font-weight: 600; color: var(--negative); line-height: 1.5; }

  .dacc-back {
    appearance: none;
    background: none;
    border: none;
    cursor: pointer;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    min-height: 44px;
    width: 100%;
    margin-top: 2px;
  }
  .dacc-back:hover { color: var(--ink-1); }
  .dacc-back:disabled { opacity: 0.5; cursor: default; }
  .dacc-fine { margin: var(--s-3) 0 0; font-size: var(--t-label); color: var(--ink-3); line-height: 1.5; text-align: center; }

  /* Decline — reason chips + quiet send. */
  .dacc-days { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: var(--s-2); margin-bottom: 4px; }
  .dacc-day {
    appearance: none; font: inherit; display: grid; gap: 1px; justify-items: center; padding: 8px 4px; min-height: 52px;
    border-radius: var(--r-md, 10px); border: 1px solid var(--line-2); background: transparent; color: var(--ink-1); cursor: pointer;
  }
  .dacc-day .dd-wd { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }
  .dacc-day .dd-md { font-size: var(--t-sm); font-weight: 650; }
  .dacc-day.sel { border-color: var(--accent); background: var(--accent-fill); color: var(--ink-0); }
  .dacc-day.sel .dd-wd { color: var(--ink-1); }
  .dacc-hidden { display: none; }
  .dacc-reasons { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-2); margin-bottom: var(--s-3); }
  .dacc-reason {
    appearance: none;
    font: inherit;
    cursor: pointer;
    min-height: 44px;
    padding: 10px 12px;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    background: var(--panel-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .dacc-reason:hover { border-color: var(--line-3); }
  .dacc-reason.sel { border-color: var(--accent); color: var(--ink-0); background: var(--accent-fill); }
  .dacc-reason:focus-visible { outline: 2px solid var(--cwc-cobalt-2); outline-offset: 2px; }
  .dacc-send-decline {
    appearance: none;
    font: inherit;
    cursor: pointer;
    width: 100%;
    min-height: 48px;
    padding: 12px 16px;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    background: var(--panel-fill);
    border: 1px solid var(--line-3);
    border-radius: var(--r-md);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .dacc-send-decline:hover { border-color: var(--ink-3); }
  .dacc-send-decline:disabled, .doc-accept-cta:disabled { opacity: 0.7; cursor: default; transform: none; }

  /* In-flight spinner — a ring in the button's own colour. */
  .dacc-spin {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    border-radius: 50%;
    border: 2px solid rgba(15, 23, 42, 0.35);
    border-top-color: #fff;
    animation: dacc-rot 700ms linear infinite;
  }
  .dacc-spin-ink { border-color: var(--line-3); border-top-color: var(--ink-1); }
  @keyframes dacc-rot { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .dacc-spin { animation: none; } }

  /* Done — the settled confirmation. Green lives on the mark only. */
  .dacc-done { display: flex; flex-direction: column; align-items: center; text-align: center; }
  .dacc-done-mark {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1.5px solid var(--line-3);
    color: var(--ink-1);
    margin-bottom: var(--s-3);
  }
  .dacc-done-mark[data-tone="accepted"] { border-color: rgba(76,183,130,0.5); color: var(--green); }
  .dacc-done-title {
    margin: 0 0 6px;
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
  }
  .dacc-done-sub { margin: 0 0 var(--s-4); font-size: var(--t-sm); color: var(--ink-2); line-height: 1.55; max-width: 46ch; }
  .dacc-done .dacc-recap { width: 100%; text-align: left; }
  .dacc-done .dacc-fine { margin-top: var(--s-2); }
  /* Divergence — the one honest amber moment: the recorded number and the
     page's number disagreed, and the page says so instead of hiding it. */
  .dacc-diverge {
    margin: 0 0 var(--s-3);
    width: 100%;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs);
    color: var(--amber);
    line-height: 1.55;
    text-align: left;
  }
  .dacc-pay { width: 100%; }
  .dacc-contact { margin: var(--s-4) 0 0; font-size: var(--t-label); color: var(--ink-3); }
  .dacc-contact a { color: var(--ink-1); text-decoration: none; font-weight: 600; font-variant-numeric: tabular-nums; }
  .dacc-contact a:hover { color: var(--cwc-cobalt-2); text-decoration: underline; }

  /* Blocked — the endpoint's typed refusal, rendered verbatim. */
  .dacc-blocked {
    display: grid;
    grid-template-columns: 16px minmax(0, 1fr);
    gap: 10px;
    align-items: start;
    margin-bottom: var(--s-4);
  }
  .dacc-blocked p { margin: 0; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.55; }
  .dacc-blocked :global(svg) { margin-top: 2px; }
  .dacc-blocked[data-tone="lapsed"]  { color: var(--amber); }
  .dacc-blocked[data-tone="settled"] { color: var(--ink-2); }
  .dacc-blocked[data-tone="missing"] { color: var(--negative); }

  /* Settled-on-reload notice extras — the deposit rail lives inside the
     accepted notice so a customer re-opening their link can still pay. */
  .doc-notice-body { min-width: 0; display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
  .doc-notice-body .dacc-err { margin: 0; }
  .doc-pay-cta {
    appearance: none;
    font: inherit;
    cursor: pointer;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 46px;
    padding: 11px 18px;
    font-size: var(--t-sm);
    font-weight: 600;
    color: #fff;
    background: var(--accent-solid);
    border: none;
    border-radius: var(--r-md);
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.168) inset;
    transition: background var(--d-fast) var(--ease-out);
  }
  .doc-pay-cta:hover { background: var(--accent-solid-hover); }
  .doc-pay-cta:disabled { opacity: 0.7; cursor: default; }
  .doc-pay-note { font-size: var(--t-xs); color: var(--ink-3); margin: 0; }

  /* Notes / Terms */
  .doc-notes { padding-top: var(--s-4); margin-top: var(--s-3); border-top: 1px solid var(--line); }
  /* Bullets list — matches the source-PDF polish: chevron prefix, generous
     line height, no bullet point dots (they read amateur on a quote). */
  .doc-bullets .bullet-list {
    list-style: none;
    padding: 0;
    margin: var(--s-2) 0 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .doc-bullets .bullet-list li {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    font-size: var(--t-sm);
    color: var(--ink-1);
    line-height: 1.5;
  }
  .bullet-chev {
    color: var(--cwc-cobalt-2);
    font-weight: 600;
    font-size: var(--t-md);
    line-height: 1.4;
    flex-shrink: 0;
  }
  .doc-body { font-size: var(--t-sm); color: var(--ink-1); line-height: 1.55; margin: 4px 0 0; white-space: pre-wrap; }

  /* Footer */
  .doc-foot {
    margin-top: var(--s-4);
    padding-top: var(--s-3);
    border-top: 1px dashed var(--line-2);
    text-align: center;
  }
  .doc-foot-line { font-size: var(--t-label); color: var(--ink-2); margin: 3px 0; overflow-wrap: anywhere; }
  /* The separator belongs to the JOIN, never to a segment. */
  .doc-foot-seg + .doc-foot-seg::before { content: ' · '; color: var(--ink-3); }
  .doc-foot-line.dim { color: var(--ink-3); }
  .doc-foot-line strong { color: var(--ink-0); }
  .doc-foot-line a { color: var(--ink-1); text-decoration: none; }
  .doc-foot-line a:hover { color: var(--cwc-cobalt-2); text-decoration: underline; }
  .doc-foot-url { display: none; }

  @media (max-width: 720px) {
    .doc-billed { grid-template-columns: minmax(0, 1fr); gap: var(--s-4); }
    .doc-due { text-align: left; }
    .doc-row { grid-template-columns: minmax(0, 1fr) 40px 76px 84px; gap: var(--s-2); font-size: var(--t-label); }
    /* Totals become a full-width ledger — labels left, money right. */
    .doc-totals { align-items: stretch; }
    .doc-deposit { align-items: stretch; }
    .doc-trow { grid-template-columns: minmax(0, 1fr) auto; }
    .doc-trow span:first-child { text-align: left; }
    .doc-accept-alt { grid-template-columns: minmax(0, 1fr); }
    /* Print button moves inline above the letterhead on phones — right-
       aligned, full tap height, no overlap with the brand mark. */
    .doc-print {
      position: static;
      display: flex;
      width: max-content;
      min-height: 44px;
      align-items: center;
      margin: 0 0 var(--s-3) auto;
    }
    .doc-notice a, .doc-foot-line a { display: inline-block; padding: 6px 0; }
  }
  @media (max-width: 560px) {
    /* Phones: the four-column table collapses to description + amount.
       qty × rate detail moves to the sub-line under the description. */
    .doc-row { grid-template-columns: minmax(0, 1fr) auto; }
    .cell-qr { display: none; }
    .doc-sub {
      display: block;
      font-size: var(--t-xs);
      font-weight: 500;
      color: var(--ink-3);
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
    }
    .doc-head { flex-direction: column; gap: var(--s-3); }
    .doc-meta { text-align: left; }
    .doc-amount { font-size: var(--t-2xl); }
    /* Package cards stack full-width on phones — one thumb-height column. */
    .opt-tiers { grid-template-columns: minmax(0, 1fr); }
  }

  /* ─── Print stylesheet ──────────────────────────────────────────────────
     Same two jobs as InvoicePublic: unwrap whatever container the document
     is sitting in (in the admin app that is a fixed, height-capped,
     overflow-hidden modal — an unguarded print produced one clipped page),
     then render ink on paper. All container rules are gated on
     `body:has(.quote-doc)` so they cannot leak into the rest of the app. */
  @media print {
    @page { margin: 14mm; }

    :global(html:has(.quote-doc)),
    :global(body:has(.quote-doc)) {
      background: #fff !important;
      color: #111 !important;
      overflow: visible !important;
      height: auto !important;
    }
    :global(body:has(.quote-doc) .shell),
    :global(body:has(.quote-doc) .topbar),
    :global(body:has(.quote-doc) .bottom-nav),
    :global(body:has(.quote-doc) .toaster),
    :global(body:has(.quote-doc) .toast-sr),
    :global(body:has(.quote-doc) .scrim),
    :global(body:has(.quote-doc) .modal-head),
    :global(body:has(.quote-doc) .modal-close),
    :global(body:has(.quote-doc) .modal-foot),
    :global(body:has(.quote-doc) .dhero),
    :global(body:has(.quote-doc) .tab-row),
    :global(body:has(.quote-doc) .preview-eyebrow) { display: none !important; }
    :global(body:has(.quote-doc) .overlay) {
      position: static !important;
      display: block !important;
      padding: 0 !important;
      background: none !important;
    }
    :global(body:has(.quote-doc) .modal) {
      position: static !important;
      transform: none !important;
      width: auto !important;
      max-width: none !important;
      height: auto !important;
      max-height: none !important;
      overflow: visible !important;
      background: #fff !important;
      border: none !important;
      border-radius: 0 !important;
      box-shadow: none !important;
    }
    :global(body:has(.quote-doc) .modal-body) {
      overflow: visible !important;
      max-height: none !important;
      padding: 0 !important;
    }
    :global(body:has(.quote-doc) .dshell) { background: #fff !important; }
    :global(body:has(.quote-doc) .dshell .content) { padding: 0 !important; overflow: visible !important; }

    /* ── The document itself ── */
    .doc-print { display: none !important; }
    .doc {
      max-width: none;
      background: #fff !important;
      box-shadow: none !important;
      border: none !important;
      border-radius: 0 !important;
      padding: 0 !important;
      color: #111 !important;
      font-size: 11pt;
    }
    .doc :global(*) { color: inherit !important; box-shadow: none !important; }

    .doc-deposit, .doc-accept, .daa-btn, .dacc-recap {
      background: #fff !important;
      border: 1px solid #d4d4d8 !important;
    }
    .doc-head       { border-bottom-color: #c8c8cd !important; }
    .doc-billed,
    .doc-items,
    .doc-notes,
    .doc-notice,
    .doc-dep-note   { border-color: #e2e2e6 !important; }
    .doc-row        { border-bottom-color: #e8e8ec !important; }
    .doc-row-head   { border-bottom-color: #c8c8cd !important; color: #55555c !important; }
    .doc-grand      { border-top-color: #9a9aa2 !important; }
    .doc-foot       { border-top: 1px solid #d4d4d8 !important; }
    .doc-label, .doc-co-tag, .doc-date, .doc-unit, .doc-taxnote,
    .doc-dep-note, .doc-foot-line, .daa-label { color: #55555c !important; }

    .doc-mark {
      background: #fff !important;
      border: 1.5px solid #065F46 !important;
      color: #065F46 !important;
    }
    .doc-co-name, .doc-name, .doc-desc { color: #111 !important; }
    .doc-amount, .doc-grand span:last-child, .doc-dep-row span:last-child { color: #0a4ea0 !important; }
    .bullet-chev { color: #0a4ea0 !important; }
    .doc-accept-eyebrow { color: #0a4ea0 !important; }
    .doc-accept-eyebrow::before { background: #0a4ea0 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .doc-stamp { background: none !important; border: 1px solid currentColor !important; }
    .doc-stamp::before { display: none !important; }
    .doc-stamp[data-stage="accepted"] { color: #1a6b45 !important; }
    .doc-stamp[data-stage="declined"] { color: #9a2f24 !important; }
    .doc-stamp[data-stage="expired"]  { color: #55555c !important; }

    /* The choosers are dead on paper — the printed document IS the chosen
       configuration: the hero names the package (.doc-package) and every
       selected line sits in the items table with its package/add-on tag. */
    .doc-options { display: none !important; }

    /* Interactive accept controls are dead on paper — collapse the flow to
       a single printed instruction line. The settled DONE card's text
       (title, recap ledger, signature row) still prints: a customer who
       accepts and then saves a PDF gets their confirmation on it. */
    .doc-accept-cta, .doc-accept-alt, .dacc-foot, .dacc-field, .dacc-reasons,
    .dacc-note, .dacc-back, .dacc-send-decline, .dacc-err, .dacc-hint,
    .doc-pay-cta, .doc-pay-note, .dacc-contact, .dacc-spin { display: none !important; }
    .dacc-done-mark { border-color: currentColor !important; }
    .dacc-diverge { border-top-color: #e2e2e6 !important; }
    .dacc-recap-head { border-bottom-color: #e2e2e6 !important; }
    .doc-accept-print {
      display: block;
      margin: 0;
      font-size: 10.5pt;
      color: #0a4ea0 !important;
      overflow-wrap: anywhere;
    }
    .doc-foot-url { display: block; color: #55555c !important; }

    /* Restore the full table — a printed page is ~180mm wide, which can trip
       the 720px/560px collapse and silently drop the Qty and Rate columns. */
    .doc-row { grid-template-columns: minmax(0, 1fr) 52px 84px 96px !important; font-size: 10.5pt !important; }
    .cell-qr { display: block !important; }
    .doc-sub { display: none !important; }
    .doc-billed { grid-template-columns: minmax(0, 1fr) auto !important; }
    .doc-due { text-align: right !important; }
    .doc-head { flex-direction: row !important; }
    .doc-meta { text-align: right !important; }
    .doc-totals { align-items: flex-end !important; }
    .doc-deposit { align-items: flex-end !important; }
    .doc-trow { grid-template-columns: auto 130px !important; }
    .doc-trow span:first-child { text-align: right !important; }

    .doc-head, .doc-billed, .doc-totals, .doc-deposit,
    .doc-accept, .doc-foot, .doc-row, .doc-notes, .doc-notice {
      page-break-inside: avoid;
      break-inside: avoid;
    }
  }

  /* ── The one action, under the thumb ──────────────────────────────────
     On a phone the Accept / How to pay section sits a full scroll below the
     price. Until it is on screen, a bar pinned to the bottom carries the
     same action. Only on the customer's own page (`sticky`) — never inside
     the office's preview or a multi-quote bundle — and never on paper. */
  .sticky-cta {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 40;
    padding: 10px 16px calc(10px + env(safe-area-inset-bottom, 0px));
    background: color-mix(in srgb, var(--bg-0, #0b0b0d) 88%, transparent);
    -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
    border-top: 1px solid var(--line);
    animation: stickyUp var(--d-base, 220ms) var(--ease-out) both;
  }
  .sticky-btn {
    appearance: none; border: none; font: inherit; cursor: pointer; text-decoration: none;
    width: 100%; max-width: 560px; margin: 0 auto; min-height: 50px;
    display: flex; align-items: center; justify-content: center; gap: 8px;
    border-radius: var(--r-md); color: #fff; background: var(--accent-solid);
    font-size: var(--t-base); font-weight: 600; font-variant-numeric: tabular-nums;
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.168) inset;
  }
  .sticky-btn:hover { background: var(--accent-solid-hover); }
  .sticky-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  @keyframes stickyUp { from { transform: translateY(100%); } to { transform: none; } }
  @media (prefers-reduced-motion: reduce) { .sticky-cta { animation: none; } }
  @media print { .sticky-cta { display: none !important; } }
</style>
