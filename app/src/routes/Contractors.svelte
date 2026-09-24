<script>
  // ─── Contractors page · CARBON editorial ──────────────────────────────────
  // Lists every contractor batch (a "list" from Dazzle, or a project from
  // Northern Touch) as an open ledger: one unboxed command band carrying the
  // page's hero readout (outstanding from contractors + its companion
  // figures + the one chart), then one open section per contractor — the
  // contractor's NAME is the section title, the deal model its quiet
  // eyebrow — with batches as hairline-separated rows: date, label, crew,
  // jobs, money, status pill, quick action. Wherever a section holds more
  // than one lifecycle stage, the rows read as status runs (in the field →
  // awaiting payment → settled), each led by a quiet label + hairline
  // carrying the run's net. No per-row card chrome; whitespace and
  // hairlines do the dividing.
  //
  // Quick actions live right on the row: Mark invoiced / Mark paid / Reopen,
  // so the common batch lifecycle ops never require a drill open. Row click
  // opens the batch drill; crew names in the sub-line open the cleaner drill.
  //
  // EVERY CREW FIGURE ON THIS PAGE IS THE PAYDAY FIGURE. Crew pay comes from
  // pay.jobCut() and cash is bucketed by who actually COLLECTED it, via
  // batchSettlement() — not from the contractor deal model, which disagrees
  // with payday in two live ways and would have this ledger quoting money
  // nobody is settled against. The reconcile rail under the hero names every
  // sub-job where the two differ; batchSettlement's own header carries the
  // full reasoning.
  //
  // Admin-only. Sam manages all batches; the crew never sees this page,
  // they just see the sub-jobs on their My Today / My Jobs.
  // ─────────────────────────────────────────────────────────────────────────

  import { onMount } from 'svelte';
  import { store, createContractorBatch, updateContractorBatch, canManage } from '../lib/store.svelte.js';

  // ─── One primary per screen (G4) ─── at ≤960 the quick-add disc is the
  // screen's filled control, so the page's own "Dazzle list" steps down to
  // the house control beside its sibling; on a desktop it keeps the fill.
  let narrow = $state(false);
  $effect(() => {
    let mq = null;
    const onChange = (e) => { narrow = e.matches; };
    try {
      mq = window.matchMedia('(max-width: 960px)');
      narrow = mq.matches;
      mq.addEventListener('change', onChange);
    } catch (_) {}
    return () => { try { mq?.removeEventListener('change', onChange); } catch (_) {} };
  });
  import { navigate } from '../lib/router.svelte.js';
  import { openContractorBatch, openCleaner } from '../lib/drills.svelte.js';
  import { money, todayISO, displayCleaner, colorFor } from '../lib/format.js';
  import { CONTRACTORS } from '../lib/contractors.js';
  // The settlement rollup lives with the drill that owns the batch record, so
  // the ledger row and the drill it opens can never quote different money.
  import { batchSettlement } from '../lib/ContractorBatchDrill.svelte';
  import { toast } from '../lib/toast.svelte.js';
  import Icon from '../lib/Icon.svelte';
  import Panel from '../lib/Panel.svelte';
  import Button from '../lib/Button.svelte';
  import StatusPill from '../lib/StatusPill.svelte';
  import EmptyState from '../lib/EmptyState.svelte';
  import AnimatedNumber from '../lib/AnimatedNumber.svelte';

  // Cleaners + sales can't see contractor batches — admin-only.
  onMount(() => {
    if (!canManage()) navigate('/dashboard');
  });

  let q       = $state('');               // search
  let filter  = $state('all');            // all | dazzle | northern | open | invoiced | paid
  let busyBatchId = $state(null);

  // Pull batches enriched with their rollup. Done in one pass so the list,
  // KPIs, and any drill open from this page share the same numbers.
  const enrichedBatches = $derived.by(() => {
    const batches = (store.contractorBatches || []).slice().sort((a, b) => {
      // Sort newest end-date first; fall back to batch.date if no jobs.
      const aJobs = (store.jobs || []).filter(j => j.contractorBatchId === a.id);
      const bJobs = (store.jobs || []).filter(j => j.contractorBatchId === b.id);
      const aEnd = aJobs.map(j => j.date).filter(Boolean).sort().slice(-1)[0] || a.date || '';
      const bEnd = bJobs.map(j => j.date).filter(Boolean).sort().slice(-1)[0] || b.date || '';
      return String(bEnd).localeCompare(String(aEnd));
    });
    return batches.map(b => {
      const jobs = (store.jobs || []).filter(j => j.contractorBatchId === b.id);
      // Payday-true: crew pay from jobCut, cash bucketed by collector. The
      // deal-model originals ride along on `_roll.model` and every place the
      // two disagree is itemised on `_roll.recon`.
      const roll = batchSettlement(jobs);
      const c = CONTRACTORS[b.contractorId] || null;
      return { ...b, _jobs: jobs, _roll: roll, _contractor: c };
    });
  });

  // A batch is SETTLED once the contractor has paid — 'closed' is just a paid
  // batch Sam archived (the batch drill's last lifecycle step is paid →
  // closed). Realized net counted only 'paid', and no filter chip matched
  // 'closed', so pressing "Close batch" made that batch's profit vanish from
  // the hero readout and left the batch reachable only from the All tab.
  // Same definition the LIFECYCLE "Settled" run below already uses.
  const isSettled = (b) => b.status === 'paid' || b.status === 'closed';

  const filtered = $derived.by(() => {
    let arr = enrichedBatches;
    if (filter === 'dazzle')   arr = arr.filter(b => b.contractorId === 'dazzle');
    if (filter === 'northern') arr = arr.filter(b => b.contractorId === 'northern');
    if (filter === 'open')     arr = arr.filter(b => b.status === 'open' || b.status === 'in_progress');
    if (filter === 'invoiced') arr = arr.filter(b => b.status === 'invoiced');
    if (filter === 'paid')     arr = arr.filter(isSettled);
    const term = q.trim().toLowerCase();
    if (term) {
      arr = arr.filter(b =>
        (b.label || '').toLowerCase().includes(term) ||
        (b._contractor?.name || '').toLowerCase().includes(term) ||
        (b.notes || '').toLowerCase().includes(term) ||
        b._jobs.some(j =>
          (j.contractorAddress || '').toLowerCase().includes(term) ||
          (j.clientName || '').toLowerCase().includes(term)
        )
      );
    }
    return arr;
  });

  // When filter === 'all' we group batches by contractor so Dazzle/Northern
  // get their own labeled section. Helps Sam scan one at a time without
  // mixing two different math models.
  const grouped = $derived.by(() => {
    if (filter !== 'all') return null;
    const groups = new Map();
    for (const b of filtered) {
      const k = b.contractorId || '_other';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(b);
    }
    // Surface in deterministic order: dazzle first, then northern, then any
    // future contractors alphabetically.
    const order = ['dazzle', 'northern'];
    return Array.from(groups.entries()).sort((a, b) => {
      const ai = order.indexOf(a[0]);
      const bi = order.indexOf(b[0]);
      if (ai === -1 && bi === -1) return a[0].localeCompare(b[0]);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
  });

  // ─── KPIs ────────────────────────────────────────────────────────────────
  // Outstanding from contractors = my-take for batches that are
  //   in_progress + invoiced (work done or pending, money not in yet).
  // Cash held by crew = cash collected on contractor jobs that hasn't been
  //   settled yet. This is the most operationally useful new number —
  //   tells Sam "Shiro is walking around with $1,554 of my money."
  // My net (paid) = realized profit from settled batches.
  const kpis = $derived.by(() => {
    let outstanding = 0;
    let cashHeld = 0;
    let myNetRealized = 0;
    let openBatches = 0;
    let totalJobs = 0;
    let doneJobs = 0;
    for (const b of enrichedBatches) {
      const r = b._roll;
      totalJobs += r.jobCount;
      doneJobs  += r.doneCount;
      if (b.status === 'open' || b.status === 'in_progress' || b.status === 'invoiced') {
        outstanding += r.myTake;
        cashHeld    += r.cashCollected;
        openBatches += 1;
      }
      if (isSettled(b)) {
        myNetRealized += r.myNet;
      }
    }
    return {
      outstanding: Math.round(outstanding * 100) / 100,
      cashHeld:    Math.round(cashHeld * 100) / 100,
      myNetRealized: Math.round(myNetRealized * 100) / 100,
      openBatches,
      totalBatches: enrichedBatches.length,
      totalJobs,
      doneJobs
    };
  });

  // ─── Reconcile rail ──────────────────────────────────────────────────────
  // Every crew figure on this page is the payday figure. This is the line that
  // stops that from being a silent substitution: it counts the sub-jobs where
  // the contractor deal model would have said something else and totals the
  // money involved, so the ledger explains its own numbers instead of just
  // asserting them. Zero rows → the rail doesn't render at all.
  const recon = $derived.by(() => {
    let batches = 0, rows = 0, payDelta = 0, unattributedCash = 0, noFlat = 0;
    const where = [];
    for (const b of enrichedBatches) {
      const r = b._roll.recon;
      if (!r.hasGap) continue;
      batches += 1;
      rows += r.payGaps.length + r.unattributed.length;
      payDelta += r.payDelta;
      unattributedCash += r.unattributedCash;
      noFlat += r.payGaps.filter(g => g.reason === 'no-flat-stamped').length;
      if (where.length < 3) where.push(b.label || 'Untitled batch');
    }
    return {
      batches, rows, noFlat, where,
      payDelta: Math.round(payDelta * 100) / 100,
      unattributedCash: Math.round(unattributedCash * 100) / 100,
      more: Math.max(0, batches - where.length)
    };
  });

  // ─── Waiting on you ──────────────────────────────────────────────────────
  // This page could always MOVE a batch through its lifecycle — the row
  // actions have been there — but nothing ever told Sam WHICH batch was
  // waiting. A finished Dazzle list that nobody invoiced looks identical to a
  // half-finished one until you read every row's fraction, and an invoice that
  // has gone quiet for six weeks looks identical to one sent yesterday.
  //
  // Two conditions, both read off records that already exist:
  //   ready   every house on the batch is done and it is still open →
  //           the bill has not been sent. Actionable right here.
  //   stale   invoiced, and the invoice went out more than 30 days ago →
  //           the contractor has gone quiet. Opens the batch; nothing here
  //           marks money received that has not been received.
  //
  // `myTake` is the figure both rows carry, because that is what is actually
  // owed to this business — the same number the Outstanding hero sums.
  function ageDaysFromStamp(stamp, fallbackIso) {
    const iso = stamp ? String(stamp).slice(0, 10) : (fallbackIso || '');
    if (!iso) return 0;
    try {
      return Math.round((new Date(todayISO() + 'T12:00:00') - new Date(iso + 'T12:00:00')) / 86_400_000);
    } catch { return 0; }
  }
  const STALE_DAYS = 30;
  const waiting = $derived.by(() => {
    const out = [];
    for (const b of enrichedBatches) {
      const r = b._roll;
      const open = b.status === 'open' || b.status === 'in_progress';
      if (open && r.jobCount > 0 && r.doneCount === r.jobCount) {
        out.push({
          batch: b, kind: 'ready',
          label: 'Ready to invoice',
          detail: `all ${r.jobCount} house${r.jobCount === 1 ? '' : 's'} done · nothing billed yet`,
          amount: r.myTake, age: 0
        });
      } else if (b.status === 'invoiced') {
        const age = ageDaysFromStamp(b.invoicedAt, r.dateEnd || b.date);
        if (age > STALE_DAYS) {
          out.push({
            batch: b, kind: 'stale',
            label: 'Unpaid past ' + STALE_DAYS + ' days',
            detail: `invoiced ${age} days ago · chase it`,
            amount: r.myTake, age
          });
        }
      }
    }
    // Ready first — it is the one you can finish in a single tap — then the
    // oldest silence, then the biggest money.
    return out.sort((a, b) =>
      (a.kind === b.kind ? 0 : a.kind === 'ready' ? -1 : 1)
      || (b.age - a.age)
      || (b.amount - a.amount)
    );
  });
  const waitingMoney = $derived(waiting.reduce((s, w) => s + w.amount, 0));
  const readyCount   = $derived(waiting.filter(w => w.kind === 'ready').length);

  // ─── Counts per filter pill ──────────────────────────────────────────────
  const counts = $derived.by(() => ({
    all:      enrichedBatches.length,
    dazzle:   enrichedBatches.filter(b => b.contractorId === 'dazzle').length,
    northern: enrichedBatches.filter(b => b.contractorId === 'northern').length,
    open:     enrichedBatches.filter(b => b.status === 'open' || b.status === 'in_progress').length,
    invoiced: enrichedBatches.filter(b => b.status === 'invoiced').length,
    paid:     enrichedBatches.filter(isSettled).length
  }));

  // ─── Presentational derived (additive — no logic change) ──────────────────
  // Settled rate across all batches for the hero readout. Purely a read over
  // the same enrichedBatches numbers the KPIs already compute.
  const settledRate = $derived(
    kpis.totalBatches === 0 ? 0 : Math.round((counts.paid / kpis.totalBatches) * 100)
  );

  // Per-contractor aggregate — feeds the figures riding each contractor
  // section's header rule (net · batches · jobs), so the "where my profit
  // sits" answer lives on the rule itself instead of a separate boxed widget.
  const contractorSplit = $derived.by(() => {
    const order = ['dazzle', 'northern'];
    const map = new Map();
    for (const b of enrichedBatches) {
      const k = b.contractorId || '_other';
      if (!map.has(k)) {
        map.set(k, { key: k, name: CONTRACTORS[k]?.name || k, myNet: 0, batches: 0, jobs: 0 });
      }
      const g = map.get(k);
      g.myNet  += b._roll.myNet;
      g.batches += 1;
      g.jobs += b._roll.jobCount;
    }
    const rows = Array.from(map.values()).map(g => ({
      ...g,
      myNet: Math.round(g.myNet * 100) / 100
    }));
    rows.sort((a, b) => {
      const ai = order.indexOf(a.key);
      const bi = order.indexOf(b.key);
      if (ai === -1 && bi === -1) return a.key.localeCompare(b.key);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
    return { rows };
  });

  // ─── New-batch flow ──────────────────────────────────────────────────────
  let creating = $state(false);
  async function newBatch(contractorId) {
    if (creating) return;
    const c = CONTRACTORS[contractorId];
    if (!c) { toast.error('Unknown contractor'); return; }
    creating = true;
    try {
      const id = await createContractorBatch({
        contractorId,
        label: c.shortLabel + ' · ' + todayISO(),
        date:  todayISO()
      });
      openContractorBatch(id);
      toast.success('New ' + c.name + ' batch created');
    } catch (e) {
      toast.error('Failed: ' + (e?.message || e));
    } finally {
      creating = false;
    }
  }

  // ─── Quick-action mutations (right on the row) ───────────────────────────
  async function markInvoiced(batchId, e) {
    e?.stopPropagation?.();
    if (busyBatchId) return;
    busyBatchId = batchId;
    try {
      await updateContractorBatch(batchId, {
        status: 'invoiced',
        invoicedAt: new Date().toISOString()
      });
      toast.success('Marked as invoiced');
    } catch (err) { toast.error('Failed: ' + (err?.message || err)); }
    finally { busyBatchId = null; }
  }
  async function markPaid(batchId, e) {
    e?.stopPropagation?.();
    if (busyBatchId) return;
    busyBatchId = batchId;
    try {
      await updateContractorBatch(batchId, {
        status: 'paid',
        paidAt: new Date().toISOString()
      });
      toast.success('Marked as paid · profit realized');
    } catch (err) { toast.error('Failed: ' + (err?.message || err)); }
    finally { busyBatchId = null; }
  }
  async function reopenBatch(batchId, e) {
    e?.stopPropagation?.();
    if (busyBatchId) return;
    busyBatchId = batchId;
    try {
      await updateContractorBatch(batchId, {
        status: 'in_progress',
        invoicedAt: null,
        paidAt: null
      });
      toast.success('Reopened');
    } catch (err) { toast.error('Failed: ' + (err?.message || err)); }
    finally { busyBatchId = null; }
  }

  // Status pill meta for the row + filter chip.
  const STATUS_META = {
    open:        { label: 'Open',         tone: 'amber'  },
    in_progress: { label: 'In progress',  tone: 'indigo' },
    invoiced:    { label: 'Invoiced',     tone: 'teal'   },
    paid:        { label: 'Paid',         tone: 'green'  },
    closed:      { label: 'Closed',       tone: 'neutral' }
  };

  // Pretty date-range — "May 11 – May 25" if multi-day, "May 25" if one-day.
  function fmtDateRange(start, end) {
    if (!start) return '—';
    const fmt = (iso) => {
      try {
        return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      } catch { return iso; }
    };
    if (!end || end === start) return fmt(start);
    return fmt(start) + ' – ' + fmt(end);
  }

  function daySpan(start, end) {
    if (!start) return 0;
    const s = new Date(start + 'T12:00:00');
    const e = new Date((end || start) + 'T12:00:00');
    return Math.round((e - s) / 86_400_000) + 1;
  }

  // Filter chip definitions for the command band. Pure read of `counts`.
  const filterChips = $derived([
    { k: 'all',      l: 'All',      n: counts.all },
    { k: 'dazzle',   l: 'Dazzle',   n: counts.dazzle },
    { k: 'northern', l: 'Northern', n: counts.northern },
    { k: 'open',     l: 'Open',     n: counts.open },
    { k: 'invoiced', l: 'Invoiced', n: counts.invoiced },
    { k: 'paid',     l: 'Settled',  n: counts.paid }
  ]);

  // ─── Additive presentational deriveds for the filtered section ────────────
  // Aggregate over whatever the filter/search currently shows, so the
  // filtered section's header rule carries the same net · batches · jobs
  // figures the contractor sections do. Pure read of `filtered`.
  const filteredAgg = $derived.by(() => {
    let net = 0, jobs = 0;
    for (const b of filtered) { net += b._roll.myNet; jobs += b._roll.jobCount; }
    return { net: Math.round(net * 100) / 100, jobs };
  });

  // Lifecycle runs — the ledger's status grouping, used wherever grouping
  // exists: inside each contractor section on the all view (when the section
  // spans more than one stage), and as the whole body of a single-contractor
  // view. Each run is led by a quiet label + hairline carrying the run's net.
  // Pure presentational read; nothing vanishes — statuses outside the
  // lifecycle map fall into an "Other" run.
  const LIFECYCLE = [
    { key: 'working',  label: 'In the field',     match: (b) => b.status === 'open' || b.status === 'in_progress' },
    { key: 'invoiced', label: 'Awaiting payment', match: (b) => b.status === 'invoiced' },
    { key: 'settled',  label: 'Settled',          match: (b) => b.status === 'paid' || b.status === 'closed' }
  ];
  function lifecycleRuns(batches) {
    const runs = LIFECYCLE
      .map(d => ({ key: d.key, label: d.label, batches: batches.filter(d.match) }))
      .filter(d => d.batches.length > 0);
    const seen = new Set(runs.flatMap(r => r.batches.map(b => b.id)));
    const rest = batches.filter(b => !seen.has(b.id));
    if (rest.length > 0) runs.push({ key: 'other', label: 'Other', batches: rest });
    return runs;
  }
  function runNet(batches) {
    let n = 0;
    for (const b of batches) n += b._roll.myNet;
    return Math.round(n * 100) / 100;
  }

  // Single-contractor view always reads as runs — the view is ABOUT the
  // lifecycle there, so even a lone stage keeps its label. Null elsewhere.
  const statusRuns = $derived.by(() => {
    if (filter !== 'dazzle' && filter !== 'northern') return null;
    const runs = lifecycleRuns(filtered);
    return runs.length > 0 ? runs : null;
  });

  // Section head copy for the status-filtered views (the contractor-filtered
  // views reuse the contractor header treatment instead).
  const statusHead = $derived.by(() => {
    if (filter === 'open')     return { eyebrow: 'Status view', title: 'Open batches' };
    if (filter === 'invoiced') return { eyebrow: 'Status view', title: 'Awaiting payment' };
    if (filter === 'paid')     return { eyebrow: 'Status view', title: 'Settled batches' };
    return { eyebrow: 'Filtered view', title: filtered.length + ' batch' + (filtered.length === 1 ? '' : 'es') };
  });
</script>

<div class="bento">

  <!-- ───────── COMMAND BAND ─────────
       The page opener, unboxed on the canvas. Identity + new-batch actions,
       then the hero ledger line — outstanding from contractors as THE number,
       its companion figures divided by hairlines — then search + filters.
       One composed opener, closed by the band rule. -->
  <section class="command-band cb-stack" data-span="12">
    <div class="cb-head-row">
      <div class="head-id">
        <span class="eyebrow">Subcontracting · Dazzle + Northern Touch</span>
        <h1 class="page-title">Contractors</h1>
      </div>
      <div class="head-actions">
        <Button variant="secondary" size="md" disabled={creating} onclick={() => newBatch('northern')}>
          {#snippet icon()}<Icon name="plus" size={13} />{/snippet}
          Northern project
        </Button>
        <Button variant={narrow ? 'secondary' : 'primary'} size="md" disabled={creating} onclick={() => newBatch('dazzle')}>
          {#snippet icon()}<Icon name="plus" size={13} />{/snippet}
          Dazzle list
        </Button>
      </div>
    </div>

    <!-- Hero ledger line — the one hero moment. Ink-first numbers; tone
         lives in the small dots. -->
    <div class="ledger-line">
      <div class="fig fig-hero">
        <span class="fig-label">Outstanding from contractors</span>
        <span class="fig-hero-num">
          <AnimatedNumber value={kpis.outstanding} format={money} />
        </span>
        <span class="fig-sub">
          {#if kpis.openBatches === 0}
            all settled — nothing awaiting invoice or payment
          {:else}
            awaiting invoice or payment across {kpis.openBatches} open batch{kpis.openBatches === 1 ? '' : 'es'} · {settledRate}% of batches settled
          {/if}
        </span>
      </div>

      <div class="fig">
        <span class="fig-label"><span class="fig-dot" style="background: var(--cwc-gold)" aria-hidden="true"></span>Cash held by crew</span>
        <span class="fig-num"><AnimatedNumber value={kpis.cashHeld} format={money} /></span>
        <span class="fig-sub">{kpis.cashHeld > 0 ? 'collected on done jobs · nets off whoever holds it' : 'no cash out with the crew'}</span>
      </div>

      <div class="fig">
        <span class="fig-label"><span class="fig-dot" style="background: var(--positive)" aria-hidden="true"></span>Realized net</span>
        <span class="fig-num"><AnimatedNumber value={kpis.myNetRealized} format={money} /></span>
        <span class="fig-sub">{counts.paid} settled batch{counts.paid === 1 ? '' : 'es'} · paid + closed</span>
      </div>

      <div class="fig">
        <span class="fig-label">Sub-jobs done</span>
        <span class="fig-num">{kpis.doneJobs}<span class="fig-frac">/{kpis.totalJobs}</span></span>
        <span class="fig-sub">{kpis.totalBatches === 0 ? 'no batches yet' : 'across ' + kpis.totalBatches + ' batch' + (kpis.totalBatches === 1 ? '' : 'es')}</span>
      </div>
    </div>

    <!-- ───────── Reconcile rail ─────────
         Only renders when the contractor deal model and payday disagree
         somewhere. It exists so the substitution above is never silent: the
         crew money on this page is what payday pays, and this line says how
         far that is from what the batch model would have claimed, and why. -->
    {#if recon.rows > 0}
      <p class="recon-rail">
        <span class="recon-dot" aria-hidden="true"></span>
        <span class="recon-body">
          {#if recon.payDelta !== 0}
            <strong>{money(Math.abs(recon.payDelta))}</strong> of crew pay across
            {recon.rows} sub-job{recon.rows === 1 ? '' : 's'} settles
            {recon.payDelta > 0 ? 'higher' : 'lower'} than the contractor model says.
            {#if recon.noFlat > 0}
              {recon.noFlat === recon.rows ? 'All of them are' : recon.noFlat + ' of them are'}
              Northern sub-job{recon.noFlat === 1 ? '' : 's'} with no flat payout stamped, so payday
              falls back to the percentage.
            {/if}
          {/if}
          {#if recon.unattributedCash > 0}
            <strong>{money(recon.unattributedCash)}</strong> of collected cash has nobody
            recorded as holding it — it is offsetting no one's pay.
          {/if}
          Every crew figure below is payday's. Open
          {#each recon.where as w, i (i)}{i > 0 ? ', ' : ' '}<em>{w}</em>{/each}{#if recon.more > 0} and {recon.more} more{/if}
          to see it job by job.
        </span>
      </p>
    {/if}

    <div class="command">
      <label class="search">
        <span class="search-ic" aria-hidden="true"><Icon name="search" size={14} /></span>
        <input
          type="search"
          placeholder="Search batches, addresses, houses, notes…"
          aria-label="Search batches"
          bind:value={q}
        />
      </label>
      <div class="filter-row" role="group" aria-label="Filter batches">
        {#each filterChips as opt (opt.k)}
          <button
            type="button"
            class="chip"
            class:active={filter === opt.k}
            onclick={() => filter = opt.k}
          >
            {opt.l}<span class="chip-n">{opt.n}</span>
          </button>
        {/each}
      </div>
    </div>
  </section>

  <!-- ───────── WAITING ON YOU ─────────
       The first fold under the band, because it is the only part of this page
       with a clock on it. One hairline row per batch: what is waiting, why,
       and the money involved. A ready batch carries its own Mark-invoiced
       button so the whole loop closes in one tap from the top of the page;
       everything else opens the batch, because the fix lives inside it.
       Renders only when something is waiting. -->
  {#if waiting.length > 0}
    <Panel span={12}>
      {#snippet header()}
        <div class="sec-head">
          <span class="sec-eyebrow">Waiting on you</span>
          <h2 class="sec-title">
            {readyCount > 0 ? readyCount + ' ready to invoice' : 'Chase these'}
            {#if waiting.length > readyCount}
              <span class="sec-take">· {waiting.length - readyCount} gone quiet</span>
            {/if}
          </h2>
        </div>
        <div class="sec-figs" aria-label="Money waiting">
          <span class="sec-fig"><em>{money(waitingMoney)}</em> waiting</span>
        </div>
      {/snippet}

      <ul class="wait-list">
        {#each waiting as w (w.batch.id)}
          <li>
            <div class="wait-row"
              role="button"
              tabindex="0"
              onclick={() => openContractorBatch(w.batch.id)}
              onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openContractorBatch(w.batch.id); } }}
              aria-label="Open batch {w.batch.label || 'Untitled batch'} — {w.label}"
            >
              <span class="wait-rail" data-kind={w.kind} aria-hidden="true"></span>
              <span class="wait-body">
                <span class="wait-name">{w.batch.label || 'Untitled batch'}</span>
                <span class="wait-detail">
                  {#if w.batch._contractor}<span class="wait-who">{w.batch._contractor.name}</span>{/if}
                  {w.detail}
                </span>
              </span>
              <span class="wait-flag" data-kind={w.kind}>{w.label}</span>
              <span class="wait-amt">{money(w.amount)}</span>
              <span class="wait-act">
                {#if w.kind === 'ready'}
                  <button class="row-act act-paid" type="button" onclick={(e) => markInvoiced(w.batch.id, e)} disabled={busyBatchId === w.batch.id} title="Mark this batch as invoiced (you've sent the bill to {w.batch._contractor?.name || 'the contractor'})">
                    <Icon name="invoices" size={11} /> Mark invoiced
                  </button>
                {:else}
                  <span class="wait-age">{w.age}d</span>
                {/if}
              </span>
            </div>
          </li>
        {/each}
      </ul>
    </Panel>
  {/if}

  <!-- ───────── Batches — the ledger ─────────
       Open sections, one per contractor when viewing all (each header rule
       carries that model's aggregate net · batches · jobs); a single open
       section when filtered. Rows are hairline-separated — no card chrome. -->
  {#if filtered.length === 0}
    <Panel span={12}>
      {#if enrichedBatches.length === 0}
        <EmptyState
          icon="building"
          title="No batches yet"
          hint="Tap Dazzle list up top when a dispatch comes in — enter each house's amount and mark cash as you go; the math, invoicing, and crew pay all flow automatically."
          actionLabel="New Dazzle list"
          onaction={() => newBatch('dazzle')}
        />
      {:else}
        <EmptyState
          icon="building"
          title="No batches match this filter"
          hint="Try a different status or contractor, or clear the search."
          actionLabel="Show all batches"
          onaction={() => { filter = 'all'; q = ''; }}
        />
      {/if}
    </Panel>
  {:else if grouped}
    {#each grouped as [groupKey, groupBatches] (groupKey)}
      {@const groupConfig = CONTRACTORS[groupKey]}
      {@const agg = contractorSplit.rows.find(r => r.key === groupKey)}
      <Panel span={12}>
        {#snippet header()}
          <div class="sec-head" style="--c: {groupConfig?.color || 'var(--ink-3)'}">
            <span class="sec-eyebrow">
              <span class="sec-dot" aria-hidden="true"></span>
              {groupConfig?.name || groupKey}
            </span>
            <h2 class="sec-title">
              {groupConfig?.type === 'residential' ? 'Residential · % split' : 'Commercial · flat payout'}
              <span class="sec-take">· {Math.round((groupConfig?.myTakePct || 0) * 100)}% to me</span>
            </h2>
          </div>
          {#if agg}
            <div class="sec-figs" aria-label="{groupConfig?.name || groupKey} totals">
              <span class="sec-fig"><em>{money(agg.myNet)}</em> net</span>
              <span class="sec-sep" aria-hidden="true"></span>
              <span class="sec-fig"><em>{agg.batches}</em> batch{agg.batches === 1 ? '' : 'es'}</span>
              <span class="sec-sep" aria-hidden="true"></span>
              <span class="sec-fig"><em>{agg.jobs}</em> job{agg.jobs === 1 ? '' : 's'}</span>
            </div>
          {/if}
        {/snippet}

        {@const groupRuns = lifecycleRuns(groupBatches)}
        {#if groupRuns.length > 1}
          <!-- The section spans more than one lifecycle stage → read as
               status runs: in the field → awaiting payment → settled. -->
          {@render runLedger(groupRuns, false)}
        {:else}
          <ul class="batch-ledger">
            {#each groupBatches as b (b.id)}
              {@render batchRow(b, false)}
            {/each}
          </ul>
        {/if}
      </Panel>
    {/each}
  {:else}
    {@const fc = CONTRACTORS[filter] || null}
    <Panel span={12}>
      {#snippet header()}
        <div class="sec-head" style="--c: {fc?.color || 'var(--ink-3)'}">
          {#if fc}
            <span class="sec-eyebrow">
              <span class="sec-dot" aria-hidden="true"></span>
              {fc.name}
            </span>
            <h2 class="sec-title">
              {fc.type === 'residential' ? 'Residential · % split' : 'Commercial · flat payout'}
              <span class="sec-take">· {Math.round((fc.myTakePct || 0) * 100)}% to me</span>
            </h2>
          {:else}
            <span class="sec-eyebrow">{statusHead.eyebrow}</span>
            <h2 class="sec-title">{statusHead.title}</h2>
          {/if}
        </div>
        <div class="sec-figs" aria-label="Filtered totals">
          <span class="sec-fig"><em>{money(filteredAgg.net)}</em> net</span>
          <span class="sec-sep" aria-hidden="true"></span>
          <span class="sec-fig"><em>{filtered.length}</em> batch{filtered.length === 1 ? '' : 'es'}</span>
          <span class="sec-sep" aria-hidden="true"></span>
          <span class="sec-fig"><em>{filteredAgg.jobs}</em> job{filteredAgg.jobs === 1 ? '' : 's'}</span>
        </div>
      {/snippet}

      {#if statusRuns}
        <!-- One contractor in view → the ledger reads as lifecycle runs:
             in the field → awaiting payment → settled. Quiet label + hairline
             leads each run; the rows themselves stay identical. -->
        {@render runLedger(statusRuns, false)}
      {:else}
        <ul class="batch-ledger">
          {#each filtered as b (b.id)}
            {@render batchRow(b, true)}
          {/each}
        </ul>
      {/if}
    </Panel>
  {/if}

</div>

{#snippet runLedger(runs, showContractor)}
  <!-- Lifecycle runs — the ledger's status grouping. Each run is led by a
       quiet label + count, then the hairline rule stretches across and
       carries the run's net at its far end. Whitespace + one hairline
       divide the stages; no boxes. -->
  {#each runs as run (run.key)}
    <div class="run">
      <div class="run-head">
        <span class="run-label">{run.label}</span>
        <span class="run-n">{run.batches.length}</span>
        <span class="run-rule" aria-hidden="true"></span>
        <span class="run-net"><em>{money(runNet(run.batches))}</em> net</span>
      </div>
      <ul class="batch-ledger">
        {#each run.batches as b (b.id)}
          {@render batchRow(b, showContractor)}
        {/each}
      </ul>
    </div>
  {/each}
{/snippet}

{#snippet batchRow(b, showContractor)}
  {@const meta = STATUS_META[b.status] || STATUS_META.open}
  {@const c    = b._contractor}
  {@const r    = b._roll}
  {@const dayCount = daySpan(r.dateStart, r.dateEnd)}
  {@const isOpen   = b.status === 'open' || b.status === 'in_progress'}
  {@const isInvoiced = b.status === 'invoiced'}
  {@const isPaid   = isSettled(b)}
  <li>
    <div class="b-row"
      role="button"
      tabindex="0"
      onclick={() => openContractorBatch(b.id)}
      onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openContractorBatch(b.id); } }}
      aria-label="Open batch {b.label}"
    >
      <span class="c-date">
        {fmtDateRange(r.dateStart, r.dateEnd)}
        {#if dayCount > 1}<span class="c-days">{dayCount}d</span>{/if}
      </span>

      <span class="c-id">
        <span class="c-label">
          {#if showContractor && c}
            <span class="c-contractor" style="--c: {c.color}">
              <span class="c-dot" aria-hidden="true"></span>{c.name}
            </span>
          {/if}
          {b.label || 'Untitled batch'}
        </span>
        <span class="c-sub">
          {#if isInvoiced}
            {@const age = ageDaysFromStamp(b.invoicedAt, r.dateEnd || b.date)}
            <span class="c-age" class:c-age-stale={age > STALE_DAYS}>
              invoiced {age === 0 ? 'today' : age + 'd ago'}
            </span>
          {/if}
          {#if r.cashCollected > 0}
            <span
              class="c-cash"
              title="Cash collected on this batch's completed jobs, bucketed to whoever actually took the money — the same rule that nets it off their payout."
            >{money(r.cashCollected)} cash held</span>
          {/if}
          {#if r.recon.hasGap}
            <span
              class="c-flag"
              title="{r.recon.payGaps.length} sub-job{r.recon.payGaps.length === 1 ? '' : 's'} settle differently on payday than this batch's contractor model says{r.recon.unattributedCash > 0 ? `, and ${money(r.recon.unattributedCash)} of collected cash has no holder recorded` : ''}. Open the batch to reconcile."
            >
              <span class="c-flag-dot" aria-hidden="true"></span>reconcile
            </span>
          {/if}
          {#if r.byCleaner.length > 0}
            {#each r.byCleaner as crew (crew.key)}
              {@const who = displayCleaner(crew.label)}
              {@const detail = (crew.worked ? `${crew.jobs} job${crew.jobs === 1 ? '' : 's'} · ${money(crew.pay)} pay` : 'no jobs on this batch')
                + (crew.cash > 0 ? ` · holding ${money(crew.cash)} cash` : '')
                + (crew.cashForOthers > 0 ? ` (${money(crew.cashForOthers)} of it collected on someone else's house)` : '')}
              {#if crew.key === 'unassigned'}
                <span class="c-crew c-crew-flat" title="Sub-jobs with nobody assigned — {detail}">
                  <span class="c-crew-dot" style="background: var(--ink-4)" aria-hidden="true"></span>
                  Unassigned
                </span>
              {:else}
                <button
                  type="button"
                  class="c-crew"
                  onclick={(ev) => { ev.stopPropagation(); openCleaner(crew.key); }}
                  title="Open {who}'s pay drill — {detail}"
                >
                  <span class="c-crew-dot" style="background: {colorFor(crew.label)}" aria-hidden="true"></span>
                  {who}
                  {#if crew.netToOwner > 0}
                    <em class="owes" title="{who} is holding more cash than they've earned here — owes you this much back">+{money(crew.netToOwner)}</em>
                  {:else if crew.netToOwner < 0}
                    <em class="owed" title="You owe {who} this much once the cash they're holding is applied">−{money(Math.abs(crew.netToOwner))}</em>
                  {/if}
                </button>
              {/if}
            {/each}
          {:else}
            <span class="c-none">no houses added yet</span>
          {/if}
        </span>
      </span>

      <span class="c-jobs" aria-label="{r.doneCount} of {r.jobCount} houses done">
        {#if r.jobCount > 0}
          <span class="c-jobs-num">{r.doneCount}<span class="of">/{r.jobCount}</span></span>
        {:else}
          <span class="c-jobs-none">—</span>
        {/if}
      </span>

      <span class="c-amt">
        <span class="c-net">{money(r.myNet)}</span>
        <span class="c-amt-sub">{money(r.myTake)} take · {money(r.grossTotal)} gross</span>
      </span>

      <span class="c-status">
        <StatusPill label={meta.label} tone={meta.tone} />
      </span>

      {#if (isOpen && r.doneCount > 0) || isInvoiced || isPaid}
        <span class="c-act">
          {#if isOpen && r.doneCount > 0}
            <button class="row-act" type="button" onclick={(e) => markInvoiced(b.id, e)} disabled={busyBatchId === b.id} title="Mark this batch as invoiced (you've sent the bill to {c?.name || 'the contractor'})">
              <Icon name="invoices" size={11} /> Mark invoiced
            </button>
          {:else if isInvoiced}
            <button class="row-act act-paid" type="button" onclick={(e) => markPaid(b.id, e)} disabled={busyBatchId === b.id} title="Mark this batch as paid — profit gets realized in the dashboard">
              <Icon name="check" size={11} /> Mark paid
            </button>
          {:else if isPaid}
            <button class="row-act act-quiet" type="button" onclick={(e) => reopenBatch(b.id, e)} disabled={busyBatchId === b.id} title="Reopen this batch (un-mark paid)">
              Reopen
            </button>
          {/if}
        </span>
      {/if}
    </div>
  </li>
{/snippet}

<style>
  /* ───────── Command band contents ─────────
     The band chrome (baseline hairline + cobalt thread) comes from app.css.
     Everything in here sits directly on the canvas. */
  .head-id { display: flex; flex-direction: column; gap: var(--s-2); min-width: 0; }
  .page-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
  }
  .head-actions { display: inline-flex; gap: var(--s-2); flex-shrink: 0; flex-wrap: wrap; }

  /* ───────── Hero ledger line ─────────
     One big figure, hairline-divided companions. Numbers are ink — tone is
     carried by the 6px dots on the labels. */
  .ledger-line {
    display: flex;
    align-items: flex-end;
    gap: var(--s-6);
    min-width: 0;
  }
  .fig {
    display: flex;
    flex-direction: column;
    gap: 7px;
    min-width: 0;
  }
  .fig + .fig {
    border-left: 1px solid var(--line);
    padding-left: var(--s-6);
  }
  .fig-hero { flex: 1 1 auto; }
  .fig-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    line-height: 1;
    white-space: nowrap;
  }
  .fig-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    flex: none;
  }
  .fig-hero-num {
    font-family: var(--font-display);
    font-size: var(--t-4xl);
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 0.95;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum", "ss01", "ss03";
    white-space: nowrap;
  }
  .fig-num {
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
  .fig-frac { color: var(--ink-3); font-size: 0.62em; letter-spacing: -0.01em; }
  .fig-sub {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* ───────── Reconcile rail ─────────
     A sentence on a hairline, not a warning box. One amber dot carries the
     tone; the money it names is ink like every other figure on the page. */
  .recon-rail {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    margin: 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-3);
    min-width: 0;
  }
  .recon-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
    margin-top: 7px;
  }
  .recon-body { min-width: 0; }
  .recon-body strong {
    font-weight: 600;
    color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .recon-body em { font-style: normal; font-weight: 600; color: var(--ink-2); }

  /* ───────── Search + filter row ───────── */
  .command {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s-3);
    min-width: 0;
  }
  .search {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex: 1 1 280px;
    max-width: 440px;
    padding: 9px 12px;
    background: rgba(255,255,255,0.03);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-3);
    transition: border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .search:focus-within { border-color: var(--cwc-cobalt-2); color: var(--ink-1); }
  .search-ic { display: inline-flex; align-items: center; flex: none; }
  .search input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    min-width: 0;
  }
  .filter-row {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .chip {
    appearance: none;
    background: transparent;
    color: var(--ink-2);
    border: 1px solid var(--line);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 6px 11px;
    border-radius: var(--r-md);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .chip:hover { color: var(--ink-0); background: rgba(255,255,255,0.04); border-color: var(--line-2); }
  .chip.active {
    color: var(--cwc-cobalt-2);
    background: var(--accent-fill);
    border-color: var(--accent-edge);
  }
  .chip-n {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .chip.active .chip-n { color: var(--cwc-cobalt-2); opacity: 0.8; }

  /* ───────── Section headers (open sections) ─────────
     Panel's neutral mode draws the hairline rule; we compose the contents:
     quiet dot-led eyebrow + title on the left, aggregate figures right. */
  .sec-head { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .sec-eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    line-height: 1;
  }
  .sec-dot {
    width: 7px; height: 7px;
    border-radius: 50%;
    background: var(--c, var(--ink-3));
    flex: none;
  }
  .sec-title {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    line-height: 1.1;
  }
  .sec-take { color: var(--ink-3); font-weight: 600; font-size: var(--t-sm); }
  .sec-figs {
    display: inline-flex;
    align-items: baseline;
    gap: var(--s-3);
    align-self: flex-end;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .sec-fig em {
    font-style: normal;
    font-weight: 600;
    color: var(--ink-1);
    font-feature-settings: "tnum";
  }
  .sec-sep {
    width: 1px;
    height: 12px;
    background: var(--line-2);
    align-self: center;
  }

  /* ───────── Waiting-on-you rail ─────────
     Same hairline-row vocabulary as the ledger below, one grid step simpler.
     Tone is a 3px rail plus the flag word's ink; the action is the ledger's
     own row button, so the two surfaces share one control. */
  .wait-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .wait-list > li + li { border-top: 1px solid var(--line); }
  .wait-row {
    display: grid;
    grid-template-columns: 3px minmax(0, 1fr) auto minmax(88px, auto) minmax(120px, auto);
    align-items: center;
    gap: var(--s-4);
    padding: 12px var(--s-3);
    margin: 0 calc(-1 * var(--s-3));
    border-radius: var(--r-md);
    min-height: 56px;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  .wait-row:hover { background: rgba(255,255,255,0.025); }
  .wait-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  /* The kind of wait is a dot, not a 3px coloured bar (G3: tone is a dot). */
  .wait-rail { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4); align-self: center; }
  .wait-rail[data-kind="ready"] { background: var(--cwc-cobalt); }
  .wait-rail[data-kind="stale"] { background: var(--amber); }
  .wait-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .wait-name {
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.005em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .wait-detail {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  /* The contractor's name is an atom, so a wrap can only land after it. */
  .wait-who { color: var(--ink-2); font-weight: 600; white-space: nowrap; }
  .wait-who::after { content: ' · '; color: var(--ink-4); font-weight: 500; }
  .wait-flag {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .wait-flag[data-kind="ready"] { color: var(--cwc-cobalt-2); }
  .wait-flag[data-kind="stale"] { color: var(--ink-0); font-weight: 600; }
  .wait-amt {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ink-0);
    text-align: right;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .wait-act { display: inline-flex; justify-content: flex-end; min-width: 0; }
  .wait-age {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--amber);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  /* Age of the invoice, on the ledger row itself. Quiet until it isn't. */
  .c-age { color: var(--ink-3); font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .c-age-stale { color: var(--ink-0); font-weight: 600; }

  /* ───────── The batch ledger — hairline-separated rows ───────── */
  .batch-ledger {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
  }
  .batch-ledger li + li { border-top: 1px solid var(--line); }

  /* Fluid tracks, not a breakpoint. Every fixed column below used to have a
     second, smaller copy inside a 1200px media query — the same layout typed
     twice with different numbers. minmax() interpolates between them, so the
     row tightens continuously instead of snapping at one arbitrary width, and
     one of this page's four breakpoints stops existing. */
  .b-row {
    display: grid;
    grid-template-columns:
      minmax(104px, 128px) minmax(0, 1fr) minmax(52px, 64px)
      minmax(144px, 172px) minmax(92px, 108px) minmax(112px, 128px);
    grid-template-areas: "date id jobs amt status act";
    align-items: center;
    gap: var(--s-4);
    padding: 14px var(--s-3);
    margin: 0 calc(-1 * var(--s-3));
    border-radius: var(--r-md);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  .b-row:hover { background: rgba(255,255,255,0.025); }
  .b-row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .c-date {
    grid-area: date;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .c-days { color: var(--ink-4); margin-left: 6px; font-size: var(--t-xs); }

  .c-id { grid-area: id; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .c-label {
    display: inline-flex;
    align-items: baseline;
    gap: var(--s-3);
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.005em;
    min-width: 0;
    flex-wrap: wrap;
  }
  .c-contractor {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .c-dot {
    width: 7px; height: 7px;
    border-radius: 50%;
    background: var(--c, var(--ink-3));
    flex: none;
  }
  .c-sub {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 10px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    min-width: 0;
  }
  .c-cash {
    color: var(--cwc-gold);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .c-none { color: var(--ink-4); }
  /* Row-level reconcile marker — a dot and a word, same weight as the crew
     chips beside it. It is a pointer, not an alarm. */
  .c-flag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
    cursor: help;
  }
  .c-flag-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
  }
  .c-crew {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0;
    background: none;
    border: none;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-2);
    cursor: pointer;
    white-space: nowrap;
    position: relative;
    transition: color var(--d-fast) var(--ease-out);
  }
  .c-crew:hover { color: var(--ink-0); }
  /* No hover scale. A dot that grows a quarter under the cursor is the same
     toy motion the lifts were; the row's own hover state already says the
     row is live. */
  .c-crew:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 3px; }
  .c-crew-dot {
    width: 7px; height: 7px;
    border-radius: 50%;
    flex: none;
    transition: transform var(--d-fast) var(--ease-out);
  }
  .c-crew em {
    font-style: normal;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .c-crew em.owes { color: var(--ink-0); font-weight: 600; }
  .c-crew em.owed { color: var(--ink-1); }
  /* The unassigned row is a label, not a link — must follow .c-crew's rules
     so its default cursor and muted ink actually win on source order. */
  .c-crew-flat { cursor: default; color: var(--ink-3); }
  .c-crew-flat:hover { color: var(--ink-3); }

  .c-jobs { grid-area: jobs; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .c-jobs-num {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    line-height: 1;
    white-space: nowrap;
  }
  .c-jobs-num .of { color: var(--ink-4); font-weight: 500; }
  .c-jobs-none { color: var(--ink-4); font-size: var(--t-sm); }
  /* (The 44px completion rail under "3/8" is gone — the fraction is the
     reading; the rail drew it again.) */

  .c-amt {
    grid-area: amt;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    min-width: 0;
  }
  .c-net {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ink-0);
    line-height: 1;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .c-amt-sub {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .c-status { grid-area: status; min-width: 0; }

  .c-act {
    grid-area: act;
    display: inline-flex;
    justify-content: flex-end;
    gap: 6px;
    min-width: 0;
  }
  .row-act {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    padding: 6px 11px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    cursor: pointer;
    white-space: nowrap;
    min-height: 28px;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .row-act:hover:not(:disabled) {
    color: var(--ink-0);
    background: rgba(255,255,255,0.05);
    border-color: var(--line-3);
  }
  .row-act:disabled { opacity: 0.5; cursor: default; }
  /* The step that moves money forward reads by weight, not by green: a
     green-lettered, green-ringed button was a status colour on a control. */
  .row-act.act-paid {
    color: var(--ink-0);
    background: var(--bg-2);
    border-color: var(--line-2);
  }
  .row-act.act-paid:hover:not(:disabled) {
    color: var(--ink-0);
    background: var(--bg-3);
    border-color: var(--line-3);
  }
  .row-act.act-quiet { color: var(--ink-3); border-color: var(--line); }
  .row-act.act-quiet:hover:not(:disabled) { color: var(--ink-1); }

  /* ───────── Responsive ─────────
     Bento collapses to one column < 900px (app.css). Here: the hero ledger
     re-flows to a 2-up grid, and the row re-stacks into label/amount,
     date/jobs/status, then a full-width touch-sized action. */
  /* The ledger wraps from 1200 down, not 960: between the two the four
     readings still sat on one line with "Cash held by crew" and "Sub-jobs
     done" cut mid-word (seen at 1100 — no ellipsis, a nowrap label in a
     column that had shrunk under it). */
  @media (max-width: 1200px) {
    .ledger-line { flex-wrap: wrap; row-gap: var(--s-5); }
    .fig-hero { flex-basis: 100%; }
    .fig + .fig { border-left: none; padding-left: 0; }
    .fig { padding-right: var(--s-6); }
  }
  @media (max-width: 900px) {
    .b-row {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas:
        "id   amt"
        "date status"
        "jobs jobs"
        "act  act";
      row-gap: var(--s-2);
      align-items: start;
      padding: var(--s-3);
      margin: 0 calc(-1 * var(--s-3));
    }
    .c-date { align-self: center; }
    .c-status { justify-self: end; align-self: center; }
    .c-amt { align-items: flex-end; }
    .c-jobs { flex-direction: row; align-items: center; gap: var(--s-2); }
    .c-act { justify-content: stretch; }
    .c-act:empty { display: none; }
    .row-act { flex: 1; justify-content: center; min-height: 44px; }
    .c-crew { padding: 4px 0; }
    /* invisible hit-slop so crew links clear the touch floor without
       inflating the sub-line visually */
    .c-crew::after { content: ''; position: absolute; inset: -10px -4px; }

    /* Waiting rows restack the same way the ledger rows do: identity + money
       on the scan line, reason under it, the action full-width beneath. */
    .wait-row {
      grid-template-columns: 6px minmax(0, 1fr) auto;
      row-gap: var(--s-2);
      align-items: start;
      padding: var(--s-3);
      margin: 0 calc(-1 * var(--s-3));
    }
    .wait-rail { grid-column: 1; grid-row: 1; align-self: start; margin-top: 8px; height: 6px; }
    .wait-body { grid-column: 2; grid-row: 1; }
    .wait-amt  { grid-column: 3; grid-row: 1; }
    .wait-flag { grid-column: 2 / -1; grid-row: 2; justify-self: start; }
    .wait-act  { grid-column: 2 / -1; grid-row: 3; justify-content: stretch; }
    .wait-act .row-act { flex: 1; justify-content: center; min-height: 44px; }
  }
  @media (max-width: 720px) {
    /* Top-aligned: the base row is bottom-aligned for the desktop ledger
       line, and in a 2-up grid that dropped a short cell's label below its
       neighbour's. */
    .ledger-line { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-5) var(--s-4); align-items: start; }
    .filter-row {
      display: flex;
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
      overscroll-behavior-x: contain;
      max-width: 100%;
    }
    .filter-row::-webkit-scrollbar { display: none; }
    .chip { flex: none; white-space: nowrap; }
    .fig { padding-right: 0; }
    .fig-hero { grid-column: 1 / -1; }
    .fig-hero-num { font-size: var(--t-3xl); }
    .fig-num { font-size: var(--t-xl); }
    .fig-sub { white-space: normal; }
    .page-title { font-size: var(--t-lg); }
    .head-actions { width: 100%; }
    .sec-figs { align-self: flex-start; }
  }
</style>
