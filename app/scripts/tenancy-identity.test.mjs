// tenancy-identity.test.mjs — THE GATE ON TURNING THE WHITE-LABEL LAYER ON.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHAT THIS SUITE IS FOR
// ═══════════════════════════════════════════════════════════════════════════
// On 2026-08-03 `main.js` started installing two more resolver sets —
// `installTradeResolvers()` (trades.js) and `installWorkspaceResolvers()`
// (workspace.svelte.js) — alongside the pay, price-book and business installs
// it already had. Before that, nine trades, ~118 catalogued strings, the price
// anchors, `defaultJobHours()` and `weatherCritical()` were all inert: every
// resolver returned a compiled window-cleaning literal because nothing was
// feeding it. Now they are live and read-through.
//
// A live business runs on this code every day. So the question this file
// exists to answer is not "does tenancy work" — it is:
//
//     DID TURNING IT ON MOVE ONE BYTE FOR THE BUSINESS THAT IS ALREADY HERE?
//
// The answer must be no, and "no" has to be PROVEN, not asserted. Three
// independent ways, because self-consistency alone would pass even if both
// sides moved together:
//
//   1. BEFORE/AFTER. Snapshot every resolver with nothing installed, install
//      exactly what main.js installs against an EMPTY settings map, snapshot
//      again, deep-equal. (§3)
//   2. HARD LITERALS. The compiled answers written out longhand — the twelve
//      price-book rows with their real dollar rates, the whole vocabulary
//      object, the identity tokens that reach a customer's phone. If someone
//      "improves" a compiled default, before/after still matches and THIS
//      fails. (§2, §4)
//   3. HOSTILE INPUT. Junk, wrong types, prototype-pollution shapes and
//      plausible-but-invalid trade keys at every settings path the two new
//      modules read. A corrupt settings document must degrade to today's app,
//      never to a hole and never to another trade's words. (§6)
//
// And then the other half, because a wiring change that changes nothing at all
// might simply be broken: §7 proves the switch is actually ON by setting a
// trade and watching the words move — and proves that moving them does NOT
// move a single price or a single identity field.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHY THE SETTINGS LAYER IS STOOD IN FOR RATHER THAN IMPORTED
// ═══════════════════════════════════════════════════════════════════════════
// `settings.svelte.js` uses Svelte runes and statically imports
// `store.svelte.js`; neither parses under plain node, which is what all the
// other suites in this folder run on. So this file supplies its own
// `rawOverride(path)` over a plain settings object, using the same dotted-path
// walk `settings.svelte.js` uses (own-properties only, forbidden keys refused).
//
// That is the honest boundary of this suite, stated rather than hidden: it
// tests the LEAF MODULES' behaviour under an empty, populated or hostile
// settings map — which is exactly the contract main.js depends on — and it
// asserts main.js's wiring by reading its source (§8). It does not boot Vite.
//
// Run: node v2/scripts/tenancy-identity.test.mjs
// Pure node, no bundler, no DOM — same shape as the other suites.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import * as trades from '../src/lib/trades.js';
import * as catalog from '../src/lib/catalog.js';
import * as workspace from '../src/lib/workspace.svelte.js';
import * as business from '../src/lib/business.js';
import { REVIEW_URL } from '../src/lib/format.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', 'src');

let pass = 0, fail = 0;
const sections = new Set();
function ok(cond, msg, section) {
  sections.add(section);
  if (cond) { pass++; return; }
  fail++;
  console.log(`  ✗ [${section}] ${msg}`);
}
const j = (v) => JSON.stringify(v);
const eq = (a, b, msg, s) => ok(j(a) === j(b), `${msg}\n      got:      ${j(a)}\n      expected: ${j(b)}`, s);

// ───────────────────────────────────────────────────────────────────────────
// THE SETTINGS STAND-IN
// ───────────────────────────────────────────────────────────────────────────

const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

/** settings.svelte.js's `getPath` semantics: own properties only, no walking
 *  into a prototype, undefined at the first miss. */
