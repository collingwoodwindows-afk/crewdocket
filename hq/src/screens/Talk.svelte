<script>
  // Talk hands the question to CrewDocket's assistant, which already knows the
  // clients, jobs, invoices and price book and can draft bookings for approval.
  import Icon from '../lib/Icon.svelte';
  import { CREWDOCKET } from '../lib/fb.js';
  let text = $state('');
  const IDEAS = ['What’s Dazzle owe me?', 'Who hasn’t paid yet?', 'Book Rob for next Tuesday, usual price', 'What’s on the schedule this week?'];
  function go(q) {
    const s = String(q || text).trim();
    if (!s) return;
    window.open(`${CREWDOCKET}/#/tell?ask=${encodeURIComponent(s)}`, '_blank', 'noopener');
    text = '';
  }
</script>

<div class="screen">
  <header class="hd"><div><h1>Talk</h1></div></header>
  <p class="muted lead">Ask anything about the business, or tell it what to do. Anything that sends or books comes back for your yes first.</p>
  <div class="ideas">
    {#each IDEAS as q (q)}<button type="button" class="idea" onclick={() => go(q)}>{q}<Icon name="arrow" size={16} /></button>{/each}
  </div>
</div>

<form class="bar" onsubmit={(e) => { e.preventDefault(); go(); }}>
  <label class="sr" for="ask">Ask or tell HQ</label>
  <input id="ask" type="text" bind:value={text} placeholder="What’s left to quote this week?" autocomplete="off" enterkeyhint="send">
  <button type="submit" aria-label="Send" disabled={!text.trim()}><Icon name="send" size={20} /></button>
</form>

<style>
  .lead { margin: 0; }
  .ideas { display: flex; flex-direction: column; gap: 8px; }
  .idea { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: var(--target); padding: 0 var(--space-4); background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-md); color: var(--ink); text-align: left; cursor: pointer; }
  .idea :global(svg) { color: var(--ink-muted); }
  .bar { position: fixed; left: 16px; right: 16px; bottom: calc(76px + env(safe-area-inset-bottom)); max-width: 528px; margin: 0 auto; display: flex; align-items: center; gap: 8px; background: var(--surface-raised); border: 1px solid var(--line-strong); border-radius: 999px; padding: 4px 4px 4px var(--space-4); min-height: var(--target); z-index: 9; }
  input { flex: 1; min-width: 0; border: 0; background: transparent; color: var(--ink); font: inherit; font-size: 16px; outline: none; }
  input::placeholder { color: var(--ink-muted); }
  .bar button { width: 40px; height: 40px; border-radius: 999px; border: 0; background: var(--bay); color: var(--on-bay); display: grid; place-items: center; cursor: pointer; }
  .bar button[disabled] { opacity: .45; }
</style>
