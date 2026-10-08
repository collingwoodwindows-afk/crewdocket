// The pure half of texting: phone forms, the opt-out keyword rule, Twilio's
// webhook signature, message status order, and the daily cap. No Firebase and
// no network, so all of it runs under plain node in test/texting.test.cjs.
//
// THE MODEL (server-only unless noted)
//   textingAccounts/{org}      the business's Twilio subaccount + number
//   textingNumbers/{e164}      which business a number belongs to (inbound routing)
//   sendClaims/{org}_{req}     one text per client request id (retries dedupe)
//   orgs/{org}/threads/{id}    one conversation per remote number (members read)
//     └ messages/{sid}         each text, stamped with `org` for the rules
//     └ consentEvents/{sid}    append-only STOP / START ledger
//   orgs/{org}/usage/{day|month}  send counts (owner reads)
//   orgs/{org}/meta/shared → settings.texting = { number, status }
//                              what the app reads; only the server writes it

'use strict';

const crypto = require('node:crypto');

/** +1XXXXXXXXXX for a North American number; +digits for anything else. */
function normalizePhone(raw) {
  if (!raw) return '';
  const digits = String(raw).replace(/[^\d]/g, '');
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits[0] === '1') return '+' + digits;
  if (digits.length >= 10 && String(raw).trim().startsWith('+')) return '+' + digits;
  return digits ? '+' + digits : '';
}

/** One thread per remote number. MUST equal app/src/lib/comms.svelte.js threadIdForPhone. */
function threadIdForPhone(e164) {
  return String(e164 || '').replace(/[^\d+]/g, '');
}

/** For logs: the last four digits, never the whole number. */
function phoneTail(p) {
  const d = String(p == null ? '' : p).replace(/[^\d]/g, '');
  return d ? '…' + d.slice(-4) : '';
}

/** A request-body id kept only if it is a plain scalar (never a nested object). */
function scalarId(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v.slice(0, 120);
  return null;
}

function previewSnippet(text) {
  const t = String(text || '');
  return t.length > 90 ? t.slice(0, 87) + '...' : t;
}

/** The area code of a North American number, or ''. */
function areaCodeOf(raw) {
  const e = normalizePhone(raw);
  return /^\+1\d{10}$/.test(e) ? e.slice(2, 5) : '';
}

// ─── Opt-out keywords ─────────────────────────────────────────────────────
// Twilio's own Advanced Opt-Out lists, plus UNSUB. The keyword must be the
// WHOLE message once reduced to letters, exactly as the carrier reads it:
// "STOP", " stop. ", "Stop!" match; "can I cancel thursday" does not. Looser
// than the carrier and we silence a customer asking to reschedule; tighter and
// we keep texting a number the carrier already blocks. Ported unchanged from
// CWC Pro, where it has run on live traffic.
const OPT_OUT_KEYWORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'UNSUB', 'CANCEL', 'QUIT', 'END']);
const RESUME_KEYWORDS = new Set(['START', 'UNSTOP', 'YES']);

function detectConsentKeyword(body) {
  const raw = String(body == null ? '' : body);
  if (!raw || raw.length > 60) return null;
  const letters = raw.replace(/[^A-Za-z]+/g, '').toUpperCase();
  if (!letters || letters.length > 12) return null;
  if (OPT_OUT_KEYWORDS.has(letters)) return { action: 'opt-out', keyword: letters };
  if (RESUME_KEYWORDS.has(letters)) return { action: 'resume', keyword: letters };
  return null;
}

/**
 * Whether to honour a keyword. "YES" is a resume word to the carrier and also
 * the commonest reply to "does Thursday work?", so it only counts when the
 * number is currently opted out. STOP, START and UNSTOP always count.
 */
function honourConsent(hint, currentlyOptedOut) {
  if (!hint) return null;
  if (hint.action === 'opt-out') return hint;
  if (hint.keyword !== 'YES' || currentlyOptedOut) return hint;
  return null;
}

// ─── Send claims ──────────────────────────────────────────────────────────
/** A client request id, if well-formed; otherwise null (never rejected). */
function claimKeyOf(requestId) {
  if (typeof requestId !== 'string') return null;
  const k = requestId.toLowerCase();
  return /^[a-z0-9_-]{8,64}$/.test(k) ? k : null;
}
const SEND_CLAIM_STALE_MS = 2 * 60 * 1000;

// ─── Webhook signature ────────────────────────────────────────────────────
// X-Twilio-Signature = base64(HMAC-SHA1(authToken, url + every POST param
// name and value, sorted by name)). The auth token is the one of the ACCOUNT
// THAT OWNS THE NUMBER — here, the business's subaccount.
function twilioSignature(authToken, url, params) {
  const keys = Object.keys(params || {}).sort();
  let data = String(url);
  for (const k of keys) {
    const v = params[k];
    data += k + (Array.isArray(v) ? v.join('') : (v == null ? '' : String(v)));
  }
  return crypto.createHmac('sha1', String(authToken)).update(Buffer.from(data, 'utf8')).digest('base64');
}

