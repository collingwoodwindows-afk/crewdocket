/**
 * THE CONTROL PLANE — the console's composition root.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THIS IS A SECOND APP, NOT A ROUTE
 * ═══════════════════════════════════════════════════════════════════════════
 * `docs/control-plane.md` §1.2 kills "a gated route inside the tenant SPA"
 * twice, and the second kill is the one that matters: under project-per-tenant,
 * a console route inside tenant A's bundle would have to hold credentials for
 * tenants B through J. Every crew phone in the fleet would download a bundle
 * whose job is to reach every other business's book. That is not a gating
 * problem, it is a key-distribution problem, and no route guard fixes it.
 *
 * So: `v2/src/main.js` does NOT import this file, must never import it, and
 * nothing in v2's router, nav or command palette points here. This file is
 * reached from `v2/ops.html` and from nowhere else.
 *
 * IT DOES NOT IMPORT THE TENANT STORE, and that is enforced by the bundler
 * rather than by this comment: `v2/vite.config.js`'s `opsBoundary` plugin
 * fails the build, naming the importer, if anything in the console's graph
 * resolves into `v2/src` outside `lib/ops/`, `routes/ops/` and the single
 * named exception below. §1.3 is why — `store.svelte.js` is a module
 * singleton, `weather.svelte.js` caches by day with no region key, and
 * `ai.svelte.js` persists a thread under a fixed key. A console that imported
 * the product's store would inherit all three and cross tenants inside one
 * page session.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE DUPLICATE, RESOLVED HERE — AND WHY THIS IS THE RIGHT SEAM
 * ═══════════════════════════════════════════════════════════════════════════
 * `docs/WIRING.md` §6 records that two independent console data layers were
 * built by two waves and neither imports the other:
 *
 *     lib/ops/registry.svelte.js + attention.js   ← the six screens import this
 *     lib/tenantRegistry.svelte.js                ← nothing but its own suite
 *
 * Two sources of truth for "is this tenant healthy" is how a console tells Sam
 * a dark tenant is fine. So one had to win.
 *
 * THE PICK: `lib/ops/` IS THE CONSOLE. `tenantRegistry.svelte.js` IS UPSTREAM
 * OF IT — the normaliser and the contract pin — AND IT IS INSTALLED HERE.
 *
 * Why that way round, and not the other:
 *   · `lib/ops/` is what the seven screens actually render from. Making
 *     tenantRegistry the runtime layer would mean rewriting seven screens'
 *     data access to win an argument about file names.
 *   · `tenantRegistry.svelte.js` is the one with the CONTRACT TEST. Its 83
 *     assertions pin `CONTRACT_VERSION`, `STALE_THRESHOLDS`, `TENANT_ID_RE`
 *     and `REPORT_FIELDS` against `functions/controlPlane.js`, so the day the
 *     server's envelope drifts from the console's reader, the suite says so.
 *     Deleting it deletes that guard. Demoting it to "the thing that turns a
 *     raw document into a record" keeps every assertion pointed at live code.
 *   · A composition root is exactly where this belongs. Neither module has to
 *     learn about the other; the app that uses both wires them together, which
 *     is the difference between a dependency and an assembly.
 *
 * So the flow is one direction, once, here:
 *
 *     Firestore doc → admitRecord() → normalizeTenantRecord() → attachRegistrySource()
 *                     (this file)      (tenantRegistry)          (lib/ops/registry)
 *
 * `attention.js` remains the ONE definition of "who needs me" — cross-scope
 * contract 3 — and `staleness()`/`darkSignal()` in tenantRegistry are not
 * called by anything on this path. They stay exported because the suite pins
 * them to the server's thresholds; they are a contract assertion, not a second
 * opinion, and no screen can reach them.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE GOVERNING INVARIANT, ENFORCED IN CODE — SEE admitRecord() BELOW
 * ═══════════════════════════════════════════════════════════════════════════
 * THE CONTROL PLANE NEVER HOLDS A TENANT'S CUSTOMER PII. Not a name, not an
 * address, not a phone number, not a message body, not a free-text field that
 * could contain one.
 *
 * `functions/controlPlane.js` PART 4b enforces that on the WRITE path with
 * three mechanisms. This file is the READ path, and it enforces it again,
 * because the two are not the same guarantee: the write path protects the
 * registry from a bad emitter, and this protects the CONSOLE from a registry
 * that was written by something other than the current controlPlane.js — an
 * older ingest build, a migration script, a hand-edit in the Firebase console,
 * or a document restored from a backup taken before PART 4b existed.
 *
 * A read-side allowlist is the only version of this rule that survives all of
 * those, and it costs one pass over a document that is already being parsed.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT DECIDES WHETHER ANYTHING PAINTS — NOT THIS FILE
 * ═══════════════════════════════════════════════════════════════════════════
 * `lib/ops/guard.svelte.js` reads the `platform` claim off a verified ID token
 * and renders a 404 — not a 403 — for signed-out, wrong-claim and no-Firebase
 * alike. And that guard is NOT the boundary either: the boundary is the
 * separate Auth pool of the separate project, which a tenant's token cannot
 * satisfy at all (its `iss`/`aud` are another project's, so it is not
 * "denied", it is unverifiable), plus the security rules on the control
 * project's `tenants` collection, which re-run the same check server-side on
 * every single read. There is no client-side route guard anywhere in this app
 * that decides who may read data; the client guard decides only what paints.
 *
 * IF THIS BUILD IS NOT CONFIGURED (see FB_CONFIG below) NO FIREBASE APP IS
 * CREATED AT ALL, the guard's `getApps().length === 0` branch fires, and every
 * visitor including Sam gets the not-found page. That is the correct failure
 * for an unconfigured operator console: it is indistinguishable from a typo.
 */

