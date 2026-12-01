<script>
  // StatusPill — THE status chip for the whole app. Every Confirmed / Scheduled
  // / Done / Paid / Overdue / Draft / Sent / Accepted / Won / Lost badge routes
  // through here so they are pixel-identical on every surface. Follows the
  // chroma-diet law: the LABEL stays ink, the tone lives in a 6px dot — not a
  // fully-colored chip. One vocabulary, everywhere.
  import Icon from './Icon.svelte';
  let {
    label = '',
    // neutral | cobalt | green | amber | red | violet | gold | orange | deep | teal
    // …plus the ALIAS SETS below, so any tone string the app already computes
    // can be handed straight to this component:
    //   positive / success        → green
    //   negative / danger / error → red
    //   warning                   → amber
    //   indigo / info / blue      → cobalt
    //   muted / gray / grey / dim → neutral
    // The alias sets are not decoration. The app computes a status tone in ~18
    // places and each place invented its own word for the quiet one: Comms and
    // Commercial say 'muted', ClientDrill says 'gray', CleanerDrill says 'dim'.
    // Every one of those was landing on the `--dot` fallback by accident — the
    // right colour for the wrong reason, and one palette change from silently
    // becoming the wrong colour too. Named explicitly, they are now a contract.
    tone = 'neutral',
    size = 'sm',        // sm | md
    icon = null,        // optional: a toned icon replaces the dot (e.g. quotes: check/send/clock)
    // Optional tooltip for the qualifier the pill has no room to say
    // ("Overdue" → "42 days · sent Jun 12").
    title = '',
    // ─── trail — the QUALIFIER that travels with a status ────────────────
    // Nine files in the app render a status and its qualifier as one flat
    // string: "Paid · cash · Duk collected", "Overdue · 42d", "Done · 3/4".
    // Flat is wrong twice. Typographically the status word and the detail
    // are not the same rank — the word is the fact, the rest is the
    // footnote — and mechanically a single string truncates from the RIGHT,
    // which is fine, but when the box gets tight enough it eventually eats
    // into the status word itself, which is the one part that must survive.
    // A trail renders one step quieter behind a middot and yields ALL of
    // the shrinkage before the label gives up a single character.
    // Optional; omitting it reproduces today's markup exactly.
    trail = '',
    // ─── edge — a tone-coloured hairline ─────────────────────────────────
    // For the one case a neutral hairline cannot carry: a chip that is
    // itself the active/selected state rather than a passive readout (the
    // `.stage` chip the cockpit hand-rolled locally "to take a cobalt
    // edge"). Derived from --dot, so it moves with the palette and can
    // never drift into being a second accent. Default false = today's
    // border on every existing call site.
    edge = false
  } = $props();
</script>

