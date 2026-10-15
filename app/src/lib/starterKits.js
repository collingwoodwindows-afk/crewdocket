// CrewDocket — STARTER KITS. The trade content a new workspace begins with.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHY THIS EXISTS
// ═══════════════════════════════════════════════════════════════════════════
// A gutter crew that signs up today lands in a workspace whose price book
// offers "Window Cleaning · Interior" at $5 a window, whose quote template says
// "Interior + exterior glass", and whose reminder text asks them to move
// nothing. Every one of those is a small signal that this product was built for
// somebody else, and a new operator reads all of them in the first four
// minutes.
//
// A starter kit is the answer: per-trade service rows, the durations that trade
// actually books, the scope bullets it actually writes on a quote, and the
// message wording that matches how it shows up at a house. `kitApplyPlan()`
// turns one into a SINGLE merge write the onboarding flow performs.
//
// ═══════════════════════════════════════════════════════════════════════════
// THE ONE RULE: KITS SHIP NO PRICES
// ═══════════════════════════════════════════════════════════════════════════
// There is not a dollar figure anywhere in this file, and that is deliberate,
// not an omission.
//
// A default rate that is wrong is not a cosmetic problem. It is a number that
// goes out on a real quote, to a real customer, in a market this file knows
// nothing about — a driveway wash is priced one way in rural Ontario and
// another in Vancouver, and the same trade prices differently by season, by
// access, and by whether the crew owns its own water tank. Getting that wrong
// low costs the operator the job's margin; getting it wrong high costs them the
// job. Neither failure is visible to us and both are permanent.
//
// So a kit encodes the SHAPE and leaves the number blank:
//   • `unit`  — the thing this trade actually charges BY (linear foot, square,
//               visit, month, opening). This is real, transferable knowledge
//               and it is the part operators get wrong when they start.
//   • `basis` — one line on how the number is arrived at.
//   • `drives`— what legitimately moves the price up or down, so the operator
//               prices with the right variables in front of them.
// and the seeded service arrives UNPRICED. `unpricedServices()` is the list
// onboarding must walk before the workspace can send anything.
//
// Ratios and multipliers ARE included where they are structural to the trade
// ("a second storey is typically priced up, not the same") because a ratio is a
// statement about the work, not about a market's dollars.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHAT IS SAFE AND WHAT MUST BE CONFIRMED
// ═══════════════════════════════════════════════════════════════════════════
// Every kit carries `mustConfirm` — the machine-readable version of the same
// list. In short:
//
//   SAFE TO APPLY UNSEEN   service names, units, icons, display order, job
//                          durations, crew size, the measurements a quote for
//                          this trade needs, and message wording (which names
//                          no price and makes no promise).
//
//   MUST BE CONFIRMED      every rate (there are none — that IS the gate),
//                          deposit percentages, and anything in `claimBullets`.
//
// `claimBullets` is the sharp edge and it is kept OUT of the default scope for
// exactly that reason. "Fully insured", "WSIB covered", "5-year workmanship
// warranty", "licensed and certified" are not descriptions of work — they are
// representations about the operator's business, printed on a document a
// customer relies on. A kit that shipped them in the default bullets would make
// a promise on behalf of a business it has never met. They are offered as a
// separate, opt-in list the operator ticks, and nothing here adds one silently.
//
// ═══════════════════════════════════════════════════════════════════════════
// IMPORT DIRECTION
// ═══════════════════════════════════════════════════════════════════════════
// Imports catalog.js ONLY (itself a leaf). Never the reverse — catalog.js is
// pulled in by settings.svelte.js and sits next to the customer-facing public
// chunk, so it must stay dependency-free. This module does not import
// comms.svelte.js either: template merging takes the base list as an ARGUMENT
// (`mergeTemplates(DEFAULT_TEMPLATES, kit)`), the same "pure helpers take the
// value as an argument" rule business.js and pay.js follow, so nothing drags
// the store into a trade-content module.
//
// NOTHING IMPORTS THIS FILE YET. It is inert until the onboarding flow calls
// it, and the current business can only reach it by deliberately running
// onboarding against a workspace `kitBlockers()` will refuse.

import {
  CATALOG_ICONS,
  PRICE_BOOK_LIMITS,
  isServiceKey,
  pricingFromServices,
  priceBookIsPristine,
  unitOptions
} from './catalog.js';

// ───────────────────────────────────────────────────────────────────────────
// TEMPLATE TOKENS — the only substitutions a kit body may contain
//
// IDENTITY tokens resolve in business.js `identity()`; CONTEXT tokens are
// filled per send by comms.svelte.js `renderTemplate()`. A token outside this
// list is not substituted — it survives into the message as literal `{braces}`
// and goes out to a customer that way. `templateIssues()` below is how a kit
// (or a test) proves it never invented one.
// ───────────────────────────────────────────────────────────────────────────

/** business.js IDENTITY_TOKENS — facts about the operator. */
export const IDENTITY_TOKEN_NAMES = Object.freeze([
  'business', 'owner', 'etransfer', 'phone', 'website', 'review'
]);

/** comms.svelte.js renderTemplate() context pass — facts about the customer. */
export const CONTEXT_TOKEN_NAMES = Object.freeze([
  'name', 'date', 'time', 'service', 'total'
]);

const KNOWN_TOKENS = new Set([...IDENTITY_TOKEN_NAMES, ...CONTEXT_TOKEN_NAMES]);

/**
 * Tokens in a body that nothing will ever fill. Empty array means the body is
 * safe to send. Used by kitIssues() and by the kit test.
 * @param {string} body
 * @returns {string[]} the unknown token names, in order of appearance
 */
