// ─── Per-crew-member STATEMENT ──────────────────────────────────────────
// The T4A-season answer to "what did I actually pay Duk this year" — a
// period statement (jobs worked, earned, cash collected, extras, payouts,
// net) that can be read on screen or exported as CSV.
//
// THIS MODULE DOES NO MONEY MATH. Every dollar it reports is produced by
// lib/pay.js:
//
//   • the headline scalars come straight off computePayStats() — the same
//     call Crew, MyPay, CleanerDrill and the payout modal already make, so
//     a statement can never disagree with the screen it was exported from;
//   • the per-row line items use jobCut() / extraSignedAmount() / the raw
//     payout amount, and are filtered with the SAME predicates
//     computePayStats uses internally (isMyJob, jobsAfterCutoff, the
//     post-cutoff extras/payouts filter, the cashCollectedBy predicate) so
//     each section's rows sum to the summary line above it.
//
// The only thing this file adds is a DATE WINDOW: it scopes the store
// arrays to [from, to] and hands them to computePayStats. Because the
// helper takes jobs/extras/payouts as arguments, a period statement runs
// through the identical code path a lifetime statement does.
//
// If a figure here looks wrong, the bug is in pay.js or in the data —
// never in this file.

import {
  hourlyRateFor,
  computePayStats,
  computeSalesStats,
  jobCut,
  salesCut,
  salesAttribution,
  isJobDone,
  isJobPaid,
  isMyJob,
  jobsAfterCutoff,
  normCleaner,
  extraCleanerOf,
  payoutCleanerOf,
  extraSignedAmount,
  isDataLossExtra,
  pctForCleaner,
  salesPctFor,
  isSalesPerson
} from './pay.js';
// Identity seam (lib/business.js — a LEAF: it imports only format.js, and
// nothing in this module's other imports touches it, so this edge is acyclic).
//
// TWO NAMES, TWO CLASSES, and this file needs both:
//   • the STATEMENT HEADER names the SOFTWARE (class P) — a crew member reading
//     "what did I earn" is looking at a product surface, not a customer
//     document, and the export is internal to the crew.
//   • the FILENAME carries the OPERATOR'S wordmark (class O-ish) — it lands in
//     a downloads folder beside every other company's paperwork, so "CWC-…"
//     has to become that crew's mark, not ours.
// `currency` is the regional default, resolved for the same reason a US crew's
// statement should not assert CAD.
import { productName, shortName, currency } from './business.js';

// ─── Period presets ─────────────────────────────────────────────────────
// 'all' resolves to an OPEN window (from: '', to: '') on purpose: with no
// bounds the scoping filter becomes the identity function, so an all-time
// statement is byte-for-byte the same computePayStats call the Crew page
// makes. Bounded windows drop undated records (they can't be attributed to
// a period) — the statement reports that count rather than losing it
// silently.
export const STATEMENT_PERIODS = [
  { key: 'ytd', label: 'This year' },
  { key: 'ly',  label: 'Last year' },
  { key: 'q',   label: 'This quarter' },
  { key: 'd30', label: 'Last 30 days' },
  { key: 'all', label: 'All time' }
];

const pad2 = (n) => String(n).padStart(2, '0');

