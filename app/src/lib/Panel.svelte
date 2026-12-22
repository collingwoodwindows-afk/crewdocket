<script>
  /* Panel — the Atlas bento cell. Every page composes as a `.bento` grid of
   * these. Neutral panels are OPEN SECTIONS (no box); toned panels, `.pane`
   * columns and the hero are cards. ONE hero panel per page (`hero`) gets the
   * elevated --panel-2 surface, a stronger hairline and a short flat accent
   * thread on its top edge — no glow, no gradient. (The doc used to promise
   * "a single faint accent glow"; that element had been display:none for
   * some time and is now gone from the DOM entirely.)
   *
   * `hero` currently has NO call sites across the 52 Panels in the app — it
   * is kept as documented API, not because anything depends on it.
   *
   * Props:
   *   span  — how many of the 12 bento columns to claim (default 12 = full row).
   *   tone  — 'neutral' (default) | 'cobalt' | 'gold' | 'positive' | 'negative'.
   *           Tone only tints the eyebrow accent + the hero glow — the panel
   *           surface itself stays neutral (Atlas restraint: color means
   *           something, it is not decoration).
   *   hero  — elevate to the page's single hero surface.
   *   class — extra classes passed through to the panel element.
   *   label — optional accessible name for the section. A <section> with no
   *           accessible name is NOT exposed as a landmark: a screen-reader
   *           user listing the regions of a page built from 6 Panels heard
   *           nothing at all. The visible title lives inside the caller's
   *           header snippet, so Panel cannot infer it — pass the same words.
   *           Optional; omitting it reproduces today's markup exactly.
   *
   * Snippets:
   *   header   — optional. You render the eyebrow + title + action yourself
   *              inside; Panel just lays it out in the header row. Receives no
   *              args. If omitted, the panel is bodyonly.
   *
   *              WHAT TO PUT IN IT — the app has ONE panel-header vocabulary
   *              and it is global (app.css, "PANEL HEAD"). Svelte scoping
   *              means Panel cannot style the caller's snippet content, so
   *              the classes live there instead of here:
   *
   *                {#snippet header()}
   *                  <div class="phead">
   *                    <span class="eyebrow">Receivable aging</span>
   *                    <h2 class="phead-title">{money(total)} due</h2>
   *                  </div>
   *                  <span class="phead-meta">{n} open</span>
   *                {/snippet}
   *
   *              Eyebrow says WHICH view, title is the honest figure, meta is
   *              the qualifier. Do not re-declare .phead* locally — twelve
   *              routes did and the copies drifted (see app.css).
   *   children — default content (the panel body).
   *   footer   — optional. A hairline-ruled closing row for the things that
   *              belong to the WHOLE section rather than to a row in it: a
   *              "showing 20 of 340 · view all" ledger line, a totals strip,
   *              a secondary action. Six routes were hand-rolling a div with
   *              a border-top and their own padding to get this, and the
   *              copies had already drifted apart. Renders nothing when the
   *              snippet is absent.
   *
   * Collapses to full width < 900px (via the [data-span] rule in app.css).
   */
  let {
    span = 12,
    tone = 'neutral',
    hero = false,
    class: klass = '',
    label = '',
    children,
    header,
    footer
  } = $props();
</script>

<!-- span lives in CSS ([data-span] rules in app.css), NOT an inline style:
     inline grid-column always beat the <900px collapse rule, so phones kept
     a 12-col grid with panels crushed into phantom 0px tracks. -->
<section
  class="atlas-panel {klass}"
  class:hero
  data-tone={tone}
  data-span={span}
  aria-label={label || undefined}
