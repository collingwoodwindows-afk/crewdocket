/**
 * functions/controlPlane.js — THE TENANT REGISTRY AND ITS INGEST PIPELINE.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS FILE IS
 * ═══════════════════════════════════════════════════════════════════════════
 * The data spine of the CrewDocket control plane, per `docs/control-plane.md`
 * §2 (scope CP-1). It owns four things and nothing else:
 *
 *   1. THE RECORD SHAPE — what a `tenants/{tenantId}` document is, who is
 *      allowed to write each half of it, and the `tenantId` minter.
 *   2. THE ENVELOPE — `TenantReport@1`, closed, versioned, numbers-only.
 *   3. THE RECEIVER — verify → authorize → validate → clamp → drop → plan →
 *      write, with idempotency that survives a retry storm.
 *   4. HONEST DEGRADATION — `stalenessOf()`, the function that makes a tenant
 *      who stopped reporting look WRONG instead of looking fine.
 *
 * It owns no UI, no alerting, no support access, no billing action. Those are
 * CP-3, CP-6, CP-4 and CP-5. If a change to this file needs to know what a
 * screen looks like, the change belongs somewhere else.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY IT LIVES IN `functions/` TODAY, AND WHERE IT IS GOING
 * ═══════════════════════════════════════════════════════════════════════════
 * `docs/control-plane.md` §7 places the receiver in `functions-control/` in a
 * SEPARATE Firebase project (`crewdocket-control`), because a control plane
 * that shares an Auth pool or a database with any tenant is not a control
 * plane. That project does not exist yet — it is open question 1 (the region
 * choice is immutable after the database is created, so it is Sam's call, not
 * an agent's).
 *
 * So this module is written to be MOVED, not rewritten:
 *
 *   • ZERO module-scope `require()`. Nothing here imports firebase-admin,
 *     firebase-functions, or anything else. Every dependency — the database,
 *     the token verifier, the clock, the logger — is passed in. Copying this
 *     file into another project is a `cp`, and a test can drive the entire
 *     pipeline with plain objects and no credentials.
 *   • NO TRANSPORT. `ingestReport()` takes headers and a raw body and returns
 *     `{status, body}`. It is mounted on `onRequest` by whoever deploys it.
 *     A handler that knows about `res.json` cannot be unit-tested without a
 *     fake HTTP server, and the thing worth testing here is the decision, not
 *     the socket.
 *
 * Until that project exists, deploying this file into the TENANT project's
 * functions would be a mistake: the receiver must not run inside a tenant.
 * Nothing in `functions/index.js` imports it, deliberately. It is here so the
 * contract is in version control and CP-2 (the emitter) has something real to
 * compile against — cross-scope contract 1 in §7.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE FOUR REQUIREMENTS, AND WHERE EACH ONE IS ENFORCED
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * (a) A TENANT CAN REPORT WITHOUT THAT CHANNEL BECOMING A WAY TO READ OR
 *     WRITE ANOTHER TENANT.  → PART 5 (authorize) and PART 6 (the write
 *     allowlist). Spelled out in full under THE ATTACKER MODEL below.
 *
 * (b) IT DEGRADES HONESTLY.  → PART 8. A tenant that stops reporting is
 *     `stale` or `dark`, with the age in the state, and every figure it
 *     carries is marked untrusted. There is no code path that turns silence
 *     into health.
 *
 * (c) IDEMPOTENT WRITES.  → PART 6. Two independent defences, because one is
 *     a single point of failure: the envelope carries LEVELS, never DELTAS,
 *     so replaying it is a no-op by construction; and a receipt document is
 *     claimed with `create()` before any write happens, so a redelivery
 *     short-circuits. There is not one `increment()` in this file and a test
 *     asserts that by reading the source.
 *
 * (d) IT WORKS IDENTICALLY WHETHER THE TENANT IS A SEPARATE PROJECT OR A PATH
 *     PREFIX IN A SHARED ONE.  → PART 2 (`placement`) and PART 5. The
 *     identity assertion is "is this service account authorised for this
 *     tenantId", a lookup against the record — NEVER "does this service
 *     account's project id equal this tenant's project id", a coincidence
 *     that happens to hold today and stops holding at tenant eleven.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE ATTACKER MODEL — say it out loud, because "it's authenticated" is not
 * an answer
 * ═══════════════════════════════════════════════════════════════════════════
 * Assume a tenant project is fully compromised: the attacker has its service
 * account and can mint Google-signed OIDC tokens as that identity, for any
 * audience, forever, and can put anything in a request body.
 *
 * WHAT THEY CAN DO — accept these, they are the cost of the channel:
 *   • LIE ABOUT THEMSELVES. Report any numbers they like for their own
 *     tenantId. Consequence, and it is the reason this is written down: no
 *     control-plane number that came from an envelope may ever be treated as
 *     PROOF. Usage is evidence in a billing conversation, not a verdict; and
 *     no automatic destructive action (suspend, delete, charge) may ever fire
 *     off a self-reported figure. That constraint belongs to CP-5/CP-6 and is
 *     recorded here because this is where the untrustworthiness originates.
 *   • Make their own row look healthy while they are on fire. Which is why
 *     ABSENCE (PART 8) is computed by the RECEIVER from wall-clock time and
 *     cannot be reported away: a tenant cannot claim to be fresh, it can only
 *     BE fresh by actually arriving.
 *   • Spend their own rate limit.
 *
 * WHAT THEY CANNOT DO — these are the properties the code has to hold:
 *   • READ ANYTHING. The response body is a constant. It never echoes the
 *     record, never echoes what was stored, never reports which field was
 *     rejected, and never differs between "no such tenant" and "wrong service
 *     account". An ingest endpoint that answers questions is a read oracle
 *     bolted to the side of the registry.
 *   • WRITE ANOTHER TENANT. The `tenantId` in the body is not trusted; it is
 *     matched against the registry record whose `report.serviceAccountEmail`
 *     equals the VERIFIED token email. Two tenants cannot share an emitter
 *     identity by accident, because registration is one-to-one and enforced
 *     at provisioning (PART 3).
 *   • WRITE ANYTHING OUTSIDE `health`/`usage`/`errors`/`flags` AND FOUR
 *     `report.*` META FIELDS. Not `plan`, not `billing`, not `placement`, not
 *     `trial`, not `promo`, not notes, not the ops log. The allowlist is
 *     data, not a code review: every write this module plans carries an
 *     explicit `mergeFields` array, and any path outside `INGEST_WRITABLE`
 *     makes the plan itself throw. `docs/control-plane.md` §7 names this the
 *     first test to write; it is §1 of controlPlane.test.cjs.
 *   • REPLAY. `sentAt` must be strictly greater than the last accepted one,
 *     and the receipt claim catches an exact redelivery first.
 *   • WIDEN THE SCHEMA. Unknown keys are dropped, not stored. An emitter that
 *     starts sending a new field cannot silently grow the registry — and, far
 *     more to the point, cannot smuggle a customer's name into it.
 *   • REACH THE TENANT'S OWN DATA THROUGH THIS PATH. There is no read path
 *     here at all, in either direction. Support access is CP-4, it is
 *     consented, time-boxed and audited, and it does not touch this file.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE INVARIANT THAT OUTRANKS EVERY CONVENIENCE IN THIS FILE
 * ═══════════════════════════════════════════════════════════════════════════
 *   THE REGISTRY NEVER HOLDS A TENANT'S CUSTOMER PII. Not a name, not an
 *   address, not a phone number, not a message body, not a free-text field
 *   that could contain one.
 *
 * `docs/control-plane.md` §2.2 argues why (the control plane's own breach
 * blast radius becomes "a list of ten businesses" instead of "ten complete
 * customer books"). This file is where it stops being a promise: EVERY field
 * of `TenantReport@1` is a number, a timestamp, a boolean, or a value from a
 * closed enum. The only strings that survive validation are `buildId` (a git
 * sha, shape-checked as hex) and `errors.topFingerprint` (a hash, shape-
 * checked as hex). There is deliberately NO error message field — an
 * exception string is the single most reliable way a customer's name, address
 * or phone number ends up somewhere nobody meant to put it.
 *
 * When a code is not enough to diagnose a problem, the answer is a consented
 * support session, not a wider envelope. Anyone adding a string field here is
 * making that trade on behalf of ten businesses' customers.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * INCIDENTS THIS DESIGN IS ANSWERING (all of them from this codebase)
 * ═══════════════════════════════════════════════════════════════════════════
 * • THE FORMSPREE REDELIVERY, `functions/index.js:1535`. A retried webhook
 *   spawned a duplicate lead row, and a retry with a phone re-appended the
 *   same line to the notes on every attempt. The fix there was to claim a
 *   stable submission id with `create()` before doing any work. The receipt
 *   claim in PART 6 is the same defence, chosen for the same reason: a push
 *   channel with retries WILL redeliver, and "we'll notice" is not a design.
 * • THE LEAD WIPE, 2026-05-15 (`v2/scripts/aliasing.test.mjs`). 27 leads were
 *   destroyed because a guard measured the wrong field name and read a
 *   catastrophic loss as growth. That is why this file's write plan is an
 *   explicit path list rather than "merge this object": a write whose extent
 *   is implicit is a write nobody is checking.
 * • THE SHARED SECRET, `docs/security-review.md` §4.1. One `CWC_APP_SECRET`
 *   does four jobs in the live codebase and two of them receive it in a QUERY
 *   STRING (`functions/index.js` formspreeLead, emailInbound), which means it
 *   is in request logs at every hop. The ingest channel therefore has NO
 *   shared secret at all: identity is a Google-signed OIDC token bound to the
 *   emitting service account. There is nothing to leak, nothing to rotate,
 *   and nothing a tenant can copy out of one project to impersonate another.
 * • THE FAKE HEALTH CHECK, `functions/index.js:3924`. `exports.health`
 *   returns `{ok:true}` without touching Firestore, so it is green during a
 *   total data outage. `stalenessOf()` in PART 8 is deliberately the
 *   opposite: it derives its answer from the absence of evidence, not from
 *   anyone's assertion that things are fine.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE DATABASE ADAPTER (what `db` must provide)
 * ═══════════════════════════════════════════════════════════════════════════
 *   db.doc(path)                 → { get(), create(data), set(data, opts) }
 *   db.runTransaction(fn)        → fn(tx) with tx.get(ref) / tx.set(ref,…)
 * The Firestore Admin SDK satisfies this as-is. So does a fifty-line fake,
 * which is exactly how the test suite drives it.
 *
 * `set(data, {mergeFields})` is used rather than `{merge:true}` on purpose:
 * mergeFields writes EXACTLY the listed paths and deletes a listed path that
 * is absent from the data. A plain merge cannot clear a field that vanished
 * from an envelope, so a number that stopped being reported would sit on the
 * record forever looking current — the same class of bug as a stale health
 * check, one level down.
 */

