// CWC Pro v2 — the settings accessor layer.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHY THIS EXISTS
// ═══════════════════════════════════════════════════════════════════════════
// Until now, the owner could not change his own prices, a crew member's pay
// rate, the HST rate, or any follow-up threshold without a developer editing
// source and redeploying. Every one of those numbers is a compiled-in constant
// (CATALOG, CLEANER_PCT, SALES_PCT, CONTRACTOR_OWNER_PCT, the 13% in
// format.js, the cadence thresholds in pay.js).
//
// This module does NOT delete any of them. They remain the DEFAULTS. What it
// adds is a read-through layer: for every tunable there is a resolver that
// reads the owner's saved override first and falls back to the compiled
// constant. With an empty settings object — the state on the day this shipped
// — every resolver returns exactly the compiled value, so the app behaves
// identically to before. Nothing is wired to these resolvers yet; that is the
// next phase (see "PHASE 2" below).
//
// ═══════════════════════════════════════════════════════════════════════════
// THE NON-NEGOTIABLE INVARIANT: CHANGING A SETTING MUST NEVER RETRO-SHIFT
// HISTORY
// ═══════════════════════════════════════════════════════════════════════════
// A rate change must apply to work done from now on. It must not silently
// rewrite what a crew member was already told they earned, or what a customer
// was already invoiced. The app is already built for this:
//
//   • markJobDone() snapshots `cleanerPctApplied`, `cleanerPayout` and (when
//     non-zero) `salesCommissionApplied` onto the job at completion time.
//   • pay.js jobCut() reads them back in this precedence order:
//        1. `cleanerPayoutOverride`  — an explicit flat payout Sam typed in
//        2. bad-snapshot guard        — a stored pct ≥ 0.99 is legacy
//                                       corruption; snapshot discarded,
//                                       recomputed from the LIVE pct
//        3. `cleanerPayout`           — the frozen done-time snapshot
//        4. live `total × pctForCleaner(j.cleaner)`
//   • salesCut() reads `salesCommissionApplied` first, live pct second.
//   • invoiceTotals() stamps `total`/`hst`/`grand` onto the invoice at write
//     time, so an issued invoice is frozen.
//
// PRESERVE THAT CHAIN EXACTLY. This module never touches it — but the phase-2
// wiring must not either. Concretely, the only correct change to jobCut() is to
// swap step 4's `pctForCleaner(...)` for `cleanerPct(...)`. Steps 1–3 stay in
// place and stay in that order.
//
// WHERE HISTORY IS *NOT* FROZEN (read this before wiring anything):
// Four live-computed paths will move historical numbers when the underlying
// setting changes. Each manifest entry below carries a `retroRisk` field and a
// `retroNote` naming its exposure, so the settings UI can warn the owner in
// plain English at the moment he types the new number.
//
//   1. jobCut step 4 — jobs with NO `cleanerPayout` snapshot (legacy rows, and
//      any job marked done outside markJobDone) read the live pct forever.
//      Changing a crew rate moves their payout.        → retroRisk 'partial'
//   2. jobCut step 2 — the ≥ 0.99 bad-snapshot guard deliberately ignores the
//      frozen number and recomputes live. Those jobs move too.
//   3. salesCut — `salesCommissionApplied` is stamped ONLY when the commission
//      was already non-zero at done-time. A job attributed to a salesperson
//      after completion has no snapshot and reads live.  → retroRisk 'partial'
//   4. ownerRevenue() — the contractor take pct is NEVER snapshotted onto a
//      job. It is recomputed live on every read, for every job ever done.
//      Changing it rewrites revenue and profit for the whole history of that
//      contractor.                                       → retroRisk 'total'
//      (Freezing this needs a `contractorPctApplied` stamp on the job; that is
//      a data migration, not a settings change. Do not ship an editable
//      contractor pct without it — or without an explicit, loud warning.)
//   5. invoiceDue() — an invoice with no `grand` stamped falls back to
//      `total × 1.13`. 56 of 109 real invoices are legacy rows in exactly that
//      shape. Changing the HST rate moves what those customers appear to owe.
//                                                        → retroRisk 'partial'
//
// ═══════════════════════════════════════════════════════════════════════════
// PHASE 2 — WIRING CONSUMERS (not done here, deliberately)
// ═══════════════════════════════════════════════════════════════════════════
// Read this before changing a single consumer.
//
// IMPORT DIRECTION IS LOAD-BEARING. This module imports store.svelte.js (for
// the live settings map and patchData) and the four constant modules
// (pay.js / catalog.js / format.js / recurring.js). Today there is no cycle,
// because none of those import this one.
//
// DO NOT make pay.js or format.js import this module. Both are imported by
// store.svelte.js at module-evaluation time (`const SALES_LIST = new
// Set(Object.keys(SALES_PCT))`, `const computeInvoiceTotals = invoiceTotals`),
// so pay.js → settings → store → pay.js is a real ESM cycle with a temporal
// dead zone: whichever module is entered first throws a ReferenceError on a
// const that has not been initialised yet. This is not theoretical — it is the
// exact shape that breaks.
//
// The safe wiring, in order of preference:
//   a) COMPONENTS AND DERIVATIONS call the resolvers directly. `cleanerPct(n)`
//      reads `store.settings`, which is `$state`, so a `$derived` that calls it
//      re-runs the instant a rate changes. This is the reactive path and is the
//      right answer for anything rendered.
//   b) PURE HELPERS take the rate as an argument. Give pay.js's functions an
//      optional trailing param (`jobCut(j, { cleanerPct })`) and let the caller
//      supply it. Keeps pay.js pure, testable and cycle-free.
//   c) NEVER a module-level mutable that settings pushes into pay.js. It would
//      break reactivity — a `$derived` has no dependency on a plain module
//      variable, so the UI would keep rendering the old rate until something
//      unrelated invalidated it.
//
// ═══════════════════════════════════════════════════════════════════════════
// KNOWN SECOND SOURCE OF TRUTH — READ BEFORE SHIPPING A CREW-RATE UI
// ═══════════════════════════════════════════════════════════════════════════
// The LEGACY app already has a crew-percentage editor. It writes to a
// different Firestore document — `cwc/crewPcts`, shape
// `{ settings: { duk: { pct }, ian: { pct, pctDirect, pctOnline } }, updatedAt }`
// (public/legacy/index.html · saveCrewSettings / saveCrewPageSettings) — and
// mirrors it into localStorage `cwc_crew_pcts`. v2 has never read that doc, and
// v2's CLEANER_PCT / SALES_PCT are a hand-copied snapshot of it.
//
// So the moment a crew rate becomes editable in v2, there are two live editors
// writing two different documents, and whichever app the owner happens to be
// looking at shows a different payout. Before the crew-pay section of a
// settings UI goes live, one of these has to happen:
//   • read `cwc/crewPcts` on boot and seed `settings.pay.cleanerPct` from it
//     (one-time migration), then retire the legacy editor; or
//   • have saveSetting() dual-write `cwc/crewPcts` for as long as the legacy
//     app is still reachable.
// This is flagged on the crew-pay manifest entries as `conflictsWith`.
//
// ═══════════════════════════════════════════════════════════════════════════
// STORAGE SHAPE
// ═══════════════════════════════════════════════════════════════════════════
//   cwc/data → settings: {
//     pricing:    { catalog: { 'wc-int': { rate: 6 } } },
//     tax:        { hstRate: 0.13, includeHstByDefault: true },
//     business:   { reviewUrl: 'https://…', name: '…', etransferEmail: '…',
//                   phoneE164: '+1…', timeZone: 'America/Vancouver', … },
//     trade:      { key: 'gutters', jobMinutes: 90,
//                   vocabulary: { worker: 'technician', job: 'visit', … } },
//     pay:        { cleanerPct: { duk: 0.30 },
//                   salesPct: { ian: { online: 0.30, direct: 0.40 } },
//                   contractorOwnerPct: { dazzle: 0.60 },
//                   defaultCleanerPct: 0.30 },
//     thresholds: { staleLeadDays: 7, overdueMinDays: 14,
//                   overdueCadenceMultiplier: 1.25, maxPlausibleGapDays: 400 },
//     auditLog:   [ { at, by, path, label, from, to, reason? } ],  // reserved
//     updatedAt:  '…', updatedBy: '…'                              // reserved
//   }
//
// SPARSE BY DESIGN: a key exists only where the owner deliberately set one.
// `auditLog`, `updatedAt` and `updatedBy` are RESERVED names — no tunable may
// live at those paths (assertions below enforce it).

import { store, patchData, viewerName, isAdminView } from './store.svelte.js';
import { CATALOG } from './catalog.js';
import {
  CLEANER_PCT,
  SALES_PCT,
  CONTRACTOR_OWNER_PCT,
  STALE_LEAD_DAYS,
  OVERDUE_CADENCE_MULTIPLIER,
  OVERDUE_MIN_DAYS,
  MAX_PLAUSIBLE_GAP_DAYS,
  normCleaner,
  salesAttribution
} from './pay.js';
import { REVIEW_URL, coerceText, coerceUrl } from './format.js';
// IMPORT DIRECTION CHECK (done before this edge was added): business.js is a
// LEAF — it imports ONLY format.js, which imports nothing. None of this
// module's other imports (store.svelte.js, pay.js, catalog.js, format.js)
// import business.js, so settings → business is acyclic. The reverse edge
// (business → settings) stays forbidden — see the warning at the top of
// business.js: business.js ships on the customer-facing public chunk and this
// module drags in the whole admin data layer via store.svelte.js.
import {
  BUSINESS_SETTINGS_SPECS,
  phone as businessPhone, phoneE164 as businessPhoneE164,
  coercePhoneE164, coerceEmail, coerceHost, coerceLatitude, coerceLongitude,
  coerceTimeZone, isHouseBuild
} from './business.js';
// trades.js is a LEAF (format.js + catalog.js, both dependency-free). This
// module already imports catalog.js, and store.svelte.js already imports
// trades.js, so settings → trades adds no cycle: nothing in trades' subtree
// reaches back here. `coerceWord` is imported for the same single-home reason
// the business coercers are — the vocabulary rows must validate against the
// EXACT function trades.js's own resolver runs.
import {
  TRADE_SETTINGS_SPECS, coerceWord as coerceTradeWord,
  installTradeResolvers, tradeResolverStatus
} from './trades.js';
// Imported to be MERGED AND THEN SUPERSEDED — see SUPERSEDED_SPEC_PATHS. It is
// here rather than described in a comment so the collision is enforced by code
// that runs, not by a note that rots.
import { WORKSPACE_SETTINGS_SPECS } from './workspace.svelte.js';

// ───────────────────────────────────────────────────────────────────────────
// Constants
// ───────────────────────────────────────────────────────────────────────────

// The whole app lives in ONE Firestore document with a hard 1 MiB ceiling (see
// DOC_LIMIT_BYTES in store.svelte.js — the first write that crosses it takes
// down every mutation in the app at once). A settings audit entry is ~140 bytes
// and settings changes are rare, but "append-only forever" is exactly how the
// campaigns array became the doc's fastest-growing field. Capped at 200 ≈ 28 KB
// worst case, which is a rounding error against the ceiling and still years of
// history at any plausible edit rate.
export const SETTINGS_AUDIT_MAX = 200;

// Field names inside the settings map that are NOT tunables.
const RESERVED_KEYS = new Set(['auditLog', 'updatedAt', 'updatedBy']);

// Object keys that must never appear in a settings path. Paths reach
// saveSetting() from UI input; without this guard `__proto__.foo` would walk
// straight into Object.prototype.
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

// A path segment: a key the UI can round-trip and Firestore accepts as a map
// key. Covers both halves of a path — the camelCase schema keys (`cleanerPct`)
// and the lowercased member keys (`duk`, `wc-int`, `dazzle`).
//
// Deliberately narrow, and it FAILS CLOSED: a crew name that can't be spelled
// as a segment (an apostrophe, an accent) simply never gets a settings row, so
// they stay on the compiled rate. That is the right failure — the alternative
// is letting arbitrary input become a Firestore field path.
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/;

/**
 * The kinds a tunable can be. A settings UI renders itself off `spec.kind`.
 *
 * Every numeric kind is stored in CANONICAL units, never display units — a
 * percent is stored as 0.30, not 30. `displayScale` tells the UI what to
 * multiply by for the input box and divide by on the way back out.
 *
 *   money      dollars, ≥ 0, 2dp                     e.g. a catalog rate
 *   percent    fraction 0..1                         e.g. a crew pay rate
 *   multiplier ratio ≥ 1                             e.g. the cadence multiple
 *   days       positive whole number of days
 *   toggle     boolean
 *   text       short single-line string
 *   url        absolute http(s) URL
 *   phone      a dialable number, stored in E.164 (+16475619500)
 *   email      a single deliverable address, stored lowercased
 *   host       a bare hostname (example.ca) — scheme and path stripped
 *   latitude   degrees, -90..90, 6dp
 *   longitude  degrees, -180..180, 6dp
 *   minutes    a whole number of minutes                e.g. a booking length
 *   word       a layout-bearing vocabulary noun (≤32ch) e.g. "technician"
 *   choice     one value from a CLOSED list on the spec e.g. the trade
 *   timezone   an IANA zone — picker suggests, Intl decides
 *
 * The phone/email/host/latitude/longitude/timezone coercers live in business.js
 * (the dependency-light identity leaf) and `word`'s lives in trades.js, so the
 * RESOLVERS there and the VALIDATION here can never disagree about what a valid
 * value is — same single-home rule as coerceText/coerceUrl in format.js.
 *
 * ─── `input` vs `control`, and why there are two ──────────────────────────
 * `input` is the HTML `type` a plain renderer should put on an `<input>`.
 * `control` is the RICHER widget a picker-aware renderer should build instead.
 * They are separate because routes/Settings.svelte today renders every non-
 * toggle row as `<input type={spec.input}>`, and `type="select"` is not a
 * thing — the browser silently falls back to a text box, which is precisely
 * the free-text-box-for-an-enum failure this kind was created to end. So a
 * choice ships `input: 'text'` (valid, and paired with strict validation the
 * Save button already honours) and `control: 'select'` beside it, and the row
 * upgrades to a real picker the moment Settings.svelte reads `control`.
 * See the SETTINGS.SVELTE INSTRUCTION block near SETTINGS_SPECS.
 */