function getPath(obj, path) {
  let cur = obj;
  for (const key of String(path || '').split('.').filter(Boolean)) {
    if (cur == null || typeof cur !== 'object') return undefined;
    if (FORBIDDEN.has(key)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, key)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** The `rawOverride` main.js hands to business.js, trades.js and workspace. */
const readerFor = (doc) => (path) => getPath(doc, path);

/**
 * The `catalogRate` stand-in — settings.svelte.js's VALIDATED rate resolver.
 * Range-checked and rounded to cents there; same rules here, because handing
 * catalog.js a raw Firestore read is the one thing its header forbids.
 */
const rateReaderFor = (doc) => (key) => {
  const raw = getPath(doc, `pricing.catalog.${key}.rate`);
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 100_000) return undefined;
  return Math.round(raw * 100) / 100;
};

/**
 * The `reviewUrl` stand-in — settings.svelte.js:1441 exactly.
 *
 * IT MUST CARRY ITS OWN FALLBACK. `business.reviewUrl()` is
 * `_reviewUrl ? _reviewUrl() : REVIEW_URL` — once a resolver is installed it is
 * trusted completely, with no second fallback behind it. So a reader that
 * returns `undefined` when the setting is unset does not degrade to the
 * compiled link, it BLANKS it, and `identity()` then omits the `{review}`
 * token from every review-ask message. This suite found that by returning
 * undefined here on its first run; main.js passes `settings.reviewUrl`, which
 * has the fallback built in. Anything installed there must behave the same.
 */
const reviewReaderFor = (doc) => () => {
  const ov = getPath(doc, 'business.reviewUrl');
  return ov == null ? REVIEW_URL : ov;
};

/**
 * Install exactly what `installOwnerSettings()` installs, in the same order,
 * with the same reader shapes. If main.js and this function ever disagree, §8
 * catches it.
 */
function installAll(doc) {
  const rawOverride = readerFor(doc);
  catalog.installPriceBookResolvers({
    rate: rateReaderFor(doc),
    pricing: () => rawOverride('pricing')
  });
  business.installBusinessResolvers({
    rawOverride,
    reviewUrl: reviewReaderFor(doc)
  });
  trades.installTradeResolvers({ rawOverride });
  workspace.installWorkspaceResolvers({
    record: () => null,
    rawOverride,
    businessName: business.businessName
  });
}

/** Back to pure compiled behaviour — the public chunk's state, and the state
 *  the app was in before this wave. */
function resetAll() {
  catalog.resetPriceBookResolvers();
  business.resetBusinessResolvers();
  trades.resetTradeResolvers();
  workspace.resetWorkspaceResolvers();
}

/**
 * EVERYTHING THE TWO NEW MODULES CAN ANSWER, plus the price book and the
 * identity fields they sit beside. One object, so a single deep-equal covers
 * the whole surface and a resolver added later without being added here shows
 * up as an uncovered gap rather than as a silent pass.
 */
function snapshot() {
  return {
    // ── trades.js
    vocabulary: trades.vocabulary(),
    tradeKey: trades.tradeKey(),
    tradeName: trades.tradeName(),
    tradeIsSet: trades.tradeIsSet(),
    workerNoun: trades.workerNoun(),
    workerNounCap: trades.workerNoun({ cap: true }),
    workerNounPlural: trades.workerNounPlural(),
    workerNounPluralCap: trades.workerNoun({ plural: true, cap: true }),
    workerCount1: trades.workerCount(1),
    workerCount3: trades.workerCount(3),
    crewNoun: trades.crewNoun(),
    crewNounPlural: trades.crewNoun({ plural: true }),
    teamNoun: trades.teamNoun(),
    jobNoun: trades.jobNoun(),
    jobNounPlural: trades.jobNounPlural(),
    jobNounCap: trades.jobNoun({ cap: true }),
    jobNounWithArticle: trades.jobNounWithArticle(),
    jobCount1: trades.jobCount(1),
    jobCount3: trades.jobCount(3),
    jobVerb: trades.jobVerb(),
    serviceNoun: trades.serviceNoun(),
    serviceNounCap: trades.serviceNoun({ cap: true }),
    serviceTitleLabel: trades.serviceTitleLabel(),
    serviceLineLabel: trades.serviceLineLabel(),
    defaultService: trades.defaultService(),
    conditionsLabel: trades.conditionsLabel(),
    weatherCritical: trades.weatherCritical(),
    defaultJobMinutes: trades.defaultJobMinutes(),
    defaultJobHours: trades.defaultJobHours(),
    perServiceHours: Object.fromEntries(
      catalog.CATALOG.map((c) => [c.key, trades.defaultJobHours(c.key)])
    ),
    tradeFields: trades.tradeFields(),
    tradeServices: trades.tradeServices(),
    tradePricing: trades.tradePricing(),
    tradeAnchors: trades.tradeAnchors(),
    unitsForTrade: trades.unitsForTrade(),

    // ── catalog.js — the money
    priceBook: catalog.livePriceBook(),

    // ── workspace.svelte.js
    workspace: workspace.workspace(),
    workspaceVocab: workspace.vocab(),
    workspaceWords: Object.fromEntries(workspace.VOCAB_KEYS.map((k) => [k, workspace.word(k)])),
    workspaceId: workspace.workspaceId(),
    workspaceName: workspace.workspaceName(),
    workspaceTrade: workspace.trade(),
    workspaceTradeLabel: workspace.tradeLabel(),
    workspaceCreatedAt: workspace.createdAt(),
    workspaceAgeDays: workspace.workspaceAgeDays(),
    workspacePlan: workspace.plan(),

    // ── business.js — the identity that sits beside all of it
    identityTokens: business.identity(),
    paymentLine: business.paymentLine(),
    documentFooter: business.documentFooter(),
    letterhead: business.letterhead()
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// §1 THE PRE-WIRING TRUTH
//
// Captured FIRST, with nothing installed — the exact state every one of these
// modules was in before main.js grew two lines. Everything below compares to
// this.
// ═══════════════════════════════════════════════════════════════════════════

resetAll();
const BEFORE = snapshot();

ok(trades.tradeResolverStatus().installed === false,
  'trades resolvers must start uninstalled', 'pre-wiring');
ok(workspace.workspaceResolverStatus().installed === false,
  'workspace resolvers must start uninstalled', 'pre-wiring');
ok(catalog.priceBookResolverStatus().installed === false,
  'price-book resolvers must start uninstalled', 'pre-wiring');

// ═══════════════════════════════════════════════════════════════════════════
// §2 THE HARD LITERALS
//
// The compiled window-cleaning answers, written out longhand. This is the half
// of the gate a before/after comparison cannot give you: if someone edits a
// compiled default, before and after still agree with each other and THIS
// section is what goes red.
//
// Every string below is a string a real customer or a real crew member reads.
// ═══════════════════════════════════════════════════════════════════════════

const WINDOW_CLEANING_VOCABULARY = {
  tradeKey: 'window-cleaning',
  tradeName: 'Window cleaning',
  worker: 'cleaner',
  workers: 'cleaners',
  Worker: 'Cleaner',
  Workers: 'Cleaners',
  crew: 'crew',
  crews: 'crews',
  Crew: 'Crew',
  job: 'clean',
  jobs: 'cleans',
  Job: 'Clean',
  Jobs: 'Cleans',
  aJob: 'a clean',
  jobVerb: 'clean',
  service: 'window cleaning',
  serviceTitle: 'Window Cleaning',
  serviceLine: 'Window cleaning service',
  conditions: 'Cleaning conditions',
  weatherCritical: true,
  jobMinutes: 120
};

eq(BEFORE.vocabulary, WINDOW_CLEANING_VOCABULARY,
  'the compiled vocabulary is the live business\'s words', 'literals');

// The twelve services at the twelve real prices. THIS IS SAM'S PRICE LIST.
// key, label, rate, unit, icon, defaultDurMin
const COMPILED_PRICE_BOOK = [
  ['wc-int',     'Window Cleaning · Interior',   5, 'per window', 'eye',      120],
  ['wc-ext',     'Window Cleaning · Exterior',   6, 'per window', 'eye',      120],
  ['wc-both',    'Window Cleaning · Both sides', 10, 'per window', 'eye',     180],
  ['gutters',    'Gutter Cleaning',            200, 'flat',       'home',     120],
  ['eaves',      'Eavestrough Cleaning',       150, 'flat',       'home',     120],
  ['pressure',   'Pressure Washing',           200, 'per hour',   'sparkle',  180],
  ['softwash',   'Soft Wash',                  250, 'flat',       'sparkle',  180],
  ['screens',    'Screen Cleaning',              2, 'per screen', 'menu',      60],
  ['tracks',     'Track Cleaning',               3, 'per window', 'menu',      60],
  ['skylights',  'Skylight Cleaning',           40, 'each',       'star',      60],
  ['postcon',    'Post-construction Clean',    150, 'per hour',   'building', 240],
  ['commercial', 'Commercial Window Clean',    120, 'per hour',   'building', 240]
];

/** The row fields that are money or are read by a customer. Compared as a
 *  projection rather than whole rows so a row gaining a provenance field is
 *  not a false alarm — a rate, a label or a unit moving still is. */
const bookRows = (book) => book.map((r) => [r.key, r.label, r.rate, r.unit, r.icon, r.defaultDurMin]);

eq(bookRows(BEFORE.priceBook), COMPILED_PRICE_BOOK,
  'the compiled price book — twelve services, twelve real prices', 'literals');

// The six tokens that get substituted into outbound customer messages. The
// e-transfer address is the one that moves money.
const IDENTITY_TOKENS = {
  business: 'Collingwood Window Cleaning',
  owner: 'Sam',
  etransfer: 'collingwoodwindows@gmail.com',
  phone: '(647) 561-9500',
  website: 'collingwoodwindowcleaning.ca',
  review: 'https://share.google/RxyGx3tFpdZOBQ'
};
eq(BEFORE.identityTokens, IDENTITY_TOKENS,
  'the identity tokens that reach a customer\'s phone', 'literals');

// A subset by NAME rather than a whole-object deep-equal: another wave may add
// an identity field, and that must not fail this gate — but any of THESE
// moving must.
const IDENTITY_FIELDS = {
  name: 'Collingwood Window Cleaning',
  legalName: 'Collingwood Window Cleaning Inc.',
  ownerName: 'Sam Cullen',
  ownerFirstName: 'Sam',
  phone: '(647) 561-9500',
  phoneE164: '+16475619500',
  email: 'collingwoodwindows@gmail.com',
  etransferEmail: 'collingwoodwindows@gmail.com',
  website: 'collingwoodwindowcleaning.ca',
  businessNumber: '705581569 RC0001',
  taxLabel: 'HST',
  currency: 'CAD',
  locale: 'en-CA',
  timeZone: 'America/Toronto',
  city: 'Collingwood',
  region: 'Ontario',
  regionCode: 'ON',
  country: 'CA'
};
{
  const profile = business.businessProfile();
  for (const [k, v] of Object.entries(IDENTITY_FIELDS)) {
    eq(profile[k], v, `identity field ${k}`, 'literals');
  }
}

ok(BEFORE.defaultJobHours === 2,
  'defaultJobHours() is exactly the `dur: 2` literal six booking sites hardcode', 'literals');
ok(BEFORE.defaultJobMinutes === 120, 'defaultJobMinutes() is 120', 'literals');
ok(BEFORE.weatherCritical === true, 'weather still matters for this trade', 'literals');
ok(BEFORE.conditionsLabel === 'Cleaning conditions', 'the weather strip heading', 'literals');
ok(BEFORE.serviceTitleLabel === 'Window Cleaning',
  'the string stamped onto every new job, series and invoice line', 'literals');
ok(BEFORE.serviceLineLabel === 'Window cleaning service',
  'the customer-document line-item fallback', 'literals');
ok(BEFORE.tradeIsSet === false, 'no trade is set — this workspace never chose one', 'literals');
eq(BEFORE.workspace.plan, {
  tier: 'founder', status: 'active', seats: null, trialEndsAt: null,
  isTrial: false, trialDaysLeft: null, needsAttention: false
}, 'the un-provisioned workspace is founder/active — never a lapsed customer', 'literals');
eq(BEFORE.workspaceVocab, {
  job: 'job', jobs: 'jobs', quote: 'quote', quotes: 'quotes',
  asset: 'windows', crew: 'crew', verbPast: 'cleaned'
}, 'the workspace chrome vocabulary is today\'s neutral copy', 'literals');
ok(BEFORE.workspaceId === 'cwc' && BEFORE.workspaceName === 'Collingwood Window Cleaning',
  'the workspace identity', 'literals');
ok(BEFORE.workspaceTrade === 'window-cleaning' && BEFORE.workspaceTradeLabel === 'Window cleaning',
  'the workspace trade', 'literals');
ok(BEFORE.workspaceCreatedAt === null && BEFORE.workspaceAgeDays === null,
  'createdAt is honestly unknown, not invented', 'literals');

// ═══════════════════════════════════════════════════════════════════════════
// §3 THE GATE — INSTALL EVERYTHING, CHANGE NOTHING
//
// This is the whole point of the wave. Sam's workspace has no `settings.trade`
// node and no `settings.workspace` node — neither path is in SETTINGS_SPECS, so
// `saveSetting()` refuses to write one and none exists in `cwc/data`. An empty
// settings map is therefore not a synthetic case: it is his workspace.
// ═══════════════════════════════════════════════════════════════════════════

installAll({});
const AFTER_EMPTY = snapshot();

ok(trades.tradeResolverStatus().installed === true,
  'trade resolvers report installed after the wiring runs', 'gate');
ok(workspace.workspaceResolverStatus().installed === true,
  'workspace resolvers report installed — including the `record` reader main.js passes', 'gate');
eq(workspace.workspaceResolverStatus().missing, [],
  'no workspace reader is missing (an omitted `record` would report here)', 'gate');

for (const key of Object.keys(BEFORE)) {
  eq(AFTER_EMPTY[key], BEFORE[key],
    `WIRING MOVED "${key}" FOR THE LIVE BUSINESS — this is the thing that must never happen`, 'gate');
}
// Belt and braces: one deep-equal of the entire surface, so a key added to
// snapshot() later is covered even if the loop above is edited.
eq(AFTER_EMPTY, BEFORE, 'the ENTIRE resolver surface is byte-identical across the install', 'gate');

// And still equal to the hard literals, not merely to itself.
eq(AFTER_EMPTY.vocabulary, WINDOW_CLEANING_VOCABULARY, 'vocabulary vs literals, post-install', 'gate');
eq(bookRows(AFTER_EMPTY.priceBook), COMPILED_PRICE_BOOK, 'price book vs literals, post-install', 'gate');
eq(AFTER_EMPTY.identityTokens, IDENTITY_TOKENS, 'identity tokens vs literals, post-install', 'gate');

// ═══════════════════════════════════════════════════════════════════════════
// §4 A POPULATED SETTINGS MAP THAT SIMPLY HAS NO TRADE
//
// The realistic shape of a workspace that HAS used settings — crew rates, a
// review URL, cadence tuning — and has never seen a trade picker. The two new
// modules must not read anything out of the nodes that already exist.
// ═══════════════════════════════════════════════════════════════════════════

installAll({
  pay: { defaultCleanerPct: 0.4, cleanerPct: { duk: 0.45 } },
  business: { reviewUrl: 'https://share.google/RxyGx3tFpdZOBQ' },
  leads: { staleLeadDays: 21 },
  invoices: { overdueMinDays: 7 }
});
eq(snapshot(), BEFORE,
  'a populated settings map with no trade node resolves exactly as an empty one', 'populated');

// ═══════════════════════════════════════════════════════════════════════════
// §5 THE PUBLIC CHUNK
//
// A customer opening a `?share=` link boots PublicApp, which never calls
// installOwnerSettings(). Resetting must return every module to the compiled
// answers — if a reset leaked state, an invoice page could render a word the
// admin app picked.
// ═══════════════════════════════════════════════════════════════════════════

resetAll();
eq(snapshot(), BEFORE, 'reset returns every module to compiled behaviour', 'public-chunk');
ok(trades.tradeResolverStatus().installed === false, 'trade status honest after reset', 'public-chunk');
ok(workspace.workspaceResolverStatus().installed === false, 'workspace status honest after reset', 'public-chunk');

// ═══════════════════════════════════════════════════════════════════════════
// §6 HOSTILE AND CORRUPT SETTINGS
//
// A settings document is a Firestore document. It can be edited by hand in the
// console, half-written by a failed merge, or carry a value from a newer build.
// Every one of these must land on today's app. Not on a blank, not on another
// trade's words, and never on a throw — a resolver that blows up mid-render
// takes a screen down over a word.
// ═══════════════════════════════════════════════════════════════════════════

const HOSTILE = [
  ['wrong types', { trade: { key: 12345, jobMinutes: 'ninety', vocabulary: 'not-an-object' },
                    workspace: { trade: 99, vocab: [], plan: 'gold', id: '' } }],
  ['null nodes', { trade: null, workspace: null }],
  ['empty nodes', { trade: {}, workspace: { vocab: {}, plan: {} } }],
  ['array nodes', { trade: [], workspace: [] }],
  ['unknown trade key', { trade: { key: 'submarine-repair' }, workspace: { trade: 'submarine-repair' } }],
  ['blank strings', { trade: { key: '   ', vocabulary: { worker: '   ', job: '' } }, workspace: { trade: '' } }],
  ['markup in a word', { trade: { vocabulary: { worker: '<script>x</script>', job: '`ls`', serviceTitle: '${evil}' } } }],
  ['a word longer than any layout', { trade: { vocabulary: { worker: 'x'.repeat(400), job: 'y'.repeat(33) } } }],
  ['out-of-range duration', { trade: { jobMinutes: 0 } }],
  ['negative duration', { trade: { jobMinutes: -120 } }],
  ['absurd duration', { trade: { jobMinutes: 99999 } }],
  ['NaN duration', { trade: { jobMinutes: NaN } }],
  // A BOOLEAN IS NOT A WORD. `coerceText` String()s anything non-object, so
  // both coerceWord implementations used to turn a stored `true` into the word
  // "true" and render it capitalised in a column header. This case is why they
  // now demand a string.
  ['booleans everywhere', { trade: { key: true, jobMinutes: false, vocabulary: { worker: true, job: true, serviceTitle: true } },
                            workspace: { trade: true, vocab: { job: true, crew: true, asset: true } } }],
  ['numbers as words', { trade: { vocabulary: { worker: 42, job: 0, serviceTitle: 3.5 } },
                         workspace: { vocab: { job: 42, crew: 7 } } }],
  ['deep null', { trade: { vocabulary: { worker: null, workerPlural: null, job: null, jobPlural: null, serviceTitle: null } } }],
  ['plan junk', { workspace: { plan: { tier: 'diamond', status: 'exploded', seats: -4, trialEndsAt: '2026-02-30' } } }],
  ['bad created date', { workspace: { createdAt: 'yesterday' } }],
  ['bad workspace id', { workspace: { id: 'a' } }],
  ['id with a slash', { workspace: { id: 'cwc/data' } }]
];

for (const [label, doc] of HOSTILE) {
  let snap;
  try { installAll(doc); snap = snapshot(); }
  catch (err) { ok(false, `hostile settings "${label}" THREW: ${err && err.message}`, 'hostile'); continue; }
  eq(snap, BEFORE, `hostile settings "${label}" moved a value — corrupt state must degrade to today's app`, 'hostile');
}

// Prototype pollution: a stored `__proto__` node must be unreachable, and must
// not contaminate the next read.
installAll(JSON.parse('{"trade":{"__proto__":{"key":"roofing"},"vocabulary":{"__proto__":{"worker":"pwned"}}}}'));
eq(snapshot(), BEFORE, 'a __proto__ node in settings changes nothing', 'hostile');
ok(({}).key === undefined && ({}).worker === undefined,
  'no prototype was polluted while reading settings', 'hostile');

// A trade key that is right but scruffy IS honoured — case and whitespace
// tolerance is deliberate, and it is the one "hostile" input that should win.
installAll({ trade: { key: '  ROOFING  ' } });
ok(trades.tradeKey() === 'roofing', 'a scruffy but real trade key is accepted', 'hostile');
ok(trades.tradeIsSet() === true, 'tradeIsSet reports an explicitly chosen trade', 'hostile');
resetAll();

// ═══════════════════════════════════════════════════════════════════════════
// §7 THE SWITCH IS ACTUALLY ON
//
// Everything above proves the wiring is harmless. This proves it is not inert:
// with a trade set, the words move. And — just as important — the money and
// the identity do NOT. `settings.trade` is 'ops' sensitivity: it re-words
// screens and re-seeds a service LIST. It must never touch a rate, a payout or
// an issued document.
// ═══════════════════════════════════════════════════════════════════════════

installAll({ trade: { key: 'roofing' } });

ok(trades.workerNoun({ cap: true }) === 'Roofer', 'the worker noun follows the trade', 'switch-on');
ok(trades.jobNoun({ plural: true }) === 'jobs', 'the job noun follows the trade', 'switch-on');
ok(trades.serviceTitleLabel() === 'Roofing', 'the stamped service title follows the trade', 'switch-on');
ok(trades.serviceLineLabel() === 'Roofing service', 'the document line-item follows the trade', 'switch-on');
ok(trades.conditionsLabel() === 'Roofing conditions', 'the weather heading follows the trade', 'switch-on');
ok(trades.defaultJobHours() === 8, 'the default booking length follows the trade', 'switch-on');
ok(trades.tradeName() === 'Roofing', 'the trade name resolves', 'switch-on');
ok(trades.defaultService() === 'Roofing', 'defaultService tracks serviceTitleLabel', 'switch-on');

// Money and identity are untouched by a trade change.
eq(bookRows(catalog.livePriceBook()), COMPILED_PRICE_BOOK,
  'CHANGING TRADE RE-PRICED SOMETHING — trade is ops, never money', 'switch-on');
eq(business.identity(), IDENTITY_TOKENS,
  'changing trade must not touch the identity tokens', 'switch-on');

// The operator's own word beats the trade profile; the trade profile beats the
// compiled default. Three layers, in order.
installAll({ trade: { key: 'roofing', vocabulary: { worker: 'shingler', workerPlural: 'shinglers' } } });
ok(trades.workerNoun() === 'shingler', 'an operator override outranks the trade profile', 'switch-on');
ok(trades.workerNoun({ plural: true, cap: true }) === 'Shinglers', 'plural + casing on an override', 'switch-on');
ok(trades.jobNoun() === 'job', 'an unset word still falls through to the trade profile', 'switch-on');
ok(trades.conditionsLabel() === 'Roofing conditions', 'and the rest of the profile is intact', 'switch-on');

// The workspace side moves too, and its own vocabulary follows the same trade.
installAll({ workspace: { trade: 'painting' } });
ok(workspace.trade() === 'painting', 'the workspace trade resolves', 'switch-on');
ok(workspace.tradeLabel() === 'Painting', 'the workspace trade label resolves', 'switch-on');
ok(workspace.vocab().quote === 'estimate', 'a painter is sent an estimate, not a quote', 'switch-on');
ok(workspace.vocab().job === 'job', 'the app entity noun stays constant across trades', 'switch-on');
installAll({ workspace: { vocab: { asset: 'skylights' } } });
ok(workspace.vocab().asset === 'skylights', 'a per-workspace vocabulary override wins', 'switch-on');
ok(workspace.vocab().verbPast === 'cleaned', 'and the other six words are untouched', 'switch-on');
resetAll();

// ═══════════════════════════════════════════════════════════════════════════
// §8 MAIN.JS IS ACTUALLY WIRED
//
// §3–§7 test the modules. This tests the composition root, by reading it —
// main.js touches `document` at module scope and cannot be imported here.
// Without this section the whole suite could pass against a main.js that never
// installs anything.
// ═══════════════════════════════════════════════════════════════════════════

const mainSrc = readFileSync(join(SRC, 'main.js'), 'utf8');
const installBlock = mainSrc.slice(mainSrc.indexOf('async function installOwnerSettings'));

ok(/import\('\.\/lib\/trades\.js'\)/.test(installBlock),
  'main.js does not import trades.js in installOwnerSettings', 'main-wiring');
ok(/import\('\.\/lib\/workspace\.svelte\.js'\)/.test(installBlock),
  'main.js does not import workspace.svelte.js in installOwnerSettings', 'main-wiring');
ok(/trades\.installTradeResolvers\(\s*\{/.test(installBlock),
  'main.js never calls installTradeResolvers — the trade layer would be inert', 'main-wiring');
ok(/workspace\.installWorkspaceResolvers\(\s*\{/.test(installBlock),
  'main.js never calls installWorkspaceResolvers — the workspace layer would be inert', 'main-wiring');
ok(/rawOverride:\s*settings\.rawOverride/.test(installBlock.slice(installBlock.indexOf('installTradeResolvers'))),
  'installTradeResolvers must be fed settings.rawOverride — the FUNCTION, not a value', 'main-wiring');
ok(/businessName:\s*business\.businessName/.test(installBlock),
  'the workspace name must have ONE source: business.js', 'main-wiring');
ok(/record:\s*\(\)\s*=>\s*null/.test(installBlock),
  'main.js must pass an explicit `record` reader, or workspaceResolverStatus reports it missing', 'main-wiring');

// FUNCTIONS, NOT VALUES. `rawOverride: settings.rawOverride()` — with call
// parens — would install a snapshot taken at boot and every screen would go
// stale on the first save. Catch it in the source.
ok(!/rawOverride:\s*settings\.rawOverride\(\)/.test(installBlock),
  'a resolver is installed as a CALLED value, not a function — reactivity is dead', 'main-wiring');

// The installs must be in the install function, not the DEV-only reporting
// block, or a production build ships an inert tenancy layer.
{
  const devAt = installBlock.indexOf('import.meta.env?.DEV');
  const tradeAt = installBlock.indexOf('trades.installTradeResolvers');
  const wsAt = installBlock.indexOf('workspace.installWorkspaceResolvers');
  ok(tradeAt > -1 && tradeAt < devAt, 'the trade install must not sit inside the DEV block', 'main-wiring');
  ok(wsAt > -1 && wsAt < devAt, 'the workspace install must not sit inside the DEV block', 'main-wiring');
  ok(/tradeResolverStatus\(\)/.test(installBlock) && /workspaceResolverStatus\(\)/.test(installBlock),
    'the DEV block must report the two new resolver sets like the other three', 'main-wiring');
}

// BEFORE mount(), not after: a `$derived` computed under the compiled answers
// does not re-run when a later install lands.
ok(/await Promise\.all\(\[[\s\S]*?import\('\.\/App\.svelte'\)[\s\S]*?installOwnerSettings\(\)/.test(mainSrc),
  'installOwnerSettings must be awaited alongside the root chunk, before mount()', 'main-wiring');
// Exactly one CALL (the `.catch`-guarded one inside bootAdminRoot) and exactly
// one declaration. Two calls would install twice; a call without the catch
// would turn a failed settings chunk into a blank screen on a driveway.
ok((mainSrc.match(/installOwnerSettings\(\)\s*\.catch/g) || []).length === 1,
  'installOwnerSettings must be called exactly once, and its failure caught', 'main-wiring');
ok((mainSrc.match(/installOwnerSettings\(\)/g) || []).length === 2,
  'installOwnerSettings appears more than twice (one declaration + one call)', 'main-wiring');

// ═══════════════════════════════════════════════════════════════════════════
// §9 ONE REGISTRY — trades.js — AND THE OTHERS READ FROM IT
//
// Three files used to answer "what trades exist and what are their services".
// The ruling (see the TRADES header in trades.js): trades.js is canonical,
// because it is what `routes/Signup.svelte` and `lib/seed.js` already persist
// from. These assertions are what make the ruling enforceable rather than
// aspirational — a second hand-written table cannot come back without going
// red here.
// ═══════════════════════════════════════════════════════════════════════════

eq(workspace.TRADES.map((t) => t.id), [...trades.TRADE_KEYS],
  'the workspace trade list must BE trades.js TRADE_KEYS, in the same order', 'one-registry');

for (const key of trades.TRADE_KEYS) {
  const ws = workspace.tradeById(key);
  ok(!!ws, `workspace has no descriptor for trade "${key}"`, 'one-registry');
  if (!ws) continue;
  ok(ws.label === trades.TRADES[key].name,
    `label disagreement on "${key}": workspace says "${ws.label}", trades.js says "${trades.TRADES[key].name}"`, 'one-registry');
  eq(ws.services, trades.tradeServices(key).map((s) => s.label),
    `suggested-service disagreement on "${key}" — the wizard would show one list and write another`, 'one-registry');
  ok(ws.vocab.crew === trades.TRADES[key].crew,
    `team-noun disagreement on "${key}"`, 'one-registry');
}

// The named conflict from docs/INDEX.md D-5, closed.
ok(trades.serviceTitleLabel() === 'Window Cleaning',
  'the service TITLE (what gets stamped on a row) is trades.js\'s', 'one-registry');
ok(workspace.tradeById('window-cleaning').services[0] === 'Window Cleaning · Interior',
  'the first SUGGESTED service is the price book\'s first row — a different question, one answer', 'one-registry');
eq(workspace.tradeById('window-cleaning').services, catalog.CATALOG.map((c) => c.label),
  'the window-cleaning suggestion list IS the compiled price book', 'one-registry');

// ─── ONE SETTING, NOT TWO ──────────────────────────────────────────────────
// settings.svelte.js rules `trade.key` the winner over `workspace.trade` and
// drops the loser from the merged manifest, so nothing can write it. The two
// modules must therefore agree on the ACTIVE trade at all times — a workspace
// resolver that ignored the only writable trade setting would always return
// its default, which is a lie by omission.
ok(workspace.trade() === trades.tradeKey(),
  'with nothing set, both modules must name the same active trade', 'one-registry');

installAll({ trade: { key: 'gutters' } });
ok(trades.tradeKey() === 'gutters', 'trade.key is the setting that exists', 'one-registry');
ok(workspace.trade() === 'gutters',
  'the workspace trade must follow trade.key — it is the only writable trade setting', 'one-registry');
ok(workspace.tradeLabel() === trades.tradeName(),
  'and both must render the same label for it', 'one-registry');

// The legacy path still resolves if a document was hand-edited, and it wins
// over `trade.key` because a workspace-level statement is more specific.
installAll({ trade: { key: 'gutters' }, workspace: { trade: 'pools' } });
ok(workspace.trade() === 'pools',
  'a hand-written workspace.trade still resolves, and outranks trade.key', 'one-registry');

// A junk `trade.key` cannot drag the workspace off window cleaning.
installAll({ trade: { key: 'submarine-repair' } });
ok(workspace.trade() === 'window-cleaning' && trades.tradeKey() === 'window-cleaning',
  'an unknown trade key leaves BOTH modules on the compiled default', 'one-registry');
resetAll();

// The default trade is spelled once.
ok(workspace.WORKSPACE_DEFAULTS.trade === trades.DEFAULT_TRADE_KEY,
  'the default trade must not be spelled separately in two files', 'one-registry');
ok(trades.DEFAULT_TRADE_KEY === 'window-cleaning',
  'the unset trade is window cleaning — this constant IS the byte-identical guarantee', 'one-registry');

// The renamed escape hatch. Nothing has ever written 'other', but a stored one
// must land on the neutral trade rather than on window cleaning.
ok(workspace.tradeById('other')?.id === 'general',
  "a stored 'other' must alias to 'general', not fall back to window cleaning", 'one-registry');
installAll({ workspace: { trade: 'other' } });
ok(workspace.trade() === 'general', "the 'other' alias survives the settings path too", 'one-registry');
resetAll();
ok(!workspace.TRADES.some((t) => t.id === 'other'),
  "'other' must not be offered as a canonical id — it is a read alias only", 'one-registry');

// Junk in, null out — the descriptor lookup must never throw.
for (const junk of [null, undefined, 0, '', [], {}, 'nope', '__proto__', 'constructor']) {
  let threw = false, res;
  try { res = workspace.tradeById(junk); } catch { threw = true; }
  ok(!threw && res === null, `tradeById(${j(junk)}) must return null, not throw`, 'one-registry');
}

// Every trade the picker offers must have a writable price pack behind it.
for (const key of trades.TRADE_KEYS) {
  const pack = trades.tradePricing(key);
  ok(pack && typeof pack.catalog === 'object', `no price pack for "${key}"`, 'one-registry');
  for (const entry of Object.values(pack.catalog)) {
    ok(!('rate' in entry), `the "${key}" pack ships a price — packs must arrive unpriced`, 'one-registry');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §10 THE `crewNoun` RULING, ENFORCED
//
// Decided 2026-08-03: `crewNoun` MEANS THE TEAM and it means it in trades.js.
// The design docs' `business.js crewNoun()` — which meant the WORKER — is
// renamed to `workerNoun()`, which already exists and which the landed label
// sweep already calls at every site.
//
// The failure this section prevents is specific: two modules exporting one
// name with two meanings, so that an import swap silently reworders every
// "Cleaner" label in a live app to "Crew".
// ═══════════════════════════════════════════════════════════════════════════

ok(trades.crewNoun() === 'crew', 'crewNoun is the TEAM noun', 'crew-noun');
ok(trades.teamNoun() === 'crew', 'teamNoun is the same word under an unambiguous name', 'crew-noun');
ok(trades.teamNoun({ plural: true, cap: true }) === trades.crewNoun({ plural: true, cap: true }),
  'teamNoun and crewNoun must agree in every casing', 'crew-noun');
ok(trades.workerNoun() === 'cleaner', 'workerNoun is the WORKER noun', 'crew-noun');
ok(trades.crewNoun() !== trades.workerNoun(),
  'the two nouns are different words — that is the whole reason for the ruling', 'crew-noun');

ok(!('crewNoun' in business),
  'business.js exports crewNoun — TWO MODULES, ONE NAME, TWO MEANINGS. Use workerNoun().', 'crew-noun');
ok(!('crewNounPlural' in business),
  'business.js exports crewNounPlural — use workerNounPlural().', 'crew-noun');
ok(!('crewNoun' in workspace),
  'workspace.svelte.js exports crewNoun — the team noun lives in trades.js only.', 'crew-noun');
ok(!('workerNoun' in workspace) && !('workerNoun' in business),
  'the worker noun has exactly one home: trades.js', 'crew-noun');
ok(typeof trades.workerNounPlural === 'function',
  'workerNounPlural must exist — it is the rename target for the spec\'s crewNounPlural', 'crew-noun');

// ═══════════════════════════════════════════════════════════════════════════
// §11 `defaultService()` — THE HOOK TWO WRITE PATHS ALREADY CALL
//
// `store.svelte.js:132`, `recurring.js:42` and `routes/Calendar.svelte:29` all
// carry `identity.defaultService?.() || serviceTitleLabel()`. The optional
// chain hides the fact that `business.defaultService` has never existed.
//
// The canonical implementation now lives in trades.js as a bare alias of
// `serviceTitleLabel()`. business.js's job — when someone owns that file — is
// a one-line re-export; the exact instruction is in trades.js beside the
// function. These assertions hold whether or not that line has landed, and
// they fail loudly if it lands as anything other than an alias.
// ═══════════════════════════════════════════════════════════════════════════

/** The exact expression at all three call sites. */
const callSiteExpression = () => business.defaultService?.() || trades.serviceTitleLabel();

ok(trades.defaultService() === trades.serviceTitleLabel(),
  'defaultService must BE serviceTitleLabel, not a second opinion', 'default-service');
ok(callSiteExpression() === 'Window Cleaning',
  'the three call sites must resolve to "Window Cleaning" for the live business', 'default-service');
ok(callSiteExpression() !== catalog.CATALOG[0].label,
  'defaultService must NOT be the first suggested SERVICE ("Window Cleaning · Interior") — '
  + 'that string would be stamped onto live jobs and invoice line items', 'default-service');

if (typeof business.defaultService === 'function') {
  ok(business.defaultService() === trades.serviceTitleLabel(),
    'business.defaultService has landed and DISAGREES with trades.serviceTitleLabel — it must be a re-export', 'default-service');
  installAll({ trade: { key: 'roofing' } });
  ok(business.defaultService() === trades.serviceTitleLabel(),
    'business.defaultService must track the trade, not freeze a literal', 'default-service');
  resetAll();
}

// It must follow the trade, or a landscaper's rows say "Window Cleaning".
installAll({ trade: { key: 'landscaping' } });
ok(callSiteExpression() === 'Landscaping',
  'the call-site expression must follow the trade once one is set', 'default-service');
resetAll();

// ═══════════════════════════════════════════════════════════════════════════
// §12 FINAL RE-CHECK
//
// Everything above installed, reset and re-installed these modules dozens of
// times. Prove the suite itself left them exactly where it found them — a
// module-level leak here would mean every assertion above was measured against
// a moving target.
// ═══════════════════════════════════════════════════════════════════════════

eq(snapshot(), BEFORE, 'the suite left no installed state behind', 'final');
eq(bookRows(catalog.livePriceBook()), COMPILED_PRICE_BOOK, 'the price book, one last time', 'final');
eq(business.identity(), IDENTITY_TOKENS, 'the identity tokens, one last time', 'final');

// ── report ─────────────────────────────────────────────────────────────────
console.log(`\ntenancy identity: ${pass} passed, ${fail} failed  (${sections.size} sections)\n`);
process.exit(fail ? 1 : 0);
