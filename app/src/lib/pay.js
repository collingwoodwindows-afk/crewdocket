// Single source of truth for ALL pay derivation in the app.
// MyPay, Crew, OwnerDrill, and any drill that surfaces money to a person
// MUST go through these helpers so the math is consistent everywhere.

// invoiceDue lives in format.js (grand if stamped, else total + the document's
// own clamped HST rate). hstRateOf is that clamped per-document resolver —
// documentHstRate() below delegates to it, so this file, format.js and the
// public document chunk (which cannot import this file) share ONE
// implementation and cannot drift apart. Its fallback is the compiled 13%.
// format.js imports nothing, so this one-way dependency is cycle-free and lets
// the owner AR math reuse the exact same rule the share links render.
import { invoiceBalance, invoiceDue, hstRateOf } from './format.js';

// ─── Compiled pay tables ───
// Empty on purpose: every business sets its own rates (settings.pay, owner
// only). A crew member with no rate set falls back to DEFAULT_CLEANER_PCT.
//
//   settings.pay.cleanerPct         { [crewKey]: 0.30 }        share of job.total
//   settings.pay.salesPct           { [person]: { online, direct, commercial } }
//   settings.pay.contractorOwnerPct { [contractorId]: 0.60 }
//
// A job's `soldBy` is '<person>-<channel>' when a salesperson earns on it.
export const CLEANER_PCT = Object.freeze({});
export const SALES_PCT = Object.freeze({});
export const CONTRACTOR_OWNER_PCT = Object.freeze({});
export const DEFAULT_CLEANER_PCT = 0.30;

// ─── The owner ───
// Old records name the owner as 'Me (Owner)', 'Me' or 'Owner'; all of them
// mean whoever owns this business. The store sets the key from the team
// roster, so `normCleaner('owner')` and the owner's own name land on the same
// pay line.
let OWNER_KEY = 'owner';
const OWNER_ALIASES = new Set(['me (owner)', 'me', 'owner']);

export function setOwnerKey(key) {
  const k = String(key || '').toLowerCase().trim();
  const next = k && !OWNER_ALIASES.has(k) ? k : 'owner';
  if (next === OWNER_KEY) return;
  OWNER_KEY = next;
  clearPayMemo();
}

export function ownerKey() { return OWNER_KEY; }

/** True when this name is the business owner (any alias). */
export function isOwner(name) {
  return normCleaner(name) === OWNER_KEY;
}

// ═══════════════════════════════════════════════════════════════════════════
// SETTINGS READ-THROUGH — the late-bound resolver layer
// ═══════════════════════════════════════════════════════════════════════════
//
// Every rate above is still the DEFAULT. This layer lets the owner's saved
// override win, without this module ever importing the settings layer.
//
// WHY INJECTION AND NOT AN IMPORT. `settings.svelte.js` imports this module
// and reads STALE_LEAD_DAYS / SALES_PCT / CONTRACTOR_OWNER_PCT in its module
// body (they are the `default` fields of SETTINGS_SPECS). `store.svelte.js`
// likewise reads SALES_PCT at module eval. So `pay.js → settings.svelte.js`
// is a hard ESM cycle with a temporal dead zone: whichever module is entered
// first throws a ReferenceError on a const that has not initialised yet. It is
// not theoretical — it is the exact shape that breaks. Injection keeps pay.js
// a leaf and keeps the graph acyclic.
//
// WHY IT IS STILL REACTIVE. We install FUNCTIONS, not values. The installed
// `cleanerPct(name)` reads `store.settings` (which is `$state`) at CALL time,
// so a `$derived` that calls jobCut() registers the dependency during its own
// evaluation and re-runs the instant a rate changes. Pushing a plain NUMBER
// into a module-level variable is the trap — that has no reactive identity.
// Never do that here.
//
// FAILURE MODE IS ALWAYS "BEHAVE LIKE TODAY". Nothing installed, a resolver
// missing, a resolver that throws, a resolver that returns junk — every one of
// those paths falls back to the compiled constant below. A corrupt settings
// document cannot produce a wrong money number; the worst it can do is leave
// the app on its shipped behaviour.
//
// ─── WIRING (happens ONCE, EAGERLY, at app boot) ───────────────────────────
// LIVE IN src/main.js — installOwnerSettings(), awaited before mount():
//
//   import { installPayResolvers } from './pay.js';
//   installPayResolvers({
//     cleanerPct, salesTable, contractorOwnerPct,
//     staleLeadDays, overdueCadenceMultiplier, overdueMinDays,
//     maxPlausibleGapDays,
//     version: () => store.settings          // optional, enables memoisation
//   });
//
// main.js and NOT settings.svelte.js's own module scope, which is the obvious
// place and the wrong one: nothing imports settings.svelte.js eagerly, so the
// install would ride in on whichever lazy route chunk reached it first — in
// practice /settings. The owner would open the settings screen and the act of
// opening it would change what every other page pays.
//
// EAGERLY is load-bearing. If the install rides in on a lazily-loaded route
// chunk, the app boots reading compiled rates, then silently starts reading
// the owner's rates mid-session — and already-computed `$derived` values do
// NOT re-run, because nothing they track changed. That is a money number that
// flips for no visible reason. `payResolverStatus()` exists so a settings UI
// can detect the un-wired state and REFUSE TO SAVE rather than ship that —
// PaySettings.svelte reads it at instance init, which is only sound because
// the install is complete before the first component is constructed.
//
// THE PUBLIC SHARE BUNDLE DOES NOT INSTALL. main.js branches on `?share=`
// before it boots; the customer-facing root gets no resolvers, no settings
// module and no store. Nothing on that page derives a rate — it renders
// stamped documents — and the alternative is shipping the owner's pay table
// into a bundle anyone with a link can open.

const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);

/** A percentage is usable only as a real number in 0..1. */
function usablePct(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}
/** A day count is usable only as a real number ≥ 1. */
function usableDays(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1;
}
/** A cadence multiple is usable only as a real number ≥ 1. */
function usableMultiplier(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1;
}

// The compiled fallbacks, expressed as resolvers. Arrow bodies, so the consts
// declared further down this file are read at CALL time, not at module eval.
//
// `hasOwn` rather than a bare lookup: `CLEANER_PCT['constructor']` inherits
// Object.prototype.constructor, and the old `?? 0.30` handed that FUNCTION
// back as a pay rate (total × fn → NaN). No real crew name hits it, but a
// money lookup should not be able to walk the prototype chain at all.
const COMPILED = {
  cleanerPct(cleanerName) {
    const k = normCleaner(cleanerName);
    return hasOwn(CLEANER_PCT, k) && usablePct(CLEANER_PCT[k]) ? CLEANER_PCT[k] : DEFAULT_CLEANER_PCT;
  },
  salesTable: () => SALES_PCT,
  contractorOwnerPct(contractorId) {
    const k = String(contractorId || '').toLowerCase().trim();
    if (!hasOwn(CONTRACTOR_OWNER_PCT, k)) return null;
    return usablePct(CONTRACTOR_OWNER_PCT[k]) ? CONTRACTOR_OWNER_PCT[k] : null;
  },
  staleLeadDays:            () => STALE_LEAD_DAYS,
  overdueCadenceMultiplier: () => OVERDUE_CADENCE_MULTIPLIER,
  overdueMinDays:           () => OVERDUE_MIN_DAYS,
  maxPlausibleGapDays:      () => MAX_PLAUSIBLE_GAP_DAYS
};

/** The resolver names this module will consult. Order is the report order. */
export const PAY_RESOLVER_NAMES = Object.freeze([
  'cleanerPct',
  'salesTable',
  'contractorOwnerPct',
  'staleLeadDays',
  'overdueCadenceMultiplier',
  'overdueMinDays',
  'maxPlausibleGapDays'
]);

let INSTALLED = null;

// ── Memoisation ────────────────────────────────────────────────────────────
// A settings resolver is not cheap: it splits a dotted path, walks the
// manifest, coerces and range-checks. pctForCleaner runs once per job inside
// jobCut, and jobCut runs over the whole job list once per crew member on the
// Crew page — tens of thousands of calls per render pass. So results are
// cached against a VERSION TOKEN the installer supplies.
//
// `version()` must return the live settings object. store.svelte.js replaces
// that object wholesale on every write (both the optimistic patch and the
// snapshot apply), so its identity is a sound cache key — the same idiom
// store's own _scopeMemo uses against store.jobs.
//
// Two properties make this safe:
//   • version() is called on EVERY resolver call, so the `$state` read still
//     happens inside the caller's derivation and reactivity is untouched.
//   • if identity turns out to be unstable, every call misses and the cache
//     degrades to nothing. Slower, never wrong.
// Omitting `version` disables the cache entirely — also correct, also slower.
let MEMO_KEY = Symbol('pay-memo-unset');
const memoCleaner = new Map();
const memoContractor = new Map();
let memoSalesTable = null;
let memoThresholds = null;

function clearPayMemo() {
  MEMO_KEY = Symbol('pay-memo-reset');
  memoCleaner.clear();
  memoContractor.clear();
  memoSalesTable = null;
  memoThresholds = null;
}

/** @returns {boolean} true when a version token is available and in sync. */
function syncMemo() {
  const fn = INSTALLED && INSTALLED.version;
  if (typeof fn !== 'function') return false;
  let v;
  try { v = fn(); } catch { return false; }
  if (v !== MEMO_KEY) {
    MEMO_KEY = v;
    memoCleaner.clear();
    memoContractor.clear();
    memoSalesTable = null;
    memoThresholds = null;
  }
  return true;
}

/**
 * Install the settings read-through resolvers. Idempotent; call once at boot.
 * Pass null (or nothing) to go back to pure compiled behaviour.
 *
 * @param {object|null} resolvers Any object carrying some or all of
 *   PAY_RESOLVER_NAMES, plus an optional `version()`. Missing or broken
 *   entries fall back to the compiled constant, individually.
 * @returns {{installed: boolean, missing: string[]}}
 */
export function installPayResolvers(resolvers) {
  INSTALLED = (resolvers && typeof resolvers === 'object') ? resolvers : null;
  clearPayMemo();
  return payResolverStatus();
}

/** Restore pure compiled behaviour. Exists for tests and for a panic switch. */
export function resetPayResolvers() {
  return installPayResolvers(null);
}

/**
 * What is actually wired right now.
 *
 * A settings UI MUST check this before it offers to save a rate. `installed:
 * false` means the app is reading compiled constants everywhere, so a saved
 * override would show one number on the settings screen and a different number
 * on the Crew page — the exact silent-money-drift this whole layer exists to
 * prevent. Refuse the save and say so.
 *
 * @returns {{installed: boolean, missing: string[], memoised: boolean}}
 */
export function payResolverStatus() {
  const missing = PAY_RESOLVER_NAMES.filter(n => typeof (INSTALLED && INSTALLED[n]) !== 'function');
  return {
    installed: !!INSTALLED && missing.length === 0,
    missing,
    memoised: !!(INSTALLED && typeof INSTALLED.version === 'function')
  };
}

// There was a `payResolversInstalled()` boolean shorthand here. Nothing ever
// called it — main.js and the settings UI both read payResolverStatus(), which
// is the one that can also say WHICH resolver is missing. A second entry point
// that answers only "yes/no" invites a caller to save a rate without being
// able to name what is unwired, which is the failure this layer exists to
// prevent. Removed 2026-08-02; use payResolverStatus().installed.

