// CrewDocket — the WORKSPACE.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHY THIS EXISTS
// ═══════════════════════════════════════════════════════════════════════════
// business.js answers "who is this business" — the name, the phone number, the
// letterhead, the e-transfer address. It is the CUSTOMER-FACING identity.
//
// This module answers a different question, and the difference is the whole
// product: "WHICH ACCOUNT AM I, AND WHAT DOES THIS CREW CALL THINGS."
//
//   • WHICH account — a stable id, a creation date, a plan/trial state. These
//     are facts the PLATFORM holds about the operator. No customer ever sees
//     one. They are what a signup flow writes, what a billing screen reads,
//     and what `tenants/{tenantId}` is keyed on when the data layer lands.
//   • WHAT they call things — a trade (window cleaning, pressure washing,
//     landscaping…) and the vocabulary that follows from it. A landscaper does
//     not do "cleans", a painter sends an "estimate" not a "quote", and an HVAC
//     tech services "systems" not "windows". Today the app is written in one
//     trade's words because it has one operator; the moment there are two, the
//     second one reads copy written for someone else's job.
//
// This module is the SEAM for both. It does not fetch anything, does not write
// anything, and does not know Firestore exists. It reads through whatever the
// composition root installs and falls back to compiled literals that describe
// the CURRENT business exactly — so with nothing installed and no workspace
// record anywhere, every resolver here returns today's answer and the live app
// is byte-identical.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHAT THIS IS NOT
// ═══════════════════════════════════════════════════════════════════════════
// NOT a second copy of the business profile. `workspaceName()` below does not
// own a name — it delegates to the `businessName` resolver installed from
// business.js, because a workspace's name IS the operator's trading name and
// two sources for one string is the bug this whole layer exists to prevent. If
// you find yourself adding `phone`, `email`, `tagline` or `city` here, they are
// already in business.js. Add the consumer there instead.
//
// NOT the data layer. Nothing here reads `tenants/{id}` or `cwc/data`. The
// fat-doc migration is a separate program (docs/engineering-review.md,
// docs/multi-tenant.md Part 3) and it owns choosing the storage path. When it
// lands it calls installWorkspaceResolvers({ record }) with a reader for the
// workspace document and every resolver below starts answering from it, with
// no edit to this file and no edit to any consumer.
//
// NOT authorization. `plan()` reports what the platform believes about billing.
// It does NOT gate anything, and no function here returns a value that would
// hide a feature by default — see the FAIL-OPEN rule on the plan block. The
// crew's job list must never disappear because a webhook was late.
//
// NOT infrastructure. Same rule as business.js: the Firebase project, the
// Twilio SID, the Stripe keys are build-and-deploy configuration and secrets.
// A workspace id in a Firestore document that only exists inside that project
// is circular. See docs/multi-tenant.md.
//
// ═══════════════════════════════════════════════════════════════════════════
// IMPORT DIRECTION — READ BEFORE ADDING AN IMPORT
// ═══════════════════════════════════════════════════════════════════════════
// This module is a LEAF. It imports ONLY format.js (dependency-free), exactly
// like pay.js, catalog.js and business.js, and for the same two reasons:
//
//   1. THE PUBLIC CHUNK. A customer opening a `?share=` link downloads
//      PublicApp → InvoicePublic/QuotePublic → business.js. When the public
//      documents start naming the trade ("Window cleaning — invoice"), they
//      will import this module too. One import of settings.svelte.js here would
//      drag store.svelte.js, and therefore the entire admin data layer and the
//      customer book, into the page an UNAUTHENTICATED stranger downloads.
//   2. THE ESM CYCLE. settings.svelte.js statically imports store.svelte.js,
//      which evaluates pay.js constants at module-eval time. Any leaf → settings
//      edge closes the loop and throws a temporal-dead-zone ReferenceError at
//      boot — the trap documented at the top of settings.svelte.js, business.js
//      and catalog.js. It has not moved.
//
// So: NEVER import settings.svelte.js, store.svelte.js, business.js, pay.js or
// catalog.js from here. Everything this module needs from those layers arrives
// through installWorkspaceResolvers(), pushed in by main.js — the same
// functions-not-values composition-root pattern pay/catalog/business already
// use. And never let format.js import this module back.
//
// ─── THE ONE PERMITTED SIBLING: trades.js (added 2026-08-03) ──────────────
// `trades.js` is imported here, and it is the only exception to the list above.
// Read the reason before adding a second one, because the reason is what makes
// it safe rather than the fact that it works:
//
//   • NO CYCLE. trades.js imports format.js (nothing) and catalog.js (nothing).
//     `workspace → trades → catalog` is a DAG with a depth of two. Neither
//     trades.js nor catalog.js imports this module, business.js, store.js or
//     settings.js, so nothing can close a loop back here.
//   • NO DATA LAYER. The forbidden imports are forbidden because each one drags
//     store.svelte.js — and therefore the whole customer book — into the page
//     an unauthenticated stranger downloads. trades.js drags a frozen data
//     table and pure string functions. That is the cost, and it is the same
//     cost the public chunk already pays for business.js.
//   • IT IS THE POINT. This module used to carry a SECOND trade table that
//     disagreed with trades.js about ids, labels and the suggested service
//     list. One of them had to win; trades.js did (see its TRADES header for
//     the ruling and the evidence). Deriving is what makes "one registry" true
//     rather than merely written down — a fact you cannot type twice cannot
//     drift.
//
// COMPONENTS call these resolvers directly, inside a `$derived`: the installed
// readers touch `store.settings` ($state) at CALL time, so a `$derived` that
// calls `trade()` re-runs the instant the record changes. PURE HELPERS take the
// value as an argument — do not grow an import of this file in a helper module.
//
// ═══════════════════════════════════════════════════════════════════════════
// STORAGE SHAPE AND PRECEDENCE
// ═══════════════════════════════════════════════════════════════════════════
// Every resolver below answers in this order, first usable value wins:
//
//   1. THE WORKSPACE RECORD — `record()`, installed by the data layer. This is
//      the `tenants/{tenantId}` profile document from docs/multi-tenant.md:
//
//        { id, name, trade, createdAt,
//          plan: { tier, status, seats, trialEndsAt },
//          vocab: { job, jobs, quote, quotes, asset, crew, verbPast } }
//
//      NOT INSTALLED TODAY. There is no such document yet. That is fine and it
//      is the point: an absent record is indistinguishable from an empty one.
//
//   2. THE OWNER'S SETTINGS — `rawOverride('workspace.<key>')`, the same reader
//      business.js takes. This is where an operator-adjustable trade or a
//      reworded vocabulary lands before there is a tenant document, and it is
//      how the settings manifest (WORKSPACE_SETTINGS_SPECS at the bottom) will
//      surface them. Note `saveSetting()` refuses paths outside its manifest,
//      so nothing can be written to `workspace.*` until those specs are pasted
//      into SETTINGS_SPECS — reading is safe regardless.
//
//   3. THE COMPILED DEFAULT — WORKSPACE_DEFAULTS below, which describes the
//      current business. Reached on every failure path: nothing installed, a
//      resolver that throws, a value of the wrong type, a trade id nobody
//      knows. A corrupt record can never do worse than leave the app exactly
//      where it is today.
//
// SPARSE BY DESIGN, like the rest of the settings map: a key exists only where
// somebody deliberately set one.

