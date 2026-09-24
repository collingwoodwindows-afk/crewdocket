<script>
  // ═══════════════════════════════════════════════════════════════════════
  // IMPORT LEADS — recover every website enquiry the webhook never delivered.
  //
  // The Formspree webhook was never connected, so every submission since the
  // form went up is sitting in Formspree's own dashboard and not in the app.
  // Formspree keeps them all and exports them as CSV. This takes that export,
  // matches its columns by name, shows exactly what it is about to create and
  // what it is about to skip, and writes the lot in one transaction.
  //
  // NOTHING HERE CONTACTS ANYBODY. It creates lead records. An imported lead
  // is stamped `_createdBy: 'lead-import'` and lands on the pipeline board as
  // a new enquiry, exactly where a webhook-delivered one would.
  import { store, patchData, viewerName } from './store.svelte.js';
  import { parseLeadPaste, importLeads } from './leadImport.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import Modal from './Modal.svelte';
  import Icon from './Icon.svelte';

  let { open = $bindable(false) } = $props();

  let text = $state('');
  let busy = $state(false);

  const parsed = $derived(parseLeadPaste(text));

  // The same dedupe rule the store runs at write time, so the preview and the
  // result agree. Anything already in the lead book OR the client book by
  // phone or email is a person we already have.
  const digits = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  const mail = (e) => String(e || '').trim().toLowerCase();
  const known = $derived.by(() => {
    const phones = new Set(), emails = new Set();
    for (const r of [...(store.leads || []), ...(store.clients || [])]) {
      const d = digits(r?.phone); if (d) phones.add(d);
      const m = mail(r?.email);   if (m) emails.add(m);
    }
    return { phones, emails };
  });
  const split = $derived.by(() => {
    const fresh = [], dupes = [];
    const seenP = new Set(known.phones), seenE = new Set(known.emails);
    for (const r of parsed.rows) {
      const d = digits(r.phone), m = mail(r.email);
      if ((d && seenP.has(d)) || (m && seenE.has(m))) { dupes.push(r); continue; }
      if (d) seenP.add(d);
      if (m) seenE.add(m);
      fresh.push(r);
    }
    return { fresh, dupes };
  });

  async function run() {
    if (busy || !split.fresh.length) return;
    busy = true;
    try {
      const res = await importLeads(split.fresh, { patchData, viewerName });
      toast.success(
        res.created
          ? res.created + (res.created === 1 ? ' lead added' : ' leads added') +
            (res.skipped ? ' · ' + res.skipped + ' already on the books' : '')
          : 'Everything in that list is already on the books.'
      );
      text = '';
      open = false;
    } catch (e) {
      toast.error(actionFailed('import those leads', e));
    } finally { busy = false; }
  }

  function when(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
  }
</script>

