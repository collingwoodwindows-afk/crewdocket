<script>
  import { onMount } from 'svelte';
  import { store, scopedJobs, viewerName } from '../lib/store.svelte.js';
  import { navigate } from '../lib/router.svelte.js';
  import { openJob } from '../lib/drills.svelte.js';
  import { money, moneyExact, moneyCents, todayISO, fmtTime, relativeDay } from '../lib/format.js';
  import { businessName } from '../lib/business.js';
  // ONE PAY DERIVATION, NOT TWO.
  // Every OWNER surface — Crew, CleanerDrill, OwnerDrill — reads a crew
  // member's pay through crewStatement.js. This page, the one the crew member
  // themselves opens, imported the raw pay.js primitives and rebuilt its own
  // totals beside it. Two independently written summations of the same
  // dollars is exactly how a pay dispute becomes one screenshot against
  // another, and it is the divergence class this app kills everywhere else by
  // centralising in pay.js.
  //
  // buildStatement over an UNBOUNDED window resolves to the identical
  // computePayStats(store.jobs, key, extras, payouts) call this page already
  // made — same arrays, same order, same cents — so nothing on screen moves.
  // What it adds is the statement itself: the crew member can now export the
  // same CSV Sam exports for them, from the same code, instead of having no
  // document of their own at all.
  import {
    buildStatement, resolvePeriod, statementCsv, statementText,
    statementFilename, downloadCsv
  } from '../lib/crewStatement.js';
  import {
    pctForCleaner, hourlyRateFor, jobCut, isJobDone, isJobPaid, isJobCash, diffDaysFromToday,
    salesCut, salesAttribution, isSalesPerson, salesPctFor,
    computeSalesStats, normCleaner, extraCleanerOf, payoutCleanerOf, extraSignedAmount,
    settlementCutoffFor, isDataLossExtra
  } from '../lib/pay.js';
  import { toast } from '../lib/toast.svelte.js';
  import Icon from '../lib/Icon.svelte';
  import CashBadge from '../lib/CashBadge.svelte';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import AnimatedNumber from '../lib/AnimatedNumber.svelte';
  import StatusPill from '../lib/StatusPill.svelte';
  import EmptyState from '../lib/EmptyState.svelte';

  // /my-pay routing:
  //   admin / owner → bounced to /crew (full crew financials)
  //   cleaner       → personal payout dashboard, no charts (Sam's request)
  //   sales         → commissions dashboard (online vs direct split)
  onMount(() => {
    if (store.viewAs === 'admin') navigate('/crew');
  });

  const today  = $derived(todayISO());
  // Role detection follows the active view, not just the logged-in user.
  // When Sam (admin) is "Viewing as Ian", the user.role is still 'admin' —
  // but for the MyPay layout we want to show the SALES view (commissions,
  // channel split). isSalesPerson() reads the MERGED commission table
  // (owner override over compiled), so a salesperson added in settings gets
  // the sales view without a redeploy — and it's the same membership test
  // computeSalesStats gates on, so the layout and the math can't disagree
  // about who is sales.
  const role   = $derived.by(() => {
    const u = store.currentUser;
    if (isSalesPerson(store.viewAs)) return 'sales';
    return u?.role || 'cleaner';
  });
  const isSales = $derived(role === 'sales');
  // The active commission rates for whoever's viewing — read through
  // salesPctFor (override over compiled) so the % labels on this page always
  // state the rate salesCut() is actually paying. Reading the compiled table
  // here showed 30/40 even after the owner changed a rate in settings —
  // exactly the label-vs-dollars drift that starts a crew dispute.
  const salesKey  = $derived(isSales ? normCleaner(store.viewAs) : '');
  const onlinePct = $derived(isSales ? salesPctFor(salesKey, 'online') : 0);
  const directPct = $derived(isSales ? salesPctFor(salesKey, 'direct') : 0);
  const myJobs = $derived(scopedJobs());

  // Per-job earnings depend on role: cleaner cut vs sales commission.
  function earnedFor(j) {
    return isSales ? salesCut(j) : jobCut(j);
  }

  function inLastDays(iso, days) {
    const d = diffDaysFromToday(iso, today);
    return d >= 0 && d < days;
  }

  // Sales role uses current-year scope to match the legacy admin app (and
  // what Sam expects to see). Cleaners use lifetime since their payouts
  // settle continuously, not per-year.
  //
  // Done-check is unified across roles via isJobDone() — accepts both v2's
  // `done` and legacy's `completed`. (Sales was previously strict on `done`
  // only, which under-counted Ian's commissions whenever a job was marked
  // done in the legacy admin app. Same bug Crew salespeople had — now fixed
  // here too so all three views agree.)
  const currentYear = $derived(String(new Date().getFullYear()));
  // "Pre Data Loss" cutoff for whoever's viewing — pre-cutoff jobs drop
  // out of their view since they're settled. Cutoff comes from cleanerExtras
  // (where the legacy app stored "Payout Pre Data Loss").
  const myCutoff = $derived(settlementCutoffFor(store.viewAs, store.payoutRecords, store.cleanerExtras));
  const cyJobs = $derived(isSales
    ? myJobs
        .filter(j => String(j.date || '').startsWith(currentYear))
        .filter(j => !myCutoff || !j.date || String(j.date) >= myCutoff)
    : myJobs.filter(j => !myCutoff || !j.date || String(j.date) >= myCutoff));
  const doneFilter = isJobDone;
  const doneJobs       = $derived(cyJobs.filter(doneFilter));
  const todayJobs      = $derived(myJobs.filter(j => j.date === today));
  const weekDoneJobs   = $derived(doneJobs.filter(j => inLastDays(j.date, 7)));
  const monthDoneJobs  = $derived(doneJobs.filter(j => inLastDays(j.date, 30)));
  const last90DoneJobs = $derived(doneJobs.filter(j => inLastDays(j.date, 90)));

  const sumEarn = (jobs) => jobs.reduce((s, j) => s + earnedFor(j), 0);

  // THE crew statement for whoever is viewing — the same object Sam's Crew
  // page and CleanerDrill build for this person. 'all' is an OPEN window, so
  // the scoping filter is the identity function and `statement.stats` IS the
  // computePayStats call this page used to make on its own line.
  //
  // Cleaner only: the sales view is a commission model, and buildSalesStatement
  // narrows by date window where computeSalesStats narrows by calendar year —
  // the two disagree about undated and prior-year extras, so wiring it here
  // would move Ian's numbers. Left alone deliberately; see the report.
  const statement = $derived(isSales ? null : buildStatement({
    jobs:     store.jobs,
    extras:   store.cleanerExtras,
    payouts:  store.payoutRecords,
    clients:  store.clients,
    cleanerKey: store.viewAs,
    label:    viewerName(),
    period:   resolvePeriod('all', today),
    todayIso: today
  }));

  const lifetimeEarned = $derived(statement ? statement.stats.lifetimeEarned : sumEarn(doneJobs));
  const monthEarned    = $derived(sumEarn(monthDoneJobs));
  const weekEarned     = $derived(sumEarn(weekDoneJobs));

  const owedNowJobs   = $derived(doneJobs.filter(j => !isJobPaid(j)));
  const owedNow       = $derived(sumEarn(owedNowJobs));
  const collectedJobs = $derived(doneJobs.filter(isJobPaid));
  const collected     = $derived(sumEarn(collectedJobs));

  // Sales-only: split commission by channel for Ian's view.
  //
  // ONE pass, four answers. This was four separate derivations that each
  // walked the whole done-job list and re-parsed every job's `soldBy` through
  // salesAttribution() — four walks and four regex parses per job to produce
  // two sums and two counts. Each total still accumulates over the same jobs
  // in the same order, so the dollars are identical to the last bit.
  const channelSplit = $derived.by(() => {
    if (!isSales) return { onlineEarned: 0, directEarned: 0, onlineCount: 0, directCount: 0 };
    let onlineEarned = 0, directEarned = 0, onlineCount = 0, directCount = 0;
    for (const j of doneJobs) {
      const ch = salesAttribution(j.soldBy)?.channel;
      if (ch === 'online')      { onlineEarned += salesCut(j); onlineCount += 1; }
      else if (ch === 'direct') { directEarned += salesCut(j); directCount += 1; }
    }
    return { onlineEarned, directEarned, onlineCount, directCount };
  });
  const onlineEarned = $derived(channelSplit.onlineEarned);
  const directEarned = $derived(channelSplit.directEarned);
  const onlineCount  = $derived(channelSplit.onlineCount);
  const directCount  = $derived(channelSplit.directCount);
  // Bonuses + cash-collected + paid-out for Ian — ALL derived from the shared
  // computeSalesStats() helper so this page can never drift from SalesDrill.
  // (Previously these were parallel inline copies that used raw lowercasing —
  // which wouldn't fold the "Me (Owner)" aliases — and scoped cash too
  // narrowly to only jobs Ian sold. The helper folds aliases via normCleaner,
  // uses extraSignedAmount for the deduct sign, and counts any cash Ian held.)
  const salesStats   = $derived(isSales
    ? computeSalesStats(store.jobs, store.viewAs, store.cleanerExtras, store.payoutRecords, { scope: 'cy', today })
    : null);
  const ianBonuses   = $derived(salesStats?.extrasTotal ?? 0);
  const ianCash      = $derived(salesStats?.cashCollected ?? 0);
  const ianPaidOut   = $derived(salesStats?.paidOut ?? 0);
  const ianLifetimeEarned = $derived(lifetimeEarned + ianBonuses);
  // Ready-to-pay basis: only commissions on client-paid jobs count toward
  // what's currently owed (`collected`, the paid-only sum, shown in its own
  // tile). netOwed straight off the helper guarantees the "You're owed now"
  // tile matches SalesDrill's hero to the cent.
  const ianOweNow = $derived(salesStats?.netOwed ?? 0);

  // Cleaner: their applied % (for the header). Sales: shown as a per-channel breakdown.
  const myPct = $derived(isSales ? null : pctForCleaner(store.viewAs));
  // Paid by the hour instead of a share (0 = a share of each job).
  const myHourly = $derived(isSales ? 0 : hourlyRateFor(store.viewAs));
  const rateWords = $derived(myHourly > 0 ? `${money(myHourly)}/h` : `${Math.round((myPct || 0) * 100)}%`);

  // Full legacy parity stats for the cleaner: includes cashCollected,
  // extrasTotal, paidOut, netOwed. Salespeople don't have a cash/extras flow.
  // Read off the statement rather than called a second time here — it is the
  // same computePayStats invocation, made once, in the module both the owner
  // and the crew member now read.
  const myStats = $derived(statement ? statement.stats : null);
  // Their personal extras + payouts, scoped + sorted desc by date so the cleaner
  // can see what's behind their "net owed" number. normCleaner handles the
  // Sam aliases ('me (owner)' / 'me' / 'owner') uniformly.
  //
  // POST-CUTOFF, same filter computePayStats applies (pre-cutoff records were
  // settled by the Pre-Data-Loss snapshot and are NOT in s.extrasTotal /
  // s.paidOut). Without the filter these panels listed pre-cutoff receipts
  // under a header total that excludes them — rows that visibly don't sum to
  // the number above them, on the page built for settling disputes. The
  // undated case (`!e.date`) is kept, exactly like the helper.
  const myExtras = $derived.by(() => {
    if (isSales) return [];
    const me = normCleaner(store.viewAs);
    return (store.cleanerExtras || [])
      .filter(e => normCleaner(extraCleanerOf(e)) === me)
      .filter(e => !myCutoff || !e.date || String(e.date) >= myCutoff)
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  });
  const myPayouts = $derived.by(() => {
    if (isSales) return [];
    const me = normCleaner(store.viewAs);
    return (store.payoutRecords || [])
      .filter(p => normCleaner(payoutCleanerOf(p)) === me)
      .filter(p => !myCutoff || !p.date || String(p.date) >= myCutoff)
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  });

  // ─── Presentational-only derivations (no math/logic change) ──────────────
  // Everything below is purely for the visuals: simple week-over-week /
  // month-over-month % trend chips for the Metric deltas. None of it feeds
  // the payday math — the owed/collected/netOwed numbers above are untouched.

  // The two prior-period baselines, in ONE pass over the done jobs.
  //
  // The old `if (!j.date) continue` guard is preserved by arithmetic rather
  // than by a branch: diffDaysFromToday returns Infinity for an undated job,
  // which lands outside both windows exactly as it did before.
  const earningsTrace = $derived.by(() => {
    let prevWeek = 0, prevMonth = 0;
    for (const j of doneJobs) {
      const d = diffDaysFromToday(j.date, today);
      if (d >= 7  && d < 14) prevWeek  += earnedFor(j);
      if (d >= 30 && d < 60) prevMonth += earnedFor(j);
    }
    return { prevWeek, prevMonth };
  });
  // Last-7 vs prior-7 day earnings → week-over-week % for the trend chip.
  const prevWeekEarned  = $derived(earningsTrace.prevWeek);
  // Last-30 vs prior-30 day earnings → month-over-month % for the trend chip.
  const prevMonthEarned = $derived(earningsTrace.prevMonth);
  // Signed % change; null when there's no prior-period baseline (avoids a
  // misleading "+100%" off a zero base). Rendered as a Metric delta chip.
  function pctChange(curr, prev) {
    if (!prev) return null;
    return ((curr - prev) / prev) * 100;
  }
  const weekTrend  = $derived(pctChange(weekEarned, prevWeekEarned));
  const monthTrend = $derived(pctChange(monthEarned, prevMonthEarned));

  // Share of paid vs done for the "collected" reassurance chip in the band.
  const paidShare = $derived(doneJobs.length
    ? Math.round((collectedJobs.length / doneJobs.length) * 100)
    : 0);

  // History period — the quiet segmented control over the completed-jobs
  // ledger. Purely presentational: each option maps onto a done-jobs list
  // the page already derives above (7d / 30d / 90d windows).
  let historyPeriod = $state(90);
  const historyJobs = $derived(
    historyPeriod === 7 ? weekDoneJobs
    : historyPeriod === 30 ? monthDoneJobs
    : last90DoneJobs
  );
  // The ledger's sort + cap and its earnings total used to live in the markup
  // — `historyJobs.slice().sort(...).slice(0,30)` inside the {#each} and
  // `sumEarn(historyJobs)` inside the header. Both re-ran on every render of
  // that panel, not just when the window actually changed. Same list, same
  // order, same total; computed when the inputs move.
  const historyRows = $derived(
    historyJobs.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 30)
  );
  const historyEarned = $derived(sumEarn(historyJobs));
  // Same reasoning for the owed ledger's cap.
  const owedRows = $derived(owedNowJobs.slice(0, 20));

  // ─── Metric trio — big, calm headline numbers (no per-tile spark).
  // Same source values as the old StatStrip cells; reshaped to <Metric> props.
  // Each figure gets exactly ONE home: "still coming" lives in the pay-math
  // ledger, "owed now" (sales) lives in the Commission-status section —
  // neither repeats here.
  // The trend in words under the figure — a bare "0%" chip beside $17 said
  // nothing about what it was measured against.
  function trendWords(d, against) {
    if (d == null || !Number.isFinite(d)) return '';
    // Nothing done yet this period isn't "down 100%" — the week isn't over.
    if (d <= -99.5) return '';
    const n = Math.round(Math.abs(d));
    return n < 1 ? ` · same as ${against}` : ` · ${d > 0 ? 'up' : 'down'} ${n}% on ${against}`;
  }
  const cleanerMetrics = $derived(myStats ? [
    { label: 'This week',  value: money(weekEarned),  tone: 'positive',
      sub: (weekDoneJobs.length ? weekDoneJobs.length + ' done' : 'none done yet') + trendWords(weekTrend, 'last week'),  delta: null },
    { label: 'This month', value: money(monthEarned), tone: 'positive',
      sub: (monthDoneJobs.length ? monthDoneJobs.length + ' done' : 'none done yet') + trendWords(monthTrend, 'last month'), delta: null },
    { label: 'Cash kept', value: money(myStats.cashCollected),
      tone: myStats.cashCollected > 0 ? 'gold' : 'neutral',
      sub: myStats.cashCollected > 0 ? 'comes off your pay' : 'none in pocket', delta: null }
  ] : []);
  const salesMetrics = $derived(isSales ? [
    { label: 'Ready to pay out', value: money(collected), tone: 'positive',
      sub: collectedJobs.length + (collectedJobs.length === 1 ? ' job · client paid' : ' jobs · client paid'), delta: null },
    { label: 'Direct · ' + Math.round(directPct * 100) + '%', value: money(directEarned), tone: 'neutral',
      sub: directCount + (directCount === 1 ? ' job · cold/referral' : ' jobs · cold/referral'), delta: null },
    { label: 'Online · ' + Math.round(onlinePct * 100) + '%', value: money(onlineEarned), tone: 'cobalt',
      sub: onlineCount + (onlineCount === 1 ? ' job · web lead' : ' jobs · web leads'), delta: null }
  ] : []);
  const metrics = $derived(isSales ? salesMetrics : cleanerMetrics);

  // Band money anchor — sales sees CY commission (incl. bonuses), cleaner
  // sees THE payday answer (net owed). Values unchanged from the old hero.
  const heroMoney = $derived(isSales ? ianLifetimeEarned : lifetimeEarned);

  // ─── O(1) row lookups ───
  const clientById = $derived(new Map(store.clients.map(c => [c.id, c])));

  // ─── The evidence behind the payable figure ──────────────────────────────
  // "Ready (client paid)" is the one line on this page that turns into money in
  // someone's hand, and until now it was the only line with nothing behind it:
  // the page listed the jobs clients HAVEN'T paid ("Owed to you") but not the
  // jobs they HAVE. A crew member checking a paycheque needs the second list
  // far more than the first.
  //
  // No new math — `collectedJobs` is the exact set the `collected` /
  // readyToPayOut sum is taken over, newest first and capped like every other
  // ledger on the page.
  let readyOpen = $state(false);
  const readyRows = $derived(
    collectedJobs
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      .slice(0, 20)
  );

  // ─── Copy my pay summary ─────────────────────────────────────────────────
  // The crew's own receipt, as plain text they can paste into a message.
  // STAGES ONLY — it writes to the clipboard and stops. Nothing is sent, no
  // record is touched; the human decides who sees it and when.
  //
  // TO THE CENT. This text leaves the app in somebody's message thread and is
  // read against a transfer — money() rounds to whole dollars for on-screen
  // density, so the receipt said $1,943 while the e-transfer was $1,942.50.
  // The screen keeps its density; anything that crosses to a payee states the
  // cents.
  // (Declared at the top of the function so every figure below it — all
  // fifteen — goes out at the same precision, with no site left behind.)
  async function copyPaySummary() {
    const money = moneyCents;
    const lines = [];
    lines.push(`${viewerName()} — ${isSales ? 'commission' : 'pay'} summary · ${today}`);
    lines.push('');
    if (isSales) {
      lines.push(`Ready to pay out      ${money(Math.max(0, ianOweNow))}`);
      lines.push(`Commissions ${currentYear}     ${money(lifetimeEarned)} across ${doneJobs.length} job${doneJobs.length === 1 ? '' : 's'}`);
      lines.push(`  Online (${Math.round(onlinePct * 100)}%)        ${money(onlineEarned)} · ${onlineCount} job${onlineCount === 1 ? '' : 's'}`);
      lines.push(`  Direct (${Math.round(directPct * 100)}%)        ${money(directEarned)} · ${directCount} job${directCount === 1 ? '' : 's'}`);
      if (ianBonuses !== 0) lines.push(`Bonuses               ${ianBonuses > 0 ? '+' : '−'} ${money(Math.abs(ianBonuses))}`);
      if (ianCash > 0)      lines.push(`Cash collected        − ${money(ianCash)}`);
      if (ianPaidOut > 0)   lines.push(`Already paid out      − ${money(ianPaidOut)}`);
      if (owedNow > 0)      lines.push(`Still coming          ${money(owedNow)} (clients haven't paid yet)`);
    } else {
      const s = myStats;
      lines.push(`${myHourly > 0 ? 'Ready (hours worked)' : 'Ready (client paid) '}  + ${money(s.readyToPayOut)}  · ${s.paidCount} job${s.paidCount === 1 ? '' : 's'} at ${rateWords}`);
      if (s.extrasTotal !== 0)  lines.push(`Extras                ${s.extrasTotal > 0 ? '+' : '−'} ${money(Math.abs(s.extrasTotal))}`);
      if (s.cashCollected > 0)  lines.push(`Cash kept             − ${money(s.cashCollected)}`);
      if (s.paidOut > 0)        lines.push(`Already paid to me    − ${money(s.paidOut)}`);
      lines.push('');
      lines.push(`${s.netOwed >= 0 ? 'Owed to me' : 'I owe'}          ${money(Math.abs(s.netOwed))}`);
      if (s.owedNow > 0) lines.push(`Still coming          ${money(s.owedNow)} (clients haven't paid yet)`);
    }
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      toast.success('Pay summary copied');
    } catch {
      toast.error('Could not copy — check clipboard permission');
    }
  }

  // ─── The crew member's own statement ─────────────────────────────────────
  // The SAME two exports the owner surfaces already offer, on the page the
  // crew member actually opens. Nothing is sent and no record is touched:
  // one writes to the clipboard, the other saves a file to this device. A
  // pay conversation now has one document in it instead of two screenshots.
  let stmtBusy = $state(false);
  async function copyStatement() {
    if (!statement) return;
    try {
      await navigator.clipboard.writeText(statementText(statement, moneyCents));
      toast.success('Statement copied');
    } catch {
      toast.error('Could not copy — check clipboard permission');
    }
  }
  function saveStatementCsv() {
    if (!statement || stmtBusy) return;
    stmtBusy = true;
    try {
      const ok = downloadCsv(statementFilename(statement), statementCsv(statement));
      if (ok) toast.success('Statement saved to your downloads');
      else toast.error("This browser wouldn't save the file — try Copy summary instead");
    } catch (e) {
      toast.error("Couldn't build the statement — " + (e?.message || e));
    } finally {
      stmtBusy = false;
    }
  }

  // Has this viewer got anything at all? Drives the honest first-run line in
  // the band instead of a confident $0 with six empty panels under it.
  const hasAnyWork = $derived(isSales ? doneJobs.length > 0 : (myStats?.jobsCount || 0) > 0);
  // Nothing on their route, ever: no job, no bonus, no payout. The page is
  // then the answer and one sentence — the money row, the copy button and
  // five panels of $0 ("Pay math", "Today", "Owed to you", "History") were
  // the same empty fact told six times to a new hire.
  const blankSlate = $derived(!isSales && myJobs.length === 0 && myExtras.length === 0 && myPayouts.length === 0);

  // Per-job status helpers for Today's rows (presentational labels only — the
  // booleans below all read existing helpers / fields, no new math).
  function statusFor(j) {
    const done = isJobDone(j);
    const arrived = !!j.arrivedAt;
    const started = !!j.startedAt;
    const label = done ? 'Done' : started ? 'Working' : arrived ? 'On site' : (j.status === 'confirmed' ? 'Confirmed' : 'Scheduled');
    const tone = done ? 'green' : started ? 'indigo' : arrived ? 'amber' : (j.status === 'confirmed' ? 'indigo' : 'neutral');
    return { label, tone };
  }
