<script>
  import { onMount } from 'svelte';
  import { store, upsertCrewMember, isCrewKey } from '../lib/store.svelte.js';
  import { formatPhone, normalizePhone } from '../lib/comms.svelte.js';
  import { navigate } from '../lib/router.svelte.js';
  // `drills` / `lastOpened` are READ here, not only written: the person card
  // whose drill is open stays marked, and the one whose drill you just closed
  // keeps a landmark. Same contract as Jobs.svelte / Clients.svelte.
  import { drills, lastOpened, openCleaner, openSales, openOwner, openReports } from '../lib/drills.svelte.js';
  import { recall, rememberAll } from '../lib/viewMemory.js';
  import { toast } from '../lib/toast.svelte.js';
  import { actionFailed } from '../lib/firestore.js';
  // Identity seam (lib/business.js, a leaf module — cycle-safe): the payday
  // summary is headed with the operator's wordmark, not a compiled literal.
  import { shortName, examplePhone } from '../lib/business.js';

  // /crew shows team financials. Admin sees everything (incl. Owner cockpit
  // for owner money). Sales (Ian) can see cleaners + scheduling overview but
  // the Owner financial drill stays admin-only. Cleaners bounce to /my-pay.
  onMount(() => {
    const role = store.currentUser?.role;
    const isAdmin = (role === 'admin' || role === 'owner') && !store.viewAsOverride;
    const isSales = role === 'sales';
    if (!isAdmin && !isSales) navigate('/my-pay');
  });
  import Icon from '../lib/Icon.svelte';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import AnimatedNumber from '../lib/AnimatedNumber.svelte';
  import EmptyState, { isDayOne } from '../lib/EmptyState.svelte';
  import ActionMenu from '../lib/ActionMenu.svelte';
  import { money, todayISO, colorFor, initials as sharedInitials, relativeDay, displayCleaner, dateRange } from '../lib/format.js';
  import { workerNoun } from '../lib/trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker  = $derived(workerNoun({ cap: true }));
  const Workers = $derived(workerNoun({ plural: true, cap: true }));
  const worker  = $derived(workerNoun());
  // (`salesCut` went with the dead commission sparkline — every remaining
  // sales dollar on this page comes out of computeSalesStats.)
  import { computeOwnerStats, computePayStats, jobCut, isJobDone, isJobPaid, pctForCleaner, hourlyRateFor, salesPctFor, isSalesPerson, isOwner, orphanJobsStats, computeSalesStats, normCleaner, payoutCleanerOf } from '../lib/pay.js';
  import { displayName, salesPeople } from '../lib/people.js';
  import {
    STATEMENT_PERIODS, resolvePeriod, buildStatement, buildSalesStatement,
    makeStatementContext,
    statementCsv, statementFilename, rosterCsv, rosterFilename, downloadCsv,
    statementText
  } from '../lib/crewStatement.js';
  import PayoutModal from '../lib/PayoutModal.svelte';
  import InviteModal from '../lib/InviteModal.svelte';
  import CrewReview from '../lib/CrewReview.svelte';

  // Crew-page payout state — admin can settle up without opening the drill.
  // `cash` rides along so the modal can say out loud that the suggested
  // amount is already net of what the person is holding.
  let payoutTarget = $state(null); // { label, amount, cash }
  function openPayoutFor(c) {
    payoutTarget = { label: c.label, amount: c.stats.netOwed, cash: c.stats.cashCollected || 0 };
  }

  // ─── Crew phone book (inline, per-card) ───
  // The quiet row under each roster card: shows the crewRoster phone when one
  // is on file, or an "Add phone" ghost that swaps to an inline tel input.
  // Saves through upsertCrewMember (transactional patchData + audit stamps)
  // on Enter/blur; Escape backs out without writing. Keyed by role+key so
  // only one card edits at a time. Zero contact with the pay math.
  let phoneEditKey = $state(null);
  let phoneDraft = $state('');
  let phoneCancelled = false; // set by Escape so the blur commit is a no-op

  function cardKey(p) { return p._role + ':' + p.key; }

  // Phone lookup against the store's merged roster (store.cleaners) — the
  // same [{ name, phone }] contract DaySheet's crew texting reads, so a
  // number saved here lights that button up immediately.
  //
  // Indexed once per roster change instead of scanned per card. The old
  // `.find()` ran inside the card loop, so every render of the grid was
  // O(cards × roster) — and the phone-edit state lives in that same loop, so
  // it re-ran on every open/cancel of the inline input. First entry wins on a
  // duplicate name, which is exactly the record `.find()` returned.
  // Crew come from store.cleaners; salespeople and the owner are on the
  // roster only, so both are indexed.
  const rosterByName = $derived.by(() => {
    const m = new Map();
    for (const r of [...(store.cleaners || []), ...(store.crewRoster || [])]) {
      const k = normCleaner(r?.key || r?.name);
      if (k && !m.has(k)) m.set(k, r);
    }
    return m;
  });
  // Who is on the app. The owner (or an admin) adds people and hands out
  // join codes; see InviteModal.
  const canInvite = $derived(['owner', 'admin'].includes(store.currentUser?.role));
  let inviteOpen = $state(false);
  let invitePreset = $state({ name: '', phone: '', reissueFor: '' });
  function openInvite(preset = {}) {
    invitePreset = { name: '', phone: '', reissueFor: '', ...preset };
    inviteOpen = true;
  }
  function loginOf(p) {
    return rosterByName.get(normCleaner(p.key || p.label))?.uid || '';
  }

  function rosterPhone(p) {
    const k = String(p.key || p.label || '').toLowerCase().trim();
    return rosterByName.get(k)?.phone || '';
  }

  function startPhoneEdit(p) {
    phoneCancelled = false;
    phoneDraft = rosterPhone(p);
    phoneEditKey = cardKey(p);
  }

  function phoneKeydown(e) {
    if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
    else if (e.key === 'Escape') { phoneCancelled = true; e.currentTarget.blur(); }
  }

  async function commitPhone(p) {
    const cancelled = phoneCancelled;
    phoneCancelled = false;
    phoneEditKey = null;
    if (cancelled) return;
    const raw = phoneDraft.trim();
    const prev = rosterPhone(p);
    if (!raw && !prev) return; // opened, typed nothing, left — no write
    const digits = raw.replace(/\D/g, '');
    if (raw && digits.length < 10) {
      toast.error('Phone needs at least 10 digits — not saved');
      return;
    }
    const norm = raw ? normalizePhone(raw) : '';
    if (norm === prev) return; // unchanged
    try {
      await upsertCrewMember(p.label, { phone: norm });
      toast.success(norm ? `${p.label} · ${formatPhone(norm)} saved` : `Phone cleared for ${p.label}`);
    } catch (e) {
      toast.error(actionFailed('save that phone number', e));
    }
  }

  // Focus + select the swapped-in input so the ghost → input handoff lands
  // ready to type (Svelte action).
  function focusInput(node) { node.focus(); node.select(); }

  // ─── Payday summary → clipboard ───
  // One tap builds a text-able rundown of exactly where every crew member
  // stands (net owed / holds back / square + cash held), ready to paste
  // into the crew group chat. Born from reconciling three weeks of paper
  // notes by hand — this is the number sheet Sam kept rebuilding manually.
  async function copyPaydaySummary() {
    // The heading of a text pasted into the crew group chat. It names the
    // OPERATOR (their wordmark), never the software — the crew know what app
    // it came from and do not care. Resolved so a second crew's payday sheet
    // is not headed with somebody else's initials.
    const lines = [shortName() + ' payday — ' + today, ''];
    for (const c of cleaners) {
      const st = c.stats;
      if (!st) continue;
      const owed = st.netOwed || 0;
      let line = c.label + ': ';
      if (owed > 0)      line += money(owed) + ' owed';
      else if (owed < 0) line += 'holds ' + money(-owed) + ' back';
      else               line += 'square';
      if (st.cashCollected > 0) line += ' · cash held ' + money(st.cashCollected);
      lines.push(line);
    }
    // Sales rows read the SAME netOwed the roster card and settle flow use
    // (commission ready + bonuses − cash − paid out). This used to fall back
    // to commissionReady — ignoring cash held and payouts made — so the text
    // Sam sent the crew could name a bigger number than the card he'd settle
    // from. Cash held gets the same call-out cleaners get.
    for (const s of salespeople) {
      const owed = Number(s.netOwed) || 0;
      let line = s.label + ' (sales): ';
      if (owed > 0)      line += money(owed) + ' owed';
      else if (owed < 0) line += 'holds ' + money(-owed) + ' back';
      else               line += 'square';
      if (s.cashCollected > 0) line += ' · cash held ' + money(s.cashCollected);
      lines.push(line);
    }
    // crewKpis.totalOwed sums cleaners AND sales, so this total is the sum
    // of the per-person lines above — the text can't contradict itself.
    lines.push('', 'Total owed right now: ' + money(crewKpis.totalOwed));
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      toast.success('Payday summary copied — paste it into a text');
    } catch (_) {
      toast.error('Could not copy — try again');
    }
  }

  // Snapshot-at-mount by design — a $derived here had zero reactive deps, so
  // it never recomputed anyway; a plain const is honest about that.
  const today = todayISO();

  // Roles in the org. We treat 'admin' (Sam) as the owner card and any
  // distinct cleaner found in store.jobs as a Cleaner row.
  const ownerStats = $derived(computeOwnerStats(store.jobs, store.invoices, today, store.cleanerExtras, store.payoutRecords));

  // Use the shared pro avatar palette
  const initials = sharedInitials;

  function cleanerLabel(key) {
    return displayName(key);
  }

  // The owner and salespeople who never clean have their own surfaces (the
  // Profit page and the sales drill), not a crew row. Their old jobs still pay
  // correctly; they just don't generate a Crew card.
  function isExcludedFromCrew(key) {
    return !isCrewKey(key);
  }

  // The roster seed: everyone on the team roster (store.cleaners), so someone
  // hired with no job yet still appears and can be given a phone number.
  const seedCleanerKeys = $derived.by(() => {
    const keys = [];
    for (const r of (store.cleaners || [])) {
      const k = normCleaner(r?.name);
      if (k && !isExcludedFromCrew(k)) keys.push(k);
    }
    return keys;
  });

  const cleaners = $derived.by(() => {
    const map = new Map();
    const makeRow = (key) => ({
      key,
      label: cleanerLabel(key),
      stats: null,
      weekly: new Array(12).fill(0),
      todayCount: 0,
      weekCount: 0,
      doneCount: 0,
      jobsCount: 0,
      paidCount: 0
    });

    // Pre-seed the workspace's own roster so a hired-but-unbooked crew member
    // still gets a card (see the note on seedCleanerKeys). Already filtered of
    // the excluded keys, and Map.set is idempotent on a repeat.
    for (const key of seedCleanerKeys) map.set(key, makeRow(key));

    // ONE pass over jobs: discover rows AND group each cleaner's jobs, so
    // the per-row loop below never re-scans the whole jobs array (was
    // O(cleaners × jobs) with normCleaner run over everything per row).
    const jobsByCleaner = new Map();
    for (const j of store.jobs) {
      if (!j.cleaner) continue;
      const key = normCleaner(j.cleaner);
      if (!key) continue;
      if (isExcludedFromCrew(key)) continue;
      if (!map.has(key)) map.set(key, makeRow(key));
      let bucket = jobsByCleaner.get(key);
      if (!bucket) { bucket = []; jobsByCleaner.set(key, bucket); }
      bucket.push(j);
    }

    const today0 = new Date(today + 'T12:00:00');
    // For each row, compute stats by passing the cleaner key into the helper.
    // Pass cleanerExtras + payoutRecords so netOwed / cashCollected / extras
    // line up with the legacy app's numbers exactly. NOTE: the helper must
    // keep receiving the FULL jobs list — cashCollectedBy inside it counts
    // cash a cleaner collected on jobs assigned to someone else.
    for (const row of map.values()) {
      row.stats = computePayStats(
        store.jobs,
        row.key,
        store.cleanerExtras,
        store.payoutRecords
      );
      const mine = jobsByCleaner.get(row.key) || [];
      row.jobsCount = mine.length;
      const done = mine.filter(isJobDone);
      row.doneCount = done.length;
      row.paidCount = done.filter(isJobPaid).length;
      row.todayCount = mine.filter(j => j.date === today).length;
      for (const j of done) {
        if (!j.date) continue;
        const jd = new Date(j.date + 'T12:00:00');
        // One subtraction/divide feeding both reads — dayDiff was recomputing
        // the identical expression. Math.floor of the same float, same answer.
        const diff = (today0 - jd) / 86_400_000;
        if (diff >= 0 && diff < 7) row.weekCount += 1;
        // 12-week buckets
        const dayDiff = Math.floor(diff);
        const weekIdx = 11 - Math.floor(dayDiff / 7);
        if (weekIdx >= 0 && weekIdx < 12) row.weekly[weekIdx] += jobCut(j);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.stats.lifetimeEarned - a.stats.lifetimeEarned);
  });

  // ─── Salespeople ───
  // Distinct from cleaners. Pulled from any job where `soldBy` parses to a
  // salesperson in the owner's commission settings. Per-channel split:
  // online vs direct.
  //
  // All sales money math (commission, cash, extras, payouts, the Pre-Data-Loss
  // cutoff, and CURRENT-YEAR scoping) is derived by computeSalesStats() in
  // pay.js — the single source of truth shared with MyPay and SalesDrill, so
  // all three surfaces always agree — nothing Crew-specific is computed here.
  //
  // A 12-WEEK COMMISSION SPARKLINE USED TO BE BUILT HERE AND NOTHING READ IT.
  // It bucketed every one of the salesperson's done jobs into twelve weekly
  // sums to feed a per-card trace that the zero-charts pass deleted (see the
  // note on the roster card's stat grid). The array then rode along through
  // `teamRows`' spread into every render, and the only consumer of a `weekly`
  // bucket on this page — `crewWeekly` — reads `cleaners`, never `salespeople`.
  // Verified before removal: `weekly` had no reader outside the cleaner loop.
  const salespeople = $derived.by(() => {
    const known = salesPeople().map((p) => p.key);
    return known
      .map((key) => {
        const st = computeSalesStats(store.jobs, key, store.cleanerExtras, store.payoutRecords, { scope: 'cy', today });
        return {
          key,
          label: displayName(key),
          // ACTIVE rates (owner override over compiled), read through the
          // same salesPctFor the commission dollars run through — so the
          // rate chip on the card can never state a % the math isn't paying.
          rates: { online: salesPctFor(key, 'online'), direct: salesPctFor(key, 'direct') },
          cutoffDate: st.cutoffDate,
          commissionLifetime: st.commissionLifetime,
          commissionOwed: st.commissionOwed,
          commissionReady: st.commissionPaid,
          onlineEarned: st.onlineCut,
          directEarned: st.directCut,
          onlineRev: st.onlineRev,
          directRev: st.directRev,
          onlineCount: st.onlineCount,
          directCount: st.directCount,
          doneCount: st.doneJobs.length,
          // soldCount = total attributed jobs this year (done + pipeline),
          // preserving the original roster filter below. (st.soldCount is
          // done-only, so we use scopedAllJobs.length here on purpose.)
          soldCount: st.scopedAllJobs.length,
          bonusesTotal: st.extrasTotal,
          cashCollected: st.cashCollected,
          paidOut: st.paidOut,
          // Straight off the helper — the ONE net-owed for a salesperson
          // (commissionPaid + extras − cash − paidOut). The payday summary
          // and teamRows both read this instead of re-deriving it.
          netOwed: st.netOwed
        };
      })
      .filter(r => r.soldCount > 0 || r.commissionLifetime > 0 || known.length === 1)
      .sort((a, b) => b.commissionLifetime - a.commissionLifetime);
  });

  // Crew-wide KPIs — ready-to-pay model.
  // totalReady  = paid-out-able earnings (done + client paid). Headline.
  // totalAR     = pipeline (done but client unpaid) — shown as a sub
  //               number so Sam can see what'll convert to Ready soon.
  // totalOwed   = sum of positive netOwed (people currently owed money).
  //
  // SALESPEOPLE COUNT. These totals used to sum cleaners only, while the
  // roster below shows Ian's card with its own Settle button — so the hero
  // could read "all square with the crew" while a card underneath said
  // "Settle · $500". The header now sums every person the page invites you
  // to settle. No double count is possible: the owner and sales-only people are excluded
  // from the cleaner roster, so nobody appears in both lists. The sales
  // terms mirror teamRows' projection exactly (ready = client-paid
  // commission + flat bonuses; AR = commission waiting on clients).
  // workingToday / compRate stay cleaner-only — sales don't work jobs.
  // Today's crew work, done of booked. The old line was "67% of crew jobs
  // done" across every crew job ever booked — future ones included, so
  // booking next month ahead made the crew look behind.
  const crewToday = $derived.by(() => {
    const t = todayISO();
    const js = (store.jobs || []).filter((j) => j && j.date === t && String(j.status || '') !== 'cancelled'
      && normCleaner(j.cleaner) && !isOwner(normCleaner(j.cleaner)));
    return { n: js.length, done: js.filter(isJobDone).length };
  });
  const crewKpis = $derived.by(() => {
    const cs = cleaners;
    let totalReady    = cs.reduce((s, c) => s + (c.stats?.readyToPayOut || 0), 0);
    let totalAR       = cs.reduce((s, c) => s + (c.stats?.owedNow || 0), 0);
    let totalEarned   = cs.reduce((s, c) => s + (c.stats?.lifetimeEarned || 0), 0);
    let totalOwed     = cs.reduce((s, c) => s + Math.max(0, c.stats?.netOwed || 0), 0);
    let totalCash     = cs.reduce((s, c) => s + (c.stats?.cashCollected || 0), 0);
    let totalPaidOut  = cs.reduce((s, c) => s + (c.stats?.paidOut || 0), 0);
    for (const sp of salespeople) {
      totalReady   += sp.commissionReady + sp.bonusesTotal;
      totalAR      += sp.commissionOwed;
      totalEarned  += sp.commissionLifetime + sp.bonusesTotal;
      totalOwed    += Math.max(0, sp.netOwed || 0);
      totalCash    += sp.cashCollected || 0;
      totalPaidOut += sp.paidOut || 0;
    }
    const workingToday  = cs.filter(c => c.todayCount > 0).length;
    const totalDone     = cs.reduce((s, c) => s + c.doneCount, 0);
    const totalJobs     = cs.reduce((s, c) => s + c.jobsCount, 0);
    const compRate      = totalJobs > 0 ? Math.round(totalDone / totalJobs * 100) : 0;
    // totalJobs rides along so the hero can ask "is there anything to gauge"
    // — a 0% completion ring over zero jobs is a reading of nothing.
    return { totalReady, totalAR, totalEarned, totalOwed, totalCash, totalPaidOut, workingToday, compRate, totalJobs, crewSize: cs.length + salespeople.length };
  });

  // ─── Presentational derivations (display-only — no money/pay math changes) ──
  // A crew-wide 12-week earnings spark, summed across every cleaner's existing
  // `weekly` bucket array. Pure formatting of data already computed above.
  const crewWeekly = $derived.by(() => {
    const out = new Array(12).fill(0);
    for (const c of cleaners) {
      const w = c.weekly || [];
      for (let i = 0; i < 12; i++) out[i] += w[i] || 0;
    }
    return out;
  });

  // Week-over-week trend % from the crew weekly spark (last full bucket vs the
  // one before it). Display-only chip for the headline instrument cluster.
  function weekTrend(arr) {
    if (!arr || arr.length < 2) return null;
    const cur = arr[arr.length - 1] || 0;
    const prev = arr[arr.length - 2] || 0;
    if (prev === 0) return null;   // growth out of nothing is not a percentage
    return Math.round(((cur - prev) / prev) * 1000) / 10;
  }
  // A week still in progress at $0 isn't "-100% vs last week" — that's news
  // only once something has been earned.
  const crewTrend = $derived.by(() => { const t = weekTrend(crewWeekly); return t != null && t <= -99.5 ? null : t; });

  // Orphan-job radar — jobs with no cleaner assigned. These sit invisible in
  // crew financials until someone surfaces them. Admin sees a callout that
  // jumps into the Jobs page filtered to orphans for bulk-assignment.
  const orphans = $derived.by(() => orphanJobsStats(store.jobs));

  // Both radar panels open the review sheet. The cash one used to run the
  // all-at-once backfill on any tap of the card, which is how two of Duk's
  // jobs got marked as cash he collected by accident.
  let reviewOpen = $state(false);
  let reviewMode = $state('cleaner');
  function openReview(m) { reviewMode = m; reviewOpen = true; }

  // Cash-orphan radar — done+cash+paid jobs where cashCollector is unset
  // but a cleaner IS assigned. Each one is cash the cleaner pocketed that
  // never offset what Sam owes them back. The "Duk $950" symptom lives here.
  const cashOrphans = $derived.by(() => {
    let count = 0, total = 0;
    const byCleaner = {};
    for (const j of (store.jobs || [])) {
      const isCash = String(j.payMethod || '').toLowerCase() === 'cash';
      if (!isCash) continue;
      const isDone = isJobDone(j);
      const isPaid = isJobPaid(j);
      const hasCleaner = !!String(j.cleaner || '').trim();
      const missingCollector = !String(j.cashCollector || '').trim();
      if (isDone && isPaid && hasCleaner && missingCollector) {
        count += 1;
        const t = Number(j.total) || 0;
        total += t;
        byCleaner[j.cleaner] = (byCleaner[j.cleaner] || 0) + t;
      }
    }
    return { count, total, byCleaner };
  });

  // ─── Unified Team table ───
  // Cleaners + salespeople projected into one row shape so a single
  // roster can sort + filter across them. Each row carries its origin
  // _role so the click handler knows which drill to open.
  // ── VIEW MEMORY ───────────────────────────────────────────────────────
  // Every control on this page was component-local `$state`, and the route is
  // lazily mounted — so opening somebody's drill from the roster, following it
  // to a job, and coming back reset the role tab to All AND threw the
  // statement window back to YTD. On a payday that is the exact round trip Sam
  // makes per person: pick a period, read a row, open the drill to check a
  // job, come back, re-pick the period. Six people, six re-picks.
  // See lib/viewMemory.js — scalars only, module-scoped, cleared by a reload.
  let teamFilter = $state(recall('crew', 'teamFilter', 'all')); // all | cleaner | sales

  // Crew pay rows — READY-TO-PAY model. `_ready` is the column the user
  // pays from (only client-paid commissions/cuts count). `_arPending` is
  // pipeline that'll convert to ready once invoices clear. `_netOwed` is
  // the operational "what I owe RIGHT NOW" number (ready + extras − cash
  // − paidOut), not the full accounting liability.
  const teamRows = $derived.by(() => {
    const rows = [];
    for (const c of cleaners) {
      rows.push({
        ...c,
        _role: 'cleaner',
        _rateLabel: hourlyRateFor(c.key) > 0 ? '$' + hourlyRateFor(c.key) + '/h' : Math.round(pctForCleaner(c.key) * 100) + '%',
        _todayCount: c.todayCount,
        _doneCount: c.doneCount,
        _cashHeld: c.stats?.cashCollected || 0,
        _ready: c.stats?.readyToPayOut || 0,        // primary "lifetime" column → ready-to-pay
        _arPending: c.stats?.owedNow || 0,           // pipeline (done but unpaid by client)
        _lifetimeEarned: c.stats?.lifetimeEarned || 0,  // accounting view, surfaced in drill
        _netOwed: c.stats?.netOwed || 0
      });
    }
    for (const s of salespeople) {
      // For sales: ready = commissionReady (paid done commissions only).
      // arPending = commissionOwed (done sales where client hasn't paid).
      // Bonuses are flat (don't depend on client payment), so always count
      // toward ready and netOwed.
      const ready     = s.commissionReady + s.bonusesTotal;
      const arPending = s.commissionOwed;
      const lifetimeEarned = s.commissionLifetime + s.bonusesTotal;
      rows.push({
        ...s,
        _role: 'sales',
        _rateLabel: Math.round(s.rates.online * 100) + '/' + Math.round(s.rates.direct * 100) + '%',
        _todayCount: 0,
        _doneCount: s.doneCount,
        _cashHeld: s.cashCollected,
        _ready: ready,
        _arPending: arPending,
        _lifetimeEarned: lifetimeEarned,
        // computeSalesStats' own netOwed — identical arithmetic to the
        // (ready − cash − paidOut) this used to re-derive inline, but now
        // there is exactly one place the number is made.
        _netOwed: s.netOwed
      });
    }
    return rows;
  });

  const visibleTeam = $derived.by(() => {
    if (teamFilter === 'cleaner') return teamRows.filter(p => p._role === 'cleaner');
    if (teamFilter === 'sales')   return teamRows.filter(p => p._role === 'sales');
    return teamRows;
  });

  // Display-only ordering for the roster cards — owed-most first so the people
  // Sam needs to settle bubble to the top (mirrors the old table's default
  // sort on net-owed desc). Pure sort of the already-derived rows; never
  // changes how any value is computed.
  const rosterCards = $derived.by(() =>
    visibleTeam.slice().sort((a, b) => (b._netOwed || 0) - (a._netOwed || 0))
  );

  // (maxOwed / owedPct used to scale an amber fill-bar on every card relative
  // to the most-owed person — "a leaderboard of liabilities". It was a
  // relative-proportion chart beside a figure that already states the amount,
  // and the roster is already sorted most-owed first, so rank is carried by
  // order. Removed with the bar.)

  // ─── Presentational-only shaping for the CARBON composition ─────────────
  // Display strings + flags. None of these change a computed value — they
  // format the existing crewKpis / roster derives so the cockpit reads as a
  // calm editorial page: open header, open money row, floating crew cards.
  const isAdmin = $derived(store.viewAs === 'admin');
  // Brand-new WORKSPACE, not an empty roster — see EmptyState.isDayOne. A
  // business with jobs on the book but nobody assigned yet is not day one.
  const dayOneBook = $derived(isDayOne(store));
  // The hero money + caption swap with role. Admin's hero anchor is profit
  // collected (the owner cockpit number); sales sees cash-in-hand.
  const heroValue = $derived(isAdmin ? ownerStats.profitCollected : crewKpis.totalCash);
  const heroLabel = $derived(isAdmin ? 'Profit collected' : 'Cash in hand');

  // The two command-band pills, as menu items. Phone folds them into the
  // overflow sheet (see .cb-more in the phone block); desktop keeps the pills
  // and never paints this menu. Identical handlers — one source of truth for
  // what each action does.
  const bandActions = $derived([
    { key: 'copy',  label: 'Copy payday summary', icon: 'messages',    onclick: copyPaydaySummary },
    { key: 'owner', label: 'Profit & loss',  icon: 'arrow-right', onclick: openOwner }
  ]);

  // ─── Honest-empty facts for the hero band ───────────────────────────────
  // A cold database used to open this page on "$0.00" (in the all-square
  // green, no less) over "all square with the crew · $0.00 cash in crew
  // hands · profit collected $0.00" — three settlement facts about a ledger
  // with nothing in it, plus a 0% completion ring and a flat 12-week line
  // with a $0.00 crosshair. "All square" is a RESULT of settling; it cannot
  // be true of a crew that has never worked. So: before the store is ready
  // the ledger is UNKNOWN (loading has its own voice), and until the first
  // job / extra / payout exists the band names the state instead of
  // asserting money. Every instrument returns the moment one record lands.
  const crewLoading = $derived(store.loadState === 'loading');
  // A business with nobody on the crew and no pay history yet. The payday
  // figures, the ledger and the statements would all read $0 and "nothing
  // yet", so the page is just the one thing to do: add the crew.
  const crewEmpty = $derived(!crewLoading && rosterCards.length === 0 && !crewHasHistory);
  // CREW pay history: a job someone other than the owner worked, a bonus, or
  // a payout. A solo owner's own jobs don't count — they made the page show
  // "$0 · all square with the crew" to somebody with no crew.
  const crewHasHistory = $derived(
    (store.jobs || []).some((j) => { const k = normCleaner(j.cleaner); return !!k && !isOwner(k); }) ||
    (store.cleanerExtras || []).length > 0 ||
    (store.payoutRecords || []).length > 0
  );
  // A chart of twelve zeros is not a chart — suppressed below, same rule as
  // the Dashboard hero trend.
  // Four headline Metric cells — owed / ready / cash held / paid out. Tone
  // renders as a small label dot only (Metric's chroma diet); values stay ink.
  const metricPanels = $derived([
    {
      label: 'Owed to crew',
      value: money(crewKpis.totalOwed),
      // "All square" is a settlement result — it can't be claimed by a
      // ledger that has never had anything in it (same rule as the hero).
      sub: crewKpis.totalOwed > 0 ? 'ready + extras − cash − paid out'
         : crewHasHistory ? 'all square right now'
         : 'nothing on the ledger yet',
      tone: crewKpis.totalOwed > 0 ? 'gold' : 'neutral',
      delta: null
    },
    {
      label: 'Ready to pay',
      value: money(crewKpis.totalReady),
      // Plain words: "AR" is the bookkeeper's term, not the crew boss's.
      sub: crewKpis.totalAR > 0 ? `${money(crewKpis.totalAR)} waiting on clients` : 'client-paid · payable today',
      tone: 'positive'
      // The week-over-week move is said once, labelled, in the hero.
    },
    {
      label: 'Cash in hand',
      value: money(crewKpis.totalCash),
      sub: 'crew holds · offsets owed',
      tone: 'neutral',
      delta: null
    },
    {
      label: 'Paid out',
      value: money(crewKpis.totalPaidOut),
      sub: 'e-transfer + cash settlements',
      tone: 'neutral',
      delta: null
    }
  ]);

  // ─── Recent settlements ledger (display-only) ───────────────────────────
  // The payout records the Settle flow writes, newest first — the SAME array
  // computePayStats already offsets against (store.payoutRecords), so this
  // section is pure presentation of money math that already ran above. It
  // closes the payday loop on-page: owed up top, who got paid down here.
  const SETTLE_SHOW = 10;
  const settlements = $derived.by(() =>
    (store.payoutRecords || [])
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
  );
  const recentSettlements = $derived(settlements.slice(0, SETTLE_SHOW));
  const settleSummary = $derived.by(() => {
    const t0 = new Date(today + 'T12:00:00');
    let count30 = 0, total30 = 0, totalAll = 0;
    for (const p of settlements) {
      const amt = Number(p?.amount) || 0;
      totalAll += amt;
      if (!p?.date) continue;
      const diff = (t0 - new Date(String(p.date) + 'T12:00:00')) / 86_400_000;
      if (diff >= 0 && diff < 30) { count30 += 1; total30 += amt; }
    }
    return { count30, total30, totalAll };
  });
  function settlementWho(p) {
    return displayCleaner(payoutCleanerOf(p)) || 'Crew';
  }
  // A ledger row opens the person's drill. isSalesPerson reads the MERGED
  // commission table (owner override over compiled) — the same membership
  // test computeSalesStats gates on — so a salesperson added in settings
  // routes to the sales drill instead of a zeroed cleaner view.
  function openSettlement(p) {
    const key = normCleaner(payoutCleanerOf(p));
    if (!key) return;
    if (isSalesPerson(key)) openSales(key);
    else openCleaner(key);
  }

  // ─── Statements — the period ledger + CSV export ─────────────────────────
  // T4A season used to mean rebuilding "what did I pay Duk this year" from
  // paper. This section answers it for any window, and hands the same numbers
  // to a spreadsheet.
  //
  // Every figure comes out of lib/crewStatement.js, which does no arithmetic
  // of its own — it scopes store.jobs / cleanerExtras / payoutRecords to the
  // window and calls computePayStats (cleaners) or computeSalesStats (sales),
  // the exact helpers the roster above already runs. A statement therefore
  // cannot disagree with the card it sits under.
  let stmtKey  = $state(recall('crew', 'stmtKey',  'ytd'));
  let stmtFrom = $state(recall('crew', 'stmtFrom', ''));
  let stmtTo   = $state(recall('crew', 'stmtTo',   ''));
  // One effect for the page's whole view state (see the note on teamFilter).
  // Payout/phone-edit drafts and the busy flags are deliberately absent — they
  // describe an operation in flight, and restoring one paints a control that
  // never resolves.
  $effect(() => { rememberAll('crew', { teamFilter, stmtKey, stmtFrom, stmtTo }); });

  const stmtPeriod = $derived(
    stmtKey === 'custom'
      ? resolvePeriod('custom', today, { from: stmtFrom, to: stmtTo })
      : resolvePeriod(stmtKey, today)
  );

  const statements = $derived.by(() => {
    const args = {
      jobs: store.jobs,
      extras: store.cleanerExtras,
      payouts: store.payoutRecords,
      clients: store.clients,
      period: stmtPeriod,
      todayIso: today
    };
    // ONE window scoping for the whole roster. buildStatement used to redo it
    // per person: three full-array date filters plus a clients-to-Map walk,
    // six times over, for six identical answers. The context computes them
    // once and every statement reads it — the per-person MONEY call is
    // untouched and still runs per person, on arrays with the same members in
    // the same order. The context is also memoised on array identity + window,
    // so flipping the period chips back to one you already looked at re-scopes
    // nothing.
    const ctx = makeStatementContext(args);
    const out = cleaners.map(c => buildStatement({ ...args, ctx, cleanerKey: c.key, label: c.label }));
    for (const s of salespeople) out.push(buildSalesStatement({ ...args, ctx, cleanerKey: s.key, label: s.label }));
    // Owed-most first, matching the roster's ordering instinct.
    return out.sort((a, b) => (b.stats.netOwed || 0) - (a.stats.netOwed || 0));
  });

  // Column totals — a plain sum of the per-person scalars above, so the
  // TOTAL row and the CSV's TOTAL row are the same addition.
  const stmtTotals = $derived.by(() => {
    const t = { jobs: 0, earned: 0, ar: 0, ready: 0, extras: 0, cash: 0, paid: 0, net: 0, undated: 0 };
    for (const st of statements) {
      const s = st.stats;
      t.jobs   += st.counts.jobs;
      t.earned += s.lifetimeEarned;
      t.ar     += s.owedNow;
      t.ready  += s.readyToPayOut;
      t.extras += s.extrasTotal;
      t.cash   += s.cashCollected;
      t.paid   += s.paidOut;
      t.net    += s.netOwed;
      t.undated += st.undated.jobs + st.undated.extras + st.undated.payouts;
    }
    return t;
  });

  function exportStatement(st) {
    if (downloadCsv(statementFilename(st), statementCsv(st))) {
      toast.success(`${st.label} · ${st.period.label} statement downloaded`);
    } else {
      toast.error('Could not build the file — try again');
    }
  }
  // Sam settles by text message — the CSV is for the accountant, this is
  // for the crew group chat. statementText() renders the SAME stats object
  // the row displays (crewStatement.js does no math of its own), so what
  // gets pasted into the text is what the table says, to the cent.
  async function copyStatementText(st) {
    try {
      await navigator.clipboard.writeText(statementText(st, money));
      toast.success(`${st.label} · ${st.period.label} copied — paste it into a text`);
    } catch (_) {
      toast.error('Could not copy — try again');
    }
  }
  function exportRoster() {
    if (!statements.length) { toast.info('Nobody on the roster yet'); return; }
    if (downloadCsv(rosterFilename(statements), rosterCsv(statements))) {
      toast.success(`Crew pay summary · ${stmtPeriod.label} downloaded`);
    } else {
      toast.error('Could not build the file — try again');
    }
  }
  function openStatementPerson(st) {
    if (st.kind === 'sales') openSales(st.key);
    else openCleaner(st.key);
  }
</script>

<div class="bento">

  <!-- ───────── PAYDAY COCKPIT — open header ─────────
       Unboxed on the canvas (shared .command-band scaffold). The hero number
       is the one Sam acts on: what's owed to the crew RIGHT NOW. Payday
       summary is one tap → clipboard → text the crew. The right rail carries
       the page's ONE chart (12-week crew earnings, cobalt) + completion ring
       + the reports drill. CARBON: no brass in chrome — accents are cobalt,
       semantic green/amber live only in small chips below. -->
  {#if !crewEmpty}
  <header class="cw-hero v2" data-span="12">
    <div class="cw-lead">
      <p class="cw-eyebrow"><Icon name="crew" size={14} />{isAdmin ? 'Payday' : 'Crew'} · {crewKpis.crewSize} crew · {crewKpis.workingToday} working today</p>
      {#if !crewHasHistory}
        <h1 class="cw-money cw-state">{crewLoading ? 'Opening the ledger…' : 'No pay history yet'}</h1>
        <p class="cw-sub">{crewLoading ? 'Loading crew pay…' : 'Pay, cash collected and settle-ups land here as the first jobs get done.'}</p>
      {:else}
        <h1 class="cw-money num" class:clear={crewKpis.totalOwed === 0}><AnimatedNumber value={crewKpis.totalOwed} format={money} /></h1>
        <p class="cw-sub">
          {crewKpis.totalOwed > 0 ? 'Owed to the crew right now.' : crewKpis.totalPaidOut > 0 ? 'All square with the crew.' : 'Nothing owed to the crew yet.'}
          {#if crewTrend != null}<span class="cw-delta" class:up={crewTrend > 0} class:down={crewTrend < 0}>Crew pay {(Math.round(crewTrend) > 0 ? '+' : '') + Math.round(crewTrend)}% vs last week</span>{/if}
        </p>
      {/if}
      <div class="cw-acts">
        {#if isAdmin}
          <button class="cw-primary" type="button" onclick={copyPaydaySummary} aria-label="Copy payday summary for texting the crew"><Icon name="messages" size={16} />Copy payday summary</button>
          <button class="cw-ghost" type="button" onclick={openOwner}>Profit &amp; loss<Icon name="arrow-right" size={14} /></button>
        {/if}
        <button class="cw-ghost" type="button" onclick={openReports} aria-label="Open reports period switcher"><Icon name="building" size={14} />Reports</button>
      </div>
    </div>

    <div class="cw-ledger" aria-label="Crew money overview">
      {#if crewToday.n > 0}
        <div class="cw-today">
          <div class="cw-today-top"><span>Today</span><b class="num">{crewToday.done} of {crewToday.n} done</b></div>
          <span class="cw-track"><span style="width:{Math.round((crewToday.done / crewToday.n) * 100)}%"></span></span>
        </div>
      {/if}
      {#if crewHasHistory}
        {#each metricPanels.slice(1) as m (m.label)}
          <div class="cw-cell">
            <span class="cw-cl"><i class="dot {m.tone || ''}"></i>{m.label}</span>
            <b class="num">{m.value}</b>
            {#if m.sub}<small>{m.sub}</small>{/if}
          </div>
        {/each}
      {/if}
    </div>
  </header>
  {/if}

  <!-- ───────── Radar callouts (admin) ─────────
       The only card chrome before the roster — true floating alert objects
       (Panel tone= gives them the accent seam). Each renders only when its
       signal exists, so an all-clear day collapses them. -->
  {#if isAdmin && orphans.count > 0}
    <!-- Full row when the cash-orphans panel isn't rendering — a lone span-6
         left a half-row black void beside it. -->
    <Panel span={cashOrphans.count > 0 ? 6 : 12} tone="cobalt" class="radar">
      {#snippet header()}
        <span class="eyebrow radar-eye">Missing {worker}</span>
        <span class="radar-num amb">{orphans.count}</span>
      {/snippet}
      <button class="radar-btn" type="button" onclick={() => openReview('cleaner')} aria-label="Review {orphans.count} jobs missing a {worker}">
        <p class="radar-body">
          <strong>{orphans.count} job{orphans.count === 1 ? '' : 's'}</strong> with no {worker} ·
          {money(orphans.total)} in work · {orphans.doneCount} done · {orphans.paidCount} client-paid
          <span class="dim">— not appearing in crew earnings</span>
        </p>
        <span class="radar-cta">Review &amp; assign <Icon name="arrow-right" size={12} /></span>
      </button>
    </Panel>
  {/if}

  {#if isAdmin && cashOrphans.count > 0}
    <Panel span={orphans.count > 0 ? 6 : 12} tone="cobalt" class="radar">
      {#snippet header()}
        <span class="eyebrow radar-eye">Cash missing collector</span>
        <span class="radar-num pos">{money(cashOrphans.total)}</span>
      {/snippet}
      <button class="radar-btn" type="button" onclick={() => openReview('cash')} aria-label="Review {cashOrphans.count} cash payments with no collector">
        <p class="radar-body">
          <strong>{cashOrphans.count} cash payment{cashOrphans.count === 1 ? '' : 's'}</strong> with no collector ·
          {Object.entries(cashOrphans.byCleaner).map(([who, amt]) => who + ' ' + money(amt)).join(' · ')}
          <span class="dim">— won't reduce what's owed back</span>
        </p>
        <span class="radar-cta">Review one by one <Icon name="arrow-right" size={12} /></span>
      </button>
    </Panel>
  {/if}

  <!-- ───────── Team roster — open section, floating person cards ─────────
       The Panel (neutral, non-hero) renders as an open section: quiet label,
       title, hairline rule. The crew cards inside ARE true objects, so they
       keep card chrome — CARBON flat panel fill, hairline border, one cobalt
       accent rail, per-person 12-week spark. All/Cleaners/Sales tabs filter
       via teamFilter → visibleTeam. -->
  <Panel span={12}>
    {#snippet header()}
      <div class="phead">
        <!-- The tab says Crew; the roster's title said "Team". -->
        <span class="eyebrow">Roster</span>
        <h2 class="phead-title">Your crew</h2>
      </div>
      <!-- NOT A TABLIST. It was declared `role="tablist"` with `role="tab"`
           children and `aria-selected` — and there is no `role="tabpanel"`
           anywhere on this page for them to control, no `aria-controls`, and
           no arrow-key roving focus. That is an incomplete widget, and an
           incomplete widget is worse than a plain one: a screen reader
           announces "tab, 1 of 3" and promises a panel relationship and
           keyboard model the page does not implement.
           These are what they look like — three filter buttons over one grid
           that stays put. The sibling control 250 lines down (the statement
           period chips) already gets this right as `role="group"` +
           `aria-pressed`, which is also the grammar Clients and Calendar use.
           One page, one grammar, and the valid one. -->
      <!-- With nobody on the roster, the empty state below carries the one
           "Add a person" and there's nothing to filter. -->
      {#if canInvite && rosterCards.length > 0}
        <button class="hero-pill add-person" type="button" onclick={() => openInvite()}>
          <Icon name="plus" size={12} /> Add a person
        </button>
      {/if}
      <!-- Only when there are two kinds of people to choose between: with
           everyone a crew member, "All 1 | Crew members 1" filtered nothing. -->
      {#if rosterCards.length > 0 && salespeople.length > 0}
      <div class="roster-tabs" role="group" aria-label="Filter team by role">
        <button class="tab-pill" type="button" aria-pressed={teamFilter === 'all'}     class:active={teamFilter === 'all'}      onclick={() => teamFilter = 'all'}>All <span class="pill-count">{teamRows.length}</span></button>
        <button class="tab-pill" type="button" aria-pressed={teamFilter === 'cleaner'} class:active={teamFilter === 'cleaner'}  onclick={() => teamFilter = 'cleaner'}>{Workers} <span class="pill-count">{cleaners.length}</span></button>
        {#if salespeople.length > 0}
          <button class="tab-pill" type="button" aria-pressed={teamFilter === 'sales'} class:active={teamFilter === 'sales'}    onclick={() => teamFilter = 'sales'}>Sales <span class="pill-count">{salespeople.length}</span></button>
        {/if}
      </div>
      {/if}
    {/snippet}

    {#if rosterCards.length === 0}
      <!-- Trade-neutral: this ships to pressure washers, landscapers, roofers
           and pool techs, and "assign a cleaner" told all four of them the
           product was not built for them. And a first-run empty with no
           button is the dead end the component's dev audit exists to name —
           on day one there is a real destination, and every other day the
           honest answer is that a job assignment fills this, not a button. -->
      {#if canInvite}
        <EmptyState
          kind="day-one"
          icon="crew"
          title="Add your crew"
          hint="Each person gets a text with a link and a code. They tap it and they're in — no password to remember."
          steps={[
            'Add them by name and mobile number.',
            'Text them the link from here.',
            'Put them on jobs; their pay tracks itself.'
          ]}
          actionLabel="Add a person"
          onaction={() => openInvite()}
          footnote="Crew only ever see their own jobs and their own pay."
        />
      {:else if dayOneBook}
        <EmptyState
          kind="day-one"
          icon="crew"
          title="No one on the crew yet"
          hint="People land on this page by being put on a job — then their hours, pay and jobs all track themselves."
          actionLabel="Open the calendar"
          actionHref="#/calendar"
          footnote="Crew only ever see their own jobs and their own pay."
        />
      {:else}
        <EmptyState
          kind="waiting"
          icon="crew"
          title="No one on the crew yet"
          hint="Put somebody on a job and they show up here."
        />
      {/if}
    {:else}
      <!-- PAY LEDGER — one row per person, every figure in a fixed column so
           the eye reads DOWN a column (who holds cash, who is owed) instead
           of hunting across cards of uneven height. Identity, phone and app
           access share the first cell; the only loud thing in a row is the
           settle button, and it only exists when money is actually owed. -->
      <div class="led" role="table" aria-label="Crew pay ledger">
        <div class="led-row led-head" role="row">
          <span role="columnheader" class="lc-person">Person</span>
          <span role="columnheader" class="lc-n">Jobs done</span>
          <span role="columnheader" class="lc-n">Cash held</span>
          <span role="columnheader" class="lc-n">Ready</span>
          <span role="columnheader" class="lc-n">Net owed</span>
          <span role="columnheader" class="lc-act"><span class="sr-only">Action</span></span>
        </div>
        {#each rosterCards as p (p._role + ':' + p.key)}
          {@const owed = p._netOwed || 0}
          {@const drillKey = p._role === 'cleaner' ? 'cleanerKey' : 'salesKey'}
          {@const isHeld = drills[drillKey] === p.key}
          {@const isSeen = drills[drillKey] === null && lastOpened[drillKey] === p.key}
          {@const uid = canInvite ? loginOf(p) : null}
          {@const ph = rosterPhone(p)}
          <div class="led-row" role="row" class:is-open={isHeld} class:is-seen={isSeen} style="--avatar: {colorFor(p.label)}">
            <div class="lc-person" role="cell">
              <button class="led-open" type="button" aria-current={isHeld ? 'true' : undefined}
                onclick={() => p._role === 'cleaner' ? openCleaner(p.key) : openSales(p.key)} aria-label="Open {p.label}">
                <span class="led-av" aria-hidden="true">{initials(p.label)}{#if p._todayCount > 0}<span class="led-live"></span>{/if}</span>
                <span class="led-id">
                  <span class="led-name">{p.label}{#if p._todayCount > 0}<span class="led-today">On today</span>{/if}</span>
                  <span class="led-meta">{p._role === 'cleaner' ? Worker : 'Sales'} · <span class="num">{p._rateLabel || '—'}</span></span>
                </span>
              </button>
              <div class="led-sub">
                {#if phoneEditKey === cardKey(p)}
                  <input class="led-phone-input" type="tel" inputmode="tel" autocomplete="off"
                    placeholder={examplePhone() || 'Their mobile'} bind:value={phoneDraft} use:focusInput
                    onblur={() => commitPhone(p)} onkeydown={phoneKeydown}
                    aria-label="Phone number for {p.label} — Enter saves, Escape cancels" />
                {:else if ph}
                  <button class="led-link num" type="button" onclick={() => startPhoneEdit(p)} aria-label="Edit {p.label}'s phone — {formatPhone(ph)}"><Icon name="phone" size={12} />{formatPhone(ph)}</button>
                {:else}
                  <button class="led-link" type="button" onclick={() => startPhoneEdit(p)} aria-label="Add a phone number for {p.label}"><Icon name="phone" size={12} />Add phone</button>
                {/if}
                {#if canInvite}
                  <span class="led-dot" aria-hidden="true"></span>
                  {#if uid}
                    <button class="led-link" type="button" onclick={() => openInvite({ name: p.label, reissueFor: uid })} title="Send a new join code if they changed phones"><Icon name="smartphone" size={12} />On the app</button>
                  {:else}
                    <button class="led-link warm" type="button" onclick={() => openInvite({ name: p.label, phone: ph })}>Send join code</button>
                  {/if}
                {/if}
              </div>
            </div>
            <span class="lc-n num" role="cell" data-k="Jobs done">{p._doneCount || 0}</span>
            <span class="lc-n num" role="cell" data-k="Cash held">{#if (p._cashHeld || 0) > 0}{money(p._cashHeld)}{:else}<span class="led-nil">—</span>{/if}</span>
            <span class="lc-n num" role="cell" data-k="Ready">
              {money(p._ready || 0)}
              {#if p._arPending > 0}<small class="led-wait" title="Done, but the client hasn't paid yet — moves to Ready once the invoice clears">+{money(p._arPending)} waiting</small>{/if}
            </span>
            <span class="lc-n num led-owed" role="cell" data-k="Net owed" class:neg={owed < 0} class:nil={owed === 0}>
              {#if owed > 0}{money(owed)}{:else if owed < 0}−{money(Math.abs(owed))}<small class="led-wait">holds it back</small>{:else}Even{/if}
            </span>
            <span class="lc-act" role="cell">
              {#if owed > 0}
                <button class="led-settle" type="button"
                  onclick={() => openPayoutFor({ label: p.label, stats: { netOwed: owed, cashCollected: p._cashHeld || 0 } })}
                  aria-label="Settle up with {p.label} for {money(owed)}">Settle</button>
              {/if}
            </span>
          </div>
        {/each}
      </div>
    {/if}
  </Panel>

  <!-- ───────── Recent settlements — open ledger section ─────────
       Closes the payday loop: owed up top, who actually got paid down here.
       Same store.payoutRecords the pay math already offsets against — pure
       presentation, newest first. Rows drill into the person. -->
  {#if crewHasHistory || recentSettlements.length > 0}
  <Panel span={12}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Ledger</span>
        <h2 class="phead-title">Recent settlements</h2>
      </div>
      {#if settleSummary.count30 > 0}
        <span class="phead-meta">{money(settleSummary.total30)} paid in the last 30 days · {settleSummary.count30} payout{settleSummary.count30 === 1 ? '' : 's'}</span>
      {:else if settlements.length > 0}
        <span class="phead-meta">{money(settleSummary.totalAll)} settled all-time · none in the last 30 days</span>
      {/if}
    {/snippet}

    {#if recentSettlements.length === 0}
      <!-- `waiting`, not the default monument: you cannot settle up before
           anyone has worked, so there is no button that fills this. -->
      <EmptyState
        kind="waiting"
        icon="dollar"
        title="No payouts recorded yet"
        hint="Every time you settle up with somebody it lands in this ledger."
      />
    {:else}
      <ul class="ledger-list">
        {#each recentSettlements as p, i (p.id || String(p.date || '') + ':' + i)}
          {@const who = settlementWho(p)}
          <li class="ledger-row">
            <button type="button" class="lr-open" onclick={() => openSettlement(p)} aria-label="Open {who}'s pay">
              <span class="lr-avatar" style="--avatar: {colorFor(who)}" aria-hidden="true">{initials(who)}</span>
              <span class="lr-main">
                <span class="lr-who">{who}</span>
                <span class="lr-note">{p.note || p.label || 'Crew payout'}</span>
              </span>
              {#if p.method}<span class="lr-method">{p.method}</span>{/if}
              <span class="lr-when">{relativeDay(p.date) || '—'}</span>
              <span class="lr-amt">{money(Number(p.amount) || 0)}</span>
            </button>
          </li>
        {/each}
      </ul>
      {#if settlements.length > SETTLE_SHOW}
        <p class="ledger-more">Latest {SETTLE_SHOW} of {settlements.length} — full history is on each person's page.</p>
      {/if}
    {/if}
  </Panel>
  {/if}

  <!-- ───────── Statements — pay by period, exportable ─────────
       The T4A / "what did I pay Duk this year" surface. Pick a window, read
       every crew member's period numbers, take the CSV. Open hairline-ruled
       section: the table IS the content, no card chrome. Each figure is
       computed by the same pay engine as the roster above — crewStatement.js
       only narrows the date range and calls computePayStats /
       computeSalesStats, so the two sections can never disagree.

       Admin-gated, matching the other whole-crew money surfaces on this page
       (the payday-summary copy and the radar callouts). Sales reaches /crew
       for the roster + scheduling view; a downloadable file of everybody's
       earnings is the owner's. -->
  {#if isAdmin && crewHasHistory}
  <Panel span={12}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Statements</span>
        <h2 class="phead-title">Pay by period</h2>
      </div>
      <div class="stmt-controls">
        <div class="stmt-chips h-scroll" role="group" aria-label="Statement period">
          {#each STATEMENT_PERIODS as p (p.key)}
            <button class="s-chip" type="button" class:active={stmtKey === p.key}
                    aria-pressed={stmtKey === p.key} onclick={() => stmtKey = p.key}>{p.label}</button>
          {/each}
          <button class="s-chip" type="button" class:active={stmtKey === 'custom'}
                  aria-pressed={stmtKey === 'custom'} onclick={() => stmtKey = 'custom'}>Custom</button>
        </div>
        <button class="hero-pill" type="button" onclick={exportRoster}
                aria-label="Download a CSV covering the whole crew for {stmtPeriod.label}">
          <Icon name="archive" size={12} /> Download all · CSV
        </button>
      </div>
    {/snippet}

    {#if stmtKey === 'custom'}
      <div class="stmt-range">
        <label class="rng">
          <span class="rng-k">From</span>
          <input type="date" bind:value={stmtFrom} max={stmtTo || today} />
        </label>
        <label class="rng">
          <span class="rng-k">To</span>
          <input type="date" bind:value={stmtTo} min={stmtFrom || undefined} />
        </label>
        <span class="rng-note">Leave either side blank for an open end.</span>
      </div>
    {/if}

    <p class="stmt-caption">
      <span class="nw">{stmtPeriod.label}</span>
      <span class="nw">{dateRange(stmtPeriod.from, stmtPeriod.to)}</span>
      <span class="nw">{money(stmtTotals.earned)} earned</span>
      <span class="nw">{money(stmtTotals.paid)} paid out</span>
    </p>

    {#if statements.length === 0}
      <!-- Trade-neutral, and `waiting`: a statement is built by work, not by
           a button on the reports panel. -->
      <EmptyState
        kind="waiting"
        icon="crew"
        title="No one to report on yet"
        hint="Put somebody on a job and their statement builds itself."
      />
    {:else}
      <div class="stmt-scroll">
        <ul class="stmt-list">
          <li class="stmt-row stmt-head">
            <span class="sr-who">Crew member</span>
            <span class="sr-n">Jobs</span>
            <span class="sr-n">Earned</span>
            <span class="sr-n">Cash kept</span>
            <span class="sr-n">Extras</span>
            <span class="sr-n">Paid out</span>
            <span class="sr-n">Net owed</span>
            <span class="sr-act"></span>
          </li>

          {#each statements as st (st.kind + ':' + st.key)}
            {@const s = st.stats}
            <li class="stmt-row">
              <button class="sr-who sr-open" type="button" onclick={() => openStatementPerson(st)}
                      aria-label="Open {st.label}'s pay">
                <span class="sr-avatar" style="--avatar: {colorFor(st.label)}" aria-hidden="true">{initials(st.label)}</span>
                <span class="sr-id">
                  <span class="sr-name">{st.label}</span>
                  <span class="sr-role">{st.kind === 'sales' ? 'Sales' : Worker} · {st.rateLabel}</span>
                </span>
              </button>
              <span class="sr-n" data-k="Jobs">{st.counts.jobs}</span>
              <span class="sr-n" data-k="Earned">
                {money(s.lifetimeEarned)}
                {#if s.owedNow > 0}<span class="sr-sub">{money(s.owedNow)} waiting on clients</span>{/if}
              </span>
              <span class="sr-n" data-k="Cash kept">{s.cashCollected > 0 ? '− ' + money(s.cashCollected) : '—'}</span>
              <span class="sr-n" data-k="Extras">
                {s.extrasTotal !== 0 ? (s.extrasTotal > 0 ? '+ ' : '− ') + money(Math.abs(s.extrasTotal)) : '—'}
              </span>
              <span class="sr-n" data-k="Paid out">{s.paidOut > 0 ? '− ' + money(s.paidOut) : '—'}</span>
              <span class="sr-n sr-net" data-k="Net owed">
                {money(Math.abs(s.netOwed))}
                <span class="sr-sub">{s.netOwed > 0 ? 'owed' : s.netOwed < 0 ? 'holds back' : 'even'}</span>
              </span>
              <span class="sr-act">
                <button class="csv-btn" type="button" onclick={() => copyStatementText(st)}
                        aria-label="Copy {st.label}'s {st.period.label} recap as plain text for a message">Text</button>
                <button class="csv-btn" type="button" onclick={() => exportStatement(st)}
                        aria-label="Download {st.label}'s {st.period.label} statement as a CSV file">CSV</button>
              </span>
            </li>
          {/each}

          <li class="stmt-row stmt-total">
            <span class="sr-who"><span class="sr-name">Everyone</span></span>
            <span class="sr-n" data-k="Jobs">{stmtTotals.jobs}</span>
            <span class="sr-n" data-k="Earned">{money(stmtTotals.earned)}</span>
            <span class="sr-n" data-k="Cash kept">{stmtTotals.cash > 0 ? '− ' + money(stmtTotals.cash) : '—'}</span>
            <span class="sr-n" data-k="Extras">
              {stmtTotals.extras !== 0 ? (stmtTotals.extras > 0 ? '+ ' : '− ') + money(Math.abs(stmtTotals.extras)) : '—'}
            </span>
            <span class="sr-n" data-k="Paid out">{stmtTotals.paid > 0 ? '− ' + money(stmtTotals.paid) : '—'}</span>
            <span class="sr-n sr-net" data-k="Net owed">{money(stmtTotals.net)}</span>
          </li>
        </ul>
      </div>

      <p class="stmt-foot">
        {Workers} earn a percentage of every job they work; sales earns commission on jobs sold. Both
        run through the same settle-up ledger, so one file covers the whole crew.
        {#if stmtTotals.undated > 0}
          <span class="stmt-warn">{stmtTotals.undated} record{stmtTotals.undated === 1 ? '' : 's'} carry no date and can't be placed in a window — pick All time to include {stmtTotals.undated === 1 ? 'it' : 'them'}.</span>
        {/if}
      </p>
    {/if}
  </Panel>
  {/if}

  <CrewReview bind:open={reviewOpen} mode={reviewMode} {worker} />
  <InviteModal bind:open={inviteOpen} name={invitePreset.name} phone={invitePreset.phone} reissueFor={invitePreset.reissueFor} />

  <PayoutModal
    bind:open={() => payoutTarget !== null, (v) => { if (!v) payoutTarget = null; }}
    crewMember={payoutTarget?.label || ''}
    suggestedAmount={payoutTarget?.amount || 0}
    cashHeld={payoutTarget?.cash || 0}
    oncancel={() => payoutTarget = null}
    onsettled={() => payoutTarget = null}
  />
</div>

<style>
  /* ───────── Command band contents ─────────
     The band scaffold (.command-band / .cb-*) is global in app.css; here we
     style only this page's extras: the payday action pills, the wk/wk delta
     chip, and the right-rail chart caption + reports drill. CARBON: pills
     are quiet hairline controls — the cobalt icon is the only accent. */
  .cb-eyebrow-row { flex-wrap: wrap; row-gap: var(--s-2); }
  .hero-pill {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-1);
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--line-2);
    padding: 6px 13px;
    min-height: 32px;
    border-radius: var(--r-md);
    cursor: pointer;
    flex-shrink: 0;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .hero-pill :global(svg) { color: var(--ink-3); }
  .hero-pill:hover { background: rgba(15, 23, 42, 0.072); border-color: var(--line-3); color: var(--ink-0); }
  .hero-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  /* Pacing as words and a dot — the same voice as the Dashboard hero. It was a
     red- or green-filled pill beside the page's one ink number. */
  .hero-delta {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-3);
    letter-spacing: 0;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .hero-delta::before {
    content: ''; width: 6px; height: 6px; border-radius: 50%; flex: none;
    background: var(--ink-4);
  }
  .hero-delta.up::before   { background: var(--positive); }
  .hero-delta.down::before { background: var(--negative); }

  /* The named-state voice of the hero slot ("No pay history yet", "Opening
     the ledger…") — same display family as .cb-money (app.css), stepped
     down in size and ink so a named silence never shouts like a reading.
     Double-class so it outranks every .cb-money size rule at any width. */
  .cb-money.cb-money-state {
    font-size: clamp(26px, 3.4vw, 34px);
    letter-spacing: -.008em;
    color: var(--ink-2);
  }
  .hero-reports {
    appearance: none;
    margin-top: var(--s-2);
    text-align: left;
    font: inherit;
    color: inherit;
    cursor: pointer;
    /* A labelled link, not a little card: the only boxed thing in an open
       band was the door to Reports. */
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: var(--s-2) 0;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    transition: color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .hero-reports:hover .hr-label { color: var(--ink-0); text-decoration: underline; text-underline-offset: 3px; }
  }
  .hero-reports:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .hr-label {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-1);
  }
  .hr-label :global(svg) { color: var(--ink-3); }
  .hr-sub { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }

  /* ───────── Completion — one line of text, at every width ─────────
     The dial's CSS (.ring / .ring-track / .ring-fill / .ring-center /
     .ring-num / .ring-pct / .ring-label — six rules, ~40 lines) went with the
     markup. Svelte prunes unused selectors, so leaving them would have been
     dead weight in the source and nothing in the bundle either way.
     `.ring-line` keeps its name: it is still the completion reading, and the
     name is what the mobile block below refers to. */
  .ring-line {
    margin: 0;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
  }
  .ring-line strong { color: var(--ink-0); font-weight: 600; }

  /* The phone overflow menu that carries the two band pills. Never paints
     on desktop, where the pills themselves are in the eyebrow row. */
  .cb-more { display: none; }

  /* ───────── Money quartet — open editorial figures row ─────────
     No box: four Metric cells directly on the canvas, split by vertical
     hairlines. The command band's bottom rule above + whitespace below do
     the sectioning. */
  .money-row {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    padding: var(--s-2) var(--s-2) var(--s-3);
    min-width: 0;
  }
  .money-cell {
    min-width: 0;
    padding: 0 var(--s-5);
    border-left: 1px solid var(--line);
  }
  .money-cell:first-child { border-left: none; padding-left: 0; }

  /* ───────── Panel header shared bits ───────── */
  .phead { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .phead-title {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -.008em;
    color: var(--ink-0);
    line-height: 1;
  }
  .phead-meta {
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    align-self: flex-end;
  }

  /* ───────── Radar tone panels (admin callouts) ─────────
     Each is a Panel whose body is one clickable area. The eyebrow takes the
     tone accent; the big number sits opposite it in the header row — amber /
     green, semantic short text only. */
  /* Eyebrow in ink with the exception dot; the tone-coloured words and their
     gradient tick went with the app-wide eyebrow mark. */
  .radar-eye { color: var(--ink-3); }
  .radar-eye::before {
    content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber);
  }
  .radar-num {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -.008em;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  /* Ink figures — the dot on the eyebrow is the tone. */
  .radar-num.amb, .radar-num.pos { color: var(--ink-0); }
  .radar-btn {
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
    padding: 0;
    cursor: pointer;
  }
  .radar-btn:disabled { opacity: 0.65; cursor: wait; }
  .radar-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; border-radius: var(--r-sm); }
  .radar-body {
    font-size: var(--t-sm);
    color: var(--ink-1);
    line-height: 1.45;
  }
  .radar-body strong { color: var(--ink-0); }
  .radar-body .dim { color: var(--ink-3); }
  .radar-cta {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
    transition: gap var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .radar-btn:not(:disabled):hover .radar-cta { color: var(--ink-0); gap: 8px; }

  /* ───────── Roster ───────── */
  .roster-tabs {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    background: var(--bg-2);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    flex-shrink: 0;
  }
  .tab-pill {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    padding: 6px 13px;
    min-height: 32px;
    border-radius: var(--r-sm);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .tab-pill:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  .tab-pill.active { color: var(--ink-0); background: var(--bg-3); }
  .tab-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .pill-count {
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 1px 0;
    border-radius: 0;
    background: transparent;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
  }
  .tab-pill.active .pill-count { color: var(--ink-1); }

  /* ───────── Roster grid of crew cards — the true floating objects ─────────
     CARBON card: flat --panel-fill, --panel-line hairline, 14px radius, one
     cobalt accent rail. Hover is a hairline step, not a glow. */
  .roster-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
    gap: var(--s-4);
  }

  .crew-card {
    position: relative;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--panel-line);
    border-radius: var(--r-xl);
    background: var(--panel-fill);
    box-shadow: var(--panel-shadow);
    overflow: hidden;
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  /* (The 3px cobalt rail down every card's left edge is gone — a rail on
     every object, lit brighter for whoever is on today, which the green dot
     on their avatar and the "On today" line already say.) */
  @media (hover: hover) {
    .crew-card:hover {
      border-color: var(--line-2);
      background: var(--panel-2-fill);
    }
  }
  .crew-card:focus-within { border-color: color-mix(in srgb, var(--cwc-cobalt-2) 50%, var(--panel-line)); }

  /* ─── HELD / SEEN — the card whose drill is open, and the one you just
     closed ───────────────────────────────────────────────────────────────
     On payday this page is worked person by person: open a card, check a
     number in the drill, close it, move to the next. Nothing marked where you
     had been, so every close meant re-reading a grid of near-identical cards
     to find your place — and the cards REORDER by net-owed, so "it was second
     from the left" stopped being true the moment a settlement landed.
     Same vocabulary as every other list in the cockpit (Jobs' `.job.is-open`,
     Clients' `.rel-card.is-open`): accent fill plus a cobalt EDGE, and the
     edge is whatever edge the object already has — here, its border. Seen
     keeps the edge alone: a landmark, not a state. Both are paint only; the
     card does not move, resize, or reorder.
     Declared after :hover so the mark survives the cursor, with its own hover
     rung below so the cursor is still answered. */
  .crew-card.is-open {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
  }
  @media (hover: hover) {
    .crew-card.is-open:hover {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      border-color: var(--accent-edge);
    }
  }
  /* Never paints beside .is-open — the class is only applied with no drill up. */
  .crew-card.is-seen { border-color: var(--accent-edge); }

  /* Tappable body — everything except the settle button opens the drill. */
  .card-open {
    appearance: none;
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    padding: var(--s-4) var(--s-4) var(--s-3);
    width: 100%;
    min-width: 0;
  }
  .card-open:focus-visible { outline: 2px solid var(--accent); outline-offset: -3px; border-radius: var(--r-md); }

  .card-head {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    min-width: 0;
  }
  .avatar {
    position: relative;
    flex-shrink: 0;
    width: 44px;
    height: 44px;
    border-radius: var(--r-md);
    background: var(--avatar);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -.008em;
    color: #fff;
  }
  .avatar-live {
    position: absolute;
    right: -3px;
    bottom: -3px;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--green);
    border: 2px solid var(--panel-fill);
  }
  .card-id { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .card-name {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -.008em;
    line-height: 1.05;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .card-meta { display: inline-flex; align-items: center; gap: 6px; }
  /* Role + rate — quiet hairline chips, sentence case; identity comes from
     the text, not a candy color. */
  /* Role and rate are words on the meta line, joined by a middot — two
     hairline capsules under a name was chrome for two facts. */
  .role-chip,
  .rate-chip {
    font-size: var(--t-xs);
    font-weight: 500;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    background: none;
    border: none;
    padding: 0;
  }
  .rate-chip::before { content: '·'; margin-right: 6px; color: var(--ink-4); }
  .rate-chip { font-variant-numeric: tabular-nums; }
  /* Same token drift as .ar-tag — --green is var(--stamp-green), not rgb(52,211,153). */
  .today-flag {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    /* A dot and a word: the green pill was the only filled capsule on a card
       whose avatar already carries the live dot. */
    gap: 6px;
    color: var(--ink-2);
    background: none;
    border: none;
    padding: 0;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .today-flag::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--green); flex: none; }

  /* Stat grid — jobs / cash / ready in a 3-up row */
  .card-stats {
    display: grid;
    grid-template-columns: auto auto 1fr;
    gap: var(--s-2) var(--s-4);
    align-items: end;
  }
  .cs { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .cs:last-child { align-items: flex-end; text-align: right; }
  .cs-k {
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .cs-v {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    line-height: 1;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .cs-cash { display: inline-flex; }
  .cs-dash { color: var(--ink-3); font-weight: 600; }
  .cs-ready {
    display: inline-flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    /* Ink: payable money is a figure, and a green figure is the colour the
       grammar keeps off numbers. */
    color: var(--ink-0);
  }
  /* Mixed from --amber (var(--rust)), not the pre-chroma-diet rgb(251,191,36)
     this used to hard-code — the text was already the muted token, so the
     pill read as two different ambers stacked on each other. */
  /* Pending client money as a quiet footnote to Ready — not an amber pill.
     It is not a warning; it is money on its way. */
  .ar-tag {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    background: none;
    border: none;
    padding: 0;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.01em;
  }

  /* ───────── Phone row — the roster's quiet inline surface ─────────
     Hairline-ruled strip between the card body and the money footer. The
     number is ink, the affordance is ghost text — no chrome until the input
     swaps in. Controls hold 44px so thumbs land on the truck phone. */
  .phone-row {
    display: flex;
    align-items: center;
    min-height: 44px;
    padding: 0 var(--s-4);
    border-top: 1px solid var(--panel-line);
  }
  .add-person { margin-left: auto; margin-right: var(--s-2); }
  .app-access {
    display: flex; align-items: center; justify-content: space-between; gap: var(--s-2);
    /* Same side padding as the phone row above it — at 0 the words sat on
       the card's own border. */
    padding: 6px var(--s-4); font-size: var(--t-xs); color: var(--ink-2);
  }
  .access-state { display: inline-flex; align-items: center; gap: 6px; }
  .access-state.dim { color: var(--ink-3); }
  .access-btn {
    appearance: none; background: none; border: 1px solid var(--line); color: var(--ink-1);
    font: inherit; font-weight: 600; border-radius: var(--r-md); padding: 4px 10px; cursor: pointer;
  }
  /* .phone-chip had slipped out of this selector (into .add-person's
     margin rule above), so a saved number drew as the browser's grey
     default button pushed to the right of the row. */
  .phone-chip,
  .phone-add {
    appearance: none;
    background: transparent;
    border: none;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    min-height: 44px;
    padding: 0;
    text-align: left;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .phone-chip { color: var(--ink-1); }
  .phone-chip :global(svg),
  .phone-add :global(svg) { color: var(--ink-3); flex-shrink: 0; }
  .phone-num { font-variant-numeric: tabular-nums; }
  .phone-edit-hint {
    margin-left: auto;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    opacity: 0;
    transition: opacity var(--d-fast) var(--ease-out);
  }
  .phone-chip:hover { color: var(--ink-0); }
  .phone-chip:hover .phone-edit-hint,
  .phone-chip:focus-visible .phone-edit-hint { opacity: 1; }
  .phone-add { color: var(--ink-3); }
  .phone-add:hover { color: var(--ink-1); }
  .phone-chip:focus-visible,
  .phone-add:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-sm); }
  .phone-input {
    width: 100%;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-0);
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    padding: 8px 11px;
    min-height: 44px;
    margin: var(--s-2) 0;
    font-variant-numeric: tabular-nums;
  }
  .phone-input::placeholder { color: var(--ink-3); }
  .phone-input:focus { outline: 2px solid var(--accent); outline-offset: 1px; border-color: var(--line-3); }

  /* ───────── Card footer — net owed + settle action ─────────
     Flat: hairline top, no tinted washes. State lives in the value color
     (semantic amber for owed) and the small tags. */
  .card-foot {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4) var(--s-3) calc(var(--s-4) + 3px);
    border-top: 1px solid var(--panel-line);
  }
  .foot-figure { display: flex; flex-direction: column; gap: 3px; }
  .foot-k {
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .foot-v {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -.008em;
    line-height: 1;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01";
  }
  /* Ink, not amber: a coloured money figure is the one thing the grammar says
     tone must never be. The Settle button beside it is the "money is due"
     signal, and the roster order says who is owed most. */
  .foot-v.amber  { color: var(--ink-0); }
  .foot-v.holds  { color: var(--ink-1); }
  .foot-v.square { color: var(--ink-2); font-size: var(--t-md); }

  /* Settle button — flat semantic-green fill, control radius, hover is a
     background step (no gradient, no lift). */
  /* A secondary control with an honest verb (G4: Settle). It was a neon-mint
     tinted button (var(--accent) — the pre-chroma-diet green) on every card with a
     balance, so a payday roster was a column of green buttons. It is the
     house control now: panel step + hairline, ink words. */
  .settle-btn {
    appearance: none;
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 8px 14px;
    border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    min-height: 36px;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .settle-btn:hover { background: var(--bg-3); border-color: var(--line-3); }
  }
  .settle-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .owed-back-tag {
    grid-column: 2 / -1;
    justify-self: end;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    background: none;
    border: none;
    padding: 4px 0;
    white-space: nowrap;
  }
  .square-tag {
    grid-column: 2 / -1;
    justify-self: end;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
  }

  /* ───────── Recent settlements — open ledger rows ─────────
     Hairline-divided rows directly in the open section: monogram, who +
     note, method chip, relative day, amount. No card chrome — the rule
     under the section header and the whitespace do the framing. */
  .ledger-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .ledger-row + .ledger-row { border-top: 1px solid var(--line); }
  .lr-open {
    appearance: none;
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    width: 100%;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto auto;
    align-items: center;
    gap: var(--s-4);
    padding: var(--s-3) var(--s-2);
    min-height: 52px;
    border-radius: var(--r-md);
    transition: background var(--d-fast) var(--ease-out);
  }
  .lr-open:hover { background: rgba(15, 23, 42, 0.03); }
  .lr-open:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .lr-avatar {
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    border-radius: var(--r-md);
    background: var(--avatar);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-family: var(--font-display);
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: -.008em;
    color: #fff;
  }
  .lr-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .lr-who {
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -.008em;
    line-height: 1.1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lr-note {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lr-method {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
    background: transparent;
    border: none;
    padding: 2px 0;
    border-radius: 0;
    white-space: nowrap;
  }
  .lr-when {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .lr-amt {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    text-align: right;
  }
  .ledger-more {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    padding-top: var(--s-2);
  }

  /* ───────── Statements — pay by period ─────────
     An open, hairline-ruled table sitting straight on the section: the rows
     ARE the content, so no per-row card chrome. Numbers are ink and tabular;
     direction of a balance is stated in words under the figure rather than
     by colouring the number. */
  .stmt-controls {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    flex-wrap: wrap;
    min-width: 0;
  }
  .stmt-chips {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--bg-2);
    max-width: 100%;
  }
  .s-chip {
    appearance: none;
    border: 0;
    background: none;
    color: var(--ink-3);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 6px 12px;
    min-height: 32px;
    border-radius: var(--r-sm);
    cursor: pointer;
    white-space: nowrap;
    flex: none;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .s-chip:hover { color: var(--ink-1); }
  .s-chip.active { background: var(--bg-3); color: var(--ink-0); }
  .s-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

  /* Custom range — two date fields and a plain-words hint, no box. */
  .stmt-range {
    display: flex;
    align-items: flex-end;
    gap: var(--s-4);
    flex-wrap: wrap;
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
    min-width: 0;
  }
  .rng { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .rng-k {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .rng input {
    appearance: none;
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    padding: 8px 11px;
    min-height: 40px;
    font-variant-numeric: tabular-nums;
  }
  .rng input:focus { outline: 2px solid var(--accent); outline-offset: 1px; border-color: var(--line-3); }
  .rng-note { font-size: var(--t-xs); color: var(--ink-3); padding-bottom: 10px; }

  /* Caption — atomic nowrap facts joined by a middot, so a phone wraps
     between facts and never mid-phrase. */
  .stmt-caption {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 3px 9px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    padding: var(--s-3) 0;
    min-width: 0;
  }
  .nw { white-space: nowrap; }
  .stmt-caption .nw + .nw::before { content: '· '; color: var(--ink-4); }

  /* The table can outgrow a narrow laptop panel — it scrolls in its own
     rail rather than letting the page scroll sideways. */
  .stmt-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain; }
  .stmt-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    min-width: 740px;
  }
  .stmt-row {
    display: grid;
    /* Each row is its own grid, so the action track must be FIXED for the
       columns to align across rows — 110px carries the Text + CSV pair. */
    grid-template-columns: minmax(150px, 1.6fr) 54px repeat(5, minmax(88px, 1fr)) 110px;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-2) var(--s-1);
    border-top: 1px solid var(--line);
    min-height: 56px;
    min-width: 0;
  }
  .stmt-row:first-child { border-top: 0; }
  .stmt-head {
    min-height: 0;
    padding-bottom: 7px;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .stmt-head .sr-n { color: var(--ink-3); font-size: var(--t-label); font-weight: 600; }
  .stmt-total { border-top: 1px solid var(--line-2); }
  .stmt-total .sr-name { color: var(--ink-2); }
  .stmt-total .sr-n { color: var(--ink-1); }

  .sr-who { display: flex; align-items: center; gap: var(--s-3); min-width: 0; }
  .sr-open {
    appearance: none;
    background: none;
    border: 0;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    padding: 4px 0;
    border-radius: var(--r-sm);
  }
  .sr-open:hover .sr-name { color: var(--cwc-cobalt-2); }
  .sr-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .sr-avatar {
    flex-shrink: 0;
    width: 30px;
    height: 30px;
    border-radius: var(--r-sm);
    background: var(--avatar);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-family: var(--font-display);
    font-size: var(--t-xs);
    font-weight: 600;
    color: #fff;
  }
  .sr-id { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .sr-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.005em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: color var(--d-fast) var(--ease-out);
  }
  .sr-role {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sr-n {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
    text-align: right;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
    min-width: 0;
  }
  .sr-sub { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); white-space: nowrap; }
  .sr-net { color: var(--ink-0); }
  .sr-act { display: flex; justify-content: flex-end; gap: 6px; min-width: 0; }
  .csv-btn {
    appearance: none;
    background: rgba(15, 23, 42, 0.036);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 6px 11px;
    min-height: 32px;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .csv-btn:hover { background: rgba(15, 23, 42, 0.072); border-color: var(--line-3); color: var(--ink-0); }
  .csv-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .stmt-foot {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.5;
    padding-top: var(--s-3);
  }
  .stmt-warn { color: var(--amber); display: block; margin-top: 4px; }

  /* ───────── Responsive ─────────
     The .bento grid collapses to one column < 900px (app.css). Here we
     collapse the open money row to a 2×2 figure grid, shrink the hero
     number, and stack the card footer so the settle button stays a wide
     44px tap target. */
  /* ── Statements recompose at the CHROME breakpoint, not the phone one ──
     The 8-track table becomes a per-person block: identity across the top,
     the figures as a 2-up label/value grid (each cell's header travels with
     it via data-k), then a full-width export button. Nothing scrolls
     sideways — a pay figure squeezed into a 90px track is worse than a
     slightly taller page.

     It used to start at 720. But the table's own minimum is ~880px of tracks
     (150 + 54 + 5×88 + 110 + gaps), and at 960 the sidebar is already gone,
     so from 960 down the page is narrower than the table and .stmt-scroll
     was sideways-scrolling a MONEY table — the reading Sam does most and the
     one that must never hide a column off-screen. The recomposition starts a
     screen earlier, exactly where the room runs out. The 44px touch floors
     stay at 720 where the rest of the app's floors live. */
  @media (max-width: 960px) {
    .stmt-controls { width: 100%; }
    .stmt-chips {
      flex: 1 1 auto;
      overflow-x: auto;
      scrollbar-width: none;
      scroll-snap-type: x proximity;
    }
    .stmt-chips::-webkit-scrollbar { display: none; }
    .s-chip { scroll-snap-align: start; }

    .stmt-scroll { overflow-x: visible; }
    .stmt-list { min-width: 0; }
    .stmt-head { display: none; }
    .stmt-row {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--s-3) var(--s-4);
      padding: var(--s-4) 0;
      align-items: start;
    }
    .sr-who { grid-column: 1 / -1; }
    .sr-n {
      align-items: flex-start;
      text-align: left;
    }
    .sr-n::before {
      content: attr(data-k);
      font-size: var(--t-label);
      font-weight: 600;
      letter-spacing: 0.01em;
      color: var(--ink-3);
    }
    .sr-act { grid-column: 1 / -1; justify-content: flex-start; }
  }
  @media (max-width: 900px) {
    .money-row { grid-template-columns: 1fr 1fr; row-gap: var(--s-5); }
    .money-cell { padding: 0 var(--s-4); }
    .money-cell:nth-child(odd) { padding-left: 0; border-left: none; }
  }
  @media (max-width: 480px) {
    .cb-sub .cb-sep { display: none; }
    .cb-sub .cb-fact { display: block; }
  }
  @media (max-width: 720px) {
    .cb-money { font-size: var(--t-3xl); }
    .hero-pill { min-height: 44px; }
    .tab-pill { min-height: 44px; }

    /* ── Hero trim ──
       The 108px dial and the two band pills together owned roughly a third of
       the first screen before the money number was reached. The dial is gone
       at every width now (see the ZERO CHARTS note on the markup), so this
       block no longer has to hide it — only the pills still fold, into the
       overflow menu, which is a bottom sheet on touch, so both actions land
       under the thumb instead of at the top of a scroll. */
    .cb-pill { display: none; }
    .cb-more { display: inline-flex; align-items: center; flex: none; }
    /* The eyebrow row is [label][menu] on ONE line — the label truncates
       before the menu wraps under it (it was wrapping, which left a lone
       overflow box floating between the eyebrow and the money). */
    .cb-eyebrow-row { width: 100%; justify-content: space-between; gap: var(--s-3); flex-wrap: nowrap; }
    .cb-eyebrow-row .eyebrow { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* Completion and the Reports door share one line under the sub. */
    .cb-side { flex-direction: row; align-items: center; justify-content: space-between; gap: var(--s-4); }
    .hero-reports { margin-top: 0; align-items: flex-end; text-align: right; }
    .hr-sub { display: none; }
    /* THE QUARTET, HALVED. "Owed to crew" is the hero figure and "Cash in
       hand" is in the sub line directly under it, so on a phone the first
       and third cells were the same two numbers a second time. Ready to pay
       and Paid out are said nowhere else, so they stay, side by side. */
    .money-row { grid-template-columns: 1fr 1fr; }
    .money-cell:nth-child(1), .money-cell:nth-child(3) { display: none; }
    .money-cell:nth-child(2) { padding-left: 0; border-left: none; }
    .money-cell:nth-child(4) { padding-left: var(--s-4); border-left: 1px solid var(--line); }
    .roster-grid { grid-template-columns: minmax(0, 1fr); }
    .card-stats { gap: var(--s-2) var(--s-3); }
    .card-foot {
      grid-template-columns: 1fr auto;
      row-gap: var(--s-2);
    }
    .settle-btn { min-height: 44px; padding: 10px 16px; }
    .owed-back-tag, .square-tag { grid-column: auto; }
    .lr-method { display: none; }
    .lr-open { grid-template-columns: auto minmax(0, 1fr) auto auto; gap: var(--s-3); }

    /* Statements: the recomposition itself now lives in the 960 block above
       (it has to start where the table runs out of room). What's left here is
       the 44px touch-floor pass — the phone breakpoint's own job. */
    .s-chip { min-height: 44px; padding: 0 14px; display: inline-flex; align-items: center; }
    .rng input { min-height: 44px; }
    .rng-note { padding-bottom: 0; }
    .csv-btn { min-height: 44px; padding: 0 18px; display: inline-flex; align-items: center; }
  }
  @media (max-width: 380px) {
    .cb-money { font-size: var(--t-2xl); }
    .money-row { grid-template-columns: 1fr 1fr; row-gap: var(--s-4); }
  }

  /* ── v2 payday header ── */
  .cw-hero { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 380px); gap: 24px; align-items: stretch; padding: 8px 0 8px; }
  .cw-lead { display: flex; flex-direction: column; justify-content: center; gap: 10px; min-width: 0; }
  .cw-eyebrow { display: inline-flex; align-items: center; gap: 8px; margin: 0; font-size: var(--t-label); font-weight: 700; letter-spacing: .12em;  color: var(--v2-brand); }
  .cw-money { margin: 0; font-size: clamp(48px, 6vw, 72px); line-height: 1; letter-spacing: -.008em; font-weight: 700; color: var(--v2-ink); }
  .cw-money.clear { color: var(--v2-brand); }
  .cw-money.cw-state { font-size: clamp(28px, 3.4vw, 40px); }
  .cw-sub { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; font-size: 16px; line-height: 1.5; color: var(--v2-mute); }
  .cw-delta { padding: 3px 10px; border-radius: var(--r-pill); font-size: var(--t-sm); font-weight: 600; background: var(--v2-soft); color: var(--v2-ink-2); }
  .cw-delta.up { background: var(--v2-brand-soft); color: var(--v2-brand-ink); }
  .cw-delta.down { background: var(--v2-warn-soft, var(--v2-soft)); color: var(--v2-warn); }
  .cw-acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  .cw-primary, .cw-ghost { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 16px; border-radius: var(--r-lg); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
  .cw-primary { border: 0; background: var(--v2-brand); color: var(--v2-bg); box-shadow: var(--v2-sh2); }
  .cw-primary:hover { background: var(--v2-brand-ink); }
  .cw-ghost { border: 1px solid var(--v2-line); background: var(--v2-bg); color: var(--v2-ink); box-shadow: var(--v2-sh1); }
  .cw-ghost:hover { border-color: var(--v2-line-2); }
  .cw-primary:focus-visible, .cw-ghost:focus-visible { outline: 2px solid var(--v2-brand); outline-offset: 2px; }
  .cw-ledger { display: flex; flex-direction: column; background: var(--v2-bg); border: 1px solid var(--v2-line); border-radius: var(--r-lg); box-shadow: var(--v2-sh1); overflow: hidden; }
  .cw-today { display: flex; flex-direction: column; gap: 10px; padding: 16px 18px; background: var(--v2-canvas); border-bottom: 1px solid var(--v2-line); }
  .cw-today-top { display: flex; justify-content: space-between; font-size: var(--t-sm); color: var(--v2-mute); }
  .cw-today-top b { color: var(--v2-ink); font-weight: 600; }
  .cw-track { display: block; height: 6px; border-radius: var(--r-pill); background: var(--v2-soft); overflow: hidden; }
  .cw-track span { display: block; height: 100%; border-radius: var(--r-pill); background: var(--v2-brand); }
  .cw-cell { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; column-gap: 12px; padding: 14px 18px; border-bottom: 1px solid var(--v2-line); }
  .cw-cell:last-child { border-bottom: 0; }
  .cw-cl { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 500; color: var(--v2-ink-2); }
  .cw-cell b { font-size: 20px; letter-spacing: -.008em; font-weight: 700; color: var(--v2-ink); }
  .cw-cell small { grid-column: 1 / -1; font-size: var(--t-label); color: var(--v2-mute); }
  .dot { width: 7px; height: 7px; border-radius: var(--r-pill); background: var(--v2-line-2); }
  .dot.green, .dot.cobalt { background: var(--v2-brand); }
  .dot.amber, .dot.red, .dot.gold { background: var(--v2-warn); }
  @media (max-width: 960px) {
    .cw-hero { grid-template-columns: minmax(0, 1fr); gap: 16px; }
    .cw-acts > * { flex: 1 1 auto; justify-content: center; }
  }

  /* ── v2 roster ── */
  .phead-title { font-size: 22px; font-weight: 700; letter-spacing: -.008em; color: var(--v2-ink); }
  .add-person { min-height: 40px; padding: 0 14px; border-radius: var(--r-lg); border: 1px solid var(--v2-line); background: var(--v2-bg); color: var(--v2-ink); font-size: 14px; font-weight: 600; box-shadow: var(--v2-sh1); }
  .roster-tabs { display: inline-flex; gap: 2px; padding: 3px; border-radius: var(--r-lg); background: var(--v2-soft); border: 0; }
  .roster-tabs .tab-pill { border: 0; border-radius: var(--r-lg); padding: 7px 12px; background: none; font-size: var(--t-sm); font-weight: 600; color: var(--v2-mute); }
  .roster-tabs .tab-pill.active { background: var(--v2-bg); color: var(--v2-ink); box-shadow: var(--v2-sh1); }
  .roster-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; }
  .crew-card { background: var(--v2-bg); border: 1px solid var(--v2-line); border-radius: var(--r-lg); box-shadow: var(--v2-sh1); overflow: hidden; transition: box-shadow .2s var(--v2-ease, ease), border-color .2s var(--v2-ease, ease); }
  .crew-card:hover { box-shadow: var(--v2-sh2); }
  .crew-card.is-open { border-color: var(--v2-brand); box-shadow: 0 0 0 3px var(--v2-brand-soft); }
  .crew-card.is-seen { border-color: var(--v2-line-2); }
  .card-open { padding: 18px 18px 14px; }
  .card-open:focus-visible { outline: 2px solid var(--v2-brand); outline-offset: -3px; border-radius: var(--r-lg); }
  .card-head { gap: 12px; }
  .avatar { width: 44px; height: 44px; border-radius: var(--r-lg); font-size: 16px; font-weight: 700; color: var(--v2-bg); }
  .avatar-live { border: 2px solid var(--v2-bg); background: var(--v2-brand); }
  .card-name { font-size: 17px; font-weight: 600; letter-spacing: -.008em; color: var(--v2-ink); }
  .role-chip, .rate-chip { font-size: var(--t-label); color: var(--v2-mute); }
  .today-flag { padding: 4px 10px; border-radius: var(--r-pill); background: var(--v2-brand-soft); color: var(--v2-brand-ink); font-size: var(--t-label); font-weight: 600; }
  .card-stats { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 16px; }
  .cs, .cs:last-child { align-items: flex-start; text-align: left; padding: 10px 12px; border-radius: var(--r-lg); background: var(--v2-soft); }
  .cs-k { font-size: var(--t-label); font-weight: 500; letter-spacing: 0; text-transform: none; color: var(--v2-mute); }
  .cs-v { font-size: 17px; font-weight: 700; letter-spacing: -.008em; color: var(--v2-ink); }
  .ar-tag { display: block; font-size: var(--t-xs); font-weight: 600; color: var(--v2-warn); }
  .phone-row { padding: 10px 18px; border-top: 1px solid var(--v2-line); font-size: var(--t-sm); color: var(--v2-ink-2); }
  .access-btn { min-height: 34px; padding: 0 12px; border-radius: var(--r-lg); border: 1px solid var(--v2-line); background: var(--v2-bg); font-size: var(--t-sm); font-weight: 600; color: var(--v2-ink); }
  .card-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 18px; border-top: 1px solid var(--v2-line); background: var(--v2-canvas); }
  .settle-btn { flex: 1; max-width: 220px; min-height: 42px; border: 0; border-radius: var(--r-lg); background: var(--v2-brand); color: var(--v2-bg); font-size: 14px; font-weight: 600; box-shadow: var(--v2-sh2); }
  .settle-btn:hover { background: var(--v2-brand-ink); }
  .settle-btn:focus-visible { outline: 2px solid var(--v2-brand); outline-offset: 2px; }

  /* ═══ PAY LEDGER ═══ */
  .led { display: flex; flex-direction: column; border: 1px solid var(--panel-line, var(--line-1)); border-radius: var(--r-lg); background: var(--panel, var(--bg-1)); overflow: hidden; }
  .led-row { display: grid; grid-template-columns: minmax(240px, 2.4fr) repeat(4, minmax(92px, 1fr)) 104px; align-items: center; gap: 16px; padding: 14px 20px; border-top: 1px solid var(--line-1); transition: background-color .15s; }
  .led-row:first-child { border-top: 0; }
  .led-row:not(.led-head):hover { background: color-mix(in srgb, var(--accent) 3%, transparent); }
  .led-row.is-open { background: color-mix(in srgb, var(--accent) 6%, transparent); box-shadow: inset 3px 0 0 var(--accent); }
  .led-head { padding-block: 10px; background: var(--bg-2, color-mix(in srgb, var(--ink-0) 2%, transparent)); font-size: var(--t-label); font-weight: 500; color: var(--ink-3); }
  .lc-n { text-align: right; font-size: 15px; font-weight: 600; color: var(--ink-0); display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
  .led-head .lc-n { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); }
  .lc-act { display: flex; justify-content: flex-end; }
  .lc-person { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  .led-open { all: unset; cursor: pointer; display: flex; align-items: center; gap: 12px; min-width: 0; border-radius: var(--r-lg); }
  .led-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  .led-open:hover .led-name { color: var(--accent); }
  .led-av { position: relative; flex: none; width: 36px; height: 36px; border-radius: var(--r-lg); display: grid; place-items: center; font-size: var(--t-sm); font-weight: 600; color: var(--on-accent, #fff); background: var(--avatar); }
  .led-live { position: absolute; right: -2px; bottom: -2px; width: 10px; height: 10px; border-radius: 50%; background: var(--green); box-shadow: 0 0 0 2px var(--panel, var(--bg-1)); }
  .led-id { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .led-name { display: inline-flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 600; color: var(--ink-0); transition: color .15s; }
  .led-today { font-size: var(--t-xs); font-weight: 600; color: var(--green); padding: 2px 7px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--green) 10%, transparent); }
  .led-meta { font-size: var(--t-sm); color: var(--ink-3); }
  .led-sub { display: flex; align-items: center; gap: 8px; padding-left: 48px; font-size: var(--t-label); color: var(--ink-3); min-height: 22px; }
  .led-dot { width: 3px; height: 3px; border-radius: 50%; background: var(--ink-4, var(--ink-3)); }
  .led-link { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; min-height: 32px; color: var(--ink-3); border-radius: 4px; }
  .led-link:hover { color: var(--ink-0); }
  .led-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .led-link.warm { color: var(--accent); font-weight: 600; }
  .led-phone-input { height: 26px; padding: 0 8px; font: inherit; font-size: var(--t-sm); border: 1px solid var(--line-2); border-radius: 6px; background: var(--bg-0, transparent); color: var(--ink-0); width: 180px; }
  .led-phone-input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  .led-nil { color: var(--ink-4, var(--ink-3)); font-weight: 500; }
  .led-wait { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .led-owed { font-size: 16px; }
  .led-owed.nil { color: var(--ink-3); font-weight: 500; }
  .led-owed.neg { color: var(--ink-2); }
  .led-settle { all: unset; cursor: pointer; height: 34px; padding: 0 16px; border-radius: var(--r-lg); background: var(--accent); color: var(--on-accent, #fff); font-size: var(--t-sm); font-weight: 600; display: inline-flex; align-items: center; transition: filter .15s, transform .1s; }
  .led-settle:hover { filter: brightness(1.06); }
  .led-settle:active { transform: translateY(1px); }
  .led-settle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  @media (max-width: 900px) {
    .led-head { display: none; }
    .led-row { grid-template-columns: repeat(3, 1fr); gap: 12px 10px; padding: 16px; }
    .lc-person { grid-column: 1 / -1; }
    .led-sub { padding-left: 48px; flex-wrap: wrap; }
    .lc-n { align-items: flex-start; text-align: left; font-size: 15px; }
    .lc-n::before { content: attr(data-k); font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
    .led-owed { grid-column: 1 / 3; }
    .lc-act { grid-column: 3; align-self: end; }
  }
  .cw-delta, .cw-delta.down, .cw-delta.up { color: var(--ink-3) !important; background: transparent !important; border: 0 !important; padding: 0 !important; font-weight: 500 !important; }
  @media (max-width: 760px) {
    /* Phone: same information, less chrome. One row of actions that scrolls
       sideways, a tighter ledger, and links big enough for a thumb. */
    .cw-hero { gap: 14px; padding: 0; }
    .cw-money { font-size: 44px; }
    .cw-acts { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; margin: 4px -16px 0; padding: 2px 16px 4px; }
    .cw-acts::-webkit-scrollbar { display: none; }
    .cw-acts > * { flex: none; }
    .cw-cell { padding: 11px 14px; }
    .led-link { min-height: 36px; padding: 6px 4px; display: inline-flex; align-items: center; }
  }
</style>
