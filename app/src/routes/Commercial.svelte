<script>
  import { onMount } from 'svelte';
  import { store, canManage, createCommercialJob } from '../lib/store.svelte.js';
  import { navigate } from '../lib/router.svelte.js';
  // Tolerant paid-test, shared with CommercialDrill. The board used to test
  // `payStatus === 'paid'` directly, so a project the admin path stamped
  // `paid: true` (or only `paidAt`) read PAID in the drill and UNPAID here —
  // its balance sat in the Outstanding KPI forever.
  import { isInvoicePaid } from '../lib/pay.js';
  // The reconciliation between a project RECORD and the jobs ledger the money
  // cockpits actually sum. Pure, argument-taking; see the header of that file
  // for why commercial revenue is only sometimes invisible.
  import {
    commercialLedgerRows, commercialStage, commercialStageMeta, COMMERCIAL_STAGES
  } from '../lib/commercialLedger.js';
  import { money, relativeDay, todayISO, colorFor, initials } from '../lib/format.js';
  import { openCommercial, openClient } from '../lib/drills.svelte.js';
  import { toast } from '../lib/toast.svelte.js';
  import { actionFailed } from '../lib/firestore.js';
  import { phoneMatches } from '../lib/comms.svelte.js';
  import Icon from '../lib/Icon.svelte';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import EmptyState from '../lib/EmptyState.svelte';
  import { recall, rememberAll } from '../lib/viewMemory.js';

  // ── ROLE GUARD ────────────────────────────────────────────────────────
  // Commercial projects are the biggest money on the book — contract value,
  // balance owed, site contact and address for every building. The page also
  // WRITES (createCommercialJob below). It carried no guard at all. Managers
  // and sales are operators here; a cleaner belongs on their own board.
  onMount(() => {
    if (!canManage()) navigate('/dashboard');
  });

  // ─── State ───
  // ── VIEW MEMORY ───────────────────────────────────────────────────────
  // See lib/viewMemory.js. Commercial projects run for weeks, so the board
  // is a place you leave and come back to constantly — losing the sort every
  // time is the same paper cut as everywhere else, just slower to notice.
  let q       = $state(recall('commercial', 'q', ''));            // search query
  let filter  = $state(recall('commercial', 'filter', 'active')); // active | upcoming | done | all
  let sortMode = $state(recall('commercial', 'sortMode', 'schedule')); // schedule | value | name
  $effect(() => { rememberAll('commercial', { q, filter, sortMode }); });

  const today = $derived(todayISO());

  // Commercial project stages map from the data's `stage` field. Legacy
  // values include 'lead', 'planning', 'scheduled', 'active', 'invoiced',
  // 'done', and 'cancelled' — we surface them all with consistent labels.
  // The stage vocabulary — the ordered list, the normalizer and the one label
  // and swatch per stage — is commercialLedger's. The board, the project drill
  // and the day sheet's read-only rows all print it, and each used to keep its
  // own copy: that is how one project read "In progress" here and "Scheduled"
  // on the morning brief on the same day. Dots live on the CARBON palette:
  // cobalt for work in motion, amber for money/attention, green done, red
  // cancelled, gray for not-yet-real.
  const stageOf = commercialStage;

  // Project value — order of preference: invoiceTotal (what we billed) →
  // contractAmount (signed quote) → priceTotal (legacy field) → totalValue.
  // Picking the most authoritative number per record so the KPIs and
  // table totals aren't all $0 (the bug Sam hit when stage='invoiced'
  // records had no `totalValue`).
  function valueOf(cj) {
    return Number(cj?.invoiceTotal)
      || Number(cj?.contractAmount)
      || Number(cj?.priceTotal)
      || Number(cj?.totalValue)
      || 0;
  }

  // Money already in the door on a project. Mirrors CommercialDrill's
  // remainingDue EXACTLY: an explicit `paymentReceived` wins, else a paid
  // project counts its whole value, else whatever deposit landed. The board
  // used to net only the deposit, so a project with a recorded partial
  // payment showed a bigger balance here than inside its own drill.
  function receivedOf(cj) {
    const total = valueOf(cj);
    return Number(cj?.paymentReceived) || (isInvoicePaid(cj) ? total : Number(cj?.deposit) || 0);
  }

  function daySpan(start, end) {
    if (!start) return 0;
    try {
      const s = new Date(start + 'T12:00:00');
      const e = new Date((end || start) + 'T12:00:00');
      return Math.round((e - s) / 86_400_000) + 1;
    } catch { return 0; }
  }

  function relativeSchedule(cj) {
    if (!cj.scheduleStart) return '—';
    const start = relativeDay(cj.scheduleStart);
    if (!cj.scheduleEnd || cj.scheduleEnd === cj.scheduleStart) return start;
    const days = daySpan(cj.scheduleStart, cj.scheduleEnd);
    return `${start} · ${days} days`;
  }

  function isActive(cj) {
    const s = stageOf(cj);
    if (s === 'cancelled' || s === 'done') return false;
    if (s === 'active') return true;
    // Schedule-based active = today falls within scheduleStart..scheduleEnd.
    return cj.scheduleStart && cj.scheduleStart <= today &&
           (!cj.scheduleEnd || cj.scheduleEnd >= today);
  }
  function isUpcoming(cj) {
    const s = stageOf(cj);
    if (s === 'cancelled' || s === 'done') return false;
    // Stage-based or schedule-based upcoming.
    if (s === 'lead' || s === 'planning' || s === 'scheduled') {
      if (!cj.scheduleStart) return true;  // no date yet = still planning
      return cj.scheduleStart > today;
    }
    return cj.scheduleStart && cj.scheduleStart > today;
  }
  // "Done" bucket includes both fully completed AND invoiced (work finished,
  // billed, waiting on payment). Previously only `status === 'done'` qualified
  // so the Windfall project (stage='invoiced') disappeared from every tab.
  function isDone(cj) {
    const s = stageOf(cj);
    return s === 'done' || s === 'invoiced';
  }

  function matchesFilter(cj) {
    if (filter === 'all')      return true;
    if (filter === 'active')   return isActive(cj);
    if (filter === 'upcoming') return isUpcoming(cj);
    if (filter === 'done')     return isDone(cj);
    return true;
  }

  function nameOf(cj) {
    return cj.projectName || cj.contactCompany || cj.contactName || 'Untitled project';
  }

  const filtered = $derived.by(() => {
    const term = q.trim().toLowerCase();
    let arr = (store.commercialJobs || []).filter(matchesFilter);
    if (term) {
      arr = arr.filter(cj =>
        nameOf(cj).toLowerCase().includes(term) ||
        (cj.siteAddress || '').toLowerCase().includes(term) ||
        (cj.contactCompany || '').toLowerCase().includes(term) ||
        (cj.contactName || '').toLowerCase().includes(term) ||
        String(cj.id || '').includes(term) ||
        phoneMatches(cj.contactPhone, term)
      );
    }
    arr = arr.slice().sort((a, b) => {
      if (sortMode === 'value')   return valueOf(b) - valueOf(a);
      // Money owing, biggest first — the order you read the board in when the
      // question is "who owes me", which no other sort answers.
      if (sortMode === 'balance') return remainingOf(b) - remainingOf(a);
      if (sortMode === 'name')    return nameOf(a).localeCompare(nameOf(b));
      // schedule (default): upcoming first, then by start date ASC
      const aStart = a.scheduleStart || '';
      const bStart = b.scheduleStart || '';
      return aStart.localeCompare(bStart);
    });
    return arr;
  });

  // ─── KPIs ───
  const allCommercial   = $derived(store.commercialJobs || []);
  const activeNow       = $derived(allCommercial.filter(isActive));
  const upcomingList    = $derived(allCommercial.filter(isUpcoming));
  const doneList        = $derived(allCommercial.filter(isDone));
  // Collected = paid (or fully done) projects. Uses the tolerant paid-test,
  // then falls back to stage='done' (assumption: done means fully wrapped +
  // paid; 'invoiced' is billed-but-pending and goes to outstanding).
  const collected       = $derived(allCommercial
    .filter(cj => isInvoicePaid(cj) || stageOf(cj) === 'done')
    .reduce((s, cj) => s + valueOf(cj), 0));
  // Outstanding = invoiced or active or done-but-unpaid, minus whatever has
  // actually been received. The Windfall $4,251 invoice belongs here until
  // the client pays.
  const outstanding     = $derived(allCommercial
    .filter(cj => {
      if (isInvoicePaid(cj)) return false;
      const s = stageOf(cj);
      return s === 'invoiced' || isActive(cj) || s === 'done';
    })
    .reduce((s, cj) => s + remainingOf(cj), 0));

  const counts = $derived.by(() => ({
    active:   activeNow.length,
    upcoming: upcomingList.length,
    done:     doneList.length,
    all:      allCommercial.length
  }));

  // ─── Presentational derivations (no logic change — formatting / grouping
  // built from the same data the KPIs above already compute) ───

  // Remaining balance for a single project. One definition, used by the
  // Outstanding KPI, the stage board and every card — they used to compute
  // three slightly different versions of it.
  function remainingOf(cj) {
    if (isInvoicePaid(cj)) return 0;
    return Math.max(0, valueOf(cj) - receivedOf(cj));
  }

  // Pipeline = work not yet done/cancelled (active + upcoming), valued. This is
  // the "in-flight book of business" headline — what's on the board right now.
  const pipelineValue = $derived(
    [...activeNow, ...upcomingList].reduce((s, cj) => s + valueOf(cj), 0)
  );
  const portfolioValue = $derived(allCommercial.reduce((s, cj) => s + valueOf(cj), 0));

  // Stage board — every stage that has projects, in lifecycle order, with a
  // count + summed value. Drives the open "Value by stage" section. Each
  // stage maps to the existing filter buckets so a click reuses isActive /
  // isUpcoming / isDone instead of inventing new filtering.
  // Board order is the shared vocabulary minus the one stage that is not work:
  // a cancelled project stays off the rail rather than reading as a bucket.
  const STAGE_ORDER = COMMERCIAL_STAGES.filter(s => s !== 'cancelled');
  // Which top-level filter tab a given stage lives under, so clicking a stage
  // cell selects the same view the board already knows how to render.
  const STAGE_TO_FILTER = {
    lead: 'upcoming', planning: 'upcoming', scheduled: 'upcoming',
    active: 'active', invoiced: 'done', done: 'done'
  };
  const stageBoard = $derived.by(() => {
    const acc = {};
    for (const s of STAGE_ORDER) acc[s] = { stage: s, count: 0, value: 0, remaining: 0 };
    for (const cj of allCommercial) {
      const s = stageOf(cj);
      if (!acc[s]) continue;             // cancelled / unknown stay off the rail
      acc[s].count   += 1;
      acc[s].value   += valueOf(cj);
      acc[s].remaining += remainingOf(cj);
    }
    return STAGE_ORDER.map(s => acc[s]).filter(b => b.count > 0);
  });
  // (boardMaxValue and progressOf sized the stage fill bars and the schedule
  // rail; both drawings are gone, and so are the helpers that fed them.)

  // "Day 2 of 5" — where today sits inside the booked window. Presentational
  // only: reads scheduleStart/scheduleEnd through the same daySpan helper the
  // schedule line already uses. Live cards only.
  function dayOnSite(cj) {
    if (!cj.scheduleStart) return '';
    const span = daySpan(cj.scheduleStart, cj.scheduleEnd);
    if (span <= 1) return 'on site today';
    const dayN = Math.min(Math.max(daySpan(cj.scheduleStart, today), 1), span);
    return `day ${dayN} of ${span}`;
  }

  // Crew descriptor for a row — prefers an explicit crew size, falls back to
  // the named site contact, then a dim placeholder. Pure read of existing
  // record fields (crewSize / contactName / contactCompany).
  function crewLabel(cj) {
    const size = Number(cj.crewSize) || 0;
    if (size > 0) return `${size} crew`;
    return cj.contactName || '';
  }

  // Pay-state pill descriptor (deposit / partial / paid / open) — surfaces the
  // outstanding-balance dimension. Reads payStatus + deposit only; no new
  // truth-tests. Tones stay on the semantic palette (green paid, amber partial).
  function payMeta(cj) {
    if (isInvoicePaid(cj)) return { label: 'Paid', tone: 'green' };
    const got = receivedOf(cj);
    if (got > 0 || cj.payStatus === 'partial' || cj.payStatus === 'deposit') {
      return { label: money(got) + ' received', tone: 'amber' };
    }
    return { label: 'Nothing received', tone: 'muted' };
  }

  // ─── Needs attention ─────────────────────────────────────────────────────
  // The board answers "what have I got"; it never answered "what is WRONG with
  // what I've got", which is the reason an owner opens a project board on a
  // Monday. Four conditions, every one a plain read of fields already on the
  // record — no new truth-tests, no new money math:
  //
  //   overdue    the booked window closed and the project is still not marked
  //              done or invoiced. Either the crew is over, or the record is
  //              stale — both need a human.
  //   unbilled   work finished (stage done), nothing received, a balance open.
  //              This is the invoice nobody sent.
  //   aging      invoiced, unpaid, and the bill went out more than 30 days ago.
  //   undated    a live project with no start date. It is not on any calendar
  //              and it will not appear in anyone's week.
  //   novalue    a live project carrying no contract amount, which means the
  //              Pipeline figure above is quietly understating the book.
  //   undispatched  today falls inside the booked window and the project has no
  //              day-block jobs at all. Nobody's Day Sheet, /jobs list or
  //              Dashboard shows it, because every one of those derives from
  //              `store.jobs` — so on a day the whole crew is at this site the
  //              rest of the app says today is empty. (experience-scan #8.)
  //   uncounted  the project carries a contract value that reaches NO money
  //              cockpit: no day blocks means nothing in `store.jobs`, and
  //              Admin / OwnerDrill / ReportsDrill all roll over `store.jobs`.
  //              Its HST is still counted, because its invoice is a real
  //              invoice — so the Profit page disagrees with itself about it.
  //              (experience-scan #7.)
  //
  // The last two are appended at the END of the chain on purpose: every project
  // that earns one of the first five keeps it, byte for byte. Only a project
  // that is flagged by nothing today can gain one.
  //
  // Ordered by how much it costs to ignore. Cancelled projects are excluded
  // everywhere: an abandoned job is not a problem to solve.
  const ATTENTION_RANK = {
    overdue: 0, undispatched: 1, unbilled: 2, aging: 3,
    undated: 4, novalue: 5, uncounted: 6
  };
  // One reconciliation pass for the whole board, keyed by project id. `counted`
  // is 'jobs' when the day blocks already carry the money, 'adapter' when
  // nothing does, 'none' when there is no money to carry.
  const ledgerById = $derived.by(() => {
    const m = new Map();
    for (const r of commercialLedgerRows(allCommercial, store.jobs || [])) m.set(String(r.id), r);
    return m;
  });
  function daysSince(iso) {
    if (!iso) return 0;
    try {
      return Math.round((new Date(today + 'T12:00:00') - new Date(iso + 'T12:00:00')) / 86_400_000);
    } catch { return 0; }
  }
  const attention = $derived.by(() => {
    const out = [];
    for (const cj of allCommercial) {
      const s = stageOf(cj);
      if (s === 'cancelled') continue;
      const remaining = remainingOf(cj);
      const total = valueOf(cj);
      let flag = null;

      if (s !== 'done' && s !== 'invoiced' && cj.scheduleEnd && cj.scheduleEnd < today) {
        const n = daysSince(cj.scheduleEnd);
        flag = { key: 'overdue', label: 'Past its window',
                 detail: `booked to finish ${n} day${n === 1 ? '' : 's'} ago · still ${commercialStageMeta(s).label.toLowerCase()}`,
                 amount: remaining };
      } else if (s === 'done' && !isInvoicePaid(cj) && remaining > 0) {
        flag = { key: 'unbilled', label: 'Finished, not billed',
                 detail: 'work is done and nothing has been received',
                 amount: remaining };
      } else if (s === 'invoiced' && !isInvoicePaid(cj) && remaining > 0
                 && daysSince(cj.invoicedAt ? String(cj.invoicedAt).slice(0, 10) : cj.scheduleEnd || cj.scheduleStart) > 30) {
        const n = daysSince(cj.invoicedAt ? String(cj.invoicedAt).slice(0, 10) : cj.scheduleEnd || cj.scheduleStart);
        flag = { key: 'aging', label: 'Unpaid past 30 days',
                 detail: `billed ${n} days ago · chase it`,
                 amount: remaining };
      } else if (!cj.scheduleStart && s !== 'done' && s !== 'invoiced') {
        flag = { key: 'undated', label: 'No date booked',
                 detail: 'not on anyone\'s calendar yet',
                 amount: total };
      } else if (total <= 0 && s !== 'lead') {
        flag = { key: 'novalue', label: 'No contract value',
                 detail: 'missing from the pipeline figure until it has one',
                 amount: 0 };
      } else if (s !== 'lead' && cj.scheduleStart && cj.scheduleStart <= today
                 && (cj.scheduleEnd || cj.scheduleStart) >= today
                 && (ledgerById.get(String(cj.id))?.blocks || 0) === 0) {
        flag = { key: 'undispatched', label: 'On site today, no crew days',
                 detail: 'nothing is booked on the schedule, so today’s Day Sheet looks empty',
                 amount: 0 };
      } else if ((ledgerById.get(String(cj.id))?.counted) === 'adapter') {
        const basis = ledgerById.get(String(cj.id)).basis;
        flag = { key: 'uncounted', label: 'Missing from Profit',
                 detail: `${money(basis)} isn’t in revenue until its crew days are booked (its HST already is)`,
                 amount: 0 };
      }

      if (flag) out.push({ cj, ...flag });
    }
    return out.sort((a, b) =>
      (ATTENTION_RANK[a.key] - ATTENTION_RANK[b.key]) || (b.amount - a.amount)
    );
  });
  const attentionMoney = $derived(
    attention.filter(a => a.key !== 'novalue').reduce((s, a) => s + a.amount, 0)
  );
  // Cap the rail so it stays a to-do list rather than becoming a second board.
  const attentionRows = $derived(attention.slice(0, 6));

  // ─── Actions ───
  async function newProject() {
    try {
      const id = await createCommercialJob();
      openCommercial(id);
      toast.success('Draft project created');
    } catch (e) { toast.error(actionFailed('start a new project', e)); }
  }

  // ─── Presentational-only CARBON shaping ───────────────────────────────
  // Display strings + tone mappings for the open composition. None of these
  // change a computed value — they format the existing derives above so the
  // stat row reads as clean ink-first headline numbers.

  // The four money stats in the open header row. Tone renders as a small dot
  // on the label only (chroma diet): cobalt for live work, red when money is
  // owed, green for collected. Same source values as always.
  const headMetrics = $derived([
    {
      label: 'Active now',
      value: String(activeNow.length),
      sub: activeNow.length === 1 ? '1 project on site' : `${activeNow.length} projects on site`,
      tone: activeNow.length > 0 ? 'cobalt' : 'neutral'
    },
    {
      label: 'Pipeline',
      value: money(pipelineValue),
      sub: `${upcomingList.length} upcoming · ${money(portfolioValue)} lifetime`,
      tone: 'neutral'
    },
    {
      label: 'Outstanding',
      value: money(outstanding),
      sub: outstanding > 0 ? 'unpaid balance' : 'all settled',
      tone: outstanding > 0 ? 'negative' : 'neutral'
    },
    {
      label: 'Collected',
      value: money(collected),
      sub: 'all-time',
      tone: collected > 0 ? 'positive' : 'neutral'
    }
  ]);

  // Filter tabs (reuse the existing `filter` state + counts; no new logic).
  const filterTabs = $derived([
    { value: 'active',   label: 'Active',   count: counts.active },
    { value: 'upcoming', label: 'Upcoming', count: counts.upcoming },
    { value: 'done',     label: 'Done',     count: counts.done },
    { value: 'all',      label: 'All',      count: counts.all }
  ]);
