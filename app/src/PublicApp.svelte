<script>
  // ─── The public root — ONE renderer for every customer link ───────────
  // Mounted ONLY for `?share=` URLs (see main.js entry branch). Three token
  // families arrive here, and all three land on the SAME document components
  // the admin drill previews render — so the live link a customer opens and
  // the preview Sam approved are the same pixels by construction:
  //
  //   bundle_<id>[_suffix]  → BundlePublic (multi-quote proposal page)
  //   quote_<num>[_suffix]  → QuotePublic  (single quote document)
  //   inv_<num>[_suffix]    → InvoicePublic (single invoice document)
  //   hub_<clientId>_<suffix> → ClientHubPublic (the customer's own page)
  //
  // Each single-doc page reads one publicShares/* doc via a one-shot
  // unauthenticated getDoc — no auth, no live subscription. Firebase
  // initializes on first import of firestore.js.
  //
  // WHO SENT IT. The customer is not signed in and cannot read the business's
  // settings, so every share doc carries the business's customer-facing
  // letterhead (`business`, stamped by the store's mint functions). This root
  // installs it as business.js's reader — the one place that does, because
  // the signed-in app previews these same components through its own.
  //
  // WHEN IT CAN'T. Doc missing, fetch failed, a doc with nothing to show, or
  // a render-time throw → one plain state with whatever way to reach a human
  // the doc carried. Never a blank page, never a redirect: every path on this
  // host serves this same page, so a redirect is a reload loop.
  import BundlePublic from './lib/BundlePublic.svelte';
  import ClientHubPublic from './lib/ClientHubPublic.svelte';
  import LeadFormPublic from './lib/LeadFormPublic.svelte';
  import InvoicePublic from './lib/InvoicePublic.svelte';
  import QuotePublic, { computeQuoteTotals } from './lib/QuotePublic.svelte';
  import Toaster from './lib/Toaster.svelte';
  import Icon from './lib/Icon.svelte';
  import { doc, getDoc } from 'firebase/firestore';
  import { db } from './lib/firestore.js';
  import { normalizeInvoiceItems, initials } from './lib/format.js';
  import { letterhead, ownerFirstName, installPublicBusiness, brandColor, accentPalette } from './lib/business.js';
  import { fnUrl, shareTokenFromLocation, isFormLocation, formIdFromLocation } from './lib/env.js';

  // The share param is present at boot (main.js only mounts this root when it
  // matched), so read it once. Customers always arrive via a fresh full page
  // load from an emailed/texted link, so there's no in-app re-nav to track.
  // Decode-or-keep-raw mirrors the index.html shim and main.js exactly.
  // `/s/<token>` (the link format) or `?share=<token>` (links sent before it).
  function readShareToken() {
    return shareTokenFromLocation();
  }
  const token = readShareToken();
  // A business's request form (/r/<id>, or /?form=<id> on links handed out
  // before it) — asking for a quote, not a document. An id of the wrong shape
  // still lands on the form's own "not taking requests" state.
  const hasForm = isFormLocation();
  const formId = formIdFromLocation();

  // Token family → renderer. Anything unclassifiable — a link a messaging app
  // truncated, one retyped by hand — falls to BundlePublic, whose lookup fails
  // into its "this link isn't available" state.
  const kind =
    hasForm ? 'form' :
    /^quote_/i.test(token) ? 'quote' :
    /^inv_/i.test(token)   ? 'invoice' :
    /^hub_/i.test(token)   ? 'hub' :
    'bundle';
  // The document number baked into the token — the fallback identity when a
  // doc predates the `num` field. `inv_0042_k3n8vq2p9xrt` → 42.
  const tokenNum = (() => {
    const m = token.match(/^(?:quote|inv)_0*(\d+)/i);
    return m ? Number(m[1]) : null;
  })();

  // Business identity — through business.js, the ONE seam that answers "who is
  // this business", reading the letterhead the share doc carries. $state, so
  // every resolver re-runs the moment the doc arrives. (business.js is a leaf
  // — it drags no admin data layer into the page a customer downloads.)
  let business = $state(null);
  installPublicBusiness(() => business);
  const BIZ = $derived(letterhead());
  // The business's own colour on its customer pages, when it has set one.
  $effect(() => {
    const pal = accentPalette(brandColor());
    const root = document.documentElement.style;
    for (const k of ['--accent', '--accent-solid', '--accent-solid-hover', '--accent-solid-press', '--accent-fill', '--accent-edge']) {
      if (pal) root.setProperty(k, pal[k]); else root.removeProperty(k);
    }
  });
  // Falls back to the trading name — see the note in InvoicePublic. This one
  // is interpolated into the dead-link help message the CUSTOMER sends, so
  // empty it wrote "Hi  — the link for my invoice isn't opening" into a
  // stranger's outbox. Unchanged on the house build.
  const firstName = $derived(ownerFirstName() || BIZ.name || 'us');

  // ─── Single-doc fetch ──────────────────────────────────────────────────
  let shareDoc = $state(null);
  let loading  = $state(kind !== 'bundle' && kind !== 'form' && kind !== 'hub');
  let loadFailed = $state(null);  // null | 'missing' | 'error'

  // Can the components honestly render this doc's money? Any line rows or any
  // stamped figure will do — the components' fallbacks take it from there. A
  // doc with neither has nothing true to show.
  function recognisableShape(d) {
    if (!d || typeof d !== 'object') return false;
    if (Array.isArray(d.items) && d.items.length > 0) return true;
    if (Array.isArray(d.lines) && d.lines.length > 0) return true;
    return [d.grand, d.total, d.subtotal].some((v) => Number(v) > 0);
  }

  async function load() {
    loading = true;
    loadFailed = null;
    try {
      const snap = await getDoc(doc(db, 'publicShares', token));
      if (!snap.exists()) {
        loadFailed = 'missing';
        loading = false;
        return;
      }
      const d = snap.data();
      business = d.business || null;
      if (!recognisableShape(d) || d.retired === true || d.kind === 'retired') {
        console.warn('[share] nothing to show for ' + token.split('_')[0]);
        loadFailed = 'missing';
        loading = false;
        return;
      }
      shareDoc = d;
      loading = false;
    } catch (e) {
      // Network / rules failure. Offer a
      // retry and a human instead.
      console.warn('[share] load failed', e);
      loadFailed = 'error';
      loading = false;
    }
  }
  if (kind !== 'bundle' && kind !== 'form' && kind !== 'hub') load();

  // "They opened it." One quiet ping to shareViewed (functions/view-fns.js),
  // which stamps viewedAt on the quote/invoice and moves a sent quote to its
  // Viewed stage. Never for the office's own "Open live customer link"
  // (preview=1), after a beat so a bounce isn't a read, and fire-and-forget:
  // the customer's page never waits on it or fails because of it.
  const officePreview = /[?&]preview=1(?:&|$)/.test(location.search) || (() => {
    // Someone from a business has signed in on this device (App.svelte):
    // the owner re-opening the link they texted is not the customer.
    try { return localStorage.getItem('cd:staffDevice') === '1'; } catch { return false; }
  })();
  if (!officePreview && (kind === 'quote' || kind === 'invoice' || kind === 'bundle')) {
    setTimeout(() => {
      try {
        fetch(fnUrl('shareViewed'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
          keepalive: true
        }).catch(() => {});
      } catch (_) { /* no fetch: nothing to record */ }
    }, 1500);
  }

  // ─── Field adapters — three writer generations onto one renderer ───────
  // Every money figure below either passes through UNTOUCHED (the components
  // run it through format.js's subtotalBreakdown/invoiceTotals/invoiceDue
  // chain) or is compared, never recomputed here.

  // Invoice docs. Writers observed in production:
  //   • legacy copyInvoiceLink: client* fields, items in desc/price shape,
  //     no subtotal/billTo*/stripeUrl, payStatus only
  //   • 2026 backfill (scripts/mint-invoice-shares.js): + billTo* (often ''),
  //     items may be v2- or legacy-shaped, no lines/subtotal
  //   • v2 mintInvoiceShare: full shape — items carry BOTH spellings, lines
  //     mirror, subtotal/paid/stripeUrl stamped
  // InvoicePublic's own normalizeInvoiceItems handles all three item shapes
  // and falls back to a service+total line, so the adapter only supplies the
  // identity and the billTo-over-client precedence the legacy renderer used.
  const invoiceDoc = $derived.by(() => {
    if (kind !== 'invoice' || !shareDoc) return null;
    return { ...shareDoc, id: shareDoc.num ?? tokenNum };
  });
  const invoiceClient = $derived.by(() => {
    if (kind !== 'invoice' || !shareDoc) return null;
    const d = shareDoc;
    // billTo* wins over client* — same precedence the legacy renderer used
    // (`payload.billToX || payload.clientX`), so no already-sent invoice can
    // change whose name is on it by switching renderers.
    return {
      name:    d.billToName    || d.clientName    || '',
      phone:   d.billToPhone   || d.clientPhone   || '',
      email:   d.billToEmail   || d.clientEmail   || '',
      address: d.billToAddress || d.clientAddress || ''
    };
  });

  // Quote docs. Writers observed in production:
  //   • v2 mintQuoteShare + one-off scripts: lines in {qty, desc, price}
  //     shape, stamped subtotal/hst/grand/deposit ladder, NO items array
  //   • bundle-style docs (and any future richer mint): full v2 items —
  //     passed through untouched so tier/add-on metadata keeps working
  // When only lines exist they normalize through format.normalizeInvoiceItems
  // (desc→description, price→rate, amount computed by THE shared rule).
  const quoteDoc = $derived.by(() => {
    if (kind !== 'quote' || !shareDoc) return null;
    const d = shareDoc;
    const items = Array.isArray(d.items) && d.items.length > 0
      ? d.items
      : (normalizeInvoiceItems({ lines: d.lines }) || []);
    const q = { ...d, id: d.num ?? tokenNum, items };
    // THE STAMPED TOTAL IS THE PRICE SAM QUOTED. When the rows we can
    // reconstruct don't add up to it (a doc minted with empty lines, or
    // pre-discount lines against a net grand), showing the recomputed number
    // would change the customer's price in front of them. totalOverride is
    // QuotePublic's own contract for exactly this: one authoritative figure,
    // parts ladder suppressed rather than shown not adding up. Both sides of
    // the comparison come from format.js helpers — nothing is invented here.
    const stamped = Number(d.grand) || 0;
    if (q.totalOverride == null && stamped > 0) {
      const computed = computeQuoteTotals(q, items, {}).grand;
      if (Math.abs(computed - stamped) >= 0.02) q.totalOverride = stamped;
    }
    return q;
  });
  const quoteClient = $derived.by(() => {
    if (kind !== 'quote' || !shareDoc) return null;
    const d = shareDoc;
    return {
      name:    d.clientName    || '',
      phone:   d.clientPhone   || '',   // scrubbed by newer mints — fine
      email:   d.clientEmail   || '',
      address: d.clientAddress || ''
    };
  });

  // Brand the browser tab for the customer — same rule as BundlePublic (which
  // titles itself): the tab reads the document + company, never the product.
  $effect(() => {
    if (typeof document === 'undefined' || kind === 'bundle' || kind === 'form') return;
    const prev = document.title;
    const num = shareDoc?.num ?? tokenNum;
    const label = kind === 'hub' ? 'Your page' : kind === 'invoice' ? 'Invoice' : 'Quote';
    document.title = label + (num != null && kind !== 'hub' ? ' #' + num : '') + (BIZ.name ? ' — ' + BIZ.name : '');
    return () => { document.title = prev; };
  });

  const docWord = $derived(kind === 'invoice' ? 'invoice' : 'quote');

  // ─── The reference a customer can quote to a human ─────────────────────
  // A dead link is the ONE moment a customer has nothing on screen to act on,
  // and "my link doesn't work" is unanswerable on the other end of the phone.
  // The number is baked into the token itself, so it survives the doc being
  // missing entirely — which is exactly the case that needs it most.
  const docRef = $derived.by(() => {
    const num = shareDoc?.num ?? tokenNum;
    const label = kind === 'invoice' ? 'Invoice' : 'Quote';
    return num != null ? label + ' #' + num : '';
  });
  // Both routes open the CUSTOMER's own app, pre-written. Nothing sends from
  // this page — the human presses send.
  const helpBody = $derived(
    'Hi ' + firstName + " — the link for my " + docWord +
    (docRef ? ' (' + docRef + ')' : '') + " isn't opening. Could you send me a fresh one?"
  );
  const helpSms = $derived(BIZ.sms ? BIZ.sms + '?&body=' + encodeURIComponent(helpBody) : '');
  const helpMail = $derived(BIZ.email
    ? 'mailto:' + BIZ.email +
      '?subject=' + encodeURIComponent((docRef || 'Document') + ' — link not opening') +
      '&body=' + encodeURIComponent(helpBody)
    : '');
  // A render-time throw inside the document components.
  let renderFailed = $state(false);
