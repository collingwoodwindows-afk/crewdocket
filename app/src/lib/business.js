// CWC Pro v2 — the business profile.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHY THIS EXISTS
// ═══════════════════════════════════════════════════════════════════════════
// The owner wants to sell this app to other window-cleaning operators. Today
// he cannot, because *who the business is* is compiled into the source in
// roughly forty places: the trading name is typed into eleven message
// templates, the letterhead is copy-pasted into three public document
// components, the e-transfer address is hard-coded in five, the weather strip
// is pinned to Collingwood's latitude, and the business number is a string
// literal in each of the three PDFs a customer ever sees.
//
// This module is the SEAM. It is the one place that answers "who is this
// business", reading the owner's saved settings first and falling back to
// today's literals so nothing changes for the current business.
//
// It edits no consumer ITSELF — wiring happens one surface at a time, each one
// verified against a real rendered document, because these strings are on the
// things customers use to decide where to send money. Most surfaces are now
// wired; the CONSUMER MAP at the bottom marks which. TREAT THAT MAP AS
// SUSPECT: it is a comment, it cannot fail CI, and it has already gone stale
// in the expensive direction once (listing wired files as unwired, so the next
// engineer redoes finished work and misses the open ones). The durable answer
// is the identity test described in docs/crewdocket-rollout.md §4 SCOPE C —
// grep the tree for the compiled literal set and fail on any hit outside this
// file. Until that exists, verify by grep, not by reading the map.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHAT THIS IS NOT
// ═══════════════════════════════════════════════════════════════════════════
// NOT infrastructure. The Firebase project id, the Cloud Functions region and
// base URL, the Twilio account SID and auth token, the Stripe keys — none of
// them live here. They are build-and-deploy configuration, they are secrets,
// and a second operator running on this codebase needs their own PROJECT, not
// their own settings row. Putting a project id in a Firestore document that
// only exists inside that project is circular. See docs/multi-tenant.md.
//
// NOT the tax rate. `hstRate()` already lives in settings.svelte.js with a
// manifest entry, a retro-shift warning and a validation range. Taking a second
// copy of a number that multiplies every invoice would be exactly the kind of
// duplication this module exists to end. What lives here is the tax *label*
// ("HST") and the *registration number*, which are identity, not math.
//
// NOT the crew roster or the pay rates. Those are settings.svelte.js's
// (`pay.cleanerPct.*`, `pay.salesPct.*`, `pay.contractorOwnerPct.*`) and the
// Firebase Auth user list's. A crew member is a person the business employs,
// not a fact about the business.
//
// NOT THE WORKSPACE. `workspace.svelte.js` is the sibling seam and the split
// between them is worth holding on to:
//
//   business.js   WHO THE OPERATOR IS, as their customers see them — name,
//                 phone, letterhead, e-transfer address, tax number. Almost
//                 every field here ends up on a document a homeowner reads.
//   workspace     WHICH ACCOUNT THIS IS, as the platform sees it — the tenant
//                 id, the creation date, the plan/trial state — and WHAT THIS
//                 CREW CALLS THINGS: the trade (window cleaning, landscaping,
//                 HVAC…) and the vocabulary that follows from it. No customer
//                 ever sees one of those.
//
// TRADE LIVES THERE, NOT HERE. It is tempting to add `trade` beside `city` and
// `taxLabel`, and it would be wrong: a trade is not printed on an invoice, it
// selects the WORDS the operator's own screens use ("jobs" vs "visits" vs
// "calls") and the services their price book starts with. Put it in this file
// and every consumer of the vocabulary would have to import the customer-facing
// identity module to get at it. Use `trade()` / `vocab()` / `tradeLabel()` from
// workspace.svelte.js.
//
// The dependency runs ONE WAY: workspace reads the operator's name through an
// installed `businessName` reader (pushed in by main.js, same as everything
// else here), so it never imports this file. Do not import workspace from here
// either — both are leaves, and a leaf importing a leaf is how the next ESM
// cycle starts.
//
// ═══════════════════════════════════════════════════════════════════════════
// IMPORT DIRECTION — READ BEFORE ADDING AN IMPORT
// ═══════════════════════════════════════════════════════════════════════════
// This module is a LEAF, like pay.js and catalog.js: it imports format.js and
// env.js, both of which are themselves dependency-free, so this file stays a
// leaf and the graph stays acyclic. (env.js arrived for ONE reason — see WHOSE
// BUILD IS THIS below. It is already on the customer-facing public chunk via
// firestore.js, so it costs that chunk nothing.) It must NEVER import
// settings.svelte.js — settings
// statically imports store.svelte.js, and this module renders on the
// customer-facing public chunk (PublicApp → InvoicePublic/QuotePublic →
// letterhead()), so that one edge would drag the entire admin data layer into
// the page an unauthenticated customer downloads. The owner's settings arrive
// through installBusinessResolvers() below, pushed in by main.js at admin
// boot — the same composition-root pattern pay and catalog use, for the same
// ESM-cycle reason documented there. Keep it that way:
//
//   • NEVER let pay.js, format.js, catalog.js or store.svelte.js import this
//     module. store.svelte.js evaluates `invoiceTotals` and `SALES_PCT` at
//     module-eval time, so store → business → … → store is a real ESM cycle
//     with a temporal dead zone. It throws at boot. This is the same trap
//     documented at the top of settings.svelte.js; it has not moved.
//   • COMPONENTS call these resolvers directly. They read `store.settings`,
//     which is `$state`, so a `$derived` that calls `businessName()` re-runs
//     the instant the owner saves a new name.
//   • PURE HELPERS take the value as an argument. `emailTemplates.js` should
//     grow a `{ biz }` parameter, not an import of this file.
//
// ═══════════════════════════════════════════════════════════════════════════
// STORAGE SHAPE
// ═══════════════════════════════════════════════════════════════════════════
//   cwc/data → settings.business: {
//     name, legalName, shortName, tagline,
//     ownerName, ownerFirstName, signoff,
//     phone, phoneE164, email, etransferEmail, website, smsFromNumber,
//     city, region, regionCode, country, serviceArea, latitude, longitude,
//     businessNumber, taxLabel, currency, locale, timeZone,
//     reviewUrl                       ← already a manifest entry, already live
//   }
//
// SPARSE BY DESIGN, exactly like the rest of the settings map: a key exists
// only where the owner deliberately set one, and every resolver below falls
// through to the compiled literal when it is missing OR malformed. A corrupt
// settings value can never do worse than leave the app on today's behaviour.
//
// `settings.business.name` and `settings.business.reviewUrl` ALREADY EXIST in
// production — `reviewUrl` as a full SETTINGS_SPECS manifest entry, `name` as
// the AUX_SPECS row in routes/Settings.svelte. Both resolve through here to the
// same stored paths, so this module inherits whatever the owner already typed.

import { coerceText, coerceUrl, REVIEW_URL } from './format.js';
// ONE symbol, for ONE question: is this build pointed at the house's Firebase
// project, or somebody else's? See WHOSE BUILD IS THIS. env.js imports nothing,
// so this edge cannot start a cycle.
import { FB_CONFIG } from './env.js';

// ─── The settings feed — installed, not imported ────────────────────────────
// main.js (the composition root) pushes the two settings readers in at admin
// boot, exactly as it does for pay.js and catalog.js. FUNCTIONS, NOT VALUES:
// both read `store.settings` ($state) at call time, so a $derived that calls
// businessName() re-runs the moment the owner saves.
//
// UNINSTALLED — the customer-facing public chunk, or a settings chunk that
// failed to load — every resolver falls through to the compiled literals
// below. For the public page that is not a downgrade: the customer is
// unauthenticated and cwc/data requires auth, so the store-fed overrides were
// ALWAYS empty there; the page has rendered compiled literals since day one.
let _rawOverride = null;
let _reviewUrl = null;
let _houseBuild = null;

/**
 * Wired by main.js installOwnerSettings() before the admin app mounts.
 *
 * `houseBuild` is OPTIONAL and main.js does not pass it. It exists so a test —
 * or a future control plane that knows more than the build config does — can
 * answer "whose build is this" explicitly. Unpassed, isHouseBuild() falls back
 * to the project-id comparison, which is what every real build uses.
 */
export function installBusinessResolvers({ rawOverride, reviewUrl, houseBuild } = {}) {
  if (typeof rawOverride === 'function') _rawOverride = rawOverride;
  if (typeof reviewUrl === 'function')   _reviewUrl   = reviewUrl;
  if (typeof houseBuild === 'function')  _houseBuild  = houseBuild;
}

/** Drop every installed reader. TEST SUPPORT — nothing in the app calls it.
 *  Same contract as trades.js resetTradeResolvers(). */
export function resetBusinessResolvers() {
  _rawOverride = null;
  _reviewUrl = null;
  _houseBuild = null;
}

/** DEV visibility — same contract as payResolverStatus(). */
export function businessResolverStatus() {
  const missing = [];
  if (!_rawOverride) missing.push('rawOverride');
  if (!_reviewUrl)   missing.push('reviewUrl');
  return { installed: missing.length === 0, missing };
}

/** The owner's stored value at `settings.<path>`, or undefined when no
 *  settings reader is installed — which every resolver below treats exactly
 *  like an empty settings map. */
function rawOverride(path) {
  return _rawOverride ? _rawOverride(path) : undefined;
}

