// CWC service catalog — one-click line items with default pricing.
// Shared by the quote builder AND the invoice builder so the two documents
// always offer the same services at the same default rates.
//
// ═══════════════════════════════════════════════════════════════════════════
// CATALOG IS THE COMPILED DEFAULT, NOT THE LIVE PRICE BOOK
// ═══════════════════════════════════════════════════════════════════════════
// Until the settings layer shipped, this array WAS the price book: editing a
// rate here and redeploying was the only way Sam could re-price. That still
// works, and this array is still the answer when the owner has never touched
// a setting — but it is now the FALLBACK, not the source of truth.
//
// The live price book is CATALOG composed with the owner's overrides:
//
//     import { priceBook } from './catalog.js';
//     import { catalogRate } from './settings.svelte.js';
//     const book = $derived(priceBook(rawOverride('pricing'), catalogRate));
//
// priceBook() is a PURE function — it takes the owner's `settings.pricing`
// node and a rate resolver, and returns the same row shape CATALOG has. It
// deliberately does NOT import settings.svelte.js:
//
//   settings.svelte.js imports THIS module (for the price-book manifest), so
//   catalog → settings would close an ESM cycle. That cycle happens to be
//   survivable today only because settings.svelte.js reads CATALOG lazily
//   (inside specFor / catalogMembers) — one `default:` computed from CATALOG
//   at module-eval time in a future settings spec would turn it into a
//   temporal-dead-zone ReferenceError at boot. Taking the resolver as an
//   argument is the pattern settings.svelte.js's own PHASE 2 notes prescribe
//   ("PURE HELPERS take the rate as an argument"), and it costs one line at
//   each call site.
//
// SINCE PHASE 2 there is a second, shorter way in: `livePriceBook()` at the
// bottom of this file. main.js installs the settings resolvers into this module
// at boot (installPriceBookResolvers), so a caller needs no settings import at
// all — `const book = $derived(livePriceBook())` is the whole wiring, and it
// stays reactive because the installed resolvers read `store.settings` at CALL
// time. See the injection block below for why it is injection and not an import.
//
// CONSUMER WIRING (complete as of 2026-08-01): InvoiceDrill, QuoteDrill and
// QuickScheduleModal all iterate `livePriceBook()` through a `$derived`, so
// an owner's rate override reaches every service picker in the app without
// a redeploy. If a NEW picker is ever added, use the same one-line derive —
// never a plain `let CATALOG` reassignment here, because an imported
// non-rune binding is invisible to Svelte's reactivity and the picker would
// silently render stale prices.
// ═══════════════════════════════════════════════════════════════════════════

// ───────────────────────────────────────────────────────────────────────────
// `defaultDurMin` — HOW LONG A JOB OF THIS SERVICE IS BOOKED FOR
//
// Added 2026-08-02. Purely a SCHEDULING hint: it pre-fills the length of a new
// booking, which the operator sees on the calendar and drags. It is not money,
// it is not written to a Firestore row by this module, and no rollup reads it.
//
// WHY IT IS HERE AND NOT IN THE JOB MODEL. `dur: 2` — two hours — is hardcoded
// at six call sites (QuickAdds, store.createJob/createSeries/quickScheduleJob,
// Calendar, comms/ContextRail). Two hours is a fine window clean and a terrible
// 45-minute lawn cut. The literal cannot become trade-aware until the number
// has a home; this field is that home, and `defaultJobMinutes()` in trades.js
// is the one resolver those six sites should call.
//
// EVERY VALUE BELOW IS 120 OR A MULTIPLE-OF-30 NEIGHBOUR OF IT, and the
// resolver defaults to 120 for any service that omits it — so with nothing
// wired, today's behaviour is unchanged to the byte.
//
// CEILING: SERVICE_MINUTES_MAX (below). Read its comment before raising one.
// ───────────────────────────────────────────────────────────────────────────

