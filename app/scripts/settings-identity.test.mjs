// settings-identity.test.mjs — the operator-configuration layer, and the one
// promise it is not allowed to break:
//
//     WITH NOTHING SAVED, THE APP IS BYTE-IDENTICAL TO THE DAY IT SHIPPED.
//
// Sam runs a real window-cleaning company on this code every day. This wave
// added a `choice` setting kind, merged the trade and workspace spec blocks
// into the settings manifest, gave `business.timeZone` a picker, and — the
// consequential one — stopped serving Collingwood Window Cleaning's real
// e-transfer address, phone number and CRA registration to installs that are
// not Collingwood Window Cleaning's.
//
// Every assertion below is either (a) a compiled literal SPELLED OUT IN THIS
// FILE, so the test cannot agree with a mistake by reading it out of the same
// constant the code reads, or (b) a statement about what a tenant's customer
// must never see.
//
// Run: node v2/scripts/settings-identity.test.mjs
//
// TWO HALVES, TWO HARNESSES, on purpose:
//   §1–4  plain node imports. business.js and trades.js are leaves; nothing in
//         their subtree touches firebase, a DOM or a store.
//   §5–7  a vite dev server with the firebase SDK stubbed, because
//         settings.svelte.js imports store.svelte.js. Same shape as
//         fresh-workspace.test.mjs, which is where the stub came from.

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

import * as biz from '../src/lib/business.js';
import * as trades from '../src/lib/trades.js';
import { FB_CONFIG } from '../src/lib/env.js';

const V2_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ─── plumbing ──────────────────────────────────────────────────────────────
let pass = 0;
const failures = [];
const sections = new Set();

