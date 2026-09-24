/**
 * CWC Pro — Twilio Messaging Cloud Functions
 *
 * Endpoints
 *   POST /twilioInbound — webhook Twilio hits when a client texts our business line
 *   POST /twilioSend     — called by CWC Pro frontend to send an SMS
 *   POST /twilioStatus   — delivery-status callback from Twilio
 *
 * Secrets (set via `firebase functions:secrets:set NAME` after Twilio approval):
 *   TWILIO_ACCOUNT_SID    starts AC...
 *   TWILIO_AUTH_TOKEN     for inbound signature verification + REST auth
 *   TWILIO_FROM_NUMBER    +12494995255 (Collingwood business line)
 */

const {onRequest} = require("firebase-functions/v2/https");
// SCHEDULED FUNCTIONS — the standing rule, and the ONE exception.
//
// `onSchedule` is deliberately NOT imported here. The rule written at
// `fireScheduledSends — REMOVED 2026-05-27` below stands unchanged: NO
// SCHEDULED FUNCTION IN THIS FILE MAY SEND A MESSAGE TO A CUSTOMER, and
// nothing here creates one.
//
// The exception, added 2026-08-03 and named so this comment stays true:
// `exports.scheduledBackup` at the bottom re-exports the nightly Firestore
// export from functions/scheduled-backup.js. It is a BACKUP, never a sender —
// its only outbound path is an SMS to NOTIFY_PHONES (Sam's own phone) telling
// him the copy is stale, short or missing. It does not violate the intent of
// the 2026-05-27 prohibition, but it does make "no scheduled functions
// remain" false, so that sentence is gone rather than left to rot.
// READ THE DEPLOY GATE ON THAT EXPORT BEFORE RUNNING ANY `firebase deploy`.
const {defineSecret} = require("firebase-functions/params");
const {setGlobalOptions} = require("firebase-functions/v2");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const twilio = require("twilio");
const crypto = require("crypto");

admin.initializeApp();
const db = admin.firestore();

// WHO THIS DEPLOYMENT IS. `v2/src/lib/business.js` is a client leaf and cannot
// be reached from here, so the operator's identity — the name that prints on a
// customer's BANK STATEMENT, the phone number the public accept page tells
// them to call — resolves through this one server-side reader instead of being
// compiled in at four call sites. It never throws and it falls back to today's
// literals; see the header of functions/tenant.js.
// Required AFTER initializeApp() because it calls admin.firestore() lazily.
const {
  tenantProfile, tenantProfileSync, corsOriginOrDefault,
  bizSuffix, acceptMessages,
  // THE FRONT DOOR. Every decision `createTenant` makes lives in that module
  // as an injectable factory, so the whole pipeline — including the rollback
  // paths — is driven by plain objects in functions/tenant-create.test.cjs.
  makeTenantCreator,
} = require("./tenant.js");

// Secrets — only loaded into the runtime environment when set
const TWILIO_ACCOUNT_SID = defineSecret("TWILIO_ACCOUNT_SID");
const TWILIO_AUTH_TOKEN  = defineSecret("TWILIO_AUTH_TOKEN");
const TWILIO_FROM_NUMBER = defineSecret("TWILIO_FROM_NUMBER");
// Comma-separated list of personal cell numbers that should receive a copy
// of every inbound SMS as a notification — e.g. "+17051234567,+17059876543".
// Set via: firebase functions:secrets:set NOTIFY_PHONES
// (Optional: when unset, no forwarding happens.)
const NOTIFY_PHONES      = defineSecret("NOTIFY_PHONES");

// Phase 1 auth secret — shared between CWC Pro frontend and twilioSend.
// Set via: firebase functions:secrets:set CWC_APP_SECRET
// While unset, sends are allowed (warning logged) so we don't break the app
// before the matching frontend update lands. Once set, sends without a
// matching x-cwc-key header return 401.
const CWC_APP_SECRET     = defineSecret("CWC_APP_SECRET");

// ── Web Push (VAPID) — phone notifications when the app is CLOSED ────────
// The in-app interrupt layer (v2/src/lib/notify.js) can only speak while a
// window exists. These two secrets arm the standard Web Push protocol (the
// `web-push` npm lib — no FCM SDK, no Firebase console dependency) so
// twilioInbound / formspreeLead / stripeWebhook can reach a locked phone
// through the browser's own push service. See sendPushToOwners below.
//
// RUNBOOK — one-time setup (Sam, from any shell):
//   1. npx web-push generate-vapid-keys
//      (prints a Public Key and a Private Key — a keypair, minted once,
//       never rotated casually: rotating it orphans every subscription)
//   2. firebase functions:secrets:set VAPID_PUBLIC_KEY    (paste public)
//      firebase functions:secrets:set VAPID_PRIVATE_KEY   (paste private)
//   3. Put the SAME public key in the client build: VITE_VAPID_PUBLIC_KEY
//      in v2/.env (or the fallback constant in v2/src/lib/push.js — it is
//      a public value, safe to compile in; the private key is NOT and
//      lives only in these secrets).
//   4. Redeploy: firebase deploy --only functions:registerPush,functions:twilioInbound,functions:formspreeLead,functions:stripeWebhook
// While unset, sendPushToOwners logs once and does nothing — every send
// point degrades to exactly today's behaviour.
const VAPID_PUBLIC_KEY   = defineSecret("VAPID_PUBLIC_KEY");
const VAPID_PRIVATE_KEY  = defineSecret("VAPID_PRIVATE_KEY");

setGlobalOptions({region: "us-central1", maxInstances: 5});

// ─────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────

// Constant-time secret comparison. `!==` on a shared secret leaks a length /
// prefix oracle; over the public internet that is a weak signal, but several
// endpoints gate on the SAME value, so there is no reason to hand out any
// signal at all. It used to be worse: `bootstrapUsers` shared this exact
// secret and could reset the admin password. That endpoint is gone and
// account provisioning now gates on CWC_PROVISION_SECRET, which is never
// carried in a query string — see the ACCOUNTS region below.
// An unset/empty expected secret NEVER matches — fail closed, always.
function secretEquals(supplied, expected) {
  const exp = Buffer.from(String(expected || ""), "utf8");
  if (exp.length === 0) return false;
  const got = Buffer.from(String(supplied || ""), "utf8");
  if (got.length !== exp.length) return false;
  return crypto.timingSafeEqual(got, exp);
}

// ── Server-side wipe guard ───────────────────────────────────────────────
// Parity with the client's assertNotWiping (v2/src/lib/firestore.js), which
// exists because a builder bug destroyed 27 leads on 2026-05-15. The four
// functions that transact on the fat doc (twilioInbound, formspreeLead,
// stripeWebhook, quoteAccept) write whole arrays back with
// tx.set(..., {merge:true}), and merge:true REPLACES an array field wholesale
// — so one bad read shape silently overwrites the entire
// clients/invoices/leads book.
//
// This guard is deliberately STRICTER than the client's. The client refuses
// only `field: []` because legitimate UI mutations do delete rows. These
// functions never delete: formspreeLead appends one lead or edits one in
// place, stripeWebhook appends one payment and edits one invoice in place.
// So any SHRINK is provably a bug, and refusing every shrink catches the
// partial-loss case the length-zero check would sail straight past.
//
// WHERE IT LIVES NOW (2026-08-02). This file carried a full inline TWIN of
// functions/wipe-guard.js — same field roster, same alias rule, same two
// functions, byte-identical modulo whitespace — while the module itself was
// required only by ai-tools.js. That meant v2/scripts/wipeguard.test.mjs's 224
// assertions graded the AI path and NOT the ten hot call sites below (the
// twilioInbound consent write, formspreeLead, stripeWebhook ×4, quoteAccept ×2,
// stripeMintLink), and the module's own header carried a standing "keep the two
// in sync" instruction that nothing enforced. The twin is gone; the ten live
// sites now run the tested code. Nothing about the semantics changed — the
// consolidation was verified as a whitespace-only difference before it was
// made, and re-verified by the suites after.
//
// prevLengthOf is imported as well as assertNoArrayLoss because the
// twilioInbound consent path measures a single field by hand before building
// its patch (see the `arr.length < prevLengthOf(...)` check in that handler).
//
// leadsOf — the READ side of the same two-names problem — moved into the same
// module for the same reason: it was defined identically HERE and in
// ai-tools.js, which is the exact two-copies-of-one-rule shape that caused the
// incident this whole file guards against.
const {
  assertNoArrayLoss,
  prevLengthOf,
  leadsOf,
} = require("./wipe-guard.js");

// ── Web Push core ────────────────────────────────────────────────────────
// The PURE half of the push fan-out — quiet-hours math, category filtering,
// payload shaping, the prune policy — required from its own module for the
// same reason wipe-guard.js is: v2/scripts/push.test.mjs grades that file, so
// the logic the live fan-out runs is the logic the suite pins.
const pushCore = require("./push-core.js");

// ── The bearer-token role gate ───────────────────────────────────────────
// One ladder (custom claim, then users/<uid>) for every role-gated HTTP
// endpoint, shared with ai.js. The provisioning half of auth.js is required
// further down, beside the endpoints that use it.
const {requireRole} = require("./auth.js");

// ── Log hygiene ──────────────────────────────────────────────────────────
// Cloud Logging is a second copy of the CRM that nobody administers: log
// entries outlive the records they describe, are readable by every principal
// with roles/logging.viewer, and get exported wholesale to sinks. Customer
// names, whole phone numbers and email addresses were being written on every
// webhook hit. Record ids identify a row for debugging just as well and are
// worthless to anyone outside the project; a last-4 tail is enough to eyeball
// "yes, that's the number that texted".
//
// Message BODIES were already never logged. Keep it that way.
function phoneTail(p) {
  const d = String(p == null ? "" : p).replace(/[^\d]/g, "");
  return d ? "…" + d.slice(-4) : "";
}

// Share tokens are credentials — 60 bits of random suffix that let the bearer
// accept a quote. The human-readable prefix is not secret and is all a log
// reader needs; the suffix must never be written anywhere greppable.
function tokenPrefix(t) {
  const s = String(t == null ? "" : t);
  const cut = s.indexOf("_");
  return (cut > 0 ? s.slice(0, cut) : s.slice(0, 8)) + "_…";
}

// ── THE METER ────────────────────────────────────────────────────────────
// GATE 7.4. `functions/metering.js` counts what a tenant costs at the two
// places money actually leaves: an outbound SMS and an inbound one. Until
// 2026-08-03 it counted nothing — the module was 1,510 lines with a
// WRITE_POINTS table naming every hook and every hook marked "planned".
//
// THREE RULES, ALL OF THEM LEARNED FROM THIS FILE'S OWN SCARS:
//
//  1. FAIL OPEN, ALWAYS. A meter write that throws must never take down a
//     text. `metering.js`'s own header states this as the caller's job and it
//     is not optional: every call goes through here, and here swallows
//     everything. A missing counter is a billing question; a thrown counter
//     is a customer's message that never arrived.
//  2. NEVER INSIDE THE INBOUND TRANSACTION. metering.js's WRITE_POINTS entry
//     for `sms.in` recommends putting it inside the transaction so it
//     inherits the MessageSid dedupe for free. It is written AFTER the commit
//     instead, guarded by the same `isFreshInbound` flag that guard sets, and
//     the trade is deliberate: inside the transaction, a meter write that
//     fails aborts the transaction that was saving a customer's text, and
//     twilioInbound answers a webhook under a 15-second deadline. The dedupe
//     property is preserved (a retry sets isFreshInbound=false and never
//     reaches here); the only thing given up is the case where the instance
//     dies between commit and counter, which loses one count and no message.
//  3. SEGMENTS FROM TWILIO, NEVER FROM body.length. Twilio returns
//     `numSegments` on the create response and `NumSegments` on the inbound
//     webhook. A GSM-7 vs UCS-2 guess is wrong exactly when it is expensive.
//
// The tenant id comes off the cached profile (`tenant.js` `tenantId`), so
// this costs no extra Firestore read. No id → no meter, silently: a guessed
// tenant id bills one business for another's traffic.
// `await meterEvent(...)` is safe anywhere: THIS FUNCTION CANNOT REJECT and
// cannot throw. Awaited rather than fired-and-forgotten for two reasons — a
// Cloud Functions instance may be frozen the moment the response is sent, so
// a detached write is a write that sometimes does not happen; and `applyPlan`
// discards the promise `ref.set()` returns, which on Node 22 turns any failed
// counter write into an unhandled rejection that takes the whole instance
// down. The `safeRef` adapter below is what closes that second hole: it is
// the only shape `applyPlan` touches (`.set(body, opts)`), and it swallows
// both the synchronous throw and the async rejection.
function meterEvent(kind, ev) {
  const pending = [];
  try {
    const M = require("./metering.js");
    const profile = tenantProfileSync();
    const tenantId = String((profile && profile.tenantId) || "");
    if (!tenantId) return Promise.resolve();
    const plan = kind === "in" ? M.planSmsIn(ev) : M.planSmsOut(ev);
    if (!plan || Object.keys(plan).length === 0) return Promise.resolve();
    const at = Date.now();
    const {day, month, timeZone} = M.periodKeys(at, ev && ev.timeZone);
    const FieldValue = admin.firestore.FieldValue;
    const stamp = {tenantId, timeZone, updatedAt: new Date(at).toISOString()};
    const safeRef = (ref) => ({
      set(bodyObj, opts) {
        try {
          pending.push(Promise.resolve(ref.set(bodyObj, opts)).catch((e) => {
            logger.warn("meter: write failed", {kind, err: e.message});
          }));
        } catch (e) {
          logger.warn("meter: write refused", {kind, err: e.message});
        }
      },
    });
    M.applyPlan(safeRef(db.doc(M.dayDocPath(tenantId, day))), plan, FieldValue, {stamp});
    M.applyPlan(safeRef(db.doc(M.monthDocPath(tenantId, month))), plan, FieldValue, {stamp});
  } catch (e) {
    logger.warn("meter: skipped", {kind, err: e.message});
  }
  return Promise.all(pending).then(() => undefined, () => undefined);
}

// Cap what a remote caller can push into the ONE document the whole app reads.
// cwc/data is a single Firestore doc and Firestore's hard ceiling is 1 MiB —
// there is no "the big lead is slow" failure mode, only "cwc/data exceeded the
// maximum size", at which point EVERY write in the business app fails until
// someone edits the doc by hand. formspreeLead accepts arbitrary strings from
// a web form, so one oversized submission is a full CRM outage. emailInbound
// already clamps its fields (300/400/8000); this brings the lead path to the
// same footing.
const LEAD_FIELD_MAX = 2000;
function clampField(s, max = LEAD_FIELD_MAX) {
  const str = String(s == null ? "" : s);
  return str.length > max ? str.slice(0, max) + "…[truncated]" : str;
}

// Same ceiling problem, opposite end: a running notes log grows by one entry
// per repeat submission, so it needs the NEWEST text kept, not the oldest.
const NOTES_MAX = 8000;
function clampTail(s, max = NOTES_MAX) {
  const str = String(s == null ? "" : s);
  return str.length > max ? "…[older notes truncated]\n" + str.slice(-max) : str;
}

// A CRM record id is a number or a short string, never a structure. Anything
// else is either a client bug or someone probing what they can store.
function scalarId(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return v.slice(0, 120);
  return null;
}

// What the customer actually owes on an invoice. Mirrors invoiceDue() in
// v2/src/lib/format.js EXACTLY — grand when stamped, else total + 13% HST
// unless includeHst is explicitly false. Keep the two in sync.
function invoiceDueAmount(inv) {
  const g = Number(inv?.grand);
  if (Number.isFinite(g) && g > 0) return g;
  const t = Number(inv?.total) || 0;
  if (inv?.includeHst === false) return t;
  return Math.round(t * 1.13 * 100) / 100;
}

function normalizePhone(raw) {
  if (!raw) return "";
  // Strip everything but digits, then prefix +1 if it looks like a NANP number
  const digits = String(raw).replace(/[^\d]/g, "");
  if (digits.length === 10) return "+1" + digits;
  if (digits.length === 11 && digits[0] === "1") return "+" + digits;
  if (digits.length >= 10 && raw.trim().startsWith("+")) return "+" + digits;
  return digits ? "+" + digits : "";
}

function threadIdForPhone(phoneE164) {
  // threadId is the normalized phone — one thread per remote number
  return phoneE164.replace(/[^\d+]/g, "");
}

// The CRM doc, read once. Returns null when it does not exist (wrong project
// or database) so callers can tell "no record" from "no CRM". twilioInbound
// reads it once and hands it to findClientByPhone AND the forward switch:
// the fat doc is the largest read in the project and one inbound text must
// not pay for it twice.
async function loadCrmDoc() {
  const snap = await db.collection("cwc").doc("data").get();
  if (!snap.exists) return null;
  return snap.data() || {};
}

async function findClientByPhone(phoneE164, crmDoc = undefined) {
  // CWC Pro stores all clients/jobs/leads under /cwc/data as a single doc.
  // We look it up once and scan in-memory. A caller that already holds the
  // doc passes it; `null` means the caller looked and there was no CRM.
  const data = crmDoc === undefined ? await loadCrmDoc() : crmDoc;
  if (!data) return null;
  const norm = phoneE164.replace(/[^\d]/g, "").slice(-10); // last 10 digits

  const matches = (arr, fields) => {
    for (const rec of arr || []) {
      for (const f of fields) {
        const candidate = String(rec[f] || "").replace(/[^\d]/g, "").slice(-10);
        if (candidate && candidate === norm) return rec;
      }
    }
    return null;
  };

  const client = matches(data.clients, ["phone", "phone2", "mobile"]);
  if (client) return {kind: "client", record: client};

  // leadsOf, not data.leads — see the helper. Every web lead lives under
  // `formspreeLeads`, so the old read matched nothing on the live doc.
  const lead = matches(leadsOf(data), ["phone", "phone2", "mobile"]);
  if (lead) return {kind: "lead", record: lead};

  return null;
}

// ── Consent: the carrier opt-out keywords ────────────────────────────────
// v2/src/lib/AutomationSettings.svelte tells the owner, verbatim, that anyone
// who has replied STOP is excluded from every automatic message "permanently
// and without exception". Until now that was untrue in the only place it could
// be made true: Twilio blocked the number at the carrier (error 21610), the CRM
// learned nothing, the customer stayed in every campaign audience and in the
// Chase Queue, and every subsequent TRANSACTIONAL text — booking confirmation,
// on-my-way, invoice — failed silently while the app said "sent". The crew then
// arrives unannounced at a customer who believes they cancelled.
//
// THE COVENANT HOLDS. This is the one place the app may act on an inbound
// message by itself, because recording a legal opt-out is the opposite of
// contacting someone. No auto-reply is sent from here — Twilio's own advanced
// opt-out already answers the customer at the carrier, and the response below
// stays empty TwiML.
//
// Twilio's own keyword lists (Advanced Opt-Out), plus UNSUB, which Twilio
// accepts as an alias and customers type.
const OPT_OUT_KEYWORDS = new Set([
  "STOP", "STOPALL", "UNSUBSCRIBE", "UNSUB", "CANCEL", "QUIT", "END",
]);
const RESUME_KEYWORDS = new Set(["START", "UNSTOP", "YES"]);

// WHERE THE LINE IS DRAWN, AND WHY.
// The keyword must be the ENTIRE message once the body is reduced to letters:
// punctuation, spaces, emoji and digits are dropped, everything else must form
// exactly one keyword. So "STOP", " stop. ", "Stop!" and "STOP ALL" (→STOPALL)
// match; "can I cancel thursday", "cancel my Friday clean", "stop by at 3" and
// "END of the driveway is fine" do NOT — they are ordinary conversation and, in
// the cancel case, a RESCHEDULE that needs a human, not a consent flip.
//
// The reason for matching Twilio exactly rather than "smarter" is that the CRM
// must never disagree with the carrier, in EITHER direction. Looser than Twilio
// and we suppress a customer who is still reachable and still waiting for an
// answer — the reschedule case, which is the most expensive false positive in
// the business. Tighter than Twilio and we keep texting a number the carrier is
// already blocking, which is the bug this whole change exists to kill. Exact
// parity is the only setting where "the app says opted out" and "the carrier
// says opted out" are the same sentence.
//
// The 60-char bail is belt-and-braces: no keyword survives normalization from a
// real sentence, but scanning a 1,600-char MMS caption letter-by-letter for a
// match that cannot exist is wasted work on a 15-second webhook deadline.
function detectConsentKeyword(body) {
  const raw = String(body == null ? "" : body);
  if (!raw || raw.length > 60) return null;
  const letters = raw.replace(/[^A-Za-z]+/g, "").toUpperCase();
  if (!letters || letters.length > 12) return null;
  if (OPT_OUT_KEYWORDS.has(letters)) return {action: "opt-out", keyword: letters};
  if (RESUME_KEYWORDS.has(letters)) return {action: "resume", keyword: letters};
  return null;
}

// Same last-10-digits rule findClientByPhone uses, and the same three fields,
// so a number that resolves to a CRM row for threading resolves to the SAME row
// for consent. Anything else would let a customer opt out of a thread while
// staying in the campaign audience under a second phone field.
function phoneDigits10(v) {
  return String(v == null ? "" : v).replace(/[^\d]/g, "").slice(-10);
}
function recordHasPhone(rec, last10) {
  if (!last10 || !rec) return false;
  for (const f of ["phone", "phone2", "mobile"]) {
    const d = phoneDigits10(rec[f]);
    if (d && d === last10) return true;
  }
  return false;
}

