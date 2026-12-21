<script>
  // One deal the listener caught in a text. The top says, in one line, what it
  // means and whether CrewDocket already has it; the conversation and the
  // listener's reading sit in Details. "Handle it" asks HQ to draft the cards.
  import Icon from './Icon.svelte';
  import { cardTitle, cardFacts, cardUrgent, VERB, timeOfDay, isoDay, shortDate, cleanName, cleanTitle, convoFromPrompt, pickupState, pickupMeaning } from './logic.js';
  import { handlePickup, hq } from './hq.svelte.js';
  let { card, onskip, today, working = false } = $props();

  const st = $derived(pickupState(card, hq.jobs));
  const urgent = $derived(cardUrgent(card) && !st.done);
  const facts = $derived(cardFacts(card));
  const convo = $derived(convoFromPrompt(card.prompt));
  const meaning = $derived(pickupMeaning(card, st));
  const when = $derived.by(() => {
    const ms = Number(card.updatedAt) || 0;
    if (!ms) return '';
    const d = isoDay(ms);
    return d === today ? timeOfDay(ms) : shortDate(d);
  });
  const who = $derived(cleanName(card.customer || card.title) || 'Customer');
  const verb = $derived(VERB[card.action] || 'Open it');
  let busy = $state(false);
  let asked = $state(false);
  let err = $state('');
  async function skip() {
    busy = true;
    try { await onskip?.(card); } finally { busy = false; }
  }
  async function handle() {
    busy = true; err = '';
    try { await handlePickup(card); asked = true; }
    catch { err = 'Couldn’t reach HQ. Check your signal and try again.'; }
    finally { busy = false; }
  }
</script>

<article class:urgent class:done={st.done}>
  <div class="src">
    <Icon name="text" size={14} />
    <span>{card.appName || 'Texts'} · {who}{when ? ' · ' + when : ''}</span>
    {#if st.done}<span class="tag tag-done"><Icon name="check" size={12} />Already in CrewDocket</span>
    {:else if urgent}<span class="tag tag-waiting"><Icon name="clock" size={12} />Needs you now</span>
    {:else}<span class="tag tag-working"><Icon name="spark" size={12} />Booking listener</span>{/if}
  </div>
  <h3>{cleanTitle(cardTitle(card))}</h3>
  <p class="mean">{meaning}</p>

  <details class="ctx">
    <summary>{convo.length ? 'The conversation' : 'Details'}<Icon name="arrow" size={14} /></summary>
    {#if convo.length}
      <div class="thread">{#each convo as m, i (i)}<p class="b" class:me={m.me}>{m.text}</p>{/each}</div>
    {/if}
    {#if facts.length}<dl>{#each facts as [k, v, num] (k)}<div><dt>{k}</dt><dd class:fig={num}>{v}</dd></div>{/each}</dl>{/if}
    {#if card.changes?.length}<ul>{#each card.changes as c (c)}<li>{c}</li>{/each}</ul>{/if}
    {#if card.missing?.length}<p class="fact">Still not known: {card.missing.join(', ')}.</p>{/if}
    {#if card.confidence}<p class="fact">The listener is {Math.round(card.confidence * 100)}% sure of this.</p>{/if}
  </details>

  {#if err}<p class="err" role="alert">{err}</p>{/if}
  <div class="acts">
    {#if asked || working}
      <p class="on"><span class="live"></span>HQ is reading the texts and drafting your cards…</p>
    {:else if st.done}
      <button class="btn btn-go btn-wide" type="button" disabled={busy} onclick={skip}><Icon name="check" size={16} />Clear it, it’s done</button>
      <button class="btn btn-plain" type="button" disabled={busy} onclick={handle}>Handle anyway</button>
    {:else}
      <button class="btn btn-wide {urgent ? 'btn-buzz' : 'btn-go'}" type="button" disabled={busy} onclick={handle}><Icon name="spark" size={16} />{verb}</button>
      <button class="btn btn-plain" type="button" disabled={busy} onclick={skip}>Skip</button>
    {/if}
  </div>
</article>

<style>
  article { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); box-shadow: var(--edge); padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-3); }
  article.urgent { border-color: var(--buzz); box-shadow: inset 0 3px 0 var(--buzz); }
  article.done { opacity: .9; }
  .src { display: flex; align-items: center; gap: 8px; font-size: 12px; line-height: 16px; color: var(--ink-muted); min-width: 0; }
  .src > span:nth-child(2) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .src .tag { margin-left: auto; flex: none; }
  h3 { margin: 0; font-size: 17px; line-height: 22px; font-weight: 600; }
  .mean { margin: -4px 0 0; font-size: 14px; line-height: 20px; color: var(--ink-muted); }
  dl { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 8px 0 0; font-size: 13px; line-height: 18px; }
  dl div { display: flex; flex-direction: column; }
  dt { color: var(--ink-muted); font-size: 12px; line-height: 16px; }
  dd { margin: 0; font-weight: 500; }
  dd.fig { font-weight: 600; font-size: 15px; }
  ul { margin: 8px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
  li { font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  li::before { content: '· '; }
  .ctx { margin-top: -4px; }
  .ctx summary { list-style: none; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 13px; line-height: 18px; font-weight: 600; color: var(--ink-muted); min-height: 32px; }
  .ctx summary::-webkit-details-marker { display: none; }
  .ctx summary :global(svg) { transform: rotate(90deg); transition: transform .15s; }
  .ctx[open] summary :global(svg) { transform: rotate(-90deg); }
  .thread { display: flex; flex-direction: column; gap: 6px; margin: 6px 0 4px; }
  .b { margin: 0; align-self: flex-start; max-width: 88%; background: var(--surface-raised); border-radius: 14px 14px 14px 4px; padding: 7px 11px; font-size: 14px; line-height: 19px; }
  .b.me { align-self: flex-end; background: var(--bay-soft); border-radius: 14px 14px 4px 14px; }
  .fact { margin: 6px 0 0; font-size: 13px; line-height: 18px; color: var(--ink-muted); }
  .acts { display: flex; gap: 8px; }
  .err { margin: 0; color: var(--danger); font-size: 13px; line-height: 18px; }
  .on { margin: 0; display: flex; align-items: center; gap: 8px; min-height: var(--target); color: var(--agent); font-size: 13px; line-height: 18px; font-weight: 600; }
</style>
