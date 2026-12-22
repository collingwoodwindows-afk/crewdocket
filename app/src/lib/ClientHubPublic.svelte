<script>
  import SentWith from './SentWith.svelte';
  // The customer page — `/s/hub_<clientId>_<suffix>`. One link per customer
  // that always shows what's coming up, what they owe, the quotes waiting on
  // them and what was done lately, with the business one tap away.
  //
  // The server writes the doc (functions/hub-fns.js, from lib/hub.js) and
  // rebuilds it on every change to the customer's jobs, invoices and quotes,
  // so this page only reads one document. Every bill and quote links to the
  // page the business already sent; this one never shows a total those pages
  // would disagree with.
  import { doc, getDoc } from 'firebase/firestore';
  import { db } from './firestore.js';
  import { moneyCents as money, relativeDay, dayInSentence, fmtTime, initials } from './format.js';
  import { letterhead, ownerFirstName, website, websiteUrl } from './business.js';
  import { fnUrl } from './env.js';
  import JobPhotosPublic from './JobPhotosPublic.svelte';
  import Icon from './Icon.svelte';

  let { token = '', onbusiness = null } = $props();
  let hub = $state(null);
  let loading = $state(true);
  let failed = $state('');   // '' | 'missing' | 'network'

  const BIZ = $derived(letterhead());
  const bizFirst = $derived(ownerFirstName() || BIZ.name || 'us');
  const siteHost = $derived(website());
  const siteUrl = $derived(websiteUrl());

  async function load() {
    loading = true; failed = '';
    if (!token) { failed = 'missing'; loading = false; return; }
    try {
      const snap = await getDoc(doc(db, 'publicShares', token));
      const d = snap.exists() ? snap.data() : null;
      if (!d || d.kind !== 'hub' || d.retired === true) { failed = 'missing'; return; }
      hub = d;
      if (typeof onbusiness === 'function') onbusiness(d.business || null);
    } catch (e) {
      console.warn('[hub] load failed', e);
      failed = 'network';
    } finally { loading = false; }
  }
  load();

  const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  // The doc is a snapshot from the last change to this client's records. A
  // visit whose day has gone by since then is not "coming up", whatever the
  // snapshot says — Oct 16's visit was still offering "Change day" on the 20th.
  const today = $derived.by(() => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: hub?.business?.timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch { return ''; }
  });
  const upcoming = $derived(list(hub?.upcoming).filter((u) => !/^\d{4}-\d{2}-\d{2}$/.test(today) || String(u.date || '') >= today));
  const due = $derived(list(hub?.due));
  const paid = $derived(list(hub?.paid));
  const quotes = $derived(list(hub?.quotes));
  const done = $derived(list(hub?.done));
  const totalDue = $derived(Number(hub?.totalDue) || due.reduce((s, d) => s + (Number(d.amount) || 0), 0));
  const who = $derived(String(hub?.firstName || '').trim());
  const formHref = $derived(/^[a-z0-9]{12,40}$/.test(String(hub?.formId || '')) ? '/r/' + hub.formId : '');
  const reviewHref = $derived(/^https?:\/\//i.test(String(hub?.business?.reviewUrl || '')) ? hub.business.reviewUrl : '');
  const link = (t) => (typeof t === 'string' && t ? '/s/' + encodeURIComponent(t) : '');

  // A text to the business, already written — the visit it's about named.
  function smsTo(body) {
    if (!BIZ.smsNum) return '';
    return `sms:${BIZ.smsNum}?&body=${encodeURIComponent(body)}`;
  }
  const hello = $derived(`Hi ${bizFirst}, it's ${who || 'me'}`);
  const aboutVisit = (u) => smsTo(`${hello} — about my ${u.service || 'visit'} ${((d) => /^(today|tomorrow)$/.test(d) ? d : 'on ' + d)(dayInSentence(u.date))}: `);
  const generalSms = $derived(smsTo(`${hello} — `));
  const mailHref = $derived(BIZ.email ? `mailto:${BIZ.email}?subject=${encodeURIComponent(who ? 'From ' + who : 'A question')}` : '');
  const dateLine = (iso) => { const r = relativeDay(iso); return r || iso; };

  // ── Asking from the page (functions/hub-ask-fns.js) ──────────────────────
  // Another day for a visit, or the same again — both requests the business
  // answers; nothing here changes the schedule by itself.
  let picking = $state('');          // the visit id whose days are open
  let days = $state(/** @type {string[] | null} */ (null));
  let pick = $state('');
  let asking = $state('');
  let askErr = $state('');
  let asked = $state(/** @type {Record<string, string>} */ ({}));   // visit id → day asked (this visit to the page)
  let again = $state(/** @type {Record<string, boolean>} */ ({})); // service → asked
  async function post(body) {
    const r = await fetch(fnUrl('hubAsk'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, ...body }) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) throw new Error((j && j.message) || 'Something went wrong — try again, or text us instead.');
    return j;
  }
  async function openDays(u) {
    askErr = ''; pick = '';
    if (picking === u.id) { picking = ''; return; }
    picking = u.id;
    if (days) return;
    try { days = ((await post({ kind: 'days' })).days || []).map((d) => d.date).filter((d) => d !== u.date); }
    catch (e) { askErr = e.message; days = []; }
  }
  async function askMove(u) {
    if (!pick || asking) return;
    asking = u.id; askErr = '';
    try { await post({ kind: 'move', job: u.id, date: pick }); asked = { ...asked, [u.id]: pick }; picking = ''; }
    catch (e) { askErr = e.message; }
    finally { asking = ''; }
  }
  async function askAgain(service) {
    if (asking) return;
    asking = 'again:' + service; askErr = '';
    try { await post({ kind: 'again', service }); again = { ...again, [service]: true }; }
    catch (e) { askErr = e.message; }
    finally { asking = ''; }
  }
  // ── Photos from a finished visit (opened on request) ───────────────────────
  let shown = $state(/** @type {Record<string, 'open'|'none'>} */ ({}));
  const togglePhotos = (id) => { shown = { ...shown, [id]: shown[id] === 'open' ? undefined : 'open' }; };

  // ── Send a friend (the referral program) ─────────────────────────────────
  const refer = $derived(hub?.referral && /^\/r\/[a-z0-9]{12,40}\?ref=[a-z0-9]{8}$/.test(String(hub.referral.link || '')) ? hub.referral : null);
  let referCopied = $state(false);
  async function sendFriend() {
    if (!refer) return;
    const url = location.origin + refer.link;
    const text = `I use ${BIZ.name || 'these folks'} — here's their link if you need the same:`;
    try {
      if (navigator.share) { await navigator.share({ title: BIZ.name || 'Request a quote', text, url }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); referCopied = true; setTimeout(() => (referCopied = false), 4000); } catch { /* shown below as text */ }
  }
  const short = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
  // One "Book again" per service, newest first.
  const againServices = $derived([...new Set(done.map((d) => String(d.service || '').trim()).filter(Boolean))].slice(0, 3));
</script>

<div class="hub">
  {#if loading}
    <div class="hub-state" aria-busy="true">
      <span class="mark" aria-hidden="true">{BIZ.name ? initials(BIZ.name) : ''}</span>
      <p class="state-msg">Loading your page…</p>
    </div>
  {:else if failed}
    <div class="hub-state" role="alert">
      <span class="mark" aria-hidden="true">{BIZ.name ? initials(BIZ.name) : ''}</span>
      <h1 class="state-title">{failed === 'network' ? 'We couldn’t load your page' : 'This link isn’t active'}</h1>
      <p class="state-msg">
        {failed === 'network'
          ? 'Check your connection and try again.'
          : 'It may have been replaced with a new one. Ask the business that sent it for a fresh link.'}
      </p>
      {#if failed === 'network'}<button class="btn" type="button" onclick={load}>Try again</button>{/if}
    </div>
  {:else if hub}
    <header class="brand">
      <span class="mark" aria-hidden="true">{BIZ.name ? initials(BIZ.name) : ''}</span>
      <div class="brand-co">
        <p class="brand-name">{BIZ.name}</p>
        {#if BIZ.tag}<p class="brand-tag">{BIZ.tag}</p>{/if}
      </div>
    </header>

    <section class="hero">
      <h1>{who ? `Hi ${who}` : 'Hello'}</h1>
      <p class="lede">Your visits, bills and quotes with {BIZ.name || 'us'}, in one place. This page keeps itself up to date — keep the link.</p>
      {#if totalDue > 0}
        <p class="due-line"><span class="due-amt num">{money(totalDue)}</span> to pay · {due.length} {due.length === 1 ? 'bill' : 'bills'}</p>
      {/if}
    </section>

    {#if due.length}
      <section class="block" aria-labelledby="h-due">
        <h2 id="h-due">To pay</h2>
        <ul class="rows">
          {#each due as d (d.num)}
            <li>
              <a class="row" href={link(d.token)}>
                <span class="row-main">
                  <b>Invoice #{d.num}</b>
                  <small>{dateLine(d.date)}{d.partial ? ' · part paid' : ''}</small>
                </span>
                <span class="row-amt num">{money(d.amount)}</span>
                <span class="row-go">View &amp; pay <Icon name="arrow-right" size={13} /></span>
              </a>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#if quotes.length}
      <section class="block" aria-labelledby="h-q">
        <h2 id="h-q">Quotes for you</h2>
        <ul class="rows">
          {#each quotes as q (q.num)}
            <li>
              <a class="row" href={link(q.token)}>
                <span class="row-main">
                  <b>{q.service || 'Quote'} <span class="dim">#{q.num}</span></b>
                  <small>
                    {#if q.status === 'accepted'}
                      Accepted — {bizFirst} will be in touch to book it
                    {:else}
                      Waiting on you{q.expires ? ' · good until ' + dateLine(q.expires) : ''}
                    {/if}
                  </small>
                </span>
                <span class="row-amt num">{money(q.amount)}</span>
                <span class="row-go">{q.status === 'accepted' ? 'View' : 'View & decide'} <Icon name="arrow-right" size={13} /></span>
              </a>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section class="block" aria-labelledby="h-up">
      <h2 id="h-up">Coming up</h2>
      {#if upcoming.length}
        <ul class="rows">
          {#each upcoming as u, i (u.date + u.time + i)}
            {@const askedDay = asked[u.id] || u.asked}
            <li>
              <div class="row static">
                <span class="row-main">
                  <b>{dateLine(u.date)}{u.time ? ' · ' + fmtTime(u.time) : ''}</b>
                  <small>{u.service || 'Visit'}{askedDay ? ` · you asked for ${short(askedDay)} — waiting to hear back` : ''}</small>
                </span>
                <span class="row-acts">
                  {#if u.id && !askedDay}
                    <button type="button" class="row-go" aria-expanded={picking === u.id} onclick={() => openDays(u)}><Icon name="calendar" size={13} /> Change day</button>
                  {/if}
                  {#if aboutVisit(u)}
                    <a class="row-go" href={aboutVisit(u)}><Icon name="messages" size={13} /> Text</a>
                  {/if}
                </span>
              </div>
              {#if picking === u.id}
                <div class="pickday">
                  {#if days === null}
                    <p class="pd-msg">Finding open days…</p>
                  {:else if days.length}
                    <p class="pd-msg">Days with room — {BIZ.name || 'we'} will confirm:</p>
                    <div class="pd-days" role="radiogroup" aria-label="Pick a day">
                      {#each days as d (d)}
                        <button type="button" class="pd-day" class:on={pick === d} role="radio" aria-checked={pick === d} onclick={() => (pick = d)}>{short(d)}</button>
                      {/each}
                    </div>
                    <button type="button" class="btn primary pd-go" disabled={!pick || asking === u.id} onclick={() => askMove(u)}>
                      {asking === u.id ? 'Asking…' : pick ? `Ask for ${short(pick)}` : 'Pick a day'}
                    </button>
                  {:else}
                    <p class="pd-msg">No open days showing right now — text {bizFirst} and we'll find one.</p>
                  {/if}
                  {#if askErr}<p class="pd-err" role="alert">{askErr}</p>{/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {:else}
        <p class="empty">Nothing booked right now.{formHref ? ' Need something done?' : ''}</p>
      {/if}
    </section>

    <section class="block act" aria-label="Get in touch">
      {#if formHref}
        <a class="btn primary" href={formHref}><Icon name="plus" size={15} /> Request a visit</a>
      {/if}
      <div class="act-row">
        {#if generalSms}<a class="btn" href={generalSms}><Icon name="messages" size={14} /> Text {bizFirst}</a>{/if}
        {#if BIZ.tel}<a class="btn" href={BIZ.tel}><Icon name="phone" size={14} /> Call</a>{/if}
        {#if mailHref}<a class="btn" href={mailHref}><Icon name="mail" size={14} /> Email</a>{/if}
      </div>
    </section>

    {#if refer}
      <section class="block" aria-labelledby="h-ref">
        <h2 id="h-ref">Send a friend</h2>
        <div class="refer">
          <p class="refer-line">Know someone who needs the same? Send them your link{refer.reward > 0 ? ` — when they book, you get $${refer.reward} off your next visit` : ''}{refer.friendReward > 0 ? `, and they get $${refer.friendReward} off their first` : ''}.</p>
          <button type="button" class="btn" onclick={sendFriend}><Icon name="share" size={14} /> {referCopied ? 'Link copied' : 'Send my link'}</button>
          <p class="refer-url">{location.origin}{refer.link}</p>
        </div>
      </section>
    {/if}

    {#if done.length || paid.length}
      <section class="block" aria-labelledby="h-done">
        <h2 id="h-done">Done lately</h2>
        <ul class="rows quiet">
          {#each done as d, i (d.date + i)}
            <li>
              <div class="row static">
                <span class="row-main"><b>{d.service || 'Visit'}</b><small>{dateLine(d.date)}</small></span>
                {#if d.id && d.photos !== false && shown[d.id] !== 'none'}
                  <button type="button" class="row-go" aria-expanded={shown[d.id] === 'open'} onclick={() => togglePhotos(d.id)}><Icon name="image" size={13} /> {shown[d.id] === 'open' ? 'Hide photos' : 'Photos'}</button>
                {:else if shown[d.id] === 'none'}
                  <span class="no-photos">No photos from this visit</span>
                {:else}
                  <span class="tick" aria-label="Done"><Icon name="check" size={13} /></span>
                {/if}
              </div>
              {#if shown[d.id] === 'open'}
                <div class="visit-photos">
                  <JobPhotosPublic enabled job={d.id} label="From this visit" onempty={() => { shown = { ...shown, [d.id]: 'none' }; }} />
                </div>
              {/if}
            </li>
          {/each}
          {#each paid as p (p.num)}
            <li>
              <a class="row" href={link(p.token)}>
                <span class="row-main"><b>Paid · invoice #{p.num}</b><small>{dateLine(p.date)}</small></span>
                <span class="row-amt num">{money(p.amount)}</span>
                <span class="row-go">Receipt <Icon name="arrow-right" size={13} /></span>
              </a>
            </li>
          {/each}
        </ul>
        {#if againServices.length}
          <div class="again">
            {#each againServices as s (s)}
              {#if again[s]}
                <p class="again-done"><Icon name="check" size={13} /> Asked for {s} again — {bizFirst} will be in touch.</p>
              {:else}
                <button type="button" class="btn" disabled={asking === 'again:' + s} onclick={() => askAgain(s)}><Icon name="refresh" size={14} /> {againServices.length === 1 ? 'Book it again' : 'Book ' + s + ' again'}</button>
              {/if}
            {/each}
            {#if askErr && !picking}<p class="pd-err" role="alert">{askErr}</p>{/if}
          </div>
        {/if}
        {#if reviewHref}
          <p class="review">Happy with the work? <a href={reviewHref} target="_blank" rel="noopener">Leave {BIZ.name || 'us'} a review</a></p>
        {/if}
      </section>
    {/if}

    <footer class="foot">
      {#if BIZ.name}<span><strong>{BIZ.name}</strong></span>{/if}
      {#if BIZ.tel && BIZ.phone}<span><a href={BIZ.tel}>{BIZ.phone}</a></span>{/if}
      {#if BIZ.email}<span><a href="mailto:{BIZ.email}">{BIZ.email}</a></span>{/if}
      {#if siteUrl}<span><a href={siteUrl} target="_blank" rel="noopener">{siteHost}</a></span>{/if}
    </footer>
  <SentWith doc="hub" />
  {/if}
</div>

<style>
  .hub {
    max-width: 640px; margin: 0 auto;
    padding: clamp(20px, 4vw, 40px) 16px 48px;
    color: var(--ink-0); font-family: var(--font-sans); line-height: 1.5;
  }
  .num { font-variant-numeric: tabular-nums; }
  .mark {
    width: 44px; height: 44px; border-radius: var(--r-lg); flex-shrink: 0; display: grid; place-items: center;
    background: var(--accent-solid); color: #fff; font-family: var(--font-display); font-weight: 700; font-size: 16px;
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.264) inset;
  }
  .hub-state { padding: 72px 8px; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px; color: var(--ink-2); }
  .state-title { margin: 8px 0 0; font-family: var(--font-display); font-size: var(--t-lg); font-weight: 600; color: var(--ink-0); letter-spacing: -.008em; }
  .state-msg { margin: 0; font-size: var(--t-sm); max-width: 40ch; }

  .brand { display: flex; align-items: center; gap: 12px; padding-bottom: 16px; border-bottom: 1px solid var(--line); }
  .brand-co { min-width: 0; }
  .brand-name { margin: 0; font-family: var(--font-display); font-size: var(--t-md); font-weight: 600; letter-spacing: -.008em; }
  .brand-tag { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }

  .hero { padding: 28px 0 8px; }
  .hero h1 { margin: 0; font-family: var(--font-display); font-size: clamp(28px, 7vw, 36px); font-weight: 600; letter-spacing: -.008em; }
  .lede { margin: 8px 0 0; color: var(--ink-2); font-size: var(--t-sm); max-width: 52ch; }
  .due-line { margin: 18px 0 0; font-size: var(--t-sm); color: var(--ink-2); }
  .due-amt { font-family: var(--font-display); font-size: 26px; font-weight: 600; color: var(--ink-0); letter-spacing: -.008em; margin-right: 4px; }

  .block { padding-top: 24px; }
  /* Sentence case, as every label in the product: "To pay", not "TO PAY". */
  .block h2 { margin: 0 0 8px; font-size: var(--t-sm); font-weight: 600; color: var(--ink-2); letter-spacing: 0; }
  .rows { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); border-radius: var(--r-lg); overflow: hidden; background: var(--panel-2-fill, rgba(15, 23, 42, 0.024)); }
  .rows > li + li { border-top: 1px solid var(--line); }
  .row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "main amt" "main go";
    gap: 2px 12px; align-items: center; padding: 14px 16px; min-height: 56px; color: inherit; text-decoration: none;
  }
  a.row:hover { background: rgba(15, 23, 42, 0.036); }
  .row.static { grid-template-areas: "main go"; }
  .row-main { grid-area: main; display: grid; gap: 2px; min-width: 0; }
  .row-main b { font-weight: 600; color: var(--ink-0); overflow-wrap: anywhere; }
  .row-main small { font-size: var(--t-xs); color: var(--ink-3); }
  .dim { color: var(--ink-3); font-weight: 500; }
  .row-amt { grid-area: amt; justify-self: end; font-weight: 600; color: var(--ink-0); }
  .row-go { grid-area: go; justify-self: end; display: inline-flex; align-items: center; gap: 5px; font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2, #5e9bff); text-decoration: none; white-space: nowrap; min-height: 32px; }
  .rows.quiet .row-main b { font-weight: 500; color: var(--ink-1); }
  .tick { grid-area: go; justify-self: end; color: var(--green, var(--stamp-green)); display: inline-flex; }
  .empty { margin: 0; padding: 16px; border: 1px dashed var(--line-2); border-radius: var(--r-lg); color: var(--ink-2); font-size: var(--t-sm); }

  .act { display: grid; gap: 10px; }
  .act-row { display: flex; flex-wrap: wrap; gap: 8px; }
  .act-row .btn { flex: 1 1 120px; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 48px; padding: 12px 18px;
    border-radius: var(--r-md, 12px); border: 1px solid var(--line-2); background: rgba(15, 23, 42, 0.048);
    color: var(--ink-0); font: inherit; font-size: var(--t-sm); font-weight: 600; text-decoration: none; cursor: pointer;
  }
  .btn:hover { border-color: var(--line-3); }
  .btn.primary { background: var(--accent-solid); border-color: transparent; color: #fff; }
  .btn.primary:hover { background: var(--accent-solid-hover); }
  .row-acts { grid-area: go; justify-self: end; display: inline-flex; gap: 14px; align-items: center; }
  button.row-go { appearance: none; background: none; border: 0; padding: 0; font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer; }
  .pickday { padding: 0 16px 16px; display: grid; gap: 10px; }
  .pd-msg { margin: 0; font-size: var(--t-sm); color: var(--ink-2); }
  .pd-err { margin: 0; font-size: var(--t-sm); color: var(--ink-1); }
  .pd-days { display: flex; flex-wrap: wrap; gap: 8px; }
  .pd-day {
    appearance: none; min-height: 44px; padding: 0 14px; border-radius: var(--r-pill); border: 1px solid var(--line-2);
    background: none; color: var(--ink-1); font: inherit; font-size: var(--t-sm); cursor: pointer;
  }
  .pd-day.on { border-color: var(--cwc-cobalt-2, #5e9bff); color: var(--ink-0); background: color-mix(in srgb, var(--cwc-cobalt-2, #5e9bff) 16%, transparent); }
  .pd-go:disabled, .again .btn:disabled { opacity: 0.55; cursor: default; }
  .visit-photos { padding: 0 16px 14px; }
  .no-photos { grid-area: go; justify-self: end; font-size: var(--t-xs); color: var(--ink-3); }
  .visit-photos :global(.jp) { margin-top: 0; padding-top: 0; border-top: 0; }
  .refer { display: grid; gap: 10px; padding: 16px; border: 1px solid var(--line); border-radius: var(--r-lg); background: var(--panel-2-fill, rgba(15, 23, 42, 0.024)); }
  .refer-line { margin: 0; font-size: var(--t-sm); color: var(--ink-1); }
  .refer-url { margin: 0; font-size: var(--t-xs); color: var(--ink-3); overflow-wrap: anywhere; user-select: all; }
  .again { display: grid; gap: 8px; margin-top: 12px; }
  .again-done { margin: 0; display: flex; gap: 8px; align-items: center; font-size: var(--t-sm); color: var(--ink-1); }
  .review { margin: 12px 0 0; font-size: var(--t-sm); color: var(--ink-2); }
  .review a { color: var(--cwc-cobalt-2, #5e9bff); font-weight: 600; }

  .foot { margin-top: 32px; padding-top: 16px; border-top: 1px solid var(--line); display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: var(--t-xs); color: var(--ink-3); }
  .foot a { color: inherit; }
</style>
