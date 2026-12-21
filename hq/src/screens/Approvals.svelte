<script>
  import Icon from '../lib/Icon.svelte';
  import { fly, slide } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import ApprovalCard from '../lib/ApprovalCard.svelte';
  import AgentCard from '../lib/AgentCard.svelte';
  import CardGroup from '../lib/CardGroup.svelte';
  import { hq, skipPickup, undo, sendNow } from '../lib/hq.svelte.js';
  import { arrange, recentlyDone, timeOfDay, pickupState, cleanTitle } from '../lib/logic.js';

  let error = $state('');
  async function skipIt(card) {
    error = '';
    try { await skipPickup(card); } catch { error = 'Couldn’t skip that one. Check your signal and try again.'; }
  }
  // A one-second clock while anything is in its undo window.
  let tick = $state(Date.now());
  const going = $derived(hq.approvals.filter((c) => c.status === 'approved' && (c.sendAt || 0) > tick - 2000).sort((a, b) => a.sendAt - b.sendAt));
  $effect(() => {
    if (!going.length) return;
    const t = setInterval(() => { tick = Date.now(); }, 1000);
    return () => clearInterval(t);
  });
  async function takeBack(c) { error = ''; try { await undo(c); } catch { error = 'Too late to undo that one: the Mac already has it.'; } }
  async function now(c) { try { await sendNow(c); } catch {} }

  const units = $derived(arrange(hq.approvals));
  const done = $derived(recentlyDone(hq.approvals, hq.now).filter((c) => c.status !== 'approved').slice(0, 12));
  const working = $derived(new Set(hq.chat.filter((m) => m.kind === 'pickup' && ['new', 'working'].includes(m.status)).map((m) => m.pickup?.id)));
  // Listener pickups CrewDocket already reflects go to the bottom, ready to clear in one tap.
  const sorted = $derived(hq.cards.map((c) => ({ c, done: pickupState(c, hq.jobs).done })));
  const pickups = $derived(sorted.filter((x) => !x.done).map((x) => x.c).sort((a, b) => Number(['cancelled', 'changed'].includes(b.stage)) - Number(['cancelled', 'changed'].includes(a.stage))));
  const settled = $derived(sorted.filter((x) => x.done).map((x) => x.c));
  const waiting = $derived(units.reduce((s, u) => s + u.cards.length, 0) + pickups.length);
  const loaded = $derived(hq.loaded.cards && hq.loaded.approvals);
  let clearing = $state(false);
  async function clearSettled() {
    clearing = true;
    try { for (const c of settled) await skipPickup(c); } catch { error = 'Some didn’t clear. Try again.'; } finally { clearing = false; }
  }
  const STATE = { done: ['done', 'check'], failed: ['stuck', 'alert'], running: ['working', 'spark'], approved: ['working', 'spark'] };
  const secs = (c) => Math.max(0, Math.ceil((c.sendAt - tick) / 1000));
</script>