export function templateIssues(body) {
  const out = [];
  const re = /\{([a-z][a-z0-9_]*)\}/g;
  let m;
  while ((m = re.exec(String(body || ''))) !== null) {
    if (!KNOWN_TOKENS.has(m[1]) && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

// ───────────────────────────────────────────────────────────────────────────
// SHAPES
//
// service  { key, label, unit, icon, basis, drives?, addOn? }
//   key    a settings path segment — lowercase, dashed, ≤40 chars. Re-using a
//          compiled CATALOG key (wc-ext, gutters, pressure…) is intentional
//          where the trade genuinely offers that service: the row then keeps
//          the compiled rate instead of arriving at $0.
//   unit   what the trade charges BY. May be outside CATALOG_UNITS — the kit's
//          `units` list is what the editor should offer first for this trade.
//   basis  one line: how the number is arrived at.
//   drives what legitimately moves it. The variables to price against.
//   addOn  true for a line that is sold beside a main service, never alone.
//
// defaults { jobHours, crewSize, depositPct, recurringDays, minimumCharge }
//   jobHours       the duration a new job of this trade defaults to. REAL and
//                  safe — it is a scheduling guess the operator sees and drags.
//   depositPct     null unless the trade normally takes one. NEVER applied
//                  without confirmation; it changes what a customer is asked to
//                  pay up front.
//   recurringDays  the natural interval between visits for the recurring
//                  engine, or null for a trade that is not naturally recurring.
//   minimumCharge  true when this trade should carry a minimum-charge line.
// ───────────────────────────────────────────────────────────────────────────

const KIT_VERSION = 1;

/** Deep-freeze a kit so a consumer cannot mutate shared trade content. */
function freezeKit(kit) {
  for (const svc of kit.services) Object.freeze(svc);
  Object.freeze(kit.services);
  Object.freeze(kit.units);
  Object.freeze(kit.scope.bullets);
  Object.freeze(kit.scope);
  Object.freeze(kit.claimBullets);
  Object.freeze(kit.terms);
  Object.freeze(kit.measure);
  Object.freeze(kit.mustConfirm);
  Object.freeze(kit.defaults);
  for (const t of kit.templates) Object.freeze(t);
  Object.freeze(kit.templates);
  return Object.freeze({ version: KIT_VERSION, ...kit });
}

// ═══════════════════════════════════════════════════════════════════════════
// THE KITS
// ═══════════════════════════════════════════════════════════════════════════

// ─── Window cleaning ───────────────────────────────────────────────────────
// Residential glass first, with the gutter, wash and screen add-ons a window
// route sells alongside it.
const WINDOW_CLEANING = freezeKit({
  id: 'window-cleaning',
  trade: 'Window cleaning',
  blurb: 'Residential and storefront glass, screens, tracks and add-ons.',
  aliases: ['windows', 'glass', 'window washing'],
  pricingBasis: 'Per opening, split inside / outside, with access and storey driving the number.',
  units: ['per window', 'per screen', 'per pane', 'per hour', 'flat'],
  services: [
    { key: 'wc-int', label: 'Window cleaning · interior', unit: 'per window', icon: 'eye',
      checklist: ['Shoes off or covers on', 'Furniture and blinds moved clear', 'Glass cleaned edge to edge', 'Sills and frames wiped', 'Furniture put back', 'Walk-through with the customer'],
      basis: 'Counted per opening, inside only. Someone has to be home.',
      drives: 'Furniture to move, blinds, sills that need wiping, pets and shoes-off houses.' },
    { key: 'wc-ext', label: 'Window cleaning · exterior', unit: 'per window', icon: 'eye',
      checklist: ['Screens off and set aside', 'Glass cleaned and detailed', 'Frames and sills wiped', 'Screens back in', 'Drips and ladder marks checked'],
      basis: 'Counted per opening, outside only.',
      drives: 'Storey, ladder or pole access, storms and screens, how dirty the glass has been left.' },
    { key: 'wc-both', label: 'Window cleaning · both sides', unit: 'per window', icon: 'eye',
      checklist: ['Screens off and set aside', 'Outside glass cleaned and detailed', 'Inside glass cleaned, shoes off', 'Sills and frames wiped', 'Screens back in', 'Walk-through with the customer'],
      basis: 'The common residential sale — usually priced under inside + outside bought separately.',
      drives: 'Same as each side, plus one trip instead of two.' },
    { key: 'gutters', label: 'Gutter cleaning', unit: 'flat', icon: 'home',
      checklist: ['Gutters cleared by hand', 'Downspouts flushed and running', 'Debris bagged and taken away', 'Roof edge and walkways blown off', 'Before and after photos'],
      basis: 'The add-on sale on a window route.',
      drives: 'Storeys, roof pitch, tree cover, whether downspouts need flushing.' },
    { key: 'eaves', label: 'Eavestrough cleaning', unit: 'flat', icon: 'home',
      checklist: ['Gutters cleared by hand', 'Downspouts flushed and running', 'Debris bagged and taken away', 'Roof edge and walkways blown off', 'Before and after photos'],
      basis: 'Flat per home. The same work as gutters under the name half the country uses.',
      drives: 'Length of run, storeys, how long it has been left.' },
    { key: 'pressure', label: 'Pressure washing', unit: 'per hour', icon: 'sparkle',
      checklist: ['Windows and doors closed', 'Plants and outlets covered', 'Surface washed', 'Area rinsed and tidied', 'Before and after photos'],
      basis: 'Hourly when it rides along with a glass job.',
      drives: 'Surface, water access, chemical needed.' },
    { key: 'softwash', label: 'Soft wash', unit: 'flat', icon: 'sparkle',
      checklist: ['Windows and doors closed', 'Plants wetted and outlets covered', 'Soft wash applied, top down', 'Rinsed thoroughly', 'Plants rinsed again', 'Before and after photos'],
      basis: 'Flat per elevation. Chemistry, not pressure — the right method for siding.',
      drives: 'Wall area, storeys, growth, landscaping to protect.' },
    { key: 'screens', label: 'Screen cleaning', unit: 'per screen', icon: 'menu', addOn: true,
      basis: 'Per screen removed, washed and reseated.',
      drives: 'Screens that fight coming out; second-storey removal.' },
    { key: 'tracks', label: 'Track cleaning', unit: 'per window', icon: 'menu', addOn: true,
      basis: 'Vacuumed and wiped, per opening.',
      drives: 'Years of grit; sliders and patio doors take longer than casements.' },
    { key: 'skylights', label: 'Skylight cleaning', unit: 'each', icon: 'star',
      basis: 'Each, because access is the whole job.',
      drives: 'Roof pitch, height, whether a ladder reaches or it needs a pole or a lift.' },
    { key: 'postcon', label: 'Post-construction cleaning', unit: 'per hour', icon: 'building',
      checklist: ['Stickers and labels removed', 'Paint and debris scraped safely', 'Glass, frames and tracks cleaned', 'Sills wiped', 'Walk-through with the site contact'],
      basis: 'Hourly, always. Stickers, paint, silicone and stucco splatter make it unquotable per pane.',
      drives: 'Scraping required, whether the site is still dusty, protection needed on new frames.' },
    { key: 'commercial', label: 'Commercial window cleaning', unit: 'per hour', icon: 'building',
      checklist: ['Signed in with the site contact', 'Glass cleaned as quoted', 'Entrances and doors detailed', 'Area left clean', 'Signed out'],
      basis: 'Route work — usually hourly, or a per-visit flat once the route is known.',
      drives: 'Frequency, frontage, whether it is before-open or during business hours.' },
    { key: 'minimum-visit', label: 'Minimum visit charge', unit: 'flat', icon: 'menu',
      basis: 'The floor for showing up. Protects a small job from costing more in drive time than it earns.',
      drives: 'Drive distance and how tight the route is that day.' }
  ],
  defaults: {
    jobHours: 2,
    crewSize: 2,
    depositPct: null,
    recurringDays: 182,      // twice a year is the residential norm
    minimumCharge: true
  },
  measure: [
    'Number of openings, split by storey',
    'Inside, outside, or both',
    'Screens and tracks — how many',
    'Access: ladder, pole, or lift',
    'Anything unusual — leaded, stained, storms, skylights'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'Glass washed and squeegeed streak-free',
      'Sills and frames wiped down',
      'Screens removed, washed and reseated',
      'Tracks vacuumed and detailed',
      'Ladders and drop cloths — we leave the place as we found it'
    ]
  },
  claimBullets: [
    'Fully insured',
    'Satisfaction guaranteed — we come back if we missed anything'
  ],
  terms: [
    'Quote is based on the opening count above. If the count is different on the day, we confirm before we start.',
    'Interior work needs someone home or an arranged way in.',
    'Heavy rain or high wind moves the booking to the next clear day.'
  ],
  templates: [],   // the shipped defaults were written for this trade
  mustConfirm: ['every rate', 'minimum visit charge', 'claimBullets']
});

// ─── Pressure washing ──────────────────────────────────────────────────────
const PRESSURE_WASHING = freezeKit({
  id: 'pressure-washing',
  trade: 'Pressure washing',
  blurb: 'Exterior surface cleaning — house wash, flatwork, decks, fences, roofs.',
  aliases: ['power washing', 'soft wash', 'exterior cleaning'],
  pricingBasis: 'By SURFACE and by AREA. Different surfaces price differently per square foot — flatwork is not siding is not a roof.',
  units: ['per sq ft', 'per linear foot', 'flat', 'per hour', 'each'],
  services: [
    { key: 'house-soft-wash', label: 'House wash · soft wash', unit: 'per sq ft', icon: 'home',
      checklist: ['Windows and doors closed', 'Plants wetted and outlets covered', 'Soft wash applied, top down', 'Rinsed thoroughly', 'Plants rinsed again', 'Before and after photos'],
      basis: 'Measured on wall area, not floor area. Low pressure and chemistry, not a lance — pressure destroys siding.',
      drives: 'Storeys, siding type (vinyl vs stucco vs brick), organic growth on the north side, landscaping to protect.' },
    { key: 'driveway-wash', label: 'Driveway and flatwork', unit: 'per sq ft', icon: 'sparkle',
      checklist: ['Cars and items moved off', 'Surface cleaned', 'Edges and corners detailed', 'Rinsed clear', 'Before and after photos'],
      basis: 'Surface cleaner over the whole slab, then edges by hand.',
      drives: 'Concrete vs pavers vs asphalt, oil staining, rust, whether it has ever been cleaned.' },
    { key: 'patio-walkway', label: 'Patio and walkways', unit: 'per sq ft', icon: 'sparkle',
      checklist: ['Furniture and pots moved', 'Surface cleaned', 'Edges and steps detailed', 'Furniture put back', 'Before and after photos'],
      basis: 'Same as flatwork, priced separately because it is usually a different surface.',
      drives: 'Pavers needing re-sanding afterwards, steps, tight access.' },
    { key: 'deck-wash', label: 'Deck cleaning', unit: 'per sq ft', icon: 'sparkle',
      checklist: ['Furniture and pots moved', 'Boards cleaned with the grain', 'Rails and stairs done', 'Rinsed and left to dry', 'Before and after photos'],
      basis: 'Wood needs low pressure and a cleaner; composite needs its own chemistry.',
      drives: 'Wood vs composite, railings and spindles (slow), whether it is being sealed after.' },
    { key: 'deck-seal', label: 'Deck sealing or staining', unit: 'per sq ft', icon: 'star', addOn: true,
      basis: 'Sold with the wash, never instead of it. Priced per sq ft plus material.',
      drives: 'Number of coats, spindle count, product chosen, drying weather.' },
    { key: 'fence-wash', label: 'Fence washing', unit: 'per linear foot', icon: 'menu',
      checklist: ['Gates and plants protected', 'Sides washed as quoted', 'Rinsed', 'Before and after photos'],
      basis: 'Per linear foot — state clearly whether that is one side or both.',
      drives: 'Height, one side or two, wood vs vinyl, growth at the base.' },
    { key: 'roof-soft-wash', label: 'Roof soft wash', unit: 'per sq ft', icon: 'home',
      checklist: ['Gutters checked clear', 'Plants wetted and protected', 'Roof treated, no high pressure', 'Gutters and siding rinsed', 'Before and after photos'],
      basis: 'Chemical treatment of moss and algae. Never high pressure on shingles.',
      drives: 'Pitch, height, access, how far the growth has gone, runoff protection for plants.' },
    { key: 'gutter-brighten', label: 'Gutter face brightening', unit: 'per linear foot', icon: 'home', addOn: true,
      basis: 'Removing the black tiger stripes from the gutter face. Hand work, per foot.',
      drives: 'Storeys, length, how baked-on the staining is.' },
    { key: 'concrete-seal', label: 'Concrete sealing', unit: 'per sq ft', icon: 'star', addOn: true,
      basis: 'After the wash, once dry. Material is a real cost — price it in.',
      drives: 'Sealer type, coats, cure window, temperature.' },
    { key: 'stain-treatment', label: 'Rust and oil stain treatment', unit: 'flat', icon: 'star', addOn: true,
      basis: 'Per stain or per area, quoted on sight. Results are never guaranteed on old stains.',
      drives: 'Age, depth, surface porosity.' },
    { key: 'commercial-flatwork', label: 'Commercial flatwork', unit: 'per hour', icon: 'building',
      checklist: ['Area coned off', 'Gum and stains treated', 'Surface cleaned', 'Water directed as required', 'Before and after photos'],
      basis: 'Hourly or per-visit contract for lots, drive-thrus and sidewalks. Usually overnight.',
      drives: 'Night work, water source, waste-water capture requirements.' },
    { key: 'minimum-visit', label: 'Minimum visit charge', unit: 'flat', icon: 'menu',
      basis: 'The floor for rolling a rig out. Setup and breakdown cost the same on a small job.',
      drives: 'Drive distance, water fill time.' }
  ],
  defaults: {
    jobHours: 4,
    crewSize: 2,
    depositPct: null,
    recurringDays: 365,
    minimumCharge: true
  },
  measure: [
    'Surfaces to clean, each with its own area',
    'Square footage — wall area for siding, slab area for flatwork',
    'Linear feet for fences and gutter faces',
    'Storeys and access for anything above ground',
    'On-site water: is there a working outdoor tap, or does the rig need to arrive full',
    'Power availability if the equipment needs it'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'Surface pre-treated and washed with the right pressure for the material',
      'Plants and landscaping wet down and protected before we start',
      'Edges and corners detailed by hand',
      'Everything rinsed down when we finish'
    ]
  },
  claimBullets: [
    'Fully insured',
    'Soft-wash trained — no pressure damage to siding or shingles'
  ],
  terms: [
    'Quote assumes access to a working outdoor tap and standard power. Tell us if there is neither.',
    'Existing damage — loose siding, failed caulking, soft wood, cracked window seals — is noted before we start, not caused by us.',
    'Older stains, deep rust and etched concrete may lighten rather than disappear.',
    'Work moves to the next clear day if it is freezing or blowing.'
  ],
  templates: [
    { key: 'tmw', label: "Tomorrow's job",
      body: "Hi {name}, we're washing tomorrow at {time}. Two quick things: please move cars off the driveway and close all the windows. We'll need the outdoor tap on. See you then." },
    { key: 'done', label: 'Done',
      body: "Hi {name}, all finished outside — everything's rinsed down and the taps are off. Give it a day to dry fully. If anything looks missed once it dries, text me and we'll come back." }
  ],
  mustConfirm: ['every rate', 'minimum visit charge', 'claimBullets', 'whether fence pricing is one side or two']
});

// ─── Gutters ───────────────────────────────────────────────────────────────
const GUTTERS = freezeKit({
  id: 'gutters',
  trade: 'Gutters and eaves',
  blurb: 'Gutter cleaning, guards, downspouts and repairs.',
  aliases: ['eavestrough', 'gutter cleaning', 'leafguard'],
  pricingBasis: 'By LINEAR FOOT of gutter, or a flat per-storey price for a standard home. Storey count is the biggest single multiplier.',
  units: ['per linear foot', 'flat', 'each', 'per hour'],
  services: [
    { key: 'gutter-clean-lf', label: 'Gutter cleaning · per foot', unit: 'per linear foot', icon: 'home',
      checklist: ['Gutters cleared by hand', 'Downspouts flushed and running', 'Debris bagged and taken away', 'Roof edge and walkways blown off', 'Before and after photos'],
      basis: 'Measured along the eave. The honest basis for anything that is not a standard bungalow.',
      drives: 'Storeys (a second storey typically prices up, not the same), roof pitch, tree cover, gutter width.' },
    { key: 'gutter-clean-flat', label: 'Gutter cleaning · standard home', unit: 'flat', icon: 'home',
      checklist: ['Gutters cleared by hand', 'Downspouts flushed and running', 'Debris bagged and taken away', 'Roof edge and walkways blown off', 'Before and after photos'],
      basis: 'The flat price for a typical single-storey home on your route. Faster to quote over the phone.',
      drives: 'Set one price per storey band and hold to it; measure by the foot when the house is not typical.' },
    { key: 'downspout-clear', label: 'Downspout clearing', unit: 'each', icon: 'menu', addOn: true,
      basis: 'Per downspout flushed and proven to run.',
      drives: 'Underground drains, elbows, whether it needs to come apart.' },
    { key: 'gutter-guard', label: 'Gutter guard supply and install', unit: 'per linear foot', icon: 'star',
      checklist: ['Gutters cleaned first', 'Guards fitted and fastened', 'Downspouts tested', 'Debris taken away', 'Photos of the finished runs'],
      basis: 'Per foot installed, material plus labour. Quote the material separately if the customer is choosing.',
      drives: 'Guard type (mesh vs foam vs reverse-curve), storeys, whether the gutter needs cleaning first.' },
    { key: 'gutter-whiten', label: 'Gutter face whitening', unit: 'per linear foot', icon: 'sparkle', addOn: true,
      basis: 'Hand-cleaning the oxidised stripes off the outside face. Sold with a cleaning.',
      drives: 'Length, storeys, how long it has been left.' },
    { key: 'gutter-reseal', label: 'Seam and corner resealing', unit: 'each', icon: 'menu',
      checklist: ['Seams cleaned and dried', 'Sealant applied', 'Water test', 'Photos'],
      basis: 'Per joint or corner sealed.',
      drives: 'How many are leaking, whether the section needs to come down.' },
    { key: 'gutter-rehang', label: 'Rehang and re-pitch', unit: 'per linear foot', icon: 'menu',
      checklist: ['Old hangers removed', 'Pitch set toward the downspouts', 'New hangers fastened', 'Water test', 'Photos'],
      basis: 'Per foot re-secured and re-pitched so it actually drains.',
      drives: 'Rotten fascia (a different trade — flag it), spike vs hidden hanger, section length.' },
    { key: 'gutter-repair', label: 'Repairs and small parts', unit: 'per hour', icon: 'menu',
      basis: 'Hourly plus parts for anything that is not a clean-and-go.',
      drives: 'What is found once it is open. Quote a range and confirm on site.' },
    { key: 'roof-debris', label: 'Roof debris removal', unit: 'flat', icon: 'home', addOn: true,
      basis: 'Clearing valleys and the roof surface while up there. Usually sold with a cleaning.',
      drives: 'Pitch, height, volume of needles and leaves.' },
    { key: 'gutter-inspection', label: 'Inspection and photo report', unit: 'flat', icon: 'star',
      checklist: ['Every run checked', 'Downspouts tested', 'Photos of problems', 'Notes left for the customer'],
      basis: 'A paid look with photos, often credited against the work if they book.',
      drives: 'Size of the home; whether a written report is wanted.' },
    { key: 'minimum-visit', label: 'Minimum visit charge', unit: 'flat', icon: 'menu',
      basis: 'The floor for a ladder truck showing up.',
      drives: 'Drive distance and route density.' }
  ],
  defaults: {
    jobHours: 2,
    crewSize: 2,
    depositPct: null,
    recurringDays: 182,      // spring and fall is the standard cadence
    minimumCharge: true
  },
  measure: [
    'Linear feet of gutter, split by storey',
    'Number of downspouts',
    'Roof pitch and access — ladder-safe, or does it need a different approach',
    'Tree cover overhead',
    'Guards already installed (removal and refit is extra time)',
    'Anything visibly sagging, leaking or rotten — photograph it before touching it'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'Gutters hand-cleared end to end',
      'Downspouts flushed and confirmed running',
      'Debris bagged and taken away',
      'Ground left clear — nothing dumped in the beds',
      'Photos of anything we find that needs attention'
    ]
  },
  claimBullets: [
    'Fully insured',
    'Ladder-standoff protection — no dents or marks on your gutters'
  ],
  terms: [
    'Quote is based on the footage above and on ladder-safe access to the whole run.',
    'Existing damage — rot, sagging, failed seams, ice damage — is photographed and reported, not repaired, unless you ask for the repair.',
    'Underground drains are outside a standard cleaning. If a downspout will not run, we tell you and quote separately.',
    'Frozen or ice-packed gutters cannot be cleared safely and get rebooked.'
  ],
  templates: [
    { key: 'tmw', label: "Tomorrow's job",
      body: "Hi {name}, we're on for your gutters tomorrow at {time}. We'll need ladder access all the way around — if a gate is locked or a car is tight to the house, could you sort that before we arrive? You don't need to be home." },
    { key: 'done', label: 'Done',
      body: "Hi {name}, gutters are done and the downspouts are running clear. Debris is off site. I've kept photos of anything worth knowing about — text me if you'd like them." }
  ],
  mustConfirm: ['every rate', 'the flat standard-home price and which storey band it covers', 'minimum visit charge', 'claimBullets']
});