>
  {#if header}
    <header class="panel-head">
      {@render header()}
    </header>
  {/if}

  <div class="panel-body">
    {@render children?.()}
  </div>

  {#if footer}
    <footer class="panel-foot">
      {@render footer()}
    </footer>
  {/if}
</section>

<style>
  /* CARBON EDITORIAL (2026-07-15): the default panel is an OPEN SECTION,
     not a box. Content sits directly on the canvas; the section header gets
     a full-width hairline rule under it (the editorial section rule). Boxes
     read "admin template" — open sections + a few floating accent cards
     read designed. Card chrome survives ONLY on: the hero, TONED panels
     (AR red / money gold / pipeline cobalt — they're objects, not regions),
     and Comms' `.pane` columns (a 3-pane layout needs walls). */
  .atlas-panel {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--s-4);
    min-width: 0;            /* let it shrink inside the grid track */
    background: none;
    border: none;
    border-radius: 0;
    padding: 0;
    box-shadow: none;
    /* tone accent — drives the eyebrow rule + card seam; neutral by default */
    --tone-accent: var(--accent);
  }
  /* Section rule — the hairline under an open section's header. */
  .atlas-panel:not(.hero):not(.pane)[data-tone="neutral"] > .panel-head {
    border-bottom: 1px solid var(--line);
    padding-bottom: var(--s-3);
  }
  /* CARD mode — hero, toned, or a Comms pane: real surface, hairline, radius. */
  .atlas-panel.hero,
  .atlas-panel.pane,
  .atlas-panel:not([data-tone="neutral"]) {
    background: var(--panel-fill);
    border: 1px solid var(--panel-line);
    border-radius: var(--panel-radius);
    padding: var(--s-5);
    box-shadow: var(--panel-shadow);
  }
  /* --accent, not --cwc-cobalt-2. The app had two accent blues in play: this
     seam and SegmentedTabs' active underline used var(--accent) while the row-hover
     rail in app.css used var(--accent), so a cobalt-toned panel containing a tab
     strip and a hover row showed three different "the accent" blues at once.
     cobalt-2 exists for the focus ring's measured contrast requirement and
     nothing else. */
  .atlas-panel[data-tone="cobalt"]   { --tone-accent: var(--accent); }
  .atlas-panel[data-tone="gold"]     { --tone-accent: var(--cwc-gold); }
  .atlas-panel[data-tone="positive"] { --tone-accent: var(--positive); }
  .atlas-panel[data-tone="negative"] { --tone-accent: var(--negative); }

  /* (The toned card's 56×2 accent "index tab" at its top edge is gone — a
     coloured bar on every red, gold, green and cobalt card, the same ornament
     as the eyebrow tick the app dropped. A toned card is a card; what it is
     about is said by its eyebrow and, where it is an exception, a dot.) */

  /* Hero panel — used ONCE per page. Elevated surface + crisp top edge
     highlight + a single faint accent glow bleeding from the top-left. */
  .atlas-panel.hero {
    /* CARBON hero: one step lighter fill + a slightly stronger hairline.
       That's the entire hierarchy move — no glow, no gradient, no drop. */
    background: var(--panel-2-fill);
    border-color: var(--line-2);
    padding: var(--s-6);
    overflow: hidden;
    box-shadow: var(--panel-shadow);
  }
  /* (The hero's accent thread along its top edge is gone with the seams.) */
  /* Keep header + body above the glow layer. */
  .atlas-panel.hero .panel-head,
  .atlas-panel.hero .panel-body { position: relative; z-index: 1; }

  /* Header row — caller fills it (eyebrow + title on the left, action right).
     We provide the layout + the hairline under it. */
  .panel-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
  }

  .panel-body {
    display: flex;
    flex-direction: column;
    gap: var(--s-4);
    min-width: 0;
  }

  /* ─── EMPTY-SLOT HYGIENE ───
     `.atlas-panel` is a flex column with a --s-4 gap, so an element that
     renders nothing still costs a full gap. Two of those were live:
       · a Panel with a header and a conditional body (`{#if rows.length}`)
         left 16px of dead air under the section rule when the list emptied,
         which reads as a rendering failure rather than an empty section;
       · a header snippet that conditionally renders nothing still painted
         the section's full-width hairline — a rule under no title.
     :empty is exact here: both elements are either filled or completely
     empty, never whitespace-only, because Svelte renders no text nodes
     between the snippet boundaries. */
  .panel-head:empty,
  .panel-body:empty { display: none; }

  /* Section footer — the closing ledger line. Hairline above, quiet type,
     same content edge as the body. */
  .panel-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-label);
    color: var(--ink-3);
    min-width: 0;
  }
  .panel-foot:empty { display: none; }
  /* A footer-only panel (no header snippet, empty body — a totals strip, a
     "showing 20 of 340" ledger line standing alone) painted a hairline above
     nothing: a rule with no section over it, which reads as a stray border
     rather than a closing line. The two :empty rules above make that state
     reachable, so it has to be answered here. */
  .panel-foot:first-child {
    border-top: none;
    padding-top: 0;
  }

  @media (max-width: 900px) {
    /* Open sections have no padding to shrink; cards tighten. */
    .atlas-panel.hero,
    .atlas-panel.pane,
    .atlas-panel:not([data-tone="neutral"]) { padding: var(--s-4); }
    .atlas-panel.hero { padding: var(--s-5); }
  }
</style>
