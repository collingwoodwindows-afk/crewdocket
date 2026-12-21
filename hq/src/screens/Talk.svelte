<script>
  // Talk to the agent on the Mac. It reads the texts and CrewDocket and answers
  // here; anything it wants to do comes back as cards in Approvals.
  import Icon from '../lib/Icon.svelte';
  import { hq, say, saveSettings } from '../lib/hq.svelte.js';
  import { agentState, timeOfDay } from '../lib/logic.js';
  import { tick } from 'svelte';

  let text = $state('');
  let sending = $state(false);
  let error = $state('');
  let end;
  const agent = $derived(agentState(hq.agent, hq.now));
  // Talk starts clean after "Clear": older messages stay in the record, just not here.
  const chat = $derived(hq.chat.filter((m) => (m.at || 0) > (Number(hq.settings?.talkClearedAt) || 0)));
  const thinking = $derived(chat.some((m) => m.role === 'user' && ['new', 'working'].includes(m.status)));
  const queued = $derived(chat.filter((m) => m.role === 'user' && m.status === 'waiting_usage').length);
  const waitingCards = $derived(hq.approvals.filter((c) => c.status === 'waiting').length);
  const IDEAS = [
    'Look at everything I had to cancel for weather last week and text each of them Monday or Tuesday',
    'Who still owes me money, and draft a friendly reminder for anyone over 14 days',
    'What’s booked for next week, and is any day over $1,200?',
    'Draft a text to everyone who got a quote this month and hasn’t answered'
  ];
  async function send(q) {
    const s = String(q ?? text).trim();
    if (!s) return;
    sending = true; error = '';
    try { await say(s); text = ''; } catch { error = 'Didn’t send. Check your signal and try again.'; }
    finally { sending = false; }
  }
  $effect(() => { chat.length; thinking; tick().then(() => end?.scrollIntoView({ block: 'end' })); });
</script>

