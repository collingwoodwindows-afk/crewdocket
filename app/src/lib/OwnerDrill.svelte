<script>
  import { store } from './store.svelte.js';
  import { openInvoice, openCleaner, openClient } from './drills.svelte.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { money, todayISO, daysSince, invoiceDue, displayCleaner, toDateString } from './format.js';
  import { workerNoun } from './trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker  = $derived(workerNoun({ cap: true }));
  const worker  = $derived(workerNoun());
  import { computeOwnerStats, weeklyOwnerRevenue, weeklyOwnerProfit, ownerPayoutByCleaner, ownerRevenue, isJobPaid, isInvoicePaid, normCleaner, documentHstRate } from './pay.js';
  import { rollupByCrew } from './jobcost.js';
  // The synthetic day-block id shape has ONE owner. Hand-rolling '_comm_' here
  // is how project 1 quietly starts swallowing project 11.
  import { commPrefix, COMM_JOB_PREFIX } from './commercialLedger.js';
  import { downloadCsv } from './crewStatement.js';
  // White-label: the export's title row and filename resolve through
  // business.js rather than naming a business in this file.
  import { businessName, shortName, ownerName, ownerFirstName } from './business.js';
  import Modal, { isSheetViewport, watchSheetViewport } from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import DrillShell from './DrillShell.svelte';
  import PLStatement from './PLStatement.svelte';
  import ActivityFeed from './ActivityFeed.svelte';

  let { open = $bindable(false) } = $props();
  function close() { open = false; }

  const today = $derived(todayISO());
  const stats = $derived(computeOwnerStats(store.jobs, store.invoices, today, store.cleanerExtras, store.payoutRecords));
  const wRev  = $derived(weeklyOwnerRevenue(store.jobs, today));
  const wProf = $derived(weeklyOwnerProfit(store.jobs, today));
  const byCleaner = $derived(ownerPayoutByCleaner(store.jobs));
  // Week labels for the 12-bucket series (the weekly ledger + best-week
  // callout). These have to match how pay.js ACTUALLY buckets:
  // `weekIdx = 11 - floor(daysSince(job.date) / 7)`, i.e. rolling 7-day
  // windows anchored on TODAY. The old version anchored the labels on the
  // most recent Monday, which slid every label by up to 6 days — a row
  // could read "May 11" while holding jobs from May 5. Anchor on today.
  const weekLabels = $derived.by(() => {
    if (!wRev?.length) return [];
    const t0 = new Date(today + 'T12:00:00').getTime();
    const out = [];
    for (let i = wRev.length - 1; i >= 0; i--) {
      if (i === 0) { out.push('Last 7 days'); continue; }
      const w = new Date(t0 - i * 7 * 86_400_000);
      out.push(w.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }));
    }
    return out;
  });
  // What the 12-week series actually spans, stated rather than implied.
  const weekSpan = $derived.by(() => {
    const t0 = new Date(today + 'T12:00:00').getTime();
    const from = new Date(t0 - 83 * 86_400_000);   // 12 buckets × 7 days − 1
    return from.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })
      + ' → today';
  });

  // ─── Period over period, off the SAME arrays the weekly ledger lists ───
  // wRev / wProf are pay.js's twelve rolling 7-day buckets anchored on today
  // (bucket 11 = today−6…today, bucket 0 = 77–83 days ago). Future-dated work
  // falls out of range and is dropped, so EVERY bucket holds a full seven
  // elapsed days — four of them against the four before them is a real
  // like-for-like 28-day comparison, not a part-period against a whole one.
  //
  // Sharing pay.js's arrays rather than re-bucketing here is the point: the
  // delta and the week rows on the P&L tab can never tell different stories.
  const trailing = $derived.by(() => {
    const seg = (arr, a, b) => (arr || []).slice(a, b).reduce((s, v) => s + (Number(v) || 0), 0);
    const revNow   = seg(wRev, 8, 12),  revPrev  = seg(wRev, 4, 8);
    const profNow  = seg(wProf, 8, 12), profPrev = seg(wProf, 4, 8);
    // A percentage against a zero (or negative) base is not a fact — it is a
    // division by nothing dressed up as growth. null renders as "no baseline".
    const pct = (now, prev) => prev > 0 ? Math.round(((now - prev) / prev) * 100) : null;
    return {
      revNow, revPrev, revDelta: revNow - revPrev, revPct: pct(revNow, revPrev),
      profNow, profPrev, profDelta: profNow - profPrev, profPct: pct(profNow, profPrev),
      marginNow:  revNow  > 0 ? Math.round((profNow  / revNow)  * 100) : null,
      marginPrev: revPrev > 0 ? Math.round((profPrev / revPrev) * 100) : null,
      hasBase: revPrev > 0 || profPrev !== 0
    };
  });
  const trendTone = (d) => d > 0 ? 'green' : d < 0 ? 'red' : 'neutral';

  // ─── "What changed" — the delta, decomposed ───
  // A profit delta with no attribution is half a fact: profit can fall because
  // less came in OR because more went out, and those are opposite decisions.
  // weeklyOwnerProfit is revenue − crew cut − sales commission per bucket, so
  // (rev − prof) over the same buckets IS the payroll line for that window.
  // Nothing new is computed: both terms are sums of pay.js's own arrays, and
  // revDelta + (−costDelta) reconciles to profDelta exactly.
  const changed = $derived.by(() => {
    const costNow  = Math.round((trailing.revNow  - trailing.profNow)  * 100) / 100;
    const costPrev = Math.round((trailing.revPrev - trailing.profPrev) * 100) / 100;
    return {
      costNow, costPrev,
      costDelta: Math.round((costNow - costPrev) * 100) / 100,
      shareNow:  trailing.revNow  > 0 ? Math.round((costNow  / trailing.revNow)  * 100) : null,
      sharePrev: trailing.revPrev > 0 ? Math.round((costPrev / trailing.revPrev) * 100) : null,
      // Which side of the equation moved the profit number more. Ties read as
      // revenue, because a revenue swing is the one an owner acts on first.
      driver: Math.abs(trailing.revDelta) >= Math.abs(costNow - costPrev) ? 'revenue' : 'cost'
    };
  });

  // ─── Week facts — what the old 12-week lines answered, as numbers ───
  // Same pay.js buckets: index 11 = the last 7 days, 10 = the 7 before.
  // `total` sums ALL twelve buckets — the old section meta printed
  // trailing.revNow + revPrev (8 buckets) under a "12 weeks" header, so the
  // header and its own meta disagreed by a month of trading. One derivation
  // now feeds the header, the facts, and the ledger beneath them.
  const wkFacts = $derived.by(() => {
    const facts = (arr) => {
      const a = (arr || []).map(v => Number(v) || 0);
      const now = a[11] ?? 0, prev = a[10] ?? 0;
      let bestIdx = 0;
      for (let i = 1; i < a.length; i++) if (a[i] > a[bestIdx]) bestIdx = i;
      return {
        now, prev, delta: now - prev,
        avg4: Math.round(a.slice(8).reduce((s, v) => s + v, 0) / 4),
        best: a[bestIdx] ?? 0, bestIdx,
        total: a.reduce((s, v) => s + v, 0)
      };
    };
    return { rev: facts(wRev), prof: facts(wProf) };
  });

  // Margin, guarded. `profit / Math.max(1, revenue)` reads as a plausible
  // percentage when revenue is 0 but bonuses aren't — e.g. −$400 of bonuses
  // with no collected revenue printed "-40000% margin". No revenue, no margin.
  const marginPct = $derived(
    stats.revenueCollected > 0
      ? Math.round((stats.profitCollected / stats.revenueCollected) * 100)
      : 0
  );

  let tab = $state('money');

  // Outstanding AR (unpaid invoices, sorted by age).
  // Resolve client + cleaner up front so the row template stays declarative —
  // and Sam can see WHO did the work alongside which client owes. The cleaner
  // is pulled from inv.jobId (single-job invoices are the only shape we ship).
  const arOpen = $derived.by(() => {
    // O(1) lookups — built once per recompute instead of a find() per invoice.
    const jobById = new Map(store.jobs.map(j => [j.id, j]));
    const clientById = new Map(store.clients.map(c => [c.id, c]));
    const commPrefixes = (store.commercialJobs || []).map(p => [commPrefix(p.id), p]);
    return store.invoices
      .filter(i => !isInvoicePaid(i))
      .map(i => {
        const job = i.jobId ? jobById.get(i.jobId) || null : null;
        const client = clientById.get(i.clientId);
        const jobClient = job?.clientId ? clientById.get(job.clientId) : null;
        // Commercial-job invoices have jobId like "_comm_1_4_0" — match
        // against commercialJobs by the embedded project id so the AR row
        // shows the project name instead of a bare "Client" label.
        const commProj = i.jobId && String(i.jobId).startsWith(COMM_JOB_PREFIX)
          ? (commPrefixes.find(([pre]) => String(i.jobId).startsWith(pre))?.[1] || null)
          : null;
        return {
          ...i,
          _age: i.date ? daysSince(i.date) : 0,
          // ONE due figure per invoice, computed the way computeOwnerStats
          // computes arOpenTotal: invoiceDue(i, documentHstRate(i)). The aging
          // buckets and the row amounts both read this field, so the three
          // AR numbers on this tab — headline, buckets, rows — are the same
          // arithmetic and cannot drift. Before, the headline grossed up at the
          // invoice's own stamped rate while the buckets and rows grossed up at
          // the compiled 13%; identical against today's data and silently
          // divergent the moment a single invoice carries another rate.
          _due: invoiceDue(i, documentHstRate(i)),
          _clientName: client?.name
            || jobClient?.name
            || i.clientName
            || i.to
            || commProj?.clientName
            || commProj?.contactCompany
            || commProj?.projectName
            || 'Client',
          _cleaner: job?.cleaner || ''
        };
      })
      .sort((a, b) => b._age - a._age);
  });

  // Pipeline by week (next 8 weeks).
  // Uses ownerRevenue(j), NOT raw j.total — the "Lifetime booked work" block
  // in this same tab reads stats.revenueBookedTotal, which is ownerRevenue-
  // based. Summing gross here meant the 8-week bars and the lifetime totals
  // beneath them were denominated differently on any Dazzle week.
  //
  // The eight buckets are a WINDOW, not the whole book. Work scheduled beyond
  // week 8 used to hit `wIdx >= 8` and vanish with nothing on screen saying so,
  // which made a full autumn of commercial bookings read as an empty pipeline.
  // It is now collected into an explicit `beyond` tail that the section renders.
  const pipeline = $derived.by(() => {
    const today0 = new Date(today + 'T12:00:00');
    const buckets = new Array(8).fill(0).map((_, i) => ({ idx: i, label: '', total: 0, count: 0, paidCount: 0 }));
    const beyond = { total: 0, count: 0, firstDate: '' };
    for (const j of store.jobs) {
      if (!j.date) continue;
      const jd = new Date(j.date + 'T12:00:00');
      const dayDiff = Math.floor((jd - today0) / 86_400_000);
      if (dayDiff < 0) continue;
      const wIdx = Math.floor(dayDiff / 7);
      if (wIdx >= 8) {
        beyond.total += ownerRevenue(j);
        beyond.count += 1;
        if (!beyond.firstDate || j.date < beyond.firstDate) beyond.firstDate = j.date;
        continue;
      }
      const b = buckets[wIdx];
      b.total += ownerRevenue(j);
      b.count += 1;
      if (isJobPaid(j)) b.paidCount += 1;
    }
    // Label each week
    for (let i = 0; i < 8; i++) {
      const start = new Date(today0); start.setDate(start.getDate() + i * 7);
      buckets[i].label = i === 0 ? 'This week' : i === 1 ? 'Next week' : start.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
    }
    const windowTotal = buckets.reduce((s, b) => s + b.total, 0);
    const windowCount = buckets.reduce((s, b) => s + b.count, 0);
    return { buckets, beyond, windowTotal, windowCount };
  });

  // Aging on the open book. Per-row ages already ride each AR row, but the
  // number an owner acts on is the aggregate — how much has slipped past 30
  // and 60 days. Reads each row's `_due`, so the three buckets sum EXACTLY to
  // stats.arOpenTotal in the header above them.
  const arAging = $derived.by(() => {
    const b = { fresh: 0, mid: 0, old: 0, oldCount: 0, over60: 0, over60Count: 0, total: 0 };
    for (const i of arOpen) {
      const due = i._due;
      b.total += due;
      if (i._age > 30) { b.old += due; b.oldCount += 1; if (i._age > 60) { b.over60 += due; b.over60Count += 1; } }
      else if (i._age > 14) b.mid += due;
      else b.fresh += due;
    }
    return b;
  });

  // ─── Who to chase first ───
  // Aging says HOW OLD the book is; it never says WHO. Collections is a
  // per-customer job — three $400 invoices from one client is one phone call,
  // not three — so the open book is also rolled up by client, biggest balance
  // first. Reads each row's `_due`, the same field the aging buckets and the
  // headline read, so these balances sum to stats.arOpenTotal as well.
  const arByClient = $derived.by(() => {
    const m = new Map();
    for (const i of arOpen) {
      // Invoices with no clientId (legacy / commercial) still group by the
      // resolved name rather than collapsing into one nameless bucket.
      const gk = i.clientId != null ? 'id:' + i.clientId : 'nm:' + i._clientName;
      let r = m.get(gk);
      if (!r) {
        r = { gk, clientId: i.clientId ?? null, name: i._clientName, total: 0, count: 0, oldest: 0 };
        m.set(gk, r);
      }
      r.total += i._due;
      r.count += 1;
      if (i._age > r.oldest) r.oldest = i._age;
    }
    return Array.from(m.values()).sort((a, b) => b.total - a.total);
  });
  const AR_CLIENT_CAP = 8;
  const arTopShare = $derived.by(() => {
    const top = arByClient.slice(0, AR_CLIENT_CAP).reduce((s, r) => s + r.total, 0);
    return stats.arOpenTotal > 0 ? Math.round((top / stats.arOpenTotal) * 100) : null;
  });

  // ─── How fast the book actually turns into money ───
  // Not a money figure — a DAYS figure, measured off the invoice's own dates:
  // issued (inv.date) → paid (inv.paidAt). It answers the question the aging
  // buckets can't: are customers paying faster or slower than they used to.
  // Spans that are negative (paid before issue — a stamping artifact) or
  // longer than a year are discarded rather than dragging an average.
  const collection = $derived.by(() => {
    const spans = [];
    for (const i of store.invoices) {
      if (!isInvoicePaid(i)) continue;
      const paid = toDateString(i.paidAt);
      if (!paid || !i.date) continue;
      const days = Math.round(
        (new Date(paid + 'T12:00:00').getTime() - new Date(String(i.date) + 'T12:00:00').getTime()) / 86_400_000
      );
      if (!Number.isFinite(days) || days < 0 || days > 365) continue;
      spans.push({ days, paid });
    }
    if (spans.length === 0) return { n: 0, avg: null, median: null, recentAvg: null, priorAvg: null, sameDay: 0 };
    const mean = (arr) => arr.length ? Math.round(arr.reduce((s, v) => s + v, 0) / arr.length) : null;
    const all = spans.map(s => s.days).sort((a, b) => a - b);
    // Local-calendar cutoffs. toISOString() would shift the boundary by the
    // machine's UTC offset, which can move a payment across the 90-day line.
    const backISO = (n) => {
      const d = new Date(today + 'T12:00:00');
      d.setDate(d.getDate() - n);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };
    const cut90  = backISO(90);
    const cut180 = backISO(180);
    const recent = spans.filter(s => s.paid >= cut90).map(s => s.days);
    const prior  = spans.filter(s => s.paid >= cut180 && s.paid < cut90).map(s => s.days);
    return {
      n: spans.length,
      avg: mean(all),
      median: all[Math.floor(all.length / 2)],
      recentAvg: recent.length >= 3 ? mean(recent) : null,
      priorAvg:  prior.length  >= 3 ? mean(prior)  : null,
      recentN: recent.length,
      priorN: prior.length,
      sameDay: all.filter(d => d === 0).length
    };
  });

  // ─── Lifetime contribution by crew member ───
  // ownerPayoutByCleaner answers "what do I pay them". rollupByCrew answers
  // the other half — what the business KEEPS on the work they did — and it is
  // already computed by jobcost.js off the same pay.js primitives (owner
  // revenue − crew cost − sales commission, owner-run labour at $0). Indexed
  // by normCleaner so it can be joined onto the payout rows below, whose keys
  // are the raw lowercased cleaner strings.
  const crewProfit = $derived(rollupByCrew(store.jobs));
  const crewProfitTotal = $derived(crewProfit.reduce((s, r) => s + r.grossProfit, 0));
  const payrollTotal = $derived(byCleaner.reduce((s, r) => s + r.total, 0));

  // ─── Unassigned work in the booked window ───
  // Money on the calendar with nobody's name on it is the one pipeline number
  // that is also a to-do. Same ownerRevenue denomination as the bars above it.
  const pipelineUnassigned = $derived.by(() => {
    const today0 = new Date(today + 'T12:00:00');
    let total = 0, count = 0, firstDate = '';
    for (const j of store.jobs) {
      if (!j.date) continue;
      if (String(j.cleaner || '').trim()) continue;
      const dayDiff = Math.floor((new Date(j.date + 'T12:00:00') - today0) / 86_400_000);
      if (dayDiff < 0 || dayDiff >= 56) continue;
      total += ownerRevenue(j);
      count += 1;
      if (!firstDate || j.date < firstDate) firstDate = j.date;
    }
    return { total, count, firstDate };
  });

  // A brand-new business has no jobs at all. Every panel below would render a
  // wall of $0 and read as a broken cockpit rather than an empty one.
  const noData = $derived(store.jobs.length === 0 && store.invoices.length === 0);

  // ─── Take the numbers with you ───
  // Two exports, both off the derivations above so a file can never disagree
  // with the screen it came from: a plain-text snapshot for a text/email, and
  // the open book as a collections worksheet.
  async function copySummary() {
    const L = [
      `Owner snapshot · ${today}`,
      '',
      `LIFETIME (cash basis, ${stats.counts.donePaid} jobs paid)`,
      `Revenue collected   ${money(stats.revenueCollected)}`,
      // Column-aligned plain text. 19 is where the other rows put their sign,
      // and "Cleaner pay" is 11 characters — so with the shipped word this line
      // is byte-identical to what it was, and a longer trade word pushes the
      // column instead of overlapping it.
      `${Worker} pay${' '.repeat(Math.max(1, 15 - Worker.length))}−${money(stats.cleanerPayoutPaid)}`
    ];
    if (stats.salesCommissionsCollected > 0) L.push(`Sales commissions  −${money(stats.salesCommissionsCollected)}`);
    if (stats.bonusesNet !== 0) L.push(`Bonuses            ${stats.bonusesNet > 0 ? '−' : '+'}${money(Math.abs(stats.bonusesNet))}`);
    L.push(`Net kept            ${money(stats.profitCollected)}  (${marginPct}% margin)`);
    L.push('');
    L.push('LAST 28 DAYS vs THE 28 BEFORE');
    L.push(`Revenue  ${money(trailing.revNow)} vs ${money(trailing.revPrev)} (${trailing.revDelta >= 0 ? '+' : '−'}${money(Math.abs(trailing.revDelta))})`);
    L.push(`Profit   ${money(trailing.profNow)} vs ${money(trailing.profPrev)} (${trailing.profDelta >= 0 ? '+' : '−'}${money(Math.abs(trailing.profDelta))})`);
    L.push('');
    L.push(`OPEN AR  ${money(stats.arOpenTotal)} across ${stats.arOpenCount} invoice(s)`);
    L.push(`0–14d ${money(arAging.fresh)} · 15–30d ${money(arAging.mid)} · over 30d ${money(arAging.old)}`);
    if (arByClient[0]) L.push(`Biggest balance: ${arByClient[0].name} ${money(arByClient[0].total)} (oldest ${arByClient[0].oldest}d)`);
    try {
      await navigator.clipboard.writeText(L.join('\n'));
      toast.success('Owner snapshot copied');
    } catch (e) {
      toast.error(actionFailed('copy the owner snapshot', e));
    }
  }

  function exportAR() {
    const esc = (v) => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const n2 = (v) => (Math.round((Number(v) || 0) * 100) / 100).toFixed(2);
    const L = [];
    L.push([businessName() + ' — open accounts receivable'].map(esc).join(','));
    L.push(['Generated', today].map(esc).join(','));
    L.push(['Open invoices', stats.arOpenCount, 'Total due', n2(stats.arOpenTotal)].map(esc).join(','));
    L.push('');
    L.push(['Invoice', 'Issued', 'AgeDays', 'Bucket', 'Client', Worker, 'AmountDue'].map(esc).join(','));
    for (const i of arOpen) {
      L.push([
        i.id != null ? '#' + i.id : '',
        i.date || '',
        i._age,
        i._age > 60 ? 'over 60' : i._age > 30 ? '31–60' : i._age > 14 ? '15–30' : '0–14',
        i._clientName,
        i._cleaner ? displayCleaner(i._cleaner) : '',
        n2(i._due)
      ].map(esc).join(','));
    }
    L.push('');
    L.push(['TOTAL', '', '', '', '', '', n2(arAging.total)].map(esc).join(','));
    L.push('');
    L.push(['BY CLIENT'].map(esc).join(','));
    L.push(['Client', 'Invoices', 'OldestDays', 'Balance'].map(esc).join(','));
    for (const r of arByClient) L.push([r.name, r.count, r.oldest, n2(r.total)].map(esc).join(','));
    const slug = (shortName() || businessName() || 'open').replace(/[^A-Za-z0-9]+/g, '-');
    if (downloadCsv(slug + '-open-AR-' + today + '.csv', L.join('\r\n'))) {
      toast.success(`${stats.arOpenCount} open invoice${stats.arOpenCount === 1 ? '' : 's'} exported`);
    } else {
      toast.error('Could not build the file — try again');
    }
  }

  // The AR list renders at most AR_CAP rows. It used to slice silently under a
  // header that announced the FULL count and the FULL dollar total, so an
  // owner with 70 open invoices read "$41,200 outstanding", counted 60 rows,
  // and had no way to learn that ten invoices were missing. Cap what renders,
  // then state exactly what the cap hid.
  const AR_CAP = 60;
  const arShown  = $derived(arOpen.slice(0, AR_CAP));
  const arHidden = $derived.by(() => {
    const rest = arOpen.slice(AR_CAP);
    return { count: rest.length, total: rest.reduce((s, i) => s + i._due, 0) };
  });

  // Activity feed: recent paid + done events sorted desc.
  // Amounts are ownerRevenue, not raw total — a "$200 cash collected" line on
  // a Dazzle house Sam only bills $120 for is a number he never sees.
  const events = $derived.by(() => {
    const clientById = new Map(store.clients.map(c => [c.id, c]));
    const out = [];
    for (const j of store.jobs) {
      if (j.paidAt) {
        const c = clientById.get(j.clientId);
        out.push({ at: j.paidAt, label: 'Cash collected · ' + money(ownerRevenue(j)), sub: (c?.name || 'Client') + (j.payMethod ? ' · ' + j.payMethod : ''), tone: 'green' });
      } else if (j.completedAt) {
        const c = clientById.get(j.clientId);
        out.push({ at: j.completedAt, label: 'Job done · ' + money(ownerRevenue(j)), sub: c?.name || 'Client', tone: 'violet' });
      }
    }
    // Sort newest-first BEFORE slicing — `at` is ISO, string compare works.
    // (Previously unsorted, so the 60 kept were store-order, not recent.)
    out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { rows: out.slice(0, 60), total: out.length };
  });

  // (The lifetime P&L's segmented-bar widths — plSegs / plAria — are gone
  // with the bar; PLStatement prints the same lines and their shares.)

  // ownerPayoutByCleaner includes Sam. The P&L cleaner-pay line deliberately
  // does NOT (owner labour stays in the company), so the crew bars sum higher
  // than the cost line above them. Rather than hide Sam — his workload is
  // real information — the tab says so in a footnote when he's in the list.
  const samCrewRow = $derived(byCleaner.find(r => normCleaner(r.key) === 'sam') || null);
  // WHOSE BOOK THIS IS. The owner's name is RESOLVED here, never spelled in
  // the prose below: on a white-label build "Sam's share of the gross" is a
  // stranger's first name sitting in the operator's own P&L. `normCleaner`
  // still folds 'Me (Owner)' to the canonical 'sam' KEY — that is an internal
  // identifier, not a person, and it is not what a reader sees.
  const ownerLabel = $derived(ownerName() || ownerFirstName() || 'Owner');
  const ownerPoss = $derived(ownerFirstName() ? ownerFirstName() + "'s" : "the owner's");

  // The sheet signal DrillShell hoists the primary row on. On a phone that row
  // becomes the footer, where every child gets an equal share of one line —
  // so only commits ride it; the rest renders in the body.
  let sheetPhone = $state(false);
  $effect(() => {
    sheetPhone = isSheetViewport();
    return watchSheetViewport((v) => { sheetPhone = v; });
  });
