<script>
  // Loading skeleton primitive — a single flat block on the highest fill
  // step, breathing with a calm opacity pulse. Pass `h`, `w`, `r` for
  // height/width/radius (any CSS values). Composed by callers (and by
  // ListSkeleton) into rows / cards while async data resolves. No gradient,
  // no shimmer sweep: docs/mobile-native.md prescribes ONE shared opacity
  // pulse for every loading shape in the app, and this is it.
  //
  // Variants:
  //   - default: standard inline block (use for one-off placeholders)
  //   - lines={n}: stack of n line-height skeleton bars (paragraph placeholder)
  //   - card: chunky surface with two stacked label/value bars inside (matches
  //     StatStrip cells while a route's data loads)
  let {
    h = '20px',
    w = '100%',
    r = 'var(--r-sm)',
    lines = 0,
    card = false
  } = $props();
</script>

{#if card}
  <div class="skel-card" style="border-radius: {r}">
    <span class="skel skel-bar" style="width: 38%; height: 10px"></span>
    <span class="skel skel-bar" style="width: 64%; height: 28px; margin-top: 10px"></span>
    <span class="skel skel-bar" style="width: 28%; height: 10px; margin-top: 8px"></span>
  </div>
{:else if lines > 0}
  <div class="skel-stack">
    {#each Array(lines) as _, i}
      <span class="skel skel-bar" style="height: {h}; width: {i === lines - 1 ? '62%' : '100%'}; border-radius: {r}"></span>
    {/each}
  </div>
{:else}
  <span class="skel" style="height: {h}; width: {w}; border-radius: {r}"></span>
{/if}

<style>
  .skel {
    display: inline-block;
    background: var(--bg-3);
    animation: skPulse 1.6s var(--ease-in-out) infinite;
  }
  .skel-bar { display: block; }
  .skel-stack {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }
  /* `card` variant — fills a stat-strip-sized slot while data loads.
     Subtle hairline + 1px inner light so the empty shape doesn't read as a
     hole in the layout. */
  .skel-card {
    display: flex;
    flex-direction: column;
    padding: var(--s-4) var(--s-5);
    border: 1px solid var(--line);
    background: var(--glass-1);
    box-shadow: 0 1px 0 var(--edge) inset;
    min-height: 88px;
  }
  @keyframes skPulse {
    0%, 100% { opacity: 1; }
    50%      { opacity: 0.45; }
  }
  @media (prefers-reduced-motion: reduce) {
    .skel { animation: none; opacity: 0.7; }
  }
</style>