export const SETTING_KINDS = {
  money:      { input: 'number',   step: 1,    displayScale: 1,   precision: 2, unit: '$',    hint: 'Dollars.' },
  percent:    { input: 'number',   step: 1,    displayScale: 100, precision: 2, unit: '%',    hint: 'Shown as a percentage; stored as a fraction.' },
  multiplier: { input: 'number',   step: 0.05, displayScale: 1,   precision: 2, unit: '×',    hint: 'A multiple of the normal gap.' },
  days:       { input: 'number',   step: 1,    displayScale: 1,   precision: 0, unit: 'days', hint: 'Whole days.' },
  toggle:     { input: 'checkbox', step: null, displayScale: 1,   precision: 0, unit: '',     hint: 'On or off.' },
  text:       { input: 'text',     step: null, displayScale: 1,   precision: 0, unit: '',     hint: 'Short text.' },
  url:        { input: 'url',      step: null, displayScale: 1,   precision: 0, unit: '',     hint: 'Must start with https://' },
  phone:      { input: 'tel',      step: null, displayScale: 1,   precision: 0, unit: '',     hint: 'A phone number — brackets, spaces and dashes are fine.' },
  email:      { input: 'email',    step: null, displayScale: 1,   precision: 0, unit: '',     hint: 'One email address.' },
  host:       { input: 'text',     step: null, displayScale: 1,   precision: 0, unit: '',     hint: 'Just the address — no https:// needed.' },
  latitude:   { input: 'number',   step: 0.0001, displayScale: 1, precision: 6, unit: '',     hint: 'Degrees north; negative is south.' },
  longitude:  { input: 'number',   step: 0.0001, displayScale: 1, precision: 6, unit: '',     hint: 'Degrees east; negative is west.' },
  minutes:    { input: 'number',   step: 15,   displayScale: 1,   precision: 0, unit: 'min',  hint: 'Whole minutes.' },
  word:       { input: 'text',     step: null, displayScale: 1,   precision: 0, unit: '',     hint: 'One short word — it has to fit in a table header.' },
  // The two picker kinds. `options` lives on the SPEC, not here: two choice
  // rows have different lists, and a kind is a type, not a value.
  choice:     { input: 'text',     step: null, displayScale: 1,   precision: 0, unit: '', control: 'select', closed: true,
                hint: 'Pick one from the list.' },
  timezone:   { input: 'text',     step: null, displayScale: 1,   precision: 0, unit: '', control: 'select', closed: false,
                hint: 'Pick your zone, or type any IANA name (America/Vancouver).' }
};

/** Kinds whose canonical value is a string, not a number. Drives the
 *  input↔canonical converters below. */
const STRING_KINDS = new Set(['text', 'url', 'phone', 'email', 'host', 'word', 'choice', 'timezone']);

// ───────────────────────────────────────────────────────────────────────────
// Path helpers
// ───────────────────────────────────────────────────────────────────────────

function splitPath(path) {
  return String(path || '').split('.').filter(Boolean);
}

/** True when every segment of `path` is a safe, well-formed key. */
export function isValidSettingPath(path) {
  const parts = splitPath(path);
  if (parts.length === 0 || parts.length > 6) return false;
  return parts.every(p => !FORBIDDEN_KEYS.has(p) && SEGMENT_RE.test(p));
}

/** Read a dotted path out of a plain object. Returns undefined on any miss. */
function getPath(obj, path) {
  let cur = obj;
  for (const key of splitPath(path)) {
    if (cur == null || typeof cur !== 'object') return undefined;
    if (FORBIDDEN_KEYS.has(key)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, key)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/**
 * Immutably set a dotted path, cloning only the objects along the way.
 * Returns a NEW root; `obj` is never mutated (it is Firestore's snapshot data,
 * and inside patchData it is also the live optimistic store object).
 */
function setPath(obj, path, value) {
  const parts = splitPath(path);
  if (parts.length === 0) throw new Error('setPath: empty path');
  const root = plainObject(obj);
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`setPath: forbidden key "${key}"`);
    cur[key] = plainObject(cur[key]);
    cur = cur[key];
  }
  const last = parts[parts.length - 1];
  if (FORBIDDEN_KEYS.has(last)) throw new Error(`setPath: forbidden key "${last}"`);
  cur[last] = value;
  return root;
}

/** Shallow clone that guarantees a plain object (null / array / scalar → {}). */
function plainObject(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return { ...v };
  return {};
}

/** The live settings map, always a plain object even mid-load or if corrupt. */
function settingsDoc() {
  const s = store.settings;
  return (s && typeof s === 'object' && !Array.isArray(s)) ? s : {};
}

// ───────────────────────────────────────────────────────────────────────────
// Coercion + validation
//
// EVERY resolver funnels through here. The contract is absolute: a value that
// is missing, the wrong type, out of range, or otherwise nonsense returns
// null, and the caller substitutes the compiled default. A corrupt settings
// value must never be able to produce a wrong money number — the worst thing a
// bad write can do is leave the app on its shipped behaviour.
// ───────────────────────────────────────────────────────────────────────────

/**
 * Strict numeric parse. The ONLY way a number enters this module.
 *
 * Deliberately NOT `Number(v)`. JavaScript's coercion turns `''`, `[]`, `null`
 * and `false` all into 0 — and 0 is a *valid* percentage, so a bare `Number()`
 * would let an emptied input box or a malformed Firestore value sail through
 * validation and quietly set a crew member's rate to 0%. It has to be a real
 * number, or a string that is unambiguously one.
 *
 * @returns {number|null} null for anything that is not plainly a number.
 */
function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const s = v.trim();
    // Plain decimal only: no '', no '0x10', no '1e5', no '1,25', no 'Infinity'.
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;   // booleans, arrays, objects, null, undefined
}

/** Dollars: finite, ≥ 0, ≤ $1,000,000, rounded to cents. Else null. */
export function coerceMoney(v) {
  const n = toFiniteNumber(v);
  if (n == null || n < 0 || n > 1_000_000) return null;
  return Math.round(n * 100) / 100;
}

/**
 * A percentage as a fraction: finite, 0..1 inclusive.
 *
 * Rounded to 6 decimals so a UI doing `parseFloat(input) / 100` cannot persist
 * float dust (30/100 → 0.30000000000000004) into a number that gets multiplied
 * by every job total the crew member ever works.
 */
export function coercePercent(v) {
  const n = toFiniteNumber(v);
  if (n == null || n < 0 || n > 1) return null;
  return Math.round(n * 1e6) / 1e6;
}

/** A tax rate: a percent, additionally capped at 0.5 (50%). Else null. */
export function coerceTaxRate(v) {
  const n = coercePercent(v);
  if (n == null || n > 0.5) return null;
  return n;
}

/** A ratio ≥ 1 and ≤ 10, 4dp. Else null. */
export function coerceMultiplier(v) {
  const n = toFiniteNumber(v);
  if (n == null || n < 1 || n > 10) return null;
  return Math.round(n * 1e4) / 1e4;
}

/**
 * A positive whole number of days.
 *
 * Integral-but-imprecise input (7.0000000001 out of a slider) snaps to 7;
 * genuinely fractional input (7.5) is rejected rather than silently rounded,
 * because "every 7 or 8 days" is not a threshold anyone chose.
 */
export function coerceDays(v) {
  const n = toFiniteNumber(v);
  if (n == null) return null;
  const r = Math.round(n);
  if (Math.abs(n - r) > 1e-9) return null;
  if (r < 1 || r > 100_000) return null;
  return r;
}

/** Strict boolean-ish. true/false, 'true'/'false', 1/0. Else null. */
export function coerceToggle(v) {
  if (v === true || v === false) return v;
  if (v === 1 || v === 0) return v === 1;
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'true')  return true;
  if (s === 'false') return false;
  return null;
}

// coerceText / coerceUrl moved to format.js (dependency-free) so business.js
// — a leaf module the customer-facing public chunk imports — can share the
// EXACT same string rules without importing this module (which statically
// imports store, i.e. the whole admin data layer). Re-exported so this
// module's callers (Settings.svelte, the COERCERS map below) are unchanged.
export { coerceText, coerceUrl };

/**
 * A whole number of minutes.
 *
 * INTEGER ONLY, and that is not fussiness. trades.js `defaultJobMinutes()`
 * parses its stored override with `/^\d{1,4}$/` — no sign, no decimal point —
 * so "90.5" is a value this screen would accept and that resolver would throw
 * away, leaving the operator looking at a saved booking length the scheduler
 * never uses. Accepting exactly what the reader accepts is the whole contract.
 */
export function coerceMinutes(v) {
  const n = toFiniteNumber(v);
  if (n == null) return null;
  if (!Number.isInteger(n) || n < 0 || n > 9999) return null;
  return n;
}

/**
 * ONE VALUE FROM A CLOSED LIST — the `choice` kind's validator.
 *
 * Takes the spec because the list is a property of the SETTING, not of the
 * kind. Tolerant on input (case, surrounding whitespace) and exact on output:
 * whatever is stored is one of the spec's own option values, character for
 * character, so a resolver comparing with `===` cannot miss it.
 *
 * FAILS CLOSED IN BOTH DIRECTIONS. A spec with no usable option list returns
 * null for every value rather than waving everything through — a choice row
 * whose options failed to load must refuse to save, not silently become a text
 * box. And an off-list value returns null, so the manifest reports the row as
 * running on its default instead of showing something nothing honours.
 */
export function coerceChoice(v, spec) {
  const opts = normalizeOptions(spec?.options);
  if (!opts.length) return null;
  const s = coerceText(v);
  if (!s) return null;
  const needle = s.toLowerCase();
  const hit = opts.find(o => String(o.value).toLowerCase() === needle);
  return hit ? hit.value : null;
}

/**
 * Option lists arrive in three spellings and this is the only place that knows
 * it: `{ value, label }` (workspace.svelte.js, business.js TIME_ZONE_OPTIONS),
 * `{ key, name }` (trades.js TRADE_OPTIONS), or a bare string. Normalising here
 * rather than asking each producer to convert keeps the option list next to the
 * data it describes, which is where it belongs.
 *
 * @returns {Array<{value: string, label: string}>} always an array, never null
 */
export function normalizeOptions(options) {
  if (!Array.isArray(options)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of options) {
    let value, label;
    if (typeof raw === 'string') { value = raw; label = raw; }
    else if (raw && typeof raw === 'object') {
      value = raw.value ?? raw.key;
      label = raw.label ?? raw.name ?? value;
    }
    if (typeof value !== 'string') continue;
    const v = value.trim();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push({ value: v, label: String(label ?? v).trim() || v });
  }
  return out;
}

const COERCERS = {
  money:      coerceMoney,
  percent:    coercePercent,
  multiplier: coerceMultiplier,
  days:       coerceDays,
  toggle:     coerceToggle,
  text:       coerceText,
  url:        coerceUrl,
  minutes:    coerceMinutes,
  // Imported from business.js — the same functions its resolvers run, so a
  // value this UI accepts is exactly a value the letterhead will render.
  phone:      coercePhoneE164,
  email:      coerceEmail,
  host:       coerceHost,
  latitude:   coerceLatitude,
  longitude:  coerceLongitude,
  // Imported from business.js and trades.js for the same reason: `timezone`
  // runs the exact validator `timeZone()` runs, and `word` the exact one
  // trades.js's vocabulary layer runs (32 chars, no markup-ish characters —
  // meaningfully stricter than coerceText's 200, and the difference is the gap
  // where a "saved" value would have been silently discarded).
  timezone:   coerceTimeZone,
  word:       coerceTradeWord,
  // Spec-aware: takes (raw, spec). Every other coercer ignores the second
  // argument, which is why they can share one call signature.
  choice:     coerceChoice
};

/**
 * Coerce a raw stored value against a spec, applying the spec's own min/max on
 * top of the kind's built-in range. Returns the canonical value, or null when
 * the value is unusable — which every caller reads as "fall back to default".
 *
 * The spec is passed to the coercer as a second argument so a kind whose valid
 * set is per-ROW rather than per-KIND (`choice`) can see its own option list.
 */