</script>

<Modal bind:open title="" size="xl" onclose={close}>
  {#snippet children()}
    <DrillShell
      accent="violet"
      eyebrow="Owner · all-time view"
      title={ownerLabel}
      amount={money(stats.profitCollected)}
      amountSub="lifetime net profit"
      bind:active={tab}
      tabs={[
        { key: 'money',    label: 'Money' },
        { key: 'pnl',      label: 'P&L · 12wk' },
        { key: 'pipeline', label: 'Pipeline' },
        { key: 'crew',     label: 'By crew',  count: byCleaner.length },
        { key: 'ar',       label: 'AR open',  count: stats.arOpenCount },
        { key: 'activity', label: 'Activity' }
      ]}
    >
      {#snippet statusRow()}
        <!-- Quiet legend keys, not tinted chips — same hues as the P&L bar. -->
        <span class="key"><span class="key-dot kd-rev" aria-hidden="true"></span>Revenue collected <strong class="num mono">{money(stats.revenueCollected)}</strong></span>
        <span class="key"><span class="key-dot kd-cost" aria-hidden="true"></span>{Worker} pay <strong class="num mono">{money(stats.cleanerPayoutPaid)}</strong></span>
        {#if stats.salesCommissionsCollected > 0}
          <span class="key"><span class="key-dot kd-sales" aria-hidden="true"></span>Sales comm <strong class="num mono">{money(stats.salesCommissionsCollected)}</strong></span>
        {/if}
        {#if stats.bonusesNet !== 0}
          <span class="key"><span class="key-dot kd-bonus" aria-hidden="true"></span>Bonuses <strong class="num mono">{stats.bonusesNet >= 0 ? '+' : '−'}{money(Math.abs(stats.bonusesNet))}</strong></span>
        {/if}
      {/snippet}

      {#snippet primary()}
        <!-- These two jump to tabs. On a phone the tab row sits just above the
             content and the footer squeezed both to 108px with their labels cut
             ("Outstanding AR · $…"), so there the footer carries only Copy. -->
        {#if !sheetPhone}
          <Button variant="primary" size="md" onclick={() => tab = 'ar'}>
            {#snippet children()}Outstanding AR · {money(stats.arOpenTotal)}{/snippet}
          </Button>
          <Button variant="secondary" size="md" onclick={() => tab = 'crew'}>
            {#snippet children()}Crew payouts → {/snippet}
          </Button>
        {/if}
        <Button variant="ghost" size="md" onclick={copySummary}>
          {#snippet icon()}<Icon name="copy" size={14} />{/snippet}
          {#snippet children()}Copy snapshot{/snippet}
        </Button>
      {/snippet}

      {#snippet children()}
        {#if tab === 'money'}
          {#if noData}
            <!-- First run. Every panel below would render a wall of $0 and
                 read as broken rather than empty; say what is missing and
                 what fills it instead. -->
            <section class="sect">
              <div class="sect-head">
                <h4>Nothing to report yet</h4>
                <span class="sect-meta">no jobs, no invoices</span>
              </div>
              <p class="basis">
                This cockpit is computed entirely from work on the calendar and invoices on the
                book — it holds no separate numbers of its own. Schedule a job and mark it done,
                and the lifetime P&amp;L, the 28-day comparison, the weekly ledger and the pipeline
                all start filling in from that one record. Nothing here needs setting up first.
              </p>
            </section>
          {:else}
          <!-- ── The lifetime P&L as a statement (PLStatement) ── -->
          <section class="sect">
            <div class="sect-head">
              <h4>P&amp;L · lifetime</h4>
              <span class="sect-meta">cash basis · {stats.counts.donePaid} jobs paid · {marginPct}% margin</span>
            </div>
            {#if stats.revenueCollected > 0}
              <PLStatement
                top={{ label: 'Revenue collected', value: stats.revenueCollected }}
                lines={[
                  { label: Worker + ' pay', value: stats.cleanerPayoutPaid },
                  ...(stats.salesCommissionsCollected > 0 ? [{ label: 'Sales commissions', value: stats.salesCommissionsCollected }] : []),
                  ...(stats.bonusesNet !== 0 ? [{ label: 'Bonuses ' + (stats.bonusesNet > 0 ? 'paid' : 'recovered'), value: Math.abs(stats.bonusesNet), add: stats.bonusesNet < 0 }] : [])
                ]}
                foot={{ label: 'Net kept', value: stats.profitCollected }}
              />
            {:else}
              <p class="dim">No collected revenue yet.</p>
            {/if}
            <!-- Pipeline expense — a quiet hairline-topped footnote, not a box. -->
            <p class="foot-line">
              <span class="fl-dot" aria-hidden="true"></span>
              Crew payout pipeline
              <strong class="num mono">{money(stats.cleanerPayoutOwed)}</strong>
              <span class="fl-sub">{stats.counts.doneUnpaid} done · pays out when clients pay</span>
            </p>
            <p class="basis">
              Cash basis: a job enters this P&amp;L on the date it was worked, but only once the
              client has actually paid. Work that is finished and still unpaid sits in AR, not here.
              Contractor sub-jobs contribute {ownerPoss} share of the gross, not the contractor's list price.
            </p>
          </section>

          <!-- ── Am I trending up or down? ──
               Four full 7-day buckets against the four before them, read
               straight off the same arrays the P&L tab's ledger lists. -->
          <section class="sect">
            <div class="sect-head">
              <h4>Last 28 days vs the 28 before</h4>
              <span class="sect-meta">equal windows · cash basis</span>
            </div>
            {#if !trailing.hasBase}
              <p class="dim">Nothing collected in the prior 28 days, so there is no baseline to compare against — the figures below would divide by zero.</p>
              <div class="stat-row stat-3">
                <div class="stat-cell">
                  <span class="st-label">Revenue · last 28d</span>
                  <span class="st-value num mono">{money(trailing.revNow)}</span>
                  <span class="st-sub">no prior-period baseline</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Profit · last 28d</span>
                  <span class="st-value num mono">{money(trailing.profNow)}</span>
                  <span class="st-sub">before crew bonuses</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Margin</span>
                  <span class="st-value num mono">{trailing.marginNow == null ? '—' : trailing.marginNow + '%'}</span>
                  <span class="st-sub">profit ÷ revenue</span>
                </div>
              </div>
            {:else}
              <div class="stat-row stat-3">
                <div class="stat-cell">
                  <span class="st-label">Revenue collected</span>
                  <span class="st-value num mono">{money(trailing.revNow)}</span>
                  <span class="st-sub">
                    <span class="tr" data-tone={trendTone(trailing.revDelta)}>
                      {trailing.revDelta >= 0 ? '+' : '−'}{money(Math.abs(trailing.revDelta))}{#if trailing.revPct != null}&nbsp;· {trailing.revPct > 0 ? '+' : ''}{trailing.revPct}%{/if}
                    </span>
                    vs {money(trailing.revPrev)}
                  </span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Profit kept</span>
                  <span class="st-value num mono">{money(trailing.profNow)}</span>
                  <span class="st-sub">
                    <span class="tr" data-tone={trendTone(trailing.profDelta)}>
                      {trailing.profDelta >= 0 ? '+' : '−'}{money(Math.abs(trailing.profDelta))}{#if trailing.profPct != null}&nbsp;· {trailing.profPct > 0 ? '+' : ''}{trailing.profPct}%{/if}
                    </span>
                    vs {money(trailing.profPrev)}
                  </span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Margin</span>
                  <span class="st-value num mono">{trailing.marginNow == null ? '—' : trailing.marginNow + '%'}</span>
                  <span class="st-sub">
                    was {trailing.marginPrev == null ? '—' : trailing.marginPrev + '%'}
                  </span>
                </div>
              </div>
            {/if}
            {#if trailing.hasBase}
              <!-- The delta, attributed. Profit can fall because less came in
                   or because more went out; those are opposite decisions, and
                   the three figures above never say which happened. -->
              <p class="foot-line">
                <span class="fl-dot" data-tone={trailing.profDelta >= 0 ? 'cobalt' : 'red'} aria-hidden="true"></span>
                What changed
                <strong class="num mono">{trailing.profDelta >= 0 ? '+' : '−'}{money(Math.abs(trailing.profDelta))} profit</strong>
                <span class="fl-sub">
                  revenue {trailing.revDelta >= 0 ? 'up' : 'down'} {money(Math.abs(trailing.revDelta))},
                  crew + sales cost {changed.costDelta >= 0 ? 'up' : 'down'} {money(Math.abs(changed.costDelta))}
                  {#if changed.shareNow != null && changed.sharePrev != null}
                    · {changed.shareNow}% of revenue vs {changed.sharePrev}%
                  {/if}
                  · mostly a {changed.driver} move
                </span>
              </p>
            {/if}
            <p class="basis">
              Both windows are exactly 28 elapsed days, so this is a like-for-like read rather than a
              part-period against a whole one. Profit here is revenue − crew cut ({ownerPoss} own labour
              excluded) − sales commission; crew bonuses aren't attributable to a single week, so
              they sit in the lifetime P&amp;L above and not in this comparison. The week-by-week
              series behind these figures is listed on the P&amp;L · 12wk tab.
            </p>
          </section>

          <!-- ── Right now · open 4-stat row ── -->
          <section class="sect">
            <div class="sect-head">
              <h4>Right now</h4>
              <span class="sect-meta">today → month</span>
            </div>
            <div class="stat-row">
              <div class="stat-cell">
                <span class="st-label">Today</span>
                <span class="st-value num mono">{money(stats.revenueToday)}</span>
                <span class="st-sub">{stats.counts.todayDone} done</span>
              </div>
              <div class="stat-cell">
                <span class="st-label">This week</span>
                <span class="st-value num mono">{money(stats.revenueWeek)}</span>
                <span class="st-sub">{stats.counts.weekDone} done</span>
              </div>
              <div class="stat-cell">
                <span class="st-label">This month</span>
                <span class="st-value num mono">{money(stats.revenueMonth)}</span>
                <span class="st-sub num mono">{stats.counts.monthDone} done · {money(stats.profitMonth)} profit</span>
              </div>
              <div class="stat-cell">
                <span class="st-label"><span class="st-dot sd-red" aria-hidden="true"></span>AR open</span>
                <span class="st-value num mono">{money(stats.arOpenTotal)}</span>
                <span class="st-sub">{stats.arOpenCount} unpaid invoices</span>
              </div>
            </div>
          </section>
          {/if}
          <!-- No chart on this tab — or anywhere in this drill. The trend
               question has two homes, both numeric: the 28v28 comparison
               above, and the P&L · 12wk tab's week facts + labelled ledger. -->
        {/if}

        {#if tab === 'pnl'}
          <!-- The 12-week series as facts, not a line: this week against the
               one before it, the 4-week run rate, and the best week on record.
               Those are the questions a trend line gets asked; the ledger
               below holds the full labelled series for anyone who wants it. -->
          <div class="grid-2">
            <section class="sect">
              <div class="sect-head">
                <h4>Revenue collected · 12 weeks</h4>
                <span class="sect-meta num mono">{money(wkFacts.rev.total)} in window</span>
              </div>
              <div class="stat-row stat-2">
                <div class="stat-cell">
                  <span class="st-label">Last 7 days</span>
                  <span class="st-value num mono">{money(wkFacts.rev.now)}</span>
                  <span class="st-sub">
                    <span class="tr" data-tone={trendTone(wkFacts.rev.delta)}>{wkFacts.rev.delta >= 0 ? '+' : '−'}{money(Math.abs(wkFacts.rev.delta))}</span>
                    vs week before
                  </span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Week before</span>
                  <span class="st-value num mono">{money(wkFacts.rev.prev)}</span>
                  <span class="st-sub">the 7 days prior</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">4-week average</span>
                  <span class="st-value num mono">{money(wkFacts.rev.avg4)}</span>
                  <span class="st-sub">per 7 days · last 28</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Best week of 12</span>
                  <span class="st-value num mono">{money(wkFacts.rev.best)}</span>
                  <span class="st-sub">{weekLabels[wkFacts.rev.bestIdx] || '—'}</span>
                </div>
              </div>
            </section>
            <section class="sect">
              <div class="sect-head">
                <h4>Profit · 12 weeks</h4>
                <span class="sect-meta num mono">{money(wkFacts.prof.total)} in window</span>
              </div>
              <div class="stat-row stat-2">
                <div class="stat-cell">
                  <span class="st-label">Last 7 days</span>
                  <span class="st-value num mono">{money(wkFacts.prof.now)}</span>
                  <span class="st-sub">
                    <span class="tr" data-tone={trendTone(wkFacts.prof.delta)}>{wkFacts.prof.delta >= 0 ? '+' : '−'}{money(Math.abs(wkFacts.prof.delta))}</span>
                    vs week before
                  </span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Week before</span>
                  <span class="st-value num mono">{money(wkFacts.prof.prev)}</span>
                  <span class="st-sub">the 7 days prior</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">4-week average</span>
                  <span class="st-value num mono">{money(wkFacts.prof.avg4)}</span>
                  <span class="st-sub">per 7 days · last 28</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Best week of 12</span>
                  <span class="st-value num mono">{money(wkFacts.prof.best)}</span>
                  <span class="st-sub">{weekLabels[wkFacts.prof.bestIdx] || '—'}</span>
                </div>
              </div>
            </section>
          </div>
          <p class="basis">
            Twelve rolling 7-day buckets counted back from today ({weekSpan}), cash basis.
            Weekly profit is revenue − crew cut ({ownerPoss} own excluded) − sales commission; crew
            bonuses can't be attributed to a week, so lifetime net ({money(stats.profitCollected)})
            sits {money(stats.bonusesNet)} below the sum of the weeks below.
          </p>

          <!-- The "cuts" column is rev − profit, and weeklyOwnerProfit
               subtracts BOTH the cleaner cut and the sales commission. Calling
               that column "Cleaner cuts" overstated crew cost by Ian's take on
               any week he sold into. It's the whole payroll line. -->
          <section class="sect">
            <div class="sect-head">
              <h4>Weekly P&amp;L</h4>
              <span class="sect-meta">revenue − crew &amp; sales = profit</span>
            </div>
            <ul class="wk-list">
              <li class="wk-row wk-head" aria-hidden="true">
                <span>Week</span><span>Revenue</span><span class="wk-cut">Crew + sales</span><span>Profit</span>
              </li>
              {#each wRev as rev, i (i)}
                {@const profit = wProf[i] ?? 0}
                {@const cut = rev - profit}
                <li class="wk-row">
                  <span class="wk-label">{weekLabels[i] || (11 - i) + 'w ago'}</span>
                  <span class="mono num">{money(rev)}</span>
                  <span class="mono num wk-cut">− {money(cut)}</span>
                  <span class="mono num wk-net">{money(profit)}</span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if tab === 'pipeline'}
          <section class="sect">
            <div class="sect-head">
              <h4>Booked work · next 8 weeks</h4>
              <span class="sect-meta num mono">{money(pipeline.windowTotal)} across {pipeline.windowCount} job{pipeline.windowCount === 1 ? '' : 's'}</span>
            </div>
            {#if pipeline.windowCount === 0 && pipeline.beyond.count === 0}
              <p class="dim">Nothing on the books ahead of today. Anything you schedule shows up here.</p>
            {:else}
              <ul class="bar-list">
                {#each pipeline.buckets as b (b.idx)}
                  <li class="bar-row bar-static" class:now={b.idx === 0}>
                    <span class="br-name">{b.label}</span>
                    <span class="br-bar" aria-hidden="true"></span>
                    <span class="br-count">{b.count} job{b.count === 1 ? '' : 's'}{b.paidCount ? ` · ${b.paidCount} paid` : ''}</span>
                    <span class="br-amt num mono">{money(b.total)}</span>
                  </li>
                {/each}
              </ul>
            {/if}
            <!-- Everything past week 8 used to be dropped by the bucket loop
                 with nothing on screen admitting it. Stated, not silent. -->
            <p class="foot-line">
              <span class="fl-dot" data-tone="cobalt" aria-hidden="true"></span>
              Booked beyond 8 weeks
              <strong class="num mono">{money(pipeline.beyond.total)}</strong>
              <span class="fl-sub">
                {#if pipeline.beyond.count > 0}
                  {pipeline.beyond.count} job{pipeline.beyond.count === 1 ? '' : 's'}, first on {pipeline.beyond.firstDate} — outside the bars above
                {:else}
                  nothing scheduled past the window above
                {/if}
              </span>
            </p>
            <!-- Booked money with nobody's name on it. The only pipeline
                 figure that is also a to-do, so it gets its own line. -->
            <p class="foot-line">
              <span class="fl-dot" data-tone={pipelineUnassigned.count > 0 ? 'amber' : 'cobalt'} aria-hidden="true"></span>
              Unassigned in the window
              <strong class="num mono">{money(pipelineUnassigned.total)}</strong>
              <span class="fl-sub">
                {#if pipelineUnassigned.count > 0}
                  {pipelineUnassigned.count} job{pipelineUnassigned.count === 1 ? '' : 's'} with no crew member,
                  first on {pipelineUnassigned.firstDate} — already counted in the bars above
                {:else}
                  every booked job in the next 8 weeks has a crew member on it
                {/if}
              </span>
            </p>
            <p class="basis">
              Bars are equal 7-day buckets counted forward from today, and each one carries {ownerPoss}
              share of the job — a contractor sub-job contributes its split, not the contractor's
              list price, so these bars are denominated the same as the lifetime totals below.
            </p>
          </section>

          <section class="sect">
            <div class="sect-head">
              <h4>Lifetime booked work</h4>
              <span class="sect-meta">booked → done → collected</span>
            </div>
            <div class="stat-row stat-3">
              <div class="stat-cell">
                <span class="st-label">All booked</span>
                <span class="st-value num mono">{money(stats.revenueBookedTotal)}</span>
                <span class="st-sub">every job scheduled</span>
              </div>
              <div class="stat-cell">
                <span class="st-label">Done booked</span>
                <span class="st-value num mono">{money(stats.revenueDoneBooked)}</span>
                <span class="st-sub">{stats.counts.doneTotal} jobs completed</span>
              </div>
              <div class="stat-cell">
                <span class="st-label">Done &amp; collected</span>
                <span class="st-value num mono">{money(stats.revenueCollected)}</span>
                <span class="st-sub">{stats.counts.donePaid} jobs paid</span>
              </div>
            </div>
          </section>
        {/if}

        {#if tab === 'crew'}
          <section class="sect">
            <div class="sect-head">
              <h4>Payouts by crew member</h4>
              <span class="sect-meta num mono">{money(payrollTotal)} of cuts earned · ready + pipeline · largest first</span>
            </div>
            {#if byCleaner.length === 0}
              <p class="dim">
                No completed job carries a crew member's name yet, so there is nobody to pay. Assign
                a cleaner to a job and mark it done and their payout row appears here — and their
                own drill, ledger and statement come with it.
              </p>
            {:else}
              <ul class="bar-list">
                {#each byCleaner as r (r.key)}
                  <li>
                    <button class="bar-row crew" type="button" onclick={() => { close(); openCleaner(r.key); }} aria-label="Open {r.label} payout drill">
                      <span class="br-name">{r.label}</span>
                      <span class="br-bar" aria-hidden="true"></span>
                      <span class="br-part part-paid num mono">{money(r.paid)}</span>
                      <span class="br-part part-owed num mono">{money(r.owed)}</span>
                      <span class="br-amt num mono">{money(r.total)}</span>
                      <span class="br-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
                    </button>
                  </li>
                {/each}
              </ul>
              <p class="legend">
                <span class="lg-key">Figures: ready (client paid) · pipeline (client hasn't paid yet) · total</span>
                <span class="lg-hint">Click a row to open that {worker}'s full drill.</span>
              </p>
              {#if samCrewRow}
                <p class="foot-note">
                  The {money(samCrewRow.total)} on {ownerPoss} own rows is owner labour — it stays in the
                  company, so it is <em>not</em> in the {money(stats.cleanerPayoutTotal)}
                  cleaner-pay line on the Money tab. These bars will always sum higher by that amount.
                </p>
              {/if}
            {/if}
          </section>

          <!-- ── The other half of the crew question ──
               The bars above say what each person is PAID. This says what the
               business kept on the work they did — jobcost.js's rollupByCrew,
               which is owner revenue − crew cost − sales commission per job,
               owner-run labour at $0. Same pay.js primitives, opposite side of
               the same ledger, so the two sections can't contradict. -->
          {#if crewProfit.length > 0}
            <section class="sect">
              <div class="sect-head">
                <h4>What the business kept on their work</h4>
                <span class="sect-meta num mono">{money(crewProfitTotal)} gross profit · completed basis · best per hour first</span>
              </div>
              <ul class="bar-list">
                {#each crewProfit as r, i (r.key)}
                  <li>
                    {#if r.key === '_unassigned'}
                      <div class="bar-row has-rank">
                        <span class="br-rank" aria-hidden="true">{i + 1}</span>
                        <span class="br-name">{r.label}</span>
                        <span class="br-bar" aria-hidden="true"></span>
                        <span class="br-count">{r.count} job{r.count === 1 ? '' : 's'} · {money(r.revenue)}</span>
                        <span class="br-cut num mono">{r.profitPerHour != null ? `${money(r.profitPerHour)}/hr` : 'no timed jobs'}</span>
                        <span class="br-amt num mono">{money(r.grossProfit)}</span>
                      </div>
                    {:else}
                      <button class="bar-row has-rank is-link" type="button" onclick={() => { close(); openCleaner(r.key); }} aria-label="Open {r.label} payout drill">
                        <span class="br-rank" class:top={i === 0} aria-hidden="true">{i + 1}</span>
                        <span class="br-name">{r.label}{r.ownerRun ? ' · owner' : ''}</span>
                        <span class="br-bar" aria-hidden="true"></span>
                        <span class="br-count">{r.count} job{r.count === 1 ? '' : 's'} · {money(r.revenue)}</span>
                        <span class="br-cut num mono">{r.profitPerHour != null ? `${money(r.profitPerHour)}/hr` : 'no timed jobs'}</span>
                        <span class="br-amt num mono">{money(r.grossProfit)}</span>
                      </button>
                    {/if}
                  </li>
                {/each}
              </ul>
              <p class="basis">
                Completed work, paid or not — a crew member is judged on what they delivered, which
                is why these figures deliberately sit above the cash-basis P&amp;L on the Money tab.
                The per-hour column divides gross profit on TIMED jobs by their arrive→done hours,
                so a row with no time stamps reports a profit and no rate rather than a guess. Rows the
                owner worked count that labour at $0, making the per-hour the business's take, not a wage.
              </p>
            </section>
          {/if}
        {/if}

        {#if tab === 'ar'}
          <section class="sect">
            <div class="sect-head">
              <h4>Open accounts receivable · {stats.arOpenCount} invoice{stats.arOpenCount === 1 ? '' : 's'}</h4>
              <span class="sect-head-side">
                <span class="sect-meta num mono">{money(stats.arOpenTotal)} outstanding · oldest first</span>
                {#if arOpen.length > 0}
                  <Button variant="secondary" size="sm" onclick={exportAR}>
                    {#snippet icon()}<Icon name="archive" size={12} />{/snippet}
                    {#snippet children()}Export worksheet{/snippet}
                  </Button>
                {/if}
              </span>
            </div>
            {#if arOpen.length === 0}
              <p class="dim">
                Nothing outstanding — every invoice on the book has been paid. New invoices land
                here the moment they are issued, aged and ranked by who owes the most.
              </p>
            {:else}
              <!-- Aging — the number an owner acts on. Same rows as the list
                   below, bucketed; tone lives in the dot only. -->
              <div class="aging" role="group" aria-label="Accounts receivable aging">
                <div class="ag-cell">
                  <span class="ag-label"><span class="ag-dot ag-green" aria-hidden="true"></span>0–14 days</span>
                  <span class="ag-value num mono">{money(arAging.fresh)}</span>
                </div>
                <div class="ag-cell">
                  <span class="ag-label"><span class="ag-dot ag-amber" aria-hidden="true"></span>15–30 days</span>
                  <span class="ag-value num mono">{money(arAging.mid)}</span>
                </div>
                <div class="ag-cell">
                  <span class="ag-label"><span class="ag-dot ag-red" aria-hidden="true"></span>Over 30 days</span>
                  <span class="ag-value num mono">{money(arAging.old)}</span>
                  <span class="ag-sub">
                    {arAging.oldCount} invoice{arAging.oldCount === 1 ? '' : 's'}{arAging.over60Count > 0 ? ` · ${money(arAging.over60)} past 60` : ''}
                  </span>
                </div>
              </div>

              <!-- ── Who to chase first ──
                   Aging says how old the book is; it never says whose it is.
                   Collections is a per-customer job — three invoices from one
                   client is one phone call — so the same rows are rolled up by
                   client, biggest balance first, each opening that client. -->
              {#if arByClient.length > 1}
                <div class="sub-head">
                  <h5>Chase first · by client</h5>
                  <span class="sect-meta num mono">
                    {arByClient.length} client{arByClient.length === 1 ? '' : 's'} owe money{arTopShare != null && arByClient.length > AR_CLIENT_CAP ? ` · top ${AR_CLIENT_CAP} are ${arTopShare}% of the book` : ''}
                  </span>
                </div>
                <ul class="bar-list">
                  {#each arByClient.slice(0, AR_CLIENT_CAP) as r, i (r.gk)}
                    <li>
                      {#if r.clientId != null}
                        <button class="bar-row has-rank is-link" type="button" onclick={() => { close(); openClient(r.clientId); }} aria-label="Open {r.name}">
                          <span class="br-rank" class:top={i === 0} aria-hidden="true">{i + 1}</span>
                          <span class="br-name">{r.name}</span>
                          <span class="br-bar" aria-hidden="true"></span>
                          <span class="br-count">{r.count} invoice{r.count === 1 ? '' : 's'}</span>
                          <span class="br-cut num mono" data-tone={r.oldest > 30 ? 'red' : r.oldest > 14 ? 'amber' : 'green'}>oldest {r.oldest}d</span>
                          <span class="br-amt num mono">{money(r.total)}</span>
                        </button>
                      {:else}
                        <div class="bar-row has-rank">
                          <span class="br-rank" aria-hidden="true">{i + 1}</span>
                          <span class="br-name">{r.name}</span>
                          <span class="br-bar" aria-hidden="true"></span>
                          <span class="br-count">{r.count} invoice{r.count === 1 ? '' : 's'}</span>
                          <span class="br-cut num mono" data-tone={r.oldest > 30 ? 'red' : r.oldest > 14 ? 'amber' : 'green'}>oldest {r.oldest}d</span>
                          <span class="br-amt num mono">{money(r.total)}</span>
                        </div>
                      {/if}
                    </li>
                  {/each}
                </ul>
              {/if}

              <div class="sub-head">
                <h5>Every open invoice</h5>
                <span class="sect-meta">oldest first</span>
              </div>
              <ul class="ar-list">
                {#each arShown as inv, i (`ar-${inv.id ?? i}`)}
                  <li>
                    <button class="ar-row" type="button" onclick={() => { close(); openInvoice(inv.id); }}>
                      <span class="ar-rail" data-tone={inv._age > 30 ? 'red' : inv._age > 14 ? 'amber' : 'green'} aria-hidden="true"></span>
                      <span class="ar-num mono">#{inv.id || '—'}</span>
                      <span class="ar-date mono">{inv.date}</span>
                      <span class="ar-client">{inv._clientName}</span>
                      <span class="ar-cleaner">
                        {#if inv._cleaner}<span class="ar-cdot" aria-hidden="true"></span>{displayCleaner(inv._cleaner)}{:else}<span class="ar-un">unassigned</span>{/if}
                      </span>
                      <span class="ar-age" data-tone={inv._age > 30 ? 'red' : inv._age > 14 ? 'amber' : 'green'}>{inv._age}d</span>
                      <span class="ar-amt mono num">{money(inv._due)}</span>
                    </button>
                  </li>
                {/each}
              </ul>
              {#if arHidden.count > 0}
                <p class="foot-note">
                  Showing the {AR_CAP} oldest of {stats.arOpenCount}. The remaining
                  <strong>{arHidden.count}</strong> invoice{arHidden.count === 1 ? '' : 's'} —
                  <strong>{money(arHidden.total)}</strong> — are newer than the last row above and
                  are counted in every total on this tab.
                </p>
              {/if}
              <p class="basis">
                Amounts are what the customer owes: the stamped grand total where one exists,
                otherwise the subtotal grossed up at the rate that invoice was issued at. The three
                aging buckets sum to {money(arAging.total)}, which is the {money(stats.arOpenTotal)}
                headline — same arithmetic, one derivation.
              </p>
            {/if}
          </section>

          <!-- ── How fast the book turns into money ──
               The aging buckets describe what is open TODAY. This describes
               the habit: what already-paid invoices took, and whether that is
               getting better or worse. Days, not dollars — measured off each
               invoice's own issued and paid dates. -->
          <section class="sect">
            <div class="sect-head">
              <h4>Collection speed</h4>
              <span class="sect-meta">{collection.n} paid invoice{collection.n === 1 ? '' : 's'} measured · issued → paid</span>
            </div>
            {#if collection.n === 0}
              <p class="dim">
                No invoice on the book carries both an issue date and a payment date yet, so there
                is nothing to time. Once a few invoices are marked paid, this reports how long
                customers actually take and whether that is improving.
              </p>
            {:else}
              <div class="stat-row stat-3">
                <div class="stat-cell">
                  <span class="st-label">Average</span>
                  <span class="st-value num mono">{collection.avg}d</span>
                  <span class="st-sub">
                    {#if collection.recentAvg != null && collection.priorAvg != null}
                      <span class="tr" data-tone={trendTone(collection.priorAvg - collection.recentAvg)}>
                        {collection.recentAvg <= collection.priorAvg ? '−' : '+'}{Math.abs(collection.recentAvg - collection.priorAvg)}d
                      </span>
                      last 90d vs the 90 before
                    {:else}
                      across every measured invoice
                    {/if}
                  </span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Typical</span>
                  <span class="st-value num mono">{collection.median}d</span>
                  <span class="st-sub">median — one slow payer can't move it</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Paid same day</span>
                  <span class="st-value num mono">{collection.sameDay}</span>
                  <span class="st-sub">
                    {collection.n > 0 ? Math.round((collection.sameDay / collection.n) * 100) : 0}% of measured invoices
                  </span>
                </div>
              </div>
              <p class="basis">
                Each span is the days between the date an invoice was issued and the date it was
                marked paid. Spans that come back negative or longer than a year are stamping
                artifacts and are left out rather than dragging the average. The 90-day comparison
                only appears once each side holds at least three invoices{#if collection.recentAvg != null && collection.priorAvg != null}
                  &nbsp;— it currently reads {collection.recentN} recent against {collection.priorN} prior{/if}.
              </p>
            {/if}
          </section>
        {/if}

        {#if tab === 'activity'}
          <ActivityFeed events={events.rows} emptyLabel="No activity yet." />
          {#if events.total > events.rows.length}
            <p class="foot-note">Most recent {events.rows.length} of {events.total} money events.</p>
          {/if}
        {/if}
      {/snippet}
    </DrillShell>
  {/snippet}

</Modal>

<style>
  /* ───────── CARBON editorial vocabulary ─────────
     Open sections with hairline-ruled headers, one hero number (DrillShell
     owns it), the P&L as a segmented bar with a quiet legend, unboxed bar
     rows. Tone lives in dots / rails / short text — never tinted chrome. */

  .mono.num, .num.mono { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }

  /* Status-row keys — quiet legend chips: dot + label + ink amount. */
  .key {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding-right: var(--s-2);
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-2);
  }
  .key strong { font-weight: 600; color: var(--ink-1); }
  .key-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .kd-rev   { background: transparent; box-shadow: inset 0 0 0 1.5px var(--line-2); }
  .kd-cost  { background: rgba(248,113,113,0.85); }
  .kd-sales { background: var(--amber); }
  .kd-bonus { background: rgba(212,160,76,0.45); }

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
  /* Right side of a section header when it carries an action as well as a
     caption — the caption stays a caption, the control sits beside it. */
  .sect-head-side { display: inline-flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; }
  /* Sub-head — a second rung inside one section, so two ranked lists can
     share a header without either pretending to be a new section. */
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
  .dim { color: var(--ink-3); font-size: var(--t-sm); margin: 0; line-height: 1.5; }

  /* Basis statements — what the numbers above are actually counting. Quiet
     by design: they should be there when you ask, invisible when you don't. */
  .basis {
    margin: 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.55;
    max-width: 74ch;
  }

  /* Delta readout — tone lives here and nowhere else in a stat cell. */
  .tr { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--ink-2); }
  .tr[data-tone="green"] { color: var(--ink-1); }
  .tr[data-tone="red"] { color: var(--ink-0); font-weight: 600; }

  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 0 var(--s-5); }

  /* (The segmented P&L bar and its dot legend are gone — PLStatement.) */

  /* ── Quiet hairline-topped footnote line. ── */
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
  .fl-dot[data-tone="amber"]  { background: var(--amber); }
  .fl-dot[data-tone="red"]    { background: var(--negative); }
  .foot-line strong {
    font-family: var(--font-display);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
  }
  .fl-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ── Open stat rows — hairline-separated cells, ink numbers. ── */
  .stat-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--s-4); }
  .stat-row.stat-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  /* 2×2 week facts inside a grid-2 column. Row-starting cells drop the
     hairline so the left edge stays clean on both rows. */
  .stat-row.stat-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .stat-row.stat-2 .stat-cell:nth-child(odd) { border-left: none; padding-left: 0; }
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
  .sd-red { background: var(--negative); }
  .st-value {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.05;
    color: var(--ink-0);
  }
  .st-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ── Weekly P&L — unboxed hairline rows, ink numbers. ── */
  .wk-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .wk-row {
    display: grid;
    grid-template-columns: 96px 1fr 1fr 1fr;
    gap: var(--s-3);
    align-items: center;
    padding: 8px 4px;
    font-size: var(--t-sm);
  }
  .wk-row + .wk-row { border-top: 1px solid var(--line); }
  .wk-row span + span { text-align: right; }
  .wk-head { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); padding: 4px; }
  .wk-label { font-size: var(--t-label); font-weight: 500; color: var(--ink-2); }
  .wk-row .num { font-weight: 600; color: var(--ink-1); }
  .wk-row:not(.wk-head) .wk-cut { color: var(--ink-2); font-weight: 500; }
  .wk-row .wk-net { color: var(--ink-0); }

  /* ── Bar lists — unboxed rows, single hairline between; hover wash. ── */
  .bar-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .bar-list li + li { border-top: 1px solid var(--line); }
  .bar-row {
    display: grid;
    grid-template-columns: 92px minmax(60px, 1fr) auto auto;
    gap: var(--s-3);
    align-items: center;
    padding: 10px 4px;
    border-radius: var(--r-sm);
    min-height: 44px;
  }
  .bar-row.now .br-name { color: var(--cwc-cobalt-2); }
  /* Ranked variant — a leading ordinal plus a decision column (oldest age /
     $-per-hour) between the meta count and the amount. */
  .bar-row.has-rank { grid-template-columns: 18px minmax(96px, 0.7fr) minmax(56px, 1.2fr) auto auto auto; }
  .br-rank { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); text-align: center; font-variant-numeric: tabular-nums; }
  .br-rank.top { color: var(--cwc-cobalt-2); }
  .br-cut { font-size: var(--t-xs); color: var(--ink-1); font-weight: 600; white-space: nowrap; text-align: right; }
  .br-cut[data-tone="green"] { color: var(--ink-1); }
  .br-cut[data-tone="amber"] { color: var(--ink-0); font-weight: 600; }
  .br-cut[data-tone="red"] { color: var(--ink-0); font-weight: 600; }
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
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  /* No hover slide. These rows carry money and sit in a tabular column; a row
     that shifts 2px right under the cursor takes its figures out of alignment
     with the rows above and below it, which is the one thing a money column
     must never do. The fill step is the affordance. */
  .bar-row.is-link:hover { background: var(--fill-hover); }
  .bar-row.is-link:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .bar-row.crew {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
    font: inherit;
    grid-template-columns: minmax(84px, 0.7fr) minmax(56px, 1.2fr) 80px 80px 90px 16px;
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  .bar-row.crew:hover { background: var(--fill-hover); }
  .bar-row.crew:hover .br-go { color: var(--ink-1); }
  .bar-row.crew:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .br-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-transform: capitalize;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The track column survives as SPACE between a row's name and its
     figures; nothing is drawn in it. It held a fill-bar — the row's amount
     (printed beside it) drawn again as a width against the biggest row, and
     on the crew list a two-colour paid/owed stack of two figures that are
     also printed. Order ranks the rows. */
  .br-bar { min-width: 0; }
  .br-count { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; white-space: nowrap; }
  .br-part { font-size: var(--t-xs); font-weight: 600; text-align: right; white-space: nowrap; }
  /* Ready and pipeline are two columns of ink, told apart by position and
     step (the legend names them), not by green and amber figures. */
  .part-paid { color: var(--ink-1); }
  .part-owed { color: var(--ink-3); }
  .br-amt { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); text-align: right; min-width: 78px; }
  .br-go { color: var(--ink-3); display: inline-flex; align-items: center; transition: color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out); }

  /* Quiet legend beneath the crew bars. */
  .legend {
    margin: 0;
    display: flex;
    gap: var(--s-2) var(--s-4);
    align-items: center;
    flex-wrap: wrap;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-2);
  }
  .lg-key { display: inline-flex; align-items: center; gap: 6px; }
  .lg-hint { color: var(--ink-3); font-size: var(--t-xs); }
  /* Reconciliation footnote — explains why two totals differ, never a banner. */
  .foot-note {
    margin: 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.5;
  }
  .foot-note em { font-style: normal; color: var(--ink-1); font-weight: 600; }

  /* ── AR aging — hairline-separated cells, tone as a dot only. ── */
  .aging {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--s-4);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .ag-cell {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    border-left: 1px solid var(--line);
    padding-left: var(--s-4);
  }
  .ag-cell:first-child { border-left: none; padding-left: 0; }
  .ag-label { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; }
  .ag-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 6px; vertical-align: middle; }
  .ag-green { background: var(--positive); }
  .ag-amber { background: var(--amber); }
  .ag-red   { background: var(--negative); }
  .ag-value {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
  }
  .ag-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ── Open AR — unboxed rows, tone as rail + short text only. ── */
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
    grid-template-columns: 3px 60px 86px 1fr minmax(80px, 130px) auto auto;
    gap: var(--s-3);
    align-items: center;
    padding: 10px 4px;
    border-radius: var(--r-sm);
    font: inherit;
    min-height: 44px;
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  .ar-row:hover { background: var(--fill-hover); }
  .ar-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .ar-rail { width: 3px; height: 22px; border-radius: var(--r-pill); }
  .ar-rail[data-tone="green"] { background: var(--positive); }
  .ar-rail[data-tone="amber"] { background: var(--amber); }
  .ar-rail[data-tone="red"]   { background: var(--negative); }
  .ar-num { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }
  .ar-date { font-size: var(--t-xs); color: var(--ink-2); font-weight: 600; white-space: nowrap; }
  .ar-client { font-size: var(--t-sm); color: var(--ink-1); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ar-cleaner {
    font-size: var(--t-xs);
    color: var(--ink-2);
    font-weight: 500;
    text-transform: capitalize;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ar-cdot { width: 6px; height: 6px; border-radius: 50%; background: var(--cwc-cobalt-2); flex: none; }
  .ar-un { color: var(--ink-3); font-style: italic; }
  /* Age readout — semantic text only; the rail carries the color block. */
  .ar-age { font-size: var(--t-xs); font-weight: 600; white-space: nowrap; }
  .ar-age[data-tone="green"] { color: var(--ink-1); }
  .ar-age[data-tone="amber"] { color: var(--ink-0); font-weight: 600; }
  .ar-age[data-tone="red"] { color: var(--ink-0); font-weight: 600; }
  .ar-amt { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); text-align: right; min-width: 78px; }

  /* ── Responsive ── */
  @media (max-width: 980px) {
    .grid-2 { grid-template-columns: 1fr; }
  }
  @media (max-width: 720px) {
    .stat-row, .stat-row.stat-3, .stat-row.stat-2 { grid-template-columns: 1fr 1fr; gap: var(--s-4); }
    .stat-cell { border-left: none; padding-left: 0; }
    /* Bar rows collapse: name + count + amount; drop the track. */
    .bar-row { grid-template-columns: minmax(80px, 1fr) auto auto; }
    /* Crew rows keep name + total + chevron (bar and paid/owed hide). */
    .bar-row.crew { grid-template-columns: minmax(80px, 1fr) auto 16px; }
    /* Ranked rows keep the ordinal and the DECISION column (oldest age /
       $-per-hour) and drop the meta count instead — the decision is the row's
       point, and it is what a phone user is reading the list for. */
    .bar-row.has-rank { grid-template-columns: 18px minmax(72px, 1fr) auto auto; }
    .bar-row.has-rank .br-count { display: none; }
    .bar-row.has-rank .br-cut { display: inline; }
    .br-bar, .br-part, .br-cut { display: none; }
    /* The ready / pipeline columns hide on a phone, so their key does too. */
    .legend .lg-key { display: none; }
    /* Weekly P&L: drop the cuts column, keep revenue → profit. */
    .wk-row { grid-template-columns: 84px 1fr 1fr; }
    .wk-cut { display: none; }
    /* AR rows: rail + client + age + amount. */
    .ar-row { grid-template-columns: 3px 1fr auto auto; }
    .ar-num, .ar-date, .ar-cleaner { display: none; }
    .fl-sub { flex-basis: 100%; }
    .aging { grid-template-columns: 1fr; gap: var(--s-3); }
    .ag-cell { border-left: none; padding-left: 0; }
  }
  @media (max-width: 380px) {
    .stat-row, .stat-row.stat-3, .stat-row.stat-2 { grid-template-columns: 1fr; }
  }
</style>
