// consent.js — CAN THIS APP TEXT THIS PERSON, answered in one runes-free leaf.
//
// Imports nothing. The two books (clients, leads) are PARAMETERS, never a
// store read, so the chase queue, both record drills, the composer, the
// conversation pane and the inbox all ask one function and a plain-node
// test can drive it with a fixture.
//
// Two shapes live here because two surfaces grew up asking the question in
// two vocabularies, and both are still consumed:
//
//   reachOf(...)    — the RECORD-first answer: who said stop, on which card,
//                     when, via what; whether a resume on the thread makes a
//                     record stale; whether the carrier has declared the
//                     number dead. Returns tone/label copy for a status row
//                     and `batchable` for a send loop.
//   consentOf(...)  — the THREAD-first answer the pane and the rail render:
//                     blocked, the keyword they texted, the source, and
//                     which of the two records is out of step ('crm' or
//                     'thread'), plus the carrier verdict.
//
// THE PHONE-KEY LAW. `reachKey` is the same last-ten-digits rule the
// campaign audience builder applies (campaigns.svelte.js's private
// phoneKey); v2/scripts/consent.test.mjs drives the two together on every
// fixture number so a person can never be opted out on one screen and in
// the audience on another. A seven-digit fragment keys to '' so a mangled
// value can never collide with a real customer.

/** A Firestore Timestamp, a Date, an ISO string -> ms, or null. */
export function reachAt(v) {
  if (v == null) return null;
  if (typeof v?.toMillis === 'function') { const n = v.toMillis(); return Number.isFinite(n) ? n : null; }
  if (typeof v?.toDate === 'function') { const d = v.toDate(); return (d instanceof Date && !isNaN(d.getTime())) ? d.getTime() : null; }
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/** The last ten digits of a sendable number; '' for anything else. */
export function reachKey(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 10) return d;
  if (d.length === 11 && d.startsWith('1')) return d.slice(-10);
  const intl = String(raw || '').trim().startsWith('+') && d.length >= 11 && d.length <= 15;
  return intl ? d.slice(-10) : '';
}

/**
 * The FIRST other card carrying this number that has opted out, from either
 * book — because a STOP belongs to the number, not the card it landed on.
 */
export function reachStopOnNumber(key, skipKind, skipId, clients = [], leads = []) {
  if (!key) return null;
  const scan = (arr, kind) => {
    for (const r of (arr || [])) {
      if (!r?.smsOptOut) continue;
      if (kind === skipKind && r.id === skipId) continue;
      if (reachKey(r.phone) !== key) continue;
      return { source: 'book', kind, id: r.id, who: r.name || '', at: reachAt(r.smsOptOutAt), via: r.smsOptOutVia || '' };
    }
    return null;
  };
  return scan(clients, 'client') || scan(leads, 'lead');
}

/**
 * Can this record be texted, and what does the app know about why not.
 *
 * @param record  the client or lead row (may be null for a cold thread)
 * @param kind    'client' | 'lead'
 * @param phone   the number to judge (defaults to record.phone)
 * @param thread  the threads/{id} doc when there is one
 * @param clients the client book (for the other-card-same-number rule)
 * @param leads   the lead book
 */
export function reachOf({ record = null, kind = 'client', phone = '', thread = null, clients = [], leads = [] } = {}) {
  const num = phone || record?.phone || '';
  const key = reachKey(num);
  const self = record?.smsOptOut
    ? { source: 'record', kind, id: record?.id ?? null, who: record?.name || '', at: reachAt(record.smsOptOutAt), via: record.smsOptOutVia || '' }
    : null;
  const other = self ? null : reachStopOnNumber(key, kind, record?.id, clients, leads);
  const threadStopped = thread?.smsOptOut === true;
  const threadResumed = thread?.smsOptOut === false && !!thread?.smsConsentAt;
  const stop = self || other || (threadStopped
    ? { source: 'thread', kind: 'thread', id: thread?.id ?? null, who: '',
        at: reachAt(thread.smsOptOutAt ?? thread.smsConsentAt), via: thread.smsConsentKeyword || '' }
    : null);
  const degraded = !!(threadStopped && !self && !other);
  const stale = !!(threadResumed && (self || other));
  const dead = record?.smsUnreachable
    ? { at: reachAt(record.smsUnreachableAt), code: record.smsUnreachableCode ?? null, why: record.smsUnreachableWhy || '' }
    : null;
  const blocked = !!stop && !stale;
  return {
    key, phone: num, sendable: !!key, stop, degraded, stale, dead, blocked,
    batchable: !!key && !blocked && !dead,
    tone: blocked ? 'red' : (stale || dead) ? 'amber' : (key ? 'green' : 'gray'),
    label: blocked ? 'Opted out — texts to this number are blocked'
      : stale ? 'They texted back to resume — the record still says opted out'
      : dead ? 'Carrier says this number is unreachable'
      : key ? 'OK to text'
      : (num ? 'Not a textable number' : 'No number on file')
  };
}

