<script>
  // Admin · Profit cockpit — Sam-only page.
  //
  // This is the "what did I actually make" page. Distinct from Crew (which
  // shows what each cleaner is owed) and Ian's SalesDrill (which shows his
  // commissions). The profit math here is:
  //
  //   Revenue collected
  //   − Cleaner payouts (jobCut on done+paid jobs)
  //   − Sales commissions (salesCut on done+paid jobs)
  //   − Bonuses paid (extras with type='extra' minus type='deduct')
  //   = Profit collected (cash Sam keeps after paying everyone)
  //
  // Plus HST owed (13% of revenue collected, remittable on tax day) and an
  // AR view of what's pending. The page also has period switching (YTD,
  // current quarter, current month, last 12 weeks).

  import { onMount, untrack } from 'svelte';
  import { store, isAdminView, isCrewKey, viewerName, cleanerOptions } from '../lib/store.svelte.js';
  import { deleteExpense, restoreExpense } from '../lib/expenseWrites.js';
  import { sumExpenses, byCategory, categoryLabel, expenseAmount, sumExpenseTax } from '../lib/expenses.js';
  import { navigate } from '../lib/router.svelte.js';
  import { invoiceBalance, money, moneyExact, moneyCents, todayISO, invoiceDue, colorFor, initials, timeAgo, shortDate } from '../lib/format.js';
  import { workerNoun } from '../lib/trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker  = $derived(workerNoun({ cap: true }));
  const Workers = $derived(workerNoun({ plural: true, cap: true }));
  const worker  = $derived(workerNoun());
  import { isJobDone, isJobPaid, isInvoicePaid, jobCut, salesCut, salesAttribution, ownerRevenue, extraSignedAmount, extraCleanerOf, normCleaner, documentHstRate, hstStampMismatches, isOwner, isSalesPerson, pctForCleaner } from '../lib/pay.js';
  import { displayName } from '../lib/people.js';
  // The three detectors that had no reader. See the integrity block below.
  import { getGuardTrips } from '../lib/data/core.js';
  import { campaignRetentionReport } from '../lib/campaigns.svelte.js';
  import { rollupByService, rollupByCrew } from '../lib/jobcost.js';
  // WHITE-LABEL: this page narrates the owner by name in four places. The name
  // resolves; it is not typed. Empty settings → the compiled literal, so the
  // rendered sentences are unchanged for the current business.
  import { ownerFirstName, taxLabel, businessName } from '../lib/business.js';
  import { taxSummary, invoicesCsv, expensesCsv } from '../lib/taxReport.js';
  import { downloadCsv } from '../lib/crewStatement.js';
  import { toast } from '../lib/toast.svelte.js';
  import { actionFailed } from '../lib/firestore.js';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import AnimatedNumber from '../lib/AnimatedNumber.svelte';
  import Icon from '../lib/Icon.svelte';
  import { openClient, openInvoice, openCleaner, openSales } from '../lib/drills.svelte.js';
  import { freqDays } from '../lib/recurring.js';

  // Recurring committed — the standing revenue the active plans lock in,
  // normalized to a monthly figure (a $120 biweekly plan = ~$260/mo).
  const recurringMonthly = $derived.by(() => {
    let mo = 0, n = 0;
    for (const s of (store.recurringSeries || [])) {
      if (!s.active) continue;
      const days = freqDays(s.frequency) || 30;
      mo += (Number(s.total) || 0) * (30 / days);
      n += 1;
    }
    return { monthly: Math.round(mo), count: n };
  });

  // Admin-only. If someone gets here without admin role (URL fishing,
  // browser bookmark from a previous session), redirect to dashboard.
  onMount(() => {
    if (!isAdminView()) navigate('/dashboard');
  });

  const today = $derived(todayISO());
  const todayDate = $derived(new Date(today + 'T12:00:00'));
  const currentYear = $derived(todayDate.getFullYear());

  // ─── Period selector ───
  // ytd     = year to date
  // quarter = current calendar quarter (Q1/Q2/Q3/Q4)
  // month   = current calendar month
  // wk12    = trailing 12 weeks
  // life    = lifetime (all dates)
  let period = $state('ytd');
  const periodLabel = $derived.by(() => {
    if (period === 'ytd')     return `${currentYear} YTD`;
    if (period === 'quarter') {
      const q = Math.floor(todayDate.getMonth() / 3) + 1;
      return `Q${q} ${currentYear}`;
    }
    if (period === 'month')   return todayDate.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
    if (period === 'wk12')    return 'Last 12 weeks';
    return 'Lifetime';
  });

  // The label inside a sentence: "Net profit kept · 2026 YTD" keeps its
  // capitals (it was lowercased to "2026 ytd" and "q3 2026"); only the two
  // phrases that are ordinary words step down.
  const periodPhrase = $derived(period === 'wk12' || period === 'life' ? periodLabel.toLowerCase() : periodLabel);

  function inPeriod(iso) {
    if (!iso) return false;
    if (period === 'life') return true;
    const d = new Date(iso + 'T12:00:00');
    if (period === 'ytd')     return d.getFullYear() === currentYear;
    if (period === 'quarter') {
      const q  = Math.floor(todayDate.getMonth() / 3);
      const qd = Math.floor(d.getMonth() / 3);
      return d.getFullYear() === currentYear && qd === q;
    }
    if (period === 'month') {
      return d.getFullYear() === currentYear && d.getMonth() === todayDate.getMonth();
    }
    if (period === 'wk12') {
      const diff = (todayDate.getTime() - d.getTime()) / 86_400_000;
      return diff >= 0 && diff < 84; // 12 weeks
    }
    return true;
  }

  // ─── The prior comparable window ─────────────────────────────────────────
  // A P&L figure with nothing beside it is trivia. Every period on this page
  // now carries the SAME-LENGTH window immediately before it, so "$14,200 net"
  // becomes "$14,200 net, up $2,140 on last month" — the comparison a chart
  // would have been drawn to imply, stated outright.
  //
  // Windows are built as explicit ranges rather than as a second predicate, so
  // the prior window is provably the same LENGTH as the current one: the start
  // shifts by the period's own unit (a month, a quarter, a year, 84 days) and
  // the end is start + the current window's day span. Month-to-date therefore
  // compares against the same number of days of the previous month, never
  // against a full month it was never going to beat.
  //
  // Lifetime has no prior window and says so by rendering nothing.
  const DAY_MS = 86_400_000;
  function shiftMonths(d, n) {
    // Safe here and only here: every start date below is the 1st of a month or
    // a plain day offset, so setMonth can never roll a 31st into the next month.
    const x = new Date(d.getTime());
    x.setMonth(x.getMonth() + n);
    return x;
  }
  function isoOf(d) {
    return d.getFullYear() + '-'
      + String(d.getMonth() + 1).padStart(2, '0') + '-'
      + String(d.getDate()).padStart(2, '0');
  }

  const periodRange = $derived.by(() => {
    if (period === 'life') return null;
    if (period === 'month')   return { start: new Date(currentYear, todayDate.getMonth(), 1, 12), end: todayDate };
    if (period === 'quarter') return { start: new Date(currentYear, Math.floor(todayDate.getMonth() / 3) * 3, 1, 12), end: todayDate };
    if (period === 'ytd')     return { start: new Date(currentYear, 0, 1, 12), end: todayDate };
    return { start: new Date(todayDate.getTime() - 83 * DAY_MS), end: todayDate }; // wk12
  });

  const priorRange = $derived.by(() => {
    const r = periodRange;
    if (!r) return null;
    const span = Math.round((r.end.getTime() - r.start.getTime()) / DAY_MS);
    let start;
    if (period === 'month')        start = shiftMonths(r.start, -1);
    else if (period === 'quarter') start = shiftMonths(r.start, -3);
    else if (period === 'ytd')     start = shiftMonths(r.start, -12);
    else                           start = new Date(r.start.getTime() - 84 * DAY_MS);
    // HARD CLAMP — the prior window may never touch the current one.
    // Month-to-date is the case that breaks naive arithmetic: on March 31 the
    // current window is 31 days, February is 28, and start + span lands on
    // March 3 — three days that are already counted in the CURRENT figure,
    // inflating the baseline and understating the growth. The window is cut at
    // the day before the current one starts instead, and the header states the
    // real span so a shorter baseline is disclosed rather than disguised.
    const cap = new Date(r.start.getTime() - DAY_MS);
    const end = new Date(Math.min(start.getTime() + span * DAY_MS, cap.getTime()));
    if (end.getTime() < start.getTime()) return null;   // degenerate — say nothing
    return { start, end, days: Math.round((end.getTime() - start.getTime()) / DAY_MS) + 1 };
  });
  // Day count of the window on screen, so the two can be compared in words.
  const periodDays = $derived(
    periodRange ? Math.round((periodRange.end.getTime() - periodRange.start.getTime()) / DAY_MS) + 1 : 0
  );

  const priorISO = $derived(priorRange ? { s: isoOf(priorRange.start), e: isoOf(priorRange.end) } : null);
  function inPrior(iso) {
    if (!priorISO || !iso) return false;
    return iso >= priorISO.s && iso <= priorISO.e;
  }
  const priorLabel = $derived.by(() => {
    if (!priorRange) return '';
    if (period === 'month')   return priorRange.start.toLocaleDateString('en-CA', { month: 'long' });
    if (period === 'quarter') return `Q${Math.floor(priorRange.start.getMonth() / 3) + 1} ${priorRange.start.getFullYear()}`;
    if (period === 'ytd')     return `${priorRange.start.getFullYear()} to date`;
    return 'prior 12 weeks';
  });

  // ─── Scoped data ───
  const scopedJobs     = $derived(store.jobs.filter(j => inPeriod(j.date)));
  const scopedInvoices = $derived(store.invoices.filter(i => inPeriod(i.date)));
  const scopedExtras   = $derived((store.cleanerExtras || []).filter(e => inPeriod(e.date)));
  // Money out that isn't crew pay, dated in the window (expenses.js). Until
  // this existed nothing but the crew came off profit, so a business that
  // spent $400 on mulch read "100% margin".
  const scopedExpenses = $derived((store.expenses || []).filter(e => inPeriod(e.date)));
  const expensesTotal  = $derived(sumExpenses(scopedExpenses));
  const expenseCats    = $derived(byCategory(scopedExpenses));
  const recentExpenses = $derived([...scopedExpenses]
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.id) - Number(a.id)))
    .slice(0, 8));

  // O(1) client lookups — shared by top clients + open AR (was a
  // store.clients.find() per row).
  const clientById = $derived(new Map(store.clients.map(c => [c.id, c])));

  const doneJobs   = $derived(scopedJobs.filter(isJobDone));
  const paidJobs   = $derived(doneJobs.filter(isJobPaid));
  const unpaidJobs = $derived(doneJobs.filter(j => !isJobPaid(j)));

  // ─── Profit math ───
  // Revenue COLLECTED = what actually landed in the business on paid jobs.
  // AR pending = delivered work the client hasn't paid for yet.
  //
  // EVERY revenue figure on this page goes through pay.js ownerRevenue(j),
  // NOT raw Number(j.total). A contractor sub-job's `total` is the list price
  // the contractor's customer sees; Sam only invoices his take (Dazzle 60%,
  // Northern 100%). Summing raw totals made this page report more revenue —
  // and therefore more profit — than the Owner drill for the identical dates,
  // because computeOwnerStats/weeklyOwnerRevenue have always used ownerRevenue.
  const revenueCollected = $derived(paidJobs.reduce((s, j) => s + ownerRevenue(j), 0));
  const arPending        = $derived(unpaidJobs.reduce((s, j) => s + ownerRevenue(j), 0));

  // Cleaner payouts on collected revenue (the money that's actually leaving
  // Sam's pocket). For each paid job, jobCut() returns the cleaner's % of
  // the total — same helper Crew + MyPay use, so the numbers tie out.
  //
  // CRITICAL: Sam's own cleaner cut on his own jobs is NOT a business
  // expense. He's the owner paying himself — that money stays in the
  // company. So we filter Sam out of the payouts sum. His revenue is 100%
  // profit on those jobs (less Ian's commission if Ian also sold it).
  function isSamCleaner(j) { return isOwner(j?.cleaner); }
  const cleanerPayoutsCollected = $derived(
    paidJobs.filter(j => !isSamCleaner(j)).reduce((s, j) => s + jobCut(j), 0)
  );
  // What's still owed to cleaners on AR jobs (Sam will pay this when client
  // pays). Shown as a "pipeline expense" — not deducted from current profit
  // because the revenue isn't in the bank yet. Sam's jobs excluded.
  const cleanerPayoutsPipeline  = $derived(
    unpaidJobs.filter(j => !isSamCleaner(j)).reduce((s, j) => s + jobCut(j), 0)
  );

  // Sales commissions (Ian) on collected revenue.
  const salesCommissionsCollected = $derived(paidJobs.reduce((s, j) => s + salesCut(j), 0));
  const salesCommissionsPipeline  = $derived(unpaidJobs.reduce((s, j) => s + salesCut(j), 0));

  // Bonuses Sam has paid out (extras, signed). Includes both 'extra' (paid
  // gas/recleans/bonuses, positive) and 'deduct' (advances repaid, negative).
  // Net positive = an expense Sam ate. Net negative = recovered money.
  // EXCLUDE Sam's own extras (he's the owner, paying himself a bonus isn't
  // a business expense).
  const bonusesNet = $derived(scopedExtras
    .filter(e => !isOwner(extraCleanerOf(e)))
    .reduce((s, e) => s + extraSignedAmount(e), 0));

  // PROFIT = collected revenue − collected cleaner cuts − collected
  // commissions − net bonuses. This is the cash Sam keeps after paying
  // everyone for completed+paid work.
  const profitCollected = $derived(
    Math.round((revenueCollected - cleanerPayoutsCollected - salesCommissionsCollected - bonusesNet - expensesTotal) * 100) / 100
  );
  const profitMargin = $derived(revenueCollected > 0 ? Math.round((profitCollected / revenueCollected) * 100) : 0);

  // The prior window run through the IDENTICAL formula — same ownerRevenue,
  // same jobCut, same owner-labour exclusion, same signed extras. It has to be
  // the same arithmetic or the comparison is a lie; that is why it re-derives
  // here instead of reusing a different helper's shape.
  const priorStats = $derived.by(() => {
    if (!priorISO) return null;
    const paid = store.jobs.filter(j => inPrior(j.date) && isJobDone(j) && isJobPaid(j));
    const revenue  = paid.reduce((s, j) => s + ownerRevenue(j), 0);
    const cleaners = paid.filter(j => !isSamCleaner(j)).reduce((s, j) => s + jobCut(j), 0);
    const sales    = paid.reduce((s, j) => s + salesCut(j), 0);
    const bonus    = (store.cleanerExtras || [])
      .filter(e => inPrior(e.date))
      .filter(e => !isOwner(extraCleanerOf(e)))
      .reduce((s, e) => s + extraSignedAmount(e), 0);
    const spent = sumExpenses((store.expenses || []).filter(e => inPrior(e.date)));
    const profit = Math.round((revenue - cleaners - sales - bonus - spent) * 100) / 100;
    return {
      revenue: Math.round(revenue * 100) / 100,
      profit,
      jobs: paid.length,
      margin: revenue > 0 ? Math.round((profit / revenue) * 100) : 0
    };
  });

  // Signed % change against the prior window. Null when there is no baseline —
  // a "+100%" grown out of zero is decoration, not information.
  function deltaPct(now, was) {
    if (!Number.isFinite(was) || was <= 0) return null;
    return ((now - was) / was) * 100;
  }
  // The four comparison rows. Money rows carry both a dollar swing and a
  // percentage; margin and job count carry point/count swings, because a
  // percentage change of a percentage is a sentence nobody parses correctly.
  // A window with nothing in it is not a baseline: "+ $14,676 · was $0" on
  // four cells said one fact four times. It becomes one sentence instead.
  const priorEmpty = $derived(!!priorStats && !(priorStats.revenue > 0) && !(priorStats.jobs > 0));
  const compareRows = $derived.by(() => {
    const p = priorStats;
    if (!p || priorEmpty) return [];
    return [
      { key: 'rev',    label: 'Revenue collected', now: money(revenueCollected), was: money(p.revenue),
        diff: revenueCollected - p.revenue, pct: deltaPct(revenueCollected, p.revenue), kind: 'money' },
      { key: 'profit', label: 'Net profit kept',   now: money(profitCollected),  was: money(p.profit),
        diff: profitCollected - p.profit,   pct: deltaPct(profitCollected, p.profit),   kind: 'money' },
      { key: 'margin', label: 'Margin',            now: profitMargin + '%',      was: p.margin + '%',
        diff: profitMargin - p.margin,      pct: null, kind: 'points' },
      { key: 'jobs',   label: 'Jobs paid',         now: String(paidJobs.length), was: String(p.jobs),
        diff: paidJobs.length - p.jobs,     pct: null, kind: 'count' }
    ];
  });
  function diffText(row) {
    if (row.diff === 0) return 'flat';
    const sign = row.diff > 0 ? '+' : '−';
    const mag = Math.abs(row.diff);
    if (row.kind === 'money')  return sign + ' ' + money(mag);
    if (row.kind === 'points') return sign + mag + ' pts';
    return sign + mag + (mag === 1 ? ' job' : ' jobs');
  }

  // PROFIT-WHEN-AR-CLEARS = if every AR job paid right now, this is what
  // total profit would land at. Useful for "if I collect everything, what
  // am I really making?" planning.
  const profitIfArClears = $derived(
    Math.round(((revenueCollected + arPending) - (cleanerPayoutsCollected + cleanerPayoutsPipeline) - (salesCommissionsCollected + salesCommissionsPipeline) - bonusesNet) * 100) / 100
  );

  // ─── HST owed ───
  // The write side (format.js invoiceTotals) defines the schema: `total` is
  // the PRE-TAX subtotal, `hst` is total × rate, `grand` is what the customer
  // pays, and `includeHst === false` means the document is tax-exempt.
  // format.js invoiceDue reads it back the same way.
  //
  // The old math here contradicted that on both fallback branches:
  //   • `includeHst === false` ADDED 13% — exactly backwards, it's the flag
  //     for "no tax was charged", so a tax-exempt invoice created a phantom
  //     remittance liability.
  //   • the default branch did `sub − sub/1.13`, i.e. backed tax OUT of an
  //     HST-included total. `total` is pre-tax, so that understated the real
  //     HST on every legacy invoice by ~11.5%.
  // Net effect: the "HST owed to CRA" KPI disagreed with the HST worksheet in
  // the Reports drill, which reads the same invoices.
  //
  // Rule below, which reconciles to invoiceDue() in every branch
  // (hst always == invoiceDue(i) − total):
  //   tax-exempt          → 0
  //   stamped inv.hst     → that value, frozen at issue time
  //   explicit breakdown  → grand − total
  //   legacy subtotal     → total × rate
  function hstOf(i) {
    if (i?.includeHst === false) return 0;
    const stamped = Number(i?.hst);
    if (Number.isFinite(stamped) && stamped > 0) return stamped;
    const sub   = Number(i?.total) || 0;
    const grand = Number(i?.grand);
    if (Number.isFinite(grand) && grand > sub) return grand - sub;
    // documentHstRate() (pay.js → format.hstRateOf) is THE per-document rate.
    // The line here used to be `Number(i.hstRate) > 0 ? … : 0.13`, and `> 0`
    // rejects a LEGITIMATE 0% rate: an invoice issued under a 0% override fell
    // through to the compiled 13% and booked a phantom remittance liability in
    // this KPI — the number that ends up on a CRA filing. The resolver accepts
    // 0, and clamps a nonsense rate (>0.5) back to the compiled default.
    const rate = documentHstRate(i);
    return Math.round(sub * rate * 100) / 100;
  }
  const hstOwed = $derived.by(() => {
    let total = 0;
    for (const i of scopedInvoices) {
      if (!isInvoicePaid(i)) continue;
      total += hstOf(i);
    }
    return Math.round(total * 100) / 100;
  });
  // The other half of the tax picture, and the half that ambushes people: tax
  // billed on invoices the client has NOT paid. CRA counts GST/HST when it is
  // invoiced (or paid, if sooner) — so this is reportable for the period just
  // the same, out of money the owner may not have yet. Same hstOf() rule,
  // unpaid side of the book.
  const hstOnAr = $derived.by(() => {
    let total = 0;
    for (const i of scopedInvoices) {
      if (isInvoicePaid(i)) continue;
      total += hstOf(i);
    }
    return Math.round(total * 100) / 100;
  });

  // What goes on the return for this window: tax on every invoice DATED in
  // it, paid or not, and sales before tax (lib/taxReport.js).
  const taxPeriod = $derived(taxSummary(scopedInvoices, hstOf, isInvoicePaid));

  // The P&L column reads as one column: cents on every line once any line has
  // them ("$55.00" over "$150.90"), whole dollars when none does.
  const plCents = $derived([revenueCollected, cleanerPayoutsCollected, salesCommissionsCollected, bonusesNet, expensesTotal, profitCollected]
    .some((v) => Math.round((Number(v) || 0) * 100) % 100 !== 0));
  const plMoney = (n) => (plCents ? moneyCents(n) : money(n));
  // The tax on receipts logged as expenses in the window — claimed back
  // (input tax credits), so what is actually sent is the difference.
  const taxCredits = $derived(sumExpenseTax(scopedExpenses));
  const taxNet = $derived(Math.round((taxPeriod.tax - taxCredits) * 100) / 100);
  function downloadInvoices() {
    const csv = invoicesCsv(scopedInvoices, {
      taxOf: hstOf, isPaid: isInvoicePaid, taxLabel: tax,
      clientName: (i) => clientById.get(i.clientId)?.name || i.clientName || ''
    });
    const slug = (businessName() || 'business').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'business';
    const span = periodRange ? `${isoOf(periodRange.start)}-to-${isoOf(periodRange.end)}` : 'all';
    if (!downloadCsv(`${slug}-invoices-${span}.csv`, csv)) toast.error('Could not download — try on a computer');
    else toast.success(`${taxPeriod.count} invoice${taxPeriod.count === 1 ? '' : 's'} downloaded`);
  }
  function downloadExpenses() {
    const jobById = new Map((store.jobs || []).map((j) => [String(j.id), j]));
    const csv = expensesCsv(scopedExpenses, {
      categoryLabel, taxLabel: tax,
      jobLabel: (id) => { const j = jobById.get(String(id)); return j ? [j.clientName, j.service, j.date].filter(Boolean).join(' · ') : ''; }
    });
    const slug = (businessName() || 'business').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'business';
    const span = periodRange ? `${isoOf(periodRange.start)}-to-${isoOf(periodRange.end)}` : 'all';
    if (!downloadCsv(`${slug}-expenses-${span}.csv`, csv)) toast.error('Could not download — try on a computer');
    else toast.success(`${scopedExpenses.length} expense${scopedExpenses.length === 1 ? '' : 's'} downloaded`);
  }

  // ─── 12-week trends ───
  // Bucket index 11 = this week, 0 = 11 weeks ago.
  // CASH BASIS MEANS WHEN THE MONEY CAME IN. Bucketed by the job's booked
  // date, a job done early and paid today but booked for Friday landed in a
  // week that hasn't happened, fell off the end of the array, and the panel
  // said "No collected revenue in the trailing 12 weeks" under a hero showing
  // that very payment. The payment stamp leads; the job date is the fallback
  // for jobs paid before stamps existed, and nothing lands in the future.
  function paidMoment(j) {
    const p = j.paidAt;
    const ms = p && typeof p.toMillis === 'function' ? p.toMillis() : (p ? Date.parse(p) : NaN);
    if (Number.isFinite(ms)) return new Date(ms);
    return j.date ? new Date(j.date + 'T12:00:00') : null;
  }
  function weeklyBucketsForJobs(jobsList, valueFn) {
    const out = new Array(12).fill(0);
    for (const j of jobsList) {
      const d = paidMoment(j);
      if (!d) continue;
      const dayDiff = Math.max(0, Math.floor((todayDate.getTime() - d.getTime()) / 86_400_000));
      const idx = 11 - Math.floor(dayDiff / 7);
      if (idx >= 0 && idx < 12) out[idx] += valueFn(j);
    }
    return out;
  }
  const weeklyRevenue = $derived(weeklyBucketsForJobs(paidJobs, j => ownerRevenue(j)));
  // Per-job mirror of the headline profit formula, matching pay.js
  // weeklyOwnerProfit exactly: owner revenue − cleaner cut (Sam's own labour
  // excluded, it stays in the company) − sales commission. Charging Sam's own
  // cut here made the trend line sit below the hero number it sits under.
  // Spends come off the week they were spent in, same as the headline.
  const weeklyExpenses = $derived.by(() => {
    const out = new Array(12).fill(0);
    for (const e of scopedExpenses) {
      const d = e.date ? new Date(String(e.date).slice(0, 10) + 'T12:00:00') : null;
      if (!d || isNaN(d.getTime())) continue;
      const dayDiff = Math.max(0, Math.floor((todayDate.getTime() - d.getTime()) / 86_400_000));
      const idx = 11 - Math.floor(dayDiff / 7);
      if (idx >= 0 && idx < 12) out[idx] += expenseAmount(e);
    }
    return out;
  });
  const weeklyProfit  = $derived(weeklyBucketsForJobs(paidJobs, j =>
    ownerRevenue(j) - (isSamCleaner(j) ? 0 : jobCut(j)) - salesCut(j)
  ).map((v, i) => Math.round((v - weeklyExpenses[i]) * 100) / 100));
  // ─── Presentational trend helper ───
  // Compares the most-recent 4 weeks against the prior 4 weeks of a 12-week
  // bucket array → a signed % delta chip. Purely a visualization of the
  // existing weekly arrays; never feeds profit math.
  //
  // Only revenue and profit carry deltas. The old build also fabricated
  // per-week "AR" and "HST" series for two more chips: the AR one actually
  // measured downstream payouts (not AR at all), and the HST one was a
  // constant multiple of revenue — trendPct is scale-invariant, so its chip
  // showed the revenue delta wearing a tax label. Both were decoration
  // pretending to be instruments; removed.
  function trendPct(buckets) {
    if (!Array.isArray(buckets) || buckets.length < 8) return null;
    const recent = buckets.slice(-4).reduce((s, v) => s + v, 0);
    const prior  = buckets.slice(-8, -4).reduce((s, v) => s + v, 0);
    if (prior <= 0) return null;   // growth out of nothing is not a percentage
    return ((recent - prior) / prior) * 100;
  }
  const revenueTrend = $derived(trendPct(weeklyRevenue));
  const profitTrend  = $derived(trendPct(weeklyProfit));

  // The hero's chip used to say "vs prior 4 wks" no matter which period was
  // selected — so switching to Quarter changed every number on the page except
  // the one comparison sitting beside the biggest one. It now measures the
  // window the page is actually showing, and only falls back to the rolling
  // 4-vs-4 read on Lifetime, where "the period before" does not exist.
  const heroDelta = $derived.by(() => {
    const p = deltaPct(profitCollected, priorStats?.profit);
    if (Number.isFinite(p)) return { pct: p, label: 'vs ' + priorLabel };
    // The rolling read is for Lifetime only: beside a YTD figure it compared a
    // different window than the one on screen.
    if (!priorStats && Number.isFinite(profitTrend)) return { pct: profitTrend, label: 'vs the 4 weeks before' };
    return null;
  });
  const revenueDelta = $derived.by(() => {
    const p = deltaPct(revenueCollected, priorStats?.revenue);
    return Number.isFinite(p) ? p : revenueTrend;
  });

  // ─── Top clients ─── (this period, by revenue collected)
  const topClients = $derived.by(() => {
    const map = new Map();
    for (const j of paidJobs) {
      if (!j.clientId) continue;
      const cur = map.get(j.clientId) || { id: j.clientId, revenue: 0, count: 0 };
      cur.revenue += ownerRevenue(j);
      cur.count   += 1;
      map.set(j.clientId, cur);
    }
    return Array.from(map.values())
      .map(r => ({ ...r, name: clientById.get(r.id)?.name || 'Client' }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 8);
  });

  // ─── Cleaner payout breakdown ─── (this period, by collected payouts)
  // Excludes Sam (owner — his cut on his own jobs is kept as profit, not
  // an expense) and Ian (sales, shown separately below the cleaner list).
  //
  // Jobs with NO cleaner still cost money: jobCut() falls back to the default
  // 30% for an unknown/blank name, so they are already inside the
  // cleanerPayoutsCollected line in the P&L above. Dropping them here (the
  // old `if (!j.cleaner) continue`) meant the bars silently summed short of
  // the cost line they're supposed to explain. They now get their own row.
  const payeeKey = (j) => normCleaner(j?.cleaner) || '_unassigned';
  const payoutByCleaner = $derived.by(() => {
    const map = new Map();
    for (const j of paidJobs) {
      const key = payeeKey(j);
      // The owner's own work is profit, not a crew cost; a salesperson who
      // never cleans has no crew line.
      if (key !== '_unassigned' && !isCrewKey(key)) continue;
      const cur = map.get(key) || {
        key,
        label: key === '_unassigned' ? 'Unassigned' : displayName(key),
        unassigned: key === '_unassigned',
        cut: 0, count: 0
      };
      cur.cut   += jobCut(j);
      cur.count += 1;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.cut - a.cut);
  });

  // One commission lane per salesperson who sold something this period.
  const salesLanes = $derived.by(() => {
    const by = new Map();
    for (const j of paidJobs) {
      const a = salesAttribution(j.soldBy);
      if (!a) continue;
      const cur = by.get(a.person) || { key: a.person, name: displayName(a.person), count: 0, earned: 0 };
      cur.count += 1;
      cur.earned += salesCut(j);
      by.set(a.person, cur);
    }
    return [...by.values()].filter((l) => l.earned > 0).sort((a, b) => b.earned - a.earned);
  });

  // How many jobs did the owner personally do this period? Surfaces as a small
  // info chip in the cleaner-payouts block ("Sam did N jobs · kept $X as
  // owner profit"). Important context — without it, Sam would wonder where
  // his cleaning hours went.
  const samJobsThisPeriod = $derived(paidJobs.filter(j => isOwner(j.cleaner)));
  const samRevenueThisPeriod = $derived(samJobsThisPeriod.reduce((s, j) => s + ownerRevenue(j), 0));

  // (The cleaner/client bar rows used to carry 72×22px inline sparklines —
  // axis-less squiggles the owner's chart bar rightly calls decoration. Gone;
  // the bar track, count and amount are the row's facts.)

  // ─── Service revenue mix ─── (this period)
  // jobcost.js rollup — identical bucketing and ownerRevenue sums to the old
  // inline map, PLUS gross profit and margin per service (revenue − crew pay
  // − commission, the same pay.js rules as the P&L hero above, so "keeps"
  // here reconciles with it). Re-sorted by revenue: this panel is the MIX;
  // the reports drill ranks by profit.
  const serviceMix = $derived(
    rollupByService(paidJobs).sort((a, b) => b.revenue - a.revenue).slice(0, 6)
  );
  const pctOf = (m) => (m == null ? null : Math.round(m * 100));

  // ─── Profit per hour on site ─── (collected work, jobcost.js)
  // The crew comparison nobody at $149-399/mo can print: gross profit earned
  // per hour of arrive→done time. Hours exist only where the Day Sheet's
  // "I'm here"/"Done" stamps landed — each row says how much of it was
  // actually measured, and rows with no stamps say so instead of guessing.
  const crewHourly   = $derived(rollupByCrew(paidJobs));
  const crewTimedAny = $derived(crewHourly.some(r => r.timedCount > 0));
  function hoursLabel(mins) {
    if (!mins) return '0h';
    const h = mins / 60;
    return (h >= 10 ? Math.round(h) : Math.round(h * 10) / 10) + 'h';
  }
  function crewCoverage(r) {
    if (r.timedCount === 0) return 'no time on site recorded yet';
    const jobs = r.count === 1 ? 'job' : 'jobs';
    const base = r.timedCount < r.count
      ? `${r.timedCount} of ${r.count} ${jobs} timed · ${hoursLabel(r.timedMinutes)} on site`
      : `${r.count} ${jobs} timed · ${hoursLabel(r.timedMinutes)} on site`;
    return r.ownerRun ? base + ' · owner, labour stays in company' : base;
  }

  // ─── Recent AR (top 10 oldest unpaid) ─── (for the side panel)
  // Sort by date first (oldest date = biggest age), THEN enrich — so only the
  // 10 rendered rows pay for Date math + client lookups.
  //
  // NOTE ON SCOPE: this list is deliberately LIFETIME and INVOICE-based —
  // an invoice from 90 days ago is exactly the one Sam needs to chase, and
  // hiding it because the period selector says "this month" would be the
  // wrong behaviour. That's why the panel quotes `openArTotal` below rather
  // than `arPending` (period-scoped, job-based): the header number now comes
  // from the same set of records the list is drawn from.
  const openInvoices = $derived(store.invoices.filter(i => !isInvoicePaid(i) && i.date));
  const openArTotal  = $derived(openInvoices.reduce((s, i) => s + invoiceBalance(i), 0));
  const topAR = $derived.by(() => {
    const todayMs = todayDate.getTime();
    return openInvoices
      .slice()
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .slice(0, 10)
      .map(i => ({
        ...i,
        _age: Math.round((todayMs - new Date(i.date + 'T12:00:00').getTime()) / 86_400_000),
        _amt: invoiceBalance(i),
        _client: clientById.get(i.clientId)?.name || 'Client'
      }));
  });

  // ─── The P&L as ONE segmented bar (presentational) ───
  // The waterfall drawn as a single horizontal track: full width = revenue
  // collected, cost segments notch in from the left (muted red/amber), and
  // the cobalt remainder is net kept. Widths are shares of revenueCollected —
  // the exact derives the old ledger printed, zero new money math. The net
  // segment flex-grows so the track always closes flush despite rounding.
  // The P&L is a statement (see the markup): each line's share of what was
  // collected is printed beside it — the figure the old segmented bar's
  // widths were encoding. Same derives, no new money math.
  const shareOfRevenue = (v) => (revenueCollected > 0 ? Math.round((Math.abs(v) / revenueCollected) * 100) + '%' : '');

  // ─── Week labels for the 12-week ledger (presentational) ───
  // Week dates for the 12 trailing buckets (index 11 = this week) so every
  // ledger row names its real week, not "Week 1/12".
  const weekLabels = $derived.by(() => {
    const out = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(todayDate.getTime() - i * 7 * 86_400_000);
      out.push(i === 0 ? 'This week' : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }));
    }
    return out;
  });

  // ─── 12-week ledger + comparative facts (presentational) ───
  // The trend panel used to draw the two weekly arrays as sparklines; the
  // owner ruled every line chart out, so the same arrays now print as
  // numbers. Zero new money math — pure re-presentation of the buckets.
  //
  // weekRows: newest week first, each row carrying revenue, profit and margin.
  // (A share-of-best-week figure used to ride along to size a magnitude rail;
  // the rail is gone, so the figure is too.)
  // THE BUSINESS'S OWN FIRST WEEK. A workspace a week old printed eleven
  // rows of $0 under this week's real figure, and averaged its first payment
  // over four weeks it didn't exist for. Rows (and the 4-week average) start
  // at the week of the earliest job on the books.
  const firstWeekIdx = $derived.by(() => {
    let earliest = null;
    for (const j of (store.jobs || [])) if (j?.date && (!earliest || j.date < earliest)) earliest = j.date;
    if (!earliest) return 11;
    const d = new Date(earliest + 'T12:00:00');
    const days = Math.floor((todayDate.getTime() - d.getTime()) / 86_400_000);
    return Math.max(0, Math.min(11, 11 - Math.floor(Math.max(0, days) / 7)));
  });
  const weekRows = $derived.by(() => {
    const out = [];
    for (let i = 11; i >= firstWeekIdx; i--) {
      const rev  = weeklyRevenue[i] || 0;
      const prof = weeklyProfit[i]  || 0;
      out.push({
        i,
        label: weekLabels[i],
        rev,
        prof,
        margin: rev > 0 ? Math.round((prof / rev) * 100) : null
      });
    }
    return out;
  });

  // The four questions each sparkline was silently asked, answered outright:
  // this week, last week, 4-week average, best week (and when it was).
  function weekFacts(arr) {
    let bestIdx = 0;
    for (let i = 1; i < 12; i++) if ((arr[i] || 0) > (arr[bestIdx] || 0)) bestIdx = i;
    return {
      now:  arr[11] || 0,
      last: arr[10] || 0,
      // Over the weeks the business has existed, up to four.
      avg4: Math.round(arr.slice(Math.max(8, firstWeekIdx)).reduce((s, v) => s + (v || 0), 0) / (12 - Math.max(8, firstWeekIdx))),
      best: arr[bestIdx] || 0,
      bestLabel: weekLabels[bestIdx]
    };
  }
  // Weeks the business has had in the 12-week window. The fact rows compare
  // weeks; with one week, "4-wk avg" and "best" were this week's figure
  // twice more, over a ledger whose only row says it again.
  const weeksLive = $derived(12 - firstWeekIdx);
  const revFacts  = $derived(weekFacts(weeklyRevenue));
  const profFacts = $derived(weekFacts(weeklyProfit));
  // Any cash in the window at all? Drives the panel's honest empty state.
  const wk12Any = $derived(weeklyRevenue.some(v => v > 0) || weeklyProfit.some(v => v > 0));

  // Aging on the open-AR book. The rows already carry a per-invoice age rail,
  // but the thing a business owner actually acts on is the aggregate: how much
  // of the book has gone past 30 days. Same records, one extra pass.
  const arOver30 = $derived.by(() => {
    const todayMs = todayDate.getTime();
    let amt = 0, n = 0;
    for (const i of openInvoices) {
      const age = Math.round((todayMs - new Date(i.date + 'T12:00:00').getTime()) / 86_400_000);
      if (age > 30) { amt += invoiceBalance(i); n += 1; }
    }
    return { amt, n };
  });

  // Does ANY collected revenue exist outside the selected window? Drives the
  // empty state's next action — offering "view lifetime" when the period is
  // simply too narrow beats a dead sentence, and staying silent when the
  // business genuinely has no collected revenue at all beats a lying button.
  const hasLifetimeRevenue = $derived(store.jobs.some(j => isJobDone(j) && isJobPaid(j)));

  // ─── Period switcher options ───
  const PERIODS = [
    { k: 'month',   l: 'Month' },
    { k: 'quarter', l: 'Quarter' },
    { k: 'ytd',     l: 'YTD' },
    { k: 'wk12',    l: '12wk' },
    { k: 'life',    l: 'Lifetime' }
  ];

  // In-the-black / in-the-red flag for the hero sub line.
  const inBlack = $derived(profitCollected >= 0);
  // The owner's own name, resolved. Used in the four sentences on this page
  // that talk ABOUT him — never typed.
  const owner = $derived(ownerFirstName());
  // The owner reading their own P&L is "you", not "Dana".
  const viewerIsOwner = $derived(isOwner(viewerName()));
  const keeperWord = $derived(viewerIsOwner ? 'what you keep' : 'what ' + owner + ' keeps');
  // A comparison needs something earlier to compare with: a business whose
  // every paid job sits inside this window has no "2025 to date".
  const paidEver = $derived(store.jobs.filter(j => isJobDone(j) && isJobPaid(j)).length);
  const hasCrew = $derived(cleanerOptions().length > 0);
  // What the tax LINE is called. The RATE stays in settings.svelte.js; this is
  // the label only, so a GST/PST operator does not read "HST owed".
  const tax = $derived(taxLabel());

  // ─── Copy the P&L ────────────────────────────────────────────────────────
  // The one thing an owner does with this page that the app could not do for
  // him: get the numbers out. A bookkeeper asking "what did you collect in Q2"
  // should cost one tap, not a screenshot and a retype.
  //
  // Clipboard only. It reads derives that already exist and writes nothing —
  // no record is touched and nobody is contacted.
  async function copyPL() {
    const pad = (s) => String(s).padEnd(24, ' ');
    const L = [];
    L.push(`P&L · ${periodLabel}`);
    L.push('');
    L.push(pad('Revenue collected') + money(revenueCollected) + `  (${paidJobs.length} paid job${paidJobs.length === 1 ? '' : 's'})`);
    if (cleanerPayoutsCollected > 0) L.push(pad(`${Worker} payouts`) + '− ' + money(cleanerPayoutsCollected));
    if (salesCommissionsCollected > 0) L.push(pad('Sales commissions') + '− ' + money(salesCommissionsCollected));
    if (bonusesNet !== 0) {
      L.push(pad(bonusesNet > 0 ? 'Crew bonuses paid' : 'Crew bonuses recovered') + (bonusesNet > 0 ? '− ' : '+ ') + money(Math.abs(bonusesNet)));
    }
    if (expensesTotal > 0) {
      L.push(pad('Expenses') + '− ' + money(expensesTotal));
      for (const c of expenseCats) L.push(pad('  ' + c.label) + money(c.total));
    }
    L.push(pad('Net kept') + money(profitCollected) + `  (${profitMargin}% margin)`);
    L.push('');
    if (priorStats) {
      L.push(`vs ${priorLabel}`);
      for (const r of compareRows) L.push(pad('  ' + r.label) + r.was + '  →  ' + r.now + '   ' + diffText(r));
      L.push('');
    }
    L.push(pad('AR pending') + money(arPending) + `  (${unpaidJobs.length} done, unpaid)`);
    L.push(pad('If all AR clears') + money(profitIfArClears));
    L.push(pad(`Sales before ${tax}`) + money(taxPeriod.salesBeforeTax) + `  (${taxPeriod.count} invoice${taxPeriod.count === 1 ? '' : 's'})`);
    L.push(pad(`${tax} to report`) + money(taxPeriod.tax));
    L.push(pad('  collected') + money(taxPeriod.taxPaid));
    if (taxPeriod.taxUnpaid > 0) L.push(pad('  not paid yet') + money(taxPeriod.taxUnpaid));
    if (taxCredits > 0) {
      L.push(pad(`${tax} paid on expenses`) + '− ' + money(taxCredits));
      L.push(pad(`${tax} to send (about)`) + money(taxNet));
    }
    L.push('');
    L.push(`Revenue counts when a job is paid; ${tax} counts on the invoice date, as CRA does.`);
    try {
      await navigator.clipboard.writeText(L.join('\n'));
      toast.success('P&L copied');
    } catch {
      toast.error('Could not copy — check clipboard permission');
    }
  }

  // ─── Integrity ───────────────────────────────────────────────────────
  // Three detectors that were written, tested and read by nobody. Each one
  // watches something that cannot be seen from any other screen, and each one
  // asked, in its own source, for exactly this panel:
  //
  //   pay.js hstStampMismatches   — an invoice or quote whose stamped tax
  //     contradicts its own stamped rate. Nothing in the app writes such a row
  //     today, which is why it needs a watchdog rather than a fix: the day
  //     something does, the tax line on a customer document disagrees with the
  //     total beside it. Its docblock names "the Admin integrity panel".
  //   firestore.js getGuardTrips  — every time the wipe guard REFUSED a write.
  //     It has been on the console as `window.cwcGuard.trips` and nowhere a
  //     human would look. A trip is not a fault; it is the guard doing its job,
  //     and the owner should know it happened.
  //   campaigns.svelte.js campaignRetentionReport — what the campaign history
  //     is costing the one document the whole app lives in, and what could be
  //     let go of. It DELETES NOTHING and nothing here runs on a timer; the
  //     summary is a reading, and acting on it is a human pressing delete in
  //     the campaign drill.
  //
  // Read-only, ink-first, tone as a dot and only when the number means
  // something. No chart, no card — the same footnote voice as the storage line
  // it sits beside.
  const hstOff = $derived(hstStampMismatches([...(store.invoices || []), ...(store.quotes || [])]));
  const guardTrips = $derived.by(() => {
    // localStorage, not $state — it cannot invalidate a derive on its own. It
    // is read once per render of this page, which is exactly when somebody is
    // looking, and a trip that lands while the page is open shows on the next
    // period switch or reload. Honest, and cheaper than a poll.
    // NEWEST FIRST: recordGuardTrip() unshifts, so index 0 is the most recent.
    const trips = getGuardTrips() || [];
    return { count: trips.length, at: trips.length ? (trips[0]?.at || '') : '' };
  });
  const retention = $derived(campaignRetentionReport());

  // ─── The re-total (presentational) ───
  // On a period switch the ledger lines swap instantly, but the net-profit
  // figure holds a beat (~250ms) and then counts to its new value — the
  // receipt visibly re-runs. profitCollected itself is untouched; this is a
  // delayed mirror feeding AnimatedNumber. First paint is immediate.
  let profitDisplayed = $state(undefined);
  $effect(() => {
    const target = profitCollected;
    if (untrack(() => profitDisplayed) === undefined) { profitDisplayed = target; return; }
    const t = setTimeout(() => { profitDisplayed = target; }, 250);
    return () => clearTimeout(t);
  });