</script>

<div class="bento">

  <!-- ───────── OPEN HEADER — the payday answer, then the trio ─────────
       ONE editorial opening block, unboxed, sitting directly on the canvas:
       quiet eyebrow → the plain-English answer as a label ("The shop owes
       you") → ONE big 600-weight figure → one plain sentence explaining the
       math → quiet tags. Beneath a hairline, the three headline numbers
       run as an open money row — hairline-divided cells, no card. The old
       boxed .kpi-strip is gone: the numbers ARE the header's second line,
       not a separate floating object. -->
  <header class="command-band pay-band cb-stack" data-span="12">
    <div class="cb-head-row">
      <div class="cb-main">
        <span class="eyebrow">{isSales ? 'My commissions' : 'My pay'} · {viewerName()}{isSales ? ' · ' + currentYear : ''}</span>
        {#if isSales}
          <h1 class="band-label">Your {currentYear} commissions</h1>
          <span class="cb-money">
            <AnimatedNumber value={heroMoney} format={money} />
          </span>
          <p class="cb-sub">
            {money(lifetimeEarned)} jobs{ianBonuses !== 0 ? ' · ' + (ianBonuses > 0 ? '+' : '−') + money(Math.abs(ianBonuses)) + ' bonus' : ''}
            · {Math.round(onlinePct * 100)}% online / {Math.round(directPct * 100)}% direct
          </p>
        {:else}
          {@const s = myStats}
          <!-- THE payday answer leads. Lifetime earned isn't what anyone gets
               paid — it demotes to a tag below. The direction of the debt
               reads at a glance from one 6px dot (design law: tone as dots). -->
          <h1 class="band-label">
            <span class="lbl-dot" class:owing={s.netOwed < 0} aria-hidden="true"></span>
            <!-- The business by its name — "the shop" was one trade's word
                 on every crew member's pay page. -->
            {s.netOwed >= 0 ? `${businessName() || 'The business'} owes you` : `You owe ${businessName() || 'the business'}`}
          </h1>
          <span class="cb-money">
            <AnimatedNumber value={Math.abs(s.netOwed)} format={money} />
          </span>
          <p class="cb-sub">
            {#if myHourly > 0}Your hours at {money(myHourly)} an hour{:else}Your {Math.round((myPct || 0) * 100)}% cut of client-paid jobs{/if}, plus bonuses, minus cash you've kept{s.paidOut > 0 ? ' and what was already paid to you' : ''}.
          </p>
        {/if}
        {#if !hasAnyWork}
          <!-- First run. A confident $0 over six empty panels reads like a
               broken page; one plain sentence reads like the truth. -->
          <!-- `pay-empty`: this sentence IS the page's empty state (the
               fresh-workspace suite looks for one by class). -->
          <p class="band-note pay-empty">
            {#if myJobs.length > 0}
              Nothing finished yet — each job you mark done shows up here with
              what it pays.
            {:else}
              No jobs are assigned to you yet — the moment one is, it shows up
              here with what it pays.
            {/if}
          </p>
        {:else}
          <div class="band-chips h-scroll">
            <!-- Honest about the window: post-cutoff earnings are "since the
                 settle-up", not "all-time" — a cleaner who remembers pre-data-
                 loss jobs would rightly call "all-time" wrong. -->
            {#if !isSales}<span class="band-tag quiet">{money(lifetimeEarned)} earned {myCutoff ? 'since settle-up' : 'all-time'}</span>{/if}
            <span class="band-tag">{collectedJobs.length} client-paid</span>
            {#if paidShare > 0}<span class="band-tag quiet">{paidShare}% collected</span>{/if}
          </div>
        {/if}
      </div>

      <!-- The actions on this page all STAGE. Nothing is sent, no record is
           touched: one copies to the clipboard, one saves a file to this
           device. A human decides who sees it and when. -->
      <div class="band-actions">
        {#if !blankSlate}
          <button type="button" class="copy-btn" onclick={copyPaySummary}>
            <Icon name="copy" size={14} /> Copy summary
          </button>
        {/if}
        {#if statement && hasAnyWork}
          <!-- The crew member's own copy of the statement Sam exports for
               them — same module, same numbers, same file. -->
          <button type="button" class="copy-btn" disabled={stmtBusy} onclick={saveStatementCsv} title="Save the full statement — every job, extra and payout — as a spreadsheet">
            <Icon name="printer" size={14} /> Statement
          </button>
          <button type="button" class="copy-btn" onclick={copyStatement} title="Copy a short statement recap you can paste into a message">
            <Icon name="copy" size={14} /> Recap
          </button>
        {/if}
      </div>
    </div>

    <!-- Headline trio — three calm numbers as an OPEN hairline-divided money
         row (not a boxed strip). "Cash kept · comes off your pay" — the
         user-mandated plain-English read — lives here. -->
    {#if !blankSlate}
      <div class="money-row">
        {#each metrics as m (m.label)}
          <div class="money-cell">
            <Metric label={m.label} value={m.value} sub={m.sub} tone={m.tone} delta={m.delta} />
          </div>
        {/each}
      </div>
    {/if}
  </header>

  <!-- New hire (blankSlate): header only. Everything below arrives with the
       first job. Closed after the History panel. -->
  {#if !blankSlate}
  {#if isSales}
    <!-- ───────── Sales: commission status — open ledger ─────────
         Every value + sign convention is the original math, untouched. -->
    <Panel span={5}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">Commission status</span>
          <h2 class="phead-title">You're owed now</h2>
        </div>
        <span class="phead-meta">
          <span class="pm">{money(collected)} ready</span>
          <span class="pm">{collectedJobs.length} client-paid</span>
        </span>
      {/snippet}
      <div class="owe-figure">
        <span class="owe-now"><AnimatedNumber value={Math.max(0, ianOweNow)} format={money} /></span>
        <span class="owe-cap">ready to pay out to you now</span>
      </div>
      <dl class="ledger">
        <div class="led"><dt><span class="kdot" aria-hidden="true"></span><span class="nw">Cash collected</span></dt><dd>{money(ianCash)}</dd></div>
        <div class="led"><dt><span class="kdot" aria-hidden="true"></span><span class="nw">Already paid out</span></dt><dd>{money(ianPaidOut)}</dd></div>
        {#if ianBonuses !== 0}
          <div class="led"><dt><span class="kdot" class:pos={ianBonuses > 0} class:neg={ianBonuses < 0} aria-hidden="true"></span><span class="nw">Bonuses</span></dt><dd>{ianBonuses > 0 ? '+ ' : '− '}{money(Math.abs(ianBonuses))}</dd></div>
        {/if}
      </dl>
      {@render readyEvidence()}
    </Panel>

    <!-- ───────── Sales: online vs direct — hairline-divided halves ───────── -->
    <Panel span={7}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">Channel split</span>
          <h2 class="phead-title">Online vs direct</h2>
        </div>
        <span class="phead-meta"><span class="pm">{currentYear}</span></span>
      {/snippet}
      <div class="splits">
        <div class="split">
          <span class="split-tag"><span class="split-dot dot-cob" aria-hidden="true"></span> Online</span>
          <span class="split-value"><AnimatedNumber value={onlineEarned} format={money} /></span>
          <span class="split-sub">
            <span class="split-pct">{Math.round(onlinePct * 100)}%</span>
            <span class="nw">{onlineCount} jobs</span>
            <span class="nw">· warm web leads</span>
          </span>
        </div>
        <div class="split">
          <span class="split-tag"><span class="split-dot dot-neu" aria-hidden="true"></span> Direct</span>
          <span class="split-value"><AnimatedNumber value={directEarned} format={money} /></span>
          <span class="split-sub">
            <span class="split-pct">{Math.round(directPct * 100)}%</span>
            <span class="nw">{directCount} jobs</span>
            <span class="nw">· cold close</span>
          </span>
        </div>
      </div>
    </Panel>
  {:else}
    {@const s = myStats}
    <!-- ───────── Cleaner: how your pay adds up — the receipt ─────────
         Legacy "net owed" math as an open ledger: readyToPayOut + extras −
         cash − paidOut = netOwed. The AR-pipeline number is shown below as
         informational, NOT in the math, so the formula visibly adds up to
         the displayed total. All values + sign conventions untouched. -->
    <Panel span={5}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">Pay math</span>
          <h2 class="phead-title">How your pay adds up</h2>
        </div>
        <span class="phead-meta">
          <span class="pm">{s.doneCount} done</span>
          <span class="pm">{s.paidCount} {myHourly > 0 ? 'ready' : 'client-paid'}</span>
          <span class="pm">{rateWords} rate</span>
        </span>
      {/snippet}
      <dl class="ledger">
        <div class="led"><dt><span class="kdot pos" aria-hidden="true"></span><span class="nw">Ready (client paid)</span></dt><dd>+ {money(s.readyToPayOut)}</dd></div>
        {#if s.extrasTotal !== 0}
          <div class="led"><dt><span class="kdot" class:pos={s.extrasTotal > 0} class:neg={s.extrasTotal < 0} aria-hidden="true"></span><span class="nw">Extras</span></dt><dd>{s.extrasTotal > 0 ? '+ ' : '− '}{money(Math.abs(s.extrasTotal))}</dd></div>
        {/if}
        {#if s.cashCollected > 0}
          <!-- Owner-mandated wording, kept verbatim. The two phrases are
               separate nowrap atoms so a phone wraps at the "·", never
               mid-phrase. -->
          <div class="led"><dt><span class="kdot neg" aria-hidden="true"></span><span class="nw">Cash kept</span> · <span class="nw">comes off your pay</span></dt><dd>− {money(s.cashCollected)}</dd></div>
        {/if}
        {#if s.paidOut > 0}
          <div class="led"><dt><span class="kdot neg" aria-hidden="true"></span><span class="nw">Already paid to you</span></dt><dd>− {money(s.paidOut)}</dd></div>
        {/if}
        <!-- Same words as the hero on purpose: this sum line and the big
             number up top are the SAME figure, and saying it the same way
             ("The shop owes you") makes that impossible to miss when the
             page is being read out loud over a dispute. -->
        <div class="led led-total">
          <dt><span class="nw">{s.netOwed >= 0 ? 'Owed to you' : 'You owe'}</span></dt>
          <dd><AnimatedNumber value={Math.abs(s.netOwed)} format={money} /></dd>
        </div>
        {#if s.owedNow > 0}
          <div class="led led-pipeline"><dt><span class="nw">Still coming</span> — <span class="nw">clients haven't paid yet</span></dt><dd>{money(s.owedNow)}</dd></div>
        {/if}
      </dl>
      {@render readyEvidence()}
    </Panel>
  {/if}

  <!-- ───────── Today ─────────
       The crew taps a job to open its drill and run the I'm here / Start /
       Mark Done stepper. openJob untouched. -->
  <!-- Only on a day with work: an empty one repeated Today's "Nothing
       scheduled" a tab away, as a full empty state. -->
  {#if todayJobs.length > 0}
  <Panel span={7}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Today</span>
        <h2 class="phead-title">On the schedule</h2>
      </div>
      <span class="phead-meta"><span class="pm">{todayJobs.length} job{todayJobs.length === 1 ? '' : 's'}</span></span>
    {/snippet}
    {#if todayJobs.length === 0}
      <EmptyState icon="calendar" title="Nothing on today's schedule"
                  hint="Jobs booked for you show up here on the day." />
    {:else}
      <ul class="rows">
        {#each todayJobs as j, i (j.id ?? i)}
          {@const c = clientById.get(j.clientId)}
          {@const jobName = c?.name || j.clientName || 'Unknown'}
          {@const earned = earnedFor(j)}
          {@const cash = isJobCash(j)}
          {@const st = statusFor(j)}
          <li>
            <button class="row row-btn" type="button" onclick={() => openJob(j.id)}>
              <span class="row-name">{jobName}</span>
              <span class="row-meta">
                {#if cash}<CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />{/if}
                <StatusPill label={st.label} tone={st.tone} />
                <span class="rm-when">{fmtTime(j.time) || '—'}</span>
                {#if j.service}<span class="rm-txt">{j.service}</span>{/if}
                {#if c?.address}<span class="rm-txt rm-addr">{c.address}</span>{/if}
              </span>
              <span class="row-side">
                <span class="row-cut">+ {money(earned)}</span>
                <span class="row-total">job {moneyExact(j.total)}</span>
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </Panel>
  {/if}

  <!-- ───────── Owed / Commissions owed ───────── -->
  <Panel span={isSales ? 5 : 7}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">{isSales ? 'Pipeline' : 'Not paid yet'}</span>
        <!-- Not "Owed to you": the header above says what the shop owes ($0
             until a client pays), and this panel titled "Owed to you $17"
             directly under it contradicted it. These are earned, waiting on
             the client — the header's own "Still coming" line. -->
        <h2 class="phead-title">{isSales ? 'Commissions owed' : 'Waiting on clients'}</h2>
      </div>
      <span class="phead-meta">
        <span class="pm">{owedNowJobs.length} job{owedNowJobs.length === 1 ? '' : 's'}</span>
        <span class="pm">{money(owedNow)}</span>
      </span>
    {/snippet}
    {#if owedNowJobs.length === 0}
      <EmptyState icon="check-circle" title="All caught up"
                  hint="Every finished job has been paid by the client." />
    {:else}
      <ul class="rows">
        {#each owedRows as j, i (j.id ?? i)}
          {@const c = clientById.get(j.clientId)}
          {@const jobName = c?.name || j.clientName || 'Unknown'}
          {@const earned = earnedFor(j)}
          {@const attr = isSales ? salesAttribution(j.soldBy) : null}
          {@const cash = isJobCash(j)}
          <li>
            <button class="row row-btn" type="button" onclick={() => openJob(j.id)}>
              <span class="row-name">{jobName}</span>
              <span class="row-meta">
                {#if cash}<CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />{/if}
                {#if isSales && attr}<StatusPill label={attr.channel} tone={attr.channel === 'online' ? 'cobalt' : 'neutral'} />{/if}
                <span class="rm-when">{relativeDay(j.date)}</span>
                {#if j.service}<span class="rm-txt">{j.service}</span>{/if}
              </span>
              <span class="row-side">
                <span class="row-cut">+ {money(earned)}</span>
                <span class="row-total">job {moneyExact(j.total)}</span>
              </span>
            </button>
          </li>
        {/each}
      </ul>
      {#if owedNowJobs.length > 20}
        <p class="more">+ {owedNowJobs.length - 20} more</p>
      {/if}
    {/if}
  </Panel>

  {#if !isSales}
    {#if myExtras.length > 0}
      {@const s = myStats}
      <!-- ───────── Cleaner: extras ledger — open section ───────── -->
      <Panel span={5}>
        {#snippet header()}
          <div class="phead">
            <span class="eyebrow">Adjustments</span>
            <h2 class="phead-title">Extras</h2>
          </div>
          <span class="phead-meta">
            <span class="pm">{myExtras.length}</span>
            <span class="pm">{money(s.extrasTotal)}</span>
          </span>
        {/snippet}
        <ul class="rows">
          {#each myExtras.slice(0, 20) as e, i (e.id ?? i)}
            {@const signed = extraSignedAmount(e)}
            <li>
              <div class="row" data-no-rail>
                <!-- The Pre-Data-Loss marker is the balance Sam carried
                     forward at the settle-up, not a bonus — the statement
                     exports already call it "Opening balance"; naming it
                     the same here keeps screen and CSV telling one story. -->
                <span class="row-name"><span class="kdot" class:pos={signed >= 0} class:neg={signed < 0} aria-hidden="true"></span>{isDataLossExtra(e) ? 'Opening balance' : e.type === 'deduct' ? 'Deduction' : 'Bonus'}</span>
                <span class="row-meta">
                  {#if e.date}<span class="rm-when">{relativeDay(e.date)}</span>{/if}
                  {#if e.note || e.label}<span class="rm-txt">{e.note || e.label}</span>{/if}
                </span>
                <span class="row-side">
                  <span class="row-cut">{signed >= 0 ? '+ ' : '− '}{money(Math.abs(signed))}</span>
                </span>
              </div>
            </li>
          {/each}
        </ul>
        {#if myExtras.length > 20}
          <p class="more">+ {myExtras.length - 20} more</p>
        {/if}
      </Panel>
    {/if}

    {#if myPayouts.length > 0}
      {@const s = myStats}
      <!-- ───────── Cleaner: payouts received — the true objects on the page.
           Each payout is a receipt, so each gets real card chrome. ───────── -->
      <Panel span={12}>
        {#snippet header()}
          <div class="phead">
            <span class="eyebrow">Settled</span>
            <h2 class="phead-title">Payouts received</h2>
          </div>
          <span class="phead-meta">
            <span class="pm">{myPayouts.length}</span>
            <span class="pm">{money(s.paidOut)}</span>
          </span>
        {/snippet}
        <div class="receipts">
          {#each myPayouts.slice(0, 20) as p, i (p.id ?? i)}
            <article class="receipt">
              <div class="receipt-top">
                <span class="receipt-method">{p.method || 'payout'}</span>
                <span class="receipt-amt">{money(Number(p.amount) || 0)}</span>
              </div>
              {#if p.note || p.notes}<p class="receipt-note">{p.note || p.notes}</p>{/if}
              <div class="receipt-foot">
                <span class="receipt-date">{p.date || ''}</span>
                <span class="receipt-badge"><span class="dot dot-green" aria-hidden="true"></span>paid to you</span>
              </div>
            </article>
          {/each}
        </div>
        {#if myPayouts.length > 20}
          <p class="more">+ {myPayouts.length - 20} more</p>
        {/if}
      </Panel>
    {/if}
  {/if}

  <!-- ───────── History — period chips as quiet controls ───────── -->
  <Panel span={12}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">History</span>
        <h2 class="phead-title">Completed jobs</h2>
      </div>
      <div class="phead-side">
        <div class="period-chips h-scroll" role="group" aria-label="History period">
          <button class="p-chip" type="button" class:active={historyPeriod === 7} aria-pressed={historyPeriod === 7} onclick={() => historyPeriod = 7}>7 days</button>
          <button class="p-chip" type="button" class:active={historyPeriod === 30} aria-pressed={historyPeriod === 30} onclick={() => historyPeriod = 30}>30 days</button>
          <button class="p-chip" type="button" class:active={historyPeriod === 90} aria-pressed={historyPeriod === 90} onclick={() => historyPeriod = 90}>90 days</button>
        </div>
        <span class="phead-meta">
          <span class="pm">{historyJobs.length} completed</span>
          <span class="pm">{money(historyEarned)} earned</span>
        </span>
      </div>
    {/snippet}
    {#if historyJobs.length === 0}
      <EmptyState icon="clock" title="No completed jobs in the last {historyPeriod} days"
                  hint="Pick a longer window above to see further back." />
    {:else}
      <ul class="rows rows-split">
        {#each historyRows as j, i (j.id ?? i)}
          {@const c = clientById.get(j.clientId)}
          {@const jobName = c?.name || j.clientName || 'Unknown'}
          {@const earned = earnedFor(j)}
          {@const paid = isJobPaid(j)}
          {@const attr = isSales ? salesAttribution(j.soldBy) : null}
          {@const cash = isJobCash(j)}
          <li class:dim={!paid}>
            <button class="row row-btn" type="button" onclick={() => openJob(j.id)}>
              <span class="row-name">{jobName}</span>
              <span class="row-meta">
                {#if cash}
                  <CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />
                {:else if paid}
                  <StatusPill label="Paid" tone="green" />
                {:else}
                  <StatusPill label="Pending" tone="amber" />
                {/if}
                {#if isSales && attr}<StatusPill label={attr.channel} tone={attr.channel === 'online' ? 'cobalt' : 'neutral'} />{/if}
                <span class="rm-when">{relativeDay(j.date)}</span>
                {#if j.service}<span class="rm-txt">{j.service}</span>{/if}
              </span>
              <span class="row-side">
                <span class="row-cut">+ {money(earned)}</span>
              </span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </Panel>
  {/if}

</div>

<!-- ───────── The evidence behind "ready" ─────────
     A disclosure, not a panel: the receipt stays the hero and the proof sits
     one tap under it. Every row opens the job it names, so "what am I owed
     and for what" is answerable to the individual house. Rendered under both
     the cleaner ledger and the sales ledger — one snippet, one behaviour. -->
{#snippet readyEvidence()}
  {#if readyRows.length > 0}
    <div class="evidence">
      <button
        type="button"
        class="ev-toggle"
        onclick={() => readyOpen = !readyOpen}
        aria-expanded={readyOpen}
        aria-controls="ready-evidence"
      >
        <span class="ev-label">
          {readyOpen ? 'Hide' : 'Show'} the {collectedJobs.length} job{collectedJobs.length === 1 ? '' : 's'} behind this
        </span>
        <span class="ev-chev" class:open={readyOpen} aria-hidden="true"><Icon name="chevron-down" size={14} /></span>
      </button>

      {#if readyOpen}
        <ul class="ev-list" id="ready-evidence">
          {#each readyRows as j, i (j.id ?? i)}
            {@const c = clientById.get(j.clientId)}
            {@const jobName = c?.name || j.clientName || 'Unknown'}
            <li>
              <button class="ev-row" type="button" onclick={() => openJob(j.id)} aria-label="Open {jobName}, {relativeDay(j.date)}">
                <span class="ev-date">{j.date || '—'}</span>
                <span class="ev-name">{jobName}</span>
                <span class="ev-cut">+ {money(earnedFor(j))}</span>
              </button>
            </li>
          {/each}
        </ul>
        {#if collectedJobs.length > readyRows.length}
          <p class="more">+ {collectedJobs.length - readyRows.length} more · see the full log below</p>
        {/if}
      {/if}
    </div>
  {/if}
{/snippet}

<style>
  /* ───────── Open header band ─────────
     The global .command-band supplies the unboxed layout, baseline hairline
     and cobalt thread; .cb-stack + .cb-head-row give us the two-deck stack
     (identity/hero row, then the money row). Everything here is the
     pay-specific voice: the plain-English label over the figure, quiet tags,
     the chart's footprint, the open money row. */
  .band-label {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 500;
    letter-spacing: -0.01em;
    color: var(--ink-2);
    line-height: 1.1;
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  /* Direction of the debt as a single dot: green = money coming to you,
     amber = you're carrying the shop's cash. The words still say it. */
  .lbl-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--green);
    flex: none;
  }
  .lbl-dot.owing { background: var(--amber); }

  .cb-money { margin-top: var(--s-1); }

  .band-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: var(--s-3);
    min-width: 0;
  }
  /* NOT `.chip` — the global mobile rule inflates every `.chip` to a 44px
     tap target, which turned these three static readouts into fat bars on a
     phone. They're text, not controls. */
  .band-tag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-1);
    /* Facts under the hero, as words joined by middots — three hairline
       capsules in a scrolling row was chrome for three numbers. */
    background: none;
    border: none;
    padding: 4px 0;
    border-radius: 0;
    white-space: nowrap;
  }
  .band-tag.quiet { color: var(--ink-3); }
  .band-tag + .band-tag::before { content: '·'; color: var(--ink-4); margin-right: 4px; }
  .dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; flex: none; }
  .dot-green { background: var(--green); }

  /* First-run sentence — takes the chips' slot so the header keeps its
     rhythm whether there is history or not. */
  .band-note {
    margin: var(--s-3) 0 0;
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-3);
    max-width: 46ch;
  }

  /* The band's single action. Secondary by design: the numbers are the page,
     this is the way to carry them somewhere. */
  /* Three staging actions now, so the row wraps rather than pushing the
     header off a 375px screen. */
  .band-actions { display: flex; align-items: flex-start; flex-shrink: 0; flex-wrap: wrap; gap: var(--s-2); }
  .copy-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 0 15px;
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .copy-btn:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); border-color: var(--line-3); }
  .copy-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .copy-btn:disabled { opacity: 0.45; cursor: not-allowed; }

  /* ───────── Evidence disclosure ─────────
     Hairline-topped, no box. The toggle is a quiet text control; the rows are
     the tightest form of the page's row vocabulary — date, name, cut. */
  .evidence { margin-top: var(--s-3); border-top: 1px solid var(--line); }
  .ev-toggle {
    appearance: none;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    background: none;
    border: none;
    padding: 10px var(--s-1);
    min-height: 44px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    cursor: pointer;
    text-align: left;
    transition: color var(--d-fast) var(--ease-out);
  }
  .ev-toggle:hover { color: var(--ink-1); }
  .ev-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-sm); }
  .ev-label { min-width: 0; }
  .ev-chev { display: inline-flex; flex: none; transition: transform var(--d-fast) var(--ease-out); }
  .ev-chev.open { transform: rotate(180deg); }

  .ev-list { list-style: none; margin: 0 0 var(--s-2); padding: 0; display: flex; flex-direction: column; }
  .ev-list > li + li { border-top: 1px solid var(--line); }
  .ev-row {
    appearance: none;
    width: 100%;
    display: grid;
    grid-template-columns: 88px minmax(0, 1fr) auto;
    align-items: baseline;
    gap: var(--s-3);
    background: none;
    border: none;
    border-radius: var(--r-sm);
    padding: 9px var(--s-1);
    min-height: 40px;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  .ev-row:hover { background: rgba(15, 23, 42, 0.042); }
  .ev-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .ev-date {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .ev-name {
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-1);
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ev-cut {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    justify-self: end;
  }

  /* ───────── Headline trio — an OPEN money row, not a boxed strip.
     Hairline-divided cells under the hero's rule; the numbers read as the
     header's second line. <Metric> owns the type; this owns the rhythm. */
  .money-row {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    border-top: 1px solid var(--line);
    padding-top: var(--s-5);
  }
  .money-cell {
    min-width: 0;
    padding: 0 var(--s-5);
    border-left: 1px solid var(--line);
  }
  .money-cell:first-child { padding-left: 0; border-left: none; }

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
  /* Header meta is built from atomic nowrap facts joined by a middot, so a
     narrow phone wraps BETWEEN facts and never mid-phrase. */
  .phead-meta {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 3px 9px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    min-width: 0;
    align-self: flex-start;
  }
  .pm { white-space: nowrap; }
  .pm + .pm::before { content: '· '; color: var(--ink-4); }
  .phead-side {
    display: flex;
    align-items: center;
    gap: var(--s-4);
    flex-wrap: wrap;
    min-width: 0;
  }
  .phead-side .phead-meta { align-self: center; }

  /* ───────── Pay-math / commission ledger — hairline-separated rows.
     Label + kind dot left, amount right in tabular nums. Numbers are ink;
     the small dot carries the credit/debit tone (design law: ink-first). */
  .owe-figure { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .owe-now {
    font-family: var(--font-display);
    font-size: var(--t-3xl);
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
    white-space: nowrap;
  }
  .owe-cap { font-size: var(--t-sm); color: var(--ink-3); font-weight: 500; }

  .ledger { display: flex; flex-direction: column; margin: 0; }
  .led {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: baseline;
    gap: var(--s-4);
    padding: 10px var(--s-1);
    border-top: 1px solid var(--line);
    font-size: var(--t-sm);
  }
  .led:first-child { border-top: 0; }
  .led dt {
    color: var(--ink-2);
    font-weight: 500;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px 6px;
    min-width: 0;
  }
  .led dd {
    margin: 0;
    font-weight: 600;
    color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    justify-self: end;
  }
  /* Every label phrase is an atom: a wrap can only happen at a "·" or "—"
     boundary, never inside a phrase. */
  .nw { white-space: nowrap; }
  .kdot { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-3); flex: none; }
  .kdot.pos { background: var(--green); }
  .kdot.neg { background: var(--amber); }
  /* The sum line — a stronger hairline above, the answer in display type. */
  .led-total {
    border-top: 1px solid var(--line-2);
    margin-top: var(--s-2);
    padding-top: var(--s-3);
    align-items: center;
  }
  .led-total dt { color: var(--ink-0); font-weight: 600; font-size: var(--t-base); }
  .led-total dd {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
  }
  /* AR pipeline: informational, visibly subordinate, dashed rule above. */
  .led-pipeline { border-top: 1px dashed var(--line); }
  .led-pipeline dt, .led-pipeline dd { color: var(--ink-3); font-weight: 500; }

  /* ───────── Sales split — hairline-divided halves, no boxes ───────── */
  .splits { display: grid; grid-template-columns: 1fr 1fr; }
  .split {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    padding: var(--s-1) var(--s-5);
    min-width: 0;
  }
  .split:first-child { padding-left: var(--s-1); }
  .split + .split { border-left: 1px solid var(--line); }
  .split-tag {
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  /* Tone lives on the label dot; the value itself is ink. */
  .split-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .split-dot.dot-cob { background: var(--cwc-cobalt-2); }
  .split-dot.dot-neu { background: var(--ink-3); }
  .split-value {
    font-family: var(--font-display);
    font-size: var(--t-2xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
    white-space: nowrap;
  }
  .split-sub { font-size: var(--t-xs); color: var(--ink-3); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
  .split-pct {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    background: transparent;
    border: none;
    padding: 1px 0;
    border-radius: 0;
    white-space: nowrap;
    flex: none;
  }

  /* ───────── Lists — editorial hairline rows, no per-row boxes.
     Each row is a 2×2: the name and the crew's cut on the scan line, the
     metadata rail and the job total beneath. Amounts right, tabular; kind
     lives in dots + small pills. This shape is identical at 1600px and
     375px — nothing reflows into a different composition on a phone. */
  .rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .rows > li { border-top: 1px solid var(--line); min-width: 0; }
  .rows > li:first-child { border-top: 0; }
  /* The history log packs into two columns on wide panels (the only
     full-width list) so the long ledger reads without endless scroll. */
  .rows-split { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: var(--s-8); }
  .rows-split > li:nth-child(2) { border-top: 0; }
  .more { text-align: center; color: var(--ink-3); font-size: var(--t-xs); padding: var(--s-2); }

  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      "name side"
      "meta side";
    column-gap: var(--s-4);
    row-gap: 3px;
    align-items: center;
    width: 100%;
    /* Comfortably past the 44px thumb minimum on every device. */
    min-height: 56px;
    padding: 10px var(--s-2);
    background: none;
    border: 0;
    border-radius: var(--r-md);
    text-align: left;
    min-width: 0;
  }
  /* Button-style row — tap a job to open its drill + run the
     I'm here / Start / Mark Done stepper. Hover response (wash + cobalt
     leading edge) comes from the global living-surfaces layer on .row. */
  .row-btn {
    appearance: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .row-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .row-name {
    grid-area: name;
    font-weight: 600;
    font-size: var(--t-sm);
    color: var(--ink-0);
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .row-name .kdot { display: inline-block; margin-right: 7px; }

  /* The metadata rail: atomic nowrap units (pills, the date/time) followed
     by shrinkable text that ellipsizes. On a wide panel the rail is a single
     clipped line; on a phone it wraps — but only ever BETWEEN atoms. */
  .row-meta {
    grid-area: meta;
    display: flex;
    align-items: center;
    gap: 4px 7px;
    min-width: 0;
    overflow: hidden;
    font-size: var(--t-xs);
    color: var(--ink-2);
    white-space: nowrap;
  }
  .rm-when { font-weight: 600; color: var(--ink-3); font-variant-numeric: tabular-nums; flex: none; }
  .rm-txt {
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The separator belongs to the atom that follows it, so it can never be
     orphaned at the start of a wrapped line. */
  .rm-txt:not(:first-child)::before { content: '·'; color: var(--ink-4); margin-right: 6px; }

  .row-side {
    grid-area: side;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    justify-content: center;
    gap: 2px;
    min-width: 84px;
  }
  .row-cut {
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    line-height: 1.15;
  }
  .row-total {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  li.dim .row { opacity: 0.68; }

  /* ───────── Payout receipts — the true floating objects on the page.
     Flat fill + hairline + controlled radius; everything else stays open. */
  .receipts {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
    gap: var(--s-3);
  }
  .receipt {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    padding: var(--s-4);
    background: var(--panel-fill);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    box-shadow: var(--panel-shadow);
    min-width: 0;
  }
  .receipt-top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--s-3);
    min-width: 0;
  }
  .receipt-method {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-transform: capitalize;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .receipt-amt {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    flex: none;
  }
  .receipt-note {
    font-size: var(--t-xs);
    color: var(--ink-2);
    line-height: 1.45;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .receipt-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
    padding-top: var(--s-2);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs);
    color: var(--ink-3);
  }
  .receipt-date { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .receipt-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    white-space: nowrap;
  }

  /* ───────── Period chips — the quiet history control ───────── */
  .period-chips {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--panel-fill);
    max-width: 100%;
  }
  .p-chip {
    appearance: none;
    border: 0;
    background: none;
    color: var(--ink-3);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 5px 11px;
    border-radius: calc(var(--r-md) - 3px);
    cursor: pointer;
    white-space: nowrap;
    flex: none;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .p-chip:hover { color: var(--ink-1); }
  .p-chip.active { background: var(--bg-3); color: var(--ink-0); }

  /* ───────── Responsive ─────────
     The .bento grid collapses to one column < 900px (app.css). Here: the
     money row steps 3 → 2 → 1 (numbers stay big rather than being crushed
     into 120px tracks), the split halves stack, and the row rail is allowed
     to wrap between its atoms. */
  @media (max-width: 900px) {
    .money-row { grid-template-columns: 1fr 1fr; row-gap: var(--s-5); }
    .money-cell { padding: 0 var(--s-4); }
    .money-cell:nth-child(odd) { padding-left: 0; border-left: none; }
    .rows-split { grid-template-columns: minmax(0, 1fr); }
    .rows-split > li:nth-child(2) { border-top: 1px solid var(--line); }
  }
  @media (max-width: 720px) {
    .splits { grid-template-columns: minmax(0, 1fr); }
    .split { padding: var(--s-4) var(--s-1); }
    .split:first-child { padding-top: var(--s-1); }
    .split + .split { border-left: 0; border-top: 1px solid var(--line); }
    /* Full 44px thumb targets on the truck phone. The strip itself scrolls
       rather than squeezing the chips if the header row gets tight. */
    .p-chip { min-height: 44px; padding: 0 14px; display: inline-flex; align-items: center; }
    .period-chips {
      align-items: center;
      overflow-x: auto;
      scrollbar-width: none;
      scroll-snap-type: x proximity;
    }
    .period-chips::-webkit-scrollbar { display: none; }
    .p-chip { scroll-snap-align: start; }
    .row { padding: 10px 2px; }
    .led { padding: 12px var(--s-1); }
    /* Evidence rows: the date column gives up its fixed track so the client
       name keeps a readable width on a phone. */
    .ev-row { grid-template-columns: 74px minmax(0, 1fr) auto; }
    .band-actions { width: 100%; }
    .copy-btn { flex: 1; justify-content: center; }
  }
  /* Three share actions as one row of equal tiles, glyph over word — the
     iOS share-sheet shape. As a wrapping row they broke 2 + 1, with Recap
     alone on a full-width second line. */
  @media (max-width: 560px) {
    .band-actions { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); }
    .copy-btn { flex-direction: column; gap: 5px; min-height: 64px; padding: 8px 4px; white-space: nowrap; }
  }
  @media (max-width: 560px) {
    /* One number per line — a pay figure squeezed into a 150px track is
       worse than a slightly longer page. */
    .money-row { grid-template-columns: minmax(0, 1fr); row-gap: 0; }
    .money-cell,
    .money-cell:nth-child(odd) {
      padding: var(--s-4) 0;
      border-left: none;
      border-top: 1px solid var(--line);
    }
    .money-cell:first-child { padding-top: 0; border-top: none; }

    /* Three short facts. On a phone they wrap — each fact whole, spaced by
       the gap instead of middots (a middot opening a second line reads as a
       typo). A sideways scroller faded the last fact at the edge, and a fact
       fading out reads as text cut off, not as something to swipe. */
    .band-chips { column-gap: 14px; row-gap: 0; }
    .band-tag + .band-tag::before { content: none; }

    /* Let the metadata rail wrap — atoms stay whole, so a wrap lands between
       "Confirmed" and "9am", never inside a phrase. */
    .row-meta { flex-wrap: wrap; overflow: visible; }
    /* The address is the long atom: on a phone it always takes its own line,
       with no separator — wrapping it left a lone "· 14 Birch Lane". */
    .rm-addr { flex-basis: 100%; }
    .rm-txt.rm-addr::before { content: none; }
    .row-side { min-width: 72px; }
  }
  @media (max-width: 480px) {
    .cb-money { font-size: var(--t-4xl); }
    .owe-now { font-size: var(--t-2xl); }
  }
</style>