/** Call an installed resolver defensively; undefined on any failure. */
function callResolver(name, ...args) {
  const fn = INSTALLED && INSTALLED[name];
  if (typeof fn !== 'function') return undefined;
  try { return fn(...args); } catch { return undefined; }
}

/**
 * The merged commission table (override over compiled), or the compiled table
 * when nothing is installed. Never null, always a plain object.
 */
function activeSalesTable() {
  if (typeof (INSTALLED && INSTALLED.salesTable) !== 'function') return SALES_PCT;
  const memo = syncMemo();
  if (memo && memoSalesTable) return memoSalesTable;
  const t = callResolver('salesTable');
  const out = (t && typeof t === 'object' && !Array.isArray(t)) ? t : SALES_PCT;
  if (memo) memoSalesTable = out;
  return out;
}

/** The commission table in force: { [person]: { [channel]: pct } }. */
export function salesTable() {
  return activeSalesTable();
}

/**
 * The four cadence thresholds in force right now. Each one falls back
 * independently, so one bad value cannot drag the other three down.
 * @returns {{staleLeadDays:number, overdueCadenceMultiplier:number,
 *            overdueMinDays:number, maxPlausibleGapDays:number}}
 */
export function activeThresholds() {
  if (!INSTALLED) {
    return {
      staleLeadDays: STALE_LEAD_DAYS,
      overdueCadenceMultiplier: OVERDUE_CADENCE_MULTIPLIER,
      overdueMinDays: OVERDUE_MIN_DAYS,
      maxPlausibleGapDays: MAX_PLAUSIBLE_GAP_DAYS
    };
  }
  const memo = syncMemo();
  if (memo && memoThresholds) return memoThresholds;
  const pick = (name, guard, fallback) => {
    const v = callResolver(name);
    return guard(v) ? v : fallback;
  };
  const out = {
    staleLeadDays:            pick('staleLeadDays', usableDays, STALE_LEAD_DAYS),
    overdueCadenceMultiplier: pick('overdueCadenceMultiplier', usableMultiplier, OVERDUE_CADENCE_MULTIPLIER),
    overdueMinDays:           pick('overdueMinDays', usableDays, OVERDUE_MIN_DAYS),
    maxPlausibleGapDays:      pick('maxPlausibleGapDays', usableDays, MAX_PLAUSIBLE_GAP_DAYS)
  };
  if (memo) memoThresholds = out;
  return out;
}

/**
 * The share of a contractor sub-job that is the owner's revenue.
 *
 * null means "not a contractor" — ownerRevenue() branches on that to mean
 * "normal job, keep the full total". Do NOT return 0 or 1 for an unknown id.
 *
 * @param {string} contractorId e.g. 'dazzle'
 * @returns {number|null} 0..1, or null when this id is not a contractor.
 */
export function contractorOwnerPctFor(contractorId) {
  const k = String(contractorId || '').toLowerCase().trim();
  if (!k) return null;
  if (typeof (INSTALLED && INSTALLED.contractorOwnerPct) !== 'function') {
    return COMPILED.contractorOwnerPct(k);
  }
  const memo = syncMemo();
  if (memo && memoContractor.has(k)) return memoContractor.get(k);
  const v = callResolver('contractorOwnerPct', k);
  const out = usablePct(v) ? v : COMPILED.contractorOwnerPct(k);
  if (memo) memoContractor.set(k, out);
  return out;
}

/**
 * Sam's collectible revenue from a single job — what actually lands in the
 * business, NOT the list price the customer/contractor sees.
 *
 * For a normal residential job that's the full `j.total`. For a contractor
 * sub-job (job.contractorId set) it's total × the contractor's take pct, so a
 * $200 Dazzle house contributes the $120 Sam invoices, not $200.
 *
 * Used by every owner-grade revenue/profit number (computeOwnerStats,
 * weeklyOwnerRevenue, weeklyOwnerProfit, contractors.rollupBatch). Pure —
 * safe inside $derived.
 *
 * @param {object} j Job record.
 * @returns {number} Dollars, rounded to cents on the contractor path.
 */
export function ownerRevenue(j) {
  const total = Number(j?.total) || 0;
  if (!total) return 0;
  const cid = String(j?.contractorId || '').toLowerCase().trim();
  if (cid) {
    // NOT frozen anywhere: no job carries a `contractorPctApplied` stamp, so
    // this is recomputed live for the whole history of a contractor. Changing
    // the split rewrites past revenue and profit. See contractorSplitImpact().
    const pct = contractorOwnerPctFor(cid);
    if (pct != null) return Math.round(total * pct * 100) / 100;
  }
  return total;
}

const norm = (s) => String(s || '').toLowerCase().trim();

// Hoisted out of salesAttribution. A regex literal in a function body
// allocates a fresh RegExp every time the literal is evaluated, and
// salesAttribution runs once per job per sales derivation (and again per job
// inside isMyJob) — that was thousands of throwaway RegExp objects per render
// on the Crew page. No /g flag here, so there is no lastIndex state to leak
// between calls; the match result is byte-identical.
const SOLD_BY_RE = /^([a-z]+)-([a-z]+)$/;

/**
 * Commission rate (0..1) for whoever DID the work on a job.
 *
 * Reads the compiled-in CLEANER_PCT table. Sam answers to three aliases in
 * the legacy data ('Me (Owner)' / 'Me' / 'Owner') — all fold to his rate.
 * Unknown names fall back to 0.30 rather than 0, so a job assigned to a crew
 * member who isn't in the table still accrues a plausible payout instead of
 * silently reading as free labour.
 *
 * Reads the owner's saved rate first (installPayResolvers), then the compiled
 * CLEANER_PCT table. With no settings saved the two are the same number.
 * Historical jobs are unaffected either way, because markJobDone snapshots
 * `cleanerPctApplied` + `cleanerPayout` at completion time — with the two
 * exceptions jobCut() documents and cleanerRateImpact() enumerates.
 *
 * @param {string} cleanerName Raw `job.cleaner` value, any casing.
 * @returns {number} Fraction of job.total, e.g. 0.30.
 */
export function pctForCleaner(cleanerName) {
  if (typeof (INSTALLED && INSTALLED.cleanerPct) !== 'function') {
    return COMPILED.cleanerPct(cleanerName);
  }
  const memo = syncMemo();
  const k = normCleaner(cleanerName);
  if (memo && memoCleaner.has(k)) return memoCleaner.get(k);
  const v = callResolver('cleanerPct', cleanerName);
  // A resolver that returns anything but a real 0..1 fraction is treated as
  // absent. Nothing outside this guard is allowed to become a pay rate.
  const out = usablePct(v) ? v : COMPILED.cleanerPct(cleanerName);
  if (memo) memoCleaner.set(k, out);
  return out;
}

// Parse a job's soldBy field into a sales attribution. Returns
// { person, channel } or null if no sales commission applies.
//
// STRICT: only fully-qualified `<person>-<channel>` values count.
//   'ian-online' → { person: 'ian', channel: 'online' }
//   'ian-direct' → { person: 'ian', channel: 'direct' }
//   'ian'        → null  (ambiguous — Sam needs to pick a channel explicitly)
//   '' / 'sam'   → null
//   anything else → null
//
// Matches the legacy admin app's behavior exactly (`j.soldBy === 'ian-direct'`
// / `j.soldBy === 'ian-online'`). Without this strictness, legacy jobs that
// were tagged 'ian' (no suffix) silently got 40% commission as "direct",
// inflating Ian's payout. Fix lands all of those at $0 until Sam picks
// online vs direct explicitly.
// Membership is tested against the MERGED table (override over compiled), so a
// salesperson the owner adds in settings starts attributing without a redeploy.
// With no settings saved the merged table IS SALES_PCT, so today's answers are
// unchanged.
//
// Two hardenings, both no-ops against the current data:
//   • `hasOwn` instead of a bare lookup — `SALES_PCT['constructor']` inherits
//     Object.prototype.constructor, and `soldBy: 'constructor-name'` used to
//     come back as a real attribution off the prototype chain.
//   • a rate of exactly 0 no longer erases the attribution. The old falsy test
//     meant a 0% rate made the job vanish from that person's sales view
//     entirely; 0% should mean "no commission", not "not their sale". No
//     compiled rate is 0, so nothing moves until the owner sets one.
export function salesAttribution(soldBy) {
  const k = norm(soldBy);
  if (!k) return null;
  const m = k.match(SOLD_BY_RE);
  if (!m) return null;                            // no channel suffix → ignore
  const person  = m[1];
  const channel = m[2];
  const table = activeSalesTable();
  if (!hasOwn(table, person)) return null;
  const row = table[person];
  if (!row || typeof row !== 'object' || !hasOwn(row, channel)) return null;
  if (!usablePct(row[channel])) return null;      // unknown/garbage → ignore
  return { person, channel };
}

/**
 * Commission rate for a person + channel, override over compiled.
 * Returns 0 when nothing applies — safe to multiply blindly.
 */
export function salesPctFor(person, channel) {
  const p = norm(person);
  const c = norm(channel);
  if (!p || !c) return 0;
  const table = activeSalesTable();
  const row = hasOwn(table, p) ? table[p] : null;
  const v = (row && typeof row === 'object' && hasOwn(row, c)) ? row[c] : undefined;
  if (usablePct(v)) return v;
  const crow = hasOwn(SALES_PCT, p) ? SALES_PCT[p] : null;
  const cv = (crow && hasOwn(crow, c)) ? crow[c] : undefined;
  return usablePct(cv) ? cv : 0;
}

/**
 * True when this key earns commission on at least one channel. The membership
 * gate computeSalesStats uses, widened from the compiled table to the merged
 * one so a salesperson added in settings gets a real commission view.
 */
export function isSalesPerson(key) {
  const k = normCleaner(key);
  if (!k) return false;
  const table = activeSalesTable();
  const row = hasOwn(table, k) ? table[k] : null;
  if (!row || typeof row !== 'object') return false;
  return Object.keys(row).some(c => usablePct(row[c]));
}

// Commission rate (0..1) for a job's salesperson. Returns 0 if no
// commission applies — safe to multiply blindly.
export function pctForSale(soldBy) {
  const a = salesAttribution(soldBy);
  if (!a) return 0;
  return salesPctFor(a.person, a.channel);
}

/**
 * Dollar sales commission earned on a single job.
 *
 * Prefers the `salesCommissionApplied` snapshot markJobDone stamps at
 * completion, so a later SALES_PCT change can't retro-shift historical pay.
 * Falls back to a live `total × pctForSale(soldBy)` calc for jobs that were
 * never snapshotted (legacy rows, jobs attributed after the fact).
 *
 * Returns 0 when no commission applies — safe to sum blindly.
 *
 * @param {object} job Job record.
 * @returns {number} Dollars owed to the salesperson for this job.
 */
export function salesCut(job) {
  // Owner-only flag: the job stays the salesperson's (it still lists under
  // their sales) but its commission was dealt with outside the app, so it
  // must not count toward any commission total. Set from the admin tools,
  // never shown as a payment.
  if (job?.salesCommissionExcluded === true) return 0;
  if (job?.salesCommissionApplied != null) return Number(job.salesCommissionApplied) || 0;
  return (Number(job?.total) || 0) * pctForSale(job?.soldBy);
}