<!-- NOT `class="pill"`, and never give it that class. `.pill` is claimed by
     app.css's touch vocabulary (`:where(.chip, .pill, .tab) { min-height:
     44px }` under both `max-width: 720px` and `hover: none`) because in the
     routes `.pill` is an interactive 36px filter control. Nine drills also
     use `.pill` for a static ~19px badge, and those get inflated to 44px on
     every phone AND every iPad — see the deferred note. `.sp` is deliberately
     outside that vocabulary: this component is a readout, not a control, so
     it keeps its drawn height on touch. That is the whole reason StatusPill
     is the correct home for those badges. -->
<span class="sp" class:edge class:has-trail={!!trail} data-tone={tone} data-size={size} title={title || undefined}>
  {#if icon}<span class="sp-ic"><Icon name={icon} size={size === 'md' ? 12 : 11} /></span>
  {:else}<span class="sp-dot" aria-hidden="true"></span>{/if}<span class="sp-label">{label}</span>{#if trail}<span class="sp-sep" aria-hidden="true">·</span><span class="sp-trail">{trail}</span>{/if}
</span>

<style>
  /* A DOT AND A WORD — no capsule. This rendered as a bordered, filled pill
     (1px --line-2 over a 4% wash), which is the shape G3 names first: "never
     a pill". Thirteen surfaces mount it, and in every one it sat in a row of
     plain type as the only lozenge — the thing that made a ledger look like a
     form builder. The dot already carried the tone and the word the status;
     the capsule carried nothing. The name stays for the call sites. */
  .sp {
    display: inline-flex; align-items: center; gap: 6px;
    font-weight: 600; letter-spacing: 0.01em;
    border-radius: 0;
    border: none;
    background: transparent;
    color: var(--ink-1);
    white-space: nowrap; line-height: 1;
    /* Truncation rail. `white-space: nowrap` with nothing to yield meant a
       long status ("Partially paid · balance due") pushed its table cell
       wider than the column and blew the row's grid out sideways. */
    min-width: 0;
    max-width: 100%;
    /* CHROME IS NOT CONTENT. A status word is a readout the app computed,
       not something a person ever wants on their clipboard — but it sits
       inline in the same rows as the things they DO copy (a client name, an
       address, a total), so a drag-select across an invoice row used to
       come back with "Overdue" wedged between the customer and the amount.
       Excluding the badge means a selection over a row yields the record and
       not the app's opinion of it. (app.css already does this for `.pill` on
       touch only; a pill is chrome on a desktop too.) */
    -webkit-user-select: none;
    user-select: none;
  }
  /* SENTENCE CASE, NOT TITLE CASE. This was `text-transform: capitalize` on
     the pill, which capitalises EVERY word: "In progress" shipped as "In
     Progress", "won't pay" as "Won't Pay". The design law is sentence-case
     labels, and the reason the transform existed at all is that some labels
     arrive as raw data ("online", "confirmed"). ::first-letter does exactly
     that job and nothing more. It requires a block-ish box, hence the
     inline-block — which is also what gives the label a rail to truncate on. */
  .sp-label {
    display: inline-block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    /* The pill runs at line-height 1, so the label's content box is exactly
       1em tall and a descender ("Pending", "Paid in progress") hangs ~1.2px
       below it. `overflow: hidden` clips at the PADDING edge, so 2px of
       padding buys the descenders their room; the matching negative margin
       hands the space straight back, leaving every pill in the app exactly
       the height it was. */
    padding: 2px 0;
    margin: -2px 0;
  }
  .sp-label::first-letter { text-transform: uppercase; }
  /* Vertical padding kept, so every row that aligned to the old pill height
     still does; the horizontal inset went with the capsule. */
  .sp[data-size="sm"] { font-size: var(--t-xs); padding: 4px 0; }
  .sp[data-size="md"] { font-size: var(--t-sm); padding: 5px 0; }

  /* ─── THE TRAIL ───────────────────────────────────────────────────────
     Rendered only when `trail` is passed, so every existing call site keeps
     byte-identical markup. Three deliberate choices:
       · the separator is a middot in --ink-4, matching the app's fact-phrase
         punctuation everywhere else, and it is aria-hidden — a screen reader
         reading "Paid dot cash" is worse than a comma-free pause;
       · the qualifier is --ink-3, one step behind the status word, because
         the word is the fact and the rest is the footnote;
       · the LABEL stops shrinking the moment a trail exists. Flex would
         otherwise distribute the squeeze across both, so a tight column ate
         "Overdue" down to "Ove…" while the days survived. The trail absorbs
         all of it and truncates on its own rail; the status word is the one
         thing that must still be readable at any width.
     `overflow: hidden` is scoped to this variant so the 30 existing mounts
     keep their current (visible) overflow behaviour exactly. */
  .sp.has-trail { overflow: hidden; }
  .sp.has-trail .sp-label { flex: none; }
  .sp-sep {
    flex: none;
    color: var(--ink-4);
    /* The middot's own side bearings plus the flex gap on both sides read as
       too much air around a 2px glyph; pull the pair back to one gap's worth
       of total space. */
    margin: 0 -2px;
  }
  .sp-trail {
    min-width: 0;
    flex: 0 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--ink-3);
    font-weight: 500;
    /* Same descender allowance as .sp-label — "Duk · $240 paid" clipped its
       own tails without it. */
    padding: 2px 0;
    margin: -2px 0;
  }

  /* ─── THE EDGE ────────────────────────────────────────────────────────
     Opt-in tone-coloured hairline for a chip that IS a state rather than
     reports one. Mixed off --dot (already resolved per tone above) into
     --line-2, so it can never become a second accent and it tracks any
     palette move for free. Deliberately a mix and not the raw tone: a fully
     saturated 1px ring around a 19px chip is a badge shouting, and the law
     here is that colour is a dot. */
  /* (With no capsule there is no hairline to tone; an edge chip is marked by
     its label weight instead.) */
  .sp.edge { color: var(--ink-0); }
  /* THE DOT — 6px, solid, nothing around it.
     It used to carry `box-shadow: 0 0 0 3px var(--halo)`, and every tone hand-
     wrote its own halo as a frozen rgba() of its own token: eleven literals,
     each of which had to be re-derived by hand any time the palette moved.
     Two of them already hadn't been — the cobalt halo was rgba(96,165,250)
     (cobalt-2) sitting under a cobalt-2 dot, so when the dot converged to
     --accent the ring would have been a different blue from its own centre.
     They are gone, for two reasons that agree:
       · a soft ring bleeding out of a dot is a glow, and the law is no glows;
       · it makes this dot identical to Metric's `.metric-dot` and
         EmptyState's `.es-dot`, which is the point of having a vocabulary.
     Nothing is lost for a11y: the LABEL carries the status (see the note
     below), the dot is redundant reinforcement. */
  .sp-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--dot, var(--ink-3));
    flex: none;
  }
  .sp-ic { display: inline-flex; align-items: center; color: var(--dot, var(--ink-2)); margin: -1px 0; flex: none; }
  .sp[data-tone="cobalt"],
  .sp[data-tone="indigo"]  { --dot: var(--accent); }
  .sp[data-tone="green"]   { --dot: var(--green); }
  .sp[data-tone="amber"]   { --dot: var(--amber); }
  .sp[data-tone="red"]     { --dot: var(--red); }
  /* Derived from --violet rather than the frozen #a78bfa it used to be: the
     mix lands within ~2/255 of the old literal and it now tracks the token. */
  .sp[data-tone="violet"]  { --dot: color-mix(in srgb, var(--violet) 72%, white); }
  .sp[data-tone="gold"]    { --dot: var(--cwc-gold); }
  /* Aging ramp extras (invoices) — the two steps between amber and red that
     the palette has no token for: 30-59 days and 60+. Mixed from --amber and
     --red so the whole ramp (amber → orange → red → deep) moves as one if the
     palette does; these were #e08a4a and #c0554a, hand-picked and unanchored. */
  .sp[data-tone="orange"]  { --dot: color-mix(in srgb, var(--amber) 55%, var(--red)); }
  .sp[data-tone="deep"]    { --dot: color-mix(in srgb, var(--red) 84%, black); }
  .sp[data-tone="teal"]    { --dot: var(--teal); }
  .sp[data-tone="neutral"] { --dot: var(--ink-3); }
  /* Semantic aliases. The app names the same three meanings two ways: Panel
     and Metric take tone="positive|negative", this component took
     tone="green|red|amber", and code that computes a tone once and feeds it
     to both had to know which vocabulary it was talking to. Both now work
     everywhere they are accepted. */
  .sp[data-tone="positive"],
  .sp[data-tone="success"]  { --dot: var(--positive); }
  .sp[data-tone="negative"],
  .sp[data-tone="danger"],
  .sp[data-tone="error"]    { --dot: var(--negative); }
  .sp[data-tone="warning"]  { --dot: var(--warning); }
  .sp[data-tone="info"],
  .sp[data-tone="blue"]     { --dot: var(--accent); }
  /* The QUIET tones. Every one of these is a word the app already computes
     somewhere for "no status worth colouring" — ContextRail and Commercial
     say 'muted', ClientDrill 'gray', CleanerDrill 'dim', DashboardSkeleton
     'offline'/'slow'/'normal'. They were all reaching --dot's fallback and
     rendering correctly by luck. Now they are declared, which means a future
     palette move takes them with it. */
  .sp[data-tone="muted"],
  .sp[data-tone="gray"],
  .sp[data-tone="grey"],
  .sp[data-tone="dim"],
  .sp[data-tone="offline"],
  .sp[data-tone="normal"],
  .sp[data-tone="slow"]     { --dot: var(--ink-3); }

  /* ─── a11y notes on this component ──────────────────────────────────────
     Contrast, measured on the CARBON canvas and every panel step: the label
     is --ink-1 on a 4%-white fill = 11.4:1, and it is the LABEL that carries
     the status — the dot is redundant reinforcement, never the sole signal
     (1.4.1). That is why the dot is aria-hidden and the text is plain.
     Every tone still clears the 3:1 non-text floor on all four surfaces. The
     tones that moved in the coherence pass were re-measured against the
     worst case (the pill's 4%-white fill sitting on bg-3, ≈#26262A):
     cobalt #10B981 → --accent #059669 lands at ≈4.0:1, 'orange' at ≈5.6:1,
     'deep' at ≈3.6:1. Nothing here is the sole carrier of meaning in any
     case — remove every dot and every pill still reads correctly.

     Forced-colors / Windows High Contrast overrides `background`, which
     erases the dot entirely — the pill would collapse to text with a
     6px hole. Borders survive the override, so the dot is redrawn in the
     system foreground colour and the tone reads as a shape instead of a
     hue, which is the correct degradation. */
  @media (forced-colors: active) {
    .sp-dot { background: CanvasText; }
    /* `.sp.edge` has to be named here or it out-specifies the override and a
       high-contrast user keeps a hairline the system did not choose. */
    .sp,
    .sp.edge { border-color: CanvasText; }
  }
</style>
