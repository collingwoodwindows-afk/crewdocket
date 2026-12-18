<script>
  import Icon from '../lib/Icon.svelte';
  import { hq, refreshStatus } from '../lib/hq.svelte.js';
  import { macState, agentState, timeOfDay } from '../lib/logic.js';

  const mac = $derived(macState(hq.status, hq.now));
  const agent = $derived(agentState(hq.agent, hq.now));
  const dev = $derived(hq.status?.devices?.find((d) => d.heartbeats) || hq.status?.devices?.[0] || null);
  const today = $derived(hq.status?.today || { conversations: 0, deals: 0 });

  // The plan's agents, in build order. Only the listener exists today; the
  // rest say so plainly instead of pretending to run.
  const LATER = [
    ['Morning rundown', 'Today’s jobs, crew, weather and anything stuck, at 6:30', 'Phase 2'],
    ['Quote follow-up', 'Drafts a nudge when a quote sits 3 and 7 days', 'Phase 2'],
    ['Payments', 'Matches e-Transfer emails to invoices, drafts reminders', 'Phase 2'],
    ['Crew pay', 'Builds Friday’s pay sheet from finished jobs', 'Phase 3'],
    ['Books and HST', 'Monthly ledger check and HST set-aside', 'Phase 3'],
    ['Tax season', 'Every slip in one package for Dave', 'Phase 3']
  ];
  let checking = $state(false);
  async function check() { checking = true; await refreshStatus(); checking = false; }
</script>

<div class="screen">
  <header class="hd"><div><h1>Agents</h1></div></header>

  <div class="box mac">
    <div class="top">
      <span class="ic ic-{mac.tone}"><Icon name="laptop" size={22} /></span>
      <div class="t"><b>{dev?.label || 'Your Mac'}</b><small>{hq.loaded.status ? mac.long : 'Checking…'}</small></div>
    </div>
    {#if mac.tone === 'warn'}<p class="warn" role="status"><Icon name="alert" size={16} />{mac.short}</p>{/if}
    <button class="btn" type="button" onclick={check} disabled={checking}>{checking ? 'Checking…' : 'Check now'}</button>
  </div>

  <section class="sec">
    <div class="sec-h"><h2>Running</h2></div>
    <div class="list">
      <div class="row">
        <b class="nm">{#if agent.busy}<span class="live"></span>{/if}HQ agent</b>
        <span class="tag tag-{agent.tone === 'ok' ? 'working' : 'stuck'}"><Icon name={agent.tone === 'ok' ? 'spark' : 'alert'} size={12} />{agent.tone === 'ok' ? (agent.busy ? 'Working' : 'Ready') : agent.tone === 'off' ? 'Off' : agent.limited ? 'Out of usage' : 'Needs you'}</span>
        <small>{agent.busy ? agent.short : agent.long} Thinks on your Claude subscription; sends only what you approve.{#if hq.agent?.api?.usd}{' '}API backup this month: ${Number(hq.agent.api.usd).toFixed(2)} of ${hq.settings?.apiCapUsd ?? 10}.{/if}</small>
        <small class="mono r">{hq.agent?.beat ? timeOfDay(hq.agent.beat) : ''}</small>
      </div>
      <div class="row">
        <b class="nm">{#if mac.tone === 'ok'}<span class="live"></span>{/if}Booking listener</b>
        {#if mac.tone === 'ok'}<span class="tag tag-working"><Icon name="spark" size={12} />{hq.status?.live ? 'Live' : 'Test mode'}</span>
        {:else}<span class="tag tag-stuck"><Icon name="alert" size={12} />Stopped</span>{/if}
        <small>Read {today.conversations} {today.conversations === 1 ? 'conversation' : 'conversations'} today, found {today.deals} {today.deals === 1 ? 'deal' : 'deals'}</small>
        <small class="mono r">{dev?.lastSeen ? timeOfDay(dev.lastSeen) : ''}</small>
      </div>
    </div>
  </section>

  <section class="sec">
    <div class="sec-h"><h2>Coming next</h2></div>
    <div class="list">
      {#each LATER as [name, what, phase] (name)}
        <div class="row"><b>{name}</b><span class="tag">{phase}</span><small>{what}</small></div>
      {/each}
    </div>
  </section>
</div>

<style>
  .mac { padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-3); }
  .top { display: flex; align-items: center; gap: 12px; }
  .ic { flex: none; width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; }
  .ic-ok { background: var(--agent-soft); color: var(--agent); }
  .ic-warn { background: var(--buzz-soft); color: var(--buzz); }
  .ic-off { background: var(--surface-raised); color: var(--ink-muted); }
  .t { display: flex; flex-direction: column; min-width: 0; }
  .t b { font-size: 17px; line-height: 22px; font-weight: 600; }
  .t small { font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .warn { margin: 0; display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: var(--radius-md); background: var(--buzz-soft); color: var(--buzz); font-size: 13px; line-height: 18px; font-weight: 600; }
  .nm { display: flex; align-items: center; gap: 8px; }
  .r { text-align: right; }
  .row > :nth-child(2) { justify-self: end; align-self: start; }
</style>