// True if ANY done-signal is present. Hardened beyond strict status checks
// so legacy / cross-app writes flow through too. Sam hit cases where a job
// got `completedAt` set (via the legacy admin tool) without `status` ever
// flipping to 'done' — those jobs disappeared from "Done" counters in v2.
// Tolerant pattern mirrors isJobPaid below: any one signal is enough.
export function isJobDone(j) {
  if (!j) return false;
  if (j.status === 'done' || j.status === 'completed') return true;
  if (j.completedAt) return true;
  return false;
}
export function isJobPaid(j) {
  if (!j) return false;
  // Tolerant truth-test mirroring isInvoicePaid — legacy data uses
  // payStatus, v2 writes also set `paid: true` + `paidAt`. Any one of
  // them means paid so direct invoice-side marks flow through too.
  if (j.payStatus === 'paid') return true;
  if (j.paid === true) return true;
  if (j.paidAt) return true;
  return false;
}
// Invoice paid-status. Legacy data uses payStatus: 'paid' (string). v2 also
// writes paid: true and paidAt timestamp. Any of those means paid.
export function isInvoicePaid(inv) {
  if (!inv) return false;
  if (inv.payStatus === 'paid') return true;
  if (inv.paid === true) return true;
  if (inv.paidAt) return true;
  return false;
}
/**
 * Is this invoice's card link still worth offering?
 *
 * A Stripe Payment Link is minted for ONE fixed amount and Stripe closes it
 * the moment a checkout session completes, so a spent link is not merely
 * stale: clicking it charges the ORIGINAL figure again, which is the
 * overpayment the webhook has to flag `needsRefund` and a human has to give
 * back by hand. stripeWebhook stamps `stripeLinkActive:false` on the row the
 * moment a link is used ("the row must not offer a dead link"); minting a
 * fresh one clears the flag. This is that read, in ONE place, so the drill,
 * the customer's page and any chase rung cannot disagree about whether a
 * link is spendable.
 *
 * Pure; safe inside $derived. An invoice minted before the flag existed
 * carries `undefined`, which reads as live — the behaviour it already had.
 *
 * @param {object} inv the invoice row (or a publicShares doc)
 * @returns {boolean}
 */
export function isCardLinkLive(inv) {
  return !!(inv && inv.stripeUrl) && inv.stripeLinkActive !== false && !isInvoicePaid(inv);
}
/**
 * The card payments against ONE invoice that the customer is owed money back
 * on. The Stripe webhook records a payment row with `overpayment:true,
 * needsRefund:true` when a card settles more than the balance (a link minted
 * for the full bill, paid after an e-transfer already covered part of it).
 * The server writes that flag and nothing on the client read it, so the
 * refund lived only in the Stripe dashboard. This is the read: the drill
 * shows a refund row, the invoice list carries the dot.
 *
 * Pure; safe inside $derived. Ids compare as strings, and BOTH `id` and `num`
 * are accepted because the link is minted against `inv.num ?? inv.id` and the
 * webhook echoes that value back as the payment row's `invoiceId`; on every
 * v2-created invoice the two are the same number, on a legacy row they may
 * not be.
 *
 * @param {object} inv the invoice row
 * @param {object[]} payments store.payments (or any payment rows)
 * @returns {object[]} the payment rows still owed back, possibly empty
 */
export function refundOwed(inv, payments) {
  if (!inv || inv.id == null) return [];
  const keys = new Set([String(inv.id), String(inv.num ?? inv.id)]);
  return (Array.isArray(payments) ? payments : [])
    .filter(p => p && p.needsRefund && keys.has(String(p.invoiceId)));
}
// Cash-collected truth test for a job. Case-insensitive payMethod check so
// legacy 'Cash' and v2 'cash' both register. Used by the calendar block, job
// drill, cleaner drill, crew page, owner drill, every other surface that
// renders a job — Sam needs to see at a glance which jobs left money in a
// cleaner's pocket.
export function isJobCash(j) {
  if (!j) return false;
  return String(j.payMethod || '').toLowerCase() === 'cash';
}
// Normalize a cleaner-name field to a canonical lowercase key. Legacy data
// has multiple aliases for Sam: 'Me (Owner)', 'Me', 'Owner'. Roll them all
// into 'sam' so reporting/scope/payouts consolidate.
export function normCleaner(name) {
  const k = String(name || '').toLowerCase().trim();
  if (OWNER_ALIASES.has(k)) return OWNER_KEY;
  return k;
}

// Jobs missing a cleaner attribution. These get silently excluded from the
// Crew page roster (Crew.svelte filters `if (!j.cleaner) continue`) and from
// per-cleaner pay rollups (computePayStats). Surfacing them on the Crew page
// as a "Needs attention" callout lets the owner bulk-assign before payday.
//
// This is the root cause of the Windfall OBS issue — commercial sub-jobs
// were created without a cleaner field, marked done + invoiced, and then
// disappeared from crew earnings.
export function orphanJobs(jobs) {
  if (!Array.isArray(jobs)) return [];
  return jobs.filter(j => {
    const v = String(j?.cleaner || '').trim();
    return v === '';
  });
}
export function orphanJobsStats(jobs) {
  const list = orphanJobs(jobs);
  const total       = list.reduce((s, j) => s + (Number(j?.total) || 0), 0);
  const doneList    = list.filter(isJobDone);
  const doneCount   = doneList.length;
  const doneTotal   = doneList.reduce((s, j) => s + (Number(j?.total) || 0), 0);
  const paidCount   = list.filter(isJobPaid).length;
  return { list, count: list.length, total, doneCount, doneTotal, paidCount };
}

// MISATTRIBUTED SALES JOBS — the pair that used to live here is gone.
//
// misattributedSalesJobs()/misattributedSalesJobsStats() enumerated jobs whose
// `soldBy` LOOKS like an attribution but resolves to nobody (`ian-referral`, a
// channel deleted from the commission table). Neither was ever imported: Stats
// had no consumer and was the only caller of the base function, so the pair
// was a self-contained island — unlike orphanJobs/orphanJobsStats, which the
// Admin integrity panel genuinely renders. Removed 2026-08-02 rather than left
// standing as an owner-facing safety net that nothing shows.
//
// The rule they described is still enforced in isMyJob() below: a well-formed
// `<person>-<channel>` that salesAttribution() rejects keeps its tag on the
// job but earns no commission and stays out of that person's list. Surfacing
// that list to the owner is still owed work — build it beside orphanJobsStats
// in the Admin integrity panel, not as another unwired export here.

/**
 * The literal viewer key that means "see everything". Exported so the store's
 * scope layer can test it against the same constant rather than a loose
 * string literal of its own.
 */
export const ADMIN_VIEWER_KEY = 'admin';

/**
 * True when this key names a real person the pay math can settle up with.
 *
 * `'admin'` is a VIEW sentinel, not a person — nothing is "assigned to admin",
 * and any pay total computed for it is a sum over everybody's work. Blank is
 * nobody at all. Both are rejected here, and computePayStats() refuses them.
 *
 * @param {string} key Raw viewer/crew key, any casing/alias.
 * @returns {boolean}
 */
export function isPayableViewerKey(key) {
  const k = normCleaner(key);
  return !!k && k !== ADMIN_VIEWER_KEY;
}

/**
 * CANONICAL SCOPE PREDICATE — does this job belong to this viewer?
 *
 * ONE definition, used by BOTH the lists a person sees and the money they are
 * paid. store.svelte.js had a second, subtly different copy driving
 * scopedJobs/scopedClients/scopedInvoices; this is the version it must adopt,
 * because in every place the two disagreed, this one is the answer that keeps
 * a person's job list and their pay page telling the same story.
 *
 * EXACT SEMANTICS, in evaluation order:
 *
 *   1. `viewerKey === 'admin'` → TRUE for every job. This is a VISIBILITY
 *      sentinel only. It is NOT a person and it is NOT payable — see
 *      isPayableViewerKey(). computePayStats() rejects it outright rather than
 *      summing the whole crew's work into one imaginary paycheque.
 *
 *   2. blank / null / undefined viewerKey → FALSE for every job.
 *      This is a deliberate reversal of the old `!viewerKey → true`. Fail-OPEN
 *      on an unknown viewer is safe for a list and catastrophic for money: it
 *      turned computePayStats(jobs, '') into "every job on the board is yours".
 *      Nobody is nobody's; a signed-out or half-initialised viewer sees an
 *      empty board, not the whole business. There is no null-dereference here
 *      either — normCleaner() coerces before it lowercases, which is the third
 *      thing store.svelte.js's copy got wrong (`viewAs.toLowerCase()` throws
 *      the moment store.viewAs is null, which it is between sign-out and the
 *      next auth callback).
 *
 *   3. role === 'sales' → the job's `soldBy` must resolve through
 *      salesAttribution(), i.e. it must be a well-formed `<person>-<channel>`
 *      AND that person+channel must carry a usable rate in the ACTIVE
 *      commission table (compiled, or the owner's override).
 *      STRICT ON PURPOSE. store.svelte.js accepted any `<person>-<channel>`
 *      shape, so `ian-referral` showed up in Ian's job list while paying $0
 *      and being excluded from his commission stats — his list and his pay
 *      page contradicted each other, and the contradiction was invisible.
 *      Requiring a real rate is the money-correct rule: if the app cannot say
 *      what the job pays, it must not present the job as that person's
 *      earnings. Those jobs are not swallowed — the job keeps its `soldBy`
 *      tag, so it is recoverable by filtering for a well-formed tag that
 *      salesAttribution() rejects. Nothing surfaces that list to the owner
 *      today; see the note above misattributedSalesJobs' removal.
 *
 *   4. otherwise (cleaner) → normCleaner on BOTH sides. Sam answers to
 *      'Me (Owner)' / 'Me' / 'Owner' / 'Sam' in the legacy data, and the
 *      VIEWER key can arrive in any of those spellings too (CleanerDrill
 *      lowercases its prop but does not fold aliases). The old code folded
 *      only the job side, so isMyJob(j, 'Owner') matched nothing while the
 *      extras/payouts/cash terms of the same computePayStats call all folded
 *      to 'sam' — a pay page with zero earnings and a full set of deductions.
 *      store.svelte.js's copy folded only `'me (owner)'`, so a job stamped
 *      `cleaner: 'Owner'` paid Sam and was invisible in his job list.
 *
 * Pure. Safe inside `$derived`.
 *
 * @param {object} j          Job record.
 * @param {string} viewerKey  Crew/sales key or the 'admin' sentinel.
 * @param {'sales'|'cleaner'|string} [role] 'sales' switches to soldBy scoping.
 * @returns {boolean}
 */
export function isMyJob(j, viewerKey, role) {
  if (viewerKey === ADMIN_VIEWER_KEY) return true;
  const me = normCleaner(viewerKey);
  if (!me) return false;
  if (role === 'sales') {
    return salesAttribution(j?.soldBy)?.person === me;
  }
  return normCleaner(j?.cleaner) === me;
}

