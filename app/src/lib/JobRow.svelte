<script>
  import { fmtTime, moneyExact, displayCleaner, clockTime } from './format.js';
  import { openJob } from './drills.svelte.js';
  import { longPress } from './comms/ui.js';
  import { isJobDone, isJobPaid, isJobCash, jobCut } from './pay.js';
  import QuickContacts from './QuickContacts.svelte';
  import CashBadge from './CashBadge.svelte';
  import CrewKnows from './CrewKnows.svelte';
  import StatusPill from './StatusPill.svelte';
  import Icon from './Icon.svelte';
  import { canManage, viewerName, cleanerOptions } from './store.svelte.js';

  // onhold(job) — OPTIONAL. Hold the row (touch) for its context menu; the
  // caller owns the menu, the row only reports the hold. Inert on a desk.
  let { job, client, onClick = null, onhold = null } = $props();

  // Tolerant truth-tests — accept any done-signal (status === 'done' OR
  // 'completed' OR a completedAt timestamp) and any paid-signal (payStatus
  // OR `paid: true` OR `paidAt`). Without this, legacy writes that only
  // set one signal would visually show as not-done / not-paid.
  const isDone      = $derived(isJobDone(job));
  const isConfirmed = $derived(job.status === 'confirmed');
  const isPaid      = $derived(isJobPaid(job));
  const isCash      = $derived(isJobCash(job));
  // A crew member sees what the job pays THEM — never the customer's price.
  // The header above this list already says "Your pay today $57"; a row
  // reading "$190" under it leaked the price the crew is never shown.
  const amount      = $derived(canManage() ? job.total : jobCut(job));
  // On a crew member's own list every row said their own name ("Mow ·
  // Jules"). Their name is only news when it is somebody else's — a shared
  // job, or a manager reading the board.
  const crewLabel = $derived.by(() => {
    if (!job.cleaner) return '';
    // A business with no crew: every job is the owner's, so the name on each
    // row ("· Dana Northfield") says nothing.
    if (cleanerOptions().length === 0) return '';
    const who = displayCleaner(job.cleaner);
    if (!canManage() && who.trim().toLowerCase() === displayCleaner(viewerName()).trim().toLowerCase()) return '';
    return who;
  });

  // ─── WHERE THIS JOB ACTUALLY IS ───────────────────────────────────────
  // The status pill answers "what was it booked as". It cannot answer "is
  // somebody standing in that driveway right now" — and for the whole length
  // of a clean, a crew already on site rendered as the same word ("Scheduled")
  // as a job nobody has left for. In a list of 25 that is the difference
  // between knowing where your day is and guessing.
  //
  // Reads the stamps the field ladder writes (omwJob / arriveAtJob / startJob);
  // it never writes and never infers. No stamp, no claim.
  const stage = $derived.by(() => {
    if (isDone) return null;
    if (job.startedAt) return { label: 'Working',    at: job.startedAt };
    if (job.arrivedAt) return { label: 'On site',    at: job.arrivedAt };
    if (job.omwAt)     return { label: 'On the way', at: job.omwAt,
                                eta: job.omwEta && job.omwEta !== 'now' ? job.omwEta : '' };
    return null;
  });

  // Scheduled is NEUTRAL, not amber. The dispatch board already reads it that
  // way; a booked job is not a warning, and spending the amber here left the
  // row with no tone budget for the things that ARE (done-but-unpaid, cash
  // with no collector).
  const statusLabel = $derived(isDone ? 'Done' : isConfirmed ? 'Confirmed' : 'Scheduled');
  const statusTone  = $derived(isDone ? 'green' : isConfirmed ? 'cobalt' : 'neutral');

  // Done and nobody has paid: the one warn signal a job row owes the reader.
  const owedFlag = $derived(isDone && !isPaid);

  function stampOf(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return clockTime(d);
  }

  function activate() {
    if (onClick) onClick(job);
    else openJob(job.id);
  }
  function onKey(e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
  }
</script>

<!-- THREE-ZONE ROW: [leading time] [identity — the only zone that truncates]
     [trailing: pills → amount → reserved action slot]. The trailing zone is
     fixed-width on every row, so times, amounts and contact circles form
     clean vertical columns down the whole day, and nothing reflows when a
     job has no crew, no cash badge or no phone on file. -->
<!-- The host owns the size container, and the row is its child. This split is
     load-bearing: a CSS container query can never style its OWN container, so
     when `.row` was both, every `@container` rule below reached the children
     (`grid-area: time/main/side`) but never the row itself
     (`grid-template-areas` stayed `none`). The browser then invented implicit
     tracks — `58px 0 0 0 179px` on a phone — and stacked the time, the name
     and the amount on top of each other in one narrow column. Every job row on
     every phone rendered overlapping text until this wrapper existed. -->
