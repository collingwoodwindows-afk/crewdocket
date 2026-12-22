<script>
  // Sales cockpit — drill for Ian (and any future salesperson). Distinct
  // from CleanerDrill because Ian doesn't do jobs, only sells. The math is
  // commission-based: % of job total split by channel (online 30% / direct
  // 40% for Ian). Cash collected offsets what's owed back.
  //
  // CURRENT-YEAR scope matches Crew.svelte's salespeople derivation — the
  // legacy app's commission view, and what Sam expects to see for "what
  // does Ian make this year". Lifetime view comes from a tab toggle inside.

  import { store } from './store.svelte.js';
  import { openJob, openClient } from './drills.svelte.js';
  import { toast } from './toast.svelte.js';
  import { money, moneyExact, todayISO, relativeDay, colorFor, shortDate } from './format.js';
  import { salesAttribution, salesCut, salesPctFor, isSalesPerson, ownerRevenue, jobCut, normCleaner, isJobDone, isJobPaid, computeSalesStats, isDataLossExtra, dataLossExtraFor, isOwner } from './pay.js';
  import { rollupByService, rollupByClient } from './jobcost.js';
  import {
    STATEMENT_PERIODS, resolvePeriod, buildSalesStatement,
    statementCsv, statementFilename, statementText, downloadCsv
  } from './crewStatement.js';
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import DrillShell from './DrillShell.svelte';
  import PLStatement from './PLStatement.svelte';
  import ActivityFeed from './ActivityFeed.svelte';
  import PayoutModal from './PayoutModal.svelte';

  let { salesKey = $bindable(null) } = $props();

  const open = $derived(salesKey !== null);
  const key  = $derived(salesKey ? String(salesKey).toLowerCase().trim() : null);
  const displayName = $derived(key ? key.charAt(0).toUpperCase() + key.slice(1) : '');
  // Rates come from pay.js's resolvers, NOT a bare `SALES_PCT[key]` read.
  // Two things that fixed:
  //   • computeSalesStats gates membership on isSalesPerson(), which reads the
  //     MERGED table (owner's saved override over the compiled default). The
  //     bare read saw only the compiled table, so a salesperson the owner adds
  //     in settings got real stats from `stats` and a null `rates` here — which
  //     silently deleted the entire Channel-mix section for that person.
  //   • A saved rate override rendered the OLD percentage next to commission
  //     dollars computed at the NEW one.
  // salesPctFor() also refuses to walk the prototype chain, so `soldBy:
  // 'constructor-…'` can't come back as a rate.
  const rates = $derived(
    key && isSalesPerson(key)
      ? { online: salesPctFor(key, 'online'), direct: salesPctFor(key, 'direct') }
      : null
  );

  const today = $derived(todayISO());
  const currentYear = $derived(String(new Date(today + 'T12:00:00').getFullYear()));

  // Time-scope toggle inside the drill: 'cy' = current year (default,
  // matches Crew page), 'lt' = lifetime (includes prior years). Sam uses
  // CY for payouts; lifetime is the "show me everything I ever sold" view.
  let scope = $state('cy');

  // ── Single source of truth ──
  // Every dollar figure on this drill is derived by computeSalesStats() in
  // pay.js — the SAME helper MyPay reads — so the two surfaces can never
  // drift. It owns the scope (cy/lt), the Pre-Data-Loss cutoff, channel
  // splits, cash (any done job Ian held, normCleaner-folded), extras,
  // payouts, and the ready-to-pay netOwed. We just destructure it into the
  // local names the template + ledger already reference.
  const stats = $derived(computeSalesStats(store.jobs, key, store.cleanerExtras, store.payoutRecords, { scope, today }));

  const cutoffDate  = $derived(stats.cutoffDate);
  const cutoffExtra = $derived(dataLossExtraFor(key, store.cleanerExtras));

  const scopedAllJobs = $derived(stats.scopedAllJobs);
  const doneJobs   = $derived(stats.doneJobs);
  const upcoming   = $derived(stats.upcoming);
  const onlineJobs = $derived(stats.onlineJobs);
  const directJobs = $derived(stats.directJobs);

  // Channel attribution helpers — still used by the template, ledger + events.
  function attrOf(j) { return salesAttribution(j?.soldBy); }
  function channelOf(j) { return attrOf(j)?.channel || ''; }

  const commissionLifetime = $derived(stats.commissionLifetime);
  const commissionPaid     = $derived(stats.commissionPaid);
  const commissionOwed     = $derived(stats.commissionOwed);

  const onlineCut    = $derived(stats.onlineCut);
  const directCut    = $derived(stats.directCut);
  const onlineRev    = $derived(stats.onlineRev);
  const directRev    = $derived(stats.directRev);
  const onlinePct    = $derived.by(() => {
    const t = (stats.onlineRev || 0) + (stats.directRev || 0);
    return t > 0 ? Math.round(((stats.onlineRev || 0) / t) * 100) : 50;
  });
  const soldCount    = $derived(stats.soldCount);
  const soldRev      = $derived(stats.soldRev);
  const pipelineCount = $derived(stats.pipelineCount);
  const pipelineRev   = $derived(stats.pipelineRev);
  const pipelineCommission = $derived(stats.pipelineCommission);
  // NOT a close rate — nothing here knows how many quotes were lost. It is the
  // share of this person's booked work that has actually been delivered.
  // Labelling it "close rate" invited the reading "Ian wins 87% of what he
  // pitches", which this app has no data to support.
  const deliveredPct = $derived.by(() => {
    const total = doneJobs.length + upcoming.length;
    if (total === 0) return null;
    return Math.round((doneJobs.length / total) * 100);
  });

  const cashJobs      = $derived(stats.cashJobs);
  const cashCollected = $derived(stats.cashCollected);
  const myExtras      = $derived(stats.myExtras);
  const extrasTotal   = $derived(stats.extrasTotal);
  const myPayouts     = $derived(stats.myPayouts);
  const paidOut       = $derived(stats.paidOut);
  const netOwed       = $derived(stats.netOwed);

  // ─── What this person's book is worth to SAM ───
  //
  // The drill answered "what does Ian earn" in five places and "what does Ian
  // make me" in none — half the question an owner opens a sales cockpit to
  // ask. This is the owner side of the exact same jobs, derived term for term
  // the way computeOwnerStats.profitCollected derives it:
  //
  //   ownerRevenue(j) − (cleaner is not Sam ? jobCut(j) : 0) − salesCut(j)
  //
  // on client-PAID done jobs. Same cash basis, same owner-labour exclusion,
  // same contractor split — so a job that appears both here and on the Owner
  // drill contributes identical dollars to both, and the two can be added
  // without double-counting or contradiction.
  //
  // GROSS vs REVENUE is the distinction this section exists to make. Commission
  // is contractually a slice of the job's LIST price (salesCut reads j.total),
  // but on a contractor sub-job Sam only ever banks his split of that list
  // price. So a Dazzle house Ian sells pays commission on $200 while putting
  // $120 in the business — and only ownerRevenue() knows that.
  const ownerBook = $derived.by(() => {
    const paid = doneJobs.filter(isJobPaid);
    let gross = 0, revenue = 0, crew = 0, commission = 0;
    for (const j of paid) {
      gross      += Number(j.total) || 0;
      revenue    += ownerRevenue(j);
      crew       += isOwner(j.cleaner) ? 0 : jobCut(j);
      commission += salesCut(j);
    }
    const kept = Math.round((revenue - crew - commission) * 100) / 100;
    return {
      count: paid.length, gross, revenue, crew, commission, kept,
      split: Math.round((gross - revenue) * 100) / 100,
      margin:        revenue > 0 ? Math.round((kept / revenue) * 100) : null,
      commissionPct: revenue > 0 ? Math.round((commission / revenue) * 100) : null,
      crewPct:       revenue > 0 ? Math.round((crew / revenue) * 100) : null
    };
  });
  // (bookSegs / bookAria — the widths of this book's segmented P&L bar — are
  // gone with the bar; PLStatement prints the lines and their shares.)

  // ─── 12-week series ───
  // Buckets are rolling 7-day windows counted back from today —
  // `11 − floor(daysSince / 7)` — the SAME shape pay.js's weeklyOwnerRevenue
  // uses, so these buckets and the Owner drill's line up bucket for bucket.
  // Future-dated work falls out of range, so every bucket holds a full seven
  // elapsed days and four of them can be compared against four others.
  const weeklySeries = $derived.by(() => {
    const t0 = new Date(today + 'T12:00:00').getTime();
    const commission = new Array(12).fill(0);
    const kept       = new Array(12).fill(0);
    const counts     = new Array(12).fill(0);
    for (const j of doneJobs) {
      if (!j.date) continue;
      const jd = new Date(j.date + 'T12:00:00').getTime();
      const weekIdx = 11 - Math.floor(Math.floor((t0 - jd) / 86_400_000) / 7);
      if (weekIdx < 0 || weekIdx >= 12) continue;
      commission[weekIdx] += salesCut(j);
      counts[weekIdx]     += 1;
      if (isJobPaid(j)) {
        kept[weekIdx] += ownerRevenue(j)
          - (isOwner(j.cleaner) ? 0 : jobCut(j))
          - salesCut(j);
      }
    }
    return { commission, kept, counts };
  });
  // What the 12-week window actually holds. The meta line under the "12 weeks"
  // header used to print `doneJobs.length` and `commissionLifetime` — the whole
  // SCOPE (a year, or all time), not the window — so a section covering twelve
  // weeks was captioned with numbers no part of it added up to.
  const weeklyWindow = $derived({
    commission: weeklySeries.commission.reduce((s, v) => s + v, 0),
    jobs:       weeklySeries.counts.reduce((s, v) => s + v, 0)
  });
  const weekLabels = $derived.by(() => {
    const t0 = new Date(today + 'T12:00:00').getTime();
    const out = [];
    for (let i = 11; i >= 0; i--) {
      if (i === 0) { out.push('Last 7 days'); continue; }
      out.push(new Date(t0 - i * 7 * 86_400_000).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }));
    }
    return out;
  });
  // In current-year scope the window is clipped at Jan 1, so early in the year
  // the "12 weeks" is genuinely shorter than twelve weeks. Say so rather than
  // let empty early buckets read as a slow season.
  const weekWindowClipped = $derived.by(() => {
    if (scope !== 'cy') return false;
    const t0 = new Date(today + 'T12:00:00').getTime();
    return new Date(t0 - 83 * 86_400_000).getFullYear() < Number(currentYear);
  });

  // ─── Week facts ───
  // The per-week questions, answered as numbers: the newest bucket, the one
  // before it, the 4-week run rate, and the best bucket in the window. All
  // read the same weeklySeries buckets — no new money math. weekLabels[i]
  // is the newest (last) day of bucket i, so "week ending {label}".
  const weekFacts = $derived.by(() => {
    const c = weeklySeries.commission;
    const n = weeklySeries.counts;
    let bestIdx = 0;
    for (let i = 1; i < 12; i++) if (c[i] > c[bestIdx]) bestIdx = i;
    return {
      thisWk: c[11], thisJobs: n[11],
      lastWk: c[10], lastJobs: n[10],
      delta:  Math.round((c[11] - c[10]) * 100) / 100,
      avg4:   Math.round(((c[8] + c[9] + c[10] + c[11]) / 4) * 100) / 100,
      best:   c[bestIdx],
      bestJobs: n[bestIdx],
      bestLabel: bestIdx === 11 ? 'the last 7 days' : 'week ending ' + weekLabels[bestIdx]
    };
  });

  // ─── Period over period ───
  // Last four buckets against the four before them: 28 elapsed days each way.
  const trail = $derived.by(() => {
    const seg = (arr, a, b) => arr.slice(a, b).reduce((s, v) => s + (Number(v) || 0), 0);
    const now = seg(weeklySeries.commission, 8, 12), prev = seg(weeklySeries.commission, 4, 8);
    const kNow = seg(weeklySeries.kept, 8, 12),      kPrev = seg(weeklySeries.kept, 4, 8);
    const cNow = seg(weeklySeries.counts, 8, 12),    cPrev = seg(weeklySeries.counts, 4, 8);
    const pct = (a, b) => b > 0 ? Math.round(((a - b) / b) * 100) : null;
    return {
      now, prev, delta: now - prev, pct: pct(now, prev),
      kNow, kPrev, kDelta: kNow - kPrev, kPct: pct(kNow, kPrev),
      cNow, cPrev,
      hasBase: prev > 0 || cPrev > 0
    };
  });
  const trendTone = (d) => d > 0 ? 'green' : d < 0 ? 'red' : 'neutral';

  // O(1) client lookups. The row templates below each ran a
  // store.clients.find() per row across up to 80 rendered rows, four
  // separate lists deep — O(rows × clients) on every keystroke-level rerender.
  const clientById = $derived(new Map(store.clients.map(c => [c.id, c])));

  // ─── Sales needing a channel ───
  // Jobs tagged with a BARE person name ('ian', no -online/-direct suffix).
  // salesAttribution() returns null for these by design, which means they pay
  // $0 commission AND they are invisible everywhere else in this drill —
  // computeSalesStats filters on the same attribution, so they're absent from
  // scopedAllJobs, the All-sales tab and the ledger.
  //
  // The status row used to print "N need channel pick" with no surface
  // anywhere in the app that listed those N jobs. The list below is that
  // surface: every row opens the job, where the channel is actually set.
  const ambiguousJobs = $derived.by(() => {
    if (!key) return [];
    return (store.jobs || [])
      .filter(j => {
        const raw = String(j?.soldBy || '').toLowerCase().trim();
        if (!raw) return false;
        // bare 'ian' (no suffix) where attribution would resolve to this person
        return /^[a-z]+$/.test(raw) && raw === key && salesAttribution(raw) === null;
      })
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  });
  const ambiguousCount = $derived(ambiguousJobs.length);
  // What that unattributed work is worth at each rate — the reason to care.
  const ambiguousRev = $derived(ambiguousJobs.reduce((s, j) => s + (Number(j.total) || 0), 0));
  const ambiguousRange = $derived.by(() => {
    if (!rates || ambiguousRev <= 0) return null;
    return { lo: ambiguousRev * rates.online, hi: ambiguousRev * rates.direct };
  });

  // ─── What this book actually sells ─────────────────────────────────────
  // Five sections answered "what does this person earn" and none answered
  // "what is worth paying them for". jobcost.js already rolls the same
  // completed jobs up by service and by client off the same pay.js
  // primitives, and every column below is one of its fields:
  //   revenue     = Sam's revenue on those jobs (ownerRevenue)
  //   salesCost   = the commission paid on them (salesCut) — this drill's
  //                 own subject, rolled up
  //   grossProfit = what the business kept after crew AND this commission
  // Nothing is re-derived; a service row's commission column and the channel
  // totals above are literally the same salesCut() dollars, sliced differently.
  const bookServices = $derived(rollupByService(doneJobs));
  const bookClients  = $derived(
    rollupByClient(doneJobs).map(r => ({ ...r, name: clientById.get(r.key)?.name || r.label || 'Unknown' }))
  );
  const bookTotals = $derived.by(() => {
    let revenue = 0, commission = 0, kept = 0, count = 0;
    for (const r of bookServices) {
      revenue += r.revenue; commission += r.salesCost; kept += r.grossProfit; count += r.count;
    }
    return {
      revenue: Math.round(revenue * 100) / 100,
      commission: Math.round(commission * 100) / 100,
      kept: Math.round(kept * 100) / 100,
      count
    };
  });
  const pctOf = (n, d) => (d > 0 ? Math.round((n / d) * 100) : null);

  // ─── Statement ─────────────────────────────────────────────────────────
  // The question a salesperson opens with — "what did I make last quarter" —
  // and the one T4A season answered by hand. buildSalesStatement does no
  // arithmetic of its own: it narrows store.jobs / cleanerExtras /
  // payoutRecords to the window and calls the same computeSalesStats this
  // drill already runs, so a statement can never disagree with the recap
  // above it. Same component vocabulary as the cleaner statement, because a
  // crew member should not have to learn two pay screens.
  let stmtKey  = $state('ytd');
  let stmtFrom = $state('');
  let stmtTo   = $state('');
  const stmtPeriod = $derived(
    stmtKey === 'custom'
      ? resolvePeriod('custom', today, { from: stmtFrom, to: stmtTo })
      : resolvePeriod(stmtKey, today)
  );
  const statement = $derived(key
    ? buildSalesStatement({
        jobs: store.jobs,
        extras: store.cleanerExtras,
        payouts: store.payoutRecords,
        clients: store.clients,
        cleanerKey: key,
        label: displayName,
        period: stmtPeriod,
        todayIso: today
      })
    : null);

  function exportStatement() {
    if (!statement) return;
    if (downloadCsv(statementFilename(statement), statementCsv(statement))) {
      toast.success(`${displayName} · ${stmtPeriod.label} statement downloaded`);
    } else {
      toast.error('Could not build the file — try again');
    }
  }
  async function copyStatement() {
    if (!statement) return;
    try {
      await navigator.clipboard.writeText(statementText(statement, money));
      toast.success('Summary copied — paste it into a text');
    } catch (_) {
      toast.error('Could not copy — try again');
    }
  }

  let tab = $state('overview');
  let payoutOpen = $state(false);

  // ─── Unified pay ledger ───
  // Same pattern as CleanerDrill — every dollar movement against Ian's
  // net-owed, in chronological order, with a running balance column.
  //
  //   • Commission earned → +salesCut (only on client-paid done jobs)
  //   • Cash kept         → −job.total (rare; happens when Ian collects)
  //   • Extras / bonuses  → signed
  //   • Payouts           → −amount
  //
  // Post-cutoff rows only. The PDL extra appears as an "opening balance"
  // line at the start (the snapshot debt at cutover).
  let ledgerFilter = $state('all'); // all | commission | cash | extras | payouts
  // Which recap term is being isolated — drives the ledger receipt-highlight
  // (non-matching rows fade so each term of the equation shows its rows).
  //
  // Was hover-only, which meant the whole feature simply did not exist on a
  // phone: `mouseenter` never fires from touch, so the terms looked inert and
  // the ledger never filtered. Hover still previews on desktop; a tap (or
  // keyboard Enter, now that the terms are real buttons) pins the selection,
  // and `pinned` wins so a pinned term survives the mouse leaving.
  let recapHover = $state(null);
  let recapPinned = $state(null);
  const recapFocus = $derived(recapPinned ?? recapHover);
  function pinRecap(k) { recapPinned = recapPinned === k ? null : k; }
  const ledgerAll = $derived.by(() => {
    if (!key) return [];
    const cutoff = cutoffDate || null;
    const rows = [];

    for (const j of doneJobs) {
      if (cutoff && j.date && String(j.date) < cutoff) continue;
      if (!isJobPaid(j)) continue;
      const cut = salesCut(j);
      const client = clientById.get(j.clientId);
      const ch = channelOf(j);
      rows.push({
        key: 'job:' + j.id,
        date: j.date || '',
        sortDate: j.completedAt || j.paidAt || j.date || '',
        kind: 'job',
        label: 'Commission · ' + (client?.name || 'Unknown'),
        sub: ch ? `${ch} · ${money(Number(j.total) || 0)} job` : money(Number(j.total) || 0),
        amount: +cut,
        clickable: true,
        jobId: j.id
      });
    }

    for (const j of cashJobs) {
      if (cutoff && j.date && String(j.date) < cutoff) continue;
      const client = clientById.get(j.clientId);
      rows.push({
        key: 'cash:' + j.id,
        date: j.date || '',
        sortDate: j.completedAt || j.paidAt || j.date || '',
        kind: 'cash',
        label: 'Cash kept · ' + (client?.name || 'Unknown'),
        sub: 'pocketed full ' + money(Number(j.total) || 0),
        amount: -(Number(j.total) || 0),
        clickable: true,
        jobId: j.id
      });
    }

    for (const e of myExtras) {
      const signed = e.type === 'deduct' ? -Math.abs(Number(e.amount) || 0) : Math.abs(Number(e.amount) || 0);
      const isPdl = isDataLossExtra(e);
      rows.push({
        key: 'extra:' + e.id,
        date: e.date || '',
        sortDate: e.date || '',
        kind: isPdl ? 'opening' : (e.type === 'deduct' ? 'deduction' : 'bonus'),
        label: isPdl ? 'Opening balance · pre data-loss' : (e.type === 'deduct' ? 'Deduction' : 'Bonus'),
        sub: e.note || e.label || '',
        amount: signed
      });
    }

    for (const p of myPayouts) {
      if (cutoff && p.date && String(p.date) < cutoff) continue;
      rows.push({
        key: 'payout:' + p.id,
        date: p.date || '',
        sortDate: p.date || '',
        kind: 'payout',
        label: 'Payout · ' + (p.method || p.notes || p.note || 'cash'),
        sub: p.note || p.notes || '',
        amount: -(Number(p.amount) || 0)
      });
    }

    rows.sort((a, b) => String(a.sortDate).localeCompare(String(b.sortDate)));
    let running = 0;
    for (const r of rows) {
      running = Math.round((running + r.amount) * 100) / 100;
      r.running = running;
    }
    rows.reverse();
    return rows;
  });
  const ledgerCounts = $derived.by(() => ({
    all:        ledgerAll.length,
    commission: ledgerAll.filter(r => r.kind === 'job').length,
    cash:       ledgerAll.filter(r => r.kind === 'cash').length,
    extras:     ledgerAll.filter(r => r.kind === 'bonus' || r.kind === 'deduction' || r.kind === 'opening').length,
    payouts:    ledgerAll.filter(r => r.kind === 'payout').length
  }));
  const ledgerRows = $derived.by(() => {
    if (ledgerFilter === 'commission') return ledgerAll.filter(r => r.kind === 'job');
    if (ledgerFilter === 'cash')       return ledgerAll.filter(r => r.kind === 'cash');
    if (ledgerFilter === 'extras')     return ledgerAll.filter(r => r.kind === 'bonus' || r.kind === 'deduction' || r.kind === 'opening');
    if (ledgerFilter === 'payouts')    return ledgerAll.filter(r => r.kind === 'payout');
    return ledgerAll;
  });

  // AR pipeline — done sales the client hasn't paid for yet, newest first.
  // Hoisted so the template doesn't re-filter three times per render.
  const arJobs = $derived(
    doneJobs.filter(j => !isJobPaid(j))
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
  );

  // ─── Rendered list caps, declared and reported ───
  // Four lists on this drill sliced silently — 60 done-by-channel, 80 all
  // sales, 30 AR, 10 upcoming — under headers announcing the FULL count. The
  // ledger already said "Showing first 200 of N"; these now do the same, and
  // the AR one reports the commission dollars below the fold rather than
  // leaving Sam to assume the visible rows are the whole liability.
  const CAP = { channel: 60, sales: 80, ar: 30, upcoming: 10 };
  const byDate = (a, b) => String(b.date || '').localeCompare(String(a.date || ''));
  const doneSorted     = $derived(doneJobs.slice().sort(byDate));
  const allSalesSorted = $derived(scopedAllJobs.slice().sort(byDate));
  // Commission sitting in the AR rows the list does not render.
  const arHiddenCut = $derived(
    arJobs.slice(CAP.ar).reduce((s, j) => s + salesCut(j), 0)
  );

  // Activity events: recent sold/done/paid for this salesperson.
  const events = $derived.by(() => {
    const out = [];
    for (const j of allSalesSorted.slice(0, 30)) {
      const c = clientById.get(j.clientId);
      const ch = channelOf(j);
      if (isJobPaid(j)) {
        out.push({ at: j.paidAt || j.completedAt || j.date, label: `Commission paid · ${money(salesCut(j))}`, sub: (c?.name || 'Client') + ' · ' + ch + ' · ' + moneyExact(j.total), tone: 'green' });
      } else if (isJobDone(j)) {
        out.push({ at: j.completedAt || j.date, label: `Commission earned · ${money(salesCut(j))}`, sub: (c?.name || 'Client') + ' · ' + ch + ' · ' + moneyExact(j.total) + ' (AR)', tone: 'amber' });
      } else {
        out.push({ at: j._createdAt || j.date, label: 'Sale booked · ' + moneyExact(j.total), sub: (c?.name || 'Client') + ' · ' + (ch || 'channel?'), tone: 'violet' });
      }
    }
    return out;
  });

  function close() { salesKey = null; }

  // (chSegs / chAria — the channel mix bar — are gone. Two figures side by
  // side do not need a picture of their ratio; the rows state both.)
