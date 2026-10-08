// trades.test.mjs — the trade registry, the starter kits behind it, and the
// rules the price book rests on:
//
//   · the product ships NO prices — there is no compiled price list, and no
//     trade's services carry a rate;
//   · each trade has exactly one service list: its starter kit's;
//   · the trades offered at signup are the outdoor-crew lineup.
//
// Run: node app/scripts/trades.test.mjs

import {
  CATALOG, CATALOG_UNITS, CATALOG_ICONS, PRICE_BOOK_LIMITS,
  DEFAULT_JOB_MINUTES, SERVICE_MINUTES_MAX,
  priceBook, livePriceBook, isServiceKey, priceBookIsPristine
} from '../src/lib/catalog.js';
import {
  TRADES, TRADE_KEYS, TRADE_OPTIONS, DEFAULT_TRADE_KEY,
  defaultJobMinutes, defaultJobHours,
  workerNoun, crewNoun, jobNoun, serviceTitleLabel,
  installTradeResolvers, resetTradeResolvers
} from '../src/lib/trades.js';
import {
  TRADE_ANCHORS, ANCHOR_GAPS, ANCHOR_DISCLAIMER, tradePricing, tradeAnchors,
  anchorGaps, pricingWithAnchors, tradeServices, unitsForTrade
} from '../src/lib/tradePacks.js';
import { MAX_PLAUSIBLE_JOB_MINUTES } from '../src/lib/jobcost.js';
import { allKitIssues, starterKit, kitOptions } from '../src/lib/starterKits.js';

let pass = 0, fail = 0;
const sections = new Set();
function ok(cond, msg, section) {
  sections.add(section);
  if (cond) { pass++; return; }
  fail++;
  console.log(`  ✗ [${section}] ${msg}`);
}
const eq = (a, b, msg, s) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} — got ${JSON.stringify(a)}`, s);

/** Run `fn` with the settings reader answering from `settings`. */
function withSettings(settings, fn) {
  installTradeResolvers({
    rawOverride: (path) => path.split('.').reduce((n, k) => (n && typeof n === 'object' ? n[k] : undefined), settings)
  });
  try { return fn(); } finally { resetTradeResolvers(); }
}

// ── 1. The lineup ──────────────────────────────────────────────────────────
eq([...TRADE_KEYS], [
  'window-cleaning', 'pressure-washing', 'gutters', 'landscaping', 'snow-removal',
  'holiday-lighting', 'painting', 'pools', 'property-maintenance', 'general'
], 'signup offers the outdoor-crew lineup, neutral last', 'lineup');
eq(TRADE_OPTIONS.map(o => o.key), [...TRADE_KEYS], 'the picker rows follow TRADE_KEYS', 'lineup');
for (const gone of ['hvac', 'roofing']) {
  ok(!(gone in TRADES), `"${gone}" is not a trade CrewDocket offers`, 'lineup');
  ok(!starterKit(gone), `…and has no starter kit`, 'lineup');
}
ok(TRADE_KEYS.includes(DEFAULT_TRADE_KEY), 'the fallback trade is one of the lineup', 'lineup');
eq(kitOptions().map(k => k.id), [...TRADE_KEYS], 'one starter kit per trade, same order', 'lineup');

// ── 2. The ceiling that jobcost.js owns ────────────────────────────────────
// catalog.js duplicates MAX_PLAUSIBLE_JOB_MINUTES because it is a leaf and
// cannot import the money layer. This keeps the copy honest.
ok(SERVICE_MINUTES_MAX === MAX_PLAUSIBLE_JOB_MINUTES,
  `SERVICE_MINUTES_MAX (${SERVICE_MINUTES_MAX}) must equal jobcost MAX_PLAUSIBLE_JOB_MINUTES (${MAX_PLAUSIBLE_JOB_MINUTES})`, 'ceiling');
for (const k of TRADE_KEYS) {
  const m = TRADES[k].jobMinutes;
  ok(Number.isFinite(m) && m >= 15 && m <= SERVICE_MINUTES_MAX,
    `${k}.jobMinutes ${m} is outside 15..${SERVICE_MINUTES_MAX} — every job would read as untimed`, 'ceiling');
}

// ── 3. Duration ────────────────────────────────────────────────────────────
ok(DEFAULT_JOB_MINUTES === 120, 'the no-opinion length is 120 minutes', 'duration');
ok(defaultJobMinutes() === 120, 'with no settings, a window-cleaning booking is 120 minutes', 'duration');
ok(defaultJobHours() === 2, '…which is 2 hours on the job', 'duration');
ok(defaultJobMinutes('not-a-real-key') === 120, 'an unknown service falls through to the trade', 'duration');
ok(defaultJobMinutes(null) === 120, 'null falls through', 'duration');
withSettings({ trade: { key: 'snow-removal' } }, () => {
  ok(defaultJobMinutes() === 30, 'a snow visit books 30 minutes', 'duration');
  ok(defaultJobHours() === 0.5, '…half an hour on the job', 'duration');
});
withSettings({ trade: { key: 'snow-removal', jobMinutes: 45 } }, () => {
  ok(defaultJobMinutes() === 45, "the owner's own booking length wins", 'duration');
});
withSettings({ trade: { key: 'painting', jobMinutes: 5000 } }, () => {
  ok(defaultJobMinutes() === 480, 'an absurd stored length is ignored', 'duration');
});

// ── 4. No compiled prices ──────────────────────────────────────────────────
ok(CATALOG.length === 0, 'there is no compiled price list', 'no-prices');
ok(Object.isFrozen(CATALOG), '…and nothing can add to it at runtime', 'no-prices');
eq(priceBook(null), [], 'a business with no price book offers nothing — never someone else\'s prices', 'no-prices');
eq(livePriceBook(), [], 'the live book with no settings is empty', 'no-prices');
ok(priceBookIsPristine(null) === true, 'no settings means a pristine book', 'no-prices');
for (const k of TRADE_KEYS) {
  const book = priceBook(tradePricing(k));
  ok(book.length === tradeServices(k).length, `${k}: the pack puts every kit service in the book`, 'no-prices');
  ok(book.every(r => r.rate === 0 && r.custom && !r.hidden), `${k}: every service arrives unpriced and the business's own`, 'no-prices');
  ok(tradeServices(k).every(s => s.rate === null), `${k}: no seed row carries a rate`, 'no-prices');
}

