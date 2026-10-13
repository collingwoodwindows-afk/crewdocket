// The customer page: one link per customer that always shows what's coming
// up, what they owe, the quotes waiting on them, and what was done lately.
// Pure — hub-fns.js reads the records with the admin SDK and this turns them
// into the world-readable doc at publicShares/hub_<clientId>_<suffix>.
//
// World-readable means the doc carries only what the business would put on a
// quote anyway: the customer's FIRST name, dates and services, document
// numbers and amounts, and the links the business already sent. No address,
// no phone, no email, no notes, no crew, no pay.

'use strict';

const crypto = require('crypto');
const REF = require('./referrals.js');

/** The customer-facing letterhead keys (app/src/lib/business.js PUBLIC_BUSINESS_KEYS). */
const PUBLIC_BUSINESS_KEYS = Object.freeze([
  'name', 'legalName', 'shortName', 'tagline', 'ownerName', 'ownerFirstName', 'signoff',
  'phone', 'phoneE164', 'email', 'etransferEmail', 'website', 'websiteUrl',
  'city', 'region', 'regionCode', 'country', 'serviceArea', 'about',
  'businessNumber', 'taxLabel', 'currency', 'locale', 'timeZone'
]);

const MAX_UPCOMING = 6;
const MAX_DONE = 5;
const MAX_DUE = 10;
const MAX_PAID = 3;
const MAX_QUOTES = 5;
const PAID_WINDOW_DAYS = 120;

/** Same shape as publicBusinessSnapshot() in the app, from settings.business. */
function businessSnapshot(settings) {
  const b = (settings && typeof settings.business === 'object' && settings.business) || {};
  const out = {};
  for (const k of PUBLIC_BUSINESS_KEYS) {
    const v = b[k];
    out[k] = (typeof v === 'string' && v.trim()) || (typeof v === 'number' && Number.isFinite(v)) ? v : null;
  }
  const r = typeof b.reviewUrl === 'string' ? b.reviewUrl.trim() : '';
  out.reviewUrl = /^https?:\/\//i.test(r) ? r : null;
  return out;
}

/** YYYY-MM-DD for `now` in the business's time zone (falls back to Toronto). */
function todayIn(timeZone, now = Date.now()) {
  const fmt = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
  try { return fmt(timeZone || 'America/Toronto'); } catch (_) { return fmt('America/Toronto'); }
}

const isoDay = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '');
const money = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
const str = (v, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function jobDone(j) {
  const s = String(j.status || '').toLowerCase();
  return s === 'done' || s === 'completed' || !!j.completedAt;
}
function jobOff(j) {
  const s = String(j.status || '').toLowerCase();
  return s === 'cancelled' || s === 'canceled' || s === 'skipped' || j.cancelled === true;
}
function invoicePaid(i) {
  return i.paid === true || String(i.payStatus || '').toLowerCase() === 'paid';
}
function invoiceOff(i) {
  const s = String(i.status || '').toLowerCase();
  return s === 'void' || s === 'voided' || i.void === true || i.deleted === true;
}
/** What a quote is worth: an override first (a $0 re-do is a real answer), then grand. */
function quoteAmount(q) {
  if (q.totalOverride != null && Number.isFinite(Number(q.totalOverride))) return money(q.totalOverride);
  return money(q.grand);
}
/** A share id the business already sent — only those are linked from the page. */
const shareToken = (v) => (typeof v === 'string' && /^(quote|inv)_[0-9]+_[a-z0-9]{12,40}$/.test(v) ? v : '');

/** The customer's first name, or the whole name for a business customer. */
function greetingName(client) {
  const name = str(client && client.name, 80);
  if (!name) return '';
  const commercial = /commercial|business|company/i.test(String(client.type || ''));
  return commercial ? name : name.split(/\s+/)[0];
}

/**
 * Build the hub doc.
 * @param {{ client: object, jobs?: object[], invoices?: object[], quotes?: object[],
 *           settings?: object, now?: number }} input
 */
function hubDoc({ client, jobs = [], invoices = [], quotes = [], settings = {}, now = Date.now() }) {
  const business = businessSnapshot(settings);
  const today = todayIn(business.timeZone, now);
  const paidSince = todayIn(business.timeZone, now - PAID_WINDOW_DAYS * 86400e3);

  const upcoming = jobs
    .filter((j) => j && !jobDone(j) && !jobOff(j) && isoDay(j.date) && isoDay(j.date) >= today)
    .sort((a, b) => (isoDay(a.date) + str(a.time, 5)).localeCompare(isoDay(b.date) + str(b.time, 5)))
    .slice(0, MAX_UPCOMING)
    .map((j) => ({
      id: String(j.id ?? ''),
      date: isoDay(j.date),
      time: /^\d{1,2}:\d{2}$/.test(str(j.time, 5)) ? str(j.time, 5) : '',
      service: str(j.service),
      // A day they asked for that the office hasn't answered yet.
      asked: j.changeAsk && isoDay(j.changeAsk.date) && isoDay(j.changeAsk.from) === isoDay(j.date) ? isoDay(j.changeAsk.date) : ''
    }));

  // Done early (a visit booked for tomorrow, finished today) reads as the
  // day it was done, never as "Tomorrow" under "Done lately".
  const doneDay = (j) => {
    const d = isoDay(j.date);
    if (d <= today) return d;
    const at = typeof j.completedAt === 'number' ? todayIn(business.timeZone, j.completedAt)
      : isoDay(j.completedAt) || (j.completedAt && typeof j.completedAt.toMillis === 'function' ? todayIn(business.timeZone, j.completedAt.toMillis()) : '');
    return at && at <= today ? at : today;
  };
  const hidden = new Set(invoices.filter((i) => i && i.hidePhotos === true && i.jobId != null).map((i) => String(i.jobId)));
  const done = jobs
    .filter((j) => j && jobDone(j) && !jobOff(j) && isoDay(j.date))
    .map((j) => ({ id: String(j.id ?? ''), date: doneDay(j), service: str(j.service), photos: !hidden.has(String(j.id)) }))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, MAX_DONE);

  const sent = invoices.filter((i) => i && !invoiceOff(i) && shareToken(i.shareId));
  const due = sent
    .filter((i) => !invoicePaid(i))
    .sort((a, b) => isoDay(a.date).localeCompare(isoDay(b.date)))
    .slice(0, MAX_DUE)
    .map((i) => ({
      num: Number(i.num ?? i.id) || 0, date: isoDay(i.date), amount: money(i.grand ?? i.total),
      partial: String(i.payStatus || '').toLowerCase() === 'partial', token: shareToken(i.shareId)
    }));
  const paid = sent
    .filter((i) => invoicePaid(i) && (isoDay(i.paidAt) || isoDay(i.date)) >= paidSince)
    .sort((a, b) => (isoDay(b.paidAt) || isoDay(b.date)).localeCompare(isoDay(a.paidAt) || isoDay(a.date)))
    .slice(0, MAX_PAID)
    .map((i) => ({ num: Number(i.num ?? i.id) || 0, date: isoDay(i.paidAt) || isoDay(i.date), amount: money(i.grand ?? i.total), token: shareToken(i.shareId) }));

  const open = quotes
    .filter((q) => q && shareToken(q.shareId))
    .filter((q) => {
      const s = String(q.status || '').toLowerCase();
      if (s === 'sent' || s === 'viewed') return !isoDay(q.expires) || isoDay(q.expires) >= today;
      return s === 'accepted' && q.convertedJobId == null;
    })
    .sort((a, b) => (Number(b.num) || 0) - (Number(a.num) || 0))
    .slice(0, MAX_QUOTES)
    .map((q) => ({
      num: Number(q.num ?? q.id) || 0, service: str(q.service || q.title), amount: quoteAmount(q),
      status: String(q.status).toLowerCase() === 'accepted' ? 'accepted' : 'waiting',
      expires: isoDay(q.expires), token: shareToken(q.shareId)
    }));

  const formId = settings && settings.leadForm && typeof settings.leadForm.id === 'string' && /^[a-z0-9]{12,40}$/.test(settings.leadForm.id)
    ? settings.leadForm.id : '';

  // Their "send a friend" link, while the referral program is on.
  const ref = REF.referralConfig(settings);
  const refLink = ref.on ? REF.refLink(formId, client.refCode) : '';
  const referral = refLink ? { link: refLink, reward: ref.reward, friendReward: ref.friendReward } : null;

  return {
    kind: 'hub',
    clientId: Number(client.id),
    firstName: greetingName(client),
    business,
    formId,
    referral,
    upcoming,
    done,
    due,
    totalDue: money(due.reduce((s, d) => s + d.amount, 0)),
    paid,
    quotes: open,
    updatedAt: now
  };
}