</script>

<div class="bento">

  <!-- ───────── OPEN HEADER ─────────
       The shared unboxed page opener (command-band + cb-stack, same scaffold
       as Jobs/Invoices/Quotes). Title block + search + the one primary action
       in the head row; the four money stats as an open, hairline-divided
       stat row beneath. No box, no fill — content on the canvas. -->
  <section class="command-band cb-stack" data-span="12">
    <div class="cb-head-row">
      <div class="band-head">
        <span class="eyebrow">Project board</span>
        <h1 class="band-title">Commercial</h1>
        <p class="band-sub">
          {#if activeNow.length}
            {activeNow.length} active · <strong>{money(pipelineValue)}</strong> in pipeline
            {#if outstanding > 0}{' · '}<span class="band-owed">{money(outstanding)}</span> outstanding{/if}
          {:else}
            {allCommercial.length} project{allCommercial.length === 1 ? '' : 's'} · <strong>{money(portfolioValue)}</strong> lifetime value
          {/if}
        </p>
      </div>
      <div class="band-actions">
        <label class="search" aria-label="Search projects">
          <Icon name="search" size={15} />
          <input
            type="search"
            bind:value={q}
            placeholder="Search projects, companies, addresses…"
            autocomplete="off"
            spellcheck="false"
          />
          <!-- A search box with no way out is a trap on a phone, where the
               native `type=search` clear affordance does not render. -->
          {#if q.trim()}
            <button type="button" class="search-clear" onclick={() => q = ''} aria-label="Clear search">
              <Icon name="close" size={13} />
            </button>
          {/if}
        </label>
        <button class="new-btn" type="button" onclick={newProject}>
          <Icon name="plus" size={15} /> New project
        </button>
      </div>
    </div>

    <div class="stat-row" role="group" aria-label="Commercial money stats">
      {#each headMetrics as m (m.label)}
        <div class="stat-cell">
          <Metric label={m.label} value={m.value} sub={m.sub} tone={m.tone} />
        </div>
      {/each}
    </div>
  </section>

  <!-- ───────── NEEDS ATTENTION ─────────
       The first fold after the header, because it is the only thing on this
       page with a deadline. Open hairline rows, one per project, each naming
       the condition in words and carrying the money at risk. Every row opens
       the project — the fix always lives inside the record, so the rail sends
       you there instead of pretending to resolve it in place. Renders only
       when something is actually wrong; a clean book shows nothing at all. -->
  {#if attention.length > 0}
    <Panel span={12}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">Needs attention</span>
          <h2 class="phead-title">{attention.length} project{attention.length === 1 ? '' : 's'} to deal with</h2>
        </div>
        <span class="phead-meta">
          {attentionMoney > 0 ? money(attentionMoney) + ' tied up' : 'no money at risk'}
        </span>
      {/snippet}

      <ul class="att-list">
        {#each attentionRows as a (a.cj.id)}
          <li>
            <button class="att-row" type="button" onclick={() => openCommercial(a.cj.id)} aria-label="Open {nameOf(a.cj)} — {a.label}">
              <span class="att-rail" data-flag={a.key} aria-hidden="true"></span>
              <span class="att-body">
                <span class="att-name">{nameOf(a.cj)}</span>
                <span class="att-detail">{a.detail}</span>
              </span>
              <span class="att-flag" data-flag={a.key}>{a.label}</span>
              <span class="att-amt num mono">{a.amount > 0 ? money(a.amount) : ''}</span>
              <span class="att-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
            </button>
          </li>
        {/each}
      </ul>
      {#if attention.length > attentionRows.length}
        <p class="att-more">
          + {attention.length - attentionRows.length} more flagged · the rail shows the six that cost the most to leave.
        </p>
      {/if}
    </Panel>
  {/if}

  <!-- ───────── VALUE BY STAGE ─────────
       Open section (Panel neutral mode draws the header rule): the lifecycle
       as hairline-separated stage cells — label + dot, the amount at 600, and
       the balance still open in that stage. Each cell is a button that jumps the board below to
       the matching filter tab (existing STAGE_TO_FILTER wiring, no new
       filtering). Renders only when there are projects. -->
  {#if stageBoard.length > 0}
    <Panel span={12}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">Pipeline</span>
          <h2 class="phead-title">Value by stage</h2>
        </div>
        <span class="phead-meta">{money(portfolioValue)} across {allCommercial.length} project{allCommercial.length === 1 ? '' : 's'}</span>
      {/snippet}

      <div class="stage-row" role="group" aria-label="Project value by stage">
        {#each stageBoard as b (b.stage)}
          {@const meta = commercialStageMeta(b.stage)}
          {@const tab = STAGE_TO_FILTER[b.stage] || 'all'}
          <button
            type="button"
            class="stage"
            class:on={filter === tab}
            style="--dot: {meta.dot};"
            onclick={() => filter = tab}
            aria-pressed={filter === tab}
            aria-label="Filter to {meta.label} ({b.count})"
          >
            <span class="stage-top">
              <span class="stage-dot" aria-hidden="true"></span>
              <span class="stage-name">{meta.label}</span>
              <span class="stage-ct">{b.count}</span>
            </span>
            <span class="stage-amt">{b.value > 0 ? money(b.value) : '—'}</span>
            {#if b.remaining > 0}
              <span class="stage-note">{money(b.remaining)} open</span>
            {:else}
              <span class="stage-note clear">settled</span>
            {/if}
          </button>
        {/each}
      </div>
    </Panel>
  {/if}

  <!-- ───────── PROJECT BOARD ─────────
       Open section holding the true objects: each project is a CARBON card —
       flat panel fill, hairline, 14px radius — carrying value, schedule,
       crew, stage + balance. Editorial text tabs (existing `filter` state)
       plus a quiet sort control (existing `sortMode` state) live in the
       section header. openCommercial / openClient untouched. -->
  <Panel span={12}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">{filter === 'all' ? 'All projects' : filter === 'active' ? 'On site' : filter === 'upcoming' ? 'On the books' : 'Wrapped'}</span>
        <h2 class="phead-title">Projects</h2>
      </div>
      <div class="board-tools">
        <div class="tabs" role="tablist" aria-label="Filter projects">
          {#each filterTabs as t (t.value)}
            <button
              type="button"
              role="tab"
              aria-selected={filter === t.value}
              class="tab"
              class:on={filter === t.value}
              onclick={() => filter = t.value}
            >
              {t.label}
              <span class="tab-ct">{t.count}</span>
            </button>
          {/each}
        </div>
        <label class="sort" aria-label="Sort projects">
          <select bind:value={sortMode}>
            <option value="schedule">By schedule</option>
            <option value="value">By value</option>
            <option value="balance">By balance owing</option>
            <option value="name">By name</option>
          </select>
        </label>
      </div>
    {/snippet}

    {#if filtered.length === 0}
      <!-- Two different nothings. With projects on file, an empty board means
           the search/filter hid them — offering "New project" there sent Sam
           to create a duplicate of a record he already had. -->
      {#if allCommercial.length > 0}
        <EmptyState
          icon="building"
          title={q.trim() ? 'No projects match this search' : `No ${filter === 'all' ? '' : filter + ' '}projects right now`}
          hint={`${allCommercial.length} project${allCommercial.length === 1 ? '' : 's'} on file — clear the search or switch tabs to see them.`}
          actionLabel="Show all projects"
          onaction={() => { filter = 'all'; q = ''; }}
        />
      {:else}
        <EmptyState
          icon="building"
          title="No commercial projects yet"
          hint="Track a multi-day job — schedule, crew, contract value and balance in one board."
          actionLabel="New project"
          onaction={newProject}
        />
      {/if}
    {:else}
      <div class="proj-grid">
        {#each filtered as cj (cj.id)}
          {@const status = stageOf(cj)}
          {@const meta   = commercialStageMeta(status)}
          {@const live   = isActive(cj)}
          {@const total  = valueOf(cj)}
          {@const remaining = remainingOf(cj)}
          {@const paid   = isInvoicePaid(cj)}
          {@const pay    = payMeta(cj)}
          {@const crew   = crewLabel(cj)}
          {@const co     = cj.clientId}
          <article class="proj" class:is-live={live} class:solo={filtered.length === 1} style="--dot: {meta.dot};">
            <button class="proj-open" type="button" onclick={() => openCommercial(cj.id)} aria-label="Open {nameOf(cj)}">
              <header class="proj-head">
                <span class="proj-ava" style="background: {colorFor(nameOf(cj))};" aria-hidden="true">{initials(cj.contactCompany || nameOf(cj))}</span>
                <span class="proj-id-block">
                  <span class="proj-name">{nameOf(cj)}</span>
                  {#if cj.contactCompany && cj.projectName}
                    <span class="proj-sub">{cj.contactCompany}</span>
                  {:else if cj.siteAddress}
                    <span class="proj-sub">{cj.siteAddress}</span>
                  {/if}
                </span>
                <span class="st-pill" style="--dot: {meta.dot};">
                  {live ? 'On site' : meta.label}
                </span>
              </header>

              <div class="proj-money">
                <span class="proj-value">{total > 0 ? money(total) : '—'}</span>
                <span class="proj-bal" class:owed={remaining > 0} class:clear={remaining === 0 && total > 0}>
                  {paid ? 'Paid in full' : remaining > 0 ? money(remaining) + ' due' : total > 0 ? 'Settled' : 'No value yet'}
                </span>
              </div>

              {#if live && cj.scheduleStart}
                <div class="proj-sched">
                  <span class="proj-days">{dayOnSite(cj)}</span>
                </div>
              {/if}

              <dl class="proj-meta">
                <div class="proj-fact">
                  <dt><Icon name="calendar" size={12} /> Schedule</dt>
                  <dd>{relativeSchedule(cj)}</dd>
                </div>
                <div class="proj-fact">
                  <dt><Icon name="crew" size={12} /> Crew · site</dt>
                  <dd>{crew || cj.siteAddress || '—'}</dd>
                </div>
                <div class="proj-fact">
                  <dt><Icon name="dollar" size={12} /> Payment</dt>
                  <dd><span class="pay-pill" data-tone={pay.tone}>{pay.label}</span></dd>
                </div>
              </dl>
            </button>
            {#if co}
              <button class="proj-client" type="button" onclick={() => openClient(co)}>
                Open client <Icon name="arrow-right" size={12} />
              </button>
            {/if}
          </article>
        {/each}
      </div>
    {/if}
  </Panel>

</div>

<style>
  /* ───────── Open header ─────────
     command-band / cb-stack scaffold comes from app.css (shared with the
     other cockpit pages). Here: the title block, search + primary action,
     and the open stat row. */
  .band-head { display: flex; flex-direction: column; gap: var(--s-2); min-width: 0; }
  .band-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
  }
  .band-sub { font-size: var(--t-sm); color: var(--ink-2); font-weight: 500; }
  .band-sub strong {
    color: var(--ink-1);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  /* Ink in weight: a red figure in the sub line is the one colouring the
     grammar keeps off numbers. */
  .band-owed { color: var(--ink-0); font-weight: 600; font-variant-numeric: tabular-nums; }

  .band-actions {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex-wrap: wrap;
    flex-shrink: 0;
  }
  /* Search field — quiet inset surface, cobalt focus. */
  .search {
    display: inline-flex;
    align-items: center;
    gap: var(--s-2);
    background: var(--fill-rest);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    padding: 0 var(--s-4);
    height: 44px;
    color: var(--ink-3);
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .search:focus-within { border-color: var(--accent-edge); background: rgba(255,255,255,0.05); color: var(--ink-1); }
  .search input {
    appearance: none;
    background: transparent;
    border: none;
    outline: none;
    font: inherit;
    font-size: var(--t-sm);
    color: var(--ink-0);
    width: 220px;
    max-width: 46vw;
  }
  .search input::placeholder { color: var(--ink-3); }
  /* Hide the platform's own clear glyph so there are never two. */
  .search input::-webkit-search-cancel-button { appearance: none; display: none; }
  .search-clear {
    appearance: none;
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    flex: none;
    padding: 0;
    background: none;
    border: none;
    border-radius: 50%;
    color: var(--ink-3);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .search-clear:hover { color: var(--ink-0); background: rgba(255,255,255,0.07); }
  .search-clear:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  /* Invisible thumb-sized hit rail around a 22px glyph. */
  .search-clear::after { content: ''; position: absolute; inset: -11px; }
  /* New project — the page's one primary action. Flat cobalt, neutral shadow. */
  .new-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 44px;
    padding: 0 18px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: #fff;
    background: var(--cwc-cobalt);
    border: 1px solid var(--accent-edge);
    border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    box-shadow: 0 1px 2px rgba(0,0,0,0.35);
    transition: filter var(--d-fast) var(--ease-out);
  }
  .new-btn:hover  { filter: brightness(1.05); }
  .new-btn:active { filter: brightness(0.96); }

  /* Open stat row — the four money stats divided by hairlines, no boxes. */
  .stat-row {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    margin-top: var(--s-1);
  }
  .stat-cell { min-width: 0; padding: 0 var(--s-5); border-left: 1px solid var(--line); }
  .stat-cell:first-child { padding-left: 0; border-left: none; }

  /* ───────── Section header shared bits ───────── */
  .phead { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .phead-title {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    line-height: 1;
  }
  .phead-meta {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
    align-self: flex-start;
  }

  /* ───────── Needs-attention rail ─────────
     Unboxed hairline rows in the page's row vocabulary. Tone lives in a 3px
     left rail and in the flag word's ink — no tinted chips, no fills. The
     amount is the row's decision number and sits right, tabular. */
  .att-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .att-list > li + li { border-top: 1px solid var(--line); }
  .att-row {
    appearance: none;
    width: 100%;
    display: grid;
    grid-template-columns: 6px minmax(0, 1fr) auto auto 16px;
    align-items: center;
    gap: var(--s-4);
    background: none;
    border: none;
    border-radius: var(--r-sm);
    padding: 11px var(--s-2);
    min-height: 56px;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  /* No hover slide — the row states a project's money in a tabular column,
     and a column that shifts under the cursor stops lining up. Fill only. */
  .att-row:hover { background: var(--fill-hover); }
  .att-row:hover .att-go { color: var(--ink-1); }
  .att-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  /* A 6px dot, not a 3px rail — the exception's tone, at the grammar's one
     size. Undated and no-value are gaps, not money at risk, so they are the
     quiet ink dot. */
  .att-rail { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4); justify-self: center; align-self: center; }
  .att-rail[data-flag="overdue"]  { background: var(--negative); }
  .att-rail[data-flag="unbilled"] { background: var(--negative); }
  .att-rail[data-flag="aging"]    { background: var(--amber); }
  .att-rail[data-flag="undated"]  { background: var(--ink-4); }
  .att-rail[data-flag="novalue"]  { background: var(--ink-4); }
  /* Dispatch gap: the crew is on site and no other surface knows. Cobalt —
     this is work in motion, not money at risk. */
  .att-rail[data-flag="undispatched"] { background: var(--accent); }
  /* Reporting gap: real money missing from every revenue figure. Amber, the
     board's money-attention tone. */
  .att-rail[data-flag="uncounted"]    { background: var(--amber); }
  .att-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .att-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .att-detail {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .att-flag {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
    white-space: nowrap;
  }
  /* The flag word is ink; the row's dot (below) carries its tone. */
  .att-flag[data-flag="overdue"], .att-flag[data-flag="unbilled"],
  .att-flag[data-flag="aging"], .att-flag[data-flag="uncounted"] { color: var(--ink-1); }
  .att-flag[data-flag="undispatched"] { color: var(--ink-1); }
  .att-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    text-align: right;
    min-width: 84px;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .att-go { color: var(--ink-3); display: inline-flex; align-items: center; transition: color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out); }
  .att-more {
    margin: 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.5;
  }

  /* ───────── Value by stage — open cells ─────────
     One row of stage cells separated by hairlines, not boxes. Label + dot,
     amount at 600, a thin cobalt fill bar scaled to the largest stage, and
     the balance still open. Each cell is a button (filter jump). */
  .stage-row { display: flex; min-width: 0; }
  .stage {
    appearance: none;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    background: none;
    border: none;
    border-left: 1px solid var(--line);
    border-radius: 0;
    flex: 1 1 0;
    min-width: 0;
    min-height: 44px;
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    padding: var(--s-1) var(--s-5);
    transition: background var(--d-fast) var(--ease-out);
  }
  .stage:first-child { border-left: none; padding-left: 0; }
  .stage:hover { background: rgba(255,255,255,0.02); }
  .stage:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }
  .stage-top { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .stage-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--dot);
    flex: none;
  }
  .stage-name {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .stage.on .stage-name { color: var(--ink-0); }
  .stage-ct {
    margin-left: auto;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-4);
    font-variant-numeric: tabular-nums;
    flex: none;
  }
  .stage.on .stage-ct { color: var(--cwc-cobalt-2); }
  .stage-amt {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01";
    white-space: nowrap;
  }
  /* Thin fill bar — one flat cobalt system across every stage; the active
     stage's fill goes full-strength. No gradients. */
  /* (The stage track and its cobalt fill — each stage's value as a width
     against the biggest, floored at 6% so an empty stage still drew — are
     gone. The amount is printed a line above.) */
  .stage-note {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .stage-note.clear { color: var(--ink-4); }

  /* ───────── Board tabs + sort ─────────
     Editorial text tabs — no pill box. Active = ink-0 with a 2px cobalt
     underline. A quiet native select carries the existing sortMode state. */
  .board-tools {
    display: flex;
    align-items: center;
    gap: var(--s-5);
    flex-wrap: wrap;
    min-width: 0;
  }
  .tabs { display: inline-flex; align-items: center; gap: var(--s-4); flex-wrap: wrap; }
  .tab {
    appearance: none;
    background: none;
    border: none;
    cursor: pointer;
    font: inherit;
    position: relative;
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    padding: 6px 2px;
    min-height: 36px;
    transition: color var(--d-fast) var(--ease-out);
  }
  .tab:hover { color: var(--ink-1); }
  .tab:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }
  .tab.on { color: var(--ink-0); }
  .tab.on::after {
    content: '';
    position: absolute;
    left: 0; right: 0; bottom: 0;
    height: 2px;
    border-radius: 2px;
    background: var(--accent);
  }
  .tab-ct {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-4);
    font-variant-numeric: tabular-nums;
  }
  .tab.on .tab-ct { color: var(--cwc-cobalt-2); }

  .sort { position: relative; display: inline-flex; }
  .sort select {
    appearance: none;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    background: var(--fill-rest);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    padding: 0 30px 0 12px;
    height: 36px;
    cursor: pointer;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .sort select:hover { border-color: var(--line-2); }
  .sort::after {
    content: '';
    position: absolute;
    right: 12px; top: 50%;
    width: 6px; height: 6px;
    border-right: 1.5px solid var(--ink-3);
    border-bottom: 1.5px solid var(--ink-3);
    transform: translateY(-70%) rotate(45deg);
    pointer-events: none;
  }

  /* ───────── Project cards ─────────
     True floating objects — the only card chrome on the page. Flat panel
     fill, hairline, 14px radius, neutral shadow. Live projects carry a 2px
     cobalt left edge. */
  /* Fluid, not breakpointed. The card has ONE minimum readable width; the
     browser decides how many fit. This replaced a 12-col track plus a 1100px
     media query plus an !important span override — three rules doing what one
     minmax does, and one of them was a breakpoint the design law doesn't
     have. A lone card takes the full row so it doesn't float half-empty. */
  .proj-grid {
    display: grid;
    /* min(360px, 100%): on a 343px phone column a 360px floor made every
       project card 17px wider than the page (the right edge of each card,
       and its money, was clipped). */
    grid-template-columns: repeat(auto-fill, minmax(min(360px, 100%), 1fr));
    gap: var(--s-4);
  }
  .proj.solo { grid-column: 1 / -1; }
  .proj {
    display: flex;
    flex-direction: column;
    min-width: 0;
    background: var(--panel-fill);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-xl);
    box-shadow: var(--panel-shadow);
    overflow: hidden;
    transition: border-color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  /* No hover lift. */
  .proj:hover { border-color: var(--line-2); }
  /* On site is said by the stage mark ("On site"), not by a cobalt edge. */
  .proj-open {
    appearance: none;
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    width: 100%;
    text-align: left;
    font: inherit;
    color: inherit;
    background: transparent;
    border: none;
    padding: var(--s-4);
    cursor: pointer;
  }
  .proj-open:focus-visible { outline: 2px solid var(--accent); outline-offset: -3px; border-radius: var(--r-md); }

  .proj-head { display: flex; align-items: center; gap: var(--s-3); min-width: 0; }
  /* Monogram — flat muted solid per name (no gradient, no glow). */
  .proj-ava {
    width: 38px; height: 38px;
    flex-shrink: 0;
    border-radius: var(--r-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    color: #fff;
  }
  .proj-id-block { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .proj-name {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .proj-sub {
    font-size: var(--t-xs);
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Stage pill — status chip, the one place r-pill + stage color live. */
  .st-pill {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 3px 0;
    border-radius: 0;
    color: var(--ink-1);
    background: transparent;
    border: none;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .st-pill::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; background: var(--dot); }

  /* Money row — ink-first headline number + balance state. */
  .proj-money { display: flex; align-items: baseline; justify-content: space-between; gap: var(--s-3); flex-wrap: wrap; }
  .proj-value {
    font-family: var(--font-display);
    font-size: var(--t-2xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01";
  }
  .proj-bal {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .proj-bal.owed  { color: var(--ink-0); font-weight: 600; }
  .proj-bal.clear { color: var(--ink-3); }

  /* Schedule strip — flat cobalt progress + the days-on-site chip. */
  .proj-sched { display: flex; align-items: center; gap: var(--s-3); min-width: 0; }
  /* (The schedule progress rail is gone — "day 3 of 8" beside it is the
     reading, and a rail is the one shape G3 names.) */
  .proj-days {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    white-space: nowrap;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
  }

  /* Quiet meta rows — schedule / crew / payment, label left, value right. */
  .proj-meta {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    margin: 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .proj-fact { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); min-width: 0; }
  .proj-fact dt {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    flex-shrink: 0;
  }
  .proj-fact dd {
    margin: 0;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-1);
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    font-variant-numeric: tabular-nums;
  }
  .pay-pill {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 2px 0;
    border-radius: 0;
    border: none;
    color: var(--ink-3);
    background: transparent;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  /* Payment state is a dot and a word, not a green or amber capsule. */
  .pay-pill[data-tone="green"], .pay-pill[data-tone="amber"] { color: var(--ink-1); }
  .pay-pill[data-tone="green"]::before, .pay-pill[data-tone="amber"]::before {
    content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    margin-right: 6px; vertical-align: 1px;
  }
  .pay-pill[data-tone="green"]::before { background: var(--green); }
  .pay-pill[data-tone="amber"]::before { background: var(--amber); }
  .pay-pill[data-tone="muted"] { color: var(--ink-3); }

  /* Secondary "open client" affordance, footed under the card. */
  .proj-client {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    align-self: flex-start;
    margin: 0 var(--s-4) var(--s-4);
    padding: 8px 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    background: transparent;
    border: none;
    cursor: pointer;
    transition: gap var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .proj-client:hover { color: var(--ink-0); gap: 9px; }
  .proj-client:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }

  /* (The bespoke .empty* block is gone — this page renders the shared
     <EmptyState> component now, which carries its own styles.) */

  /* ───────── Responsive ─────────
     Two blocks, no more. The card grid needs none of them — it is fluid. The
     .bento collapses to one column < 900px (app.css); here the stat row and
     stage cells refold and touch targets grow to 44px. */
  @media (max-width: 900px) {
    .stage-row { display: grid; grid-template-columns: 1fr 1fr; }
    .stage { border-left: none; padding: var(--s-3) 0; }
    .stage:nth-child(even) { border-left: 1px solid var(--line); padding-left: var(--s-4); }
    .stage:nth-child(n+3) { border-top: 1px solid var(--line); }
  }
  @media (max-width: 720px) {
    /* Search takes its own full row (a squeezed "Search projects," was all
       that fit beside the button), and New project sits under it as the
       page's one primary. */
    .band-actions { width: 100%; flex-wrap: wrap; }
    .search { flex: 1 1 100%; }
    .search input { width: 100%; max-width: none; }
    .new-btn { flex: 0 0 auto; min-height: 44px; }
    /* The quartet leaves the phone: active, pipeline and outstanding are the
       sub line word for word, and at 480px each one was a 46px figure on a
       row of its own — a screen of numbers before the board. */
    .stat-row { display: none; }
    .tab { min-height: 44px; }
    .sort select { height: 44px; }
    .proj-value { font-size: var(--t-xl); }
    /* Attention rows read top-down: the project, what is wrong with it, then
       the why in full. The flag word used to sit UNDER a detail line cut off
       at "the Day Sheet and /j…", and a zero amount printed a lone dash. */
    .att-row { grid-template-columns: 6px minmax(0, 1fr) auto; row-gap: 2px; align-items: start; }
    .att-body { display: contents; }
    .att-rail { grid-column: 1; grid-row: 1; align-self: center; }
    .att-name { grid-column: 2; grid-row: 1; }
    .att-flag { grid-column: 2; grid-row: 2; justify-self: start; white-space: normal; color: var(--ink-1); }
    .att-detail { grid-column: 2; grid-row: 3; white-space: normal; overflow: visible; line-height: 1.4; }
    .att-amt  { grid-column: 3; grid-row: 1; min-width: 0; }
    .att-amt:empty { display: none; }
    .att-go { display: none; }
    /* The quick-add disc is this screen's one filled control on a phone;
       the page's own create steps down to the house button beside search. */
    .new-btn { background: var(--bg-2); border-color: var(--line-2); color: var(--ink-0); box-shadow: none; }
  }
  @media (max-width: 480px) {
    .stat-row { grid-template-columns: 1fr; }
    .stat-cell, .stat-cell:nth-child(odd) { padding: 0; border-left: none; }
  }
</style>
