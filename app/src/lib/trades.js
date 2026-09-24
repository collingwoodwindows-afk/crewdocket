// CrewDocket — the trade vocabulary layer.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHY THIS EXISTS
// ═══════════════════════════════════════════════════════════════════════════
// business.js answers "WHO is this business" — the name, the phone, the
// e-transfer address. This module answers the other half: "WHAT DOES THIS
// BUSINESS DO", and therefore what the product is allowed to call things.
//
// A landscaper cannot read a screen that says "By cleaner". A roofer cannot
// send a customer a line item that says "Window cleaning service". A pool
// company's client page cannot say "no cleans yet". Today the product says all
// three, in roughly a hundred places, because it grew inside one window-cleaning
// business and its vocabulary is that business's vocabulary.
//
// This module is the SEAM for that vocabulary. It is the one place that knows
// a worker is called a "cleaner" here and a "technician" there, that a unit of
// work is "a clean" here and "a visit" there, and what a plausible service list
// looks like for each trade.
//
// ═══════════════════════════════════════════════════════════════════════════
// IT DOES NOT EDIT A SINGLE CONSUMER. THAT IS DELIBERATE.
// ═══════════════════════════════════════════════════════════════════════════
// Every hard-coded "Cleaner", "clean" and "Window Cleaning" listed in the
// DAMAGE INVENTORY at the bottom of this file is still there and still winning.
// Sweeping fifty components in one pass, while other work is in flight in those
// same files, is how a codebase gets corrupted. The sweep is a later, deliberate
// wave that takes one surface at a time and reads the rendered result.
//
// UNTIL THEN THIS MODULE COSTS NOTHING AND CHANGES NOTHING. With no settings
// installed — which is the state of the live business today — every resolver
// below returns the exact word the app already renders.
//
// ═══════════════════════════════════════════════════════════════════════════
// THE NON-NEGOTIABLE INVARIANT: AN UNSET TRADE IS TODAY'S APP
// ═══════════════════════════════════════════════════════════════════════════
// `DEFAULT_TRADE_KEY` is 'window-cleaning', not 'general'. An operator who has
// never opened the trade setting — Sam — resolves to the window-cleaning
// profile, whose every noun is the literal already compiled into the component
// it replaces. 'general' exists as an explicit choice for a trade this registry
// does not name, and as the per-FIELD fallback when a named trade omits a noun.
// It is never what an unset setting lands on. Changing that one constant would
// silently re-word the live business's whole UI.
//
// ═══════════════════════════════════════════════════════════════════════════
// IMPORT DIRECTION — READ BEFORE ADDING AN IMPORT
// ═══════════════════════════════════════════════════════════════════════════
// This module is a LEAF, exactly like pay.js, catalog.js and business.js. It
// imports format.js (dependency-free) and catalog.js (which imports nothing).
// It must NEVER import settings.svelte.js or store.svelte.js:
//
//   • settings.svelte.js statically imports catalog.js, so catalog → trades →
//     settings would close an ESM cycle through a module settings already
//     depends on. That cycle is a temporal-dead-zone ReferenceError at boot the
//     first time a settings spec computes a `default:` at module-eval time —
//     the same trap documented at the top of catalog.js and settings.svelte.js.
//   • The customer-facing public chunk (PublicApp → InvoicePublic/QuotePublic)
//     will read `serviceLineLabel()` for its line-item fallback. A settings
//     import here would drag the entire admin data layer into the page an
//     unauthenticated customer downloads.
//
// The owner's settings arrive through installTradeResolvers() below, pushed in
// by main.js at admin boot — the same composition-root pattern pay, catalog and
// business use, for the same reason. Keep it that way:
//
//   • COMPONENTS call these resolvers directly. They read `store.settings`,
//     which is `$state`, so a `$derived` that calls `workerNoun()` re-runs the
//     instant the operator picks a different trade.
//   • PURE HELPERS take the word as an argument. crewStatement.js should grow a
//     `{ workerNoun }` parameter, not an import of this file.
//   • NEVER push a plain word into a module-level variable and read it in a
//     `$derived`. A `$derived` has no dependency on a plain module binding and
//     the label would stay stale until something unrelated invalidated it.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHAT THIS IS NOT
// ═══════════════════════════════════════════════════════════════════════════
// NOT THE PRICE BOOK. catalog.js owns the live price book, composed from the
// compiled CATALOG plus the owner's `settings.pricing` overrides, and it stays
// the only module that answers "what does this service cost". What lives here
// is a SEED — the list of services a new operator in a given trade would
// otherwise type in by hand on their first evening. Every seed rate outside
// window cleaning is `null`, on purpose. See "RATES ARE NOT INVENTED" below.
//
// NOT THE DATA MODEL. A job's assignee is stored at `job.cleaner`, the payout
// snapshot at `job.cleanerPayout`, the applied rate at `job.cleanerPctApplied`,
// and the crew-rate settings live under `pay.cleanerPct.*`. Those are FIELD
// NAMES in a live Firestore document with years of history in it. Renaming any
// of them is a data migration with a dual-read window, not a vocabulary change,
// and this module deliberately does not pretend otherwise. Nothing here reads
// or writes a Firestore field.
//
// NOT THE ROLE SYSTEM. `role: 'cleaner'` is an auth claim minted by
// functions/index.js and read by firestore.js, store.svelte.js and every
// permission gate in the app. It is an identifier, not a word on a screen. The
// LABEL rendered for that role is what this module replaces; the claim string
// stays 'cleaner' forever, or until a coordinated auth migration says otherwise.
//
// ═══════════════════════════════════════════════════════════════════════════
// RATES ARE NOT INVENTED
// ═══════════════════════════════════════════════════════════════════════════
// Every seed service outside window cleaning carries `rate: null`.
//
// This is not laziness — it is the only defensible answer. A gutter job in
// Collingwood, a gutter job in Phoenix and a gutter job in a coastal town with
// three storeys of cedar are three different prices, and a number typed into
// this file by someone who has never quoted that work would be WORSE than an
// empty field: an empty field asks the operator a question, and a wrong number
// answers it for them. Operators price against their market, their drive time,
// their insurance and their crew cost. None of those are knowable here.
//
// What IS knowable, and what this file therefore encodes, is the SHAPE:
//
//   • the LINE ITEMS a trade actually bills — the vocabulary of the invoice
//   • the UNIT each one is normally sold in — per window, per linear foot, per
//     square, per visit, per hour. The unit is the load-bearing part: getting
//     "gutter cleaning is sold per linear foot, not flat" right is most of what
//     a new operator needs, and it is a fact about the trade, not the market.
//   • whether the item is normally a MINIMUM-bearing job (a truck roll costs
//     the same whether the job is $80 or $800)
//
// WHERE THE REAL RATES COME FROM, in the order the product should ask:
//   1. The operator, at onboarding — they already know their prices; the seed's
//      job is to save them typing the LIST, not to guess the NUMBERS.
//   2. `settings.pricing.catalog.<key>.rate`, written by saveSetting() through
//      the settings manifest, range-checked and rounded to cents in the
//      settings layer. This is the live source of truth from then on.
//   3. The compiled CATALOG in catalog.js — the fallback, and the only place in
//      this codebase that holds real money, because those twelve numbers are
//      the live business's actual price list.
//
// A consumer that seeds a price book from `tradeServices()` MUST treat a null
// rate as "ask the operator", never as zero. `priceBook()` in catalog.js
// already reads a custom service with no rate as 0; a seeder that writes nulls
// straight into `settings.pricing` would silently create a book full of free
// services. Filter or prompt — do not write.
//
// ═══════════════════════════════════════════════════════════════════════════
// STORAGE SHAPE
// ═══════════════════════════════════════════════════════════════════════════
//   cwc/data → settings.trade: {
//     key: 'landscaping',          ← one of TRADE_KEYS; anything else is ignored
//     jobMinutes: 90,              ← default booking length override
//     vocabulary: {                ← per-word overrides, layered ON TOP of the
//       worker: 'sprayer',            trade profile. For the operator whose
//       workerPlural: 'sprayers',     trade we named but whose crew calls
//       job: 'application',           itself something else — and for the
//       jobPlural: 'applications',    operator whose trade we did not name at
//       jobVerb: 'treat',             all, who picks 'general' and then writes
//       service: 'lawn treatment',    their own six words.
//       serviceTitle: 'Lawn Treatment',
//       crew: 'crew',
//       crewPlural: 'crews'
//     }
//   }
//
// SPARSE BY DESIGN, exactly like the rest of the settings map: a key exists only
// where the operator deliberately set one, and every resolver falls through to
// the trade profile when it is missing OR malformed, and from there to the
// compiled window-cleaning default. A corrupt settings value can never do worse
// than leave the app on today's words.
//
// SETTINGS NAMESPACE NOTE: this lives at `settings.trade`, NOT under
// `settings.business`. business.js owns `business.*` and its resolvers read that
// node exclusively; adding a key there from a second module is how two files
// start disagreeing about a namespace. Trade is what the business DOES, which is
// adjacent to identity but not the same thing.

import { coerceText } from './format.js';
import {
  CATALOG,
  CATALOG_UNITS,
  pricingFromServices,
  serviceMinutes,
  DEFAULT_JOB_MINUTES,
  SERVICE_MINUTES_MAX
} from './catalog.js';

// ───────────────────────────────────────────────────────────────────────────
// The settings feed — installed, not imported
//
// main.js (the composition root) pushes the settings reader in at admin boot,
// exactly as it does for pay.js, catalog.js and business.js. A FUNCTION, NOT A
// VALUE: it reads `store.settings` ($state) at call time, so a `$derived` that
// calls workerNoun() re-runs the moment the operator saves.
//
// UNINSTALLED — the customer-facing public chunk, or a settings chunk that
// failed to load — every resolver falls through to the window-cleaning profile.
// For the public page that is not a downgrade: the customer is unauthenticated
// and cwc/data requires auth, so the store-fed overrides were ALWAYS empty
// there; the page has rendered compiled literals since day one.
// ───────────────────────────────────────────────────────────────────────────

let _rawOverride = null;

/** Wired by main.js installOwnerSettings() before the admin app mounts.
 *  @param {{ rawOverride?: (path: string) => unknown }} [resolvers] */
export function installTradeResolvers({ rawOverride } = {}) {
  if (typeof rawOverride === 'function') _rawOverride = rawOverride;
  return tradeResolverStatus();
}

/** Restore pure compiled behaviour. Exists for tests and for a panic switch. */
export function resetTradeResolvers() {
  _rawOverride = null;
  return tradeResolverStatus();
}

/** DEV visibility — same contract as businessResolverStatus(). */
export function tradeResolverStatus() {
  const missing = _rawOverride ? [] : ['rawOverride'];
  return { installed: missing.length === 0, missing };
}

/** The operator's stored value at `settings.<path>`, or undefined when no
 *  settings reader is installed — which every resolver treats exactly like an
 *  empty settings map. Never throws: a resolver that blows up mid-render would
 *  take a screen down over a word. */
function rawOverride(path) {
  if (!_rawOverride) return undefined;
  try { return _rawOverride(path); } catch { return undefined; }
}

// ═══════════════════════════════════════════════════════════════════════════
// THE UNIT VOCABULARY
//
// CATALOG_UNITS (catalog.js) is what the price-book editor offers first, and
// every unit it lists is reproducible by that picker. The trades below need
// units it does not have — "per linear foot" for gutters, "per square" for
// roofing, "per fixture" for HVAC. Those are still LEGAL (the price-book editor
// keeps a free-text escape hatch, PRICE_BOOK_LIMITS.maxUnitLen 24) but a picker
// built from CATALOG_UNITS alone will not offer them.
//
// TRADE_UNITS is the superset. A units picker that wants to serve every trade
// should read `unitsForTrade()` — CATALOG_UNITS first, so nothing about the
// existing editor changes, then the extra units this trade actually uses.
// ═══════════════════════════════════════════════════════════════════════════

/** Units this registry uses beyond CATALOG_UNITS. Each stays inside
 *  PRICE_BOOK_LIMITS.maxUnitLen (24) so it can be saved as typed. */
export const TRADE_UNITS = Object.freeze([
  'per linear foot',
  'per square',        // roofing: 100 sq ft
  'per storey',
  'per fixture',
  'per unit',
  'per opening',
  'per panel',
  'per yard',
  'per tree',
  'per month',
  'per season',
  'per gallon'
]);

/** Every unit any trade in this registry may name, de-duplicated, with
 *  CATALOG_UNITS first so an existing service never shows a unit the current
 *  price-book picker cannot reproduce. */
