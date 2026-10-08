// CrewDocket — each trade's services and starting price book.
//
// A trade's services are its starter kit's (starterKits.js): names, units,
// icons and the guidance on how each is priced — never a rate. This module
// turns them into the `settings.pricing` node a new business starts with
// (tradePricing), the list a price-book picker offers (tradeServices), and the
// opt-in starting figures (anchors).
//
// Split from trades.js so the words the whole app uses stay on the boot path
// and the kits' text does not: only Settings, the demo seed and the server
// pack generator load this.

import { CATALOG_UNITS, pricingFromServices } from './catalog.js';
import { starterKit } from './starterKits.js';
import { TRADES, tradeKey } from './trades.js';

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
//   2. `tradePricing(key)` — the ready-to-WRITE settings node, the thing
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
 * Starting dollar figures, by trade key then service key (the kit's keys).
 *
 * ABSENT KEY = WE DO NOT KNOW. See the block above and `anchorGaps()`. An
 * anchor exists only where the figure and the service's UNIT describe the same
 * measure at the same scale. Window cleaning, snow removal and holiday lighting
 * carry none: the spread between markets is wider than any one number would
 * honestly cover.
 */
export const TRADE_ANCHORS = Object.freeze({
  'pressure-washing': Object.freeze({
    'house-soft-wash': 0.35, 'driveway-wash': 0.25, 'roof-soft-wash': 0.45,
    'concrete-seal': 1.25, 'fence-wash': 4
  }),
  gutters: Object.freeze({
    'downspout-clear': 25, 'gutter-guard': 12, 'gutter-repair': 125, 'gutter-whiten': 4,
    'roof-debris': 175, 'gutter-inspection': 95
  }),
  landscaping: Object.freeze({
    'mow-standard': 65, 'mulch-install': 95, 'hedge-trim': 85, 'sod-install': 2.5
  }),
  painting: Object.freeze({
    'interior-walls': 3.5, ceilings: 2.75, 'exterior-siding': 4.25,
    'deck-fence-stain': 3, 'prep-repair': 95, 'colour-consult': 120
  }),
  pools: Object.freeze({
    'weekly-service': 85, 'pool-opening': 425, 'pool-closing': 375, 'filter-clean': 145
  }),
  general: Object.freeze({
    labour: 95, 'service-call': 125
  })
});

/** Why a service that COULD have carried a starting number does not. Keyed the
 *  same way as TRADE_ANCHORS. One short sentence per entry, written to be shown
 *  to an operator, not to a developer. Anything unanchored and not listed here
 *  gets anchorGaps()'s general sentence. */
export const ANCHOR_GAPS = Object.freeze({
  'pressure-washing': Object.freeze({
    'deck-wash': 'A deck and a patio are the same square foot and nowhere near the same price.',
    'stain-treatment': 'Nobody can see the stain from an office.',
    'minimum-visit': 'Your floor for showing up. It is your drive time, not ours.'
  }),
  gutters: Object.freeze({
    'gutter-clean-lf': 'Sold by the linear foot, which is the honest way — and the per-foot number is yours.',
    'gutter-clean-flat': 'A flat price only works once you know which homes it covers.',
    'gutter-rehang': 'Re-hanging and re-pitching a run is not the same work as resealing a seam.'
  }),
  landscaping: Object.freeze({
    'spring-cleanup': 'Sold here by the hour; a flat cleanup price is a different number.',
    'fall-cleanup': 'Sold here by the hour; a flat cleanup price is a different number.',
    aeration: 'Per visit here, and a visit is whatever lot size you sell it for.',
    fertilizer: 'Depends entirely on product and program.',
    'season-contract': 'A season is whatever you sell as a season.'
  }),
  painting: Object.freeze({
    'exterior-trim': 'By the foot, and it is all access.',
    materials: 'Yours at cost, or yours with a markup. Your call, not ours.'
  }),
  pools: Object.freeze({
    'equipment-repair': 'Parts dominate; there is no useful average.',
    'green-recovery': 'How green is green? Quote it on sight.'
  })
});

// ───────────────────────────────────────────────────────────────────────────
// THE READY-TO-WRITE PRICING NODE
//
// `tradePricing(key)` is a complete `settings.pricing` node in the exact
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
// A new business is born with its trade's node already written (see
// functions/lib/trade-packs.json); every service in it arrives unpriced.
// ───────────────────────────────────────────────────────────────────────────

/** The seed rows for a trade, as plain `{key,label,unit,icon}` — never with a
 *  rate. They are the trade's starter-kit services. */
function seedRows(profile) {
  const kit = starterKit(profile.key);
  return (kit ? kit.services : []).map(r => ({ key: r.key, label: r.label, unit: r.unit, icon: r.icon, checklist: r.checklist }));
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

/** The ready-to-write `settings.pricing` node for every trade, frozen. */
const PRICING_BY_TRADE = Object.freeze(Object.fromEntries(
  Object.entries(TRADES).map(([key, profile]) => [key, freezePricing(pricingFromServices(seedRows(profile)).pricing)])
));

/**
 * The service list for a trade: its starter kit's services, unpriced.
 *
 * @param {string} [key] a TRADE_KEYS member; defaults to the trade in force
 * @returns {ReadonlyArray<{key,label,rate:null,unit,icon,addOn:boolean}>}
 */
export function tradeServices(key) {
  const k = key && Object.prototype.hasOwnProperty.call(TRADES, key) ? key : tradeKey();
  return SERVICES_BY_TRADE[k] || Object.freeze([]);
}

const SERVICES_BY_TRADE = Object.freeze(Object.fromEntries(
  Object.keys(TRADES).map((k) => {
    const kit = starterKit(k);
    return [k, Object.freeze((kit ? kit.services : []).map(s => Object.freeze({
      key: s.key,
      label: s.label,
      rate: null,
      unit: s.unit,
      icon: s.icon,
      addOn: s.addOn === true,
      ...(Array.isArray(s.checklist) ? { checklist: Object.freeze(s.checklist.slice()) } : {})
    })))];
  })
));

/**
 * True when a trade's services carry no prices — which is every trade: the
 * product ships no rates. Kept so a caller that branches on it keeps working.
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
 * The node signup writes for a new business (functions/lib/trade-packs.json is
 * generated from this). Frozen — copy it before writing.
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
  return PRICING_BY_TRADE[k];
}

/**
 * The starting dollar figures for a trade — `{ serviceKey: dollars }`.
 *
 * ALWAYS RENDER `ANCHOR_DISCLAIMER` BESIDE THESE. They are a plausible Ontario
 * starting point and nothing more; a number here that reaches a customer's
 * quote unedited is a real loss for a real crew.
 *
 * Empty for a trade we have no honest starting numbers for.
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
    checklist: s.checklist,
    // ONLY an anchor is ever written; everything else arrives unpriced.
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
