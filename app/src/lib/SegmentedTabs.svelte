<script>
  // Pill-style segmented tab bar with a sliding accent indicator
  // and animated content height. Used in drills + anywhere we have
  // 2–6 horizontal sections that swap content.

  let {
    value = $bindable(''),   // currently selected tab key
    tabs = [],               // [{ key, label, count? }]
    onchange = null,
    // The tablist itself needs a name — a screen reader announcing "tab
    // list" with no label tells the user nothing about what they're moving
    // through. Callers can override; the default is honest for the drills.
    label = 'Sections',
    // 'underline' for sections that swap content (drills); 'pill' for a
    // choice inside a form (role, pay basis) — it reads as a toggle.
    variant = 'underline'
  } = $props();

  let containerEl;
  // Parked at scaleX(0) and invisible until the first real measurement. The
  // old seed was `left: 0; width: 0` with a transition on both, so every
  // mount played a spurious grow-in: the underline animated from a zero-width
  // sliver at the far left to its real geometry, on a control the user had
  // not touched. Starting collapsed AND transparent means the first
  // reposition() only has an opacity fade to play.
  let indicatorStyle = $state('transform: translateX(0) scaleX(0); opacity: 0;');

  // Which tab holds the single tabindex="0". If `value` matches nothing —
  // DrillShell's auto-select effect has not landed yet, or a caller passed
  // a key that isn't in the list — this falls back to the first tab. Left
  // unguarded, a roving tabindex with no match would drop every tab to -1
  // and take the whole control out of the keyboard tab order.
  const rovingIdx = $derived(Math.max(0, tabs.findIndex(t => t.key === value)));

  function pick(k) {
    value = k;
    onchange?.(k);
  }

  // ─── Keyboard contract ───────────────────────────────────────────────
  // The markup already claimed role="tablist"/role="tab", which is a
  // PROMISE: arrow keys move between tabs, Home/End jump to the ends, and
  // exactly one tab sits in the page tab order (roving tabindex) so Tab
  // steps THROUGH the widget into the panel rather than walking every tab
  // one at a time. None of that existed, so the roles were describing a
  // control the app didn't implement. This is that control.
  //
  // Automatic activation (selection follows focus) is the APG default for
  // tab sets whose panels are already rendered and cheap to swap, which is
  // the case here — DrillShell just re-renders the active snippet.
  function focusTab(idx) {
    if (!containerEl) return;
    const btns = containerEl.querySelectorAll('button.tab');
    const btn = btns[idx];
    if (!btn) return;
    btn.focus();
    // The strip scrolls horizontally on phones; a tab reached by keyboard
    // must not be focused off-screen. 'nearest' never scrolls the page.
    btn.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  function onTabKey(e) {
    if (!tabs.length) return;
    const i = tabs.findIndex(t => t.key === value);
    const cur = i < 0 ? 0 : i;
    let next = null;
    switch (e.key) {
      case 'ArrowRight': next = (cur + 1) % tabs.length; break;
      case 'ArrowLeft':  next = (cur - 1 + tabs.length) % tabs.length; break;
      case 'Home':       next = 0; break;
      case 'End':        next = tabs.length - 1; break;
      default: return;
    }
    e.preventDefault();
    pick(tabs[next].key);
    // Focus after the DOM settles so the roving tabindex has already moved.
    queueMicrotask(() => focusTab(next));
  }

  // Keep the indicator under the active tab. Re-runs whenever value changes
  // or the container's children change (we use a ResizeObserver for the latter).
  function reposition() {
    if (!containerEl) return;
    const btn = containerEl.querySelector('button.tab[data-active="true"]');
    if (!btn) { indicatorStyle = 'opacity: 0;'; return; }
    const cRect = containerEl.getBoundingClientRect();
    const bRect = btn.getBoundingClientRect();
    // + scrollLeft: getBoundingClientRect measures from the VISIBLE left edge,
    // and the indicator is absolutely positioned against the CONTENT box. On a
    // phone the strip is overflow-x: auto, so those two origins differ by
    // exactly the scroll offset — scroll the rail and the underline used to
    // detach from its tab and sit that many pixels off. Nobody caught it on a
    // desktop, where the strip never scrolls and scrollLeft is always 0.
    const x = bRect.left - cRect.left + containerEl.scrollLeft;
    // transform, not left/width: see the .indicator note in the stylesheet.
    // The bar is 1px wide at rest, so scaleX IS the width in px.
    indicatorStyle = `transform: translateX(${x}px) scaleX(${Math.max(0, bRect.width)}); opacity: 1;`;
  }

  // Runs on a CHANGE of tab only — never from the strip's own scroll or
  // resize listeners, which also call reposition(): a strip that scrolled
  // itself back every time a thumb moved it would fight the thumb.
  function revealActive() {
    if (!containerEl) return;
    const btn = containerEl.querySelector('button.tab[data-active="true"]');
    if (!btn) return;
    // The strip itself, or the row a host wraps it in (DrillShell's
    // .tab-row scrolls and the strip inside it is as wide as its tabs):
    // whichever box actually overflows sideways is the one to move.
    let scroller = containerEl;
    for (let el = containerEl; el && el !== document.body; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) { scroller = el; break; }
    }
    const cRect = scroller.getBoundingClientRect();
    const bRect = btn.getBoundingClientRect();
    // THE CHOSEN TAB IS NEVER HALF OFF THE STRIP. On a phone the strip
    // scrolls, and picking its last tab left "Activi…" cut at the edge with
    // the underline under a word you could not read. Scroll the STRIP (never
    // the page) just far enough to show the tab with a little air.
    const pad = 16;
    const over = bRect.right + pad - cRect.right;
    const under = cRect.left - (bRect.left - pad);
    if (over > 1 || under > 1) {
      const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
      const left = scroller.scrollLeft + (over > 1 ? over : -under);
      try { scroller.scrollTo({ left, behavior: reduce ? 'auto' : 'smooth' }); }
      catch { scroller.scrollLeft = left; }
    }
  }

  $effect(() => {
    // Re-position whenever the active tab changes
    value; // dependency
    // rAF, not queueMicrotask: a microtask runs after the current task but
    // BEFORE the browser lays anything out, so a tab change that also swaps
    // panel content or grows a count chip was measured against the geometry
    // the strip had a frame ago — the underline landed on the tab's OLD
    // width. rAF fires after layout, which is when a measurement is true.
    const h = requestAnimationFrame(() => { reposition(); revealActive(); });
    return () => cancelAnimationFrame(h);
  });

  $effect(() => {
    if (!containerEl) return;
    const el = containerEl;
    const ro = new ResizeObserver(() => reposition());
    ro.observe(el);
    // The strip scrolls on phones and the indicator is positioned in content
    // space; without this the underline is correct only at scrollLeft 0.
    el.addEventListener('scroll', reposition, { passive: true });
    reposition();
    return () => { ro.disconnect(); el.removeEventListener('scroll', reposition); };
  });
