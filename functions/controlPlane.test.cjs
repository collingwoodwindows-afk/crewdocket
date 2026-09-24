/**
 * functions/controlPlane.test.cjs — the control plane's data spine, pinned.
 *
 *   node functions/controlPlane.test.cjs
 *
 * THE ONE QUESTION THIS ANSWERS: can a tenant project that is fully
 * compromised do anything to the registry beyond lying about itself?
 *
 * `docs/control-plane.md` §7 names the first test this scope must write —
 * "an authenticated tenant cannot write outside health/usage — not plan, not
 * billing, not placement" — so that is §1 below, before anything else. The
 * rest of the file is the same question asked from other directions: can it
 * read, can it replay, can it double-count, can it smuggle a customer's name
 * in, can it impersonate its neighbour, can it make silence look like health.
 *
 * WHY A SUITE AND NOT A CODE REVIEW. Every property here is invisible in
 * normal operation and only observable on the day someone is attacking, or
 * the day a well-meaning change quietly removes one. A comment cannot fail
 * CI. The specific thing this suite is defending is other people's customer
 * data: the registry's blast radius is "a list of ten businesses" only for as
 * long as the envelope stays closed and the write allowlist stays honoured.
 *
 * Zero dependencies, zero network, zero credentials. `controlPlane.js` takes
 * its database and its token verifier as arguments precisely so this file can
 * drive the whole pipeline with plain objects.
 */
const path = require("path");
const fs = require("fs");
const CP = require(path.join(__dirname, "controlPlane.js"));

let pass = 0, fail = 0;
const failures = [];
function ok(label, cond, detail = "") {
  if (cond) { pass++; return; }
  fail++; failures.push(label + (detail ? "  — " + detail : ""));
}
function eq(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  ok(label, g === w, "got " + g + " want " + w);
}
function throws(label, fn, re) {
  try { fn(); ok(label, false, "did not throw"); }
  catch (e) { ok(label, !re || re.test(e.message), "threw: " + e.message); }
}

// ───────────────────────────────────────────────────────────────────────────
// fixtures
// ───────────────────────────────────────────────────────────────────────────
const NOW = Date.parse("2026-08-02T18:00:00.000Z");
const TID = "t_a1b2c3d4e5";
const OTHER = "t_z9y8x7w6v5";
const SA = "platform-report@crewdocket-t-acme.iam.gserviceaccount.com";
const OTHER_SA = "platform-report@crewdocket-t-borden.iam.gserviceaccount.com";

function record(over) {
  const r = CP.newTenantRecord({
    tenantId: TID, businessName: "Acme Exterior", ownerEmail: "dana@acme.test",
    serviceAccountEmail: SA, now: "2026-06-01T00:00:00.000Z",
    placement: { mode: "dedicated", projectId: "crewdocket-t-acme", dataPrefix: "cwc", region: "northamerica-northeast1", appOrigin: "https://acme.crewdocket.com" },
  });
  return Object.assign(r, over || {});
}

