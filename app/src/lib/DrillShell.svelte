<script>
  // Consistent drill layout: hero (eyebrow + title + amount + status row +
  // primary CTA + overflow menu) → segmented tabs → animated content slot.
  // Children render the active tab's content. A sliding accent indicator
  // tracks the active tab.

  import { getContext } from 'svelte';
  import SegmentedTabs from './SegmentedTabs.svelte';
  import ActionMenu from './ActionMenu.svelte';
  import Stamp from './Stamp.svelte';
  import { SHEET_COMMIT, isSheetViewport, watchSheetViewport } from './Modal.svelte';

  let {
    eyebrow = '',
    title = '',
    avatarText = null,         // optional monogram (initials) shown left of the title
    avatarColor = null,        // optional background for the monogram
    no = '',                    // 'Job 5106', 'Invoice 1004': printed on the stub
    stamp = null,              // { label, tone } from docket.js; replaces a statusRow pill
    accent = 'indigo',         // 'indigo' | 'amber' | 'green' | 'teal' | 'red' | 'violet'
    amount = null,             // string already formatted (we don't reformat here)
    amountSub = null,
    statusRow = null,          // optional snippet rendering status pills
    primary = null,            // optional snippet rendering the main CTA
    menuItems = [],            // optional list of overflow-menu items
    // [{ key, label, count?, copy? }]. Give tabs a `copy` (office | customer |
    // crew) and they become the three copies of the docket: the sheet under
    // them takes that copy's colour.
    tabs = [],
    // [{ label, value, wrap?, onclick?, href? }] — the shared quick-facts
    // rail. `onclick` / `href` make the value a door (open the job, call the
    // number) instead of a dead label you then hunt a menu for. `wrap: true`
    // marks a value that is a SENTENCE, not a figure (an address, an email):
    // on a phone it wraps to two lines instead of clipping mid-street, where
    // there is no hover and no way to see the rest of it.
    facts = [],
    active = $bindable(null),  // currently active tab key
    children                   // snippet for active-tab content
  } = $props();

  const copies = $derived(tabs.length > 0 && tabs.every((t) => t.copy));
  const sheetCopy = $derived(copies ? (tabs.find((t) => t.key === active) || tabs[0]).copy : null);
  function copyKey(e) {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
    e.preventDefault(); const i = tabs.findIndex((t) => t.key === active); active = tabs[(i + d + tabs.length) % tabs.length].key;
    e.currentTarget.querySelectorAll('button')[(i + d + tabs.length) % tabs.length]?.focus();
  }

  // data-more="true" while some of the tab strip is off to the right —
  // the edge fade is for that, and only that.
  function edgeFade(node) {
    const set = () => { node.dataset.more = node.scrollLeft + node.clientWidth < node.scrollWidth - 2 ? 'true' : 'false'; };
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(set) : null;
    ro?.observe(node);
    if (node.firstElementChild) ro?.observe(node.firstElementChild);
    node.addEventListener('scroll', set, { passive: true });
    set();
    return { destroy() { ro?.disconnect(); node.removeEventListener('scroll', set); } };
  }

  // Auto-select first tab if none set
  $effect(() => {
    if (active == null && tabs.length > 0) active = tabs[0].key;
  });

  // ─── Thumb-zone commit bar ──────────────────────────────────────────
  // On a phone the hero primary sat at the TOP of a full-viewport sheet:
  // "Mark paid" is the reason the record was opened, and reaching it meant
  // scrolling back up past every fact to a target the thumb can't reach
  // anyway. Under 720px the slot moves into the Modal's fixed footer strip
  // — the one part of a sheet that is always in the bottom third.
  //
  // The handoff is the SHEET_COMMIT context Modal publishes, so this costs
  // the fourteen drills nothing: they keep passing `primary` exactly as
  // they always have and it renders in whichever place the viewport calls
  // for. Rendered in ONE place at a time, never both. Outside a Modal
  // (context absent) nothing changes at all.
  const commitBar = getContext(SHEET_COMMIT) || null;
  let sheetPhone = $state(false);
  $effect(() => {
    sheetPhone = isSheetViewport();
    return watchSheetViewport((v) => { sheetPhone = v; });
  });
  const hoistPrimary = $derived(!!commitBar && sheetPhone && !!primary);
  $effect(() => {
    if (!hoistPrimary) return;
    const mine = primary;
    commitBar.slot = mine;
    // Identity check: a drill closing behind a drill that already claimed
    // the slot must not blank the new owner's commit bar on its way out.
    return () => { if (commitBar.slot === mine) commitBar.slot = null; };
  });