export const ALL_UNITS = Object.freeze(
  Array.from(new Set([...CATALOG_UNITS, ...TRADE_UNITS]))
);

// ═══════════════════════════════════════════════════════════════════════════
// THE REGISTRY
//
// One record per trade. Read the field notes once — every trade below fills the
// same eleven slots, and a consumer only ever asks for one of them.
//
//   key            stable identifier. Stored in settings, never rendered.
//   name           the trade's display name, for the picker.
//   worker/-Plural what ONE person who does the work is called. Replaces every
//                  rendered "Cleaner" / "Cleaners". LOWERCASE in the record;
//                  capitalisation is the caller's, via the `cap` option, so the
//                  same noun serves a column header and a mid-sentence clause.
//   crew/-Plural   what a TEAM is called. 'crew' for almost everyone — it is
//                  already the neutral word this app uses for the roster, which
//                  is why routes/Crew.svelte and the settings crew-pay group
//                  need no change at all.
//   job/-Plural    one unit of delivered work, as a COUNTABLE noun. This is the
//                  word in "3 cleans this year", "days between cleans", "last
//                  clean", "no cleans yet". The single most-rendered trade word
//                  in the app and the one that reads most obviously wrong to
//                  another trade.
//   jobVerb        the transitive verb for doing the work: "we'll clean them",
//                  "we'll mow it". Used in message copy, not chrome.
//   service        the service phrase in running prose, lowercase: "happy to
//                  help with window cleaning".
//   serviceTitle   the same phrase title-cased, as a DATA DEFAULT — this is
//                  what lands in `job.service` when nothing else is known, and
//                  what a "Service" input shows as its placeholder.
//   serviceLine    the invoice/quote line-item description fallback: "Window
//                  cleaning service". Rendered on customer documents.
//   conditions     what the weather strip is rating. Window cleaning says
//                  "Cleaning conditions"; a roofer wants "Roofing conditions";
//                  an HVAC tech does not care at all — see weatherCritical.
//   weatherCritical  whether the forecast changes the day's plan. Drives
//                  whether the weather strip is worth its vertical space, not
//                  whether it renders correctly.
//   jobMinutes     default booking length, in minutes. QuickSchedule and the
//                  calendar need a number; 120 is today's for window cleaning.
//   fields         trade-specific facts worth capturing on a client or a job.
//                  NOT WIRED — no component reads these yet, and no Firestore
//                  field exists for any of them. Named here because they are
//                  the difference between "a CRM that has been configured" and
//                  "a CRM built for this trade": a roofer without a pitch and a
//                  storey count cannot quote from the office, and a pool company
//                  without a volume cannot dose a chemical. See the FIELDS note
//                  below the registry for the storage question they raise.
//   services       the seed line items. `rate: null` everywhere except window
//                  cleaning — see "RATES ARE NOT INVENTED" at the top.
//
// ICONS are restricted to CATALOG_ICONS names ('sparkle', 'eye', 'home',
// 'building', 'star', 'menu', 'sun', 'cloud'). Icon.svelte renders an unknown
// name as nothing, which reads as a broken row, and priceBook() already drops
// an icon outside that list. Do not add a name here without adding the glyph.
// ═══════════════════════════════════════════════════════════════════════════

/** Seed row helper. Keeps every service literal to the fields that vary and
 *  makes the null rate impossible to forget. */
function svc(key, label, unit, icon, opts = {}) {
  return Object.freeze({
    key,
    label,
    /** Placeholder. The operator sets the real number — see the header note. */
    rate: null,
    unit,
    icon,
    /** True when the trade normally carries a call-out minimum on this item:
     *  the truck roll costs the same whether the job is small or large. Purely
     *  advisory — nothing computes with it. */
    minimumBearing: opts.minimumBearing === true
  });
}

const TRADE_PROFILES = Object.freeze({

  // ── The house trade. Every word below is the literal the app renders today.
  //    Changing one of these changes the live business's UI. ────────────────
  'window-cleaning': Object.freeze({
    key: 'window-cleaning',
    name: 'Window cleaning',
    worker: 'cleaner',
    workerPlural: 'cleaners',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'clean',
    jobPlural: 'cleans',
    jobVerb: 'clean',
    service: 'window cleaning',
    serviceTitle: 'Window Cleaning',
    serviceLine: 'Window cleaning service',
    conditions: 'Cleaning conditions',
    weatherCritical: true,
    jobMinutes: 120,
    fields: Object.freeze(['storeys', 'window count', 'screens', 'ladder access', 'pets on site']),
    // THE ONE TRADE WITH REAL RATES, and they are not written here — they are
    // catalog.js's compiled CATALOG, which is the live business's actual price
    // list. Duplicating those twelve numbers into this file would create a
    // second source of truth for money, which is exactly what catalog.js's
    // header forbids. `tradeServices('window-cleaning')` returns CATALOG rows
    // reshaped to the seed shape, rates intact.
    services: null
  }),

  'pressure-washing': Object.freeze({
    key: 'pressure-washing',
    name: 'Pressure washing',
    worker: 'technician',
    workerPlural: 'technicians',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'wash',
    jobPlural: 'washes',
    jobVerb: 'wash',
    service: 'pressure washing',
    serviceTitle: 'Pressure Washing',
    serviceLine: 'Pressure washing service',
    conditions: 'Washing conditions',
    weatherCritical: true,
    jobMinutes: 180,
    fields: Object.freeze(['surface type', 'square footage', 'water source', 'surface age', 'sealing after']),
    services: Object.freeze([
      svc('house-wash',   'House wash',              'per sq ft',   'home',     { minimumBearing: true }),
      svc('soft-wash',    'Soft wash — siding',      'per sq ft',   'sparkle',  { minimumBearing: true }),
      svc('driveway',     'Driveway',                'per sq ft',   'home'),
      svc('deck-patio',   'Deck / patio',            'per sq ft',   'home'),
      svc('roof-wash',    'Roof soft wash',          'per square',  'home',     { minimumBearing: true }),
      svc('fence',        'Fence',                   'per linear foot', 'menu'),
      svc('concrete-seal','Concrete sealing',        'per sq ft',   'sparkle'),
      svc('rust-removal', 'Rust / stain removal',    'per hour',    'sparkle'),
      svc('graffiti',     'Graffiti removal',        'per hour',    'sparkle',  { minimumBearing: true }),
      svc('callout',      'Call-out minimum',        'flat',        'star',     { minimumBearing: true })
    ])
  }),

  landscaping: Object.freeze({
    key: 'landscaping',
    name: 'Landscaping',
    worker: 'crew member',
    workerPlural: 'crew members',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'visit',
    jobPlural: 'visits',
    jobVerb: 'service',
    service: 'landscaping',
    serviceTitle: 'Landscaping',
    serviceLine: 'Landscaping service',
    conditions: 'Working conditions',
    weatherCritical: true,
    jobMinutes: 90,
    fields: Object.freeze(['lot size', 'property type', 'gate code', 'irrigation zones', 'dogs on property']),
    services: Object.freeze([
      svc('mowing',       'Mowing',                  'per visit',   'sparkle'),
      svc('trim-edge',    'Trimming + edging',       'per visit',   'menu'),
      svc('spring-clean', 'Spring cleanup',          'flat',        'sun',      { minimumBearing: true }),
      svc('fall-clean',   'Fall cleanup',            'flat',        'cloud',    { minimumBearing: true }),
      svc('mulch',        'Mulch install',           'per yard',    'home'),
      svc('hedge',        'Hedge / shrub trimming',  'per hour',    'menu'),
      svc('aerate',       'Aeration',                'per sq ft',   'sparkle'),
      svc('fertilize',    'Fertilizing',             'per visit',   'sparkle'),
      svc('sod',          'Sod install',             'per sq ft',   'home'),
      svc('tree-prune',   'Tree pruning',            'per tree',    'star'),
      svc('snow',         'Snow clearing',           'per visit',   'cloud'),
      svc('maintenance',  'Seasonal maintenance plan', 'per season', 'star')
    ])
  }),

  gutters: Object.freeze({
    key: 'gutters',
    name: 'Gutters & eavestrough',
    worker: 'technician',
    workerPlural: 'technicians',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'service',
    jobPlural: 'services',
    jobVerb: 'clear',
    service: 'gutter cleaning',
    serviceTitle: 'Gutter Cleaning',
    serviceLine: 'Gutter cleaning service',
    conditions: 'Working conditions',
    weatherCritical: true,
    jobMinutes: 120,
    fields: Object.freeze(['storeys', 'linear feet', 'roof pitch', 'guard type', 'ladder access']),
    services: Object.freeze([
      svc('gutter-clean',  'Gutter cleaning',        'per linear foot', 'home',  { minimumBearing: true }),
      svc('downspouts',    'Downspout flush',        'each',        'menu'),
      svc('guard-install', 'Gutter guard install',   'per linear foot', 'home'),
      svc('gutter-repair', 'Gutter repair',          'per hour',    'menu'),
      svc('resecure',      'Re-secure / re-pitch',   'per linear foot', 'menu'),
      svc('gutter-wash',   'Gutter face wash',       'per linear foot', 'sparkle'),
      svc('roof-debris',   'Roof debris removal',    'flat',        'home',     { minimumBearing: true }),
      svc('inspection',    'Inspection + photo report', 'flat',     'eye'),
      svc('storey-surcharge', 'Third-storey surcharge', 'per storey', 'star')
    ])
  }),

  painting: Object.freeze({
    key: 'painting',
    name: 'Painting',
    worker: 'painter',
    workerPlural: 'painters',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'job',
    jobPlural: 'jobs',
    jobVerb: 'paint',
    service: 'painting',
    serviceTitle: 'Painting',
    serviceLine: 'Painting service',
    conditions: 'Painting conditions',
    weatherCritical: true,
    jobMinutes: 480,
    fields: Object.freeze(['rooms', 'square footage', 'coats', 'colour codes', 'paint supplied by', 'surface prep']),
    services: Object.freeze([
      svc('interior-wall', 'Interior — walls',       'per sq ft',   'home'),
      svc('interior-trim', 'Interior — trim + doors', 'per opening', 'menu'),
      svc('ceilings',      'Ceilings',               'per sq ft',   'home'),
      svc('exterior-body', 'Exterior — body',        'per sq ft',   'home',     { minimumBearing: true }),
      svc('exterior-trim', 'Exterior — trim',        'per linear foot', 'menu'),
      svc('deck-stain',    'Deck staining',          'per sq ft',   'sparkle'),
      svc('cabinets',      'Cabinet refinishing',    'per opening', 'star'),
      svc('prep-repair',   'Prep + drywall repair',  'per hour',    'menu'),
      svc('pressure-prep', 'Pressure wash prep',     'flat',        'sparkle'),
      svc('materials',     'Materials',              'flat',        'star'),
      svc('colour-consult','Colour consultation',    'flat',        'eye')
    ])
  }),

  hvac: Object.freeze({
    key: 'hvac',
    name: 'HVAC',
    worker: 'technician',
    workerPlural: 'technicians',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'service call',
    jobPlural: 'service calls',
    jobVerb: 'service',
    service: 'HVAC service',
    serviceTitle: 'HVAC Service',
    serviceLine: 'HVAC service',
    conditions: 'Working conditions',
    weatherCritical: false,
    jobMinutes: 90,
    fields: Object.freeze(['equipment make', 'model', 'serial', 'install date', 'filter size', 'refrigerant type', 'warranty expiry']),
    services: Object.freeze([
      svc('diagnostic',    'Diagnostic call',        'flat',        'eye',      { minimumBearing: true }),
      svc('furnace-tune',  'Furnace tune-up',        'per unit',    'home'),
      svc('ac-tune',       'A/C tune-up',            'per unit',    'sun'),
      svc('filter',        'Filter replacement',     'each',        'menu'),
      svc('duct-clean',    'Duct cleaning',          'per unit',    'sparkle'),
      svc('coil-clean',    'Coil cleaning',          'per unit',    'sparkle'),
      svc('refrigerant',   'Refrigerant top-up',     'per hour',    'cloud'),
      svc('thermostat',    'Thermostat install',     'each',        'star'),
      svc('install',       'Equipment install',      'per unit',    'building', { minimumBearing: true }),
      svc('labour',        'Labour',                 'per hour',    'menu'),
      svc('maintenance',   'Maintenance plan',       'per season',  'star'),
      svc('emergency',     'After-hours call-out',   'flat',        'star',     { minimumBearing: true })
    ])
  }),

  roofing: Object.freeze({
    key: 'roofing',
    name: 'Roofing',
    worker: 'roofer',
    workerPlural: 'roofers',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'job',
    jobPlural: 'jobs',
    jobVerb: 'roof',
    service: 'roofing',
    serviceTitle: 'Roofing',
    serviceLine: 'Roofing service',
    conditions: 'Roofing conditions',
    weatherCritical: true,
    jobMinutes: 480,
    // 'squares' is the trade's own unit (100 sq ft) and the number every roofing
    // quote turns on; pitch and layers set the labour multiplier. A roofing CRM
    // that cannot record those three is a notes field with extra steps.
    fields: Object.freeze(['squares', 'roof pitch', 'existing layers', 'material', 'storeys', 'permit required', 'warranty term']),
    services: Object.freeze([
      svc('tear-off',      'Tear-off + disposal',    'per square',  'home',     { minimumBearing: true }),
      svc('asphalt',       'Asphalt shingle install', 'per square', 'home'),
      svc('metal',         'Metal roof install',     'per square',  'home'),
      svc('flat-roof',     'Flat / membrane roof',   'per square',  'building'),
      svc('underlayment',  'Underlayment + ice shield', 'per square', 'menu'),
      svc('flashing',      'Flashing + valleys',     'per linear foot', 'menu'),
      svc('vents',         'Vent install',           'each',        'menu'),
      svc('repair',        'Leak repair',            'per hour',    'sparkle',  { minimumBearing: true }),
      svc('inspection',    'Roof inspection + report', 'flat',      'eye'),
      svc('disposal',      'Disposal bin',           'flat',        'star'),
      svc('storey-surcharge', 'Steep / high surcharge', 'per square', 'star')
    ])
  }),

  pools: Object.freeze({
    key: 'pools',
    name: 'Pools & spas',
    worker: 'technician',
    workerPlural: 'technicians',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'visit',
    jobPlural: 'visits',
    jobVerb: 'service',
    service: 'pool service',
    serviceTitle: 'Pool Service',
    serviceLine: 'Pool service',
    conditions: 'Working conditions',
    weatherCritical: false,
    // Weekly route work: the visit is short, the ROUTE is the day. A pool
    // company's calendar is dozens of 30-minute stops, which is a real
    // difference in how the day sheet should read — noted, not built.
    jobMinutes: 30,
    fields: Object.freeze(['pool volume', 'pool type', 'sanitizer type', 'equipment make', 'gate code', 'filter type', 'heater']),
    services: Object.freeze([
      svc('weekly',        'Weekly service visit',   'per visit',   'sparkle'),
      svc('chemicals',     'Chemicals',              'flat',        'menu'),
      svc('open',          'Season opening',         'flat',        'sun',      { minimumBearing: true }),
      svc('close',         'Season closing',         'flat',        'cloud',    { minimumBearing: true }),
      svc('filter-clean',  'Filter clean',           'each',        'sparkle'),
      svc('vacuum',        'Vacuum + brush',         'per visit',   'sparkle'),
      svc('equipment',     'Equipment repair',       'per hour',    'menu'),
      svc('heater',        'Heater service',         'per unit',    'sun'),
      svc('liner',         'Liner replacement',      'flat',        'home',     { minimumBearing: true }),
      svc('drain-fill',    'Drain + refill',         'per gallon',  'cloud'),
      svc('inspection',    'Water test + report',    'flat',        'eye')
    ])
  }),

  'property-maintenance': Object.freeze({
    key: 'property-maintenance',
    name: 'Property maintenance',
    worker: 'technician',
    workerPlural: 'technicians',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'visit',
    jobPlural: 'visits',
    jobVerb: 'service',
    service: 'property maintenance',
    serviceTitle: 'Property Maintenance',
    serviceLine: 'Property maintenance service',
    conditions: 'Working conditions',
    weatherCritical: false,
    jobMinutes: 120,
    fields: Object.freeze(['property type', 'units', 'access instructions', 'key / lockbox', 'site contact', 'contract term']),
    services: Object.freeze([
      svc('inspection',    'Property inspection',    'per visit',   'eye'),
      svc('handyman',      'General repairs',        'per hour',    'menu',     { minimumBearing: true }),
      svc('common-area',   'Common area cleaning',   'per visit',   'sparkle'),
      svc('grounds',       'Grounds keeping',        'per visit',   'sparkle'),
      svc('snow',          'Snow + ice management',  'per visit',   'cloud'),
      svc('turnover',      'Unit turnover',          'per unit',    'building', { minimumBearing: true }),
      svc('seasonal',      'Seasonal maintenance',   'per season',  'star'),
      svc('emergency',     'Emergency call-out',     'flat',        'star',     { minimumBearing: true }),
      svc('contract',      'Maintenance contract',   'per month',   'star'),
      svc('materials',     'Materials',              'flat',        'menu')
    ])
  }),

  // ── The neutral fallback ─────────────────────────────────────────────────
  // For an operator whose trade this registry does not name, and the per-FIELD
  // fallback when a named trade omits a noun. Every word here is deliberately
  // colourless: 'job', 'crew member', 'service'. It reads as slightly generic,
  // which is the correct trade-off — generic is invisible, wrong is loud.
  //
  // NOT what an unset setting resolves to. See DEFAULT_TRADE_KEY.
  general: Object.freeze({
    key: 'general',
    name: 'General service',
    worker: 'crew member',
    workerPlural: 'crew members',
    crew: 'crew',
    crewPlural: 'crews',
    job: 'job',
    jobPlural: 'jobs',
    jobVerb: 'service',
    service: 'service',
    serviceTitle: 'Service',
    serviceLine: 'Service',
    conditions: 'Working conditions',
    weatherCritical: false,
    jobMinutes: 120,
    fields: Object.freeze(['property type', 'access instructions', 'site contact']),
    services: Object.freeze([
      svc('labour',      'Labour',              'per hour',  'menu'),
      svc('service-call','Service call',        'flat',      'star', { minimumBearing: true }),
      svc('materials',   'Materials',           'flat',      'menu'),
      svc('visit',       'Standard visit',      'per visit', 'sparkle'),
      svc('travel',      'Travel / trip charge','flat',      'star')
    ])
  })
});