// ─── Landscaping / lawn care ───────────────────────────────────────────────
const LANDSCAPING = freezeKit({
  id: 'landscaping',
  trade: 'Landscaping and lawn care',
  blurb: 'Mowing rounds, seasonal cleanups, beds, hedges and installs.',
  aliases: ['lawn care', 'grounds', 'yard maintenance', 'gardening'],
  pricingBasis: 'Recurring work sells PER VISIT (or per season as a contract); project work sells by area or by the hour. Route density is the real margin.',
  units: ['per visit', 'per season', 'per hour', 'per sq ft', 'per yard', 'each'],
  services: [
    { key: 'mow-standard', label: 'Mow · standard lot', unit: 'per visit', icon: 'sun',
      checklist: ['Sticks and toys picked up first', 'Mowed', 'Edges trimmed along beds and walks', 'Driveway, walks and patio blown off', 'Gate closed'],
      basis: 'Per cut, banded by lot size. Cut, trim, edge and blow off in one price.',
      drives: 'Lot size band, gates and obstacles, slope, whether clippings are bagged.' },
    { key: 'mow-large', label: 'Mow · large or acreage', unit: 'per visit', icon: 'sun',
      checklist: ['Sticks and toys picked up first', 'Mowed', 'Edges trimmed along beds and walks', 'Driveway, walks and patio blown off', 'Gate closed'],
      basis: 'Its own band — a rider changes the economics entirely.',
      drives: 'Acreage, ditches and trees to go around, ride time.' },
    { key: 'season-contract', label: 'Seasonal maintenance contract', unit: 'per season', icon: 'star',
      basis: 'The whole season, billed monthly or up front, for a stated number of visits. State the visit count in writing.',
      drives: 'Visit count, what is included beyond mowing, season length in your region.' },
    { key: 'spring-cleanup', label: 'Spring cleanup', unit: 'per hour', icon: 'sun',
      checklist: ['Leaves and debris raked from lawn and beds', 'Beds edged', 'Dead growth cut back', 'Debris bagged or hauled', 'Hard surfaces blown off', 'Before and after photos'],
      basis: 'Hourly plus disposal — nobody can see what is under the leaves in April.',
      drives: 'Crew size, volume of debris, dump fees, whether beds are included.' },
    { key: 'fall-cleanup', label: 'Fall cleanup', unit: 'per hour', icon: 'cloud',
      checklist: ['Leaves cleared from lawn and beds', 'Perennials cut back as agreed', 'Final mow', 'Debris bagged or hauled', 'Hard surfaces blown off', 'Before and after photos'],
      basis: 'Hourly plus disposal. Often two passes, weeks apart — quote each.',
      drives: 'Tree count, timing relative to leaf drop, volume hauled.' },
    { key: 'bed-maintenance', label: 'Garden bed maintenance', unit: 'per hour', icon: 'sun',
      checklist: ['Weeds pulled', 'Edges tidied', 'Spent growth trimmed', 'Debris removed'],
      basis: 'Hourly. Weeding and cultivating never measures cleanly.',
      drives: 'Bed square footage, weed pressure, how long since the last visit.' },
    { key: 'mulch-install', label: 'Mulch supply and spread', unit: 'per yard', icon: 'menu',
      checklist: ['Beds weeded', 'Edges cut', 'Mulch spread evenly, off stems and siding', 'Walks blown off', 'Photos'],
      basis: 'Per cubic yard delivered and spread. Material and labour move together.',
      drives: 'Mulch type, wheelbarrow distance from the drop, edging required.' },
    { key: 'hedge-trim', label: 'Hedge and shrub trimming', unit: 'per hour', icon: 'sun',
      checklist: ['Shape agreed with the customer', 'Trimmed', 'Clippings raked from beds and lawn', 'Debris removed'],
      basis: 'Hourly including cleanup and haul-away.',
      drives: 'Height (anything needing a ladder is slower), species, how overgrown.' },
    { key: 'aeration', label: 'Core aeration', unit: 'per visit', icon: 'sun',
      checklist: ['Sprinkler heads and lines marked', 'Lawn aerated', 'Walks blown off'],
      basis: 'Per visit banded by lot size. Fast work, machine cost.',
      drives: 'Lot size, slope, whether overseeding follows.' },
    { key: 'overseed', label: 'Overseeding', unit: 'per sq ft', icon: 'sun', addOn: true,
      basis: 'Per square foot, seed included. Usually sold with aeration.',
      drives: 'Seed blend, coverage rate, whether topdressing is included.' },
    { key: 'fertilizer', label: 'Fertiliser application', unit: 'per visit', icon: 'sun',
      checklist: ['Product and rate recorded', 'Applied evenly', 'Granules blown off hard surfaces', 'Customer told when to water'],
      basis: 'Per application, per lot size band. Usually sold as a multi-round program.',
      drives: 'Product, rounds per season, local licensing for anything applied.' },
    { key: 'sod-install', label: 'Sod supply and install', unit: 'per sq ft', icon: 'menu',
      checklist: ['Ground graded and prepared', 'Sod laid tight, seams staggered', 'Rolled', 'Watered in', 'Watering instructions given'],
      basis: 'Per square foot laid, prep quoted separately — prep is most of the work.',
      drives: 'Existing surface removal, grading, irrigation, delivery access.' },
    { key: 'haul-away', label: 'Debris haul-away and dump fees', unit: 'flat', icon: 'menu', addOn: true,
      basis: 'Passed through at cost or as a flat per-load charge. Do not bury this in an hourly rate.',
      drives: 'Volume, local tip fees, whether it is clean green waste.' }
  ],
  defaults: {
    jobHours: 1.5,
    crewSize: 2,
    depositPct: null,
    recurringDays: 7,        // the weekly mowing round
    minimumCharge: true
  },
  measure: [
    'Lot size, and the mowable area within it',
    'Gate widths and access for equipment',
    'Bed square footage and hedge linear feet',
    'Slopes, ditches and anything a mower cannot take',
    'Clippings: mulched, or bagged and hauled',
    'Dogs, irrigation heads, invisible fence, kids toys',
    'Where the crew may park and unload'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'Cut, trim and edge every visit',
      'Hard surfaces blown clear before we leave',
      'Gates closed and latched behind us',
      'Cut height adjusted through the season for the weather'
    ]
  },
  claimBullets: [
    'Fully insured',
    'Licensed for the products we apply'
  ],
  terms: [
    'Visits are weather-dependent. A rained-out cut moves to the next dry day rather than being skipped.',
    'Seasonal contracts cover the visit count stated above; extra visits are quoted separately.',
    'Growth outpaces the schedule in spring — the first cuts of the year may need to be closer together.',
    'Please keep the lawn clear of toys, hoses and pet waste on service day.'
  ],
  templates: [
    { key: 'tmw', label: "Tomorrow's job",
      body: "Hi {name}, we're on your property tomorrow at {time}. Could you leave the gate unlocked and the lawn clear of toys and hoses? No need to be home." },
    { key: 'done', label: 'Done',
      body: "Hi {name}, all done for today — cut, trimmed, edged and blown off, gates closed behind us. See you next visit." },
    { key: 'skip-weather', label: 'Weather skip',
      body: "Hi {name}, it's too wet to cut today without tearing up the lawn, so we're moving you to the next dry day. Nothing to do on your end — I'll text when we're coming." }
  ],
  mustConfirm: ['every rate', 'lot-size bands behind each per-visit price', 'the visit count in a seasonal contract', 'claimBullets', 'local licensing for any product applied']
});

