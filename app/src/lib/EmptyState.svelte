<script module>
  // ─── ONE DEFINITION OF "BRAND NEW" ─────────────────────────────────────
  // `kind="day-one"` is chosen from WORKSPACE-wide emptiness, never from the
  // length of the list in front of you (see THE WEIGHT CONTRACT below). That
  // rule only holds if every surface asks the same question, so the question
  // lives here, next to the kind it selects, instead of being retyped as a
  // three-way `store` test in eight routes that then drift apart.
  //
  //   const dayOne = $derived(isDayOne(store));
  //
  // It takes the store rather than importing it: this component stays a leaf
  // with no data dependency, and the call site keeps its own reactivity — the
  // three array reads happen inside the caller's `$derived`, so it re-runs the
  // moment the first client lands.
  //
  // Deliberately the SAME predicate `Onboarding.svelte`'s `emptyBook` uses. No
  // clients AND no jobs AND no invoices: a book with any one of the three is a
  // business that has started, and a business that has started does not want a
  // tutorial on a list that happens to be empty this morning. Defensive about
  // shape because it is also called before the first snapshot lands, when the
  // arrays can legitimately be undefined.
  export function isDayOne(s) {
    if (!s) return false;
    const n = (a) => (Array.isArray(a) ? a.length : 0);
    return n(s.clients) === 0 && n(s.jobs) === 0 && n(s.invoices) === 0;
  }
</script>

