// THE STORE — single source of truth for live Firestore data + the active user.
//
// Post-auth migration:
//   `currentUser` is the Firebase Auth user (set by App.svelte via watchAuth).
//   `viewAs` is a DERIVED field — admins resolve to 'admin' (or a chosen
//   override for "view as cleaner" dev UX); cleaners resolve to their own
//   lowercased username so the existing scope rules keep working.
//
// ══════════════════════════════════════════════════════════════════════════
// TABLE OF CONTENTS
// ══════════════════════════════════════════════════════════════════════════
// This file holds EIGHT unrelated concerns. It has not been split (see the
// split plan at the bottom of this banner) so every section is fenced with a
// `// ═══ §N ` banner you can jump between. Search `§` to walk them.
//
//   §1  STATE ................. the `store` $state object + every field's
//                               contract. Nothing outside this file assigns
//                               to it except through the mutations in §9.
//   §2  AUTH & ROLE ........... currentUser → viewAs derivation, isAdminView /
//                               canManage / viewerName, the view-as override.
//   §3  SCOPE ................. memoized cleaner scoping (scopedJobs /
//                               scopedClients / scopedInvoices) + the crew
//                               name list the viewer picker reads.
//   §4  CREW ROSTER ........... recomputeCleaners() — the derived
//                               [{name, phone}] merge DaySheet texts from.
//   §5  QUOTE SERIALIZATION ... normalizeQuote / denormalizeQuote, the
//                               two-way bridge to the legacy cwc/quotes shape.
//   §6  SUBSCRIPTION LIFECYCLE  start/stopSubscription, applyData, the
//                               one-time id backfill, the fat-doc size probe.
//   §7  THE WRITE CORE ........ patchData / patchQuotes — optimistic apply,
//                               transactional write, and the ROLLBACK that
//                               undoes the optimistic apply when the write is
//                               refused. Every mutation in §9 goes through it.
//   §8  PUBLIC SHARES ......... share-token minting for the customer-facing
//                               /?share= portal (invoice / quote / bundle).
//                               Physically sits INSIDE §9a: the quote writers
//                               on both sides of it re-mint shares, so the
//                               token resolver lives between them.
//   §9  MUTATIONS ............. ~45 exported writers, in file order:
//                                 §9a quotes          §9f job money
//                                 §9b commercial      §9g clients + leads
//                                 §9c contractors     §9h invoices
//                                 §9d jobs            §9i crew + payouts
//                                 §9e recurring       §9j chase ladder
//
// INVARIANTS THAT HOLD ACROSS ALL OF IT
//   · Every write goes through patchData() or patchQuotes(). Nothing calls
//     firestore.js directly. That is what makes the wipe-guard, the write
//     chain, the optimistic rollback and the audit stamps universal.
//   · Patch builders must be PURE functions of the raw doc they are handed.
//     They run at least twice — once for the optimistic mirror, once per
//     transaction attempt — so any side effect inside one double-fires.
//     Count/collect into a variable declared OUTSIDE the builder and ASSIGN
//     (never `+=`) inside it; see bulkUpdateJobs for the pattern.
//   · Nothing auto-fires. No mutation here creates a job, sends a message or
//     charges a card without a human having pressed a button.
//
// SPLIT PLAN (deferred — too much blast radius mid-flight)
//   store.state.js      §1 §2 §3 §4  — state + derivation, no writes
//   store.quotes.js     §5 §9a       — the cwc/quotes doc end to end
//   store.sync.js       §6 §7        — subscriptions + the write core
//   store.shares.js     §8           — publicShares minting
//   store.mutations.js  §9b…§9j      — the domain writers
//   store.svelte.js     re-exports all of the above, so no call site moves.
//   Do it in that order; §7 is the only one with cross-file state
//   (pendingWrites, sessionEpoch, quotesRaw) and needs a small internal
//   module to own it.

import { subscribeToData, subscribeToQuotes, subscribeToCrewPcts, writeDataPatch, writeDataPatchTx, writeQuotesPatchTx, writePublicShare, resetLossBudgets, db } from './firestore.js';
// Share-token hardening needs two things firestore.js doesn't wrap: an
// existence probe on publicShares (so an already-minted doc keeps its id) and
// the deleteField() sentinel (so PII already written to a world-readable doc
// is scrubbed on the next re-mint). Same SDK instance — Vite dedupes.
import { doc as fsDoc, getDoc as fsGetDoc, deleteField } from 'firebase/firestore';
import { DEMO } from './demo.js';
import { todayISO, toDateString, normalizeInvoiceItems, invoiceFallbackLine, invoiceTotals, invoiceDue, subtotalOf, subtotalBreakdown, discountValueOf, lineAmountOf, quoteValue } from './format.js';
// documentHstRate is THE per-document rate resolver — clamped to 0..0.5, so a
// row carrying the percent-as-number `hstRate: 13` cannot gross a customer's
// share doc up 1300%. This store used to keep a private `docHstRate()` copy
// that accepted ANY finite number: the drill clamped and the share link did
// not, so the same invoice read $X in the app and $14X on the customer's page.
// One definition now; pay.js imports only format.js, so there is no cycle.
import { pctForCleaner, jobCut, salesCut, isJobDone, isJobPaid, normCleaner, isMyJob, documentHstRate, ADMIN_VIEWER_KEY, SALES_PCT } from './pay.js';
// The trade vocabulary registry. It imports format.js and catalog.js and is
// documented as never importing settings.svelte.js or store.svelte.js, so
// there is no cycle. `identity` is a namespace import ON PURPOSE — see below.
import { serviceTitleLabel, serviceNoun, defaultJobHours } from './trades.js';
import * as identity from './business.js';

// ═══ THE SERVICE DEFAULT ON THE WRITE PATH ═══════════════════════════════
// Seven places in this file used to stamp the literal string 'Window Cleaning'
// into a PERSISTED row: the job created by createJob(), the plan created by
// createSeries(), the job minted from a plan by bookSeriesOccurrence(), the
// auto line-item description on three invoice paths, and the `service`
// headline on the world-readable invoice share doc.
//
// That is not a label — it is data. It lands in Firestore, then flows onto the
// customer's invoice, the client statement, and the {service} token in the SMS
// their customer receives. A landscaping crew running this software would have
// "Window Cleaning" written into their book permanently; no display-layer fix
// repairs a row that is already wrong.
//
// SO IT RESOLVES, and the resolver already existed: trades.js's
// serviceTitleLabel() is documented in its own source as the replacement for
// exactly these fallbacks, and it carries the write-path warning that matters
// (changing the resolver changes what NEW rows say; historical rows keep the
// string they were written with, which is correct — an invoice must not
// re-word itself years later).
//
// BYTE-IDENTICAL FOR CWC, VERIFIED, NOT ASSUMED. trades.js's resolvers are not
// installed by main.js today, and even installed they read
// `settings.trade.vocabulary.*` first, which CWC has never written. Both paths
// land on TRADES['window-cleaning'].serviceTitle === 'Window Cleaning' — the
// exact string every one of these sites wrote before. serviceNoun({cap:true})
// is likewise exactly 'Window cleaning' for the one site that wrote sentence
// case.
//
// THE business.js HOOK. Program item 8 names `defaultService()` from
// business.js as the contract. That export does not exist yet, and business.js
// says in its own header that trade vocabulary belongs in the trade seam and
// not in the identity seam — so this consumes trades.js and lets a future
// business.js resolver win the moment it ships, with no call site moving.
// Whoever writes it: it MUST resolve to 'Window Cleaning' for CWC, and it must
// NOT be derived from a trade's suggested-services list (window cleaning's
// first suggestion is 'Window Cleaning · Interior', which would silently start
// stamping a different string onto live jobs and live invoice line items).
//
// Callers HOIST it out of the patchData builder (one evaluation per mutation,
// captured by the closure) for the same reason `who` and `nowIso` are hoisted:
// a builder runs optimistically and again on every transaction attempt, and
// the value it writes must not depend on which run it was.
const defaultService = () => identity.defaultService?.() || serviceTitleLabel();

// ═══ §1 STATE ════════════════════════════════════════════════════════════
// The one $state object the whole app reads. Every array here is replaced
// WHOLESALE on write (never mutated in place) — that reference-identity
// contract is what the scope memos in §3 and the rollback ledger in §7 both
// depend on, so keep it.

const VIEW_OVERRIDE_KEY = 'cwc-v2:viewAsOverride';

function loadInitialViewOverride() {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(VIEW_OVERRIDE_KEY) || null;
}

export const store = $state({
  loadState: 'loading',
  error: null,
  raw: null,
  // True while the current snapshot is from IndexedDB persistence, before
  // the fresh Firestore read has reconciled. UI can show a "syncing…" pill.
  fromCache: false,
  // ─── Fat-doc size probe (READ-ONLY — written by recomputeDocBytes) ───
  // Accounted size of the whole cwc/data document as of the last snapshot,
  // and that size as a percent of Firestore's 1 MiB per-document ceiling.
  // null / 0 until the first snapshot lands. See recomputeDocBytes below for
  // why this is instrumented at all; surfaced as one quiet line on Admin.
  docBytes: null,
  docPct: 0,
  // raw arrays (unscoped, the source of truth)
  clients: [],
  jobs: [],
  invoices: [],
  leads: [],
  payments: [],
  commercialJobs: [],
  quotes: [],
  templates: [],
  // Mass-SMS campaign records (drafts + send history) — see campaigns.svelte.js.
  // Fastest-growing array in the doc; growth math + the pruning decision are
  // documented at the assignment site in applyData.
  campaigns: [],
  // Outbound SMS the operator has written but NOT sent — see drafts.svelte.js.
  // Kept in the fat doc on purpose: a reply run gets started on a laptop and
  // finished on a phone in a truck, and a draft that only exists in one tab
  // is a draft that gets written twice. Volume is bounded by how many people
  // replied to one campaign (tens, not thousands) and every send clears its
  // own row, so this array drains rather than grows.
  smsDrafts: [],
  // Custom email signature — under every curated send (emailTemplates.js).
  emailSignature: '',
  // Recurring series — standing regular-cleaning / subscription plans.
  // See recurring.js; jobs are booked one occurrence at a time (no auto-fire).
  recurringSeries: [],
  // Crew payout audit trail (legacy). cleanerExtras = manual ± adjustments
  // booked against a cleaner (gas, tools, bonus, cash advance). payoutRecords
  // = settled payouts (we've handed over $X to crewMember on date). Both feed
  // into computePayStats' netOwed math.
  cleanerExtras: [],
  payoutRecords: [],
  // Contractor batches — Dazzle / Northern subcontracting dispatches.
  // Each batch wraps a set of regular jobs (tagged with contractorBatchId).
  // See lib/contractors.js for the math + storage shape.
  contractorBatches: [],
  // Crew roster — the phone-book layer the derived crew list never had.
  // Fat-doc array of { name, phone, ratePct? } records; write through
  // upsertCrewMember() only. Matching is by lowercased trimmed name (the
  // same loose spelling contract the pay math uses for j.cleaner).
  crewRoster: [],
  // Derived merge of crewRoster over the distinct job.cleaner names —
  // the [{ name, phone }] contract DaySheet's "Text to crew" reads.
  // READ-ONLY: rebuilt by recomputeCleaners(); never assign elsewhere.
  cleaners: [],
  // ─── Owner-editable settings (the tunables layer) ───
  // Raw `settings` map off cwc/data. This is the OVERRIDE layer only: it holds
  // a value ONLY where the owner has deliberately changed one. An empty object
  // (the state on the day this shipped) means "every tunable is at its
  // compiled-in default", and the app behaves exactly as it did before.
  //
  // NOTHING should read this map directly. Every read goes through
  // lib/settings.svelte.js, which coerces + validates each value and falls back
  // to the compiled constant on anything missing or corrupt — so a bad value in
  // Firestore can never produce a wrong money number. Writes go through
  // saveSetting() / resetSetting() there, which patch this same field.
  //
  // Shape (see SETTINGS_SPECS in settings.svelte.js for the full contract):
  //   { pricing: { catalog: { 'wc-int': { rate: 6 } } },
  //     tax: { hstRate: 0.13, includeHstByDefault: true },
  //     business: { reviewUrl: '…' },
  //     pay: { cleanerPct: { duk: 0.30 }, salesPct: { ian: { direct: 0.40 } },
  //            contractorOwnerPct: { dazzle: 0.60 }, defaultCleanerPct: 0.30 },
  //     thresholds: { staleLeadDays: 7, … },
  //     auditLog: [ { at, by, path, label, from, to } ],  // reserved, capped
  //     updatedAt, updatedBy }                            // reserved
  settings: {},
  // The legacy app's crew-rate doc (cwc/crewPcts), read ONLY to compare
  // against the compiled pay constants — see crewPctDivergence() in
  // settings.svelte.js. Nothing here feeds the pay math.
  legacyCrewPcts: null,
  legacyCrewPctsLoaded: false,
  // ─── Auth ───
  authState: 'loading',   // 'loading' | 'unauthed' | 'authed'
  currentUser: null,       // { uid, email, displayName, role, claims }
  // Admin "view as cleaner" override — null = view as self (admin).
  // Cleaners cannot set this; ignored when current user is not admin.
  viewAsOverride: loadInitialViewOverride(),
  // viewAs string preserved for backward compat with existing scope helpers.
  // Derived from currentUser by recomputeViewAs() — never set directly.
  viewAs: null
});

// ═══ §2 AUTH & ROLE DERIVATION ═══════════════════════════════════════════
// `viewAs` is never assigned directly — it is derived from currentUser +
// viewAsOverride by recomputeViewAs(), which every setter below calls. Three
// predicates read off it, and they are NOT interchangeable:
//   isAdminView() — owner money only (payouts, profit drill, AR-as-owner)
//   canManage()   — full operator (admin/owner/sales): see + edit everything
//   currentRole() — internal; which scope rule applies to the ACTIVE view

function recomputeViewAs() {
  const u = store.currentUser;
  if (!u) { store.viewAs = null; return; }
  if (u.role === 'admin' || u.role === 'owner') {
    store.viewAs = store.viewAsOverride || 'admin';
  } else {
    store.viewAs = (u.displayName || u.email.split('@')[0] || '').toLowerCase().trim();
  }
}

export function isAdminView() {
  const u = store.currentUser;
  if (!u) return false;
  return (u.role === 'admin' || u.role === 'owner') && !store.viewAsOverride;
}

// "Manager view" — admins/owners and salespeople (Ian). Sales acts as a
// full operator: can see all clients/jobs/invoices, add+edit them, do
// scheduling, message clients. The ONLY thing locked behind isAdminView()
// is owner-money stuff (cleaner payouts, profit drill, AR-as-owner view).
//
// Use this for affordances like "show all data", "show add button", "drag
// jobs in calendar", "edit any job". Use isAdminView() only for money.
export function canManage() {
  const u = store.currentUser;
  if (!u) return false;
  if (u.role === 'admin' || u.role === 'owner') {
    // Even owners revert to scoped view when impersonating a cleaner.
    return !store.viewAsOverride;
  }
  // Sales is a full operator (admin minus money cockpit).
  return u.role === 'sales';
}

export function viewerName() {
  const u = store.currentUser;
  if (!u) return '';
  // If admin is viewing-as a cleaner, show that cleaner's name so audit
  // stamps reflect who they're impersonating.
  if (store.viewAsOverride) return capFirst(store.viewAsOverride);
  return u.displayName || capFirst(u.email.split('@')[0]);
}

