// ────────────────────────────────────────────────────────────────────────────
// CONTRACTORS — subcontracting math.
// ────────────────────────────────────────────────────────────────────────────
// Sam's crew cleans for two outside contractors:
//
//  • Dazzle (residential): Dazzle sends Sam a LIST of houses with each house's
//    payout. Sam keeps 60% of each house's payout. Crew gets paid the same %
//    as a normal residential job (30%, or 25% for Shiro). The remaining 10%
//    is overhead. The flow is BATCHED — one "list" per dispatch.
//
//  • Northern Touch (commercial): Northern hires Sam for big multi-day jobs.
//    Northern pays Sam a flat payout per project; Sam pays crew a smaller
//    flat per-job amount. No % involved.
//
// Both use the same `contractorBatches` collection — a "batch" represents one
// dispatch (one list from Dazzle, or one project from Northern). Each batch
// has child JOBS in the regular jobs collection (tagged with contractorId +
// contractorBatchId) so the crew flow (My Today, Mark Done, cash collector,
// pay accrual) works without changes. The batch wraps them with contractor-
// specific accounting + invoicing.
//
// To add a third contractor later: drop them in CONTRACTORS, give them a
// `type` (residential | commercial), and the rest follows.
// ────────────────────────────────────────────────────────────────────────────

import { jobCut, pctForCleaner, normCleaner, isJobDone, isJobCash, ownerRevenue, CONTRACTOR_OWNER_PCT, contractorOwnerPctFor } from './pay.js';

export const CONTRACTORS = {
  dazzle: {
    id: 'dazzle',
    name: 'Dazzle',
    type: 'residential',
    // Sam's invoice to Dazzle = each house's listed payout × this pct.
    // The remaining 40% stays with Dazzle (their management margin).
    // A GETTER, not a snapshot: it reads pay.contractorOwnerPctFor() at
    // access time, which is the same override-aware resolver ownerRevenue()
    // honours. A plain `CONTRACTOR_OWNER_PCT.dazzle` here was captured once
    // at module eval, so after the owner changed the split in Settings every
    // label on the Contractors page kept printing the compiled 60% while the
    // money underneath used the new rate. Edit the rate in pay.js (or in
    // Settings), never here.
    get myTakePct() { return contractorOwnerPctFor(this.id) ?? CONTRACTOR_OWNER_PCT[this.id]; },
    // Crew cut math falls through to CLEANER_PCT (30% for Duk/Kevin/Chris,
    // 25% for Shiro) — matches Sam's spec. No override needed.
    crewModel: 'percent',
    color: '#a78bfa',
    paymentTerms: 'Net 30',
    shortLabel: 'Dazzle list'
  },
  northern: {
    id: 'northern',
    name: 'Northern Touch',
    type: 'commercial',
    // Sam keeps the full Northern payout (he's the GC for Northern's gig)
    // and pays crew a flat amount per sub-job. The `cleanerPayoutOverride`
    // field on the job stores that flat $ value. Same live getter as Dazzle.
    get myTakePct() { return contractorOwnerPctFor(this.id) ?? CONTRACTOR_OWNER_PCT[this.id]; },
    crewModel: 'flat',
    color: '#22d3ee',
    paymentTerms: 'Net 30',
    shortLabel: 'Northern project'
  }
};

// Returns the contractor config for a given job, or null if the job isn't
// a contractor sub-job.
export function contractorForJob(j) {
  const cid = String(j?.contractorId || '').toLowerCase().trim();
  return CONTRACTORS[cid] || null;
}

/**
 * Sam's revenue from a single job — how much he actually collects when the
 * customer/contractor pays. Normal jobs: the full job.total. Contractor
 * sub-jobs: total × the contractor's take pct.
 *
 * Thin alias for pay.ownerRevenue — these were two independent
 * implementations of the same formula reading two copies of the same rate
 * table, so the batch drill and the owner cockpit could report different
 * revenue for the same job. Now there is one implementation.
 *
 * @param {object} j Job record.
 * @returns {number} Dollars.
 */
export const ownerRevenueForJob = ownerRevenue;

// Crew cut for a sub-job. For % contractors (Dazzle), use the regular
// pctForCleaner logic — Sam's pcts already match Dazzle's 30%/25% spec.
// For flat contractors (Northern), use the explicit per-job override.
//
// KNOWN DIVERGENCE FROM jobCut(), LEFT AS-IS ON PURPOSE — see flatPayoutGaps()
// below. The flat branch returns 0 when neither `cleanerPayoutOverride` nor
// `cleanerPayout` is stamped; pay.jobCut() falls through to total × the
// cleaner's live pct for the same job. So a Northern sub-job that was never
// given its flat amount shows $0 crew pay on the batch card and a real
// percentage payout on that cleaner's own pay page. jobCut() is the figure the
// crew member is actually settled against (computePayStats, the payout modal
// and the statement all read it), so THIS is the side that is wrong — but
// changing it moves `crewPay` / `myNet` / `byCleaner` on every affected batch,
// which is a live business figure and needs the owner's word. The gap is
// enumerated instead of guessed at.
export function contractorCleanerCut(j) {
  const c = contractorForJob(j);
  if (!c) return jobCut(j);
  if (c.crewModel === 'flat') {
    const flat = Number(j?.cleanerPayoutOverride ?? j?.cleanerPayout);
    return Number.isFinite(flat) ? flat : 0;
  }
  // % model — same math as residential
  return jobCut(j);
}

/**
 * Flat-model sub-jobs with no flat amount stamped — the jobs where this
 * module and pay.jobCut() give different answers for the same crew member.
 *
 * `batchPay` is what the batch rollup credits them (always 0 here, by
 * definition) and `crewPay` is what their pay page pays them. `delta` is the
 * money the Contractors page is not showing.
 *
 * @param {object[]} jobs Any job list — non-contractor and % rows are skipped.
 * @returns {{list:object[], count:number, deltaTotal:number}}
 */