export const CATALOG = [
  { key: 'wc-int',    label: 'Window Cleaning · Interior',  rate: 5,    unit: 'per window', icon: 'eye',      defaultDurMin: 120 },
  { key: 'wc-ext',    label: 'Window Cleaning · Exterior',  rate: 6,    unit: 'per window', icon: 'eye',      defaultDurMin: 120 },
  { key: 'wc-both',   label: 'Window Cleaning · Both sides', rate: 10,  unit: 'per window', icon: 'eye',      defaultDurMin: 180 },
  { key: 'gutters',   label: 'Gutter Cleaning',             rate: 200,  unit: 'flat',       icon: 'home',     defaultDurMin: 120 },
  { key: 'eaves',     label: 'Eavestrough Cleaning',        rate: 150,  unit: 'flat',       icon: 'home',     defaultDurMin: 120 },
  { key: 'pressure',  label: 'Pressure Washing',            rate: 200,  unit: 'per hour',   icon: 'sparkle',  defaultDurMin: 180 },
  { key: 'softwash',  label: 'Soft Wash',                   rate: 250,  unit: 'flat',       icon: 'sparkle',  defaultDurMin: 180 },
  { key: 'screens',   label: 'Screen Cleaning',             rate: 2,    unit: 'per screen', icon: 'menu',     defaultDurMin: 60 },
  { key: 'tracks',    label: 'Track Cleaning',              rate: 3,    unit: 'per window', icon: 'menu',     defaultDurMin: 60 },
  { key: 'skylights', label: 'Skylight Cleaning',           rate: 40,   unit: 'each',       icon: 'star',     defaultDurMin: 60 },
  { key: 'postcon',   label: 'Post-construction Clean',     rate: 150,  unit: 'per hour',   icon: 'building', defaultDurMin: 240 },
  { key: 'commercial', label: 'Commercial Window Clean',    rate: 120,  unit: 'per hour',   icon: 'building', defaultDurMin: 240 }
];

/**
 * The unit vocabulary offered when adding or re-pricing a service.
 *
 * Every unit currently in CATALOG is in here, so an existing service never
 * shows a unit the picker can't reproduce. A unit outside this list is still
 * legal — the price-book editor keeps a free-text escape hatch — this is just
 * what the phone shows first, because typing "per window" on a 375px keyboard
 * twelve times a season is the actual pain.
 * @type {ReadonlyArray<string>}
 */
export const CATALOG_UNITS = Object.freeze([
  'flat',
  'each',
  'per window',
  'per screen',
  'per hour',
  'per visit',
  'per sq ft',
  // ── Added 2026-08-02 for the trade packs ────────────────────────────────
  // The four units a trade pack cannot land without, in the SPELLING the packs
  // already use (trades.js TRADE_UNITS, starterKits.js). One vocabulary, not
  // two: 'per ft' and 'per linear foot' in the same picker is how two operators
  // end up with two units for the same thing and a price book that cannot be
  // compared. A roofing SQUARE is 100 sq ft — it is the trade's own unit and
  // not a synonym for 'per sq ft', which is why both are listed.
  //
  // PURELY ADDITIVE for the current business: no CATALOG service uses one of
  // these, so no existing row's `unitMode` flips from 'list' to 'custom' or
  // back in the price-book editor (routes/Settings.svelte:358, :547). The only
  // change Sam sees is four more options at the bottom of a picker.
  //
  // The other six units the packs use — per storey, per opening, per tree,
  // per season, per month, per gallon — deliberately stay OUT of the compiled
  // list and reach the editor through unitOptions() / unitsForTrade(), so a
  // window cleaner's phone keyboard does not grow a pool company's vocabulary.
  'per linear foot',
  'per square',
  'per yard',
  'per unit'
]);

/**
 * Icons a custom service may carry. Restricted to names Icon.svelte actually
 * knows — an unknown name renders as nothing, which reads as a broken row.
 *
 * UNCHANGED BY THE TRADE PACKS, and that was checked rather than assumed: every
 * icon named by every service in `trades.js` TRADES and `starterKits.js`
 * STARTER_KITS is already one of these eight (`starterKits.js` `kitIssues()`
 * asserts it, and the ten trade profiles were re-checked against this list on
 * 2026-08-02 — zero misses). `docs/onboarding-design.md` §3's heading says "two
 * units and one icon must be added first"; its own body then says every icon
 * used "is inside that set, deliberately". The body is the correct half. No
 * icon was added, because an allow-list entry no service uses is a glyph
 * nobody has looked at rendered at 16px in a table row.
 * @type {ReadonlyArray<string>}
 */
export const CATALOG_ICONS = Object.freeze([
  'sparkle', 'eye', 'home', 'building', 'star', 'menu', 'sun', 'cloud'
]);

// ───────────────────────────────────────────────────────────────────────────
// BOOKING LENGTH
// ───────────────────────────────────────────────────────────────────────────

/**
 * The booking length a service with no `defaultDurMin` resolves to.
 *
 * 120 minutes, because that is the `dur: 2` literal hardcoded at all six
 * booking sites today. Anything that reads a duration through this module with
 * an unknown key gets exactly what the app already does.
 */