"use strict";

// ═══════════════════════════════════════════════════════════════════════════
// PART 1 — THE CONTRACT CONSTANTS
//
// These four values are duplicated in `v2/src/lib/tenantRegistry.svelte.js`,
// because a browser bundle cannot require a CommonJS file out of `functions/`
// and a control console will not ship the Admin SDK. The duplication is
// deliberate and it is GUARDED: `v2/scripts/tenantRegistry.test.mjs` reads
// both files off disk and fails if any of them drift. Same technique, and the
// same justification, as the three-copy wipe-guard rule in
// `v2/scripts/aliasing.test.mjs`.
// ═══════════════════════════════════════════════════════════════════════════

/** The envelope version. A v2 is additive, or it is a new contract. */
const CONTRACT_VERSION = "TenantReport@1";

/** Scheduled cadence. Event-driven pushes (CP-6) arrive between these. */
const REPORT_CADENCE_MS = 60 * 60 * 1000;

/**
 * Staleness thresholds, in ms since the last accepted report.
 *
 *   fresh  ≤ 90m   one cadence plus slack for a cold start or a redeploy
 *   late   ≤ 6h    something is wrong but it could still be a scheduler blip
 *   stale  ≤ 24h   the numbers on the row are no longer describing today
 *   dark   > 24h   `docs/control-plane.md` §3.1: renders in --negative and
 *                  sorts above everything, because missing data is the
 *                  loudest signal, not the quietest
 */
const STALE_THRESHOLDS = { fresh: 90 * 60 * 1000, late: 6 * 60 * 60 * 1000, stale: 24 * 60 * 60 * 1000 };

/** `t_` + 10 chars. Minted once, immutable, never a project id. */
const TENANT_ID_RE = /^t_[0-9abcdefghjkmnpqrstvwxyz]{10}$/;

// ═══════════════════════════════════════════════════════════════════════════
// PART 2 — IDENTITY AND PLACEMENT
//
// THE DECISION THAT MAKES THE MIGRATION SURVIVABLE (`docs/control-plane.md`
// §2.1): the registry is keyed by a `tenantId` the control plane MINTS. It is
// never the Firebase project id, never the domain, never the business name.
// Where the tenant's data physically lives is ONE MUTABLE FIELD.
//
// The tempting shortcut — key by project id, since today there is exactly one
// project per tenant — is invisible for ten tenants and catastrophic at the
// eleventh. A project-keyed registry loses continuity of health history,
// usage trend, support notes, and the audit log of every time anyone looked
// at their data. The one artefact that must survive a migration untouched is
// the record of what was done to them.
//
// Migrating a tenant to shared infrastructure is therefore an edit to four
// fields inside `placement` plus `report.serviceAccountEmail`. The receiver,
// the registry and the console are byte-unchanged.
// ═══════════════════════════════════════════════════════════════════════════

const TENANT_ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"; // Crockford-ish: no i, l, o, u
const TENANT_ID_LENGTH = 10; // 32^10 = 50 bits
const PLACEMENT_MODES = ["dedicated", "shared"];

/**
 * Mint a tenant id. 50 bits of entropy from a CSPRNG.
 *
 * NOT sequential and NOT derived from the business name, for two unrelated
 * reasons that both matter: a sequential id tells anyone who sees one how
 * many customers CrewDocket has, and a name-derived id would have to change
 * when a business is renamed — which is the one thing an identifier must
 * never do.
 *
 * The alphabet drops i/l/o/u so a code read down a phone line has no
 * ambiguous characters. Lowercase only: Firestore document ids are
 * case-sensitive and a support call that hinges on capitalisation is a
 * support call that did not need to happen.
 *
 * @param {{ randomBytes?: (n:number)=>Uint8Array }} [deps]
 */
function mintTenantId(deps) {
  const rnd = (deps && deps.randomBytes) || defaultRandomBytes;
  // Rejection-free because 256 % 32 === 0: every byte maps to exactly 8
  // alphabet positions, so masking to 5 bits is uniform. (A modulo against a
  // non-power-of-two alphabet would bias the low characters — small, real,
  // and the kind of thing nobody ever revisits.)
  const bytes = rnd(TENANT_ID_LENGTH);
  let out = "t_";
  for (let i = 0; i < TENANT_ID_LENGTH; i++) out += TENANT_ID_ALPHABET[bytes[i] & 31];
  return out;
}

function defaultRandomBytes(n) {
  // Lazy require keeps module scope dependency-free (see the header) while
  // still refusing to fall back to Math.random, which is not a secret source
  // and would make ids guessable.
  return require("node:crypto").randomBytes(n);
}

function isTenantId(v) {
  return typeof v === "string" && TENANT_ID_RE.test(v);
}

/**
 * The four-character human code used for exactly one thing: the type-to-
 * confirm guard on a support WRITE (`docs/control-plane.md` §4.6). It is not
 * an identifier, nothing joins on it, and it may be changed freely.
 *
 * Ambiguous glyphs are stripped (I/O/0/1) because the whole point is that a
 * human retypes it correctly under pressure while looking at another
 * business's data.
 */
function shortCodeFrom(businessName) {
  const clean = String(businessName || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/[IO01]/g, "");
  if (clean.length >= 4) return clean.slice(0, 4);
  return (clean + "XXXX").slice(0, 4);
}

/**
 * Build and validate a `placement`. THE ONLY PLACE A PROJECT ID IS ALLOWED TO
 * LIVE on a tenant record.
 *
 *   mode        'dedicated' today (project-per-tenant, tenants 1–10),
 *               'shared' later. The only field the migration flips.
 *   projectId   the Firebase project holding their data.
 *   dataPrefix  'cwc' today — the fat document root the product already uses.
 *               Under shared infrastructure this becomes 'tenants/t_xxxxx'
 *               and NOTHING ELSE CHANGES.
 *   region      immutable after the database is created. Recorded because
 *               getting it wrong is unfixable without an export/import.
 *   appOrigin   where their crew opens the app; the console links to it and
 *               never proxies it.
 */
function newPlacement(input) {
  const p = input || {};
  const mode = PLACEMENT_MODES.includes(p.mode) ? p.mode : "dedicated";
  return {
    mode,
    projectId: str(p.projectId, 64),
    dataPrefix: str(p.dataPrefix, 128) || "cwc",
    region: str(p.region, 40),
    appOrigin: str(p.appOrigin, 200),
  };
}

/**
 * THE ONE RESOLVER (`docs/control-plane.md` §2.1 rule 2). No other function
 * on either side of the control plane may construct a path into a tenant's
 * data. Under shared infrastructure this function starts prefixing
 * `dataPrefix` and every caller is unchanged.
 *
 * It returns a DESCRIPTOR, never a live handle and never a credential. Being
 * able to say where the data is is not the same as being able to read it —
 * the control plane holds no IAM role in any tenant project, by design
 * (`docs/control-plane.md` §4.2), and the only thing allowed to turn this
 * descriptor into an actual read is CP-4's support broker, holding a token
 * that a consented, time-boxed grant minted.
 */
function dataRootFor(placement) {
  const p = newPlacement(placement);
  if (p.mode === "shared") {
    return { projectId: p.projectId, root: p.dataPrefix, doc: p.dataPrefix + "/data", shared: true };
  }
  return { projectId: p.projectId, root: p.dataPrefix, doc: p.dataPrefix + "/data", shared: false };
}

/**
 * CI RULE (`docs/control-plane.md` §2.1 rule 1): nothing outside `placement`
 * may contain a project id. Deep links to the Firebase / Stripe / Twilio
 * consoles are COMPUTED from `placement` at render time, never stored.
 *
 * Two modes, because one is precise and the other is a net:
 *   • knownProjectIds — exact substring search. Strong, and the one that
 *     actually fires the day someone denormalises `projectId` onto the record
 *     "so the fleet screen doesn't have to look it up."
 *   • shape heuristic — a lowercase hyphenated GCP-shaped token. Cheap, and
 *     honestly imprecise: `identity.trade` legitimately holds values like
 *     'window-cleaning', so it is skipped by default. Widening the heuristic
 *     until it is exact would produce a test that fails on real data, and a
 *     test that cries wolf gets deleted.
 */
const PROJECT_ID_SHAPE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
// `report.serviceAccountEmail` is the second sanctioned exception and it is a
// real one, not an oversight: today's emitter identity IS project-bound
// (`platform-report@crewdocket-t-acme.iam.gserviceaccount.com`), so the
// project id is inside the credential's own name. It is exempt because it is
// an IDENTITY, not a LOCATION — nothing computes a path from it, and under
// shared infrastructure it becomes one shared SA serving many tenants without
// any other field changing. `identity.trade` is exempt because it legitimately
// holds hyphenated lowercase values like 'window-cleaning' that the shape
// heuristic cannot distinguish from a project id.
const LEAK_IGNORE_PATHS = ["placement", "identity.trade", "report.serviceAccountEmail"];

