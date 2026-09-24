/**
 * THE CONTROL PLANE — the console's data seam.
 *
 * WHAT THIS IS: the one place the console gets tenants, ops-log lines and
 * support grants from, and it is DELIBERATELY EMPTY until something attaches
 * a source. CP-1 owns the registry and the ingest endpoint; CP-4 owns support
 * grants; CP-5 owns the ops log. None of them are built. This module is the
 * shape they plug into, so the surfaces can be finished, reviewed and argued
 * about before a single document exists.
 *
 * ── WHY IT DOES NOT JUST READ FIRESTORE ITSELF ───────────────────────────
 * Because the console's Firestore is not this app's Firestore. docs/control-
 * plane.md §1.1 puts the registry in a separate Firebase project with a
 * separate auth pool; §2.1 rule 2 says "the console has exactly one function
 * that knows where a tenant's data lives." A screen that opened its own
 * client here would be the second such function on day one. Every read goes
 * through `attach*` and every screen is a pure function of what arrives.
 *
 * ── THE UNWIRED STATE IS A FIRST-CLASS STATE ──────────────────────────────
 * `status: 'unwired'` is not the same as `'ready'` with zero tenants, and the
 * screens say so in different words: "no tenants yet" is a business fact,
 * "the registry is not connected to this build" is an engineering fact, and a
 * console that renders the second as the first is telling Sam his fleet is
 * empty when actually his console is unplugged. That is the absence rule
 * (§3.1) applied one level up — to the console's own feed.
 */

/** One clock for the whole console. Every staleness reading, countdown and
 *  "x ago" on screen scores against the SAME instant — otherwise two rows
 *  rendered in the same paint can disagree about what time it is, and the
 *  fleet sort can disagree with the row it just sorted. */
export const opsClock = $state({ now: Date.now() });

let clockTimer = null;
let clockUsers = 0;

/** Ref-counted so nested screens can each ask for it. 30s: fast enough that
 *  a 24h staleness threshold is never wrong for long, slow enough to cost
 *  nothing on a phone. */