export const DEFAULT_JOB_MINUTES = 120;

/**
 * The longest booking length this module will report.
 *
 * ═══ THIS NUMBER MUST STAY EQUAL TO jobcost.js MAX_PLAUSIBLE_JOB_MINUTES ═══
 *
 * It is duplicated rather than imported because catalog.js is a leaf and
 * jobcost.js imports pay.js; an import here would drag the money layer into the
 * customer-facing public chunk. `v2/scripts/trades.test.mjs` asserts the two
 * agree, so the duplication cannot drift silently.
 *
 * WHY A CEILING AT ALL. jobcost.js `jobMinutes()` measures arrivedAt →
 * completedAt and reports anything over 12 hours as UNTIMED, because a span
 * that long is almost always a crew member who tapped "I'm here" and never
 * tapped "Done". That guard reads STAMPS, not this field, so a long
 * `defaultDurMin` cannot trip it directly — but a trade whose standard booking
 * is longer than the guard allows is a trade whose every real job silently
 * drops out of every $/hour rollup. `docs/onboarding-design.md` §3 proposes a
 * 960-minute roofing default for exactly that reason; it is not shipped, and
 * raising this ceiling is a jobcost.js decision, not a catalog.js one.
 */
export const SERVICE_MINUTES_MAX = 12 * 60;

/**
 * The booking length for a service key, in whole minutes.
 *
 * Compiled data only — there is no stored override and this module deliberately
 * does not invent a settings path for one (`settings.pricing.catalog.<key>` is
 * a validated namespace owned by the settings manifest; adding an unmanifested
 * key there creates an orphan no editor can reach). The trade-level override
 * lives at `settings.trade.jobMinutes` and is resolved by `defaultJobMinutes()`
 * in trades.js, which layers this underneath it.
 *
 * Never throws, never returns NaN, never returns a value outside
 * 15..SERVICE_MINUTES_MAX.
 *
 * @param {string} key a service key, e.g. 'wc-ext'
 * @returns {number} whole minutes; DEFAULT_JOB_MINUTES for an unknown key
 */
export function serviceMinutes(key) {
  const item = catalogItem(key);
  const raw = item ? Number(item.defaultDurMin) : NaN;
  if (!Number.isFinite(raw)) return DEFAULT_JOB_MINUTES;
  const n = Math.round(raw);
  if (n < 15 || n > SERVICE_MINUTES_MAX) return DEFAULT_JOB_MINUTES;
  return n;
}

/** Guard rails for the price-book editor. Sizes, not policy. */
export const PRICE_BOOK_LIMITS = Object.freeze({
  maxServices: 60,      // the whole book lives in one Firestore doc — see DOC_LIMIT_BYTES
  maxLabelLen: 60,
  maxUnitLen:  24,
  maxKeyLen:   40       // must not exceed settings.svelte.js SEGMENT_RE's 40
});

/** The compiled service for a key, or null. Never throws on junk input. */
export function catalogItem(key) {
  const k = String(key || '').toLowerCase().trim();
  if (!k) return null;
  return CATALOG.find(c => c.key === k) || null;
}

/**
 * Turn a human service name into a settings path segment.
 *
 * The result MUST satisfy settings.svelte.js's SEGMENT_RE
 * (`^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$`) or the rate for this service can never
 * be saved — saveSetting() would reject the path. Spaces are legal in a
 * segment but read badly in an audit log, so they become dashes.
 *
 * FAILS CLOSED: a label with no alphanumerics at all (emoji, punctuation)
 * returns '' and the caller must refuse to add the service, rather than
 * inventing a key the owner never sees and can't find again.
 *
 * @param {string} label   the service name the owner typed
 * @param {Iterable<string>} [taken] keys already in use — the result is
 *   suffixed (-2, -3, …) until it is unique
 * @returns {string} a safe key, or '' when the label cannot produce one
 */
export function slugifyServiceKey(label, taken = []) {
  const base = String(label || '')
    .toLowerCase()
    .normalize('NFKD')
    // NFKD splits an accented letter into base + combining mark. Drop the mark
    // rather than letting the pass below turn it into a separator — otherwise
    // "Façade" slugs as `fac-ade`, not `facade`.
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, PRICE_BOOK_LIMITS.maxKeyLen);
  if (!base || !/^[a-z0-9]/.test(base)) return '';
  const used = new Set(Array.from(taken, k => String(k || '').toLowerCase()));
  if (!used.has(base)) return base;
  for (let n = 2; n < 100; n++) {
    const suffix = `-${n}`;
    const candidate = base.slice(0, PRICE_BOOK_LIMITS.maxKeyLen - suffix.length) + suffix;
    if (!used.has(candidate)) return candidate;
  }
  return '';
}