function ok(cond, msg, section) {
  sections.add(section);
  if (cond) { pass++; return true; }
  failures.push(`[${section}] ${msg}`);
  return false;
}
function eq(actual, expected, msg, section) {
  return ok(
    Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected),
    `${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    section
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// THE HOUSE'S REAL VALUES, TYPED OUT BY HAND
//
// Deliberately NOT imported from BUSINESS_DEFAULTS. The whole point is that if
// somebody "tidies up" a compiled literal, this file disagrees with them —
// which it cannot do if it reads the literal it is checking. These strings are
// what is on Sam's live invoices today; they are the assertion.
// ═══════════════════════════════════════════════════════════════════════════
const HOUSE = Object.freeze({
  name:           'Collingwood Window Cleaning',
  legalName:      'Collingwood Window Cleaning Inc.',
  shortName:      'CWC',
  tagline:        'Professional window care · Collingwood, ON',
  ownerName:      'Sam Cullen',
  ownerFirstName: 'Sam',
  signoff:        'Sam — Collingwood Window Cleaning',
  phone:          '(647) 561-9500',
  phoneE164:      '+16475619500',
  email:          'collingwoodwindows@gmail.com',
  etransferEmail: 'collingwoodwindows@gmail.com',
  website:        'collingwoodwindowcleaning.ca',
  smsFromNumber:  '+12494995255',
  city:           'Collingwood',
  region:         'Ontario',
  regionCode:     'ON',
  country:        'CA',
  serviceArea:    'Collingwood, Ontario',
  latitude:       44.5008,
  longitude:      -80.2169,
  businessNumber: '705581569 RC0001',
  taxLabel:       'HST',
  currency:       'CAD',
  locale:         'en-CA',
  timeZone:       'America/Toronto',
  appName:        'CWC Pro'
});

/**
 * Sam's live Google Business profile. Typed out here for the same reason every
 * other literal in this block is: so a change to format.js's REVIEW_URL has to
 * disagree with this file rather than quietly agree with itself.
 *
 * It is house identity in the strictest sense — a tenant's delighted customer
 * following it leaves their five stars on Collingwood Window Cleaning's listing,
 * and there is no way to move a Google review afterwards.
 */
const HOUSE_REVIEW_URL = 'https://share.google/RxyGx3tFpdZOBQ';

/** Every house string that must NEVER appear on another operator's document. */
const HOUSE_LEAKS = Object.freeze([
  'Collingwood Window Cleaning',
  'Collingwood Window Cleaning Inc.',
  'Sam Cullen',
  '(647) 561-9500',
  '+16475619500',
  'collingwoodwindows@gmail.com',
  'collingwoodwindowcleaning.ca',
  '705581569 RC0001',
  '+12494995255',
  'Professional window care'
]);

/**
 * HOUSE_LEAKS plus the review link — the list the SETTINGS SCREEN is held to.
 *
 * Kept separate on purpose rather than folded into HOUSE_LEAKS. `business.js`'s
 * own `reviewUrl()` falls through to the compiled literal when NO settings
 * reader is installed, which is exactly the customer-facing public chunk
 * (main.js: "the public root never runs this"). §2 measures business.js in that
 * uninstalled state and says so out loud; it is a real residual gap and it
 * lives in a file this wave does not own. §10 measures the settings screen,
 * which resolves through settings.svelte.js's reviewUrl() and IS guarded.
 */
const SETTINGS_SCREEN_LEAKS = Object.freeze([...HOUSE_LEAKS, HOUSE_REVIEW_URL]);

/** Deep scan: does any string anywhere in `value` contain a house literal? */
function findLeak(value, lits = HOUSE_LEAKS, seen = new Set()) {
  if (typeof value === 'string') {
    for (const lit of lits) if (value.includes(lit)) return lit;
    return null;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return null;
  seen.add(value);
  for (const v of Object.values(value)) {
    const hit = findLeak(v, lits, seen);
    if (hit) return hit;
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// §1 — THE HOUSE BUILD IS UNCHANGED. THIS IS THE PRIME DIRECTIVE.
//
// No settings reader installed (the state of the customer-facing public chunk)
// and no VITE_FB_PROJECT_ID set (the state of every build that exists). Every
// resolver must return the literal it returned before this wave touched it.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'house';

  ok(biz.isHouseBuild() === true,
    'an unconfigured build IS the house — if this is false every assertion below is measuring the wrong thing', S);
  eq(FB_CONFIG.projectId, biz.HOUSE_PROJECT_ID,
    "env.js's compiled project id and business.js's HOUSE_PROJECT_ID must be the same string, or the house stops recognising itself", S);
  eq(biz.HOUSE_PROJECT_ID, 'cwc-pro-34d0f', 'HOUSE_PROJECT_ID is the live project', S);

  eq(biz.businessName(),    HOUSE.name,           'businessName()', S);
  eq(biz.legalName(),       HOUSE.legalName,      'legalName()', S);
  eq(biz.shortName(),       HOUSE.shortName,      'shortName()', S);
  eq(biz.tagline(),         HOUSE.tagline,        'tagline()', S);
  eq(biz.ownerName(),       HOUSE.ownerName,      'ownerName()', S);
  eq(biz.ownerFirstName(),  HOUSE.ownerFirstName, 'ownerFirstName()', S);
  eq(biz.signoff(),         HOUSE.signoff,        'signoff()', S);
  eq(biz.phone(),           HOUSE.phone,          'phone()', S);
  eq(biz.phoneE164(),       HOUSE.phoneE164,      'phoneE164()', S);
  eq(biz.email(),           HOUSE.email,          'email()', S);
  eq(biz.etransferEmail(),  HOUSE.etransferEmail, 'etransferEmail() — THE money line', S);
  eq(biz.website(),         HOUSE.website,        'website()', S);
  eq(biz.websiteUrl(),      'https://collingwoodwindowcleaning.ca', 'websiteUrl()', S);
  eq(biz.smsFromNumber(),   HOUSE.smsFromNumber,  'smsFromNumber()', S);
  eq(biz.city(),            HOUSE.city,           'city()', S);
  eq(biz.region(),          HOUSE.region,         'region()', S);
  eq(biz.regionCode(),      HOUSE.regionCode,     'regionCode()', S);
  eq(biz.country(),         HOUSE.country,        'country()', S);
  eq(biz.serviceArea(),     HOUSE.serviceArea,    'serviceArea()', S);
  eq(biz.businessNumber(),  HOUSE.businessNumber, 'businessNumber() — the CRA registration', S);
  eq(biz.taxLabel(),        HOUSE.taxLabel,       'taxLabel()', S);
  eq(biz.currency(),        HOUSE.currency,       'currency()', S);
  eq(biz.locale(),          HOUSE.locale,         'locale()', S);
  eq(biz.timeZone(),        HOUSE.timeZone,       'timeZone()', S);
  eq(biz.appName(),         HOUSE.appName,        'appName() — the PRODUCT, not the operator', S);
  eq(biz.coordinates(),     { lat: HOUSE.latitude, lon: HOUSE.longitude }, 'coordinates()', S);

  eq(biz.telHref(), 'tel:+16475619500', 'telHref()', S);
  eq(biz.smsHref(), 'sms:+16475619500', 'smsHref()', S);

  // The three composed reads a customer actually looks at, character for
  // character. If one of these moves, an invoice moved.
  eq(biz.letterhead(), {
    name:   HOUSE.name,
    tag:    HOUSE.tagline,
    owner:  HOUSE.ownerName,
    phone:  HOUSE.phone,
    tel:    'tel:+16475619500',
    sms:    'sms:+16475619500',
    smsNum: HOUSE.phoneE164,
    email:  HOUSE.email,
    bizNum: HOUSE.businessNumber
  }, 'letterhead() — the block at the top of every invoice, quote and bundle', S);

  eq(biz.paymentLine(),
    'E-transfer to collingwoodwindows@gmail.com is easiest (auto-deposit, no password needed). Cash or cheque work too.',
    'paymentLine() — the sentence that tells a customer where to send money', S);

  eq(biz.documentFooter(),
    'collingwoodwindowcleaning.ca · Business # 705581569 RC0001',
    'documentFooter()', S);

  eq(biz.identity(), {
    business:  HOUSE.name,
    owner:     HOUSE.ownerFirstName,
    etransfer: HOUSE.etransferEmail,
    phone:     HOUSE.phone,
    website:   HOUSE.website,
    review:    HOUSE_REVIEW_URL
  }, 'identity() — the token map every SMS and email template renders through', S);

  const profile = biz.businessProfile();
  for (const [k, want] of Object.entries(HOUSE)) {
    if (k === 'ownerFirstName' || k === 'signoff') continue; // covered above
    if (!(k in profile)) continue;
    eq(profile[k], want, `businessProfile().${k}`, S);
  }

  ok(biz.identityBlockers().length === 0,
    'the house build has no identity blockers — every field resolves', S);

  // The two reports answer different questions and must not be confused.
  // GAPS  = "has the operator ANSWERED this?"  → all of them, on a workspace
  //         that has saved nothing, even the house's.
  // BLOCKERS = "would a document rendered right now have a HOLE in it?" → none
  //         on the house build, because the compiled literals are still served.
  eq(biz.tenantIdentityGaps().length, Object.keys(biz.TENANT_REQUIRED).length,
    'tenantIdentityGaps() reports every unanswered field, including the house\'s', S);
  ok(biz.tenantIdentityGaps()[0]?.severity === 'money',
    'gaps are ordered worst-first', S);
  ok(biz.CUSTOMER_FACING_KEYS.includes('etransferEmail') &&
     biz.CUSTOMER_FACING_KEYS.includes('businessNumber') &&
     biz.CUSTOMER_FACING_KEYS.includes('phoneE164') &&
     biz.CUSTOMER_FACING_KEYS.includes('email') &&
     biz.CUSTOMER_FACING_KEYS.includes('name'),
    'the guarded set covers the money, legal, contact and brand fields', S);
  ok(!biz.CUSTOMER_FACING_KEYS.includes('latitude') &&
     !biz.CUSTOMER_FACING_KEYS.includes('city') &&
     !biz.CUSTOMER_FACING_KEYS.includes('shortName'),
    'and does NOT cover internal-only fields, whose blanks would help nobody', S);
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 — THE GUARD. A TENANT WHO SKIPS A FIELD MUST NEVER TELL THEIR CUSTOMER
//      TO PAY SAM.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'tenant-guard';

  // Everything unset, but this is somebody else's Firebase project.
  biz.installBusinessResolvers({ houseBuild: () => false });

  ok(biz.isHouseBuild() === false, 'the installed houseBuild reader wins', S);

  eq(biz.businessName(),   '', 'businessName() blanks rather than naming another company', S);
  eq(biz.legalName(),      '', 'legalName() blanks — including its businessName() tail', S);
  eq(biz.tagline(),        '', 'tagline() blanks', S);
  eq(biz.ownerName(),      '', 'ownerName() blanks', S);
  eq(biz.ownerFirstName(), '', "ownerFirstName() blanks — no stranger signs a text '— Sam'", S);
  eq(biz.signoff(),        '', 'signoff() blanks through both of its fallbacks', S);
  eq(biz.phone(),          '', 'phone() blanks', S);
  eq(biz.phoneE164(),      '', 'phoneE164() blanks — no tap-to-call reaches the house', S);
  eq(biz.email(),          '', 'email() blanks', S);
  eq(biz.etransferEmail(), '', 'etransferEmail() blanks — THE unrecoverable one', S);
  eq(biz.website(),        '', 'website() blanks', S);
  eq(biz.smsFromNumber(),  '', 'smsFromNumber() blanks', S);
  eq(biz.businessNumber(), '', "businessNumber() blanks — nobody claims another company's CRA registration", S);

  // Internal facts keep their compiled fallback: no customer reads them, and a
  // blank latitude would put the crew's forecast nowhere.
  eq(biz.city(),      HOUSE.city,      'city() keeps its default — internal only', S);
  eq(biz.taxLabel(),  HOUSE.taxLabel,  'taxLabel() keeps its default — regional, not identity', S);
  eq(biz.timeZone(),  HOUSE.timeZone,  'timeZone() keeps its default — a blank zone breaks dates, it does not protect anyone', S);
  eq(biz.currency(),  HOUSE.currency,  'currency() keeps its default', S);
  eq(biz.appName(),   HOUSE.appName,   'appName() is the PRODUCT and is never withheld', S);
  eq(biz.coordinates(), { lat: HOUSE.latitude, lon: HOUSE.longitude }, 'coordinates() keeps its default pair', S);

  // The composed reads degrade the way they were designed to.
  eq(biz.telHref(), '', 'telHref() is empty, not a link to nowhere-in-particular', S);
  eq(biz.smsHref(), '', 'smsHref() is empty', S);
  eq(biz.documentFooter(), '', 'documentFooter() drops both halves cleanly', S);
  eq(biz.paymentLine(),
    "Cash or cheque work — reply here and I'll send payment details.",
    'paymentLine() falls to the no-address branch instead of naming an inbox', S);

  const tokens = biz.identity();
  for (const t of ['business', 'owner', 'etransfer', 'phone', 'website']) {
    ok(!(t in tokens),
      `identity() OMITS {${t}} rather than filling it with the house value — the token survives visibly into the message, which the operator can see and fix`, S);
  }
  // ── A NAMED, DELIBERATE GAP. Read this before "fixing" the assertion. ─────
  // The line this replaced claimed "REVIEW_URL is not tenant identity in this
  // file". That claim was wrong, and it was the load-bearing kind of wrong: the
  // link resolves to Collingwood Window Cleaning's Google Business profile, so a
  // tenant's happy customer following it rates ANOTHER COMPANY, permanently.
  //
  // The admin app no longer does this — main.js installs settings.svelte.js's
  // `reviewUrl()` into business.js, and that resolver now blanks off the house
  // build exactly like every other customer-facing field. §10 asserts it.
  //
  // What is measured HERE is business.js with NOTHING installed, which is the
  // customer-facing PUBLIC CHUNK (main.js: "the public root never runs this").
  //
  // GAP CLOSED. `reviewUrl()` now carries the same shape as
  // `customerFacingField()` — `_reviewUrl ? _reviewUrl() : (isHouseBuild() ?
  // REVIEW_URL : '')` — so the public chunk blanks it off the house build and
  // InvoicePublic's `{#if gReview}` drops the line. The praise auto-reply in
  // comms/ConversationPane.svelte was the second door and now calls the
  // resolver instead of importing REVIEW_URL from format.js.
  //
  // WHY THIS ONE IS NOT COSMETIC: the literal is Sam's own Google Business
  // profile, and the surfaces that served it are an invoice a tenant's
  // customer receives and a one-tap "leave us a review" text. A review left
  // on the wrong listing cannot be moved afterwards.
  eq(tokens.review, undefined,
    'business.js UNINSTALLED no longer serves the house review link to a tenant — the public-chunk gap is closed', S);
  ok(findLeak(biz.identity(), HOUSE_LEAKS) === null,
    'and NO house literal reaches a tenant through identity() any more', S);

  // THE ONE THAT MATTERS MOST: scan every composed read for every house
  // literal. Nothing a customer receives may contain one.
  for (const [label, value] of [
    ['letterhead()', biz.letterhead()],
    ['businessProfile()', biz.businessProfile()],
    ['identity()', biz.identity()],
    ['paymentLine()', biz.paymentLine()],
    ['documentFooter()', biz.documentFooter()]
  ]) {
    const leak = findLeak(value);
    ok(leak === null, `${label} leaks the house literal "${leak}" to a tenant's customer`, S);
  }

  const blockers = biz.identityBlockers();
  ok(blockers.length === biz.CUSTOMER_FACING_KEYS.length,
    `identityBlockers() reports every customer-facing field — got ${blockers.length} of ${biz.CUSTOMER_FACING_KEYS.length}`, S);
  eq(blockers[0]?.severity, 'money',
    'identityBlockers() is ordered worst-first, so an onboarding checklist asks where the money goes before it asks for a tagline', S);
  eq(blockers[0]?.key, 'etransferEmail', 'the worst blocker is the e-transfer address', S);

  biz.resetBusinessResolvers();
}

// ═══════════════════════════════════════════════════════════════════════════
// §3 — A TENANT WHO ANSWERS GETS THEIR OWN VALUES, AND A HALF-ANSWERED
//      WORKSPACE STILL DOES NOT LEAK.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'tenant-values';
  const saved = {
    'business.name':           'Georgian Bay Gutters',
    'business.ownerName':      'Alex Prentice',
    'business.phoneE164':      '(705) 555-0142',
    'business.email':          'Hello@GBGutters.CA',
    'business.website':        'https://gbgutters.ca/contact',
    'business.businessNumber': '812345678 RT0001',
    'business.timeZone':       'America/Vancouver'
  };
  biz.installBusinessResolvers({
    houseBuild: () => false,
    rawOverride: (p) => saved[p]
  });

  eq(biz.businessName(), 'Georgian Bay Gutters', 'the tenant name wins', S);
  eq(biz.ownerName(), 'Alex Prentice', 'the tenant owner wins', S);
  eq(biz.ownerFirstName(), 'Alex', 'ownerFirstName derives from the tenant ownerName', S);
  eq(biz.signoff(), 'Alex — Georgian Bay Gutters', 'signoff composes from the tenant values', S);
  eq(biz.phoneE164(), '+17055550142', 'a phone typed the way people say it is coerced to E.164', S);
  eq(biz.telHref(), 'tel:+17055550142', 'the tap-to-call link is the tenant number', S);
  eq(biz.email(), 'hello@gbgutters.ca', 'the email is lowercased on the way in', S);
  eq(biz.website(), 'gbgutters.ca', 'the website is reduced to a bare host', S);
  eq(biz.businessNumber(), '812345678 RT0001', 'the tenant CRA number wins', S);
  eq(biz.timeZone(), 'America/Vancouver', 'the tenant time zone resolves', S);
  eq(biz.legalName(), 'Georgian Bay Gutters',
    'legalName falls back to the tenant trading name, never to the house corporation', S);

  // etransferEmail was NOT answered. It must follow the tenant's inbox, not the
  // house's — this is the fallback chain that would otherwise defeat the guard.
  eq(biz.etransferEmail(), 'hello@gbgutters.ca',
    "an unanswered e-transfer address follows the TENANT'S inbox", S);
  ok(!biz.paymentLine().includes('collingwoodwindows'),
    'the payment sentence names the tenant, never the house', S);

  // tagline / smsFromNumber were not answered: still blank, still not the house.
  eq(biz.tagline(), '', 'an unanswered tagline stays blank on a tenant build', S);
  eq(biz.smsFromNumber(), '', 'an unanswered sms-from number stays blank', S);
  ok(findLeak(biz.businessProfile()) === null,
    'a half-answered tenant profile still contains no house literal', S);

  const blockers = biz.identityBlockers().map(b => b.key);
  ok(!blockers.includes('etransferEmail'), 'a derived e-transfer address is not a blocker', S);
  ok(blockers.includes('tagline'), 'the unanswered tagline IS a blocker', S);

  // A MALFORMED override must land on the blank, never on the house value.
  biz.installBusinessResolvers({
    houseBuild: () => false,
    rawOverride: (p) => (p === 'business.etransferEmail' ? 'not an email' : undefined)
  });
  eq(biz.etransferEmail(), '',
    'a malformed e-transfer address resolves to blank, not to the house inbox', S);

  biz.resetBusinessResolvers();
}