// ═══════════════════════════════════════════════════════════════════════════
// WHOSE BUILD IS THIS
//
// ─── THE PROBLEM THIS SOLVES, IN ONE SENTENCE ──────────────────────────────
// Every compiled default in TENANT_REQUIRED below is a REAL, LIVE business's
// real value, and `field()` served it to ANY caller whose setting was missing —
// so a second operator who never filled in their e-transfer address printed
// "E-transfer to collingwoodwindows@gmail.com is easiest" on their own invoice
// and their customer's money went to a stranger. Interac auto-deposit takes it
// without a security question. That is unrecoverable.
//
// ─── WHY THE SIGNAL IS THE PROJECT ID AND NOT THE SETTINGS ─────────────────
// The obvious detector — "has this workspace saved an identity that differs
// from the compiled one?" — is WRONG, and dangerously so. Sam changing his own
// phone number would flip such a check to "not the house", and every field he
// has never bothered to set (his CRA number, his tagline) would blank on his
// live invoices. A detector whose false-positive is "the house's own documents
// go blank" is not a safety feature.
//
// The project id has neither failure mode. env.js's entire thesis is that a
// second operator running this codebase needs their OWN Firebase project —
// their data cannot live in Sam's, because Sam's Firestore rules and Sam's
// auth guard Sam's document. So "which project is this build pointed at" is
// exactly, and only, "whose install is this", it is decided at BUILD time, and
// no runtime edit an operator makes can move it.
//
// ─── WHAT THIS CHANGES FOR SAM: NOTHING, BY CONSTRUCTION ───────────────────
// There is no `.env` file in this repo and no VITE_FB_PROJECT_ID in any build
// or deploy script, so `FB_CONFIG.projectId` takes its compiled fallback,
// which IS HOUSE_PROJECT_ID. isHouseBuild() is therefore `true` in every build
// that exists today, every guarded resolver takes the same compiled literal it
// always did, and the rendered bytes of every invoice, quote, bundle, SMS and
// email are unchanged. settings-identity.test.mjs asserts this field by field.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The Firebase project the house — Collingwood Window Cleaning — runs on.
 *
 * DUPLICATED FROM env.js's `VITE_FB_PROJECT_ID` fallback ON PURPOSE, and the
 * duplication is asserted in settings-identity.test.mjs so it cannot rot: this
 * constant answers "which project is the HOUSE", env.js's fallback answers
 * "which project does an unconfigured build point at". Today they are the same
 * string and the test says so out loud. They are not the same QUESTION, and a
 * white-label build that ships its own fallback would separate them.
 */
export const HOUSE_PROJECT_ID = 'cwc-pro-34d0f';

/**
 * True when this build is the house's own install.
 *
 * The ONLY thing that reads it is the compiled-default fallback for
 * customer-facing identity (see CUSTOMER_FACING_KEYS). It is deliberately not
 * consulted by anything else — it is not a feature flag, it is not a plan tier,
 * and it must never gate a capability.
 */
export function isHouseBuild() {
  if (_houseBuild) {
    try {
      const v = _houseBuild();
      if (typeof v === 'boolean') return v;
    } catch { /* an installed reader that throws is no reader at all */ }
  }
  return FB_CONFIG.projectId === HOUSE_PROJECT_ID;
}

// ───────────────────────────────────────────────────────────────────────────
// THE COMPILED DEFAULTS
//
// Every value below is the literal that is live in the app today, with the file
// it was lifted from. If one of these ever disagrees with its consumer, the
// consumer is right and this is stale — fix it here, then wire that consumer.
// ───────────────────────────────────────────────────────────────────────────

// ═══════════════════════════════════════════════════════════════════════════
// THE PRODUCT — the software, not the crew running it
//
// ─── WHY THIS IS A CONTRACT AND NOT A COMMENT ──────────────────────────────
// There are two names in this app and they are not interchangeable:
//
//   THE PRODUCT   is the software. Every operator who buys it runs the same
//                 one. It is a fact about US (the vendor), it never changes
//                 per tenant, and no customer of any operator should ever see
//                 it. → productName() / appName()
//   THE OPERATOR  is the crew using it. It is the trading name on the
//                 letterhead, in the SMS sign-off, on the e-transfer line. It
//                 changes for every tenant and it is the ONLY name a
//                 homeowner ever reads. → businessName()
//
// Today those two are one business, so conflating them costs nothing and
// nobody notices. With two operators the same conflation is the single most
// embarrassing bug this product can ship: a landscaper in another town sends
// an invoice with "Collingwood Window Cleaning" on it, or opens the app to
// somebody else's wordmark. The fix has to exist BEFORE the second tenant,
// not after the first complaint, because by then the invoice is already in a
// stranger's inbox.
//
// ─── THE THREE CONSUMER CLASSES ────────────────────────────────────────────
// Every string slot in the app is exactly one of these. When you wire a new
// one, decide which class it is FIRST, then take the matching resolver.
//
// CLASS P — PRODUCT SURFACES. Seen only by the operator and their crew, and
//   they name the software. Correct answer: productName() (or shortName() for
//   the operator's own wordmark, which is class O).
//   STILL LITERALS — all four are files this module cannot reach (no ESM),
//   and all four must be edited by hand in the same commit as a rename:
//     v2/index.html:52-53           <title> and apple-mobile-web-app-title
//     v2/index.html:223             the noscript message
//     v2/public/manifest.json:4     PWA name / short_name / description
//     v2/public/sw.js:323,387       the offline page
//   WIRED — these now read productName():
//     src/main.js                   the boot-failure headline + the error-
//                                   report header. Imported STATICALLY there
//                                   so the leaf shares the entry chunk's fate.
//     lib/notify.js                 OS notification titles (the spill body and
//                                   the default interrupt title)
//     lib/crewStatement.js          the crew pay statement + summary headers
//     lib/LoginScreen.svelte:55-58  the badge beside the wordmark, derived
//                                   from appName()
//     lib/Shell.svelte              the sidebar badge, derived the same way as
//                                   LoginScreen's so the two cannot drift
//
// CLASS O — OPERATOR SURFACES. Seen by the operator's CUSTOMERS. They must
//   name the crew and must never name the software. Correct answer:
//   businessName() / legalName() / shortName() / tagline() / the identity
//   tokens. The full list is the CONSUMER MAP at the bottom of this file:
//   the three public documents, the eleven message templates, the email
//   signatures, the document footers.
//
// CLASS X — FORBIDDEN. Both of these are defects, in both directions:
//     • the PRODUCT name on anything a customer receives — an invoice header,
//       an SMS body, an email subject, a share-link page title. A homeowner
//       has no idea what CrewDocket is and no reason to learn.
//       (PublicApp.svelte:211 and BundlePublic.svelte:239 already say this in
//       their own comments — the public documents deliberately set a branded
//       title so the product name never flashes in a customer's tab.)
//     • the OPERATOR name compiled into a product surface. `businessName()`
//       resolves per tenant; a literal does not. Anything in class P that
//       spells out a company name is a tenant seeing another company's.
//
// ─── WHY appName() TAKES NO SETTINGS OVERRIDE ──────────────────────────────
// Deliberate, and the one asymmetry in this file. Every other resolver here
// reads the owner's settings first. This one does not, because the product
// name is NOT an operator-adjustable fact — a tenant renaming CrewDocket
// inside their own copy is not white-labelling, it is confusion, and the first
// support call about it would be unanswerable. It is BUILD configuration, in
// the exact sense the WHAT THIS IS NOT block above uses the word: a
// white-labelled reseller build ships with a different value, everyone else
// ships with this one.
//
// The build hook below (`VITE_PRODUCT_NAME`) is that switch, and it is unset
// in every build that exists today, so productName() returns the compiled
// literal byte-for-byte.
// ═══════════════════════════════════════════════════════════════════════════

export const PRODUCT = Object.freeze({
  /**
   * THE LIVE PRODUCT NAME. Still "CWC Pro" ON PURPOSE — this is not an
   * oversight, it is the un-thrown switch. See RENAME COST below.
   */
  name: 'CWC Pro',

  /**
   * The name the product is being sold under. Declared here so every agent
   * spells it the same way and so the rename is a one-line edit rather than a
   * search-and-replace across five files.
   *
   * ─── RENAME COST — what flipping `name` to this actually costs ───────────
   * The RESOLVER is one line. The LITERALS are not: nine of the eleven class-P
   * sites above are hard-coded strings in files this module cannot reach
   * (index.html, manifest.json, sw.js, main.js's boot screen, which is
   * deliberately self-contained because it renders when app.css failed). They
   * would each need editing in the same commit, or the app says "CrewDocket"
   * in one place and "CWC Pro" in the next.
   *
   * Three consequences beyond the strings, all real:
   *   1. THE LOGIN BADGE DISAPPEARS. LoginScreen.svelte:55-58 derives the
   *      badge from the product name minus its first word — "CWC Pro" → "PRO".
   *      "CrewDocket" is one word, so the badge renders empty and the login
   *      screen loses a mark it has had since it shipped. That is a design
   *      decision, not a side effect to discover after deploying.
   *   2. THE INSTALLED PWA DOES NOT RENAME ITSELF. manifest.json's `name` is
   *      read at INSTALL time. An icon already on Sam's home screen keeps
   *      saying "CWC Pro" until the app is removed and re-added — on iOS,
   *      permanently otherwise. Every crew phone is in that state today.
   *   3. THE SERVICE WORKER'S OFFLINE PAGE is baked into sw.js, which is
   *      cache-busted by its own version bump. A rename that misses it shows
   *      the old name exactly when the app is least able to explain itself.
   *
   * WHERE THE SWITCH IS THROWN: change `name` here, edit the nine literals in
   * the same commit, bump the sw.js version, and accept (1). Not in this wave —
   * this wave makes the seam real so that when it is thrown, it is thrown once
   * and completely. Nothing reads `futureName`; it is documentation with a
   * spelling attached.
   */
  futureName: 'CrewDocket',

  /**
   * The build-time white-label hook, read defensively.
   *
   * `import.meta.env` is Vite's; it is undefined when this module is loaded by
   * a plain node test harness, which the optional chain handles. Coerced like
   * every other string in this file, so a malformed env value falls back to the
   * compiled name rather than blanking the app's title.
   *
   * UNSET IN EVERY BUILD TODAY → productName() is byte-identical to 'CWC Pro'.
   */
  envKey: 'VITE_PRODUCT_NAME'
});

