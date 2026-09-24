/**
 * v2/src/lib/tenantRegistry.svelte.js — THE REGISTRY, READ SIDE.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS IS, AND THE ONE THING IT IS NOT
 * ═══════════════════════════════════════════════════════════════════════════
 * The client half of the CrewDocket control plane's data spine (scope CP-1 of
 * `docs/control-plane.md`). It is how the operator console reads
 * `tenants/{tenantId}` records: normalising them, deciding whether their
 * numbers can be trusted, and computing the deep links to the Firebase /
 * Stripe / Twilio consoles from `placement`.
 *
 * IT IS NOT PART OF THE PRODUCT. Nothing in the CWC / CrewDocket tenant app
 * imports it, and nothing in it may ever be imported BY the tenant app. It
 * sits in `v2/src/lib/` only because `control/` — the separate console app
 * described in §1.1 — does not exist yet, and its Firebase project is open
 * question 1 (the region is immutable once the database is created, so it is
 * Sam's decision to make). When that app is stood up, this file MOVES to
 * `control/src/lib/registry.svelte.js` unchanged.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE DUPLICATE — RESOLVED 2026-08-03. THIS FILE IS THE CONTRACT PIN.
 * ═══════════════════════════════════════════════════════════════════════════
 * `docs/WIRING.md` §6 found TWO console data layers in this tree, neither
 * importing the other, both answering "is this tenant healthy": `staleness()`
 * / `darkSignal()` / `figure()` here, versus `lib/ops/attention.js`'s
 * `STALE_HOURS` and `lib/ops/registry.svelte.js`'s state and links.
 *
 * TWO SOURCES OF TRUTH FOR "IS THIS TENANT HEALTHY" IS HOW A CONSOLE TELLS
 * SAM A DARK TENANT IS FINE. It was never a style problem.
 *
 * ── WHO WON: `lib/ops/`. NOT ON MERIT — ON REACHABILITY ───────────────────
 * The console is a real, buildable, separate Vite app
 * (`v2/src/routes/ops/vite.config.js`), and its screens import
 * `lib/ops/registry.svelte.js` and `lib/ops/attention.js`. Two structural
 * facts made the decision, and both are worth knowing before anyone reopens
 * it:
 *
 *   1. THAT BUILD REFUSES TO REACH THIS FILE. Its `ops-boundary` plugin fails
 *      on any import resolving into `v2/src` outside `lib/ops/` and
 *      `routes/ops/`. A screen cannot import this module from where it sits.
 *   2. AND THIS FILE CANNOT REACH BACK. The suite below asserts
 *      `!/^\s*import\s/m` against this source — zero imports, forever, so it
 *      stays copyable into `control/` with no tenant bundle behind it. It can
 *      never become a shared dependency of anything.
 *
 * The dependency could only ever run one way, and only one of the two was
 * reachable from a screen. That settled it.
 *
 * ── WHAT THIS FILE IS NOW, AND WHY IT WAS NOT DELETED ─────────────────────
 * IT IS THE CONTRACT PIN, AND NOTHING ELSE. It is no longer a second reader
 * and no runtime path goes through it. What it still does is the one thing
 * nothing else can: its 83 assertions read `functions/controlPlane.js` and
 * this file and prove the two halves of `TenantReport@1` have not drifted —
 * `CONTRACT_VERSION`, `REPORT_CADENCE_MS`, `STALE_THRESHOLDS`, `TENANT_ID_RE`
 * and the full field list — and then run BOTH staleness implementations over
 * the same table asserting they agree state for state and label for label.
 *
 * Deleting the module deletes that guard, and it would have been deleted on
 * the same day the server side of the envelope grew its no-PII enforcement —
 * i.e. exactly when the pin matters most.
 *
 * ── THE THIRD COPY, AND THE GUARD THAT COVERS IT ──────────────────────────
 * `lib/ops/attention.js` now holds the console's single definition of fresh /
 * late / stale / dark / never, so the ladder exists three times: server, here,
 * and there. None of the three may import another (see above). So all three
 * are guarded rather than trusted, by a test that reads all three files:
 *
 *     node v2/src/lib/ops/contract.test.mjs      # 134 assertions
 *     node v2/scripts/tenantRegistry.test.mjs    # 83 assertions
 *
 * IF YOU EDIT A CONSTANT BELOW, EDIT BOTH ITS TWINS. Both suites will tell
 * you; the point of writing it down is that you find out before they do.
 *
 * Three properties keep this file's promise cheap and they are load-bearing,
 * not tidiness:
 *
 *   • ZERO IMPORTS. Not `format.js`, not the store, not firebase. The console
 *     is a different app with a different design system and a different auth
 *     pool; an import from `v2/src` here is a dependency from the control
 *     plane onto a tenant's bundle, which is the exact coupling §1.2 killed.
 *   • NO FIREBASE HANDLE AND NO CREDENTIAL. `createRegistryStore()` takes a
 *     subscription function. Whoever calls it supplies the connection.
 *   • NO PATH INTO A TENANT'S DATA. `dataRootFor()` returns a DESCRIPTOR of
 *     where a tenant's data lives. It cannot read it, and neither can the
 *     console: the control plane holds NO IAM ROLE in any tenant project
 *     (`docs/control-plane.md` §4.2). The only thing permitted to turn that
 *     descriptor into a read is CP-4's support broker, holding a token that a
 *     consented, time-boxed, tenant-revocable grant minted, with every access
 *     written to a history the tenant can read and Sam cannot delete.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE FAILURE THIS FILE EXISTS TO PREVENT
 * ═══════════════════════════════════════════════════════════════════════════
 * A fleet screen that shows yesterday's numbers as if they were today's.
 *
 * That is not hypothetical here. `functions/index.js:3924` — `exports.health`
 * — returns `{ok:true}` without touching Firestore, so an uptime check
 * pointed at it stays GREEN THROUGH A TOTAL DATA OUTAGE. A registry console
 * that renders `doc 74% · AR $2,140` from a report that stopped arriving
 * three days ago is the same bug with better typography, and it is worse,
 * because those numbers are specific and plausible and an operator acts on
 * them.
 *
 * So this module never hands out a bare number. `figure()` returns
 * `{ value, trusted, state }`, and `trusted` is false for every figure on a
 * tenant that has gone stale or dark or has never reported. A renderer that
 * wants to show a stale number as current has to ignore a field to do it.
 *
 * The same rule one level down, from `docs/control-plane.md` §3.1: A BLANK
 * CELL IS NEVER ALLOWED TO LOOK LIKE A ZERO. Absent fields are `null`, never
 * `0`. A tenant who has never reported and a tenant reporting genuine zeros
 * are different situations — the first is a broken emitter, the second is an
 * idle business — and rendering both as `0` costs the first ten minutes of
 * every support call that starts here.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THE CONSTANTS ARE DUPLICATED FROM functions/controlPlane.js
 * ═══════════════════════════════════════════════════════════════════════════
 * They have to be. `functions/controlPlane.js` is CommonJS, requires
 * `node:crypto`, and is deployed into a different project; a browser bundle
 * cannot import it and the console will not ship the Admin SDK.
 *
 * The duplication is GUARDED rather than trusted:
 * `v2/scripts/tenantRegistry.test.mjs` reads both files, asserts the four
 * contract constants are textually identical, asserts the field list here
 * equals `schemaLeafPaths()` there, and then runs BOTH staleness
 * implementations over the same table of ages and asserts they agree state
 * for state and label for label. That is the same technique, for the same
 * reason, as `v2/scripts/aliasing.test.mjs` §3 — which exists because on
 * 2026-05-15 three copies of a guard drifted and 27 leads were destroyed by
 * the one that was wrong.
 *
 * IF YOU EDIT A CONSTANT BELOW, EDIT ITS TWIN. The suite will tell you; the
 * point of writing it down is that you find out before the suite does.
 */

