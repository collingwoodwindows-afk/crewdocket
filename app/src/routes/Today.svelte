<script>
  import { money, todayISO, isoOffsetDays, invoiceDue } from '../lib/format.js';
  import { isInvoicePaid, isJobDone } from '../lib/pay.js';
  import { store, scopedJobs, scopedInvoices, scopedClients, viewerName, canManage } from '../lib/store.svelte.js';
  import { openJob, openInvoice, openLead, openQuote } from '../lib/drills.svelte.js';
  import { navigate } from '../lib/router.svelte.js';
  import Icon from '../lib/Icon.svelte';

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

  const weekEnd = $derived(isoOffsetDays(6));
  const weekTotal = $derived(total(jobs.filter((j) => j.date >= today && j.date <= weekEnd)));
  const unpaid = $derived(invoices.filter((i) => !isInvoicePaid(i)));
  const owed = $derived(unpaid.reduce((s, i) => s + (Number(invoiceDue(i)) || 0), 0));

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
      list.push({ label: `Send invoice to ${unsent[0].clientName || 'client'}`, meta: money(invoiceDue(unsent[0])), go: () => openInvoice(unsent[0].id) });
    const accepted = (store.quotes || []).filter((q) => q.status === 'accepted' && !q.jobId);
    if (accepted[0])
      list.push({ label: `Book ${accepted[0].clientName || 'client'}: quote accepted`, meta: 'Quote', go: () => openQuote(accepted[0].id) });
    const fresh = (isAdmin ? store.leads || [] : []).filter((l) => !l.status || l.status === 'new');
    if (fresh[0])
      list.push({ label: `Reply to ${fresh[0].name || 'new lead'}`, meta: 'New lead', go: () => openLead(fresh[0].id) });
    const late = unpaid.filter((i) => i.dueDate && i.dueDate < today);
    if (late.length)
      list.push({ label: `Chase ${late.length} late ${late.length === 1 ? 'invoice' : 'invoices'}`, meta: money(late.reduce((s, i) => s + (Number(invoiceDue(i)) || 0), 0)), go: () => navigate('/invoices') });
    return list.slice(0, 5);
  });
  let checked = $state({});
  const doneCount = $derived(todos.filter((t) => checked[t.label]).length);
</script>

