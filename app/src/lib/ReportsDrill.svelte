<script>
  import { hstRate } from './settings.svelte.js';
  import { taxLabel } from './business.js';
  import { store } from './store.svelte.js';
  import { openClient, openCleaner } from './drills.svelte.js';
  import { toast } from './toast.svelte.js';
  import { money, todayISO, toDateString, dateRange } from './format.js';
  import { workerNoun } from './trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker  = $derived(workerNoun({ cap: true }));
  // The business's own tax, not a hard-coded "HST 13%" (a GST province is 5%).
  const taxWords = $derived(`${taxLabel() || 'Tax'} ${Math.round((Number(hstRate()) || 0) * 10000) / 100}%`);
  const worker  = $derived(workerNoun());
  import { jobCut, salesCut, ownerRevenue, isJobDone, isJobPaid, isInvoicePaid, normCleaner, extraCleanerOf, extraSignedAmount, documentHstRate, isOwner } from './pay.js';
  import { economicsTotals, rollupByService, rollupByClient, rollupByCrew } from './jobcost.js';
  import Modal, { isSheetViewport, watchSheetViewport } from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import DrillShell from './DrillShell.svelte';

  let { open = $bindable(false) } = $props();

  let period = $state('month'); // month | quarter | year | ytd | all
  let tab = $state('overview');

  function close() { open = false; }

  // Date helpers
  const today = todayISO();
  const todayDate = $derived(new Date(today + 'T12:00:00'));

  const range = $derived.by(() => {
    const t = todayDate;
    let start, label;
    if (period === 'month') {
      start = new Date(t.getFullYear(), t.getMonth(), 1);
      label = t.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
    } else if (period === 'quarter') {
      const qStart = Math.floor(t.getMonth() / 3) * 3;
      start = new Date(t.getFullYear(), qStart, 1);
      label = 'Q' + (Math.floor(t.getMonth() / 3) + 1) + ' ' + t.getFullYear();
    } else if (period === 'year') {
      const lastYear = t.getFullYear() - 1;
      start = new Date(lastYear, 0, 1);
      const end = new Date(lastYear, 11, 31);
      label = String(lastYear);
      return { start: iso(start), end: iso(end), label };
    } else if (period === 'ytd') {
      start = new Date(t.getFullYear(), 0, 1);
      label = t.getFullYear() + ' YTD';
    } else {
      start = new Date(2000, 0, 1);
      label = 'All time';
    }
    return { start: iso(start), end: today, label };
  });

  function iso(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // O(1) client lookups — was a store.clients.find() per row in three
  // separate derivations plus both CSV exporters.
  const clientById = $derived(new Map(store.clients.map(c => [c.id, c])));

  // ─── ONE window derivation ─────────────────────────────────────────────
  // Every scalar this drill reports for a date window comes out of this
  // function, and it is called twice: once for the period on screen and once
  // for the period it is compared against. That is the whole point — a
  // comparison whose two sides are computed by two different pieces of code
  // is a comparison that can quietly stop being one.
  //
  // Every revenue figure runs through pay.js ownerRevenue(j), NOT raw
  // j.total: a contractor sub-job's total is the contractor's list price and
  // only Sam's take (Dazzle 60%) is his revenue. computeOwnerStats has always
  // done this, so summing gross here made "Owner net" on this drill disagree
  // with the Owner drill and the Profit page over the identical dates.
  //
  // Cash basis on the P&L terms (paid jobs only, matching the /admin Profit
  // page), completed basis on the delivery terms — each labelled where shown.
  function windowMetrics(from, to) {
    const jobs = store.jobs.filter(j => j.date && j.date >= from && j.date <= to);
    const done = jobs.filter(isJobDone);
    const paid = done.filter(isJobPaid);
    const booked    = jobs.reduce((s, j) => s + ownerRevenue(j), 0);
    const completed = done.reduce((s, j) => s + ownerRevenue(j), 0);
    const collected = paid.reduce((s, j) => s + ownerRevenue(j), 0);
    // Cleaner pay excludes Sam's own jobs (owner-self payouts aren't an
    // expense). PAID basis matches Admin so numbers tie out app-wide.
    const crew  = paid.filter(j => !isOwner(j.cleaner)).reduce((s, j) => s + jobCut(j), 0);
    const sales = paid.reduce((s, j) => s + salesCut(j), 0);
    // Bonuses + deductions logged within the window (signed). Skip Sam-self.
    const bonuses = (store.cleanerExtras || [])
      .filter(e => !isOwner(extraCleanerOf(e)))
      .filter(e => e.date && e.date >= from && e.date <= to)
      .reduce((s, e) => s + extraSignedAmount(e), 0);
    // OWNER NET = collected − cleaner pay − sales commission − bonuses.
    const net = Math.round((collected - crew - sales - bonuses) * 100) / 100;
    return {
      jobs, done, paid,
      booked, completed, collected, crew, sales, bonuses, net,
      outstanding: Math.round((completed - collected) * 100) / 100,
      margin: collected > 0 ? Math.round((net / collected) * 100) : null
    };
  }

  const cur = $derived(windowMetrics(range.start, range.end));

  // The names the rest of the file (and every basis note) already speaks in.
  const jobsInRange      = $derived(cur.jobs);
  const doneJobs         = $derived(cur.done);
  const paidJobsInRange  = $derived(cur.paid);
  const totalBooked      = $derived(cur.booked);
  const totalCompleted   = $derived(cur.completed);
  const totalPaid        = $derived(cur.collected);
  const totalOutstanding = $derived(cur.outstanding);
  const cleanerPayTotal  = $derived(cur.crew);
  const salesCommTotal   = $derived(cur.sales);
  const bonusesNetPeriod = $derived(cur.bonuses);
  const ownerCutTotal    = $derived(cur.net);

  // ─── The period before this one ────────────────────────────────────────
  // An EQUAL-LENGTH window ending the day before this one opens. That is the
  // only honest baseline for a period that is still running: two days of
  // August against the whole of July is not a comparison, it is a headline.
  // "All time" has nothing before it, so it reports no baseline instead of
  // inventing one.
  const prevRange = $derived.by(() => {
    if (period === 'all') return null;
    const s = new Date(range.start + 'T12:00:00');
    const e = new Date(range.end + 'T12:00:00');
    const days = Math.max(1, Math.round((e - s) / 86_400_000) + 1);
    const pe = new Date(s); pe.setDate(pe.getDate() - 1);
    const ps = new Date(pe); ps.setDate(ps.getDate() - (days - 1));
    return { start: iso(ps), end: iso(pe), days };
  });
  const prev = $derived(prevRange ? windowMetrics(prevRange.start, prevRange.end) : null);
  // A percentage against a zero base is a division by nothing dressed up as
  // growth. null renders as "no baseline".
  const pctChange = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);
  const compare = $derived.by(() => {
    if (!prev) return null;
    const hasBase = prev.collected > 0 || prev.done.length > 0;
    return {
      hasBase,
      collectedDelta: Math.round((cur.collected - prev.collected) * 100) / 100,
      collectedPct:   pctChange(cur.collected, prev.collected),
      netDelta:       Math.round((cur.net - prev.net) * 100) / 100,
      netPct:         pctChange(cur.net, prev.net),
      doneDelta:      cur.done.length - prev.done.length,
      costNow:        Math.round((cur.crew + cur.sales + cur.bonuses) * 100) / 100,
      costPrev:       Math.round((prev.crew + prev.sales + prev.bonuses) * 100) / 100
    };
  });
  const trendTone = (d) => (d > 0 ? 'green' : d < 0 ? 'red' : 'neutral');
  const signed = (n) => (n >= 0 ? '+' : '−') + money(Math.abs(n));

  // By service
  const byService = $derived.by(() => {
    const m = new Map();
    for (const j of doneJobs) {
      const svc = j.service || 'Other';
      if (!m.has(svc)) m.set(svc, { count: 0, total: 0 });
      const e = m.get(svc);
      e.count += 1;
      e.total += ownerRevenue(j);
    }
    return Array.from(m.entries())
      .map(([svc, e]) => ({ svc, count: e.count, total: e.total }))
      .sort((a, b) => b.total - a.total);
  });

  // By cleaner. `key` is the normalized drill key so a row can open that
  // person's pay drill — the rows used to be inert, which made this the one
  // "By cleaner" table in the app you couldn't click through from.
  const byCleaner = $derived.by(() => {
    const m = new Map();
    for (const j of doneJobs) {
      const cn = j.cleaner || '(unassigned)';
      // Blank-cleaner rows get no key — there is no drill to open, and a
      // button that opens an empty sheet is worse than a plain row.
      if (!m.has(cn)) m.set(cn, { count: 0, total: 0, cut: 0, key: j.cleaner ? normCleaner(cn) : '' });
      const e = m.get(cn);
      e.count += 1;
      e.total += ownerRevenue(j);
      e.cut += jobCut(j);
    }
    return Array.from(m.entries())
      .map(([cn, e]) => ({ cleaner: cn, ...e }))
      .sort((a, b) => b.total - a.total);
  });

  // By client (top N)
  const byClient = $derived.by(() => {
    const m = new Map();
    for (const j of doneJobs) {
      const id = j.clientId;
      if (!id) continue;
      if (!m.has(id)) m.set(id, { count: 0, total: 0 });
      const e = m.get(id);
      e.count += 1;
      e.total += ownerRevenue(j);
    }
    return Array.from(m.entries())
      .map(([id, e]) => ({ id, client: clientById.get(id), ...e }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 10);
  });

  // ─── Job profit — jobcost.js rollups over the same completed set ───
  // Every dollar below traces to pay.js (ownerRevenue / jobCut / salesCut)
  // via jobcost.js; nothing here re-derives a money rule. COMPLETED basis
  // like the service/cleaner/client tabs — a service or client is judged on
  // delivered work, paid or not — which is why these figures deliberately do
  // not match the cash-basis P&L on the overview tab.
  const gpTotals    = $derived(economicsTotals(doneJobs));
  const gpByService = $derived(rollupByService(doneJobs));
  const gpByClient  = $derived(rollupByClient(doneJobs).slice(0, 10)
    .map(r => ({ ...r, name: clientById.get(r.key)?.name || r.label || 'Unknown' })));
  const gpByCrew    = $derived(rollupByCrew(doneJobs));
  const pctOf = (m) => (m == null ? null : Math.round(m * 100));
  function hoursLabel(mins) {
    if (!mins) return '0h';
    const h = mins / 60;
    return (h >= 10 ? Math.round(h) : Math.round(h * 10) / 10) + 'h';
  }
  function crewCoverage(r) {
    if (r.timedCount === 0) return 'no time stamps yet';
    const jobs = r.count === 1 ? 'job' : 'jobs';
    if (r.timedCount < r.count) return `${r.timedCount} of ${r.count} ${jobs} timed · ${hoursLabel(r.timedMinutes)}`;
    return `${r.count} ${jobs} timed · ${hoursLabel(r.timedMinutes)}`;
  }

  // ─── Revenue trend across the selected range — stated as facts ───
  //
  // The window is clamped to the first job that actually falls in it (so
  // "All time", whose range starts 2000-01-01, opens at the real first job)
  // and divided into at most 60 equal buckets. The trend question is then
  // answered with numbers read off those buckets — first vs latest, the
  // change between them, and the best and worst stretch — and the section
  // header states the bucket width so "weekly" vs "daily" is never ambiguous.
  const trend = $derived.by(() => {
    const rangeStartMs = new Date(range.start + 'T12:00:00').getTime();
    const endMs        = new Date(range.end + 'T12:00:00').getTime();
    // Earliest dated job in the window — keeps "All time" from opening in 2000.
    let firstMs = Infinity;
    for (const j of jobsInRange) {
      if (!j.date) continue;
      const t = new Date(j.date + 'T12:00:00').getTime();
      if (t < firstMs) firstMs = t;
    }
    const startMs = Number.isFinite(firstMs) ? Math.max(rangeStartMs, firstMs) : rangeStartMs;
    const spanDays   = Math.max(1, Math.round((endMs - startMs) / 86_400_000) + 1);
    const bucketDays = Math.max(1, Math.ceil(spanDays / 60));
    const n          = Math.max(1, Math.ceil(spanDays / bucketDays));

    const values = new Array(n).fill(0);
    const labels = new Array(n);
    for (let i = 0; i < n; i++) {
      labels[i] = new Date(startMs + i * bucketDays * 86_400_000)
        .toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
    }
    for (const j of doneJobs) {
      if (!j.date) continue;
      const off = Math.floor((new Date(j.date + 'T12:00:00').getTime() - startMs) / 86_400_000);
      const idx = Math.floor(off / bucketDays);
      if (idx >= 0 && idx < n) values[idx] += ownerRevenue(j);
    }
    const unit = bucketDays === 1 ? 'daily'
      : bucketDays === 7 ? 'weekly'
      : `${bucketDays}-day buckets`;
    // Noun form of the bucket for the fact labels below ("Best week").
    const noun = bucketDays === 1 ? 'day'
      : bucketDays === 7 ? 'week'
      : `${bucketDays}-day span`;
    let bestI = 0, worstI = 0;
    for (let i = 1; i < n; i++) {
      if (values[i] > values[bestI]) bestI = i;
      if (values[i] < values[worstI]) worstI = i;
    }
    const first = values[0];
    const last  = values[n - 1];
    // Percent change first → latest. Null when there is nothing to compare
    // against — a single bucket, or a $0 opening bucket (division by zero
    // dressed as a percentage would be a lie).
    const changePct = n > 1 && first > 0 ? Math.round(((last - first) / first) * 100) : null;
    return {
      unit, noun, n, from: labels[0], to: labels[n - 1],
      first: { label: labels[0], value: first },
      last:  { label: labels[n - 1], value: last },
      best:  { label: labels[bestI], value: values[bestI] },
      worst: { label: labels[worstI], value: values[worstI] },
      changePct
    };
  });

  // ─── What moved, by service ────────────────────────────────────────────
  // "Revenue is down $2,400" is a fact; "eaves is down $2,600 and windows are
  // up $200" is the same fact with somewhere to go. Both sides are
  // rollupByService over the same completed sets the tabs below already rank,
  // so this ledger and those lists cannot tell different stories.
  const serviceMoves = $derived.by(() => {
    if (!prev) return [];
    const now  = new Map(rollupByService(cur.done).map(r => [r.key, r]));
    const then = new Map(rollupByService(prev.done).map(r => [r.key, r]));
    const rows = [];
    for (const k of new Set([...now.keys(), ...then.keys()])) {
      const a = now.get(k), b = then.get(k);
      const revNow = a?.revenue || 0;
      const revPrev = b?.revenue || 0;
      rows.push({
        key: k,
        label: a?.label || b?.label || k,
        revNow, revPrev,
        delta: Math.round((revNow - revPrev) * 100) / 100,
        countNow: a?.count || 0,
        countPrev: b?.count || 0
      });
    }
    return rows
      .filter(r => r.revNow !== 0 || r.revPrev !== 0)
      .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
  });

  // A period with no work at all. Every panel would render a wall of $0 and
  // read as broken rather than empty.
  const emptyPeriod = $derived(jobsInRange.length === 0);

  // Plain-text recap of the period — short enough to paste into an email to
  // the bookkeeper or a text to a partner. Reads the same derives the screen
  // does, so the message and the screen cannot disagree.
  async function copySummary() {
    const L = [
      `${range.label} · ${range.start} → ${range.end}`,
      '',
      `Booked      ${money(totalBooked)}  (${jobsInRange.length} job${jobsInRange.length === 1 ? '' : 's'})`,
      `Completed   ${money(totalCompleted)}  (${doneJobs.length} done)`,
      `Collected   ${money(totalPaid)}  (${paidJobsInRange.length} client-paid)`,
      `Outstanding ${money(totalOutstanding)}`,
      '',
      'P&L — cash basis, paid jobs only',
      `Crew pay          −${money(cleanerPayTotal)}`
    ];
    if (salesCommTotal > 0) L.push(`Sales commissions −${money(salesCommTotal)}`);
    if (bonusesNetPeriod !== 0) L.push(`Bonuses           ${bonusesNetPeriod > 0 ? '−' : '+'}${money(Math.abs(bonusesNetPeriod))}`);
    L.push(`Owner net          ${money(ownerCutTotal)}${cur.margin != null ? `  (${cur.margin}% margin)` : ''}`);
    if (compare?.hasBase && prevRange) {
      L.push('');
      L.push(`vs the ${prevRange.days} days before (${prevRange.start} → ${prevRange.end})`);
      L.push(`Collected ${signed(compare.collectedDelta)}  ·  Owner net ${signed(compare.netDelta)}  ·  Jobs done ${compare.doneDelta >= 0 ? '+' : '−'}${Math.abs(compare.doneDelta)}`);
    }
    if (gpTotals.revenue > 0) {
      L.push('');
      L.push(`Gross profit on completed work ${money(gpTotals.grossProfit)} of ${money(gpTotals.revenue)}${pctOf(gpTotals.margin) != null ? ` (${pctOf(gpTotals.margin)}%)` : ''}`);
    }
    try {
      await navigator.clipboard.writeText(L.join('\n'));
      toast.success(`${range.label} summary copied`);
    } catch (_) {
      toast.error('Could not copy — try again');
    }
  }

  // Tax estimate (rough, Canadian small biz; HST 13%, owner % cut)
  // HST is ONLY embedded in invoices flagged `includeHst: true`. Most CWC
  // invoices are HST-out; counting all revenue as HST-in overstates the
  // remittance number by ~13% and would lead bookkeeping to set aside more
  // cash than is owed. Walk the invoices, sum HST only where the flag says
  // tax was collected, and use the invoice's own rate field if set.
  //
  // CASH BASIS THROUGHOUT. This block used to open with the COMPLETED total
  // (work done, paid or not) while HST came from PAID invoices and owner net
  // came from PAID jobs — three lines of one receipt on two different bases,
  // so "Gross − HST − crew" did not reconcile to the taxable figure beneath
  // it. Gross is now collected revenue, matching the rest of the panel.
  const estimatedTax = $derived.by(() => {
    const r = totalPaid;
    const ownerCut = ownerCutTotal;
    const periodInvoices = (store.invoices || []).filter(i => {
      if (!i.date) return false;
      return i.date >= range.start && i.date <= range.end && isInvoicePaid(i);
    });
    // One HST rule for this whole drill — hstOf() below, shared with the
    // quarterly remittance table so the two can't drift.
    let hstCollected = 0;
    for (const inv of periodInvoices) hstCollected += hstOf(inv);
    return { grossRevenue: r, ownerNet: ownerCut, hstCollected };
  });

  // ─── HST remittance ────────────────────────────────────────────────────
  // CRA files HST by QUARTER, not by whatever range the drill is showing, so
  // a single lump number for "this month" is useless at filing time. This
  // walks the calendar year of the selected range and buckets tax-collected
  // per quarter using the SAME rules as estimatedTax above (respect the
  // includeHst flag, prefer the stamped inv.hst, back it out of legacy
  // HST-included totals). Cash-basis: an invoice counts in the quarter it was
  // PAID, which is what a small supplier actually remits on.
  // Per-invoice HST. Must reconcile to format.js invoiceDue() — in every
  // branch this equals invoiceDue(inv) − inv.total.
  //
  // The last fallback used to be `total × rate / (1 + rate)`, which backs tax
  // OUT of an HST-included total. But format.js (invoiceTotals on the write
  // side, invoiceDue on the read side) treats `total` as the PRE-TAX subtotal
  // and adds tax on top, so that branch understated HST on every legacy
  // invoice by about 11.5% — and it disagreed with what the customer was
  // actually billed on the share link. Tax on top, not backed out.
  function hstOf(inv) {
    if (inv.includeHst === false) return 0;
    const stamped = Number(inv.hst);
    if (Number.isFinite(stamped) && stamped > 0) return stamped;
    const total = Number(inv.total) || 0;
    const grand = Number(inv.grand);
    if (Number.isFinite(grand) && grand > total) return grand - total;
    // documentHstRate() (pay.js → format.hstRateOf) is THE per-document rate.
    // `Number(inv.hstRate) > 0 ? … : 0.13` rejected a LEGITIMATE 0% rate, so a
    // 0%-override invoice booked a phantom 13% liability into this quarterly
    // worksheet. Admin.svelte's copy of hstOf carried the identical defect and
    // is fixed the same way, so the KPI and this worksheet still reconcile.
    const rate = documentHstRate(inv);
    return Math.round(total * rate * 100) / 100;
  }
  // ── The filing DAY ──────────────────────────────────────────────────────
  // The date a filing counts an invoice on is when the money landed — and
  // that is a CALENDAR DAY IN THE OPERATOR'S TIMEZONE, the day the person
  // taking the payment would write on the receipt.
  //
  // `paidAt` is stamped as `new Date().toISOString()` (store.markInvoicePaid
  // and markJobPaid), i.e. a UTC INSTANT. Reading a calendar day off that by
  // slicing ten characters gives the UTC day. Ontario is UTC−4/−5, so every
  // payment taken after 8pm (7pm in winter) reads as TOMORROW — and on the
  // last evening of a quarter that tomorrow is the NEXT QUARTER. An invoice
  // paid 8:30pm on Mar 31 was filed in Q2; one paid 8:30pm on Dec 31 was
  // filed in the following YEAR, on a return already sent to the CRA.
  //
  // localDay() resolves the instant to LOCAL Y-M-D parts, exactly the way
  // format.todayISO() builds today. A value that is already a bare
  // 'YYYY-MM-DD' is a calendar day and not an instant, so it is returned
  // untouched rather than re-read as midnight UTC and shifted back a day.
  //
  // This resolves the instant itself rather than post-processing a string, so
  // it gives the same answer — the right one — whether or not
  // format.toDateString has been made timezone-aware. toDateString stays as
  // the fallback for a string this cannot parse, so no shape regresses.
  function localDay(val) {
    if (!val) return '';
    let ms = null;
    if (typeof val === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(val)) return val;   // already a calendar day
      const t = Date.parse(val);
      if (!Number.isFinite(t)) return toDateString(val);
      ms = t;
    } else if (val instanceof Date)              ms = val.getTime();
    else if (typeof val.toDate === 'function')   ms = val.toDate().getTime();
    else if (typeof val.toMillis === 'function') ms = val.toMillis();
    else if (typeof val.seconds === 'number')    ms = val.seconds * 1000;
    if (ms == null || !Number.isFinite(ms)) return '';
    const d = new Date(ms);
    return d.getFullYear() + '-'
      + String(d.getMonth() + 1).padStart(2, '0') + '-'
      + String(d.getDate()).padStart(2, '0');
  }
  function remitDate(inv) {
    return localDay(inv?.paidAt) || inv?.date || '';
  }

  const hstYear = $derived(Number((range.end || today).slice(0, 4)));
  const hstQuarters = $derived.by(() => {
    const y = hstYear;
    const qs = [0, 1, 2, 3].map(i => ({
      key: 'Q' + (i + 1),
      label: 'Q' + (i + 1) + ' ' + y,
      span: ['Jan–Mar', 'Apr–Jun', 'Jul–Sep', 'Oct–Dec'][i],
      start: y + '-' + String(i * 3 + 1).padStart(2, '0') + '-01',
      // Real month-end. 'Jun 31' and 'Sep 31' are not days — day 0 of the
      // NEXT month is the last day of this one. Nothing renders or filters on
      // this today, which is exactly why a wrong date sitting in a tax object
      // is worth a line to remove rather than leave for whoever wires it up.
      end: iso(new Date(y, i * 3 + 3, 0)),
      collected: 0, revenue: 0, invoices: 0
    }));
    for (const inv of store.invoices || []) {
      if (!isInvoicePaid(inv)) continue;
      const d = remitDate(inv);
      if (!d || d.slice(0, 4) !== String(y)) continue;
      const qi = Math.floor((Number(d.slice(5, 7)) - 1) / 3);
      const q = qs[qi];
      if (!q) continue;
      q.collected += hstOf(inv);
      q.revenue += Number(inv.total) || 0;
      q.invoices += 1;
    }
    // Which quarter is "current" — the one today falls in, for this year.
    const nowQ = today.slice(0, 4) === String(y) ? Math.floor((Number(today.slice(5, 7)) - 1) / 3) : -1;
    return qs.map((q, i) => ({ ...q, current: i === nowQ, past: nowQ >= 0 && i < nowQ }));
  });
  const hstYearTotal = $derived(hstQuarters.reduce((s, q) => s + q.collected, 0));

  // Invoice-level HST lines for the bookkeeper / CRA worksheet. One row per
  // paid invoice in the selected range: what was billed, what tax rode on it,
  // and when it was actually paid.
  function exportHstCSV() {
    const rows = [['PaidDate', 'InvoiceDate', 'Invoice', 'Client', 'Subtotal', taxLabel() || 'Tax', 'Total', 'TaxApplied', 'PayMethod']];
    const inRange = (store.invoices || [])
      .filter(i => isInvoicePaid(i))
      .map(i => ({ i, d: remitDate(i) }))
      .filter(x => x.d && x.d >= range.start && x.d <= range.end)
      .sort((a, b) => a.d.localeCompare(b.d));
    let subT = 0, hstT = 0, grandT = 0;
    for (const { i, d } of inRange) {
      const c = clientById.get(i.clientId);
      const hst = Math.round(hstOf(i) * 100) / 100;
      const sub = Number(i.total) || 0;
      const grand = Number(i.grand) > 0 ? Number(i.grand) : Math.round((sub + hst) * 100) / 100;
      subT += sub; hstT += hst; grandT += grand;
      rows.push([
        d, i.date || '', i.num != null ? '#' + i.num : '',
        c?.name || i.billToName || '',
        sub.toFixed(2), hst.toFixed(2), grand.toFixed(2),
        i.includeHst === false ? 'no' : 'yes',
        i.payMethod || ''
      ]);
    }
    rows.push([]);
    rows.push(['TOTALS', '', '', '', subT.toFixed(2), hstT.toFixed(2), grandT.toFixed(2), '', '']);
    downloadCSV(rows, 'cwc-hst-' + range.label.replace(/\s+/g, '-').toLowerCase());
  }

  function downloadCSV(rows, name) {
    const csv = rows.map(r => r.map(c => '"' + String(c ?? '').replace(/"/g, '""') + '"').join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name + '.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportCSV() {
    // OwnerRevenue is exported alongside the gross so the bookkeeper can see
    // both the contractor's list price and the slice Sam actually invoices —
    // the two are the same number on every non-contractor job.
    const rows = [['Date', 'Client', 'Service', Worker, 'Total', 'OwnerRevenue', 'Status', 'Paid', 'PayMethod', 'CashCollector', 'CompletedBy', 'SoldBy', 'LastEditedBy']];
    for (const j of doneJobs.slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''))) {
      const c = clientById.get(j.clientId);
      rows.push([
        j.date || '',
        c?.name || j.clientName || '',
        j.service || '',
        j.cleaner || '',
        String(j.total || 0),
        ownerRevenue(j).toFixed(2),
        j.status || '',
        isJobPaid(j) ? 'paid' : 'unpaid',
        j.payMethod || '',
        j.cashCollector || '',
        j.completedBy || '',
        j.soldBy || '',
        j.lastEditedBy || ''
      ]);
    }
    downloadCSV(rows, 'cwc-report-' + range.label.replace(/\s+/g, '-').toLowerCase());
  }

  // ─── Presentational only ───
  // The period P&L is a statement, not a picture: collected at the top, each
  // cost on its own line, owner net under a rule — and it sums, because
  // windowMetrics() defines net as exactly that subtraction. It used to be a
  // four-colour segmented bar (red crew, gold commissions, cobalt net) with a
  // dot legend under it; the legend already carried every figure, so the bar
  // was the same answer said twice, once in colours. The share each line takes
  // of collected is what the bar widths were encoding — it is printed now.
  const shareOf = (v) => (totalPaid > 0 ? Math.round((Math.abs(v) / totalPaid) * 100) + '%' : '');
  // Revenue-by lists: a row's share of the completed total, printed as the
  // figure its bar used to draw.
  const shareOfCompleted = (v) => (totalCompleted > 0 ? Math.round((v / totalCompleted) * 100) + '%' : '');

  // Same sheet signal DrillShell hoists on — see the period switcher note in
  // the markup.
  let sheetPhone = $state(false);
  $effect(() => {
    sheetPhone = isSheetViewport();
    return watchSheetViewport((v) => { sheetPhone = v; });
  });
</script>

{#snippet periodPills()}
  <div class="period-pills" role="group" aria-label="Reporting period">
    {#each [
      { k: 'month',   l: 'This month' },
      { k: 'quarter', l: 'Quarter' },
      { k: 'ytd',     l: 'YTD' },
      { k: 'year',    l: 'Last year' },
      { k: 'all',     l: 'All time' }
    ] as p (p.k)}
      <button class="period-pill" class:active={period === p.k} aria-pressed={period === p.k} onclick={() => period = p.k} type="button">{p.l}</button>
    {/each}
  </div>
{/snippet}

<Modal bind:open title="" size="xl">
  {#snippet children()}
    <DrillShell
      accent="green"
      eyebrow="Owner reports"
      title={range.label}
      amount={money(totalPaid)}
      amountSub="collected · cash basis"
      bind:active={tab}
      tabs={[
        { key: 'overview', label: 'Overview' },
        { key: 'profit',   label: 'Job profit' },
        { key: 'service',  label: 'By service',  count: byService.length },
        { key: 'cleaner',  label: `By ${worker}`,  count: byCleaner.length },
        { key: 'client',   label: 'Top clients', count: byClient.length },
        { key: 'tax',      label: 'Tax estimate' }
      ]}
    >
      {#snippet statusRow()}
        <span class="key">{jobsInRange.length} booked</span>
        <span class="key">{doneJobs.length} done</span>
        {#if totalOutstanding > 0}
          <span class="key key-warn"><span class="key-dot" aria-hidden="true"></span>{money(totalOutstanding)} unpaid</span>
        {/if}
      {/snippet}

      {#snippet primary()}
        <!-- On a phone the hero's primary row is hoisted into the sheet's
             footer, where every child gets an equal share of one row: the
             five-way period switcher was squeezed to a 90px scroller showing
             only "This month". The switcher is a view setting, not a commit,
             so on a phone it renders at the top of the body instead. -->
        {#if !sheetPhone}{@render periodPills()}{/if}
        <Button variant="secondary" size="md" onclick={exportCSV}>
          {#snippet icon()}<Icon name="archive" size={14} />{/snippet}
          {#snippet children()}Export CSV{/snippet}
        </Button>
        <Button variant="ghost" size="md" onclick={copySummary}>
          {#snippet icon()}<Icon name="copy" size={14} />{/snippet}
          {#snippet children()}Copy summary{/snippet}
        </Button>
      {/snippet}

      {#snippet children()}
        {#if sheetPhone}<div class="period-row">{@render periodPills()}</div>{/if}
        {#if tab === 'overview'}
          {#if emptyPeriod}
            <!-- No work in the window at all. Say what is missing and where
                 to look instead, rather than printing six panels of $0. -->
            <section class="sect">
              <div class="sect-head">
                <h4>Nothing dated inside {range.label}</h4>
                <span class="sect-meta">{dateRange(range.start, range.end)}</span>
              </div>
              <p class="basis">
                No job on the calendar falls in this window, so there is nothing to report on it —
                every figure on this drill is computed from jobs and the invoices behind them.
                {#if period !== 'all'}
                  Widen the period above; <strong>All time</strong> shows everything the book holds.
                {:else}
                  Once the first job is scheduled and marked done, every tab here fills in from it.
                {/if}
              </p>
            </section>
          {:else}
          <!-- ── The period P&L as a statement ──
               Collected, each cost, owner net under a rule. The lines sum to
               the foot (windowMetrics defines net as this subtraction), and
               the right column is each line's share of what was collected. -->
          <section class="sect">
            <div class="sect-head">
              <h4>P&amp;L · {range.label}</h4>
              <span class="sect-meta">cash basis · paid jobs only</span>
            </div>
            {#if totalPaid > 0}
              <dl class="pl">
                <div class="pl-line">
                  <dt>Collected</dt>
                  <dd class="pl-amt num mono">{money(totalPaid)}</dd>
                  <dd class="pl-share num mono" aria-hidden="true"></dd>
                </div>
                <div class="pl-line">
                  <dt>Crew pay</dt>
                  <dd class="pl-amt num mono">− {money(cleanerPayTotal)}</dd>
                  <dd class="pl-share num mono">{shareOf(cleanerPayTotal)}</dd>
                </div>
                {#if salesCommTotal > 0}
                  <div class="pl-line">
                    <dt>Sales commissions</dt>
                    <dd class="pl-amt num mono">− {money(salesCommTotal)}</dd>
                    <dd class="pl-share num mono">{shareOf(salesCommTotal)}</dd>
                  </div>
                {/if}
                {#if bonusesNetPeriod !== 0}
                  <div class="pl-line">
                    <dt>Bonuses {bonusesNetPeriod > 0 ? 'paid' : 'recovered'}</dt>
                    <dd class="pl-amt num mono">{bonusesNetPeriod > 0 ? '− ' : '+ '}{money(Math.abs(bonusesNetPeriod))}</dd>
                    <dd class="pl-share num mono">{shareOf(bonusesNetPeriod)}</dd>
                  </div>
                {/if}
                <div class="pl-line pl-foot">
                  <dt>Owner net</dt>
                  <dd class="pl-amt num mono">{money(ownerCutTotal)}</dd>
                  <dd class="pl-share num mono">{ownerCutTotal > 0 ? `keeps ${shareOf(ownerCutTotal)}` : ''}</dd>
                </div>
              </dl>
            {:else}
              <p class="dim">No collected revenue in this period.</p>
            {/if}
          </section>

          <!-- ── Work in period · open 3-stat row ── -->
          <section class="sect">
            <div class="sect-head">
              <h4>Work in period</h4>
              <span class="sect-meta">booked → completed → outstanding</span>
            </div>
            <div class="stat-row stat-3">
              <div class="stat-cell">
                <span class="st-label">Booked</span>
                <span class="st-value num mono">{money(totalBooked)}</span>
                <span class="st-sub">{jobsInRange.length} jobs</span>
              </div>
              <div class="stat-cell">
                <span class="st-label">Completed</span>
                <span class="st-value num mono">{money(totalCompleted)}</span>
                <span class="st-sub">{doneJobs.length} done</span>
              </div>
              <div class="stat-cell">
                <span class="st-label"><span class="st-dot sd-amber" aria-hidden="true"></span>Outstanding</span>
                <span class="st-value num mono">{money(totalOutstanding)}</span>
                <span class="st-sub">awaiting payment</span>
              </div>
            </div>
          </section>

          <!-- ── Against the period before it ──
               A period total on its own says nothing about direction. The
               baseline is an EQUAL-LENGTH window ending the day before this
               one opens, so a part-month is never held up against a whole
               one, and both sides run through the same windowMetrics(). -->
          {#if prevRange && compare}
            <section class="sect">
              <div class="sect-head">
                <h4>vs the {prevRange.days} day{prevRange.days === 1 ? '' : 's'} before</h4>
                <span class="sect-meta">{dateRange(prevRange.start, prevRange.end)} · cash basis</span>
              </div>
              {#if !compare.hasBase}
                <p class="dim">
                  Nothing was collected or completed in the {prevRange.days} days before this window,
                  so there is no baseline to measure against — {money(totalPaid)} collected on
                  {doneJobs.length} completed job{doneJobs.length === 1 ? '' : 's'} is reported here
                  without a comparison rather than against zero.
                </p>
              {:else}
                <div class="stat-row stat-4">
                  <div class="stat-cell">
                    <span class="st-label">Collected</span>
                    <span class="st-value num mono">{money(totalPaid)}</span>
                    <span class="st-sub">
                      <span class="tr" data-tone={trendTone(compare.collectedDelta)}>
                        {signed(compare.collectedDelta)}{#if compare.collectedPct != null}&nbsp;· {compare.collectedPct > 0 ? '+' : ''}{compare.collectedPct}%{/if}
                      </span>
                      vs {money(prev.collected)}
                    </span>
                  </div>
                  <div class="stat-cell">
                    <span class="st-label">Owner net</span>
                    <span class="st-value num mono">{money(ownerCutTotal)}</span>
                    <span class="st-sub">
                      <span class="tr" data-tone={trendTone(compare.netDelta)}>
                        {signed(compare.netDelta)}{#if compare.netPct != null}&nbsp;· {compare.netPct > 0 ? '+' : ''}{compare.netPct}%{/if}
                      </span>
                      vs {money(prev.net)}
                    </span>
                  </div>
                  <div class="stat-cell">
                    <span class="st-label">Jobs completed</span>
                    <span class="st-value num mono">{doneJobs.length}</span>
                    <span class="st-sub">
                      <span class="tr" data-tone={trendTone(compare.doneDelta)}>
                        {compare.doneDelta >= 0 ? '+' : '−'}{Math.abs(compare.doneDelta)}
                      </span>
                      vs {prev.done.length}
                    </span>
                  </div>
                  <div class="stat-cell">
                    <span class="st-label">Margin</span>
                    <span class="st-value num mono">{cur.margin == null ? '—' : cur.margin + '%'}</span>
                    <span class="st-sub">was {prev.margin == null ? '—' : prev.margin + '%'}</span>
                  </div>
                </div>
                <!-- The delta, attributed: profit can fall because less came
                     in or because more went out, and those are opposite
                     decisions. Costs here are the same three P&L lines above. -->
                <p class="foot-line">
                  <span class="fl-dot" data-tone={compare.netDelta >= 0 ? 'cobalt' : 'red'} aria-hidden="true"></span>
                  What changed
                  <strong class="num mono">{signed(compare.netDelta)} owner net</strong>
                  <span class="fl-sub">
                    collected {compare.collectedDelta >= 0 ? 'up' : 'down'} {money(Math.abs(compare.collectedDelta))},
                    crew + commission + bonuses {compare.costNow >= compare.costPrev ? 'up' : 'down'}
                    {money(Math.abs(compare.costNow - compare.costPrev))}
                    ({money(compare.costNow)} vs {money(compare.costPrev)})
                  </span>
                </p>
              {/if}

              {#if compare.hasBase && serviceMoves.length > 0}
                <div class="sub-head">
                  <h5>Biggest movers · by service</h5>
                  <span class="sect-meta">completed revenue, this window vs the one before</span>
                </div>
                <ul class="mv-list">
                  <li class="mv-row mv-head" aria-hidden="true">
                    <span>Service</span><span>This window</span><span>Before</span><span>Change</span>
                  </li>
                  {#each serviceMoves.slice(0, 6) as m (m.key)}
                    <li class="mv-row">
                      <span class="mv-name">{m.label}</span>
                      <span class="num mono">{money(m.revNow)}<span class="mv-n">{m.countNow}</span></span>
                      <span class="num mono mv-prev">{money(m.revPrev)}<span class="mv-n">{m.countPrev}</span></span>
                      <span class="num mono">
                        <span class="tr" data-tone={trendTone(m.delta)}>{m.delta === 0 ? 'level' : signed(m.delta)}</span>
                      </span>
                    </li>
                  {/each}
                </ul>
                <p class="basis">
                  Completed basis on both sides — a service is judged on work delivered, paid or
                  not — which is why these figures are denominated like the "By service" tab and
                  not like the cash-basis P&amp;L above. The small number beside each amount is the
                  job count in that window. Ordered by the size of the move, up or down.
                </p>
              {/if}
            </section>
          {/if}

          <!-- The trend buckets COMPLETED work (paid or not) — deliberately a
               different basis from the cash-basis P&L above it, and the meta
               says so. Basis + bucket width + real endpoint dates in the
               header; the fact row beneath answers the trend question with
               numbers — where the period opened, where it sits now, the
               change between them, and the best and worst stretch. -->
          <section class="sect">
            <div class="sect-head">
              <h4>Revenue trend</h4>
              <span class="sect-meta">completed basis · {trend.unit} · {trend.from} → {trend.to}</span>
            </div>
            {#if doneJobs.length === 0}
              <p class="dim">No completed jobs in {range.label} — nothing to trend yet.</p>
            {:else}
              <div class="stat-row stat-5">
                <div class="stat-cell">
                  <span class="st-label">First {trend.noun}</span>
                  <span class="st-value num mono">{money(trend.first.value)}</span>
                  <span class="st-sub">{trend.first.label}</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Latest {trend.noun}</span>
                  <span class="st-value num mono">{money(trend.last.value)}</span>
                  <span class="st-sub">{trend.last.label}</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Change</span>
                  <span class="st-value num mono">{trend.changePct == null ? '—' : (trend.changePct > 0 ? '+' : trend.changePct < 0 ? '−' : '') + Math.abs(trend.changePct) + '%'}</span>
                  <span class="st-sub">{trend.n === 1 ? `single ${trend.noun}` : trend.changePct == null ? `no revenue in first ${trend.noun}` : 'first → latest'}</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Best {trend.noun}</span>
                  <span class="st-value num mono">{money(trend.best.value)}</span>
                  <span class="st-sub">{trend.best.label}</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Worst {trend.noun}</span>
                  <span class="st-value num mono">{money(trend.worst.value)}</span>
                  <span class="st-sub">{trend.worst.label}</span>
                </div>
              </div>
            {/if}
          </section>
          {/if}
        {/if}

        {#if tab === 'profit'}
          <!-- ── Per-job gross profit — the number the $149-399/mo tools can't
               show. Everything traces to pay.js via jobcost.js: owner revenue
               − crew pay − sales commission, completed basis. -->
          <section class="sect">
            <div class="sect-head">
              <h4>Gross profit · {range.label}</h4>
              <span class="sect-meta num mono">
                {money(gpTotals.grossProfit)} kept of {money(gpTotals.revenue)} completed{pctOf(gpTotals.margin) != null ? ` · ${pctOf(gpTotals.margin)}%` : ''}
              </span>
            </div>
            <p class="dim">
              Per job: owner revenue − crew pay − sales commission, the same pay.js rules the P&amp;L
              runs on. Owner-run jobs carry no crew cost (owner labour stays in the company).
              Materials, fuel and supplies aren't tracked in the app yet, so this is gross profit,
              not full job cost.
            </p>
          </section>

          <section class="sect">
            <div class="sect-head">
              <h4>What each service keeps</h4>
              <span class="sect-meta">gross profit on completed work</span>
            </div>
            {#if gpByService.length === 0}
              <p class="dim">No completed jobs in {range.label}. Widen the period above to see margins.</p>
            {:else}
              <ul class="bar-list">
                {#each gpByService as row (row.key)}
                  <li class="bar-row has-cut gp">
                    <span class="br-name">{row.label}</span>
                    <span class="br-count">{row.count} job{row.count === 1 ? '' : 's'} · {money(row.revenue)}</span>
                    <span class="br-cut gp-key num mono">{pctOf(row.margin) != null ? `keeps ${pctOf(row.margin)}%` : 'no revenue'}</span>
                    <span class="br-amt num mono">{money(row.grossProfit)}</span>
                  </li>
                {/each}
              </ul>
            {/if}
          </section>

          <section class="sect">
            <div class="sect-head">
              <h4>Clients worth keeping</h4>
              <span class="sect-meta">top 10 by gross profit</span>
            </div>
            {#if gpByClient.length === 0}
              <p class="dim">No completed client jobs in {range.label}.</p>
            {:else}
              <ul class="bar-list">
                {#each gpByClient as row, i (row.key)}
                  <li>
                    <button class="bar-row has-rank is-link" type="button" onclick={() => { close(); openClient(row.key); }} aria-label="Open {row.name}">
                      <span class="br-rank" aria-hidden="true">{i + 1}</span>
                      <span class="br-name">{row.name}</span>
                      <span class="br-count">{row.count} job{row.count === 1 ? '' : 's'}{pctOf(row.margin) != null ? ` · keeps ${pctOf(row.margin)}%` : ''}</span>
                      <span class="br-amt num mono">{money(row.grossProfit)}</span>
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
          </section>

          <section class="sect">
            <div class="sect-head">
              <h4>Crew · what an hour on site earns</h4>
              <span class="sect-meta">gross profit ÷ arrive→done time</span>
            </div>
            {#if gpByCrew.length === 0}
              <p class="dim">No completed jobs in {range.label}.</p>
            {:else}
              <ul class="bar-list">
                {#each gpByCrew as row (row.key)}
                  <li>
                    {#if row.key === '_unassigned'}
                      <div class="bar-row has-cut gp">
                        <span class="br-name">{row.label}</span>
                        <span class="br-count">{crewCoverage(row)}</span>
                        <span class="br-cut gp-key num mono">{row.profitPerHour != null ? `${money(row.profitPerHour)}/hr` : '—'}</span>
                        <span class="br-amt num mono">{money(row.grossProfit)}</span>
                      </div>
                    {:else}
                      <button class="bar-row has-cut gp is-link" type="button" onclick={() => { close(); openCleaner(row.key); }} aria-label="Open {row.label}’s pay">
                        <span class="br-name">{row.label}</span>
                        <span class="br-count">{crewCoverage(row)}{row.ownerRun ? ' · owner' : ''}</span>
                        <span class="br-cut gp-key num mono">{row.profitPerHour != null ? `${money(row.profitPerHour)}/hr` : '—'}</span>
                        <span class="br-amt num mono">{money(row.grossProfit)}</span>
                      </button>
                    {/if}
                  </li>
                {/each}
              </ul>
              <p class="dim">
                Per-hour divides gross profit on timed jobs by their arrive→done hours — the stamps the
                Day Sheet's "I'm here" and "Done" buttons record. Untimed jobs count in the profit column,
                never in the rate, and each row says how much of it was actually measured. Owner-run rows count
                that labour at $0 (the owner's cut stays in the company), so their per-hour is the
                business's take, not a wage.
              </p>
            {/if}
          </section>
        {/if}

        {#if tab === 'service'}
          <section class="sect">
            <div class="sect-head">
              <h4>Revenue by service</h4>
              <span class="sect-meta num mono">share of {money(totalCompleted)} completed</span>
            </div>
            {#if byService.length === 0}
              <p class="dim">No completed jobs in {range.label}. Widen the period above to see a mix.</p>
            {:else}
              <ul class="bar-list">
                {#each byService as row (row.svc)}
                  <li class="bar-row">
                    <span class="br-name">{row.svc}</span>
                    <span class="br-count">{row.count} job{row.count === 1 ? '' : 's'}</span>
                    <span class="br-share num mono">{shareOfCompleted(row.total)}</span>
                    <span class="br-amt num mono">{money(row.total)}</span>
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/if}

        {#if tab === 'cleaner'}
          <section class="sect">
            <div class="sect-head">
              <h4>Revenue by crew</h4>
              <span class="sect-meta num mono">share of {money(totalCompleted)} completed</span>
            </div>
            {#if byCleaner.length === 0}
              <p class="dim">No completed jobs in {range.label}. Widen the period above to see the crew split.</p>
            {:else}
              <ul class="bar-list">
                {#each byCleaner as row (row.cleaner)}
                  <li>
                    {#if row.key}
                      <button class="bar-row has-cut is-link" type="button" onclick={() => { close(); openCleaner(row.key); }} aria-label="Open {row.cleaner}’s pay">
                        <span class="br-name">{row.cleaner}</span>
                        <span class="br-count">{row.count} job{row.count === 1 ? '' : 's'}</span>
                        <span class="br-cut num mono">paid {money(row.cut)}</span>
                        <span class="br-share num mono">{shareOfCompleted(row.total)}</span>
                        <span class="br-amt num mono">{money(row.total)}</span>
                      </button>
                    {:else}
                      <div class="bar-row has-cut">
                        <span class="br-name">{row.cleaner}</span>
                        <span class="br-count">{row.count} job{row.count === 1 ? '' : 's'}</span>
                        <span class="br-cut num mono">paid {money(row.cut)}</span>
                        <span class="br-share num mono">{shareOfCompleted(row.total)}</span>
                        <span class="br-amt num mono">{money(row.total)}</span>
                      </div>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/if}

        {#if tab === 'client'}
          <section class="sect">
            <div class="sect-head">
              <h4>Top clients</h4>
              <span class="sect-meta">by completed revenue</span>
            </div>
            {#if byClient.length === 0}
              <p class="dim">No completed jobs in {range.label}. Widen the period above to rank clients.</p>
            {:else}
              <ul class="bar-list">
                {#each byClient as row, i (`c-${row.id ?? i}`)}
                  <li>
                    <button class="bar-row has-rank is-link" type="button" onclick={() => { close(); openClient(row.id); }} aria-label="Open {row.client?.name || 'the client'}">
                      <span class="br-rank" aria-hidden="true">{i + 1}</span>
                      <span class="br-name">{row.client?.name || 'Unknown'}</span>
                      <span class="br-count">{row.count} job{row.count === 1 ? '' : 's'}</span>
                      <span class="br-share num mono">{shareOfCompleted(row.total)}</span>
                      <span class="br-amt num mono">{money(row.total)}</span>
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/if}

        {#if tab === 'tax'}
          <section class="sect">
            <div class="sect-head">
              <h4>Tax estimate · {range.label}</h4>
              <span class="sect-meta">{taxWords} · rough</span>
            </div>
            <p class="dim">Rough estimates on a cash basis (money actually collected), each invoice at the rate it was issued with ({taxWords} today). Consult an accountant for filings.</p>
            <!-- Job totals are the PRE-TAX subtotal (format.js invoiceTotals:
                 total = subtotal, hst = total × rate, grand = total + hst).
                 This receipt used to head the collected figure "HST in" and
                 then subtract HST from it to reach "pre-tax revenue" —
                 removing tax that was never in the number, so the line under
                 it was ~13% light. HST is now added on top, where it lives. -->
            <dl class="tax-kv">
              <dt>Collected revenue (pre-tax)</dt>
              <dd class="mono num">{money(estimatedTax.grossRevenue)}</dd>
              <dt>{taxLabel() || 'Tax'} collected on top</dt>
              <dd class="mono num">{money(estimatedTax.hstCollected)}</dd>
              <dt>Billed to clients</dt>
              <dd class="mono num">{money(estimatedTax.grossRevenue + estimatedTax.hstCollected)}</dd>
              <dt>Crew payout (expense)</dt>
              <dd class="mono num">−{money(cleanerPayTotal)}</dd>
              {#if salesCommTotal > 0}
                <dt>Sales commission (expense)</dt>
                <dd class="mono num">−{money(salesCommTotal)}</dd>
              {/if}
              {#if bonusesNetPeriod !== 0}
                <dt>Crew bonuses {bonusesNetPeriod > 0 ? 'paid' : 'recovered'}</dt>
                <dd class="mono num">{bonusesNetPeriod > 0 ? '−' : '+'}{money(Math.abs(bonusesNetPeriod))}</dd>
              {/if}
              <dt class="strong">Owner taxable income</dt>
              <dd class="mono num strong">{money(estimatedTax.ownerNet)}</dd>
            </dl>
            {#if totalOutstanding > 0}
              <p class="dim">
                {money(totalOutstanding)} of completed work is still unpaid and is deliberately
                <strong>not</strong> in these figures — it becomes taxable in the period it's collected.
              </p>
            {/if}
            <p class="dim">Computed live from jobs the client has paid for in the selected period. Export the CSV to give to your bookkeeper.</p>
          </section>

          <!-- HST remittance — CRA files by QUARTER, so the filing number is
               per-quarter, cash-basis (counted when the invoice was paid). -->
          <section class="sect">
            <div class="sect-head">
              <h4>HST collected · {hstYear}</h4>
              <span class="sect-meta">{money(hstYearTotal)} year to date</span>
            </div>
            <ul class="qtr-list">
              {#each hstQuarters as q (q.key)}
                <li class="qtr" class:current={q.current} class:empty={q.invoices === 0}>
                  <span class="qtr-id">
                    <span class="qtr-label">{q.label}</span>
                    <span class="qtr-span">{q.span}</span>
                  </span>
                  <span class="qtr-meta">
                    {#if q.invoices}
                      {q.invoices} invoice{q.invoices === 1 ? '' : 's'} · {money(q.revenue)} billed
                    {:else}
                      nothing collected
                    {/if}
                  </span>
                  <span class="qtr-amt mono num">{money(q.collected)}</span>
                  {#if q.current}<span class="qtr-tag">current</span>
                  {:else if q.past && q.collected > 0}<span class="qtr-tag done">filed?</span>{/if}
                </li>
              {/each}
            </ul>
            <div class="qtr-foot">
              <p class="dim">Counted when the invoice was <strong>paid</strong> (cash basis) and only where {taxLabel() || 'tax'} was actually charged. Quick-method filers remit less — confirm with your accountant.</p>
              <Button variant="secondary" size="sm" onclick={exportHstCSV}>
                {#snippet children()}Export {taxLabel() || 'tax'} lines · {range.label}{/snippet}
              </Button>
            </div>
          </section>
        {/if}
      {/snippet}
    </DrillShell>
  {/snippet}

  <!-- No footer snippet. Modal's contract: a drill footer holds actions that
       COMMIT and nothing else. Dismissal already has three doors — the × in
       the header, the swipe down and hardware Back — so a ghost "Close" spent
       a whole row of thumb zone on a fourth, and on a phone it sat where the
       commit bar belongs. -->
</Modal>

<style>
  /* ───────── CARBON editorial vocabulary ─────────
     Open sections with hairline-ruled headers, the period P&L as one
     segmented bar with a quiet legend, unboxed bar rows. Tone as dots and
     short text only — no tinted chips, no brass chrome. */

  .mono.num, .num.mono { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }

  /* Status-row keys — quiet text, tone as a small dot only. */
  .key {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding-right: var(--s-2);
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
  }
  .key-warn { color: var(--ink-1); font-weight: 600; }  /* ink words; the dot carries the tone */
  .key-warn .key-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); flex: none; }

  /* Period switcher — one segmented control, same voice as /admin. */
  .period-row { display: flex; }
  .period-row .period-pills { width: 100%; }
  .period-row .period-pill { flex: 1 1 auto; padding-left: 6px; padding-right: 6px; }
  .period-pills {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
  }
  .period-pill {
    appearance: none;
    position: relative;
    background: transparent;
    border: none;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    padding: 7px 12px;
    border-radius: var(--r-lg);
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  /* Extend the tap target toward 44px without inflating the control. */
  .period-pill::after { content: ''; position: absolute; inset: -8px 0; }
  .period-pill:hover { color: var(--ink-0); background: var(--fill-hover); }
  .period-pill.active {
    color: var(--ink-0);
    background: var(--bg-3);
    box-shadow: 0 1px 0 var(--edge) inset;
  }

  /* ── Open sections — the header carries the hairline rule. ── */
  .sect { padding: var(--s-3) 0; display: flex; flex-direction: column; gap: var(--s-3); }
  .sect-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-2) var(--s-3);
    flex-wrap: wrap;
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
  }
  .sect-head h4 {
    margin: 0;
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-1);
  }
  .sect-meta { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); }
  .dim { color: var(--ink-3); font-size: var(--t-xs); margin: 0; line-height: 1.5; }
  /* Basis statements — what the numbers above are actually counting, and on
     what footing. Quiet by design: there when you ask, invisible when you don't. */
  .basis {
    margin: 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.55;
    max-width: 74ch;
  }
  .basis strong { color: var(--ink-1); font-weight: 600; }
  /* Sub-head — a second rung inside one section, so two lists can share a
     header without either pretending to be a new section. */
  .sub-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-2) var(--s-3);
    flex-wrap: wrap;
  }
  .sub-head h5 {
    margin: 0;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
  }

  /* Delta readout — tone lives here and nowhere else in a stat cell. */
  .tr { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--ink-2); }
  .tr[data-tone="green"] { color: var(--ink-1); }
  .tr[data-tone="red"] { color: var(--ink-0); font-weight: 600; }

  /* ── Quiet hairline-topped footnote line — one sentence of attribution. ── */
  .foot-line {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
  }
  .fl-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--amber); align-self: center; flex: none; }
  .fl-dot[data-tone="cobalt"] { background: var(--cwc-cobalt); }
  .fl-dot[data-tone="red"]    { background: var(--negative); }
  .foot-line strong {
    font-family: var(--font-display);
    font-weight: 600;
    letter-spacing: -.008em;
    color: var(--ink-0);
  }
  .fl-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ── Movers ledger — unboxed hairline rows, ink numbers, one tone column. ── */
  .mv-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .mv-row {
    display: grid;
    grid-template-columns: minmax(90px, 1.2fr) 1fr 1fr 1fr;
    gap: var(--s-3);
    align-items: baseline;
    padding: 8px 4px;
    font-size: var(--t-sm);
  }
  .mv-row + .mv-row { border-top: 1px solid var(--line); }
  .mv-row span + span { text-align: right; }
  .mv-head { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); padding: 4px; }
  .mv-name {
    font-size: var(--t-label); font-weight: 500; color: var(--ink-2); text-transform: capitalize;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .mv-row:not(.mv-head) .num { font-weight: 600; color: var(--ink-1); }
  .mv-prev { color: var(--ink-2); }
  /* Job count rides its amount as a small superscript-weight figure — a whole
     column for two digits would out-shout the money beside it. */
  .mv-n { margin-left: 6px; font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .mv-n::before { content: '×'; margin-right: 1px; }

  /* ── The P&L as a statement — hairline lines, the foot under a full rule.
        Amount and share are fixed columns so the minus signs and the
        percentages each stack down one edge. ── */
  .pl { margin: 0; display: flex; flex-direction: column; max-width: 520px; }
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
  .pl-amt { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); text-align: right; white-space: nowrap; }
  .pl-share { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); text-align: right; white-space: nowrap; }
  .pl-foot { border-top: 1px solid var(--line-2); padding-top: 11px; }
  .pl-foot dt { color: var(--ink-0); font-weight: 600; }
  .pl-foot .pl-amt {
    font-family: var(--font-display);
    font-size: var(--t-md);
    letter-spacing: -.008em;
    color: var(--ink-0);
  }

  /* ── Open stat rows — hairline-separated cells, ink numbers. ── */
  .stat-row { display: grid; gap: var(--s-4); }
  .stat-row.stat-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .stat-row.stat-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .stat-row.stat-5 { grid-template-columns: repeat(5, minmax(0, 1fr)); }
  /* Four money figures across, each carrying a delta line — one display size
     down so the comparison text never crowds the number it belongs to. */
  .stat-row.stat-4 .st-value { font-size: var(--t-md); }
  /* Five money figures across — one display size down so they never crowd. */
  .stat-row.stat-5 .st-value { font-size: var(--t-md); }
  .stat-cell {
    min-width: 0;
    border-left: 1px solid var(--line);
    padding-left: var(--s-4);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .stat-cell:first-child { border-left: none; padding-left: 0; }
  .st-label { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; }
  .st-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 6px; vertical-align: middle; }
  .sd-amber { background: var(--amber); }
  .st-value {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -.008em;
    line-height: 1.05;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
  }
  .st-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ── Ranked lists — unboxed rows, single hairline between. ──
     These rows used to carry a cobalt fill-bar between the name and the
     figures (width = share of the total, or of the biggest row). The order
     already ranks them and the share is now printed, so the bar is gone and
     the row is a ledger line: name takes the room, every figure after it is
     a fixed right-aligned column so the numbers stack down the page. */
  .bar-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .bar-list li + li { border-top: 1px solid var(--line); }
  .bar-row {
    display: flex;
    align-items: baseline;
    gap: var(--s-3);
    padding: 12px 4px;
    min-height: 44px;
    box-sizing: border-box;
  }
  /* Clickable variant — same row, now a real control. Hover wash + nudge is
     the only chrome, matching every other drill-through row in the app. */
  .bar-row.is-link {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    border-radius: var(--r-sm);
    transition: background var(--d-fast) var(--ease-out);
  }
  /* No hover slide - same rule as SalesDrill's and OwnerDrill's money rows:
     a tabular column that shifts under the cursor stops being a column. The
     fill is the one shared hover token, not a private literal. */
  .bar-row.is-link:hover { background: var(--fill-hover); }
  .bar-row.is-link:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  /* Rank is ink. The first place used to be cobalt — a coloured number, and
     position 1 at the top of a ranked list says "first" on its own. */
  .br-rank { flex: 0 0 18px; font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); text-align: center; font-variant-numeric: tabular-nums; }
  .br-name {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-transform: capitalize;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .br-count { flex: none; min-width: 60px; text-align: right; font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; white-space: nowrap; }
  .br-cut { flex: none; min-width: 88px; text-align: right; font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; white-space: nowrap; font-variant-numeric: tabular-nums; }
  /* The job-profit decision column (margin % / $ per hour) — one step brighter
     than the meta text, because it IS the row's point. */
  .br-cut.gp-key { color: var(--ink-1); font-weight: 600; }
  .br-share { flex: none; width: 38px; text-align: right; font-size: var(--t-label); font-weight: 600; color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .br-amt { flex: none; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); text-align: right; min-width: 78px; font-variant-numeric: tabular-nums; }

  /* ── Tax receipt — hairline rows, ink totals (green only lives on money
        semantics elsewhere; the taxable line is emphasis, not celebration). ── */
  /* HST quarters — the filing ledger. Four hairline rows, the live quarter
     carrying a cobalt rail. Three-zone: identity | facts | amount. */
  .qtr-list { list-style: none; margin: 0; padding: 0; }
  .qtr {
    display: grid;
    grid-template-columns: minmax(0, auto) minmax(0, 1fr) auto auto;
    align-items: baseline;
    gap: var(--s-3);
    padding: 11px 0 11px var(--s-3);
    border-top: 1px solid var(--line);
    border-left: 2px solid transparent;
  }
  .qtr:first-child { border-top: none; }
  /* The live quarter is named by its "current" word, in ink. It also carried a
     2px cobalt rail down its left edge and a cobalt tag — the same fact said in
     two colours. The transparent rail stays on every row so nothing shifts. */
  .qtr.empty .qtr-amt, .qtr.empty .qtr-meta { color: var(--ink-4); }
  .qtr-id { display: inline-flex; align-items: baseline; gap: var(--s-2); min-width: 0; white-space: nowrap; }
  .qtr-label { font-weight: 600; color: var(--ink-0); }
  .qtr-span { font-size: var(--t-xs); color: var(--ink-3); }
  .qtr-meta {
    font-size: var(--t-sm); color: var(--ink-3);
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .qtr-amt { font-weight: 600; color: var(--ink-0); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .qtr-tag {
    font-size: var(--t-xs); font-weight: 600; color: var(--ink-1);
    white-space: nowrap;
  }
  .qtr-tag.done { color: var(--ink-4); }
  .qtr-foot {
    display: flex; align-items: center; justify-content: space-between;
    gap: var(--s-4); flex-wrap: wrap; margin-top: var(--s-4);
  }
  .qtr-foot .dim { flex: 1 1 320px; min-width: 0; }
  @media (max-width: 720px) {
    .qtr { grid-template-columns: minmax(0, 1fr) auto; row-gap: 2px; }
    .qtr-meta { grid-column: 1; grid-row: 2; }
    .qtr-amt { grid-column: 2; grid-row: 1; }
    .qtr-tag { grid-column: 2; grid-row: 2; text-align: right; }
    .qtr-foot :global(button) { width: 100%; min-height: 44px; }
  }

  .tax-kv { display: grid; grid-template-columns: 1fr auto; gap: 0 var(--s-4); margin: 0; }
  .tax-kv dt, .tax-kv dd { padding: 9px 0; border-top: 1px solid var(--line); }
  .tax-kv dt:first-of-type, .tax-kv dd:first-of-type { border-top: none; }
  .tax-kv dt { font-size: var(--t-label); font-weight: 500; color: var(--ink-2); align-self: center; }
  .tax-kv dd { margin: 0; font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); text-align: right; }
  .tax-kv dt.strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .tax-kv dd.strong {
    font-family: var(--font-display);
    font-size: var(--t-md);
    letter-spacing: -.008em;
    color: var(--ink-0);
  }

  /* ── Responsive ── */
  @media (max-width: 720px) {
    .stat-row.stat-3, .stat-row.stat-4, .stat-row.stat-5 { grid-template-columns: 1fr 1fr; }
    .stat-cell { border-left: none; padding-left: 0; }
    /* Movers ledger: drop the prior column, keep service → now → change. */
    .mv-row { grid-template-columns: minmax(80px, 1.2fr) 1fr 1fr; }
    .mv-prev { display: none; }
    .fl-sub { flex-basis: 100%; }
    /* Ranked rows on a phone: name, count, share, amount. The crew "paid"
       column goes (it is one tap away in the pay drill the row opens) and
       the count gives up its reserved width so the name keeps the room. */
    .br-cut { display: none; }
    .br-count { min-width: 0; }
    /* Names wrap rather than ellipsis: at 375 the name gets ~157px and
       "Skylights + hard-to-reach glass" was losing half itself. The figures
       sit on the first line's baseline either way. */
    .br-name { white-space: normal; overflow-wrap: anywhere; line-height: 1.3; }
    /* Job-profit rows keep the DECISION column (margin / $-per-hour) on
       phones and drop the meta count instead — the rate is the row's point. */
    .bar-row.gp .br-count { display: none; }
    .bar-row.gp .br-cut { display: inline; }
    /* The 5-option switcher scrolls rather than wraps on phones. */
    .period-pills { max-width: 100%; overflow-x: auto; }
  }
  @media (max-width: 380px) {
    .stat-row.stat-3, .stat-row.stat-4, .stat-row.stat-5 { grid-template-columns: minmax(0, 1fr); }
  }
</style>