// ─────────────────────────────────────────────────────────────────────
// /twilioInbound  — receives a text from a client
// ─────────────────────────────────────────────────────────────────────
exports.twilioInbound = onRequest(
  {
    secrets: [TWILIO_AUTH_TOKEN, TWILIO_ACCOUNT_SID, TWILIO_FROM_NUMBER, NOTIFY_PHONES,
      VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY],
    invoker: "public"
  },
  async (req, res) => {
    try {
      if (req.method !== "POST") {
        return res.status(405).send("Method Not Allowed");
      }

      // ── Signature verification (so randos can't fake Twilio webhooks).
      // Gen 2 Cloud Functions rewrite the path so req.originalUrl = "/" even
      // when Twilio POSTed to "/twilioInbound". We try both the canonical
      // Cloud Functions URL and the reconstructed one — whichever matches.
      const authToken = TWILIO_AUTH_TOKEN.value() || "";
      // FAIL CLOSED. Previously a missing/unbound TWILIO_AUTH_TOKEN skipped
      // signature verification entirely, which let anyone on the internet
      // POST forged inbound SMS into /threads AND trigger the outbound
      // forward-to-Sam's-cell path (SMS bomb + poisoned CRM comms record).
      // The token is required for every other Twilio path in this codebase
      // (twilioSend 503s without it), so no live request loses by refusing
      // here — an unverifiable webhook must never be trusted.
      if (!authToken) {
        logger.error("twilioInbound: TWILIO_AUTH_TOKEN not bound — refusing unverifiable webhook");
        return res.status(503).send("Signature verification unavailable");
      }
      {
        const sig = req.header("X-Twilio-Signature") || "";
        const candidates = [
          "https://us-central1-cwc-pro-34d0f.cloudfunctions.net/twilioInbound",
          "https://" + req.hostname + req.originalUrl,
          "https://" + req.hostname + "/twilioInbound"
        ];
        const valid = candidates.some(
          (u) => twilio.validateRequest(authToken, sig, u, req.body || {})
        );
        if (!valid) {
          logger.warn("Rejected unsigned/invalid Twilio webhook", {candidates});
          return res.status(403).send("Forbidden");
        }
      }

      const fromRaw  = req.body.From || "";
      const toRaw    = req.body.To || "";
      const body     = req.body.Body || "";
      const sid      = req.body.MessageSid || "";
      const mediaCt  = parseInt(req.body.NumMedia || "0", 10) || 0;

      const fromE164 = normalizePhone(fromRaw);
      const threadId = threadIdForPhone(fromE164);
      if (!threadId) {
        logger.error("Inbound missing valid From", {fromTail: phoneTail(fromRaw)});
        return res.status(400).send("Bad From");
      }

      // ── Match to client/lead in CRM (one read of the fat doc; the
      // forward switch below reads its settings map off the same snapshot)
      const crmDoc = await loadCrmDoc();
      const match = await findClientByPhone(fromE164, crmDoc);
      const matchedId  = match && match.record ? (match.record.id || null) : null;
      const matchedKind = match ? match.kind : "unknown";
      const matchedName = match && match.record ? (match.record.name || "") : "";
      const ownerId    = match && match.record
        ? (match.record.ownerId || match.record.assignedTo || match.record.owner || null)
        : null;

      // ── Upsert thread doc
      const threadRef = db.collection("threads").doc(threadId);
      const now = admin.firestore.FieldValue.serverTimestamp();
      const previewSnippet = body.length > 90 ? body.slice(0, 87) + "..." : body;

      // Capture MMS media URLs so the conversation preserves images.
      const rawMediaUrls = [];
      for (let i = 0; i < mediaCt; i++) {
        const u = req.body["MediaUrl" + i];
        if (u) rawMediaUrls.push(u);
      }

      // ── Rehost MMS media to OUR bucket (fail-open, bounded).
      // Twilio's MediaUrlN links are auth-gated and expire on Twilio's
      // schedule, so storing them verbatim means conversation photos silently
      // die later. rehostMediaUrls copies each item into Firebase Storage
      // under the app's photos/{scope}/{ownerId}/{file} convention and
      // returns durable tokened download URLs — the same URL species
      // getDownloadURL() mints for job photos, so no rules change and no IAM
      // signing grant is needed. Every failure mode (fetch error, timeout,
      // oversize, upload error, blown 5s budget) yields the ORIGINAL Twilio
      // URL for that item — byte-identical to the old behaviour — because a
      // photo that might die later beats a webhook error that drops a
      // customer text NOW. Same-length array of strings in, same out: no
      // renderer of message.mediaUrls changes. Lazy require keeps this
      // change contained to the inbound path; Node caches the module after
      // the first invocation.
      let mediaUrls = rawMediaUrls;
      if (rawMediaUrls.length > 0) {
        try {
          const {rehostMediaUrls} = require("./media-rehost");
          mediaUrls = await rehostMediaUrls(rawMediaUrls, {
            accountSid: TWILIO_ACCOUNT_SID.value() || "",
            authToken,               // TWILIO_AUTH_TOKEN, already read above
            bucket: admin.storage().bucket(),
            threadId,
            sid,
            logger,
          });
        } catch (e) {
          // Belt-and-braces: rehostMediaUrls already never throws.
          logger.warn("MMS rehost unavailable — storing Twilio URLs", {err: e.message});
          mediaUrls = rawMediaUrls;
        }
      }

      // Track whether this is a fresh inbound (vs a Twilio retry of the same
      // MessageSid). On a retry we MUST NOT increment unread or re-forward.
      let isFreshInbound = true;

      // ── Consent candidate. Nothing is decided yet: a RESUME keyword is only
      // honoured against a thread that is actually opted out (see below).
      const consentHint = detectConsentKeyword(body);
      const dataRef = db.collection("cwc").doc("data");
      const nowIso = new Date().toISOString();
      const last10 = phoneDigits10(fromE164);

      let consent = null;         // {action, keyword} once actually honoured
      let consentCrm = null;      // {matched, changed, skippedAlias}
      let consentDegraded = null; // why the CRM rows could not be stamped

      // One transaction, two modes. `stampCrm` is the only difference: with it,
      // the consent flag on the customer's CRM row commits in the SAME
      // transaction as the message and the consent ledger row, so the message
      // and the consent can never disagree. Without it (the degrade path
      // below), the message and the thread-level stamp still land.
      const runInbound = (stampCrm) => db.runTransaction(async (tx) => {
        // Reset per attempt — Firestore re-runs this callback on contention,
        // and a stale `false` from an aborted attempt would suppress the
        // owner notification for a message we did in fact save.
        isFreshInbound = true;
        consent = null;
        consentCrm = null;
        const msgRef = threadRef.collection("messages").doc(sid || undefined);
        if (sid) {
          const existing = await tx.get(msgRef);
          if (existing.exists) {
            isFreshInbound = false;
            logger.info("Dedup: ignoring retry of inbound", {sid, thread: phoneTail(threadId)});
            return;
          }
        }

        const cur = await tx.get(threadRef);

        // ── Decide the consent transition. EVERY read this branch needs
        // happens HERE, before the first tx.set below: Firestore forbids a read
        // after a write inside a transaction, and the fat-doc get is a read.
        if (consentHint) {
          const alreadyOut = cur.exists && cur.data().smsOptOut === true;
          // "YES" is on Twilio's resume list AND is the single most common word
          // a customer texts back ("Yes" to a proposed time). Honour it only
          // when this number is currently stamped opted out — exactly when
          // Twilio itself reads it as a resume. START and UNSTOP are
          // unambiguous and are honoured either way, so a number opted out
          // before this existed (the manual chip in Comms, or a carrier-level
          // block we never saw) still has a way back in.
          const honour = consentHint.action === "opt-out" ||
            consentHint.keyword !== "YES" || alreadyOut;
          if (honour) consent = consentHint;
        }

        // The fat doc is ~144 KB and one write/sec. Read it ONLY on a message
        // that actually carries a consent transition — an ordinary inbound text
        // pays nothing for this feature.
        let crmSnap = null;
        if (consent && stampCrm) crmSnap = await tx.get(dataRef);

        // ── Build the CRM patch (pure, no writes yet).
        let crmPatch = null;
        if (crmSnap) {
          const rawDoc = crmSnap.exists ? (crmSnap.data() || {}) : {};
          const optedOut = consent.action === "opt-out";
          const via = "sms-" + consent.keyword.toLowerCase();
          const stampRow = (rec) => optedOut
            ? {...rec, smsOptOut: true, smsOptOutAt: nowIso, smsOptOutVia: via}
            : {...rec, smsOptOut: false, smsOptInAt: nowIso, smsOptOutVia: via};

          const patch = {};
          let matched = 0;
          let changed = 0;
          let skippedAlias = null;
          // `clients` plus BOTH names the leads array lives under — see leadsOf.
          // Stamping every array the row can be read from is what makes the
          // campaign audience, the Chase Queue and the context rail agree; they
          // all read `smsOptOut` off the client/lead row (verified:
          // campaigns.svelte.js:225/272/298/401/473, CampaignDrill:314,
          // ContextRail:720/875), which is why this writes that exact field
          // rather than inventing a server-side shape nothing reads.
          for (const field of ["clients", "formspreeLeads", "leads"]) {
            const arr = rawDoc[field];
            if (!Array.isArray(arr) || arr.length === 0) continue;
            // The wipe guard measures a leads patch against the LONGER of
            // `leads`/`formspreeLeads`. An in-place edit of the shorter alias
            // therefore reads as a shrink and would (correctly) refuse. Skip
            // that array rather than trip the guard: the longer one is the
            // array every reader in the app resolves to anyway.
            if (arr.length < prevLengthOf(rawDoc, field)) {
              skippedAlias = field;
              continue;
            }
            let hitHere = 0;
            const next = arr.map((rec) => {
              if (!recordHasPhone(rec, last10)) return rec;
              matched++;
              // Already in the target state: leave the row byte-identical so a
              // repeated STOP is a genuine no-op on the busiest doc in the app.
              if (!!rec.smsOptOut === optedOut) return rec;
              hitHere++;
              return stampRow(rec);
            });
            if (hitHere) {
              patch[field] = next;
              changed += hitHere;
            }
          }
          consentCrm = {matched, changed, skippedAlias};
          if (changed) {
            // Same guard formspreeLead and stripeWebhook run: this path only
            // ever edits rows in place, so any shrink means the read shape was
            // wrong and the write must be refused rather than merge-replace the
            // clients/leads book.
            assertNoArrayLoss(rawDoc, patch, "twilioInbound-consent");
            crmPatch = patch;
          }
        }

        const unread = (cur.exists && cur.data().unread) || {};
        unread.any = (unread.any || 0) + 1;
        if (ownerId) unread[ownerId] = (unread[ownerId] || 0) + 1;

        // ── A REPLY RATE THAT DOES NOT FALL WHEN THE OPERATOR WORKS ───────
        // `lastMsgAt` + `lastMsgDirection` describe the LAST message in the
        // thread, so "did they reply to the blast" — read as "the newest
        // message is inbound and newer than sentAt" — flipped to FALSE the
        // moment Sam answered. The same campaign read one reply rate at 9am
        // and a lower one at 5pm from identical facts, and a number that gets
        // worse when he does his job is a number he will stop believing.
        //
        // `lastInboundAt` only ever moves forward and only ever on an inbound,
        // so "a reply arrived after the send" stays true once it is true. One
        // timestamp on a thread doc — threads are their own documents, nothing
        // here touches cwc/data or its fan-out. Threads that predate this
        // field simply do not have it; readers fall back to the old test,
        // which is no worse than what they do today.
        //
        // NAME COLLISION, ON PURPOSE: formspreeLead writes `lastInboundAt` on a
        // LEAD ROW inside cwc/data for a re-submitted web form. Same meaning,
        // different object, different collection. A grep returns both; do not
        // read one as the other. campaign-attribution.test.mjs pins the count.
        const upd = {
          phone: fromE164,
          lastMsgAt: now,
          lastInboundAt: now,
          lastMsgPreview: previewSnippet,
          lastMsgDirection: "in",
          unread,
        };
        if (!cur.exists) {
          upd.createdAt = now;
          upd.matchedKind = matchedKind;
          upd.matchedId  = matchedId;
          upd.matchedName = matchedName;
          upd.ownerId    = ownerId;
        } else {
          // refresh match data on each inbound in case CRM record was updated
          upd.matchedKind = matchedKind;
          upd.matchedId  = matchedId;
          if (matchedName) upd.matchedName = matchedName;
          if (ownerId && !cur.data().ownerId) upd.ownerId = ownerId;
        }
        // ── Make it VISIBLE, not just recorded. The thread doc is what the
        // operator has open when they type; an opt-out that only lives on the
        // client row in the fat doc is discovered by a text that never arrives.
        // Stamped on the thread the message belongs to, in the same write.
        if (consent) {
          const optedOut = consent.action === "opt-out";
          upd.smsOptOut = optedOut;
          upd.smsConsentKeyword = consent.keyword;
          upd.smsConsentAt = now;
          upd.smsConsentSource = "inbound-sms";
          if (optedOut) upd.smsOptOutAt = now;
        }
        tx.set(threadRef, upd, {merge: true});

        tx.set(msgRef, {
          direction: "in",
          body,
          mediaCount: mediaCt,
          mediaUrls,
          twilioSid: sid,
          from: fromE164,
          to: normalizePhone(toRaw),
          ts: now,
          status: "received",
        });

        if (consent) {
          // ── Append-only consent ledger. One doc per event, keyed on the
          // MessageSid so a Twilio retry rewrites the same row instead of
          // appending a second one (the message dedupe above already returns
          // early, so this is belt-and-braces). It lives beside the messages
          // subcollection rather than in an array on the fat doc because a
          // legal consent record must never be capped, pruned, or able to lose
          // a wipe-guard argument with an unrelated write.
          tx.set(threadRef.collection("consentEvents").doc(sid || undefined), {
            action: consent.action,            // "opt-out" | "resume"
            keyword: consent.keyword,
            direction: "in",
            source: "sms-inbound",
            phone: fromE164,
            twilioSid: sid || null,
            matchedKind,
            matchedId,
            ts: now,
            at: nowIso,
            // What the fat doc got out of this transaction, so a later reader
            // can tell "no CRM row carries this number" from "the CRM write was
            // skipped" without re-deriving it.
            crmMatched: consentCrm ? consentCrm.matched : 0,
            crmChanged: consentCrm ? consentCrm.changed : 0,
            crmStamped: !!crmPatch,
            // Set only on the degrade path, so "no CRM row carries this number"
            // and "the CRM write was refused" are distinguishable later.
            crmDegraded: stampCrm ? null : (consentDegraded || "not-attempted"),
          });
        }

        if (crmPatch) tx.set(dataRef, crmPatch, {merge: true});
      });

      // FAIL-SAFE. Everything the consent branch adds — one more read of the
      // most contended document in the app, the wipe guard, a second document
      // in the same transaction — is a NEW way for this webhook to fail, and a
      // failed webhook is a customer's text that never reaches the CRM plus a
      // Twilio retry. So a consent-path failure degrades to EXACTLY the
      // transaction that shipped before this feature: the message, the thread
      // and the consent ledger row still commit, only the fat-doc mirror is
      // missed, and the miss is loud instead of silent.
      if (consentHint) {
        try {
          await runInbound(true);
        } catch (e) {
          consentDegraded = (e && e.code) ? String(e.code) : ((e && e.message) || "error");
          logger.error("twilioInbound: consent CRM stamp failed — message preserved, client/lead row NOT flagged", {
            sid, thread: phoneTail(threadId), keyword: consentHint.keyword, reason: consentDegraded,
          });
          await runInbound(false);
        }
      } else {
        await runInbound(false);
      }

      if (!isFreshInbound) {
        res.set("Content-Type", "text/xml");
        return res.status(200).send("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response/>");
      }

      // METER — `sms.in`. AFTER the commit and behind `isFreshInbound`, which
      // is the same MessageSid dedupe the message write uses, so a Twilio
      // retry returns above and never double-counts. Deliberately NOT inside
      // the transaction (see meterEvent's header): a counter must never be
      // able to abort the write that is saving a customer's text.
      //
      // Inbound is the expensive direction in Canada — roughly 1.75× an
      // outbound segment — and until this line nothing in the product counted
      // a single one of them. `NumSegments` comes off the webhook; the
      // handler already read NumMedia and had been ignoring this one.
      await meterEvent("in", {
        fromE164,
        reportedSegments: req.body.NumSegments,
        body,
        numMedia: mediaCt,
      });

      // Ids + a 4-digit tail, never the name or the whole number: the message
      // sid pins the exact record and matchedId pins the CRM row.
      logger.info("Inbound saved", {
        sid, thread: phoneTail(threadId), fromTail: phoneTail(fromE164),
        matchedKind, matchedId, ownerId,
      });

      if (consent) {
        // Keyword, counts and ids only — never the body, same rule as above.
        logger.info("Consent event recorded", {
          sid, thread: phoneTail(threadId), action: consent.action,
          keyword: consent.keyword, matchedKind, matchedId,
          crmMatched: consentCrm ? consentCrm.matched : 0,
          crmChanged: consentCrm ? consentCrm.changed : 0,
          skippedAlias: consentCrm ? consentCrm.skippedAlias : null,
          degraded: consentDegraded,
        });
        if (consent.action === "opt-out" && consentCrm && consentCrm.matched === 0 && !consentDegraded) {
          // The number opted out and no client/lead row carries it, so nothing
          // in the CRM can exclude them from a future audience by record — the
          // thread stamp and the ledger row are the only trace. Loud, because
          // it is the one case where the app's promise is still not fully kept.
          logger.error("Opt-out from a number with NO CRM row — thread stamped, no client/lead flag", {
            sid, thread: phoneTail(threadId), fromTail: phoneTail(fromE164),
          });
        }
      }

      // ── Forward to owner cell(s) so notifications hit a locked phone.
      // Canadian carriers aggressively filter SMS that LOOK like alerts —
      // emojis, URLs, branded prefixes all trigger Error 30007 (carrier
      // violation). Format it to look like a normal forwarded message:
      // just "ContactName: body". No emoji, no link, no notification chrome.
      //
      // ORDERING (fixed): this used to res.send() and THEN await the forward.
      // Cloud Run Gen 2 may freeze or reclaim the instance the instant the
      // response flushes — post-response work is explicitly NOT guaranteed to
      // run — so Sam's "you got a text" notification could silently vanish
      // with nothing in the logs. We now await BEFORE responding. Twilio
      // allows 15s for a webhook reply and one messages.create is ~300ms, so
      // there is a wide budget; the cap below keeps a hung Twilio API call
      // from ever eating the deadline.
      const notifyList = (NOTIFY_PHONES.value() || "")
        .split(",")
        .map((s) => normalizePhone(s.trim()))
        .filter(Boolean);
      const twSid    = TWILIO_ACCOUNT_SID.value();
      const twToken  = TWILIO_AUTH_TOKEN.value();
      const twFrom   = TWILIO_FROM_NUMBER.value();
      // ── THE FORWARD SWITCH ───────────────────────────────────────────────
      // Every inbound message is copied to NOTIFY_PHONES. That is a good
      // default for a quiet inbox and a bad one the night a campaign goes out:
      // Sam sent 229 texts, the replies came back over the next few hours, and
      // his personal phone buzzed for every single one. It also costs money —
      // see the meter note below, which calls this the second most expensive
      // habit in the product.
      //
      // Nothing is lost by turning it off. Every reply still lands in Comms,
      // still shows unread, still parses into a booking chip. The forward is a
      // convenience ping, not the record.
      //
      // A SEPARATE SWITCH FROM NOTIFY_PHONES ON PURPOSE. That variable also
      // drives eight OWNER ALERTS which are not noise and must survive this
      // being off: payment failed, overpayment, quote accepted, quote declined,
      // a new web lead, a wipe-guard quarantine. Emptying NOTIFY_PHONES would
      // silence those too, which is how "stop texting me every reply" turns
      // into "nobody told me the payment bounced".
      //
      // Default ON so no other deployment changes behaviour. The operator's
      // switch is `settings.forwardInbound` on cwc/data (false turns it off;
      // absent or anything else keeps it on), written from the Settings
      // route, so a campaign night is a toggle and not a redeploy. The
      // FORWARD_INBOUND=0 runtime variable stays as the emergency off that
      // wins regardless of what the doc says.
      const crmSettings = (crmDoc && crmDoc.settings && typeof crmDoc.settings === "object")
        ? crmDoc.settings : {};
      const forwardEnabled = crmSettings.forwardInbound !== false &&
        String(process.env.FORWARD_INBOUND ?? "1").trim() !== "0";
      const shouldForward = forwardEnabled && notifyList.length && twSid && twToken && twFrom;
      if (!forwardEnabled) {
        logger.info("Inbound forward suppressed", {
          fromTail: phoneTail(fromE164),
          by: crmSettings.forwardInbound === false ? "settings.forwardInbound" : "FORWARD_INBOUND=0",
        });
      }
      let forwardWork = null;
      if (shouldForward) {
        const who = matchedName || fromE164;
        const preview = body.length > 140 ? body.slice(0, 137) + "..." : body;
        const noteBody = `${who}: ${preview}`;
        const tw = twilio(twSid, twToken);
        forwardWork = Promise.all(notifyList.map(async (dst) => {
          if (dst === fromE164) return; // loop protection
          try {
            const m = await tw.messages.create({from: twFrom, to: dst, body: noteBody});
            logger.info("Forward queued", {toTail: phoneTail(dst), sid: m.sid, status: m.status});
            // METER — `sms.out.inboundForward`. One event per NOTIFY_PHONES
            // recipient. This block only runs on a FRESH inbound (the retry
            // path returns before the forward is built), so it inherits the
            // MessageSid dedupe that guards the forward itself. In Canada an
            // inbound segment already costs ~1.75× an outbound one; forwarding
            // it adds an outbound on top, which makes this the second most
            // expensive habit in the product and worth seeing priced.
            await meterEvent("out", {
              toE164: dst, reportedSegments: m && m.numSegments, body: noteBody, sendClass: "ops",
            });
          } catch (e) {
            logger.warn("Forward failed", {toTail: phoneTail(dst), err: e.message});
          }
        }));
      }

      // ── Owner alert on an opt-out. An opt-out on a job scheduled tomorrow is
      // operationally urgent: the customer may believe they cancelled, and from
      // this moment NOTHING the app sends can reach them — the carrier blocks
      // it, so "on my way" and the invoice both die silently. The forward above
      // only shows Sam the word "STOP"; this says what it now means.
      //
      // Owner-only rail (NOTIFY_PHONES = Sam's own cell), which the covenant
      // does not count as customer contact — the same rail the inbound forward
      // and quoteAccept already use. The CUSTOMER is never texted from here.
      // A resume is good news and not urgent, so it stays a log line and keeps
      // the SMS spend for the case that costs a job.
      let consentNotifyWork = null;
      if (consent && consent.action === "opt-out") {
        const who = matchedName || fromE164;
        consentNotifyWork = notifyOwnerSMS(
          "OPT-OUT: " + who + " (" + fromE164 + ") replied " + consent.keyword + ". " +
          "No further texts can reach this number - the carrier blocks them, including " +
          "on-my-way and invoices. They are now excluded from campaigns" +
          (consentDegraded ? " (thread flagged; CRM row NOT flagged - check the app)" : "") +
          ". If they have a job booked, call them.",
          6000);
      }

      // ── Web Push copy — the channel that reaches a phone whose app is
      // CLOSED. Same identity line the SMS forward uses ("who: preview", no
      // emoji — shapePushPayload enforces it), fanned out to every registered
      // subscription that wants 'sms' and is outside its quiet hours.
      // data.id speaks notify.js's id vocabulary ('thread:<id>') so the
      // existing notificationclick handler deep-links unchanged; data.url is
      // where the SW opens when no window exists — and the app is a HASH
      // router (v2 router.svelte.js reads location.hash only, firebase.json
      // rewrites every path to index.html), so a bare '/comms' opened the
      // dashboard. The '/#/...' form is the only one that lands. Rides the SAME response
      // budget as the forward below and swallows every failure internally,
      // so it can never be the reason Twilio retries a customer's text.
      const pushWho = matchedName || fromE164;
      const pushPreview = body.length > 140 ? body.slice(0, 137) + "..." : body;
      const pushWork = sendPushToOwners("sms", pushWho, pushPreview,
        {id: "thread:" + threadId, url: "/#/comms?t=" + encodeURIComponent(threadId)});

      // Await the forward BEFORE responding, but never past the budget.
      // Safe to cap: if we blow Twilio's deadline it retries the same
      // MessageSid, and the dedup check at the top of the transaction makes
      // that retry a no-op — a capped wait can never double-send or
      // double-count unread.
      //
      // The opt-out alert rides the SAME budget rather than adding its own:
      // two sequential 8s + 5s waits could reach Twilio's 15s webhook deadline,
      // and the alert must never be the reason a customer's text gets retried.
      // notifyOwnerSMS swallows every failure internally, so adding it here
      // cannot reject this race.
      const notifyWork = (consentNotifyWork || pushWork)
        ? Promise.all([forwardWork, consentNotifyWork, pushWork].filter(Boolean))
        : forwardWork;
      if (notifyWork) {
        const FORWARD_BUDGET_MS = 8000;
        let timer = null;
        try {
          await Promise.race([
            notifyWork,
            new Promise((resolve) => {
              timer = setTimeout(() => {
                logger.warn("Forward exceeded budget — answering Twilio anyway", {thread: phoneTail(threadId), sid});
                resolve();
              }, FORWARD_BUDGET_MS);
            }),
          ]);
        } catch (e) {
          logger.warn("Forward batch error", {err: e.message});
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      // ── Respond with empty TwiML (we don't auto-reply via Twilio)
      res.set("Content-Type", "text/xml");
      return res.status(200).send("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response/>");

    } catch (err) {
      logger.error("twilioInbound failed", err);
      return res.status(500).send("Internal Error");
    }
  }
);

// ─────────────────────────────────────────────────────────────────────
// /twilioSend  — called by CWC Pro to send an outbound SMS
// Body: { toPhone, body, threadHint?, clientId?, jobId? }
// Auth: Firebase Auth Bearer ID token. The function verifies the token,
// pulls uid/email/role out of it, and stamps that on the message doc.
// `sender` is now server-derived — clients cannot forge it.
// Optional `requestId` ([a-z0-9_-]{8,64}) makes a retry a no-op: see the
// SEND CLAIMS block inside.
// ─────────────────────────────────────────────────────────────────────
// A sendClaims row with no sid older than this is not a send in flight
// (one Twilio call takes seconds, the function itself times out at 60s);
// it is a claim whose function died, and the retry that finds it sends.
const SEND_CLAIM_STALE_MS = 2 * 60 * 1000;

exports.twilioSend = onRequest(
  {secrets: [TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER, CWC_APP_SECRET], invoker: "public"},
  async (req, res) => {
    // CORS for the web app. Was a bare `https://cwc-pro-app.web.app` literal:
    // served from ANY other host — a staging project, the CrewDocket origin,
    // a laptop running `npm run dev` — the browser discarded a perfectly good
    // 200 and the cleaner saw "send failed" while Cloud Logging showed a clean
    // success. Echoing the caller's origin when it is on the allowlist fixes
    // that; an unknown or absent origin still gets the literal this line
    // always emitted, so nothing changes for the live app.
    res.set("Access-Control-Allow-Origin", corsOriginOrDefault(req.header("origin") || ""));
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization, x-cwc-key");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).send("Method Not Allowed");

    try {
      // ── Phase 2 auth: Firebase ID token ────────────────────────────
      // Verified server-side, so `sentBy` is trustworthy and per-user
      // audit trail is real. Falls back to the Phase 1 shared-secret
      // check for any clients that haven't migrated yet.
      let authedUser = null;
      const bearer = (req.header("authorization") || "").replace(/^Bearer\s+/i, "");
      if (bearer) {
        try {
          const decoded = await admin.auth().verifyIdToken(bearer);
          authedUser = {
            uid: decoded.uid,
            email: decoded.email || "",
            role: decoded.role || "cleaner"
          };
        } catch (e) {
          logger.warn("twilioSend: invalid Bearer token", {err: e.message});
          return res.status(401).json({ok: false, error: "invalid token"});
        }
      } else {
        // Backwards-compat: accept x-cwc-key during transition (the legacy
        // admin UI at public/cwc-messages.js still sends it). Once that path
        // is retired, delete this branch.
        //
        // FAIL CLOSED. This used to log a warning and SEND ANYWAY whenever
        // CWC_APP_SECRET happened to be unbound, which left /twilioSend
        // completely open to the internet: any anonymous POST could fire SMS
        // from the registered A2P business number — Sam's Twilio bill, Sam's
        // carrier-violation risk, Sam's number suspended. Same reasoning the
        // twilioInbound/twilioStatus signature checks already fail closed on.
        // The live app (v2 comms.svelte.js sendSMS) sends a Bearer ID token
        // and never reaches this branch.
        const appSecret = CWC_APP_SECRET.value() || "";
        if (!appSecret) {
          logger.error("twilioSend: no Bearer token and CWC_APP_SECRET unbound — refusing to send unauthenticated");
          return res.status(503).json({ok: false, error: "send auth not configured"});
        }
        if (!secretEquals(req.header("x-cwc-key"), appSecret)) {
          return res.status(401).json({ok: false, error: "unauthorized"});
        }
      }
      // ────────────────────────────────────────────────────────────────

      const sid    = TWILIO_ACCOUNT_SID.value();
      const token  = TWILIO_AUTH_TOKEN.value();
      const fromNo = TWILIO_FROM_NUMBER.value();
      if (!sid || !token || !fromNo) {
        return res.status(503).json({ok: false, error: "Twilio credentials not configured"});
      }

      // WHY, not just WHAT. `leadId`, `invoiceId`, `sender` and `campaignId`
      // are the reason this text exists. The client has always known all four
      // and posted none of them (v2 comms.svelte.js sendSMS narrowed its own
      // body to these first four keys), so a message doc could not say it was
      // one of 229 identical blast texts — and campaign attribution was left
      // guessing from timestamps. Every one is OPTIONAL: an older client posts
      // the four-key body and these read undefined, which is correct and must
      // stay renderable forever.
      const {toPhone, body, clientId, jobId, leadId, invoiceId, sender, campaignId, requestId} = req.body || {};
      const toE164 = normalizePhone(toPhone);
      const text   = (body || "").trim();
      if (!toE164 || !text) {
        return res.status(400).json({ok: false, error: "Missing toPhone or body"});
      }
      if (text.length > 1600) {
        return res.status(400).json({ok: false, error: "Body too long (max 1600 chars)"});
      }

      // ── SEND CLAIMS: a retry must not be a second text ────────────────
      // A phone on a driveway sends, the response is lost to the tunnel, the
      // client retries. Twilio mints a NEW MessageSid for the retry and the
      // customer gets the same text twice, billed twice. The client may now
      // post a `requestId` (v2 comms.svelte.js sendSMS re-uses one id across
      // its retries); when it does, the id is CLAIMED here before the send
      // with a create() that fails on the second attempt, and the second
      // attempt answers with the first send's sid instead of sending again.
      // Server-only collection under the rules' default deny. Absent or
      // malformed ids are ignored, never rejected: an older client keeps
      // working exactly as before, and a claim that failed to record (a
      // Firestore blip) is a retry that sends twice, which is the old
      // behaviour and not a lost text.
      //
      // A claim is only ever a claim on a send that HAPPENED. When Twilio
      // refuses the text the claim is released (below), so the retry sends;
      // and a claim that never got its sid and is older than the time any
      // send takes is treated as abandoned and taken over, not answered
      // "queued". The one thing this must never do is tell a phone a text
      // is on its way when Twilio never took it.
      const claimKey = typeof requestId === "string" && /^[a-z0-9_-]{8,64}$/.test(requestId.toLowerCase())
        ? requestId.toLowerCase() : null;
      const claim = claimKey ? db.collection("sendClaims").doc(claimKey) : null;
      if (claim) {
        const claimRow = {
          uid: authedUser ? authedUser.uid : null,
          toE164,
          at: new Date().toISOString(),
        };
        try {
          await claim.create(claimRow);
        } catch (e) {
          // gRPC 6 = ALREADY_EXISTS: this request already sent (or is mid
          // send). Answer with what the first attempt recorded; a null sid
          // means the first attempt is still between create() and set().
          if (e && (e.code === 6 || e.code === "already-exists")) {
            const prior = await claim.get();
            const priorRow = prior.exists ? (prior.data() || {}) : {};
            const priorSid = priorRow.sid || null;
            const priorAge = Date.now() - (Date.parse(priorRow.at || "") || 0);
            if (!priorSid && priorAge > SEND_CLAIM_STALE_MS) {
              // The first attempt claimed and then died before Twilio
              // answered (a function timeout, a crash between create() and
              // set() with the release never reached). Nothing was recorded
              // as sent, so this attempt is the send.
              logger.warn("twilioSend: stale sid-less claim taken over", {
                toTail: phoneTail(toE164), claim: claimKey.slice(0, 12), ageMs: priorAge,
              });
              await claim.set(claimRow);
            } else {
              logger.info("twilioSend: duplicate requestId, not resending", {
                toTail: phoneTail(toE164), claim: claimKey.slice(0, 12), sid: priorSid,
              });
              return res.json({ok: true, sid: priorSid, status: "queued", dedup: true});
            }
          } else {
            throw e;
          }
        }
      }

      const tw = twilio(sid, token);
      // Canonical, hardcoded callback URL. It was previously derived from
      // req.hostname — i.e. from the caller's Host header — so a caller could
      // point Twilio's delivery callbacks (MessageSid + recipient number) at
      // a host of their choosing. For the only real caller
      // (us-central1-cwc-pro-34d0f.cloudfunctions.net) the old expression
      // already produced exactly this string, so nothing changes in prod.
      let sent;
      try {
        sent = await tw.messages.create({
          from: fromNo,
          to: toE164,
          body: text,
          statusCallback: "https://us-central1-cwc-pro-34d0f.cloudfunctions.net/twilioStatus",
        });
      } catch (e) {
        // Twilio did not take the text, so the claim must not stand: a retry
        // on the same requestId has to reach Twilio again, not be answered
        // "queued" for a text that never left. Best-effort; if the release
        // itself fails the stale-claim takeover above covers the retry.
        if (claim) {
          try { await claim.delete(); }
          catch (e2) { logger.warn("twilioSend: claim release failed after send error", {err: e2.message}); }
        }
        throw e;
      }

      // The claim now names the sid it produced, so a late retry answers
      // with it. Best-effort: the text has left Twilio, and a failed stamp
      // costs a dedup answer with sid null, not the record of the send.
      if (claim) {
        try { await claim.set({sid: sent.sid}, {merge: true}); }
        catch (e) { logger.warn("twilioSend: claim sid stamp failed", {err: e.message}); }
      }

      // METER — `sms.out.twilioSend`. Counted HERE and never in twilioStatus:
      // the status callback fires on every transition (queued → sent →
      // delivered), so one message produces 3–5 deliveries and metering there
      // multiplies the bill 3–5×. `sent.numSegments` is Twilio's own count;
      // a body.length estimate is wrong precisely when a UCS-2 character has
      // silently turned one segment into five. No idempotency guard is
      // needed here: a retried request that carried a requestId was answered
      // above before it reached Twilio, and one that did not is a genuinely
      // second charge for a genuinely second MessageSid.
      await meterEvent("out", {
        toE164,
        reportedSegments: sent && sent.numSegments,
        body: text,
        sendClass: "ops",
      });

      const threadId = threadIdForPhone(toE164);
      const threadRef = db.collection("threads").doc(threadId);
      const now = admin.firestore.FieldValue.serverTimestamp();
      const previewSnippet = text.length > 90 ? text.slice(0, 87) + "..." : text;

      // Server-stamped sender — clients cannot lie about who sent the SMS.
      const stampedSender = authedUser
        ? {uid: authedUser.uid, email: authedUser.email, role: authedUser.role}
        : null;

      // ── Thread identity on FIRST CONTACT ──────────────────────────────
      // When Sam texts someone the app has never had a thread with, this set()
      // used to create the doc with nothing but a phone number — so the Comms
      // list rendered a bare 10-digit string with no name, no matchedKind and
      // no ownerId, and stayed that way until the customer happened to reply
      // (twilioInbound is where identity was resolved). Outbound-first threads
      // are the normal case for quote follow-ups and invoice chases, i.e. most
      // of them. Resolve the identity here too, but ONLY when creating the
      // doc: an existing thread's match fields belong to twilioInbound, which
      // refreshes them on every inbound, and re-stamping here could overwrite
      // a good match with a stale read.
      //
      // Everything in this block is best-effort. The SMS has ALREADY left
      // Twilio by this point, so nothing here may throw — a failed lookup
      // costs a name on a row, a thrown error costs the record of a sent
      // message.
      const threadIdentity = {};
      try {
        const cur = await threadRef.get();
        if (!cur.exists) {
          threadIdentity.createdAt = now;
          const match = await findClientByPhone(toE164);
          threadIdentity.matchedKind = match ? match.kind : "unknown";
          threadIdentity.matchedId = match && match.record ? (match.record.id ?? null) : null;
          threadIdentity.matchedName = match && match.record ? (match.record.name || "") : "";
          threadIdentity.ownerId = match && match.record
            ? (match.record.ownerId || match.record.assignedTo || match.record.owner || null)
            : null;
        }
      } catch (e) {
        logger.warn("twilioSend: thread identity lookup failed — thread saved without it", {
          thread: phoneTail(threadId), err: e.message,
        });
      }

      await threadRef.set({
        phone: toE164,
        lastMsgAt: now,
        lastMsgPreview: previewSnippet,
        lastMsgDirection: "out",
        ...threadIdentity,
      }, {merge: true});

      // ── PROVENANCE, WRITTEN ONLY WHEN IT IS TRUE ──────────────────────
      // Same scalar coercion as clientId/jobId — these arrive unvalidated
      // from the request body and a nested object parked on a message doc is
      // exactly what scalarId exists to refuse. `sender` is a free string
      // naming the SURFACE that sent this ('v2-campaign', 'v2-daysheet'); it
      // is NOT an identity claim and never overrides `sentBy`, which is
      // stamped from the verified token above and is the only trustworthy
      // record of who pressed send.
      //
      // OMITTED, NOT NULL. clientId and jobId keep writing null exactly as
      // they always have, so every message doc already on disk keeps its
      // shape. The four new keys appear only on the messages that have them,
      // which is what lets a reader treat "no campaignId" as "unknown".
      const provenance = {};
      const leadIdS    = scalarId(leadId);
      const invoiceIdS = scalarId(invoiceId);
      const campaignIdS = scalarId(campaignId);
      const senderS    = scalarId(sender);
      if (leadIdS != null) provenance.leadId = leadIdS;
      if (invoiceIdS != null) provenance.invoiceId = invoiceIdS;
      if (campaignIdS != null) provenance.campaignId = String(campaignIdS).slice(0, 64);
      if (senderS != null) provenance.sender = String(senderS).slice(0, 40);
      // The claim key, so a message bubble can be paired with the request
      // that produced it (and a dedup answer with the bubble it refers to).
      if (claimKey) provenance.requestId = claimKey;

      await threadRef.collection("messages").doc(sent.sid).set({
        direction: "out",
        body: text,
        twilioSid: sent.sid,
        from: fromNo,
        to: toE164,
        ts: now,
        status: sent.status || "queued",
        sentBy: stampedSender,
        // Scalar-coerced: these arrive unvalidated from the request body and
        // were written through verbatim, so any authenticated caller could
        // park an arbitrarily large nested object on a message doc.
        clientId: scalarId(clientId),
        jobId: scalarId(jobId),
        ...provenance,
      });

      // `by` is a crew account on the internal @cwc-pro.local domain — the
      // audit trail this endpoint exists to produce, not customer PII.
      logger.info("Outbound sent", {
        toTail: phoneTail(toE164), sid: sent.sid, status: sent.status,
        by: stampedSender?.email,
      });
      return res.json({ok: true, sid: sent.sid, status: sent.status});

    } catch (err) {
      logger.error("twilioSend failed", err);
      // THE WIRE SHAPE the client classifies on (metering.js
      // SEND_FAILURE_WIRING, v2 comms.svelte.js sendSMS). `code` is Twilio's
      // own numeric error code and `status` its HTTP status, both on the
      // RestException the SDK throws; passing them through makes a 21610
      // (opted out) or a 402 (out of funds) legible as itself instead of a
      // string the client has to pattern-match. Leaks nothing: a code is a
      // member of a published enum.
      return res.status(Number(err && err.status) || 500).json({ok: false, error: err.message, code: (err && err.code) || null, twilioStatus: (err && err.status) || null});
    }
  }
);

// ═════════════════════════════════════════════════════════════════════════
// CAMPAIGN DELIVERY RECEIPTS — making "sent" mean it arrived
// ═════════════════════════════════════════════════════════════════════════
//
// THE HOLE THIS CLOSES. twilioSend has always answered `{ok, sid, status}`
// and the campaign runner has always read `ok` and thrown `sid` away. With no
// sid stored, the receipts arriving below could be matched to a message bubble
// and to nothing else — so a campaign's `sent` count meant only TWILIO
// ACCEPTED IT. On a 181-person blast to a warm list that is a number nobody
// can check: wrong numbers, disconnected lines, landlines in the phone field
// and carrier spam blocks all read as "sent", and the only way to find them
// was silence months later. The runner now packs the message ids into
// `results.sids` (32-hex bodies, fixed width, index-aligned to recipientRefs
// and results.outcomes — see THE SID STRIP in v2/src/lib/campaigns.svelte.js)
// and this region folds the receipts back onto that strip.
//
// ── WHY THIS IS NOT JUST AN UPDATE ───────────────────────────────────────
// Three properties, none of them optional:
//
// 1. IDEMPOTENT, AND ORDER-INDEPENDENT. Twilio retries callbacks and delivers
//    them out of order, so "write the latest status" walks a confirmed
//    delivery backwards the first time a retried `sent` lands after
//    `delivered`. Every write goes up ONE monotone rank and never down:
//
//        .  <  o = f  <  s  <  u  <  d
//        0     1   1     2     3     4
//
//    · a late `sent` after `delivered`     2 > 4 false — ignored
//    · a duplicate `delivered`             4 > 4 false — ignored
//    · `undelivered` after `delivered`     3 > 4 false — ignored
//    · `delivered` after `undelivered`     4 > 3 true  — upgraded, and rightly:
//      a number that did arrive is not a dead number and Sam must not be sent
//      chasing it.
//    A receipt may only ever land on a slot holding s/u/d (RECEIPT_WRITABLE).
//    `.`, `o` and `f` are unreachable by construction — a receipt addresses a
//    slot by message id and those slots never got one — so hitting one means
//    the read shape is wrong, and we refuse rather than overwrite an opt-out
//    with a delivery confirmation.
//    THE SAME TABLE lives in v2/src/lib/campaigns.svelte.js (outcomeRank), and
//    it has to: a Cloud Function cannot import a runes module. Two copies of
//    one rule is the shape that destroyed 27 leads on 2026-05-15, so
//    v2/scripts/campaign-delivery.test.mjs reads BOTH files off disk and fails
//    if the two ladders ever disagree.
//
// 2. CHEAP. This is the real hazard here, not the Twilio bill. A 181-person
//    blast produces 181 sends, each of which fires 3–5 callbacks — 550-odd
//    webhook invocations inside about three minutes — and every naive write
//    lands on cwc/data, a ~144 KB document that fans out to EVERY listening
//    device on every write and is rated at one sustained write per second.
//    Writing per callback would be roughly 550 writes and 79 MB of fan-out for
//    a blast, and would starve the write path the runner itself is using.
//    Three reductions, in order:
//      · IGNORE THE NON-EVENTS. queued/accepted/sending/sent say nothing the
//        record does not already say (the runner wrote `s` at send time). Only
//        delivered / undelivered / failed / read are staged. 550 → ~181.
//      · STAGE, DON'T WRITE. Each surviving receipt goes to its own tiny doc in
//        /campaignReceipts keyed by MessageSid — no contention, no fan-out,
//        and a natural dedupe key for Twilio's retries.
//      · COALESCE. A lease doc debounces the fold to at most one cwc/data write
//        every RECEIPT_FOLD_INTERVAL_MS, and each fold drains up to 400 staged
//        receipts in a single transaction. ~181 → about 12 writes for the blast.
//
//    NO CRON, AND NOTHING THAT FIRES ON ITS OWN. The covenant in this file is
//    absolute: nothing reaches a customer without a human pressing send, and
//    the way that stays true is that no timer exists to be repurposed. The fold
//    is driven entirely by the webhooks that are already arriving. The tail —
//    "the last receipt has no successor to trigger its fold" — is handled
//    without a scheduler: an invocation that cannot claim the lease WAITS for
//    the debounce window (bounded by RECEIPT_FOLD_WAIT_MS) and tries once more.
//    If it loses that second race it is because somebody else claimed the lease
//    AFTER this receipt was staged, and that fold drained it. So every staged
//    receipt is folded by its own invocation, within about one interval.
//    Worst-case handler time is ~7s of wait plus a ~1s fold, comfortably inside
//    Twilio's 15-second callback timeout.
//
// 3. WIPE-GUARD SAFE. The fold is a server write into the fat doc, so it goes
//    through assertNoArrayLoss exactly like formspreeLead, stripeWebhook and
//    the twilioInbound consent stamp. `campaigns` is on the guarded roster. It
//    also refuses to CREATE cwc/data — a webhook may never mint the CRM
//    document — and a guard trip aborts the transaction, which leaves every
//    staged receipt in place for the next fold rather than dropping it.
//
// NOTHING HERE MAY BREAK A CALLBACK. The message-doc update is this endpoint's
// primary job and it has already happened by the time any of this runs; the
// whole region is wrapped so that a failure is logged and the callback still
// answers 200. A non-2xx would put Twilio into a retry loop.

const CAMPAIGN_RECEIPTS_COLL = "campaignReceipts";
const CAMPAIGN_RECEIPT_LEASE_COLL = "campaignReceiptFold";
// Both are top-level collections nothing else touches, and both fall under the
// default-deny at the bottom of firestore.rules. That is deliberate and needs
// no rules change: only the Admin SDK writes them, no client reads them, and a
// staged receipt is an internal routing artefact rather than business data.

// A Twilio message id is "SM" + 32 hex. Only the body is stored — 128 bits is
// unique on its own and the prefix distinguishes nothing. Nothing here ever
// reconstructs a full sid; matching strips the prefix off the INCOMING id.
const SID_BODY_LEN = 32;
const SID_BODY_RE = /^[0-9a-f]{32}$/;

const RECEIPT_FOLD_INTERVAL_MS = 6_000;   // at most one cwc/data write per this
const RECEIPT_FOLD_WAIT_MS     = 7_000;   // how long an invocation waits its turn
const RECEIPT_FOLD_LEASE_MS    = 45_000;  // crash guard; released on the happy path
const RECEIPT_FOLD_MAX         = 400;     // per fold — 400 deletes + 1 set < the
                                          // 500-write transaction ceiling
// A staged receipt matching no campaign is an ORDINARY OPS TEXT (this endpoint
// cannot tell before it looks) or a campaign receipt that overtook the record
// write — the runner only checkpoints every ten sends, so a `delivered` can
// beat its own sid onto disk by several seconds. It is therefore KEPT, not
// dropped, until it is old enough that no record is ever going to claim it.
const RECEIPT_ORPHAN_TTL_MS    = 30 * 60_000;
// Per campaign. Error codes are the most actionable bytes a blast produces
// (30006 means "call them, it is a landline") and they are tiny, but a
// pathological run must not be able to grow an unbounded map on the fat doc.
const UNDELIVERED_CODE_CAP     = 60;

const receiptSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The 32-hex body of a Twilio message id, or "" for anything that is not one. */
function sidBodyOf(sid) {
  const s = String(sid || "").trim().toLowerCase();
  if (s.length < SID_BODY_LEN) return "";
  const body = s.slice(-SID_BODY_LEN);
  return SID_BODY_RE.test(body) ? body : "";
}

// Twilio's MessageStatus vocabulary, collapsed to the ladder. Rank 1 is
// "accepted by Twilio" — which the campaign record already says — so nothing
// at rank 1 is ever staged or written. `read` is RCS/WhatsApp and sits with
// delivered: it is a strictly stronger arrival proof, and collapsing it to the
// same character makes a later `delivered` a no-op rather than a downgrade.
const RECEIPT_STATUS_RANK = {
  queued: 1, accepted: 1, scheduled: 1, sending: 1, sent: 1,
  undelivered: 2, failed: 2,
  delivered: 3, read: 3,
};
function receiptRank(status) {
  return RECEIPT_STATUS_RANK[String(status || "").toLowerCase()] || 0;
}
const RECEIPT_CHAR = {2: "u", 3: "d"};

// THE LADDER. Mirrored from v2/src/lib/campaigns.svelte.js (OUTCOME_RANK) and
// pinned against it by v2/scripts/campaign-delivery.test.mjs.
const OUTCOME_MERGE_RANK = {".": 0, "o": 1, "f": 1, "s": 2, "u": 3, "d": 4};
function outcomeMergeRank(ch) {
  const v = OUTCOME_MERGE_RANK[ch];
  return v === undefined ? 0 : v;
}
// The only characters a receipt may land on. See property 1 above.
const RECEIPT_WRITABLE = new Set(["s", "u", "d"]);

/** sid body → {ci, ri}: which campaign, which recipient. Built once per fold. */
function campaignSidSlots(campaigns) {
  const slots = new Map();
  const list = Array.isArray(campaigns) ? campaigns : [];
  for (let ci = 0; ci < list.length; ci++) {
    const sids = list[ci] && list[ci].results && list[ci].results.sids;
    if (typeof sids !== "string" || !sids) continue;
    const n = Math.floor(sids.length / SID_BODY_LEN);
    for (let ri = 0; ri < n; ri++) {
      const body = sids.slice(ri * SID_BODY_LEN, (ri + 1) * SID_BODY_LEN);
      // Slots with no sid are written as fill, which is not hex and drops out
      // here without a special case.
      if (!SID_BODY_RE.test(body)) continue;
      if (!slots.has(body)) slots.set(body, {ci, ri});
    }
  }
  return slots;
}

/** Tally an outcome string. `accepted` is every send Twilio took, whatever
 *  became of it — which is what `results.sent` has always meant, and why it
 *  does not decay as receipts rewrite `s` bytes. */
function countOutcomeChars(outcomes) {
  let failed = 0; let sent = 0; let undelivered = 0; let delivered = 0;
  for (const ch of String(outcomes || "")) {
    if (ch === "f") failed++;
    else if (ch === "s") sent++;
    else if (ch === "u") undelivered++;
    else if (ch === "d") delivered++;
  }
  return {
    failed, sent, undelivered, delivered,
    accepted: sent + undelivered + delivered,
  };
}

/**
 * THE PURE CORE. No Firestore, no clock of its own, no I/O — everything this
 * region decides is decided here, so v2/scripts/campaign-delivery.test.mjs can
 * drive out-of-order receipts, duplicates, unknown sids and expired rosters
 * against the real implementation instead of a description of it.
 *
 * @returns {{campaigns: object[]|null, settled: Set<string>, applied: number,
 *            ignored: number, unmatched: number, expired: number}}
 *   `campaigns` is null when nothing changed — the caller then writes nothing.
 *   `settled` is every receipt id that is FINISHED WITH, whether it was
 *   applied, ignored by precedence, or aged out unmatched. The caller deletes
 *   exactly those and leaves the rest staged for the next fold.
 */
function foldReceiptsIntoCampaigns(campaigns, receipts, nowMs) {
  const list = Array.isArray(campaigns) ? campaigns : [];
  const slots = campaignSidSlots(list);
  const work = new Map();           // ci → {chars, codes, changed}
  const settled = new Set();
  let applied = 0; let ignored = 0; let unmatched = 0; let expired = 0;

  for (const r of (Array.isArray(receipts) ? receipts : [])) {
    if (!r || !r.id) continue;
    const rank = Number(r.rank) || 0;
    const body = sidBodyOf(r.body || r.sid || r.id);
    const hit = (body && rank >= 2) ? slots.get(body) : null;

    if (!hit) {
      // Unknown sid: an ops text, or a campaign receipt that arrived before
      // the runner had written the sid. Held until it cannot possibly be
      // claimed, then dropped so the queue stays bounded.
      const at = Number(r.atMs) || 0;
      if (!at || (nowMs - at) > RECEIPT_ORPHAN_TTL_MS) { settled.add(r.id); expired++; }
      else unmatched++;
      continue;
    }

    let w = work.get(hit.ci);
    if (!w) {
      const rec = list[hit.ci] || {};
      const res = rec.results || {};
      w = {
        chars: String(res.outcomes || "").split(""),
        codes: Object.assign({}, res.undeliveredCodes || {}),
        changed: false,
      };
      work.set(hit.ci, w);
    }

    const cur = w.chars[hit.ri];
    const next = RECEIPT_CHAR[rank];
    // Off the end of the outcome string, or a slot no receipt may touch.
    if (cur === undefined || !RECEIPT_WRITABLE.has(cur)) { settled.add(r.id); ignored++; continue; }
    // THE PRECEDENCE RULE, and the whole of it.
    if (outcomeMergeRank(next) <= outcomeMergeRank(cur)) { settled.add(r.id); ignored++; continue; }

    w.chars[hit.ri] = next;
    w.changed = true;
    if (next === "u") {
      const code = Number(r.errorCode) || 0;
      const key = String(hit.ri);
      if (code && (Object.prototype.hasOwnProperty.call(w.codes, key) ||
                   Object.keys(w.codes).length < UNDELIVERED_CODE_CAP)) {
        w.codes[key] = code;
      }
    } else {
      // Upgraded to delivered: the reason it once failed is no longer true, and
      // carrying it would send Sam to fix a number that works.
      delete w.codes[String(hit.ri)];
    }
    settled.add(r.id);
    applied++;
  }

  if (!applied) return {campaigns: null, settled, applied, ignored, unmatched, expired};

  const next = list.slice();
  for (const [ci, w] of work) {
    if (!w.changed) continue;
    const rec = list[ci] || {};
    const outcomes = w.chars.join("");
    const counts = countOutcomeChars(outcomes);
    const results = Object.assign({}, rec.results, {
      outcomes,
      // Recomputed, not incremented. `sent` MUST keep meaning "Twilio accepted
      // it" or the headline count decays as receipts rewrite `s` bytes and the
      // blast appears to un-send itself.
      sent: counts.accepted,
      failed: counts.failed,
      attempted: counts.accepted + counts.failed,
      receiptsAt: new Date(nowMs).toISOString(),
    });
    if (counts.delivered) results.delivered = counts.delivered; else delete results.delivered;
    if (counts.undelivered) results.undelivered = counts.undelivered; else delete results.undelivered;
    if (Object.keys(w.codes).length) results.undeliveredCodes = w.codes; else delete results.undeliveredCodes;
    next[ci] = Object.assign({}, rec, {results});
  }
  return {campaigns: next, settled, applied, ignored, unmatched, expired};
}

/** Park one receipt on its own tiny doc. Keyed by MessageSid, so Twilio's
 *  retries collapse onto the same row, and rank-guarded so an out-of-order
 *  pair cannot lose the stronger of the two before the fold ever sees it. */
async function stageCampaignReceipt({sid, status, rank, errorCode, toE164}) {
  const body = sidBodyOf(sid);
  if (!body || rank < 2) return false;
  const ref = db.collection(CAMPAIGN_RECEIPTS_COLL).doc(sid);
  return db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    const prev = cur.exists ? (cur.data() || {}) : null;
    if (prev && (Number(prev.rank) || 0) >= rank) return false;
    tx.set(ref, {
      sid, body, status: String(status || ""), rank,
      errorCode: Number(errorCode) || 0,
      toTail: phoneTail(toE164),
      // FIRST sighting, kept across upgrades: it orders the fold queue and it
      // is what the orphan TTL measures, and both want "how long has this been
      // waiting", not "when did the newest retry land".
      atMs: prev && Number(prev.atMs) ? Number(prev.atMs) : Date.now(),
    }, {merge: true});
    return true;
  });
}