import { mount } from 'svelte';
import { initializeApp, getApps } from 'firebase/app';
import { getFirestore, collection, onSnapshot } from 'firebase/firestore';

import OpsRoot from './routes/ops/OpsRoot.svelte';
// EVERYTHING COMES THROUGH lib/ops, INCLUDING THE CONTRACT. `registry.svelte.js`
// re-exports REPORT_FIELDS/REPORT_BLOCKS from tenantRegistry.svelte.js, so this
// file does not import the registry module directly even though the boundary
// would allow it. One façade: the day the console moves to `control/`, this
// composition root's import list is already entirely inside the two directories
// that move with it.
import {
  startRegistryFeed,
  attachOpsLogSource,
  attachSupportSource,
  REPORT_FIELDS,
  REPORT_BLOCKS
} from './lib/ops/registry.svelte.js';

// ═══════════════════════════════════════════════════════════════════════════
// PART 1 — WHICH PROJECT THIS CONSOLE TALKS TO
//
// Read from the environment, never written down here. Two reasons, and the
// second one is mechanical:
//
//   1. The console's project is NOT the tenant's project. `v2/src/lib/env.js`
//      resolves the product's Firebase config and the opsBoundary plugin
//      refuses to let this file import it — correctly. A console that booted
//      against a tenant's project would be reading the book it is supposed to
//      be watching from the outside.
//   2. `v2/scripts/deploy-config.test.mjs` walks every .js/.svelte under
//      v2/src and FAILS if any executable line outside env.js spells a
//      Firebase API key, a cloudfunctions.net URL, or the house project id.
//      This file is inside that walk. Hardcoding a config here does not get a
//      code review; it gets a red suite.
//
// Supplied by `v2/.env.ops` (loaded by `--mode ops`) or by the shell. If any
// required key is missing the app is not initialised — see bootFirebase().
// ═══════════════════════════════════════════════════════════════════════════

const env = (k) => {
  try {
    const v = import.meta.env?.[k];
    return typeof v === 'string' && v.trim() ? v.trim() : '';
  } catch {
    return '';
  }
};

const FB_CONFIG = {
  apiKey: env('VITE_OPS_FB_API_KEY'),
  authDomain: env('VITE_OPS_FB_AUTH_DOMAIN'),
  projectId: env('VITE_OPS_FB_PROJECT_ID'),
  appId: env('VITE_OPS_FB_APP_ID')
};

/**
 * Collection names this file owns.
 *
 * THE REGISTRY'S NAME IS NOT HERE, ON PURPOSE. `lib/ops/registry.svelte.js`
 * exports `REGISTRY_COLLECTION` and `attachFirestoreRegistry()` reads it —
 * §2.1 rule 2, one function that knows where a tenant's data lives. Repeating
 * `'tenants'` here would be a second source of truth for a string, which is
 * the cheapest possible way to end up querying a collection nobody writes.
 *
 * The two support names are `functions/support.js`'s own COLLECTIONS table.
 * The ops log's is env-gated — see attachSources().
 */
