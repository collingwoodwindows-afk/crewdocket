<script module>
  // ═══ SETTLEMENT ROLLUP — the batch numbers, told the way people are paid ══
  //
  // `contractors.rollupBatch()` answers "what does this batch's DEAL MODEL
  // say?" — Dazzle's 60/30/10, Northern's flat-per-sub-job. That is the right
  // question for the invoice. It is the WRONG question for the crew column,
  // because it disagrees with `pay.jobCut()` in two live ways, and jobCut is
  // the number a crew member is actually settled against (computePayStats →
  // the payout modal → the statement all read it):
  //
  //   (a) CREW PAY. rollupBatch's flat branch returns 0 when no flat amount is
  //       stamped on the sub-job; jobCut falls through to total × that
  //       cleaner's live pct. So an un-stamped Northern sub-job read $0 crew
  //       pay on the batch card and a real payout on that person's pay page —
  //       and `myNet` on the card was overstated by exactly that amount. (The
  //       same branch also hands back a legacy `cleanerPayout` that was
  //       stamped at 100%, where jobCut deliberately discards it.)
  //
  //   (b) CASH. rollupBatch buckets a cash job under the ASSIGNED cleaner;
  //       pay.cashCollectedBy() buckets it under `j.cashCollector` and counts
  //       it only once the job is DONE. This crew routinely collects on each
  //       other's houses, so whenever those differ, the card said one person
  //       was holding money that is in fact netted off somebody else's pay.
  //
  // THE DECISION. Neither contractors.js nor pay.js moves — no settled figure
  // changes, and the invoice side (gross / my take) is untouched. What changes
  // is which question the DISPLAY answers: every crew-facing number on the
  // batch card and in this drill is now the payday number, computed here from
  // jobCut + the cashCollector predicate, so a batch card and a pay page can
  // never again quote different money for the same person. `myNet` follows
  // (myTake − the real crew cost), which is the honest profit figure.
  //
  // And because a moved number with no explanation is its own hazard, the
  // divergence is not swallowed: `recon` enumerates every sub-job where the
  // deal model and payday disagree, in dollars, with the reason — the drill
  // renders it as a reconcile block with a one-tap "freeze at the payday
  // amount" fix, and the ledger page carries the count. Nobody reconciles
  // against a number that isn't real, and nobody is surprised by one either.
  //
  // Pure. Safe inside `$derived`. Exported so the Contractors ledger and this
  // drill share ONE implementation instead of two copies that drift.
  // ════════════════════════════════════════════════════════════════════════
  import {
    CONTRACTORS, rollupBatch, contractorCleanerCut,
    contractorForJob, ownerRevenueForJob
  } from './contractors.js';
  import { jobCut, cleanerPayBasis, isJobDone, isJobPaid, isJobCash, normCleaner, pctForCleaner } from './pay.js';

  const r2 = (n) => Math.round(n * 100) / 100;

  /**
   * @param {object[]} jobs Sub-jobs of ONE batch.
   * @returns {object} Every field rollupBatch returns, with `crewPay`, `myNet`,
   *   `cashCollected` and `byCleaner` replaced by their settlement-true
   *   values, plus `model` (the deal-model originals, kept for comparison)
   *   and `recon` (the itemised disagreement).
   */
  export function batchSettlement(jobs) {
    const list = Array.isArray(jobs) ? jobs : [];
    const model = rollupBatch(list);

    // One row per PERSON — which includes someone who collected cash on this
    // batch without being assigned a job on it. rollupBatch could not show
    // them at all; they are exactly the people the cash column was lying about.
    const rows = new Map();
    const rowFor = (key, label) => {
      let r = rows.get(key);
      if (!r) {
        r = {
          key, label: label || 'Unassigned',
          jobs: 0, gross: 0, pay: 0, cash: 0, cashForOthers: 0, worked: false
        };
        rows.set(key, r);
      } else if (label && r.label === 'Unassigned') {
        r.label = label;
      }
      return r;
    };

    let crewPay = 0, cashHeld = 0, unattributedCash = 0;
    const payGaps = [], crossCollected = [], unattributed = [];

    for (const j of list) {
      const pay = jobCut(j);                      // THE payday number
      crewPay += pay;

      const whoKey = normCleaner(j?.cleaner) || 'unassigned';
      const mine = rowFor(whoKey, j?.cleaner || 'Unassigned');
      mine.worked = true;
      mine.jobs  += 1;
      mine.gross += Number(j?.total) || 0;
      mine.pay   += pay;

      // Where the deal model and payday disagree for THIS sub-job.
      const modelPay = contractorCleanerCut(j);
      if (r2(modelPay) !== r2(pay)) {
        // WHY they differ, read off pay.cleanerPayBasis() rather than guessed
        // at here — that is the canonical account of which branch of jobCut()
        // a job takes, and the corrupt-snapshot case has to win the test: a
        // legacy row stamped at 100% ALSO has no flat, and calling it
        // "no flat stamped" would send Sam to fix the wrong thing.
        const c = contractorForJob(j);
        const basis = cleanerPayBasis(j);
        payGaps.push({
          job: j,
          id: j?.id ?? null,
          date: j?.date || '',
          who: j?.cleaner || '',
          label: j?.contractorAddress || j?.clientName || '—',
          total: Number(j?.total) || 0,
          batchPay:  r2(modelPay),
          settlePay: r2(pay),
          delta:     r2(pay - modelPay),
          reason: basis.reason === 'bad-snapshot'
            ? 'stale-snapshot'
            : (c?.crewModel === 'flat' && j?.cleanerPayoutOverride == null)
              ? 'no-flat-stamped'
              : 'model-mismatch'
        });
      }

      // Cash follows the COLLECTOR, and only once the job is done — the exact
      // predicate pay.cashCollectedBy() nets against that person's payout.
      if (isJobCash(j) && isJobDone(j)) {
        const amt = Number(j?.total) || 0;
        cashHeld += amt;
        const ck = normCleaner(j?.cashCollector);
        if (!ck) {
          // Done, cash, nobody recorded holding it — so it offsets NOBODY's
          // pay. Real money with no owner; it has to be visible.
          unattributedCash += amt;
          unattributed.push({
            job: j, id: j?.id ?? null, date: j?.date || '',
            label: j?.contractorAddress || j?.clientName || '—',
            who: j?.cleaner || '', amount: amt
          });
        } else {
          const holder = rowFor(ck, j.cashCollector);
          holder.cash += amt;
          if (ck !== whoKey) {
            holder.cashForOthers += amt;
            crossCollected.push({
              job: j, id: j?.id ?? null, date: j?.date || '',
              label: j?.contractorAddress || j?.clientName || '—',
              collector: j.cashCollector,
              worker: j?.cleaner || 'Unassigned',
              amount: amt
            });
          }
        }
      }
    }

    const byCleaner = Array.from(rows.values())
      .map(r => ({
        ...r,
        gross: r2(r.gross),
        pay:   r2(r.pay),
        cash:  r2(r.cash),
        cashForOthers: r2(r.cashForOthers),
        // Positive = they're holding more cash than they've earned (owes Sam).
        // Negative = Sam owes them. Same sign convention as rollupBatch.
        netToOwner: r2(r.cash - r.pay)
      }))
      .sort((a, b) => (b.pay - a.pay) || (b.cash - a.cash) || a.label.localeCompare(b.label));

    crewPay  = r2(crewPay);
    cashHeld = r2(cashHeld);

    return {
      ...model,
      crewPay,
      myNet: r2(model.myTake - crewPay),
      cashCollected: cashHeld,
      byCleaner,
      model: {
        crewPay:       model.crewPay,
        myNet:         model.myNet,
        cashCollected: model.cashCollected,
        byCleaner:     model.byCleaner
      },
      recon: {
        payGaps, crossCollected, unattributed,
        payDelta:  r2(crewPay - model.crewPay),
        cashDelta: r2(cashHeld - model.cashCollected),
        unattributedCash: r2(unattributedCash),
        needsAttention: payGaps.length + unattributed.length,
        hasGap: payGaps.length > 0 || unattributed.length > 0
      }
    };
  }
</script>

