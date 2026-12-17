<script>
  // One decision the listener caught. Finishing it (booking, moving, cancelling)
  // happens in CrewDocket for now; Skip clears it everywhere.
  import Icon from './Icon.svelte';
  import { cardTitle, cardFacts, cardUrgent, VERB, timeOfDay, isoDay, shortDate } from './logic.js';
  import { CREWDOCKET } from './fb.js';
  let { card, onskip, today } = $props();

  const urgent = $derived(cardUrgent(card));
  const facts = $derived(cardFacts(card));
  const when = $derived.by(() => {
    const ms = Number(card.updatedAt) || 0;
    if (!ms) return '';
    const d = isoDay(ms);
    return d === today ? timeOfDay(ms) : shortDate(d);
  });
  const who = $derived(card.customer || card.title || 'Customer');
  const verb = $derived(VERB[card.action] || 'Open it');
  let busy = $state(false);
  async function skip() {
    busy = true;
    try { await onskip?.(card); } finally { busy = false; }
  }
</script>

<article class:urgent>
  <div class="src">
    <Icon name="text" size={14} />
    <span>{card.appName || 'Texts'} · {who}{when ? ' · ' + when : ''}</span>
    {#if urgent}<span class="tag tag-waiting"><Icon name="clock" size={12} />Needs you now</span>
    {:else}<span class="tag tag-working"><Icon name="spark" size={12} />Booking listener</span>{/if}
  </div>
  <h3>{cardTitle(card)}</h3>
  {#if facts.length}
    <dl>{#each facts as [k, v, num] (k)}<div><dt>{k}</dt><dd class:fig={num}>{v}</dd></div>{/each}</dl>
  {/if}
  {#if card.changes?.length}
    <ul>{#each card.changes as c (c)}<li>{c}</li>{/each}</ul>
  {/if}
  {#if card.evidence?.length}
    <blockquote>
      <span>{who} said</span>
      {#each card.evidence as line, i (i)}<p>“{line}”</p>{/each}
    </blockquote>
  {/if}
  <div class="acts">
    <a class="btn btn-wide {urgent ? 'btn-buzz' : 'btn-go'}" href={`${CREWDOCKET}/#/tell?card=${encodeURIComponent(card.id)}`} target="_blank" rel="noopener">{verb}<Icon name="out" size={16} /></a>
    <button class="btn btn-plain" type="button" disabled={busy} onclick={skip}>{busy ? 'Skipping…' : 'Skip'}</button>
  </div>
</article>

<style>
  article { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-3); }
  article.urgent { border-color: var(--buzz); box-shadow: inset 0 3px 0 var(--buzz); }
  .src { display: flex; align-items: center; gap: 8px; font-size: 12px; line-height: 16px; color: var(--ink-muted); min-width: 0; }
  .src > span:nth-child(2) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .src .tag { margin-left: auto; }
  h3 { margin: 0; font-size: 17px; line-height: 22px; font-weight: 600; }
  dl { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 0; font-size: 13px; line-height: 18px; }
  dl div { display: flex; flex-direction: column; }
  dt { color: var(--ink-muted); font-size: 12px; line-height: 16px; }
  dd { margin: 0; font-weight: 500; }
  dd.fig { font-weight: 600; font-size: 15px; }
  ul { margin: 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 6px; }
  li { font-size: 12px; line-height: 16px; padding: 3px 8px; border-radius: var(--radius-sm); background: var(--surface-raised); color: var(--ink-muted); }
  blockquote { margin: 0; background: var(--surface-raised); border-radius: var(--radius-md); padding: var(--space-3); }
  blockquote span { display: block; font-size: 12px; line-height: 16px; color: var(--ink-muted); margin-bottom: 4px; }
  blockquote p { margin: 0; }
  blockquote p + p { margin-top: 4px; }
  .acts { display: flex; gap: 8px; }
</style>
