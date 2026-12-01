<script>
  // Dense data table — the workhorse list component for transactional pages
  // (Invoices, Quotes, Clients, Leads, Commercial). Replaces per-page card
  // grids with the table pattern Linear/Stripe/Mercury use: hairline rows,
  // sticky header, sortable columns, hover → click anywhere to open,
  // keyboard nav (j/k or arrow keys + Enter), bulk-select toolbar that
  // slides in when any row is selected.
  //
  // The component is render-prop / snippet-driven: callers pass `columns`
  // (an array of definitions) and a `row` snippet that renders one row's
  // cells. Cells are placed in the grid by the COLUMN's grid-template, so
  // the row snippet just emits a `<td>`-equivalent per column in order.
  //
  // Usage:
  //   <DataTable
  //     {columns}
  //     items={filtered}
  //     selectable
  //     bind:selected
  //     onopen={(item) => openInvoice(item.id)}
  //   >
  //     {#snippet row(item, isSelected)}
  //       <span>...col 1...</span>
  //       <span>...col 2...</span>
  //       ...
  //     {/snippet}
  //     <!-- optional: a designed ≤720px row, replacing the generic flatten -->
  //     {#snippet phoneRow(item, isSelected)}
  //       <span class="my-row">...two lines...</span>
  //     {/snippet}
  //   </DataTable>
  //
  // Columns:
  //   { key, label, width, align?, sortable?, sortFn?, mono?, sticky? }
  //   - width: any valid grid-track value (e.g. '1fr', 'minmax(120px, 1fr)',
  //     '80px', 'minmax(0, 1.5fr)')
  //   - align: 'left' | 'right' | 'center' — defaults to 'left'
  //   - sortable: if true, header is a button that toggles sort on this col
  //   - sortFn: (a, b) => number; defaults to comparing item[key] lex/numeric
  //   - mono: tabular monospace for column body (good for amounts/IDs)
  //   - sticky: first column can be sticky on horizontal scroll (rarely used
  //     in our grids since they fit in viewport)

  import { untrack } from 'svelte';
  import { longPress } from './comms/ui.js';

  let {
    columns = [],
    items = [],
    selectable = false,
    selected = $bindable(new Set()),
    // TOUCH SELECTION MODE. A finger has no hover, so a selectable table on a
    // phone painted an empty checkbox at the start of every row, permanently —
    // a column of hollow squares that read as broken controls. On touch the
    // boxes show only while `selecting` is on (the caller renders the Select /
    // Done control, e.g. in its panel header) or while anything is ticked.
    // A mouse is unaffected: boxes stay where they always were.
    selecting = $bindable(false),
    onopen = null,
    // onhold(item) — OPTIONAL. Hold a designed phone row (touch) for its
    // context menu, the gesture the hand-built lists (Jobs, Clients, Leads,
    // Quotes, Comms) all answer. Inert without a phoneRow, and on a desk.
    onhold = null,
    density = $bindable('comfortable'),  // 'comfortable' | 'compact'
    defaultSort = null,            // { key, dir: 'asc' | 'desc' }
    rowKey = (item) => item.id,
    bulkActions = null,            // snippet — appears in bulk-bar when rows selected
    empty = null,                  // snippet — empty state
    maxHeight = null,              // e.g. '70vh' — see the sticky-header note below
    phoneRow = null,               // snippet (item, isSelected) — OPTIONAL, see below
    row                            // snippet (item, isSelected) — required
  } = $props();

  // ─── A NOTE ON `phoneRow` (optional) ───────────────────────────────────
  // The ≤720px fallback in this component is a GENERIC FLATTEN: every column
  // cell becomes its own full-width line inside a stacked card. It is honest
  // for a 3-column table and useless for a 6-column one — on Invoices it
  // rendered a six-line, label-less card at roughly four rows per screen.
  //
  // A caller that has designed a real phone row passes `phoneRow`, and below
  // 720px THAT snippet renders instead of `row` (one DOM, not two — the
  // branch is a media-query-driven swap, not a CSS hide). The row element
  // gains `.dt-phone`, which opts it out of every flatten rule, and this
  // component owns exactly one thing about the result: the box. It is a
  // padded vertical stack, so a two-line phone row lands at ≈60px and 9-10
  // rows fit a screen. Everything inside those lines belongs to the caller.
  //
  // Callers that pass nothing are untouched: no matcher runs, no class is
  // added, the generic flatten stays the fallback it always was.
  // 720px — the phone-recomposition breakpoint, matching the CSS block at the
  // bottom of this file. No third width, ever. Seeded at init rather than in
  // the effect so a phone's FIRST paint is already the phone row; seeding
  // after mount would flash one frame of six-line cards on every list open.
  const NARROW_MQ = '(max-width: 720px)';
  let narrow = $state(
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia(NARROW_MQ).matches
      : false
  );
  $effect(() => {
    if (!phoneRow || typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(NARROW_MQ);
    narrow = mq.matches;
    const onChange = (e) => { narrow = e.matches; };
    try { mq.addEventListener('change', onChange); } catch (_) { return; }
    return () => { try { mq.removeEventListener('change', onChange); } catch (_) {} };
  });
  const usePhoneRow = $derived(!!phoneRow && narrow);

  // ─── A NOTE ON THE STICKY HEADER ───────────────────────────────────────
  // `.dt-head` is position:sticky, but stickiness resolves against the
  // nearest SCROLLPORT — and `.dt-scroll` is one, because `overflow-x: auto`
  // forces the `visible` on the other axis to compute to `auto` too. That
  // scrollport is as tall as its content, so it never scrolls vertically and
  // the header therefore never sticks: on desktop today the column labels
  // simply scroll away with the rows.
  //
  // The horizontal scroller can't just be dropped — the columns' minmax()
  // px floors (≈800px on Invoices) genuinely overflow a narrow desktop
  // content column, and removing it would push that overflow onto the PAGE.
  // So the fix is opt-in: pass `maxHeight` and `.dt-scroll` becomes a real
  // bounded two-axis scrollport, at which point sticky works as intended.
  // Callers that stack this under another sticky bar can offset the header
  // with `--dt-head-top`.

  // `defaultSort` is a one-time seed (callers pass a static literal); read it in
  // a closure (untrack) so sort starts from it but then mutates freely via
  // toggleSort, without re-binding to the prop.
  let sort = $state(untrack(() => defaultSort) || { key: null, dir: 'desc' });
  let focusedIndex = $state(-1);  // for keyboard nav

  function toggleSort(col) {
    if (!col.sortable) return;
    if (sort.key === col.key) {
      sort = { key: col.key, dir: sort.dir === 'asc' ? 'desc' : 'asc' };
    } else {
      sort = { key: col.key, dir: 'asc' };
    }
  }

  const sortedItems = $derived.by(() => {
    if (!sort.key) return items;
    const col = columns.find(c => c.key === sort.key);
    if (!col) return items;
    const cmp = col.sortFn || ((a, b) => {
      const av = a?.[col.key];
      const bv = b?.[col.key];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return av - bv;
      return String(av).localeCompare(String(bv));
    });
    const dir = sort.dir === 'asc' ? 1 : -1;
    return items.slice().sort((a, b) => cmp(a, b) * dir);
  });

  function toggleSelect(item, e) {
    e?.stopPropagation();
    const id = rowKey(item);
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    selected = next;
  }

  // Tri-state, computed once. `selected.size === items.length` alone reads
  // TRUE on an empty table (0 === 0), which had the header checkbox
  // announcing itself as "checked, Deselect all" over a list of nothing.
  const allSelected  = $derived(sortedItems.length > 0 && selected.size === sortedItems.length);
  const someSelected = $derived(selected.size > 0 && !allSelected);

  function toggleSelectAll() {
    if (!sortedItems.length) return;
    if (allSelected) {
      selected = new Set();
    } else {
      selected = new Set(sortedItems.map(rowKey));
    }
  }

  function clearSelection() { selected = new Set(); }

  function activate(item) {
    if (onopen) onopen(item);
  }

  function onRowKey(e, item, idx) {
    if (e.key === 'Enter') { e.preventDefault(); activate(item); return; }
    if (e.key === ' ' && selectable) { e.preventDefault(); toggleSelect(item); return; }
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      focusedIndex = Math.min(sortedItems.length - 1, idx + 1);
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      focusedIndex = Math.max(0, idx - 1);
      return;
    }
    // A 400-row invoice list is exactly where Home/End earn their keep.
    if (e.key === 'Home') { e.preventDefault(); focusedIndex = 0; return; }
    if (e.key === 'End')  { e.preventDefault(); focusedIndex = sortedItems.length - 1; return; }
    if (e.key === 'Escape') clearSelection();
  }

  // ROVING TABINDEX. Every row used to be tabindex="0", so Tab walked all
  // 400 invoices one at a time and there was no way past the table short of
  // holding the key down. The list is ONE tab stop; arrows (or j/k) move
  // within it — the standard grid/listbox contract.
  const activeRowIdx = $derived(
    focusedIndex >= 0 && focusedIndex < sortedItems.length ? focusedIndex : 0
  );

  // Build grid-template-columns string: select checkbox + columns
  const bareTemplate = $derived(columns.map(c => c.width || '1fr').join(' '));
  const gridTemplate = $derived(selectable ? '28px ' + bareTemplate : bareTemplate);

  // Auto-focus row when focusedIndex changes (for keyboard nav). Scoped to
  // THIS table's root — a document-wide query could focus a row in the
  // wrong table when two DataTables share a page.
  let rootEl;
  $effect(() => {
    if (focusedIndex < 0 || !rootEl) return;
    const el = rootEl.querySelector(`[data-row-idx="${focusedIndex}"]`);
    if (el) el.focus();
  });
