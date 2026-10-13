<script module>
  // Asked once per session: is the AI writer switched on here?
  let probe = null;
</script>

<script>
  // "Describe the job" — the AI quote writer in the quote builder. The owner
  // types (or keeps the lead's own words) and the lines land on the quote,
  // priced from their price book. Hidden entirely where it isn't switched on.
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  import { callFunction } from './firestore.js';
  import { DEMO } from './demo.js';
  import { bookForAi, aiErrorText, demoDraft } from './aiDraft.js';

  /** @type {{ book?: any[], seed?: string, expanded?: boolean, ondraft: (lines: any[]) => Promise<boolean> }} */
  let { book = [], seed = '', expanded = false, ondraft } = $props();

  let on = $state(DEMO ? true : null);
  let open = $state(false);
  let text = $state('');
  let busy = $state(false);
  let questions = $state([]);
  let err = $state('');

  onMount(() => {
    open = expanded;
    text = seed;
    if (DEMO) return;
    probe ??= callFunction('aiQuoteDraft', { probe: true }).then((r) => r?.configured === true, () => false);
    probe.then((v) => { on = v; });
  });

  async function draft() {
    const t = text.trim();
    if (t.length < 3 || busy) return;
    busy = true;
    err = '';
    questions = [];
    try {
      const res = DEMO
        ? (await new Promise((r) => setTimeout(r, 700)), demoDraft(t, book))
        : await callFunction('aiQuoteDraft', { text: t, book: bookForAi(book) });
      questions = res.questions || [];
      if (!res.lines?.length) {
        if (!questions.length) err = "Nothing in that matched your price book — add the lines by hand, or say more.";
        return;
      }
      if (await ondraft(res.lines)) { text = ''; if (!questions.length) open = false; }
    } catch (e) {
      err = aiErrorText(e);
    } finally {
      busy = false;
    }
  }
  function onkey(e) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); draft(); }
    if (e.key === 'Escape' && !text.trim()) open = false;
  }
</script>

{#if on}
  {#if !open}
    <button type="button" class="ai-open" onclick={() => { open = true; }}>
      <Icon name="sparkle" size={12} /> Describe the job — lines from your price book
    </button>
  {:else}
    <div class="ai" class:busy>
      <label class="ai-label" for="ai-job">
        <Icon name="sparkle" size={12} /> Describe the job
      </label>
      <textarea
        id="ai-job"
        rows="3"
        maxlength="1500"
        placeholder="Say it like you'd tell the crew — what needs doing, and how much of it"
        bind:value={text}
        onkeydown={onkey}
        disabled={busy}
      ></textarea>
      <div class="ai-row">
        <span class="ai-note">Priced from your price book. Anything it can't match comes in for you to price.</span>
        <Button size="sm" onclick={draft} disabled={busy || text.trim().length < 3}>
          {#snippet children()}{busy ? 'Drafting…' : 'Draft the lines'}{/snippet}
        </Button>
      </div>
      {#if questions.length}
        <ul class="ai-qs" aria-label="To check">
          {#each questions as qn (qn)}
            <li><i class="dot"></i>{qn}</li>
          {/each}
        </ul>
      {/if}
      {#if err}<p class="ai-err" role="alert">{err}</p>{/if}
    </div>
  {/if}
{/if}

<style>
  .ai-open {
    appearance: none; background: none; border: 0; padding: 4px 0; margin: 0 0 var(--s-2);
    font: inherit; font-size: var(--t-sm); color: var(--ink-2); cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px;
  }
  .ai-open:hover { color: var(--ink-0); }
  .ai {
    display: flex; flex-direction: column; gap: var(--s-2);
    padding: var(--s-3); margin: 0 0 var(--s-3);
    border: 1px solid var(--line-2); border-radius: var(--r-md);
    background: var(--bg-1);
  }
  .ai.busy { opacity: 0.85; }
  .ai-label { display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .ai textarea {
    width: 100%; box-sizing: border-box; resize: vertical; min-height: 64px;
    font: inherit; font-size: 16px; line-height: 1.45; color: var(--ink-0);
    background: var(--bg-0); border: 1px solid var(--line-2);
    border-radius: var(--r-sm); padding: 8px 10px;
  }
  .ai textarea:focus { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .ai-row { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); flex-wrap: wrap; }
  .ai-note { font-size: var(--t-xs); color: var(--ink-3); max-width: 46ch; line-height: 1.45; }
  .ai-qs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .ai-qs li { font-size: var(--t-sm); color: var(--ink-1); display: flex; gap: 8px; align-items: baseline; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); flex-shrink: 0; transform: translateY(-1px); }
  .ai-err { margin: 0; font-size: var(--t-sm); color: var(--ink-1); }
  @media (max-width: 640px) { .ai-row :global(button) { width: 100%; } }
</style>