</script>

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="xl" onclose={close}>
  {#snippet children()}
    {#if key}
      <DrillShell
        accent={netOwed > 0 ? 'amber' : netOwed < 0 ? 'red' : 'indigo'}
        eyebrow={`Sales · ${scope === 'cy' ? currentYear : 'lifetime'}`}
        title={displayName}
        amount={money(Math.abs(netOwed))}
        amountSub={netOwed > 0
          ? `owed to ${displayName}${commissionOwed > 0 ? ` · ${money(commissionOwed)} more once clients pay` : ''}`
          : netOwed < 0
            ? `${displayName} owes back · cash exceeds commission`
            : `square · paid up to date`}
        bind:active={tab}
        tabs={[
          { key: 'overview',  label: 'Overview' },
          { key: 'channel',   label: 'By channel' },
          { key: 'book',      label: 'What sells', count: bookServices.length },
          { key: 'sales',     label: 'All sales', count: scopedAllJobs.length },
          { key: 'pay',       label: 'Pay' },
          { key: 'activity',  label: 'Activity' }
        ]}
      >
        {#snippet statusRow()}
          <!-- Quiet keys, not tinted chips — capped at three: sold count,
               cash held, needs-channel warning. Rate split lives in the
               Channel tab; the cutoff has its own line below. -->
          <span class="key"><span class="key-dot" style="background: {colorFor(displayName)}" aria-hidden="true"></span>{soldCount} sold this {scope === 'cy' ? 'year' : 'lifetime'}</span>
          {#if cashCollected > 0}<span class="key"><strong class="num mono">{money(cashCollected)}</strong> cash held</span>{/if}
          {#if ambiguousCount > 0}<span class="key key-warn"><span class="key-dot kd-amber" aria-hidden="true"></span>{ambiguousCount} need channel pick</span>{/if}
        {/snippet}

        {#snippet primary()}
          {#if netOwed > 0}
            <Button variant="primary" size="md" onclick={() => { payoutOpen = true; }}>
              {#snippet icon()}<Icon name="dollar" size={14} />{/snippet}
              {#snippet children()}Settle up · pay {money(netOwed)}{/snippet}
            </Button>
          {/if}
          <div class="scope-seg" role="group" aria-label="Time range">
            <button type="button" aria-pressed={scope === 'cy'} onclick={() => scope = 'cy'}>{currentYear}</button>
            <button type="button" aria-pressed={scope === 'lt'} onclick={() => scope = 'lt'}>Lifetime</button>
          </div>
        {/snippet}

        {#snippet children()}
        {#if cutoffDate}
          <!-- Settlement cutoff — a quiet hairline-ruled line, not a tinted
               banner. Shown when a "Pre Data Loss" payout exists for this
               person: confirms which date is the cutoff and what's hidden.
               If this isn't showing for Ian but you expect it to, the
               payout's note doesn't contain the literal "Pre Data Loss". -->
          <p class="cutoff-line">
            <span class="cl-ico" aria-hidden="true"><Icon name="check" size={12} /></span>
            <span class="cl-text">
              <strong>Cutoff · {cutoffDate}</strong>
              <span>Pre-cutoff sales hidden. {money(cutoffExtra?.amount || 0)} was the opening balance owed at this date (the "Payout Pre Data Loss" snapshot) — it stays in the math; post-cutoff sales stack on top.</span>
            </span>
          </p>
        {/if}
        {#if tab === 'overview'}
          {#if scopedAllJobs.length === 0 && ambiguousCount === 0}
            <!-- A salesperson with no book yet. Every panel below would print
                 zeros and read as broken rather than new — say what is
                 missing, and what will fill it. -->
            <section class="sect">
              <div class="sect-head">
                <h4>No sales on {displayName}'s book{scope === 'cy' ? ` in ${currentYear}` : ' yet'}</h4>
                <span class="sect-meta">
                  {#if rates}
                    {Math.round(rates.online * 100)}% online · {Math.round(rates.direct * 100)}% direct
                  {:else}
                    no commission rate set
                  {/if}
                </span>
              </div>
              <p class="basis">
                A job joins this drill when its <strong>sold by</strong> field names
                {displayName.toLowerCase()} together with a channel —
                <strong>{displayName.toLowerCase()}-online</strong> or
                <strong>{displayName.toLowerCase()}-direct</strong> — because the rate depends on
                which one it was. Tag a job that way and it appears here with its commission
                already computed; nothing else needs setting up.
                {#if scope === 'cy'}
                  This view is scoped to {currentYear}; switch to lifetime above if the work is older.
                {/if}
              </p>
            </section>
          {:else}
          {#if ambiguousCount > 0}
            <!-- The one actionable defect on this drill, and previously a
                 dead end: the status row announced the count with nowhere to
                 go. These jobs are tagged with a bare name and no channel, so
                 they pay $0 and are filtered out of every other list here.
                 Each row opens the job, which is where the channel is set. -->
            <section class="sect">
              <div class="sect-head">
                <h4>Needs a channel · {ambiguousCount} job{ambiguousCount === 1 ? '' : 's'}</h4>
                <span class="sect-meta num mono">
                  {#if ambiguousRange}
                    {money(ambiguousRange.lo)}–{money(ambiguousRange.hi)} commission unclaimed
                  {:else}
                    paying $0 until set
                  {/if}
                </span>
              </div>
              <p class="dim">
                Tagged <strong>{displayName.toLowerCase()}</strong> with no
                online/direct suffix, so no commission rate applies and they sit
                outside every total on this drill. Open a job to pick the channel.
              </p>
              <ul class="rows">
                {#each ambiguousJobs.slice(0, 15) as j, i (`amb-${j.id ?? i}`)}
                  {@const c = clientById.get(j.clientId)}
                  <li>
                    <button class="row" type="button" onclick={() => { close(); openJob(j.id); }}>
                      <span class="row-date mono">{j.date || '—'}</span>
                      <span class="row-main">
                        <span class="row-name">{c?.name || 'Client'}</span>
                        {#if j.service}<span class="row-meta">{j.service}</span>{/if}
                      </span>
                      <span class="row-side">
                        <span class="row-tag" data-ch="none">pick channel</span>
                        <span class="row-amt mono num">{moneyExact(j.total)}</span>
                        <span class="row-cut mono num dim-cut">(+$0)</span>
                      </span>
                    </button>
                  </li>
                {/each}
              </ul>
              {#if ambiguousCount > 15}
                <p class="dim center">Showing 15 of {ambiguousCount}.</p>
              {/if}
            </section>
          {/if}

          <!-- Snapshot — DONE jobs only. Future bookings don't show here
               because Ian doesn't get paid for work that hasn't happened
               yet; pipeline has its own section below. -->
          <section class="sect">
            <div class="sect-head">
              <h4>Snapshot · {scope === 'cy' ? currentYear : 'lifetime'}</h4>
              <span class="sect-meta">done jobs only</span>
            </div>
            <div class="stat-row">
              <div class="stat-cell">
                <span class="st-label">Sold &amp; done</span>
                <span class="st-value num mono">{soldCount}</span>
                <!-- "gross" alone read as revenue. It is the commission BASE:
                     what the client was billed, which is what salesCut()
                     multiplies. Sam's own take on the same jobs is the
                     owner-economics section below. -->
                <span class="st-sub num mono">{money(soldRev)} billed to clients</span>
              </div>
              <div class="stat-cell">
                <span class="st-label">Ready to pay</span>
                <span class="st-value num mono">{money(commissionPaid)}</span>
                <span class="st-sub num mono">{commissionOwed > 0 ? '+' + money(commissionOwed) + ' AR pending' : 'all collected'}</span>
              </div>
              <div class="stat-cell">
                <span class="st-label">Delivered</span>
                <span class="st-value num mono">{deliveredPct == null ? '—' : deliveredPct + '%'}</span>
                <span class="st-sub">of booked work · not a close rate</span>
              </div>
              <div class="stat-cell">
                <span class="st-label"><span class="st-dot sd-amber" aria-hidden="true"></span>Net owed</span>
                <span class="st-value num mono">{money(netOwed > 0 ? netOwed : 0)}</span>
                <span class="st-sub">commission − cash − paid out</span>
              </div>
            </div>
          </section>

          <!-- ── The owner side of the same book ──
               What {displayName} earns is only half the question. This is what
               his sales put in the business after his commission and the crew
               who delivered them. -->
          <section class="sect">
            <div class="sect-head">
              <h4>What this book earns the business</h4>
              <span class="sect-meta">cash basis · {ownerBook.count} client-paid job{ownerBook.count === 1 ? '' : 's'}</span>
            </div>
            {#if ownerBook.revenue > 0}
              <PLStatement
                top={{ label: 'Business revenue', value: ownerBook.revenue }}
                lines={[
                  { label: 'Crew pay', value: ownerBook.crew },
                  { label: displayName + "'s commission", value: ownerBook.commission }
                ]}
                foot={{ label: 'The business keeps', value: ownerBook.kept }}
              />
              {#if ownerBook.split > 0}
                <p class="basis">
                  Clients were billed <strong>{money(ownerBook.gross)}</strong> on these jobs, but
                  <strong>{money(ownerBook.split)}</strong> of that is a contractor's margin and never
                  reaches the business — so business revenue is {money(ownerBook.revenue)}. Commission is
                  still calculated on the full billed amount, which is what the rate agreement says,
                  and that is why the commission share above is measured against what the business actually banks.
                </p>
              {:else}
                <p class="basis">
                  Same cash basis and the same exclusions the Owner drill uses: revenue on jobs the
                  client has paid, minus the crew cut (owner-run labour stays in the company), minus
                  this commission. A job counted here contributes identical dollars there.
                </p>
              {/if}
            {:else}
              <p class="dim">No client-paid sales in this window, so there is nothing collected to split yet.</p>
            {/if}
          </section>

          <!-- ── Trend, with an honest baseline ── -->
          <section class="sect">
            <div class="sect-head">
              <h4>Last 28 days vs the 28 before</h4>
              <span class="sect-meta">equal windows</span>
            </div>
            {#if !trail.hasBase}
              <p class="dim">
                Nothing sold in the prior 28 days, so there is no baseline —
                {money(trail.now)} of commission on {trail.cNow} job{trail.cNow === 1 ? '' : 's'} in the
                last 28 days is reported without a comparison rather than against zero.
              </p>
            {:else}
              <div class="stat-row stat-2">
                <div class="stat-cell">
                  <span class="st-label">Commission earned</span>
                  <span class="st-value num mono">{money(trail.now)}</span>
                  <span class="st-sub">
                    <span class="tr" data-tone={trendTone(trail.delta)}>
                      {trail.delta >= 0 ? '+' : '−'}{money(Math.abs(trail.delta))}{#if trail.pct != null}&nbsp;· {trail.pct > 0 ? '+' : ''}{trail.pct}%{/if}
                    </span>
                    vs {money(trail.prev)} · {trail.cNow} job{trail.cNow === 1 ? '' : 's'} vs {trail.cPrev}
                  </span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Kept on those sales</span>
                  <span class="st-value num mono">{money(trail.kNow)}</span>
                  <span class="st-sub">
                    <span class="tr" data-tone={trendTone(trail.kDelta)}>
                      {trail.kDelta >= 0 ? '+' : '−'}{money(Math.abs(trail.kDelta))}{#if trail.kPct != null}&nbsp;· {trail.kPct > 0 ? '+' : ''}{trail.kPct}%{/if}
                    </span>
                    vs {money(trail.kPrev)} · after crew and commission
                  </span>
                </div>
              </div>
            {/if}
            <p class="basis">
              Both windows are exactly 28 elapsed days of completed work, counted back from today.
              Commission accrues when a job is done; the kept figure only counts jobs the client has
              already paid, so it lags the commission line by however long invoices take to clear.
            </p>
          </section>

          <!-- Channel mix as ONE segmented bar — cobalt = online, neutral =
               direct; the quiet legend carries rates, counts + amounts. -->
          {#if rates}
            <section class="sect">
              <div class="sect-head">
                <h4>Channel mix</h4>
                <span class="sect-meta">commission by channel</span>
              </div>
              {#if onlineCut + directCut > 0}
                <div class="pl">
                  <div class="pl-legend">
                    <span class="pl-key"><span class="pl-name">Online · {Math.round(rates.online * 100)}% · {onlineJobs.length} job{onlineJobs.length === 1 ? '' : 's'}</span><span class="pl-amt num mono">{money(onlineCut)}</span></span>
                    <span class="pl-key"><span class="pl-name">Direct · {Math.round(rates.direct * 100)}% · {directJobs.length} job{directJobs.length === 1 ? '' : 's'}</span><span class="pl-amt num mono">{money(directCut)}</span></span>
                  </div>
                </div>
              {:else}
                <p class="dim">No paid commission in this window yet.</p>
              {/if}
            </section>
          {/if}

          {#if pipelineCount > 0}
            <!-- Pipeline — sold but not done. An open section, visually
                 separate from the pay math: these numbers are NOT on the
                 pay sheet until the jobs complete. -->
            <section class="sect">
              <div class="sect-head">
                <h4>Pipeline · not yet on pay sheet</h4>
                <span class="sect-meta">{pipelineCount} sold &amp; upcoming · won't pay until done</span>
              </div>
              <div class="stat-row stat-3">
                <div class="stat-cell">
                  <span class="st-label">Upcoming sold</span>
                  <span class="st-value num mono">{pipelineCount}</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Pipeline gross</span>
                  <span class="st-value num mono">{money(pipelineRev)}</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Future commission</span>
                  <span class="st-value num mono">{money(pipelineCommission)}</span>
                </div>
              </div>
            </section>
          {/if}

          <section class="sect">
            <div class="sect-head">
              <h4>Commission · 12 weeks</h4>
              <!-- Was `{doneJobs.length} done · {commissionLifetime} total` —
                   the whole scope, printed as the caption of a twelve-week
                   window neither figure adds up over. -->
              <span class="sect-meta num mono">{weeklyWindow.jobs} done in window · {money(weeklyWindow.commission)} in window</span>
            </div>
            {#if weeklyWindow.jobs > 0}
              <div class="stat-row">
                <div class="stat-cell">
                  <span class="st-label">Last 7 days</span>
                  <span class="st-value num mono">{money(weekFacts.thisWk)}</span>
                  <span class="st-sub">
                    <span class="tr" data-tone={trendTone(weekFacts.delta)}>
                      {weekFacts.delta >= 0 ? '+' : '−'}{money(Math.abs(weekFacts.delta))}
                    </span>
                    vs prior 7 · {weekFacts.thisJobs} job{weekFacts.thisJobs === 1 ? '' : 's'}
                  </span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">The 7 before</span>
                  <span class="st-value num mono">{money(weekFacts.lastWk)}</span>
                  <span class="st-sub num mono">{weekFacts.lastJobs} job{weekFacts.lastJobs === 1 ? '' : 's'} done</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">4-week average</span>
                  <span class="st-value num mono">{money(weekFacts.avg4)}</span>
                  <span class="st-sub">per 7-day bucket · newest four</span>
                </div>
                <div class="stat-cell">
                  <span class="st-label">Best week</span>
                  <span class="st-value num mono">{money(weekFacts.best)}</span>
                  <span class="st-sub">{weekFacts.bestLabel} · {weekFacts.bestJobs} job{weekFacts.bestJobs === 1 ? '' : 's'}</span>
                </div>
              </div>
            {:else}
              <p class="dim">No completed sales inside the last twelve weeks, so there is nothing to compare yet.</p>
            {/if}
            <p class="basis">
              Twelve rolling 7-day buckets counted back from today, on completed work.
              {#if weekWindowClipped}
                Current-year scope clips this window at Jan 1, so the earliest buckets are empty by
                definition rather than by trading — switch to lifetime to see across the year boundary.
              {/if}
              {money(commissionLifetime)} is the full {scope === 'cy' ? currentYear : 'lifetime'} total,
              which is wider than this window.
            </p>
          </section>

          {#if upcoming.length > 0}
            <section class="sect">
              <div class="sect-head">
                <h4>Upcoming sold jobs</h4>
                <span class="sect-meta num mono">{upcoming.length} · {money(pipelineCommission)} commission when done</span>
              </div>
              <ul class="rows">
                {#each upcoming.slice(0, CAP.upcoming) as j, i (`up-${j.id ?? i}`)}
                  {@const c = clientById.get(j.clientId)}
                  {@const ch = channelOf(j)}
                  <li>
                    <button class="row" type="button" onclick={() => { close(); openJob(j.id); }}>
                      <span class="row-date mono">{relativeDay(j.date)}</span>
                      <span class="row-main">
                        <span class="row-name">{c?.name || 'Client'}</span>
                        {#if j.service}<span class="row-meta">{j.service}</span>{/if}
                      </span>
                      <span class="row-side">
                        <span class="row-tag" data-ch={ch || 'none'}>{ch || 'channel?'}</span>
                        <span class="row-amt mono num">{moneyExact(j.total)}</span>
                        <span class="row-cut mono num">+{money(salesCut(j))}</span>
                      </span>
                    </button>
                  </li>
                {/each}
              </ul>
              {#if upcoming.length > CAP.upcoming}
                <p class="dim center">Next {CAP.upcoming} of {upcoming.length} — the rest are in All sales.</p>
              {/if}
            </section>
          {/if}
          {/if}
        {/if}

        {#if tab === 'channel'}
          <section class="sect">
            <div class="sect-head">
              <h4>Online vs direct · {scope === 'cy' ? currentYear : 'lifetime'}</h4>
              <span class="sect-meta">commission split</span>
            </div>
            <div class="split">
              <div class="split-bar" role="img" aria-label="{onlinePct}% online, {100 - onlinePct}% direct by billed revenue">
                <span class="split-on" style="flex-basis: {onlinePct}%"></span>
                <span class="split-di" style="flex-basis: {100 - onlinePct}%"></span>
              </div>
              <div class="split-legend">
                <div class="split-side">
                  <span class="split-k"><span class="split-dot on" aria-hidden="true"></span>Online <span class="split-rate">{Math.round((rates?.online || 0) * 100)}%</span></span>
                  <span class="split-v num mono">{money(onlineCut)}</span>
                  <span class="split-s num mono">{onlineJobs.length} done · {money(onlineRev)} billed · {onlinePct}%</span>
                </div>
                <div class="split-side end">
                  <span class="split-k"><span class="split-dot di" aria-hidden="true"></span>Direct <span class="split-rate">{Math.round((rates?.direct || 0) * 100)}%</span></span>
                  <span class="split-v num mono">{money(directCut)}</span>
                  <span class="split-s num mono">{directJobs.length} done · {money(directRev)} billed · {100 - onlinePct}%</span>
                </div>
              </div>
            </div>
          </section>
          <section class="sect">
            <div class="sect-head">
              <h4>Done jobs by channel</h4>
              <span class="sect-meta">{doneJobs.length}</span>
            </div>
            <ul class="rows">
              {#each doneSorted.slice(0, CAP.channel) as j, i (`d-${j.id ?? i}`)}
                {@const c = clientById.get(j.clientId)}
                {@const ch = channelOf(j)}
                {@const paid = isJobPaid(j)}
                <li>
                  <button class="row" type="button" onclick={() => { close(); openJob(j.id); }}>
                    <span class="row-date num">{shortDate(j.date)}</span>
                    <span class="row-main">
                      <span class="row-name">{c?.name || 'Client'}</span>
                      {#if j.service}<span class="row-meta">{j.service}</span>{/if}
                    </span>
                    <span class="row-side">
                      <span class="row-tag" data-ch={ch || 'none'}>{ch || 'channel?'}</span>
                      {#if paid}<span class="row-tag" data-st="paid">paid</span>{/if}
                      <span class="row-amt mono num">{moneyExact(j.total)}</span>
                      <span class="row-cut mono num">+{money(salesCut(j))}</span>
                    </span>
                  </button>
                </li>
              {/each}
            </ul>
            {#if doneSorted.length > CAP.channel}
              <p class="dim center">
                Most recent {CAP.channel} of {doneSorted.length}. The channel totals above cover all
                {doneSorted.length}.
              </p>
            {/if}
          </section>
        {/if}

        {#if tab === 'book'}
          <!-- ── What this book is made of ──
               The channel tab answers "how did it come in". This answers
               "what was it, and was it worth the commission" — the question
               that decides where a salesperson is pointed next. Every column
               is a jobcost.js field over the same completed jobs. -->
          <section class="sect">
            <div class="sect-head">
              <h4>The book · {scope === 'cy' ? currentYear : 'lifetime'}</h4>
              <span class="sect-meta num mono">
                {bookTotals.count} completed job{bookTotals.count === 1 ? '' : 's'} · {money(bookTotals.revenue)} to the business
              </span>
            </div>
            {#if bookTotals.count === 0}
              <p class="dim">
                No completed sale in this window yet, so there is nothing to break down. Sales
                appear here the moment their job is marked done — before that they sit in the
                pipeline on the Overview tab, where they are deliberately not counted as earned.
              </p>
            {:else}
              {@const rev = Math.max(bookTotals.revenue, 1)}
              {@const commW = Math.max(0, Math.min(100, (bookTotals.commission / rev) * 100))}
              {@const keptW = Math.max(0, Math.min(100, (bookTotals.kept / rev) * 100))}
              <div class="flow" role="img" aria-label="{money(bookTotals.revenue)} revenue: {money(bookTotals.kept)} kept, {money(bookTotals.commission)} commission, the rest paid to crew">
                <div class="flow-bar" aria-hidden="true">
                  <span class="fl-kept" style="flex-basis: {keptW}%"></span>
                  <span class="fl-comm" style="flex-basis: {commW}%"></span>
                  <span class="fl-crew"></span>
                </div>
                <dl class="flow-legend">
                  <div><dt>Revenue in</dt><dd class="num mono">{money(bookTotals.revenue)}</dd></div>
                  <div><dt><span class="fl-dot kept" aria-hidden="true"></span>Business kept</dt><dd class="num mono">{money(bookTotals.kept)}</dd></div>
                  <div><dt><span class="fl-dot comm" aria-hidden="true"></span>Commission{pctOf(bookTotals.commission, bookTotals.revenue) != null ? ` · ${pctOf(bookTotals.commission, bookTotals.revenue)}%` : ''}</dt><dd class="num mono">{money(bookTotals.commission)}</dd></div>
                  <div><dt><span class="fl-dot crew" aria-hidden="true"></span>Crew</dt><dd class="num mono">{money(Math.max(0, bookTotals.revenue - bookTotals.kept - bookTotals.commission))}</dd></div>
                </dl>
              </div>
            {/if}
          </section>

          {#if bookServices.length > 0}
            <section class="sect">
              <div class="sect-head">
                <h4>Services this book sells</h4>
                <span class="sect-meta">ranked by what the business keeps</span>
              </div>
              <ul class="bar-list">
                {#each bookServices as r, i (r.key)}
                  <li class="bar-row has-rank">
                    <span class="br-rank" class:top={i === 0} aria-hidden="true">{i + 1}</span>
                    <span class="br-name">{r.label}</span>
                    <span class="br-bar" aria-hidden="true"></span>
                    <span class="br-count">{r.count} job{r.count === 1 ? '' : 's'} · {money(r.revenue)}</span>
                    <span class="br-cut num mono">+{money(r.salesCost)} comm</span>
                    <span class="br-amt num mono">{money(r.grossProfit)}</span>
                  </li>
                {/each}
              </ul>
            </section>
          {/if}

          {#if bookClients.length > 0}
            <section class="sect">
              <div class="sect-head">
                <h4>Clients this book brought in</h4>
                <span class="sect-meta">top {Math.min(10, bookClients.length)} of {bookClients.length} by what the business keeps</span>
              </div>
              <ul class="bar-list">
                {#each bookClients.slice(0, 10) as r, i (r.key)}
                  <li>
                    <button class="bar-row has-rank is-link" type="button" onclick={() => { close(); openClient(r.key); }} aria-label="Open {r.name}">
                      <span class="br-rank" class:top={i === 0} aria-hidden="true">{i + 1}</span>
                      <span class="br-name">{r.name}</span>
                      <span class="br-bar" aria-hidden="true"></span>
                      <span class="br-count">{r.count} job{r.count === 1 ? '' : 's'} · {money(r.revenue)}</span>
                      <span class="br-cut num mono">+{money(r.salesCost)} comm</span>
                      <span class="br-amt num mono">{money(r.grossProfit)}</span>
                    </button>
                  </li>
                {/each}
              </ul>
            </section>
          {/if}

          {#if bookTotals.count > 0}
            <p class="basis">
              Completed basis, paid or not — a service is judged on work delivered, which is why
              these figures sit above the client-paid numbers on the Pay tab. Revenue is the business's share
              of the job (a contractor sub-job contributes its split, never the contractor's list
              price), commission is the same salesCut dollars the channel totals add up, and the
              kept column is what remains after the crew who delivered it and this commission.
              Materials and fuel aren't tracked in the app, so kept is gross profit, not full cost.
            </p>
          {/if}
        {/if}

        {#if tab === 'sales'}
          <!-- All sales = full audit list. Includes done AND pipeline so Sam
               can see everything Ian's touched. Each row shows the channel,
               status, total, and commission so any row's math is verifiable
               at a glance. The commission column is dimmed for not-done
               rows ($0 owed today) so it's visually distinct from done. -->
          <section class="sect">
            <div class="sect-head">
              <h4>All sales · {scopedAllJobs.length}</h4>
              <span class="sect-meta">{soldCount} done · {pipelineCount} pipeline</span>
            </div>
            {#if scopedAllJobs.length === 0}
              <p class="dim">Nothing sold in this window.</p>
            {:else}
              <ul class="rows">
                {#each allSalesSorted.slice(0, CAP.sales) as j, i (`s-${j.id ?? i}`)}
                  {@const c = clientById.get(j.clientId)}
                  {@const ch = channelOf(j)}
                  {@const done = isJobDone(j)}
                  {@const paid = isJobPaid(j)}
                  <li>
                    <button class="row" type="button" onclick={() => { close(); openJob(j.id); }}>
                      <span class="row-date num">{shortDate(j.date)}</span>
                      <span class="row-main">
                        <span class="row-name">{c?.name || 'Client'}</span>
                        {#if j.service}<span class="row-meta">{j.service}</span>{/if}
                      </span>
                      <span class="row-side">
                        <span class="row-tag" data-ch={ch || 'none'}>{ch || 'pick'}</span>
                        <span class="row-tag" data-st={done ? (paid ? 'paid' : 'done') : 'sched'}>{done ? (paid ? 'Paid' : 'Done') : j.status === 'confirmed' ? 'Conf' : 'Sched'}</span>
                        <span class="row-amt mono num">{moneyExact(j.total)}</span>
                        {#if done}
                          <span class="row-cut mono num">+{money(salesCut(j))}</span>
                        {:else}
                          <span class="row-cut mono num dim-cut">(+{money(salesCut(j))})</span>
                        {/if}
                      </span>
                    </button>
                  </li>
                {/each}
              </ul>
              {#if allSalesSorted.length > CAP.sales}
                <p class="dim center">Most recent {CAP.sales} of {allSalesSorted.length}.</p>
              {/if}
            {/if}
          </section>
        {/if}

        {#if tab === 'pay'}
          <!-- ── PAY TAB ── Same shape as CleanerDrill:
               recap → ledger → AR pipeline. -->

          <!-- The net-owed equation as an open hairline stat row — each term
               is a cell; hovering a term highlights its ledger rows below. -->
          <section class="recap" aria-label="Net owed math">
            <button type="button" class="recap-item" aria-pressed={recapPinned === 'job'}
              onclick={() => pinRecap('job')}
              onmouseenter={() => recapHover = 'job'} onmouseleave={() => recapHover = null}>
              <span class="recap-label">Commission ready</span>
              <span class="recap-value mono num pos">+ {money(commissionPaid)}</span>
              <span class="recap-sub">client-paid sales</span>
            </button>
            {#if extrasTotal !== 0}
              <button type="button" class="recap-item" aria-pressed={recapPinned === 'extras'}
                onclick={() => pinRecap('extras')}
                onmouseenter={() => recapHover = 'extras'} onmouseleave={() => recapHover = null}>
                <span class="recap-label">Extras</span>
                <span class="recap-value mono num" class:pos={extrasTotal > 0} class:neg={extrasTotal < 0}>
                  {extrasTotal > 0 ? '+ ' : '− '}{money(Math.abs(extrasTotal))}
                </span>
                <span class="recap-sub">net adjustments</span>
              </button>
            {/if}
            {#if cashCollected > 0}
              <button type="button" class="recap-item" aria-pressed={recapPinned === 'cash'}
                onclick={() => pinRecap('cash')}
                onmouseenter={() => recapHover = 'cash'} onmouseleave={() => recapHover = null}>
                <span class="recap-label">Cash kept</span>
                <span class="recap-value mono num neg">− {money(cashCollected)}</span>
                <span class="recap-sub">{cashJobs.length} job{cashJobs.length === 1 ? '' : 's'}</span>
              </button>
            {/if}
            {#if paidOut > 0}
              <button type="button" class="recap-item" aria-pressed={recapPinned === 'payout'}
                onclick={() => pinRecap('payout')}
                onmouseenter={() => recapHover = 'payout'} onmouseleave={() => recapHover = null}>
                <span class="recap-label">Paid out</span>
                <span class="recap-value mono num neg">− {money(paidOut)}</span>
                <span class="recap-sub">{myPayouts.length} payout{myPayouts.length === 1 ? '' : 's'}</span>
              </button>
            {/if}
            {#if extrasTotal !== 0 || cashCollected > 0 || paidOut > 0}<div class="recap-eq" aria-hidden="true">=</div>{/if}
            <div class="recap-net" data-tone={netOwed > 0 ? 'amber' : netOwed < 0 ? 'red' : 'green'}>
              <span class="recap-label">{netOwed > 0 ? 'Net owed' : netOwed < 0 ? 'Owes back' : 'Square'}</span>
              <span class="recap-value mono num">{money(Math.abs(netOwed))}</span>
              {#if netOwed > 0}
                <Button variant="primary" size="sm" onclick={() => { payoutOpen = true; }}>
                  {#snippet icon()}<Icon name="dollar" size={12} />{/snippet}
                  {#snippet children()}Settle up{/snippet}
                </Button>
              {/if}
            </div>
          </section>

          <!-- ── STATEMENT ──────────────────────────────────────────
               "What did I make last quarter?" — the question this person
               opens with, and the one settlement season used to answer by
               hand. Period chips, the window's own figures, and the export.
               Every figure is computeSalesStats over the same store arrays
               narrowed to the window — never a second calculation. -->
          {#if statement}
            <section class="sect">
              <div class="sect-head">
                <h4>Statement · {stmtPeriod.label}</h4>
                <span class="sect-head-side">
                  <span class="sect-meta">{stmtPeriod.from || 'beginning'} → {stmtPeriod.to || 'today'}</span>
                  <Button variant="ghost" size="sm" onclick={copyStatement}>
                    {#snippet icon()}<Icon name="copy" size={12} />{/snippet}
                    {#snippet children()}Copy summary{/snippet}
                  </Button>
                  <Button variant="secondary" size="sm" onclick={exportStatement}>
                    {#snippet icon()}<Icon name="archive" size={12} />{/snippet}
                    {#snippet children()}Download CSV{/snippet}
                  </Button>
                </span>
              </div>

              <div class="ledger-tabs" role="group" aria-label="Statement period">
                {#each STATEMENT_PERIODS as p (p.key)}
                  <button class="ledger-tab" type="button" class:active={stmtKey === p.key}
                          aria-pressed={stmtKey === p.key} onclick={() => stmtKey = p.key}>{p.label}</button>
                {/each}
                <button class="ledger-tab" type="button" class:active={stmtKey === 'custom'}
                        aria-pressed={stmtKey === 'custom'} onclick={() => stmtKey = 'custom'}>Custom</button>
              </div>

              {#if stmtKey === 'custom'}
                <div class="stmt-range">
                  <label class="srng">
                    <span class="srng-k">From</span>
                    <input type="date" bind:value={stmtFrom} max={stmtTo || today} />
                  </label>
                  <label class="srng">
                    <span class="srng-k">To</span>
                    <input type="date" bind:value={stmtTo} min={stmtFrom || undefined} />
                  </label>
                </div>
              {/if}

              <dl class="stmt-figs">
                <div class="sf">
                  <dt>Sales completed</dt>
                  <dd class="mono num">{statement.counts.jobs}</dd>
                  <span class="sf-sub">{statement.counts.paidJobs} client-paid</span>
                </div>
                <div class="sf">
                  <dt>Commission earned</dt>
                  <dd class="mono num">{money(statement.stats.lifetimeEarned)}</dd>
                  <span class="sf-sub">on {money(statement.grossDone)} billed</span>
                </div>
                <div class="sf">
                  <dt>Cash kept</dt>
                  <dd class="mono num">{statement.stats.cashCollected > 0 ? '− ' + money(statement.stats.cashCollected) : '—'}</dd>
                  <span class="sf-sub">{statement.counts.cash} cash job{statement.counts.cash === 1 ? '' : 's'}</span>
                </div>
                <div class="sf">
                  <dt>Extras</dt>
                  <dd class="mono num">
                    {statement.stats.extrasTotal !== 0
                      ? (statement.stats.extrasTotal > 0 ? '+ ' : '− ') + money(Math.abs(statement.stats.extrasTotal))
                      : '—'}
                  </dd>
                  <span class="sf-sub">{statement.counts.extras} adjustment{statement.counts.extras === 1 ? '' : 's'}</span>
                </div>
                <div class="sf">
                  <dt>Paid out</dt>
                  <dd class="mono num">{statement.stats.paidOut > 0 ? '− ' + money(statement.stats.paidOut) : '—'}</dd>
                  <span class="sf-sub">{statement.counts.payouts} payout{statement.counts.payouts === 1 ? '' : 's'}</span>
                </div>
                <div class="sf sf-net">
                  <dt>{stmtKey === 'all' ? 'Net owed' : 'This window'}</dt>
                  <dd class="mono num">{money(Math.abs(statement.stats.netOwed))}</dd>
                  <span class="sf-sub">{statement.stats.netOwed > 0 ? 'owed to them' : statement.stats.netOwed < 0 ? 'they owe back' : 'square'}</span>
                </div>
              </dl>

              <p class="basis">
                {#if statement.stats.owedNow > 0}
                  {money(statement.stats.owedNow)} of that commission is still waiting on clients to
                  pay and is not settle-able yet.
                {/if}
                {#if stmtKey !== 'all'}
                  This window only — the live balance across everything is
                  {money(Math.abs(netOwed))}{netOwed < 0 ? ' owed back' : ' owed out'}.
                {/if}
                {#if statement.undated.jobs + statement.undated.extras + statement.undated.payouts > 0}
                  {statement.undated.jobs + statement.undated.extras + statement.undated.payouts}
                  record(s) carry no date and can't sit in a window — pick All time to include them.
                {/if}
              </p>
            </section>
          {/if}

          <!-- ── Unified pay ledger ── -->
          <section class="sect">
            <div class="sect-head">
              <h4>Pay ledger · {ledgerCounts.all} entr{ledgerCounts.all === 1 ? 'y' : 'ies'}</h4>
              <span class="sect-meta num mono">
                {#if recapPinned}
                  Isolating one term · tap it again to clear
                {:else}
                  Running balance: {money(netOwed)}
                {/if}
              </span>
            </div>
            <div class="ledger-tabs">
              {#each [
                { k: 'all',        l: 'All',        n: ledgerCounts.all },
                { k: 'commission', l: 'Commission', n: ledgerCounts.commission },
                { k: 'cash',       l: 'Cash',       n: ledgerCounts.cash },
                { k: 'extras',     l: 'Extras',     n: ledgerCounts.extras },
                { k: 'payouts',    l: 'Payouts',    n: ledgerCounts.payouts }
              ] as opt}
                <button class="ledger-tab" type="button" class:active={ledgerFilter === opt.k} onclick={() => ledgerFilter = opt.k}>
                  {opt.l}<span class="ledger-tab-n">{opt.n}</span>
                </button>
              {/each}
            </div>

            {#if ledgerRows.length === 0}
              <p class="dim">No transactions in this view.</p>
            {:else}
              <ul class="ledg-list" data-hover={recapFocus}>
                <li class="ledg-row ledg-head-row" aria-hidden="true">
                  <span>Date</span>
                  <span>Transaction</span>
                  <span class="ar-right">Amount</span>
                  <span class="ar-right">Running</span>
                  <span></span>
                </li>
                {#each ledgerRows.slice(0, 200) as r (r.key)}
                  {@const positive = r.amount >= 0}
                  <li class="ledg-row" data-kind={r.kind}>
                    <span class="ledg-date mono">{r.date || '—'}</span>
                    <span class="ledg-main">
                      <span class="ledg-label">{r.label}</span>
                      {#if r.sub}<span class="ledg-sub">{r.sub}</span>{/if}
                    </span>
                    <span class="ledg-amt mono num" class:pos={positive} class:neg={!positive}>
                      {positive ? '+ ' : '− '}{money(Math.abs(r.amount))}
                    </span>
                    <span class="ledg-running mono num">{money(r.running)}</span>
                    <span class="ledg-actions">
                      {#if r.clickable && r.jobId}
                        <button class="ledg-link" type="button" title="Open job" onclick={() => { close(); openJob(r.jobId); }}>↗</button>
                      {/if}
                    </span>
                  </li>
                {/each}
              </ul>
              {#if ledgerRows.length > 200}
                <p class="dim center">Showing first 200 of {ledgerRows.length}.</p>
              {/if}
            {/if}
          </section>

          {#if commissionOwed > 0}
            <!-- AR pipeline — done sales where the client hasn't paid yet. -->
            <section class="sect">
              <div class="sect-head">
                <h4>AR pipeline · {money(commissionOwed)}</h4>
                <span class="sect-meta">{arJobs.length} done sale{arJobs.length === 1 ? '' : 's'} · waiting on client payment</span>
              </div>
              <ul class="rows">
                {#each arJobs.slice(0, CAP.ar) as j, i (`ar-${j.id ?? i}`)}
                  {@const c = clientById.get(j.clientId)}
                  <li>
                    <button class="row row-slim" type="button" onclick={() => { close(); openJob(j.id); }}>
                      <span class="row-date num">{shortDate(j.date)}</span>
                      <span class="row-main">{c?.name || 'Unknown'} · {j.service || ''}</span>
                      <span class="row-side">
                        <span class="row-amt mono num">{moneyExact(j.total)}</span>
                        <span class="row-cut mono num">+{money(salesCut(j))}</span>
                      </span>
                    </button>
                  </li>
                {/each}
              </ul>
              {#if arJobs.length > CAP.ar}
                <p class="dim center">
                  Oldest {CAP.ar} of {arJobs.length}. The remaining {arJobs.length - CAP.ar} carry
                  {money(arHiddenCut)} of commission and are inside the {money(commissionOwed)} above.
                </p>
              {/if}
              <p class="basis">
                Commission accrues the day a job is done, but only the {money(commissionPaid)} on
                client-paid jobs is settle-able today — these rows join it as their invoices clear.
              </p>
            </section>
          {/if}
          <!-- No trend block on this tab. The 12-week series used to render
               here AND on the Overview tab — the same numbers twice in one
               drill. Pay is the ledger surface; the week facts live on
               Overview, where they carry their window and basis. -->
        {/if}

        {#if tab === 'activity'}
          <ActivityFeed events={events} emptyLabel="No sales activity yet." />
        {/if}
        {/snippet}
      </DrillShell>
    {/if}
  {/snippet}

  <!-- No footer snippet. Modal's contract: a drill footer holds actions that
       COMMIT and nothing else. Dismissal already has three doors — the × in
       the header, the swipe down and hardware Back — so a ghost "Close" spent
       a whole row of thumb zone on a fourth, and on a phone it sat where the
       commit bar belongs. -->
</Modal>

<PayoutModal
  bind:open={() => payoutOpen, (v) => payoutOpen = v}
  crewMember={displayName}
  suggestedAmount={netOwed > 0 ? netOwed : 0}
  oncancel={() => payoutOpen = false}
  onsettled={() => payoutOpen = false}
/>

<style>
  /* ───────── CARBON editorial vocabulary ─────────
     Open sections with hairline-ruled headers, one hero number (DrillShell
     owns it), the channel mix as a segmented bar with a quiet legend,
     unboxed rows. Tone as dots / short text — no tinted chips, no indigo
     chrome, cobalt is the only accent. Tabular nums on every numeric cell
     (hero amount in DrillShell stays proportional). */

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
  .key strong { font-weight: 600; color: var(--ink-1); }
  .key-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .key-warn { color: var(--ink-1); font-weight: 600; }  /* ink words; the dot carries the tone */
  .kd-amber { background: var(--amber); }

  /* ── Settlement cutoff — a quiet ruled line, not a banner. ── */
  .cutoff-line {
    margin: 0 0 var(--s-2);
    display: grid;
    grid-template-columns: 20px 1fr;
    align-items: start;
    gap: var(--s-2);
    padding: var(--s-2) 0 var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .cl-ico { display: inline-flex; align-items: center; justify-content: center; color: var(--cwc-cobalt-2); padding-top: 2px; }
  .cl-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .cl-text strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); font-variant-numeric: tabular-nums; }
  .cl-text span { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); line-height: 1.45; }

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
  /* Right side of a section header carrying controls as well as a caption. */
  .sect-head-side { display: inline-flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; }
  .dim { color: var(--ink-3); font-size: var(--t-xs); margin: 0; line-height: 1.5; }
  .dim.center { text-align: center; }
  .dim strong { color: var(--ink-1); font-weight: 600; text-transform: capitalize; }
  .ar-right { text-align: right; }

  /* Basis statements — what the figures above are counting, and on what
     footing. Quiet: present when asked for, invisible when not. */
  .basis {
    margin: 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.55;
    max-width: 74ch;
  }
  .basis strong { color: var(--ink-1); font-weight: 600; font-variant-numeric: tabular-nums; }

  /* Delta readout — the only place tone lives inside a stat cell. */
  .tr { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--ink-2); }
  .tr[data-tone="green"] { color: var(--ink-1); }
  .tr[data-tone="red"] { color: var(--ink-0); font-weight: 600; }

  /* ── Open stat rows — hairline-separated cells, ink numbers. ── */
  .stat-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--s-4); }
  .stat-row.stat-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .stat-row.stat-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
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
  .sd-amber  { background: var(--amber); }
  .st-value {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -.008em;
    line-height: 1.05;
    color: var(--ink-0);
  }
  .st-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ── Channel mix — two ledger lines, no bar. (The segmented bars, the
        owner-economics bar and their dot legends went with PLStatement.) ── */
  .pl { display: flex; flex-direction: column; gap: var(--s-3); }
  .pl-legend { display: flex; flex-wrap: wrap; gap: var(--s-2) var(--s-5); }
  .pl-key { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
  .pl-name { font-size: var(--t-label); font-weight: 500; color: var(--ink-2); letter-spacing: 0.01em; font-variant-numeric: tabular-nums; }
  .pl-amt { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }

  /* ── Ranked bar lists — unboxed rows, one hairline between, hover wash.
        Same vocabulary as the owner + reports drills so a rank list reads
        identically wherever the family shows one. ── */
  .bar-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .bar-list li + li { border-top: 1px solid var(--line); }
  .bar-row {
    display: grid;
    grid-template-columns: 18px minmax(96px, 0.7fr) minmax(56px, 1.2fr) auto auto auto;
    gap: var(--s-3);
    align-items: center;
    padding: 10px 4px;
    border-radius: var(--r-sm);
    min-height: 44px;
  }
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
  /* No hover slide — same rule as OwnerDrill's money rows: a tabular column
     that shifts under the cursor stops being a column. */
  .bar-row.is-link:hover { background: var(--fill-hover); }
  .bar-row.is-link:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .br-rank { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); text-align: center; font-variant-numeric: tabular-nums; }
  .br-rank.top { color: var(--cwc-cobalt-2); }
  .br-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-transform: capitalize;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The track column is space between name and figures; the gross-profit
     fill-bar that drew each row's printed amount as a width is gone. */
  .br-bar { min-width: 0; }
  .br-count { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; white-space: nowrap; }
  /* The decision column — what the commission on this row actually cost. */
  .br-cut { font-size: var(--t-xs); color: var(--ink-1); font-weight: 600; white-space: nowrap; text-align: right; }
  .br-amt { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); text-align: right; min-width: 78px; }

  /* ── Statement — period chips, then the window's figures in the same
        label / value / sub rhythm as the stat cells above. ── */
  .stmt-range { display: flex; gap: var(--s-3); flex-wrap: wrap; }
  .srng { display: inline-flex; align-items: center; gap: var(--s-2); }
  .srng-k { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); }
  .srng input {
    appearance: none;
    background: var(--bg-2);
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-label);
    padding: 7px 9px;
    min-height: 40px;
  }
  .srng input:focus-visible { outline: 2px solid var(--cwc-cobalt-2); outline-offset: 1px; }
  .stmt-figs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--s-4);
    margin: 0;
  }
  .sf {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    border-left: 1px solid var(--line);
    padding-left: var(--s-4);
  }
  .sf:nth-child(3n + 1) { border-left: none; padding-left: 0; }
  .sf dt { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; }
  .sf dd {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -.008em;
    line-height: 1.05;
    color: var(--ink-0);
  }
  .sf-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .sf-net dd { color: var(--ink-0); }

  /* ── Recap — the equation as an open hairline stat row. ── */
  .recap {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    gap: var(--s-3) 0;
    padding: var(--s-3) 0;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
  }
  .recap-item, .recap-net {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 0 var(--s-4);
    border-left: 1px solid var(--line);
    min-width: 128px;
    flex: 1 1 128px;
    min-inline-size: 0;
  }
  .recap-item:first-child { border-left: none; padding-left: 0; }
  /* Each term of the equation is a real control now — tap/Enter isolates its
     ledger rows. Reset the button chrome; the only affordance is the label
     brightening and, when pinned, the raised fill every chosen chip wears. */
  .recap-item {
    appearance: none;
    background: transparent;
    border: none;
    border-left: 1px solid var(--line);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    min-height: 44px;
    border-radius: var(--r-sm);
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .recap-item:hover .recap-label { color: var(--ink-1); }
  .recap-item:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .recap-item[aria-pressed="true"] { background: var(--bg-3); }
  .recap-item[aria-pressed="true"] .recap-label { color: var(--ink-0); }
  .recap-item:first-child[aria-pressed="true"] { padding-left: var(--s-2); }
  .recap-eq {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
    font-size: var(--t-md);
    font-weight: 600;
    padding: 0 var(--s-2);
  }
  .recap-net { flex: 1.3 1 160px; }

  .scope-seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border: 1px solid var(--line);
    border-radius: var(--r-pill);
    background: var(--bg-3);
  }
  .scope-seg button {
    border: 0;
    background: transparent;
    padding: 6px 14px;
    border-radius: var(--r-pill);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
    cursor: pointer;
    font-variant-numeric: tabular-nums;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .scope-seg button[aria-pressed="true"] {
    background: var(--ink-0);
    color: var(--bg-3);
  }
  .scope-seg button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .split { display: flex; flex-direction: column; gap: var(--s-4); padding-top: var(--s-2); }
  .split-bar { display: flex; height: 14px; border-radius: var(--r-pill); overflow: hidden; gap: 3px; }
  .split-bar span { min-width: 6px; }
  .split-on { background: var(--accent); border-radius: var(--r-pill) 0 0 999px; }
  .split-di { background: var(--ink-1); border-radius: 0 999px 999px 0; }
  .split-legend { display: flex; justify-content: space-between; gap: var(--s-4); }
  .split-side { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .split-side.end { align-items: flex-end; text-align: right; }
  .split-k { display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-label); font-weight: 600; color: var(--ink-1); }
  .split-rate { font-weight: 500; color: var(--ink-3); }
  .split-dot { width: 8px; height: 8px; border-radius: 50%; }
  .split-dot.on { background: var(--accent); }
  .split-dot.di { background: var(--ink-1); }
  .split-v { font-family: var(--font-display); font-size: var(--t-xl); font-weight: 600; letter-spacing: -.008em; color: var(--ink-0); line-height: 1.1; }
  .split-s { font-size: var(--t-xs); color: var(--ink-3); }

  .flow { display: flex; flex-direction: column; gap: var(--s-4); padding-top: var(--s-2); }
  .flow-bar { display: flex; height: 14px; border-radius: var(--r-pill); overflow: hidden; gap: 3px; background: transparent; }
  .flow-bar span { min-width: 4px; }
  .fl-kept { background: var(--accent); }
  .fl-comm { background: var(--amber); }
  .fl-crew { flex: 1 1 0; background: var(--line-2); }
  .flow-legend { margin: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--s-4); }
  .flow-legend div { display: flex; flex-direction: column; gap: 4px; padding-left: var(--s-3); border-left: 1px solid var(--line); }
  .flow-legend div:first-child { padding-left: 0; border-left: 0; }
  .flow-legend dt { display: inline-flex; align-items: center; gap: 6px; font-size: var(--t-label); color: var(--ink-2); font-weight: 500; }
  .flow-legend dd { margin: 0; font-size: var(--t-lg); font-weight: 600; color: var(--ink-0); }
  .flow-legend div:first-child dd { font-family: var(--font-display); font-size: var(--t-xl); letter-spacing: -.008em; }
  .fl-dot { width: 8px; height: 8px; border-radius: 50%; }
  .fl-dot.kept { background: var(--accent); }
  .fl-dot.comm { background: var(--amber); }
  .fl-dot.crew { background: var(--line-2); }
  @media (max-width: 640px) {
    .flow-legend { grid-template-columns: 1fr 1fr; }
    .flow-legend div:nth-child(3) { padding-left: 0; border-left: 0; }
  }
  /* Tone lives in a 6px dot on the net label — the number stays ink. */
  .recap-net .recap-label::before {
    content: '';
    display: inline-block;
    width: 6px; height: 6px;
    border-radius: 50%;
    margin-right: 6px;
    vertical-align: middle;
    background: var(--ink-3);
  }
  .recap-net[data-tone="amber"] .recap-label::before { background: var(--amber); }
  .recap-net[data-tone="red"]   .recap-label::before { background: var(--negative); }
  .recap-net[data-tone="green"] .recap-label::before { background: var(--positive); }
  .recap-label { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; }
  .recap-value {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -.008em;
    line-height: 1.05;
  }
  .recap-net .recap-value { font-size: var(--t-xl); }
  .recap-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .recap-net :global(.btn) { margin-top: var(--s-2); align-self: flex-start; }

  /* ── Ledger filter — one segmented control, same voice as /admin. ── */
  .ledger-tabs {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    align-self: flex-start;
    max-width: 100%;
    overflow-x: auto;
  }
  .ledger-tab {
    appearance: none;
    position: relative;
    background: transparent;
    border: none;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    cursor: pointer;
    padding: 6px 11px;
    border-radius: var(--r-lg);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .ledger-tab::after { content: ''; position: absolute; inset: -8px 0; }
  .ledger-tab:hover { color: var(--ink-0); background: var(--fill-hover); }
  .ledger-tab.active { color: var(--ink-0); background: var(--bg-3); box-shadow: 0 1px 0 var(--edge) inset; }
  .ledger-tab-n { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .ledger-tab.active .ledger-tab-n { color: var(--ink-2); }

  /* ── Pay ledger — unboxed hairline rows with a running balance. ── */
  .ledg-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .ledg-row {
    display: grid;
    grid-template-columns: 90px 1fr 110px 110px 40px;
    align-items: center;
    gap: var(--s-3);
    padding: 9px 4px 9px 8px;
    border-left: 2px solid transparent;
    transition: background var(--d-fast) var(--ease-out), opacity 150ms var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .ledg-row + .ledg-row { border-top: 1px solid var(--line); }
  .ledg-row:hover { background: var(--fill-hover); }
  .ledg-head-row {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    padding-top: 4px;
    padding-bottom: 6px;
  }
  .ledg-head-row:hover { background: transparent; }

  /* Math that shows its receipts — hovering a recap cell fades every
     non-matching ledger row; matches pick up the cobalt rail. Pure opacity,
     no movement, no tinted fills. */
  .ledg-list[data-hover] .ledg-row:not(.ledg-head-row) { opacity: 0.35; }
  .ledg-list[data-hover="job"]    .ledg-row[data-kind="job"],
  .ledg-list[data-hover="cash"]   .ledg-row[data-kind="cash"],
  .ledg-list[data-hover="extras"] .ledg-row[data-kind="bonus"],
  .ledg-list[data-hover="extras"] .ledg-row[data-kind="deduction"],
  .ledg-list[data-hover="extras"] .ledg-row[data-kind="opening"],
  .ledg-list[data-hover="payout"] .ledg-row[data-kind="payout"] { opacity: 1; border-left-color: var(--accent); }

  .ledg-date { font-size: var(--t-xs); color: var(--ink-2); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ledg-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .ledg-label { font-size: var(--t-sm); color: var(--ink-1); font-weight: 600; letter-spacing: -0.005em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ledg-sub   { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* Ink-first amounts — the +/− sign carries direction; running is the
     anchor column so it reads darkest. */
  .ledg-amt { text-align: right; font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .ledg-amt.neg { color: var(--ink-2); }
  .ledg-running { text-align: right; font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .ledg-actions { display: inline-flex; align-items: center; justify-content: flex-end; }
  .ledg-link {
    appearance: none;
    position: relative;
    background: transparent;
    border: 1px solid var(--line);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    width: 24px;
    height: 24px;
    border-radius: var(--r-sm);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  /* Extend the tap target toward 44px without inflating the control. */
  .ledg-link::after { content: ''; position: absolute; inset: -10px; }
  .ledg-link:hover { background: var(--bg-3); border-color: var(--line-2); color: var(--ink-0); }

  /* ── Job rows — unboxed, hairline-separated, hover wash only. ── */
  .rows { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .rows li + li { border-top: 1px solid var(--line); }
  .row {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
    display: grid;
    grid-template-columns: 92px 1fr auto;
    gap: var(--s-3);
    align-items: center;
    padding: 10px 4px;
    border-radius: var(--r-sm);
    font: inherit;
    min-height: 44px;
    transition: background var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  .row:hover { background: var(--fill-hover); }
  .row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .row-date { font-size: var(--t-xs); color: var(--ink-2); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .row-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .row-slim .row-main { display: block; font-size: var(--t-sm); color: var(--ink-1); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row-name { font-size: var(--t-sm); color: var(--ink-1); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row-meta { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; }
  .row-side { display: inline-flex; align-items: center; gap: var(--s-3); }
  /* Channel + status as short colored text, not tinted chips. */
  .row-tag { font-size: var(--t-xs); font-weight: 600; letter-spacing: 0.01em; text-transform: capitalize; white-space: nowrap; }
  .row-tag[data-ch="online"] { color: var(--cwc-cobalt-2); }
  .row-tag[data-ch="direct"] { color: var(--ink-2); }
  .row-tag[data-ch="none"] { color: var(--ink-0); font-weight: 600; }
  .row-tag[data-st="paid"] { color: var(--ink-1); }
  .row-tag[data-st="done"] { color: var(--ink-0); font-weight: 600; }
  .row-tag[data-st="sched"] { color: var(--ink-3); }
  .row-amt {
    font-size: var(--t-sm);
    color: var(--ink-0);
    font-weight: 600;
    text-align: right;
    min-width: 72px;
  }
  .row-cut {
    font-size: var(--t-xs);
    color: var(--ink-1);
    font-weight: 600;
    text-align: right;
    min-width: 60px;
  }
  /* Pipeline rows: the commission isn't owed yet — paren-wrapped + dimmed
     so it reads "if this completes" instead of money on the pay sheet. */
  .row-cut.dim-cut { color: var(--ink-3); font-style: italic; }

  /* ── Responsive ── */
  @media (max-width: 720px) {
    .stat-row, .stat-row.stat-3 { grid-template-columns: 1fr 1fr; }
    .stat-cell { border-left: none; padding-left: 0; }
    /* Statement figures: two up, and the hairline resets on the new rhythm. */
    .stmt-figs { grid-template-columns: 1fr 1fr; }
    .sf:nth-child(3n + 1) { border-left: 1px solid var(--line); padding-left: var(--s-4); }
    .sf:nth-child(odd) { border-left: none; padding-left: 0; }
    /* Rank rows keep the ordinal, the name, the commission cost and the
       amount — the track and the meta count are the first to go. */
    .bar-row { grid-template-columns: 18px minmax(72px, 1fr) auto auto; }
    .br-bar, .br-count { display: none; }
    .recap-eq { display: none; }
    .recap-item, .recap-net { min-width: 0; flex-basis: 50%; border-left: none; padding: 0; }
    .row { grid-template-columns: 1fr auto; }
    .row-date { display: none; }
    .ledg-row { grid-template-columns: 1fr auto; row-gap: 4px; column-gap: var(--s-2); }
    .ledg-date { grid-column: 1; }
    .ledg-main { grid-column: 1 / -1; grid-row: 2; }
    .ledg-amt  { grid-column: 2; grid-row: 1; }
    .ledg-running { grid-column: 2; grid-row: 3; opacity: 0.7; }
    .ledg-actions { grid-column: 1; grid-row: 3; justify-content: flex-start; }
    .ledg-head-row { display: none; }
  }
  @media (max-width: 380px) {
    .stat-row, .stat-row.stat-3, .stat-row.stat-2 { grid-template-columns: minmax(0, 1fr); }
    .stmt-figs { grid-template-columns: minmax(0, 1fr); }
    .sf { border-left: none; padding-left: 0; }
  }
</style>
