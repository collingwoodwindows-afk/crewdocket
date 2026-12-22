<script>
  // One thing the agent wants to do. A text can be edited before it goes; a job
  // change shows exactly what moves. Nothing happens until Sam taps.
  import Icon from './Icon.svelte';
  import { swipe } from './swipe.js';
  import { approve, skip, hq } from './hq.svelte.js';
  import { jobLine, money, shortDate, clock, cleanName, cleanTitle, isoDay, addDays } from './logic.js';
  let { card, inGroup = false, body = $bindable(), edit = $bindable() } = $props();
  // The words as they'll go: Sam's edit if he made one, else the draft.
  const words = $derived(body ?? card.text?.body ?? '');
  function toggleEdit() { if (body === undefined) body = card.text?.body || ''; editing = !editing; }

  let editing = $state(false);
  let changing = $state(false);
  // A job card's day and time, as Sam leaves them (defaults: HQ's suggestion).
  const after = $derived(card.kind === 'job_change' ? { date: card.job.after?.date || card.job.before?.date || '', time: card.job.after?.time || card.job.before?.time || '' } : card.kind === 'new_job' ? { date: card.newJob.date, time: card.newJob.time } : null);
  function startChange() { if (!edit) edit = { ...after }; changing = !changing; }
  // What CrewDocket has right now for this job, for the details.
  const now = $derived(card.kind === 'job_change' ? hq.jobs.find((j) => String(j.id) === String(card.job.id)) : null);
  const context = $derived(card.context || card.text?.context || []);
  let busy = $state('');
  let lean = $state(0);   // -1..1 while dragging: which way the card is going
  let error = $state('');
  const jl = $derived(card.kind === 'job_change' ? jobLine(card.job) : null);
  const practice = $derived(card.org === 'hq-rehearsal');
  const label = $derived(card.kind === 'text' ? 'Send' : card.kind === 'lead' ? 'Save' : card.kind === 'new_job' ? 'Book it' : card.job?.after?.status === 'cancelled' ? 'Cancel job' : 'Confirm');

  async function go() {
    busy = 'go'; error = '';
    try { await approve(card, words, edit); } catch { error = 'Didn’t go through. Check your signal and try again.'; busy = ''; }
  }
  async function no() {
    busy = 'skip'; error = '';
    try { await skip(card); } catch { error = 'Couldn’t skip it. Try again.'; busy = ''; }
  }
</script>

