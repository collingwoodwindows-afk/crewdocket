<script>
  import Icon from '../lib/Icon.svelte';
  import { hq } from '../lib/hq.svelte.js';
  import { longDate, jobsOn, bookedTotal, isCancelled, isDone, clock, money, unpaid, sumOwed, macState, addDays, shortDate } from '../lib/logic.js';

  const mac = $derived(macState(hq.status, hq.now));
  const jobs = $derived(jobsOn(hq.jobs, hq.today));
  const upcoming = $derived(hq.jobs.filter((j) => j.date > hq.today && j.date <= addDays(hq.today, 7) && !isCancelled(j)));
  const nextDay = $derived(upcoming.length ? upcoming.map((j) => j.date).sort()[0] : null);
  const owed = $derived(unpaid(hq.invoices, hq.today));
  const urgent = $derived(hq.cards.filter((c) => c.stage === 'cancelled' || c.stage === 'changed').length);
  const agentCards = $derived(hq.approvals.filter((c) => c.status === 'waiting'));
  const n = $derived(hq.cards.length + agentCards.length);
  const names = $derived([...new Set([...agentCards.map((c) => c.text?.name || c.job?.client || c.newJob?.clientName), ...hq.cards.map((c) => c.customer || c.title)].filter(Boolean))]);
</script>

<div class="screen">
  <header class="hd">
    <div><p>{longDate(hq.today)}</p><h1>Today</h1></div>
    {#if hq.loaded.status}
      <a href="#/agents" class="mac mac-{mac.tone}">{#if mac.tone === 'ok'}<span class="live"></span>{:else}<Icon name={mac.tone === 'warn' ? 'alert' : 'laptop'} size={14} />{/if}{mac.short}</a>
    {/if}
  </header>

  {#if hq.loaded.cards && hq.loaded.approvals}
    {#if n > 0}
      <a href="#/approvals" class="need" class:urgent={urgent > 0}>
        <span class="ic"><Icon name="clock" size={20} /></span>
        <span class="t"><b>{n === 1 ? '1 thing needs you' : `${n} things need you`}</b><small>{names.slice(0, 2).join(', ')}{names.length > 2 ? ` and ${names.length - 2} more` : ''}</small></span>
        <Icon name="arrow" size={20} />
      </a>
    {:else}
      <div class="need calm"><span class="ic"><Icon name="check" size={20} /></span><span class="t"><b>Nothing waiting on you</b><small>New texts and bookings will land in Approvals.</small></span></div>
    {/if}
  {/if}

  <section class="sec">
    <div class="sec-h"><h2>Jobs</h2><span>{jobs.filter((j) => !isCancelled(j)).length} today</span></div>
    {#if !hq.loaded.jobs}
      <div class="list"><p class="empty">Loading jobs…</p></div>
    {:else if jobs.length === 0}
      <div class="list"><p class="empty">No jobs today.{#if nextDay} Next: {shortDate(nextDay)}.{/if}</p></div>
    {:else}
      <div class="list">
        {#each jobs as j (j.id)}
          <div class="job" class:off={isCancelled(j)}>
            <span class="tm mono">{clock(j.time) || '–'}</span>
            <b class:strike={isCancelled(j)}>{j.clientName || 'Client'}</b>
            <b class="fig" class:strike={isCancelled(j)}>{money(j.total)}</b>
            <small>{isCancelled(j) ? 'Cancelled' : [j.service, j.cleaner].filter(Boolean).join(' · ')}{isDone(j) && !isCancelled(j) ? ' · Done' : ''}</small>
          </div>
        {/each}
      </div>
    {/if}
    {#if upcoming.length}<p class="muted note">{upcoming.length} more {upcoming.length === 1 ? 'job' : 'jobs'} this week, {money(bookedTotal(upcoming))} booked.</p>{/if}
  </section>

  <section class="sec">
    <div class="sec-h"><h2>Money</h2></div>
    <div class="stats">
      <a class="stat" href="#/money"><span>Booked today</span><strong>{hq.loaded.jobs ? money(bookedTotal(jobs)) : '–'}</strong><small>{jobs.filter((j) => !isCancelled(j)).length} jobs</small></a>
      <a class="stat" href="#/money"><span>Owed to you</span><strong>{hq.loaded.invoices ? money(sumOwed(owed)) : '–'}</strong><small><b class="owe">{owed.length} {owed.length === 1 ? 'invoice' : 'invoices'}</b>{owed[0]?.age != null ? `, oldest ${owed[0].age} days` : ''}</small></a>
    </div>
  </section>

  {#if hq.offline}<p class="muted note">Offline. Showing what was saved on this phone.</p>{/if}
</div>

<style>
  .mac { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; line-height: 16px; font-weight: 600; padding: 6px 10px; border-radius: 999px; margin-bottom: 4px; white-space: nowrap; }
  .mac-ok { color: var(--agent); background: var(--agent-soft); }
  .mac-warn { color: var(--buzz); background: var(--buzz-soft); }
  .mac-off { color: var(--ink-muted); background: var(--surface-raised); }
  .need { display: flex; align-items: center; gap: 12px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); padding: var(--space-4); color: var(--ink); }
  .need.urgent { border-color: var(--buzz); box-shadow: inset 0 3px 0 var(--buzz); }
  .need:not(.calm) { border-color: var(--buzz); }
  .ic { flex: none; width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; background: var(--buzz-soft); color: var(--buzz); }
  .calm .ic { background: var(--bay-soft); color: var(--bay); }
  .t { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .t b { font-size: 17px; line-height: 22px; font-weight: 600; }
  .t small { font-size: 13px; line-height: 18px; color: var(--ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .need :global(svg:last-child) { color: var(--ink-muted); }
  .job { display: grid; grid-template-columns: 64px 1fr auto; gap: 2px 12px; padding: 12px 16px; border-bottom: 1px solid var(--line); min-height: var(--target); }
  .job:last-child { border-bottom: 0; }
  .job.off { opacity: .72; }
  .tm { grid-row: span 2; font-size: 13px; line-height: 22px; color: var(--ink-muted); }
  .job b { font-weight: 600; }
  .job small { grid-column: 2 / span 2; font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .strike { text-decoration: line-through; }
  .note { margin: 0; font-size: 13px; line-height: 18px; }
  a.stat { color: var(--ink); }
</style>