<script>
  // Shared empty-state block. One crafted look for every "nothing here yet"
  // moment — mark + title + hint + up to two actions. Pages used to roll
  // their own `.empty` div; this keeps them consistent and lets an empty
  // view offer an action (Clear filter, New client…) instead of dead-ending.
  //
  // THE COPY CONTRACT — an empty state has three jobs, in this order:
  //   title  → WHAT this list is, and that it is empty. Name the thing:
  //            "No clients in your book yet", not "Nothing to show".
  //   hint   → WHY it's empty, in one plain sentence. A first-run empty
  //            ("Add your first client…") and a filtered-to-nothing empty
  //            ("Nobody carries this tag right now.") are different states
  //            and must not share a sentence.
  //   action → THE ONE thing that fills it. If the view is empty because of
  //            a filter, the action clears the filter — it does not create a
  //            record the user did not ask for.
  // No apologies, no "Oops", no exclamation marks. An empty list is a normal
  // thing for a business to see, not an error the app is embarrassed about.
  //
  // THE WEIGHT CONTRACT (`kind`) — the three empties are not the same event
  // and must not carry the same visual cost:
  //   'first-run' → nothing exists YET. This is the one that deserves the
  //                 52px mark: it is a permanent-feeling state and the CTA
  //                 next to it is the whole product. (default)
  //   'day-one'   → the whole WORKSPACE is new, not just this list. Same mark
  //                 and same air as first-run, but it may carry `steps`: the
  //                 two or three moves that fill this surface, in order. See
  //                 THE DAY-ONE CONTRACT below — this is a different event
  //                 from "this one list happens to be empty" and the copy has
  //                 a different job (teach the sequence, not apologise for a
  //                 gap). Chosen by the CALLER from workspace-wide emptiness
  //                 (no clients AND no jobs AND no invoices), never from the
  //                 length of the list in front of it.
  //   'filtered'  → a transient consequence of a control the user is holding
  //                 right now. It gets NO monument — a 16px inline glyph on
  //                 the title line and half the padding. A big illustrated
  //                 tile every time a search misses is visual shouting.
  //   'waiting'   → nothing here yet, and THE PERSON LOOKING IS NOT THE ONE
  //                 WHO FILLS IT. A crew member's pay page on day one is
  //                 empty because the owner has not booked anything — there
  //                 is no honest button to give them, and "Add your first
  //                 job" would be a button they are not allowed to press.
  //                 So this is the one "nothing yet" kind that requires no
  //                 action, and it is styled as the quiet statement it is
  //                 (inline glyph, filtered padding) rather than a monument
  //                 to a CTA that does not exist. Say what will fill it and
  //                 who fills it; then get out of the way.
  //   'clear'     → good news: nothing owed, inbox zero, nothing overdue.
  //                 A green dot instead of a mark. Tone as a dot, never a
  //                 wash — the same vocabulary the rest of the app uses.
  //   'error'     → the list is empty because the app FAILED to fill it. A
  //                 red dot, and the action is a retry, not a create. This
  //                 was the missing fourth state: a failed load rendered as
  //                 "No clients in your book yet" with a "New client" button,
  //                 which tells the user their data is gone and invites them
  //                 to re-enter it. Same block, opposite meaning.
  //
  // THE DAY-ONE CONTRACT — on the first session of a new workspace EVERY
  // surface in the app is empty at once. That is the session that decides
  // whether a trial converts, and the copy that serves a five-year-old book
  // ("No invoices yet.") serves it badly: it reports a gap without saying
  // what closes it. A day-one empty has one extra job on top of the three
  // above — it TEACHES the sequence:
  //   `steps` → the two or three moves, IN ORDER, that put the first row on
  //             this surface, written as things the operator does, not
  //             features the app has. "Add a client" · "Book them a job" ·
  //             "Mark it done — the invoice writes itself." Three is the
  //             ceiling: past three it stops being a nudge and becomes a
  //             manual nobody reads. Steps are a LIST, so they are left-
  //             aligned inside the centred block — centred bullet text is
  //             the classic empty-state legibility mistake.
  //   `footnote` → the quiet reassurance under the button. This is where the
  //             covenant gets said out loud on the surfaces that touch a
  //             customer ("Nothing is sent until you press send."), and
  //             where a first action can be honest about its cost.
  // Neither prop is day-one-only — but neither should be reached for on a
  // list that is empty for an ordinary reason. A working operator who
  // filters a list to nothing does not need a tutorial.
  //
  // ACTIONS — pass `onaction` for a button (mutates, opens a modal, clears a
  // filter) or `actionHref` for a link (navigates). A destination is a LINK:
  // middle-click, cmd-click and "copy link" all work, and a screen reader
  // announces it as a link rather than a button that lies. `secondary*` is
  // the same pair again for the second, quieter move.
  //
  // On day one the primary action is often NOT this surface's own verb. Jobs
  // is empty on day one because there are no clients yet, so the honest
  // primary is "Add your first client" and "Open the calendar" is the
  // secondary. An empty state that offers a button which opens a form the
  // operator cannot yet complete is a dead end wearing a CTA.
  import Icon from './Icon.svelte';
  // Module-scoped so the dev audit below speaks ONCE per offending empty
  // state, not once per mount — a list that empties and refills on every
  // keystroke would otherwise bury the console.
  const warned = new Set();
  let {
    icon = 'inbox',
    // Honest fallback. A titleless empty state renders as a bare mark and
    // announces nothing to the live region — the screen just goes quiet,
    // which is the exact failure this component exists to fix.
    title = 'Nothing here yet',
    hint = '',
    kind = 'first-run',
    compact = false,
    actionLabel = '',
    onaction = null,
    actionHref = '',
    secondaryLabel = '',
    onsecondary = null,
    secondaryHref = '',
    // Day-one teaching. Array of short strings (blank/non-string entries are
    // dropped, so `steps={[a, b, maybeC]}` is safe without a filter at the
    // call site). Capped at three — see THE DAY-ONE CONTRACT. Default [] so
    // every existing call site renders byte-identically.
    steps = [],
    // One quiet line under the actions. Where the covenant gets said.
    footnote = '',
    // Opt out of the live announcement where the PAGE already announces the
    // same fact (a panel header that reads "0 quotes" is the same sentence).
    // Two live regions saying the same thing is worse than one.
    announce = true
  } = $props();

  // A filtered-empty is a consequence of a control the user is holding, so
  // the glyph rides the title line. The two "nothing exists yet" kinds get
  // the mark.
  const showMark = $derived(kind === 'first-run' || kind === 'day-one');
  const inlineGlyph = $derived(kind === 'filtered' || kind === 'waiting');
  const showDot = $derived(kind === 'clear' || kind === 'error');
  const hasPrimary = $derived(!!actionLabel && (!!onaction || !!actionHref));
  const hasSecondary = $derived(!!secondaryLabel && (!!onsecondary || !!secondaryHref));

  // Normalised in ONE place so the markup never has to guard. A caller
  // assembling steps conditionally (`[a, isAdmin && b]`) hands us falsey
  // holes; those are dropped rather than rendered as empty <li> gaps that
  // still take a number. The cap is a design rule, enforced here so it
  // cannot be talked out of at a call site.
  const stepList = $derived(
    (Array.isArray(steps) ? steps : [])
      .map((s) => (typeof s === 'string' ? s.trim() : ''))
      .filter(Boolean)
      .slice(0, 3)
  );

  // An error must announce assertively — it is not the polite "here is what
  // you asked for, and it is nothing", it is "the thing you asked for did
  // not arrive". Everything else stays polite.
  const liveRole = $derived(!announce ? undefined : kind === 'error' ? 'alert' : 'status');

  // ─── THE FINISHED-APP CHECK ────────────────────────────────────────────
  // The single highest-leverage rule in this component is not a style: a
  // first-run empty state that names a thing and does NOT offer the button
  // that creates it is a dead end, and dead ends are what make an app feel
  // half-built. That rule cannot be enforced by the component (the action
  // belongs to the caller) — so it is enforced at the callers, in dev, by
  // name. Silent in the built app; same posture as Icon's unknown-name warn.
  const KINDS = new Set(['first-run', 'day-one', 'filtered', 'waiting', 'clear', 'error']);
  $effect(() => {
    if (!import.meta.env?.DEV) return;
    const seen = `${kind}:${title}`;
    if (warned.has(seen)) return;
    warned.add(seen);
    // A typo'd kind renders as a bare title with no mark, no glyph and no
    // dot — silently the WEAKEST of the five, and it looks deliberate.
    if (!KINDS.has(kind)) {
      console.warn(
        `[EmptyState] unknown kind "${kind}" on "${title}". Known kinds: ` +
        `${[...KINDS].join(', ')}.`
      );
    }
    if ((kind === 'first-run' || kind === 'day-one') && !hasPrimary) {
      console.warn(
        `[EmptyState] ${kind} empty "${title}" offers no action. A ${kind} ` +
        `empty names what would fill the list AND offers the one thing that ` +
        `fills it — pass actionLabel + onaction/actionHref, or use ` +
        `kind="clear" if this is good news rather than a starting point.`
      );
    }
    if (kind === 'error' && !hasPrimary) {
      console.warn(`[EmptyState] error empty "${title}" offers no retry.`);
    }
    // THE SHRUG. `title` has a fallback so a titleless block still announces
    // something (see the prop) — but "Nothing here yet", full stop, is the
    // exact copy the contract at the top of this file rules out: it names
    // nothing, so it teaches nothing. Reaching the fallback means a call site
    // forgot the one string that says WHAT is empty. All 39 call sites pass a
    // title today; this is what keeps the fortieth from not bothering.
    if (title === 'Nothing here yet') {
      console.warn(
        `[EmptyState] a ${kind} empty fell back to the default title. Name the ` +
        `thing — "No clients in your book yet", not "Nothing here yet".`
      );
    }
    // A monument with a button and no sentence. The three jobs of an empty
    // state are title / hint / action, and the hint is the one that says why
    // it is empty and what closes it — a 52px mark over a bare heading and a
    // CTA is a call to action with the reason left out.
    if ((kind === 'first-run' || kind === 'day-one') && !hint && !stepList.length) {
      console.warn(
        `[EmptyState] ${kind} empty "${title}" has no hint and no steps. Say in ` +
        `one plain sentence why it is empty and what fills it.`
      );
    }
    // THE CAP IS SILENT, AND SILENCE IS THE PROBLEM. `.slice(0, 3)` enforces
    // the design rule — three is the ceiling, past which it stops being a nudge
    // and becomes a manual nobody reads — but a call site that passes four
    // loses the fourth with no signal anywhere. The step that goes missing is
    // the LAST one, which on a teach list is the one that closes the loop
    // ("Mark it done — the invoice writes itself."). Enforced silently in the
    // build, named loudly in dev.
    const passed = (Array.isArray(steps) ? steps : [])
      .filter((s) => typeof s === 'string' && s.trim()).length;
    if (passed > stepList.length) {
      console.warn(
        `[EmptyState] "${title}" passes ${passed} steps; only the first ` +
        `${stepList.length} render. Three is the ceiling — say the third step ` +
        `in a way that covers the fourth, or move it into the hint.`
      );
    }
    // Steps are the day-one teaching device. On a filtered or clear empty
    // they are a tutorial fired at somebody who is mid-task.
    if (stepList.length && kind !== 'day-one') {
      console.warn(
        `[EmptyState] "${title}" (kind="${kind}") passes steps. Steps teach ` +
        `the sequence that fills a BRAND-NEW workspace — use kind="day-one", ` +
        `or drop them and let the hint carry the sentence.`
      );
    }
  });