function coerceForSpec(spec, raw) {
  if (raw === undefined || raw === null) return null;
  const fn = COERCERS[spec.kind];
  if (!fn) return null;
  const v = fn(raw, spec);
  if (v == null) return null;
  if (typeof v === 'number') {
    if (spec.min != null && v < spec.min) return null;
    if (spec.max != null && v > spec.max) return null;
  }
  return v;
}

/**
 * Validate a candidate value for a path WITHOUT writing it.
 *
 * The settings UI should call this on every keystroke so the owner sees the
 * problem before he saves, in the same words saveSetting would have thrown.
 *
 * @returns {{ ok: boolean, value?: any, error?: string, spec?: object }}
 */
export function validateSetting(path, value) {
  const spec = manifestFor(path);
  if (!spec) return { ok: false, error: `Unknown setting: ${path}` };
  const v = coerceForSpec(spec, value);
  if (v == null) return { ok: false, error: rangeMessage(spec), spec };
  return { ok: true, value: v, spec };
}

/** Plain-English "what would have been acceptable" for a spec. */
function rangeMessage(spec) {
  const name = spec.label || spec.path;
  switch (spec.kind) {
    case 'percent':
      return `${name} must be a percentage between ${pctLabel(spec.min ?? 0)} and ${pctLabel(spec.max ?? 1)}.`;
    case 'money':
      return `${name} must be a dollar amount between $${spec.min ?? 0} and $${spec.max ?? 1_000_000}.`;
    case 'days':
      return `${name} must be a whole number of days between ${spec.min ?? 1} and ${spec.max ?? 100_000}.`;
    case 'multiplier':
      return `${name} must be a multiple between ${spec.min ?? 1} and ${spec.max ?? 10}.`;
    case 'toggle':
      return `${name} must be on or off.`;
    case 'url':
      return `${name} must be a full web address starting with https://`;
    case 'phone':
      // The worked example is the operator's OWN number, resolved — it used to
      // be Sam Cullen's live business line, typed in, and shown to every tenant
      // as "here is what a real phone number looks like". A validation hint is
      // the last place anyone thinks to look for someone else's contact
      // details, which is exactly why it survived this long.
      //
      // Falls through to the compiled literals when nothing is set, so for CWC
      // today this renders byte-for-byte the string it always did. Guarded
      // anyway: if a tenant's saved number were somehow unresolvable, an
      // example is not worth throwing inside a validation message, and a hint
      // with a hole in it is worse than a generic one.
      try {
        const ex1 = businessPhone();
        const ex2 = businessPhoneE164();
        if (ex1 && ex2) return `${name} must be a real phone number, like ${ex1} or ${ex2}.`;
      } catch { /* fall through to the shape-only hint */ }
      return `${name} must be a real phone number, with area code — digits, or +1 and the full number.`;
    case 'email':
      return `${name} must be one email address, like you@example.com.`;
    case 'host':
      return `${name} must be a web address, like example.ca.`;
    case 'latitude':
      return `${name} must be a number of degrees between -90 and 90.`;
    case 'longitude':
      return `${name} must be a number of degrees between -180 and 180.`;
    case 'minutes':
      return `${name} must be a whole number of minutes between ${spec.min ?? 0} and ${spec.max ?? 9999}.`;
    case 'word':
      return `${name} must be one short word — up to 32 characters, and no < > { } | \` $.`;
    case 'choice': {
      // NAME THE ACTUAL OPTIONS. "must be one of the listed options" is the
      // error message equivalent of a shrug, and this is the one kind where
      // the acceptable set is short enough to just say out loud.
      const opts = normalizeOptions(spec.options);
      if (!opts.length) return `${name} has no options to choose from yet, so it cannot be set.`;
      const shown = opts.slice(0, 6).map(o => o.label);
      const tail = opts.length > shown.length ? `, or ${opts.length - shown.length} more` : '';
      return `${name} must be one of: ${shown.join(', ')}${tail}.`;
    }
    case 'timezone':
      return `${name} must be a time-zone name, like America/Toronto or America/Vancouver.`;
    default:
      return `${name} must be text of 1–200 characters.`;
  }
}

function pctLabel(fraction) {
  return `${Math.round((Number(fraction) || 0) * 100)}%`;
}

// ───────────────────────────────────────────────────────────────────────────
// THE MANIFEST — the contract a settings UI renders itself from
//
// This is the single source of truth for what is tunable. A UI must NOT
// hand-write a field for each setting; it iterates settingsManifest() (or
// settingsGroups()) and renders from `kind` / `min` / `max` / `label` / `help`.
// Adding a tunable = adding an entry here + a resolver, nothing else.
//
// Entry fields:
//   path        dotted address inside the settings map; what save/reset take
//   label       sentence-case field label
//   help        one line of guidance, the owner's language not the schema's
//   kind        a SETTING_KINDS key — drives the input control and validation
//   min / max   inclusive bounds in CANONICAL units (percent 0..1, not 0..100)
//   default     the compiled-in constant this falls back to
//   group       section key (see SETTINGS_GROUPS)
//   sensitivity 'money'  — changes dollar figures somewhere
//               'ops'    — changes prompts, radar, and timing only
//   affects     which surfaces move when this changes
//   frozenBy    the snapshot field that protects history, or null
//   retroRisk   'none'    — cannot move a historical number
//               'partial' — moves history only where a snapshot is missing
//               'total'   — recomputed live for all history; nothing is frozen
//   retroNote   the specific exposure, in one sentence
//   conflictsWith  another live editor of the same number, or null
//   collection  the collection key when this row was expanded from one
//   itemKey     the collection member key (e.g. 'duk'), or null
// ───────────────────────────────────────────────────────────────────────────

/** Section metadata. Order here is the order a settings UI should render. */
export const SETTINGS_GROUPS = [
  { key: 'pricing',     label: 'Price book',        help: 'Default rates offered by the quote and invoice builders.' },
  { key: 'tax',         label: 'Tax',               help: 'How tax is calculated on new quotes and invoices.' },
  { key: 'crewPay',     label: 'Crew pay',          help: "What each crew member earns on a job's total." },
  { key: 'salesPay',    label: 'Sales commission',  help: 'What a salesperson earns, by how the deal came in.' },
  { key: 'contractors', label: 'Contractor splits', help: 'The share of a contractor sub-job that is yours.' },
  { key: 'cadence',     label: 'Follow-up timing',  help: 'When the app starts nudging you about a lead or a regular.' },
  { key: 'business',    label: 'Business',          help: 'Who the business is — the name, contact details and place every customer-facing document and message reads.' },
  // Texts. One row today — whether an inbound reply is also forwarded to the
  // owner's phone — and it is its own group rather than a lodger in
  // 'business' because it is a COST switch, not an identity field, and the
  // usage figures the same panel renders belong beside it.
  { key: 'comms',       label: 'Texts',             help: 'What the app does when a customer texts back, and what it has cost this month.' },
  // Deliberately LAST and deliberately its own section. The trade rows change
  // WORDS on the operator's own screens; every group above changes money or
  // changes what a customer receives. Mixing them would put "what you call a
  // crew member" beside "where customers send money", which is the wrong
  // ranking of consequence in a screen people skim.
  { key: 'trade',       label: 'Your trade',        help: 'What your business does, and the words your screens use for it. Nothing here changes a price, a payout, or a document you have already sent.' }
];

/**
 * Scalar tunables — one value each, fixed path.
 * The business identity block (name, phone, e-transfer, coordinates, …) is
 * merged in from business.js's BUSINESS_SETTINGS_SPECS below, so the exported
 * SETTINGS_SPECS is the COMPLETE scalar manifest.
 * @type {ReadonlyArray<object>}
 */
const CORE_SPECS = Object.freeze([
  {
    path: 'tax.hstRate',
    label: 'HST rate',
    help: 'Tax added to new quotes and invoices. Ontario HST is 13%.',
    kind: 'percent', min: 0, max: 0.5,
    default: 0.13,
    group: 'tax',
    sensitivity: 'money',
    affects: 'New invoice and quote totals, and the tax line on customer-facing documents.',
    frozenBy: 'invoice.grand / invoice.hst (stamped at issue time)',
    retroRisk: 'partial',
    retroNote: 'Issued invoices keep the tax they were stamped with. Legacy invoices with no `grand` stamped fall back to total × rate, so their amount due WILL move.',
    conflictsWith: null
  },
  {
    path: 'tax.includeHstByDefault',
    label: 'Add tax by default',
    help: 'Whether a new quote or invoice starts with tax switched on. You can still turn it off per document.',
    kind: 'toggle', min: null, max: null,
    default: true,
    group: 'tax',
    sensitivity: 'money',
    affects: 'The starting state of the tax toggle on new documents only.',
    frozenBy: 'invoice.includeHst (stored per document)',
    retroRisk: 'none',
    retroNote: 'Every existing document carries its own includeHst flag.',
    conflictsWith: null
  },
  {
    path: 'pay.defaultCleanerPct',
    label: 'Default crew rate',
    help: "Used for anyone who doesn't have their own rate set — a new hire, or a name typed straight onto a job.",
    kind: 'percent', min: 0, max: 1,
    default: 0.30,
    group: 'crewPay',
    sensitivity: 'money',
    affects: 'Payout for any job assigned to a crew member with no rate of their own.',
    frozenBy: 'job.cleanerPayout (stamped when the job is marked done)',
    retroRisk: 'partial',
    retroNote: 'Completed jobs keep their stamped payout. Legacy jobs with no stamp read this live.',
    conflictsWith: null
  },
  {
    path: 'thresholds.staleLeadDays',
    // Labels double as the subject of the validation message ("X must be…"),
    // so they are noun phrases, not sentence fragments. The conversational
    // phrasing lives in `help`, where it reads as guidance.
    label: 'Lead cooling window',
    help: 'A lead with no contact for this many days gets flagged as cooling.',
    kind: 'days', min: 1, max: 365,
    default: STALE_LEAD_DAYS,
    group: 'cadence',
    sensitivity: 'ops',
    affects: 'The cooling-lead flag on the dashboard and the chase queue.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Display-only — no money is derived from it.',
    conflictsWith: null
  },
  {
    path: 'thresholds.overdueMinDays',
    label: 'Overdue grace period',
    help: 'A regular client is never called overdue inside this many days of their last clean, no matter how often they normally book.',
    kind: 'days', min: 1, max: 365,
    default: OVERDUE_MIN_DAYS,
    group: 'cadence',
    sensitivity: 'ops',
    affects: 'The overdue pill on a client, and the overdue-regulars radar on the dashboard.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Display-only — no money is derived from it.',
    conflictsWith: null
  },
  {
    path: 'thresholds.overdueCadenceMultiplier',
    label: 'Overdue threshold',
    help: 'A regular is overdue once this much of their usual gap has passed — 1.25 means a quarter longer than normal.',
    kind: 'multiplier', min: 1, max: 4,
    default: OVERDUE_CADENCE_MULTIPLIER,
    group: 'cadence',
    sensitivity: 'ops',
    affects: 'The overdue pill on a client, and the overdue-regulars radar on the dashboard.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Display-only — no money is derived from it.',
    conflictsWith: null
  },
  {
    path: 'thresholds.maxPlausibleGapDays',
    label: 'Longest plausible gap',
    help: 'When working out how often a client books, gaps longer than this are treated as a break in the relationship, not a cadence.',
    kind: 'days', min: 30, max: 3650,
    default: MAX_PLAUSIBLE_GAP_DAYS,
    group: 'cadence',
    sensitivity: 'ops',
    affects: 'The average-gap figure behind every overdue calculation.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Display-only — no money is derived from it.',
    conflictsWith: null
  },
  {
    path: 'business.reviewUrl',
    label: 'Google review link',
    help: 'The link customers are sent when you ask for a review. Copy it from your Google Business profile.',
    kind: 'url', min: null, max: null,
    default: REVIEW_URL,
    group: 'business',
    sensitivity: 'ops',
    affects: 'The review ask on an invoice, the review campaign, and the auto-reply to a happy customer.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Only affects messages sent from now on.',
    conflictsWith: null,
    // ── HOUSE-ONLY, and it was the one customer-facing row that was not ──────
    // REVIEW_URL is a live https://share.google/… link that resolves to
    // Collingwood Window Cleaning's Google Business profile. Served to a tenant
    // it does not merely look wrong — it sends that tenant's happy customer to
    // rate ANOTHER COMPANY, and the star lands on Sam's listing.
    //
    // Every other row of that kind is guarded because it lives in
    // BUSINESS_SETTINGS_SPECS, where `houseOnly` is derived from
    // CUSTOMER_FACING_KEYS. This row predates that block (see the note at the
    // top of business.js: `business.reviewUrl` was ALREADY a manifest entry
    // when the identity split was written) and sits in CORE_SPECS, so it was
    // outside the derivation and nothing withheld it. The severity is the same
    // as `website` — brand, customer-facing — so the answer is the same flag,
    // and `reviewUrl()` below blanks to match, exactly as business.js's
    // customerFacingField() does for the rest.
    houseOnly: true
  },
  {
    // ── THE COST SWITCH THAT WAS ENV-ONLY ────────────────────────────────
    // `functions/index.js` twilioInbound forwards every inbound customer text
    // to the owner's own phone as a second SMS. That is a real per-message
    // charge on the tenant's Twilio account, and until now the only way to
    // turn it off was `FORWARD_INBOUND=0` in the function's environment — a
    // redeploy, by whoever has the console, which is not a control the owner
    // of a white-labelled workspace has at all.
    //
    // The server reads `data.settings.forwardInbound` (top level, not nested:
    // that is the shape the function destructures) and treats anything but an
    // explicit `false` as on, so an unset workspace — every workspace today —
    // behaves exactly as it does now. The env var still wins as a kill switch.
    //
    // NOT A COVENANT CONCERN: this changes whether the OWNER gets a copy. The
    // customer's message lands in Comms either way, and nothing here sends
    // anything to a customer.
    path: 'forwardInbound',
    label: 'Text me each reply',
    help: 'Sends a copy of every customer reply to your own phone as a text. Turn it off to stop paying for the second message; every reply still lands in Comms either way.',
    kind: 'toggle', min: null, max: null,
    default: true,
    group: 'comms',
    sensitivity: 'ops',
    affects: 'Whether an inbound customer text is also forwarded to the owner phone. Comms is unaffected.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Only affects replies that arrive from now on.',
    conflictsWith: 'FORWARD_INBOUND in the function environment, which still wins as a kill switch'
  }
]);