const COL = {
  grants: 'supportGrants',
  requests: 'supportRequests',
  opsLog: env('VITE_OPS_LOG_COLLECTION')
};

// ═══════════════════════════════════════════════════════════════════════════
// PART 2 — THE NO-PII ADMIT GATE
//
// The read-side twin of `controlPlane.js`'s `assertNoFreeText()`. It differs
// in one deliberate way: the server THROWS and refuses the write, because a
// refused write is a bug report. This DROPS the offending value and counts it,
// because a console that refuses to render during an incident is a console
// that is down during exactly the event it was built for.
//
// A dropped value becomes `null`. NEVER `0`, and never an empty string. That
// is the absence rule (§3.1) at the level of a single field: `normalizeTenant-
// Record` renders a missing number as null so `attention()` can score it as
// unknown rather than as healthy, and a gate that "cleaned" a bad value to
// zero would hand the fleet screen a fabricated fact.
// ═══════════════════════════════════════════════════════════════════════════

/** The only string shapes that may cross into the console from a report
 *  block. Each is incapable of carrying a name, an address or a message.
 *  Mirrors SAFE_KINDS in controlPlane.js PART 4b — there is no safe free
 *  string kind, because "a short string" is how a business name arrives. */
const ENUM_TOKEN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const HEX_DIGEST = /^[0-9a-f]{1,64}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * Keys the OPERATOR-WRITTEN blocks may carry, taken field-for-field from
 * `newTenant()` in functions/controlPlane.js. Anything else is dropped.
 *
 * These blocks legitimately hold personal information and it is important to
 * be exact about whose: `contacts` is the contact detail of the OPERATOR OF
 * THE BUSINESS — Sam's own customer, a person he has a commercial relationship
 * and a contract with. It is never their customers'. That distinction is the
 * whole reason this allowlist is written out by name instead of being a blanket
 * "no strings" rule: a blanket rule would be simpler and would delete the
 * phone number Sam needs to ring when a tenant goes dark at 7am.
 *
 * `controlPlane.js` also lists all of these under INGEST_FORBIDDEN_PREFIXES —
 * the tenant's own emitter may never write them — so a value appearing here
 * that is not on this list did not come from a tenant. It still gets dropped.
 */
const OPERATOR_KEYS = {
  identity: ['businessName', 'legalName', 'trade', 'ownerName', 'timezone', 'createdAt', 'shortCode'],
  contacts: ['ownerEmail', 'ownerPhoneE164', 'billingEmail', 'secondSeatEmail'],
  plan: ['tier', 'priceCents', 'currency', 'seats', 'lockedPrice', 'startedAt', 'term'],
  trial: ['state', 'endsAt', 'extendedBy', 'reason'],
  billing: ['state', 'stripeCustomerId', 'lastInvoiceAt', 'lastPaidAt', 'pastDueSince', 'mrrCents', 'lifetimeCents'],
  report: ['serviceAccountEmail', 'contractVersion', 'lastReportAt', 'lastSentAtMs', 'buildId', 'misses', 'acceptedSentAts']
};

/** Violations seen this session, by field path. PATHS ONLY — never values.
 *  Logging the value would put the leaked customer name into the browser
 *  console, which is the same disclosure wearing a diagnostic hat. */
export const admitViolations = new Map();

function violation(path) {
  admitViolations.set(path, (admitViolations.get(path) || 0) + 1);
}

/** A report-block leaf may be a number, a boolean, null, or a string of one
 *  of the three closed shapes. Everything else is a leak until proven
 *  otherwise, and it is not this function's job to prove it. */
function admitLeaf(value, path) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    if (ENUM_TOKEN.test(value) || HEX_DIGEST.test(value) || ISO_INSTANT.test(value)) return value;
    violation(path);
    return null;
  }
  violation(path);
  return null;
}

function pickKeys(raw, keys, blockName) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const k of keys) out[k] = src[k] === undefined ? null : src[k];
  for (const k of Object.keys(src)) {
    if (!keys.includes(k)) violation(blockName + '.' + k);
  }
  return out;
}

/**
 * The one door every registry document comes through.
 *
 * Runs BEFORE `normalizeTenantRecord()`, not after: normalisation decides
 * what shape a record has, and this decides what is allowed to be in it. Doing
 * it the other way round would normalise a leaked field into the record and
 * then try to find it again.
 */