<script>
  // ─── Contractor batch drill ─────────────────────────────────────────────
  // The detail surface for one Dazzle list / Northern project. Shows:
  //   • Hero: contractor name + batch label + status + my net so far
  //   • Math strip: gross / my-take / crew-pay / my-net (mirrors page rollup)
  //   • Reconcile block whenever the deal model and payday disagree
  //   • Sub-jobs table: address, scheduled, cleaner, gross, my cut, crew cut
  //   • Crew ledger: pay, cash actually held, net — per person, payday-true
  //   • Inline add form — quickly punch in houses straight from Dazzle's list
  //   • Lifecycle actions: invoice contractor, mark paid, close batch
  //
  // Sub-jobs are real jobs in the jobs collection — opening one jumps into
  // the standard JobDrill so the regular schedule/done/cash flow applies.
  //
  // EVERY CREW NUMBER HERE IS THE PAYDAY NUMBER. See batchSettlement() in the
  // module block above for why, and for what it does with the difference.
  // ────────────────────────────────────────────────────────────────────────

  import {
    store, updateContractorBatch, deleteContractorBatch,
    addContractorSubJob, unlinkJobFromBatch, updateJob
  } from './store.svelte.js';
  import { money, todayISO, relativeDay, fmtTime, displayCleaner, colorFor } from './format.js';
  import { workerNoun } from './trades.js';

  // ── Trade vocabulary ──────────────────────────────────────────────────
  // "Cleaner" is this trade's word, not every trade's. workerNoun() resolves
  // it from settings.trade; with nothing set it returns the literal that was
  // here before, so this business reads exactly as it did.
  const Worker = $derived(workerNoun({ cap: true }));
  import { openJob, openCleaner } from './drills.svelte.js';
  // WHITE-LABEL. The invoice header printed the business name and tagline as
  // literal strings — the one document on this drill a second tenant would see
  // with our name on it. Resolved through business.js now; letterhead().name /
  // .tag return exactly the strings that were hard-coded, so the rendered
  // invoice is byte-identical for the current business.
  import { letterhead } from './business.js';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import DrillShell from './DrillShell.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import CashBadge from './CashBadge.svelte';

  let { contractorBatchId = $bindable(null) } = $props();

  const open  = $derived(contractorBatchId != null);
  const batch = $derived((store.contractorBatches || []).find(b => b.id === contractorBatchId) || null);
  const c     = $derived(batch ? (CONTRACTORS[batch.contractorId] || null) : null);

  // All sub-jobs in this batch — sorted by date so the table reads top-to-bottom.
  // What the crew on THIS batch earn, from the same rate table payday reads.
  // (The template used to print the literal words "30% crew (25% Shiro)".)
  const crewSplit = $derived.by(() => {
    if (c?.crewModel === 'flat') return 'flat crew payout';
    const names = [...new Set(subJobs.map(j => normCleaner(j.cleaner)).filter(Boolean))];
    if (!names.length) return 'crew on their usual cut';
    const pcts = [...new Set(names.map(n => Math.round((pctForCleaner(n) || 0) * 100)))];
    if (pcts.length === 1) return pcts[0] + '% to crew';
    return names.map(n => Math.round((pctForCleaner(n) || 0) * 100) + '% ' + displayCleaner(n)).join(' · ');
  });
  const subJobs = $derived.by(() => {
    if (!batch) return [];
    return (store.jobs || [])
      .filter(j => j.contractorBatchId === batch.id)
      .slice()
      .sort((a, b) => {
        const dCmp = String(a.date || '').localeCompare(String(b.date || ''));
        if (dCmp !== 0) return dCmp;
        return String(a.time || '').localeCompare(String(b.time || ''));
      });
  });

  // Settlement-true rollup. `roll.crewPay` / `roll.myNet` / `roll.cashCollected`
  // / `roll.byCleaner` are payday figures; `roll.model.*` keeps the deal-model
  // originals so the reconcile block can show both sides of any disagreement.
  const roll = $derived(batchSettlement(subJobs));
  const recon = $derived(roll.recon);

  // ─── Lifecycle status meta ──────────────────────────────────────────────
  const STATUS_META = {
    open:        { label: 'Open',         tone: 'amber',  next: 'in_progress', nextLabel: 'Start work' },
    in_progress: { label: 'In progress',  tone: 'indigo', next: 'invoiced',    nextLabel: 'Send invoice' },
    invoiced:    { label: 'Invoiced',     tone: 'teal',   next: 'paid',        nextLabel: 'Mark paid' },
    paid:        { label: 'Paid',         tone: 'green',  next: 'closed',      nextLabel: 'Close batch' },
    closed:      { label: 'Closed',       tone: 'neutral', next: null,         nextLabel: null }
  };

  let tab = $state('houses');
  let busy = $state(false);

  // ─── Inline edit (label / notes / date) ──────────────────────────────────
  let editingMeta = $state(false);
  let labelDraft  = $state('');
  let notesDraft  = $state('');
  let dateDraft   = $state('');
  function startEdit() {
    if (!batch) return;
    labelDraft = batch.label || '';
    notesDraft = batch.notes || '';
    dateDraft  = batch.date || todayISO();
    editingMeta = true;
  }
  async function saveMeta() {
    if (!batch) return;
    busy = true;
    try {
      await updateContractorBatch(batch.id, { label: labelDraft, notes: notesDraft, date: dateDraft });
      toast.success('Saved');
      editingMeta = false;
    } catch (e) { toast.error(actionFailed('save the batch details', e)); }
    finally { busy = false; }
  }

  // ─── Add sub-job (inline form) ──────────────────────────────────────────
  // For Dazzle: address + total (gross from list) + cleaner + date + time.
  // For Northern: same fields + a flat cleaner payout override (since
  // Northern's crew pay is a flat $ per job, not a % of total).
  let addOpen     = $state(false);
  let addAddress  = $state('');
  let addTotal    = $state(0);
  let addCleaner  = $state('');
  let addDate     = $state(todayISO());
  let addTime     = $state('09:00');
  let addCrewFlat = $state(0);     // only used for Northern
  let addBusy     = $state(false);

  // Known crew picker. Excludes Sam/Ian; contractor work is for the cleaning
  // crew. Title-cased and de-duplicated.
  const crewOptions = $derived.by(() => {
    const byKey = new Map();
    for (const j of store.jobs || []) {
      const raw = String(j?.cleaner || '').trim();
      if (!raw) continue;
      const k = raw.toLowerCase();
      if (k === 'sam' || k === 'ian' || k === 'me' || k === 'me (owner)' || k === 'owner') continue;
      if (!byKey.has(k)) {
        byKey.set(k, raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase());
      }
    }
    for (const k of ['Duk', 'Kevin', 'Chris', 'Shiro']) {
      if (!byKey.has(k.toLowerCase())) byKey.set(k.toLowerCase(), k);
    }
    return Array.from(byKey.values()).sort();
  });

  function openAdd() {
    addOpen = true;
    addAddress = '';
    addTotal = 0;
    addCleaner = '';
    addDate = batch?.date || todayISO();
    addTime = '09:00';
    addCrewFlat = 0;
  }
  async function submitAdd() {
    if (addBusy) return;
    if (!addAddress) { toast.error('Address required'); return; }
    if (!batch) return;
    const grossNum = Number(addTotal) || 0;
    if (grossNum <= 0) { toast.error('Enter the gross payout for this house'); return; }
    // Flat-payout contractors (Northern) stamp `cleanerPayoutOverride` on the
    // sub-job, and that field sits at the TOP of jobCut()'s precedence chain —
    // a 0 there means the assigned crew member earns nothing on this job,
    // permanently, with no percentage to fall back on. Catch it at entry
    // rather than at payday.
    if (c?.crewModel === 'flat' && addCleaner && (Number(addCrewFlat) || 0) <= 0) {
      toast.error(`Set the crew flat payout — ${addCleaner} would earn $0 on this job`);
      return;
    }
    addBusy = true;
    try {
      const payload = {
        date:    addDate || todayISO(),
        time:    addTime || '09:00',
        cleaner: addCleaner || '',
        total:   grossNum,
        address: addAddress,
        service: c?.name + ' — ' + (c?.type === 'residential' ? 'residential' : 'commercial')
      };
      if (c?.crewModel === 'flat') {
        payload.cleanerPayoutOverride = Number(addCrewFlat) || 0;
      }
      await addContractorSubJob(batch.id, payload);
      toast.success('Added · ' + addAddress);
      // Re-open the form pre-cleared for the next house (Sam usually adds
      // many at once when a Dazzle list arrives).
      openAdd();
    } catch (e) { toast.error(actionFailed('add ' + (addAddress || 'that house'), e)); }
    finally { addBusy = false; }
  }

  // ─── Lifecycle transitions ──────────────────────────────────────────────
  // Settled = paid or closed ('closed' is just an archived paid batch). Same
  // definition the Contractors ledger uses for its Settled run + realized net.
  const isSettledBatch = $derived(batch?.status === 'paid' || batch?.status === 'closed');

  // Jump straight to a named status. The Invoice tab needs this: its button
  // used to call advanceStatus(), which walks ONE step along the lifecycle —
  // so on an `open` batch a button reading "Mark as invoiced" actually moved
  // it to In progress, and on a `closed` batch it hit `next === null` and did
  // nothing at all, silently, with no toast.
  async function setBatchStatus(next) {
    if (!batch || !next || batch.status === next) return;
    busy = true;
    try {
      const patch = { status: next };
      if (next === 'invoiced' && !batch.invoicedAt) patch.invoicedAt = new Date().toISOString();
      if (next === 'paid'     && !batch.paidAt)     patch.paidAt     = new Date().toISOString();
      await updateContractorBatch(batch.id, patch);
      toast.success(next === 'paid'
        ? 'Marked paid · profit realized'
        : 'Moved to ' + (STATUS_META[next]?.label || next));
    } catch (e) {
      toast.error(actionFailed(
        next === 'paid'
          ? 'mark the batch paid'
          : 'move the batch to ' + (STATUS_META[next]?.label || next).toLowerCase(),
        e));
    }
    finally { busy = false; }
  }

  async function advanceStatus() {
    const meta = STATUS_META[batch?.status] || STATUS_META.open;
    if (!meta.next) return;
    await setBatchStatus(meta.next);
  }

  let confirmDelete = $state(false);
  async function doDelete() {
    if (!batch) return;
    busy = true;
    try {
      await deleteContractorBatch(batch.id);
      toast.success('Batch deleted · jobs kept');
      contractorBatchId = null;
    } catch (e) { toast.error(actionFailed('delete this batch', e)); }
    finally { busy = false; confirmDelete = false; }
  }

  // Remove a single sub-job from the batch (unlinks it; doesn't delete the job).
  async function unlinkSubJob(jobId) {
    busy = true;
    // Captured BEFORE the write: unlinkJobFromBatch clears all three fields,
    // so without this the only way back was retyping the house by hand.
    const prev = store.jobs.find(j => j.id === jobId) || null;
    const restore = {
      contractorBatchId: batch?.id ?? null,
      contractorId: prev?.contractorId ?? null,
      contractorAddress: prev?.contractorAddress || ''
    };
    try {
      await unlinkJobFromBatch(jobId);
      toast.undo('Removed from batch', () => updateJob(jobId, restore),
        { undoVerb: 'put the job back in the batch' });
    } catch (e) { toast.error(actionFailed('remove that job from the batch', e)); }
    finally { busy = false; }
  }

  // ─── Reconcile: freeze a sub-job's crew pay at the payday amount ─────────
  // The input is PRE-FILLED with what that person is already being settled for
  // (`jobCut`), so the default action moves NOT ONE CENT — it only writes the
  // flat down so the batch model stops disagreeing with payday. Typing a
  // different number is a deliberate re-price, and the row says out loud what
  // it will do, because `cleanerPayoutOverride` sits at the top of jobCut()'s
  // precedence chain: whatever lands here IS that person's pay for this job.
  let flatDrafts = $state({});
  let flatBusyId = $state(null);
  function flatDraftFor(g) {
    const v = flatDrafts[g.id];
    return v === undefined ? g.settlePay : v;
  }
  async function stampFlat(g) {
    if (flatBusyId != null) return;
    const n = Number(flatDraftFor(g));
    if (!Number.isFinite(n) || n < 0) { toast.error('Enter a payout amount'); return; }
    flatBusyId = g.id;
    try {
      await updateJob(g.id, { cleanerPayoutOverride: n });
      toast.success(
        n === g.settlePay
          ? 'Frozen at ' + money(n) + ' · nothing moved'
          : (displayCleaner(g.who) || 'Crew') + ' now earns ' + money(n) + ' on this job'
      );
      delete flatDrafts[g.id];
    } catch (e) { toast.error(actionFailed('save that payout', e)); }
    finally { flatBusyId = null; }
  }

  const BIZ = $derived(letterhead());

  // ─── Crew ledger totals ─────────────────────────────────────────────────
  // The per-person rows never summed. "What does this batch owe the crew in
  // total, and how much of it is already in their pockets as cash?" is the
  // question a settlement run actually asks, and it was left to mental
  // arithmetic down a column of five people.
  const crewTotals = $derived.by(() => {
    const t = { jobs: 0, pay: 0, cash: 0 };
    for (const p of roll.byCleaner) { t.jobs += p.worked ? p.jobs : 0; t.pay += p.pay; t.cash += p.cash; }
    const r2n = (n) => Math.round(n * 100) / 100;
    return { jobs: t.jobs, pay: r2n(t.pay), cash: r2n(t.cash), net: r2n(t.cash - t.pay) };
  });

  // ─── Copy the invoice ───────────────────────────────────────────────────
  // The Invoice tab rendered a complete document and gave it no way out of the
  // app: the only route to the contractor was retyping a twenty-line table into
  // an email. This stages it as plain text on the clipboard. It sends nothing —
  // a human pastes it and presses send.
  let copiedKey = $state(null);
  let copyTimer = null;
  async function copy(text, key, label) {
    const v = String(text || '').trim();
    if (!v) return;
    try {
      await navigator.clipboard.writeText(v);
      copiedKey = key;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copiedKey = null; }, 1600);
      toast.success(label + ' copied');
    } catch (e) { toast.error(actionFailed('copy ' + String(label || 'that').toLowerCase(), e)); }
  }
  function invoiceText() {
    if (!batch) return '';
    const pct = Math.round((c?.myTakePct ?? 1) * 100);
    const lines = [
      BIZ.name + (BIZ.tag ? ' — ' + BIZ.tag : ''),
      'Invoice · ' + (batch.label || 'Untitled batch'),
      'Billed to: ' + (c?.name || batch.contractorId),
      ...(c?.paymentTerms ? ['Terms: ' + c.paymentTerms] : []),
      '',
      ...subJobs.map(j =>
        [j.date, j.contractorAddress || j.clientName || '—', money(j.total) + ' gross', money(ownerRevenueForJob(j)) + ' @ ' + pct + '%']
          .join('  ·  ')),
      '',
      subJobs.length + ' job' + (subJobs.length === 1 ? '' : 's') + '  ·  ' + money(roll.grossTotal) + ' gross',
      'TOTAL DUE: ' + money(roll.myTake)
    ];
    return lines.join('\n');
  }

  function close() { contractorBatchId = null; }