</script>

<div class="bento">

  <!-- ───────── (1) Open header · the P&L cockpit ─────────
       Not a card: an open section on the canvas. Title + period switcher
       above the section rule; below it the page's ONE huge number (net
       profit kept), the P&L drawn as a single segmented bar with a quiet
       inline legend, and the AR projection as a hairline-topped footnote.
       Every figure is the exact derive the old boxed waterfall printed. -->
  <Panel span={12}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Owner P&L · {periodLabel}</span>
        <h1 class="page-title">Profit</h1>
      </div>
      <div class="head-tools">
        <div class="period" role="group" aria-label="Reporting period">
          {#each PERIODS as opt (opt.k)}
            <button type="button" class="pp" class:active={period === opt.k} aria-pressed={period === opt.k} onclick={() => period = opt.k}>{opt.l}</button>
          {/each}
        </div>
        <button type="button" class="copy-pl" onclick={copyPL} title="Copy this period's P&L as plain text">
          <Icon name="copy" size={14} /> Copy P&L
        </button>
      </div>
    {/snippet}

    <div class="hero">
      <span class="hero-label">Net profit kept · {periodPhrase}</span>
      <div class="hero-row">
        <span class="hero-num"><AnimatedNumber value={profitDisplayed ?? profitCollected} format={moneyExact} duration={400} /></span>
        {#if heroDelta}
          <span class="hero-delta" class:up={heroDelta.pct > 0} class:down={heroDelta.pct < 0}>
            {(Math.round(heroDelta.pct) > 0 ? '+' : '') + Math.round(heroDelta.pct)}%
          </span>
          <span class="hero-vs">{heroDelta.label}</span>
        {/if}
      </div>
      <!-- A margin needs revenue: "0% margin" over $0 collected said nothing. -->
      {#if revenueCollected > 0 || !inBlack}
        <p class="hero-sub">
          <span class="hero-dot" class:neg={!inBlack} aria-hidden="true"></span>
          {revenueCollected > 0 ? profitMargin + '% margin · ' : ''}{keeperWord}{inBlack ? '' : ' · running negative'}
        </p>
      {/if}
    </div>

    <!-- ───────── (2) The P&L as a statement ─────────
         Revenue at the top, each cost on its own line, net kept under a rule —
         and the column sums to the foot. It was a four-colour segmented bar
         (red payouts, amber commissions, cobalt net) over a dot legend that
         already printed every figure: the same answer twice, once in colour.
         The right column is each line's share of what was collected. -->
    {#if revenueCollected > 0}
      <dl class="pl">
        <div class="pl-line">
          <dt>Revenue collected</dt>
          <dd class="pl-amt num">{plMoney(revenueCollected)}</dd>
          <dd class="pl-share num" aria-hidden="true"></dd>
        </div>
        <!-- A line only when money moved on it, like Expenses below: a
             one-person business read "− $0.00 · 0%" twice, for a crew and a
             sales team it doesn't have. -->
        {#if cleanerPayoutsCollected > 0}
          <div class="pl-line">
            <dt>{Worker} payouts</dt>
            <dd class="pl-amt num">− {plMoney(cleanerPayoutsCollected)}</dd>
            <dd class="pl-share num">{shareOfRevenue(cleanerPayoutsCollected)}</dd>
          </div>
        {/if}
        {#if salesCommissionsCollected > 0}
          <div class="pl-line">
            <dt>Sales commissions</dt>
            <dd class="pl-amt num">− {plMoney(salesCommissionsCollected)}</dd>
            <dd class="pl-share num">{shareOfRevenue(salesCommissionsCollected)}</dd>
          </div>
        {/if}
        {#if bonusesNet !== 0}
          <div class="pl-line">
            <dt>Crew bonuses {bonusesNet > 0 ? 'paid' : 'recovered'}</dt>
            <dd class="pl-amt num">{bonusesNet > 0 ? '− ' : '+ '}{plMoney(Math.abs(bonusesNet))}</dd>
            <dd class="pl-share num">{shareOfRevenue(bonusesNet)}</dd>
          </div>
        {/if}
        {#if expensesTotal > 0}
          <div class="pl-line">
            <dt>Expenses</dt>
            <dd class="pl-amt num">− {plMoney(expensesTotal)}</dd>
            <dd class="pl-share num">{shareOfRevenue(expensesTotal)}</dd>
          </div>
        {/if}
        <div class="pl-line pl-foot">
          <dt>Net kept</dt>
          <dd class="pl-amt num">{profitCollected < 0 ? '− ' + plMoney(-profitCollected) : plMoney(profitCollected)}</dd>
          <dd class="pl-share num">{profitCollected > 0 ? 'keeps ' + shareOfRevenue(profitCollected) : ''}</dd>
        </div>
      </dl>
    {:else}
      <!-- Empty state with a way out: almost always the period is just too
           narrow, so offer the widest window rather than ending the sentence. -->
      <p class="empty-line">
        No collected revenue in {periodPhrase}.
        {#if hasLifetimeRevenue && period !== 'life'}
          <button type="button" class="inline-cta" onclick={() => period = 'life'}>View lifetime</button>
        {:else if arPending > 0}
          <span class="empty-sub">{money(arPending)} is done but unpaid — chase it under Collect below.</span>
        {/if}
      </p>
    {/if}

    <!-- ───────── (3) Against the window before this one ─────────
         The comparison the hero chip asserts in one percentage, itemised.
         Four facts, hairline-ruled, no chart: what it was, what it is, and the
         swing in the unit that actually means something — dollars for money,
         points for a margin, jobs for a count. Absent on Lifetime, which has
         no window before it. -->
    {#if compareRows.length > 0}
      <div class="cmp">
        <div class="cmp-head">
          <span class="cmp-title">Against {priorLabel}</span>
          <!-- States the baseline's real shape. Equal windows say so; an
               unequal one (March-to-date against a 28-day February) says that
               too, rather than letting the reader assume a fair fight. -->
          <span class="cmp-sub">
            {#if priorRange && priorRange.days === periodDays}
              same {periodDays}-day window, immediately before
            {:else if priorRange}
              {priorRange.days} days immediately before · this window is {periodDays}
            {/if}
          </span>
        </div>
        <div class="cmp-grid">
          {#each compareRows as r (r.key)}
            <div class="cmp-cell">
              <span class="cmp-label">{r.label}</span>
              <span class="cmp-now num">{r.now}</span>
              <span class="cmp-move" class:up={r.diff > 0} class:down={r.diff < 0}>
                <span class="cmp-diff num">{diffText(r)}</span>
                {#if Number.isFinite(r.pct)}
                  <span class="cmp-pct num">{(r.pct > 0 ? '+' : '') + (Math.round(r.pct * 10) / 10)}%</span>
                {/if}
              </span>
              <span class="cmp-was num">was {r.was}</span>
            </div>
          {/each}
        </div>
      </div>
    {:else if priorEmpty && hasLifetimeRevenue && paidEver > paidJobs.length}
      <!-- Not before the first collected dollar: a new business has no
           earlier window to miss. -->
      <p class="cmp-none">Nothing was collected in {priorLabel}, so there is no earlier window to measure this one against.</p>
    {/if}

    <!-- ───────── (4) "If all AR clears" — one quiet line, not a box ───────── -->
    <!-- Only while money is still out: "$0 still to come in" was a line
         about nothing. -->
    {#if arPending > 0}
    <p class="if-clears">
      <span class="ic-ico" aria-hidden="true"><Icon name="trending-up" size={13} /></span>
      If every unpaid job gets paid
      <strong class="num mono">{money(profitIfArClears)}</strong>
      <span class="ic-sub">{money(arPending)} still to come in{cleanerPayoutsPipeline + salesCommissionsPipeline > 0 ? ', less ' + money(cleanerPayoutsPipeline + salesCommissionsPipeline) + (salesCommissionsPipeline > 0 ? ' in crew pay and commission' : ' in crew pay') : ''}</span>
    </p>
    {/if}
  </Panel>

  <!-- ───────── Money out · expenses ─────────
       Materials, fuel, dump fees: what the crew line can't account for. By
       category, then the latest spends, each removable with an Undo. The
       Log button opens the same sheet as the + menu and a job's "Add a cost". -->
  <Panel span={12}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Money out</span>
        <h2 class="phead-title">Expenses{expensesTotal > 0 ? ' · ' + moneyExact(expensesTotal) : ''}</h2>
      </div>
      <div class="xp-acts">
        {#if scopedExpenses.length > 0}
          <button type="button" class="xp-log" onclick={downloadExpenses} title="This period's expenses as a spreadsheet, for your accountant">
            <Icon name="invoices" size={13} /> CSV
          </button>
        {/if}
        <button type="button" class="xp-log" onclick={() => window.dispatchEvent(new CustomEvent('quickadd:expense'))}>
          <Icon name="plus" size={13} /> Log expense
        </button>
      </div>
    {/snippet}
    {#if scopedExpenses.length === 0}
      <p class="empty-line">
        Nothing logged in {periodPhrase}.
        <span class="empty-sub">Materials, fuel and dump fees logged here come off profit — log one from the + button in the truck, or as a cost on a job.</span>
      </p>
    {:else}
      <ul class="xp-cats">
        {#each expenseCats as c (c.key)}
          <li class="xp-cat-row">
            <span class="xp-cat-name">{c.label}</span>
            <span class="xp-cat-n num">{c.count} {c.count === 1 ? 'spend' : 'spends'}</span>
            <span class="xp-cat-amt num">{moneyExact(c.total)}</span>
          </li>
        {/each}
      </ul>
      <ul class="xp-list" aria-label="Latest expenses">
        {#each recentExpenses as e (e.id)}
          <li class="xp-item">
            <span class="xp-when num">{shortDate(e.date)}</span>
            <span class="xp-what">{e.note || categoryLabel(e.category)}{#if e.note}<span class="xp-what-cat">{' · ' + categoryLabel(e.category)}</span>{/if}</span>
            <span class="xp-amt num">{moneyExact(expenseAmount(e))}</span>
            <button type="button" class="xp-del" aria-label="Remove this expense"
              onclick={async () => {
                try {
                  const gone = await deleteExpense(e.id);
                  toast.info('Expense removed', { actionLabel: 'Undo', action: () => restoreExpense(gone) });
                } catch (err) { toast.error(actionFailed('remove that expense', err)); }
              }}><Icon name="close" size={12} /></button>
          </li>
        {/each}
      </ul>
      {#if scopedExpenses.length > recentExpenses.length}
        <p class="xp-more">{scopedExpenses.length - recentExpenses.length} earlier in {periodPhrase} — all included above.</p>
      {/if}
    {/if}
  </Panel>

  <!-- ───────── (4) Trend · 12-week revenue vs profit ─────────
       No chart — the numbers are the product. Two fact rows answer the
       trend question outright (this week / last week / 4-wk avg / best
       week, per series), and the ledger beneath prints all 12 weeks —
       revenue, profit, margin — newest first, each with a cobalt rail for
       magnitude. The eyebrow states the basis: cash, PAID jobs only. -->
  <!-- Analytics wait for the first collected dollar: a new business
       saw five sections each saying "No … in this period". A trend needs
       two weeks — one row is not a trend. -->
  {#if hasLifetimeRevenue && 12 - firstWeekIdx >= 2}
  <Panel span={12}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Trend · cash basis · paid jobs only</span>
        <h2 class="phead-title">Revenue vs profit · {12 - firstWeekIdx} week{12 - firstWeekIdx === 1 ? '' : 's'}</h2>
      </div>
      <span class="phead-meta">weekly · newest first</span>
    {/snippet}

    {#if !wk12Any}
      <p class="empty-line">
        No collected revenue in the trailing 12 weeks.
        {#if hasLifetimeRevenue && period !== 'life'}
          <span class="empty-sub">This panel buckets the selected period's paid jobs by week — widen the period to fill it.</span>
        {/if}
      </p>
    {:else}
      {#if weeksLive >= 2}
      <div class="wk-facts">
        <div class="wf-row">
          <span class="wf-series">Revenue</span>
          <span class="wf-cell"><span class="wf-num num">{money(revFacts.now)}</span><span class="wf-sub">this week</span></span>
          <span class="wf-cell"><span class="wf-num num">{money(revFacts.last)}</span><span class="wf-sub">last week</span></span>
          {#if weeksLive >= 3}<span class="wf-cell"><span class="wf-num num">{money(revFacts.avg4)}</span><span class="wf-sub">{weeksLive >= 4 ? '4-wk' : weeksLive + '-wk'} avg</span></span>{/if}
          <span class="wf-cell"><span class="wf-num num">{money(revFacts.best)}</span><span class="wf-sub">best · {revFacts.bestLabel.replace(/^(This|Last) week$/, (m) => m.toLowerCase())}</span></span>
        </div>
        <div class="wf-row">
          <span class="wf-series">Profit</span>
          <span class="wf-cell"><span class="wf-num num">{money(profFacts.now)}</span><span class="wf-sub">this week</span></span>
          <span class="wf-cell"><span class="wf-num num">{money(profFacts.last)}</span><span class="wf-sub">last week</span></span>
          {#if weeksLive >= 3}<span class="wf-cell"><span class="wf-num num">{money(profFacts.avg4)}</span><span class="wf-sub">{weeksLive >= 4 ? '4-wk' : weeksLive + '-wk'} avg</span></span>{/if}
          <span class="wf-cell"><span class="wf-num num">{money(profFacts.best)}</span><span class="wf-sub">best · {profFacts.bestLabel.replace(/^(This|Last) week$/, (m) => m.toLowerCase())}</span></span>
        </div>
      </div>
      {/if}

      <div class="ledger">
        <div class="lg-head" aria-hidden="true">
          <span class="lg-week">Week</span>
          <span class="lg-col-num">Revenue</span>
          <span class="lg-col-num">Profit</span>
          <span class="lg-col-num lg-col-margin">Margin</span>
        </div>
        {#each weekRows as w (w.i)}
          <div class="lg-row" class:now={w.i === 11}>
            <span class="lg-week">{#if w.i === 11}<span class="lg-dot" aria-hidden="true"></span>{/if}{w.label}</span>
            <span class="lg-rev num">{money(w.rev)}</span>
            <span class="lg-prof num">{money(w.prof)}</span>
            <span class="lg-margin num">{w.margin != null ? w.margin + '%' : '—'}</span>
          </div>
        {/each}
      </div>
    {/if}
  </Panel>
  {/if}

  <!-- ───────── (5) Pipeline + tax · open 4-stat row ─────────
       AR / HST / revenue / margin as hairline-separated Metrics — no cards.
       Net profit deliberately does NOT repeat here; the hero owns it. -->
  <Panel span={12}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Position</span>
        <h2 class="phead-title">Pipeline + tax</h2>
      </div>
      <span class="phead-meta">{periodPhrase}</span>
      {#if taxPeriod.count > 0}
        <button type="button" class="copy-pl" onclick={downloadInvoices} title="This period's invoices as a spreadsheet, for your accountant">
          <Icon name="invoices" size={14} /> Invoices CSV
        </button>
      {/if}
    {/snippet}

    <div class="stat-row">
      <div class="stat-cell">
        <Metric label="Waiting on clients" value={money(arPending)} sub={unpaidJobs.length ? unpaidJobs.length + ' finished ' + (unpaidJobs.length === 1 ? 'job' : 'jobs') + ' not paid yet' : 'nothing waiting'} tone={arPending > 0 ? 'negative' : 'neutral'} />
      </div>
      <div class="stat-cell">
        <Metric label={tax + ' to report'} value={money(taxPeriod.tax)}
          sub={taxPeriod.taxUnpaid > 0 ? `${money(taxPeriod.taxPaid)} collected · ${money(taxPeriod.taxUnpaid)} not paid yet` : 'on invoices dated in this period'} tone="cobalt" />
      </div>
      <!-- Revenue collected and Margin lived here too, as giant figures —
           the same two numbers the P&L at the top of the page already
           states. Position is what's coming, not what came. -->
    </div>

    <!-- The tax figure nobody puts aside for, because no screen ever shows it:
         HST already billed on invoices the client hasn't paid. Not remittable,
         deliberately outside the KPI above — but it is coming. -->
    {#if hstOnAr > 0}
      <p class="recurring-line">
        <span class="rl-dot rl-dot-amber" aria-hidden="true"></span>
        <strong class="num mono">{money(hstOnAr)}</strong>
        <span class="rl-sub">of that {tax} is on invoices clients haven't paid yet · CRA counts it when you invoice, so set it aside now</span>
      </p>
    {/if}

    {#if taxCredits > 0}
      <p class="recurring-line">
        <span class="rl-dot" aria-hidden="true"></span>
        <strong class="num mono">{money(taxCredits)}</strong>
        <span class="rl-sub">{tax} paid on expenses comes back as a credit · about {money(taxNet)} to send{taxNet < 0 ? ' — a refund' : ''}</span>
      </p>
    {/if}

    {#if recurringMonthly.count > 0}
      <p class="recurring-line">
        <span class="rl-dot" aria-hidden="true"></span>
        Standing plans
        <strong class="num mono">{money(recurringMonthly.monthly)}/mo</strong>
        <!-- A plan never books on its own, so nothing is "committed" or
             "locked in": it is what the plans are worth once booked. -->
        <span class="rl-sub">{recurringMonthly.count} plan{recurringMonthly.count === 1 ? '' : 's'}, if every visit is booked</span>
      </p>
    {/if}

    <!-- ───────── Integrity ─────────
         Three watchdogs in the footnote voice, each shown ONLY when it has
         something to say. "Refused writes 0 · the wipe guard has stopped
         nothing" on every owner's profit page was the app talking to its
         developers. -->
    {#if hstOff.count > 0}
    <p class="db-line" class:warn={hstOff.count > 0}>
      {#if hstOff.count > 0}<span class="db-dot" aria-hidden="true"></span>{/if}
      {tax} stamps
      <strong class="num mono">{hstOff.count.toLocaleString('en-CA')}</strong>
      <span class="db-sub">
        {#if hstOff.count === 0}
          · every invoice and quote agrees with its own rate
        {:else}
          · document{hstOff.count === 1 ? '' : 's'} whose stamped {tax} disagrees with its own rate, {money(Math.abs(hstOff.deltaTotal))} apart
        {/if}
      </span>
    </p>
    {/if}

    {#if guardTrips.count > 0}
    <p class="db-line" class:warn={guardTrips.count > 0}>
      {#if guardTrips.count > 0}<span class="db-dot" aria-hidden="true"></span>{/if}
      Refused writes
      <strong class="num mono">{guardTrips.count.toLocaleString('en-CA')}</strong>
      <span class="db-sub">
        {#if guardTrips.count === 0}
          · the wipe guard has stopped nothing on this device
        {:else}
          · the wipe guard stopped {guardTrips.count === 1 ? 'a write' : 'writes'} on this device{guardTrips.at ? ' · last ' + timeAgo(guardTrips.at) : ''}
        {/if}
      </span>
    </p>
    {/if}

    {#if retention.reclaimable.total}
    <p class="db-line">
      Campaign history
      <strong class="num mono">{Math.round(retention.totalBytes / 102.4) / 10} KB</strong>
      <span class="db-sub">
        · {retention.count} record{retention.count === 1 ? '' : 's'}{retention.reclaimable.total
          ? ' · ' + (Math.round(retention.reclaimable.total / 102.4) / 10) + ' KB could be let go of, from the campaign drill'
          : ' · nothing is prunable'}
      </span>
    </p>
    {/if}
  </Panel>

  <!-- ───────── Cleaner payouts ─────────
       Who took what slice of the cleaner-cost line. Each row clickable to
       that cleaner's drill. Ian (sales) + Sam (owner) as quiet lane rows. -->
  <!-- Only with a crew: a one-person business read "No technician-paid
       jobs" over its own work. -->
  {#if hasLifetimeRevenue && hasCrew}
  <Panel span={6}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Crew cost</span>
        <h2 class="phead-title">{Worker} payouts</h2>
      </div>
      <span class="phead-meta">{periodPhrase}</span>
    {/snippet}

    {#if payoutByCleaner.length === 0}
      <p class="empty-line">No {worker}-paid jobs in this period.</p>
    {:else}
      <ul class="bar-list">
        {#each payoutByCleaner as r (r.key)}
          <li>
            {#if r.unassigned}
              <!-- Real cost with no one to attribute it to. Not a drill target
                   (there is no cleaner to open) — it's a prompt to go fix the
                   jobs, so it reads as a static row with a plain instruction. -->
              <div class="bar-row has-mono bar-static">
                <span class="br-mono br-mono-ghost" aria-hidden="true">?</span>
                <span class="br-name">{r.label}</span>
                <span class="br-count">{r.count} job{r.count === 1 ? '' : 's'}</span>
                <span class="br-amt num">{money(r.cut)}</span>
                <span class="br-go" aria-hidden="true"></span>
              </div>
            {:else}
              <button class="bar-row has-mono" type="button" onclick={() => openCleaner(r.key)} aria-label="Open {r.label}’s pay">
                <span class="br-mono" style="background: {colorFor(r.label)}" aria-hidden="true">{initials(r.label)}</span>
                <span class="br-name">{r.label}</span>
                <span class="br-count">{r.count} job{r.count === 1 ? '' : 's'}</span>
                <span class="br-amt num">{money(r.cut)}</span>
                <span class="br-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
              </button>
            {/if}
          </li>
        {/each}
      </ul>
      {#if payoutByCleaner.some(r => r.unassigned)}
        <p class="note-line">
          Unassigned jobs are charged at the default {worker} rate so the cost
          line stays honest. Set a {worker} on those jobs to attribute the payout.
        </p>
      {/if}
    {/if}

    {#each salesLanes as lane (lane.key)}
      <button class="lane-row lane-amber" type="button" onclick={() => openSales(lane.key)} aria-label={`Open ${lane.name}'s sales commission drill`}>
        <span class="lane-ico" aria-hidden="true"><Icon name="trending-up" size={14} /></span>
        <span class="lane-body">
          <span class="lane-name">{lane.name} · sales commission</span>
          <span class="lane-meta">{lane.count} sold · {money(lane.earned)} earned</span>
        </span>
        <span class="lane-cta">Open drill <Icon name="chevron-right" size={13} /></span>
      </button>
    {/each}
    {#if samJobsThisPeriod.length > 0}
      <div class="lane-row lane-green lane-static">
        <span class="lane-ico" aria-hidden="true"><Icon name="check" size={14} /></span>
        <span class="lane-body">
          <span class="lane-name">{owner} · jobs you ran</span>
          <span class="lane-meta">{samJobsThisPeriod.length} job{samJobsThisPeriod.length === 1 ? '' : 's'} · {money(samRevenueThisPeriod)} revenue</span>
        </span>
        <span class="lane-cta">kept as owner profit</span>
      </div>
    {/if}
  </Panel>
  {/if}

  <!-- ───────── Top clients ─────────
       Top 8 by collected revenue. Each clickable to the ClientDrill. -->
  {#if hasLifetimeRevenue && topClients.length >= 2}
  <Panel span={6}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Concentration</span>
        <h2 class="phead-title">Top clients</h2>
      </div>
      <span class="phead-meta">by collected revenue</span>
    {/snippet}

    {#if topClients.length === 0}
      <p class="empty-line">No clients in this period.</p>
    {:else}
      <ul class="bar-list">
        {#each topClients as c, ci (c.id)}
          <li>
            <button class="bar-row has-mono has-rank" type="button" onclick={() => openClient(c.id)} aria-label="Open {c.name}">
              <span class="br-rank" aria-hidden="true">{ci + 1}</span>
              <span class="br-mono" style="background: {colorFor(c.name)}" aria-hidden="true">{initials(c.name)}</span>
              <span class="br-name">{c.name}</span>
              <span class="br-count">{c.count} job{c.count === 1 ? '' : 's'}</span>
              <span class="br-amt num">{money(c.revenue)}</span>
              <span class="br-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </Panel>
  {/if}

  <!-- ───────── Service mix ─────────
       Which service categories pull the revenue. Static bars (no drill). -->
  {#if hasLifetimeRevenue && serviceMix.length >= 2}
  <Panel span={6}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Revenue mix</span>
        <h2 class="phead-title">Service mix</h2>
      </div>
      <span class="phead-meta">share of collected · {paidJobs.length} job{paidJobs.length === 1 ? '' : 's'}</span>
    {/snippet}

    {#if serviceMix.length === 0}
      <p class="empty-line">No services in this period.</p>
    {:else}
      <ul class="bar-list">
        {#each serviceMix as s (s.label)}
          <li class="bar-row bar-static svc">
            <span class="br-name">{s.label}</span>
            <span class="br-count">{s.count} job{s.count === 1 ? '' : 's'}</span>
            <span class="br-keep num">{pctOf(s.margin) != null ? `keeps ${money(s.grossProfit)} · ${pctOf(s.margin)}%` : `keeps ${money(s.grossProfit)}`}</span>
            <span class="br-amt num">{money(s.revenue)}</span>
          </li>
        {/each}
      </ul>
      <p class="note-line">
        "Keeps" is what's left of each service after crew pay{salesCommissionsCollected > 0 ? ' and sales commission' : ''},
        before the expenses above.
      </p>
    {/if}
  </Panel>
  {/if}

  <!-- ───────── Profit per hour on site ─────────
       Which crew member's jobs earn the business the most per hour of
       arrive→done time. jobcost.js over the same paid set as the P&L; rows
       without Day Sheet stamps say so instead of pretending. -->
  {#if hasLifetimeRevenue}
  <Panel span={6}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Earning power</span>
        <h2 class="phead-title">Profit per hour on site</h2>
      </div>
      <span class="phead-meta">{periodPhrase} · collected</span>
    {/snippet}

    {#if crewHourly.length === 0}
      <p class="empty-line">No collected jobs in this period.</p>
    {:else}
      <ul class="ph-list">
        {#each crewHourly as r (r.key)}
          <li>
            {#if r.key === '_unassigned'}
              <div class="ph-row ph-static">
                <span class="br-mono br-mono-ghost" aria-hidden="true">?</span>
                <span class="ph-body">
                  <span class="ph-name">{r.label}</span>
                  <span class="ph-meta">{crewCoverage(r)}</span>
                </span>
                <span class="ph-rate num">{r.profitPerHour != null ? money(r.profitPerHour) + '/hr' : '—'}</span>
                <span class="ph-amt num">{money(r.grossProfit)}</span>
              </div>
            {:else}
              <button class="ph-row" type="button" onclick={() => openCleaner(r.key)} aria-label="Open {r.label}’s pay">
                <span class="br-mono" style="background: {colorFor(r.label)}" aria-hidden="true">{initials(r.label)}</span>
                <span class="ph-body">
                  <span class="ph-name">{r.label}</span>
                  <span class="ph-meta">{crewCoverage(r)}</span>
                </span>
                <span class="ph-rate num">{r.profitPerHour != null ? money(r.profitPerHour) + '/hr' : '—'}</span>
                <span class="ph-amt num">{money(r.grossProfit)}</span>
                <span class="br-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
              </button>
            {/if}
          </li>
        {/each}
      </ul>
      {#if !crewTimedAny}
        <p class="note-line">
          Tap “I’m here” and “Done” on the day sheet and this shows what an
          hour on site earns, job by job.
        </p>
      {:else}
        <p class="note-line">
          Gross profit (revenue − crew pay − commission) ÷ hours on jobs
          carrying both an arrive and a done stamp. Untimed jobs count in the
          profit column, never in the rate.
        </p>
      {/if}
    {/if}
  </Panel>
  {/if}

  <!-- ───────── Open AR ─────────
       What Sam should chase. Oldest invoices first. Each opens the invoice. -->
  {#if topAR.length > 0}
    <Panel span={6}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">Collect</span>
          <h2 class="phead-title">Unpaid invoices · {topAR.length === openInvoices.length ? 'all' : `${topAR.length} oldest of ${openInvoices.length}`}</h2>
        </div>
        <span class="phead-meta">{money(openArTotal)} outstanding · all dates</span>
      {/snippet}

      {#if arOver30.n > 0}
        <p class="ar-aging">
          <span class="aging-dot" aria-hidden="true"></span>
          <strong class="num mono">{money(arOver30.amt)}</strong>
          past 30 days
          <span class="aging-sub">{arOver30.n} of {openInvoices.length} invoice{openInvoices.length === 1 ? '' : 's'} · chase these first</span>
        </p>
      {/if}

      <ul class="ar-list">
        {#each topAR as inv (inv.id)}
          <li>
            <button class="ar-row" type="button" onclick={() => openInvoice(inv.id)} aria-label="Open invoice {inv.num ?? inv.id} for {inv._client}">
              <span class="ar-rail" data-tone={inv._age > 14 ? 'late' : null} aria-hidden="true"></span>
              <span class="ar-num mono">#{inv.num ?? inv.id ?? '—'}</span>
              <span class="ar-date num">{shortDate(inv.date)}</span>
              <span class="ar-client">{inv._client}</span>
              <span class="ar-age" class:late={inv._age > 14}>{inv._age === 0 ? 'today' : inv._age === 1 ? '1 day' : inv._age + ' days'}</span>
              <span class="ar-amt num">{moneyExact(inv._amt)}</span>
              <span class="ar-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
            </button>
          </li>
        {/each}
      </ul>
    </Panel>
  {/if}

</div>

<style>
  /* ───────── Section headers (shared) ─────────
     Panel's neutral mode draws the hairline rule under each header; we only
     style the type inside. Sentence case, 600 max — no uppercase chrome. */
  .phead { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
  /* Expenses */
  .xp-acts { display: flex; gap: 8px; align-items: center; }
  .xp-log {
    appearance: none; display: inline-flex; align-items: center; gap: 6px;
    min-height: 36px; padding: 0 var(--s-3); border-radius: var(--r-md);
    background: transparent; border: 1px solid var(--line-2); color: var(--ink-1);
    font: inherit; font-size: var(--t-sm); font-weight: 600; cursor: pointer;
  }
  .xp-cats, .xp-list { list-style: none; margin: 0; padding: 0; }
  .xp-cat-row, .xp-item {
    display: grid; align-items: center; gap: var(--s-3);
    padding: 10px 0; border-bottom: 1px solid var(--line);
  }
  .xp-cat-row { grid-template-columns: minmax(0, 1fr) auto auto; }
  .xp-cat-name { font-weight: 600; color: var(--ink-1); }
  .xp-cat-n { font-size: var(--t-xs); color: var(--ink-3); }
  .xp-cat-amt, .xp-amt { font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .xp-list { margin-top: var(--s-4); }
  .xp-item { grid-template-columns: 56px minmax(0, 1fr) auto 32px; font-size: var(--t-sm); }
  .xp-when { color: var(--ink-3); font-size: var(--t-xs); font-weight: 600; }
  .xp-what { color: var(--ink-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .xp-what-cat { color: var(--ink-3); }
  .xp-del {
    appearance: none; display: inline-flex; align-items: center; justify-content: center;
    width: 32px; height: 32px; border-radius: var(--r-sm); background: none; border: 0;
    color: var(--ink-3); cursor: pointer;
  }
  .xp-del:hover { color: var(--ink-0); background: var(--fill-hover); }
  .xp-more { margin: var(--s-3) 0 0; font-size: var(--t-xs); color: var(--ink-3); }
  @media (hover: none), (any-pointer: coarse) { .xp-del { width: 44px; height: 44px; } .xp-item { grid-template-columns: 52px minmax(0, 1fr) auto 44px; } .xp-log { min-height: 44px; } }
  .page-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -.008em;
    line-height: 1;
    color: var(--ink-0);
  }
  .phead-title {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -.008em;
    color: var(--ink-0);
    line-height: 1;
  }
  .phead-meta {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
    align-self: flex-start;
  }

  /* ───────── Page chrome controls — period switcher + the export ───────── */
  .head-tools {
    display: inline-flex;
    align-items: center;
    gap: var(--s-3);
    flex-wrap: wrap;
    flex-shrink: 0;
    min-width: 0;
  }
  /* Secondary by construction: hairline box, ink label, no fill. The page's
     emphasis belongs to the number, not to its export. */
  .copy-pl {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 36px;
    padding: 0 13px;
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .copy-pl:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); border-color: var(--line-2); }
  .copy-pl:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .period {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    flex-shrink: 0;
  }
  .pp {
    appearance: none;
    position: relative;
    background: transparent;
    border: none;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    padding: 7px 13px;
    border-radius: var(--r-lg);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  /* Extend the tap target to ~44px without inflating the visual control
     (vertical only — horizontal neighbors sit 2px apart). */
  .pp::after { content: ''; position: absolute; inset: -8px 0; }
  .pp:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  .pp.active {
    color: var(--ink-0);
    background: var(--bg-3);
    box-shadow: 0 1px 0 var(--edge) inset;
  }

  /* ───────── Hero · the page's one huge number ───────── */
  .hero { display: flex; flex-direction: column; gap: var(--s-2); min-width: 0; padding: var(--s-3) 0 var(--s-1); }
  .hero-label { font-size: var(--t-label); font-weight: 600; letter-spacing: 0.01em; color: var(--ink-3); line-height: 1; }
  .hero-row { display: flex; align-items: baseline; gap: var(--s-3); flex-wrap: wrap; margin-top: var(--s-1); }
  .hero-num {
    font-family: var(--font-display);
    font-size: var(--t-hero);
    font-weight: 600;
    letter-spacing: -.008em;
    line-height: 0.95;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
    white-space: nowrap;
  }
  .hero-delta {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    line-height: 1.1;
    /* Words and a dot, not a tinted pill beside the page's one ink number. */
    gap: 6px;
    padding: 3px 0;
    font-variant-numeric: tabular-nums;
    color: var(--ink-2);
    background: none;
    border: none;
  }
  .hero-delta::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4); flex: none; }
  .hero-delta.up::before   { background: var(--positive); }
  .hero-delta.down::before { background: var(--negative); }
  .hero-vs { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .hero-sub {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
  }
  .hero-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--positive); flex: none; }
  .hero-dot.neg { background: var(--negative); }

  /* ───────── The P&L as a statement ─────────
     Hairline lines, the foot under a full rule; amount and share are fixed
     right-aligned columns so the minus signs and percentages stack. */
  .pl { margin: 0; display: flex; flex-direction: column; max-width: 560px; }
  .pl-line {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto 72px;
    align-items: baseline;
    gap: var(--s-4);
    padding: 9px 0;
    border-top: 1px solid var(--line);
  }
  .pl-line:first-child { border-top: none; padding-top: 0; }
  .pl-line dt { font-size: var(--t-sm); font-weight: 500; color: var(--ink-2); min-width: 0; }
  .pl-line dd { margin: 0; }
  .pl-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .pl-share { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); text-align: right; white-space: nowrap; }
  .pl-foot { border-top: 1px solid var(--line-2); padding-top: 11px; }
  .pl-foot dt { color: var(--ink-0); font-weight: 600; }
  .pl-foot .pl-amt { font-family: var(--font-display); font-size: var(--t-md); letter-spacing: -.008em; color: var(--ink-0); }


  /* ───────── Period-over-period comparison ─────────
     Four hairline-ruled facts, ink-first. The swing is the row's point, so it
     sits directly under the current figure at the same optical weight as the
     label; the prior value trails as the quietest thing in the cell. Tone is
     text-only (positive/negative ink) — no chips, no fills, no bars. */
  .cmp-none {
    margin: 0;
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.5;
    color: var(--ink-3);
  }
  .cmp {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
  }
  .cmp-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; min-width: 0; }
  .cmp-title { font-size: var(--t-label); font-weight: 600; letter-spacing: 0.01em; color: var(--ink-2); }
  .cmp-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .cmp-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--s-4) var(--s-5);
  }
  .cmp-cell {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    border-left: 1px solid var(--line);
    padding-left: var(--s-4);
  }
  .cmp-cell:first-child { border-left: none; padding-left: 0; }
  .cmp-label {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cmp-now {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -.008em;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .cmp-move {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    min-width: 0;
  }
  /* The swing in ink with a dot for its direction — a green or red figure is
     the one colouring the grammar keeps off numbers. */
  .cmp-move { color: var(--ink-2); }
  .cmp-move::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4); flex: none; align-self: center; }
  .cmp-move.up::before   { background: var(--positive); }
  .cmp-move.down::before { background: var(--negative); }
  .cmp-pct { font-size: var(--t-xs); font-weight: 600; opacity: 0.78; }
  .cmp-was {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-4);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  /* ───────── "If all AR clears" — a quiet hairline-topped line ───────── */
  .if-clears {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
  }
  .ic-ico { color: var(--ink-3); display: inline-flex; align-self: center; }
  .if-clears strong {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -.008em;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
  }
  .ic-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ───────── Trend · 12-week facts + ledger ─────────
     The sparklines' replacement. Two hairline fact rows (per-series
     comparatives), then a per-week ledger. Ink-first numbers; the only
     color is the cobalt magnitude rail — same bar-track vocabulary as the
     cleaner/client lists, scaled to the best revenue week. */
  .wk-facts { display: flex; flex-direction: column; }
  .wf-row {
    display: grid;
    grid-template-columns: 84px repeat(4, minmax(0, 1fr));
    gap: var(--s-4);
    align-items: baseline;
    padding: var(--s-2) 0 var(--s-3);
  }
  .wf-row + .wf-row { border-top: 1px solid var(--line); padding-top: var(--s-3); }
  .wf-series { font-size: var(--t-label); font-weight: 600; letter-spacing: 0.01em; color: var(--ink-2); }
  .wf-cell { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .wf-num {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -.008em;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .wf-sub {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ledger { display: flex; flex-direction: column; margin-top: var(--s-4); }
  .lg-head, .lg-row {
    display: grid;
    grid-template-columns: minmax(92px, 1fr) auto auto 64px;
    gap: var(--s-4);
    align-items: center;
  }
  .lg-head { padding: 0 0 7px; border-bottom: 1px solid var(--line-2); }
  .lg-head span {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .lg-col-num { text-align: right; min-width: 84px; }
  .lg-col-margin { min-width: 0; }
  .lg-row { padding: 7px 0; }
  .lg-row + .lg-row { border-top: 1px solid var(--line); }
  .lg-week {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lg-row.now .lg-week { color: var(--ink-0); }
  .lg-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--cwc-cobalt-2); flex: none; }
  /* (The per-week cobalt magnitude rail is gone — a bar chart of the revenue
     figure printed in the next column. The weeks are ranked by the numbers.) */
  .lg-rev, .lg-prof {
    font-size: var(--t-sm);
    font-weight: 600;
    text-align: right;
    min-width: 84px;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .lg-rev  { color: var(--ink-0); }
  .lg-prof { color: var(--ink-1); }
  .lg-margin {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-align: right;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  /* ───────── Pipeline + tax · open 4-stat row ─────────
     Hairline-separated Metric cells — the StatStrip idea without the card. */
  .stat-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--s-5);
  }
  .stat-cell { min-width: 0; border-left: 1px solid var(--line); padding-left: var(--s-5); }
  .stat-cell:first-child { border-left: none; padding-left: 0; }
  .recurring-line {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
  }
  .rl-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--cwc-cobalt-2); align-self: center; flex: none; }
  /* Amber = money that is coming but is not yours. Tone as a dot only. */
  .rl-dot-amber { background: var(--amber); }
  /* Two footnote lines in a row read as one block, not two announcements. */
  .recurring-line + .recurring-line { border-top: none; padding-top: var(--s-2); }
  .recurring-line strong { font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .rl-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ───────── Storage instrument ─────────
     The smallest type on the page, on purpose. No fill, no border, no chip —
     tone exists only as a dot, and only once the number means something. */
  .db-line {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 7px;
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    min-width: 0;
  }
  /* When it trails the recurring line it's a continuation of that footnote
     block, not a new one — drop the second hairline. Same for the integrity
     rows that follow it: four announcements in a row is three too many. */
  .recurring-line + .db-line,
  .db-line + .db-line { border-top: none; padding-top: var(--s-2); }
  .db-line strong {
    font-weight: 600;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .db-line.warn strong, .db-line.crit strong { color: var(--ink-0); }
  .db-dot { width: 6px; height: 6px; border-radius: 50%; align-self: center; flex: none; }
  .db-line.warn .db-dot { background: var(--amber); }
  .db-line.crit .db-dot { background: var(--negative); }
  .db-sub { min-width: 0; }
  .db-line.crit .db-sub { color: var(--negative); }

  /* ───────── Generic horizontal bar list ─────────
     Used across cleaner / client / service rows. Column layouts via modifiers:
       base       → service mix  (dot · name · bar · count · amt)
       .has-mono  → cleaner      (mono · name · bar · count · amt · go)
       .has-rank  → top clients  (rank · mono · name · bar · count · amt · go)
     Unboxed rows — a single hairline between rows; hover wash + translateX
     is the only row chrome. Bar hues tie back to the P&L bar: costs muted
     red, revenue cobalt. (The 72px inline-spark column is gone — an axis-less
     squiggle is decoration; its room went to the bar track, which is the
     row's honest magnitude readout.) */
  .bar-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .bar-list li + li { border-top: 1px solid var(--line); }
  .bar-row {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
    display: grid;
    grid-template-columns: minmax(90px, 1fr) auto auto;
    gap: var(--s-3);
    align-items: center;
    padding: 10px 6px;
    border-radius: var(--r-sm);
    font: inherit;
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  .bar-row.has-mono {
    grid-template-columns: 28px minmax(90px, 1fr) auto auto 16px;
  }
  /* Service rows carry one extra column: the gross-profit "keeps" readout. */
  .bar-row.svc {
    grid-template-columns: minmax(90px, 1fr) auto auto auto;
  }
  .bar-row.has-mono.has-rank {
    grid-template-columns: 18px 28px minmax(84px, 1fr) auto auto 16px;
  }
  .bar-row.bar-static { cursor: default; }
  /* No hover slide: a tabular column that shifts under the cursor stops
     being a column (same rule every other money list follows). */
  @media (hover: hover) {
    .bar-row:hover:not(.bar-static) { background: var(--fill-hover); }
    .bar-row:hover:not(.bar-static) .br-go { color: var(--ink-1); }
  }
  .bar-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  .br-rank {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  /* Flat single-hue monogram — no inset highlight, no drop shadow. */
  .br-mono {
    width: 28px;
    height: 28px;
    border-radius: var(--r-lg);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--t-xs);
    font-weight: 600;
    color: #fff;
    letter-spacing: 0.02em;
    flex-shrink: 0;
  }
  /* No text-transform: a service is spelled the way the price book spells it
     ("Mow · standard lot" read "Mow · Standard Lot"). */
  .br-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* (.br-bar / .br-fill — the red cost and cobalt revenue bars — are gone:
     each drew a row's amount, printed in its own column, a second time as a
     width against the biggest row. Order ranks the list.) */
  .br-count { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
  /* The service row's decision number — margin kept, one step brighter than
     the meta text because it is the row's point. */
  .br-keep {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .br-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    text-align: right;
    min-width: 84px;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .br-go { color: var(--ink-3); display: inline-flex; align-items: center; transition: color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out); }

  /* ───────── Lane rows (Ian / Sam) ─────────
     The two special payees below the cleaner list — unboxed hairline rows
     in the same vocabulary as the list above. Tone lives in the icon + the
     short cta text only: amber = commission cost, green = kept as profit. */
  .lane-row {
    appearance: none;
    width: 100%;
    display: grid;
    grid-template-columns: 28px 1fr auto;
    gap: var(--s-3);
    align-items: center;
    padding: 12px 6px;
    background: transparent;
    border: none;
    border-top: 1px solid var(--line);
    border-radius: var(--r-sm);
    color: inherit;
    font: inherit;
    text-align: left;
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  .lane-static { cursor: default; }
  .lane-row:not(.lane-static) { cursor: pointer; }
  @media (hover: hover) { .lane-row:not(.lane-static):hover { background: var(--fill-hover); } }
  .lane-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .lane-ico {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    flex-shrink: 0;
  }
  .lane-amber .lane-ico, .lane-green .lane-ico { color: var(--ink-3); }
  .lane-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .lane-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .lane-meta { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; font-variant-numeric: tabular-nums; }
  .lane-cta {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    white-space: nowrap;
  }
  .lane-amber .lane-cta { color: var(--ink-2); }
  .lane-green .lane-cta { color: var(--positive); }

  /* ───────── Profit-per-hour rows ─────────
     Same unboxed hairline vocabulary as the bar lists: monogram, two-line
     body (name + measurement coverage), the $/hr readout as the row's
     headline number, gross profit as the quiet total. */
  .ph-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .ph-list li + li { border-top: 1px solid var(--line); }
  .ph-row {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr) auto auto 16px;
    gap: var(--s-3);
    align-items: center;
    padding: 10px 6px;
    min-height: 48px;
    border-radius: var(--r-sm);
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  .ph-row.ph-static { cursor: default; grid-template-columns: 28px minmax(0, 1fr) auto auto; }
  .ph-row:not(.ph-static):hover { background: rgba(15, 23, 42, 0.048); transform: translateX(2px); }
  .ph-row:not(.ph-static):hover .br-go { color: var(--ink-1); transform: translateX(2px); }
  .ph-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .ph-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .ph-name { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); text-transform: capitalize; }
  .ph-meta {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ph-rate {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .ph-amt {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-align: right;
    min-width: 64px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  /* ───────── Open AR list ─────────
     Unboxed rows, hairline-separated — hover wash + translateX only. */
  .ar-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .ar-list li + li { border-top: 1px solid var(--line); }
  .ar-row {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
    display: grid;
    grid-template-columns: 6px 70px 90px 1fr auto auto 16px;
    gap: var(--s-3);
    align-items: center;
    padding: 10px 6px;
    border-radius: var(--r-sm);
    font: inherit;
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ar-row:hover { background: var(--fill-hover); }
    .ar-row:hover .ar-go { color: var(--ink-1); }
  }
  .ar-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  /* A dot for money past terms, and nothing for money inside them. It was a
     3px rail in a green → amber → red heat ramp: a rail, and rank in colour. */
  .ar-rail { width: 6px; height: 6px; border-radius: 50%; background: transparent; justify-self: center; }
  .ar-rail[data-tone="late"] { background: var(--negative); }
  .ar-num { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; font-variant-numeric: tabular-nums; }
  .ar-date { font-size: var(--t-xs); color: var(--ink-2); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ar-client { font-size: var(--t-sm); color: var(--ink-1); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* Age readout — semantic text only; the row's tone rail already carries
     the color block (tone as dots/rails, not tinted chips). */
  .ar-age {
    font-size: var(--t-xs);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .ar-age { color: var(--ink-3); }
  .ar-age.late { color: var(--ink-0); }
  .ar-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    text-align: right;
    min-width: 84px;
    font-variant-numeric: tabular-nums;
  }
  .ar-go { color: var(--ink-3); display: inline-flex; align-items: center; transition: color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out); }

  .empty-line { color: var(--ink-3); font-size: var(--t-sm); display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; margin: 0; }
  .empty-sub { color: var(--ink-3); font-size: var(--t-xs); }
  /* Inline next-action inside an empty state — a text control, not a chip. */
  .inline-cta {
    appearance: none;
    position: relative;
    background: transparent;
    border: none;
    padding: 0;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    cursor: pointer;
    border-bottom: 1px solid var(--line-2);
  }
  .inline-cta::after { content: ''; position: absolute; inset: -14px -8px; }
  .inline-cta:hover { color: var(--ink-0); border-bottom-color: var(--cwc-cobalt-2); }
  .inline-cta:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }

  /* Footnote under a bar list — explains a row without becoming a banner. */
  .note-line {
    margin: 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.5;
  }

  /* Placeholder monogram for the unattributed payout row. */
  .br-mono-ghost {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--line-2);
    color: var(--ink-3);
  }

  /* AR aging line — one number Sam acts on, above the row list. */
  .ar-aging {
    margin: 0 0 var(--s-2);
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
  }
  .ar-aging strong { font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .aging-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--negative); align-self: center; flex: none; }
  .aging-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ───────── Responsive ─────────
     The .bento grid collapses to one column < 900px (app.css). Here we
     re-flow the hero's internal pieces and the dense bar/AR rows. */
  @media (max-width: 900px) {
    .stat-row { grid-template-columns: 1fr 1fr; gap: var(--s-5) var(--s-4); }
    .stat-cell { border-left: none; padding-left: 0; }
    /* Comparison: 2×2. The cells keep their dividing hairline only where a
       divider still separates two cells on the same visual row. */
    .cmp-grid { grid-template-columns: 1fr 1fr; }
    .cmp-cell:nth-child(odd) { border-left: none; padding-left: 0; }
  }
  @media (max-width: 720px) {
    .hero-num { font-size: var(--t-3xl); }
    .page-title { font-size: var(--t-lg); }
    /* The switcher + export can't share the header row at phone widths — the
       tools wrap to their own full-width row; the 5-option switcher takes the
       space and scrolls as a fallback, the export sits beside it. */
    .head-tools { flex-basis: 100%; }
    .period { flex: 1 1 auto; overflow-x: auto; }
    .copy-pl { min-height: 44px; }
    /* Facts: series label takes its own line; the four numbers pair up 2×2. */
    .wf-row { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-3) var(--s-4); }
    .wf-series { grid-column: 1 / -1; }
    /* Ledger: drop the magnitude rail; week + the three numbers stay. */
    .lg-head, .lg-row { grid-template-columns: minmax(72px, 1fr) auto auto auto; }
    .lg-rev, .lg-prof, .lg-col-num { min-width: 64px; }
    /* Collapse bar rows: keep monogram/rank + name + count + amount, drop the
       bar track so the row stays legible on narrow screens. */
    .bar-row { grid-template-columns: minmax(80px, 1fr) auto auto; }
    .bar-row.has-mono { grid-template-columns: 28px minmax(80px, 1fr) auto auto; }
    .bar-row.has-mono.has-rank { grid-template-columns: 18px 28px minmax(72px, 1fr) auto auto; }
    .br-go { display: none; }
    /* Service rows keep the "keeps" margin readout on phones — it is the
       decision number — and drop the job count instead. */
    .bar-row.svc { grid-template-columns: minmax(80px, 1fr) auto auto; }
    .bar-row.svc .br-count { display: none; }
    /* Per-hour rows: chevron column collapses with .br-go hidden above. */
    .ph-row { grid-template-columns: 28px minmax(0, 1fr) auto auto; }
    /* AR rows: rail + client + age + amount; drop num/date/chevron */
    .ar-row { grid-template-columns: 6px 1fr auto auto; }
    .ar-num, .ar-date, .ar-go { display: none; }
    .ic-sub, .rl-sub, .aging-sub { flex-basis: 100%; }
  }
  @media (max-width: 480px) {
    .hero-num { font-size: var(--t-2xl); }
    /* One figure per line rather than two crushed into 150px tracks. */
    .stat-row { grid-template-columns: minmax(0, 1fr); }
    .cmp-grid { grid-template-columns: minmax(0, 1fr); gap: var(--s-3); }
    .cmp-cell,
    .cmp-cell:nth-child(odd) {
      border-left: none;
      padding-left: 0;
      padding-top: var(--s-3);
      border-top: 1px solid var(--line);
    }
    .cmp-cell:first-child { padding-top: 0; border-top: none; }
  }
</style>
