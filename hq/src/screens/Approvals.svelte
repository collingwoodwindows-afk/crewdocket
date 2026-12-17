<script>
  import ApprovalCard from '../lib/ApprovalCard.svelte';
  import { hq, skipCard } from '../lib/hq.svelte.js';

  let error = $state('');
  async function skip(card) {
    error = '';
    try { await skipCard(card); }
    catch { error = 'Couldn’t skip that one. Check your signal and try again.'; }
  }
  const urgentFirst = $derived([...hq.cards].sort((a, b) => Number(['cancelled', 'changed'].includes(b.stage)) - Number(['cancelled', 'changed'].includes(a.stage))));
</script>

<div class="screen">
  <header class="hd">
    <div><h1>Approvals</h1></div>
    {#if hq.loaded.cards}<span class="muted fig cnt">{hq.cards.length} waiting</span>{/if}
  </header>

  {#if error}<p class="err" role="alert">{error}</p>{/if}

  {#if !hq.loaded.cards}
    <div class="list"><p class="empty">Loading…</p></div>
  {:else if hq.cards.length === 0}
    <div class="list"><p class="empty">All clear. When the listener catches a booking, a change or a cancellation in your texts, it lands here.</p></div>
  {:else}
    {#each urgentFirst as c (c.id)}
      <ApprovalCard card={c} today={hq.today} onskip={skip} />
    {/each}
    <p class="muted foot">Nothing goes out until you tap. Booking opens the deal in CrewDocket to confirm.</p>
  {/if}
</div>

<style>
  .cnt { font-size: 13px; line-height: 18px; padding-bottom: 6px; }
  .err { margin: 0; padding: 12px 16px; border-radius: var(--radius-md); background: var(--danger-soft); color: var(--danger); font-size: 13px; line-height: 18px; }
  .foot { margin: 0; text-align: center; font-size: 12px; line-height: 16px; }
</style>