</script>

<div
  class="seg"
  class:pill={variant === 'pill'}
  bind:this={containerEl}
  role="tablist"
  aria-label={label}
  aria-orientation="horizontal"
  tabindex="-1"
  onkeydown={onTabKey}
>
  <span class="indicator" style={indicatorStyle} aria-hidden="true"></span>
  {#each tabs as t, i (t.key)}
    <button
      type="button"
      class="tab"
      role="tab"
      data-active={value === t.key}
      aria-selected={value === t.key}
      tabindex={i === rovingIdx ? 0 : -1}
      onclick={() => pick(t.key)}
    >
      <span class="tab-label">{t.label}</span>
      {#if t.count != null}<span class="tab-count">{t.count}</span>{/if}
    </button>
  {/each}
</div>

<style>
  /* Underline-style tabs — pro pattern (Linear, Stripe, Notion). No more
     filled pill backgrounds for the active state. Just a 2px underline
     that slides between tabs. Hairline rule below the row separates tabs
     from content. */
  .seg {
    position: relative;
    display: flex;
    align-items: stretch;
    gap: 0;
    padding: 0;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    border-radius: 0;
    isolation: isolate;
  }
  /* Active-tab indicator — CARBON: one solid cobalt underline, no glow.
     The slide between tabs is the life; the color states the selection.
     --accent, not --cwc-cobalt-2: this underline sits inches from the
     row-hover rail (app.css, --accent) and a Panel tone seam, and the three
     were three different blues. cobalt-2 is the focus ring's step. */
  /* THE UNDERLINE MOVES ON THE COMPOSITOR NOW.
     It used to be `left: Npx; width: Npx` written inline and transitioned —
     two layout-triggering properties animated for 220ms on a bar that a
     ResizeObserver is also re-measuring. Every frame of every tab change
     re-laid-out the strip. Worse, the strip is `overflow-x: auto` on phones
     and `left` resolves against the CONTENT box while the measurement was
     taken from the VISIBLE box, so scrolling the tab rail detached the
     underline from its tab by exactly scrollLeft (see reposition()).
     The element is now a fixed 1px bar parked at left:0 and driven purely by
     `transform: translateX(x) scaleX(w)` — translate carries the position,
     scaleX carries the width, and both are compositor properties, so the
     slide costs no layout at all. transform-origin: left is what makes
     scaleX(w) mean "w pixels wide" rather than "w pixels wide, centred". */
  .indicator {
    position: absolute;
    bottom: -1px;
    left: 0;
    width: 1px;
    height: 2px;
    transform-origin: left center;
    background: var(--accent);
    border: none;
    border-radius: 2px 2px 0 0;
    transition:
      transform var(--d-norm) var(--ease-out),
      opacity var(--d-fast) var(--ease-out);
    pointer-events: none;
  }
  .tab {
    appearance: none;
    position: relative;
    z-index: 1;
    background: transparent;
    border: none;
    color: var(--ink-3);
    padding: 10px 14px 12px;
    border-radius: 0;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: 0;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: color var(--d-fast) var(--ease-out);
  }
  .tab:first-child { padding-left: 0; }
  .tab:hover { color: var(--ink-1); }
  .tab[data-active="true"] { color: var(--ink-0); font-weight: 600; }
  /* Inset ring. The strip becomes `overflow-x: auto` on phones, which clips
     anything drawn outside the padding box — a 2px-offset outline on the
     first or last tab was being sliced off exactly where it mattered most.
     Drawing it inward keeps the full ring visible in the scroller. */
  .tab:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
    border-radius: var(--r-sm);
  }
  /* 12.5px type in 10/12 padding lands at ~34px — under the 44px floor on
     touch. app.css carries a `.tab` rule, but only for viewports ≤720px, so
     a tablet fell through; this is the component's own guarantee. */
  @media (hover: none), (any-pointer: coarse) {
    .tab { min-height: 44px; }
  }
  /* THE COUNT CHIP. Same object as FilterBar's `.fb-count`: a small tabular
     number riding a control. Both were 10px — the one type size in the app
     with no rung on the ramp, so it alone did not step up on large displays.
     Both are --t-xs now, and both derive their active fill from --accent
     instead of freezing rgba(5, 150, 105,…) beside a cobalt-2 label that was
     a different blue from the fill it sat on. */
  /* A figure beside the label, one step quieter — not a capsule, and not
     cobalt when active: the underline already says which tab is chosen, and
     a lit count beside it said it twice. */
  .tab-count {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 600;
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .tab[data-active="true"] .tab-count { color: var(--ink-2); }
  /* Mobile — let the tab row scroll horizontally if it can't fit. CleanerDrill
     has 5 tabs (Overview / Today / All jobs / Pay / Activity) which is tight
     on a phone. Swipe to reach the right-side tabs instead of squishing them. */
  @media (max-width: 720px) {
    .seg {
      overflow-x: auto;
      scroll-snap-type: x proximity;
      scrollbar-width: none;
      -webkit-overflow-scrolling: touch;
    }
    .seg::-webkit-scrollbar { display: none; }
    .tab { scroll-snap-align: start; flex-shrink: 0; }
  }
  /* 14px a side put the fifth tab ("Activity") under the scroll fade on a
     390px phone — a tab you can't read is a tab you don't know exists. */
  @media (max-width: 480px) {
    .tab { padding-left: 10px; padding-right: 10px; }
    .tab:first-child { padding-left: 0; }
  }

  /* ── Pill variant: a toggle inside a form ── */
  .seg.pill { display: inline-flex; width: 100%; gap: 4px; padding: 4px; border: 1px solid var(--line-2); border-bottom: 1px solid var(--line-2); border-radius: 11px; background: color-mix(in srgb, var(--ink-0) 3%, transparent); }
  .seg.pill .indicator { display: none; }
  .seg.pill .tab { flex: 1 1 0; justify-content: center; min-height: 38px; padding: 0 12px; border-radius: 8px; font-size: 14px; color: var(--ink-2); }
  .seg.pill .tab:first-child { padding-left: 12px; }
  .seg.pill .tab[data-active="true"] { background: var(--bg-0, #fff); color: var(--ink-0); box-shadow: 0 1px 2px rgba(15,23,42,.08), 0 0 0 1px var(--line-2); }
</style>
