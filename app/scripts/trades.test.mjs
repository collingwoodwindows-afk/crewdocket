// trades.test.mjs — the trade packs, the price-book seam, and the one
// invariant everything else in this wave rests on:
//
//     A WORKSPACE WITH NO TRADE SET IS TODAY'S WINDOW-CLEANING BUSINESS.
//
// Sam's live business has no `settings.trade` node and no `settings.pricing`
// node. Every assertion below that says "byte-identical" is checking that a
// pack, a duration, a unit or a word added for CrewDocket cannot change what
// his app renders or what his price book resolves to.
//
// Run: node v2/scripts/trades.test.mjs
// Pure node, no bundler, no DOM — same shape as the other six suites.

import {
  CATALOG, CATALOG_UNITS, CATALOG_ICONS, PRICE_BOOK_LIMITS,
  DEFAULT_JOB_MINUTES, SERVICE_MINUTES_MAX,
  priceBook, livePriceBook, serviceMinutes, catalogItem,
  isServiceKey, priceBookIsPristine
} from '../src/lib/catalog.js';
import {
  TRADES, TRADE_KEYS, DEFAULT_TRADE_KEY, TRADE_ANCHORS, ANCHOR_GAPS,
  ANCHOR_DISCLAIMER, tradePricing, tradeAnchors, anchorGaps, pricingWithAnchors,
  tradeServices, defaultJobMinutes, defaultJobHours,
  workerNoun, crewNoun, jobNoun, serviceTitleLabel, unitsForTrade
} from '../src/lib/trades.js';
import { MAX_PLAUSIBLE_JOB_MINUTES } from '../src/lib/jobcost.js';
import { allKitIssues } from '../src/lib/starterKits.js';