// ─── Snow removal ──────────────────────────────────────────────────────────
// The winter half of most outdoor crews in Canada, and a whole business for
// many. Priced two ways that must not be confused: a SEASON (one number for the
// winter, every storm past the trigger depth) and a PUSH (per visit, on call).
const SNOW_REMOVAL = freezeKit({
  id: 'snow-removal',
  trade: 'Snow removal',
  blurb: 'Driveways, walkways and lots — seasonal contracts, per-push visits and salting.',
  aliases: ['snow', 'snow plowing', 'snow plow', 'plowing', 'snow clearing', 'snow ploughing'],
  pricingBasis: 'A season for homes, per push or per hour for lots. The trigger depth decides when a visit happens.',
  units: ['per season', 'per visit', 'per hour', 'flat', 'each'],
  services: [
    { key: 'season-residential', label: 'Residential season contract', unit: 'per season', icon: 'cloud',
      checklist: ['Driveway cleared edge to edge', 'Windrow at the end of the drive cleared', 'Walk and steps cleared if included', 'Photo of the finished drive'],
      basis: 'One price for the winter, cleared every time a snowfall passes the trigger depth.',
      drives: 'Driveway length and width, trigger depth, walkway included or not, cars parked out front.' },
    { key: 'push-residential', label: 'Driveway clear · per visit', unit: 'per visit', icon: 'cloud',
      checklist: ['Driveway cleared edge to edge', 'Windrow at the end of the drive cleared', 'Walk and steps cleared if included', 'Photo of the finished drive'],
      basis: 'On call, for customers who will not sign a season. Priced above a season visit, because it is.',
      drives: 'Driveway size, snow depth on the day, whether the plow windrow at the end is included.' },
    { key: 'walkway-steps', label: 'Walkways and steps', unit: 'per visit', icon: 'home', addOn: true,
      basis: 'Shovelled or blown by hand, on top of the driveway.',
      drives: 'Length, number of steps, whether it is salted after.' },
    { key: 'salting', label: 'Salting and de-icing', unit: 'per visit', icon: 'sparkle', addOn: true,
      basis: 'Per application, material included. Say which product — pet-safe costs more.',
      drives: 'Area, product, how often freezing rain comes through.' },
    { key: 'lot-plowing', label: 'Commercial lot plowing', unit: 'per hour', icon: 'building',
      checklist: ['Lot plowed', 'Snow piled in the agreed spots', 'Entrances and sidewalks cleared', 'Salt down as agreed', 'Time and photos recorded'],
      basis: 'Hourly per machine, or per push once you know the lot.',
      drives: 'Lot size, the hour it must be open by, piling room, curbs and islands.' },
    { key: 'season-commercial', label: 'Commercial season contract', unit: 'per season', icon: 'building',
      checklist: ['Lot plowed', 'Snow piled in the agreed spots', 'Entrances and sidewalks cleared', 'Salt down as agreed', 'Time and photos recorded'],
      basis: 'A fixed winter price. Say what happens in a record season — a cap, or an overage rate.',
      drives: 'Lot size, response time promised, salting included or not.' },
    { key: 'snow-haul', label: 'Snow relocation and hauling', unit: 'per hour', icon: 'menu',
      basis: 'When there is nowhere left to pile it. Machine and truck hours.',
      drives: 'Volume, distance to where it can go, equipment needed.' },
    { key: 'roof-snow', label: 'Roof snow removal', unit: 'per hour', icon: 'home',
      checklist: ['Area below roped off', 'Snow pulled from the roof edge', 'Vents and gutters checked', 'Walkways below cleared'],
      basis: 'Hand work from the roof or a ladder. Always hourly.',
      drives: 'Pitch, height, ice under the snow, fall protection.' },
    { key: 'ice-dam', label: 'Ice dam removal', unit: 'per hour', icon: 'home',
      checklist: ['Area below roped off', 'Channels steamed through the ice', 'Gutters and downspouts opened', 'Photos'],
      basis: 'Steam, never chipping — chipping damages shingles. Hourly.',
      drives: 'Length of eave, ice thickness, access.' },
    { key: 'minimum-visit', label: 'Minimum visit charge', unit: 'flat', icon: 'menu',
      basis: 'The floor for rolling a truck out in a storm for a small job.',
      drives: 'Drive distance and how full the route is that night.' }
  ],
  defaults: {
    jobHours: 0.5,
    crewSize: 1,
    depositPct: null,
    recurringDays: null,     // storms, not a calendar
    minimumCharge: true
  },
  measure: [
    'Driveway length and width, or how many cars it holds',
    'Walkways and steps, and whether they are included',
    'The trigger depth the customer wants',
    'Where the snow can be piled',
    'What is in the way — curbs, gardens, a basketball net, cars parked out front'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'Driveway cleared after every snowfall past the trigger depth',
      'The windrow the city plow leaves at the end of the driveway',
      'Front walkway and steps cleared',
      'Edges staked before the first snow so nothing gets hit'
    ]
  },
  claimBullets: [
    'Fully insured',
    'Cleared before 7 am on weekdays'
  ],
  terms: [
    'A visit happens when snowfall passes the trigger depth on this quote.',
    'The season price covers the dates on this quote. Visits outside them are billed per visit.',
    'Please keep the driveway clear of cars and anything that could be buried when snow is forecast.'
  ],
  templates: [
    { key: 'tmw', label: 'Storm coming',
      body: "Hi {name}, snow is on the way. We'll clear you once it passes the trigger depth — please keep the driveway clear of cars if you can. No need to be home." },
    { key: 'done', label: 'Done',
      body: "Hi {name}, you're cleared — driveway, end of the driveway and front walk. Text me if the city plow comes back through and leaves a bank." }
  ],
  mustConfirm: ['every rate', 'trigger depth', 'the season dates', 'what a record season costs on a commercial contract', 'claimBullets']
});

