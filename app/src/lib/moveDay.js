// Move the day — the rain day, the pure half (tested in node).
//
// Outdoor work loses whole days to weather. The office picks the day, picks
// where it goes (the forecast and each day's load are right there), moves
// every job on it in one write, then works down a list of texts that are
// already written — one tap each. Nothing is sent by itself.
//
// The writer is moveDayWrites.js; the sheet is MoveDaySheet.svelte, opened
// from anywhere with:
//   window.dispatchEvent(new CustomEvent('moveday:open', { detail: { date } }))

const WORKDAYS_DEFAULT = [1, 2, 3, 4, 5, 6];

/** 'YYYY-MM-DD' plus n days. */
export function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekdayOf = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay();
const isCancelled = (j) => /^(cancell?ed|skipped)$/i.test(String(j?.status || ''));
const isDone = (j) => !!j && (j.status === 'done' || j.status === 'completed' || !!j.completedAt);

/** The jobs on a day that can still move: not done, not cancelled, earliest first. */
export function movableJobs(jobs, date) {
  return (Array.isArray(jobs) ? jobs : [])
    .filter((j) => j && j.date === date && !isDone(j) && !isCancelled(j) && !j.contractorId)
    .sort((a, b) => String(a.time || '99').localeCompare(String(b.time || '99')));
}

/** The business's working weekdays (Settings → Booking), Mon–Sat by default. */
export function workdaysOf(settings) {
  const d = settings?.booking?.days;
  const days = Array.isArray(d) ? d.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6) : [];
  return days.length ? days : WORKDAYS_DEFAULT.slice();
}

/**
 * Where the day could go: today (unless it IS the day) through two weeks past
 * it, each with its load and forecast.
 * @param {{ jobs: any[], from: string, today: string, wxFor?: (iso: string) => any, workdays?: number[], span?: number }} o
 * @returns {Array<{ date: string, count: number, wx: any, rating: string|null, workday: boolean }>}
 */
export function dayChoices({ jobs, from, today, wxFor = () => null, workdays = WORKDAYS_DEFAULT, span = 14 }) {
  const counts = {};
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (!j || typeof j.date !== 'string' || isCancelled(j)) continue;
    counts[j.date] = (counts[j.date] || 0) + 1;
  }
  const out = [];
  const end = addDays(from > today ? from : today, span);
  for (let d = today; d <= end; d = addDays(d, 1)) {
    if (d === from) continue;
    const wx = wxFor(d) || null;
    out.push({ date: d, count: counts[d] || 0, wx, rating: wx ? wx.rating : null, workday: workdays.includes(weekdayOf(d)) });
  }
  return out;
}

/**
 * The day to suggest: the first working day after the moved one with a good
 * forecast; else a fair one; else the first working day after it (no
 * forecast that far out). Never a day the forecast rates poor.
 */
export function bestDay(choices, from) {
  const after = choices.filter((c) => c.date > from && c.workday);
  return (after.find((c) => c.rating === 'good')
    || after.find((c) => c.rating === 'fair')
    || after.find((c) => c.rating == null)
    || choices.find((c) => c.rating !== 'poor')
    || choices[0] || null)?.date || null;
}

/** Why the day is moving, from its forecast. */
export function reasonFor(wx) {
  const why = String(wx?.why || '').toLowerCase();
  if (/rain|shower|storm|drizzle/.test(why) || /rain|shower|storm|drizzle/i.test(String(wx?.label || ''))) return 'rain';
  if (/\bwind\b|breez/.test(why)) return 'wind';   // not "clear window"
  if (/freez|cold/.test(why)) return 'cold';
  if (/snow/i.test(String(wx?.label || ''))) return 'snow';
  return 'other';
}
export const REASONS = Object.freeze([
  { key: 'rain', label: 'Rain' },
  { key: 'wind', label: 'Wind' },
  { key: 'cold', label: 'Cold' },
  { key: 'snow', label: 'Snow' },
  { key: 'other', label: 'Other' }
]);

