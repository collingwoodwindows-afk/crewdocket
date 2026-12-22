<script>
  // "Your request form" — the one place the office gets the link customers
  // use to ask for a quote, and puts it wherever customers look: website,
  // Google Business Profile, Facebook, the side of the truck. Opening this
  // makes the form if the business has none and refreshes what it shows
  // (letterhead, services) — lib/leadForm.js. Every request lands in Leads.

  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';
  import { copyText } from './share.js';
  import { store } from './store.svelte.js';
  import { publishLeadForm, leadFormUrl, formServices, formShowsPrices } from './leadForm.js';
  import { businessName, taxLabel } from './business.js';
  import { saveSettings } from './settings.svelte.js';
  import { livePriceBook } from './catalog.js';
  import { buildFormPricing } from './leadEstimate.js';
  import { isAdminView } from './store.svelte.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';

  let { open = $bindable(false), onimport = null } = $props();

  let busy = $state(false);
  let url = $state('');
  let problem = $state('');
  const services = $derived(open ? formServices() : []);
  const isOwnerRole = $derived(['owner', 'admin'].includes(store.currentUser?.role));

  $effect(() => {
    if (!open) return;
    url = leadFormUrl();
    problem = '';
    busy = true;
    publishLeadForm()
      .then((id) => { url = leadFormUrl(id); })
      .catch((e) => {
        console.warn('[leadForm] publish failed', e);
        problem = url ? '' : (isOwnerRole
          ? 'The form couldn’t be set up just now — try again in a moment.'
          : 'Your request form hasn’t been set up yet — the owner can make it from here.');
      })
      .finally(() => { busy = false; });
  });

  async function copy() {
    if (url) await copyText(url, 'Form link');
  }

  // Instant estimates: the form shows prices from the price book as the
  // customer picks, and the lead arrives priced (lib/leadEstimate.js; the
  // server recomputes every estimate from the published prices).
  const showPrices = $derived(formShowsPrices());
  const pricedCount = $derived(open ? Object.keys(buildFormPricing(livePriceBook()).services).length : 0);
  let pricesBusy = $state(false);
  async function setShowPrices(on) {
    if (pricesBusy) return;
    pricesBusy = true;
    try {
      await saveSettings([{ path: 'leadForm.showPrices', value: on, label: 'Request form · show prices' }], { reason: 'Request form' });
      await publishLeadForm();
      toast.success(on ? 'Your form now shows prices' : 'Prices are off your form');
    } catch (e) {
      toast.error(actionFailed('change that', e));
    } finally { pricesBusy = false; }
  }

  // A business with its own website pastes a button instead of wiring up a
  // form service: plain HTML, inline styles, no script — Wix, Squarespace,
  // WordPress and GoDaddy all take it in an "embed code" or HTML block.
  const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const buttonCode = $derived(url
    ? `<a href="${escAttr(url)}" style="display:inline-block;padding:14px 22px;border-radius:10px;background:#059669;color:#ffffff;font:600 16px/1.2 system-ui,-apple-system,sans-serif;text-decoration:none">Request a quote</a>`
    : '');
  async function copyButton() {
    if (buttonCode) await copyText(buttonCode, 'Website button code');
  }

  // The phone's own share sheet — straight to Facebook, Messages, a group
  // chat — where the device has one. On a touch screen it is the main
  // action; on a desk, Copy is.
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const touch = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
  async function share() {
    if (!url) return;
    try {
      const biz = businessName();
      await navigator.share({ title: biz ? `Request a quote from ${biz}` : 'Request a quote', url });
    } catch (e) {
      if (e?.name !== 'AbortError') await copy();
    }
  }
</script>