// ═══════════════════════════════════════════════════════════════════════════
// §4 — THE TRADE SEAM IS STILL A WINDOW-CLEANING BUSINESS WHEN NOBODY SET ONE
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'trade';
  // Uninstalled — the state before settings.svelte.js is evaluated.
  trades.resetTradeResolvers();
  eq(trades.tradeKey(), 'window-cleaning', 'no reader installed → window cleaning', S);
  eq(trades.workerNoun(), 'cleaner', 'workerNoun()', S);
  eq(trades.serviceTitleLabel(), 'Window Cleaning', 'serviceTitleLabel() — this one is WRITTEN INTO Firestore rows', S);
  eq(trades.defaultJobMinutes(), 120, 'defaultJobMinutes() is still the `dur: 2` literal', S);

  // Installed, empty settings — the state after this wave's install lands on a
  // workspace nobody has configured. Must be identical to the line above.
  trades.installTradeResolvers({ rawOverride: () => undefined });
  eq(trades.tradeKey(), 'window-cleaning', 'installed + empty → window cleaning', S);
  eq(trades.workerNoun(), 'cleaner', 'installed + empty → cleaner', S);
  eq(trades.workerNoun({ plural: true, cap: true }), 'Cleaners', 'installed + empty → Cleaners', S);
  eq(trades.jobNoun(), 'clean', 'installed + empty → clean', S);
  eq(trades.serviceTitleLabel(), 'Window Cleaning', 'installed + empty → Window Cleaning', S);
  eq(trades.defaultJobMinutes(), 120, 'installed + empty → 120 minutes', S);
  eq(trades.tradeIsSet(), false, 'tradeIsSet() is honest about nobody having picked', S);

  // And a saved trade actually takes effect — otherwise the picker is theatre.
  const store = { 'trade.key': 'gutters' };
  trades.installTradeResolvers({ rawOverride: (p) => store[p] });
  eq(trades.tradeKey(), 'gutters', 'a saved trade key resolves', S);
  ok(trades.workerNoun() !== 'cleaner', 'a saved trade changes the worker noun', S);
  store['trade.key'] = '  GUTTERS  ';
  eq(trades.tradeKey(), 'gutters', 'the resolver is case- and whitespace-tolerant, so the coercer may be too', S);
  store['trade.key'] = 'not-a-trade';
  eq(trades.tradeKey(), 'window-cleaning', 'a junk trade key falls back, never to "general"', S);

  trades.resetTradeResolvers();
}