export function admitRecord(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = {
    // NO `tenantId` KEY, DELIBERATELY. The document ID is the minted tenant id
    // and it is the authority; a `tenantId` FIELD inside the body is at best a
    // copy and at worst a corrupt record pointing at another tenant. lib/ops
    // builds its record as `{ tenantId: doc.id, ...doc.data() }`, so anything
    // this function emitted under that key would spread OVER the real id and
    // silently rename the row — including every deep link keyed on it. Leaving
    // it out is what makes the id win.
    schema: typeof r.schema === 'number' ? r.schema : 1,
    // Structured, operator-written, normalised downstream by tenantRegistry's
    // own normalizePlacement/normalizeProvisioning — which already drop
    // unknown keys and are the single definition of those two shapes.
    placement: r.placement,
    provisioning: r.provisioning,
    // Always null in the schema today; kept as a passthrough of an object or
    // nothing so a future promo shape does not silently vanish.
    promo: r.promo && typeof r.promo === 'object' ? r.promo : null
  };

  for (const [block, keys] of Object.entries(OPERATOR_KEYS)) {
    out[block] = pickKeys(r[block], keys, block);
  }

  // The four RECEIVER-written blocks — health, usage, errors, flags. These are
  // the ones a tenant's own emitter writes, so they are the ones the invariant
  // is actually about, and they are checked leaf by leaf against the contract.
  //
  // Note what `errors` does NOT contain and cannot be made to contain: there
  // is no message field in REPORT_FIELDS, only `count24h`, `topCode` (an enum
  // token), `topFingerprint` (a hex digest of a STACK SHAPE) and
  // `wipeGuardTrips7d`. An exception string is the single most reliable way a
  // customer's name, address or phone number ends up somewhere nobody meant to
  // put it, so a `message` arriving on an error block matches none of the three
  // shapes above, is dropped, and is counted.
  for (const block of REPORT_BLOCKS) {
    const src = r[block] && typeof r[block] === 'object' && !Array.isArray(r[block]) ? r[block] : {};
    const clean = {};
    for (const f of REPORT_FIELDS[block]) clean[f] = admitLeaf(src[f], block + '.' + f);
    for (const k of Object.keys(src)) {
      if (!REPORT_FIELDS[block].includes(k)) violation(block + '.' + k);
    }
    out[block] = clean;
  }

  return out;
}

/** One line, once, naming PATHS and counts. Not per-document: a fleet-wide
 *  contract drift would otherwise produce one console line per tenant per
 *  snapshot, which is how a real signal becomes noise nobody reads. */