</script>

<div class="dt" class:compact={density === 'compact'} class:selecting={selecting || selected.size > 0} bind:this={rootEl}>
  {#if selectable && selected.size > 0}
    <!-- Bulk-action bar — slides in when rows are selected. -->
    <header class="bulk-bar" role="region" aria-label="Bulk actions">
      <button class="bulk-close" type="button" onclick={clearSelection} title="Clear selection">×</button>
      <span class="bulk-count">{selected.size} selected</span>
      <span class="bulk-spacer"></span>
      {#if bulkActions}{@render bulkActions(selected, clearSelection)}{/if}
    </header>
  {/if}

  <div class="dt-scroll" class:bounded={!!maxHeight} style:max-height={maxHeight || null}>
    <div class="dt-grid" style:--cols={gridTemplate} style:--cols-bare={bareTemplate}>
      <!-- Header. No role="row" — there is no role="table"/"rowgroup" above
           it, and an orphaned row role is worse than none: it promises a
           table structure that assistive tech then can't navigate. -->
      <div class="dt-head">
        {#if selectable}
          <button
            class="dt-checkbox dt-checkbox-all"
            type="button"
            onclick={toggleSelectAll}
            aria-label={allSelected ? 'Deselect all' : 'Select all'}
            aria-checked={allSelected ? 'true' : someSelected ? 'mixed' : 'false'}
            role="checkbox"
          >
            {#if allSelected}
              <svg viewBox="0 0 12 12" width="11" height="11"><path d="M2 6.5 L5 9 L10 3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
            {:else if someSelected}
              <svg viewBox="0 0 12 12" width="11" height="11"><line x1="3" y1="6" x2="9" y2="6" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
            {/if}
          </button>
        {/if}
        {#each columns as col (col.key)}
          {#if col.sortable}
            <!-- The chevron is the only cue that a column is sorted, and a
                 chevron is invisible to a screen reader. Fold the state into
                 the name so "Amount, sorted descending" is actually said. -->
            <button
              class="dt-th sortable"
              type="button"
              data-align={col.align || 'left'}
              data-active={sort.key === col.key}
              aria-label={sort.key === col.key
                ? `${col.label}, sorted ${sort.dir === 'asc' ? 'ascending' : 'descending'}`
                : `${col.label}, not sorted`}
              onclick={() => toggleSort(col)}
            >
              <span>{col.label}</span>
              {#if sort.key === col.key}
                <svg viewBox="0 0 8 6" width="8" height="6" class="sort-ind" class:asc={sort.dir === 'asc'}>
                  <path d="M0 5 L4 1 L8 5" stroke="currentColor" stroke-width="1.2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              {/if}
            </button>
          {:else}
            <span class="dt-th" data-align={col.align || 'left'}>{col.label}</span>
          {/if}
        {/each}
      </div>

      <!-- Body rows -->
      {#if sortedItems.length === 0}
        <div class="dt-empty">
          {#if empty}{@render empty()}{:else}
            <p>No items.</p>
          {/if}
        </div>
      {:else}
        {#each sortedItems as item, i (rowKey(item))}
          {@const isSel = selected.has(rowKey(item))}
          <!-- No aria-label. It said "Open row" — and because aria-label
               REPLACES content for assistive tech, an invoice list read as
               four hundred buttons all named "Open row", with the client,
               the amount and the status all silently discarded. The row's
               own cells are the accessible name. -->
          <div
            class="dt-row"
            class:selected={isSel}
            class:dt-phone={usePhoneRow}
            data-row-idx={i}
            role="button"
            tabindex={i === activeRowIdx ? 0 : -1}
            onclick={() => activate(item)}
            onkeydown={(e) => onRowKey(e, item, i)}
            use:longPress={{ enabled: usePhoneRow && !!onhold, onHold: () => onhold?.(item) }}
          >
            {#if selectable}
              <button
                class="dt-checkbox"
                type="button"
                onclick={(e) => toggleSelect(item, e)}
                aria-label={isSel ? 'Deselect row' : 'Select row'}
                aria-checked={isSel}
                role="checkbox"
              >
                {#if isSel}
                  <svg viewBox="0 0 12 12" width="11" height="11"><path d="M2 6.5 L5 9 L10 3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>
                {/if}
              </button>
            {/if}
            {#if usePhoneRow}{@render phoneRow(item, isSel)}{:else}{@render row(item, isSel)}{/if}
          </div>
        {/each}
      {/if}
    </div>
  </div>
</div>

<style>
  .dt {
    display: flex;
    flex-direction: column;
    min-height: 0;
    position: relative;
  }

  .dt-scroll {
    overflow-x: auto;
    overflow-y: visible;
    min-width: 0;
  }
  /* Bounded mode — the scrollport gains a real height, so the sticky header
     has something to stick against. See the note in the script block. */
  .dt-scroll.bounded { overflow-y: auto; }

  .dt-grid {
    display: grid;
    grid-template-columns: var(--cols);
    /* Fill the container and let columns distribute by their fr ratios.
       (Was `max-content`, which sized the grid to its widest cell's content
       and pushed wide free-text columns — and the money column past them —
       off the right edge behind a horizontal scroll.) The minmax() px floors
       on each column still force .dt-scroll to scroll when a desktop viewport
       is genuinely too narrow to honor them. Desktop overflow/truncation is
       handled in the ≥721px block at the bottom of this stylesheet. */
    min-width: 0;
    width: 100%;
  }

  /* Header */
  .dt-head {
    display: grid;
    grid-template-columns: subgrid;
    grid-column: 1 / -1;
    align-items: center;
    position: sticky;
    /* Offsettable — a page that stacks this under its own sticky bar sets
       --dt-head-top rather than the labels parking behind that bar. */
    top: var(--dt-head-top, 0px);
    z-index: 2;
    background: var(--bg-0);
    border-bottom: 1px solid var(--line);
  }
  .dt-th {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 10px 12px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
    background: transparent;
    border: none;
    text-align: left;
    cursor: default;
    font-family: inherit;
    white-space: nowrap;
  }
  .dt-th[data-align="right"]  { justify-content: flex-end; text-align: right; }
  .dt-th[data-align="center"] { justify-content: center;   text-align: center; }
  .dt-th.sortable { cursor: pointer; transition: color var(--d-fast) var(--ease-out); }
  .dt-th.sortable:hover { color: var(--ink-1); }
  .dt-th[data-active="true"] { color: var(--ink-0); }
  .sort-ind {
    transition: transform var(--d-fast) var(--ease-out);
  }
  .sort-ind:not(.asc) { transform: rotate(180deg); }

  /* Rows */
  .dt-row {
    display: grid;
    grid-template-columns: subgrid;
    grid-column: 1 / -1;
    align-items: center;
    border-bottom: 1px solid var(--line);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
    outline: none;
    position: relative;
  }
  .dt-row:last-child { border-bottom: none; }
  /* Hover — 2px cobalt rail slides in on the left edge. Reads as a focal
     affordance without changing layout. Same vocabulary used by ActionMenu
     items so the app speaks one language. */
  .dt-row::before {
    content: '';
    position: absolute;
    left: 0;
    top: 6px;
    bottom: 6px;
    width: 2px;
    background: var(--accent);
    border-radius: 0 2px 2px 0;
    opacity: 0;
    transform: scaleY(0.5);
    transform-origin: center;
    transition: opacity var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-spring);
    pointer-events: none;
  }
  /* Tokenised, not hard-coded rgb. These were literal rgba(5, 150, 105,…) —
     the raw value of --cwc-cobalt — so any future change to the one accent
     would have silently skipped the busiest surface in the app. */
  .dt-row:hover { background: color-mix(in srgb, var(--accent) 4%, transparent); }
  /* KEPT DELIBERATELY, and it is not the hover-lift the sweep removed
     everywhere else. Nothing moves: the rail sits at scaleY(0) at rest and
     grows to its own full height in place. It is a REVEAL of a 2px rail, the
     app's one row affordance — the same rail `.selected`, `:focus-visible`
     and Invoices' `.is-seen` marker all light. Removing the transform here
     would not calm anything, it would delete the signal. */
  .dt-row:hover::before { opacity: 0.65; transform: scaleY(1); }
  .dt-row:focus-visible {
    background: color-mix(in srgb, var(--accent) 7%, transparent);
    box-shadow: inset 0 0 0 1px var(--accent-edge);
  }
  .dt-row:focus-visible::before { opacity: 1; transform: scaleY(1); }
  .dt-row.selected {
    background: color-mix(in srgb, var(--accent) 6%, transparent);
  }
  .dt-row.selected::before { opacity: 1; transform: scaleY(1); }
  .dt-row.selected:hover { background: color-mix(in srgb, var(--accent) 10%, transparent); }

  /* Cell padding is applied via the consumer's snippet output. The grid
     positions things automatically. Each cell should be a `<span>` or
     element that the row snippet emits. Use `.cell` helper class for
     consistent padding/baseline. */
  .dt-row :global(> *:not(.dt-checkbox)) {
    padding: 14px 12px;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--t-sm);
    color: var(--ink-1);
  }
  .dt.compact .dt-row :global(> *:not(.dt-checkbox)) { padding: 8px 12px; }

  .dt-row :global(.cell-name) { font-weight: 600; color: var(--ink-0); }
  .dt-row :global(.cell-id)   { font-size: var(--t-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .dt-row :global(.cell-mono) { font-variant-numeric: tabular-nums; }
  /* Cell-amt is the column-aligned $ amount in tables. TABULAR not
     proportional — when 5 rows of dollar values stack, the decimal points
     and commas need to line up vertically. Sam's "numbers don't align"
     complaint on the Crew table traced to this single line being set the
     opposite way. Proportional belongs on hero amounts (DrillShell), not
     table cells. */
  .dt-row :global(.cell-amt)  { font-variant-numeric: tabular-nums; font-weight: 600; font-feature-settings: "tnum"; }
  .dt-row :global(.cell-right){ justify-content: flex-end; text-align: right; }
  .dt-row :global(.cell-muted){ color: var(--ink-3); }
  .dt-row :global(.cell-sub)  { font-size: var(--t-xs); color: var(--ink-3); }

  /* Checkbox */
  .dt-checkbox {
    appearance: none;
    background: transparent;
    border: 1.5px solid var(--line-2);
    border-radius: 4px;
    width: 16px; height: 16px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: white;
    margin: 0 6px;
    position: relative;
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  /* 16px is the right VISUAL size for a row checkbox but a 16px tap target
     is a miss-fest on a phone. An invisible ::before pads the hit area out
     without touching the box the eye sees — modestly with a mouse (a 44px
     pad on a pointer device just swallows clicks meant for the first data
     cell), out to the full 44px floor under a thumb. */
  .dt-checkbox::before {
    content: '';
    position: absolute;
    inset: -7px;
  }
  @media (hover: none), (any-pointer: coarse) {
    .dt-checkbox::before { inset: -14px; }
    /* The checkbox leaves the row, so its 28px track must leave the grid
       too — otherwise every cell auto-places one track to the left and the
       client column collapses into the 28px checkbox slot. */
    .dt:not(.selecting) .dt-checkbox { display: none; }
    .dt:not(.selecting) .dt-grid { grid-template-columns: var(--cols-bare); }
  }
  .dt-checkbox:hover { border-color: var(--cwc-cobalt-2); }
  .dt-checkbox:focus-visible {
    outline: 2px solid var(--accent-edge);
    outline-offset: 2px;
  }
  /* --accent-solid, not --cwc-cobalt: this box carries a white checkmark,
     and the brand blue under white is the case --accent-solid exists for. */
  .dt-row.selected .dt-checkbox,
  .dt-checkbox[aria-checked="true"],
  .dt-checkbox[aria-checked="mixed"] {
    background: var(--accent-solid);
    border-color: var(--accent-solid);
  }
  .dt-checkbox-all { margin-left: 6px; }

  /* Bulk bar */
  .bulk-bar {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: var(--s-3);
    padding: 10px 12px;
    background: var(--bg-2);
    border: 1px solid var(--accent-edge);
    border-radius: var(--r-md);
    margin-bottom: var(--s-2);
    animation: slideDown var(--d-norm) var(--ease-out);
  }
  @keyframes slideDown {
    from { opacity: 0; transform: translateY(-6px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  .bulk-close {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-2);
    cursor: pointer;
    font-size: 18px;
    line-height: 1;
    width: 22px; height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
    transition: background var(--d-fast) var(--ease-out);
  }
  .bulk-close:hover { background: rgba(15, 23, 42, 0.072); color: var(--ink-0); }
  .bulk-count {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
  }
  .bulk-spacer { flex: 1; }

  /* Empty — quiet but considered. Centered, sub-grade type, generous
     vertical breath. The consumer's `empty` snippet decides what to say. */
  .dt-empty {
    grid-column: 1 / -1;
    padding: var(--s-9) var(--s-5);
    text-align: center;
    color: var(--ink-2);
    font-size: var(--t-sm);
    line-height: 1.5;
  }
  .dt-empty p { margin: 0; }
  .dt-empty :global(p + p) { margin-top: 6px; color: var(--ink-3); font-size: var(--t-xs); }

  /* ─── Mobile: stack each row as a card instead of a horizontal table ───
     Below 720px the grid columns collapse to one — every cell becomes a
     full-width row inside a vertically-stacked card. Header bar disappears
     (column labels would have no value when there's only one column).

     THIS IS THE FALLBACK. Every flatten rule below is scoped
     `:not(.dt-phone)` so a caller that supplied a designed `phoneRow`
     snippet keeps its own row anatomy — see the note in the script block. */
  @media (max-width: 720px) {
    .dt-scroll { overflow-x: visible; }
    .dt-grid {
      grid-template-columns: 1fr !important;
      min-width: 0;
    }
    .dt-head { display: none; }
    .dt-row {
      grid-template-columns: minmax(0, 1fr);
      grid-column: 1;
      padding: var(--s-3);
      gap: 0;
      border-bottom: 1px solid var(--line);
    }
    .dt-row:not(.dt-phone) :global(> *:not(.dt-checkbox)) {
      padding: 4px 0;
      width: 100%;
      font-size: var(--t-sm);
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: var(--s-3);
      /* Long text (addresses, client names) ellipsis instead of wrapping
         a tall stack. The right side (amount) stays naturally wide. */
      min-width: 0;
    }
    .dt-row:not(.dt-phone) :global(> *:not(.dt-checkbox) > *:first-child) {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dt-row:not(.dt-phone) :global(.cell-right) { justify-content: flex-end; }
    .dt-row:not(.dt-phone) :global(.cell-amt) {
      /* Amount cells: keep number on the right, prevent the label/number
         pairing from being split awkwardly. */
      font-size: var(--t-sm);
      font-weight: 600;
    }
    .dt.compact .dt-row:not(.dt-phone) :global(> *:not(.dt-checkbox)) { padding: 3px 0; }

    /* ─── Designed phone row (`phoneRow` snippet) ───
       The component owns THE BOX and nothing else: a checkbox lane, then one
       padded vertical stack the caller fills with its own lines. Two lines
       land at ≈60px, so 9-10 rows fit a phone screen instead of four. */
    .dt-row.dt-phone {
      display: flex;
      align-items: center;
      padding: 0;
      gap: 0;
    }
    .dt-row.dt-phone .dt-checkbox { margin: 0 2px 0 12px; }
    .dt-row.dt-phone :global(> *:not(.dt-checkbox)) {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      flex-direction: column;
      align-items: stretch;
      justify-content: center;
      gap: 3px;
      padding: 9px 12px;
      font-size: var(--t-sm);
      color: var(--ink-1);
    }
    /* Selection checkbox stays at the top-left corner. The visual box stays
       16px; an invisible centered ::before extends the touch target to the
       44px iOS floor (same trick as .ico-btn). */
    .dt-checkbox { margin: 0 8px 0 0; position: relative; }
    .dt-checkbox::before {
      content: '';
      position: absolute;
      left: 50%;
      top: 50%;
      width: 44px;
      height: 44px;
      transform: translate(-50%, -50%);
    }
    /* Bulk-bar — make sticky bar more usable on phones, count + clear easier
       to tap. */
    .bulk-bar { padding: 10px; gap: var(--s-2); }
    /* The only way OUT of selection mode. The paint stays 32 square — the
       explicit min-height is the documented opt-out from app.css's
       zero-specificity touch floor, which would otherwise make this button
       44 tall and 32 wide and paint the hover fill as an oblong — and the
       centered ::after halo is what the finger actually hits. */
    .bulk-close {
      width: 32px; height: 32px; min-height: 32px; font-size: 22px;
      position: relative;
    }
    .bulk-close::after {
      content: '';
      position: absolute;
      top: 50%; left: 50%;
      width: 44px; height: 44px;
      transform: translate(-50%, -50%);
    }
  }

  /* ─── Desktop: fit the content column, truncate free-text overflow ───
     With `.dt-grid { min-width: 0 }` the columns distribute across the
     container by their fr ratios. Any cell whose content exceeds its share is
     clipped so it can't spill into a neighbour or re-expand the grid; columns
     that hold free text (client/project names, addresses, service lines) opt
     into a graceful ellipsis with `.cell-trunc`. The contact cell is exempt
     from clipping so QuickContacts hover affordances aren't cut off. Below
     720px the card-stack rules above take over instead. */
  @media (min-width: 721px) {
    .dt-row :global(> *:not(.dt-checkbox):not(.cell-contact)) { overflow: hidden; }
    .dt-row :global(.cell-trunc) {
      display: block;
      min-width: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
  }
</style>
