<script module>
  // Asked once per session: is the AI writer switched on here?
  let probe = null;
</script>

<script>
  // "Describe the job" — the AI quote writer in the quote builder. The owner
  // types (or keeps the lead's own words) and/or adds photos of the property,
  // and the lines land on the quote, priced from their price book. From
  // photos it counts what the units need (windows, storeys, gutter runs) and
  // asks about what it can't see. Hidden entirely where it isn't switched on.
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  import { callFunction } from './firestore.js';
  import { DEMO } from './demo.js';
  import { bookForAi, aiErrorText, demoDraft } from './aiDraft.js';

  /** @type {{ book?: any[], seed?: string, expanded?: boolean, ondraft: (lines: any[]) => Promise<boolean> }} */
  let { book = [], seed = '', expanded = false, ondraft } = $props();

  const MAX_PHOTOS = 4;
  let on = $state(DEMO ? true : null);
  let open = $state(false);
  let text = $state('');
  let busy = $state(false);
  let questions = $state([]);
  let err = $state('');
  let photos = $state(/** @type {Array<{ media_type: string, data: string, dataUrl: string }>} */ ([]));
  let reading = $state(false);
  let fileEl = $state(null);

  onMount(() => {
    open = expanded;
    text = seed;
    if (DEMO) return;
    probe ??= callFunction('aiQuoteDraft', { probe: true }).then((r) => r?.configured === true, () => false);
    probe.then((v) => { on = v; });
  });

  const ready = $derived(!busy && !reading && (text.trim().length >= 3 || photos.length > 0));

  async function addPhotos(e) {
    const files = [...(e.currentTarget.files || [])].slice(0, MAX_PHOTOS - photos.length);
    e.currentTarget.value = '';
    if (!files.length) return;
    reading = true;
    err = '';
    try {
      const { shrinkImage } = await import('./shrinkImage.js');
      for (const f of files) {
        try { photos = [...photos, await shrinkImage(f)]; }
        catch (x) { err = x.message; }
      }
    } finally {
      reading = false;
    }
  }

  async function draft() {
    if (!ready) return;
    const t = text.trim();
    busy = true;
    err = '';
    questions = [];
    try {
      const res = DEMO
        ? (await new Promise((r) => setTimeout(r, 700)), demoDraft(t, book))
        : await callFunction('aiQuoteDraft', { text: t, book: bookForAi(book), ...(photos.length ? { images: photos.map((p) => ({ media_type: p.media_type, data: p.data })) } : {}) });
      questions = res.questions || [];
      if (!res.lines?.length) {
        if (!questions.length) err = photos.length ? "Nothing in the photos matched your price book — say what the job is, or add the lines by hand." : "Nothing in that matched your price book — add the lines by hand, or say more.";
        return;
      }
      if (await ondraft(res.lines)) { text = ''; photos = []; if (!questions.length) open = false; }
    } catch (e) {
      err = aiErrorText(e);
    } finally {
      busy = false;
    }
  }
  function onkey(e) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); draft(); }
    if (e.key === 'Escape' && !text.trim() && !photos.length) open = false;
  }
</script>

{#if on}
  {#if !open}
    <button type="button" class="ai-open" onclick={() => { open = true; }}>
      <Icon name="sparkle" size={12} /> Describe the job or add photos — lines from your price book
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
        placeholder={photos.length ? 'Anything the photos don\'t show? (optional)' : 'Say it like you\'d tell the crew — what needs doing, and how much of it'}
        bind:value={text}
        onkeydown={onkey}
        disabled={busy}
      ></textarea>

      {#if !DEMO}
        <div class="ai-photos">
          {#each photos as p, i (p.dataUrl.length + ':' + i)}
            <span class="ai-thumb">
              <img src={p.dataUrl} alt="Photo {i + 1} of the property" />
              <button type="button" class="ai-thumb-x" aria-label="Remove photo {i + 1}" onclick={() => (photos = photos.filter((_, k) => k !== i))} disabled={busy}><Icon name="close" size={10} /></button>
            </span>
          {/each}
          {#if photos.length < MAX_PHOTOS}
            <button type="button" class="ai-add" onclick={() => fileEl?.click()} disabled={busy || reading}>
              <Icon name="image" size={14} /> {reading ? 'Reading…' : photos.length ? 'Another' : 'Add photos of the house'}
            </button>
          {/if}
          <input bind:this={fileEl} class="ai-file" type="file" accept="image/jpeg,image/png,image/webp" multiple onchange={addPhotos} />
        </div>
      {/if}

      <div class="ai-row">
        <span class="ai-note">{photos.length ? 'It counts what the photos show and asks about the rest. ' : ''}Priced from your price book; anything it can't match comes in for you to price.</span>
        <Button size="sm" onclick={draft} disabled={!ready}>
          {#snippet children()}{busy ? (photos.length ? 'Counting…' : 'Drafting…') : photos.length && !text.trim() ? 'Quote from the photos' : 'Draft the lines'}{/snippet}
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
    display: inline-flex; align-items: center; gap: 6px; text-align: left;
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
  .ai-photos { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .ai-thumb { position: relative; width: 64px; height: 64px; border-radius: var(--r-sm); overflow: hidden; border: 1px solid var(--line-2); }
  .ai-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .ai-thumb-x {
    position: absolute; top: 3px; right: 3px; width: 22px; height: 22px; border-radius: 50%; border: 0;
    background: rgba(15, 23, 42, 0.396); color: #fff; display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
  }
  .ai-add {
    appearance: none; display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 14px;
    border: 1px dashed var(--line-2); border-radius: var(--r-sm); background: none; color: var(--ink-2);
    font: inherit; font-size: var(--t-sm); cursor: pointer;
  }
  .ai-add:hover { color: var(--ink-0); border-color: var(--ink-3); }
  .ai-file { display: none; }
  .ai-row { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); flex-wrap: wrap; }
  .ai-note { font-size: var(--t-xs); color: var(--ink-3); max-width: 52ch; line-height: 1.45; }
  .ai-qs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .ai-qs li { font-size: var(--t-sm); color: var(--ink-1); display: flex; gap: 8px; align-items: baseline; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); flex-shrink: 0; transform: translateY(-1px); }
  .ai-err { margin: 0; font-size: var(--t-sm); color: var(--ink-1); }
  @media (max-width: 640px) { .ai-row :global(button) { width: 100%; } }
</style>
