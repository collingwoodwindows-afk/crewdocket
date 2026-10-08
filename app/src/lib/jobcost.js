// jobcost.js — per-job gross profit, assembled ONLY from pay.js primitives.
//
// WHY THIS EXISTS. "No true job costing or GP tracking" is the single most
// repeated criticism of both Jobber and Housecall Pro (docs/rnd-competitors.md
// §B4) — and half of the answer was already computed in this app and simply
// never displayed. pay.js knows what a job brings in (ownerRevenue), what the
// crew member on it is paid (jobCut) and what the salesperson takes
// (salesCut). This module puts those numbers side by side per job and rolls
// them up by service, by client and by crew member. It adds NO money rules of
// its own — every dollar below traces to exactly one pay.js function:
//
//   revenue     = ownerRevenue(j)  — contractor splits stay honest: a $200
//                                    Dazzle house contributes the $120 Sam
//                                    invoices, never the list price.
//   crewCost    = jobCut(j), EXCEPT owner-run jobs (cleaner folds to 'sam'),
//                 which cost the business nothing — the owner's cut stays in
//                 the company. Same convention as computeOwnerStats,
//                 weeklyOwnerProfit and the /admin Profit page, so every
//                 rollup here reconciles with the P&L to the cent.
//   salesCost   = salesCut(j)
//   grossProfit = revenue − crewCost − salesCost
//
// GROSS, deliberately. Materials, fuel and supplies do not exist in the data
// model, and this module does not invent them. When expense capture lands it
// plugs in as one more per-job subtraction HERE — nowhere else — and gross
// profit becomes true job cost.
//
// TIME ON SITE. The Day Sheet / JobDrill crew buttons stamp arrivedAt →
// startedAt → completedAt (store.svelte.js). Where a job carries both an
// arrival (arrivedAt, falling back to startedAt) and a completion stamp and
// the span is believable as one visit, jobMinutes() measures it; everywhere
// else it is null, and every per-hour figure in the rollups reports how many
// jobs it was actually measured from (timedCount) instead of quietly
// averaging over work that was never timed.
//
// Pure module: no store import, no runes, safe inside $derived, testable in
// bare node (money.test.mjs §11).

import { ownerRevenue, jobCut, salesCut, isJobDone, normCleaner, isOwner } from './pay.js';

const round2 = (n) => Math.round(n * 100) / 100;

// The longest span still believable as ONE visit. Beyond this, the stamp pair
// is a data artifact — a crew member tapped "I'm here", never tapped "Done",
// and the job was marked complete days later. A fake 3-day "visit" would
// poison every $/hour average it touched, so it reads as untimed instead.
export const MAX_PLAUSIBLE_JOB_MINUTES = 12 * 60;

/**
 * Minutes on site for one job, or null when the job was not really measured.
 *
 * arrivedAt is the honest start (the crew is at the door); startedAt is the
 * fallback for jobs where "Start" was tapped but "I'm here" was not. The end
 * is always completedAt. Null whenever either side is missing or unparseable,
 * when the span is non-positive, or when it exceeds
 * MAX_PLAUSIBLE_JOB_MINUTES.
 *
 * @param {object} j Job record.
 * @returns {number|null} Whole minutes, or null for "not timed".
 */
export function jobMinutes(j) {
  const startIso = j?.arrivedAt || j?.startedAt;
  const endIso = j?.completedAt;
  if (!startIso || !endIso) return null;
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const mins = (end - start) / 60000;
  if (mins < 0.5 || mins > MAX_PLAUSIBLE_JOB_MINUTES) return null;
  return Math.round(mins);
}

/**
 * The economics of ONE job. Every field traces to pay.js (see header).
 *
 * @param {object} j Job record.
 * @returns {{revenue:number, crewPay:number, crewCost:number, salesCost:number,
 *   grossProfit:number, margin:(number|null), ownerRun:boolean,
 *   minutes:(number|null)}}
 *   `crewPay` is what the person who worked it is paid (jobCut, always);
 *   `crewCost` is what that pay costs the BUSINESS — 0 on owner-run jobs.
 *   `margin` is a 0..1 fraction of revenue, null when revenue is $0.
 */
export function jobEconomics(j, costs = 0) {
  const revenue = ownerRevenue(j);
  const ownerRun = isOwner(j?.cleaner);
  const crewPay = jobCut(j);
  const crewCost = ownerRun ? 0 : crewPay;
  const salesCost = salesCut(j);
  // The job's own spends (expenses.js jobExpenses) — materials bought for it,
  // the dump fee after it. The subtraction the header above promised.
  const jobCosts = round2(Math.max(0, Number(costs) || 0));
  const grossProfit = round2(revenue - crewCost - salesCost - jobCosts);
  return {
    revenue,
    crewPay,
    crewCost,
    salesCost,
    costs: jobCosts,
    grossProfit,
    margin: revenue > 0 ? grossProfit / revenue : null,
    ownerRun,
    minutes: jobMinutes(j)
  };
}

