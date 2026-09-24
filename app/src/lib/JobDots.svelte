<script>
  // ONE DOT PER JOB — the day-of surfaces' only density mark.
  //
  // CARBON has no charts (docs/design-doctrine.md §1). The week strip, the
  // calendar scrub and the month cell all used to encode a day's load as a
  // height- or width-filled bar on its own alpha ramp, which meant four
  // different pictures of one fact and none of them readable to a number.
  // The Dashboard's hero ledger already answered it correctly — the money is
  // the figure, and the jobs behind it are counted as dots — so that mark is
  // the one mark, lifted here and rendered by every surface that used to draw
  // a bar.
  //
  //   <JobDots count={day.count} />        five dots, then "+N"
  //
  // Decorative by construction: the count is always spoken by the label or
  // the figure beside it, so the row is aria-hidden rather than read twice.
  let { count = 0, max = 5 } = $props();

  const n = $derived(Math.max(0, Math.round(Number(count) || 0)));
  const shown = $derived(Math.min(n, Math.max(0, Math.round(Number(max) || 0))));
  const extra = $derived(Math.max(0, n - shown));
</script>

<span class="wc-dots" aria-hidden="true">
  {#each Array(shown) as _, i (i)}<span class="wc-dot"></span>{/each}
  {#if extra > 0}<span class="wc-more">+{extra}</span>{/if}
</span>

<style>
  /* min-height holds the row even on a day with no jobs, so a set of cells
     keeps one baseline grid whether or not anything is booked. */
  .wc-dots {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    min-height: 4px;
    min-width: 0;
  }
  .wc-dot {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--ink-4);
    flex: none;
  }
  .wc-more {
    font-size: var(--t-xs);
    font-weight: 600;
    line-height: 1;
    color: var(--ink-4);
    font-variant-numeric: tabular-nums;
  }
  @media (max-width: 720px) {
    /* Dots tighten with the cell, and the row hard-clips as a last guard so
       a nine-job day can never push a hairline off its track. */
    .wc-dots { gap: 2px; overflow: hidden; }
    .wc-dot { width: 3px; height: 3px; }
  }
</style>
