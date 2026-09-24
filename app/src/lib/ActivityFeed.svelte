<script>
  // THE AUDIT TRAIL — the surface.
  //
  // Renders a reconstructed history (see audit.js) as a scannable timeline.
  // Two shapes go in and it does not care which:
  //
  //   RICH   — an audit.js event: { at, kind, label, detail, actor,
  //            actorKnown, amount, money, tone, ref, gap }
  //   LEGACY — the shape the seven drills already pass:
  //            { at, label, sub, tone }   (sub → detail)
  //
  // ─── WHAT THE LAYOUT IS FOR ───────────────────────────────────────────
  // Three zones, left to right, because a timeline is read in that order:
  //
  //   RAIL    the spine + one tone dot. Tone is a DOT, never a fill — the
  //           row itself stays neutral so twenty rows read as one document.
  //   WHAT    the event, then who did it. The actor is on its own line and
  //           is the only bolded thing in the sub-line, because "who" is the
  //           question this component exists to answer.
  //   WHEN    the consequence — the amount for money rows — over the clock
  //           time. Right-aligned and tabular so a column of figures lines
  //           up on the decimal.
  //
  // ─── MONEY ────────────────────────────────────────────────────────────
  // A money row must answer four things without being clicked: who marked
  // it paid, when, by what method, and who is holding the cash. Method and
  // collector ride the actor line; the amount sits in a hairlined cell so a
  // payment can never be mistaken for a status change at a glance. The
  // amount stays INK — the design law is ink-first numbers, tone as dots.
  //
  // ─── HONESTY ──────────────────────────────────────────────────────────
  // A missing actor renders the word "unknown" with a dotted underline, not
  // a blank. A missing timestamp does not drop the row — it sinks to a
  // "Date unknown" bucket at the bottom. `gap` (from audit.js) renders as a
  // one-line amber note under the row: cash with no collector, a paid flag
  // with no paidAt, an edit with no editor. Those notes are the point. This
  // component never hides an event it cannot fully explain.

  import { groupByDay, sortEvents, toMs } from './audit.js';
  import { money as fmtMoney } from './format.js';

  let {
    events = [],
    emptyLabel = 'No activity yet.',
    // Day headers. Off gives a flat list with relative times ("2h ago"),
    // which is what a compact side panel wants.
    grouped = true,
    // Cap the rows and offer the rest behind one control.
    limit = null,
    ariaLabel = 'Activity timeline',
    // (event) => void. Supplying it makes every row a real 44px button.
    onselect = null
  } = $props();

  // Tone shorthands the existing callers pass (g/a/r) alongside the full
  // names. 'cobalt' and 'default' are the same thing — the accent.
  const TONE = {
    g: 'green', a: 'amber', r: 'red',
    green: 'green', amber: 'amber', red: 'red', violet: 'violet',
    cobalt: 'cobalt', default: 'cobalt', dim: 'dim'
  };

  // Timestamp parsing is audit.toMs — imported, not copied. (Firestore hands
  // back Timestamp objects; `new Date(timestamp)` on one is Invalid Date →
  // NaN, and a sort over NaN pairs preserved whatever order the caller built
  // — right times printed beside rows in the wrong order. audit.js owns that
  // fix, and this file must never grow a second copy that can drift from it.)

  function clock(ms) {
    if (!Number.isFinite(ms)) return '';
    return new Date(ms).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  }

  function ago(ms) {
    if (!Number.isFinite(ms)) return '';
    const diff = (Date.now() - ms) / 1000;
    if (diff < 60)        return Math.max(0, Math.floor(diff)) + 's ago';
    if (diff < 3600)      return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400)     return Math.floor(diff / 3600) + 'h ago';
    if (diff < 86400 * 7) return Math.floor(diff / 86400) + 'd ago';
    return new Date(ms).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function full(ms) {
    if (!Number.isFinite(ms)) return 'no timestamp on this record';
    return new Date(ms).toLocaleString('en-CA', {
      weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit'
    });
  }

  // Accept both event shapes without either caller knowing about the other.
  function normalize(e, i) {
    const ms = Number.isFinite(e?.atMs) ? e.atMs : toMs(e?.at);
    // null/undefined is "this row has no figure", NOT zero. Number(null) is
    // 0, which painted a quiet "$0" on every status row that never carried
    // an amount — and made each caller write its own null-stripping adapter.
    const amount = e?.amount == null ? NaN : Number(e.amount);
    return {
      key: e?.id || `${e?.kind || 'ev'}-${i}`,
      kind: e?.kind || 'event',
      atMs: ms,
      label: e?.label || 'Activity',
      // `sub` is what every existing caller sends; `detail` is the audit.js name.
      detail: e?.detail ?? e?.sub ?? null,
      actor: e?.actor ?? null,
      actorKnown: e?.actorKnown === true && !!String(e?.actor ?? '').trim(),
      // Only rows that explicitly declare themselves money get the money
      // treatment. An amount alone (a job's price on a "booked" row) is
      // context, not a transaction, and must not read as one.
      money: e?.money === true,
      amount: Number.isFinite(amount) ? amount : null,
      tone: TONE[e?.tone] || 'cobalt',
      ref: e?.ref || null,
      gap: e?.gap || null,
      raw: e
    };
  }

  const all = $derived.by(() =>
    sortEvents((events || []).filter(Boolean).map(normalize))
  );

  // `limit` caps what is painted; the rest is one click away rather than
  // gone. A truncated audit trail that doesn't say it was truncated is a
  // lie by omission.
  let expanded = $state(false);
  const shown = $derived.by(() => {
    const n = Number(limit);
    if (!Number.isFinite(n) || n <= 0 || expanded) return all;
    return all.slice(0, n);
  });
  const hidden = $derived(all.length - shown.length);

  const groups = $derived.by(() => grouped ? groupByDay(shown) : []);

  const isInteractive = $derived(typeof onselect === 'function');
  function pick(row) { if (isInteractive) onselect(row.raw); }
