<script>
  /* Metric — a big Atlas headline number. The visual anchor of a panel.
   * No mandatory sparkline (Atlas: most numbers stand alone, big and clean).
   *
   * Props:
   *   label — small sentence-case caption above the value. (It has not been
   *           uppercase since the CARBON type inversion; the doc said
   *           "uppercase" for three reskins after the rule stopped saying it.)
   *   value — the headline. Pass a preformatted string ('$11,074', '42',
   *           '6 unpaid') — Metric does not format; it presents.
   *   sub   — optional small caption under the value (ink-3).
   *   tone  — 'neutral' (default) | 'cobalt' | 'gold' | 'positive' | 'negative'.
   *           Tints the VALUE only (gold for money heroes, green/red for
   *           semantic). Neutral = ink-0. Restraint by default.
   *   delta — optional signed number → a small +/- chip (green if >0, red if
   *           <0, neutral if 0). Rendered as "+12.4%" / "-8%". Pass null to
   *           omit. The chip shows percent; pass the already-computed percent.
   *   deltaLabel  — what the delta is measured AGAINST ("vs last 30 days").
   *           A bare "+12.4%" is a number with no referent: on screen the
   *           panel header usually supplies the period, but a screen reader
   *           reads the chip in isolation and hears "plus twelve point four
   *           percent" of nothing. Rendered as the chip's tooltip and as
   *           visually-hidden text after the figure. Optional; omitting it
   *           reproduces the previous output exactly.
   *   deltaInvert — for metrics where DOWN is the good direction (overdue,
   *           outstanding, days-to-pay, no-shows). The arrow always shows the
   *           real direction of travel; only the colour flips. Without this a
   *           30% rise in overdue money renders in the same green as a 30%
   *           rise in revenue, which is the one thing a delta chip must never
   *           do. Default false = today's behaviour.
   *   mono  — render the value in the mono family (technical / id-style
   *           readouts). Money heroes usually stay in the display sans.
   */
  let {
    label,
    value,
    sub = '',
    tone = 'neutral',
    delta = null,
    deltaLabel = '',
    deltaInvert = false,
    mono = false
  } = $props();

  // ─── Odometer roll — the one place motion is spent on data itself. The
  // value renders as per-character keyed spans; when live data changes the
  // value, only the characters that CHANGED are re-keyed (remounted) and
  // slide up-in. `rolled` stays false through mount so page load is still;
  // it flips on the first real change and stays on. Layout is stable during
  // the roll because the value is tabular-nums.
  // An em dash, not an empty string. A metric whose value resolves to ''
  // rendered as a label floating over nothing and a sub-line hanging in
  // space — indistinguishable from a layout bug. "—" is the app's honest
  // "no figure" and it holds the row's height.
  const valueStr = $derived(
    value === null || value === undefined || value === '' ? '—' : String(value)
  );
  const chars = $derived(valueStr.split(''));
  let rolled = $state(false);
  let prevStr;
  $effect(() => {
    const s = valueStr;
    if (prevStr === undefined) { prevStr = s; return; }
    if (s !== prevStr) { prevStr = s; rolled = true; }
  });

  const hasDelta = $derived(delta !== null && delta !== undefined && Number.isFinite(Number(delta)));
  const deltaNum = $derived(hasDelta ? Number(delta) : 0);
  // DIRECTION and GOODNESS are two different facts. The sign reports which
  // way the number moved; the dot reports whether that is good news. They
  // agree on revenue and disagree on overdue — see `deltaInvert`. (A chevron
  // used to say the direction a third time, between the dot and the sign.)
  const deltaGood = $derived(hasDelta && (deltaInvert ? deltaNum < 0 : deltaNum > 0));
  const deltaBad = $derived(hasDelta && (deltaInvert ? deltaNum > 0 : deltaNum < 0));
  // Whole percent from ten up ("-89.7%" is precision nobody acts on); one
  // decimal under ten, where a single point can be the whole story.
  const deltaStr = $derived.by(() => {
    if (!hasDelta) return '';
    const r = Math.abs(deltaNum) >= 10 ? Math.round(deltaNum) : Math.round(deltaNum * 10) / 10;
    const s = (r > 0 ? '+' : '') + (Number.isInteger(r) ? r : r.toFixed(1)) + '%';
    return s;
  });
  // Only when there is something to ADD. A tooltip that repeats the text it
  // is attached to is noise on every hover.
  const deltaTitle = $derived(hasDelta && deltaLabel ? `${deltaStr} ${deltaLabel}` : undefined);

  // ─── TITLE DISCIPLINE ────────────────────────────────────────────────
  // The label and the sub both run on a truncation rail, and both used to
  // carry `title={text}` UNCONDITIONALLY. On the great majority of mounts
  // the string fits, so hovering the caption popped a tooltip that repeated
  // the words already on screen — twice per metric, ~23 metrics in the app.
  // The doctrine's rule is exact: the title goes on the thing that was CUT.
  // A title that restates visible text teaches the user that hovering is
  // not worth doing, and native `title` is this app's entire tooltip
  // vocabulary, so that lesson is expensive.
  //
  // This action attaches the attribute only while the element is actually
  // clipped and removes it the moment a wider track — or a shorter string —
  // makes it fit. It re-measures on resize (the container steps below mean
  // these boxes change width constantly) and once web fonts have settled,
  // because the first measurement happens in the fallback face and a metric
  // that fits in the fallback may not fit in Geist.
  function railTitle(node, text) {
    let ro;
    const sync = () => {
      const full = String(text ?? '');
      // +1px of slack: sub-pixel layout can leave scrollWidth a hair over
      // clientWidth on a string that is visibly complete.
      if (full && node.scrollWidth > node.clientWidth + 1) node.setAttribute('title', full);
      else node.removeAttribute('title');
    };
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(sync);
      ro.observe(node);
    }
    sync();
    // Guarded: jsdom and the SSR walk have no document.fonts.
    try { document.fonts?.ready?.then(sync); } catch { /* no font API */ }
    return {
      update(next) { text = next; sync(); },
      destroy() { ro?.disconnect(); }
    };
  }