function findProjectIdLeaks(record, opts) {
  const known = ((opts && opts.knownProjectIds) || []).filter(Boolean);
  const ignore = (opts && opts.ignorePaths) || LEAK_IGNORE_PATHS;
  const hits = [];
  walk(record, "");
  return hits;

  function walk(node, path) {
    if (ignore.some((ig) => path === ig || path.startsWith(ig + "."))) return;
    if (typeof node === "string") {
      for (const id of known) if (node.includes(id)) hits.push({ path, value: node, why: "known project id" });
      if (!known.length && PROJECT_ID_SHAPE.test(node) && node.includes("-")) {
        hits.push({ path, value: node, why: "project-id shape" });
      }
      return;
    }
    if (Array.isArray(node)) { node.forEach((v, i) => walk(v, path + "[" + i + "]")); return; }
    if (node && typeof node === "object") {
      for (const k of Object.keys(node)) walk(node[k], path ? path + "." + k : k);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 3 — THE RECORD SHAPE
//
// Grouped by WHO WRITES IT, because that is what determines its trust level.
// This grouping is not documentation, it is the security model: PART 6's
// allowlist is derived from it, so "who may write this field" has exactly one
// answer and it is in one place.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The initial record. Written once by the provisioning action — which is
 * CP-5's, and audited there; this module owns the SHAPE, not the act.
 *
 * Everything the tenant can influence starts empty. Nothing about their
 * business's customers is here, ever (see the invariant in the header).
 */
function newTenantRecord(input) {
  const i = input || {};
  const now = i.now || new Date().toISOString();
  const businessName = str(i.businessName, 120);
  return {
    tenantId: isTenantId(i.tenantId) ? i.tenantId : mintTenantId(),
    schema: 1,

    // ── operator-written: the identity half ──────────────────────────────
    identity: {
      businessName,
      legalName: str(i.legalName, 160),
      trade: str(i.trade, 60),
      ownerName: str(i.ownerName, 120),
      timezone: str(i.timezone, 60) || "America/Toronto",
      createdAt: now,
      shortCode: str(i.shortCode, 4) || shortCodeFrom(businessName),
    },
    // Contact details for the OPERATOR of the business — Sam's customer, a
    // person he already has a commercial relationship with. This is the only
    // personal information the registry holds, it is the tenant's own, and it
    // is never their customers'.
    contacts: {
      ownerEmail: str(i.ownerEmail, 160),
      ownerPhoneE164: str(i.ownerPhoneE164, 20),
      billingEmail: str(i.billingEmail, 160) || str(i.ownerEmail, 160),
      secondSeatEmail: str(i.secondSeatEmail, 160) || null,
    },
    plan: {
      tier: str(i.tier, 30) || "founding",
      priceCents: int(i.priceCents, 0, 1000000, 8900),
      currency: str(i.currency, 3) || "CAD",
      seats: "unlimited",
      lockedPrice: i.lockedPrice !== false,
      startedAt: now,
      term: "monthly",
    },
    trial: { state: "none", endsAt: null, extendedBy: [], reason: null },
    promo: null,
    billing: {
      state: "trialing",
      stripeCustomerId: null,
      lastInvoiceAt: null,
      lastPaidAt: null,
      pastDueSince: null,
      mrrCents: 0,
      lifetimeCents: 0,
    },
    provisioning: {
      checklist: {
        region: false, twilioAccount: false, a2pBrand: false, a2pCampaign: false,
        stripeKeys: false, dpaSigned: false, exportProven: false, restoreDrill: false,
      },
      blockedOn: [],
      // WHAT THE OPERATOR STILL OWES THEIR OWN WORKSPACE — field NAMES from a
      // closed vocabulary, never field values. `functions/tenant.js`
      // `missingIdentity()` computes it at signup and already returns it to
      // the client; this is the field that carries it into the console, so a
      // tenant who provisioned at 11pm with nine holes in their identity is
      // visible as that on the fleet screen instead of visible as nothing.
      //
      // A NAME IS SAFE AND A VALUE IS NOT: "etransferEmail" is a member of
      // IDENTITY_GAP_KEYS below; the address it stands for would be the
      // operator's, and their customers' details are never within a mile of
      // this list. `assertRegistryRowIsClean()` enforces exactly that.
      identityGaps: dedupeGapKeys(i.identityGaps),
    },
    placement: newPlacement(i.placement),

    // ── the reporting identity: operator-written, receiver-read ──────────
    // `serviceAccountEmail` is the WHOLE authentication story for ingest.
    // Under shared infrastructure one SA serves many tenants, so this accepts
    // an array too (PART 5) — which is why the assertion is written as "is
    // this SA authorised for this tenant", never as a project comparison.
    report: {
      serviceAccountEmail: str(i.serviceAccountEmail, 200) || null,
      contractVersion: CONTRACT_VERSION,
      lastReportAt: null,
      lastSentAtMs: null,
      buildId: null,
      misses: 0,
      acceptedSentAts: [],
    },

    // ── receiver-written: the health and usage half (PART 4) ─────────────
    health: blankBlock("health"),
    usage: blankBlock("usage"),
    errors: blankBlock("errors"),
    flags: blankBlock("flags"),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 3b — THE OPERATOR-WRITTEN HALF, AND THE INVARIANT THAT COVERS IT
//
// PART 4b (`assertNoFreeText`) makes the no-PII rule mechanical for everything
// the RECEIVER writes. That left the other half of the record — the half
// written at provisioning time — protected by a comment, and a comment is not
// a mechanism. This part closes it.
//
// THE INVARIANT, STATED EXACTLY: the control plane holds numbers, timestamps,
// closed enums, and the contact details of THE OPERATOR — Sam's customer, a
// person he has a signed commercial relationship with. It never holds anything
// belonging to that operator's customers. Those two are one `String(err)` apart
// in practice, which is why the rule is enforced by path and not by intent.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The closed vocabulary of `provisioning.identityGaps`. Field NAMES, and the
 * twin of `TENANT_INTAKE_KEYS` in `functions/tenant.js` — that module pins
 * itself against this list rather than the other way round, because the
 * registry is the thing with the invariant to defend.
 */
const IDENTITY_GAP_KEYS = Object.freeze([
  "etransferEmail", "businessNumber", "phoneE164", "phone", "email",
  "ownerName", "ownerFirstName", "signoff", "smsFromNumber",
  "name", "legalName", "tagline", "website",
]);

const IDENTITY_GAP_SET = new Set(IDENTITY_GAP_KEYS);

/** The closed vocabulary of `provisioning.checklist` and therefore of
 *  `provisioning.blockedOn`. Same argument as IDENTITY_GAP_KEYS: a key name is
 *  safe, and the row must not be able to smuggle a sentence in beside it. */
const CHECKLIST_KEYS = Object.freeze([
  "region", "twilioAccount", "a2pBrand", "a2pCampaign",
  "stripeKeys", "dpaSigned", "exportProven", "restoreDrill",
]);

const CHECKLIST_SET = new Set(CHECKLIST_KEYS);

/** Unknown keys are DROPPED, not stored — same posture as the envelope. An
 *  emitter that invents a gap name does not get to widen the vocabulary. */
function dedupeGapKeys(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((k) => typeof k === "string" && IDENTITY_GAP_SET.has(k)))].sort();
}

/**
 * THE ONLY PATHS IN A REGISTRY ROW THAT MAY CARRY FREE TEXT, and every one of
 * them is the operator's own detail or an infrastructure address.
 *
 * Deliberately a path allowlist rather than a value heuristic. A heuristic
 * ("does this look like an email") passes a business name that happens to be a
 * person's name, which most trades' business names are, and fails a legitimate
 * `identity.trade` of "window-cleaning". A path either is on this list or the
 * value at it must be one of the six closed shapes.
 */
const REGISTRY_FREE_TEXT_PATHS = Object.freeze([
  "identity.businessName", "identity.legalName", "identity.ownerName",
  "identity.trade", "identity.timezone", "identity.shortCode",
  "contacts.ownerEmail", "contacts.ownerPhoneE164", "contacts.billingEmail",
  "contacts.secondSeatEmail",
  "plan.tier", "plan.currency", "plan.seats", "plan.term",
  "billing.state", "billing.stripeCustomerId",
  "placement.mode", "placement.projectId", "placement.dataPrefix",
  "placement.region", "placement.appOrigin",
  "report.serviceAccountEmail",
  "trial.state", "trial.reason",
]);

const REGISTRY_FREE_TEXT_SET = new Set(REGISTRY_FREE_TEXT_PATHS);

/**
 * Refuse a registry row whole if it carries a string anywhere it should not.
 *
 * THE FAILURE THIS PREVENTS, CONCRETELY. A provisioning path catches an
 * exception and, being helpful, stamps `provisioning.lastError` with
 * `e.message`. That message is `Cannot read properties of undefined reading
 * 'x' at client 4165 Osler Bluff Rd, Blair Weston` — because the exception was
 * thrown while formatting a customer's address — and it is now in the control
 * plane's database, in a document Sam can read for every business on the
 * fleet, forever, in a field nobody will ever look at. Nobody meant to do it
 * and nobody would find it.
 *
 * So the check is on the WRITE, not on the intent. Anything not on the
 * allowlist must be a number, a boolean, a timestamp, an enum member, a hex
 * digest or an explicit blank.
 *
 * @param {object} row      the whole record, or the merge patch about to land
 * @param {string} tenantId
 * @param {{prefix?:string}} [opts]  path prefix when validating a sub-document
 */
function assertRegistryRowIsClean(row, tenantId, opts) {
  const seen = new Set();
  const base = (opts && opts.prefix) || "";
  (function walk(node, trail) {
    if (node === null || node === undefined) return;
    if (typeof node === "number" || typeof node === "boolean") return;
    if (typeof node === "string") {
      if (REGISTRY_FREE_TEXT_SET.has(trail)) return;
      // An array element inherits its array's verdict — `identityGaps[0]` is
      // checked against the closed vocabulary below, not against this list.
      if (isClosedString(node, tenantId)) return;
      if (trail === "provisioning.identityGaps" && IDENTITY_GAP_SET.has(node)) return;
      if (trail === "provisioning.blockedOn" && CHECKLIST_SET.has(node)) return;
      throw new Error(
        `controlPlane: refused a registry row — free-form string at ${trail || "(root)"}. ` +
        `Only ${REGISTRY_FREE_TEXT_PATHS.length} operator-identity paths may hold text; ` +
        `everything else is a number, a timestamp or a closed enum. See PART 3b.`);
    }
    if (Array.isArray(node)) {
      node.forEach((v, i) => walk(v, trail));   // element shares the array's path
      return;
    }
    if (typeof node === "object") {
      if (seen.has(node)) return;
      seen.add(node);
      for (const k of Object.keys(node)) {
        if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(k)) {
          throw new Error(`controlPlane: refused a free-form map key under ${trail || "(root)"}.`);
        }
        walk(node[k], trail ? trail + "." + k : k);
      }
      return;
    }
    throw new Error(`controlPlane: refused an unserialisable value at ${trail || "(root)"}.`);
  })(row, base);
  return true;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 4 — `TenantReport@1`, THE ENVELOPE
//
// CLOSED, VERSIONED, NUMBERS-ONLY. Every leaf below is a number, a timestamp
// in ms, a boolean, or a value from a closed enum. There is not one free
// string sourced from tenant data and there never will be. That single rule
// is what makes the PII invariant mechanical instead of aspirational.
//
// Field-by-field provenance is CP-2's problem (the emitter), but two are
// worth naming here because they are free today: `docBytes` and `docPct` are
// already computed on every snapshot by `v2/src/lib/store.svelte.js`
// (DOC_LIMIT_BYTES = 1_048_576 at :806, the reading at :844-845) for the UI
// meter. `docs/crewdocket-readiness.md` §5.4 is right that shipping that one
// number per tenant is the highest-value line in the console: at ~1,500
// imported client records a brand-new tenant is already near the 1 MiB
// ceiling, and past it EVERY WRITE IN THE APP FAILS AT ONCE.
// ═══════════════════════════════════════════════════════════════════════════

// Field kinds. `ms` is an epoch-millisecond timestamp or null; `hex` is a
// shape-checked hash or git sha — the only two strings that survive.
const CENT = 100 * 1000 * 1000; // $1M ceiling on any money field

const REPORT_SCHEMA = {
  health: {
    lastWriteAt: { kind: "ms" },
    lastWriteByRole: { kind: "enum", values: ["owner", "crew", "system"] },
    lastOwnerWriteAt: { kind: "ms" },
    docBytes: { kind: "int", min: 0, max: 64 * 1024 * 1024 },
    // >100 is legal and is the interesting case: past the ceiling the app is
    // already failing. Clamping it to 100 would hide the only state that
    // matters more than "close to the ceiling".
    docPct: { kind: "num", min: 0, max: 999 },
    jobsOpen: { kind: "int", min: 0, max: 1e6 },
    jobsDone7d: { kind: "int", min: 0, max: 1e6 },
    invoicesUnpaid: { kind: "int", min: 0, max: 1e6 },
    // AR may be NEGATIVE — a customer who overpaid or holds a credit is a
    // real state in this product, and a min of 0 would silently clamp a
    // legitimate figure into a lie.
    arCents: { kind: "int", min: -CENT, max: CENT },
    arOver45Cents: { kind: "int", min: -CENT, max: CENT },
    revenue30dCents: { kind: "int", min: -CENT, max: CENT },
    clientsTotal: { kind: "int", min: 0, max: 1e6 },
    seatsActive7d: { kind: "int", min: 0, max: 10000 },
    // THE DOCTRINE METRIC (`docs/crewdocket-doctrine.md` §5): conversations
    // answered inside CrewDocket per active week. Because of the covenant
    // every outbound message is a human press, so each one is evidence of a
    // human choosing this tool over the phone in his pocket. When it drops,
    // the work moved back to the personal phone and churn follows in 4–8
    // weeks. MAU would not catch this.
    convosAnswered7d: { kind: "int", min: 0, max: 1e6 },
    convosAnswered28d: { kind: "int", min: 0, max: 1e6 },
    // THE COUNTER-METRIC: age of the oldest unpressed staged send. The
    // specific way this product fails its own thesis — the human-in-the-loop
    // has become a bottleneck. Nothing else in the fleet would surface it.
    stagedSendOldestHours: { kind: "int", min: 0, max: 24 * 365 },
    photosAttachedPct7d: { kind: "num", min: 0, max: 100 },
    quotesSent7d: { kind: "int", min: 0, max: 1e6 },
    quotesAccepted7d: { kind: "int", min: 0, max: 1e6 },
    firstInvoiceAt: { kind: "ms" },
    // The secondary doctrine metric: the first invoice is setup, the SECOND
    // paid one is a habit replacing whatever came before. Target ≤ 14 days.
    secondPaidInvoiceAt: { kind: "ms" },
  },

  // THE METER (`docs/control-plane.md` §2.6). `docs/crewdocket-rollout.md` §6
  // owner action 8 demands the pricing meter be chosen before billing is
  // built and names three candidates. The resolution is to REFUSE TO CHOOSE
  // and instrument all three from day one — invoicesIssued30d, activeClients
  // 30d, and the flag block for a feature ladder. A counter each, and it
  // keeps the pricing decision reversible. Instrumenting after 200 signups
  // means re-pricing existing customers; this is the cheapest hedge in the
  // program.
  //
  // EVERY FIELD HERE IS A LEVEL OVER A TRAILING WINDOW, NOT AN INCREMENT.
  // That is not a stylistic choice, it is requirement (c): a level is
  // idempotent under replay by construction. See PART 6.
  usage: {
    smsOut30d: { kind: "int", min: 0, max: 1e7 },
    smsIn30d: { kind: "int", min: 0, max: 1e7 },
    // The A2P silent-failure trap: a tenant whose campaign is not approved
    // has its messages filtered by the carrier while the app shows "sent".
    smsBlocked30d: { kind: "int", min: 0, max: 1e7 },
    aiCalls30d: { kind: "int", min: 0, max: 1e7 },
    aiInputTokens30d: { kind: "int", min: 0, max: 1e10 },
    aiOutputTokens30d: { kind: "int", min: 0, max: 1e10 },
    // FIRST-CLASS, and it belongs on the tenant ROW rather than a subscreen.
    // `docs/crewdocket-readiness.md` §4.3: ai.js pins Sonnet with no
    // per-tenant budget, daily cap or dollar ceiling anywhere — $30–60/month
    // for ONE tenant, i.e. 34–67% of gross revenue at $89 flat. The console
    // is where that gets watched before it gets enforced.
    aiCostMicros30d: { kind: "int", min: 0, max: 1e12 },
    storageBytes: { kind: "int", min: 0, max: 1e13 },
    fnInvocations30d: { kind: "int", min: 0, max: 1e9 },
    invoicesIssued30d: { kind: "int", min: 0, max: 1e6 },
    activeClients30d: { kind: "int", min: 0, max: 1e6 },
    // ── HOW MUCH OF THIS BLOCK IS MEASURED, 0–100 ──────────────────────────
    // Every other field here answers "how much". This one answers "how much
    // of the answer is real", and without it the block cannot be read
    // honestly. `functions/metering.js` returns `null` for any counter whose
    // hook is not installed, and `coerce()` passes null through untouched, so
    // an unmeasured figure crosses the wire as an unknown. Good — but on the
    // far side a null is indistinguishable from "the emitter is old", "the
    // field was dropped", and "the business genuinely did none of this".
    //
    // A percentage collapses that: 100 means every cost-bearing hook in the
    // tenant's build is live and a null in this block is a real absence; 43
    // means most of the bill is not being counted and the console must say so
    // out loud next to every figure it renders. It is an INT rather than a
    // string enum on purpose — `metering.test.cjs` asserts every key of this
    // block is `null` or a finite number, which is the property that keeps a
    // free string out of the usage block forever.
    meterCoverage: { kind: "int", min: 0, max: 100 },
  },

  errors: {
    count24h: { kind: "int", min: 0, max: 1e7 },
    // An ENUM, never a message. See the header: an exception string is how a
    // customer's name ends up in the control plane.
    topCode: { kind: "enum", values: [
      "none", "permission-denied", "unavailable", "deadline-exceeded",
      "doc-too-large", "quota-exhausted", "invalid-argument", "not-found",
      "aborted", "internal", "network", "unauthenticated", "unknown",
    ] },
    // A hash of a STACK SHAPE, not of a message. Shape-checked as hex so a
    // sloppy emitter cannot turn it into a smuggling channel.
    topFingerprint: { kind: "hex", max: 64 },
    // The highest-signal event in the system: `assertNoArrayLoss` in
    // functions/wipe-guard.js refusing a write that would have destroyed
    // records. It fired for real on 2026-05-15, after 27 leads were already
    // gone. Any non-zero value here is a page, not a metric.
    wipeGuardTrips7d: { kind: "int", min: 0, max: 10000 },
  },

  flags: {
    a2pState: { kind: "enum", values: ["none", "pending", "approved", "rejected"] },
    stripeState: { kind: "enum", values: ["none", "test", "live"] },
    smsEnabled: { kind: "bool" },
    aiEnabled: { kind: "bool" },
    exportProven: { kind: "bool" },
  },
};

const REPORT_BLOCKS = Object.keys(REPORT_SCHEMA);

// ═══════════════════════════════════════════════════════════════════════════
// PART 4b — THE NO-PII INVARIANT, ENFORCED RATHER THAN PROMISED
//
// `docs/control-plane.md` §2.2 and §2.5 make one hard rule: the control plane
// holds numbers, timestamps and closed enums, and never a tenant's CUSTOMER.
// Until 2026-08-03 that rule lived in prose — a long, correct, persuasive
// comment above a schema that happened to comply. Prose does not fail a
// build. Three mechanisms below do, and each one closes a different way the
// rule gets broken by someone who was not being careless:
//
//   1. THE SCHEMA CANNOT GROW A STRING FIELD.  `assertSchemaIsClosed()` runs
//      at require time and throws if any leaf declares a kind outside
//      SAFE_KINDS. `coerce()`'s `default: reject` already refuses an unknown
//      kind at validation, but it refuses SILENTLY — every field of that kind
//      becomes a rejected payload, which reads like a broken emitter rather
//      than like a schema mistake. This makes the mistake unmissable and
//      makes it impossible to add `kind: "text"` without also editing
//      SAFE_KINDS, which is a line a reviewer will see.
//
//   2. NO FREE STRING CAN REACH FIRESTORE.  `assertNoFreeText()` walks the
//      finished write plan and requires every string in it to match one of
//      six closed shapes. A customer name, a street address, an email, or an
//      exception message matches none of them and throws before the write.
//      This is on the WRITE PATH, not in review: it catches the leak whatever
//      route it took in — a widened schema, a new meta field, a stamp someone
//      added to a plan entry six months from now.
//
//   3. AN ERROR REPORT CANNOT CARRY A MESSAGE.  `errorSignal()` is the only
//      sanctioned way to turn a thrown thing into `errors.topCode` +
//      `errors.topFingerprint`. It never reads `.message`. CP-2's emitter has
//      to produce those two fields somehow, and the alternative it will reach
//      for otherwise is `err.message` — which is, per §2.3, the single most
//      reliable way a customer's name, address or phone number ends up
//      somewhere nobody meant to put it.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The only leaf kinds that may exist. Every one of them is incapable of
 * carrying a free string:
 *   bool  a boolean
 *   int   a whole number
 *   num   a number
 *   ms    epoch milliseconds
 *   enum  a member of a set written down in this file
 *   hex   [0-9a-f]{1,64} — a digest, never text
 * ADDING TO THIS LIST IS A SECURITY DECISION. There is no safe string kind:
 * "a short string" is how a business name arrives, and a business name is the
 * name of a person about half the time.
 */
const SAFE_KINDS = Object.freeze(["bool", "int", "num", "ms", "enum", "hex"]);

function assertSchemaIsClosed() {
  for (const block of REPORT_BLOCKS) {
    for (const field of Object.keys(REPORT_SCHEMA[block])) {
      const spec = REPORT_SCHEMA[block][field];
      const where = block + "." + field;
      if (!spec || !SAFE_KINDS.includes(spec.kind)) {
        throw new Error(
          `controlPlane: ${where} declares kind "${spec && spec.kind}", which is not one of ` +
          `${SAFE_KINDS.join("/")}. The registry holds no free text — see PART 4b.`);
      }
      if (spec.kind === "enum") {
        if (!Array.isArray(spec.values) || !spec.values.length) {
          throw new Error(`controlPlane: ${where} is an enum with no values.`);
        }
        for (const v of spec.values) {
          if (typeof v !== "string" || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(v)) {
            throw new Error(
              `controlPlane: ${where} enum value ${JSON.stringify(v)} is not a closed-vocabulary ` +
              `token. An enum whose members are free-form is a string field wearing a hat.`);
          }
        }
      }
    }
  }
}
assertSchemaIsClosed();

/** Every string any enum in the schema may legally produce. */
const ENUM_VOCABULARY = Object.freeze((() => {
  const out = new Set();
  for (const block of REPORT_BLOCKS) {
    for (const field of Object.keys(REPORT_SCHEMA[block])) {
      const spec = REPORT_SCHEMA[block][field];
      if (spec.kind === "enum") for (const v of spec.values) out.add(v);
    }
  }
  return [...out];
})());

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const PERIOD_KEY = /^\d{4}-\d{2}(-\d{2})?$/;
const HEX_DIGEST = /^[0-9a-f]{1,64}$/;

/**
 * THE SIX SHAPES A STRING IN THE REGISTRY MAY HAVE. Everything else is
 * assumed to be somebody's name until proven otherwise.
 */
function isClosedString(s, tenantId) {
  if (s === "") return true;                       // an explicit blank is not information
  if (s === CONTRACT_VERSION) return true;         // "TenantReport@1"
  if (tenantId && s === tenantId) return true;     // the id we minted ourselves
  if (TENANT_ID_RE.test(s)) return true;
  if (ENUM_VOCABULARY.includes(s)) return true;
  if (ISO_INSTANT.test(s)) return true;
  if (PERIOD_KEY.test(s)) return true;
  return HEX_DIGEST.test(s);
}

/**
 * Walk a finished write plan and refuse it whole if any string in it is not
 * one of the six shapes. Called by `assertPlanIsAllowed()`, so it is on the
 * only path a report has to Firestore.
 *
 * WHY THE WHOLE PLAN AND NOT JUST THE VALIDATED REPORT. `validateReport()`
 * already guarantees the REPORT is clean, and if that were the only source of
 * strings this would be redundant. It is not: the plan also carries stamps,
 * receipts, period keys and whatever the next person adds to a plan entry. A
 * check that trusts validation to have covered everything is a check that
 * stops working the first time somebody adds a field, which is exactly when
 * you want it working.
 *
 * @param {{path:string,data:object}} write
 * @param {string} tenantId
 */
function assertNoFreeText(write, tenantId) {
  const seen = new Set();
  (function walk(node, trail) {
    if (node === null || node === undefined) return;
    if (typeof node === "string") {
      if (!isClosedString(node, tenantId)) {
        // The offending VALUE is never echoed — logging it would put the leak
        // in a second place. The path is enough to find it.
        throw new Error(
          `controlPlane: refused to write a free-form string at ${trail || "(root)"}. ` +
          `The registry holds numbers, timestamps and closed enums only — see PART 4b.`);
      }
      return;
    }
    if (typeof node === "number" || typeof node === "boolean") return;
    if (Array.isArray(node)) {
      node.forEach((v, i) => walk(v, `${trail}[${i}]`));
      return;
    }
    if (typeof node === "object") {
      if (seen.has(node)) return;
      seen.add(node);
      for (const k of Object.keys(node)) {
        // A KEY is data too. An emitter that used a customer's email as a map
        // key would put it in the index, where it is even harder to find.
        if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(k)) {
          throw new Error(`controlPlane: refused a free-form map key under ${trail || "(root)"}.`);
        }
        walk(node[k], trail ? trail + "." + k : k);
      }
      return;
    }
    throw new Error(`controlPlane: refused an unserialisable value at ${trail || "(root)"}.`);
  })(write && write.data, "");
}

/**
 * A THROWN THING → `{topCode, topFingerprint}`. THE ONLY SANCTIONED WAY.
 *
 * It never touches `.message`, and that is the entire point. `errors.topCode`
 * is a member of the closed enum on `REPORT_SCHEMA.errors.topCode`;
 * `topFingerprint` is a digest of the STACK SHAPE — function names, file
 * basenames and line numbers, with the message line discarded before anything
 * is read — so two occurrences of the same bug collide and no occurrence
 * carries a customer's details.
 *
 * The hash is FNV-1a rather than SHA-256 because this module holds its
 * zero-`require()` property (see the header) and cannot import `crypto`. That
 * is acceptable here and would not be for a credential: the security property
 * needed is "text does not survive", which is provided by what is fed IN, not
 * by the strength of the digest. Collision resistance only affects whether
 * two unrelated crashes are grouped together on a screen.
 *
 * @param {*} err  anything at all, including a string or null
 * @returns {{topCode:string, topFingerprint:string}}
 */
function errorSignal(err) {
  return {
    topCode: errorCodeOf(err),
    topFingerprint: stackFingerprint(err),
  };
}

/** Firestore/gRPC/fetch codes → the closed enum. Anything unrecognised is
 *  "unknown", which is a real answer; a passthrough would not be. */
const ERROR_CODE_ALIASES = Object.freeze({
  7: "permission-denied", "permission-denied": "permission-denied", permissiondenied: "permission-denied",
  14: "unavailable", unavailable: "unavailable",
  4: "deadline-exceeded", "deadline-exceeded": "deadline-exceeded", etimedout: "deadline-exceeded",
  8: "quota-exhausted", "resource-exhausted": "quota-exhausted", "quota-exhausted": "quota-exhausted",
  3: "invalid-argument", "invalid-argument": "invalid-argument",
  5: "not-found", "not-found": "not-found", enoent: "not-found",
  10: "aborted", aborted: "aborted",
  13: "internal", internal: "internal",
  16: "unauthenticated", unauthenticated: "unauthenticated",
  econnreset: "network", econnrefused: "network", enotfound: "network",
  "doc-too-large": "doc-too-large",
});

function errorCodeOf(err) {
  if (err === null || err === undefined) return "none";
  const raw = (typeof err === "object") ? err.code : undefined;
  if (raw === undefined || raw === null) return "unknown";
  const key = typeof raw === "number" ? raw : String(raw).trim().toLowerCase();
  const mapped = ERROR_CODE_ALIASES[key];
  if (mapped) return mapped;
  // A code that IS already a member of the enum passes; anything else does
  // not get to invent a new one.
  const asString = String(key);
  return REPORT_SCHEMA.errors.topCode.values.includes(asString) ? asString : "unknown";
}

/**
 * Frames only. The first line of a V8 stack is `Error: <message>` and it is
 * discarded before anything is parsed — the message is never read, not even
 * to be stripped, because "strip the PII out of the string" is a filter and
 * filters are the thing that eventually misses one.
 */
function stackFingerprint(err) {
  const stack = (err && typeof err === "object" && typeof err.stack === "string") ? err.stack : "";
  if (!stack) return "0";
  const shape = [];
  for (const line of stack.split("\n")) {
    const m = /^\s*at\s+(.+)$/.exec(line);          // ONLY `at …` lines. Never line 0.
    if (!m) continue;
    // `fnName (/abs/path/file.js:12:34)` or `/abs/path/file.js:12:34`
    const frame = m[1];
    const site = /([^\s/\\()]+):(\d+):\d+\)?\s*$/.exec(frame);
    const fn = /^([A-Za-z_$][\w$.]*)\s*\(/.exec(frame);
    shape.push((fn ? fn[1] : "?") + "@" + (site ? site[1] + ":" + site[2] : "?"));
    if (shape.length >= 8) break;                    // the top of the stack is the bug
  }
  if (!shape.length) return "0";
  return fnv1a64(shape.join("|"));
}

/** FNV-1a, 64-bit, hex. Pure, dependency-free, deterministic across runs. */
function fnv1a64(s) {
  const PRIME = 0x100000001b3n;
  const MASK = 0xffffffffffffffffn;
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < s.length; i++) {
    h ^= BigInt(s.charCodeAt(i) & 0xff);
    h = (h * PRIME) & MASK;
  }
  return h.toString(16).padStart(16, "0");
}

/** Every leaf as a dotted path — the allowlist in PART 6 is built from this. */
function schemaLeafPaths() {
  const out = [];
  for (const block of REPORT_BLOCKS) for (const f of Object.keys(REPORT_SCHEMA[block])) out.push(block + "." + f);
  return out;
}

/**
 * A block with every field explicitly null.
 *
 * NULL, NOT ZERO, and this is the whole of requirement (b) in one line: a
 * tenant that has never reported must not be indistinguishable from a tenant
 * reporting all zeros. Zero is a measurement. Null is the absence of one. A
 * blank cell is never allowed to look like a zero — `docs/control-plane.md`
 * §3.1 states it as a rendering rule; making the DATA carry the distinction
 * is what stops the rule from depending on a UI author remembering it.
 */
function blankBlock(block) {
  const out = {};
  for (const f of Object.keys(REPORT_SCHEMA[block])) out[f] = null;
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 5 — VERIFY AND AUTHORIZE
//
// ORDER MATTERS AND IT IS AUTHORIZE-BEFORE-VALIDATE. A caller who cannot be
// authorised must not learn anything from the shape of the rejection —
// including, especially, whether a given tenantId exists. Body-size and JSON
// parsing come first only because you cannot read a tenantId out of a blob
// you have not parsed; both return the same opaque refusal.
// ═══════════════════════════════════════════════════════════════════════════

const MAX_BODY_BYTES = 8 * 1024;
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_REPORT_AGE_MS = 26 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX_PER_WINDOW = 12; // hourly cadence + an incident burst, not a loop

/**
 * The identity assertion. THE ONE LINE THAT DECIDES WHETHER TENANT ELEVEN
 * COSTS AN AFTERNOON OR A QUARTER (`docs/control-plane.md` §2.4).
 *
 * It is written as "is this service account authorised for this tenantId" — a
 * lookup against the registry record. It is NEVER written as "does this
 * service account's project id equal this tenant's project id", which is true
 * today by coincidence and false the moment one shared emitter reports for
 * many tenants. Under shared infrastructure this function does not change:
 * `serviceAccountEmail` becomes an array and the allowlist is per-record.
 *
 * The token is assumed ALREADY VERIFIED by the caller against Google's public
 * keys, with `aud` pinned to the ingest URL. This module refuses to verify
 * JWTs itself: a hand-rolled verifier is how you end up accepting `alg:none`,
 * and the one job it would save is one line of `google-auth-library`.
 *
 * @returns {{ok:boolean, code:string}} — `code` is for LOGS ONLY. The HTTP
 *   response is uniform (PART 7), so an attacker cannot distinguish "no such
 *   tenant" from "not your tenant".
 */
function authorizeReport(input) {
  const { record, tokenEmail, tenantId, tokenEmailVerified } = input || {};
  if (!isTenantId(tenantId)) return { ok: false, code: "bad-tenant-id" };
  if (!tokenEmail || typeof tokenEmail !== "string") return { ok: false, code: "no-token-email" };
  // A Google-issued identity token carries email_verified for service
  // accounts. Absent-and-undefined is tolerated (some verifiers drop it);
  // explicitly false is not.
  if (tokenEmailVerified === false) return { ok: false, code: "email-unverified" };
  if (!record || typeof record !== "object") return { ok: false, code: "no-such-tenant" };
  if (record.tenantId !== tenantId) return { ok: false, code: "tenant-id-mismatch" };

  const registered = record.report && record.report.serviceAccountEmail;
  const allowed = (Array.isArray(registered) ? registered : [registered]).filter(
    (e) => typeof e === "string" && e.length > 0
  );
  if (!allowed.length) return { ok: false, code: "no-reporting-identity" };
  // Case-insensitive: Google normalises SA addresses to lowercase, and an
  // operator pasting one with a capital would otherwise silently break
  // reporting — which presents as "the tenant went dark", i.e. the loudest
  // possible alarm for a typo. Exact match otherwise; no suffix or domain
  // matching, ever, because `evil-crewdocket-t-acme.iam.gserviceaccount.com`
  // ends with the right string.
  const email = tokenEmail.toLowerCase();
  if (!allowed.some((e) => e.toLowerCase() === email)) return { ok: false, code: "identity-not-registered" };

  // An offboarded tenant stops being able to report. Their record and their
  // audit history survive (that is the point of §5.5's stated deletion date),
  // but the channel closes.
  if (record.billing && record.billing.state === "deleted") return { ok: false, code: "offboarded" };
  return { ok: true, code: "ok" };
}

/**
 * Validate, clamp, and drop. Returns a CLEAN report or a refusal.
 *
 * THE CLAMP-VERSUS-REJECT DECISION, which `docs/control-plane.md` §2.3 leaves
 * as "clamped … and rejected as a whole payload if outside them" and which
 * has to be resolved to be code:
 *
 *   • SOFT OVERFLOW IS CLAMPED. A count above its ceiling is recorded at the
 *     ceiling and noted. Rejecting the whole payload because one counter is
 *     implausibly large would blind the console to a tenant PRECISELY WHEN
 *     something has gone wrong with them, which inverts the purpose of the
 *     channel.
 *   • NONSENSE IS REJECTED WHOLE. NaN, Infinity, a string where a number
 *     belongs, a negative count, an enum value outside the set. Nonsense
 *     means a broken emitter or a forger, and in either case the safest
 *     record of that hour is NO record — which then shows up as staleness,
 *     honestly, rather than as a plausible-looking fiction.
 *   • UNKNOWN KEYS ARE DROPPED SILENTLY. Not rejected: a newer emitter
 *     talking to an older receiver must degrade to "the fields we both know",
 *     or a deploy-order mistake takes the whole fleet dark. Not stored: the
 *     registry cannot be widened by whoever is sending to it.
 */
function validateReport(input) {
  const { body, tenantId, now, lastSentAtMs } = input || {};
  const dropped = [];
  const clamped = [];

  if (!body || typeof body !== "object" || Array.isArray(body)) return refuse("not-an-object");
  if (body.v !== 1) return refuse("bad-version");
  if (body.tenantId !== tenantId) return refuse("tenant-mismatch");

  const sentAt = toMs(body.sentAt);
  if (sentAt === null) return refuse("bad-sentAt");
  if (sentAt > now + FUTURE_SKEW_MS) return refuse("skew-future");
  if (sentAt < now - MAX_REPORT_AGE_MS) return refuse("too-old");
  // OLDER is a replay of an earlier snapshot and is refused: applying it
  // would silently roll the record backwards, and a console showing last
  // Tuesday's numbers with today's timestamp is the exact failure this whole
  // module exists to prevent.
  //
  // EQUAL is a redelivery, and it is deliberately allowed through to the
  // receipt claim in PART 6, which answers it with "already have this" (200)
  // rather than "your payload is invalid" (400). The distinction matters
  // operationally: a 400 tells a scheduler its emitter is broken, so a
  // perfectly healthy retry would look like a fault in the logs and burn an
  // operator's afternoon.
  if (typeof lastSentAtMs === "number" && sentAt < lastSentAtMs) return refuse("stale-replay");

  // The only two strings that survive validation, both shape-checked.
  const buildId = hexOrNull(body.buildId, 40);
  if (body.buildId != null && buildId === null) return refuse("bad-buildId");

  const out = { v: 1, tenantId, sentAt, buildId };
  for (const block of REPORT_BLOCKS) {
    const src = body[block];
    if (src != null && (typeof src !== "object" || Array.isArray(src))) return refuse("bad-block:" + block);
    const spec = REPORT_SCHEMA[block];
    const clean = {};
    for (const key of Object.keys(spec)) {
      const r = coerce(spec[key], src ? src[key] : undefined);
      if (r.reject) return refuse("bad-field:" + block + "." + key);
      if (r.clamped) clamped.push(block + "." + key);
      clean[key] = r.value;
    }
    if (src) for (const key of Object.keys(src)) if (!(key in spec)) dropped.push(block + "." + key);
    out[block] = clean;
  }
  for (const key of Object.keys(body)) {
    if (key === "v" || key === "tenantId" || key === "sentAt" || key === "buildId") continue;
    if (!REPORT_BLOCKS.includes(key)) dropped.push(key);
  }

  return { ok: true, code: "ok", report: out, dropped, clamped };

  function refuse(code) { return { ok: false, code, dropped, clamped }; }
}

/** One field. Absent → null (absence is a state, see blankBlock). */
function coerce(spec, raw) {
  if (raw === undefined || raw === null) return { value: null };
  switch (spec.kind) {
    case "bool":
      if (typeof raw !== "boolean") return { reject: true };
      return { value: raw };
    case "enum":
      if (typeof raw !== "string" || !spec.values.includes(raw)) return { reject: true };
      return { value: raw };
    case "hex": {
      const v = hexOrNull(raw, spec.max || 64);
      if (v === null) return { reject: true };
      return { value: v };
    }
    case "ms": {
      const v = toMs(raw);
      if (v === null) return { reject: true };
      // A timestamp far in the future is nonsense, not a big number; clamping
      // it would produce a "last write" date the console would render as
      // fact. Year 3000 as the wall.
      if (v < 0 || v > 32503680000000) return { reject: true };
      return { value: v };
    }
    case "int":
    case "num": {
      if (typeof raw !== "number" || !Number.isFinite(raw)) return { reject: true };
      const v = spec.kind === "int" ? Math.round(raw) : Math.round(raw * 10) / 10;
      if (v < spec.min) return { reject: true }; // below a documented floor is nonsense, not overflow
      if (v > spec.max) return { value: spec.max, clamped: true };
      return { value: v };
    }
    default:
      return { reject: true };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 6 — THE WRITE PLAN, AND WHY A RETRY CANNOT DOUBLE-COUNT
//
// REQUIREMENT (c), ANSWERED TWICE, because a single defence is a single point
// of failure and this one has an incident behind it (`functions/index.js:1535`
// — a Formspree redelivery spawning duplicate rows and re-appending the same
// note line on every attempt).
//
// DEFENCE 1 — THE ENVELOPE CARRIES LEVELS, NOT DELTAS. Every `usage` field is
// an absolute over a trailing window ("SMS sent in the last 30 days"), so
// applying the same report twice produces the same state as applying it once.
// This is why there is not a single `increment()` in this file and why
// `controlPlane.test.cjs` asserts that by reading the source: the day someone
// "optimises" a counter into an increment, retry-safety silently dies and the
// bill is wrong in a direction nobody audits.
//
// DEFENCE 2 — THE RECEIPT CLAIM. A deterministic id per (tenant, sentAt) is
// claimed with `create()` BEFORE any other write. `create()` is atomic and
// fails with ALREADY_EXISTS, which makes a redelivery — and two simultaneous
// deliveries — a no-op rather than a race. Same pattern, same reason, as
// `leadSubmissions` in formspreeLead.
//
// AND THE MONTHLY METER USES MAX, NOT SUM. `peak` is folded with
// Math.max(existing, incoming): idempotent under retry AND commutative under
// out-of-order delivery. A sum is neither, and the meter is the number a
// customer eventually gets billed from.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * THE ALLOWLIST. Every path the ingest channel may ever write, as data.
 *
 * `docs/control-plane.md` §7 names the first test to write for this scope:
 * "an authenticated tenant cannot write outside health/usage — not plan, not
 * billing, not placement". This constant is what makes that a mechanical
 * assertion instead of a code review, and `planReportWrites` THROWS if it
 * ever plans a path outside it. A throw rather than a filter, deliberately:
 * silently dropping an unauthorised write leaves a bug that only shows up as
 * a missing number months later, whereas a throw fails the request loudly and
 * lands in the logs.
 */
const INGEST_WRITABLE = Object.freeze([
  ...schemaLeafPaths(),
  "report.lastReportAt",
  "report.lastSentAtMs",
  "report.buildId",
  "report.misses",
  "report.acceptedSentAts",
  "report.contractVersion",
]);

/** Paths the ingest channel may never touch. Asserted directly in the suite. */
const INGEST_FORBIDDEN_PREFIXES = Object.freeze([
  "plan", "billing", "placement", "trial", "promo", "identity", "contacts",
  "provisioning", "notes", "opsLog", "supportGrants", "tenantId", "schema",
  "report.serviceAccountEmail",
]);

/**
 * Turn a clean report into an explicit list of writes. PURE — no database, no
 * clock beyond what is passed in — so the entire security property above is
 * testable without standing anything up.
 *
 * @returns {Array<{op:'create'|'set'|'max', path:string, data:object, mergeFields?:string[]}>}
 */
function planReportWrites(input) {
  const { tenantId, report, receivedAtMs, lastSentAtMs, acceptedSentAts } = input || {};
  if (!isTenantId(tenantId)) throw new Error("planReportWrites: bad tenantId");
  if (!report || report.tenantId !== tenantId) throw new Error("planReportWrites: report/tenant mismatch");

  const receivedAt = new Date(receivedAtMs).toISOString();
  const dayKey = isoDay(report.sentAt);
  const monthKey = dayKey.slice(0, 7);

  // Whole cadences skipped immediately before this report. COMPUTED from two
  // timestamps, never incremented — so a replay recomputes the same number
  // instead of inflating one.
  const misses = typeof lastSentAtMs === "number"
    ? Math.max(0, Math.floor((report.sentAt - lastSentAtMs) / REPORT_CADENCE_MS) - 1)
    : 0;

  // The rate-limit ring. A SET of recent accepted timestamps rather than a
  // counter, for the same idempotency reason as everything else here: union
  // is idempotent, ++ is not.
  const ring = dedupeSorted([...(acceptedSentAts || []), report.sentAt]).slice(-RATE_MAX_PER_WINDOW);

  const record = {};
  const fields = [];
  for (const block of REPORT_BLOCKS) {
    for (const key of Object.keys(REPORT_SCHEMA[block])) {
      setPath(record, block + "." + key, report[block][key]);
      fields.push(block + "." + key);
    }
  }
  setPath(record, "report.lastReportAt", receivedAt);
  setPath(record, "report.lastSentAtMs", report.sentAt);
  setPath(record, "report.buildId", report.buildId);
  setPath(record, "report.misses", misses);
  setPath(record, "report.acceptedSentAts", ring);
  setPath(record, "report.contractVersion", CONTRACT_VERSION);
  fields.push("report.lastReportAt", "report.lastSentAtMs", "report.buildId",
    "report.misses", "report.acceptedSentAts", "report.contractVersion");

  const levels = {};
  for (const block of REPORT_BLOCKS) levels[block] = report[block];

  const plan = [
    // 1. The claim, first, before anything is mutated.
    {
      op: "create",
      path: `tenants/${tenantId}/receipts/${receiptId(tenantId, report.sentAt)}`,
      data: {
        sentAt: report.sentAt,
        receivedAt,
        buildId: report.buildId,
        // A TTL field, so receipts are swept by Firestore rather than by a
        // job someone has to remember to write. Seven days is longer than any
        // plausible retry window and short enough that the collection never
        // becomes a cost.
        expiresAt: new Date(receivedAtMs + 7 * 24 * 3600 * 1000).toISOString(),
      },
    },
    // 2. The record — the fleet screen's one query. mergeFields, not merge:
    //    a field absent from the envelope is DELETED rather than left sitting
    //    on the record looking current.
    { op: "set", path: `tenants/${tenantId}`, data: record, mergeFields: fields.slice() },
    // 3. The daily roll — the slope. Last accepted report of the day wins;
    //    ordering is already guaranteed by the monotonic sentAt check.
    {
      op: "set",
      path: `tenants/${tenantId}/daily/${dayKey}`,
      data: { day: dayKey, sentAt: report.sentAt, ...levels },
      mergeFields: ["day", "sentAt", ...REPORT_BLOCKS],
    },
    // 4. The meter — kept forever. `last` is what a month closes on; `peak`
    //    is max-folded, which is the only merge operator that is both
    //    idempotent under retry and order-independent under out-of-order
    //    delivery.
    {
      op: "max",
      path: `tenants/${tenantId}/usage/${monthKey}`,
      data: { month: monthKey, last: report.usage, lastSentAt: report.sentAt, peak: report.usage },
      maxFields: ["peak"],
    },
  ];

  for (const w of plan) assertPlanIsAllowed(w, tenantId);
  return plan;
}

/**
 * The gate. A write outside the allowlist is a programming error and must
 * stop the request, not be quietly trimmed.
 */
function assertPlanIsAllowed(write, tenantId) {
  const base = `tenants/${tenantId}`;
  if (write.path !== base && !write.path.startsWith(base + "/")) {
    throw new Error("ingest write outside the tenant's own document tree: " + write.path);
  }
  // THE NO-PII CHECK RUNS ON EVERY WRITE, INCLUDING THE SUBCOLLECTIONS.
  // The field allowlist below is about AUTHORITY — which fields a tenant may
  // move — and it stops at the record because the subcollections are entirely
  // receiver-owned. That is the right answer for authority and the wrong one
  // for content: the daily roll and the meter are exactly where a widened
  // envelope would land, so the string check is applied first and to
  // everything. See PART 4b.
  assertNoFreeText(write, tenantId);
  if (write.path !== base) return; // subcollections are receiver-owned in full
  for (const f of write.mergeFields || []) {
    if (!INGEST_WRITABLE.includes(f)) throw new Error("ingest write to a forbidden field: " + f);
    for (const bad of INGEST_FORBIDDEN_PREFIXES) {
      if (f === bad || f.startsWith(bad + ".")) throw new Error("ingest write to a forbidden field: " + f);
    }
  }
}

function receiptId(tenantId, sentAtMs) {
  return `${tenantId}-${sentAtMs}`;
}

/**
 * Execute a plan against the adapter. The only impure function in the file.
 *
 * The receipt `create()` is the gate: ALREADY_EXISTS (gRPC code 6) means this
 * exact report is already in, so we stop — deduped, not failed. Every other
 * error propagates, because a receiver that swallows errors is a receiver
 * whose silence you cannot interpret, and interpreting silence is this whole
 * module's job.
 */
async function executePlan(db, plan) {
  const [claim, ...rest] = plan;
  try {
    await db.doc(claim.path).create(claim.data);
  } catch (e) {
    if (e && (e.code === 6 || e.code === "already-exists" || e.code === "ALREADY_EXISTS")) {
      return { applied: false, deduped: true };
    }
    throw e;
  }
  for (const w of rest) {
    if (w.op === "set") {
      await db.doc(w.path).set(w.data, { mergeFields: w.mergeFields });
    } else if (w.op === "max") {
      await applyMax(db, w);
    }
  }
  return { applied: true, deduped: false };
}

/** Read-modify-write, transactional, folding the max-fields. */
async function applyMax(db, write) {
  const ref = db.doc(write.path);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = (snap && typeof snap.data === "function" ? snap.data() : null) || {};
    const next = { ...write.data };
    for (const f of write.maxFields || []) {
      const a = prev[f] || {};
      const b = write.data[f] || {};
      const merged = {};
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const av = typeof a[k] === "number" ? a[k] : null;
        const bv = typeof b[k] === "number" ? b[k] : null;
        merged[k] = av === null ? bv : bv === null ? av : Math.max(av, bv);
      }
      next[f] = merged;
    }
    tx.set(ref, next, { merge: true });
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 7 — THE RECEIVER
// ═══════════════════════════════════════════════════════════════════════════

/**
 * THE RESPONSE IS A CONSTANT-SHAPED REFUSAL. Every failure — unparseable
 * body, unknown tenant, wrong service account, malformed field — answers with
 * the same body. The reason goes to the LOG, where an operator can read it
 * and an attacker cannot.
 *
 * The status codes differ (202/200/400/403/429) because HTTP semantics are
 * how a scheduler decides whether to retry, and making everything a 403 would
 * turn a transient bug into a fleet-wide reporting outage. But no status is
 * conditioned on whether a tenantId EXISTS: unknown tenant and wrong identity
 * are the same 403 with the same body. That is the oracle this closes.
 */
const REFUSED_BODY = Object.freeze({ ok: false, error: "rejected" });
const ACCEPTED_BODY = Object.freeze({ ok: true });

/**
 * @param {object} deps
 * @param {object} deps.db            the adapter described in the header
 * @param {(bearer:string)=>Promise<{email?:string,email_verified?:boolean}>} deps.verifyToken
 *        MUST verify the signature against Google's public keys AND pin `aud`
 *        to this endpoint's URL. Pass `google-auth-library`'s
 *        `OAuth2Client#verifyIdToken`. This module will not do it for you —
 *        see authorizeReport().
 * @param {object} deps.headers       lowercase-keyed request headers
 * @param {string} deps.rawBody       the raw request body
 * @param {number} [deps.now]
 * @param {(level:string, msg:string, meta:object)=>void} [deps.log]
 */
async function ingestReport(deps) {
  const { db, verifyToken, headers, rawBody } = deps || {};
  const now = typeof deps.now === "number" ? deps.now : Date.now();
  const log = deps.log || (() => {});

  // ── 0. Size, before anything is parsed. A body cap is the cheapest
  //       defence in the file and the only one that works against a payload
  //       designed to be expensive to parse.
  const size = typeof rawBody === "string" ? Buffer.byteLength(rawBody, "utf8") : 0;
  if (!size || size > MAX_BODY_BYTES) {
    log("warn", "ingest refused: body size", { size });
    return { status: 400, body: REFUSED_BODY };
  }

  let body;
  try { body = JSON.parse(rawBody); } catch (e) {
    log("warn", "ingest refused: unparseable body", {});
    return { status: 400, body: REFUSED_BODY };
  }

  // ── 1. Identity, before the record is read and before the payload is
  //       trusted for anything at all.
  const bearer = bearerFrom(headers);
  if (!bearer) { log("warn", "ingest refused: no bearer", {}); return { status: 403, body: REFUSED_BODY }; }

  let token;
  try { token = await verifyToken(bearer); } catch (e) {
    log("warn", "ingest refused: token verification failed", { err: String(e && e.message) });
    return { status: 403, body: REFUSED_BODY };
  }
  const tokenEmail = token && (token.email || (token.getPayload && token.getPayload().email));
  const tenantId = body && body.tenantId;
  if (!isTenantId(tenantId)) { log("warn", "ingest refused: bad tenant id", {}); return { status: 403, body: REFUSED_BODY }; }

  const ref = db.doc(`tenants/${tenantId}`);
  const snap = await ref.get();
  const record = snap && snap.exists ? snap.data() : null;

  const auth = authorizeReport({
    record, tenantId, tokenEmail,
    tokenEmailVerified: token ? token.email_verified : undefined,
  });
  if (!auth.ok) {
    // The tenantId is logged because the operator needs to know WHICH tenant
    // stopped being able to report — that is a support call waiting to
    // happen. The token email is logged because a mismatch is almost always
    // a rotation that was not recorded (`docs/control-plane.md` §5.2's
    // "rotate report identity" action warns BEFORE, not after, for exactly
    // this reason). Neither is customer data.
    log("warn", "ingest refused: not authorized", { tenantId, code: auth.code, tokenEmail });
    return { status: 403, body: REFUSED_BODY };
  }

  // ── 2. Rate limit, from the idempotent ring rather than a counter.
  const ring = (record.report && record.report.acceptedSentAts) || [];
  const recent = ring.filter((t) => typeof t === "number" && t > now - RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_PER_WINDOW) {
    log("warn", "ingest refused: rate limit", { tenantId, recent: recent.length });
    return { status: 429, body: REFUSED_BODY };
  }

  // ── 3. Shape.
  const v = validateReport({
    body, tenantId, now,
    lastSentAtMs: record.report ? record.report.lastSentAtMs : null,
  });
  if (!v.ok) {
    log("warn", "ingest refused: invalid payload", { tenantId, code: v.code, dropped: v.dropped.length });
    return { status: 400, body: REFUSED_BODY };
  }
  if (v.dropped.length) {
    // Not an error — a newer emitter talking to an older receiver. Logged so
    // a contract drift is visible before it becomes a mystery.
    log("info", "ingest dropped unknown fields", { tenantId, dropped: v.dropped });
  }
  if (v.clamped.length) log("warn", "ingest clamped fields", { tenantId, clamped: v.clamped });

  // ── 4. Write.
  const plan = planReportWrites({
    tenantId, report: v.report, receivedAtMs: now,
    lastSentAtMs: record.report ? record.report.lastSentAtMs : null,
    acceptedSentAts: ring,
  });
  const res = await executePlan(db, plan);
  if (res.deduped) {
    log("info", "ingest deduped: report already received", { tenantId, sentAt: v.report.sentAt });
    return { status: 200, body: ACCEPTED_BODY };
  }
  log("info", "ingest accepted", { tenantId, sentAt: v.report.sentAt, buildId: v.report.buildId });
  return { status: 202, body: ACCEPTED_BODY };
}

function bearerFrom(headers) {
  const h = (headers && (headers.authorization || headers.Authorization)) || "";
  const m = /^Bearer\s+(.+)$/i.exec(String(h).trim());
  return m ? m[1] : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 8 — HONEST DEGRADATION
//
// REQUIREMENT (b), and it is the classic monitoring bug, so it gets its own
// part: A TENANT THAT HAS STOPPED REPORTING MUST NEVER RENDER AS HEALTHY.
//
// The failure this prevents is the one `functions/index.js:3924` already has
// in the live codebase: `exports.health` returns `{ok:true}` without touching
// Firestore, so an uptime check pointed at it is GREEN DURING A TOTAL DATA
// OUTAGE. A registry that shows the last report's numbers with no indication
// of their age is the same bug wearing a fleet screen — worse, because those
// numbers are plausible and specific and Sam would act on them.
//
// So staleness is derived HERE, from wall-clock time and the absence of
// evidence. A tenant cannot report itself fresh; it can only BE fresh by
// arriving. And `trusted:false` is returned alongside, so a renderer has to
// go out of its way to show a stale figure as current.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * @returns {{state:'never'|'fresh'|'late'|'stale'|'dark', ageMs:number|null,
 *            hours:number|null, trusted:boolean, healthy:boolean,
 *            sortsFirst:boolean, label:string}}
 */
function stalenessOf(record, now) {
  const t = typeof now === "number" ? now : Date.now();
  const last = record && record.report ? toMs(record.report.lastReportAt) : null;

  if (last === null) {
    // NEVER REPORTED is its own state, not a very old report. A tenant
    // provisioned an hour ago whose emitter was never deployed and a tenant
    // whose app died three days ago are different problems with different
    // fixes, and collapsing them costs an operator the first ten minutes of
    // every such call.
    return {
      state: "never", ageMs: null, hours: null, trusted: false, healthy: false,
      sortsFirst: true, label: "no report yet",
    };
  }

  const ageMs = Math.max(0, t - last);
  const hours = Math.floor(ageMs / 3600000);
  if (ageMs <= STALE_THRESHOLDS.fresh) {
    return { state: "fresh", ageMs, hours, trusted: true, healthy: true, sortsFirst: false, label: "reporting" };
  }
  if (ageMs <= STALE_THRESHOLDS.late) {
    // Still trusted: at under six hours the counters are old but not
    // misleading, and calling a scheduler blip an outage is how an operator
    // learns to ignore the column.
    return { state: "late", ageMs, hours, trusted: true, healthy: false, sortsFirst: false, label: "late · " + hours + "h" };
  }
  if (ageMs <= STALE_THRESHOLDS.stale) {
    return { state: "stale", ageMs, hours, trusted: false, healthy: false, sortsFirst: false, label: "stale · " + hours + "h" };
  }
  const days = Math.floor(ageMs / 86400000);
  // §3.1: renders in --negative, sorts above everything, and the attention
  // score for `dark` is 100 — this always wins.
  return { state: "dark", ageMs, hours, trusted: false, healthy: false, sortsFirst: true, label: "no report · " + days + "d" };
}

/**
 * The one signal CP-1 hands CP-3's `attention()` (cross-scope contract 3).
 * Exported so the sort and the alerts consume the SAME definition of dark —
 * two definitions disagree, and Sam ends up believing the wrong one.
 */
function darkSignal(record, now) {
  const s = stalenessOf(record, now);
  return { score: s.sortsFirst ? 100 : s.state === "stale" ? 40 : 0, state: s.state, phrase: s.label };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 9 — small helpers
// ═══════════════════════════════════════════════════════════════════════════

function str(v, max) {
  if (typeof v !== "string") return "";
  return v.trim().slice(0, max);
}
function int(v, min, max, fallback) {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.round(v)));
}
function hexOrNull(v, max) {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (!s || s.length > max || !/^[0-9a-f]+$/.test(s)) return null;
  return s;
}
/** ISO string or epoch ms → epoch ms. Anything else → null. */
function toMs(v) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v);
  if (typeof v === "string" && v) {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return null;
}
function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}
function setPath(obj, dotted, value) {
  const parts = dotted.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}
