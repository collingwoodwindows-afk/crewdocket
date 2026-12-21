<script>
  // The day as it will be worked: booked jobs and moves still waiting on a card,
  // in time order, the dollars against what a crew can do, and clashes in red.
  // One tap asks HQ to draft the arrival texts for that day.
  import Icon from '../lib/Icon.svelte';
  import { hq, say } from '../lib/hq.svelte.js';
  import { dayPlan, addDays, shortDate, longDate, clock, money } from '../lib/logic.js';

  const read = () => new URLSearchParams(location.hash.split('?')[1] || '').get('day');
  let day = $state(read() || addDays(hq.today, 1));
  const days = $derived(Array.from({ length: 7 }, (_, i) => addDays(hq.today, i)));
  const cap = $derived(Number(hq.settings?.dayCap) || 1200);
  const plan = $derived(dayPlan(hq.jobs, hq.approvals, day, cap));
  const pct = $derived(Math.min(100, Math.round((plan.total / plan.cap) * 100)));
  const countFor = (d) => dayPlan(hq.jobs, hq.approvals, d, cap).count;
  let open = $state(null);
  let asked = $state('');
  let err = $state('');
  const PEND = { arriving: 'Moving here, waiting for you', moving: 'New time, waiting for you', leaving: 'Moving off this day, waiting for you', cancel: 'Cancelling, waiting for you' };

  async function ask(kind) {
    err = '';
    const d = `${longDate(day)} (${day})`;
    const q = kind === 'arrival'
      ? `Draft arrival-window texts for everyone booked on ${d} who hasn't already been told a time, as one batch. Use each job's time with a one-hour window, and skip anyone who texted STOP.`
      : `Look at ${d}: is the day realistic for the crew (times, driving, total vs $${cap})? Suggest changes as cards if something should move.`;
    try { await say(q); asked = kind; } catch { err = 'Couldn’t reach HQ. Check your signal.'; }
  }
</script>