// ═══════════════════════════════════════════════════════════════════════════
// THE STARTING NUMBERS — ANCHORS, NOT RATES, AND NEVER WRITTEN BY DEFAULT
// ═══════════════════════════════════════════════════════════════════════════
//
// READ THIS BEFORE USING A SINGLE NUMBER BELOW.
//
// These are not prices. They are not market rates. Nobody in this codebase has
// quoted a roof or a pool, and `docs/onboarding-design.md` §3 says so in its own
// words: *"Every rate below is a plausible Ontario starting number the operator
// overwrites in seconds… Do not put them on the marketing site."*
//
// So they are structurally marked, in four ways that a future consumer cannot
// accidentally undo:
//
//   1. THEY LIVE IN THEIR OWN MAP, named `anchors`, never on a service row and
//      never in a field called `rate`. A row in `services` still carries
//      `rate: null` and always will.
//   2. `TRADES[key].pricing` — the ready-to-WRITE settings node, the thing
//      onboarding hands to the batch writer — CONTAINS NO RATES AT ALL. Writing
//      the pack is a structural act: names, units, icons, order. A price book
//      arrives complete and unpriced, which asks the operator a question
//      instead of answering it for them.
//   3. Filling them in is a separate, explicitly-named call —
//      `pricingWithAnchors()` — whose whole contract is "the operator has SEEN
//      these numbers and pressed a button". It is not the default and it is not
//      reachable by omitting an option.
//   4. `ANCHOR_DISCLAIMER` is the sentence any UI that renders one of these
//      numbers must render beside it. It is exported so it cannot be
//      paraphrased into a claim.
//
// WHERE A NUMBER IS MISSING, THAT IS THE ANSWER, NOT AN OVERSIGHT. An anchor
// exists only where the spec's figure and this registry's UNIT describe the
// same measure at the same scale. Three examples of why that rule earns its
// keep, all real, all in the table below:
//
//   • gutter cleaning. The spec anchors it at $200 FLAT. This registry sells it
//     PER LINEAR FOOT, because that is the fact about the trade that a new
//     operator most needs (it is the first line of the gutters pack's own
//     note). $200 per linear foot on a 160-foot bungalow is a $32,000 quote.
//     No anchor.
//   • roof soft-wash. The spec says $0.45 per sq ft; this registry sells it per
//     SQUARE, which is 100 sq ft. Same measure, 100× scale. No anchor.
//   • pool liner. The spec anchors "liner-repair" at $195. This registry's row
//     is liner REPLACEMENT, which is a four-figure job. No anchor — and this is
//     the single best argument in the file for why a seeded number is more
//     dangerous than an empty field.
//
// `anchorGaps(key)` returns those omissions with their reasons, so an
// onboarding screen can say "we did not guess this one" rather than showing a
// silent blank.
// ═══════════════════════════════════════════════════════════════════════════

/** The sentence that must appear beside any anchor this module hands out.
 *  Exported so it is quoted, not paraphrased. */
export const ANCHOR_DISCLAIMER =
  'A starting point, not a market rate. Set your own price before you send anything.';

/**
 * Starting dollar figures, by trade key then service key.
 *
 * ABSENT KEY = WE DO NOT KNOW. See the block above and `anchorGaps()`.
 * Window cleaning is absent entirely and always will be: its numbers are the
 * live business's ACTUAL price list, compiled in catalog.js CATALOG, and they
 * are real money rather than a guess. `tradeServices('window-cleaning')`
 * already returns them.
 */
export const TRADE_ANCHORS = Object.freeze({
  'pressure-washing': Object.freeze({
    'house-wash': 0.35, driveway: 0.25, 'concrete-seal': 1.25, fence: 4, graffiti: 200
  }),
  gutters: Object.freeze({
    downspouts: 25, 'guard-install': 12, 'gutter-repair': 125, 'gutter-wash': 4,
    'roof-debris': 175, inspection: 95
  }),
  landscaping: Object.freeze({
    mowing: 65, 'spring-clean': 350, 'fall-clean': 400, mulch: 95, hedge: 85,
    aerate: 0.05, sod: 2.5, snow: 75
  }),
  painting: Object.freeze({
    'interior-wall': 3.5, ceilings: 2.75, 'interior-trim': 85, 'exterior-body': 4.25,
    'deck-stain': 3, cabinets: 175, 'prep-repair': 95, 'pressure-prep': 200,
    'colour-consult': 120
  }),
  hvac: Object.freeze({
    diagnostic: 129, 'furnace-tune': 179, 'ac-tune': 179, 'duct-clean': 450,
    filter: 45, thermostat: 250, labour: 145
  }),
  roofing: Object.freeze({
    inspection: 250, asphalt: 450, repair: 175
  }),
  pools: Object.freeze({
    weekly: 85, open: 425, close: 375, 'filter-clean': 145, vacuum: 95, equipment: 165
  }),
  general: Object.freeze({
    labour: 95, 'service-call': 125, travel: 45
  })
});

/** Why a service that COULD have carried a starting number does not. Keyed the
 *  same way as TRADE_ANCHORS. One short sentence per entry, written to be shown
 *  to an operator, not to a developer. */
export const ANCHOR_GAPS = Object.freeze({
  'pressure-washing': Object.freeze({
    'soft-wash': 'Priced like a house wash on most homes — but it is chemistry on a wall, and the wall is the variable.',
    'deck-patio': 'A deck and a patio are the same square foot and nowhere near the same price.',
    'roof-wash': 'Sold here by the square (100 sq ft). Anything quoted per sq ft is a hundred times off.',
    'rust-removal': 'Hourly here, because nobody can see the stain from an office.',
    callout: 'Your floor for showing up. It is your drive time, not ours.'
  }),
  gutters: Object.freeze({
    'gutter-clean': 'Sold here by the linear foot, which is the honest way. A flat number would be a different job.',
    resecure: 'Re-securing and re-pitching a run is not the same work as resealing a seam.',
    'storey-surcharge': 'What the third storey is worth to you.'
  }),
  landscaping: Object.freeze({
    'trim-edge': 'Sold here per visit; bed edging is sold by the foot. Two different lines.',
    'tree-prune': 'Per tree here. An hourly number would price a hedge and a maple the same.',
    fertilize: 'Depends entirely on product and program.',
    maintenance: 'A season is whatever you sell as a season.'
  }),
  painting: Object.freeze({
    'exterior-trim': 'By the foot, and it is all access.',
    materials: 'Yours at cost, or yours with a markup. Your call, not ours.'
  }),
  hvac: Object.freeze({
    'coil-clean': 'Varies with equipment and access.',
    refrigerant: 'Refrigerant is a commodity with a licence attached to it.',
    install: 'Equipment cost dominates; there is no useful average.',
    maintenance: 'A plan is a business model, not a price.',
    emergency: 'Hourly here, not flat. After-hours is your number.'
  }),
  roofing: Object.freeze({
    'tear-off': 'Layers and disposal decide this one.',
    metal: 'Material cost swings this too far to guess.',
    'flat-roof': 'Membrane systems price nothing like shingles.',
    underlayment: 'Rides with the deck condition.',
    flashing: 'Sold here by the foot; a flat repair number is a different job.',
    vents: 'Each here, and it depends what goes in.',
    disposal: 'A bin costs what your hauler charges.',
    'storey-surcharge': 'What steep and high are worth to you.'
  }),
  pools: Object.freeze({
    liner: 'This row is a liner REPLACEMENT — a four-figure job. Any small number here would be a repair, not a replacement.',
    chemicals: 'Cost plus whatever you carry.',
    heater: 'Depends on the unit.',
    'drain-fill': 'Water is billed by your municipality, not by us.',
    inspection: 'Often free, often folded into the visit.'
  }),
  general: Object.freeze({
    materials: 'Left blank on purpose. A seeded $0 is a service the picker quietly gives away.',
    visit: 'Whatever a standard call is worth to you.'
  })
});