function validTwilioSignature(authToken, signature, url, params) {
  if (!authToken || !signature) return false;
  const want = Buffer.from(twilioSignature(authToken, url, params));
  const got = Buffer.from(String(signature));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

// ─── Message status ───────────────────────────────────────────────────────
// Twilio retries callbacks and delivers them out of order. A status only ever
// moves UP this ladder, so a late "sent" can never walk a "delivered" back.
// "delivered" outranks "undelivered": a text that did arrive is not dead.
const STATUS_RANK = {
  accepted: 0, queued: 0, scheduled: 0,
  sending: 1,
  sent: 2,
  failed: 3, undelivered: 3,
  delivered: 4, received: 4, read: 5
};
function statusRank(s) {
  const r = STATUS_RANK[String(s || '').toLowerCase()];
  return r == null ? -1 : r;
}
function statusMovesUp(from, to) {
  return statusRank(to) > statusRank(from);
}

// ─── Caps and metering ────────────────────────────────────────────────────
/** Texts one business may send in one UTC day unless its account says more. */
const DEFAULT_DAILY_CAP = 300;

function dayKey(now = Date.now()) {
  return 'day-' + new Date(now).toISOString().slice(0, 10);
}
function monthKey(now = Date.now()) {
  return 'month-' + new Date(now).toISOString().slice(0, 7);
}

/**
 * One cap step: given today's count and the cap, may one more text go?
 * @returns {{ allowed: boolean, next: number }}
 */
function capStep(count, cap = DEFAULT_DAILY_CAP) {
  const n = Number(count) || 0;
  const c = Number.isFinite(Number(cap)) && Number(cap) > 0 ? Number(cap) : DEFAULT_DAILY_CAP;
  return n >= c ? { allowed: false, next: n } : { allowed: true, next: n + 1 };
}

// ─── Numbers ──────────────────────────────────────────────────────────────
/** How a subaccount is named in the Twilio console: findable by business and id. */
function subaccountName(orgName, orgId) {
  const name = String(orgName || 'Business').replace(/[^\w .&'-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return `CrewDocket · ${name} · ${String(orgId).slice(0, 12)}`;
}

/** The only number shapes a business may claim: a North American local number. */
function claimableNumber(raw) {
  const e = normalizePhone(raw);
  return /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(e) ? e : '';
}

// ─── Who may text ─────────────────────────────────────────────────────────
// A business number costs money every month, so getting one is gated. The
// door opens for EVERY business when TEXTING_OPEN is 'true'; until then the
// CrewDocket team can open it for ONE business from the platform console
// (textingAccounts/{org}.allowed). A suspended business keeps its number but
// sends nothing until it is resumed. Pure: the functions read the flags,
// this decides.
//
// @param {{ open?: boolean, configured?: boolean, acct?: object }} o
// @returns {{ canClaim: boolean, canSend: boolean, reason: string }}
function textingAccess({ open = false, configured = false, acct = {} } = {}) {
  const a = acct || {};
  if (!configured) return { canClaim: false, canSend: false, reason: 'not-configured' };
  if (a.suspended === true) return { canClaim: false, canSend: false, reason: 'suspended' };
  const entitled = open === true || a.allowed === true;
  const hasNumber = !!a.number && a.status === 'active' && !!a.subSid;
  return {
    canClaim: entitled && !hasNumber,
    canSend: hasNumber,
    reason: hasNumber ? 'active' : entitled ? 'can-claim' : 'not-open'
  };
}

/** What a platform action writes on textingAccounts/{org}, or null if unknown. */
const PLATFORM_TEXTING_ACTIONS = Object.freeze(['allow', 'revoke', 'suspend', 'resume', 'cap']);
function textingActionPatch(action, opts = {}) {
  switch (action) {
    case 'allow':   return { allowed: true };
    case 'revoke':  return { allowed: false };
    case 'suspend': return { suspended: true };
    case 'resume':  return { suspended: false };
    case 'cap': {
      const n = Math.round(Number(opts.dailyCap));
      return Number.isFinite(n) && n >= 1 && n <= 5000 ? { dailyCap: n } : null;
    }
    default: return null;
  }
}

module.exports = {
  textingAccess, PLATFORM_TEXTING_ACTIONS, textingActionPatch,
  normalizePhone, threadIdForPhone, phoneTail, scalarId, previewSnippet, areaCodeOf,
  OPT_OUT_KEYWORDS, RESUME_KEYWORDS, detectConsentKeyword, honourConsent,
  claimKeyOf, SEND_CLAIM_STALE_MS,
  twilioSignature, validTwilioSignature,
  STATUS_RANK, statusRank, statusMovesUp,
  DEFAULT_DAILY_CAP, dayKey, monthKey, capStep,
  subaccountName, claimableNumber
};
