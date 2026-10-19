// THE AUDIT TRAIL — who did what, when.
//
// This module reconstructs a truthful history for a record — a JOB, an
// INVOICE or a CLIENT — from the stamps that ALREADY exist on the fat doc. It
// writes nothing. It is a READ layer.
//
// FIVE builders, and only five, because five is what the app mounts:
// auditForJob (JobDrill), auditForInvoice (InvoiceDrill), auditForClient
// (ClientDrill), auditForQuote (QuoteDrill), auditForLead (LeadDrill), all
// rendered through ActivityFeed. There used to be a BUILDERS map, an
// auditFor(kind, …) dispatcher, a ctxFromStore() helper and builders for
// Commercial/Crew: ~313 lines that nothing imported and no route could
// reach. They were deleted rather than kept "for when the drills wire up",
// because an unreachable builder is not a feature, it is a second definition
// of the event vocabulary drifting quietly out of sync with the live one.
// Quote and Lead came back under exactly that rule: each landed with its
// call site (QuoteDrill, LeadDrill), which had been hand-rolling a thinner
// timeline that printed the raw `by` stamp with no actorOf and no gap notes.
// A Commercial/Cleaner drill that wants a trail writes its builder then,
// against the event shape below, with a call site in the same commit.
//
// ─────────────────────────────────────────────────────────────────────────
// WHY THIS EXISTS
// ─────────────────────────────────────────────────────────────────────────
// Every mutation in store.svelte.js stamps the record it touches —
// createdBy/createdAt, lastEditedBy/lastEditedAt, completedBy/completedAt,
// arrivedBy/arrivedAt, startedBy/startedAt, omwBy/omwAt, paidAt, payMethod,
// cashCollector, chase.touches[]. The information is all there. What was
// missing is ONE place that reads it back the same way everywhere, so the
// story a job tells in its own drill matches the story it tells on the
// dashboard and in the client's history.
//
// Before this, seven components each hand-rolled their own `events` array.
// They disagreed on which fields to read, they disagreed on what to call the
// same event ("Marked paid" / "Invoice paid" / "Paid"), and — the reason this
// file exists — three of them read `_createdBy` as if it were a person.
//
// ─────────────────────────────────────────────────────────────────────────
// THE TWO STAMP FAMILIES (getting this wrong is how the old feeds lied)
// ─────────────────────────────────────────────────────────────────────────
//   createdBy / lastEditedBy / completedBy / arrivedBy / …
//       A PERSON. viewerName() — 'Sam', 'Duk', 'Jess'.
//   _createdBy / _createdAt
//       A PROVENANCE TAG, not a person: 'v2-quickschedule', 'v2-auto-invoice',
//       'recurring-series', 'v2-duplicate', 'comms-quickadd'. Rendering one of
//       these as an actor put "v2-auto-invoice" in the "by" slot of a money
//       row. ORIGIN, below, translates them into English instead.
//
// ─────────────────────────────────────────────────────────────────────────
// THE HONESTY RULE
// ─────────────────────────────────────────────────────────────────────────
// Where a stamp is missing, the event still appears and the actor reads
// "unknown". It is never hidden, and it is never guessed. An audit trail that
// quietly drops the events it can't attribute is worse than no audit trail,
// because the gap is invisible.
//
// The one place attribution takes real care is MONEY. The store never stamps
// a `paidBy` — markJobPaid / markInvoicePaid write `paidAt` and
// `lastEditedBy`/`lastEditedAt` in the SAME patch, with the same nowIso. So
// "who marked this paid" is knowable exactly when lastEditedAt still sits on
// the same write as paidAt (sameWrite() below, 5s tolerance — the invoice
// mirror inside ensureInvoiceForJob calls new Date() a few ms after the job
// side does). If the record was edited afterwards, lastEditedBy is the last
// EDITOR, not the person who took the money — and this module says "unknown"
// rather than naming the wrong person on a money row.
//
// ─────────────────────────────────────────────────────────────────────────
// THE EVENT SHAPE — one shape, every record type
// ─────────────────────────────────────────────────────────────────────────
//   {
//     id          stable key for {#each}
//     kind        machine kind — 'paid' | 'done' | 'chased' | 'edited' | …
//     at          ISO string (or null)
//     atMs        epoch ms (or NaN — undated events sink, they don't vanish)
//     label       plain English, sentence case: 'Marked paid'
//     detail      the consequence: 'Cash · Duk collected'  (or null)
//     actor       display name (or null)
//     actorKnown  false → the UI must render "unknown", not blank
//     amount      number (or null)
//     money       true → this row moved money; the feed treats it differently
//     tone        'green'|'amber'|'red'|'violet'|'cobalt'|'dim'
//     ref         'Invoice #118' — where the event happened, for merged feeds
//     source      { type, id } — for click-through
//     gap         a one-line note about what's MISSING (or null)
//   }
//
// Nothing here mutates its inputs. Everything is a pure function of the record
// (+ an optional ctx of the sibling arrays), so it is safe to call from inside
// a $derived — the property reads are tracked by whichever derived is running.