// ───────────────────────────────────────────────────────────────────────────
// The live price book
// ───────────────────────────────────────────────────────────────────────────

/** Shallow-read a nested plain object; anything else reads as empty. */
function mapAt(node, key) {
  const v = node && typeof node === 'object' && !Array.isArray(node) ? node[key] : undefined;
  return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
}

/** A stored string override, trimmed, or null. Length-capped, single-line. */
function strAt(node, key, max) {
  if (!node || typeof node !== 'object') return null;
  const v = node[key];
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\r\n\t]+/g, ' ').trim();
  if (!s || s.length > max) return null;
  return s;
}

/**
 * THE PRICE BOOK — compiled catalog composed with the owner's overrides.
 *
 * Same row shape as CATALOG (`key/label/rate/unit/icon/defaultDurMin`) plus the provenance
 * a settings UI needs to show "current vs default" and offer a reset. Drop-in
 * for CATALOG in any picker: `{#each priceBook(pricing, catalogRate) as svc}`.
 *
 * OVERRIDE STORAGE — `settings.pricing`:
 *   catalog.<key>.rate    number   the owner's rate  (written by saveSetting;
 *                                  the ONLY key in here the settings manifest
 *                                  knows about, and the only validated one)
 *   catalog.<key>.label   string   renamed service
 *   catalog.<key>.unit    string   re-unitted service
 *   catalog.<key>.icon    string   custom services only
 *   catalog.<key>.custom  true     a service the owner added
 *   catalog.<key>.hidden  true     a compiled service the owner removed
 *   order                 string[] display order, by key
 *
 * A missing/garbage value at ANY of those falls back to the compiled service,
 * so a corrupt write degrades to shipped behaviour rather than a wrong price.
 *
 * @param {object|null|undefined} pricing  the raw `settings.pricing` node
 * @param {(key: string) => number|null|undefined} [rateFor]
 *   the VALIDATED rate resolver — pass `catalogRate` from settings.svelte.js.
 *   Omit it and every row carries its compiled rate. Never read the raw
 *   `catalog.<key>.rate` here: range checking and cent-rounding live in the
 *   settings layer, and duplicating them is how two surfaces start disagreeing
 *   about a price.
 * @param {{ includeHidden?: boolean }} [opts]
 *   includeHidden — keep services the owner removed, flagged `hidden` (the
 *   editor needs them to offer "restore"; a picker does not).
 * @returns {Array<{key,label,rate,unit,icon,defaultDurMin,custom,hidden,known,
 *   defaultRate,defaultLabel,defaultUnit,defaultIcon,
 *   rateOverridden,labelOverridden,unitOverridden}>}
 */
