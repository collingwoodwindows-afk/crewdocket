<script>
  // Customer-facing invoice document.
  // Identical render whether shown inside the admin drill (Preview tab) or
  // at a public share URL. NO admin UI in here.
  //
  // This is one of only two screens Sam's customers ever see, so three rules
  // govern every change below:
  //   1. Every figure is exact to the cent (moneyCents, never money) — a
  //      customer who is charged $487.31 must not read "$487".
  //   2. Every date is written out in plain English — never a raw ISO string.
  //   3. Every payment route is unambiguous, tappable on a phone, and
  //      survives the Print / Save PDF path onto paper.
  //
  // TWO INPUT SHAPES, ONE RENDER — the parity contract.
  // The drill feeds this component a LIVE invoice row plus a LIVE client row
  // (and a pre-normalized `items` prop). A share page feeds it ONE
  // publicShares doc — billTo*/client* spellings, `items` + legacy `lines`,
  // stamped subtotal/hst/grand — and no client at all. Both shapes resolve in
  // the normalisation block directly below the imports, and NOTHING after it
  // reads the raw props, so the preview and the page the customer opens from
  // a text cannot disagree about a name, a number, or a dollar.

  import { moneyCents as money, daysSince, NET_DAYS, toDateString, isoOffsetDays, normalizeInvoiceItems, invoiceFallbackLine, subtotalBreakdown, invoiceTotals, lineAmountOf, discountValueOf, HST_RATE, formatPhone, initials } from './format.js';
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
  import { isInvoicePaid, isCardLinkLive } from './pay.js';
  import { letterhead, etransferEmail, ownerFirstName, website, websiteUrl, taxLabel, reviewUrl } from './business.js';
  import Icon from './Icon.svelte';
  import JobPhotosPublic from './JobPhotosPublic.svelte';

  // `sticky`: the customer's own page (PublicApp) — pin the way to pay.
  let { invoice, client = null, items: itemsProp, hostUrl = '', sticky = false } = $props();

  // ─── ONE normalisation — the two input shapes meet here ──────────────
  const inv = $derived(invoice);

  // Who the document is billed to — ONE precedence for both shapes, and it is
  // the LIVE LINK's precedence: an explicit billTo* stamp on the invoice wins
  // (that is what "bill to" means — Windfall's invoices bill the builder, not
  // the site contact), then the linked client row the drill supplies, then
  // the clientName the legacy rows carry. mintInvoiceShare writes the share
  // doc's billTo*/client* fields from these exact chains, so the preview and
  // the customer's page resolve the same name from either shape.
  const c = $derived.by(() => {
    if (!inv && !client) return null;
    const name    = inv?.billToName    || client?.name    || inv?.clientName    || '';
    const address = inv?.billToAddress || client?.address || inv?.clientAddress || '';
    const phone   = inv?.billToPhone   || client?.phone   || inv?.clientPhone   || '';
    const email   = inv?.billToEmail   || client?.email   || inv?.clientEmail   || '';
    return (name || address || phone || email) ? { name, address, phone, email } : null;
  });

  // The INVOICE NUMBER — what a customer writes on a cheque and quotes in an
  // e-transfer message. Live rows carry both a row `id` and the customer-
  // facing `num`; share docs carry `num` only. The live customer link prints
  // "#1077" (num, padded to 4); reading `id` here — as this component used to
  // — put "#2" on the preview of the same document. num first, always.
  const invNum = $derived.by(() => {
    const n = inv?.num ?? inv?.id;
    return (n == null || n === '') ? '' : String(n).padStart(4, '0');
  });

  // ─── Business identity ───────────────────────────────────────────────
  // Through business.js — ONE profile for the letterhead, the pay routes and
  // the footer, reading the owner's saved settings first and falling back to
  // the compiled CWC literals, so the document is right for a second operator
  // the day they type their name in. $derived: re-renders the moment the
  // owner saves.
  const BIZ        = $derived(letterhead());
  const etransfer  = $derived(etransferEmail());
  // THE NAME THAT GOES IN A SENTENCE. `ownerFirstName()` resolves to '' on
  // any build that is not the house's, and this value is interpolated into
  // prose in both grammatical positions — "Call {x}" and "{x} confirms the
  // date" — so an empty one leaves holes mid-sentence rather than a blank
  // field a reader can skip past. Falling back to the TRADING NAME is right in
  // both positions ("Call Northside Exteriors", "Northside Exteriors confirms
  // the date") and is a better answer than a pronoun, because it is still the
  // company the customer is dealing with. On the house build ownerFirstName()
  // is always 'Sam', so nothing about Sam's documents moves. -->
  const ownerFirst = $derived(ownerFirstName() || BIZ.name || 'us');
  const siteHost   = $derived(website());
  const siteUrl    = $derived(websiteUrl());
  const taxName    = $derived(taxLabel());
  const gReview    = $derived(reviewUrl());

  // ─── Dates in plain English ──────────────────────────────────────────
  // Customers get these documents by text message. "2026-08-14" reads like
  // a database row; "August 14, 2026" reads like an invoice.
  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  function longDate(v) {
    const s = toDateString(v);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return s || '';
    return MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]) + ', ' + m[1];
  }
  const plural = (n, one, many) => (Math.abs(n) === 1 ? one : many);

  // Net-14 terms — the SAME constant drives the due date, the overdue test
  // and the days-late arithmetic, so the three can never disagree. It is
  // imported from format.js rather than declared here, so the invoice drill
  // and the Dashboard print the same "days overdue" this document does.
  const paid    = $derived(isInvoicePaid(inv));
  // ── The pinned way to pay (customer's page only) ──
  let payEl = $state(null);
  let payInView = $state(true);
  $effect(() => {
    if (!sticky || !payEl || typeof IntersectionObserver !== 'function') return;
    // In view once the ways to pay are, not when the eyebrow peeks in.
    const io = new IntersectionObserver(([e]) => { payInView = e.isIntersecting; }, { rootMargin: '0px 0px -35% 0px' });
    io.observe(payEl);
    return () => { io.disconnect(); payInView = true; };
  });
  const age     = $derived(inv?.date ? daysSince(inv.date) : null);
  const overdue = $derived(!paid && age != null && age > NET_DAYS);
  // Days PAST THE DUE DATE — not days since issue. Positive = late,
  // negative = still inside terms.
  const daysLate = $derived(age == null ? null : age - NET_DAYS);

  // Normalized line items — handles all three historical shapes (v2 items,
  // legacy desc/price items, share-doc lines). When the invoice has no array
  // at all (56 of 109 real invoices), fall back to a single line built from
  // `service` FIRST — that's the field legacy invoices actually carry.
  const items = $derived.by(() => {
    if (Array.isArray(itemsProp) && itemsProp.length > 0) return itemsProp;
    return normalizeInvoiceItems(inv) || invoiceFallbackLine(inv);
  });

  // An auto-invoice carries the job's service as its note, so the customer's
  // copy printed "Notes: Mow · standard lot" right under the line that says
  // exactly that. A note is shown only when it says something the lines don't.
  const notesShown = $derived.by(() => {
    const n = String(inv?.notes || '').trim();
    if (!n) return '';
    const same = (s) => String(s || '').trim().toLowerCase() === n.toLowerCase();
    return (items || []).some((it) => same(it?.description) || same(it?.desc) || same(it?.label)) ? '' : n;
  });

  // The one-line answer to "what is this for". `service` is the field the
  // legacy rows actually carry and the field mintInvoiceShare stamps; `title`
  // is v2's. Suppressed when it would only repeat the sole line item, or when
  // it is the generic default that says nothing a letterhead does not.
  const headline = $derived.by(() => {
    const s = String(inv?.service || inv?.title || '').trim();
    if (!s || /^(window cleaning )?service$/i.test(s) || /^window cleaning$/i.test(s)) return '';
    const only = items.length === 1 ? String(items[0]?.description || '').trim() : '';
    if (only && only.toLowerCase() === s.toLowerCase()) return '';
    return s;
  });

  // What an UNLABELLED line item is called.
  //
  // normalizeInvoiceItems keeps a row whose description normalises to '' as
  // long as it carries money, so this fallback reaches real customer
  // documents. It used to read "Window cleaning service", which is the wrong
  // trade twice over: on Sam's own snow invoices, where the row is a plow
  // visit, and on any tenant's, where the row is whatever trade they are in.
  // A neutral word is the only one that is never a lie. (The same literal
  // lives in format.js `invoiceFallbackLine` — see the handoff note in this
  // wave's report; that file is not ours to edit.)
  const LINE_FALLBACK = 'Service';

  // ─── Money — every figure traces to format.js ────────────────────────
  // subtotalBreakdown is THE line-item rule: non-discount rows sum to gross,
  // discount rows SUBTRACT (percent rows resolved against gross). The inline
  // reduce this replaced CHARGED discount rows — a "$25 off" line rendered as
  // $25 more — on the one page the customer reads to decide what to send.
  const bkd = $derived(subtotalBreakdown(items));
  // Commercial invoices often carry DESCRIPTIVE lines at $0 with the real
  // math in notes. Those lines still render — as a scope list, without money
  // columns — so the customer always sees WHAT they are paying for.
  const hasPricedLines = $derived(bkd.gross > 0);
  const scopeLines = $derived(items.filter(it => it.description && (it?.kind || 'item') !== 'discount'));
  const hstRate = $derived(typeof inv?.hstRate === 'number' ? inv.hstRate : HST_RATE);
  // 0.13 × 100 is 13.000000000000002 in IEEE-754 — round before printing.
  const hstPct = $derived(Math.round(hstRate * 10000) / 100);
  // Default to true (HST included) when the flag is missing — matches the
  // auto-invoice path.
  const includesHst = $derived(inv?.includeHst !== false);
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  // Prefer the computed net when the lines carry money; otherwise the stamped
  // subtotal/total — commercial invoices set totals explicitly because their
  // line table is descriptive.
  const subtotal      = $derived(round2(bkd.subtotal > 0 ? bkd.subtotal : (Number(inv?.subtotal) || Number(inv?.total) || 0)));
  const grossSubtotal = $derived(round2(bkd.gross));
  const discountAmt   = $derived(round2(bkd.discount));
  const hasDiscount   = $derived(discountAmt > 0);
  // invoiceTotals is the ONE tax rule — the same helper the write side stamps
  // hst/grand with, so this page cannot round differently on the same dollar.
  const computed = $derived(invoiceTotals(subtotal, includesHst, hstRate));
  // Stamped hst wins (history stays frozen at the rate the document was
  // issued at); the computed ladder fills the gaps.
  const hst = $derived.by(() => {
    if (!includesHst) return 0;
    if (Number.isFinite(Number(inv?.hst)) && Number(inv.hst) > 0) return round2(inv.hst);
    return computed.hst;
  });
  // Customer-facing grand: a stamped invoice.grand is authoritative
  // (invoiceDue's rule); otherwise exactly the printed ladder, so a customer
  // checking the arithmetic by hand always reconciles.
  const grand = $derived.by(() => {
    const g = Number(inv?.grand);
    if (Number.isFinite(g) && g > 0) return round2(g);
    return round2(subtotal + hst);
  });
  // True when the printed ladder does not add up (a stamped grand that
  // disagrees with the stamped parts). We then suppress the parts rather
  // than show the customer arithmetic that looks wrong.
  const ladderAddsUp = $derived(Math.abs(round2(subtotal + hst) - grand) < 0.02);

  const dueDateStr = $derived.by(() => {
    const d0 = toDateString(inv?.date);
    return d0 ? (isoOffsetDays(d0, NET_DAYS) || null) : null;
  });

  // Header status pill — short, unambiguous, and never says "0d".
  const stampTone = $derived(paid ? 'paid' : overdue ? 'overdue' : 'pending');
  const stampText = $derived.by(() => {
    if (paid) return 'Paid in full';
    if (daysLate == null) return 'Unpaid';
    if (daysLate > 0)  return 'Overdue · ' + daysLate + ' ' + plural(daysLate, 'day', 'days');
    if (daysLate === 0) return 'Due today';
    const left = -daysLate;
    return 'Due in ' + left + ' ' + plural(left, 'day', 'days');
  });

  const PAY_LABEL = {
    cash: 'Cash', card: 'Card', stripe: 'Card', 'credit card': 'Card',
    etransfer: 'E-transfer', 'e-transfer': 'E-transfer', 'e transfer': 'E-transfer',
    cheque: 'Cheque', check: 'Cheque'
  };
  const payLabel = $derived.by(() => {
    const raw = String(inv?.payMethod || '').trim();
    if (!raw) return '';
    return PAY_LABEL[raw.toLowerCase()] || (raw.charAt(0).toUpperCase() + raw.slice(1));
  });

  // Deposit ladder — pulls from explicit fields first, falls back to a %
  // computation. Carried over from the source quote on convert-to-invoice
  // so the customer sees the same upfront/completion split they accepted.
  const depositPct = $derived(Number(inv?.depositPct) || 0);
  const depositAmt = $derived(round2(Number(inv?.deposit) || (depositPct > 0 ? (Number(grand) || 0) * depositPct / 100 : 0)));
  const balanceAmt = $derived(round2(Number(inv?.balance) || (depositAmt > 0 ? (Number(grand) || 0) - depositAmt : 0)));
  // Was the deposit ALREADY paid? Stamped at convert-to-invoice from the
  // quote, where reconcileQuoteDeposit records a settled card deposit.
  // Without this the ladder below told a customer who had already paid to
  // "send the deposit to book the work" — on a job that was finished — and
  // the pay routes asked for the full total on top of what they had sent.
  const depositSettled = $derived(inv?.depositPaid === true && depositAmt > 0);
  const paidSoFar = $derived(round2(Number(inv?.amountPaid) || (depositSettled ? depositAmt : 0)));
  // Still-owing ladder: only when a deposit is genuinely OUTSTANDING and
  // NOTHING has landed yet. `paidSoFar <= 0` is what keeps the two ladders
  // mutually exclusive: once a partial card payment is stamped, "send the
  // deposit to book the work" is a stale instruction, and printing it above
  // the settled ladder's "balance now due" makes the page quote a customer
  // two different figures for the same bill.
  const hasLadder  = $derived(!paid && depositAmt > 0 && depositAmt < grand && !depositSettled && paidSoFar <= 0);
  // Settled ladder: money has landed (a settled deposit OR a stamped partial
  // card payment) and the balance is what remains. A stamped amountPaid
  // alone lights it: a customer who paid half by card must never be shown
  // the full total with a live Pay button again.
  const hasSettled = $derived(!paid && (depositSettled || paidSoFar > 0) && paidSoFar < grand);
  // What to actually SEND today — the deposit when one is still owed, the
  // remaining balance once a deposit has landed, the full total otherwise.
  // Printed inside the e-transfer card so method, address and amount read in
  // one glance, and handed to the card link so it can never charge a figure
  // the customer has already paid part of.
  const remitAmt = $derived(
    hasLadder ? depositAmt
    : hasSettled ? round2(grand - paidSoFar)
    : grand
  );

  // ─── The card link is offered only while it is still honest ──────────
  // A Stripe Payment Link is minted for ONE fixed amount, and Stripe closes
  // it the moment a session completes. So once money has landed against this
  // invoice the link is wrong twice over: it charges the ORIGINAL figure —
  // the very overpayment the webhook has to flag needsRefund and a human has
  // to give back by hand — and it is already dead at Stripe. The server says
  // so on the row (`stripeLinkActive: false`, 'the row must not offer a dead
  // link'), and pay.isCardLinkLive is that one rule — the drill asks it the
  // same question. The extra `!hasSettled` covers the SHARE doc, which the
  // webhook merges `amountPaid` onto without re-minting, so the retired flag
  // may not have reached the customer's copy yet.
  // Nothing is lost: e-transfer, cash and cheque all print below, each
  // quoting remitAmt, so the page always carries a way to pay the balance.
  const cardLinkLive = $derived(isCardLinkLive(inv) && !hasSettled);

  // ─── Reaching a human, pre-written ───────────────────────────────────
  // Every route opens the CUSTOMER's own phone or mail app with the message
  // already typed. Nothing is sent, booked or charged from this page — the
  // person holding the phone presses send.
  //
  // The two sms: bodies below are GSM-7 ONLY (hyphen, never an em dash): a
  // single non-GSM character forces the whole message into UCS-2 and halves
  // the segment length, so the pre-filled text a customer sends back arrives
  // as two texts. Mail subjects and page copy are unaffected.
  const invRef = $derived(invNum ? 'invoice #' + invNum : 'my invoice');
  const askSms = $derived(BIZ.sms
    ? BIZ.sms + '?&body=' + encodeURIComponent('Hi ' + ownerFirst + ' - a question about ' + invRef + ':')
    : '');
  const askMail = $derived(
    'mailto:' + BIZ.email +
    '?subject=' + encodeURIComponent('Invoice #' + (invNum || '') + ' — a question') +
    '&body=' + encodeURIComponent('Hi ' + ownerFirst + ',\n\nA question about ' + invRef + ':\n\n')
  );
  // The receipt's next step. A finished job is the best moment to ask for the
  // next one, and this is the only screen a happy customer reads to the end.
  // "another visit", not "another clean" — this text is pre-written into the
  // CUSTOMER's own message app, so on a snow receipt the old wording put the
  // wrong trade in the customer's outbox under their own name.
  const rebookSms = $derived(BIZ.sms
    ? BIZ.sms + '?&body=' + encodeURIComponent(
        'Hi ' + (ownerFirst || 'there') + " - I'd like to book another visit" +
        (c?.address ? ' at ' + c.address : '') + '.')
    : '');

  // Tap-to-copy for the e-transfer address. A customer typing an email into
  // their banking app from memory is a customer who mis-sends the money.
  let copied = $state(false);
  let copyTimer;
  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(etransfer);
      copied = true;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copied = false; }, 2200);
    } catch (e) { /* clipboard blocked — the address is selectable on screen */ }
  }