// ═══════════════════════════════════════════════════════════════════════════
// THE THREE DEFAULT LAYERS
//
// `BUSINESS_DEFAULTS` used to be one flat frozen object. It still exists, and
// it still holds exactly the same values — but it is now COMPOSED from three
// layers, because "who owns this fact" is the question a second tenant makes
// expensive and a comment cannot answer:
//
//   PRODUCT_DEFAULTS   Facts about CrewDocket-the-SOFTWARE. Every tenant runs
//                      the same one. Not adjustable per tenant (a tenant
//                      renaming the product is confusion, not white-labelling
//                      — see the PRODUCT block above). Safe to compile in
//                      forever; there is no second value.
//
//   TENANT_REQUIRED    Facts about the CREW. Every tenant MUST supply their
//                      own. The compiled value below is a LIVE BUSINESS'S
//                      REAL VALUE, not a placeholder, and an unset field is
//                      therefore not "blank" — it is ANOTHER COMPANY'S
//                      identity printed on this tenant's document. Each entry
//                      states, in code, exactly what a customer SEES when the
//                      tenant skipped it. Read those strings before you touch
//                      anything in this block.
//
//   REGIONAL_DEFAULTS  Shipped conventions. Neither the product's identity nor
//                      the crew's — a tax LABEL, a currency code, a locale, a
//                      zone. Wrong in DEGREE for an out-of-region tenant (a
//                      Texas crew sees "HST" and CAD until they change it),
//                      never wrong in KIND: no money moves to the wrong place
//                      and no other company is named. That is why they are a
//                      separate layer from TENANT_REQUIRED and not a third
//                      list of hazards.
//
// ─── THE ORDERING RULE. READ THIS BEFORE EDITING A VALUE. ──────────────────
// NOT ONE COMPILED VALUE IN TENANT_REQUIRED MAY BE BLANKED, NEUTRALISED OR
// REPLACED WITH A PLACEHOLDER UNTIL THE OWNER'S REAL VALUES ARE WRITTEN INTO
// `settings.business.*` AND VERIFIED ON A RENDERED INVOICE, QUOTE, BUNDLE,
// CHASE SMS AND PAYMENT EMAIL.
//
// The resolvers below fall through to these literals whenever a setting is
// missing OR malformed. Today `settings.business` is nearly empty, so these
// literals ARE what a live customer reads. Blank `etransferEmail` first and
// the very next invoice tells a homeowner to send money to nobody; change it
// to a placeholder and it tells them to send money to `you@example.com`. The
// correct order is: write settings → render the five documents → confirm the
// resolvers are winning → only then change a default. Reversed, it is a wrong
// payment address on a live customer document, and e-transfer auto-deposit
// makes that unrecoverable.
//
// `tenantIdentityGaps()` at the bottom of this section is how a future
// onboarding screen (or the identity test) asks "which of these has this
// tenant not answered yet" without anybody re-deriving the list.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * PRODUCT LAYER — facts about the software. Shared by every tenant.
 *
 * One key today, and that is the honest size of it: everything else in this
 * file describes a crew, not a program. Kept as its own frozen object rather
 * than a comment so `PRODUCT_DEFAULTS` is greppable and so adding a second
 * product fact has an obvious home that is not beside the e-transfer address.
 */
export const PRODUCT_DEFAULTS = Object.freeze({
  /** The product's own name — NOT the operator's, and NOT a tenant setting.
   *  Mirrors PRODUCT.name so there is exactly one literal; kept as a key here
   *  because `businessProfile()` has always carried it and a consumer reading
   *  `profile.appName` must not break. See the PRODUCT block above for the
   *  contract, the consumer classes and the rename cost. */
  appName: PRODUCT.name
});

/**
 * How bad it is when a TENANT_REQUIRED field is unset, worst first. Used only
 * to order `tenantIdentityGaps()` — an onboarding checklist that asks for the
 * town before it asks where the money goes has the priority backwards.
 *
 *   money    the tenant's customer pays SOMEBODY ELSE
 *   legal    the tenant represents another party's registration as their own
 *   contact  the customer reaches the wrong company, or nobody
 *   brand    the customer is told they hired a different company
 *   internal wrong only for the crew's own screens; no customer sees it
 */
export const IDENTITY_SEVERITY = Object.freeze(['money', 'legal', 'contact', 'brand', 'internal']);

/**
 * One TENANT_REQUIRED entry.
 * @param {*} value          the compiled fallback — a REAL live value, never a placeholder
 * @param {string} severity  one of IDENTITY_SEVERITY
 * @param {string} sees      what the OPERATOR'S CUSTOMER sees when the tenant left it unset
 * @param {string|string[]|null} derivedFrom
 *        another TENANT_REQUIRED key (or keys) this field's resolver falls back
 *        to before it reaches the compiled literal. When those are set, this
 *        field is not a gap — `legalName` resolves through `name`, `signoff`
 *        through `ownerFirstName` + `name`, `serviceArea` through `city` +
 *        `region`. Recorded so the gap report cannot cry wolf.
 */
function req(value, severity, sees, derivedFrom = null) {
  return Object.freeze({ value, severity, sees, derivedFrom: Object.freeze(derivedFrom) });
}

/**
 * TENANT LAYER — facts about the crew. EVERY TENANT MUST SUPPLY THESE.
 *
 * Every `value` here is Collingwood Window Cleaning's real, current, live
 * identity. Do not blank one. See THE ORDERING RULE above.
 */
export const TENANT_REQUIRED = Object.freeze({
  // ── Identity ────────────────────────────────────────────────────────────
  /** Trading name. lib/InvoicePublic.svelte:29, QuotePublic.svelte:22,
   *  BundlePublic.svelte:36, routes/Settings.svelte:86 (AUX_SPECS default). */
  name: req('Collingwood Window Cleaning', 'brand',
    'Every invoice, quote, bundle, SMS and email names "Collingwood Window Cleaning". The customer believes they hired, and are paying, a different company in a different town.'),

  /** Registered name, used on the legal letterhead only.
   *  public/legacy/index.html:12464 (`bizName`). */
  legalName: req('Collingwood Window Cleaning Inc.', 'legal',
    'The invoice letterhead prints "Collingwood Window Cleaning Inc." as the SELLING CORPORATION. NOTE THE TRAP: this does NOT follow `name`. legalName() reads `field(\'legalName\')` first, and `field()` returns the compiled literal whenever the setting is missing — the `|| businessName()` tail only fires if that literal were itself falsy, which it is not. So a tenant who sets their trading name and stops still ships another corporation\'s registered name on their legal letterhead. It is deliberately NOT marked `derivedFrom: \'name\'` for that reason. Setting `name` is not enough; this field must be answered on its own.'),

  /** Wordmark / PWA short_name. lib/Shell.svelte:309, v2/public/manifest.json. */
  shortName: req('CWC', 'internal',
    'No customer sees this. Every crew member does, every session: the sidebar wordmark, the login mark and the crew-pay export filenames all read "CWC".'),

  /** Letterhead sub-line. InvoicePublic.svelte:30, QuotePublic.svelte:23,
   *  BundlePublic.svelte:37, ContractorBatchDrill.svelte:462. */
  tagline: req('Professional window care · Collingwood, ON', 'brand',
    'The line under the business name on every customer document reads "Professional window care · Collingwood, ON" — the wrong trade AND the wrong town, on a landscaper\'s invoice.'),

  // ── The person ──────────────────────────────────────────────────────────
  /** Full name on documents. InvoicePublic.svelte:32 and siblings (`owner`). */
  ownerName: req('Sam Cullen', 'contact',
    'The named contact on every quote and invoice is "Sam Cullen". A customer with a question asks for a person who does not work at this company.'),

  /** How he signs a text. Appears in every ChaseQueue rung, every comms
   *  template, every campaign body — "it's Sam from …", "— Sam". */
  ownerFirstName: req('Sam', 'contact',
    'Every SMS and every email signs off "— Sam", and every chase message opens "it\'s Sam from …". Derived from `ownerName` first, so this is only reachable when both are unset.',
    'ownerName'),

  /** Email sign-off default. lib/emailTemplates.js:20 (DEFAULT_SIGNOFF).
   *  NOTE: `store.emailSignature` already overrides this at runtime; this is
   *  only the fallback when the owner has not written a signature. */
  signoff: req('Sam — Collingwood Window Cleaning', 'contact',
    'The email sign-off block names another owner and another company. Two fallbacks deep: `store.emailSignature` wins first, then a signoff composed from ownerFirstName + name.',
    ['ownerFirstName', 'name']),

  // ── Contact ─────────────────────────────────────────────────────────────
  /** Display form. InvoicePublic.svelte:32 and siblings (`phone`). */
  phone: req('(647) 561-9500', 'contact',
    'The number printed on every customer document is (647) 561-9500 — another operator\'s business line.'),

  /** Dial form, drives tel: and sms: hrefs on customer documents.
   *  InvoicePublic.svelte:33-34, QuotePublic.svelte:26-27, BundlePublic:40. */
  phoneE164: req('+16475619500', 'contact',
    'THE CUSTOMER TAPS CALL AND RINGS ANOTHER COMPANY. Every tel: and sms: href on every public invoice, quote and bundle is built from this value — and a tap is a lot more likely than reading the printed digits.'),

  /** Business inbox. Also the Gmail `authuser` pin in emailTemplates.js:19,
   *  the sender-noise filter in functions/index.js:1195, and the skip-self
   *  rule in functions/gmail-bridge.gs:43. */
  email: req('collingwoodwindows@gmail.com', 'contact',
    'The printed contact address, and the reply target, is another company\'s inbox. Customer replies — including "I paid" and "cancel my booking" — are delivered to a stranger.'),

  /** Where customers e-transfer. Identical to `email` today, but a second
   *  operator will very plausibly bank somewhere other than their inbox, so
   *  it is its own field. comms.svelte.js:367-368, InvoiceDrill.svelte:276,
   *  JobDrill.svelte:69, public/legacy/index.html:12572. */
  etransferEmail: req('collingwoodwindows@gmail.com', 'money',
    'THE CUSTOMER SENDS THEIR PAYMENT TO ANOTHER COMPANY. "E-transfer to collingwoodwindows@gmail.com is easiest" prints on the invoice, in the chase SMS and in the payment email. Interac auto-deposit accepts it without a security question, so the money lands in a stranger\'s account and cannot be clawed back without their cooperation. THIS IS THE HIGHEST-SEVERITY FIELD IN THIS FILE.'),

  /** Public marketing site, bare host (no scheme) for document footers.
   *  KNOWN DIVERGENCE: the legacy invoice footer prints
   *  `collingwoodwindowcleaning.com` (src/modules/legacy-core-bundle.js:3014)
   *  while v2's TemplatesEditor placeholder and demo.js use `.ca`. `.ca` is the
   *  live marketing site (deploy.sh:10); the legacy `.com` is stale. */
  website: req('collingwoodwindowcleaning.ca', 'brand',
    'Every document footer prints collingwoodwindowcleaning.ca. A customer checking who they just paid lands on another company\'s marketing site, in another trade.'),

  /** The number customers see a text arrive FROM, and the one they reply to.
   *  DISPLAY ONLY — the authoritative value is the TWILIO_FROM_NUMBER secret
   *  read server-side in functions/index.js. Nothing in the client sends from
   *  it; this exists so a template can say "text us back at …" without a
   *  second literal. If the two ever disagree, the secret wins. */
  smsFromNumber: req('+12494995255', 'contact',
    '"Text us back at …" quotes another tenant\'s Twilio number. The customer\'s reply is routed to whoever owns that number and never reaches this crew. (Outbound sending is unaffected — the server reads TWILIO_FROM_NUMBER.)'),

  // ── Place ───────────────────────────────────────────────────────────────
  city: req('Collingwood', 'internal',
    'Map links append ", Collingwood" to a bare street address, so the crew is routed to a town they do not work in. Also the fallback half of serviceArea.'),
  region: req('Ontario', 'internal',
    'The other half of the map-link locality and of serviceArea.'),
  regionCode: req('ON', 'internal',
    'Province/state code. Reads nowhere customer-facing today; named because a tenant changing province changes tax, currency and phone formatting together.'),

  /** Appended to a bare street address before handing it to Google Maps, so
   *  "12 Main St" resolves in the right town.
   *  src/modules/address-maps-link.js:16. v2's map links do NOT do this yet
   *  (they pass the raw address) — see docs/multi-tenant.md. */
  serviceArea: req('Collingwood, Ontario', 'internal',
    'mapsUrl() qualifies a bare address with the wrong town. Derived from city + region first.',
    ['city', 'region']),

  /** Weather-strip coordinates. lib/weather.svelte.js:49 (`LAT`, `LON`).
   *  A second operator's crew gets Collingwood's forecast until this moves.
   *  Resolved as a PAIR by coordinates() — a half-applied override would put
   *  the forecast in the Atlantic. */
  latitude: req(44.5008, 'internal',
    'The crew\'s weather strip forecasts Collingwood, Ontario. No customer sees it; the crew plans whether to wash windows today on it.'),
  longitude: req(-80.2169, 'internal',
    'The other half of the forecast location. Falls back as a PAIR with latitude — never independently.'),

  // ── Legal ───────────────────────────────────────────────────────────────
  /** CRA business number on every invoice and quote footer.
   *  InvoicePublic.svelte:36, QuotePublic.svelte:29, BundlePublic.svelte:42,
   *  and four places in src/modules/legacy-core-bundle.js. */
  businessNumber: req('705581569 RC0001', 'legal',
    'Every invoice and quote footer prints "Business # 705581569 RC0001" — ANOTHER COMPANY\'S CRA registration. The tenant is representing someone else\'s tax number as their own, and their customer claims an input tax credit against a registration that never collected the tax. (Separately: RC0001 is the corporate income-tax account; CRA requires the RT GST/HST account here. That is wrong on CWC\'s own documents today — see docs/crewdocket-rollout.md §6 item 7.)')
});