export function priceBook(pricing, rateFor, opts = {}) {
  const includeHidden = opts.includeHidden === true;
  const catalogNode = mapAt(pricing, 'catalog') || {};
  const resolve = typeof rateFor === 'function' ? rateFor : null;

  const rowFor = (key, compiled) => {
    const ov = mapAt(catalogNode, key);
    const label = strAt(ov, 'label', PRICE_BOOK_LIMITS.maxLabelLen);
    const unit  = strAt(ov, 'unit',  PRICE_BOOK_LIMITS.maxUnitLen);
    const icon  = strAt(ov, 'icon',  32);
    // The resolver is the authority. `undefined`/`null` back from it means
    // "no valid override" — fall through to the compiled rate, then to 0 for
    // a custom service whose rate never made it to disk.
    const resolved = resolve ? resolve(key) : null;
    const compiledRate = compiled ? Number(compiled.rate) || 0 : 0;
    const rate = Number.isFinite(Number(resolved)) && resolved != null
      ? Number(resolved)
      : compiledRate;
    return {
      key,
      label: label || compiled?.label || key,
      rate,
      unit:  unit  || compiled?.unit  || 'flat',
      icon:  (CATALOG_ICONS.includes(icon) ? icon : null) || compiled?.icon || 'sparkle',
      // Scheduling hint, not money and not an override — there is no stored
      // duration, so this is always the compiled value or the 120 the six
      // hardcoded `dur: 2` sites already use. Present on the row so a picker
      // that books a job straight from the price book has the number without a
      // second lookup.
      defaultDurMin: serviceMinutes(key),
      known:  !!compiled,
      custom: !compiled,
      hidden: ov?.hidden === true,
      defaultRate:  compiled ? compiledRate : null,
      defaultLabel: compiled ? compiled.label : null,
      defaultUnit:  compiled ? compiled.unit : null,
      defaultIcon:  compiled ? compiled.icon : null,
      rateOverridden:  !!compiled && rate !== compiledRate,
      labelOverridden: !!label && !!compiled && label !== compiled.label,
      unitOverridden:  !!unit  && !!compiled && unit  !== compiled.unit
    };
  };

  const rows = new Map();
  for (const item of CATALOG) rows.set(item.key, rowFor(item.key, item));
  // Anything in the override map that isn't compiled is a service the owner
  // added (or an orphaned override from a service that was renamed away in
  // code). Both must be visible: an orphan the editor can't see is an orphan
  // nobody can clear.
  for (const key of Object.keys(catalogNode)) {
    if (rows.has(key)) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/.test(key)) continue;   // == SEGMENT_RE
    // A NULLED entry is a removed custom service, not a service. Firestore's
    // merge writes can't delete a nested key, so clearing one leaves a `null`
    // tombstone behind — reading that back as a row would resurrect a $0
    // ghost of the service the owner just deleted.
    if (!mapAt(catalogNode, key)) continue;
    rows.set(key, rowFor(key, null));
  }

  // Order: the owner's list first (keys it names, in its order), then anything
  // it doesn't mention in compiled order, then leftovers. An order array that
  // has gone stale — a key removed in code, a service added since — degrades
  // to "the ones it knows, then the rest", never to a dropped service.
  const orderList = Array.isArray(pricing?.order) ? pricing.order : [];
  const out = [];
  const placed = new Set();
  for (const raw of orderList) {
    const k = String(raw || '');
    if (!rows.has(k) || placed.has(k)) continue;
    placed.add(k);
    out.push(rows.get(k));
  }
  for (const [k, row] of rows) {
    if (placed.has(k)) continue;
    placed.add(k);
    out.push(row);
  }
  return includeHidden ? out : out.filter(r => !r.hidden);
}

// ═══════════════════════════════════════════════════════════════════════════
// SETTINGS READ-THROUGH — the late-bound price-book resolver
// ═══════════════════════════════════════════════════════════════════════════
//
// priceBook() above is pure and takes its inputs as arguments, which is right
// for a caller that already has them. Most callers do not: a service picker
// buried in InvoiceDrill wants "the price book" and should not have to know
// that the price book is assembled from a Firestore node plus a validator.
//
// WHY INJECTION AND NOT AN IMPORT. `settings.svelte.js` imports CATALOG from
// this module, so `catalog.js → settings.svelte.js` closes an ESM cycle. It
// happens to be survivable TODAY only because settings.svelte.js touches
// CATALOG lazily (inside specFor / catalogMembers); the first settings spec
// that computes a `default:` from CATALOG at module-eval time turns it into a
// temporal-dead-zone ReferenceError at boot. This is the same trap pay.js
// documents, and it gets the same answer: main.js — the one module that may
// import both — pushes the resolvers in at boot.
//
// WHY IT IS STILL REACTIVE. We install FUNCTIONS, not values. `rate(key)` and
// `pricing()` read `store.settings` (which is `$state`) at CALL time, so
// `const book = $derived(livePriceBook())` registers the dependency during its
// own evaluation and re-runs the instant the owner saves a rate. Pushing a
// plain price map into a module-level variable is the trap — a `$derived` has
// no dependency on a plain module variable and the picker would render stale
// prices until something unrelated invalidated it. Never do that here.
//
// FAILURE MODE IS ALWAYS "BEHAVE LIKE TODAY". Nothing installed, a resolver
// missing, a resolver that throws, a resolver that returns junk — every one of
// those paths lands on the compiled CATALOG rate. A corrupt settings document
// cannot produce a wrong price; the worst it can do is show the shipped one.
//
// DELIBERATELY NOT MEMOISED, unlike pay.js. That cache exists because jobCut()
// runs once per job per crew member per render — tens of thousands of calls.
// A price book is ~12 rows built once per picker open. Caching it would buy
// nothing and add a second invalidation contract to keep honest.

/** The resolver names this module will consult. Order is the report order. */
export const PRICE_BOOK_RESOLVER_NAMES = Object.freeze(['rate', 'pricing']);

let INSTALLED = null;