<div class="swipe" class:inGroup>
{#if !inGroup}<div class="under" aria-hidden="true" style={`opacity:${Math.min(1, Math.abs(lean) * 2.2)}`}>
  <span class="yes" class:on={lean > 0}><Icon name="check" size={18} />{label}</span>
  <span class="nope" class:on={lean < 0}>Skip</span>
</div>{/if}
<article class:inGroup class:practice use:swipe={{ enabled: !inGroup && !editing && !changing && !busy, onright: go, onleft: no, onmove: (v) => (lean = v) }}>
  <div class="src">
    <Icon name={card.kind === 'text' ? 'text' : 'today'} size={14} />
    <span>{practice ? 'Practice copy' : card.orgName || 'CrewDocket'}</span>
  </div>
  <h3>{cleanTitle(card.title)}</h3>
  {#if card.why}<p class="why">{card.why}</p>{/if}
  {#if card.warn}<p class="warn" role="note">Check this: {card.warn}.</p>{/if}
  {#if context.length || now || card.kind === 'lead'}
    <details class="ctx">
      <summary>{context.length ? 'The conversation' : 'Details'}<Icon name="arrow" size={14} /></summary>
      {#if context.length}
        <div class="thread">
          {#each context as m, i (i)}<p class="b" class:me={m.me}><span>{m.text}</span>{#if m.ts}<small>{shortDate(isoDay(m.ts))} {new Date(m.ts).toLocaleTimeString('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit' }).replace('a.m.', 'am').replace('p.m.', 'pm')}</small>{/if}</p>{/each}
        </div>
      {/if}
      {#if now}
        <p class="fact"><b>In CrewDocket now:</b> {shortDate(now.date)}{now.time ? ', ' + clock(now.time) : ''} · {now.status || 'scheduled'}{now.cleaner ? ' · ' + now.cleaner : ''}{now.total ? ' · ' + money(now.total) : ''}</p>
        {#if now.notes}<p class="fact">{now.notes}</p>{/if}
      {/if}
      {#if card.kind === 'lead' && card.lead?.address}<p class="fact"><b>Address:</b> {card.lead.address}</p>{/if}
    </details>
  {/if}

  {#if card.kind === 'text'}
    <div class="msg">
      <span class="to">To {cleanName(card.text.name)} · {card.text.phone}</span>
      {#if editing}
        <textarea bind:value={body} rows="4" aria-label={`Message to ${card.text.name}`}></textarea>
      {:else}
        <p>{words}</p>
      {/if}
    </div>
  {:else if card.kind === 'job_change'}
    <div class="job">
      <span class="to">{cleanName(card.job.client)} · {card.job.service || 'Job'}{card.job.total ? ' · ' + money(card.job.total) : ''}</span>
      {#if changing}
        <div class="pick">
          <label>Day<input type="date" bind:value={edit.date} min={addDays(isoDay(), -1)} /></label>
          <label>Arrive<input type="time" step="900" bind:value={edit.time} /></label>
        </div>
      {:else}
        <p class="move"><s>{jl.from}</s><Icon name="arrow" size={14} /><b>{card.job.after?.status === 'cancelled' ? 'Cancelled' : edit ? `${shortDate(edit.date)}, ${clock(edit.time)}` : jl.to}</b>{#if edit}<span class="tag">Changed by you</span>{/if}</p>
      {/if}
      {#if jl.status && card.job.after?.status !== 'cancelled'}<span class="tag tag-done"><Icon name="check" size={12} />{jl.status}</span>{/if}
      {#if card.job.after?.note}<span class="note">Note: {card.job.after.note}</span>{/if}
    </div>
  {:else if card.kind === 'lead'}
    <div class="job">
      <span class="to">Lead · {card.lead.name}{card.lead.service ? ' · ' + card.lead.service : ''}</span>
      {#if card.lead.address}<span class="note">{card.lead.address}</span>{/if}
      <p class="move"><s>{card.lead.before}</s><Icon name="arrow" size={14} /><b>{card.lead.after?.status || card.lead.before}</b>{#if card.lead.after?.quote != null}<span class="fig">{money(card.lead.after.quote)} + HST</span>{/if}</p>
      {#if card.lead.after?.note}<span class="note">Note: {card.lead.after.note}</span>{/if}
    </div>
  {:else if card.kind === 'new_job'}
    <div class="job">
      <span class="to">{cleanName(card.newJob.clientName)} · {card.newJob.service}</span>
      {#if changing}
        <div class="pick">
          <label>Day<input type="date" bind:value={edit.date} /></label>
          <label>Arrive<input type="time" step="900" bind:value={edit.time} /></label>
        </div>
      {:else}
        <p class="move"><b>{shortDate((edit || card.newJob).date)}, {clock((edit || card.newJob).time)}</b><span class="fig">{money(card.newJob.total)}</span></p>
      {/if}
      {#if card.newJob.notes}<span class="note">{card.newJob.notes}</span>{/if}
    </div>
  {/if}


  {#if error}<p class="err" role="alert">{error}</p>{/if}
  {#if !inGroup}
    <div class="acts">
      <button class="btn btn-go btn-wide" type="button" disabled={!!busy} onclick={go}><Icon name="check" size={16} />{busy === 'go' ? 'On its way…' : label}</button>
      {#if card.kind === 'text'}<button class="btn" type="button" disabled={!!busy} onclick={toggleEdit}>{editing ? 'Done' : 'Edit'}</button>{/if}
      {#if (card.kind === 'job_change' && card.job.after?.status !== 'cancelled') || card.kind === 'new_job'}<button class="btn" type="button" disabled={!!busy} onclick={startChange}>{changing ? 'Done' : 'Change'}</button>{/if}
      <button class="btn btn-plain" type="button" disabled={!!busy} onclick={no}>Skip</button>
    </div>
  {:else if card.kind === 'text'}
    <div class="links"><button class="lnk" type="button" onclick={toggleEdit}>{editing ? 'Done editing' : 'Edit the text'}</button></div>
  {:else if (card.kind === 'job_change' && card.job.after?.status !== 'cancelled') || card.kind === 'new_job'}
    <div class="links"><button class="lnk" type="button" onclick={startChange}>{changing ? 'Done' : 'Change the day or time'}</button></div>
  {/if}
</article>
</div>

<style>
  .swipe { position: relative; }
  .swipe:not(.inGroup) > article { position: relative; z-index: 1; }
  .under { position: absolute; inset: 0; border-radius: var(--radius-lg); display: flex; align-items: center; justify-content: space-between; padding: 0 22px; font-weight: 650; font-size: 15px; pointer-events: none; }
  .under span { display: inline-flex; align-items: center; gap: 6px; opacity: 0; transition: opacity .12s; }
  .under .on { opacity: 1; }
  .under .yes { color: var(--bay); }
  .under .nope { color: var(--ink-muted); }
  article { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); box-shadow: var(--edge); padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-3); }
  article.inGroup { border: 0; border-radius: 0; padding: 0; background: none; }
  article.practice:not(.inGroup) { border-style: dashed; }
  .src { display: flex; align-items: center; gap: 8px; font-size: 12px; line-height: 16px; color: var(--ink-muted); }
  h3 { margin: 0; font-size: 17px; line-height: 22px; font-weight: 600; }
  .why { margin: -6px 0 0; font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .warn { margin: 0; padding: 8px 12px; border-radius: var(--radius-md); background: var(--buzz-soft); color: var(--buzz); font-size: 13px; line-height: 18px; font-weight: 600; }
  .msg, .job { background: var(--surface-raised); border-radius: var(--radius-md); padding: var(--space-3); display: flex; flex-direction: column; gap: 6px; }
  .to { font-size: 12px; line-height: 16px; color: var(--ink-muted); }
  .msg p { margin: 0; white-space: pre-wrap; }
  textarea { width: 100%; min-height: 96px; resize: vertical; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); font: inherit; font-size: 16px; line-height: 22px; padding: 10px; }
  .move { margin: 0; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .move s { color: var(--ink-muted); }
  .move :global(svg) { color: var(--ink-muted); }
  .move b { font-weight: 600; }
  .note { font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .job .tag { align-self: flex-start; }
  .err { margin: 0; color: var(--danger); font-size: 13px; line-height: 18px; }
  .acts { display: flex; gap: 8px; }
  .links { display: flex; gap: 16px; margin-top: -4px; }
  .lnk { border: 0; background: none; padding: 4px 0; color: var(--bay); font: inherit; font-size: 13px; line-height: 18px; font-weight: 600; cursor: pointer; }
  .pick { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .pick label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; line-height: 16px; color: var(--ink-muted); }
  .pick input { min-height: 44px; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); font: inherit; font-size: 16px; padding: 8px 10px; }
  .ctx { margin-top: -4px; }
  .ctx summary { list-style: none; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 13px; line-height: 18px; font-weight: 600; color: var(--ink-muted); min-height: 32px; }
  .ctx summary::-webkit-details-marker { display: none; }
  .ctx summary :global(svg) { transform: rotate(90deg); transition: transform .15s; }
  .ctx[open] summary :global(svg) { transform: rotate(-90deg); }
  .thread { display: flex; flex-direction: column; gap: 6px; margin: 6px 0 4px; }
  .b { margin: 0; align-self: flex-start; max-width: 88%; background: var(--surface-raised); border-radius: 14px 14px 14px 4px; padding: 7px 11px; display: flex; flex-direction: column; gap: 2px; font-size: 14px; line-height: 19px; }
  .b.me { align-self: flex-end; background: var(--bay-soft); border-radius: 14px 14px 4px 14px; }
  .b small { font-size: 11px; line-height: 14px; color: var(--ink-muted); }
  .fact { margin: 6px 0 0; font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .fact b { color: var(--ink); font-weight: 600; }
</style>