// ═══════════════════════════════════════════════════════════════════════════
// PART 1 — THE CONTRACT (mirrored from functions/controlPlane.js PART 1)
// ═══════════════════════════════════════════════════════════════════════════

/** The envelope version. A v2 is additive, or it is a new contract. */
export const CONTRACT_VERSION = "TenantReport@1";

/** Scheduled cadence. Event-driven pushes (CP-6) arrive between these. */
export const REPORT_CADENCE_MS = 60 * 60 * 1000;

/**
 * Staleness thresholds, in ms since the last accepted report.
 *
 *   fresh  ≤ 90m   one cadence plus slack for a cold start or a redeploy
 *   late   ≤ 6h    something is wrong but it could still be a scheduler blip
 *   stale  ≤ 24h   the numbers on the row are no longer describing today
 *   dark   > 24h   renders in --negative and sorts above everything
 */
export const STALE_THRESHOLDS = { fresh: 90 * 60 * 1000, late: 6 * 60 * 60 * 1000, stale: 24 * 60 * 60 * 1000 };

/** `t_` + 10 chars. Minted once, immutable, never a project id. */
export const TENANT_ID_RE = /^t_[0-9abcdefghjkmnpqrstvwxyz]{10}$/;

/**
 * The envelope's field names, by block. Mirrors `REPORT_SCHEMA` server-side —
 * the console needs the NAMES (to normalise and to iterate a detail screen);
 * it does not need the ranges, because it never validates a payload. The
 * suite asserts this list equals `schemaLeafPaths()` exactly, so a field
 * added to the envelope without a home on a screen fails the build rather
 * than quietly never being displayed.
 */