// ───────────────────────────────────────────────────────────────────────────
// THE READY-TO-WRITE PRICING NODE
//
// `TRADES[key].pricing` is a complete `settings.pricing` node in the exact
// shape `priceBook()` has always read and the batch writer in
// routes/Settings.svelte (:116) already knows how to commit:
//
//     settings.pricing.catalog.<key>.{ label, unit, icon, custom, hidden }
//     settings.pricing.order[]
//
// It is built by catalog.js `pricingFromServices()`, which is the ONE compiler
// for this shape — writing a second one here is how two surfaces start
// disagreeing about a price book. Nothing new is stored, no reader learns a
// word, and no migration is involved: applying a pack is a settings write.
//
// NO `rate` KEY APPEARS ANYWHERE IN IT. See the anchors block above.
//
// WINDOW CLEANING IS THE PROOF. Its rows are the twelve compiled CATALOG
// services re-stated with their exact compiled label, unit and icon, so
// `pricingFromServices` writes no override for any of them and hides none of
// them. `TRADES['window-cleaning'].pricing` is therefore `{ catalog: {},
// order: [the twelve compiled keys in compiled order] }` — a node that resolves
// byte-for-byte identically to Sam's untouched workspace. Applying the house
// pack to the house business is a no-op, which is exactly the invariant this
// whole module is built on.
// ───────────────────────────────────────────────────────────────────────────

/** The seed rows for a profile, as plain `{key,label,unit,icon}` — never with a
 *  rate. Window cleaning (services: null) seeds from the compiled CATALOG. */
function seedRows(profile) {
  const rows = profile.services
    ? profile.services
    : CATALOG.map(c => ({ key: c.key, label: c.label, unit: c.unit, icon: c.icon }));
  // Strip everything the price-book compiler does not store, `rate` above all.
  return rows.map(r => ({ key: r.key, label: r.label, unit: r.unit, icon: r.icon }));
}

/** Deep-freeze the two levels of a pricing node so a consumer cannot mutate
 *  shared trade content on its way to a Firestore write. */
function freezePricing(pricing) {
  if (pricing && pricing.catalog) {
    for (const k of Object.keys(pricing.catalog)) Object.freeze(pricing.catalog[k]);
    Object.freeze(pricing.catalog);
  }
  if (Array.isArray(pricing?.order)) Object.freeze(pricing.order);
  return Object.freeze(pricing);
}

/**
 * THE REGISTRY — AND, AS OF 2026-08-03, THE ONLY ONE.
 *
 * Every record is its profile plus one compiled field, `pricing` — the
 * ready-to-write `settings.pricing` node for that trade. See the block above.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THIS OBJECT IS CANONICAL FOR EVERY TRADE FACT. THE OTHERS READ FROM IT.
 * ═══════════════════════════════════════════════════════════════════════════
 * Three files once held a trade table and they disagreed:
 *
 *   • THIS ONE — keys, display names, the vocabulary, the seed services with
 *     their units and icons, the ready-to-write price pack, the anchors, the
 *     default booking length, weatherCritical.
 *   • `workspace.svelte.js` — a second `TRADES` array with its own ids, its own
 *     labels ("Landscaping & lawn care" vs "Landscaping"), its own suggested
 *     service list ('Window Cleaning · Interior' first) and an id this file
 *     does not have ('other' where this file says 'general').
 *   • `business.js` — identity, which is a different question and stays there.
 *
 * THE CONFLICT THAT DECIDED IT: whichever list the onboarding wizard reads
 * becomes what a new tenant's persisted job, quote and invoice rows say
 * FOREVER. This file wins because it is already the one being persisted from —
 * `routes/Signup.svelte:52` reads `TRADES` from here ("that module owns the
 * trade registry"), `lib/seed.js:58` reads `TRADES`, `DEFAULT_TRADE_KEY` and
 * `tradeServices()` from here, and `TRADES[key].pricing` is the only node in
 * the codebase shaped for `patchData({ settings: { pricing } })`. The
 * workspace array had zero importers.
 *
 * WHAT MOVED: `workspace.svelte.js` no longer holds a trade table. Its ids,
 * labels, suggested services and team noun are COMPILED from this object at
 * module load. It keeps only the four chrome words this file has no slot for
 * (quote, quotes, asset, verbPast). Adding a trade here adds it there.
 *
 * SO: A TRADE FACT GOES IN EXACTLY ONE PLACE — HERE. If you find yourself
 * typing a trade's name, service list or vocabulary into another file, that is
 * the bug this ruling exists to prevent.
 */
export const TRADES = Object.freeze(Object.fromEntries(
  Object.entries(TRADE_PROFILES).map(([key, profile]) => {
    const { pricing } = pricingFromServices(seedRows(profile));
    return [key, Object.freeze({ ...profile, pricing: freezePricing(pricing) })];
  })
));

/** Every trade key, in picker order — house trade first, neutral last. */
export const TRADE_KEYS = Object.freeze([
  'window-cleaning',
  'pressure-washing',
  'gutters',
  'landscaping',
  'painting',
  'roofing',
  'hvac',
  'pools',
  'property-maintenance',
  'general'
]);

/**
 * The trade an operator who has never touched the setting resolves to.
 *
 * DO NOT CHANGE THIS TO 'general'. It is 'window-cleaning' so that the live
 * business — which has no `settings.trade` node and never will unless Sam sets
 * one — keeps rendering the exact words it renders today. This constant is the
 * whole byte-identical guarantee.
 */
export const DEFAULT_TRADE_KEY = 'window-cleaning';

/** `{ key, name }` rows for a trade picker, in TRADE_KEYS order. */
export const TRADE_OPTIONS = Object.freeze(
  TRADE_KEYS.map(k => Object.freeze({ key: k, name: TRADES[k].name }))
);

// ───────────────────────────────────────────────────────────────────────────
// A NOTE ON `fields`, BEFORE ANYONE WIRES THEM
//
// Every `fields` array above is advisory. Nothing reads it, and there is no
// Firestore field behind a single entry. Making them real is NOT a vocabulary
// change and must not ride along with the sweep:
//
//   • They are per-CLIENT for some trades (pool volume, equipment serial) and
//     per-JOB for others (squares, coats, surface type). Two different homes.
//   • The whole CRM lives in ONE Firestore document (`cwc/data`) — see
//     docs/engineering-review.md. Adding a free-form map per client to a fat doc
//     that is already the structural blocker is the wrong order of operations.
//     Custom fields land AFTER the collection migration, not before.
//   • A trade change would then orphan data: an operator who switches from
//     roofing to gutters has `squares` on every client and no screen that shows
//     it. Orphaned custom fields must be readable and exportable, never dropped.
//
// So: read this list as a product spec for a later wave, not as a schema.
// ───────────────────────────────────────────────────────────────────────────

// ═══════════════════════════════════════════════════════════════════════════
// RESOLUTION
//
// Three layers, in order. Each falls through to the next; the last one is
// always a compiled literal, so no resolver can ever return empty and leave a
// hole mid-sentence.
//
//   1. `settings.trade.vocabulary.<word>`  — the operator's own word
//   2. TRADES[activeKey].<word>            — the trade profile
//   3. TRADES[DEFAULT_TRADE_KEY].<word>    — today's window-cleaning literal
//
// Layer 3 is the reason an unset trade is byte-identical, and the reason a
// corrupt settings write degrades to shipped behaviour rather than to a blank.
// ═══════════════════════════════════════════════════════════════════════════

/** Longest word we will accept as an override. A noun, not an essay: it lands
 *  in table headers and 375px-wide chips, and a 200-character "worker" would
 *  destroy every layout it touched. */
const MAX_WORD_LEN = 32;

/**
 * A usable vocabulary word: short, single-line, no markup-ish characters.
 *
 * Returns null on anything else, which sends the caller to the next layer.
 * Deliberately stricter than `coerceText` (200 chars) because these strings are
 * layout-bearing, and deliberately NOT an allow-list of letters only — trades
 * legitimately say "service call", "crew member", "A/C tech".
 */
