<script>
  /* ═══ THE OTHER HALF OF ZERO-CHARTS ═════════════════════════════════════
     docs/control-plane.md §3: "a comparison is replaced by two numbers and a
     direction."

         conversations   14 → 6 /wk        4-wk mean 13

     DIRECTION AND GOODNESS ARE TWO DIFFERENT FACTS, and this component keeps
     them apart the same way Metric.svelte does in the product: the arrow
     always reports which way the number moved, and `invert` decides whether
     that is good news. Without the split, a 60% drop in a tenant's aged
     receivable renders in the same red as a 60% drop in their conversations,
     which is the one thing a comparison must never do.

     Pass preformatted strings for `from` / `to` when the unit needs it; pass
     numbers when they are counts. `dir` is computed from the numbers when
     both are numbers, and can be forced otherwise. */
  let {
    label,
    from,
    to,
    unit = '',
    baseline = '',      // "4-wk mean 13" — the referent, spelled out
    invert = false,     // true when DOWN is the good direction (AR, past-due)
    stale = false,
    dir = null
  } = $props();

  const bothNum = $derived(typeof from === 'number' && typeof to === 'number');
  const direction = $derived(
    dir || (!bothNum ? 'flat' : to > from ? 'up' : to < from ? 'down' : 'flat')
  );
  const good = $derived(
    direction === 'flat' ? null : invert ? direction === 'down' : direction === 'up'
  );
  const tone = $derived(stale ? 'muted' : good === null ? '' : good ? 'positive' : 'negative');
</script>

<div class="cmp" class:stale>
  <span class="cmp-label">{label}</span>
  <span class="cmp-line">
    <span class="cmp-from ops-num">{from}</span>
    <span class="cmp-arrow" data-tone={tone || undefined} aria-hidden="true"
      >{direction === 'up' ? '↑' : direction === 'down' ? '↓' : '→'}</span>
    <span class="cmp-to ops-num" data-tone={tone || undefined}>{to}</span>
    {#if unit}<span class="cmp-unit">{unit}</span>{/if}
    <span class="cmp-sr">
      {direction === 'up' ? 'up from' : direction === 'down' ? 'down from' : 'unchanged from'} {from}
    </span>
  </span>
  {#if baseline}<span class="cmp-base ops-num">{baseline}</span>{/if}
</div>

<style>
  .cmp { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .cmp-label {
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-3);
    line-height: 1;
  }
  .cmp-line {
    display: flex;
    align-items: baseline;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
  }
  /* The FROM value is deliberately quieter than the TO value. Both are true,
     but only one of them is the situation — a comparison where both numbers
     shout makes the reader do the work of deciding which is now. */
  .cmp-from {
    font-size: var(--ops-t-base);
    font-weight: 500;
    color: var(--ops-ink-3);
  }
  .cmp-arrow {
    font-size: var(--ops-t-sm);
    color: var(--ops-ink-3);
    line-height: 1;
  }
  .cmp-arrow[data-tone='positive'] { color: var(--ops-positive); }
  .cmp-arrow[data-tone='negative'] { color: var(--ops-negative); }
  .cmp-to {
    font-size: var(--ops-t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ops-ink-0);
  }
  /* Ink-first: the TO value stays ink even when the news is bad. The arrow
     carries the colour. (Chroma diet — see Figure.svelte.) */
  .cmp-to[data-tone='muted'] { color: var(--ops-ink-4); }
  .cmp-unit { font-size: var(--ops-t-label); color: var(--ops-ink-3); font-weight: 500; }
  .cmp-base { font-size: var(--ops-t-label); font-weight: 500; color: var(--ops-ink-3); }
  .cmp.stale .cmp-to,
  .cmp.stale .cmp-from,
  .cmp.stale .cmp-base { color: var(--ops-ink-4); }

  .cmp-sr {
    position: absolute;
    width: 1px; height: 1px;
    padding: 0; margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
</style>
