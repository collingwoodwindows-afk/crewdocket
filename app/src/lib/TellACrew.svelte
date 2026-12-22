<script>
  // ─── Tell another crew ─────────────────────────────────────────────────
  // Owners know other owners — the supply store, the guy who does the
  // gutters you don't. One link to crewdocket.com tagged with this business
  // (ref=friend-…), so the CrewDocket team can see referrals land. Nothing is
  // sent from here: the share sheet or the clipboard hands it to the owner.
  import Icon from './Icon.svelte';
  import { store } from './store.svelte.js';
  import { toast } from './toast.svelte.js';

  const tag = $derived('friend-' + String(store.currentUser?.org || 'crew').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10));
  const link = $derived(`https://crewdocket.com/?ref=${tag}`);
  const note = $derived(`I run my crew on CrewDocket — quotes customers accept from their phone, the schedule, crew pay and invoices in one app. Free to start: ${link}`);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  async function share() {
    try { await navigator.share({ title: 'CrewDocket', text: note }); }
    catch (e) { if (e?.name !== 'AbortError') copy(); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(note); toast.success('Copied — paste it into a text or a post'); }
    catch { toast.error('Couldn’t copy. Press and hold the link to copy it.'); }
  }
</script>

<div class="tac">
  <p class="tac-line">Know another crew that's still running on paper and texts? Send them this — it's the note below with your link.</p>
  <blockquote class="tac-note">{note}</blockquote>
  <div class="tac-acts">
    {#if canShare}
      <button class="tac-btn primary" type="button" onclick={share}><Icon name="send" size={14} /> Share</button>
    {/if}
    <button class="tac-btn" type="button" onclick={copy}><Icon name="copy" size={14} /> Copy</button>
  </div>
</div>

<style>
  .tac { display: grid; gap: var(--s-3); }
  .tac-line { margin: 0; color: var(--ink-2); font-size: var(--t-sm); line-height: 1.55; }
  .tac-note { margin: 0; padding: var(--s-3) var(--s-4); border-radius: var(--r-lg); background: var(--bg-0); border: 1px solid var(--line); color: var(--ink-1); font-size: var(--t-sm); line-height: 1.55; word-break: break-word; }
  .tac-acts { display: flex; gap: var(--s-2); flex-wrap: wrap; }
  .tac-btn { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 18px; border-radius: var(--r-lg); border: 1px solid var(--line-2); background: var(--fill-rest, rgba(15, 23, 42, 0.048)); color: var(--ink-0); font: 600 var(--t-sm) var(--font-sans); cursor: pointer; }
  .tac-btn:hover { background: var(--fill-hover, rgba(15, 23, 42, 0.096)); }
  .tac-btn.primary { background: var(--accent-solid, var(--accent)); border-color: transparent; color: #fff; }
  .tac-btn.primary:hover { background: var(--accent-solid-hover, #3b7cf6); }
</style>
