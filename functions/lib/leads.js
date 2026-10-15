// The pure half of the request form (lead-fns.js leadSubmit): what a
// submission may contain, when it is a bot, when it is the same person asking
// again, and the exact lead document it becomes. No Firebase here — all of it
// runs under plain node in test/leads.test.cjs.
//
// The lead shape is the app's own (store.createLead, and the fields CWC Pro's
// website webhook wrote): source 'web', webLead true, a numeric id from the
// business's counter, `_phone` stamped the way app/src/lib/data/backends.js
// stamps it so texts from this number find the lead.

'use strict';

const FORM_ID_RE = /^[a-z0-9]{12,40}$/;
const OPEN_STATUSES = new Set(['new', 'contacted', 'quoted', 'sent']);
const NOTES_MAX = 8000;
const MIN_FILL_MS = 1500;          // faster than a person can fill the form in
const DAILY_CAP = 200;             // new leads per form per day, whatever the IP

const EST = require('./estimate.js');
const REF = require('./referrals.js');

const LIMITS = Object.freeze({ name: 80, phone: 30, email: 120, address: 200, message: 1000, service: 80, services: 8 });
// When the customer would like it done — one tap on the form, so the office
// can see "as soon as possible" from "just getting a price" at a glance.
// Keep in step with app/src/lib/leadForm.js LEAD_TIMINGS.
const TIMINGS = Object.freeze({
  asap: 'As soon as possible',
  'this-week': 'This week',
  'next-weeks': 'In the next couple of weeks',
  pricing: 'Just getting a price'
});

function clampText(v, max) {
  if (v == null || typeof v === 'object') return '';
  const s = String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n?/g, '\n').trim();
  return s.length > max ? s.slice(0, max) : s;
}
const oneLine = (v, max) => clampText(v, max).replace(/\s+/g, ' ');

/** A phone in the app's comparable form (+1XXXXXXXXXX) — mirrors backends.phoneKeyOf. */
function phoneKey(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return '+' + d;
}
const phoneOk = (raw) => { const n = String(raw || '').replace(/\D/g, '').length; return n >= 10 && n <= 15; };
const emailOk = (e) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(e);

/**
 * Validate a submission against the form it was sent to.
 * @returns {{ spam: true } | { error: string, field: string } | { value: object }}
 */
function validateRequest(body, form = {}) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  // A field no person sees, and a form filled in faster than a person can:
  // both are bots. They get a thank-you and nothing is written.
  if (clampText(b.website, 200)) return { spam: true };
  const elapsed = Number(b.elapsedMs);
  if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < MIN_FILL_MS) return { spam: true };

  const name = oneLine(b.name, LIMITS.name);
  const phone = oneLine(b.phone, LIMITS.phone);
  const email = oneLine(b.email, LIMITS.email).toLowerCase();
  const address = oneLine(b.address, LIMITS.address);
  const message = clampText(b.message, LIMITS.message);
  const offered = Array.isArray(form.services) ? form.services.map((s) => String(s)) : [];
  const services = [];
  for (const s of Array.isArray(b.services) ? b.services.slice(0, 24) : []) {
    const label = oneLine(s, LIMITS.service);
    // Only services this business offers — the request cannot invent one.
    if (label && offered.includes(label) && !services.includes(label)) services.push(label);
    if (services.length >= LIMITS.services) break;
  }

  const timing = typeof b.timing === 'string' && Object.prototype.hasOwnProperty.call(TIMINGS, b.timing) ? b.timing : '';

  if (name.length < 2) return { error: 'name', field: 'name' };
  if (!phone && !email) return { error: 'contact', field: 'phone' };
  if (phone && !phoneOk(phone)) return { error: 'phone', field: 'phone' };
  if (email && !emailOk(email)) return { error: 'email', field: 'email' };
  // An instant estimate the form showed: recomputed here from the form's own
  // published prices (lib/estimate.js) — the customer's figures are never kept.
  let estimate = null;
  if (form.showPrices === true && form.pricing && Array.isArray(b.estimate)) {
    const est = EST.computeEstimate(form.pricing, b.estimate);
    if (est.lines.length) {
      const taxLabel = String((form.business && form.business.taxLabel) || 'tax').slice(0, 20);
      estimate = { lines: est.lines, subtotal: est.subtotal, total: est.total, minimumApplied: est.minimumApplied, taxLabel };
    }
  }
  // A friend's referral code off the link (?ref=); lead-fns.js looks it up.
  const ref = REF.readRef(b.ref);
  return { value: { name, phone, email, address, services, message, timing, estimate, ref } };
}

/** "Oct 13, 2026" — the day a note was written, where the business is (an
 *  evening request in Ontario is not tomorrow's), in words, not ISO. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function noteDay(nowIso, tz) {
  const d = new Date(nowIso);
  if (Number.isNaN(d.getTime())) return String(nowIso || '').slice(0, 10);
  // The calendar day there, then our own month names — locale data differs
  // between Node versions ("Sep" / "Sept."), and the AI strips this prefix.
  const parts = (zone) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(d).map((p) => [p.type, p.value]));
  let p;
  try { p = parts(tz || 'America/Toronto'); } catch (_) { p = parts('America/Toronto'); }
  return `${MONTHS[Number(p.month) - 1]} ${Number(p.day)}, ${p.year}`;
}
/** Strips a note's date prefix, old ("[2026-10-13] ") or new ("Oct 13, 2026 — "). */
const NOTE_DAY_RE = /\[\d{4}-\d{2}-\d{2}\]\s*|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4} — /g;

