// ═══════════════════════════════════════════════════════════════════════════
// COMMERCIAL LEDGER — the one place that answers "is this project's money
// already in the numbers, or not?"
//
// WHY THIS EXISTS, AND WHY IT IS NOT THE ADAPTER THE SCAN ASKED FOR
// ─────────────────────────────────────────────────────────────────────────
// docs/experience-scan.md #7 says commercial revenue is invisible to every
// money cockpit and prescribes a `commercialRevenueRows(period)` adapter
// unioned into the three revenue bases. Read against the real book, that
// prescription DOUBLE-COUNTS, and the double-count is the largest single
// ticket in the business:
//
//   Windfall Phase 6 (commercialJobs[0], contractAmount $4,180) is decomposed
//   by the legacy admin into FIVE real rows in `store.jobs` —
//     _comm_1_0_0 … _comm_1_4_0, $836 each, status 'done', cleaner Duk
//   — 5 × $836 = $4,180, exactly the contract. Those rows are ordinary members
//   of `store.jobs`, so Admin's `scopedJobs`, OwnerDrill and ReportsDrill
//   ALREADY sum them through ownerRevenue(). Unioning the project record on
//   top would book Windfall twice.
//
// So the real hole is narrower and the fix is conditional: a commercial
// project is invisible to the money cockpits ONLY when it has no day-block
// jobs carrying dollars. That is every project created inside v2 —
// `createCommercialJob` (store.svelte.js) writes the project row and no day
// blocks at all — and no project the legacy admin decomposed.
//
// Every function below therefore emits rows for the UNCOUNTED remainder only,
// and never for a project the jobs ledger already carries. An adapter that
// cannot double-count is the only kind that is safe to union into a number
// Sam has been reading for months.
//
// TAX FOOTING. `job.total` is PRE-HST everywhere in this app (invoices add it
// via computeInvoiceTotals), so anything handed to a revenue basis must be
// pre-HST too. The commercial board's own `valueOf()` reads `invoiceTotal`
// FIRST — that field is the tax-INCLUDED grand ($4,251.06 on Windfall against
// a $3,762 subtotal). Board display keeps that read (commercialBoardValue);
// money aggregation gets a separate, pre-tax read (commercialRevenueBasis).
// Mixing them is a 13% error, which is why they are two named functions and
// not one.
//
// PURE. No store import, no Svelte runes — every function takes its arrays as
// arguments and returns plain data, so it is safe inside `$derived`, safe in a
// test harness, and cannot become a second source of truth for the store.
// ═══════════════════════════════════════════════════════════════════════════

/** The synthetic day-block id shape the legacy admin writes. */
export const COMM_JOB_PREFIX = '_comm_';

/** Prefix that matches exactly one project's day blocks. The trailing
 *  underscore is load-bearing: without it project 1 would swallow project 11. */
export function commPrefix(projectId) {
  return COMM_JOB_PREFIX + projectId + '_';
}

/** THE PROJECT STAGE VOCABULARY — one list, one normalizer, one label.
 *
 *  Three surfaces printed a project's stage from their own private copy of
 *  this map (the board, the drill, and the day sheet's read-only rows), which
 *  is how one project read "In progress" on the board and "Scheduled" on the
 *  morning brief on the same day. `active` is the stage a crew is standing on
 *  site for, and that is the one the copies disagreed about.
 *
 *  Board order. `cancelled` is last and deliberately off the rail. */
export const COMMERCIAL_STAGES = Object.freeze([
  'lead', 'planning', 'scheduled', 'active', 'invoiced', 'done', 'cancelled'
]);

/** Data settled on `stage`; some earlier records only carry `status`. Read
 *  both, fold case, default to planning. */
export function commercialStage(cj) {
  return String(cj?.stage || cj?.status || 'planning').toLowerCase();
}

/** `label` is what a human reads, `tone` is a StatusPill tone, `accent` is a
 *  DrillShell accent, `dot` is the board rail's own swatch token. */