/**
 * Install the settings read-through resolvers. Idempotent; call once at boot.
 * Pass null (or nothing) to go back to pure compiled behaviour.
 *
 * @param {object|null} resolvers
 *   rate(key)  → the VALIDATED dollar rate for a service key, or null/undefined
 *                when the owner has not set one. Pass `catalogRate` from
 *                settings.svelte.js — never a raw Firestore read, because the
 *                range check and cent-rounding live in the settings layer.
 *   pricing()  → the raw `settings.pricing` node (label / unit / icon / hidden
 *                / order overrides). Pass `() => rawOverride('pricing')`.
 * @returns {{installed: boolean, missing: string[]}}
 */
export function installPriceBookResolvers(resolvers) {
  INSTALLED = (resolvers && typeof resolvers === 'object') ? resolvers : null;
  return priceBookResolverStatus();
}

/** Restore pure compiled behaviour. Exists for tests and for a panic switch. */
export function resetPriceBookResolvers() {
  return installPriceBookResolvers(null);
}

/**
 * What is actually wired right now. A price-book editor should check this
 * before it offers to save a rate: `installed: false` means the pickers are
 * reading compiled prices, so a saved rate would show on the settings screen
 * and nowhere else.
 * @returns {{installed: boolean, missing: string[]}}
 */
export function priceBookResolverStatus() {
  const missing = PRICE_BOOK_RESOLVER_NAMES.filter(
    n => typeof (INSTALLED && INSTALLED[n]) !== 'function'
  );
  return { installed: !!INSTALLED && missing.length === 0, missing };
}

/** Call an installed resolver defensively; undefined on any failure. */
function callResolver(name, ...args) {
  const fn = INSTALLED && INSTALLED[name];
  if (typeof fn !== 'function') return undefined;
  try { return fn(...args); } catch { return undefined; }
}

/**
 * A price is usable only as a real, non-negative number.
 *
 * Deliberately `typeof v === 'number'` and not `Number(v)`: JavaScript coerces
 * `''`, `[]`, `null` and `false` all to 0, and 0 is a *legal* rate, so a bare
 * coercion would let an emptied input or a malformed Firestore value quietly
 * price a service at zero.
 */
function usableMoney(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

/**
 * The rate in force for a service key: the owner's validated override first,
 * the compiled CATALOG rate second, 0 for a key neither knows.
 *
 * Reactive when called inside a `$derived` (the resolver reads `store.settings`
 * at call time). Never throws, never returns NaN.
 *
 * @param {string} key e.g. 'wc-ext'
 * @returns {number} dollars
 */
export function catalogRateFor(key) {
  const k = String(key || '').toLowerCase().trim();
  if (!k) return 0;
  const v = callResolver('rate', k);
  if (usableMoney(v)) return v;
  const item = catalogItem(k);
  return item ? Number(item.rate) || 0 : 0;
}

/** The owner's raw `settings.pricing` node, or null when there isn't one. */
function activePricing() {
  const node = callResolver('pricing');
  return (node && typeof node === 'object' && !Array.isArray(node)) ? node : null;
}

/**
 * THE LIVE PRICE BOOK — one call, no arguments, no settings import.
 *
 * Drop-in for CATALOG in any picker, and the reason a consumer never has to
 * assemble the inputs itself:
 *
 *     import { livePriceBook } from './catalog.js';
 *     const book = $derived(livePriceBook());
 *     {#each book as svc (svc.key)}
 *
 * With nothing installed — and with an empty settings map, which is the same
 * thing — every row carries its compiled label, rate, unit and icon, so this is
 * byte-for-byte the CATALOG order and CATALOG prices.
 *
 * @param {{ includeHidden?: boolean }} [opts] includeHidden keeps services the
 *   owner removed (the editor needs them to offer "restore"; a picker does not).
 * @returns {ReturnType<typeof priceBook>}
 */
export function livePriceBook(opts = {}) {
  return priceBook(activePricing(), catalogRateFor, opts);
}

// ═══════════════════════════════════════════════════════════════════════════
// STARTER KITS — a workspace's price book, compiled from trade content
// ═══════════════════════════════════════════════════════════════════════════
//
// WHAT THIS ADDS. Everything above answers "what is the price book for THIS
// workspace". This block answers the one question onboarding asks first: "what
// should a brand-new workspace's price book BE, when the crew doesn't clean
// windows". A gutter company should not land in a workspace whose only offer is
// "Window Cleaning · Interior".
//
// IT ADDS NO NEW RESOLUTION PATH. That was the whole design constraint, and it
// is why this is ~120 lines and not a second price-book engine:
//
//   A starter kit is applied by WRITING the trade's services into the override
//   storage priceBook() has always read — `settings.pricing.catalog.<key>` with
//   `custom: true`, plus `hidden: true` on the compiled services the trade does
//   not offer, plus `order`. Nothing downstream learns a new word.
//
// Everything therefore already works, with no edit anywhere else:
//   • priceBook() renders the kit's services (the `!compiled` branch it has
//     always had for owner-added services);
//   • settings.svelte.js `catalogMembers()` unions CATALOG's keys with the
//     override keys, so every kit service gets a settings row and a saveable
//     rate path without the manifest changing;
//   • the price-book editor in routes/Settings.svelte edits them like any other
//     owner-added service, including "restore" for the hidden compiled ones;
//   • an EMPTY workspace — no kit applied — hits none of this and resolves
//     byte-for-byte as it does today. Sam's workspace is an empty-kit workspace
//     forever unless somebody deliberately runs onboarding against it, and
//     priceBookIsPristine() below exists so that path can refuse.
//
// THE TRADE CONTENT ITSELF LIVES IN starterKits.js. This module deliberately
// does not import it: catalog.js is a leaf (imports nothing), and it must stay
// one — settings.svelte.js imports it, and the customer-facing public chunk
// pulls this file's neighbours. starterKits.js imports THIS file, never the
// other way around.

/** settings.svelte.js SEGMENT_RE, duplicated here on purpose — see slugify. */
const SERVICE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/;

/**
 * The highest rate a starter kit may seed.
 *
 * Matches the `max` on the catalogRates manifest entry in settings.svelte.js.
 * A kit that seeded a rate ABOVE the manifest range would produce a price the
 * settings editor rejects on the operator's next save — a value they can see
 * and cannot fix. Kits are checked against this, not clamped to it: a number
 * that big is a bug in the kit, and silently rewriting it hides the bug.
 */
export const KIT_RATE_MAX = 100_000;

/** True when `key` can be a settings path segment (and so a service key). */
export function isServiceKey(key) {
  return typeof key === 'string' && SERVICE_KEY_RE.test(key);
}

/** A seedable rate in dollars, rounded to cents — or null for "not priced". */
function seedableRate(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > KIT_RATE_MAX) return null;
  return Math.round(v * 100) / 100;
}