function newRow(key, label) {
  return {
    key,
    label,
    count: 0,
    revenue: 0,
    crewPay: 0,
    crewCost: 0,
    salesCost: 0,
    grossProfit: 0,
    // Per-hour honesty block: only jobs with a real jobMinutes() land here,
    // and profitPerHour divides timedGrossProfit by timedMinutes — never the
    // whole row's profit by a fraction of its hours.
    timedCount: 0,
    timedMinutes: 0,
    timedGrossProfit: 0,
    ownerRun: false,
    margin: null,
    profitPerHour: null
  };
}

function finishRow(row) {
  row.revenue = round2(row.revenue);
  row.crewPay = round2(row.crewPay);
  row.crewCost = round2(row.crewCost);
  row.salesCost = round2(row.salesCost);
  row.grossProfit = round2(row.grossProfit);
  row.timedGrossProfit = round2(row.timedGrossProfit);
  row.margin = row.revenue > 0 ? row.grossProfit / row.revenue : null;
  row.profitPerHour = row.timedMinutes > 0
    ? round2(row.timedGrossProfit / (row.timedMinutes / 60))
    : null;
  return row;
}

// The one accumulator behind every rollup. DONE jobs only — gross profit on a
// scheduled job is a forecast, not a result, and mixing the two would let a
// big booked week flatter a service that hasn't actually delivered. Callers
// that already pass a done (or done+paid) list lose nothing: the filter is
// idempotent.
function rollup(jobs, keyOf, labelOf) {
  const m = new Map();
  for (const j of jobs || []) {
    if (!isJobDone(j)) continue;
    const key = keyOf(j);
    if (key == null || key === '') continue;
    let row = m.get(key);
    if (!row) {
      row = newRow(key, labelOf(j, key));
      m.set(key, row);
    }
    const e = jobEconomics(j);
    row.count += 1;
    row.revenue += e.revenue;
    row.crewPay += e.crewPay;
    row.crewCost += e.crewCost;
    row.salesCost += e.salesCost;
    row.grossProfit += e.grossProfit;
    if (e.ownerRun) row.ownerRun = true;
    if (e.minutes != null) {
      row.timedCount += 1;
      row.timedMinutes += e.minutes;
      row.timedGrossProfit += e.grossProfit;
    }
  }
  return Array.from(m.values(), finishRow);
}

/**
 * One totals row over a whole job list (done jobs only). The tab-header
 * number: "$X kept of $Y completed".
 */
export function economicsTotals(jobs) {
  const rows = rollup(jobs, () => 'all', () => 'All work');
  return rows[0] || finishRow(newRow('all', 'All work'));
}

/**
 * Gross profit by service, best-earning first. Key/label match the /admin
 * service-mix bucketing exactly ((service || 'Other').trim() || 'Other') so
 * the two surfaces name the same buckets.
 */
export function rollupByService(jobs) {
  return rollup(
    jobs,
    (j) => (String(j?.service || '').trim() || 'Other'),
    (j, key) => key
  ).sort((a, b) => b.grossProfit - a.grossProfit);
}

/**
 * Gross profit by client, best-earning first. Jobs without a clientId are
 * skipped — they cannot inform a keep-this-client decision and have no drill
 * to open. `label` carries the job's clientName when present; callers with a
 * client map should prefer their own name lookup.
 */
export function rollupByClient(jobs) {
  return rollup(
    jobs,
    (j) => j?.clientId ?? null,
    (j) => j?.clientName || ''
  ).sort((a, b) => b.grossProfit - a.grossProfit);
}

/**
 * Gross profit by crew member, best $/hour first (rows with no timed jobs
 * sort after every measured row, by profit). Keys fold through normCleaner so
 * 'Me (Owner)'/'Me'/'Owner' land on the sam row; blank cleaners land on
 * '_unassigned' — the same bucket the /admin payout list shows, still charged
 * at the default rate so the cost line stays honest.
 *
 * `ownerRun` rows count labour at $0 (the owner's cut stays in the company),
 * so their per-hour is the BUSINESS's take, not a wage — surfaces must say so.
 */
export function rollupByCrew(jobs) {
  return rollup(
    jobs,
    (j) => normCleaner(j?.cleaner) || '_unassigned',
    (j, key) => (key === '_unassigned' ? 'Unassigned' : key.charAt(0).toUpperCase() + key.slice(1))
  ).sort((a, b) => {
    const ah = a.profitPerHour, bh = b.profitPerHour;
    if (ah != null || bh != null) {
      if (ah == null) return 1;
      if (bh == null) return -1;
      if (bh !== ah) return bh - ah;
    }
    return b.grossProfit - a.grossProfit;
  });
}