</script>

<div class="metric" data-tone={tone}>
  <span class="metric-label"><span class="metric-dot" aria-hidden="true"></span><span class="metric-label-text" use:railTitle={label}>{label}</span></span>
  <span class="metric-row">
    <!-- The odometer renders the value as one span PER CHARACTER, which is a
         rendering trick and not a reading order: several screen readers
         announce a run of adjacent inline spans element-by-element, so
         "$11,074" was being spoken as eight separate utterances. The whole
         string is exposed once, off-screen; the animated characters are
         hidden from the accessibility tree entirely. -->
    <!-- No whitespace between these two spans: `.metric-value` is an inline
         box, so a newline in the source is a rendered space and the figure
         would start one space-width right of its label. -->
    <span class="metric-value" class:mono class:rolled><span class="sr-only">{valueStr}</span><span class="mv-chars" aria-hidden="true">{#each chars as ch, i (`${i}:${ch}`)}<span class="mv-ch">{ch}</span>{/each}</span></span>
    {#if hasDelta}
      <span class="metric-delta" class:good={deltaGood} class:bad={deltaBad} title={deltaTitle}>
        {deltaStr}{#if deltaLabel}<span class="sr-only"> {deltaLabel}</span>{/if}
      </span>
    {/if}
  </span>
  <!-- The truncation rail below needs an escape hatch — but only when the
       rail actually cut something. See `railTitle` above. -->
  {#if sub}<span class="metric-sub" use:railTitle={sub}>{sub}</span>{/if}
</div>

<style>
  /* VERTICAL RHYTHM. The three lines are not three equal siblings: the sub
     is a caption ON the figure, the label is a caption ABOVE it. A uniform
     8px gap made the sub read as a third independent line, and with
     line-height:1 on both label and value the optical gap above the number
     was already visually larger than the one below it — so the number sat
     low in its own block. 8px above, 6px below, and the sub binds to the
     figure it describes. Both step with the large-display ramp because they
     are derived from --s-2, not frozen pixels. */
  .metric {
    display: flex;
    flex-direction: column;
    gap: 0;
    min-width: 0;
    /* Size container so the value can auto-step its font to the track it
       actually got — a 60px number in a 170px grid track otherwise breaks
       catastrophically (digits stacking vertically). */
    container-type: inline-size;
    --value-color: var(--ink-0);
    --tone-dot: transparent;
  }
  /* Chroma diet (2026-07-08): the VALUE is always ink — four huge numbers
     in four candy colors side-by-side read as a toy, not an instrument.
     Tone survives as a small dot on the label; the delta chip and the sub
     line carry the rest of the meaning. */
  /* --accent, not --cwc-cobalt-2 — same convergence as Panel's tone seam and
     the SegmentedTabs indicator. One accent blue in the room; cobalt-2 is the
     focus ring's luminance step and nothing else. */
  .metric[data-tone="cobalt"]   { --tone-dot: var(--accent); }
  .metric[data-tone="gold"]     { --tone-dot: var(--cwc-gold); }
  .metric[data-tone="positive"] { --tone-dot: var(--positive); }
  .metric[data-tone="negative"] { --tone-dot: var(--negative); }
  /* Negative USED to tint its sub line coral as well ("9 awaiting payment",
     "3 never contacted", "3 invoices" all rendered in red). It was the only
     tone that did — gold and positive kept a coloured dot over ink words — so
     the one tone meant to read as calm and serious read loudest, and said its
     meaning twice. The dot on the label already carries it. Words stay ink,
     the same as every other tone. */

  /* Small sentence-case label — the quiet caption above the hero number.
     Token-sized so it scales with the large-display ramps. */
  .metric-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: 0.01em;
    text-transform: none;
    color: var(--ink-3);
    line-height: 1;
    /* Truncation rail, not a mid-phrase wrap: in a narrow bento track
       "Revenue collected" was breaking across two lines and shoving the
       headline number down out of alignment with its neighbours. */
    min-width: 0;
    max-width: 100%;
  }
  .metric-label-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* THE TONE DOT. 6px, solid, no ring, no halo — this is the canonical shape
     for "colour as meaning" in the app, and StatusPill's `.sp-dot` and
     EmptyState's `.es-dot` are now drawn to match it exactly. (Section.svelte
     still draws a 7px dot with a 1px ring and a 10px glow; that component has
     no call sites — see the deferred list.) */
  .metric-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--tone-dot);
    flex: none;
  }
  .metric[data-tone="neutral"] .metric-dot { display: none; }

  .metric-row {
    display: flex;
    align-items: baseline;
    gap: var(--s-3);
    margin-top: var(--s-2);
    min-width: 0;
    /* Chip drops under the number when the track is tight — the number gets
       the full track width instead of being squeezed into overflow. */
    flex-wrap: wrap;
    row-gap: 4px;
  }

  /* BIG value — Geist display, tight negative tracking, tabular nums so money
     and counts align crisply. This is the visual anchor. */
  .metric-value {
    font-family: var(--font-display);
    font-size: var(--t-4xl);
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1;
    color: var(--value-color);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
    min-width: 0;
    /* NEVER wrap a number — a mid-digit break ("$44,9<br>83") is worse than
       any overflow. The container steps below shrink the font to fit the
       track instead. (overflow-wrap:anywhere was stacking digits vertically
       in narrow grid tracks.) */
    white-space: nowrap;
  }
  .metric-value.mono {
    font-family: var(--font-mono);
    letter-spacing: -0.01em;
  }
  /* THE NUMBER IS THE ONE THING A PERSON COPIES OUT OF THIS COMPONENT — an
     invoice total pasted into a text, an owed figure pasted into a note. The
     odometer renders it twice: once off-screen for screen readers, once as
     per-character spans for the eye. `.sr-only` is a clip-rect recipe, and
     clipped text is still part of a selection — so selecting "$11,074" and
     hitting copy pasted "$11,074$11,074". (This is the same mechanism that
     puts "Skip to content" at the top of anything you copy off a web page.)
     Excluding the hidden twin from selection leaves exactly one copy on the
     clipboard and changes nothing that is rendered or announced. */
  .metric-value .sr-only {
    -webkit-user-select: none;
    user-select: none;
  }

  /* Odometer roll — remounted (changed) characters slide up-in. Gated: the
     animation only exists once .rolled is set (first live change), so mount
     renders perfectly still. Spaces survive via white-space: pre. */
  .mv-chars { display: inline; }
  .mv-ch {
    display: inline-block;
    white-space: pre;
  }
  .metric-value.rolled .mv-ch {
    animation: mv-roll var(--d-norm) var(--ease-out);
  }
  @keyframes mv-roll {
    from { opacity: 0; transform: translateY(0.45em); }
    to   { opacity: 1; transform: translateY(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .metric-value.rolled .mv-ch { animation: none; }
  }

  /* Auto-fit the hero number to whatever track the layout actually gave us.
     Steps chosen so 7 chars + delta chip fit at each breakpoint. Every step
     is a RUNG OF THE RAMP (4xl → 3xl → 2xl → xl → lg), not a hand-picked
     pixel: the last two used to be raw 26px/21px, which meant that on the
     large-display breakpoints the first three steps grew ~24% and the last
     two stayed frozen — so a narrow metric on a 2560px monitor could render
     its number SMALLER than the same metric one track wider. */
  @container (max-width: 340px) {
    .metric-value { font-size: var(--t-3xl); }
  }
  @container (max-width: 250px) {
    .metric-value { font-size: var(--t-2xl); }
  }
  @container (max-width: 190px) {
    .metric-value { font-size: var(--t-xl); }
  }
  @container (max-width: 148px) {
    .metric-value { font-size: var(--t-lg); }
  }
  /* The bottom rung. Above this the ramp stopped at --t-lg (19px), which a
     7-glyph money figure ("$44,983") still overruns inside a ~118px track —
     and a 4-across metric row on a 375px phone lands exactly there. */
  @container (max-width: 118px) {
    .metric-value { font-size: var(--t-md); }
  }

  /* Delta — signed % vs prior, as words: an arrow and a figure in ink, and
     a 6px dot when the move is good or bad. It was a pill — green-filled,
     green-ringed, green-lettered on a good move — sitting under a headline
     number that the grammar keeps ink. The dot is the tone; the sign is the
     direction; nothing else is coloured. */
  .metric-delta {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    line-height: 1.1;
    padding: 3px 0;
    font-variant-numeric: tabular-nums;
    color: var(--ink-2);
    background: none;
    border: none;
  }
  /* .good / .bad, not .up / .down — the sign already carries direction, and
     on a `deltaInvert` metric (overdue, outstanding) the two disagree. Naming
     the colour classes after direction is what let a 30% rise in unpaid money
     render in revenue green. */
  .metric-delta.good::before,
  .metric-delta.bad::before {
    content: '';
    width: 6px; height: 6px; border-radius: 50%;
    flex: none;
    margin-right: 1px;
  }
  .metric-delta.good::before { background: var(--positive); }
  .metric-delta.bad::before  { background: var(--negative); }

  .metric-sub {
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-3);
    letter-spacing: 0;
    margin-top: calc(var(--s-2) * 0.75);
    /* Wrap discipline: the sub is a dot-separated fact phrase ("3 jobs ·
       2 crew · 0/3 done"). Breaking it mid-phrase across two lines reads
       broken, not designed — measured happening at 375px on Jobs and
       Clients. It truncates on a rail instead; the title attr on the
       metric (where present) carries the full text. */
    display: block;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Phones: recover the sub instead of cutting it. The rail above was chosen
     because a mid-phrase break reads broken — but at 375px the Jobs sub
     ('8 jobs · 3 crew · 5/8 done') needs ~180px at the phone ramp against
     ~147px of measure in a 1fr/1fr quartet cell, so the rail was eating the
     crew count on the money card and offering only a hover tooltip to get it
     back. A two-line clamp recovers the whole string and still refuses to
     grow a ragged cell on anything longer. Both quartet cells equalize on the
     taller one, so nothing moves sideways. railTitle stays: it drops the
     title the moment nothing is clipped. */
  @media (max-width: 560px) {
    .metric-sub {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      white-space: normal;
      overflow: hidden;
      text-overflow: clip;
      line-height: 1.3;
    }
  }

  /* Fallback ONLY for engines without container queries — otherwise the
     @container steps above own the sizing (this used to override them,
     forcing 46px into 124px tracks on phones → overflow). */
  @supports not (container-type: inline-size) {
    @media (max-width: 560px) {
      .metric-value { font-size: var(--t-3xl); }
    }
  }
</style>