function capFirst(s) {
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Called by App.svelte's auth watcher. Null = signed out.
 * WRITES (local only, never Firestore): store.currentUser, store.authState,
 * store.viewAsOverride (cleared on sign-out), store.viewAs (derived).
 * GUARANTEES: viewAs is always consistent with the user just set — no caller
 * ever has to recompute it. Does NOT touch the data arrays; App.svelte calls
 * this BEFORE stopSubscription(), which is what clears those.
 */
export function setCurrentUser(u) {
  store.currentUser = u;
  store.authState = u ? 'authed' : 'unauthed';
  if (!u) store.viewAsOverride = null;
  recomputeViewAs();
}

/**
 * Admin-only: temporarily view as a specific cleaner (or null = self).
 * WRITES: store.viewAsOverride + store.viewAs (local), and localStorage
 * `cwc-v2:viewAsOverride` so the choice survives a reload.
 * GUARANTEES: a no-op for anyone who is not admin/owner — a cleaner cannot
 * escalate by calling it. Never writes Firestore.
 */
export function setViewAsOverride(value) {
  const u = store.currentUser;
  if (!u || (u.role !== 'admin' && u.role !== 'owner')) return;
  store.viewAsOverride = value || null;
  if (typeof localStorage !== 'undefined') {
    try {
      if (value) localStorage.setItem(VIEW_OVERRIDE_KEY, value);
      else localStorage.removeItem(VIEW_OVERRIDE_KEY);
    } catch (e) { /* ignore */ }
  }
  recomputeViewAs();
}

/**
 * Legacy alias used throughout the app. `'admin'` means "back to myself".
 * WRITES: same as setViewAsOverride. GUARANTEES: same admin-only gate.
 */
export function setViewAs(value) {
  setViewAsOverride(value === 'admin' ? null : value);
}

// ═══ §3 SCOPE ════════════════════════════════════════════════════════════
// The scope predicate now lives in pay.js — see isMyJob's JSDoc there for the
// exact semantics and why each clause is what it is.
//
// This file used to carry a SECOND implementation that disagreed with the pay
// math in three ways, so what a person SAW and what they were PAID could
// differ: it folded only 'me (owner)' (not 'me'/'owner') so a job stamped
// cleaner:'Owner' paid Sam while staying invisible in his list; it accepted
// any '<person>-<channel>' soldBy tag so a job tagged 'ian-referral' appeared
// in Ian's list but paid $0 and was excluded from his commission stats; and
// it called viewAs.toLowerCase() with no null guard. One predicate, one
// answer.

function currentRole() {
  // Follow the active view. When Sam (admin) is "Viewing as Ian", the
  // role for scoping/filtering purposes should be 'sales' so jobs filter
  // by soldBy attribution, not by cleaner assignment. Detect via the
  // SALES list (currently just Ian; future-proof if more sales added).
  const va = (store.viewAs || '').toLowerCase().trim();
  if (va && SALES_LIST.has(va)) return 'sales';
  return store.currentUser?.role || 'cleaner';
}
// Set of known salesperson keys, derived from the commission table in pay.js
// so a new salesperson only has to be added in ONE place. (The old hand-kept
// `new Set(['ian'])` copy carried a note about avoiding an import cycle —
// stale: pay.js imports format.js only, never this module, and store.svelte.js
// has imported pay.js since the auto-invoice work.)
const SALES_LIST = new Set(Object.keys(SALES_PCT));

// Memoized cleaner scope — scopedClients/scopedInvoices both need the scoped
// job list + its clientId Set; uncached, a page calling all three getters
// filtered store.jobs three times and built two Sets per render pass. Every
// write path replaces the arrays wholesale (snapshot + optimistic patch both
// assign `store.jobs = …`), so reference identity of store.jobs is a sound
// cache key. The key fields are still READ on every call, which keeps a
// caller's $derived tracking them.
let _scopeMemo = null;
function cleanerScope() {
  const jobs = store.jobs;
  const viewAs = store.viewAs;
  const user = store.currentUser;
  const override = store.viewAsOverride;
  const m = _scopeMemo;
  if (m && m.jobs === jobs && m.viewAs === viewAs && m.user === user && m.override === override) {
    return m;
  }
  const role = currentRole();
  const scoped = jobs.filter(j => isMyJob(j, viewAs, role));
  _scopeMemo = {
    jobs, viewAs, user, override,
    scoped,
    clientIds: new Set(scoped.map(j => j.clientId))
  };
  return _scopeMemo;
}

// Public scoped getters — components call these instead of importing $derived.
// Manager view (admin + sales) sees everything; cleaners see only their own.
/**
 * Jobs the active viewer is allowed to see. WRITES NOTHING.
 * GUARANTEES: manager view gets the live array by reference; a cleaner gets
 * only jobs isMyJob() claims for them — the SAME predicate the pay math uses,
 * so what a person sees and what they are paid can never disagree. The result
 * is memoized and must be treated as READ-ONLY by callers.
 */
export function scopedJobs() {
  if (canManage()) return store.jobs;
  return cleanerScope().scoped;
}

// The filtered results are cached ON the scope memo, keyed by the source
// array's identity — same wholesale-replacement invariant the memo above
// documents. Dashboard and CommandPalette each call these from several
// derivations per pass; uncached, every one of them re-filtered the full
// client/invoice list. `store.clients` / `store.invoices` are still READ on
// every call, so a caller's $derived keeps tracking them.
/**
 * Clients the active viewer is allowed to see. WRITES NOTHING.
 * GUARANTEES: a cleaner sees only clients attached to a job of theirs. Cached
 * on the scope memo; READ-ONLY to callers.
 */
export function scopedClients() {
  if (canManage()) return store.clients;
  const scope = cleanerScope();
  const clients = store.clients;
  if (scope.clientsSrc !== clients) {
    scope.clientsSrc = clients;
    scope.clientsOut = clients.filter(c => scope.clientIds.has(c.id));
  }
  return scope.clientsOut;
}

/**
 * Invoices the active viewer is allowed to see. WRITES NOTHING.
 * GUARANTEES: a cleaner sees only invoices for clients they've worked for.
 * Cached on the scope memo; READ-ONLY to callers.
 */
export function scopedInvoices() {
  if (canManage()) return store.invoices;
  const scope = cleanerScope();
  const invoices = store.invoices;
  if (scope.invoicesSrc !== invoices) {
    scope.invoicesSrc = invoices;
    scope.invoicesOut = invoices.filter(i => scope.clientIds.has(i.clientId));
  }
  return scope.invoicesOut;
}

// Cleaner names available (for the viewAs picker).
//
// Memoized on the identity of store.jobs. This walks EVERY job (normalizing
// each cleaner name) and sorts — and it is called from the Shell's viewer menu
// during render AND from recomputeCleaners on every snapshot, so the same
// answer was being rebuilt from scratch several times per pass. Same
// wholesale-replacement reasoning as _scopeMemo above; the returned array is
// treated as read-only by both callers.
let _cleanerOptsMemo = null;
export function cleanerOptions() {
  const jobs = store.jobs;
  if (_cleanerOptsMemo && _cleanerOptsMemo.jobs === jobs) return _cleanerOptsMemo.out;
  const out = buildCleanerOptions(jobs);
  _cleanerOptsMemo = { jobs, out };
  return out;
}

function buildCleanerOptions(jobs) {
  // Consolidate aliases ('me', 'me (owner)', 'owner' → 'sam') so the
  // viewer picker doesn't show duplicates of the same person. Uses pay.js's
  // normCleaner — the exact same alias folding the pay math applies — rather
  // than the byte-identical inline copy that used to live here and could
  // silently drift from it.
  const set = new Set();
  for (const j of jobs) {
    if (j.cleaner) set.add(normCleaner(j.cleaner));
  }
  // Pre-seed known active cleaners so they always appear, even when there
  // are no jobs assigned yet (Kevin was missing from the picker because no
  // jobs had his name on them yet).
  for (const k of ['duk', 'kevin', 'chris', 'shiro']) set.add(k);
  // Sam is the owner — he has a dedicated "Myself · Owner" entry at the top
  // of the picker. Don't duplicate him in the cleaner list. Ian sells, never
  // cleans — exclude him too so the picker only shows real cleaning crew.
  set.delete('sam');
  set.delete('ian');
  return Array.from(set).filter(Boolean).sort();
}

// ═══ §4 CREW ROSTER DERIVATION ═══════════════════════════════════════════
// Rebuild `store.cleaners` — the [{ name, phone, ratePct? }] roster contract
// DaySheet's crew texting (and any future crew-comms surface) consumes.
// Derived crew names (same normalized keys as the viewAs picker) seed the
// list so every active cleaner appears even before a roster record exists;
// crewRoster entries then overlay by lowercased name, so roster fields
// (phone, ratePct, canonical spelling) always win. Roster-only members
// (e.g. Ian, who never appears in j.cleaner) are appended.
//
// Same explicit-recompute idiom as recomputeViewAs — called from every path
// that replaces store.jobs or store.crewRoster (applyData, patchData's
// optimistic branch, maybeBackfillIds).
function recomputeCleaners() {
  const byKey = new Map();
  for (const key of cleanerOptions()) {
    byKey.set(key, { name: capFirst(key), phone: '' });
  }
  for (const m of (store.crewRoster || [])) {
    const key = String(m?.name || '').toLowerCase().trim();
    if (!key) continue;
    const base = byKey.get(key) || { name: String(m.name).trim(), phone: '' };
    byKey.set(key, { ...base, ...m, name: String(m.name).trim() || base.name });
  }
  store.cleaners = Array.from(byKey.values());
}

let unsub = null;
let unsubQuotes = null;
let unsubCrewPcts = null;
let backfillRan = false;
// Raw shape of cwc/quotes doc (separate from cwc/data). Keeps `quotes`,
// `nextQuoteNum`, `updatedAt`. We keep the raw around so writers can
// merge against the latest server state in the transactional patch.
let quotesRaw = null;
// While > 0, in-flight writes; cache snapshots are ignored so the optimistic
// local update doesn't get clobbered by a delayed cache replay.
let pendingWrites = 0;
// Bumped by stopSubscription(). A write that was in flight across a user swap
// resolves into a session that is no longer its own; its rollback ledger (§7)
// refers to the PREVIOUS account's arrays and must not be replayed over the
// new session's data. Everything that survives an await compares this.
let sessionEpoch = 0;
// Bumped by applyData(). Lets the rollback tell "nothing has landed since I
// painted" from "the server has spoken" for the one optimistic field that is
// a primitive (emailSignature) and so has no reference identity to test.
let snapshotSeq = 0;

// ═══ §5 QUOTE SERIALIZATION ══════════════════════════════════════════════
// ─── Quote shape normalizer ────────────────────────────────────────────────
// Legacy app stores quotes in cwc/quotes with this shape:
//   { num, clientId, clientName, clientPhone, clientEmail, clientAddress,
//     service, lines:[{qty,desc,price}], subtotal, hst, grand, deposit,
//     depositPct, balance, status, date, expires, createdAt, updatedAt,
//     notes, includeHst }
// v2 QuoteDrill expects:
//   { id, items:[{description,qty,rate,amount,kind}], title,
//     contactName, contactPhone, contactEmail, contactAddress,
//     totalOverride, ... }
// We keep BOTH shapes on the object: legacy fields stay so writes round-trip
// to the legacy app correctly; v2 fields are computed aliases.
/**
 * Legacy cwc/quotes row → the shape QuoteDrill reads. WRITES NOTHING — pure.
 * GUARANTEES: both field generations survive on the returned object, so a
 * normalized quote can be handed straight back to denormalizeQuote and
 * round-trip to the legacy CRM without losing a field.
 */
export function normalizeQuote(q) {
  if (!q) return q;
  const id = q.id ?? q.num ?? null;
  const items = Array.isArray(q.items) && q.items.length
    ? q.items
    : (Array.isArray(q.lines) ? q.lines.map(l => ({
        description: l.description || l.desc || '',
        qty: Number(l.qty) || 1,
        rate: Number(l.rate ?? l.price) || 0,
        amount: Number(l.amount) || ((Number(l.qty) || 1) * (Number(l.rate ?? l.price) || 0)),
        kind: l.kind || 'item'
      })) : []);
  return {
    ...q,
    id,
    items,
    title: q.title || q.service || '',
    contactName:    q.contactName    || q.clientName    || '',
    contactPhone:   q.contactPhone   || q.clientPhone   || '',
    contactEmail:   q.contactEmail   || q.clientEmail   || '',
    contactAddress: q.contactAddress || q.clientAddress || '',
    // If the legacy quote came with a `grand`, treat it as the override total
    // so v2's display matches what the customer was sent. New v2 quotes
    // set this explicitly when the user overrides the computed total.
    totalOverride: q.totalOverride !== undefined
      ? q.totalOverride
      : (typeof q.grand === 'number' ? q.grand : null)
  };
}

// ─── The legacy `lines[]` mirror — ONE rule for it ────────────────────────
// The legacy customer portal renders `lines: [{qty, desc, price}]` and prices
// each row as qty × price. Two hand-rolled copies of this map (here and in
// mintBundleShare) both wrote `price: Number(it.rate) || 0`, which broke the
// customer's line list on two axes:
//   • A v2 row whose money lives only in `amount` — the catalog and
//     percent paths write `rate: 0` with the real figure in `amount` — mirrored
//     to the legacy page as a $0 line.
//   • Discount rows carry a POSITIVE magnitude (`{kind:'discount', rate:25}`,
//     or `{percent:true, rate:10, amount:0}` for 10% off), so the legacy
//     renderer printed them as a CHARGE while the stamped subtotal/grand —
//     computed by subtotalOf, which SUBTRACTS them — netted them out. The
//     customer's line list did not add up to its own total.
// Non-discount rows that already carry a usable rate are byte-identical to
// what this wrote before; only the amount-only rows and the discount rows
// change, and both change from wrong to right. Stamped subtotal/hst/grand are
// untouched — this fixes what the legacy page DISPLAYS, not what it charges.
function legacyLinesFrom(items) {
  const rows = Array.isArray(items) ? items : [];
  // Percent discounts resolve against the gross of the non-discount rows —
  // the same base subtotalBreakdown/discountValueOf use, never a running total.
  const gross = subtotalBreakdown(rows).gross;
  return rows.map((it) => {
    const desc = it?.description || it?.desc || '';
    if ((it?.kind || 'item') === 'discount') {
      const off = Math.round(discountValueOf(it, gross) * 100) / 100;
      return { qty: 1, desc, price: -off };
    }
    const qty   = Number(it?.qty) || 1;
    const rate0 = Number(it?.rate ?? it?.price ?? it?.unit);
    const price = (Number.isFinite(rate0) && rate0 !== 0)
      ? rate0
      : Math.round((lineAmountOf(it) / qty) * 100) / 100;
    return { qty, desc, price };
  });
}

// Inverse — strip v2-only fields and write canonical legacy field names
// back to cwc/quotes so the legacy app continues to see what it expects.
// Side-by-side fields stay (clientName/contactName both present) so the
// portal at /share?quote=NNN renders correctly.
function denormalizeQuote(q) {
  if (!q) return q;
  const out = { ...q };
  // num is the authoritative legacy ID.
  if (out.num == null && out.id != null) out.num = out.id;
  // Mirror v2 fields → legacy fields so legacy reader doesn't lose data.
  if (out.title && !out.service) out.service = out.title;
  if (out.contactName && !out.clientName)   out.clientName    = out.contactName;
  if (out.contactPhone && !out.clientPhone) out.clientPhone   = out.contactPhone;
  if (out.contactEmail && !out.clientEmail) out.clientEmail   = out.contactEmail;
  if (out.contactAddress && !out.clientAddress) out.clientAddress = out.contactAddress;
  // If items[] changed, mirror to lines[] (legacy field) so legacy renders.
  if (Array.isArray(out.items)) {
    out.lines = legacyLinesFrom(out.items);
    // Recompute legacy totals from items so legacy display matches.
    // subtotalOf is the ONE rule for this sum (format.js). Filtering discount
    // rows out — what this used to do — silently DROPPED the discount: rows
    // carry positive magnitudes, so the customer lost the money off. It now
    // subtracts them, percent rows included.
    const sub = subtotalOf(out.items);
    // The document's OWN stamped rate, not the compiled 13%. Without this,
    // every save of a quote issued at a non-13% rate silently restamped
    // subtotal/hst/grand at 13% while QuoteDrill and QuotePublic went on
    // rendering the real rate — the saved record and the customer's page
    // disagreed about the tax on the same quote. documentHstRate is THE
    // per-document resolver (pay.js), clamped to 0..0.5 — the same one
    // mintInvoiceShare and every admin read surface use.
    const t = invoiceTotals(sub, out.includeHst !== false, documentHstRate(out));
    out.subtotal = sub;
    out.hst = t.hst;
    out.grand = out.totalOverride != null ? Number(out.totalOverride) : t.grand;
  }
  return out;
}

function backfillMissingIds(arr, opts = {}) {
  // Returns { arr: array possibly with new ids, changed: boolean }
  // When opts.alsoSetNum is true, also mirror id → num if num is missing.
  // (Legacy app uses inv.num for ?share=inv_NNNN customer links.)
  if (!Array.isArray(arr) || arr.length === 0) return { arr, changed: false };
  let maxId = arr.reduce((m, x) => {
    const id = Number(x?.id);
    const num = Number(x?.num);
    return Math.max(m, Number.isFinite(id) ? id : 0, Number.isFinite(num) ? num : 0);
  }, 0);
  let changed = false;
  const next = arr.map((x) => {
    if (!x) return x;
    const next = { ...x };
    let touched = false;
    if (next.id === undefined || next.id === null) {
      maxId += 1;
      next.id = maxId;
      touched = true;
    }
    if (opts.alsoSetNum && (next.num === undefined || next.num === null || next.num === '')) {
      next.num = next.id;
      touched = true;
    }
    if (touched) changed = true;
    return next;
  });
  return { arr: next, changed };
}

async function maybeBackfillIds(d) {
  if (backfillRan) return;
  backfillRan = true;
  try {
    // THE ALIAS SEAM, ON BOTH SIDES. This loop reads the LOGICAL name `leads`,
    // but the live document holds the array under `formspreeLeads` and carries
    // no `leads` key at all — so `d.leads` was undefined, the branch measured
    // an empty array, `changed` came back false, and the lead half of this
    // backfill has repaired exactly nothing since the day it shipped. That is
    // the silent half.
    //
    // The armed half is what happened if it ever HAD produced rows: the write
    // below goes through writeDataPatch, a plain merge, and a `leads` key in
    // that patch lands as a SECOND top-level array beside `formspreeLeads` —
    // which permanently disarms aliasLeadsIn (it only aliases when `leads` is
    // absent) and points every builder in the app at the fossil. Alias in here,
    // alias out at the write, exactly like patchData does.
    const src = aliasLeadsIn(d);
    const patch = {};
    // Note: quotes live in cwc/quotes (separate doc), not cwc/data — no backfill here.
    for (const key of ['invoices', 'jobs', 'clients', 'leads']) {
      const arr = Array.isArray(src?.[key]) ? src[key] : [];
      const { arr: next, changed } = backfillMissingIds(arr, { alsoSetNum: key === 'invoices' });
      if (changed) patch[key] = next;
    }
    // One-time cleanup of bogus test jobs created by an earlier click-to-add
    // empty hour bug. Safe to keep running — only matches jobs with the
    // specific v2-hour-click stamp.
    if (Array.isArray(src?.jobs)) {
      const cleaned = (patch.jobs || src.jobs).filter(j => j?._createdBy !== 'v2-hour-click');
      if (cleaned.length < (patch.jobs || src.jobs).length) {
        patch.jobs = cleaned;
      }
    }
    if (Object.keys(patch).length > 0) {
      // Painted through the same ledger as every other write (§7). This one
      // matters for a specific reason: the guard in firestore.js SKIPS the
      // backfill when there is no confirmed snapshot to measure against, and
      // it can be refused outright when a repair looks like a truncation.
      // Either way the write doesn't land — and without an undo the store
      // would keep ids and a job-list that only ever existed on this device,
      // which is a worse starting point for the rest of the session than the
      // un-repaired data. The backfill is idempotent, so the next load retries.
      const ledger = beginOptimistic();
      for (const k of Object.keys(patch)) {
        // store.leads holds the NORMALIZED shape; store.raw holds the on-disk
        // rows. Painting raw rows into store.leads here would hand the Leads
        // page a shape it never otherwise sees.
        ledger.stage(k, k === 'leads' ? patch[k].map(normalizeLead) : patch[k]);
      }
      // store.raw carries the ON-DISK shape. Mirror both spellings the way
      // patchData does, so nothing downstream ever sees a shadow doc where the
      // two names disagree about which rows exist.
      const nextRaw = { ...store.raw, ...patch };
      if (patch.leads) {
        nextRaw.formspreeLeads = patch.leads;
        nextRaw.leads = patch.leads;
      }
      ledger.stage('raw', nextRaw);
      if (patch.jobs) recomputeCleaners();
      try {
        // aliasLeadsOut mutates, so it gets a copy — `patch` is still read
        // below for the log line and must not lose its logical key names.
        await writeDataPatch(aliasLeadsOut({ ...patch }));
      } catch (e) {
        const restored = rollbackOptimistic(ledger);
        if (restored.has('jobs')) recomputeCleaners();
        throw e;
      }
      console.info('[store] backfill/cleanup applied:', Object.keys(patch).join(', '));
    }
  } catch (e) {
    console.warn('[store] backfill failed (rolled back; retries on next load)', e);
  }
}

// ═══ §6 SUBSCRIPTION LIFECYCLE ═══════════════════════════════════════════
// Three live listeners: cwc/data (the fat doc), cwc/quotes, cwc/crewPcts.
// App.svelte owns the pairing — it calls stopSubscription() then
// startSubscription() whenever the Firebase uid changes, and setCurrentUser()
// BEFORE either. So stopSubscription must leave this module in the exact
// state a cold boot would, minus the auth fields.

/**
 * Open the three Firestore listeners and start filling the store.
 * WRITES: store.loadState / error / raw and every data array (via applyData),
 * store.quotes (via the cwc/quotes handler), store.legacyCrewPcts.
 * GUARANTEES: idempotent — a second call while live is a no-op, so it can
 * never double-subscribe. Each listener is registered exactly once and its
 * unsubscribe is held for stopSubscription().
 */
export function startSubscription() {
  // Sandbox: load synthetic seed instead of subscribing to Firestore.
  if (DEMO) { startDemoSubscription(); return; }
  if (unsub) return;
  // Quotes doc (cwc/quotes) — separate from cwc/data because the legacy app
  // has always written them there. Both v2 and the legacy CRM read this same
  // doc so quote-num collisions can't happen.
  if (!unsubQuotes) {
    unsubQuotes = subscribeToQuotes(
      (d, meta) => {
        // Same resync exception as applyData — see the note there.
        if (pendingWrites > 0 && meta?.fromCache && !meta?.resync) return;
        quotesRaw = d || {};
        const arr = Array.isArray(d?.quotes) ? d.quotes : [];
        store.quotes = arr.map(normalizeQuote);
      },
      (e) => { console.warn('[store] cwc/quotes error', e); }
    );
  }
  // The legacy app's crew-rate editor writes to its own doc (cwc/crewPcts).
  // v2 pays on the compiled CLEANER_PCT/SALES_PCT snapshot of it, so the two
  // can silently disagree about real money. Read it ONLY to compare — nothing
  // here feeds the pay math. See crewPctDivergence() in settings.svelte.js.
  if (!unsubCrewPcts) {
    unsubCrewPcts = subscribeToCrewPcts(
      (d) => { store.legacyCrewPcts = (d && typeof d === 'object') ? d : null; store.legacyCrewPctsLoaded = true; },
      // A read failure here costs nothing the user can act on — it just means
      // we can't compare, and crewPctDivergence() stays 'unknown'.
      (e) => { console.warn('[store] cwc/crewPcts error', e); store.legacyCrewPcts = null; store.legacyCrewPctsLoaded = true; }
    );
  }
  unsub = subscribeToData(applyData, (e) => {
    store.error = e;
    store.loadState = 'error';
  });
}

// ─── Fat-doc size probe ────────────────────────────────────────────────────
// EVERY array in this app lives in ONE Firestore document (cwc/data), and
// Firestore caps a single document at 1,048,576 bytes. That ceiling is a
// CLIFF, not a slope: the first write that would cross it is rejected
// server-side, and because every mutation in this app is a patch of cwc/data,
// that one rejection takes down job creation, mark-done, invoicing, payouts,
// the Formspree lead webhook and the Stripe reconcile webhook — simultaneously
// and without warning. So we take a reading on every snapshot.
//
// JSON byte length is a close PROXY, not exact Firestore accounting. Firestore
// charges: document name bytes, then per field (field-name UTF-8 bytes + 1)
// plus the typed value (8 bytes for any number/boolean, string bytes + 1,
// 1 byte for null, arrays/maps = sum of entries + overhead), plus 32 bytes of
// document overhead. Versus that, JSON runs a little HIGH on strings (quotes,
// commas, escapes) and a little LOW on numbers (a 2-char number costs 8 bytes
// on the server). In practice the two land within a few percent of each other,
// which is all a tripwire needs — read this as "how close are we", never as a
// number to do arithmetic against.
export const DOC_LIMIT_BYTES = 1_048_576;

// Recompute is guarded on the raw-doc reference: Firestore hands us a fresh
// object per snapshot, so this measures once per snapshot and never on a
// re-render.
//
// The measurement itself is DEFERRED off the snapshot handler. Serializing the
// whole fat doc and UTF-8 encoding it is the single most expensive thing that
// used to happen inside applyData — at 150–300 KB it is milliseconds of
// stringify plus a same-size byte array, and it ran BEFORE the fresh business
// data reached a single derivation. A burst of writes (optimistic echo, then
// the server snapshot, then a retry) paid it once per echo. This is a
// diagnostic — a tripwire read on an Admin line — so it can land a beat late;
// what it must never do is hold up the frame that shows Sam his jobs.
//
// One timer in flight at a time, always measuring the LATEST doc: a continuous
// snapshot stream can't starve it (the timer is never cancelled/rescheduled)
// and can't queue up a backlog of stringifies either. If it throws (cyclic
// value, OOM on a pathological doc) the reading simply goes stale — a
// diagnostic must never be able to break the data path.
const DOC_SIZE_DELAY_MS = 400;
let _docSizeRaw = null;
let _docSizePending = null;
let _docSizeTimer = null;
function recomputeDocBytes(raw) {
  if (raw === _docSizeRaw) return;
  _docSizePending = raw;
  if (_docSizeTimer != null) return;          // a reading is already queued
  _docSizeTimer = setTimeout(() => {
    _docSizeTimer = null;
    const target = _docSizePending;
    _docSizePending = null;
    if (target === _docSizeRaw) return;       // already measured (or both null)
    _docSizeRaw = target;
    try {
      // TextEncoder, not String.length — client names carry accents and notes
      // carry emoji; UTF-16 code units would undercount both.
      const bytes = target ? new TextEncoder().encode(JSON.stringify(target)).length : 0;
      store.docBytes = bytes;
      store.docPct = Math.round((bytes / DOC_LIMIT_BYTES) * 1000) / 10;
    } catch (e) {
      console.warn('[store] doc size probe failed (reading left stale)', e);
    }
  }, DOC_SIZE_DELAY_MS);
}

/**
 * One on-disk lead row → the shape every surface reads off `store.leads`.
 * Pure; writes nothing.
 *
 * SPREAD FIRST, DERIVE SECOND — and it matters far more than it looks.
 * This used to build a fixed 25-key allowlist, which meant every field NOT on
 * that list was silently deleted on the way into the store. Two of them are
 * load-bearing and were quietly broken in production:
 *
 *   · `smsOptOut` — written by the opt-out toggle in Comms, then read back
 *     off store.leads by every campaign rail (campaigns.svelte.js's
 *     recipient filter and its pre-send re-check, CampaignComposer's
 *     opted-out list, CampaignDrill's per-recipient guard). The flag saved
 *     correctly to Firestore and then vanished on the next snapshot, so a
 *     lead who asked not to be texted was re-included in the next blast.
 *     That is the CASL rail on a live mass-SMS system.
 *   · `_convertedTo` — the stamp convertLeadToClient writes to make itself
 *     idempotent, and which Leads / LeadDrill / ClientDrill all read to link
 *     a lead to the client it became. Dropped, so the double-tap guard only
 *     worked inside the optimistic window and the links rendered blank.
 *
 * The derived keys below still win over whatever was on disk, so every alias
 * (message→notes, leadStatus→status, the webLead flag, the sales `source`
 * attribution the commission math reads) behaves exactly as before. The only
 * change is that unlisted fields now survive.
 */
function normalizeLead(l) {
  return {
    ...l,
    id: l.id,
    name: l.name || '',
    phone: l.phone || '',
    email: l.email || '',
    address: l.address || '',
    service: l.service || '',
    notes: l.message || l.notes || '',
    // Legacy clients-as-leads carry `leadStatus`; v2 leads use `status`.
    status: l.status || l.leadStatus || (l.matchedClientId ? 'booked' : 'new'),
    // Quote price lives on the lead itself (`total` in legacy data),
    // expressed when the lead is in the 'quoted' stage or beyond.
    total: Number(l.total) || Number(l.quoteTotal) || 0,
    quotedAt: l.quotedAt || null,
    sentAt: l.sentAt || null,
    wonAt:  l.wonAt  || null,
    lostAt: l.lostAt || null,
    lostReason: l.lostReason || null,
    soldBy: l.soldBy || null,
    // Sales attribution: 'web' (came in online), 'direct' (cold/inbound call),
    // 'referral' (existing-client referral). 'web' triggers ian-online cut,
    // 'direct'/'referral' trigger ian-direct cut.
    source: l.source || (l.sourceForm || l._origin === 'web' ? 'web' : null),
    // ASSIGNMENT — Sam (admin) can assign a web lead to Ian. Legacy stores
    // the assignee's display name in `assignedTo` (e.g. "Ian"). Salespeople
    // only see web leads where they're the assignee.
    assignedTo: l.assignedTo || null,
    assignedAt: l.assignedAt || null,
    lastContacted: l.lastContacted || null,
    createdAt: l.createdAt || l.dateReceived || '',
    matchedClientId: l.matchedClientId ?? null,
    matchedClientName: l.matchedClientName ?? null,
    sourceForm: l.sourceForm || null,
    attribution: l.attribution || null,
    // Flag for the "Web" chip in Leads + Clients — true if the lead
    // originated from the public website form (any sourceForm value,
    // legacy formspree webhook, or an explicit webLead boolean).
    webLead: !!(l.webLead || l.sourceForm || l._origin === 'web'),
    cleaner: l.cleaner || ''
  };
}

// ─── THE FOSSIL WATCH ──────────────────────────────────────────────────────
// The document holds leads under `formspreeLeads`, and NOTHING is allowed to
// create a top-level `leads` array beside it. If one ever appears, aliasLeadsIn
// stops aliasing (it only fills `leads` when `leads` is absent) and every
// builder in the app silently switches to reading that second array instead —
// which is precisely how 27 leads died on 2026-05-15. Firestore has no undo and
// no client can repair it, so the one thing left is that it must be SEEN rather
// than discovered months later in a lead count that looks plausible.
//
// Both client write paths now alias (patchData always did; writeDataPatch does
// as of this change), so this should never fire. That is the point: it is an
// assertion, and an assertion that fires means a write path was added without
// the alias.
let leadsFossilWarned = false;
function assertNoLeadsFossil(d) {
  if (leadsFossilWarned || !Array.isArray(d?.leads)) return;
  leadsFossilWarned = true;   // once per session — a per-snapshot shout is noise
  const fossil = d.leads.length;
  const disk = Array.isArray(d.formspreeLeads) ? d.formspreeLeads.length : null;
  console.error(
    '%c[store] TOP-LEVEL `leads` KEY ON cwc/data',
    'background:#b91c1c;color:#fff;padding:2px 6px',
    {
      leads: fossil,
      formspreeLeads: disk,
      meaning: disk === null
        ? 'the on-disk name is gone — every lead now lives under the wrong key'
        : `aliasLeadsIn is disarmed: every builder reads these ${fossil} rows, not the ${disk} under formspreeLeads`,
      cause: 'a client write path merged a `leads` patch without aliasing it out'
    }
  );
}

// Apply a cwc/data snapshot to the store. Extracted from the subscription so
// the DEMO seed path (startDemoSubscription) runs the EXACT same normalization
// as live Firestore data — zero drift between sandbox and production behavior.
function applyData(d, meta) {
      // If a local write is in flight AND this snapshot is from cache
      // (i.e. echoing our own optimistic state with possibly stale
      // server data), skip it. The next non-cache snapshot will reconcile.
      //
      // EXCEPT a resync. firestore.js flags the re-read it performs after a
      // REFUSED write with `resync: true`; offline that read comes from the
      // local cache, and dropping it here is exactly how the refused value
      // stays on screen looking saved — the failure this whole path exists to
      // correct. A resync is authoritative by construction (it is the last
      // state the server confirmed), so it always applies.
      if (pendingWrites > 0 && meta?.fromCache && !meta?.resync) return;
      snapshotSeq++;
      store.raw = d;
      // Boot-time (and every-snapshot) assertion — see assertNoLeadsFossil.
      assertNoLeadsFossil(d);
      store.fromCache = !!meta?.fromCache;
      store.clients        = Array.isArray(d?.clients)        ? d.clients        : [];
      store.jobs           = Array.isArray(d?.jobs)           ? d.jobs           : [];
      store.invoices       = Array.isArray(d?.invoices)       ? d.invoices       : [];
      // Leads from the Formspree webhook (website form fills). The OTHER
      // kind of lead — `clients[].type === 'lead'` — is read directly by
      // the Leads page from store.clients, since updates need to go through
      // updateClient() and the ClientDrill is what opens.
      const rawLeads = Array.isArray(d?.formspreeLeads) ? d.formspreeLeads
                     : Array.isArray(d?.leads)          ? d.leads
                     : [];
      store.leads = rawLeads.map(normalizeLead);
      store.payments       = Array.isArray(d?.payments)       ? d.payments       : [];
      store.commercialJobs = Array.isArray(d?.commercialJobs) ? d.commercialJobs : [];
      // Quotes live in cwc/quotes (separate doc, populated by the
      // subscribeToQuotes handler below). We DO NOT read d?.quotes anymore —
      // it was empty in production anyway, and reading it here would race
      // with the cwc/quotes snapshot.
      store.templates      = Array.isArray(d?.templates)      ? d.templates      : [];
      // ─── campaigns: the fastest-growing array in the fat doc ───
      // Append-only mass-SMS send history. Nothing ever prunes it.
      //
      // WHERE THE BYTES GO (campaigns.svelte.js · runCampaign): the message
      // body and the results counters are small change. The weight is the
      // per-recipient roster — `recipientRefs` ({id, kind} per recipient) and
      // `recipientIds`, which is a straight id-only MIRROR of the same list,
      // plus `results.failedPhones`. A 300-name blast is ~5–8 KB, most of it
      // that duplicated roster. At ~2 blasts/month that's 120–190 KB/yr of
      // ballast — roughly a third of the doc's whole 350–650 KB/yr growth.
      //
      // Nothing derives money, scheduling, or opt-out state from it: the
      // opt-out rails read `clients`. The only readers are display surfaces
      // (CampaignComposer's history list, CampaignDrill by id, CommandPalette
      // search) and none of them need the roster once a blast has landed.
      //
      // The doc measured ~144 KB (13.7% of the 1 MiB ceiling) in 2026-07,
      // leaving ~885 KB of headroom — so on current growth the cliff (see
      // DOC_LIMIT_BYTES above: EVERY write in the app fails at once, with no
      // warning) lands somewhere between late 2027 and early 2029, sooner if
      // campaign cadence picks up.
      //
      // NEXT STEP — needs Sam's explicit word, because all three options
      // delete records he may consider his: (a) drop `recipientIds` at write
      // time, since it is fully derivable from `recipientRefs` (cheapest, and
      // arguably not data loss at all); (b) strip the roster off campaigns
      // older than ~90 days, keeping body + counts + audience label, which is
      // everything the drill actually renders for old blasts; (c) migrate
      // campaigns to their own Firestore collection, one doc per campaign, so
      // history stops competing with the operating data for the same 1 MiB.
      // (c) is the real fix; (a)+(b) buy years in an afternoon. Do NOT prune
      // from here — this is business history, not cache.
      store.campaigns      = Array.isArray(d?.campaigns)      ? d.campaigns      : [];
      store.smsDrafts      = Array.isArray(d?.smsDrafts)      ? d.smsDrafts      : [];
      store.emailSignature = typeof d?.emailSignature === 'string' ? d.emailSignature : '';
      store.recurringSeries = Array.isArray(d?.recurringSeries) ? d.recurringSeries : [];
      // Crew payout audit trail (matches legacy field names so this app can
      // read what the old app writes, and vice versa). Both default to [] so
      // every downstream `computePayStats` call is safe.
      store.cleanerExtras  = Array.isArray(d?.cleanerExtras)  ? d.cleanerExtras  : [];
      store.payoutRecords  = Array.isArray(d?.payoutRecords)  ? d.payoutRecords  : [];
      store.contractorBatches = Array.isArray(d?.contractorBatches) ? d.contractorBatches : [];
      // Crew phone book + the derived store.cleaners merge (jobs are already
      // assigned above, so the recompute sees this snapshot's crew names).
      store.crewRoster = Array.isArray(d?.crewRoster) ? d.crewRoster : [];
      recomputeCleaners();
      // Owner-editable tunables. Guarded to a plain object: a null, a string or
      // an array here would make every `settings.pay?.cleanerPct` read in the
      // accessor layer throw or silently mis-resolve, and this field is on the
      // money path. Missing/garbage → {} → every resolver returns its compiled
      // default, i.e. the app behaves exactly as it did before settings existed.
      store.settings = (d?.settings && typeof d.settings === 'object' && !Array.isArray(d.settings))
        ? d.settings
        : {};
      // Size reading for THIS snapshot (see recomputeDocBytes). Purely a
      // diagnostic — reads `d`, writes only store.docBytes / store.docPct.
      recomputeDocBytes(d);
      store.loadState = 'ready';
      store.error = null;
      // One-time backfill for legacy data that arrived without ids. Only
      // run on a FRESH server snapshot — otherwise we could assign new IDs
      // against stale IndexedDB-cached data that's about to be replaced.
      if (!meta?.fromCache) {
        maybeBackfillIds(d);
      }
}

// Sandbox data path — load the synthetic seed (dynamic import so the chunk is
// tree-shaken out of the production bundle) and feed it through applyData,
// exactly as a real Firestore snapshot would be. No network, no listeners,
// no writes. All subsequent edits live purely in memory until reload.
function startDemoSubscription() {
  if (unsub) return;
  unsub = () => {};            // sentinel so re-entry is a no-op
  import('./seed.js')
    .then(({ buildSeed }) => {
      const seed = buildSeed();
      quotesRaw = seed.quotes || { quotes: [], nextQuoteNum: 1001 };
      store.quotes = (quotesRaw.quotes || []).map(normalizeQuote);
      applyData(seed.data, { fromCache: false });
    })
    .catch((e) => { store.error = e; store.loadState = 'error'; });
}

/**
 * Tear the three listeners down and return this module to a cold-boot state.
 * WRITES: every data field on `store` back to its empty value, loadState back
 * to 'loading', and all module-level caches back to null/0.
 * DOES NOT WRITE: currentUser / authState / viewAs / viewAsOverride — those
 * belong to setCurrentUser(), which App.svelte has ALREADY called with the new
 * identity by the time it calls this. Clearing them here would sign the
 * incoming user back out.
 * GUARANTEES: idempotent, and after it returns nothing on screen or in this
 * module can be traced to the previous account.
 */
export function stopSubscription() {
  if (unsub) { unsub(); unsub = null; }
  if (unsubQuotes) { unsubQuotes(); unsubQuotes = null; }
  if (unsubCrewPcts) { unsubCrewPcts(); unsubCrewPcts = null; }
  // Any write still in flight belongs to the OUTGOING session. Bumping the
  // epoch is what stops its rollback ledger (§7) from replaying the previous
  // account's arrays over the incoming one when it finally settles.
  sessionEpoch++;
  // Module-level state has to come down with the listeners. This only runs
  // on a real identity change (App.svelte tears down when the auth uid
  // changes), and leaving any of it behind poisons the next session:
  //   • backfillRan  — suppresses the one-time id/num backfill forever
  //   • quotesRaw    — a quote write would merge against the PREVIOUS
  //                    account's cwc/quotes snapshot
  //   • pendingWrites — if a write was in flight when we tore down, the
  //                    counter can stay >0 and applyData then silently drops
  //                    every cached snapshot for the rest of the session
  //                    (the app looks frozen on stale data offline)
  //   • _scopeMemo   — keyed on the old user object
  //   • _cleanerOptsMemo — keyed on the previous account's jobs array
  //   • shareIdCache — legacyId → resolved token, and the legacy ids
  //                    (inv_0042) are not account-scoped, so a stale entry
  //                    would point a fresh mint at a token resolved under the
  //                    previous session's read permissions
  //   • _docSizeRaw / pending / timer — keyed on the previous account's raw
  //                    doc; the timer must also be cancelled, or a queued
  //                    reading would land after teardown and publish the old
  //                    account's size into the fresh session
  //   • leadsFossilWarned — a once-per-session shout; the incoming account has
  //                    its own document and deserves its own warning
  //   • the wipe guard's session loss budgets — they are keyed by field, not by
  //                    account, so rows the OUTGOING user legitimately deleted
  //                    would otherwise still be charged against the incoming
  //                    one and refuse their first honest deletion
  backfillRan = false;
  leadsFossilWarned = false;
  resetLossBudgets();
  quotesRaw = null;
  pendingWrites = 0;
  _scopeMemo = null;
  _cleanerOptsMemo = null;
  shareIdCache.clear();
  if (_docSizeTimer != null) { clearTimeout(_docSizeTimer); _docSizeTimer = null; }
  _docSizePending = null;
  _docSizeRaw = null;
  // ─── AND THE SCREEN ───
  // Tearing down the listeners stops NEW data arriving; it does nothing about
  // the data already painted. Without this the incoming user sat looking at
  // the outgoing user's clients, jobs, invoices and payout records — with
  // loadState still 'ready', so no surface showed a loading state and nothing
  // said the numbers were someone else's. A cleaner signing in after Sam saw
  // the whole book until the first snapshot landed, which offline is never.
  // It is also a live money surface: MyPay and the payout drill would render
  // the previous person's netOwed under the new person's name.
  resetStoreData();
}

// Every data field on `store`, back to the value a cold boot starts with.
// Auth fields are deliberately absent — see stopSubscription's JSDoc.
function resetStoreData() {
  store.loadState = 'loading';
  store.error = null;
  store.raw = null;
  store.fromCache = false;
  store.docBytes = null;
  store.docPct = 0;
  store.clients = [];
  store.jobs = [];
  store.invoices = [];
  store.leads = [];
  store.payments = [];
  store.commercialJobs = [];
  store.quotes = [];
  store.templates = [];
  store.campaigns = [];
  store.smsDrafts = [];
  store.emailSignature = '';
  store.recurringSeries = [];
  store.cleanerExtras = [];
  store.payoutRecords = [];
  store.contractorBatches = [];
  store.crewRoster = [];
  store.cleaners = [];
  store.settings = {};
  store.legacyCrewPcts = null;
  store.legacyCrewPctsLoaded = false;
}

// ═══ §7 THE WRITE CORE ═══════════════════════════════════════════════════
// patchData() and patchQuotes() are the ONLY two doors to Firestore in this
// app. Both do the same three things in the same order:
//
//   1. run the builder once against the local raw doc and PAINT the result
//      (that is what makes the UI feel instant on rural cell)
//   2. run the write, which re-runs the builder inside a transaction against
//      fresh server state (so two writers can't eat each other's arrays)
//   3. if the write is refused — UNDO the paint
//
// Step 3 is the part that did not exist. The old code painted, wrote, and on
// failure logged "remote will overwrite optimistic update" — which is not
// true and cannot be. A refused write leaves the document UNCHANGED, so
// Firestore emits no snapshot, so nothing was ever coming to correct the
// screen. The value the server rejected just sat there looking saved. That
// matters most in exactly the cases the app most wants to be honest about:
//
//   · the wipe-guard tripping — the value on screen is precisely the deletion
//     we refused to commit, so the crew sees the records gone
//   · offline — there is deliberately NO offline write queue, so the edit is
//     lost, and the toast says "you'll need to redo them" while the screen
//     shows the change as applied
//   · permission-denied — a cleaner edits a field rules won't let them; the
//     screen agrees with them and the server doesn't
//
// HOW THE UNDO STAYS SAFE
// It is a ledger of { key, before, after } captured at paint time, replayed
// in reverse. Two guards stop it from ever writing stale data forward:
//   · reference identity — a key is only restored if store[key] is STILL the
//     exact object we painted. If a snapshot (or a later write) has replaced
//     it, that is newer truth than our pre-patch copy and we leave it alone.
//   · session epoch — a write that spans a user swap is not ours to undo.
// firestore.js ALSO schedules a server re-read on every refused write, so the
// two mechanisms converge: the rollback is instant and local, the resync is
// authoritative and a beat later.

// Non-object optimistic fields have no reference identity to test, so they
// carry the snapshot counter instead: restore only if nothing has landed from
// Firestore since we painted.
const PRIMITIVE_OPTIMISTIC_KEYS = new Set(['emailSignature']);

/**
 * Open a rollback ledger. `stage(key, value)` paints one store field and
 * records how to unpaint it. Nothing is written to Firestore here.
 */
function beginOptimistic() {
  return {
    epoch: sessionEpoch,
    seq: snapshotSeq,
    entries: [],
    stage(key, value) {
      this.entries.push({ key, before: store[key], after: value });
      store[key] = value;
    }
  };
}

/**
 * Undo a ledger opened by beginOptimistic(). Returns the set of keys actually
 * restored so the caller can re-run whatever derives from them.
 */
function rollbackOptimistic(ledger) {
  const restored = new Set();
  if (!ledger || ledger.epoch !== sessionEpoch) return restored;   // not ours
  for (let i = ledger.entries.length - 1; i >= 0; i--) {
    const { key, before, after } = ledger.entries[i];
    if (PRIMITIVE_OPTIMISTIC_KEYS.has(key)) {
      if (snapshotSeq !== ledger.seq) continue;                    // server spoke
    } else if (store[key] !== after) {
      continue;                                                    // newer truth
    }
    store[key] = before;
    restored.add(key);
  }
  return restored;
}

// Firestore stores leads under `formspreeLeads`. All v2 makePatch builders
// reference `raw.leads`. If we hand them the raw doc directly, `raw.leads` is
// undefined and any `replaceById(raw.leads, ...)` returns [] — which then gets
// written as `formspreeLeads: []`, wiping the whole array. We MUST alias on
// both the optimistic-local path AND every transaction run (Firestore can
// retry the txn against fresh state).
function aliasLeadsIn(raw) {
  return (Array.isArray(raw?.formspreeLeads) && !Array.isArray(raw?.leads))
    ? { ...raw, leads: raw.formspreeLeads }
    : raw;
}
function aliasLeadsOut(patch) {
  if (patch && patch.leads) {
    patch.formspreeLeads = patch.leads;
    delete patch.leads;
  }
  return patch;
}

/**
 * THE write path for cwc/data. Every mutation in §9 funnels through here.
 *
 * @param makePatch (raw) => patchObject — must be PURE. It runs at least
 *        twice (once to paint, once per transaction attempt), so anything it
 *        mutates outside itself double-fires. Assign, never accumulate.
 *
 * WRITES: the matching store arrays + store.raw immediately (optimistic), then
 * cwc/data transactionally. Recomputes store.cleaners when jobs or crewRoster
 * are in the patch.
 * GUARANTEES:
 *   · the server write re-runs the builder against fresh state, so a
 *     concurrent writer cannot have its array mutation eaten
 *   · every top-level array is wipe-guarded server-side (firestore.js)
 *   · if the write is REFUSED, the optimistic paint is rolled back — the
 *     screen never keeps a value the server rejected
 *   · rethrows the classified error (e.cwc / e.userMessage) after rolling
 *     back, so callers can still branch on failure
 */
export async function patchData(makePatch) {
  if (!store.raw) throw new Error('data not loaded');
  // Run the builder once for the OPTIMISTIC local update. The actual write
  // re-runs it inside a Firestore transaction against fresh server state —
  // so if Sam and a cleaner both edit at the same moment, neither write is
  // lost. The local-tab UI updates instantly; the snapshot will reconcile.
  // A builder that early-returns nothing means "nothing to do" — treat it as
  // an empty patch rather than dereferencing undefined below.
  const localPatch = makePatch(aliasLeadsIn(store.raw)) || {};
  // Normalize: a builder can return either `leads:` (logical name) or
  // `formspreeLeads:` (on-disk name). Mirror both so the optimistic shadow
  // is consistent regardless of which spelling the builder used.
  const leadsArr = localPatch.leads || localPatch.formspreeLeads || null;
  const optimistic = { ...store.raw, ...localPatch };
  if (leadsArr) {
    optimistic.formspreeLeads = leadsArr;
    optimistic.leads = leadsArr;
  }
  // Every assignment below goes through the ledger so a refused write can be
  // unpainted. `stage` writes the field AND records how to put it back.
  const ledger = beginOptimistic();
  ledger.stage('raw', optimistic);
  if (localPatch.clients)        ledger.stage('clients', localPatch.clients);
  if (localPatch.jobs)           ledger.stage('jobs', localPatch.jobs);
  if (localPatch.invoices)       ledger.stage('invoices', localPatch.invoices);
  // Normalized, exactly as a snapshot would deliver it. Painting the RAW rows
  // here — what this used to do — meant the Leads page briefly rendered a
  // different shape than the one it settles on: `notes` blank on a row whose
  // text lives in `message`, the Web chip gone, status re-derived. The paint
  // must be indistinguishable from the snapshot it is standing in for.
  if (leadsArr)                  ledger.stage('leads', leadsArr.map(normalizeLead));
  if (localPatch.payments)       ledger.stage('payments', localPatch.payments);
  if (localPatch.commercialJobs) ledger.stage('commercialJobs', localPatch.commercialJobs);
  // Note: quotes are handled by patchQuotes() against cwc/quotes, not here.
  if (localPatch.templates)      ledger.stage('templates', localPatch.templates);
  if (localPatch.campaigns)      ledger.stage('campaigns', localPatch.campaigns);
  if (localPatch.smsDrafts)      ledger.stage('smsDrafts', localPatch.smsDrafts);
  if (typeof localPatch.emailSignature === 'string') ledger.stage('emailSignature', localPatch.emailSignature);
  if (localPatch.recurringSeries) ledger.stage('recurringSeries', localPatch.recurringSeries);
  if (localPatch.cleanerExtras)  ledger.stage('cleanerExtras', localPatch.cleanerExtras);
  if (localPatch.payoutRecords)  ledger.stage('payoutRecords', localPatch.payoutRecords);
  if (localPatch.contractorBatches) ledger.stage('contractorBatches', localPatch.contractorBatches);
  if (localPatch.crewRoster)     ledger.stage('crewRoster', localPatch.crewRoster);
  // Settings writes (saveSetting / resetSetting in settings.svelte.js) always
  // hand back a REBUILT settings map — never a partial — so mirroring it whole
  // is correct. Same object identity rule as the arrays above, which is what
  // makes a $derived over a resolver re-run the moment a rate changes, without
  // waiting for the Firestore round-trip.
  if (localPatch.settings && typeof localPatch.settings === 'object' && !Array.isArray(localPatch.settings)) {
    ledger.stage('settings', localPatch.settings);
  }
  // store.cleaners is DERIVED from jobs + crewRoster, so it is rebuilt rather
  // than staged: whatever those two end up holding after a rollback, this
  // recompute is run again against them.
  if (localPatch.jobs || localPatch.crewRoster) recomputeCleaners();

  // Transactional write: re-runs makePatch against fresh server state so
  // concurrent writers can't eat each other's array mutations.
  pendingWrites++;
  try {
    await writeDataPatchTx((raw) => aliasLeadsOut(makePatch(aliasLeadsIn(raw))));
  } catch (e) {
    // THE WRITE DID NOT LAND. Put the screen back to what the server actually
    // holds. Do this BEFORE decrementing pendingWrites so a resync snapshot
    // racing us can't interleave with a half-unpainted store.
    const restored = rollbackOptimistic(ledger);
    if (restored.has('jobs') || restored.has('crewRoster')) recomputeCleaners();
    console.error(
      `[store] write failed — rolled back ${restored.size} optimistic field(s):`,
      [...restored].join(', ') || '(none; newer data had already landed)', e
    );
    throw e;
  } finally {
    pendingWrites = Math.max(0, pendingWrites - 1);
  }
}

// THE write path for cwc/quotes — the separate doc the legacy CRM and the
// customer portal both read. Same three-step contract as patchData: paint,
// write transactionally, unpaint on refusal. The one extra concern is shape:
// what goes ON DISK is legacy-shaped (num / lines / clientName), what sits in
// store.quotes is v2-shaped, and denormalize/normalize bridge the two.
async function patchQuotes(makePatch) {
  if (!quotesRaw) {
    // Snapshot hasn't loaded yet; build a synthetic empty raw so the local
    // optimistic update still works. The server write picks up real state.
    quotesRaw = { quotes: store.quotes.map(denormalizeQuote), nextQuoteNum: 1001 };
  }
  // Local optimistic update — normalize the result so QuoteDrill sees v2 fields.
  const localPatch = makePatch(quotesRaw) || {};
  // quotesRaw is module state, not store state, so it gets its own two-line
  // undo rather than a ledger entry.
  const prevQuotesRaw = quotesRaw;
  quotesRaw = { ...quotesRaw, ...localPatch };
  const ledger = beginOptimistic();
  if (Array.isArray(localPatch.quotes)) {
    ledger.stage('quotes', localPatch.quotes.map(normalizeQuote));
  }
  pendingWrites++;
  try {
    await writeQuotesPatchTx((raw) => {
      const patch = makePatch(raw) || {};
      // Ensure quotes array in the patch is in legacy on-disk shape.
      if (Array.isArray(patch.quotes)) {
        patch.quotes = patch.quotes.map(denormalizeQuote);
      }
      return patch;
    });
  } catch (e) {
    // Refused. Unpaint — otherwise an edited price the server rejected sits
    // on screen looking saved, and the customer's /?share=quote_NNNN page
    // (which reads the SERVER doc) disagrees with what Sam is looking at.
    const restored = rollbackOptimistic(ledger);
    // Only restore the module-level raw if nothing newer replaced it, and only
    // within our own session — same two guards the ledger uses.
    if (ledger.epoch === sessionEpoch && quotesRaw !== prevQuotesRaw) {
      const stillOurs = Object.keys(localPatch).every(k => quotesRaw[k] === localPatch[k]);
      if (stillOurs) quotesRaw = prevQuotesRaw;
    }
    console.error(
      `[store] quotes write failed — rolled back ${restored.size} optimistic field(s)`, e
    );
    throw e;
  } finally {
    pendingWrites = Math.max(0, pendingWrites - 1);
  }
}

// ═══ §9 MUTATIONS ════════════════════════════════════════════════════════
// ─── §9a Quotes ───────────────────────────────────────────────────────────

/**
 * Patch one quote and refresh the customer-facing share doc.
 * WRITES: cwc/quotes `quotes[]` (the matched row only) + audit stamps
 * (lastEditedBy/At, updatedAt); then publicShares/<token> for that quote.
 * GUARANTEES: the share re-mint targets the SAME doc id the customer's
 * existing link resolves to, so an edit never orphans a link already sent. A
 * failed re-mint is non-fatal and logged — the quote itself still saved.
 */
export async function updateQuote(id, fields) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  await patchQuotes((raw) => ({
    quotes: replaceById(raw.quotes, id, (q) => ({
      ...q, ...fields, lastEditedBy: who, lastEditedAt: nowIso,
      updatedAt: Date.now()
    }))
  }));
  // Refresh the customer-facing share so /?share=quote_NNNN reflects edits
  // (items, totals, notes, terms). Without this, a customer reopening the
  // link after the admin tweaks pricing sees stale numbers. Skip if the
  // quote has no num yet (just-created drafts).
  const after = store.quotes.find(q => q.id === id);
  const num = after?.num ?? after?.id;
  if (num != null) {
    // Non-fatal: the quote itself saved. But a failed mint means the
    // customer's /?share=quote_NNNN page keeps showing the OLD price, so
    // this must never vanish without a trace.
    try { await mintQuoteShare(num); } catch (e) { console.warn('[updateQuote] share mint failed — customer link may be stale', e); }
  }
}
/**
 * Move a quote along its lifecycle (draft → sent → viewed → accepted/declined).
 * WRITES: `status` plus a `<status>At` ISO stamp, through updateQuote — so the
 * customer-facing share is refreshed too.
 * GUARANTEES: the timeline stamps only ever accumulate; nothing is cleared.
 */