<Modal bind:open title="Import leads" size="lg">
  <div class="imp">
    <p class="lede">
      Open your form on <strong>formspree.io</strong>, go to <strong>Submissions</strong>, press
      <strong>Export</strong> (CSV), then open that file and paste the whole thing here. Nothing
      is sent to anybody — this only creates lead records.
    </p>

    <label class="field">
      <span class="field-l">Paste the export</span>
      <textarea
        class="field-in"
        bind:value={text}
        rows="7"
        spellcheck="false"
        autocapitalize="none"
        autocorrect="off"
        placeholder={'Submitted At,Name,Email,Phone,Message\n2026-08-14 09:12,Jane Doe,jane@…,705-555-0134,Looking for a quote'}
      ></textarea>
    </label>

    {#if text.trim() && parsed.rows.length === 0}
      <p class="warn"><span class="dot" data-tone="amber" aria-hidden="true"></span>
        Nothing readable in that. It needs the header row too — the line with
        <em>Name</em>, <em>Email</em> and so on — not just the rows underneath it.
      </p>
    {:else if parsed.rows.length}
      <div class="tally">
        <span class="t-big">{split.fresh.length}</span>
        <span class="t-l">{split.fresh.length === 1 ? 'lead to add' : 'leads to add'}</span>
        {#if split.dupes.length}<span class="t-sub">{split.dupes.length} already on the books</span>{/if}
        {#if parsed.badRows}<span class="t-sub">{parsed.badRows} with no phone or email</span>{/if}
      </div>

      {#if parsed.unmapped.length}
        <p class="note">Columns kept as notes: {parsed.unmapped.join(', ')}</p>
      {/if}

      {#if split.fresh.length}
        <ul class="preview">
          {#each split.fresh.slice(0, 8) as r, i (i)}
            <li class="pv">
              <span class="pv-name">{r.name || r.email || r.phone}</span>
              <span class="pv-meta">{[r.phone, r.email, when(r.createdAt)].filter(Boolean).join(' · ')}</span>
            </li>
          {/each}
        </ul>
        {#if split.fresh.length > 8}
          <p class="note">…and {split.fresh.length - 8} more.</p>
        {/if}
      {/if}
    {/if}

    <div class="acts">
      <button class="go" type="button" disabled={busy || !split.fresh.length} onclick={run}>
        {busy ? 'Adding…' : split.fresh.length ? 'Add ' + split.fresh.length + (split.fresh.length === 1 ? ' lead' : ' leads') : 'Nothing to add'}
      </button>
      <button class="ghost" type="button" onclick={() => { text = ''; open = false; }}>Cancel</button>
    </div>
  </div>
</Modal>

<style>
  .imp { display: flex; flex-direction: column; gap: var(--s-4); min-width: 0; }
  .lede { margin: 0; font-size: var(--t-sm); color: var(--ink-2); line-height: 1.55; }
  .lede strong { color: var(--ink-1); font-weight: 600; }
  .field { display: flex; flex-direction: column; gap: var(--s-2); min-width: 0; }
  .field-l { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .field-in {
    width: 100%; resize: vertical; font: inherit;
    /* 16px floor: anything smaller and iOS zooms the sheet on focus. */
    font-size: var(--t-md); line-height: 1.45; color: var(--ink-0);
    background: var(--bg-1); border: 1px solid var(--panel-line); border-radius: var(--r-md);
    padding: var(--s-3); font-family: var(--font-mono);
  }
  .field-in:focus { outline: none; border-color: var(--accent-edge); }
  .warn { margin: 0; display: flex; gap: var(--s-2); align-items: flex-start; font-size: var(--t-sm); color: var(--ink-2); line-height: 1.5; }
  .warn em { color: var(--ink-1); font-style: normal; font-weight: 600; }
  .dot { width: 6px; height: 6px; border-radius: 50%; flex: none; margin-top: 7px; }
  .dot[data-tone="amber"] { background: var(--amber); }
  .tally { display: flex; align-items: baseline; gap: var(--s-2); flex-wrap: wrap; }
  .t-big { font-size: var(--t-2xl); font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
  .t-l { font-size: var(--t-base); font-weight: 500; color: var(--ink-1); }
  .t-sub { font-size: var(--t-sm); font-weight: 450; color: var(--ink-3); }
  .t-sub + .t-sub::before { content: '·'; margin-right: var(--s-2); color: var(--ink-4); }
  .note { margin: 0; font-size: var(--t-sm); color: var(--ink-3); line-height: 1.45; }
  .preview { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
  .pv { display: flex; flex-direction: column; gap: 2px; padding: var(--s-3) 0; border-bottom: 1px solid var(--line); min-width: 0; }
  .pv-name { font-size: var(--t-md); font-weight: 600; color: var(--ink-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pv-meta { font-size: var(--t-sm); font-weight: 450; color: var(--ink-3); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .acts { display: flex; gap: var(--s-2); }
  .go {
    flex: 1.5 1 0; min-height: 48px; padding: 0 var(--s-3); border-radius: var(--r-md); border: 0;
    background: var(--accent-solid); color: #fff; font: inherit; font-size: var(--t-base); font-weight: 600; cursor: pointer;
  }
  .go:disabled { background: var(--bg-3); color: var(--ink-4); cursor: default; }
  .ghost {
    flex: 1 1 0; min-height: 48px; padding: 0 var(--s-3); border-radius: var(--r-md);
    background: var(--bg-2); border: 1px solid var(--line-2); color: var(--ink-1);
    font: inherit; font-size: var(--t-base); font-weight: 600; cursor: pointer;
  }
</style>