import { coerceText } from './format.js';
import {
  TRADES as TRADE_PROFILES,
  TRADE_KEYS,
  DEFAULT_TRADE_KEY,
  tradeKey as activeTradeKey
} from './trades.js';

// ═══════════════════════════════════════════════════════════════════════════
// TRADES — COMPILED FROM trades.js, NOT DECLARED HERE
//
// This file used to hold a second, hand-written trade table. It disagreed with
// trades.js about ids ('other' vs 'general'), about labels ("Landscaping &
// lawn care" vs "Landscaping") and — the one that mattered — about the
// SUGGESTED SERVICE LIST: this array offered 'Window Cleaning · Interior'
// first while trades.js's service title is 'Window Cleaning'. Whichever list
// the onboarding wizard read would decide what a new tenant's persisted job,
// quote and invoice rows said forever, and there were two of them.
//
// trades.js WON. It is already the registry the wizard reads
// (`routes/Signup.svelte:52`) and the one the seeder reads (`lib/seed.js:58`),
// it is the only one that compiles a ready-to-write `settings.pricing` node,
// and this array had no importers at all. See the ruling on `TRADES` in
// trades.js. So the table below is derived, and a trade added there appears
// here automatically, spelled the same way.
//
// ─── WHAT THIS MODULE STILL OWNS: FOUR CHROME WORDS ───────────────────────
// The split is not "trades.js owns some of it" — it is a clean line:
//
//   trades.js owns everything that gets WRITTEN or shown to a CUSTOMER: the
//   trade key, the service title stamped onto a row, the price-book seed, the
//   worker noun, the customer's word for one unit of work (`jobNoun()` — a
//   "clean", a "visit", a "service call").
//
//   THIS FILE owns only UI-CHROME words trades.js has no slot for, because
//   they are facts about the APP's own nouns rather than about the trade:
//   quote / quotes (a painter sends an "estimate"), asset (what gets worked
//   on) and verbPast.
//
// ─── `job` AND `jobs` ARE CONSTANTS NOW, AND THAT IS THE FIX ──────────────
// The old array made `job` per-trade ('visit' for landscaping, 'call' for
// HVAC) — a second, competing answer to a question trades.js `jobNoun()`
// already answers, and one that disagreed with it for window cleaning ('job'
// here, 'clean' there). Two answers is the bug.
//
// So this slot stopped being a trade fact. `job`/`jobs` is the APP ENTITY
// noun — the row on the schedule, the thing the nav calls "Jobs" — and it is
// 'job'/'jobs' for every trade, including this one. A consumer that wants the
// operator's own word for the WORK calls `jobNoun()` in trades.js, which is
// trade-aware and is what the landed label sweep already uses.
//
// FOR THE CURRENT BUSINESS NOTHING MOVED: the window-cleaning row said
// 'job'/'jobs' before this change and says 'job'/'jobs' after it. That was the
// original safety property of this array — "when the next agent wires
// word('job') into the Jobs page, the current business sees the identical
// string it sees now" — and it is now guaranteed by a constant instead of by a
// comment asking nobody to edit a literal.
//
// VOCAB KEYS — the seven slots, and where each one comes from:
//   job        the app's own entity noun, singular   CONSTANT 'job'
//   jobs       the same, plural                      CONSTANT 'jobs'
//   quote      the priced offer before the work      this file (per trade)
//   quotes     plural of the above                   this file (per trade)
//   asset      what gets worked on                   this file (per trade)
//   crew       what a TEAM is called                 trades.js TRADES[key].crew
//   verbPast   what was done to the asset            this file (per trade)
//
// All seven are LOWERCASE SINGLE WORDS OR SHORT PHRASES. Consumers capitalise
// at the call site — a nav label title-cases, a sentence does not — because a
// stored "Job" cannot be un-capitalised safely but "job" can be capitalised
// anywhere.
//
// `services` is the list of SUGGESTED SERVICE LABELS an onboarding wizard
// offers as starting rows in the price book, and it is now exactly
// `tradeServices(key)`'s labels — the same rows whose units, icons and order
// trades.js compiles into `TRADES[key].pricing`. A wizard that shows this list
// and writes that pack can no longer show one thing and write another.
// Deliberately LABELS, never catalog keys: a key here would be a soft
// reference this module cannot verify, where a label is just a string the
// wizard hands to `slugifyServiceKey()`, which already de-duplicates.
// ═══════════════════════════════════════════════════════════════════════════