/** Claim the debounce. Returns 0 when claimed, otherwise the epoch ms at which
 *  the next fold becomes legal. */
async function claimReceiptFoldLease(nowMs) {
  const ref = db.collection(CAMPAIGN_RECEIPT_LEASE_COLL).doc("lease");
  return db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    const d = cur.exists ? (cur.data() || {}) : {};
    const nextAt = Number(d.nextAt) || 0;
    const heldUntil = Number(d.heldUntil) || 0;
    if (nowMs < nextAt) return nextAt;
    // Someone is mid-fold. heldUntil is a crash guard, not the debounce — the
    // happy path releases it the moment the fold finishes.
    if (nowMs < heldUntil) return heldUntil;
    tx.set(ref, {
      nextAt: nowMs + RECEIPT_FOLD_INTERVAL_MS,
      heldUntil: nowMs + RECEIPT_FOLD_LEASE_MS,
      at: new Date(nowMs).toISOString(),
    }, {merge: true});
    return 0;
  });
}

async function releaseReceiptFoldLease() {
  await db.collection(CAMPAIGN_RECEIPT_LEASE_COLL).doc("lease")
    .set({heldUntil: 0}, {merge: true});
}

/** Drain the staged receipts into cwc/data — ONE write for up to 400 of them. */
async function runReceiptFold(nowMs) {
  const dataRef = db.collection("cwc").doc("data");
  // orderBy atMs: oldest first, so a backlog drains FIFO and an aged-out
  // orphan is always visited rather than being starved behind fresher rows.
  const q = db.collection(CAMPAIGN_RECEIPTS_COLL).orderBy("atMs").limit(RECEIPT_FOLD_MAX);
  let guardTrip = null;
  let out = null;
  try {
    out = await db.runTransaction(async (tx) => {
      const pend = await tx.get(q);
      if (pend.empty) return {empty: true};
      const dataSnap = await tx.get(dataRef);
      if (!dataSnap.exists) return {noDoc: true, pending: pend.size};
      const raw = dataSnap.data() || {};
      const receipts = pend.docs.map((d) => Object.assign({id: d.id}, d.data() || {}));
      const fold = foldReceiptsIntoCampaigns(raw.campaigns, receipts, nowMs);
      if (fold.campaigns) {
        const patch = {campaigns: fold.campaigns};
        // Same refusal every other server write into this document makes. The
        // fold only ever edits records in place, so a shrink or a dropped id
        // means the read shape was wrong.
        assertNoArrayLoss(raw, patch, "twilioStatus-receipts");
        tx.set(dataRef, patch, {merge: true});
      }
      for (const d of pend.docs) if (fold.settled.has(d.id)) tx.delete(d.ref);
      return fold;
    });
  } catch (e) {
    if (e && e.code === "wipe-guard") guardTrip = e; else throw e;
  }

  if (guardTrip) {
    // The transaction aborted, so cwc/data is untouched AND every staged
    // receipt is still staged. Nothing is lost; the next fold retries.
    logger.error("twilioStatus WIPE-GUARD TRIPPED on receipt fold — cwc/data untouched, receipts left staged", {
      err: guardTrip.message,
    });
    return {guard: true};
  }
  if (out && out.applied) {
    logger.info("Campaign receipts folded", {
      applied: out.applied, ignored: out.ignored,
      unmatched: out.unmatched, expired: out.expired,
    });
  }
  return out;
}

/**
 * The debounced entry point. See property 2 above for why the wait exists and
 * what it guarantees; the short version is that it is what lets the LAST
 * receipt of a blast reach the record without a scheduled function existing
 * anywhere in this file.
 */
async function foldCampaignReceiptsSoon() {
  const t0 = Date.now();
  let nextAt = await claimReceiptFoldLease(t0);
  if (nextAt) {
    const wait = Math.min(Math.max(0, nextAt - t0) + 250, RECEIPT_FOLD_WAIT_MS);
    await receiptSleep(wait);
    const t1 = Date.now();
    nextAt = await claimReceiptFoldLease(t1);
    // Lost the second race — which can only mean somebody claimed the lease
    // AFTER this receipt was staged, and their fold drained it. Nothing left
    // to do, and nothing dropped.
    if (nextAt) return {skipped: true};
  }
  try {
    return await runReceiptFold(Date.now());
  } finally {
    try { await releaseReceiptFoldLease(); } catch (e) { /* crash guard covers it */ }
  }
}

/** Everything above, made unable to break a callback. */
async function handleCampaignReceipt({sid, status, errorCode, toE164}) {
  try {
    const rank = receiptRank(status);
    // queued / sent / accepted say nothing the record does not already say.
    if (rank < 2) return;
    const staged = await stageCampaignReceipt({sid, status, rank, errorCode, toE164});
    if (!staged) return;   // a duplicate or a downgrade — already represented
    await foldCampaignReceiptsSoon();
  } catch (e) {
    logger.warn("twilioStatus: campaign receipt handling failed — message status recorded, campaign record untouched", {
      sid, status, err: e && e.message,
    });
  }
}

// ─────────────────────────────────────────────────────────────────────
// /twilioStatus  — delivery-status callbacks (queued → sent → delivered)
// ─────────────────────────────────────────────────────────────────────
exports.twilioStatus = onRequest(
  {secrets: [TWILIO_AUTH_TOKEN], invoker: "public"},
  async (req, res) => {
    try {
      if (req.method !== "POST") return res.status(405).send("Method Not Allowed");

      const authToken = TWILIO_AUTH_TOKEN.value() || "";
      // FAIL CLOSED — same reasoning as twilioInbound. Without the token an
      // unsigned POST could rewrite any message's delivery status (e.g. mark
      // an undelivered customer text "delivered"). Twilio always signs, so a
      // real callback is unaffected.
      if (!authToken) {
        logger.error("twilioStatus: TWILIO_AUTH_TOKEN not bound — refusing unverifiable callback");
        return res.status(503).send("Signature verification unavailable");
      }
      {
        const sig = req.header("X-Twilio-Signature") || "";
        const candidates = [
          "https://us-central1-cwc-pro-34d0f.cloudfunctions.net/twilioStatus",
          "https://" + req.hostname + req.originalUrl,
          "https://" + req.hostname + "/twilioStatus"
        ];
        const valid = candidates.some(
          (u) => twilio.validateRequest(authToken, sig, u, req.body || {})
        );
        if (!valid) {
          logger.warn("Rejected status webhook", {candidates});
          return res.status(403).send("Forbidden");
        }
      }

      const sid    = req.body.MessageSid || "";
      const status = req.body.MessageStatus || "";
      const toRaw  = req.body.To || "";
      // Twilio sends ErrorCode alongside a failed/undelivered status, and it
      // is the single most actionable field in this payload: 30006 means the
      // number is a landline and no amount of retrying will ever work, 30005
      // means it does not exist. Carried through to the campaign record so the
      // operator gets the REASON, not just a red dot.
      const errorCode = Number(req.body.ErrorCode) || 0;
      if (!sid || !status) return res.status(400).send("Bad payload");

      const toE164 = normalizePhone(toRaw);
      const threadId = threadIdForPhone(toE164);
      // A blank/unparseable `To` made .doc("") throw, which surfaced as a 500
      // and put Twilio into a retry loop on a callback that can never succeed.
      // There is no thread to update, so acknowledge and drop it.
      if (!threadId) {
        // No thread to update — but the campaign record is keyed on the
        // MESSAGE ID, not the phone, so a receipt with an unparseable `To` is
        // still a perfectly good delivery fact and must not be thrown away.
        await handleCampaignReceipt({sid, status, errorCode, toE164});
        logger.warn("twilioStatus: unusable To — no thread to update", {
          sid, status, toTail: phoneTail(toRaw),
        });
        return res.status(200).send("OK (no thread)");
      }
      const msgRef = db.collection("threads").doc(threadId).collection("messages").doc(sid);
      // update(), not set({merge:true}). A merge-set CREATES the doc when it
      // is absent, so a status callback for a message we never managed to
      // write (twilioSend threw after Twilio accepted the send — precisely the
      // case that leaves no message doc) MINTED a body-less ghost: no
      // direction, no body, no ts, which the customer thread renders as an
      // empty bubble that can never be explained or removed from the UI.
      // update() fails with NOT_FOUND instead, which is the honest answer.
      // A missing message doc no longer ENDS the callback. It used to return
      // here, which was correct while a status update meant one thing — the
      // bubble in Comms. It now means two, and the second one (the campaign
      // record) is keyed on the message id and does not care whether the
      // thread copy survived. Ending early would drop a real delivery fact on
      // the floor for a bookkeeping miss that has nothing to do with it.
      // errorCode rides onto the bubble's doc when Twilio sent one, OMITTED
      // (not null) otherwise, the same rule provenance follows in
      // twilioSend: a reader treats "no errorCode" as "nothing went wrong".
      // It is what lets the conversation pane say WHY a text did not land
      // (30003 phone off, 21610 opted out) instead of a bare "undelivered".
      let note = "OK";
      try {
        await msgRef.update({status, ...(errorCode ? {errorCode} : {})});
      } catch (e) {
        // gRPC 5 = NOT_FOUND. Nothing to update and no retry can change that,
        // so acknowledge (a non-2xx would put Twilio in a retry loop over a
        // callback that can never succeed) and make the orphan visible.
        if (e && (e.code === 5 || e.code === "not-found")) {
          logger.warn("twilioStatus: no message doc for this sid — orphan callback, thread not updated", {
            sid, status, thread: phoneTail(threadId),
          });
          note = "OK (no message)";
        } else {
          throw e;
        }
      }

      // ── THE DELIVERY LOOP. Never throws; see handleCampaignReceipt. ──
      await handleCampaignReceipt({sid, status, errorCode, toE164});

      logger.info("Status update", {sid, status, toTail: phoneTail(toE164)});
      return res.status(200).send(note);
    } catch (err) {
      logger.error("twilioStatus failed", err);
      return res.status(500).send("Internal Error");
    }
  }
);

// ─────────────────────────────────────────────────────────────────────
// fireScheduledSends — REMOVED 2026-05-27.
//
// This used to be an onSchedule("every 5 minutes") cron that swept
// /threads/*/messages for docs with status='scheduled' and auto-sent them
// via Twilio. Sam never authorized automated texting, so the deployed
// function was deleted entirely:
//   firebase functions:delete fireScheduledSends --region us-central1
//
// It is intentionally NOT exported here — leaving an `exports.fireScheduledSends`
// in source would let a blanket `firebase deploy --only functions` silently
// recreate the every-5-minute schedule. There must be NO live scheduled
// sender. All SMS in this app is now strictly user-initiated (an explicit
// button click in SendComposer / Comms / Invoices reminders).
//
// If scheduled sends are ever genuinely wanted again, restore the
// implementation from git history (commit prior to 2026-05-27) — do NOT
// re-add it casually.
//
// ─── AMENDED 2026-08-03: THIS FILE NOW HAS ONE SCHEDULED FUNCTION ────
//
// The sentence "there are no scheduled functions" used to be true of this
// codebase and is no longer. Rather than leave that to be discovered by
// someone reading this block and trusting it, here is exactly what changed:
//
//   `exports.scheduledBackup`, near the bottom of this file, re-exports an
//   onSchedule trigger from functions/scheduled-backup.js. It runs nightly
//   at 03:15 America/Toronto and takes a Firestore export of the whole
//   database into a Cloud Storage bucket in a SECOND Google project.
//
// WHY IT IS NOT THE THING THIS BLOCK BANS. The prohibition above is not
// "no cron" for its own sake — it is that NO SCHEDULED FUNCTION MAY SEND A
// MESSAGE TO A CUSTOMER, because a machine that texts customers on a timer
// is the covenant broken. That reading is preserved exactly:
//
//   · scheduledBackup has no customer code path. It reads the database and
//     writes objects to a bucket. It does not touch /threads, does not read
//     a client's phone number, and cannot book anything.
//   · Its ONLY outbound message is an alarm SMS to NOTIFY_PHONES — the
//     secret that holds Sam's own cell — saying his backup is stale, short
//     or missing. That is the same owner-alert rail twilioInbound already
//     uses to forward inbound texts to him.
//   · It therefore cannot recreate the failure fireScheduledSends was
//     deleted for. What it does change is the LETTER of "no scheduled
//     function remains", so that sentence has been corrected here and at
//     the top of this file instead of being left to rot into a lie.
//
// THE RULE ITSELF IS UNCHANGED AND STILL BINDING: a scheduled function that
// messages a CUSTOMER does not go in this file, or any file, without Sam
// saying so out loud. A backup is not an exception to that rule; it is
// simply not an instance of it.
//
// Note also that exporting it is not free: the next blanket
// `firebase deploy --only functions` CREATES a Cloud Scheduler job. The
// deploy-gate comment above that export spells out what lands and what
// happens if the destination bucket does not exist yet. Read it first.
// ─────────────────────────────────────────────────────────────────────

// ═════════════════════════════════════════════════════════════════════
// ACCOUNTS — /provisionUser and /passwordResetRequest
//
// WHAT WAS HERE, AND WHY IT IS GONE
// ─────────────────────────────────────────────────────────────────────
// `exports.bootstrapUsers`, a six-name `CREW` array compiled into this
// file, and:
//
//     function passwordFor(role) { return "cwc-2026"; }
//
// The argument was ignored. Six accounts INCLUDING THE ADMIN shared one
// constant string that is in this repository's git history. What that
// bought, as properties of the design rather than of anyone's conduct:
// a cleaner who left still held full write on the invoice book and the
// pay-rate map; no single person could be removed without changing
// everyone's login on a workday; and the owner's account was protected
// by the string a seasonal crew member types on a driveway.
//
// `bootstrapUsers` was additionally a full account-takeover primitive —
// it could reset `sam`'s password — gated on `CWC_APP_SECRET`, the SAME
// secret `formspreeLead` and `emailInbound` accept as a `?key=` URL
// parameter. That value is in Cloud Run request logs, in Formspree's
// stored webhook config, and in every proxy in between.
//
// THE SECRET SPLIT (audit §4.1), stated once so it cannot drift:
//   CWC_APP_SECRET        → twilioSend (legacy fallback), formspreeLead,
//                           emailInbound.  Travels in a QUERY STRING.
//                           Nothing it gates can touch an account.
//   CWC_PROVISION_SECRET  → provisionUser ONLY.  Header only, never a
//                           query parameter, and it unlocks exactly two
//                           non-destructive actions (`adopt`, `repair`).
//                           It cannot create an account, cannot set a
//                           password, and cannot invent a role.
//
// Authority to create a user, set a password or change a role now comes
// from a verified Firebase ID token carrying an admin role claim — and
// ONLY from that. Note this deliberately does NOT reuse `ai.js`'s
// `requireAdmin()`, whose fallback reads a role from a `users/<uid>`
// Firestore doc when the token carries no claim. That fallback is safe
// there (no rules block grants client write to `users`), but the power
// to mint accounts must not depend on a document; it depends on the
// claim, which is the same thing firestore.rules reads.
//
//   list / create / setPassword / setRole / disable / enable / delete /
//   resetLink / adopt / repair
//     POST /provisionUser
//     Authorization: Bearer <admin ID token>
//     {"action":"create","username":"jess","role":"cleaner"}
//
//   break-glass claim repair (no ID token needed — use when a dropped
//   claim has locked the admin out of his own rules):
//     POST /provisionUser
//     x-cwc-provision-key: <CWC_PROVISION_SECRET>
//     {"action":"repair"}
//
//   break-glass FIRST admin (only when there are zero active admins —
//   see seedFirstAdmin below for why this is not a hole):
//     {"action":"seedAdmin","username":"sam"}
//
// ═════════════════════════════════════════════════════════════════════
// GATE 3.3 — HOW THE SIX GET OFF THE SHARED PASSWORD, WITHOUT A FLAG DAY
//
// THE CHOICE, and the two sentences justifying it: a per-user RESET LINK
// (`generatePasswordResetLink`), delivered out of band, because five of
// the six accounts end in `@cwc-pro.local` — a domain that does not
// exist and cannot receive mail — so every design that reaches for "we
// email you a link" is wrong for this crew before it starts. It also
// beats the alternative of an admin choosing each password and reading
// it down a phone: the crew member sets their own, so the credential has
// exactly one holder from the first moment, which is the property that
// was missing and the entire point of the gate.
//
// NO CLIENT-SIDE ACCOUNT CREATION ANYWHERE IN IT. Every account
// operation is this server-side endpoint behind a verified admin ID
// token. `createUserWithEmailAndPassword` against the public API key —
// the hole found open on this project — appears nowhere in it.
//
// WHY IT NEEDS NO FLAG DAY, which was the hard constraint. The six are
// migrated ONE AT A TIME and in any order, because nothing about the
// scheme is global:
//   1. {"action":"resetLink","username":"duk"} → returns a one-time URL.
//   2. Text it to Duk. He opens it, sets his own password.
//   3. Nobody else is affected. `revokeSessions` defaults to FALSE, so
//      the other five phones do not blink, and Duk's own session keeps
//      working until his token expires.
// Do one person per day if that is what the week allows. The shared
// string keeps working for whoever has not moved yet, which is what
// makes this survivable — and it is also why gate 3.3 is not closed by
// the code alone. It closes when the sixth person has moved AND the
// shared string no longer opens any account. `{"action":"list"}` shows
// `passwordSetAt` per account; that column is the checklist.
//
// ORDERING AGAINST GATE 3.4: independent, and this half is the safe one.
// Password migration touches no claim and cannot lock anyone out of the
// rules, so it can start today and run in the background. The rules
// deploy is the one with a blast radius — see the top of firestore.rules.
// ═════════════════════════════════════════════════════════════════════
//
// The logic lives in ./auth.js with its Firebase handles injected, so
// the guards — above all "never disable, delete or demote the last
// active admin" — are exercised by a test harness before they are
// exercised on a live business.
// ═════════════════════════════════════════════════════════════════════

// Required HERE rather than in the import block at the top of this file
// purely to keep this wave's diff inside one region: several scopes are
// editing index.js concurrently and the shared import block is the most
// collision-prone line in it. CommonJS `require` is a plain call and is
// resolved once at module load either way.
const provisioning = require("./auth.js");

// NEW SECRET. It must EXIST IN SECRET MANAGER BEFORE THIS FILE IS
// DEPLOYED — `defineSecret` binds at deploy time, and a binding to a
// secret that does not exist fails the whole `firebase deploy --only
// functions` run, taking every other function's deploy with it. The
// creation step is written into the runbook as step 1 for that reason.
const CWC_PROVISION_SECRET = defineSecret("CWC_PROVISION_SECRET");

/**
 * Resolve the caller. Returns either an admin identity, a break-glass
 * marker, or an error to return verbatim.
 *
 * Fails closed at every branch: no header → 401, bad token → 401,
 * missing/insufficient claim → 403, unbound secret → `secretEquals`
 * returns false for an empty expected value so the break-glass path is
 * simply absent rather than open.
 */
async function resolveProvisionCaller(req) {
  const bearer = (req.header("authorization") || req.header("Authorization") || "")
    .match(/^Bearer\s+(.+)$/i);

  if (bearer) {
    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(bearer[1].trim());
    } catch (e) {
      return {error: {status: 401, message: "Invalid auth token"}};
    }
    const role = String(decoded.role || "").toLowerCase();
    if (!provisioning.isAdminRole(role)) {
      return {error: {status: 403, message: "Admin role required"}};
    }
    return {
      mode: "admin",
      uid: decoded.uid,
      actor: decoded.email || decoded.uid,
      role,
    };
  }

  const supplied = req.header("x-cwc-provision-key") || "";
  if (supplied && secretEquals(supplied, CWC_PROVISION_SECRET.value() || "")) {
    return {mode: "breakglass", uid: "", actor: "break-glass", role: ""};
  }

  return {error: {status: 401, message: "unauthorized"}};
}

// ─────────────────────────────────────────────────────────────────────
// GATE 3.3 — THE SHARED CREDENTIAL MUST NOT COME BACK.
//
// `cwc-2026` is in this repository's git history and in six people's
// heads. auth.js's MIN_PASSWORD_LEN of 10 already refuses that exact
// string (it is 8 characters), which is luck, not a guard: `cwc-2026!`
// and `Cwc 2026aa` both clear the length check and are the same secret.
//
// So the check is on the STEM, after normalising away the decoration a
// human adds when told "it needs to be longer": case, spaces, and the
// separators on a phone keyboard. It is deliberately small — this is not
// a password-strength policy, it is one refusal for one burned string.
// A policy belongs in front of a chooser; there is no chooser here,
// because `resetLink` means the crew member picks their own and this
// server never sees it.
const BURNED_PASSWORD_STEMS = ["cwc2026", "cwcpro2026", "crewdocket2026"];

/**
 * @param {string} pw
 * @returns {boolean} true when `pw` is the shared credential wearing a hat.
 */
function isBurnedPassword(pw) {
  const flat = String(pw == null ? "" : pw).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!flat) return false;
  return BURNED_PASSWORD_STEMS.some((stem) => flat.includes(stem));
}

/**
 * THE BOOTSTRAP DEAD END, AND THE ONE-SHOT WAY OUT.
 *
 * Found while closing gate 3.4. Once `isStaff()` requires a role claim,
 * an admin ID token carrying `role` is the only thing that can mint or
 * repair another account — and the break-glass secret unlocks exactly
 * `adopt` and `repair`, both of which only ever write a value that is
 * ALREADY true:
 *
 *   adopt  reads claims → writes the directory.  No claim, nothing read.
 *   repair reads the directory → writes claims.  Empty directory, no-op.
 *
 * So if no account anywhere carries an admin claim — a dropped claim, a
 * project restored from a partial state, or simply the day tenant #2 is
 * stood up — there is NO path to the first one. The business is locked
 * out of its own rules with no lever, and the only remaining fix is the
 * Firebase console.
 *
 * `seedAdmin` is that lever, and it is built so it cannot be a hole:
 *
 *   • BREAK-GLASS HEADER ONLY. Not reachable with an admin token (an
 *     admin already has `setRole`), and never via a query parameter.
 *   • IT REFUSES WHENEVER AN ACTIVE ADMIN EXISTS. Counted live from
 *     Firebase Auth claims, not from the directory — the directory is
 *     the thing that may be empty. The moment one admin claim exists
 *     anywhere, this action is permanently inert. Its entire window is
 *     "the business is already locked out", where the only move it can
 *     make is to restore access.
 *   • IT CANNOT CREATE AN ACCOUNT and cannot set a password. It stamps a
 *     claim on an account that already exists, named explicitly.
 *   • Reaching the zero-admin state requires an admin token in the first
 *     place (only `disable`/`delete`/`setRole` can remove an admin, and
 *     all three are admin-only and refuse the last one). A holder of the
 *     break-glass secret alone can never open this window themselves.
 */
async function seedFirstAdmin(rawUsername) {
  // Accept a username OR a full address. Crew accounts live on the
  // `@cwc-pro.local` suffix and have a username; a future operator who signs
  // up with a real deliverable email has NO username to normalise, and this
  // is exactly the account that would be stranded — it is the first admin of
  // a new workspace. `normalizeUsername` only strips the local suffix, so a
  // real address survives it intact and is matched on `email` below.
  const raw = String(rawUsername == null ? "" : rawUsername).trim().toLowerCase();
  const username = provisioning.normalizeUsername(raw);
  const looksLikeEmail = raw.includes("@");
  if (!username || (!looksLikeEmail && !provisioning.isValidUsername(username))) {
    return {status: 400, body: {ok: false, error: "username (or email address) is required"}};
  }

  // Live claim census. Paged for correctness; there are ~20 accounts.
  const users = [];
  let pageToken;
  do {
    const page = await admin.auth().listUsers(1000, pageToken);
    for (const u of (page.users || [])) users.push(u);
    pageToken = page.pageToken || undefined;
  } while (pageToken);

  const activeAdmins = users.filter((u) =>
    !u.disabled && provisioning.isAdminRole(String((u.customClaims || {}).role || "")));

  if (activeAdmins.length > 0) {
    // Deliberately does not name them. The caller holds a shared string,
    // not an identity, and a refusal must not become a roster oracle.
    return {status: 409, body: {
      ok: false,
      error: "Refused: " + activeAdmins.length + " active admin account(s) already exist. " +
             "seedAdmin only works when there are none. Sign in as an admin and use setRole.",
    }};
  }

  const target = users.find((u) => {
    const email = String(u.email || "").toLowerCase();
    return provisioning.usernameFromEmail(email) === username ||
           email === provisioning.emailForUsername(username) ||
           (looksLikeEmail && email === raw);
  });

  if (!target) {
    return {status: 404, body: {ok: false, error: "No account for '" + raw + "'"}};
  }

  await admin.auth().setCustomUserClaims(target.uid, {role: "admin"});
  // Record it so `repair` can restore this claim if it is ever dropped
  // again — without this row, the next drop lands in the same dead end.
  try {
    await db.collection(provisioning.DIRECTORY_COLLECTION).doc(String(target.uid)).set({
      uid: String(target.uid),
      username,
      email: target.email || "",
      role: "admin",
      seededAt: new Date().toISOString(),
      seededReason: "no active admin existed",
    }, {merge: true});
  } catch (e) {
    logger.error("seedAdmin: directory write failed — claim IS set, repair will not know it", {
      uid: target.uid, error: e && e.message,
    });
  }

  // Loudest line in this file. A legitimate use is roughly a once-ever
  // event; a second one in the logs is worth a phone call.
  logger.error("SEED ADMIN USED — break-glass granted admin", {uid: target.uid, username});

  return {status: 200, body: {
    ok: true,
    action: "seedAdmin",
    uid: target.uid,
    username,
    role: "admin",
    note: "Sign out and back in to pick up the claim, then run {\"action\":\"list\"} with " +
          "that account's ID token and confirm claimMissing is false for every human " +
          "BEFORE deploying firestore.rules.",
  }};
}

