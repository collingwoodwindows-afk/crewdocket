// What a customer can ask for from their own page — the pure half (tested
// in node). Two asks, both requests the office answers in one tap; nothing
// is put on the schedule by the customer:
//
//   move  — "can this visit be on another day?" A day the business has room
//           on (lib/booking.js), stamped on the job as `changeAsk`.
//   again — "same again, please" for something done for them before. A new
//           request in Leads, tied to their client record.

'use strict';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN_RE = /^hub_[0-9]+_[a-z0-9]{12,40}$/;
const clip = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

/** The ask in the request body, checked. */
function readAsk(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const token = String(b.token || '').trim();
  if (!TOKEN_RE.test(token)) return { error: 'bad-link' };
  const kind = String(b.kind || '');
  if (kind === 'days') return { token, kind };
  if (kind === 'move') {
    const jobId = String(b.job == null ? '' : b.job);
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(jobId)) return { error: 'bad-ask' };
    if (!DAY_RE.test(String(b.date || ''))) return { error: 'bad-day' };
    return { token, kind, jobId, date: b.date, note: clip(b.note, 300) };
  }
  if (kind === 'again') {
    const service = clip(b.service, 80);
    if (!service) return { error: 'bad-ask' };
    return { token, kind, service, note: clip(b.note, 300) };
  }
  return { error: 'bad-ask' };
}

/** Can this job be asked about by the customer this page belongs to? */
function movable(job, clientId, today) {
  if (!job || Number(job.clientId) !== Number(clientId)) return false;
  const s = String(job.status || '').toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'cancelled' || s === 'canceled' || s === 'skipped' || job.completedAt) return false;
  return typeof job.date === 'string' && job.date.slice(0, 10) >= today;
}

/** The stamp a move ask leaves on the job (the office's dashboard reads it). */
function changeAskOf(job, date, note, nowIso) {
  return { date, from: String(job.date || '').slice(0, 10), note: note || '', at: nowIso };
}

/** Is `service` something on their page (done lately or coming up)? */
function serviceOnPage(hub, service) {
  const want = clip(service, 80).toLowerCase();
  const seen = [...(Array.isArray(hub && hub.done) ? hub.done : []), ...(Array.isArray(hub && hub.upcoming) ? hub.upcoming : [])]
    .map((x) => clip(x && x.service, 80).toLowerCase());
  return !!want && seen.includes(want);
}

const phoneKey = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };

/** A "same again" request, in the app's lead shape, tied to their client record. */
function againLead(id, client, { service, note, nowIso, token, tz }) {
  const day = require('./leads.js').noteDay(nowIso, tz);
  return {
    id,
    name: clip(client.name, 80),
    phone: clip(client.phone, 30),
    email: clip(client.email, 120),
    address: clip(client.address, 200),
    service,
    notes: `${day} — Asked from their page: ${service} again.${note ? ' ' + note : ''}`,
    status: 'new',
    source: 'customer page',
    clientId: Number(client.id),
    _convertedTo: Number(client.id),
    createdAt: nowIso,
    dateReceived: nowIso,
    lastInboundAt: nowIso,
    _createdAt: nowIso,
    _createdBy: 'hubAsk',
    _hub: token,
    _phone: phoneKey(client.phone),
    updatedAt: Date.parse(nowIso) || Date.now()
  };
}

/** What the office's phone says. */
function pushFor(kind, who, { service, date, from } = {}) {
  const name = clip(who, 40) || 'A customer';
  const day = (iso) => {
    const d = new Date(String(iso) + 'T12:00:00Z');
    return isNaN(d) ? String(iso) : d.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  };
  if (kind === 'move') return { title: `${name} asks for another day`, body: `${service || 'Their visit'}: ${day(from)} → ${day(date)}. Tap to move it or keep it.` };
  return { title: `${name} wants it done again`, body: `${service} — asked from their page.` };
}

module.exports = { TOKEN_RE, readAsk, movable, changeAskOf, serviceOnPage, againLead, pushFor, phoneKey };
