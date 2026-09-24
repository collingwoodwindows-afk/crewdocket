/**
 * push-core.js — the PURE half of Web Push, split out so it is testable.
 *
 * Mirrors the wipe-guard.js arrangement exactly: index.js requires this module
 * for every decision that does not need a network — quiet-hours math, category
 * filtering, payload shaping, the prune policy — and v2/scripts/push.test.mjs
 * grades THIS file, so the logic the live fan-out runs is the logic the suite
 * pins. Nothing in here touches Firestore, web-push, or the environment; every
 * function is (input) → output.
 *
 * WHO CALLS WHAT
 *   sendPushToOwners (index.js)   inQuietHours, wantsCategory, shapePushPayload,
 *                                 pruneDecision
 *   registerPush (index.js)       endpointDocId, normalizeCategories,
 *                                 normalizeQuiet
 *   v2/scripts/push.test.mjs      all of it
 *
 * VOCABULARY — the four categories, frozen here and nowhere else. They map
 * one-to-one onto the server events that fan out (twilioInbound → 'sms',
 * formspreeLead → 'lead', stripeWebhook settle or partial → 'money',
 * quoteAccept → 'quote') and onto the four toggles PushSettings.svelte
 * renders from v2/src/lib/push.js's PUSH_CATEGORIES, which
 * v2/scripts/push.test.mjs pins against this list. A category added here
 * without a send point and a toggle is a lie in the Settings screen; add the
 * list entry, the server send point and the client toggle together.
 */

"use strict";

const crypto = require("crypto");

// The whole category vocabulary. Order is the Settings display order.
const PUSH_CATEGORIES = Object.freeze(["sms", "lead", "money", "quote"]);

// The default quiet window — 9pm to 7am, the operator's own night. Stored on
// every subscription registerPush writes, enforced server-side in
// sendPushToOwners, always in this timezone unless the sub carries its own.
const DEFAULT_QUIET = Object.freeze({ start: "21:00", end: "07:00" });
const DEFAULT_TZ = "America/Toronto";

// ─────────────────────────────────────────────────────────────────────────
// Subscription identity
// ─────────────────────────────────────────────────────────────────────────

/**
 * One Firestore doc per subscription ENDPOINT. The endpoint URL is unique per
 * browser+profile+registration, so hashing it gives a stable upsert key — the
 * same phone re-registering lands on the same doc instead of minting a
 * duplicate that would double every buzz. Hashed rather than encoded because
 * push endpoints are longer than Firestore's 1500-byte doc-id ceiling allows
 * comfortably, and because the raw URL is itself a capability (anyone holding
 * it can POST at the browser's push service) that has no business being an
 * id that shows up in console URLs and log lines.
 */
function endpointDocId(endpoint) {
  const e = typeof endpoint === "string" ? endpoint.trim() : "";
  if (!e) return null;
  return crypto.createHash("sha256").update(e, "utf8").digest("hex");
}

// ─────────────────────────────────────────────────────────────────────────
// Quiet hours — DST-safe, overnight-capable
// ─────────────────────────────────────────────────────────────────────────