exports.provisionUser = onRequest(
  {secrets: [CWC_PROVISION_SECRET], invoker: "public"},
  async (req, res) => {
    // Same CORS posture as twilioSend / stripeCreatePaymentLink: a known
    // origin is echoed, anything else receives the primary app origin and
    // the browser blocks the read.
    res.set("Access-Control-Allow-Origin", corsOriginOrDefault(req.get("origin") || ""));
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Authorization, Content-Type, x-cwc-provision-key");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ok: false, error: "POST only"});

    const ip = String(req.header("x-forwarded-for") || req.ip || "").split(",")[0].trim();

    // AUTH BEFORE SHAPE. An unauthenticated caller learns nothing about
    // what this endpoint accepts.
    const caller = await resolveProvisionCaller(req);
    if (caller.error) {
      logger.warn("provisionUser: rejected", {ip, status: caller.error.status});
      return res.status(caller.error.status).json({ok: false, error: caller.error.message});
    }

    // seedAdmin is handled HERE, ahead of parseProvisionRequest, because it
    // is not in auth.js's ADMIN_ACTIONS and that parser rejects anything
    // outside it. Keeping the action list in auth.js untouched is deliberate:
    // this is a break-glass lever, not part of the normal vocabulary, and it
    // must not become reachable by an admin token widening its own scope.
    if (String((req.body && req.body.action) || "").trim() === "seedAdmin") {
      if (caller.mode !== "breakglass") {
        return res.status(403).json({
          ok: false,
          error: "seedAdmin is break-glass only. You are signed in as an admin — use setRole.",
        });
      }
      try {
        const out = await seedFirstAdmin(req.body && req.body.username);
        if (out.status !== 200) logger.warn("seedAdmin refused", {ip, status: out.status});
        return res.status(out.status).json(out.body);
      } catch (e) {
        logger.error("seedAdmin failed", {error: e && e.message});
        return res.status(500).json({ok: false, error: "seedAdmin failed. Nothing was changed."});
      }
    }

    const parsed = provisioning.parseProvisionRequest(req.body);
    if (!parsed.ok) return res.status(parsed.status).json({ok: false, error: parsed.error});

    // GATE 3.3. Refuse to re-issue the credential this whole wave exists to
    // retire. Checked after parsing (so length/shape errors read first) and
    // before any Firebase call, so nothing is written on a refusal.
    if (parsed.password && isBurnedPassword(parsed.password)) {
      logger.warn("provisionUser: refused a burned password", {action: parsed.action});
      return res.status(400).json({
        ok: false,
        error: "That is the shared password this migration is retiring, and it is in " +
               "the repository's git history. Omit `password` entirely to have a unique " +
               "one generated, or use {\"action\":\"resetLink\"} so they choose their own " +
               "and nobody else ever learns it.",
      });
    }

    if (caller.mode === "breakglass" &&
        !provisioning.BREAKGLASS_ACTIONS.includes(parsed.action)) {
      logger.warn("provisionUser: break-glass key attempted a privileged action", {
        ip, action: parsed.action,
      });
      return res.status(403).json({
        ok: false,
        error: "The break-glass key only permits: " + provisioning.BREAKGLASS_ACTIONS.join(", ") +
               ". Creating accounts, setting passwords and changing roles require an admin sign-in.",
      });
    }

    const prov = provisioning.makeProvisioner({
      auth: admin.auth(),
      db,
      logger,
    });

    try {
      let result;
      switch (parsed.action) {
        case "list":        result = await prov.list(); break;
        case "create":      result = await prov.create(parsed, caller.actor); break;
        case "setPassword": result = await prov.setPassword(parsed, caller.actor); break;
        case "setRole":     result = await prov.setRole(parsed, caller.actor); break;
        case "disable":     result = await prov.setEnabled({username: parsed.username, enabled: false}, caller.actor); break;
        case "enable":      result = await prov.setEnabled({username: parsed.username, enabled: true}, caller.actor); break;
        case "delete":      result = await prov.remove(parsed, caller.actor, caller.uid); break;
        case "resetLink":   result = await prov.resetLink(parsed, caller.actor); break;
        case "adopt":       result = await prov.adopt(); break;
        case "repair":      result = await prov.repair(); break;
        default:
          // Unreachable — parseProvisionRequest already rejects anything
          // outside ADMIN_ACTIONS. Kept so a future action added to that
          // list without a case here fails loudly instead of silently
          // returning ok.
          return res.status(400).json({ok: false, error: "unhandled action"});
      }
      logger.info("provisionUser ok", {action: parsed.action, mode: caller.mode});
      return res.json({ok: true, action: parsed.action, ...result});
    } catch (e) {
      const status = Number(e && e.status) || 500;
      // A refusal (409 last-admin, 404 no such user) is information the
      // admin asked for and must be returned verbatim. An unexpected
      // failure is not — log it, return something generic.
      if (status >= 400 && status < 500) {
        logger.warn("provisionUser refused", {action: parsed.action, error: e.message});
        return res.status(status).json({ok: false, error: e.message});
      }
      logger.error("provisionUser failed", {action: parsed.action, error: e && e.message});
      return res.status(500).json({ok: false, error: "Provisioning failed. Nothing was changed unless the response said otherwise."});
    }
  }
);

// ─────────────────────────────────────────────────────────────────────
// /passwordResetRequest — the unauthenticated half of "I forgot it".
//
// Before this, a crew member who forgot their password had NO path at
// all: `sendPasswordResetEmail` appears in zero files, and for five of
// the six live accounts it could never have worked anyway — their
// addresses end in `@cwc-pro.local`, a domain that does not exist and
// cannot receive mail. Any design that reaches for "we'll email you a
// link" is wrong for this crew.
//
// So this endpoint sends nothing. It files the shout where an admin can
// see it, and the admin answers with `provisionUser {action:"resetLink"}`
// — which returns a one-time Firebase link the crew member opens to set
// their OWN password, so the admin never learns it.
//
// IT IS NOT A USERNAME ORACLE. Same status, same body, for a real
// account and a made-up one. The only difference is invisible to the
// caller: nothing is written for a username that does not exist, which
// also stops it being used to fill a collection with junk.
// ─────────────────────────────────────────────────────────────────────
exports.passwordResetRequest = onRequest(
  {invoker: "public"},
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", corsOriginOrDefault(req.get("origin") || ""));
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ok: false, error: "POST only"});

    // The single response every caller gets. Declared once so no branch
    // below can accidentally differentiate itself.
    const SAME_ANSWER = {
      ok: true,
      message: "If that account exists, your manager has been notified. " +
               "They'll send you a reset link.",
    };

    const ip = String(req.header("x-forwarded-for") || req.ip || "").split(",")[0].trim();
    if (provisioning.overLimit("reset:" + ip, provisioning.RESET_MAX_PER_IP)) {
      logger.warn("passwordResetRequest: rate limited", {ip});
      return res.json(SAME_ANSWER);
    }

    const body = (req.body && typeof req.body === "object" && !Array.isArray(req.body)) ? req.body : {};
    try {
      await provisioning.recordResetRequest(
        {db, auth: admin.auth(), logger},
        {
          username: body.username || body.identifier || "",
          ip,
          userAgent: req.header("user-agent") || "",
        }
      );
    } catch (e) {
      // Never surfaces. A failure here must look exactly like a success
      // to the caller, or the endpoint becomes the oracle it is designed
      // not to be.
      logger.error("passwordResetRequest failed", {error: e && e.message});
    }
    return res.json(SAME_ANSWER);
  }
);

// ═════════════════════════════════════════════════════════════════════
// /createTenant — THE FRONT DOOR. The socket only.
//
// `v2/src/routes/Signup.svelte` posts here. Until this export existed the
// screen reached a 404 and said so honestly; it was the single thing
// standing between CrewDocket and a real customer.
//
//   POST { trade, businessName, phone, email, password }
//     → 200 { ok:true, tenantId }                account + workspace created
//     → 409 { ok:false, error:'email-taken' }    already an account
//     → 409 { ok:false, error:'workspace-exists' } this project is taken
//     → 429 { ok:false, error:'rate-limit' }     throttled
//     → 501 { ok:false, error:'not-enabled' }    switch off, or the house
//     → 4xx/5xx { ok:false, error:'<code>' }     everything else
//
// EVERY DECISION IS IN functions/tenant.js PART 5, behind
// `makeTenantCreator({auth, db})`. This handler owns CORS, the method, the
// body size and the status code, and nothing else — which is what lets
// `functions/tenant-create.test.cjs` drive the whole pipeline, including the
// rollback paths, with plain objects and no credentials.
//
// ── WHY THIS IS NOT `provisionUser`, RESTATED WHERE IT MATTERS ───────
// `provisionUser` is an ADMINISTRATIVE endpoint: it demands an admin ID
// token or the `CWC_PROVISION_SECRET` break-glass header. A stranger at the
// front door has neither and never can. The only ways to make it answer
// them are to ship that secret in the browser bundle or to relax the caller
// check on the one endpoint that can mint an owner of Sam's live workspace.
// So this is a SEPARATE function with a different auth posture — no caller
// identity, but a hard refusal on the house project, a runtime switch that
// is off by default, rate limiting, and exactly one workspace per call.
//
// ── IT IS INERT ON THIS PROJECT AND THAT IS PROVEN, NOT PROMISED ─────
// Deployed to `cwc-pro-34d0f` this endpoint answers 501 to every request:
// `makeTenantCreator` refuses the house project before it looks at the
// body, and refuses again when the project id cannot be read. Sam's
// deployment gains a URL that says no. `tenant-create.test.cjs` §2 asserts
// it — no account created, no document written, nothing logged but the
// refusal.
//
// ── SELF-SIGNUP STAYS OFF IN THE CONSOLE ────────────────────────────
// Firebase Auth self-signup was found ENABLED on this project on
// 2026-08-02 and switched off by hand. Nothing here needs it back on: the
// account is minted by the Admin SDK, server-side, and there is no
// `createUserWithEmailAndPassword` anywhere in v2/src. Leaving that console
// toggle off is what makes this endpoint the ONLY door.
// ═════════════════════════════════════════════════════════════════════

/** A signup body is four short fields. Anything larger is not a signup. */
const CREATE_TENANT_MAX_BODY = 8 * 1024;

// ── THE WIRE VOCABULARY, AND WHY IT IS NOT THE INTERNAL ONE ──────────
// `tenant.js` names its refusals for whoever is reading a log: `email`,
// `password`, `business-name`, `trade`, `in-progress`. `Signup.svelte` reads a
// FIVE-CODE vocabulary — email-taken, rate-limit, weak-password, invalid-email,
// invalid-request — and for anything else falls back to STATUS BANDS, where its
// `provisionCertainty` treats every 4xx as "refused, nothing was created" and
// every 5xx as "unknown, it may have gone through".
//
// Echoed verbatim, three of them read wrong on a driveway:
//   `password`         → the generic 4xx line, which tells someone whose
//                        PASSWORD was refused to "check the business name and
//                        email". The `weak-password` branch says "Try a longer
//                        one — at least 8 characters", which is the only
//                        actionable sentence for that failure.
//   `email`            → the same generic line, instead of "That email address
//                        was refused. Check it for a typo."
//   `workspace-exists` → at 409 the screen prints "There is already an account
//                        on that email." That is a FALSE claim about their
//                        address: the truth is that this deployment already
//                        belongs to another business. 403 gives the vague-but-
//                        true line instead, and vague-but-true beats
//                        confidently wrong.
// `in-progress` is deliberately a 429: the 409 copy says "tap Sign in", which
// is a coin flip while the other request is still running, where "wait and try
// again" resolves either way — the retry meets a completed claim and gets 200.
//
// A code missing from this table keeps whatever status the error carried and
// falls to 500 if it carries none, which is the conservative direction: the
// screen then declines to promise that nothing was created.
const CREATE_TENANT_WIRE = Object.freeze({
  "email":            {error: "invalid-email",    status: 400},
  "password":         {error: "weak-password",    status: 400},
  "business-name":    {error: "invalid-request",  status: 400},
  "trade":            {error: "invalid-request",  status: 400},
  "email-taken":      {error: "email-taken",      status: 409},
  "rate-limit":       {error: "rate-limit",       status: 429},
  "in-progress":      {error: "rate-limit",       status: 429},
  "workspace-exists": {error: "workspace-exists", status: 403},
  "not-enabled":      {error: "not-enabled",      status: 501},
  "server":           {error: "server",           status: 500},
});

exports.createTenant = onRequest(
  {invoker: "public"},
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", corsOriginOrDefault(req.get("origin") || ""));
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    // A credential travels in this body. No cache, anywhere, ever.
    res.set("Cache-Control", "no-store");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ok: false, error: "method"});

    const ip = String(req.header("x-forwarded-for") || req.ip || "").split(",")[0].trim();

    // Size first: refuse a megabyte before it is parsed or logged.
    const raw = req.rawBody;
    if (raw && raw.length > CREATE_TENANT_MAX_BODY) {
      logger.warn("createTenant: body too large", {ip, bytes: raw.length});
      return res.status(413).json({ok: false, error: "too-large"});
    }

    try {
      const creator = makeTenantCreator({auth: admin.auth(), db, logger});
      const out = await creator.create(req.body, {
        ip,
        origin: req.get("origin") || "",
        userAgent: req.header("user-agent") || "",
      });
      return res.status(out.status).json(out.body);
    } catch (e) {
      const code = String((e && e.code) || "server");
      // TRANSLATE, DO NOT ECHO. `tenant.js` names its refusals for the person
      // reading a log; `Signup.svelte` reads a five-word vocabulary and then
      // falls back to STATUS BANDS. Returned verbatim, three of these produce a
      // sentence that is wrong or false — see CREATE_TENANT_WIRE above — so the
      // wire code and the status are chosen here and the honest branch travels
      // alongside as `reason`.
      const wire = CREATE_TENANT_WIRE[code] || null;
      const status = wire ? wire.status : (Number(e && e.status) || 500);
      const wireCode = wire ? wire.error : code;
      if (status >= 400 && status < 500) {
        logger.warn("createTenant refused", {ip, status, reason: code});
        return res.status(status).json({
          ok: false, error: wireCode, reason: code, message: e.message,
        });
      }
      // A 500 message from tenant.js is written to be actionable (it names a
      // uid when one was left behind), so it is returned rather than
      // swallowed. Nothing in it is a secret.
      logger.error("createTenant failed", {ip, reason: code, error: e && e.message});
      return res.status(500).json({
        ok: false,
        error: wireCode,
        reason: code,
        message: (e && e.message) ||
          "Signup could not be completed. Nothing was created — try again in a moment.",
      });
    }
  }
);

// ─────────────────────────────────────────────────────────────────────
// /formspreeLead — website form → CRM, no manual entry.
//
// Point the Formspree form's webhook (or a Zapier/Make hook, or the site's
// own fetch()) at:
//   https://us-central1-cwc-pro-34d0f.cloudfunctions.net/formspreeLead?key=<CWC_APP_SECRET>
//
// Behavior:
//   • accepts JSON or form-encoded POST; reads fields name / email / phone /
//     address / service / message (with common aliases)
//   • normalizes the phone and matches it against existing clients → stamps
//     matchedClientId/Name so the Leads page shows the "existing client" chip
//     immediately (this was the digits-only matching Sam had to hand-run)
//   • dedupes: an OPEN lead (new/contacted/quoted) with the same last-10
//     phone digits gets the new message appended to its notes instead of
//     spawning a duplicate row
//   • appends to cwc/data.formspreeLeads inside a transaction (same doc the
//     app reads live — the lead appears in /leads within a second)
// ─────────────────────────────────────────────────────────────────────

// ── Flood ceilings ───────────────────────────────────────────────────────
// The `?key=` this endpoint authenticates with travels in a URL — it is saved
// in Formspree's webhook config, it lands in Cloud Run request logs, and it
// sits in any proxy in between (the same exposure bootstrapUsers' header
// comment already documents). A leak of it used to mean an attacker could
// append rows into cwc/data forever: that doc is the ENTIRE app and Firestore
// stops accepting writes at 1 MiB, so the failure mode is not "the leads page
// is slow", it is "every write in the business fails until someone edits the
// document by hand".
//
// Two ceilings, and NEITHER of them refuses the submission. A rejected POST
// makes Formspree retry, and a real customer's enquiry must never be the thing
// we drop to defend a quota. Over either line, the row is parked in the
// leadQuarantine collection (one doc per row — no shared size limit, no way to
// break the app) and we answer 200. Nothing is lost; it just needs a human.
//
// Sized so the legitimate path cannot reach them: CWC takes a handful of web
// leads a day, and every Formspree delivery arrives from the same egress IP,
// so the per-IP window is effectively a global one.
const FORM_MAX_PER_IP = 30;   // per RL_WINDOW_MS (10 minutes)
const MAX_OPEN_LEADS  = 400;  // open (new/contacted/quoted/sent) rows in the fat doc

// ── The lead alert, and the rule for when it is SILENT ────────────────────
//
// This endpoint wrote a lead into the book and told nobody. Every other
// consequential thing on this server — an opt-out, a failed bank payment, a
// chargeback, a cleared deposit — pings the owner's cell; the ONE event that
// is a stranger with money in their hand did not. In a trade where the first
// caller back wins the job, an enquiry that waits for the next dashboard
// glance is a job the next company books. That is the whole reason this
// function exists.
//
// WHY A PURE FUNCTION AND NOT AN INLINE STRING. The hard half is not the
// wording, it is deciding when to say NOTHING — and that decision has to be
// testable without a Twilio account, a Firestore or an HTTP request. Every
// silence below is a real delivery this endpoint receives:
//
//   created           a new row in the book. TEXT. This is the money case.
//   merged + appended a real follow-up from someone already in the book:
//                     they typed something new. TEXT.
//   merged, nothing   a Formspree redelivery of a submission that carries NO
//     appended        stable id. The transaction already recognises the
//                     byte-identical stamped line and appends nothing, so
//                     there is no news — SILENT. This is the retry case: a
//                     webhook that fires twice must not text twice.
//   quarantined       the row could NOT be written to the book (wipe guard).
//                     TEXT, and say plainly that it is not in the app —
//                     silence here is the worst outcome in the file, because
//                     nothing else will ever surface that customer.
//   anything else     ceiling and rate-limit are FLOOD signals, not customer
//                     signals. They are already logger.error, and texting on
//                     them turns a spray into thirty texts on Sam's phone.
//                     SILENT by design.
//
// Deliveries that carry a Formspree submission id never reach this at all on a
// retry: the leadSubmissions claim returns `deduped` before any of this runs.
// The `appended` rule is the belt for the id-less shape underneath that.
//
// Plain ASCII, no emoji, no URL — carrier filters kill all three, and this
// text is worthless if it does not arrive. Capped to notifyOwnerSMS's own 320.
const LEAD_NOTIFY_MAX = 320;
function leadNotifyText(outcome, lead) {
  if (!outcome || !outcome.action) return null;
  const l = lead || {};
  const who   = l.name || l.phone || l.email || "Someone";
  const what  = l.service ? " - " + l.service : "";
  // The number is the point: this text is what he calls back FROM. Owner-only
  // rail (NOTIFY_PHONES), so the customer never sees any of it.
  const how   = l.phone ? " - " + l.phone : (l.email ? " - " + l.email : "");
  const said  = l.message ? " They said: " + String(l.message).slice(0, 90) : "";
  const cut = (s) => s.slice(0, LEAD_NOTIFY_MAX);
  switch (outcome.action) {
    case "created":
      return cut("NEW LEAD: " + who + what + how + "." + said + " It is in Leads - call them back.");
    case "merged":
      if (!outcome.appended) return null;
      return cut("LEAD FOLLOW-UP: " + who + how + " sent another message." + said +
                 " It is on their existing lead in Leads.");
    case "quarantined":
      return cut("LEAD HELD: " + who + what + how + " came in but could NOT be saved to Leads. " +
                 "It is parked in leadQuarantine in Firestore - it is NOT in the app. Call them.");
    default:
      return null;
  }
}

exports.formspreeLead = onRequest(
  // Twilio + NOTIFY_PHONES bound so an arriving lead can ring the owner's cell
  // — the same owner-only rail twilioInbound's forward and stripeWebhook's
  // deposit alert already use. Nothing here contacts the CUSTOMER.
  {secrets: [CWC_APP_SECRET, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER, NOTIFY_PHONES,
    VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY],
    invoker: "public"},
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ok: false, error: "POST only"});

    // Declared out here so the catch block can release it — see the bottom of
    // this handler.
    let claimRef = null;
    try {
      // Auth: shared secret via ?key= (Formspree webhooks can't set custom
      // headers) or the x-cwc-key header for direct callers.
      const appSecret = CWC_APP_SECRET.value() || "";
      const supplied = String(req.query.key || req.header("x-cwc-key") || "");
      const callerIp = String(req.header("x-forwarded-for") || req.ip || "").split(",")[0].trim();
      if (!secretEquals(supplied, appSecret)) {
        logger.warn("formspreeLead: rejected (bad key)", {ip: callerIp});
        return res.status(401).json({ok: false, error: "unauthorized"});
      }

      // Formspree webhook payloads vary: fields may be top-level, or nested
      // under `data` / `submission`. Take the first shape that has content.
      // A JSON body can legitimately be a string, a number or an array — all
      // of which reach `p[k]` and return undefined rather than throwing, but
      // only because every access below is a plain key read. Normalize to an
      // object so that stays true no matter what shape arrives.
      const rawBody = req.body;
      const raw = (rawBody && typeof rawBody === "object" && !Array.isArray(rawBody))
        ? rawBody : {};
      const p = (raw.data && typeof raw.data === "object" && !Array.isArray(raw.data))
        ? raw.data
        : (raw.submission && typeof raw.submission === "object" && !Array.isArray(raw.submission))
          ? raw.submission
          : raw;

      // Every value is clamped on the way in — see LEAD_FIELD_MAX. A form field
      // is a string; anything else (array, object) stringifies to something
      // short and harmless once capped.
      const pick = (...keys) => {
        for (const k of keys) {
          const v = p[k];
          if (v != null && String(v).trim()) return clampField(String(v).trim());
        }
        return "";
      };
      const name    = pick("name", "fullName", "full_name", "Name");
      const email   = pick("email", "Email", "_replyto");
      const phoneIn = pick("phone", "Phone", "phoneNumber", "phone_number", "tel");
      const address = pick("address", "Address", "location");
      const service = pick("service", "Service", "subject");
      const message = pick("message", "Message", "notes", "details", "comments");

      // Formspree's own id for this submission, wherever it put it. Nested
      // payloads keep it on the envelope, not on `data`, so check both.
      const pickId = (...keys) => {
        for (const src of [p, raw]) {
          for (const k of keys) {
            const v = src && src[k];
            if (v != null && String(v).trim()) return String(v).trim().slice(0, 200);
          }
        }
        return "";
      };
      const submissionId = pickId(
        "submissionId", "submission_id", "_id", "submissionID", "id", "formspreeId");

      if (!name && !phoneIn && !email) {
        return res.status(400).json({ok: false, error: "empty submission"});
      }

      const phoneE164 = normalizePhone(phoneIn);
      const last10 = phoneE164.replace(/[^\d]/g, "").slice(-10);
      const emailKey = email.toLowerCase().trim();
      const nowIso = new Date().toISOString();

      // What the owner alert is allowed to say about this person. Built once,
      // here, so the two call sites below (saved, and quarantined) can never
      // describe the same submission differently. Display phone, not the E.164
      // — this arrives on a phone, where a tappable local number is the point.
      const notifyLead = {
        name, email, service, message,
        phone: phoneIn || phoneE164,
      };

      // Park a submission where nothing can eat it. One doc per row in its own
      // collection: no shared 1 MiB ceiling, and the Firestore console shows
      // Sam exactly what came in. Used by the wipe guard, the rate limit and
      // the lead ceiling — three different reasons, one safe landing place.
      const parkInQuarantine = async (reason) => {
        try {
          const qref = db.collection("leadQuarantine").doc();
          await qref.set({
            reason,
            name, email, address, service,
            phone: phoneIn || phoneE164,
            message: message || "",
            submissionId: submissionId || null,
            receivedAt: nowIso,
            source: "formspreeLead",
            recovered: false,
          });
          return qref.id;
        } catch (e2) {
          // Last resort ONLY. Everything else in this file logs ids, but a
          // lead that exists nowhere else has to exist here or it is gone.
          logger.error("formspreeLead: quarantine write FAILED — lead exists only in this log entry", {
            reason, err: e2.message, name, email, phone: phoneE164, message,
          });
          return null;
        }
      };

      // ── Ceiling 1: per-caller rate limit. Divert, never refuse.
      if (rateLimited("lead-ip:" + callerIp, FORM_MAX_PER_IP)) {
        const quarantineId = await parkInQuarantine("rate-limit: >" + FORM_MAX_PER_IP + " submissions/10min from one caller");
        logger.error("formspreeLead RATE LIMITED — row diverted to leadQuarantine, cwc/data untouched", {
          ip: callerIp, submissionId: submissionId || null, quarantined: quarantineId,
        });
        return res.status(200).json({ok: true, diverted: "rate-limit", quarantined: quarantineId});
      }

      // ── Per-submission idempotency ────────────────────────────────────
      // The phone dedupe below cannot see an email-only submission, so a
      // Formspree redelivery of one spawned a second identical row; and a
      // redelivery WITH a phone re-appended the same message line to notes on
      // every attempt. Formspree stamps each submission with a stable id, so
      // claim it before doing any work: create() is atomic and fails when the
      // id is already there, which makes redelivery (and two simultaneous
      // deliveries) a no-op instead of a duplicate.
      //
      // Fail-OPEN by design: if the claim collection is unavailable for any
      // reason other than "already claimed", we fall through to the old
      // behaviour rather than drop a customer's enquiry.
      if (submissionId) {
        const safeId = submissionId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 200);
        if (safeId) {
          try {
            claimRef = db.collection("leadSubmissions").doc(safeId);
            await claimRef.create({receivedAt: nowIso, source: "formspreeLead"});
          } catch (e) {
            // gRPC 6 = ALREADY_EXISTS → this exact submission is already in.
            if (e && (e.code === 6 || e.code === "already-exists")) {
              logger.info("formspreeLead: duplicate submission id ignored", {submissionId: safeId});
              return res.json({ok: true, deduped: "submission-id"});
            }
            logger.warn("formspreeLead: submission claim unavailable — continuing without it", {err: e.message});
            claimRef = null;
          }
        }
      }

      let outcome = null;
      let guardTrip = null;
      await db.runTransaction(async (tx) => {
        outcome = null; // reset per attempt — Firestore re-runs this callback
        const ref = db.collection("cwc").doc("data");
        const snap = await tx.get(ref);
        const data = snap.exists ? (snap.data() || {}) : {};
        const leads = Array.isArray(data.formspreeLeads) ? data.formspreeLeads.slice()
          : Array.isArray(data.leads) ? data.leads.slice() : [];

        // Match to an existing client by digits (chip in the Leads UI).
        let matchedClientId = null;
        let matchedClientName = null;
        if (last10) {
          for (const c of (data.clients || [])) {
            const cd = String(c.phone || "").replace(/[^\d]/g, "").slice(-10);
            if (cd && cd === last10) {
              matchedClientId = c.id ?? null;
              matchedClientName = c.name || null;
              break;
            }
          }
        }

        // Dedupe: same phone, still-open lead → append message, don't duplicate.
        const OPEN = new Set(["new", "contacted", "quoted", "sent"]);
        const isOpen = (l) => OPEN.has(String(l?.status || "new").toLowerCase());
        let dupIdx = last10 ? leads.findIndex((l) => {
          const ld = String(l.phone || "").replace(/[^\d]/g, "").slice(-10);
          return ld && ld === last10 && isOpen(l);
        }) : -1;
        // Email is the ONLY key an email-only submission has. Without this a
        // Formspree redelivery of a no-phone enquiry created a second row that
        // looked, to Sam, like a second customer. Phone stays the primary key;
        // this only runs when there is no phone to match on.
        if (dupIdx < 0 && !last10 && emailKey) {
          dupIdx = leads.findIndex((l) =>
            String(l.email || "").toLowerCase().trim() === emailKey && isOpen(l));
        }

        // ── Ceiling 2: open-lead count. Only gates NEW rows — a merge edits a
        // row in place and cannot grow the document, so a real customer
        // following up is never turned away.
        if (dupIdx < 0 && leads.filter(isOpen).length >= MAX_OPEN_LEADS) {
          outcome = {action: "ceiling", open: leads.filter(isOpen).length};
          return;
        }

        if (dupIdx >= 0) {
          const prev = leads[dupIdx];
          const stampedMsg = message ? `[${nowIso.slice(0, 10)}] ${message}` : "";
          // Hoisted out of the `notes:` expression below because the OWNER
          // ALERT needs the same answer this line already knew and threw away:
          // did this delivery actually add anything? A redelivery of an id-less
          // submission lands here with a byte-identical stamped line, appends
          // nothing, and must not produce a second text. See leadNotifyText.
          const alreadySaid = Boolean(stampedMsg) && String(prev.notes || "").includes(stampedMsg);
          leads[dupIdx] = {
            ...prev,
            name:    prev.name || name,
            email:   prev.email || email,
            address: prev.address || address,
            service: prev.service || service,
            // Capped: this branch APPENDS on every repeat submission from the
            // same phone, so an unbounded join is a slow leak into the one
            // 1 MiB doc the whole app depends on. Keep the most recent tail —
            // the newest message is the one Sam is answering.
            //
            // Second belt: a submission WITHOUT a Formspree id (hand-run curl,
            // an older payload shape) can still be redelivered, and the line
            // it appends is byte-identical every time. If the exact stamped
            // line is already in notes, this delivery adds nothing.
            notes:   alreadySaid
              ? prev.notes
              : clampTail([prev.notes, stampedMsg].filter(Boolean).join("\n"), NOTES_MAX),
            lastInboundAt: nowIso,
            matchedClientId: prev.matchedClientId ?? matchedClientId,
            matchedClientName: prev.matchedClientName ?? matchedClientName,
          };
          outcome = {action: "merged", id: prev.id ?? null,
            appended: Boolean(stampedMsg) && !alreadySaid};
        } else {
          const maxId = leads.reduce((m, l) => Math.max(m, Number(l.id) || 0), 0);
          const id = maxId + 1;
          leads.push({
            id,
            name, email, address, service,
            phone: phoneIn || phoneE164,
            message: message || "",
            status: "new",
            source: "web",
            sourceForm: pick("_form", "form", "formName") || "website",
            webLead: true,
            matchedClientId,
            matchedClientName,
            createdAt: nowIso,
            dateReceived: nowIso,
            _origin: "web",
            _createdBy: "formspreeLead-fn",
          });
          outcome = {action: "created", id};
        }

        const patch = {formspreeLeads: leads};
        // `leads` starts as a copy of what is already stored and we only ever
        // append one row or edit one in place, so a shorter array means the
        // read shape was wrong — exactly the failure that destroyed 27 leads
        // on 2026-05-15. Refuse rather than merge-replace the array.
        assertNoArrayLoss(data, patch, "formspreeLead");
        tx.set(ref, patch, {merge: true});
      }).catch((e) => {
        if (e && e.code === "wipe-guard") guardTrip = e; else throw e;
      });

      if (guardTrip) {
        // Deliberately 200, not 500. A 500 makes Formspree retry, and a retry
        // re-reads the SAME broken state and trips the same guard — a loop
        // that never converges and still loses the lead. Instead: refuse the
        // fat-doc write, park the submission in its own collection so nothing
        // is lost, and tell the sender we have it.
        const quarantineId = await parkInQuarantine(guardTrip.message);
        logger.error("formspreeLead WIPE-GUARD TRIPPED — cwc/data untouched, lead quarantined", {
          reason: guardTrip.message, phoneTail: phoneTail(phoneE164),
          submissionId: submissionId || null, quarantined: quarantineId,
        });
        // The ONE case where the customer exists in Firestore and NOWHERE in
        // the app. No screen will ever show this person, so the log line is
        // the only trace — and nobody reads logs. Awaited before the response:
        // Gen 2 may freeze the instance the moment the response flushes.
        const heldText = leadNotifyText({action: "quarantined"}, notifyLead);
        if (heldText) await notifyOwnerSMS(heldText);
        return res.status(200).json({ok: false, guard: "wipe-guard", quarantined: quarantineId});
      }

      if (outcome && outcome.action === "ceiling") {
        // The open-lead book is implausibly large — either a leaked ?key= is
        // being sprayed or something upstream is looping. Same treatment as
        // the guard: keep the row, keep it OUT of the fat doc, answer 200 so
        // nothing retries into the same wall, and make it loud.
        const quarantineId = await parkInQuarantine(
          "open-lead ceiling: " + outcome.open + " open leads (max " + MAX_OPEN_LEADS + ")");
        logger.error("formspreeLead OPEN-LEAD CEILING — row diverted to leadQuarantine, cwc/data untouched", {
          open: outcome.open, max: MAX_OPEN_LEADS, ip: callerIp,
          submissionId: submissionId || null, quarantined: quarantineId,
        });
        return res.status(200).json({ok: true, diverted: "lead-ceiling", quarantined: quarantineId});
      }

      // Ids and a 4-digit tail — the lead id is what Sam looks up, and the
      // name/email/number are already in Firestore where they belong.
      logger.info("formspreeLead saved", {
        ...outcome, phoneTail: phoneTail(phoneE164), submissionId: submissionId || null,
      });

      // ── RING THE PHONE ───────────────────────────────────────────────────
      // AFTER the transaction has committed, never before. The lead is already
      // safe in cwc/data by the time this line runs, so there is no ordering in
      // which a Twilio problem can cost us the enquiry — and notifyOwnerSMS
      // swallows every failure internally and caps itself at 5s, so it cannot
      // reject into the catch below and turn a SAVED lead into a 500 that makes
      // Formspree retry a submission we already have.
      //
      // Awaited, like all twelve other call sites: Gen 2 can freeze the
      // instance the instant the response flushes, and a fire-and-forget send
      // would be killed mid-flight often enough to be untrustworthy — which is
      // worse than no alert, because Sam would stop believing it.
      //
      // leadNotifyText returns null for every delivery that is not news; see
      // its header for the four cases and why each one is silent.
      const notifyText = leadNotifyText(outcome, notifyLead);
      if (notifyText) await notifyOwnerSMS(notifyText);

      // Web Push copy — gated on the SAME "is this news?" decision the SMS
      // just made (leadNotifyText returns null for retries and floods, and a
      // silent SMS must mean a silent push — one policy, two channels). A web
      // lead has a shelf life measured in minutes, which is exactly the case
      // a closed-app channel exists for. data.id speaks notify.js's
      // 'lead:<id>' vocabulary; the SW opens /leads when no window exists.
      if (notifyText) {
        const l = notifyLead || {};
        const pushWho = l.name || l.phone || l.email || "Someone";
        const pushBody = (l.service ? l.service + ". " : "") +
          (l.message ? String(l.message).slice(0, 120) : "Call them back.");
        await sendPushToOwners("lead", "New lead: " + pushWho, pushBody, {
          id: outcome && outcome.id ? "lead:" + outcome.id : null,
          url: outcome && outcome.id
            ? "/#/leads?id=" + encodeURIComponent(String(outcome.id))
            : "/#/leads",
        });
      }

      return res.json({ok: true, ...outcome});
    } catch (err) {
      logger.error("formspreeLead failed", err);
      // The submission-id claim is a promise that this submission WAS
      // ingested. It wasn't — we are about to 500 and Formspree will retry.
      // Release it, or the retry dedupes against a lead that does not exist
      // and the enquiry is lost for good.
      if (claimRef) {
        try { await claimRef.delete(); } catch (e2) {
          logger.error("formspreeLead: could not release submission claim — a retry of this id will be dropped", {
            err: e2.message,
          });
        }
      }
      return res.status(500).json({ok: false, error: err.message});
    }
  }
);