// Deliberately imports NOTHING but the two pure helper modules. No store, no
// firestore, no Svelte. This file is a read layer, so it stays runnable in
// plain node against fixture records — an audit trail you cannot test is not
// one you can trust. Cross-record lookups (a job's invoice, a client's jobs)
// come in through `ctx`: the caller passes a plain object of the live store
// arrays it needs — `{ invoices }`, `{ jobs, invoices, quotes }` — and every
// property read happens inside whatever $derived called the builder, so
// reactivity tracks normally and nothing is copied.
import { money as fmtMoney, invoiceDue, displayCleaner, payMethodLabel } from './format.js';
import { isJobDone, isJobPaid, isInvoicePaid } from './pay.js';

export const UNKNOWN_ACTOR = 'unknown';

// Two stamps belong to the same write if they land within this window. The
// store writes both sides of a paid-mirror in one patch but calls
// new Date() twice (markJobPaid, then ensureInvoiceForJob), so exact string
// equality would fail on a millisecond. 5s is far tighter than any human
// round-trip and far looser than the gap between those two calls.
const SAME_WRITE_MS = 5000;

// `_createdBy` provenance tags → what actually happened, in English.
// Anything unlisted falls through to null (rendered as no origin note at all,
// rather than leaking a code name into the UI).
const ORIGIN = {
  'v2-manual':         'entered by hand',
  'v2-quickadd':       'added from the + button',
  'v2-quickschedule':  'booked from the + button',
  'v2-duplicate':      'duplicated from another job',
  'v2-auto-invoice':   'raised automatically on completion',
  'v2-quote-convert':  'converted from a quote',
  'v2-recurring':      'from a recurring plan',
  'recurring-series':  'from a recurring plan',
  'v2-commercial':     'commercial project',
  'v2-hour-click':     'booked from the calendar',
  'comms-quickadd':    'added from Comms',
  'comms-onboard':     'added from Comms onboarding'
};

// ═══ TIME ════════════════════════════════════════════════════════════════

/**
 * Everything date-ish the fat doc holds → epoch ms. Firestore Timestamps,
 * Date objects, ISO strings, bare YYYY-MM-DD (anchored to local noon so a
 * date-only stamp doesn't jump a day across a timezone), epoch numbers.
 * Returns NaN — never throws, never silently returns 0 (a 0 would sort an
 * unparseable stamp to 1970 and bury it under real history).
 */
