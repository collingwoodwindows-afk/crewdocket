<script>
  // Multi-quote public share. Lands here when a customer opens a
  // `?share=bundle_<clientId>` URL Sam sent. Reads ONE Firestore doc
  // (`publicShares/bundle_<clientId>`) which contains an array of quote
  // docs in the same shape QuotePublic expects, plus a combined header
  // total. No auth required — Firestore rules allow public read on
  // `publicShares/*`.
  //
  // Layout:
  //   • Brand bar (CWC logo + contact)
  //   • Hero: client name + "X proposals · combined $Y total"
  //   • Combined deposit ladder (if any quote has a deposit)
  //   • One QuotePublic block per quote (with its own deposit ladder,
  //     scope, bullets, items, totals, and its own accept block)
  //   • Footer disclaimer + print button
  //
  // The customer can:
  //   • Print / save as PDF (a single multi-page doc with all proposals)
  //   • Accept any single proposal — they are priced independently
  // Acceptance is per-quote; the customer's accept on one proposal doesn't
  // commit them to the others.

  import { doc, getDoc } from 'firebase/firestore';
  import { db } from './firestore.js';
  import { moneyCents as money, toDateString, todayISO, daysSince, normalizeInvoiceItems } from './format.js';
  import QuotePublic, { computeQuoteTotals } from './QuotePublic.svelte';
  import { letterhead, ownerFirstName, website, websiteUrl } from './business.js';
  import Icon from './Icon.svelte';

  // onbusiness — the public root's hook for the letterhead the share carries
  // (PublicApp installs it as business.js's reader). The signed-in app's
  // preview passes nothing and keeps its own settings.
  let { token = '', onbusiness = null } = $props();
  let bundle = $state(null);
  let loading = $state(true);
  let error = $state(null);
  let errorKind = $state('');   // '' | 'missing' | 'empty-link' | 'network'

  // Business identity — through business.js, the ONE seam: the owner's own
  // settings in the app's preview, the share's letterhead on a customer link.
  const BIZ        = $derived(letterhead());
  // Falls back to the trading name — see the note in InvoicePublic. Empty, it
  // left holes in the prose ("Call ", "{x} will text you") on a tenant's
  // proposal. Unchanged on the house build.
  const firstName  = $derived(ownerFirstName() || BIZ.name || 'us');
  const siteHost   = $derived(website());
  const siteUrl    = $derived(websiteUrl());

  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  function longDate(v) {
    const s = toDateString(v);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return s || '';
    return MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]) + ', ' + m[1];
  }

  // Callable, not an onMount one-shot: a customer on a patchy connection in a
  // driveway gets a Try again button instead of a page they have to know to
  // reload. `errorKind` splits the retryable case (network) from the terminal
  // ones so the state below can offer the right action.
  async function load() {
    loading = true;
    error = null;
    errorKind = '';
    if (!token) {
      error = 'No proposal reference in this link.';
      errorKind = 'empty-link';
      loading = false;
      return;
    }
    try {
      const ref = doc(db, 'publicShares', token);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        error = 'This proposal link is no longer active. Get in touch and we’ll send you a fresh one right away.';
        errorKind = 'missing';
        loading = false;
        return;
      }
      bundle = snap.data();
      if (typeof onbusiness === 'function') onbusiness(bundle.business || null);
      loading = false;
    } catch (e) {
      error = 'We couldn’t load your proposals just now. Please try again in a moment, or get in touch and we’ll read them to you.';
      errorKind = 'network';
      loading = false;
    }
  }
  load();

  // Defensive: a share doc written by an older mint (or a partial write)
  // may be missing `quotes`. Reading `.length` off undefined took the whole
  // customer-facing page down with a blank screen.
  const rawQuotes = $derived(Array.isArray(bundle?.quotes) ? bundle.quotes : []);

  // ─── ONE number per proposal — the same rule PublicApp applies ─────────
  // Two shapes of drift were live on this page, and both showed the customer
  // a figure the proposal below it disagreed with:
  //
  //   1. LINES-ONLY QUOTES. mintBundleShare copies `items` verbatim and
  //      `lines` as the legacy mirror — a quote that predates the items array
  //      arrives with `items: []`. QuotePublic reads ONLY items, so it
  //      recomputed a $0.00 total and rendered a single fallback line at zero,
  //      while the jump list beside it printed the stamped grand.
  //   2. NON-RECONSTRUCTING TOTALS. A quote whose rows can't be summed back to
  //      the price Sam quoted (an hstRate the bundle mint doesn't carry, a
  //      discount baked into the grand) recomputed to a different number.
  //
  // The fix is PublicApp.svelte's contract, verbatim: normalize lines→items
  // through format.normalizeInvoiceItems, then — when the reconstructed rows
  // still don't reach the STAMPED grand — hand QuotePublic `totalOverride`,
  // its own documented "this figure is authoritative, suppress the parts
  // ladder" channel. Nothing is invented here: every dollar is either the
  // stamp or a format.js helper's output.
  function prepareQuote(q) {
    if (!q || typeof q !== 'object') return q;
    const items = (Array.isArray(q.items) && q.items.length > 0)
      ? q.items
      : (normalizeInvoiceItems({ lines: q.lines }) || []);
    const base = items === q.items ? q : { ...q, items };
    const stamped = Number(q.grand) || 0;
    if (base.totalOverride != null || stamped <= 0) return base;
    const computed = computeQuoteTotals(base, items, {}).grand;
    if (Math.abs(computed - stamped) < 0.02) return base;
    return { ...base, totalOverride: stamped };
  }
  const quotes = $derived(rawQuotes.map(prepareQuote));
  // What each proposal's own document will show — computed through the SAME
  // helper QuotePublic renders from, so the jump list, the combined hero and
  // the proposal itself cannot print three different numbers.
  const quoteGrands = $derived(quotes.map(q =>
    computeQuoteTotals(q, Array.isArray(q?.items) ? q.items : [], {}).grand));
  const count = $derived(quotes.length);
  // `combined.count` is authoritative when present, but it must never
  // disagree with the list we actually render.
  const shownCount = $derived(count || Number(bundle?.combined?.count) || 0);

  // The stamped combined total wins — it is what Sam sent. It only yields when
  // it is absent (a partial write) or when it disagrees with the sum of the
  // proposals actually on this page, in which case printing it would put a
  // headline over a list that visibly doesn't add to it.
  const summedGrand = $derived(Math.round(quoteGrands.reduce((s, g) => s + (Number(g) || 0), 0) * 100) / 100);
  const stampedGrand = $derived(Number(bundle?.combined?.grand) || 0);
  const combinedGrand = $derived(
    (stampedGrand > 0 && (summedGrand <= 0 || Math.abs(stampedGrand - summedGrand) < 0.02))
      ? stampedGrand
      : (summedGrand > 0 ? summedGrand : stampedGrand)
  );
  const combinedDeposit = $derived(Number(bundle?.combined?.deposit) || 0);
  const combinedBalance = $derived(Number(bundle?.combined?.balance) || 0);
  // The ladder is only honest when its two halves reach the headline. A
  // deposit + balance that sum to a different figure than the total above them
  // is the kind of arithmetic a customer checks and then phones about.
  const hasCombinedLadder = $derived(
    combinedDeposit > 0 && combinedBalance > 0 &&
    Math.abs(combinedDeposit + combinedBalance - combinedGrand) < 0.02
  );

  // Expiry, computed exactly the way QuotePublic computes it (explicit
  // `expires`, else issue + 30 days) so the hero and the proposals below it
  // can never advertise two different deadlines on the same page. We show
  // the EARLIEST — that is the date by which the whole bundle still holds.
  function quoteExpiry(q) {
    const explicit = toDateString(q?.expires);
    if (explicit) return explicit;
    const issue = toDateString(q?.date) || todayISO();
    const d = new Date(issue + 'T12:00:00');
    if (isNaN(d.getTime())) return null;
    d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  }
  const expiries = $derived(quotes.map(quoteExpiry).filter(Boolean).sort());
  const firstExpiry = $derived(expiries.length ? expiries[0] : null);
  const mixedExpiry = $derived(expiries.length > 1 && expiries[0] !== expiries[expiries.length - 1]);
  // The hero used to print "Valid until <date>" even after that date had
  // passed — the page contradicting itself on the one fact a customer uses to
  // decide whether to bother reading on. Same ladder QuotePublic uses.
  const daysLeft = $derived(firstExpiry ? -daysSince(firstExpiry) : null);
  const bundleLapsed = $derived(daysLeft != null && daysLeft < 0);
  const bundleSoon   = $derived(!bundleLapsed && daysLeft != null && daysLeft <= 7);
  const validityLine = $derived.by(() => {
    if (!firstExpiry) return '';
    const when = longDate(firstExpiry);
    const spread = mixedExpiry ? ' · each proposal carries its own date' : '';
    if (bundleLapsed) return 'Pricing lapsed ' + when + spread;
    if (daysLeft === 0) return 'Valid through today, ' + when + spread;
    if (bundleSoon) return 'Valid until ' + when + ' · ' + daysLeft + (daysLeft === 1 ? ' day' : ' days') + ' left' + spread;
    return 'Valid until ' + when + spread;
  });

  // ─── Where each proposal stands ───────────────────────────────────────
  // A customer comes back to this link a second time. Without this the page
  // looked identical to their first visit and gave them no way to tell which
  // ones they had already answered — so the honest read is per-proposal
  // status, and the money still genuinely on the table.
  function quoteStage(q, expiry) {
    const s = String(q?.status || 'draft');
    if (s === 'accepted' || s === 'declined') return s;
    if (s === 'expired') return 'expired';
    if (expiry && -daysSince(expiry) < 0) return 'expired';
    return 'open';
  }
  const STAGE_LABEL = { accepted: 'Accepted', declined: 'Declined', expired: 'Expired', open: '' };
  const quoteStages = $derived(quotes.map(q => quoteStage(q, quoteExpiry(q))));
  const acceptedCount = $derived(quoteStages.filter(s => s === 'accepted').length);
  const openCount     = $derived(quoteStages.filter(s => s === 'open').length);
  const settledAny    = $derived(quoteStages.some(s => s !== 'open'));
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const openGrand     = $derived(round2(quoteGrands.reduce((s, g, i) => s + (quoteStages[i] === 'open' ? (Number(g) || 0) : 0), 0)));
  const acceptedGrand = $derived(round2(quoteGrands.reduce((s, g, i) => s + (quoteStages[i] === 'accepted' ? (Number(g) || 0) : 0), 0)));

  // ─── Reaching a human, pre-written ────────────────────────────────────
  // Every route below opens the CUSTOMER's own phone or mail app with the
  // message already typed. Nothing sends from this page.
  const whoFor = $derived(bundle?.clientName ? ' for ' + bundle.clientName : '');
  const askBody = $derived(
    'Hi ' + firstName + ' — a question about the ' +
    (shownCount === 1 ? 'proposal' : shownCount + ' proposals') + ' you sent' + whoFor + ':'
  );
  const askSms  = $derived(BIZ.sms ? BIZ.sms + '?&body=' + encodeURIComponent(askBody) : '');
  const askMail = $derived(
    'mailto:' + BIZ.email +
    '?subject=' + encodeURIComponent('Question about my ' + (shownCount === 1 ? 'proposal' : 'proposals') +
      (bundle?.clientName ? ' — ' + bundle.clientName : '')) +
    '&body=' + encodeURIComponent(askBody + '\n\n')
  );
  const refreshBody = $derived(
    'Hi ' + firstName + " — the pricing on my " +
    (shownCount === 1 ? 'proposal has' : 'proposals have') + ' passed its valid-until date. Could you send updated numbers?'
  );
  const refreshSms = $derived(BIZ.sms ? BIZ.sms + '?&body=' + encodeURIComponent(refreshBody) : '');
  // Dead / empty link — the state with the least to go on, so it carries the
  // most pre-written help.
  const helpBody = $derived('Hi ' + firstName + " — my proposal link isn't opening. Could you send me a fresh one?");
  const helpSms  = $derived(BIZ.sms ? BIZ.sms + '?&body=' + encodeURIComponent(helpBody) : '');
  const helpMail = $derived(
    'mailto:' + BIZ.email +
    '?subject=' + encodeURIComponent('Proposal link not opening') +
    '&body=' + encodeURIComponent(helpBody)
  );

  // Brand the browser tab for the customer. This share page is the one
  // public v2 surface, so the tab should read the proposal + company —
  // not the internal "CWC Pro" app name. Set a generic branded title
  // immediately (no "CWC Pro" flash on load), then personalize with the
  // client name once the bundle resolves. Restored on unmount.
  $effect(() => {
    if (typeof document === 'undefined') return;
    const prev = document.title;
    const who = bundle?.clientName ? ` · ${bundle.clientName}` : '';
    document.title = `Proposal${who}${BIZ.name ? ` — ${BIZ.name}` : ''}`;
    return () => { document.title = prev; };
  });