</script>

{#if inv}
<article class="doc invoice-doc" class:is-paid={paid} class:is-overdue={overdue}>

  <!-- Print button — same pattern as QuotePublic. Customer can save a clean
       PDF copy locally without us hosting PDFs on Firebase Storage. -->
  <button class="doc-print" type="button" onclick={() => window.print()} title="Print or save as PDF" aria-label="Print this invoice">
    <Icon name="printer" size={14} /> Print / Save PDF
  </button>

  <!-- Brand header — the business's own monogram and name, the same square
       its quotes and request form carry, so the document reads as theirs. -->
  <header class="doc-head">
    <div class="doc-brand">
      <span class="doc-mark" aria-hidden="true">{BIZ.name ? initials(BIZ.name) : ''}</span>
      <div class="doc-co">
        <p class="doc-co-name">{BIZ.name}</p>
        <p class="doc-co-tag">{BIZ.tag}</p>
      </div>
    </div>
    <div class="doc-meta">
      <p class="doc-kind">Invoice</p>
      <p class="doc-num num">#{invNum || '—'}</p>
      {#if inv.date}<p class="doc-date">Issued {longDate(inv.date)}</p>{/if}
      <span class="doc-stamp" data-tone={stampTone}>{stampText}</span>
    </div>
  </header>

  <!-- Receipt band — the paid state reads like a receipt: what was received,
       when, and how, in one green-edged strip under the letterhead.
       Celebratory in content, restrained in chrome. -->
  {#if paid}
    <section class="doc-receipt">
      <span class="doc-receipt-mark" aria-hidden="true"><Icon name="check" size={15} /></span>
      <div class="doc-receipt-text">
        <p class="doc-receipt-head">Payment received — thank you.</p>
        <p class="doc-receipt-sub num">
          {money(grand)}{inv.paidAt ? ' · ' + longDate(inv.paidAt) : ''}{payLabel ? ' · ' + payLabel : ''} — this page is your receipt.
        </p>
      </div>
    </section>
  {/if}

  <!-- Billed to + amount -->
  <section class="doc-billed">
    <div class="doc-billed-who">
      <p class="doc-label">Billed to</p>
      <p class="doc-name">{c?.name || 'Valued client'}</p>
      <!-- WHAT IT IS FOR. The share doc carries `service`, and the drill's
           live row carries it too — but the document never printed it, so a
           customer opening an invoice for one of three properties had to read
           the line-item table to work out which job this was. It belongs in
           the opening moment, beside the name, exactly as the quote's title
           does. Suppressed when it would only echo the single line below. -->
      {#if headline}<p class="doc-subtitle">{headline}</p>{/if}
      {#if c?.address}<p class="doc-contact"><Icon name="map-pin" size={11} /> <span>{c.address}</span></p>{/if}
      {#if c?.phone}<p class="doc-contact"><Icon name="phone" size={11} /> <span>{formatPhone(c.phone)}</span></p>{/if}
      {#if c?.email}<p class="doc-contact"><Icon name="mail" size={11} /> <span>{c.email}</span></p>{/if}
    </div>
    <div class="doc-due">
      <!-- THE HERO FIGURE IS WHAT TO SEND, NOT WHAT THE JOB COST.
           A customer whose deposit has already landed owes the BALANCE, and
           this band is the number they read before they stop reading. It
           printed the full invoice total under the words "Amount due", while
           the ladder below and the e-transfer card both correctly asked for
           the balance — three figures, two of them agreeing, the biggest one
           wrong. Whoever paid the hero overpaid by their own deposit and had
           to be refunded by hand. `remitAmt` is the value the pay routes
           already use, so the page now states one figure in all three places.
           Unchanged when nothing has landed yet: remitAmt IS grand. A
           stamped partial card payment counts the same way a deposit does. -->
      <p class="doc-label">{paid ? 'Amount paid' : hasSettled ? 'Balance due' : 'Amount due'}</p>
      <p class="doc-amount num">{money(paid || !hasSettled ? grand : remitAmt)}</p>
      {#if hasSettled}
        <p class="doc-duedate">{money(grand)} total · {money(paidSoFar)} {depositSettled ? 'deposit received' : 'paid to date'}</p>
      {/if}
      {#if !paid && dueDateStr}
        <!-- The terms spelled out beside the date: a customer should never
             have to infer how long they have from two dates on a page. -->
        <p class="doc-duedate">{overdue ? 'Was due' : 'Payable by'} {longDate(dueDateStr)} · {NET_DAYS}-day terms</p>
      {/if}
      {#if includesHst}<p class="doc-taxnote">{taxName} included</p>{/if}
    </div>
  </section>

  <!-- Line items. Priced invoices get the full four-column table; commercial
       invoices whose lines are descriptive ($0) get the same lines rendered
       as a scope list, so the customer always sees WHAT they are paying for
       even when the money lives in the totals block. Discount rows render
       with negative figures — exactly the way the quote they accepted did.

       `ladderAddsUp` gates the PRICED table for the same reason it already
       gates the Subtotal/tax rows: when a stamped grand disagrees with what
       the rows compute, suppressing the ladder while leaving the rows priced
       hid the symptom and kept the cause on screen — a customer adding the
       column reached one number and the total said another. Both halves of
       the arithmetic now step aside together and the lines render as scope,
       so the document shows what the work was and exactly one figure for
       what it costs. Never fires when the parts reconcile, which is every
       invoice the app itself stamps. -->
  {#if hasPricedLines && ladderAddsUp}
    <section class="doc-items" role="table" aria-label="Invoice line items">
      <header class="doc-row doc-row-head" role="row">
        <span role="columnheader">Description</span>
        <span class="right cell-qr" role="columnheader">Qty</span>
        <span class="right cell-qr" role="columnheader">Rate</span>
        <span class="right" role="columnheader">Amount</span>
      </header>
      {#each items as it, i (i)}
        {@const isDisc = (it.kind || 'item') === 'discount'}
        {@const amt = isDisc ? -discountValueOf(it, bkd.gross) : lineAmountOf(it)}
        <div class="doc-row" class:is-discount={isDisc} role="row">
          <span class="doc-desc" role="cell">
            <span class="doc-desc-text">{it.description || (isDisc ? 'Discount' : LINE_FALLBACK)}</span>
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
  {:else if scopeLines.length > 0}
    <section class="doc-items doc-items-scope">
      <p class="doc-label">Work performed</p>
      <ul class="scope-list">
        {#each scopeLines as it, i (i)}
          <li><span class="bullet-chev" aria-hidden="true">›</span><span>{it.description}</span></li>
        {/each}
      </ul>
    </section>
  {/if}

  <!-- Totals + deposit ladder.
       Carried over from the source quote on convert-to-invoice. The deposit
       row reads "Deposit due (15%) $X" so the customer knows what to remit
       up-front; the balance row shows what's owed on completion. -->
  <section class="doc-totals">
    {#if ladderAddsUp}
      {#if hasDiscount}
        <div class="doc-trow"><span>Subtotal</span><span class="num">{money(grossSubtotal)}</span></div>
        <div class="doc-trow doc-disc-row"><span>Discount</span><span class="num">−{money(discountAmt)}</span></div>
        <div class="doc-trow"><span>Subtotal after discount</span><span class="num">{money(subtotal)}</span></div>
      {:else}
        <div class="doc-trow"><span>Subtotal</span><span class="num">{money(subtotal)}</span></div>
      {/if}
      {#if includesHst}<div class="doc-trow"><span>{taxName} ({hstPct}%)</span><span class="num">{money(hst)}</span></div>{/if}
    {/if}
    <div class="doc-trow doc-grand"><span>{paid ? 'Invoice total' : 'Total due'}</span><span class="num">{money(grand)}</span></div>
    {#if paid}
      <div class="doc-trow doc-paid-row"><span>Payment received</span><span class="num">−{money(grand)}</span></div>
      <div class="doc-trow doc-balance-zero"><span>Balance</span><span class="num">{money(0)}</span></div>
    {/if}
    {#if hasLadder}
      <div class="doc-deposit">
        <div class="doc-trow doc-dep-row">
          <span>Deposit due now{depositPct > 0 ? ` (${depositPct}%)` : ''}</span>
          <span class="num">{money(depositAmt)}</span>
        </div>
        <div class="doc-trow doc-bal-row">
          <span>Balance on completion</span>
          <span class="num">{money(balanceAmt)}</span>
        </div>
        <p class="doc-dep-note">Send the deposit to book the work. The balance is due once the job is finished.</p>
      </div>
    {/if}
    {#if hasSettled}
      <!-- The deposit LANDED. A customer who already paid must never be asked
           for it again — they get a receipt line for what they sent and one
           unambiguous figure for what is left. -->
      <div class="doc-deposit">
        <div class="doc-trow doc-paid-row">
          <span>{depositSettled ? 'Deposit received' : 'Paid to date'}{depositSettled && inv?.depositPaidAt ? ` · ${longDate(inv.depositPaidAt)}` : ''}</span>
          <span class="num">−{money(paidSoFar)}</span>
        </div>
        <div class="doc-trow doc-bal-row">
          <span>Balance now due</span>
          <span class="num">{money(round2(grand - paidSoFar))}</span>
        </div>
        <p class="doc-dep-note">{depositSettled ? 'Thanks — your deposit is in.' : 'Thanks — your payment is in.'} Only the balance above is outstanding.</p>
      </div>
    {/if}
  </section>

  <!-- The crew's photos of the job — proof of the work, right under what it
       cost. Only on the customer's own page (it fetches with the link). -->
  <JobPhotosPublic enabled={inv?.showPhotos === true && inv?.jobId != null} />

  <!-- The customer's own sign-off on the work, from the crew's phone. -->
  {#if inv?.signoff && inv.signoff.name}
    <section class="doc-signoff" aria-label="Sign-off">
      <p class="doc-label">Signed off</p>
      <figure class="so-fig">
        {#if inv.signoff.url}<img class="so-img" src={inv.signoff.url} alt="{inv.signoff.name}'s signature" />{/if}
        <figcaption>&ldquo;{inv.signoff.statement || 'The work is done to my satisfaction.'}&rdquo; &mdash; {inv.signoff.name}, {new Date(inv.signoff.at).toLocaleString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</figcaption>
      </figure>
    </section>
  {/if}

  <!-- Payment options for unpaid invoices. Sits directly under the money so
       a customer reading on a phone hits "how to pay" immediately after the
       amount, not five scrolls past the scope notes. -->
  {#if !paid}
    <section class="doc-pay" bind:this={payEl}>
      <p class="doc-pay-eyebrow">How to pay</p>
      {#if cardLinkLive}
        <a class="doc-pay-cta" href={inv.stripeUrl} target="_blank" rel="noopener">
          <span class="dpc-cta-main"><Icon name="credit-card" size={15} /> Pay {money(grand)} by card</span>
          <span class="dpc-cta-sub">{hasLadder ? 'Secure checkout · charges the full invoice total' : 'Secure checkout · Visa, Mastercard, Amex'}</span>
        </a>
        <p class="doc-pay-url" aria-hidden="true">Pay online: {inv.stripeUrl}</p>
      {/if}
      <!-- AN EMPTY PAYMENT ROUTE IS WORSE THAN NO PAYMENT ROUTE.
           `etransferEmail()` resolves to '' on any build that is not the
           house's, so an operator who had not yet typed their address got a
           card headed "Interac e-Transfer" with a blank line where the
           address belongs and the words "Send $317.30" underneath. That is an
           instruction to send money to nobody, printed on the one page whose
           whole job is collecting it. The card is now conditional: no
           address, no card — and the cash/cheque card carries the fallback
           sentence business.js's paymentLine() already specifies for exactly
           this case. On the house build `etransfer` is always set, so the
           card renders exactly as it always has. -->
      <div class="doc-pay-options">
        {#if etransfer}
          <div class="doc-pay-card">
            <p class="dpc-label">Interac e-Transfer</p>
            <p class="dpc-value mono">{etransfer}</p>
            <!-- No "auto-deposit is on": that was one business's bank setting,
                 printed on every business's invoice. -->
            <p class="dpc-hint num">Send {money(remitAmt)} by Interac e-Transfer to this address.</p>
            {#if invNum}
              <!-- The one instruction that stops a payment landing unmatched.
                   "this invoice", not "this job": a snow invoice is a season
                   of visits, and telling a customer their reference lands
                   against "this job" invites them to ask which one. -->
              <p class="dpc-hint">Put “Invoice #{invNum}” in the message so it lands against this invoice.</p>
            {/if}
            <button class="dpc-copy" type="button" onclick={copyEmail} aria-live="polite">
              <Icon name={copied ? 'check' : 'copy'} size={12} />
              {copied ? 'Copied' : 'Copy address'}
            </button>
          </div>
        {/if}
        <div class="doc-pay-card">
          <p class="dpc-label">Cash or cheque</p>
          <p class="dpc-value">In person</p>
          <!-- Every clause here names something that can be blank on a tenant
               document. Composed rather than spelled out so the sentence is
               always whole: "Payable to . Hand it to  at the next visit." was
               the unguarded version. -->
          <p class="dpc-hint">
            {#if BIZ.name}Payable to {BIZ.name}.{/if}
            <!-- "or the crew" told a one-person business's customers about a crew
                 it doesn't have; this document can't tell, so it says what's true
                 either way. -->
            Hand it over in person on the day.
            {#if !etransfer}Prefer to send it electronically? Get in touch and we’ll send payment details.{/if}
          </p>
        </div>
      </div>
      <p class="doc-pay-help">
        {#if overdue && daysLate != null}
          This invoice is {daysLate} {plural(daysLate, 'day', 'days')} past due — if payment is already on its way, thank you and please disregard.
          Otherwise, {etransfer ? 'either option above takes about a minute' : 'the option above takes about a minute'}.
        {:else}
          Payment is due within {NET_DAYS} days of the issue date{dueDateStr ? ' — that is ' + longDate(dueDateStr) : ''}.
        {/if}
        <!-- The whole question route collapses when there is no number to
             call: "Questions? Call  at ." is a sentence with two holes in it
             and no way to act on either. -->
        {#if BIZ.tel && BIZ.phone}
          Questions? Call {ownerFirst || 'us'} at <a href={BIZ.tel}>{BIZ.phone}</a>{#if askSms}, or <a href={askSms}>send a text about invoice #{invNum}</a>{:else} — please quote invoice #{invNum}{/if}.
        {:else if BIZ.email}
          Questions? Email <a href={askMail}>{BIZ.email}</a> — please quote invoice #{invNum}.
        {/if}
      </p>
    </section>
  {/if}

  <!-- ─── Settled invoices — the receipt must not be a dead end ─────────
       Marking an invoice paid removed the whole pay block, and with it the
       ONLY phone number on the page above the footer: a happy customer who
       read their receipt to the end had a review link and nothing else — no
       way to ask a question, and no way to book the next clean at the exact
       moment they are most likely to want one. Every route here opens the
       CUSTOMER's own app, pre-written; the human presses send. -->
  {#if paid}
    <section class="doc-after">
      <p class="doc-after-eyebrow">That's everything</p>
      <p class="doc-after-lead">
        Nothing further is owed{invNum ? ' on invoice #' + invNum : ''}<span class="rc-screen">{' — '}this page is your receipt, and it keeps working. Save or print a copy any time from the button at the top</span>.
      </p>
      <!-- "VISIT", NOT "CLEAN". This same component prints Sam's snow
           invoices now, and a plow customer reading "Book your next clean" on
           their receipt is reading about a business they did not hire. The
           word has to be true for every trade the document serves — window
           cleaning, snow clearing, and whatever a tenant sells. -->
      {#if rebookSms}
        <a class="doc-after-cta" href={rebookSms}>
          <span class="dpc-cta-main"><Icon name="messages" size={15} /> Book your next visit</span>
          <span class="dpc-cta-sub">Opens your messages with it already written{ownerFirst ? ' — ' + ownerFirst + ' confirms the date' : ''}</span>
        </a>
      {/if}
      <!-- The email button was unconditional, so a build with no inbox set
           rendered a button reading "Or email" over a blank line, pointing at
           `mailto:?subject=…` — a tap that opens the customer's mail app
           addressed to nobody. A route the customer cannot complete is worse
           than one that is not offered. -->
      <div class="doc-after-alt">
        {#if BIZ.tel && BIZ.phone}
          <a class="daa-btn" href={BIZ.tel}>
            <Icon name="phone" size={13} />
            <span class="daa-text"><span class="daa-label">Questions? Call {ownerFirst}</span><span class="daa-value">{BIZ.phone}</span></span>
          </a>
        {/if}
        {#if BIZ.email}
          <a class="daa-btn" href={askMail}>
            <Icon name="mail" size={13} />
            <span class="daa-text"><span class="daa-label">{BIZ.tel && BIZ.phone ? 'Or email' : 'Questions? Email'}</span><span class="daa-value daa-em">{BIZ.email}</span></span>
          </a>
        {/if}
      </div>
      {#if gReview}
        <p class="doc-review-line">
          Happy with the work? <a href={gReview} target="_blank" rel="noopener">A quick Google review</a>
          helps a local crew more than you'd guess — thank you again.
        </p>
      {/if}
      <!-- PRINT-ONLY. The tap-to-call and tap-to-text buttons above are hidden
           on paper, so this is the printed receipt's ONLY route to a human —
           which is exactly why it must not print "Call  or email ." when
           neither is set. Composed from whichever routes exist, and omitted
           entirely when none do. -->
      {#if BIZ.phone || BIZ.email}
        <p class="doc-after-print" aria-hidden="true">
          Questions about invoice #{invNum}? {[BIZ.phone ? 'Call ' + BIZ.phone : '', BIZ.email ? (BIZ.phone ? 'email ' : 'Email ') + BIZ.email : ''].filter(Boolean).join(' or ')}.
        </p>
      {/if}
    </section>
  {/if}

  {#if notesShown}
    <section class="doc-notes">
      <p class="doc-label">Notes</p>
      <p class="doc-body">{notesShown}</p>
    </section>
  {/if}

  {#if Array.isArray(inv.bullets) && inv.bullets.length > 0}
    <section class="doc-notes doc-bullets">
      <p class="doc-label">{inv.bulletsTitle || "What's included"}</p>
      <ul class="bullet-list">
        {#each inv.bullets as line, idx (idx)}
          {#if line}<li><span class="bullet-chev" aria-hidden="true">›</span><span>{line}</span></li>{/if}
        {/each}
      </ul>
    </section>
  {/if}

  <!-- Footer — the business identity, resolved through business.js so a
       second operator's documents carry THEIR name the day they set it.

       EVERY SEGMENT IS OPTIONAL AND THE SEPARATORS ARE DRAWN BY CSS.
       Each field here resolves to '' on a build that is not the house's, and
       the separators used to be typed between them as literal text, so an
       operator who had not finished Settings shipped a footer reading
       "· ·  · " over "Business #  · Thank you for your business." — an empty
       tax registration and four orphan dots on the document their customer
       uses to decide whether this is a real company. `.doc-foot-seg + …`
       puts the dot BETWEEN adjacent segments only, so a missing field can
       never leave a dangling one and no future field can reintroduce the bug.
       Byte-identical on the house build, where every segment is present. -->
  <footer class="doc-foot">
    <p class="doc-foot-line">
      {#if BIZ.name}<span class="doc-foot-seg"><strong>{BIZ.name}</strong></span>{/if}
      {#if BIZ.owner}<span class="doc-foot-seg">{BIZ.owner}</span>{/if}
      {#if BIZ.tel && BIZ.phone}<span class="doc-foot-seg"><a href={BIZ.tel}>{BIZ.phone}</a></span>{/if}
      {#if BIZ.email}<span class="doc-foot-seg"><a href="mailto:{BIZ.email}?subject=Invoice%20%23{invNum}">{BIZ.email}</a></span>{/if}
    </p>
    <p class="doc-foot-line dim">
      {#if siteUrl}<span class="doc-foot-seg"><a href={siteUrl} target="_blank" rel="noopener" data-print-url="off">{siteHost}</a></span>{/if}
      {#if BIZ.bizNum}<span class="doc-foot-seg">Business # {BIZ.bizNum}</span>{/if}
      <span class="doc-foot-seg">Thank you for your business.</span>
    </p>
    {#if hostUrl}<p class="doc-foot-line doc-foot-url">{hostUrl}</p>{/if}
  </footer>

</article>
{:else}
  <p class="doc-empty">Invoice not found.</p>
{/if}

{#if sticky && !paid && !payInView}
  <div class="sticky-cta">
    {#if cardLinkLive}
      <a class="sticky-btn" href={inv.stripeUrl} target="_blank" rel="noopener"><Icon name="credit-card" size={16} /> Pay {money(remitAmt)} by card</a>
    {:else}
      <button class="sticky-btn" type="button" onclick={() => payEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>How to pay · {money(remitAmt)}</button>
    {/if}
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
  /* Print button — floats top-right, hidden during print. */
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
  /* The business's monogram — see QuotePublic. */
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
  /* Sentence case — the old all-caps "INVOICE" with 0.16em tracking was the
     one shouty element on an otherwise quiet document. */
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
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* Tone dot — status colour lives here, not in the numbers. */
  .doc-stamp::before {
    content: '';
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
    flex-shrink: 0;
  }
  .doc-stamp[data-tone="paid"]    { color: var(--green); background: rgba(76,183,130,0.10); border: 1px solid rgba(76,183,130,0.30); }
  .doc-stamp[data-tone="overdue"] { color: var(--negative); background: rgba(221,122,110,0.10); border: 1px solid rgba(221,122,110,0.30); }
  .doc-stamp[data-tone="pending"] { color: var(--amber); background: rgba(212,160,76,0.10); border: 1px solid rgba(212,160,76,0.28); }

  /* Receipt band — one quiet green-edged strip; tone in the hairline and
     the mark, the type stays ink. Same tint family as the paid stamp. */
  .doc-receipt {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    margin-top: var(--s-4);
    padding: var(--s-4);
    border: 1px solid rgba(76,183,130,0.30);
    border-radius: var(--r-md);
    background: rgba(76,183,130,0.06);
  }
  .doc-receipt-mark {
    width: 28px; height: 28px;
    border-radius: 50%;
    background: rgba(76,183,130,0.14);
    color: var(--green);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .doc-receipt-text { min-width: 0; }
  .doc-receipt-head {
    margin: 0;
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ink-0);
  }
  .doc-receipt-sub {
    margin: 2px 0 0;
    font-size: var(--t-xs);
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    overflow-wrap: anywhere;
  }

  /* Billed-to + amount due band */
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
  /* What the invoice is for — same slot and treatment as QuotePublic's title,
     so a quote and the invoice it became read identically at the top. */
  .doc-subtitle { font-size: var(--t-sm); color: var(--ink-2); margin: 0 0 8px; overflow-wrap: anywhere; }
  .doc-taxnote  { font-size: var(--t-xs); color: var(--ink-3); margin: 3px 0 0; }
  /* Contact rows use a grid so a wrapping address indents under itself
     rather than sliding back under the icon. */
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
  /* Hero amount — always ink. Paid/overdue tone lives in the header stamp,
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

  /* Line items — magazine-style: hairline divider per row, tabular nums on
     all numeric cells, ink-0 description text. */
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
  /* Percent-discount sublabel — "(10%)" beside the description. */
  .doc-unit {
    display: inline-block;
    margin-left: 6px;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
  }
  /* qty × rate sub-line — only rendered when qty > 1; only shown on phones
     where the Qty/Rate columns collapse away. */
  .doc-sub { display: none; }
  .doc-qunit { display: block; font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); line-height: 1.2; }
  .doc-row .num { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; color: var(--ink-1); }
  /* Discount tone rides on the figures only — the description stays ink.
     Matches QuotePublic, so the invoice a discounted quote became reads
     exactly like the quote the customer accepted. */
  .doc-row.is-discount .num { color: var(--negative); }

  /* Descriptive-only invoices — the lines carry no money, so they render as
     a scope list instead of an all-zero table. */
  .doc-items-scope .scope-list {
    list-style: none;
    padding: 0;
    margin: var(--s-2) 0 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .doc-items-scope .scope-list li {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    font-size: var(--t-sm);
    color: var(--ink-1);
    line-height: 1.5;
  }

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
  /* Tabular figures for the WHOLE totals column so the ladder lines up on a
     right-aligned edge — every row, not just the ones that opt in. */
  .doc-trow span:last-child  {
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .doc-disc-row span:first-child,
  .doc-disc-row span:last-child { color: var(--negative); }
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
  .doc-paid-row { color: var(--green); font-size: var(--t-xs); }
  .doc-paid-row span:first-child { color: var(--green); }
  .doc-balance-zero { font-size: var(--t-xs); }
  .doc-balance-zero span:last-child { color: var(--ink-1); font-weight: 600; }
  /* Deposit ladder — quiet stepped panel matching QuotePublic so an invoice
     carrying a deposit ladder reads exactly the same as the source quote. */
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

  /* Notes */
  .doc-notes { padding-top: var(--s-4); margin-top: var(--s-3); border-top: 1px solid var(--line); }
  /* Bullets list — mirrors QuotePublic so an invoice carrying scope bullets
     reads exactly the same as the quote it was converted from. */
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

  /* Payment options — quiet stepped panel; the single cobalt moment on the
     page is the pay-by-card CTA inside it. */
  .doc-pay {
    margin-top: var(--s-5);
    padding: var(--s-5);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    background: var(--panel-2-fill);
  }
  /* Pay-by-card CTA — the primary money action when a Stripe link exists.
     --accent-solid (not --cwc-cobalt): white-on-#059669 clears AA at 5.17:1,
     white-on-#059669 does not. Solid fill, 1px inner top-light, no halo. */
  .doc-pay-cta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    align-items: center;
    justify-content: center;
    text-align: center;
    text-decoration: none;
    min-height: 52px;
    padding: 13px 18px;
    margin-bottom: var(--s-3);
    border-radius: var(--r-md);
    color: #fff;
    background: var(--accent-solid);
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.168) inset;
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  /* No hover lift. This is the button a customer presses to send money, on
     the one page in the product they have ever seen; a button that jumps a
     pixel under the cursor reads as a web trinket, not as a payment control.
     The colour step is the whole affordance. */
  .doc-pay-cta:hover { background: var(--accent-solid-hover); }
  .doc-pay-cta:active { background: var(--accent-solid-press); transform: none; }
  .dpc-cta-main { display: inline-flex; align-items: center; gap: 8px; font-size: var(--t-md); font-weight: 600; letter-spacing: -0.01em; }
  .dpc-cta-sub { font-size: var(--t-label); font-weight: 500; opacity: 0.88; }
  /* Print-only: a live link is useless on paper, so the URL is spelled out
     under the button when the document is printed. */
  .doc-pay-url { display: none; }

  .doc-pay-eyebrow {
    font-size: var(--t-label);
    color: var(--cwc-cobalt-2);
    letter-spacing: 0.01em;
    font-weight: 600;
    margin: 0 0 var(--s-3);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .doc-pay-eyebrow::before {
    content: '';
    width: 14px;
    height: 1.5px;
    background: var(--cwc-cobalt-2);
    flex-shrink: 0;
  }
  .doc-pay-options { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); align-items: start; }
  .doc-pay-card {
    min-width: 0;
    padding: var(--s-4);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--panel-fill);
  }
  .dpc-label {
    font-size: var(--t-label);
    color: var(--ink-3);
    font-weight: 600;
    letter-spacing: 0.01em;
    margin: 0;
  }
  .dpc-value {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    margin: 4px 0;
    letter-spacing: -0.015em;
    overflow-wrap: anywhere;
  }
  /* The e-transfer address is the single most transcription-critical string
     on the page — mono, tight, and sized to fit a 375px column without a
     mid-word break. */
  .dpc-value.mono {
    font-family: var(--font-mono);
    font-size: var(--t-sm);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
    letter-spacing: -0.01em;
    font-weight: 600;
    line-height: 1.35;
  }
  .dpc-hint  { font-size: var(--t-label); color: var(--ink-2); margin: 0; line-height: 1.45; }
  .dpc-hint.num { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }
  .dpc-copy {
    appearance: none;
    margin-top: 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 36px;
    padding: 7px 12px;
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .dpc-copy:hover { background: var(--accent-fill); border-color: var(--accent-edge); color: var(--cwc-cobalt-2); }
  .doc-pay-help {
    margin: var(--s-3) 0 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-label);
    color: var(--ink-2);
    line-height: 1.5;
  }
  .doc-pay-help a { color: var(--cwc-cobalt-2); text-decoration: none; font-weight: 600; }
  .doc-pay-help a:hover { text-decoration: underline; }

  /* ─── The receipt's closing block ──────────────────────────────────────
     Same panel vocabulary as .doc-pay, so a paid invoice and an unpaid one
     have the same shape at the bottom of the page — only the ask changes. */
  .doc-after {
    margin-top: var(--s-5);
    padding: var(--s-5);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    background: var(--panel-2-fill);
  }
  .doc-after-eyebrow {
    font-size: var(--t-label);
    color: var(--cwc-cobalt-2);
    letter-spacing: 0.01em;
    font-weight: 600;
    margin: 0 0 8px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .doc-after-eyebrow::before {
    content: '';
    width: 14px;
    height: 1.5px;
    background: var(--cwc-cobalt-2);
    flex-shrink: 0;
  }
  .doc-after-lead { margin: 0 0 var(--s-4); font-size: var(--t-sm); color: var(--ink-2); line-height: 1.55; }
  /* The one solid cobalt moment on a settled invoice. --accent-solid clears
     AA under the white label; --cwc-cobalt does not. */
  .doc-after-cta {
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
    transition: background var(--d-fast) var(--ease-out);
  }
  .doc-after-cta:hover  { background: var(--accent-solid-hover); }
  .doc-after-cta:active { background: var(--accent-solid-press); }
  .doc-after-alt { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); margin-top: var(--s-3); }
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
    min-width: 0;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .daa-btn:hover { background: var(--accent-fill); border-color: var(--accent-edge); }
  .daa-text { display: flex; flex-direction: column; min-width: 0; }
  .daa-label { font-size: var(--t-label); color: var(--ink-3); font-weight: 600; }
  .daa-value { font-size: var(--t-sm); color: var(--ink-0); font-weight: 600; font-variant-numeric: tabular-nums; }
  /* Truncation rail — an email address must not break mid-word in a 375px
     button. It is spelled out in full in the footer and on paper. */
  .daa-em { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* Review ask — one quiet line on the receipt, never on paper. */
  .doc-review-line {
    margin: var(--s-4) 0 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-label);
    color: var(--ink-2);
    line-height: 1.5;
  }
  .doc-review-line a { color: var(--cwc-cobalt-2); text-decoration: none; font-weight: 600; }
  .doc-review-line a:hover { text-decoration: underline; }
  /* Print-only restatement — tel:/sms:/mailto: are dead on paper. */
  .doc-after-print { display: none; }

  /* Footer */
  .doc-foot {
    margin-top: var(--s-4);
    padding-top: var(--s-3);
    border-top: 1px dashed var(--line-2);
    text-align: center;
  }
  .doc-foot-line { font-size: var(--t-label); color: var(--ink-2); margin: 3px 0; overflow-wrap: anywhere; }
  /* The separator belongs to the JOIN, never to a segment — that is what
     makes a missing field impossible to see. */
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
    .doc-pay-options { grid-template-columns: minmax(0, 1fr); }
    .doc-after-alt { grid-template-columns: minmax(0, 1fr); }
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
    /* Thumb targets — the copy button and every contact link clear 44px. */
    .dpc-copy { width: 100%; min-height: 44px; }
    .doc-pay-help a, .doc-review-line a, .doc-foot-line a { display: inline-block; padding: 6px 0; }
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
  }

  /* ─── Print stylesheet ─────────────────────────────────────────────────
     Two jobs. First: neutralise whatever the document is sitting inside —
     in the admin app this component renders inside a fixed-position, height-
     capped, overflow-hidden modal, so an unguarded print produced ONE
     clipped page. Every rule below is gated on `body:has(.invoice-doc)` so
     it can only fire while an invoice is actually on screen. Second: ink.
     No dark panels, no solid button fills, no clipped columns. (The shared
     printStyles.css layer flips the tokens and rebuilds the line-item grid
     as a real table; these scoped rules win every tie and finish the job.) */
  @media print {
    @page { margin: 14mm; }

    :global(html:has(.invoice-doc)),
    :global(body:has(.invoice-doc)) {
      background: #fff !important;
      color: #111 !important;
      overflow: visible !important;
      height: auto !important;
    }
    /* App + drill chrome */
    :global(body:has(.invoice-doc) .shell),
    :global(body:has(.invoice-doc) .topbar),
    :global(body:has(.invoice-doc) .bottom-nav),
    :global(body:has(.invoice-doc) .toaster),
    :global(body:has(.invoice-doc) .toast-sr),
    :global(body:has(.invoice-doc) .scrim),
    :global(body:has(.invoice-doc) .modal-head),
    :global(body:has(.invoice-doc) .modal-close),
    :global(body:has(.invoice-doc) .modal-foot),
    :global(body:has(.invoice-doc) .dhero),
    :global(body:has(.invoice-doc) .tab-row),
    :global(body:has(.invoice-doc) .preview-eyebrow) { display: none !important; }
    /* Unwrap the modal so the whole document flows onto paper */
    :global(body:has(.invoice-doc) .overlay) {
      position: static !important;
      display: block !important;
      padding: 0 !important;
      background: none !important;
    }
    :global(body:has(.invoice-doc) .modal) {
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
    :global(body:has(.invoice-doc) .modal-body) {
      overflow: visible !important;
      max-height: none !important;
      padding: 0 !important;
    }
    :global(body:has(.invoice-doc) .dshell) { background: #fff !important; }
    :global(body:has(.invoice-doc) .dshell .content) { padding: 0 !important; overflow: visible !important; }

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

    /* Every nested panel goes to paper-white with a hairline. Without this
       the deposit ladder, pay block and pay cards printed as dark slabs. */
    .doc-deposit, .doc-pay, .doc-pay-card, .doc-after {
      background: #fff !important;
      border: 1px solid #d4d4d8 !important;
    }
    .doc-head       { border-bottom-color: #c8c8cd !important; }
    .doc-billed,
    .doc-items,
    .doc-notes,
    .doc-dep-note,
    .doc-pay-help   { border-color: #e2e2e6 !important; }
    .doc-row        { border-bottom-color: #e8e8ec !important; }
    .doc-row-head   { border-bottom-color: #c8c8cd !important; color: #55555c !important; }
    .doc-grand      { border-top-color: #9a9aa2 !important; }
    .doc-foot       { border-top: 1px solid #d4d4d8 !important; }
    .doc-label, .dpc-label, .doc-co-tag, .doc-date, .doc-unit, .doc-taxnote,
    .dpc-hint, .doc-dep-note, .doc-foot-line { color: #55555c !important; }

    /* Brand mark drawn with BORDERS so it survives "background graphics off";
       the pane bars ask for exact colour and degrade to an empty outline. */
    .doc-mark {
      background: #fff !important;
      border: 1.5px solid #065F46 !important;
      color: #065F46 !important;
    }
    /* Money stays cobalt-ink; the rest is black. */
    .doc-co-name, .doc-name, .doc-desc { color: #111 !important; }
    .doc-amount, .doc-grand span:last-child, .doc-dep-row span:last-child { color: #0a4ea0 !important; }
    .bullet-chev { color: #0a4ea0 !important; }
    .doc-pay-eyebrow { color: #0a4ea0 !important; }
    .doc-pay-eyebrow::before { background: #0a4ea0 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    /* Status pill → outlined, no fill, no dot. */
    .doc-stamp { background: none !important; border: 1px solid currentColor !important; }
    .doc-stamp::before { display: none !important; }
    .doc-stamp[data-tone="paid"]    { color: #1a6b45 !important; }
    .doc-stamp[data-tone="overdue"] { color: #9a2f24 !important; }
    .doc-stamp[data-tone="pending"] { color: #6b4a12 !important; }
    /* Receipt band — outlined in the paid green, no fill; the printed
       receipt keeps its identity without asking for background graphics. */
    .doc-receipt {
      background: #fff !important;
      border: 1px solid #1a6b45 !important;
    }
    .doc-receipt-mark {
      background: #fff !important;
      border: 1.5px solid #1a6b45 !important;
    }
    .doc-receipt-mark, .doc-receipt-head { color: #1a6b45 !important; }
    .doc-receipt-sub { color: #55555c !important; }
    /* Discount figures keep their minus AND their tone on paper. */
    .doc-row.is-discount .num,
    .doc-disc-row span:first-child,
    .doc-disc-row span:last-child { color: #9a2f24 !important; }
    /* A review link is a screen affordance, not part of the paper document,
       and neither is a tap-to-text button. The receipt's closing block keeps
       its words and swaps its buttons for one dialable instruction line, so a
       printed receipt still tells the reader how to reach a human. */
    .doc-review-line { display: none !important; }
    .doc-after-cta, .doc-after-alt { display: none !important; }
    .doc-after-eyebrow { color: #0a4ea0 !important; }
    .doc-after-eyebrow::before { background: #0a4ea0 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .doc-after-lead { color: #55555c !important; }
    .doc-after-print {
      display: block;
      margin: 0;
      font-size: 10.5pt;
      color: #0a4ea0 !important;
      overflow-wrap: anywhere;
    }
    /* The card CTA is a live link — on paper it becomes a bordered row with
       the URL spelled out beneath it. */
    .doc-pay-cta {
      background: #fff !important;
      border: 1.5px solid #0a4ea0 !important;
      color: #0a4ea0 !important;
      min-height: 0;
      padding: 8px 12px;
    }
    .doc-pay-cta :global(*) { color: #0a4ea0 !important; }
    .doc-pay-url {
      display: block;
      margin: 6px 0 var(--s-3);
      font-size: 9.5pt;
      color: #0a4ea0 !important;
      overflow-wrap: anywhere;
      text-align: center;
    }
    .dpc-copy { display: none !important; }
    .doc-foot-url { display: block; color: #55555c !important; }

    /* Restore the full table — a printed page is ~180mm wide, which can trip
       the 720px/560px collapse and silently drop the Qty and Rate columns
       from the customer's PDF. */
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
    .doc-pay-options { grid-template-columns: 1fr 1fr !important; }

    /* Page breaks — never split a money block across two sheets. */
    .doc-head, .doc-billed, .doc-receipt, .doc-totals, .doc-deposit,
    .doc-pay, .doc-after, .doc-foot, .doc-row, .doc-notes {
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .doc-foot { page-break-before: auto; }
  }
  .doc-signoff { padding-top: var(--s-4); margin-top: var(--s-3); border-top: 1px solid var(--line); break-inside: avoid; }
  .so-fig { margin: 0; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .so-img { max-width: 260px; max-height: 96px; background: #fff; border-radius: 10px; padding: 8px 14px; }
  .so-fig figcaption { font-size: var(--t-sm); color: var(--ink-2); line-height: 1.5; }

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
  /* "Save or print a copy from the button at the top" — paper has no button. */
  @media print { .rc-screen { display: none; } }
</style>