let reportedViolations = 0;
function reportViolations() {
  if (admitViolations.size === reportedViolations) return;
  reportedViolations = admitViolations.size;
  const paths = [...admitViolations.keys()].sort().join(', ');
  console.warn(
    '[ops] registry documents carried ' + admitViolations.size + ' field(s) outside ' +
    'TenantReport@1. They were DROPPED, not rendered. Paths (values are never logged): ' + paths
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 3 — THE RESOLVERS
//
// Each `attach*` in lib/ops/registry.svelte.js takes a subscribe function and
// owns nothing but the latest value. THIS is the file that supplies the
// connection — §2.1 rule 2, "the console has exactly one function that knows
// where a tenant's data lives", and that function is in this file.
// ═══════════════════════════════════════════════════════════════════════════

function bootFirebase() {
  const missing = Object.keys(FB_CONFIG).filter((k) => !FB_CONFIG[k]);
  if (missing.length) {
    // No app. The guard denies, the console 404s, and NOTHING says why on
    // screen — a page that explains it is an unconfigured operator console is
    // a page that confirms an operator console exists. The reason goes to the
    // developer console, where only someone with the machine can read it.
    console.warn(
      '[ops] not configured — no Firebase app was created and this build will ' +
      'render the not-found page to every visitor. Missing: ' + missing.join(', ') +
      '. Set them in v2/.env.ops and rebuild with `npm --prefix v2 run ops:build`.'
    );
    return null;
  }
  if (getApps().length) return getApps()[0];
  return initializeApp(FB_CONFIG);
}

/**
 * `onSnapshot`, with the admit gate spliced in.
 *
 * Presents the snapshot lib/ops expects — `forEach` over things with `.id` and
 * `.data()` — while `.data()` returns the ADMITTED record rather than the raw
 * document. Nothing downstream can opt out, because nothing downstream is
 * handed the raw one.
 *
 * The scrub is memoised per document object so a screen calling `.data()`
 * twice does not pay for the walk twice and, more importantly, does not
 * double-count a violation and make one bad field look like several.
 */
function scrubbedOnSnapshot(ref, next, error) {
  return onSnapshot(
    ref,
    (snap) => {
      const wrapped = {
        forEach(fn) {
          snap.forEach((d) => {
            let cached;
            fn({
              id: d.id,
              data() {
                if (cached === undefined) cached = admitRecord(d.data());
                return cached;
              }
            });
          });
        }
      };
      next(wrapped);
      reportViolations();
    },
    error
  );
}

function attachSources(app) {
  const db = getFirestore(app);

  // THE REGISTRY FEED BELONGS TO lib/ops, NOT TO THIS FILE.
  //
  // `attachFirestoreRegistry()` is §2.1 rule 2's "exactly one function that
  // knows where a tenant's data lives" — it owns the collection name, the
  // normalisation, the drop of any document whose id is not a tenant id, and
  // the decision that a permission-denied is the rules working rather than a
  // bug. A composition root that re-implemented all of that would be a second
  // answer to the same question, which is the defect this file's header spends
  // sixty lines resolving. So it supplies the CONNECTION and nothing else.
  //
  // The admit gate still runs, and it runs at the only place it can be
  // complete: BETWEEN Firestore and lib/ops. `api` is an injection point —
  // registry.svelte.js holds no firebase import of its own — so wrapping
  // `onSnapshot` puts the scrub on every document on its way in, before any
  // console module has seen it. Passing the raw SDK function instead would
  // leave the invariant depending on a module that is not allowed to know
  // about Firestore.
  startRegistryFeed(db, { collection, onSnapshot: scrubbedOnSnapshot });

  // Support desk. `functions/support.js` is the only writer of both
  // collections and it is our own audited server code, so these are NOT put
  // through the admit gate above: that gate exists for the REGISTRY, whose
  // health blocks are written by a tenant's own emitter. A support grant's
  // `justification` is free text ON PURPOSE — it is Sam's own words, written
  // by Sam, and the break-glass path requires it.
  attachSupportSource((emit) => {
    let grants = null;
    let requests = null;
    const push = () => {
      if (grants === null || requests === null) return;
      emit({ grants, requests });
    };
    const stopG = onSnapshot(
      collection(db, COL.grants),
      (snap) => { grants = snap.docs.map((d) => ({ id: d.id, ...d.data() })); push(); },
      (error) => emit({ error })
    );
    const stopR = onSnapshot(
      collection(db, COL.requests),
      (snap) => { requests = snap.docs.map((d) => ({ id: d.id, ...d.data() })); push(); },
      (error) => emit({ error })
    );
    return () => { stopG(); stopR(); };
  });

  // THE OPS LOG IS DELIBERATELY LEFT UNWIRED UNLESS NAMED.
  //
  // CP-5 owns the log and the `withOpsLog` wrapper every console action goes
  // through, and it has not been built. Pointing this at an empty collection
  // would flip Log.svelte from "the log is not connected" to "nothing has been
  // done yet" — two sentences that look similar and mean opposite things. The
  // first is an engineering fact about this build; the second is a claim about
  // history, and it would be a false one the moment CP-5 lands and starts
  // writing somewhere this file was never told about.
  //
  // So it attaches only when the collection is named out loud, and the day
  // CP-5 exists that is one line in v2/.env.ops.
  if (COL.opsLog) {
    attachOpsLogSource((emit) =>
      onSnapshot(
        collection(db, COL.opsLog),
        (snap) => emit({ entries: snap.docs.map((d) => ({ id: d.id, ...d.data() })) }),
        (error) => emit({ error })
      )
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 4 — BOOT
// ═══════════════════════════════════════════════════════════════════════════

const app = bootFirebase();
if (app) attachSources(app);

const target = document.getElementById('ops');
if (target) {
  mount(OpsRoot, { target });
} else {
  // No silent blank page. If the mount point is missing, ops.html and this
  // file have drifted, and the console is the one app where "nothing rendered"
  // must never be indistinguishable from "you are not allowed in".
  console.error('[ops] no #ops mount point in the document');
}
