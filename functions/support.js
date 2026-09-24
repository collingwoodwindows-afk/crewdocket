/**
 * functions/support.js — CONSENTED SUPPORT ACCESS, THE TENANT'S DATA EXPORT,
 * AND THE BREAK-GLASS. The trust layer of the control plane, server side.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS FILE IS
 * ═══════════════════════════════════════════════════════════════════════════
 * `docs/control-plane.md` §4 specifies support access as consent with a clock,
 * and §5.4 specifies export as the anti-hostage path. This module is the
 * server half of both, and it lives in the TENANT's project on purpose — that
 * is the whole design, not an implementation detail:
 *
 *   THE CONTROL PLANE HOLDS NO IAM ROLE IN THIS PROJECT. Not Editor, not
 *   Viewer, not datastore.user. Nothing. There is no standing credential to
 *   revoke because there is no standing credential. The only way anyone at
 *   the platform reads a row of this business's data is that the OWNER of
 *   this business wrote a grant document, in this project, that is still
 *   alive when the request arrives.
 *
 * That sentence is the product. It is also the sentence that is easiest to
 * quietly concede during a build ("just give the platform SA Viewer for
 * diagnostics, we'll tighten it later"), and the moment it is conceded,
 * consent is theatre, the history screen is a courtesy, and the claim on the
 * pricing page becomes a lie that a competitor will eventually find.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE FIVE LAWS OF THIS MODULE
 * ═══════════════════════════════════════════════════════════════════════════
 * 1. THE GRANT DOCUMENT IS THE ONLY AUTHORITY. Not the token, not the claim,
 *    not an IAM binding. `grantIsLive()` is consulted on every mint and the
 *    rules consult the document on every request, which is why revocation is
 *    instant instead of eventual. Caching the grant into the token would
 *    convert revocation back into expiry and is forbidden (§4.3).
 * 2. NOTHING EXTENDS. There is no extend(). A longer session is a NEW request
 *    and a NEW consent, linked by `supersedes`. A silent slide is the exact
 *    failure this design exists to prevent, so the capability is absent
 *    rather than guarded.
 * 3. NO ACTION WITHOUT ITS RECORD. Every state change writes its history line
 *    in the SAME transaction. If the history write fails, the action fails.
 *    That includes the ones that are not access at all — a declined request
 *    and an unanswered one both leave a permanent line, because "we asked and
 *    they said no" is exactly as important to a tenant as "we looked".
 * 4. THE COVENANT HOLDS HERE. No scope, at any level, under any emergency,
 *    opens a path that ends in a message to this business's customer.
 *    `pathPolicy()` denies it by name, and the name of the promise it is
 *    keeping travels with the denial so a test can be named after it.
 * 5. EXPORT NEVER CONSULTS MONEY. `exportAuthorization()` takes membership and
 *    nothing else. It is not that it checks billing and allows it — it does
 *    not receive billing. The failure mode here is never malice, it is
 *    entropy: nobody decides to hold data hostage, they just add one
 *    plan check to an export endpoint on a busy Tuesday.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY SO MUCH OF THIS FILE IS PURE FUNCTIONS
 * ═══════════════════════════════════════════════════════════════════════════
 * Same reason `functions/tenant.js` is: the parts that decide whether a
 * stranger sees a customer's phone number must be testable without a project,
 * a credential or a network. `pathPolicy`, `grantState`, `grantCovers`,
 * `parseAccessRequest`, `buildExportBundle` and `exportAuthorization` are
 * total functions of their arguments. The factory at the bottom is the only
 * thing that touches Firestore, and it is a thin transactional shell over
 * them.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS FILE DELIBERATELY DOES NOT DO
 * ═══════════════════════════════════════════════════════════════════════════
 *   · It does not register any HTTPS endpoint. Wiring is `functions/index.js`'s
 *     and belongs to whoever owns that file; this module is required, not
 *     deployed on its own. Nothing here runs at require time.
 *   · It does not send anything. It ENQUEUES notices into a collection, in the
 *     same transaction as the grant, so the record of "the tenant was told"
 *     is atomic with the thing they were told about. Delivery is somebody
 *     else's async job; the honesty is here.
 *   · It does not build the photo ZIP. Photos live in Storage and a hundred
 *     megabytes is not a Firestore transaction. It builds the MANIFEST, which
 *     is the part that makes the archive verifiable, and names the objects the
 *     archiver must fetch.
 */

const crypto = require("crypto");

// ═══════════════════════════════════════════════════════════════════════════
// PART 0 — VERSION AND VOCABULARY
// ═══════════════════════════════════════════════════════════════════════════
//
// This vocabulary is duplicated, deliberately and with a test, in
// `v2/src/lib/supportAccess.svelte.js`. The client cannot require a CJS
// module out of `functions/` (different bundle, different module system), and
// the alternative — the owner's consent screen inventing its own words for
// the scopes — is how a gap opens between WHAT THE TENANT WAS SHOWN and WHAT
// THE TOKEN CAN DO. That gap is the entire failure mode of consent UI. So:
// two copies, one canonical (this one), and `v2/scripts/support.test.mjs`
// fails the build the moment they differ by a character.

const SUPPORT_SCHEMA_VERSION = 1;

/**
 * The four scopes. "Access" is not one thing, and a single yes/no button is a
 * consent form that nobody can answer honestly.
 *
 *   maxMinutes   the ceiling, not a suggestion. A request for more is refused
 *                at parse time rather than silently trimmed — a support person
 *                who asked for 8h of message access should be told no, not
 *                quietly given 30m and left believing they have 8.
 *   customerPii  does this scope expose a row belonging to a THIRD PARTY —
 *                the tenant's customer, who never consented to anything and
 *                is not in this conversation.
 *   thirdParty   `read:comms` is singled out because message bodies are not
 *                the tenant's words. They are their customer's. The tenant can
 *                consent to us reading their own records; they cannot really
 *                consent on behalf of someone who texted them about a broken
 *                window. Hence: shortest clock, loudest banner, never bundled,
 *                and never reachable by break-glass at any severity.
 */
const SCOPES = Object.freeze({
  "read:diagnostics": Object.freeze({
    order: 1,
    kind: "read",
    area: "diagnostics",
    maxMinutes: 120,
    defaultMinutes: 120,
    customerPii: false,
    thirdParty: false,
  }),
  "read:records": Object.freeze({
    order: 2,
    kind: "read",
    area: "records",
    maxMinutes: 480,
    defaultMinutes: 120,
    customerPii: true,
    thirdParty: false,
  }),
  "read:comms": Object.freeze({
    order: 3,
    kind: "read",
    area: "comms",
    maxMinutes: 30,
    defaultMinutes: 30,
    customerPii: true,
    thirdParty: true,
  }),
  "write:records": Object.freeze({
    order: 4,
    kind: "write",
    area: "records",
    maxMinutes: 30,
    defaultMinutes: 30,
    customerPii: true,
    thirdParty: false,
  }),
});

const SCOPE_NAMES = Object.freeze(
  Object.keys(SCOPES).sort((a, b) => SCOPES[a].order - SCOPES[b].order)
);

/**
 * The durations offered. A short list, not a free number field: a free field
 * produces "10080" one tired evening and nobody notices for a week.
 * "Until revoked" is not on the list and is not implemented (law 2).
 */
const GRANT_DURATIONS_MIN = Object.freeze([30, 120, 480]);

/** An unanswered request dies. It never ripens into access. */
const REQUEST_TTL_MS = 72 * 60 * 60 * 1000;

/**
 * A session with no recorded access for this long closes itself. The clock a
 * tenant agreed to is a CEILING on exposure, not a booking — a grant left open
 * on a laptop in a coffee shop is exposure they did not price in.
 */
const IDLE_CLOSE_MS = 15 * 60 * 1000;

/** Justification floor for break-glass. Long enough that "urgent" fails. */
const BREAK_GLASS_MIN_JUSTIFICATION = 40;

/** Reason floor for an ordinary request. The owner has to be able to answer it. */
const REASON_MIN = 12;
const REASON_MAX = 500;

// ═══════════════════════════════════════════════════════════════════════════
// PART 1 — RESOURCES AND THE PATH POLICY
// ═══════════════════════════════════════════════════════════════════════════
//
// This app keeps a business in a fat document (`cwc/data`) plus a few
// satellites, so a "path" here is a LOGICAL RESOURCE, not a Firestore path.
// That is deliberate and it is the thing that survives the migration in
// `docs/control-plane.md` §2.4: when the data moves to shared infrastructure
// under a `tenants/{id}` prefix, the resource names below do not change and
// neither does one line of this policy.
//
// CLASSES
//   diagnostics  counts, shapes, settings that are not identity. No customer.
//   records      clients / jobs / invoices / quotes / leads / payments.
//   comms        message bodies and threads. A third party's words.
//   identity     the business's payment identity. Never writable. See below.
//   send         anything that ends as a message to a customer. THE COVENANT.
//   ledger       the support history and the ops log. Append-only, server-only.

const RESOURCES = Object.freeze({
  counts:            "diagnostics",
  schema:            "diagnostics",
  "settings.pay":    "diagnostics",
  "settings.app":    "diagnostics",
  opsLogTail:        "diagnostics",

  clients:           "records",
  jobs:              "records",
  invoices:          "records",
  quotes:            "records",
  leads:             "records",
  payments:          "records",
  commercialJobs:    "records",
  recurringSeries:   "records",
  photos:            "records",

  threads:           "comms",
  messages:          "comms",

  "settings.business": "identity",
  "settings.stripe":   "identity",
  "settings.etransfer": "identity",
  "settings.twilio":   "identity",

  campaigns:         "send",
  chase:             "send",
  sendQueue:         "send",
  templates:         "send",

  supportHistory:    "ledger",
  supportGrants:     "ledger",
  opsLog:            "ledger",
});

