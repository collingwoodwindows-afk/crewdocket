<script>
  import { money, todayISO, isoOffsetDays, invoiceBalance } from '../lib/format.js';
  import { isInvoicePaid, isJobDone } from '../lib/pay.js';
  import { store, scopedJobs, scopedInvoices, scopedClients, viewerName, canManage } from '../lib/store.svelte.js';
  import { openJob, openInvoice, openLead, openQuote } from '../lib/drills.svelte.js';
  import { navigate } from '../lib/router.svelte.js';
  import Icon from '../lib/Icon.svelte';
  import VerifyEmailHint from '../lib/VerifyEmailHint.svelte';
  import InstallHint from '../lib/InstallHint.svelte';

  const isAdmin = $derived(canManage());
  const jobs = $derived((isAdmin ? store.jobs : scopedJobs()).filter((j) => !j.contractorId));
  const clients = $derived(isAdmin ? store.clients : scopedClients());
  const invoices = $derived(isAdmin ? store.invoices : scopedInvoices());
  const clientById = $derived(new Map(clients.map((c) => [c.id, c])));
  const loading = $derived(store.loadState === 'loading');

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(id);
  });

  const today = $derived(todayISO());
  const byTime = (a, b) => String(a.time || '').localeCompare(String(b.time || ''));
  const todays = $derived(jobs.filter((j) => j.date === today).sort(byTime));
  const doneJobs = $derived(todays.filter(isJobDone));
  const nextJob = $derived(todays.find((j) => !isJobDone(j)) || null);
  const total = (list) => list.reduce((s, j) => s + (Number(j.total) || 0), 0);
  const boardTotal = $derived(total(todays));
  const collected = $derived(total(doneJobs));

  const weekEnd = $derived(isoOffsetDays(todayISO(), 6));
  // Tomorrow, for the "lock in tomorrow" row (opens the Tomorrow board).
  const tomorrowISO = $derived(isoOffsetDays(todayISO(), 1));
  const tomorrowJobs = $derived(jobs.filter((j) => String(j.date || '').slice(0, 10) === tomorrowISO && !isJobDone(j) && j.status !== 'cancelled'));
  const tomorrowToConfirm = $derived(tomorrowJobs.filter((j) => j.status !== 'confirmed').length);
  const weekTotal = $derived(total(jobs.filter((j) => j.date >= today && j.date <= weekEnd)));
  const unpaid = $derived(invoices.filter((i) => !isInvoicePaid(i)));
  const owed = $derived(unpaid.reduce((s, i) => s + (Number(invoiceBalance(i)) || 0), 0));

  const firstName = $derived(String(viewerName() || '').trim().split(/\s+/)[0] || '');
  const hour = $derived(new Date(now).getHours());
  const hello = $derived(hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening');
  const dateLine = $derived(
    new Date(now).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
  );
  const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
  const stopWord = $derived(
    todays.length < words.length ? words[todays.length] : String(todays.length)
  );
  const subline = $derived(
    todays.length === 0
      ? 'Nothing booked today.'
      : `${stopWord} ${todays.length === 1 ? 'stop' : 'stops'}, ${money(boardTotal)} on the board.`
  );

  const fmt12 = (t) => {
    if (!t) return 'Any time';
    const [h, m] = String(t).split(':').map(Number);
    const hh = ((h + 11) % 12) + 1;
    return m ? `${hh}:${String(m).padStart(2, '0')}` : `${hh}`;
  };
  const ampm = (t) => (t ? (Number(String(t).split(':')[0]) >= 12 ? 'pm' : 'am') : '');
  const initials = (name) =>
    String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const clientOf = (j) => clientById.get(j.clientId) || null;
  const nameOf = (j) => j.clientName || clientOf(j)?.name || 'Client';
  const crewOf = (j) => (Array.isArray(j.cleaner) ? j.cleaner.join(', ') : j.cleaner) || 'Unassigned';
  const stateOf = (j) => (isJobDone(j) ? 'done' : j === nextJob ? 'now' : '');

  const routeFill = $derived(
    todays.length ? Math.min(100, ((doneJobs.length + (nextJob ? 0.5 : 0)) / todays.length) * 100) : 0
  );

  const nextClient = $derived(nextJob ? clientOf(nextJob) : null);
  const nextAddress = $derived(nextJob?.address || nextClient?.address || '');
  const nextPhone = $derived(nextClient?.phone || '');
  const nextNote = $derived(nextJob?.notes || nextClient?.notes || '');
  const mapsHref = $derived(
    nextAddress ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(nextAddress)}` : ''
  );

  const todos = $derived.by(() => {
    const list = [];
    const unsent = unpaid.filter((i) => !i.sentAt && !i.sent);
    if (unsent[0])
      list.push({ label: `Send invoice to ${unsent[0].clientName || 'client'}`, meta: money(invoiceBalance(unsent[0])), go: () => openInvoice(unsent[0].id) });
    const accepted = (store.quotes || []).filter((q) => q.status === 'accepted' && !q.jobId);
    if (accepted[0])
      list.push({ label: `Book ${accepted[0].clientName || 'client'}: quote accepted`, meta: 'Quote', go: () => openQuote(accepted[0].id) });
    const fresh = (isAdmin ? store.leads || [] : []).filter((l) => !l.status || l.status === 'new');
    if (fresh[0])
      list.push({ label: `Reply to ${fresh[0].name || 'new lead'}`, meta: 'New lead', go: () => openLead(fresh[0].id) });
    const late = unpaid.filter((i) => i.dueDate && i.dueDate < today);
    if (late.length)
      list.push({ label: `Chase ${late.length} late ${late.length === 1 ? 'invoice' : 'invoices'}`, meta: money(late.reduce((s, i) => s + (Number(invoiceBalance(i)) || 0), 0)), go: () => navigate('/money') });
    return list.slice(0, 5);
  });
  // Ticked to-dos stay ticked for the day on this device (they reset tomorrow).
  const TICK_KEY = 'crewdocket.todayTicks.' + todayISO();
  let checked = $state((() => { try { return JSON.parse(localStorage.getItem(TICK_KEY) || '{}'); } catch { return {}; } })());
  $effect(() => { try { localStorage.setItem(TICK_KEY, JSON.stringify(checked)); } catch { /* private mode */ } });
  const doneCount = $derived(todos.filter((t) => checked[t.label]).length);
</script>

<div class="v2 rise">
  <VerifyEmailHint />
  <InstallHint />
  <header class="hero">
    <div>
      <p class="eyebrow keep"><Icon name="sun" size={14} />{dateLine}</p>
      <h1>{hello}{firstName ? `, ${firstName}` : ''}.<br /><span class="m">{subline}</span></h1>
    </div>
    <dl class="kpis">
      <div class="kpi"><dt>Collected today</dt><dd class="num">{money(collected)}</dd></div>
      <div class="kpi"><dt>Next 7 days</dt><dd class="num">{money(weekTotal)}</dd></div>
      {#if isAdmin}<div class="kpi"><dt>Owed</dt><dd class="num">{money(owed)}</dd></div>{/if}
    </dl>
  </header>

  <button class="ask" onclick={() => navigate('/tell')}>
    <span class="spark"><Icon name="sparkle" size={16} /></span>
    Tell CrewDocket what to do…
    <kbd>/</kbd>
  </button>

  {#if isAdmin && tomorrowJobs.length}
    <button type="button" class="tmrw" onclick={() => window.dispatchEvent(new CustomEvent('open:nightboard'))}>
      <Icon name="calendar" size={16} />
      <span class="grow"><b>Tomorrow · {tomorrowJobs.length} {tomorrowJobs.length === 1 ? 'stop' : 'stops'}</b>{tomorrowToConfirm ? ` · ${tomorrowToConfirm} to confirm` : ' · all confirmed'}</span>
      <Icon name="arrow-right" size={14} />
    </button>
  {/if}

  {#if loading}
    <div class="card skel" aria-busy="true">Loading your day…</div>
  {:else if todays.length}
    <section class="card" aria-labelledby="route-h">
      <div class="head">
        <h2 id="route-h">Today's route</h2>
        <span class="pill"><i></i>{doneJobs.length} of {todays.length} done · {money(collected)} in</span>
      </div>
      <ol class="route">
        <li class="track" aria-hidden="true"><i style="width:{routeFill}%"></i></li>
        {#each todays as j, i (j.id)}
          <li>
            <button class="stop {stateOf(j)}" onclick={() => openJob(j.id)}>
              <span class="dot">{#if isJobDone(j)}<Icon name="check" size={14} />{:else}{i + 1}{/if}</span>
              <b class="num">{j.time ? `${fmt12(j.time)}${ampm(j.time)}` : 'Any'}</b>
              <span>{nameOf(j).split(' ')[0]}</span>
            </button>
          </li>
        {/each}
      </ol>
    </section>
  {/if}

  <div class="grid2">
    {#if nextJob}
      <section class="card next" aria-labelledby="next-h">
        <div class="head">
          <p class="tag" id="next-h"><i></i>Next stop · {fmt12(nextJob.time)} {ampm(nextJob.time)}</p>
          <span class="sub sm">{crewOf(nextJob)}</span>
        </div>
        <div class="who">
          <span class="av">{initials(nameOf(nextJob))}</span>
          <div class="grow"><b>{nameOf(nextJob)}</b><span>{nextAddress || nextJob.service || 'No address on file'}</span></div>
          <span class="amt big-amt num">{money(nextJob.total)}</span>
        </div>
        <div class="eta">
          <div><span>Service</span><b>{nextJob.service || 'Job'}</b></div>
          <div><span>Time</span><b class="num">{fmt12(nextJob.time)} {ampm(nextJob.time)}</b></div>
          <div><span>Crew</span><b>{crewOf(nextJob)}</b></div>
        </div>
        {#if nextNote}
          <p class="note-in"><span>{nextNote}</span></p>
        {/if}
        <div class="acts">
          {#if mapsHref}<a class="btn p lg" href={mapsHref} target="_blank" rel="noopener"><Icon name="map-pin" size={16} />Navigate</a>{/if}
          {#if nextPhone}<a class="btn lg" href="tel:{nextPhone}"><Icon name="phone" size={16} />Call</a>
            <a class="btn lg" href="sms:{nextPhone}"><Icon name="messages" size={16} />Text</a>{/if}
          <button class="btn lg" onclick={() => openJob(nextJob.id)}>Open job</button>
        </div>
      </section>
    {:else if !loading}
      <section class="card next empty">
        <p class="tag"><i></i>{todays.length ? 'All done for today' : 'Clear day'}</p>
        <b class="empty-h">{todays.length ? 'Every stop is finished. Nice work.' : 'Nothing on the board today.'}</b>
        <div class="acts">
          <button class="btn p lg" onclick={() => navigate('/schedule')}><Icon name="calendar" size={16} />Open schedule</button>
          {#if todays.length}<button class="btn lg" onclick={() => navigate('/money')}>Send invoices</button>{/if}
        </div>
      </section>
    {/if}

    {#if isAdmin}
      <section class="card" aria-labelledby="todo-h">
        <div class="head"><h2 id="todo-h">Before you leave</h2><span class="sub sm num">{doneCount} of {todos.length}</span></div>
        <div class="prog"><i style="width:{todos.length ? (doneCount / todos.length) * 100 : 0}%"></i></div>
        {#each todos as t (t.label)}
          <div class="todo" class:ok={checked[t.label]}>
            <button class="chk" aria-pressed={!!checked[t.label]} aria-label="Mark done: {t.label}"
              onclick={() => (checked = { ...checked, [t.label]: !checked[t.label] })}><Icon name="check" size={12} /></button>
            <button class="grow todo-l" onclick={t.go}><b>{t.label}</b></button>
            <span class="sub sm">{t.meta}</span>
          </div>
        {:else}
          <p class="sub sm caught">You're all caught up.</p>
        {/each}
      </section>
    {/if}
  </div>

  {#if todays.length}
    <section class="card" aria-labelledby="all-h">
      <div class="head"><h2 id="all-h">All jobs today</h2><span class="sub sm">Tap any job for details</span></div>
      <div class="list">
        {#each todays as j (j.id)}
          <button class="job" onclick={() => openJob(j.id)}>
            <span class="time num">{fmt12(j.time)}</span>
            <span class="av">{initials(nameOf(j))}</span>
            <span class="grow"><b>{nameOf(j)}</b><span>{j.service || 'Job'} · {crewOf(j)}</span></span>
            {#if isJobDone(j)}<span class="pill wide"><i></i>Done</span>
            {:else if j === nextJob}<span class="pill wide"><i></i>Next up</span>
            {:else}<span class="pill g wide">Later</span>{/if}
            <span class="amt num">{money(j.total)}</span>
          </button>
        {/each}
      </div>
    </section>
  {/if}
</div>

<style>
  .tmrw { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 48px; padding: 10px 14px; border: 1px solid var(--v2-line); border-radius: var(--r-lg); background: var(--v2-bg); color: var(--v2-ink); font: inherit; font-size: 14px; text-align: left; cursor: pointer; box-shadow: var(--v2-sh1); }
  .tmrw .grow { flex: 1; min-width: 0; color: var(--v2-mute); }
  .tmrw b { color: var(--v2-ink); font-weight: 600; }
</style>
