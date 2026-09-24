<script>
  import Skeleton from './Skeleton.svelte';
  import { isOnline, onNetChange } from './firestore.js';

  // This is the app's ONLY loading surface — it stands in for the boot
  // splash, the first data load, and a route chunk still in flight. Two
  // things make a skeleton worth shipping, and it used to have neither:
  //
  //  1. IT MUST BE THE SAME SHAPE AS WHAT REPLACES IT. This file used to
  //     draw a flex column of four bordered KPI boxes, one wide strip and
  //     one panel — a layout the dashboard has not had since it became a
  //     bento. Every boot ended in a full-page reflow. It now mirrors the
  //     real grid cell for cell: command band (hero + trend) → the open
  //     metric quartet → 8-col schedule + 4-col rail → two 6-col panels.
  //     Same `.bento` grid, same `[data-span]` values, same breakpoints, so
  //     the shapes land where the content lands.
  //
  //  2. IT MUST NOT LIE. Shimmer bars alone are a lie of omission on rural
  //     cell: they animate forever and imply progress that isn't happening.
  //     So the skeleton states its own condition out loud — loading,
  //     offline, or taking too long. That line sits exactly where the real
  //     dashboard's greeting eyebrow sits, so it is replaced in place rather
  //     than removed, and the band below it never shifts.
  let { label = 'Loading your data' } = $props();

  // Seeded synchronously so an offline boot never flashes "Loading your
  // data…" for a frame before correcting itself.
  let offline = $state(!isOnline());
  let slow = $state(false);

  $effect(() => {
    // onNetChange also fires immediately with the current status. Both the
    // listener and the timer are torn down together — this component mounts
    // and unmounts on every route change.
    const stopNet = onNetChange((s) => { offline = !s.online; });
    const t = setTimeout(() => { slow = true; }, 6000);
    return () => { stopNet(); clearTimeout(t); };
  });

  const status = $derived(
    offline ? { tone: 'offline', text: "You're offline — this fills in as soon as you have signal." }
    : slow  ? { tone: 'slow',    text: 'Still loading — the connection looks weak.' }
    :         { tone: 'normal',  text: label + '…' }
  );
</script>

<!-- `.bento` and `[data-span]` are global (app.css) — the same grid the real
     Dashboard renders into, not a lookalike. aria-busy sits on the grid; the
     one honest line below carries role="status" itself, because aria-busy on
     an ancestor live region would hold that announcement back. -->