/**
 * The promises, named. Each string is the name of a commitment in
 * `docs/control-plane.md` §5.3, and `pathPolicy` returns it with every denial
 * so that the test suite can carry ONE ASSERTION PER PROMISE, named after it.
 *
 * The point of naming them: the day somebody adds a convenient send path to
 * make a support call easier, the build does not say "test 47 failed". It says
 * `covenant.no-customer-contact`. You cannot argue with that in a hurry, which
 * is the only time it matters.
 */
const PROMISES = Object.freeze({
  NO_READ_WITHOUT_GRANT:  "consent.no-read-without-grant",
  NO_WRITE_WITHOUT_CONSENT: "consent.no-write-without-escalation",
  NO_BLIND_WRITE:         "consent.no-write-without-matching-read",
  COMMS_NEEDS_ITS_OWN:    "consent.comms-is-its-own-scope",
  COVENANT:               "covenant.no-customer-contact",
  PAYMENT_IDENTITY:       "money.no-payment-identity-change",
  LEDGER_APPEND_ONLY:     "ledger.append-only-server-only",
  EXPIRED:                "clock.grant-not-live",
  READ_ONLY:              "clock.grant-is-read-only",
  BREAKGLASS_NO_COMMS:    "breakglass.never-reaches-a-third-party",
  UNKNOWN_RESOURCE:       "policy.deny-by-default",
});

/**
 * THE DECISION FUNCTION. Pure, total, and the only place in the system that
 * says yes.
 *
 * @param {string} resource one of RESOURCES' keys. Anything else is DENIED —
 *   deny-by-default is not a stylistic preference here: a resource added to
 *   the product next year and not added to this map must fail closed, because
 *   the alternative is a new collection that is silently readable under a
 *   grant nobody wrote it into.
 * @param {'read'|'write'} op
 * @param {object} grant the grant document (or a synthesised break-glass one).
 * @param {number} nowMs
 * @returns {{allow: boolean, promise: string|null, reason: string}}
 */