/** The line a submission adds to a lead's notes. */
function noteLine(value, nowIso, tz) {
  const parts = [];
  if (value.services.length) parts.push(`Asked about: ${value.services.join(', ')}.`);
  if (value.timing && TIMINGS[value.timing]) parts.push(`When: ${TIMINGS[value.timing]}.`);
  if (value.estimate) parts.push(EST.estimateNote(value.estimate, value.estimate.taxLabel));
  if (value.message) parts.push(value.message);
  if (value.referredBy && value.referredBy.name) {
    parts.push(`Referred by ${value.referredBy.name}.` + (value.referredBy.friendReward ? ` Promised $${value.referredBy.friendReward} off their first visit.` : ''));
  }
  return parts.length ? `${noteDay(nowIso, tz)} — ${parts.join(' ')}` : '';
}

function clampTail(s, max = NOTES_MAX) {
  const str = String(s == null ? '' : s);
  return str.length > max ? '…[older notes truncated]\n' + str.slice(-max) : str;
}

const isOpen = (l) => OPEN_STATUSES.has(String(l?.status || 'new').toLowerCase());

/**
 * The still-open lead this submission is a follow-up from, if any: same phone
 * first, else (a submission with no phone) same email. Newest first.
 */
function findDuplicate(leads, value) {
  const list = (Array.isArray(leads) ? leads : []).filter(isOpen)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const key = phoneKey(value.phone);
  if (key) {
    const hit = list.find((l) => (l._phone || phoneKey(l.phone)) === key);
    if (hit) return hit;
  }
  if (value.email) {
    const hit = list.find((l) => String(l.email || '').toLowerCase().trim() === value.email);
    if (hit) return hit;
  }
  return null;
}

/** The fields a follow-up updates on the lead it matched. `appended` false = nothing new said. */
function mergePatch(prev, value, nowIso, tz) {
  const line = noteLine(value, nowIso, tz);
  const already = Boolean(line) && String(prev.notes || '').includes(line);
  const patch = {
    lastInboundAt: nowIso,
    updatedAt: Date.now()
  };
  if (!prev.name && value.name) patch.name = value.name;
  if (!prev.phone && value.phone) { patch.phone = value.phone; patch._phone = phoneKey(value.phone); }
  if (!prev.email && value.email) patch.email = value.email;
  if (!prev.address && value.address) patch.address = value.address;
  if (!prev.service && value.services.length) patch.service = value.services.join(', ');
  // The latest answer wins: "just a price" last month, "this week" today.
  if (value.timing) patch.timing = value.timing;
  if (value.estimate) patch.estimate = value.estimate;
  if (line && !already) patch.notes = clampTail([prev.notes, line].filter(Boolean).join('\n'));
  return { patch, appended: Boolean(line) && !already };
}

/** A new lead document, in the app's shape. */
function newLead(id, value, nowIso, formId, tz) {
  return {
    id,
    name: value.name,
    phone: value.phone,
    email: value.email,
    address: value.address,
    service: value.services.join(', '),
    ...(value.timing ? { timing: value.timing } : {}),
    ...(value.estimate ? { estimate: value.estimate } : {}),
    ...(value.referredBy ? { referredBy: value.referredBy } : {}),
    notes: noteLine(value, nowIso, tz),
    status: 'new',
    source: 'web',
    sourceForm: 'request-form',
    webLead: true,
    createdAt: nowIso,
    dateReceived: nowIso,
    lastInboundAt: nowIso,
    _createdAt: nowIso,
    _createdBy: 'leadForm',
    _form: formId,
    _phone: phoneKey(value.phone),
    updatedAt: Date.now()
  };
}

/** The next free lead id: past the counter and past anything already stored. */
function nextLeadId(counter, takenFn, cap = 50) {
  let n = (Number(counter) || 0) + 1;
  for (let i = 0; i < cap && takenFn(n); i++) n++;
  return n;
}

/** What the customer reads after sending. */
function thanks(businessName, name) {
  const first = String(name || '').trim().split(/\s+/)[0] || '';
  const who = String(businessName || '').trim() || 'We';
  // No promised response time — that is the business's to make, not ours.
  return `Thanks${first ? ', ' + first : ''}! ${who} will be in touch.`;
}

/** The office's push: who, what, how to reach them. */
function pushText(value, { merged = false } = {}) {
  const title = merged ? `${value.name} asked again` : `New request: ${value.name}`;
  const what = value.services.length ? value.services.join(', ') : (value.message ? value.message.slice(0, 60) : 'A quote');
  const reach = value.phone || value.email;
  const when = (value.timing && value.timing !== 'pricing' && TIMINGS[value.timing] ? ' · ' + TIMINGS[value.timing] : '')
    + (value.estimate ? ' · est. $' + Math.round(value.estimate.total).toLocaleString('en-CA') : '');
  const ref = value.referredBy && value.referredBy.name ? ` · referred by ${value.referredBy.name}` : '';
  return { title, body: `${what}${when}${ref}${reach ? ' · ' + reach : ''}${value.address ? ' · ' + value.address : ''}` };
}

module.exports = { noteDay, NOTE_DAY_RE,
  FORM_ID_RE, OPEN_STATUSES, NOTES_MAX, MIN_FILL_MS, DAILY_CAP, LIMITS, TIMINGS,
  phoneKey, validateRequest, noteLine, clampTail, isOpen, findDuplicate, mergePatch, newLead, nextLeadId, thanks, pushText
};