// ─── Holiday lighting ──────────────────────────────────────────────────────
// Christmas and holiday light installs: a trade of its own for some crews and
// the autumn add-on for many window and gutter crews. Sold by the linear foot of
// roofline, with the lights either the customer's or supplied for the season.
const HOLIDAY_LIGHTING = freezeKit({
  id: 'holiday-lighting',
  trade: 'Holiday lighting',
  blurb: 'Christmas and holiday lights — install, takedown and storage.',
  aliases: ['christmas lights', 'christmas light installation', 'holiday lights', 'lights', 'light installation', 'christmas lighting'],
  pricingBasis: 'By the linear foot of roofline, with trees, shrubs and storage priced on top.',
  units: ['per linear foot', 'each', 'flat', 'per season', 'per hour'],
  services: [
    { key: 'roofline-install', label: 'Roofline lights · install', unit: 'per linear foot', icon: 'star',
      checklist: ['Design confirmed with the customer', 'Lights clipped straight and evenly spaced', 'Every strand tested', 'Timer set', 'Photo of the display lit'],
      basis: 'Measured along the eaves and peaks. Clips included.',
      drives: 'Storeys, roof pitch, peaks and gables, whose lights they are.' },
    { key: 'lights-supplied', label: 'Lights supplied for the season', unit: 'per linear foot', icon: 'star',
      basis: 'Your commercial-grade lights on their house for the season, back to you at takedown.',
      drives: 'Bulb style (C9, mini, strip), colour, how many seasons a set lasts you.' },
    { key: 'tree-wrap', label: 'Tree and trunk wraps', unit: 'each', icon: 'star',
      checklist: ['Wraps evenly spaced', 'Every strand tested', 'Cords tucked and secured'],
      basis: 'Per tree, priced on height and how tight the wrap is.',
      drives: 'Height, trunk only or branches too, whether it needs a lift.' },
    { key: 'shrub-lights', label: 'Shrubs and hedges', unit: 'each', icon: 'star', addOn: true,
      basis: 'Net lights or wraps, per shrub.',
      drives: 'Size and count.' },
    { key: 'pathway-lights', label: 'Pathway and driveway lights', unit: 'per linear foot', icon: 'star', addOn: true,
      basis: 'Stakes along a walk or driveway edge. Install before the ground freezes.',
      drives: 'Length, frozen ground, how far the power has to run.' },
    { key: 'wreath-garland', label: 'Wreaths and garland', unit: 'each', icon: 'star', addOn: true,
      basis: 'Hung and lit, per piece.',
      drives: 'Size, height, power run.' },
    { key: 'timers-power', label: 'Timers and power setup', unit: 'flat', icon: 'menu',
      checklist: ['Outlets tested', 'Timer set to the agreed hours', 'Cords secured, out of walkways'],
      basis: 'Outdoor timer, cord runs, and a check that the outlet is GFCI protected.',
      drives: 'Distance to the outlet, number of circuits.' },
    { key: 'takedown', label: 'Takedown', unit: 'flat', icon: 'menu',
      checklist: ['All lights and clips removed', 'Strands labelled by area', 'Packed for storage', 'Nothing left on the roof or lawn'],
      basis: 'Most crews include it in the install price. List it only if you charge it separately.',
      drives: 'Snow and ice on the roof when it comes down.' },
    { key: 'storage', label: 'Off-season storage', unit: 'per season', icon: 'menu', addOn: true,
      basis: 'Their lights boxed, labelled and stored until next year.',
      drives: 'Volume, and whether you test every strand before it goes back up.' },
    { key: 'service-call', label: 'Mid-season service call', unit: 'flat', icon: 'menu',
      checklist: ['Problem found', 'Fixed and tested', 'Customer told what happened'],
      basis: 'A strand out in December. If you include one free, say so on the quote.',
      drives: 'Drive distance, how much needs fixing.' },
    { key: 'minimum-visit', label: 'Minimum install charge', unit: 'flat', icon: 'menu',
      basis: 'The floor for a ladder, a truck and two people on a small house.',
      drives: 'Drive distance and how tight the install calendar is.' }
  ],
  defaults: {
    jobHours: 3,
    crewSize: 2,
    depositPct: null,
    recurringDays: 365,
    minimumCharge: true
  },
  measure: [
    'Roofline length — eaves and peaks, by storey',
    'Trees and shrubs to light, with rough heights',
    'Where the outdoor outlets are',
    "The customer's own lights, or yours",
    'Colour and bulb style they want'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'Lights installed to the layout agreed on this quote',
      'Clips, timers and cord runs',
      'Every strand tested before it goes up',
      'Takedown after the season'
    ]
  },
  claimBullets: [
    'Fully insured',
    'Free service call if a strand goes out during the season'
  ],
  terms: [
    'The price covers the layout on this quote. Anything added on the day is quoted before we put it up.',
    'Takedown is booked after the season on a dry day.',
    'Supplied lights stay ours and come down at takedown.'
  ],
  templates: [
    { key: 'tmw', label: "Tomorrow's install",
      body: "Hi {name}, we're putting your lights up tomorrow at {time}. We'll need the outdoor outlets working and room for a ladder along the house. No need to be home." },
    { key: 'done', label: 'Done',
      body: "Hi {name}, your lights are up and on the timer. If a strand goes out, text me and we'll sort it." }
  ],
  mustConfirm: ['every rate', 'whether takedown is included', 'claimBullets']
});

// ─── Painting ──────────────────────────────────────────────────────────────
const PAINTING = freezeKit({
  id: 'painting',
  trade: 'Painting',
  blurb: 'Interior and exterior repaints, trim, cabinets and staining.',
  aliases: ['painters', 'decorating', 'repaint'],
  pricingBasis: 'By AREA or by room, with prep as the variable that decides profit. Materials are quoted separately or stated as included — never left ambiguous.',
  units: ['per sq ft', 'per room', 'each', 'per hour', 'flat'],
  services: [
    { key: 'interior-room', label: 'Interior repaint · per room', unit: 'per room', icon: 'home',
      checklist: ['Furniture moved and covered', 'Floors covered', 'Holes patched and sanded', 'Edges cut in', 'Coats applied as quoted', 'Cleaned up and walked through with the customer'],
      basis: 'Walls, two coats, standard room size stated on the quote. The easiest thing for a homeowner to compare.',
      drives: 'Ceiling height, colour change or dark-to-light, wall condition, furniture to move.' },
    { key: 'interior-walls', label: 'Interior walls · per sq ft', unit: 'per sq ft', icon: 'home',
      checklist: ['Furniture moved and covered', 'Floors covered', 'Holes patched and sanded', 'Edges cut in', 'Coats applied as quoted', 'Cleaned up and walked through with the customer'],
      basis: 'Wall area, two coats. The honest basis for open-plan and anything non-standard.',
      drives: 'Coats needed, texture, cut-in length, height.' },
    { key: 'ceilings', label: 'Ceilings', unit: 'per sq ft', icon: 'home',
      basis: 'Per square foot. Priced apart from walls because the work is slower and messier.',
      drives: 'Height, texture or popcorn, stains needing a blocking primer.' },
    { key: 'trim-doors', label: 'Trim, doors and casing', unit: 'each', icon: 'menu',
      basis: 'Per door or per opening; baseboard by linear foot if you prefer.',
      drives: 'Number of coats, brush vs spray, existing finish, sanding required.' },
    { key: 'exterior-siding', label: 'Exterior · siding and body', unit: 'per sq ft', icon: 'building',
      checklist: ['Surfaces washed and scraped', 'Plants and walkways covered', 'Repairs and caulking done', 'Primer where needed', 'Coats applied as quoted', 'Cleaned up and walked through with the customer'],
      basis: 'Wall area. Weather and access decide the schedule more than the size does.',
      drives: 'Storeys and staging, substrate (wood vs stucco vs metal), washing and scraping needed, season.' },
    { key: 'exterior-trim', label: 'Exterior · trim, soffit and fascia', unit: 'per linear foot', icon: 'building',
      basis: 'Per linear foot. Slow, high, detailed work — never fold it into the body price.',
      drives: 'Height, condition, colour contrast needing extra coats.' },
    { key: 'deck-fence-stain', label: 'Deck and fence staining', unit: 'per sq ft', icon: 'sparkle',
      checklist: ['Surface clean and dry', 'Plants and siding protected', 'Stain applied evenly', 'Cleaned up and photos taken'],
      basis: 'Per square foot, after washing. Spindles and railings are the time sink.',
      drives: 'Wood condition, product, coats, whether stripping is needed first.' },
    { key: 'cabinet-refinish', label: 'Cabinet refinishing', unit: 'each', icon: 'star',
      checklist: ['Doors and hardware removed and labelled', 'Cleaned and degreased', 'Sanded and primed', 'Coats applied', 'Reinstalled and adjusted'],
      basis: 'Per door and drawer front. Count them — that is how this trade quotes it.',
      drives: 'Spray booth vs on site, degreasing, grain filling, hardware removal and refit.' },
    { key: 'prep-repair', label: 'Prep, patching and repairs', unit: 'per hour', icon: 'menu',
      basis: 'Hourly. Prep is the line that decides whether a paint job made money.',
      drives: 'Wall condition, nail pops, water damage, wallpaper removal, lead-safe requirements on older homes.' },
    { key: 'materials', label: 'Paint and materials', unit: 'flat', icon: 'menu',
      basis: 'Either passed through with a stated markup or included in the rate — the quote must say which.',
      drives: 'Product line chosen, sheen, coverage of the colour, coats.' },
    { key: 'colour-consult', label: 'Colour consultation', unit: 'flat', icon: 'star',
      basis: 'A flat session fee, often credited if they book.',
      drives: 'Length of the visit, whether samples are supplied.' }
  ],
  defaults: {
    jobHours: 8,
    crewSize: 2,
    depositPct: 25,          // MUST BE CONFIRMED — see mustConfirm
    recurringDays: null,
    minimumCharge: true
  },
  measure: [
    'Rooms, with dimensions and ceiling height',
    'Wall square footage and ceiling square footage',
    'Trim: door and window count, baseboard linear feet',
    'Current condition — patching, priming, wallpaper, water stains',
    'Colour change: light-to-dark or dark-to-light needs more coats',
    'Furniture: who moves it',
    'Exterior only — storeys, staging or lift, substrate, wash and scrape needed',
    'Build year: pre-1980 interiors may bring lead-safe requirements'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'Surfaces cleaned, sanded and patched before any paint goes on',
      'Floors, fixtures and furniture masked and covered',
      'Two finish coats unless the quote says otherwise',
      'Cut lines kept sharp — no tape lines left behind',
      'Site cleaned daily and left tidy at the end of each day'
    ]
  },
  claimBullets: [
    'Fully insured',
    'Workmanship warranty on the finish',
    'Lead-safe certified for pre-1980 homes'
  ],
  terms: [
    'Quote covers the surfaces and coats listed. Additional prep found once we start is quoted before we do it.',
    'Colour and sheen are confirmed in writing before we buy material.',
    'Exterior work is weather-dependent and needs the surface dry and the temperature above the product minimum.',
    'Please clear small items and valuables from the rooms before we arrive.'
  ],
  templates: [
    { key: 'tmw', label: "Tomorrow's job",
      body: "Hi {name}, we start tomorrow at {time}. Could you clear small items and anything breakable from the rooms, and let us know where the crew can park? We'll cover and mask everything else." },
    { key: 'done', label: 'Done',
      body: "Hi {name}, we're finished and cleaned up. Give the paint a few days to fully cure before you wash or lean anything against it. Take a walk around and text me if you spot anything you'd like touched up." }
  ],
  mustConfirm: ['every rate', 'the 25% deposit default', 'whether materials are included or passed through', 'claimBullets', 'lead-safe certification before claiming it']
});