<div class="screen">
  <header class="hd">
    <div><h1>Approvals</h1></div>
    {#if loaded}<span class="muted fig cnt">{waiting} waiting</span>{/if}
  </header>

  {#if hq.settings?.rehearsal}
    <p class="banner" role="status"><Icon name="alert" size={16} />Rehearsal mode. Cards act on a practice copy, and every text goes to your own phone.</p>
  {/if}
  {#if hq.agent?.limited}
    <p class="banner" role="status"><Icon name="alert" size={16} />Out of Claude usage{hq.agent.limited.reset ? ` until ${hq.agent.limited.reset}` : ''}. Cards still work. New client replies are drafted on the API backup, or as soon as usage is back.</p>
  {/if}
  {#if error}<p class="err" role="alert">{error}</p>{/if}

  {#if going.length}
    <section class="going" aria-live="polite">
      {#each going as c (c.id)}
        <div class="go-row" transition:slide={{ duration: 180 }}>
          <span class="live"></span>
          <span class="go-t"><b>{cleanTitle(c.title)}</b><small>{c.quiet ? `Quiet hours: goes at ${timeOfDay(c.sendAt)}` : `Going in ${secs(c)}s`}</small></span>
          {#if c.quiet}<button class="btn btn-sm" type="button" onclick={() => now(c)}>Send now</button>{/if}
          <button class="btn btn-sm" type="button" onclick={() => takeBack(c)}>Undo</button>
        </div>
      {/each}
    </section>
  {/if}

  {#if !loaded}
    <div class="skel"></div><div class="skel"></div>
  {:else if waiting === 0 && !going.length}
    <div class="list"><p class="empty">All clear. New texts, bookings and anything HQ wants to do land here for your yes.</p></div>
  {/if}

  {#each units as u (u.key)}
    <div class="unit" animate:flip={{ duration: 220 }} in:fly={{ y: 12, duration: 220 }} out:fly={{ x: 64, duration: 200 }}>
      {#if u.type === 'single'}<AgentCard card={u.cards[0]} />{:else}<CardGroup unit={u} />{/if}
    </div>
  {/each}

  {#each pickups as c (c.id)}
    <div class="unit" animate:flip={{ duration: 220 }} in:fly={{ y: 12, duration: 220 }} out:fly={{ x: 64, duration: 200 }}>
      <ApprovalCard card={c} today={hq.today} onskip={skipIt} working={working.has(c.id)} />
    </div>
  {/each}

  {#if settled.length}
    <section class="sec">
      <div class="sec-h"><h2>Already in CrewDocket</h2><button class="btn btn-sm" type="button" disabled={clearing} onclick={clearSettled}>{clearing ? 'Clearing…' : `Clear ${settled.length}`}</button></div>
      <p class="muted note">The listener caught these, but CrewDocket already matches. Open one to check, or clear them.</p>
      {#each settled as c (c.id)}
        <ApprovalCard card={c} today={hq.today} onskip={skipIt} working={working.has(c.id)} />
      {/each}
    </section>
  {/if}

  {#if done.length}
    <section class="sec">
      <div class="sec-h"><h2>Done today</h2><a class="more" href="#/agents?activity">All activity</a></div>
      <div class="list">
        {#each done as d (d.id)}
          <div class="row">
            <b>{cleanTitle(d.title)}</b>
            <span class="tag tag-{STATE[d.status]?.[0] || 'working'}"><Icon name={STATE[d.status]?.[1] || 'spark'} size={12} />{d.status === 'done' ? 'Done' : d.status === 'failed' ? 'Failed' : 'Working'}</span>
            <small class:bad={d.status === 'failed'}>{d.status === 'failed' ? d.error : d.result || 'The Mac is on it'}</small>
            <small class="mono">{timeOfDay(d.doneAt || d.decidedAt || d.createdAt)}</small>
          </div>
        {/each}
      </div>
    </section>
  {/if}

  {#if waiting > 0}<p class="muted foot">Nothing goes out until you tap. After you tap you get 8 seconds to undo, and texts wait for the morning in quiet hours.</p>{/if}
</div>

<style>
  .unit { display: flex; flex-direction: column; }
  .cnt { font-size: 13px; line-height: 18px; padding-bottom: 6px; }
  .banner { margin: 0; display: flex; gap: 8px; align-items: flex-start; padding: 12px 14px; border-radius: var(--radius-md); background: var(--buzz-soft); color: var(--buzz); font-size: 13px; line-height: 18px; font-weight: 600; }
  .err { margin: 0; padding: 12px 16px; border-radius: var(--radius-md); background: var(--danger-soft); color: var(--danger); font-size: 13px; line-height: 18px; }
  .going { display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--agent); border-radius: var(--radius-lg); overflow: hidden; }
  .go-row { display: flex; align-items: center; gap: 10px; padding: 10px 12px 10px 16px; border-bottom: 1px solid var(--line); }
  .go-row:last-child { border-bottom: 0; }
  .go-t { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .go-t b { font-size: 14px; line-height: 19px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .go-t small { font-size: 12px; line-height: 16px; color: var(--agent); font-weight: 600; }
  .btn-sm { min-height: 36px; padding: 0 12px; font-size: 13px; }
  .note { margin: 0 0 4px; font-size: 13px; line-height: 18px; }
  .more { font-size: 13px; font-weight: 600; color: var(--bay); }
  .foot { margin: 0; text-align: center; font-size: 12px; line-height: 16px; }
  .row > :nth-child(2) { justify-self: end; }
  .row small:last-child { text-align: right; }
  .bad { color: var(--danger) !important; }
</style>
