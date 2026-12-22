<script>
  // A business's request form — what a customer sees at /?form=<id>, from a
  // link on the business's website, Google profile or Facebook. One screen:
  // what they need, who they are, how to reach them, send. It reads one
  // public document (publicForms/<id>, written by the business's app —
  // lib/leadForm.js) and posts to functions/lead-fns.js, which files a lead
  // and buzzes the office. Nothing here is signed in.

  import { onMount } from 'svelte';
  import { doc, getDoc } from 'firebase/firestore';
  import { db } from './firestore.js';
  import { fnUrl } from './env.js';
  import { letterhead, ownerFirstName, website, websiteUrl } from './business.js';
  import { initials } from './format.js';
  import Icon from './Icon.svelte';
  import { LEAD_TIMINGS } from './leadTiming.js';
  import { computeEstimate, unitKind, unitNoun } from './leadEstimate.js';
  import { taxLabel } from './business.js';

  // onbusiness — PublicApp's hook: it installs the form's letterhead as
  // business.js's reader, so the resolvers below name THIS business.
  let { formId = '', onbusiness = null } = $props();

  const BIZ = $derived(letterhead());
  const firstName = $derived(ownerFirstName() || BIZ.name || 'We');
  const siteHost = $derived(website());
  const siteUrl = $derived(websiteUrl());

  let form = $state(null);
  let loading = $state(true);
  let missing = $state(false);

  let picked = $state([]);
  let name = $state('');
  let phone = $state('');
  let email = $state('');
  let address = $state('');
  let message = $state('');
  let timing = $state('');       // LEAD_TIMINGS key, or '' for no answer
  let website_ = $state('');     // the field no person sees
  let openedAt = 0;
  // A customer's "send a friend" link (?ref=<code>) — passed through; the
  // server looks up who sent them.
  const ref = (() => { try { const r = new URLSearchParams(location.search).get('ref') || ''; return /^[a-z0-9]{8}$/.test(r) ? r : ''; } catch { return ''; } })();
  const friendGift = $derived(ref && form?.referral && Number(form.referral.friendReward) > 0 ? Math.round(Number(form.referral.friendReward)) : 0);

  let sending = $state(false);
  let errorField = $state('');
  let errorMsg = $state('');
  let doneMsg = $state('');

  onMount(() => { openedAt = Date.now(); });

  async function load() {
    loading = true;
    try {
      const snap = await getDoc(doc(db, 'publicForms', formId));
      const d = snap.exists() ? snap.data() : null;
      if (!d || d.active === false) { missing = true; }
      else {
        form = d;
        if (typeof onbusiness === 'function') onbusiness(d.business || null);
      }
    } catch (e) {
      missing = true;
    } finally {
      loading = false;
    }
  }
  if (formId) load(); else { loading = false; missing = true; }

  const services = $derived(Array.isArray(form?.services) ? form.services : []);
  function toggle(s) {
    picked = picked.includes(s) ? picked.filter((x) => x !== s) : [...picked, s];
  }

  // ── Instant estimate (when the business shows prices) ─────────────────
  // Each picked service with prices gets its options and, for a counted unit,
  // a "how many". The arithmetic is lib/leadEstimate.js; the server redoes it
  // from the published prices, so nothing here can talk a price down.
  const pricing = $derived(form?.showPrices === true && form?.pricing && typeof form.pricing === 'object' ? form.pricing : null);
  const priceRows = (s) => (pricing && Array.isArray(pricing.services?.[s]) ? pricing.services[s] : []);
  let estKey = $state({});   // service → chosen price row key
  let estQty = $state({});   // service → typed quantity
  const keyFor = (s) => estKey[s] || priceRows(s)[0]?.key || '';
  const picks = $derived(picked.filter((s) => priceRows(s).length).map((s) => ({ service: s, key: keyFor(s), qty: Number(String(estQty[s] || '').replace(/[^\d.]/g, '')) })));
  const estimate = $derived(pricing ? computeEstimate(pricing, picks) : null);
  const lineFor = (s) => estimate?.lines.find((l) => l.service === s) || null;
  const rateFor = (s) => estimate?.rateOnly.find((l) => l.service === s) || null;
  const money = (n) => '$' + Number(n || 0).toLocaleString('en-CA', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
  const cap1 = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  // ── The business's page: what the link shows above the form ──────────
  // Owner-written about line and service area, the services with a "from"
  // price when the business shows prices, and its reviews — the one link a
  // small crew can put on Google, Facebook and the truck as its website.
  const bizRaw = $derived(form?.business && typeof form.business === 'object' ? form.business : {});
  const about = $derived(String(bizRaw.about || '').trim());
  const area = $derived(String(bizRaw.serviceArea || [bizRaw.city, bizRaw.region].filter(Boolean).join(', ') || '').trim());
  // "Residential window cleaning · Riverbend, ON" and then "Serving
  // Riverbend, Ontario" said the town twice. A written service area always
  // shows; the one derived from the address only when the tagline lacks it.
  const areaLine = $derived(bizRaw.serviceArea ? area
    : (bizRaw.city && String(BIZ.tag || '').toLowerCase().includes(String(bizRaw.city).toLowerCase()) ? '' : area));
  const reviewHref = $derived(/^https?:\/\//i.test(String(bizRaw.reviewUrl || '')) ? bizRaw.reviewUrl : '');
  const fromPrices = $derived(pricing ? services.map((s) => {
    const rows = priceRows(s);
    if (!rows.length) return { s, tag: '' };
    const low = rows.reduce((m, r) => (Number(r.rate) < Number(m.rate) ? r : m), rows[0]);
    return { s, tag: (rows.length > 1 ? 'from ' : '') + priceTag(low) };
  }) : services.map((s) => ({ s, tag: '' })));
  const smsHref = $derived(BIZ.smsNum ? `sms:${BIZ.smsNum}` : '');
  function toForm() {
    document.getElementById('lf-ask')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const variantName = (r) => cap1(r.variant || (unitKind(r.unit) === 'fixed' ? 'Standard' : r.unit));
  const priceTag = (r) => unitKind(r.unit) === 'fixed' ? money(r.rate) : `${money(r.rate)} ${String(r.unit || '').replace(/^per\s+/i, '/ ')}`;

  $effect(() => {
    if (typeof document === 'undefined') return;
    const prev = document.title;
    document.title = 'Ask for a quote' + (BIZ.name ? ' — ' + BIZ.name : '');
    return () => { document.title = prev; };
  });

  async function send(e) {
    e?.preventDefault?.();
    if (sending) return;
    errorField = ''; errorMsg = '';
    if (name.trim().length < 2) { errorField = 'name'; errorMsg = 'Please add your name.'; return; }
    if (!phone.trim() && !email.trim()) { errorField = 'phone'; errorMsg = 'Please add a phone number or an email so we can reach you.'; return; }
    sending = true;
    try {
      const res = await fetch(fnUrl('leadSubmit'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          form: formId, name, phone, email, address, message,
          services: picked, timing, website: website_, elapsedMs: openedAt ? Date.now() - openedAt : null,
          ...(ref ? { ref } : {}),
          ...(estimate && estimate.lines.length ? { estimate: picks } : {})
        })
      });
      let out = null;
      try { out = await res.json(); } catch { /* not json */ }
      // Who replies, by name — the form above promised "Dana will get back to
      // you"; the thanks said the business would.
      if (out && out.ok) {
        const first = String(name || '').trim().split(/\s+/)[0];
        const who = ownerFirstName() || BIZ.name;
        doneMsg = who ? `Thanks${first ? ', ' + first : ''}! ${who} will be in touch.` : (out.message || 'Thanks — we will be in touch.');
        return;
      }
      errorField = out?.field || '';
      errorMsg = out?.message || 'That didn’t go through. Please try again.';
    } catch {
      errorMsg = (typeof navigator !== 'undefined' && navigator.onLine === false)
        ? 'You look to be offline — nothing was sent. Reconnect and try again.'
        : 'That didn’t go through. Please try again in a moment.';
    } finally {
      sending = false;
    }
  }
</script>

<main class="lf-wrap">
  {#if loading}
    <p class="lf-quiet" aria-busy="true">Loading…</p>
  {:else if missing}
    <section class="lf-card lf-state" role="alert">
      <h1 class="lf-title">This form isn’t taking requests</h1>
      <p class="lf-lead">The link may be out of date. Please get in touch with the business directly.</p>
    </section>
  {:else}
    <section class="lf-card">
      <!-- The business's monogram beside its name — the same mark its quotes
           and invoices carry, so the form a customer fills in and the quote
           that answers it look like they came from the same place. -->
      <header class="lf-head">
        {#if BIZ.name}<span class="lf-mark" aria-hidden="true">{initials(BIZ.name)}</span>{/if}
        <div class="lf-who">
          {#if BIZ.name}<p class="lf-biz">{BIZ.name}</p>{/if}
          {#if BIZ.phone || siteHost}
            <p class="lf-contact">
              {#if BIZ.phone}{#if BIZ.tel}<a href={BIZ.tel}>{BIZ.phone}</a>{:else}{BIZ.phone}{/if}{/if}
              {#if BIZ.phone && siteHost}<span aria-hidden="true">{' · '}</span>{/if}
              {#if siteHost}<a href={siteUrl} target="_blank" rel="noopener">{siteHost}</a>{/if}
            </p>
          {/if}
        </div>
      </header>

      {#if doneMsg}
        <div class="lf-done" role="status">
          <span class="lf-done-mark" aria-hidden="true"><Icon name="check" size={18} /></span>
          <h1 class="lf-title">Request sent</h1>
          <p class="lf-lead">{doneMsg}</p>
          <!-- What they sent, back to them: the one thing a person wonders the
               second after tapping Send is whether it went through right. -->
          {#if picked.length || address.trim() || timing || phone.trim() || email.trim()}
            <dl class="lf-recap">
              {#if picked.length}<div><dt>You asked about</dt><dd>{picked.join(' · ')}</dd></div>{/if}
              {#if timing}<div><dt>When</dt><dd>{LEAD_TIMINGS.find((t) => t.key === timing)?.label}</dd></div>{/if}
              {#if address.trim()}<div><dt>Where</dt><dd>{address.trim()}</dd></div>{/if}
              <!-- The number or address they typed, so a slip shows now. -->
              {#if phone.trim() || email.trim()}<div><dt>We’ll reach you at</dt><dd>{phone.trim() || email.trim()}</dd></div>{/if}
            </dl>
          {/if}
          {#if BIZ.tel}<a class="lf-call" href={BIZ.tel}><Icon name="phone" size={14} /> In a hurry? Call {firstName} — {BIZ.phone}</a>{/if}
        </div>
      {:else}
        {#if friendGift}
          <p class="lf-friend"><Icon name="star" size={14} /><span>A friend sent you — <b>${friendGift} off your first visit</b>. It's on your request automatically.</span></p>
        {/if}
        {#if BIZ.tag || about || area || reviewHref || (pricing && services.length)}
          <section class="lf-site" aria-label="About {BIZ.name || 'us'}">
            {#if BIZ.tag}<p class="lf-site-tag">{BIZ.tag}</p>{/if}
            {#if areaLine}<p class="lf-site-area"><Icon name="map-pin" size={13} /> Serving {areaLine}</p>{/if}
            {#if about}<p class="lf-site-about">{about}</p>{/if}
            <!-- A PRICE list earns its place up here. Without prices it was the
                 same eleven names as the chips in the form right below it —
                 every service twice on a phone. -->
            {#if services.length && pricing}
              <ul class="lf-site-svcs" aria-label="Services">
                {#each fromPrices as p (p.s)}
                  <!-- On a priced page a service with no price said nothing at
                       all — a blank where every other row had a figure read
                       as missing. It is priced by the job; say so. -->
                  <li><span>{p.s}</span>{#if p.tag}<b>{p.tag}</b>{:else if pricing}<i class="lf-site-quoted">by quote</i>{/if}</li>
                {/each}
              </ul>
              {#if pricing}<p class="lf-site-fine">Prices before {taxLabel() || 'tax'}. Pick what you need below for an instant estimate.</p>{/if}
            {/if}
            <div class="lf-site-acts">
              <!-- Only when something stands between it and the form: with
                   nothing above but the area, it scrolled to the heading
                   directly beneath it, which says the same words. -->
              {#if about || (pricing && services.length)}
                <button type="button" class="lf-site-btn primary" onclick={toForm}>{pricing ? 'Get an instant estimate' : 'Ask for a quote'}</button>
              {/if}
              {#if BIZ.tel}<a class="lf-site-btn" href={BIZ.tel}><Icon name="phone" size={14} /> Call</a>{/if}
              {#if smsHref}<a class="lf-site-btn" href={smsHref}><Icon name="messages" size={14} /> Text</a>{/if}
              {#if reviewHref}<a class="lf-site-btn" href={reviewHref} target="_blank" rel="noopener"><Icon name="star" size={14} /> Reviews</a>{/if}
            </div>
          </section>
        {/if}
        <h1 class="lf-title" id="lf-ask">Ask for a quote</h1>
        <!-- No promised response time: "usually gets back to you the same day"
             was a claim made on the business's behalf that nobody made. -->
        <p class="lf-lead">Tell us what you need and {ownerFirstName() || 'we'} will get back to you. Nothing is booked until you agree on a price.</p>

        <form class="lf-form" onsubmit={send} novalidate>
          {#if services.length}
            <fieldset class="lf-set">
              <legend class="lf-label">What do you need?</legend>
              <div class="lf-chips">
                {#each services as s (s)}
                  <button type="button" class="lf-chip" class:on={picked.includes(s)} aria-pressed={picked.includes(s)} onclick={() => toggle(s)}>
                    {#if picked.includes(s)}<Icon name="check" size={13} />{/if}{s}
                  </button>
                {/each}
              </div>
            </fieldset>
          {/if}

          {#if pricing && picked.some((s) => priceRows(s).length)}
            <section class="lf-est" aria-label="Your estimate">
              {#each picked.filter((s) => priceRows(s).length) as s (s)}
                {@const rows = priceRows(s)}
                {@const row = rows.find((r) => r.key === keyFor(s)) || rows[0]}
                {@const line = lineFor(s)}
                <div class="lf-est-svc">
                  <div class="lf-est-top">
                    <b>{s}</b>
                    <span class="lf-est-amt">{line ? money(line.amount) : rateFor(s) ? priceTag(row) : unitKind(row.unit) === 'count' ? '—' : ''}</span>
                  </div>
                  {#if rows.length > 1}
                    <div class="lf-est-opts" role="radiogroup" aria-label="{s} options">
                      {#each rows as r (r.key)}
                        <button type="button" class="lf-est-opt" class:on={keyFor(s) === r.key} role="radio" aria-checked={keyFor(s) === r.key}
                          onclick={() => (estKey = { ...estKey, [s]: r.key })}>
                          {variantName(r)} <small>{priceTag(r)}</small>
                        </button>
                      {/each}
                    </div>
                  {:else if unitKind(row.unit) !== 'rate'}
                    <p class="lf-est-unit">{row.variant ? cap1(row.variant) + ' · ' : ''}{priceTag(row)}</p>
                  {/if}
                  {#if unitKind(row.unit) === 'count'}
                    <label class="lf-est-qty">
                      <span>How many {unitNoun(row.unit)}?</span>
                      <input class="lf-in lf-est-in" type="text" inputmode="decimal" autocomplete="off" maxlength="7"
                        value={estQty[s] || ''} oninput={(e) => (estQty = { ...estQty, [s]: e.currentTarget.value })} placeholder="e.g. 12" />
                    </label>
                  {:else if unitKind(row.unit) === 'rate'}
                    <p class="lf-est-note">Charged by the {String(row.unit).replace(/^per\s+/i, '')} — the total depends on the job.</p>
                  {/if}
                </div>
              {/each}
              {#if estimate && estimate.lines.length}
                <div class="lf-est-total" role="status">
                  <span>Estimate</span>
                  <b>{money(estimate.total)}</b>
                  <small>before {taxLabel() || 'tax'}{estimate.minimumApplied ? ` · minimum visit ${money(estimate.minimum)}` : ''}</small>
                </div>
              {/if}
              <p class="lf-est-fine">An estimate from {BIZ.name ? BIZ.name + '’s' : 'the'} price list. {firstName} confirms the final price before anything is booked.</p>
            </section>
          {/if}

          <fieldset class="lf-set">
            <legend class="lf-label">When would you like it done? <span class="lf-opt">optional</span></legend>
            <div class="lf-chips" role="radiogroup">
              {#each LEAD_TIMINGS as t (t.key)}
                <button type="button" class="lf-chip" role="radio" class:on={timing === t.key} aria-checked={timing === t.key}
                  onclick={() => (timing = timing === t.key ? '' : t.key)}>
                  {#if timing === t.key}<Icon name="check" size={13} />{/if}{t.label}
                </button>
              {/each}
            </div>
          </fieldset>

          <label class="lf-field" for="lf-name">
            <span class="lf-label">Your name</span>
            <input id="lf-name" type="text" class="lf-in" class:bad={errorField === 'name'} aria-invalid={errorField === 'name'} bind:value={name} autocomplete="name" maxlength="80" required />
          </label>
          <div class="lf-row">
            <label class="lf-field" for="lf-phone">
              <!-- Either one reaches them; the labels said nothing, so both
                   looked required. -->
              <span class="lf-label">Phone <span class="lf-opt">or email</span></span>
              <input id="lf-phone" class="lf-in" class:bad={errorField === 'phone'} aria-invalid={errorField === 'phone'} bind:value={phone} type="tel" inputmode="tel" autocomplete="tel" maxlength="30" />
            </label>
            <label class="lf-field" for="lf-email">
              <span class="lf-label">Email <span class="lf-opt">or phone</span></span>
              <input id="lf-email" class="lf-in" class:bad={errorField === 'email'} aria-invalid={errorField === 'email'} bind:value={email} type="email" autocomplete="email" maxlength="120" />
            </label>
          </div>
          <label class="lf-field" for="lf-address">
            <span class="lf-label">Address of the work <span class="lf-opt">optional</span></span>
            <input id="lf-address" type="text" class="lf-in" bind:value={address} autocomplete="street-address" maxlength="200" />
          </label>
          <label class="lf-field" for="lf-message">
            <span class="lf-label">Anything we should know? <span class="lf-opt">optional</span></span>
            <textarea id="lf-message" class="lf-in lf-area" bind:value={message} rows="3" maxlength="1000" placeholder="Size of the house, the gate code, anything tricky…"></textarea>
          </label>
          <!-- A field no person sees or tabs to. A bot fills it in. -->
          <div class="lf-hp" aria-hidden="true">
            <label>Website <input type="text" tabindex="-1" autocomplete="off" bind:value={website_} /></label>
          </div>

          {#if errorMsg}<p class="lf-err" role="alert">{errorMsg}</p>{/if}
          <button class="lf-send" type="submit" disabled={sending}>
            <Icon name="send" size={15} /> {sending ? 'Sending…' : 'Send request'}
          </button>
          <p class="lf-fine">Your details go only to {BIZ.name || 'this business'}, to answer your request.</p>
        </form>
      {/if}
    </section>
  {/if}
</main>

<style>
  .lf-wrap { max-width: 560px; margin: 0 auto; padding: clamp(20px, 5vw, 48px) 16px 64px; font-family: var(--font-sans); color: var(--ink-1); }
  .lf-quiet { text-align: center; color: var(--ink-3); padding: var(--s-9) 0; }
  .lf-card { background: var(--bg-1, rgba(15, 23, 42, 0.024)); border: 1px solid var(--line-2); border-radius: var(--r-lg, 14px); padding: clamp(20px, 4vw, 32px); }
  .lf-state { text-align: center; }
  .lf-head { display: flex; align-items: center; gap: var(--s-3); margin-bottom: var(--s-5); padding-bottom: var(--s-4); border-bottom: 1px solid var(--line-1, var(--line-2)); }
  .lf-who { min-width: 0; }
  /* The quote's monogram (QuotePublic .doc-mark), a size down for a form. */
  .lf-mark {
    width: 44px; height: 44px; flex-shrink: 0;
    border-radius: var(--r-lg);
    background: var(--accent-solid);
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.264) inset;
    display: grid; place-items: center;
    color: #fff; font-family: var(--font-display); font-weight: 700; font-size: 16px; letter-spacing: 0.02em;
  }
  .lf-biz { margin: 0; font-family: var(--font-display); font-size: var(--t-lg); font-weight: 600; color: var(--ink-0); letter-spacing: -.008em; }
  .lf-contact { margin: 4px 0 0; font-size: var(--t-sm); color: var(--ink-3); }
  .lf-contact a { color: inherit; text-decoration: none; }
  .lf-contact a:hover { color: var(--ink-1); }
  .lf-title { margin: 0; font-family: var(--font-display); font-size: var(--t-xl, 22px); font-weight: 600; color: var(--ink-0); letter-spacing: -.008em; }
  .lf-lead { margin: 8px 0 0; font-size: var(--t-sm); line-height: 1.6; color: var(--ink-2); }
  .lf-form { display: flex; flex-direction: column; gap: var(--s-4); margin-top: var(--s-5); }
  .lf-friend { margin: 0 0 16px; padding: 12px 14px; border-radius: var(--r-lg); border: 1px solid var(--line-2); background: rgba(15, 23, 42, 0.036); font-size: var(--t-sm); color: var(--ink-1); display: flex; gap: 8px; align-items: baseline; }
  .lf-friend b { color: var(--ink-0); }
  .lf-site { display: grid; gap: 12px; padding: 4px 0 20px; margin-bottom: 18px; border-bottom: 1px solid var(--line); }
  .lf-site-tag { margin: 0; font-size: var(--t-md, 17px); font-weight: 600; color: var(--ink-0); line-height: 1.35; }
  .lf-site-area { margin: 0; display: flex; align-items: center; gap: 6px; font-size: var(--t-sm); color: var(--ink-2); }
  .lf-site-about { margin: 0; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.6; }
  .lf-site-svcs { list-style: none; margin: 4px 0 0; padding: 0; border: 1px solid var(--line); border-radius: var(--r-lg); overflow: hidden; }
  .lf-site-svcs li { display: flex; justify-content: space-between; gap: 12px; padding: 10px 14px; font-size: var(--t-sm); color: var(--ink-1); }
  .lf-site-svcs li + li { border-top: 1px solid var(--line); }
  .lf-site-svcs b { font-weight: 600; color: var(--ink-0); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .lf-site-quoted { font-style: normal; color: var(--ink-3); white-space: nowrap; font-size: var(--t-xs); align-self: center; }
  .lf-site-fine { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .lf-site-acts { display: flex; flex-wrap: wrap; gap: 8px; }
  .lf-site-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: 0 16px; border-radius: var(--r-lg);
    border: 1px solid var(--line-2); background: rgba(15, 23, 42, 0.048); color: var(--ink-0); font: inherit; font-size: var(--t-sm); font-weight: 600; text-decoration: none; cursor: pointer;
  }
  .lf-site-btn.primary { background: var(--accent-solid); border-color: transparent; color: #fff; flex: 1 1 100%; }
  .lf-set { border: 0; margin: 0; padding: 0; }
  .lf-est { display: grid; gap: 12px; padding: 14px; border: 1px solid var(--line-2); border-radius: var(--r-lg); background: rgba(15, 23, 42, 0.024); }
  .lf-est-svc { display: grid; gap: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
  .lf-est-top { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; }
  .lf-est-top b { font-size: var(--t-sm); color: var(--ink-0); }
  .lf-est-amt { font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .lf-est-opts { display: flex; flex-wrap: wrap; gap: 6px; }
  .lf-est-opt { appearance: none; font: inherit; font-size: var(--t-sm); font-weight: 600; min-height: 40px; padding: 0 12px; border-radius: var(--r-pill);
    border: 1px solid var(--line-2); background: transparent; color: var(--ink-1); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
  .lf-est-opt small { font-weight: 500; color: var(--ink-3); }
  .lf-est-opt.on { border-color: var(--accent-edge, var(--accent-solid)); background: color-mix(in srgb, var(--accent-solid) 14%, transparent); color: var(--ink-0); }
  .lf-est-unit, .lf-est-note { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .lf-est-qty { display: flex; align-items: center; gap: 10px; font-size: var(--t-sm); color: var(--ink-2); }
  .lf-est-in { max-width: 120px; font-size: 16px; }
  .lf-est-total { display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; align-items: baseline; }
  .lf-est-total span { font-size: var(--t-sm); color: var(--ink-2); font-weight: 600; }
  .lf-est-total b { font-size: 24px; font-weight: 700; color: var(--ink-0); letter-spacing: -.008em; font-variant-numeric: tabular-nums; }
  .lf-est-total small { grid-column: 1 / -1; text-align: right; font-size: var(--t-xs); color: var(--ink-3); }
  .lf-est-fine { margin: 0; font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; }
  .lf-label { display: block; font-size: var(--t-xs, 12px); font-weight: 600; color: var(--ink-2); margin-bottom: 6px; letter-spacing: 0.01em; }
  .lf-opt { font-weight: 400; color: var(--ink-3); margin-left: 4px; }
  .lf-chips { display: flex; flex-wrap: wrap; gap: 8px; }
  .lf-chip {
    appearance: none; font: inherit; font-size: var(--t-sm); min-height: 40px; padding: 8px 14px;
    display: inline-flex; align-items: center; gap: 6px;
    color: var(--ink-1); background: rgba(15, 23, 42, 0.036); border: 1px solid var(--line-2); border-radius: var(--r-pill); cursor: pointer;
  }
  .lf-chip:hover { border-color: var(--line-3); }
  .lf-chip.on { color: var(--ink-0); border-color: var(--accent-solid); background: color-mix(in srgb, var(--accent-solid) 16%, transparent); }
  .lf-field { display: flex; flex-direction: column; min-width: 0; }
  .lf-row { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); }
  @media (max-width: 520px) { .lf-row { grid-template-columns: minmax(0, 1fr); } }
  .lf-in {
    font: inherit; font-size: 16px; color: var(--ink-0); background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--line-2); border-radius: var(--r-md); min-height: 46px; padding: 10px 12px; width: 100%; box-sizing: border-box;
  }
  .lf-in:focus { outline: none; border-color: var(--accent-solid); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-solid) 25%, transparent); }
  .lf-in.bad { border-color: var(--bad, #e5484d); }
  .lf-area { min-height: 92px; resize: vertical; line-height: 1.5; }
  .lf-hp { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
  .lf-err { margin: 0; font-size: var(--t-sm); color: var(--bad, #e5484d); }
  .lf-send {
    appearance: none; font: inherit; font-size: var(--t-md, 15px); font-weight: 600; min-height: 50px; border: 0; border-radius: var(--r-md);
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    color: #fff; background: var(--accent-solid); cursor: pointer; box-shadow: 0 1px 0 rgba(15, 23, 42, 0.168) inset;
  }
  .lf-send:hover:not(:disabled) { background: var(--accent-solid-hover); }
  .lf-send:disabled { opacity: 0.6; cursor: default; }
  .lf-fine { margin: 0; font-size: var(--t-xs, 12px); color: var(--ink-3); text-align: center; }
  .lf-done { text-align: center; display: flex; flex-direction: column; align-items: center; gap: 4px; padding: var(--s-4) 0; }
  .lf-done-mark { width: 44px; height: 44px; border-radius: var(--r-pill); display: inline-flex; align-items: center; justify-content: center; color: #fff; background: var(--good, #30a46c); margin-bottom: var(--s-3); }
  .lf-recap { margin: var(--s-5) 0 0; padding: var(--s-4) 0 0; border-top: 1px solid var(--line); width: 100%; display: grid; gap: 10px; text-align: left; }
  .lf-recap div { display: grid; gap: 2px; }
  .lf-recap dt { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }
  .lf-recap dd { margin: 0; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.5; overflow-wrap: anywhere; }
  .lf-call { margin-top: var(--s-4); display: inline-flex; align-items: center; gap: 8px; color: var(--ink-1); font-size: var(--t-sm); text-decoration: none; border: 1px solid var(--line-2); border-radius: var(--r-md); padding: 10px 16px; min-height: 44px; }
  .lf-call:hover { border-color: var(--line-3); color: var(--ink-0); }
</style>