// ─────────────────────────────────────────────────────────────────────
// Stripe — card payments on SELECTED invoices (Sam's call, per invoice).
//
// Sam enables card payment on an invoice from the InvoiceDrill → this
// creates a Stripe Payment Link (does not expire, unlike checkout
// sessions) with the invoice number in metadata. He texts/emails the
// link (France lady pays with her card from France). When Stripe
// completes the checkout, /stripeWebhook marks the invoice paid in the
// CRM and logs a payment record — no manual reconciliation.
//
// SETUP (Sam, one time):
//   firebase functions:secrets:set STRIPE_SECRET_KEY     (sk_live_… from
//     dashboard.stripe.com → Developers → API keys)
//   firebase functions:secrets:set STRIPE_WEBHOOK_SECRET (whsec_… from
//     Developers → Webhooks → Add endpoint:
//     https://us-central1-cwc-pro-34d0f.cloudfunctions.net/stripeWebhook
//     event: checkout.session.completed)
//   then redeploy: firebase deploy --only functions:stripeCreatePaymentLink,functions:stripeWebhook
// Until the real key is set, stripeCreatePaymentLink returns a clear 503.
// ─────────────────────────────────────────────────────────────────────
const STRIPE_SECRET_KEY     = defineSecret("STRIPE_SECRET_KEY");
const STRIPE_WEBHOOK_SECRET = defineSecret("STRIPE_WEBHOOK_SECRET");

// One link = one price = one payment. Shared by the invoice path
// (stripeCreatePaymentLink, admin-authed) and the quote-deposit path
// (quoteAccept) so the two can never drift on currency, the one-item shape or
// the confirmation screen. This MINTS a link — nothing here charges a card;
// the customer decides on Stripe's own page, with Stripe holding the card
// data. We never see a number.
async function stripeMintLink(stripe, {cents, desc, metadata, confirmation}) {
  const price = await stripe.prices.create({
    currency: "cad",
    unit_amount: cents,
    product_data: {name: desc},
  });
  const params = {
    line_items: [{price: price.id, quantity: 1}],
    metadata,
    after_completion: {
      type: "hosted_confirmation",
      hosted_confirmation: {custom_message: confirmation},
    },
    // ONE LINK = ONE PAYMENT, enforced by Stripe itself.
    //
    // stripeWebhook deactivates the link after a payment settles, but that is
    // post-hoc and best-effort: a customer who double-taps, or who forwards
    // the link, or who reopens it from a text thread minutes later, can start
    // a second checkout before (or while) that deactivation runs. Each
    // checkout mints a DISTINCT session id, so the sessionId dedupe in the
    // webhook correctly lets both through as separate real payments — the
    // customer is genuinely charged twice and Sam has to refund it.
    // completed_sessions closes the window at the source: Stripe refuses the
    // second checkout on the link, so the second charge never happens.
    restrictions: {completed_sessions: {limit: 1}},
  };
  let link;
  try {
    link = await stripe.paymentLinks.create(params);
  } catch (e) {
    // Fail SOFT on this one parameter only. If the account's pinned API
    // version predates `restrictions`, Stripe rejects the whole create call —
    // and a customer with no way to pay is a worse outcome than a link that
    // relies on the post-hoc deactivation we already had. Loud, then retry
    // exactly as the code did before this parameter existed.
    const msg = String(e && e.message || "");
    if (/restrictions|completed_sessions/i.test(msg)) {
      logger.error("stripeMintLink: account rejected completed_sessions — minting WITHOUT the one-shot lock", {
        err: msg,
      });
      delete params.restrictions;
      link = await stripe.paymentLinks.create(params);
    } else {
      throw e;
    }
  }
  // LIFECYCLE. Record the pair server-side and retire the invoice's previous
  // link. Never throws — see stampInvoiceLink; the mint has already
  // succeeded and the customer's URL is the return value below.
  await stampInvoiceLink(stripe, link, metadata, cents);
  return link;
}

// ── ITEM 6 — the four customer-bound server-side literals ────────────────
//
// A Stripe payment-link `description` becomes the line item on the checkout
// page AND the descriptor the customer's bank prints on their statement; the
// `after_completion` message is what they read on Stripe's page the moment
// the money leaves. Both named "Collingwood Window Cleaning" as a compiled
// string, in four places. Under a second operator that is a statement line
// naming a company the cardholder has never dealt with, which is not a
// cosmetic bug — it is the textbook trigger for a "I don't recognise this
// charge" chargeback, and the operator finds out from Stripe, not from us.
//
// `business.js` is a client leaf and cannot be reached from a function, so
// the name resolves through functions/tenant.js instead. It falls back to
// this exact literal, so every CWC descriptor is byte-identical.
//
// WHY A SUFFIX HELPER AND NOT AN INTERPOLATION. A tenant whose profile has
// no name resolved must never produce "Invoice #12 — null" or a dangling
// " — " on a bank statement. `bizSuffix` (functions/tenant.js) returns the
// empty string in that case and the sentence still reads.

exports.stripeCreatePaymentLink = onRequest(
  {secrets: [STRIPE_SECRET_KEY], invoker: "public"},
  async (req, res) => {
    // Same bare-literal CORS bug as twilioSend, on the money surface: the
    // "Card link" button would return 200 and the admin would see nothing.
    res.set("Access-Control-Allow-Origin", corsOriginOrDefault(req.header("origin") || ""));
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ok: false, error: "POST only"});

    try {
      // Firebase ID-token auth — admin/owner/sales (money surface). The
      // claim first, then users/<uid>: the same ladder aiChat climbs, from
      // the same function, so an account whose claim was never stamped is
      // let in or kept out identically on both surfaces.
      let decoded;
      try {
        decoded = await requireRole(req, ["admin", "owner", "sales"]);
      } catch (e) {
        if (e && (e.status === 401 || e.status === 403)) {
          return res.status(e.status).json({
            ok: false,
            error: e.status === 403 ? "admin/sales only" : e.message,
            code: e.code || null,
          });
        }
        throw e;
      }

      const key = STRIPE_SECRET_KEY.value() || "";
      if (!key || key.startsWith("placeholder")) {
        return res.status(503).json({ok: false, error: "Stripe not configured — set STRIPE_SECRET_KEY and redeploy", code: "service"});
      }

      const {invoiceId, amount, label, clientName} = req.body || {};
      const cents = Math.round(Number(amount) * 100);
      if (!invoiceId || !Number.isFinite(cents) || cents < 100) {
        return res.status(400).json({ok: false, error: "invoiceId and amount (>= $1) required"});
      }
      if (cents > 5000000) {
        return res.status(400).json({ok: false, error: "amount above $50,000 sanity cap"});
      }

      const stripe = require("stripe")(key);
      // Never rejects — a settings-read failure resolves to today's literals
      // rather than failing the mint and leaving a customer unable to pay.
      const profile = await tenantProfile();
      const desc = String(label || `Invoice #${invoiceId}${bizSuffix(profile)}`).slice(0, 250);

      const link = await stripeMintLink(stripe, {
        cents,
        desc,
        metadata: {invoiceId: String(invoiceId), clientName: String(clientName || "").slice(0, 100)},
        confirmation: `Payment received — thank you! Your invoice is settled.${bizSuffix(profile)}`,
      });

      logger.info("stripe link created", {invoiceId, cents, link: link.id, by: decoded.email});
      return res.json({ok: true, url: link.url, linkId: link.id, amount: cents / 100});
    } catch (err) {
      logger.error("stripeCreatePaymentLink failed", err);
      // Stripe's SDK throws with `statusCode` (its HTTP status) and `code`
      // (its own error code); both ride through so the client classifies
      // the failure instead of reading a sentence. Anything without a code
      // is still a Stripe-side fault to the caller.
      return res.status(Number(err && err.statusCode) || 500).json({
        ok: false,
        error: err.message,
        code: (err && err.code) || "stripe",
      });
    }
  }
);

exports.stripeWebhook = onRequest(
  // Twilio + NOTIFY_PHONES bound so a paid quote DEPOSIT can ping Sam's cell
  // (owner-only rail — same one twilioInbound's forward uses). The invoice
  // path is unchanged and sends nothing.
  {secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER, NOTIFY_PHONES,
    VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY], invoker: "public"},
  async (req, res) => {
    try {
      // GET /stripeWebhook — operator diagnostic, added 2026-09-08 after the
      // signing secret was set three times with the wrong value and the
      // Firebase log CLI could not say which version the deployed revision
      // had pinned. Reports SHAPE only, never a byte of either secret. Stripe
      // only ever POSTs, and a live-mode endpoint has no "send test event",
      // so this is the one way to prove the binding without moving money.
      if (req.method === "GET") {
        const k = STRIPE_SECRET_KEY.value() || "";
        const w = STRIPE_WEBHOOK_SECRET.value() || "";
        return res.json({
          ok: true,
          key: k.startsWith("sk_live_") ? "live" : k.startsWith("sk_test_") ? "test" : "unset",
          signing: w.startsWith("whsec_") ? "set" : "unset",
        });
      }
      if (req.method !== "POST") return res.status(405).send("POST only");
      const key = STRIPE_SECRET_KEY.value() || "";
      const whsec = STRIPE_WEBHOOK_SECRET.value() || "";
      if (!key || key.startsWith("placeholder") || !whsec || whsec.startsWith("placeholder")) {
        logger.warn("stripeWebhook hit but Stripe not configured");
        return res.status(503).send("not configured");
      }
      const stripe = require("stripe")(key);

      let event;
      try {
        event = stripe.webhooks.constructEvent(
            req.rawBody, req.header("stripe-signature") || "", whsec);
      } catch (e) {
        logger.warn("stripeWebhook bad signature", {err: e.message});
        return res.status(400).send("bad signature");
      }

      // ── MONEY LEAVING ────────────────────────────────────────────────
      // A refund, a dispute or a chargeback is the same event to the ledger:
      // money that was counted has gone back. Until now every one of these
      // returned 200/"ignored" and the invoice kept saying paid, so revenue,
      // AR and the crew-payout base permanently counted money the business
      // gave back. Handled in its own function — same transaction, same wipe
      // guard, dedupe keyed on the charge/dispute id (never wall-clock) so
      // Stripe's three days of retries can only ever write the row once.
      if (MONEY_OUT_TYPES.has(event.type)) {
        return await handleStripeMoneyOut(stripe, event, res);
      }

      // The async-settlement counterpart to the settle gate below: the bank
      // debit that was pending has now FAILED, so nothing was ever recorded
      // and nothing needs unwinding — but the invoice Sam thinks is being
      // paid is not being paid, and that belongs on his phone. Owner-only
      // rail; the customer is never contacted.
      if (event.type === "checkout.session.async_payment_failed") {
        const s = event.data.object || {};
        const ref = s.metadata?.invoiceId
          ? "invoice " + s.metadata.invoiceId
          : (s.metadata?.quoteNum ? "quote " + s.metadata.quoteNum : "an unmatched checkout");
        logger.error("stripe DELAYED PAYMENT FAILED — nothing was recorded, the money never arrived", {
          session: s.id, invoiceId: s.metadata?.invoiceId || null, quoteNum: s.metadata?.quoteNum || null,
        });
        await notifyOwnerSMS(
          "PAYMENT FAILED: the bank payment for " + ref + " did not go through. " +
          "Nothing was marked paid - it still needs collecting.");
        return res.status(200).send("async payment failed");
      }

      // async_payment_succeeded is the SAME session id arriving days later
      // once a delayed method (pre-authorized debit) actually clears, so it
      // runs the identical reconcile path and the existing sessionId dedupe
      // makes the pair collapse to one payment row.
      if (event.type !== "checkout.session.completed" &&
          event.type !== "checkout.session.async_payment_succeeded") {
        return res.status(200).send("ignored");
      }
      const session = event.data.object;

      // ── SETTLE GATE ──────────────────────────────────────────────────
      // The old code took the mere EXISTENCE of a completed session as cash
      // in hand. Stripe fires checkout.session.completed with
      // payment_status:'unpaid' for delayed methods — pre-authorized debit is
      // the live Canadian case and it is a dashboard toggle, no code change
      // arms it — so an unsettled payment flipped the invoice paid, dropped
      // it off the chase queue and appended a payments row for money that had
      // not moved. Only "paid" is money.
      const settleStatus = session.payment_status;
      if (settleStatus === "unpaid") {
        // Honest, not optimistic: record NOTHING, leave the invoice open and
        // in the chase queue, and tell Sam a payment is in flight so he does
        // not chase a customer who has already pressed pay.
        logger.warn("stripe checkout completed but NOT settled — payment pending, nothing recorded", {
          session: session.id, invoiceId: session.metadata?.invoiceId || null,
          quoteNum: session.metadata?.quoteNum || null,
        });
        await notifyOwnerSMS(
          "PAYMENT PENDING: a bank payment was started for " +
          (session.metadata?.invoiceId ? "invoice " + session.metadata.invoiceId
            : (session.metadata?.quoteNum ? "quote " + session.metadata.quoteNum : "an unmatched checkout")) +
          " but has not cleared yet. The app will mark it paid when it does.");
        return res.status(200).send("pending settlement");
      }
      if (settleStatus === "no_payment_required") {
        // A zero-dollar checkout. Nothing moved, so nothing to record.
        logger.info("stripe checkout required no payment — nothing recorded", {session: session.id});
        return res.status(200).send("no payment required");
      }
      if (settleStatus != null && settleStatus !== "paid") {
        logger.error("stripe checkout has an UNRECOGNISED payment_status — refusing to record it as money", {
          session: session.id, payment_status: String(settleStatus).slice(0, 40),
        });
        return res.status(200).send("unsettled");
      }
      // settleStatus == null means the field is absent — an older pinned API
      // version or a hand-built payload. Fail SOFT exactly as stripeMintLink
      // does with `restrictions`: keep the pre-gate behaviour rather than
      // drop a real payment on the floor, but say so loudly.
      if (settleStatus == null) {
        logger.warn("stripe checkout carries no payment_status field — treating as settled (legacy shape)", {
          session: session.id,
        });
      }

      const invoiceId = session.metadata?.invoiceId;
      const quoteNum  = session.metadata?.quoteNum;
      const paidCents = session.amount_total ?? 0;
      if (!invoiceId && !quoteNum) {
        logger.warn("checkout completed without invoiceId/quoteNum metadata", {session: session.id});
        return res.status(200).send("no invoiceId");
      }

      // ── Quote deposits — links minted by quoteAccept carry quoteNum, not
      // invoiceId (there is no invoice yet; the deposit precedes the work).
      // Separate path because it stamps cwc/quotes, not the invoice book.
      if (!invoiceId && quoteNum) {
        return await reconcileQuoteDeposit(stripe, session, quoteNum, paidCents, res);
      }

      // Mark the invoice paid in the CRM (transaction against the fat doc)
      // + append a payment record. Mirrors markInvoicePaid's field shape.
      const nowIso = new Date().toISOString();
      const paidDollars = Math.round(Number(paidCents) || 0) / 100;
      let outcome = null;
      let guardTrip = null;
      try {
        await db.runTransaction(async (tx) => {
          outcome = null; // reset per attempt — Firestore re-runs this callback
          let partialPaid = null;   // running total after a PARTIAL card payment
          let partialOwing = null;  // what the customer still owes after it
          const ref = db.collection("cwc").doc("data");
          const snap = await tx.get(ref);
          if (!snap.exists) {
            // The whole CRM lives in this one doc. If it is missing we are
            // pointed at the wrong project/database — a merge:true write here
            // would CREATE it with one payment and an empty invoice book.
            const e = new Error("[stripeWebhook] cwc/data does not exist — refusing to create the CRM doc from a webhook");
            e.code = "wipe-guard";
            throw e;
          }
          const data = snap.data() || {};
          const payments = Array.isArray(data.payments) ? data.payments : [];

          // IDEMPOTENCY. Stripe delivers at-least-once and retries every
          // non-2xx for up to 3 days. The old code blind-pushed a payment row
          // each time, so a single retry double-counted real money in every
          // revenue total (the row id was deterministic, which made the
          // duplicate look legitimate instead of obviously broken).
          if (payments.some((p) => p && p.sessionId === session.id)) {
            outcome = {action: "already-reconciled"};
            return;
          }

          const invoices = Array.isArray(data.invoices) ? data.invoices : [];
          const idx = invoices.findIndex((inv) =>
            String(inv.id) === String(invoiceId) || String(inv.num) === String(invoiceId));
          const inv = idx >= 0 ? invoices[idx] : null;

          // Does this card payment actually settle the invoice? The link is
          // minted for the full grand total today, so normally yes — but the
          // old code flipped paid=true for ANY amount, so a deposit link or an
          // invoice edited upward after the link was sent silently marked a
          // part-paid invoice settled and dropped it out of the chase queue.
          const due = inv ? invoiceDueAmount(inv) : 0;
          const priorPaid = payments
            .filter((p) => p && String(p.invoiceId) === String(invoiceId))
            .reduce((s, p) => s + (Number(p.amount) || 0), 0);
          // due <= 0 means we could not read a total — keep the old behaviour
          // rather than guess. Only a PROVEN shortfall changes the outcome.
          const settles = !inv ? false
            : (due <= 0 ? true : (priorPaid + paidDollars) >= due - 0.05);

          // OVERPAYMENT. The invoice was already settled before this session
          // arrived, so this is real money that the business owes back. The
          // old code appended a second payment row and re-stamped paid=true —
          // silently, with no signal anywhere, while overwriting the original
          // paidAt. The row still gets written (money that moved must be
          // recorded, always) but it is FLAGGED, the invoice is left exactly
          // as it was, and Sam's phone rings — see the notify below.
          const alreadyPaid = !!(inv && (
            inv.paid === true || String(inv.payStatus || "").toLowerCase() === "paid"));

          const patch = {
            payments: [...payments, {
              id: "pay-stripe-" + session.id.slice(-10),
              invoiceId: isNaN(Number(invoiceId)) ? invoiceId : Number(invoiceId),
              amount: paidDollars,
              method: "card",
              processor: "stripe",
              sessionId: session.id,
              // The reversal keys. A refund or a chargeback arrives as a
              // CHARGE event carrying a payment_intent and nothing else that
              // points back here — without these stamped at settle time the
              // only way to find the row this reversal undoes is a live
              // Stripe lookup. Written now so the pair is reconcilable from
              // the ledger alone, forever.
              paymentIntent: stripeIdOf(session.payment_intent),
              paymentLinkId: stripeIdOf(session.payment_link),
              date: nowIso,
              ...(alreadyPaid ? {overpayment: true, needsRefund: true} : {}),
              _createdBy: "stripe-webhook",
            }],
          };
          // Only rewrite the invoice array when we actually changed a row —
          // no reason to merge-replace all 109 invoices on an unmatched or
          // partial payment, and nothing to change on one that was already
          // paid (re-stamping would destroy the real paidAt).
          if (inv && settles && !alreadyPaid) {
            // amountPaid is the running total received, and the partial branch
            // below now moves it, so the settle has to finish the job: an
            // invoice that took $50 by card and then the other $50 would
            // otherwise stay stamped "$50 received" on the customer's own page
            // while the CRM calls it paid. Additive on the row's own figure,
            // the same rule the partial uses, so a deposit that arrived by
            // e-transfer is counted once and only once.
            const settledPaid = Math.round(((Number(inv.amountPaid) || 0) + paidDollars) * 100) / 100;
            const next = invoices.slice();
            next[idx] = {
              ...inv,
              paid: true,
              paidAt: nowIso,
              payStatus: "paid",
              payMethod: "card",
              amountPaid: settledPaid,
              // LIFECYCLE, settled end. The link that collected this money is
              // now spent: stamped onto the invoice so the pair can always be
              // reconciled from the CRM alone, and marked inactive so nothing
              // in the app or the UI offers it again.
              stripeLinkActive: false,
              stripeLinkSessionId: session.id,
              stripeLinkSettledAt: nowIso,
              lastEditedAt: nowIso,
              lastEditedBy: "stripe-webhook",
            };
            patch.invoices = next;
            // Same field onto the share the customer actually reads. Field
            // level merge only: the share's shape is minted by store.svelte.js
            // and is not restated here.
            if (inv.shareId) {
              tx.set(db.collection("publicShares").doc(String(inv.shareId)),
                {amountPaid: settledPaid}, {merge: true});
            }
          } else if (inv && !settles && !alreadyPaid) {
            // PARTIAL. Money moved and the invoice stays open, but the row
            // must SAY so: amountPaid is the running total received on this
            // invoice (the same meaning QuoteDrill and the public invoice page
            // already read), so it is additive on the row's own figure, NOT
            // priorPaid + paidDollars. priorPaid counts card rows in
            // payments[] only; a deposit paid by e-transfer lives in
            // amountPaid and nowhere else, and forgetting it would tell the
            // customer's page they owe the deposit twice. stripeLinkActive
            // goes false because Stripe's completed_sessions one-shot closed
            // the link the moment this session completed (see the
            // deactivation below); the row must not offer a dead link.
            const runningPaid = Math.round(((Number(inv.amountPaid) || 0) + paidDollars) * 100) / 100;
            const next = invoices.slice();
            next[idx] = {
              ...inv,
              amountPaid: runningPaid,
              lastPartialAt: nowIso,
              stripeLinkActive: false,
              lastEditedAt: nowIso,
              lastEditedBy: "stripe-webhook",
            };
            patch.invoices = next;
            partialPaid = runningPaid;
            partialOwing = Math.max(0, Math.round((due - runningPaid) * 100) / 100);
            // The customer's own page renders from the publicShares snapshot,
            // so the figure it shows as received must move with the row.
            // Field-level merge only: the share's shape is minted by
            // store.svelte.js and is not restated here.
            if (inv.shareId) {
              tx.set(db.collection("publicShares").doc(String(inv.shareId)),
                {amountPaid: runningPaid}, {merge: true});
            }
          }
          assertNoArrayLoss(data, patch, "stripeWebhook");
          tx.set(ref, patch, {merge: true});
          outcome = {
            action: !inv ? "unmatched"
              : (alreadyPaid ? "overpaid" : (settles ? "paid" : "partial")),
            due, priorPaid, paidDollars,
            amountPaid: partialPaid,
            stillOwing: partialOwing,
            // Any link this invoice still carries — retired below when the
            // invoice settles, even if the customer paid through a DIFFERENT
            // link (an older mint still sitting in a text thread).
            linkId: inv ? (inv.stripeLinkId || null) : null,
          };
        });
      } catch (e) {
        if (e && e.code === "wipe-guard") guardTrip = e; else throw e;
      }

      if (guardTrip) {
        // 500 on purpose, unlike formspreeLead. Stripe's retry queue is the
        // right place for real money to sit: retries are bounded (3 days),
        // each one is a no-op because we refused to write, the failure is
        // visible in the Stripe dashboard's webhook log, and once the data
        // shape is fixed a retry reconciles for free. The payment link is
        // NOT deactivated on this path, so nothing is stranded.
        logger.error("stripeWebhook WIPE-GUARD TRIPPED — cwc/data untouched, payment NOT recorded", {
          reason: guardTrip.message, invoiceId, paid: paidDollars, session: session.id,
        });
        return res.status(500).send("guard: refused unsafe write");
      }

      // One link = one payment: deactivate so it can't be paid twice.
      // Runs on the duplicate-delivery path too — if the first delivery's
      // deactivation call failed, this is the retry that closes the link.
      if (session.payment_link) {
        try {
          await stripe.paymentLinks.update(session.payment_link, {active: false});
        } catch (e) {
          logger.warn("could not deactivate payment link", {err: e.message});
        }
      }

      // LIFECYCLE. A settled invoice must have NO live link, not just no live
      // copy of the one that happened to be used. Sam mints a link, the
      // amount changes, he mints again — two links, both payable, and the
      // completed_sessions one-shot only closes the one that was paid. The
      // invoice is settled now, so any link still stamped on it dies too.
      const staleLinkId = outcome && outcome.action === "paid" ? outcome.linkId : null;
      if (staleLinkId && staleLinkId !== session.payment_link) {
        try {
          await stripe.paymentLinks.update(staleLinkId, {active: false});
          logger.info("retired the invoice's other payment link on settle", {
            invoiceId, link: staleLinkId, paidVia: session.payment_link || null,
          });
        } catch (e) {
          logger.warn("could not deactivate the invoice's stamped payment link", {err: e.message});
        }
      }

      if (outcome && outcome.action === "already-reconciled") {
        logger.info("stripeWebhook duplicate delivery ignored", {invoiceId, session: session.id});
        return res.status(200).send("already reconciled");
      }

      if (outcome && outcome.action === "unmatched") {
        // Money arrived and we logged the payment, but no invoice carries
        // this id/num. Loud, because it needs a human.
        logger.error("stripe payment has NO matching invoice — payment recorded, nothing marked paid", {
          invoiceId, paid: paidDollars, session: session.id,
        });
      } else if (outcome && outcome.action === "partial") {
        // A partial payment used to be a log line and nothing else: the
        // invoice row was untouched, the link was already dead at Stripe, and
        // nobody was told. Money that moved is owner news on both rails, the
        // same as an overpayment. Owner-only; the customer is never
        // contacted, and both helpers swallow their own failures so neither
        // can make Stripe retry a webhook that already reconciled money.
        logger.error("stripe payment SHORT of the amount due — payment recorded, invoice left open", {
          invoiceId, paid: paidDollars, priorPaid: outcome.priorPaid, due: outcome.due,
          amountPaid: outcome.amountPaid, stillOwing: outcome.stillOwing, session: session.id,
        });
        // `settles` counts card rows only; amountPaid also carries a deposit
        // paid by e-transfer. When the running total now covers the invoice
        // the row is STILL left open (which figure settles an invoice is a
        // money definition and the owner's call), so the sentence says so
        // instead of reporting "$0.00 still owing" on an open invoice.
        const owing = Number(outcome.stillOwing);
        const covered = Number.isFinite(owing) && owing <= 0.05;
        const owingText = Number.isFinite(owing) ? owing.toFixed(2) : "the balance";
        const got = "Invoice " + invoiceId + " got $" + paidDollars.toFixed(2) + " by card";
        const rest = covered
          ? ". With what was already received that covers it, but the app left it open - mark it paid."
          : ", $" + owingText + " still owing. The card link is closed - send a new one for the rest when you are ready.";
        await notifyOwnerSMS("PARTIAL PAYMENT: " + got.charAt(0).toLowerCase() + got.slice(1) + rest);
        await sendPushToOwners("money", "Partial payment",
          got + (covered ? ". Covered by the running total; the invoice is still open." : ", $" + owingText + " still owing."),
          {id: "invoice:" + invoiceId, url: "/#/invoices?id=" + encodeURIComponent(String(invoiceId))});
      } else if (outcome && outcome.action === "overpaid") {
        // A second card payment landed on an invoice that was already settled.
        // The link's completed_sessions restriction should now make this
        // impossible on newly-minted links, but links minted before that
        // change are still live in customers' text threads — and either way,
        // money the business has to give back is not a log line. Owner-only
        // rail (NOTIFY_PHONES); the customer is never contacted. Failures
        // inside notifyOwnerSMS are swallowed there, so this cannot 500 the
        // webhook and cannot make Stripe retry.
        logger.error("stripe OVERPAYMENT — invoice was already paid; payment recorded and flagged for refund", {
          invoiceId, paid: paidDollars, priorPaid: outcome.priorPaid, due: outcome.due, session: session.id,
        });
        await notifyOwnerSMS(
          "OVERPAYMENT: invoice " + invoiceId + " was already paid and a card payment of $" +
          paidDollars.toFixed(2) + " came in on top. It needs refunding in Stripe - " +
          "the payment is logged in the app flagged needsRefund.");
      } else {
        logger.info("stripe payment reconciled", {invoiceId, paid: paidDollars, session: session.id});
        // Web Push copy — money landing is the one notification nobody minds.
        // The clean settle and the partial (above) push; unmatched/overpaid
        // are problem states that go through logger.error and (for
        // overpayment) the owner-SMS rail, and a cheerful buzz about a broken
        // payment would be a lie. Swallows failures internally — this can
        // never make Stripe retry a webhook that already reconciled money.
        await sendPushToOwners("money", "Payment received",
          "Invoice " + invoiceId + " paid $" + paidDollars.toFixed(2) + " by card.",
          {id: "invoice:" + invoiceId, url: "/#/invoices?id=" + encodeURIComponent(String(invoiceId))});
      }
      return res.status(200).send("ok");
    } catch (err) {
      logger.error("stripeWebhook failed", err);
      return res.status(500).send("error");
    }
  }
);

// ─────────────────────────────────────────────────────────────────────
// QUOTE ACCEPTANCE — the customer's "yes" stays in the software.
//
// /quoteAccept — unauthenticated POST. The share token IS the credential:
// 60 bits of crypto-random suffix (see randomShareSuffix in
// v2/src/lib/store.svelte.js) that was handed to exactly one customer over
// SMS/email. Possessing it proves you are the person Sam sent the quote to,
// the same way possessing an unsubscribe link proves you got the email.
// Precedent for unauthenticated Firestore writes from this file:
// formspreeLead (shared secret) and stripeWebhook (Stripe signature) — this
// endpoint's proof-of-identity is the token itself.
//
// THE COVENANT HOLDS. This function contacts no customer and books nothing.
// The only message it ever sends goes to NOTIFY_PHONES — Sam's own cell,
// the same owner-only rail twilioInbound's forward uses — and only because
// the CUSTOMER pressed a button. The deposit link is minted, never charged;
// the customer decides on Stripe's page. Scheduling stays 100% human.
// ─────────────────────────────────────────────────────────────────────

// Customer-facing refusal copy for this endpoint now lives in
// functions/tenant.js as `acceptMessages(profile)` — it names the operator
// ("Call or text Sam at (647) 561-9500"), so it belongs with the one reader
// that resolves who the operator is. Fallbacks are today's exact strings.

// ── Rate limiter — in-memory, per-instance ───────────────────────────────
// maxInstances is 5, so a determined abuser gets at most 5× these numbers.
// That is fine: the REAL locks are the unguessable 60-bit token (you cannot
// enumerate quotes to accept) and the single-transition idempotency below
// (one state flip and one owner SMS per quote, ever). This limiter exists so
// a stuck client retry loop or a scripted spray can't burn Firestore reads
// and function minutes for free.
const RL_WINDOW_MS     = 10 * 60 * 1000;
const RL_MAX_PER_IP    = 30;
const RL_MAX_PER_TOKEN = 10;
const rlBuckets = new Map(); // key → [hit timestamps]
function rateLimited(key, max) {
  const now = Date.now();
  let hits = rlBuckets.get(key);
  if (!hits) { hits = []; rlBuckets.set(key, hits); }
  while (hits.length && now - hits[0] > RL_WINDOW_MS) hits.shift();
  if (hits.length >= max) return true;
  hits.push(now);
  // Bound the map — a spray across many IPs must not become a memory leak.
  if (rlBuckets.size > 2000) {
    for (const [k, v] of rlBuckets) {
      if (!v.length || now - v[v.length - 1] > RL_WINDOW_MS) rlBuckets.delete(k);
    }
    // Still huge after pruning dead keys? Forgetting counters costs a few
    // extra served requests; an unbounded map costs the instance.
    if (rlBuckets.size > 4000) rlBuckets.clear();
  }
  return false;
}