/**
 * REGIONAL LAYER — shipped conventions, not identity.
 *
 * A tenant outside Ontario should change these, and until they do the app is
 * wrong in degree rather than in kind: no money is misdirected and no other
 * company is named. Kept out of TENANT_REQUIRED so the gap report stays a list
 * of things that can actually hurt a customer.
 */
export const REGIONAL_DEFAULTS = Object.freeze({
  /** ISO 3166-1 alpha-2. Drives nothing today; named because a US operator
   *  changes tax, currency and phone formatting all at once. */
  country: 'CA',
  /** What the tax LINE is called. The RATE is settings.svelte.js `hstRate()` —
   *  do not add a rate here. A BC operator wants "GST + PST", a US operator
   *  wants "Sales tax". */
  taxLabel: 'HST',
  /** ISO 4217. lib/format.js:3-13 hard-codes 'CAD' in both Intl formatters. */
  currency: 'CAD',
  /** BCP 47. Threaded through ~30 `toLocaleDateString('en-CA', …)` calls. */
  locale: 'en-CA',
  /** IANA zone. Nothing reads it today — the app runs on the browser's local
   *  zone, which is correct for a single-region operator and quietly wrong the
   *  first time an owner and a crew member are in different zones. */
  timeZone: 'America/Toronto'
});

/**
 * The flat map every resolver below still reads, composed from the three
 * layers. Same keys and same values as the single object this replaced —
 * `field()`, `spec()` and `coordinates()` are untouched by the split.
 */
export const BUSINESS_DEFAULTS = Object.freeze({
  ...PRODUCT_DEFAULTS,
  ...Object.fromEntries(Object.entries(TENANT_REQUIRED).map(([k, e]) => [k, e.value])),
  ...REGIONAL_DEFAULTS
});

/**
 * Which TENANT_REQUIRED fields this tenant has NOT answered — worst first.
 *
 * NOT WIRED TO ANY SCREEN YET, deliberately: it is the machine-readable form of
 * the danger, so an onboarding checklist, a pre-send guard or an identity test
 * can ask the question without re-deriving the list from comments. Reads
 * `store.settings` through `rawOverride`, so it is safe inside a `$derived`.
 *
 * A field whose resolver derives from another field is NOT reported once that
 * source is answered — `signoff` follows `ownerFirstName` + `name`,
 * `serviceArea` follows `city` + `region`. Derivation is TRANSITIVE and
 * resolved as such: `signoff` is satisfied by `ownerName` alone, because
 * `ownerFirstName` is itself derived from it. `legalName` looks like it should
 * be on this list and is not — see its entry for why.
 *
 * With no settings reader installed (the customer-facing public chunk) every
 * field comes back as a gap. That is accurate, not a bug: that page has always
 * rendered compiled literals, and this function is never called there.
 *
 * @returns {ReadonlyArray<{key:string, severity:string, sees:string, compiled:*}>}
 */
export function tenantIdentityGaps() {
  const isSet = (key) => {
    const raw = rawOverride(`business.${key}`);
    if (raw === undefined || raw === null) return false;
    return typeof raw === 'string' ? raw.trim() !== '' : true;
  };
  // Transitive: `signoff` derives from `ownerFirstName`, which derives from
  // `ownerName`. An operator who typed their full name has answered all three,
  // and a checklist that still nags for two of them is a checklist people
  // learn to ignore. `seen` guards a derivedFrom cycle a future edit could
  // introduce — a cycle degrades to "unanswered", never to a hang.
  const answered = (key, seen = new Set()) => {
    if (isSet(key)) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    const src = TENANT_REQUIRED[key]?.derivedFrom;
    const sources = src == null ? [] : (Array.isArray(src) ? src : [src]);
    return sources.length > 0 && sources.every((s) => answered(s, seen));
  };
  const out = [];
  for (const [key, entry] of Object.entries(TENANT_REQUIRED)) {
    if (answered(key)) continue;
    out.push(Object.freeze({
      key,
      severity: entry.severity,
      sees: entry.sees,
      compiled: entry.value
    }));
  }
  out.sort((a, b) => IDENTITY_SEVERITY.indexOf(a.severity) - IDENTITY_SEVERITY.indexOf(b.severity));
  return Object.freeze(out);
}

// ───────────────────────────────────────────────────────────────────────────
// COERCION
//
// Same contract as settings.svelte.js: a value that is missing, the wrong
// type, or malformed returns null, and the caller substitutes the compiled
// default. `coerceText` and `coerceUrl` are imported from format.js — the one
// dependency-free home, which settings.svelte.js re-exports too — so the two
// modules can never disagree about what a valid string is.
// ───────────────────────────────────────────────────────────────────────────

/**
 * E.164: a leading `+`, a non-zero country digit, 8–15 digits total.
 *
 * Tolerant on input, strict on output — spaces, dashes, brackets and a leading
 * `1-` are all stripped before validation, because an owner typing a phone
 * number into a settings box types it the way he says it, not the way a
 * telephony API wants it. `tel:` and `sms:` hrefs are built from the RESULT, so
 * anything that fails here falls back to the compiled number rather than
 * producing a link that silently dials nothing.
 */
export function coercePhoneE164(v) {
  if (v == null || typeof v === 'object') return null;
  let s = String(v).trim().replace(/[\s()\-.]/g, '');
  if (!s) return null;
  if (s.startsWith('00')) s = '+' + s.slice(2);
  // A bare 10-digit string is a NANP local number; assume +1. Deliberately
  // narrow — this app's whole customer book is +1, and guessing a country code
  // for anything else would be worse than refusing.
  if (/^\d{10}$/.test(s)) s = '+1' + s;
  else if (/^1\d{10}$/.test(s)) s = '+' + s;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

/**
 * A single deliverable-looking address. Not RFC 5322 — that grammar accepts
 * things no mail server will. One `@`, no whitespace, a dot in the domain, and
 * a length real mailboxes stay under.
 */
export function coerceEmail(v) {
  const s = coerceText(v);
  if (!s || s.length > 254) return null;
  return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(s) ? s.toLowerCase() : null;
}

/**
 * A bare host for a document footer: scheme and trailing slash stripped, so
 * both `https://example.ca/` and `example.ca` store and print identically.
 * Returns null for anything that is not plausibly a hostname.
 */
export function coerceHost(v) {
  const s = coerceText(v);
  if (!s) return null;
  const host = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/.*$/, '').trim();
  if (!host || host.length > 253) return null;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host)
    ? host.toLowerCase()
    : null;
}

/** Latitude in degrees, -90..90, 6dp (≈11 cm — far past what a forecast needs). */
export function coerceLatitude(v) {
  return coerceDegrees(v, 90);
}

/** Longitude in degrees, -180..180, 6dp. */
export function coerceLongitude(v) {
  return coerceDegrees(v, 180);
}

function coerceDegrees(v, limit) {
  let n;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && /^-?(\d+\.?\d*|\.\d+)$/.test(v.trim())) n = Number(v.trim());
  else return null;
  if (!Number.isFinite(n) || n < -limit || n > limit) return null;
  return Math.round(n * 1e6) / 1e6;
}