</script>

<div class="feed" role="group" aria-label={ariaLabel}>
  {#if all.length === 0}
    <p class="empty">{emptyLabel}</p>

  {:else if grouped}
    {#each groups as g (g.key)}
      <section class="day">
        <!-- Open hairline-ruled section, not a card. The rule runs the width
             of the panel and the day sits on it; that is the whole header. -->
        <header class="day-head">
          <h4 class="day-label">
            {g.label}{#if g.sub}<span class="day-year">{g.sub}</span>{/if}
          </h4>
          <span class="day-rule" aria-hidden="true"></span>
          <span class="day-meta">
            {g.events.length}
            {#if g.money !== 0}<span class="day-money num">· {fmtMoney(g.money)}</span>{/if}
          </span>
        </header>
        <ol class="rows">
          {#each g.events as row (row.key)}
            {@render eventRow(row)}
          {/each}
        </ol>
      </section>
    {/each}

  {:else}
    <ol class="rows rows-flat">
      {#each shown as row (row.key)}
        {@render eventRow(row, true)}
      {/each}
    </ol>
  {/if}

  {#if hidden > 0}
    <button type="button" class="more" onclick={() => (expanded = true)}>
      Show {hidden} earlier {hidden === 1 ? 'event' : 'events'}
    </button>
  {/if}
</div>

{#snippet eventRow(row, relative = false)}
  <li class="ev" data-tone={row.tone} data-money={row.money ? 'true' : null} data-flag={row.gap ? 'true' : null}>
    <!-- A real <button> when the row does something, a plain <div> when it
         doesn't. Not one dynamic element with a role bolted on: a div that
         only *claims* to be a button is not keyboard-reachable, and half
         the point of this feed is that the record is honest. -->
    {#if isInteractive}
      <button type="button" class="ev-inner" onclick={() => pick(row)}>
        {@render rowBody(row, relative)}
      </button>
    {:else}
      <div class="ev-inner">
        {@render rowBody(row, relative)}
      </div>
    {/if}
  </li>
{/snippet}

{#snippet rowBody(row, relative)}
  <span class="rail" aria-hidden="true"><span class="dot"></span></span>

  <span class="what">
    <span class="line">
      <span class="lbl">{row.label}</span>
      {#if row.ref}<span class="ref">{row.ref}</span>{/if}
    </span>
    <span class="who">
      {#if row.actorKnown}
        <b class="actor">{row.actor}</b>
      {:else}
        <span class="actor unknown" title="No one is stamped on this event">unknown</span>
      {/if}
      {#if row.detail}<span class="sep" aria-hidden="true">·</span><span class="detail">{row.detail}</span>{/if}
    </span>
    {#if row.gap}
      <span class="gap">{row.gap}</span>
    {/if}
  </span>

  <span class="when">
    {#if row.money && row.amount !== null}
      <span class="amt num">{fmtMoney(row.amount)}</span>
    {:else if row.amount !== null}
      <span class="amt amt-quiet num">{fmtMoney(row.amount)}</span>
    {/if}
    {#if Number.isFinite(row.atMs)}
      <time class="t" datetime={new Date(row.atMs).toISOString()} title={full(row.atMs)}>
        {relative ? ago(row.atMs) : clock(row.atMs)}
      </time>
    {:else}
      <span class="t t-none" title="No timestamp on this record">—</span>
    {/if}
  </span>
{/snippet}

<style>
  .feed { display: flex; flex-direction: column; gap: var(--s-4); }

  /* ─── Day sections — open, hairline-ruled. No cards: a day is not an
     object, it is a divider. ─────────────────────────────────────────── */
  .day { display: block; }
  .day-head {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    padding-bottom: var(--s-2);
  }
  .day-label {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-2);
    letter-spacing: 0.01em;
    white-space: nowrap;
    margin: 0;
  }
  .day-year { color: var(--ink-3); font-weight: 500; margin-left: 5px; }
  .day-rule { flex: 1; height: 1px; background: var(--line); min-width: 12px; }
  .day-meta {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 500;
    white-space: nowrap;
  }
  .day-money { color: var(--ink-2); margin-left: 2px; }

  /* ─── Rows ─────────────────────────────────────────────────────────── */
  .rows { list-style: none; margin: 0; padding: 0; position: relative; }
  /* (No spine. A 1px line threading the dots was a connector rail — the
     order of the rows and the day rules already make this a timeline.) */

  .ev { display: block; }
  .ev-inner {
    display: grid;
    grid-template-columns: 11px minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--s-3);
    width: 100%;
    padding: var(--s-2) var(--s-2) var(--s-2) 0;
    border-radius: var(--r-md);
    text-align: left;
    background: transparent;
    border: 0;
    color: inherit;
    font: inherit;
  }
  button.ev-inner {
    cursor: pointer;
    min-height: 44px;                 /* touch target, mobile-first */
    padding-left: var(--s-1);
    margin-left: calc(var(--s-1) * -1);
    transition: background var(--d-fast) var(--ease-out);
  }
  button.ev-inner:hover { background: var(--bg-3); }
  button.ev-inner:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }

  /* ─── Mark ─── one small dot per event. It is neutral unless the event is
     an exception (amber: something to check, red: something went wrong) —
     the design law's dot marks an exception, never a category. Every row
     used to wear a 2px ring in its own colour, cobalt by default, with a
     halo on money rows: twenty coloured rings down a column, which is tone
     spent on the ordinary. The amount column already says money moved. */
  .rail { display: block; padding-top: 7px; }
  .dot {
    display: block;
    width: 7px; height: 7px;
    border-radius: 50%;
    background: var(--ink-4);
    position: relative;
    z-index: 1;
  }
  .ev[data-tone="amber"]  .dot { background: var(--amber); }
  .ev[data-tone="red"]    .dot { background: var(--negative); }

  /* ─── What ─── */
  .what { display: block; min-width: 0; }
  .line {
    display: flex;
    align-items: baseline;
    gap: var(--s-2);
    min-width: 0;
  }
  .lbl {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    line-height: 1.35;
    min-width: 0;
  }
  /* Where it happened — only present on merged feeds, where a row from a
     different record needs an anchor. Truncation rail: it gives up space
     before the label does. */
  .ref {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 0 1 auto;
    min-width: 0;
  }

  /* The answer line: who, then by what means. Truncates as one string so a
     long method note can never push the actor off the row. */
  .who {
    display: flex;
    align-items: baseline;
    gap: 5px;
    margin-top: 2px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    line-height: 1.45;
    min-width: 0;
  }
  .actor { color: var(--ink-2); font-weight: 600; white-space: nowrap; flex: 0 0 auto; }
  /* Missing, not blank. The dotted underline says "this is a hole in the
     record", so it can't be misread as a crew member actually called
     "unknown". */
  .unknown {
    color: var(--ink-3);
    font-weight: 500;
    border-bottom: 1px dotted var(--line-3);
  }
  .sep { color: var(--ink-4); flex: 0 0 auto; }
  .detail {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* The honesty line. Amber because it is a gap in the record, and gaps in
     an audit trail are worth one dot of attention — never a whole row of
     colour. */
  .gap {
    display: block;
    margin-top: 3px;
    font-size: var(--t-xs);
    color: var(--amber);
    line-height: 1.4;
  }

  /* ─── When ─── the consequence, right-aligned. */
  .when {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
    padding-top: 1px;
    white-space: nowrap;
  }
  /* Money amounts are INK, not green — the law is ink-first numbers, tone
     as dots. The hairlined cell is what makes them unmistakable. */
  .amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    padding: 2px 7px;
    border-radius: var(--r-sm);
    background: var(--bg-3);
    border: 1px solid var(--line);
  }
  /* An amount that is context rather than a transaction — a job's price on
     a "booked" row — stays flat and quiet. */
  .amt-quiet {
    background: transparent;
    border-color: transparent;
    color: var(--ink-2);
    font-weight: 500;
    padding: 2px 0;
  }
  .t { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; }
  .t-none { color: var(--ink-4); }

  /* ─── Chrome ─── */
  .more {
    align-self: flex-start;
    min-height: 44px;
    padding: 0 var(--s-3);
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--accent);
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .more:hover { background: var(--bg-3); border-color: var(--line-2); }
  .more:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  /* Not italic. Nothing else in the app italicises an empty state, and the
     odd one out reads as a different app's component. */
  .empty {
    color: var(--ink-3);
    font-size: var(--t-sm);
    padding: var(--s-4) 0;
    margin: 0;
  }

  /* ─── 375px ─── The amount and the clock stop competing with the label
     for the same 320 usable pixels: they drop to their own line under the
     body, still right-aligned, still tabular. */
  @media (max-width: 400px) {
    .ev-inner {
      grid-template-columns: 11px minmax(0, 1fr);
      gap: var(--s-2) var(--s-3);
    }
    .when {
      grid-column: 2;
      flex-direction: row;
      align-items: baseline;
      justify-content: flex-start;
      gap: var(--s-2);
      margin-top: 3px;
    }
    .amt { font-size: var(--t-xs); }
  }

  @media (prefers-reduced-motion: reduce) {
    button.ev-inner, .more { transition: none; }
  }
</style>