// ── Money — mirrors QuotePublic.svelte's ladder EXACTLY ─────────────────
// The customer accepted the number the PAGE showed them, so this math must
// reproduce that page FOR EVERY LINE SHAPE the data actually carries.
//
// THE MIRROR. Each helper below is a hand-port of a client-side function that
// cannot be imported here (that side is ESM, this file is CommonJS). A
// divergence between a pair is, by construction, a money bug:
//
//   quoteLineAmount(it)          ↔ format.js  lineAmountOf
//   quoteDiscountValue(it,gross) ↔ format.js  discountValueOf
//   quoteSubtotalParts(rows)     ↔ format.js  subtotalBreakdown
//   quoteTaxTotals(sub,…)        ↔ format.js  invoiceTotals
//   quoteHstRate(q)              ↔ format.js  hstRateOf   ← THE 0..0.5 clamp
//   quoteMenuRate(it)            ↔ QuotePublic menuRateOf
//   isQuoteTierLine/OptionLine   ↔ QuotePublic isTierLine / isOptionLine
//   activeQuoteTier(q,items)     ↔ QuotePublic activeTierOf
//   activeQuoteRows(…)           ↔ QuotePublic activeQuoteItems
//   computeQuoteMoney(q,sel)     ↔ QuotePublic computeQuoteTotals + the
//                                   deposit ladder derived below it
//
// WHAT THE OLD MATH GOT WRONG (all three billed a number nobody agreed to):
//   (a) a stamped `amount` of 0 was returned VERBATIM, and the fallback read
//       only `it.rate` — so a catalog row, a percent-discount row and any
//       legacy `price`/`unit`-shaped row billed $0. format.lineAmountOf's
//       rule is "a TRUTHY stamped amount wins, otherwise qty × rate", with
//       the full `amount ?? total` / `rate ?? price ?? unit` chains.
//   (b) percent discounts resolved against a gross that EXCLUDED the ticked
//       add-ons, which were then added after tax — while the customer's page
//       puts ticked add-ons INSIDE the gross the discount bites. A 10%-off
//       quote with a $100 ticked add-on accepted ~$11 above what was read.
//   (c) `typeof q.hstRate === "number"` accepts NaN (typeof NaN is "number")
//       and a percent-shaped 13, so one bad field could gross a document up
//       1300% or poison the total to NaN.
//
// Amounts are still computed HERE from the stored quote. NOTHING in the
// request can name, raise or lower a price — see reconcileAcceptTotal below
// for the one place a request-supplied figure is read at all, and note that
// it can only ever REFUSE the accept, never move the number.
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Mirrors format.hstRateOf. A rate is usable only as a real number in
// 0..0.5; NaN, a percent-shaped 13 and a missing field all fall back to the
// compiled 13%. A legitimate 0 (tax-exempt override) IS honoured.
const QUOTE_HST_RATE = 0.13;
function quoteHstRate(q) {
  const n = Number(q?.hstRate);
  return (Number.isFinite(n) && n >= 0 && n <= 0.5) ? n : QUOTE_HST_RATE;
}

// Mirrors format.lineAmountOf. A TRUTHY stamped amount wins; otherwise
// qty × rate, across every field-name generation in the data.
function quoteLineAmount(it) {
  const stamped = Number(it?.amount ?? it?.total);
  if (stamped) return stamped;
  const qty = Number(it?.qty ?? it?.quantity) || 1;
  const rate = Number(it?.rate ?? it?.price ?? it?.unit) || 0;
  return qty * rate;
}

// Mirrors format.discountValueOf. Discount rows carry POSITIVE magnitudes
// and are SUBTRACTED; percent rows resolve against the supplied gross, so two
// stacked percentages each bite the same base rather than compounding.
function quoteDiscountValue(it, gross) {
  if (it?.percent) {
    return (Number(gross) || 0) * (Number(it?.rate ?? it?.price) || 0) / 100;
  }
  return Number(it?.amount ?? it?.total) || Number(it?.rate ?? it?.price) || 0;
}

function isQuoteDiscountRow(it) {
  return (it?.kind || "item") === "discount";
}

// Mirrors format.subtotalBreakdown. Discount rows are excluded from the
// additive pass and then subtracted — summing them additively does not merely
// ignore a discount, it CHARGES it. No intermediate rounding: the page rounds
// only hst and grand, and rounding earlier drifts by a cent on long quotes.
function quoteSubtotalParts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const discountRows = [];
  let gross = 0;
  for (const it of list) {
    if (!it) continue;
    if (isQuoteDiscountRow(it)) { discountRows.push(it); continue; }
    gross += quoteLineAmount(it);
  }
  if (discountRows.length === 0) return {gross, discount: 0, subtotal: gross};
  let discount = 0;
  for (const it of discountRows) discount += quoteDiscountValue(it, gross);
  return {
    gross,
    discount,
    // Floored at 0 — an over-large discount can never produce a negative bill.
    subtotal: discount > 0 ? Math.max(0, gross - discount) : gross,
  };
}

// Mirrors format.invoiceTotals.
function quoteTaxTotals(subtotal, withHst, rate) {
  const sub = Number(subtotal) || 0;
  if (!withHst) return {subtotal: sub, hst: 0, grand: r2(sub)};
  const hst = r2(sub * rate);
  return {subtotal: sub, hst, grand: r2(sub + hst)};
}

// ── Tier / add-on line shapes — mirrors QuotePublic's module script ──────
// A flagged line's rate/amount are DERIVED, not authoritative: an inactive
// tier or add-on row is persisted as rate:0/amount:0 with its menu price
// parked in `optRate`. Reading the stamped 0 is why a ticked add-on that was
// not already selected billed nothing.
const QUOTE_TIER_KEYS = ["good", "better", "best"];

function isQuoteOptionLine(it) {
  return it?.optional === true && !isQuoteDiscountRow(it);
}
function isQuoteTierLine(it) {
  return !!it && QUOTE_TIER_KEYS.includes(it.tier) &&
    !isQuoteDiscountRow(it) && it.optional !== true;
}
// Mirrors QuotePublic.menuRateOf — optRate wins for flagged lines so an
// inactive row's zeroed rate can never be mistaken for its price.
function quoteMenuRate(it) {
  const r = Number(it?.optRate);
  if (Number.isFinite(r)) return r;
  return Number(it?.rate ?? it?.price) || 0;
}

// Mirrors QuotePublic.quoteTierKeys / activeTierOf. The stamped
// q.selectedTier wins when its lines exist; otherwise the package whose lines
// carry money (bundle share docs copy items but not selectedTier); otherwise
// the first package present. Null when the quote has no tier lines at all.
function quoteTierKeysOf(items) {
  const list = Array.isArray(items) ? items : [];
  const present = new Set();
  for (const it of list) if (isQuoteTierLine(it)) present.add(it.tier);
  return QUOTE_TIER_KEYS.filter((k) => present.has(k));
}
function activeQuoteTier(q, items) {
  const keys = quoteTierKeysOf(items);
  if (keys.length === 0) return null;
  if (keys.includes(q?.selectedTier)) return q.selectedTier;
  const list = Array.isArray(items) ? items : [];
  const live = keys.find((k) => list.some((it) =>
    isQuoteTierLine(it) && it.tier === k &&
    ((Number(it.rate) || 0) !== 0 || (Number(it.amount) || 0) !== 0)));
  return live || keys[0];
}

// The identity an optional line answers to when the customer ticks it. This
// is the contract with the public page: send back `key`, falling back to
// `id`, falling back to the description string.
function optionalLineKey(it) {
  return String(it?.key ?? it?.id ?? it?.description ?? "");
}

// Mirrors QuotePublic.activeQuoteItems: the rows a given selection actually
// bills, MENU-priced, so a drifted doc still prices the way the page does.
// `addOnKeys === null` means "read the persisted `selected` flags" — that is
// the DEFAULT configuration, i.e. the one the stamped grand was computed from.
// An array (even an empty one) is the customer's explicit, complete tick set.
function activeQuoteRows(items, tier, addOnKeys) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  for (const it of list) {
    if (!it) continue;
    if (!isQuoteDiscountRow(it)) {
      if (isQuoteTierLine(it) && it.tier !== tier) continue;
      if (isQuoteOptionLine(it)) {
        const on = addOnKeys
          ? addOnKeys.includes(optionalLineKey(it))
          : it.selected === true;
        if (!on) continue;
      }
    }
    if (isQuoteTierLine(it) || isQuoteOptionLine(it)) {
      const qty = Number(it.qty) || 1;
      const rate = quoteMenuRate(it);
      out.push({...it, rate, amount: qty * rate});
    } else {
      out.push(it);
    }
  }
  return out;
}

// sel: { optionKey, addOns, tier } — all validated by validateSelection.
// Pass {} for the DEFAULT/persisted configuration (the baseline the stamped
// grand and the customer's snapshot were computed from).
function computeQuoteMoney(q, sel) {
  const s = sel || {};
  const items = Array.isArray(q?.items) ? q.items : [];
  const hstRate = quoteHstRate(q);
  const withHst = q?.includeHst !== false;
  const addOnKeys = Array.isArray(s.addOns) ? s.addOns : null;

  // Chosen package on the q.options channel (a separate vocabulary from the
  // items-level `tier` flags below — see validateSelection). Its `grand` is
  // stored tax-in; when absent, compute from the option's own items.
  const opt = s.optionKey && Array.isArray(q?.options)
    ? q.options.find((o) => o && String(o.key ?? o.label) === s.optionKey)
    : null;

  let total;
  if (opt) {
    const ticked = items.filter((it) => isQuoteOptionLine(it) && (addOnKeys
      ? addOnKeys.includes(optionalLineKey(it))
      : it.selected === true));
    // Menu-priced, for the same reason activeQuoteRows is: an inactive add-on
    // carries a zeroed rate/amount with its real price in optRate.
    const tickedNet = ticked.reduce(
      (sum, it) => sum + (Number(it.qty) || 1) * quoteMenuRate(it), 0);
    const g = Number(opt.grand);
    let base;
    if (Number.isFinite(g) && g > 0) {
      base = g;
    } else {
      const parts = quoteSubtotalParts(Array.isArray(opt.items) ? opt.items : []);
      base = quoteTaxTotals(parts.subtotal, withHst, hstRate).grand;
    }
    // The package total already carries its own tax, so the add-ons are taxed
    // separately rather than folded into a second gross.
    total = r2(base + tickedNet + (withHst ? r2(tickedNet * hstRate) : 0));
  } else if (q?.totalOverride != null) {
    // Parity with QuotePublic: an override IS the grand, full stop. The page
    // hides the package/add-on choosers whenever an override is in play
    // (`interactive` requires totalOverride == null), so the customer cannot
    // have ticked anything on top of it — the old "add-ons ride on top" rule
    // billed persisted-selected add-ons the customer never re-agreed to.
    // `!= null` with a `|| 0` coercion, not a finiteness test: that is the
    // page's own rule, and an override of exactly $0 (a freebie / warranty
    // re-do) is a legitimate answer.
    total = r2(Number(q.totalOverride) || 0);
  } else if (items.length > 0) {
    const tier = s.tier != null ? s.tier : activeQuoteTier(q, items);
    const parts = quoteSubtotalParts(activeQuoteRows(items, tier, addOnKeys));
    total = quoteTaxTotals(parts.subtotal, withHst, hstRate).grand;
  } else {
    // Legacy rows with no items array — the stamped grand is all there is,
    // and it is also exactly what the customer's page shows: PublicApp pins
    // the displayed figure to the snapshot's grand via totalOverride whenever
    // the rows it can reconstruct don't reach it (PublicApp.svelte:184-195).
    total = r2(Number(q?.grand) || Number(q?.totalOverride) || 0);
  }

  // Deposit ladder — same precedence as the page (QuotePublic depositAmt): a
  // stamped PERCENTAGE wins so the deposit moves with an upgraded total, and
  // only then the flat stamped amount. The old order was inverted, so a quote
  // carrying both billed a deposit computed for a different configuration.
  const depositPct = Number(q?.depositPct) || 0;
  const deposit = depositPct > 0
    ? r2(total * depositPct / 100)
    : r2(Number(q?.deposit) || 0);
  const hasLadder = deposit > 0 && deposit < total;
  return {
    total,
    deposit: hasLadder ? deposit : 0,
    balance: hasLadder ? r2(total - deposit) : 0,
    hasLadder,
  };
}

// ── Selection validation ────────────────────────────────────────────────
// Everything the customer ticked is validated against what the QUOTE
// actually carries — unknown keys are silently dropped, so nothing
// customer-typed lands on the quote doc except their name (clamped) and the
// decline note (clamped). A request cannot invent an option, a price, or a
// field the quote never offered.
function validateSelection(q, body) {
  const sel = {optionKey: null, addOns: [], tier: null};
  const rawKey = typeof body?.optionKey === "string" ? body.optionKey.slice(0, 80) : "";
  if (rawKey && Array.isArray(q?.options)) {
    const hit = q.options.find((o) => o && String(o.key ?? o.label) === rawKey);
    if (hit) sel.optionKey = String(hit.key ?? hit.label);
  }
  const rawAdd = Array.isArray(body?.addOns) ? body.addOns.slice(0, 24) : [];
  const optionalKeys = (Array.isArray(q?.items) ? q.items : [])
    .filter((it) => it && it.optional === true)
    .map(optionalLineKey);
  for (const a of rawAdd) {
    const key = String(a == null ? "" : a).slice(0, 160);
    if (optionalKeys.includes(key) && !sel.addOns.includes(key)) sel.addOns.push(key);
  }
  // The items-level package the customer chose. QuoteDrill encodes tiers as
  // `tier` flags ON THE LINES, not as q.options entries, so for those quotes
  // the page can only report the choice through its audit copy
  // (`body.selection.tier` — QuotePublic serverTierKey returns null when
  // q.options is absent). This is a SELECTION, not a price: it is validated
  // against the tier keys the quote's own items carry and dropped otherwise,
  // exactly like addOns. Without it the server billed the DEFAULT package
  // while the customer read the one they picked.
  const rawTier = typeof body?.selection?.tier === "string"
    ? body.selection.tier.slice(0, 40) : "";
  if (rawTier && quoteTierKeysOf(q?.items).includes(rawTier)) sel.tier = rawTier;
  return sel;
}

// ── Snapshot reconciliation — the accept must bill the page that was read ─
// The customer's document renders from the publicShares SNAPSHOT, never from
// cwc/quotes, and PublicApp pins the displayed figure to that snapshot's
// stamped `grand` whenever the rows it can reconstruct don't reach it
// (PublicApp.svelte:184-195, a 2-cent threshold — the same threshold used
// here, since both sides are cent-quantized and "more than a cent" apart
// means 2 cents apart). So for the DEFAULT configuration the number on the
// customer's screen is the snapshot's grand, always.
//
// If the live quote no longer prices to that figure, the quote was edited
// after the link went out — and per Round-1 P1-6 a sales-role re-mint of the
// share doc silently fails, so the customer is still holding the old page.
// Accepting would stamp an acceptedTotal, ring Sam with a number, and mint a
// Stripe deposit link for cents the customer never agreed to. That is the one
// outcome worth failing closed on: refuse, tell them the pricing changed and
// name a human, and ring Sam so the job is not lost to a dead end.
function snapshotGrandOf(share, isBundle, num) {
  if (!share) return null;
  let g;
  if (isBundle) {
    const row = (Array.isArray(share.quotes) ? share.quotes : [])
      .find((x) => x && Number(x.num ?? x.id) === num);
    g = Number(row?.grand);
  } else {
    g = Number(share.grand);
  }
  // 0 / missing / NaN → no usable baseline. Fail OPEN: a legacy snapshot with
  // no stamped grand must not become an un-acceptable quote.
  return (Number.isFinite(g) && g > 0) ? g : null;
}

// "More than a cent" on cent-quantized money.
function centsApart(a, b) {
  return Math.abs(Math.round((Number(a) || 0) * 100) -
                  Math.round((Number(b) || 0) * 100));
}

// Returns null when the accept may proceed, or {kind, server, customer} when
// it must be refused.
//
// TWO INDEPENDENT CHECKS, BOTH REFUSAL-ONLY:
//  1. baseline vs snapshot — server-side both ends (the live quote's default
//     configuration against the frozen share doc). This is the load-bearing
//     one and it reads nothing from the request.
//  2. this accept's total vs the page's own audit copy of what it displayed
//     (`body.selection.grand`, which QuotePublic has always sent for exactly
//     this purpose — "in place so a stricter one can refuse on drift without
//     this page changing"). THE REQUEST STILL CANNOT NAME A PRICE: this value
//     is never assigned to anything, never stamped, never sent to Stripe. It
//     can only make the accept FAIL. A caller who lies about it refuses their
//     own acceptance, which is not an attack.
function reconcileAcceptTotal(preQ, share, isBundle, num, money, body) {
  const snapGrand = snapshotGrandOf(share, isBundle, num);
  if (snapGrand != null) {
    const baseline = computeQuoteMoney(preQ, {});
    if (centsApart(baseline.total, snapGrand) > 1) {
      return {kind: "snapshot", server: baseline.total, customer: snapGrand};
    }
  }
  const pageGrand = Number(body?.selection?.grand);
  if (Number.isFinite(pageGrand) && pageGrand > 0 &&
      centsApart(money.total, pageGrand) > 1) {
    return {kind: "page", server: money.total, customer: pageGrand};
  }
  return null;
}

// ── Expiry — mirrors QuotePublic's validity logic ───────────────────────
// Explicit `expires` date wins; otherwise issue date + 30 days. Compared in
// America/Toronto (the page compares in the customer's local day; the
// function runs in UTC — Toronto is where every customer of this business
// lives, so it is the honest clock).
function torontoToday() {
  return new Intl.DateTimeFormat("en-CA", {timeZone: "America/Toronto"}).format(new Date());
}
function isoDay(v) {
  if (v == null || v === "") return "";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v));
  if (m) return m[1];
  const d = new Date(v);
  return isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}
function quoteExpiryDay(q) {
  const explicit = isoDay(q?.expires);
  if (explicit) return explicit;
  const issue = isoDay(q?.date) || isoDay(q?._createdAt) || isoDay(q?.createdAt);
  if (!issue) return null; // no dates at all — treat as evergreen, accept it
  const d = new Date(issue + "T12:00:00Z");
  if (isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + 30);
  return d.toISOString().slice(0, 10);
}