<div class="screen">
  <header class="hd">
    <div><h1>Talk</h1></div>
    <div class="hr">
      {#if chat.length}<button class="clr" type="button" onclick={() => saveSettings({ talkClearedAt: Date.now() })}>Clear</button>{/if}
      <span class="who who-{agent.tone}">{#if agent.busy}<span class="live"></span>{/if}{agent.tone === 'ok' && !agent.busy ? 'Mac ready' : agent.short}</span>
    </div>
  </header>

  {#if agent.tone !== 'ok'}<p class="warn" role="status"><Icon name="alert" size={16} />{agent.long}</p>{/if}
  {#if hq.settings?.rehearsal}<p class="warn" role="status"><Icon name="alert" size={16} />Rehearsal mode: HQ works on the practice copy.</p>{/if}

  {#if chat.length === 0}
    <p class="muted lead">Ask about anything in the business, or tell HQ what to do. It reads your texts and CrewDocket on the Mac, then brings back cards for you to approve.</p>
    <div class="ideas">
      {#each IDEAS as q (q)}<button type="button" class="idea" onclick={() => send(q)}>{q}<Icon name="arrow" size={16} /></button>{/each}
    </div>
  {:else}
    <div class="thread" aria-live="polite">
      {#each chat as m (m.id)}
        {#if m.role === 'user'}
          <div class="me">{m.kind === 'pickup' ? '↻ ' : ''}{m.text}</div>
        {:else}
          <div class="hq" class:bad={m.ok === false}>
            {#if m.auto}<span class="auto">{m.about ? `${m.about} texted` : 'A client texted'}</span>{/if}
            <p>{m.text}</p>
            <span class="t mono">{timeOfDay(m.at)}</span>
          </div>
        {/if}
      {/each}
      {#if thinking}<div class="hq think"><span class="live"></span>Reading your texts and CrewDocket…</div>{/if}
      {#if queued}<div class="hq think wait">Saved. {queued === 1 ? 'This runs' : `These ${queued} run`} as soon as your Claude usage is back.</div>{/if}
      {#if waitingCards}<a class="cards" href="#/approvals"><Icon name="approvals" size={16} />{waitingCards} {waitingCards === 1 ? 'card' : 'cards'} waiting for your yes<Icon name="arrow" size={16} /></a>{/if}
      <div bind:this={end} class="end"></div>
    </div>
  {/if}
  {#if error}<p class="err" role="alert">{error}</p>{/if}
</div>

<form class="bar" onsubmit={(e) => { e.preventDefault(); send(); }}>
  <label class="sr" for="ask">Ask or tell HQ</label>
  <textarea id="ask" rows="1" bind:value={text} placeholder="Tell HQ what to do…" enterkeyhint="send" onkeydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}></textarea>
  <button type="submit" aria-label="Send" disabled={!text.trim() || sending}><Icon name="send" size={20} /></button>
</form>

<style>
  .screen { padding-bottom: calc(160px + env(safe-area-inset-bottom)); }
  .hr { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; min-width: 0; }
  .clr { border: 0; background: none; color: var(--ink-muted); font: inherit; font-size: 13px; font-weight: 600; padding: 6px 4px; cursor: pointer; }
  .who { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; line-height: 16px; font-weight: 600; padding: 6px 10px; border-radius: 999px; white-space: nowrap; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; }
  .who-ok { color: var(--agent); background: var(--agent-soft); }
  .who-warn { color: var(--buzz); background: var(--buzz-soft); }
  .who-off { color: var(--ink-muted); background: var(--surface-raised); }
  .warn { margin: 0; display: flex; gap: 8px; align-items: flex-start; padding: 12px 14px; border-radius: var(--radius-md); background: var(--buzz-soft); color: var(--buzz); font-size: 13px; line-height: 18px; font-weight: 600; }
  .lead { margin: 0; }
  .ideas { display: flex; flex-direction: column; gap: 8px; }
  .idea { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: var(--target); padding: 10px var(--space-4); background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-md); color: var(--ink); text-align: left; cursor: pointer; line-height: 20px; }
  .idea :global(svg) { color: var(--ink-muted); flex: none; }
  .thread { display: flex; flex-direction: column; gap: 10px; }
  .me { align-self: flex-end; max-width: 85%; background: var(--bay-soft); border-radius: 20px 20px 6px 20px; padding: 10px 14px; white-space: pre-wrap; }
  .hq { align-self: flex-start; max-width: 92%; background: var(--surface); border: 1px solid var(--line); border-radius: 20px 20px 20px 6px; padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; }
  .hq p { margin: 0; white-space: pre-wrap; }
  .hq.bad { border-color: var(--danger); }
  .auto { font-size: 12px; line-height: 16px; font-weight: 600; color: var(--agent); }
  .t { font-size: 11px; line-height: 14px; color: var(--ink-muted); align-self: flex-end; }
  .think { flex-direction: row; align-items: center; gap: 8px; color: var(--agent); font-size: 13px; font-weight: 600; }
  .wait { color: var(--buzz); }
  .cards { display: flex; align-items: center; gap: 8px; align-self: flex-start; padding: 10px 14px; border-radius: 999px; background: var(--buzz-soft); color: var(--buzz); font-size: 13px; font-weight: 600; }
  .err { margin: 0; color: var(--danger); font-size: 13px; }
  .end { height: 1px; }
  .bar { position: fixed; left: 16px; right: 16px; bottom: calc(76px + env(safe-area-inset-bottom)); max-width: 528px; margin: 0 auto; display: flex; align-items: flex-end; gap: 8px; background: var(--surface-raised); border: 1px solid var(--line-strong); border-radius: 24px; padding: 4px 4px 4px var(--space-4); min-height: var(--target); z-index: 9; }
  textarea { flex: 1; min-width: 0; border: 0; background: transparent; color: var(--ink); font: inherit; font-size: 16px; line-height: 22px; outline: none; resize: none; padding: 9px 0; max-height: 120px; field-sizing: content; }
  textarea::placeholder { color: var(--ink-muted); }
  .bar button { flex: none; width: 40px; height: 40px; border-radius: 999px; border: 0; background: var(--bay); color: var(--on-bay); display: grid; place-items: center; cursor: pointer; }
  .bar button[disabled] { opacity: .45; }
</style>
