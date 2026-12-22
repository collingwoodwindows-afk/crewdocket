<script>
  // Month drill — focused deep-look at the current calendar month with a
  // same-day-of-month comparison to last month (so you know the *run rate*,
  // not just the total). Visual matches WeekDrill: hairline blocks, weekly
  // bars, by-service / by-client / jobs tabs.
  //
  // Tabs:
  //   Overview   — this month vs last (same-day), weekly bars, totals
  //   By client  — top clients this month
  //   By service — service mix
  //   By cleaner — cleaner breakdown for the month
  //   Jobs       — all jobs touching this month

  import { store } from './store.svelte.js';
  import { openJob, openClient, openCleaner } from './drills.svelte.js';
  import { money, moneyExact, todayISO, fmtTime, displayCleaner, relativeDay } from './format.js';
  import { workerNoun } from './trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker  = $derived(workerNoun({ cap: true }));
  const worker  = $derived(workerNoun());
  import { jobCut, salesCut, ownerRevenue, isJobDone, isJobPaid, isJobCash, isInvoicePaid, normCleaner, extraCleanerOf, extraSignedAmount, documentHstRate, isOwner } from './pay.js';
  import { invoiceBalance, invoiceDue } from './format.js';
  import Modal from './Modal.svelte';
  import DrillShell from './DrillShell.svelte';
  import CashBadge from './CashBadge.svelte';

  let { open = $bindable(false), anchor = null } = $props();
  function close() { open = false; }

  const today = $derived(todayISO());
  let tab = $state('overview');

  let monthOffset = $state(0);
  $effect(() => { if (open) monthOffset = anchor ?? 0; });

  function iso(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function monthRange(offsetMonths) {
    const t = new Date(today + 'T12:00:00');
    const start = new Date(t.getFullYear(), t.getMonth() + offsetMonths, 1);
    const end   = new Date(t.getFullYear(), t.getMonth() + offsetMonths + 1, 0);
    const dayInMonth = offsetMonths === 0 ? t.getDate() : end.getDate();
    return { start: iso(start), end: iso(end), startD: start, endD: end, dayInMonth, monthIdx: start.getMonth(), year: start.getFullYear() };
  }

  const cur  = $derived(monthRange(monthOffset));
  const prev = $derived(monthRange(monthOffset - 1));

  function jobsIn(range) {
    return store.jobs.filter(j => j.date && j.date >= range.start && j.date <= range.end);
  }
  // Run-rate compare: only count jobs in `range` that fall on or before the
  // same day-of-month we're at now, so "this month so far" lines up with
  // "last month through the same date".
  //
  // THE CLAMP IS LOAD-BEARING. `new Date(2026, 1, 31)` is not Feb 31 — JS rolls
  // it to Mar 3. On the 29th/30th/31st of any month, the cap date for the
  // PREVIOUS month landed inside the month after it, and because the filter is
  // `>= range.start && <= cap`, "last month, same day" silently swallowed the
  // first few days of the current month. Every 31st, February's comparison
  // number was February plus three days of March. Clamp to the last real day.
  function jobsInToDate(range, throughDay) {
    const lastDay = new Date(range.startD.getFullYear(), range.startD.getMonth() + 1, 0).getDate();
    const day = Math.max(1, Math.min(throughDay, lastDay));
    const cap = iso(new Date(range.startD.getFullYear(), range.startD.getMonth(), day));
    return {
      jobs: store.jobs.filter(j => j.date && j.date >= range.start && j.date <= cap),
      day, cap,
      // True when the prior month simply ran out of days before reaching the
      // day-of-month we're on — Feb has no 30th to compare a Mar 30 against.
      clamped: day < throughDay
    };
  }

  const curJobs       = $derived(jobsIn(cur));
  const prevJobs      = $derived(jobsIn(prev));
  // BOTH sides of the comparison are capped at the same day-of-month.
  //
  // The bug this closes: `curTotal` sums EVERY job dated inside the current
  // month — including work scheduled for days that have not happened yet —
  // while the baseline stopped at today's day-of-month. So the headline delta
  // measured "this month's whole order book" against "last month through the
  // 12th" and reported the gap as growth. A month with a heavy back half read
  // as +90% on the 3rd.
  const curToDateSet  = $derived(monthOffset === 0 ? jobsInToDate(cur, cur.dayInMonth) : null);
  const curJobsToDate = $derived(curToDateSet ? curToDateSet.jobs : curJobs);
  const prevToDateSet = $derived(monthOffset === 0 ? jobsInToDate(prev, cur.dayInMonth) : null);
  const prevJobsToDate= $derived(prevToDateSet ? prevToDateSet.jobs : prevJobs);
  // A partial month compared against a full one is not a comparison. `partial`
  // drives the wording everywhere the delta is shown.
  const partial       = $derived(monthOffset === 0);
  const prevClamped   = $derived(!!prevToDateSet?.clamped);
  // Paging FORWARD puts a month of pure forecast on screen, and its baseline
  // ("last month") may be the month currently in progress — a full order book
  // against a month that is only part-traded. Neither side is wrong; the
  // comparison is, unless it says so.
  const futureMonth   = $derived(monthOffset > 0);
  const baselineLive  = $derived(monthOffset === 1);

  // Every dollar on this drill is pay.js ownerRevenue(j) — Sam's actual take,
  // not the contractor's list price. This drill's own comment claimed its
  // profit number "matches Admin / OwnerDrill so all profit numbers in the app
  // agree", but it summed raw j.total while computeOwnerStats.profitMonth has
  // always summed ownerRevenue — so any month holding a Dazzle house reported
  // a higher month profit here than the Owner drill did for the same month.
  function sum(jobs) { return jobs.reduce((s, j) => s + ownerRevenue(j), 0); }
  // True when a job's list price and Sam's take differ (contractor sub-job).
  const isSplit = (j) => Math.abs(ownerRevenue(j) - (Number(j.total) || 0)) > 0.005;

  // Contractor sub-jobs are in these totals and NOT in the Calendar's own
  // week and month readings (which are the dispatch board). Saying how many
  // is what makes the two figures agree on sight.
  const curContract = $derived(curJobs.filter(j => j.contractorId).length);
  const curTotal        = $derived(sum(curJobs));
  const curTotalToDate  = $derived(sum(curJobsToDate));
  const prevTotalToDate = $derived(sum(prevJobsToDate));
  // Work already on the books for the rest of the month — the part of
  // curTotal that has not happened yet.
  const bookedAhead     = $derived(Math.round((curTotal - curTotalToDate) * 100) / 100);

  const curDone        = $derived(curJobs.filter(isJobDone));
  const curDoneVal     = $derived(sum(curDone));
  // PAID subset — cash basis matches /admin Profit page so the month
  // profit number agrees with the lifetime one Sam sees on Profit cockpit.
  const curPaid        = $derived(curDone.filter(isJobPaid));
  const curPaidVal     = $derived(sum(curPaid));
  // Cleaner cuts on this month's paid jobs — exclude Sam (owner pays self
  // = no expense). Matches Admin/OwnerDrill convention.
  const curOwed        = $derived(curPaid.filter(j => !isOwner(j.cleaner)).reduce((s, j) => s + jobCut(j), 0));
  // Sales commissions earned this month (Ian's cut on paid jobs).
  const curSalesComm   = $derived(curPaid.reduce((s, j) => s + salesCut(j), 0));
  // Bonuses + deductions logged against crew this month (signed). Exclude
  // Sam's own. Same shape as Admin's bonusesNet so the math ties out.
  const curBonusesNet  = $derived((store.cleanerExtras || [])
    .filter(e => !isOwner(extraCleanerOf(e)))
    .filter(e => e.date && e.date >= cur.start && e.date <= cur.end)
    .reduce((s, e) => s + extraSignedAmount(e), 0));
  // NET profit for the month: paid revenue − labor − sales − bonuses.
  // Matches Admin / OwnerDrill formula so all profit numbers in the app agree.
  const curProfit      = $derived(Math.round((curPaidVal - curOwed - curSalesComm - curBonusesNet) * 100) / 100);

  // AR generated this month. The rate is the invoice's OWN stamped rate
  // (documentHstRate), which is what computeOwnerStats uses for arOpenTotal —
  // so this month's AR slice and the Owner drill's open-book figure gross up
  // identically instead of one reading the compiled 13% and the other the
  // document's.
  const curInvoices    = $derived(store.invoices.filter(i => i.date && i.date >= cur.start && i.date <= cur.end));
  const curAR          = $derived(curInvoices.filter(i => !isInvoicePaid(i)).reduce((s, i) => s + invoiceBalance(i, documentHstRate(i)), 0));

  // Like against like: to-date vs to-date for the live month, full vs full for
  // a closed one.
  const delta          = $derived(prevTotalToDate > 0
    ? Math.round(((curTotalToDate - prevTotalToDate) / prevTotalToDate) * 100)
    : null);
  const deltaSwing     = $derived(Math.round((curTotalToDate - prevTotalToDate) * 100) / 100);

  // Where the month lands.
  //
  // The old projection took `curTotal / dayInMonth × daysInMonth`, but
  // curTotal ALREADY contained every job booked for the rest of the month. So
  // future work was counted once in the numerator and then extrapolated across
  // the whole month again — a month with its work front-loaded onto the books
  // projected far above anything that could actually happen.
  //
  // Now: the run rate is built from elapsed days only, and the forecast is
  // to-date actuals plus whichever is larger of (a) what's already booked for
  // the remaining days and (b) what the elapsed pace implies for them. Both
  // inputs are surfaced so the number is inspectable rather than magic.
  const projection     = $derived.by(() => {
    if (monthOffset !== 0 || cur.dayInMonth === 0) return null;
    const daysInMonth = cur.endD.getDate();
    const daysLeft    = Math.max(0, daysInMonth - cur.dayInMonth);
    const perDay      = curTotalToDate / cur.dayInMonth;
    const pacedRest   = perDay * daysLeft;
    const rest        = Math.max(bookedAhead, pacedRest);
    return {
      total: Math.round((curTotalToDate + rest) * 100) / 100,
      perDay, daysLeft, pacedRest, bookedAhead,
      // Which input won — the forecast should say why it is the number it is.
      basis: daysLeft === 0 ? 'done' : (bookedAhead >= pacedRest ? 'booked' : 'pace')
    };
  });

  // Weekly bars — the month cut into 7-day blocks from the 1st.
  //
  // TWO HONESTY PROBLEMS THIS FIXES, both about bar width lying about bucket
  // width:
  //   1. The final block is whatever is left over — 2 days in February, 3 in a
  //      31-day month — but it was drawn at the same width and compared by
  //      height against blocks holding seven. A short tail always read as a
  //      collapse in business. Each bucket now carries its real day count and
  //      the tail is labelled and marked partial.
  //   2. Blocks made of days that have not happened yet were drawn identically
  //      to blocks of completed trading, so next week's empty bar read as a
  //      dead week rather than an unwritten one. `future` / `elapsed` mark it.
  const weeklyBars = $derived.by(() => {
    const buckets = [];
    const daysInMonth = cur.endD.getDate();
    let weekStart = 1;
    while (weekStart <= daysInMonth) {
      const weekEnd = Math.min(weekStart + 6, daysInMonth);
      const startDate = new Date(cur.startD.getFullYear(), cur.startD.getMonth(), weekStart);
      const endDate   = new Date(cur.startD.getFullYear(), cur.startD.getMonth(), weekEnd);
      const startIso = iso(startDate);
      const endIso   = iso(endDate);
      const days     = weekEnd - weekStart + 1;
      const wJobs = curJobs.filter(j => j.date >= startIso && j.date <= endIso);
      const total = sum(wJobs);
      // How many of this block's days have actually been traded.
      const elapsed = today < startIso ? 0
        : today > endIso ? days
        : (Number(today.slice(8, 10)) - weekStart + 1);
      buckets.push({
        label: `${startDate.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })} – ${endDate.getDate()}`,
        total,
        days,
        // Per-day is the only figure comparable ACROSS buckets of unequal
        // width. The bar still draws the total (that is what a month's shape
        // looks like); this is what the footnote leans on.
        perDay: days > 0 ? total / days : 0,
        count: wJobs.length,
        done: wJobs.filter(isJobDone).length,
        short: days < 7,
        elapsed,
        future: elapsed === 0 && startIso > today,
        partial: elapsed > 0 && elapsed < days,
        contains_today: today >= startIso && today <= endIso
      });
      weekStart += 7;
    }
    return buckets;
  });
  const tailBucket = $derived(weeklyBars.find(w => w.short) || null);

  // O(1) client lookups — shared by the client rollup and the jobs table
  // (which was running a store.clients.find() per rendered row).
  const clientById = $derived(new Map(store.clients.map(c => [c.id, c])));

  // Top clients (by total revenue this month)
  const byClient = $derived.by(() => {
    const m = new Map();
    for (const j of curDone) {
      if (!j.clientId) continue;
      if (!m.has(j.clientId)) m.set(j.clientId, { count: 0, total: 0 });
      const e = m.get(j.clientId);
      e.count += 1;
      e.total += ownerRevenue(j);
    }
    return Array.from(m.entries())
      .map(([id, e]) => ({ id, name: clientById.get(id)?.name || 'Unknown', count: e.count, total: e.total }))
      .sort((a, b) => b.total - a.total);
  });

  // By service
  const byService = $derived.by(() => {
    const m = new Map();
    for (const j of curDone) {
      const svc = j.service || 'Other';
      if (!m.has(svc)) m.set(svc, { count: 0, total: 0 });
      const e = m.get(svc);
      e.count += 1;
      e.total += ownerRevenue(j);
    }
    return Array.from(m.entries())
      .map(([svc, e]) => ({ svc, ...e }))
      .sort((a, b) => b.total - a.total);
  });

  // By cleaner — includes cash collected by each crew member this month.
  // Cash is summed by `cashCollector` (the person who took the money), which
  // may differ from `cleaner` (the assignee) on contractor sub-jobs.
  const byCleaner = $derived.by(() => {
    const m = new Map();
    for (const j of curDone) {
      const cn = j.cleaner || '(unassigned)';
      if (!m.has(cn)) m.set(cn, { count: 0, total: 0, cut: 0, cash: 0, key: j.cleaner ? normCleaner(cn) : '' });
      const e = m.get(cn);
      e.count += 1;
      e.total += ownerRevenue(j);
      e.cut += jobCut(j);
    }
    for (const j of curDone) {
      if (!isJobCash(j)) continue;
      const collector = j.cashCollector || j.cleaner || '(unassigned)';
      if (!m.has(collector)) m.set(collector, { count: 0, total: 0, cut: 0, cash: 0, key: (j.cashCollector || j.cleaner) ? normCleaner(collector) : '' });
      // Cash held is physical money in someone's pocket — that's the amount
      // the customer handed over (j.total), not Sam's post-split share.
      m.get(collector).cash += Number(j.total) || 0;
    }
    return Array.from(m.entries())
      .map(([cn, e]) => ({ cleaner: cn, ...e }))
      .sort((a, b) => b.total - a.total);
  });

  function deltaTone(d) {
    if (d == null) return 'neutral';
    if (d > 0) return 'green';
    if (d < 0) return 'red';
    return 'neutral';
  }
  const deltaT = $derived(deltaTone(delta));

  const monthLabel = $derived(cur.startD.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' }));
  const navLabel   = $derived(monthOffset === 0 ? 'This month' : monthOffset === -1 ? 'Last month' : `${Math.abs(monthOffset)} mo ${monthOffset < 0 ? 'ago' : 'ahead'}`);
</script>

<Modal bind:open title="" size="xl" onclose={close}>
  {#snippet children()}
    <DrillShell
      accent="indigo"
      eyebrow="Month · {navLabel}"
      title={monthLabel}
      amount={money(curTotal)}
      amountSub="booked · {curJobs.length} job{curJobs.length === 1 ? '' : 's'}{curContract ? ' (' + curContract + ' contractor)' : ''} · {curDone.length} done"
      bind:active={tab}
      tabs={[
        { key: 'overview', label: 'Overview' },
        { key: 'clients',  label: 'By client',  count: byClient.length },
        { key: 'services', label: 'By service', count: byService.length },
        { key: 'cleaners', label: `By ${worker}`, count: byCleaner.length },
        { key: 'jobs',     label: 'Jobs',       count: curJobs.length }
      ]}
    >
      {#snippet statusRow()}
        {#if delta != null}
          <span class="pill" data-tone={deltaT}>
            {delta > 0 ? '+' : ''}{delta}% vs last month{partial ? `, both through day ${cur.dayInMonth}` : ''}
          </span>
        {/if}
        {#if projection && monthOffset === 0}
          <span class="pill" data-tone="neutral">Month-end forecast · {money(projection.total)}</span>
        {/if}
        <span class="pill" data-tone={curAR > 0 ? 'amber' : 'neutral'}>AR generated · {money(curAR)}</span>
        <!-- A loss is the exception worth a dot; an ordinary month is words. -->
        <span class="pill" data-tone={curProfit < 0 ? 'red' : 'neutral'}>Profit · {money(curProfit)}</span>
      {/snippet}

      {#snippet primary()}
        <div class="nav-row">
          <button class="navbtn" type="button" onclick={() => monthOffset -= 1} aria-label="Previous month">‹ Prev</button>
          <button class="navbtn" type="button" onclick={() => monthOffset = 0} disabled={monthOffset === 0}>This month</button>
          <button class="navbtn" type="button" onclick={() => monthOffset += 1} aria-label="Next month">Next ›</button>
        </div>
      {/snippet}

      {#snippet children()}
        {#if tab === 'overview'}
          <!-- The month's weeks as a ledger. It was a bar chart: five cobalt
               columns scaled to the biggest week, which wrapped to a second
               row on a phone and asked the reader to compare heights the
               figures under them already stated. The rows print the figure,
               the count and the one note a height could not carry. -->
          <section class="band">
            <header class="band-head">
              <h4>Week by week</h4>
              <span class="dim">{monthLabel}</span>
            </header>
            <div class="weekbars">
              {#each weeklyBars as w, i (i)}
                <div class="wk" class:current={w.contains_today} class:future={w.future}>
                  <div class="wk-val mono num">{w.total > 0 ? money(w.total) : '—'}</div>
                  <div class="wk-cnt">{w.count} job{w.count === 1 ? '' : 's'}{w.done > 0 ? ' · ' + w.done + ' done' : ''}</div>
                  <div class="wk-label">{w.label}</div>
                  <!-- The two things a bar height cannot say for itself. -->
                  <div class="wk-note">
                    {#if w.short}{w.days}-day block{:else if w.future}not yet traded{:else if w.partial}{w.elapsed} of {w.days} days{:else}&nbsp;{/if}
                  </div>
                </div>
              {/each}
            </div>
            <p class="basis">
              Blocks are 7 calendar days counted from the 1st{#if tailBucket}, so the last one is
              {tailBucket.days} day{tailBucket.days === 1 ? '' : 's'} and its smaller figure is arithmetic,
              not a downturn — it averaged {money(tailBucket.perDay)}/day against
              {money(weeklyBars[0]?.perDay || 0)} in the opening block{/if}. Each block counts every job
              booked in the block, done or not, at the business's share of the job — the contractor's list
              price is not what lands.
            </p>
          </section>

          <!-- Compare row: like against like. Both columns are capped at the
               same day-of-month for a live month; both are whole months for a
               closed one. The sub-labels say which, every time. -->
          <section class="cmp">
            <div class="cmp-col">
              <span class="cmp-label">{partial ? 'This month, so far' : 'This month'}</span>
              <span class="cmp-val">{money(curTotalToDate)}</span>
              <span class="cmp-sub">{partial ? `days 1–${cur.dayInMonth} · ${curJobsToDate.length} job${curJobsToDate.length === 1 ? '' : 's'}` : `full month · ${curJobs.length} job${curJobs.length === 1 ? '' : 's'}`}</span>
            </div>
            <div class="cmp-col">
              <span class="cmp-label">{partial ? 'Last month, same days' : 'Last month'}</span>
              <span class="cmp-val" data-muted>{money(prevTotalToDate)}</span>
              <span class="cmp-sub">{prevJobsToDate.length} job{prevJobsToDate.length === 1 ? '' : 's'}{prevClamped ? ' · that month ended sooner' : ''}</span>
            </div>
            <div class="cmp-col">
              <span class="cmp-label">Delta</span>
              <span class="cmp-val" data-tone={deltaT}>
                {#if delta == null}—{:else}{delta > 0 ? '+' : ''}{delta}%{/if}
              </span>
              <span class="cmp-sub">{money(deltaSwing)} swing{delta == null ? ' · no baseline' : ''}</span>
            </div>
            {#if projection && monthOffset === 0}
              <div class="cmp-col">
                <span class="cmp-label">Month-end forecast</span>
                <span class="cmp-val">{money(projection.total)}</span>
                <span class="cmp-sub">
                  {#if projection.basis === 'done'}month is over{:else if projection.basis === 'booked'}already booked for the rest{:else}at {money(projection.perDay)}/day{/if}
                </span>
              </div>
            {/if}
          </section>
          <p class="basis">
            {#if partial}
              This month is {cur.dayInMonth} of {cur.endD.getDate()} days old, so both columns above stop
              at day {cur.dayInMonth} — comparing a part-month against a whole one is the easiest way to
              invent growth that isn't there.
              {#if prevClamped}
                Last month was shorter than day {cur.dayInMonth}, so its column covers the whole month and
                the delta flatters this one slightly.
              {/if}
              {#if bookedAhead > 0}
                A further <strong>{money(bookedAhead)}</strong> is already booked for the rest of the month
                and is deliberately outside the delta.
              {/if}
              The forecast is the to-date figure plus whichever is bigger: what's booked for the remaining
              {projection?.daysLeft ?? 0} day{(projection?.daysLeft ?? 0) === 1 ? '' : 's'}, or the elapsed
              pace carried forward.
            {:else if futureMonth}
              This month hasn't happened — every figure above is the order book, not results.
              {#if baselineLive}
                The baseline beside it is the month currently in progress, which is still filling up,
                so the delta will drift toward zero on its own as that month completes. Read it as
                "how full is the book" rather than as growth.
              {/if}
            {:else}
              Both columns are whole, closed months, so this delta is like for like.
            {/if}
          </p>

          <!-- Quick stat strip — totals at a glance -->
          <section class="ministrip">
            <div class="ms">
              <span class="ms-l">Booked</span>
              <span class="ms-v mono num">{money(curTotal)}</span>
              <span class="ms-s">{partial ? 'whole month incl. ahead' : 'whole month'}</span>
            </div>
            <div class="ms">
              <span class="ms-l">Completed</span>
              <span class="ms-v mono num">{money(curDoneVal)}</span>
              <span class="ms-s">{curDone.length} done</span>
            </div>
            <div class="ms">
              <span class="ms-l">Collected</span>
              <span class="ms-v mono num">{money(curPaidVal)}</span>
              <span class="ms-s">{money(curDoneVal - curPaidVal)} still unpaid</span>
            </div>
            <div class="ms">
              <span class="ms-l">Crew cost</span>
              <span class="ms-v mono num">{money(curOwed)}</span>
              <span class="ms-s">on collected work</span>
            </div>
            <div class="ms">
              <span class="ms-l"><span class="ms-dot" data-tone={curProfit < 0 ? 'red' : 'green'} aria-hidden="true"></span>Profit</span>
              <span class="ms-v mono num">{money(curProfit)}</span>
              <span class="ms-s">collected − crew − sales − bonuses</span>
            </div>
            <div class="ms">
              <span class="ms-l">AR open</span>
              <span class="ms-v mono num">{money(curAR)}</span>
              <span class="ms-s">invoices dated this month</span>
            </div>
          </section>
          <p class="basis">
            Booked and Completed are accrual — work counted on the date it is scheduled or finished.
            Collected, Crew cost and Profit are cash basis: they only move once the client has
            actually paid, which is the footing the Owner drill and the Profit page use, so the same
            month reads the same number on all three.
            {#if curSalesComm > 0}Sales commission of {money(curSalesComm)} is inside Profit.{/if}
          </p>
        {/if}

        {#if tab === 'clients'}
          {#if byClient.length === 0}
            <p class="empty">No completed jobs this month yet.</p>
          {:else}
            <div class="rowlist">
              <header class="rowlist-head">
                <span>Client</span>
                <span class="r">Jobs</span>
                <span class="r">Revenue</span>
                <span class="r">Share</span>
              </header>
              {#each byClient as c (c.id)}
                {@const share = curDoneVal > 0 ? Math.round((c.total / curDoneVal) * 100) : 0}
                <button class="rowlist-row" type="button" onclick={() => { close(); openClient(c.id); }}>
                  <span class="cell-name">{c.name}</span>
                  <span class="r">{c.count}</span>
                  <span class="r mono num">{money(c.total)}</span>
                  <span class="r mono cell-sub">{share}%</span>
                </button>
              {/each}
            </div>
          {/if}
        {/if}

        {#if tab === 'services'}
          {#if byService.length === 0}
            <p class="empty">No completed services this month.</p>
          {:else}
            <div class="rowlist">
              <header class="rowlist-head">
                <span>Service</span>
                <span class="r">Jobs</span>
                <span class="r">Revenue</span>
                <span class="r">Share</span>
              </header>
              {#each byService as s (s.svc)}
                {@const share = curDoneVal > 0 ? Math.round((s.total / curDoneVal) * 100) : 0}
                <div class="rowlist-row static">
                  <span class="cell-name">{s.svc}</span>
                  <span class="r">{s.count}</span>
                  <span class="r mono num">{money(s.total)}</span>
                  <span class="r mono cell-sub">{share}%</span>
                </div>
              {/each}
            </div>
          {/if}
        {/if}

        {#if tab === 'cleaners'}
          {#if byCleaner.length === 0}
            <p class="empty">No completed jobs this month yet.</p>
          {:else}
            <div class="rowlist rowlist-cleaners">
              <header class="rowlist-head cleaners-head">
                <span>{Worker}</span>
                <span class="r">Jobs</span>
                <span class="r">Revenue</span>
                <span class="r">Their cut</span>
                <span class="r">Cash held</span>
              </header>
              {#each byCleaner as c (c.cleaner)}
                {#if c.key}
                  <button class="rowlist-row cleaners-row" type="button" onclick={() => { close(); openCleaner(c.key); }}>
                    <span class="cell-name">{displayCleaner(c.cleaner)}</span>
                    <span class="r">{c.count}</span>
                    <span class="r mono num">{money(c.total)}</span>
                    <span class="r mono num" data-tone="green">{money(c.cut)}</span>
                    <span class="r mono num" data-tone={c.cash > 0 ? 'amber' : 'neutral'}>{c.cash > 0 ? money(c.cash) : '—'}</span>
                  </button>
                {:else}
                  <!-- No cleaner on the job → no drill to open. Was a button
                       that opened an empty sheet; now it's a plain row. -->
                  <div class="rowlist-row cleaners-row static">
                    <span class="cell-name">{displayCleaner(c.cleaner)}</span>
                    <span class="r">{c.count}</span>
                    <span class="r mono num">{money(c.total)}</span>
                    <span class="r mono num" data-tone="green">{money(c.cut)}</span>
                    <span class="r mono num" data-tone={c.cash > 0 ? 'amber' : 'neutral'}>{c.cash > 0 ? money(c.cash) : '—'}</span>
                  </div>
                {/if}
              {/each}
            </div>
            <p class="tablenote">
              Cuts here cover every completed job in the month. The
              <strong>{money(curOwed)}</strong> crew figure on the Overview only counts
              jobs the client has already paid for, and leaves out owner-run work —
              owner labour stays in the company, so it isn't a cost.
            </p>
          {/if}
        {/if}

        {#if tab === 'jobs'}
          {#if curJobs.length === 0}
            <p class="empty">No jobs in this month.</p>
          {:else}
            <div class="rowlist">
              <header class="rowlist-head jobs-head">
                <span>Date</span>
                <span>Client</span>
                <span>Service</span>
                <span>{Worker}</span>
                <span>Status</span>
                <span class="r">Amount</span>
              </header>
              {#each curJobs.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || '')) as j (j.id)}
                {@const c = clientById.get(j.clientId)}
                {@const done = isJobDone(j)}
                {@const paid = isJobPaid(j)}
                {@const cash = isJobCash(j)}
                <button class="rowlist-row jobs-row" type="button" onclick={() => { close(); openJob(j.id); }}>
                  <span class="cell-sub">{relativeDay(j.date)}{j.time ? ' · ' + fmtTime(j.time) : ''}</span>
                  <span class="cell-name">
                    {c?.name || j.clientName || 'Unknown'}
                    {#if cash}<CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />{/if}
                  </span>
                  <span class="cell-sub">{j.service || '—'}</span>
                  <span class="cell-sub">{j.cleaner || '—'}</span>
                  <span>
                    {#if cash}
                      <span class="ministatus" data-tone="amber">Cash{j.cashCollector ? ' · ' + displayCleaner(j.cashCollector) : ''}</span>
                    {:else}
                      <span class="ministatus" data-tone={done ? (paid ? 'green' : 'amber') : 'neutral'}>
                        {done ? (paid ? 'Done · paid' : 'Done · unpaid') : 'Scheduled'}
                      </span>
                    {/if}
                  </span>
                  <!-- The column sums to the month totals above, so it shows
                       Sam's take. On a contractor sub-job the gross the
                       homeowner sees rides underneath so the row still
                       reconciles against the contractor's own paperwork. -->
                  <span class="r amt-cell">
                    <span class="mono num">{money(ownerRevenue(j))}</span>
                    {#if isSplit(j)}<span class="amt-gross mono">of {moneyExact(j.total)}</span>{/if}
                  </span>
                </button>
              {/each}
            </div>
          {/if}
        {/if}
      {/snippet}
    </DrillShell>
  {/snippet}
</Modal>

<style>
  /* CARBON: tone as a dot, not a tinted chip. */
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    white-space: nowrap;
    padding: 3px 0;
    border-radius: 0;
    border: none;
    background: transparent;
    color: var(--ink-2);
  }
  /* A dot only where there is a tone to carry: a neutral fact ("Day 2 of 7",
     "Month-end forecast") is words alone, and profit is red only when it is
     a loss — a green dot on every ordinary figure is colour on the routine. */
  .pill::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--ink-4); flex: none; display: none; }
  .pill[data-tone="green"]::before, .pill[data-tone="red"]::before, .pill[data-tone="amber"]::before { display: block; }
  .pill[data-tone="green"]::before { background: var(--green); }
  .pill[data-tone="red"]::before   { background: var(--negative); }
  .pill[data-tone="amber"]::before { background: var(--amber); }

  .nav-row {
    display: inline-flex;
    gap: 2px;
    background: var(--bg-2);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    padding: 2px;
  }
  .navbtn {
    appearance: none;
    position: relative;
    background: transparent;
    border: none;
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    padding: 5px 11px;
    border-radius: var(--r-md);
    transition: background var(--d-fast) var(--ease-out);
  }
  /* Extend the hit area to ~44px without inflating the visual control. */
  .navbtn::after { content: ''; position: absolute; inset: -10px 0; }
  .navbtn:hover:not(:disabled) { background: var(--fill-hover); color: var(--ink-0); }
  .navbtn:disabled { color: var(--ink-3); background: transparent; cursor: default; }

  /* ── A BAND, not a .block ────────────────────────────────────────────
     DrillShell owns `.block`: the canonical drill section, ruled along its
     TOP. This sheet rules along the BOTTOM instead, because its first
     section sits directly under the facts rail's own bottom hairline and a
     top rule there would draw the same line twice. Different grammar, so
     different name — sharing the class would have meant one of the two
     rule sets silently winning depending on stylesheet order. */
  .band {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    padding-bottom: var(--s-4);
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--s-3);
  }
  .band:last-child { border-bottom: none; }
  .band-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }
  .band-head h4 {
    margin: 0;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
  }
  .band-head .dim { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; }

  /* Weekly ledger — one hairline row per 7-day block: the dates and their
     note on the left, the figure and the count on the right. The week you
     are in carries the accent dot. */
  .weekbars { display: flex; flex-direction: column; }
  .wk {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "label val" "note cnt";
    column-gap: var(--s-3);
    row-gap: 2px;
    padding: 10px 2px;
    border-bottom: 1px solid var(--line);
  }
  .wk:last-child { border-bottom: none; }
  .wk-label { grid-area: label; }
  .wk-note  { grid-area: note; }
  .wk-val   { grid-area: val; text-align: right; }
  .wk-cnt   { grid-area: cnt; text-align: right; }
  /* A block made of days that haven't happened yet is not a weak week. */
  .wk.future .wk-val { color: var(--ink-3); }
  .wk-val  { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); white-space: nowrap; }
  .wk-cnt  { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; }
  .wk-label{ font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .wk.current .wk-label::before {
    content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    background: var(--accent); margin-right: 6px; vertical-align: 1px;
  }
  /* --ink-3, not --ink-4: a week note is provenance ("3 of 7 days", "not yet
     traded"), which is the thing the bar height cannot say for itself. --ink-4
     is the out-of-scope role — if the note were really out of scope it would
     not be rendered. `min-height: 1em` still holds an empty week's row; it now
     reserves 11px instead of 9.5px, which is +10.1px across a five-week month
     at 375px (three columns, two rows) and does not make the grid scroll. */
  .wk-note { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); letter-spacing: 0.01em; min-height: 1em; }

  /* Basis statement — what the figures above are counting, and on what
     footing. Quiet by design. */
  .basis {
    margin: var(--s-2) 0 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.55;
    max-width: 78ch;
  }
  .basis strong { color: var(--ink-1); font-weight: 600; font-variant-numeric: tabular-nums; }

  /* Compare strip */
  .cmp {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 0;
    padding: var(--s-3) 0;
  }
  .cmp-col {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 0 var(--s-4);
    border-left: 1px solid var(--line);
  }
  .cmp-col:first-child { border-left: none; padding-left: 0; }
  .cmp-label { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; }
  .cmp-val   { font-size: var(--t-xl); font-weight: 600; letter-spacing: -0.02em; color: var(--ink-0); white-space: nowrap; }
  .cmp-val[data-muted] { color: var(--ink-2); }
  .cmp-val[data-tone="green"] { color: var(--ink-1); }
  .cmp-val[data-tone="red"] { color: var(--ink-0); font-weight: 600; }
  .cmp-sub { font-size: var(--t-xs); color: var(--ink-3); }

  /* Mini stat strip */
  .ministrip {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: var(--s-3) 0;
    padding: var(--s-3) 0;
    border-top: 1px solid var(--line);
  }
  .ms {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0 var(--s-4);
    border-left: 1px solid var(--line);
    min-width: 0;
  }
  .ms:first-child { border-left: none; padding-left: 0; }
  .ms-l { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; }
  /* CARBON: ink-first numbers — the label (and a 5px dot) carries the meaning. */
  .ms-v { font-size: var(--t-md); font-weight: 600; color: var(--ink-0); letter-spacing: -0.01em; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .ms-s { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .ms-dot { display: inline-block; width: 5px; height: 5px; border-radius: 50%; margin-right: 6px; vertical-align: middle; background: var(--ink-4); }
  .ms-dot[data-tone="green"] { background: var(--green); }
  .ms-dot[data-tone="red"]   { background: var(--negative); }

  /* Row list */
  .rowlist { display: flex; flex-direction: column; }
  .rowlist-head, .rowlist-row {
    display: grid;
    align-items: center;
    gap: var(--s-3);
    padding: 8px 6px;
    grid-template-columns: 2fr repeat(3, 1fr);
  }
  /* Every clickable row clears the 44px touch minimum. */
  .rowlist-row { min-height: 44px; }
  .rowlist-head.jobs-head, .rowlist-row.jobs-row {
    grid-template-columns: 1.3fr 1.6fr 1.4fr 1fr 1fr 0.9fr;
  }
  /* Cleaner breakdown — 5 cols (adds Cash held) */
  .rowlist-head.cleaners-head, .rowlist-row.cleaners-row {
    grid-template-columns: 2fr repeat(4, 1fr);
  }
  .rowlist-head {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
    border-bottom: 1px solid var(--line);
  }
  .rowlist-row {
    appearance: none;
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    border-bottom: 1px solid var(--line);
    transition: background var(--d-fast) var(--ease-out);
  }
  .rowlist-row.static { cursor: default; }
  .rowlist-row:hover:not(.static) { background: var(--fill-hover); }
  .rowlist-row:last-child { border-bottom: none; }

  .r { text-align: right; justify-self: end; }
  .cell-name { font-weight: 600; color: var(--ink-0); font-size: var(--t-sm); }
  .cell-sub  { font-size: var(--t-xs); color: var(--ink-2); }

  /* CARBON: status as short tone text — no tinted chip. */
  .ministatus {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  .ministatus[data-tone="green"] { color: var(--ink-1); }
  .ministatus[data-tone="amber"] { color: var(--ink-0); font-weight: 600; }
  .ministatus[data-tone="neutral"] { color: var(--ink-3); }

  /* Table money columns stay ink-first; only delta/status carry tone. */
  .rowlist .num { white-space: nowrap; }

  /* Amount cell — Sam's take, with the contractor's gross as a micro-line. */
  .amt-cell { display: inline-flex; flex-direction: column; align-items: flex-end; gap: 1px; }
  .amt-gross { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; white-space: nowrap; }

  /* Footnote under a table — reconciles it against a number shown elsewhere. */
  .tablenote {
    margin: var(--s-3) 0 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.5;
  }
  .tablenote strong { color: var(--ink-1); font-weight: 600; font-variant-numeric: tabular-nums; }

  .empty {
    text-align: center;
    color: var(--ink-3);
    font-size: var(--t-sm);
    padding: var(--s-6) var(--s-4);
    margin: 0;
  }

  /* ── Responsive ──
     No media queries shipped here either: the six-column job table and the
     five-column cleaner table kept their desktop grids at phone width and
     pushed the sheet into horizontal scroll. */
  @media (max-width: 720px) {
    .cmp-col, .ms { padding: 0 var(--s-3); }
    .cmp-val { font-size: var(--t-lg); }

    .rowlist-head, .rowlist-row { gap: var(--s-2); }
    /* Jobs: client · status · amount. Date/service/cleaner live in the drill. */
    .rowlist-head.jobs-head, .rowlist-row.jobs-row { grid-template-columns: minmax(0, 1fr) auto auto; }
    .jobs-head > :nth-child(1),
    .jobs-head > :nth-child(3),
    .jobs-head > :nth-child(4),
    .jobs-row > :nth-child(1),
    .jobs-row > :nth-child(3),
    .jobs-row > :nth-child(4) { display: none; }
    /* Cleaners: name · their cut · cash held. */
    .rowlist-head.cleaners-head, .rowlist-row.cleaners-row { grid-template-columns: minmax(0, 1fr) auto auto; }
    .cleaners-head > :nth-child(2),
    .cleaners-head > :nth-child(3),
    .cleaners-row > :nth-child(2),
    .cleaners-row > :nth-child(3) { display: none; }
  }
</style>