/**
 * A short code (currency, region, country). Uppercased, letters only, 2–3
 * characters — deliberately narrow so a typo lands on the default rather than
 * on an Intl constructor, which THROWS on an unknown currency code and would
 * take down every money figure on the screen at once.
 */
export function coerceCode(v, { min = 2, max = 3 } = {}) {
  const s = coerceText(v);
  if (!s) return null;
  const t = s.toUpperCase();
  return new RegExp(`^[A-Z]{${min},${max}}$`).test(t) ? t : null;
}

/**
 * A BCP 47 language tag, validated by asking Intl whether it can use it.
 * Same reasoning as coerceCode: `Intl.NumberFormat` throws a RangeError on a
 * malformed tag, and the throw would happen inside a `$derived` painting money.
 */
export function coerceLocale(v) {
  const s = coerceText(v);
  if (!s || !/^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})*$/.test(s)) return null;
  try {
    return Intl.NumberFormat.supportedLocalesOf([s]).length ? s : null;
  } catch { return null; }
}

/** An IANA time-zone name, validated the same way. */
export function coerceTimeZone(v) {
  const s = coerceText(v);
  if (!s || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2}$/.test(s)) return null;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: s });
    return s;
  } catch { return null; }
}

/**
 * The zones a picker OFFERS. Not the zones it ACCEPTS.
 *
 * That distinction is the whole reason `timeZone` is its own SETTING_KIND and
 * not a plain `choice`: a `choice` is a CLOSED list and rejects anything off it,
 * which would mean an operator in a zone nobody thought to type here could not
 * set their own timezone at all. The real boundary is `coerceTimeZone()` — "a
 * zone this browser's Intl can actually use" — and that is exactly what the
 * settings layer validates against, so what the settings screen accepts and
 * what `timeZone()` accepts are the SAME SET. A shortlist plus an escape hatch;
 * never a shortlist that quietly is the rule.
 *
 * Ordered north-America-first because that is where every operator this product
 * has met so far works, with the offsets spelled out because "America/Regina"
 * means nothing to somebody who just wants to say "Saskatchewan".
 */
export const TIME_ZONE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'America/St_Johns',   label: 'Newfoundland — St. John’s' }),
  Object.freeze({ value: 'America/Halifax',    label: 'Atlantic — Halifax, Moncton' }),
  Object.freeze({ value: 'America/Toronto',    label: 'Eastern — Toronto, Ottawa, New York' }),
  Object.freeze({ value: 'America/Winnipeg',   label: 'Central — Winnipeg, Chicago' }),
  Object.freeze({ value: 'America/Regina',     label: 'Saskatchewan — Regina (no daylight saving)' }),
  Object.freeze({ value: 'America/Edmonton',   label: 'Mountain — Calgary, Edmonton, Denver' }),
  Object.freeze({ value: 'America/Phoenix',    label: 'Arizona — Phoenix (no daylight saving)' }),
  Object.freeze({ value: 'America/Vancouver',  label: 'Pacific — Vancouver, Seattle, Los Angeles' }),
  Object.freeze({ value: 'America/Anchorage',  label: 'Alaska — Anchorage' }),
  Object.freeze({ value: 'Pacific/Honolulu',   label: 'Hawaii — Honolulu' }),
  Object.freeze({ value: 'Europe/London',      label: 'United Kingdom — London' }),
  Object.freeze({ value: 'Europe/Dublin',      label: 'Ireland — Dublin' }),
  Object.freeze({ value: 'Australia/Sydney',   label: 'Australia — Sydney' }),
  Object.freeze({ value: 'Pacific/Auckland',   label: 'New Zealand — Auckland' })
]);

/**
 * Multi-line text (a signature, a payment instruction). Unlike `coerceText`
 * this KEEPS newlines — a sign-off is three lines by design — but still caps
 * length and normalises CRLF so a Windows paste does not double-space.
 */
export function coerceBlock(v, max = 400) {
  if (v == null || typeof v === 'object') return null;
  const s = String(v).replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!s || s.length > max) return null;
  return s;
}

// ───────────────────────────────────────────────────────────────────────────
// The read-through helper
// ───────────────────────────────────────────────────────────────────────────

/**
 * Resolve one field: the owner's stored value when present AND valid,
 * otherwise the compiled default.
 *
 * Reads `store.settings` (via rawOverride), which is `$state` — so calling any
 * resolver below inside a `$derived` re-runs it the moment the owner saves.
 *
 * FOR NON-CUSTOMER-FACING FIELDS ONLY. Anything a homeowner reads goes through
 * `customerFacingField()` instead — see the block under it.
 */
function field(key, coerce) {
  const raw = rawOverride(`business.${key}`);
  if (raw === undefined || raw === null) return BUSINESS_DEFAULTS[key];
  const v = coerce(raw);
  return v == null ? BUSINESS_DEFAULTS[key] : v;
}

/**
 * The severities whose compiled default is ANOTHER COMPANY'S value on a
 * customer-facing document. `internal` is excluded deliberately: a tenant whose
 * crew sees Collingwood's weather or a ", Collingwood" map suffix is
 * inconvenienced; no customer reads it and no money moves.
 */
export const CUSTOMER_FACING_SEVERITIES = Object.freeze(['money', 'legal', 'contact', 'brand']);

/**
 * Exactly which TENANT_REQUIRED fields are customer-facing, derived from the
 * severities already declared on each entry. Derived rather than hand-listed so
 * a field added to TENANT_REQUIRED with a customer-facing severity is protected
 * the moment it is added, instead of the moment someone remembers a second list.
 */
export const CUSTOMER_FACING_KEYS = Object.freeze(
  Object.keys(TENANT_REQUIRED)
    .filter((k) => CUSTOMER_FACING_SEVERITIES.includes(TENANT_REQUIRED[k].severity))
);

// ═══════════════════════════════════════════════════════════════════════════
// THE FALLBACK THAT IS NOT ALLOWED TO HAPPEN
//
// `field()` above answers a missing setting with the compiled literal. For
// `city` that is a convenience. For `etransferEmail` it is a stranger's bank
// account printed on a stranger's invoice, and for `businessNumber` it is one
// company representing another company's CRA registration as its own.
//
// So customer-facing identity resolves through here instead, and the compiled
// literal is available to ONE install: the house's. Everyone else gets '' —
// an EMPTY STATE, which every composed read below already handles cleanly and
// deliberately:
//
//   paymentLine()     drops to "Cash or cheque work — reply here and I'll send
//                     payment details." No address is invented.
//   documentFooter()  drops whichever half is unset; no dangling "Business # ".
//   telHref/smsHref   return '', so no tap dials the wrong company.
//   identity()        OMITS an empty token, so `{etransfer}` survives visibly
//                     into the message body — a bug the OPERATOR can see and
//                     fix, rather than one only their customer notices.
//   letterhead()      returns blanks the document renders as blanks.
//
// A BLANK IS NOT A GOOD ANSWER. It is the least-bad one, and it is strictly
// better than the alternative on every axis that matters: a blank costs the
// tenant a moment of embarrassment they can fix in Settings; the compiled
// literal costs their customer a payment that cannot be recovered. The GOOD
// answer is onboarding refusing to let a workspace send anything until
// `identityBlockers()` is empty — which is exactly why that function exists
// and returns the machine-readable list.
// ═══════════════════════════════════════════════════════════════════════════

function customerFacingField(key, coerce) {
  const raw = rawOverride(`business.${key}`);
  if (raw !== undefined && raw !== null) {
    const v = coerce(raw);
    if (v != null) return v;
  }
  // A MALFORMED override lands here too, and lands on '' rather than on the
  // house value. That is the same rule stated the other way round: the only
  // install allowed to print these literals is the one they describe.
  return isHouseBuild() ? BUSINESS_DEFAULTS[key] : '';
}

// ───────────────────────────────────────────────────────────────────────────
// RESOLVERS
//
// One per field. With an empty settings map every one returns exactly the
// literal the app ships with today.
// ───────────────────────────────────────────────────────────────────────────

/** Trading name — what a customer calls the business. */
export function businessName()    { return customerFacingField('name', coerceText); }
/** Registered name for the legal letterhead. Falls back to the trading name. */
export function legalName()       { return customerFacingField('legalName', coerceText) || businessName(); }
/**
 * Wordmark / initials. INTERNAL — the crew's own chrome, never a customer.
 *
 * THREE STEPS, most specific first, and the order is the whole point:
 *
 *   1. what the operator set             — their own initials, always wins
 *   2. initials derived from their name  — "Northside Exteriors" → "NE"
 *   3. the PRODUCT name                  — "CrewDocket" on a CrewDocket build
 *
 * Step 3 used to be the compiled literal, and the old comment here called a
 * tenant seeing "CWC" in their own sidebar "a wart". It is worse than that on
 * the LOGIN screen: sign-in happens before any tenant is known, so every
 * tenant field is empty by design and the wordmark was the ONLY identity on
 * screen — which meant a CrewDocket build greeted every stranger with another
 * company's initials. The product name needs no database, which is exactly
 * what a pre-auth screen has.
 *
 * A HOUSE build is unchanged: `field()` returns the compiled 'CWC' at step 1,
 * so Sam's crew sees what they have always seen.
 */
export function shortName() {
  // rawOverride, NOT field(). `field()` falls back to BUSINESS_DEFAULTS, which
  // is the compiled 'CWC' — so asking it "did the operator set one?" always
  // answers yes and steps 2 and 3 below could never run. That is exactly the
  // bug this function was rewritten to fix, so the distinction is load-bearing.
  const raw = rawOverride('business.shortName');
  const set = (raw === undefined || raw === null) ? null : coerceText(raw);
  if (set) return set;

  // Initials from the trading name. Skip the words that carry no identity —
  // "The Blue Mountains Window Co." should read "BMW", not "TBMWC".
  const SKIP = new Set(['the', 'and', 'of', 'co', 'company', 'inc', 'ltd', 'llc', 'corp', 'group']);
  const biz = businessName();
  if (biz) {
    const initials = String(biz)
      .split(/[\s\-&/]+/)
      .filter(Boolean)
      .filter(w => !SKIP.has(w.replace(/[^a-z]/gi, '').toLowerCase()))
      .map(w => w[0])
      .filter(c => /[a-z0-9]/i.test(c))
      .join('')
      .toUpperCase()
      .slice(0, 4);
    if (initials) return initials;
  }

  // No tenant yet — say what the SOFTWARE is. This is the pre-auth answer.
  // On a house build `productName()` is 'CWC Pro', whose first word is the
  // compiled 'CWC', so Sam's crew sees exactly what they always have.
  const product = String(productName() || '').trim();
  return product.split(/\s+/)[0] || BUSINESS_DEFAULTS.shortName;
}
/**
 * THE PRODUCT NAME — the software, never the operator. Class P only.
 *
 * Reads the build-time white-label hook first and the compiled literal second.
 * It deliberately does NOT consult the owner's settings: see the PRODUCT block
 * for why the product name is build configuration and not a tenant field.
 *
 * If you are about to put this on something a customer receives, you want
 * `businessName()` instead — that is class X and it is always a bug.
 */