/**
 * A Firestore Timestamp, a Date, an ISO string, epoch ms -> ms; 0 when it is
 * none of those. The thread-first shape's clock.
 */
export function stampMs(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : 0;
  }
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isFinite(t) ? t : 0;
  }
  try {
    if (typeof v.toMillis === 'function') {
      const t = Number(v.toMillis());
      if (Number.isFinite(t)) return t;
    }
    if (typeof v.toDate === 'function') {
      const t = v.toDate()?.getTime();
      if (Number.isFinite(t)) return t;
    }
  } catch (_) { /* a malformed Timestamp is a missing one, not a crash */ }
  if (typeof v.seconds === 'number' && Number.isFinite(v.seconds)) {
    return v.seconds * 1000 + Math.trunc(Number(v.nanoseconds || 0) / 1e6);
  }
  return 0;
}

/**
 * Can this app text this person, and what does it know about why not.
 *
 *   blocked     — a send would be refused (by us, and then by Twilio 21610).
 *   keyword     — the word they actually sent ("STOP", "UNSUBSCRIBE").
 *   at          — when it happened, ms.
 *   source      — 'inbound-sms' when they said it themselves; 'crm' when
 *                 only the record carries it (set by hand, or by a 21610
 *                 during a blast).
 *   degraded    — 'crm'    : the thread is flagged, the CRM row is NOT.
 *                            THIS IS THE CASE THE OWNER GETS TEXTED ABOUT.
 *                 'thread' : they sent START, and the CRM row still says stop.
 *                 ''       : the two agree, or there is no record to disagree.
 *   unreachable — the carrier's verdict on the number itself (landline,
 *                 does not exist), which is not a consent fact at all but
 *                 answers the same question: can I text this person.
 *
 * A thread with NO record (`matchedKind: 'unknown'`) is the whole reason
 * this takes the thread doc first: the rail renders its consent toggle only
 * inside a client/lead branch, so a cold number that replied STOP showed
 * nothing at all and the composer stayed live.
 */
export function consentOf(thread, record) {
  const threadFlag = thread?.smsOptOut === true;
  const threadResumed = thread?.smsOptOut === false;
  const recFlag = record?.smsOptOut === true;
  const keyword = typeof thread?.smsConsentKeyword === 'string'
    ? thread.smsConsentKeyword.trim().toUpperCase().slice(0, 16)
    : '';
  const at = stampMs(thread?.smsOptOutAt)
    || stampMs(thread?.smsConsentAt)
    || stampMs(record?.smsOptOutAt);
  const source = threadFlag
    ? String(thread?.smsConsentSource || 'inbound-sms')
    : (recFlag ? 'crm' : '');
  let degraded = '';
  if (threadFlag && record && !recFlag) degraded = 'crm';
  else if (recFlag && threadResumed) degraded = 'thread';
  const unreachable = record?.smsUnreachable === true
    ? {
        at: stampMs(record.smsUnreachableAt),
        code: record.smsUnreachableCode ?? null,
        why: String(record.smsUnreachableWhy || '').slice(0, 160)
      }
    : null;
  return {
    blocked: threadFlag || recFlag,
    threadFlag, recFlag, keyword, at, source, degraded, unreachable
  };
}

/** What the operator is told when the composer refuses. Never a code. */
export function consentSentence(c) {
  if (!c?.blocked) return '';
  const said = c.keyword ? `They replied ${c.keyword}` : 'They opted out';
  const how = c.source === 'crm'
    ? 'Marked opted out on their record'
    : said;
  return `${how} — texts to this number are blocked. Internal notes and calls still work.`;
}