// ═══════════════════════════════════════════════════════════════════════════
// PROMOTION — how a seam module's spec block becomes a real manifest row
//
// Three leaf modules describe their own tunables in this file's entry shape:
// business.js (identity), trades.js (trade + vocabulary) and
// workspace.svelte.js (the account). They live NEXT TO THEIR RESOLVERS on
// purpose — a spec that drifts from the function that reads it is the whole
// failure this layer exists to prevent — and they are merged here.
//
// Each one may declare `needsKind: '<real kind>'` beside `kind: 'text'`,
// meaning "this is not free text, but SETTING_KINDS had no kind for it when I
// was written". Every one of those kinds exists now, so promotion swaps the
// placeholder for the real kind and drops the placeholder field.
//
// THE RULE THAT MAKES PROMOTION SAFE, and the only one worth memorising:
// THE KIND A SPEC IS PROMOTED TO MUST RUN THE SAME COERCER ITS RESOLVER RUNS.
// `business.website` moves text→host because website() reads through
// coerceHost; `trade.vocabulary.*` moves text→word because trades.js's word()
// reads through coerceWord (32 chars, not coerceText's 200). Get this wrong
// and the settings screen reports a value as saved that the documents throw
// away — worse than having no field at all, because it is invisible.
// ═══════════════════════════════════════════════════════════════════════════

/** `needsKind` value → the SETTING_KIND it means. `geo` resolves per-path. */
const KIND_PROMOTIONS = {
  phone: 'phone',
  email: 'email',
  timezone: 'timezone',
  minutes: 'minutes',
  choice: 'choice',
  // workspace.svelte.js says `enum`, trades.js says `choice`. Same kind, two
  // vocabularies, and it is cheaper to accept both here than to edit a file
  // this wave does not own for a synonym.
  enum: 'choice'
};

/**
 * Paths whose kind is decided by the path rather than by a `needsKind`.
 * Each one is a spec that shipped as `text` while its RESOLVER was already
 * running something stricter.
 */
const KIND_BY_PATH = {
  'business.website': 'host',
  'business.latitude': 'latitude',
  'business.longitude': 'longitude',
  'trade.vocabulary.worker': 'word',
  'trade.vocabulary.workerPlural': 'word',
  'trade.vocabulary.job': 'word',
  'trade.vocabulary.jobPlural': 'word',
  'trade.vocabulary.serviceTitle': 'word'
};

// ═══════════════════════════════════════════════════════════════════════════
// SUPERSESSION — two modules grew the same setting, and only one may ship
//
// `trade.key` (trades.js) and `workspace.trade` (workspace.svelte.js) are the
// SAME QUESTION — "what does this business do?" — with two storage paths, two
// resolvers and two option lists that do not even agree on their last entry
// ('general' vs 'other'). Merging both would put two identically-labelled "Your
// trade" pickers on one screen, writing two documents, and the answer to "what
// trade is this workspace" would depend on which row the operator happened to
// touch. That is the `cwc/crewPcts` divergence being re-created on purpose, and
// that one is still costing this codebase a comment block and a detector.
//
// `trade.key` wins, on evidence rather than taste:
//   • trades.js's resolvers have ELEVEN live consumers today (workerNoun in six
//     components, serviceTitleLabel in store.svelte.js's write path, recurring
//     .js, Calendar). workspace.svelte.js has ZERO — its own consumer map says
//     "NOTHING READS IT YET".
//   • trades.js carries the vocabulary, the per-trade service packs, the
//     durations and the units. workspace.svelte.js carries a label and a
//     seven-word vocab map nothing consumes.
//
// The loser is DROPPED HERE rather than deleted THERE because workspace
// .svelte.js is not this wave's file. It is dropped LOUDLY: the row is reported
// by `supersededSettings()` and a DEV console line names it at import.
//
// THE COST OF DOING IT IN CODE RATHER THAN IN A COMMENT: the import at the top
// of this file keeps workspace.svelte.js's `TRADES` table alive in the admin
// trades chunk (~3 kB, not on the customer-facing public chunk — measured). A
// comment would be free and would rot, which this codebase has already paid
// for once: business.js's CONSUMER MAP went stale in the expensive direction
// and sent an engineer to redo finished work. Three kilobytes for an assertion
// that runs is the right trade until step 4 below deletes both.
//
// ─── THE EXACT INSTRUCTION FOR THE WORKSPACE WAVE ──────────────────────────
// In v2/src/lib/workspace.svelte.js:
//   1. DELETE the `WORKSPACE_SETTINGS_SPECS` export (currently :833-856) and
//      the SETTINGS MANIFEST ADDENDUM comment block above it.
//   2. CHANGE `trade()` (:647) to stop reading `workspace.trade`. Either make
//      it delegate — `tradeById(tradeKeyFromTrades())` via an installed reader,
//      keeping this module a leaf — or delete it and have the two callers
//      (`tradeInfo`, `tradeLabel`) read trades.js. Do NOT leave it reading a
//      path that nothing writes; a resolver whose setting has no editor is a
//      resolver that always returns its default, which is a lie by omission.
//   3. If `TRADES` (:159) survives, reconcile its ids against trades.js
//      TRADE_KEYS. They differ by one today ('other' vs 'general') and a trade
//      picker that can store an id the other module's resolver rejects is the
//      free-text-box bug wearing a select element.
//   Then delete the entry below and the import at the top of this file.
// ═══════════════════════════════════════════════════════════════════════════

const SUPERSEDED_SPEC_PATHS = Object.freeze({
  'workspace.trade': Object.freeze({
    supersededBy: 'trade.key',
    why: 'The same setting exists at trade.key in trades.js, which has eleven live consumers; workspace.svelte.js has none. Two editors for one fact is the cwc/crewPcts divergence again.'
  })
});

/**
 * Turn one seam-module entry into a manifest row: resolve its kind, drop the
 * placeholder, and normalise its option list (so `{key,name}` and
 * `{value,label}` producers both arrive here in one shape).
 */
function promoteSpec(entry) {
  const { needsKind, ...spec } = entry;
  const kind =
    KIND_BY_PATH[spec.path] ||
    (needsKind ? KIND_PROMOTIONS[needsKind] : null) ||
    spec.kind;
  const out = { ...spec, kind };
  if (spec.options !== undefined) out.options = Object.freeze(normalizeOptions(spec.options));
  return Object.freeze(out);
}

/** Every seam block, promoted, with superseded rows removed. */
function mergeSeamSpecs(...blocks) {
  const out = [];
  for (const block of blocks) {
    for (const entry of (block || [])) {
      if (SUPERSEDED_SPEC_PATHS[entry.path]) continue;
      out.push(promoteSpec(entry));
    }
  }
  return out;
}

/**
 * Rows a seam module exported that this manifest deliberately does not ship,
 * and why. Exported so the reason is inspectable at runtime and assertable in a
 * test, instead of being a comment somebody has to find.
 */
export function supersededSettings() {
  return Object.freeze(Object.entries(SUPERSEDED_SPEC_PATHS).map(([path, info]) =>
    Object.freeze({ path, ...info })));
}

/**
 * The complete scalar manifest: core tunables plus every promoted seam block.
 * `business.*`, `trade.*` and `workspace.*` paths are first-class here —
 * validation, saveSetting, audit log, isOverridden and reset-to-default all
 * apply. (`business.reviewUrl` lives in CORE_SPECS and is NOT duplicated in the
 * promoted block; the DEV guard below asserts path uniqueness.)
 * @type {ReadonlyArray<object>}
 */
export const SETTINGS_SPECS = Object.freeze(
  [...CORE_SPECS, ...mergeSeamSpecs(BUSINESS_SETTINGS_SPECS, TRADE_SETTINGS_SPECS, WORKSPACE_SETTINGS_SPECS)]
);

// ═══════════════════════════════════════════════════════════════════════════
// SETTINGS.SVELTE INSTRUCTION — the picker this manifest is now asking for
//
// routes/Settings.svelte is not this wave's file. It renders every non-toggle
// row as, in effect:
//
//   <input type={spec.input === 'number' ? 'text' : spec.input} … />
//
// which is correct for eleven of the fifteen kinds and merely ADEQUATE for the
// four new ones. Adequate, not broken, and the distinction is deliberate: a
// `choice` ships `input: 'text'`, so today the trade row renders as a text box
// whose contents are validated against the closed option list — an off-list
// value fails validateSetting(), the error names the legal options, and the
// Save button (already gated on `st.ok`) stays disabled. Nothing can be saved
// that the resolver would reject. It is just a worse way to pick from ten
// things than a list of ten things.
//
// THE EDIT, inside the `{:else}` branch beside the existing `<input>`:
//
//   {#if spec.control === 'select'}
//     <select
//       class="in"
//       value={draftOrValue(spec)}
//       onchange={(e) => setDraft(spec.path, e.currentTarget.value)}
//     >
//       {#each spec.options as o (o.value)}
//         <option value={o.value}>{o.label}</option>
//       {/each}
//       <!-- A stored value that is no longer on the list must stay selectable,
//            or the row silently rewrites the operator's answer on first render. -->
//       {#if spec.value && !spec.options.some(o => o.value === spec.value)}
//         <option value={spec.value}>{spec.value}</option>
//       {/if}
//     </select>
//     <!-- `closed: false` (timezone) means the list is a shortlist, not the
//          rule. Those rows need the select AND a text box, or an operator in
//          Europe/Lisbon cannot answer. `closed: true` (choice) needs only the
//          select. -->
//   {:else}
//     …the existing <input>…
//   {/if}
//
// TWO MORE ROW STATES THIS MANIFEST NOW REPORTS, both one line of copy:
//   spec.pending          a string when the row saves but nothing reads it yet.
//                         Render it as a quiet note under the field. Do NOT
//                         disable the control — the value goes live the moment
//                         the consumer lands, and making the operator come back
//                         is worse than letting them answer early.
//   row.isHouseWithheld   true when the row is blank because its compiled
//                         default is ANOTHER company's real value and this is
//                         not their install. This is the empty state that
//                         replaces "pay Sam" — it deserves a real prompt
//                         ("We can't answer this for you — it goes on every
//                         invoice"), not a dash.
//
// CARBON: a <select> takes the same `.in` field treatment as an <input> —
// hairline, --bg-1 fill, no accent border until focus. No new tokens needed.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Collections — families of tunables with one entry per member (per crew
 * member, per service, per contractor). Members come from the compiled table
 * PLUS anything live in the data PLUS any override already saved, so a crew
 * member hired after this shipped still gets a row.
 *
 * `pattern` uses `*` for a member segment. `specFor(keys)` builds a full spec.
 * @type {ReadonlyArray<object>}
 */
