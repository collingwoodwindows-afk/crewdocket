<script>
  // Cards that belong together. A group (one client's reply and job change)
  // gets one "do both"; a batch (an outreach to many) gets "send all", with
  // every card still there to read, edit or skip on its own.
  import Icon from './Icon.svelte';
  import AgentCard from './AgentCard.svelte';
  import { approve, skip } from './hq.svelte.js';
  let { unit } = $props();

  let bodies = $state({});
  let edits = $state({});
  let busy = $state('');
  let error = $state('');
  const n = $derived(unit.cards.length);
  const allTexts = $derived(unit.cards.every((c) => c.kind === 'text'));
  const doLabel = $derived(unit.type === 'batch' ? (allTexts ? `Send all ${n}` : `Do all ${n}`)
    : unit.cards.some((c) => c.kind === 'text') && unit.cards.some((c) => c.kind === 'lead') && unit.cards.every((c) => c.kind === 'text' || c.kind === 'lead') ? 'Send and update the lead' : unit.cards.some((c) => c.kind === 'text') && unit.cards.some((c) => c.kind !== 'text') ? 'Send and move the job' : 'Do both');

  async function all() {
    busy = 'go'; error = '';
    try { for (const c of unit.cards) await approve(c, bodies[c.id], edits[c.id]); }
    catch { error = 'Some didn’t go through. Check your signal; the rest are still here.'; busy = ''; }
  }
  async function none() {
    busy = 'skip';
    try { for (const c of unit.cards) await skip(c); } catch { busy = ''; }
  }
</script>

{#if unit.type === 'batch'}
  <section class="batch">
    <header><b>{unit.label}</b><span class="muted">{n} {allTexts ? 'texts' : 'cards'} ready</span></header>
    {#each unit.cards as c (c.id)}<AgentCard card={c} bind:body={bodies[c.id]} bind:edit={edits[c.id]} />{/each}
    {#if error}<p class="err" role="alert">{error}</p>{/if}
    <div class="acts">
      <button class="btn btn-go btn-wide" type="button" disabled={!!busy} onclick={all}><Icon name="send" size={16} />{busy === 'go' ? 'On their way…' : doLabel}</button>
      <button class="btn btn-plain" type="button" disabled={!!busy} onclick={none}>Skip all</button>
    </div>
  </section>
{:else}
  <article class="group">
    {#each unit.cards as c, i (c.id)}
      {#if i > 0}<hr>{/if}
      <AgentCard card={c} inGroup bind:body={bodies[c.id]} bind:edit={edits[c.id]} />
    {/each}
    {#if error}<p class="err" role="alert">{error}</p>{/if}
    <div class="acts">
      <button class="btn btn-go btn-wide" type="button" disabled={!!busy} onclick={all}><Icon name="check" size={16} />{busy === 'go' ? 'On its way…' : doLabel}</button>
      <button class="btn btn-plain" type="button" disabled={!!busy} onclick={none}>Skip</button>
    </div>
  </article>
{/if}

<style>
  .batch { display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-3); border: 1px solid var(--line); border-radius: calc(var(--radius-lg) + 4px); background: var(--ground); }
  .batch header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 4px 4px 0; }
  .batch header b { font-size: 17px; line-height: 22px; font-weight: 600; }
  .batch header span { font-size: 13px; }
  .group { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); box-shadow: var(--edge); padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-3); }
  hr { border: 0; border-top: 1px solid var(--line); margin: 4px 0; width: 100%; }
  .acts { display: flex; gap: 8px; }
  .err { margin: 0; color: var(--danger); font-size: 13px; line-height: 18px; }
</style>
