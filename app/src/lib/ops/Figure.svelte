<script>
  /* ═══ THE ZERO-CHART PRIMITIVE ═══════════════════════════════════════════
     docs/control-plane.md §3: "A chart is replaced by four positions of one
     figure: LEVEL · SHARE · RATE · PROJECTION."

         document   781 KB    74%    +38 KB/wk    full in ~6 wks

     Why this beats a sparkline, stated once here so it is not re-litigated on
     every screen: it reads faster at a glance on a phone, it is honest about
     precision (a trend line implies a resolution the hourly envelope does not
     have), and it is legible in sunlight to a colour-blind operator, which a
     two-tone trend line is not. It also degrades correctly — with only a
     level it is still a true, complete sentence, whereas a chart with one
     point is a bug.

     THE RAIL is the one graphical element the design law allows (app.css:
     "magnitude is expressed as a hairline bar rail, a tone dot, or a
     number"). 2px, one value, and it NEVER appears without the number it
     illustrates, so it is a redundant encoding rather than the only one.

     Props — every one of them optional except label and level, because a
     figure with an unknown rate must render three true positions rather than
     four with a guess in it. Pass PREFORMATTED strings: this component
     presents, it does not format.  */
  let {
    label,
    level,                 // "781 KB"     — the number itself
    share = null,          // 74           — percent, a NUMBER (drives the rail)
    shareText = '',        // override the rendered share text
    rate = '',             // "+38 KB/wk"  — how fast it is moving
    projection = '',       // "full in ~6 wks" — where that lands
    tone = '',             // '', 'warning', 'negative' — tints the RAIL + share only
    stale = false,         // renders every position as last-known, not current
    title = ''
  } = $props();

  const hasShare = $derived(typeof share === 'number' && Number.isFinite(share));
  const railPct = $derived(hasShare ? Math.max(0, Math.min(100, share)) : 0);
  const shareLabel = $derived(shareText || (hasShare ? `${Math.round(share)}%` : ''));
</script>

<div class="fig" class:stale {title}>
  <span class="fig-label">{label}</span>
  <div class="fig-line">
    <span class="fig-level ops-num">{level}</span>
    {#if shareLabel}<span class="fig-share ops-num" data-tone={tone || undefined}>{shareLabel}</span>{/if}
    {#if rate}<span class="fig-rate ops-num">{rate}</span>{/if}
    {#if projection}<span class="fig-proj">{projection}</span>{/if}
  </div>
  {#if hasShare}
    <div class="ops-rail" data-tone={stale ? 'muted' : (tone || undefined)}
         role="img" aria-label="{shareLabel} of capacity">
      <i style="width:{railPct}%"></i>
    </div>
  {/if}
</div>

<style>
  .fig { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .fig-label {
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-3);
    line-height: 1;
  }
  /* Baseline-aligned so the four positions read as one sentence rather than
     four chips. They wrap as a unit on a narrow track — the level always
     stays on the first line because it is the only position that is never
     optional. */
  .fig-line {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 4px 10px;
    min-width: 0;
  }
  /* INK FIRST. The level is ink-0 at every tone; colour lives on the share
     and the rail. Four coloured headline numbers side by side read as a toy
     (the chroma diet, app.css) and the whole point of this console is that it
     reads as an instrument. */
  .fig-level {
    font-size: var(--ops-t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.1;
    color: var(--ops-ink-0);
  }
  .fig-share {
    font-size: var(--ops-t-sm);
    font-weight: 600;
    color: var(--ops-ink-2);
  }
  .fig-share[data-tone='warning'] { color: var(--ops-warning); }
  .fig-share[data-tone='negative'] { color: var(--ops-negative); }
  .fig-rate,
  .fig-proj {
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-3);
  }
  /* STALENESS IS RENDERED, NOT HIDDEN. A figure from a report that stopped
     arriving keeps its value — deleting it would lose information — but every
     position drops to ink-4 and the rail goes grey, so a dark tenant's 74%
     can never be mistaken for a live 74%. */
  .fig.stale .fig-level,
  .fig.stale .fig-share,
  .fig.stale .fig-rate,
  .fig.stale .fig-proj { color: var(--ops-ink-4); }
</style>
