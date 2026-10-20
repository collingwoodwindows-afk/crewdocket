// A customer asked, from their page, for their visit on another day
// (functions/hub-ask-fns.js stamps `changeAsk` on the job). The office says
// yes (the job moves, and it's confirmed — they picked the day) or keeps the
// day; either way the reply text is already written.

import { spokenDay } from './moveDay.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const done = (j) => !!j && (j.status === 'done' || j.status === 'completed' || !!j.completedAt);

/** Is there an unanswered ask on this job? (A job moved since makes it stale.) */
export function askPending(job) {
  const a = job && job.changeAsk;
  return !!(a && DAY_RE.test(String(a.date || '')) && String(a.from || '') === String(job.date || '').slice(0, 10) && !done(job));
}

/** The jobs with an unanswered ask, oldest ask first. */
export function pendingAsks(jobs) {
  return (Array.isArray(jobs) ? jobs : [])
    .filter((j) => askPending(j) && !j.deletedAt)
    .sort((a, b) => String(a.changeAsk.at || '').localeCompare(String(b.changeAsk.at || '')));
}

/** The job after a yes: on the day they picked, confirmed, the ask answered. */
export function acceptPatch(job, nowIso) {
  return {
    date: job.changeAsk.date,
    status: 'confirmed',
    movedFrom: String(job.date || '').slice(0, 10),
    movedAt: nowIso,
    movedReason: 'customer',
    changeAsk: null
  };
}

function clock(t) {
  if (!t || !/^\d{1,2}:\d{2}/.test(String(t))) return '';
  const [hh, mm] = String(t).split(':');
  const h = parseInt(hh, 10);
  return (h % 12 || 12) + (mm === '00' ? '' : ':' + mm) + (h >= 12 ? 'pm' : 'am');
}

/** The reply to the customer, yes or no. */
export function askReply({ yes, name, from, to, time, business, today }) {
  const at = clock(time);
  const when = (iso) => `${spokenDay(iso, today)}${at ? ' at ' + at : ''}`;
  const sign = String(business || '').trim();
  const body = yes
    ? `done - we've moved your visit to ${when(to)}. See you then!`
    : `sorry, we can't make ${spokenDay(to, today)} work. We'll keep you on ${when(from)} - reply if that's a problem and we'll sort something out.`;
  return `Hi ${name || 'there'}, ${body}${sign ? ' - ' + sign : ''}`;
}