export const COMMERCIAL_STAGE_META = Object.freeze({
  lead:      Object.freeze({ label: 'Lead',        tone: 'amber',  accent: 'amber',  dot: 'var(--ink-4)' }),
  planning:  Object.freeze({ label: 'Planning',    tone: 'amber',  accent: 'amber',  dot: 'var(--amber)' }),
  scheduled: Object.freeze({ label: 'Scheduled',   tone: 'violet', accent: 'indigo', dot: 'var(--cwc-cobalt-2)' }),
  active:    Object.freeze({ label: 'In progress', tone: 'violet', accent: 'indigo', dot: 'var(--cwc-cobalt)' }),
  invoiced:  Object.freeze({ label: 'Invoiced',    tone: 'teal',   accent: 'teal',   dot: 'var(--amber)' }),
  done:      Object.freeze({ label: 'Done',        tone: 'green',  accent: 'green',  dot: 'var(--green)' }),
  cancelled: Object.freeze({ label: 'Cancelled',   tone: 'red',    accent: 'red',    dot: 'var(--negative)' })
});

/** The meta for a stage string, never undefined. */
export function commercialStageMeta(stage) {
  return COMMERCIAL_STAGE_META[String(stage || '').toLowerCase()] || COMMERCIAL_STAGE_META.planning;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * The project value as the /commercial board and CommercialDrill display it.
 * Read order is copied verbatim from routes/Commercial.svelte `valueOf()` and
 * CommercialDrill `projectTotal` so no third number can appear on a screen.
 * TAX-INCLUSIVE on any record that carries `invoiceTotal` — display only.
 */
export function commercialBoardValue(cj) {
  return num(cj?.invoiceTotal)
    || num(cj?.contractAmount)
    || num(cj?.priceTotal)
    || num(cj?.totalValue)
    || 0;
}

/**
 * The project value on the footing a REVENUE basis uses: pre-HST dollars, the
 * same footing as `job.total`.
 *
 * `preTaxTotal` is what the legacy admin stamps as the invoice subtotal, so it
 * wins. `contractAmount` / `priceTotal` / `totalValue` are signed-quote figures
 * and are pre-tax by convention. `invoiceTotal` is a grand and is only used as
 * a last resort, net of `taxTotal` when that is recorded.
 */
export function commercialRevenueBasis(cj) {
  if (!cj) return 0;
  const pre = num(cj.preTaxTotal)
    || num(cj.contractAmount)
    || num(cj.priceTotal)
    || num(cj.totalValue);
  if (pre) return pre;
  const grand = num(cj.invoiceTotal);
  if (!grand) return 0;
  const tax = num(cj.taxTotal);
  return tax > 0 ? Math.round((grand - tax) * 100) / 100 : grand;
}

/**
 * Index `store.jobs` by the commercial project each day block belongs to.
 *
 * @param {object[]} jobs
 * @returns {Map<string, object[]>} project id (as a string) → its day blocks.
 */
export function commercialDayBlocks(jobs) {
  const m = new Map();
  if (!Array.isArray(jobs)) return m;
  for (const j of jobs) {
    const id = j?.id;
    if (typeof id !== 'string' || !id.startsWith(COMM_JOB_PREFIX)) continue;
    // `_comm_<projectId>_<dayIdx>_<crewIdx>` — the project id is segment 2.
    const pid = id.slice(COMM_JOB_PREFIX.length).split('_')[0];
    if (!pid) continue;
    if (!m.has(pid)) m.set(pid, []);
    m.get(pid).push(j);
  }
  return m;
}

/**
 * The reconciliation table: for every commercial project, whether its money is
 * already inside the jobs ledger and by how much it disagrees with the record.
 *
 * This is the honest answer to "what would change if we unioned commercial into
 * revenue" — read it before changing any revenue figure.
 *
 * Row shape:
 *   id            project id
 *   name          projectName / company / contact, same fallback the board uses
 *   boardValue    what /commercial prints (tax-inclusive on invoiced records)
 *   basis         the pre-HST figure a revenue sum would use
 *   blocks        how many `_comm_*` day-block jobs exist
 *   blockTotal    the sum of those blocks' `total` (what the cockpits count today)
 *   counted       'jobs'    — already in every revenue basis via the day blocks
 *                 'adapter' — invisible today; commercialRevenueRows emits it
 *                 'none'    — no value recorded at all (a lead), emits nothing
 *   delta         blockTotal − basis; non-zero means the ledger and the record
 *                 disagree about this project. NOT auto-corrected: a holdback,
 *                 a change order or a typo all look identical from here, and
 *                 only Sam knows which. Surface it, never silently restate it.
 */
export function commercialLedgerRows(commercialJobs, jobs) {
  const blocks = commercialDayBlocks(jobs);
  const out = [];
  for (const cj of (commercialJobs || [])) {
    if (!cj) continue;
    const own = blocks.get(String(cj.id)) || [];
    const blockTotal = own.reduce((s, j) => s + num(j.total), 0);
    const basis = commercialRevenueBasis(cj);
    const counted = blockTotal > 0 ? 'jobs' : (basis > 0 ? 'adapter' : 'none');
    out.push({
      id: cj.id,
      name: commercialName(cj),
      boardValue: commercialBoardValue(cj),
      basis,
      blocks: own.length,
      blockTotal: Math.round(blockTotal * 100) / 100,
      counted,
      delta: Math.round((blockTotal - basis) * 100) / 100
    });
  }
  return out;
}

/** Display name, same fallback chain the board and the drill use. */
export function commercialName(cj) {
  return cj?.projectName || cj?.contactCompany || cj?.contactName || 'Untitled project';
}

/**
 * Job-shaped revenue rows for the commercial projects the jobs ledger does NOT
 * already carry. Union these into a revenue basis and the number moves by
 * exactly `uncountedCommercialRevenue()` — never by a dollar of anything that
 * was already being summed.
 *
 * CONTRACT — what these rows may and may not be used for:
 *   ✔ revenue sums (ownerRevenue / revenueCollected / revenueDoneBooked)
 *   ✔ top-client and gross-margin tables keyed off `total`
 *   ✘ crew pay. `cleaner` is deliberately empty and `cleanerPayoutOverride` is
 *     0, so jobCut() returns exactly 0 — a projected row must never accrue a
 *     payout to anybody. Do not union these into Crew, MyPay or orphanJobs.
 *   ✘ HST. The project's own invoice is a real invoice and is already counted
 *     by every HST derivation; a projected row carries no tax.
 *   ✘ dispatch. Use commercialDayStops() for that — it is a different shape
 *     for a different question.
 *
 * `date` is the project's completion date if it has one, else the end of the
 * booked window, else the start — a revenue row with no date falls out of every
 * month/week bucket, which reads as revenue that vanished.
 */
export function commercialRevenueRows(commercialJobs, jobs) {
  const rows = commercialLedgerRows(commercialJobs, jobs);
  const byId = new Map((commercialJobs || []).filter(Boolean).map(cj => [String(cj.id), cj]));
  const out = [];
  for (const r of rows) {
    if (r.counted !== 'adapter') continue;
    const cj = byId.get(String(r.id));
    if (!cj) continue;
    const date = isoOf(cj.completedAt) || cj.scheduleEnd || cj.scheduleStart || '';
    const stage = String(cj.stage || cj.status || '').toLowerCase();
    const done = stage === 'done' || stage === 'invoiced' || !!cj.completedAt;
    const paid = cj.payStatus === 'paid' || cj.paid === true || !!cj.paidAt;
    out.push({
      id: commPrefix(cj.id) + 'projected',
      _synthetic: 'commercial-revenue',
      commercialId: cj.id,
      date,
      total: r.basis,
      client: commercialName(cj),
      clientId: cj.clientId ?? null,
      service: 'Commercial project',
      status: done ? 'done' : (stage || 'scheduled'),
      completedAt: done ? (cj.completedAt || null) : null,
      payStatus: paid ? 'paid' : (cj.payStatus || 'pending'),
      paid,
      paidAt: paid ? (cj.paidAt || null) : null,
      // Revenue only. See the contract above — this pins jobCut() to $0.
      cleaner: '',
      cleanerPayoutOverride: 0
    });
  }
  return out;
}

/** Total dollars a revenue basis would MOVE BY if the rows above were unioned
 *  in. Print this before flipping any aggregation on. */
export function uncountedCommercialRevenue(commercialJobs, jobs) {
  return round2(commercialLedgerRows(commercialJobs, jobs)
    .filter(r => r.counted === 'adapter')
    .reduce((s, r) => s + r.basis, 0));
}

/**
 * Stop rows for one calendar day, for the commercial projects that have no day
 * blocks of their own — the dispatch twin of the revenue adapter, and the same
 * rule: a project the legacy admin already decomposed into `_comm_*` jobs is
 * already on the Day Sheet, so this emits nothing for it.
 *
 * `total: 0` is deliberate and load-bearing. A commercial project bills ONCE
 * for the whole job; there is no per-day dollar to show, and a stop that
 * carried the contract value would multiply the project by its own day count
 * on any surface that sums a day's stops. `projectValue` carries the figure for
 * anything that wants to print it as context.
 *
 * @param {object[]} commercialJobs
 * @param {object[]} jobs
 * @param {string} iso `YYYY-MM-DD`
 * @param {number} [maxSpanDays] span cap, mirroring Calendar's 60-day guard
 *   against a malformed scheduleEnd building a multi-thousand-entry projection.
 */
export function commercialDayStops(commercialJobs, jobs, iso, maxSpanDays = 60) {
  if (!iso) return [];
  const blocks = commercialDayBlocks(jobs);
  const out = [];
  for (const cj of (commercialJobs || [])) {
    if (!cj?.scheduleStart) continue;
    const stage = String(cj.stage || cj.status || '').toLowerCase();
    if (stage === 'cancelled' || stage === 'lead') continue;
    if ((blocks.get(String(cj.id)) || []).length > 0) continue;  // already dispatched
    const start = cj.scheduleStart;
    const end = cj.scheduleEnd || cj.scheduleStart;
    if (iso < start || iso > end) continue;
    const span = daySpan(start, end);
    if (span > maxSpanDays) continue;
    const dayN = daySpan(start, iso);
    const crew = [...(cj.assignedCleaners || []), ...(cj.crew || [])].filter(Boolean);
    out.push({
      id: commPrefix(cj.id) + 'day_' + iso,
      _synthetic: 'commercial-day',
      commercialId: cj.id,
      date: iso,
      time: '',
      client: commercialName(cj),
      clientId: cj.clientId ?? null,
      address: cj.siteAddress || '',
      service: span > 1 ? `Commercial · day ${dayN} of ${span}` : 'Commercial project',
      status: String(cj.stage || cj.status || 'scheduled').toLowerCase(),
      cleaner: crew[0] || '',
      crew,
      // See the note above — a commercial stop carries no per-day dollar.
      total: 0,
      projectValue: commercialBoardValue(cj),
      notes: cj.notes || ''
    });
  }
  return out;
}

/** Projects on site on `iso`, counting BOTH the day blocks that already exist
 *  and the projected stops — the honest "is anything commercial on today?".
 *  Returns `{ projects, stops, blocks }`. */
export function commercialOnSite(commercialJobs, jobs, iso) {
  const stops = commercialDayStops(commercialJobs, jobs, iso);
  const realBlocks = (jobs || []).filter(
    j => typeof j?.id === 'string' && j.id.startsWith(COMM_JOB_PREFIX) && j.date === iso
  );
  const ids = new Set(stops.map(s => String(s.commercialId)));
  for (const b of realBlocks) ids.add(b.id.slice(COMM_JOB_PREFIX.length).split('_')[0]);
  return { projects: ids.size, stops, blocks: realBlocks };
}

// ─── local helpers ────────────────────────────────────────────────────────
function round2(n) { return Math.round(n * 100) / 100; }

/** `YYYY-MM-DD` out of an ISO timestamp, or '' — never a Date-parsed guess. */
function isoOf(ts) {
  const s = String(ts || '');
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '';
}

/** Inclusive day count between two ISO dates. Noon anchors dodge DST. */
function daySpan(start, end) {
  if (!start) return 0;
  const s = new Date(start + 'T12:00:00').getTime();
  const e = new Date((end || start) + 'T12:00:00').getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
  return Math.round((e - s) / 86_400_000) + 1;
}
