<script>
  // ─── #/platform — the CrewDocket team's view of every business ─────────
  // Rendered by App.svelte OUTSIDE the business shell: the people who run
  // CrewDocket may have no business of their own. Everything comes from one
  // callable (functions/platform-fns.js), which refuses anyone not on its
  // allow-list — this page only draws what it is given. The one thing it
  // changes is who may have a business texting number (platformTexting).
  import { onMount } from 'svelte';
  import { callFunction, signOut } from '../lib/firestore.js';
  import AmbientLab from '../lib/AmbientLab.svelte';
  import { TRADE_OPTIONS } from '../lib/trades.js';
  import { formatPhone } from '../lib/format.js';
  import { store } from '../lib/store.svelte.js';

  let data = $state(null);
  let error = $state('');
  let loading = $state(false);
  let q = $state('');
  let sort = $state('joined');      // joined | active | stage

  async function load() {
    loading = true; error = '';
    try {
      const r = await callFunction('platformOverview');
      data = r;
    } catch (e) {
      const code = String(e?.code || '');
      error = /permission-denied/.test(code) ? 'This page is for the CrewDocket team.'
        : /unauthenticated/.test(code) ? 'Sign in first.'
        : 'Couldn’t load the overview. ' + (e?.message || '');
    } finally { loading = false; }
  }
  onMount(load);

  const tradeName = (k) => TRADE_OPTIONS.find((t) => t.key === k)?.name || k || '—';
  const n = (v) => Number(v || 0).toLocaleString('en-CA');
  function ago(t) {
    if (!t) return 'never';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 2) return 'just now';
    if (m < 60) return m + 'm ago';
    const h = Math.round(m / 60);
    if (h < 24) return h + 'h ago';
    const d = Math.round(h / 24);
    if (d < 45) return d + 'd ago';
    return new Date(t).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  // Where a business stands on paying: the tag beside its name.
  function plan(r) {
    if (r.activeSubscription) return { label: r.cancelling ? 'Paying · cancelling' : 'Paying', tone: 'pay' };
    if (r.billingStatus === 'trialing') return { label: r.cancelling ? 'Trial · cancelling' : 'Trial', tone: 'trial' };
    if (r.billingStatus === 'past_due' || r.billingStatus === 'unpaid') return { label: 'Card declined', tone: 'bad' };
    if (r.billingStatus === 'canceled') return { label: 'Cancelled', tone: 'off' };
    return { label: 'No card', tone: 'off' };
  }

  const rows = $derived.by(() => {
    const list = (data?.rows || []).filter((r) => {
      const s = q.trim().toLowerCase();
      if (!s) return true;
      return [r.name, r.ownerEmail, r.ownerName, r.city, r.region, tradeName(r.trade), r.source].some((v) => String(v || '').toLowerCase().includes(s));
    });
    const by = { joined: (a, b) => b.createdAt - a.createdAt, active: (a, b) => b.lastActive - a.lastActive, stage: (a, b) => b.stage - a.stage || b.lastActive - a.lastActive };
    return list.slice().sort(by[sort]);
  });

  // Signed up more than two days ago and still before their first client:
  // the people a short personal note would help most.
  const nudge = $derived((data?.rows || []).filter((r) => r.stage <= 1 && r.ownerEmail && Date.now() - r.createdAt > 2 * 86400e3).slice(0, 12));
  function nudgeMail(r) {
    const first = (r.ownerName || '').split(/\s+/)[0];
    const subject = 'Getting ' + (r.name || 'your business') + ' going on CrewDocket';
    const body = `Hi${first ? ' ' + first : ''},\n\nSam here — I built CrewDocket. I saw you set up ${r.name || 'your business'} and wanted to check in. Is there anything that got in the way of adding your first client or sending a quote? If you send me your client list as a spreadsheet, I can show you the import in a couple of minutes.\n\nSam\ncrewdocket@gmail.com`;
    return `mailto:${encodeURIComponent(r.ownerEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  const maxVisit = $derived(Math.max(1, ...(data?.visits?.byDay || []).map((d) => d.n)));
  const pageName = (k) => (k === 'home' ? 'Homepage' : String(k).replace(/-/g, ' '));
  const maxDay = $derived(Math.max(1, ...(data?.summary?.signupsByDay || []).map((d) => d.n)));

  // ── Messages from inside the app (functions/support-fns.js) ──────────
  let supBusy = $state('');
  const support = $derived(data?.support || []);
  const openSupport = $derived(support.filter((t) => t.status !== 'done').length);
  async function supportAction(t, action) {
    if (supBusy) return;
    supBusy = t.id; actError = '';
    try {
      await callFunction('platformSupport', { id: t.id, action });
      t.status = action === 'done' ? 'done' : 'open';
    } catch (err) {
      actError = 'That message: ' + (err?.message || 'did not update.');
    } finally { supBusy = ''; }
  }
  const replyMail = (t) => `mailto:${encodeURIComponent(t.email)}?subject=${encodeURIComponent('Re: your message about CrewDocket')}&body=${encodeURIComponent(`Hi ${String(t.name || '').split(' ')[0] || 'there'},\n\n\n\n> ${String(t.text).slice(0, 600).replace(/\n/g, '\n> ')}\n\nSam`)}`;

  // ── Crashes on phones (functions/error-fns.js) ───────────────────────
  let showFixed = $state(false);
  let errBusy = $state('');
  const errors = $derived((data?.errors || []).filter((e) => showFixed || e.open));
  const openErrors = $derived((data?.errors || []).filter((e) => e.open).length);
  async function errorAction(e, action) {
    if (errBusy) return;
    errBusy = e.id; actError = '';
    try {
      await callFunction('platformErrors', { id: e.id, action });
      if (action === 'resolve') { e.resolvedAt = Date.now(); e.open = false; e.reopened = false; }
      else { e.resolvedAt = 0; e.open = true; }
    } catch (err) {
      actError = 'That error: ' + (err?.message || 'did not update.');
    } finally { errBusy = ''; }
  }
  const shortUa = (ua) => {
    const s = String(ua || '');
    const os = /iPhone|iPad/.test(s) ? 'iPhone' : /Android/.test(s) ? 'Android' : /Mac OS X/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows' : '';
    const br = /CriOS|Chrome\//.test(s) && !/Edg\//.test(s) ? 'Chrome' : /Edg\//.test(s) ? 'Edge' : /Firefox|FxiOS/.test(s) ? 'Firefox' : /Safari/.test(s) ? 'Safari' : '';
    return [os, br].filter(Boolean).join(' · ');
  };

  // ── Business numbers ──────────────────────────────────────────────────
  // Every business that has a number, was allowed one, or asked for one.
  // Asks first (they're waiting on us), then paused, then live by use.
  const tx = (r) => r.textingAccount || {};
  const numberRows = $derived((data?.rows || [])
    .filter((r) => { const t = tx(r); return t.number || t.allowed || t.requestedAt || t.suspended; })
    .slice()
    .sort((a, b) => {
      const rank = (r) => { const t = tx(r); return t.requestedAt && !t.number && !t.allowed ? 0 : t.suspended ? 1 : t.number ? 2 : 3; };
      return rank(a) - rank(b) || tx(b).segmentsMonth - tx(a).segmentsMonth || tx(b).requestedAt - tx(a).requestedAt;
    }));
  const allowable = $derived((data?.rows || []).filter((r) => { const t = tx(r); return !t.number && !t.allowed && !t.requestedAt; }));
  let pick = $state('');
  let acting = $state('');          // `${org}:${action}` while a call is out
  let actError = $state('');
  let capDraft = $state({});        // org → typed cap

  function numberState(r) {
    const t = tx(r);
    if (t.suspended) return { label: 'Paused', tone: 'amber' };
    if (t.number) return { label: 'Live', tone: 'green' };
    if (t.allowed) return { label: 'Allowed · not claimed yet', tone: 'blue' };
    return { label: 'Asked ' + ago(t.requestedAt) + (t.requestedArea ? ' · area ' + t.requestedArea : ''), tone: 'amber' };
  }

  async function act(r, action, extra = {}) {
    if (acting) return;
    if (action === 'suspend' && !confirm(`Pause texting for ${r.name}? Their Text buttons fall back to the phone until you resume it. Replies still arrive.`)) return;
    acting = r.id + ':' + action; actError = '';
    try {
      const res = await callFunction('platformTexting', { org: r.id, action, ...extra });
      const t = r.textingAccount || (r.textingAccount = {});
      for (const k of ['allowed', 'suspended', 'dailyCap']) if (k in res) t[k] = res[k];
      if (action === 'cap') capDraft[r.id] = '';
      if (pick === r.id) pick = '';
    } catch (e) {
      actError = `${r.name}: ` + (/permission-denied/.test(String(e?.code || '')) ? 'not allowed.' : (e?.message || 'that did not go through.'));
    } finally { acting = ''; }
  }
</script>

<div class="pf">
  <header class="pf-head">
    <div class="pf-brand">
      <span class="pf-mark" aria-hidden="true"></span>
      <div>
        <p class="pf-eyebrow">CrewDocket team</p>
        <h1>Platform</h1>
      </div>
    </div>
    <div class="pf-acts">
      {#if data}<span class="pf-stamp">Updated {ago(data.generatedAt)}</span>{/if}
      <button class="pf-btn" type="button" onclick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      <a class="pf-btn" href="#/dashboard">{store.currentUser?.org ? 'Your business' : 'App'}</a>
      <button class="pf-btn quiet" type="button" onclick={() => signOut()}>Sign out</button>
    </div>
  </header>

  {#if error}
    <section class="pf-card pf-msg"><p>{error}</p>{#if !/team/.test(error)}<button class="pf-btn" type="button" onclick={load}>Try again</button>{/if}</section>
  {:else if !data}
    <section class="pf-card pf-msg"><p>Loading every business…</p></section>
  {:else}
    {@const s = data.summary}
    <section class="pf-kpis">
      <div class="pf-card kpi"><p class="k">Paying</p><p class="v num">{n(s.paying)}</p><p class="d">${n(Math.round((s.mrrCents || 0) / 100))} a month{s.pastDue ? ' · ' + n(s.pastDue) + ' card declined' : ''}</p></div>
      <div class="pf-card kpi"><p class="k">On trial</p><p class="v num">{n(s.trialing)}</p><p class="d">card added{s.cancelling ? ' · ' + n(s.cancelling) + ' cancelling' : ''}</p></div>
      <div class="pf-card kpi"><p class="k">Businesses</p><p class="v num">{n(s.businesses)}</p><p class="d">{n(s.new30)} in the last 30 days</p></div>
      <div class="pf-card kpi"><p class="k">New this week</p><p class="v num">{n(s.new7)}</p><p class="d">signed up in 7 days</p></div>
      <div class="pf-card kpi"><p class="k">Active this week</p><p class="v num">{n(s.active7)}</p><p class="d">{pct(s.active7, s.businesses)}% of all businesses</p></div>
      <div class="pf-card kpi"><p class="k">Invoices</p><p class="v num">{n(s.invoices)}</p><p class="d">{n(s.paidInvoices)} marked paid · {n(s.quotes)} quotes</p></div>
      <div class="pf-card kpi"><p class="k">Their clients</p><p class="v num">{n(s.clients)}</p><p class="d">{n(s.crew)} crew invited</p></div>
    </section>

    {#if store.currentUser?.org}<AmbientLab />{/if}

    <section class="pf-grid">
      <div class="pf-card">
        <h2>Signups · last 30 days</h2>
        <div class="bars" role="img" aria-label="Signups per day for the last 30 days">
          {#each s.signupsByDay as d (d.day)}
            <span class="bar" style="height: {Math.max(2, (d.n / maxDay) * 100)}%" class:zero={!d.n} title="{d.day}: {d.n}"></span>
          {/each}
        </div>
        <div class="bars-axis"><span>{s.signupsByDay[0]?.day.slice(5)}</span><span>today</span></div>
      </div>
      <div class="pf-card">
        <h2>How far they get</h2>
        <ol class="funnel">
          {#each s.funnel as f, i (f.label)}
            <li>
              <span class="fl">{f.label}</span>
              <span class="ft"><span class="ff" style="width: {pct(f.n, s.funnel[0].n)}%"></span></span>
              <span class="fn num">{n(f.n)}{#if i > 0}<em>{pct(f.n, s.funnel[0].n)}%</em>{/if}</span>
            </li>
          {/each}
        </ol>
      </div>
    </section>

    {#if data.visits}
      {@const v = data.visits}
      <section class="pf-grid">
        <div class="pf-card">
          <h2>Website visits · last 30 days <span class="muted">{n(v.visits)} visits · {n(v.views)} pages viewed</span></h2>
          <div class="bars" role="img" aria-label="Website visits per day for the last 30 days">
            {#each v.byDay as d (d.day)}
              <span class="bar" style="height: {Math.max(2, (d.n / maxVisit) * 100)}%" class:zero={!d.n} title="{d.day}: {d.n} visits"></span>
            {/each}
          </div>
          <div class="bars-axis"><span>{v.byDay[0]?.day.slice(5)}</span><span>today</span></div>
          <p class="muted small">{n(v.visits7)} visits this week. {v.visits ? `${(s.new30 / v.visits * 100).toFixed(1)}% of visits turned into a signup.` : 'No visits counted yet: counting started Dec 2, 2026.'}</p>
        </div>
        <div class="pf-card">
          <h2>Where visitors come from</h2>
          <ul class="tally">
            {#each v.refs as r (r.key)}<li><span>{r.key === 'direct' ? 'Typed in / app / unknown' : r.key.replace(/-(com|ca|net|org)$/, '.$1')}</span><b class="num">{n(r.n)}</b></li>{:else}<li class="muted">Nothing yet.</li>{/each}
          </ul>
          {#if v.sources.length}
            <h2 class="sub-h">Tagged links and ads</h2>
            <ul class="tally">{#each v.sources as r (r.key)}<li><span>{r.key}</span><b class="num">{n(r.n)}</b></li>{/each}</ul>
          {/if}
          <h2 class="sub-h">Top pages</h2>
          <ul class="tally">
            {#each v.pages as r (r.key)}<li><span>{pageName(r.key)}</span><b class="num">{n(r.n)}</b></li>{:else}<li class="muted">Nothing yet.</li>{/each}
          </ul>
        </div>
      </section>
    {/if}

    {#if s.campaigns?.length}
      <section class="pf-card">
        <h2>Campaign conversions</h2>
        <ul class="tally">
          {#each s.campaigns as campaign (campaign.name)}
            <li>
              <span>{campaign.name}</span>
              <b class="num">{campaign.signups} signed up · {campaign.quoted} created a quote · {campaign.accepted} had a quote accepted · {campaign.active} active subscriptions</b>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section class="pf-grid three">
      {#each [['By trade', s.byTrade, (k) => (k === '—' ? 'Not set' : tradeName(k))], ['By province', s.byRegion, (k) => (k === '—' ? 'Not set' : k)], ['Where they came from', s.bySource, (k) => (k === '—' ? 'Direct / unknown' : k)]] as [title, list, label] (title)}
        <div class="pf-card">
          <h2>{title}</h2>
          {#if list.length}
            <ul class="tally">
              {#each list.slice(0, 8) as t (t.key)}<li><span>{label(t.key)}</span><b class="num">{t.n}</b></li>{/each}
            </ul>
          {:else}<p class="muted">Nothing yet.</p>{/if}
        </div>
      {/each}
    </section>

    <section class="pf-card">
      <div class="tbl-head">
        <h2>Business numbers <span class="muted">{n(s.numbers)} live{s.numberRequests ? ` · ${n(s.numberRequests)} waiting on you` : ''} · {n(s.segmentsMonth)} segments this month</span></h2>
        {#if allowable.length}
          <form class="tbl-tools" onsubmit={(e) => { e.preventDefault(); const r = allowable.find((x) => x.id === pick); if (r) act(r, 'allow'); }}>
            <select class="pf-in" bind:value={pick} aria-label="Business to allow a number">
              <option value="">Allow another business…</option>
              {#each allowable as r (r.id)}<option value={r.id}>{r.name}</option>{/each}
            </select>
            <button class="pf-btn" type="submit" disabled={!pick || !!acting}>Allow</button>
          </form>
        {/if}
      </div>
      <p class="muted">A business can claim a number once it's allowed here (or once texting opens to everyone). Pausing stops sends from the app; the number and its replies stay.</p>
      {#if actError}<p class="pf-err" role="alert">{actError}</p>{/if}
      {#if numberRows.length}
        <ul class="nums">
          {#each numberRows as r (r.id)}
            {@const t = tx(r)}
            {@const st = numberState(r)}
            <li>
              <span class="who">
                <b>{r.name} <span class="plan" data-t={plan(r).tone}>{plan(r).label}</span></b>
                <small><i class="dot" data-t={st.tone}></i>{st.label}{t.number ? ' · ' + formatPhone(t.number) : ''}{r.ownerEmail ? ' · ' : ''}{#if r.ownerEmail}<a href="mailto:{r.ownerEmail}">{r.ownerEmail}</a>{/if}</small>
              </span>
              <span class="use num">{#if t.number}{n(t.textsMonth)} texts · {n(t.segmentsMonth)} segments<em>{' this month'}</em>{/if}</span>
              <span class="ctl">
                {#if t.number}
                  <form class="cap" onsubmit={(e) => { e.preventDefault(); act(r, 'cap', { dailyCap: capDraft[r.id] }); }}>
                    <input class="pf-in num" type="number" min="1" max="5000" inputmode="numeric" placeholder={String(t.dailyCap || 300)}
                      aria-label="Daily cap for {r.name}" bind:value={capDraft[r.id]} />
                    <button class="pf-btn quiet" type="submit" disabled={!capDraft[r.id] || !!acting}>Set daily cap</button>
                  </form>
                  {#if t.suspended}
                    <button class="pf-btn" type="button" disabled={!!acting} onclick={() => act(r, 'resume')}>Resume</button>
                  {:else}
                    <button class="pf-btn quiet" type="button" disabled={!!acting} onclick={() => act(r, 'suspend')}>Pause</button>
                  {/if}
                {:else if t.allowed}
                  <button class="pf-btn quiet" type="button" disabled={!!acting} onclick={() => act(r, 'revoke')}>Take back</button>
                {:else}
                  <button class="pf-btn" type="button" disabled={!!acting} onclick={() => act(r, 'allow')}>{acting === r.id + ':allow' ? 'Allowing…' : 'Allow'}</button>
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="muted pad">No business has a number or has asked for one yet.</p>
      {/if}
    </section>

    <section class="pf-card">
      <h2>Messages <span class="muted">{n(openSupport)} open</span></h2>
      <p class="muted">Sent from Help → Message Sam inside the app. Your phone buzzes for each one.</p>
      {#if support.length}
        <ul class="errs">
          {#each support as t (t.id)}
            <li class:fixed={t.status === 'done'}>
              <div class="err-top">
                <span class="err-msg"><b>{t.business || 'A business'}{t.name ? ' · ' + t.name : ''}</b><small>{ago(t.createdAt)}{t.route ? ' · on ' + t.route : ''}</small></span>
              </div>
              <p class="sup-text">{t.text}</p>
              <div class="err-meta">
                {#if t.email}<a class="pf-btn" href={replyMail(t)}>Reply to {t.email}</a>{/if}
                {#if t.phone}<a class="pf-btn quiet" href={'sms:' + t.phone}>Text {t.phone}</a>{/if}
                {#if t.status !== 'done'}
                  <button class="pf-btn quiet" type="button" disabled={!!supBusy} onclick={() => supportAction(t, 'done')}>Mark done</button>
                {:else}
                  <button class="pf-btn quiet" type="button" disabled={!!supBusy} onclick={() => supportAction(t, 'reopen')}>Reopen</button>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="muted pad">No messages yet.</p>
      {/if}
    </section>

    <section class="pf-card">
      <div class="tbl-head">
        <h2>Crashes on phones <span class="muted">{n(openErrors)} open · {n(data.errorsToday || 0)} reports today</span></h2>
        <label class="pf-check"><input type="checkbox" bind:checked={showFixed} /> Show fixed</label>
      </div>
      <p class="muted">Each new error a phone hits is sent here once per session, with emails, phone numbers and customer links scrubbed out. The same failure on any phone or deploy is one row.</p>
      {#if errors.length}
        <ul class="errs">
          {#each errors as e (e.id)}
            <li class:fixed={!e.open}>
              <div class="err-top">
                <span class="err-msg"><b>{e.message}</b><small>{e.name} · {e.source}{e.lastRoute ? ' · ' + e.lastRoute : ''}{shortUa(e.lastUa) ? ' · ' + shortUa(e.lastUa) : ''}</small></span>
                <span class="err-n num">{n(e.count)}×</span>
              </div>
              <div class="err-meta">
                <span>Last {ago(e.lastAt)} · first {ago(e.firstAt)}{e.lastVersion ? ' · ' + e.lastVersion : ''}</span>
                {#if e.reopened}<span class="err-back"><i class="dot" data-t="amber"></i>Back after a fix</span>{/if}
                {#if e.open}
                  <button class="pf-btn quiet" type="button" disabled={!!errBusy} onclick={() => errorAction(e, 'resolve')}>Mark fixed</button>
                {:else}
                  <button class="pf-btn quiet" type="button" disabled={!!errBusy} onclick={() => errorAction(e, 'reopen')}>Reopen</button>
                {/if}
              </div>
              {#if e.stack || e.frame}
                <details class="err-stack"><summary>Stack</summary><pre>{e.stack || e.frame}</pre></details>
              {/if}
            </li>
          {/each}
        </ul>
      {:else}
        <p class="muted pad">{showFixed ? 'No crash reports yet.' : 'Nothing open. Every reported crash is marked fixed.'}</p>
      {/if}
    </section>

    {#if nudge.length}
      <section class="pf-card">
        <h2>Worth a note</h2>
        <p class="muted">Signed up more than two days ago and haven't added a client yet. Each link opens an email you can edit before sending.</p>
        <ul class="nudge">
          {#each nudge as r (r.id)}
            <li><span><b>{r.name}</b> · {tradeName(r.trade)} · joined {ago(r.createdAt)}</span><a class="pf-btn" href={nudgeMail(r)}>Write to {r.ownerEmail}</a></li>
          {/each}
        </ul>
      </section>
    {/if}

    <section class="pf-card">
      <div class="tbl-head">
        <h2>Every business <span class="muted">{n(rows.length)}{data.truncated ? ' (first 500)' : ''}</span></h2>
        <div class="tbl-tools">
          <input class="pf-in" type="search" placeholder="Search name, email, town…" bind:value={q} aria-label="Search businesses"
            autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search" />
          <select class="pf-in" bind:value={sort} aria-label="Sort">
            <option value="joined">Newest first</option>
            <option value="active">Recently active</option>
            <option value="stage">Furthest along</option>
          </select>
        </div>
      </div>
      <div class="tbl" role="table" aria-label="Businesses">
        <div class="tr th" role="row">
          <span role="columnheader">Business</span><span role="columnheader">Joined</span><span role="columnheader">Last active</span>
          <span role="columnheader">Stage</span><span role="columnheader" class="r">Clients</span><span role="columnheader" class="r">Jobs</span>
          <span role="columnheader" class="r">Quotes</span><span role="columnheader" class="r">Invoices</span><span role="columnheader" class="r">Crew</span>
        </div>
        {#each rows as r (r.id)}
          <div class="tr" role="row">
            <span role="cell" class="who">
              <b>{r.name}</b>
              <small>{tradeName(r.trade)}{r.city || r.region ? ' · ' + [r.city, r.region].filter(Boolean).join(', ') : ''}{r.ownerEmail ? ' · ' : ''}{#if r.ownerEmail}<a href="mailto:{r.ownerEmail}">{r.ownerEmail}</a>{/if}</small>
            </span>
            <span role="cell" data-l="Joined">{ago(r.createdAt)}</span>
            <span role="cell" data-l="Active" class:live={r.activeThisWeek}>{ago(r.lastActive)}</span>
            <span role="cell" data-l="Stage"><i class="stage" data-s={r.stage}></i>{r.stageLabel}</span>
            <span role="cell" data-l="Clients" class="r num">{n(r.clients)}</span>
            <span role="cell" data-l="Jobs" class="r num">{n(r.jobs)}</span>
            <span role="cell" data-l="Quotes" class="r num">{n(r.quotes)}{#if r.acceptedQuotes}<em>{' · '}{r.acceptedQuotes} won</em>{/if}</span>
            <span role="cell" data-l="Invoices" class="r num">{n(r.invoices)}{#if r.paidInvoices}<em>{' · '}{r.paidInvoices} paid</em>{/if}</span>
            <span role="cell" data-l="Crew" class="r num">{n(Math.max(0, r.members - 1))}</span>
          </div>
        {:else}
          <p class="muted pad">No businesses match.</p>
        {/each}
      </div>
    </section>
  {/if}
</div>

<style>
  .pf { min-height: 100dvh; background: var(--bg-0); color: var(--ink-1); padding: calc(var(--s-5) + env(safe-area-inset-top)) var(--s-5) var(--s-8, 48px); max-width: 1280px; margin: 0 auto; display: grid; gap: var(--s-4); align-content: start; font-family: var(--font-sans); }
  .pf-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-3); padding-bottom: var(--s-2); }
  .pf-brand { display: flex; align-items: center; gap: var(--s-3); }
  .pf-mark { width: 38px; height: 38px; border-radius: var(--r-lg); flex-shrink: 0; box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.108);
    background: url("/crewdocket-mark.svg") center / contain no-repeat; }
  .pf-eyebrow { margin: 0; font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  h1 { margin: 2px 0 0; font-family: var(--font-display); font-size: var(--t-2xl); font-weight: 600; letter-spacing: -.008em; color: var(--ink-0); }
  h2 { margin: 0 0 var(--s-3); font-size: var(--t-md); font-weight: 600; letter-spacing: -.008em; color: var(--ink-0); }
  .pf-acts { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; }
  .pf-stamp { font-size: var(--t-xs); color: var(--ink-3); margin-right: var(--s-1); }
  .pf-btn { display: inline-flex; align-items: center; min-height: 36px; padding: 0 14px; border-radius: var(--r-lg); border: 1px solid var(--line-2); background: var(--fill-rest, rgba(15, 23, 42, 0.048)); color: var(--ink-0); font: 600 var(--t-sm) var(--font-sans); text-decoration: none; cursor: pointer; white-space: nowrap; }
  .pf-btn:hover { background: var(--fill-hover, rgba(15, 23, 42, 0.096)); }
  .pf-btn.quiet { border-color: transparent; background: none; color: var(--ink-2); }
  .pf-btn:disabled { opacity: 0.6; cursor: default; }
  .plan { display: inline-block; margin-left: 6px; padding: 1px 8px; border-radius: var(--r-pill); font-size: var(--t-xs); font-weight: 600; vertical-align: 2px; background: var(--bg-2, #eef0ef); color: var(--ink-2); }
  .plan[data-t='pay'] { background: color-mix(in srgb, var(--ok, var(--accent-ink)) 14%, transparent); color: var(--ok, var(--accent-ink)); }
  .plan[data-t='trial'] { background: color-mix(in srgb, #2563eb 12%, transparent); color: #1d4ed8; }
  .plan[data-t='bad'] { background: color-mix(in srgb, var(--stamp-red) 12%, transparent); color: var(--stamp-red); }
  .sub-h { margin-top: var(--s-4); }
  .small { font-size: var(--t-xs); margin-top: var(--s-2); }
  .pf-card { background: var(--panel-2-fill, var(--bg-1)); border: 1px solid var(--line); border-radius: var(--r-lg); padding: var(--s-5); min-width: 0; }
  .pf-msg { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); }
  .pf-msg p { margin: 0; }
  .muted { color: var(--ink-3); font-size: var(--t-sm); margin: 0 0 var(--s-3); font-weight: 500; }
  .muted.pad { padding: var(--s-4) 0 0; }
  .num { font-variant-numeric: tabular-nums; }

  .pf-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: var(--s-3); }
  .kpi .k { margin: 0; font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .kpi .v { margin: 6px 0 2px; font-family: var(--font-display); font-size: 34px; font-weight: 600; letter-spacing: -.008em; color: var(--ink-0); line-height: 1.05; }
  .kpi .d { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }
  .pf-grid { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: var(--s-3); }
  .pf-grid.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }

  .bars { display: flex; align-items: flex-end; gap: 3px; height: 120px; }
  .bar { flex: 1; min-width: 0; border-radius: 3px 3px 1px 1px; background: var(--cwc-cobalt-2, var(--accent)); }
  .bar.zero { background: var(--line-2); }
  .bars-axis { display: flex; justify-content: space-between; margin-top: 6px; font-size: var(--t-xs); color: var(--ink-3); }

  .funnel { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
  .funnel li { display: grid; grid-template-columns: 112px minmax(0, 1fr) 72px; gap: 10px; align-items: center; font-size: var(--t-sm); }
  .fl { color: var(--ink-2); }
  .ft { height: 10px; border-radius: var(--r-pill); background: var(--line); overflow: hidden; }
  .ff { display: block; height: 100%; border-radius: var(--r-pill); background: linear-gradient(90deg, #5e9bff, #2f6bf4); }
  .fn { text-align: right; color: var(--ink-0); font-weight: 600; }
  .fn em, .tr em { font-style: normal; color: var(--ink-3); font-weight: 500; margin-left: 4px; }

  .tally { list-style: none; margin: 0; padding: 0; }
  .tally li { display: flex; justify-content: space-between; gap: 10px; padding: 8px 0; border-top: 1px solid var(--line); font-size: var(--t-sm); color: var(--ink-2); }
  .tally li:first-child { border-top: 0; }
  .tally b { color: var(--ink-0); }

  .pf-check { display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-sm); color: var(--ink-2); cursor: pointer; }
  .errs { list-style: none; margin: 0; padding: 0; }
  .errs li { padding: 12px 0; border-top: 1px solid var(--line); display: grid; gap: 6px; }
  .errs li.fixed { opacity: 0.6; }
  .err-top { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
  .err-msg { display: grid; gap: 2px; min-width: 0; }
  .err-msg b { color: var(--ink-0); font-weight: 600; font-size: var(--t-sm); overflow-wrap: anywhere; }
  .err-msg small { color: var(--ink-3); font-size: var(--t-xs); }
  .err-n { font-weight: 600; color: var(--ink-0); white-space: nowrap; }
  .err-meta { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; font-size: var(--t-xs); color: var(--ink-3); }
  .err-meta .pf-btn { margin-left: auto; min-height: 30px; }
  .err-back { color: var(--ink-1); font-weight: 600; }
  .err-stack summary { cursor: pointer; font-size: var(--t-xs); color: var(--ink-3); }
  .err-stack pre { margin: 6px 0 0; padding: 10px; border-radius: var(--r-lg); background: var(--bg-0); border: 1px solid var(--line); font-size: var(--t-xs); line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ink-2); max-height: 220px; overflow: auto; }
  .nums { list-style: none; margin: 0; padding: 0; }
  .nums li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 12px; align-items: center; padding: 10px 0; border-top: 1px solid var(--line); font-size: var(--t-sm); color: var(--ink-2); }
  .nums .use { color: var(--ink-1); white-space: nowrap; }
  .nums .use em { font-style: normal; color: var(--ink-3); }
  .nums .ctl { display: flex; gap: 6px; align-items: center; justify-content: flex-end; flex-wrap: wrap; }
  .nums .cap { display: flex; gap: 4px; align-items: center; }
  .nums .cap .pf-in { width: 84px; }
  .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; background: var(--ink-4); }
  .dot[data-t="green"] { background: var(--green, var(--stamp-green)); }
  .dot[data-t="amber"] { background: var(--amber); }
  .dot[data-t="blue"] { background: var(--cwc-cobalt-2, var(--accent)); }
  .pf-err { margin: 0 0 var(--s-3); color: var(--red, #ef4444); font-size: var(--t-sm); font-weight: 600; }
  .nudge { list-style: none; margin: 0; padding: 0; }
  .nudge li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; padding: 10px 0; border-top: 1px solid var(--line); font-size: var(--t-sm); color: var(--ink-2); }
  .nudge b { color: var(--ink-0); }

  .tbl-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--s-3); margin-bottom: var(--s-3); }
  .tbl-head h2 { margin: 0; }
  .tbl-tools { display: flex; gap: var(--s-2); flex-wrap: wrap; }
  .pf-in { min-height: 38px; padding: 0 12px; border-radius: var(--r-lg); border: 1px solid var(--line-2); background: var(--bg-0); color: var(--ink-0); font: 500 var(--t-sm) var(--font-sans); }
  .pf-in[type=search] { width: 240px; }
  .tr { display: grid; grid-template-columns: minmax(0, 2.4fr) 0.8fr 0.8fr 1fr 0.55fr 0.5fr 0.8fr 0.85fr 0.5fr; gap: 10px; align-items: center; padding: 12px 0; border-top: 1px solid var(--line); font-size: var(--t-sm); color: var(--ink-2); }
  .tr.th { border-top: 0; padding-top: 0; font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .tr .r { text-align: right; }
  .who { display: grid; gap: 2px; min-width: 0; }
  .who b { color: var(--ink-0); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .who small { color: var(--ink-3); font-size: var(--t-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .who a { color: inherit; }
  .live { color: var(--green, var(--stamp-green)); font-weight: 600; }
  .stage { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-right: 7px; background: var(--ink-4); vertical-align: 1px; }
  .stage[data-s="1"], .stage[data-s="2"] { background: var(--amber); }
  .stage[data-s="3"], .stage[data-s="4"] { background: var(--cwc-cobalt-2); }
  .stage[data-s="5"] { background: var(--green, var(--stamp-green)); }

  @media (max-width: 1000px) {
    .pf-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .pf-grid, .pf-grid.three { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 720px) {
    .pf { padding-left: var(--s-3); padding-right: var(--s-3); }
    .pf-in[type=search] { width: 100%; }
    .tbl-tools { width: 100%; }
    .tbl-tools > * { flex: 1; }
    .tr.th { display: none; }
    .tr { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 8px; }
    .tr .who { grid-column: 1 / -1; }
    .tr .r { text-align: left; }
    .tr [data-l]::before { content: attr(data-l); display: block; font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }
    .nums li { grid-template-columns: minmax(0, 1fr); gap: 6px; }
    .nums .ctl { justify-content: flex-start; }
  }
  .sup-text { margin: 6px 0 8px; white-space: pre-wrap; font-size: var(--t-sm); color: var(--ink-1); }
</style>