/** A day as a customer reads it in a text: "today", "tomorrow", "Thursday", "Thu, Oct 23". */
export function spokenDay(iso, today) {
  if (iso === today) return 'today';
  if (iso === addDays(today, 1)) return 'tomorrow';
  const d = new Date(iso + 'T12:00:00');
  const diff = Math.round((Date.parse(iso + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 86400000);
  if (diff > 1 && diff < 7) return d.toLocaleDateString('en-CA', { weekday: 'long' });
  return d.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
}

function clock(t) {
  if (!t || !/^\d{1,2}:\d{2}/.test(String(t))) return '';
  const [hh, mm] = String(t).split(':');
  const h = parseInt(hh, 10);
  return (h % 12 || 12) + (mm === '00' ? '' : ':' + mm) + (h >= 12 ? 'pm' : 'am');
}

const LEADS = {
  rain: (from) => `rain's in the forecast for ${from}, so`,
  wind: (from) => `high winds are forecast for ${from}, so`,
  cold: (from) => `it's going to be too cold to work ${from === 'today' || from === 'tomorrow' ? from : 'on ' + from}, so`,
  snow: (from) => `snow's in the forecast for ${from}, so`
};

/**
 * The text to the customer. `times` are the visits' HH:MM (two jobs for one
 * customer that day make one text: "your visits … at 8:30am and 3:30pm").
 * @param {{ name: string, from: string, to: string, times?: string[], time?: string, reason: string, business?: string, today: string }} o
 */
export function moveMessage({ name, from, to, times, time, reason, business, today }) {
  const f = spokenDay(from, today);
  const t = spokenDay(to, today);
  const list = (times || [time]).map(clock);
  const many = list.length > 1;
  const at = list.every(Boolean) ? list.join(' and ') : '';
  const when = `${t}${at ? ' at ' + at : ''}`;
  const what = many ? 'your visits' : 'your visit';
  const lead = LEADS[reason];
  const body = lead
    ? `${lead(f)} we've moved ${what} to ${when}.`
    : `we need to move ${what} ${f === 'today' || f === 'tomorrow' ? f : 'on ' + f} - we've put you down for ${when} instead.`;
  const sign = String(business || '').trim();
  return `Hi ${name || 'there'}, ${body} If that doesn't suit, just reply and we'll find another day.${sign ? ' - ' + sign : ''}`;
}

/**
 * One text per customer: moved jobs grouped by client (or, with no client
 * record, by phone), times in order.
 * @returns {Array<{ key: string, client: any, jobs: any[], times: string[] }>}
 */
export function textGroups(moved, clients) {
  const byId = new Map((Array.isArray(clients) ? clients : []).map((c) => [String(c.id), c]));
  const groups = new Map();
  for (const j of Array.isArray(moved) ? moved : []) {
    const client = j.clientId != null ? byId.get(String(j.clientId)) || null : null;
    const key = client ? 'c' + client.id : 'p' + String(j.phone || j.clientName || j.id).replace(/[^\da-z]/gi, '');
    if (!groups.has(key)) groups.set(key, { key, client, jobs: [] });
    groups.get(key).jobs.push(j);
  }
  return [...groups.values()].map((g) => {
    g.jobs.sort((a, b) => String(a.time || '99').localeCompare(String(b.time || '99')));
    return { ...g, times: g.jobs.map((j) => j.time || '') };
  });
}

/** The moves, for the writer and its undo. */
export function planMoves(jobs, ids, to) {
  const want = new Set((ids || []).map(String));
  return (Array.isArray(jobs) ? jobs : [])
    .filter((j) => j && want.has(String(j.id)) && j.date !== to)
    .map((j) => ({ id: j.id, from: j.date, to }));
}

/**
 * The jobs array with the moves applied. A job keeps its time and crew; the
 * customer's yes was for the old day, so a confirmed job goes back to
 * scheduled. `movedFrom` and the reason stay on the job for the record.
 * Undo (back: true) only puts back a job still sitting where it was moved to.
 */
export function applyMoves(jobs, moves, { reason = 'other', who = '', at = '', back = false } = {}) {
  const byId = new Map((moves || []).map((m) => [String(m.id), m]));
  return (Array.isArray(jobs) ? jobs : []).map((j) => {
    const m = j && byId.get(String(j.id));
    if (!m) return j;
    if (back) {
      if (j.date !== m.to) return j;
      const { movedFrom: _f, movedAt: _a, movedReason: _r, ...rest } = j;
      return { ...rest, date: m.from, ...(m.wasConfirmed ? { status: 'confirmed' } : {}), lastEditedBy: who, lastEditedAt: at };
    }
    if (j.date !== m.from || isDone(j)) return j;
    return {
      ...j,
      date: m.to,
      ...(j.status === 'confirmed' ? { status: 'scheduled' } : {}),
      movedFrom: m.from,
      movedAt: at,
      movedReason: reason,
      lastEditedBy: who,
      lastEditedAt: at
    };
  });
}