// ── Owner notification — Sam's cell(s), never a customer ────────────────
// Same rail, format rules and response-ordering reasoning as twilioInbound's
// forward: plain text (carrier filters kill emoji/URLs/branded prefixes),
// awaited BEFORE the response (Gen 2 may freeze the instance the moment the
// response flushes), capped so a hung Twilio call can't eat the deadline.
// A notify failure is logged loudly and never fails the caller's request.
async function notifyOwnerSMS(text, budgetMs = 5000) {
  const notifyList = (NOTIFY_PHONES.value() || "")
    .split(",")
    .map((s) => normalizePhone(s.trim()))
    .filter(Boolean);
  const twSid = TWILIO_ACCOUNT_SID.value();
  const twToken = TWILIO_AUTH_TOKEN.value();
  const twFrom = TWILIO_FROM_NUMBER.value();
  if (!notifyList.length || !twSid || !twToken || !twFrom) {
    logger.warn("notifyOwnerSMS: Twilio/NOTIFY_PHONES not configured — owner not pinged", {
      preview: String(text).slice(0, 80),
    });
    return;
  }
  const tw = twilio(twSid, twToken);
  const body320 = String(text).slice(0, 320);
  const work = Promise.all(notifyList.map(async (dst) => {
    try {
      const m = await tw.messages.create({from: twFrom, to: dst, body: body320});
      logger.info("notifyOwnerSMS queued", {toTail: phoneTail(dst), sid: m.sid});
      // METER — `sms.out.notifyOwner`. One event per recipient, per call site,
      // and there are twelve call sites. This was the single largest unmetered
      // outbound surface in the tree: `.slice(0, 320)` is FIVE UCS-2 segments,
      // it is invisible to the operator because nothing renders it, and until
      // this line nothing counted it either. `m.numSegments` is Twilio's own
      // count, so the UCS-2 case is priced instead of guessed.
      await meterEvent("out", {
        toE164: dst, reportedSegments: m && m.numSegments, body: body320, sendClass: "ops",
      });
    } catch (e) {
      logger.warn("notifyOwnerSMS failed", {toTail: phoneTail(dst), err: e.message});
    }
  }));
  let timer = null;
  try {
    await Promise.race([
      work,
      new Promise((resolve) => {
        timer = setTimeout(() => {
          logger.warn("notifyOwnerSMS exceeded budget — continuing without it");
          resolve();
        }, budgetMs);
      }),
    ]);
  } catch (e) {
    logger.warn("notifyOwnerSMS batch error", {err: e.message});
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── Web Push fan-out — the phone when the app is CLOSED ─────────────────
// notifyOwnerSMS above reaches Sam's cell as a TEXT, which costs a metered
// segment per recipient per event and arrives in the message thread, not the
// notification shade. This is the free sibling: standard Web Push (RFC 8030,
// via the `web-push` lib — no FCM SDK) to every subscription the app has
// registered in `pushSubs`, honouring each subscription's category picks and
// quiet hours SERVER-side, because a closed app cannot decline anything.
//
// Same delivery covenant as every rail in this file:
//   • never throws — a push failure may not 500 a webhook or retry a customer
//   • awaited by callers BEFORE the response (Gen 2 freeze rule), capped by
//     the same budget pattern notifyOwnerSMS uses
//   • plain-ASCII discipline on what it says (pushCore.shapePushPayload
//     strips emoji — one voice with the SMS forward)
//   • dead endpoints are struck and pruned (three consecutive 404/410s →
//     doc deleted) so the loop never pays for uninstalled phones forever
//
// The payload's data.id speaks the in-app layer's id vocabulary
// ('thread:<id>', 'lead:<id>') so the EXISTING sw.js notificationclick
// handler — via the frozen 'CWC_NOTIFICATION_CLICK' protocol — deep-links
// without a byte of change, and data.url is the path the SW opens when no
// window exists at all.
async function sendPushToOwners(category, title, body, data, budgetMs = 5000) {
  const pub = VAPID_PUBLIC_KEY.value() || "";
  const priv = VAPID_PRIVATE_KEY.value() || "";
  if (!pub || !priv) {
    // Not configured is a normal state (see the RUNBOOK at the secret
    // definitions) — one info line, never a warning storm.
    logger.info("sendPushToOwners: VAPID keys unset — web push disarmed", {category});
    return;
  }

  let snap;
  try {
    snap = await db.collection("pushSubs").get();
  } catch (e) {
    logger.warn("sendPushToOwners: pushSubs read failed", {err: e.message});
    return;
  }
  if (snap.empty) return;

  // Required lazily: web-push pulls in its crypto deps only on the events
  // that actually fan out, and a require failure (bad install) degrades to a
  // logged miss instead of a function that will not load.
  let webpush;
  try {
    webpush = require("web-push");
    webpush.setVapidDetails("mailto:collingwoodwindows@gmail.com", pub, priv);
  } catch (e) {
    logger.error("sendPushToOwners: web-push unavailable", {err: e.message});
    return;
  }

  const payload = JSON.stringify(pushCore.shapePushPayload(category, title, body, data));
  const nowMs = Date.now();

  const work = Promise.all(snap.docs.map(async (doc) => {
    const d = doc.data() || {};
    if (!pushCore.wantsCategory(d, category)) return;
    // Quiet hours are enforced HERE, in the subscription's own window
    // (default 21:00–07:00 America/Toronto), because the client that set
    // them may be a phone that is off in a drawer.
    if (pushCore.inQuietHours(nowMs, d.quiet, d.tz)) return;
    const sub = d.sub;
    if (!sub || typeof sub.endpoint !== "string" || !sub.endpoint) return;
    try {
      // TTL one hour: a text about a customer message is history after that,
      // and a phone that reconnects tomorrow must not receive last night.
      await webpush.sendNotification(sub, payload, {TTL: 3600});
      if (Number(d.failCount) > 0) {
        await doc.ref.set({failCount: 0}, {merge: true}).catch(() => {});
      }
    } catch (e) {
      const decision = pushCore.pruneDecision(e && e.statusCode, Number(d.failCount) || 0);
      if (decision.action === "delete") {
        // Third consecutive GONE — the browser unsubscribed (PWA removed,
        // site data cleared). Prune, and say so: a phone going silent with
        // no log line is how trust in this channel dies.
        try { await doc.ref.delete(); } catch (e2) { /* next event retries */ }
        logger.warn("sendPushToOwners: pruned dead subscription", {
          doc: doc.id.slice(0, 8), status: e && e.statusCode, uid: d.uid || null,
        });
      } else if (decision.action === "fail") {
        await doc.ref.set({failCount: decision.failCount}, {merge: true}).catch(() => {});
        logger.info("sendPushToOwners: endpoint gone — strike recorded", {
          doc: doc.id.slice(0, 8), status: e && e.statusCode, failCount: decision.failCount,
        });
      } else {
        // Transient (429/5xx/timeout) or our payload's fault (413/400) —
        // never the subscriber's; no strike.
        logger.warn("sendPushToOwners: send failed", {
          doc: doc.id.slice(0, 8), status: (e && e.statusCode) || null, err: e && e.message,
        });
      }
    }
  }));

  // Same budget pattern as notifyOwnerSMS, same reason: a hung push service
  // may not eat a webhook deadline.
  let timer = null;
  try {
    await Promise.race([
      work,
      new Promise((resolve) => {
        timer = setTimeout(() => {
          logger.warn("sendPushToOwners exceeded budget — continuing without it");
          resolve();
        }, budgetMs);
      }),
    ]);
  } catch (e) {
    logger.warn("sendPushToOwners batch error", {err: e.message});
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ─────────────────────────────────────────────────────────────────────
// /registerPush — the app registers (or removes) this device's Web Push
// subscription. Body: { action: 'subscribe'|'unsubscribe', sub, categories,
// quiet }. Auth: Firebase Bearer ID token, verified exactly as twilioSend
// does — and ONLY that: there is deliberately no shared-secret fallback,
// because the only caller is the signed-in app (v2/src/lib/push.js).
//
// One doc per subscription ENDPOINT (sha256 of the endpoint URL — see
// pushCore.endpointDocId), so re-registering upserts instead of duplicating
// and a phone can never buzz twice for one text.
// ─────────────────────────────────────────────────────────────────────
exports.registerPush = onRequest(
  {invoker: "public"},
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", corsOriginOrDefault(req.header("origin") || ""));
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ok: false, error: "POST only"});

    try {
      // ── Bearer ID token — the twilioSend pattern, without its legacy
      // fallback branch (nothing but the app ever calls this).
      const bearer = (req.header("authorization") || "").replace(/^Bearer\s+/i, "");
      if (!bearer) return res.status(401).json({ok: false, error: "missing token"});
      let authedUser = null;
      try {
        const decoded = await admin.auth().verifyIdToken(bearer);
        authedUser = {uid: decoded.uid, email: decoded.email || ""};
      } catch (e) {
        logger.warn("registerPush: invalid Bearer token", {err: e.message});
        return res.status(401).json({ok: false, error: "invalid token"});
      }

      const {action, sub, categories, quiet} = req.body || {};
      const endpoint = sub && typeof sub.endpoint === "string" ? sub.endpoint : "";
      const docId = pushCore.endpointDocId(endpoint);
      if (!docId) return res.status(400).json({ok: false, error: "missing subscription endpoint"});
      const ref = db.collection("pushSubs").doc(docId);

      if (action === "unsubscribe") {
        await ref.delete();
        logger.info("registerPush: subscription removed", {doc: docId.slice(0, 8), uid: authedUser.uid});
        return res.json({ok: true, removed: true});
      }

      // subscribe / preference update (the client re-POSTs the whole shape
      // whenever a toggle or a quiet-hours time changes).
      const keys = (sub && sub.keys) || {};
      if (typeof keys.p256dh !== "string" || !keys.p256dh ||
          typeof keys.auth !== "string" || !keys.auth) {
        return res.status(400).json({ok: false, error: "malformed subscription (missing keys)"});
      }

      const now = admin.firestore.FieldValue.serverTimestamp();
      const existing = await ref.get();
      const row = {
        uid: authedUser.uid,
        email: authedUser.email,
        // Stored EXACTLY the shape web-push consumes; nothing extra from the
        // request body is written through.
        sub: {
          endpoint,
          expirationTime: sub.expirationTime ?? null,
          keys: {p256dh: keys.p256dh, auth: keys.auth},
        },
        categories: pushCore.normalizeCategories(categories),
        quiet: pushCore.normalizeQuiet(quiet),
        tz: pushCore.DEFAULT_TZ,
        lastSeenAt: now,
        failCount: 0,
      };
      if (!existing.exists) row.createdAt = now;
      await ref.set(row, {merge: true});

      logger.info("registerPush: subscription saved", {
        doc: docId.slice(0, 8), uid: authedUser.uid,
        categories: row.categories || "all", quiet: row.quiet,
      });
      return res.json({ok: true});
    } catch (err) {
      logger.error("registerPush failed", err);
      return res.status(500).json({ok: false, error: err.message});
    }
  }
);

// ─────────────────────────────────────────────────────────────────────
// /quoteAccept — POST { token, decision, name, num?, optionKey?, addOns?,
//                       reason?, note? }
//
//   token     the ?share= token off the customer's own link (quote_* or
//             bundle_*) — validated against publicShares, never trusted raw
//   decision  "accept" | "decline" — anything else is a 400
//   name      the typed name (required to accept; the signature line)
//   num       quote number — REQUIRED for bundle_* tokens (which quote in
//             the bundle), optional cross-check for quote_* tokens
//   optionKey / addOns   the ticked tier + à-la-carte lines, validated
//             against the quote's own options/optional items
//   reason / note        decline only: one of price|competitor|timing|other,
//             plus a free-text note (clamped)
//
// Full contract: docs/quote-acceptance.md.
// ─────────────────────────────────────────────────────────────────────
exports.quoteAccept = onRequest(
  {
    // VAPID bound so a customer's yes reaches the owner's phone through Web
    // Push as well as the metered SMS rail — the quote path was the one
    // owner event that never pushed.
    secrets: [TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER, NOTIFY_PHONES, STRIPE_SECRET_KEY,
      VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY],
    invoker: "public",
  },
  async (req, res) => {
    const origin = req.header("origin") || "";
    res.set("Access-Control-Allow-Origin", corsOriginOrDefault(origin));
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ok: false, code: "method", message: "POST only"});

    // The refusal copy names the operator, so it needs the tenant profile —
    // but the rate limiter below deliberately answers the cheapest refusals
    // BEFORE any Firestore read, and that ordering is what stops a scripted
    // spray burning reads for free. So: start from the CACHED profile (no
    // read, compiled literals on a cold instance) and upgrade to the
    // authoritative one at the point we were going to hit Firestore anyway.
    let profile = tenantProfileSync();
    let ACCEPT_MSG = acceptMessages(profile);

    try {
      // ── Rate limits — cheapest checks first, before any Firestore read ──
      const ip = String(req.header("x-forwarded-for") || req.ip || "").split(",")[0].trim();
      if (rateLimited("ip:" + ip, RL_MAX_PER_IP)) {
        logger.warn("quoteAccept: IP rate-limited", {ip});
        return res.status(429).json({ok: false, code: "rate-limited", message: ACCEPT_MSG.rateLimited});
      }

      const body = (req.body && typeof req.body === "object" && !Array.isArray(req.body)) ? req.body : {};
      const token = String(body.token || "").trim().slice(0, 200);
      // publicShares ids are quote_* / bundle_* / inv_* — only the first two
      // can ever accept, and anything else was never handed to a customer.
      if (!/^(quote|bundle)_\w+$/i.test(token)) {
        return res.status(400).json({ok: false, code: "bad-token", message: ACCEPT_MSG.badLink});
      }
      if (rateLimited("tok:" + token, RL_MAX_PER_TOKEN)) {
        // tokenPrefix, never the token: the random suffix IS the credential
        // that accepts the quote, and Cloud Logging is not a secret store.
        logger.warn("quoteAccept: token rate-limited", {token: tokenPrefix(token), ip});
        return res.status(429).json({ok: false, code: "rate-limited", message: ACCEPT_MSG.rateLimited});
      }

      // Strict decision — defaulting garbage to "accept" would let a typo'd
      // client accept a quote its user never agreed to.
      const decision = body.decision === "accept" ? "accept"
        : body.decision === "decline" ? "decline" : null;
      if (!decision) {
        return res.status(400).json({ok: false, code: "bad-decision", message: "decision must be accept or decline"});
      }
      const name = clampField(String(body.name == null ? "" : body.name).trim(), 120);
      if (decision === "accept" && !name) {
        return res.status(400).json({ok: false, code: "name-required", message: ACCEPT_MSG.nameRequired});
      }
      const DECLINE_REASONS = new Set(["price", "competitor", "timing", "other"]);
      const declineReason = DECLINE_REASONS.has(body.reason) ? body.reason : "";
      const declineNote = clampField(String(body.note == null ? "" : body.note).trim(), 300);

      // Past the free checks — this request has earned a Firestore read, so
      // resolve the operator for real. tenantProfile() never rejects; the
      // worst case is the same compiled literals we already had.
      profile = await tenantProfile();
      ACCEPT_MSG = acceptMessages(profile);

      // ── 1. The token IS the credential — it must name a real share doc ──
      const shareRef = db.collection("publicShares").doc(token);
      const shareSnap = await shareRef.get();
      if (!shareSnap.exists) {
        logger.warn("quoteAccept: unknown token", {token: tokenPrefix(token), ip});
        return res.status(404).json({ok: false, code: "bad-token", message: ACCEPT_MSG.badLink});
      }
      const share = shareSnap.data() || {};
      const isBundle = share.kind === "bundle" || /^bundle_/i.test(token);
      let num;
      if (isBundle) {
        // A bundle is several quotes behind one token — the caller must say
        // which, and it must actually BE in this bundle.
        num = Number(body.num);
        const inBundle = Array.isArray(share.quotes) &&
          share.quotes.some((x) => x && Number(x.num ?? x.id) === num);
        if (!Number.isFinite(num) || !inBundle) {
          return res.status(400).json({ok: false, code: "bad-quote", message: ACCEPT_MSG.badLink});
        }
      } else {
        num = Number(share.num ?? (String(token).match(/^quote_0*(\d+)/i) || [])[1]);
        if (!Number.isFinite(num)) {
          return res.status(400).json({ok: false, code: "bad-quote", message: ACCEPT_MSG.badLink});
        }
        // When the caller echoes the num it read off the page, it must agree.
        if (body.num != null && Number(body.num) !== num) {
          return res.status(400).json({ok: false, code: "bad-quote", message: ACCEPT_MSG.badLink});
        }
      }

      // ── 2. Pre-read for polite refusals + the deposit-link decision.
      // The transaction below re-checks everything; this read exists so a
      // settled/expired quote refuses WITHOUT burning a Stripe API call.
      const quotesRef = db.collection("cwc").doc("quotes");
      const preSnap = await quotesRef.get();
      const preQuotes = preSnap.exists && Array.isArray(preSnap.data().quotes)
        ? preSnap.data().quotes : [];
      const preQ = preQuotes.find((x) => x && Number(x.num ?? x.id) === num);
      if (!preQ) {
        logger.error("quoteAccept: token resolves to a quote missing from cwc/quotes", {
          token: tokenPrefix(token), num,
        });
        return res.status(404).json({ok: false, code: "not-found", message: ACCEPT_MSG.notFound});
      }

      const preStatus = String(preQ.status || "draft");
      if (preStatus === "accepted") {
        // Double-tap / re-open. Idempotent: nothing to redo, no second SMS,
        // hand back the deposit link the first accept minted.
        if (decision === "accept") {
          return res.json({ok: true, status: "accepted", already: true, num,
            depositUrl: preQ.depositLinkUrl || null, message: ACCEPT_MSG.acceptedAlready});
        }
        return res.status(409).json({ok: false, code: "settled", message: ACCEPT_MSG.acceptedNoDecline});
      }
      if (preStatus === "declined") {
        if (decision === "decline") {
          return res.json({ok: true, status: "declined", already: true, num, message: ACCEPT_MSG.declinedThanks});
        }
        return res.status(409).json({ok: false, code: "settled", message: ACCEPT_MSG.declinedAlready});
      }
      const expiry = quoteExpiryDay(preQ);
      if (expiry && expiry < torontoToday()) {
        return res.status(409).json({ok: false, code: "expired", message: ACCEPT_MSG.expired});
      }

      const sel = validateSelection(preQ, body);
      const money = computeQuoteMoney(preQ, sel);
      const nowIso = new Date().toISOString();

      // ── 2b. The number on the page must be the number we bill ──────────
      // Accept only. A decline is never blocked by price drift — saying no to
      // a stale quote is a perfectly good answer and refusing it would strand
      // the customer with no way to respond at all.
      //
      // Placed BEFORE the Stripe mint so a refused accept cannot leave a live
      // deposit link behind, and before the transaction so nothing flips.
      if (decision === "accept") {
        const drift = reconcileAcceptTotal(preQ, share, isBundle, num, money, body);
        if (drift) {
          logger.error("quoteAccept REFUSED — stored quote no longer prices to the page the customer read", {
            num, token: tokenPrefix(token), check: drift.kind,
            serverTotal: drift.server, pageTotal: drift.customer, ip,
          });
          // Owner-only rail, same one the wipe-guard quarantine uses. The
          // customer just tried to say yes and got a wall; Sam needs to know
          // inside a minute, not at the next dashboard glance. notifyOwnerSMS
          // swallows its own failures, so this cannot 500 the request.
          await notifyOwnerSMS(
            "Quote " + num + " could NOT be accepted: their page shows $" +
            Number(drift.customer).toFixed(2) + " but the quote now prices at $" +
            Number(drift.server).toFixed(2) + ". " + (name || "The customer") +
            " tried to accept - re-send the quote link and call them.");
          return res.status(409).json({
            ok: false, code: "price-changed", message: ACCEPT_MSG.priceChanged,
          });
        }
      }

      // ── 3. Deposit link — minted BEFORE the transaction (a Stripe call
      // inside a tx would fire once per retry) and reconciled after it. The
      // link is a URL the customer MAY choose to pay on Stripe's page —
      // nothing is charged here, ever.
      let depositUrl = preQ.depositLinkUrl || null;
      let depositLinkId = preQ.depositLinkId || null;
      let mintedFresh = false;
      if (decision === "accept" && money.hasLadder && !depositUrl) {
        const key = STRIPE_SECRET_KEY.value() || "";
        const cents = Math.round(money.deposit * 100);
        if (!key || key.startsWith("placeholder")) {
          logger.warn("quoteAccept: Stripe not configured — accepting without a deposit link", {num});
        } else if (cents < 100 || cents > 5000000) {
          // Same $1–$50k sanity rails as stripeCreatePaymentLink.
          logger.warn("quoteAccept: deposit outside sanity caps — accepting without a link", {num, cents});
        } else {
          try {
            const stripe = require("stripe")(key);
            const link = await stripeMintLink(stripe, {
              cents,
              // ITEM 6 — this string is the STATEMENT DESCRIPTOR the customer's
              // bank prints. `profile.businessName` falls back to the compiled
              // literal, so CWC's descriptor is byte-identical; a second
              // operator no longer bills their customer under a company that
              // customer has never heard of. `depositSuffix` degrades to an
              // empty string rather than ever emitting the word "null".
              desc: `Deposit — quote #${num}${bizSuffix(profile)}`,
              metadata: {
                quoteNum: String(num),
                kind: "deposit",
                clientName: String(share.clientName || preQ.clientName || preQ.contactName || "").slice(0, 100),
              },
              confirmation: `Deposit received — thank you! We'll be in touch to confirm your date.${bizSuffix(profile)}`,
            });
            depositUrl = link.url;
            depositLinkId = link.id;
            mintedFresh = true;
          } catch (e) {
            // The acceptance matters more than the link. Record the yes; Sam
            // can send a payment link by hand.
            logger.error("quoteAccept: deposit link mint failed — accepting without it", {num, err: e.message});
          }
        }
      }

      // ── 4. The transaction — ONE state transition, wipe-guarded ──
      // Re-reads and re-checks status inside the tx, so two racing accepts
      // resolve to exactly one flip; the loser lands in "already".
      let outcome = null;
      let guardTrip = null;
      await db.runTransaction(async (tx) => {
        outcome = null; // reset per attempt — Firestore re-runs this callback
        const snap = await tx.get(quotesRef);
        const shareTx = await tx.get(shareRef);
        const raw = snap.exists ? (snap.data() || {}) : {};
        const quotes = Array.isArray(raw.quotes) ? raw.quotes : [];
        const idx = quotes.findIndex((x) => x && Number(x.num ?? x.id) === num);
        if (idx < 0) { outcome = {action: "vanished"}; return; }
        const q = quotes[idx];
        const status = String(q.status || "draft");
        if (status === "accepted") {
          outcome = decision === "accept"
            ? {action: "already", depositUrl: q.depositLinkUrl || null}
            : {action: "settled"};
          return;
        }
        if (status === "declined") {
          outcome = decision === "decline" ? {action: "already-declined"} : {action: "settled"};
          return;
        }

        const next = quotes.slice();
        if (decision === "accept") {
          next[idx] = {
            ...q,
            status: "accepted",
            acceptedAt: nowIso, // setQuoteStatus parity: `<status>At` stamp
            acceptedBy: name,
            acceptedVia: "share-link",
            selectedOption: sel.optionKey,
            acceptedOptions: sel.addOns,
            // The items-level package the customer chose (QuoteDrill's `tier`
            // encoding, the channel q.options does not cover). acceptedTotal
            // is computed for THIS package, so without the stamp the record
            // would carry a total nobody could explain. New field, no existing
            // reader — deliberately NOT `selectedTier`, because the persisted
            // items still carry the previous package's rate/amount and only a
            // human re-applying the selection in QuoteDrill can reconcile that.
            ...(sel.tier ? {acceptedTier: sel.tier} : {}),
            acceptedTotal: money.total,
            ...(money.hasLadder ? {depositDue: money.deposit} : {}),
            ...(depositUrl ? {depositLinkUrl: depositUrl, depositLinkId} : {}),
            lastEditedAt: nowIso,
            lastEditedBy: "quoteAccept-fn",
            updatedAt: Date.now(),
          };
        } else {
          next[idx] = {
            ...q,
            status: "declined",
            declinedAt: nowIso,
            ...(name ? {declinedBy: name} : {}),
            ...(declineReason ? {declineReason} : {}),
            ...(declineNote ? {declineNote} : {}),
            declinedVia: "share-link",
            lastEditedAt: nowIso,
            lastEditedBy: "quoteAccept-fn",
            updatedAt: Date.now(),
          };
        }
        const patch = {quotes: next};
        // Edit-in-place of one row — a shrink here means the read shape was
        // wrong. Same guard, same reasoning as formspreeLead/stripeWebhook.
        assertNoArrayLoss(raw, patch, "quoteAccept");
        tx.set(quotesRef, patch, {merge: true});

        // Mirror the decision onto the share doc so the customer's link
        // renders the settled state on every future open. Quote tokens take
        // a scalar merge; bundle tokens carry the quote inside an array, so
        // that stamp is wipe-guarded like any other array write.
        const sraw = shareTx.exists ? (shareTx.data() || {}) : {};
        if (isBundle) {
          const sq = Array.isArray(sraw.quotes) ? sraw.quotes.slice() : [];
          const si = sq.findIndex((x) => x && Number(x.num ?? x.id) === num);
          if (si >= 0) {
            sq[si] = {
              ...sq[si],
              status: decision === "accept" ? "accepted" : "declined",
              ...(decision === "accept" ? {acceptedAt: nowIso, acceptedBy: name} : {declinedAt: nowIso}),
            };
            const spatch = {quotes: sq, updatedAt: Date.now()};
            assertNoArrayLoss(sraw, spatch, "quoteAccept");
            tx.set(shareRef, spatch, {merge: true});
          }
        } else {
          tx.set(shareRef, {
            status: decision === "accept" ? "accepted" : "declined",
            ...(decision === "accept"
              ? {acceptedAt: nowIso, acceptedBy: name, ...(depositUrl ? {depositLinkUrl: depositUrl} : {})}
              : {declinedAt: nowIso}),
            updatedAt: Date.now(),
          }, {merge: true});
        }
        outcome = {action: decision === "accept" ? "accepted" : "declined"};
      }).catch((e) => {
        if (e && e.code === "wipe-guard") guardTrip = e; else throw e;
      });

      if (guardTrip) {
        // The customer DID say yes (or no). The array write was refused
        // because the quotes read back smaller than they should — the same
        // failure mode that destroyed 27 leads on 2026-05-15. Losing the
        // customer's answer to protect the array, silently, would trade one
        // disaster for another. So: park the decision where nothing can eat
        // it, ring Sam's phone, and tell the customer their answer was
        // received — because it WAS, by a human. What we never do is retry
        // the array write against the same broken read shape, and we never
        // return an error that makes the page tell the customer to try again
        // into the same wall. (200 not 500 — formspreeLead's reasoning.)
        // The customer's name goes to acceptQuarantine (below), not here.
        logger.error("quoteAccept WIPE-GUARD TRIPPED — cwc/quotes untouched, decision quarantined", {
          reason: guardTrip.message, token: tokenPrefix(token), num, decision,
        });
        let quarantineId = null;
        try {
          const qref = db.collection("acceptQuarantine").doc();
          await qref.set({
            reason: guardTrip.message,
            token, num, decision,
            name: name || "",
            selectedOption: sel.optionKey,
            acceptedOptions: sel.addOns,
            acceptedTier: sel.tier,
            total: money.total,
            deposit: money.deposit,
            depositLinkUrl: depositUrl || null,
            declineReason: declineReason || null,
            declineNote: declineNote || null,
            receivedAt: nowIso,
            recovered: false,
          });
          quarantineId = qref.id;
        } catch (e2) {
          // Last resort ONLY — same reasoning as formspreeLead's: a decision
          // that exists nowhere else has to exist here or it is gone.
          logger.error("quoteAccept: quarantine write ALSO failed — decision exists only in this log entry", {
            err: e2.message, token, num, decision, name,
          });
        }
        await notifyOwnerSMS(
          "Quote " + num + " " + (decision === "accept" ? "ACCEPTED" : "declined") +
          " by " + (name || "customer") +
          " but the app could not save it - check acceptQuarantine in Firestore and set the quote by hand.");
        await sendPushToOwners("quote",
          "Quote " + num + " " + (decision === "accept" ? "accepted" : "declined") + " by " + (name || "customer"),
          "The app could not save it. Check acceptQuarantine in Firestore and set the quote by hand.",
          {id: "quote:" + num, url: "/#/quotes?id=" + encodeURIComponent(String(num))});
        return res.json({
          ok: true,
          status: decision === "accept" ? "accepted" : "declined",
          already: false,
          recorded: "quarantined",
          quarantined: quarantineId,
          num,
          depositUrl: decision === "accept" ? (depositUrl || null) : null,
          message: decision === "accept" ? ACCEPT_MSG.acceptedThanks : ACCEPT_MSG.declinedThanks,
        });
      }

      if (!outcome || outcome.action === "vanished") {
        return res.status(404).json({ok: false, code: "not-found", message: ACCEPT_MSG.notFound});
      }
      if (outcome.action === "already") {
        // The race variant of the double-tap: both requests passed the
        // pre-read, one flip won. No second SMS; hand back the WINNING
        // accept's deposit link and retire the orphan this request minted.
        if (mintedFresh && depositLinkId && outcome.depositUrl !== depositUrl) {
          try {
            const stripe = require("stripe")(STRIPE_SECRET_KEY.value());
            await stripe.paymentLinks.update(depositLinkId, {active: false});
          } catch (e) {
            logger.warn("quoteAccept: could not retire orphan deposit link", {err: e.message});
          }
        }
        return res.json({ok: true, status: "accepted", already: true, num,
          depositUrl: outcome.depositUrl || null, message: ACCEPT_MSG.acceptedAlready});
      }
      if (outcome.action === "already-declined") {
        return res.json({ok: true, status: "declined", already: true, num, message: ACCEPT_MSG.declinedThanks});
      }
      if (outcome.action === "settled") {
        return res.status(409).json({ok: false, code: "settled",
          message: decision === "accept" ? ACCEPT_MSG.declinedAlready : ACCEPT_MSG.acceptedNoDecline});
      }

      // ── 5. Fresh transition — tell Sam. Fires exactly once per quote,
      // because only ONE request ever gets outcome "accepted"/"declined".
      if (outcome.action === "accepted") {
        await notifyOwnerSMS(
          "Quote " + num + " accepted by " + name +
          " - total $" + money.total.toFixed(2) +
          (money.hasLadder
            ? (depositUrl
              ? ", deposit link for $" + money.deposit.toFixed(2) + " is on their screen"
              : ", deposit $" + money.deposit.toFixed(2) + " to collect")
            : "") +
          // Which package they picked, on either encoding channel. Sam has to
          // build the job from this, so an upgraded accept must say so.
          (sel.optionKey || sel.tier ? " (" + (sel.optionKey || sel.tier) + ")" : ""));
        // Same fact on the closed-app rail. One line: the total, the deposit
        // state, the package — what the owner builds the job from.
        await sendPushToOwners("quote", "Quote " + num + " accepted by " + name,
          "Total $" + money.total.toFixed(2) +
          (money.hasLadder
            ? (depositUrl
              ? ", deposit link for $" + money.deposit.toFixed(2) + " is on their screen"
              : ", deposit $" + money.deposit.toFixed(2) + " to collect")
            : "") +
          (sel.optionKey || sel.tier ? " (" + (sel.optionKey || sel.tier) + ")" : "") + ".",
          {id: "quote:" + num, url: "/#/quotes?id=" + encodeURIComponent(String(num))});
        logger.info("quoteAccept: accepted", {
          num, token: tokenPrefix(token), total: money.total, deposit: money.deposit, ip,
        });
        return res.json({
          ok: true, status: "accepted", already: false, num,
          total: money.total,
          deposit: money.deposit,
          balance: money.balance,
          depositUrl: depositUrl || null,
          message: ACCEPT_MSG.acceptedThanks,
        });
      }
      await notifyOwnerSMS(
        "Quote " + num + " declined" + (name ? " by " + name : "") +
        (declineReason ? " - " + declineReason : "") +
        (declineNote ? ": " + declineNote.slice(0, 80) : ""));
      await sendPushToOwners("quote", "Quote " + num + " declined" + (name ? " by " + name : ""),
        (declineReason ? String(declineReason) : "No reason given.") +
        (declineNote ? " " + String(declineNote).slice(0, 80) : ""),
        {id: "quote:" + num, url: "/#/quotes?id=" + encodeURIComponent(String(num))});
      logger.info("quoteAccept: declined", {num, token: tokenPrefix(token), reason: declineReason, ip});
      return res.json({ok: true, status: "declined", already: false, num, message: ACCEPT_MSG.declinedThanks});
    } catch (err) {
      logger.error("quoteAccept failed", err);
      return res.status(500).json({ok: false, code: "error", message: ACCEPT_MSG.error});
    }
  }
);

// ─────────────────────────────────────────────────────────────────────
// Quote-deposit reconciliation — called by stripeWebhook for sessions whose
// metadata carries quoteNum (links minted by quoteAccept). Appends ONE
// payment row to cwc/data (kind:"deposit", keyed by quoteNum — payments'
// only heavy client reader filters on invoiceId, so a deposit row simply
// never matches an invoice) and stamps depositPaid onto the quote row in
// cwc/quotes. One transaction across both docs; both patches wipe-guarded.
// ─────────────────────────────────────────────────────────────────────
async function reconcileQuoteDeposit(stripe, session, quoteNum, paidCents, res) {
  const nowIso = new Date().toISOString();
  const paidDollars = Math.round(Number(paidCents) || 0) / 100;
  let outcome = null;
  let guardTrip = null;
  try {
    await db.runTransaction(async (tx) => {
      outcome = null; // reset per attempt — Firestore re-runs this callback
      const dataRef = db.collection("cwc").doc("data");
      const quotesRef = db.collection("cwc").doc("quotes");
      const dataSnap = await tx.get(dataRef);
      const quotesSnap = await tx.get(quotesRef);
      if (!dataSnap.exists) {
        // Same refusal as the invoice path: a missing CRM doc means we are
        // pointed somewhere wrong — never create it from a webhook.
        const e = new Error("[stripeWebhook] cwc/data does not exist — refusing to create the CRM doc from a webhook");
        e.code = "wipe-guard";
        throw e;
      }
      const data = dataSnap.data() || {};
      const payments = Array.isArray(data.payments) ? data.payments : [];

      // Stripe delivers at-least-once — sessionId is the dedupe key, exactly
      // as on the invoice path. A retry is a no-op, money counts once.
      if (payments.some((p) => p && p.sessionId === session.id)) {
        outcome = {action: "already-reconciled"};
        return;
      }

      const patch = {
        payments: [...payments, {
          id: "pay-stripe-" + session.id.slice(-10),
          quoteNum: isNaN(Number(quoteNum)) ? quoteNum : Number(quoteNum),
          kind: "deposit",
          amount: paidDollars,
          method: "card",
          processor: "stripe",
          sessionId: session.id,
          // Reversal keys — see the invoice path. A refunded deposit arrives
          // as a charge event and this is the only thread back to the quote.
          paymentIntent: stripeIdOf(session.payment_intent),
          paymentLinkId: stripeIdOf(session.payment_link),
          date: nowIso,
          _createdBy: "stripe-webhook",
        }],
      };
      assertNoArrayLoss(data, patch, "stripeWebhook");
      tx.set(dataRef, patch, {merge: true});

      // Stamp the quote row so the drill can show "deposit paid" and Sam
      // knows the date is safe to book. Missing row is loud, not fatal —
      // the money is already recorded above.
      const qraw = quotesSnap.exists ? (quotesSnap.data() || {}) : {};
      const quotes = Array.isArray(qraw.quotes) ? qraw.quotes : [];
      const idx = quotes.findIndex((q) => q && Number(q.num ?? q.id) === Number(quoteNum));
      if (idx >= 0) {
        const next = quotes.slice();
        next[idx] = {
          ...next[idx],
          depositPaid: true,
          depositPaidAt: nowIso,
          depositSessionId: session.id,
          lastEditedAt: nowIso,
          lastEditedBy: "stripe-webhook",
          updatedAt: Date.now(),
        };
        const qpatch = {quotes: next};
        assertNoArrayLoss(qraw, qpatch, "stripeWebhook");
        tx.set(quotesRef, qpatch, {merge: true});
      }
      outcome = {action: idx >= 0 ? "deposit-recorded" : "deposit-unmatched", paidDollars};
    });
  } catch (e) {
    if (e && e.code === "wipe-guard") guardTrip = e; else throw e;
  }

  if (guardTrip) {
    // 500 on purpose — same reasoning as the invoice path: Stripe's bounded
    // retry queue is the right place for real money to wait while the data
    // shape gets fixed. We refused to write, so the retry is a clean run.
    logger.error("stripeWebhook WIPE-GUARD TRIPPED on quote deposit — nothing written", {
      reason: guardTrip.message, quoteNum, paid: paidDollars, session: session.id,
    });
    return res.status(500).send("guard: refused unsafe write");
  }

  // One link = one payment — deposit links close after paying, retries
  // included (if the first delivery's deactivation failed, this closes it).
  if (session.payment_link) {
    try {
      await stripe.paymentLinks.update(session.payment_link, {active: false});
    } catch (e) {
      logger.warn("could not deactivate deposit link", {err: e.message});
    }
  }

  if (outcome && outcome.action === "already-reconciled") {
    logger.info("stripeWebhook duplicate deposit delivery ignored", {quoteNum, session: session.id});
    return res.status(200).send("already reconciled");
  }
  if (outcome && outcome.action === "deposit-unmatched") {
    logger.error("quote deposit paid but NO quote carries this num — payment recorded, nothing stamped", {
      quoteNum, paid: paidDollars, session: session.id,
    });
  } else {
    logger.info("quote deposit reconciled", {quoteNum, paid: paidDollars, session: session.id});
  }
  // The moment a deposit clears is the moment Sam can book the date — that
  // news belongs on his phone, not in a dashboard he'll open Sunday.
  // Owner-only rail (NOTIFY_PHONES); the customer is never messaged.
  await notifyOwnerSMS(
    "Deposit paid on quote " + quoteNum + " - $" + paidDollars.toFixed(2) +
    (outcome && outcome.action === "deposit-unmatched"
      ? " (no matching quote - check the dashboard)"
      : ". Date can be booked."));
  return res.status(200).send("ok");
}

// ─────────────────────────────────────────────────────────────────────
// MONEY LEAVING — refunds, disputes, chargebacks.
//
// Everything above this line records money ARRIVING. Until now that was the
// whole story the app could tell: a refund or a chargeback left `paid:true`,
// `paidAt`, `payMethod:'card'` and the payments row fully intact, so revenue
// totals, AR and the crew-payout base permanently counted money the business
// had given back — with the only trace in the Stripe dashboard. An invoice
// that still says paid after a chargeback is a number Sam bills his year on.
//
// THREE RULES THIS CODE OBEYS.
//
//   1. IDEMPOTENT ON THE OBJECT, NEVER ON THE CLOCK. Stripe retries a
//      non-2xx for three days and can redeliver at any time. Every branch
//      keys on the charge id or the dispute id and writes only the DELTA
//      between what Stripe says has been reversed in total and what the
//      ledger has already recorded for that key. A redelivery computes a
//      delta of zero and writes nothing; a second partial refund computes
//      only the new slice. Two events for the same dispute
//      (`created` and `funds_withdrawn`) collapse to one row for the same
//      reason — they share a dedupe key.
//
//   2. THE ROW IS ALWAYS WRITTEN, THE STAMP IS BEST-EFFORT. If the reversal
//      cannot be matched to an invoice or a quote, the negative payment row
//      still lands, flagged `unmatched`/`needsReview`. Money that moved is
//      recorded, always; a reversal we could not attribute is a review item,
//      not a silence.
//
//   3. NEVER 500 EXCEPT ON THE WIPE GUARD. A reversal we cannot resolve
//      returns 200 with a loud log and an owner SMS. Returning 500 would put
//      the whole endpoint into Stripe's failure backoff — and a disabled
//      endpoint takes the SETTLE path down with it, which is a far worse
//      outcome than one refund that needs a human eye.
//
// THE COVENANT HOLDS: the only message any of this sends goes to
// NOTIFY_PHONES — Sam's own cell. No customer is ever contacted.
// ─────────────────────────────────────────────────────────────────────

// OWNER ACTION: these event types must be ticked on the endpoint in the
// Stripe dashboard (Developers → Webhooks → the cwc endpoint → "Select
// events"). A handler nobody enabled is theatre — see the report.
const MONEY_OUT_TYPES = new Set([
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
  "charge.dispute.closed",
]);

// Stripe returns either a bare id string or an expanded object depending on
// the API version and the expand list. Both shapes reach the same field.
function stripeIdOf(v) {
  if (!v) return null;
  if (typeof v === "string") return v;
  if (typeof v === "object" && v.id) return String(v.id);
  return null;
}

function centsToDollars(c) {
  return Math.round(Number(c) || 0) / 100;
}

// One shape for every money-out event, so the handler below has no per-type
// branching. `targetDollars` is always the RUNNING TOTAL Stripe says has been
// reversed for this key — never an increment — which is what makes the delta
// dedupe in the transaction both idempotent and correct for partial refunds.
function reversalPlan(event) {
  const o = (event && event.data && event.data.object) || {};
  const t = event ? event.type : "";

  if (t === "charge.refunded") {
    return {
      group: "refund", label: "refund", sign: -1,
      keyField: "chargeId", keyVal: stripeIdOf(o.id),
      chargeId: stripeIdOf(o.id), disputeId: null,
      paymentIntent: stripeIdOf(o.payment_intent),
      metadata: o.metadata || {},
      // amount_refunded is cumulative across every refund on the charge.
      targetDollars: centsToDollars(o.amount_refunded),
    };
  }

  // created, funds_withdrawn and closed-as-lost share a key ON PURPOSE.
  // Stripe pulls the money the moment a dispute opens, and WHICH of these an
  // account receives is a dashboard setting — keying all three on the dispute
  // id means whichever arrives first records the reversal and the rest are
  // no-ops. That is also the safety net for a half-configured endpoint: tick
  // only one of the three and the chargeback still lands in the ledger.
  if (t === "charge.dispute.created" || t === "charge.dispute.funds_withdrawn" ||
      (t === "charge.dispute.closed" && String(o.status || "") === "lost")) {
    return {
      group: "dispute", label: "chargeback", sign: -1,
      keyField: "disputeId", keyVal: stripeIdOf(o.id),
      chargeId: stripeIdOf(o.charge), disputeId: stripeIdOf(o.id),
      paymentIntent: stripeIdOf(o.payment_intent),
      metadata: o.metadata || {},
      targetDollars: centsToDollars(o.amount),
      disputeStatus: String(o.status || ""),
      reason: String(o.reason || "").slice(0, 60),
    };
  }

  // The dispute was won — Stripe gives the money back. Same collapse trick:
  // funds_reinstated and a closed/won both land on one key.
  if (t === "charge.dispute.funds_reinstated" ||
      (t === "charge.dispute.closed" && String(o.status || "") === "won")) {
    return {
      group: "dispute-reinstated", label: "chargeback reversed", sign: 1,
      keyField: "disputeId", keyVal: stripeIdOf(o.id),
      chargeId: stripeIdOf(o.charge), disputeId: stripeIdOf(o.id),
      paymentIntent: stripeIdOf(o.payment_intent),
      metadata: o.metadata || {},
      targetDollars: centsToDollars(o.amount),
      disputeStatus: String(o.status || ""),
    };
  }

  // Closed on any other status — an early-fraud warning that resolved, a
  // withdrawn complaint. No money moved either way, so there is nothing to
  // record; only an outcome worth reporting.
  if (t === "charge.dispute.closed") {
    return {
      group: "dispute-closed", label: "dispute closed", sign: 0, stampOnly: true,
      chargeId: stripeIdOf(o.charge), disputeId: stripeIdOf(o.id),
      disputeStatus: String(o.status || ""),
    };
  }

  return null;
}

// Which invoice (or quote) does this reversal undo? A charge event points
// back only through the payment intent, so this walks three sources, cheapest
// first, and returns null when none of them answer.
//   THROWS only on a live Stripe API failure — the caller treats that the
//   same as unmatched (see rule 3 above) but logs it differently.
async function resolveReversalTarget(stripe, plan) {
  const snap = await db.collection("cwc").doc("data").get();
  const raw = snap.exists ? (snap.data() || {}) : {};
  const payments = Array.isArray(raw.payments) ? raw.payments : [];
  // Reversal rows carry the same charge id, so they are excluded — resolving
  // off one would chase our own tail instead of the original payment.
  const originals = payments.filter((p) => p && !p.reversalGroup);

  // 1. The ledger. Rows written since the reversal keys landed carry
  //    paymentIntent, so the common case needs no Stripe call at all.
  let pi = plan.paymentIntent;
  const hit = originals.find((p) =>
    (pi && p.paymentIntent === pi) || (plan.chargeId && p.chargeId === plan.chargeId));
  if (hit) {
    return {
      invoiceId: hit.invoiceId ?? null,
      quoteNum: hit.quoteNum ?? null,
      sessionId: hit.sessionId || null,
      via: "ledger",
    };
  }

  // 2. Metadata carried by the charge/dispute itself.
  const md = plan.metadata || {};
  if (md.invoiceId || md.quoteNum) {
    return {
      invoiceId: md.invoiceId ?? null, quoteNum: md.quoteNum ?? null,
      sessionId: null, via: "metadata",
    };
  }

  // 3. Ask Stripe. Payments recorded BEFORE the reversal keys existed carry
  //    only a sessionId, so walk payment_intent → checkout session → the
  //    metadata the link was minted with. This is the path that makes every
  //    historical payment in the book refundable-with-attribution.
  if (!pi && plan.chargeId) {
    const charge = await stripe.charges.retrieve(plan.chargeId);
    pi = stripeIdOf(charge && charge.payment_intent);
  }
  if (!pi) return null;
  const list = await stripe.checkout.sessions.list({payment_intent: pi, limit: 1});
  const s = list && Array.isArray(list.data) ? list.data[0] : null;
  if (!s) return null;
  const byId = originals.find((p) => p && p.sessionId === s.id);
  return {
    invoiceId: (s.metadata && s.metadata.invoiceId) ?? byId?.invoiceId ?? null,
    quoteNum: (s.metadata && s.metadata.quoteNum) ?? byId?.quoteNum ?? null,
    sessionId: s.id,
    via: "stripe",
  };
}