function pathPolicy(resource, op, grant, nowMs) {
  const deny = (promise, reason) => ({allow: false, promise, reason});

  const cls = RESOURCES[resource];
  if (!cls) {
    return deny(
      PROMISES.UNKNOWN_RESOURCE,
      `"${resource}" is not a resource this policy knows. Unknown means denied.`
    );
  }

  // ── THE COVENANT. First, before anything else, and it does not consult the
  // grant at all — because there is no grant that opens it, no scope that
  // opens it, and no emergency that opens it. The tenant's relationship with
  // their customer is the thing being sold. The platform touching it once
  // ends the product.
  if (cls === "send") {
    return deny(
      PROMISES.COVENANT,
      "No support session can reach a path that ends in a message to this " +
      "business's customer. Campaigns, the chase ladder, the send queue and " +
      "the message templates are closed under every scope, including write, " +
      "including break-glass."
    );
  }

  // ── The money-redirection vector. Changing the e-transfer address, the
  // Stripe keys or the business name that prints on a customer's bank
  // statement is not an action with a consent flow, it is an action that does
  // not exist. If a tenant needs it changed, Sam talks them through it on
  // their own screen. Reading it is fine and useful (a wrong descriptor is a
  // real support call); writing it is never.
  if (cls === "identity" && op === "write") {
    return deny(
      PROMISES.PAYMENT_IDENTITY,
      "A support session can never change where this business's money goes. " +
      "Payment identity is read-only under every scope."
    );
  }

  // ── The ledger. The record of what was done to a tenant cannot be edited by
  // the party it records. That includes the platform. Appends happen
  // server-side inside makeSupportDesk and nowhere else.
  if (cls === "ledger" && op === "write") {
    return deny(
      PROMISES.LEDGER_APPEND_ONLY,
      "The support history and the ops log are append-only and are written " +
      "by the server alone. No client identity, platform included, can " +
      "modify them."
    );
  }

  if (!grant) {
    return deny(
      PROMISES.NO_READ_WITHOUT_GRANT,
      "There is no grant. With no grant the platform can see this business's " +
      "registry record and its aggregate counts, and zero rows of its data."
    );
  }

  const state = grantState(grant, nowMs);
  if (state !== "live") {
    return deny(
      PROMISES.EXPIRED,
      `The grant is ${state}, not live. Access ends at the document, on the ` +
      "next request — never at token expiry."
    );
  }

  const scopes = grantScopes(grant);

  // ── Break-glass never reaches a third party's words. Argued rather than
  // asserted: the emergency belongs to the TENANT. Their customers' messages
  // are not theirs to hand over under someone else's urgency, and an
  // unconsented read of a stranger's text about their broken window is the one
  // disclosure that has no defence afterwards. Every genuine emergency this
  // design anticipates — a lockout, a data-loss event — is resolvable without
  // it.
  if (grant.breakGlass && cls === "comms") {
    return deny(
      PROMISES.BREAKGLASS_NO_COMMS,
      "Break-glass never opens message bodies. Those words belong to this " +
      "business's customers, who consented to nothing."
    );
  }

  if (cls === "comms" && !scopes.includes("read:comms")) {
    return deny(
      PROMISES.COMMS_NEEDS_ITS_OWN,
      "Message bodies need `read:comms`, which is requested and consented " +
      "separately and is never bundled into a records grant."
    );
  }

  if (op === "write") {
    if (grant.readOnly) {
      return deny(
        PROMISES.READ_ONLY,
        "This grant is read-only. A write is a separate request and a " +
        "separate consent."
      );
    }
    const need = `write:${cls === "diagnostics" ? "records" : cls}`;
    if (!scopes.includes(need)) {
      return deny(
        PROMISES.NO_WRITE_WITHOUT_CONSENT,
        `Writing ${resource} needs \`${need}\`, granted separately.`
      );
    }
    // You may not write blind. A corrective write made without having read the
    // record it corrects is how tenant B's fix lands in tenant A's book, and
    // it is also how a well-meant fix overwrites a field the operator never
    // saw.
    if (!scopes.includes(`read:${cls}`)) {
      return deny(
        PROMISES.NO_BLIND_WRITE,
        `\`${need}\` requires a live \`read:${cls}\` in the same grant. ` +
        "Nobody writes into a book they cannot see."
      );
    }
    return {allow: true, promise: null, reason: ""};
  }

  // reads
  const needRead = `read:${cls}`;
  if (cls === "identity") {
    // Identity is readable under diagnostics — a wrong descriptor on a
    // customer's bank statement is a support call, and reading it exposes no
    // customer.
    if (scopes.includes("read:diagnostics") || scopes.includes("read:records")) {
      return {allow: true, promise: null, reason: ""};
    }
    return deny(PROMISES.NO_READ_WITHOUT_GRANT, "No read scope in this grant.");
  }
  if (!scopes.includes(needRead)) {
    return deny(
      PROMISES.NO_READ_WITHOUT_GRANT,
      `Reading ${resource} needs \`${needRead}\`; this grant carries ` +
      (scopes.length ? scopes.join(", ") : "nothing") + "."
    );
  }
  return {allow: true, promise: null, reason: ""};
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 2 — REQUEST AND GRANT STATE
// ═══════════════════════════════════════════════════════════════════════════

function normalizeScope(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(SCOPES, s) ? s : "";
}

function isValidScope(raw) {
  return normalizeScope(raw) !== "";
}

/** Scopes on a grant, normalised, deduped, invalid entries dropped. */
function grantScopes(grant) {
  const raw = Array.isArray(grant && grant.scopes) ? grant.scopes
            : grant && grant.scope ? [grant.scope]
            : [];
  const out = [];
  for (const s of raw) {
    const n = normalizeScope(s);
    if (n && !out.includes(n)) out.push(n);
  }
  return out.sort((a, b) => SCOPES[a].order - SCOPES[b].order);
}

function toMs(v) {
  if (v === null || v === undefined || v === "") return NaN;
  if (typeof v === "number") return v;
  if (v instanceof Date) return v.getTime();
  // Admin SDK Timestamp
  if (typeof v === "object" && typeof v.toMillis === "function") return v.toMillis();
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : NaN;
}

/**
 * @returns {'pending'|'granted'|'declined'|'expired'|'withdrawn'}
 *
 * The state machine has NO edge from `pending` to any form of access. Silence
 * is not consent, and the test suite asserts it by walking every transition.
 */
function requestState(req, nowMs) {
  if (!req) return "expired";
  const s = String(req.state || "pending");
  if (s === "granted" || s === "declined" || s === "withdrawn") return s;
  const exp = toMs(req.expiresAt);
  if (Number.isFinite(exp) && nowMs >= exp) return "expired";
  return "pending";
}

/**
 * @returns {'live'|'revoked'|'expired'|'idle'|'none'}
 *
 * `idle` is distinct from `expired` on purpose. The tenant sees the difference
 * in their history — "closed itself after 15 minutes of no activity" is a very
 * different sentence from "ran to the end of the two hours you approved", and
 * the second one, repeated, is what a tenant is entitled to ask about.
 */
function grantState(grant, nowMs) {
  if (!grant) return "none";
  if (grant.revokedAt) return "revoked";
  const exp = toMs(grant.expiresAt);
  if (!Number.isFinite(exp)) return "expired"; // no clock ⇒ no grant. Fail closed.
  if (nowMs >= exp) return "expired";
  const last = toMs(grant.lastAccessAt != null ? grant.lastAccessAt : grant.grantedAt);
  if (Number.isFinite(last) && nowMs - last >= IDLE_CLOSE_MS) return "idle";
  return "live";
}

function grantIsLive(grant, nowMs) {
  return grantState(grant, nowMs) === "live";
}

/** Does this grant carry every scope in `needed`? */
function grantCovers(grant, needed, nowMs) {
  if (!grantIsLive(grant, nowMs)) return false;
  const have = grantScopes(grant);
  const want = (Array.isArray(needed) ? needed : [needed]).map(normalizeScope);
  return want.length > 0 && want.every((s) => s && have.includes(s));
}

/** Milliseconds left, floored at zero. */
function remainingMs(grant, nowMs) {
  const exp = toMs(grant && grant.expiresAt);
  if (!Number.isFinite(exp)) return 0;
  return Math.max(0, exp - nowMs);
}

/**
 * Parse an inbound access request. AUTH BEFORE SHAPE is the caller's job
 * (see `functions/index.js` resolveProvisionCaller); this validates content.
 *
 * Refuses rather than trims: see the note on SCOPES.maxMinutes.
 */
function parseAccessRequest(body, nowMs) {
  const b = body && typeof body === "object" ? body : {};
  const reason = String(b.reason == null ? "" : b.reason).trim();

  if (reason.length < REASON_MIN) {
    return {
      ok: false, status: 400,
      error: "A support request needs a reason the owner can actually answer " +
             `(at least ${REASON_MIN} characters). This text is shown to them ` +
             "verbatim and is kept in their history forever.",
    };
  }
  if (reason.length > REASON_MAX) {
    return {ok: false, status: 400, error: `Reason is limited to ${REASON_MAX} characters.`};
  }

  const rawScopes = Array.isArray(b.scopes) ? b.scopes : b.scope ? [b.scope] : [];
  const scopes = [];
  for (const s of rawScopes) {
    const n = normalizeScope(s);
    if (!n) {
      return {ok: false, status: 400, error: `Unknown scope "${String(s)}". Valid: ${SCOPE_NAMES.join(", ")}.`};
    }
    if (!scopes.includes(n)) scopes.push(n);
  }
  if (!scopes.length) {
    return {ok: false, status: 400, error: "At least one scope is required."};
  }

  // write:* is never bundled. It is asked for on its own, so the owner's
  // consent screen shows one escalation at a time and the answer means
  // something.
  const writes = scopes.filter((s) => SCOPES[s].kind === "write");
  const reads = scopes.filter((s) => SCOPES[s].kind === "read");
  for (const w of writes) {
    const area = SCOPES[w].area;
    if (!reads.some((r) => SCOPES[r].area === area)) {
      return {
        ok: false, status: 400,
        error: `${w} must be requested alongside read:${area}. Nobody writes into a book they cannot see.`,
      };
    }
  }
  if (scopes.includes("read:comms") && scopes.length > 1) {
    return {
      ok: false, status: 400,
      error: "read:comms is requested on its own. Those are a third party's " +
             "words and they get their own question, their own clock and " +
             "their own answer.",
    };
  }

  const minutes = Number(b.minutes);
  if (!GRANT_DURATIONS_MIN.includes(minutes)) {
    return {
      ok: false, status: 400,
      error: `Duration must be one of ${GRANT_DURATIONS_MIN.join(" / ")} minutes.`,
    };
  }
  const cap = Math.min(...scopes.map((s) => SCOPES[s].maxMinutes));
  if (minutes > cap) {
    return {
      ok: false, status: 400,
      error: `${scopes.join(" + ")} is capped at ${cap} minutes. Ask for less, ` +
             "or ask again later — this is not trimmed silently.",
    };
  }

  const requestedBy = String(b.requestedBy == null ? "" : b.requestedBy).trim();
  if (!requestedBy) return {ok: false, status: 400, error: "requestedBy is required."};

  return {
    ok: true,
    request: {
      v: SUPPORT_SCHEMA_VERSION,
      reason,
      scopes,
      minutes,
      requestedBy,
      requestedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + REQUEST_TTL_MS).toISOString(),
      state: "pending",
      ticket: String(b.ticket == null ? "" : b.ticket).trim().slice(0, 64),
    },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 3 — BREAK-GLASS
// ═══════════════════════════════════════════════════════════════════════════
//
// THE PROBLEM. A tenant is locked out and cannot grant. Or the book is
// actively losing data at 6am and waiting eight hours for an owner to wake up
// and tap Grant is not support, it is watching. A design with no emergency
// path does not produce zero emergency access — it produces emergency access
// that happens off the record, through a console, at 3am, with no trail. That
// is strictly worse than designing it.
//
// THE RULE THAT MAKES IT A BREAK-GLASS AND NOT A BACKDOOR: it is MORE audited
// than the consented path, not less. Specifically —
//
//   · TWO KEYS. The platform service-account identity AND a break-glass secret
//     that is not in the console, not in a password manager Sam is signed into
//     all day, and not on his phone. A single compromised console session must
//     not be able to open a tenant's book.
//   · A WRITTEN JUSTIFICATION, at least 40 characters, stored VERBATIM in the
//     tenant's own history. Not a code, not a dropdown. A sentence someone has
//     to write and later stand behind.
//   · THE NOTICE IS A PRECONDITION, NOT A CONSEQUENCE. It is written in the
//     same transaction as the grant. If the notice cannot be written, the
//     grant is not created. An invisible break-glass is a backdoor; making the
//     notice atomic is what makes that structural instead of aspirational.
//   · SHORTER THAN CONSENT, NOT LONGER. Emergencies are not the time to get
//     more time.
//   · NARROWER THAN CONSENT. `read:comms` is unreachable at every severity
//     (see pathPolicy). `write:records` is reachable only under the
//     `dataloss` class, and only with the tenant's short code typed.
//   · A PATTERN IS VISIBLE RATHER THAN BLOCKED. A rate limit on an emergency
//     path is a decision to let a real emergency fail in order to punish a
//     habit. So the third break-glass in 30 days is not refused — it is
//     stamped `patternFlag: true`, which surfaces in the tenant's history and
//     in the fleet's attention score. Habits become visible; emergencies still
//     work.
//   · IT IS NOT CLOSED WHEN IT EXPIRES. It is closed when the TENANT
//     ACKNOWLEDGES it. Until then their app carries a banner they cannot
//     dismiss, because the point of the record is that they read it.

const BREAK_GLASS_CLASSES = Object.freeze({
  lockout: Object.freeze({
    scopes: Object.freeze(["read:diagnostics"]),
    minutes: 60,
    needsShortCode: false,
    plain: "The owner cannot sign in, so they cannot grant access. This opens " +
           "settings and counts only — no customer records.",
  }),
  dataloss: Object.freeze({
    scopes: Object.freeze(["read:records", "write:records"]),
    minutes: 30,
    needsShortCode: true,
    plain: "Records are being lost or corrupted right now and waiting for a " +
           "reply would cost data that cannot be recovered.",
  }),
});

const BREAK_GLASS_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const BREAK_GLASS_PATTERN_AT = 3;

/**
 * Validate a break-glass invocation. Pure — the secret comparison and the
 * pattern count are done by the caller, which is the only part that needs
 * state.
 */
function parseBreakGlass(body, nowMs) {
  const b = body && typeof body === "object" ? body : {};
  const cls = String(b.class || "").trim().toLowerCase();
  const spec = BREAK_GLASS_CLASSES[cls];
  if (!spec) {
    return {
      ok: false, status: 400,
      error: `Break-glass class must be one of: ${Object.keys(BREAK_GLASS_CLASSES).join(", ")}.`,
    };
  }
  const justification = String(b.justification == null ? "" : b.justification).trim();
  if (justification.length < BREAK_GLASS_MIN_JUSTIFICATION) {
    return {
      ok: false, status: 400,
      error: "Break-glass needs a written justification of at least " +
             `${BREAK_GLASS_MIN_JUSTIFICATION} characters. It is stored word for ` +
             "word in this business's own support history, where they will read it.",
    };
  }
  if (spec.needsShortCode && !String(b.shortCode || "").trim()) {
    return {ok: false, status: 400, error: "This class requires the tenant's short code, typed."};
  }
  const actor = String(b.actor == null ? "" : b.actor).trim();
  if (!actor) return {ok: false, status: 400, error: "actor is required."};

  return {
    ok: true,
    breakGlass: {
      v: SUPPORT_SCHEMA_VERSION,
      class: cls,
      scopes: spec.scopes.slice(),
      minutes: spec.minutes,
      justification,
      actor,
      shortCode: String(b.shortCode || "").trim(),
      openedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + spec.minutes * 60000).toISOString(),
    },
  };
}

/** Timing-safe secret comparison. An empty expected value never matches. */
function secretEquals(supplied, expected) {
  const a = Buffer.from(String(supplied || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (b.length === 0 || a.length !== b.length) {
    // Still burn a comparison so length is not a timing oracle.
    try { crypto.timingSafeEqual(a, a); } catch (_) {}
    return false;
  }
  try { return crypto.timingSafeEqual(a, b); } catch (_) { return false; }
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 4 — THE RECORD
// ═══════════════════════════════════════════════════════════════════════════
//
// What separates this from "we log support access" is that the log is the
// TENANT'S. Same rows Sam sees, in their app, exportable, and not deletable by
// the platform. `docs/control-plane.md` §4.5 makes the argument and the part
// worth repeating is the timing one: this costs almost nothing to build now
// and is UNBUILDABLE RETROACTIVELY. A history screen that begins on the day of
// the first complaint is worse than never offering one.
//
// A consequence nobody plans for and everybody discovers: the note field gets
// better. The thing you would not write down if the tenant could read it was
// never worth writing down.

const HISTORY_KINDS = Object.freeze([
  "requested",      // we asked
  "granted",        // they said yes
  "declined",       // they said no  ← kept forever, deliberately
  "expired",        // they never answered ← also kept, see below
  "withdrawn",      // we took the ask back
  "opened",         // a token was minted
  "read",           // what was looked at, as counts
  "wrote",          // what was changed, with a diff
  "denied",         // what was ATTEMPTED and refused ← see the note below
  "revoked",        // they pulled it mid-session
  "closed",         // ran out, or went idle
  "breakglass",     // we went in without asking
  "acknowledged",   // they read the break-glass notice
  "exported",       // they took their book
]);

/**
 * Build one append-only history line.
 *
 * `summary` is written in plain words on purpose. A history screen whose rows
 * say `scope=read:records n=42` is a log, and a log is something a tenant
 * scrolls past. "Sam read 42 client records" is a sentence, and a sentence is
 * something they can be angry about — which is the correct affordance.
 */
function historyEntry({kind, at, actor, grantId, requestId, scopes, summary, detail, breakGlass, patternFlag}) {
  if (!HISTORY_KINDS.includes(kind)) {
    throw Object.assign(new Error(`unknown history kind "${kind}"`), {status: 500});
  }
  return {
    v: SUPPORT_SCHEMA_VERSION,
    kind,
    at: at || new Date().toISOString(),
    actor: String(actor || "unknown"),
    grantId: grantId || null,
    requestId: requestId || null,
    scopes: Array.isArray(scopes) ? scopes.slice() : [],
    summary: String(summary || ""),
    detail: detail && typeof detail === "object" ? detail : null,
    breakGlass: !!breakGlass,
    patternFlag: !!patternFlag,
    // Tenant-visible by construction. There is no second, private log —
    // `docs/control-plane.md` §4.5: if the tenant's copy were a summary they
    // would eventually find the difference, and finding it is worse than
    // never having offered the screen.
    tenantVisible: true,
  };
}

/**
 * Reads are recorded as COUNTS BY RESOURCE, never as contents.
 *
 * Two reasons, and the second is the one people miss. (1) An audit log that
 * copies the rows it audits doubles the exposure it exists to police. (2) The
 * log outlives the data: it survives offboarding by design (§5.5), so a log
 * carrying customer rows would resurrect a deleted book inside the record of
 * its deletion.
 */
function summariseReads(paths) {
  const counts = {};
  for (const p of Array.isArray(paths) ? paths : []) {
    const key = String(p || "").split("/")[0] || "unknown";
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

/**
 * A write is recorded with a before/after diff, because "wrote to clients"
 * is not accountability. Values are stringified and clipped — the diff is
 * evidence of a change, not a second copy of the record.
 */
function diffFields(before, after, limit = 40) {
  const out = [];
  const keys = new Set([
    ...Object.keys(before && typeof before === "object" ? before : {}),
    ...Object.keys(after && typeof after === "object" ? after : {}),
  ]);
  for (const k of keys) {
    const b = before ? before[k] : undefined;
    const a = after ? after[k] : undefined;
    if (JSON.stringify(b) === JSON.stringify(a)) continue;
    out.push({
      field: k,
      from: clip(b, limit),
      to: clip(a, limit),
    });
  }
  return out.sort((x, y) => (x.field < y.field ? -1 : 1));
}

function clip(v, limit) {
  if (v === undefined) return null;
  if (v === null) return null;
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > limit ? s.slice(0, limit) + "…" : s;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 5 — EXPORT: THE ANTI-HOSTAGE PATH
// ═══════════════════════════════════════════════════════════════════════════
//
// `docs/crewdocket-readiness.md` §6.1 is the rule and it is one line of
// discipline: read and export are a function of the tenant's DATA, never of
// their payment status. `allow read` is unconditional across every account
// state including suspended and cancelled; only create/update ever consults a
// plan.
//
// THE COMPETITIVE HALF, which is not a nice-to-have. ServiceTitan customers
// report needing counsel to extract their own records, and documented
// early-termination fees in the tens of thousands. "Your data is yours, one
// click, no contract" is a sentence that closes deals against that — but only
// if it is TRUE ON THE DAY THEY CANCEL, which is the one day nobody tests.
//
// So the design has two halves and the weak one is deliberate:
//   · THIS FILE builds the bundle server-side for the full archive (photos,
//     PDFs, thread history) and hands the signed URL to the TENANT'S OWNER —
//     never to the console, never to Sam. §5.4: an export archive is the
//     highest-value PII object this platform will ever produce and one leaked
//     URL is every customer of that business.
//   · `v2/src/lib/supportAccess.svelte.js` builds a CSV+JSON copy IN THE
//     BROWSER, from the document already loaded. That path cannot be gated by
//     a server, because it does not use one. It is the answer to "what if the
//     platform is hostile, or gone".

/**
 * THE COLUMN SPEC. Declarative on purpose: the client module carries the same
 * table and `v2/scripts/support.test.mjs` compares them field by field, so the
 * browser export and the server export can never drift into two different
 * books.
 *
 * Each column is `[header, ...fallback field chain]`. The chains mirror the
 * precedence the app's own renderers use (`billToName || clientName`,
 * `description || desc`, `rate ?? price`) because an export that disagrees
 * with the screen is a support ticket, not an export.
 *
 * A blank cell is never a loss: `book.json` is the full-fidelity copy and the
 * README says so in the archive itself.
 */
const EXPORT_TABLES = Object.freeze([
  Object.freeze({
    file: "clients.csv", source: "clients", label: "Clients",
    columns: Object.freeze([
      Object.freeze(["id", "id"]),
      Object.freeze(["name", "name"]),
      Object.freeze(["phone", "phone"]),
      Object.freeze(["email", "email"]),
      Object.freeze(["address", "address"]),
      Object.freeze(["city", "city"]),
      Object.freeze(["postal", "postal", "postalCode"]),
      Object.freeze(["type", "type"]),
      Object.freeze(["status", "status", "leadStatus"]),
      Object.freeze(["tags", "tags"]),
      Object.freeze(["notes", "notes"]),
      Object.freeze(["smsOptOut", "smsOptOut"]),
      Object.freeze(["smsOptOutAt", "smsOptOutAt"]),
      Object.freeze(["smsOptInAt", "smsOptInAt"]),
      Object.freeze(["createdAt", "createdAt"]),
      Object.freeze(["createdBy", "createdBy"]),
    ]),
  }),
  Object.freeze({
    file: "jobs.csv", source: "jobs", label: "Jobs",
    columns: Object.freeze([
      Object.freeze(["id", "id"]),
      Object.freeze(["clientId", "clientId"]),
      Object.freeze(["clientName", "clientName"]),
      Object.freeze(["date", "date"]),
      Object.freeze(["time", "time"]),
      Object.freeze(["service", "service"]),
      Object.freeze(["address", "address"]),
      Object.freeze(["cleaner", "cleaner", "assignedTo"]),
      Object.freeze(["status", "status"]),
      Object.freeze(["price", "price", "total"]),
      Object.freeze(["notes", "notes"]),
      Object.freeze(["completedAt", "completedAt"]),
      Object.freeze(["paidAt", "paidAt"]),
      Object.freeze(["payMethod", "payMethod"]),
      Object.freeze(["invoiceId", "invoiceId"]),
      Object.freeze(["createdAt", "createdAt"]),
    ]),
  }),
  Object.freeze({
    file: "invoices.csv", source: "invoices", label: "Invoices (one row per line item)",
    // The only table that fans out. An invoice with three lines is three rows
    // sharing the header fields, because a crew owner opening this in Excel
    // wants to sum a column, and a JSON blob in a cell is not a column.
    flatten: "items",
    columns: Object.freeze([
      Object.freeze(["id", "id"]),
      Object.freeze(["number", "num", "number"]),
      Object.freeze(["clientId", "clientId"]),
      Object.freeze(["clientName", "billToName", "clientName"]),
      Object.freeze(["issuedAt", "issuedAt", "createdAt", "date"]),
      Object.freeze(["dueAt", "dueAt", "dueDate"]),
      Object.freeze(["status", "status"]),
      Object.freeze(["subtotal", "total"]),
      Object.freeze(["hst", "hst"]),
      Object.freeze(["grand", "grand"]),
      Object.freeze(["paidAt", "paidAt"]),
      Object.freeze(["payMethod", "payMethod"]),
    ]),
    lineColumns: Object.freeze([
      Object.freeze(["lineNo", "__index"]),
      Object.freeze(["lineDescription", "description", "desc"]),
      Object.freeze(["lineQty", "qty", "quantity"]),
      Object.freeze(["lineRate", "rate", "price"]),
      Object.freeze(["lineAmount", "amount"]),
    ]),
  }),
  Object.freeze({
    file: "quotes.csv", source: "quotes", label: "Quotes",
    columns: Object.freeze([
      Object.freeze(["id", "id"]),
      Object.freeze(["number", "num", "number"]),
      Object.freeze(["clientId", "clientId"]),
      Object.freeze(["clientName", "clientName"]),
      Object.freeze(["createdAt", "createdAt", "date"]),
      Object.freeze(["status", "status"]),
      Object.freeze(["total", "total"]),
      Object.freeze(["deposit", "deposit", "depositAmount"]),
      Object.freeze(["acceptedAt", "acceptedAt"]),
      Object.freeze(["expiresAt", "expiresAt"]),
    ]),
  }),
  Object.freeze({
    file: "leads.csv", source: "leads", label: "Leads",
    columns: Object.freeze([
      Object.freeze(["id", "id"]),
      Object.freeze(["name", "name"]),
      Object.freeze(["phone", "phone"]),
      Object.freeze(["email", "email"]),
      Object.freeze(["source", "source"]),
      Object.freeze(["message", "message", "notes"]),
      Object.freeze(["receivedAt", "receivedAt", "createdAt"]),
      Object.freeze(["status", "status"]),
    ]),
  }),
  Object.freeze({
    file: "payments.csv", source: "payments", label: "Payments",
    columns: Object.freeze([
      Object.freeze(["id", "id"]),
      Object.freeze(["invoiceId", "invoiceId"]),
      Object.freeze(["clientId", "clientId"]),
      Object.freeze(["amount", "amount"]),
      Object.freeze(["method", "method", "payMethod"]),
      Object.freeze(["receivedAt", "receivedAt", "date"]),
      Object.freeze(["collectedBy", "collectedBy", "cashCollector"]),
      Object.freeze(["reference", "reference", "ref"]),
    ]),
  }),
  Object.freeze({
    file: "messages.csv", source: "messages", label: "Message archive (consent evidence)",
    columns: Object.freeze([
      Object.freeze(["threadId", "threadId"]),
      Object.freeze(["phone", "phone"]),
      Object.freeze(["clientId", "clientId"]),
      Object.freeze(["direction", "direction"]),
      Object.freeze(["at", "at", "createdAt"]),
      Object.freeze(["status", "status"]),
      Object.freeze(["body", "body", "text"]),
    ]),
  }),
  Object.freeze({
    file: "photos-manifest.csv", source: "photos", label: "Photo manifest",
    columns: Object.freeze([
      Object.freeze(["path", "path"]),
      Object.freeze(["scope", "scope"]),
      Object.freeze(["ownerId", "ownerId"]),
      Object.freeze(["ownerLabel", "ownerLabel"]),
      Object.freeze(["photoId", "photoId"]),
      Object.freeze(["uploadedAt", "uploadedAt", "timeCreated"]),
      Object.freeze(["bytes", "bytes", "size"]),
      Object.freeze(["contentType", "contentType"]),
    ]),
  }),
]);

function pluck(row, chain) {
  for (let i = 1; i < chain.length; i++) {
    const v = row ? row[chain[i]] : undefined;
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return "";
}

function csvCell(v) {
  if (v === null || v === undefined) return "";
  const s = Array.isArray(v) ? v.join("; ")
          : typeof v === "object" ? JSON.stringify(v)
          : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function csvRow(cells) { return cells.map(csvCell).join(","); }

/**
 * Render one table to CSV text.
 *
 * NO BOM HERE. The BOM belongs to the download step (the browser copy adds
 * it, exactly as `crewStatement.js` does, so Excel reads accents correctly) —
 * putting it inside the archive member would corrupt the first header cell for
 * every non-Excel reader, which is most of them.
 */
function tableCsv(spec, rows) {
  const list = Array.isArray(rows) ? rows : [];
  const headers = spec.columns.map((c) => c[0]);
  const lineHeaders = spec.lineColumns ? spec.lineColumns.map((c) => c[0]) : [];
  const out = [csvRow([...headers, ...lineHeaders])];

  for (const row of list) {
    const base = spec.columns.map((c) => pluck(row, c));
    if (!spec.flatten) { out.push(csvRow(base)); continue; }
    const lines = Array.isArray(row && row[spec.flatten]) ? row[spec.flatten] : [];
    if (!lines.length) { out.push(csvRow([...base, ...lineHeaders.map(() => "")])); continue; }
    lines.forEach((li, i) => {
      const withIndex = Object.assign({}, li, {__index: i + 1});
      out.push(csvRow([...base, ...spec.lineColumns.map((c) => pluck(withIndex, c))]));
    });
  }
  return out.join("\r\n") + "\r\n";
}

/**
 * AUTHORISATION FOR EXPORT.
 *
 * Read the signature. It takes ONE argument and that argument is membership.
 * There is no billing parameter, no plan parameter, no tenant record. It is
 * not that this function checks the account state and decides to allow it —
 * IT CANNOT SEE THE ACCOUNT STATE. That is the difference between a policy and
 * a guarantee, and `v2/scripts/support.test.mjs` asserts both the arity and
 * the absence of the words, grep-shaped, over this function's own source.
 *
 * A cancelled tenant, a suspended tenant, a tenant 90 days past due and a
 * tenant who has told us what they think of us all get the same answer.
 */
function exportAuthorization(membership) {
  const m = membership && typeof membership === "object" ? membership : null;
  if (!m || !m.uid) {
    return {ok: false, status: 401, error: "Sign in to export."};
  }
  const role = String(m.role || "").toLowerCase();
  // Owners and admins export the whole book. Crew do not — not because of
  // money, but because a cleaner's phone should not be able to walk out with
  // the client list. That is the tenant's own access control, not ours.
  if (role !== "owner" && role !== "admin") {
    return {
      ok: false, status: 403,
      error: "Only the business owner can export the whole book. Ask them — " +
             "they can do it in one click and nothing stops them.",
    };
  }
  return {ok: true, uid: m.uid, role};
}

/**
 * Build the portable book. Pure — takes the data, returns the files.
 *
 * @param {object} src { raw, quotes, messages, photos, business, now }
 *   `raw` is the fat doc (`cwc/data`) exactly as stored. `quotes` is the
 *   satellite doc's array. `photos` is the Storage listing, already gathered.
 * @returns {{ files: Array<{name,type,text}>, manifest: object }}
 */
function buildExportBundle(src) {
  const s = src && typeof src === "object" ? src : {};
  const raw = s.raw && typeof s.raw === "object" ? s.raw : {};
  const nowIso = new Date(Number(s.now) || Date.now()).toISOString();
  const business = String(s.business || "This business");

  // The lead alias is the 2026-05-15 incident wearing a different hat: the
  // on-disk field is `formspreeLeads`, some readers say `leads`, and an export
  // that reads only one name silently ships a book with the leads missing.
  // Take whichever is longer, exactly as the store and the wipe-guard do.
  const ownLeads = Array.isArray(raw.formspreeLeads) ? raw.formspreeLeads : [];
  const aliasLeads = Array.isArray(raw.leads) ? raw.leads : [];
  const leads = ownLeads.length >= aliasLeads.length ? ownLeads : aliasLeads;

  const sources = {
    clients: Array.isArray(raw.clients) ? raw.clients : [],
    jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
    invoices: Array.isArray(raw.invoices) ? raw.invoices : [],
    quotes: Array.isArray(s.quotes) ? s.quotes : (Array.isArray(raw.quotes) ? raw.quotes : []),
    leads,
    payments: Array.isArray(raw.payments) ? raw.payments : [],
    messages: Array.isArray(s.messages) ? s.messages : [],
    photos: Array.isArray(s.photos) ? s.photos : [],
  };

  const files = [];
  const counts = {};
  for (const spec of EXPORT_TABLES) {
    const rows = sources[spec.source] || [];
    counts[spec.source] = rows.length;
    files.push({name: spec.file, type: "text/csv", text: tableCsv(spec, rows)});
  }

  // FULL FIDELITY. Everything on the document, not just the eight tables —
  // templates, campaigns, crew roster, recurring series, settings, payouts.
  // "You have all of it" is only literally true if this file exists.
  const book = Object.assign({}, raw, {
    quotes: sources.quotes,
    messages: sources.messages,
    photos: sources.photos,
    _export: {
      v: SUPPORT_SCHEMA_VERSION,
      generatedAt: nowIso,
      business,
      counts,
      note: "Full-fidelity copy. The CSV files beside this are a convenience " +
            "view; every value is here, in the shape the app stores it.",
    },
  });
  files.push({name: "book.json", type: "application/json", text: JSON.stringify(book, null, 2)});
  files.push({name: "README.txt", type: "text/plain", text: exportReadme(business, nowIso, counts, sources.photos.length)});

  return {
    files,
    manifest: {
      v: SUPPORT_SCHEMA_VERSION,
      generatedAt: nowIso,
      business,
      counts,
      photoObjects: sources.photos.length,
      files: files.map((f) => ({name: f.name, bytes: byteLength(f.text)})),
    },
  };
}

function byteLength(s) {
  return Buffer.byteLength(String(s == null ? "" : s), "utf8");
}

/**
 * The README is not filler. It is the part of the export a human reads first,
 * and it is where the promise is restated at the one moment it is being kept —
 * which is also the moment a tenant is most likely to be leaving.
 *
 * Say it plainly, and do not editorialise about why they are going.
 */
function exportReadme(business, nowIso, counts, photoCount) {
  const L = [];
  L.push(`${business} — complete data export`);
  L.push(`Generated ${nowIso}`);
  L.push("");
  L.push("WHAT IS IN HERE");
  L.push("  clients.csv          " + (counts.clients || 0) + " clients");
  L.push("  jobs.csv             " + (counts.jobs || 0) + " jobs");
  L.push("  invoices.csv         " + (counts.invoices || 0) + " invoices, one row per line item");
  L.push("  quotes.csv           " + (counts.quotes || 0) + " quotes");
  L.push("  leads.csv            " + (counts.leads || 0) + " leads");
  L.push("  payments.csv         " + (counts.payments || 0) + " payments");
  L.push("  messages.csv         " + (counts.messages || 0) + " messages — your consent evidence, keep it");
  L.push("  photos-manifest.csv  " + photoCount + " photos, listed with their storage paths");
  L.push("  book.json            everything, in full fidelity");
  L.push("");
  L.push("HOW TO OPEN IT");
  L.push("  The CSV files open in Excel, Numbers, Google Sheets or any");
  L.push("  accounting package. book.json is for a developer or another system");
  L.push("  — if a column looks blank in a CSV, the value is in there.");
  L.push("");
  L.push("YOUR DATA IS YOURS");
  L.push("  This export works whether your account is active, suspended,");
  L.push("  past due or cancelled. It does not ask us for permission and it");
  L.push("  never will. If you are leaving: this is everything, there is");
  L.push("  no retention fee, and nobody has to be called.");
  L.push("");
  L.push("WHAT IS NOT IN HERE");
  L.push("  The photo FILES themselves, if you took this from inside the app in");
  L.push("  your browser — those are large, and the manifest lists every one so");
  L.push("  the full archive can be matched against it. Ask for the full");
  L.push("  archive and the download link is emailed to the owner's address on");
  L.push("  file. It is never sent to us.");
  return L.join("\n") + "\n";
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 6 — THE DESK. The only part that touches Firestore.
// ═══════════════════════════════════════════════════════════════════════════
//
// Everything above is a total function. Everything below is a thin
// transactional shell over it, in the shape `functions/auth.js` already uses
// (makeProvisioner) so there is one factory idiom in this codebase and not two.
//
// TRANSACTION DISCIPLINE, stated once: every method that changes state writes
// its history line in the SAME transaction as the change. Not after. The
// alternative produces exactly one artefact over a long enough run — a state
// change with no line, found later, unexplainable — and once you have seen one
// of those you cannot trust the rest of the log.

const C = Object.freeze({
  requests: "supportRequests",
  grants: "supportGrants",
  history: "supportHistory",
  notices: "supportNotices",
});

/**
 * @param {object} deps
 *   db        Firestore (Admin SDK shape: .collection().doc(), .runTransaction)
 *   auth      admin.auth() — only createCustomToken is used
 *   logger    { info, warn, error }
 *   now       () => ms, injectable so the clock is testable
 *   platformServiceAccount  the ONE service-account email allowed to broker.
 *             Compiled in at deploy. Not a list, not a pattern, not a claim.
 *   breakGlassSecret        the second key. Absent ⇒ break-glass is absent.
 */
function makeSupportDesk({db, auth, logger, now, platformServiceAccount, breakGlassSecret}) {
  const clock = typeof now === "function" ? now : () => Date.now();
  const log = logger || {info() {}, warn() {}, error() {}};
  const PLATFORM_SA = String(platformServiceAccount || "").trim().toLowerCase();

  const col = (name) => db.collection(name);
  const iso = (ms) => new Date(ms).toISOString();
  const newId = (prefix) => prefix + "_" + crypto.randomBytes(9).toString("base64url");

  function fail(status, message, promise) {
    const e = new Error(message);
    e.status = status;
    if (promise) e.promise = promise;
    return e;
  }

  /** Append a history line. Never called outside a transaction. */
  function appendHistory(tx, entry) {
    const ref = col(C.history).doc(newId("h"));
    tx.set(ref, entry);
    return ref.id;
  }

  /**
   * Enqueue the tenant-facing notice, in the caller's transaction.
   *
   * The channel is deliberately not decided here (open question 2 in
   * `docs/control-plane.md` §9 — SMS, email or both, and on the PLATFORM's
   * Twilio account, never the tenant's, because a support notice billed to
   * the tenant's number and counted against their A2P throughput is the
   * platform borrowing a customer relationship it promised not to touch).
   * What is decided here is that the RECORD of the notice is atomic with the
   * thing it announces.
   */
  function enqueueNotice(tx, notice) {
    const ref = col(C.notices).doc(newId("n"));
    tx.set(ref, Object.assign({v: SUPPORT_SCHEMA_VERSION, createdAt: iso(clock()), delivered: false}, notice));
    return ref.id;
  }

  return {
    // ─── (a) THE REQUEST ─────────────────────────────────────────────────
    /**
     * Sam asks. Nothing opens. The owner is told, and then it is their move —
     * or their non-move, which is also an answer (see sweep()).
     */
    async requestAccess(body) {
      const t = clock();
      const parsed = parseAccessRequest(body, t);
      if (!parsed.ok) throw fail(parsed.status, parsed.error);

      const id = newId("req");
      const req = parsed.request;

      await db.runTransaction(async (tx) => {
        tx.set(col(C.requests).doc(id), req);
        appendHistory(tx, historyEntry({
          kind: "requested", at: req.requestedAt, actor: req.requestedBy,
          requestId: id, scopes: req.scopes,
          summary: `${req.requestedBy} asked for ${plainScopes(req.scopes)} for ` +
                   `${plainMinutes(req.minutes)}. Reason: "${req.reason}"`,
          detail: {expiresAt: req.expiresAt, ticket: req.ticket || null},
        }));
        enqueueNotice(tx, {
          kind: "support-request", requestId: id, urgency: "normal",
          headline: "CrewDocket support is asking to look at your workspace",
          body: `${req.requestedBy} asked for ${plainScopes(req.scopes)} for ` +
                `${plainMinutes(req.minutes)}.\n\nReason: "${req.reason}"\n\n` +
                "Nothing is open. Nothing opens unless you tap Grant. If you do " +
                "nothing, the request expires in 3 days and they have to ask again.",
        });
      });

      log.info("support: access requested", {requestId: id, scopes: req.scopes});
      return {ok: true, requestId: id, request: req};
    },

    /** Sam takes the ask back. Still a permanent line — see law 3. */
    async withdrawRequest({requestId, actor}) {
      const t = clock();
      await db.runTransaction(async (tx) => {
        const ref = col(C.requests).doc(String(requestId || ""));
        const snap = await tx.get(ref);
        if (!snap.exists) throw fail(404, "No such request.");
        const req = snap.data();
        if (requestState(req, t) !== "pending") throw fail(409, "That request is no longer pending.");
        tx.update(ref, {state: "withdrawn", withdrawnAt: iso(t), withdrawnBy: String(actor || "platform")});
        appendHistory(tx, historyEntry({
          kind: "withdrawn", at: iso(t), actor: String(actor || "platform"), requestId,
          scopes: req.scopes, summary: "The request was withdrawn before you answered it.",
        }));
      });
      return {ok: true};
    },

    // ─── (b) THE GRANT ───────────────────────────────────────────────────
    /**
     * The owner says yes. THIS DOCUMENT IS THE ONLY AUTHORITY IN THE SYSTEM.
     *
     * `grantedBy` must be the owner. Not a crew member with a spare phone, not
     * an admin the owner added last week for scheduling — `docs/control-plane.md`
     * §4.3 step 2 says OWNER, never crew, and the reason is that consenting to
     * disclose your customers' personal information is an act of the business,
     * not of a shift.
     */
    async grant({requestId, grantedBy, role, minutes, scopes}) {
      const t = clock();
      const r = String(role || "").toLowerCase();
      if (r !== "owner") {
        throw fail(403,
          "Only the business owner can grant support access. This is not a " +
          "permissions technicality — consenting to show a stranger your " +
          "customers' details is the owner's call.");
      }

      const id = newId("g");
      let created = null;

      await db.runTransaction(async (tx) => {
        const reqRef = col(C.requests).doc(String(requestId || ""));
        const snap = await tx.get(reqRef);
        if (!snap.exists) throw fail(404, "No such request.");
        const req = snap.data();
        const st = requestState(req, t);
        if (st !== "pending") {
          throw fail(409, st === "expired"
            ? "That request expired unanswered. Ask them to send a new one — " +
              "an old request never wakes up."
            : `That request is already ${st}.`);
        }

        // The grant may narrow what was asked for; it may never widen it.
        const asked = Array.isArray(req.scopes) ? req.scopes : [];
        const wanted = Array.isArray(scopes) && scopes.length ? scopes.map(normalizeScope) : asked;
        const granted = wanted.filter((s) => s && asked.includes(s));
        if (!granted.length) throw fail(400, "No overlap between what was asked for and what you granted.");

        const mins = Number(minutes) || Number(req.minutes);
        if (!GRANT_DURATIONS_MIN.includes(mins)) throw fail(400, "Pick one of the offered durations.");
        const cap = Math.min(...granted.map((s) => SCOPES[s].maxMinutes), Number(req.minutes));
        if (mins > cap) throw fail(400, `Capped at ${cap} minutes for ${plainScopes(granted)}.`);

        const readOnly = !granted.some((s) => SCOPES[s].kind === "write");
        created = {
          v: SUPPORT_SCHEMA_VERSION,
          requestId: String(requestId),
          scopes: granted,
          readOnly,
          reason: req.reason,
          grantedBy: String(grantedBy || "owner"),
          grantedAt: iso(t),
          expiresAt: iso(t + mins * 60000),
          minutes: mins,
          lastAccessAt: iso(t),
          revokedAt: null,
          // Written as an explicit null, not left absent. `sweep()` queries
          // `where("closedAt", "==", null)` and Firestore does NOT match
          // documents that are MISSING the field — an absent field would make
          // every grant invisible to the sweep, so sessions would never be
          // formally closed and the tenant's history would simply stop mid-
          // session with no closing line. Silent, and only discoverable by
          // noticing an absence.
          closedAt: null,
          breakGlass: false,
          // A support write that cannot stamp this id FAILS (§4.7). There is
          // no fallback path, because the fallback path stamps the tenant's
          // own owner as the author of a change they did not make.
          grantId: id,
        };

        tx.set(col(C.grants).doc(id), created);
        tx.update(reqRef, {state: "granted", grantedAt: iso(t), grantId: id});

        appendHistory(tx, historyEntry({
          kind: "granted", at: iso(t), actor: created.grantedBy, grantId: id, requestId,
          scopes: granted,
          summary: `You granted ${plainScopes(granted)} for ${plainMinutes(mins)}. ` +
                   `It ends at ${iso(t + mins * 60000)} or the moment you revoke it.`,
          detail: {readOnly, reason: req.reason},
        }));
        enqueueNotice(tx, {
          kind: "support-opened", grantId: id, urgency: "normal",
          headline: "Support access is open on your workspace",
          body: `${plainScopes(granted)}, ${plainMinutes(mins)}. You can revoke it ` +
                "at any time from Settings → Support access, and it stops on the " +
                "very next thing they try to load.",
        });
      });

      log.info("support: granted", {grantId: id, scopes: created && created.scopes});
      return {ok: true, grantId: id, grant: created};
    },

    /** The owner says no. Permanent line, and Sam is told. */
    async decline({requestId, declinedBy, note}) {
      const t = clock();
      await db.runTransaction(async (tx) => {
        const ref = col(C.requests).doc(String(requestId || ""));
        const snap = await tx.get(ref);
        if (!snap.exists) throw fail(404, "No such request.");
        const req = snap.data();
        if (requestState(req, t) !== "pending") throw fail(409, "That request is no longer pending.");
        tx.update(ref, {state: "declined", declinedAt: iso(t), declinedBy: String(declinedBy || "owner")});
        appendHistory(tx, historyEntry({
          kind: "declined", at: iso(t), actor: String(declinedBy || "owner"), requestId,
          scopes: req.scopes,
          summary: "You declined this request. Nothing was opened.",
          detail: note ? {note: String(note).slice(0, 300)} : null,
        }));
      });
      return {ok: true};
    },

    // ─── (c) THE SESSION ─────────────────────────────────────────────────
    /**
     * THE BROKER. The console presents the platform service account's
     * Google-signed OIDC identity; this mints a Firebase custom token for a
     * dedicated support principal in THIS project's auth pool.
     *
     * BOTH conditions, always:
     *   (a) the caller is the one compiled-in platform service account
     *   (b) a live grant carries the scope being asked for
     *
     * Either missing ⇒ no token. Note what is NOT here: no bypass for an
     * operator claim, no "platform admin" escape, no environment flag. The
     * caller identity is a necessary condition and never a sufficient one.
     *
     * The token is short (custom tokens cap at an hour, which is a feature)
     * and it carries the grantId so the rules can `get()` the grant on every
     * single request. Do not ever cache the grant's contents into the claims:
     * the moment you do, revocation degrades from "next request" to "token
     * expiry" and the guarantee this whole file exists for is gone.
     */
    async mintSessionToken({callerEmail, grantId, scopes}) {
      const t = clock();
      const caller = String(callerEmail || "").trim().toLowerCase();
      if (!PLATFORM_SA) {
        throw fail(503, "No platform identity is configured in this project, so " +
                        "no support token can be minted here at all.");
      }
      if (caller !== PLATFORM_SA) {
        log.warn("support: broker refused an unknown caller", {caller});
        throw fail(403, "Unknown caller.");
      }

      const snap = await col(C.grants).doc(String(grantId || "")).get();
      if (!snap || !snap.exists) throw fail(403, "No grant.");
      const g = snap.data();
      const state = grantState(g, t);
      if (state !== "live") {
        throw fail(403, `The grant is ${state}. ` + (state === "revoked"
          ? "The owner revoked it."
          : state === "idle"
            ? "It closed itself after 15 minutes with nothing happening."
            : "It ran out."));
      }
      const want = Array.isArray(scopes) && scopes.length ? scopes : grantScopes(g);
      if (!grantCovers(g, want, t)) throw fail(403, "That scope is not in this grant.");

      const uid = "support:" + String(grantId);
      const token = await auth.createCustomToken(uid, {
        support: true,
        grantId: String(grantId),
        scope: grantScopes(g).join(" "),
        readOnly: !!g.readOnly,
        breakGlass: !!g.breakGlass,
      });

      await db.runTransaction(async (tx) => {
        tx.update(col(C.grants).doc(String(grantId)), {lastAccessAt: iso(t), openedCount: (Number(g.openedCount) || 0) + 1});
        appendHistory(tx, historyEntry({
          kind: "opened", at: iso(t), actor: caller, grantId: String(grantId),
          requestId: g.requestId || null, scopes: grantScopes(g), breakGlass: !!g.breakGlass,
          summary: "A support session was opened under the access you granted.",
        }));
      });

      return {ok: true, token, expiresAt: g.expiresAt, scopes: grantScopes(g), readOnly: !!g.readOnly};
    },

    /**
     * Ask the policy, then record what was actually touched.
     *
     * Callers do not get to skip this and read directly: recording is not a
     * side effect of the read, it is the price of it. A read whose history
     * line cannot be written does not happen.
     */
    async authorize({grantId, resource, op, before, after, paths}) {
      const t = clock();
      const snap = await col(C.grants).doc(String(grantId || "")).get();
      const g = snap && snap.exists ? snap.data() : null;
      const verdict = pathPolicy(String(resource || ""), op === "write" ? "write" : "read", g, t);
      if (!verdict.allow) {
        log.warn("support: denied", {resource, op, promise: verdict.promise});
        // A REFUSED ATTEMPT IS ALSO THE TENANT'S BUSINESS. A history that
        // records only what succeeded cannot distinguish "they never tried to
        // read our messages" from "they tried and the rules stopped them",
        // and the second one is something a tenant is entitled to know and to
        // ask about. Recorded only when a grant exists — with no grant there
        // is no session to attach it to, and the no-session state is the
        // normal one rather than an event.
        if (g) {
          await db.runTransaction(async (tx) => {
            appendHistory(tx, historyEntry({
              kind: "denied", at: iso(t), actor: "CrewDocket support",
              grantId: String(grantId), scopes: grantScopes(g), breakGlass: !!g.breakGlass,
              summary: `CrewDocket support tried to ${op === "write" ? "change" : "read"} ` +
                       `${resource} and was refused.`,
              detail: {resource, op, promise: verdict.promise},
            }));
          });
        }
        throw fail(403, verdict.reason, verdict.promise);
      }

      await db.runTransaction(async (tx) => {
        tx.update(col(C.grants).doc(String(grantId)), {lastAccessAt: iso(t)});
        if (op === "write") {
          const changes = diffFields(before, after);
          appendHistory(tx, historyEntry({
            kind: "wrote", at: iso(t), actor: g.grantedBy ? "CrewDocket support" : "CrewDocket support",
            grantId: String(grantId), scopes: grantScopes(g), breakGlass: !!g.breakGlass,
            summary: `CrewDocket support changed ${changes.length} field` +
                     `${changes.length === 1 ? "" : "s"} on ${resource}.`,
            detail: {resource, changes},
          }));
        } else {
          appendHistory(tx, historyEntry({
            kind: "read", at: iso(t), actor: "CrewDocket support",
            grantId: String(grantId), scopes: grantScopes(g), breakGlass: !!g.breakGlass,
            summary: `CrewDocket support read ${resource}.`,
            detail: {resource, counts: summariseReads(paths)},
          }));
        }
      });
      return {ok: true};
    },

    // ─── (e) REVOCATION AND EXPIRY ───────────────────────────────────────
    /**
     * The tenant pulls the plug mid-session. This is the whole reason the
     * grant lives in Firestore and not in a token: the rules read this
     * document on every request, so "revoked" means "the next thing they click
     * fails", not "in up to 59 minutes".
     */
    async revoke({grantId, actor, via}) {
      const t = clock();
      await db.runTransaction(async (tx) => {
        const ref = col(C.grants).doc(String(grantId || ""));
        const snap = await tx.get(ref);
        if (!snap.exists) throw fail(404, "No such grant.");
        const g = snap.data();
        if (g.revokedAt) return; // idempotent — a panicked double-tap is fine
        tx.update(ref, {revokedAt: iso(t), revokedBy: String(actor || "owner"), revokedVia: String(via || "app")});
        appendHistory(tx, historyEntry({
          kind: "revoked", at: iso(t), actor: String(actor || "owner"),
          grantId: String(grantId), scopes: grantScopes(g), breakGlass: !!g.breakGlass,
          summary: "You revoked support access. It stopped immediately.",
          detail: {hadRemainingMs: remainingMs(g, t)},
        }));
        enqueueNotice(tx, {
          kind: "support-revoked", grantId: String(grantId), urgency: "normal",
          headline: "Support access revoked", body: "Access ended immediately.",
          toPlatform: true,
        });
      });
      return {ok: true};
    },

    /**
     * The sweep. Expires unanswered requests, closes finished and idle
     * sessions, and — the part that matters — WRITES A LINE FOR THE
     * NON-EVENTS.
     *
     * "We asked on Tuesday and you never answered, so it lapsed and nothing
     * opened" is a row a tenant is entitled to see. A history that records
     * only the times access happened is a history that quietly implies every
     * ask succeeded.
     */
    async sweep() {
      const t = clock();
      let expiredRequests = 0, closedGrants = 0;

      const reqs = await col(C.requests).where("state", "==", "pending").get();
      for (const d of docsOf(reqs)) {
        const req = d.data();
        if (requestState(req, t) !== "expired") continue;
        await db.runTransaction(async (tx) => {
          tx.update(col(C.requests).doc(d.id), {state: "expired", expiredAt: iso(t)});
          appendHistory(tx, historyEntry({
            kind: "expired", at: iso(t), actor: "system", requestId: d.id,
            scopes: req.scopes,
            summary: "A support request lapsed unanswered. Nothing was opened, " +
                     "and they have to ask again from the start.",
          }));
        });
        expiredRequests++;
      }

      const grants = await col(C.grants).where("closedAt", "==", null).get();
      for (const d of docsOf(grants)) {
        const g = d.data();
        const st = grantState(g, t);
        if (st === "live") continue;
        await db.runTransaction(async (tx) => {
          tx.update(col(C.grants).doc(d.id), {closedAt: iso(t), closedReason: st});
          appendHistory(tx, historyEntry({
            kind: "closed", at: iso(t), actor: "system", grantId: d.id,
            scopes: grantScopes(g), breakGlass: !!g.breakGlass,
            summary: st === "idle"
              ? "The support session closed itself after 15 minutes with nothing happening."
              : st === "revoked"
                ? "The session closed because you revoked it."
                : "The support session ran out and closed.",
          }));
        });
        closedGrants++;
      }
      return {ok: true, expiredRequests, closedGrants};
    },

    // ─── THE EMERGENCY PATH ──────────────────────────────────────────────
    /**
     * Break-glass. Read the essay above BREAK_GLASS_CLASSES before touching
     * this. The short version: it is louder, shorter and narrower than the
     * consented path, and it cannot be opened quietly because the notice is
     * written in the same transaction as the grant.
     */
    async breakGlass(body) {
      const t = clock();
      if (!breakGlassSecret) {
        throw fail(503,
          "No break-glass key is configured in this project, so this path does " +
          "not exist here. That is the correct default.");
      }
      if (!secretEquals(body && body.key, breakGlassSecret)) {
        log.warn("support: break-glass key rejected");
        throw fail(403, "Unauthorized.");
      }
      if (String((body && body.callerEmail) || "").trim().toLowerCase() !== PLATFORM_SA) {
        // TWO KEYS. The secret alone is not enough, deliberately: a leaked key
        // in a backup is not a breach of a tenant's book unless it is used
        // from the platform's own identity.
        log.warn("support: break-glass caller is not the platform identity");
        throw fail(403, "Unauthorized.");
      }
      const parsed = parseBreakGlass(body, t);
      if (!parsed.ok) throw fail(parsed.status, parsed.error);
      const bg = parsed.breakGlass;

      if (BREAK_GLASS_CLASSES[bg.class].needsShortCode) {
        const expect = String((body && body.expectedShortCode) || "").trim().toLowerCase();
        if (!expect || bg.shortCode.toLowerCase() !== expect) {
          throw fail(400,
            "The short code does not match this workspace. This check exists " +
            "because the worst outcome in this whole system is a correction " +
            "written into the wrong business's book.");
        }
      }

      // Pattern, not a gate. See the essay: an emergency is never refused for
      // being the third one.
      const since = iso(t - BREAK_GLASS_WINDOW_MS);
      // DEPLOY NOTE: equality on `kind` plus an inequality on `at` needs a
      // composite index (supportHistory: kind ASC, at ASC) in
      // `firestore.indexes.json`. Without it this query throws at runtime —
      // and it throws on the EMERGENCY path, which is the worst place to
      // discover a missing index. Whoever wires this module up owns adding it.
      const recent = await col(C.history).where("kind", "==", "breakglass").where("at", ">=", since).get();
      const priorCount = docsOf(recent).length;
      const patternFlag = priorCount + 1 >= BREAK_GLASS_PATTERN_AT;

      const id = newId("bg");
      const grant = {
        v: SUPPORT_SCHEMA_VERSION,
        requestId: null,
        scopes: bg.scopes.slice(),
        readOnly: !bg.scopes.some((s) => SCOPES[s].kind === "write"),
        reason: bg.justification,
        grantedBy: "break-glass",
        grantedAt: bg.openedAt,
        expiresAt: bg.expiresAt,
        minutes: bg.minutes,
        lastAccessAt: bg.openedAt,
        revokedAt: null,
        closedAt: null, // see the note on the consented path
        breakGlass: true,
        breakGlassClass: bg.class,
        patternFlag,
        // The tenant has to tick this. Until they do, their app carries a
        // banner they cannot dismiss. A break-glass they never noticed is a
        // backdoor with extra steps.
        acknowledgedAt: null,
        grantId: id,
      };

      await db.runTransaction(async (tx) => {
        tx.set(col(C.grants).doc(id), grant);
        appendHistory(tx, historyEntry({
          kind: "breakglass", at: bg.openedAt, actor: bg.actor, grantId: id,
          scopes: bg.scopes, breakGlass: true, patternFlag,
          summary: `EMERGENCY ACCESS was opened without asking you first: ` +
                   `${plainScopes(bg.scopes)} for ${plainMinutes(bg.minutes)}.`,
          // VERBATIM. Not summarised, not paraphrased. The tenant reads the
          // exact sentence that was written to justify going into their book.
          detail: {
            class: bg.class,
            classPlain: BREAK_GLASS_CLASSES[bg.class].plain,
            justification: bg.justification,
            priorInLast30Days: priorCount,
          },
        }));
        // PRECONDITION, NOT CONSEQUENCE. If this write fails the transaction
        // fails and no grant exists.
        enqueueNotice(tx, {
          kind: "break-glass", grantId: id, urgency: "immediate", sticky: true,
          headline: "CrewDocket support opened emergency access to your workspace",
          body: `${bg.actor} opened ${plainScopes(bg.scopes)} for ${plainMinutes(bg.minutes)} ` +
                "WITHOUT waiting for your permission.\n\n" +
                `Their stated reason, word for word: "${bg.justification}"\n\n` +
                "You can revoke it right now, and everything they touch is in " +
                "Settings → Support access. This notice stays on your screen " +
                "until you acknowledge it." +
                (patternFlag ? "\n\nThis is not the first time recently. That is worth asking about." : ""),
        });
      });

      log.warn("support: BREAK-GLASS opened", {grantId: id, class: bg.class, patternFlag});
      return {ok: true, grantId: id, grant, patternFlag};
    },

    /** The tenant ticks the box. Only they can. */
    async acknowledgeBreakGlass({grantId, actor, role}) {
      const t = clock();
      if (String(role || "").toLowerCase() !== "owner") {
        throw fail(403, "Only the owner acknowledges an emergency access notice.");
      }
      await db.runTransaction(async (tx) => {
        const ref = col(C.grants).doc(String(grantId || ""));
        const snap = await tx.get(ref);
        if (!snap.exists) throw fail(404, "No such grant.");
        tx.update(ref, {acknowledgedAt: iso(t), acknowledgedBy: String(actor || "owner")});
        appendHistory(tx, historyEntry({
          kind: "acknowledged", at: iso(t), actor: String(actor || "owner"), grantId: String(grantId),
          breakGlass: true,
          summary: "You acknowledged the emergency access notice. The record stays here permanently.",
        }));
      });
      return {ok: true};
    },

    // ─── THE EXPORT TRIGGER ──────────────────────────────────────────────
    /**
     * Kick off the full archive. Authenticates on MEMBERSHIP ALONE.
     *
     * The signed URL goes to the owner's address on file. It is not returned
     * from this call, it is not written where the console can read it, and it
     * is not put in the history line. §5.4.
     */
    async requestExport({membership, deliverTo}) {
      const t = clock();
      const authz = exportAuthorization(membership);
      if (!authz.ok) throw fail(authz.status, authz.error);

      const id = newId("x");
      await db.runTransaction(async (tx) => {
        tx.set(col("exportJobs").doc(id), {
          v: SUPPORT_SCHEMA_VERSION,
          requestedBy: authz.uid,
          requestedAt: iso(t),
          state: "queued",
          // Not a free-form address. The owner's address on file, resolved by
          // the job, so that a compromised console cannot redirect an archive
          // of every customer this business has to somewhere else.
          deliverTo: deliverTo === "owner-on-file" ? "owner-on-file" : "owner-on-file",
        });
        appendHistory(tx, historyEntry({
          kind: "exported", at: iso(t), actor: authz.uid,
          summary: "You started a full export of your book. The download link goes " +
                   "to the owner's address on file — never to CrewDocket.",
        }));
      });
      return {ok: true, jobId: id};
    },
  };
}

/** Firestore snapshot → array, tolerant of both the Admin shape and a fake. */
function docsOf(snap) {
  if (!snap) return [];
  if (Array.isArray(snap.docs)) return snap.docs;
  if (Array.isArray(snap)) return snap;
  return [];
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 7 — PLAIN WORDS
// ═══════════════════════════════════════════════════════════════════════════
//
// These render into a notification an owner reads on a phone, on a ladder, at
// 7am. `read:records` is not a sentence. "your client, job and invoice records"
// is. The client module carries the same strings and the suite compares them,
// so the words in the consent screen and the words in the SMS are one thing.

const SCOPE_PLAIN = Object.freeze({
  "read:diagnostics": "your settings and counts (no customer details)",
  "read:records": "your client, job, invoice and quote records",
  "read:comms": "your message history with your customers",
  "write:records": "permission to correct your records",
});

function plainScopes(scopes) {
  const list = (Array.isArray(scopes) ? scopes : []).map((s) => SCOPE_PLAIN[s] || s);
  if (!list.length) return "nothing";
  if (list.length === 1) return list[0];
  return list.slice(0, -1).join(", ") + " and " + list[list.length - 1];
}

function plainMinutes(min) {
  const m = Number(min) || 0;
  if (m < 60) return `${m} minutes`;
  const h = m / 60;
  return h === 1 ? "1 hour" : `${Number.isInteger(h) ? h : h.toFixed(1)} hours`;
}

module.exports = {
  // vocabulary (mirrored in v2/src/lib/supportAccess.svelte.js — kept honest
  // by v2/scripts/support.test.mjs)
  SUPPORT_SCHEMA_VERSION,
  SCOPES,
  SCOPE_NAMES,
  SCOPE_PLAIN,
  GRANT_DURATIONS_MIN,
  REQUEST_TTL_MS,
  IDLE_CLOSE_MS,
  REASON_MIN,
  REASON_MAX,
  BREAK_GLASS_CLASSES,
  BREAK_GLASS_MIN_JUSTIFICATION,
  BREAK_GLASS_WINDOW_MS,
  BREAK_GLASS_PATTERN_AT,
  RESOURCES,
  PROMISES,
  HISTORY_KINDS,
  EXPORT_TABLES,
  COLLECTIONS: C,

  // pure
  normalizeScope,
  isValidScope,
  grantScopes,
  pathPolicy,
  requestState,
  grantState,
  grantIsLive,
  grantCovers,
  remainingMs,
  parseAccessRequest,
  parseBreakGlass,
  secretEquals,
  historyEntry,
  summariseReads,
  diffFields,
  exportAuthorization,
  buildExportBundle,
  tableCsv,
  plainScopes,
  plainMinutes,

  // the shell
  makeSupportDesk,
};
