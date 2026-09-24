/**
 * functions/tenant.js — WHO THIS DEPLOYMENT IS, on the server.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS FILE EXISTS
 * ═══════════════════════════════════════════════════════════════════════════
 * `v2/src/lib/business.js` is the client's identity resolver and it is a LEAF
 * of the browser bundle — it imports `format.js`, it is fed by the Svelte
 * store, and it cannot be reached from a Cloud Function. So every string on
 * the server that names the operator was compiled in as a literal:
 *
 *   • the Stripe payment-link DESCRIPTOR — this prints on the customer's BANK
 *     STATEMENT and on the Stripe receipt (index.js stripeCreatePaymentLink);
 *   • the Stripe post-payment CONFIRMATION message the customer reads on
 *     Stripe's own page after paying;
 *   • the same two again on the quote-DEPOSIT path (index.js quoteAccept);
 *   • the refusal copy on the public quote-accept page, which tells a
 *     customer whose name and phone number to call;
 *   • the AI assistant's system prompt, which named the owner, the crew AND
 *     THEIR COMMISSION PERCENTAGES, and asserted a province's tax rate.
 *
 * Under a second operator every one of those is wrong in a way the operator
 * cannot see and the customer can. A bank statement naming a company the
 * cardholder has never heard of is a chargeback trigger, not a cosmetic bug.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE THREE LAWS OF THIS MODULE
 * ═══════════════════════════════════════════════════════════════════════════
 * 1. IT NEVER THROWS. Every consumer is a live money path or a provider
 *    webhook. A 500 on a webhook makes Twilio/Stripe/Formspree RETRY, and a
 *    retry into a non-idempotent write is a duplicate row. `tenantProfile()`
 *    catches everything and resolves; the only thing a failure can do is
 *    return today's compiled literal.
 * 2. IT FAILS OPEN TO THE CURRENT LITERAL. `LEGACY_PROFILE` below is Sam's
 *    REAL identity, byte-for-byte what shipped before this file existed.
 *    Nothing in this wave blanks it — a neutral placeholder here would put a
 *    wrong payment address on a live customer invoice. It is replaced by
 *    what the operator has written into `settings.business.*`, per field,
 *    and by nothing else.
 * 3. ONE READER, NOT TWO. The Stripe descriptors and the AI prompt resolve
 *    through this same function. Two readers drift; the drift shows up on a
 *    customer document months later.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHERE THE VALUES COME FROM
 * ═══════════════════════════════════════════════════════════════════════════
 * The same place the client reads them: the `settings` map on `cwc/data`.
 *   settings.business.{name,legalName,ownerName,ownerFirstName,phone,
 *                      phoneE164,email,region,taxLabel}
 *   settings.tax.hstRate
 *   settings.pay.defaultCleanerPct
 *   settings.pay.cleanerPct.{personKey}
 *   settings.pay.salesPct.{personKey}.{online|direct}
 * Sparse by design, exactly like the client: a key exists only where the
 * owner deliberately set one, and anything missing OR malformed falls through
 * to the compiled value. A corrupt settings value can never do worse than
 * leave the server on today's behaviour.
 *
 * COST. This reads the whole `cwc/data` document, because the Admin SDK has
 * no field projection on a document get and a projection query on a map field
 * is not reliably served from the index. That is the same read `ai-tools.js`
 * and `stripeWebhook` already do. It is cached at module scope for
 * PROFILE_TTL_MS, so a warm instance pays it at most once every five minutes;
 * a settings edit therefore reaches a descriptor within five minutes, which
 * is the deliberate trade.
 */

const admin = require("firebase-admin");

// ═══════════════════════════════════════════════════════════════════════════
// PART 1 — THE ORIGIN ALLOWLIST
// ═══════════════════════════════════════════════════════════════════════════
//
// THE FAILURE MODE THIS FIXES IS SILENT IN THE FIELD. `twilioSend` and
// `stripeCreatePaymentLink` each set a bare literal
// `Access-Control-Allow-Origin: https://cwc-pro-app.web.app`. Served from any
// other host, the browser discards a perfectly good 200 response; the cleaner
// sees "send failed" and texts again by hand, while Cloud Logging shows a
// clean success and nobody can find the bug. `ACCEPT_ORIGINS` (quoteAccept)
// and `ai.js`'s list were two more copies of the same set, drifting apart.
//
// CORS IS A COURTESY FENCE, NOT THE SECURITY BOUNDARY. curl ignores it
// entirely. Every endpoint behind these headers still requires either a
// verified Firebase ID token with an admin/owner role, a shared secret, a
// provider signature, or an unguessable 60-bit share token. Adding a host the
// operator owns to this list grants a browser page on that host the right to
// READ a response it was already authorised to request — it grants no new
// authority.
//
// ENV OVERRIDE. Set `APP_ORIGINS` (comma-separated) in the functions runtime
// to REPLACE this list wholesale — that is what a second tenant's project
// does, so their functions do not answer to CWC's host. Unset (every
// deployment that exists today) → exactly the list below.

/** Compiled default allowlist. The union of the three lists that existed
 *  before this file, PLUS the CrewDocket hosts, so the app keeps working
 *  through a rename/cutover instead of failing silently the moment the first
 *  browser loads it from the new origin. Inert until something is actually
 *  served from those hosts. */
const DEFAULT_APP_ORIGINS = Object.freeze([
  // The live CWC app — FIRST, because it is the fallback echo value.
  "https://cwc-pro-app.web.app",
  "https://cwc-pro-app.firebaseapp.com",
  // CrewDocket. Carried now so the cutover is a DNS change, not a deploy.
  "https://app.crewdocket.com",
  "https://crewdocket.web.app",
  "https://crewdocket.firebaseapp.com",
  // Local development. Vite dev (5173) and Vite preview (4173).
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
]);

/** Cheap structural check. An entry that is not a bare scheme://host[:port]
 *  is dropped rather than trusted — a stray path, a wildcard, or a trailing
 *  slash in an env var must never widen the fence. */
function isOriginShaped(s) {
  return /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i.test(s);
}

let _originsCache = null;

/** The active allowlist, as a Set. Computed once per instance. */
function originSet() {
  if (_originsCache) return _originsCache;
  let list = DEFAULT_APP_ORIGINS;
  try {
    const env = String(process.env.APP_ORIGINS || "").trim();
    if (env) {
      const parsed = env.split(",")
        .map((s) => s.trim().replace(/\/+$/, ""))
        .filter((s) => s && isOriginShaped(s));
      // A set env var that parses to nothing is a typo, not an intent to lock
      // everyone out. Keep the compiled list and say so loudly.
      if (parsed.length) list = parsed;
      else console.warn("[tenant] APP_ORIGINS was set but no entry parsed as an origin — using compiled defaults");
    }
  } catch (e) { /* fail open to the compiled list */ }
  _originsCache = new Set(list);
  return _originsCache;
}

/** The origin echoed when the caller's Origin is absent or unrecognised.
 *  Preserves the pre-existing behaviour of the two endpoints that used to set
 *  this literal unconditionally. */
function primaryOrigin() {
  const first = originSet().values().next();
  return first.done ? DEFAULT_APP_ORIGINS[0] : first.value;
}

/** @param {string} origin @returns {boolean} */
function isAllowedOrigin(origin) {
  return !!origin && originSet().has(String(origin).replace(/\/+$/, ""));
}

/**
 * The value for `Access-Control-Allow-Origin` at a call site that has ALWAYS
 * set the header (twilioSend, stripeCreatePaymentLink, quoteAccept).
 *
 * Known origin → echo it. Unknown or absent → the primary origin, which is
 * byte-identical to what those three endpoints emitted before. An attacker's
 * page at evil.com receives `https://cwc-pro-app.web.app` and the browser
 * blocks the read, exactly as it did yesterday.
 */