async function handleStripeMoneyOut(stripe, event, res) {
  const plan = reversalPlan(event);
  if (!plan) return res.status(200).send("ignored");

  if (plan.stampOnly) {
    logger.warn("stripe dispute closed", {
      dispute: plan.disputeId, status: plan.disputeStatus, charge: plan.chargeId,
    });
    await notifyOwnerSMS(
      "Stripe dispute closed as " + (plan.disputeStatus || "unknown") +
      ". No money moved on this one, so nothing in the app changed.");
    return res.status(200).send("dispute closed");
  }

  if (!(plan.targetDollars > 0)) {
    logger.info("stripe reversal event carried no amount — nothing to record", {
      type: event.type, key: plan.keyVal,
    });
    return res.status(200).send("no amount");
  }

  let target = null;
  let lookupErr = null;
  try {
    target = await resolveReversalTarget(stripe, plan);
  } catch (e) {
    lookupErr = e;
    logger.error("stripe reversal: target lookup FAILED — recording it unmatched", {
      type: event.type, key: plan.keyVal, err: e.message,
    });
  }

  const invoiceId = target && target.invoiceId != null ? target.invoiceId : null;
  const quoteNum  = target && target.quoteNum  != null ? target.quoteNum  : null;
  const matched   = invoiceId != null || quoteNum != null;

  const nowIso = new Date().toISOString();
  let outcome = null;
  let guardTrip = null;
  try {
    await db.runTransaction(async (tx) => {
      outcome = null; // reset per attempt — Firestore re-runs this callback
      const dataRef = db.collection("cwc").doc("data");
      const quotesRef = db.collection("cwc").doc("quotes");
      // Every read first: a Firestore transaction refuses a read after a write.
      const dataSnap = await tx.get(dataRef);
      const quotesSnap = quoteNum != null ? await tx.get(quotesRef) : null;
      if (!dataSnap.exists) {
        // Same refusal the settle paths make: a missing CRM doc means we are
        // pointed at the wrong project, and merge:true would CREATE it.
        const e = new Error("[stripeWebhook] cwc/data does not exist — refusing to create the CRM doc from a webhook");
        e.code = "wipe-guard";
        throw e;
      }
      const data = dataSnap.data() || {};
      const payments = Array.isArray(data.payments) ? data.payments : [];

      // ── THE DELTA GATE — rule 1 ──
      const recorded = payments
        .filter((p) => p && p.reversalGroup === plan.group && p[plan.keyField] === plan.keyVal)
        .reduce((s, p) => s + Math.abs(Number(p.amount) || 0), 0);
      const delta = Math.round((plan.targetDollars - recorded) * 100) / 100;
      if (delta <= 0.005) {
        outcome = {action: "already-reversed", recorded};
        return;
      }

      const row = {
        // event.id is stable across redeliveries and distinct per partial, so
        // the row id is deterministic without ever colliding.
        id: "pay-stripe-rev-" + String(event.id || plan.keyVal || "").slice(-12),
        ...(invoiceId != null
          ? {invoiceId: isNaN(Number(invoiceId)) ? invoiceId : Number(invoiceId)} : {}),
        ...(quoteNum != null
          ? {quoteNum: isNaN(Number(quoteNum)) ? quoteNum : Number(quoteNum)} : {}),
        kind: plan.group,
        // NEGATIVE for money leaving. Every consumer that sums payments for an
        // invoice now nets correctly without knowing this branch exists.
        amount: Math.round(plan.sign * delta * 100) / 100,
        method: "card",
        processor: "stripe",
        reversalGroup: plan.group,
        chargeId: plan.chargeId || null,
        ...(plan.disputeId ? {disputeId: plan.disputeId} : {}),
        ...(plan.paymentIntent ? {paymentIntent: plan.paymentIntent} : {}),
        // reversalOf, NOT sessionId. Reusing sessionId here would make this
        // row satisfy the settle path's `payments.some(p => p.sessionId ===
        // session.id)` dedupe, so an out-of-order redelivery of the original
        // checkout event would be swallowed and the real payment would never
        // be recorded at all.
        ...(target && target.sessionId ? {reversalOf: target.sessionId} : {}),
        eventId: String(event.id || ""),
        date: nowIso,
        ...(matched ? {} : {unmatched: true, needsReview: true}),
        _createdBy: "stripe-webhook",
      };
      const patch = {payments: [...payments, row]};

      // ── The invoice side: un-settle (or re-settle, when a dispute is won) ──
      let invAction = invoiceId == null ? "no-invoice" : "invoice-missing";
      if (invoiceId != null) {
        const invoices = Array.isArray(data.invoices) ? data.invoices : [];
        const idx = invoices.findIndex((inv) =>
          String(inv.id) === String(invoiceId) || String(inv.num) === String(invoiceId));
        if (idx >= 0) {
          const inv = invoices[idx];
          const due = invoiceDueAmount(inv);
          // Net of EVERY row on this invoice, positives and negatives, so a
          // partial refund on a fully-paid invoice correctly reopens only the
          // shortfall and a refund that still leaves it covered changes
          // nothing. due <= 0 means the total is unreadable — fall back to
          // "is any money still held", which is the honest answer.
          const net = [...payments, row]
            .filter((p) => p && String(p.invoiceId) === String(invoiceId))
            .reduce((s, p) => s + (Number(p.amount) || 0), 0);
          const wasPaid = inv.paid === true ||
            String(inv.payStatus || "").toLowerCase() === "paid";
          const nowSettled = due > 0 ? net >= due - 0.05 : net > 0.005;
          if (wasPaid !== nowSettled || plan.disputeId) {
            const next = invoices.slice();
            next[idx] = {
              ...inv,
              paid: nowSettled,
              payStatus: nowSettled ? "paid" : "unpaid",
              paidAt: nowSettled ? (inv.paidAt || nowIso) : null,
              ...(nowSettled ? {} : {unsettledAt: nowIso, unsettledReason: plan.label}),
              ...(plan.group === "refund"
                ? {refundedAt: nowIso, refundedAmount: plan.targetDollars} : {}),
              ...(plan.group === "dispute"
                ? {disputed: true, disputedAt: nowIso, disputeId: plan.disputeId,
                  disputeReason: plan.reason || ""} : {}),
              ...(plan.group === "dispute-reinstated"
                ? {disputed: false, disputeWonAt: nowIso} : {}),
              lastEditedAt: nowIso,
              lastEditedBy: "stripe-webhook",
            };
            patch.invoices = next;
            invAction = nowSettled ? "re-settled" : "un-settled";
          } else {
            invAction = "unchanged";
          }
        }
      }

      // ── The quote side: a refunded deposit is not a booked date ──
      if (quoteNum != null && quotesSnap && quotesSnap.exists) {
        const qraw = quotesSnap.data() || {};
        const quotes = Array.isArray(qraw.quotes) ? qraw.quotes : [];
        const qi = quotes.findIndex((q) => q && Number(q.num ?? q.id) === Number(quoteNum));
        if (qi >= 0) {
          const qnext = quotes.slice();
          qnext[qi] = {
            ...qnext[qi],
            depositPaid: plan.sign > 0,
            ...(plan.sign > 0
              ? {depositPaidAt: nowIso}
              : {depositRefundedAt: nowIso, depositRefundedAmount: plan.targetDollars}),
            lastEditedAt: nowIso,
            lastEditedBy: "stripe-webhook",
            updatedAt: Date.now(),
          };
          const qpatch = {quotes: qnext};
          assertNoArrayLoss(qraw, qpatch, "stripeWebhook");
          tx.set(quotesRef, qpatch, {merge: true});
        }
      }

      assertNoArrayLoss(data, patch, "stripeWebhook");
      tx.set(dataRef, patch, {merge: true});
      outcome = {action: "reversed", delta, invAction};
    });
  } catch (e) {
    if (e && e.code === "wipe-guard") guardTrip = e; else throw e;
  }

  if (guardTrip) {
    // 500 on purpose — the one case where it is right, identical to the
    // settle paths: nothing was written, so Stripe's bounded retry queue is
    // a safe place for the reversal to wait while the data shape is fixed.
    logger.error("stripeWebhook WIPE-GUARD TRIPPED on a reversal — nothing written", {
      reason: guardTrip.message, type: event.type, key: plan.keyVal,
      amount: plan.targetDollars,
    });
    return res.status(500).send("guard: refused unsafe write");
  }

  if (outcome && outcome.action === "already-reversed") {
    // Redelivery, or the sibling event of a pair (dispute created +
    // funds_withdrawn). Silent on purpose: no second row, and no second SMS.
    logger.info("stripe reversal already recorded — no-op", {
      type: event.type, key: plan.keyVal, recorded: outcome.recorded,
    });
    return res.status(200).send("already reversed");
  }

  const amt = "$" + (outcome ? outcome.delta : plan.targetDollars).toFixed(2);
  const where = invoiceId != null ? "invoice " + invoiceId
    : (quoteNum != null ? "quote " + quoteNum : "an unmatched card payment");
  logger.error("STRIPE MONEY OUT — ledger reversed", {
    type: event.type, group: plan.group, key: plan.keyVal,
    amount: outcome ? outcome.delta : plan.targetDollars,
    invoiceId: invoiceId ?? null, quoteNum: quoteNum ?? null,
    invoice: outcome ? outcome.invAction : null,
    resolvedVia: target ? target.via : (lookupErr ? "lookup-failed" : "unresolved"),
  });

  // Owner-only rail (NOTIFY_PHONES) — the customer is never contacted, and a
  // notify failure is swallowed inside notifyOwnerSMS so this can never 500
  // the webhook or make Stripe retry.
  if (plan.sign > 0) {
    await notifyOwnerSMS(
      "DISPUTE WON: " + amt + " has been reinstated on " + where +
      ". The app has put the payment back and re-marked it paid.");
  } else {
    await notifyOwnerSMS(
      (plan.group === "dispute" ? "CHARGEBACK: " : "REFUND: ") + amt +
      " has gone back to the customer on " + where + ". " +
      (matched
        ? "The app logged a negative payment and " +
          (outcome && outcome.invAction === "un-settled"
            ? "un-marked the invoice paid."
            : "left the invoice status alone.")
        : "It could NOT be matched to an invoice - it is logged flagged needsReview."));
  }
  return res.status(200).send("ok");
}

// ─────────────────────────────────────────────────────────────────────
// Invoice ⇄ payment-link lifecycle.
//
// A minted link used to exist ONLY in the Stripe dashboard and in whatever
// the browser managed to write afterwards: InvoiceDrill stamps stripeUrl and
// stripeLinkId in a SEPARATE client transaction once the mint returns. If
// that write never landed — offline, a hung setDoc, a closed tab — the link
// was live, payable, and recorded nowhere in the CRM. Stamping server-side in
// the same call that minted makes the pair reconcilable no matter what the
// client does; the client's later stamp spreads the existing row and keeps it.
//
// It also RETIRES the invoice's previous link. Re-minting means a new figure
// is going out (the amount was edited, the first link was never sent), and
// the old link charges the old number forever otherwise — `completed_sessions`
// only closes a link that was actually PAID.
//
// FAIL-SAFE: this never throws and never blocks a mint. The link already
// exists and is already the caller's return value; a customer with no way to
// pay is a worse outcome than a missing stamp.
// ─────────────────────────────────────────────────────────────────────
async function stampInvoiceLink(stripe, link, metadata, cents) {
  const invoiceId = metadata && metadata.invoiceId;
  if (!invoiceId || !link || !link.id) return; // quote-deposit mints land here
  const nowIso = new Date().toISOString();
  let priorLinkId = null;
  try {
    await db.runTransaction(async (tx) => {
      priorLinkId = null; // reset per attempt — Firestore re-runs this callback
      const ref = db.collection("cwc").doc("data");
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new Error("cwc/data does not exist — refusing to create the CRM doc from a mint");
      }
      const data = snap.data() || {};
      const invoices = Array.isArray(data.invoices) ? data.invoices : [];
      const idx = invoices.findIndex((inv) =>
        String(inv.id) === String(invoiceId) || String(inv.num) === String(invoiceId));
      if (idx < 0) return;
      const prior = invoices[idx].stripeLinkId;
      if (prior && String(prior) !== String(link.id)) priorLinkId = String(prior);
      const next = invoices.slice();
      next[idx] = {
        ...invoices[idx],
        stripeUrl: link.url,
        stripeLinkId: link.id,
        stripeLinkCents: cents,
        stripeLinkAt: nowIso,
        stripeLinkActive: true,
        ...(priorLinkId ? {stripeLinkPrior: priorLinkId} : {}),
      };
      const patch = {invoices: next};
      assertNoArrayLoss(data, patch, "stripeMintLink");
      tx.set(ref, patch, {merge: true});
    });
  } catch (e) {
    logger.warn("stripeMintLink: could not stamp the invoice with its link", {
      invoiceId: String(invoiceId), link: link.id, err: e.message,
    });
    return;
  }
  if (priorLinkId) {
    try {
      await stripe.paymentLinks.update(priorLinkId, {active: false});
      logger.info("retired the invoice's previous payment link", {
        invoiceId: String(invoiceId), prior: priorLinkId, next: link.id,
      });
    } catch (e) {
      logger.warn("could not retire the previous payment link", {
        prior: priorLinkId, err: e.message,
      });
    }
  }
}

// ─────────────────────────────────────────────────────────────────────
// /emailInbound — business Gmail → the hub.
//
// Fed by the Apps Script bridge (functions/gmail-bridge.gs) running on the
// business Google account: every few minutes it POSTs new inbox emails
// here. Same shared-secret auth as formspreeLead.
//
//   POST /emailInbound?key=<CWC_APP_SECRET>
//   { messageId, gmailThreadId?, from, fromName?, subject?, snippet?,
//     body?, receivedAt? (ms or ISO) }
//   ?dryRun=1 → match + normalize only, no write (safe live testing)
//
// Behavior:
//   • dedupes on messageId (doc id derived from it — retries are no-ops)
//   • matches sender to a client or lead by email, falling back to any
//     phone number found in the body (signatures!)
//   • writes /emails/{id} — its own collection, NOT the cwc/data fat doc
// ─────────────────────────────────────────────────────────────────────
exports.emailInbound = onRequest(
  {secrets: [CWC_APP_SECRET], invoker: "public"},
  async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Headers", "Content-Type, x-cwc-key");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ok: false, error: "POST only"});

    try {
      const appSecret = CWC_APP_SECRET.value() || "";
      const supplied = String(req.query.key || req.header("x-cwc-key") || "");
      if (!secretEquals(supplied, appSecret)) {
        return res.status(401).json({ok: false, error: "unauthorized"});
      }

      const p = req.body || {};
      const messageId = String(p.messageId || "").trim();
      const fromRaw = String(p.from || "").trim();
      if (!messageId || !fromRaw) {
        return res.status(400).json({ok: false, error: "messageId and from are required"});
      }

      // "Name <a@b.com>" → parts
      const m = fromRaw.match(/^\s*(?:"?([^"<]*)"?\s*)?<?([^<>\s]+@[^<>\s]+)>?\s*$/);
      const fromEmail = (m ? m[2] : fromRaw).toLowerCase();
      const fromName = String(p.fromName || (m ? m[1] : "") || "").trim();

      // Never ingest our own outbound copies or obvious automation noise.
      // The operator's own inbox was a compiled literal here; it now resolves
      // from settings.business.email and falls back to the same string, so
      // CWC's filter is unchanged. Under a second operator the literal would
      // have failed open in the wrong direction — every mail THEY sent would
      // have been ingested as an inbound customer email.
      // tenantProfile() never rejects, so this cannot make the webhook 500.
      const selfEmail = String((await tenantProfile()).email || "").toLowerCase();
      const NOISE = /no-?reply|mailer-daemon|notifications?@|@(google|facebookmail|linkedin|twitter|x)\.com$/i;
      if ((selfEmail && fromEmail === selfEmail) || NOISE.test(fromEmail)) {
        return res.json({ok: true, skipped: "noise"});
      }

      const subject = String(p.subject || "").slice(0, 300);
      const bodyText = String(p.body || "").slice(0, 8000);
      const snippet = String(p.snippet || bodyText).slice(0, 400);
      // An unparseable receivedAt used to yield NaN, and Firestore stores NaN
      // happily as a double — so one malformed bridge payload writes an email
      // that sorts to a nondeterministic position in the hub forever and can
      // never be found again. Anything not a sane epoch falls back to now.
      // (The Apps Script bridge sends ms; a hand-run curl might send an ISO
      // string or nothing at all.)
      const rawReceived = p.receivedAt;
      let receivedAt = Date.now();
      if (rawReceived != null && rawReceived !== "") {
        const parsed = new Date(
          typeof rawReceived === "number" ? rawReceived : String(rawReceived)
        ).getTime();
        // Reject NaN and absurd epochs (before 2000, or >1 day in the future).
        if (Number.isFinite(parsed) &&
            parsed > 946684800000 &&
            parsed < Date.now() + 86400000) {
          receivedAt = parsed;
        } else {
          logger.warn("emailInbound: unusable receivedAt — stamping now", {
            messageId, rawReceived: String(rawReceived).slice(0, 80),
          });
        }
      }

      // ── Match to CRM: email first, phone-in-body second ──
      const snap = await db.collection("cwc").doc("data").get();
      const data = snap.exists ? (snap.data() || {}) : {};
      // Same aliasing rule as findClientByPhone: read the LONGER of
      // formspreeLeads/leads, not "canonical if present, else legacy" — a
      // present-but-empty formspreeLeads used to hide a populated legacy array.
      const leadsArr = leadsOf(data);
      let matchedKind = "unknown"; let matchedId = null; let matchedName = "";

      const emailMatch = (arr) => (arr || []).find(
          (r) => String(r.email || "").toLowerCase().trim() === fromEmail);
      const c = emailMatch(data.clients);
      if (c) { matchedKind = "client"; matchedId = c.id ?? null; matchedName = c.name || ""; }
      if (matchedKind === "unknown") {
        const l = emailMatch(leadsArr);
        if (l) { matchedKind = "lead"; matchedId = l.id ?? null; matchedName = l.name || ""; }
      }
      if (matchedKind === "unknown") {
        const phoneInBody = (bodyText.match(/(\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})/) || [])[1];
        if (phoneInBody) {
          const found = await findClientByPhone(normalizePhone(phoneInBody));
          if (found) {
            matchedKind = found.kind; matchedId = found.record.id ?? null;
            matchedName = found.record.name || "";
          }
        }
      }

      // Deterministic doc id from messageId → retries dedupe themselves.
      const docId = "em_" + Buffer.from(messageId).toString("base64url").slice(0, 80);

      if (String(req.query.dryRun || "") === "1") {
        return res.json({ok: true, dryRun: true, docId, fromEmail, fromName, matchedKind, matchedId, matchedName});
      }

      const ref = db.collection("emails").doc(docId);
      const existing = await ref.get();
      if (existing.exists) return res.json({ok: true, deduped: true, id: docId});

      await ref.set({
        messageId,
        gmailThreadId: String(p.gmailThreadId || ""),
        fromEmail, fromName,
        subject, snippet, bodyText,
        receivedAt,
        matchedKind, matchedId, matchedName,
        read: false,
        archived: false,
        _ingestedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      // docId pins the email record and matchedId pins the CRM row — the
      // sender's address is in Firestore, it does not also belong in the logs.
      logger.info("emailInbound saved", {id: docId, matchedKind, matchedId});
      return res.json({ok: true, id: docId, matchedKind, matchedName});
    } catch (err) {
      logger.error("emailInbound failed", err);
      return res.status(500).json({ok: false, error: err.message});
    }
  }
);

// ─────────────────────────────────────────────────────────────────────
// /health  — sanity check
// ─────────────────────────────────────────────────────────────────────
exports.health = onRequest({invoker: "public"}, async (req, res) => {
  // Deliberately does NOT enumerate endpoints. Nothing in the app or the
  // legacy portal read that list, and this handler answers anonymously — it
  // was publishing a map of the attack surface (including bootstrapUsers,
  // which resets the admin password) to anyone who asked.
  res.json({
    ok: true,
    service: "cwc-pro-functions",
    time: new Date().toISOString(),
    // The promise this field exists to make, restated as the promise rather
    // than as a list. It used to read `scheduled: []`, which stopped being
    // true the day `scheduledBackup` was exported (2026-08-03) — and the
    // thing anyone ever wanted to know from it is not "how many crons are
    // there" but "can this deployment text a customer without a human press".
    // Nothing in the tree reads this key; it is answered for the operator.
    scheduledSenders: 0, // fireScheduledSends removed 2026-05-27 — no auto-texts
  });
});

// ─────────────────────────────────────────────────────────────────────
// AI assistant — Anthropic-powered chat agent. See ai.js + ai-tools.js
// for the full implementation. Secrets ANTHROPIC_API_KEY (and optionally
// ANTHROPIC_MODEL) must be set before deploy:
//   firebase functions:secrets:set ANTHROPIC_API_KEY
//
// LAZY-LOADED (2026-08-02). This file is the entry point for EVERY function
// in the codebase, so a top-level `require("./ai.js")` was paid by every one
// of them: ai.js pulls in the Anthropic SDK and ai-tools.js pulls the whole
// tool catalog, on the cold start of twilioInbound — which answers a webhook
// under Twilio's 15-second deadline and whose timeout means a customer's text
// gets retried or dropped. The AI endpoints are the only ones that need any
// of it. Same lazy-require pattern stripe and media-rehost already use; Node
// caches the module after the first call, so the AI functions pay it once per
// instance and nobody else pays it at all.
//
// The wrapper reproduces ai.js's own onRequest options EXACTLY (region, cors,
// memory, timeout, secrets) so the deployed configuration is unchanged. The
// secrets have to be re-declared here because the manifest is now built
// without loading ai.js — defineSecret de-duplicates by name, so declaring
// the same secret in both files is safe.
// ─────────────────────────────────────────────────────────────────────
const ANTHROPIC_API_KEY = defineSecret("ANTHROPIC_API_KEY");
const ANTHROPIC_MODEL   = defineSecret("ANTHROPIC_MODEL");

exports.aiChat = onRequest(
  {
    region: "us-central1",
    cors: false,
    secrets: [ANTHROPIC_API_KEY, ANTHROPIC_MODEL],
    memory: "512MiB",
    timeoutSeconds: 120,
  },
  (req, res) => require("./ai.js").aiChat(req, res)
);

exports.aiConfirm = onRequest(
  {
    region: "us-central1",
    cors: false,
    memory: "256MiB",
    timeoutSeconds: 30,
  },
  (req, res) => require("./ai.js").aiConfirm(req, res)
);

// ═════════════════════════════════════════════════════════════════════
// GATE 2.2 — THE NIGHTLY OFF-PROJECT BACKUP
//
// ⚠ DEPLOY GATE. READ THIS BEFORE `firebase deploy --only functions`. ⚠
//
// This line creates a Cloud Scheduler job at 03:15 America/Toronto the first
// time it deploys. That is a real, new, recurring cloud resource on Sam's
// project, and the standing prohibition at `fireScheduledSends — REMOVED`
// above was written after a real incident precisely so a blanket deploy
// could not conjure one silently. So it is named here, loudly, once:
//
//   • WHAT IT IS: a Firestore export of the WHOLE database into a bucket in
//     a SECOND Google project, which then verifies its own output (object
//     count, byte floor, shrink ceiling) and texts NOTIFY_PHONES when the
//     copy is stale, short or missing. See the header of
//     functions/scheduled-backup.js for the runbook and the owner actions.
//   • WHAT IT IS NOT: a sender. It cannot message a customer. Its only
//     outbound path is the alarm SMS to NOTIFY_PHONES — Sam's own phone.
//     The covenant is intact; only the letter of "no scheduled function
//     remains" changed, and the comment at the top of this file was
//     rewritten in the same edit rather than left to rot.
//   • WHAT HAPPENS IF IT DEPLOYS BEFORE THE BUCKET EXISTS: nothing
//     destructive. `resolveConfig()` returns `enabled: false` when
//     BACKUP_BUCKET is unset, `runBackup()` short-circuits before it touches
//     Firestore or Storage, and the only visible effect is a WEEKLY text to
//     NOTIFY_PHONES saying the backup is not configured. That text is not a
//     bug — it is the module refusing to let an absent disaster plan look
//     like a present one. Set BACKUP_DISABLED=1 in functions/.env to silence
//     it deliberately; do not silence it by leaving this unexported.
//
// TWO OWNER ACTIONS BEFORE THE FIRST USEFUL RUN — neither is an agent's:
//   1. Sam's explicit yes for the deploy that lands this schedule.
//   2. The second project + bucket + the two IAM grants named in
//      scheduled-backup.js's OWNER ACTIONS block. Until then this runs and
//      truthfully reports that there is no copy anywhere.
//
// AUTH ON THIS SURFACE: none is required and none can be added — an
// onSchedule trigger is not an HTTP endpoint. Cloud Scheduler invokes it
// over an OIDC identity that Firebase provisions and pins to this function;
// there is no public invoker and no URL to guess.
// ═════════════════════════════════════════════════════════════════════
exports.scheduledBackup = require("./scheduled-backup.js").scheduledBackup;

// ═════════════════════════════════════════════════════════════════════
// GATE 7.2 — CONSENTED SUPPORT ACCESS
//
// `functions/support.js` registers no endpoint of its own, on purpose (see
// its header). This is the only place its eleven operations get an address,
// and the shape of that address is the whole security argument, so it is
// written out rather than assumed.
//
// ── TWO POPULATIONS, TWO GUARDS, AND THEY NEVER OVERLAP ───────────────
// Every route below is in exactly one of two groups and the group decides
// the guard. There is no route that accepts either credential.
//
//   TENANT ROUTES — the owner, acting inside their own business.
//     grant · decline · revoke · export · ack-break-glass
//     GUARD: a Firebase ID token from THIS project, verified by
//     `admin.auth().verifyIdToken()`, with the role claim read off the
//     verified token and never off the body. `grant` additionally requires
//     role === 'owner', enforced twice — once here and once inside the desk
//     — because consenting to show a stranger your customers' details is the
//     owner's call and not a shift's.
//
//   PLATFORM ROUTES — CrewDocket, from outside this project entirely.
//     request · withdraw · token · authorize · break-glass · sweep
//     GUARD: a Google-signed OIDC identity token whose verified `email`
//     equals SUPPORT_PLATFORM_SA. Verified with google-auth-library against
//     Google's public keys, with `aud` pinned to this function's own URL.
//     A Firebase ID token CANNOT satisfy this and an OIDC token cannot
//     satisfy the tenant guard — different issuers, different verifiers.
//
// ── FAIL CLOSED, IN FIVE PLACES ───────────────────────────────────────
//   1. SUPPORT_PLATFORM_SA unset → every platform route 403s and the desk
//      refuses to mint a token at all (`mintSessionToken` throws 503 with no
//      PLATFORM_SA). The support path is ABSENT on a deployment that has not
//      been told who the platform is. That is the correct default and it is
//      the state this project is in today.
//   2. SUPPORT_AUDIENCE unset → platform routes 403. An OIDC token is only
//      as good as the audience it was minted for; verifying one without
//      pinning `aud` accepts a token the platform SA minted for ANY service,
//      which turns any other Google service the platform talks to into a
//      replay source against this business's book. The audience is NOT
//      derived from the Host header — that header is the caller's, and an
//      audience the caller can choose is not an audience check.
//   3. BREAK_GLASS_SECRET unset → `breakGlass` throws 503. Two keys are
//      required even when it is set: the secret AND the platform identity.
//   4. google-auth-library missing at runtime → platform routes 403, never
//      fall back to a weaker check. There is no hand-rolled JWT verify here;
//      that is how you end up accepting `alg:none`.
//   5. Unknown action → 404 with a constant body. The router never reports
//      which guard rejected it.
//
// ── HOW THE ACTION IS NAMED, AND WHY BOTH FORMS ───────────────────────
// `/support/grant` and `POST /support {"action":"grant"}` are both accepted,
// because `v2/src/lib/supportAccess.svelte.js` — the tenant's consent screen,
// whose vocabulary `v2/scripts/support.test.mjs` pins to this server value by
// value — was already written against the second form. The guard is chosen by
// WHICH ACTION was named, never by which credential arrived, so a tenant ID
// token naming a platform action is refused by the platform verifier rather
// than admitted by the tenant one.
//
// ── WHAT IS DELIBERATELY NOT HERE ─────────────────────────────────────
// No route reads or lists supportHistory. The tenant's own history screen
// reads `supportHistory` directly through Firestore rules, which is what
// makes it structurally undeletable by the platform (§4.5). An endpoint that
// served it would be an endpoint that could also filter it.
// ═════════════════════════════════════════════════════════════════════
const BREAK_GLASS_SECRET = defineSecret("BREAK_GLASS_SECRET");

/** The platform's service-account email. Env, not secret: it is an address,
 *  not a credential, and it must be readable while building the manifest. */
function platformSA() {
  return String(process.env.SUPPORT_PLATFORM_SA || "").trim().toLowerCase();
}

/**
 * The `aud` every platform OIDC token must carry — this function's deployed
 * URL, e.g. `https://us-central1-<project>.cloudfunctions.net/support`.
 *
 * Configured, never derived. Deriving it from `x-forwarded-host` would mean
 * the CALLER picks the audience their own token is checked against, which is
 * not a check. "" closes the platform routes entirely, which is the state
 * this project is in today.
 */
function platformAudience() {
  return String(process.env.SUPPORT_AUDIENCE || "").trim();
}

function supportDesk() {
  return require("./support.js").makeSupportDesk({
    db,
    auth: admin.auth(),
    logger,
    platformServiceAccount: platformSA(),
    breakGlassSecret: BREAK_GLASS_SECRET.value() || "",
  });
}

/**
 * TENANT GUARD. A verified Firebase ID token from this project, plus the
 * role claim as the token carries it.
 *
 * The role is read from the VERIFIED token and from nowhere else. `ai.js`'s
 * `requireAdmin()` falls back to a `users/<uid>` document when the claim is
 * absent, which is safe there and is not safe here: rules grant clients write
 * on `users`, so a document-sourced role would let a crew member consent, on
 * the business's behalf, to disclosing the business's customers.
 */
async function supportCaller(req) {
  const m = (req.header("authorization") || req.header("Authorization") || "")
    .match(/^Bearer\s+(.+)$/i);
  if (!m) return {error: {status: 401, message: "Sign in."}};
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1].trim());
  } catch (e) {
    return {error: {status: 401, message: "Sign in."}};
  }
  return {
    uid: decoded.uid,
    role: String(decoded.role || "").toLowerCase(),
    actor: decoded.email || decoded.uid,
  };
}

/**
 * PLATFORM GUARD. A Google-signed OIDC identity token whose verified email is
 * the one platform service account this project was told about.
 *
 * `aud` is pinned to this function's own URL, reconstructed from the request
 * rather than configured, so a token minted for some other audience — even by
 * the right identity — does not open this door. Returns the verified email so
 * the desk can assert it a second time against its own copy of PLATFORM_SA.
 */
async function supportPlatformCaller(req) {
  const sa = platformSA();
  const audience = platformAudience();
  // BOTH must be configured. Either one absent means this deployment has not
  // been told who the platform is or where it is talking to, and the honest
  // answer to a request in that state is that the door is not there.
  if (!sa || !audience) return {error: {status: 403, message: "Unauthorized."}};
  const m = (req.header("authorization") || req.header("Authorization") || "")
    .match(/^Bearer\s+(.+)$/i);
  if (!m) return {error: {status: 403, message: "Unauthorized."}};

  let OAuth2Client;
  try {
    ({OAuth2Client} = require("google-auth-library"));
  } catch (e) {
    // No verifier, no admission. Never a weaker check in its place.
    logger.error("support: google-auth-library unavailable — platform routes closed");
    return {error: {status: 403, message: "Unauthorized."}};
  }

  try {
    const client = new OAuth2Client();
    const ticket = await client.verifyIdToken({
      idToken: m[1].trim(),
      // A bare audience string is compared exactly. A mismatch is a
      // rejection, not a warning.
      audience,
    });
    const p = ticket.getPayload() || {};
    const email = String(p.email || "").trim().toLowerCase();
    if (!email || p.email_verified === false || email !== sa) {
      logger.warn("support: platform identity refused");
      return {error: {status: 403, message: "Unauthorized."}};
    }
    return {callerEmail: email};
  } catch (e) {
    logger.warn("support: platform token rejected", {err: e.message});
    return {error: {status: 403, message: "Unauthorized."}};
  }
}

exports.support = onRequest(
  {region: "us-central1", cors: false, memory: "256MiB", timeoutSeconds: 60,
    secrets: [BREAK_GLASS_SECRET]},
  async (req, res) => {
    const origin = corsOriginOrDefault(req.header("origin"));
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).send("");
    if (req.method !== "POST") return res.status(405).json({ok: false, error: "POST only"});

    const body = req.body && typeof req.body === "object" ? req.body : {};

    const TENANT = new Set(["grant", "decline", "revoke", "export", "acknowledge"]);
    const PLATFORM = new Set(["request", "withdraw", "token", "authorize", "break-glass", "sweep"]);

    // Both naming forms, resolved to one name. The path wins when it carries a
    // known action; otherwise the body's `action` field is used, which is the
    // shape `v2/src/lib/supportAccess.svelte.js` posts. Neither is trusted for
    // anything but SELECTING A GUARD — an unknown value 404s and a known one
    // still has to survive the verifier its set names.
    const fromPath = String(req.path || "").split("/").filter(Boolean).pop() || "";
    const fromBody = typeof body.action === "string" ? body.action : "";
    const known = (a) => TENANT.has(a) || PLATFORM.has(a);
    const action = known(fromPath) ? fromPath : (known(fromBody) ? fromBody : "");
    if (!action) {
      return res.status(404).json({ok: false, error: "Not found."});
    }

    let caller = null;
    if (TENANT.has(action)) {
      caller = await supportCaller(req);
    } else {
      caller = await supportPlatformCaller(req);
    }
    if (caller.error) return res.status(caller.error.status).json({ok: false, error: caller.error.message});

    const desk = supportDesk();
    try {
      let out;
      switch (action) {
        // ── TENANT ────────────────────────────────────────────────────
        case "grant":
          out = await desk.grant({
            requestId: body.requestId,
            grantedBy: caller.actor,
            role: caller.role,          // from the verified token, never the body
            minutes: body.minutes,
            scopes: body.scopes,
          });
          break;
        case "decline":
          out = await desk.decline({
            requestId: body.requestId, declinedBy: caller.actor, note: body.note,
          });
          break;
        case "revoke":
          out = await desk.revoke({grantId: body.grantId, actor: caller.actor, via: "app"});
          break;
        case "export":
          out = await desk.requestExport({
            membership: {uid: caller.uid, role: caller.role},
            deliverTo: "owner-on-file",
          });
          break;
        case "acknowledge":
          out = await desk.acknowledgeBreakGlass({
            grantId: body.grantId, actor: caller.actor, role: caller.role,
          });
          break;

        // ── PLATFORM ──────────────────────────────────────────────────
        case "request":
          out = await desk.requestAccess(body);
          break;
        case "withdraw":
          out = await desk.withdrawRequest({requestId: body.requestId, actor: caller.callerEmail});
          break;
        case "token":
          out = await desk.mintSessionToken({
            callerEmail: caller.callerEmail, grantId: body.grantId, scopes: body.scopes,
          });
          break;
        case "authorize":
          out = await desk.authorize({
            grantId: body.grantId, resource: body.resource, op: body.op,
            before: body.before, after: body.after, paths: body.paths,
          });
          break;
        case "break-glass":
          // The desk checks BOTH keys itself: the secret and the caller
          // identity. `callerEmail` is overwritten with the VERIFIED one so a
          // body field cannot claim to be the platform.
          out = await desk.breakGlass(Object.assign({}, body, {
            key: body.key, callerEmail: caller.callerEmail,
          }));
          break;
        case "sweep":
          out = await desk.sweep();
          break;
      }
      return res.status(200).json(out);
    } catch (err) {
      const status = Number(err && err.status) || 500;
      if (status >= 500) logger.error("support: failed", {action, err: err.message});
      else logger.warn("support: refused", {action, status});
      // The desk's messages are written FOR THE OWNER and are safe to return
      // verbatim — they name durations, scopes and promises, never a record.
      // A 500 is the one case where the message is ours and not theirs.
      return res.status(status).json({
        ok: false,
        error: status >= 500 ? "Something went wrong on our side." : String(err.message || "Refused."),
        promise: err && err.promise ? String(err.promise) : undefined,
      });
    }
  }
);