</script>

<Modal bind:open={() => open, (v) => { if (!v) close(); }} title="" size="xl" onclose={close}>
  {#snippet children()}
    {#if batch}
      <DrillShell
        accent={batch.status === 'paid' ? 'green' : batch.status === 'invoiced' ? 'teal' : 'indigo'}
        eyebrow={`${c?.name || batch.contractorId} · ${batch.contractorId === 'dazzle' ? 'residential list' : 'commercial project'} · ${relativeDay(batch.date)}`}
        title={batch.label || 'Untitled batch'}
        amount={money(roll.myNet)}
        amountSub={`my net · ${money(roll.myTake)} take − ${money(roll.crewPay)} crew pay`}
        bind:active={tab}
        tabs={[
          { key: 'houses',  label: batch.contractorId === 'dazzle' ? 'Houses' : 'Sub-jobs', count: roll.jobCount },
          { key: 'invoice', label: 'Invoice' },
          { key: 'notes',   label: 'Batch' }
        ]}
        menuItems={[
          { key: 'copy-inv', label: 'Copy invoice', icon: 'copy', onclick: () => copy(invoiceText(), 'inv', 'Invoice'), disabled: subJobs.length === 0 },
          { key: 'edit',     label: 'Edit batch info', icon: 'edit', onclick: startEdit },
          { key: 'delete',   label: 'Delete batch', icon: 'trash', danger: true, onclick: () => { tab = 'notes'; confirmDelete = true; } }
        ]}
      >
        {#snippet statusRow()}
          {@const meta = STATUS_META[batch.status] || STATUS_META.open}
          <!-- One dot, on the stage. The split and the progress are facts in
               words; the date rides the eyebrow with the contractor's name. -->
          <span class="pill" data-tone={meta.tone}>{meta.label}</span>
          {#if c}
            <span class="pill p-contract">{Math.round((c.myTakePct) * 100)}% to me · {crewSplit}</span>
          {/if}
          <span class="pill p-prog">{roll.doneCount}/{roll.jobCount} done</span>
        {/snippet}

        {#snippet primary()}
          {@const meta = STATUS_META[batch.status] || STATUS_META.open}
          {#if meta.next}
            <Button variant="primary" size="md" loading={busy} onclick={advanceStatus}>
              {#snippet icon()}<Icon name="check" size={14} />{/snippet}
              {#snippet children()}{meta.nextLabel}{/snippet}
            </Button>
          {/if}
          <Button variant="secondary" size="md" onclick={openAdd}>
            {#snippet icon()}<Icon name="plus" size={14} />{/snippet}
            {#snippet children()}Add {batch.contractorId === 'dazzle' ? 'house' : 'sub-job'}{/snippet}
          </Button>
          <Button variant="ghost" size="md" onclick={startEdit}>
            {#snippet children()}Edit batch{/snippet}
          </Button>
        {/snippet}

        {#snippet children()}
          <!-- ─── Math strip (always visible above tabs) ──────────────── -->
          <section class="math-strip">
            <div class="m-cell">
              <span class="m-label">Gross</span>
              <span class="m-val mono num">{money(roll.grossTotal)}</span>
              <span class="m-sub">from the list</span>
            </div>
            <div class="m-cell">
              <span class="m-label">My take</span>
              <span class="m-val mono num teal">{money(roll.myTake)}</span>
              <span class="m-sub">{Math.round((c?.myTakePct ?? 1) * 100)}% to me</span>
            </div>
            <div class="m-cell">
              <span class="m-label">Crew pay</span>
              <span class="m-val mono num violet">− {money(roll.crewPay)}</span>
              <span class="m-sub">what payday pays out</span>
            </div>
            <div class="m-cell m-net">
              <span class="m-label">My net</span>
              <span class="m-val mono num green">{money(roll.myNet)}</span>
              <span class="m-sub">{roll.completion}% complete</span>
            </div>
          </section>

          <!-- ─── Reconcile — payday vs this batch's deal model ──────────
               Shown only when they disagree. Every crew figure on this drill
               is the PAYDAY number (jobCut / cashCollector); this names each
               sub-job where the batch's own model would have said something
               else, in dollars, so nobody reconciles against a figure that
               isn't real. The fix pre-fills at the payday amount — the
               default press moves no money, it just writes the flat down. -->
          {#if recon.hasGap}
            <section class="block recon">
              <header class="block-head">
                <h4><span class="recon-dot" aria-hidden="true"></span>Reconcile · payday vs this batch's model</h4>
                <span class="dim">the crew figures above are payday's</span>
              </header>

              <p class="recon-lede">
                {#if recon.payGaps.length > 0}
                  {recon.payGaps.length} sub-job{recon.payGaps.length === 1 ? '' : 's'}
                  settle{recon.payGaps.length === 1 ? 's' : ''}
                  {money(Math.abs(recon.payDelta))}
                  {recon.payDelta >= 0 ? 'higher' : 'lower'} on payday than this batch's
                  {c?.crewModel === 'flat' ? 'flat-payout' : 'percentage'} model says.
                  Payday is what the crew member is actually paid, so that is the number shown.
                {/if}
                {#if recon.unattributedCash > 0}
                  {money(recon.unattributedCash)} of collected cash has nobody recorded as holding it —
                  it is offsetting no one's pay.
                {/if}
              </p>

              <ul class="recon-list">
                {#each recon.payGaps as g (g.id ?? g.date + g.label)}
                  <li class="recon-row">
                    <div class="rr-what">
                      <span class="rr-addr">{g.label}</span>
                      <span class="rr-meta">
                        {g.date}{#if g.who}{' · '}{displayCleaner(g.who)}{/if}
                        · {g.reason === 'no-flat-stamped'
                            ? 'no flat payout stamped, so payday falls back to the percentage'
                            : g.reason === 'stale-snapshot'
                              ? 'the stored payout was stamped at 100% by the old app, so payday ignores it and recomputes'
                              : 'the batch model and payday read different fields on this job'}
                      </span>
                    </div>
                    <div class="rr-nums">
                      <span class="rr-num"><em>batch model</em>{money(g.batchPay)}</span>
                      <span class="rr-num rr-truth"><em>payday</em>{money(g.settlePay)}</span>
                    </div>
                    <div class="rr-fix">
                      <label class="rr-inp">
                        <span class="rr-inp-pre">$</span>
                        <input
                          type="number" min="0" step="1" inputmode="decimal"
                          aria-label="Flat payout for {g.label}"
                          value={flatDraftFor(g)}
                          oninput={(e) => flatDrafts[g.id] = e.currentTarget.value}
                        />
                      </label>
                      <Button
                        variant="secondary" size="sm"
                        loading={flatBusyId === g.id}
                        onclick={() => stampFlat(g)}
                      >
                        {#snippet children()}
                          {Number(flatDraftFor(g)) === g.settlePay ? 'Freeze here' : 'Set payout'}
                        {/snippet}
                      </Button>
                    </div>
                  </li>
                {/each}

                {#each recon.unattributed as u (u.id ?? u.date + u.label)}
                  <li class="recon-row">
                    <div class="rr-what">
                      <span class="rr-addr">{u.label}</span>
                      <span class="rr-meta">
                        {u.date} · marked cash and done, but no collector recorded{#if u.who}{' · '}worked by {displayCleaner(u.who)}{/if}
                      </span>
                    </div>
                    <div class="rr-nums">
                      <span class="rr-num rr-truth"><em>cash out</em>{money(u.amount)}</span>
                    </div>
                    <div class="rr-fix">
                      <Button variant="ghost" size="sm" onclick={() => { close(); openJob(u.id); }}>
                        {#snippet children()}Open job{/snippet}
                      </Button>
                    </div>
                  </li>
                {/each}
              </ul>
            </section>
          {/if}

          {#if editingMeta}
            <!-- Inline meta editor — collapses into the recap when not editing. -->
            <section class="block">
              <header class="block-head">
                <h4>Edit batch info</h4>
              </header>
              <div class="meta-form">
                <label class="mf-field">
                  <span>Label</span>
                  <input type="text" bind:value={labelDraft} placeholder="e.g. May 28 list" />
                </label>
                <label class="mf-field">
                  <span>Date</span>
                  <input type="date" bind:value={dateDraft} />
                </label>
                <label class="mf-field mf-notes">
                  <span>Notes</span>
                  <textarea rows="2" bind:value={notesDraft} placeholder="anything to remember about this list"></textarea>
                </label>
                <div class="mf-actions">
                  <Button variant="primary" size="sm" loading={busy} onclick={saveMeta}>
                    {#snippet children()}Save{/snippet}
                  </Button>
                  <Button variant="ghost" size="sm" onclick={() => editingMeta = false}>
                    {#snippet children()}Cancel{/snippet}
                  </Button>
                </div>
              </div>
            </section>
          {/if}

          {#if tab === 'houses'}
            {#if addOpen}
              <section class="block compact add-form-block">
                <header class="block-head">
                  <h4>Add {batch.contractorId === 'dazzle' ? 'a house from the list' : 'a sub-job'}</h4>
                  <span class="dim">Tip · stays open so you can punch in the whole list quickly</span>
                </header>
                <div class="add-form">
                  <label class="af-field af-addr">
                    <span>Address / job name</span>
                    <input type="text" bind:value={addAddress} placeholder="123 Maple St" />
                  </label>
                  <label class="af-field">
                    <span>{batch.contractorId === 'dazzle' ? 'Gross (Dazzle\'s payout)' : 'Northern payout to me'}</span>
                    <input type="number" inputmode="decimal" min="0" step="1" bind:value={addTotal} placeholder="0" />
                  </label>
                  {#if c?.crewModel === 'flat'}
                    <label class="af-field">
                      <span>Crew flat payout</span>
                      <input type="number" inputmode="decimal" min="0" step="1" bind:value={addCrewFlat} placeholder="0" />
                    </label>
                  {/if}
                  <label class="af-field">
                    <span>Date</span>
                    <input type="date" bind:value={addDate} />
                  </label>
                  <label class="af-field">
                    <span>Time</span>
                    <input type="time" bind:value={addTime} />
                  </label>
                  <div class="af-cleaner">
                    <span class="af-label">{Worker}</span>
                    <div class="af-chips">
                      <button type="button" class="chip" class:active={addCleaner === ''} onclick={() => addCleaner = ''}>— unassigned</button>
                      {#each crewOptions as cn (cn)}
                        <button type="button" class="chip" class:active={addCleaner === cn} onclick={() => addCleaner = cn}>{cn}</button>
                      {/each}
                    </div>
                  </div>
                  <div class="af-actions">
                    <Button variant="primary" size="sm" loading={addBusy} onclick={submitAdd}>
                      {#snippet icon()}<Icon name="check" size={12} />{/snippet}
                      {#snippet children()}Add &amp; another{/snippet}
                    </Button>
                    <Button variant="ghost" size="sm" onclick={() => addOpen = false}>
                      {#snippet children()}Done{/snippet}
                    </Button>
                  </div>
                </div>
              </section>
            {/if}

            <section class="block">
              <header class="block-head">
                <h4>
                  {batch.contractorId === 'dazzle' ? 'Houses' : 'Sub-jobs'} · {roll.jobCount}
                </h4>
                {#if !addOpen}
                  <Button variant="ghost" size="sm" onclick={openAdd}>
                    {#snippet icon()}<Icon name="plus" size={12} />{/snippet}
                    {#snippet children()}Add{/snippet}
                  </Button>
                {/if}
              </header>

              {#if subJobs.length === 0}
                <p class="empty">
                  No {batch.contractorId === 'dazzle' ? 'houses' : 'sub-jobs'} yet. Tap
                  <strong>Add</strong> and punch them in from the {c?.name || 'contractor'}'s list.
                </p>
              {:else}
                <ul class="sub-list">
                  <li class="sub-row sub-head-row">
                    <span>Date</span>
                    <span>Address / job</span>
                    <span>{Worker}</span>
                    <span class="ar-right">Gross</span>
                    <span class="ar-right">My take</span>
                    <span class="ar-right">Crew cut</span>
                    <span class="ar-right">Status</span>
                    <span></span>
                  </li>
                  <!-- The crew column is jobCut — what this person is settled
                       against — not the batch model's answer. Where the two
                       differ the cell carries a quiet marker and the reconcile
                       block above names the job. -->
                  {#each subJobs as j (j.id)}
                    {@const myTake  = ownerRevenueForJob(j)}
                    {@const crewCut  = jobCut(j)}
                    {@const modelCut = contractorCleanerCut(j)}
                    {@const cutGap   = Math.round(crewCut * 100) !== Math.round(modelCut * 100)}
                    {@const done    = isJobDone(j)}
                    {@const paid    = isJobPaid(j)}
                    <li class="sub-row" data-status={done ? (paid ? 'paid' : 'done') : (j.status === 'confirmed' ? 'conf' : 'sched')}>
                      <span class="sub-date mono">
                        {relativeDay(j.date)}
                        {#if j.time}<span class="sub-time">{fmtTime(j.time)}</span>{/if}
                      </span>
                      <span class="sub-addr">
                        {j.contractorAddress || j.clientName || '—'}
                        {#if isJobCash(j)}<CashBadge job={j} variant="inline" showAmount={false} showCollector={true} />{/if}
                      </span>
                      <span class="sub-cleaner">
                        {#if j.cleaner}<span class="cleaner-chip">{displayCleaner(j.cleaner)}</span>{:else}<span class="dim">unassigned</span>{/if}
                      </span>
                      <span class="ar-right mono num sub-gross">{money(j.total)}</span>
                      <span class="ar-right mono num teal sub-take">{money(myTake)}</span>
                      <span
                        class="ar-right mono num violet sub-cut"
                        data-gap={cutGap ? 'true' : null}
                        title={cutGap
                          ? `Payday pays ${money(crewCut)} on this job; this batch's model says ${money(modelCut)}. See Reconcile above.`
                          : null}
                      >{money(crewCut)}</span>
                      <span class="ar-right sub-st">
                        <span class="st" data-status={done ? (paid ? 'paid' : 'done') : (j.status === 'confirmed' ? 'conf' : 'sched')}>
                          {#if isJobCash(j)}Cash{:else}{done ? (paid ? 'Paid' : 'Done') : (j.status === 'confirmed' ? 'Conf' : 'Sched')}{/if}
                        </span>
                      </span>
                      <span class="sub-actions">
                        <button class="ico-btn" type="button" title="Open job" onclick={() => { close(); openJob(j.id); }}>↗</button>
                        <button class="ico-btn ico-del" type="button" title="Remove from batch" onclick={() => unlinkSubJob(j.id)}>×</button>
                      </span>
                    </li>
                  {/each}
                </ul>
              {/if}
            </section>

            <!-- ─── Crew ledger — payday figures, per person ──────────────
                 Pay is jobCut. Cash is bucketed by who actually COLLECTED it
                 and only counts once the job is done — the same predicate
                 pay.cashCollectedBy() uses to net cash off a payout. Someone
                 who collected on this batch without working it gets a row of
                 their own; the old model could not show them at all. -->
            {#if roll.byCleaner.length > 0}
              <section class="block">
                <header class="block-head">
                  <h4>Crew · pay and cash</h4>
                  <span class="dim">what nets against each person's payout</span>
                </header>
                <ul class="crew-list">
                  <li class="crew-row crew-head-row">
                    <span>Who</span>
                    <span class="ar-right">Jobs</span>
                    <span class="ar-right">Pay</span>
                    <span class="ar-right">Cash held</span>
                    <span class="ar-right">Settles</span>
                  </li>
                  {#each roll.byCleaner as p (p.key)}
                    <li class="crew-row">
                      {#if p.key === 'unassigned'}
                        <span class="crew-who crew-who-flat">
                          <span class="crew-dot" style="background: var(--ink-4)" aria-hidden="true"></span>
                          Unassigned
                        </span>
                      {:else}
                        <button
                          type="button"
                          class="crew-who"
                          onclick={() => { close(); openCleaner(p.key); }}
                          title="Open {displayCleaner(p.label)}'s pay drill"
                        >
                          <span class="crew-dot" style="background: {colorFor(p.label)}" aria-hidden="true"></span>
                          {displayCleaner(p.label)}
                          {#if !p.worked}<span class="crew-tag">collected only</span>{/if}
                        </button>
                      {/if}
                      <span class="ar-right mono num crew-c" data-col="jobs">{p.worked ? p.jobs : '—'}</span>
                      <span class="ar-right mono num crew-c" data-col="pay">{money(p.pay)}</span>
                      <span class="ar-right mono num crew-c" data-col="cash">{p.cash > 0 ? money(p.cash) : '—'}</span>
                      <span class="ar-right mono num crew-c crew-net" data-col="net">
                        {#if p.netToOwner > 0}
                          <em class="owes" title="Holding more cash than earned — owes you this much back">+{money(p.netToOwner)}</em>
                        {:else if p.netToOwner < 0}
                          <em class="owed" title="Earned more than the cash they're holding — you owe this much">−{money(Math.abs(p.netToOwner))}</em>
                        {:else}
                          <em class="even">even</em>
                        {/if}
                      </span>
                    </li>
                    {#if p.cashForOthers > 0}
                      <li class="crew-note">
                        {money(p.cashForOthers)} of that was collected on someone else's house — it still
                        settles against {displayCleaner(p.label)}, not the person who did the work.
                      </li>
                    {/if}
                  {/each}
                  <!-- The column never summed. "What does this batch owe the
                       crew, and how much of it is already in their pockets?" is
                       the question a settlement run asks first, and it was left
                       to mental arithmetic down five rows. -->
                  {#if roll.byCleaner.length > 1}
                    <li class="crew-row crew-total-row">
                      <span class="crew-who crew-who-flat">Batch total</span>
                      <span class="ar-right mono num crew-c" data-col="jobs">{crewTotals.jobs}</span>
                      <span class="ar-right mono num crew-c" data-col="pay">{money(crewTotals.pay)}</span>
                      <span class="ar-right mono num crew-c" data-col="cash">{crewTotals.cash > 0 ? money(crewTotals.cash) : '—'}</span>
                      <span class="ar-right mono num crew-c crew-net" data-col="net">
                        {#if crewTotals.net > 0}
                          <em class="owes" title="The crew is holding more cash than this batch earned them">+{money(crewTotals.net)}</em>
                        {:else if crewTotals.net < 0}
                          <em class="owed" title="Payday owes the crew this much on this batch after cash is netted off">−{money(Math.abs(crewTotals.net))}</em>
                        {:else}
                          <em class="even">even</em>
                        {/if}
                      </span>
                    </li>
                  {/if}
                </ul>
              </section>
            {/if}
          {/if}

          {#if tab === 'invoice'}
            <section class="block">
              <header class="block-head">
                <h4>Invoice to {c?.name || 'contractor'}</h4>
                {#if batch.status === 'invoiced' || isSettledBatch}
                  <span class="dim">
                    Invoiced {batch.invoicedAt ? relativeDay(batch.invoicedAt.slice(0, 10)) : ''}
                    {#if batch.paidAt}{' · '}paid {relativeDay(batch.paidAt.slice(0, 10))}{/if}
                  </span>
                {/if}
              </header>

              {#if subJobs.length === 0}
                <p class="empty">No sub-jobs yet — add some before generating the invoice.</p>
              {:else}
                <!-- Invoice preview — line per sub-job at my-take rate, summed
                     to the total Sam invoices {contractor}. -->
                <div class="invoice-doc">
                  <header class="inv-head">
                    <div>
                      <p class="inv-eyebrow">Invoice</p>
                      <h3>{BIZ.name}</h3>
                      <p class="inv-meta">{BIZ.tag}</p>
                    </div>
                    <div class="ar-right">
                      <p class="inv-eyebrow">Billed to</p>
                      <h3>{c?.name || batch.contractorId}</h3>
                      <p class="inv-meta">{batch.label}</p>
                      <p class="inv-meta">{c?.paymentTerms || ''}</p>
                    </div>
                  </header>

                  <table class="inv-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Address</th>
                        <th class="ar-right">Gross</th>
                        <th class="ar-right">{Math.round((c?.myTakePct ?? 1) * 100)}%</th>
                      </tr>
                    </thead>
                    <tbody>
                      {#each subJobs as j (j.id)}
                        <tr>
                          <td class="mono">{j.date}</td>
                          <td>{j.contractorAddress || j.clientName || '—'}</td>
                          <td class="ar-right mono num">{money(j.total)}</td>
                          <td class="ar-right mono num">{money(ownerRevenueForJob(j))}</td>
                        </tr>
                      {/each}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colspan="2" class="ar-right strong">Total due</td>
                        <td class="ar-right mono num dim">{money(roll.grossTotal)} gross</td>
                        <td class="ar-right mono num strong teal">{money(roll.myTake)}</td>
                      </tr>
                    </tfoot>
                  </table>

                  <div class="inv-actions">
                    <!-- The document's way OUT of the app. Staged only: it goes
                         to the clipboard, a human pastes it into the email and
                         presses send. -->
                    <Button variant="ghost" size="md" onclick={() => copy(invoiceText(), 'inv', 'Invoice')}>
                      {#snippet icon()}<Icon name={copiedKey === 'inv' ? 'check' : 'copy'} size={14} />{/snippet}
                      {#snippet children()}{copiedKey === 'inv' ? 'Copied' : 'Copy invoice'}{/snippet}
                    </Button>
                    {#if batch.status !== 'invoiced' && !isSettledBatch}
                      <Button variant="primary" size="md" loading={busy} onclick={() => setBatchStatus('invoiced')}>
                        {#snippet icon()}<Icon name="check" size={14} />{/snippet}
                        {#snippet children()}Mark as invoiced{/snippet}
                      </Button>
                    {/if}
                    {#if batch.status === 'invoiced'}
                      <Button variant="primary" size="md" loading={busy} onclick={() => setBatchStatus('paid')}>
                        {#snippet icon()}<Icon name="dollar" size={14} />{/snippet}
                        {#snippet children()}Mark paid · {money(roll.myTake)}{/snippet}
                      </Button>
                    {/if}
                    {#if isSettledBatch}
                      <span class="dim">
                        Settled — invoiced {batch.invoicedAt ? relativeDay(batch.invoicedAt.slice(0, 10)) : ''}{batch.paidAt ? ', paid ' + relativeDay(batch.paidAt.slice(0, 10)) : ''}.
                      </span>
                    {/if}
                  </div>
                </div>
              {/if}
            </section>
          {/if}

          {#if tab === 'notes'}
            <!-- ─── Lifecycle, both directions ────────────────────────────
                 The only status control on this drill was a one-step-forward
                 primary button. A batch marked paid by mistake, or a `closed`
                 batch that needs reopening because a house came back, had NO
                 route anywhere in the app: `closed` has next === null, so the
                 primary vanished and the record was frozen. The full ladder is
                 here, and it says out loud what "paid" means for the books. -->
            <section class="block">
              <header class="block-head">
                <h4>Status</h4>
                <span class="dim">paid and closed both count as settled in the ledger's realized net</span>
              </header>
              <div class="status-ladder">
                {#each ['open', 'in_progress', 'invoiced', 'paid', 'closed'] as s (s)}
                  <Button
                    variant={batch.status === s ? 'primary' : 'secondary'}
                    size="sm"
                    loading={busy && batch.status !== s}
                    onclick={() => setBatchStatus(s)}
                  >
                    {#snippet children()}{STATUS_META[s].label}{/snippet}
                  </Button>
                {/each}
              </div>
              <p class="dim">
                {#if batch.invoicedAt}Invoiced {relativeDay(batch.invoicedAt.slice(0, 10))}.{/if}
                {#if batch.paidAt} Paid {relativeDay(batch.paidAt.slice(0, 10))}.{/if}
                {#if !batch.invoicedAt && !batch.paidAt}Not invoiced yet — {money(roll.myTake)} to bill {c?.name || 'the contractor'}.{/if}
              </p>
            </section>

            <section class="block">
              <header class="block-head">
                <h4>Notes</h4>
                <Button variant="ghost" size="sm" onclick={startEdit}>
                  {#snippet icon()}<Icon name="edit" size={12} />{/snippet}
                  {#snippet children()}{batch.notes ? 'Edit' : 'Add notes'}{/snippet}
                </Button>
              </header>
              {#if batch.notes}
                <p class="notes-body">{batch.notes}</p>
              {:else}
                <p class="empty">
                  Nothing recorded. Notes are what the next person reading this batch
                  needs — access quirks, a house that came back, why a payout was overridden.
                </p>
              {/if}
              <header class="block-head">
                <h4>Danger zone</h4>
              </header>
              <p class="dim">
                Deleting the batch keeps the sub-jobs themselves (so the work history
                survives) — just unlinks them from this contractor batch.
              </p>
              {#if confirmDelete}
                <ConfirmInline
                  bind:open={confirmDelete}
                  label="Delete this batch?"
                  confirmLabel="Yes, delete"
                  onconfirm={doDelete}
                  danger={true}
                />
              {:else}
                <Button variant="ghost" size="sm" onclick={() => confirmDelete = true}>
                  {#snippet children()}Delete batch{/snippet}
                </Button>
              {/if}
            </section>
          {/if}
        {/snippet}
      </DrillShell>
    {/if}
  {/snippet}
</Modal>

<style>
  /* CARBON: tone as a dot, not a tinted chip. Ink text, hairline edge. */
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
    color: var(--ink-2);
    background: transparent;
  }
  .pill::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--ink-4); flex: none; }
  .pill[data-tone="amber"]::before  { background: var(--amber); }
  .pill[data-tone="green"]::before  { background: var(--green); }
  .pill[data-tone="indigo"]::before,
  .pill[data-tone="teal"]::before   { background: var(--cwc-cobalt-2); }
  .p-contract::before, .p-prog::before { display: none; }

  /* ─── Math strip — open, hairline-divided stat row (no box). One hero
     number lives in the DrillShell; these stay a step down. ───────────── */
  .math-strip {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 0;
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .m-cell {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 0 var(--s-4);
    border-left: 1px solid var(--line);
    min-width: 0;
  }
  .m-cell:first-child { border-left: none; padding-left: 0; }
  .m-label {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  /* CARBON: ink-first numbers — labels carry the meaning; net keeps green. */
  .m-val {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .m-val.green { color: var(--ink-1); }
  .m-sub { font-size: var(--t-xs); color: var(--ink-3); }

  /* ─── Block wrappers ───────────────────────────────────────────────────
     The section grammar itself — padding, the hairline between blocks and
     the h4 — lives once in DrillShell (.dshell .block). Only this drill's
     own modifiers stay local. */
  .block.compact { padding: var(--s-3) 0; gap: var(--s-2); }
  .block-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
  }
  .empty { color: var(--ink-3); font-size: var(--t-sm); }
  .dim { color: var(--ink-3); font-size: var(--t-xs); font-style: italic; }
  .strong { font-weight: 600; color: var(--ink-0); }
  .ar-right { text-align: right; }
  .mono.num, .num.mono { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; white-space: nowrap; }
  /* CARBON: ink-first table numbers — column headers carry the meaning. */
  .teal   { color: var(--ink-1); }
  .violet { color: var(--ink-2); }
  .green { color: var(--ink-1); }
  .strong.teal { color: var(--ink-0); }
  .m-val.teal, .m-val.violet { color: var(--ink-0); }

  /* ─── Meta editor ───────────────────────────────────────────────────────── */
  .meta-form { display: flex; flex-direction: column; gap: var(--s-2); }
  .mf-field {
    display: grid;
    grid-template-columns: 90px 1fr;
    align-items: center;
    gap: var(--s-3);
    font-size: var(--t-xs);
    color: var(--ink-3);
  }
  .mf-field.mf-notes { align-items: flex-start; }
  .mf-field input, .mf-field textarea {
    background: var(--bg-2);
    border: 1px solid var(--line);
    color: var(--ink-0);
    border-radius: var(--r-sm);
    padding: 8px 10px;
    font: inherit;
    font-size: var(--t-sm);
    outline: none;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .mf-field input:focus, .mf-field textarea:focus { border-color: var(--cwc-cobalt-2); }
  .mf-actions { display: flex; gap: var(--s-2); margin-top: var(--s-2); }

  /* ─── Add form — a true interactive object, so it keeps a flat card ────── */
  .block.compact.add-form-block {
    background: var(--accent-fill);
    border: 1px solid var(--accent-edge);
    border-radius: var(--r-md);
    padding: var(--s-3) var(--s-4);
  }
  .add-form-block + .block { border-top: none; }
  .add-form-block .block-head { border-bottom: none; padding-bottom: 0; }
  .add-form {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: var(--s-2) var(--s-3);
    align-items: end;
  }
  .af-field { display: flex; flex-direction: column; gap: 4px; font-size: var(--t-xs); color: var(--ink-3); text-transform: none; letter-spacing: 0.01em; font-weight: 600; }
  .af-field.af-addr { grid-column: span 2; }
  .af-field input {
    background: var(--bg-2);
    border: 1px solid var(--line);
    color: var(--ink-0);
    border-radius: var(--r-sm);
    padding: 8px 10px;
    font: inherit;
    font-size: var(--t-sm);
    outline: none;
    text-transform: none;
    letter-spacing: normal;
    font-weight: 500;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .af-field input:focus { border-color: var(--cwc-cobalt-2); }
  .af-cleaner {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .af-label { font-size: var(--t-xs); font-weight: 600; text-transform: none; letter-spacing: 0.01em; color: var(--ink-3); }
  .af-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip {
    appearance: none;
    background: var(--bg-2);
    border: 1px solid var(--line);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 5px 11px;
    border-radius: var(--r-md);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .chip:hover { color: var(--ink-0); background: var(--bg-3); }
  .chip.active {
    color: var(--ink-0);
    background: var(--accent-fill);
    border-color: var(--accent-edge);
  }
  .af-actions {
    grid-column: 1 / -1;
    display: flex;
    gap: var(--s-2);
    margin-top: var(--s-1);
  }

  /* ─── Sub-jobs table — open, hairline-divided rows (no box, no rails).
     Status lives in the status column text. ─────────────────────────────── */
  .sub-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
  }
  .sub-row {
    display: grid;
    grid-template-columns: 105px minmax(180px, 1.4fr) minmax(110px, 1fr) 90px 100px 100px 80px 64px;
    align-items: center;
    gap: var(--s-2);
    padding: 8px 6px;
    border-bottom: 1px solid var(--line);
    transition: background var(--d-fast) var(--ease-out);
  }
  .sub-row:last-child { border-bottom: none; }
  .sub-row:hover { background: rgba(255,255,255,0.025); }
  .sub-head-row {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .sub-head-row:hover { background: transparent; }
  .sub-date {
    display: flex;
    flex-direction: column;
    gap: 1px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .sub-time { font-size: var(--t-xs); color: var(--ink-3); }
  .sub-addr {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub-cleaner { font-size: var(--t-xs); color: var(--ink-2); }
  .cleaner-chip {
    display: inline-flex;
    align-items: center;
    padding: 2px 0;
    border-radius: 0;
    background: transparent;
    border: none;
    color: var(--ink-1);
    font-size: var(--t-xs);
    font-weight: 600;
  }
  /* CARBON: status as short tone text — no bordered chip. */
  .st {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  .st[data-status="paid"] { color: var(--ink-1); }
  .st[data-status="done"]  { color: var(--ink-1); }
  .st[data-status="conf"]  { color: var(--cwc-cobalt-2); }
  .st[data-status="sched"] { color: var(--ink-0); font-weight: 600; }
  .sub-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    justify-content: flex-end;
  }
  .ico-btn {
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
  .ico-btn:hover { background: var(--bg-3); border-color: var(--line-2); color: var(--ink-0); }
  .ico-del:hover { background: rgba(248,113,113,0.10); border-color: rgba(248,113,113,0.35); color: #fca5a5; }

  /* ─── Invoice preview ───────────────────────────────────────────────────── */
  .invoice-doc {
    background: var(--bg-1);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    padding: var(--s-4) var(--s-5);
    display: flex;
    flex-direction: column;
    gap: var(--s-4);
  }
  .inv-head {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--s-4);
  }
  .inv-head h3 {
    margin: 4px 0 2px;
    font-size: var(--t-lg);
    letter-spacing: -0.01em;
    color: var(--ink-0);
  }
  .inv-eyebrow {
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    margin: 0;
  }
  .inv-meta { font-size: var(--t-xs); color: var(--ink-2); margin: 0; }
  .inv-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--t-sm);
  }
  .inv-table thead th {
    text-align: left;
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    padding: 6px 8px;
    border-bottom: 1px solid var(--line);
  }
  .inv-table thead th.ar-right { text-align: right; }
  .inv-table tbody td {
    padding: 8px;
    border-bottom: 1px solid var(--line);
    color: var(--ink-1);
  }
  .inv-table tfoot td {
    padding: 12px 8px 0;
    font-size: var(--t-sm);
  }
  .inv-actions { display: flex; gap: var(--s-2); justify-content: flex-end; }

  /* ─── Reconcile — a true object (an actionable queue), so it keeps a flat
     card. No tinted border, no glow: the amber lives in one 5px dot. ─────── */
  .block.recon {
    background: var(--bg-1);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    padding: var(--s-3) var(--s-4) var(--s-4);
    gap: var(--s-2);
  }
  .recon + .block { border-top: none; }
  .recon .block-head h4 { display: inline-flex; align-items: center; gap: 7px; }
  .recon-dot {
    width: 5px; height: 5px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
  }
  .recon-lede {
    margin: 0;
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .recon-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .recon-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: var(--s-3) var(--s-4);
    padding: 10px 0;
    border-top: 1px solid var(--line);
  }
  .rr-what { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .rr-addr {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rr-meta { font-size: var(--t-xs); color: var(--ink-3); line-height: 1.45; }
  .rr-nums { display: inline-flex; align-items: baseline; gap: var(--s-4); }
  .rr-num {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .rr-num em {
    font-style: normal;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .rr-truth { color: var(--ink-0); }
  .rr-fix { display: inline-flex; align-items: center; gap: var(--s-2); }
  .rr-inp {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    background: var(--bg-2);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    padding: 0 9px;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .rr-inp:focus-within { border-color: var(--cwc-cobalt-2); }
  .rr-inp-pre { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }
  .rr-inp input {
    width: 74px;
    background: transparent;
    border: none;
    outline: none;
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    padding: 8px 0;
  }

  /* A crew-cut cell whose payday number differs from the batch model's —
     one quiet amber dot, the tooltip carries both figures. */
  .sub-cut[data-gap="true"] { position: relative; }
  .sub-cut[data-gap="true"]::after {
    content: '';
    display: inline-block;
    width: 5px; height: 5px;
    border-radius: 50%;
    background: var(--amber);
    margin-left: 6px;
    vertical-align: 1px;
  }

  /* ─── Crew ledger — open hairline rows, payday figures ─────────────────── */
  .crew-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .crew-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 56px 96px 110px 116px;
    align-items: center;
    gap: var(--s-2);
    padding: 9px 0;
    border-bottom: 1px solid var(--line);
  }
  .crew-head-row {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .crew-who {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    cursor: pointer;
    min-width: 0;
    text-align: left;
    transition: color var(--d-fast) var(--ease-out);
  }
  .crew-who:hover { color: var(--ink-0); }
  .crew-who:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 3px; }
  .crew-who-flat { cursor: default; color: var(--ink-3); }
  .crew-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .crew-tag {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    border: none;
    border-radius: 0;
    padding: 2px 0;
    white-space: nowrap;
  }
  .crew-c { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .crew-net em { font-style: normal; font-weight: 600; }
  .crew-net em.owes { color: var(--ink-0); font-weight: 600; }
  .crew-net em.owed { color: var(--ink-1); }
  .crew-net em.even { color: var(--ink-3); font-weight: 500; }
  .crew-note {
    font-size: var(--t-xs);
    color: var(--ink-3);
    line-height: 1.45;
    padding: 0 0 9px;
    border-bottom: 1px solid var(--line);
  }

  /* ─── Notes + lifecycle ─────────────────────────────────────────────────── */
  .notes-body { font-size: var(--t-sm); color: var(--ink-1); white-space: pre-wrap; line-height: 1.5; margin: 0; }
  .status-ladder { display: flex; flex-wrap: wrap; gap: var(--s-2); }
  /* The summed row reads as a rule under the column, not as another person. */
  .crew-total-row { border-top: 1px solid var(--line-2); border-bottom: none; }
  .crew-total-row .crew-who-flat { color: var(--ink-2); }
  .crew-total-row .crew-c { color: var(--ink-0); }

  /* ─── Responsive ────────────────────────────────────────────────────────── */
  @media (max-width: 900px) {
    .math-strip { grid-template-columns: repeat(2, 1fr); }
    .m-cell:nth-child(1), .m-cell:nth-child(2) { padding-bottom: var(--s-2); }
    .m-cell:nth-child(3) { border-left: none; border-top: 1px solid var(--line); padding-top: var(--s-2); padding-left: 0; }
    .m-cell:nth-child(4) { border-top: 1px solid var(--line); padding-top: var(--s-2); }
    .add-form { grid-template-columns: 1fr 1fr; }
    .af-field.af-addr { grid-column: span 2; }
    .inv-head { grid-template-columns: 1fr; }
    /* The header row is hidden here, so anything left to auto-placement is a
       bare number with nothing naming it. Gross / My take / Crew cut used to
       land in whatever cells were free — three unlabeled dollar figures
       scattered across two rows. Every cell now has an explicit slot, and the
       money strip carries its own labels. */
    .sub-row {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      row-gap: 6px;
      padding: 10px 6px;
    }
    .sub-head-row { display: none; }
    .sub-date    { grid-column: 1 / 3;  grid-row: 1; }
    .sub-actions { grid-column: 3;      grid-row: 1; }
    .sub-addr    { grid-column: 1 / -1; grid-row: 2; white-space: normal; }
    .sub-cleaner { grid-column: 1 / 3;  grid-row: 3; }
    .sub-st      { grid-column: 3;      grid-row: 3; }
    .sub-gross   { grid-column: 1;      grid-row: 4; }
    .sub-take    { grid-column: 2;      grid-row: 4; }
    .sub-cut     { grid-column: 3;      grid-row: 4; }
    .sub-gross, .sub-take, .sub-cut {
      display: flex;
      flex-direction: column;
      gap: 2px;
      text-align: left;
      font-size: var(--t-xs);
      border-top: 1px solid var(--line);
      padding-top: 5px;
    }
    .sub-gross::before, .sub-take::before, .sub-cut::before {
      font-size: var(--t-xs);
      font-weight: 600;
      color: var(--ink-3);
      letter-spacing: 0.01em;
    }
    .sub-gross::before { content: 'Gross'; }
    .sub-take::before  { content: 'My take'; }
    .sub-cut::before   { content: 'Crew cut'; }
  }
  @media (max-width: 760px) {
    /* Reconcile stacks: what → the two figures → the fix, full width. The
       fix row is the touch target, so it gets the whole line. */
    .recon-row {
      grid-template-columns: minmax(0, 1fr);
      row-gap: var(--s-2);
      padding: 12px 0;
    }
    .rr-nums { gap: var(--s-5); }
    .rr-fix { width: 100%; }
    .rr-inp { flex: 1; }
    .rr-inp input { width: 100%; min-height: 28px; }

    /* Crew ledger: name + settles on the first line, the three figures label
       themselves on a second — the header row is hidden here, so a bare
       number with nothing naming it is not allowed to happen. */
    .crew-row {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      row-gap: 6px;
      padding: 11px 0;
    }
    .crew-head-row { display: none; }
    .crew-who { grid-column: 1 / 3; grid-row: 1; }
    .crew-net { grid-column: 3; grid-row: 1; }
    .crew-c[data-col="jobs"] { grid-column: 1; grid-row: 2; }
    .crew-c[data-col="pay"]  { grid-column: 2; grid-row: 2; }
    .crew-c[data-col="cash"] { grid-column: 3; grid-row: 2; }
    .crew-c[data-col="jobs"],
    .crew-c[data-col="pay"],
    .crew-c[data-col="cash"] {
      display: flex;
      flex-direction: column;
      gap: 2px;
      text-align: left;
      font-size: var(--t-xs);
      border-top: 1px solid var(--line);
      padding-top: 5px;
    }
    .crew-c[data-col="jobs"]::before,
    .crew-c[data-col="pay"]::before,
    .crew-c[data-col="cash"]::before {
      font-size: var(--t-xs);
      font-weight: 600;
      color: var(--ink-3);
      letter-spacing: 0.01em;
    }
    .crew-c[data-col="jobs"]::before { content: 'Jobs'; }
    .crew-c[data-col="pay"]::before  { content: 'Pay'; }
    .crew-c[data-col="cash"]::before { content: 'Cash held'; }
  }

  /* Phone — single-column add form so the inputs aren't half-width on a
     375px screen. The math strip already 2x2's, sub-rows already stack. */
  @media (max-width: 480px) {
    .add-form { grid-template-columns: 1fr; }
    .af-field.af-addr { grid-column: 1; }
    .af-chips .chip { padding: 8px 12px; }
    .inv-table thead th, .inv-table tbody td { padding: 6px 4px; font-size: var(--t-xs); }
    /* 44px touch floor on the two new interactive rows. */
    .rr-inp input { padding: 12px 0; }
    .crew-who { min-height: 44px; }
    .block.recon { padding: var(--s-3); }
  }
</style>