export async function setQuoteStatus(id, status) {
  await updateQuote(id, { status, [`${status}At`]: new Date().toISOString() });
}
/**
 * Remove a quote from cwc/quotes.
 * WRITES: `quotes[]` minus the matched row. Matches on id OR num, because
 * legacy rows carry `num` without `id`.
 * GUARANTEES: the wipe-guard still applies — deleting the second-to-last quote
 * is fine, emptying a collection of them is refused. Does NOT delete the
 * publicShares doc: a link already in a customer's inbox keeps rendering the
 * last state it was minted with, which is preferable to a dead page.
 * @returns the ON-DISK row that was removed (legacy-shaped, exactly as the
 *   server held it), or null if nothing matched. Hand it straight back to
 *   restoreQuote() for an Undo that restores the record byte-for-byte —
 *   including `num`, the timeline stamps and `shareId`, so the customer's
 *   existing /?share=quote_NNNN link resolves to the same doc it always did.
 *   Captured INSIDE the patch builder, which patchQuotes re-runs against
 *   fresh server state, so the snapshot is the row the transaction actually
 *   deleted — not a stale local copy from before the write.
 */
export async function deleteQuote(id) {
  let removed = null;
  await patchQuotes((raw) => {
    const rows = raw.quotes || [];
    removed = rows.find(q => (q.id ?? q.num) === id) || null;
    return { quotes: rows.filter(q => (q.id ?? q.num) !== id) };
  });
  return removed;
}

/**
 * Put a deleted quote back. The other half of deleteQuote's Undo.
 *
 * THIS EXISTS BECAUSE THE UNDO USED TO LIE. QuoteDrill's delete offered an
 * "Undo" that wrote the snapshot into `cwc/data` via patchData and toasted
 * "Quote restored". Quotes do not live in cwc/data — they live in cwc/quotes,
 * reachable only through patchQuotes. So the quote stayed deleted, forever,
 * while the operator was told it was back; and the orphan write grew a
 * phantom `quotes` array on the fat doc, the one document with a 1 MiB
 * ceiling that every write in the business shares. A toast that lies about a
 * destructive action is worse than no undo, because the operator stops
 * checking. This routes the restore through the SAME door the delete used.
 *
 * WRITES: cwc/quotes `quotes[]` — the snapshot appended back, unmodified.
 * GUARANTEES:
 *   · idempotent — a double-tap, or an Undo raced against another device that
 *     already restored the row, re-checks by id-or-num and writes nothing
 *     rather than minting a twin quote on the same number.
 *   · nothing is invented: the row goes back exactly as it came out, so no
 *     stamp, total or share token is rewritten by the round trip.
 *   · a missing/idless snapshot throws rather than writing a junk row — the
 *     toast's action stays open on a rejection, so the operator sees it
 *     failed instead of seeing it dismiss and assuming it worked.
 * @param snapshot the row deleteQuote() returned.
 */
export async function restoreQuote(snapshot) {
  if (!snapshot) throw new Error('Nothing to restore');
  const key = snapshot.id ?? snapshot.num;
  if (key == null) throw new Error('That quote has no id — it cannot be restored');
  await patchQuotes((raw) => {
    const rows = raw.quotes || [];
    if (rows.some(q => (q.id ?? q.num) === key)) return {};   // already back
    return { quotes: [...rows, snapshot] };
  });
  // Refresh the customer-facing share so a link already sent renders the
  // restored quote again. Non-fatal, same contract as updateQuote: the record
  // itself is back either way, and a failed mint must not make Undo report
  // failure for something that succeeded.
  const num = snapshot.num ?? snapshot.id;
  if (num != null) {
    try { await mintQuoteShare(num); }
    catch (e) { console.warn('[restoreQuote] share mint failed — customer link may be stale', e); }
  }
}