<div class="bento dash-skel" aria-busy="true">

  <!-- ── Command band (span 12) ──────────────────────────────────────────
       Hero on the left at ~34%, its own 7-day ledger on the right behind a
       vertical hairline. Heights are the real ones: 58px money display, and
       a 76px seven-cell ledger — the live band has no chart in it. -->
  <div class="skel-band" data-span="12">
    <div class="skel-band-main">
      <!-- The status line occupies the greeting eyebrow's slot. It is the
           only thing on this screen that is not a placeholder, and when the
           data lands the greeting takes exactly this position. -->
      <!-- aria-busy="false" is load-bearing, not noise: `aria-busy="true"`
           on an ancestor tells assistive tech to hold announcements for the
           whole subtree until it clears, which would have swallowed the one
           line on this screen that has something to say — including "you're
           offline", the message a crew member on a driveway most needs. The
           attribute re-enables this branch explicitly. -->
      <p class="skel-status" role="status" aria-busy="false" data-tone={status.tone}>
        <span class="skel-dot" aria-hidden="true"></span>
        {status.text}
      </p>
      <div class="skel-hero" aria-hidden="true">
        <Skeleton h="12px" w="120px" />
        <div class="sp-12"></div>
        <!-- The money block tracks .cb-money's own responsive step
             (clamp(34px, 11vw, 46px) under 720px) rather than a media query:
             Skeleton writes h/w as inline styles, which a stylesheet rule in
             this file could never win against. -->
        <Skeleton h="clamp(42px, 11vw, 52px)" w="min(270px, 76%)" r="var(--r-md)" />
        <div class="sp-14"></div>
        <Skeleton h="12px" w="min(330px, 92%)" />
      </div>
    </div>
    <div class="skel-band-side" aria-hidden="true">
      <Skeleton h="11px" w="150px" />
      <ol class="skel-cells">
        {#each [0, 1, 2, 3, 4, 5, 6] as c (c)}
          <li>
            <Skeleton h="10px" w="70%" />
            <Skeleton h="14px" w="80%" />
          </li>
        {/each}
      </ol>
    </div>
  </div>

  <!-- ── The metric quartet (span 12) ────────────────────────────────────
       Four numbers as ONE hairline-divided open row — NOT four cards. The
       old skeleton drew bordered, filled boxes here, which is the single
       biggest reason the hand-off flashed. -->
  <div class="skel-metrics" data-span="12" aria-hidden="true">
    {#each [0, 1, 2, 3] as i (i)}
      <div class="skel-metric">
        <Skeleton h="10px" w="62%" />
        <Skeleton h="26px" w="78%" r="var(--r-sm)" />
        <Skeleton h="10px" w="44%" />
      </div>
    {/each}
  </div>

  <!-- ── Today's schedule (span 8) ───────────────────────────────────────
       An OPEN SECTION — a neutral-tone Panel, which since the CARBON editorial
       pass means no fill, no border, no radius, no padding: just a header
       with a hairline rule under it. (This comment used to say "this one IS
       a card", and the CSS drew one; neither had been true since Panel
       changed underneath it.) Week strip, weather strip, then job rows. -->
  <div class="skel-panel" data-span="8" aria-hidden="true">
    <div class="skel-phead">
      <div class="skel-phead-main">
        <Skeleton h="10px" w="110px" />
        <Skeleton h="16px" w="70px" />
      </div>
      <Skeleton h="12px" w="80px" />
    </div>
    <!-- Fourteen, not seven: WeekStrip builds a 14-day strip, which on a
         phone becomes a 56px-per-cell scroller. Seven wide cells handing off
         to fourteen narrow ones was a visible re-tile on every boot. -->
    <div class="skel-week">
      {#each [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] as d (d)}
        <Skeleton h="54px" w="100%" r="var(--r-md)" />
      {/each}
    </div>
    <Skeleton h="40px" w="100%" r="var(--r-md)" />
    <ul class="skel-rows">
      {#each [0, 1, 2, 3] as r (r)}
        <li class="skel-row">
          <Skeleton h="12px" w="46px" />
          <span class="skel-stack">
            <Skeleton h="12px" w="52%" />
            <Skeleton h="9px" w="34%" />
          </span>
          <Skeleton h="12px" w="62px" />
        </li>
      {/each}
    </ul>
  </div>

  <!-- ── Needs attention rail (span 4) ───────────────────────────────────
       Open section, hairline-ruled rows, 46px each — no panel fill, because
       the live rail has none. -->
  <div class="skel-rail" data-span="4" aria-hidden="true">
    <div class="skel-rail-head">
      <Skeleton h="10px" w="120px" />
      <Skeleton h="10px" w="48px" />
    </div>
    {#each [0, 1, 2, 3] as r (r)}
      <div class="skel-rail-row">
        <span class="skel-tone-dot"></span>
        <Skeleton h="11px" w="86px" />
        <Skeleton h="11px" w="100%" />
        <Skeleton h="12px" w="56px" />
      </div>
    {/each}
  </div>

  <!-- ── Two half-width panels (span 6 each) ─────────────────────────────
       Outstanding invoices + Recent activity. -->
  {#each [0, 1] as p (p)}
    <div class="skel-panel" data-span="6" aria-hidden="true">
      <div class="skel-phead">
        <div class="skel-phead-main">
          <Skeleton h="10px" w="120px" />
          <Skeleton h="16px" w="64px" />
        </div>
        <Skeleton h="12px" w="72px" />
      </div>
      <ul class="skel-rows">
        {#each [0, 1, 2, 3] as r (r)}
          <li class="skel-row skel-row-slim">
            <span class="skel-tone-dot"></span>
            <span class="skel-stack">
              <Skeleton h="11px" w="58%" />
              <Skeleton h="9px" w="30%" />
            </span>
            <Skeleton h="11px" w="54px" />
          </li>
        {/each}
      </ul>
    </div>
  {/each}
</div>

<style>
  /* The boot splash renders this OUTSIDE the Shell, where `.main`'s page
     padding doesn't exist — the skeleton used to sit flush against the
     viewport edge for the first second of every cold start, then jump inward
     the moment the Shell mounted. Pad only in that case. */
  :global(.boot-splash) .dash-skel {
    max-width: var(--content-max);
    margin: 0 auto;
    padding: var(--s-5) var(--s-6) var(--s-9);
  }

  /* NOTHING HERE IS CONTENT. Every box on this screen is a placeholder for
     data that has not arrived; the one real sentence is a status message.
     A drag on a slow boot — and a slow boot is exactly when a person fidgets
     with the screen — used to paint a selection highlight across a field of
     shimmer bars, which is the app looking broken at the precise moment it
     is asking for patience. It also means a long-press on a phone can't
     summon the iOS text loupe over a rectangle. */
  .dash-skel {
    -webkit-user-select: none;
    user-select: none;
  }
  @media (max-width: 720px) {
    :global(.boot-splash) .dash-skel { padding: var(--s-4) var(--s-4) var(--s-8); }
  }

  /* ── Command band — mirrors .command-band ─────────────────────────────
     flex, align-end, s-7 gap, closing hairline. */
  .skel-band {
    display: flex;
    align-items: flex-end;
    gap: var(--s-7);
    padding: var(--s-4) var(--s-2) var(--s-6);
    border-bottom: 1px solid var(--panel-line);
    min-width: 0;
  }
  .skel-band-main {
    flex: 0 1 clamp(300px, 34%, 520px);
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .skel-band-side {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    flex: 1 1 auto;
    min-width: 0;
    padding-left: var(--s-7);
    border-left: 1px solid var(--line);
  }
  /* Sentence case, label scale, ink-3 — this is a label, not a headline.
     Bottom margin matches .cb-eyebrow-row's, so the hero block below starts
     on the same baseline the greeting hands off to. */
  .skel-status {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    margin: 0 0 var(--s-6);
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.3;
  }
  /* Tone as a dot, never as a wash. */
  .skel-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-4);
  }
  .skel-status[data-tone="offline"] { color: var(--ink-2); }
  .skel-status[data-tone="offline"] .skel-dot { background: var(--red); }
  .skel-status[data-tone="slow"]    { color: var(--ink-2); }
  .skel-status[data-tone="slow"] .skel-dot { background: var(--amber); }

  .skel-hero { display: flex; flex-direction: column; }
  .sp-12 { height: 12px; }
  .sp-14 { height: 14px; }

  /* THE SEVEN-CELL LEDGER. This used to be `.skel-chart` — a 116px well
     standing in for a chart, and the live band has not held one since the
     dot ledger landed (Dashboard's `.week-cells`, min-height 76px, seven
     hairline-split tracks each carrying a day label over a figure). A boot
     that draws a 116px rectangle and hands off to a 76px ruled row is the
     reflow this file exists to prevent. Same geometry as the real thing. */
  .skel-cells {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    min-height: 76px;
  }
  .skel-cells li {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 6px;
    min-width: 0;
    padding: var(--s-2) var(--s-3);
  }
  .skel-cells li:first-child { padding-left: 0; }
  .skel-cells li + li { border-left: 1px solid var(--line); }

  /* ── Metric quartet — mirrors .cmd-metrics / .cmd-metric ──────────────
     Transparent cells with hairline separators. No borders, no fills. */
  .skel-metrics {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--s-2);
    min-width: 0;
  }
  .skel-metric {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: var(--s-3) var(--s-4);
    position: relative;
    min-width: 0;
  }
  .skel-metric + .skel-metric::before {
    content: '';
    position: absolute;
    left: calc(var(--s-2) * -0.5);
    top: 12%;
    bottom: 12%;
    width: 1px;
    background: var(--panel-line);
  }

  /* ── Panels — mirrors the .panel primitive ─────────────────────────────
     OPEN SECTIONS, NOT CARDS. This block used to draw a filled, bordered,
     14px-radius, --s-5-padded, shadowed card for all three of the
     dashboard's panels. All three (`.dash-schedule`, `.dash-ar`,
     `.dash-activity` — Dashboard.svelte:988/1178/1279) are neutral-tone
     Panels, and a neutral Panel has been an open section since the CARBON
     editorial pass: `background: none; border: none; border-radius: 0;
     padding: 0; box-shadow: none`, with a single hairline rule under the
     header (Panel.svelte:107-125). So the boot skeleton was promising three
     boxes that never arrive — every cold start of the app's primary screen
     ended with the surfaces losing their fill, their edge and 20px of
     padding at once, which is the exact full-page reflow this file's own
     opening comment exists to eliminate.

     What survives from the card is the layout: a flex column at the panel
     gap, which is what `.panel-body` is. */
  .skel-panel {
    display: flex;
    flex-direction: column;
    gap: var(--s-4);
    min-width: 0;
  }
  /* Panel's own section-rule geometry: flex-start (its `.panel-head` is
     `align-items: flex-start`, and `.phead-meta` sits flex-start in ten of
     the eleven headers in the app) and a --s-3 pad above the hairline, not
     --s-4. Both were off by one step from the thing they stand in for. */
  .skel-phead {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--s-3);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .skel-phead-main { display: flex; flex-direction: column; gap: var(--s-2); min-width: 0; }

  .skel-week {
    display: grid;
    grid-template-columns: repeat(14, minmax(0, 1fr));
    gap: var(--s-2);
  }

  .skel-rows { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }
  /* JobRow's own tracks (58px time gutter, name column, right-aligned money)
     and NO AVATAR — the live row has never drawn one, so the skeleton was
     reserving a 30px circle that always vanished on hand-off. The two
     half-width panels below stand in for the invoice and activity lists,
     whose leading mark is a tone dot. */
  .skel-row {
    display: grid;
    grid-template-columns: 58px minmax(0, 1fr) 84px;
    align-items: center;
    gap: var(--s-3);
    min-height: 56px;
    padding: var(--s-2) 0;
    border-bottom: 1px solid var(--line);
  }
  .skel-row-slim {
    grid-template-columns: 21px minmax(0, 1fr) 62px;
    min-height: 46px;
  }
  .skel-row:last-child { border-bottom: none; }
  .skel-stack { min-width: 0; display: flex; flex-direction: column; gap: 7px; }

  /* ── Needs-attention rail — mirrors .insight-rail ─────────────────────
     Open column, no panel fill, 46px hairline-ruled rows. */
  .skel-rail { display: flex; flex-direction: column; min-width: 0; }
  .skel-rail-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .skel-rail-row {
    display: grid;
    grid-template-columns: 6px auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 0 var(--s-3);
    min-height: 46px;
    padding: var(--s-3) var(--s-2);
    margin: 0 calc(-1 * var(--s-2));
    border-bottom: 1px solid var(--line);
  }
  .skel-rail-row:last-child { border-bottom: none; }
  .skel-tone-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4);
  }
  /* In the slim list rows the dot sits in a 21px leading track — the same
     gutter the live invoice and activity rows give their tone dot — so it
     centres there rather than hugging the left rule. In the rail the track
     IS 6px and this is a no-op. */
  .skel-row .skel-tone-dot { justify-self: center; }

  /* ── Breakpoints — the SAME steps the live dashboard takes ─────────────
     If the skeleton reflows at a different width than the page it stands in
     for, a phone gets the jump back that this rewrite exists to remove.
     .bento itself collapses every [data-span] to full width at 900px (global). */
  @media (max-width: 1240px) {
    .skel-metrics { grid-template-columns: repeat(2, 1fr); row-gap: var(--s-4); }
    .skel-metric:nth-child(odd)::before { display: none; }
  }
  @media (max-width: 1100px) {
    .skel-band { flex-direction: column; align-items: stretch; }
    .skel-band-main { flex: 0 0 auto; }
    .skel-band-side {
      width: 100%;
      padding-left: 0;
      padding-top: var(--s-5);
      border-left: none;
      border-top: 1px solid var(--line);
    }
  }
  @media (max-width: 720px) {
    .skel-band { padding: var(--s-3) 0 var(--s-5); gap: var(--s-5); }
    .skel-status { margin-bottom: var(--s-5); }
    /* The ledger keeps its seven tracks and its height on a phone — so does
       the live one — but the cells lose their side padding to fit 375px. */
    .skel-cells li { padding: var(--s-2) 4px; }
    /* WeekStrip's phone shape: 56px per cell. Clipped rather than scrollable
       — a placeholder must never invite a gesture that does nothing. */
    .skel-week {
      grid-template-columns: repeat(14, 56px);
      gap: 6px;
      overflow: hidden;
    }
  }
  @media (max-width: 560px) {
    .skel-metrics { grid-template-columns: 1fr 1fr; gap: var(--s-2) 0; }
    .skel-metric { padding: var(--s-2) var(--s-3); }
  }
</style>