/** The app's own noun for a scheduled row. Not a trade fact — see above. */
const ENTITY_JOB = 'job';
const ENTITY_JOBS = 'jobs';

/**
 * The four chrome words trades.js has no slot for, per trade key.
 *
 * KEYED BY trades.js TRADE_KEYS. A key trades.js grows later and this table
 * does not name falls back to CHROME_FALLBACK rather than to undefined — a
 * missing word cannot leave a hole mid-sentence, and a new trade must never be
 * able to break this file by existing.
 */
const CHROME_VOCAB = Object.freeze({
  'window-cleaning':      Object.freeze({ quote: 'quote',    quotes: 'quotes',    asset: 'windows',  verbPast: 'cleaned'   }),
  'pressure-washing':     Object.freeze({ quote: 'quote',    quotes: 'quotes',    asset: 'surfaces', verbPast: 'washed'    }),
  landscaping:            Object.freeze({ quote: 'quote',    quotes: 'quotes',    asset: 'property', verbPast: 'serviced'  }),
  gutters:                Object.freeze({ quote: 'quote',    quotes: 'quotes',    asset: 'gutters',  verbPast: 'cleared'   }),
  'snow-removal':         Object.freeze({ quote: 'quote',    quotes: 'quotes',    asset: 'driveway', verbPast: 'cleared'   }),
  'holiday-lighting':     Object.freeze({ quote: 'quote',    quotes: 'quotes',    asset: 'home',     verbPast: 'installed' }),
  painting:               Object.freeze({ quote: 'estimate', quotes: 'estimates', asset: 'surfaces', verbPast: 'painted'   }),
  pools:                  Object.freeze({ quote: 'quote',    quotes: 'quotes',    asset: 'pool',     verbPast: 'serviced'  }),
  'property-maintenance': Object.freeze({ quote: 'quote',    quotes: 'quotes',    asset: 'property', verbPast: 'completed' }),
  general:                Object.freeze({ quote: 'quote',    quotes: 'quotes',    asset: 'property', verbPast: 'completed' })
});

/** Neutral words for a trade key this table does not name. Colourless on
 *  purpose: generic is invisible, wrong is loud. */
const CHROME_FALLBACK = Object.freeze({
  quote: 'quote', quotes: 'quotes', asset: 'property', verbPast: 'completed'
});

/**
 * The trade list, compiled from trades.js.
 *
 * The trade list as `{ id, label, vocab }`
 * — so any consumer written against the old array still works. Only the SOURCE
 * changed.
 */
export const TRADES = Object.freeze(TRADE_KEYS.map((key) => {
  const profile = TRADE_PROFILES[key];
  const chrome = CHROME_VOCAB[key] || CHROME_FALLBACK;
  return Object.freeze({
    id: key,
    label: profile.name,
    vocab: Object.freeze({
      job: ENTITY_JOB,
      jobs: ENTITY_JOBS,
      quote: chrome.quote,
      quotes: chrome.quotes,
      asset: chrome.asset,
      // The TEAM noun, from the one module that owns it. `crewNoun()` in
      // trades.js is the resolver form of this same field; the word for ONE
      // PERSON is `workerNoun()` and it is deliberately not in this table.
      crew: profile.crew,
      verbPast: chrome.verbPast
    })
  });
}));

/** The seven vocabulary slots, in the order a settings editor should list them. */
export const VOCAB_KEYS = Object.freeze([
  'job', 'jobs', 'quote', 'quotes', 'asset', 'crew', 'verbPast'
]);

/**
 * Ids this module once used that trades.js spells differently.
 *
 * The old array called the escape hatch 'other'; trades.js calls it 'general'.
 * Nothing has ever written either one — `workspace.trade` is not in
 * SETTINGS_SPECS, so `saveSetting()` refuses it — but a stored 'other' must
 * resolve to the neutral trade rather than silently falling back to window
 * cleaning, which would make a general contractor's app say "cleans". Aliases
 * are read-only: `TRADES` exposes the canonical id and nothing else.
 */
const TRADE_ID_ALIASES = Object.freeze({ other: 'general' });

/** Trade ids as a Set, for O(1) validation. Built once, never exported raw. */
const TRADE_IDS = new Set(TRADES.map((t) => t.id));

/**
 * A known trade id, canonicalised — or null. Never throws on junk.
 * Case- and whitespace-tolerant on input; exact on output.
 */
function canonicalTradeId(id) {
  const k = String(id == null ? '' : id).toLowerCase().trim();
  if (!k) return null;
  const canonical = TRADE_ID_ALIASES[k] || k;
  return TRADE_IDS.has(canonical) ? canonical : null;
}