// Pay computed for a single job: snapshotted `cleanerPayout` field if present
// (legacy stored an explicit override on each job at done-time), otherwise
// total × the assigned cleaner's pct, rounded to cents the same way the legacy
// app does. Rounding matters — without it, the v2 totals drift from legacy by
// fractions of a cent over many jobs.
//
// LEGACY BUG GUARD: some commercial sub-jobs (Duk's Windfall Phase 6 SPEC
// Homes, IDs `_comm_X_X_X`) were stamped by the old admin with
// `cleanerPctApplied: 1` (100%) and `cleanerPayout = total`. That makes
// Duk's commission read as the entire job gross, which is wildly wrong —
// no cleaner gets 100% of revenue. When we detect a snapshot pct ≥ 0.99,
// treat it as bad data and recompute from the live pctForCleaner instead.
/**
 * What the crew member who worked this job earns on it, in dollars.
 *
 * Precedence, highest first:
 *   1. `cleanerPayoutOverride` — an explicit flat payout Sam typed in
 *      (Northern Touch sub-jobs). Wins over every percentage.
 *   2. bad-snapshot guard — a `cleanerPctApplied` ≥ 0.99 is legacy corruption;
 *      the stored `cleanerPayout` is discarded and the live pct recomputed.
 *   3. `cleanerPayout` — the done-time snapshot, frozen so a rate change
 *      never retro-shifts historical pay.
 *   4. live `total × pctForCleaner(j.cleaner)`, rounded to cents.
 *
 * The rounding is load-bearing: without it v2 totals drift from the legacy
 * app by fractions of a cent across hundreds of jobs.
 *
 * @param {object} j Job record.
 * @returns {number} Dollars owed to the crew member for this job.
 */
// ─── Hourly pay ────────────────────────────────────────────────────────────
// A crew member with an hourly rate (settings pay.hourlyRate.<key>) is paid
// hours × rate instead of a share of the job. The hours are what they worked:
// an owner-entered `hoursWorked`, else their own Start → Done taps (rounded
// to the quarter hour), else the length the job was booked for (`dur`). Taps
// that make no sense — a job left "started" overnight — fall back to the
// booked length rather than paying sixteen hours for a gutter clean.
const MAX_HOURLY_RATE = 500;
const MAX_TAPPED_HOURS = 16;

/** Dollars per hour for this person, or 0 when they are paid a share of the job. */
export function hourlyRateFor(cleanerName) {
  const v = callResolver('hourlyRate', cleanerName);
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= MAX_HOURLY_RATE ? v : 0;
}

/**
 * Hours worked on a job. `endIso` stands in for completedAt when the job is
 * being completed right now. 0 when nothing says.
 */
export function jobHours(j, endIso = null) {
  const set = Number(j?.hoursWorked);
  if (Number.isFinite(set) && set > 0) return Math.min(set, 24);
  const start = Date.parse(j?.startedAt || j?.arrivedAt || '');
  const end = Date.parse(endIso || j?.completedAt || '');
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    const h = (end - start) / 3600000;
    if (h <= MAX_TAPPED_HOURS) return Math.max(0.25, Math.round(h * 4) / 4);
  }
  const dur = Number(j?.dur);
  return Number.isFinite(dur) && dur > 0 ? dur : 0;
}

export function jobCut(j) {
  // Northern Touch (and any future flat-payout contractor): the explicit
  // `cleanerPayoutOverride` stored on the sub-job is the source of truth —
  // ignore total × pct entirely. Sam typed in "$200 to Duk for this job"
  // and that's exactly what the crew gets, regardless of the gross.
  if (j?.cleanerPayoutOverride != null) {
    const flat = Number(j.cleanerPayoutOverride);
    if (Number.isFinite(flat)) return flat;
  }

  const pctSnapshot = Number(j?.cleanerPctApplied);
  const cleaner = j?.cleaner;
  const total = Number(j?.total) || 0;
  if (Number.isFinite(pctSnapshot) && pctSnapshot >= 0.99) {
    // Bad snapshot — ignore it AND any matching `cleanerPayout` (which
    // would also be 100% wrong). Use the live cleaner pct.
    const pct = pctForCleaner(cleaner);
    return Math.round(total * pct * 100) / 100;
  }
  if (j?.cleanerPayout != null && Number.isFinite(Number(j.cleanerPayout))) {
    return Number(j.cleanerPayout);
  }
  // Paid by the hour: what the job is worth to them so far (or as booked).
  const hourly = hourlyRateFor(cleaner);
  if (hourly > 0) return Math.round(jobHours(j) * hourly * 100) / 100;
  const pct = pctForCleaner(cleaner);
  return Math.round(total * pct * 100) / 100;
}

// ═══════════════════════════════════════════════════════════════════════════
// RETRO-SHIFT ANALYSIS — "would changing this rate move money that already
// happened?"
// ═══════════════════════════════════════════════════════════════════════════
//
// The promise of the settings layer is that a rate change applies to work done
// from now on. That promise holds wherever a done-time snapshot exists. It does
// NOT hold in four places, and a settings UI that saves a rate without saying
// so is quietly rewriting history:
//
//   1. jobCut step 2 — the ≥ 0.99 bad-snapshot guard DELIBERATELY throws away
//      the frozen number and recomputes from the live pct. These are the
//      Windfall Phase 6 `_comm_*` rows the old admin stamped at 100%. They are
//      the exception the architecture sweep found: they look frozen, they are
//      not, and they move with the crew rate.
//   2. jobCut step 4 — jobs with no `cleanerPayout` at all (legacy rows, and
//      anything marked done outside markJobDone) read the live pct forever.
//   3. salesCut — `salesCommissionApplied` is stamped only when the commission
//      was already non-zero at done-time. A job attributed to a salesperson
//      AFTER completion has no snapshot and reads live.
//   4. ownerRevenue — the contractor take pct is never snapshotted onto a job.
//      EVERY job that contractor ever did is recomputed live.
//
// These helpers enumerate exactly those jobs, using the same predicates and the
// same rounding as the functions above, so the number the UI shows is the
// number that will actually land.
//
// Nothing here mutates. All pure — safe inside `$derived`.

/**
 * Which branch of jobCut() this job will take, without computing the dollars.
 *
 * Mirrors jobCut's precedence chain EXACTLY. If that chain ever changes, this
 * must change with it — they are one contract in two places, and this is the
 * one that tells the owner the truth before he saves.
 *
 * @param {object} j Job record.
 * @returns {{live: boolean, reason: 'flat-override'|'snapshot'|'bad-snapshot'|'no-snapshot'}}
 *   `live: true` means the crew pct is read at render time, so a rate change
 *   moves this job's payout.
 */
export function cleanerPayBasis(j) {
  // 1. flat payout Sam typed in — beats every percentage.
  if (j?.cleanerPayoutOverride != null) {
    const flat = Number(j.cleanerPayoutOverride);
    if (Number.isFinite(flat)) return { live: false, reason: 'flat-override' };
  }
  // 2. the ≥ 0.99 legacy-corruption guard — frozen number discarded on purpose.
  const pctSnapshot = Number(j?.cleanerPctApplied);
  if (Number.isFinite(pctSnapshot) && pctSnapshot >= 0.99) {
    return { live: true, reason: 'bad-snapshot' };
  }
  // 3. the done-time snapshot.
  if (j?.cleanerPayout != null && Number.isFinite(Number(j.cleanerPayout))) {
    return { live: false, reason: 'snapshot' };
  }
  // 4. live pct.
  return { live: true, reason: 'no-snapshot' };
}

/** Plain-English label for a cleanerPayBasis reason. */
export const PAY_BASIS_LABEL = Object.freeze({
  'flat-override':     'Flat payout — frozen',
  'snapshot':          'Snapshotted at completion — frozen',
  'bad-snapshot':      'Stamped at 100% by the old app — recomputed live',
  'no-snapshot':       'Never snapshotted — reads the live rate',
  // contractorSplitImpact's reason: the split is not stored on a job at all.
  'never-snapshotted': 'Split is never stored on a job — always recalculated'
});

function round2(n) { return Math.round(n * 100) / 100; }

function emptyImpact(kind) {
  return { kind, count: 0, rows: [], deltaTotal: 0, reasons: {}, currentPct: null, nextPct: null };
}

function finishImpact(kind, rows, currentPct, nextPct) {
  const reasons = {};
  let deltaTotal = 0;
  for (const r of rows) {
    reasons[r.reason] = (reasons[r.reason] || 0) + 1;
    deltaTotal += r.delta;
  }
  // Biggest money movement first — that is the row the owner needs to see.
  rows.sort((a, b) =>
    Math.abs(b.delta) - Math.abs(a.delta) ||
    String(b.date || '').localeCompare(String(a.date || ''))
  );
  return {
    kind,
    count: rows.length,
    rows,
    deltaTotal: round2(deltaTotal),
    reasons,
    currentPct,
    nextPct: Number.isFinite(Number(nextPct)) ? Number(nextPct) : null
  };
}

/**
 * Historical jobs whose CREW payout would move if these crew members' rate
 * became `nextPct`.
 *
 * @param {object[]} jobs         Every job (unscoped).
 * @param {string|string[]|Set<string>} cleanerKeys One or more crew keys. Folded
 *   through normCleaner, so 'Me (Owner)' and 'sam' are the same person.
 * @param {number} nextPct        The candidate rate, 0..1.
 * @param {{doneOnly?: boolean}} [opts] doneOnly defaults true — a future job
 *   moving is a forecast, not a rewrite of history.
 * @returns {{kind:string, count:number, rows:object[], deltaTotal:number,
 *   reasons:Record<string,number>, currentPct:number|null, nextPct:number|null}}
 */
export function cleanerRateImpact(jobs, cleanerKeys, nextPct, opts = {}) {
  const keys = new Set(
    (cleanerKeys instanceof Set ? [...cleanerKeys] : [].concat(cleanerKeys || []))
      .map(k => normCleaner(k))
      .filter(Boolean)
  );
  if (keys.size === 0) return emptyImpact('cleanerPct');
  const next = Number(nextPct);
  if (!usablePct(next)) return emptyImpact('cleanerPct');
  const doneOnly = opts.doneOnly !== false;

  const rows = [];
  for (const j of (jobs || [])) {
    if (!keys.has(normCleaner(j?.cleaner))) continue;
    if (doneOnly && !isJobDone(j)) continue;
    const basis = cleanerPayBasis(j);
    if (!basis.live) continue;
    const total = Number(j?.total) || 0;
    const from = jobCut(j);
    const to = round2(total * next);       // same rounding as jobCut step 4
    rows.push({
      job: j,
      id: j?.id ?? null,
      date: j?.date || '',
      clientId: j?.clientId ?? null,
      who: j?.cleaner || '',
      total,
      from,
      to,
      delta: round2(to - from),
      reason: basis.reason
    });
  }
  // One key → report that key's current rate. Several (the default-rate case)
  // → there is no single "current", so leave it null.
  const currentPct = keys.size === 1 ? pctForCleaner([...keys][0]) : null;
  return finishImpact('cleanerPct', rows, currentPct, next);
}

/**
 * Historical jobs whose SALES commission would move if this person/channel
 * rate became `nextPct`.
 *
 * Frozen iff `salesCommissionApplied` is present — salesCut() reads it first
 * and returns it even when it is garbage, so presence alone is the test.
 * Deliberately NOT rounded, because salesCut() does not round.
 */