<div class="screen">
  <header class="hd"><div><p>{longDate(day)}</p><h1>Plan</h1></div></header>

  <nav class="days" aria-label="Day">
    {#each days as d (d)}
      <button type="button" class:on={d === day} aria-pressed={d === day} onclick={() => { day = d; open = null; asked = ''; }}>
        <span>{d === hq.today ? 'Today' : d === addDays(hq.today, 1) ? 'Tmrw' : shortDate(d).slice(0, 3)}</span>
        <b class="mono">{Number(d.slice(8))}</b>
        <i class:has={countFor(d) > 0}>{countFor(d) ? `${countFor(d)} job${countFor(d) > 1 ? 's' : ''}` : '–'}</i>
      </button>
    {/each}
  </nav>

  <section class="load" class:over={plan.over}>
    <div class="load-h">
      <b class="fig">{money(plan.total)}</b>
      <span>of {money(plan.cap)} a crew can do{plan.total !== plan.booked ? ` · ${money(plan.booked)} booked, the rest waiting on you` : ''}</span>
    </div>
    <div class="bar" role="meter" aria-valuemin="0" aria-valuemax={plan.cap} aria-valuenow={plan.total} aria-label="Day load"><span style="width:{pct}%"></span></div>
    {#if plan.over}<p class="warn"><Icon name="alert" size={14} />Over one crew’s day by {money(plan.total - plan.cap)}. Split crews or move a job.</p>{/if}
  </section>

  {#if !hq.loaded.jobs}
    <div class="list"><p class="empty">Loading jobs…</p></div>
  {:else if plan.rows.length === 0}
    <div class="list"><p class="empty">Nothing booked {day === hq.today ? 'today' : 'this day'}.</p></div>
  {:else}
    <ol class="tl">
      {#each plan.rows as r (r.id)}
        <li class:off={r.off || r.pending === 'leaving' || r.pending === 'cancel'} class:pend={!!r.pending} class:clash={r.clash}>
          <button type="button" class="jr" aria-expanded={open === r.id} onclick={() => (open = open === r.id ? null : r.id)}>
            <span class="tm mono">{clock(r.time) || '—'}</span>
            <span class="who"><b>{r.client}</b><small>{[r.service, r.crew].filter(Boolean).join(' · ') || 'Job'}</small></span>
            <b class="fig amt">{money(r.total)}</b>
          </button>
          {#if r.pending}<p class="flag pendf">{PEND[r.pending]}</p>{/if}
          {#if r.clash}<p class="flag clashf"><Icon name="alert" size={12} />Same time as another job</p>{/if}
          {#if r.off && !r.pending}<p class="flag">Cancelled</p>{/if}
          {#if open === r.id}
            <div class="more">
              <p><b>Status:</b> {r.status}{r.crew ? ` · ${r.crew}` : ''}</p>
              {#if r.notes}<p>{r.notes}</p>{/if}
              {#if r.pending}<a href="#/approvals">See the card in Approvals</a>{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ol>
  {/if}

  {#if plan.count}
    <div class="acts">
      <button class="btn btn-go btn-wide" type="button" disabled={asked === 'arrival'} onclick={() => ask('arrival')}><Icon name="send" size={16} />{asked === 'arrival' ? 'HQ is drafting them…' : 'Draft arrival texts'}</button>
      <button class="btn" type="button" disabled={asked === 'check'} onclick={() => ask('check')}>{asked === 'check' ? 'Checking…' : 'Check the day'}</button>
    </div>
    {#if asked}<p class="muted note">The cards will land in Approvals in about a minute.</p>{/if}
  {/if}
  {#if err}<p class="err" role="alert">{err}</p>{/if}
</div>

<style>
  .days { display: grid; grid-template-columns: repeat(7, 1fr); gap: 6px; }
  .days button { position: relative; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 8px 0; border-radius: var(--radius-md); border: 1px solid var(--line); background: var(--surface); color: var(--ink-muted); font: inherit; cursor: pointer; min-height: 64px; }
  .days button span { font-size: 11px; line-height: 14px; font-weight: 600; }
  .days button b { font-size: 17px; line-height: 22px; color: var(--ink); font-weight: 600; }
  .days button.on { border-color: var(--bay); background: var(--bay-soft); color: var(--bay); }
  .days i { font-style: normal; font-size: 10px; line-height: 13px; color: var(--ink-muted); opacity: .55; }
  .days i.has { opacity: 1; font-weight: 600; }
  .days button.on i { color: var(--bay); }
  .load { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); padding: var(--space-4); display: flex; flex-direction: column; gap: 10px; }
  .load-h { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
  .load-h b { font-size: 28px; line-height: 32px; font-weight: 600; }
  .load-h span { font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .bar { height: 8px; border-radius: 4px; background: var(--surface-raised); overflow: hidden; }
  .bar span { display: block; height: 100%; background: var(--bay); border-radius: 4px; }
  .over .bar span { background: var(--buzz); }
  .warn { margin: 0; display: flex; align-items: center; gap: 6px; font-size: 13px; line-height: 18px; font-weight: 600; color: var(--buzz); }
  .tl { list-style: none; margin: 0; padding: 0; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); overflow: hidden; }
  .tl li { position: relative; border-bottom: 1px solid var(--line); padding-bottom: 2px; }
  .tl li::before { content: ''; position: absolute; left: 96px; top: 0; bottom: 0; width: 2px; background: var(--line); }
  .tl li::after { content: ''; position: absolute; left: 92px; top: 19px; width: 10px; height: 10px; border-radius: 50%; background: var(--bay); box-shadow: 0 0 0 3px var(--surface); }
  .tl li.pend::after { background: var(--agent); }
  .tl li.off::after { background: var(--ink-muted); }
  .tl li.clash::after { background: var(--danger); }
  .tl li:last-child { border-bottom: 0; }
  .tl li.pend { background: repeating-linear-gradient(135deg, transparent 0 10px, color-mix(in srgb, var(--agent) 6%, transparent) 10px 20px); }
  .tl li.off .who b, .tl li.off .amt { text-decoration: line-through; color: var(--ink-muted); }
  .tl li.clash { box-shadow: inset 3px 0 0 var(--danger); }
  .jr { width: 100%; display: grid; grid-template-columns: 74px 1fr auto; column-gap: 28px; align-items: start; row-gap: 0; padding: 12px 16px 6px; background: none; border: 0; color: var(--ink); font: inherit; text-align: left; cursor: pointer; min-height: var(--target); }
  .tm { font-size: 13px; line-height: 22px; color: var(--ink-muted); }
  .who { display: flex; flex-direction: column; min-width: 0; }
  .who b { font-weight: 600; }
  .who small { font-size: 13px; line-height: 18px; color: var(--ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .amt { font-weight: 600; }
  .flag { margin: 0 16px 8px 118px; display: flex; align-items: center; gap: 6px; font-size: 12px; line-height: 16px; font-weight: 600; color: var(--ink-muted); }
  .pendf { color: var(--agent); }
  .clashf { color: var(--danger); }
  .more { margin: 0 16px 12px 118px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .more p { margin: 0; }
  .more b { color: var(--ink); font-weight: 600; }
  .more a { color: var(--bay); font-weight: 600; }
  .acts { display: flex; gap: 8px; }
  .note { margin: 0; font-size: 13px; line-height: 18px; text-align: center; }
  .err { margin: 0; color: var(--danger); font-size: 13px; }
</style>
