<script>
  /* The tone dot. 6px, solid, no ring, no halo — drawn to match
     Metric.svelte's `.metric-dot`, which is the product's canonical shape for
     "colour as meaning".

     It is a component rather than a bare span for one reason: it carries a
     TEXT LABEL for assistive technology. A dot is the console's densest
     carrier of state — "critical" vs "ok" is often the only difference
     between two rows — and a screen reader hearing nothing at all where a
     sighted reader sees red is not a degraded experience, it is a different
     and wrong one. `label` is spoken and never drawn. */
  let { tone = 'muted', label = '' } = $props();
</script>

<span class="ops-dot" data-tone={tone} aria-hidden={label ? undefined : 'true'}>
  {#if label}<span class="ops-dot-sr">{label}</span>{/if}
</span>

<style>
  /* Local copy of the sr-only recipe — the console does not import the
     product's stylesheet (see ops.css) and a visually-hidden class is not
     something to be clever about. */
  .ops-dot-sr {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  .ops-dot { position: relative; display: inline-block; }
</style>