// ═══ §8 PUBLIC SHARES ════════════════════════════════════════════════════
// ─────────────── Share tokens (customer-facing publicShares ids) ───────────
// SECURITY (2026-07-30): publicShares is world-readable by design — customers
// are unauthenticated, they just open a link. But the doc ids were fully
// derivable (inv_0042 / quote_1013 / bundle_7) and every doc carries the
// client's name, address, phone and email. Counting from inv_0001 upward
// walked the entire customer list. New tokens therefore carry a crypto-random
// suffix — `inv_0042_k3n8vq2p9xrt` — so the id space can't be enumerated.
//
// HOW EVERY LINK ALREADY SENT KEEPS WORKING
// The readers (legacy portal at /legacy/?share=…, BundlePublic for bundles)
// resolve the doc by whatever id sits in the ?share= param. So a link stays
// alive exactly as long as its doc keeps its id. We never rename, copy or
// delete a doc. resolveShareId() picks the target in this order:
//   1. entity.shareId — stamped on the invoice/quote/client the first time we
//      resolve. Once stamped it always wins, so every later re-mint (payment
//      state change, price edit, status flip) writes the SAME doc the customer
//      already has in their texts.
//   2. the legacy derivable id (inv_0042) IF that doc already exists AND is
//      readable AND has not been retired. Every share minted before this
//      change is in this bucket — the probe adopts it, so all links in the
//      wild keep resolving untouched. This is the "look it up the same way the
//      current code does" path: same pad4 id the old code wrote, we just check
//      for it instead of assuming it.
//   3. only when neither exists — a genuinely brand-new share — do we mint the
//      suffixed id.
// Net effect: re-minting is idempotent about WHICH doc it targets; only
// first-ever mints get the random suffix.
//
// 2026-08-02 — WHY STEP 2 GOT NARROWER. Step 2 as originally written kept the
// ENTIRE pre-2026-07-30 corpus guessable forever: it adopted the derivable id
// whenever one existed, cached it, stamped it, and every later re-mint
// (mark-paid, price edit, status flip) rewrote that same walkable doc with
// fresh data. A walk of inv_0001..inv_0300 returns clientName, clientPhone,
// clientEmail, clientAddress, the billTo* mirror, totals and balance — and
// bundle_<clientId> over small integers returns EVERY active quote for a
// client from one hit. The probe also failed OPEN, so the error path was the
// guessable path too. Two things close that:
//   • v2/scripts/backfill-share-tokens.mjs re-mints the corpus under suffixed
//     ids, stamps them on the records (so step 1 wins from then on), and
//     leaves a data-free tombstone at each old id so a link already in a
//     customer's texts still lands on a real page with a phone number.
//   • the probe below distinguishes 'retired' and 'unknown' from 'exists',
//     and refuses to adopt or write either. That is what stops the hole
//     reopening for one record at a time after the backfill has run.
//
// DEPLOY DEPENDENCY — the suffix means a customer URL can no longer be
// rebuilt from the invoice number alone. Every surface that hands a link to a
// customer must build it from shareIdForInvoice() / shareIdForQuote() /
// shareIdForClientBundle() below (or from the token mint* returns), NOT from
// `'inv_' + padStart(4,'0')`. Still hand-rolling the id as of this commit:
//   v2/src/lib/InvoiceDrill.svelte   shareUrl()
//   v2/src/lib/QuoteDrill.svelte     shareUrl()
//   v2/src/lib/ChaseQueue.svelte     invoice money link
//   v2/src/lib/CommandPalette.svelte "copy share link" action
//   v2/src/lib/JobDrill.svelte       invShareUrl()
// Those five are correct for every share that already exists (they fall back
// to the same derivable id we adopt in step 2) but will point at nothing for a
// share minted fresh under a suffix. They must land in the same deploy.
// Kill switch: flip to false to fall back to plain derivable ids (docs already
// stamped with a suffixed shareId keep theirs — nothing breaks either way).
const SHARE_SUFFIX_ENABLED = true;
// legacyId → resolved id, per session. Avoids re-probing Firestore on the
// second/third re-mint of the same invoice in one sitting.
const shareIdCache = new Map();

// 12 chars from a 32-symbol alphabet = 60 bits. Alphabet drops 0/o/1/l so a
// token read aloud or retyped off a screenshot doesn't get mangled. Masking
// with &31 keeps the draw uniform (no modulo bias).
const SHARE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
function randomShareSuffix(len = 12) {
  const out = new Array(len);
  const g = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (g && typeof g.getRandomValues === 'function') {
    const bytes = new Uint8Array(len);
    g.getRandomValues(bytes);
    for (let i = 0; i < len; i++) out[i] = SHARE_ALPHABET[bytes[i] & 31];
  } else {
    // No WebCrypto (shouldn't happen in any browser this app runs in). Still
    // far better than a sequential id, but say so out loud.
    console.warn('[share] crypto.getRandomValues unavailable — falling back to Math.random for the share token');
    for (let i = 0; i < len; i++) out[i] = SHARE_ALPHABET[Math.floor(Math.random() * 32)];
  }
  return out.join('');
}

// ─── Retirement marker ────────────────────────────────────────────────────
// A doc the backfill RETIRED (v2/scripts/backfill-share-tokens.mjs). Its
// customer data has been stripped and its id is one of the derivable ones the
// pre-2026-07-30 corpus leaked. Two absolute rules follow, and they are the
// whole reason this predicate exists:
//   • never ADOPT a retired id — the record's real share now lives at a
//     suffixed id, and adopting would hand the customer's link back to the
//     guessable one;
//   • never WRITE to a retired id — a re-mint there republishes name, address,
//     phone, email and balance at exactly the id the backfill just closed,
//     silently reopening the hole for that record.
// Both marks are checked because the tombstone carries both: `retired` is the
// boolean any future writer should test, `kind` is what a human reading the
// document in the Firestore console sees first.
export function isRetiredShareDoc(data) {
  return !!(data && (data.retired === true || data.kind === 'retired'));
}

// THREE answers where there used to be two. The old shareDocExists() collapsed
// "nothing there" and "I could not tell" into `true`, so the ERROR path was
// also the GUESSABLE path: one transient blip while minting a brand-new
// invoice wrote publicShares/inv_0311 — that customer's name, address, phone,
// email and balance at a walkable id — and stamped it on the record forever.
// A probe that cannot answer must not be allowed to publish PII.
//   'exists'  — a live share doc sits at this derivable id
//   'retired' — a tombstone sits there (see above)
//   'absent'  — nothing there
//   'unknown' — could not tell (offline / permission / transient)
async function probeShareDoc(id) {
  // Sandbox never touches prod: pretend the legacy doc is there so DEMO keeps
  // the old id and writePublicShare() no-ops as it always has.
  if (DEMO) return 'exists';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const snap = await fsGetDoc(fsDoc(db, 'publicShares', id));
      if (!snap.exists()) return 'absent';
      return isRetiredShareDoc(snap.data()) ? 'retired' : 'exists';
    } catch (e) {
      // One retry, because the overwhelmingly common cause is a phone that
      // lost signal for a second on a driveway — and 'unknown' costs a
      // customer's already-sent link its freshness (see below), so it is
      // worth one more round trip before paying that.
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      console.warn('[share] existence probe failed twice for ' + id +
        ' — minting an unguessable id rather than publishing customer data at a derivable one', e);
      return 'unknown';
    }
  }
  return 'unknown';
}

// Legacy-id ADOPTION, and the one job it has. A share minted before
// 2026-07-30 lives at a derivable id (inv_0042 / quote_1013 / bundle_7) and a
// customer may be holding that exact link, so a re-mint has to find it rather
// than silently mint a second doc and leave the sent link frozen. That is the
// ONLY reason this path still exists.
// Once v2/scripts/backfill-share-tokens.mjs has stamped every historical
// record with a suffixed shareId, the set of records this can fire for is
// empty — flip this to false and the derivable id space is closed for good.
// Safe either way: a stamped shareId always wins above, and the two refusals
// below (retired, unknown) already make adoption unable to reopen the hole.
const SHARE_ADOPT_LEGACY_IDS = true;

// legacyId: the derivable id the old code used (inv_0042 / quote_1013 / bundle_7)
// persistedId: entity.shareId, if we've already resolved this share before
// persist: writes the resolved id back onto the entity (best-effort)
async function resolveShareId(legacyId, persistedId, persist) {
  if (persistedId) {
    shareIdCache.set(legacyId, persistedId);
    return persistedId;
  }
  if (shareIdCache.has(legacyId)) return shareIdCache.get(legacyId);

  let probe = 'absent';
  if (SHARE_ADOPT_LEGACY_IDS) {
    probe = await probeShareDoc(legacyId);
    // 'exists' is the ONLY answer that may adopt. 'retired' and 'unknown' fall
    // through to a fresh suffixed id on purpose:
    //   retired → the record's live share is elsewhere; writing here would
    //             republish PII at the closed id.
    //   unknown → we cannot prove nothing is there, and the cost of guessing
    //             wrong in each direction is asymmetric. Guess "adopt" and a
    //             blip permanently publishes a customer's details at a
    //             walkable id. Guess "fresh" and an already-sent link keeps
    //             RENDERING, just frozen at its last minted state — which is
    //             exactly what every caller of these mint* functions already
    //             warns about and treats as non-fatal.
    if (probe === 'exists') {
      shareIdCache.set(legacyId, legacyId);
      if (persist) {
        try { await persist(legacyId); }
        catch (e) { console.warn('[share] could not stamp shareId (adopted existing doc, link unaffected)', e); }
      }
      return legacyId;
    }
    if (probe === 'retired') {
      console.warn('[share] ' + legacyId + ' is a retired tombstone — minting a fresh unguessable id ' +
        'instead of republishing customer data at the id the backfill closed');
    }
  }

  // SHARE_SUFFIX_ENABLED is a cosmetic kill switch; it is NOT allowed to point
  // a write at a tombstone or at an id we could not read. Those are precisely
  // the two ids where writing the customer's details is the bug.
  const suffix = SHARE_SUFFIX_ENABLED || probe === 'retired' || probe === 'unknown';
  const fresh = suffix ? legacyId + '_' + randomShareSuffix() : legacyId;
  shareIdCache.set(legacyId, fresh);
  if (persist) {
    // If this stamp fails the link still works (we return `fresh` and write
    // that doc); the only cost is that a later mint in a NEW session re-probes,
    // finds nothing at the legacy id, and mints a second doc — a stray, not a
    // broken link. Cache above covers the current session.
    try { await persist(fresh); }
    catch (e) { console.warn('[share] could not stamp shareId on the record', e); }
  }
  return fresh;
}

// Stamp the resolved token onto the record so every surface that builds a
// customer URL can read it synchronously (no Firestore round-trip in a
// template), and so the id survives a reload.
// Each builder returns an EMPTY patch when the array isn't there, rather than
// an empty array — a stamp is a nice-to-have and must never be the thing that
// rewrites a collection it couldn't read.
async function persistInvoiceShareId(num, shareId) {
  await patchData((raw) => {
    const arr = raw.invoices;
    if (!Array.isArray(arr) || arr.length === 0) return {};
    return {
      invoices: arr.map(i =>
        Number(i.num ?? i.id) === Number(num) ? { ...i, shareId } : i)
    };
  });
}
async function persistQuoteShareId(num, shareId) {
  await patchQuotes((raw) => {
    const arr = raw.quotes;
    if (!Array.isArray(arr) || arr.length === 0) return {};
    return {
      quotes: arr.map(q =>
        Number(q.num ?? q.id) === Number(num) ? { ...q, shareId } : q)
    };
  });
}
async function persistClientBundleShareId(clientId, bundleShareId) {
  await patchData((raw) => {
    const arr = raw.clients;
    if (!Array.isArray(arr) || arr.length === 0) return {};
    return {
      clients: arr.map(x =>
        Number(x.id) === Number(clientId) ? { ...x, bundleShareId } : x)
    };
  });
}

// Read-only token resolvers for UI that builds a customer URL. They return the
// stamped token when there is one and fall back to the derivable id (correct
// for every share minted before this change). Use these instead of
// hand-rolling `'inv_' + padStart(4,'0')` — a hand-rolled id points at nothing
// once a share has been minted with a suffix.
/** Token for an invoice's customer link. WRITES NOTHING — read-only resolver. */
export function shareIdForInvoice(inv) {
  if (!inv) return '';
  if (inv.shareId) return String(inv.shareId);
  const num = inv.num ?? inv.id;
  return num == null ? '' : 'inv_' + String(num).padStart(4, '0');
}
/** Token for a quote's customer link. WRITES NOTHING — read-only resolver. */
export function shareIdForQuote(q) {
  if (!q) return '';
  if (q.shareId) return String(q.shareId);
  const num = q.num ?? q.id;
  return num == null ? '' : 'quote_' + String(num).padStart(4, '0');
}
/** Token for a client's bundle link. WRITES NOTHING — read-only resolver. */
export function shareIdForClientBundle(client) {
  if (!client) return '';
  if (client.bundleShareId) return String(client.bundleShareId);
  return client.id == null ? '' : 'bundle_' + Number(client.id);
}

/**
 * Mint (or refresh) the publicShares doc for a quote so the customer-facing
 * /?share=quote_NNNN portal renders the current data.
 * WRITES: publicShares/<token> (whole-doc merge), and — on a first-ever
 * resolve — `shareId` back onto the quote row in cwc/quotes.
 * GUARANTEES: idempotent, including about WHICH doc id it targets, so
 * re-minting never orphans a link already sent. clientPhone is actively
 * SCRUBBED (deleteField) — the quote portal never renders it, so a
 * world-readable doc has no business carrying it. Returns the token.
 * @throws if the quote is not in the store.
 */
export async function mintQuoteShare(num) {
  const q = store.quotes.find(x => (x.num ?? x.id) === num);
  if (!q) throw new Error('quote not found: ' + num);
  const pad4 = String(num).padStart(4, '0');
  // Shape serves BOTH renderer generations: the v2 fields (items/bullets/
  // terms/title — same per-quote shape mintBundleShare writes) for
  // QuotePublic, plus the flattened lines/grand the legacy portal expects.
  const shareDoc = {
    num,
    // PII surface — re-verified 2026-08-01 against BOTH readers of quote_*
    // docs. Primary: QuotePublic via PublicApp.svelte (the v2 root's ?share=
    // router) — its header block renders clientName / clientAddress /
    // clientEmail, so those stay. Fallback: window.cwcBuildQuotePortalHTML
    // (public/dist/cwc-app.js via public/legacy/index.html) renders the same
    // three in its "Quoted For" block.
    clientName: q.clientName || q.contactName || '',
    clientEmail: q.clientEmail || q.contactEmail || '',
    clientAddress: q.clientAddress || q.contactAddress || '',
    // clientPhone is NOT rendered on either quote reader (the Call/Text
    // buttons dial CWC's own number, not the customer's; QuotePublic gets its
    // phone line from the client object PublicApp builds off THIS doc, so a
    // scrubbed field stays blank there too). A world-readable doc has no
    // business carrying it. deleteField() also scrubs it from docs minted
    // before this change, on their next re-mint.
    clientPhone: deleteField(),
    // contactName travels so the accept flow's greeting/signature prefill
    // matches the drill preview even on quotes whose clientName is blank.
    contactName: q.contactName || '',
    service: q.service || q.title || '',
    // title VERBATIM, no service fallback (unlike the bundle mint, whose
    // sections need a header no matter what): QuotePublic prints q.title as
    // a visible subtitle when set, so a backfilled one would show a line the
    // drill preview doesn't. service already travels on its own field.
    title: q.title || '',
    // Full v2 items VERBATIM — same as mintBundleShare. Tier/optional lines
    // keep tier/optional/optRate/selected/_key, so QuotePublic renders the
    // interactive package picker + add-on ticks on single quote_ links, not
    // just on bundles. Safe to copy as-is: applyQuoteSelection() guarantees
    // active lines carry real rate/amount and inactive ones carry 0s, so the
    // stamped totals below equal what the customer sees.
    items: Array.isArray(q.items) ? q.items.slice() : [],
    // The package in force. QuotePublic's activeTierOf prefers this stamp and
    // only falls back to inference (built for bundle docs, which omit it);
    // carrying it means the customer lands on exactly the package the drill
    // preview showed. deleteField() keeps tierless quotes' docs clean.
    selectedTier: (typeof q.selectedTier === 'string' && q.selectedTier !== '')
      ? q.selectedTier
      : deleteField(),
    // Flattened lines STAY for the /legacy/ fallback renderer, which reads
    // only lines/subtotal/grand and knows nothing of items.
    lines: Array.isArray(q.lines) ? q.lines : (Array.isArray(q.items)
      ? q.items.map(it => ({
          qty: Number(it.qty) || 1,
          desc: it.description || it.desc || '',
          price: Number(it.rate ?? it.price) || 0
        }))
      : []),
    // Scope bullets + terms — the "What's included" list and fine print the
    // drill preview renders under the totals; without them a single quote_
    // link showed a poorer document than the same quote inside a bundle.
    bullets: Array.isArray(q.bullets) ? q.bullets.slice() : [],
    bulletsTitle: q.bulletsTitle || null,
    terms: q.terms || '',
    subtotal: Number(q.subtotal) || 0,
    hst: Number(q.hst) || 0,
    grand: Number(q.grand) || Number(q.totalOverride) || 0,
    deposit: Number(q.deposit) || 0,
    depositPct: Number(q.depositPct) || 0,
    balance: Number(q.balance) || 0,
    includeHst: q.includeHst !== false,
    // Per-document tax-rate override — same pattern as mintInvoiceShare.
    // QuotePublic honours q.hstRate; without the stamp a non-13% quote's
    // recomputed ladder diverges from the stamped grand and PublicApp falls
    // back to totalOverride (right total, suppressed breakdown).
    hstRate: (typeof q.hstRate === 'number' && Number.isFinite(q.hstRate))
      ? q.hstRate
      : deleteField(),
    date: q.date || todayISO(),
    expires: q.expires || '',
    notes: q.notes || '',
    status: q.status || 'sent',
    // `sections` had ONE writer (this function) and ZERO readers — verified
    // 2026-08-01 against every renderer generation: cwcBuildQuotePortalHTML
    // (public/dist/cwc-app.js), the ?share= handler in public/legacy/
    // index.html, the polyfill, and all of v2/src. Per-section scope text on
    // a world-readable doc with nothing rendering it is exactly what the
    // PII-trim rule exists to remove; deleteField() also scrubs it from docs
    // minted before this change, on their next re-mint.
    sections: deleteField(),
    updatedAt: Date.now()
  };
  // Same doc the customer's existing link points at, when there is one.
  const shareId = await resolveShareId(
    'quote_' + pad4,
    q.shareId,
    (id) => persistQuoteShareId(num, id)
  );
  await writePublicShare(shareId, shareDoc);
  return shareId;
}

/**
 * Mint (or refresh) the publicShares doc for an invoice. Customer-facing share
 * URLs read THIS doc — cwc/data requires auth, so the unauthed customer can't
 * see it. Without this, share links 404 and the legacy portal spins.
 * WRITES: publicShares/<token> (whole-doc merge), and — on a first-ever
 * resolve — `shareId` back onto the invoice row in cwc/data.
 * GUARANTEES: idempotent about its target doc, so the payment-state re-mints
 * this fires on every mark-paid keep hitting the customer's existing link.
 * Items carry BOTH field generations (desc/price and description/rate) so
 * every legacy renderer generation shows real line text and real money.
 * Returns the token, or undefined when there is no such invoice — callers
 * treat a failure here as non-fatal (the record itself already saved).
 */
export async function mintInvoiceShare(num) {
  if (!num) return;
  const inv = store.invoices.find(i => Number(i.num ?? i.id) === Number(num));
  if (!inv) return;
  const c = store.clients.find(x => x.id === inv.clientId);
  const pad4 = String(num).padStart(4, '0');
  // Compute subtotal from items so the legacy portal has a consistent
  // 4-row totals breakdown (subtotal · HST · grand). Without subtotal,
  // the portal renders a bare "Total" and customers wonder where the HST
  // went.
  // Normalize whatever item shape the invoice carries; when it has NO items
  // array at all (56 of 109 real invoices — legacy rows with just service +
  // total), synthesize one line from service/total so the customer's share
  // page never renders an empty items table again.
  // Alias BOTH field-name generations onto every item. The legacy customer
  // portal has renderer paths that read `desc`/`price` strictly (no
  // description/rate fallback) — v2-shaped items rendered as blank lines at
  // $0.00 on the customer's screen (Adriana, 2026-07-07). Carrying both
  // spellings makes every renderer generation work.
  const itemsArr = (normalizeInvoiceItems(inv) || invoiceFallbackLine(inv)).map(it => ({
    ...it,
    desc:  it.description || it.desc || '',
    price: Number(it.rate ?? it.price) || 0
  }));
  // subtotalOf is the ONE rule (format.js). The old filter DROPPED discount
  // rows instead of subtracting them, so a discounted invoice's share doc —
  // the document the customer actually reads — showed the pre-discount
  // subtotal and then failed its own arithmetic against the stamped grand.
  const subtotalFromItems = subtotalOf(itemsArr);
  const subtotal = subtotalFromItems > 0 ? subtotalFromItems : (Number(inv.total) || 0);
  // legacy reader expects `lines: [{qty, desc, price}]` — one rule for that
  // mirror (legacyLinesFrom), so a discount row reaches the customer's legacy
  // page as a negative line instead of a positive charge that contradicts the
  // stamped subtotal directly above it.
  const lines = legacyLinesFrom(itemsArr);
  const shareDoc = {
    num: Number(num),
    // PII surface — verified 2026-07-30 against the legacy reader of inv_*
    // docs (showPublicInvoice() → buildInvoiceHTML() in public/legacy/
    // index.html) and re-verified 2026-08-01 against the v2 renderer
    // (lib/InvoicePublic.svelte), which normalises the SAME
    // `billToX || clientX` precedence at the top of the component. The legacy
    // page prints name, address, email AND phone (phone at buildInvoiceHTML
    // line ~2 of the block, `${phone?…}`), plus name+address get pre-filled
    // into the "book again" SMS body. So all four are genuinely displayed and
    // all four stay — nothing here is droppable without changing what the
    // customer sees. The client* set is the fallback half of that
    // `billToX || clientX` chain, so it stays too. What actually closes the
    // hole for invoices is the unguessable id below.
    // inv.clientName is the LAST rung — 37 of 61 recovery-snapshot invoices
    // carry it, and a row whose clientId no longer resolves used to mint a
    // share doc with NO name at all while the drill preview greeted the
    // customer correctly.
    clientName: c?.name || inv.billToName || inv.clientName || '',
    clientPhone: c?.phone || inv.billToPhone || inv.clientPhone || '',
    clientEmail: c?.email || inv.billToEmail || inv.clientEmail || '',
    clientAddress: c?.address || inv.billToAddress || inv.clientAddress || '',
    // service FIRST (the field legacy invoices carry) — notes are internal
    // and were leaking into the customer's "service" headline.
    // Sentence case, not the title-cased data default: this is the headline a
    // customer reads on the share page, not a `job.service` value. Resolves to
    // exactly 'Window cleaning' for CWC — see the write-path note in §0.
    service: inv.service || itemsArr[0]?.description || inv.notes || serviceNoun({ cap: true }),
    items: itemsArr,
    lines,
    subtotal,
    total: Number(inv.total) || 0,
    // hst/grand — verbatim stamps when the invoice carries them (history
    // frozen at the rate it was issued at). The handful of pre-grand legacy
    // rows get the SAME arithmetic every other surface already applies to
    // them — invoiceDue / invoiceTotals, format.js, at the document's own
    // hstRate when one is stamped — instead of the old `grand: total`
    // flattening, which had the customer's share page asking for the pre-tax
    // figure while the reminder SMS asked for the with-tax one. Rows with a
    // stamped grand are byte-identical to before (verified against all 61
    // recovery-snapshot invoices, scripts/_recovery/current.json).
    hst: Number(inv.hst) > 0
      ? Number(inv.hst)
      : (Number(inv.grand) > 0 ? 0 : invoiceTotals(subtotal, inv.includeHst !== false, documentHstRate(inv)).hst),
    grand: invoiceDue(inv, documentHstRate(inv)),
    includeHst: inv.includeHst !== false,
    date: inv.date || '',
    notes: inv.notes || '',
    payMethod: inv.payMethod || '',
    payStatus: inv.payStatus || (inv.paid ? 'paid' : 'unpaid'),
    paid: !!inv.paid,
    // Receipt facts — the v2 document's paid state prints "Payment received
    // · <date> · <method>". Without paidAt the customer's page could never
    // say WHEN. toDateString flattens Firestore Timestamps to YYYY-MM-DD so
    // the world-readable doc carries a plain string, not a Timestamp object.
    // Every writer above stamps `paidAt: nowIso` (a full UTC ISO instant), and
    // toDateString now resolves an instant to the OPERATOR'S calendar day — so
    // a payment settled at 8pm prints tonight's date on the document the
    // customer keeps, not tomorrow's. This line is unchanged; the fix is in
    // format.js, where every other money surface reads the same rule.
    paidAt: toDateString(inv.paidAt) || '',
    // Deposit ladder — carried from the source quote at convert time. The
    // renderer shows "Deposit due now / Balance on completion"; the share doc
    // must carry the same three fields or the customer's page silently loses
    // the split the drill preview shows. Re-mints on payment-state change
    // refresh docs minted before these fields existed.
    depositPct: Number(inv.depositPct) || 0,
    deposit: Number(inv.deposit) || 0,
    balance: Number(inv.balance) || 0,
    // ── THE DEPOSIT DOUBLE-BILL, on the CUSTOMER'S side of the wall ────────
    // v132 fixed the double-bill in QuoteDrill and InvoicePublic, and the fix
    // was real — but `depositPaid` appeared ZERO times in this file, so it
    // never reached the world-readable doc. InvoicePublic derives
    // `depositSettled` from `inv.depositPaid === true`; reading a field that
    // is never written, it was permanently false on the customer's page.
    //
    // So the ladder rendered correctly in Sam's drill preview and the
    // customer, who had already paid the deposit by card, still saw the FULL
    // amount with a live Pay button. The one surface the fix was for was the
    // one surface it never reached.
    //
    // These three are what make the settled state legible: whether it is
    // settled, when, and how much has actually landed.
    depositPaid: inv.depositPaid === true,
    depositPaidAt: toDateString(inv.depositPaidAt) || '',
    amountPaid: Number(inv.amountPaid) || 0,
    // Per-document tax-rate override — read surfaces honour inv.hstRate when
    // a document was issued at a non-13% rate. Written only when the invoice
    // genuinely carries a numeric rate; deleteField() keeps every other doc
    // clean and scrubs a stale rate on re-mint.
    hstRate: (typeof inv.hstRate === 'number' && Number.isFinite(inv.hstRate))
      ? inv.hstRate
      : deleteField(),
    // Scope bullets — the "What's included" list carried from the quote at
    // convert time; the document renders them under the totals.
    bullets: Array.isArray(inv.bullets)
      ? inv.bullets.filter(l => typeof l === 'string' && l.trim() !== '')
      : [],
    bulletsTitle: inv.bulletsTitle || '',
    // Card-payment link (Stripe) — present only when Sam enabled it for
    // this invoice; share/public renderers may show a "Pay by card" CTA.
    stripeUrl: inv.stripeUrl || '',
    // ...and whether that link is still live. The webhook retires a spent
    // link on the INVOICE row (stripeLinkActive:false, so nothing offers a
    // link Stripe has already closed) but merges only `amountPaid` onto this
    // doc — so without this field the customer's page cannot tell a live link
    // from the one their own payment closed, and re-clicking it charges the
    // original figure again. A doc minted before this field existed reads
    // undefined, which the page treats as live: the behaviour it already had.
    stripeLinkActive: inv.stripeLinkActive !== false,
    billToName:    inv.billToName    || c?.name    || inv.clientName    || '',
    billToPhone:   inv.billToPhone   || c?.phone   || inv.clientPhone   || '',
    billToEmail:   inv.billToEmail   || c?.email   || inv.clientEmail   || '',
    billToAddress: inv.billToAddress || c?.address || inv.clientAddress || '',
    updatedAt: new Date().toISOString()
  };
  // Re-mints fire on every payment-state change. resolveShareId keeps them
  // pointed at the doc the customer's existing link already resolves to; only
  // an invoice that has never been shared gets the suffixed id.
  const shareId = await resolveShareId(
    'inv_' + pad4,
    inv.shareId,
    (id) => persistInvoiceShareId(num, id)
  );
  await writePublicShare(shareId, shareDoc);
  return shareId;
}