// ═══════════════════════════════════════════════════════════════════════════
// §5–7 — THE MANIFEST. Needs the store, so it needs vite.
// ═══════════════════════════════════════════════════════════════════════════
const FB_STUB_ID = '\0cwc-identity:firebase-stub';
const FB_STUB_SRC = `
const noop = () => {};
export const initializeApp = () => ({ name: 'settings-identity-test' });
export const initializeFirestore = () => ({ type: 'stub-db' });
export const persistentLocalCache = () => ({});
export const persistentSingleTabManager = () => ({});
export const doc = (...a) => ({ path: a.slice(1).join('/') });
export const collection = (...a) => ({ path: a.slice(1).join('/') });
export const onSnapshot = () => noop;
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const getDoc = async () => ({ exists: () => false, data: () => null });
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
export const runTransaction = async () => {};
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const orderBy = () => ({});
export const limit = () => ({});
export const getAuth = () => ({ currentUser: null });
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const signOut = async () => {};
export const onAuthStateChanged = () => noop;
export const onIdTokenChanged = () => noop;
export const getStorage = () => ({});
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const getMetadata = async () => ({});
export const deleteObject = async () => {};
export const listAll = async () => ({ items: [], prefixes: [] });
`;
const firebaseStub = {
  name: 'cwc-identity-firebase-stub',
  enforce: 'pre',
  resolveId(id) { return /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_STUB_ID : null; },
  load(id) { return id === FB_STUB_ID ? FB_STUB_SRC : null; }
};