<div class="row-host">
<div
  class="row"
  role="button"
  tabindex="0"
  onclick={activate}
  onkeydown={onKey}
  use:longPress={{ enabled: !!onhold, onHold: () => onhold?.(job) }}
  aria-label="Open job for {client?.name || job.clientName || 'Unknown client'}"
>
  <div class="row-time">{fmtTime(job.time) || '—'}</div>

  <div class="row-main">
    <!-- The headline: who, and what it's worth — the two facts a day list is
         scanned for — on one line, value flush right, the way Mail sets a
         date and Things sets a deadline. The amount used to sit in the side
         zone between the status pills and the contact circles, which on a
         375px phone needed 359px on a 309px line, so the circles wrapped onto
         a third row and every job cost 174px. On a phone the amount now rides
         the name line, the side zone holds only pills + circles (305px), and
         the row loses a line (174 -> 144px).

         TWO RENDERINGS, SWAPPED BY WIDTH — and why the wide one stays put. On
         a wide row the amount must sit to the RIGHT of the pills, anchored
         against the fixed-width contact slot, because that is what makes the
         amounts a true column: the pills vary per row (crew, status, a Paid or
         cash chip), so an amount placed LEFT of them moves with them. Measured:
         one extra Paid chip shifted a headline amount 68px out of the column.
         So the headline copy exists only in the stacked phone layout, and the
         side copy only in the wide one. The hidden copy is display:none, which
         removes it from the accessibility tree, so the figure is read once. The
         week ledger on the Dashboard swaps its cells the same way. -->
    <div class="row-headline">
      <div class="row-name">{client?.name || job.clientName || 'Unknown'}</div>
      <div class="row-amount row-amount--head">{moneyExact(amount)}</div>
    </div>
    {#if job.service || client?.service || client?.address || crewLabel}
      <!-- One meta line: service · crew · address. Each part carries its own
           truncation rail so the longer one gives way first. The crew name
           used to be a bordered chip over in the trailing rail; it is a fact
           about the job, so it reads in the job's own meta line. -->
      <div class="row-meta">
        {#if job.service || client?.service}
          <span class="row-meta-part">{job.service || client?.service}</span>
        {/if}
        {#if crewLabel}
          <span class="row-meta-part row-crew">{crewLabel}</span>
        {/if}
        {#if client?.address}
          <span class="row-meta-part row-addr">
            <Icon name="map-pin" size={11} /><span class="row-addr-text">{client.address}</span>
          </span>
        {/if}
      </div>
    {/if}
    {#if client?.access?.length || client?.pets?.length}
      <!-- Crew knowledge the brain saved from past texts — how to get in, what
           to watch for. On the job card so nobody shows up guessing.
           Capped at one on the LIST: two wrapped chip lines cost ~44px on a
           phone row that was already 133-200px against the inbox's 60px. The
           rest is one tap away on the '+N more' button, never gone — which is
           why that button had to become tappable first. -->
      <div class="row-knows"><CrewKnows {client} max={1} /></div>
    {/if}
  </div>

  <div class="row-side">
    <div class="row-pills">
      {#if owedFlag}
        <span class="row-flag" title="Marked done, payment not recorded"><span class="row-flag-dot" aria-hidden="true"></span>unpaid</span>
      {/if}
      {#if stage}
        <!-- In flight: the stage REPLACES the status pill. Stacking both is
             two chips saying one thing, and the booked-status half is the
             half that stopped being true the moment the crew left. -->
        <span class="row-stage" title="{stage.label} since {stampOf(stage.at)}{stage.eta ? ' · ETA ' + stage.eta : ''}">
          <span class="row-stage-dot" aria-hidden="true"></span>{stage.label}
          <span class="row-stage-at">{stampOf(stage.at)}</span>
        </span>
      {:else}
        <StatusPill label={statusLabel} tone={statusTone} />
      {/if}
      {#if isCash}
        <CashBadge {job} variant="chip" showAmount={false} showCollector={true} />
      {:else if isPaid}
        <span class="row-paid"><span class="row-paid-dot" aria-hidden="true"></span>Paid</span>
      {/if}
    </div>

    <div class="row-amount row-amount--side">{moneyExact(amount)}</div>

    <!-- Reserved action slot — always the same width, whether or not this
         client has a phone or an address. Quiet at rest, full on intent. -->
    <div class="row-act">
      <QuickContacts
        phone={client?.phone}
        address={client?.address}
        name={client?.name}
        variant="circle"
      />
    </div>
  </div>
</div>
</div>

<style>
  /* ═══════════ THE ROW ═══════════
     Cockpit row anatomy, identical to the four list pages:
       [leading rail] [identity — the only elastic zone] [trailing numbers]
     Every fixed zone holds its width whether or not the job has crew, cash or
     a phone on file, so times, amounts and contact circles form clean vertical
     columns down the whole day and nothing reflows between rows.

     SIZED BY ITS CONTAINER, NOT THE VIEWPORT. JobRow is dropped into an 8-col
     dashboard panel, a full-width jobs board and a calendar day column — three
     very different measures at the SAME viewport width. Media queries can't
     tell those apart, so the row establishes its own inline-size container and
     the reflow steps below are @container rules. Media queries survive only as
     the no-container-query fallback at the bottom of this block. */
  /* The container lives one level up, on the host, so the @container rules
     below can reach `.row` itself. See the markup comment above. */
  .row-host {
    container-type: inline-size;
    min-width: 0;
  }
  .row {
    display: grid;
    grid-template-columns: 58px minmax(0, 1fr) auto;
    gap: var(--s-4);
    align-items: center;
    padding: var(--s-3);
    border-radius: var(--r-md);
    /* CARBON: the row is not an object — it is a line in a list. No box, no
       fill, no shadow at rest; the list's hairlines do the dividing and the
       StatusPill (plus the timeline dot outside) carry the state. */
    background: transparent;
    border: none;
    transition: background var(--d-fast) var(--ease-out);
    cursor: pointer;
    text-align: left;
    min-width: 0;
  }

  /* Hover — one flat step of lightness, nothing else. No shift, no border
     change: 20 rows must not twitch as the pointer travels the list. Same
     0.04 step every cockpit list row uses. */
  @media (hover: hover) {
    .row:hover { background: var(--fill-hover); }
    /* Contact circles stay quiet until the row is under the pointer. */
    .row-act { opacity: 0.74; transition: opacity var(--d-fast) var(--ease-out); }
    .row:hover .row-act,
    .row:focus-within .row-act { opacity: 1; }
  }
  /* Keyboard focus reads the same on every cockpit row: a 2px accent outline
     inset into the row, plus the hover fill. */
  .row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    background: var(--fill-hover);
  }

  /* ─── Leading zone ─── */
  .row-time {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }

  /* ─── Middle zone — truncates first, always ─── */
  .row-main { min-width: 0; }
  .row-headline {
    display: flex;
    align-items: baseline;
    gap: var(--s-3);
    min-width: 0;
  }
  /* Wide by default: the amount lives in the side zone. The phone step below
     swaps it onto the name line. See the markup comment for why. */
  .row-amount--head { display: none; }
  .row-name {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row-meta {
    margin-top: 3px;
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    font-size: var(--t-xs);
    color: var(--ink-2);
  }
  .row-meta-part {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Middot separator drawn by CSS so the parts stay independent atoms. */
  .row-meta-part + .row-meta-part::before {
    content: '·';
    margin-right: 7px;
    color: var(--ink-4);
  }
  .row-addr {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--ink-3);
    flex: 1 1 auto;
  }
  .row-addr-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  /* Saved crew knowledge — access + pet chips (CrewKnows), brain-populated.
     min-width/max-width guard: chip clusters must never push the row past
     the viewport on a 375px phone. */
  .row-knows { margin-top: 6px; min-width: 0; max-width: 100%; }

  /* ─── Trailing zone — fixed, so the columns line up down the day ─── */
  .row-side {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    flex: none;
    min-width: 0;
  }
  .row-pills {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    justify-content: flex-end;
    min-width: 0;
  }

  /* Crew rides the meta line one ink step up from the service, so "who is
     on it" can be found in a scan without a chip to find it by. */
  .row-crew { color: var(--ink-1); font-weight: 600; flex: none; max-width: 40%; }

  /* In-flight stage — same chip geometry as StatusPill (4px 9px, line-height
     1, sm text) so the trailing rail keeps its rhythm when a row swaps one for
     the other mid-day. The cobalt ring is STATIC: twenty-five rows of pulsing
     dots is a slot machine, and the stamp beside the label already says how
     long it has been true. */
  .row-stage {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-0);
    background: transparent;
    border: none;
    padding: 4px 0;
    line-height: 1;
    white-space: nowrap;
  }
  /* A dot, not a dot in a halo: the 3px ring was a glow by another name and
     the doctrine keeps tone flat (StatusPill dropped the identical ring). */
  .row-stage-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--cwc-cobalt-2);
    flex: none;
  }
  .row-stage-at {
    color: var(--ink-3);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }

  /* The one warn signal a job row owes the reader: the work is done and the
     money is not in. A tone dot + a word — never a filled capsule. */
  .row-flag {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-1);
    white-space: nowrap;
  }
  .row-flag-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber);
    flex: none;
  }

  /* Paid — a word and a dot, never a flooded chip. Same 4px 9px + lh 1 as
     StatusPill so every pill in the trailing rail sits on one height. */
  .row-paid {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    background: transparent;
    border: none;
    padding: 4px 0;
    line-height: 1;
    white-space: nowrap;
  }
  .row-paid-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--green);
    flex: none;
  }

  /* THE money column — identical treatment on every cockpit list: ink-first,
     600, tabular, tight-tracked, right-aligned on the same 84px rail so every
     amount in the app stacks by place value. */
  .row-amount {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    letter-spacing: -0.02em;
    min-width: 84px;
    text-align: right;
    white-space: nowrap;
    flex: none;
  }

  /* Reserved slot — 3 × 28px circles + 2 × 4px gaps = 92px, held whether or
     not this client has a phone or an address. */
  .row-act {
    flex: none;
    width: 92px;
    display: flex;
    justify-content: flex-end;
    align-items: center;
  }

  /* ═══════════ CONTAINER STEPS ═══════════
     Measured against the ROW's own width, so the same three steps apply in a
     narrow dashboard panel, a full-width board and a calendar column.

     Order of sacrifice, widest → narrowest:
       ≤ 720c  the reserved contact slot gives up its fixed width
       ≤ 600c  the crew chip tightens and the pills are allowed to wrap
       ≤ 460c  the row stacks: time + identity above, trailing rail below */
  @container (max-width: 720px) {
    .row { gap: var(--s-3); }
    .row-act { width: auto; }
  }

  @container (max-width: 600px) {
    .row-pills { flex-wrap: wrap; row-gap: 4px; justify-content: flex-end; }
    /* The stage keeps its word; the stamp beside it folds into the tooltip.
       "On site" is the answer; "2:14 p.m." is the footnote. */
    .row-stage-at { display: none; }
  }

  @container (max-width: 460px) {
    /* Stack: time + identity on top, the trailing zone as its own full-width
       line below — pills left, money and actions right — instead of a
       three-column grid crushed into 375px. */
    .row {
      grid-template-columns: 52px minmax(0, 1fr);
      grid-template-areas:
        "time main"
        ".    side";
      gap: var(--s-3);
      row-gap: var(--s-3);
      padding: var(--s-3) var(--s-2);
    }
    .row-time { grid-area: time; }
    .row-main { grid-area: main; }
    .row-side {
      grid-area: side;
      width: 100%;
      justify-content: flex-end;
      flex-wrap: wrap;
      row-gap: var(--s-2);
    }
    /* Pills take the slack and push money + actions to the right edge. */
    .row-pills { flex: 1 1 auto; justify-content: flex-start; flex-wrap: wrap; }
    .row-amount { min-width: 0; }
    /* The amount moves onto the name line; the side zone keeps pills + circles. */
    .row-amount--head { display: block; flex: none; }
    .row-amount--side { display: none; }
    .row-act { width: auto; }
    /* Address gets its own line — a truncated street number is useless to a
       driver. */
    .row-meta { flex-wrap: wrap; row-gap: 2px; }
    .row-addr { flex-basis: 100%; }
    .row-meta-part.row-addr::before { display: none; }
  }

  /* Thumb targets are a DEVICE fact, not a container fact — a 40px circle is
     right on a phone whatever measure the row got. Stays a media query. */
  @media (max-width: 720px) {
    .row-act :global(.qc-circle .qc-btn) { width: 40px; height: 40px; }
  }

  /* ─── Fallback for engines without container queries: the original
     viewport-measured steps, so nothing regresses where @container is
     unsupported. Modern engines never see these. ─── */
  @supports not (container-type: inline-size) {
    @media (max-width: 1000px) and (min-width: 721px) {
      .row { gap: var(--s-3); }
      .row-act { width: auto; }
    }
    @media (max-width: 720px) {
      .row {
        grid-template-columns: 52px minmax(0, 1fr);
        grid-template-areas:
          "time main"
          ".    side";
        gap: var(--s-3);
        row-gap: var(--s-3);
        padding: var(--s-3) var(--s-2);
      }
      .row-time { grid-area: time; }
      .row-main { grid-area: main; }
      .row-side { grid-area: side; width: 100%; justify-content: flex-end; flex-wrap: wrap; row-gap: var(--s-2); }
      .row-pills { flex: 1 1 auto; justify-content: flex-start; flex-wrap: wrap; }
      .row-amount { min-width: 0; }
      .row-amount--head { display: block; flex: none; }
      .row-amount--side { display: none; }
      .row-act { width: auto; }
      .row-meta { flex-wrap: wrap; row-gap: 2px; }
      .row-addr { flex-basis: 100%; }
      .row-meta-part.row-addr::before { display: none; }
    }
  }
</style>