export const REPORT_FIELDS = {
  health: [
    "lastWriteAt", "lastWriteByRole", "lastOwnerWriteAt", "docBytes", "docPct",
    "jobsOpen", "jobsDone7d", "invoicesUnpaid", "arCents", "arOver45Cents",
    "revenue30dCents", "clientsTotal", "seatsActive7d", "convosAnswered7d",
    "convosAnswered28d", "stagedSendOldestHours", "photosAttachedPct7d",
    "quotesSent7d", "quotesAccepted7d", "firstInvoiceAt", "secondPaidInvoiceAt",
  ],
  usage: [
    "smsOut30d", "smsIn30d", "smsBlocked30d", "aiCalls30d", "aiInputTokens30d",
    "aiOutputTokens30d", "aiCostMicros30d", "storageBytes", "fnInvocations30d",
    "invoicesIssued30d", "activeClients30d",
    // THE META FIELD, 0–100. Not a measurement — a measurement of the
    // measurements, and the field that makes every other null in this block
    // readable. Below 100 the console must caption its blanks "not measured"
    // and must not present any figure in this block as a total. See
    // `functions/metering.js` `meterCoverage()` for how it is derived (from
    // the block that actually arrived, never from the wiring table).
    "meterCoverage",
  ],
  errors: ["count24h", "topCode", "topFingerprint", "wipeGuardTrips7d"],
  flags: ["a2pState", "stripeState", "smsEnabled", "aiEnabled", "exportProven"],
};

export const REPORT_BLOCKS = Object.keys(REPORT_FIELDS);

export function isTenantId(v) {
  return typeof v === "string" && TENANT_ID_RE.test(v);
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 2 — HONEST DEGRADATION
//
// The client twin of `stalenessOf()`. It exists separately rather than being
// read off the record because THE CONSOLE MUST RECOMPUTE AGE FROM ITS OWN
// CLOCK ON EVERY RENDER. A staleness state stored on the record at write time
// is only correct at write time — a tenant that goes dark stops writing, so
// the stored state would freeze at "fresh" exactly when it needed to change.
// That is the whole bug this module is built around, and storing the answer
// would reintroduce it.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * @returns {{state:'never'|'fresh'|'late'|'stale'|'dark', ageMs:number|null,
 *            hours:number|null, trusted:boolean, healthy:boolean,
 *            sortsFirst:boolean, label:string}}
 */
export function staleness(record, now) {
  const t = typeof now === "number" ? now : Date.now();
  const last = record && record.report ? toMs(record.report.lastReportAt) : null;

  if (last === null) {
    // NEVER REPORTED is its own state, not a very old report — a tenant
    // provisioned an hour ago whose emitter was never deployed and a tenant
    // whose app died three days ago are different problems with different
    // fixes.
    return { state: "never", ageMs: null, hours: null, trusted: false, healthy: false, sortsFirst: true, label: "no report yet" };
  }
  const ageMs = Math.max(0, t - last);
  const hours = Math.floor(ageMs / 3600000);
  if (ageMs <= STALE_THRESHOLDS.fresh) {
    return { state: "fresh", ageMs, hours, trusted: true, healthy: true, sortsFirst: false, label: "reporting" };
  }
  if (ageMs <= STALE_THRESHOLDS.late) {
    return { state: "late", ageMs, hours, trusted: true, healthy: false, sortsFirst: false, label: "late · " + hours + "h" };
  }
  if (ageMs <= STALE_THRESHOLDS.stale) {
    return { state: "stale", ageMs, hours, trusted: false, healthy: false, sortsFirst: false, label: "stale · " + hours + "h" };
  }
  const days = Math.floor(ageMs / 86400000);
  return { state: "dark", ageMs, hours, trusted: false, healthy: false, sortsFirst: true, label: "no report · " + days + "d" };
}

/**
 * The one signal CP-1 hands CP-3's `attention()` (cross-scope contract 3).
 * The sort and the alerts must consume the SAME definition of dark — two
 * definitions disagree, and Sam ends up believing the wrong one.
 */
export function darkSignal(record, now) {
  const s = staleness(record, now);
  return { score: s.sortsFirst ? 100 : s.state === "stale" ? 40 : 0, state: s.state, phrase: s.label };
}

/**
 * THE ACCESSOR EVERY SCREEN USES. There is no supported way to read a health
 * or usage number off a record except through this function, because there is
 * no supported way to render one without its trust state.
 *
 *   figure(t, 'health.docPct')
 *     → { value: 74, trusted: true,  state: 'fresh', reason: null }
 *     → { value: 74, trusted: false, state: 'dark',  reason: 'no report · 3d' }
 *     → { value: null, trusted: false, state: 'never', reason: 'no report yet' }
 *
 * `value` is `null`, never `0`, when the field was never reported. The
 * renderer's contract is: `value === null` → an em dash; `trusted === false`
 * → the number is shown muted, with `reason` next to it, or not at all.
 * Never a bare figure.
 */
export function figure(record, path, now) {
  const s = staleness(record, now);
  const value = readPath(record, path);
  const isUsage = String(path).startsWith("usage.") && path !== "usage.meterCoverage";
  const cov = record && record.usage ? record.usage.meterCoverage : null;
  const coverage = typeof cov === "number" && Number.isFinite(cov) ? cov : null;
  return {
    value: value === undefined ? null : value,
    trusted: s.trusted && value !== undefined && value !== null,
    state: s.state,
    reason: s.trusted ? null : s.label,
    // ── THE SECOND HALF OF THE ABSENCE RULE ────────────────────────────────
    // A blank in `usage` has TWO possible causes and they are opposite facts:
    // the business did none of that, or nobody counted it. `figure()` already
    // refuses to hand out an untrusted number; without this it would still
    // hand out an UNMEASURED one as if it were a measured zero, which is how a
    // business finds out its margin is negative a year late.
    //
    // `usage.meterCoverage` (0–100, from `functions/metering.js`, derived from
    // the block that actually arrived rather than from a wiring table) is the
    // field that tells them apart, and it is the reason that field is on the
    // envelope at all. Below 100 the renderer must caption the blank "not
    // measured" and must not present any figure in that block as a total.
    unmeasured: isUsage && (value === null || value === undefined) && coverage !== 100,
    coverage,
  };
}