export function flatPayoutGaps(jobs) {
  const list = [];
  let deltaTotal = 0;
  for (const j of (jobs || [])) {
    const c = contractorForJob(j);
    if (!c || c.crewModel !== 'flat') continue;
    if (Number.isFinite(Number(j?.cleanerPayoutOverride ?? j?.cleanerPayout))) continue;
    const crewPay = jobCut(j);
    if (!crewPay) continue;
    deltaTotal += crewPay;
    list.push({
      job: j,
      id: j?.id ?? null,
      date: j?.date || '',
      contractorId: c.id,
      batchId: j?.contractorBatchId ?? null,
      who: j?.cleaner || '',
      total: Number(j?.total) || 0,
      batchPay: 0,
      crewPay,
      delta: Math.round(crewPay * 100) / 100
    });
  }
  list.sort((a, b) => b.delta - a.delta);
  return { list, count: list.length, deltaTotal: Math.round(deltaTotal * 100) / 100 };
}

// Per-batch rollup: gross, my-take, crew-pay, my-net, counts, cash + dates +
// per-cleaner breakdown. One stop shop so the page + drill share numbers.
export function rollupBatch(jobs) {
  const grossTotal   = jobs.reduce((s, j) => s + (Number(j.total) || 0), 0);
  const myTake       = jobs.reduce((s, j) => s + ownerRevenueForJob(j), 0);
  const crewPay      = jobs.reduce((s, j) => s + contractorCleanerCut(j), 0);
  const myNet        = myTake - crewPay;
  const done         = jobs.filter(isJobDone).length;
  const scheduled    = jobs.filter(j => !isJobDone(j)).length;

  // Cash collected by the crew on this batch — Sam's customer money that
  // sits in a cleaner's pocket until the next settlement. Uses pay.isJobCash
  // rather than an inline `payMethod.toLowerCase() === 'cash'`; byte-identical
  // (that IS isJobCash's body, plus a null guard) and it removes the third
  // copy of the predicate from the codebase.
  //
  // NOTE — this is a BATCH-LEVEL cash figure, not a per-person one: it counts
  // every cash job in the batch regardless of who actually holds the money.
  // pay.cashCollectedBy() attributes cash by `j.cashCollector`. The two answer
  // different questions and only agree when the collector is always the
  // assigned cleaner. See the note on `byCleaner` below.
  const cashCollected = jobs
    .filter(isJobCash)
    .reduce((s, j) => s + (Number(j.total) || 0), 0);

  // Date range — the batch.date is a single value but the work often
  // spans multiple days. Compute from job dates so the card shows
  // "May 11 – May 25" not just "May 25".
  const dates = jobs.map(j => j.date).filter(Boolean).sort();
  const dateStart = dates[0] || null;
  const dateEnd   = dates[dates.length - 1] || null;

  // Per-cleaner breakdown — who did how much, who collected how much cash,
  // and the net (cash they're holding minus what they're owed). For the
  // batch card this surfaces "Shiro: $1,291 owed · $1,554 cash · owes Sam
  // $263" without opening the drill.
  //
  // KNOWN DIVERGENCE, LEFT AS-IS ON PURPOSE. The `cash` column here buckets a
  // cash job under the job's ASSIGNED CLEANER; pay.cashCollectedBy() — which
  // drives netOwed on /crew, CleanerDrill and the payout modal — buckets it
  // under `j.cashCollector`, and Sam's crew routinely collect on each other's
  // houses (Duk collects on Chris's). Whenever those two fields differ, this
  // card and that person's settlement disagree about who is holding the money.
  // Switching to cashCollector is the right answer and it MOVES the numbers on
  // every affected batch card, so it needs the owner's word first.
  const byCleanerMap = new Map();
  for (const j of jobs) {
    const k = normCleaner(j.cleaner) || 'unassigned';
    const isCash = isJobCash(j);
    const cur = byCleanerMap.get(k) || {
      key: k,
      label: j.cleaner || 'Unassigned',
      jobs: 0,
      gross: 0,
      pay: 0,
      cash: 0
    };
    cur.jobs += 1;
    cur.gross += Number(j.total) || 0;
    cur.pay   += contractorCleanerCut(j);
    if (isCash) cur.cash += Number(j.total) || 0;
    // Prefer the first non-empty display label we see (preserves casing).
    if (j.cleaner && (cur.label === 'Unassigned' || cur.label === j.cleaner.toLowerCase())) {
      cur.label = j.cleaner;
    }
    byCleanerMap.set(k, cur);
  }
  const byCleaner = Array.from(byCleanerMap.values()).map(c => ({
    ...c,
    gross: Math.round(c.gross * 100) / 100,
    pay:   Math.round(c.pay * 100) / 100,
    cash:  Math.round(c.cash * 100) / 100,
    // Positive = cleaner owes Sam (held more cash than owed pay)
    // Negative = Sam owes cleaner (pay > cash held)
    netToOwner: Math.round((c.cash - c.pay) * 100) / 100
  }));

  return {
    grossTotal:    Math.round(grossTotal * 100) / 100,
    myTake:        Math.round(myTake * 100) / 100,
    crewPay:       Math.round(crewPay * 100) / 100,
    myNet:         Math.round(myNet * 100) / 100,
    cashCollected: Math.round(cashCollected * 100) / 100,
    jobCount:      jobs.length,
    doneCount:     done,
    pendingCount:  scheduled,
    completion:    jobs.length ? Math.round((done / jobs.length) * 100) : 0,
    dateStart, dateEnd,
    byCleaner
  };
}
