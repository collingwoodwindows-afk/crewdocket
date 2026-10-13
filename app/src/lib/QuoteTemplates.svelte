<script>
  // Quote templates in the quote builder: start from one (or add one's lines
  // to a quote), and — for the owner — save this quote as one, or remove one.
  // lib/quoteTemplates.js holds the rules; templates live in the business's
  // settings (quoteTemplates.<id>).
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  import { store, isAdminView } from './store.svelte.js';
  import { saveSettings } from './settings.svelte.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { listTemplates, templateFromQuote, newTemplateId, templateSummary, MAX_TEMPLATES } from './quoteTemplates.js';

  /** @type {{ q: any, items: any[], onuse: (t: any) => Promise<boolean> }} */
  let { q, items = [], onuse } = $props();

  const templates = $derived(listTemplates(store.settings || {}));
  const canSave = $derived(isAdminView());
  const empty = $derived(!items.length);
  let open = $state(false);
  let naming = $state(false);
  let name = $state('');
  let busy = $state('');

  async function use(t) {
    if (busy) return;
    busy = t.id;
    try { if (await onuse(t)) open = false; }
    finally { busy = ''; }
  }

  function startSave() {
    name = String(q?.title || q?.service || '').trim().slice(0, 60);
    naming = true;
  }
  async function save() {
    if (busy || !name.trim()) return;
    if (templates.length >= MAX_TEMPLATES) { toast.error(`You can keep up to ${MAX_TEMPLATES} templates — remove one first.`); return; }
    busy = 'save';
    try {
      const id = newTemplateId();
      const t = templateFromQuote(q, items, name, { id, nowIso: new Date().toISOString() });
      await saveSettings([{ path: `quoteTemplates.${id}`, value: t, label: `Quote template · ${t.name}`, audit: false }], { reason: 'Quote template' });
      naming = false;
      toast.success(`Saved "${t.name}" — start any quote from it`);
    } catch (e) {
      toast.error(actionFailed('save that template', e));
    } finally {
      busy = '';
    }
  }
  async function remove(t) {
    if (busy) return;
    busy = 'rm:' + t.id;
    try {
      await saveSettings([{ path: `quoteTemplates.${t.id}`, value: null, label: `Quote template · ${t.name}`, audit: false }], { reason: 'Quote template removed' });
      toast.success(`Removed "${t.name}"`);
    } catch (e) {
      toast.error(actionFailed('remove that template', e));
    } finally {
      busy = '';
    }
  }
</script>

{#if templates.length && (empty || open)}
  <div class="qt" class:boxed={!empty}>
    <span class="qt-label">{empty ? 'Start from a template' : 'Add a template\'s lines'}</span>
    <ul class="qt-list">
      {#each templates as t (t.id)}
        <li class="qt-row">
          <button type="button" class="qt-use" onclick={() => use(t)} disabled={!!busy}>
            <span class="qt-name">{t.name}</span>
            <span class="qt-sum">{templateSummary(t)}</span>
          </button>
          {#if canSave}
            <button type="button" class="qt-rm" aria-label="Remove template {t.name}" title="Remove" onclick={() => remove(t)} disabled={!!busy}><Icon name="close" size={12} /></button>
          {/if}
        </li>
      {/each}
    </ul>
  </div>
{/if}

{#if naming}
  <form class="qt-save" onsubmit={(e) => { e.preventDefault(); save(); }}>
    <label class="qt-label" for="qt-name">Template name</label>
    <div class="qt-save-row">
      <input id="qt-name" type="text" autocomplete="off" class="qt-input" bind:value={name} maxlength="60" placeholder="e.g. Spring cleanup package" />
      <Button size="sm" onclick={save} loading={busy === 'save'} disabled={!name.trim()}>
        {#snippet children()}Save{/snippet}
      </Button>
      <Button size="sm" variant="ghost" onclick={() => (naming = false)}>
        {#snippet children()}Cancel{/snippet}
      </Button>
    </div>
    <span class="qt-hint">Keeps the lines, packages and extras, what's included, notes, terms and deposit — not the customer.</span>
  </form>
{/if}

<div class="qt-acts">
  {#if templates.length && !empty}
    <button type="button" class="qt-link" aria-expanded={open} onclick={() => (open = !open)}><Icon name="copy" size={12} /> {open ? 'Hide templates' : 'Templates'}</button>
  {/if}
  {#if canSave && !empty && !naming}
    <button type="button" class="qt-link" onclick={startSave}><Icon name="plus" size={12} /> Save as template</button>
  {/if}
</div>

<style>
  .qt { display: flex; flex-direction: column; gap: 6px; margin: 0 0 var(--s-3); }
  .qt.boxed { padding: var(--s-3); border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); }
  .qt-label { font-size: var(--t-xs); font-weight: 600; color: var(--ink-2); text-transform: uppercase; letter-spacing: 0.04em; }
  .qt-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .qt-row { display: flex; align-items: stretch; gap: 6px; }
  .qt-use {
    appearance: none; flex: 1; min-width: 0; min-height: 44px; display: flex; align-items: baseline; justify-content: space-between; gap: 10px;
    padding: 8px 12px; border: 1px solid var(--line-2); border-radius: var(--r-sm); background: var(--bg-0); color: var(--ink-0);
    font: inherit; font-size: var(--t-sm); text-align: left; cursor: pointer;
  }
  .qt-use:hover { border-color: var(--ink-3); }
  .qt-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .qt-sum { color: var(--ink-3); font-size: var(--t-xs); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .qt-rm { appearance: none; width: 36px; flex: none; border: 1px solid var(--line); border-radius: var(--r-sm); background: none; color: var(--ink-3); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
  .qt-rm:hover { color: var(--ink-0); }
  .qt-save { display: flex; flex-direction: column; gap: 6px; margin: var(--s-2) 0; }
  .qt-save-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .qt-input { flex: 1 1 200px; min-height: 36px; padding: 6px 10px; font: inherit; font-size: 16px; color: var(--ink-0); background: var(--bg-0); border: 1px solid var(--line-2); border-radius: var(--r-sm); }
  .qt-input:focus { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .qt-hint { font-size: var(--t-xs); color: var(--ink-3); }
  .qt-acts { display: flex; gap: 14px; flex-wrap: wrap; }
  .qt-acts:empty { display: none; }
  .qt-link { appearance: none; background: none; border: 0; padding: 4px 0; font: inherit; font-size: var(--t-sm); color: var(--ink-2); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
  .qt-link:hover { color: var(--ink-0); }
</style>