// ─── Pools and spas ────────────────────────────────────────────────────────
const POOLS = freezeKit({
  id: 'pools',
  trade: 'Pool and spa service',
  blurb: 'Weekly service routes, openings and closings, repairs.',
  aliases: ['pool cleaning', 'spa', 'hot tub'],
  pricingBasis: 'Recurring service sells PER VISIT or as a flat MONTHLY route price. Openings, closings and repairs are the seasonal spikes around it.',
  units: ['per visit', 'per month', 'flat', 'per hour', 'each'],
  services: [
    { key: 'weekly-service', label: 'Weekly service visit', unit: 'per visit', icon: 'cloud',
      checklist: ['Skimmed and brushed', 'Vacuumed', 'Baskets emptied', 'Water tested', 'Chemicals adjusted and recorded', 'Equipment checked and running'],
      basis: 'Per visit: skim, brush, vacuum, empty baskets, test and balance. Say whether chemicals are included.',
      drives: 'Pool size, tree cover, salt vs chlorine, chemicals in or out of the price.' },
    { key: 'monthly-service', label: 'Monthly service plan', unit: 'per month', icon: 'star',
      checklist: ['Skimmed and brushed', 'Vacuumed', 'Baskets emptied', 'Water tested', 'Chemicals adjusted and recorded', 'Equipment checked and running'],
      basis: 'Flat monthly for a stated number of visits. Predictable for both sides — the better sell.',
      drives: 'Visits per month, chemicals included, season length.' },
    { key: 'chemicals', label: 'Chemicals', unit: 'per visit', icon: 'menu', addOn: true,
      basis: 'Billed at cost or as a flat per-visit chemical charge when not included in the service price.',
      drives: 'Water volume, sanitiser type, weather and bather load.' },
    { key: 'pool-opening', label: 'Pool opening', unit: 'flat', icon: 'sun',
      checklist: ['Cover removed, cleaned and stored', 'Equipment reconnected', 'Filled to level', 'Started up and checked for leaks', 'Water tested and balanced'],
      basis: 'Flat per pool: cover off and cleaned, equipment started, water balanced.',
      drives: 'Pool size, cover type and condition, water condition after winter, equipment age.' },
    { key: 'pool-closing', label: 'Pool closing', unit: 'flat', icon: 'cloud',
      checklist: ['Water balanced', 'Water lowered', 'Lines blown out and plugged', 'Equipment drained and winterized', 'Cover on and secured'],
      basis: 'Flat per pool: blow out lines, winterise equipment, chemicals, cover on.',
      drives: 'Pool size, plumbing runs, cover type, safety cover anchors.' },
    { key: 'green-recovery', label: 'Green pool recovery', unit: 'flat', icon: 'sparkle',
      checklist: ['Debris removed', 'Shocked', 'Filter cleaned', 'Brushed and vacuumed', 'Follow-up visit booked'],
      basis: 'Quoted per pool after a look, plus chemicals, plus return visits. Never quoted sight unseen.',
      drives: 'How far gone, filter capacity, whether a drain and acid wash is needed.' },
    { key: 'filter-clean', label: 'Filter clean or cartridge service', unit: 'flat', icon: 'menu',
      checklist: ['System off', 'Filter cleaned or cartridge swapped', 'Pressure checked after restart'],
      basis: 'Flat per service.',
      drives: 'Filter type (sand, DE, cartridge), condition, replacement media.' },
    { key: 'equipment-repair', label: 'Equipment repair', unit: 'per hour', icon: 'menu',
      basis: 'Hourly plus parts — pumps, heaters, valves, automation.',
      drives: 'Part availability, whether it needs a licensed electrician or gas fitter.' },
    { key: 'salt-cell-service', label: 'Salt cell service', unit: 'flat', icon: 'menu', addOn: true,
      basis: 'Flat per cell cleaned and tested.',
      drives: 'Scale build-up, cell age, replacement needed.' },
    { key: 'hot-tub-service', label: 'Hot tub service', unit: 'per visit', icon: 'cloud',
      checklist: ['Filter cleaned', 'Water tested and balanced', 'Cover checked'],
      basis: 'Per visit or per drain-and-refill. Its own product, not a small pool.',
      drives: 'Drain and refill, filter condition, water chemistry, jets and plumbing flush.' },
    { key: 'leak-detection', label: 'Leak detection', unit: 'flat', icon: 'star',
      basis: 'Flat investigation fee; the repair is quoted after it is found.',
      drives: 'Pool type, suspected location, equipment needed.' }
  ],
  defaults: {
    jobHours: 1,
    crewSize: 1,
    depositPct: null,
    recurringDays: 7,        // the weekly route
    minimumCharge: false
  },
  measure: [
    'Pool volume, type and surface',
    'Sanitiser system: chlorine, salt, UV, mineral',
    'Equipment make, model and age — pump, filter, heater, automation',
    'Cover type',
    'Tree cover and prevailing debris',
    'Gate code or how the crew gets to the back yard',
    'Dogs, and whether the gate must be re-latched',
    'Whether chemicals are included in the service price'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'Surface skimmed, walls brushed, floor vacuumed',
      'Skimmer and pump baskets emptied',
      'Water tested and balanced every visit',
      'Equipment checked and pressures noted',
      'A note left after every visit with the readings'
    ]
  },
  claimBullets: [
    'Fully insured',
    'Certified pool operator on every route'
  ],
  terms: [
    'Service visits need clear access to the pool area and the equipment pad.',
    'Chemicals are billed as noted on this quote. Heavy rain, heat waves and heavy use can require extra product.',
    'Equipment repairs are quoted for approval before any work is done.',
    'We re-latch every gate behind us — please tell us about any dog before the first visit.'
  ],
  templates: [
    { key: 'tmw', label: 'Next visit',
      body: "Hi {name}, we're on your pool tomorrow at {time}. We'll need gate access to the back — no need to be home. If the dog is out, just let me know." },
    { key: 'done', label: 'Done',
      body: "Hi {name}, pool's done for this week — skimmed, brushed, vacuumed and balanced. Readings are on the note by the equipment. Gate's latched behind us." },
    { key: 'chem-flag', label: 'Chemistry flag',
      body: "Hi {name}, the water's fighting us a bit this week and it'll need extra product to bring back into range. Wanted to flag it before it shows up on the invoice — text me if you'd like the details." }
  ],
  mustConfirm: ['every rate', 'whether chemicals are included in the visit price', 'what a monthly plan covers and how many visits', 'claimBullets']
});

