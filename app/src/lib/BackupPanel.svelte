<script>
  // ═══════════════════════════════════════════════════════════════════════
  // BackupPanel — one button, and the truth about what it saves
  // ═══════════════════════════════════════════════════════════════════════
  // Sits in Settings, under the owner gate that already wraps that page. Every
  // rule lives in lib/backup.js (a leaf with its own node-executable suite);
  // this file is presentation, one click handler, and a per-device stamp.
  //
  // TONE. This is reassuring, not alarming. It states what is in the copy and
  // what is not, and then gets out of the way. No red, no warning triangle,
  // no nagging about how long it has been — a panel that scolds is a panel
  // people stop reading.
  //
  // COST. The counts are read live off the store, but summarizeBackup() only
  // walks array lengths — it never serializes the fat doc. The one expensive
  // step (stringify + UTF-8 measure of ~150-300 KB) happens on the click and
  // nowhere else.
  //
  // EXPORT ONLY. There is no "restore from file" here and there must not be:
  // writing a whole document back is exactly the shape of the write that
  // destroyed 27 leads once already. The copy says so, plainly.
  import { store } from './store.svelte.js';
  import { shortName, businessName } from './business.js';
  import { toast } from './toast.svelte.js';
  import { timeAgo } from './format.js';
  import Icon from './Icon.svelte';
  import {
    buildBackup, summarizeBackup, downloadBackup, backupFilename,
    readLastBackup, recordLastBackup, formatBytes
  } from './backup.js';

  let last = $state(readLastBackup());
  let busy = $state(false);

  const ready = $derived(store.loadState === 'ready' && !!store.raw);

  // Live counts, straight off what is already in memory. Cheap: array lengths
  // only. `data` is store.raw, so the lead rows resolve under whichever key
  // they are actually stored with.
  const summary = $derived(summarizeBackup({ data: store.raw, quotes: store.quotes }));

  // Zero-row collections are real information on a young workspace, but on
  // Sam's book they are noise in a list of fourteen. Shown only when the
  // workspace has nothing in it at all.
  const anyRows = $derived(summary.totalRows > 0);
  const rows = $derived(anyRows ? summary.rows.filter(r => r.count > 0) : summary.rows);
  const hiddenEmpty = $derived(anyRows ? summary.rows.filter(r => r.count === 0).length : 0);

  // The size of the last copy, or the doc probe as a stand-in before the first
  // one. store.docBytes measures cwc/data only, so it reads a little low —
  // labelled "about" for exactly that reason.
  const approxBytes = $derived(last?.bytes || 0);

  async function take() {
    if (busy || !ready) return;
    busy = true;
    // One frame so the button paints its working label before the main thread
    // goes away to serialize a few hundred KB.
    await new Promise((r) => setTimeout(r, 0));
    try {
      const backup = buildBackup({ data: store.raw, quotes: store.quotes });
      // Named for the business, so it is findable in Downloads next to anything else.
      const slug = String(shortName() || businessName() || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
      const res = downloadBackup(backup, { filename: backupFilename(backup, (slug || 'crewdocket') + '-backup') });
      last = recordLastBackup(backup, res.filename);
      toast.success(`${backup.totalRows.toLocaleString()} records saved to ${res.filename}`, { icon: 'archive' });
    } catch (e) {
      // The raw exception here is a serialize/quota/file-handle failure whose
      // text names nothing a person can act on. What matters is that the book
      // is untouched — nothing writes to Firestore on this path at all.
      console.error('[backup]', e);
      toast.error("Couldn't write the backup file. Nothing was saved — try again.");
    } finally {
      busy = false;
    }
  }
</script>

<div class="bk">
  <p class="bk-lead">
    A copy of your business records, saved straight to this device as one
    readable file. Nothing is sent anywhere and nothing in your account
    changes — it only reads what the app already has open.
  </p>

  <div class="bk-card">
    <div class="bk-card-head">
      <span class="bk-card-title">What goes in the file</span>
      <span class="bk-card-meta">
        <strong class="num">{summary.totalRows.toLocaleString()}</strong> records
        {#if approxBytes > 0}<span class="bk-sep">·</span>about <span class="num">{formatBytes(approxBytes)}</span>{/if}
      </span>
    </div>

    <ul class="bk-list">
      {#each rows as row (row.key)}
        <li class="bk-row">
          <span class="bk-name">{row.label}</span>
          <span class="bk-count num">{row.count.toLocaleString()}</span>
          <span class="bk-unit">{row.kind === 'map' ? (row.count === 1 ? 'setting' : 'settings') : (row.count === 1 ? 'record' : 'records')}</span>
        </li>
      {/each}
    </ul>

    {#if hiddenEmpty > 0}
      <p class="bk-note">
        <span class="num">{hiddenEmpty}</span> other {hiddenEmpty === 1 ? 'collection is' : 'collections are'}
        empty right now and go in the file as empty lists.
      </p>
    {/if}
  </div>

  <div class="bk-act">
    <button class="btn btn-primary" type="button" disabled={!ready || busy} onclick={take}>
      <Icon name="archive" size={13} />
      {busy ? 'Saving…' : 'Save a copy'}
    </button>

    <span class="bk-last">
      {#if !ready}
        Loading your records…
      {:else if last}
        <span class="bk-dot" aria-hidden="true"></span>
        Last copy from this device {timeAgo(last.at)}{last.totalRows ? ` · ${last.totalRows.toLocaleString()} records` : ''}
      {:else}
        No copy has been taken on this device yet.
      {/if}
    </span>
  </div>

  <p class="bk-fine">
    It's a point-in-time copy of the business records — clients, jobs,
    invoices, quotes, leads, crew pay and your settings, exactly as they stand
    the moment you tap. It does not include job photos, or your text-message
    history with customers — those are stored outside this document and aren't
    part of the copy. Anything entered after you save it is not in it, so take
    a fresh one when it matters.
  </p>
  <p class="bk-fine">
    Saving is all this does. There's no load-it-back button on purpose:
    restoring a whole document in one write is how records get overwritten, so
    putting a file back is a deliberate job done by hand, with the file open in
    front of you.
  </p>
</div>

<style>
  .bk { display: flex; flex-direction: column; gap: var(--s-4); }

  .bk-lead {
    margin: 0;
    max-width: 68ch;
    font-size: var(--t-sm);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-2);
  }

  /* The one card on the panel — first surface, hairline, no fill games. */
  .bk-card {
    background: var(--bg-1);
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    padding: var(--s-3) var(--s-4) var(--s-2);
  }
  .bk-card-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
  }
  .bk-card-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .bk-card-meta { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .bk-card-meta strong { font-weight: 600; color: var(--ink-1); }
  .bk-sep { padding: 0 6px; color: var(--ink-4); }

  .bk-list {
    list-style: none;
    margin: 0;
    padding: 0;
    /* Two columns of rows on a wide panel; one on a phone. Grid, so the
       hairlines line up across both columns. */
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    column-gap: var(--s-6);
  }
  .bk-row {
    display: grid;
    grid-template-columns: 1fr auto auto;
    align-items: baseline;
    gap: 8px;
    padding: 7px 0;
    border-bottom: 1px solid var(--line);
    font-size: var(--t-xs);
  }
  .bk-name { color: var(--ink-2); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bk-count { color: var(--ink-0); font-weight: 600; }
  .bk-unit { color: var(--ink-4); }
  .bk-note { margin: var(--s-2) 0 var(--s-1); font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; }

  .bk-act {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .bk-last {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
  }
  /* The single accent on this panel: a quiet dot saying a copy exists. */
  .bk-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); flex: none; }

  .bk-fine {
    margin: 0;
    max-width: 68ch;
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-3);
  }

  /* ───────── Button — same recipe as the rest of Settings. Svelte scopes
       styles, so the page's .btn cannot reach in here. ───────── */
  .btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 0 14px;
    min-height: 34px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0;
    white-space: nowrap;
    cursor: pointer;
    border: 1px solid var(--panel-line);
    background: var(--bg-3);
    color: var(--ink-1);
    flex: none;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .btn:hover:not(:disabled) { background: var(--sheet-2); border-color: var(--line-2); color: var(--ink-0); }
  .btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .btn:disabled { opacity: 0.42; cursor: not-allowed; }
  /* SOLID accent under a white label — the one place --accent-solid is used. */
  .btn-primary { background: var(--accent-solid); border-color: var(--accent-solid); color: #fff; }
  .btn-primary:hover:not(:disabled) { background: var(--accent-solid-hover); border-color: var(--accent-solid-hover); color: #fff; }

  @media (hover: none), (any-pointer: coarse) {
    .btn { min-height: 44px; }
  }

  /* Page-local cosmetic collapse — the count list goes to one column before
     the panel itself is anywhere near narrow. 560 is the allowed page-local
     cosmetic width, not a system breakpoint. */
  @media (max-width: 560px) {
    .bk-list { grid-template-columns: minmax(0, 1fr); }
    .bk-act { align-items: flex-start; flex-direction: column; gap: var(--s-2); }
  }
</style>