function shiftDays(iso, delta) {
  const d = new Date(String(iso) + 'T12:00:00');
  if (isNaN(d.getTime())) return iso;
  d.setDate(d.getDate() + delta);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

/**
 * Turn a preset key into a concrete window.
 * @param {string} key One of STATEMENT_PERIODS' keys, or 'custom'.
 * @param {string} todayIso 'YYYY-MM-DD' anchor.
 * @param {{from?: string, to?: string}} [custom] Used when key === 'custom'.
 * @returns {{key: string, label: string, from: string, to: string}}
 */
export function resolvePeriod(key, todayIso, custom = {}) {
  const today = String(todayIso || '').slice(0, 10);
  const year  = Number(today.slice(0, 4)) || new Date().getFullYear();
  const month = Number(today.slice(5, 7)) || 1;

  if (key === 'custom') {
    const from = String(custom.from || '');
    const to   = String(custom.to || '');
    return {
      key: 'custom',
      label: from && to ? from + ' → ' + to : from ? 'from ' + from : to ? 'up to ' + to : 'All time',
      from,
      to
    };
  }
  if (key === 'ly') {
    const y = year - 1;
    return { key, label: String(y), from: y + '-01-01', to: y + '-12-31' };
  }
  if (key === 'q') {
    const qIdx  = Math.floor((month - 1) / 3);
    const start = qIdx * 3 + 1;
    return { key, label: 'Q' + (qIdx + 1) + ' ' + year, from: year + '-' + pad2(start) + '-01', to: today };
  }
  if (key === 'd30') {
    return { key, label: 'Last 30 days', from: shiftDays(today, -29), to: today };
  }
  if (key === 'all') {
    return { key, label: 'All time', from: '', to: '' };
  }
  return { key: 'ytd', label: String(year), from: year + '-01-01', to: today };
}

// An unbounded window is the identity filter — see the note above.
function makeInWindow(from, to) {
  if (!from && !to) return () => true;
  return (iso) => {
    const d = String(iso || '');
    if (!d) return false;                       // undated can't be placed
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
  };
}

// ─── Statement context — the work every person in a batch used to redo ───
//
// buildStatement() is called ONCE PER CREW MEMBER. Four of the things it did
// depend only on the WINDOW, not on the person:
//
//   • scoping jobs / extras / payouts to [from, to]
//   • building the clientId → client lookup map
//   • pre-selecting the undated records a bounded window has to report
//
// On the Crew page that is six people × three full-array window filters × a
// full clients walk — the same six answers, computed six times, on every
// store snapshot. The context computes them ONCE and every person reads it.
//
// NOTHING HERE IS MONEY. It is date filtering and a Map. The per-person
// arithmetic still runs per person, through the same computePayStats /
// computeSalesStats calls, on arrays with the identical members in the
// identical order — so no figure can move.

const EMPTY = Object.freeze([]);

// Small identity-keyed ring. store.svelte.js replaces store.jobs (and the
// sibling arrays) wholesale on every write rather than mutating in place, so
// reference identity is a sound cache key — the same reasoning store's own
// _scopeMemo runs on. Holding a few windows means flipping the period chips
// back and forth (This year → Last year → This year) re-scopes nothing.
// A miss is never wrong, only slower.
const CTX_CACHE = [];
const CTX_CACHE_MAX = 4;

function sameSource(a, b) {
  return a.jobs === b.jobs && a.extras === b.extras && a.payouts === b.payouts
      && a.clients === b.clients && a.from === b.from && a.to === b.to;
}

/**
 * The window-scoped view of the store that a batch of statements shares.
 *
 * @param {object}   o
 * @param {object[]} [o.jobs] / [o.extras] / [o.payouts] / [o.clients] Store arrays.
 * @param {object}   [o.period]  A resolvePeriod() result.
 * @param {string}   [o.todayIso]
 * @returns {object} Opaque context — hand it straight to buildStatement().
 */
export function makeStatementContext({
  jobs = EMPTY, extras = EMPTY, payouts = EMPTY, clients = EMPTY,
  period, todayIso = ''
}) {
  const per = period || resolvePeriod('ytd', todayIso);
  const src = {
    jobs: jobs || EMPTY, extras: extras || EMPTY,
    payouts: payouts || EMPTY, clients: clients || EMPTY,
    from: per.from || '', to: per.to || ''
  };
  for (const c of CTX_CACHE) if (sameSource(c.src, src)) return c;

  const bounded = !!(src.from || src.to);
  const inWindow = makeInWindow(per.from, per.to);
  // Unbounded means the filter is the identity function, so the source array
  // IS the scoped array — same members, same order. Reusing it instead of
  // copying is what makes an All-time roster cheap. Nothing downstream
  // mutates these (every sort goes through .slice() first).
  const ctx = {
    src,
    period: per,
    bounded,
    periodJobs:    bounded ? src.jobs.filter(j => inWindow(j?.date))    : src.jobs,
    periodExtras:  bounded ? src.extras.filter(e => inWindow(e?.date))  : src.extras,
    periodPayouts: bounded ? src.payouts.filter(p => inWindow(p?.date)) : src.payouts,
    // Last-wins on a duplicate id, byte-identical to the per-person
    // `new Map(clients.map(...))` this replaces.
    clientById: new Map(src.clients.map(c => [c.id, c])),
    // Only a bounded window drops undated records, so only a bounded window
    // has to count them. Pre-select on the date test alone (which was already
    // the first predicate); the person test still runs per person.
    undatedJobs:    bounded ? src.jobs.filter(j => !j?.date)    : EMPTY,
    undatedExtras:  bounded ? src.extras.filter(e => !e?.date)  : EMPTY,
    undatedPayouts: bounded ? src.payouts.filter(p => !p?.date) : EMPTY
  };

  CTX_CACHE.unshift(ctx);
  if (CTX_CACHE.length > CTX_CACHE_MAX) CTX_CACHE.length = CTX_CACHE_MAX;
  return ctx;
}

// A caller-supplied ctx is only honoured when it was built from the very
// arrays and window this call is asking about. O(1), and it makes a stale or
// mismatched context impossible rather than merely unlikely.
function resolveCtx(ctx, jobs, extras, payouts, clients, per) {
  if (ctx && ctx.src && sameSource(ctx.src, {
    jobs: jobs || EMPTY, extras: extras || EMPTY,
    payouts: payouts || EMPTY, clients: clients || EMPTY,
    from: per.from || '', to: per.to || ''
  })) return ctx;
  return makeStatementContext({ jobs, extras, payouts, clients, period: per });
}

/**
 * Build a full statement for ONE crew member over a date window.
 *
 * @param {object}   o
 * @param {object[]} o.jobs      store.jobs — passed WHOLE (unscoped by person);
 *                               computePayStats filters by cleaner internally,
 *                               and cash-collected needs jobs assigned to others.
 * @param {object[]} [o.extras]  store.cleanerExtras.
 * @param {object[]} [o.payouts] store.payoutRecords.
 * @param {object[]} [o.clients] store.clients — name lookup for the line items.
 * @param {string}   o.cleanerKey Crew key/alias; folded via normCleaner.
 * @param {string}   [o.label]   Display name; defaults to a capitalised key.
 * @param {object}   o.period    A resolvePeriod() result.
 * @param {string}   [o.todayIso] Stamped on the export as "generated".
 * @param {object}   [o.ctx]     A makeStatementContext() result. Supply it when
 *   building a WHOLE ROSTER so the window scoping runs once instead of once
 *   per person; it is validated against the arrays passed here and rebuilt if
 *   it does not match. Omitting it is always correct — the context is
 *   memoised on array identity, so a batch still shares one.
 * @returns {object} { key, label, period, ratePct, stats, jobRows, cashRows,
 *   extraRows, payoutRows, counts, undated } — `stats` is the untouched
 *   computePayStats return; every row list sums to its matching stats field.
 */
export function buildStatement({
  jobs = [],
  extras = [],
  payouts = [],
  clients = [],
  cleanerKey,
  label = '',
  period,
  todayIso = '',
  ctx = null
}) {
  const key = normCleaner(cleanerKey);
  const per = period || resolvePeriod('ytd', todayIso);

  // ── The window-scoped source arrays, shared across the batch. ──
  const c0 = resolveCtx(ctx, jobs, extras, payouts, clients, per);
  const { periodJobs, periodExtras, periodPayouts, clientById } = c0;

  // THE money call. Identical helper, identical arguments shape, just a
  // narrower slice of the data. Every scalar below is read off this.
  const stats = computePayStats(periodJobs, key, periodExtras, periodPayouts);
  const cutoff = stats.cutoffDate || null;

  const nameOf = (j) => {
    const c = clientById.get(j?.clientId);
    return c?.name || j?.clientName || j?.client || 'Unknown';
  };

  // ── Job rows — the receipts behind lifetimeEarned / readyToPayOut /
  //    owedNow. Same filter chain computePayStats runs: mine → post-cutoff
  //    → done. Sum of `earned` === stats.lifetimeEarned. ──
  const mine = jobsAfterCutoff((periodJobs || []).filter(j => isMyJob(j, key)), cutoff);
  const jobRows = mine
    .filter(isJobDone)
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    .map(j => {
      const gross  = Number(j.total) || 0;
      const earned = jobCut(j);
      // Effective rate, not the table rate: jobCut may honour a flat
      // `cleanerPayoutOverride` (Northern Touch) or a done-time snapshot.
      // Reporting cut ÷ gross keeps the CSV honest about what was applied.
      const flat = j?.cleanerPayoutOverride != null;
      return {
        id: j.id,
        date: j.date || '',
        client: nameOf(j),
        service: j.service || '',
        gross,
        earned,
        effRate: gross ? earned / gross : 0,
        flat,
        clientPaid: isJobPaid(j),
        payMethod: j.payMethod || '',
        cashCollector: j.cashCollector || ''
      };
    });

  // ── Cash rows — mirrors pay.js cashCollectedBy() exactly (done + cash +
  //    this person held it), over the same post-cutoff window the helper
  //    uses. Sum of `gross` === stats.cashCollected. ──
  const cashRows = jobsAfterCutoff(periodJobs, cutoff)
    .filter(isJobDone)
    .filter(j => String(j.payMethod || '').toLowerCase() === 'cash')
    .filter(j => normCleaner(j.cashCollector) === key)
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    .map(j => ({
      id: j.id,
      date: j.date || '',
      client: nameOf(j),
      gross: Number(j.total) || 0,
      assignedTo: j.cleaner || '',
      mine: normCleaner(j.cleaner) === key
    }));

  // ── Extras — same person + post-cutoff filter computePayStats applies.
  //    Sum of `amount` === stats.extrasTotal. ──
  const extraRows = (periodExtras || [])
    .filter(e => normCleaner(extraCleanerOf(e)) === key)
    .filter(e => !cutoff || !e.date || String(e.date) >= cutoff)
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    .map(e => ({
      id: e.id,
      date: e.date || '',
      opening: isDataLossExtra(e),
      kind: isDataLossExtra(e) ? 'Opening balance' : (e.type === 'deduct' ? 'Deduction' : 'Bonus'),
      note: e.note || e.notes || e.label || '',
      amount: extraSignedAmount(e)
    }));

  // ── Payouts — same filter. Sum of `amount` === stats.paidOut. ──
  const payoutRows = (periodPayouts || [])
    .filter(p => normCleaner(payoutCleanerOf(p)) === key)
    .filter(p => !cutoff || !p.date || String(p.date) >= cutoff)
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    .map(p => ({
      id: p.id,
      date: p.date || '',
      method: p.method || 'payout',
      note: p.note || p.notes || '',
      amount: Number(p.amount) || 0
    }));

  // Bounded windows drop undated records. Count them so the statement can
  // say so out loud instead of quietly under-reporting. The `!date` half of
  // each test is the context's pre-selection (it was already the first
  // predicate); only the person test is left to run per person.
  const undated = c0.bounded
    ? {
        jobs: c0.undatedJobs.filter(j => isMyJob(j, key) && isJobDone(j)).length,
        extras: c0.undatedExtras.filter(e => normCleaner(extraCleanerOf(e)) === key).length,
        payouts: c0.undatedPayouts.filter(p => normCleaner(payoutCleanerOf(p)) === key).length
      }
    : { jobs: 0, extras: 0, payouts: 0 };

  // Gross value of the COMPLETED work listed above. Deliberately not
  // stats.grossRevenue — that one spans every scoped job including future
  // bookings, so putting it on a pay statement would show a "gross" the
  // JOBS table below can never add up to. This is a display total of rows
  // already derived above, not a second derivation.
  const grossDone = jobRows.reduce((t, r) => t + r.gross, 0);

  const ratePct = pctForCleaner(key);
  // Paid by the hour: the statement says so, not a percentage they never get.
  const hourly = hourlyRateFor(key);
  return {
    kind: 'cleaner',
    key,
    label: label || (key ? key.charAt(0).toUpperCase() + key.slice(1) : ''),
    period: per,
    todayIso: String(todayIso || '').slice(0, 10),
    ratePct,
    rateLabel: hourly > 0 ? `$${hourly.toFixed(2)} an hour` : Math.round(ratePct * 100) + '% of job total',
    stats,
    grossDone,
    jobRows,
    cashRows,
    extraRows,
    payoutRows,
    counts: {
      jobs: jobRows.length,
      paidJobs: jobRows.filter(r => r.clientPaid).length,
      cash: cashRows.length,
      extras: extraRows.length,
      payouts: payoutRows.length
    },
    undated
  };
}

/**
 * The salesperson analogue. Same window-scoping trick, but through
 * computeSalesStats() — the commission model — because a salesperson earns
 * on jobs they SOLD (j.soldBy), not jobs they worked.
 *
 * `scope: 'lt'` is deliberate: lifetime scope disables the helper's own
 * current-year filter so the date window applied here is the ONLY scoping,
 * exactly mirroring how buildStatement() narrows computePayStats.
 *
 * Returns the same shape buildStatement() does, so statementCsv() /
 * rosterCsv() / statementText() serve both without branching.
 *
 * @param {object} o Same arguments as buildStatement().
 * @returns {object}
 */
export function buildSalesStatement({
  jobs = [],
  extras = [],
  payouts = [],
  clients = [],
  cleanerKey,
  label = '',
  period,
  todayIso = '',
  ctx = null
}) {
  const key = normCleaner(cleanerKey);
  const per = period || resolvePeriod('ytd', todayIso);
  const today = String(todayIso || '').slice(0, 10);

  // Same shared window scoping the cleaner statements read — one context
  // serves the whole roster, cleaners and sales alike.
  const c0 = resolveCtx(ctx, jobs, extras, payouts, clients, per);
  const { periodJobs, periodExtras, periodPayouts, clientById } = c0;

  const raw = computeSalesStats(periodJobs, key, periodExtras, periodPayouts, { scope: 'lt', today });

  const nameOf = (j) => {
    const c = clientById.get(j?.clientId);
    return c?.name || j?.clientName || j?.client || 'Unknown';
  };
  const byDate = (a, b) => String(a.date || '').localeCompare(String(b.date || ''));

  // Re-shaped onto the cleaner statement's field names so one CSV writer
  // covers both. Values are untouched helper output.
  const stats = {
    lifetimeEarned: raw.commissionLifetime,
    readyToPayOut:  raw.commissionPaid,
    owedNow:        raw.commissionOwed,
    cashCollected:  raw.cashCollected,
    extrasTotal:    raw.extrasTotal,
    paidOut:        raw.paidOut,
    netOwed:        raw.netOwed,
    grossRevenue:   raw.soldRev,
    doneCount:      raw.doneJobs.length,
    paidCount:      raw.doneJobs.filter(isJobPaid).length,
    owedCount:      raw.doneJobs.filter(j => !isJobPaid(j)).length,
    jobsCount:      raw.scopedAllJobs.length,
    cutoffDate:     raw.cutoffDate
  };

  const jobRows = raw.doneJobs.slice().sort(byDate).map(j => {
    const gross  = Number(j.total) || 0;
    const earned = salesCut(j);
    return {
      id: j.id,
      date: j.date || '',
      client: nameOf(j),
      service: (salesAttribution(j.soldBy)?.channel || '') + (j.service ? ' · ' + j.service : ''),
      gross,
      earned,
      effRate: gross ? earned / gross : 0,
      flat: false,
      clientPaid: isJobPaid(j),
      payMethod: j.payMethod || '',
      cashCollector: j.cashCollector || ''
    };
  });

  const cashRows = raw.cashJobs.slice().sort(byDate).map(j => ({
    id: j.id,
    date: j.date || '',
    client: nameOf(j),
    gross: Number(j.total) || 0,
    assignedTo: j.cleaner || '',
    mine: normCleaner(j.cleaner) === key
  }));

  const extraRows = raw.myExtras.slice().sort(byDate).map(e => ({
    id: e.id,
    date: e.date || '',
    opening: isDataLossExtra(e),
    kind: isDataLossExtra(e) ? 'Opening balance' : (e.type === 'deduct' ? 'Deduction' : 'Bonus'),
    note: e.note || e.notes || e.label || '',
    amount: extraSignedAmount(e)
  }));

  const payoutRows = raw.myPayouts.slice().sort(byDate).map(p => ({
    id: p.id,
    date: p.date || '',
    method: p.method || 'payout',
    note: p.note || p.notes || '',
    amount: Number(p.amount) || 0
  }));

  const undated = c0.bounded
    ? {
        jobs: c0.undatedJobs.filter(j => salesAttribution(j?.soldBy)?.person === key && isJobDone(j)).length,
        extras: c0.undatedExtras.filter(e => normCleaner(extraCleanerOf(e)) === key).length,
        payouts: c0.undatedPayouts.filter(p => normCleaner(payoutCleanerOf(p)) === key).length
      }
    : { jobs: 0, extras: 0, payouts: 0 };

  // ACTIVE rates (owner override over compiled) via the same salesPctFor
  // the commission dollars run through — so the "Pay rate" line in the CSV
  // states the rate the statement's own math is paying, not a stale
  // compiled constant. Per-row effRate still reports what each job actually
  // applied (snapshots included).
  const onlineRate = salesPctFor(key, 'online');
  const directRate = salesPctFor(key, 'direct');
  return {
    kind: 'sales',
    key,
    label: label || (key ? key.charAt(0).toUpperCase() + key.slice(1) : ''),
    period: per,
    todayIso: today,
    ratePct: 0,
    rateLabel: isSalesPerson(key)
      ? Math.round(onlineRate * 100) + '% online / ' + Math.round(directRate * 100) + '% direct'
      : 'commission',
    stats,
    grossDone: jobRows.reduce((t, r) => t + r.gross, 0),
    jobRows,
    cashRows,
    extraRows,
    payoutRows,
    channel: {
      onlineCut: raw.onlineCut, directCut: raw.directCut,
      onlineCount: raw.onlineCount, directCount: raw.directCount
    },
    counts: {
      jobs: jobRows.length,
      paidJobs: jobRows.filter(r => r.clientPaid).length,
      cash: cashRows.length,
      extras: extraRows.length,
      payouts: payoutRows.length
    },
    undated
  };
}

// ─── CSV ────────────────────────────────────────────────────────────────
// Amounts are written as bare numbers (no $, no thousands separators) so a
// spreadsheet can sum the column. Sign convention matches the pay equation:
// money flowing TO the crew member is positive, money already in their
// hands (cash kept, payouts made) is negative, and the four SUMMARY terms
// literally add up to NET OWED.

const BOM = String.fromCharCode(0xFEFF);

/**
 * The operator's wordmark, reduced to something a filesystem accepts.
 *
 * Same slugging the crew member's own name already gets in
 * statementFilename() — a wordmark with a space, an ampersand or an accent in
 * it must not be able to produce a download the OS refuses or the browser
 * silently renames. Falls back to 'crew' rather than to an empty prefix, so the
 * file can never be named "-statement-…".
 *
 * shortName() is 'CWC' today → every filename is byte-for-byte what it was.
 */
function fileTag() {
  const slug = String(shortName() || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'crew';
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvRow(cells) { return cells.map(csvCell).join(','); }
const n2  = (v) => (Math.round((Number(v) || 0) * 100) / 100).toFixed(2);
const pct = (v) => (Math.round((Number(v) || 0) * 1000) / 10) + '%';

/**
 * Render a buildStatement() result as CSV text.
 * @param {object} st A buildStatement() return value.
 * @returns {string}
 */
export function statementCsv(st) {
  const s = st.stats;
  const L = [];
  const push = (...cells) => L.push(csvRow(cells));

  push(productName() + ' — crew pay statement');
  push('Crew member', st.label);
  // Every trade's crew, and every pay basis — "Cleaner — percentage of jobs
  // worked" was one trade's word and one way of paying.
  push('Paid as', st.kind === 'sales' ? 'Sales — commission on jobs sold' : 'Crew — ' + (/an hour/.test(st.rateLabel || '') ? 'paid by the hour' : 'a share of each job'));
  push('Period', st.period.label);
  push('From', st.period.from || 'beginning');
  push('To', st.period.to || st.todayIso || 'today');
  push('Pay rate', st.rateLabel);
  push('Settlement cutoff', s.cutoffDate || 'none');
  push('Generated', st.todayIso);
  push('Currency', currency());
  L.push('');

  push('SUMMARY');
  push('Line', 'Amount');
  push('Jobs worked (completed)', st.counts.jobs);
  push('Gross value of completed work', n2(st.grossDone));
  push('Earned on completed work', n2(s.lifetimeEarned));
  push('— awaiting client payment (not yet payable)', n2(s.owedNow));
  L.push('');
  push('Ready to pay out (client-paid work)', n2(s.readyToPayOut));
  push('Extras (bonuses less deductions)', n2(s.extrasTotal));
  push('Cash collected and kept', n2(-s.cashCollected));
  push('Already paid out', n2(-s.paidOut));
  push('NET OWED', n2(s.netOwed));
  if (st.channel) {
    L.push('');
    push('Online commission', n2(st.channel.onlineCut), st.channel.onlineCount + ' job(s)');
    push('Direct commission', n2(st.channel.directCut), st.channel.directCount + ' job(s)');
  }
  L.push('');

  push('JOBS');
  push('Date', 'Client', 'Service', 'Client paid', 'Gross', 'Rate applied', 'Earned', 'Pay method', 'Cash collector');
  for (const r of st.jobRows) {
    push(
      r.date, r.client, r.service,
      r.clientPaid ? 'yes' : 'no',
      n2(r.gross),
      r.flat ? 'flat rate' : pct(r.effRate),
      n2(r.earned),
      r.payMethod, r.cashCollector
    );
  }
  push('', '', '', 'Total', n2(st.grossDone), '', n2(s.lifetimeEarned), '', '');
  L.push('');

  push('CASH COLLECTED AND KEPT');
  push('Date', 'Client', 'Job total', 'Job assigned to');
  for (const r of st.cashRows) push(r.date, r.client, n2(r.gross), r.assignedTo);
  push('', 'Total', n2(s.cashCollected), '');
  L.push('');

  push('EXTRAS AND DEDUCTIONS');
  push('Date', 'Kind', 'Note', 'Amount');
  for (const r of st.extraRows) push(r.date, r.kind, r.note, n2(r.amount));
  push('', '', 'Total', n2(s.extrasTotal));
  L.push('');

  push('PAYOUTS RECEIVED');
  push('Date', 'Method', 'Note', 'Amount');
  for (const r of st.payoutRows) push(r.date, r.method, r.note, n2(r.amount));
  push('', '', 'Total', n2(s.paidOut));

  const skipped = st.undated.jobs + st.undated.extras + st.undated.payouts;
  if (skipped > 0 || s.cutoffDate) {
    L.push('');
    push('NOTES');
    if (s.cutoffDate) {
      push('Settlement cutoff', 'Work, cash and payouts dated before ' + s.cutoffDate + ' were settled by the pre-data-loss snapshot and are excluded.');
    }
    if (skipped > 0) {
      push('Undated records excluded', st.undated.jobs + ' job(s), ' + st.undated.extras + ' extra(s), ' + st.undated.payouts + ' payout(s) have no date and cannot be placed in a period.');
    }
  }

  return L.join('\r\n');
}

/**
 * Roster-wide CSV — one row per crew member for the same window. The
 * "what did I pay everybody this year" sheet.
 * @param {object[]} statements buildStatement() results.
 * @returns {string}
 */
export function rosterCsv(statements) {
  const list = statements || [];
  const L = [];
  const push = (...cells) => L.push(csvRow(cells));
  const per = list[0]?.period;

  push(productName() + ' — crew pay summary');
  push('Period', per?.label || '');
  push('From', per?.from || 'beginning');
  push('To', per?.to || list[0]?.todayIso || 'today');
  push('Generated', list[0]?.todayIso || '');
  L.push('');

  push('Crew member', 'Paid as', 'Rate', 'Jobs', 'Gross value of completed work', 'Earned',
       'Awaiting client payment', 'Ready to pay out', 'Extras', 'Cash kept', 'Paid out', 'Net owed');

  const tot = { gross: 0, earned: 0, ar: 0, ready: 0, extras: 0, cash: 0, paid: 0, net: 0, jobs: 0 };
  for (const st of list) {
    const s = st.stats;
    tot.jobs   += st.counts.jobs;
    tot.gross  += st.grossDone;
    tot.earned += s.lifetimeEarned;
    tot.ar     += s.owedNow;
    tot.ready  += s.readyToPayOut;
    tot.extras += s.extrasTotal;
    tot.cash   += s.cashCollected;
    tot.paid   += s.paidOut;
    tot.net    += s.netOwed;
    push(st.label, st.kind === 'sales' ? 'Sales' : 'Crew', st.rateLabel, st.counts.jobs,
         n2(st.grossDone), n2(s.lifetimeEarned), n2(s.owedNow), n2(s.readyToPayOut),
         n2(s.extrasTotal), n2(-s.cashCollected), n2(-s.paidOut), n2(s.netOwed));
  }
  push('TOTAL', '', '', tot.jobs, n2(tot.gross), n2(tot.earned), n2(tot.ar), n2(tot.ready),
       n2(tot.extras), n2(-tot.cash), n2(-tot.paid), n2(tot.net));

  return L.join('\r\n');
}

/** Safe, descriptive filename for a single-person statement. */
export function statementFilename(st) {
  const who  = String(st?.label || 'crew').replace(/[^A-Za-z0-9]+/g, '-');
  const p    = st?.period || {};
  const span = p.from || p.to ? (p.from || 'start') + '-to-' + (p.to || 'today') : 'all-time';
  return fileTag() + '-statement-' + who + '-' + span + '.csv';
}

/** Filename for the roster-wide summary. */
export function rosterFilename(statements) {
  const p = statements?.[0]?.period || {};
  const span = p.from || p.to ? (p.from || 'start') + '-to-' + (p.to || 'today') : 'all-time';
  return fileTag() + '-crew-pay-' + span + '.csv';
}

/**
 * Plain-text recap of a statement — short enough to paste into a text
 * message when a crew member asks "what am I at?".
 * @param {object} st buildStatement() result.
 * @param {(n: number) => string} money format.js money().
 */
export function statementText(st, money) {
  const s = st.stats;
  const out = [
    st.label + ' — ' + st.period.label,
    st.counts.jobs + ' job' + (st.counts.jobs === 1 ? '' : 's') + ' · ' + money(s.lifetimeEarned) + ' earned'
  ];
  if (s.owedNow > 0)       out.push(money(s.owedNow) + ' still waiting on client payment');
  if (s.extrasTotal !== 0) out.push((s.extrasTotal > 0 ? '+' : '−') + money(Math.abs(s.extrasTotal)) + ' extras');
  if (s.cashCollected > 0) out.push(money(s.cashCollected) + ' cash kept');
  if (s.paidOut > 0)       out.push(money(s.paidOut) + ' already paid out');
  out.push(s.netOwed >= 0
    ? 'Owed right now: ' + money(s.netOwed)
    : 'Holding ' + money(Math.abs(s.netOwed)) + ' more than earned');
  return out.join('\n');
}

/**
 * Hand a CSV string to the browser as a download. Prepends a BOM so Excel
 * opens it as UTF-8. Returns false when it can't run (SSR / blocked).
 */
export function downloadCsv(filename, text) {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  try {
    // BOM first so Excel opens the file as UTF-8 (client names carry accents).
    const blob = new Blob([BOM + String(text ?? '')], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 2000);
    return true;
  } catch (_) {
    return false;
  }
}