// Mint a bundle share — ONE link that renders ALL active (non-declined,
// non-expired) quotes for a client as a multi-section proposal page.
// Sam's flow: client has 2+ quotes (e.g. Monaco with Underground + Surface),
// click "Send bundle" on the ClientDrill → bundle doc is written, share URL
// is copied to clipboard. Customer opens once, sees both proposals with a
// combined header total, deposit ladder per quote, and one Print button.
//
// Token shape: `bundle_<clientId>` — stable per client so repeat sends reuse
// the same URL (Sam can update a quote, re-mint the bundle, customer's
// existing link picks up the change without needing a new send).
/**
 * WRITES: publicShares/<token> holding every ACTIVE quote for the client, and
 * — on a first-ever resolve — `bundleShareId` back onto the client record.
 * GUARANTEES: declined and expired quotes are excluded; the customer never
 * sees a proposal they already turned down. The `quotes` array is rewritten
 * wholesale on every mint, so a re-mint scrubs contact copies written by
 * earlier versions. Stable per client, so repeat sends reuse one URL.
 * @throws if the client is unknown or has no active quotes to bundle.
 */
export async function mintBundleShare(clientId) {
  if (clientId == null) throw new Error('mintBundleShare: clientId required');
  const c = (store.clients || []).find(x => x.id === Number(clientId));
  if (!c) throw new Error('mintBundleShare: client not found');

  // Include drafts + sent + viewed + accepted. Skip declined + expired so
  // the customer doesn't see proposals they already turned down.
  const eligible = (store.quotes || [])
    .filter(q => Number(q.clientId) === Number(clientId))
    .filter(q => {
      const s = String(q.status || 'draft');
      return s !== 'declined' && s !== 'expired';
    })
    .slice()
    .sort((a, b) => Number(a.num) - Number(b.num));

  if (eligible.length === 0) {
    throw new Error('No active quotes for this client to bundle.');
  }

  // Normalize each quote into the share-doc shape used by QuotePublic so
  // the bundle viewer can render them with no special-cases.
  //
  // PII: the per-quote clientName/clientPhone/clientEmail/clientAddress that
  // used to be copied onto EVERY entry are gone. Verified 2026-07-30 —
  // BundlePublic.svelte renders `<QuotePublic quote={q} client={{ name,
  // phone, email, address }} />` where that client object is built from the
  // BUNDLE-level fields below, and QuotePublic reads `c?.name || q?.contactName`
  // (…Phone/…Email/…Address). It never reads q.clientPhone & co. So those
  // per-quote copies were dead weight that duplicated the customer's contact
  // details N times inside a world-readable doc. The `quotes` array is
  // rewritten wholesale on every mint, so re-minting scrubs the old copies.
  const quoteDocs = eligible.map(q => {
    const doc = {
      num:           Number(q.num ?? q.id),
      id:            Number(q.id ?? q.num),
      title:         q.title || q.service || '',
      service:       q.service || q.title || '',
      lines: Array.isArray(q.lines) ? q.lines.slice()
           : (Array.isArray(q.items) ? legacyLinesFrom(q.items) : []),
      items:         Array.isArray(q.items) ? q.items.slice() : [],
      bullets:       Array.isArray(q.bullets) ? q.bullets.slice() : [],
      bulletsTitle:  q.bulletsTitle || null,
      subtotal:      Number(q.subtotal) || 0,
      hst:           Number(q.hst) || 0,
      // format.quoteValue is THE precedence for "what is this proposal worth":
      // override first (a $0 freebie or warranty re-do is a real answer, and
      // the `grand ||` read this replaced resolved it to the stale computed
      // grand), then the stamped grand, then computed from the rows at the
      // document's own clamped rate. That last rung is what stops a quote
      // written in the legacy app — or one never saved through a v2 save —
      // from entering the bundle header at $0 while its own body, rendered by
      // QuotePublic from the same rows, prints four thousand dollars. The
      // combined header below sums these; it has to agree with the pages
      // under it. For a quote with a stamped grand and no override — the
      // shape of essentially every quote in this business — the number is
      // identical to what this wrote before.
      grand:         quoteValue(q),
      deposit:       Number(q.deposit) || 0,
      depositPct:    Number(q.depositPct) || 0,
      balance:       Number(q.balance) || 0,
      includeHst:    q.includeHst !== false,
      date:          q.date || todayISO(),
      expires:       q.expires || '',
      notes:         q.notes || '',
      terms:         q.terms || '',
      status:        q.status || 'sent'
    };
    // THE TWO FIELDS mintQuoteShare STAMPS, AND FOR THE SAME REASON. The
    // bundle renders each entry through the very same <QuotePublic>, which
    // honours q.hstRate and prefers q.totalOverride. Without them the same
    // quote showed one ladder on its single quote_ link and a different one
    // inside the bundle_ link: recomputed at the compiled 13% for a non-13%
    // document, and with a hand-typed override silently ignored.
    //
    // Omitted rather than deleteField()'d — Firestore rejects a delete
    // sentinel inside an array element, and the `quotes` array is rewritten
    // wholesale on every mint, so an absent field IS the scrub.
    if (typeof q.hstRate === 'number' && Number.isFinite(q.hstRate)) {
      doc.hstRate = q.hstRate;
    }
    if (q.totalOverride != null && Number.isFinite(Number(q.totalOverride))) {
      doc.totalOverride = Number(q.totalOverride);
    }
    return doc;
  });

  // Combined header math — what the customer sees at the top.
  const combinedGrand   = quoteDocs.reduce((s, q) => s + (Number(q.grand) || 0), 0);
  const combinedDeposit = quoteDocs.reduce((s, q) => s + (Number(q.deposit) || 0), 0);
  const combinedBalance = quoteDocs.reduce((s, q) => s + (Number(q.balance) || (q.grand - q.deposit) || 0), 0);

  const shareDoc = {
    kind:          'bundle',
    clientId:      Number(clientId),
    // These four ARE rendered: BundlePublic prints clientName (hero title) and
    // clientAddress (hero sub-line), and hands all four to QuotePublic, whose
    // header block prints address, phone and email. Verified 2026-07-30 —
    // they stay. One copy per bundle now instead of one per quote.
    clientName:    c.name || '',
    clientPhone:   c.phone || '',
    clientEmail:   c.email || '',
    clientAddress: c.address || '',
    quotes:        quoteDocs,
    combined: {
      count:      quoteDocs.length,
      grand:      Math.round(combinedGrand * 100) / 100,
      deposit:    Math.round(combinedDeposit * 100) / 100,
      balance:    Math.round(combinedBalance * 100) / 100
    },
    createdAt:     Date.now(),
    updatedAt:     Date.now()
  };
  // Still stable per client — re-minting refreshes the SAME url Sam already
  // sent (that stability was the whole point of the bundle token). What
  // changed: a client who has never had a bundle minted gets
  // `bundle_7_k3n8vq2p9xrt` instead of `bundle_7`, and the token is stamped on
  // the client record so the next mint finds it. A client who already has
  // `bundle_7` in Firestore keeps it — that link is in someone's inbox.
  const token = await resolveShareId(
    'bundle_' + Number(clientId),
    c.bundleShareId,
    (id) => persistClientBundleShareId(clientId, id)
  );
  await writePublicShare(token, shareDoc);
  return token;
}

/**
 * Create a new quote.
 * WRITES: cwc/quotes — appends one row to `quotes[]` and advances
 * `nextQuoteNum`. Stamps createdAt/createdBy.
 * GUARANTEES: the number is allocated INSIDE the transaction from
 * max(existing num, nextQuoteNum), so two writers (or v2 and the legacy CRM)
 * can't collide on one quote number. Returns the new num.
 */
export async function createQuote(fields = {}) {
  const nowIso = new Date().toISOString();
  const tsNow = Date.now();
  const who = viewerName();
  let newNum;
  await patchQuotes((raw) => {
    const arr = Array.isArray(raw.quotes) ? raw.quotes : [];
    const maxNum = arr.reduce((m, q) => Math.max(m, Number(q.num) || Number(q.id) || 0), 0);
    newNum = Math.max(maxNum + 1, Number(raw.nextQuoteNum) || 1001);
    const newQ = {
      num: newNum,
      id: newNum,
      clientId: null, clientName: '', clientPhone: '', clientEmail: '', clientAddress: '',
      service: '',
      lines: [],
      items: [],
      subtotal: 0, hst: 0, grand: 0,
      deposit: 0, depositPct: 25, balance: 0,
      includeHst: true,
      date: todayISO(),
      expires: '',
      notes: '',
      status: 'draft',
      createdAt: tsNow,
      updatedAt: tsNow,
      createdBy: who,
      ...fields
    };
    return {
      quotes: [...arr, newQ],
      nextQuoteNum: newNum + 1
    };
  });
  return newNum;
}

// ─── §9b Commercial jobs ──────────────────────────────────────────────────
// Commercial jobs are multi-day project bookings (windows on a condo build,
// post-construction cleans, recurring office contracts). Stored in their
// own array because the residential job schema doesn't fit:
//   - multi-day schedule (scheduleStart → scheduleEnd)
//   - per-project value with separate deposit + paid tracking
//   - contact may be a company name rather than an individual client
//
// Fields:
//   id, projectName, clientId?, contactCompany, contactName, contactPhone,
//   contactEmail, siteAddress, scheduleStart, scheduleEnd, totalValue,
//   deposit, payStatus ('unpaid'|'partial'|'paid'), paidAt, status
//   ('planning'|'scheduled'|'active'|'done'|'cancelled'), crew (string[]),
//   estimatedHours, notes, createdAt, createdBy, lastEditedAt, lastEditedBy.
/**
 * WRITES: `commercialJobs[]` — the matched row merged with `fields`, plus
 * lastEditedBy/At. GUARANTEES: an unknown id is a no-op patch, never an
 * array rewrite; nothing else in the doc is touched.
 */
export async function updateCommercialJob(id, fields) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  await patchData((raw) => ({
    commercialJobs: replaceById(raw.commercialJobs, id, (j) => ({
      ...j, ...fields, lastEditedBy: who, lastEditedAt: nowIso
    }))
  }));
}
/**
 * WRITES: appends one row to `commercialJobs[]` with the full default schema
 * plus `fields`. GUARANTEES: the id is allocated inside the transaction from
 * the freshest array, so concurrent creates can't collide. Returns the id.
 */
export async function createCommercialJob(fields = {}) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  let newId;
  await patchData((raw) => {
    const maxId = (raw.commercialJobs || []).reduce((m, j) => Math.max(m, Number(j.id) || 0), 0);
    newId = maxId + 1;
    const newJob = {
      id: newId,
      projectName: '', contactCompany: '', contactName: '', contactPhone: '', contactEmail: '',
      siteAddress: '',
      scheduleStart: todayISO(), scheduleEnd: todayISO(),
      totalValue: 0, deposit: 0,
      payStatus: 'unpaid', paidAt: null,
      status: 'planning',
      crew: [], estimatedHours: 0, notes: '',
      createdAt: nowIso, createdBy: who,
      lastEditedAt: nowIso, lastEditedBy: who,
      _createdAt: nowIso, _createdBy: 'v2-commercial',
      ...fields
    };
    return { commercialJobs: [...(raw.commercialJobs || []), newJob] };
  });
  return newId;
}
/**
 * WRITES: `commercialJobs[]` minus the matched row. GUARANTEES: the
 * wipe-guard refuses this if it would empty a collection of them; the
 * project's invoice (a separate record) is left alone.
 */
export async function deleteCommercialJob(id) {
  await patchData((raw) => ({
    commercialJobs: (raw.commercialJobs || []).filter(j => j.id !== id)
  }));
}
/**
 * Undo for deleteCommercialJob: the EXACT snapshot row goes back. Nothing is
 * invented — no new id, no fresh stamps — so a project that was deleted by a
 * mis-tap reads exactly as it did before. WRITES: appends the row to
 * `commercialJobs[]`. GUARANTEES: a row whose id is already present is left
 * alone (a double Undo cannot mint a twin); a snapshot without an id throws
 * so the toast's Undo stays open on failure instead of pretending.
 * @param snapshot the row as it was before deleteCommercialJob.
 */
export async function restoreCommercialJob(snapshot) {
  if (!snapshot) throw new Error('Nothing to restore');
  if (snapshot.id == null) throw new Error('That project has no id — it cannot be restored');
  await patchData((raw) => {
    const rows = raw.commercialJobs || [];
    if (rows.some(j => j?.id === snapshot.id)) return {};   // already back
    return { commercialJobs: [...rows, snapshot] };
  });
}
/**
 * WRITES: `stage` AND `status` (two names for one thing — the legacy admin
 * tool reads `stage`, v2 reads `status`) plus a `<status>At` stamp.
 * GUARANTEES: reads from either field find the same value, so the two apps
 * can never disagree about where a project is.
 */
export async function setCommercialStatus(id, status) {
  // Write to both `stage` (the canonical field used by the legacy admin tool
  // and the data we read from) and `status` (legacy v2 field) so reads from
  // either field find the value. Also stamp `<stage>At` for the activity feed.
  await updateCommercialJob(id, {
    stage: status,
    status,
    [`${status}At`]: new Date().toISOString()
  });
}
/**
 * MONEY. WRITES: `commercialJobs[]` — payStatus, paidAt, payMethod and
 * (when an amount is given) paymentReceived on the matched project.
 * GUARANTEES: paidAt is only stamped on a full 'paid'; a 'partial' keeps
 * whatever paidAt was already there, and anything else clears it — so a
 * project can be walked back to unpaid without leaving a false paid date.
 */
export async function markCommercialPaid(id, opts = {}) {
  const { payStatus = 'paid', amount = null, payMethod = null } = opts;
  const nowIso = new Date().toISOString();
  const who = viewerName();
  await patchData((raw) => ({
    commercialJobs: replaceById(raw.commercialJobs, id, (j) => ({
      ...j,
      payStatus,
      paidAt: payStatus === 'paid' ? nowIso : (payStatus === 'partial' ? j.paidAt : null),
      payMethod: payMethod || j.payMethod || null,
      ...(amount != null ? { paymentReceived: Number(amount) || 0 } : {}),
      lastEditedBy: who,
      lastEditedAt: nowIso
    }))
  }));
}

// ─── §9c Contractor batches (Dazzle / Northern) ──────────────────────────
// A "batch" wraps one dispatch from a contractor — typically a list of houses
// from Dazzle, or a multi-day commercial project from Northern. Sub-jobs live
// in the normal `jobs` collection tagged with contractorId + contractorBatchId,
// so the regular crew flow handles them (Mark Done, cash collector, pay).
//
// Batches store the meta + audit trail: who created, when, status of the
// invoice flow (open → invoiced → paid → closed), optional photo of the
// source list, contractor-side notes.
//
// Lifecycle: open → in_progress → invoiced → paid → closed
//   open         = dispatch just received, no jobs scheduled yet
//   in_progress  = jobs scheduled, some/all not yet done
//   invoiced     = all jobs done, invoice sent to contractor
//   paid         = contractor paid the invoice
//   closed       = manual close (e.g. cancelled dispatch)

/**
 * WRITES: appends one row to `contractorBatches[]` at status 'open'.
 * GUARANTEES: the id is a timestamp+random STRING minted before the write, so
 * two devices dispatching at once cannot collide even before the snapshot
 * reconciles. Creates no jobs — sub-jobs come from addContractorSubJob.
 * Returns the new batch id.
 */
export async function createContractorBatch(fields = {}) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  // String IDs (timestamp + random) so multiple devices can mint without
  // colliding before the Firestore snapshot reconciles.
  const newId = 'cb_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  await patchData((raw) => ({
    contractorBatches: [
      ...(raw.contractorBatches || []),
      {
        id:             newId,
        contractorId:   'dazzle',
        label:          '',
        date:           todayISO(),
        status:         'open',
        photoUrl:       null,
        notes:          '',
        invoiceId:      null,
        invoicedAt:     null,
        paidAt:         null,
        createdAt:      nowIso,
        createdBy:      who,
        updatedAt:      nowIso,
        ...fields,
      }
    ]
  }));
  return newId;
}

/**
 * WRITES: `contractorBatches[]` — the matched row merged with `fields`, plus
 * updatedAt/updatedBy. GUARANTEES: the batch's sub-jobs are untouched; an
 * unknown id is a no-op.
 */
export async function updateContractorBatch(id, fields) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  await patchData((raw) => ({
    contractorBatches: (raw.contractorBatches || []).map(b =>
      b.id === id ? { ...b, ...fields, updatedAt: nowIso, updatedBy: who } : b
    )
  }));
}

/**
 * WRITES: `contractorBatches[]` minus the matched row, AND `jobs[]` with the
 * batch's sub-jobs UNLINKED (contractorBatchId/contractorId nulled).
 * GUARANTEES: the sub-jobs themselves survive — the work history and the pay
 * already earned on it are never deleted by removing a batch. One atomic
 * write, so a job can't be left pointing at a batch that no longer exists.
 */
export async function deleteContractorBatch(id) {
  await patchData((raw) => ({
    contractorBatches: (raw.contractorBatches || []).filter(b => b.id !== id),
    // Also unlink any sub-jobs (don't delete the jobs themselves — Sam may
    // want to keep the work history even if the batch is gone).
    jobs: (raw.jobs || []).map(j =>
      j.contractorBatchId === id
        ? { ...j, contractorBatchId: null, contractorId: null }
        : j
    )
  }));
}

/**
 * Create a sub-job for a contractor batch — like quickScheduleJob, but always
 * tagged with the batch metadata so it flows through the contractor math.
 * WRITES: appends one row to `jobs[]` and bumps the batch to 'in_progress'
 * (both in ONE patch, so a job can never exist under a still-'open' batch).
 * GUARANTEES: sub-job ids start at 100000 so they can't collide with the
 * residential id sequence. The status bump is idempotent — a batch already
 * past 'open' is left where it is. Returns the new job id.
 * @throws if the batch doesn't exist (checked inside the builder against
 *         fresh server state, so a batch deleted mid-flight is caught).
 */
export async function addContractorSubJob(batchId, {
  date     = todayISO(),
  time     = '09:00',
  dur      = 1.5,
  cleaner  = '',
  total    = 0,
  service  = '',
  address  = '',
  notes    = '',
  cleanerPayoutOverride = null     // for flat-payout contractors (Northern)
} = {}) {
  if (!batchId) throw new Error('addContractorSubJob: batchId required');
  const nowIso = new Date().toISOString();
  const who = viewerName();
  let newId;
  await patchData((raw) => {
    const batch = (raw.contractorBatches || []).find(b => b.id === batchId);
    if (!batch) throw new Error('Batch not found: ' + batchId);
    const maxId = (raw.jobs || []).reduce((m, j) => Math.max(m, Number(j.id) || 0), 0);
    newId = Math.max(maxId + 1, 100000);
    const newJob = {
      id:                newId,
      clientId:          null,
      clientName:        address || batch.label || '',
      date, time, dur,
      cleaner,
      total:             Number(total) || 0,
      service:           service || '',
      notes:             notes || '',
      status:            'scheduled',
      contractorId:      batch.contractorId,
      contractorBatchId: batchId,
      contractorAddress: address || '',
      ...(cleanerPayoutOverride != null
        ? { cleanerPayoutOverride: Number(cleanerPayoutOverride) || 0 }
        : {}),
      _createdAt:        nowIso,
      _createdBy:        who,
      lastEditedAt:      nowIso,
      lastEditedBy:      who
    };
    // Bump batch status to in_progress now that there's a sub-job. Idempotent
    // — if it's already past that, leave it alone.
    const bumpStatus = batch.status === 'open' ? 'in_progress' : batch.status;
    return {
      jobs: [...(raw.jobs || []), newJob],
      contractorBatches: (raw.contractorBatches || []).map(b =>
        b.id === batchId
          ? { ...b, status: bumpStatus, updatedAt: nowIso, updatedBy: who }
          : b
      )
    };
  });
  return newId;
}

/**
 * Remove the batch-link from a job, keeping the job (Sam mis-assigned it).
 * WRITES: `jobs[]` — contractorBatchId/contractorId nulled, contractorAddress
 * cleared, on the matched row. GUARANTEES: the job keeps its money, crew and
 * completion state. For "delete this house entirely", follow with deleteJob.
 */
export async function unlinkJobFromBatch(jobId) {
  await patchData((raw) => ({
    jobs: replaceById(raw.jobs, jobId, (j) => ({
      ...j, contractorBatchId: null, contractorId: null, contractorAddress: ''
    }))
  }));
}

// ─── §9d Jobs ─────────────────────────────────────────────────────────────
// Each one rewrites the matching array with a single patched item and
// persists via patchData(): painted locally at once, written transactionally,
// and unpainted if the server refuses (see §7).

// The one array-patch primitive. Returns a NEW array (wholesale replacement —
// the identity contract §1 and §3 depend on) and leaves it unchanged in
// length, so an id that matches nothing can never shrink a collection.
function replaceById(arr, id, patcher) {
  return (arr || []).map(x => x.id === id ? patcher(x) : x);
}

/**
 * The general job editor.
 * WRITES: `jobs[]` (matched row + lastEditedBy/At) and, when `total` changed
 * AND the job has a linked invoice, `invoices[]` too — subtotal/HST/grand
 * recomputed and the auto line-item refreshed. Then re-mints the invoice's
 * customer share.
 * GUARANTEES: a hand-built MULTI-line invoice is never rewritten — only the
 * single-line auto-invoice shape is regenerated, so a curated bill survives a
 * price correction on the job. Both arrays land in ONE atomic patch, so the
 * job and its invoice can never disagree about the money.
 */
export async function updateJob(id, fields) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  const svcDefault = defaultService();
  await patchData((raw) => {
    const job = (raw.jobs || []).find(j => j.id === id);
    if (!job) return {};
    const updatedJob = { ...job, ...fields, lastEditedBy: who, lastEditedAt: nowIso };
    const patch = { jobs: replaceById(raw.jobs, id, () => updatedJob) };
    // If the job total changed AND there's a linked invoice, recompute its
    // subtotal / HST / grand so the customer-facing invoice + AR list
    // reflect the corrected price. Otherwise the invoice keeps a stale
    // total (and shares show the wrong number to the client).
    let invToShare = null;
    if ('total' in fields && Number(fields.total) !== Number(job.total)) {
      const linkedInv = findInvoiceForJob(raw.invoices, job);
      if (linkedInv) {
        const includeHst = linkedInv.includeHst !== false;
        const totals = computeInvoiceTotals(updatedJob.total, includeHst);
        // Refresh the single-line auto-item to match the new total. Skip
        // for hand-built multi-line invoices (admin curated those).
        const existingItems = Array.isArray(linkedInv.items) ? linkedInv.items : [];
        const isAutoSingleLine = existingItems.length <= 1;
        const refreshedItems = isAutoSingleLine
          ? [{
              description: (existingItems[0]?.description) || updatedJob.service || svcDefault,
              qty: 1,
              rate: totals.total,
              amount: totals.total
            }]
          : existingItems;
        patch.invoices = replaceById(raw.invoices, linkedInv.id, (i) => ({
          ...i,
          total: totals.total,
          hst:   totals.hst,
          grand: totals.grand,
          includeHst,
          items: refreshedItems,
          lastEditedBy: who,
          lastEditedAt: nowIso
        }));
        invToShare = linkedInv.num ?? linkedInv.id;
      }
    }
    return patch;
  });
  // If the total drove an invoice update, refresh the customer-facing share.
  // Find the invoice from the current store (post-update) so we mint the
  // freshly-recomputed totals, not the pre-update read.
  const inv = store.invoices.find(i => i.jobId === id);
  if (inv && 'total' in fields) {
    try { await mintInvoiceShare(inv.num ?? inv.id); } catch (e) { console.warn('[updateJob] share mint failed', e); }
  }
}

/**
 * Bulk job edit for the dispatch board's multi-select.
 * WRITES: `jobs[]` — the same `fields` merged onto every matched row, in ONE
 * patch (a single round-trip against a doc with a ~1/sec write ceiling, not N).
 * GUARANTEES: all-or-nothing — five jobs are reassigned together or not at
 * all. The returned count is assigned from OUTSIDE the builder, so the
 * builder running twice (optimistic + transaction) cannot double it.
 * NOT for `total`: there is no invoice recompute here. Route price edits
 * through updateJob one at a time.
 * @returns how many jobs actually matched.
 */