export function productName() {
  // WRITTEN AS A STATIC PROPERTY ACCESS ON PURPOSE. Vite substitutes
  // `import.meta.env.VITE_*` at build time by matching the literal expression;
  // a computed lookup (`import.meta.env[key]`) is not guaranteed to be
  // rewritten, which is the difference between a white-label build working and
  // an undefined reaching a page title. PRODUCT.envKey documents the name of
  // the variable — this line is the one that reads it.
  return coerceText(import.meta.env?.VITE_PRODUCT_NAME) || PRODUCT.name;
}

/**
 * The product name. ALIAS of productName(), kept because LoginScreen.svelte and
 * `businessProfile()` already import this spelling and renaming across a live
 * surface buys nothing. `productName` is the name to use in new code — it says
 * which of the two names it is, where "app" reads like either.
 */
export function appName()         { return productName(); }
/** Letterhead sub-line. */
export function tagline()         { return customerFacingField('tagline', coerceText); }

/** The owner's full name, as printed on a document. */
export function ownerName()       { return customerFacingField('ownerName', coerceText); }
/**
 * The owner's first name — how he signs a text.
 *
 * Falls back to the first word of `ownerName` rather than to the literal 'Sam',
 * so an operator who sets only their full name still signs their own messages.
 */
export function ownerFirstName() {
  const set = rawOverride('business.ownerFirstName');
  const v = (set === undefined || set === null) ? null : coerceText(set);
  if (v) return v.split(/\s+/)[0];
  const full = coerceText(rawOverride('business.ownerName'));
  if (full) return full.split(/\s+/)[0];
  // Same rule as customerFacingField(): "— Sam" on a stranger's text is the
  // compiled default reaching a customer.
  return isHouseBuild() ? BUSINESS_DEFAULTS.ownerFirstName : '';
}
/**
 * The "go and find a human" tail of an error sentence.
 *
 * Every refusal the app cannot fix by itself ends by naming who can: a
 * permission the account lacks, a guard that stopped a wipe, a service that
 * is down. For three waves that name was the literal 'Sam' in fifteen
 * strings across firestore.js and photos.js, which shipped a stranger's first
 * name to every white-label buyer. The owner's name lives here, beside the
 * one rule that knows when it is blank, so the error voice composes the tail
 * at call time and never spells the name itself.
 *
 *   askOwner()  -> 'Ask Sam.'   / 'Ask whoever set up your account.'
 *   tellOwner() -> 'tell Sam.'  / 'tell whoever set up your account.'
 *
 * tellOwner() is lower-case because it always follows a semicolon or a comma
 * ("Nothing was saved; tell Sam."); askOwner() opens its own sentence.
 */
export function askOwner() {
  const who = ownerFirstName();
  return who ? `Ask ${who}.` : 'Ask whoever set up your account.';
}
export function tellOwner() {
  const who = ownerFirstName();
  return who ? `tell ${who}.` : 'tell whoever set up your account.';
}
/**
 * Default email sign-off block.
 *
 * `store.emailSignature` (Templates → Email signature) still wins at the call
 * site in emailTemplates.js; this is only the fallback, and it is derived from
 * the live name/owner so it is right for a second operator on day one.
 */
export function signoff() {
  const set = coerceBlock(rawOverride('business.signoff'));
  if (set) return set;
  const owner = ownerFirstName();
  const biz = businessName();
  if (owner && biz) return `${owner} — ${biz}`;
  if (biz) return biz;
  return isHouseBuild() ? BUSINESS_DEFAULTS.signoff : '';
}

/** Display phone, e.g. "(647) 561-9500". */
export function phone()           { return customerFacingField('phone', coerceText); }
/** Dial phone in E.164, e.g. "+16475619500". */
export function phoneE164()       { return customerFacingField('phoneE164', coercePhoneE164); }
/** Business inbox. */
export function email()           { return customerFacingField('email', coerceEmail); }
/**
 * Where customers e-transfer. Falls back to the business inbox.
 *
 * BOTH SIDES OF THIS CHAIN ARE GUARDED, and they have to be: guarding only
 * `etransferEmail` would leave the fallback to reach `email()`, and a tenant
 * who set neither would still be quoting the house's inbox as the address to
 * send money to. THE HIGHEST-CONSEQUENCE LINE IN THIS FILE.
 */
export function etransferEmail()  { return customerFacingField('etransferEmail', coerceEmail) || email(); }
/** Marketing site as a bare host, for a document footer. */
export function website()         { return customerFacingField('website', coerceHost); }
/** The same host as a clickable absolute URL. */
export function websiteUrl() {
  const custom = coerceUrl(rawOverride('business.websiteUrl'));
  if (custom) return custom;
  const host = website();
  return host ? `https://${host}` : '';
}
/** The number outbound texts appear to come from. Display only — see defaults. */
export function smsFromNumber()   { return customerFacingField('smsFromNumber', coercePhoneE164); }

/** Town. */
export function city()            { return field('city', coerceText); }
/** Province / state, spelled out. */
export function region()          { return field('region', coerceText); }
/** Province / state code, e.g. "ON". */
export function regionCode()      { return field('regionCode', (v) => coerceCode(v, { min: 2, max: 3 })); }
/** ISO 3166-1 alpha-2 country. */
export function country()         { return field('country', (v) => coerceCode(v, { min: 2, max: 2 })); }
/**
 * The locality string appended to a bare street address before it is handed to
 * Google Maps. Falls back to "City, Region" so an operator who fills in the
 * town gets working map links without touching this field.
 */
export function serviceArea() {
  const set = coerceText(rawOverride('business.serviceArea'));
  if (set) return set;
  const parts = [city(), region()].filter(Boolean);
  return parts.length ? parts.join(', ') : BUSINESS_DEFAULTS.serviceArea;
}
/**
 * Forecast coordinates as a pair.
 *
 * Returned TOGETHER, never as two independent resolvers, because a half-applied
 * override — a valid latitude beside a malformed longitude — would put the
 * crew's weather in the Atlantic. If either side fails validation, BOTH fall
 * back to the compiled pair.
 */
export function coordinates() {
  const rawLat = rawOverride('business.latitude');
  const rawLon = rawOverride('business.longitude');
  if (rawLat == null || rawLon == null) {
    return { lat: BUSINESS_DEFAULTS.latitude, lon: BUSINESS_DEFAULTS.longitude };
  }
  const lat = coerceLatitude(rawLat);
  const lon = coerceLongitude(rawLon);
  if (lat == null || lon == null) {
    return { lat: BUSINESS_DEFAULTS.latitude, lon: BUSINESS_DEFAULTS.longitude };
  }
  return { lat, lon };
}

/** Tax registration / CRA business number for document footers. */
export function businessNumber()  { return customerFacingField('businessNumber', coerceText); }
/** What the tax line is CALLED. The rate is settings.svelte.js `hstRate()`. */
export function taxLabel()        { return field('taxLabel', coerceText); }
/** ISO 4217 currency code. */
export function currency()        { return field('currency', (v) => coerceCode(v, { min: 3, max: 3 })); }
/** BCP 47 locale for money and date formatting. */
export function locale()          { return field('locale', coerceLocale); }
/**
 * THE OPERATOR'S TIME ZONE. IANA name; 'America/Toronto' until set.
 *
 * ═══ THIS IS A REGIONAL DEFAULT, NOT A TENANT-REQUIRED FIELD ═══
 * It resolves through `field()`, not `customerFacingField()`, on purpose: no
 * customer reads a zone name, and a blank one would break date arithmetic
 * rather than protect anybody. Wrong in DEGREE (a Vancouver crew reading
 * Eastern days) is recoverable in one edit; blank is not recoverable at all.
 *
 * ═══ THE ROUTING INSTRUCTION — FILES THIS WAVE DOES NOT OWN ════════════════
 * This resolver has a settings spec and a picker as of this wave
 * (`business.timeZone`, kind `timezone`, options TIME_ZONE_OPTIONS). It still
 * has NO READERS, and until it does, an operator can save a zone that nothing
 * honours. Closing that is three edits in three files, none of them this one:
 *
 *  1. v2/src/lib/weather.svelte.js:52 — `const TZ = 'America/Toronto'`. That
 *     file ALREADY imports `coordinates` from this module (:34), so the edit is
 *     one word on the import line and a shape change on the const:
 *       import { coordinates, timeZone } from './business.js';
 *       -  const TZ = 'America/Toronto';
 *       +  const tz = () => timeZone();
 *     and each `TZ` use site becomes `tz()`. IT MUST BE A CALL, NOT A CONST:
 *     a module-level const snapshots the value at import, which for a resolver
 *     that reads `$state` is the boot-time answer forever — the exact
 *     "install a snapshot" mistake main.js's own header warns about.
 *     Byte-identical today: `timeZone()` returns 'America/Toronto' with no
 *     setting written. While there, the block comment at :40-51 describing the
 *     device-vs-region drift stops being an accepted assumption and becomes a
 *     resolved one; say so rather than leaving a stale warning.
 *
 *  2. functions/index.js:2637 torontoToday() — SERVER SIDE, and it CANNOT
 *     import this module (different runtime, no Vite, no store). Do NOT try.
 *     The zone has to reach the server as DATA. The two honest shapes, in
 *     order of preference:
 *       a) read it from the workspace's own settings document inside the
 *          function — `data.settings?.business?.timeZone` — falling back to
 *          'America/Toronto' when absent or malformed. The function already
 *          holds the doc it needs; this is a read, not a new dependency.
 *       b) failing that, a runtime config value set per deployed project.
 *     RENAME IT WHEN YOU DO. `torontoToday()` naming a city is the bug making
 *     itself visible; `operatorToday(tz)` is the same function without the lie.
 *
 *  3. THE SIBLING WAVE fixing UTC-vs-local day bugs in store.svelte.js and
 *     format.js owns the third. THE CONTRACT THIS SPEC OFFERS THEM, stated so
 *     nobody has to guess:
 *       • A calendar day is the OPERATOR'S day, not the DEVICE'S day. Two crew
 *         phones in two zones must agree on what "today" is, and they only can
 *         if the zone is a workspace fact.
 *       • The reader is `timeZone()` from business.js — one import, already a
 *         leaf, already on both chunks, no cycle. Do NOT read
 *         `Intl.DateTimeFormat().resolvedOptions().timeZone`; that is the
 *         device, which is the bug.
 *       • PURE HELPERS TAKE IT AS AN ARGUMENT. format.js must NOT import
 *         business.js — store.svelte.js evaluates format.js's exports at
 *         module-eval time, so format → business → … is the cycle shape
 *         documented at the top of this file. Give the helpers an optional
 *         trailing `tz` param and let components pass `timeZone()`.
 *       • With no setting written every one of those paths receives
 *         'America/Toronto', which is the zone Sam's devices already report,
 *         so the fix is byte-identical for the house on the day it lands.
 */