// ── 5. Vocabulary ──────────────────────────────────────────────────────────
ok(workerNoun() === 'cleaner' && workerNoun({ cap: true }) === 'Cleaner', 'the fallback trade says "cleaner"', 'vocabulary');
ok(jobNoun() === 'clean' && jobNoun({ plural: true }) === 'cleans', 'and "clean"', 'vocabulary');
ok(serviceTitleLabel() === 'Window Cleaning', 'and "Window Cleaning"', 'vocabulary');
ok(crewNoun() === 'crew' && crewNoun() !== workerNoun(), 'crewNoun is the team noun, not the worker noun', 'vocabulary');
withSettings({ trade: { key: 'snow-removal' } }, () => {
  ok(workerNoun() === 'operator', 'a snow company has operators', 'vocabulary');
  ok(jobNoun({ plural: true }) === 'visits', '…and visits', 'vocabulary');
  ok(serviceTitleLabel() === 'Snow Removal', '…of snow removal', 'vocabulary');
});
withSettings({ trade: { key: 'holiday-lighting' } }, () => {
  ok(workerNoun() === 'installer' && jobNoun() === 'install', 'a lighting company has installers doing installs', 'vocabulary');
});
withSettings({ trade: { key: 'snow-removal', vocabulary: { worker: 'plow driver' } } }, () => {
  ok(workerNoun() === 'plow driver', "the owner's own word wins over the trade's", 'vocabulary');
});
withSettings({ trade: { key: 'hvac' } }, () => {
  ok(workerNoun() === 'cleaner', 'a trade we no longer offer falls back, never breaks', 'vocabulary');
});