</script>

<div class="dshell" data-accent={accent}>

  <header class="docket dhead" data-copy="office">
    <div class="dk-stub">
      {#if eyebrow}<b class="dh-eyebrow">{eyebrow}</b>{/if}
      {#if stamp}<Stamp {...stamp} />{/if}
      {#if no}<span class="dk-no">{no}</span>{/if}
      {#if menuItems.length > 0}<span class="dh-menu"><ActionMenu items={menuItems} align="right" /></span>{/if}
    </div>
    <div class="dh-main">
      <div class="dh-id">
        {#if title}<h2 class="dh-title">{title}</h2>{/if}
        {#if statusRow}<div class="status-row">{@render statusRow()}</div>{/if}
      </div>
      {#if amount != null}
        <div class="dh-amount"><b>{amount}</b>{#if amountSub}<span>{amountSub}</span>{/if}</div>
      {/if}
    </div>
    <!-- The answers that follow you onto every tab, printed as form boxes. -->
    {#if facts.length > 0}
      <dl class="dh-facts">
        {#each facts as f, i (f.label ?? i)}
          <div class="fact" class:wide={f.wrap}>
            <dt>{f.label}</dt>
            <dd title={f.value}>
              {#if f.href}<a class="linkish" href={f.href} onclick={f.onclick}>{f.value}</a>
              {:else if f.onclick}<button type="button" class="linkish" onclick={f.onclick}>{f.value}</button>
              {:else}{f.value}{/if}
            </dd>
          </div>
        {/each}
      </dl>
    {/if}
    {#if primary && !hoistPrimary}<div class="primary-slot">{@render primary()}</div>{/if}
  </header>

  {#if copies}
    <div class="dh-copies">
      <!-- svelte-ignore a11y_interactive_supports_focus -->
      <div class="copies" role="tablist" aria-label="Copies of this docket" onkeydown={copyKey}>
        {#each tabs as t (t.key)}
          <button type="button" role="tab" data-copy={t.copy} aria-selected={active === t.key} tabindex={active === t.key ? 0 : -1} onclick={() => (active = t.key)}>{t.label}</button>
        {/each}
      </div>
      <div class="copy-sheet content" data-copy={sheetCopy} role="tabpanel">{@render children?.()}</div>
    </div>
  {:else}
    {#if tabs.length > 0}
      <nav class="tab-row" use:edgeFade><SegmentedTabs bind:value={active} {tabs} /></nav>
    {/if}
    <div class="content">{@render children?.()}</div>
  {/if}
</div>

<style>
  .dshell { display: flex; flex-direction: column; gap: 18px; }
  /* The dialog's close button sits in the stub's corner; the stub keeps clear of it. */
  .dhead .dk-stub { min-height: 58px; padding-right: 60px; }
  .dh-eyebrow { font-size: var(--t-md); font-weight: 700; }
  .dh-menu { display: inline-flex; }
  .dh-main { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px 24px; flex-wrap: wrap; padding: 14px 16px 15px; }
  .dh-id { flex: 1 1 240px; min-width: 0; display: flex; flex-direction: column; gap: 7px; }
  .dh-title { font-size: var(--t-2xl); line-height: 1.08; overflow-wrap: anywhere; }
  .dh-amount { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; }
  .dh-amount b { font-size: var(--t-3xl); font-weight: 700; letter-spacing: -.02em; line-height: 1; white-space: nowrap; }
  .dh-amount span { font-size: var(--t-sm); color: var(--ink-soft); }
  .status-row { display: flex; gap: 6px 14px; flex-wrap: wrap; align-items: center; }
  :global(.dshell .status-row > .pill), :global(.dshell .status-row > .status-badge) { min-height: 0; padding: 0; border: 0; background: none; box-shadow: none; color: var(--ink); font-size: var(--t-sm); font-weight: 600; }

  .dh-facts { display: flex; flex-wrap: wrap; margin: 0; border-top: 1px solid var(--rule); }
  .fact { flex: 1 1 150px; min-width: 0; padding: 8px 16px 11px; box-shadow: 1px 0 0 var(--rule), 0 1px 0 var(--rule); }
  .fact.wide { flex-grow: 1.6; }
  .fact dt { font-size: var(--t-xs); font-weight: 500; color: var(--ink-soft); }
  .fact dd { margin: 1px 0 0; font-size: var(--t-base); font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
  .fact .linkish { min-height: 0; }

  .primary-slot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 14px 16px 16px; border-top: 1px solid var(--rule); }

  .tab-row { display: flex; }
  .tab-row > :global(*) { flex: 1 1 auto; min-width: 0; }
  .content { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  .copy-sheet.content { gap: 0; padding: 4px 0; box-shadow: var(--lift); }

  /* A group inside a record is a sheet; inside a copy it is a ruled band of that sheet. */
  :global(.dshell :where(.grid-2)) { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
  :global(.dshell :where(.block)) { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 16px; background: var(--sheet); border: 1px solid var(--rule-2); border-radius: var(--r-xl); box-shadow: var(--lift); }
  :global(.dshell .copy-sheet :where(.block)) { background: none; border: 0; border-radius: 0; box-shadow: none; }
  :global(.dshell .copy-sheet > * + :where(.block)), :global(.dshell .copy-sheet > :where(.grid-2)) { border-top: 1px solid var(--prule); }
  :global(.dshell .copy-sheet :where(.grid-2)) { gap: 0; align-items: stretch; }
  :global(.dshell .copy-sheet :where(.grid-2) > :where(.block) + :where(.block)) { border-left: 1px solid var(--prule); }
  :global(.dshell :where(.block) h4) { font-size: var(--t-md); font-weight: 700; }
  :global(.dshell :where(.block) h4.mt) { margin-top: 6px; padding-top: 16px; border-top: 1px solid var(--prule, var(--rule)); }
  :global(.dshell :where(.trail-sum)) { margin: 0 0 8px; display: flex; gap: 4px 14px; flex-wrap: wrap; font-size: var(--t-sm); color: var(--ink-soft); }
  :global(.dshell :where(.trail-gaps)) { display: inline-flex; align-items: center; gap: 6px; }

  @media (max-width: 720px) {
    :global(.dshell :where(.grid-2)) { grid-template-columns: minmax(0, 1fr); }
    :global(.dshell .copy-sheet :where(.grid-2) > :where(.block) + :where(.block)) { border-left: 0; border-top: 1px solid var(--prule); }
    .dshell { gap: 14px; }
    .dh-title { font-size: 25px; }
    .dh-main { flex-wrap: nowrap; gap: 14px; padding: 12px 14px 14px; } .dh-id { flex: 1 1 0; }
    .dh-main:has(.dh-amount b:is(:not(:empty))) { flex-wrap: wrap; } .dh-id { flex-basis: 170px; }
    .dh-amount b { font-size: 28px; }
    .dhead .dk-stub { padding-left: 14px; }
    .fact { flex-basis: 128px; padding: 8px 14px 10px; } .fact.wide { flex-basis: 100%; }
    .tab-row { overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none; }
    .tab-row::-webkit-scrollbar { display: none; }
    .tab-row[data-more="true"] { mask-image: linear-gradient(90deg, #000 calc(100% - 28px), transparent); -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 28px), transparent); }
    .tab-row > :global(*) { flex: 1 0 auto; }
  }
</style>