export async function bulkUpdateJobs(ids, fields) {
  return bulkPatchJobs((ids || []).map(id => ({ id, fields })));
}

/**
 * Bulk job edit with PER-ROW fields — the shape a multi-row Undo needs, where
 * each job goes back to its own previous cleaner/date/time rather than all of
 * them to one value. bulkUpdateJobs is the same-fields-everywhere special
 * case and delegates here, so there is one bulk writer.
 * WRITES: `jobs[]` — each entry's `fields` merged onto its own row, in ONE
 * patch with the same lastEditedBy/At stamps a single edit writes.
 * GUARANTEES: all-or-nothing; a later entry for the same id wins; ids that
 * match nothing are skipped, not invented. The count is assigned from OUTSIDE
 * the builder, so the builder running twice (optimistic + transaction) cannot
 * double it. NOT for `total`: no invoice recompute here — route price edits
 * through updateJob one at a time.
 * @param {{id:number|string, fields:object}[]} entries
 * @returns how many jobs actually matched.
 */
export async function bulkPatchJobs(entries) {
  const byId = new Map();
  for (const e of (entries || [])) {
    if (!e || e.id == null || !e.fields || typeof e.fields !== 'object') continue;
    const key = String(e.id);
    byId.set(key, { ...(byId.get(key) || {}), ...e.fields });
  }
  if (byId.size === 0) return 0;
  const nowIso = new Date().toISOString();
  const who = viewerName();
  // Count OUTSIDE the builder. patchData runs the builder at least twice (once
  // optimistically, once per transaction attempt), so an n++ inside it
  // double-counted — selecting 5 jobs toasted "Assigned Duk to 10 jobs".
  let n = 0;
  await patchData((raw) => {
    let matched = 0;
    const jobs = (raw.jobs || []).map(j => {
      const fields = byId.get(String(j.id));
      if (!fields) return j;
      matched++;
      return { ...j, ...fields, lastEditedBy: who, lastEditedAt: nowIso };
    });
    n = matched;
    return { jobs };
  });
  return n;
}

/**
 * Create a job. Use this rather than a direct patchData so audit stamps stay
 * consistent. `source` names the entry point ('v2-fab', 'v2-calendar-drag')
 * for the internal `_createdBy` trail.
 * WRITES: appends one row to `jobs[]` with the full default schema + `fields`.
 * GUARANTEES: the id is allocated INSIDE the transaction from the freshest
 * jobs array, so two devices creating at once can't mint the same id. Creates
 * no invoice — that happens at markJobDone. Returns the new job id.
 */
export async function createJob(fields = {}, { source = 'v2' } = {}) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  const svcDefault = defaultService();
  let newId;
  await patchData((raw) => {
    const maxId = (raw.jobs || []).reduce((m, j) => Math.max(m, Number(j.id) || 0), 0);
    newId = maxId + 1;
    const newJob = {
      id: newId,
      clientId: null, clientName: '', date: todayISO(), time: '09:00',
      // The trade's booking length, not a compiled `2`: a caller that passes
      // `dur` in `fields` still wins below.
      dur: defaultJobHours(fields.service || svcDefault),
      cleaner: '', service: svcDefault, total: 0,
      status: 'scheduled', payStatus: 'unpaid', paid: false, payMethod: '', notes: '',
      soldBy: who,
      createdAt: nowIso, createdBy: who,
      lastEditedAt: nowIso, lastEditedBy: who,
      _createdAt: nowIso, _createdBy: source,
      ...fields
    };
    return { jobs: [...(raw.jobs || []), newJob] };
  });
  return newId;
}

/**
 * WRITES: `jobs[]` minus the matched row, and `invoices[]` minus any linked
 * invoice whose total is exactly 0.
 * GUARANTEES: only a ZERO-total draft invoice is swept — an invoice carrying
 * real money is never deleted as a side effect of deleting a job, so a bill
 * that may already have been sent to a customer survives. The wipe-guard
 * still applies to both arrays.
 */
export async function deleteJob(id) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  // We also remove any draft-only auto-invoice linked to this job to avoid
  // dangling AR rows pointing at a deleted job.
  await patchData((raw) => ({
    jobs:     (raw.jobs || []).filter(j => j.id !== id),
    invoices: (raw.invoices || []).filter(i => !(i.jobId === id && Number(i.total) === 0))
  }));
  return { id, at: nowIso, by: who };
}

// ─── §9e Recurring series ─────────────────────────────────────────────────
// Standing plans (see recurring.js). Jobs are booked one occurrence at a
// time via bookSeriesOccurrence — the series itself never auto-creates a
// job (same no-auto-fire invariant the whole app respects).
//
// DATE INVARIANT: every date written here comes out of recurring.js, whose
// computeNextDate() is contractually STRICTLY FORWARD. That is what stops a
// plan stalling on a date it can never leave. Never hand-roll a next date.
import { computeNextDate as _recComputeNext, snapToDow as _recSnap, firstOccurrence as _recFirst } from './recurring.js';

/**
 * WRITES: appends one row to `recurringSeries[]`, seeding `nextDate` from
 * firstOccurrence() when the caller didn't supply one.
 * GUARANTEES: the seeded nextDate is one interval past the anchor AND never
 * in the past, so a plan created from old history doesn't open already
 * overdue. Creates NO job — booking is always a separate human tap.
 * Returns the new series id (a string, minted client-side).
 */
export async function createSeries(fields = {}) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  const svcDefault = defaultService();
  let id;
  await patchData((raw) => {
    const arr = Array.isArray(raw.recurringSeries) ? raw.recurringSeries : [];
    id = 'rec-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 5);
    const series = {
      id,
      clientId: null,
      service: svcDefault,
      total: 0,
      frequency: 'monthly',
      dayOfWeek: '',
      time: '09:00',
      cleaner: '',
      startDate: todayISO(),
      lastServiced: todayISO(),
      active: true,
      createdAt: nowIso, createdBy: who,
      ...fields
    };
    // Seed nextDate: first occurrence one interval past the anchor, rolled
    // forward to never sit in the past.
    if (!series.nextDate) series.nextDate = _recFirst(series);
    return { recurringSeries: [...arr, series] };
  });
  return id;
}

/**
 * WRITES: `recurringSeries[]` — matched row merged with `fields` + lastEditedAt.
 * GUARANTEES: does NOT recompute nextDate. Changing `frequency` alone leaves
 * the plan pointed at the date it was already pointed at, and the NEXT booking
 * advances on the new cadence — which is what "change the plan from here on"
 * means. Callers wanting an immediate re-anchor pass nextDate explicitly.
 */
export async function updateSeries(id, fields) {
  const nowIso = new Date().toISOString();
  await patchData((raw) => ({
    recurringSeries: (raw.recurringSeries || []).map(s =>
      s.id === id ? { ...s, ...fields, lastEditedAt: nowIso } : s)
  }));
}

/**
 * WRITES: `recurringSeries[]` minus the matched row.
 * GUARANTEES: jobs already booked from the plan are NOT deleted — the work
 * history and the pay earned on it survive. They keep their
 * `recurringSeriesId`, which then resolves to nothing; every reader treats
 * that as a plain one-off job.
 */
export async function deleteSeries(id) {
  await patchData((raw) => ({
    recurringSeries: (raw.recurringSeries || []).filter(s => s.id !== id)
  }));
}

/**
 * Book the next occurrence: create a real scheduled job on the series'
 * nextDate with its service/price/crew, then advance the plan.
 * WRITES: appends one row to `jobs[]` (tagged `recurringSeriesId`) AND
 * rewrites the series' lastServiced / nextDate / lastBookedAt — both in ONE
 * atomic patch, so a job can never exist without the plan having advanced
 * past it (which is how a client gets double-booked).
 * GUARANTEES: the new nextDate is computed by recurring.js from the date
 * actually booked, and is STRICTLY LATER than it — a series cannot stall.
 * Callers should pass bookTarget() as `overrideDate` for an overdue plan, so
 * the job lands on a real future day instead of weeks behind the cursor.
 * Returns the new job id, or null if the series vanished mid-flight.
 */
export async function bookSeriesOccurrence(id, overrideDate = null) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  const svcDefault = defaultService();
  let newJobId = null;
  await patchData((raw) => {
    const arr = Array.isArray(raw.recurringSeries) ? raw.recurringSeries : [];
    const s = arr.find(x => x.id === id);
    if (!s) return {};
    const client = (raw.clients || []).find(c => c.id === s.clientId);
    const bookDate = overrideDate || s.nextDate || _recSnap(s.startDate, s.dayOfWeek);
    const maxJobId = (raw.jobs || []).reduce((m, j) => Math.max(m, Number(j.id) || 0), 0);
    newJobId = maxJobId + 1;
    const job = {
      id: newJobId,
      clientId: s.clientId,
      clientName: client?.name || '',
      date: bookDate,
      time: s.time || '09:00',
      dur: defaultJobHours(s.service || svcDefault),
      cleaner: s.cleaner || '',
      service: s.service || svcDefault,
      total: Number(s.total) || 0,
      status: 'scheduled', payStatus: 'unpaid', paid: false, payMethod: '', notes: '',
      soldBy: who,
      recurringSeriesId: s.id,
      createdAt: nowIso, createdBy: who,
      lastEditedAt: nowIso, lastEditedBy: who,
      _createdAt: nowIso, _createdBy: 'recurring-series'
    };
    const nextSeries = {
      ...s,
      lastServiced: bookDate,
      nextDate: _recComputeNext({ ...s, lastServiced: bookDate }, bookDate),
      lastBookedAt: nowIso
    };
    return {
      jobs: [...(raw.jobs || []), job],
      recurringSeries: arr.map(x => x.id === s.id ? nextSeries : x)
    };
  });
  return newJobId;
}

/**
 * Skip this cycle WITHOUT creating a job (the client asked to skip).
 * WRITES: `recurringSeries[]` — only `nextDate`, advanced one interval from
 * where the plan currently sits.
 * GUARANTEES: strictly forward, so repeated taps always make progress.
 * NOTE: it advances by ONE interval, not to the future. Skipping a plan that
 * is already months overdue can leave nextDate still in the past — that is
 * deliberate ("skip one cycle" means one cycle), and the plan keeps reading
 * as overdue until it is caught up or booked. Booking, unlike skipping, DOES
 * jump to today via bookTarget().
 */
export async function skipSeriesOccurrence(id) {
  await patchData((raw) => {
    const arr = Array.isArray(raw.recurringSeries) ? raw.recurringSeries : [];
    const s = arr.find(x => x.id === id);
    if (!s) return {};
    const from = s.nextDate || s.startDate;
    return {
      recurringSeries: arr.map(x => x.id === s.id
        ? { ...x, nextDate: _recComputeNext({ ...x, lastServiced: from }, from) }
        : x)
    };
  });
}

// ─── §9f Job money — auto-invoicing, mark done / paid ─────────────────────
// When a job is marked done we want a linked invoice to exist so the
// money side of the flow (paid / unpaid / overdue / reminders) lines
// up with the work side. Single source of truth: when markJobDone()
// fires, we ensure an invoice exists for that job. Same when marking
// paid, we sync the invoice's paid state.
//
// Linking key: invoice.jobId = job.id (preferred). We also seed
// invoice.clientId/date/total from the job so legacy queries that
// match invoices to jobs by (clientId, date) keep working.

function nextInvoiceId(raw) {
  return (raw.invoices || []).reduce((m, i) => Math.max(m, Number(i.id) || 0), 0) + 1;
}

// THE SECOND RUNG IS WHY A CUSTOMER USED TO GET TWO BILLS FOR ONE JOB.
// On an accepted quote, "Convert to invoice" and "Book first clean" are peer
// buttons. The conversion writes an invoice carrying `quoteId` and no jobId;
// the booking wrote a job carrying neither. When the crew marked that job
// done, rung 1 found nothing and rung 3 could not save it either: the
// converted invoice's `date` is the day it was CONVERTED (not the day the
// work is booked) and its `total` is the pre-HST subtotal (not the tax-in
// figure the job was seeded with), so two of the three triangulation keys
// missed. A second invoice was minted — two numbers, two share links, two AR
// rows, one job.
//
// QuoteDrill now cross-stamps the ids in the same pass (job.quoteId ⇄
// quote.convertedJobId ⇄ invoice.jobId), so rung 1 usually hits. Rung 2 is
// the belt to that braces: if the invoice was converted AFTER the job was
// booked, or the cross-stamp patch lost a race, the quote identity still
// resolves the pair exactly instead of guessing from a date and a total.
//
// THE ONE RULE BOTH FALLBACK RUNGS OBEY. The invoice→job link is one-to-one.
// Rung 1 is an exact match on that link. Rungs 2 and 3 are GUESSES from
// weaker keys, and a guess may only ever adopt an invoice that no job has
// claimed yet — otherwise the guess doesn't find a bill, it STEALS one.
// `invoiceIsUnclaimed` is that rule, written once so the two rungs cannot
// drift apart again (they had: rung 2 carried the guard, rung 3 didn't).
// Empty string counts as unclaimed alongside null/undefined because legacy
// rows wrote `jobId: ''` where v2 omits the field; treating '' as "claimed by
// job number-nothing" would mint a needless second bill for the very rows
// rung 3 exists to adopt.
const invoiceIsUnclaimed = (i) => i?.jobId == null || i.jobId === '';

/**
 * The invoice a job bills to, down three rungs: the explicit jobId link, the
 * shared quote (unclaimed only), then clientId + date + total triangulation
 * for pre-link legacy rows. Exported so a drill or a campaign split reads
 * the SAME three rungs the store writes against, instead of hand-rolling
 * rung 1 and missing the bill.
 * @param {object[]} invoices store.invoices
 * @param {object} job a job row
 * @returns {object|undefined}
 */
export function findInvoiceForJob(invoices, job) {
  // Prefer explicit job-link
  let inv = (invoices || []).find(i => i.jobId === job.id);
  if (inv) return inv;
  // The quote both documents descend from — an exact key, not a triangulation.
  // The unclaimed guard is load-bearing: a quote can sell a recurring plan,
  // and if rung 2 handed every job on that quote the SAME already-claimed
  // invoice, the second clean would silently never be billed. An invoice
  // already tied to different work is not this job's invoice; fall through
  // and mint.
  const qid = job?.quoteId;
  if (qid != null && qid !== '') {
    inv = (invoices || []).find(i =>
      i?.quoteId != null && String(i.quoteId) === String(qid) && invoiceIsUnclaimed(i)
    );
    if (inv) return inv;
  }
  // Fall back to clientId + date + total triangulation (legacy data).
  //
  // A SECOND CLEAN WAS NEVER BILLED. This rung used to omit the guard rung 2
  // carries, and its three keys — clientId, date, total — are IDENTICAL for
  // two same-day, same-price cleans on one client. That is not an exotic
  // shape; it is a recurring customer with two properties done in one visit,
  // or a duplex, or a house plus its garage suite. Job A is marked done and
  // mints invoice #118. Job B is marked done, triangulates into #118, and
  // `ensureInvoiceForJob` restamps that invoice's `jobId` onto B: one bill,
  // two cleans, and the second one's money is gone. It reads as paid on every
  // surface — the job says done, AR shows one invoice reconciled — so nothing
  // ever flags it. Only a hand-count of the month catches it.
  //
  // With the guard, an invoice already tied to other work is skipped and the
  // caller mints a second one, which is the correct answer: two cleans are
  // two bills. Rung 3 keeps doing the only job it was ever for — adopting
  // pre-link legacy invoices that carry no jobId at all.
  return (invoices || []).find(i =>
    invoiceIsUnclaimed(i) &&
    i.clientId === job.clientId &&
    i.date === job.date &&
    Number(i.total) === Number(job.total)
  );
}

// Compute HST + grand for an invoice. Legacy schema:
//   total = subtotal (pre-tax), hst = total × 0.13, grand = total + hst
//   When includeHst is false (rare — e.g. tax-exempt clients), grand = total.
// Auto-invoices created from a marked-done job inherit includeHst=true so
// the customer-facing share-link math (subtotal · HST · total) lines up
// with what Sam typed as job.total.
//
// The math itself lives in format.invoiceTotals() — the ONE place the 13%
// rule is written down for every write path (this file's auto-invoice +
// quote denormalizer, and InvoiceDrill's inline editors). Local alias kept
// so the many call sites below read the same as before.
const computeInvoiceTotals = invoiceTotals;

// Build a patch object that ensures an invoice exists for a job and
// optionally sets its paid state. Returns a new invoices array.
//
// Side effects on a payment-method CHANGE (e.g. Cash → e-Transfer):
//   - existing invoice's payMethod is overwritten with the new value
//   - existing invoice's cashCollector is CLEARED when the new method
//     isn't cash (the old collector is no longer relevant)
//   - HST + grand are recomputed if job.total has changed since the
//     invoice was first auto-created (Sam edits the total inline)
function ensureInvoiceForJob(raw, job, { paid = false, payMethod = null, cashCollector = null } = {}) {
  const invoices = raw.invoices || [];
  const existing = findInvoiceForJob(invoices, job);
  // Resolved once per call — this is the description a customer reads on the
  // bill when the job itself never got a service named.
  const svcDefault = defaultService();
  // Multi-day commercial projects spawn phantom day-block jobs with IDs
  // shaped `_comm_<projectId>_<dayIdx>_<crewIdx>`. These are calendar
  // schedule entries, not billable line items — the commercial project
  // already has its own invoice (one bill for the whole project). Never
  // CREATE an auto-invoice for one; that's how Windfall got billed 4× ($836
  // phantoms alongside the real $4,251 invoice #1075). Editing an already-
  // existing phantom invoice is still allowed so a partially-migrated
  // legacy record doesn't break.
  if (!existing && typeof job?.id === 'string' && job.id.startsWith('_comm_')) {
    return invoices;
  }
  const nowIso = new Date().toISOString();
  // Both legacy + v2 mirror payStatus + cashCollector onto the invoice for
  // crew-payout reconciliation (who collected the cash).
  if (existing) {
    // Regenerate totals whenever:
    //   (a) job.total has drifted from invoice.total (Sam corrected the
    //       line price after marking done), OR
    //   (b) the invoice is missing the HST/grand breakdown (older
    //       auto-invoices were created with just `total`, no `hst`/`grand`).
    // Either way the source of truth is job.total + 13% HST.
    const jobTotal = Number(job.total) || 0;
    const totalChanged = jobTotal > 0 && Number(existing.total) !== jobTotal;
    const missingBreakdown = existing.grand == null || existing.hst == null;
    const includeHst = existing.includeHst !== false;
    // AN INVOICE CONVERTED FROM THE ACCEPTED QUOTE IS NOT A DRAFT TO REDO.
    // Its money is the configuration the customer read, ticked and accepted:
    // the selected package, the ticked add-ons, the discount, the deposit
    // ladder, priced through invoiceTotals at the rate the quote was issued
    // at. `job.total` is a seed the booking modal put in a field. When the
    // two documents are joined by their shared quote (rather than by an
    // already-established jobId link), the seed must not restamp the accepted
    // price — that would replace a multi-line accepted bill with a one-line
    // recompute and move real money. Link the ids, leave the ladder alone.
    const joinedByQuote = existing.jobId !== job.id
      && existing.quoteId != null
      && job?.quoteId != null
      && String(existing.quoteId) === String(job.quoteId);
    const needsRecompute = (totalChanged || missingBreakdown) && !joinedByQuote;
    const totals = needsRecompute
      // The document's OWN stamped rate, not the compiled 13%. A recompute
      // that ignores `hstRate` silently reissues a non-13% invoice at 13%
      // while every read surface still prints the stamped rate on its face.
      // documentHstRate is the clamped resolver; for the 13% invoices this
      // business actually has, it returns exactly what this computed before.
      ? computeInvoiceTotals(jobTotal || existing.total, includeHst, documentHstRate(existing))
      : { total: Number(existing.total) || 0, hst: Number(existing.hst) || 0, grand: Number(existing.grand) || Number(existing.total) || 0 };
    // Refresh the auto-line-item if this invoice was auto-created from a job
    // (single-line shape) and the total just changed. Manually-built invoices
    // with multiple line items are left alone — admin is the source of truth
    // for those.
    const existingItems = Array.isArray(existing.items) ? existing.items : [];
    const isAutoSingleLine = existingItems.length <= 1;
    const refreshedItems = (needsRecompute && isAutoSingleLine)
      ? [{
          description: (existingItems[0]?.description) || job.service || svcDefault,
          qty: 1,
          rate: totals.total,
          amount: totals.total
        }]
      : existingItems;
    const patched = {
      ...existing,
      jobId: job.id,
      total: totals.total,
      hst:   totals.hst,
      grand: totals.grand,
      includeHst,
      items: refreshedItems,
      date:  existing.date  || job.date,
      lastEditedBy: viewerName(),
      lastEditedAt: nowIso,
      ...(paid ? {
        paid: true,
        paidAt: existing.paidAt || nowIso,
        payStatus: 'paid',
        payMethod: payMethod || existing.payMethod || null,
        // Switching to a non-cash method must CLEAR the old collector — it
        // no longer applies (and screws up the cash-collected pay math).
        cashCollector: payMethod === 'cash'
          ? (cashCollector || existing.cashCollector || null)
          : null
      } : {})
    };
    return invoices.map(i => i.id === existing.id ? patched : i);
  }
  const includeHst = true; // default for auto-invoices
  const totals = computeInvoiceTotals(job.total, includeHst);
  // Seed a single line-item from the job so the customer-facing share doc
  // shows an itemized bill (description + amount), not a bare grand total.
  // qty/rate/amount are all set to the pre-HST job total so the math still
  // works out: lines sum → subtotal → HST → grand.
  const newInv = {
    id: nextInvoiceId(raw),
    clientId: job.clientId,
    jobId:    job.id,
    // Invoice date is a CALENDAR DAY, so the fallback is the operator's day —
    // not UTC's. `nowIso.slice(0,10)` dated an auto-invoice raised at 8pm as
    // tomorrow, which moved its net-14 due date and could file it in the next
    // HST quarter on Dec 31. Normal path uses the job's own day; this only
    // fires for a dateless job.
    date:     job.date || todayISO(),
    total:    totals.total,
    hst:      totals.hst,
    grand:    totals.grand,
    includeHst,
    items:    [{
      description: job.service || svcDefault,
      qty: 1,
      rate: totals.total,
      amount: totals.total
    }],
    notes:    job.service ? job.service : '',
    paid:     paid,
    ...(paid ? {
      paidAt: nowIso,
      payStatus: 'paid',
      payMethod: payMethod || 'cash',
      cashCollector: payMethod === 'cash' ? (cashCollector || null) : null
    } : {}),
    _auto:    true,
    _createdAt: nowIso,
    _createdBy: 'v2-auto-invoice'
  };
  return [...invoices, newInv];
}

/**
 * MONEY — the single most consequential mutation in the app.
 * WRITES: `jobs[]` (status 'done', completedAt/By, and the FROZEN pay figures
 * cleanerPctApplied + cleanerPayout, plus salesCommissionApplied when there is
 * a commission) AND `invoices[]` (an auto-invoice is created if none exists,
 * or the existing one is brought in line) — in ONE atomic patch. Then re-mints
 * the customer share doc.
 * GUARANTEES:
 *   · pay is SNAPSHOTTED at completion. A later change to a cleaner's
 *     percentage cannot retro-shift what an already-finished job paid.
 *   · a zero commission is never stamped — that would wrongly suppress Ian's
 *     cut if the job gets attributed to him afterwards.
 *   · cash with no explicit collector defaults to the assigned cleaner, so
 *     cash collected in the field never silently drops out of netOwed.
 *   · a phantom `_comm_*` day-block job never spawns an invoice — the
 *     commercial project is billed once, as itself.
 *   · an unknown id is a no-op; a failed share mint is non-fatal and logged.
 */
export async function markJobDone(id, { payMethod = null, cashCollector = null, completionNotes = null, rating = null } = {}) {
  await patchData((raw) => {
    const job = (raw.jobs || []).find(j => j.id === id);
    if (!job) return {};
    // IDEMPOTENT AT THE SOURCE. A second call would re-stamp completedAt and
    // re-snapshot cleanerPctApplied at TODAY's rate, while jobCut keeps
    // handing back the already-frozen cleanerPayout — manufacturing a rate/
    // payout mismatch out of nothing. It is reachable: patchData runs this
    // builder more than once per call, a loading Button was clickable until
    // recently, and several surfaces (JobDrill, DaySheet, the board) can all
    // complete the same job. Callers guard too; this is the backstop that
    // does not depend on them.
    if (isJobDone(job)) return {};
    const nowIso = new Date().toISOString();
    const who = viewerName();
    // Snapshot the cleaner's pct + computed payout AT completion time, so
    // if CLEANER_PCT changes later, historical payouts don't retro-shift.
    // Bookkeeping needs a frozen number, not a live-derived one.
    const pctApplied = pctForCleaner(job.cleaner);
    const payout    = jobCut(job);
    // Same freeze for the salesperson's commission: snapshot it at done-time
    // so a later SALES_PCT change doesn't retro-shift Ian's historical pay.
    // salesCut() reads this field back (like jobCut reads cleanerPayout). Only
    // stamp it when there's actually a commission — a frozen 0 on a no-sales
    // job would wrongly suppress a commission if soldBy gets attributed later.
    const salesComm = salesCut(job);
    // Cash auto-default: if the job is being marked cash-paid AND no explicit
    // cashCollector was provided, fall back to the assigned cleaner. The
    // person doing the job almost always pockets the cash — making them the
    // default protects netOwed math from silent gaps (the Duk $950 problem:
    // legacy + future cash marked done without the picker had cashCollector
    // null, so the cash never offset what Sam owed Duk back).
    const resolvedCollector = (payMethod === 'cash')
      ? (cashCollector || job.cleaner || null)
      : null;
    const updatedJob = {
      ...job,
      status: 'done',
      completedAt: nowIso,
      completedBy: who,
      lastEditedBy: who,
      lastEditedAt: nowIso,
      cleanerPctApplied: pctApplied,
      cleanerPayout: payout,
      ...(salesComm > 0 ? { salesCommissionApplied: salesComm } : {}),
      ...(payMethod ? { payMethod, payStatus: 'paid', paid: true, paidAt: nowIso } : {}),
      ...(resolvedCollector ? { cashCollector: resolvedCollector } : {}),
      ...(completionNotes ? { completionNotes } : {}),
      ...(rating != null ? { rating: Number(rating) } : {})
    };
    const patch = {
      jobs:     replaceById(raw.jobs, id, () => updatedJob),
      invoices: ensureInvoiceForJob(raw, updatedJob, { paid: !!payMethod, payMethod, cashCollector: resolvedCollector })
    };
    return patch;
  });
  // Mint the customer-facing share doc so the link is sendable right away.
  const inv = store.invoices.find(i => i.jobId === id);
  if (inv) {
    try { await mintInvoiceShare(inv.num ?? inv.id); } catch (e) { console.warn('[markJobDone] share mint failed', e); }
  }
}

