<script>
  // ═══════════════════════════════════════════════════════════════════════
  // IMPORT CLIENTS — bring the customer list you already have.
  //
  // Pick the CSV a spreadsheet, Jobber, Housecall Pro, QuickBooks or Google
  // Contacts exports (or paste straight out of a spreadsheet). Columns are
  // matched by their headers (lib/clientImport.js); the sheet shows which
  // column became what and exactly how many clients it will add before
  // anything is written. Nothing contacts anybody.
  import { store, patchData, viewerName } from './store.svelte.js';
  import { parseClientFile, splitNew, importClients } from './clientImport.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import Modal from './Modal.svelte';

  let { open = $bindable(false) } = $props();

  let text = $state('');
  let fileName = $state('');
  let busy = $state(false);

  const parsed = $derived(parseClientFile(text));
  const split = $derived(splitNew(parsed.rows, (store.clients || []).filter((c) => c?.type !== 'lead')));

  const FIELD_WORDS = { name: 'Name', first: 'First name', last: 'Last name', company: 'Company', phone: 'Phone', email: 'Email', street: 'Street', address: 'Address', formatted: 'Address', city: 'City', region: 'Province', postal: 'Postal code', notes: 'Notes', tags: 'Tags' };
  const mapped = $derived(Object.entries(parsed.columns).map(([f, h]) => `${FIELD_WORDS[f] || f} ← ${h}`));

  async function pickFile(e) {
    // Held before the await: currentTarget is null once the event has
    // finished dispatching, and resetting it threw "Cannot set properties
    // of null" — a background-error toast on every import.
    const input = e.currentTarget;
    const f = input.files && input.files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { toast.error('That file is over 5 MB — export just the client list.'); return; }
    try {
      text = await f.text();
      fileName = f.name;
    } catch (err) { toast.error(actionFailed('read that file', err)); }
    input.value = '';
  }

  async function run() {
    if (busy || !split.fresh.length) return;
    busy = true;
    try {
      const res = await importClients(split.fresh, { patchData, viewerName });
      toast.success(res.created
        ? res.created + (res.created === 1 ? ' client added' : ' clients added') + (res.skipped ? ' · ' + res.skipped + ' already in your book' : '')
        : 'Everyone in that list is already in your book.');
      text = ''; fileName = '';
      open = false;
    } catch (e) {
      toast.error(actionFailed('import those clients', e));
    } finally { busy = false; }
  }
</script>

<Modal bind:open title="Import clients" size="lg">
  <div class="imp">
    <p class="lede">
      Export your customer list as a <strong>CSV</strong> — from a spreadsheet, Jobber, Housecall
      Pro, QuickBooks or Google Contacts — and pick the file, or paste the rows (with their
      header line) straight from a spreadsheet. Nothing is sent to anybody.
    </p>

    <div class="pick">
      <label class="pick-btn">
        <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" onchange={pickFile} />
        Choose a file
      </label>
      {#if fileName}<span class="pick-name">{fileName}</span>{/if}
    </div>

    <label class="field">
      <span class="field-l">{fileName ? 'Or paste instead' : 'Or paste the rows'}</span>
      <textarea
        class="field-in"
        bind:value={text}
        rows="6"
        spellcheck="false"
        autocapitalize="none"
        autocorrect="off"
        oninput={() => { fileName = ''; }}
        placeholder={'Name,Phone,Email,Address\nDana Whitfield,705-555-0142,dana@…,14 Birch Lane'}
      ></textarea>
    </label>

    {#if text.trim() && parsed.rows.length === 0}
      <p class="warn"><span class="dot" data-tone="amber" aria-hidden="true"></span>
        Nothing readable in that. It needs the header row too — the line with
        <em>Name</em>, <em>Phone</em> and so on — not just the rows underneath it.
      </p>
    {:else if parsed.rows.length}
      <div class="tally">
        <span class="t-big">{split.fresh.length}</span>
        <span class="t-l">{split.fresh.length === 1 ? 'client to add' : 'clients to add'}</span>
        {#if split.dupes.length}<span class="t-sub">{split.dupes.length} already in your book</span>{/if}
        {#if parsed.skipped}<span class="t-sub">{parsed.skipped} empty {parsed.skipped === 1 ? 'row' : 'rows'}</span>{/if}
      </div>

      {#if mapped.length}
        <p class="note">{mapped.join(' · ')}. Other columns are kept in each client's notes.</p>
      {/if}

      {#if split.fresh.length}
        <ul class="preview">
          {#each split.fresh.slice(0, 8) as r, i (i)}
            <li class="pv">
              <span class="pv-name">{r.name}</span>
              <span class="pv-meta">{[r.phone, r.email, r.address].filter(Boolean).join(' · ') || 'no phone, email or address'}</span>
            </li>
          {/each}
        </ul>
        {#if split.fresh.length > 8}<p class="note">…and {split.fresh.length - 8} more.</p>{/if}
      {/if}
    {/if}

    <div class="acts">
      <button class="go" type="button" disabled={busy || !split.fresh.length} onclick={run}>
        {busy ? 'Adding…' : split.fresh.length ? 'Add ' + split.fresh.length + (split.fresh.length === 1 ? ' client' : ' clients') : 'Nothing to add'}
      </button>
      <button class="ghost" type="button" onclick={() => { text = ''; fileName = ''; open = false; }}>Cancel</button>
    </div>
  </div>
</Modal>

<style>
  .imp { display: flex; flex-direction: column; gap: var(--s-4); min-width: 0; }
  .lede { margin: 0; font-size: var(--t-sm); color: var(--ink-2); line-height: 1.55; }
  .lede strong { color: var(--ink-1); font-weight: 600; }
  .pick { display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; }
  .pick-btn {
    position: relative; display: inline-flex; align-items: center; min-height: 44px; padding: 0 var(--s-4);
    border-radius: var(--r-md); background: var(--bg-2); border: 1px solid var(--line-2);
    color: var(--ink-1); font-size: var(--t-base); font-weight: 600; cursor: pointer;
  }
  .pick-btn:focus-within { outline: 2px solid var(--accent-edge); outline-offset: 2px; }
  .pick-btn input { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; }
  .pick-name { font-size: var(--t-sm); color: var(--ink-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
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