export function salesRateImpact(jobs, person, channel, nextPct, opts = {}) {
  const p = norm(person);
  const c = norm(channel);
  if (!p || !c) return emptyImpact('salesPct');
  const next = Number(nextPct);
  if (!usablePct(next)) return emptyImpact('salesPct');
  const doneOnly = opts.doneOnly !== false;

  const rows = [];
  for (const j of (jobs || [])) {
    if (doneOnly && !isJobDone(j)) continue;
    if (j?.salesCommissionApplied != null) continue;      // frozen at done-time
    if (j?.salesCommissionExcluded === true) continue;    // settled outside the app
    const a = salesAttribution(j?.soldBy);
    if (!a || a.person !== p || a.channel !== c) continue;
    const total = Number(j?.total) || 0;
    const from = salesCut(j);
    const to = total * next;
    rows.push({
      job: j,
      id: j?.id ?? null,
      date: j?.date || '',
      clientId: j?.clientId ?? null,
      who: j?.soldBy || '',
      total,
      from,
      to,
      delta: round2(to - from),
      reason: 'no-snapshot'
    });
  }
  return finishImpact('salesPct', rows, salesPctFor(p, c), next);
}

/**
 * Jobs whose OWNER REVENUE would move if this contractor's take became
 * `nextPct`.
 *
 * This is the total-exposure case: nothing is frozen, so every job ever tagged
 * to this contractor is in the list — and `doneOnly` defaults to FALSE here,
 * because ownerRevenue() feeds `revenueBookedTotal` over the entire job list,
 * not just completed work. Freezing it needs a `contractorPctApplied` stamp on
 * the job, which is a data migration, not a settings change.
 */
export function contractorSplitImpact(jobs, contractorId, nextPct, opts = {}) {
  const id = String(contractorId || '').toLowerCase().trim();
  if (!id) return emptyImpact('contractorOwnerPct');
  const next = Number(nextPct);
  if (!usablePct(next)) return emptyImpact('contractorOwnerPct');
  const doneOnly = opts.doneOnly === true;

  const rows = [];
  let doneCount = 0;
  for (const j of (jobs || [])) {
    if (String(j?.contractorId || '').toLowerCase().trim() !== id) continue;
    if (doneOnly && !isJobDone(j)) continue;
    const total = Number(j?.total) || 0;
    if (!total) continue;                     // ownerRevenue short-circuits to 0
    const from = ownerRevenue(j);
    const to = round2(total * next);          // same rounding as ownerRevenue
    if (isJobDone(j)) doneCount += 1;
    rows.push({
      job: j,
      id: j?.id ?? null,
      date: j?.date || '',
      clientId: j?.clientId ?? null,
      who: id,
      total,
      from,
      to,
      delta: round2(to - from),
      reason: 'never-snapshotted'
    });
  }
  const out = finishImpact('contractorOwnerPct', rows, contractorOwnerPctFor(id), next);
  out.doneCount = doneCount;
  return out;
}

/**
 * The one entry point a settings UI needs: given a settings path and the value
 * about to be saved, what history moves?
 *
 * @param {string} path e.g. 'pay.cleanerPct.duk', 'pay.salesPct.ian.online',
 *   'pay.contractorOwnerPct.dazzle', 'pay.defaultCleanerPct'.
 * @param {number} nextValue The candidate value in canonical units (0.32, not 32).
 * @param {object[]} jobs Every job (unscoped).
 * @param {{defaultRateKeys?: string[]|Set<string>, doneOnly?: boolean}} [opts]
 *   `defaultRateKeys` is required for 'pay.defaultCleanerPct': the caller knows
 *   which crew members have no rate of their own (the settings manifest carries
 *   that), and only those inherit the default.
 * @returns {object} An impact report; `count: 0` means nothing historical moves.
 */
export function settingPayImpact(path, nextValue, jobs, opts = {}) {
  const parts = String(path || '').split('.').filter(Boolean);
  if (parts[0] !== 'pay') return emptyImpact('none');

  if (parts[1] === 'cleanerPct' && parts.length === 3) {
    return cleanerRateImpact(jobs, parts[2], nextValue, opts);
  }
  if (parts[1] === 'defaultCleanerPct' && parts.length === 2) {
    const keys = opts.defaultRateKeys;
    if (!keys || (keys instanceof Set ? keys.size : keys.length) === 0) {
      return emptyImpact('defaultCleanerPct');
    }
    const out = cleanerRateImpact(jobs, keys, nextValue, opts);
    out.kind = 'defaultCleanerPct';
    return out;
  }
  if (parts[1] === 'salesPct' && parts.length === 4) {
    return salesRateImpact(jobs, parts[2], parts[3], nextValue, opts);
  }
  if (parts[1] === 'contractorOwnerPct' && parts.length === 3) {
    return contractorSplitImpact(jobs, parts[2], nextValue, opts);
  }
  return emptyImpact('none');
}

// Cash collected by a cleaner. Legacy formula: only DONE jobs with
// payMethod === 'Cash' AND cashCollector matching the cleaner.
// Comparison is case-insensitive and uses normCleaner so 'Me (Owner)'/'Me'/
// 'Owner' all resolve to Sam.
export function cashCollectedBy(cleanerKey, jobs) {
  const me = normCleaner(cleanerKey);
  if (!me) return 0;
  // One pass, no intermediate arrays. The old filter→filter→filter→reduce
  // chain allocated three copies of the (whole) job list per crew member, and
  // the Crew page calls this once per row. Predicates are applied in the same
  // order and the sum accumulates over the same subsequence in the same order,
  // so the dollar figure is identical to the last floating-point bit.
  let sum = 0;
  for (const j of (jobs || [])) {
    if (!isJobDone(j)) continue;
    if (String(j.payMethod || '').toLowerCase() !== 'cash') continue;
    if (normCleaner(j.cashCollector) !== me) continue;
    sum += Number(j.total) || 0;
  }
  return sum;
}

// Identity helpers — match Sam's actual data format. The legacy admin CRUD
// tool writes `cleaner` + `label`, the v2 create helpers also write
// `cleanerName` + `note`. Both are valid; read whichever is present so the
// "Payout Pre Data Loss" entries (which use `cleaner`) feed the netOwed
// math just like Sam expects from the legacy crew screen.
export function extraCleanerOf(e) {
  return e?.cleanerName || e?.cleaner || '';
}
export function payoutCleanerOf(p) {
  return p?.crewMember || p?.cleaner || '';
}

// Sign-aware: `type: 'deduct'` subtracts from what we owe the cleaner,
// `type: 'add'` (or missing) adds. Matches Sam's screenshot — Phone -$300,
// Last year money -$290, RECLEANS +$88, Underquote +$75, Payout Pre Data
// Loss +$2,664. Amount is always stored as a positive number; type flips
// the sign.
export function extraSignedAmount(e) {
  const amt = Number(e?.amount) || 0;
  if (!amt) return 0;
  return e?.type === 'deduct' ? -amt : amt;
}

// NOTE: the cutoff-unaware `extrasTotalFor()` / `paidOutTo()` helpers that
// used to sit here were removed — every real caller needs the settlement
// cutoff applied, so computePayStats and computeSalesStats each do the
// filter+sum inline against `cutoff`. Nothing referenced the bare versions.

// ─── Settlement-cutoff payout ───
// After Sam lost data, he created a "Payout Pre Data Loss" entry per crew
// member to mark a settled-up boundary. It's a date cutoff, not a dollar
// payment: everything dated before the cutoff is considered already
// settled (we don't owe anyone for it). The settlement payout itself is
// NOT counted as a dollar offset — counting both the cutoff AND the
// dollars would double-credit and zero out post-cutoff real owed money.
//
// STRICT MATCH: only payouts whose note/method/label literally contains
// "pre data loss" (case-insensitive, hyphen/space-tolerant) are treated as
// cutoffs. Anything else is a regular weekly payment that subtracts as a
// dollar offset like normal. This narrowness prevents random words like
// "settle" or "loss" in regular payout notes from accidentally triggering
// cutoff behavior.
// Data-loss cutoff for a crew member.
//
// After the April data loss, Sam used screenshots from the legacy admin
// app to record a baseline for each crew member. The legacy app stored
// these in `cleanerExtras` (NOT `payoutRecords`) with the label "Payout
// Pre Data Loss". The date of that extra is the cutoff: every job dated
// before it is considered settled by the screenshot snapshot.
//
// The extra's AMOUNT is the pre-loss debt Sam still owed at the moment
// of the snapshot — it stays in `extrasTotal` (where the legacy app put
// it), so the math sums correctly: post-cutoff commissions + pre-loss
// debt − cash − payouts.
export function isDataLossExtra(e) {
  if (!e) return false;
  // A balance checkpoint Sam agrees with a crew member works the same way:
  // its date is the new starting line and its amount is the agreed balance.
  if (e.kind === 'checkpoint') return true;
  const label = String(e.label || e.note || e.notes || '').toLowerCase();
  return label.includes('pre data loss') || label.includes('data loss');
}
export function dataLossExtraFor(cleanerKey, cleanerExtras) {
  const me = normCleaner(cleanerKey);
  if (!me || !Array.isArray(cleanerExtras)) return null;
  let latest = null;
  for (const e of cleanerExtras) {
    if (normCleaner(extraCleanerOf(e)) !== me) continue;
    if (!isDataLossExtra(e)) continue;
    if (!e.date) continue;
    if (!latest || String(e.date) > String(latest.date)) latest = e;
  }
  return latest;
}
// Settlement cutoff date — looks for "Pre Data Loss" in cleanerExtras.
// Returns null if none exists for that person (no cutoff → math runs
// over all the data we have).
export function settlementCutoffFor(cleanerKey, payoutRecords, cleanerExtras) {
  return dataLossExtraFor(cleanerKey, cleanerExtras)?.date || null;
}
// Jobs strictly AFTER the cutoff date. If cutoff is null, returns the
// input unchanged. Jobs without a date are kept (no info to filter by).
export function jobsAfterCutoff(jobs, cutoff) {
  if (!cutoff || !Array.isArray(jobs)) return jobs || [];
  return jobs.filter(j => !j?.date || String(j.date) >= cutoff);
}

/**
 * The zeroed computePayStats() shape. Every field the real return carries, so
 * a caller that destructures or renders `.netOwed` cannot hit undefined and
 * print "$NaN". Built fresh each call — callers treat the result as their own.
 */
function emptyPayStats() {
  return {
    jobsCount: 0, doneCount: 0, paidCount: 0, owedCount: 0,
    lifetimeEarned: 0, readyToPayOut: 0, owedNow: 0,
    grossRevenue: 0, cashCollected: 0, extrasTotal: 0, paidOut: 0,
    netOwed: 0, cutoffDate: null
  };
}

// Aggregate stats for a cleaner across an array of jobs.
//
// netOwed (READY-TO-PAY MODEL): readyToPayOut + extras − cashCollected − paidOut
//   Positive = owner owes cleaner this much RIGHT NOW (cash already in
//              pocket from clients, just not yet paid out to cleaner).
//   Negative = cleaner owes owner this much (cash they're holding +
//              already-settled payouts exceed what's currently earned).
//
// Why ready-to-pay, not lifetime-earned: a done-but-client-unpaid job is
// pipeline. Sam doesn't have the cash to pay the cleaner's cut yet —
// counting it as "owed" inflates what looks like a liability. The
// cleaner's claim crystallizes when the client pays. AR-pending earnings
// surface separately as `owedNow` (commission sitting in unpaid invoices).
//
// extras + payoutRecords are optional — pass empty arrays if unavailable
// and the math degrades cleanly.
/**
 * Full pay picture for ONE crew member across a job list. The only supported
 * way to answer "what do I owe this person" — Crew, MyPay, CleanerDrill and
 * the payout modal all read the same object so they cannot drift.
 *
 * Everything is scoped to the settlement cutoff (the "Payout Pre Data Loss"
 * extra's date): work, cash and payouts dated before it are considered
 * already settled and drop out.
 *
 * @param {object[]} jobs          Every job (unscoped) — filtered internally.
 * @param {string}   cleanerKey    Crew name/alias; folded via normCleaner.
 * @param {object[]} [extras]      store.cleanerExtras.
 * @param {object[]} [payoutRecords] store.payoutRecords.
 * @returns {{jobsCount:number, doneCount:number, paidCount:number,
 *   owedCount:number, lifetimeEarned:number, readyToPayOut:number,
 *   owedNow:number, grossRevenue:number, cashCollected:number,
 *   extrasTotal:number, paidOut:number, netOwed:number, cutoffDate:(string|null)}}
 *   netOwed > 0 = owner owes the crew member now; < 0 = they owe the owner.
 */