// ── 6. Packs: one list per trade, shape, and no money ──────────────────────
ok(allKitIssues().length === 0, `starterKits self-check: ${allKitIssues().join(' | ')}`, 'packs');
for (const k of TRADE_KEYS) {
  const kit = starterKit(k);
  ok(!!kit, `${k} has a starter kit`, 'packs');
  eq(tradeServices(k).map(s => s.key), kit.services.map(s => s.key),
    `${k}: the trade's services ARE its kit's services`, 'packs');
  const p = tradePricing(k);
  ok(p && typeof p.catalog === 'object', `${k} has a pricing node`, 'packs');
  ok(Object.isFrozen(p), `${k} pricing node is frozen`, 'packs');
  for (const [sk, entry] of Object.entries(p.catalog)) {
    ok(!('rate' in entry), `${k}.${sk} carries a rate in the pack — packs ship no prices`, 'packs');
    for (const field of Object.keys(entry)) {
      // `checklist` is read by checklist.js (the job's steps), not priceBook().
      ok(['label', 'unit', 'icon', 'custom', 'hidden', 'checklist'].includes(field),
        `${k}.${sk} writes "${field}", which neither priceBook() nor checklist.js reads`, 'packs');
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

// ── 7. Anchors are marked, gapped, and never written by default ────────────
ok(typeof ANCHOR_DISCLAIMER === 'string' && ANCHOR_DISCLAIMER.length > 20,
  'the disclaimer exists and is quotable', 'anchors');
for (const t of ['window-cleaning', 'snow-removal', 'holiday-lighting']) {
  ok(!(t in TRADE_ANCHORS), `${t} has no starting numbers — the markets are too far apart`, 'anchors');
}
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
  ok(TRADE_KEYS.includes(t), `gap notes for unknown trade "${t}"`, 'anchors');
  const keys = new Set(tradeServices(t).map(s => s.key));
  for (const k of Object.keys(m)) {
    ok(keys.has(k), `orphan gap note ${t}.${k}`, 'anchors');
    ok(!(TRADE_ANCHORS[t] && k in TRADE_ANCHORS[t]), `${t}.${k} is both anchored and declared a gap`, 'anchors');
  }
}
for (const t of TRADE_KEYS) {
  for (const g of anchorGaps(t)) {
    ok(typeof g.why === 'string' && g.why.length > 10, `${t}.${g.key} has no reason`, 'anchors');
  }
}
// Sold by the linear foot: a flat number here would be a different job.
ok(!('gutter-clean-lf' in tradeAnchors('gutters')), 'per-foot gutter cleaning stays unanchored', 'anchors');
ok(!('spring-cleanup' in tradeAnchors('landscaping')), 'hourly spring cleanup is not anchored with a flat figure', 'anchors');

const pw = pricingWithAnchors('pressure-washing');
ok(pw.catalog['house-soft-wash'].rate === 0.35, 'the opt-in form writes the anchor', 'anchors');
ok(!('rate' in (pw.catalog['deck-wash'] || {})), 'an unanchored service stays unpriced, never $0', 'anchors');
for (const t of TRADE_KEYS) {
  for (const [sk, e] of Object.entries(pricingWithAnchors(t).catalog)) {
    if ('rate' in e) ok(e.rate > 0 && e.rate <= 100_000, `${t}.${sk} anchor is outside the settings range`, 'anchors');
  }
}

// ── 8. Units ───────────────────────────────────────────────────────────────
for (const u of ['per linear foot', 'per square', 'per yard', 'per unit']) {
  ok(CATALOG_UNITS.includes(u), `"${u}" is missing from CATALOG_UNITS`, 'units');
}
eq(CATALOG_UNITS.slice(0, 7),
  ['flat', 'each', 'per window', 'per screen', 'per hour', 'per visit', 'per sq ft'],
  'the common seven units lead the picker', 'units');
for (const u of CATALOG_UNITS) {
  ok(u.length <= PRICE_BOOK_LIMITS.maxUnitLen, `unit "${u}" is longer than the editor can store`, 'units');
}
ok(new Set(CATALOG_UNITS).size === CATALOG_UNITS.length, 'CATALOG_UNITS has duplicates', 'units');
for (const k of TRADE_KEYS) {
  const offered = unitsForTrade(k);
  for (const s of tradeServices(k)) {
    ok(offered.includes(s.unit), `${k}: unit "${s.unit}" is not offered by unitsForTrade`, 'units');
    ok(s.unit !== 'per linear ft', `${k}.${s.key}: one spelling — "per linear foot"`, 'units');
  }
}

// ── report ─────────────────────────────────────────────────────────────────
console.log(`\ntrade packs: ${pass} passed, ${fail} failed  (${sections.size} sections)\n`);
process.exit(fail ? 1 : 0);