let pass = 0, fail = 0;
const sections = new Set();
function ok(cond, msg, section) {
  sections.add(section);
  if (cond) { pass++; return; }
  fail++;
  console.log(`  ✗ [${section}] ${msg}`);
}
const eq = (a, b, msg, s) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} — got ${JSON.stringify(a)}`, s);

// ── 1. The ceiling that jobcost.js owns ────────────────────────────────────
// catalog.js duplicates MAX_PLAUSIBLE_JOB_MINUTES because it is a leaf and
// cannot import the money layer. This is the assertion that keeps the copy
// honest. If it fails, DO NOT change catalog.js to match — go read
// jobcost.js:47 and decide whether a booking longer than the plausibility
// ceiling is really what you want.
ok(SERVICE_MINUTES_MAX === MAX_PLAUSIBLE_JOB_MINUTES,
  `SERVICE_MINUTES_MAX (${SERVICE_MINUTES_MAX}) must equal jobcost MAX_PLAUSIBLE_JOB_MINUTES (${MAX_PLAUSIBLE_JOB_MINUTES})`, 'ceiling');
for (const c of CATALOG) {
  ok(serviceMinutes(c.key) <= SERVICE_MINUTES_MAX, `${c.key} duration over the ceiling`, 'ceiling');
  ok(serviceMinutes(c.key) >= 15, `${c.key} duration under 15 minutes`, 'ceiling');
}
for (const k of TRADE_KEYS) {
  const m = TRADES[k].jobMinutes;
  ok(Number.isFinite(m) && m >= 15 && m <= SERVICE_MINUTES_MAX,
    `${k}.jobMinutes ${m} is outside 15..${SERVICE_MINUTES_MAX} — a trade whose standard booking exceeds the plausibility ceiling has every job read as untimed`, 'ceiling');
}

// ── 2. Duration: today is still two hours ──────────────────────────────────
ok(DEFAULT_JOB_MINUTES === 120, 'default is still 120 minutes', 'duration');
ok(defaultJobMinutes() === 120, 'no-argument defaultJobMinutes is 120', 'duration');
ok(defaultJobHours() === 2, 'no-argument defaultJobHours is exactly the `dur: 2` literal', 'duration');
ok(defaultJobMinutes('skylights') === 60, 'a short service resolves short', 'duration');
ok(defaultJobHours('postcon') === 4, 'post-construction resolves to 4h', 'duration');
ok(defaultJobMinutes('not-a-real-key') === 120, 'an unknown key falls through to the trade default', 'duration');
ok(defaultJobMinutes('') === 120, 'an empty key falls through', 'duration');
ok(defaultJobMinutes(null) === 120, 'null falls through', 'duration');
ok(serviceMinutes(undefined) === DEFAULT_JOB_MINUTES, 'serviceMinutes never throws on junk', 'duration');
for (const c of CATALOG) {
  ok(catalogItem(c.key).defaultDurMin > 0, `${c.key} carries a duration`, 'duration');
}

// ── 3. The window pack is a no-op ──────────────────────────────────────────
// This is the whole byte-identical guarantee for the live business.
const wcPricing = tradePricing('window-cleaning');
eq(Object.keys(wcPricing.catalog), [],
  'the window-cleaning pack writes ZERO catalog overrides', 'no-op');
eq(wcPricing.order, CATALOG.map(c => c.key),
  'the window-cleaning pack order is the compiled order', 'no-op');
eq(priceBook(wcPricing), priceBook(null),
  'applying the window pack resolves byte-for-byte as an untouched workspace', 'no-op');
eq(pricingWithAnchors('window-cleaning').catalog, {},
  'even the anchored form writes nothing for window cleaning — its rates live in CATALOG', 'no-op');
ok(priceBookIsPristine(null) === true, 'no settings means a pristine book', 'no-op');
ok(livePriceBook().length === CATALOG.length, 'the live book with no resolvers is the compiled book', 'no-op');

// ── 4. Vocabulary: an unset trade renders today's words ────────────────────
ok(DEFAULT_TRADE_KEY === 'window-cleaning', 'the unset trade is window cleaning, never general', 'vocabulary');
ok(workerNoun() === 'cleaner', 'worker noun is "cleaner"', 'vocabulary');
ok(workerNoun({ cap: true }) === 'Cleaner', 'capitalised worker noun is the literal the sweep replaced', 'vocabulary');
ok(workerNoun({ plural: true, cap: true }) === 'Cleaners', 'plural worker noun', 'vocabulary');
ok(jobNoun() === 'clean' && jobNoun({ plural: true }) === 'cleans', 'job noun', 'vocabulary');
ok(serviceTitleLabel() === 'Window Cleaning', 'the data default is unchanged', 'vocabulary');
// The documented collision. crewNoun() is the TEAM noun and is NOT the word
// that replaces "Cleaner" — see the note on the export.
ok(crewNoun() === 'crew', 'crewNoun is the team noun, not the worker noun', 'vocabulary');
ok(crewNoun() !== workerNoun(), 'crewNoun and workerNoun are different words on purpose', 'vocabulary');

// ── 5. Packs: shape, and no money in them ──────────────────────────────────
for (const k of TRADE_KEYS) {
  const p = TRADES[k].pricing;
  ok(p && typeof p.catalog === 'object', `${k} has a pricing node`, 'packs');
  ok(Object.isFrozen(p), `${k} pricing node is frozen`, 'packs');
  for (const [sk, entry] of Object.entries(p.catalog)) {
    ok(!('rate' in entry), `${k}.${sk} carries a rate in the DEFAULT pack — packs ship no prices`, 'packs');
    for (const field of Object.keys(entry)) {
      ok(['label', 'unit', 'icon', 'custom', 'hidden'].includes(field),
        `${k}.${sk} writes "${field}", which priceBook() does not read`, 'packs');
    }
  }
  const order = p.order || [];
  ok(order.length > 0, `${k} pack has a display order`, 'packs');
  ok(new Set(order).size === order.length, `${k} pack order has duplicates`, 'packs');
  ok(order.length <= PRICE_BOOK_LIMITS.maxServices, `${k} pack exceeds maxServices`, 'packs');
  for (const key of order) ok(isServiceKey(key), `${k}: "${key}" is not a legal settings segment`, 'packs');
  for (const s of tradeServices(k)) {
    ok(CATALOG_ICONS.includes(s.icon), `${k}.${s.key} uses icon "${s.icon}", which Icon.svelte does not know`, 'packs');
    ok(s.unit && s.unit.length <= PRICE_BOOK_LIMITS.maxUnitLen, `${k}.${s.key} unit is unstorable`, 'packs');
    ok(s.label && s.label.length <= PRICE_BOOK_LIMITS.maxLabelLen, `${k}.${s.key} label is unstorable`, 'packs');
  }
}
// The eight trades the onboarding spec names, plus general, all exist.
for (const k of ['window-cleaning', 'pressure-washing', 'gutters', 'landscaping',
                 'painting', 'hvac', 'roofing', 'pools', 'general']) {
  ok(TRADE_KEYS.includes(k), `the spec names "${k}" and the registry does not have it`, 'packs');
}
ok(allKitIssues().length === 0, `starterKits self-check: ${allKitIssues().join(' | ')}`, 'packs');

// ── 6. Anchors are marked, gapped, and never written by default ────────────
ok(typeof ANCHOR_DISCLAIMER === 'string' && ANCHOR_DISCLAIMER.length > 20,
  'the disclaimer exists and is quotable', 'anchors');
ok(!('window-cleaning' in TRADE_ANCHORS),
  'window cleaning has no anchors — its numbers are real money in CATALOG', 'anchors');
for (const [t, m] of Object.entries(TRADE_ANCHORS)) {
  ok(TRADE_KEYS.includes(t), `anchors for unknown trade "${t}"`, 'anchors');
  const keys = new Set(tradeServices(t).map(s => s.key));
  for (const [k, v] of Object.entries(m)) {
    ok(keys.has(k), `orphan anchor ${t}.${k} — no service by that key`, 'anchors');
    ok(typeof v === 'number' && Number.isFinite(v) && v > 0,
      `anchor ${t}.${k} is not a positive number (a seeded 0 is a service given away)`, 'anchors');
    ok(Math.round(v * 100) === v * 100, `anchor ${t}.${k} is not a whole number of cents`, 'anchors');
  }
}
for (const [t, m] of Object.entries(ANCHOR_GAPS)) {
  const keys = new Set(tradeServices(t).map(s => s.key));
  for (const k of Object.keys(m)) {
    ok(keys.has(k), `orphan gap note ${t}.${k}`, 'anchors');
    ok(!(TRADE_ANCHORS[t] && k in TRADE_ANCHORS[t]),
      `${t}.${k} is both anchored and declared a gap`, 'anchors');
  }
}
// Every unanchored service is explained, and every gap reads as a sentence.
for (const t of Object.keys(TRADE_ANCHORS)) {
  for (const g of anchorGaps(t)) {
    ok(typeof g.why === 'string' && g.why.length > 10, `${t}.${g.key} has no reason`, 'anchors');
  }
}
// The three the spec would have got wrong. These are the reason for the rule.
ok(!('gutter-clean' in tradeAnchors('gutters')),
  'gutter cleaning stays unanchored — sold per linear foot here, $200 FLAT in the spec', 'anchors');
ok(!('roof-wash' in tradeAnchors('pressure-washing')),
  'roof soft-wash stays unanchored — sold per SQUARE here, per sq ft in the spec (100x)', 'anchors');
ok(!('liner' in tradeAnchors('pools')),
  'pool liner stays unanchored — this row is a replacement, the spec anchored a repair', 'anchors');

// Anchored writes carry rates; unanchored ones stay blank rather than $0.
const roof = pricingWithAnchors('roofing');
ok(roof.catalog.asphalt.rate === 450, 'the opt-in form writes the anchor', 'anchors');
ok(!('rate' in (roof.catalog['tear-off'] || {})), 'an unanchored service stays unpriced, never $0', 'anchors');
for (const t of TRADE_KEYS) {
  for (const [sk, e] of Object.entries(pricingWithAnchors(t).catalog)) {
    if ('rate' in e) ok(e.rate > 0 && e.rate <= 100_000, `${t}.${sk} anchor is outside the settings range`, 'anchors');
  }
}

// ── 7. Units ───────────────────────────────────────────────────────────────
// The four the packs cannot land without, in ONE spelling.
for (const u of ['per linear foot', 'per square', 'per yard', 'per unit']) {
  ok(CATALOG_UNITS.includes(u), `"${u}" is missing from CATALOG_UNITS`, 'units');
}
// Sam's seven are still first, in order — the phone keyboard is unchanged.
eq(CATALOG_UNITS.slice(0, 7),
  ['flat', 'each', 'per window', 'per screen', 'per hour', 'per visit', 'per sq ft'],
  'the original seven units are unchanged and still first', 'units');
for (const u of CATALOG_UNITS) {
  ok(u.length <= PRICE_BOOK_LIMITS.maxUnitLen, `unit "${u}" is longer than the editor can store`, 'units');
}
ok(new Set(CATALOG_UNITS).size === CATALOG_UNITS.length, 'CATALOG_UNITS has duplicates', 'units');
for (const c of CATALOG) {
  ok(CATALOG_UNITS.includes(c.unit), `${c.key}'s unit dropped out of the picker list`, 'units');
}
for (const k of TRADE_KEYS) {
  const offered = unitsForTrade(k);
  for (const s of tradeServices(k)) {
    ok(offered.includes(s.unit), `${k}: unit "${s.unit}" is not offered by unitsForTrade`, 'units');
  }
}

// ── report ─────────────────────────────────────────────────────────────────
console.log(`\ntrade packs: ${pass} passed, ${fail} failed  (${sections.size} sections)\n`);
process.exit(fail ? 1 : 0);
