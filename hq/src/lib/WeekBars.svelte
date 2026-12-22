<script>
  // Eight weeks of money in, one bar a week, this week in the brand colour.
  // Tap or hover a bar to read it. No library: an SVG is all it needs.
  import { money, paidBetween, weekStart, addDays, shortDate } from './logic.js';
  let { invoices = [], today } = $props();

  const weeks = $derived.by(() => {
    const start = weekStart(today);
    return Array.from({ length: 8 }, (_, k) => {
      const from = addDays(start, -7 * (7 - k));
      const to = k === 7 ? addDays(today, 1) : addDays(from, 7);
      return { from, value: paidBetween(invoices, from, to), now: k === 7 };
    });
  });
  const max = $derived(Math.max(1, ...weeks.map((w) => w.value)));
  const avg = $derived(weeks.slice(0, 7).reduce((s, w) => s + w.value, 0) / 7);
  let pick = $state(-1);
  const shown = $derived(pick >= 0 ? weeks[pick] : weeks[7]);
  const H = 96, W = 320, GAP = 8, BW = (W - GAP * 7) / 8;
</script>

<div class="box wb">
  <div class="wb-h">
    <div>
      <span>{shown.now ? 'This week so far' : `Week of ${shortDate(shown.from)}`}</span>
      <strong>{money(shown.value)}</strong>
    </div>
    <small>8-week average <b>{money(avg)}</b></small>
  </div>
  <svg viewBox="0 0 {W} {H + 18}" role="img" aria-label="Money in for each of the last eight weeks">
    <line x1="0" x2={W} y1={H - (avg / max) * H} y2={H - (avg / max) * H} class="avg" />
    {#each weeks as w, i}
      {@const h = Math.max(3, (w.value / max) * H)}
      <g
        role="button" tabindex="0" aria-label="Week of {shortDate(w.from)}: {money(w.value)}"
        onpointerenter={() => (pick = i)} onpointerleave={() => (pick = -1)}
        onfocus={() => (pick = i)} onblur={() => (pick = -1)}
        onclick={() => (pick = pick === i ? -1 : i)} onkeydown={(e) => e.key === 'Enter' && (pick = i)}
      >
        <rect x={i * (BW + GAP)} y="0" width={BW} height={H} class="hit" />
        <rect x={i * (BW + GAP)} y={H - h} width={BW} height={h} rx="5" class="bar" class:now={w.now} class:on={pick === i} />
        {#if i % 2 === 1 || w.now}<text x={i * (BW + GAP) + BW / 2} y={H + 14}>{w.now ? 'Now' : shortDate(w.from)}</text>{/if}
      </g>
    {/each}
  </svg>
</div>

<style>
  .wb { padding: var(--space-4); display: flex; flex-direction: column; gap: 12px; }
  .wb-h { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; }
  .wb-h div { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .wb-h span { font-size: 13px; color: var(--ink-muted); font-weight: 500; }
  .wb-h strong { font-size: 26px; line-height: 30px; font-weight: 650; letter-spacing: -0.035em; font-variant-numeric: tabular-nums; }
  .wb-h small { font-size: 12px; color: var(--ink-muted); text-align: right; }
  .wb-h small b { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
  svg { width: 100%; height: auto; display: block; overflow: visible; }
  .hit { fill: transparent; cursor: pointer; }
  .bar { fill: var(--line-strong); transition: fill .2s, opacity .2s; }
  .bar.now { fill: var(--bay); }
  .bar.on { fill: var(--ink); }
  .bar.now.on { fill: var(--bay); opacity: .85; }
  .avg { stroke: var(--ink-muted); stroke-width: 1; stroke-dasharray: 3 4; opacity: .5; }
  text { font-size: 10px; fill: var(--ink-muted); text-anchor: middle; font-variant-numeric: tabular-nums; }
  g:focus { outline: none; }
  g:focus-visible .bar { stroke: var(--focus); stroke-width: 2; }
</style>