<Modal bind:open title="Your request form" size="md">
  <div class="lfp">
    <p class="lfp-lede">
      Customers ask for a quote at this link. Put it on your website, your Google
      Business Profile and your Facebook page — every request lands in Leads.
    </p>

    {#if url}
      <div class="lfp-link">
        <input class="lfp-url" type="url" readonly value={url} aria-label="Request form link" onfocus={(e) => e.currentTarget.select()} />
        {#if canShare}
          <button class="lfp-btn" class:lfp-primary={touch} type="button" onclick={share}><Icon name="share" size={14} /> Share</button>
        {/if}
        <button class="lfp-btn" class:lfp-primary={!(canShare && touch)} type="button" onclick={copy}><Icon name="copy" size={14} /> Copy</button>
        <a class="lfp-btn" href={url} target="_blank" rel="noopener"><Icon name="external" size={14} /> Open</a>
      </div>
    {:else if busy}
      <p class="lfp-quiet" aria-busy="true">Setting up your form…</p>
    {/if}
    {#if problem}<p class="lfp-problem">{problem}</p>{/if}

    {#if url && isAdminView()}
      <div class="lfp-prices">
        <label class="lfp-switch">
          <input type="checkbox" role="switch" checked={showPrices} disabled={pricesBusy || (!showPrices && pricedCount === 0)}
            onchange={(e) => setShowPrices(e.currentTarget.checked)} />
          <span><b>Show prices — instant estimates</b>
            <small>{pricedCount === 0
              ? 'Put prices in your price book first.'
              : `Customers see an estimate from your price book as they pick (before ${taxLabel()}), and the request arrives priced, ready to quote. ${pricedCount} service${pricedCount === 1 ? '' : 's'} have prices; hourly ones show the rate only.`}</small>
          </span>
        </label>
      </div>
    {/if}

    {#if url}
      <details class="lfp-site">
        <summary>Put a button on your own website</summary>
        <p class="lfp-site-line">
          Paste this into an HTML or embed block where you want a “Request a quote” button.
          It replaces a contact-form service — requests come straight here.
        </p>
        <textarea class="lfp-code" readonly rows="3" aria-label="Website button code" onfocus={(e) => e.currentTarget.select()} value={buttonCode}></textarea>
        <button class="lfp-btn" type="button" onclick={copyButton}><Icon name="copy" size={14} /> Copy code</button>
      </details>
    {/if}

    <div class="lfp-offers">
      <span class="lfp-label">It offers</span>
      {#if services.length}
        <p class="lfp-services">{services.join(' · ')}</p>
      {:else}
        <p class="lfp-services lfp-dim">No services yet — customers just describe what they need.</p>
      {/if}
      <a class="lfp-small" href="#/settings?s=set-pricebook" onclick={() => { open = false; }}>Change these in your price book</a>
    </div>

    {#if typeof onimport === 'function'}
      <p class="lfp-foot">
        Coming from another form service?
        <button class="lfp-textbtn" type="button" onclick={() => { open = false; onimport(); }}>Import past enquiries</button>
      </p>
    {/if}
  </div>
</Modal>

<style>
  .lfp { display: flex; flex-direction: column; gap: var(--s-4); }
  .lfp-lede { margin: 0; font-size: var(--t-sm); line-height: 1.6; color: var(--ink-2); }
  .lfp-link { display: flex; gap: 8px; align-items: stretch; flex-wrap: wrap; }
  .lfp-url {
    flex: 1 1 240px; min-width: 0; font: inherit; font-family: var(--font-mono); font-size: var(--t-xs, 12px);
    color: var(--ink-1); background: rgba(15, 23, 42, 0.036); border: 1px solid var(--line-2); border-radius: var(--r-md);
    min-height: 44px; padding: 8px 10px;
  }
  .lfp-btn {
    appearance: none; font: inherit; font-size: var(--t-sm); font-weight: 600; min-height: 44px; padding: 8px 14px;
    display: inline-flex; align-items: center; gap: 6px; border-radius: var(--r-md); cursor: pointer; text-decoration: none;
    color: var(--ink-1); background: rgba(15, 23, 42, 0.048); border: 1px solid var(--line-2);
  }
  .lfp-btn:hover { border-color: var(--line-3); color: var(--ink-0); }
  .lfp-primary { color: #fff; background: var(--accent-solid); border-color: transparent; }
  .lfp-primary:hover { background: var(--accent-solid-hover); color: #fff; }
  .lfp-quiet { margin: 0; color: var(--ink-3); font-size: var(--t-sm); }
  .lfp-problem { margin: 0; color: var(--warn, #f5a524); font-size: var(--t-sm); }
  .lfp-prices { border-top: 1px solid var(--line-1, var(--line-2)); padding-top: var(--s-3); }
  /* The Settings switch (words, then the switch at the row's end) — this
     was the last tick-box among them. Still a real checkbox underneath. */
  .lfp-switch { display: flex; gap: 16px; align-items: flex-start; justify-content: space-between; cursor: pointer; }
  .lfp-switch input {
    order: 2;
    appearance: none;
    -webkit-appearance: none;
    position: relative;
    flex: none;
    width: 40px; height: 23px;
    margin: 0;
    border-radius: var(--r-pill);
    background: var(--bg-3);
    border: 1px solid var(--panel-line);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .lfp-switch input::before {
    content: '';
    position: absolute;
    top: 2px; left: 2px;
    width: 17px; height: 17px;
    border-radius: 50%;
    background: var(--ink-3);
    transition: transform var(--d-norm) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .lfp-switch input:checked { background: var(--accent-solid); border-color: var(--accent-solid); }
  .lfp-switch input:checked::before { transform: translateX(17px); background: #fff; }
  .lfp-switch input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .lfp-switch input:disabled { opacity: 0.5; cursor: not-allowed; }
  @media (prefers-reduced-motion: reduce) { .lfp-switch input, .lfp-switch input::before { transition: none; } }
  .lfp-switch span { display: grid; gap: 3px; }
  .lfp-switch b { font-size: var(--t-sm); color: var(--ink-0); font-weight: 600; }
  .lfp-switch small { font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; }
  .lfp-site { border-top: 1px solid var(--line-1, var(--line-2)); padding-top: var(--s-3); }
  .lfp-site summary { cursor: pointer; font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); min-height: 32px; display: flex; align-items: center; justify-content: space-between; gap: 12px; list-style: none; }
  /* display:flex took the browser's disclosure triangle away — the row
     read as a heading with nothing under it. A chevron says it opens. */
  .lfp-site summary::-webkit-details-marker { display: none; }
  .lfp-site summary::after {
    content: '';
    flex: none;
    width: 8px; height: 8px;
    margin-right: 4px;
    border-right: 1.5px solid var(--ink-3);
    border-bottom: 1.5px solid var(--ink-3);
    transform: rotate(45deg) translateY(-2px);
    transition: transform var(--d-fast) var(--ease-out);
  }
  .lfp-site[open] summary::after { transform: rotate(225deg) translate(-2px, 0); }
  .lfp-site summary:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
  .lfp-site[open] { display: flex; flex-direction: column; gap: var(--s-2); align-items: flex-start; }
  .lfp-site-line { margin: 0; font-size: var(--t-sm); line-height: 1.55; color: var(--ink-2); }
  .lfp-code {
    width: 100%; box-sizing: border-box; resize: none; font-family: var(--font-mono); font-size: var(--t-xs, 12px); line-height: 1.5;
    color: var(--ink-1); background: rgba(15, 23, 42, 0.036); border: 1px solid var(--line-2); border-radius: var(--r-md); padding: 8px 10px;
  }
  .lfp-offers { display: flex; flex-direction: column; gap: 4px; padding-top: var(--s-3); border-top: 1px solid var(--line-1, var(--line-2)); }
  .lfp-label { font-size: var(--t-sm, 13px); font-weight: 600; color: var(--ink-3); }
  .lfp-services { margin: 0; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.5; }
  .lfp-dim { color: var(--ink-3); }
  .lfp-small { font-size: var(--t-xs, 12px); color: var(--ink-3); }
  .lfp-small:hover { color: var(--ink-1); }
  .lfp-foot { margin: 0; font-size: var(--t-xs, 12px); color: var(--ink-3); }
  .lfp-textbtn { appearance: none; background: none; border: 0; padding: 0; font: inherit; color: var(--ink-2); text-decoration: underline; cursor: pointer; }
  .lfp-textbtn:hover { color: var(--ink-0); }
</style>