function corsOriginOrDefault(origin) {
  return isAllowedOrigin(origin) ? String(origin) : primaryOrigin();
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 2 — THE TENANT PROFILE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * SAM'S REAL IDENTITY. Every value here is the literal that was compiled into
 * `functions/index.js` / `functions/ai.js` before this module existed, and
 * mirrors `BUSINESS_DEFAULTS` in `v2/src/lib/business.js`. If one of these
 * ever disagrees with `business.js`, `business.js` is the source of truth and
 * this is stale.
 *
 * DO NOT BLANK THESE. See law 2 at the top of the file.
 */
const LEGACY_PROFILE = Object.freeze({
  /** Trading name. The ONLY name a homeowner ever reads. */
  businessName: "Collingwood Window Cleaning",
  legalName: "Collingwood Window Cleaning Inc.",
  /** Wordmark. Short enough to sit inside a sentence — "Most CWC services…". */
  shortName: "CWC",
  ownerName: "Sam Cullen",
  /** How he signs a text, and how the accept page refers to him. */
  ownerFirstName: "Sam",
  /** Display form — the one printed in customer-facing copy. */
  phoneDisplay: "(647) 561-9500",
  phoneE164: "+16475619500",
  /** Business inbox. Also the "never ingest our own mail" filter. */
  email: "collingwoodwindows@gmail.com",
  region: "Ontario",
  taxLabel: "HST",
  taxRate: 0.13,
  defaultCrewPct: 0.30,
  /** No settings path writes this today — it is the convention the AI prompt
   *  has always stated. Named here so a tenant has one place to change it. */
  defaultDepositPct: 0.15,
  /** Crew commission, as a fraction of job total. Key order is deliberate:
   *  it reproduces the order the AI prompt has listed them in since it
   *  shipped. `ian: 0` is not a placeholder — Ian sells, he does not clean,
   *  and the zero is what keeps him off the cleaner list. */
  crewPct: Object.freeze({
    duk: 0.30, kevin: 0.30, chris: 0.30, shiro: 0.25, sam: 0.35, ian: 0,
  }),
  /** Sales commission by person and channel. */
  salesPct: Object.freeze({ ian: Object.freeze({ online: 0.30, direct: 0.40 }) }),
});

/** THE PRODUCT, not the operator. Never tenant-adjustable, never shown to an
 *  operator's customer. Mirrors PRODUCT.name in v2/src/lib/business.js. */
const PRODUCT_NAME = "CWC Pro";

// ───────────────────────────────────────────────────────────────────────────
// WHOSE DEPLOYMENT IS THIS — the server twin of business.js's isHouseBuild()
//
// ─── THE HOLE THIS CLOSES ──────────────────────────────────────────────────
// `profileFromSettings` decided "is this still CWC?" by comparing the stored
// business name to the compiled one. That is right for a workspace somebody
// has filled in and WRONG for the only case that matters at provisioning
// time: a brand-new tenant project whose `cwc/data` document does not exist
// yet, or exists with `settings: {}`. There, the name comparison says "still
// CWC", and the very first Stripe payment link that project mints prints
//
//     Invoice #1001 — Collingwood Window Cleaning
//
// on a stranger's customer's BANK STATEMENT, and the accept page hands that
// customer Sam's mobile number. `v2/src/lib/business.js` already refuses this
// on the client (`isHouseBuild()`, CUSTOMER_FACING_KEYS); the server had no
// equivalent, so the two halves of one identity disagreed.
//
// ─── WHY THE PROJECT ID, AND NOT THE SETTINGS ──────────────────────────────
// Same argument business.js makes and for the same reason: a settings-derived
// detector flips to "not the house" the day Sam edits his own phone number,
// and every field he never set would blank on his live invoices. The project
// is decided at DEPLOY time and no runtime edit can move it.
//
// ─── UNKNOWN MEANS HOUSE, DELIBERATELY ─────────────────────────────────────
// Cloud Functions always sets one of these variables, so "unknown" only
// happens in a plain-node harness (`functions/tenant.test.cjs` requires this
// file directly). Answering "not the house" there would blank Sam's identity
// in the one place that pins it byte-for-byte, which is the opposite of what
// this gate is for. It mirrors business.js exactly: with no reader installed,
// `FB_CONFIG.projectId` takes its compiled fallback, which IS the house.
// A REAL tenant deployment is never unknown, and it also carries the belt-
// and-braces `settings.tenant.id` marker below.
// ───────────────────────────────────────────────────────────────────────────

/** The Firebase project Collingwood Window Cleaning runs on. Mirrors
 *  `HOUSE_PROJECT_ID` in v2/src/lib/business.js — same string, same meaning. */
const HOUSE_PROJECT_ID = "cwc-pro-34d0f";

/** The registry id reserved for CWC itself. CWC is tenant zero, not tenant
 *  #1: it has a health history and an audit trail like any other tenant, and
 *  `v2/scripts/provision-tenant.mjs` refuses to mint a new id for it. Shaped
 *  to `TENANT_ID_RE` (`t_` + 10 chars from the no-i/l/o/u alphabet) so nothing
 *  downstream has to special-case it. */
const LEGACY_TENANT_ID = "t_cwc0000000";

/** Twin of `TENANT_ID_RE` in functions/controlPlane.js and
 *  v2/src/lib/tenantRegistry.svelte.js. Duplicated because this module is
 *  required by every live money path and must stay dependency-free; the
 *  provisioning script's `--stage=selfcheck` asserts all three agree. */
const TENANT_ID_RE = /^t_[0-9abcdefghjkmnpqrstvwxyz]{10}$/;

/** The deployed project id, or "" when it cannot be determined. Never throws. */
function resolveProjectId() {
  try {
    const direct = String(process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "").trim();
    if (direct) return direct;
    const raw = process.env.FIREBASE_CONFIG;
    if (raw) {
      const cfg = JSON.parse(String(raw));
      if (cfg && cfg.projectId) return String(cfg.projectId).trim();
    }
  } catch (e) { /* an unparseable env is "unknown", not a crash */ }
  return "";
}

/** True when this deployment is the house's own install — see the block above. */
function isHouseProject() {
  const id = resolveProjectId();
  return !id || id === HOUSE_PROJECT_ID;
}

/**
 * The `settings.tenant.id` marker, or "".
 *
 * `v2/scripts/provision-tenant.mjs` writes this as the FIRST field of a new
 * workspace, before the identity, before the price book, before anything. It
 * exists so that a tenant whose functions deployment is misconfigured — wrong
 * project id in the runtime env, a copied `.env`, a hand-run emulator — still
 * cannot inherit Sam's identity: the marker is in their own data, it travels
 * with a restore, and it outranks the project-id guess.
 */
function tenantMarker(settings) {
  const s = plainObject(settings);
  const t = s ? plainObject(s.tenant) : null;
  const id = t ? coerceText(t.id, 24) : null;
  return id && TENANT_ID_RE.test(id) ? id : "";
}

const PROFILE_TTL_MS = 5 * 60 * 1000;
let _profile = null;   // last successfully resolved profile
let _profileAt = 0;
let _inflight = null;  // de-dupes concurrent reads on one instance

// ── Coercion. Same contract as v2/src/lib/business.js: missing, wrong type or
// malformed → null, and the caller substitutes the compiled default. Nothing
// here can throw on any input. ─────────────────────────────────────────────

function coerceText(v, max = 200) {
  if (v == null || typeof v === "object" || typeof v === "boolean") return null;
  const s = String(v).trim();
  if (!s || s.length > max) return null;
  return s;
}

function coerceRate(v, min = 0, max = 1) {
  const n = typeof v === "number" ? v : (typeof v === "string" ? Number(v) : NaN);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function coercePhoneE164(v) {
  if (v == null || typeof v === "object") return null;
  let s = String(v).trim().replace(/[\s()\-.]/g, "");
  if (!s) return null;
  if (s.startsWith("00")) s = "+" + s.slice(2);
  if (/^\d{10}$/.test(s)) s = "+1" + s;
  else if (/^1\d{10}$/.test(s)) s = "+" + s;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

function plainObject(v) {
  return (v && typeof v === "object" && !Array.isArray(v)) ? v : null;
}

/**
 * Merge a `{key: rate}` override map over a compiled one.
 *
 * THE LEGACY GATE. When the deployment is still CWC — i.e. nothing has
 * overridden the operator name — the compiled roster applies and overrides
 * are laid on top, which is exactly today's behaviour plus any rate the owner
 * has since typed into Settings. When the operator name HAS been changed,
 * this is somebody else's company and CWC's crew must not appear at all: the
 * compiled roster is dropped and only what that operator configured is used.
 * That is the whole point of item 7 — the current code would otherwise
 * disclose one company's pay structure to another company's staff.
 */
function mergeRates(compiled, override, useCompiled) {
  const out = {};
  if (useCompiled) for (const k of Object.keys(compiled)) out[k] = compiled[k];
  const ov = plainObject(override);
  if (ov) {
    for (const k of Object.keys(ov)) {
      const r = coerceRate(ov[k]);
      if (r != null) out[k] = r;
    }
  }
  return out;
}

function mergeSalesRates(compiled, override, useCompiled) {
  const out = {};
  if (useCompiled) {
    for (const k of Object.keys(compiled)) out[k] = { ...compiled[k] };
  }
  const ov = plainObject(override);
  if (ov) {
    for (const person of Object.keys(ov)) {
      const channels = plainObject(ov[person]);
      if (!channels) continue;
      const row = { ...(out[person] || {}) };
      for (const ch of Object.keys(channels)) {
        const r = coerceRate(channels[ch]);
        if (r != null) row[ch] = r;
      }
      if (Object.keys(row).length) out[person] = row;
    }
  }
  return out;
}

/**
 * Build a profile from a raw `settings` map. Pure, total, cannot throw.
 *
 * @param {*} settings the `settings` map off the workspace document
 * @param {{house?: boolean}} [opts] test seam. Omitted — every real caller —
 *   the house question is answered by `isHouseProject()` and by the tenant
 *   marker in the settings themselves.
 */
function profileFromSettings(settings, opts) {
  const s = plainObject(settings) || {};
  const biz = plainObject(s.business) || {};
  const tax = plainObject(s.tax) || {};
  const pay = plainObject(s.pay) || {};

  // ── THE LEGACY GATE, in three parts, ANDed ──────────────────────────────
  // 1. the deployment is the house's project (or unknown — see the block by
  //    HOUSE_PROJECT_ID);
  // 2. the workspace carries no tenant marker, or carries CWC's own;
  // 3. the operator name is untouched.
  // Any ONE of them being false means this is somebody else's company, and
  // CWC's compiled identity — the e-transfer inbox, the crew roster, the
  // commission percentages — must not appear anywhere in the answer.
  //
  // Part 3 alone was the whole test before this wave, and it fails open on a
  // workspace that has not been filled in yet. Part 1 catches that. Part 2
  // catches part 1 being deployed wrong. Nothing here changes CWC: on
  // cwc-pro-34d0f with no marker and no override, all three are true.
  const house = (opts && typeof opts.house === "boolean") ? opts.house : isHouseProject();
  const marker = tenantMarker(s);
  const setName = coerceText(biz.name, 120);
  const isLegacy = house &&
    (!marker || marker === LEGACY_TENANT_ID) &&
    (!setName || setName === LEGACY_PROFILE.businessName);

  // THE ONE LINE THIS WHOLE GATE EXISTS FOR. An unnamed workspace on somebody
  // else's project resolves to "" — an EMPTY STATE that `bizSuffix()` drops
  // and `contactSentence()` degrades around — and never to CWC's trading name.
  // Blank on a bank statement is an embarrassment the operator can fix in
  // Settings; the wrong company on a bank statement is a chargeback.
  const name = setName || (isLegacy ? LEGACY_PROFILE.businessName : "");

  return Object.freeze({
    businessName: name,
    legalName: coerceText(biz.legalName, 160) ||
      (isLegacy ? LEGACY_PROFILE.legalName : name),
    // No shortName set → the full trading name reads correctly everywhere the
    // wordmark would have, just longer. Never a hole.
    shortName: coerceText(biz.shortName, 60) ||
      (isLegacy ? LEGACY_PROFILE.shortName : name),
    ownerName: coerceText(biz.ownerName, 120) ||
      (isLegacy ? LEGACY_PROFILE.ownerName : ""),
    ownerFirstName: coerceText(biz.ownerFirstName, 60) ||
      (isLegacy ? LEGACY_PROFILE.ownerFirstName : ""),
    phoneDisplay: coerceText(biz.phone, 40) ||
      (isLegacy ? LEGACY_PROFILE.phoneDisplay : ""),
    phoneE164: coercePhoneE164(biz.phoneE164) ||
      (isLegacy ? LEGACY_PROFILE.phoneE164 : ""),
    email: coerceText(biz.email, 200) ||
      (isLegacy ? LEGACY_PROFILE.email : ""),
    region: coerceText(biz.region, 80) ||
      (isLegacy ? LEGACY_PROFILE.region : ""),
    taxLabel: coerceText(biz.taxLabel, 40) || LEGACY_PROFILE.taxLabel,
    taxRate: coerceRate(tax.hstRate, 0, 0.5) ?? LEGACY_PROFILE.taxRate,
    defaultCrewPct: coerceRate(pay.defaultCleanerPct) ?? LEGACY_PROFILE.defaultCrewPct,
    defaultDepositPct: coerceRate(pay.defaultDepositPct) ?? LEGACY_PROFILE.defaultDepositPct,
    crewPct: Object.freeze(mergeRates(LEGACY_PROFILE.crewPct, pay.cleanerPct, isLegacy)),
    salesPct: Object.freeze(mergeSalesRates(LEGACY_PROFILE.salesPct, pay.salesPct, isLegacy)),
    productName: PRODUCT_NAME,
    /** True while this deployment is still Collingwood Window Cleaning.
     *  Consumers use it to decide whether a compiled CWC convention may be
     *  stated as fact. */
    isLegacyTenant: isLegacy,
    /**
     * WHICH TENANT THIS DEPLOYMENT IS, as an id rather than as a name.
     *
     * `tenantMarker()` above already computed it for the legacy gate; it was
     * being thrown away. It is surfaced here because `functions/metering.js`
     * writes its counters to `usage/{tenantId}/days/{day}` and had no way to
     * learn the id without a second settings read on the hottest path in the
     * product. Never a project id — `docs/control-plane.md` §2.1 rule 1 —
     * and never a business name, which changes.
     *
     * "" only when the workspace carries no marker AND this is not the
     * house's project: an id we do not know is an empty string, never a
     * guess, because a guessed tenant id bills one business for another's
     * traffic.
     */
    tenantId: marker || (isLegacy ? LEGACY_TENANT_ID : ""),
    /** False when the read failed and the compiled fallback is in use. */
    resolved: true,
  });
}

/** The compiled fallback expressed as a profile. Used before the first
 *  successful read and after any failure. */
const FALLBACK_PROFILE = Object.freeze({
  ...profileFromSettings(null),
  resolved: false,
});

/**
 * The profile WITHOUT touching Firestore.
 *
 * For call sites that run before the request has earned a read — the rate
 * limiter in `quoteAccept` deliberately answers the cheapest refusals before
 * any Firestore read, and that ordering is a defence against a scripted spray
 * burning reads and function minutes for free. Returns the cached profile on
 * a warm instance and the compiled fallback on a cold one.
 */
function tenantProfileSync() {
  return _profile || FALLBACK_PROFILE;
}

/**
 * The profile, reading `cwc/data.settings` at most once per PROFILE_TTL_MS
 * per instance. NEVER REJECTS — see law 1.
 *
 * @returns {Promise<object>} a frozen profile; `.resolved` is false when the
 *   read failed and today's compiled literals are in use.
 */
async function tenantProfile() {
  const now = Date.now();
  if (_profile && (now - _profileAt) < PROFILE_TTL_MS) return _profile;
  if (_inflight) return _inflight;

  _inflight = (async () => {
    try {
      const snap = await admin.firestore().collection("cwc").doc("data").get();
      const data = snap.exists ? (snap.data() || {}) : {};
      const next = profileFromSettings(data.settings);
      _profile = next;
      _profileAt = Date.now();
      return next;
    } catch (e) {
      // FAIL OPEN. A settings read that fails must never take down a payment
      // link, a quote acceptance, or a webhook. Keep serving whatever we last
      // resolved; if we never resolved anything, serve today's literals.
      console.warn("[tenant] settings read failed — using last known profile", e && e.message);
      // Do NOT advance _profileAt: retry on the next call rather than caching
      // a failure for five minutes.
      return _profile || FALLBACK_PROFILE;
    } finally {
      _inflight = null;
    }
  })();

  return _inflight;
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 3 — OPERATOR-DERIVED CUSTOMER COPY
// ═══════════════════════════════════════════════════════════════════════════
// Strings a CUSTOMER reads that name the operator. They live here rather than
// at their call sites for the same reason the profile does: one definition,
// one fallback rule, and a pure function a test can pin byte-for-byte.

/**
 * The suffix on a Stripe payment-link description (the STATEMENT DESCRIPTOR
 * the customer's bank prints) and on the after-payment confirmation message.
 *
 * Returns "" — never " — null", never a dangling em dash — when no operator
 * name resolved. A blank descriptor is recoverable; a descriptor reading
 * "null" on a bank statement is a support call and a chargeback.
 */
function bizSuffix(profile) {
  const name = String((profile && profile.businessName) || "").trim();
  return name ? ` — ${name}` : "";
}

/**
 * "Call or text Sam at (647) 561-9500", degrading in three steps so the
 * sentence it is embedded in always reads:
 *   name + phone → "Call or text Sam at (647) 561-9500"
 *   phone only   → "Call or text us at (647) 561-9500"
 *   name only    → "Get in touch with Sam"
 *   neither      → "Get in touch with us"
 */
function contactSentence(profile) {
  const who = (profile && profile.ownerFirstName) || "";
  const tel = (profile && profile.phoneDisplay) || "";
  if (who && tel) return `Call or text ${who} at ${tel}`;
  if (tel) return `Call or text us at ${tel}`;
  if (who) return `Get in touch with ${who}`;
  return "Get in touch with us";
}

/**
 * Customer-facing refusal copy for the public quote-accept page, which
 * renders `message` verbatim. Every string is sentence-case, polite, and ends
 * with a way to reach a human — a dead end on the accept page is a lost job.
 *
 * These named "Sam" and printed (647) 561-9500 as compiled literals. That is
 * the operator's identity on a page a CUSTOMER reads, so under a second
 * operator it handed their customer a stranger's phone number. Because the
 * profile falls back to exactly those values, every string below is
 * byte-identical for CWC.
 */
function acceptMessages(profile) {
  const contact = contactSentence(profile);
  // Mid-sentence, the contact phrase must not start with a capital.
  const midContact = contact.charAt(0).toLowerCase() + contact.slice(1);
  return {
    badLink: `This link doesn't match a quote we can find. ${contact} and we'll sort it out.`,
    notFound: `We can't find this quote any more. ${contact} and we'll sort it out.`,
    expired: `This quote has passed its valid-until date, so the pricing needs a quick refresh. ${contact} — usually same-day.`,
    declinedAlready: `This quote was already declined. If circumstances have changed, ${midContact}.`,
    acceptedNoDecline: `This quote was already accepted. If something's changed, ${midContact}.`,
    acceptedAlready: "Already accepted — you're on the books. Nothing more to do.",
    acceptedThanks: "Thank you — your acceptance is in. We'll be in touch to confirm a date.",
    declinedThanks: "Understood — thanks for letting us know.",
    nameRequired: "Please add your name so we know who this is from.",
    // Shown when the stored quote no longer prices to the figure on the page
    // the customer is looking at. Deliberately says the pricing CHANGED rather
    // than that anything failed — nothing is wrong with their answer, the
    // document in their hand is simply out of date. The owner's phone rings on
    // this path too, so the follow-up call is already coming.
    priceChanged: `The pricing on this quote has been updated since this link was sent, so we can't lock it in at the figure shown here. ${contact} and we'll send you a current copy — usually same-day.`,
    rateLimited: "Too many attempts from this connection. Give it a few minutes and try again.",
    error: `Something went wrong on our end. ${contact} and we'll take care of it.`,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 4 — THE PROVISIONING CONTRACT
// ═══════════════════════════════════════════════════════════════════════════
//
// Everything above answers "who is this deployment?" for a workspace that
// already exists. This part answers the question one step earlier: WHAT MUST
// BE TRUE BEFORE A WORKSPACE EXISTS AT ALL.
//
// It is data and pure functions, deliberately. The act of provisioning lives
// in `v2/scripts/provision-tenant.mjs` (the script Sam runs) and in the ops
// console's Provision screen (a sibling scope). Both read the SAME list from
// here, because the failure this prevents is two lists: a script that collects
// nine fields and a checklist that asks for seven.
//
// ─── THE RULE THIS ENCODES ─────────────────────────────────────────────────
// An unset tenant field on a customer-facing document is an EMPTY STATE or a
// BLOCK. It is never a silent fallback. `v2/src/lib/business.js` enforces that
// at render time; PART 2's legacy gate enforces it on the server; this part
// enforces it at INTAKE, which is the only one of the three that can still fix
// it by asking a human a question.
//
// ─── WHY "REQUIRED" IS NOT THE SAME AS "MANDATORY" ─────────────────────────
// Two fields legitimately have no answer on the day of the call and pretending
// otherwise would either block a real operator or teach whoever runs this to
// type something in to get past it:
//
//   smsFromNumber   nobody has a number until Twilio is bought and A2P clears,
//                   which is WEEKS. It blocks the SMS channel, not the
//                   workspace, and the runbook starts the filing on day one.
//   businessNumber  a Canadian sole proprietor under the $30k small-supplier
//                   threshold is not registered for GST/HST and has no number
//                   to give. That is answered by setting
//                   `settings.business.taxRegistered = false`, which is an
//                   ANSWER, not a blank — and it carries a consequence the
//                   runbook states out loud (their tax rate must be set to 0,
//                   or they will charge a tax they cannot remit).
//
// Everything else is required, and the script refuses to create the workspace
// without it.

/** One intake field. `ask` is what a human says out loud on the phone; it is
 *  here rather than in the runbook so the script and the runbook cannot
 *  disagree about what was asked. */
function ask(key, severity, question, sees, extra) {
  return Object.freeze(Object.assign({
    key,
    path: "business." + key,
    severity,
    ask: question,
    sees,
    required: true,
    derivedFrom: null,
    satisfiedBy: null,
    blocks: null,
  }, extra || {}));
}

/**
 * THE INTAKE LIST. Mirrors `CUSTOMER_FACING_KEYS` in `v2/src/lib/business.js`
 * — the fields whose compiled default is another company's real value on a
 * document a customer reads. Ordered worst-first, by the same severity ladder
 * (`money`, `legal`, `contact`, `brand`).
 *
 * DRIFT IS GUARDED, not trusted: `provision-tenant.mjs --stage=selfcheck`
 * imports `business.js`, compares this key set against `CUSTOMER_FACING_KEYS`
 * and exits non-zero on any difference. A field added there without an
 * intake question here fails the check rather than silently never being asked.
 */
const TENANT_INTAKE = Object.freeze([
  ask("etransferEmail", "money",
    "Where do you want customers to e-transfer money? Read it back to me — I'm going to print this on every invoice.",
    "The invoice, the chase text and the payment email all say to e-transfer somebody else. Interac auto-deposit accepts it without a security question and the money cannot be clawed back."),

  ask("businessNumber", "legal",
    "Are you registered for GST/HST? If you are, I need the number — it starts with nine digits and then RT.",
    "Every invoice and quote footer prints another company's CRA registration, and their customer claims an input tax credit against a registration that never collected the tax.",
    { required: false, satisfiedBy: "business.taxRegistered === false",
      note: "If they answer no, set settings.business.taxRegistered=false AND set their tax rate to 0 — an unregistered business that charges tax is collecting money it cannot remit." }),

  ask("phoneE164", "contact",
    "What number should a customer reach you on? I'll make every Call button on your invoices dial it.",
    "THE CUSTOMER TAPS CALL AND RINGS ANOTHER COMPANY. Every tel: and sms: link on every public invoice, quote and bundle is built from this."),

  ask("phone", "contact",
    "Same number, but how do you like it written? (647) 561-9500 or 647-561-9500.",
    "The printed number on every customer document is another operator's business line.",
    { derivedFrom: "phoneE164" }),

  ask("email", "contact",
    "What email do you want customer replies going to?",
    "Customer replies — including \"I paid\" and \"cancel my booking\" — are delivered to a stranger's inbox."),

  ask("ownerName", "contact",
    "Whose name goes on the paperwork?",
    "The named contact on every quote and invoice is a person who does not work at this company."),

  ask("ownerFirstName", "contact",
    "And what do you sign texts as — just the first name is fine.",
    "Every text and email signs off with somebody else's name.",
    { derivedFrom: "ownerName" }),

  ask("signoff", "contact",
    "How do you want your emails to end? Usually it's your first name and the business name.",
    "The email sign-off block names another owner and another company.",
    { derivedFrom: "ownerFirstName" }),

  ask("smsFromNumber", "contact",
    "Not yet — this is the Twilio number, and it does not exist until the carrier filing clears. Leave it.",
    "\"Text us back at …\" quotes another tenant's number and the reply never arrives.",
    { required: false, blocks: "sms",
      note: "Display only. The authoritative value is the TWILIO_FROM_NUMBER secret in their functions runtime. Filled in when A2P clears, not before." }),

  ask("name", "brand",
    "What's the business called — exactly as you'd want it on an invoice?",
    "Every invoice, quote, text and email names a different company. The customer believes they hired, and are paying, somebody else."),

  ask("legalName", "brand",
    "Is there a legal name that's different — an Inc. or a Ltd.?",
    "The invoice letterhead prints another corporation as the SELLING CORPORATION. NOTE THE TRAP: this does not follow the trading name — business.js resolves it independently, so setting the trading name is not enough."),

  ask("tagline", "brand",
    "One short line under your name on documents — what you do and where.",
    "The line under the business name reads the wrong trade AND the wrong town."),

  ask("website", "brand",
    "Do you have a website? Just the address, no https.",
    "Every document footer points a customer checking who they just paid at another company's marketing site.",
    { required: false,
      note: "A crew with no website is normal and common. Unset renders as nothing, which is correct." }),
]);

/** Fast lookup, and the key order the intake is asked in. */
const TENANT_INTAKE_KEYS = Object.freeze(TENANT_INTAKE.map((f) => f.key));

/** Loose deliverability check. Strict enough that a typo'd e-transfer address
 *  is refused at intake rather than discovered by a customer's failed
 *  transfer; deliberately not an RFC parser. */
function coerceEmailish(v) {
  const s = coerceText(v, 200);
  if (!s) return null;
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(s) ? s.toLowerCase() : null;
}

/** A settings value counts as ANSWERED when it coerces to something usable.
 *  A malformed value is NOT an answer — it is worse than a blank, because the
 *  operator believes they answered. */
function answeredAt(biz, key) {
  const raw = biz ? biz[key] : undefined;
  if (key === "phoneE164") return coercePhoneE164(raw) != null;
  if (key === "email" || key === "etransferEmail") return coerceEmailish(raw) != null;
  return coerceText(raw, 400) != null;
}

/**
 * Which required intake fields this workspace has NOT answered, worst first.
 *
 * Derivation is honoured and TRANSITIVE, the same way `tenantIdentityGaps()`
 * in business.js honours it: an operator who gave a full name has answered
 * `ownerName`, `ownerFirstName` and `signoff`, and a checklist that keeps
 * nagging for two of them is a checklist people learn to click past.
 *
 * ALWAYS EMPTY ON THE HOUSE DEPLOYMENT, because CWC's compiled literals are
 * still in force there. This function can never change anything for Sam.
 *
 * @returns {ReadonlyArray<object>} entries from TENANT_INTAKE
 */
function missingIdentity(settings, opts) {
  const s = plainObject(settings) || {};
  const biz = plainObject(s.business) || {};
  const house = (opts && typeof opts.house === "boolean") ? opts.house : isHouseProject();
  const marker = tenantMarker(s);
  if (house && (!marker || marker === LEGACY_TENANT_ID)) return Object.freeze([]);

  const out = [];
  for (const f of TENANT_INTAKE) {
    if (!f.required) continue;
    if (answeredDeep(biz, f.key)) continue;
    out.push(f);
  }
  return Object.freeze(out);
}

/** Lookup by intake key. Built once; TENANT_INTAKE is frozen. */
const INTAKE_BY_KEY = Object.freeze(Object.fromEntries(TENANT_INTAKE.map((f) => [f.key, f])));

/**
 * Answered, following `derivedFrom` TRANSITIVELY and honouring an explicit
 * decline. An operator who gave a full name has answered `ownerName`,
 * `ownerFirstName` AND `signoff` — the same rule `tenantIdentityGaps()` in
 * business.js applies, and it must be applied in exactly one place here or
 * two screens disagree about whether the call is finished.
 */
function answeredDeep(biz, key, seen) {
  if (answeredAt(biz, key)) return true;
  const f = INTAKE_BY_KEY[key];
  if (!f) return false;
  // An explicit opt-out IS an answer: "I am not GST-registered" and "I have no
  // website" are facts about the business, not fields somebody forgot.
  if (key === "businessNumber" && biz.taxRegistered === false) return true;
  if (key === "website" && biz.hasWebsite === false) return true;
  const guard = seen || new Set();
  if (guard.has(key)) return false;        // a derivedFrom cycle degrades to
  guard.add(key);                          // "unanswered", never to a hang
  return f.derivedFrom ? answeredDeep(biz, f.derivedFrom, guard) : false;
}

/** True when this workspace may issue a customer-facing document. */
function identityReady(settings, opts) {
  return missingIdentity(settings, opts).length === 0;
}

/**
 * Every intake question and what happened to it. This is the difference
 * between "not required" and "never asked".
 *
 * `missingIdentity()` answers "would a document rendered right now have a hole
 * in it" — `website` and `businessNumber` are not on it, correctly, because an
 * unset value renders as nothing rather than as somebody else's. But a call
 * that never asked whether the operator is GST/HST-registered has not finished,
 * and the difference shows up months later as either an unremittable tax
 * collected from their customers or an invoice their customer cannot claim
 * against. So the script and the runbook walk THIS list, and the operator has
 * to have said something about every line.
 *
 *   answered  a usable value is stored
 *   declined  they were asked and the answer was "no" / "none"
 *   pending   it cannot be answered yet (the Twilio number, before A2P)
 *   unasked   nobody has said anything — FINISH THE CALL
 *
 * @returns {ReadonlyArray<{key:string, state:string, blocking:boolean, ask:string}>}
 */
function intakeAnswers(settings) {
  const s = plainObject(settings) || {};
  const biz = plainObject(s.business) || {};
  const missing = new Set(missingIdentity(s, { house: false }).map((f) => f.key));
  return Object.freeze(TENANT_INTAKE.map((f) => {
    let state = "unasked";
    if (answeredAt(biz, f.key)) state = "answered";
    else if (f.key === "businessNumber" && biz.taxRegistered === false) state = "declined";
    else if (f.key === "website" && biz.hasWebsite === false) state = "declined";
    else if (f.key === "smsFromNumber") state = "pending";
    else if (answeredDeep(biz, f.key)) state = "answered";
    return Object.freeze({ key: f.key, state, blocking: missing.has(f.key), ask: f.ask });
  }));
}

/**
 * The `settings` node a brand-new workspace is created with.
 *
 * PURE. Writes nothing, reads no Firestore, cannot throw. The caller decides
 * whether to commit it; `v2/scripts/provision-tenant.mjs` does, once, guarded
 * by `currentDocument.exists=false`.
 *
 * THE INVARIANT: a key the intake did not supply DOES NOT APPEAR in the
 * output. Not as an empty string, not as null, not as a compiled default. An
 * absent key is how `business.js` knows to render an empty state, and writing
 * `""` over it would be a stored answer that happens to be blank — which
 * `settings.svelte.js` and the Settings screen would both then treat as
 * deliberate.
 *
 * @param {object} intake  { tenantId, business:{...}, trade, taxRate,
 *                           crewPct, taxRegistered }
 * @returns {{ok:boolean, settings:object, missing:string[], warnings:string[]}}
 */
function newWorkspaceSettings(intake) {
  const i = plainObject(intake) || {};
  const src = plainObject(i.business) || {};
  const warnings = [];
  const settings = {};

  // 1. THE MARKER, FIRST. See tenantMarker(): this is what severs the compiled
  //    fallback even if the functions runtime is later deployed with the wrong
  //    project id. It is written in the same document as the identity, so it
  //    cannot be separated from it by a restore or an export.
  const tid = coerceText(i.tenantId, 24);
  if (tid && TENANT_ID_RE.test(tid)) {
    settings.tenant = { id: tid };
    if (tid === LEGACY_TENANT_ID) {
      warnings.push("tenantId is the reserved legacy id — this workspace would be treated as CWC's own.");
    }
  } else {
    warnings.push("no valid tenantId supplied; the workspace will rely on the project-id gate alone.");
  }

  // 2. IDENTITY. Only what was actually supplied.
  const business = {};
  for (const f of TENANT_INTAKE) {
    const raw = src[f.key];
    let v = null;
    if (f.key === "phoneE164") v = coercePhoneE164(raw);
    else if (f.key === "email" || f.key === "etransferEmail") v = coerceEmailish(raw);
    else v = coerceText(raw, 400);
    if (v == null) {
      if (raw != null && String(raw).trim() !== "") {
        // Supplied but unusable. Louder than absent, because the operator
        // believes they answered it.
        warnings.push(`business.${f.key} was supplied but is not a usable ${f.key === "phoneE164" ? "E.164 phone number" : "value"} — it was NOT written.`);
      }
      continue;
    }
    business[f.key] = v;
  }
  if (i.taxRegistered === false) business.taxRegistered = false;
  if (Object.keys(business).length) settings.business = business;

  // 3. TRADE. The key only — the price book is a separate node the caller
  //    composes from `TRADES[key].pricing`, because trades.js is a browser
  //    module this file cannot reach.
  const trade = coerceText(i.trade, 40);
  if (trade) settings.trade = { key: trade.toLowerCase() };

  // 4. THE TWO NUMBERS THAT ARE NOT IDENTITY. Both optional; both fall back to
  //    a REGIONAL convention rather than to somebody's identity, which is why
  //    they are allowed to be absent (see business.js REGIONAL_DEFAULTS).
  const taxRate = coerceRate(i.taxRate, 0, 0.5);
  if (taxRate != null) settings.tax = { hstRate: taxRate };
  else if (i.taxRegistered === false) {
    warnings.push("taxRegistered=false but no tax rate supplied — set settings.tax.hstRate = 0 or they will charge a tax they cannot remit.");
  }
  const crewPct = coerceRate(i.crewPct, 0, 1);
  if (crewPct != null) settings.pay = { defaultCleanerPct: crewPct };

  const missing = missingIdentity({ tenant: settings.tenant, business }, { house: false })
    .map((f) => f.key);

  return { ok: missing.length === 0, settings, missing, warnings };
}

// ───────────────────────────────────────────────────────────────────────────
// WHAT STILL NEEDS A HUMAN
//
// Not one of these is code, and a progress bar does not shorten a carrier
// queue. They are recorded so that a half-provisioned tenant is visibly
// half-provisioned rather than quietly broken — and so the two with WEEKS of
// calendar time attached get STARTED on the day of the call rather than
// discovered at go-live.
//
// The key set mirrors `provisioning.checklist` in `functions/controlPlane.js`
// (`newTenantRecord`), `PROVISIONING_GATES` in
// `v2/src/lib/tenantRegistry.svelte.js`, and the GATES array in the ops
// console's Provision screen. Four copies of one list is three too many; the
// provisioning script's `--stage=selfcheck` reads all four off disk and fails
// on any difference.
// ───────────────────────────────────────────────────────────────────────────

/** @param {string} key @param {object} spec */
function work(key, spec) { return Object.freeze(Object.assign({ key }, spec)); }

const HUMAN_WORK = Object.freeze([
  work("region", {
    label: "region chosen",
    owner: "sam",
    startAt: "before-the-database",
    days: [0, 0],
    blocks: ["everything"],
    why: "A Firestore database's location is IMMUTABLE after creation; the only migration is export and import. northamerica-northeast1 (Montreal) or northamerica-northeast2 (Toronto) also makes \"your customers' data stays in Canada\" true rather than marketing.",
  }),
  work("twilioAccount", {
    label: "their own Twilio account and number",
    owner: "operator",
    startAt: "the-call",
    days: [0, 1],
    blocks: ["sms", "campaigns", "conversation-intel"],
    why: "Their sends bill to them and their sending reputation stays theirs. It is also the prerequisite for the A2P filing, which is the long pole — so it happens on the call, not later.",
  }),
  work("a2pBrand", {
    label: "A2P 10DLC brand filed",
    owner: "carrier",
    startAt: "the-call",
    days: [1, 7],
    blocks: ["sms", "campaigns"],
    why: "A carrier queue nothing in this codebase shortens. FILE IT ON THE DAY OF THE CALL. Every day it is not filed is a day added to go-live.",
  }),
  work("a2pCampaign", {
    label: "A2P campaign approved",
    owner: "carrier",
    startAt: "after-brand",
    days: [3, 21],
    blocks: ["sms", "campaigns"],
    why: "Until it clears, sends are SILENTLY FILTERED by the carrier — the app reports success, the customer never gets the text, and the operator concludes the product is broken. The workspace must show a \"texting pending carrier approval\" state, not queue sends.",
  }),
  work("stripeKeys", {
    label: "their own Stripe secret + webhook secret",
    owner: "operator",
    startAt: "before-go-live",
    days: [0, 2],
    blocks: ["card-payments"],
    why: "Money moves between their customer and them, never through the platform. This is also the decision that defers Stripe Connect and its KYC and chargeback obligations by a full quarter. DOES NOT BLOCK THE FIRST INVOICE — e-transfer works on day one with zero integrations.",
  }),
  work("dpaSigned", {
    label: "DPA signed",
    owner: "sam",
    startAt: "before-first-import",
    days: [0, 3],
    blocks: ["customer-data-import"],
    why: "From the first import this is somebody else's customers' personal information. PIPEDA Principle 4.1.3 keeps the operator accountable for information transferred to a processor, which is exactly why the written agreement is not optional.",
  }),
  work("exportProven", {
    label: "export proven",
    owner: "sam",
    startAt: "before-go-live",
    days: [0, 1],
    blocks: ["holding-their-book"],
    why: "An export nobody has run is not a promise you can make about someone's business.",
  }),
  work("restoreDrill", {
    label: "restore drill performed",
    owner: "sam",
    startAt: "before-go-live",
    days: [0, 1],
    blocks: ["holding-their-book"],
    why: "A backup you have never restored is a belief, not a backup.",
  }),
]);

const HUMAN_WORK_KEYS = Object.freeze(HUMAN_WORK.map((w) => w.key));

/**
 * What a tenant can and cannot do right now, from the checklist alone.
 *
 * THE LOAD-BEARING LINE IS `invoices: true`. A Canadian operator can quote,
 * schedule, complete a job, issue an invoice and get paid by e-transfer with
 * ZERO integrations, zero secrets and zero approval queues — which is what
 * makes the weeks-long A2P wait survivable instead of a dead trial. Anything
 * that reports a tenant as "not ready" while that is true is telling Sam to
 * sit on his hands.
 */
function capabilitiesFrom(checklist) {
  const c = plainObject(checklist) || {};
  const sms = c.twilioAccount === true && c.a2pBrand === true && c.a2pCampaign === true;
  return Object.freeze({
    invoices: true,
    etransfer: true,
    sms,
    campaigns: sms,
    cards: c.stripeKeys === true,
    holdTheirBook: c.exportProven === true && c.restoreDrill === true,
    importCustomers: c.dpaSigned === true,
  });
}

/** Every gate not yet done, in the order it must actually happen. */
function provisioningBlockers(checklist) {
  const c = plainObject(checklist) || {};
  return Object.freeze(HUMAN_WORK.filter((w) => c[w.key] !== true));
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 5 — THE FRONT DOOR
// ═══════════════════════════════════════════════════════════════════════════
//
// PART 4 is the contract a HUMAN walks on a phone call. This part is the same
// act performed by a stranger at 11pm with nobody on the other end, and it is
// the last thing between `v2/src/routes/Signup.svelte` and a paying customer.
// That screen posts to an endpoint named `createTenant`. Until this landed, no
// file in `functions/` exported it: the front door was a screen with a 404
// behind it, and the screen said so honestly (its `provisionError` 404 branch).
//
// ─── WHERE THE ACT LIVES, AND WHY IT IS HERE AND NOT IN index.js ───────────
// The decisions live here as an injectable factory (`makeTenantCreator`), the
// same shape `functions/auth.js` uses for `makeProvisioner`, so the whole
// pipeline can be driven by plain objects in `functions/tenant-create.test.cjs`
// with no credentials, no emulator and no network. `functions/index.js` owns
// only the socket: CORS, method, body, status codes.
//
// ─── THE FIVE REFUSALS, IN THE ORDER THEY FIRE ─────────────────────────────
// 1. THE HOUSE PROJECT. `cwc-pro-34d0f` is Collingwood Window Cleaning's live
//    install, running six people's day. There is ONE `cwc/data` document per
//    project, and `firestore.rules` scopes `isStaff()` to a role claim and not
//    to a workspace — so an owner claim minted here on the house project is an
//    owner claim over SAM'S BOOK. This function therefore refuses to run on the
//    house project at all, and refuses when the project id cannot be read
//    (a harness, a mis-set runtime), because "I do not know whose project this
//    is" must never resolve to "mint an owner". That refusal is what makes
//    deploying this file to the live project a no-op instead of a catastrophe,
//    and `tenant-create.test.cjs` §2 is the proof rather than the promise.
// 2. THE SWITCH. `SELF_SERVE_SIGNUP=1` must be set in the functions runtime.
//    Unset — every deployment that exists today — answers 501 `not-enabled`,
//    which the signup screen already renders as "Signing up isn't switched on
//    for this deployment yet. Nothing was created." Deploying the code does not
//    open the door; setting the variable does. It is the server-side twin of
//    `VITE_SELF_SERVE_SIGNUP` in `v2/src/lib/onboardingFlags.js`, and the
//    reason there are two is that a client flag protects nobody.
// 3. THE RATE LIMIT. Unauthenticated, creates Auth accounts, writes Firestore,
//    costs money. Per-IP and per-instance, both in memory — honest about being
//    a speed bump per Cloud Run instance rather than a global quota, exactly
//    like `auth.js`'s `overLimit`.
// 4. ONE WORKSPACE PER DATA ROOT. A second, different operator reaching a
//    project that already holds a workspace is refused. Two owners on one
//    `cwc/data` is the multi-tenancy hazard `onboardingFlags.js` names, and it
//    is refused here rather than discovered later.
// 5. THE EMAIL. An address that already has an account gets 409 `email-taken`
//    and NOTHING is touched — not their account, not their password.
//
// ─── IDEMPOTENT, AND TRANSACTIONAL, AND WHY THAT IS TWO PROBLEMS ───────────
// A retried signup must not create two tenants; a half-created tenant is worse
// than a failed one. Firestore transactions cannot enclose a Firebase Auth
// call, so atomicity is assembled by hand:
//
//   • A CLAIM document (`tenantSignups/{dataRoot}`) is created inside a
//     transaction BEFORE the first side effect, holding the minted tenantId.
//     A retry reads the claim and reuses that id — an id is minted at most once
//     per workspace, ever, which is the one unrecoverable mistake on this path
//     (health history and audit trail stay attached to the first).
//   • The workspace itself is one transaction that creates `cwc/data` and
//     `cwc/quotes` together and refuses if `cwc/data` already exists.
//   • Every step that fails ROLLS BACK what it created — the Auth account is
//     deleted, the claim is marked `failed` so the next attempt may roll
//     forward — and returns a sentence a human can act on. The one case that
//     cannot be cleaned up (the account was created, the claim could not be
//     stamped, AND the account could not be deleted) says the uid out loud, the
//     same way `auth.js` `create()` does.
//   • The completed claim makes a replayed request a no-op that answers 200,
//     because the workspace it asked for exists and belongs to that address.
//
// ─── WHAT IT REFUSES TO INVENT ─────────────────────────────────────────────
// The signup screen asks four things: trade, business name, email, password.
// It does NOT ask for an e-transfer address, a CRA number, a mailing address or
// a phone. NOT ONE of those is defaulted here. `newWorkspaceSettings()` already
// guarantees that a key the intake did not supply does not appear in the output,
// and `settings.tenant.id` — written first — is what severs `LEGACY_PROFILE` so
// that an unset field resolves to an EMPTY STATE and never to Sam's real
// e-transfer inbox or his CRA registration. A tenant who skips a field must
// never end up telling their customer to pay Collingwood Window Cleaning.

/** The fat-doc root. `v2/src/lib/firestore.js` hardcodes `doc(db,'cwc','data')`,
 *  so this is not configurable today; it is named rather than inlined because
 *  it is exactly what `placement.dataPrefix` becomes under shared
 *  infrastructure (`functions/controlPlane.js` PART 2), and both sides move
 *  together on that day or neither does. */
const DATA_PREFIX = "cwc";

/** The provisioning claim. Deliberately NOT in `firestore.rules`, so it is
 *  default-deny for every client — same posture as `staffAccounts`. */
const SIGNUP_CLAIM_COLLECTION = "tenantSignups";

/** Mirrors `DIRECTORY_COLLECTION` in functions/auth.js. The owner's row is
 *  written here so `provisionUser {action:"repair"}` can restore their claim if
 *  it is ever dropped; without it, a dropped owner claim is the bootstrap dead
 *  end that block in index.js describes. */
const SIGNUP_DIRECTORY_COLLECTION = "staffAccounts";

/** The role the first account gets. One of `ROLES` in functions/auth.js, and
 *  `isOwner()` / `isManager()` / `isStaff()` in firestore.rules all admit it.
 *  An account created without a role claim signs into an app that denies it
 *  every read and every write — a screen that loads and is empty, with no error
 *  a human can act on. That is the worst possible first experience and this
 *  function will delete the account it just made rather than produce it. */
const SIGNUP_OWNER_ROLE = "owner";

/** Mirrors `MIN_PW` in v2/src/routes/Signup.svelte. The client refuses shorter
 *  and so does this — a client-side length rule protects nobody. */
const SIGNUP_MIN_PW = 8;
/** Same ceiling auth.js uses. Firebase's own is far higher; this stops a
 *  megabyte of "password" being hashed on our dime. */
const SIGNUP_MAX_PW = 200;
const SIGNUP_MAX_NAME = 120;

/** How long a claim left in `creating` blocks a retry. An attempt that crashed
 *  between two awaits — instance killed mid-flight — leaves the claim behind;
 *  after this window the same address may roll forward rather than being locked
 *  out of its own signup forever. Two minutes is comfortably longer than the
 *  30s the client allows the whole request. */
const SIGNUP_STALE_CLAIM_MS = 2 * 60 * 1000;

/** Per-IP and per-instance ceilings, over a 10-minute window. A project ever
 *  receives ONE successful signup, so these are generous for every legitimate
 *  caller (a typo, a retry, a forgotten password) and mean nothing to a
 *  scripted spray, which the completed-claim short circuit answers for free. */
const SIGNUP_RL_WINDOW_MS = 10 * 60 * 1000;
const SIGNUP_RL_MAX_PER_IP = 5;
const SIGNUP_RL_MAX_PER_INSTANCE = 20;

// ───────────────────────────────────────────────────────────────────────────
// THE TRADE PACKS
//
// ─── READ THIS BEFORE EDITING A LABEL BELOW ────────────────────────────────
// `v2/src/lib/trades.js` says, in capitals: A TRADE FACT GOES IN EXACTLY ONE
// PLACE — THERE. This table does not repeal that. It is a COMPILED COPY of the
// two inputs `pricingFromServices()` takes (the compiled CATALOG, and each
// trade's seed rows), carried here for one reason: `trades.js` and `catalog.js`
// are ESM leaves of the browser bundle, this file is CommonJS in a Cloud
// Function, and the functions deploy does not ship `v2/src`. There is no import
// that reaches them from here. `functions/index.js` already carries the same
// kind of hand-port for the quote money ladder, and states the same rule about
// it: a divergence between the pair is, by construction, a bug.
//
// SO THE COPY IS MECHANICALLY GUARDED, NOT TRUSTED. `tenant-create.test.cjs` §1
// dynamically imports `v2/src/lib/trades.js` off disk and asserts that
// `tradePack(k)` deep-equals `TRADES[k].pricing` for EVERY key in `TRADE_KEYS`,
// and that neither side holds a key the other does not. A label edited there
// and not here fails that test; an eleventh trade added there and not here
// fails it too. Nothing about a price reaches this file — see the next note.
//
// NOT ONE RATE IS CARRIED, AND THAT IS THE POINT. `trades.js` seeds every
// non-window-cleaning service with `rate: null` because a number typed by
// someone who has never quoted that work is worse than an empty field: the
// empty field asks the operator a question, a wrong number answers it for them.
// `pricingFromServices()` writes no `rate` key at all for such a row, this
// compiler cannot write one, and the test asserts the string `"rate"` appears
// nowhere in any compiled pack. A new workspace gets its trade's LINE ITEMS and
// UNITS — the shape of its invoice — and prices nothing until a human does.
// ───────────────────────────────────────────────────────────────────────────

/** The compiled price book, as `[key, label, unit, icon]`. Byte-for-byte
 *  `CATALOG` in v2/src/lib/catalog.js — rates deliberately dropped, because a
 *  pack never carries one and this table's only jobs are (a) deciding whether a
 *  pack row restates a compiled service unchanged and (b) knowing which
 *  compiled services a non-window trade must hide. */
const HOUSE_CATALOG = Object.freeze([
  ["wc-int", "Window Cleaning · Interior", "per window", "eye"],
  ["wc-ext", "Window Cleaning · Exterior", "per window", "eye"],
  ["wc-both", "Window Cleaning · Both sides", "per window", "eye"],
  ["gutters", "Gutter Cleaning", "flat", "home"],
  ["eaves", "Eavestrough Cleaning", "flat", "home"],
  ["pressure", "Pressure Washing", "per hour", "sparkle"],
  ["softwash", "Soft Wash", "flat", "sparkle"],
  ["screens", "Screen Cleaning", "per screen", "menu"],
  ["tracks", "Track Cleaning", "per window", "menu"],
  ["skylights", "Skylight Cleaning", "each", "star"],
  ["postcon", "Post-construction Clean", "per hour", "building"],
  ["commercial", "Commercial Window Clean", "per hour", "building"],
]);

/**
 * Each trade's seed rows, in the order they appear on the price book.
 *
 * `null` means "the compiled book, unchanged" — the same thing `services: null`
 * means in trades.js, and the reason window cleaning's pack is a no-op against
 * Sam's untouched workspace. Every other trade's rows are its own.
 */
const TRADE_PACK_ROWS = Object.freeze({
  "window-cleaning": null,

  "pressure-washing": Object.freeze([
    ["house-wash", "House wash", "per sq ft", "home"],
    ["soft-wash", "Soft wash — siding", "per sq ft", "sparkle"],
    ["driveway", "Driveway", "per sq ft", "home"],
    ["deck-patio", "Deck / patio", "per sq ft", "home"],
    ["roof-wash", "Roof soft wash", "per square", "home"],
    ["fence", "Fence", "per linear foot", "menu"],
    ["concrete-seal", "Concrete sealing", "per sq ft", "sparkle"],
    ["rust-removal", "Rust / stain removal", "per hour", "sparkle"],
    ["graffiti", "Graffiti removal", "per hour", "sparkle"],
    ["callout", "Call-out minimum", "flat", "star"],
  ]),

  "gutters": Object.freeze([
    ["gutter-clean", "Gutter cleaning", "per linear foot", "home"],
    ["downspouts", "Downspout flush", "each", "menu"],
    ["guard-install", "Gutter guard install", "per linear foot", "home"],
    ["gutter-repair", "Gutter repair", "per hour", "menu"],
    ["resecure", "Re-secure / re-pitch", "per linear foot", "menu"],
    ["gutter-wash", "Gutter face wash", "per linear foot", "sparkle"],
    ["roof-debris", "Roof debris removal", "flat", "home"],
    ["inspection", "Inspection + photo report", "flat", "eye"],
    ["storey-surcharge", "Third-storey surcharge", "per storey", "star"],
  ]),

  "landscaping": Object.freeze([
    ["mowing", "Mowing", "per visit", "sparkle"],
    ["trim-edge", "Trimming + edging", "per visit", "menu"],
    ["spring-clean", "Spring cleanup", "flat", "sun"],
    ["fall-clean", "Fall cleanup", "flat", "cloud"],
    ["mulch", "Mulch install", "per yard", "home"],
    ["hedge", "Hedge / shrub trimming", "per hour", "menu"],
    ["aerate", "Aeration", "per sq ft", "sparkle"],
    ["fertilize", "Fertilizing", "per visit", "sparkle"],
    ["sod", "Sod install", "per sq ft", "home"],
    ["tree-prune", "Tree pruning", "per tree", "star"],
    ["snow", "Snow clearing", "per visit", "cloud"],
    ["maintenance", "Seasonal maintenance plan", "per season", "star"],
  ]),

  "painting": Object.freeze([
    ["interior-wall", "Interior — walls", "per sq ft", "home"],
    ["interior-trim", "Interior — trim + doors", "per opening", "menu"],
    ["ceilings", "Ceilings", "per sq ft", "home"],
    ["exterior-body", "Exterior — body", "per sq ft", "home"],
    ["exterior-trim", "Exterior — trim", "per linear foot", "menu"],
    ["deck-stain", "Deck staining", "per sq ft", "sparkle"],
    ["cabinets", "Cabinet refinishing", "per opening", "star"],
    ["prep-repair", "Prep + drywall repair", "per hour", "menu"],
    ["pressure-prep", "Pressure wash prep", "flat", "sparkle"],
    ["materials", "Materials", "flat", "star"],
    ["colour-consult", "Colour consultation", "flat", "eye"],
  ]),

  "roofing": Object.freeze([
    ["tear-off", "Tear-off + disposal", "per square", "home"],
    ["asphalt", "Asphalt shingle install", "per square", "home"],
    ["metal", "Metal roof install", "per square", "home"],
    ["flat-roof", "Flat / membrane roof", "per square", "building"],
    ["underlayment", "Underlayment + ice shield", "per square", "menu"],
    ["flashing", "Flashing + valleys", "per linear foot", "menu"],
    ["vents", "Vent install", "each", "menu"],
    ["repair", "Leak repair", "per hour", "sparkle"],
    ["inspection", "Roof inspection + report", "flat", "eye"],
    ["disposal", "Disposal bin", "flat", "star"],
    ["storey-surcharge", "Steep / high surcharge", "per square", "star"],
  ]),

  "hvac": Object.freeze([
    ["diagnostic", "Diagnostic call", "flat", "eye"],
    ["furnace-tune", "Furnace tune-up", "per unit", "home"],
    ["ac-tune", "A/C tune-up", "per unit", "sun"],
    ["filter", "Filter replacement", "each", "menu"],
    ["duct-clean", "Duct cleaning", "per unit", "sparkle"],
    ["coil-clean", "Coil cleaning", "per unit", "sparkle"],
    ["refrigerant", "Refrigerant top-up", "per hour", "cloud"],
    ["thermostat", "Thermostat install", "each", "star"],
    ["install", "Equipment install", "per unit", "building"],
    ["labour", "Labour", "per hour", "menu"],
    ["maintenance", "Maintenance plan", "per season", "star"],
    ["emergency", "After-hours call-out", "flat", "star"],
  ]),

  "pools": Object.freeze([
    ["weekly", "Weekly service visit", "per visit", "sparkle"],
    ["chemicals", "Chemicals", "flat", "menu"],
    ["open", "Season opening", "flat", "sun"],
    ["close", "Season closing", "flat", "cloud"],
    ["filter-clean", "Filter clean", "each", "sparkle"],
    ["vacuum", "Vacuum + brush", "per visit", "sparkle"],
    ["equipment", "Equipment repair", "per hour", "menu"],
    ["heater", "Heater service", "per unit", "sun"],
    ["liner", "Liner replacement", "flat", "home"],
    ["drain-fill", "Drain + refill", "per gallon", "cloud"],
    ["inspection", "Water test + report", "flat", "eye"],
  ]),

  "property-maintenance": Object.freeze([
    ["inspection", "Property inspection", "per visit", "eye"],
    ["handyman", "General repairs", "per hour", "menu"],
    ["common-area", "Common area cleaning", "per visit", "sparkle"],
    ["grounds", "Grounds keeping", "per visit", "sparkle"],
    ["snow", "Snow + ice management", "per visit", "cloud"],
    ["turnover", "Unit turnover", "per unit", "building"],
    ["seasonal", "Seasonal maintenance", "per season", "star"],
    ["emergency", "Emergency call-out", "flat", "star"],
    ["contract", "Maintenance contract", "per month", "star"],
    ["materials", "Materials", "flat", "menu"],
  ]),

  "general": Object.freeze([
    ["labour", "Labour", "per hour", "menu"],
    ["service-call", "Service call", "flat", "star"],
    ["materials", "Materials", "flat", "menu"],
    ["visit", "Standard visit", "per visit", "sparkle"],
    ["travel", "Travel / trip charge", "flat", "star"],
  ]),
});

/**
 * The port of `pricingFromServices()` (v2/src/lib/catalog.js), reduced to the
 * inputs a compiled pack actually has: keyed rows, no rates, no slugging, no
 * duplicates. Every branch below exists in the original for the same reason.
 *
 *   • an override is written ONLY where the row DIFFERS from the compiled
 *     service — re-stating a compiled label would turn a future rename in code
 *     into a value the operator has to un-set by hand;
 *   • a row the compiled book does not know carries `custom: true`;
 *   • a compiled service the pack does not use is HIDDEN, not deleted, so the
 *     operator can un-hide it later without retyping it;
 *   • `order` carries the pack's own sequence, and a compiled service reused
 *     unchanged needs no node at all — `order` alone keeps it resolving.
 *
 * @returns {{catalog: object, order?: string[]}}
 */
function compilePack(rows) {
  const compiled = new Map(HOUSE_CATALOG.map((r) => [r[0], r]));
  const list = rows || HOUSE_CATALOG.map((r) => [r[0], r[1], r[2], r[3]]);
  const catalog = {};
  const order = [];
  const seen = new Set();
  for (const row of list) {
    const key = row[0];
    if (seen.has(key)) continue;
    const known = compiled.get(key) || null;
    const entry = {};
    if (row[1] && row[1] !== (known && known[1])) entry.label = row[1];
    if (row[2] && row[2] !== (known && known[2])) entry.unit = row[2];
    if (row[3] && row[3] !== (known && known[3])) entry.icon = row[3];
    if (!known) entry.custom = true;
    if (Object.keys(entry).length > 0) catalog[key] = entry;
    seen.add(key);
    order.push(key);
  }
  for (const r of HOUSE_CATALOG) {
    if (seen.has(r[0])) continue;
    catalog[r[0]] = Object.assign({}, catalog[r[0]] || {}, {hidden: true});
  }
  const pricing = {catalog};
  if (order.length > 0) pricing.order = order.slice();
  return pricing;
}

/** Every trade key this deployment can provision, in trades.js's picker order.
 *  A key the client sends that is not here is REFUSED rather than quietly
 *  seeded with the window-cleaning book — a roofer whose price list says
 *  "Window Cleaning · Interior" is a worse outcome than a refusal, and the
 *  drift test makes the refusal unreachable for a key that legitimately
 *  exists. */
const TRADE_PACK_KEYS = Object.freeze(Object.keys(TRADE_PACK_ROWS));

/** The compiled `settings.pricing` node per trade. Built once at module load —
 *  ten small objects — so a signup pays no compile cost. */
const TRADE_PACKS = Object.freeze(Object.fromEntries(
  TRADE_PACK_KEYS.map((k) => [k, Object.freeze(compilePack(TRADE_PACK_ROWS[k]))])
));

/** A trade's ready-to-write `settings.pricing`, deep-copied so a caller can
 *  hand it straight to a Firestore write without sharing frozen module state.
 *  Unknown key → null, never a fallback. */
function tradePack(key) {
  const k = coerceText(key, 40);
  const pack = k ? TRADE_PACKS[k.toLowerCase()] : null;
  if (!pack) return null;
  const catalog = {};
  for (const sk of Object.keys(pack.catalog)) catalog[sk] = Object.assign({}, pack.catalog[sk]);
  const out = {catalog};
  if (pack.order) out.order = pack.order.slice();
  return out;
}

// ───────────────────────────────────────────────────────────────────────────
// THE ID
//
// Duplicated from `functions/controlPlane.js` for the reason stated at
// TENANT_ID_RE above: this module is required by every live money path and
// stays dependency-free, and controlPlane.js is an 80KB module whose receiver
// must never be mounted inside a tenant. The duplication is not trusted —
// `tenant-create.test.cjs` §3 drives BOTH minters with the same stubbed byte
// source and asserts they return the identical string, and pins the alphabet
// and length against controlPlane's own exported constants.
// ───────────────────────────────────────────────────────────────────────────

/** Crockford-ish: no i, l, o, u. 32 characters, so masking a byte to 5 bits is
 *  uniform and needs no rejection loop. */
const TENANT_ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const TENANT_ID_LENGTH = 10; // 32^10 = 50 bits

/**
 * Mint a tenant id. NEVER the Firebase project id: an id derived from where the
 * data physically sits cannot survive the move from project-per-tenant to
 * shared infrastructure, and that move is the whole reason `placement` exists
 * as one mutable field. Not sequential either — a sequential id tells anyone
 * who sees one how many customers CrewDocket has.
 *
 * @param {{randomBytes?: (n:number)=>Uint8Array}} [deps] test seam
 */
function mintTenantId(deps) {
  const rnd = (deps && deps.randomBytes) || ((n) => require("node:crypto").randomBytes(n));
  const bytes = rnd(TENANT_ID_LENGTH);
  let out = "t_";
  for (let i = 0; i < TENANT_ID_LENGTH; i++) out += TENANT_ID_ALPHABET[bytes[i] & 31];
  return out;
}

/**
 * WHERE THE DATA PHYSICALLY IS — the one mutable field, and the only place in
 * this whole path a project id is allowed to appear.
 *
 * Same five keys as `newPlacement()` in functions/controlPlane.js (the test
 * asserts the key sets are identical), because on the day this tenant is
 * registered in the control plane the two records have to line up.
 *
 * `region` and `appOrigin` are left EMPTY rather than guessed. The Firestore
 * database's location is not readable from the functions runtime — the region
 * env var describes where the FUNCTION runs, which is a different fact — and a
 * recorded region that is wrong is worse than one that is absent, because the
 * location is immutable after the database is created and the only migration is
 * export and import. `appOrigin` is filled from the caller's own Origin only
 * when it is one this deployment already trusts.
 */
function newSignupPlacement(input) {
  const p = plainObject(input) || {};
  return {
    mode: "dedicated",
    projectId: coerceText(p.projectId, 64) || "",
    dataPrefix: coerceText(p.dataPrefix, 128) || DATA_PREFIX,
    region: coerceText(p.region, 40) || "",
    appOrigin: isAllowedOrigin(p.appOrigin) ? String(p.appOrigin).replace(/\/+$/, "") : "",
  };
}

// ───────────────────────────────────────────────────────────────────────────
// THE REQUEST
// ───────────────────────────────────────────────────────────────────────────

/** Lower-cased, trimmed. Mirrors `normalizeSignupEmail` in Signup.svelte —
 *  the address is the identity, and two casings must never become two
 *  workspaces. */
function normalizeSignupEmail(raw) {
  return String(raw == null ? "" : raw).trim().toLowerCase();
}

/**
 * Validate the four things the front door asks for.
 *
 * Returns `{ok:true, value}` or `{ok:false, status, error, message}` where
 * `error` is the machine code the client's error vocabulary reads and `message`
 * is for a log line, a curl, or an operator — never rendered blind.
 *
 * The password is measured UNTRIMMED, exactly as `Signup.svelte` measures it,
 * so the two never disagree about which passwords are long enough.
 */
function parseSignupRequest(body) {
  const b = plainObject(body) || {};
  const bad = (status, error, message) => ({ok: false, status, error, message});

  const email = coerceEmailish(normalizeSignupEmail(b.email));
  if (!email) return bad(400, "email", "A deliverable email address is required.");

  const password = typeof b.password === "string" ? b.password : "";
  if (password.length < SIGNUP_MIN_PW) {
    return bad(400, "password", "Passwords are at least " + SIGNUP_MIN_PW + " characters.");
  }
  if (password.length > SIGNUP_MAX_PW) {
    return bad(400, "password", "That password is longer than " + SIGNUP_MAX_PW + " characters.");
  }

  const rawName = b.businessName == null ? "" : String(b.businessName).trim();
  const businessName = coerceText(rawName, SIGNUP_MAX_NAME);
  if (!businessName) {
    return bad(400, "business-name", rawName
      ? "That business name is longer than " + SIGNUP_MAX_NAME + " characters."
      : "A business name is required — it goes on every quote and invoice.");
  }

  const tradeRaw = coerceText(b.trade, 40);
  const trade = tradeRaw ? tradeRaw.toLowerCase() : "";
  if (!trade || !TRADE_PACKS[trade]) {
    return bad(400, "trade", "Unknown trade '" + (tradeRaw || "") + "'. Expected one of: " +
      TRADE_PACK_KEYS.join(", ") + ".");
  }

  // Optional and empty from today's screen — S2's mobile field was cut, and the
  // first-run guide asks for the number where it can be checked against what
  // prints on an invoice. The key stays in the contract so a later screen can
  // fill it without a server change. An unusable value is DROPPED, never
  // stored: a malformed phone on a customer document is a dead Call button.
  const phone = b.phone == null ? "" : String(b.phone).trim();

  return {ok: true, value: {email, password, businessName, trade, phone}};
}

/**
 * Everything a brand-new workspace is, as plain objects. PURE — no Firestore,
 * no Auth, no clock unless you hand it one, cannot throw.
 *
 * The document shape is `blankSeed()` in `v2/src/lib/seed.js`, written out
 * literally for the same reason `v2/scripts/provision-tenant.mjs` writes it
 * literally: seed.js reads `import.meta.env` at module scope and cannot be
 * loaded by plain node. Every top-level key `applyData()` reads is present and
 * empty — a doc with keys missing and a doc with keys empty are different
 * inputs to the normalizer, and this is the one a first write actually has.
 *
 * NOT ONE SAMPLE ROW. No demo client, no demo job, no fake invoice. The
 * operator's first screen is their own empty book, and `settings.onboarding`
 * below is what makes the first-run guide open on it.
 */
function newTenantWorkspace(input) {
  const i = plainObject(input) || {};
  const now = coerceText(i.now, 40) || new Date().toISOString();
  const tenantId = coerceText(i.tenantId, 24);

  // Identity: ONLY what was supplied. `newWorkspaceSettings` guarantees a key
  // the intake did not answer does not appear at all — not "" and not null —
  // which is what lets business.js render an empty state instead of inheriting
  // a compiled default.
  const built = newWorkspaceSettings({
    tenantId,
    trade: i.trade,
    business: {
      name: i.businessName,
      // Both forms are offered from one field; each is coerced independently
      // and an unusable one is simply not written.
      phone: i.phone,
      phoneE164: i.phone,
    },
  });

  const settings = Object.assign({}, built.settings);

  // The price book for their trade. Line items and units only — no rate.
  const pricing = tradePack(i.trade);
  if (pricing) settings.pricing = pricing;

  // The workspace's own account of its onboarding. `lib/Onboarding.svelte`
  // reads `store.settings?.onboarding` and opens the guide while there is a
  // `startedAt` and no `completedAt` — which is exactly the state of a
  // workspace whose owner has typed four things and seen nothing yet.
  settings.onboarding = {startedAt: now, source: "self-serve"};

  const data = {
    clients: [],
    jobs: [],
    invoices: [],
    formspreeLeads: [],
    commercialJobs: [],
    payments: [],
    templates: [],
    cleanerExtras: [],
    payoutRecords: [],
    crewRoster: [],
    contractorBatches: [],
    contractorJobs: [],
    recurringSeries: [],
    campaigns: [],
    cleanerRateBands: {},
    blockedDays: [],
    activityLog: [],
    settings,
    nextClientId: 1,
    nextJobId: 1,
    nextInvoiceNum: 1001,
    savedAt: now,
  };
  const quotes = {quotes: [], nextQuoteNum: 1001, updatedAt: now};

  return {
    tenantId: tenantId || "",
    settings,
    data,
    quotes,
    /** What the operator still owes before a customer document may be issued.
     *  Recorded, not blocked on: the first-run guide asks for these in Settings
     *  where they can be checked against what prints on an invoice. */
    missing: built.missing.slice(),
    warnings: built.warnings.slice(),
  };
}

// ───────────────────────────────────────────────────────────────────────────
// RATE LIMITING — per warm instance, and honest about it.
//
// Cloud Run gives this project several instances (maxInstances is 5), so these
// are speed bumps multiplied by five, not a global quota. That is enough for
// the job: stopping a stuck retry loop or a scripted spray from burning Auth
// writes, Firestore writes and function minutes for free. It is the same
// mechanism `auth.js` uses for the password-reset endpoint, kept here so this
// module stays dependency-free.
// ───────────────────────────────────────────────────────────────────────────

const _signupHits = new Map();

/** @returns {boolean} true when the caller is OVER the limit. */
function signupRateLimited(key, max, now) {
  const t = typeof now === "number" ? now : Date.now();
  const k = String(key || "unknown");
  const hits = _signupHits.get(k) || [];
  while (hits.length && t - hits[0] > SIGNUP_RL_WINDOW_MS) hits.shift();
  if (hits.length >= max) { _signupHits.set(k, hits); return true; }
  hits.push(t);
  _signupHits.set(k, hits);
  if (_signupHits.size > 500) {
    for (const [kk, vv] of _signupHits) {
      if (!vv.length || t - vv[vv.length - 1] > SIGNUP_RL_WINDOW_MS) _signupHits.delete(kk);
    }
  }
  return false;
}

/** Test seam. */
function __resetSignupLimiter() { _signupHits.clear(); }

// ───────────────────────────────────────────────────────────────────────────
// THE ACT
// ───────────────────────────────────────────────────────────────────────────

/** Thrown by `create()` on every refusal. `status` and `code` reach the HTTP
 *  layer verbatim; `message` is what a human is asked to act on. */
class TenantCreateError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "TenantCreateError";
    this.status = status;
    this.code = code;
  }
}

/**
 * @param {{auth:object, db:object, logger?:object, now?:Function,
 *          randomBytes?:Function, projectId?:string, houseProject?:boolean,
 *          enabled?:boolean}} deps
 *   `auth` — shaped like `admin.auth()`: createUser, setCustomUserClaims,
 *            deleteUser.
 *   `db`   — shaped like `admin.firestore()`: collection().doc(),
 *            runTransaction().
 *   `houseProject` — defaults to `isHouseProject()`, which answers TRUE for an
 *            unknown project id. Injected only so a harness can prove both
 *            branches; nothing in production passes it.
 */
function makeTenantCreator(deps) {
  const d = deps || {};
  const auth = d.auth;
  const db = d.db;
  const log = d.logger || {info() {}, warn() {}, error() {}};
  const clock = typeof d.now === "function" ? d.now : () => new Date().toISOString();
  const msNow = typeof d.msNow === "function" ? d.msNow : () => Date.now();
  const projectId = d.projectId != null ? String(d.projectId) : resolveProjectId();
  const house = typeof d.houseProject === "boolean" ? d.houseProject : isHouseProject();
  const enabled = typeof d.enabled === "boolean" ? d.enabled : selfServeEnabled();

  const claimKey = DATA_PREFIX.replace(/\//g, "_");
  const claimRef = () => db.collection(SIGNUP_CLAIM_COLLECTION).doc(claimKey);
  const dataRef = () => db.collection(DATA_PREFIX).doc("data");
  const quotesRef = () => db.collection(DATA_PREFIX).doc("quotes");

  /**
   * THE GATE. Both halves answer the SAME code and the same sentence, so a
   * caller cannot use the response to learn which project this is.
   */
  function assertOpen() {
    if (house) {
      // Loudest line in this file. Reaching it means self-serve signup was
      // deployed onto the live business's project (or onto a runtime that
      // cannot say which project it is), and one request away from an owner
      // claim over the book that pays six people.
      log.error("createTenant REFUSED — this is the house project (or the project id is unknown). " +
        "Self-serve signup can never run here; it would mint an owner over the live business.",
      {projectId: projectId || "(unknown)"});
      throw new TenantCreateError(501, "not-enabled",
        "Self-serve signup is not available on this deployment.");
    }
    if (!enabled) {
      throw new TenantCreateError(501, "not-enabled",
        "Self-serve signup is not switched on for this deployment. " +
        "Set SELF_SERVE_SIGNUP=1 in the functions runtime to open it.");
    }
  }

  /**
   * Claim the one workspace this data root can hold.
   *
   * @returns {Promise<{mode:string, tenantId:string, claim:object|null}>}
   *   fresh    nothing existed — this attempt owns the claim
   *   retry    a previous attempt by this same address failed or died; roll
   *            forward on ITS tenantId, never a second one
   *   done     the same address already completed — answer 200 and stop
   *   inflight the same address is mid-flight on another instance right now
   *   taken    somebody else's workspace lives here
   */
  async function claimWorkspace(email, value, placement) {
    const ref = claimRef();
    const nowMs = msNow();
    const nowIso = clock();
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const existing = snap && snap.exists ? (snap.data() || {}) : null;

      if (existing && existing.state === "complete") {
        if (String(existing.email || "") === email) {
          return {mode: "done", tenantId: String(existing.tenantId || ""), claim: existing};
        }
        return {mode: "taken", tenantId: "", claim: existing};
      }
      if (existing && existing.state === "creating" && String(existing.email || "") === email) {
        const startedMs = Date.parse(String(existing.startedAt || "")) || 0;
        if (nowMs - startedMs < SIGNUP_STALE_CLAIM_MS) {
          return {mode: "inflight", tenantId: String(existing.tenantId || ""), claim: existing};
        }
      }
      // A `creating` claim held by a DIFFERENT address that has not gone stale
      // is somebody else mid-signup. Two operators cannot share a workspace.
      if (existing && existing.state === "creating" && String(existing.email || "") !== email) {
        const startedMs = Date.parse(String(existing.startedAt || "")) || 0;
        if (nowMs - startedMs < SIGNUP_STALE_CLAIM_MS) {
          return {mode: "taken", tenantId: "", claim: existing};
        }
      }

      // A FAILED attempt holds no reservation — it left nothing behind, by
      // construction (see rollback below), so anyone may take the workspace.
      // Its tenantId is reused when the SAME address returns, because an id
      // that has been recorded anywhere must never be minted twice.
      const mine = !!existing && String(existing.email || "") === email;
      const reuse = mine && TENANT_ID_RE.test(String(existing.tenantId || ""));
      const tenantId = reuse ? String(existing.tenantId) : mintTenantId({randomBytes: d.randomBytes});

      // THE BREADCRUMB THAT SURVIVES A KILLED INSTANCE.
      //
      // Rollback handles every failure this code can SEE. It cannot handle the
      // instance being killed between two awaits — and the worst place for that
      // is after the account exists and before its role claim is stamped, which
      // is precisely the claimless account that signs in to an empty app.
      // Carrying the uid forward turns that state from unrecoverable into a
      // roll-forward: the next attempt from the SAME address adopts the account
      // WE made for it and finishes the job.
      //
      // It is deliberately narrow. Adoption requires a uid this flow recorded
      // itself, so an account that merely happens to share the address is never
      // adopted — that case is 409 `email-taken`, untouched, as it must be.
      const record = {
        tenantId,
        email,
        state: "creating",
        placement,
        trade: value.trade,
        businessName: value.businessName,
        uid: mine ? String(existing.uid || "") : "",
        startedAt: nowIso,
        attempts: Number(existing && existing.attempts) > 0 ? Number(existing.attempts) + 1 : 1,
        completedAt: null,
        failedAt: null,
        lastError: "",
      };
      if (existing) tx.set(ref, record, {merge: true});
      else tx.create(ref, record);
      return {mode: existing ? "retry" : "fresh", tenantId, claim: record};
    });
  }

  /**
   * Mark the claim failed, so the next attempt may roll forward. Best effort:
   * a claim we cannot update must not turn a clean refusal into a 500.
   *
   * `clearUid` is not a detail. The breadcrumb says "an account exists, adopt
   * it"; once that account has actually been deleted, leaving the breadcrumb
   * behind would send every future attempt to `updateUser` on a uid that is
   * gone — a signup that can never succeed again. It is cleared exactly when
   * the deletion is CONFIRMED, and kept when it is not, which is the same fact
   * read in both directions.
   */
  async function failClaim(reason, opts) {
    const patch = {
      state: "failed",
      failedAt: clock(),
      lastError: String(reason || "").slice(0, 300),
    };
    if (opts && opts.clearUid) patch.uid = "";
    try {
      await claimRef().set(patch, {merge: true});
    } catch (e) {
      log.error("createTenant: could not mark the claim failed", {error: e && e.message});
    }
  }

  /** Delete an account we created and could not finish setting up. Returns
   *  false when the account is still there — the one state a human must know
   *  about, because a claimless account is exactly what gate 3.4 exists to
   *  prevent. */
  async function rollbackUser(uid) {
    try { await auth.deleteUser(uid); return true; } catch (e) {
      log.error("createTenant: ROLLBACK FAILED — an account exists with no workspace", {
        uid, error: e && e.message,
      });
      return false;
    }
  }

  /**
   * Create the account, the claim, the workspace — or leave nothing behind.
   *
   * @param {object} body   the raw request body
   * @param {{ip?:string, origin?:string, userAgent?:string}} [meta]
   * @returns {Promise<{status:number, body:object}>} on success (including an
   *   idempotent replay). EVERY OTHER OUTCOME THROWS `TenantCreateError`, which
   *   carries `status` and `code` for the HTTP layer to return verbatim — there
   *   is no refusal path that resolves. `functions/index.js` relies on that:
   *   anything reaching its catch without a `status` is an unexpected failure
   *   and becomes a generic 500 rather than a leaked driver message.
   */
  async function create(body, meta) {
    const m = plainObject(meta) || {};
    assertOpen();

    const ip = String(m.ip || "").slice(0, 64) || "unknown";
    if (signupRateLimited("ip:" + ip, SIGNUP_RL_MAX_PER_IP, msNow()) ||
        signupRateLimited("all", SIGNUP_RL_MAX_PER_INSTANCE, msNow())) {
      log.warn("createTenant: rate limited", {ip});
      throw new TenantCreateError(429, "rate-limit",
        "Too many signup attempts from this connection. Nothing was created.");
    }

    const parsed = parseSignupRequest(body);
    if (!parsed.ok) throw new TenantCreateError(parsed.status, parsed.error, parsed.message);
    const value = parsed.value;

    const placement = newSignupPlacement({
      projectId,
      dataPrefix: DATA_PREFIX,
      appOrigin: m.origin || "",
    });

    // ── 1. THE CLAIM, before the first side effect. ────────────────────────
    // A FAILURE HERE IS THE CHEAPEST ONE THERE IS and it must still arrive as a
    // named refusal. This transaction is the first thing that touches anything,
    // so if it does not commit, nothing exists: no account, no workspace, no
    // claim. Left unwrapped, a Firestore outage or a contention abort escaped
    // this function as a raw `Error` with no `status` and no `code` — the HTTP
    // layer would have had to guess a status for it, and a raw driver message
    // ("5 NOT_FOUND: no entity to update") is not a sentence anyone can act on.
    let claimed;
    try {
      claimed = await claimWorkspace(value.email, value, placement);
    } catch (e) {
      log.error("createTenant: could not reserve the workspace", {error: e && e.message});
      throw new TenantCreateError(500, "server",
        "Could not reserve this workspace. Nothing was created — try again in a moment.");
    }
    if (claimed.mode === "done") {
      // A replay of a request that already succeeded — the client's 200 was
      // lost, not the workspace. Say yes; they hold the credentials that work.
      log.info("createTenant: replay of a completed signup", {tenantId: claimed.tenantId});
      return {status: 200, body: {ok: true, tenantId: claimed.tenantId, idempotent: true}};
    }
    if (claimed.mode === "taken") {
      throw new TenantCreateError(409, "workspace-exists",
        "This deployment already belongs to a business. Sign in instead, or ask " +
        "whoever set this up for a workspace of your own.");
    }
    if (claimed.mode === "inflight") {
      throw new TenantCreateError(409, "in-progress",
        "That signup is already being processed. Give it a few seconds, then sign " +
        "in with the email and password you just chose.");
    }
    const tenantId = claimed.tenantId;

    // ── 2. IS THE WORKSPACE ALREADY THERE? ────────────────────────────────
    // Cheap read before anything is created, so the commonest wrong-project
    // mistake costs no Auth account. The transaction in step 5 re-checks it
    // atomically; this one exists to make the refusal clean.
    //
    // The exception is a crash between step 5 and step 6: the document is ours
    // (it carries our tenant marker) and the claim never got stamped complete.
    // That is a roll-forward, not a refusal.
    let workspaceIsOurs = false;
    try {
      const snap = await dataRef().get();
      if (snap && snap.exists) {
        const marker = tenantMarker((snap.data() || {}).settings);
        if (marker && marker === tenantId) workspaceIsOurs = true;
        else {
          await failClaim("a workspace already exists at " + DATA_PREFIX + "/data");
          throw new TenantCreateError(409, "workspace-exists",
            "This deployment already holds a business's data. Nothing was created.");
        }
      }
    } catch (e) {
      if (e instanceof TenantCreateError) throw e;
      await failClaim("workspace pre-check failed: " + (e && e.message));
      log.error("createTenant: workspace pre-check failed", {error: e && e.message});
      throw new TenantCreateError(500, "server",
        "Could not read this workspace. Nothing was created — try again in a moment.");
    }

    // ── 3. THE ACCOUNT. ───────────────────────────────────────────────────
    // An earlier attempt by this same address may have already made it — see
    // the breadcrumb note in claimWorkspace(). Adopting it is the ONLY way an
    // account this function did not just create is ever touched.
    const priorUid = String((claimed.claim && claimed.claim.uid) || "");
    let uid = "";
    let adopted = false;
    if (priorUid) {
      uid = priorUid;
      adopted = true;
      log.warn("createTenant: resuming an interrupted signup", {uid, tenantId});
      try {
        // The password from THIS attempt wins. The account has no workspace and
        // has never been able to do anything, so there is nothing to protect by
        // keeping a password the operator may have typed differently — and a
        // workspace they cannot sign in to is the same as no workspace.
        await auth.updateUser(uid, {password: value.password});
      } catch (e) {
        log.error("createTenant: could not re-apply the password on resume", {
          uid, error: e && e.message,
        });
        // Left in `creating`, deliberately: the account and the claim are both
        // still adoptable, so the next attempt resumes rather than starting a
        // second tenant.
        throw new TenantCreateError(500, "server",
          "An earlier signup on this email was interrupted and its password could not " +
          "be updated. Try again in a moment — nothing has been lost.");
      }
    } else {
      try {
        const created = await auth.createUser({
          email: value.email,
          password: value.password,
          displayName: value.businessName,
          // A real, deliverable address nobody has clicked a link on. Marking
          // it verified would be a lie, and the password-reset path depends on
          // it being honest.
          emailVerified: false,
        });
        uid = String(created && created.uid || "");
        if (!uid) throw new Error("createUser returned no uid");
      } catch (e) {
        const code = String((e && e.code) || "");
        if (code === "auth/email-already-exists") {
          // Their account, untouched — not adopted, not re-passworded, not
          // deleted. The claim is released so the address can finish its own
          // signup later, or somebody else can take the workspace.
          await failClaim("email already has an account");
          throw new TenantCreateError(409, "email-taken",
            "There is already an account on that email.");
        }
        await failClaim("createUser failed: " + (e && e.message));
        log.error("createTenant: createUser failed", {error: e && e.message, code});
        throw new TenantCreateError(500, "server",
          "The account could not be created. Nothing was created — try again in a moment.");
      }
      // RECORD IT BEFORE DOING ANYTHING ELSE WITH IT. A killed instance after
      // this line is resumable; before it, the account would be orphaned.
      try {
        await claimRef().set({uid}, {merge: true});
      } catch (e) {
        log.error("createTenant: could not record the new uid on the claim — an " +
          "interrupted signup from here would orphan the account", {uid, error: e && e.message});
      }
    }

    // ── 4. THE ROLE CLAIM. ────────────────────────────────────────────────
    // LAW: better no account than a claimless one. An account with no role
    // signs in successfully and is denied every read and every write.
    try {
      await auth.setCustomUserClaims(uid, {role: SIGNUP_OWNER_ROLE});
    } catch (e) {
      const removed = await rollbackUser(uid);
      await failClaim("setCustomUserClaims failed: " + (e && e.message), {clearUid: removed});
      if (!removed) {
        throw new TenantCreateError(500, "server",
          "The account was created but its role could not be set, and it could not be " +
          "removed. Delete uid " + uid + " in the Firebase console before anyone signs " +
          "in with it.");
      }
      throw new TenantCreateError(500, "server",
        "The account's role could not be set, so it was rolled back. Nothing was created.");
    }

    // ── 5. THE WORKSPACE — one transaction, both documents or neither. ────
    const workspace = newTenantWorkspace({
      tenantId,
      trade: value.trade,
      businessName: value.businessName,
      phone: value.phone,
      now: clock(),
    });
    if (!workspaceIsOurs) {
      try {
        await db.runTransaction(async (tx) => {
          const dRef = dataRef();
          const qRef = quotesRef();
          const dSnap = await tx.get(dRef);
          const qSnap = await tx.get(qRef);
          if (dSnap && dSnap.exists) {
            throw new TenantCreateError(409, "workspace-exists",
              "This deployment already holds a business's data. Nothing was created.");
          }
          tx.create(dRef, workspace.data);
          // A quotes document can legitimately pre-exist (the legacy app wrote
          // one); it is never overwritten, because it may hold a link a
          // customer is holding.
          if (!(qSnap && qSnap.exists)) tx.create(qRef, workspace.quotes);
        });
      } catch (e) {
        const removed = await rollbackUser(uid);
        await failClaim("workspace write failed: " + (e && e.message), {clearUid: removed});
        if (e instanceof TenantCreateError) {
          throw removed ? e : new TenantCreateError(500, "server",
            e.message + " The account that was created could not be removed — delete uid " +
            uid + " in the Firebase console.");
        }
        log.error("createTenant: workspace write failed", {error: e && e.message, tenantId});
        throw new TenantCreateError(500, "server",
          removed
            ? "The workspace could not be written, so the account was rolled back. Nothing was created."
            : "The workspace could not be written AND the account could not be removed. " +
              "Delete uid " + uid + " in the Firebase console before anyone signs in with it.");
      }
    }

    // ── 6. THE DIRECTORY ROW. Best effort, and loud when it fails. ────────
    // The role claim — the security-relevant artefact — is already stamped, so
    // a directory failure must not roll back a good signup. What it costs is
    // `provisionUser {action:"repair"}`'s ability to restore that claim if it
    // is ever dropped, which is worth a log line at error level.
    try {
      await db.collection(SIGNUP_DIRECTORY_COLLECTION).doc(uid).set({
        uid,
        username: value.email,
        email: value.email,
        role: SIGNUP_OWNER_ROLE,
        displayName: value.businessName,
        disabled: false,
        createdAt: clock(),
        provisionedBy: "createTenant",
        tenantId,
      }, {merge: true});
    } catch (e) {
      log.error("createTenant: directory write failed — the claim IS set, but repair " +
        "will not know it", {uid, error: e && e.message});
    }

    // ── 6b. THE REGISTRY ROW. ─────────────────────────────────────────────
    // A TENANT THAT PROVISIONS AND DOES NOT APPEAR IN THE CONSOLE IS THE
    // FAILURE THE WHOLE CONTROL PLANE EXISTS TO PREVENT, and it had already
    // happened once — `t_788sewzc5e` was minted, signed in, and invisible.
    //
    // Everything this row needs is already in hand: the id was minted in step
    // 1, the trade and business name were parsed, the placement was computed
    // before the claim, and `workspace.missing` is the identity list this
    // function ALREADY returns to the client and already logs. Nothing is
    // fetched and nothing is invented.
    //
    // BEST EFFORT, and it is deliberately the same posture as the directory
    // row above. The account, its role claim and the workspace are real and
    // correct by now; a console that could not be told is a repairable
    // omission, and rolling back a working business to fix it would not be.
    //
    // WHAT AN OPERATOR SEES IF THIS LINE FAILS: nothing — which is exactly
    // why the failure is logged at error level with the tenantId in it. The
    // repair is one write, and the log line is the only thing that will ever
    // say it is needed.
    let registryState = "skipped";
    try {
      const row = registryRowFor({
        tenantId,
        businessName: value.businessName,
        trade: value.trade,
        ownerEmail: value.email,
        placement,
        // THE HONEST PART. Nine unset fields on a brand-new workspace is the
        // normal state, not an error — but a console that renders that tenant
        // as complete is lying, and the operator's first support call starts
        // from a screen that already told them the wrong thing.
        identityGaps: workspace.missing,
        now: clock(),
      });
      registryState = await writeRegistryRow(db, row, log);
    } catch (e) {
      // `registryRowFor` throws only on the no-PII assertion, and that is a
      // BUG IN THIS FILE rather than a bad request — some field grew a
      // free-form string. Loud, and it still does not roll the signup back.
      registryState = "refused";
      log.error("createTenant: the registry row was refused by the no-PII check — " +
        "a field in the row carries free text. The workspace IS created; the console " +
        "will not show this tenant until the row is repaired.", {
        tenantId, error: e && e.message,
      });
    }

    // ── 7. COMPLETE THE CLAIM. ────────────────────────────────────────────
    // Last, deliberately: until this lands, a retry re-runs the steps above and
    // finds each one already done. Stamped first, a crash before the workspace
    // write would leave a claim nothing can roll forward.
    try {
      await claimRef().set({
        state: "complete",
        uid,
        completedAt: clock(),
        failedAt: null,
        lastError: "",
        missingIdentity: workspace.missing,
      }, {merge: true});
    } catch (e) {
      // The workspace and the account are real and correct. Only the record of
      // it failed, and the next replay would answer from `creating` rather than
      // from `complete` — which re-runs steps that are all no-ops now.
      log.error("createTenant: claim could not be completed — the workspace IS created", {
        tenantId, uid, error: e && e.message,
      });
    }

    log.warn("createTenant: workspace created", {
      tenantId, uid, trade: value.trade, projectId: projectId || "(unknown)",
      // What the operator still owes, and anything they supplied that could not
      // be stored. Both are the answer to "why is their invoice blocked" on a
      // support call, and neither is worth a second log statement.
      missingIdentity: workspace.missing.join(","),
      warnings: workspace.warnings.length ? workspace.warnings.join(" | ") : "",
      // 'created' | 'exists' | 'failed' | 'refused'. Anything but the first
      // two means this tenant is invisible to the operator console.
      registry: registryState,
    });
    return {
      status: 200,
      body: {
        ok: true,
        tenantId,
        // What the operator still owes before a customer document may be
        // issued. The client does not render it; it is here so a support call
        // or a log line can answer "why is their invoice blocked".
        missingIdentity: workspace.missing,
      },
    };
  }

  return {create, claimWorkspace, newSignupPlacement};
}

/** The server-side switch. Only the literal "1" is on — the same strictness
 *  `onboardingFlags.js` applies to its build-time twin, and for the same
 *  reason: a flag that turns itself on for a typo is not a flag, and what is
 *  behind this one is the ability to mint an account. */
function selfServeEnabled() {
  try { return String(process.env.SELF_SERVE_SIGNUP || "").trim() === "1"; }
  catch (e) { return false; }
}

/** Test seam — drops both caches so a harness can re-resolve. */
function __resetTenantCaches() {
  _profile = null; _profileAt = 0; _inflight = null; _originsCache = null;
  _signupHits.clear();
}

// ═══════════════════════════════════════════════════════════════════════════
// PART 6 — THE REGISTRY ROW, AND THE PUSH THAT KEEPS IT HONEST
// ═══════════════════════════════════════════════════════════════════════════
//
// PART 5 mints a tenant. Until this part landed, that was where the story
// ended: `t_788sewzc5e` (Northshore Exterior Care) was provisioned, a
// workspace was written, an owner signed in — and the operator console showed
// nothing, because nothing ever wrote a registry row. A tenant that provisions
// and does not appear in the console is the exact failure the whole control
// plane exists to prevent, and it had already happened once before anyone
// noticed, which is the argument for doing it here rather than in a later
// wave.
//
// ─── TWO CHANNELS, AND THEY ARE NOT INTERCHANGEABLE ───────────────────────
//
//   THE ROW (this file, at provisioning) carries the OPERATOR-WRITTEN half:
//   who they are, what they pay, where their data sits, what identity they
//   still owe. Written once, by the code that minted the id, in the same
//   request that created the workspace.
//
//   THE REPORT (the emitter below, hourly) carries the RECEIVER-WRITTEN half:
//   health, usage, errors, flags. Numbers only. `functions/controlPlane.js`
//   PART 6's `INGEST_WRITABLE` refuses `identity`, `contacts`, `plan`,
//   `billing`, `placement` and `provisioning` from this channel — so a fully
//   compromised tenant project can lie about its own numbers and cannot touch
//   a single fact about who it is or what it is charged.
//
// Trying to send the row over the report channel would require widening that
// allowlist, which is the one thing it must never do. They are separate on
// purpose.
//
// ─── WHY PUSH, AND NOT A CONTROL-PLANE READ ───────────────────────────────
// The obvious alternative — give the control plane a service account with
// Firestore read across every tenant project and pull — is the wrong answer
// and it is worth writing down why, because it is cheaper to build and it
// will be proposed again.
//
// It would mean a standing, always-on, all-tenant read path into every
// customer's book, held by one identity. The consent screen in
// `v2/src/lib/supportAccess.svelte.js` and the time-boxed grants in
// `functions/support.js` would become theatre performed over an access path
// that already exists and never expires. And one compromise of that identity
// is not one tenant, it is EVERY tenant's customer list, at once, silently.
//
// So the tenant pushes. The control plane holds NO IAM role in any tenant
// project (`docs/control-plane.md` §4.2), and the only way it ever reads a
// tenant's actual data is a consented, revocable, logged support grant.
//
// ─── THE AUTHENTICATION, IN ONE PARAGRAPH ─────────────────────────────────
// The emitter asks the GCE metadata server for a Google-signed OIDC identity
// token whose `aud` is the receiver's URL. Google signs it; the tenant's
// runtime cannot forge it; the receiver verifies the signature and reads the
// `email` claim. That verified email is matched against
// `report.serviceAccountEmail` on the registry row — a LOOKUP, never a
// comparison of project ids — which is what makes the whole channel work
// identically whether a tenant is its own project or a path prefix in a
// shared one. There is no shared secret to rotate and nothing to leak.

/** The registry collection, keyed by minted tenantId. Never by project id —
 *  see `functions/controlPlane.js` PART 2: an id derived from where the data
 *  sits cannot survive the move to shared infrastructure, and that move loses
 *  health history, usage trend and the access audit log if the key moves with
 *  it. */
const REGISTRY_COLLECTION = "tenants";

/**
 * WHERE THIS ROW LANDS TODAY, SAID PLAINLY RATHER THAN IMPLIED.
 *
 * It is written into the tenant's OWN project, because that is the only
 * database this function holds a credential for and it must stay that way. The
 * console reads it directly while the console and the tenant share a project,
 * which is the arrangement on `crewdocket` right now and is why Sam can see
 * Northshore at all.
 *
 * When `crewdocket-control` exists (open question 1 — the Firestore region is
 * immutable after creation, so it is Sam's call), this row is copied up by an
 * OPERATOR-authenticated provisioning action, never by the tenant. The tenant
 * writing its own `plan` and `billing` into the control plane is the same
 * mistake as widening `INGEST_WRITABLE`, arriving by a different road.
 *
 * `firestore.rules` must keep `tenants/**` default-deny for every client, the
 * same posture as `tenantSignups` and `staffAccounts` — it is written by this
 * function with Admin credentials and read by nothing in the product.
 */
// ───────────────────────────────────────────────────────────────────────────
// WHY NOTHING HERE PULLS IN controlPlane.js, HAVING BRIEFLY DONE SO
//
// It is the tidier code and it is the wrong code, and `reachability.test.cjs`
// caught it within the hour. `functions/index.js` pulls this module in on
// every live money path, so an edge from here — even a lazy one inside a
// function body — puts the RECEIVER's source in the tenant project's deploy
// bundle. `controlPlane.js`'s own header is unambiguous: "deploying this file
// into the TENANT project's functions would be a mistake: the receiver must
// not run inside a tenant." A module that is present but unmounted is one
// `exports.` line away from mounted, by somebody who reads the file list and
// not the header.
//
// NOTE FOR THE NEXT EDITOR: that guard is a TEXT-LEVEL walk and it counts a
// specifier inside a comment as a real edge. That is deliberate and it is
// right — the cheapest way to reintroduce this mistake is to paste the line
// back in "just as documentation". So do not write the specifier out in prose
// anywhere in this file, including here.
//
// So the row is built HERE, from an explicit field list, exactly the way
// `mintTenantId` is duplicated above and for the same stated reason. The
// duplication is not trusted:
//
//   · `v2/src/lib/ops/contract.test.mjs` §6 builds a row with this function
//     and runs `controlPlane.assertRegistryRowIsClean()` over it — the real
//     assertion, against the real allowlist, on the real output.
//   · `identityGapDrift()` below is checked against `IDENTITY_GAP_KEYS` by
//     the same suite.
//
// A test may require both modules; a deploy may not.
// ───────────────────────────────────────────────────────────────────────────

/** The blocks the RECEIVER writes. Created empty here — every leaf `null`,
 *  never `0` — because a brand-new tenant has reported nothing and a console
 *  that renders that as zeros is claiming an idle business where there is
 *  actually a silent one. `controlPlane.js` `blankBlock()` is the twin. */
const REGISTRY_REPORT_BLOCKS = Object.freeze({
  health: Object.freeze([
    "lastWriteAt", "lastWriteByRole", "lastOwnerWriteAt", "docBytes", "docPct",
    "jobsOpen", "jobsDone7d", "invoicesUnpaid", "arCents", "arOver45Cents",
    "revenue30dCents", "clientsTotal", "seatsActive7d", "convosAnswered7d",
    "convosAnswered28d", "stagedSendOldestHours", "photosAttachedPct7d",
    "quotesSent7d", "quotesAccepted7d", "firstInvoiceAt", "secondPaidInvoiceAt",
  ]),
  usage: Object.freeze([
    "smsOut30d", "smsIn30d", "smsBlocked30d", "aiCalls30d", "aiInputTokens30d",
    "aiOutputTokens30d", "aiCostMicros30d", "storageBytes", "fnInvocations30d",
    "invoicesIssued30d", "activeClients30d", "meterCoverage",
  ]),
  errors: Object.freeze(["count24h", "topCode", "topFingerprint", "wipeGuardTrips7d"]),
  flags: Object.freeze(["a2pState", "stripeState", "smsEnabled", "aiEnabled", "exportProven"]),
});

/** The provisioning checklist. Twin of `CHECKLIST_KEYS` in controlPlane.js. */
const REGISTRY_CHECKLIST_KEYS = Object.freeze([
  "region", "twilioAccount", "a2pBrand", "a2pCampaign",
  "stripeKeys", "dpaSigned", "exportProven", "restoreDrill",
]);

const CONTRACT_VERSION = "TenantReport@1";

/** Crockford-ish short code, from the business name. Twin of `shortCodeFrom`. */
function registryShortCode(name) {
  const letters = String(name || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return letters.slice(0, 4) || "----";
}

function blankReportBlock(block) {
  const out = {};
  for (const f of REGISTRY_REPORT_BLOCKS[block]) out[f] = null;
  return out;
}

function registryRowFor(input) {
  const i = plainObject(input) || {};
  const now = coerceText(i.now, 40) || new Date().toISOString();
  const businessName = coerceText(i.businessName, 120);
  const ownerEmail = coerceEmailish(i.ownerEmail) || "";

  const checklist = {};
  for (const k of REGISTRY_CHECKLIST_KEYS) checklist[k] = false;

  const row = {
    tenantId: String(i.tenantId || ""),
    schema: 1,

    // ── the identity half. THE ONLY PERSONAL INFORMATION THE REGISTRY HOLDS
    // is the OPERATOR's — Sam's customer, a person he has a signed commercial
    // relationship with. It is never their customers'. Nothing on this row is
    // read from `cwc/data`, so there is no path by which a client record could
    // reach it.
    identity: {
      businessName,
      legalName: "",
      trade: coerceText(i.trade, 60),
      ownerName: "",
      timezone: coerceText(i.timezone, 60) || "America/Toronto",
      createdAt: now,
      shortCode: registryShortCode(businessName),
    },
    contacts: {
      ownerEmail,
      ownerPhoneE164: coercePhoneE164(i.ownerPhoneE164) || "",
      billingEmail: ownerEmail,
      secondSeatEmail: null,
    },
    plan: {
      tier: "founding", priceCents: 8900, currency: "CAD", seats: "unlimited",
      lockedPrice: true, startedAt: now, term: "monthly",
    },
    trial: {state: "none", endsAt: null, extendedBy: [], reason: null},
    promo: null,
    billing: {
      state: "trialing", stripeCustomerId: null, lastInvoiceAt: null,
      lastPaidAt: null, pastDueSince: null, mrrCents: 0, lifetimeCents: 0,
    },
    provisioning: {
      checklist,
      blockedOn: [],
      identityGaps: dedupeIdentityGaps(i.identityGaps),
    },
    placement: newSignupPlacement(i.placement),

    // ── the reporting identity. `serviceAccountEmail` is the WHOLE
    // authentication story for ingest and it is filled at deploy time, not
    // here: this function does not know which service account will end up
    // running the emitter, and guessing would hand the wrong identity a
    // permanent write on this row.
    report: {
      serviceAccountEmail: null,
      contractVersion: CONTRACT_VERSION,
      lastReportAt: null,
      lastSentAtMs: null,
      buildId: null,
      misses: 0,
      acceptedSentAts: [],
    },

    health: blankReportBlock("health"),
    usage: blankReportBlock("usage"),
    errors: blankReportBlock("errors"),
    flags: blankReportBlock("flags"),
  };

  // THE INVARIANT, ENFORCED ON THE WRITE — and enforced as a SHAPE check,
  // which is the form that catches the accident that actually happens.
  //
  // The failure: a provisioning path catches an exception and, being helpful,
  // stamps `provisioning.lastError` with `e.message`. That message reads
  // `Cannot read properties of undefined at client 4165 Osler Bluff Rd, Blair
  // Weston` — thrown while formatting a customer's address — and it is now in
  // a control-plane document, forever, in a field nobody will ever look at.
  // Nobody meant to do it and nobody would find it.
  //
  // A content heuristic cannot catch that (the string looks like prose, and so
  // does a legitimate business name). An UNEXPECTED PATH can, and this row has
  // a fixed one. So: any key this constructor did not put here is refused, and
  // the row is not written.
  assertRegistryShape(row);
  return row;
}

/** Field names only, from the closed vocabulary, deduped and sorted. An
 *  invented key is DROPPED rather than stored — an emitter does not get to
 *  widen the vocabulary, and a key is the one part of this that lands in an
 *  index. */
function dedupeIdentityGaps(list) {
  if (!Array.isArray(list)) return [];
  const known = new Set(TENANT_INTAKE_KEYS);
  return [...new Set(list.filter((k) => typeof k === "string" && known.has(k)))].sort();
}

/** The exact shape `registryRowFor` produces, as paths. Anything else throws. */
const REGISTRY_ROW_SHAPE = Object.freeze({
  "": ["tenantId", "schema", "identity", "contacts", "plan", "trial", "promo",
    "billing", "provisioning", "placement", "report", "health", "usage", "errors", "flags"],
  identity: ["businessName", "legalName", "trade", "ownerName", "timezone", "createdAt", "shortCode"],
  contacts: ["ownerEmail", "ownerPhoneE164", "billingEmail", "secondSeatEmail"],
  plan: ["tier", "priceCents", "currency", "seats", "lockedPrice", "startedAt", "term"],
  trial: ["state", "endsAt", "extendedBy", "reason"],
  billing: ["state", "stripeCustomerId", "lastInvoiceAt", "lastPaidAt", "pastDueSince", "mrrCents", "lifetimeCents"],
  provisioning: ["checklist", "blockedOn", "identityGaps"],
  "provisioning.checklist": REGISTRY_CHECKLIST_KEYS,
  placement: ["mode", "projectId", "dataPrefix", "region", "appOrigin"],
  report: ["serviceAccountEmail", "contractVersion", "lastReportAt", "lastSentAtMs",
    "buildId", "misses", "acceptedSentAts"],
  health: REGISTRY_REPORT_BLOCKS.health,
  usage: REGISTRY_REPORT_BLOCKS.usage,
  errors: REGISTRY_REPORT_BLOCKS.errors,
  flags: REGISTRY_REPORT_BLOCKS.flags,
});

function assertRegistryShape(row) {
  for (const [prefix, allowed] of Object.entries(REGISTRY_ROW_SHAPE)) {
    const node = prefix === "" ? row : prefix.split(".").reduce((o, k) => (o || {})[k], row);
    if (!node || typeof node !== "object") continue;
    const set = new Set(allowed);
    for (const k of Object.keys(node)) {
      if (!set.has(k)) {
        // The KEY, never the value — logging the value would put the leak in a
        // second place, which is the mistake this whole check exists to stop.
        throw new Error(
          "tenant: refused a registry row — unexpected field `" +
          (prefix ? prefix + "." : "") + k + "`. The control plane holds numbers, " +
          "timestamps and closed enums only; nothing may be added to this row " +
          "without a home in REGISTRY_ROW_SHAPE.");
      }
    }
  }
  return true;
}

/** The intake keys this module can produce, checked against the registry's own
 *  closed vocabulary BY THE TEST rather than by a require — see the note above
 *  `registryRowFor`. A key added to `TENANT_INTAKE` with no home in
 *  `controlPlane.IDENTITY_GAP_KEYS` would be silently dropped from every
 *  registry row, so the drift is reported rather than absorbed.
 *
 *  @param {string[]} registryKeys  `controlPlane.IDENTITY_GAP_KEYS`, passed in
 */
function identityGapDrift(registryKeys) {
  const known = new Set(Array.isArray(registryKeys) ? registryKeys : []);
  return TENANT_INTAKE_KEYS.filter((k) => !known.has(k));
}

/**
 * Write the row. BEST EFFORT AND LOUD, exactly like the directory row in step
 * 6 of `create()` and for the same reason: the account, its claim and the
 * workspace are already real and correct at this point, and rolling a good
 * signup back because a console could not be told would be trading a working
 * business for a tidy database.
 *
 * `create()` rather than `set()`: a row that already exists belongs to an
 * earlier attempt on this same tenantId and holds fields — a plan change, a
 * support note, a billing state — that this function does not know about and
 * must not flatten. An ALREADY_EXISTS is success.
 *
 * @returns {Promise<'created'|'exists'|'failed'>}
 */
async function writeRegistryRow(db, row, log) {
  const l = log || {info() {}, warn() {}, error() {}};
  try {
    await db.collection(REGISTRY_COLLECTION).doc(row.tenantId).create(row);
    return "created";
  } catch (e) {
    const code = String((e && e.code) || "");
    // 6 / ALREADY_EXISTS across the two driver vintages.
    if (code === "6" || code === "already-exists" || /already exists/i.test(String(e && e.message))) {
      l.info("createTenant: registry row already present", {tenantId: row.tenantId});
      return "exists";
    }
    // The message is logged, not stored. Cloud Logging is inside the tenant's
    // own project where their data already lives; the registry is not.
    l.error("createTenant: the registry row could not be written — this tenant will " +
      "not appear in the operator console until it is repaired", {
      tenantId: row.tenantId, error: e && e.message,
    });
    return "failed";
  }
}

// ───────────────────────────────────────────────────────────────────────────
// THE EMITTER (CP-2)
// ───────────────────────────────────────────────────────────────────────────

/** The receiver's address. Unset — every deployment today — means the emitter
 *  does not run and says so once, which is the correct behaviour: a tenant
 *  that has never reported renders as `never` in the console, in `--negative`,
 *  sorted to the top. Silence is visible. */
function controlPlaneUrl() {
  try { return String(process.env.CONTROL_PLANE_URL || "").trim(); } catch (e) { return ""; }
}

/** The `aud` the receiver requires. Defaults to the URL itself, which is what
 *  a Cloud Run / Cloud Functions receiver verifies against. */
function controlPlaneAudience() {
  try {
    const explicit = String(process.env.CONTROL_PLANE_AUDIENCE || "").trim();
    return explicit || controlPlaneUrl();
  } catch (e) { return controlPlaneUrl(); }
}

const METADATA_IDENTITY_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

/**
 * A Google-signed OIDC identity token for `audience`.
 *
 * `format=full` so the token carries the service account's `email` claim —
 * which is the entire identity assertion on the far side. Without it the
 * receiver gets a numeric subject and has nothing to match against
 * `report.serviceAccountEmail`.
 *
 * Injected `fetchImpl` so `tenant-create.test.cjs` can drive the whole emitter
 * with plain objects and no metadata server. Node 22's global fetch is the
 * default; there is no dependency to add.
 */
async function metadataIdToken(opts) {
  const o = plainObject(opts) || {};
  const audience = String(o.audience || "");
  if (!audience) throw new Error("metadataIdToken: no audience");
  const f = typeof o.fetchImpl === "function" ? o.fetchImpl : (typeof fetch === "function" ? fetch : null);
  if (!f) throw new Error("metadataIdToken: no fetch available");
  const url = METADATA_IDENTITY_URL + "?audience=" + encodeURIComponent(audience) + "&format=full";
  const res = await f(url, {headers: {"Metadata-Flavor": "Google"}});
  if (!res || !res.ok) throw new Error("metadataIdToken: metadata server said " + (res && res.status));
  const token = String(await res.text()).trim();
  if (!token || token.split(".").length !== 3) throw new Error("metadataIdToken: not a JWT");
  return token;
}

/**
 * Build a `TenantReport@1` body and CHECK IT AGAINST THE RECEIVER'S OWN
 * VALIDATOR before it leaves the building.
 *
 * That self-check is the point. The receiver DROPS unknown keys silently — it
 * has to, or a schema change would break every older emitter — so an emitter
 * that drifts loses fields without an error anywhere. Running the real
 * `validateReport()` locally turns that into a log line in the tenant's own
 * project naming the exact paths, before a single blank appears on a console
 * screen that nobody can explain.
 *
 * @param {{tenantId:string, now?:number, health?:object, usage?:object,
 *          errors?:object, flags?:object, buildId?:string}} input
 * @returns {{body:object, dropped:string[], clamped:string[], ok:boolean}}
 */
function buildTenantReport(input) {
  const i = plainObject(input) || {};
  const now = Number.isFinite(i.now) ? i.now : Date.now();

  const body = {
    v: 1,
    tenantId: String(i.tenantId || ""),
    sentAt: now,
    contractVersion: CONTRACT_VERSION,
    health: plainObject(i.health) || {},
    usage: plainObject(i.usage) || {},
    errors: plainObject(i.errors) || {},
    flags: plainObject(i.flags) || {},
  };
  if (i.buildId) body.buildId = String(i.buildId);

  // THE SELF-CHECK IS INJECTED, NOT REQUIRED. `controlPlane.validateReport`
  // is the real validator and running it here would catch a drifted emitter
  // in the tenant's own logs before a single unexplained blank reached a
  // console screen — but requiring that module puts the RECEIVER in this
  // deploy bundle, which is the one thing its header forbids. So the caller
  // supplies it: the control-plane project's own harness and
  // `v2/src/lib/ops/contract.test.mjs` pass the real function, and production
  // runs without it and reports only what it can prove.
  //
  // WITHOUT A VALIDATOR THIS FUNCTION DOES NOT PRETEND TO HAVE CHECKED. It
  // returns `checked: false`, and the emitter logs that once rather than
  // logging a clean bill of health it did not earn.
  const validate = typeof i.validate === "function" ? i.validate : null;
  if (!validate) {
    return {body, ok: true, checked: false, dropped: [], clamped: []};
  }
  const res = validate({body, tenantId: body.tenantId, now}) || {};
  return {
    body,
    ok: !!res.ok,
    checked: true,
    dropped: Array.isArray(res.dropped) ? res.dropped : [],
    clamped: Array.isArray(res.clamped) ? res.clamped : [],
  };
}

/**
 * The scheduled push. `functions/index.js` owns the trigger and the socket;
 * this owns the decision, so it is drivable from a test with no network.
 *
 * @param {{fetchImpl?:Function, logger?:object, now?:()=>number,
 *          url?:string, audience?:string}} deps
 */
function makeReportEmitter(deps) {
  const d = plainObject(deps) || {};
  const log = d.logger || {info() {}, warn() {}, error() {}};
  const nowMs = typeof d.now === "function" ? d.now : () => Date.now();
  const f = typeof d.fetchImpl === "function" ? d.fetchImpl : (typeof fetch === "function" ? fetch : null);

  /**
   * @param {{tenantId:string, health?:object, usage?:object, errors?:object,
   *          flags?:object, buildId?:string}} measurements
   * @returns {Promise<{sent:boolean, reason:string, status:number|null}>}
   *   Never throws. A reporting failure must not be able to take down whatever
   *   scheduled invocation it is riding in.
   */
  async function send(measurements) {
    const url = String(d.url || controlPlaneUrl());
    if (!url) {
      // NOT an error, and deliberately not silent either. The console renders
      // an unconfigured tenant as `never` — no report yet — which is the
      // truth, sorts first, and is the state Northshore is in today.
      return {sent: false, reason: "no-receiver", status: null};
    }
    const audience = String(d.audience || controlPlaneAudience() || url);

    let built;
    try {
      built = buildTenantReport({...plainObject(measurements), now: nowMs()});
    } catch (e) {
      log.error("tenantReport: could not build the envelope", reportFailure(e));
      return {sent: false, reason: "build-failed", status: null};
    }
    if (!built.checked) {
      // Said once, and honestly. The envelope was assembled but nothing
      // verified it against the receiver's schema, so a drifted field would
      // arrive as a silent blank on a console screen with nothing anywhere
      // naming it. See `buildTenantReport`'s note on why the validator is
      // injected rather than required.
      log.info("tenantReport: sending unverified — no validator was supplied", {
        tenantId: built.body.tenantId,
      });
    }
    if (built.dropped.length || built.clamped.length) {
      // PATHS, never values. A dropped field's VALUE is the thing most likely
      // to be a leak, and this line is the one place an emitter author would
      // reflexively log it.
      log.warn("tenantReport: the envelope and the receiver disagree", {
        tenantId: built.body.tenantId,
        dropped: built.dropped.join(","),
        clamped: built.clamped.join(","),
      });
    }
    if (!built.ok) return {sent: false, reason: "invalid", status: null};

    let token;
    try {
      token = await metadataIdToken({audience, fetchImpl: f});
    } catch (e) {
      log.error("tenantReport: no OIDC token", reportFailure(e));
      return {sent: false, reason: "no-token", status: null};
    }

    try {
      const res = await f(url, {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(built.body),
      });
      const status = (res && res.status) || 0;
      if (status >= 200 && status < 300) return {sent: true, reason: "ok", status};
      // The receiver's refusal body is a CONSTANT by design — it never says
      // which field was wrong, because an ingest endpoint that answers
      // questions is a read oracle. So there is nothing to read here and
      // nothing to log but the status.
      log.warn("tenantReport: the receiver refused", {tenantId: built.body.tenantId, status});
      return {sent: false, reason: "refused", status};
    } catch (e) {
      log.warn("tenantReport: the receiver could not be reached", reportFailure(e));
      return {sent: false, reason: "unreachable", status: null};
    }
  }

  return {send, buildTenantReport};
}

/**
 * A thrown thing → a LOG PAYLOAD WITH NO MESSAGE IN IT.
 *
 * This is the governing invariant applied to the emitter's own logs. Every
 * other failure path in this file logs `e.message`, and that is correct there:
 * Cloud Logging in the tenant's project sits beside the tenant's data and
 * learns nothing new. The emitter is different — it is the code most likely to
 * be copied into the control plane's own runbooks and dashboards, and an
 * exception string is the most reliable way a customer's name and address ends
 * up somewhere nobody meant to put it. So it never reads `.message`; it uses
 * the same `errorSignal()` the envelope uses, which reads a code from a closed
 * enum and a hash of the stack SHAPE.
 */
function reportFailure(err) {
  return {topCode: errorCodeOf(err), topFingerprint: stackShape(err)};
}

/**
 * A thrown thing → a member of the closed enum on `REPORT_SCHEMA.errors
 * .topCode`. Twin of `errorCodeOf` in controlPlane.js — duplicated for the
 * reason given above `registryRowFor`, and pinned against it by
 * `v2/src/lib/ops/contract.test.mjs` §6, which runs both over the same errors
 * and asserts they agree.
 *
 * IT NEVER READS `.message`. That is the whole function. Everything else in
 * this file logs `e.message` and is right to — Cloud Logging in the tenant's
 * own project sits beside the tenant's own data and learns nothing new. The
 * emitter is the exception because its output crosses into the control plane,
 * and an exception string is the most reliable way a customer's name and
 * address ends up somewhere nobody meant to put it.
 */
function errorCodeOf(err) {
  const code = String((err && (err.code || err.status)) || "").toLowerCase();
  const KNOWN = [
    "permission-denied", "unavailable", "deadline-exceeded", "quota-exhausted",
    "invalid-argument", "not-found", "aborted", "internal", "unauthenticated",
  ];
  for (const k of KNOWN) if (code.includes(k)) return k;
  if (code.includes("network") || code.includes("econnrefused") || code.includes("enotfound")) return "network";
  if (code === "7" || code === "403") return "permission-denied";
  if (code === "14" || code === "503") return "unavailable";
  if (code === "16" || code === "401") return "unauthenticated";
  return "unknown";
}

/**
 * A hash of the STACK SHAPE — function names, file basenames, line numbers —
 * with the message line discarded before anything is read. Two occurrences of
 * the same bug collide; no occurrence carries a customer's details.
 *
 * FNV-1a rather than SHA-256 so this stays cheap and dependency-free. That is
 * acceptable here and would not be for a credential: the property wanted is
 * "two different stacks rarely collide", not "an adversary cannot find a
 * collision" — nobody gains anything by colliding a fingerprint.
 */
function stackShape(err) {
  const stack = String((err && err.stack) || "");
  const lines = stack.split("\n").filter((l) => /^\s*at\s/.test(l));
  if (!lines.length) return null;
  const shape = lines.slice(0, 8).map((l) => {
    const m = /at\s+([^\s(]+)?\s*\(?([^):]*):(\d+):\d+\)?/.exec(l);
    if (!m) return "?";
    const fn = (m[1] || "?").split(".").pop();
    const file = String(m[2] || "").split(/[\\/]/).pop();
    return fn + "@" + file + ":" + m[3];
  }).join("|");
  let h1 = 0x811c9dc5, h2 = 0x811c9dc5;
  for (let i = 0; i < shape.length; i++) {
    h1 = Math.imul(h1 ^ shape.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ shape.charCodeAt(shape.length - 1 - i), 0x01000193) >>> 0;
  }
  return (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0"));
}

module.exports = {
  // origins
  DEFAULT_APP_ORIGINS,
  isAllowedOrigin,
  corsOriginOrDefault,
  primaryOrigin,
  // profile
  LEGACY_PROFILE,
  PRODUCT_NAME,
  FALLBACK_PROFILE,
  profileFromSettings,
  tenantProfile,
  tenantProfileSync,
  // whose deployment is this
  HOUSE_PROJECT_ID,
  LEGACY_TENANT_ID,
  TENANT_ID_RE,
  resolveProjectId,
  isHouseProject,
  tenantMarker,
  // provisioning contract
  TENANT_INTAKE,
  TENANT_INTAKE_KEYS,
  coerceEmailish,
  missingIdentity,
  identityReady,
  intakeAnswers,
  newWorkspaceSettings,
  HUMAN_WORK,
  HUMAN_WORK_KEYS,
  capabilitiesFrom,
  provisioningBlockers,
  // the front door (PART 5)
  DATA_PREFIX,
  SIGNUP_CLAIM_COLLECTION,
  SIGNUP_DIRECTORY_COLLECTION,
  SIGNUP_OWNER_ROLE,
  SIGNUP_MIN_PW,
  SIGNUP_MAX_PW,
  SIGNUP_RL_MAX_PER_IP,
  SIGNUP_RL_MAX_PER_INSTANCE,
  SIGNUP_STALE_CLAIM_MS,
  TENANT_ID_ALPHABET,
  TENANT_ID_LENGTH,
  TRADE_PACK_KEYS,
  tradePack,
  mintTenantId,
  newSignupPlacement,
  normalizeSignupEmail,
  parseSignupRequest,
  newTenantWorkspace,
  signupRateLimited,
  selfServeEnabled,
  TenantCreateError,
  makeTenantCreator,
  __resetSignupLimiter,
  // the registry row + the push (PART 6)
  REGISTRY_COLLECTION,
  REGISTRY_REPORT_BLOCKS,
  REGISTRY_CHECKLIST_KEYS,
  REGISTRY_ROW_SHAPE,
  CONTRACT_VERSION,
  registryRowFor,
  assertRegistryShape,
  writeRegistryRow,
  identityGapDrift,
  errorCodeOf,
  stackShape,
  reportFailure,
  controlPlaneUrl,
  controlPlaneAudience,
  METADATA_IDENTITY_URL,
  metadataIdToken,
  buildTenantReport,
  makeReportEmitter,
  // operator-derived customer copy
  bizSuffix,
  contactSentence,
  acceptMessages,
  __resetTenantCaches,
};