/** Single-line, trimmed, length-capped — or null. */
function cleanStr(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\r\n\t]+/g, ' ').trim();
  return s && s.length <= max ? s : null;
}

/**
 * Has this workspace's price book ever been touched?
 *
 * The guard onboarding must pass before it applies a kit. `false` means there
 * is a book here already — renamed services, saved rates, a chosen order — and
 * overwriting it would silently re-price a running business. It is the second
 * half of the check, not the whole of it: a workspace can have jobs and
 * invoices and still have never opened the price book, so the caller pairs this
 * with its own "is there history" answer (see starterKits.js `kitBlockers`).
 *
 * @param {object|null|undefined} pricing the raw `settings.pricing` node
 * @returns {boolean} true when no catalog override and no order exist
 */
export function priceBookIsPristine(pricing) {
  const node = mapAt(pricing, 'catalog');
  if (node && Object.keys(node).length > 0) return false;
  const order = pricing && typeof pricing === 'object' ? pricing.order : null;
  return !(Array.isArray(order) && order.length > 0);
}

/**
 * Compile service rows into a `settings.pricing` node — ONE merge write.
 *
 * Pure. Takes plain rows (`{ key, label, unit, icon, rate? }`) and returns the
 * exact node shape priceBook() reads, so the caller's whole job is:
 *
 * `defaultDurMin` ON AN INPUT ROW IS IGNORED, deliberately. Duration is a
 * compiled scheduling hint with no validated settings path behind it; writing
 * one into `settings.pricing.catalog.<key>` would create a key the settings
 * manifest does not own and no editor can reach or clear. Trade-level duration
 * has a real home at `settings.trade.jobMinutes`.
 *
 *     const { pricing } = pricingFromServices(kit.services);
 *     await patchData({ settings: { pricing } });
 *
 * A ROW WITH NO `rate` WRITES NO RATE. That is the important behaviour and it
 * is deliberate: starter kits ship no prices (a wrong default price on a real
 * quote is a real loss), so the seeded service arrives unpriced. Unpriced +
 * custom reads as $0 in the pickers until the operator sets a rate; unpriced +
 * compiled falls through to the compiled rate exactly as an untouched workspace
 * does today. Onboarding is expected to collect the numbers before a document
 * can be sent — `unpricedServices()` in starterKits.js is that list.
 *
 * @param {Array<object>} services rows, in the order they should display
 * @param {{ hideCompiled?: boolean, includeOrder?: boolean }} [opts]
 *   hideCompiled (default true) — flag every compiled CATALOG service the rows
 *     do NOT re-use as `hidden`, so a landscaper's pickers do not offer window
 *     cleaning. The services are hidden, never deleted: the price-book editor
 *     still lists them under "restore".
 *   includeOrder (default true) — write the display order.
 * @returns {{ pricing: {catalog: object, order?: string[]},
 *             applied: Array<{key:string, known:boolean, priced:boolean}>,
 *             skipped: Array<{key:string, why:string}>,
 *             hidden: string[] }}
 */