<div class="v2 rise">
  <header class="hero">
    <div>
      <p class="eyebrow"><Icon name="sun" size={14} />{dateLine}</p>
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
          <button class="btn p lg" onclick={() => navigate('/calendar')}><Icon name="calendar" size={16} />Open schedule</button>
          {#if todays.length}<button class="btn lg" onclick={() => navigate('/invoices')}>Send invoices</button>{/if}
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
  .v2 { display: flex; flex-direction: column; gap: 20px; max-width: 1080px; padding: 32px 32px 48px; }
  .eyebrow { font-size: 12px; font-weight: 600; color: var(--v2-brand); text-transform: uppercase; letter-spacing: .09em; display: flex; align-items: center; gap: 8px; margin: 0; }
  h1 { font-size: 36px; line-height: 1.08; letter-spacing: -.03em; font-weight: 600; margin: 8px 0 0; text-wrap: balance; color: var(--v2-ink); }
  h1 .m { color: var(--v2-mute); }
  h2 { font-size: 15px; font-weight: 600; letter-spacing: -.01em; margin: 0; color: var(--v2-ink); }
  .sub { color: var(--v2-mute); } .sm { font-size: 12px; }
  .num { font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
  .head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .hero { display: flex; justify-content: space-between; align-items: flex-end; gap: 24px; flex-wrap: wrap; }
  .kpis { display: flex; gap: 28px; margin: 0; }
  .kpi dt { font-size: 12px; color: var(--v2-mute); font-weight: 500; }
  .kpi dd { font-size: 24px; font-weight: 600; margin: 0; color: var(--v2-ink); }

  .card { background: var(--v2-bg); border: 1px solid var(--v2-line); border-radius: 18px; padding: 20px; box-shadow: var(--v2-sh2); }
  .skel { color: var(--v2-mute); }
  .grid2 { display: grid; grid-template-columns: 1.55fr 1fr; gap: 16px; align-items: start; }
  .grid2 > :only-child { grid-column: 1 / -1; }

  .pill { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; padding: 3px 10px; border-radius: 999px; background: var(--v2-brand-soft); color: var(--v2-brand-ink); white-space: nowrap; }
  .pill.g { background: var(--v2-soft); color: var(--v2-mute); border: 1px solid var(--v2-line); }
  .pill i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }

  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; border: 1px solid var(--v2-line); background: var(--v2-bg); color: var(--v2-ink); border-radius: 11px; padding: 8px 14px; font: inherit; font-weight: 600; font-size: 13px; box-shadow: var(--v2-sh1); transition: transform .12s, box-shadow .2s; white-space: nowrap; text-decoration: none; cursor: pointer; }
  .btn:hover { box-shadow: var(--v2-sh2); } .btn:active { transform: scale(.97); }
  .btn.p { background: var(--v2-brand); border-color: transparent; color: var(--v2-on-brand, #fff); box-shadow: 0 1px 0 rgba(255,255,255,.25) inset, 0 8px 20px -8px color-mix(in srgb, var(--v2-brand) 70%, transparent); }
  .btn.lg { padding: 13px 16px; border-radius: 14px; font-size: 14px; flex: 1; }

  .av { width: 38px; height: 38px; border-radius: 12px; display: grid; place-items: center; font-size: 12px; font-weight: 700; flex-shrink: 0; color: var(--v2-ink-2); background: linear-gradient(145deg, var(--v2-soft), var(--v2-line)); border: 1px solid var(--v2-line); }
  .grow { flex: 1; min-width: 0; display: block; text-align: left; }
  .grow b { display: block; font-weight: 600; color: var(--v2-ink); }
  .grow > span { font-size: 13px; color: var(--v2-mute); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block; }

  .ask { display: flex; align-items: center; gap: 12px; padding: 14px 16px; border-radius: 16px; border: 1px solid var(--v2-line); background: var(--v2-bg); color: var(--v2-mute); box-shadow: var(--v2-sh2); width: 100%; text-align: left; font: inherit; font-size: 14px; cursor: pointer; transition: border-color .2s; }
  .ask:hover { border-color: color-mix(in srgb, var(--v2-brand) 40%, var(--v2-line)); }
  .ask .spark { width: 30px; height: 30px; border-radius: 10px; display: grid; place-items: center; background: var(--v2-brand-soft); color: var(--v2-brand); }
  .ask kbd { margin-left: auto; font: 11px ui-monospace, monospace; border: 1px solid var(--v2-line); border-bottom-width: 2px; border-radius: 6px; padding: 1px 6px; background: var(--v2-bg); }

  .route { position: relative; display: flex; justify-content: space-between; padding: 22px 4px 2px; margin: 0; list-style: none; }
  .track { position: absolute; left: 28px; right: 28px; top: 36px; height: 4px; border-radius: 4px; background: var(--v2-line); }
  .track i { position: absolute; inset: 0 auto 0 0; border-radius: 4px; background: var(--v2-brand); animation: fill 1.2s .3s cubic-bezier(.2,.7,.2,1) both; }
  .stop { position: relative; display: flex; flex-direction: column; align-items: center; gap: 6px; width: 110px; text-align: center; border: 0; background: none; font: inherit; color: inherit; cursor: pointer; }
  .dot { width: 32px; height: 32px; border-radius: 50%; background: var(--v2-bg); border: 2px solid var(--v2-line); display: grid; place-items: center; font-size: 12px; font-weight: 700; color: var(--v2-mute); transition: transform .2s; box-shadow: var(--v2-sh1); }
  .stop:hover .dot { transform: scale(1.08); }
  .stop.done .dot { background: var(--v2-brand); border-color: var(--v2-brand); color: var(--v2-on-brand, #fff); }
  .stop.now .dot { border-color: var(--v2-brand); color: var(--v2-brand); animation: pulse 1.8s infinite; }
  .stop b { font-size: 13px; font-weight: 600; color: var(--v2-ink); } .stop span:last-child { font-size: 12px; color: var(--v2-mute); }

  .next { display: flex; flex-direction: column; gap: 16px; }
  .tag { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; color: var(--v2-brand); margin: 0; }
  .tag i { width: 8px; height: 8px; border-radius: 50%; background: var(--v2-brand); animation: pulse 1.8s infinite; }
  .who { display: flex; align-items: center; gap: 14px; }
  .who b { font-size: 20px; letter-spacing: -.02em; }
  .amt { font-weight: 600; font-size: 15px; color: var(--v2-ink); }
  .big-amt { font-size: 20px; }
  .eta { display: grid; grid-template-columns: repeat(3, 1fr); border: 1px solid var(--v2-line); border-radius: 14px; overflow: hidden; }
  .eta div { padding: 10px 14px; border-left: 1px solid var(--v2-line); min-width: 0; }
  .eta div:first-child { border-left: 0; }
  .eta span { display: block; font-size: 11px; color: var(--v2-mute); font-weight: 500; text-transform: uppercase; letter-spacing: .06em; }
  .eta b { font-size: 15px; font-weight: 600; color: var(--v2-ink); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .note-in { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; color: var(--v2-ink-2); background: var(--v2-warn-soft); border-radius: 12px; padding: 10px 12px; margin: 0; }
  .note-in :global(svg) { color: var(--v2-warn); flex-shrink: 0; margin-top: 1px; }
  .acts { display: flex; gap: 8px; flex-wrap: wrap; }
  .empty-h { font-size: 20px; font-weight: 600; letter-spacing: -.02em; color: var(--v2-ink); }

  .prog { height: 6px; border-radius: 6px; background: var(--v2-line); overflow: hidden; margin: 12px 0 4px; }
  .prog i { display: block; height: 100%; background: var(--v2-brand); border-radius: 6px; transition: width .4s; }
  .todo { display: flex; align-items: center; gap: 12px; padding: 11px 0; }
  .todo + .todo { box-shadow: 0 -1px 0 var(--v2-line); }
  .chk { width: 20px; height: 20px; border-radius: 7px; border: 1.5px solid color-mix(in srgb, var(--v2-mute) 50%, transparent); flex-shrink: 0; display: grid; place-items: center; background: none; color: var(--v2-on-brand, #fff); padding: 0; cursor: pointer; transition: .2s; }
  .chk :global(svg) { opacity: 0; transform: scale(.5); transition: .2s; }
  .todo.ok .chk { background: var(--v2-brand); border-color: var(--v2-brand); }
  .todo.ok .chk :global(svg) { opacity: 1; transform: none; }
  .todo-l { border: 0; background: none; padding: 0; font: inherit; cursor: pointer; }
  .todo-l b { font-weight: 500; }
  .todo.ok .todo-l b { color: var(--v2-mute); text-decoration: line-through; }
  .caught { margin: 12px 0 0; }

  .list { margin-top: 6px; }
  .job { display: flex; align-items: center; gap: 14px; padding: 12px 10px; margin: 0 -10px; border-radius: 12px; border: 0; background: none; width: calc(100% + 20px); text-align: left; font: inherit; color: inherit; cursor: pointer; transition: background .15s; }
  .job:hover { background: var(--v2-soft); }
  .job + .job { box-shadow: 0 -1px 0 var(--v2-line); }
  .time { width: 46px; font-weight: 600; font-size: 13px; color: var(--v2-ink-2); }

  @keyframes fill { from { width: 0; } }
  @keyframes pulse { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--v2-brand) 45%, transparent); } 100% { box-shadow: 0 0 0 12px transparent; } }
  @keyframes rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
  .rise > :global(*) { animation: rise .55s cubic-bezier(.2,.7,.2,1) both; }
  .rise > :global(*:nth-child(2)) { animation-delay: 70ms; }
  .rise > :global(*:nth-child(3)) { animation-delay: 140ms; }
  .rise > :global(*:nth-child(4)) { animation-delay: 210ms; }
  .rise > :global(*:nth-child(5)) { animation-delay: 280ms; }
  @media (prefers-reduced-motion: reduce) { .v2 :global(*) { animation: none !important; transition: none !important; } }

  @media (max-width: 760px) {
    .v2 { padding: 16px 16px 120px; gap: 14px; }
    h1 { font-size: 28px; }
    .kpis { gap: 18px; } .kpi dd { font-size: 19px; }
    .card { padding: 16px; border-radius: 20px; }
    .grid2 { display: flex; flex-direction: column; }
    .route { padding-top: 18px; } .track { top: 32px; left: 20px; right: 20px; }
    .stop { width: 60px; } .stop span:last-child { display: none; }
    .eta div { padding: 9px 10px; }
    .wide, .ask kbd { display: none; }
  }
</style>