/**
 * MONEY. Mark a job paid without necessarily completing it.
 * WRITES: `jobs[]` (payStatus/paid/payMethod/paidAt + cashCollector) AND
 * `invoices[]` (the linked invoice brought to paid) in ONE atomic patch.
 * Then re-mints the customer share doc.
 * GUARANTEES: cash with no explicit collector defaults to the assigned
 * cleaner; ANY non-cash method explicitly NULLS cashCollector, so a job
 * re-marked from cash to e-Transfer stops counting toward that cleaner's
 * cash-collected total. An unknown id is a no-op.
 */
export async function markJobPaid(id, payMethod = 'cash', opts = {}) {
  const { cashCollector = null } = opts;
  await patchData((raw) => {
    const job = (raw.jobs || []).find(j => j.id === id);
    if (!job) return {};
    const nowIso = new Date().toISOString();
    const who = viewerName();
    // Auto-default cashCollector to the assigned cleaner when payMethod=cash
    // and no explicit collector was passed. Closes the data gap where cleaner
    // marks paid via quick action and the picker isn't shown — collector
    // ends up null and cash silently leaves the netOwed equation.
    const resolvedCollector = payMethod === 'cash'
      ? (cashCollector || job.cleaner || null)
      : null;
    const collectorFields = payMethod === 'cash'
      ? (resolvedCollector ? { cashCollector: resolvedCollector } : {})
      : { cashCollector: null };
    const updatedJob = {
      ...job,
      payStatus: 'paid',
      paid: true,
      payMethod,
      paidAt: nowIso,
      lastEditedBy: who,
      lastEditedAt: nowIso,
      ...collectorFields
    };
    return {
      jobs:     replaceById(raw.jobs, id, () => updatedJob),
      invoices: ensureInvoiceForJob(raw, updatedJob, { paid: true, payMethod, cashCollector: resolvedCollector })
    };
  });
  // Refresh the customer-facing share doc so /?share=inv_NNNN reflects the
  // new pay method + HST breakdown.
  const inv = store.invoices.find(i => i.jobId === id);
  if (inv) {
    try { await mintInvoiceShare(inv.num ?? inv.id); } catch (e) { console.warn('[markJobPaid] share mint failed', e); }
  }
}

/**
 * MONEY. Reverse markJobPaid.
 * WRITES: `jobs[]` and `invoices[]` — paid/paidAt/payStatus/payMethod and
 * cashCollector all cleared on BOTH, in ONE atomic patch. Then re-mints the
 * customer share doc.
 * GUARANTEES: the mirror is the point — without it the AR list kept saying an
 * invoice was paid after the job was walked back. Clearing cashCollector also
 * removes the amount from that cleaner's cash-collected total, which is what
 * makes netOwed correct again.
 */
export async function unmarkJobPaid(id) {
  await patchData((raw) => {
    const job = (raw.jobs || []).find(j => j.id === id);
    if (!job) return {};
    const nowIso = new Date().toISOString();
    const who = viewerName();
    const updatedJob = {
      ...job,
      payStatus: 'unpaid',
      paid: false,
      payMethod: '',
      paidAt: null,
      cashCollector: null,
      lastEditedBy: who,
      lastEditedAt: nowIso
    };
    const linkedInv = findInvoiceForJob(raw.invoices, job);
    const invoices = linkedInv
      ? replaceById(raw.invoices, linkedInv.id, (i) => ({
          ...i,
          paid: false,
          paidAt: null,
          payStatus: 'unpaid',
          payMethod: null,
          cashCollector: null,
          lastEditedBy: who,
          lastEditedAt: nowIso
        }))
      : raw.invoices;
    return {
      jobs: replaceById(raw.jobs, id, () => updatedJob),
      invoices
    };
  });
  const inv = store.invoices.find(i => i.jobId === id);
  if (inv) {
    try { await mintInvoiceShare(inv.num ?? inv.id); } catch (e) { console.warn('[unmarkJobPaid] share mint failed — customer link may be stale', e); }
  }
}

/**
 * MONEY. Reverse markInvoicePaid — the invoice-side twin of unmarkJobPaid.
 * WRITES: `invoices[]` and (when the invoice has a jobId) `jobs[]` — paid
 * state and cashCollector cleared on both, in ONE atomic patch. Then re-mints
 * the customer share doc so the public page stops saying "paid".
 * GUARANTEES: an unknown id is a no-op; an invoice with no linked job leaves
 * `jobs` untouched rather than rewriting it.
 */
export async function unmarkInvoicePaid(id) {
  await patchData((raw) => {
    const inv = (raw.invoices || []).find(i => i.id === id);
    if (!inv) return {};
    const nowIso = new Date().toISOString();
    const who = viewerName();
    const updatedInv = {
      ...inv,
      paid: false,
      paidAt: null,
      payStatus: 'unpaid',
      payMethod: null,
      cashCollector: null,
      lastEditedBy: who,
      lastEditedAt: nowIso
    };
    let jobs = raw.jobs || [];
    if (inv.jobId != null) {
      jobs = replaceById(jobs, inv.jobId, (j) => ({
        ...j,
        payStatus: 'unpaid',
        paid: false,
        payMethod: '',
        paidAt: null,
        cashCollector: null,
        lastEditedBy: who,
        lastEditedAt: nowIso
      }));
    }
    return {
      invoices: replaceById(raw.invoices, id, () => updatedInv),
      jobs
    };
  });
  const after = store.invoices.find(i => i.id === id);
  if (after) {
    try { await mintInvoiceShare(after.num ?? after.id); } catch (e) { console.warn('[store] invoice share mint failed — customer link may be stale', e); }
  }
}

/**
 * WRITES: `jobs[]` — `cleaner` only, via updateJob (so audit stamps apply).
 * GUARANTEES: does NOT touch pay. A job already marked done keeps the payout
 * frozen at completion time against the ORIGINAL cleaner; reassigning after
 * the fact changes who it displays under, not who was paid. Reassign before
 * marking done, or correct the pay with a cleaner extra.
 */
export async function reassignJob(id, cleaner) {
  await updateJob(id, { cleaner });
}

/**
 * WRITES: `jobs[]` — `date` and/or `time` only, via updateJob.
 * GUARANTEES: a null/omitted field is left alone rather than cleared, so
 * moving a job's time doesn't erase its date. Does NOT re-anchor a recurring
 * series — reconcileSeries() in recurring.js reports that disagreement so the
 * UI can offer a resync.
 */
export async function rescheduleJob(id, { date, time }) {
  const patch = {};
  if (date != null) patch.date = date;
  if (time != null) patch.time = time;
  await updateJob(id, patch);
}

// A `toggleJobConfirmed(id)` write path lived here. No component ever called
// it — every confirm flow goes through updateJob / the one-tap confirm in
// Comms — and App.svelte spreads this whole module onto window.cwc, so an
// unused status-flipping mutation was a live console write path guarding
// nothing. Removed 2026-08-02; `updateJob(id, { status: 'confirmed' })` is the
// explicit form and it does not have to guess the direction.
// (Not removed, and deliberately: markPayoutAsCutoff and
// shareIdForClientBundle are also import-dead but ARE the documented console
// live-write recipes. They need Sam's word before they go.)

// ─── §9g Clients + leads ──────────────────────────────────────────────────

/**
 * WRITES: `clients[]` — matched row merged with `fields` + lastEditedBy/At.
 * GUARANTEES: an unknown id is a no-op; the array never changes length. This
 * is also the write path for the opt-out rails the campaign system reads, so
 * it must stay the ONLY way a client record is edited.
 */
export async function updateClient(id, fields) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  await patchData((raw) => ({
    clients: replaceById(raw.clients, id, (c) => ({
      ...c, ...fields, lastEditedBy: who, lastEditedAt: nowIso
    }))
  }));
}

/**
 * Brain-to-record: persist facts the conversation engine scraped from a text
 * (access instructions, pet warnings) onto the client's PERMANENT profile.
 * WRITES: `clients[]` — appends to the matched row's `access` and `pets`
 * arrays. Never removes anything.
 * GUARANTEES: deduped case-insensitively TWICE — once against the store to
 * decide what is new, and again inside the builder against the freshest
 * server record, so a transaction retry cannot double-add "gate code 1234".
 * Returns how many facts were actually new (0 short-circuits the write).
 */
export async function addClientKnowledge(clientId, { access = [], pets = [] } = {}) {
  const norm = (s) => String(s || '').trim().toLowerCase();
  const c = (store.clients || []).find(x => x.id === clientId);
  const accessKeys = new Set((Array.isArray(c?.access) ? c.access : []).map(norm));
  const petKeys    = new Set((Array.isArray(c?.pets)   ? c.pets   : []).map(norm));
  const newAccess = access.map(a => String(a).trim()).filter(a => a && !accessKeys.has(norm(a)));
  const newPets   = pets.map(p => String(p).trim()).filter(p => p && !petKeys.has(norm(p)));
  const added = newAccess.length + newPets.length;
  if (added === 0) return 0;
  await patchData((raw) => ({
    clients: replaceById(raw.clients, clientId, (cc) => {
      const a = Array.isArray(cc.access) ? cc.access : [];
      const p = Array.isArray(cc.pets) ? cc.pets : [];
      const ak = new Set(a.map(norm)), pk = new Set(p.map(norm));
      return {
        ...cc,
        access: [...a, ...newAccess.filter(x => !ak.has(norm(x)))],
        pets:   [...p, ...newPets.filter(x => !pk.has(norm(x)))],
        lastEditedBy: viewerName(), lastEditedAt: new Date().toISOString()
      };
    })
  }));
  return added;
}

/**
 * Direct client creation — Sam typed in a new client (not a lead conversion).
 * WRITES: appends one row to `clients[]`, or NOTHING when a duplicate is found.
 * GUARANTEES: dedupes on digits-only phone OR lowercased email against
 * non-lead clients first, and returns the EXISTING id instead of minting a
 * second record for the same person. The new id is computed inside the
 * builder from `raw.clients`, so a stale in-memory snapshot can't collide it.
 * Returns the client id either way — callers can always open the drill.
 */
export async function createClient(fields = {}) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  const normPhone = (p) => String(p || '').replace(/\D/g, '');
  const normEmail = (e) => String(e || '').trim().toLowerCase();
  const lp = normPhone(fields.phone);
  const le = normEmail(fields.email);
  if (lp || le) {
    const dup = (store.clients || []).find(c => {
      if (c?.type === 'lead') return false;
      if (lp && normPhone(c.phone) === lp) return true;
      if (le && normEmail(c.email) === le) return true;
      return false;
    });
    if (dup) return dup.id;
  }
  const newClient = {
    name:  '',
    phone: '',
    email: '',
    address: '',
    service: '',
    notes: '',
    type:  'client',
    createdAt: nowIso,
    createdBy: who,
    lastEditedAt: nowIso,
    lastEditedBy: who,
    ...fields
  };
  // Compute the next id INSIDE the patch builder from `raw.clients` — not from
  // in-memory `store.clients` — so two near-simultaneous creates (or a tx
  // retry) can't both bake the same id off a stale snapshot and collide.
  let newId;
  await patchData((raw) => {
    newId = (raw.clients || []).reduce((m, c) => Math.max(m, Number(c.id) || 0), 0) + 1;
    return { clients: [...(raw.clients || []), { ...newClient, id: newId }] };
  });
  return newId;
}

/**
 * Direct lead creation — a new enquiry typed in by hand (the FAB, or the
 * Leads board's "New lead"). Returns the new lead id so the caller can open
 * the drill on it.
 *
 * WRITES: appends one row to `formspreeLeads[]`.
 *
 * THE ALIAS IS THE WHOLE POINT OF THIS FUNCTION EXISTING.
 * `formspreeLeads` is the on-disk array name; `leads` is the v2 name for the
 * same data. Every read must be `raw.formspreeLeads || raw.leads` and every
 * write must go back to `formspreeLeads`. Getting that wrong is not a display
 * bug — it destroys the array (27 real leads were lost that way on
 * 2026-05-15, which is why `v2/scripts/aliasing.test.mjs` exists). Until now
 * this rule was hand-maintained in TWO places (QuickAddFab and routes/Leads),
 * with no `createLead` beside `createClient` / `createQuote` / `createInvoice`
 * to collapse onto. It is written once, here, now.
 *
 * GUARANTEES: the id is allocated INSIDE the patch builder from `raw` — not
 * from the in-memory store — so patchData's transaction re-runs it against
 * fresh server state and a lead the Formspree webhook or another device just
 * appended cannot be collided with.
 *
 * @param {object} fields Optional overrides merged over the blank lead.
 * @returns {Promise<number>} The new lead id.
 */
export async function createLead(fields = {}) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  let newId;
  await patchData((raw) => {
    const arr = raw.formspreeLeads || raw.leads || [];
    newId = arr.reduce((m, l) => Math.max(m, Number(l.id) || 0), 0) + 1;
    return {
      formspreeLeads: [...arr, {
        name: '', phone: '', email: '', address: '', service: '',
        notes: '', status: 'new',
        source: 'direct',
        createdAt: nowIso,
        _createdAt: nowIso, _createdBy: who,
        ...fields,
        id: newId          // last — a caller-supplied id must never win the allocation
      }]
    };
  });
  return newId;
}

// ─── §9h Invoices ─────────────────────────────────────────────────────────

/**
 * MONEY. Manual invoice creation — the "bill without completing a job" path.
 * WRITES: appends one row to `invoices[]` with id === num.
 * GUARANTEES: the number is allocated inside the transaction from
 * max(id, num) across the whole array, so a manual invoice can never reuse a
 * number an auto-invoice already took. Starts unpaid with a zero total and no
 * line items — nothing is billed until the drill is filled in. Returns the id.
 */
export async function createInvoice(fields = {}) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  let newId;
  await patchData((raw) => {
    const maxId = (raw.invoices || []).reduce((m, i) => Math.max(m, Number(i.id) || 0, Number(i.num) || 0), 0);
    newId = maxId + 1;
    const newInv = {
      id: newId,
      num: newId,
      clientId: null,
      jobId: null,
      date: todayISO(),
      service: '',
      items: [],
      total: 0, hst: 0, grand: 0,
      includeHst: true,
      paid: false,
      payStatus: 'unpaid',
      notes: '',
      billToName: '', billToPhone: '', billToEmail: '', billToAddress: '',
      createdAt: nowIso,
      _createdAt: nowIso,
      _createdBy: 'v2-manual',
      ...fields
    };
    return { invoices: [...(raw.invoices || []), newInv] };
  });
  return newId;
}

/**
 * MONEY. WRITES: `invoices[]` — matched row merged with `fields` +
 * lastEditedBy/At. Then re-mints the customer share doc.
 * GUARANTEES: `fields` is applied verbatim — this does NOT recompute HST or
 * grand. Callers editing a total must pass the recomputed breakdown (or route
 * through updateJob, which does the recompute). The share re-mint is what
 * stops a customer's open link showing yesterday's price; a failed mint is
 * non-fatal and logged.
 */
export async function updateInvoice(id, fields) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  await patchData((raw) => ({
    invoices: replaceById(raw.invoices, id, (i) => ({
      ...i, ...fields, lastEditedBy: who, lastEditedAt: nowIso
    }))
  }));
  // Refresh the customer-facing share — inline-editing total/notes/HST
  // shouldn't leave the share link showing stale data.
  const after = store.invoices.find(i => i.id === id);
  if (after) {
    try { await mintInvoiceShare(after.num ?? after.id); } catch (e) { console.warn('[store] invoice share mint failed — customer link may be stale', e); }
  }
}

/**
 * MONEY. Mark an invoice paid, from the AR side.
 * WRITES: `invoices[]` (paid/paidAt/payStatus/payMethod/cashCollector, plus
 * `chase.state = 'closed'` when a chase exists) AND `jobs[]` (the linked job
 * mirrored to paid) — ONE atomic patch. Then re-mints the customer share doc.
 * GUARANTEES: cash with no explicit collector falls back to the LINKED JOB's
 * cleaner, so crew cash lands in netOwed the same way it does from the job
 * side. Any non-cash method explicitly NULLS cashCollector — that is what
 * stops a cash-then-e-Transfer correction double-counting against a cleaner.
 * An empty `chase` object is never minted; only an existing one is closed.
 */
export async function markInvoicePaid(id, payMethod = 'cash', opts = {}) {
  // `paidAt` lets a caller stamp the day the money ACTUALLY moved rather than
  // the moment the row was reconciled. The e-transfer matcher settles an
  // invoice days after the deposit landed; without this the receipt the
  // customer keeps, and the CRA quarter the payment files in, both read the
  // reconciliation date instead. Anything unparseable falls back to now, so a
  // bad caller can never write a null date onto a money row.
  const { cashCollector = null, paidAt = null } = opts;
  const paidStamp = (() => {
    if (!paidAt) return null;
    const d = new Date(paidAt);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  })();
  // Also flow back to the linked job so cleaner pay/owed numbers stay
  // consistent. For cash payments without an explicit collector, fall back
  // to the linked job's assigned cleaner — same auto-default as markJobPaid.
  await patchData((raw) => {
    const inv = (raw.invoices || []).find(i => i.id === id);
    if (!inv) return {};
    const linkedJob = inv.jobId != null
      ? (raw.jobs || []).find(j => j.id === inv.jobId)
      : null;
    // ONE CASE-INSENSITIVE PREDICATE FOR THE WHOLE FUNCTION.
    // 'Cash' with a capital C exists 26 times in this book and 'cash' 46 times.
    // These two branches used to disagree: the collector logic tested
    // `payMethod === 'cash'` exactly while the tax logic below lowercased
    // first. Called with 'Cash', the invoice would have its HST stripped AND
    // its cashCollector nulled in the same write — quietly breaking the crew
    // payout reconciliation that reads that field.
    const isCash = String(payMethod).toLowerCase() === 'cash';
    const resolvedCollector = isCash
      ? (cashCollector || linkedJob?.cleaner || null)
      : null;
    const nowIso = new Date().toISOString();
    // For non-cash payments, explicitly NULL out cashCollector so a job
    // that was previously cash-paid (then re-marked as etransfer) doesn't
    // keep the stale cashCollector field. Without this, Duk's cash-collected
    // total double-counts a payment that's now actually an e-transfer.
    const collectorPatch = isCash
      ? (resolvedCollector ? { cashCollector: resolvedCollector } : {})
      : { cashCollector: null };
    // ═══ CASH IS THE SUBTOTAL. NO HST. ═══════════════════════════════════
    // Marking an invoice paid CASH has to drop the tax line, because a cash
    // job is priced and settled at the pre-tax figure — the customer hands
    // over $200 for a $200 job, not $226.
    //
    // This was not happening, and the books show the cost: 72 cash invoices,
    // 25 with the tax correctly zeroed and 47 still carrying an HST line
    // totalling $2,239.25 that was never charged and never collected. Every
    // one of those inflates revenue and inflates the AR figure it feeds.
    //
    // The pre-tax number is `total`, which is what `job.total` equals on all
    // 145 job-linked invoices in the book — so this also keeps the invoice and
    // its job agreeing, which is what crew commission is calculated from.
    //
    // ORIGINALS ARE KEPT (`hstBeforeCash`, `grandBeforeCash`) rather than
    // overwritten. Re-marking the same invoice as e-transfer has to be able to
    // put the tax back, and a number you cannot restore is a number you cannot
    // correct.
    const preTax = Number(inv.total) || 0;
    const cashPatch = isCash && preTax > 0 && Number(inv.hst || 0) > 0
      ? {
          hst: 0,
          grand: preTax,
          hstBeforeCash: Number(inv.hst) || 0,
          grandBeforeCash: Number(inv.grand) || 0
        }
      : (!isCash && inv.hstBeforeCash != null
          // Back to a taxed method: restore what cash had stripped.
          ? { hst: Number(inv.hstBeforeCash) || 0, grand: Number(inv.grandBeforeCash) || preTax,
              hstBeforeCash: null, grandBeforeCash: null }
          : {});

    const updatedInv = {
      ...inv,
      paid: true,
      paidAt: paidStamp || nowIso,
      payStatus: 'paid',
      payMethod,
      ...cashPatch,
      ...collectorPatch,
      // Paid closes the chase — the ladder is done, drop it off the queue.
      // Only touch it when a chase exists; don't mint empty chase objects.
      ...(inv.chase && typeof inv.chase === 'object'
        ? { chase: { ...inv.chase, state: 'closed', closedAt: nowIso } }
        : {})
    };
    let updatedJobs = raw.jobs || [];
    if (inv.jobId != null) {
      updatedJobs = replaceById(updatedJobs, inv.jobId, (j) => ({
        ...j,
        payStatus: 'paid',
        payMethod,
        paidAt: j.paidAt || paidStamp || nowIso,
        ...collectorPatch
      }));
    }
    return {
      invoices: replaceById(raw.invoices, id, () => updatedInv),
      jobs: updatedJobs
    };
  });
  const after = store.invoices.find(i => i.id === id);
  if (after) {
    try { await mintInvoiceShare(after.num ?? after.id); } catch (e) { console.warn('[store] invoice share mint failed — customer link may be stale', e); }
  }
}

// ─── Backfill: rescue historical cash payments missing cashCollector ───
// Walks every done+cash job where cashCollector is null/empty AND the job
// has a `cleaner` assigned, and sets cashCollector = cleaner. Same for
// linked invoices. Single batch write through patchData so the wipe-guard
// stays consistent.
//
// This is the fix for the "Duk collected $950 cash but it's not in the
// netOwed math" problem — legacy v1 + early v2 jobs were marked paid via
// cash without the picker, so cashCollector was never written. Without
// this rescue, that cash never offsets what Sam owes Duk back.
//
// Returns a summary { jobsFixed, invoicesFixed, totalCash, byCleaner }
// the caller can show to confirm what was attributed.
/**
 * MONEY. WRITES: `jobs[]` and `invoices[]` — sets cashCollector = cleaner on
 * every done+cash+paid job that has a cleaner but no collector, and mirrors it
 * onto the matching invoices. ONE batch write.
 * GUARANTEES: only ADDS an attribution where none existed — an existing
 * collector is never overwritten, so it cannot move money between people. The
 * fixed rows are stamped `_cashCollectorBackfilled` so a second run is a
 * visible no-op.
 * @returns { jobsFixed, invoicesFixed, totalCash, byCleaner } — the tally from
 *          the LAST builder run, i.e. what actually went to the server.
 */
export async function backfillCashCollectors() {
  // The tally is ASSIGNED per builder run, never accumulated across runs.
  // patchData runs the builder at least twice (once to paint, once per
  // transaction attempt), so `summary.jobsFixed += 1` inside it counted every
  // rescued job twice — Sam was shown "38 jobs · $1,900" for 19 jobs · $950,
  // on the one screen whose entire job is to tell him how much crew cash was
  // just attributed. Same trap bulkUpdateJobs documents; same fix.
  let summary = { jobsFixed: 0, invoicesFixed: 0, totalCash: 0, byCleaner: {} };
  await patchData((raw) => {
    const tally = { jobsFixed: 0, invoicesFixed: 0, totalCash: 0, byCleaner: {} };
    const jobs = (raw.jobs || []).map(j => {
      const isCash = String(j.payMethod || '').toLowerCase() === 'cash';
      const isDone = isJobDone(j);
      const isPaid = isJobPaid(j);
      const hasCleaner = !!String(j.cleaner || '').trim();
      const missingCollector = !String(j.cashCollector || '').trim();
      if (isCash && isDone && isPaid && hasCleaner && missingCollector) {
        tally.jobsFixed += 1;
        tally.totalCash += Number(j.total) || 0;
        const c = j.cleaner;
        tally.byCleaner[c] = (tally.byCleaner[c] || 0) + (Number(j.total) || 0);
        return { ...j, cashCollector: j.cleaner, _cashCollectorBackfilled: true };
      }
      return j;
    });
    // Mirror to invoices: any cash-paid invoice missing cashCollector that
    // links to a job we just fixed gets the same value.
    const fixedJobIds = new Map();
    for (const j of jobs) {
      if (j._cashCollectorBackfilled) fixedJobIds.set(j.id, j.cashCollector);
    }
    const invoices = (raw.invoices || []).map(i => {
      const isCash = String(i.payMethod || '').toLowerCase() === 'cash';
      const missingCollector = !String(i.cashCollector || '').trim();
      if (isCash && missingCollector && i.jobId != null && fixedJobIds.has(i.jobId)) {
        tally.invoicesFixed += 1;
        return { ...i, cashCollector: fixedJobIds.get(i.jobId) };
      }
      return i;
    });
    // Round the dollars once, here — the caller renders this figure directly.
    tally.totalCash = Math.round(tally.totalCash * 100) / 100;
    for (const k of Object.keys(tally.byCleaner)) {
      tally.byCleaner[k] = Math.round(tally.byCleaner[k] * 100) / 100;
    }
    summary = tally;
    if (tally.jobsFixed === 0 && tally.invoicesFixed === 0) return {};   // nothing to write
    return { jobs, invoices };
  });
  return summary;
}