// ─── Property maintenance ──────────────────────────────────────────────────
const PROPERTY_MAINTENANCE = freezeKit({
  id: 'property-maintenance',
  trade: 'Property maintenance',
  blurb: 'Recurring site contracts, handyman work, common areas and snow.',
  aliases: ['facilities', 'building maintenance', 'caretaking', 'janitorial'],
  pricingBasis: 'Recurring site work sells as a flat MONTHLY or seasonal contract per property; everything else is hourly plus materials. The contract is the business.',
  units: ['per month', 'per visit', 'per hour', 'per season', 'flat', 'each'],
  services: [
    { key: 'monthly-contract', label: 'Monthly site contract', unit: 'per month', icon: 'building',
      checklist: ['Signed in with the site contact', 'Property walked', 'Everything on the list done', 'Photos of anything that needs attention', 'Notes left for the manager'],
      basis: 'Flat monthly per property for a stated scope and visit frequency. Write the scope down — this is where disputes come from.',
      drives: 'Property size, visit frequency, what is in scope, response-time promise.' },
    { key: 'site-visit', label: 'Scheduled site visit', unit: 'per visit', icon: 'building',
      checklist: ['Signed in with the site contact', 'Property walked', 'Everything on the list done', 'Photos of anything that needs attention', 'Notes left for the manager'],
      basis: 'Per visit for properties not on a contract.',
      drives: 'Size, checklist length, travel.' },
    { key: 'handyman-labour', label: 'Handyman labour', unit: 'per hour', icon: 'menu',
      basis: 'Hourly plus materials, with a stated minimum. The catch-all line.',
      drives: 'Skill required, minimum callout, whether materials are supplied.' },
    { key: 'common-area-clean', label: 'Common area cleaning', unit: 'per visit', icon: 'sparkle',
      checklist: ['Floors swept and mopped', 'Garbage and recycling emptied', 'Glass and handles wiped', 'Lights checked'],
      basis: 'Per visit — lobbies, halls, stairwells, laundry, garbage rooms.',
      drives: 'Square footage, frequency, floor type, garbage volume.' },
    { key: 'snow-clearing', label: 'Snow clearing', unit: 'per visit', icon: 'cloud',
      basis: 'Per push (with a stated trigger depth) or per season. Both are legitimate — pick one and be explicit.',
      drives: 'Lot size, trigger depth, hauling vs stacking, 24-hour response, where snow may be piled.' },
    { key: 'salting', label: 'Salting and ice control', unit: 'per visit', icon: 'cloud', addOn: true,
      basis: 'Per application, material included or billed separately.',
      drives: 'Area treated, material cost, number of events.' },
    { key: 'season-contract', label: 'Seasonal contract', unit: 'per season', icon: 'star',
      basis: 'A whole season, flat, regardless of event count. You are selling certainty and carrying the weather risk.',
      drives: 'Historical event count, lot size, response-time promise, cap or no cap.' },
    { key: 'grounds-upkeep', label: 'Grounds upkeep', unit: 'per visit', icon: 'sun',
      checklist: ['Litter picked up', 'Lawn and beds tidied', 'Walkways blown off'],
      basis: 'Per visit — litter, beds, edges, general tidy.',
      drives: 'Property size, frequency, seasonal load.' },
    { key: 'filter-bulb-swap', label: 'Filters, bulbs and consumables', unit: 'each', icon: 'menu', addOn: true,
      basis: 'Per item, material plus the minute it takes. Bundle into the contract if it is routine.',
      drives: 'Item cost, height and access, quantity.' },
    { key: 'waste-removal', label: 'Bulk waste removal', unit: 'flat', icon: 'menu',
      basis: 'Per load, including tip fees. State what will not be taken.',
      drives: 'Volume, disposal fees, restricted materials.' },
    { key: 'emergency-callout', label: 'Emergency callout', unit: 'flat', icon: 'star',
      basis: 'Flat callout plus hourly, with its own after-hours rate stated in the contract.',
      drives: 'Time of day, response window promised, travel.' },
    { key: 'inspection-report', label: 'Inspection and photo report', unit: 'flat', icon: 'star',
      checklist: ['Every area on the list checked', 'Photos of issues', 'Report sent to the manager'],
      basis: 'Flat per property. Property managers pay for the paperwork as much as the walk.',
      drives: 'Property size, checklist depth, reporting format required.' }
  ],
  defaults: {
    jobHours: 2,
    crewSize: 1,
    depositPct: null,
    recurringDays: 30,
    minimumCharge: true
  },
  measure: [
    'Property size, and the areas actually in scope',
    'Visit frequency, and what happens on each visit',
    'Response-time expectation for anything urgent',
    'Access: keys, fobs, codes, alarm procedure, who holds what',
    'Site contact and after-hours contact',
    'Snow only — lot dimensions, trigger depth, where snow may be piled, hauling',
    'Who supplies materials and consumables',
    'Insurance and documentation the property manager requires'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'Scheduled visits on the frequency agreed above',
      'Standard checklist completed and signed off each visit',
      'Anything found outside scope reported with photos before it is touched',
      'One point of contact for the property'
    ]
  },
  claimBullets: [
    'Fully insured, certificate available on request',
    'WSIB coverage in good standing',
    'Bonded staff',
    'Guaranteed response time'
  ],
  terms: [
    'This contract covers the scope and frequency listed. Work outside it is quoted and approved before it is done.',
    'Access — keys, fobs and codes — is arranged before the first visit and returned at the end of the term.',
    'Emergency callouts outside scheduled hours are billed at the emergency rate stated above.',
    'Either party may end this agreement with written notice as set out below.'
  ],
  templates: [
    { key: 'tmw', label: 'Next visit',
      body: "Hi {name}, we're on site tomorrow at {time} for the scheduled visit. Nothing needed from you — I'll send a note if anything comes up." },
    { key: 'done', label: 'Visit complete',
      body: "Hi {name}, site visit complete. Checklist is done and I've noted anything worth knowing about with photos. Nothing urgent outstanding." },
    { key: 'found-issue', label: 'Issue found',
      body: "Hi {name}, we found something on site today that's outside the regular scope. I've got photos and I'd rather quote it than surprise you — want me to send it over?" }
  ],
  mustConfirm: ['every rate', 'the exact scope and visit count behind a monthly contract', 'snow trigger depth and whether the season price is capped', 'emergency and after-hours rates', 'claimBullets — insurance, WSIB, bonding and response-time promises are contractual']
});

// ─── General services ──────────────────────────────────────────────────────
// The honest fallback for a trade not listed. Deliberately tiny: four lines
// that fit every service business, so nobody has to delete eleven services that
// do not apply to them before they can quote.
const GENERAL = freezeKit({
  id: 'general',
  trade: 'General services',
  blurb: "The four lines every service business needs, for a trade that isn't listed yet.",
  aliases: ['other', 'custom'],
  pricingBasis: 'Start with labour and a callout, then add the lines your trade actually sells.',
  units: ['flat', 'per hour', 'per visit', 'each'],
  services: [
    { key: 'service-call', label: 'Service call', unit: 'flat', icon: 'menu',
      checklist: ['Problem confirmed with the customer', 'Work done', 'Area cleaned up', 'Customer shown the finished work'],
      basis: 'The flat fee to attend. Often credited against the work.',
      drives: 'Travel, after-hours, urgency.' },
    { key: 'labour', label: 'Labour', unit: 'per hour', icon: 'menu',
      basis: 'Hourly, per person on site.',
      drives: 'Skill required, crew size, access.' },
    { key: 'materials', label: 'Materials', unit: 'flat', icon: 'menu',
      basis: 'Passed through, with a stated markup.',
      drives: 'Supplier pricing, quantity.' },
    { key: 'minimum-visit', label: 'Minimum visit charge', unit: 'flat', icon: 'menu',
      basis: 'The floor for showing up.',
      drives: 'Drive distance, setup time.' }
  ],
  defaults: {
    jobHours: 2,
    crewSize: 1,
    depositPct: null,
    recurringDays: null,
    minimumCharge: true
  },
  measure: [
    'What the customer is asking for, in their words',
    'Where the work is, and how the crew gets in',
    'How long you think it takes, and with how many people',
    'Materials needed, and who supplies them'
  ],
  scope: {
    title: "What's included",
    bullets: [
      'The work described above, completed as quoted',
      'Site left clean',
      'Anything unexpected quoted for approval before we proceed'
    ]
  },
  claimBullets: ['Fully insured'],
  terms: [
    'Quote covers the work described above. Anything additional is quoted before it is done.',
    'Prices hold for 30 days from the date of this quote.'
  ],
  templates: [],
  mustConfirm: ['every rate', 'claimBullets']
});

/** Every kit, in the order a picker should offer them. */
export const STARTER_KITS = Object.freeze([
  WINDOW_CLEANING,
  PRESSURE_WASHING,
  GUTTERS,
  LANDSCAPING,
  SNOW_REMOVAL,
  HOLIDAY_LIGHTING,
  PAINTING,
  POOLS,
  PROPERTY_MAINTENANCE,
  GENERAL
]);

/** The id a workspace gets when it never chose — the safest, smallest kit. */
export const FALLBACK_KIT_ID = 'general';

// ═══════════════════════════════════════════════════════════════════════════
// LOOKUP
// ═══════════════════════════════════════════════════════════════════════════

/** The kit for an id or a trade alias, or null. Never throws on junk. */
export function starterKit(id) {
  const k = String(id || '').toLowerCase().trim();
  if (!k) return null;
  return STARTER_KITS.find(kit => kit.id === k)
      || STARTER_KITS.find(kit => kit.trade.toLowerCase() === k)
      || STARTER_KITS.find(kit => kit.aliases.some(a => a === k))
      || null;
}

/** Everything a trade picker needs, and nothing it doesn't. */
export function kitOptions() {
  return STARTER_KITS.map(kit => ({
    id: kit.id,
    trade: kit.trade,
    blurb: kit.blurb,
    serviceCount: kit.services.length,
    pricingBasis: kit.pricingBasis
  }));
}

/**
 * Best-effort match from whatever the operator typed for their business type.
 * Falls back to the general kit rather than to nothing — an operator who typed
 * "dog grooming" is better served by four honest lines than by a window book.
 */
export function kitForTrade(text) {
  const s = String(text || '').toLowerCase().trim();
  if (!s) return starterKit(FALLBACK_KIT_ID);
  const direct = starterKit(s);
  if (direct) return direct;
  for (const kit of STARTER_KITS) {
    if (kit.id === FALLBACK_KIT_ID) continue;
    const words = [kit.id.replace(/-/g, ' '), kit.trade.toLowerCase(), ...kit.aliases];
    if (words.some(w => s.includes(w) || w.includes(s))) return kit;
  }
  return starterKit(FALLBACK_KIT_ID);
}

// ═══════════════════════════════════════════════════════════════════════════
// APPLYING A KIT
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Why this workspace must NOT have a kit applied to it. Empty array = safe.
 *
 * THE GUARD ON THE LIVE BUSINESS. Applying a kit rewrites what every picker
 * offers and hides services the crew uses daily. That is right for an empty
 * workspace on day one and catastrophic for a running one, so the decision is
 * made here, explicitly, with the caller supplying the two facts it owns.
 *
 * @param {{ pricing?: object|null, hasHistory?: boolean, kitApplied?: string|null }} ctx
 *   pricing     the raw `settings.pricing` node (from rawOverride('pricing'))
 *   hasHistory  true when this workspace has jobs, invoices, quotes or clients.
 *               The caller answers this — catalog.js cannot see the data doc.
 *   kitApplied  the kit id already recorded for this workspace, if any
 * @returns {string[]} human-readable reasons, safe to show in a confirm dialog
 */
export function kitBlockers({ pricing = null, hasHistory = false, kitApplied = null } = {}) {
  const out = [];
  if (!priceBookIsPristine(pricing)) {
    out.push('This workspace already has a price book — services have been renamed, re-rated, added or reordered.');
  }
  if (hasHistory) {
    out.push('This workspace already has work in it. A starter kit is for an empty workspace.');
  }
  if (kitApplied) {
    out.push(`A starter kit (${kitApplied}) has already been applied here.`);
  }
  return out;
}