function installMinimalGlobals() {
  const noop = () => {};
  if (!globalThis.location) {
    globalThis.location = {
      hash: '#/', pathname: '/', search: '', host: 'localhost',
      origin: 'http://localhost', href: 'http://localhost/'
    };
  }
  if (!globalThis.window) {
    globalThis.window = {
      addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
      matchMedia: () => ({ matches: false, media: '', addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
      clearInterval: (id) => clearInterval(id),
      clearTimeout: (id) => clearTimeout(id),
      get location() { return globalThis.location; }
    };
  }
}

async function manifestSuite() {
  installMinimalGlobals();
  const server = await createServer({
    root: V2_ROOT,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: [firebaseStub, svelte()]
  });

  try {
    // ── §5. The DEV manifest guard must be silent at import ────────────────
    // settings.svelte.js runs a self-check under import.meta.env.DEV — unknown
    // kind, unknown group, duplicate path, a default that fails its own
    // validation, a picker with no options. Vite SSR sets DEV, so importing the
    // module IS running the guard. Anything it shouts is a manifest defect.
    const S5 = 'dev-guard';
    const shouted = [];
    const realError = console.error;
    console.error = (...a) => { shouted.push(a.map(String).join(' ')); };
    let settings, store, tradesSsr, bizSsr;
    try {
      settings   = await server.ssrLoadModule('/src/lib/settings.svelte.js');
      store      = (await server.ssrLoadModule('/src/lib/store.svelte.js')).store;
      tradesSsr  = await server.ssrLoadModule('/src/lib/trades.js');
      bizSsr     = await server.ssrLoadModule('/src/lib/business.js');
    } finally {
      console.error = realError;
    }
    ok(shouted.length === 0,
      `the manifest self-check shouted at import:\n      ${shouted.join('\n      ')}`, S5);
    ok(tradesSsr.tradeResolverStatus().installed,
      'importing settings.svelte.js installs the trade reader — without it every trade row is decorative', S5);

    // The state this whole suite is about: nothing saved.
    store.settings = {};

    // ── THE SWITCH THIS WHOLE FILE NOW TURNS ON ────────────────────────────
    // Run `fn` as if this build pointed at somebody else's Firebase project.
    //
    // It is a RUNTIME flip, inside one already-imported module graph, and that
    // is the entire reason settings.svelte.js's offer gate is asked per call
    // instead of baked into the frozen SETTINGS_SPECS literal. A gate evaluated
    // once at import would answer for whichever branch happened to run first
    // and be silently wrong for the other — and both branches run below.
    //
    // Restores in a `finally`, so a failing assertion inside cannot leave the
    // rest of the suite measuring a tenant build by accident.
    const asTenant = (fn) => {
      bizSsr.installBusinessResolvers({ houseBuild: () => false });
      try { return fn(); } finally { bizSsr.resetBusinessResolvers(); }
    };
    ok(bizSsr.isHouseBuild() === true &&
       asTenant(() => bizSsr.isHouseBuild()) === false &&
       bizSsr.isHouseBuild() === true,
      'asTenant() flips the build identity and puts it back — if it does not, every both-branch assertion below is measuring one branch twice', S5);

    // ── §6. The merge ──────────────────────────────────────────────────────
    const S6 = 'merge';
    const paths = settings.SETTINGS_SPECS.map(s => s.path);
    const has = (p) => paths.includes(p);

    for (const p of ['business.name', 'business.etransferEmail', 'business.timeZone',
                     'trade.key', 'trade.jobMinutes',
                     'trade.vocabulary.worker', 'trade.vocabulary.serviceTitle']) {
      ok(has(p), `${p} is in the manifest`, S6);
    }
    ok(!has('workspace.trade'),
      'workspace.trade is NOT shipped — it is the same setting as trade.key, and two editors for one fact is the cwc/crewPcts divergence again', S6);
    eq(settings.supersededSettings().map(s => s.path), ['workspace.trade'],
      'the dropped row is reported, not silently discarded', S6);
    eq(settings.supersededSettings()[0]?.supersededBy, 'trade.key', 'and it names its winner', S6);

    ok(new Set(paths).size === paths.length, 'no duplicate paths after the merge', S6);
    // A superseded path must be UNWRITABLE, not merely unlisted. saveSetting()
    // and validateSetting() both go through manifestFor(), so a null there is
    // the enforcement: nothing can put a second trade answer in the document.
    eq(settings.manifestFor('workspace.trade'), null,
      'workspace.trade is not a known path, so saveSetting() refuses it outright', S6);
    ok(!settings.validateSetting('workspace.trade', 'gutters').ok,
      'and validation refuses it too — no second trade answer can reach the document', S6);
    for (const s of settings.SETTINGS_SPECS) {
      ok(!('needsKind' in s), `${s.path} still carries a needsKind placeholder after promotion`, S6);
      ok(settings.SETTING_KINDS[s.kind], `${s.path} has a real kind (${s.kind})`, S6);
    }
    // Promotion picked the kind that matches the RESOLVER, not the placeholder.
    const kindOf = (p) => settings.SETTINGS_SPECS.find(s => s.path === p)?.kind;
    eq(kindOf('business.phoneE164'), 'phone', 'phoneE164 promoted to `phone`', S6);
    eq(kindOf('business.email'), 'email', 'email promoted to `email`', S6);
    eq(kindOf('business.etransferEmail'), 'email', 'etransferEmail promoted to `email`', S6);
    eq(kindOf('business.website'), 'host', 'website promoted to `host` — its resolver always read coerceHost', S6);
    eq(kindOf('business.latitude'), 'latitude', 'latitude promoted', S6);
    eq(kindOf('business.longitude'), 'longitude', 'longitude promoted', S6);
    eq(kindOf('business.timeZone'), 'timezone', 'timeZone promoted to the picker kind', S6);
    eq(kindOf('trade.key'), 'choice', 'trade.key promoted to `choice` — NOT a free-text box', S6);
    eq(kindOf('trade.jobMinutes'), 'minutes', 'jobMinutes promoted to `minutes`', S6);
    eq(kindOf('trade.vocabulary.worker'), 'word',
      'vocabulary rows promoted to `word` — coerceText would accept 200 characters that coerceWord throws away', S6);

    // Every group referenced by a spec must exist, or the row renders nowhere.
    const groupKeys = new Set(settings.SETTINGS_GROUPS.map(g => g.key));
    for (const s of settings.SETTINGS_SPECS) {
      ok(groupKeys.has(s.group), `${s.path} is in group "${s.group}", which no SETTINGS_GROUPS entry declares — the row would be invisible`, S6);
    }
    // The trade SPECS are in SETTINGS_SPECS on every build — asserted at the
    // top of this section, and that is deliberate: the manifest is the complete
    // contract and the DEV guard validates all seven rows either way. What
    // changes per build is whether they are OFFERED. §11 owns that in full;
    // these two are here because this is where the group question lives.
    ok(!settings.settingsGroups().some(g => g.key === 'trade'),
      'the HOUSE settings screen has NO trade section — settingsGroups() drops a group the offer gate emptied', S6);
    ok(asTenant(() => settings.settingsGroups().some(g => g.key === 'trade' && g.items.length >= 7)),
      'a TENANT settings screen renders the trade section with all its rows', S6);

    // ── §7. The `choice` kind, and the validators ──────────────────────────
    const S7 = 'kinds';
    const V = (p, v) => settings.validateSetting(p, v);

    // ── THE `choice` KIND, EXERCISED ON THE BUILD THAT ACTUALLY OFFERS IT ───
    // Every trade assertion in this section used to run unqualified, which read
    // as "trade.key is a savable choice" full stop. It is not: on the house
    // build the row is withheld and the write path is closed, so `V` here would
    // be asserting that a REFUSED write succeeds. The validator behaviour these
    // lines protect — closed list, trimmed, lower-cased, exact on output — is
    // real and unchanged; it is a TENANT-build statement, so it is made under
    // asTenant() rather than deleted. The house side is asserted below.
    asTenant(() => {
      ok(V('trade.key', 'gutters').ok, 'a legal trade saves', S7);
      eq(V('trade.key', '  GUTTERS ').value, 'gutters',
        'a choice is case- and whitespace-tolerant on input and EXACT on output, so a resolver comparing with === cannot miss it', S7);
      ok(!V('trade.key', 'Roofer').ok, 'an off-list trade is REFUSED — this is the whole reason the kind exists', S7);
      ok(!V('trade.key', '').ok, 'an empty trade is refused', S7);
      ok(!V('trade.key', 42).ok, 'a number is refused', S7);
      ok(!V('trade.key', { key: 'gutters' }).ok, 'an object is refused', S7);
      ok(/must be one of/.test(V('trade.key', 'Roofer').error || ''),
        'the error names the legal options rather than shrugging', S7);
    });

    // And the same call on the house build, where the row is not on offer. Note
    // the error is the UNKNOWN-SETTING one, not the off-list one: a withheld
    // path is not a tunable here, so it is refused the way a typo is.
    ok(!V('trade.key', 'gutters').ok,
      'the SAME legal trade is refused on the HOUSE build — a closed control with an open write path is the shape of gate that gets bypassed', S7);
    ok(/[Uu]nknown setting/.test(V('trade.key', 'gutters').error || ''),
      'and it is refused as an unknown path, not as a bad value — there is no row to have a bad value for', S7);

    ok(V('business.timeZone', 'America/Vancouver').ok, 'a listed zone saves', S7);
    ok(V('business.timeZone', 'Europe/Lisbon').ok,
      'an UNLISTED but real zone saves — the picker is a shortlist, the coercer is the boundary, and an operator in Lisbon must not be locked out', S7);
    ok(!V('business.timeZone', 'Mars/Olympus').ok, 'a zone Intl cannot use is refused', S7);
    ok(!V('business.timeZone', 'Toronto').ok, 'a bare city is refused', S7);

    // Same reasoning as the `choice` block above: these are statements about
    // the kinds the trade rows were promoted to, and only a tenant build offers
    // those rows. Unchanged assertions, qualified by the build that has them.
    asTenant(() => {
      ok(V('trade.jobMinutes', 90).ok, '90 minutes saves', S7);
      ok(!V('trade.jobMinutes', 90.5).ok,
        'a fractional booking length is REFUSED — trades.js parses its override with /^\\d{1,4}$/ and would silently discard it', S7);
      ok(!V('trade.jobMinutes', 5).ok, 'under the 15-minute floor is refused', S7);
      ok(!V('trade.jobMinutes', 1000).ok, 'over the 960-minute ceiling is refused', S7);

      ok(V('trade.vocabulary.worker', 'technician').ok, 'a normal word saves', S7);
      ok(!V('trade.vocabulary.worker', 'x'.repeat(40)).ok,
        'a word too long for a table header is refused — coerceText would have allowed it and the resolver would have thrown it away', S7);
      ok(!V('trade.vocabulary.worker', '<b>tech</b>').ok, 'markup-ish characters are refused', S7);

      // The pickers must actually have something to pick.
      for (const p of ['trade.key', 'business.timeZone']) {
        ok(settings.settingOptions(p).length > 0, `${p} offers options`, S7);
        ok(settings.settingOptions(p).every(o => typeof o.value === 'string' && typeof o.label === 'string'),
          `${p} options are {value,label} whatever spelling the seam module used`, S7);
      }
      // `closed` is the difference between the two picker kinds and it drives
      // whether a UI may offer a free-text escape hatch.
      eq(settings.manifestFor('trade.key').closed, true, 'choice is a CLOSED list', S7);
      eq(settings.manifestFor('trade.key').control, 'select', 'a choice asks for a picker', S7);
      eq(settings.manifestFor('trade.key').default, 'window-cleaning',
        'and it DEFAULTS to window cleaning — an unanswered picker must not silently re-word a workspace', S7);
    });

    // business.timeZone is offered on every build, so its options and its
    // openness are asserted here rather than under the tenant flip.
    ok(settings.settingOptions('business.timeZone').length > 0, 'business.timeZone offers options', S7);
    eq(settings.manifestFor('business.timeZone').closed, false, 'timezone is an OPEN shortlist', S7);
    // SETTINGS_SPECS is the complete manifest on BOTH builds — the offer gate
    // withholds the row, it does not amputate the contract. Unqualified on
    // purpose: if this ever needs an asTenant() wrapper, somebody gated the
    // wrong layer and the DEV guard stopped validating the trade rows.
    eq(settings.SETTINGS_SPECS.find(s => s.path === 'trade.key')?.options?.some(o => o.value === 'window-cleaning'), true,
      'the trade list still contains the house trade', S7);
    eq(settings.settingOptions('trade.key').length, 0,
      'but the HOUSE build offers no trade options — a picker with nothing to pick is what a withheld row looks like to a UI', S7);

    // ── §8. NOTHING SAVED → EVERY ROW IS ITS COMPILED DEFAULT ──────────────
    // The promise, restated as a loop over the whole manifest.
    const S8 = 'byte-identical';
    for (const row of settings.settingsManifest()) {
      ok(row.isOverridden === false, `${row.path} reports an override on an empty settings map`, S8);
      ok(row.isStale === false, `${row.path} reports stale on an empty settings map`, S8);
      eq(row.value, row.default, `${row.path} resolves to its compiled default`, S8);
      ok(row.isHouseWithheld === false,
        `${row.path} is withheld on the HOUSE build — the guard has the wrong sense`, S8);
    }

    // And the resolvers the rest of the app actually calls.
    eq(settings.hstRate(), 0.13, 'hstRate() is 13%', S8);
    eq(settings.includeHstByDefault(), true, 'includeHstByDefault() is on', S8);
    eq(settings.defaultCleanerPct(), 0.30, 'defaultCleanerPct() is 30%', S8);
    eq(settings.cleanerPct('Duk'), 0.30, "cleanerPct('Duk') is 30%", S8);
    eq(settings.cleanerPct('Me (Owner)'), settings.cleanerPct('sam'), 'the owner alias still folds onto sam', S8);
    eq(settings.staleLeadDays(), 7, 'staleLeadDays() is 7', S8);
    eq(settings.overdueMinDays(), 14, 'overdueMinDays() is 14', S8);
    eq(settings.overdueCadenceMultiplier(), 1.25, 'overdueCadenceMultiplier() is 1.25', S8);
    eq(settings.reviewUrl(), 'https://share.google/RxyGx3tFpdZOBQ', 'reviewUrl() is the compiled link', S8);
    eq(settings.catalog().map(c => c.rate).length > 0, true, 'the price book still resolves', S8);
    eq(settings.effectiveValue('business.timeZone'), 'America/Toronto',
      'business.timeZone resolves to Eastern with nothing saved', S8);
    // trade.key is not a tunable on the house build, so there is no effective
    // value to report — asking for one is asking about a row that is not on
    // offer. This assertion replaced `eq(effectiveValue('trade.key'),
    // 'window-cleaning')`, and the thing that one was really protecting — that
    // the APP still says "cleaner" and "Window Cleaning" — is not weakened by
    // the swap: the three trades.js resolvers immediately below are what the
    // components actually call, they read through rawOverride rather than the
    // manifest, and they are asserted on both builds.
    eq(settings.effectiveValue('trade.key'), undefined,
      'trade.key has no effective value on the HOUSE build — it is not a tunable here', S8);
    eq(asTenant(() => settings.effectiveValue('trade.key')), 'window-cleaning',
      'on a TENANT build trade.key resolves to window cleaning with nothing saved', S8);

    // The byte-identical loop again, for the rows only a tenant is offered.
    // Filtered to trade.* because the customer-facing business rows are
    // DELIBERATELY withheld there and §10 is where that is asserted.
    asTenant(() => {
      const tradeRows = settings.settingsManifest().filter(r => r.path.startsWith('trade.'));
      ok(tradeRows.length === 7, `a tenant is offered all seven trade rows — got ${tradeRows.length}`, S8);
      for (const row of tradeRows) {
        ok(row.isOverridden === false, `${row.path} reports an override on an empty settings map`, S8);
        ok(row.isStale === false, `${row.path} reports stale on an empty settings map`, S8);
        eq(row.value, row.default, `${row.path} resolves to its compiled default`, S8);
        ok(row.isHouseWithheld === false,
          `${row.path} is house-withheld on a TENANT build — a trade is the tenant's own answer, never the house's identity`, S8);
      }
    });

    // The seam resolvers, read through the SSR graph, agree with the manifest.
    eq(bizSsr.businessName(), HOUSE.name, 'businessName() through the live store is unchanged', S8);
    eq(bizSsr.etransferEmail(), HOUSE.etransferEmail, 'etransferEmail() through the live store is unchanged', S8);
    eq(bizSsr.timeZone(), HOUSE.timeZone, 'timeZone() through the live store is unchanged', S8);
    eq(tradesSsr.serviceTitleLabel(), 'Window Cleaning',
      'serviceTitleLabel() — the string store.svelte.js WRITES INTO Firestore rows — is unchanged with the reader installed', S8);
    eq(tradesSsr.workerNoun(), 'cleaner', 'workerNoun() is unchanged with the reader installed', S8);
    eq(tradesSsr.defaultJobMinutes(), 120, 'defaultJobMinutes() is unchanged with the reader installed', S8);

    // ── §9. The honesty report ─────────────────────────────────────────────
    const S9 = 'pending';
    const pending = settings.pendingSettings().map(p => p.path);
    eq(pending, ['business.timeZone'],
      'exactly one row saves-but-is-unread today, and it says so — see the routing instruction on timeZone()', S9);
    ok(settings.manifestFor('business.timeZone').pending,
      'the pending reason rides on the spec so a UI can print it under the field', S9);
    eq(settings.manifestFor('trade.key'), null,
      'trade.key is withheld on the HOUSE build, so there is no row for pendingSettings() to have an opinion about', S9);
    ok(asTenant(() => settings.manifestFor('trade.key').pending) === null,
      'on a TENANT build the trade rows are NOT pending — this module installs their reader', S9);
    eq(asTenant(() => settings.pendingSettings().map(p => p.path)), ['business.timeZone'],
      'and a tenant\'s honesty report is the same one row — offering the trade picker did not add a saves-but-unread row', S9);

    // ── §10. THE SETTINGS SCREEN ITSELF MUST NOT LEAK ──────────────────────
    // routes/Settings.svelte prints `Default {formatSettingValue(spec,
    // spec.default)}` under every field and quotes the resolved phone in its
    // validation hint. Both read straight out of this manifest, so both are
    // this module's problem — a tenant looking at "Default
    // collingwoodwindows@gmail.com" would reasonably conclude that IS where
    // their customers should send money.
    const S10 = 'settings-screen';
    bizSsr.installBusinessResolvers({ houseBuild: () => false });
    try {
      const rows = settings.settingsManifest();
      const row = (p) => rows.find(r => r.path === p);

      eq(row('business.etransferEmail').default, '',
        "a tenant's settings screen shows NO default e-transfer address", S10);
      eq(row('business.etransferEmail').compiledDefault, HOUSE.etransferEmail,
        'the compiled value is still reachable for anything that genuinely wants it', S10);
      eq(row('business.etransferEmail').value, '', 'and the effective value is blank', S10);
      ok(row('business.etransferEmail').isHouseWithheld,
        'the row says WHY it is blank, so the UI can prompt instead of printing a dash', S10);
      eq(row('business.businessNumber').default, '', 'no default CRA number', S10);
      eq(row('business.phoneE164').default, '', 'no default phone', S10);
      eq(row('business.name').default, '', 'no default business name', S10);

      // ── THE ROW THAT WAS NOT GUARDED, AND IS THE WORST KIND OF UNGUARDED ──
      // `business.reviewUrl` sits in CORE_SPECS, not in the promoted block
      // where `houseOnly` is derived from CUSTOMER_FACING_KEYS — so it slipped
      // the guard entirely and served a tenant a live link to Collingwood
      // Window Cleaning's Google Business profile. The failure is not
      // embarrassment: the tenant's happy customer leaves five stars on
      // ANOTHER COMPANY'S listing and there is no way to move a Google review.
      eq(row('business.reviewUrl').default, '',
        "a tenant's settings screen shows NO default Google review link", S10);
      eq(row('business.reviewUrl').value, '', 'and the effective value is blank', S10);
      ok(row('business.reviewUrl').isHouseWithheld,
        'the row says WHY it is blank, so onboarding can ask for their link instead of printing a dash', S10);
      eq(row('business.reviewUrl').compiledDefault, HOUSE_REVIEW_URL,
        'the compiled link is still reachable for anything that genuinely wants it', S10);
      eq(settings.reviewUrl(), '',
        'and the RESOLVER blanks too — main.js installs this one into business.js, so the whole review chain (invoice ask, campaign, praise auto-reply) goes with it', S10);
      ok(!settings.reviewUrl(),
        'every consumer guards on the blank: emailTemplates drops the paragraph, InvoicePublic hides the line, smartParse trims to empty', S10);

      // Not withheld: regional and internal rows keep their shipped answer.
      eq(row('business.timeZone').default, HOUSE.timeZone, 'the time zone default survives — regional, not identity', S10);
      eq(row('business.taxLabel').default, HOUSE.taxLabel, 'the tax label default survives', S10);
      eq(row('business.city').default, HOUSE.city, 'the town default survives — internal severity, see stillOpen', S10);
      eq(row('trade.key').default, 'window-cleaning', 'the trade default survives — it is not identity', S10);
      eq(row('tax.hstRate').default, 0.13, 'core money defaults are untouched by any of this', S10);

      const hint = settings.validateSetting('business.phoneE164', 'call me').error || '';
      for (const lit of ['647', '561-9500', '6475619500']) {
        ok(!hint.includes(lit),
          `the phone validation hint quotes the house number ("${lit}") to a tenant`, S10);
      }
      ok(hint.length > 0, 'and still says something useful', S10);

      // SETTINGS_SCREEN_LEAKS, not HOUSE_LEAKS: the review link is now guarded
      // on this surface, so this scan is entitled to demand it.
      const leak = findLeak(rows.map(r => ({ d: r.default, v: r.value })), SETTINGS_SCREEN_LEAKS);
      ok(leak === null,
        `a tenant's rendered settings rows still contain the house literal "${leak}"`, S10);
    } finally {
      bizSsr.resetBusinessResolvers();
    }

    // Back on the house build, the same rows are the compiled literals again.
    const houseRows = settings.settingsManifest();
    eq(houseRows.find(r => r.path === 'business.etransferEmail')?.default, HOUSE.etransferEmail,
      "the HOUSE'S settings screen still shows the house default — the guard has one direction", S10);
    eq(houseRows.find(r => r.path === 'business.reviewUrl')?.default, HOUSE_REVIEW_URL,
      'and the house still gets its own review link — withholding is not deleting', S10);
    eq(settings.reviewUrl(), HOUSE_REVIEW_URL,
      'reviewUrl() on the house build is byte-identical to the day it shipped — this is the row Sam\'s invoices and review campaign read', S10);

    // ── §11. THE OFFER GATE ────────────────────────────────────────────────
    // Two waves each did something safe alone. One merged TRADE_SETTINGS_SPECS
    // into SETTINGS_SPECS; the other installed the trade resolvers from
    // main.js. Together they put a savable, RENDERED "Your trade" picker on
    // the live settings screen of a real company with six people on it —
    // one tap from re-wording the worker noun in six components, the service
    // title store.svelte.js WRITES INTO NEW FIRESTORE ROWS, and the default
    // booking length. Nothing had ever been written to it, so nothing had
    // moved. That is luck, and luck is not a control.
    //
    // A white-label TENANT genuinely needs the row — picking your trade is the
    // first real thing a roofer does — so the specs stay and only the OFFER is
    // withheld. This section is the contract for both directions.
    const S11 = 'offer-gate';
    const TRADE_PATHS = [
      'trade.key',
      'trade.vocabulary.worker',
      'trade.vocabulary.workerPlural',
      'trade.vocabulary.job',
      'trade.vocabulary.jobPlural',
      'trade.vocabulary.serviceTitle',
      'trade.jobMinutes'
    ];

    // ── The specs are NOT amputated. This is what makes it a gate and not a
    //    deletion, and it is why the DEV guard still validates all seven rows.
    for (const p of TRADE_PATHS) {
      ok(settings.SETTINGS_SPECS.some(s => s.path === p),
        `${p} is still in SETTINGS_SPECS on the house build — the manifest is the complete contract`, S11);
    }

    // ── HOUSE: not offered.
    const housePaths = settings.settingsManifest().map(r => r.path);
    for (const p of TRADE_PATHS) {
      ok(!housePaths.includes(p), `${p} is NOT offered on the house build`, S11);
      eq(settings.manifestFor(p), null, `manifestFor(${p}) is null on the house build`, S11);
      ok(!settings.validateSetting(p, 'gutters').ok, `${p} cannot be validated on the house build`, S11);
      ok(!settings.isOverridden(p), `${p} reports no override on the house build`, S11);
      eq(settings.effectiveValue(p), undefined, `${p} has no effective value on the house build`, S11);
      eq(settings.settingOptions(p).length, 0, `${p} offers no options on the house build`, S11);
    }
    eq(settings.withheldSettings().map(w => w.path).sort(), [...TRADE_PATHS].sort(),
      'withheldSettings() names exactly what is being withheld — a row that vanishes silently is indistinguishable from one somebody deleted by accident', S11);
    ok(settings.withheldSettings().every(w => w.reason && w.label),
      'and each one carries a label and a reason, not just a path', S11);

    // ── saveSetting() and resetSetting() are the WRITE path, and they must
    //    refuse before they ever reach requireOwner() or patchData().
    for (const fn of ['saveSetting', 'resetSetting']) {
      let threw = null;
      try {
        await settings[fn]('trade.key', 'gutters');
      } catch (e) { threw = e; }
      ok(threw !== null, `${fn}('trade.key') THROWS on the house build`, S11);
      ok(/[Uu]nknown setting/.test(threw?.message || ''),
        `${fn}('trade.key') refuses it as an unknown path — a stale settings link or a console call cannot save a trade here`, S11);
    }

    // ── THE ONE THAT MATTERS MOST. A value that somehow EXISTS in the
    //    document — hand-edited, restored from a backup, left by a migration —
    //    must still not re-word the house's app. Unwritable is not enough;
    //    unwritable AND unread is the version that does not depend on nobody
    //    trying. trades.js reads its override through settings.rawOverride().
    store.settings = { trade: { key: 'gutters', vocabulary: { worker: 'technician' } } };
    eq(settings.rawOverride('trade.key'), undefined,
      'a planted trade.key reads as unset on the house build', S11);
    eq(settings.rawOverride('trade.vocabulary.worker'), undefined,
      'so does a planted vocabulary word', S11);
    eq(tradesSsr.tradeKey(), 'window-cleaning',
      'and trades.js STILL says window cleaning — a value in the document cannot re-word Sam\'s app', S11);
    eq(tradesSsr.workerNoun(), 'cleaner', "workerNoun() is still 'cleaner' with a trade planted in the document", S11);
    eq(tradesSsr.serviceTitleLabel(), 'Window Cleaning',
      'serviceTitleLabel() — the string WRITTEN INTO new Firestore rows — is still Window Cleaning', S11);
    eq(tradesSsr.defaultJobMinutes(), 120, 'defaultJobMinutes() is still 120', S11);
    // The same planted document on a TENANT build DOES take effect — otherwise
    // the gate is not a gate, it is a broken feature that happens to be safe.
    eq(asTenant(() => settings.rawOverride('trade.key')), 'gutters',
      'the same planted value IS readable on a tenant build', S11);
    eq(asTenant(() => tradesSsr.tradeKey()), 'gutters',
      'and a tenant\'s trade actually resolves — the withholding is per build, not a dead feature', S11);
    ok(asTenant(() => tradesSsr.workerNoun()) !== 'cleaner',
      "and it re-words that tenant's app, which is the entire point of the row", S11);
    store.settings = {};

    // ── TENANT: offered, closed, defaulted, live.
    asTenant(() => {
      const tenantPaths = settings.settingsManifest().map(r => r.path);
      for (const p of TRADE_PATHS) {
        ok(tenantPaths.includes(p), `${p} IS offered on a tenant build`, S11);
        ok(settings.manifestFor(p) !== null, `manifestFor(${p}) resolves on a tenant build`, S11);
      }
      eq(settings.withheldSettings().length, 0, 'a tenant build withholds nothing', S11);
      const key = settings.manifestFor('trade.key');
      eq(key.kind, 'choice', 'the tenant trade row is a `choice`', S11);
      eq(key.control, 'select', 'which asks for a select, not a text box', S11);
      eq(key.closed, true, 'and the list is CLOSED — an off-list trade cannot reach the document', S11);
      eq(key.default, 'window-cleaning', 'it defaults to window cleaning', S11);
      eq(key.pending, null, 'it is NOT marked pending — the reader is installed, so a save takes effect', S11);
      // `value` is state, and state lives on the rendered row, not on the spec.
      eq(settings.settingsManifest().find(r => r.path === 'trade.key')?.value, 'window-cleaning',
        'and the rendered row resolves to it with nothing saved', S11);
      ok(key.options.length >= 2, 'and there is more than one trade to pick', S11);
      ok(settings.validateSetting('trade.key', 'gutters').ok, 'a tenant CAN save a trade', S11);

      // THE TWO ROW LISTS, side by side. This is the assertion the whole
      // section exists to make: a tenant's screen is the house's screen plus
      // the trade block, and nothing else moved.
      const extra = tenantPaths.filter(p => !housePaths.includes(p));
      const missing = housePaths.filter(p => !tenantPaths.includes(p));
      eq(extra.sort(), [...TRADE_PATHS].sort(),
        'a tenant settings screen is the house screen PLUS exactly the seven trade rows', S11);
      eq(missing, [], 'and a tenant is offered every row the house is offered — the gate runs one way only', S11);
    });
  } finally {
    await server.close();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
await manifestSuite();

console.log('');
console.log('settings-identity — ' + [...sections].sort().join(', '));
if (failures.length) {
  console.log('');
  for (const f of failures) console.log('  ✗ ' + f);
  console.log('');
  console.log(`FAILED — ${pass} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`PASSED — ${pass} assertions`);