/**
 * Defensive normalisation of a raw registry document.
 *
 * Written hostile-tolerant on purpose. The record is written by two different
 * authorities — the operator's audited actions and the ingest receiver — and
 * a console that throws on a half-written record is a console that is down
 * during exactly the incident it was built for. Missing blocks become blocks
 * of nulls; a malformed one is discarded rather than partially trusted.
 */
export function normalizeTenantRecord(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = {
    tenantId: isTenantId(r.tenantId) ? r.tenantId : null,
    schema: typeof r.schema === "number" ? r.schema : 1,
    identity: obj(r.identity),
    contacts: obj(r.contacts),
    plan: obj(r.plan),
    trial: obj(r.trial),
    promo: r.promo && typeof r.promo === "object" ? r.promo : null,
    billing: obj(r.billing),
    provisioning: normalizeProvisioning(r.provisioning),
    placement: normalizePlacement(r.placement),
    report: obj(r.report),
  };
  for (const block of REPORT_BLOCKS) {
    const src = r[block] && typeof r[block] === "object" && !Array.isArray(r[block]) ? r[block] : {};
    const clean = {};
    for (const f of REPORT_FIELDS[block]) {
      const v = src[f];
      // null, never 0 — see the header. `undefined` and a missing block
      // collapse to the same honest answer: we have not been told.
      clean[f] = v === undefined ? null : v;
    }
    out[block] = clean;
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 3 — PLACEMENT: THE ONLY PLACE A PROJECT ID EXISTS
//
// `docs/control-plane.md` §2.1: the registry is keyed by a minted `tenantId`;
// where the data physically lives is one mutable field. Keying by project id
// is invisible for ten tenants and catastrophic at the eleventh — it loses
// continuity of health history, usage trend, support notes, and the audit log
// of every time anyone looked at that tenant's data, which is the one artefact
// that must survive a migration untouched.
//
// The two rules that follow are enforced here:
//   1. Nothing outside `placement` may contain a project id — deep links are
//      COMPUTED at render time by `consoleLinks()`, never stored.
//   2. Exactly one function knows where a tenant's data lives. Under shared
//      infrastructure `dataRootFor()` starts prefixing `dataPrefix` and every
//      caller is byte-unchanged.
// ═══════════════════════════════════════════════════════════════════════════

export const PLACEMENT_MODES = ["dedicated", "shared"];

export function normalizePlacement(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  return {
    mode: PLACEMENT_MODES.includes(p.mode) ? p.mode : "dedicated",
    projectId: typeof p.projectId === "string" ? p.projectId : "",
    dataPrefix: typeof p.dataPrefix === "string" && p.dataPrefix ? p.dataPrefix : "cwc",
    region: typeof p.region === "string" ? p.region : "",
    appOrigin: typeof p.appOrigin === "string" ? p.appOrigin : "",
  };
}

/**
 * THE ONE RESOLVER. Returns a descriptor — a project id and a document path —
 * and nothing that can read anything. See the header: the console holds no
 * IAM role in any tenant project, so knowing where the data is confers no
 * ability to open it. That separation is what makes the consent story in §4
 * true rather than decorative.
 */
export function dataRootFor(placement) {
  const p = normalizePlacement(placement);
  return { projectId: p.projectId, root: p.dataPrefix, doc: p.dataPrefix + "/data", shared: p.mode === "shared" };
}

/**
 * The escape hatch on the tenant detail screen: links to the consoles an
 * operator actually needs at 7am. Computed, never stored — rule 1 above.
 *
 * These open Google's and Stripe's own consoles, where Sam's access is
 * governed by his own IAM and his own login. That is deliberate: the alternative
 * (proxying tenant data through the control plane so it can be viewed
 * in-console) would be an unconsented read path wearing a convenience label.
 */
export function consoleLinks(placement) {
  const p = normalizePlacement(placement);
  const id = encodeURIComponent(p.projectId || "");
  if (!p.projectId) return { firestore: null, functions: null, usage: null, app: p.appOrigin || null };
  return {
    firestore: `https://console.firebase.google.com/project/${id}/firestore`,
    functions: `https://console.firebase.google.com/project/${id}/functions`,
    usage: `https://console.firebase.google.com/project/${id}/usage`,
    app: p.appOrigin || null,
  };
}

/**
 * The client twin of the CI rule. Used by the suite, and available to the
 * console for a self-check on a record it is about to render.
 *
 * The heuristic is deliberately narrow — an exact search for project ids the
 * caller already knows about. A shape-matching net would fire on legitimate
 * values (`identity.trade` holds things like 'window-cleaning'), and a test
 * that cries wolf is a test somebody deletes.
 */
export function findProjectIdLeaks(record, knownProjectIds) {
  const known = (knownProjectIds || []).filter(Boolean);
  const hits = [];
  walk(record, "");
  return hits;

  function walk(node, path) {
    // Two sanctioned exemptions, mirrored from controlPlane.js: `placement`
    // is where a project id belongs, and `report.serviceAccountEmail` embeds
    // one inside a credential's own name — an IDENTITY, not a LOCATION.
    // Nothing computes a path from either of them except dataRootFor().
    if (path === "placement" || path.startsWith("placement.")) return;
    if (path === "report.serviceAccountEmail") return;
    if (typeof node === "string") {
      for (const id of known) if (node.includes(id)) hits.push({ path, value: node });
      return;
    }
    if (Array.isArray(node)) { node.forEach((v, i) => walk(v, path + "[" + i + "]")); return; }
    if (node && typeof node === "object") {
      for (const k of Object.keys(node)) walk(node[k], path ? path + "." + k : k);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 4 — THE CONSOLE WRITES NOTHING DIRECTLY
//
// `docs/control-plane.md` §5.1: every console action is a server callable
// that writes its audit line IN THE SAME TRANSACTION, and if the log write
// fails the action fails. A client-side Firestore write from the console
// would be an action with no audit line — which is precisely the class of
// event the ops log exists to make impossible.
//
// So the writable-path list here is EMPTY, on purpose, and the guard is
// exported so CP-5's `withOpsLog()` wrapper and its suite can assert against
// a real thing rather than a convention. The absence of a write path is the
// feature; this constant is how it stays absent.
// ═══════════════════════════════════════════════════════════════════════════

export const CONSOLE_WRITABLE_PATHS = Object.freeze([]);

export function assertConsoleWriteForbidden(path) {
  throw new Error(
    "the control console does not write to Firestore directly (attempted: " + String(path) +
    "). Every mutation goes through an audited callable — see docs/control-plane.md §5.1."
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 5 — PROVISIONING: THE WORK THAT IS NOT CODE
//
// Under project-per-tenant every gate below is an OWNER ACTION with real
// calendar time attached, and none of them are shortened by software. A
// carrier's A2P 10DLC queue does not care that a progress bar exists. So the
// registry RECORDS what has happened and shows what has not; it never pretends
// to perform any of it, and neither does the console.
//
// ─── THE TWO THINGS THIS PART EXISTS TO GET RIGHT ──────────────────────────
//
// 1. THE LONG POLE IS STARTED AT PROVISIONING, NOT AT GO-LIVE. `a2pBrand` and
//    `a2pCampaign` are a carrier queue measured in WEEKS. Filed on the day of
//    the first call they run in the background while the operator learns the
//    app; filed at go-live they ARE the go-live date. `startAt` is on every
//    gate for that reason, and `provisioningState()` reports a2p wait time as
//    a first-class number rather than as one unchecked box among eight.
//
// 2. "NOT FULLY PROVISIONED" IS NOT "CANNOT WORK". A Canadian operator can
//    quote, schedule, complete a job, issue an invoice and be PAID by
//    e-transfer with zero integrations, zero secrets and zero approval queues.
//    A readiness model that reports 3-of-8 as "not ready" tells Sam to sit on
//    his hands for three weeks and tells the operator they bought something
//    broken. `capabilities` separates what is blocked from what is not, and
//    `canStartWorking` is deliberately true long before `complete` is.
//
// ─── THE FOURTH COPY OF ONE LIST ───────────────────────────────────────────
// These keys exist in four places: `provisioning.checklist` in
// `functions/controlPlane.js` (newTenantRecord), `HUMAN_WORK` in
// `functions/tenant.js`, `GATES` in the ops console's Provision screen, and
// here. Three of those are unavoidable — different runtimes, different
// bundles. `v2/scripts/provision-tenant.mjs --stage=selfcheck` reads all four
// off disk and exits non-zero on any difference, which is the same technique,
// for the same reason, as the drift guard in §1 of this module's own suite.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The gates, in the order they must actually happen.
 *
 * `why` is rendered on screen and not hidden in a tooltip: the cost of each
 * one being skipped is the reason the checklist exists, and a checklist whose
 * items are unexplained becomes a list people tick.
 */
export const PROVISIONING_GATES = Object.freeze([
  Object.freeze({
    key: "region", label: "region chosen", owner: "sam",
    startAt: "before-the-database", days: [0, 0], blocks: ["everything"],
    why: "immutable after the database is created — the only migration is export and import",
  }),
  Object.freeze({
    key: "twilioAccount", label: "their own Twilio account", owner: "operator",
    startAt: "the-call", days: [0, 1], blocks: ["sms", "campaigns"],
    why: "their sends bill to them and their sending reputation stays theirs",
  }),
  Object.freeze({
    key: "a2pBrand", label: "A2P brand filed", owner: "carrier",
    startAt: "the-call", days: [1, 7], blocks: ["sms", "campaigns"],
    why: "a carrier queue nothing shortens — file at contract signature, not at go-live",
  }),
  Object.freeze({
    key: "a2pCampaign", label: "A2P campaign approved", owner: "carrier",
    startAt: "after-brand", days: [3, 21], blocks: ["sms", "campaigns"],
    why: "until it clears, sends are silently filtered and the tenant thinks the app is broken",
  }),
  Object.freeze({
    key: "stripeKeys", label: "their own Stripe keys", owner: "operator",
    startAt: "before-go-live", days: [0, 2], blocks: ["cards"],
    why: "money moves between their customer and them — never through the platform",
  }),
  Object.freeze({
    key: "dpaSigned", label: "DPA signed", owner: "sam",
    startAt: "before-first-import", days: [0, 3], blocks: ["importCustomers"],
    why: "this is somebody else's customers' personal information from the first import",
  }),
  Object.freeze({
    key: "exportProven", label: "export proven", owner: "sam",
    startAt: "before-go-live", days: [0, 1], blocks: ["holdTheirBook"],
    why: "an export nobody has run is not a promise you can make about someone's business",
  }),
  Object.freeze({
    key: "restoreDrill", label: "restore drill performed", owner: "sam",
    startAt: "before-go-live", days: [0, 1], blocks: ["holdTheirBook"],
    why: "a backup you have never restored is a belief, not a backup",
  }),
]);

export const PROVISIONING_GATE_KEYS = Object.freeze(PROVISIONING_GATES.map((g) => g.key));

/** Longest plausible A2P campaign wait before it is a stuck filing rather than
 *  a slow one. 21 days is the top of the observed range; past it, somebody has
 *  to phone the carrier, and the console should say so instead of showing a
 *  number that grows forever. */
export const A2P_ESCALATE_DAYS = 21;

/**
 * Defensive normalisation of the `provisioning` block.
 *
 * A GATE THAT IS NOT `true` IS NOT DONE. That asymmetry is deliberate and it
 * is the opposite of the absence rule one level up: for a REPORTED FIGURE,
 * absence must never render as zero, because a business with no data and a
 * business with genuine zeros are different situations. For a SAFETY GATE,
 * absence and "not done" are the same situation, and the only safe reading of
 * "I have no record that the restore drill happened" is that it did not.
 */
export function normalizeProvisioning(raw) {
  // `identityGaps` is normalised alongside the checklist below — see
  // `normalizeIdentityGaps`, and note the three-state answer it gives.
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const src = obj(p.checklist);
  const at = obj(p.checklistAt);
  const checklist = {};
  const checklistAt = {};
  for (const k of PROVISIONING_GATE_KEYS) {
    checklist[k] = src[k] === true;
    checklistAt[k] = toMs(at[k]);
  }
  return {
    checklist,
    checklistAt,
    blockedOn: Array.isArray(p.blockedOn) ? p.blockedOn.filter((s) => typeof s === "string") : [],
    /**
     * WHAT THE OPERATOR STILL OWES THEIR OWN WORKSPACE — field NAMES from the
     * closed vocabulary in `functions/controlPlane.js` `IDENTITY_GAP_KEYS`,
     * written once by `createTenant` and never by the ingest channel.
     *
     * THREE STATES, NOT TWO, AND THE THIRD IS THE POINT. `[]` means nothing is
     * outstanding. A non-empty array means those fields are unset — the normal
     * state of a workspace signed up at 11pm, and the reason the first support
     * call happens. `null` means THIS ROW PREDATES THE FIELD and we have not
     * been told either way. Collapsing `null` into `[]` would render an
     * unknown as "complete", which is the absence rule failing on the one
     * block an operator acts on directly.
     */
    identityGaps: Array.isArray(p.identityGaps)
      ? [...new Set(p.identityGaps.filter((s) => typeof s === "string"))].sort()
      : null,
    startedAt: toMs(p.startedAt),
    /** When the A2P brand was filed. The clock the operator actually cares
     *  about, and the one nobody remembers to look up when the call comes in. */
    a2pFiledAt: toMs(p.a2pFiledAt),
    notes: typeof p.notes === "string" ? p.notes : "",
  };
}

/**
 * What is true about this tenant's setup right now.
 *
 * Pure, and scored against a caller-supplied clock for the same reason
 * `staleness()` is: an elapsed-days figure computed at write time is only
 * correct at write time, and an A2P wait that froze at "2 days" three weeks
 * ago is exactly the class of lie this module exists to refuse.
 *
 * @returns {{complete:boolean, done:number, total:number,
 *            blocking:Array<object>, next:object|null,
 *            capabilities:object, canStartWorking:boolean,
 *            a2pWaitDays:number|null, a2pStuck:boolean, phrase:string}}
 */
export function provisioningState(record, now) {
  const t = typeof now === "number" ? now : Date.now();
  const p = normalizeProvisioning(record && record.provisioning);
  const c = p.checklist;
  const blocking = PROVISIONING_GATES.filter((g) => !c[g.key]);
  const done = PROVISIONING_GATES.length - blocking.length;

  const sms = c.twilioAccount && c.a2pBrand && c.a2pCampaign;
  const capabilities = {
    // See the header. This one is not a gate and never becomes one: an
    // e-transfer invoice needs nothing but the operator's own identity, which
    // is collected at intake and lives in their workspace, not here.
    invoices: true,
    etransfer: true,
    sms,
    campaigns: sms,
    cards: c.stripeKeys,
    importCustomers: c.dpaSigned,
    holdTheirBook: c.exportProven && c.restoreDrill,
  };

  const a2pWaitDays = p.a2pFiledAt === null || c.a2pCampaign
    ? null
    : Math.floor(Math.max(0, t - p.a2pFiledAt) / 86400000);
  const a2pStuck = a2pWaitDays !== null && a2pWaitDays > A2P_ESCALATE_DAYS;

  const next = blocking.length ? blocking[0] : null;
  const phrase = blocking.length === 0
    ? "fully provisioned"
    : a2pStuck
      ? "A2P stuck · " + a2pWaitDays + "d — phone the carrier"
      : done + " of " + PROVISIONING_GATES.length + " · next: " + next.label;

  return {
    complete: blocking.length === 0,
    done,
    total: PROVISIONING_GATES.length,
    blocking,
    next,
    capabilities,
    // The operator can run their business today. TRUE THE MOMENT THE WORKSPACE
    // EXISTS — nothing on the checklist gates it, and saying otherwise turns a
    // three-week carrier queue into three weeks of a paying customer waiting.
    canStartWorking: true,
    a2pWaitDays,
    a2pStuck,
    phrase,
  };
}

// ───────────────────────────────────────────────────────────────────────────
// PLACEMENT, BEFORE IT EXISTS
//
// `normalizePlacement()` above reads a placement off a record. These two write
// one — or rather, check one somebody is about to write, which is the only
// moment the region can still be changed.
// ───────────────────────────────────────────────────────────────────────────

/** Firestore locations that keep a Canadian operator's customers' data in
 *  Canada. Not a hard requirement — it is a differentiator and the cleanest
 *  answer to the cross-border disclosure PIPEDA requires — so a placement
 *  outside them is a WARNING, never a refusal. */
export const CANADIAN_REGIONS = Object.freeze(["northamerica-northeast1", "northamerica-northeast2"]);

/**
 * Everything wrong with a placement, worst first. Empty means it is safe to
 * create the database.
 *
 * THE FIRST ENTRY IS THE ONLY IRREVERSIBLE ONE IN THE WHOLE PROVISIONING PATH.
 * A Firestore database's location cannot be changed after creation; the only
 * migration is export and import, which for a tenant with a live book is a
 * scheduled outage. Everything else on this list is a text edit.
 *
 * @returns {Array<{field:string, severity:'stop'|'warn', message:string}>}
 */
export function placementIssues(placement, opts) {
  const p = normalizePlacement(placement);
  const houseProjectId = (opts && opts.houseProjectId) || "cwc-pro-34d0f";
  const out = [];
  if (!p.region) {
    out.push({ field: "region", severity: "stop",
      message: "No region. It is immutable after the database is created — decide it before, not after." });
  } else if (!CANADIAN_REGIONS.includes(p.region)) {
    out.push({ field: "region", severity: "warn",
      message: "Region " + p.region + " is outside Canada. Legal, but it is a cross-border disclosure the privacy policy has to make, and it cannot be changed later." });
  }
  if (!p.projectId) {
    out.push({ field: "projectId", severity: "stop", message: "No project id — there is nowhere for this tenant's data to live." });
  } else if (p.projectId === houseProjectId) {
    // THE PRIME DIRECTIVE, as an assertion. cwc-pro-34d0f is a real company's
    // live book and is never the test bed or a tenant's home.
    out.push({ field: "projectId", severity: "stop",
      message: "That is the house's own live project. A tenant is NEVER placed in it." });
  }
  if (p.mode === "dedicated" && p.dataPrefix !== "cwc") {
    out.push({ field: "dataPrefix", severity: "warn",
      message: "A dedicated project uses the 'cwc' root the product already reads. A different prefix is a shared-infrastructure shape in a dedicated project." });
  }
  if (p.mode === "shared" && p.dataPrefix === "cwc") {
    out.push({ field: "dataPrefix", severity: "stop",
      message: "Shared mode with the 'cwc' prefix would put this tenant on top of another tenant's document." });
  }
  if (!p.appOrigin) {
    out.push({ field: "appOrigin", severity: "warn", message: "No app origin — the console cannot link the operator to their own app." });
  } else if (!/^https:\/\//.test(p.appOrigin)) {
    out.push({ field: "appOrigin", severity: "stop", message: "App origin must be https." });
  }
  return out;
}

/**
 * The migration, expressed as the diff it actually is.
 *
 * `docs/control-plane.md` §2.1 claims moving a tenant from project-per-tenant
 * to shared infrastructure is "an edit to four fields inside `placement`".
 * This function is that claim made executable: hand it the before and after,
 * and it returns exactly which fields move. If it ever returns a field outside
 * `placement`, the registry has been keyed by physical location somewhere and
 * the health history, the usage trend, the support notes and the audit log of
 * every time anyone looked at that tenant's data are about to be orphaned.
 *
 * @returns {{changed:Array<{field:string, from:*, to:*}>, safe:boolean, refusal:string|null}}
 */
export function placementMigration(record, nextPlacement) {
  const from = normalizePlacement(record && record.placement);
  const to = normalizePlacement(nextPlacement);
  const changed = [];
  for (const f of ["mode", "projectId", "dataPrefix", "region", "appOrigin"]) {
    if (from[f] !== to[f]) changed.push({ field: f, from: from[f], to: to[f] });
  }
  let refusal = null;
  if (!isTenantId(record && record.tenantId)) {
    refusal = "this record has no minted tenantId — there is no identity for the history to stay attached to";
  } else if (from.region && to.region && from.region !== to.region) {
    // Not forbidden, but it is not a field edit: the data has to be exported
    // and imported, and saying so here stops it being discovered mid-window.
    refusal = "region changed — a Firestore location is immutable, so this is an export/import migration and a scheduled outage, not a placement edit";
  }
  return { changed, safe: refusal === null, refusal };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 6 — THE LIVE STORE
//
// A FACTORY, NOT A MODULE-LEVEL SINGLETON, and the reason is a named bug
// class rather than taste. `docs/crewdocket-readiness.md` §5.5 catalogues the
// module-singleton caches in this codebase that bleed across an identity
// switch (the day-keyed weather cache, the fixed-key AI thread). A control
// console switches between tenants all day; a singleton registry cache is the
// same bug with higher stakes, because the thing that bleeds is one
// business's numbers onto another business's screen — one keystroke away from
// Sam writing tenant B's fix into tenant A's book (§4.6, the wrong-tenant
// guard, which is designed first precisely because it is the worst failure).
//
// A factory also keeps this file importable by a plain `node` test: the runes
// live inside the function body, so nothing evaluates at import time. Every
// pure function above is therefore covered by
// `v2/scripts/tenantRegistry.test.mjs` running with zero dependencies —
// which is the difference between a suite that exists and a suite that would
// have needed a Svelte compiler harness and so never got written.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * @param {object} opts
 * @param {(cb:(rows:Array<object>)=>void, onError:(e:Error)=>void)=>()=>void} opts.subscribe
 *        Supplied by the caller — typically a Firestore `onSnapshot` on the
 *        control project's `tenants` collection. This module never opens a
 *        connection and never holds a credential.
 * @param {()=>number} [opts.now]
 */
export function createRegistryStore(opts) {
  const subscribe = opts && opts.subscribe;
  const clock = (opts && opts.now) || (() => Date.now());

  const s = $state({
    /** Normalised records. Never raw documents — see normalizeTenantRecord. */
    tenants: [],
    /** When THIS CLIENT last heard from the registry. */
    syncedAt: null,
    /** True once a first snapshot has landed; false is "we do not know yet". */
    loaded: false,
    error: null,
    /**
     * The console's own connection state. Distinct from a tenant's staleness
     * on purpose: "we cannot see the registry" and "the registry says this
     * tenant is dark" are different facts, and collapsing them would let a
     * dropped websocket render as a fleet-wide outage.
     */
    connected: false,
  });

  let stop = null;
  if (typeof subscribe === "function") {
    stop = subscribe(
      (rows) => {
        s.tenants = (Array.isArray(rows) ? rows : []).map(normalizeTenantRecord);
        s.syncedAt = clock();
        s.loaded = true;
        s.connected = true;
        s.error = null;
      },
      (err) => {
        // The rows already on screen are NOT cleared. They are the last thing
        // we knew, they are still true as of syncedAt, and every figure drawn
        // from them is already gated by staleness. Blanking the fleet on a
        // transient error would hide the tenants an operator is mid-triage on.
        s.connected = false;
        s.error = err ? String(err.message || err) : "registry subscription failed";
      }
    );
  }

  return {
    get state() { return s; },
    /** The fleet screen's one query, absence-first. */
    get fleet() {
      const now = clock();
      return [...s.tenants].sort((a, b) => {
        const da = darkSignal(a, now).score;
        const db = darkSignal(b, now).score;
        // Absence outranks everything CP-3's attention() can produce, which
        // tops out at 100 for the same reason. Ties fall through to name so
        // the list does not shuffle between renders.
        if (da !== db) return db - da;
        return String(a.identity.businessName || "").localeCompare(String(b.identity.businessName || ""));
      });
    },
    byId(tenantId) { return s.tenants.find((t) => t.tenantId === tenantId) || null; },
    stop() { if (stop) { stop(); stop = null; } s.connected = false; },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 7 — helpers (kept private-ish; exported only where the suite needs it)
// ═══════════════════════════════════════════════════════════════════════════

function obj(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }

/** ISO string or epoch ms → epoch ms. Anything else → null. Twin of the server's. */
export function toMs(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v);
  if (typeof v === "string" && v) {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return null;
}

function readPath(obj0, dotted) {
  let cur = obj0;
  for (const part of String(dotted).split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}