</script>

{#snippet failure(why)}
  <div class="share-state" role="alert">
    <!-- The business's monogram when the link told us who it is, the same
         square its quotes and invoices carry; otherwise a plain tile. -->
    <span class="state-mark" class:named={!!BIZ.name} aria-hidden="true">{BIZ.name ? initials(BIZ.name) : ''}</span>
    {#if BIZ.name}<p class="state-name">{BIZ.name}</p>{/if}
    {#if why === 'missing'}
      <h2 class="state-title">This {docWord} isn’t available</h2>
      <p class="state-msg">This link is no longer active. {BIZ.name ? 'Get in touch and we’ll send you a fresh one right away.' : 'Ask whoever sent it for a fresh one.'}</p>
    {:else}
      <h2 class="state-title">We couldn’t load your {docWord}</h2>
      <p class="state-msg">Please try again in a moment{BIZ.tel || BIZ.email ? ' — or get in touch and we’ll sort it out on the spot' : ''}.</p>
    {/if}
    {#if docRef}
      <!-- The one fact that makes the phone call short. -->
      <p class="state-ref num">{docRef}</p>
    {/if}
    <div class="state-actions">
      {#if why === 'error'}
        <button class="state-retry" type="button" onclick={() => { renderFailed = false; load(); }}>Try again</button>
      {/if}
      {#if BIZ.tel}<a class="state-cta" href={BIZ.tel}><Icon name="phone" size={14} /> Call {firstName} — {BIZ.phone}</a>{/if}
      {#if helpSms}
        <a class="state-alt" href={helpSms}><Icon name="messages" size={13} /> Text instead — a message is already written</a>
      {/if}
      {#if helpMail}<a class="state-alt" href={helpMail}><Icon name="mail" size={13} /> {BIZ.email}</a>{/if}
    </div>
  </div>
{/snippet}

<!-- One quiet line under every customer page: the business's customers are
     the next businesses. Never on the office's in-app preview (that renders
     the document components directly, not this root), never in print. The
     ref tag lets the platform view count signups it brought. -->
{#snippet madeWith()}
  <p class="made-with">
    <a href="https://crewdocket.com/?ref=made-with-{kind}" target="_blank" rel="noopener">
      <span class="mw-mark" aria-hidden="true"></span><span>Sent with <b>CrewDocket</b><span class="mw-tag">{' — '}the office for crews who work outside</span></span>
    </a>
  </p>
{/snippet}

{#if kind === 'form'}
  <LeadFormPublic {formId} onbusiness={(b) => { business = b || null; }} />
  {@render madeWith()}
{:else if kind === 'hub'}
  <ClientHubPublic {token} onbusiness={(b) => { business = b || null; }} />
  {@render madeWith()}
{:else if kind === 'bundle'}
  <!-- Always render BundlePublic, token or not. A mangled link — one that a
       messaging app truncated, or that a customer re-typed by hand — renders
       its branded "this link isn't available" state with a tap-to-call,
       which is the state that case deserves. -->
  <BundlePublic token={token || ''} onbusiness={(b) => { business = b || null; }} />
  {@render madeWith()}
{:else if loading}
  <!-- A customer who taps a texted link on a slow connection sees a calm
       frame, not a bare sentence on black. -->
  <div class="share-state" aria-busy="true">
    <span class="state-mark loading" aria-hidden="true"></span>
    <p class="state-msg">Loading your {docWord}…</p>
  </div>
{:else if loadFailed || renderFailed}
  {@render failure(loadFailed || 'error')}
{:else if invoiceDoc || quoteDoc}
  <!-- A render-time throw inside the components (a field combination no
       writer ever produced) must not leave a customer staring at a blank
       page: the boundary shows the failure state with a way to a human. -->
  <svelte:boundary onerror={(e) => { console.warn('[share] render failed', e); renderFailed = true; }}>
    <main class="share-wrap">
      {#if invoiceDoc}
        <InvoicePublic invoice={invoiceDoc} client={invoiceClient} sticky={true} />
      {:else}
        <QuotePublic quote={quoteDoc} client={quoteClient} sticky={true} />
      {/if}
      {@render madeWith()}
    </main>
    {#snippet failed()}
      {@render failure('error')}
    {/snippet}
  </svelte:boundary>
{/if}
<Toaster />

<style>
  /* ─── Page frame for the single-doc views ───
     Same outer rhythm as BundlePublic so a customer moving between a bundle
     link and a single-quote link sees one paper identity. The document
     components own everything inside `.doc`, including their print sheets. */
  .share-wrap {
    max-width: 900px;
    margin: 0 auto;
    padding: clamp(20px, 4vw, 48px) clamp(16px, 3vw, 32px) 80px;
  }
  @media print {
    .share-wrap { max-width: none; padding: 0; }
    .made-with { display: none; }
  }
  .made-with { margin: 28px auto 0; text-align: center; font-family: var(--font-sans); font-size: var(--t-label); padding: 0 16px 24px; }
  .made-with a { display: inline-flex; align-items: center; gap: 8px; color: var(--ink-3); text-decoration: none; padding: 6px 10px; border-radius: var(--r-pill); }
  @media (max-width: 520px) { .mw-tag { display: none; } }
  .made-with a:hover { color: var(--ink-1); background: rgba(15, 23, 42, 0.048); }
  .made-with b { font-weight: 600; color: var(--ink-2); }
  .mw-mark { width: 16px; height: 16px; flex-shrink: 0; border-radius: 4px;
    background: url("/crewdocket-mark.svg") center / contain no-repeat; }

  /* ─── Loading / missing / failed ───
     Copies BundlePublic's state vocabulary verbatim: the brand mark and a
     working way to reach a human. A dead link is the moment a customer is
     most likely to give up on paying or accepting. */
  .share-state {
    padding: var(--s-9) var(--s-4);
    text-align: center;
    color: var(--ink-2);
    display: flex;
    flex-direction: column;
    align-items: center;
    font-family: var(--font-sans);
  }
  .state-mark {
    position: relative;
    width: 48px;
    height: 48px;
    border-radius: var(--r-lg);
    background: rgba(15, 23, 42, 0.072);
    box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.096);
    display: grid;
    place-items: center;
    color: #fff;
    font-family: var(--font-display);
    font-weight: 700;
    font-size: 17px;
    letter-spacing: 0.02em;
  }
  .state-mark.named { background: var(--accent-solid); box-shadow: 0 1px 0 rgba(15, 23, 42, 0.264) inset; }
  .state-mark.loading { animation: stateBreathe 1.4s ease-in-out infinite; }
  @keyframes stateBreathe { 50% { opacity: 0.45; } }
  @media (prefers-reduced-motion: reduce) { .state-mark.loading { animation: none; } }
  .state-name {
    margin: var(--s-3) 0 0;
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -.008em;
  }
  .state-title {
    margin: var(--s-4) 0 0;
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -.008em;
    color: var(--ink-0);
  }
  .state-msg { margin: 8px 0 0; font-size: var(--t-sm); color: var(--ink-2); max-width: 42ch; line-height: 1.6; }
  /* The reference, in the document's own mono/tabular voice — this is the
     string the customer reads aloud on the phone. */
  .state-ref {
    margin: var(--s-4) 0 0;
    padding: 6px 12px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .state-actions { display: flex; flex-direction: column; align-items: center; gap: 10px; margin-top: var(--s-5); }
  .state-retry {
    appearance: none;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    min-height: 44px;
    padding: 10px 20px;
    cursor: pointer;
  }
  .state-retry:hover { border-color: var(--line-3); color: var(--ink-0); }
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
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.168) inset;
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
  /* The page's own credit line (madeWith) is the one customers see; the
     document components' in-card credit would repeat it right above. */
  :global(.share-wrap .sent-with), :global(body:has(.made-with) .sent-with) { display: none !important; }
</style>