export function pricingFromServices(services, opts = {}) {
  const hideCompiled = opts.hideCompiled !== false;
  const includeOrder = opts.includeOrder !== false;
  const compiled = new Map(CATALOG.map(c => [c.key, c]));

  const catalogNode = {};
  const applied = [];
  const skipped = [];
  const hidden = [];
  const order = [];
  const seen = new Set();

  for (const raw of Array.isArray(services) ? services : []) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    if (!src) { skipped.push({ key: '', why: 'not-a-row' }); continue; }

    const stated = typeof src.key === 'string' ? src.key.trim() : '';
    const key = stated || slugifyServiceKey(src.label, seen);
    if (!isServiceKey(key)) {
      skipped.push({ key: stated || String(src.label || ''), why: 'unusable-key' });
      continue;
    }
    if (seen.has(key)) { skipped.push({ key, why: 'duplicate' }); continue; }
    // The whole book lives in one Firestore doc. The cap is the editor's, and a
    // kit that trips it is a kit that is too big, not a book to silently trim.
    if (seen.size >= PRICE_BOOK_LIMITS.maxServices) {
      skipped.push({ key, why: 'over-max-services' });
      continue;
    }

    const known = compiled.get(key) || null;
    const entry = {};
    // Only write what DIFFERS from the compiled service. Re-stating a compiled
    // label as an override would turn a future rename in code into a value the
    // operator has to un-set by hand.
    const label = cleanStr(src.label, PRICE_BOOK_LIMITS.maxLabelLen);
    if (label && label !== known?.label) entry.label = label;
    const unit = cleanStr(src.unit, PRICE_BOOK_LIMITS.maxUnitLen);
    if (unit && unit !== known?.unit) entry.unit = unit;
    const icon = CATALOG_ICONS.includes(src.icon) ? src.icon : null;
    if (icon && icon !== known?.icon) entry.icon = icon;

    const rate = seedableRate(src.rate);
    if (rate != null) entry.rate = rate;
    else if (src.rate != null) skipped.push({ key, why: 'unusable-rate' });

    if (!known) entry.custom = true;
    // A compiled service the kit re-uses unchanged needs no node at all —
    // `order` alone carries it, and it keeps resolving from CATALOG.
    if (Object.keys(entry).length > 0) catalogNode[key] = entry;

    seen.add(key);
    order.push(key);
    applied.push({ key, known: !!known, priced: rate != null });
  }

  if (hideCompiled) {
    for (const item of CATALOG) {
      if (seen.has(item.key)) continue;
      catalogNode[item.key] = { ...(catalogNode[item.key] || {}), hidden: true };
      hidden.push(item.key);
    }
  }

  const pricing = { catalog: catalogNode };
  if (includeOrder && order.length > 0) pricing.order = order.slice();
  return { pricing, applied, skipped, hidden };
}

/**
 * The unit vocabulary to offer, given a trade's own units.
 *
 * CATALOG_UNITS is the window-cleaning phone keyboard: "per window", "per
 * screen". A gutter crew types "per linear ft" and a roofer types "per square"
 * just as often, and both are legal today only through the editor's free-text
 * escape hatch. This unions the compiled list with a kit's units, keeping the
 * compiled ones first (they are what the current business types) and dropping
 * anything the price-book editor could not store.
 *
 * Additive: called with nothing, it returns exactly CATALOG_UNITS.
 *
 * @param {Iterable<string>} [extra] the trade's units, in its own order
 * @returns {string[]}
 */
export function unitOptions(extra = []) {
  const out = [...CATALOG_UNITS];
  const seen = new Set(out);
  for (const raw of extra || []) {
    const u = cleanStr(raw, PRICE_BOOK_LIMITS.maxUnitLen);
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}