export function startOpsClock() {
  clockUsers++;
  if (!clockTimer) {
    clockTimer = setInterval(() => { opsClock.now = Date.now(); }, 30000);
  }
  return () => {
    clockUsers = Math.max(0, clockUsers - 1);
    if (clockUsers === 0 && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

export const registry = $state({
  /** 'unwired' | 'loading' | 'ready' | 'error' */
  status: 'unwired',
  /** tenant records, §2.2 shape */
  tenants: [],
  /** when the console last heard from the registry — NOT when a tenant last
   *  reported. Two different silences with two different causes. */
  syncedAt: null,
  /** 'none' | 'live' | 'preview' — rendered on screen whenever it is not
   *  'live', because fixture data that looks live is the one way a console
   *  can lie without a bug. */
  source: 'none',
  error: null
});

export const opsLog = $state({
  status: 'unwired',
  entries: [],
  error: null
});

export const supportState = $state({
  status: 'unwired',
  /** open + historical grants across the fleet, newest first */
  grants: [],
  /** requests Sam has sent that no owner has answered yet */
  requests: [],
  error: null
});

/**
 * CP-1 calls this with a reader that pushes registry snapshots in.
 * The reader owns subscription lifecycle; this module only holds the latest
 * value. Returns a teardown.
 *
 * @param {(emit:(patch:object)=>void) => (()=>void)} subscribe
 */
export function attachRegistrySource(subscribe) {
  registry.status = 'loading';
  registry.source = 'live';
  return subscribe((patch) => {
    if (patch.error) {
      registry.status = 'error';
      registry.error = patch.error;
      return;
    }
    if (Array.isArray(patch.tenants)) registry.tenants = patch.tenants;
    registry.syncedAt = patch.syncedAt ?? Date.now();
    registry.status = 'ready';
    registry.error = null;
  });
}

export function attachOpsLogSource(subscribe) {
  opsLog.status = 'loading';
  return subscribe((patch) => {
    if (patch.error) { opsLog.status = 'error'; opsLog.error = patch.error; return; }
    if (Array.isArray(patch.entries)) opsLog.entries = patch.entries;
    opsLog.status = 'ready';
    opsLog.error = null;
  });
}

export function attachSupportSource(subscribe) {
  supportState.status = 'loading';
  return subscribe((patch) => {
    if (patch.error) { supportState.status = 'error'; supportState.error = patch.error; return; }
    if (Array.isArray(patch.grants)) supportState.grants = patch.grants;
    if (Array.isArray(patch.requests)) supportState.requests = patch.requests;
    supportState.status = 'ready';
    supportState.error = null;
  });
}

/** Preview harness only — see guard.js. Marks `source: 'preview'`, which
 *  every screen is required to render. */
export function loadPreview({ tenants = [], entries = [], grants = [], requests = [] }) {
  registry.tenants = tenants;
  registry.status = 'ready';
  registry.source = 'preview';
  registry.syncedAt = Date.now();
  opsLog.entries = entries;
  opsLog.status = 'ready';
  supportState.grants = grants;
  supportState.requests = requests;
  supportState.status = 'ready';
}

export function tenantById(id) {
  return registry.tenants.find((t) => t.tenantId === id) || null;
}

// ═══════════════════════════════════════════════════════════════════════════
// NORMALISATION — A BLANK CELL MAY NEVER LOOK LIKE A ZERO
//
// docs/control-plane.md §3.1, and NOT IMPLEMENTED HERE. The normaliser, the
// staleness ladder and the trust rule all live in
// `v2/src/lib/tenantRegistry.svelte.js`, which is the one module pinned
// field-for-field against `functions/controlPlane.js` by a passing suite. This
// file imports them.
//
// That is the resolution of the duplicate `docs/WIRING.md` §6 found — the full
// argument for which direction is in the header of `attention.js`, and the
// short version is: the pin may never import anything (its own suite asserts
// it), so it can only ever be the source. A second normaliser here would be a
// third copy of the record shape with nothing checking it, on the exact
// question — "is this tenant healthy" — where two answers is how a console
// tells Sam a dark tenant is fine.
//
// `v2/vite.config.js`'s `opsBoundary` admits that one file into the console's
// graph by name and nothing else; it has zero imports, so admitting it admits
// nothing else.
// ═══════════════════════════════════════════════════════════════════════════

export {
  normalizeTenantRecord as normalizeTenant,
  normalizePlacement,
  dataRootFor,
  isTenantId,
  TENANT_ID_RE,
  REPORT_FIELDS,
  REPORT_BLOCKS,
  PLACEMENT_MODES,
  provisioningState,
  placementIssues,
  PROVISIONING_GATES,
  A2P_ESCALATE_DAYS
} from '../tenantRegistry.svelte.js';

import {
  normalizeTenantRecord,
  consoleLinks as registryConsoleLinks
} from '../tenantRegistry.svelte.js';

// ═══════════════════════════════════════════════════════════════════════════
// THE LIVE FEED — the one function that knows where the registry is
//
// docs/control-plane.md §2.1 rule 2: "the console has exactly one function
// that knows where a tenant's data lives." This is the registry's twin of that
// rule — every screen is a pure function of `registry.tenants`, and exactly
// one place turns a database into that array.
//
// ── WHAT IT DOES NOT DO, AND MUST NOT ─────────────────────────────────────
// It reads the REGISTRY. It never reads a tenant's data. The control plane
// holds no IAM role in any tenant project (§4.2); the only thing permitted to
// turn a `placement` into a read is CP-4's support broker holding a token that
// a consented, time-boxed, tenant-revocable grant minted. If a future edit
// here starts opening `placement.projectId`, that is the moment the consent
// story becomes decoration.
//
// ── WHY IT IS ATTACHED BY THE GUARD ───────────────────────────────────────
// `guard.svelte.js` calls this on the transition to `granted` and tears it
// down on `denied`. A Firestore listener opened before the guard has decided
// is an unauthorised browser making a read attempt — the rules would refuse
// it, but the correct posture is not to ask.
// ═══════════════════════════════════════════════════════════════════════════

/** The collection. Keyed by minted tenantId, never by project id — see
 *  functions/controlPlane.js PART 2 for why that key choice is load-bearing
 *  the day a tenant migrates. */
export const REGISTRY_COLLECTION = 'tenants';

let detachFeed = null;

/**
 * Subscribe to the registry.
 *
 * @param {object} db   a Firestore instance from the CONSOLE's Firebase app
 * @param {object} [api] { collection, onSnapshot, query, orderBy } — injected
 *                        so this module can be driven without the SDK, and so
 *                        the SDK import stays in the one file that owns the
 *                        connection.
 * @returns {() => void} teardown
 */
export function attachFirestoreRegistry(db, api) {
  if (!db || !api || typeof api.collection !== 'function' || typeof api.onSnapshot !== 'function') {
    registry.status = 'error';
    registry.source = 'none';
    // NOT 'ready with zero tenants'. See the module header: "no tenants yet"
    // is a business fact and "the registry is not connected to this build" is
    // an engineering fact, and a console that renders the second as the first
    // is telling Sam his fleet is empty when actually his console is unplugged.
    registry.error = 'the registry feed was started without a database';
    return () => {};
  }
  return attachRegistrySource((emit) => {
    const ref = api.collection(db, REGISTRY_COLLECTION);
    return api.onSnapshot(
      ref,
      (snap) => {
        const tenants = [];
        snap.forEach((doc) => {
          const t = normalizeTenantRecord({ tenantId: doc.id, ...doc.data() });
          // A document whose id is not a tenant id is not a tenant. Dropped
          // rather than rendered as a row with a blank name, which is how a
          // stray fixture or a migration scratch document becomes a fleet
          // member nobody can explain.
          if (t.tenantId) tenants.push(t);
        });
        emit({ tenants, syncedAt: Date.now() });
      },
      (err) => {
        // A permission-denied here is the RULES working, not a bug: this
        // browser's token does not carry the platform claim. Either way the
        // console must not paint a stale list as current, so the state goes to
        // error and the screens say the feed is down rather than showing what
        // they had.
        emit({ error: (err && err.code) || 'registry-unreachable' });
      }
    );
  });
}

/** Idempotent. Safe to call on every grant; a second call replaces the first
 *  rather than opening a second listener against the same collection. */
export function startRegistryFeed(db, api) {
  stopRegistryFeed();
  detachFeed = attachFirestoreRegistry(db, api);
  return stopRegistryFeed;
}

export function stopRegistryFeed() {
  if (detachFeed) {
    try { detachFeed(); } catch { /* listener already gone */ }
    detachFeed = null;
  }
  // Back to the honest starting state. NOT 'ready' with the last list still
  // in it — a console that keeps painting a fleet after its feed closed is the
  // same lie as one that paints a dark tenant as healthy.
  registry.status = 'unwired';
  registry.source = 'none';
  registry.tenants = [];
  registry.syncedAt = null;
}

/**
 * DEEP LINKS ARE COMPUTED, NEVER STORED. docs/control-plane.md §2.1 rule 1:
 * "Nothing outside `placement` may contain a project id… Deep links to the
 * Firebase / Stripe / Twilio consoles are COMPUTED from `placement` at render
 * time. A grep for a project-id-shaped string outside `placement` is a
 * one-line CI test and it should exist from the first commit."
 *
 * So this function exists to make that grep able to pass: it is the only
 * place in the console that turns a placement into a URL, and it takes the
 * placement as an argument rather than reaching for one.
 */
export function consoleLinks(placement, billing) {
  // THE GOOGLE URLS ARE NOT BUILT HERE — they come from the pin's own
  // `consoleLinks()`, which was the second half of the duplicate. This
  // function's remaining job is to put them in the order and the shape the
  // tenant screen renders, and to add the one link the pin has no business
  // knowing about (Stripe is billing, not placement).
  const base = registryConsoleLinks(placement);
  const links = [];
  if (base.firestore) links.push({ label: 'Firestore data', href: base.firestore });
  if (base.functions) links.push({ label: 'Functions logs', href: base.functions });
  if (base.usage) links.push({ label: 'Usage & billing', href: base.usage });
  if (billing?.stripeCustomerId) {
    links.push({
      label: 'Stripe customer',
      href: `https://dashboard.stripe.com/customers/${encodeURIComponent(billing.stripeCustomerId)}`
    });
  }
  if (base.app) links.push({ label: 'Their app', href: base.app });
  return links;
}
