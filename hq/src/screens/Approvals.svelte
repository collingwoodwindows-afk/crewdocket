<script>
  import Icon from '../lib/Icon.svelte';
  import ApprovalCard from '../lib/ApprovalCard.svelte';
  import AgentCard from '../lib/AgentCard.svelte';
  import CardGroup from '../lib/CardGroup.svelte';
  import { hq, skipPickup } from '../lib/hq.svelte.js';
  import { arrange, recentlyDone, timeOfDay } from '../lib/logic.js';

  let error = $state('');
  async function skipIt(card) {
    error = '';
    try { await skipPickup(card); } catch { error = 'Couldn’t skip that one. Check your signal and try again.'; }
  }
  const units = $derived(arrange(hq.approvals));
  const done = $derived(recentlyDone(hq.approvals, hq.now).slice(0, 12));
  const working = $derived(new Set(hq.chat.filter((m) => m.kind === 'pickup' && ['new', 'working'].includes(m.status)).map((m) => m.pickup?.id)));
  const pickups = $derived([...hq.cards].sort((a, b) => Number(['cancelled', 'changed'].includes(b.stage)) - Number(['cancelled', 'changed'].includes(a.stage))));
  const waiting = $derived(units.reduce((s, u) => s + u.cards.length, 0) + pickups.length);
  const loaded = $derived(hq.loaded.cards && hq.loaded.approvals);
  const STATE = { done: ['done', 'check'], failed: ['stuck', 'alert'], running: ['working', 'spark'], approved: ['working', 'spark'] };
</script>

<div class="screen">
  <header class="hd">
    <div><h1>Approvals</h1></div>
    {#if loaded}<span class="muted fig cnt">{waiting} waiting</span>{/if}
  </header>

  {#if hq.settings?.rehearsal}
    <p class="rehearsal" role="status"><Icon name="alert" size={16} />Rehearsal mode. Cards act on a practice copy, and every text goes to your own phone.</p>
  {/if}
  {#if hq.agent?.limited}
    <p class="rehearsal" role="status"><Icon name="alert" size={16} />Out of Claude usage{hq.agent.limited.reset ? ` until ${hq.agent.limited.reset}` : ''}. Cards still work. New client replies are drafted on the API backup, or as soon as usage is back.</p>
  {/if}
  {#if error}<p class="err" role="alert">{error}</p>{/if}

  {#if !loaded}
    <div class="list"><p class="empty">Loading…</p></div>
  {:else if waiting === 0}
    <div class="list"><p class="empty">All clear. New texts, bookings and anything HQ wants to do land here for your yes.</p></div>
  {/if}

  {#each units as u (u.key)}
    {#if u.type === 'single'}<AgentCard card={u.cards[0]} />{:else}<CardGroup unit={u} />{/if}
  {/each}

  {#each pickups as c (c.id)}
    <ApprovalCard card={c} today={hq.today} onskip={skipIt} working={working.has(c.id)} />
  {/each}

  {#if done.length}
    <section class="sec">
      <div class="sec-h"><h2>Done today</h2></div>
      <div class="list">
        {#each done as d (d.id)}
          <div class="row">
            <b>{d.title}</b>
            <span class="tag tag-{STATE[d.status][0]}"><Icon name={STATE[d.status][1]} size={12} />{d.status === 'done' ? 'Done' : d.status === 'failed' ? 'Failed' : 'Working'}</span>
            <small class:bad={d.status === 'failed'}>{d.status === 'failed' ? d.error : d.result || 'The Mac is on it'}</small>
            <small class="mono">{timeOfDay(d.doneAt || d.decidedAt || d.createdAt)}</small>
          </div>
        {/each}
      </div>
    </section>
  {/if}

  {#if waiting > 0}<p class="muted foot">Nothing goes out until you tap. The Mac sends from your own number.</p>{/if}
</div>

<style>
  .cnt { font-size: 13px; line-height: 18px; padding-bottom: 6px; }
  .rehearsal { margin: 0; display: flex; gap: 8px; align-items: flex-start; padding: 12px 14px; border-radius: var(--radius-md); background: var(--buzz-soft); color: var(--buzz); font-size: 13px; line-height: 18px; font-weight: 600; }
  .err { margin: 0; padding: 12px 16px; border-radius: var(--radius-md); background: var(--danger-soft); color: var(--danger); font-size: 13px; line-height: 18px; }
  .foot { margin: 0; text-align: center; font-size: 12px; line-height: 16px; }
  .row > :nth-child(2) { justify-self: end; }
  .row small:last-child { text-align: right; }
  .bad { color: var(--danger) !important; }
</style>