function envelope(over) {
  const e = {
    v: 1, tenantId: TID, sentAt: NOW - 60000, buildId: "9a3f21c",
    health: { docBytes: 781000, docPct: 74.5, jobsOpen: 12, convosAnswered7d: 6, convosAnswered28d: 52, arCents: 214000, stagedSendOldestHours: 30, lastWriteByRole: "owner", lastWriteAt: NOW - 900000 },
    usage: { smsOut30d: 412, aiCostMicros30d: 41230000, invoicesIssued30d: 38, activeClients30d: 61 },
    errors: { count24h: 3, topCode: "unavailable", topFingerprint: "ab12cd34", wipeGuardTrips7d: 0 },
    flags: { a2pState: "approved", stripeState: "live", smsEnabled: true, aiEnabled: true },
  };
  return Object.assign(e, over || {});
}

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
function readPath(o, dotted) {
  let cur = o;
  for (const p of dotted.split(".")) { if (cur == null || typeof cur !== "object") return undefined; cur = cur[p]; }
  return cur;
}
function setPath(o, dotted, v) {
  const parts = dotted.split(".");
  let cur = o;
  for (let i = 0; i < parts.length - 1; i++) { if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {}; cur = cur[parts[i]]; }
  cur[parts[parts.length - 1]] = v;
}
function deletePath(o, dotted) {
  const parts = dotted.split(".");
  let cur = o;
  for (let i = 0; i < parts.length - 1; i++) { if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") return; cur = cur[parts[i]]; }
  delete cur[parts[parts.length - 1]];
}

/** A fifty-line Firestore. mergeFields semantics matter, so they are real. */
function makeDb(seed) {
  const docs = new Map(Object.entries(seed || {}));
  function applySet(p, data, opts) {
    const prev = docs.get(p) || {};
    if (opts && opts.mergeFields) {
      const next = clone(prev);
      for (const f of opts.mergeFields) {
        const v = readPath(data, f);
        if (v === undefined) deletePath(next, f); else setPath(next, f, clone(v));
      }
      docs.set(p, next);
    } else if (opts && opts.merge) {
      docs.set(p, Object.assign(clone(prev), clone(data)));
    } else docs.set(p, clone(data));
  }
  const ref = (p) => ({
    path: p,
    async get() { const d = docs.get(p); return { exists: !!d, data: () => clone(d) }; },
    async create(data) {
      if (docs.has(p)) { const e = new Error("already exists"); e.code = 6; throw e; }
      docs.set(p, clone(data));
    },
    async set(data, opts) { applySet(p, data, opts); },
  });
  return {
    docs,
    doc: ref,
    async runTransaction(fn) {
      return fn({ get: (r) => r.get(), set: (r, data, opts) => applySet(r.path, data, opts) });
    },
  };
}

const goodToken = async () => ({ email: SA, email_verified: true });
const otherToken = async () => ({ email: OTHER_SA, email_verified: true });

async function post(db, body, verifyToken = goodToken, now = NOW, headers = { authorization: "Bearer x" }) {
  return CP.ingestReport({ db, verifyToken, headers, rawBody: JSON.stringify(body), now });
}

// Everything below runs inside one async main: the pipeline sections drive a
// real (fake-backed) promise chain, and CommonJS has no top-level await.
main();
async function main() {

// ═══════════════════════════════════════════════════════════════════════════
// §1 — THE FIRST TEST. An authenticated tenant cannot write outside
//      health/usage/errors/flags. Not plan. Not billing. Not placement.
//
// This is the property the whole channel rests on: ingest is authenticated,
// so every other defence assumes the caller is who they say they are. What
// stops a legitimate-but-hostile emitter is the extent of the write, and the
// extent of the write is data (INGEST_WRITABLE) rather than a habit.
// ═══════════════════════════════════════════════════════════════════════════
{
  const forbidden = ["plan", "billing", "placement", "trial", "promo", "identity", "contacts", "provisioning", "report.serviceAccountEmail", "tenantId", "schema"];
  for (const f of forbidden) {
    ok("allowlist excludes " + f, !CP.INGEST_WRITABLE.some((w) => w === f || w.startsWith(f + ".")),
      "INGEST_WRITABLE contains a path under " + f);
  }
  ok("allowlist is exactly the schema leaves plus six report meta fields",
    CP.INGEST_WRITABLE.length === CP.schemaLeafPaths().length + 6);

  // The plan builder refuses, loudly, rather than trimming.
  throws("planning a write to plan.priceCents throws",
    () => CP.assertPlanIsAllowed({ path: "tenants/" + TID, mergeFields: ["plan.priceCents"] }, TID), /forbidden field/);
  throws("planning a write to billing.state throws",
    () => CP.assertPlanIsAllowed({ path: "tenants/" + TID, mergeFields: ["billing.state"] }, TID), /forbidden field/);
  throws("planning a write to placement.projectId throws",
    () => CP.assertPlanIsAllowed({ path: "tenants/" + TID, mergeFields: ["placement.projectId"] }, TID), /forbidden field/);
  throws("planning a write to report.serviceAccountEmail throws",
    () => CP.assertPlanIsAllowed({ path: "tenants/" + TID, mergeFields: ["report.serviceAccountEmail"] }, TID), /forbidden field/);
  throws("planning a write into another tenant's tree throws",
    () => CP.assertPlanIsAllowed({ path: "tenants/" + OTHER, mergeFields: [] }, TID), /outside the tenant/);
  throws("planning a write into the ops log throws",
    () => CP.assertPlanIsAllowed({ path: "opsLog/abc", mergeFields: [] }, TID), /outside the tenant/);

  // And end to end: a payload that TRIES is planned as if it had not.
  const hostile = envelope({
    plan: { priceCents: 0, tier: "free" },
    billing: { state: "active", lifetimeCents: 9999999 },
    placement: { projectId: "attacker-project" },
    identity: { businessName: "not yours" },
  });
  const v = CP.validateReport({ body: hostile, tenantId: TID, now: NOW, lastSentAtMs: null });
  ok("hostile top-level blocks are dropped, not stored", v.ok && ["plan", "billing", "placement", "identity"].every((k) => v.dropped.includes(k)));
  const plan = CP.planReportWrites({ tenantId: TID, report: v.report, receivedAtMs: NOW, lastSentAtMs: null, acceptedSentAts: [] });
  const recordWrite = plan.find((w) => w.path === "tenants/" + TID);
  ok("no forbidden field reached the plan",
    recordWrite.mergeFields.every((f) => CP.INGEST_WRITABLE.includes(f)));
  ok("every planned path is inside the tenant's own tree",
    plan.every((w) => w.path === "tenants/" + TID || w.path.startsWith("tenants/" + TID + "/")));
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 — IDENTITY. The migration-critical assertion, and the neighbour attack.
//
// The assertion must read "is this SA authorised for this tenantId" (a lookup
// on the record), NEVER "does this SA's project id match this tenant's
// project id" (true today by coincidence, false the moment one shared emitter
// reports for many tenants). §2.4 of the design calls this the one-line
// difference between tenant eleven costing an afternoon and costing a quarter.
// ═══════════════════════════════════════════════════════════════════════════
{
  const r = record();
  ok("registered SA is authorised", CP.authorizeReport({ record: r, tenantId: TID, tokenEmail: SA }).ok);
  eq("a NEIGHBOUR's SA is refused",
    CP.authorizeReport({ record: r, tenantId: TID, tokenEmail: OTHER_SA }).code, "identity-not-registered");
  eq("an unknown tenant is refused", CP.authorizeReport({ record: null, tenantId: OTHER, tokenEmail: SA }).code, "no-such-tenant");
  eq("a record with no reporting identity is refused",
    CP.authorizeReport({ record: record({ report: { serviceAccountEmail: null } }), tenantId: TID, tokenEmail: SA }).code, "no-reporting-identity");
  eq("an unverified token email is refused",
    CP.authorizeReport({ record: r, tenantId: TID, tokenEmail: SA, tokenEmailVerified: false }).code, "email-unverified");
  eq("a malformed tenant id is refused", CP.authorizeReport({ record: r, tenantId: "cwc-pro-34d0f", tokenEmail: SA }).code, "bad-tenant-id");
  eq("an offboarded tenant can no longer report",
    CP.authorizeReport({ record: record({ billing: { state: "deleted" } }), tenantId: TID, tokenEmail: SA }).code, "offboarded");

  // The suffix attack: a lookalike project whose SA address ENDS WITH the
  // right string. Exact match only — no domain or suffix matching, ever.
  ok("a lookalike SA suffix is refused",
    !CP.authorizeReport({ record: r, tenantId: TID, tokenEmail: "x@evil-crewdocket-t-acme.iam.gserviceaccount.com" }).ok);
  ok("case differences in the SA are tolerated (a paste with a capital must not take a tenant dark)",
    CP.authorizeReport({ record: r, tenantId: TID, tokenEmail: SA.toUpperCase() }).ok);

  // THE MIGRATION PROPERTY. Authorisation must not consult placement at all.
  const shared = record({
    placement: CP.newPlacement({ mode: "shared", projectId: "crewdocket-shared", dataPrefix: "tenants/" + TID }),
    report: { serviceAccountEmail: ["fleet-report@crewdocket-shared.iam.gserviceaccount.com", SA] },
  });
  ok("under shared infrastructure one SA may serve many tenants",
    CP.authorizeReport({ record: shared, tenantId: TID, tokenEmail: "fleet-report@crewdocket-shared.iam.gserviceaccount.com" }).ok);
  ok("the old per-project SA still works during a migration",
    CP.authorizeReport({ record: shared, tenantId: TID, tokenEmail: SA }).ok);
  const mismatched = record({ placement: CP.newPlacement({ mode: "dedicated", projectId: "totally-unrelated-project" }) });
  ok("authorisation never compares project ids",
    CP.authorizeReport({ record: mismatched, tenantId: TID, tokenEmail: SA }).ok,
    "a project-id comparison would have refused this");
  const srcText = fs.readFileSync(path.join(__dirname, "controlPlane.js"), "utf8");
  const authBody = srcText.slice(srcText.indexOf("function authorizeReport"), srcText.indexOf("function validateReport"));
  ok("authorizeReport's body does not mention placement or projectId",
    !/placement|projectId/.test(authBody), "the identity assertion has grown a project comparison");
}

// ═══════════════════════════════════════════════════════════════════════════
// §3 — THE ENVELOPE IS CLOSED. No free strings, ever.
//
// This is the mechanical form of the invariant in §2.2 of the design: the
// registry never holds a tenant's customer PII. Every field is a number, a
// timestamp, a boolean, or a value from a closed enum; the only two strings
// that survive are shape-checked hex. An exception MESSAGE is deliberately
// absent — it is the single most reliable way a customer's name, address or
// phone number ends up somewhere nobody meant to put it.
// ═══════════════════════════════════════════════════════════════════════════
{
  const kinds = new Set();
  for (const block of CP.REPORT_BLOCKS) for (const f of Object.keys(CP.REPORT_SCHEMA[block])) kinds.add(CP.REPORT_SCHEMA[block][f].kind);
  eq("every field kind is closed", [...kinds].sort(), ["bool", "enum", "hex", "int", "ms", "num"]);

  const smuggle = envelope({
    health: Object.assign(envelope().health, { clientName: "Blair Monaco", note: "call 705-555-0134" }),
    errors: Object.assign(envelope().errors, { message: "TypeError on client Blair Monaco (blair@example.com)" }),
    ownerNote: "the customer at 14 Maple St is angry",
  });
  const v = CP.validateReport({ body: smuggle, tenantId: TID, now: NOW, lastSentAtMs: null });
  ok("PII-shaped unknown keys are dropped", v.ok && v.dropped.includes("errors.message") && v.dropped.includes("health.clientName") && v.dropped.includes("ownerNote"));
  const flat = JSON.stringify(v.report);
  for (const leak of ["Blair", "Maple", "example.com", "705-555"]) {
    ok("the clean report contains no '" + leak + "'", !flat.includes(leak));
  }
  // A free-text error message has no home at all — there is no field to put
  // it in even if an emitter wanted to.
  ok("there is no message-shaped field anywhere in the schema",
    !CP.schemaLeafPaths().some((p) => /message|text|name|note|body|address|phone|email/i.test(p.split(".")[1])),
    "a string field has appeared in the envelope");

  // topFingerprint is a HASH, shape-checked. A message pasted into it is a
  // rejected payload, not a stored string.
  const bad = CP.validateReport({ body: envelope({ errors: { topFingerprint: "TypeError: Blair is not a function" } }), tenantId: TID, now: NOW });
  eq("a non-hex fingerprint rejects the payload", bad.code, "bad-field:errors.topFingerprint");
  const badBuild = CP.validateReport({ body: envelope({ buildId: "Blair Monaco's laptop" }), tenantId: TID, now: NOW });
  eq("a non-hex buildId rejects the payload", badBuild.code, "bad-buildId");
}

// ═══════════════════════════════════════════════════════════════════════════
// §4 — CLAMP vs REJECT. Soft overflow is clamped; nonsense is refused whole.
//
// The design leaves this ambiguous ("clamped … and rejected as a whole
// payload if outside them") and it has to be resolved to be code. Rejecting a
// whole payload because one counter is implausibly large would blind the
// console to a tenant PRECISELY WHEN something has gone wrong with them.
// Rejecting nonsense is right, because nonsense means a broken emitter or a
// forger, and the safest record of that hour is no record — which surfaces
// honestly as staleness rather than as a plausible fiction.
// ═══════════════════════════════════════════════════════════════════════════
{
  const big = CP.validateReport({ body: envelope({ usage: { smsOut30d: 999999999 } }), tenantId: TID, now: NOW });
  ok("an implausibly large count is clamped, not refused", big.ok && big.clamped.includes("usage.smsOut30d"));
  eq("clamped to the ceiling", big.report.usage.smsOut30d, CP.REPORT_SCHEMA.usage.smsOut30d.max);

  for (const [label, patch, code] of [
    ["NaN", { health: { jobsOpen: NaN } }, "bad-field:health.jobsOpen"],
    ["Infinity", { health: { jobsOpen: Infinity } }, "bad-field:health.jobsOpen"],
    ["a string count", { health: { jobsOpen: "12" } }, "bad-field:health.jobsOpen"],
    ["a negative count", { health: { jobsOpen: -1 } }, "bad-field:health.jobsOpen"],
    ["an enum outside the set", { flags: { a2pState: "totally-approved" } }, "bad-field:flags.a2pState"],
    ["a non-boolean flag", { flags: { smsEnabled: "yes" } }, "bad-field:flags.smsEnabled"],
    ["a year-3000 timestamp", { health: { lastWriteAt: 99999999999999 } }, "bad-field:health.lastWriteAt"],
    ["a block that is an array", { usage: [1, 2, 3] }, "bad-block:usage"],
  ]) {
    const r = CP.validateReport({ body: envelope(patch), tenantId: TID, now: NOW });
    eq("nonsense refused: " + label, r.code, code);
  }

  // AR may legitimately be negative — a customer who overpaid or holds a
  // credit. A min of 0 here would clamp a real figure into a lie.
  const credit = CP.validateReport({ body: envelope({ health: { arCents: -12500 } }), tenantId: TID, now: NOW });
  ok("a negative AR is accepted as-is", credit.ok && credit.report.health.arCents === -12500);
  // docPct above 100 is the state that matters most — past the ceiling every
  // write in the app fails at once.
  const over = CP.validateReport({ body: envelope({ health: { docPct: 104.2 } }), tenantId: TID, now: NOW });
  ok("docPct over 100 survives", over.ok && over.report.health.docPct === 104.2);

  // Absent → null, never 0. A tenant that never reported a field and a tenant
  // reporting a genuine zero are different facts.
  const sparse = CP.validateReport({ body: { v: 1, tenantId: TID, sentAt: NOW }, tenantId: TID, now: NOW });
  ok("an empty envelope is legal", sparse.ok);
  eq("an unreported field is null, not zero", sparse.report.usage.smsOut30d, null);
  eq("blankBlock is all nulls", Object.values(CP.blankBlock("usage")).every((v) => v === null), true);
}

// ═══════════════════════════════════════════════════════════════════════════
// §5 — IDEMPOTENCY. A retry must not double-count usage.
//
// Two independent defences, because one is a single point of failure and this
// one has an incident behind it: `functions/index.js:1535`, where a Formspree
// redelivery spawned duplicate lead rows and re-appended the same note line
// on every attempt.
//   1. levels, not deltas — replaying an envelope is a no-op by construction
//   2. the receipt claim — create() is atomic, so a redelivery short-circuits
// ═══════════════════════════════════════════════════════════════════════════
{
  // Comments are stripped first: this file's own prose says the word
  // "increment" repeatedly, on purpose, and a grep that cannot tell code from
  // commentary is a grep that gets neutered the first time it cries wolf.
  const src = fs.readFileSync(path.join(__dirname, "controlPlane.js"), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  ok("the receiver contains no increment()", !/\bincrement\s*\(/.test(code),
    "an increment has appeared — retry-safety is gone and the bill is wrong in a direction nobody audits");
  ok("the receiver contains no FieldValue", !/FieldValue/.test(code));
  ok("the module has no top-level require (it must stay copyable into the control project)",
    !/^const\s+\w+\s*=\s*require\(/m.test(code));

  // Same envelope twice, through the real pipeline.
  const db = makeDb({ ["tenants/" + TID]: record() });
  const body = envelope();
  const first = await post(db, body);
  eq("first delivery is accepted", first.status, 202);
  const afterFirst = clone(db.docs.get("tenants/" + TID));
  const second = await post(db, body);
  eq("redelivery is deduped, not double-applied", second.status, 200);
  eq("the record is byte-identical after the redelivery", clone(db.docs.get("tenants/" + TID)), afterFirst);
  eq("usage did not double", db.docs.get("tenants/" + TID).usage.smsOut30d, 412);
  eq("the monthly meter did not double", db.docs.get("tenants/" + TID + "/usage/2026-08").last.smsOut30d, 412);

  // A REPLAY of an older snapshot must not roll the record backwards.
  const older = envelope({ sentAt: NOW - 7200000, usage: { smsOut30d: 1 } });
  const replay = await post(db, older);
  eq("an older report is refused", replay.status, 400);
  eq("the record still holds the newer figure", db.docs.get("tenants/" + TID).usage.smsOut30d, 412);

  // A NEWER report moves it, and the meter's peak keeps the high-water mark
  // even when the rolling window falls.
  await post(db, envelope({ sentAt: NOW - 30000, usage: { smsOut30d: 300 } }), goodToken, NOW);
  eq("a newer report updates the level", db.docs.get("tenants/" + TID).usage.smsOut30d, 300);
  eq("the monthly peak is max-folded, not overwritten", db.docs.get("tenants/" + TID + "/usage/2026-08").peak.smsOut30d, 412);

  // A field that STOPS being reported must be cleared, not left looking
  // current — mergeFields, not merge. Same class of bug as a stale health
  // check, one level down.
  await post(db, { v: 1, tenantId: TID, sentAt: NOW - 10000 }, goodToken, NOW);
  eq("a vanished field is cleared", db.docs.get("tenants/" + TID).usage.smsOut30d, null);

  // The plan is a pure function of its inputs.
  const p1 = CP.planReportWrites({ tenantId: TID, report: CP.validateReport({ body, tenantId: TID, now: NOW }).report, receivedAtMs: NOW, lastSentAtMs: null, acceptedSentAts: [] });
  const p2 = CP.planReportWrites({ tenantId: TID, report: CP.validateReport({ body, tenantId: TID, now: NOW }).report, receivedAtMs: NOW, lastSentAtMs: null, acceptedSentAts: [] });
  eq("the write plan is deterministic", p1, p2);
  eq("the receipt id is deterministic", CP.receiptId(TID, 123), CP.receiptId(TID, 123));
  ok("misses is computed from timestamps, never incremented",
    CP.planReportWrites({ tenantId: TID, report: p1[1] && CP.validateReport({ body, tenantId: TID, now: NOW }).report, receivedAtMs: NOW, lastSentAtMs: NOW - 5 * 3600000, acceptedSentAts: [] })
      .find((w) => w.path === "tenants/" + TID).data.report.misses === 3);
}

// ═══════════════════════════════════════════════════════════════════════════
// §6 — THE RECEIVER AS AN ORACLE. It must answer nothing.
//
// An ingest endpoint that tells you WHY it refused is a read oracle bolted to
// the side of the registry: it would let a compromised tenant enumerate which
// tenantIds exist. Unknown tenant and wrong service account return the same
// status and the same body.
// ═══════════════════════════════════════════════════════════════════════════
{
  const db = makeDb({ ["tenants/" + TID]: record() });
  const wrongSa = await post(db, envelope(), otherToken);
  const noSuchTenant = await post(db, envelope({ tenantId: OTHER }), goodToken);
  eq("wrong SA and unknown tenant return the same status", wrongSa.status, noSuchTenant.status);
  eq("…and the same body", wrongSa.body, noSuchTenant.body);
  eq("the refusal body carries no detail", wrongSa.body, CP.REFUSED_BODY);
  eq("the acceptance body carries no registry state", (await post(db, envelope())).body, CP.ACCEPTED_BODY);
  ok("nothing was written for the refused calls", !db.docs.has("tenants/" + OTHER));

  // Cross-tenant write attempt: valid token for tenant A, body claiming B.
  const db2 = makeDb({ ["tenants/" + TID]: record(), ["tenants/" + OTHER]: CP.newTenantRecord({ tenantId: OTHER, serviceAccountEmail: OTHER_SA }) });
  const cross = await post(db2, envelope({ tenantId: OTHER }), goodToken);
  eq("tenant A cannot report as tenant B", cross.status, 403);
  eq("…and B's record is untouched", db2.docs.get("tenants/" + OTHER).usage.smsOut30d, null);

  // Missing / malformed credentials.
  eq("no bearer header", (await post(db, envelope(), goodToken, NOW, {})).status, 403);
  const throwingVerifier = async () => { throw new Error("invalid signature"); };
  eq("a token that fails verification", (await post(db, envelope(), throwingVerifier)).status, 403);

  // Body size, before parsing.
  const huge = { ...envelope(), pad: "x".repeat(CP.MAX_BODY_BYTES) };
  eq("an oversized body is refused", (await post(db, huge)).status, 400);
  eq("an unparseable body is refused",
    (await CP.ingestReport({ db, verifyToken: goodToken, headers: { authorization: "Bearer x" }, rawBody: "{nope", now: NOW })).status, 400);

  // Rate limit: the ring is a set of accepted timestamps, so it cannot be
  // inflated by a retry.
  const db3 = makeDb({ ["tenants/" + TID]: record() });
  let last = 0;
  for (let i = 0; i < CP.RATE_MAX_PER_WINDOW + 2; i++) {
    last = (await post(db3, envelope({ sentAt: NOW - 100000 + i * 1000 }), goodToken, NOW)).status;
  }
  eq("a loop is rate limited", last, 429);
  ok("the ring is capped", db3.docs.get("tenants/" + TID).report.acceptedSentAts.length <= CP.RATE_MAX_PER_WINDOW);
}

// ═══════════════════════════════════════════════════════════════════════════
// §7 — HONEST DEGRADATION. Silence never reads as health.
//
// The failure being prevented is live in this codebase: `exports.health` at
// functions/index.js:3924 returns {ok:true} without touching Firestore, so it
// is green during a total data outage. Staleness is derived from wall-clock
// time and the ABSENCE of evidence — a tenant cannot report itself fresh, it
// can only BE fresh by arriving.
// ═══════════════════════════════════════════════════════════════════════════
{
  const at = (ms) => record({ report: { lastReportAt: new Date(NOW - ms).toISOString() } });
  const cases = [
    ["never reported", record({ report: {} }), "never", false],
    ["10 minutes", at(10 * 60000), "fresh", true],
    ["89 minutes", at(89 * 60000), "fresh", true],
    ["3 hours", at(3 * 3600000), "late", false],
    ["7 hours", at(7 * 3600000), "stale", false],
    ["23 hours", at(23 * 3600000), "stale", false],
    ["3 days", at(3 * 86400000), "dark", false],
    ["3 weeks", at(21 * 86400000), "dark", false],
  ];
  for (const [label, rec, state, healthy] of cases) {
    const s = CP.stalenessOf(rec, NOW);
    eq("staleness " + label, s.state, state);
    eq("healthy " + label, s.healthy, healthy);
    ok("never healthy without a recent report: " + label, !(s.healthy && !s.trusted));
  }
  eq("a dark tenant sorts first", CP.stalenessOf(at(3 * 86400000), NOW).sortsFirst, true);
  eq("a never-reported tenant sorts first", CP.stalenessOf(record({ report: {} }), NOW).sortsFirst, true);
  eq("dark carries the age in words", CP.stalenessOf(at(3 * 86400000), NOW).label, "no report · 3d");
  eq("never is its own state, not a very old report", CP.stalenessOf(record({ report: {} }), NOW).label, "no report yet");
  eq("stale figures are marked untrusted", CP.stalenessOf(at(9 * 3600000), NOW).trusted, false);
  eq("dark outranks anything attention() can produce", CP.darkSignal(at(3 * 86400000), NOW).score, 100);
  ok("a healthy tenant contributes nothing to attention", CP.darkSignal(at(60000), NOW).score === 0);
  // The clock is the console's, not the record's: a record cannot store
  // "fresh" and have it stay true.
  ok("staleness is recomputed from now, not read off the record",
    CP.stalenessOf(at(0), NOW + 3 * 86400000).state === "dark");
}

// ═══════════════════════════════════════════════════════════════════════════
// §8 — IDENTITY MINTING AND PLACEMENT.
//
// The registry is keyed by a minted tenantId; where the data lives is one
// mutable field. Project-keying is invisible at ten tenants and catastrophic
// at the eleventh — it loses continuity of the audit log of every time anyone
// looked at that tenant's data, which is the artefact that must survive a
// migration untouched.
// ═══════════════════════════════════════════════════════════════════════════
{
  const seen = new Set();
  let badShape = 0;
  for (let i = 0; i < 3000; i++) {
    const id = CP.mintTenantId();
    if (!CP.TENANT_ID_RE.test(id)) badShape++;
    seen.add(id);
  }
  eq("3000 minted ids all match the shape", badShape, 0);
  eq("3000 mints, no collision", seen.size, 3000);
  ok("the alphabet has no ambiguous glyphs", !/[ilou]/.test(CP.TENANT_ID_ALPHABET));
  ok("ids are not sequential or name-derived",
    ![...seen].some((id) => id.includes("acme")));

  // Uniform distribution: masking to 5 bits over a 32-char alphabet is
  // rejection-free, so no character may be systematically rarer.
  const counts = {};
  for (let i = 0; i < 20000; i++) { const c = CP.mintTenantId()[2]; counts[c] = (counts[c] || 0) + 1; }
  eq("every alphabet character appears", Object.keys(counts).length, 32);

  eq("shortCode strips ambiguous glyphs", CP.shortCodeFrom("Ionic Ollie Inc"), "NCLL");
  eq("shortCode pads a short name", CP.shortCodeFrom("Bo"), "BXXX");

  const r = record();
  eq("a fresh record has no project id outside placement",
    CP.findProjectIdLeaks(r, { knownProjectIds: ["crewdocket-t-acme"] }), []);
  const denormalised = record();
  denormalised.provisioning.notes = "see crewdocket-t-acme for the twilio config";
  const leaks = CP.findProjectIdLeaks(denormalised, { knownProjectIds: ["crewdocket-t-acme"] });
  eq("a denormalised project id is caught", leaks.length, 1);
  eq("…and named", leaks[0].path, "provisioning.notes");

  // The one resolver, in both eras.
  eq("dedicated placement resolves to the fat doc",
    CP.dataRootFor({ mode: "dedicated", projectId: "crewdocket-t-acme", dataPrefix: "cwc" }),
    { projectId: "crewdocket-t-acme", root: "cwc", doc: "cwc/data", shared: false });
  eq("shared placement resolves under the tenant prefix",
    CP.dataRootFor({ mode: "shared", projectId: "crewdocket-shared", dataPrefix: "tenants/" + TID }),
    { projectId: "crewdocket-shared", root: "tenants/" + TID, doc: "tenants/" + TID + "/data", shared: true });

  // THE RECORD IS COUNTS, NOT ROWS. `clientsTotal` and `jobsOpen` are exactly
  // what belongs here; a LIST of clients or jobs is exactly what does not.
  // The mechanical form of that distinction is: no array on a tenant record
  // may contain an object. A customer book is an array of objects, and so is
  // every other shape that would smuggle one in.
  const objArrays = [];
  (function walk(node, p) {
    if (Array.isArray(node)) {
      if (node.some((x) => x && typeof x === "object")) objArrays.push(p);
      return;
    }
    if (node && typeof node === "object") for (const k of Object.keys(node)) walk(node[k], p ? p + "." + k : k);
  })(r, "");
  eq("no array on the record carries objects (counts, never rows)", objArrays, []);
  eq("health starts as nulls, not zeros", r.health.docBytes, null);
  eq("the contract version is stamped", r.report.contractVersion, CP.CONTRACT_VERSION);
}

// ───────────────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log("\nFAILURES:");
  for (const f of failures) console.log("  x " + f);
}
console.log(`\ncontrol plane registry: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

}
