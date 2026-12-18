<script>
  // One thing the agent wants to do. A text can be edited before it goes; a job
  // change shows exactly what moves. Nothing happens until Sam taps.
  import Icon from './Icon.svelte';
  import { approve, skip, hq } from './hq.svelte.js';
  import { jobLine, money, shortDate, clock } from './logic.js';
  let { card, inGroup = false, body = $bindable() } = $props();
  // The words as they'll go: Sam's edit if he made one, else the draft.
  const words = $derived(body ?? card.text?.body ?? '');
  function toggleEdit() { if (body === undefined) body = card.text?.body || ''; editing = !editing; }

  let editing = $state(false);
  let busy = $state('');
  let error = $state('');
  const jl = $derived(card.kind === 'job_change' ? jobLine(card.job) : null);
  const practice = $derived(card.org === 'hq-rehearsal');
  const label = $derived(card.kind === 'text' ? 'Send' : card.kind === 'lead' ? 'Save' : card.kind === 'new_job' ? 'Book it' : card.job?.after?.status === 'cancelled' ? 'Cancel job' : 'Confirm');

  async function go() {
    busy = 'go'; error = '';
    try { await approve(card, words); } catch { error = 'Didn’t go through. Check your signal and try again.'; busy = ''; }
  }
  async function no() {
    busy = 'skip'; error = '';
    try { await skip(card); } catch { error = 'Couldn’t skip it. Try again.'; busy = ''; }
  }
</script>

<article class:inGroup class:practice>
  <div class="src">
    <Icon name={card.kind === 'text' ? 'text' : 'today'} size={14} />
    <span>{practice ? 'Practice copy' : card.orgName || 'CrewDocket'}</span>
  </div>
  <h3>{card.title}</h3>
  {#if card.why}<p class="why">{card.why}</p>{/if}
  {#if card.warn}<p class="warn" role="note">Check this: {card.warn}.</p>{/if}

  {#if card.kind === 'text'}
    <div class="msg">
      <span class="to">To {card.text.name} · {card.text.phone}</span>
      {#if editing}
        <textarea bind:value={body} rows="4" aria-label={`Message to ${card.text.name}`}></textarea>
      {:else}
        <p>{words}</p>
      {/if}
    </div>
  {:else if card.kind === 'job_change'}
    <div class="job">
      <span class="to">{card.job.client} · {card.job.service || 'Job'}{card.job.total ? ' · ' + money(card.job.total) : ''}</span>
      <p class="move"><s>{jl.from}</s><Icon name="arrow" size={14} /><b>{card.job.after?.status === 'cancelled' ? 'Cancelled' : jl.to}</b></p>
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
      <span class="to">{card.newJob.clientName} · {card.newJob.service}</span>
      <p class="move"><b>{shortDate(card.newJob.date)}, {clock(card.newJob.time)}</b><span class="fig">{money(card.newJob.total)}</span></p>
      {#if card.newJob.notes}<span class="note">{card.newJob.notes}</span>{/if}
    </div>
  {/if}

  {#if error}<p class="err" role="alert">{error}</p>{/if}
  {#if !inGroup}
    <div class="acts">
      <button class="btn btn-go btn-wide" type="button" disabled={!!busy} onclick={go}><Icon name="check" size={16} />{busy === 'go' ? 'On its way…' : label}</button>
      {#if card.kind === 'text'}<button class="btn" type="button" disabled={!!busy} onclick={toggleEdit}>{editing ? 'Done' : 'Edit'}</button>{/if}
      <button class="btn btn-plain" type="button" disabled={!!busy} onclick={no}>Skip</button>
    </div>
  {:else if card.kind === 'text'}
    <div class="acts"><button class="btn btn-plain" type="button" onclick={toggleEdit}>{editing ? 'Done editing' : 'Edit the text'}</button></div>
  {/if}
</article>

<style>
  article { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-3); }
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
</style>