</script>

<!-- role="status" makes the block a polite live region. Empty states here
     are almost always the RESULT of something the user just did — cleared a
     search, switched a filter, changed a date range — and the only feedback
     was visual. Now "No jobs match this filter" is spoken when the list
     empties instead of the screen just going quiet. -->
<div
  class="empty-state"
  data-kind={kind}
  class:compact
  role={liveRole}
>
  {#if showMark}
    <div class="es-mark"><Icon name={icon} size={compact ? 22 : 28} /></div>
  {/if}

  {#if title}
    <p class="es-title">
      {#if inlineGlyph}<span class="es-glyph" aria-hidden="true"><Icon name={icon} size={14} /></span>{/if}
      {#if showDot}<span class="es-dot" aria-hidden="true"></span>{/if}
      <!-- Clamped to two lines, so the full string needs somewhere to live:
           these titles quote user input (a tag, a search term, a date range)
           and the clamp is exactly where the useful half gets cut. -->
      <span class="es-title-text" title={title}>{title}</span>
    </p>
  {/if}

  {#if hint}<p class="es-hint" title={hint}>{hint}</p>{/if}

  <!-- A real <ol>: the order IS the meaning, and a screen reader saying
       "list, 3 items, item 1" is the whole point. The ordinals are a CSS
       counter rather than typed text so they can never drift out of step
       with a conditionally-dropped entry. -->
  {#if stepList.length}
    <!-- `role="list"` is NOT redundant here, and removing it would silently
         undo the sentence above. Safari + VoiceOver drop list semantics from
         any list styled `list-style: none` — a deliberate de-cluttering
         behaviour on their side, and this stylesheet does exactly that two
         rules down (it has to: the ordinals are a CSS counter so they can never
         drift out of step with a dropped entry). The result was that the one
         browser Sam's crew and every iPhone-carrying operator actually use
         announced three loose sentences instead of "list, 3 items, item 1" —
         losing the ordering that IS the meaning of a day-one teach list.
         Restating the role puts it back. -->
    <ol class="es-steps" role="list">
      {#each stepList as step, i (i)}
        <li class="es-step">{step}</li>
      {/each}
    </ol>
  {/if}

  {#if hasPrimary || hasSecondary}
    <div class="es-actions">
      {#if hasPrimary}
        {#if actionHref}
          <a class="es-cta" href={actionHref}>{actionLabel}</a>
        {:else}
          <button class="es-cta" type="button" onclick={onaction}>{actionLabel}</button>
        {/if}
      {/if}
      {#if hasSecondary}
        {#if secondaryHref}
          <a class="es-cta es-cta-ghost" href={secondaryHref}>{secondaryLabel}</a>
        {:else}
          <button class="es-cta es-cta-ghost" type="button" onclick={onsecondary}>{secondaryLabel}</button>
        {/if}
      {/if}
    </div>
  {/if}

  <!-- Under the button, quieter than the hint. The covenant lives here on
       any surface whose first action could reach a customer. -->
  {#if footnote}<p class="es-note">{footnote}</p>{/if}
</div>

<style>
  .empty-state {
    text-align: center;
    padding: var(--s-7) var(--s-4);
    color: var(--ink-2);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    /* Truncation rail. A tag name or a search term goes straight into the
       title, and a pasted 200-character string used to stretch the panel
       and blow the grid out sideways. */
    min-width: 0;
    max-width: 100%;
  }
  /* A filtered-empty is a blink, not a destination — it must not push the
     list it replaced half a screen down. Same block, two thirds the air. */
  .empty-state[data-kind="filtered"],
  .empty-state[data-kind="waiting"] { padding: var(--s-5) var(--s-4); }
  /* 'clear' and 'error' are both STATEMENTS about a list that already exists,
     not monuments to one that doesn't — same weight as a filtered empty. */
  .empty-state[data-kind="clear"],
  .empty-state[data-kind="error"] { padding: var(--s-5) var(--s-4); }
  .empty-state.compact { padding: var(--s-4) var(--s-3); }

  .es-mark {
    width: 52px; height: 52px;
    border-radius: var(--r-lg);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--line);
    margin-bottom: var(--s-2);
  }
  .empty-state.compact .es-mark { width: 40px; height: 40px; border-radius: var(--r-md); }

  .es-title {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    font-size: var(--t-sm);
    color: var(--ink-1);
    font-weight: 600;
    max-width: 36ch;
    min-width: 0;
  }
  /* Two lines, then the rail. Titles quote user input ("No clients tagged
     'north-end seasonal contract'") and a four-line heading reads as a bug. */
  .es-title-text {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .es-glyph { color: var(--ink-4); display: inline-flex; flex: none; }
  /* Tone as a dot, never as a wash. 6px solid, no ring — the same shape as
     Metric's `.metric-dot` and StatusPill's `.sp-dot`, which is the whole
     point of having one vocabulary. Green says "nothing owed"; red says
     "nothing arrived". */
  .es-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--green);
    flex: none;
  }
  .empty-state[data-kind="error"] .es-dot { background: var(--negative); }
  /* The title is the sentence that carries the failure, so it does not stay
     in the quiet ink the other kinds use. */
  .empty-state[data-kind="error"] .es-title { color: var(--ink-0); }

  /* NO CLAMP. Titles can quote user input, so they keep their two-line
     rail; a hint is a sentence we wrote, and a three-line clamp was cutting
     it mid-thought on a phone ("…every blast lands here with its full send
     record: who got it,…") — the one line that says what the empty page is
     for, ending in an ellipsis. It wraps; it is short by authorship. */
  .es-hint {
    font-size: var(--t-sm);
    color: var(--ink-3);
    max-width: 340px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  /* THE TEACH LIST. Centred prose above it, left-aligned list here: a
     ragged-both-edges numbered list is the single most common empty-state
     legibility mistake, and the eye needs one vertical rail to run down.
     The block itself stays centred in the column, so the composition still
     reads as one axis. No card, no border, no tint — it is copy, not a
     widget, and a bordered box here would out-weigh the CTA below it. */
  .es-steps {
    list-style: none;
    counter-reset: es-step;
    margin: var(--s-3) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 7px;
    text-align: left;
    max-width: 320px;
    min-width: 0;
  }
  .es-step {
    counter-increment: es-step;
    position: relative;
    /* 20px rail + 8px gutter. The text wraps to a hanging indent rather
       than running back under its own number. */
    padding-left: 28px;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-2);
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  /* The ordinal is a number, so it takes the app's number treatment —
     tabular figures, muted ink, no chip. r-pill is for tag and status
     chips only; a step marker is neither. */
  .es-step::before {
    content: counter(es-step);
    position: absolute;
    left: 0;
    top: 0;
    width: 20px;
    text-align: center;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-4);
  }
  .empty-state.compact .es-steps { margin-top: var(--s-2); gap: 6px; }

  .es-actions {
    margin-top: var(--s-3);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--s-2);
    flex-wrap: wrap;
  }
  .es-cta {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--accent-fill);
    border: 1px solid var(--accent-edge);
    color: var(--cwc-cobalt-2);
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    padding: 7px 16px; border-radius: var(--r-md);
    text-decoration: none;
    white-space: nowrap;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out),
                background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out);
  }
  /* Rest reads 6.5:1 (cobalt-2 on the 12% accent wash). The hover state did
     not: ink-0 on a flat --accent fill measured 3.38:1, so the button got
     HARDER to read the moment you pointed at it. --accent-solid is the same
     hue one step deeper, and white on it is 5.2:1. */
  .es-cta:hover,
  .es-cta:focus-visible {
    color: #fff;
    background: var(--accent-solid);
    border-color: var(--accent-solid);
  }
  .es-cta:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }
  /* The second move is quieter by a full step — there is only ever one
     answer to an empty list, and the ghost says which one it isn't. */
  .es-cta-ghost {
    background: transparent;
    border-color: var(--line-2);
    color: var(--ink-2);
  }
  .es-cta-ghost:hover,
  .es-cta-ghost:focus-visible {
    color: var(--ink-0);
    background: rgba(15, 23, 42, 0.06);
    border-color: var(--line-3);
  }
  /* A step below the hint, and it must never compete with the button it
     sits under. Two lines then the rail — a covenant sentence that grows
     into a paragraph has stopped being reassurance. */
  .es-note {
    margin-top: var(--s-2);
    font-size: var(--t-xs);
    color: var(--ink-4);
    max-width: 320px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  /* 11px type in 7px padding is ~31px tall — under the touch floor. */
  @media (hover: none), (any-pointer: coarse) {
    .es-cta { min-height: 44px; padding: 11px 20px; }
  }
  /* 375px: two side-by-side pills wrap into a ragged stack. Full-width
     stacked rows read as one decision each. */
  @media (max-width: 420px) {
    .es-actions { flex-direction: column; align-self: stretch; gap: var(--s-2); }
    .es-cta { width: 100%; }
  }
</style>