export function coerceWord(v) {
  // A WORD IS A STRING, AND ONLY A STRING. `coerceText` accepts anything that
  // is not null or an object and runs it through String() — so a `true` or a
  // `42` stored at `settings.trade.vocabulary.worker` came back as the words
  // "true" and "42", which then rendered capitalised as a column header
  // ("True"). Found by v2/scripts/tenancy-identity.test.mjs's hostile-settings
  // pass on 2026-08-03. That coercion is right for an identity field (a phone
  // number typed as a number is salvageable) and wrong for a noun: there is no
  // reading of a boolean that is a word somebody meant to type. The settings
  // kind behind these paths is `text`, so nothing legitimate is refused here.
  if (typeof v !== 'string') return null;
  const s = coerceText(v);
  if (!s || s.length > MAX_WORD_LEN) return null;
  if (/[<>{}\\|`$]/.test(s)) return null;
  return s;
}

/** The stored `settings.trade.vocabulary` node, or null. */
function vocabularyNode() {
  const node = rawOverride('trade.vocabulary');
  return (node && typeof node === 'object' && !Array.isArray(node)) ? node : null;
}

/**
 * The trade key in force.
 *
 * An unknown, missing or malformed stored key resolves to DEFAULT_TRADE_KEY —
 * never to 'general' — so a typo in the settings document cannot re-word the
 * live business's UI. Case- and whitespace-tolerant on read.
 */
export function tradeKey() {
  const raw = rawOverride('trade.key');
  const s = coerceText(raw);
  if (!s) return DEFAULT_TRADE_KEY;
  const k = s.toLowerCase().trim();
  return Object.prototype.hasOwnProperty.call(TRADES, k) ? k : DEFAULT_TRADE_KEY;
}

/** The whole trade record in force. Frozen; never null. */
export function trade() {
  return TRADES[tradeKey()] || TRADES[DEFAULT_TRADE_KEY];
}

/** The trade's display name — "Window cleaning", "Roofing". */
export function tradeName() {
  return trade().name;
}

/** True when the operator has explicitly chosen a trade other than the
 *  compiled default. Lets a settings screen say "using the default" honestly
 *  rather than showing a picked value nobody picked. */
export function tradeIsSet() {
  const s = coerceText(rawOverride('trade.key'));
  if (!s) return false;
  return Object.prototype.hasOwnProperty.call(TRADES, s.toLowerCase().trim());
}

/** The three-layer read for one vocabulary word. Never returns empty. */
function word(name) {
  const own = coerceWord(vocabularyNode()?.[name]);
  if (own) return own;
  const profile = trade()[name];
  if (typeof profile === 'string' && profile) return profile;
  const fallback = TRADES[DEFAULT_TRADE_KEY][name];
  return typeof fallback === 'string' ? fallback : '';
}

// ───────────────────────────────────────────────────────────────────────────
// CASING
//
// Words are stored lowercase and cased at the call site, so ONE entry serves a
// table header ("Cleaner"), a sentence fragment ("no cleaner assigned") and a
// title ("Window Cleaning"). A registry that stored three casings of the same
// noun would drift the first time someone edited one of them.
//
// DESIGN LAW: `cap` (sentence case) is almost always what you want — the
// language forbids uppercase labels, and `title` is for DATA values that get
// written into a document (`job.service`), not for chrome.
// ───────────────────────────────────────────────────────────────────────────

/** First letter up, rest untouched. "cleaner" → "Cleaner". */
function capitalise(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Every word's first letter up. "window cleaning" → "Window Cleaning".
 *  Small words stay down mid-phrase, which is what a title-cased service name
 *  reads like on an invoice ("Gutter Cleaning & Repair", not "And"). */
const TITLE_MINOR = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
function titleCase(s) {
  if (!s) return s;
  return s.split(/(\s+)/).map((part, i) => {
    if (!part.trim()) return part;
    const lower = part.toLowerCase();
    if (i > 0 && TITLE_MINOR.has(lower)) return lower;
    return capitalise(part);
  }).join('');
}

/** Apply the caller's casing option to a resolved word. */
function cased(s, opts) {
  if (!s) return s;
  if (opts?.title) return titleCase(s);
  if (opts?.cap) return capitalise(s);
  return s;
}

/**
 * `a` or `an` in front of a word, by SOUND not by spelling where it matters.
 *
 * "an hour", "an MVP" — the exceptions are the ones that read as illiterate on
 * a customer-facing document, so they are handled explicitly rather than by a
 * vowel test that gets "a hour" wrong.
 */
export function articleFor(w) {
  const s = String(w || '').trim().toLowerCase();
  if (!s) return 'a';
  if (/^(hour|honest|honou?r|heir)/.test(s)) return 'an';
  if (/^(uni|use|user|eu|one)/.test(s)) return 'a';   // "a unit", "a one-off"
  return /^[aeiou]/.test(s) ? 'an' : 'a';
}

// ═══════════════════════════════════════════════════════════════════════════
// THE RESOLVERS
//
// Every one takes the same options object and, with nothing installed, returns
// the exact literal the app renders today.
//
//   { plural: true }  the plural form
//   { cap: true }     sentence case — "Cleaner"
//   { title: true }   Title Case — "Window Cleaning" (data defaults only)
//
// Call them inside a `$derived`. They read `store.settings` through the
// installed resolver, so a trade change repaints without a reload.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * What one person who does the work is called.
 *
 *   workerNoun()                        → 'cleaner'
 *   workerNoun({ cap: true })           → 'Cleaner'
 *   workerNoun({ plural: true })        → 'cleaners'
 *   workerNoun({ plural: true, cap: true }) → 'Cleaners'
 *
 * Replaces every RENDERED "Cleaner". Does NOT replace `job.cleaner`,
 * `pay.cleanerPct`, or the `role: 'cleaner'` auth claim — those are identifiers.
 */
export function workerNoun(opts = {}) {
  return cased(word(opts.plural ? 'workerPlural' : 'worker'), opts);
}

/** Convenience: the plural worker noun. */
export function workerNounPlural(opts = {}) {
  return workerNoun({ ...opts, plural: true });
}

/**
 * `n` workers, correctly numbered: "1 cleaner", "3 cleaners".
 * The count is NOT formatted here — a caller that wants tabular figures wraps
 * the number in `.num` itself, per the design language.
 */
export function workerCount(n, opts = {}) {
  const many = Number(n) !== 1;
  return `${n} ${workerNoun({ ...opts, plural: many })}`;
}

/**
 * What a TEAM is called. 'crew' almost everywhere — this app's existing roster
 * vocabulary is already neutral, which is why routes/Crew.svelte's nav item and
 * the settings crew-pay group need no sweep at all.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE `crewNoun` COLLISION — DECIDED 2026-08-03. THIS IS THE RULING.
 * ═══════════════════════════════════════════════════════════════════════════
 * Two claimants wanted one name:
 *
 *   1. THIS FUNCTION — the TEAM noun. Shipped, exported, and asserted by
 *      `v2/scripts/trades.test.mjs` (`crewNoun() === 'crew'`).
 *   2. `docs/onboarding-design.md` §3 and `docs/crewdocket-rollout.md` §4,
 *      which spec a `business.js` `crewNoun()` meaning the WORKER — the word
 *      that replaces the rendered "Cleaner" with "Technician".
 *
 * ─── THE RULING ────────────────────────────────────────────────────────────
 *   • `crewNoun` MEANS THE TEAM, and it means it HERE, in trades.js. No other
 *     module may export that name. Claimant 2 is the loser.
 *   • The loser is renamed to `workerNoun()` / `workerNounPlural()`, which have
 *     existed in this file since the seam landed and which the label sweep of
 *     2026-08-02 already uses at every one of its call sites. The rename is
 *     therefore already applied in code — this ruling makes it binding.
 *   • `teamNoun()` below is the same word under an unambiguous name, and is
 *     what new code should call. `crewNoun` stays as its permanent alias
 *     because a live suite and `vocabulary()` name it, and deleting an export
 *     to win a naming argument is how a green suite goes red for nothing.
 *
 * WHY THIS WAY ROUND. Repurposing this export to mean the worker would have
 * silently reworded every "Cleaner" label in the live app to "Crew" on the next
 * deploy — a real change to a running business to satisfy a document. The
 * document is the cheaper thing to correct.
 *
 * ENFORCED, NOT JUST WRITTEN DOWN: `v2/scripts/tenancy-identity.test.mjs`
 * asserts that `business.js` exports NO `crewNoun`, so the second export can
 * never appear without a suite going red.
 *
 * CALL SITES OF THE LOSING NAME THAT THIS AGENT DOES NOT OWN — all prose, no
 * code: `docs/onboarding-design.md` (:286, :306, :323, :329, :335, :343, :349,
 * :355, :361, :366, :397, :706-707), `docs/crewdocket-rollout.md` (:215, :227,
 * :228, :267, :504), `docs/dangling-seams.md` (:111, :620-621),
 * `docs/INDEX.md` (:253, :257). In every one of them, read `crewNoun` as
 * `workerNoun` and `crewNounPlural` as `workerNounPlural`.
 */
export function crewNoun(opts = {}) {
  return cased(word(opts.plural ? 'crewPlural' : 'crew'), opts);
}

/**
 * The TEAM noun under a name that cannot be misread — "crew", "crews".
 *
 * Identical to `crewNoun()` in every respect; it exists so a call site never
 * has to prove which of the two meanings it meant. Prefer it in new code.
 * The word for ONE PERSON is `workerNoun()`.
 */
export function teamNoun(opts = {}) {
  return crewNoun(opts);
}

/**
 * One unit of delivered work, as a countable noun.
 *
 *   jobNoun()                     → 'clean'
 *   jobNoun({ plural: true })     → 'cleans'
 *   jobNoun({ cap: true })        → 'Clean'
 *
 * This is the word in "last clean", "3 cleans this year", "days between
 * cleans", "no cleans yet", "Schedule a clean". The most-rendered trade word in
 * the product and the one a landscaper notices first.
 *
 * NOT the same as the `job` ENTITY. The app's data model calls a scheduled row
 * a "job" and always will; this is what the operator's customers call the work.
 * For most trades they coincide ('job'); for window cleaning they do not.
 */
export function jobNoun(opts = {}) {
  return cased(word(opts.plural ? 'jobPlural' : 'job'), opts);
}

/** Convenience: the plural job noun. */
export function jobNounPlural(opts = {}) {
  return jobNoun({ ...opts, plural: true });
}

/** "a clean" / "an inspection" — the job noun with the right article. */
export function jobNounWithArticle(opts = {}) {
  const n = jobNoun({ ...opts, cap: false, title: false });
  const art = articleFor(n);
  return opts.cap ? `${capitalise(art)} ${n}` : `${art} ${n}`;
}

/**
 * `n` jobs, correctly numbered: "1 clean", "3 cleans".
 * Replaces the hand-rolled `curN + ' clean' + (curN === 1 ? '' : 's')` in
 * ClientDrill — a pluralisation that is correct for 'clean' and wrong for
 * 'wash' ('washs') the day the trade changes.
 */
export function jobCount(n, opts = {}) {
  const many = Number(n) !== 1;
  return `${n} ${jobNoun({ ...opts, plural: many })}`;
}

/** The transitive verb: "we'll clean them", "we'll mow it". Message copy. */
export function jobVerb(opts = {}) {
  return cased(word('jobVerb'), opts);
}

/**
 * The service phrase in running prose, lowercase — "happy to help with window
 * cleaning". Message bodies, not chrome.
 */
export function serviceNoun(opts = {}) {
  return cased(word('service'), opts);
}

/**
 * The DATA default for `job.service` and the placeholder in a Service input.
 * Title-cased because it is written into a document and shown back verbatim.
 *
 *   serviceTitleLabel() → 'Window Cleaning'
 *
 * Replaces the ~12 `|| 'Window Cleaning'` fallbacks in store.svelte.js,
 * recurring.js, Calendar.svelte and ContextRail.svelte.
 *
 * WRITE-PATH WARNING for the sweep: those fallbacks are stamped onto Firestore
 * rows. Changing the resolver changes what NEW rows say; every historical row
 * keeps the string it was written with, which is correct (an invoice must not
 * re-word itself years later) but means an operator who switches trade sees
 * both vocabularies in their history. That is the honest outcome and should be
 * left alone, not "fixed" with a backfill.
 */
export function serviceTitleLabel() {
  return word('serviceTitle');
}

/**
 * THE MISSING HOOK TWO WRITE PATHS ALREADY CALL — the canonical implementation.
 *
 * `store.svelte.js:132`, `recurring.js:42` and `routes/Calendar.svelte:29` all
 * carry the identical line:
 *
 *     const defaultService = () => identity.defaultService?.() || serviceTitleLabel();
 *
 * where `identity` is `business.js`. `business.defaultService` HAS NEVER
 * EXISTED — the optional chain hides that, and the fallback happens to be
 * exactly right, so nothing is broken today. What is missing is a single
 * definition, so that when someone does add the hook it cannot be written a
 * second, different way.
 *
 * THIS IS THAT DEFINITION, and it is deliberately a bare alias of
 * `serviceTitleLabel()`:
 *
 *   • It MUST resolve to 'Window Cleaning' for the current business. It does,
 *     by construction — same resolver, same three layers.
 *   • It MUST NOT be derived from a trade's suggested-services list. Window
 *     cleaning's first suggested service is 'Window Cleaning · Interior'
 *     (catalog.js CATALOG[0]); adopting that would silently begin stamping a
 *     different string onto live jobs, series and invoice line items — a data
 *     change, on the write path, that no display fix repairs afterwards. This
 *     is the hard constraint recorded in `docs/dangling-seams.md` A-29 and
 *     `docs/INDEX.md` D-5, and an alias cannot violate it.
 *
 * WHY IT LIVES HERE AND NOT IN business.js: business.js's own header says
 * trade vocabulary belongs in the trade seam, not the identity seam. This file
 * is that seam. business.js's job is only to RE-EXPORT this — see the exact
 * instruction below, which this agent does not own the file to apply.
 *
 * ───────────────────────────────────────────────────────────────────────────
 * INSTRUCTION FOR WHOEVER OWNS business.js — ONE LINE, NOTHING ELSE
 * ───────────────────────────────────────────────────────────────────────────
 * In `v2/src/lib/business.js`, immediately after the `taxLabel()` resolver
 * (currently :892), add:
 *
 *     // The default service name stamped onto a new job, series or invoice
 *     // line. TRADE vocabulary, not identity — this is a re-export so the two
 *     // seams can never answer differently. See trades.js defaultService().
 *     export { defaultService } from './trades.js';
 *
 * and add `trades.js` to the import-direction note at :50-68 as the ONE
 * permitted sibling import, with this reason: trades.js imports format.js and
 * catalog.js only, both dependency-free, so `business → trades → catalog` is a
 * DAG. There is no cycle (neither trades.js nor catalog.js imports business.js)
 * and no data layer is dragged into the customer-facing public chunk.
 *
 * COST OF APPLYING IT: the public chunk gains catalog.js (~750 lines of pure
 * data and pure functions, zero imports) wherever business.js is already
 * loaded. If that is judged too much, the ALTERNATIVE is equally correct and
 * costs nothing: leave business.js alone forever and delete the dead optional
 * chain at the three call sites, so each reads
 * `const defaultService = () => serviceTitleLabel();`. What must NOT happen is
 * a third spelling.
 *
 * VERIFIED EITHER WAY: `v2/scripts/tenancy-identity.test.mjs` asserts that
 * `identity.defaultService?.() || serviceTitleLabel()` — the exact expression
 * at all three call sites — yields 'Window Cleaning' whether or not business.js
 * has grown the re-export, and that if it ever does grow one it agrees with
 * this function.
 */
export function defaultService() {
  return serviceTitleLabel();
}

/**
 * The invoice / quote line-item description fallback — "Window cleaning
 * service". Rendered on customer-facing documents (InvoicePublic,
 * QuotePublic, format.js `invoiceDescriptor`).
 */
export function serviceLineLabel() {
  return word('serviceLine');
}

/** What the weather strip is rating — "Cleaning conditions". */
export function conditionsLabel(opts = {}) {
  return cased(word('conditions'), opts);
}

/**
 * Whether the forecast changes the day's plan for this trade.
 *
 * An HVAC tech and a pool company work rain or shine; a painter, a roofer and a
 * window cleaner do not. Drives whether the weather strip earns its vertical
 * space — NOT whether it renders correctly, and NOT whether it fetches. A
 * consumer that hides the strip on `false` must still let the operator turn it
 * back on; a default is not a prohibition.
 */
export function weatherCritical() {
  const v = trade().weatherCritical;
  return typeof v === 'boolean' ? v : TRADES[DEFAULT_TRADE_KEY].weatherCritical;
}

/**
 * Default booking length in minutes.
 *
 * ═══ THE RESOLVER THE SIX HARDCODED `dur: 2` SITES SHOULD CALL ═══
 *
 * Two hours is stamped as a literal at `QuickAdds.svelte:38`,
 * `store.svelte.js:2456` (createJob), `:2599` (createSeries), `:3752`
 * (quickScheduleJob's default parameter), `routes/Calendar.svelte:656` and
 * `lib/comms/ContextRail.svelte:327`. It is a fine window clean, a terrible
 * 45-minute pool visit, and a comically wrong roof. One resolver replaces all
 * six; see `defaultJobHours()` for the `dur`-shaped form the job model stores.
 *
 * FOUR LAYERS, most specific first. Each falls through to the next, and the
 * last one is a compiled literal, so this can never return nothing:
 *
 *   1. `settings.trade.jobMinutes`   the operator's own default booking length
 *   2. the SERVICE's own length      catalog.js `defaultDurMin` — only when a
 *                                    service key is supplied AND the operator
 *                                    has not set a workspace-wide default. A
 *                                    stated preference outranks a shipped
 *                                    guess; that ordering is the whole reason
 *                                    layer 1 is above this one.
 *   3. the trade profile             TRADES[key].jobMinutes
 *   4. window cleaning's 120         which is `dur: 2`, to the minute
 *
 * Called with no argument this behaves exactly as it did before service
 * durations existed — that signature is unchanged and every existing caller is
 * unaffected.
 *
 * BOUNDED 15..960 on the stored override, which is pre-existing and untouched.
 * The compiled per-service layer is bounded 15..SERVICE_MINUTES_MAX (720) by
 * catalog.js `serviceMinutes()`, because a booking longer than jobcost.js's
 * plausibility ceiling is a job whose real span will read as untimed and drop
 * out of every $/hour rollup. See the note on SERVICE_MINUTES_MAX.
 *
 * @param {string} [serviceKey] a price-book key, e.g. 'wc-ext', 'skylights'
 * @returns {number} whole minutes
 */
export function defaultJobMinutes(serviceKey) {
  const raw = rawOverride('trade.jobMinutes');
  const n = typeof raw === 'number' ? raw
    : (typeof raw === 'string' && /^\d{1,4}$/.test(raw.trim()) ? Number(raw.trim()) : NaN);
  if (Number.isFinite(n) && n >= 15 && n <= 960) return Math.round(n);

  // The service's own length, when the caller knows which service this is and
  // catalog.js knows that key. An unknown key returns DEFAULT_JOB_MINUTES from
  // serviceMinutes(), which is indistinguishable from "no opinion" — so the
  // trade profile below must still get its say.
  if (serviceKey) {
    const svcMin = serviceMinutes(serviceKey);
    if (Number.isFinite(svcMin) && svcMin !== DEFAULT_JOB_MINUTES) return svcMin;
  }

  const profile = trade().jobMinutes;
  return Number.isFinite(profile) ? profile : TRADES[DEFAULT_TRADE_KEY].jobMinutes;
}

/**
 * Default booking length in HOURS — the shape `job.dur` actually stores.
 *
 * This is the literal drop-in for `dur: 2`: with nothing installed and no
 * service key it returns exactly `2`.
 *
 * @param {string} [serviceKey] a price-book key
 * @returns {number} hours, to two decimals
 */
export function defaultJobHours(serviceKey) {
  return Math.round((defaultJobMinutes(serviceKey) / 60) * 100) / 100;
}

/** The ceiling a booking length may not exceed, re-exported from catalog.js so
 *  a caller reasoning about duration does not need a second import. Equal to
 *  jobcost.js MAX_PLAUSIBLE_JOB_MINUTES; see that constant's note. */
export { SERVICE_MINUTES_MAX };

/** The trade-specific facts worth capturing. ADVISORY — see the note above the
 *  resolvers. No component reads this and no Firestore field backs it. */
export function tradeFields(key) {
  const t = key ? (TRADES[key] || TRADES[DEFAULT_TRADE_KEY]) : trade();
  return t.fields || TRADES.general.fields;
}

/**
 * The seed service list for a trade.
 *
 * Window cleaning returns catalog.js's compiled CATALOG reshaped to the seed
 * row shape, WITH its real rates — those twelve numbers are the live business's
 * actual price list and catalog.js is their only home. Every other trade
 * returns rows with `rate: null`.
 *
 * @param {string} [key] a TRADE_KEYS member; defaults to the trade in force
 * @returns {ReadonlyArray<{key,label,rate,unit,icon,minimumBearing}>}
 */
export function tradeServices(key) {
  const k = key && Object.prototype.hasOwnProperty.call(TRADES, key) ? key : tradeKey();
  const t = TRADES[k];
  if (t.services) return t.services;
  // window-cleaning: the compiled price book IS the seed.
  return Object.freeze(CATALOG.map(c => Object.freeze({
    key: c.key,
    label: c.label,
    rate: c.rate,
    unit: c.unit,
    icon: c.icon,
    minimumBearing: false
  })));
}

/**
 * True when a trade's seed carries no real prices — i.e. everything except
 * window cleaning. A seeding UI must branch on this: it may show the LIST, but
 * it must ask the operator for every number before anything reaches
 * `settings.pricing`. Writing a null rate through would price the service at
 * zero (priceBook() reads a rateless custom service as 0).
 */
export function servicesNeedPricing(key) {
  return tradeServices(key).some(s => s.rate == null);
}

// ───────────────────────────────────────────────────────────────────────────
// THE PACK, AND THE NUMBERS THAT ARE NOT IN IT
// ───────────────────────────────────────────────────────────────────────────

/**
 * The ready-to-write `settings.pricing` node for a trade.
 *
 * This is the whole contract onboarding consumes. `TRADES[key].pricing` is the
 * same object; this is the tolerant accessor for a caller holding a string.
 *
 *     const pricing = tradePricing('roofing');
 *     await patchData({ settings: { pricing } });      // ONE merge write
 *
 * — or, preferably, hand it to the batch writer in routes/Settings.svelte,
 * which already carries the owner gate and the audit entry.
 *
 * CONTAINS NO RATES. Every service arrives named, unitted and ordered, and
 * unpriced. That is the design, not a gap: see the ANCHORS block.
 *
 * @param {string} [key] a TRADE_KEYS member; defaults to the trade in force
 * @returns {{catalog: object, order?: string[]}} frozen
 */
export function tradePricing(key) {
  const k = key && Object.prototype.hasOwnProperty.call(TRADES, key) ? key : tradeKey();
  return TRADES[k].pricing;
}

/**
 * The starting dollar figures for a trade — `{ serviceKey: dollars }`.
 *
 * ALWAYS RENDER `ANCHOR_DISCLAIMER` BESIDE THESE. They are a plausible Ontario
 * starting point and nothing more; a number here that reaches a customer's
 * quote unedited is a real loss for a real crew.
 *
 * Empty for window cleaning, whose numbers are the live business's actual price
 * list and live in catalog.js CATALOG.
 *
 * @param {string} [key]
 * @returns {Readonly<Record<string, number>>}
 */
export function tradeAnchors(key) {
  const k = key && Object.prototype.hasOwnProperty.call(TRADES, key) ? key : tradeKey();
  return TRADE_ANCHORS[k] || Object.freeze({});
}

/**
 * The services in a trade's pack that carry no starting number, each with the
 * one-sentence reason, in pack order.
 *
 * An onboarding screen should show these — "we did not guess this one, here is
 * why" reads as competence; a silent blank reads as a bug.
 *
 * @param {string} [key]
 * @returns {Array<{key: string, label: string, unit: string, why: string}>}
 */
export function anchorGaps(key) {
  const k = key && Object.prototype.hasOwnProperty.call(TRADES, key) ? key : tradeKey();
  const anchors = TRADE_ANCHORS[k] || {};
  const why = ANCHOR_GAPS[k] || {};
  return tradeServices(k)
    .filter(s => s.rate == null && !(s.key in anchors))
    .map(s => Object.freeze({
      key: s.key,
      label: s.label,
      unit: s.unit,
      why: why[s.key] || 'Your market, your drive time, your crew cost. Only you know this one.'
    }));
}

/**
 * The pack WITH its starting numbers filled in — the opt-in form.
 *
 * ═══ ONLY CALL THIS AFTER THE OPERATOR HAS SEEN THE NUMBERS ═══
 *
 * `tradePricing()` is the default and it writes no money. This function exists
 * for the one flow that has already shown every anchor beside
 * `ANCHOR_DISCLAIMER` and had a human press a button. It is deliberately not an
 * option on `tradePricing()`, because an option is something a caller can reach
 * by accident and this is not.
 *
 * Services with no anchor stay unpriced — they are never filled with 0. A $0
 * service is a service the picker quietly gives away, which is the exact
 * failure catalog.js `pricingFromServices()` warns about.
 *
 * The rates it does write still pass catalog.js's `seedableRate()` (finite,
 * ≥ 0, ≤ KIT_RATE_MAX, rounded to cents) and still land inside the range the
 * settings manifest validates, so the operator's next save cannot be rejected
 * by a value this function put there.
 *
 * @param {string} [key]
 * @returns {{catalog: object, order?: string[]}} a fresh, unfrozen node
 */
export function pricingWithAnchors(key) {
  const k = key && Object.prototype.hasOwnProperty.call(TRADES, key) ? key : tradeKey();
  const anchors = TRADE_ANCHORS[k] || {};
  const rows = tradeServices(k).map(s => ({
    key: s.key,
    label: s.label,
    unit: s.unit,
    icon: s.icon,
    // ONLY an anchor is ever written. A window-cleaning row's `rate` is the
    // COMPILED CATALOG rate, and re-stating it as an override would freeze
    // twelve live prices against any future re-price in code — a value the
    // operator would then have to un-set by hand to get the shipped one back.
    // Left alone, it resolves from CATALOG exactly as it does today.
    ...(typeof anchors[s.key] === 'number' ? { rate: anchors[s.key] } : {})
  }));
  const { pricing } = pricingFromServices(rows);
  return pricing;
}

/**
 * The unit vocabulary a price-book picker should offer for a trade:
 * CATALOG_UNITS first (so the existing editor is unchanged), then the extra
 * units this trade's seed actually uses, in seed order.
 */
export function unitsForTrade(key) {
  const out = [...CATALOG_UNITS];
  for (const s of tradeServices(key)) {
    if (s.unit && !out.includes(s.unit)) out.push(s.unit);
  }
  return Object.freeze(out);
}

/**
 * The whole resolved vocabulary in one frozen object — the shape a component
 * that needs several words at once should derive, rather than calling six
 * resolvers in six places:
 *
 *     const v = $derived(vocabulary());
 *     <span>{v.Worker}</span>   <span>last {v.job}</span>
 *
 * Both casings of each noun are present because the alternative is a template
 * full of `{cap: true}` object literals.
 */
export function vocabulary() {
  return Object.freeze({
    tradeKey: tradeKey(),
    tradeName: tradeName(),

    worker: workerNoun(),
    workers: workerNoun({ plural: true }),
    Worker: workerNoun({ cap: true }),
    Workers: workerNoun({ plural: true, cap: true }),

    crew: crewNoun(),
    crews: crewNoun({ plural: true }),
    Crew: crewNoun({ cap: true }),

    job: jobNoun(),
    jobs: jobNoun({ plural: true }),
    Job: jobNoun({ cap: true }),
    Jobs: jobNoun({ plural: true, cap: true }),
    aJob: jobNounWithArticle(),
    jobVerb: jobVerb(),

    service: serviceNoun(),
    serviceTitle: serviceTitleLabel(),
    serviceLine: serviceLineLabel(),

    conditions: conditionsLabel(),
    weatherCritical: weatherCritical(),
    jobMinutes: defaultJobMinutes()
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// MANIFEST ADDENDUM — for the pass that gives trade a settings UI
//
// NOT WIRED. settings.svelte.js's SETTINGS_SPECS is a frozen array in that
// file; this is the block to paste into it, in its exact entry shape. Exported
// (rather than left as a comment) so a test can assert every entry here has a
// resolver above.
//
// ONE ENTRY CANNOT SHIP AS WRITTEN. `trade.key` is a CHOICE from TRADE_OPTIONS
// and SETTING_KINDS has no choice kind — `text` below would give the operator a
// free-text box in which "roofing " or "Roofer" both silently resolve back to
// window cleaning. Add a `choice` kind (input: 'select', options: an array of
// `{ key, name }`) before promoting it. The resolver above is already tolerant
// of case and whitespace, so the UI is the only gap.
//
// SENSITIVITY IS 'ops', NOT 'money' — changing the trade re-words screens and
// re-seeds a service LIST. It must never touch a rate, a payout, or an issued
// document. If a future seeding flow writes prices as a side effect of a trade
// change, that flow needs its own confirmation and its own manifest entry; it
// is not this setting.
// ═══════════════════════════════════════════════════════════════════════════

export const TRADE_SETTINGS_SPECS = Object.freeze([
  tradeSpec('key', 'Your trade', 'What your business does. Sets the words the app uses for your crew and your work, and the service list it suggests.', 'text', {
    needsKind: 'choice',
    options: TRADE_OPTIONS,
    default: DEFAULT_TRADE_KEY,
    affects: 'Labels across the app and the services suggested for a new price book. No price, payout or issued document changes.'
  }),
  tradeSpec('vocabulary.worker', 'What you call one crew member', 'Cleaner, technician, landscaper — whatever your team calls itself.', 'text', {
    default: TRADES[DEFAULT_TRADE_KEY].worker
  }),
  tradeSpec('vocabulary.workerPlural', 'The plural of that', 'Cleaners, technicians, landscapers.', 'text', {
    default: TRADES[DEFAULT_TRADE_KEY].workerPlural
  }),
  tradeSpec('vocabulary.job', 'What you call one visit', 'A clean, a service, a visit, a job.', 'text', {
    default: TRADES[DEFAULT_TRADE_KEY].job
  }),
  tradeSpec('vocabulary.jobPlural', 'The plural of that', 'Cleans, services, visits, jobs.', 'text', {
    default: TRADES[DEFAULT_TRADE_KEY].jobPlural
  }),
  tradeSpec('vocabulary.serviceTitle', 'Your default service name', 'What fills the Service box when nothing else is known. Appears on new jobs and invoice lines.', 'text', {
    default: TRADES[DEFAULT_TRADE_KEY].serviceTitle
  }),
  tradeSpec('jobMinutes', 'Default booking length', 'How long a standard visit takes, in minutes. Pre-fills the scheduler.', 'text', {
    needsKind: 'minutes',
    min: 15,
    max: 960,
    default: TRADES[DEFAULT_TRADE_KEY].jobMinutes
  })
]);

function tradeSpec(key, label, help, kind, extra = {}) {
  return Object.freeze({
    path: `trade.${key}`,
    label,
    help,
    kind,
    min: null,
    max: null,
    default: null,
    group: 'trade',
    // Words and a service list. The one thing here that touches the price book
    // — the seed — only ever SUGGESTS; it cannot write a rate on its own.
    sensitivity: 'ops',
    affects: 'Labels shown from now on.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Text only. Jobs, invoices and quotes already written keep the words they were written with — an issued document must never re-word itself.',
    conflictsWith: null,
    ...extra
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════
//
//                          THE DAMAGE INVENTORY
//
// Every USER-VISIBLE trade word in v2/src and functions/, ranked by how badly a
// non-window-cleaner reads it. This is the work order for the sweep wave — NOT
// a list of things this module changed. Nothing below has been touched.
//
// Line numbers are a snapshot and will drift; the file paths and the symbol
// names are the durable part of every citation.
//
// ── HOW TO READ THE CLASSIFICATION ────────────────────────────────────────
//   VISIBLE   rendered text, a placeholder, an aria-label, or an SMS/email body
//             a customer reads. Safe to change. This is the sweep.
//   DATA      a Firestore field name, a stored value, or an auth claim. CANNOT
//             be renamed without a migration. NOT the sweep's work — see the
//             DATA KEYS block at the bottom.
//   INTERNAL  a variable, a CSS class, a comment, a route id, an import alias.
//             Invisible. Rename it or don't; it changes nothing for a customer.
//
// ── TIER 1 — CUSTOMER-FACING. A stranger reads these. ─────────────────────
// The document a customer opens to decide whether to pay, and the texts the
// business sends. Wrong words here are not awkward, they are unprofessional.
//
//   VISIBLE  v2/src/lib/InvoicePublic.svelte:343    'Window cleaning service'
//              → serviceLineLabel()   [line-item description fallback]
//   VISIBLE  v2/src/lib/InvoicePublic.svelte:111    /^window cleaning( service)?$/i
//              → the regex that SUPPRESSES a redundant description. Must be
//                rebuilt from serviceLineLabel()/serviceTitleLabel(), not
//                pattern-matched — this one is logic, not a label.
//   VISIBLE  v2/src/lib/QuotePublic.svelte:339      'Window cleaning service'
//   VISIBLE  v2/src/lib/QuotePublic.svelte:890      'Window cleaning service'
//   VISIBLE  v2/src/lib/QuotePublic.svelte:437      'window cleaning'  (jobLabel)
//   VISIBLE  v2/src/lib/QuotePublic.svelte:745      'Window Cleaning Quote'
//   VISIBLE  v2/src/lib/BundlePublic.svelte:353     'Window Cleaning'
//   VISIBLE  v2/src/lib/format.js:212               'Window cleaning service'
//              → invoiceDescriptor(); feeds the Stripe payment-link descriptor,
//                so this string reaches a customer's CARD STATEMENT.
//   VISIBLE  v2/src/lib/ClientDrill.svelte:601,615  'Window cleaning' /
//              'Window cleaning service' in the printed client statement
//   VISIBLE  v2/src/lib/ClientDrill.svelte:589      'Prepared by',
//              'Collingwood Window Cleaning' — a hard-coded business NAME on a
//              customer document. business.js businessName() already exists;
//              this is the highest-value single line in the whole inventory.
//   VISIBLE  v2/src/lib/QuoteDrill.svelte:810       ' — Window Cleaning Quote'
//   VISIBLE  v2/index.html:96,123,124,127,132,135   og/twitter title +
//              description: "Collingwood Window Cleaning", "window care in
//              Collingwood". This is what a customer sees when a share link is
//              pasted into a text message.
//   VISIBLE  v2/public/manifest.json:6              PWA description
//
// ── TIER 2 — OUTBOUND MESSAGE COPY. The business says these in its own voice.
//
//   VISIBLE  v2/src/lib/ChaseQueue.svelte:229       'since your last clean'
//   VISIBLE  v2/src/lib/ChaseQueue.svelte:230       'lock in your next clean'
//   VISIBLE  v2/src/lib/ChaseQueue.svelte:231       'your regular clean'
//   VISIBLE  v2/src/lib/comms/ContextRail.svelte:276  'happy to help with
//              window cleaning' (welcome text) — already reads businessName()
//              and ownerFirstName(); the service noun is the last literal.
//   VISIBLE  v2/src/lib/campaigns.svelte.js:102     'Fall cleaning'  (label)
//   VISIBLE  v2/src/lib/campaigns.svelte.js:106     'Gutter clean-out'
//   VISIBLE  v2/src/lib/campaigns.svelte.js:110,114 'Garbage bin cleaning',
//              "we'll clean them" — an entire campaign that only exists for
//              this trade. Campaign SEASONALITY is trade-specific too: a
//              landscaper's spring campaign is not a window cleaner's.
//   VISIBLE  v2/src/lib/campaigns.svelte.js:122     'first cleans of the season'
//   VISIBLE  v2/src/lib/campaigns.svelte.js:130     'Ready for another cleaning?'
//   VISIBLE  v2/src/lib/AutomationSettings.svelte:309  'while the clean windows
//              are still the best thing they saw today' — the review-ask
//              explainer. Reads as satire to a roofer.
//   VISIBLE  v2/src/lib/AutomationSettings.svelte:750  service: 'window cleaning'
//              (the preview context) → serviceNoun()
//
// ── TIER 3 — OPERATOR CHROME, THE WORKER NOUN. Every screen, every day. ────
// "Cleaner" as a rendered label. High volume, low individual risk, and the one
// a landscaper hits within ten seconds of opening the app.
//
//   VISIBLE  v2/src/routes/Crew.svelte:883          'Cleaners' (roster tab)
//   VISIBLE  v2/src/routes/Crew.svelte:916          'Cleaner' (role chip)
//   VISIBLE  v2/src/routes/Crew.svelte:905          aria-label '… cleaner drill'
//   VISIBLE  v2/src/routes/Crew.svelte:838          'Missing cleaner' (eyebrow)
//   VISIBLE  v2/src/routes/Crew.svelte:841          aria-label 'jobs missing
//              cleaner attribution'
//   VISIBLE  v2/src/routes/Crew.svelte:1151         'Cleaner · <rate>'
//   VISIBLE  v2/src/routes/Admin.svelte:962         'Cleaner payouts' (h2)
//   VISIBLE  v2/src/routes/Admin.svelte:764         'Cleaner payouts' (P&L key)
//   VISIBLE  v2/src/routes/Admin.svelte:968         'No cleaner-paid jobs…'
//   VISIBLE  v2/src/routes/Admin.svelte:1001-1002   'default cleaner rate',
//              'Set a cleaner on those jobs'
//   VISIBLE  v2/src/lib/OwnerDrill.svelte:493,552   'Cleaner pay' (P&L key ×2)
//   VISIBLE  v2/src/lib/OwnerDrill.svelte:917       "that cleaner's full drill"
//   VISIBLE  v2/src/lib/OwnerDrill.svelte:383       CSV header 'Cleaner'
//   VISIBLE  v2/src/lib/ReportsDrill.svelte:487     CSV header 'Cleaner'
//   VISIBLE  v2/src/lib/ReportsDrill.svelte:544     'By cleaner' (tab)
//   VISIBLE  v2/src/lib/ReportsDrill.svelte:954     aria-label '… pay drill'
//   VISIBLE  v2/src/lib/MonthDrill.svelte:314       'By cleaner' (tab)
//   VISIBLE  v2/src/lib/MonthDrill.svelte:529,575   'Cleaner' (column header ×2)
//   VISIBLE  v2/src/lib/WeekDrill.svelte:235        'By cleaner' (tab)
//   VISIBLE  v2/src/lib/WeekDrill.svelte:394,462    'Cleaner' (column header ×2)
//   VISIBLE  v2/src/lib/ContractorBatchDrill.svelte:736,780  'Cleaner' (label,
//              column header) — 780 is on a CONTRACTOR-FACING batch invoice.
//   VISIBLE  v2/src/lib/ContractorBatchDrill.svelte:866  title "…'s pay drill"
//   VISIBLE  v2/src/lib/CleanerDrill.svelte:498     eyebrow "Cleaner"
//   VISIBLE  v2/src/lib/QuickScheduleModal.svelte:326  'Cleaner' (field label)
//   VISIBLE  v2/src/lib/QuickAdds.svelte:475        'Assign cleaner'
//   VISIBLE  v2/src/lib/DaySheet.svelte:366         'No cleaner assigned to
//              these stops…'
//   VISIBLE  v2/src/lib/Shell.svelte:453            'Cleaner' (viewer role chip)
//   VISIBLE  v2/src/lib/Shell.svelte:492,771        '<Name> · Cleaner' (view-as
//              menu, desktop + mobile — two copies of one string)
//   VISIBLE  v2/src/routes/Dashboard.svelte:585     'cleaner' / 'cleaners'
//              (metric sub-label, hand-pluralised) → workerCount()
//   VISIBLE  v2/src/routes/Jobs.svelte:852          'No cleaners yet'
//   VISIBLE  v2/src/lib/crewStatement.js:573        'Cleaner — percentage of
//              jobs worked' — on a CREW-FACING pay statement.
//   VISIBLE  v2/src/lib/crewStatement.js:683        'Cleaner' (statement column)
//   VISIBLE  v2/src/lib/settings.svelte.js:1520     'Cleaning rate' (the legacy
//              crew-pct reconciliation row)
//   VISIBLE  v2/src/routes/NotFound.svelte:56       search aliases 'cleaners',
//              'cleaner' — a landscaper typing 'crew' already works; the trade
//              word should be ADDED to the alias list, not swapped, so a
//              window-cleaning operator's muscle memory survives.
//   VISIBLE  v2/src/lib/AssistantPanel.svelte:414   suggestion keywords
//              'cleaner cleaners' — same reasoning: additive.
//
// ── TIER 4 — OPERATOR CHROME, THE JOB NOUN. "clean" as a countable. ────────
//
//   VISIBLE  v2/src/lib/ClientDrill.svelte:293      "N clean/cleans this year"
//              (hand-pluralised) → jobCount()
//   VISIBLE  v2/src/lib/ClientDrill.svelte:329,330  'Nd since last clean',
//              'no cleans yet'
//   VISIBLE  v2/src/lib/ClientDrill.svelte:631      'Cleans completed' (printed
//              client statement — TIER 1 by audience, listed here by word)
//   VISIBLE  v2/src/lib/ClientDrill.svelte:766      'lifetime · N cleans'
//   VISIBLE  v2/src/lib/ClientDrill.svelte:770,938  'Last clean' (metric, dt)
//   VISIBLE  v2/src/lib/ClientDrill.svelte:789      'Overdue · Nd since clean'
//   VISIBLE  v2/src/lib/ClientDrill.svelte:799      'Schedule clean'  (CTA)
//   VISIBLE  v2/src/lib/ClientDrill.svelte:933,1320 'days between cleans',
//              'Typical cadence: Nd between cleans'
//   VISIBLE  v2/src/lib/ClientDrill.svelte:1151     'their whole clean history'
//   VISIBLE  v2/src/lib/ClientDrill.svelte:1319     'Schedule a clean' (modal)
//   VISIBLE  v2/src/routes/Dashboard.svelte:761     'Nd since last clean'
//   VISIBLE  v2/src/routes/Clients.svelte:519,647   'last clean' (facts label ×2)
//   VISIBLE  v2/src/lib/ChaseQueue.svelte:383       'Nd since last clean'
//   VISIBLE  v2/src/lib/settings.svelte.js:602      'since their last clean'
//              (the overdue-floor help text)
//
// ── TIER 5 — DATA DEFAULTS. Written INTO Firestore rows, then rendered. ────
// These are not labels; they are values stamped onto a job/invoice/quote and
// read back forever. Swapping the fallback changes NEW rows only, which is
// correct — but it means the sweep must not "fix" history.
//
//   VISIBLE  v2/src/lib/store.svelte.js:1746        'Window cleaning'
//   VISIBLE  v2/src/lib/store.svelte.js:2321        'Window Cleaning'
//   VISIBLE  v2/src/lib/store.svelte.js:2403        service: 'Window Cleaning'
//   VISIBLE  v2/src/lib/store.svelte.js:2464        service: 'Window Cleaning'
//   VISIBLE  v2/src/lib/store.svelte.js:2545        'Window Cleaning'
//   VISIBLE  v2/src/lib/store.svelte.js:2682,2729   'Window Cleaning' ×2
//   VISIBLE  v2/src/lib/recurring.js:452            'Window Cleaning'
//   VISIBLE  v2/src/routes/Calendar.svelte:651      'Window Cleaning'
//   VISIBLE  v2/src/lib/CleanerDrill.svelte:338     'Window cleaning' (sub)
//   VISIBLE  v2/src/lib/comms/ContextRail.svelte:237,245,265,309,329,778,947
//              'Window Cleaning' ×7 — two $state initialisers, two resets, two
//              write paths and two placeholders. The densest single file.
//   VISIBLE  v2/src/lib/QuickAdds.svelte:472        placeholder 'Window
//              cleaning, gutters, etc.'
//   VISIBLE  v2/src/lib/QuickAdds.svelte:522        placeholder 'Window Cleaning'
//   VISIBLE  v2/src/lib/TemplatesEditor.svelte:97   preview service
//
//   ⚠ store.svelte.js IS THE WRITE PATH. Seven of these stamp a string onto a
//     Firestore row inside a patchData transaction. That file is money-critical
//     and is owned by the data layer, not by a vocabulary sweep. Its seven
//     literals should move LAST, in their own change, with the money suites run
//     before and after — not bundled with fifty label edits.
//
// ── TIER 6 — THE PRICE BOOK ITSELF. ───────────────────────────────────────
//
//   VISIBLE  v2/src/lib/catalog.js:50-61            all twelve CATALOG labels:
//              'Window Cleaning · Interior/Exterior/Both sides', 'Gutter
//              Cleaning', 'Eavestrough Cleaning', 'Screen Cleaning', 'Track
//              Cleaning', 'Skylight Cleaning', 'Post-construction Clean',
//              'Commercial Window Clean'.
//
//   NOT A SWEEP TARGET. These are Sam's ACTUAL SERVICES at Sam's ACTUAL PRICES
//   and they must not change for him. The right move is the one this module
//   already implements: a new operator SEEDS their book from tradeServices()
//   and never sees CATALOG at all. Rewording CATALOG would re-price nothing but
//   would rename twelve live services on live invoices. Leave it.
//
// ── TIER 7 — WEATHER + FIELD COPY. Trade-shaped, not just trade-worded. ────
//
//   (WeatherStrip's 'Cleaning conditions' eyebrow is gone — the forecast now
//    rides the Dashboard WeekStrip tiles with no trade-worded label.)
//   VISIBLE  v2/src/lib/NightBoard.svelte:200       title 'Cleaning conditions:'
//   VISIBLE  v2/src/lib/NightBoard.svelte:73        'clear window all day'
//   VISIBLE  v2/src/routes/Calendar.svelte:1178     'cleaning conditions <r>'
//              (screen-reader string)
//   INTERNAL v2/src/lib/NightBoard.svelte:85        "No service string means
//              window cleaning by default — assume outside glass" — a COMMENT,
//              but it documents real LOGIC: the exterior-work inference that
//              decides whether weather matters for a stop. That inference is
//              window-cleaning-specific and needs weatherCritical() plus a
//              per-service "outdoor" flag, not a word swap.
//   VISIBLE  v2/src/lib/weather.svelte.js           the whole module rates a
//              forecast for EXTERIOR GLASS. An HVAC tech wants none of it; a
//              roofer wants wind speed weighted far higher. Trade-aware weather
//              scoring is a feature, not a rename. weatherCritical() above is
//              the hook.
//
// ── TIER 8 — INBOUND LANGUAGE UNDERSTANDING. Not strings — MATCHERS. ──────
// smartParse is 60 test cases of window-cleaning inbox language. None of it is
// user-visible; all of it is trade-specific BEHAVIOUR, and a word swap does
// nothing for it.
//
//   INTERNAL v2/src/lib/comms/smartParse.js:326     damage intent — matches
//              'window|screen|glass|pane|frame|sill|siding|gutter'
//   INTERNAL v2/src/lib/comms/smartParse.js:328     complaint intent — matches
//              'streak|smear|still dirty|streaky'. A roofer's complaint is
//              'still leaking'. A landscaper's is 'missed the back'.
//   INTERNAL v2/src/lib/comms/smartParse.js:357,372 recurring + service intents
//              keyed on 'clean|wash'
//   INTERNAL v2/src/lib/comms/smartParse.js:377     praise intent — 'spotless',
//              'sparkling', 'so clean', 'clear'
//   INTERNAL v2/src/lib/comms/smartParse.js:457     ADDON_RE — 'gutters, eaves,
//              soffit, fascia, screens, skylights, solar panels, siding,
//              pressure wash, deck, driveway'
//   INTERNAL v2/src/lib/comms/smartParse.js:485     count nouns — 'windows,
//              panes, screens, storeys, floors, doors'
//   INTERNAL v2/src/lib/comms/smartParse.js:99      "at 9 means 9am for a
//              cleaning company" — an AM/PM heuristic tuned to this trade's
//              working hours. A snow-clearing operator's 4 is 4am.
//
//   THE SIX SUITES MUST STAY GREEN. smartParse.test.mjs is 249 assertions
//   written against window-cleaning language. Any trade-aware matching must be
//   ADDITIVE — a trade's own phrase list layered on top of the shared one — and
//   the existing 249 must pass unchanged. This is a whole program, not a wave.
//
// ── TIER 9 — SERVER + DEMO. ───────────────────────────────────────────────
//
//   VISIBLE  functions/ai-tools.js:1123             tool schema description
//              'Cleaner name (Duk, Kevin, Chris, Shiro)' — the assistant reads
//              this; it also HARD-CODES four crew names.
//   VISIBLE  functions/ai-tools.js:1140             'Cleaner name if cash'
//   VISIBLE  functions/ai-tools.js:1004,1217        tool descriptions naming
//              'cleaner'
//   DATA     functions/ai-tools.js:31               CLEANER_PCT — a SECOND
//              hard-coded copy of the crew rate table, server-side. Already a
//              known duplication (docs/multi-tenant.md); trade-neutral naming
//              is the least of its problems.
//   INTERNAL v2/src/lib/seed.js:28,32               demo SERVICES + SUBJECTS,
//              all window-cleaning. DEMO ONLY, tree-shaken from prod — but it
//              is also the FIRST THING a prospect sees in a sales demo, so a
//              per-trade demo seed is a marketing asset, not dead code.
//   INTERNAL v2/src/lib/seed.js:366                 'Squeegee replacement'
//   INTERNAL v2/src/lib/comms.svelte.js:77,121,127  demo thread bodies
//   INTERNAL v2/src/lib/demo.js:27                  demo email address
//
// ── DATA KEYS — CANNOT BE RENAMED. LOUDLY. ────────────────────────────────
// Every one of these is a field name or a stored value inside the single
// `cwc/data` Firestore document, with years of live rows behind it. A rename is
// a data migration with a dual-read window and a backfill — it is NOT part of
// any vocabulary work, and attempting it inside a label sweep would destroy pay
// history. They are listed so the sweep knows to leave them alone.
//
//   job.cleaner                assignee. Read in ~40 places incl. pay.js
//                              jobCut(), Crew.svelte, DaySheet, Calendar.
//   job.cleanerPayout          the done-time payout SNAPSHOT. jobCut() step 3.
//                              Renaming this silently un-freezes pay history.
//   job.cleanerPctApplied      the done-time rate snapshot. jobCut() step 2's
//                              ≥0.99 legacy guard reads it by name.
//   job.cleanerPayoutOverride  the explicit flat payout. jobCut() step 1.
//   job.cashCollector          who took the cash — a crew name string.
//   cleanerExtras[]            the bonus/deduction ledger. Rows carry BOTH
//                              `cleaner` (key) and `cleanerName` (display).
//   settings.pay.cleanerPct.*  the crew rate map. A settings PATH — renaming it
//                              orphans every rate the operator has saved.
//   settings.pay.defaultCleanerPct
//   cwc/crewPcts               the LEGACY app's separate crew-rate document,
//                              still live. See settings.svelte.js's
//                              "KNOWN SECOND SOURCE OF TRUTH" block.
//   role: 'cleaner'            the auth claim. Minted in functions/index.js,
//                              defaulted in firestore.js:950,968 and
//                              store.svelte.js:306, and every permission gate
//                              in the app compares against it. Changing this
//                              string locks crew out of their own app.
//   drill id 'cleaner'         router.svelte.js:11, DrillsHost.svelte:144,175.
//                              It is in LIVE URLs and in the back-button
//                              history of every phone the crew owns.
//   CATALOG keys 'wc-int',     price-book keys. settings.pricing.catalog.<key>
//   'wc-ext', 'wc-both'        is keyed on them; renaming orphans saved rates.
//
//   THE RIGHT ANSWER for all of the above is the one this module implements:
//   leave the identifier alone forever and change the LABEL rendered for it.
//   `job.cleaner` can be displayed under a column header that says "Technician"
//   without a single byte of stored data moving. That is the entire point.
//
// ── COUNT ─────────────────────────────────────────────────────────────────
//   ~118 user-visible strings across 34 files, in 9 tiers.
//   ~14 data keys that must never move.
//   2 sub-programs that are not sweeps at all (smartParse trade language,
//     trade-aware weather scoring).
// ═══════════════════════════════════════════════════════════════════════════