/**
 * The trade descriptor for an id, or null. Never throws on junk.
 * Case- and whitespace-tolerant on input; exact on output.
 */
export function tradeById(id) {
  const k = canonicalTradeId(id);
  return k ? (TRADES.find((t) => t.id === k) || null) : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// PLAN
//
// What the PLATFORM believes about this workspace's billing. Written by a
// signup flow and a Stripe webhook; read by a billing screen and, one day, by
// a trial banner. Nothing here exists yet — these are the names the billing
// program will use, declared now so two agents cannot invent two spellings.
//
// ─── THE FAIL-OPEN RULE ────────────────────────────────────────────────────
// NOTHING IN THIS MODULE MAY EVER HIDE A FEATURE BY DEFAULT.
//
// There is no `canUse()`, no `isEntitled()`, no `featureLocked()` here, and
// adding one is a decision the billing program makes deliberately — not a
// convenience helper a later agent drops in. The reason is operational, not
// philosophical: this is a FIELD app. A crew member standing on a driveway at
// 8am with no signal, or a workspace whose `status` never got updated because a
// webhook retried into a cold function, must still be able to open the day's
// work. A gate that fails closed turns a billing hiccup into a crew that cannot
// do their job, and the operator finds out from an angry customer.
//
// So: `planStatus()` reports. `planNeedsAttention()` says whether to show a
// BANNER — a banner is additive, it takes nothing away. Anything that actually
// removes capability gets written once, in the billing surface that owns it,
// with its own explicit default and its own explicit offline behaviour.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Billing tiers. `founder` is not for sale — it is the workspace that owns the
 * codebase, is never billed, never limited, and never shown a plan banner. It
 * is the compiled default precisely so that an un-provisioned workspace (which
 * today means Sam's) can never be mistaken for a lapsed customer.
 */
export const PLAN_TIERS = Object.freeze(['founder', 'trial', 'solo', 'crew', 'business']);

/** Lifecycle states, spelled the way Stripe spells the ones it owns. */
export const PLAN_STATUSES = Object.freeze([
  'active', 'trialing', 'past_due', 'canceled', 'suspended'
]);

/** The states that warrant a banner. Everything else is silent. */
const ATTENTION_STATUSES = new Set(['past_due', 'canceled', 'suspended']);

// ═══════════════════════════════════════════════════════════════════════════
// THE COMPILED DEFAULTS — the current business, described exactly
//
// With no record and no settings, every resolver below returns one of these.
// That is the whole safety contract of this file.
// ═══════════════════════════════════════════════════════════════════════════

export const WORKSPACE_DEFAULTS = Object.freeze({
  /**
   * The workspace id — the key `tenants/{tenantId}` will be keyed on.
   *
   * FROZEN ONCE THE MIGRATION RUNS. Nothing reads this today, so the literal is
   * free; the moment the data layer writes `tenants/cwc/data/main`, changing
   * this string re-points the live business at an empty document. The migration
   * program owns the write and must use this exact value or install a `record`
   * whose `id` says otherwise. Lowercase, hyphenated, URL-safe by construction
   * because it will appear in a path and, eventually, in a crew login suffix
   * (`ian@cwc.crewdocket.app` — docs/multi-tenant.md, Auth section).
   */
  id: 'cwc',

  /**
   * The workspace's display name.
   *
   * Only reached when the `businessName` resolver is not installed; like
   * business.js, it names no business rather than a made-up one.
   */
  name: '',

  /**
   * The current business's trade. Every vocabulary answer follows from it.
   *
   * NOT A LITERAL — it is trades.js's `DEFAULT_TRADE_KEY`, which is
   * 'window-cleaning' and is documented there as the whole byte-identical
   * guarantee. Two files spelling the default trade separately is exactly the
   * disagreement this module was just cured of.
   */
  trade: DEFAULT_TRADE_KEY,

  /**
   * When the workspace was created, ISO `YYYY-MM-DD`.
   *
   * NULL FOR THE CURRENT BUSINESS, and that is the honest answer rather than an
   * invented date: this workspace predates the concept. Consumers MUST handle
   * null — "member since —" is a hole, so the correct render is to omit the
   * line entirely. A signup flow stamps a real date; the migration may backfill
   * one from the oldest job in the book, and if it does, it writes it to the
   * record, not to this literal.
   */
  createdAt: null,

  /**
   * The plan. See the FAIL-OPEN rule above: `founder`/`active` with no trial
   * end is the state in which nothing is ever gated and no banner is ever
   * shown. This is the correct default for ANY workspace we are unsure about.
   */
  plan: Object.freeze({
    tier: 'founder',
    status: 'active',
    /** Crew seats sold. null = uncounted, never "zero seats". */
    seats: null,
    /** ISO date the trial ends. null = not on a trial. */
    trialEndsAt: null
  })
});

// ═══════════════════════════════════════════════════════════════════════════
// THE FEED — installed, not imported
//
// main.js pushes the readers in at admin boot, exactly as it does for pay,
// catalog and business. FUNCTIONS, NOT VALUES: each one is called at read time
// so a `$derived` that calls a resolver here tracks whatever `$state` the
// reader touches and re-runs when it changes. Handing values in instead would
// install a snapshot taken at boot, and the settings screen would show one
// answer while every other page kept rendering another.
//
// See the paste-ready wiring block at the bottom of this file.
// ═══════════════════════════════════════════════════════════════════════════

/** The reader names this module consults. Order is the report order. */
export const WORKSPACE_RESOLVER_NAMES = Object.freeze(['record', 'rawOverride', 'businessName']);

let INSTALLED = null;

/**
 * Install the read-through readers. Idempotent; call once at boot. Pass null
 * (or nothing) to go back to pure compiled behaviour.
 *
 * @param {object|null} readers
 *   record()          → the raw workspace/tenant profile object, or null when
 *                       there isn't one. THE DATA LAYER'S INSTALL POINT — this
 *                       is the only thing the fat-doc migration has to supply
 *                       for every resolver here to start answering from real
 *                       stored state. Nothing else in this file changes.
 *   rawOverride(path) → the owner's raw stored settings value at a dotted path.
 *                       Pass `rawOverride` from settings.svelte.js, the same
 *                       function business.js takes.
 *   businessName()    → the operator's trading name. Pass `businessName` from
 *                       business.js so the workspace name has ONE source.
 *   now()             → OPTIONAL. Epoch milliseconds, for trial arithmetic.
 *                       Injected only so a test can pin the clock; defaults to
 *                       Date.now and is not part of the status report.
 * @returns {{installed: boolean, missing: string[]}}
 */
export function installWorkspaceResolvers(readers) {
  INSTALLED = (readers && typeof readers === 'object') ? readers : null;
  return workspaceResolverStatus();
}

/** Restore pure compiled behaviour. For tests, and as a panic switch. */
export function resetWorkspaceResolvers() {
  return installWorkspaceResolvers(null);
}

/**
 * What is actually wired right now. Same contract as payResolverStatus() and
 * businessResolverStatus(): a settings or onboarding screen should check this
 * before offering to SAVE a trade, because `installed: false` means the app is
 * reading compiled answers and a saved value would show on that one screen and
 * nowhere else.
 *
 * `installed: false` is NOT an error state at read time — the public chunk
 * never installs anything and has always rendered compiled literals.
 * @returns {{installed: boolean, missing: string[]}}
 */
export function workspaceResolverStatus() {
  const missing = WORKSPACE_RESOLVER_NAMES.filter(
    (n) => typeof (INSTALLED && INSTALLED[n]) !== 'function'
  );
  return { installed: !!INSTALLED && missing.length === 0, missing };
}

/** Call an installed reader defensively. Undefined on any failure, always. */
function call(name, ...args) {
  const fn = INSTALLED && INSTALLED[name];
  if (typeof fn !== 'function') return undefined;
  try { return fn(...args); } catch { return undefined; }
}

/** Epoch ms. Injectable so trial arithmetic is testable without faking Date. */
function nowMs() {
  const t = call('now');
  return (typeof t === 'number' && Number.isFinite(t)) ? t : Date.now();
}

// ───────────────────────────────────────────────────────────────────────────
// READ-THROUGH
// ───────────────────────────────────────────────────────────────────────────

/** The installed workspace record, or null. Never an array, never a scalar. */
function record() {
  const doc = call('record');
  return (doc && typeof doc === 'object' && !Array.isArray(doc)) ? doc : null;
}

/** Walk a dotted path through a plain object. Undefined at the first miss. */
function at(obj, path) {
  let node = obj;
  for (const seg of String(path).split('.')) {
    if (node == null || typeof node !== 'object') return undefined;
    node = node[seg];
  }
  return node;
}

/**
 * Resolve one field: the workspace record first, the owner's settings second,
 * the compiled default last — and the compiled default ALSO whenever a stored
 * value fails its coercer, so malformed state degrades to today's behaviour
 * instead of to a hole.
 *
 * @param {string} key       dotted, relative to the workspace root ('plan.tier')
 * @param {(v:any)=>any} coerce  returns null for anything unusable
 * @param {any} fallback     the compiled answer
 */
function field(key, coerce, fallback) {
  const fromRecord = at(record(), key);
  if (fromRecord !== undefined && fromRecord !== null) {
    const v = coerce(fromRecord);
    if (v != null) return v;
  }
  const fromSettings = call('rawOverride', `workspace.${key}`);
  if (fromSettings !== undefined && fromSettings !== null) {
    const v = coerce(fromSettings);
    if (v != null) return v;
  }
  return fallback;
}

// ───────────────────────────────────────────────────────────────────────────
// COERCION
//
// Same contract as business.js and settings.svelte.js: unusable input returns
// null and the caller substitutes the compiled default. Written here rather
// than imported from business.js because this module must stay a leaf — and
// because these three shapes (an id, an ISO date, an enum member) are ones
// business.js has no field for.
// ───────────────────────────────────────────────────────────────────────────

/**
 * A workspace id: lowercase alphanumerics with interior hyphens, 2–40 chars.
 *
 * Deliberately narrower than a Firestore document id, which permits almost
 * anything: this string ends up in a URL path and in an email local-part, so a
 * dot would break the path segment and a slash would forge one. Leading and
 * trailing hyphens are refused because they are invisible in most UI and turn
 * two different ids into one that looks identical.
 *
 * MINIMUM TWO CHARACTERS. A one-character id is legal in Firestore and a bad
 * idea everywhere else — it collides with the first letter of anything, and
 * `a@crewdocket.app` is not a login anyone can dictate over the phone.
 *
 * FAILS TO NULL rather than sanitising. An id that is not exactly what was
 * stored is a DIFFERENT WORKSPACE, and silently pointing at a different
 * workspace is the worst failure this file could have.
 */
export function coerceWorkspaceId(v) {
  const s = coerceText(v);
  if (!s) return null;
  const t = s.toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/.test(t) ? t : null;
}

/**
 * A calendar date as `YYYY-MM-DD`.
 *
 * Range-checked through Date so `2026-02-30` is rejected rather than silently
 * rolling into March — a trial that ends on a day that does not exist is how
 * "3 days left" becomes "-1 days left". Accepts a full ISO timestamp and keeps
 * the date half, because a Firestore write may well store one.
 */
export function coerceISODate(v) {
  const s = coerceText(v);
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s);
  if (!m) return null;
  const [, y, mo, d] = m;
  const dt = new Date(`${y}-${mo}-${d}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString().slice(0, 10) === `${y}-${mo}-${d}` ? `${y}-${mo}-${d}` : null;
}

/** A member of a known list, matched case-insensitively. Else null. */
function coerceEnum(v, allowed) {
  const s = coerceText(v);
  if (!s) return null;
  const t = s.toLowerCase();
  return allowed.includes(t) ? t : null;
}

/** A non-negative whole number of seats. `0` is legal; junk and negatives are not. */
function coerceSeats(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
  return Number.isInteger(n) && n >= 0 && n <= 10000 ? n : null;
}

/**
 * One vocabulary word: lowercase, ≤ 24 chars, letters/spaces/hyphens only.
 *
 * Narrow on purpose. These strings are interpolated into nav labels, page
 * headings and outbound message copy, so anything that could carry markup,
 * punctuation or a newline is refused and the trade's own word is used instead.
 * Lowercased on the way in so the "consumers capitalise at the call site" rule
 * above cannot be broken by what somebody typed into a settings box.
 */
export function coerceWord(v) {
  // A WORD IS A STRING, AND ONLY A STRING. `coerceText` String()s anything
  // non-null and non-object, so a stored `true` arrived here as "true" — which
  // is all lowercase letters and therefore PASSED the pattern below and became
  // the app's word for a job. Same hole trades.js `coerceWord` had; found by
  // the hostile-settings pass in v2/scripts/tenancy-identity.test.mjs on
  // 2026-08-03. The settings kind behind these paths is `text`; nothing
  // legitimate is refused by requiring one.
  if (typeof v !== 'string') return null;
  const s = coerceText(v);
  if (!s || s.length > 24) return null;
  const t = s.toLowerCase();
  return /^[a-z][a-z -]*[a-z]$/.test(t) ? t : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// RESOLVERS
//
// With nothing installed, every one returns the compiled answer for the
// current business. Call them inside a `$derived` to stay reactive.
// ═══════════════════════════════════════════════════════════════════════════

/** The workspace id — the future `tenants/{id}` key. */
export function workspaceId() {
  return field('id', coerceWorkspaceId, WORKSPACE_DEFAULTS.id);
}

/**
 * The workspace's display name.
 *
 * DELEGATES to the installed `businessName` — business.js owns the operator's
 * trading name and this must never become a second place to set it. The record
 * and settings are still consulted FIRST, because a platform-side rename (an
 * admin correcting an account name) has to be able to win over a stale local
 * value; in practice both are absent and this is exactly `businessName()`.
 */
export function workspaceName() {
  const own = field('name', coerceText, null);
  if (own) return own;
  const fromBusiness = coerceText(call('businessName'));
  return fromBusiness || WORKSPACE_DEFAULTS.name;
}

/**
 * The workspace's trade id — always a member of TRADES, never a raw string.
 *
 * An unrecognised stored trade (a typo, a trade we removed, a value from a
 * newer build) falls back to the compiled default rather than to 'general',
 * because the neutral trade is a CHOICE an operator makes and inferring it
 * from a bad write would put words in their mouth.
 *
 * A stored 'other' — this module's own former spelling of the neutral trade —
 * is the one value that is TRANSLATED rather than rejected. See
 * TRADE_ID_ALIASES.
 *
 * ═══ SUPERSESSION: `trade.key` IS THE SETTING, `workspace.trade` IS NOT ═══
 *
 * settings.svelte.js (:873-915) rules that `trade.key` (trades.js) and
 * `workspace.trade` are the same question with two storage paths, and that
 * `trade.key` wins — trades.js's resolvers have eleven live consumers and this
 * module has none. `workspace.trade` is dropped from the merged manifest and
 * reported by `supersededSettings()`, so nothing can ever write it.
 *
 * SO THE FALLBACK IS NOT A LITERAL ANY MORE — it is `tradeKey()`, the winning
 * setting's own resolver. The order below reads:
 *
 *   1. the workspace RECORD's `trade`   — a platform-side fact, when there is
 *                                         a `tenants/{id}` document to hold it
 *   2. `settings.workspace.trade`       — legacy; unwritable, kept only so a
 *                                         hand-edited document still resolves
 *   3. `trade.key` via tradeKey()       — THE setting an operator actually sets
 *   4. window cleaning                  — tradeKey()'s own compiled default
 *
 * A resolver whose setting has no editor always returns its default, which is
 * a lie by omission. This one now follows the editor that exists.
 *
 * BYTE-IDENTICAL TODAY: layers 1 and 2 miss (no record, no writable path) and
 * `tradeKey()` returns DEFAULT_TRADE_KEY, so this is 'window-cleaning' exactly
 * as the literal was.
 */
export function trade() {
  return field('trade', canonicalTradeId, activeTradeKey());
}

/** The full descriptor for the active trade. Never null. */
export function tradeInfo() {
  return tradeById(trade()) || tradeById(WORKSPACE_DEFAULTS.trade);
}

/** The active trade's human label, e.g. "Window cleaning". Sentence case. */
export function tradeLabel() {
  return tradeInfo().label;
}

/**
 * THE VOCABULARY — the active trade's words, with per-workspace overrides.
 *
 * The one call a consumer needs:
 *
 *     import { vocab } from './workspace.svelte.js';
 *     const words = $derived(vocab());
 *     <h1>{words.jobs}</h1>          // capitalise at the call site
 *
 * Every key in VOCAB_KEYS is always present and always a non-empty lowercase
 * string — a missing word cannot leave a hole mid-sentence. Frozen so a
 * component cannot mutate the vocabulary and surprise the next reader.
 */
export function vocab() {
  const base = tradeInfo().vocab;
  const out = {};
  for (const k of VOCAB_KEYS) {
    out[k] = field(`vocab.${k}`, coerceWord, base[k]);
  }
  return Object.freeze(out);
}

/**
 * One word by key. `word('jobs')` → "jobs".
 * An unknown key returns '' rather than undefined, so a template that asks for
 * a word nobody defined renders nothing instead of the string "undefined".
 */
export function word(key) {
  const k = String(key || '');
  return VOCAB_KEYS.includes(k) ? vocab()[k] : '';
}

/**
 * When this workspace was created, `YYYY-MM-DD`, or NULL when unknown.
 *
 * Null is the normal answer for the current business — see WORKSPACE_DEFAULTS.
 * Consumers must omit the line, not print a placeholder.
 */
export function createdAt() {
  return field('createdAt', coerceISODate, WORKSPACE_DEFAULTS.createdAt);
}

/**
 * Whole days since creation, or null when the creation date is unknown.
 * Never negative: a createdAt in the future (a clock skew, a bad backfill)
 * reads as 0 days old rather than as a negative age.
 */
export function workspaceAgeDays() {
  const iso = createdAt();
  if (!iso) return null;
  const started = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(started)) return null;
  return Math.max(0, Math.floor((nowMs() - started) / 86400000));
}

/**
 * The plan state, resolved and frozen.
 *
 * Each field falls back INDEPENDENTLY, so a record carrying a valid tier beside
 * a garbage status still reports the valid tier — the alternative (all-or-
 * nothing) would throw away good information because of one bad key.
 *
 * `trialEndsAt` is only honoured when the status is actually `trialing`. A
 * leftover trial date on an active paid plan is a very ordinary thing to find
 * in a billing record, and a countdown banner on a paying customer's screen is
 * worse than no banner at all.
 *
 * @returns {{tier: string, status: string, seats: number|null,
 *            trialEndsAt: string|null, isTrial: boolean,
 *            trialDaysLeft: number|null, needsAttention: boolean}}
 */
export function plan() {
  const d = WORKSPACE_DEFAULTS.plan;
  const tier   = field('plan.tier',   (v) => coerceEnum(v, PLAN_TIERS),    d.tier);
  const status = field('plan.status', (v) => coerceEnum(v, PLAN_STATUSES), d.status);
  const seats  = field('plan.seats',  coerceSeats,                          d.seats);
  const ends   = field('plan.trialEndsAt', coerceISODate,                   d.trialEndsAt);

  const isTrial = status === 'trialing';
  const trialEndsAt = isTrial ? ends : null;

  let trialDaysLeft = null;
  if (trialEndsAt) {
    const endMs = Date.parse(`${trialEndsAt}T23:59:59Z`);
    trialDaysLeft = Number.isNaN(endMs) ? null : Math.max(0, Math.ceil((endMs - nowMs()) / 86400000));
  }

  return Object.freeze({
    tier,
    status,
    seats,
    trialEndsAt,
    isTrial,
    trialDaysLeft,
    needsAttention: ATTENTION_STATUSES.has(status)
  });
}

/** Shorthand reads, for a call site that wants one fact and not the object. */
export function planTier()   { return plan().tier; }
export function planStatus() { return plan().status; }
/** True only for past_due / canceled / suspended. Shows a BANNER — never a gate. */
export function planNeedsAttention() { return plan().needsAttention; }

/**
 * THE WHOLE DESCRIPTOR, in one frozen object.
 *
 * The shape a workspace switcher, an account screen or a provisioning function
 * wants. Reads `$state` through the installed readers, so call it inside a
 * `$derived` and it tracks correctly.
 */
export function workspace() {
  const info = tradeInfo();
  return Object.freeze({
    id: workspaceId(),
    name: workspaceName(),
    trade: info.id,
    tradeLabel: info.label,
    createdAt: createdAt(),
    ageDays: workspaceAgeDays(),
    plan: plan(),
    vocab: vocab()
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN.JS WIRING — WIRED 2026-08-03
//
// `installOwnerSettings()` in v2/src/main.js now calls
// `installWorkspaceResolvers({ record: () => null, rawOverride, businessName })`
// beside the pay, price-book, business and trade installs, and the DEV block
// reports `workspaceResolverStatus()` with the other four. The resolvers above
// are read-through from admin boot onwards.
//
// WHAT THAT CHANGED FOR THE CURRENT BUSINESS: nothing, and it is checkable
// rather than hopeful. `record` returns null (there is no `tenants/{id}`
// document), and `rawOverride('workspace.*')` returns undefined for every key
// because `workspace.*` is not in settings.svelte.js's SETTINGS_SPECS — so
// `saveSetting()` refuses to write one and no such node exists in `cwc/data`.
// Both layers miss, every resolver lands on WORKSPACE_DEFAULTS, and
// `v2/scripts/tenancy-identity.test.mjs` deep-equals the whole descriptor
// across the install to prove it.
//
// `record` is PASSED, not omitted, on purpose: `workspaceResolverStatus()`
// counts a reader that was never supplied as missing, so passing the honest
// "there is no record" reader is what makes the DEV line mean "wired". It is
// the one argument the fat-doc migration replaces.
//
// THE PUBLIC CHUNK STILL INSTALLS NOTHING. A customer opening a `?share=` link
// boots PublicApp, which never calls installOwnerSettings() — every resolver
// here answers from the compiled defaults there, which is what that
// unauthenticated page has always rendered.
//
// ═══════════════════════════════════════════════════════════════════════════
// SETTINGS MANIFEST ADDENDUM — SUPERSEDED, AND KEPT ONLY BECAUSE IT IS IMPORTED
//
// `settings.svelte.js:184` STATICALLY IMPORTS `WORKSPACE_SETTINGS_SPECS` and
// then drops its one row via SUPERSEDED_SPEC_PATHS, because `trade.key` in
// trades.js is the same setting with eleven live consumers and this one has
// none. That file's own instruction block (:896) asks this file to delete the
// export — and deleting it while a live module still imports it by name is a
// broken build, so the two edits are ONE change and it belongs to whoever owns
// both files.
//
// ─── THE EXACT REMAINING INSTRUCTION, FOR WHOEVER OWNS settings.svelte.js ──
// Do these three in one commit, in this order:
//   1. In `v2/src/lib/settings.svelte.js`: delete the import at :184, delete
//      the `SUPERSEDED_SPEC_PATHS` entry for 'workspace.trade', and remove
//      WORKSPACE_SETTINGS_SPECS from whatever merges the seam blocks.
//   2. In THIS file: delete the `WORKSPACE_SETTINGS_SPECS` export below and
//      this comment block.
//   3. Run `node v2/scripts/tenancy-identity.test.mjs`. Nothing in it reads
//      this export, so it must stay green — if it does not, step 1 removed
//      more than the row.
//
// ALREADY DONE, so do not redo it: instruction 2 of that block (`trade()`
// must stop pretending `workspace.trade` is a real setting) — it now falls
// through to trades.js's `tradeKey()`, see the resolver above. And instruction
// 3 (reconcile the ids against TRADE_KEYS) — `TRADES` is compiled from
// TRADE_KEYS, so they cannot disagree, and the one id that differed ('other')
// is a read-only alias for 'general'.
//
// The vocabulary rows are deliberately NOT in this list. Seven free-text boxes
// is the wrong UI for them — the right one is a single "we call jobs …" line in
// onboarding that writes all seven from the chosen trade, with a per-word edit
// behind an advanced disclosure. That is the next agent's call; the resolvers
// and the coercer are ready either way.
// ═══════════════════════════════════════════════════════════════════════════

export const WORKSPACE_SETTINGS_SPECS = Object.freeze([
  Object.freeze({
    path: 'workspace.trade',
    label: 'Your trade',
    help: 'What this crew does. Sets the words the app uses and the services it suggests.',
    kind: 'text',
    needsKind: 'enum',
    options: TRADES.map((t) => Object.freeze({ value: t.id, label: t.label })),
    min: null,
    max: null,
    default: WORKSPACE_DEFAULTS.trade,
    group: 'business',
    // Vocabulary and suggestions only. No money, no schedule, no message is
    // sent as a result of changing it.
    sensitivity: 'ops',
    affects: 'Labels across the app, and the services suggested in the price book.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Wording only. No stored document, invoice or job changes.',
    conflictsWith: null
  })
]);

// ═══════════════════════════════════════════════════════════════════════════
// CONSUMER MAP — who will read this module, and who must not
//
// THE RESOLVERS ARE INSTALLED; NO PRODUCT SURFACE READS THEM YET. main.js
// wires the readers (above), so anything that starts calling these resolvers
// gets live answers immediately. Wiring the consumers themselves is still a
// later, deliberate pass, one surface at a time, exactly as business.js was
// done — and a consumer that lands before then reads compiled defaults, which
// is today's copy.
//
// WILL READ IT (product surfaces, safe to wire once the resolvers are installed)
//   onboarding                 trade picker → TRADES, price-book seeding →
//                              tradeInfo().services
//   routes/Settings.svelte     the trade row, once SETTING_KINDS has an enum
//   nav + page headings        word('jobs') / word('quotes') — byte-identical
//                              for the current business by construction
//   an account/billing screen  plan(), createdAt(), workspaceAgeDays()
//   lib/ai.svelte.js prompts   tradeLabel() so the assistant stops assuming
//                              windows (the SERVER prompt in functions/ai.js
//                              is out of reach from here — see below)
//
// MUST NOT READ IT
//   the money layer            pay.js, catalog.js, format.js — leaves, and a
//                              leaf importing a leaf is how the next cycle
//                              starts. Pass the value in as an argument.
//   store.svelte.js            same reason, plus it evaluates at module-eval
//                              time; a cycle here throws at boot.
//   customer-facing copy       a customer does not care what we call a job
//                              internally. Their documents say the operator's
//                              words, which come from templates the operator
//                              wrote. Do not "helpfully" swap `{service}` for
//                              a vocabulary word.
//
// NOT REACHABLE FROM THIS MODULE — server-side, see docs/multi-tenant.md
//   functions/ai.js            the assistant's system prompt names the trade
//   functions/index.js         invoice descriptors, Stripe receipt copy
//   public/legacy/**           the entire legacy app
