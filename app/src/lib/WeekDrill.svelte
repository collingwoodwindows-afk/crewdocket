<script>
  // Week drill — focused deep-look at the current week (Sun → Sat), with a
  // one-glance comparison to last week. Replaces "stacking 1000 cards" on
  // the dashboard with a single dedicated cockpit you open when you want
  // the breakdown. Visual language matches OwnerDrill / ReportsDrill:
  // DrillShell hero + tabs + hairline content blocks.
  //
  // Tabs:
  //   Overview  — this week vs last, a day-by-day ledger, top-line totals
  //   By cleaner — per-cleaner revenue / cuts / completion
  //   By service — service mix this week
  //   Jobs       — full list of every job touching this week (sorted by date)
  //
  // Always shows the user the comparison baseline (last week, same day count)
  // so they know if they're on pace.

  import { store } from './store.svelte.js';
  import { openJob, openCleaner } from './drills.svelte.js';
  import { money, moneyExact, todayISO, fmtTime, displayCleaner, relativeDay } from './format.js';
  import { workerNoun } from './trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker  = $derived(workerNoun({ cap: true }));
  const worker  = $derived(workerNoun());
  import { jobCut, salesCut, ownerRevenue, isJobDone, isJobPaid, isJobCash, normCleaner, extraCleanerOf, extraSignedAmount, isOwner } from './pay.js';
  import Modal from './Modal.svelte';
  import DrillShell from './DrillShell.svelte';
  import CashBadge from './CashBadge.svelte';

  let { open = $bindable(false), anchor = null } = $props();
  function close() { open = false; }

  const today = $derived(todayISO());
  let tab = $state('overview');

  // anchor: 0 = current week, -1 = last week, etc. Default 0.
  let weekOffset = $state(0);
  $effect(() => { if (open) weekOffset = anchor ?? 0; });

  function iso(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function weekRange(offsetWeeks) {
    const d = new Date(today + 'T12:00:00');
    d.setDate(d.getDate() + offsetWeeks * 7);
    const dow = d.getDay(); // 0=Sun
    const start = new Date(d); start.setDate(d.getDate() - dow);
    const end = new Date(start); end.setDate(start.getDate() + 6);
    return { start: iso(start), end: iso(end), startD: start, endD: end };
  }

  const cur  = $derived(weekRange(weekOffset));
  const prev = $derived(weekRange(weekOffset - 1));

  function jobsIn(range) {
    return store.jobs.filter(j => j.date && j.date >= range.start && j.date <= range.end);
  }
  const curJobs  = $derived(jobsIn(cur));
  const prevJobs = $derived(jobsIn(prev));

  // How far into the displayed week we actually are. 7 for any week that has
  // finished, 0 for one that hasn't started. Drives every "is this comparison
  // meaningful" decision below.
  const elapsedDays = $derived.by(() => {
    if (today < cur.start) return 0;
    if (today > cur.end)   return 7;
    return Math.round((new Date(today + 'T12:00:00') - cur.startD) / 86_400_000) + 1;
  });
  const isPartialWeek = $derived(elapsedDays > 0 && elapsedDays < 7);
  // The same slice of LAST week — Sunday through the same weekday. Without it
  // a Tuesday shows two days of trading beside a full seven and calls the gap
  // a decline.
  const prevCap = $derived.by(() => {
    if (!isPartialWeek) return null;
    const d = new Date(prev.startD);
    d.setDate(d.getDate() + elapsedDays - 1);
    return iso(d);
  });

  // Money runs through pay.js ownerRevenue(j) — Sam's take, not the
  // contractor's list price — so this drill's totals sit on the same basis as
  // MonthDrill, the Owner drill and the Profit page.
  function sum(jobs) { return jobs.reduce((s, j) => s + ownerRevenue(j), 0); }
  const isSplit = (j) => Math.abs(ownerRevenue(j) - (Number(j.total) || 0)) > 0.005;

  // Contractor sub-jobs are in these totals and NOT in the Calendar's own
  // week and month readings (which are the dispatch board). Saying how many
  // is what makes the two figures agree on sight.
  const curContract = $derived(curJobs.filter(j => j.contractorId).length);
  const curTotal   = $derived(sum(curJobs));
  const prevTotal  = $derived(sum(prevJobs));
  const curDone    = $derived(curJobs.filter(isJobDone));
  const prevDone   = $derived(prevJobs.filter(isJobDone));
  const curDoneVal = $derived(sum(curDone));

  // Cash physically collected this week. Uses the SAME predicate as the
  // By-cleaner tab's "Cash held" column (done + isJobCash) so the header pill
  // and that column agree. It used to be `paid && payMethod === 'cash'` over
  // ALL jobs in the week — a different set, so a week could show one cash
  // number up top and a different one summed down the table.
  const curCashJobs = $derived(curDone.filter(isJobCash));
  const curCash     = $derived(curCashJobs.reduce((s, j) => s + (Number(j.total) || 0), 0));

  // ─── Owner P&L for the week ───
  // WeekDrill previously had no profit figure at all — the one number an
  // owner opens a week view to see. Same formula as MonthDrill / Admin /
  // computeOwnerStats, on the cash basis: collected − crew cut (Sam's own
  // excluded, owner labour stays in the company) − sales commission −
  // bonuses logged inside the week.
  const curPaid       = $derived(curDone.filter(isJobPaid));
  const curCollected  = $derived(sum(curPaid));
  const curUnpaid     = $derived(curDoneVal - curCollected);
  const curCrewCost   = $derived(curPaid.filter(j => !isOwner(j.cleaner)).reduce((s, j) => s + jobCut(j), 0));
  const curSalesComm  = $derived(curPaid.reduce((s, j) => s + salesCut(j), 0));
  const curBonusesNet = $derived((store.cleanerExtras || [])
    .filter(e => !isOwner(extraCleanerOf(e)))
    .filter(e => e.date && e.date >= cur.start && e.date <= cur.end)
    .reduce((s, e) => s + extraSignedAmount(e), 0));
  const curProfit     = $derived(Math.round((curCollected - curCrewCost - curSalesComm - curBonusesNet) * 100) / 100);

  // What the crew banked this week — accrual (every completed job), which is
  // what a crew member would call "what I earned". Deliberately a different
  // basis from curCrewCost above; the By-cleaner footnote spells that out.
  const curOwed    = $derived(curDone.reduce((s, j) => s + jobCut(j), 0));

  // ─── Comparison, on matched footing ───
  //
  // `curTotal` is everything BOOKED into the displayed week, including days
  // that haven't happened yet, so booked-vs-booked against last week is a fair
  // read and stays the headline. But mid-week the DELIVERED side is not: two
  // days of completed work sat next to a full seven with nothing saying so.
  // The elapsed-matched pair below fixes that, and the strip labels which is
  // which rather than leaving the owner to guess.
  const curElapsedJobs  = $derived(isPartialWeek ? curJobs.filter(j => j.date <= today) : curJobs);
  const prevElapsedJobs = $derived(prevCap ? prevJobs.filter(j => j.date <= prevCap) : prevJobs);
  const curElapsedDone  = $derived(curElapsedJobs.filter(isJobDone));
  const prevElapsedDone = $derived(prevElapsedJobs.filter(isJobDone));
  const curElapsedVal   = $derived(sum(curElapsedDone));
  const prevElapsedVal  = $derived(sum(prevElapsedDone));

  const delta      = $derived(prevTotal > 0 ? Math.round(((curTotal - prevTotal) / prevTotal) * 100) : null);
  // Completed work, same number of elapsed days on both sides.
  const doneDelta  = $derived(prevElapsedVal > 0
    ? Math.round(((curElapsedVal - prevElapsedVal) / prevElapsedVal) * 100)
    : null);

  // Daily breakdown — 7 cells, Sun → Sat
  const dailyBars = $derived.by(() => {
    const out = [];
    const start = new Date(cur.startD);
    for (let i = 0; i < 7; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const isoD = iso(d);
      const dayJobs = curJobs.filter(j => j.date === isoD);
      const total = sum(dayJobs);
      const done = dayJobs.filter(isJobDone).length;
      out.push({
        iso: isoD,
        label: d.toLocaleDateString('en-CA', { weekday: 'short' }),
        dom: d.getDate(),
        total,
        count: dayJobs.length,
        done,
        isToday: isoD === today,
        isPast: isoD < today,
        isFuture: isoD > today
      });
    }
    return out;
  });

  // By cleaner — also tracks cash collected so Sam can see who's holding
  // physical bills from this week. Cash is summed by `cashCollector` (the
  // person who took the money), which can differ from `cleaner` (the
  // assignee) on contractor sub-jobs and helper jobs.
  const byCleaner = $derived.by(() => {
    const m = new Map();
    for (const j of curDone) {
      const cn = j.cleaner || '(unassigned)';
      // No cleaner on the job → no drill key. The row used to be a button
      // that opened an empty sheet for a person called "(unassigned)".
      if (!m.has(cn)) m.set(cn, { count: 0, total: 0, cut: 0, cash: 0, key: j.cleaner ? normCleaner(cn) : '' });
      const e = m.get(cn);
      e.count += 1;
      e.total += ownerRevenue(j);
      e.cut += jobCut(j);
    }
    // Cash bucket — credit the collector, not the assignee. Cash held is the
    // physical bills the customer handed over, so it stays at j.total.
    for (const j of curDone) {
      if (!isJobCash(j)) continue;
      const collector = j.cashCollector || j.cleaner || '(unassigned)';
      if (!m.has(collector)) m.set(collector, { count: 0, total: 0, cut: 0, cash: 0, key: (j.cashCollector || j.cleaner) ? normCleaner(collector) : '' });
      m.get(collector).cash += Number(j.total) || 0;
    }
    return Array.from(m.entries())
      .map(([cn, e]) => ({ cleaner: cn, ...e }))
      .sort((a, b) => b.total - a.total);
  });

  // O(1) client lookups — the jobs table ran a store.clients.find() per row.
  const clientById = $derived(new Map(store.clients.map(c => [c.id, c])));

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

  function deltaTone(d) {
    if (d == null) return 'neutral';
    if (d > 0) return 'green';
    if (d < 0) return 'red';
    return 'neutral';
  }
  const deltaT     = $derived(deltaTone(delta));
  const doneDeltaT = $derived(deltaTone(doneDelta));

  const weekLabel = $derived(weekOffset === 0 ? 'This week' : weekOffset === -1 ? 'Last week' : weekOffset === 1 ? 'Next week' : `${Math.abs(weekOffset)} week${Math.abs(weekOffset) === 1 ? '' : 's'} ${weekOffset < 0 ? 'ago' : 'ahead'}`);
  const rangeLabel = $derived(`${cur.startD.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })} – ${cur.endD.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}`);
</script>

<Modal bind:open title="" size="xl" onclose={close}>
  {#snippet children()}
    <DrillShell
      accent="indigo"
      eyebrow="Week · {rangeLabel}"
      title={weekLabel}
      amount={money(curTotal)}
      amountSub="booked · {curJobs.length} job{curJobs.length === 1 ? '' : 's'}{curContract ? ' (' + curContract + ' contractor)' : ''} · {curDone.length} done"
      bind:active={tab}
      tabs={[
        { key: 'overview',  label: 'Overview' },
        { key: 'cleaners',  label: `By ${worker}`, count: byCleaner.length },
        { key: 'services',  label: 'By service', count: byService.length },
        { key: 'jobs',      label: 'Jobs',       count: curJobs.length }
      ]}
    >
      {#snippet statusRow()}
        {#if delta != null}
          <span class="pill" data-tone={deltaT}>
            {delta > 0 ? '+' : ''}{delta}% booked vs last week
          </span>
        {/if}
        {#if isPartialWeek}
          <span class="pill" data-tone="neutral">Day {elapsedDays} of 7</span>
        {/if}
        {#if curCash > 0}
          <span class="pill" data-tone="neutral">Cash collected · {money(curCash)}</span>
        {/if}
        <span class="pill" data-tone="neutral">Crew earned · {money(curOwed)}</span>
        <span class="pill" data-tone={curProfit < 0 ? 'red' : 'neutral'}>Profit · {money(curProfit)}</span>
      {/snippet}

      {#snippet primary()}
        <div class="nav-row">
          <button class="navbtn" type="button" onclick={() => weekOffset -= 1} aria-label="Previous week">‹ Prev</button>
          <button class="navbtn" type="button" onclick={() => weekOffset = 0} disabled={weekOffset === 0}>This week</button>
          <button class="navbtn" type="button" onclick={() => weekOffset += 1} aria-label="Next week">Next ›</button>
        </div>
      {/snippet}

      {#snippet children()}
        {#if tab === 'overview'}
          <!-- The week as a day ledger. It was seven cobalt bars scaled to the
               busiest day, with the figures squeezed under them at 10px on a
               phone. The rows print the day, what was booked and done, and
               the money; today carries the accent dot. -->
          <section class="band">
            <header class="band-head">
              <h4>Day by day</h4>
              <span class="dim">{rangeLabel}</span>
            </header>
            <div class="daybars">
              {#each dailyBars as d (d.iso)}
                <div class="day" class:today={d.isToday} class:past={d.isPast} class:future={d.isFuture} title="{d.iso} · {money(d.total)}">
                  <div class="day-val" data-empty={d.total === 0 || undefined}>{d.total > 0 ? money(d.total) : '—'}</div>
                  <div class="day-cnt">{d.count > 0 ? d.count + ' job' + (d.count === 1 ? '' : 's') + (d.done > 0 ? ' · ' + d.done + ' done' : '') : 'nothing booked'}</div>
                  <div class="day-label">{d.label} {d.dom}</div>
                </div>
              {/each}
            </div>
          </section>

          <!-- Compare strip — BOOKED against BOOKED. Both weeks carry every job
               scheduled into them, so this holds even mid-week; the labels now
               say "booked" instead of leaving it to be inferred. -->
          <section class="cmp">
            <div class="cmp-col">
              <span class="cmp-label">This week booked</span>
              <span class="cmp-val">{money(curTotal)}</span>
              <span class="cmp-sub">{curJobs.length} job{curJobs.length === 1 ? '' : 's'} · {curDone.length} done so far</span>
            </div>
            <div class="cmp-col">
              <span class="cmp-label">Last week booked</span>
              <span class="cmp-val" data-muted>{money(prevTotal)}</span>
              <span class="cmp-sub">{prevJobs.length} job{prevJobs.length === 1 ? '' : 's'} · {prevDone.length} done</span>
            </div>
            <div class="cmp-col">
              <span class="cmp-label">Delta</span>
              <span class="cmp-val" data-tone={deltaT}>
                {#if delta == null}—{:else}{delta > 0 ? '+' : ''}{delta}%{/if}
              </span>
              <span class="cmp-sub">{money(curTotal - prevTotal)} swing{delta == null ? ' · no baseline' : ''}</span>
            </div>
          </section>

          {#if isPartialWeek}
            <!-- The DELIVERED comparison, on matched elapsed days. Without it,
                 a Tuesday's two days of completed work sat beside a full seven
                 and the gap read as a collapse in the business. -->
            <section class="cmp">
              <div class="cmp-col">
                <span class="cmp-label">Completed, days 1–{elapsedDays}</span>
                <span class="cmp-val">{money(curElapsedVal)}</span>
                <span class="cmp-sub">{curElapsedDone.length} job{curElapsedDone.length === 1 ? '' : 's'} finished</span>
              </div>
              <div class="cmp-col">
                <span class="cmp-label">Last week, same days</span>
                <span class="cmp-val" data-muted>{money(prevElapsedVal)}</span>
                <span class="cmp-sub">{prevElapsedDone.length} job{prevElapsedDone.length === 1 ? '' : 's'} finished</span>
              </div>
              <div class="cmp-col">
                <span class="cmp-label">Delta</span>
                <span class="cmp-val" data-tone={doneDeltaT}>
                  {#if doneDelta == null}—{:else}{doneDelta > 0 ? '+' : ''}{doneDelta}%{/if}
                </span>
                <span class="cmp-sub">{money(curElapsedVal - prevElapsedVal)} swing{doneDelta == null ? ' · no baseline' : ''}</span>
              </div>
            </section>
            <p class="basis">
              This week is {elapsedDays} of 7 days old. The booked comparison above holds because both
              weeks carry their whole order book; the completed comparison here caps both sides at the
              same {elapsedDays} day{elapsedDays === 1 ? '' : 's'}, because a part-week measured against
              a whole one is not a comparison.
            </p>
          {/if}

          <!-- Booked → collected → kept. The week view had a revenue figure
               and a crew figure but never closed the loop on what the week
               actually earned; this is the same P&L the month drill runs. -->
          <section class="ministrip">
            <div class="ms"><span class="ms-l">Booked</span><span class="ms-v mono num">{money(curTotal)}</span></div>
            <div class="ms"><span class="ms-l">Completed</span><span class="ms-v mono num">{money(curDoneVal)}</span></div>
            <div class="ms">
              <span class="ms-l">Collected</span>
              <span class="ms-v mono num">{money(curCollected)}</span>
              {#if curUnpaid > 0}<span class="ms-s">{money(curUnpaid)} still unpaid</span>{/if}
            </div>
            <div class="ms">
              <span class="ms-l">Crew cost</span>
              <span class="ms-v mono num">{money(curCrewCost)}</span>
              <span class="ms-s">on collected work</span>
            </div>
            <div class="ms">
              <!-- The sub used to read "collected − crew − sales" while the
                   derivation also subtracts curBonusesNet. It now names every
                   term it actually removes. -->
              <span class="ms-l"><span class="ms-dot" data-tone={curProfit < 0 ? 'red' : 'green'} aria-hidden="true"></span>Profit</span>
              <span class="ms-v mono num">{money(curProfit)}</span>
              <span class="ms-s">collected − crew − sales − bonuses</span>
            </div>
          </section>
          <p class="basis">
            Booked and Completed are accrual — counted on the date the work is scheduled or finished.
            Collected, Crew cost and Profit are cash basis: they move only once the client has paid,
            which is the footing the Owner drill, the Month drill and the Profit page all use, so the
            same week reads the same number everywhere.
            {#if curSalesComm > 0}Sales commission of {money(curSalesComm)} is inside Profit.{/if}
            {#if curBonusesNet !== 0}Crew bonuses dated in this week move it by {money(Math.abs(curBonusesNet))}.{/if}
            Every figure is the business's share of the job, so a contractor sub-job contributes its split and
            not the contractor's list price.
          </p>
          <p class="basis">
            <strong>Crew earned {money(curOwed)}</strong> in the header is a different question from
            the <strong>{money(curCrewCost)}</strong> crew cost above: earned covers every completed
            job in the week including owner-run work, cost counts only jobs the client has paid and leaves
            owner labour out. Both are correct; they answer "what does the crew take home" and "what
            did this week cost me".
          </p>
        {/if}

        {#if tab === 'cleaners'}
          {#if byCleaner.length === 0}
            <p class="empty">No completed jobs this week yet.</p>
          {:else}
            <div class="rowlist rowlist-5">
              <header class="rowlist-head">
                <span>{Worker}</span>
                <span class="r">Jobs</span>
                <span class="r">Revenue</span>
                <span class="r">Their cut</span>
                <span class="r">Cash held</span>
              </header>
              {#each byCleaner as c (c.cleaner)}
                {#if c.key}
                  <button class="rowlist-row" type="button" onclick={() => { close(); openCleaner(c.key); }}>
                    <span class="cell-name">{displayCleaner(c.cleaner)}</span>
                    <span class="r">{c.count}</span>
                    <span class="r mono num">{money(c.total)}</span>
                    <span class="r mono num" data-tone="green">{money(c.cut)}</span>
                    <span class="r mono num" data-tone={c.cash > 0 ? 'amber' : 'neutral'}>{c.cash > 0 ? money(c.cash) : '—'}</span>
                  </button>
                {:else}
                  <div class="rowlist-row static">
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
              Cuts cover every completed job this week. The
              <strong>{money(curCrewCost)}</strong> crew-cost figure on the Overview
              counts only jobs the client has paid and leaves out owner-run work —
              owner labour stays in the company, so it isn't a cost.
            </p>
          {/if}
        {/if}

        {#if tab === 'services'}
          {#if byService.length === 0}
            <p class="empty">No completed services this week yet.</p>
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
                  <span class="r mono">{share}%</span>
                </div>
              {/each}
            </div>
          {/if}
        {/if}

        {#if tab === 'jobs'}
          {#if curJobs.length === 0}
            <p class="empty">No jobs scheduled this week.</p>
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
                  <!-- Sam's take, so the column reconciles with the week
                       totals above; the contractor's gross rides underneath. -->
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
    gap: 0;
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
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    padding: 6px 12px;
    border-radius: 6px;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
    letter-spacing: 0;
  }
  /* Extend the hit area to ~44px without inflating the visual control. */
  .navbtn::after { content: ''; position: absolute; inset: -9px 0; }
  .navbtn:hover:not(:disabled) { background: var(--fill-hover); color: var(--ink-0); }
  .navbtn:disabled { color: var(--cwc-cobalt-2); background: var(--accent-fill); cursor: default; }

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

  /* Day ledger — one hairline row per day: the day on the left with its
     count under it, the money on the right. */
  .daybars { display: flex; flex-direction: column; }
  .day {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "label val" "cnt val";
    column-gap: var(--s-3);
    row-gap: 2px;
    align-items: center;
    padding: 9px 2px;
    border-bottom: 1px solid var(--line);
  }
  .day:last-child { border-bottom: none; }
  .day-label { grid-area: label; font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .day-cnt   { grid-area: cnt; font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; }
  .day-val   { grid-area: val; text-align: right; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .day-val[data-empty] { color: var(--ink-3); font-weight: 500; }
  .day.future .day-val { color: var(--ink-2); }
  .day.today .day-label::before {
    content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    background: var(--accent); margin-right: 6px; vertical-align: 1px;
  }

  /* Compare strip — 3 columns, hairline dividers */
  .cmp {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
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
  .cmp-label {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
  }
  .cmp-val {
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.025em;
    color: var(--ink-0);
    font-variant-numeric: proportional-nums;
    font-feature-settings: "pnum";
    line-height: 1.05;
    white-space: nowrap;
  }
  .cmp-val[data-muted] { color: var(--ink-2); }
  .cmp-val[data-tone="green"] { color: var(--ink-1); }
  .cmp-val[data-tone="red"] { color: var(--ink-0); font-weight: 600; }
  .cmp-sub { font-size: var(--t-xs); color: var(--ink-3); }
  /* Second compare strip sits under the first — a hairline separates them
     rather than a second heading. */
  .cmp + .cmp { border-top: 1px solid var(--line); }
  .cmp + .cmp .cmp-val { font-size: var(--t-lg); }

  /* Basis statement — what the figures are counting, and on what footing. */
  .basis {
    margin: var(--s-2) 0 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.55;
    max-width: 78ch;
  }
  .basis + .basis { margin-top: var(--s-3); }
  .basis strong { color: var(--ink-1); font-weight: 600; font-variant-numeric: tabular-nums; }

  /* Row list — used for cleaner / service / job tables. Hairline, no cards. */
  .rowlist {
    display: flex;
    flex-direction: column;
  }
  .rowlist-head, .rowlist-row {
    display: grid;
    align-items: center;
    gap: var(--s-3);
    padding: 8px 6px;
  }
  /* Every clickable row clears the 44px touch minimum. */
  .rowlist-row { min-height: 44px; }
  .rowlist-head {
    grid-template-columns: 2fr repeat(3, 1fr);
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
    border-bottom: 1px solid var(--line);
  }
  /* 5-column variant (used by By-cleaner with Cash held column) */
  .rowlist.rowlist-5 .rowlist-head,
  .rowlist.rowlist-5 .rowlist-row { grid-template-columns: 2fr repeat(4, 1fr); }
  .rowlist-row {
    grid-template-columns: 2fr repeat(3, 1fr);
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
  /* Jobs tab has 6 columns. Was inferred with `:has(.ministatus)` sibling
     selectors — the header only picked up the wide grid when the FIRST row
     happened to render a status, so an empty or reordered list silently
     desynced the header from its columns. Explicit class, like MonthDrill. */
  .rowlist-head.jobs-head,
  .rowlist-row.jobs-row { grid-template-columns: 1.3fr 1.6fr 1.4fr 1fr 1fr 0.9fr; }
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

  /* Mini stat strip — booked → collected → kept. Hairline cells, no cards. */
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
  /* CARBON: ink-first numbers — the label (and a 5px dot) carries meaning. */
  .ms-v { font-size: var(--t-md); font-weight: 600; color: var(--ink-0); letter-spacing: -0.01em; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .ms-s { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .ms-dot { display: inline-block; width: 5px; height: 5px; border-radius: 50%; margin-right: 6px; vertical-align: middle; background: var(--ink-4); }
  .ms-dot[data-tone="green"] { background: var(--green); }
  .ms-dot[data-tone="red"]   { background: var(--negative); }

  /* Table money columns stay ink-first; only delta/status carry tone. */
  .rowlist .num { white-space: nowrap; }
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
     This drill previously shipped NO media queries: seven day columns, a
     three-up compare strip and a six-column job table all held their desktop
     grids down to 375px, so every table overflowed its sheet horizontally. */
  @media (max-width: 720px) {
    .cmp { grid-template-columns: 1fr 1fr; gap: var(--s-3) 0; }
    .cmp-col { padding: 0 var(--s-3); }
    .cmp-col:nth-child(odd) { border-left: none; padding-left: 0; }
    .cmp-val { font-size: var(--t-lg); }
    .ms { padding: 0 var(--s-3); }


    /* Tables collapse to the columns that carry the decision. */
    .rowlist-head, .rowlist-row { gap: var(--s-2); }
    .rowlist-head.jobs-head, .rowlist-row.jobs-row { grid-template-columns: minmax(0, 1fr) auto auto; }
    .jobs-head > :nth-child(1),
    .jobs-head > :nth-child(3),
    .jobs-head > :nth-child(4),
    .jobs-row > :nth-child(1),
    .jobs-row > :nth-child(3),
    .jobs-row > :nth-child(4) { display: none; }
    .rowlist.rowlist-5 .rowlist-head,
    .rowlist.rowlist-5 .rowlist-row { grid-template-columns: minmax(0, 1fr) auto auto; }
    .rowlist.rowlist-5 .rowlist-head > :nth-child(2),
    .rowlist.rowlist-5 .rowlist-head > :nth-child(3),
    .rowlist.rowlist-5 .rowlist-row > :nth-child(2),
    .rowlist.rowlist-5 .rowlist-row > :nth-child(3) { display: none; }
  }
  @media (max-width: 380px) {
    .cmp { grid-template-columns: minmax(0, 1fr); }
    .cmp-col { border-left: none; padding-left: 0; }
  }
</style>
