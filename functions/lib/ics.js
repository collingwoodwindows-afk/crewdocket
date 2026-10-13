// Calendar subscription feeds — the pure half (tested in node).
//
// Each person gets a private link their phone's calendar subscribes to
// (Google, Apple, Outlook): the office sees every job, a crew member only
// their own. The feed is rebuilt on every refresh from the schedule as it
// stands — moved jobs move, cancelled ones disappear. RFC 5545.

'use strict';

const TOKEN_RE = /^cal_[a-z0-9]{24}$/;
const PAST_DAYS = 14;
const AHEAD_DAYS = 120;

/** Text as an iCalendar value: backslash, semicolon, comma and newlines escaped. */
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Lines folded at 75 octets (continuations start with a space), CRLF-joined. */
function fold(lines) {
  const out = [];
  for (const line of lines) {
    const bytes = Buffer.from(line, 'utf8');
    if (bytes.length <= 75) { out.push(line); continue; }
    let rest = line;
    let first = true;
    while (rest.length) {
      const limit = first ? 75 : 74;
      let take = '';
      let n = 0;
      for (const ch of rest) {
        const len = Buffer.byteLength(ch, 'utf8');
        if (n + len > limit) break;
        take += ch; n += len;
      }
      out.push((first ? '' : ' ') + take);
      rest = rest.slice(take.length);
      first = false;
    }
  }
  return out.join('\r\n') + '\r\n';
}

/** Minutes the zone is ahead of UTC at a moment. */
function offsetMinutes(ms, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(ms)).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((asUtc - ms) / 60000);
}

/** A wall-clock day and time in a zone → the UTC instant (ms). Handles DST. */
function zonedToUtc(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let ms = guess - offsetMinutes(guess, tz) * 60000;
  const again = guess - offsetMinutes(ms, tz) * 60000;
  if (again !== ms) ms = again;
  return ms;
}

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const dayStamp = (iso) => iso.replace(/-/g, '');
const nextDay = (iso) => { const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
const validZone = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (_) { return false; } };

/** The date window a feed covers: two weeks back, four months ahead. */
function feedWindow(today) {
  const shift = (n) => { const t = new Date(today + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  return { from: shift(-PAST_DAYS), to: shift(AHEAD_DAYS) };
}

const off = (j) => /^(cancell?ed|skipped)$/i.test(String(j && j.status || '')) || !!(j && (j.deletedAt || j.cancelled));
const done = (j) => !!j && (j.status === 'done' || j.status === 'completed' || !!j.completedAt);
const norm = (s) => String(s || '').toLowerCase().trim();

/** The jobs a feed shows: in the window, not cancelled; a crew feed only that person's. */
function feedJobs(jobs, { scope, key, from, to }) {
  return (Array.isArray(jobs) ? jobs : [])
    .filter((j) => j && typeof j.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.date.slice(0, 10)))
    .filter((j) => j.date.slice(0, 10) >= from && j.date.slice(0, 10) <= to && !off(j) && !j.contractorId)
    .filter((j) => scope !== 'crew' || (key && norm(j.cleaner) === norm(key)));
}

/** One job as VEVENT lines. */
function eventLines(job, { org, tz, appOrigin, client, nowMs }) {
  const date = job.date.slice(0, 10);
  const time = /^\d{1,2}:\d{2}$/.test(String(job.time || '')) ? String(job.time) : '';
  const name = (client && client.name) || job.clientName || 'Customer';
  const what = job.service || 'Job';
  const address = (client && client.address) || job.address || '';
  const phone = (client && client.phone) || job.phone || '';
  const lines = ['BEGIN:VEVENT', `UID:job-${String(job.id)}@${org}.crewdocket.com`, `DTSTAMP:${stamp(nowMs)}`];
  if (time) {
    const start = zonedToUtc(date, time.padStart(5, '0'), tz);
    const hours = Number(job.dur) > 0 && Number(job.dur) <= 24 ? Number(job.dur) : 1;
    lines.push(`DTSTART:${stamp(start)}`, `DTEND:${stamp(start + Math.round(hours * 60) * 60000)}`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${dayStamp(date)}`, `DTEND;VALUE=DATE:${dayStamp(nextDay(date))}`);
  }
  lines.push(`SUMMARY:${esc(`${done(job) ? '✓ ' : ''}${what} — ${name}`)}`);
  if (address) lines.push(`LOCATION:${esc(address)}`);
  const desc = [
    job.cleaner ? `Crew: ${job.cleaner}` : 'Crew: not assigned',
    phone ? `Phone: ${phone}` : '',
    job.notes ? `Notes: ${String(job.notes).slice(0, 500)}` : '',
    appOrigin ? `Open in CrewDocket: ${appOrigin}/#/jobs?id=${encodeURIComponent(String(job.id))}` : ''
  ].filter(Boolean).join('\n');
  lines.push(`DESCRIPTION:${esc(desc)}`);
  lines.push(`STATUS:${job.status === 'confirmed' || done(job) ? 'CONFIRMED' : 'TENTATIVE'}`);
  if (appOrigin) lines.push(`URL:${appOrigin}/#/jobs?id=${encodeURIComponent(String(job.id))}`);
  lines.push('END:VEVENT');
  return lines;
}

/** The whole feed, as text/calendar. */
function calendarText({ name, tz, events }) {
  const zone = validZone(tz) ? tz : 'America/Toronto';
  return fold([
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CrewDocket//Schedule//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(name)}`, `X-WR-TIMEZONE:${zone}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
    ...events.flat(),
    'END:VCALENDAR'
  ]);
}

/** A new feed token: cal_ + 24 random base-36 characters. */
function newToken(rand) {
  const bytes = rand(24);
  let s = '';
  for (const b of bytes) s += (b % 36).toString(36);
  return 'cal_' + s;
}

module.exports = { TOKEN_RE, esc, fold, offsetMinutes, zonedToUtc, feedWindow, feedJobs, eventLines, calendarText, newToken, validZone };