export function computePayStats(jobs, cleanerKey, extras = [], payoutRecords = []) {
  // A pay total is only meaningful for a REAL person. 'admin' is a view
  // sentinel and '' is nobody — isMyJob() answers TRUE for every job on the
  // first and (before this guard) the caller got the whole crew's earnings
  // rolled into one paycheque. MyPay reads `store.viewAs` straight into this
  // function, and store.viewAs IS the literal 'admin' for the owner; it only
  // escaped notice because the page bounces to /crew in onMount, one frame
  // after the derivation has already produced that number. A UI redirect is
  // not a money guard. This is.
  if (!isPayableViewerKey(cleanerKey)) return emptyPayStats();
  // Cutoff comes from the "Payout Pre Data Loss" entry in cleanerExtras.
  // That entry's date marks "everything before this is settled" — pre-loss
  // commissions, cash, and payouts all drop out. The entry's AMOUNT is
  // NOT counted in the math (it's a cutoff marker, not a real bonus or
  // payout). Sam already paid that amount; from the marker forward we
  // track fresh.
  const cutoff = settlementCutoffFor(cleanerKey, payoutRecords, extras);
  // normCleaner(cleanerKey) is loop-invariant. The extras + payouts filters
  // below used to recompute it for EVERY record they tested.
  const meKey = normCleaner(cleanerKey);

  const allMine = (jobs || []).filter(j => isMyJob(j, cleanerKey));
  const mine = jobsAfterCutoff(allMine, cutoff);
  // One pass over `mine` instead of three. `done` is built in the same order
  // as the old `mine.filter(isJobDone)`, and paid/owed partition it in that
  // same order — identical membership, identical sequence for every reduce
  // below, so no money number can move.
  // "Ready" means payable now. A share of a job is payable once the customer
  // has paid for it; hours worked are wages, owed once the work is done
  // whether or not the customer has paid yet.
  const done = [], paid = [], owed = [];
  for (const j of mine) {
    if (!isJobDone(j)) continue;
    done.push(j);
    if (isJobPaid(j) || j.cleanerPayBasis === 'hourly') paid.push(j); else owed.push(j);
  }

  const sum = (arr) => arr.reduce((s, j) => s + jobCut(j), 0);
  const lifetimeEarned = sum(done);
  const readyToPayOut  = sum(paid);
  const owedNow        = sum(owed);
  const cashCollected  = cashCollectedBy(cleanerKey, jobsAfterCutoff(jobs, cutoff));
  // Extras: post-cutoff. The "Pre Data Loss" entry is dated ON the cutoff
  // (>= passes) so it's included — it represents the opening-balance debt
  // Sam carried forward from the pre-loss snapshot. With pre-cutoff jobs
  // hidden by the cutoff filter, the PDL extra avoids double-counting
  // recovered April work and adds back the real settled-but-still-owed
  // amount Sam acknowledged on the snapshot.
  const extrasTotal    = (extras || [])
    .filter(e => normCleaner(extraCleanerOf(e)) === meKey)
    .filter(e => !cutoff || !e.date || String(e.date) >= cutoff)
    .reduce((s, e) => s + extraSignedAmount(e), 0);
  // Payouts: post-cutoff, count as normal dollar offsets.
  const paidOut = (payoutRecords || [])
    .filter(p => normCleaner(payoutCleanerOf(p)) === meKey)
    .filter(p => !cutoff || !p.date || String(p.date) >= cutoff)
    .reduce((s, p) => s + (Number(p?.amount) || 0), 0);
  const netOwed        = Math.round((readyToPayOut + extrasTotal - cashCollected - paidOut) * 100) / 100;

  return {
    jobsCount:      mine.length,
    doneCount:      done.length,
    paidCount:      paid.length,
    owedCount:      owed.length,
    lifetimeEarned,
    readyToPayOut,
    owedNow,
    grossRevenue:   mine.reduce((s, j) => s + (Number(j.total) || 0), 0),
    cashCollected,
    extrasTotal,
    paidOut,
    netOwed,
    cutoffDate:     cutoff
  };
}

// ─── Sales-grade pay view (commission model) ──────────────────────
// The salesperson analogue of computePayStats. SalesDrill and MyPay both
// MUST derive Ian's numbers from this so the two surfaces can never drift
// (they used to keep parallel inline copies — MyPay's even fell back to raw
// lowercasing that wouldn't fold the "Me (Owner)" aliases, and scoped cash
// too narrowly to only jobs Ian sold).
//
// Shape mirrors computePayStats's "filtered arrays + sums" so callers can
// both render lists (ledger, channel rows) and read headline scalars off the
// one object. Pure — safe to call inside $derived.
//
//   scope: 'cy' (current year, default — matches the legacy admin app and
//          Crew page) or 'lt' (lifetime, every year).
//   today: 'YYYY-MM-DD' for the pipeline/year boundary. Pass the caller's
//          reactive today; falls back to the local date if omitted.
//
// netOwed (READY-TO-PAY): commissionPaid + extras − cash − paidOut.
//   Only client-PAID sales count toward what's owed right now — Sam can't
//   pay Ian commission on a job the customer hasn't paid for yet. AR-pending
//   commission surfaces separately as commissionOwed.
/**
 * @param {object[]} jobs   Every job (unscoped).
 * @param {string}   salesKey Salesperson key; must be a SALES_PCT member or a
 *                            zeroed shape is returned.
 * @param {object[]} [extras]  store.cleanerExtras.
 * @param {object[]} [payouts] store.payoutRecords.
 * @param {{scope?: 'cy'|'lt', today?: string}} [opts]
 * @returns {object} Filtered arrays (scopedAllJobs, doneJobs, upcoming,
 *   cashJobs, myExtras, myPayouts, onlineJobs, directJobs) plus the headline
 *   scalars (commissionLifetime/Paid/Owed, online/direct cut+rev+count,
 *   pipeline*, cashCollected, extrasTotal, paidOut, netOwed).
 */
export function computeSalesStats(jobs, salesKey, extras = [], payouts = [], opts = {}) {
  const key = normCleaner(salesKey);
  const ZERO = {
    scope: 'cy', today: '', currentYear: '', cutoffDate: null,
    scopedAllJobs: [], doneJobs: [], upcoming: [], cashJobs: [], myExtras: [], myPayouts: [],
    onlineJobs: [], directJobs: [],
    commissionLifetime: 0, commissionPaid: 0, commissionOwed: 0,
    onlineCut: 0, directCut: 0, onlineRev: 0, directRev: 0, onlineCount: 0, directCount: 0,
    soldCount: 0, soldRev: 0, pipelineCount: 0, pipelineRev: 0, pipelineCommission: 0,
    cashCollected: 0, extrasTotal: 0, paidOut: 0, netOwed: 0
  };
  // Only known salespeople get a commission view. Membership reads the MERGED
  // table (see isSalesPerson) so a salesperson the owner adds in settings is
  // not silently handed a zeroed shape.
  if (!key || !isSalesPerson(key)) return ZERO;

  const scope = opts.scope === 'lt' ? 'lt' : 'cy';
  const today = opts.today || (() => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  })();
  const currentYear = String(today).slice(0, 4);

  const cutoff = settlementCutoffFor(key, payouts, extras);
  const isMine = (j) => salesAttribution(j?.soldBy)?.person === key;
  const channelOf = (j) => salesAttribution(j?.soldBy)?.channel || '';

  // CREW PAY VIEW — sold-by-this-person, scoped to year (cy) + post-cutoff.
  let mineAll = (jobs || []).filter(isMine);
  if (scope === 'cy') mineAll = mineAll.filter(j => String(j.date || '').startsWith(currentYear));
  const scopedAllJobs = jobsAfterCutoff(mineAll, cutoff);

  // doneJobs drive every headline metric — future bookings don't pay.
  const doneJobs = scopedAllJobs.filter(isJobDone);
  const upcoming = scopedAllJobs
    .filter(j => (j.date || '') >= today && !isJobDone(j))
    .slice()
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  // One pass, one salesAttribution parse per job — the two filters used to
  // re-parse every done job's soldBy a second time. Same order, same members.
  const onlineJobs = [], directJobs = [];
  for (const jb of doneJobs) {
    const ch = channelOf(jb);
    if (ch === 'online') onlineJobs.push(jb);
    else if (ch === 'direct') directJobs.push(jb);
  }

  const sumCut = (arr) => arr.reduce((s, j) => s + salesCut(j), 0);
  const sumTot = (arr) => arr.reduce((s, j) => s + (Number(j.total) || 0), 0);

  const commissionLifetime = sumCut(doneJobs);
  const commissionPaid     = sumCut(doneJobs.filter(isJobPaid));
  const commissionOwed     = sumCut(doneJobs.filter(j => !isJobPaid(j)));

  // Cash this person personally collected. BROAD on who-collected (any done
  // job where they held the money, not just ones they sold — same predicate
  // as the cleaner cashCollectedBy) but POST-CUTOFF like commission/extras:
  // pre-cutoff cash is settled by the Pre-Data-Loss opening balance, so
  // subtracting it again would double-penalize. (computePayStats cutoffs cash
  // the same way via jobsAfterCutoff.) Year-scoped in cy mode.
  // One pass over the full job list instead of five chained filters (each of
  // which allocated another copy of it). Predicates run in the same order and
  // the survivors keep their original relative order, so the subsequent stable
  // sort produces the identical array — and therefore the identical sum.
  const cashJobs = [];
  for (const jb of (jobs || [])) {
    if (!(scope === 'lt' || String(jb.date || '').startsWith(currentYear))) continue;
    if (cutoff && jb.date && String(jb.date) < cutoff) continue;   // = !(!cutoff || !date || date >= cutoff)
    if (!isJobDone(jb)) continue;
    if (String(jb.payMethod || '').toLowerCase() !== 'cash') continue;
    if (normCleaner(jb.cashCollector) !== key) continue;
    cashJobs.push(jb);
  }
  cashJobs.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const cashCollected = cashJobs.reduce((s, j) => s + (Number(j.total) || 0), 0);

  // Extras + payouts, post-cutoff. The "Pre Data Loss" extra (dated ON the
  // cutoff) is included — it's the opening-balance debt carried forward.
  const myExtras = (extras || [])
    .filter(e => normCleaner(extraCleanerOf(e)) === key)
    .filter(e => !cutoff || !e.date || String(e.date) >= cutoff)
    .slice()
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const extrasTotal = myExtras.reduce((s, e) => s + extraSignedAmount(e), 0);

  const myPayouts = (payouts || [])
    .filter(p => normCleaner(payoutCleanerOf(p)) === key)
    .filter(p => !cutoff || !p.date || String(p.date) >= cutoff)
    .slice()
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const paidOut = myPayouts.reduce((s, p) => s + (Number(p.amount) || 0), 0);

  const netOwed = Math.round((commissionPaid + extrasTotal - cashCollected - paidOut) * 100) / 100;

  return {
    scope, today, currentYear, cutoffDate: cutoff,
    scopedAllJobs, doneJobs, upcoming, cashJobs, myExtras, myPayouts,
    onlineJobs, directJobs,
    commissionLifetime, commissionPaid, commissionOwed,
    onlineCut: sumCut(onlineJobs), directCut: sumCut(directJobs),
    onlineRev: sumTot(onlineJobs), directRev: sumTot(directJobs),
    onlineCount: onlineJobs.length, directCount: directJobs.length,
    soldCount: doneJobs.length, soldRev: sumTot(doneJobs),
    pipelineCount: upcoming.length, pipelineRev: sumTot(upcoming), pipelineCommission: sumCut(upcoming),
    cashCollected, extrasTotal, paidOut, netOwed
  };
}