/**
 * Services in this kit that have no price. Today that is ALL of them, because
 * kits ship no prices — this function exists so onboarding can prove it walked
 * the list, and so it keeps working if a kit ever carries a rate.
 *
 * A compiled service (a key CATALOG already knows) is NOT listed: it resolves
 * to the shipped rate, which is the same number an untouched workspace shows
 * today. It still deserves a look, which is what `inherited` marks.
 *
 * @returns {Array<{key,label,unit,basis,drives,inherited:boolean}>}
 */
export function unpricedServices(kit) {
  const k = typeof kit === 'string' ? starterKit(kit) : kit;
  if (!k) return [];
  const { applied } = pricingFromServices(k.services, { hideCompiled: false });
  const byKey = new Map(applied.map(a => [a.key, a]));
  return k.services
    .filter(s => !byKey.get(s.key)?.priced)
    .map(s => ({
      key: s.key,
      label: s.label,
      unit: s.unit,
      basis: s.basis || '',
      drives: s.drives || '',
      inherited: byKey.get(s.key)?.known === true
    }));
}

/**
 * Merge a kit's message wording onto a base template list.
 *
 * PURE, and the base comes from the caller — `mergeTemplates(DEFAULT_TEMPLATES,
 * kit)` — so this module never imports comms.svelte.js and the two lists can
 * never drift into two copies of the same eleven bodies.
 *
 * A kit entry with a key the base already has REPLACES that body (same key, so
 * every chip and shortcut that looks the template up by key still finds it). A
 * key the base doesn't have is APPENDED. Base entries a kit says nothing about
 * are carried through untouched — which is what makes it safe to write the
 * result to `data.templates`, where `getTemplates()` uses the stored list
 * WHOLESALE and anything dropped here would vanish from the app.
 *
 * @param {Array<{key,label,body}>} base   normally comms DEFAULT_TEMPLATES
 * @param {object|string} kit
 * @returns {Array<{key,label,body}>}
 */
export function mergeTemplates(base, kit) {
  const k = typeof kit === 'string' ? starterKit(kit) : kit;
  const rows = (Array.isArray(base) ? base : [])
    .filter(t => t && typeof t.key === 'string' && typeof t.body === 'string')
    .map(t => ({ key: t.key, label: t.label || t.key, body: t.body }));
  if (!k) return rows;

  const byKey = new Map(rows.map((t, i) => [t.key, i]));
  for (const t of k.templates) {
    if (!t || typeof t.key !== 'string' || typeof t.body !== 'string') continue;
    if (templateIssues(t.body).length > 0) continue;   // never ship an unfillable token
    const row = { key: t.key, label: t.label || t.key, body: t.body };
    const at = byKey.get(t.key);
    if (at == null) { byKey.set(t.key, rows.length); rows.push(row); }
    else rows[at] = row;
  }
  return rows;
}

/**
 * The quote-document defaults for this trade: the scope bullets, the fine
 * print, and the claim lines held back for the operator to tick.
 *
 * `bullets` describe WORK. `claimBullets` are representations about the
 * business — insurance, licensing, warranties, response times — and they are
 * returned separately and never merged in by default. Pass
 * `{ claims: ['Fully insured'] }` to include the ones the operator has
 * confirmed, and only those.
 *
 * @param {object|string} kit
 * @param {{ claims?: string[] }} [opts]
 */
export function kitQuoteDefaults(kit, opts = {}) {
  const k = typeof kit === 'string' ? starterKit(kit) : kit;
  if (!k) return { bulletsTitle: "What's included", bullets: [], terms: [], claimsAvailable: [] };
  const allowed = new Set(Array.isArray(opts.claims) ? opts.claims : []);
  const claims = k.claimBullets.filter(c => allowed.has(c));
  return {
    bulletsTitle: k.scope.title,
    bullets: [...k.scope.bullets, ...claims],
    terms: [...k.terms],
    claimsAvailable: [...k.claimBullets]
  };
}

/**
 * THE ONE-WRITE PLAN. Everything onboarding needs, with the part that touches
 * Firestore separated from the part that is only for the screen.
 *
 *     const plan = kitApplyPlan('gutters', {
 *       baseTemplates: DEFAULT_TEMPLATES,
 *       pricing: rawOverride('pricing'),
 *       hasHistory: store.jobs.length > 0 || store.clients.length > 0
 *     });
 *     if (plan.blockers.length) return;      // refuse — see kitBlockers()
 *     await patchData(plan.write);           // ONE merge write
 *
 * `plan.write` contains ONLY paths that already exist in the data document:
 *   settings.pricing   the price book overrides priceBook() has always read
 *   templates          the same array TemplatesEditor writes
 * Nothing else is written. Durations, crew size, deposit percentage, the
 * measurement checklist and the quote defaults come back on the plan for the
 * onboarding UI to use and confirm — they are deliberately NOT written, because
 * the settings manifest does not own a path for them yet and an unmanifested
 * settings key is an orphan no editor can reach.
 *
 * @param {object|string} kit
 * @param {{ baseTemplates?: Array, pricing?: object|null, hasHistory?: boolean,
 *           kitApplied?: string|null, includeTemplates?: boolean,
 *           hideCompiled?: boolean, claims?: string[] }} [opts]
 */
export function kitApplyPlan(kit, opts = {}) {
  const k = typeof kit === 'string' ? starterKit(kit) : kit;
  if (!k) {
    return {
      kitId: null, trade: null, write: null, blockers: ['Unknown starter kit.'],
      notes: [], pricingReport: null, defaults: null, quote: null,
      measure: [], needsPrice: [], mustConfirm: [], units: unitOptions()
    };
  }

  const blockers = kitBlockers({
    pricing: opts.pricing ?? null,
    hasHistory: opts.hasHistory === true,
    kitApplied: opts.kitApplied || null
  });

  const { pricing, applied, skipped, hidden } = pricingFromServices(k.services, {
    hideCompiled: opts.hideCompiled !== false
  });

  const notes = [];
  for (const s of skipped) notes.push(`Service “${s.key}” was not seeded (${s.why}).`);
  if (hidden.length) {
    notes.push(`${hidden.length} shipped window-cleaning services are hidden for this trade. They can be restored from the price book at any time.`);
  }

  const write = { settings: { pricing } };

  const includeTemplates = opts.includeTemplates !== false;
  const base = Array.isArray(opts.baseTemplates) ? opts.baseTemplates : null;
  if (includeTemplates && k.templates.length > 0) {
    if (base && base.length > 0) {
      write.templates = mergeTemplates(base, k);
    } else {
      // FAILS CLOSED. getTemplates() uses store.templates WHOLESALE when it is
      // non-empty, so writing only the kit's two or three bodies would delete
      // the other eight from the app. Without the base list we write nothing.
      notes.push('Message templates were not seeded — the base template list was not supplied, and writing a partial list would drop the rest.');
    }
  }

  return {
    kitId: k.id,
    trade: k.trade,
    write,
    blockers,
    notes,
    pricingReport: { applied, skipped, hidden },
    defaults: { ...k.defaults },
    quote: kitQuoteDefaults(k, { claims: opts.claims }),
    measure: [...k.measure],
    needsPrice: unpricedServices(k),
    mustConfirm: [...k.mustConfirm],
    units: unitOptions(k.units)
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// SELF-CHECK — what a test asserts about every kit
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Problems in a kit's own data: keys that could never be a settings path, units
 * the price-book editor could not store, icons Icon.svelte does not know,
 * template tokens nothing will fill, a book bigger than one Firestore doc
 * should carry. Empty array = the kit is structurally sound.
 *
 * Not called at runtime — this is the assertion surface. `kitIssues()` over
 * STARTER_KITS is the whole test.
 *
 * @param {object|string} kit
 * @returns {string[]}
 */
export function kitIssues(kit) {
  const k = typeof kit === 'string' ? starterKit(kit) : kit;
  if (!k) return ['Unknown kit.'];
  const out = [];
  const seen = new Set();

  if (k.services.length > PRICE_BOOK_LIMITS.maxServices) {
    out.push(`${k.id}: ${k.services.length} services exceeds the ${PRICE_BOOK_LIMITS.maxServices} the price book allows.`);
  }
  for (const s of k.services) {
    if (!isServiceKey(s.key)) out.push(`${k.id}: “${s.key}” is not a usable service key.`);
    if (seen.has(s.key)) out.push(`${k.id}: duplicate service key “${s.key}”.`);
    seen.add(s.key);
    if (!s.label || s.label.length > PRICE_BOOK_LIMITS.maxLabelLen) {
      out.push(`${k.id}: label for “${s.key}” is missing or over ${PRICE_BOOK_LIMITS.maxLabelLen} characters.`);
    }
    if (!s.unit || s.unit.length > PRICE_BOOK_LIMITS.maxUnitLen) {
      out.push(`${k.id}: unit for “${s.key}” is missing or over ${PRICE_BOOK_LIMITS.maxUnitLen} characters.`);
    }
    if (!CATALOG_ICONS.includes(s.icon)) out.push(`${k.id}: icon “${s.icon}” on “${s.key}” is not one Icon.svelte knows.`);
    if (!s.basis) out.push(`${k.id}: “${s.key}” has no pricing basis written.`);
    if ('rate' in s) out.push(`${k.id}: “${s.key}” carries a rate. Starter kits ship no prices.`);
  }
  for (const t of k.templates) {
    const bad = templateIssues(t.body);
    if (bad.length) out.push(`${k.id}: template “${t.key}” uses ${bad.map(b => `{${b}}`).join(', ')}, which nothing fills.`);
  }
  if (!k.scope.bullets.length) out.push(`${k.id}: no scope bullets.`);
  if (!k.mustConfirm.length) out.push(`${k.id}: nothing marked as needing confirmation.`);
  return out;
}

/** kitIssues() across every kit, flattened. Empty = all kits sound. */
export function allKitIssues() {
  return STARTER_KITS.flatMap(kitIssues);
}