/** A new hub token: hub_<clientId>_<16 random base-36 characters>. */
function newHubToken(clientId, rand = crypto.randomBytes) {
  const id = Math.floor(Number(clientId));
  if (!Number.isFinite(id) || id < 0) throw new Error('hub: bad client id');
  const bytes = rand(16);
  let s = '';
  for (const b of bytes) s += (b % 36).toString(36);
  return `hub_${id}_${s}`;
}
const HUB_TOKEN_RE = /^hub_[0-9]+_[a-z0-9]{12,40}$/;

/** The client ids a record write touches (before and after, deduplicated). */
function touchedClients(before, after) {
  const out = new Set();
  for (const d of [before, after]) {
    const n = d && d.clientId != null && d.clientId !== '' ? Number(d.clientId) : NaN;
    if (Number.isFinite(n)) out.add(n);
  }
  return [...out];
}

/** Does this write change anything the customer page shows? (Skips view stamps and edits by the crew to notes.) */
const HUB_FIELDS = ['clientId', 'date', 'time', 'service', 'title', 'status', 'completedAt', 'cancelled', 'paid', 'payStatus', 'hidePhotos',
  'paidAt', 'grand', 'total', 'totalOverride', 'shareId', 'expires', 'num', 'convertedJobId', 'void', 'deleted', 'changeAsk'];
function hubRelevantChange(before, after) {
  if (!before || !after) return true;
  return HUB_FIELDS.some((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
}

/** Did a settings write change what every customer page shows (letterhead, request form)? */
function letterheadChanged(beforeSettings, afterSettings) {
  const pick = (s) => JSON.stringify({ b: businessSnapshot(s || {}), f: (s && s.leadForm && s.leadForm.id) || '', r: REF.referralConfig(s || {}) });
  return pick(beforeSettings) !== pick(afterSettings);
}

/** What a client write means for their page: 'rebuild', 'retire' or null. */
function clientHubAction(before, after) {
  const token = (d) => (d && typeof d.hubShareId === 'string' && HUB_TOKEN_RE.test(d.hubShareId) ? d.hubShareId : '');
  if (before && !after) return token(before) ? 'retire' : null;
  if (!token(after)) return null;
  if (!before || token(before) !== token(after)) return null;   // made by clientHubLink, which builds it itself
  return greetingName(before) !== greetingName(after) ? 'rebuild' : null;
}

module.exports = {
  PUBLIC_BUSINESS_KEYS, businessSnapshot, todayIn, hubDoc, greetingName, newHubToken, HUB_TOKEN_RE,
  touchedClients, hubRelevantChange, quoteAmount, letterheadChanged, clientHubAction
};