// ─── Cadence + overdue thresholds (single source of truth) ───
// Used by both the Dashboard "regulars overdue" radar and the ClientDrill
// "Overdue" pill. They were drifting (1.25 vs 1.1) — now they agree.
export const STALE_LEAD_DAYS          = 7;     // lead with no touch in 7+ days = cooling
export const OVERDUE_CADENCE_MULTIPLIER = 1.25; // overdue if elapsed > 1.25× normal gap
export const OVERDUE_MIN_DAYS         = 14;    // never flag overdue inside 2 weeks of the last clean
export const MAX_PLAUSIBLE_GAP_DAYS   = 400;   // discard pathological gaps when computing avg cadence

// Compute observed average gap between done jobs (in days). Returns null
// when there's fewer than 2 dated done jobs.
//
// The gap ceiling reads through the settings resolvers (activeThresholds), and
// an explicit `opts.maxPlausibleGapDays` beats both — that keeps the function
// pure for callers who want to simulate a threshold without touching state.
export function avgGapDays(doneDates, opts = null) {
  const maxGap = usableDays(opts?.maxPlausibleGapDays)
    ? opts.maxPlausibleGapDays
    : activeThresholds().maxPlausibleGapDays;
  const ts = (doneDates || [])
    .filter(Boolean)
    .map(d => new Date(d + 'T12:00:00').getTime())
    .filter(t => Number.isFinite(t))
    .sort((a, b) => a - b);
  if (ts.length < 2) return null;
  const gaps = [];
  for (let i = 1; i < ts.length; i++) {
    const g = Math.round((ts[i] - ts[i-1]) / 86_400_000);
    if (g > 0 && g < maxGap) gaps.push(g);
  }
  if (!gaps.length) return null;
  return Math.round(gaps.reduce((s, x) => s + x, 0) / gaps.length);
}

export function isClientOverdue(daysSinceLast, avgGap, opts = null) {
  if (!avgGap || daysSinceLast == null) return false;
  const t = activeThresholds();
  const minDays = usableDays(opts?.overdueMinDays) ? opts.overdueMinDays : t.overdueMinDays;
  const mult = usableMultiplier(opts?.overdueCadenceMultiplier)
    ? opts.overdueCadenceMultiplier
    : t.overdueCadenceMultiplier;
  return daysSinceLast >= Math.max(minDays, Math.round(avgGap * mult));
}

// Date helpers reused for weekly/monthly buckets
export function dayMs(iso) { return iso ? new Date(iso + 'T12:00:00').getTime() : 0; }
export function diffDaysFromToday(iso, todayIso) {
  if (!iso || !todayIso) return Infinity;
  return Math.round((dayMs(todayIso) - dayMs(iso)) / 86_400_000);
}

// ═══════════════════════════════════════════════════════════════════════════
// TAX — the per-document rate, resolved in ONE place
// ═══════════════════════════════════════════════════════════════════════════
//
// THE DEFECT THIS CLOSES. Five read surfaces (InvoiceDrill, InvoicePublic,
// QuoteDrill, QuotePublic, ReportsDrill) each hand-rolled their own version of
// "what rate does this document use", and no write path had ever stamped the
// field they were reading. Two consequences, both live:
//
//   • The five copies did not even agree with each other. Four used
//     `typeof doc.hstRate === 'number' ? doc.hstRate : 0.13`, which accepts
//     NaN (typeof NaN is 'number') and renders "HST $NaN". ReportsDrill used
//     `Number(doc.hstRate) > 0 ? … : 0.13`, which REJECTS a legitimate 0% and
//     silently taxes an exempt document at 13% in the remittance report.
//   • Because they recompute `subtotal × rate` instead of reading the stamped
//     `hst`/`grand`, any document that acquires a rate other than the one it
//     was issued at renders a tax line that contradicts its own stored totals —
//     and `invoiceDue()` (AR, reminder SMS, share-link headline) reads `grand`.
//     The customer sees one number in the body and another in the header.
//
// THE DECISION: the field becomes REAL, not deleted. A per-document rate is
// the only record of what tax was in force when a document was issued; delete
// it and a 2026 invoice re-renders with 2027's rate on its face, which is a
// CRA-facing lie on a historical document. ReportsDrill genuinely needs it too
// — backing HST out of a legacy tax-included total is arithmetically wrong at
// the wrong rate. So: write paths stamp it (deferred patches), read paths
// resolve it HERE, and dollars still come from the stamped `hst`/`grand`
// wherever they exist. The rate is the label and the audit trail, never a
// reason to recompute a figure that was already frozen.
//
// WHY THIS DELIBERATELY DOES NOT READ THE OWNER'S LIVE SETTING. There is a
// `tax.hstRate` override in settings and a resolver-injection layer at the top
// of this file, and this function is wired to NEITHER. An unstamped historical
// invoice must gross up at the compiled 13% forever. Feeding it the live rate
// would move what past customers appear to owe the moment Sam edits a setting
// — that is exactly the `retroRisk: 'partial'` the settings manifest warns
// about on this path, and the reason format.js keeps 0.13 as its own default
// instead of importing the override. The live rate belongs to the WRITE side
// only: settings.hstRate() → invoiceTotals(sub, includeHst, rate) → stamped.

/**
 * The tax rate a specific invoice or quote was issued at.
 *
 * THE one definition for admin surfaces. Every surface that renders a tax
 * line, and every report that backs tax out of a total, must call this rather
 * than reading `doc.hstRate` directly — that is how five surfaces ended up
 * with three different answers for the same document.
 *
 * The guard itself now lives in format.hstRateOf (finite, 0 ≤ r ≤ 0.5, else
 * the compiled 13%), so this function and format.invoiceDue's own default and
 * the public document chunk — which cannot import pay.js — cannot drift apart.
 * This name stays because every admin call site imports it from here.
 *
 * @param {object} doc An invoice or quote row.
 * @returns {number} 0..0.5. The document's own stamped rate when it carries a
 *   usable one, otherwise the compiled HST_RATE (13%). Never NaN.
 */
export function documentHstRate(doc) {
  return hstRateOf(doc);
}

/**
 * The tax a NEW quote or invoice is issued with: the owner's setting (Settings
 * → Tax, seeded at signup from the business's province), clamped by the same
 * guard every reader uses, else the compiled 13%. Stamped onto the document at
 * creation — after that the document's own `hstRate` is the only rate that
 * applies to it (documentHstRate), so changing the setting never moves a
 * document already issued.
 * Installed as `hstRate` / `includeHstByDefault` alongside the pay resolvers.
 * @returns {{ hstRate: number, includeHst: boolean }}
 */
export function newDocumentTax() {
  return {
    hstRate: hstRateOf({ hstRate: callResolver('hstRate') }),
    includeHst: callResolver('includeHstByDefault') !== false
  };
}

/**
 * Documents whose stamped `hst` disagrees with their own stamped rate.
 *
 * The detector for the defect above: a row that acquired a rate its totals
 * were not computed at renders a tax line contradicting its own `hst`/`grand`.
 * Nothing in the app writes such a row today — that is precisely why it needs
 * a watchdog rather than a fix-and-forget. Tolerance is two cents, which
 * absorbs the round-to-cents in invoiceTotals() without absorbing a real rate
 * mismatch (13% vs 15% on even a $100 subtotal is $2.00).
 *
 * NOT WIRED YET — no surface calls this (audited 2026-08-02). It is kept
 * rather than deleted because it is the detector for a real money defect and
 * its home is obvious: the Admin integrity panel, beside orphanJobsStats.
 * Wire it there or delete it; do not leave it in this state indefinitely.
 *
 * @param {object[]} docs Invoices and/or quotes.
 * @returns {{list:object[], count:number, deltaTotal:number}} `list` rows carry
 *   {doc, id, date, rate, stampedHst, impliedHst, delta}.
 */
export function hstStampMismatches(docs) {
  const list = [];
  let deltaTotal = 0;
  for (const d of (docs || [])) {
    if (d?.includeHst === false) continue;
    const stamped = Number(d?.hst);
    if (!Number.isFinite(stamped)) continue;      // never stamped — nothing to contradict
    const rate = documentHstRate(d);
    // Pre-tax amount: an invoice keeps it in `total`, a quote in `subtotal`
    // (its `total` is absent). Reading only `total` priced every quote at $0,
    // so a business with one quote was told its tax stamp was "$7 apart".
    const sub = d?.subtotal != null && Number.isFinite(Number(d.subtotal)) ? Number(d.subtotal) : (Number(d?.total) || 0);
    const implied = Math.round(sub * rate * 100) / 100;
    const delta = Math.round((implied - stamped) * 100) / 100;
    if (Math.abs(delta) <= 0.02) continue;
    deltaTotal += delta;
    list.push({
      doc: d,
      id: d?.id ?? null,
      date: d?.date || '',
      rate,
      stampedHst: stamped,
      impliedHst: implied,
      delta
    });
  }
  list.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return { list, count: list.length, deltaTotal: Math.round(deltaTotal * 100) / 100 };
}

// ─── Owner-grade financial view ──────────────────────────────────
// For the Owner drill: revenue, cleaner payouts, profit, AR/AP.
// Cleaner cut is computed per-job via jobCut() (which uses CLEANER_PCT).
// "Collected" means the customer has paid (job.payStatus === 'paid' OR
// the linked invoice is paid). "Booked" means the work has been scheduled/done
// regardless of customer payment state.
/**
 * @param {object[]} jobs      Every job (unscoped).
 * @param {object[]} invoices  Every invoice — drives the AR block via invoiceDue().
 * @param {string}   todayIso  'YYYY-MM-DD' anchor for the today/week/month buckets.
 * @param {object[]} [extras]  store.cleanerExtras — Sam's own are excluded
 *                             (an owner bonus to himself isn't an expense).
 * @param {object[]} [payouts] Accepted for signature parity; not read.
 * @returns {object} revenue* / cleanerPayout* / salesCommissions* / bonusesNet
 *   / ar* / profitCollected / profitMonth / revenueMonth|Week|Today / counts.
 *   profitCollected = revenue − cleaner cuts − sales commissions − bonuses,
 *   all on client-PAID done jobs. Same formula as the /admin Profit page.
 */