const HHMM_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** "21:00" → 1260 minutes-past-midnight, or null for anything malformed. */
function hhmmToMinutes(s) {
  const m = HHMM_RE.exec(String(s || "").trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Sanitize a client-supplied quiet window. Anything that does not parse falls
 * back to the DEFAULT — never to "no quiet hours", because the failure mode of
 * a mangled preference must be a phone that stays silent at 3am, not one that
 * buzzes. `null` (explicitly no quiet hours) is honoured only when the client
 * says so with `{start, end}` equal — see inQuietHours.
 */
function normalizeQuiet(raw) {
  const start = raw && hhmmToMinutes(raw.start) !== null ? String(raw.start).trim() : null;
  const end = raw && hhmmToMinutes(raw.end) !== null ? String(raw.end).trim() : null;
  if (start === null || end === null) return { ...DEFAULT_QUIET };
  return { start, end };
}

/**
 * Local wall-clock minutes-past-midnight for a UTC instant, in an IANA zone.
 *
 * Intl is the ONLY correct way to do this in node without a tz database dep:
 * it answers through the real America/Toronto rules, so the DST spring-forward
 * and fall-back transitions are handled by the engine rather than by
 * arithmetic here — which is precisely the bug (UTC-5 hardcoded, wrong half
 * the year) this function exists to not have.
 *
 * hourCycle 'h23' matters: 'h24'/hour12:false can render midnight as "24" on
 * some ICU builds, and 24*60 is not a minute of any day.
 */
function localMinutes(nowMs, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone || DEFAULT_TZ,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(nowMs));
  let h = 0;
  let m = 0;
  for (const p of parts) {
    if (p.type === "hour") h = Number(p.value);
    if (p.type === "minute") m = Number(p.value);
  }
  return h * 60 + m;
}

/**
 * Is `nowMs` inside the quiet window?
 *
 * Boundary contract, pinned by the suite:
 *   start is INCLUSIVE  (21:00 exactly is quiet — the window has begun)
 *   end   is EXCLUSIVE  (07:00 exactly delivers — the morning has started)
 *   start === end       means NO quiet window (a zero-length window; the only
 *                       way a client can say "buzz me any hour")
 *   overnight (start > end) wraps midnight: quiet when now >= start OR now < end
 *   malformed window    falls back to the default 21:00–07:00 via normalizeQuiet
 */
function inQuietHours(nowMs, quiet, timeZone) {
  const q = normalizeQuiet(quiet);
  const start = hhmmToMinutes(q.start);
  const end = hhmmToMinutes(q.end);
  if (start === end) return false;
  const now = localMinutes(nowMs, timeZone);
  if (start < end) return now >= start && now < end;
  return now >= start || now < end;
}

// ─────────────────────────────────────────────────────────────────────────
// Category filtering
// ─────────────────────────────────────────────────────────────────────────

/**
 * Client-supplied categories → the stored shape. Unknown strings are dropped;
 * an empty or absent selection stores null, which wantsCategory reads as
 * "everything" — default-on, so a subscription created before a category
 * existed still hears about it, the same reasoning notify.js applies to its
 * master switch defaulting on.
 */
function normalizeCategories(raw) {
  if (!Array.isArray(raw)) return null;
  const kept = raw.filter((c) => PUSH_CATEGORIES.includes(c));
  if (kept.length === 0 || kept.length === PUSH_CATEGORIES.length) return null;
  return [...new Set(kept)];
}

/** Does this stored subscription doc want this category? */
function wantsCategory(subDoc, category) {
  const cats = subDoc && subDoc.categories;
  if (!Array.isArray(cats) || cats.length === 0) return true;
  return cats.includes(category);
}

// ─────────────────────────────────────────────────────────────────────────
// Payload shaping
// ─────────────────────────────────────────────────────────────────────────

// Same discipline as the inbound SMS forward, stated at its call site in
// index.js: NO EMOJI, no notification chrome. Web push is not carrier-filtered
// but the notification shade is the same surface the forward lands on, and one
// voice is the point. Astral-plane code points (every emoji), variation
// selectors, ZWJ and the misc-symbols block go; accented Latin ("Chloé",
// "Côté") stays, because customers' names are not chrome.
const EMOJI_RE = /[\u{1F000}-\u{10FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu;
// Control chars (a push body is one line) and stray whitespace runs
// collapse to a single space.
const CONTROL_RE = /[\u0000-\u001F\u007F]/g;

function cleanLine(s, max) {
  const flat = String(s == null ? "" : s)
    .replace(EMOJI_RE, "")
    .replace(CONTROL_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= max) return flat;
  return flat.slice(0, max - 3) + "...";
}

/**
 * Build the payload the service worker's `push` handler receives.
 *
 * The shape is a CONTRACT with v2/public/sw.js: { title, body, category,
 * data: { id, url } }. `data.id` is the same id vocabulary the in-app layer
 * uses ('thread:<threadId>', 'lead:<leadId>') so the EXISTING
 * notificationclick handler — untouched — posts an id the page's open-handler
 * registry can already act on, and `data.url` is the same-origin path the SW
 * opens when no window exists. The url is validated HERE, at shaping time,
 * for the same reason sw.js validates it again at click time: a notification
 * payload is not a place to trust a string.
 */
function shapePushPayload(category, title, body, data) {
  const d = data && typeof data === "object" ? data : {};
  let url = "/";
  if (typeof d.url === "string" && d.url.startsWith("/") && !d.url.startsWith("//")) {
    url = d.url;
  }
  return {
    title: cleanLine(title, 80) || "New activity",
    body: cleanLine(body, 180),
    category: PUSH_CATEGORIES.includes(category) ? category : "sms",
    data: {
      id: typeof d.id === "string" && d.id ? d.id.slice(0, 200) : null,
      url,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Prune policy
// ─────────────────────────────────────────────────────────────────────────

/**
 * What to do with a subscription doc after one send attempt.
 *
 *   { action: 'ok',     failCount: 0 }  delivered — clear any strikes
 *   { action: 'fail',   failCount: n }  the push service says the subscription
 *                                       is GONE (404/410) — strike it
 *   { action: 'delete', failCount: n }  third gone-strike — remove the doc
 *   { action: 'keep',   failCount: n }  any other failure (timeout, 429, 5xx,
 *                                       413) — transient or our bug, never the
 *                                       subscriber's; no strike, no delete
 *
 * Three strikes rather than delete-on-first-410 because push services have
 * been observed answering 410 transiently during infra moves, and a deleted
 * doc is a phone that silently stops buzzing with nothing anywhere to say why.
 * Three consecutive GONEs is a browser that truly unsubscribed (uninstalled
 * PWA, cleared site data) — pruning those keeps the fan-out loop from paying
 * for dead endpoints forever.
 */
function pruneDecision(statusCode, priorFailCount) {
  const prior = Number.isFinite(priorFailCount) && priorFailCount > 0 ? Math.floor(priorFailCount) : 0;
  const code = Number(statusCode);
  if (code >= 200 && code < 300) return { action: "ok", failCount: 0 };
  if (code === 404 || code === 410) {
    const next = prior + 1;
    return { action: next >= 3 ? "delete" : "fail", failCount: next };
  }
  return { action: "keep", failCount: prior };
}

module.exports = {
  PUSH_CATEGORIES,
  DEFAULT_QUIET,
  DEFAULT_TZ,
  endpointDocId,
  hhmmToMinutes,
  normalizeQuiet,
  localMinutes,
  inQuietHours,
  normalizeCategories,
  wantsCategory,
  cleanLine,
  shapePushPayload,
  pruneDecision,
};
