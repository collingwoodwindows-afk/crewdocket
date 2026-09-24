<script>
  /* A hairline-ruled section. Not a card in the marketing sense — CARBON's
     rule is that most sections are structure, not objects, so this is a
     border, a rule under the title, and air.
     Props:
       title  — required; a section with no title is a section with no job
       meta   — right-aligned caption on the head rule (a count, an "as of")
       flush  — body has no padding (a row list owns its own edges)
       tone   — left edge tint for a section that is itself the alarm */
  let { title, meta = '', flush = false, tone = '', children, head = null } = $props();
</script>

<section class="ops-panel" data-tone={tone || undefined}>
  <div class="ops-panel-head">
    <h2 class="ops-panel-title">{title}</h2>
    {#if head}
      {@render head()}
    {:else if meta}
      <span class="ops-panel-meta ops-num">{meta}</span>
    {/if}
  </div>
  <div class="ops-panel-body" class:flush>
    {@render children?.()}
  </div>
</section>

<style>
  /* The tone edge is 2px on the leading edge only — never a fill, never a
     glow. A panel that is itself the warning (an open support session, a
     tenant past due) says so structurally instead of turning pink. */
  .ops-panel[data-tone='negative'] { border-left: 2px solid var(--ops-negative); }
  .ops-panel[data-tone='warning'] { border-left: 2px solid var(--ops-warning); }
  .ops-panel[data-tone='cobalt'] { border-left: 2px solid var(--ops-accent); }
</style>