export function timeZone()        { return field('timeZone', coerceTimeZone); }

/**
 * The Google review link.
 *
 * Delegates to the INSTALLED settings.svelte.js `reviewUrl()` — that path
 * already has a manifest entry, a validation range and a UI, and duplicating
 * its resolution here would create exactly the second-source-of-truth this
 * module exists to remove. Uninstalled (the public chunk), the compiled
 * REVIEW_URL literal wins — the same value settings falls back to.
 */
export function reviewUrl() {
  if (_reviewUrl) return _reviewUrl();
  // THE COMPILED FALLBACK IS SAM'S OWN GOOGLE BUSINESS PROFILE, so it is
  // withheld off the house build exactly like every other customer-facing
  // identity field.
  //
  // The admin app installs a settings-backed reader through main.js, so this
  // branch never runs there. THE PUBLIC CHUNK NEVER RUNS THAT INSTALL — the
  // public root deliberately does not import the admin data layer — so
  // InvoicePublic.svelte:71 read the literal and printed it on a TENANT'S
  // invoice. Their happy customer would then leave five stars on Collingwood
  // Window Cleaning's listing, and a Google review cannot be moved to another
  // business afterwards. It is unrecoverable, which is why this is not a
  // cosmetic fallback.
  //
  // Empty is correct rather than defensive: every consumer already hides its
  // review line when this is blank (InvoicePublic gates on {#if gReview},
  // emailTemplates.paymentReceipt drops the paragraph via only(!!review, …)).
  return isHouseBuild() ? REVIEW_URL : '';
}

// ───────────────────────────────────────────────────────────────────────────
// COMPOSED READS — the shapes consumers actually want
// ───────────────────────────────────────────────────────────────────────────

/**
 * The whole profile in one object.
 *
 * The three public document components each hold a `BIZ` const of very nearly
 * this shape (InvoicePublic.svelte:28, QuotePublic.svelte:21,
 * BundlePublic.svelte:35). `letterhead()` below returns that exact shape; this
 * is the superset for anything that needs more.
 *
 * Call it inside a `$derived` — it reads `$state` and will track correctly.
 * Frozen so a component cannot mutate the profile and surprise the next reader.
 */
export function businessProfile() {
  const { lat, lon } = coordinates();
  return Object.freeze({
    name: businessName(),
    legalName: legalName(),
    shortName: shortName(),
    appName: appName(),
    tagline: tagline(),

    ownerName: ownerName(),
    ownerFirstName: ownerFirstName(),
    signoff: signoff(),

    phone: phone(),
    phoneE164: phoneE164(),
    tel: telHref(),
    sms: smsHref(),
    email: email(),
    etransferEmail: etransferEmail(),
    website: website(),
    websiteUrl: websiteUrl(),
    smsFromNumber: smsFromNumber(),

    city: city(),
    region: region(),
    regionCode: regionCode(),
    country: country(),
    serviceArea: serviceArea(),
    latitude: lat,
    longitude: lon,

    businessNumber: businessNumber(),
    taxLabel: taxLabel(),
    currency: currency(),
    locale: locale(),
    timeZone: timeZone(),

    reviewUrl: reviewUrl()
  });
}

/**
 * Exactly the `BIZ` shape the three public document components already use, so
 * wiring one is a one-line swap of the const for a `$derived(letterhead())`
 * with no other edit to the markup.
 *
 * `smsNum` and `sms` are both present because QuotePublic reads `smsNum` (a
 * bare number) while InvoicePublic reads `sms` (an href). Carrying both costs
 * nothing and means neither component's template has to change.
 */
export function letterhead() {
  const e164 = phoneE164();
  return Object.freeze({
    name: businessName(),
    tag: tagline(),
    owner: ownerName(),
    phone: phone(),
    tel: e164 ? `tel:${e164}` : '',
    sms: e164 ? `sms:${e164}` : '',
    smsNum: e164,
    email: email(),
    bizNum: businessNumber()
  });
}

/** `tel:` href, or '' when no valid number resolves. */
export function telHref() {
  const e164 = phoneE164();
  return e164 ? `tel:${e164}` : '';
}

/** `sms:` href, or '' when no valid number resolves. */
export function smsHref() {
  const e164 = phoneE164();
  return e164 ? `sms:${e164}` : '';
}

// ───────────────────────────────────────────────────────────────────────────
// MESSAGE IDENTITY — the token registry every message template renders through
//
// A template body says `{business}`, never "Collingwood Window Cleaning". This
// array is the ONE place that maps a token to the resolver behind it, so the
// renderer (comms.svelte.js `renderTemplate`) and the Templates editor's
// variable palette read the same list and cannot drift apart.
//
// TWO NAMESPACES, DELIBERATELY SEPARATE:
//   • IDENTITY tokens — {business}, {owner}, {etransfer}, {phone}, {website},
//     {review} — are facts about US. They resolve HERE and only here; a caller
//     cannot override one by passing a stray context key. That is the point: a
//     template that tells a customer where to send money must not be able to
//     have that address supplied by whichever screen happened to render it.
//   • CONTEXT tokens — {name}, {date}, {time}, {service}, {total} — are facts
//     about THEM, and come from the call site. Owned by comms.svelte.js.
//
// The two sets share one flat `{token}` syntax because that is what the editor,
// the previews and the operator already understand. They must stay disjoint:
// adding an identity token that collides with a context key would silently take
// that key away from every caller. Nothing here collides today.
//
// EVERY resolver below falls through to a compiled literal, so an identity
// token cannot render empty and leave a hole mid-sentence.
// ───────────────────────────────────────────────────────────────────────────

export const IDENTITY_TOKENS = Object.freeze([
  Object.freeze({ token: 'business',  fills: 'your business name',      resolve: businessName }),
  Object.freeze({ token: 'owner',     fills: 'your first name',         resolve: ownerFirstName }),
  Object.freeze({ token: 'etransfer', fills: 'your e-transfer address', resolve: etransferEmail }),
  Object.freeze({ token: 'phone',     fills: 'your business number',    resolve: phone }),
  Object.freeze({ token: 'website',   fills: 'your website',            resolve: website }),
  Object.freeze({ token: 'review',    fills: 'your Google review link', resolve: reviewUrl })
]);

/**
 * The identity map a renderer substitutes from — `{ business, owner, … }`.
 *
 * Reads `store.settings` through the resolvers, so calling this inside a
 * `$derived` re-runs the moment the owner saves a new name or address.
 *
 * A resolver that somehow yields nothing is OMITTED rather than written in as
 * an empty string. The token then survives into the message visibly, which is
 * a bug an operator can see and fix — where "E-transfer to  is easiest" is a
 * bug that only the customer notices, and only by being confused.
 */
export function identity() {
  const out = {};
  for (const t of IDENTITY_TOKENS) {
    let v;
    try { v = t.resolve(); } catch { v = null; }
    if (v != null && String(v).trim() !== '') out[t.token] = String(v);
  }
  return Object.freeze(out);
}

/**
 * The one-line payment instruction that three consumers still spell out by
 * hand (InvoiceDrill.svelte:276, JobDrill.svelte:69, legacy index.html:12399).
 * One sentence, one address, one place to change it.
 *
 * comms.svelte.js no longer needs it: its two money templates carry the same
 * sentence with an `{etransfer}` token in the address slot, so the operator can
 * still reword the sentence without ever retyping the address.
 */
export function paymentLine() {
  const to = etransferEmail();
  return to
    ? `E-transfer to ${to} is easiest (auto-deposit, no password needed). Cash or cheque work too.`
    : 'Cash or cheque work — reply here and I\'ll send payment details.';
}

/**
 * The document footer line: "collingwoodwindowcleaning.ca · Business # …".
 * Drops either half cleanly when it is not set.
 */
export function documentFooter() {
  return [website(), businessNumber() ? `Business # ${businessNumber()}` : '']
    .filter(Boolean)
    .join(' · ');
}

/**
 * THE SEND GATE. Which customer-facing identity fields resolve to NOTHING
 * right now — worst first.
 *
 * This is the machine-readable form of "this workspace is not ready to send
 * anything to a customer". It differs from `tenantIdentityGaps()` in the one
 * way that matters at send time: gaps asks "has the operator answered this
 * question", blockers asks "would a document rendered THIS SECOND have a hole
 * in it". A field satisfied by derivation (signoff from ownerName) is a gap and
 * not a blocker; a field whose stored value is malformed is a blocker and not a
 * gap.
 *
 * ALWAYS EMPTY ON THE HOUSE BUILD, because every compiled literal is still in
 * force there — which is another way of saying this function can never change
 * anything for Sam. It is for tenant #2 onward.
 *
 * NOT WIRED TO A SCREEN YET, deliberately, and the wiring is a decision rather
 * than a chore: the honest place for it is onboarding refusing to arm the
 * send/share buttons until it returns empty. Whoever wires it — the COVENANT
 * still holds. This gates the BUTTON, it does not send anything.
 *
 * @returns {ReadonlyArray<{key:string, severity:string, sees:string}>}
 */