</script>

<div class="bundle-wrap">
  {#if loading}
    <!-- Branded skeleton. A customer who taps a texted link on a slow
         connection should see the company, not a bare sentence on black. -->
    <div class="bundle-state" aria-busy="true">
      <span class="state-mark" aria-hidden="true"></span>
      <p class="state-name">{BIZ.name}</p>
      <p class="state-msg">Loading your proposals…</p>
    </div>
  {:else if error}
    <div class="bundle-state" role="alert">
      <span class="state-mark" aria-hidden="true"></span>
      <p class="state-name">{BIZ.name}</p>
      <h2 class="state-title">
        {errorKind === 'network' ? 'We couldn’t load your proposals' : 'This proposal isn’t available'}
      </h2>
      <p class="state-msg">{error}</p>
      <div class="state-actions">
        {#if errorKind === 'network'}
          <button class="state-retry" type="button" onclick={load}>Try again</button>
        {/if}
        {#if BIZ.tel}<a class="state-cta" href={BIZ.tel}><Icon name="phone" size={14} /> Call {firstName} — {BIZ.phone}</a>{/if}
        {#if helpSms}
          <a class="state-alt" href={helpSms}><Icon name="messages" size={13} /> Text instead — a message is already written</a>
        {/if}
        <a class="state-alt" href={helpMail}><Icon name="mail" size={13} /> {BIZ.email}</a>
      </div>
    </div>
  {:else if bundle}
    <!-- Brand bar — keeps the CWC identity at the top of every page when
         the customer prints the bundle. -->
    <header class="brand-bar">
      <div class="brand-id">
        <span class="brand-mark" aria-hidden="true"></span>
        <div class="brand-co">
          <p class="brand-name">{BIZ.name}</p>
          <p class="brand-tag">{BIZ.tag}</p>
        </div>
      </div>
      <button class="print-btn" type="button" onclick={() => window.print()} title="Print or save as PDF">
        <Icon name="printer" size={14} /> Print / Save PDF
      </button>
    </header>

    <!-- Hero: client name + combined total + deposit ladder. The big
         number is the GRAND TOTAL across all proposals so the customer
         instantly knows the magnitude. -->
    <section class="hero">
      <p class="hero-eyebrow">{shownCount === 1 ? 'Proposal prepared for' : shownCount + ' proposals prepared for'}</p>
      <h1 class="hero-title">{bundle.clientName || 'Valued client'}</h1>
      {#if bundle.clientAddress}
        <p class="hero-addr"><Icon name="map-pin" size={11} /> <span>{bundle.clientAddress}</span></p>
      {/if}

      <div class="hero-amount">
        <p class="ha-label">{shownCount === 1 ? 'Total' : 'Combined total'}</p>
        <p class="ha-value num">{money(combinedGrand)}</p>
        {#if validityLine}
          <p class="ha-expires" class:is-lapsed={bundleLapsed} class:is-soon={bundleSoon}>{validityLine}</p>
        {/if}
        {#if settledAny && shownCount > 1}
          <!-- A second visit deserves a second reading. Where things stand,
               in numbers — no decoration. -->
          <div class="ha-standing">
            {#if acceptedCount > 0}
              <span class="has-row"><span class="has-k">Accepted</span><span class="has-v num">{acceptedCount} of {shownCount} · {money(acceptedGrand)}</span></span>
            {/if}
            {#if openCount > 0}
              <span class="has-row"><span class="has-k">Still open</span><span class="has-v num">{openCount} {openCount === 1 ? 'proposal' : 'proposals'} · {money(openGrand)}</span></span>
            {:else}
              <span class="has-row"><span class="has-k">Still open</span><span class="has-v">Nothing — every proposal has an answer</span></span>
            {/if}
          </div>
        {/if}
      </div>

      {#if hasCombinedLadder}
        <div class="hero-deposit">
          <div class="hd-row">
            <span>Deposit to schedule</span>
            <span class="num">{money(combinedDeposit)}</span>
          </div>
          <div class="hd-row hd-bal">
            <span>Balance on completion</span>
            <span class="num">{money(combinedBalance)}</span>
          </div>
        </div>
      {/if}

      {#if shownCount > 1}
        <p class="hero-note">
          Each proposal below is priced on its own — take all of them, or just the ones you want.
        </p>
        <!-- Jump links — anchor to each proposal section so the customer can
             skip to a specific one if they're looking for it. -->
        <nav class="jump-nav" aria-label="Jump to a proposal">
          <p class="jn-label">Jump to</p>
          <ul>
            {#each quotes as q, idx (String(q.num ?? '') + '_' + idx)}
              <li>
                <a href="#quote-{q.num ?? idx}">
                  <span class="jn-num mono">#{q.num ?? idx + 1}</span>
                  <!-- Trade-neutral last resort: this jump list sits above a
                       stack of proposals that may be for snow, and on a
                       tenant's bundle for a trade this company is not in. -->
                  <span class="jn-name">{q.title || q.service || 'Proposal'}</span>
                  {#if STAGE_LABEL[quoteStages[idx]]}
                    <span class="jn-stage" data-stage={quoteStages[idx]}>{STAGE_LABEL[quoteStages[idx]]}</span>
                  {/if}
                  <!-- The figure the proposal itself will show — same helper,
                       so this list can never quote a price the document below
                       it contradicts. -->
                  <span class="jn-amt num">{money(quoteGrands[idx])}</span>
                </a>
              </li>
            {/each}
          </ul>
        </nav>
      {/if}
    </section>

    <!-- One section per quote. QuotePublic handles each fully — lines,
         deposit ladder, scope, bullets, terms, and its own accept block. We
         just wrap with a heading + anchor + a section divider. -->
    {#each quotes as q, idx (String(q.num ?? '') + '_' + idx)}
      <section class="proposal" id={'quote-' + (q.num ?? idx)}>
        <header class="proposal-head">
          <p class="ph-eyebrow">
            <span>Proposal {idx + 1} of {shownCount} · #{q.num ?? idx + 1}</span>
            {#if STAGE_LABEL[quoteStages[idx]]}
              <span class="jn-stage" data-stage={quoteStages[idx]}>{STAGE_LABEL[quoteStages[idx]]}</span>
            {/if}
          </p>
          {#if q.title || q.service}
            <h2 class="ph-title">{q.title || q.service}</h2>
          {/if}
        </header>
        <div class="proposal-body">
          <QuotePublic quote={q} client={{ name: bundle.clientName, phone: bundle.clientPhone, email: bundle.clientEmail, address: bundle.clientAddress }} />
        </div>
      </section>
    {/each}

    {#if shownCount === 0}
      <section class="bundle-state bundle-state-inline">
        <p class="state-title">Nothing to show yet</p>
        <p class="state-msg">This link is live but doesn’t have any proposals attached to it. Get in touch and we’ll sort it out.</p>
        <div class="state-actions">
          {#if BIZ.tel}<a class="state-cta" href={BIZ.tel}><Icon name="phone" size={14} /> Call {firstName} — {BIZ.phone}</a>{/if}
          {#if helpSms}<a class="state-alt" href={helpSms}><Icon name="messages" size={13} /> Text instead</a>{/if}
          <a class="state-alt" href={helpMail}><Icon name="mail" size={13} /> {BIZ.email}</a>
        </div>
      </section>
    {:else}
      <!-- ─── The closing step ────────────────────────────────────────────
           A customer who reads to the bottom of a multi-proposal page used to
           arrive at a footer and nothing else. Every accept lives on the
           proposal it belongs to (and stays there); this is the OTHER thing a
           person wants at the end of a document — a human, already addressed,
           about the thing they were just reading. Both routes open the
           customer's own app with the message written; nothing sends here. -->
      <section class="bundle-next">
        <p class="bn-eyebrow">{bundleLapsed ? 'These numbers have aged out' : 'Anything unclear?'}</p>
        <p class="bn-lead">
          {#if bundleLapsed}
            The pricing above passed its valid-until date. Ask {firstName} for refreshed numbers — it usually comes back the same day, and nothing here commits you to anything.
          {:else if openCount === 0 && settledAny}
            Every proposal here has an answer. If something has changed — timing, scope, a room you'd like added — {firstName} can reissue any of them.
          {:else}
            Ask about scope, timing, access, or anything on {shownCount === 1 ? 'this proposal' : 'these proposals'} before you decide. Accepting always happens on the proposal itself, above.
          {/if}
        </p>
        <div class="bn-actions">
          {#if bundleLapsed && refreshSms}
            <a class="bn-primary" href={refreshSms}>
              <span class="bn-main"><Icon name="messages" size={15} /> Ask {firstName} for updated pricing</span>
              <span class="bn-sub">Opens your messages with it already written</span>
            </a>
          {:else if askSms}
            <a class="bn-primary" href={askSms}>
              <span class="bn-main"><Icon name="messages" size={15} /> Text {firstName} a question</span>
              <span class="bn-sub">Opens your messages with it already written</span>
            </a>
          {/if}
          <div class="bn-alt">
            {#if BIZ.tel}
              <a class="bn-btn" href={BIZ.tel}>
                <Icon name="phone" size={13} />
                <span class="bn-text"><span class="bn-label">Rather talk?</span><span class="bn-value">{BIZ.phone}</span></span>
              </a>
            {/if}
            <a class="bn-btn" href={askMail}>
              <Icon name="mail" size={13} />
              <span class="bn-text"><span class="bn-label">Or email</span><span class="bn-value">{BIZ.email}</span></span>
            </a>
          </div>
        </div>
        <p class="bn-print" aria-hidden="true">
          Questions? Call {BIZ.phone} or email {BIZ.email}.
        </p>
      </section>
    {/if}

    <!-- Footer — see the long note on InvoicePublic's footer. Every segment
         resolves to '' off the house build, so the separators are drawn by
         CSS between adjacent segments; typed as text they outlived their own
         missing field and printed orphan dots and a bare "Business #".
         Byte-identical on the house build. -->
    <footer class="bundle-foot">
      <p class="bf-line">
        {#if BIZ.name}<span class="bf-seg"><strong>{BIZ.name}</strong></span>{/if}
        {#if BIZ.owner}<span class="bf-seg">{BIZ.owner}</span>{/if}
        {#if BIZ.tel && BIZ.phone}<span class="bf-seg"><a href={BIZ.tel}>{BIZ.phone}</a></span>{/if}
        {#if BIZ.email}<span class="bf-seg"><a href="mailto:{BIZ.email}">{BIZ.email}</a></span>{/if}
      </p>
      <p class="bf-line dim">
        {#if siteUrl}<span class="bf-seg"><a href={siteUrl} target="_blank" rel="noopener" data-print-url="off">{siteHost}</a></span>{/if}
        <span class="bf-seg">Each proposal is valid until the date shown on it</span>
        {#if BIZ.bizNum}<span class="bf-seg">Business # {BIZ.bizNum}</span>{/if}
      </p>
    </footer>
  {/if}
</div>

<style>
  /* ─── Outer wrap ─── shares the editorial / pro-fintech vibe with the
     other public docs but with a multi-section structure on top. */
  .bundle-wrap {
    max-width: 900px;
    margin: 0 auto;
    padding: clamp(20px, 4vw, 48px) clamp(16px, 3vw, 32px) 80px;
    color: var(--ink-0);
    font-family: var(--font-sans);
    font-feature-settings: "ss01", "ss03";
    line-height: 1.5;
  }

  /* ─── Loading / error / empty ─── all three carry the brand mark and a
     working way to reach a human. A dead link is the moment a customer is
     most likely to give up. */
  .bundle-state {
    padding: var(--s-9) var(--s-4);
    text-align: center;
    color: var(--ink-2);
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .bundle-state-inline { padding: var(--s-7) var(--s-4); }
  .state-mark {
    position: relative;
    width: 48px;
    height: 48px;
    background: var(--cwc-cobalt);
    border-radius: 10px;
    box-shadow: 0 1px 0 rgba(255,255,255,0.22) inset;
  }
  .state-mark::before, .state-mark::after {
    content: '';
    position: absolute;
    background: rgba(255,255,255,0.55);
  }
  .state-mark::before { left: 50%; top: 6px; bottom: 6px; width: 1.5px; transform: translateX(-0.75px); }
  .state-mark::after  { top: 50%; left: 6px; right: 6px; height: 1.5px; transform: translateY(-0.75px); }
  .state-name {
    margin: var(--s-3) 0 0;
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.015em;
  }
  .state-title {
    margin: var(--s-4) 0 0;
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
  }
  .state-msg { margin: 8px 0 0; font-size: var(--t-sm); color: var(--ink-2); max-width: 42ch; line-height: 1.6; }
  .state-actions { display: flex; flex-direction: column; align-items: center; gap: 10px; margin-top: var(--s-5); }
  .state-cta {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 48px;
    padding: 12px 20px;
    border-radius: var(--r-md);
    background: var(--accent-solid);
    color: #fff;
    text-decoration: none;
    font-size: var(--t-sm);
    font-weight: 600;
    box-shadow: 0 1px 0 rgba(255,255,255,0.14) inset;
  }
  .state-cta:hover { background: var(--accent-solid-hover); }
  .state-alt {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 10px 4px;
    color: var(--ink-2);
    text-decoration: none;
    font-size: var(--t-sm);
    overflow-wrap: anywhere;
  }
  .state-alt:hover { color: var(--cwc-cobalt-2); }
  /* Retry — offered only for the network case, where trying again is a real
     answer rather than false hope. */
  .state-retry {
    appearance: none;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    min-height: 44px;
    padding: 10px 20px;
    cursor: pointer;
  }
  .state-retry:hover { border-color: var(--line-3); color: var(--ink-0); }

  /* ─── Brand bar ─── */
  .brand-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-4);
    padding-bottom: var(--s-4);
    margin-bottom: var(--s-4);
    border-bottom: 1px solid var(--line);
  }
  .brand-id { display: flex; align-items: center; gap: var(--s-3); min-width: 0; }
  /* CWC window-pane brand mark — same vocabulary as Quote/Invoice public docs
     and the in-app sidebar. */
  .brand-mark {
    position: relative;
    width: 48px;
    height: 48px;
    background: var(--cwc-cobalt);
    border-radius: 10px;
    flex-shrink: 0;
    box-shadow: 0 1px 0 rgba(255,255,255,0.22) inset;
  }
  .brand-mark::before, .brand-mark::after {
    content: '';
    position: absolute;
    background: rgba(255,255,255,0.55);
    pointer-events: none;
  }
  .brand-mark::before { left: 50%; top: 6px; bottom: 6px; width: 1.5px; transform: translateX(-0.75px); }
  .brand-mark::after  { top: 50%; left: 6px; right: 6px; height: 1.5px; transform: translateY(-0.75px); }
  .brand-co { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .brand-name {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.015em;
  }
  .brand-tag  { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .print-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 8px 14px;
    border-radius: var(--r-pill);
    cursor: pointer;
    flex-shrink: 0;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .print-btn:hover {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    color: var(--cwc-cobalt-2);
  }

  /* ─── Hero ─── single block with client name + combined math. Big
     statement number so the customer sees the magnitude immediately. */
  .hero {
    padding: clamp(28px, 4.5vw, 44px);
    background: var(--panel-fill);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-xl);
    margin-bottom: var(--s-6);
    box-shadow: 0 1px 2px rgba(0,0,0,0.25);
  }
  .hero-eyebrow {
    margin: 0;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--cwc-cobalt-2);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  /* Flat cobalt rule — the previous gradient was the one gradient left on
     the customer-facing surfaces. */
  .hero-eyebrow::before {
    content: '';
    width: 14px;
    height: 1.5px;
    background: var(--cwc-cobalt-2);
    flex-shrink: 0;
  }
  .hero-title {
    margin: 10px 0 0;
    font-family: var(--font-display);
    font-size: clamp(28px, 5vw, 48px);
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1.05;
    color: var(--ink-0);
    overflow-wrap: anywhere;
  }
  .hero-addr {
    margin: 10px 0 0;
    font-size: var(--t-sm);
    color: var(--ink-2);
    display: grid;
    grid-template-columns: 14px minmax(0, 1fr);
    align-items: start;
    gap: 7px;
  }
  .hero-addr span { min-width: 0; overflow-wrap: anywhere; }
  .hero-addr :global(svg) { margin-top: 4px; }
  .hero-amount {
    margin-top: var(--s-4);
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
  }
  .ha-label {
    margin: 0;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  /* Combined-total hero — the headline number across all proposals. Ink,
     weight 600, tight tracking — confidence via weight, not size or colour. */
  .ha-value {
    margin: 8px 0 0;
    font-family: var(--font-display);
    font-size: clamp(34px, 7.5vw, 54px);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.04em;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
  }
  .ha-expires { margin: 8px 0 0; font-size: var(--t-xs); color: var(--ink-3); }
  .ha-expires.is-soon   { color: var(--amber); }
  .ha-expires.is-lapsed { color: var(--ink-2); }

  /* Where things stand — a two-row ledger, not a chart. Label left, the
     comparative figure right, both on the document's tabular rail. */
  .ha-standing {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: var(--s-3);
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .has-row {
    display: grid;
    grid-template-columns: minmax(0, auto) minmax(0, 1fr);
    gap: var(--s-3);
    align-items: baseline;
    font-size: var(--t-xs);
  }
  .has-k { color: var(--ink-3); font-weight: 600; }
  .has-v {
    color: var(--ink-1);
    font-weight: 600;
    text-align: right;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .has-v.num { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }

  /* Combined deposit ladder — only shown when at least one quote has a
     deposit. Quiet stepped panel matching the per-quote ladder so the
     customer sees the same vocabulary across the bundle. */
  .hero-deposit {
    margin-top: var(--s-4);
    padding: var(--s-3) var(--s-4);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--panel-2-fill);
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: flex-end;
  }
  .hd-row {
    display: grid;
    grid-template-columns: minmax(0, auto) 150px;
    gap: var(--s-4);
    font-size: var(--t-sm);
  }
  .hd-row span:first-child { text-align: right; color: var(--ink-1); font-weight: 600; }
  .hd-row span:last-child  {
    text-align: right;
    color: var(--ink-0);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
  }
  .hd-bal span:first-child { color: var(--ink-2); font-weight: 500; }
  .hd-bal span:last-child  { color: var(--ink-1); font-weight: 600; }

  .hero-note {
    margin: var(--s-4) 0 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-sm);
    color: var(--ink-2);
    line-height: 1.55;
  }

  /* Jump nav — table-of-contents style. Especially helpful when there
     are 3+ quotes. */
  .jump-nav {
    margin-top: var(--s-3);
  }
  .jn-label {
    margin: 0 0 6px;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .jump-nav ul {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  /* Flex, not grid: the status chip is conditional, and a fixed column track
     for a cell that is usually absent left the amount off the shared right
     edge on every un-settled row. */
  .jump-nav a {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    min-height: 48px;
    padding: 10px 14px;
    background: rgba(255,255,255,0.02);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-1);
    text-decoration: none;
    font-size: var(--t-sm);
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  .jump-nav a:hover {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    transform: translateY(-1px);
  }
  .jn-num {
    flex: 0 0 56px;
    color: var(--cwc-cobalt-2);
    font-family: var(--font-mono);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
  }
  .jn-name { flex: 1 1 auto; color: var(--ink-0); font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .jn-amt {
    flex: 0 0 auto;
    color: var(--ink-0);
    font-family: var(--font-display);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
    text-align: right;
    white-space: nowrap;
  }
  /* Status chip — the ONE r-pill on this page, which is what r-pill is for.
     Tone lives in the dot and the hairline; the label stays ink. */
  .jn-stage {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 9px;
    border-radius: var(--r-pill);
    border: 1px solid var(--line-2);
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .jn-stage::before {
    content: '';
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
    flex-shrink: 0;
  }
  .jn-stage[data-stage="accepted"] { color: var(--green);    border-color: rgba(76,183,130,0.30); }
  .jn-stage[data-stage="declined"] { color: var(--negative); border-color: rgba(221,122,110,0.30); }
  .jn-stage[data-stage="expired"]  { color: var(--ink-3);    border-color: var(--line); }

  /* ─── Per-proposal section ─── */
  .proposal {
    margin-bottom: var(--s-6);
  }
  .proposal-head {
    margin-bottom: var(--s-3);
  }
  .ph-eyebrow {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .ph-title {
    margin: 4px 0 0;
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.025em;
    color: var(--ink-0);
    overflow-wrap: anywhere;
  }
  .proposal-body :global(.doc) {
    margin: 0;
    max-width: none;
  }
  /* Hide the per-quote print button inside the bundle — there's a single
     bundle-wide one in the brand bar. */
  .proposal-body :global(.doc-print) { display: none !important; }

  /* ─── Closing step ─── the end of the page is not the end of the job.
     Same panel vocabulary as the per-quote accept block so the bundle reads
     as one document, not a stack of them. */
  .bundle-next {
    margin-top: var(--s-6);
    padding: var(--s-5);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    background: var(--panel-2-fill);
  }
  .bn-eyebrow {
    margin: 0 0 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--cwc-cobalt-2);
  }
  .bn-eyebrow::before {
    content: '';
    width: 14px;
    height: 1.5px;
    background: var(--cwc-cobalt-2);
    flex-shrink: 0;
  }
  .bn-lead { margin: 0 0 var(--s-4); font-size: var(--t-sm); color: var(--ink-2); line-height: 1.55; }
  .bn-actions { display: flex; flex-direction: column; gap: var(--s-3); }
  /* The one solid cobalt moment down here. --accent-solid clears AA under
     the white label; --cwc-cobalt does not. */
  .bn-primary {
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
    box-shadow: 0 1px 0 rgba(255,255,255,0.14) inset;
    transition: background var(--d-fast) var(--ease-out);
  }
  .bn-primary:hover { background: var(--accent-solid-hover); }
  .bn-primary:active { background: var(--accent-solid-press); }
  .bn-main { display: inline-flex; align-items: center; gap: 8px; font-size: var(--t-md); font-weight: 600; letter-spacing: -0.01em; }
  .bn-sub  { font-size: var(--t-label); font-weight: 500; opacity: 0.88; }
  .bn-alt { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); }
  .bn-btn {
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
  .bn-btn:hover { background: var(--accent-fill); border-color: var(--accent-edge); }
  .bn-text { display: flex; flex-direction: column; min-width: 0; }
  .bn-label { font-size: var(--t-label); color: var(--ink-3); font-weight: 600; }
  /* Truncation rail — an email address must never break mid-word here. */
  .bn-value {
    font-size: var(--t-sm);
    color: var(--ink-0);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Print-only restatement — tel:/sms:/mailto: are dead on paper. */
  .bn-print { display: none; }

  /* ─── Footer ─── */
  .bundle-foot {
    margin-top: var(--s-6);
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
    text-align: center;
  }
  .bf-line { margin: 0; font-size: var(--t-xs); color: var(--ink-2); overflow-wrap: anywhere; }
  /* The separator belongs to the JOIN, never to a segment. */
  .bf-seg + .bf-seg::before { content: ' · '; color: var(--ink-3); }
  .bf-line.dim { color: var(--ink-3); margin-top: 4px; }
  .bf-line strong { color: var(--ink-0); }
  .bf-line a { color: var(--ink-1); text-decoration: none; }
  .bf-line a:hover { color: var(--cwc-cobalt-2); text-decoration: underline; }

  /* ─── Mobile ─── */
  @media (max-width: 720px) {
    .brand-bar { flex-direction: column; align-items: flex-start; gap: var(--s-3); }
    .print-btn { align-self: flex-end; min-height: 44px; }
    .hero-deposit { align-items: stretch; }
    .hd-row { grid-template-columns: minmax(0, 1fr) auto; }
    .hd-row span:first-child { text-align: left; }
    .jump-nav a { gap: var(--s-2); padding: 10px 12px; flex-wrap: wrap; }
    .jn-num { flex: 0 0 44px; }
    /* The chip drops to its own line rather than squeezing the title on a
       375px column. */
    .jn-name { flex: 1 1 60%; }
    .bn-alt { grid-template-columns: 1fr; }
    .bf-line a { display: inline-block; padding: 6px 0; }
  }

  /* ─── Print ─── one clean PDF with all proposals. Hides chrome, keeps the
     brand bar at the top of page 1, and never puts a grey slab on paper. */
  @media print {
    @page { margin: 14mm; }
    :global(html), :global(body) { background: #fff !important; color: #111 !important; }
    :global(.toaster), :global(.toast-sr) { display: none !important; }
    .bundle-wrap { max-width: none; padding: 0; color: #111 !important; }
    .print-btn { display: none !important; }
    .brand-bar { border-bottom-color: #c8c8cd !important; page-break-inside: avoid; break-inside: avoid; }
    .brand-name, .hero-title, .ph-title { color: #111 !important; }
    .brand-tag, .ha-label, .ha-expires, .ph-eyebrow, .jn-label,
    .hero-note, .bf-line, .hero-addr { color: #55555c !important; }
    /* Brand mark drawn with borders so it survives "background graphics off". */
    .brand-mark {
      background: #fff !important;
      border: 1.5px solid #1d4ed8 !important;
      box-shadow: none !important;
    }
    .brand-mark::before, .brand-mark::after {
      background: #1d4ed8 !important;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    /* The hero used to print as a grey slab. On paper it becomes an open
       hairline-ruled band — same structure, no ink. */
    .hero {
      background: #fff !important;
      border: none !important;
      border-bottom: 1px solid #c8c8cd !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      padding: 0 0 8mm !important;
      margin-bottom: 8mm !important;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .hero-amount, .hero-note { border-top-color: #e2e2e6 !important; }
    .hero-eyebrow { color: #0a4ea0 !important; }
    .hero-eyebrow::before { background: #0a4ea0 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .ha-value { color: #0a4ea0 !important; }
    .hero-deposit {
      background: #fff !important;
      border: 1px solid #d4d4d8 !important;
    }
    .hd-row span:first-child { color: #111 !important; }
    .hd-row span:last-child { color: #0a4ea0 !important; }
    /* The closing rail is live links — on paper it collapses to one printed
       instruction line that a person can actually dial. */
    .bundle-next {
      background: #fff !important;
      border: 1px solid #d4d4d8 !important;
      padding: 4mm 0 0 !important;
      border-left: none !important;
      border-right: none !important;
      border-bottom: none !important;
      border-radius: 0 !important;
      margin-top: 6mm !important;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .bn-eyebrow { color: #0a4ea0 !important; }
    .bn-eyebrow::before { background: #0a4ea0 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .bn-lead { color: #55555c !important; }
    .bn-actions { display: none !important; }
    .bn-print { display: block; margin: 0; font-size: 10.5pt; color: #0a4ea0 !important; overflow-wrap: anywhere; }
    /* Status chips print as outlined tags — no fills, no dots. */
    .jn-stage { border-color: currentColor !important; }
    .jn-stage::before { display: none !important; }
    .jn-stage[data-stage="accepted"] { color: #1a6b45 !important; }
    .jn-stage[data-stage="declined"] { color: #9a2f24 !important; }
    .jn-stage[data-stage="expired"]  { color: #55555c !important; }
    .ha-standing { border-top-color: #e2e2e6 !important; }
    .has-k { color: #55555c !important; }
    .has-v { color: #111 !important; }
    .proposal { page-break-before: always; }
    .proposal:first-of-type { page-break-before: avoid; }
    .proposal-head { page-break-after: avoid; break-after: avoid; }
    .jump-nav { display: none !important; }
    .bundle-foot {
      border-top: 1px solid #d4d4d8 !important;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .bf-line strong { color: #111 !important; }
    .state-mark { display: none !important; }
  }
</style>