export const SETTINGS_COLLECTIONS = Object.freeze([
  {
    key: 'catalogRates',
    pattern: 'pricing.catalog.*.rate',
    group: 'pricing',
    label: 'Service rates',
    help: 'The rate that fills in when you tap a service in the quote or invoice builder.',
    members: catalogMembers,
    specFor: ([itemKey]) => {
      const item = CATALOG.find(c => c.key === itemKey);
      return {
        path: `pricing.catalog.${itemKey}.rate`,
        label: item?.label || itemKey,
        help: item?.unit ? `Rate ${item.unit}.` : 'Default rate for this service.',
        kind: 'money', min: 0, max: 100_000,
        default: item ? Number(item.rate) || 0 : 0,
        group: 'pricing',
        sensitivity: 'money',
        affects: 'The price that fills in for this service on NEW quote and invoice lines.',
        frozenBy: 'the rate stored on each existing line item',
        retroRisk: 'none',
        retroNote: 'Every quote and invoice line stores its own rate, so past documents never move.',
        conflictsWith: null,
        collection: 'catalogRates',
        itemKey,
        // NOT `unit` — that field carries the kind's display unit ('$'). This
        // is the rate qualifier the price book shows beside it.
        rateUnit: item?.unit || null,
        known: !!item
      };
    }
  },
  {
    key: 'cleanerPct',
    pattern: 'pay.cleanerPct.*',
    group: 'crewPay',
    label: 'Crew rates',
    help: "Each person's share of a job's total.",
    members: cleanerMembers,
    specFor: ([itemKey]) => ({
      path: `pay.cleanerPct.${itemKey}`,
      label: titleCase(itemKey),
      help: `Share of a job's total paid to ${titleCase(itemKey)}.`,
      kind: 'percent', min: 0, max: 1,
      default: CLEANER_PCT[itemKey] != null ? CLEANER_PCT[itemKey] : defaultCleanerPct(),
      group: 'crewPay',
      sensitivity: 'money',
      affects: 'What this person earns on jobs from now on, and the rate shown on their crew page.',
      frozenBy: 'job.cleanerPayout + job.cleanerPctApplied (stamped when the job is marked done)',
      retroRisk: 'partial',
      retroNote: 'Completed jobs keep their stamped payout. Legacy jobs with no stamp — and jobs the old app stamped at 100%, which are deliberately recomputed — read this rate live.',
      conflictsWith: 'cwc/crewPcts (the legacy app\'s crew editor writes the same number to a different document)',
      collection: 'cleanerPct',
      itemKey,
      known: CLEANER_PCT[itemKey] != null
    })
  },
  {
    key: 'salesPct',
    pattern: 'pay.salesPct.*.*',
    group: 'salesPay',
    label: 'Commission rates',
    help: 'Commission by salesperson and by how the deal came in.',
    members: salesMembers,
    specFor: ([person, channel]) => ({
      path: `pay.salesPct.${person}.${channel}`,
      label: `${titleCase(person)} · ${channelLabel(channel)}`,
      help: channel === 'online'
        ? 'Commission on a warm lead that came in through the website.'
        : channel === 'direct'
          ? 'Commission on a deal they went out and closed themselves.'
          : `Commission on ${channel} deals.`,
      kind: 'percent', min: 0, max: 1,
      default: SALES_PCT[person]?.[channel] != null ? SALES_PCT[person][channel] : 0,
      group: 'salesPay',
      sensitivity: 'money',
      affects: 'Commission on jobs sold from now on through this channel.',
      frozenBy: 'job.salesCommissionApplied (stamped at done-time, but only when the commission was already non-zero)',
      retroRisk: 'partial',
      retroNote: 'A job that was attributed to a salesperson AFTER it was completed has no stamped commission and reads this rate live.',
      conflictsWith: 'cwc/crewPcts (the legacy app stores Ian\'s pctDirect / pctOnline there)',
      collection: 'salesPct',
      itemKey: `${person}.${channel}`,
      known: SALES_PCT[person]?.[channel] != null
    })
  },
  {
    key: 'contractorOwnerPct',
    pattern: 'pay.contractorOwnerPct.*',
    group: 'contractors',
    label: 'Contractor splits',
    help: 'The share of each contractor sub-job that lands in the business.',
    members: contractorMembers,
    specFor: ([itemKey]) => ({
      path: `pay.contractorOwnerPct.${itemKey}`,
      label: titleCase(itemKey),
      help: `Share of each ${titleCase(itemKey)} sub-job that counts as your revenue. The rest is their margin.`,
      kind: 'percent', min: 0, max: 1,
      default: CONTRACTOR_OWNER_PCT[itemKey] != null ? CONTRACTOR_OWNER_PCT[itemKey] : 1,
      group: 'contractors',
      sensitivity: 'money',
      affects: 'Revenue and profit on every contractor sub-job — past and future.',
      frozenBy: null,
      retroRisk: 'total',
      retroNote: 'NOT frozen anywhere. This percentage is recomputed live on every read, so changing it rewrites revenue and profit for every job ever done for this contractor. Warn loudly before saving, and consider stamping a contractorPctApplied on the job first.',
      conflictsWith: null,
      collection: 'contractorOwnerPct',
      itemKey,
      known: CONTRACTOR_OWNER_PCT[itemKey] != null
    })
  }
]);

// ── Member discovery ───────────────────────────────────────────────────────
// Each returns the member keys for a collection: compiled table ∪ live data ∪
// keys already overridden (so a stale override is always visible and
// resettable, never orphaned somewhere the UI can't reach it).

function catalogMembers() {
  return unionKeys(CATALOG.map(c => c.key), overrideKeys('pricing.catalog'));
}

function cleanerMembers() {
  const live = (store.cleaners || [])
    .map(c => normCleaner(c?.name))
    .filter(Boolean);
  return unionKeys(Object.keys(CLEANER_PCT), live, overrideKeys('pay.cleanerPct'));
}

function contractorMembers() {
  return unionKeys(Object.keys(CONTRACTOR_OWNER_PCT), overrideKeys('pay.contractorOwnerPct'));
}

