<script>
  // Consistent drill layout: hero (eyebrow + title + amount + status row +
  // primary CTA + overflow menu) → segmented tabs → animated content slot.
  // Children render the active tab's content. A sliding accent indicator
  // tracks the active tab.

  import { getContext } from 'svelte';
  import SegmentedTabs from './SegmentedTabs.svelte';
  import ActionMenu from './ActionMenu.svelte';
  import { SHEET_COMMIT, isSheetViewport, watchSheetViewport } from './Modal.svelte';

  let {
    eyebrow = '',
    title = '',
    avatarText = null,         // optional monogram (initials) shown left of the title
    avatarColor = null,        // optional background for the monogram
    accent = 'indigo',         // 'indigo' | 'amber' | 'green' | 'teal' | 'red' | 'violet'
    amount = null,             // string already formatted (we don't reformat here)
    amountSub = null,
    statusRow = null,          // optional snippet rendering status pills
    primary = null,            // optional snippet rendering the main CTA
    menuItems = [],            // optional list of overflow-menu items
    tabs = [],                 // [{ key, label, count? }]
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

  <header class="dhero">
    <div class="dhero-row1">
      <div class="dhero-lead">
        {#if avatarText}
          <div class="dhero-avatar" style={avatarColor ? `background:${avatarColor}` : ''} aria-hidden="true">{avatarText}</div>
        {/if}
        <div class="dhero-text">
          {#if eyebrow}<p class="eyebrow" class:no-dot={!!statusRow} title={eyebrow}>{eyebrow}</p>{/if}
          {#if title}<h2 class="title">{title}</h2>{/if}
          {#if statusRow}<div class="status-row">{@render statusRow()}</div>{/if}
        </div>
      </div>
      <div class="dhero-aside">
        {#if amount != null}
          <div class="amount-block">
            <span class="amount">{amount}</span>
            {#if amountSub}<span class="amount-sub">{amountSub}</span>{/if}
          </div>
        {/if}
      </div>
    </div>

    {#if (primary && !hoistPrimary) || menuItems.length > 0}
      <div class="dhero-row2">
        <div class="primary-slot">
          {#if primary && !hoistPrimary}{@render primary()}{/if}
        </div>
        {#if menuItems.length > 0}
          <ActionMenu items={menuItems} align="right" />
        {/if}
      </div>
    {/if}
  </header>

  {#if tabs.length > 0}
    <nav class="tab-row" use:edgeFade>
      <SegmentedTabs bind:value={active} {tabs} />
    </nav>
  {/if}

  <!-- Quick facts — the answers that follow you onto every tab. One rail,
       owned here, so all four drills share identical cell widths, label
       size, baseline and truncation behaviour instead of three near-copies
       drifting apart. -->
  {#if facts.length > 0}
    <div class="facts" style="--fact-n: {facts.length}">
      {#each facts as f, i (f.label ?? i)}
        <div class="fact">
          <span class="f-label">{f.label}</span>
          <!-- title is the desktop path to a clipped value; the wrap clamp
               below is the phone's, because a tooltip is not reachable with
               a thumb. -->
          {#if f.href}
            <a class="f-value f-link" class:f-wrap={f.wrap} href={f.href} onclick={f.onclick} title={f.value}>{f.value}</a>
          {:else if f.onclick}
            <button type="button" class="f-value f-link" class:f-wrap={f.wrap} onclick={f.onclick} title={f.value}>{f.value}<span class="f-go" aria-hidden="true">›</span></button>
          {:else}
            <span class="f-value" class:f-wrap={f.wrap} title={f.value}>{f.value}</span>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  <div class="content">
    {@render children?.()}
  </div>
</div>

<style>
  .dshell { display: flex; flex-direction: column; gap: var(--s-3); }

  /* Pro slide-panel hero: flat. No bordered box, no left bar, no fill.
     The Modal's frame is the container — DrillShell just lays out content
     with hairline separators. Eyebrow + title + amount in one tight row,
     status pills below, primary actions in their own row. */
  /* Drill hero — flat CARBON pane: eyebrow dot + title on the left, amount
     on the right, one hairline below. The accent color drives the eyebrow
     dot only — no halos, no tinted fills. */
  .dhero {
    position: relative;
    padding: var(--s-2) 0 var(--s-4);
    border: none;
    background: transparent;
    border-bottom: 1px solid var(--line);
  }
  .dhero-row1, .dhero-row2 { position: relative; z-index: 1; }

  .dhero-row1 {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--s-4);
  }
  .dhero-lead { display: flex; align-items: flex-start; gap: var(--s-3); min-width: 0; }
  /* Identity monogram — a premium avatar chip that anchors the header, gives
     the drill a face instead of just a line of text. */
  .dhero-avatar {
    flex: none;
    width: 52px; height: 52px;
    border-radius: var(--r-lg);
    display: grid; place-items: center;
    font-family: var(--font-display);
    font-weight: 600; font-size: var(--t-lg);
    color: #fff; letter-spacing: -0.02em;
    /* Solid fill under a white monogram — --accent-solid is the AA-safe
       cobalt; --cwc-cobalt only clears contrast as a rail/dot/text tone. */
    background: var(--accent-solid);
    box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.12);
    margin-top: 2px;
  }
  .dhero-text { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  /* One line, always: the eyebrow is context (an address, a number and a
     date), and a two-line address above the name pushed the whole hero down. */
  .eyebrow {
    font-size: var(--t-sm);
    font-weight: 600;
    text-transform: none;
    letter-spacing: normal;
    color: var(--ink-3);
    margin: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Tonal accent dot on the eyebrow — replaces the heavy left bar */
  .eyebrow::before {
    content: '';
    display: inline-block;
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--accent-color, var(--ink-3));
    margin-right: 6px;
    vertical-align: 1px;
  }
  /* When the drill has a status row, that row's dot IS the state — the
     eyebrow dot above it said the same thing a line higher (a blue dot over
     "• Confirmed", a red one over "• 98 days overdue"). One dot per fact. */
  .eyebrow.no-dot::before { display: none; }
  /* One cobalt + the three semantics. The old indigo/teal/violet dots were
     three more blues and a purple in a room that is supposed to hold exactly
     one accent — they all resolve to cobalt now. The word beside the dot
     ("Draft", "Sent", "Contacted") is what actually names the stage. */
  .dshell[data-accent="indigo"] .eyebrow { --accent-color: var(--cwc-cobalt-2); }
  .dshell[data-accent="teal"]   .eyebrow { --accent-color: var(--cwc-cobalt-2); }
  .dshell[data-accent="violet"] .eyebrow { --accent-color: var(--cwc-cobalt-2); }
  .dshell[data-accent="amber"]  .eyebrow { --accent-color: var(--amber); }
  .dshell[data-accent="green"]  .eyebrow { --accent-color: var(--green); }
  .dshell[data-accent="red"]    .eyebrow { --accent-color: var(--negative); }

  /* Drill title — Geist at display weight, tight tracking. Wrap discipline:
     long client names clamp at two lines with an ellipsis — the title never
     pushes the amount out of the hero or stretches it open-ended. */
  .title {
    font-family: var(--font-display);
    font-size: var(--t-2xl);
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1.05;
    color: var(--ink-0);
    margin: 0;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  /* Status hugs the title — one identity block. */
  .status-row { display: flex; gap: 6px var(--s-4); flex-wrap: wrap; margin-top: var(--s-1); }
  /* EVERY DRILL'S STATUS IS A DOT AND A WORD. Fourteen drills render their
     hero status as their own scoped `.pill` — a hairline capsule — and the
     app's touch vocabulary (`:where(.chip, .pill, .tab)`, 44px min-height)
     inflated each of those static badges into a 44px lozenge on every phone
     and iPad: "Confirmed" sat under the job title like a button that did
     nothing. The shell owns the hero, so it owns this: no capsule, no touch
     floor, the drill's own dot (`.pd`) carries the tone. Four classes deep
     so it outranks each drill's scoped two- and three-class pill rules. */
  :global(.dshell .dhero .status-row > .pill),
  :global(.dshell .dhero .status-row > .status-badge) {
    min-height: 0;
    padding: 2px 0;
    border: none;
    background: none;
    border-radius: 0;
    box-shadow: none;
    color: var(--ink-1);
    font-size: var(--t-sm);
    font-weight: 600;
  }

  .dhero-aside { display: flex; flex-direction: column; align-items: flex-end; flex-shrink: 0; }
  .amount-block { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
  /* Baseline discipline — the amount shares the title's baseline instead of
     floating at the hero's top. The eyebrow line (t-sm × 1.45 ≈ 18px) + 4px
     column gap sit above the title, so the amount steps down to meet it.
     Desktop only — the mobile hero stacks into a column. */
  @media (min-width: 721px) {
    .dhero-row1:has(.eyebrow) .amount-block { margin-top: 16px; }
  }
  /* Hero amount — THE money readout: display weight, tight tracking,
     tabular nums, pure ink. An amount is atomic — it never wraps. */
  .amount {
    font-family: var(--font-display);
    font-size: var(--t-3xl);
    font-weight: 600;
    letter-spacing: -0.04em;
    line-height: 1;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
    white-space: nowrap;
  }
  /* Ink-first money — the status pill carries tone, the number stays ink. */
  .amount-sub {
    font-size: var(--t-sm);
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: normal;
    font-weight: 600;
    white-space: nowrap;
  }

  .dhero-row2 {
    margin-top: var(--s-3);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
  }
  /* min-width: 0 is the truncation rail — without it a long CTA label sets
     the flex item's floor and shoves the overflow menu off the hero. */
  .primary-slot { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; flex: 1; min-width: 0; }

  /* Tab strip — the tabs sit left, but their bottom hairline is architec-
     tural: stretch the strip so the rule runs the full panel width instead
     of stopping mid-air after the last tab. */
  .tab-row { display: flex; }
  .tab-row > :global(*) { flex: 1 1 auto; min-width: 0; }

  /* ── Quick facts rail ────────────────────────────────────────────────
     Four hairline-divided cells: muted 11.5px label over an ink value on a
     shared baseline. Every value rides a truncation rail — a long address
     or a two-word date clips with an ellipsis instead of bleeding into the
     next cell (the tracks are minmax(0,1fr), so overflow has nowhere to
     go). One typeface across the row so the values sit on one x-height. */
  .facts {
    display: grid;
    /* As many columns as facts: three facts in a four-track grid left a
       hole at the right edge of every job sheet. */
    grid-template-columns: repeat(var(--fact-n, 4), minmax(0, 1fr));
    border-bottom: 1px solid var(--line);
    padding-bottom: 2px;
    /* The rail's own bottom rule IS the separator into the tab content, so
       it must sit ON the content's top edge. Without cancelling the shell's
       flex gap you get two hairlines 12px apart with dead air between them. */
    margin-bottom: calc(-1 * var(--s-3));
  }
  .fact {
    display: flex; flex-direction: column; gap: 3px;
    min-width: 0;
    padding: 10px var(--s-3);
    border-left: 1px solid var(--line);
  }
  .fact:first-child { border-left: none; padding-left: 0; }
  .fact:last-child { padding-right: 0; }
  .f-label {
    font-size: var(--t-label); font-weight: 600; letter-spacing: 0.01em;
    color: var(--ink-3); white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis;
  }
  .f-value {
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
    letter-spacing: -0.01em; white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    min-width: 0;
    overflow: hidden; text-overflow: ellipsis;
  }

  /* A fact that opens something: the value in the link colour, nothing
     else changes — same size, same baseline, same truncation rail. */
  .f-link {
    appearance: none; background: none; border: 0; padding: 0; margin: 0;
    font: inherit; font-size: var(--t-sm); font-weight: 600; letter-spacing: -0.01em;
    color: var(--cwc-cobalt-2); text-align: inherit; text-decoration: none; cursor: pointer;
  }
  .f-link:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: var(--r-sm); }
  .f-go { margin-left: 4px; color: var(--ink-3); font-weight: 500; }
  @media (hover: hover) { .f-link:hover { text-decoration: underline; text-underline-offset: 3px; } }

  /* ── Editorial sections — THE block grammar ──────────────────────────
     Every group inside a drill is an open, hairline-ruled band: the Modal
     frame is the only box. Two-up spreads carry a vertical rule so the
     columns read as one ruled page, not two floating cards.

     This lived as five byte-identical copies, one per drill, which is five
     chances for the drills to drift into five different documents. It is
     owned here for the same reason the facts rail is: any surface inside a
     DrillShell is one page in one family. `:global` because the markup
     belongs to the child drill, not to this component; `:where()` because
     this is the DEFAULT, not a decree — it carries no specificity of its
     own, so a drill that means something different by the same class (or
     is still carrying its old copy) keeps winning with one plain scoped
     rule instead of needing !important or a longer selector. */
  :global(.dshell :where(.grid-2)) { display: grid; grid-template-columns: 1fr 1fr; gap: 0 var(--s-6); }
  :global(.dshell :where(.grid-2) > :where(.block) + :where(.block)) { border-left: 1px solid var(--line); padding-left: var(--s-6); }
  :global(.dshell :where(.block)) {
    padding: var(--s-5) 0 var(--s-4);
    border: none;
    border-top: 1px solid var(--line);
    background: transparent;
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    min-width: 0;
  }
  :global(.dshell :where(.block) h4) {
    margin: 0;
    font-size: var(--t-label); text-transform: none; letter-spacing: 0.01em;
    color: var(--ink-3); font-weight: 600;
  }
  :global(.dshell :where(.block) h4.mt) { margin-top: var(--s-3); padding-top: var(--s-3); border-top: 1px solid var(--line); }

  /* ── Contact buttons are house controls ──
     Call / text / email / map in the Job, Invoice, Lead and Client drills
     were each drawn as a hairline CAPSULE, beside rectangular Mark done /
     Cash / New quote buttons in the same sheet — two button families in one
     row. The shell owns the family: an --r-md rectangle. Three classes deep
     so it outranks each drill's scoped two-class rule. */
  :global(.dshell .content .contact) { border-radius: var(--r-md); }

  /* ── A trail's headline — counts only, tone in the dot. Same reason as
     the block grammar: three drills render this line, so it is spelled
     once. A trail that counts its own holes is the only kind worth
     reading. ── */
  :global(.dshell :where(.trail-sum)) {
    margin: 0 0 var(--s-3);
    display: flex;
    align-items: baseline;
    gap: 4px 14px;
    flex-wrap: wrap;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
  }
  :global(.dshell :where(.trail-gaps)) { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-2); }

  /* ─── Interior settle ───
     The sheet travels first, then the content takes its seat: hero → tabs
     → content fade + rise on a short stagger (80/100/120ms), landing just
     after the panel launches. `backwards` fill hides each block through
     its delay but leaves NO retained transform afterwards — a kept
     identity transform would turn these into atomic stacking layers and
     paint the hero's overflow menu underneath the content below it. */
  .dhero   { animation: drillRise 0.30s var(--ease-out) 80ms backwards; }
  .tab-row { animation: drillRise 0.30s var(--ease-out) 100ms backwards; }
  .facts   { animation: drillRise 0.30s var(--ease-out) 110ms backwards; }
  .content { animation: drillRise 0.30s var(--ease-out) 120ms backwards; }
  @keyframes drillRise {
    from { opacity: 0; transform: translateY(8px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  /* Phone variant of the same settle — see the mobile block below. */
  @keyframes drillFade {
    from { opacity: 0; }
    to   { opacity: 1; }
  }
  /* Reduced motion — content simply appears; no rise, no delay. */
  @media (prefers-reduced-motion: reduce) {
    .dhero, .tab-row, .facts, .content { animation: none; }
  }
  /* ─── Settle, phone edition ───
     On desktop the sheet travels sideways and the interior rises — clean
     cross-axis motion. On a phone the sheet itself travels UP a full
     viewport, so an interior rise stacks a second upward motion on top of
     it and the pair reads sloppy. Same delays, same durations, opacity
     only: the sheet's travel stays the only vertical motion on screen.
     Gated on no-preference so it can never re-arm the animation the
     reduced-motion block above just switched off. */
  @media (max-width: 720px) and (prefers-reduced-motion: no-preference) {
    .dhero   { animation: drillFade 0.30s var(--ease-out) 80ms backwards; }
    .tab-row { animation: drillFade 0.30s var(--ease-out) 100ms backwards; }
    .content { animation: drillFade 0.30s var(--ease-out) 120ms backwards; }
  }

  @media (max-width: 720px) {
    /* A two-up spread is one column on a phone; the vertical rule and its
       indent go with it. */
    :global(.dshell :where(.grid-2)) { grid-template-columns: minmax(0, 1fr); gap: 0; }
    :global(.dshell :where(.grid-2) > :where(.block) + :where(.block)) { border-left: none; padding-left: 0; }
    .dhero-row1 { flex-direction: column; gap: var(--s-2); }
    /* A column of flex-start items sizes each to its content, so a long
       one-line eyebrow widened the lead block past the menu's reserved gutter
       and ran under the "…" button. Capped to the column. */
    .dhero-lead { max-width: 100%; }
    .dhero-aside { align-items: flex-start; }
    .amount-block { align-items: flex-start; }
    .dhero-row2 { flex-direction: column; align-items: stretch; }
    .primary-slot { width: 100%; }
    /* THE OVERFLOW MENU RIDES THE TITLE'S LINE. With the primary hoisted into
       the sheet's commit bar, row two held nothing but the "…" menu — a lone
       44px box on a line of its own between the money and the tabs. It sits
       at the hero's top-right instead, and the text column keeps clear of it. */
    .dhero:has(.dhero-row2 .primary-slot:empty) { padding-right: 52px; }
    .dhero-row2:has(.primary-slot:empty) {
      position: absolute;
      top: var(--s-2);
      right: 0;
      margin-top: 0;
    }
    /* With the primary hoisted into the sheet's commit bar, the slot is an
       empty flex item that would still spend the row's 12px gap above the
       overflow menu. Phone only: on desktop the slot is the left half of a
       space-between row and removing it would slide the menu across. */
    .primary-slot:empty { display: none; }
    .dhero-avatar { width: 44px; height: 44px; font-size: var(--t-md); }
    /* The phone hero stacks, so the amount lands under the LEAD block — and
       on the drills that carry a monogram it used to hang 56px left of the
       title it belongs to. Indent it onto the title's text rail (avatar
       width + the lead gap) so eyebrow, title and money share one edge. */
    .dhero-row1:has(.dhero-avatar) .dhero-aside { padding-left: calc(44px + var(--s-3)); }
    /* Facts stack into label/value rows — never a 4-col grid inside a 375px
       sheet. Values keep their truncation rail on the right. */
    .facts { grid-template-columns: minmax(0, 1fr); border-bottom: none; padding-bottom: 0; }
    .fact {
      flex-direction: row; align-items: baseline; justify-content: space-between;
      gap: var(--s-3);
      border-left: none; border-bottom: 1px solid var(--line);
      padding: 10px 0; min-height: 40px;
    }
    .f-label { flex: none; }
    /* A door is a 44px target, so the row it sits in is 44px — and so is
       every other row, or the rail steps 40 / 64 / 64 down the sheet. */
    .fact { min-height: 44px; align-items: center; }
    .fact:has(> .f-wrap) { align-items: baseline; }
    .fact:has(> .f-link) { padding-top: 0; padding-bottom: 0; }
    .f-link { display: inline-flex; align-items: center; min-height: 44px; }
    .f-value { text-align: right; min-width: 0; }
    /* A wrapped value gives up the single-line rail for two lines and breaks
       inside a long token (a street name, an email domain) rather than
       vanishing behind an ellipsis with nowhere to hover. */
    .f-value.f-wrap {
      white-space: normal;
      overflow-wrap: anywhere;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
    }
    /* Drop title 34px → 26px and hero amount 46px → 34px so a $11,074
       readout fits cleanly within a 375px sheet without spilling into the
       close button. Names/addresses wrap inside the sheet (base rule) —
       give them a third line before the ellipsis on the narrow column. */
    .title { font-size: var(--t-xl); letter-spacing: -0.03em; -webkit-line-clamp: 3; }
    .amount { font-size: var(--t-2xl); letter-spacing: -0.035em; }
    /* The subtitle may be a sentence ("Kevin owes back · cash collected
       exceeds work"): on a phone it wraps under the figure instead of
       running out past the sheet's edge. */
    .amount-sub { white-space: normal; }
    /* Tab rows (4-5 tabs on some drills) overflow a 375px sheet — scroll
       horizontally with a right-edge fade, same voice as app.css .filters.
       flex: 1 0 auto = the strip may overflow for the scroll, but still
       stretches to full width (full-length hairline) when the tabs fit. */
    .tab-row {
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      scrollbar-width: none;
    }
    /* The fade says "more this way" — so only when there is more. Five tabs
       that fit were having their last one faded to a ghost. */
    .tab-row[data-more="true"] {
      mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
    }
    .tab-row::-webkit-scrollbar { display: none; }
    .tab-row > :global(*) { flex: 1 0 auto; min-width: auto; }
  }
  @media (max-width: 380px) {
    .amount { font-size: var(--t-xl); }
  }

  /* ── v2 popup grammar ─────────────────────────────────────────────── */
  .dshell { gap: 16px; }
  .dhero { padding: 0 0 20px; border-bottom: 0; }
  .dhero-avatar { width: 56px; height: 56px; border-radius: 16px; font-size: 18px; font-weight: 700; color: var(--v2-bg); box-shadow: none; }
  .eyebrow { font-size: 13px; font-weight: 500; color: var(--v2-mute); }
  .title { font-size: clamp(26px, 3vw, 32px); font-weight: 700; letter-spacing: -.035em; color: var(--v2-ink); }
  .amount { font-size: clamp(28px, 3.2vw, 36px); font-weight: 700; color: var(--v2-ink); }
  .amount-sub { font-size: 13px; font-weight: 500; color: var(--v2-mute); }
  .dhero-row2 { margin-top: 20px; }
  :global(.dshell .primary-slot > :is(button, a)) {
    display: inline-flex; align-items: center; gap: 8px; min-height: 42px; padding: 0 16px;
    border-radius: 12px; border: 1px solid var(--v2-line); background: var(--v2-bg);
    color: var(--v2-ink); font: inherit; font-size: 14px; font-weight: 600; text-decoration: none;
    box-shadow: var(--v2-sh1); cursor: pointer;
  }
  :global(.dshell .primary-slot > :is(button, a):hover) { border-color: var(--v2-line-2); }
  :global(.dshell .primary-slot > :is(button, a):first-child) { background: var(--v2-brand); border-color: var(--v2-brand); color: var(--v2-bg); box-shadow: var(--v2-sh2); }
  :global(.dshell .primary-slot > :is(button, a):first-child:hover) { background: var(--v2-brand-ink); }

  .facts { grid-template-columns: repeat(var(--fact-n, 4), minmax(0, 1fr)); gap: 8px; border: 0; padding: 0; margin: 0; }
  .fact, .fact:first-child, .fact:last-child { padding: 12px 14px; border: 0; border-radius: 14px; background: var(--v2-soft); }
  .f-label { font-size: 12px; font-weight: 500; color: var(--v2-mute); }
  .f-value, .f-link { font-size: 15px; font-weight: 600; color: var(--v2-ink); }
  .f-link { color: var(--v2-brand); }

  :global(.dshell .content) { display: flex; flex-direction: column; gap: 16px; }
  :global(.dshell :where(.grid-2)) { gap: 16px; }
  :global(.dshell :where(.grid-2) > :where(.block) + :where(.block)) { border-left: 1px solid var(--v2-line); padding-left: 20px; }
  :global(.dshell :where(.block)) {
    padding: 20px; border: 1px solid var(--v2-line); border-radius: 18px;
    background: var(--v2-bg); box-shadow: var(--v2-sh1);
  }
  :global(.dshell :where(.block) h4) { font-size: 15px; font-weight: 650; letter-spacing: -.01em; color: var(--v2-ink); }

  @media (max-width: 720px) {
    /* One full-width row per fact on a phone: label left, value right, never
       a phone number or address clipped in half a tile. */
    .facts { grid-template-columns: minmax(0, 1fr); gap: 6px; }
    .fact, .fact:first-child, .fact:last-child { padding: 6px 14px; border-bottom: 0; }
    :global(.dshell :where(.grid-2)) { grid-template-columns: minmax(0, 1fr); }
    :global(.dshell :where(.grid-2) > :where(.block) + :where(.block)) { padding-left: 20px; }
  }
</style>
