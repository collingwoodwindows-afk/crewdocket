<script>
  import { store, createCleanerExtra, deleteCleanerExtra, restoreCleanerExtra, isAdminView } from './store.svelte.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { openJob } from './drills.svelte.js';
  import { money, moneyExact, fmtTime, todayISO, relativeDay, colorFor, initials, displayCleaner, payMethodLabel, shortDate } from './format.js';
  import { workerNoun, serviceTitleLabel } from './trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker = $derived(workerNoun({ cap: true }));
  import { pctForCleaner, hourlyRateFor, jobHours, computePayStats, jobCut, isJobDone, isJobPaid, isJobCash, diffDaysFromToday, normCleaner, extraCleanerOf, payoutCleanerOf, extraSignedAmount, isDataLossExtra } from './pay.js';
  import PayBasisEditor from './PayBasisEditor.svelte';
  import { rollupByCrew, rollupByService } from './jobcost.js';
  import {
    STATEMENT_PERIODS, resolvePeriod, buildStatement,
    statementCsv, statementFilename, statementText, downloadCsv
  } from './crewStatement.js';
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import DrillShell from './DrillShell.svelte';
  import ActivityFeed from './ActivityFeed.svelte';
  import PayoutModal from './PayoutModal.svelte';
  import CashBadge from './CashBadge.svelte';

  let payoutOpen = $state(false);

  // Inline extra/deduction form — collapsed by default; expands when admin
  // taps "Add extra". Stays in the Pay tab so the entry sits next to the
  // running ledger.
  let addExtraOpen = $state(false);
  let extraType   = $state('add');         // 'add' | 'deduct'
  let extraAmount = $state(0);
  let extraNote   = $state('');
  let extraDate   = $state('');            // empty = today (server default)
  let extraCash   = $state(0);             // cash the cleaner pocketed on this payout
  let extraBusy   = $state(false);
  // Net the payout moves on the ledger: + payout − cash kept (cash only
  // applies to an "add"; a deduction collecting cash makes no sense).
  const extraNet  = $derived((Number(extraAmount) || 0) - (extraType === 'add' ? (Number(extraCash) || 0) : 0));
  function resetExtra() { extraAmount = 0; extraNote = ''; extraDate = ''; extraCash = 0; }
  async function submitExtra() {
    if (extraBusy) return;
    const amt = Number(extraAmount) || 0;
    if (!amt || amt <= 0) { toast.error('Put in the amount — more than $0.'); return; }
    const cash = extraType === 'add' ? (Number(extraCash) || 0) : 0;
    extraBusy = true;
    try {
      await createCleanerExtra({
        cleanerName: displayName,
        amount: amt,
        type: extraType === 'deduct' ? 'deduct' : 'extra',
        note: extraNote || '',
        date: extraDate || null
      });
      // Paired cash-collected deduction — logged in the SAME action so the
      // net is right without remembering a second entry. Mirrors how the
      // away-job cash (Toronto, Dasal, Blue Mountain) already sits on the ledger.
      if (cash > 0) {
        await createCleanerExtra({
          cleanerName: displayName,
          amount: cash,
          type: 'deduct',
          note: (extraNote ? extraNote + ' — ' : '') + 'cash collected',
          date: extraDate || null
        });
      }
      toast.success(
        (extraType === 'deduct' ? 'Deduction' : 'Bonus') + ' logged'
        + (cash > 0 ? ` · ${money(cash)} cash deducted` : '')
      );
      resetExtra();
      addExtraOpen = false;
    } catch (e) {
      toast.error(actionFailed(extraType === 'deduct' ? 'log that deduction' : 'log that bonus', e));
    }
    finally { extraBusy = false; }
  }

  // ─── Remove one ledger adjustment ────────────────────────────────────────
  // This row moves what a person is paid, and it used to go on one bare ×:
  // no confirm, no snapshot, no way back except retyping it from memory. It
  // still goes on one tap — undo is the better answer than a dialog on a row
  // this small — but the row itself rides in the toast for eight seconds.
  let delBusyId = $state(null);
  async function removeAdjustment(extraId) {
    if (delBusyId != null) return;
    const snapshot = (store.cleanerExtras || []).find(e => e?.id === extraId) || null;
    delBusyId = extraId;
    try {
      await deleteCleanerExtra(extraId);
      toast.undo('Adjustment removed', () => restoreCleanerExtra(snapshot),
        { undoVerb: 'put the adjustment back' });
    } catch (e) {
      toast.error(actionFailed('delete that adjustment', e));
    } finally { delBusyId = null; }
  }

  let { cleanerKey = $bindable(null) } = $props();

  const open = $derived(cleanerKey !== null);
  const key  = $derived(cleanerKey ? String(cleanerKey).toLowerCase().trim() : null);

  // initials/colorFor are shared helpers from format.js (pro avatar palette)

  const displayName = $derived(key ? key.charAt(0).toUpperCase() + key.slice(1) : '');
  const ratePct = $derived(pctForCleaner(key));
  // Paid by the hour instead of a share (0 = a share of each job).
  const rateHourly = $derived(key ? hourlyRateFor(key) : 0);
  const canSetPay = $derived(['owner', 'admin'].includes(store.currentUser?.role));

  // Their jobs — normCleaner handles the 'Me (Owner)' / 'Me' / 'Owner' aliases.
  const theirJobs = $derived.by(() => {
    if (!key) return [];
    return store.jobs.filter(j => normCleaner(j.cleaner) === key);
  });

  // ─── O(1) client lookup ───────────────────────────────────────────────
  // Five separate {#each} blocks (upcoming, today, the 80-row audit table,
  // the cash ledger, the owed list) each ran `store.clients.find()` PER ROW,
  // so rendering the audit tab was 80 × the whole client book — and it re-ran
  // every time a filter pill was tapped. Indexed once per client-list change.
  // First entry wins on a duplicate id, which is the record `.find()` returned.
  const clientById = $derived.by(() => {
    const m = new Map();
    for (const c of (store.clients || [])) if (!m.has(c.id)) m.set(c.id, c);
    return m;
  });

  // One date-descending ordering of this cleaner's jobs, shared by the audit
  // table and the activity feed. The audit list used to re-sort the whole
  // history inside its own derivation, so every tap of a filter pill paid for
  // a fresh sort; the feed then sorted the identical array a second time.
  // Array#sort is stable, so one shared ordering is the same ordering both
  // callers were computing.
  const theirJobsByDate = $derived(
    theirJobs.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  );

  const today = $derived(todayISO());
  const todayJobs = $derived(theirJobs.filter(j => j.date === today));
  const upcomingJobs = $derived(theirJobs.filter(j => (j.date || '') >= today && !isJobDone(j)).sort((a, b) => (a.date || '').localeCompare(b.date || '')));
  const doneJobs    = $derived(theirJobs.filter(isJobDone).sort((a, b) => (b.date || '').localeCompare(a.date || '')));
  const owedJobs    = $derived(doneJobs.filter(j => !isJobPaid(j)));

  // Pass cleanerExtras + payoutRecords for legacy-parity netOwed math
  // (ready + extras − cash − paidOut). All values default to 0 when the
  // arrays are empty so the math degrades cleanly for cleaners who have no
  // extras logged yet.
  //
  // MUST receive the FULL store.jobs list, not `theirJobs`. computePayStats
  // scopes the work to this person itself (isMyJob), but its cashCollected
  // term runs cashCollectedBy() over whatever array it was handed — and a
  // cleaner regularly pockets cash on a job assigned to someone else (Duk
  // collects on Chris's house). Feeding it the pre-filtered `theirJobs`
  // silently dropped that cash, so this drill's netOwed could read HIGHER
  // than the same person's card on /crew and than their own /my-pay screen,
  // both of which pass the whole list. It also broke this drill internally:
  // the cash ledger + recap sub-count below are built from store.jobs, so
  // "3 cash jobs" sat next to a total that only counted one of them.
  const stats = $derived(computePayStats(
    store.jobs,
    key,
    store.cleanerExtras,
    store.payoutRecords
  ));

  // Their personal extras + payouts for the Pay tab ledger.
  // Use extraCleanerOf / payoutCleanerOf helpers so we catch legacy entries
  // that store the cleaner under `cleaner` (not `cleanerName`).
  const myExtras = $derived.by(() => {
    if (!key) return [];
    return (store.cleanerExtras || [])
      .filter(e => normCleaner(extraCleanerOf(e)) === key)
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  });
  const myPayouts = $derived.by(() => {
    if (!key) return [];
    return (store.payoutRecords || [])
      .filter(p => normCleaner(payoutCleanerOf(p)) === key)
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  });

  function inLastDays(iso, n) {
    const d = diffDaysFromToday(iso, today);
    return d >= 0 && d < n;
  }
  const weekDone   = $derived(doneJobs.filter(j => inLastDays(j.date, 7)));
  const monthDone  = $derived(doneJobs.filter(j => inLastDays(j.date, 30)));
  const earnedSum  = (arr) => arr.reduce((s, j) => s + jobCut(j), 0);
  const weekEarned = $derived(earnedSum(weekDone));
  const monthEarned= $derived(earnedSum(monthDone));

  // Cash jobs ledger — every done job where THIS cleaner is the cashCollector,
  // including jobs assigned to someone else that they collected on.
  //
  // This is the audit list behind `stats.cashCollected`, so it reproduces
  // pay.js → cashCollectedBy(key, jobsAfterCutoff(store.jobs, cutoff))
  // predicate for predicate — same source array, same done/cash/collector
  // tests, AND the same settlement cutoff. The cutoff filter is the load-
  // bearing part: without it this list showed pre-cutoff cash jobs that the
  // total deliberately excludes, so "5 cash jobs · −$430" never added up.
  // One pass, not four chained filters each allocating another copy of the
  // whole job list. Predicates run in the same order and survivors keep their
  // relative order, so the sort below sees the identical array — and the
  // ledger built from it sums to the identical total.
  const cashJobs = $derived.by(() => {
    if (!key) return [];
    const cutoff = stats.cutoffDate || null;
    const out = [];
    for (const j of (store.jobs || [])) {
      if (!isJobDone(j)) continue;
      if (String(j.payMethod || '').toLowerCase() !== 'cash') continue;
      if (normCleaner(j.cashCollector) !== key) continue;
      if (cutoff && j.date && String(j.date) < cutoff) continue;
      out.push(j);
    }
    return out.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  });

  // 12-week earnings buckets — rolling 7-day windows anchored on today
  // (bucket 11 ends today). Feeds the recent-earnings recap in Overview.
  const weekly = $derived.by(() => {
    const today0 = new Date(today + 'T12:00:00');
    const out = new Array(12).fill(0);
    for (const j of doneJobs) {
      if (!j.date) continue;
      const jd = new Date(j.date + 'T12:00:00');
      const dayDiff = Math.floor((today0 - jd) / 86_400_000);
      const weekIdx = 11 - Math.floor(dayDiff / 7);
      if (weekIdx >= 0 && weekIdx < 12) out[weekIdx] += jobCut(j);
    }
    return out;
  });
  // The recap's comparative facts — what the cleaner has been earning,
  // stated as numbers: last three weeks, the week-over-week delta, and
  // the 12-week total / weekly average.
  const thisWeekEarn  = $derived(weekly[11] || 0);
  const lastWeekEarn  = $derived(weekly[10] || 0);
  const priorWeekEarn = $derived(weekly[9] || 0);
  const weekDelta     = $derived(thisWeekEarn - lastWeekEarn);
  const twelveWkTotal = $derived(weekly.reduce((s, v) => s + v, 0));
  const twelveWkAvg   = $derived(twelveWkTotal / 12);
  // Best of the twelve, and where this week sits against the run rate. A
  // week's earnings on their own say nothing — "$420" is a good week or a bad
  // one only against this person's own history, which is what these two say.
  const bestWeek = $derived.by(() => {
    let idx = 0;
    for (let i = 1; i < weekly.length; i++) if (weekly[i] > weekly[idx]) idx = i;
    const ago = 11 - idx;
    return {
      value: weekly[idx] || 0,
      label: ago === 0 ? 'this week' : ago === 1 ? 'last week' : ago + ' weeks ago'
    };
  });
  const vsAvg = $derived(Math.round((thisWeekEarn - twelveWkAvg) * 100) / 100);

  // ─── What this person's work earns the BUSINESS ────────────────────────
  // Every other figure on this drill is what the crew member is paid.
  // jobcost.js already computes the other side off the same pay.js
  // primitives — owner revenue − crew cost − sales commission per job, with
  // owner-run labour at $0 — and rolls it up per crew member with an honest
  // timed-hours denominator. Owner-only: it is the business's margin, not
  // the crew member's business, and this drill is reachable by anyone the
  // openCleaner() call is wired into.
  const isOwnerView = $derived(isAdminView());
  const crewRows   = $derived(isOwnerView ? rollupByCrew(store.jobs) : []);
  const myProfit   = $derived(crewRows.find(r => r.key === key) || null);
  // rollupByCrew sorts best-$/hour first (rows with no timed jobs after every
  // measured one), so the position IS the ranking — stated, never implied.
  const myRank     = $derived.by(() => {
    const i = crewRows.findIndex(r => r.key === key);
    return i < 0 ? null : { rank: i + 1, of: crewRows.length };
  });
  const bestRate   = $derived(crewRows.find(r => r.profitPerHour != null) || null);
  // What this person actually works on, ranked by what the business keeps.
  // Same rollup module, this person's completed jobs only.
  const myServices = $derived(isOwnerView ? rollupByService(doneJobs) : []);

  let tab = $state('overview');

  // ─── All-jobs audit filter ───
  // all    = every job, scheduled + done + paid
  // done   = completed work (the only thing on the pay sheet)
  // paid   = done AND client has paid (commission/cut is realised)
  // future = pipeline (scheduled, not yet done — explicitly NOT on pay)
  // flag   = jobs where snapshot pct != current pct (Windfall fix lane)
  let auditFilter = $state('all');

  // Jobs whose snapshotted cleanerPctApplied disagrees with the cleaner's
  // current pct. Common cause: the legacy admin app stamped a wrong
  // percentage at done-time, or the rate changed since. Sam wanted a way
  // to spot these (the Windfall jobs that were paying Duk a non-30% rate).
  const flaggedJobs = $derived.by(() => {
    if (!key) return [];
    const current = ratePct;
    return theirJobs.filter(j => {
      const snap = Number(j?.cleanerPctApplied);
      if (!Number.isFinite(snap) || snap === 0) return false;
      return Math.abs(snap - current) > 0.001;
    });
  });

  const auditList = $derived.by(() => {
    const sorted = theirJobsByDate;
    if (auditFilter === 'all')    return sorted;
    if (auditFilter === 'done')   return sorted.filter(isJobDone);
    if (auditFilter === 'paid')   return sorted.filter(j => isJobDone(j) && isJobPaid(j));
    if (auditFilter === 'future') return sorted.filter(j => !isJobDone(j));
    // Filter the already-ordered list rather than re-sorting a second one:
    // flaggedJobs is a subset of theirJobs, so its date-descending order is
    // this list's order restricted to those members.
    if (auditFilter === 'flag')   { const f = new Set(flaggedJobs); return sorted.filter(j => f.has(j)); }
    return sorted;
  });

  // Activity events
  const events = $derived.by(() => {
    const out = [];
    for (const j of theirJobsByDate.slice(0, 30)) {
      if (isJobDone(j)) out.push({ at: j.completedAt || j.date, label: 'Completed job', sub: relativeDay(j.date) + ' · ' + moneyExact(j.total) + ' (+' + moneyExact(jobCut(j)) + ')', tone: 'green' });
      else if (j.status === 'confirmed') out.push({ at: j.date, label: 'Job confirmed', sub: relativeDay(j.date), tone: 'cobalt' });
      else out.push({ at: j._createdAt || j.date, label: 'Job assigned', sub: relativeDay(j.date), tone: 'dim' });
    }
    return out;
  });

  // ─── Unified pay ledger ───
  // Every dollar movement affecting net-owed for this cleaner, in
  // chronological order, with a running balance column. This is the
  // single source of audit truth — if a number on the recap looks wrong,
  // Sam can scroll the ledger and find the row that explains it.
  //
  // Composition:
  //   • Job earnings  → +jobCut (only when client has paid → "ready")
  //   • Cash kept     → −job.total (when cleaner is the cash collector)
  //   • Extras        → signed amount (+ bonus, − deduction)
  //   • Payouts       → −amount (cash settled out)
  //
  // Post-cutoff rows only (the PDL extra IS the opening balance line —
  // it shows as the first entry with a special "opening balance" tone).
  //
  // Filter state lets Sam slice the ledger — useful when reconciling.
  let ledgerFilter = $state('all');  // all | jobs | cash | extras | payouts
  // Which recap tile is hovered — drives the ledger receipt-highlight
  // (non-matching rows fade so each term of the equation shows its rows).
  let recapHover = $state(null);
  const ledgerAll = $derived.by(() => {
    if (!key) return [];
    const cutoff = stats.cutoffDate || null;
    const rows = [];

    // Job earnings — ready-to-pay model: only client-paid done jobs count.
    // Unpaid done jobs show in the "AR pending" recap, not the ledger.
    for (const j of doneJobs) {
      if (cutoff && j.date && String(j.date) < cutoff) continue;
      if (!isJobPaid(j)) continue;
      const cut = jobCut(j);
      const client = clientById.get(j.clientId);
      rows.push({
        key: 'job:' + j.id,
        date: j.date || '',
        sortDate: j.completedAt || j.paidAt || j.date || '',
        kind: 'job',
        label: 'Job · ' + (client?.name || 'Unknown'),
        sub: j.service || serviceTitleLabel(),
        gross: Number(j.total) || 0,
        amount: +cut,
        clickable: true,
        jobId: j.id
      });
    }

    // Cash kept — every cash job where THIS cleaner was the cash collector.
    // The cleaner pocketed the FULL gross; we deduct it from what we owe.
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

    // Extras — bonuses (+) and deductions (−). The PDL extra is special: it
    // anchors the cutoff AND adds the opening-balance debt to the ledger
    // (so Sam doesn't lose visibility into "what we owed before the wipe").
    // It is dated ON the cutoff, so the `< cutoff` skip keeps it.
    //
    // Two fixes here, both of which stopped the running balance from landing
    // on stats.netOwed: this loop had no cutoff filter at all (jobs, cash and
    // payouts all had one), and it re-derived the sign with Math.abs instead
    // of asking pay.js. extraSignedAmount() does NOT abs the amount, so a row
    // stored as a negative "add" flipped positive here and negative in the
    // total the ledger claims to explain.
    for (const e of myExtras) {
      if (cutoff && e.date && String(e.date) < cutoff) continue;
      const signed = extraSignedAmount(e);
      const isPdl = isDataLossExtra(e);
      rows.push({
        key: 'extra:' + e.id,
        date: e.date || '',
        sortDate: e.date || '',
        kind: isPdl ? 'opening' : (e.type === 'deduct' ? 'deduction' : 'bonus'),
        label: isPdl ? 'Opening balance · pre data-loss' : (e.type === 'deduct' ? 'Deduction' : 'Bonus'),
        sub: e.note || e.label || '',
        amount: signed,
        extraId: e.id,
        deletable: !isPdl
      });
    }

    // Payouts — money already settled out (e-transfer, cash, etc.).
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

    // Sort oldest → newest so the running balance reads naturally.
    rows.sort((a, b) => String(a.sortDate).localeCompare(String(b.sortDate)));

    // Walk forward computing the running balance after each row.
    let running = 0;
    for (const r of rows) {
      running = Math.round((running + r.amount) * 100) / 100;
      r.running = running;
    }

    // Sort newest → oldest for display (most-recent activity on top), but
    // keep the running balance computed against the chronological order.
    rows.reverse();
    return rows;
  });
  // One tally pass instead of four filter passes over the same ledger.
  const ledgerCounts = $derived.by(() => {
    let jobs = 0, cash = 0, extras = 0, payouts = 0;
    for (const r of ledgerAll) {
      if (r.kind === 'job') jobs += 1;
      else if (r.kind === 'cash') cash += 1;
      else if (r.kind === 'bonus' || r.kind === 'deduction' || r.kind === 'opening') extras += 1;
      else if (r.kind === 'payout') payouts += 1;
    }
    return { all: ledgerAll.length, jobs, cash, extras, payouts };
  });
  const ledgerRows = $derived.by(() => {
    if (ledgerFilter === 'jobs')    return ledgerAll.filter(r => r.kind === 'job');
    if (ledgerFilter === 'cash')    return ledgerAll.filter(r => r.kind === 'cash');
    if (ledgerFilter === 'extras')  return ledgerAll.filter(r => r.kind === 'bonus' || r.kind === 'deduction' || r.kind === 'opening');
    if (ledgerFilter === 'payouts') return ledgerAll.filter(r => r.kind === 'payout');
    return ledgerAll;
  });

  // ─── Statement — "what did I earn last period" ───────────────────────────
  // The ledger below answers "prove every dollar"; this answers the question
  // a crew member actually opens with. Pick a window, see the period's own
  // numbers, take the CSV (T4A season) or copy a two-line recap to text them.
  //
  // buildStatement does no arithmetic: it narrows store.jobs / cleanerExtras /
  // payoutRecords to the window and calls the same computePayStats this drill
  // already runs, so a statement can't disagree with the recap above it.
  let stmtKey  = $state('ytd');
  let stmtFrom = $state('');
  let stmtTo   = $state('');

  const stmtPeriod = $derived(
    stmtKey === 'custom'
      ? resolvePeriod('custom', today, { from: stmtFrom, to: stmtTo })
      : resolvePeriod(stmtKey, today)
  );
  const statement = $derived(key
    ? buildStatement({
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
    } catch (e) {
      toast.error(actionFailed('copy that summary', e));
    }
  }

  function close() { cleanerKey = null; }
</script>

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="xl" onclose={close}>
  {#snippet children()}
    {#if key}
      <DrillShell
        accent={stats.netOwed > 0 ? 'amber' : stats.netOwed < 0 ? 'red' : 'green'}
        avatarText={initials(displayName)}
        avatarColor={colorFor(displayName)}
        eyebrow={Worker}
        title={displayName}
        amount={money(Math.abs(stats.netOwed))}
        amountSub={stats.netOwed > 0
          ? `you owe ${displayName} · ready ${money(stats.readyToPayOut)}${stats.owedNow > 0 ? ` · ${money(stats.owedNow)} AR` : ''}`
          : stats.netOwed < 0
            ? `${displayName} owes back · cash collected exceeds work done`
            : `square · paid up to date`}
        bind:active={tab}
        tabs={[
          { key: 'overview', label: 'Overview' },
          { key: 'today',    label: 'Today',     count: todayJobs.length },
          { key: 'jobs',     label: 'All jobs',  count: theirJobs.length },
          { key: 'pay',      label: 'Pay' },
          { key: 'activity', label: 'Activity' }
        ]}
        facts={[
          // Reference, not alarms — same rule as the other drills' rails.
          // The hero already carries the balance; these are the four numbers
          // Sam reaches for before phoning a crew member.
          { label: 'Rate',       value: rateHourly > 0 ? money(rateHourly) + '/h' : Math.round(ratePct * 100) + '%' },
          { label: 'This week',  value: weekDone.length + (weekDone.length === 1 ? ' job · ' : ' jobs · ') + money(weekEarned) },
          { label: 'This month', value: monthDone.length + (monthDone.length === 1 ? ' job · ' : ' jobs · ') + money(monthEarned) },
          { label: 'Last job',   value: doneJobs[0]?.date ? relativeDay(doneJobs[0].date) : 'Never' }
        ]}
      >
        {#snippet statusRow()}
          <!-- ONE pill vocabulary — flat, hairline-edged, sentence case. Tone
               is the 6px dot; the rate / week / last-job reference lives in
               the facts rail, so this row is state only. -->
          <span class="pill">{stats.doneCount} done · {stats.paidCount} {rateHourly > 0 ? 'ready' : 'client-paid'}</span>
          {#if stats.cashCollected > 0}<span class="pill" data-tone="amber"><i class="pd"></i>{money(stats.cashCollected)} cash held</span>{/if}
          {#if stats.cutoffDate}<span class="pill" title="Pre Data Loss cutoff — pre-{stats.cutoffDate} work is hidden">cutoff {stats.cutoffDate}</span>{/if}
        {/snippet}

        {#snippet primary()}
          {#if stats.netOwed > 0}
            <Button variant="primary" size="md" onclick={() => { payoutOpen = true; }}>
              {#snippet icon()}<Icon name="dollar" size={14} />{/snippet}
              {#snippet children()}Settle up · pay {money(stats.netOwed)}{/snippet}
            </Button>
          {/if}
          {#if todayJobs.length > 0}
            <Button variant={stats.netOwed > 0 ? 'secondary' : 'primary'} size="md" onclick={() => tab = 'today'}>
              {#snippet children()}View today ({todayJobs.length}){/snippet}
            </Button>
          {/if}
          <Button variant="ghost" size="md" onclick={() => tab = 'pay'}>
            {#snippet children()}Pay ledger →{/snippet}
          </Button>
        {/snippet}

        {#snippet children()}
          {#if tab === 'overview'}
            <!-- Net-owed math recap. The hero shows the final number; this
                 strip shows the FOUR INPUTS that produce it, so Sam can see
                 the math at a glance without going to the Pay tab. Each
                 sub-tile is clickable → jumps to the detail view in Pay. -->
            <section class="recap" aria-label="How net owed is calculated">
              <button class="recap-item" type="button" onclick={() => tab = 'pay'}>
                <span class="recap-label">Ready</span>
                <span class="recap-value mono num pos">+ {money(stats.readyToPayOut)}</span>
                <span class="recap-sub">{stats.paidCount} {rateHourly > 0 ? 'ready' : 'client-paid'}</span>
              </button>
              {#if stats.extrasTotal !== 0}
                <button class="recap-item" type="button" onclick={() => tab = 'pay'}>
                  <span class="recap-label">Extras</span>
                  <span class="recap-value mono num" class:pos={stats.extrasTotal > 0} class:neg={stats.extrasTotal < 0}>
                    {stats.extrasTotal > 0 ? '+ ' : '− '}{money(Math.abs(stats.extrasTotal))}
                  </span>
                  <span class="recap-sub">bonuses &amp; deductions</span>
                </button>
              {/if}
              {#if stats.cashCollected > 0}
                <button class="recap-item" type="button" onclick={() => tab = 'pay'}>
                  <span class="recap-label">Cash held</span>
                  <span class="recap-value mono num neg">− {money(stats.cashCollected)}</span>
                  <span class="recap-sub">{cashJobs.length} cash job{cashJobs.length === 1 ? '' : 's'}</span>
                </button>
              {/if}
              {#if stats.paidOut > 0}
                <button class="recap-item" type="button" onclick={() => tab = 'pay'}>
                  <span class="recap-label">Paid out</span>
                  <span class="recap-value mono num neg">− {money(stats.paidOut)}</span>
                  <span class="recap-sub">post-cutoff payouts</span>
                </button>
              {/if}
              <div class="recap-eq">=</div>
              <div class="recap-net" data-tone={stats.netOwed > 0 ? 'amber' : stats.netOwed < 0 ? 'red' : 'green'}>
                <span class="recap-label">{stats.netOwed > 0 ? 'You owe' : stats.netOwed < 0 ? 'Owes back' : 'Square'}</span>
                <span class="recap-value mono num">{money(Math.abs(stats.netOwed))}</span>
                {#if stats.owedNow > 0}<span class="recap-sub">+ {money(stats.owedNow)} AR pipeline</span>{/if}
              </div>
            </section>

            {#if theirJobs.length === 0}
              <!-- Nobody's first week should look like a broken screen. Every
                   panel below this point would print zeros; say what is
                   missing and what fills it instead. The recap above stays,
                   because a brand-new crew member can still carry a balance
                   from an adjustment logged before their first job. -->
              <section class="block">
                <div class="block-head-row">
                  <h4 class="lead">No jobs assigned to {displayName} yet</h4>
                  <span class="dim">{rateHourly > 0 ? `paid ${money(rateHourly)} an hour` : `paid at ${Math.round(ratePct * 100)}% of the job`}</span>
                </div>
                <p class="dim">
                  Their workload, weekly earnings and pay ledger all build from jobs where
                  {displayName} is the assigned cleaner — put their name on a job and everything on
                  this drill starts filling in, including the statement and the CSV export on the
                  Pay tab. Adjustments logged on the Pay tab work before that first job, which is
                  why the balance above is still live.
                </p>
              </section>
            {:else}
            <div class="grid-2">
              <section class="block">
                <h4>Workload</h4>
                <div class="tiles tiles-3">
                  <div class="tile">
                    <span class="tl-label">Today</span>
                    <span class="tl-value mono num">{todayJobs.length}</span>
                    <span class="tl-sub">{todayJobs.filter(j => j.status === 'confirmed').length} confirmed · {todayJobs.filter(isJobDone).length} done</span>
                  </div>
                  <div class="tile">
                    <span class="tl-label">This week</span>
                    <span class="tl-value mono num">{weekDone.length}</span>
                    <span class="tl-sub mono num">{money(weekEarned)}</span>
                  </div>
                  <div class="tile">
                    <span class="tl-label">This month</span>
                    <span class="tl-value mono num">{monthDone.length}</span>
                    <span class="tl-sub mono num">{money(monthEarned)}</span>
                  </div>
                </div>
              </section>

              <section class="block">
                <h4>Recent earnings</h4>
                <!-- The numbers, not a curve: last three 7-day buckets with
                     the week-over-week delta, then the 12-week total. Same
                     label / value rhythm as the Workload tiles beside it. -->
                <ul class="wk-rows">
                  <li class="wk-row">
                    <span class="wk-main">
                      <span class="wk-label">This week</span>
                      <!-- Two baselines, because one is never enough: the week
                           before it (direction) and their own 12-week run rate
                           (is this a normal week for this person). -->
                      <span class="wk-sub mono num">
                        {weekDelta === 0
                          ? 'level with last week'
                          : `${weekDelta > 0 ? '+ ' : '− '}${money(Math.abs(weekDelta))} vs last week`}
                        {#if twelveWkTotal > 0}
                          · {vsAvg === 0 ? 'on their average' : `${vsAvg > 0 ? '+ ' : '− '}${money(Math.abs(vsAvg))} vs average`}
                        {/if}
                      </span>
                    </span>
                    <span class="wk-amt mono num">{money(thisWeekEarn)}</span>
                  </li>
                  <li class="wk-row">
                    <span class="wk-main"><span class="wk-label">Last week</span></span>
                    <span class="wk-amt mono num">{money(lastWeekEarn)}</span>
                  </li>
                  <li class="wk-row">
                    <span class="wk-main"><span class="wk-label">2 weeks ago</span></span>
                    <span class="wk-amt mono num">{money(priorWeekEarn)}</span>
                  </li>
                  <li class="wk-row">
                    <span class="wk-main">
                      <span class="wk-label">Best of the 12</span>
                      <span class="wk-sub">{twelveWkTotal > 0 ? bestWeek.label : 'no completed work in the window'}</span>
                    </span>
                    <span class="wk-amt mono num">{money(bestWeek.value)}</span>
                  </li>
                  <li class="wk-row wk-total">
                    <span class="wk-main"><span class="wk-label">12-week total</span></span>
                    <span class="wk-amt mono num">{money(twelveWkTotal)}</span>
                  </li>
                </ul>
                <p class="dim mono num">{money(twelveWkAvg)}/wk average · {money(stats.lifetimeEarned)} lifetime</p>
              </section>
            </div>

            {#if isOwnerView && myProfit}
              <!-- ── The other side of the pay question ──
                   Everything above is what {displayName} is PAID. This is
                   what the business kept on the work they did — jobcost.js's
                   rollupByCrew, built from the same pay.js primitives, so it
                   reconciles with the Owner drill's P&L to the cent. Owner
                   view only: it is the business's margin, not the crew
                   member's business. -->
              <section class="block">
                <div class="block-head-row">
                  <h4 class="lead">What the business kept on their work</h4>
                  <span class="dim">
                    completed basis · {myProfit.count} job{myProfit.count === 1 ? '' : 's'}
                    {#if myRank}· {myRank.rank} of {myRank.of} by profit per hour{/if}
                  </span>
                </div>
                <div class="tiles tiles-3">
                  <div class="tile">
                    <span class="tl-label">Revenue on their jobs</span>
                    <span class="tl-value mono num">{money(myProfit.revenue)}</span>
                    <!-- Their cut is what THEY earn; what it costs the business
                         is $0 on owner-run work, which is why the two figures
                         can differ and the kept column below uses the cost. -->
                    <span class="tl-sub mono num">{money(myProfit.crewPay)} their cut{myProfit.ownerRun ? ' · costed at $0' : ''}</span>
                  </div>
                  <div class="tile">
                    <span class="tl-label">Business kept</span>
                    <span class="tl-value mono num">{money(myProfit.grossProfit)}</span>
                    <span class="tl-sub">{myProfit.margin == null ? 'no revenue yet' : Math.round(myProfit.margin * 100) + '% of that revenue'}</span>
                  </div>
                  <div class="tile">
                    <span class="tl-label">Per hour on site</span>
                    <span class="tl-value mono num">{myProfit.profitPerHour != null ? money(myProfit.profitPerHour) : '—'}</span>
                    <span class="tl-sub">
                      {#if myProfit.timedCount === 0}
                        no arrive→done stamps yet
                      {:else if bestRate && bestRate.key !== key && bestRate.profitPerHour != null}
                        {myProfit.timedCount} of {myProfit.count} timed · best on the crew is {money(bestRate.profitPerHour)}
                      {:else}
                        {myProfit.timedCount} of {myProfit.count} job{myProfit.count === 1 ? '' : 's'} timed
                      {/if}
                    </span>
                  </div>
                </div>

                {#if myServices.length > 1}
                  <ul class="wk-rows">
                    {#each myServices.slice(0, 5) as s (s.key)}
                      <li class="wk-row">
                        <span class="wk-main">
                          <span class="wk-label">{s.label}</span>
                          <span class="wk-sub mono num">
                            {s.count} job{s.count === 1 ? '' : 's'} · {money(s.revenue)} revenue{s.margin != null ? ` · keeps ${Math.round(s.margin * 100)}%` : ''}
                          </span>
                        </span>
                        <span class="wk-amt mono num">{money(s.grossProfit)}</span>
                      </li>
                    {/each}
                  </ul>
                {/if}

                <p class="dim">
                  Owner revenue on their completed jobs, less their own cut and any sales
                  commission on the same work — paid or not, because a crew member is judged on
                  what they delivered rather than on how fast the client's cheque cleared. The
                  per-hour figure divides gross profit on TIMED jobs only by their arrive→done
                  hours, so untimed work counts in the profit column and never in the rate.
                  {#if myProfit.ownerRun}
                    These are owner-run jobs: the labour is costed at $0 because the owner's cut
                    stays in the company, so this per-hour is the business's take, not a wage.
                  {/if}
                  Materials and fuel aren't tracked in the app yet, so this is gross profit, not
                  full job cost.
                </p>
              </section>
            {/if}

            <section class="block">
              <h4>Upcoming</h4>
              {#if upcomingJobs.length === 0}
                <p class="dim">Nothing on the schedule.</p>
              {:else}
                <ul class="rows">
                  {#each upcomingJobs.slice(0, 10) as j, i (`u-${j.id ?? i}`)}
                    {@const c = clientById.get(j.clientId)}
                    <li>
                      <button class="row" type="button" onclick={() => { close(); openJob(j.id); }}>
                        <!-- One WHEN cell — date + time share the first track.
                             As siblings they were a 4th grid child in a
                             3-track row, which auto-placed the amount cluster
                             onto a stray second row. -->
                        <span class="row-when">
                          <span class="row-date mono">{relativeDay(j.date)}</span>
                          <span class="row-time mono">{fmtTime(j.time)}</span>
                        </span>
                        <span class="row-main">
                          <span class="row-name">{c?.name || 'Unknown'}</span>
                          {#if j.service}<span class="row-meta">{j.service}</span>{/if}
                        </span>
                        <span class="row-side">
                          {#if isJobCash(j)}<CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />{/if}
                          <span class="row-amt mono num">{moneyExact(j.total)}</span>
                        </span>
                      </button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </section>
            {/if}
          {/if}

          {#if tab === 'today'}
            {#if todayJobs.length === 0}
              <div class="empty">
                <p>Nothing on the schedule for {displayName} today.</p>
                {#if upcomingJobs[0]}
                  <button class="empty-link" type="button" onclick={() => { const to = upcomingJobs[0].id; close(); openJob(to); }}>
                    Next job {relativeDay(upcomingJobs[0].date)}{upcomingJobs[0].time ? ' · ' + fmtTime(upcomingJobs[0].time) : ''} →
                  </button>
                {/if}
              </div>
            {:else}
              <section class="block">
                <h4>Today · {todayJobs.length} job{todayJobs.length === 1 ? '' : 's'} · {money(todayJobs.reduce((s, j) => s + (Number(j.total) || 0), 0))}</h4>
                <ul class="rows">
                  {#each todayJobs as j, i (`t-${j.id ?? i}`)}
                    {@const c = clientById.get(j.clientId)}
                    {@const isDone = isJobDone(j)}
                    {@const isConf = j.status === 'confirmed'}
                    {@const isPaid = isJobPaid(j)}
                    {@const isCash = isJobCash(j)}
                    <li>
                      <button class="row row-today" type="button" onclick={() => { close(); openJob(j.id); }}>
                        <span class="row-time mono">{fmtTime(j.time)}</span>
                        <span class="row-main">
                          <span class="row-name">{c?.name || 'Unknown'}</span>
                          {#if j.service}<span class="row-meta">{j.service}</span>{/if}
                        </span>
                        <span class="row-side">
                          {#if isCash}
                            <CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />
                          {:else if isPaid}
                            <span class="row-pill r-paid">Paid</span>
                          {/if}
                          <span class="row-pill" data-tone={isDone ? 'green' : isConf ? 'cobalt' : 'amber'}>
                            {isDone ? 'Done' : isConf ? 'Confirmed' : 'Booked'}
                          </span>
                          <span class="row-amt mono num">{moneyExact(j.total)}</span>
                          <span class="row-cut mono num">+{moneyExact(jobCut(j))}</span>
                        </span>
                      </button>
                    </li>
                  {/each}
                </ul>
              </section>
            {/if}
          {/if}

          {#if tab === 'jobs'}
            <!-- All jobs · AUDIT MODE. Every parameter that feeds the pay
                 math is visible per-row: status, gross, the % rate used,
                 the cut, payment method, cash collector. Snapshot mismatch
                 rows (jobs where cleanerPayout was snapshotted at a
                 different rate than the cleaner's current %) get an amber
                 flag so Sam can spot stale data (the Windfall jobs that
                 paid Duk the wrong rate). -->
            <section class="block">
              <header class="jobs-head">
                <h4 class="lead">All jobs · {auditList.length}{auditFilter !== 'all' ? ` of ${theirJobs.length}` : ''}</h4>
                <div class="jobs-tabs">
                  {#each [
                    { k: 'all',    l: 'All',       n: theirJobs.length },
                    { k: 'done',   l: 'Done',      n: doneJobs.length },
                    { k: 'paid',   l: 'Done & paid', n: doneJobs.filter(isJobPaid).length },
                    { k: 'future', l: 'Pipeline',  n: theirJobs.filter(j => !isJobDone(j)).length },
                    { k: 'flag',   l: 'Flagged',   n: flaggedJobs.length, warn: flaggedJobs.length > 0 }
                  ] as opt}
                    <button class="jobs-tab" type="button" class:active={auditFilter === opt.k} onclick={() => auditFilter = opt.k}>
                      {opt.l}
                      <span class="jobs-tab-n" class:warn={opt.warn}>{opt.n}</span>
                    </button>
                  {/each}
                </div>
              </header>

              {#if flaggedJobs.length > 0 && auditFilter !== 'flag'}
                <button class="flag-callout" type="button" onclick={() => auditFilter = 'flag'}>
                  <span class="flag-dot"></span>
                  <span class="flag-text">
                    <strong>{flaggedJobs.length} job{flaggedJobs.length === 1 ? '' : 's'} have a stale snapshot rate</strong>
                    <span>cleanerPayout was locked at a different % than {displayName}'s current {Math.round(ratePct * 100)}% — review and refresh</span>
                  </span>
                  <span class="flag-cta">Review →</span>
                </button>
              {/if}

              {#if auditList.length === 0}
                <p class="dim">No jobs in this view — try another filter above.</p>
              {:else}
              <ul class="audit-rows">
                <li class="audit-header">
                  <span>Date</span>
                  <span>Client &amp; service</span>
                  <span class="ar-right">Status</span>
                  <span class="ar-right">Gross</span>
                  <span class="ar-right">Rate</span>
                  <span class="ar-right">Cut</span>
                  <span>Payment</span>
                </li>
                {#each auditList.slice(0, 80) as j, i (`a-${j.id ?? i}`)}
                  {@const c = clientById.get(j.clientId)}
                  {@const isDone = isJobDone(j)}
                  {@const isPaid = isJobPaid(j)}
                  {@const currentPct = pctForCleaner(j.cleaner)}
                  {@const snapshotPct = Number(j.cleanerPctApplied) || null}
                  {@const computedCut = (Number(j.total) || 0) * currentPct}
                  {@const actualCut = jobCut(j)}
                  {@const hourlyJob = j.cleanerPayBasis === 'hourly' || (!isDone && hourlyRateFor(j.cleaner) > 0)}
                  {@const mismatch = !hourlyJob && snapshotPct != null && Math.abs(snapshotPct - currentPct) > 0.001}
                  {@const isCash = String(j.payMethod || '').toLowerCase() === 'cash'}
                  <li class="audit-row" class:mismatch>
                    <button class="ar-btn" type="button" onclick={() => { close(); openJob(j.id); }}>
                      <span class="ar-date mono">{j.date || '—'}</span>
                      <span class="ar-main">
                        <span class="ar-name">{c?.name || 'Unknown'}</span>
                        {#if j.service}<span class="ar-meta">{j.service}</span>{/if}
                      </span>
                      <span class="ar-right">
                        <span class="ar-pill" data-tone={isDone ? (isPaid ? 'green' : 'amber') : 'cobalt'}>
                          {isDone ? (isPaid ? 'Paid' : 'Done') : j.status === 'confirmed' ? 'Confirmed' : 'Booked'}
                        </span>
                      </span>
                      <span class="ar-right mono num">{money(Number(j.total) || 0)}</span>
                      <span class="ar-right ar-rate mono num" class:mismatch>
                        {#if hourlyJob}{Number(j.cleanerHoursApplied) || jobHours(j)} h{:else}{Math.round(currentPct * 100)}%{/if}
                        {#if mismatch}<span class="ar-rate-snap" title="Snapshot rate at done-time">→{Math.round(snapshotPct * 100)}%</span>{/if}
                      </span>
                      <span class="ar-right ar-cut mono num" class:dim-cut={!isDone}>
                        {isDone ? '+' : '('}{money(actualCut)}{isDone ? '' : ')'}
                      </span>
                      <span class="ar-pay">
                        {#if isCash}
                          <span class="ar-pill" data-tone="amber">cash{j.cashCollector ? ' · ' + j.cashCollector : ' · no collector'}</span>
                        {:else if j.payMethod}
                          <span class="ar-method">{payMethodLabel(j.payMethod)}</span>
                        {:else}
                          <span class="ar-method-dim">—</span>
                        {/if}
                      </span>
                    </button>
                  </li>
                {/each}
              </ul>
              {#if auditList.length > 80}
                <p class="dim center">Showing first 80 of {auditList.length}. Use filter pills above to narrow.</p>
              {/if}
              {/if}
            </section>
          {/if}

          {#if tab === 'pay'}
            {#if canSetPay}
              <!-- How they are paid, set where the owner is looking at them. -->
              <section class="pay-basis" aria-label="How {displayName} is paid">
                <PayBasisEditor personKey={key} name={displayName} />
              </section>
            {/if}
            <!-- ── REDESIGNED PAY TAB ── ──────────────────────────────
                 1. Hero recap — same component as Overview, restates the
                    net-owed math so Sam always knows where the number
                    comes from.
                 2. Add extra / deduction — inline collapsed form. Stays
                    near the top so logging an adjustment is one click.
                 3. Unified ledger — every transaction in chronological
                    order, with a running balance column. The audit
                    centerpiece. Filterable (jobs / cash / extras /
                    payouts) so Sam can isolate by category.
                 4. AR pipeline list — collapsed below (jobs that aren't
                    yet ready-to-pay but are coming).
              ────────────────────────────────────────────────────────── -->

            <section class="recap" aria-label="Net owed math">
              <div class="recap-item recap-static" role="group" onmouseenter={() => recapHover = 'job'} onmouseleave={() => recapHover = null}>
                <span class="recap-label">Ready</span>
                <span class="recap-value mono num pos">+ {money(stats.readyToPayOut)}</span>
                <span class="recap-sub">{stats.paidCount} {rateHourly > 0 ? 'ready' : 'client-paid'}</span>
              </div>
              {#if stats.extrasTotal !== 0}
                <div class="recap-item recap-static" role="group" onmouseenter={() => recapHover = 'extras'} onmouseleave={() => recapHover = null}>
                  <span class="recap-label">Extras</span>
                  <span class="recap-value mono num" class:pos={stats.extrasTotal > 0} class:neg={stats.extrasTotal < 0}>
                    {stats.extrasTotal > 0 ? '+ ' : '− '}{money(Math.abs(stats.extrasTotal))}
                  </span>
                  <span class="recap-sub">net adjustments</span>
                </div>
              {/if}
              {#if stats.cashCollected > 0}
                <div class="recap-item recap-static" role="group" onmouseenter={() => recapHover = 'cash'} onmouseleave={() => recapHover = null}>
                  <span class="recap-label">Cash kept</span>
                  <span class="recap-value mono num neg">− {money(stats.cashCollected)}</span>
                  <span class="recap-sub">{cashJobs.length} job{cashJobs.length === 1 ? '' : 's'}</span>
                </div>
              {/if}
              {#if stats.paidOut > 0}
                <div class="recap-item recap-static" role="group" onmouseenter={() => recapHover = 'payout'} onmouseleave={() => recapHover = null}>
                  <span class="recap-label">Paid out</span>
                  <span class="recap-value mono num neg">− {money(stats.paidOut)}</span>
                  <span class="recap-sub">{myPayouts.length} payout{myPayouts.length === 1 ? '' : 's'}</span>
                </div>
              {/if}
              <div class="recap-eq">=</div>
              <div class="recap-net" data-tone={stats.netOwed > 0 ? 'amber' : stats.netOwed < 0 ? 'red' : 'green'}>
                <span class="recap-label">{stats.netOwed > 0 ? 'Net owed' : stats.netOwed < 0 ? 'Owes back' : 'Square'}</span>
                <span class="recap-value mono num">{money(Math.abs(stats.netOwed))}</span>
                {#if stats.netOwed > 0}
                  <Button variant="primary" size="sm" onclick={() => { payoutOpen = true; }}>
                    {#snippet icon()}<Icon name="dollar" size={12} />{/snippet}
                    {#snippet children()}Settle up{/snippet}
                  </Button>
                {/if}
              </div>
            </section>

            <!-- ── STATEMENT ─────────────────────────────────────────
                 "What did I earn last period?" — the question a crew member
                 opens with, and the one T4A season used to answer by hand.
                 Period chips, the window's own numbers, and the export.
                 Every figure is computePayStats over the same store arrays,
                 narrowed to the window — never a second calculation. -->
            {#if statement}
              <section class="block">
                <div class="block-head-row">
                  <h4 class="lead">Statement · {stmtPeriod.label}</h4>
                  <div class="block-head-actions">
                    <Button variant="ghost" size="sm" onclick={copyStatement}>
                      {#snippet icon()}<Icon name="copy" size={12} />{/snippet}
                      {#snippet children()}Copy summary{/snippet}
                    </Button>
                    <Button variant="secondary" size="sm" onclick={exportStatement}>
                      {#snippet icon()}<Icon name="archive" size={12} />{/snippet}
                      {#snippet children()}Download CSV{/snippet}
                    </Button>
                  </div>
                </div>

                <div class="stmt-tabs">
                  {#each STATEMENT_PERIODS as p (p.key)}
                    <button class="stmt-tab" type="button" class:active={stmtKey === p.key}
                            aria-pressed={stmtKey === p.key} onclick={() => stmtKey = p.key}>{p.label}</button>
                  {/each}
                  <button class="stmt-tab" type="button" class:active={stmtKey === 'custom'}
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
                    <dt>Jobs worked</dt>
                    <dd class="mono num">{statement.counts.jobs}</dd>
                    <span class="sf-sub">{statement.counts.paidJobs} client-paid</span>
                  </div>
                  <div class="sf">
                    <dt>Earned</dt>
                    <dd class="mono num">{money(statement.stats.lifetimeEarned)}</dd>
                    <span class="sf-sub">on {money(statement.grossDone)} of work</span>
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
                    <dt>Paid to you</dt>
                    <dd class="mono num">{statement.stats.paidOut > 0 ? '− ' + money(statement.stats.paidOut) : '—'}</dd>
                    <span class="sf-sub">{statement.counts.payouts} payout{statement.counts.payouts === 1 ? '' : 's'}</span>
                  </div>
                  <div class="sf sf-net">
                    <dt>{stmtKey === 'all' ? 'Net owed' : 'This window'}</dt>
                    <dd class="mono num">{money(Math.abs(statement.stats.netOwed))}</dd>
                    <span class="sf-sub">{statement.stats.netOwed > 0 ? 'owed to you' : statement.stats.netOwed < 0 ? 'you owe back' : 'square'}</span>
                  </div>
                </dl>

                <p class="stmt-note">
                  {#if statement.stats.owedNow > 0}
                    {money(statement.stats.owedNow)} of that is still waiting on clients to pay — it becomes payable once the invoice clears.
                  {/if}
                  {#if stmtKey !== 'all'}
                    This window only. The live balance across everything is {money(Math.abs(stats.netOwed))}{stats.netOwed < 0 ? ' owed back' : ' owed to you'}.
                  {/if}
                  {#if statement.undated.jobs + statement.undated.extras + statement.undated.payouts > 0}
                    <span class="stmt-warn">{statement.undated.jobs + statement.undated.extras + statement.undated.payouts} record(s) carry no date and can't sit in a window — pick All time to include them.</span>
                  {/if}
                </p>
              </section>
            {/if}

            <!-- ── CASH IN POCKET ────────────────────────────────────
                 "What cash am I holding?" — the audit list behind the
                 Cash kept term. Same predicate + cutoff as pay.js
                 cashCollectedBy(), so these rows sum to the figure above
                 them exactly. Jobs collected on someone else's house are
                 labelled, since that's the case people forget. -->
            {#if cashJobs.length > 0}
              <section class="block">
                <div class="block-head-row">
                  <h4 class="lead">Cash in {displayName}'s pocket · {money(stats.cashCollected)}</h4>
                  <span class="dim">{cashJobs.length} job{cashJobs.length === 1 ? '' : 's'} · comes off the payout</span>
                </div>
                <ul class="rows">
                  {#each cashJobs.slice(0, 30) as j, i (`ch-${j.id ?? i}`)}
                    {@const c = clientById.get(j.clientId)}
                    {@const own = normCleaner(j.cleaner) === key}
                    <li>
                      <button class="row" type="button" onclick={() => { close(); openJob(j.id); }}>
                        <span class="row-date mono">{j.date || '—'}</span>
                        <span class="row-main">
                          <span class="row-name">{c?.name || 'Unknown'}</span>
                          <span class="row-meta">
                            {own ? (j.service || 'their own job') : 'collected on ' + (displayCleaner(j.cleaner) || 'another') + "'s job"}
                          </span>
                        </span>
                        <span class="row-side">
                          {#if !own}<span class="row-pill" data-tone="amber">someone else's job</span>{/if}
                          <span class="row-amt mono num">{moneyExact(j.total)}</span>
                        </span>
                      </button>
                    </li>
                  {/each}
                </ul>
                {#if cashJobs.length > 30}
                  <p class="dim center">Showing 30 of {cashJobs.length} — the full set is in the ledger below.</p>
                {/if}
              </section>
            {/if}

            <!-- Add adjustment — inline form. Stays near the top so logging
                 a bonus / deduction is one click from the recap. -->
            <section class="block compact">
              <div class="block-head-row">
                <h4>Adjustments</h4>
                {#if !addExtraOpen}
                  <div class="block-head-actions">
                    <Button variant="ghost" size="sm" onclick={() => { addExtraOpen = true; extraType = 'add'; }}>
                      {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
                      {#snippet children()}Log bonus / deduction{/snippet}
                    </Button>
                  </div>
                {/if}
              </div>

              {#if addExtraOpen}
                <div class="add-extra">
                  <div class="ae-row ae-type">
                    <button type="button" class="ae-toggle" class:active={extraType === 'add'} onclick={() => extraType = 'add'}>+ Payout / bonus</button>
                    <button type="button" class="ae-toggle deduct" class:active={extraType === 'deduct'} onclick={() => { extraType = 'deduct'; extraCash = 0; }}>− Deduction</button>
                  </div>
                  <div class="ae-row ae-amt">
                    <span class="ae-label">{extraType === 'deduct' ? 'Amount' : 'Payout'}</span>
                    <input class="ae-input mono" type="number" inputmode="decimal" min="0" step="1" bind:value={extraAmount} placeholder="0" />
                  </div>
                  {#if extraType === 'add'}
                    <div class="ae-row ae-cash">
                      <span class="ae-label">Cash kept</span>
                      <input class="ae-input mono" type="number" inputmode="decimal" min="0" step="1" bind:value={extraCash} placeholder="0" />
                    </div>
                  {/if}
                  <div class="ae-row ae-note">
                    <span class="ae-label">Note</span>
                    <input class="ae-input" type="text" bind:value={extraNote} placeholder={extraType === 'deduct' ? 'e.g. gas card, advance, tool damage' : 'e.g. travel, callback, bonus'} />
                  </div>
                  <div class="ae-row ae-date">
                    <span class="ae-label">Date</span>
                    <input class="ae-input mono" type="date" bind:value={extraDate} placeholder="today" />
                  </div>
                  {#if extraType === 'add' && Number(extraCash) > 0}
                    <p class="ae-net-hint">
                      Logs <strong class="pos">+{money(Number(extraAmount) || 0)}</strong> payout and
                      <strong class="neg">−{money(Number(extraCash))}</strong> cash kept ·
                      net <strong class:pos={extraNet >= 0} class:neg={extraNet < 0}>{extraNet < 0 ? '−' : '+'}{money(Math.abs(extraNet))}</strong> to {displayName}
                    </p>
                  {/if}
                  <div class="ae-row ae-actions">
                    <Button variant="primary" size="sm" loading={extraBusy} disabled={!Number(extraAmount)} onclick={submitExtra}>
                      {#snippet icon()}<Icon name="check" size={12} />{/snippet}
                      {#snippet children()}Log {extraType === 'deduct' ? 'deduction' : (Number(extraCash) > 0 ? 'payout + cash' : 'payout')}{/snippet}
                    </Button>
                    <Button variant="ghost" size="sm" onclick={() => { addExtraOpen = false; resetExtra(); }}>
                      {#snippet children()}Cancel{/snippet}
                    </Button>
                  </div>
                </div>
              {/if}
            </section>

            <!-- ── LEDGER ─────────────────────────────────────────────
                 Every transaction (job earnings, cash kept, extras,
                 payouts) in one chronological list with a running
                 balance. Filter pills slice by category. This is the
                 audit trail Sam can show a crew member to prove every
                 dollar of the net-owed number. -->
            <section class="block">
              <div class="ledger-head">
                <div class="block-head-row">
                  <h4 class="lead">Pay ledger · {ledgerCounts.all} entr{ledgerCounts.all === 1 ? 'y' : 'ies'}</h4>
                  <span class="dim mono num">Running balance: {money(stats.netOwed)}</span>
                </div>
                <div class="ledger-tabs">
                  {#each [
                    { k: 'all',     l: 'All',      n: ledgerCounts.all },
                    { k: 'jobs',    l: 'Job cuts', n: ledgerCounts.jobs },
                    { k: 'cash',    l: 'Cash',     n: ledgerCounts.cash },
                    { k: 'extras',  l: 'Extras',   n: ledgerCounts.extras },
                    { k: 'payouts', l: 'Payouts',  n: ledgerCounts.payouts }
                  ] as opt}
                    <button class="ledger-tab" type="button" class:active={ledgerFilter === opt.k} onclick={() => ledgerFilter = opt.k}>
                      {opt.l}<span class="ledger-tab-n">{opt.n}</span>
                    </button>
                  {/each}
                </div>
              </div>

              {#if ledgerRows.length === 0}
                <p class="dim">No transactions in this view.</p>
              {:else}
                <ul class="ledg-list" data-hover={recapHover}>
                  <li class="ledg-row ledg-head-row">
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
                        {#if r.deletable && r.extraId}
                          <button
                            class="ledg-link ledg-del"
                            type="button"
                            title="Remove adjustment"
                            aria-label="Remove the {money(Math.abs(r.amount))} {r.label || 'adjustment'}{r.date ? ' from ' + r.date : ''}"
                            disabled={delBusyId === r.extraId}
                            onclick={() => removeAdjustment(r.extraId)}
                          >×</button>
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

            {#if owedJobs.length > 0}
              <!-- "Which jobs aren't paid to me yet?" — finished work whose
                   client hasn't paid, so the cut isn't payable yet. Kept out
                   of the ledger above (not "ready") but named in plain crew
                   words here, because this is the list people ask about. -->
              <section class="block">
                <div class="block-head-row">
                  <h4 class="lead">Not payable yet · {money(stats.owedNow)}</h4>
                  <span class="dim">{owedJobs.length} finished job{owedJobs.length === 1 ? '' : 's'} · waiting on the client to pay</span>
                </div>
                <ul class="rows">
                  {#each owedJobs.slice(0, 30) as j, i (`o-${j.id ?? i}`)}
                    {@const c = clientById.get(j.clientId)}
                    <li>
                      <button class="row" type="button" onclick={() => { close(); openJob(j.id); }}>
                        <span class="row-date num">{shortDate(j.date)}</span>
                        <span class="row-main">
                          <span class="row-name">{c?.name || 'Unknown'}</span>
                          {#if j.service}<span class="row-meta">{j.service}</span>{/if}
                        </span>
                        <span class="row-side">
                          {#if isJobCash(j)}<CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />{/if}
                          <span class="row-amt mono num">{moneyExact(j.total)}</span>
                          <span class="row-cut mono num">+{moneyExact(jobCut(j))}</span>
                        </span>
                      </button>
                    </li>
                  {/each}
                </ul>
              </section>
            {/if}
          {/if}

          {#if tab === 'activity'}
            <ActivityFeed events={events} emptyLabel="No activity recorded yet." />
          {/if}
        {/snippet}
      </DrillShell>
    {/if}
  {/snippet}

</Modal>

<PayoutModal
  bind:open={payoutOpen}
  crewMember={displayName}
  suggestedAmount={stats.netOwed > 0 ? stats.netOwed : 0}
  cashHeld={stats.cashCollected}
  onsettled={() => { tab = 'pay'; }}
/>

<style>
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-4); }
  /* Open sections — the modal frame is the only box. Sections separate with
     a single hairline and breathing room, not nested card chrome (matches
     ClientDrill / JobDrill section vocabulary). */
  /* The block itself and its h4 are DrillShell's grammar (.dshell .block);
     only what this drill genuinely means differently stays here. */
  .block h4 { display: inline-flex; align-items: center; gap: var(--s-2); }
  /* The one true title per tab — the ledger and the audit table get a spine. */
  .block h4.lead { font-size: var(--t-base); font-weight: 600; color: var(--ink-1); letter-spacing: -0.005em; }
  /* Upright and free to wrap — italic dim was this drill's alone, and nowrap
     clipped long head-notes on a phone. */
  .dim { color: var(--ink-3); font-size: var(--t-sm); }

  .block-head-row { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); flex-wrap: wrap; }
  .block-head-actions { display: inline-flex; align-items: center; gap: var(--s-2); }

  /* Compact block — the Adjustments strip in the Pay tab. Tighter rhythm
     so it doesn't out-shout the ledger. */
  .block.compact { padding: var(--s-3) 0; gap: var(--s-2); }

  /* Recap-static variant — used in the Pay tab where the recap is
     informational only (not clickable, since Sam's already there). */
  .recap-item.recap-static { cursor: default; }
  .recap-item.recap-static:hover { background: transparent; }

  /* ── Pay Ledger ─────────────────────────────────────────────────────
     Unified transaction list: every dollar movement (job earnings, cash
     kept, extras, payouts) in chronological order with a running balance
     column. Each kind gets a left-edge stripe in the CARBON vocabulary:
     green = money earned (+), amber = cash held (−), red = deductions (−),
     cobalt = opening balance, neutral = payouts already settled.
  ──────────────────────────────────────────────────────────────────── */
  .ledger-head { display: flex; flex-direction: column; gap: var(--s-2); }
  /* ── Filter rows: All jobs, Pay ledger, Statement ──
     One line of house chips that scrolls sideways — never a wrapped blob,
     never a capsule track. The chosen chip wears the cockpit's selection
     wash (app.css .cmd-controls .pill.active); the count
     beside a label is a quiet figure, not a badge. All three rows used to be
     pill tracks with their own copies of this, and the phone override that
     was meant to stop All jobs wrapping sat EARLIER in the file than the
     base rule it overrode, so it lost and the row wrapped anyway. */
  .jobs-tabs, .ledger-tabs, .stmt-tabs {
    display: flex;
    gap: 6px;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-x: contain;
    max-width: 100%;
    align-self: stretch;
  }
  .jobs-tabs::-webkit-scrollbar, .ledger-tabs::-webkit-scrollbar, .stmt-tabs::-webkit-scrollbar { display: none; }
  .jobs-tab, .ledger-tab, .stmt-tab {
    appearance: none;
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 6px 12px;
    white-space: nowrap;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .jobs-tab:hover, .ledger-tab:hover, .stmt-tab:hover { color: var(--ink-0); border-color: var(--line-2); }
  }
  .jobs-tab.active, .ledger-tab.active, .stmt-tab.active { color: var(--cwc-cobalt-2); background: var(--accent-fill); border-color: var(--accent-edge); }
  .stmt-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .jobs-tab-n, .ledger-tab-n { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .jobs-tab.active .jobs-tab-n, .ledger-tab.active .ledger-tab-n { color: var(--cwc-cobalt-2); opacity: 0.8; }
  /* Flagged jobs waiting: the count wears the amber dot. */
  .jobs-tab-n.warn { color: var(--ink-0); }
  .jobs-tab-n.warn::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); margin-right: 4px; vertical-align: 1px; }
  @media (max-width: 720px), (hover: none), (any-pointer: coarse) {
    .jobs-tab, .ledger-tab, .stmt-tab { min-height: 44px; }
  }

  /* Open ledger — hairline dividers only, no frame, no fills. The kind of
     each row is a 6px dot beside its date (semantic colour as dots, never a
     coloured rail), same vocabulary as every pill in the family. */
  .ledg-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .ledg-row {
    display: grid;
    grid-template-columns: 104px 1fr 110px 110px 60px;
    align-items: center;
    gap: var(--s-3);
    padding: 8px 6px;
    background: transparent;
    border-bottom: 1px solid var(--line);
    transition: background var(--d-fast) var(--ease-out), opacity 150ms var(--ease-out);
  }
  .ledg-row:last-child { border-bottom: none; }
  .ledg-row:hover { background: var(--bg-3); }
  .ledg-date::before {
    content: '';
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4); flex: none;
  }
  .ledg-row[data-kind="job"]       .ledg-date::before,
  .ledg-row[data-kind="bonus"]     .ledg-date::before { background: var(--green); }
  .ledg-row[data-kind="cash"]      .ledg-date::before { background: var(--amber); }
  .ledg-row[data-kind="deduction"] .ledg-date::before { background: var(--negative); }
  .ledg-row[data-kind="opening"]   .ledg-date::before { background: var(--cwc-cobalt-2); }

  /* Math that shows its receipts — hovering a recap tile fades every
     non-matching ledger row, so each term of the net-owed equation points
     at the exact transactions that produce it. Pure opacity, no movement. */
  .ledg-list[data-hover] .ledg-row:not(.ledg-head-row) { opacity: 0.35; }
  .ledg-list[data-hover="job"]    .ledg-row[data-kind="job"],
  .ledg-list[data-hover="cash"]   .ledg-row[data-kind="cash"],
  .ledg-list[data-hover="extras"] .ledg-row[data-kind="bonus"],
  .ledg-list[data-hover="extras"] .ledg-row[data-kind="deduction"],
  .ledg-list[data-hover="extras"] .ledg-row[data-kind="opening"],
  .ledg-list[data-hover="payout"] .ledg-row[data-kind="payout"] { opacity: 1; }

  .ledg-head-row {
    background: transparent;
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    padding-top: 4px;
    padding-bottom: 4px;
  }
  .ledg-head-row:hover { background: transparent; }
  /* The header's "Date" lines up over the dates, not over their kind dots. */
  .ledg-head-row > span:first-child { padding-left: 13px; }

  .ledg-date {
    display: inline-flex; align-items: center; gap: 7px;
    font-size: var(--t-xs); color: var(--ink-2); font-weight: 600;
    font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .ledg-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .ledg-label { font-size: var(--t-sm); color: var(--ink-1); font-weight: 600; letter-spacing: -0.005em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ledg-sub   { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ledg-amt {
    text-align: right;
    font-size: var(--t-sm);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    color: var(--ink-1);
    white-space: nowrap;
  }
  /* Ink-first money — the +/− prefix and the kind dot carry direction;
     a green figure in a 200-row ledger is the chroma overload the diet cut. */
  .ledg-amt.pos { color: var(--ink-0); }
  .ledg-amt.neg { color: var(--ink-1); }
  .ledg-running {
    text-align: right;
    font-size: var(--t-sm);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--ink-1);
    white-space: nowrap;
  }
  .ledg-actions { display: inline-flex; align-items: center; gap: 4px; justify-content: flex-end; }
  .ledg-link {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    width: 22px;
    height: 22px;
    border-radius: var(--r-sm);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .ledg-link:hover { background: var(--bg-3); border-color: var(--line-2); color: var(--ink-0); }
  .ledg-del:hover { background: var(--bg-3); border-color: var(--line-3); color: var(--negative); }
  .ledg-link:disabled { cursor: progress; opacity: 0.5; }
  /* A 22px glyph is a fine mouse target and a miss on a thumb. The button
     keeps its drawn size and grows an invisible thumb pad around it.
     VERTICALLY to 44px, HORIZONTALLY only as far as the 4px gutter: the open
     and delete buttons sit 4px apart, so a pad that grew to 44px wide would
     put the DELETE row's hit area on top of the button beside it and a tap
     meant for "open job" would remove a pay adjustment instead. Each pad
     takes half the gutter and stops. */
  @media (hover: none) {
    .ledg-link { position: relative; }
    .ledg-link::after {
      content: '';
      position: absolute;
      top: 50%; left: 50%;
      width: calc(100% + 4px); height: 44px;
      transform: translate(-50%, -50%);
    }
  }
  @media (max-width: 720px) {
    .ledg-row { grid-template-columns: 1fr auto; row-gap: 4px; column-gap: var(--s-2); padding: 10px 12px; }
    .ledg-date { grid-column: 1; }
    .ledg-main { grid-column: 1 / -1; grid-row: 2; }
    .ledg-amt  { grid-column: 2; grid-row: 1; }
    .ledg-running { grid-column: 2; grid-row: 2; opacity: 0.7; }
    .ledg-actions { grid-column: 1 / -1; grid-row: 3; }
    .ledg-head-row { display: none; }
    /* 22px open/delete buttons are untappable — grow to 44px thumb pads. */
    .ledg-link { width: 44px; height: 44px; font-size: var(--t-sm); }
  }

  /* ── Statement — period picker + the window's figures ──────────────────
     Open composition: a quiet chip row, then a hairline-divided figure grid
     in the same label / value / sub rhythm as the .tile columns above, so
     the drill reads as one vocabulary. Numbers stay ink; direction of a
     balance is stated in words underneath rather than coloured. */
  .stmt-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

  .stmt-range { display: flex; align-items: flex-end; gap: var(--s-3); flex-wrap: wrap; min-width: 0; }
  .srng { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .srng-k { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; }
  .srng input {
    appearance: none;
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    border-radius: var(--r-sm);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    padding: 7px 10px;
    font-variant-numeric: tabular-nums;
  }
  .srng input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 4px var(--accent-fill); }

  .stmt-figs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--s-3) 0;
    margin: 0;
    padding: var(--s-2) 0;
  }
  .sf {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    padding: 0 var(--s-4);
    border-left: 1px solid var(--line);
  }
  .sf:nth-child(3n + 1) { border-left: none; padding-left: 0; }
  .sf dt { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; }
  .sf dd {
    margin: 0;
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .sf-sub { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sf-net dd { color: var(--ink-0); }

  .stmt-note {
    margin: 0;
    font-size: var(--t-xs);
    color: var(--ink-3);
    line-height: 1.5;
  }
  /* Warning line — amber lives in the dot, the sentence stays ink. */
  .stmt-warn { display: flex; align-items: baseline; gap: 7px; margin-top: 3px; color: var(--ink-2); }
  .stmt-warn::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--amber); flex: none; transform: translateY(-1px); }

  .add-extra {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    padding: var(--s-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: var(--bg-2);
  }
  .ae-row { display: flex; align-items: center; gap: var(--s-2); }
  .ae-row.ae-type { gap: 6px; }
  .ae-toggle {
    appearance: none;
    border: 1px solid var(--line-2);
    background: transparent;
    color: var(--ink-2);
    padding: 6px 12px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    transition: all var(--d-fast) var(--ease-out);
  }
  .ae-toggle:hover { color: var(--ink-0); }
  /* ONE selected treatment — raised neutral fill; the +/− in the label
     already says which way the money moves. */
  .ae-toggle.active { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }
  .ae-label { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; width: 64px; flex-shrink: 0; }
  .ae-input {
    flex: 1;
    background: var(--bg-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-sm);
    color: var(--ink-0);
    font: inherit;
    padding: 7px 10px;
    font-size: var(--t-sm);
  }
  .ae-input:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 4px var(--accent-fill); }
  .ae-actions { justify-content: flex-end; }
  /* Live net preview when a payout carries cash — shows the +payout / −cash /
     = net the single action will book, so there's no mental math. Figures
     stay ink; the signs are the direction. */
  .ae-net-hint {
    margin: 0;
    padding: 7px 10px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    line-height: 1.45;
    border: 1px dashed var(--line-2);
    border-radius: var(--r-sm);
  }
  .ae-net-hint strong { color: var(--ink-0); font-weight: 600; font-variant-numeric: tabular-nums; }
  .dim.center { text-align: center; }

  /* ONE pill vocabulary — flat, hairline-edged, sentence case. Tone is the
     6px dot; the tinted capsules (amber cash chip, washed cutoff chip) were
     the chip zoo. Matches the quote / lead / campaign drills exactly. */
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    padding: 3px 0;
    border-radius: 0;
    color: var(--ink-1);
    background: transparent;
    border: none;
    white-space: nowrap; /* pills are atomic units — never mid-wrap */
  }
  .pd {
    display: inline-block; flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
  }
  .pill[data-tone="amber"] .pd { background: var(--amber); }

  /* Stat strip — flat hairline-divided columns (replaces puffy tile grids).
     Each .tile inside .tiles acts as a column of label / value / sub. */
  /* Net-owed recap — a SETTLE-UP STATEMENT. Each input is a hairline line
     (what it is and why on the left, the signed amount right-aligned), and
     the net sits under a rule at the foot, the way a pay stub adds up.
     It was an equation strip of tiles — (input) + (input) − (input) = NET —
     that broke into a 2×2 grid of boxed tiles on a phone, where the "=" had
     to disappear and the four figures no longer read as a sum at all. The
     markup is unchanged: the Overview lines are buttons that jump to the Pay
     ledger, the Pay tab's copy is static and drives the receipt highlight. */
  .pay-basis { margin: 0 0 var(--s-4); }
  .recap {
    display: flex;
    flex-direction: column;
    max-width: 560px;
    /* Its own group: air above so it does not read as more rows of the facts
       rail, and breathing room before the next section's hairline. */
    margin-top: var(--s-4);
    margin-bottom: var(--s-4);
  }
  .recap-item, .recap-net {
    appearance: none;
    background: transparent;
    border: none;
    border-top: 1px solid var(--line);
    color: inherit;
    cursor: pointer;
    font: inherit;
    text-align: left;
    padding: 10px 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: var(--s-4);
    row-gap: 2px;
    align-items: baseline;
    min-width: 0;
    transition: background var(--d-fast) var(--ease-out);
  }
  .recap > :first-child { border-top: none; padding-top: 2px; }
  @media (hover: hover) {
    .recap-item:hover { background: var(--fill-hover); }
  }
  .recap-item:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .recap-eq { display: none; }
  .recap-net {
    cursor: default;
    border-top: 1px solid var(--line-2);
    padding-top: 12px;
  }
  /* Ink-first: the NET stays ink like every other headline number; its
     direction is the 6px dot on the label ("You owe" amber, "Owes back"
     red, "Square" green) — never a coloured figure over a tinted wash. */
  .recap-net .recap-label { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-0); }
  .recap-net .recap-label::before {
    content: ''; width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4); flex: none;
  }
  .recap-net[data-tone="amber"] .recap-label::before { background: var(--amber); }
  .recap-net[data-tone="red"]   .recap-label::before { background: var(--negative); }
  .recap-net[data-tone="green"] .recap-label::before { background: var(--green); }
  .recap-label {
    grid-column: 1;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-transform: none;
    letter-spacing: 0;
  }
  .recap-value {
    grid-column: 2;
    grid-row: 1 / span 2;
    align-self: center;
    text-align: right;
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    line-height: 1.05;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap; /* "+ $1,942" is one atomic unit */
  }
  .recap-net .recap-value { font-family: var(--font-display); font-size: var(--t-lg); letter-spacing: -0.02em; }
  /* The +/− prefixes carry direction — the statement's terms stay ink. */
  .recap-value.pos, .recap-value.neg { color: var(--ink-0); }
  .recap-sub { grid-column: 1; font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }

  /* Stat columns — hairline-divided, no band frame (the open section's own
     rule already separates it from the neighbours). */
  .tiles {
    display: grid;
    gap: 0;
    padding: var(--s-2) 0;
  }
  .tiles-3 { grid-template-columns: repeat(3, 1fr); }
  .tile {
    padding: 0 var(--s-4);
    background: transparent;
    border: none;
    border-left: 1px solid var(--line);
    border-radius: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    text-align: left;
  }
  .tile:first-child { border-left: none; padding-left: 0; }
  .tl-label { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; }
  .tl-value {
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    /* Tabular nums so dollar amounts column-align across tiles — fixes the
       "$8,940 vs $903 don't line up" complaint. The hero amount in
       DrillShell keeps its proportional setting (a single big number doesn't
       benefit from tabular). */
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .tl-sub { font-size: var(--t-xs); color: var(--ink-3); margin-top: 2px; font-variant-numeric: tabular-nums; white-space: nowrap; }

  /* Recent earnings — flat hairline rows in the tile vocabulary (label
     ink-3, figure ink-0). Direction lives in the +/− prefix of the delta
     sub-line, never in a coloured number. */
  .wk-rows { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .wk-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    padding: 7px 0;
    border-bottom: 1px solid var(--line);
  }
  .wk-row:last-child { border-bottom: none; }
  .wk-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .wk-label { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); letter-spacing: 0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wk-sub { font-size: var(--t-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wk-amt {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .wk-total { border-top: 1px solid var(--line-2); margin-top: -1px; }
  .wk-total .wk-amt { font-size: var(--t-base); }

  /* Job rows — flat hairline-divided list, not a stack of boxed chips.
     The hover fill + inset accent rail carry the affordance. */
  .rows { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .rows > li:last-child .row { border-bottom: none; }
  .row {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    color: inherit;
    text-align: left;
    cursor: pointer;
    display: grid;
    grid-template-columns: 92px 1fr auto;
    gap: var(--s-3);
    align-items: center;
    padding: 9px 6px;
    border-radius: 0;
    font: inherit;
    transition: background-color var(--d-fast) var(--ease-out);
  }
  .row:hover { background: var(--bg-3); box-shadow: inset 2px 0 0 var(--accent); }
  /* Today rows: the time, the client, the side cluster. The 4px status bar
     that sat between time and client said what the dot-and-word beside the
     money already says, in a stripe the design law retired. */
  .row.row-today { grid-template-columns: 92px 1fr auto; }
  .row-date, .row-time { font-size: var(--t-xs); color: var(--ink-2); font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
  /* Date over time in the one WHEN track. */
  .row-when { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .row-when .row-time { color: var(--ink-3); font-weight: 500; }
  .row-main { display: flex; flex-direction: column; min-width: 0; gap: 2px; }
  .row-name { font-weight: 600; font-size: var(--t-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row-meta { font-size: var(--t-xs); color: var(--ink-2); }
  .row-side { display: flex; align-items: center; gap: 6px; row-gap: 4px; }
  /* Row pills — the same flat hairline capsule as the header pills; the
     tone is a 5px leading dot. The tinted green/cobalt/amber washes were
     the last of this drill's chip zoo. */
  .row-pill {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 2px 0;
    border-radius: 0;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-1);
    background: transparent;
    border: none;
    white-space: nowrap;
  }
  .row-pill::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--ink-4); flex: none; }
  .row-pill[data-tone="green"]::before  { background: var(--green); }
  .row-pill[data-tone="cobalt"]::before { background: var(--cwc-cobalt-2); }
  .row-pill[data-tone="amber"]::before  { background: var(--amber); }
  .r-paid::before { background: var(--green); }
  /* Row money — ink, 600, tabular, atomic (never wraps). The gross is
     context; the cut (what THEY earn) is the brighter figure. */
  .row-amt { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); min-width: 60px; text-align: right; white-space: nowrap; }
  .row-cut { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); min-width: 60px; text-align: right; white-space: nowrap; }

  /* ─── All jobs · AUDIT TABLE ───
     Per-row breakdown of every parameter that feeds the pay math. Header
     row labels the columns; each data row is a button that opens the
     JobDrill. Mismatch rows (snapshot pct ≠ current pct) get an amber
     left bar so they catch the eye for review. */
  .jobs-head {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
  }
  .jobs-head h4 { margin: 0; }

  /* Flag callout — a true clickable object, so it keeps a card: flat panel
     fill + hairline, with the amber DOT doing the state-telling (the amber
     wash + amber rail + amber headline was three alarms for one fact). */
  .flag-callout {
    appearance: none;
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: var(--s-3);
    width: 100%;
    text-align: left;
    padding: 10px 14px;
    background: var(--panel-fill);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: inherit;
    cursor: pointer;
    font: inherit;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .flag-callout:hover { background: var(--bg-3); border-color: var(--line-2); }
  .flag-callout:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .flag-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--amber); flex: none; }
  .flag-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .flag-text strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .flag-text span { font-size: var(--t-xs); color: var(--ink-2); }
  .flag-cta { font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2); text-transform: none; letter-spacing: 0.01em; white-space: nowrap; }

  .audit-rows {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
  }
  .audit-rows > li:last-child.audit-row { border-bottom: none; }
  /* 7-column grid. Compact enough to fit on a laptop drill, columns sized
     by content needs (date narrow, client widest, money/rate fixed-width). */
  .audit-row, .audit-header {
    display: grid;
    grid-template-columns: 90px 1fr 90px 80px 78px 80px 120px;
    gap: var(--s-2);
    align-items: center;
    padding: 6px 10px;
    border-radius: var(--r-sm);
    font-size: var(--t-xs);
  }
  .audit-header {
    color: var(--ink-3);
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    padding: 6px 10px 4px;
    border-bottom: 1px solid var(--line);
  }
  .audit-header .ar-right { text-align: right; }
  /* Data rows read as a table — hairline dividers, no chip borders. */
  .audit-row {
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    border-radius: 0;
    transition: background var(--d-fast) var(--ease-out);
  }
  .audit-row:hover { background: var(--bg-3); box-shadow: inset 2px 0 0 var(--accent); }
  /* Mismatch — an amber dot on the date, not a wash across the row. The
     rate cell's own amber + the →snap tag carry the detail. */
  .audit-row.mismatch .ar-date { display: inline-flex; align-items: center; gap: 6px; }
  .audit-row.mismatch .ar-date::before {
    content: ''; width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber); flex: none;
  }
  .ar-btn {
    appearance: none;
    background: transparent;
    border: none;
    color: inherit;
    text-align: left;
    cursor: pointer;
    padding: 0;
    font: inherit;
    width: 100%;
    display: contents;
  }
  .ar-date { font-size: var(--t-xs); color: var(--ink-2); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ar-main { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .ar-name { font-size: var(--t-xs); color: var(--ink-1); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ar-meta { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ar-right { text-align: right; }
  .ar-rate {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    display: inline-flex;
    align-items: baseline;
    justify-content: flex-end;
    gap: 4px;
  }
  .ar-rate.mismatch { color: var(--ink-0); font-weight: 600; }
  .ar-rate-snap {
    font-size: var(--t-xs);
    color: var(--ink-1);
    border: none;
    padding: 1px 0;
    border-radius: 0;
    white-space: nowrap;
  }
  /* Ink-first money — the + prefix says "earned"; a column of green in an
     80-row audit table is the chroma the diet cut. */
  .ar-cut {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .ar-cut.dim-cut { color: var(--ink-3); font-weight: 600; }
  /* Same flat dot-pill as everywhere else in the family. */
  .ar-pill {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 2px 0;
    border-radius: 0;
    text-transform: capitalize;
    letter-spacing: 0.02em;
    color: var(--ink-1);
    background: transparent;
    border: none;
    white-space: nowrap;
  }
  .ar-pill::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--ink-4); flex: none; }
  .ar-pill[data-tone="green"]::before  { background: var(--green); }
  .ar-pill[data-tone="amber"]::before  { background: var(--amber); }
  .ar-pill[data-tone="cobalt"]::before { background: var(--cwc-cobalt-2); }
  .ar-pay { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
  .ar-method { font-size: var(--t-xs); color: var(--ink-2); font-weight: 600; text-transform: capitalize; }
  .ar-method-dim { font-size: var(--t-xs); color: var(--ink-3); }

  /* Mobile collapse: stack each audit row into 3 lines —
       line 1: date · client/service · status pill
       line 2: gross · rate · cut
       line 3: payment method
     NOTE: nth-of-type counts ALL span siblings (ar-date is 1, ar-main is 2),
     so the four .ar-right cells are spans 3-6. The old rules used 1-4 and
     matched nothing → every cell auto-placed into overlapping implicit rows. */
  @media (max-width: 900px) {
    .audit-header { display: none; }
    .audit-row {
      grid-template-columns: 80px 1fr auto;
      grid-template-rows: auto auto auto;
      gap: 4px var(--s-2);
      padding: 10px 12px;
    }
    .ar-date  { grid-row: 1; grid-column: 1; }
    .ar-main  { grid-row: 1; grid-column: 2; min-width: 0; }
    .ar-right:nth-of-type(3) { grid-row: 1; grid-column: 3; }
    .ar-right:nth-of-type(4) { grid-row: 2; grid-column: 1; text-align: left; }
    .ar-right:nth-of-type(5) { grid-row: 2; grid-column: 2; text-align: left; justify-content: flex-start; }
    .ar-right:nth-of-type(6) { grid-row: 2; grid-column: 3; }
    .ar-pay { grid-row: 3; grid-column: 1 / -1; padding-top: 2px; border-top: 1px solid var(--line); }
  }

  .empty { padding: var(--s-7); text-align: center; color: var(--ink-3); display: flex; flex-direction: column; align-items: center; gap: var(--s-3); }
  .empty p { margin: 0; }
  /* One-tap jump from an empty day to the next scheduled job. */
  .empty-link {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 7px 14px;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .empty-link:hover { color: var(--ink-0); background: var(--bg-3); border-color: var(--line-3); }

  @media (max-width: 720px) {
    .grid-2 { grid-template-columns: 1fr; }
    /* Three across, not 2 + 1: Today / This week / This month are one
       comparison, and the 2-up wrap stranded "This month" alone on a second
       row under "Today". The figures are small counts; they fit a third. */
    .tiles-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .tiles-3 .tile { padding: 0 var(--s-2); }
    .tiles-3 .tile:first-child { padding-left: 0; }
    /* Job rows collapse to two lines: when + money up top, client/service
       full-width below. The desktop track layout crushed the client name
       between the amount cluster on a 375px sheet. */
    .row, .row.row-today {
      grid-template-columns: auto 1fr;
      grid-template-rows: auto auto;
      row-gap: 4px;
      column-gap: var(--s-2);
      padding: 10px 12px;
    }
    .row-date, .row-time, .row-when { grid-row: 1; grid-column: 1; }
    /* On a phone the WHEN cell reads inline: "Tomorrow · 9 AM". */
    .row-when { flex-direction: row; align-items: baseline; gap: 6px; }
    .row-side { grid-row: 1; grid-column: 2; justify-self: end; flex-wrap: wrap; justify-content: flex-end; }
    .row-main { grid-row: 2; grid-column: 1 / -1; }
    .row-amt, .row-cut { min-width: 0; }
    /* Statement figures step 3 → 2 up. A pay number crushed into a 100px
       track is worse than one more line of page. */
    .stmt-figs { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .sf:nth-child(3n + 1) { border-left: 1px solid var(--line); padding-left: var(--s-4); }
    .sf:nth-child(2n + 1) { border-left: none; padding-left: 0; }
    .srng input { min-height: 44px; }
    .srng { flex: 1 1 140px; }

    /* Adjustment form — 44px touch targets for toggles + inputs. */
    .ae-toggle { min-height: 44px; }
    .ae-input { min-height: 44px; }
    .block.compact { padding: var(--s-3) 0; }
    .empty-link { min-height: 44px; }
  }
  @media (max-width: 420px) {
    /* Truck-phone width: keep the 2-up figure grid (six stacked rows scrolls
       forever) and shrink the figure a step instead, so "− $1,942.00" still
       fits its track on one line. */
    .sf dd { font-size: var(--t-base); }
    .sf { padding: 0 var(--s-2); }
    .sf:nth-child(2n + 1) { padding-left: 0; }
  }
</style>