function dedupeSorted(list) {
  return [...new Set(list.filter((n) => typeof n === "number" && Number.isFinite(n)))].sort((a, b) => a - b);
}

module.exports = {
  // contract
  CONTRACT_VERSION, REPORT_CADENCE_MS, STALE_THRESHOLDS, TENANT_ID_RE,
  REPORT_SCHEMA, REPORT_BLOCKS, schemaLeafPaths, blankBlock,
  MAX_BODY_BYTES, FUTURE_SKEW_MS, MAX_REPORT_AGE_MS,
  RATE_WINDOW_MS, RATE_MAX_PER_WINDOW,
  // identity + placement
  mintTenantId, isTenantId, shortCodeFrom, TENANT_ID_ALPHABET, TENANT_ID_LENGTH,
  PLACEMENT_MODES, newPlacement, dataRootFor, findProjectIdLeaks, PROJECT_ID_SHAPE,
  // record
  newTenantRecord,
  // the operator-written half (PART 3b) — the no-PII invariant, mechanised
  IDENTITY_GAP_KEYS, CHECKLIST_KEYS, dedupeGapKeys,
  REGISTRY_FREE_TEXT_PATHS, assertRegistryRowIsClean,
  // pipeline
  authorizeReport, validateReport, planReportWrites, assertPlanIsAllowed,
  executePlan, ingestReport, receiptId,
  INGEST_WRITABLE, INGEST_FORBIDDEN_PREFIXES, REFUSED_BODY, ACCEPTED_BODY,
  // the no-PII invariant (PART 4b) — mechanism, not prose
  SAFE_KINDS, ENUM_VOCABULARY, assertSchemaIsClosed, isClosedString,
  assertNoFreeText, errorSignal, errorCodeOf, stackFingerprint,
  // degradation
  stalenessOf, darkSignal,
};