export function toMs(at) {
  if (at == null || at === '') return NaN;
  if (typeof at === 'number') return Number.isFinite(at) ? at : NaN;
  if (at instanceof Date) return at.getTime();
  if (typeof at?.toMillis === 'function') { try { return at.toMillis(); } catch { return NaN; } }
  if (typeof at?.toDate === 'function')   { try { return at.toDate().getTime(); } catch { return NaN; } }
  if (typeof at?.seconds === 'number')    return at.seconds * 1000;
  if (typeof at === 'string') {
    const s = /^\d{4}-\d{2}-\d{2}$/.test(at) ? at + 'T12:00:00' : at;
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}

/** Normalize any date-ish stamp to an ISO string, or null. */
export function toIso(at) {
  const ms = toMs(at);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

/** True when two stamps were written by the same patch. See SAME_WRITE_MS. */
export function sameWrite(a, b, tolerance = SAME_WRITE_MS) {
  const ma = toMs(a), mb = toMs(b);
  if (!Number.isFinite(ma) || !Number.isFinite(mb)) return false;
  return Math.abs(ma - mb) <= tolerance;
}

// ═══ ACTORS ══════════════════════════════════════════════════════════════

/**
 * Resolve a name stamp into { actor, actorKnown }. Blank / missing / a
 * provenance tag that leaked into a person field all resolve to unknown.
 */
export function actorOf(name) {
  const raw = String(name ?? '').trim();
  if (!raw) return { actor: null, actorKnown: false };
  // A provenance tag in a person slot is a data bug, not a person. Say so.
  if (ORIGIN[raw] || /^(v2|comms|recurring)-/.test(raw)) {
    return { actor: null, actorKnown: false };
  }
  return { actor: displayCleaner(raw) || raw, actorKnown: true };
}

/**
 * MONEY ATTRIBUTION. Who pressed the button that stamped `at` on this record?
 * Only answerable when lastEditedAt still sits on the same write as `at`.
 * Anything later means the record was edited after the fact and the editor is
 * NOT necessarily the person who took the money — so this returns unknown.
 */
function actorForStamp(rec, at) {
  if (!rec || !at) return { actor: null, actorKnown: false };
  // A payment now carries its own `paidBy` (stamped in the same write as
  // paidAt), which answers the question outright. Older records fall back to
  // the same-write rule below. (The comment said so; the code never looked —
  // so a payment marked a minute ago read "can no longer be proven".)
  if (rec.paidBy && at === rec.paidAt) return actorOf(rec.paidBy);
  if (sameWrite(rec.lastEditedAt, at)) return actorOf(rec.lastEditedBy);
  return { actor: null, actorKnown: false };
}

// ═══ EVENT CONSTRUCTION ══════════════════════════════════════════════════

let seq = 0;

function ev(o) {
  const at = toIso(o.at);
  return {
    id: o.id || `${o.kind || 'ev'}:${o.source?.type || '_'}:${o.source?.id ?? '_'}:${at || 'undated'}:${seq++}`,
    kind: o.kind || 'event',
    at,
    atMs: toMs(o.at),
    label: o.label || 'Activity',
    detail: o.detail || null,
    actor: o.actor ?? null,
    actorKnown: o.actorKnown === true,
    amount: Number.isFinite(Number(o.amount)) && o.amount !== null && o.amount !== '' ? Number(o.amount) : null,
    money: o.money === true,
    tone: o.tone || 'dim',
    ref: o.ref || null,
    source: o.source || null,
    gap: o.gap || null
  };
}

/** Drop nothing but nulls; an event with no timestamp is still an event. */
const keep = (list) => list.filter(Boolean);

// ═══ MONEY ═══════════════════════════════════════════════════════════════

/**
 * The one place that turns a paid record into the sentence a money row has to
 * be able to answer: what method, and who physically holds the cash.
 *
 * Cash with no `cashCollector` is not "fine, just blank" — it is the exact
 * shape of the Duk $950 problem (cash collected in the field that never
 * offset what the business owed him back). It gets an amber tone and a `gap`
 * note so the row reads as a hole in the record, not as a clean payment.
 */
function moneyDetail(rec) {
  const method = String(rec?.payMethod || '').trim();
  const collector = String(rec?.cashCollector || '').trim();
  const isCash = method.toLowerCase() === 'cash';
  const parts = [];
  let gap = null;
  let tone = 'green';

  // "e-transfer", not "Etransfer" — the app's one word for each method.
  if (method) parts.push(capitalize(payMethodLabel(method)));
  else { parts.push('method unrecorded'); gap = 'No payment method on this record.'; tone = 'amber'; }

  if (collector) {
    parts.push(`${displayCleaner(collector)} collected the cash`);
  } else if (isCash) {
    parts.push('collector unrecorded');
    gap = 'Cash with no collector — this money is not offsetting anyone\'s payout.';
    tone = 'amber';
  }
  return { detail: parts.join(' · '), gap, tone };
}

function capitalize(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  if (/[A-Z]/.test(t) && /[a-z]/.test(t)) return t;   // 'e-Transfer' survives
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// ═══ CHASE LADDER ════════════════════════════════════════════════════════
// chase.touches[] is append-only by contract (stampChase never replaces it),
// which makes it the most trustworthy history in the whole doc — and the
// only one where `by` is stamped per-touch.

function chaseEvents(rec, { type, id, ref, noun = 'Chased' }) {
  const touches = Array.isArray(rec?.chase?.touches) ? rec.chase.touches : [];
  const out = touches.map((t) => {
    const rung = Number(t?.rung) || 0;
    const { actor, actorKnown } = actorOf(t?.by);
    return ev({
      kind: 'chased',
      at: t?.ts,
      label: rung >= 2 ? `${noun} · final notice` : rung >= 1 ? `${noun} · firmer` : `${noun} · nudge`,
      detail: null,
      actor, actorKnown,
      tone: 'amber',
      ref, source: { type, id },
      gap: actorKnown ? null : 'No one is stamped on this follow-up.'
    });
  });
  const st = String(rec?.chase?.state || '').toLowerCase();
  if (st === 'dead') {
    out.push(ev({
      kind: 'chase-dead',
      at: rec.chase.deadAt || rec.chase.lastChasedAt,
      label: 'Written off',
      detail: rec.chase.deadReason || null,
      tone: 'red', ref, source: { type, id },
      ...actorForStamp(rec, rec.chase.deadAt || rec.chase.lastChasedAt)
    }));
  }
  if (rec?.chase?.snoozeUntil) {
    out.push(ev({
      kind: 'snoozed',
      at: rec.chase.lastChasedAt || rec.chase.snoozeUntil,
      label: 'Snoozed',
      detail: `back on the list ${String(rec.chase.snoozeUntil).slice(0, 10)}`,
      tone: 'dim', ref, source: { type, id }
    }));
  }
  return out;
}

// ═══ JOB ═════════════════════════════════════════════════════════════════

/**
 * A job's whole life: booked → confirmed → on my way → arrived → started →
 * done → invoiced → paid, plus the last edit.
 *
 * The day-of stamps (omwBy/arrivedBy/startedBy/completedBy) are the ONLY
 * first-class actor stamps in the app — they are written by name, by the
 * person standing on the driveway. They are reported as-is, no inference.
 */
export function auditForJob(job, ctx = {}) {
  if (!job) return [];
  const id = job.id;
  const ref = `Job #${id}`;
  const src = { type: 'job', id };
  const inv = ctx.invoice !== undefined
    ? ctx.invoice
    : (arrayOf(ctx, 'invoices').find(i => i && i.jobId === id) || null);

  const out = [];

  // ─── Booked ───
  const bookedAt = job.createdAt || job._createdAt || null;
  const origin = ORIGIN[String(job._createdBy || '')] || null;
  out.push(ev({
    kind: 'created',
    at: bookedAt || job.date,
    label: 'Job booked',
    detail: [job.service || null, origin].filter(Boolean).join(' · ') || null,
    ...actorOf(job.createdBy),
    amount: Number(job.total) || null,
    tone: 'violet', ref, source: src,
    gap: bookedAt ? null : 'No creation stamp — this row predates audit stamping.'
  }));

  if (job.confirmedAt) out.push(ev({
    kind: 'confirmed', at: job.confirmedAt, label: 'Confirmed with the client',
    ...actorOf(job.confirmedBy), tone: 'cobalt', ref, source: src
  }));

  if (job.omwAt) out.push(ev({
    kind: 'omw', at: job.omwAt, label: 'On the way',
    detail: job.omwEta && job.omwEta !== 'now' ? `ETA ${job.omwEta}` : null,
    ...actorOf(job.omwBy), tone: 'cobalt', ref, source: src
  }));

  if (job.arrivedAt) out.push(ev({
    kind: 'arrived', at: job.arrivedAt, label: 'Arrived on site',
    ...actorOf(job.arrivedBy), tone: 'cobalt', ref, source: src
  }));

  if (job.startedAt) out.push(ev({
    kind: 'started', at: job.startedAt, label: 'Started work',
    ...actorOf(job.startedBy), tone: 'cobalt', ref, source: src
  }));

  // ─── Done ───
  if (job.completedAt || isJobDone(job)) {
    const a = actorOf(job.completedBy);
    const bits = [];
    if (job.rating != null) bits.push(`${job.rating}★`);
    if (job.completionNotes) bits.push(String(job.completionNotes));
    if (Number(job.cleanerPayout) > 0) bits.push(`${fmtMoney(job.cleanerPayout)} crew cut locked in`);
    out.push(ev({
      kind: 'done',
      at: job.completedAt,
      label: 'Marked done',
      detail: bits.join(' · ') || null,
      ...a,
      tone: 'green', ref, source: src,
      gap: job.completedAt
        ? (a.actorKnown ? null : 'No one is stamped as having completed this.')
        : 'Job reads done but carries no completion stamp.'
    }));
  }

  // ─── Invoiced ───
  if (inv) {
    const raisedAt = inv._createdAt || inv.createdAt || inv.date;
    const auto = String(inv._createdBy || '') === 'v2-auto-invoice' || inv._auto === true;
    out.push(ev({
      kind: 'invoiced',
      at: raisedAt,
      label: `Invoice #${inv.num ?? inv.id} raised`,
      detail: auto ? 'raised automatically on completion' : (ORIGIN[String(inv._createdBy || '')] || null),
      // An auto-invoice is minted inside the same patch as the completion, so
      // the person who marked the job done IS the person who raised it.
      ...(auto && sameWrite(raisedAt, job.completedAt) ? actorOf(job.completedBy) : actorOf(inv.createdBy)),
      amount: invoiceDue(inv),
      tone: 'violet', ref, source: { type: 'invoice', id: inv.id }
    }));
  }

  // ─── Paid ─── the row that has to be unmistakable.
  if (job.paidAt || isJobPaid(job)) {
    const m = moneyDetail(job);
    const a = job.paidBy ? actorOf(job.paidBy) : actorForStamp(job, job.paidAt);
    out.push(ev({
      kind: 'paid',
      at: job.paidAt,
      label: 'Marked paid',
      detail: m.detail,
      ...a,
      amount: Number(job.total) || null,
      money: true,
      tone: m.tone, ref, source: src,
      gap: m.gap || (job.paidAt
        ? (a.actorKnown ? null : 'Edited since — who marked this paid can no longer be proven.')
        : 'Job reads paid but carries no paidAt stamp.')
    }));
  }

  out.push(...editEvent(job, { ref, src, suppressIfSameWriteAs: [job.paidAt, job.completedAt, job.startedAt, job.arrivedAt, job.omwAt, job.createdAt] }));
  return keep(out);
}

// ═══ INVOICE ═════════════════════════════════════════════════════════════

export function auditForInvoice(inv, ctx = {}) {
  if (!inv) return [];
  const id = inv.id;
  const ref = `Invoice #${inv.num ?? id}`;
  const src = { type: 'invoice', id };
  const out = [];
  const due = invoiceDue(inv);

  const raisedAt = inv._createdAt || inv.createdAt || inv.date;
  const auto = String(inv._createdBy || '') === 'v2-auto-invoice' || inv._auto === true;
  out.push(ev({
    kind: 'created',
    at: raisedAt,
    label: 'Invoice raised',
    detail: auto ? 'raised automatically on completion' : (ORIGIN[String(inv._createdBy || '')] || null),
    ...actorOf(inv.createdBy),
    amount: due,
    tone: 'violet', ref, source: src,
    gap: raisedAt ? null : 'No issue date on this invoice.'
  }));

  if (inv.sentAt) out.push(ev({
    kind: 'sent', at: inv.sentAt, label: 'Sent to the client',
    detail: inv.sentVia || null,
    ...actorForStamp(inv, inv.sentAt), tone: 'cobalt', ref, source: src
  }));

  if (inv.viewedAt) out.push(ev({
    kind: 'viewed', at: inv.viewedAt, label: 'Client opened it',
    detail: 'from the share link', tone: 'amber', ref, source: src
  }));

  if (inv.promisedAt) out.push(ev({
    kind: 'promised', at: inv.promisedAt, label: 'Payment promised',
    detail: inv.promisedNote || 'logged from their reply',
    ...actorForStamp(inv, inv.promisedAt), tone: 'amber', ref, source: src
  }));

  out.push(...chaseEvents(inv, { type: 'invoice', id, ref, noun: 'Chased' }));

  if (inv.paidAt || isInvoicePaid(inv)) {
    const m = moneyDetail(inv);
    const a = inv.paidBy ? actorOf(inv.paidBy) : actorForStamp(inv, inv.paidAt);
    out.push(ev({
      kind: 'paid',
      at: inv.paidAt,
      label: 'Marked paid',
      detail: m.detail,
      ...a,
      amount: due,
      money: true,
      tone: m.tone, ref, source: src,
      gap: m.gap || (inv.paidAt
        ? (a.actorKnown ? null : 'Edited since — who marked this paid can no longer be proven.')
        : 'Invoice reads paid but carries no paidAt stamp.')
    }));
  }

  out.push(...editEvent(inv, { ref, src, suppressIfSameWriteAs: [inv.paidAt, inv.sentAt, inv.promisedAt, inv._createdAt, inv.createdAt] }));
  return keep(out);
}

// ═══ QUOTE ═══════════════════════════════════════════════════════════════

/**
 * A quote's life: created → sent → viewed → accepted/declined, with the
 * follow-ups interleaved. `chase` overrides `q.chase` for callers that hold
 * the ladder separately; by default the quote's own stamp is read.
 *
 * The drill used to build this list by hand and printed `touch.by` raw — so a
 * follow-up logged by a background write rendered "recurring-series" in the
 * "who" slot, and an unstamped one rendered blank instead of saying it had no
 * author. actorOf and chaseEvents answer both, the same way every other
 * timeline in the app does.
 */
export function auditForQuote(q, { chase } = {}) {
  if (!q) return [];
  const id = q.id ?? q.num;
  const ref = `Quote #${q.num ?? q.id}`;
  const src = { type: 'quote', id };
  const out = [];
  // The drill's own rule: an override wins over the stamped grand.
  const amount = Number(q.totalOverride ?? q.grand);
  const value = Number.isFinite(amount) && amount !== 0 ? amount : null;

  const madeAt = q._createdAt || q.createdAt || q.date;
  out.push(ev({
    kind: 'created',
    at: madeAt,
    label: 'Quote created',
    detail: ORIGIN[String(q._createdBy || '')] || null,
    ...actorOf(q.createdBy),
    amount: value,
    tone: 'violet', ref, source: src,
    gap: madeAt ? null : 'No creation stamp — this quote predates audit stamping.'
  }));

  if (q.sentAt) out.push(ev({
    kind: 'sent', at: q.sentAt, label: 'Sent to the client',
    detail: q.sentVia || null,
    ...actorForStamp(q, q.sentAt), tone: 'cobalt', ref, source: src
  }));

  if (q.viewedAt) out.push(ev({
    kind: 'viewed', at: q.viewedAt, label: 'Client opened it',
    detail: 'from the share link', tone: 'amber', ref, source: src
  }));

  if (q.acceptedAt) out.push(ev({
    kind: 'accepted', at: q.acceptedAt, label: 'Accepted',
    ...actorForStamp(q, q.acceptedAt),
    amount: value,
    tone: 'green', ref, source: src
  }));

  if (q.declinedAt) out.push(ev({
    kind: 'declined', at: q.declinedAt, label: 'Declined',
    detail: q.declinedReason || q.declineReason || q.lostReason || null,
    ...actorForStamp(q, q.declinedAt),
    tone: 'red', ref, source: src
  }));

  const chaseRec = chase && typeof chase === 'object' ? { ...q, chase } : q;
  out.push(...chaseEvents(chaseRec, { type: 'quote', id, ref, noun: 'Followed up' }));

  out.push(...editEvent(q, { ref, src, suppressIfSameWriteAs: [q.acceptedAt, q.declinedAt, q.sentAt, q._createdAt, q.createdAt] }));
  return keep(out);
}

// ═══ LEAD ════════════════════════════════════════════════════════════════

/**
 * A lead's life: captured → assigned → touched → quoted → won/lost →
 * converted. The conversion stamp lives on the CLIENT the lead became
 * (`_convertedAt`), never on the lead, so the caller passes it in as
 * `{ client }`; without it the most important event in the record's life
 * cannot appear in its own timeline.
 */
export function auditForLead(lead, { client } = {}) {
  if (!lead) return [];
  const id = lead.id;
  const ref = `Lead · ${lead.name || 'unnamed'}`;
  const src = { type: 'lead', id };
  const out = [];

  const capturedAt = lead.createdAt || lead._importedAt || lead._createdAt;
  out.push(ev({
    kind: 'created',
    at: capturedAt,
    label: 'Lead captured',
    detail: lead.webLead ? 'via the website form' : (ORIGIN[String(lead._createdBy || '')] || null),
    ...actorOf(lead.createdBy),
    tone: 'violet', ref, source: src,
    gap: capturedAt ? null : 'No capture date on this lead — legacy row.'
  }));

  if (lead.assignedAt && lead.assignedTo) out.push(ev({
    kind: 'assigned',
    at: lead.assignedAt,
    label: `Assigned to ${displayCleaner(lead.assignedTo) || lead.assignedTo}`,
    ...actorForStamp(lead, lead.assignedAt),
    tone: 'cobalt', ref, source: src
  }));

  if (lead.lastContacted) out.push(ev({
    kind: 'touched', at: lead.lastContacted, label: 'Touched',
    detail: 'call / text / email logged',
    ...actorForStamp(lead, lead.lastContacted),
    tone: 'amber', ref, source: src
  }));

  if (lead.quotedAt) out.push(ev({
    kind: 'quoted', at: lead.quotedAt, label: 'Quoted',
    amount: Number(lead.total) || null,
    ...actorForStamp(lead, lead.quotedAt),
    tone: 'amber', ref, source: src
  }));

  if (lead.wonAt) out.push(ev({
    kind: 'won', at: lead.wonAt, label: 'Won',
    ...actorForStamp(lead, lead.wonAt),
    tone: 'green', ref, source: src
  }));

  if (lead.lostAt) out.push(ev({
    kind: 'lost', at: lead.lostAt, label: 'Lost',
    detail: lead.lostReason || null,
    ...actorForStamp(lead, lead.lostAt),
    tone: 'red', ref, source: src
  }));

  if (client) {
    const convAt = client._convertedAt || client.createdAt || client._createdAt
                || lead.wonAt || lead.lastEditedAt;
    if (convAt) out.push(ev({
      kind: 'converted',
      at: convAt,
      label: 'Converted to client',
      detail: client.name || null,
      ...actorOf(client._convertedBy),
      tone: 'green', ref, source: { type: 'client', id: client.id },
      gap: client._convertedAt ? null : 'Converted, but with no conversion date recorded.'
    }));
  }

  out.push(...editEvent(lead, { ref, src, suppressIfSameWriteAs: [lead.wonAt, lead.lostAt, lead.quotedAt, lead.lastContacted, lead.createdAt] }));
  return keep(out);
}

// ═══ CLIENT ══════════════════════════════════════════════════════════════

/**
 * A client's history is the RELATIONSHIP, not just the record: its own
 * created/converted stamps, plus a rolled-up window of every job, invoice and
 * quote that hangs off it. `limits` caps each stream so a ten-year customer
 * doesn't render two thousand rows.
 */
export function auditForClient(client, ctx = {}) {
  if (!client) return [];
  const id = client.id;
  const ref = `Client · ${client.name || 'unnamed'}`;
  const src = { type: 'client', id };
  const limits = { jobs: 8, invoices: 6, quotes: 5, ...(ctx.limits || {}) };
  const out = [];

  const addedAt = client.createdAt || client._createdAt || client._importedAt;
  out.push(ev({
    kind: 'created',
    at: addedAt,
    label: 'Client added',
    detail: ORIGIN[String(client._createdBy || '')] || null,
    ...actorOf(client.createdBy),
    tone: 'violet', ref, source: src,
    gap: addedAt ? null : 'No date on when this client was added — legacy row.'
  }));

  if (client._convertedAt || client._convertedFromLead != null) out.push(ev({
    kind: 'converted',
    at: client._convertedAt || client.createdAt,
    label: 'Converted from a lead',
    ...actorOf(client._convertedBy),
    tone: 'green', ref, source: src,
    gap: client._convertedAt ? null : 'Converted, but with no conversion date recorded.'
  }));

  const jobs = arrayOf(ctx, 'jobs').filter(j => j && j.clientId === id);
  const invoices = arrayOf(ctx, 'invoices').filter(i => i && i.clientId === id);
  const quotes = arrayOf(ctx, 'quotes').filter(q => q && (q.clientId === id));

  // One payment, one row: a job billed on an invoice is paid when the
  // invoice is, and both rows (job $630, invoice $711.90) summed the day to
  // money that never came in. The invoice — what the customer paid — speaks.
  const paidByInvoice = new Set(invoices.filter(i => isInvoicePaid(i) && i.jobId != null).map(i => String(i.jobId)));
  for (const j of newestFirst(jobs, j => j.completedAt || j.date).slice(0, limits.jobs)) {
    const done = isJobDone(j);
    const paid = isJobPaid(j);
    const jref = `Job #${j.id}`;
    if (paid && j.paidAt && !paidByInvoice.has(String(j.id))) {
      const m = moneyDetail(j);
      const a = actorForStamp(j, j.paidAt);
      out.push(ev({
        kind: 'paid', at: j.paidAt, label: 'Job paid',
        detail: [j.service || null, m.detail].filter(Boolean).join(' · '),
        ...a, amount: Number(j.total) || null, money: true,
        tone: m.tone, ref: jref, source: { type: 'job', id: j.id },
        gap: m.gap || (a.actorKnown ? null : 'Edited since — who marked this paid can no longer be proven.')
      }));
    }
    // Booked is filed under when it was booked, not the day it's for — a
    // job booked today for Tuesday sat at the top under "Tuesday".
    const who = done ? actorOf(j.completedBy) : actorOf(j.createdBy);
    const crewName = j.cleaner ? displayCleaner(j.cleaner) : null;
    out.push(ev({
      kind: done ? 'done' : 'scheduled',
      at: done ? (j.completedAt || j.date) : (j.createdAt || j._createdAt || j.date),
      label: done ? 'Job done' : 'Job booked',
      // The crew name only when it isn't the person already named on the row.
      detail: [j.service || 'Job', crewName && crewName !== who.actor ? crewName : null].filter(Boolean).join(' · '),
      ...who,
      amount: Number(j.total) || null,
      tone: done ? 'green' : 'amber',
      ref: jref, source: { type: 'job', id: j.id }
    }));
  }

  for (const i of newestFirst(invoices, i => i.paidAt || i.date).slice(0, limits.invoices)) {
    const iref = `Invoice #${i.num ?? i.id}`;
    if (isInvoicePaid(i) && i.paidAt) {
      const m = moneyDetail(i);
      const a = actorForStamp(i, i.paidAt);
      out.push(ev({
        kind: 'paid', at: i.paidAt, label: 'Invoice paid', detail: m.detail,
        ...a, amount: invoiceDue(i), money: true,
        tone: m.tone, ref: iref, source: { type: 'invoice', id: i.id },
        gap: m.gap || (a.actorKnown ? null : 'Edited since — who marked this paid can no longer be proven.')
      }));
    } else {
      out.push(ev({
        kind: 'invoiced', at: i.date, label: 'Invoice raised',
        amount: invoiceDue(i), tone: 'amber',
        ...actorOf(i.createdBy),
        ref: iref, source: { type: 'invoice', id: i.id }
      }));
    }
  }

  for (const q of newestFirst(quotes, q => q.acceptedAt || q.declinedAt || q.sentAt || q.date).slice(0, limits.quotes)) {
    const status = String(q.status || 'draft').toLowerCase();
    const won = status === 'accepted' || status === 'won';
    const lost = status === 'declined' || status === 'lost';
    // Decided on their own page: the customer is the actor, not "unknown".
    const byCustomer = (won && q.acceptedVia === 'share-link') || (lost && q.declinedVia === 'share-link');
    const who = byCustomer
      ? { actor: (won ? q.acceptedBy : q.declinedBy) || q.clientName || 'The customer', actorKnown: true, detail: won ? 'on their quote page' : 'on their quote page' }
      : actorOf(won ? (q.acceptedBy || q.lastEditedBy) : lost ? (q.declinedBy || q.lastEditedBy) : (q.sentBy || q.lastEditedBy));
    out.push(ev({
      kind: won ? 'accepted' : lost ? 'declined' : 'sent',
      at: q.acceptedAt || q.declinedAt || q.sentAt || q.date,
      label: won ? 'Quote accepted' : lost ? 'Quote declined' : status === 'sent' ? 'Quote sent' : `Quote ${status}`,
      ...who,
      amount: Number(q.totalOverride ?? q.grand) || null,
      tone: won ? 'green' : lost ? 'red' : 'amber',
      ref: `Quote #${q.id ?? q.num}`, source: { type: 'quote', id: q.id ?? q.num }
    }));
  }

  out.push(...chaseEvents(client, { type: 'client', id, ref, noun: 'Re-touched' }));
  out.push(...editEvent(client, { ref, src, suppressIfSameWriteAs: [client.createdAt, client._convertedAt] }));
  return keep(out);
}

// ═══ THE EDIT ROW ════════════════════════════════════════════════════════

/**
 * "Edited" is the least interesting row in any timeline and it fires on every
 * single write, so it is suppressed whenever it sits on the same write as an
 * event that already explains itself. Otherwise every job would end with
 * "Marked paid" and, one millisecond later, "Edited" — the same click, twice.
 */
function editEvent(rec, { ref, src, suppressIfSameWriteAs = [] }) {
  if (!rec?.lastEditedAt) return [];
  if (suppressIfSameWriteAs.some(t => t && sameWrite(t, rec.lastEditedAt))) return [];
  const a = actorOf(rec.lastEditedBy);
  return [ev({
    kind: 'edited',
    at: rec.lastEditedAt,
    label: 'Edited',
    ...a,
    tone: 'dim', ref, source: src,
    gap: a.actorKnown ? null : 'No editor stamped on the last change.'
  })];
}

// ═══ COMBINATORS ═════════════════════════════════════════════════════════

/**
 * Newest first. Undated events SINK to the bottom rather than scrambling the
 * order around them — a NaN comparison returns false in both directions, so
 * an unsorted undated row used to drag its neighbours out of order with it.
 */
export function sortEvents(events) {
  return (events || []).slice().sort((a, b) => {
    const va = Number.isFinite(a?.atMs), vb = Number.isFinite(b?.atMs);
    if (!va && !vb) return 0;
    if (!va) return 1;
    if (!vb) return -1;
    return b.atMs - a.atMs;
  });
}

/** Merge several audit lists into one sorted timeline. */
export function mergeEvents(...lists) {
  const out = [];
  for (const l of lists) if (Array.isArray(l)) out.push(...l);
  return sortEvents(out);
}

/**
 * Day buckets, newest day first, for a grouped feed.
 * Returns [{ key: 'YYYY-MM-DD', label, sub, events, money, gaps }].
 * Undated events land in one final bucket labelled "Date unknown" — visible,
 * not swept away.
 */
export function groupByDay(events, { now = Date.now() } = {}) {
  const sorted = sortEvents(events);
  const buckets = new Map();
  const undated = [];
  for (const e of sorted) {
    if (!Number.isFinite(e.atMs)) { undated.push(e); continue; }
    const d = new Date(e.atMs);
    const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(e);
  }
  const today = new Date(now);
  const todayKey = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const y = new Date(now - 86_400_000);
  const yKey = `${y.getFullYear()}-${pad(y.getMonth() + 1)}-${pad(y.getDate())}`;

  const groups = [...buckets.entries()].map(([key, rows]) => {
    const d = new Date(key + 'T12:00:00');
    const sameYear = d.getFullYear() === today.getFullYear();
    return {
      key,
      label: key === todayKey ? 'Today' : key === yKey ? 'Yesterday'
        : d.toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric' }),
      sub: sameYear ? null : String(d.getFullYear()),
      events: rows,
      money: rows.reduce((s, e) => s + (e.money && Number.isFinite(e.amount) ? e.amount : 0), 0),
      gaps: rows.filter(e => e.gap).length
    };
  });
  if (undated.length) {
    groups.push({
      key: '__undated',
      label: 'Date unknown',
      sub: 'legacy rows with no timestamp',
      events: undated,
      money: undated.reduce((s, e) => s + (e.money && Number.isFinite(e.amount) ? e.amount : 0), 0),
      gaps: undated.length
    });
  }
  return groups;
}

/** Headline counts for a feed — used by callers that show "N events · M gaps". */
export function summarize(events) {
  const list = events || [];
  let money = 0, moneyRows = 0, gaps = 0, unattributed = 0;
  for (const e of list) {
    if (e.money) { moneyRows++; if (Number.isFinite(e.amount)) money += e.amount; }
    if (e.gap) gaps++;
    if (!e.actorKnown) unattributed++;
  }
  return { total: list.length, money, moneyRows, gaps, unattributed };
}

// ═══ INTERNALS ═══════════════════════════════════════════════════════════

function pad(n) { return String(n).padStart(2, '0'); }

function arrayOf(ctx, key) {
  const v = ctx?.[key];
  return Array.isArray(v) ? v : [];
}

function newestFirst(arr, pick) {
  return arr.slice().sort((a, b) => {
    const ma = toMs(pick(a)), mb = toMs(pick(b));
    if (!Number.isFinite(ma) && !Number.isFinite(mb)) return 0;
    if (!Number.isFinite(ma)) return 1;
    if (!Number.isFinite(mb)) return -1;
    return mb - ma;
  });
}