// ─── §9i Crew roster + payouts ────────────────────────────────────────────
// ─────────────── Crew roster (phone book) ───────────────
// Crew identity has always been DERIVED — distinct job.cleaner strings —
// so there was nowhere to hang a phone number, which kept DaySheet's
// "Text to crew" dark. crewRoster is that missing layer: one
// { name, phone, ratePct? } record per crew member on the fat doc.
//
//   upsertCrewMember('Duk', { phone: '+17055550123' })
//
// Creates the record if missing, patches it if present (match by lowercased
// trimmed name). Audit-stamped like every sibling mutation; runs through
// patchData so the write is transactional and DEMO mode gets the optimistic
// local update only (firestore.js no-ops the actual write).
/**
 * WRITES: `crewRoster[]` — patches the matching record or appends a new one.
 * Also refreshes the derived `store.cleaners` merge (via patchData).
 * GUARANTEES: matching is by LOWERCASED TRIMMED name, the same loose spelling
 * contract the pay math uses for j.cleaner, so 'duk' / 'Duk' / ' Duk ' are one
 * person and a phone number can't be split across three ghost records. The
 * stored `name` keeps the caller's canonical spelling.
 * @throws if `name` is empty.
 */
export async function upsertCrewMember(name, fields = {}) {
  const key = String(name || '').toLowerCase().trim();
  if (!key) throw new Error('upsertCrewMember: name required');
  const nowIso = new Date().toISOString();
  const who = viewerName();
  await patchData((raw) => {
    const arr = Array.isArray(raw.crewRoster) ? raw.crewRoster : [];
    const idx = arr.findIndex(m => String(m?.name || '').toLowerCase().trim() === key);
    if (idx >= 0) {
      const next = arr.slice();
      next[idx] = { ...next[idx], ...fields, lastEditedAt: nowIso, lastEditedBy: who };
      return { crewRoster: next };
    }
    return {
      crewRoster: [...arr, {
        name: String(name).trim(),
        phone: '',
        ...fields,
        createdAt: nowIso, createdBy: who,
        lastEditedAt: nowIso, lastEditedBy: who
      }]
    };
  });
}

/**
 * WRITES: `formspreeLeads[]` — the matched row merged with `fields` +
 * lastEditedBy/At. (The builder says `leads`; patchData aliases it to the
 * on-disk field name. Writing `leads` directly is what destroyed 27 records
 * in May 2026 — never bypass the alias.)
 * GUARANTEES: an unknown id is a no-op; the array never changes length.
 */
export async function updateLead(id, fields) {
  const nowIso = new Date().toISOString();
  const who = viewerName();
  await patchData((raw) => ({
    leads: replaceById(raw.leads, id, (l) => ({
      ...l, ...fields, lastEditedBy: who, lastEditedAt: nowIso
    }))
  }));
}

/**
 * Admin action: assign a lead to a salesperson for follow-up.
 * WRITES: `assignedTo` + `assignedAt` on the lead. Pass null/'' to unassign,
 * which clears BOTH — an unassigned lead never keeps a stale assignment date.
 * GUARANTEES: assignment drives what a salesperson can see, so this is the
 * only supported way to change it.
 */
export async function assignLeadTo(id, assignee) {
  const nowIso = new Date().toISOString();
  await updateLead(id, {
    assignedTo: assignee || null,
    assignedAt: assignee ? nowIso : null
  });
}

/**
 * WRITES: `status` on the lead, plus `lostReason` — set when moving to 'lost'
 * with a reason, and explicitly CLEARED on any other status.
 * GUARANTEES: a lead revived out of 'lost' never carries the old reason
 * forward, so the pipeline can't show a live lead annotated "went with a
 * cheaper quote".
 */
export async function setLeadStatus(id, status, lostReason = null) {
  const fields = { status };
  if (status === 'lost' && lostReason) fields.lostReason = lostReason;
  if (status !== 'lost') fields.lostReason = null;
  await updateLead(id, fields);
}

// ─── §9j Chase ladder ─────────────────────────────────────────────────────
// ─────────────── Chase ladder stamps ───────────────
// The chase queue (AR follow-ups, quote nudges, lead/client re-touches)
// hangs its state off a single `chase` object on the record:
//   { touches: [{ ts, by, rung }], lastChasedAt, snoozeUntil (ISO date),
//     state: 'open'|'dead'|'closed', deadReason }
// stampChase MERGES fields onto the existing chase (never replaces it) and
// APPENDS `touches` — the ladder history is an audit trail, it only grows.
// Each kind routes through the same array-replace pattern its sibling
// updaters use: quotes via patchQuotes (cwc/quotes doc), everything else
// via patchData (leads get aliased to formspreeLeads inside patchData).
// markInvoicePaid closes an invoice's chase automatically (state='closed').
/**
 * WRITES: the `chase` object on ONE record — `quotes[]` in cwc/quotes when
 * kind is 'quote', otherwise `invoices[]` / `formspreeLeads[]` / `clients[]`
 * in cwc/data. Plus lastEditedBy/At.
 * GUARANTEES: `fields` MERGES onto the existing chase (never replaces it), and
 * `touches` APPENDS — the ladder history is an audit trail and only grows, so
 * a snooze can't erase the record of three prior nudges.
 * @param kind 'invoice' | 'lead' | 'client' | 'quote'
 * @throws on an unknown kind, rather than silently writing nothing.
 */
export async function stampChase(kind, id, fields = {}) {
  const nowIso = new Date().toISOString();
  const who    = viewerName();
  const mergeChase = (rec) => {
    const existing = (rec.chase && typeof rec.chase === 'object') ? rec.chase : {};
    const chase = { ...existing, ...fields };
    if (Array.isArray(fields.touches)) {
      chase.touches = [
        ...(Array.isArray(existing.touches) ? existing.touches : []),
        ...fields.touches
      ];
    }
    return { ...rec, chase, lastEditedBy: who, lastEditedAt: nowIso };
  };
  if (kind === 'quote') {
    // Quotes live in cwc/quotes — coalesced id-or-num match like deleteQuote,
    // since legacy rows can carry `num` without `id`.
    await patchQuotes((raw) => ({
      quotes: (raw.quotes || []).map(q => (q.id ?? q.num) === id ? mergeChase(q) : q)
    }));
    return;
  }
  const keyByKind = { invoice: 'invoices', lead: 'leads', client: 'clients' };
  const key = keyByKind[kind];
  if (!key) throw new Error('stampChase: unknown kind "' + kind + '"');
  await patchData((raw) => ({
    [key]: replaceById(raw[key], id, mergeChase)
  }));
}

// ─────────────── Payout audit trail ───────────────
// Settle up with a cleaner. Writes an entry to `payoutRecords` (the same
// collection the legacy app reads) so the netOwed math drops by `amount`
// the instant this returns.
//
//   crewMember  = cleaner display name (matches j.cashCollector / j.cleaner spelling)
//   amount      = positive number, dollars
//   method      = 'e-Transfer' | 'Cash' | 'Cheque' | 'Other' (free text accepted)
//   note        = optional free-text memo
//   date        = ISO 'YYYY-MM-DD' (defaults to today)
/**
 * MONEY. Settle up with a cleaner.
 * WRITES: appends one row to `payoutRecords[]` — the same collection the
 * legacy admin tool reads, with `crewMember` AND `cleaner` and `note` AND
 * `notes` both written so either app renders it.
 * GUARANTEES: netOwed for that person drops by `amount` the instant this
 * returns (the pay math reads payoutRecords directly). The amount is rounded
 * to cents on the way in. Rejects a zero, negative or non-finite amount.
 * @throws if crewMember is missing or amount isn't a positive number.
 */
export async function createPayoutRecord({ crewMember, amount, method = 'e-Transfer', note = '', date = null } = {}) {
  const amt = Number(amount);
  if (!crewMember || !Number.isFinite(amt) || amt <= 0) {
    throw new Error('createPayoutRecord: crewMember + positive amount required');
  }
  const nowIso  = new Date().toISOString();
  const who     = viewerName();
  // THE OPERATOR'S CALENDAR DAY, not UTC's. `nowIso.slice(0,10)` stamped every
  // payout Sam recorded after 8pm EDT as TOMORROW — and markPayoutAsCutoff
  // below drops every earning dated BEFORE the payout date out of that
  // person's pay math. An evening settlement therefore swallowed that whole
  // day of jobs as already-paid and the crew member was silently short a day.
  // Same todayISO() the job/invoice/quote writers use.
  const day     = date || todayISO();
  const newRec  = {
    id:           (Date.now() * 100) + Math.floor(Math.random() * 100),  // stable-enough numeric id
    crewMember,
    cleaner:      crewMember,   // legacy admin tool reads this; write both for compat
    amount:       Math.round(amt * 100) / 100,
    method:       String(method || 'e-Transfer'),
    note:         String(note || ''),
    notes:        String(note || ''),
    date:         day,
    createdAt:    nowIso,
    createdBy:    who
  };
  await patchData((raw) => ({
    payoutRecords: [...(raw.payoutRecords || []), newRec]
  }));
  return newRec;
}

// Mark a specific payout as the cutoff marker for its crew member. After
// this, all earnings/cuts/payouts dated BEFORE this payout's date drop out
// of that person's pay math — they're considered settled. The payout
// itself stops being counted as a dollar offset (it's the marker, not a
// payment). Pass `isCutoff: false` to revert.
//
// Sam uses this when the auto-keyword detection misses his settlement
// payout — one click and the cutoff is locked in explicitly.
/**
 * MONEY. Mark a payout as the settlement CUTOFF for its crew member: every
 * earning, cut and payout dated before it drops out of that person's pay math.
 * WRITES: `payoutRecords[]` — `isCutoff` on the target, and `isCutoff: false`
 * on every OTHER payout belonging to the same person.
 * GUARANTEES: at most one cutoff per crew member, enforced in the same atomic
 * write — two cutoffs would silently erase a stretch of someone's pay.
 * Matching for the clear-others pass is by lowercased trimmed name, the same
 * loose spelling contract used everywhere else.
 * @throws if the payout id isn't found (checked against fresh server state).
 */
export async function markPayoutAsCutoff(payoutId, isCutoff = true) {
  await patchData((raw) => {
    const recs = Array.isArray(raw.payoutRecords) ? raw.payoutRecords : [];
    let found = false;
    const next = recs.map(p => {
      if (p?.id !== payoutId) return p;
      found = true;
      // If marking as cutoff, also clear any OTHER cutoff flags on the
      // same person's payouts — only one cutoff allowed per crew member.
      return { ...p, isCutoff: !!isCutoff };
    });
    if (!found) throw new Error('markPayoutAsCutoff: payout id ' + payoutId + ' not found');
    if (isCutoff) {
      // Clear stale isCutoff flags on the same person's other payouts.
      const target = next.find(p => p?.id === payoutId);
      const who = String(target?.crewMember || target?.cleaner || '').toLowerCase().trim();
      for (let i = 0; i < next.length; i++) {
        const p = next[i];
        if (!p || p.id === payoutId) continue;
        const pWho = String(p.crewMember || p.cleaner || '').toLowerCase().trim();
        if (pWho === who && p.isCutoff) {
          next[i] = { ...p, isCutoff: false };
        }
      }
    }
    return { payoutRecords: next };
  });
}

/**
 * MONEY. Remove a cleaner extra logged in error or double-counted.
 * WRITES: `cleanerExtras[]` minus the matched row.
 * GUARANTEES: the id must match EXACTLY — a miss throws rather than writing a
 * possibly-truncated array, which is what keeps a bad id from quietly
 * rewriting the adjustment ledger. netOwed moves by that amount immediately.
 * @throws if the id isn't found.
 */
export async function deleteCleanerExtra(extraId) {
  if (!extraId) throw new Error('deleteCleanerExtra: id required');
  await patchData((raw) => {
    const arr = Array.isArray(raw.cleanerExtras) ? raw.cleanerExtras : [];
    const next = arr.filter(e => e?.id !== extraId);
    if (next.length === arr.length) {
      throw new Error('deleteCleanerExtra: id ' + extraId + ' not found');
    }
    return { cleanerExtras: next };
  });
}

/**
 * MONEY. Undo for deleteCleanerExtra: the EXACT snapshot row goes back.
 * createCleanerExtra mints a NEW id and fresh stamps, so an Undo built on it
 * would leave a different row in the ledger than the one removed — this
 * re-inserts the snapshot verbatim instead. WRITES: appends the row to
 * `cleanerExtras[]`. GUARANTEES: a row whose id is already present is left
 * alone (a double Undo cannot double-count the adjustment); a snapshot
 * without an id throws so the toast's Undo stays open on failure.
 * @param snapshot the row as it was before deleteCleanerExtra.
 */
export async function restoreCleanerExtra(snapshot) {
  if (!snapshot) throw new Error('Nothing to restore');
  if (snapshot.id == null) throw new Error('That adjustment has no id — it cannot be restored');
  await patchData((raw) => {
    const rows = Array.isArray(raw.cleanerExtras) ? raw.cleanerExtras : [];
    if (rows.some(e => e?.id === snapshot.id)) return {};   // already back
    return { cleanerExtras: [...rows, snapshot] };
  });
}

/**
 * MONEY. Add a manual ± adjustment against a cleaner (gas, tool, bonus,
 * advance). POSITIVE means the owner owes the cleaner more; NEGATIVE means
 * the cleaner owes the owner.
 * WRITES: appends one row to `cleanerExtras[]`, with `cleanerName` AND
 * `cleaner` and `note` AND `label` both written for legacy-tool compat.
 * GUARANTEES: rounded to cents; a zero amount is rejected outright (it would
 * be an invisible row in a ledger people reconcile by eye).
 * @throws if cleanerName is missing or amount is zero / non-finite.
 */
export async function createCleanerExtra({ cleanerName, amount, type = 'extra', note = '', date = null } = {}) {
  const amt = Number(amount);
  if (!cleanerName || !Number.isFinite(amt) || amt === 0) {
    throw new Error('createCleanerExtra: cleanerName + non-zero amount required');
  }
  const nowIso = new Date().toISOString();
  const who    = viewerName();
  // Operator calendar day — the SAME rule createPayoutRecord uses. These two
  // ledgers are read together by the pay math, so if one stamped UTC and the
  // other local they would disagree about which side of a settlement cutoff a
  // bonus fell on. A 9pm bonus also has to land inside Crew.svelte's 30-day
  // window, which counts local days.
  const day    = date || todayISO();
  const newRec = {
    id:           (Date.now() * 100) + Math.floor(Math.random() * 100),
    cleanerName,
    cleaner:      cleanerName,  // legacy admin tool reads `cleaner`; write both for compat
    amount:       Math.round(amt * 100) / 100,
    type:         String(type || 'extra'),
    note:         String(note || ''),
    label:        String(note || ''),
    date:         day,
    createdAt:    nowIso,
    createdBy:    who
  };
  await patchData((raw) => ({
    cleanerExtras: [...(raw.cleanerExtras || []), newRec]
  }));
  return newRec;
}

// ─────────────── Time-on-site stamps ───────────────
// Cleaner taps "I'm here" → arrivedAt; "Start" → startedAt; "Done" → completedAt
// (markJobDone above). All three are IDEMPOTENT: the first tap wins. Re-taps
// are common — a cleaner with cold hands taps twice, or taps again because the
// screen didn't visibly change on bad signal — and a stamp that moved would
// quietly shrink the recorded time on site, which is the number Sam reads when
// judging whether a job is priced right.

/**
 * WRITES: `jobs[]` — arrivedAt/arrivedBy + audit stamps, on the matched row.
 * GUARANTEES: idempotent — a job that already has arrivedAt is returned
 * untouched, so re-tapping can't move the clock forward.
 */
export async function arriveAtJob(id) {
  const nowIso = new Date().toISOString();
  const who    = viewerName();
  await patchData((raw) => ({
    jobs: replaceById(raw.jobs, id, (j) => j.arrivedAt ? j : ({
      ...j, arrivedAt: nowIso, arrivedBy: who, lastEditedAt: nowIso, lastEditedBy: who
    }))
  }));
}
/**
 * WRITES: `jobs[]` — startedAt/startedBy, AND backfills arrivedAt/arrivedBy
 * when the cleaner skipped "I'm here".
 * GUARANTEES: idempotent on startedAt; the arrival backfill never overwrites a
 * real arrival stamp, so time-on-site stays truthful either way.
 */
export async function startJob(id) {
  const nowIso = new Date().toISOString();
  const who    = viewerName();
  await patchData((raw) => ({
    jobs: replaceById(raw.jobs, id, (j) => j.startedAt ? j : ({
      ...j,
      // If they hit Start without Arrive, treat now as arrival too.
      arrivedAt: j.arrivedAt || nowIso,
      arrivedBy: j.arrivedBy || who,
      startedAt: nowIso, startedBy: who,
      lastEditedAt: nowIso, lastEditedBy: who
    }))
  }));
}

/**
 * Cleaner taps "On my way".
 * WRITES: `jobs[]` — omwAt / omwBy / omwEta (the label shown to the customer,
 * e.g. "about 20 min").
 * GUARANTEES: idempotent like arriveAtJob — the first tap wins, so a re-tap
 * can't rewrite an ETA the customer has already been told.
 */
export async function omwJob(id, etaLabel = '') {
  const nowIso = new Date().toISOString();
  const who    = viewerName();
  await patchData((raw) => ({
    jobs: replaceById(raw.jobs, id, (j) => j.omwAt ? j : ({
      ...j,
      omwAt: nowIso,
      omwBy: who,
      omwEta: String(etaLabel || ''),
      lastEditedAt: nowIso, lastEditedBy: who
    }))
  }));
}

/**
 * Quick-schedule from a client — the lead → job conversion flow.
 * WRITES: appends one row to `jobs[]`, pre-filled from the client record
 * (name, service) where the caller didn't override.
 * GUARANTEES: the id is allocated INSIDE the transaction, so two devices
 * booking at once can't collide. Returns the new job id.
 * `quoteId` is optional and stamps the sale this job came from IN THE SAME
 * TRANSACTION as the job row — the strongest form of the quote ⇄ job ⇄ invoice
 * link findInvoiceForJob reads. QuoteDrill closes that ring in a follow-up
 * patch today because the booking form between them does not forward the
 * field; a caller that owns its own form should pass it here instead, so a
 * failed second write can never leave a job unlinked.
 * `campaignId` is the same idea for the other kind of sale: the blast that
 * produced this booking, stamped at book time. Until it existed, CampaignDrill
 * credited a campaign with ANY job created after its `sentAt` — so two blasts
 * three days apart both claimed the same job, and a walk-in booking was
 * credited to whichever text went out last. Pass it when the operator books
 * from a campaign reply; leave it out everywhere else.
 * @throws if clientId or date is missing — a job with no date is invisible
 *         on every surface in the app.
 */
export async function quickScheduleJob({ clientId, date, time = '09:00', dur = 2, cleaner = '', total = 0, service = '', soldBy = null, notes = '', quoteId = null, campaignId = null }) {
  if (!clientId || !date) throw new Error('quickScheduleJob: clientId + date required');
  const nowIso = new Date().toISOString();
  const who    = viewerName();
  const c      = (store.clients || []).find(x => x.id === Number(clientId)) || null;
  // The id is allocated inside the transaction body so two concurrent
  // quick-schedules from different tabs/users can't collide on maxId+1.
  // The optimistic path uses the in-memory `store.jobs` for an instant
  // local id; the txn reruns against fresh server state for the real one.
  let newJobId = null;
  await patchData((raw) => {
    const maxId = (raw.jobs || []).reduce((m, j) => Math.max(m, Number(j.id) || 0), 0);
    newJobId = maxId + 1;
    const newJob = {
      id:           newJobId,
      clientId:     Number(clientId),
      clientName:   c?.name || '',
      date:         String(date),
      time:         String(time || ''),
      dur:          Number(dur) || 2,
      cleaner:      String(cleaner || ''),
      service:      String(service || c?.service || ''),
      total:        Number(total) || 0,
      status:       'scheduled',
      payStatus:    'unpaid',
      paid:         false,
      payMethod:    '',
      soldBy:       soldBy || null,
      notes:        String(notes || ''),
      // The quote this job was sold on, when the caller knows it (QuoteDrill's
      // "Book first clean"). It is the key findInvoiceForJob's second rung
      // uses to pair this job with the invoice the same quote was converted
      // into, instead of minting a second one. OMITTED, not written as null,
      // when there is no quote — every job booked from a client, a plan or
      // the calendar keeps exactly the shape it has today.
      ...(quoteId != null && quoteId !== '' ? { quoteId } : {}),
      // THE ATTRIBUTION STAMP — the same discipline, one line down. Recorded,
      // not inferred: this job was booked off THIS campaign, and no other
      // campaign may claim it no matter what its clock says.
      //
      // OMITTED, not written as null. A job booked from the calendar, a
      // client card or a recurring plan is byte-identical to what it is
      // today — this cannot grow the fat doc for anybody who does not blast.
      // It is a short string ('cmp-<base36>-<4>'), so a stamped row costs
      // about 33 bytes and only the rows a blast actually produced pay it.
      ...(campaignId != null && campaignId !== '' ? { campaignId: String(campaignId) } : {}),
      createdAt:    nowIso,
      createdBy:    who,
      lastEditedAt: nowIso,
      lastEditedBy: who,
      _createdAt:   nowIso,
      _createdBy:   'v2-quickschedule'
    };
    return { jobs: [...(raw.jobs || []), newJob] };
  });
  return newJobId;
}

/**
 * Convert a web lead into a client record.
 * WRITES: appends one row to `clients[]` AND stamps the lead
 * (status 'booked', `_convertedTo`) — in ONE atomic patch, so a client can
 * never exist without the lead pointing at it. When an existing client is
 * reused instead, only the lead is stamped.
 * GUARANTEES: TWO layers of idempotency, both of which were real production
 * bugs — an already-converted lead reopens its existing client rather than
 * minting a second one, and a lead whose phone or email matches a non-lead
 * client is merged into that client (every re-submission of the website form
 * by a known customer used to mint a duplicate). The new id is computed
 * inside the builder so a stale snapshot can't collide it.
 * @returns the client id, existing or new — callers can always open the drill.
 * @throws if the lead isn't in the store.
 */
export async function convertLeadToClient(leadId) {
  const lead = store.leads.find(l => l.id === leadId);
  if (!lead) throw new Error('Lead not found');
  // Idempotency: if the lead was already converted, reopen the existing
  // client rather than creating a duplicate. Avoids client-list pollution
  // from accidental double-tap on "Convert to client".
  if (lead._convertedTo) {
    const existing = (store.clients || []).find(c => c.id === lead._convertedTo);
    if (existing) return existing.id;
  }
  // Deduplication: if a non-lead client already exists with the same phone
  // or email (digits-only / lowercase compare), DO NOT create a new client.
  // Reuse the existing one and just mark this lead as converted. This was
  // the root cause of "Clare in leads but already a client" — every web
  // form re-submission from a known customer was minting a new dup client.
  const normPhone = (p) => String(p || '').replace(/\D/g, '');
  const normEmail = (e) => String(e || '').trim().toLowerCase();
  const lp = normPhone(lead.phone);
  const le = normEmail(lead.email);
  if (lp || le) {
    const dup = (store.clients || []).find(c => {
      if (c?.type === 'lead') return false;
      if (lp && normPhone(c.phone) === lp) return true;
      if (le && normEmail(c.email) === le) return true;
      return false;
    });
    if (dup) {
      // Stamp the lead as converted to this existing client without minting
      // a new one. Caller still gets back the client id, so the UI flow
      // ("opened client drill after convert") still works.
      const nowIso = new Date().toISOString();
      const who = viewerName();
      await patchData((raw) => ({
        leads: replaceById(raw.leads, leadId, (l) => ({
          ...l, status: 'booked', _convertedTo: dup.id,
          _mergedIntoExistingClient: true,
          lastEditedBy: who, lastEditedAt: nowIso
        }))
      }));
      return dup.id;
    }
  }
  const nowIso = new Date().toISOString();
  const who = viewerName();
  const newClientBase = {
    name: lead.name || 'Unnamed',
    phone: lead.phone || '',
    email: lead.email || '',
    address: lead.address || '',
    service: lead.service || '',
    notes: lead.notes || '',
    tags: Array.isArray(lead.tags) ? lead.tags : [],
    type: 'client',
    webLead: !!lead.webLead,
    sourceForm: lead.sourceForm || null,
    createdAt: nowIso,
    createdBy: who,
    lastEditedAt: nowIso,
    lastEditedBy: who,
    _convertedFromLead: leadId,
    _convertedAt: nowIso,
    _convertedBy: who
  };
  // Mint the id INSIDE the builder from `raw.clients` so a stale in-memory
  // snapshot can't collide it. Both the new client AND the lead's _convertedTo
  // pointer use the same freshly-computed id.
  let newId;
  await patchData((raw) => {
    newId = (raw.clients || []).reduce((m, c) => Math.max(m, Number(c.id) || 0), 0) + 1;
    return {
      clients: [...(raw.clients || []), { ...newClientBase, id: newId }],
      leads:   replaceById(raw.leads, leadId, (l) => ({
        ...l, status: 'booked', _convertedTo: newId,
        lastEditedBy: who, lastEditedAt: nowIso
      }))
    };
  });
  return newId;
}