/** Sales members are two-deep: [person, channel] pairs. */
function salesMembers() {
  const out = [];
  const seen = new Set();
  const add = (person, channel) => {
    const p = String(person || '').toLowerCase().trim();
    const c = String(channel || '').toLowerCase().trim();
    if (!p || !c || !SEGMENT_RE.test(p) || !SEGMENT_RE.test(c)) return;
    const sig = `${p}.${c}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push([p, c]);
  };
  for (const person of Object.keys(SALES_PCT)) {
    for (const channel of Object.keys(SALES_PCT[person] || {})) add(person, channel);
  }
  const saved = getPath(settingsDoc(), 'pay.salesPct');
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    for (const person of Object.keys(saved)) {
      const chans = saved[person];
      if (!chans || typeof chans !== 'object' || Array.isArray(chans)) continue;
      for (const channel of Object.keys(chans)) add(person, channel);
    }
  }
  return out;
}

/** Keys of the override map at `path`, filtered to safe segments. */
function overrideKeys(path) {
  const node = getPath(settingsDoc(), path);
  if (!node || typeof node !== 'object' || Array.isArray(node)) return [];
  return Object.keys(node).filter(k => !RESERVED_KEYS.has(k) && SEGMENT_RE.test(k));
}

function unionKeys(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const raw of (list || [])) {
      const k = String(raw || '').toLowerCase().trim();
      if (!k || seen.has(k) || RESERVED_KEYS.has(k) || !SEGMENT_RE.test(k)) continue;
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

function titleCase(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function channelLabel(channel) {
  if (channel === 'online') return 'Web lead';
  if (channel === 'direct') return 'Direct close';
  return titleCase(channel);
}

// ── Spec lookup ────────────────────────────────────────────────────────────

function matchPattern(pattern, path) {
  const pp = splitPath(pattern);
  const ap = splitPath(path);
  if (pp.length !== ap.length) return null;
  const caps = [];
  for (let i = 0; i < pp.length; i++) {
    if (pp[i] === '*') {
      if (!SEGMENT_RE.test(ap[i])) return null;
      caps.push(ap[i]);
    } else if (pp[i] !== ap[i]) {
      return null;
    }
  }
  return caps;
}

const SPEC_BY_PATH = new Map(SETTINGS_SPECS.map(s => [s.path, s]));

// ═══════════════════════════════════════════════════════════════════════════
// WITHHELD ON THE HOUSE BUILD — the OFFER, not the spec
//
// `trade.key` and the six vocabulary/duration rows beside it are a genuine
// tenant need. Picking your trade is the FIRST REAL THING a roofer does on a
// white-label install, and it is what turns "cleaner" into "technician" and
// "Window Cleaning" into "Roof Repair" everywhere at once. The specs stay.
//
// On the HOUSE build the same row is a one-tap "rename my whole app" control
// that nobody asked for. Sam's crew of six run their working day on this
// screen; `trade.key` changes the worker noun in six components, the service
// title store.svelte.js WRITES INTO NEW FIRESTORE ROWS, the conditions label
// and the default booking length. Behaviour is identical today only because
// nothing has ever been written to it — that is luck, not a design.
//
// So: the manifest keeps every trade spec (SETTINGS_SPECS is still the complete
// scalar manifest, the DEV guard still validates all seven rows, and a tenant
// build offers all seven), and only the OFFER is withheld here.
//
// ─── WHY CALL TIME, NOT THE ARRAY LITERAL ──────────────────────────────────
// SETTINGS_SPECS is frozen at module scope. `isHouseBuild()` is a RUNTIME
// question whose answer changes inside a single process — business.js exposes
// an installable `houseBuild` reader, settings-identity.test.mjs flips it to
// exercise the tenant branch in the same import, and onboarding will do the
// same. A gate evaluated once at import is correct for whichever branch ran
// first and silently wrong for the other. Everything below asks per call.
//
// ─── WHY THE WRITE PATH TOO, NOT JUST THE RENDER ───────────────────────────
// A hidden control with an open write path is the shape of gate that gets
// bypassed: a stale settings deep-link, a console call, a component that still
// remembers the path. `manifestFor()` is the ONE door every write goes through
// — saveSetting(), resetSetting(), validateSetting() and isOverridden() all
// resolve their spec there — so withholding the spec there closes all four in
// one place, and a withheld path is refused with the same "Unknown setting"
// a typo gets.
//
// `rawOverride()` is gated for the same reason pointed the other way. It is the
// reader trades.js was handed at the bottom of this file, so gating it means a
// value hand-written into Firestore, restored from a backup, or left behind by
// a future migration still cannot re-word the house's app. Unwritable AND
// unread is the only version of this that does not depend on nobody trying.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Path prefixes whose rows exist for TENANTS and are withheld from the house.
 * A prefix, not a list, because `trade.vocabulary.*` is the same decision as
 * `trade.key` and a row added to trades.js later is the same decision again.
 */
const TENANT_ONLY_PREFIXES = Object.freeze(['trade.']);

function isTenantOnlyPath(path) {
  const p = String(path || '');
  return TENANT_ONLY_PREFIXES.some(prefix => p.startsWith(prefix));
}

/**
 * False when `path` is a real tunable that THIS BUILD does not offer.
 * Asked on every render and every write — see the block above for why.
 */
function isOfferedPath(path) {
  return !(isTenantOnlyPath(path) && isHouseBuild());
}

/**
 * Rows this BUILD does not offer, and why. Empty on a tenant build.
 *
 * Exported for the same reason `supersededSettings()` is: a row that silently
 * disappears is indistinguishable from a row somebody deleted by accident. This
 * makes the withholding inspectable at runtime and assertable in a test.
 *
 * @returns {ReadonlyArray<{path:string,label:string,reason:string}>}
 */
export function withheldSettings() {
  const out = [];
  for (const spec of SETTINGS_SPECS) {
    if (isOfferedPath(spec.path)) continue;
    out.push(Object.freeze({
      path: spec.path,
      label: spec.label,
      reason: 'Withheld on the house build. This row re-words the whole app — the worker noun, the service title written onto new rows, the default booking length — and the house’s words are its business. A tenant build offers it.'
    }));
  }
  return Object.freeze(out);
}

/**
 * The spec for a path, or null if the path is not a tunable.
 *
 * Works for collection members that are not currently expanded (a crew member
 * hired today, a contractor added later), so saveSetting can validate a path
 * the manifest has never listed.
 *
 * Also returns null for a path this BUILD withholds — see WITHHELD ON THE HOUSE
 * BUILD above. That is what closes the write path: every caller that can change
 * a stored value resolves its spec here first.
 */
export function manifestFor(path) {
  if (!isValidSettingPath(path)) return null;
  if (!isOfferedPath(path)) return null;
  const exact = SPEC_BY_PATH.get(String(path));
  if (exact) return normalizeSpec(exact);
  for (const col of SETTINGS_COLLECTIONS) {
    const caps = matchPattern(col.pattern, path);
    if (caps) return normalizeSpec(col.specFor(caps));
  }
  return null;
}

/**
 * Tunables whose RESOLVER EXISTS but whose CONSUMERS DO NOT — so saving one
 * changes nothing until a file this wave does not own is edited.
 *
 * A row like that is not a lie as long as it says so. Left unmarked it is
 * exactly the failure this layer exists to prevent: the operator sets their
 * time zone, the screen says saved, and every date in the app carries on
 * reading the device's zone with nobody told.
 *
 * NOT A BLOCK, deliberately. The stored value is harmless while unread and
 * becomes live the instant the consumer lands — and refusing the write would
 * mean the operator has to come back and do it again later. A UI should render
 * this as a quiet note on the row, not as a disabled control.
 *
 * @returns {string|null} the reason, or null when the row is fully live
 */
function pendingFor(path) {
  const p = String(path || '');
  if (p === 'business.timeZone') {
    return 'Saved, but nothing reads it yet — the calendar still uses each phone’s own time zone. See the routing instruction on timeZone() in business.js.';
  }
  if (p.startsWith('trade.') && !tradeResolverStatus().installed) {
    // Should never fire: this module installs the reader at import (see
    // INSTALLING THE TRADE READER above). If it does, something imported this
    // file in a way that skipped module evaluation, and the honest thing is to
    // say the row is inert rather than let it look live.
    return 'Saved, but the trade reader is not installed in this build, so nothing reads it.';
  }
  return null;
}

/** Fill in the optional fields so every consumer sees the same shape. */
function normalizeSpec(spec) {
  const kind = SETTING_KINDS[spec.kind] ? spec.kind : 'text';
  const k = SETTING_KINDS[kind];
  return {
    collection: null,
    itemKey: null,
    unit: k.unit,
    known: true,
    conflictsWith: null,
    ...spec,
    kind,
    input: k.input,
    step: k.step,
    displayScale: k.displayScale,
    precision: k.precision,
    // The richer widget a picker-aware renderer should build instead of an
    // <input>. null for every kind that really is just a box.
    control: k.control || null,
    // True when `options` is the complete set of legal values (choice), false
    // when it is a shortlist and the coercer is the real boundary (timezone).
    closed: k.closed === true,
    // Always an array — [] for kinds that have no list. One shape for every
    // consumer beats a null check at every call site.
    options: Object.freeze(normalizeOptions(spec.options)),
    // See business.js CUSTOMER_FACING_KEYS: true when `default` is the HOUSE'S
    // own live value and is therefore withheld from every other install.
    houseOnly: spec.houseOnly === true,
    pending: pendingFor(spec.path),
    groupLabel: SETTINGS_GROUPS.find(g => g.key === spec.group)?.label || spec.group
  };
}

/**
 * The default IN FORCE for this install.
 *
 * For a `houseOnly` row on a build that is not the house, the compiled literal
 * is NOT what an unset field resolves to — business.js `customerFacingField()`
 * returns '' there, so reporting the compiled value as the effective default
 * would have the settings screen showing another company's e-transfer address
 * while the documents (correctly) render a blank. Same answer, one place.
 */
function defaultFor(spec) {
  if (spec.houseOnly && !isHouseBuild()) return '';
  return spec.default;
}

/**
 * The FULL expanded manifest — every scalar plus every collection member —
 * with each entry's live state attached. This is what a settings UI iterates.
 *
 * Reads `store.settings`, so calling it inside a `$derived` keeps the rendered
 * list in sync with every save.
 *
 * Each row is a spec plus:
 *   value        the effective value right now (override if valid, else default)
 *   override     the raw stored override, or undefined
 *   isOverridden true when a valid override is in force
 *   isStale      true when an override exists but failed validation — the app
 *                is silently running on the default and the UI should say so
 */
export function settingsManifest() {
  const rows = [];
  for (const spec of SETTINGS_SPECS) {
    // The offer gate. A withheld row is not rendered, and settingsGroups()
    // already drops a group left empty — so the house's settings screen shows
    // exactly the sections it showed before the trade block was merged in.
    if (!isOfferedPath(spec.path)) continue;
    rows.push(withState(normalizeSpec(spec)));
  }
  for (const col of SETTINGS_COLLECTIONS) {
    for (const member of col.members()) {
      const caps = Array.isArray(member) ? member : [member];
      rows.push(withState(normalizeSpec(col.specFor(caps))));
    }
  }
  return rows;
}

/** settingsManifest() folded into SETTINGS_GROUPS order, empty groups dropped. */
export function settingsGroups() {
  const rows = settingsManifest();
  return SETTINGS_GROUPS
    .map(g => ({ ...g, items: rows.filter(r => r.group === g.key) }))
    .filter(g => g.items.length > 0);
}

function withState(spec) {
  const raw = getPath(settingsDoc(), spec.path);
  const coerced = coerceForSpec(spec, raw);
  const fallback = defaultFor(spec);
  return {
    ...spec,
    override: raw,
    // `default` ON A ROW MEANS "what you get if you clear this", NOT "what is
    // compiled in". They differ on exactly one axis — a houseOnly row on an
    // install that is not the house — and the difference is load-bearing:
    // routes/Settings.svelte prints `Default {formatSettingValue(spec,
    // spec.default)}` under every field, so leaving the compiled literal here
    // put "Default collingwoodwindows@gmail.com" on a tenant's settings screen
    // while their invoices (correctly) rendered a blank. Caught by running
    // fresh-workspace.test.mjs with VITE_FB_PROJECT_ID set to something else.
    // The compiled value is still reachable as `compiledDefault` for anything
    // that genuinely wants it; SETTINGS_SPECS itself is untouched, which is
    // what the DEV guard validates against.
    default: fallback,
    compiledDefault: spec.default,
    value: coerced == null ? fallback : coerced,
    isOverridden: coerced != null,
    isStale: raw !== undefined && raw !== null && coerced == null,
    // True when this row is BLANK because the compiled default belongs to
    // another company and this is not their install. The UI should read it as
    // "we cannot answer this for you" — an empty state with a prompt — never as
    // "the default is nothing".
    isHouseWithheld: coerced == null && spec.houseOnly === true && !isHouseBuild()
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Generic reads
// ───────────────────────────────────────────────────────────────────────────

/**
 * The effective value of any tunable: the owner's override when it is present
 * AND valid, otherwise the compiled default. Returns undefined for an unknown
 * path.
 */
export function effectiveValue(path) {
  const spec = manifestFor(path);
  if (!spec) return undefined;
  const v = coerceForSpec(spec, getPath(settingsDoc(), spec.path));
  return v == null ? defaultFor(spec) : v;
}

/**
 * The raw stored override at a path (undefined when never set).
 *
 * A path this build WITHHOLDS reads as unset even if a value exists in the
 * document. This is the reader trades.js was handed, so it is what makes the
 * house's vocabulary unchangeable rather than merely un-editable — see WITHHELD
 * ON THE HOUSE BUILD.
 */
export function rawOverride(path) {
  if (!isValidSettingPath(path)) return undefined;
  if (!isOfferedPath(path)) return undefined;
  return getPath(settingsDoc(), path);
}

// ═══════════════════════════════════════════════════════════════════════════
// INSTALLING THE TRADE READER
//
// main.js is the composition root and pushes readers into pay.js, catalog.js
// and business.js. It does NOT push one into trades.js, and until it does,
// every `settings.trade.*` value an operator saves is inert: `tradeKey()`,
// `workerNoun()` and `serviceTitleLabel()` all read through an uninstalled
// `_rawOverride` and return the compiled window-cleaning literals forever.
//
// Shipping a trade picker on top of that would be the free-text-box bug with
// better manners — the screen would say saved and the app would keep saying
// "cleaner". So the install happens HERE, at this module's evaluation, and it
// is safe for the same reasons main.js's own installs are:
//
//   TIMING IS IDENTICAL. main.js awaits `import('./lib/settings.svelte.js')`
//   inside installOwnerSettings(), which is awaited BEFORE mount(). Evaluating
//   this module IS that await, so this install lands in the same tick as
//   business.installBusinessResolvers() — before the first component is
//   constructed, which is the guarantee main.js's header says matters.
//
//   NO CYCLE. trades.js imports format.js and catalog.js and nothing else; it
//   cannot reach back here. store.svelte.js already imports trades.js, so the
//   module was in the graph before this line existed.
//
//   BYTE-IDENTICAL WHILE UNSET. `rawOverride('trade.key')` returns undefined
//   on a workspace with no `settings.trade` node — Sam's, and every workspace
//   that exists — so every trades.js resolver takes the DEFAULT_TRADE_KEY
//   branch it already took. Proved field by field in settings-identity
//   .test.mjs, not assumed.
//
//   IDEMPOTENT. installTradeResolvers() just assigns. If main.js later adds
//   the push (which is the better long-term home — see below), the second call
//   installs the same function and nothing changes.
//
// ─── INSTRUCTION FOR WHOEVER OWNS main.js ──────────────────────────────────
// Preferred end state: move this into installOwnerSettings(), beside the other
// three, and delete these lines. Add `import('./lib/trades.js')` to the
// Promise.all destructure and then:
//
//   // Trade: the words this crew uses for its own work, and the service list
//   // a new price book starts from. Leaf-module pattern, same as the rest.
//   trades.installTradeResolvers({ rawOverride: settings.rawOverride });
//
// and in the DEV block: `const tradeStatus = trades.tradeResolverStatus();`
// with the same INCOMPLETE console.error the other three get.
// ═══════════════════════════════════════════════════════════════════════════
installTradeResolvers({ rawOverride });

/** True when a VALID override is in force at this path. */
export function isOverridden(path) {
  const spec = manifestFor(path);
  if (!spec) return false;
  return coerceForSpec(spec, getPath(settingsDoc(), spec.path)) != null;
}

/**
 * Internal shorthand for the named resolvers: the validated override at a
 * path, or null. Bounds are the spec's if the path is a known tunable.
 */
function override(path) {
  const spec = manifestFor(path);
  if (!spec) return null;
  return coerceForSpec(spec, getPath(settingsDoc(), spec.path));
}

// ───────────────────────────────────────────────────────────────────────────
// RESOLVERS — the read-through accessors
//
// One per tunable. Each reads the override first and falls back to the exact
// compiled constant the app uses today, so with an empty settings map every
// one of these is byte-identical to current behaviour.
// ───────────────────────────────────────────────────────────────────────────

// ── Price book ─────────────────────────────────────────────────────────────

/**
 * Default rate for a catalog service key.
 * Falls back to the compiled CATALOG rate, then 0 for an unknown key.
 * @param {string} key e.g. 'wc-ext'
 * @returns {number} dollars
 */
export function catalogRate(key) {
  const k = String(key || '').toLowerCase().trim();
  if (!k) return 0;
  const ov = override(`pricing.catalog.${k}.rate`);
  if (ov != null) return ov;
  const item = CATALOG.find(c => c.key === k);
  return item ? Number(item.rate) || 0 : 0;
}

/**
 * The whole price book with the owner's rates applied — same shape and order
 * as CATALOG, so it is a drop-in replacement for it in the quote and invoice
 * builders.
 * @returns {Array<{key:string,label:string,rate:number,unit:string,icon:string}>}
 */
export function catalog() {
  return CATALOG.map(item => {
    const ov = override(`pricing.catalog.${item.key}.rate`);
    return ov == null ? item : { ...item, rate: ov };
  });
}

// ── Tax ────────────────────────────────────────────────────────────────────

/**
 * The tax rate as a fraction. Compiled default 0.13 (Ontario HST).
 *
 * The 13% is currently hard-coded in format.js invoiceTotals() and invoiceDue().
 * See the retro-shift note on `tax.hstRate` before wiring this in: issued
 * invoices are frozen by their stamped `grand`, but legacy invoices without one
 * are not.
 * @returns {number} 0..0.5
 */
export function hstRate() {
  const ov = override('tax.hstRate');
  return ov == null ? 0.13 : ov;
}

/** Whether a NEW quote/invoice starts with tax switched on. Default true. */
export function includeHstByDefault() {
  const ov = override('tax.includeHstByDefault');
  return ov == null ? true : ov;
}

// ── Business ───────────────────────────────────────────────────────────────

/**
 * The Google review link.
 *
 * The owner's link when they have set one. UNSET, the compiled REVIEW_URL is
 * served to the HOUSE ONLY — it is a live link to Collingwood Window Cleaning's
 * Google Business profile, and a tenant's happy customer following it would
 * leave their five stars on another company's listing. Same rule, same shape
 * and same blank as business.js's customerFacingField(); see the houseOnly note
 * on the `business.reviewUrl` spec.
 *
 * Every consumer already handles the blank: emailTemplates.paymentReceipt()
 * drops the whole review paragraph via `only(!!review, …)`, InvoicePublic
 * renders its review line under `{#if gReview}`, and smartParse's praise reply
 * trims to empty. business.js's identity() OMITS an empty token, so `{review}`
 * survives visibly into a draft — a hole the OPERATOR can see and fix, which is
 * the documented preferred failure over a link to the wrong company.
 */
export function reviewUrl() {
  const ov = override('business.reviewUrl');
  if (ov != null) return ov;
  return isHouseBuild() ? REVIEW_URL : '';
}

// ── Crew pay ───────────────────────────────────────────────────────────────

/** The rate used for a crew member who has no rate of their own. Default 0.30. */
export function defaultCleanerPct() {
  const ov = override('pay.defaultCleanerPct');
  return ov == null ? 0.30 : ov;
}

/**
 * Commission rate (0..1) for whoever DID the work on a job.
 *
 * Read-through replacement for pay.js pctForCleaner(). Identical behaviour on
 * an empty settings map, including the alias folding: normCleaner() collapses
 * 'Me (Owner)' / 'Me' / 'Owner' onto 'sam' exactly as pctForCleaner does, and
 * an unknown name still lands on the 0.30 fallback rather than reading as free
 * labour.
 *
 * @param {string} cleanerName Raw `job.cleaner`, any casing.
 * @returns {number} fraction of job.total
 */
export function cleanerPct(cleanerName) {
  const k = normCleaner(cleanerName);
  const ov = k ? override(`pay.cleanerPct.${k}`) : null;
  if (ov != null) return ov;
  // `!= null` and not `||` — Ian's compiled rate is 0 and must survive.
  if (CLEANER_PCT[k] != null) return CLEANER_PCT[k];
  return defaultCleanerPct();
}

/**
 * The merged crew rate table, override over compiled.
 * @returns {Record<string, number>}
 */
export function cleanerRateTable() {
  const out = { ...CLEANER_PCT };
  for (const key of cleanerMembers()) {
    const ov = override(`pay.cleanerPct.${key}`);
    if (ov != null) out[key] = ov;
    else if (out[key] == null) out[key] = defaultCleanerPct();
  }
  return out;
}

// ── Sales commission ───────────────────────────────────────────────────────

/**
 * Commission rate for a salesperson on a channel. 0 when none applies — safe
 * to multiply blindly.
 * @param {string} person  e.g. 'ian'
 * @param {string} channel 'online' | 'direct'
 */
export function salesPct(person, channel) {
  const p = String(person || '').toLowerCase().trim();
  const c = String(channel || '').toLowerCase().trim();
  if (!p || !c) return 0;
  const ov = override(`pay.salesPct.${p}.${c}`);
  if (ov != null) return ov;
  return SALES_PCT[p]?.[c] || 0;
}

/**
 * Commission rate for a job's `soldBy` value. Read-through replacement for
 * pay.js pctForSale().
 *
 * KEEPS THE STRICT ATTRIBUTION RULE: only a fully-qualified `<person>-<channel>`
 * value earns commission. A bare 'ian' stays at 0 — that strictness is load-
 * bearing (legacy jobs tagged 'ian' were silently paying the 40% direct rate).
 *
 * LIMITATION worth knowing before building the UI: salesAttribution() in pay.js
 * only recognises a person/channel that exists in the COMPILED SALES_PCT table.
 * So an override can change Ian's rates, but adding a brand-new salesperson
 * through settings alone will not attribute anything until salesAttribution is
 * taught to consult salesTable() below.
 */
export function salesPctFor(soldBy) {
  const a = salesAttribution(soldBy);
  if (!a) return 0;
  return salesPct(a.person, a.channel);
}

/**
 * The merged commission table, override over compiled.
 * @returns {Record<string, Record<string, number>>}
 */
export function salesTable() {
  const out = {};
  for (const person of Object.keys(SALES_PCT)) out[person] = { ...SALES_PCT[person] };
  for (const [person, channel] of salesMembers()) {
    const ov = override(`pay.salesPct.${person}.${channel}`);
    if (ov == null) continue;
    if (!out[person]) out[person] = {};
    out[person][channel] = ov;
  }
  return out;
}

// ── Contractor splits ──────────────────────────────────────────────────────

/**
 * The share of a contractor sub-job that is the owner's revenue.
 *
 * Returns null for an id that is not a known contractor — pay.js ownerRevenue()
 * branches on `!= null`, so null MUST mean "this is a normal job, use the full
 * total". Do not change it to 0 or 1.
 *
 * @param {string} contractorId e.g. 'dazzle'
 * @returns {number|null} 0..1, or null when not a contractor
 */
export function contractorOwnerPct(contractorId) {
  const k = String(contractorId || '').toLowerCase().trim();
  if (!k) return null;
  const ov = override(`pay.contractorOwnerPct.${k}`);
  if (ov != null) return ov;
  return CONTRACTOR_OWNER_PCT[k] != null ? CONTRACTOR_OWNER_PCT[k] : null;
}

/** The merged contractor take table, override over compiled. */
export function contractorTable() {
  const out = { ...CONTRACTOR_OWNER_PCT };
  for (const key of contractorMembers()) {
    const ov = override(`pay.contractorOwnerPct.${key}`);
    if (ov != null) out[key] = ov;
  }
  return out;
}

// ── Cadence + lead thresholds ──────────────────────────────────────────────

/** Days without contact before a lead is flagged as cooling. Default 7. */
export function staleLeadDays() {
  const ov = override('thresholds.staleLeadDays');
  return ov == null ? STALE_LEAD_DAYS : ov;
}

/** How many times the usual gap before a regular is overdue. Default 1.25. */
export function overdueCadenceMultiplier() {
  const ov = override('thresholds.overdueCadenceMultiplier');
  return ov == null ? OVERDUE_CADENCE_MULTIPLIER : ov;
}

/** Floor below which a regular is never called overdue. Default 14 days. */
export function overdueMinDays() {
  const ov = override('thresholds.overdueMinDays');
  return ov == null ? OVERDUE_MIN_DAYS : ov;
}

/** Gaps longer than this are discarded when averaging a client's cadence. */
export function maxPlausibleGapDays() {
  const ov = override('thresholds.maxPlausibleGapDays');
  return ov == null ? MAX_PLAUSIBLE_GAP_DAYS : ov;
}

/** All four cadence thresholds in one object, for passing into pure helpers. */
export function cadenceThresholds() {
  return {
    staleLeadDays: staleLeadDays(),
    overdueCadenceMultiplier: overdueCadenceMultiplier(),
    overdueMinDays: overdueMinDays(),
    maxPlausibleGapDays: maxPlausibleGapDays()
  };
}

// ── Texts ──────────────────────────────────────────────────────────────────

/**
 * Whether an inbound customer text is also forwarded to the owner's phone.
 *
 * READ BY THE SERVER, NOT BY THE CLIENT. `functions/index.js` twilioInbound is
 * the only thing that acts on this value; the resolver exists so the settings
 * screen, and anything else that wants to state the current behaviour, reads
 * it through the same coercion the manifest validates with rather than off
 * `store.settings` by hand.
 *
 * ANYTHING BUT AN EXPLICIT `false` IS ON — the same rule the function applies,
 * spelled the same way, so the two sides cannot disagree about what an absent
 * key means.
 *
 * @returns {boolean}
 */
export function forwardInbound() {
  return override('forwardInbound') !== false;
}

/**
 * The house's own tenant id, compiled in `functions/tenant.js:263`. Written
 * out rather than imported because that file is CommonJS inside the deployed
 * backend and this one ships in the browser bundle; `v2/scripts/settings
 * .test.mjs` reads both and fails when they drift.
 */
const LEGACY_TENANT_ID = 't_cwc0000000';

/**
 * WHICH TENANT'S METER TO READ — `usage/{tenantId}/…`.
 *
 * A MIRROR of `functions/tenant.js` (`tenantMarker()` at :301 and the
 * `marker || (isLegacy ? LEGACY_TENANT_ID : "")` line at :477), because the
 * meter documents are keyed by whatever the SERVER decided and a client that
 * guesses differently reads an empty document and reports zero traffic on a
 * busy month. Two copies of one rule, and this is the cheap side: the server's
 * copy is canonical and this one is the reader.
 *
 * '' — never a guess — when the workspace carries no marker and this is not
 * the house's own build. A settings screen renders "not measured" for that,
 * which is true: there is no document to read.
 *
 * @returns {string} the tenant id, or '' when it is not knowable here
 */
export function usageTenantId() {
  const raw = rawOverride('tenant.id');
  const id = typeof raw === 'string' ? raw.trim() : '';
  // functions/tenant.js TENANT_ID_RE (:269), mirrored exactly: `t_` plus ten
  // characters of the no-i/l/o/u alphabet. A minted id, never a name.
  if (/^t_[0-9abcdefghjkmnpqrstvwxyz]{10}$/.test(id)) return id;
  return isHouseBuild() ? LEGACY_TENANT_ID : '';
}

// ───────────────────────────────────────────────────────────────────────────
// WRITES
// ───────────────────────────────────────────────────────────────────────────

/**
 * Only the owner changes money. Firestore rules on this project are permissive,
 * so this client-side gate is the real one. isAdminView() is deliberately
 * false while an admin is "viewing as" a crew member — an impersonation session
 * must not be able to move a pay rate.
 */
function requireOwner() {
  if (!isAdminView()) {
    throw new Error('Only the owner can change settings.');
  }
}

/**
 * THE ONE SETTINGS WRITER.
 *
 * Every settings change in the app lands here: one path or a hundred, a
 * manifest tunable or a structural price-book key, a value or a `null` that
 * clears an override. Before this existed there were two writers — this
 * module's single-path `commit()` and a hand-rolled batch writer inside
 * routes/Settings.svelte that re-implemented the owner gate, the path guard,
 * the audit-entry shape and the cap. Two writers is how a settings map ends up
 * with two shapes; the batch one is deleted and its two call sites come
 * through here.
 *
 * WHAT A WRITE LOOKS LIKE:
 *
 *   { path, value, label?, from?, reason?, audit? }
 *
 *   path    a dotted settings path. Always checked with isValidSettingPath()
 *           so nothing from a UI can walk into Object.prototype.
 *   value   the new value in CANONICAL units, or `null` to clear the override.
 *   label   the audit row's human name. Defaults to the manifest label when
 *           the path is a tunable, and to the path itself when it is not.
 *   from    what it was, for the audit row. Defaults to the EFFECTIVE value
 *           (the number the business was actually running on) for a tunable,
 *           and to null otherwise.
 *   reason  a note on this row; falls back to the call-level `reason`.
 *   audit   set false to write without logging. ONE legitimate use, and it is
 *           not a loophole: routes/Settings.svelte rewrites `pricing.order` on
 *           every price-book commit so the stored list can never drift from
 *           what the page shows, and logging "the order changed" on a save
 *           where it did not would be a false entry in a record the owner
 *           reads to answer "what did I change".
 *
 * VALIDATION IS PER PATH, and deliberately in two tiers:
 *
 *   · A path with a MANIFEST ENTRY goes through validateSetting() — the same
 *     range check, coercion and cent-rounding a single save gets. There is no
 *     second validator anywhere; a second validator is how two surfaces start
 *     disagreeing about a price.
 *   · A STRUCTURAL path (`pricing.catalog.gutters.label`, `pricing.order`,
 *     `pricing` itself) has no manifest entry because it is not a tunable —
 *     it is the shape of the price book. Those pass through with the path
 *     guard as their only boundary, exactly as the batch writer did, and the
 *     caller owns their shape.
 *   · A `null` clears an override and is never validated: `validateSetting`
 *     answers "not a valid value" for null by design, which is the correct
 *     answer for a value and the wrong one for a deletion.
 *
 * The patch rebuilds the WHOLE settings map from FRESH server state inside
 * patchData's transaction, so two people editing different settings at the
 * same moment cannot erase each other, and the whole batch lands or none of it
 * does — a season re-price is one transaction, not a dozen chances to
 * half-apply.
 *
 * @param {Array<{path:string, value:*, label?:string, from?:*, reason?:string, audit?:boolean}>} writes
 * @param {{reason?: string}} [opts] a note stored on every audit row that has none
 * @returns {Promise<Array<*>>} the stored value for each write, in order
 */
export async function saveSettings(writes, opts = {}) {
  const list = Array.isArray(writes) ? writes : [];
  if (list.length === 0) return [];
  requireOwner();

  const callReason = opts.reason ? String(opts.reason) : null;
  const at = new Date().toISOString();
  const by = viewerName() || 'unknown';

  // Resolve and validate EVERY write before touching the document. A batch
  // that fails on its ninth path must not have written the first eight.
  const resolved = list.map((w) => {
    const path = String(w?.path || '');
    if (!isValidSettingPath(path)) {
      throw new Error(`Refusing to write an unsafe settings path: ${path}`);
    }
    const spec = manifestFor(path);
    const clearing = w?.value === null || w?.value === undefined;

    let value = null;
    if (!clearing) {
      if (spec) {
        const check = validateSetting(path, w.value);
        if (!check.ok) throw new Error(check.error);
        value = check.value;
      } else {
        value = w.value;
      }
    }

    const reason = w?.reason != null ? String(w.reason)
      : (clearing && spec ? 'reset to default' : callReason);

    return {
      path,
      value,
      audit: w?.audit !== false,
      label: w?.label != null ? String(w.label) : (spec?.label || path),
      from: w?.from !== undefined ? w.from : (spec ? effectiveValue(path) : null),
      reason,
      spec
    };
  });

  await patchData((raw) => {
    let next = plainObject(raw?.settings);
    for (const w of resolved) next = setPath(next, w.path, w.value);

    const rows = [];
    for (const w of resolved) {
      if (!w.audit) continue;
      const entry = {
        at, by,
        path: w.path,
        label: w.label,
        // Both sides of the change, so the log answers "what was it before"
        // even after several edits.
        from: w.from === undefined ? null : w.from,
        to: w.value
      };
      if (w.reason) entry.reason = String(w.reason).slice(0, 200);
      rows.push(entry);
    }

    const log = Array.isArray(next.auditLog) ? next.auditLog : [];
    next.auditLog = [...rows, ...log].slice(0, SETTINGS_AUDIT_MAX);
    next.updatedAt = at;
    next.updatedBy = by;
    return { settings: next };
  });

  return resolved.map((w) => w.value);
}

/**
 * Write one tunable and record it in the audit log.
 *
 * A one-element saveSettings(), kept because it is what nearly every call site
 * wants and because `saveSetting(path, value)` reads better than a literal
 * array at forty of them.
 *
 * @param {string} path  a manifest path, e.g. 'pay.cleanerPct.duk'
 * @param {*}      value the new value in CANONICAL units (0.30, not 30)
 * @param {{reason?: string}} [opts] optional note stored on the audit entry
 * @returns {Promise<*>} the coerced value that was stored
 */
export async function saveSetting(path, value, opts = {}) {
  const spec = manifestFor(path);
  if (!spec) throw new Error(`Unknown setting: ${path}`);
  // A null here is a MISTAKE, not a deletion, and it always has been: an
  // emptied input box arrives as null and must be refused rather than
  // silently clearing the override the owner is in the middle of editing.
  // Clearing is `resetSetting()`, which is a different button.
  if (value === null || value === undefined) {
    const check = validateSetting(path, value);
    throw new Error(check.error || `Unknown setting: ${path}`);
  }
  const [stored] = await saveSettings([{ path, value }], opts);
  return stored;
}

/**
 * Clear an override so the tunable returns to its compiled default.
 *
 * Writes an explicit `null` rather than removing the key. Firestore writes here
 * are `set(..., { merge: true })`, which deep-merges maps — a key left OUT of
 * the patch is preserved on the server, not deleted, so "reset by omission"
 * would silently do nothing. A null is unambiguous, costs a handful of bytes,
 * and every resolver already reads it as "no override" via coerceForSpec.
 *
 * @returns {Promise<*>} the compiled default now in force
 */
export async function resetSetting(path) {
  const spec = manifestFor(path);
  if (!spec) throw new Error(`Unknown setting: ${path}`);
  await saveSettings([{ path, value: null }]);
  return defaultFor(spec);
}

/**
 * The settings audit trail, newest first. Capped at SETTINGS_AUDIT_MAX.
 * @returns {Array<{at:string,by:string,path:string,label:string,from:*,to:*,reason?:string}>}
 */
export function settingsAuditLog() {
  const log = settingsDoc().auditLog;
  return Array.isArray(log) ? log : [];
}

/** Audit entries for one path, newest first. */
export function settingsAuditFor(path) {
  const p = String(path || '');
  return settingsAuditLog().filter(e => e?.path === p);
}

/** When settings were last touched, and by whom. Nulls before any edit. */
export function settingsLastChanged() {
  const s = settingsDoc();
  return {
    at: typeof s.updatedAt === 'string' ? s.updatedAt : null,
    by: typeof s.updatedBy === 'string' ? s.updatedBy : null
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Display helpers — so every settings surface formats a tunable the same way
// ───────────────────────────────────────────────────────────────────────────

/**
 * Canonical value → what the input box shows (percent 0.30 → 30).
 * Returns '' for null/undefined so an empty input round-trips cleanly.
 */
export function toInputValue(spec, value) {
  if (value == null) return spec?.kind === 'toggle' ? false : '';
  if (spec?.kind === 'toggle') return !!value;
  if (STRING_KINDS.has(spec?.kind)) return String(value);
  const scaled = Number(value) * (spec?.displayScale || 1);
  if (!Number.isFinite(scaled)) return '';
  return Number(scaled.toFixed(spec?.precision ?? 2));
}

/**
 * What the input box holds → canonical value (30 → 0.30).
 *
 * Returns null for an empty or non-numeric box — NOT 0. An owner who selects
 * the rate and hits delete is mid-edit, not setting the rate to zero, and
 * validateSetting(null) correctly refuses to save it.
 */
export function fromInputValue(spec, input) {
  if (spec?.kind === 'toggle') return coerceToggle(input);
  if (STRING_KINDS.has(spec?.kind)) return input;
  const n = toFiniteNumber(input);
  if (n == null) return null;
  const scale = spec?.displayScale || 1;
  if (scale === 1) return n;
  // Round after dividing so 30 / 100 lands on exactly 0.3, not 0.30000000000004.
  return Math.round((n / scale) * 1e6) / 1e6;
}

/** A read-only label for a value: '30%', '$6.00', '14 days', '1.25×'. */
export function formatSettingValue(spec, value) {
  if (value == null) return '—';
  switch (spec?.kind) {
    case 'percent':    return `${Number((Number(value) * 100).toFixed(2))}%`;
    case 'money':      return `$${Number(value).toFixed(2)}`;
    case 'days':       return `${value} ${Number(value) === 1 ? 'day' : 'days'}`;
    case 'multiplier': return `${Number(Number(value).toFixed(2))}×`;
    case 'toggle':     return value ? 'On' : 'Off';
    case 'minutes': {
      const n = Number(value);
      if (!Number.isFinite(n)) return String(value);
      if (n < 60) return `${n} min`;
      const h = Math.floor(n / 60);
      const m = n % 60;
      return m ? `${h} h ${m} min` : `${h} h`;
    }
    // Show the OPTION'S LABEL, never the stored key. "Window cleaning" is what
    // the operator picked; 'window-cleaning' is how it is filed, and putting
    // the slug on the screen is a small way of telling somebody this software
    // was not written for them. Falls back to the raw value for a stored key
    // that is no longer on the list, so a stale value stays visible.
    case 'choice':
    case 'timezone': {
      const hit = normalizeOptions(spec?.options).find(o => o.value === value);
      return hit ? hit.label : String(value);
    }
    default:           return String(value);
  }
}

/**
 * The option list for a path, ready to render — `[{ value, label }]`, empty for
 * a setting that is not a picker. A convenience so a UI does not need to know
 * that options live on the spec and arrive in three spellings.
 */
export function settingOptions(path) {
  const spec = manifestFor(path);
  return spec ? spec.options : Object.freeze([]);
}

/**
 * Every manifest row whose resolver has no consumer yet, with the reason.
 *
 * The honest answer to "is this settings screen telling the truth". Empty is
 * the goal; anything in it is a row that saves and does nothing until a named
 * file is edited.
 *
 * @returns {ReadonlyArray<{path:string,label:string,reason:string}>}
 */
export function pendingSettings() {
  const out = [];
  for (const spec of SETTINGS_SPECS) {
    // A row this build does not offer cannot be saved, so it cannot be
    // "saveable but unread". Reporting it would put a row the operator has no
    // way to reach onto an honesty report about rows they can.
    if (!isOfferedPath(spec.path)) continue;
    const reason = pendingFor(spec.path);
    if (reason) out.push(Object.freeze({ path: spec.path, label: spec.label, reason }));
  }
  return Object.freeze(out);
}

// ───────────────────────────────────────────────────────────────────────────
// Development guard — catches a malformed manifest at import time rather than
// when the owner taps Save on a rate. Stripped from the production bundle by
// Vite's dead-code elimination (import.meta.env.DEV is statically false).
// ───────────────────────────────────────────────────────────────────────────
if (import.meta.env?.DEV) {
  const seen = new Set();
  for (const spec of SETTINGS_SPECS) {
    if (!isValidSettingPath(spec.path)) console.error('[settings] invalid path', spec.path);
    if (seen.has(spec.path)) console.error('[settings] duplicate path', spec.path);
    seen.add(spec.path);
    if (!SETTING_KINDS[spec.kind]) console.error('[settings] unknown kind', spec.path, spec.kind);
    if (!SETTINGS_GROUPS.some(g => g.key === spec.group)) console.error('[settings] unknown group', spec.path, spec.group);
    if (splitPath(spec.path).some(p => RESERVED_KEYS.has(p))) console.error('[settings] path uses a reserved key', spec.path);
    // A promoted spec that kept its placeholder is a spec whose kind nobody
    // decided. It would validate as `text` and quietly accept values the
    // resolver throws away — the exact promotion failure.
    if ('needsKind' in spec) console.error('[settings] spec still carries needsKind after promotion —', spec.path, spec.needsKind);
    // A picker with nothing to pick. `choice` fails closed (coerceChoice
    // returns null for every value), so the row would be unsettable and would
    // look broken rather than behave dangerously — still worth shouting about.
    const norm = normalizeSpec(spec);
    if (norm.control === 'select' && norm.options.length === 0) {
      console.error('[settings] picker has no options —', spec.path);
    }
    // The whole promise of this layer: an empty settings map behaves exactly
    // like today. That only holds if every default survives its own validation.
    if (coerceForSpec(norm, spec.default) == null) {
      console.error('[settings] DEFAULT FAILS ITS OWN VALIDATION —', spec.path, spec.default);
    }
    // A closed picker whose own default is off its own list would resolve to a
    // value the operator cannot re-select after changing it once.
    if (norm.closed && norm.options.length && !norm.options.some(o => o.value === spec.default)) {
      console.error('[settings] closed picker default is not one of its options —', spec.path, spec.default);
    }
  }
  for (const col of SETTINGS_COLLECTIONS) {
    if (!splitPath(col.pattern).includes('*')) console.error('[settings] collection pattern has no wildcard', col.key);
  }
  // The trade reader install at the top of this file is the difference between
  // a working trade picker and a decorative one. Say so if it did not take.
  if (!tradeResolverStatus().installed) {
    console.error('[settings] trade resolvers NOT installed — every trade.* row is inert');
  }
  // Not errors. These are the two honest gaps this manifest ships with, and
  // they are printed so nobody has to read a comment block to find them.
  for (const s of supersededSettings()) {
    console.info('[settings] not shipped —', s.path, '· superseded by', s.supersededBy);
  }
  // One line, not one per row: seven identical sentences is noise, and noise in
  // a DEV console is how the two lines above stop being read.
  const withheld = withheldSettings();
  if (withheld.length) {
    console.info('[settings] not offered on this build —', withheld.map(w => w.path).join(', '), '·', withheld[0].reason);
  }
  for (const p of pendingSettings()) {
    console.warn('[settings] saveable but unread —', p.path, '·', p.reason);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// LEGACY CREW-RATE DIVERGENCE DETECTOR
//
// There are TWO live sources of truth for what a crew member earns:
//   1. cwc/crewPcts — written by the legacy app's "Save Crew Settings" screen.
//   2. CLEANER_PCT / SALES_PCT in pay.js — a hand-copied snapshot of (1),
//      compiled into this bundle, and what v2 actually pays on.
//
// Nothing keeps them in step. If anyone has touched the legacy editor since
// that copy was made, the two apps disagree about real money and the answer
// depends on which one you happen to open. Nobody would ever be told.
//
// This does NOT change the pay math — wiring the legacy doc into pay.js would
// silently move payouts, which is exactly the class of change that must never
// happen without the owner's word. It only compares and reports, so a
// disagreement becomes visible instead of staying silent.
// ─────────────────────────────────────────────────────────────────────────

// The snapshot lives on the STORE (store.legacyCrewPcts), not here. This
// module already imports store.svelte.js, so holding the state here and
// having the store push into it would close an ESM cycle — the same trap
// documented at the top of this file for pay.js. Dependencies flow one way:
// settings → store, never back.

// The legacy shape is { settings: { duk: {pct}, ian: {pct, pctDirect, pctOnline} } }
// with percentages stored as WHOLE NUMBERS (30), while v2 stores fractions
// (0.30). Comparing without normalising would report every rate as differing.
function legacyToFraction(v) {
  const n = toFiniteNumber(v);
  if (n === null) return null;
  if (n < 0) return null;
  // A legacy value > 1 is a whole percent; <= 1 is already a fraction.
  const frac = n > 1 ? n / 100 : n;
  return frac > 1 ? null : frac;
}

/**
 * Compare the legacy crew-rate doc against the constants v2 is paying on.
 *
 * @returns {{
 *   status: 'unknown'|'absent'|'match'|'diverged',
 *   rows: Array<{ who: string, kind: string, legacy: number, live: number }>,
 *   note: string
 * }}
 *   'unknown' — the doc hasn't loaded yet (or we're in the sandbox).
 *   'absent'  — no legacy doc exists, so there is nothing to disagree with.
 *   'match'   — the two agree; nothing to show the owner.
 *   'diverged'— they disagree; `rows` is exactly which rates and by how much.
 */
export function crewPctDivergence() {
  if (!store.legacyCrewPctsLoaded) return { status: 'unknown', rows: [], note: '' };
  const s = store.legacyCrewPcts?.settings;
  if (!s || typeof s !== 'object') {
    return { status: 'absent', rows: [], note: 'No legacy crew-rate document — v2 is the only source.' };
  }

  const rows = [];
  for (const [rawWho, cfg] of Object.entries(s)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const who = String(rawWho).toLowerCase();

    // Cleaning rate. Compare against the RESOLVED rate — settings override
    // first, compiled fallback — because that is what a payout actually
    // uses (pay.js consults the installed resolvers before its constants).
    // Comparing against the raw compiled CLEANER_PCT was a live lie: the
    // moment the owner saved an override on this very screen, the panel
    // reported against numbers the app was no longer paying.
    const legacyClean = legacyToFraction(cfg.pct);
    if (legacyClean !== null && Object.prototype.hasOwnProperty.call(CLEANER_PCT, who)) {
      const live = cleanerPct(who);
      if (typeof live === 'number' && Math.abs(legacyClean - live) > 0.0005) {
        rows.push({ who, kind: 'Cleaning rate', legacy: legacyClean, live });
      }
    }
    // Sales rates (the legacy editor keys these per person too) — same
    // resolved-first rule via salesTable().
    const liveSales = salesTable()[who] || SALES_PCT[who];
    if (liveSales) {
      const pairs = [['pctOnline', 'online', 'Online sale'], ['pctDirect', 'direct', 'Direct sale']];
      for (const [legacyKey, liveKey, label] of pairs) {
        const legacyVal = legacyToFraction(cfg[legacyKey]);
        const liveVal = liveSales[liveKey];
        if (legacyVal !== null && typeof liveVal === 'number' && Math.abs(legacyVal - liveVal) > 0.0005) {
          rows.push({ who, kind: label, legacy: legacyVal, live: liveVal });
        }
      }
    }
  }

  if (rows.length === 0) {
    return { status: 'match', rows: [], note: 'The legacy crew-rate screen and this app agree.' };
  }
  return {
    status: 'diverged',
    rows,
    note: 'The legacy app’s crew-rate screen and this app disagree. This app pays the rates on the right; the legacy screen shows the ones on the left. Until they are reconciled, a payout depends on which app you open.'
  };
}