export function identityBlockers() {
  const resolved = {
    name: businessName(),
    legalName: legalName(),
    tagline: tagline(),
    ownerName: ownerName(),
    ownerFirstName: ownerFirstName(),
    signoff: signoff(),
    phone: phone(),
    phoneE164: phoneE164(),
    email: email(),
    etransferEmail: etransferEmail(),
    website: website(),
    smsFromNumber: smsFromNumber(),
    businessNumber: businessNumber()
  };
  const out = [];
  for (const key of CUSTOMER_FACING_KEYS) {
    const v = resolved[key];
    if (v != null && String(v).trim() !== '') continue;
    const entry = TENANT_REQUIRED[key];
    out.push(Object.freeze({ key, severity: entry.severity, sees: entry.sees }));
  }
  out.sort((a, b) => IDENTITY_SEVERITY.indexOf(a.severity) - IDENTITY_SEVERITY.indexOf(b.severity));
  return Object.freeze(out);
}

// ───────────────────────────────────────────────────────────────────────────
// MANIFEST ADDENDUM — for the pass that gives these fields a settings UI
//
// WIRED. settings.svelte.js merges this array into SETTINGS_SPECS through its
// `promoteSpec()` pipeline, which swaps each `needsKind` placeholder for the
// real SETTING_KIND. Kept in THIS file (rather than moved there) so a field's
// spec sits beside the resolver and the compiled default it describes, and so
// a test can iterate it and assert every entry has a resolver above.
//
// THE `needsKind` CONTRACT. An entry declares `kind: 'text'` plus
// `needsKind: '<real kind>'` when the value it holds is NOT free text and the
// promotion has to install a stricter validator. The rule that makes it safe:
// the kind promotion picks must run THE SAME COERCER the resolver above runs.
// If the settings screen accepts a value `field()` rejects, the operator is
// shown a saved setting the documents do not honour — the one failure mode this
// whole layer exists to make impossible. `phoneE164`/`email`/`etransferEmail`/
// `latitude`/`longitude` take coercers exported from this file for exactly that
// reason; `website` is promoted to `host` and `timeZone` to `timezone` on the
// same grounds.
// ───────────────────────────────────────────────────────────────────────────

export const BUSINESS_SETTINGS_SPECS = Object.freeze([
  spec('name', 'Business name', 'The trading name customers see on invoices, quotes and texts.', 'text'),
  spec('legalName', 'Legal name', 'The registered name, if it differs from the trading name. Printed on the invoice letterhead.', 'text'),
  spec('tagline', 'Letterhead line', 'The one line under your name on a customer document.', 'text'),
  spec('ownerName', 'Your name', 'Printed as the contact on quotes and invoices.', 'text'),
  // THE WORKED EXAMPLES IN THESE TWO STRINGS ARE FICTIONAL ON PURPOSE.
  // They used to be Sam Cullen's first name and his live business line, and a
  // help string under a field is the last place anyone thinks to look for
  // another company's contact details — the identical trap `rangeMessage()`'s
  // phone case documents in settings.svelte.js. +1 613 555 01xx is inside the
  // NANP fiction block (the same range seed.js uses for sample clients), so it
  // cannot ring anybody.
  spec('ownerFirstName', 'How you sign texts', 'The name at the end of every message — "— Alex".', 'text'),
  spec('phone', 'Phone (as written)', 'How your number should read on a document.', 'text'),
  spec('phoneE164', 'Phone (to dial)', 'The same number in international form, e.g. +16135550123. Used for tap-to-call links.', 'text', { needsKind: 'phone' }),
  spec('email', 'Business email', 'Where customers reply, and the Gmail account the app composes from.', 'text', { needsKind: 'email' }),
  spec('etransferEmail', 'E-transfer address', 'Where customers send money. Usually the same as your business email.', 'text', { needsKind: 'email' }),
  spec('website', 'Website', 'Printed in the footer of every customer document.', 'text'),
  spec('city', 'Town', 'Used to make map links land in the right place.', 'text'),
  spec('region', 'Province', 'Spelled out, e.g. Ontario.', 'text'),
  spec('latitude', 'Weather latitude', "The forecast the crew sees. Look up your town's coordinates once.", 'text', { needsKind: 'geo' }),
  spec('longitude', 'Weather longitude', 'The other half of the forecast location.', 'text', { needsKind: 'geo' }),
  spec('businessNumber', 'Business number', 'Your tax registration number, printed on invoices and quotes.', 'text'),
  spec('taxLabel', 'Tax name', 'What the tax line is called — HST, GST, Sales tax.', 'text'),
  spec('timeZone', 'Time zone', 'The zone your working day is in. Decides what the app calls "today" and "tomorrow" — so every crew phone agrees, wherever it happens to be.', 'text', {
    needsKind: 'timezone',
    options: TIME_ZONE_OPTIONS,
    affects: 'What counts as today, tomorrow and this week — once the day helpers read it. See the routing instruction on timeZone().',
    // The one entry here that is NOT identity. Nobody's invoice changes; the
    // calendar's idea of a day does, which is why its retro note is its own.
    retroNote: 'Changes which calendar day a future job or reminder lands on. Nothing already dated moves — a job stores its own date string.'
  })
]);

function spec(key, label, help, kind, extra = {}) {
  return Object.freeze({
    path: `business.${key}`,
    label,
    help,
    kind,
    min: null,
    max: null,
    default: BUSINESS_DEFAULTS[key],
    group: 'business',
    /**
     * TRUE when this field's compiled default is the HOUSE'S OWN VALUE and is
     * therefore withheld from every other install — see customerFacingField().
     *
     * The settings layer reads it so the screen cannot show "default: Sam's
     * e-transfer address" to a tenant whose documents are (correctly) rendering
     * a blank. Derived from the severity already declared on TENANT_REQUIRED,
     * so it cannot drift from what the resolvers actually do.
     */
    houseOnly: CUSTOMER_FACING_KEYS.includes(key),
    // Identity, not arithmetic. The one field here that touches money —
    // `etransferEmail` — changes where a customer SENDS money, not how much
    // they owe, so no historical figure can move.
    sensitivity: 'ops',
    affects: 'Customer-facing documents and messages sent from now on.',
    frozenBy: null,
    retroRisk: 'none',
    retroNote: 'Text only. Documents already sent are unchanged; documents already stored keep whatever was rendered into them.',
    conflictsWith: null,
    ...extra
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// CONSUMER MAP — every hard-coded identity string this module is meant to
// replace, and the resolver that replaces it. Entries marked WIRED are done;
// everything else still carries its literal.
// ═══════════════════════════════════════════════════════════════════════════
//
// PUBLIC DOCUMENTS (highest value, lowest risk — one const each)
//   lib/InvoicePublic.svelte:28-37   BIZ  → letterhead()
//   lib/QuotePublic.svelte:21-30     BIZ  → letterhead()
//   lib/BundlePublic.svelte:35-43    BIZ  → letterhead()
//   lib/ContractorBatchDrill.svelte:461-462  → businessName() / tagline()
//   lib/ClientDrill.svelte           WIRED — the client statement CSV's
//                                    'Prepared by' row reads businessName().
//
// MESSAGE COPY (eleven templates, all "it's Sam from …")
//   lib/ChaseQueue.svelte:179-198    six rungs × ownerFirstName()/businessName()
//   lib/comms.svelte.js              WIRED — DEFAULT_TEMPLATES bodies carry
//                                    identity tokens, renderTemplate() fills
//                                    them from identity(), and the
//                                    SMART_REPLIES intro chip reads
//                                    ownerFirstName()/businessName().
//                                    (DEMO-only seed bodies still say "Sam
//                                    from CWC" — tree-shaken from prod.)
//   lib/comms/ContextRail.svelte:266
//   lib/campaigns.svelte.js:72,88,104
//   lib/InvoiceDrill.svelte:273-286  and lib/JobDrill.svelte:66-69
//   lib/QuoteDrill.svelte:281
//   routes/Comms.svelte:1089         placeholder
//   lib/TemplatesEditor.svelte:393   placeholder
//
// EMAIL
//   lib/emailTemplates.js:19-21      BUSINESS_EMAIL / DEFAULT_SIGNOFF /
//                                    REVIEW_URL (a THIRD copy of the review
//                                    link — settings.svelte.js and format.js
//                                    hold the other two)
//   lib/emailTemplates.js:75,122,165 subject-line fallbacks
//
// CHROME
//   lib/Shell.svelte                 WIRED — sidebar brand mark: wordmark =
//                                    shortName(), badge derived from appName(),
//                                    tooltip = businessName() · appName(). The
//                                    Legacy link is gated on the tenant being
//                                    the one whose project ships public/legacy/.
//   lib/LoginScreen.svelte:173       "Collingwood Window Cleaning crew login."
//   v2/index.html:37,38              PWA title
//   v2/public/manifest.json          name / short_name / description
//
// PLACE
//   lib/weather.svelte.js:49         LAT / LON → coordinates()
//   eight map links (ClientDrill:684, JobDrill:37,749, LeadDrill:291,
//     CommercialDrill:207, CommandPalette:153, QuickContacts:35,
//     comms/ContextRail:217) → mapsUrl()
//
// FORMAT
//   lib/format.js:3-13               'en-CA' / 'CAD' in both Intl formatters
//   ~30 toLocaleDateString('en-CA') calls across lib/ and routes/
//
// NOT REACHABLE FROM THIS MODULE — see docs/multi-tenant.md
//   functions/index.js:615-631       CREW roster + one shared password
//   functions/index.js:947,960,1195  invoice descriptor, Stripe receipt copy,
//                                    inbound-email self filter
//   functions/ai.js:115              the assistant's system prompt names the
//                                    owner and the company
//   functions/gmail-bridge.gs:8,43   the Apps Script pinned to one mailbox
//   lib/firestore.js:28-34           Firebase project
//   lib/ai.svelte.js:9               project id
//   lib/comms.svelte.js:392          function URL
//   lib/InvoiceDrill.svelte:370      function URL
//   public/legacy/**                 the entire legacy app
