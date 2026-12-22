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
  .seg { position: relative; display: flex; gap: 4px; min-width: 0; border-bottom: 1px solid var(--rule-2); }
  .indicator { position: absolute; bottom: -1px; height: 4px; background: var(--accent); border-radius: 2px 2px 0 0; transition: transform var(--d-norm) var(--ease-out), width var(--d-norm) var(--ease-out); pointer-events: none; }
  .tab { appearance: none; position: relative; z-index: 1; display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 44px; padding: 0 14px; background: none; border: 0; font: inherit; font-size: var(--t-base); font-weight: 600; color: var(--ink-soft); white-space: nowrap; cursor: pointer; }
  @media (hover: hover) { .tab:hover { color: var(--ink); } }
  .tab[data-active="true"] { color: var(--ink); font-weight: 700; }
  .tab-count { font-size: var(--t-sm); font-weight: 500; color: var(--ink-soft); }
  .seg.pill { display: inline-flex; gap: 0; border: 1px solid var(--rule-2); border-radius: var(--r-lg); background: var(--sheet); overflow: hidden; }
  .seg.pill .indicator { top: 0; bottom: 0; height: auto; background: var(--ink); border-radius: 0; }
  .seg.pill .tab { min-height: 42px; font-size: var(--t-sm); }
  .seg.pill .tab[data-active="true"], .seg.pill .tab[data-active="true"] .tab-count { color: #fff; }
  @media (max-width: 720px) { .tab { min-height: 48px; padding: 0 13px; } .seg.pill .tab { min-height: 44px; } }
</style>