export function computeOwnerStats(jobs, invoices, todayIso, extras = [], payouts = []) {
  const j  = jobs || [];
  const inv = invoices || [];

  // One pass instead of three. Same order and membership as the old
  // filter(isJobDone) → filter(isJobPaid) / filter(!isJobPaid) chain, so every
  // sum below adds the same numbers in the same sequence.
  const done = [], donePaid = [], doneUnpaid = [];
  for (const x of j) {
    if (!isJobDone(x)) continue;
    done.push(x);
    if (isJobPaid(x)) donePaid.push(x); else doneUnpaid.push(x);
  }

  // Revenue uses ownerRevenue(j) so contractor sub-jobs (Dazzle/Northern)
  // only contribute Sam's slice, not the gross "list price". Without this,
  // a $200 Dazzle house would inflate revenue by the full $200 even though
  // Sam only ever collects $120 of it.
  const sumRevenue = (arr) => arr.reduce((s, x) => s + ownerRevenue(x), 0);
  // Cleaner cut sum that EXCLUDES Sam's own jobs. Sam is the owner — his
  // "cut" stays in the company, so it's not a business expense. Matches
  // the /admin Profit page logic exactly.
  const isSamCleaner = (jb) => isOwner(jb?.cleaner);
  // Accumulate directly — the filter() built a throwaway copy of the job list
  // on every call, and this runs twice per computeOwnerStats.
  const sumCut   = (arr) => { let s = 0; for (const x of arr) if (!isSamCleaner(x)) s += jobCut(x); return s; };
  const sumSale  = (arr) => arr.reduce((s, x) => s + salesCut(x), 0);

  const revenueCollected   = sumRevenue(donePaid);
  const revenueDoneBooked  = sumRevenue(done);
  const revenueBookedTotal = sumRevenue(j);   // EVERY job ever scheduled, regardless of status
  const cleanerPayoutPaid  = sumCut(donePaid);
  const cleanerPayoutOwed  = sumCut(doneUnpaid);
  const cleanerPayoutTotal = cleanerPayoutPaid + cleanerPayoutOwed;

  // Sales commissions tied to client-paid done jobs (what Sam actually owes
  // to Ian as commission, regardless of whether Ian has been paid yet).
  // Pipeline = done sales where the client hasn't paid yet.
  const salesCommissionsCollected = sumSale(donePaid);
  const salesCommissionsPipeline  = sumSale(doneUnpaid);

  // Crew bonuses + deductions logged in cleanerExtras. The "Pay Pre Data
  // Loss" markers count too — they represent real historical payouts that
  // came out of Sam's pocket before the data wipe, so they're a real cost
  // against lifetime profit. Excluding Sam's own extras (he's the owner;
  // a bonus to himself isn't a business expense).
  const bonusesNet = (extras || [])
    .filter(e => !isOwner(extraCleanerOf(e)))
    .reduce((s, e) => s + extraSignedAmount(e), 0);

  // Invoice "what's owed" / "what was collected" uses grand (HST-included)
  // since that's what the customer actually pays. Falls back to total + 13%
  // for legacy invoices missing the breakdown.
  // AR amounts reuse the shared invoiceDue() — grand if stamped, else
  // total + 13% — so the owner cockpit and the customer share links agree
  // to the cent. (Was an inline duplicate of format.js invoiceDue.)
  // One pass over invoices. This was three separate scans (the open filter ran
  // twice — once for the sum, once just to count it) plus two intermediate
  // arrays. Each bucket still accumulates its own subsequence in order.
  //
  // The rate passed is the DOCUMENT'S own (documentHstRate), not the compiled
  // default and not the owner's live setting. An invoice with `grand` stamped
  // ignores the rate entirely; one without it grosses up at the rate it was
  // issued at, which is the only defensible answer once write paths start
  // stamping `hstRate`. Bit-identical against today's data — no real invoice
  // carries an hstRate, and the ones that do carry 0.13, which IS HST_RATE.
  let arOpenTotal = 0, arOpenCount = 0, arPaidTotal = 0;
  for (const i of inv) {
    const due = invoiceDue(i, documentHstRate(i));
    if (isInvoicePaid(i)) arPaidTotal += due;
    // Open means what is still to come in: a settled deposit or a part
    // payment is already in the bank.
    else { arOpenCount += 1; arOpenTotal += invoiceBalance(i, documentHstRate(i)); }
  }

  // NET profit collected = revenue from client-paid jobs minus EVERY
  // labor/commission liability that came from those jobs:
  //   − cleaner cuts on paid jobs (the 30-35% labor cost)
  //   − sales commissions on paid jobs (Ian's 30%/40% cut)
  //   − net of all bonuses & deductions Sam has logged
  // This is the SAME math the /admin Profit page uses, so the two surfaces
  // agree. Previously Owner Drill subtracted only cleaner payouts, making
  // profit look ~3-4× higher than the Profit page total ($16k vs $3.5k).
  const profitCollected = Math.round(
    (revenueCollected - cleanerPayoutPaid - salesCommissionsCollected - bonusesNet) * 100
  ) / 100;

  // Buckets — what about *today*, *this week*, *this month*?
  const today = todayIso || (() => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  })();
  const monthPrefix = today.slice(0, 7);
  // diffDaysFromToday() re-parsed `today` into a Date on EVERY call, so the
  // week bucket allocated two Date objects per done job. The anchor is
  // loop-invariant — parse it once. Falsy iso used to yield Infinity (never in
  // range); the explicit guard keeps that exact answer.
  const todayMs = dayMs(today);
  const inMonth = (iso) => (iso || '').startsWith(monthPrefix);
  const inWeek  = (iso) => {
    if (!iso) return false;
    const d = Math.round((todayMs - dayMs(iso)) / 86_400_000);
    return d >= 0 && d < 7;
  };
  const isToday = (iso) => iso === today;

  // One pass over `done` for all four buckets (was four separate scans).
  const monthDone = [], monthDonePd = [], weekDone = [], todayDone = [];
  for (const x of done) {
    const d = x.date;
    if (inMonth(d)) { monthDone.push(x); if (isJobPaid(x)) monthDonePd.push(x); }
    if (inWeek(d))  weekDone.push(x);
    if (isToday(d)) todayDone.push(x);
  }

  return {
    revenueCollected,
    revenueDoneBooked,
    revenueBookedTotal,
    cleanerPayoutPaid,
    cleanerPayoutOwed,
    cleanerPayoutTotal,
    salesCommissionsCollected,
    salesCommissionsPipeline,
    bonusesNet,
    arOpenTotal, arOpenCount, arPaidTotal,
    profitCollected,
    // Period profits — same NET formula as the lifetime one, scoped to month.
    profitMonth: (() => {
      const monthPaid = monthDonePd;
      const monthRevenue   = sumRevenue(monthPaid);
      const monthCleanerPay = monthPaid.reduce((s, x) => s + jobCut(x), 0);
      const monthSalesComm  = monthPaid.reduce((s, x) => s + salesCut(x), 0);
      const monthBonuses = (extras || [])
        .filter(e => !isDataLossExtra(e))
        .filter(e => (e.date || '').startsWith(monthPrefix))
        .reduce((s, e) => s + extraSignedAmount(e), 0);
      return Math.round((monthRevenue - monthCleanerPay - monthSalesComm - monthBonuses) * 100) / 100;
    })(),
    revenueMonth: sumRevenue(monthDonePd),
    revenueWeek: weekDone.filter(isJobPaid).reduce((s, x) => s + ownerRevenue(x), 0),
    revenueToday: todayDone.filter(isJobPaid).reduce((s, x) => s + ownerRevenue(x), 0),
    counts: {
      doneTotal: done.length,
      donePaid: donePaid.length,
      doneUnpaid: doneUnpaid.length,
      monthDone: monthDone.length,
      weekDone: weekDone.length,
      todayDone: todayDone.length
    }
  };
}

// REVENUE COLLECTED bucketed into the trailing 12 weeks (paid jobs by
// job.date), oldest first, index 11 = the current week. A plain number series
// — there are no charts in this app; OwnerDrill reads it for the week facts
// and states each bucket as a figure in the Weekly P&L ledger.
// Uses ownerRevenue(j) — NOT raw j.total — so contractor sub-jobs (Dazzle 60%,
// Northern flat) contribute only Sam's slice, exactly like the headline
// `revenueCollected` KPI in computeOwnerStats. Summing raw total here made the
// weekly figures overstate revenue and silently disagree with the number the
// same drill prints above them.
export function weeklyOwnerRevenue(jobs, todayIso) {
  const today0 = new Date((todayIso || '') + 'T12:00:00');
  if (isNaN(today0.getTime())) return new Array(12).fill(0);
  const t0 = today0.getTime();   // hoisted: `today0 - jd` re-coerced the Date per job
  const out = new Array(12).fill(0);
  for (const j of jobs || []) {
    if (!isJobDone(j) || !isJobPaid(j) || !j.date) continue;
    const jd = new Date(j.date + 'T12:00:00');
    const dayDiff = Math.floor((t0 - jd.getTime()) / 86_400_000);
    const weekIdx = 11 - Math.floor(dayDiff / 7);
    if (weekIdx >= 0 && weekIdx < 12) {
      out[weekIdx] += ownerRevenue(j);
    }
  }
  return out;
}

// NET PROFIT bucketed into the trailing 12 weeks, same shape and indexing as
// weeklyOwnerRevenue above (a number series, not a plot). Mirrors the headline
// profitCollected formula per job: ownerRevenue − cleaner cut (excluding Sam's
// own, since the owner's labor stays in the company) − sales commission. The
// only headline term not represented is bonusesNet, which isn't
// per-job-attributable and so can't be bucketed by week here. Previously this
// subtracted only jobCut and counted raw total, so each bucket read as
// gross-minus-labor and overstated profit versus the KPI.
export function weeklyOwnerProfit(jobs, todayIso) {
  const today0 = new Date((todayIso || '') + 'T12:00:00');
  if (isNaN(today0.getTime())) return new Array(12).fill(0);
  const t0 = today0.getTime();   // hoisted: `today0 - jd` re-coerced the Date per job
  const out = new Array(12).fill(0);
  for (const j of jobs || []) {
    if (!isJobDone(j) || !isJobPaid(j) || !j.date) continue;
    const jd = new Date(j.date + 'T12:00:00');
    const dayDiff = Math.floor((t0 - jd.getTime()) / 86_400_000);
    const weekIdx = 11 - Math.floor(dayDiff / 7);
    if (weekIdx >= 0 && weekIdx < 12) {
      const cleanerCost = isOwner(j.cleaner) ? 0 : jobCut(j);
      out[weekIdx] += ownerRevenue(j) - cleanerCost - salesCut(j);
    }
  }
  return out;
}

// Per-cleaner contribution breakdown — used in Owner drill to show
// "I owe Duk X, Chris Y, Sam Z…"
export function ownerPayoutByCleaner(jobs) {
  const map = new Map();
  for (const j of jobs || []) {
    if (!isJobDone(j) || !j.cleaner) continue;
    const k = String(j.cleaner).toLowerCase().trim();
    if (!map.has(k)) map.set(k, { key: k, label: j.cleaner, paid: 0, owed: 0, total: 0 });
    const row = map.get(k);
    const cut = jobCut(j);
    row.total += cut;
    if (isJobPaid(j)) row.paid += cut; else row.owed += cut;
  }
  return Array.from(map.values()).sort((a, b) => b.total - a.total);
}
