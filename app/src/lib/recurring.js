// Recurring series — the regular-cleaning / subscription engine.
//
// A series is a STANDING plan for a client: "every 2 weeks, exterior
// windows, $120, Thursdays 9am, Duk." It is NOT a job — jobs are created
// one occurrence at a time when Sam books them (one tap). This keeps the
// hard invariant the whole app respects: nothing hits the calendar (or a
// customer) without a human pressing the button. The series just makes the
// next date, price, crew and service one tap away, forever.
//
// Pure module: date math + frequency resolution + reconciliation. No store,
// no writes. Storage + mutations live in store.svelte.js (recurringSeries).
//
// ─── Date-math contract (read before touching anything below) ───────────
//  · Every date in a series is a LOCAL calendar day, 'YYYY-MM-DD'. Never a
//    timestamp. `new Date(iso)` alone parses as UTC midnight and lands on
//    the previous day west of Greenwich, so every parse goes through
//    parseISO() → local NOON. Noon ± 1h absorbs both DST transitions, so
//    "add 14 days" across the March/November switch stays 14 calendar days.
//  · Month-length is a calendar fact, not 30 days. Monthly/bimonthly/
//    quarterly/seasonal/yearly advance by CALENDAR MONTHS (clamped into
//    short months), so a monthly plan anchored on the 31st goes
//    Jan 31 → Feb 28 → Mar 31 → Apr 30 instead of sliding backwards ~5
//    days a year the way fixed 30-day arithmetic did. `days` on each
//    frequency is now only a nominal length (horizons, cadence ratios,
//    catch-up estimates), never the step itself.
//  · A cycle ALWAYS moves forward. computeNextDate() enforces it, which is
//    what stops a series from stalling on a date it can never leave.

import { avgGapDays } from './pay.js';   // one-way: pay.js → format.js only
import { shortDate } from './format.js';
// Also one-way: trades.js → format.js + catalog.js, business.js → format.js.
// Neither reaches back into store.svelte.js, so this file stays a leaf.
import { serviceTitleLabel, defaultService, repeatDefaults } from './trades.js';
import * as identity from './business.js';

// The service label suggestSeries() falls back to when neither the client's
// last job nor the client record names one. This value is PERSISTED — the
// suggestion goes straight into createSeries(), and from there onto every job
// the plan books and every invoice line those jobs bill. Resolves to exactly
// 'Window Cleaning' for CWC, so no existing or future row changes. See the
// long note in store.svelte.js for why trades.js answers and what a future
// business.js defaultService() must guarantee before it takes over.
// defaultService() comes from trades.js, which is where the canonical
// definition already lives (trades.js:1346). This line used to reach for
// `business.js`'s `defaultService`, which HAS NEVER EXISTED -- the optional
// chain hid it and the fallback happened to be exactly right, so nothing
// broke, but Rollup warned on every build and business.js's own header
// says trade vocabulary belongs in the trade seam, not the identity seam.

export const FREQUENCIES = [
  { key: 'weekly',    label: 'Weekly',         days: 7,   unit: 'day',   step: 7,  perYear: 52 },
  { key: 'biweekly',  label: 'Every 2 weeks',  days: 14,  unit: 'day',   step: 14, perYear: 26 },
  { key: 'monthly',   label: 'Monthly',        days: 30,  unit: 'month', step: 1,  perYear: 12 },
  { key: 'bimonthly', label: 'Every 2 months', days: 61,  unit: 'month', step: 2,  perYear: 6  },
  { key: 'quarterly', label: 'Quarterly',      days: 91,  unit: 'month', step: 3,  perYear: 4  },
  { key: 'seasonal',  label: 'Twice a year',   days: 182, unit: 'month', step: 6,  perYear: 2  },
  { key: 'yearly',    label: 'Yearly',         days: 365, unit: 'month', step: 12, perYear: 1  }
];

// Key → record index, built once. freqDays runs inside computeNextDate, which
// firstOccurrence calls in a loop and nextNOccurrences calls per projected
// date per rendered series — every one of those was a linear scan.
const FREQ_BY_KEY = new Map(FREQUENCIES.map(f => [f.key, f]));

export function freqDays(key) {
  return FREQ_BY_KEY.get(key)?.days || 30;
}
export function freqLabel(key) {
  return FREQ_BY_KEY.get(key)?.label || key;
}
// Visits per year for a frequency — the multiplier behind "what is this
// plan worth". Whole numbers on purpose: a monthly plan is 12 visits, not
// 365/30 = 12.17. Unknown keys fall back to the nominal length.
export function freqPerYear(key) {
  const f = FREQ_BY_KEY.get(key);
  if (f) return f.perYear;
  const d = freqDays(key);
  return d > 0 ? 365 / d : 0;
}

// ─── ISO day helpers ─────────────────────────────────────────────
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

function pad(n) { return String(n).padStart(2, '0'); }
export function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
export function todayISO() { return iso(new Date()); }

// Coerce anything date-ish into 'YYYY-MM-DD', or '' when it isn't a date.
// Legacy rows carry Firestore Timestamps and full ISO strings in fields the
// engine expects to be plain days; the old code did String(v) + 'T12:00:00'
// and produced an Invalid Date that formatted as 'NaN-NaN-NaN' and rode all
// the way into a booked job's `date`. Nothing invalid gets past here now.
export function normISO(v) {
  if (!v) return '';
  if (typeof v === 'string') {
    const s = v.slice(0, 10);
    return ISO_RE.test(s) ? s : '';
  }
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : iso(v);
  if (typeof v.toDate === 'function') {
    const d = v.toDate();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? iso(d) : '';
  }
  if (typeof v.toMillis === 'function') return iso(new Date(v.toMillis()));
  if (typeof v.seconds === 'number') return iso(new Date(v.seconds * 1000));
  return '';
}

// Local noon — see the date-math contract at the top.
function parseISO(s) { return new Date((normISO(s) || todayISO()) + 'T12:00:00'); }

export function addDays(isoStr, n) {
  const d = parseISO(isoStr);
  d.setDate(d.getDate() + Number(n));
  return iso(d);
}

// Add whole CALENDAR months, clamping into short months. `anchorDay` keeps a
// plan pinned to its day-of-month across a clamp: from Jan 31 with anchor 31
// you get Feb 28, and the NEXT step (base Feb 28, anchor still 31) returns to
// Mar 31 instead of being stuck on the 28th forever.
export function addMonths(isoStr, n, anchorDay = null) {
  const d = parseISO(isoStr);
  const day = Number(anchorDay) > 0 ? Number(anchorDay) : d.getDate();
  // Day 1 of the target month first — setMonth() on the 31st overflows.
  const target = new Date(d.getFullYear(), d.getMonth() + Number(n), 1, 12, 0, 0, 0);
  const daysInMonth = new Date(target.getFullYear(), target.getMonth() + 1, 0, 12, 0, 0, 0).getDate();
  target.setDate(Math.min(day, daysInMonth));
  return iso(target);
}

// Whole calendar days from `aISO` to `bISO` (positive when b is later).
export function daysBetween(aISO, bISO) {
  const a = normISO(aISO), b = normISO(bISO);
  if (!a || !b) return 0;
  return Math.round((parseISO(b) - parseISO(a)) / 86400000);
}

// Snap a date to the series' preferred weekday (0=Sun..6=Sat), moving
// FORWARD to the nearest matching day. Used where forward is the only legal
// direction: catching a stalled plan up to today, and the store's fallback
// book date. An unparseable input resolves to today rather than riding an
// Invalid Date into a written job.
export function snapToDow(isoStr, dow) {
  const base = normISO(isoStr) || todayISO();
  if (dow == null || dow === '') return base;
  const d = parseISO(base);
  const delta = ((Number(dow) - d.getDay()) + 7) % 7;
  d.setDate(d.getDate() + delta);
  return iso(d);
}

// Snap to the NEAREST matching weekday (−3…+3). Used for the week-stepped
// frequencies, whose intervals are exact multiples of 7: an already-aligned
// plan is untouched, and a misaligned one converges in a single cycle
// instead of being shoved a whole extra week out. It can never land on or
// before the base — the smallest interval (weekly, 7d) minus the largest
// backward snap (3d) still leaves +4.
export function snapToDowNearest(isoStr, dow) {
  const base = normISO(isoStr) || todayISO();
  if (dow == null || dow === '') return base;
  const d = parseISO(base);
  const fwd = ((Number(dow) - d.getDay()) + 7) % 7;
  d.setDate(d.getDate() + (fwd <= 3 ? fwd : fwd - 7));
  return iso(d);
}

// The Nth <weekday> of a month, clamped to the last one when the month is
// short (a 5th Thursday doesn't exist every month).
function nthDowOfMonth(year, month, dow, nth) {
  const first = new Date(year, month, 1, 12, 0, 0, 0);
  const offset = ((dow - first.getDay()) + 7) % 7;
  const daysInMonth = new Date(year, month + 1, 0, 12, 0, 0, 0).getDate();
  let day = 1 + offset + (Math.max(1, nth) - 1) * 7;
  while (day > daysInMonth) day -= 7;
  return iso(new Date(year, month, day, 12, 0, 0, 0));
}

// The day-of-month a month-stepped plan without a route day is pinned to.
function anchorDayOf(series) {
  const s = normISO(series?.startDate);
  return s ? Number(s.slice(8, 10)) : null;
}

// Which <weekday> of the month a route-day plan sits on (1st Thursday, 2nd
// Thursday…). Taken from startDate when that date is itself on the route
// day, so the position is stable for the life of the plan; otherwise from
// wherever the plan currently sits.
function ordinalDowOf(series, baseDate) {
  const s = normISO(series?.startDate);
  if (s) {
    const d = parseISO(s);
    if (d.getDay() === Number(series.dayOfWeek)) return Math.ceil(d.getDate() / 7);
  }
  return Math.ceil(baseDate.getDate() / 7);
}

// `k` intervals forward from a base date, weekday rule applied.
//
// Month-stepped plans WITH a route day resolve to the Nth weekday of the
// target month (RFC5545 BYDAY=nTH — "the 2nd Thursday"), which is what
// "monthly, Thursdays" means to a route. Snapping a fixed day-of-month to a
// weekday instead is what made these plans drift: forward-only snapping
// pushed each cycle ~3 days later, nearest snapping pulled it ~2 days
// earlier, and either way the plan slid a full month out of position inside
// a year. The Nth-weekday rule has zero drift by construction, and it is
// always strictly later than the base because the target month is.
function advance(series, baseISO, k = 1) {
  const f = FREQ_BY_KEY.get(series?.frequency);
  const dow = (series?.dayOfWeek != null && series.dayOfWeek !== '') ? Number(series.dayOfWeek) : null;
  if (!f) return addDays(baseISO, freqDays(series?.frequency) * k);
  if (f.unit === 'day') {
    const raw = addDays(baseISO, f.step * k);
    return dow == null ? raw : snapToDowNearest(raw, dow);
  }
  if (dow == null) return addMonths(baseISO, f.step * k, anchorDayOf(series));
  const base = parseISO(baseISO);
  const target = new Date(base.getFullYear(), base.getMonth() + f.step * k, 1, 12, 0, 0, 0);
  return nthDowOfMonth(target.getFullYear(), target.getMonth(), dow, ordinalDowOf(series, base));
}

// Compute the next occurrence date for a series, given its last serviced
// date (or start date). Advances by the frequency, honouring the route day.
export function computeNextDate(series, fromISO = null) {
  const base = normISO(fromISO) || normISO(series?.lastServiced) || normISO(series?.startDate) || todayISO();
  const next = advance(series, base, 1);
  // Hard invariant: a cycle always moves forward. Without this a malformed
  // frequency or a clamp collision could return the base date, and every
  // caller that walks the series (nextNOccurrences, firstOccurrence, the
  // store's book/skip) would spin on the same day forever.
  return next > base ? next : addDays(base, Math.max(1, freqDays(series?.frequency)));
}

// How many whole intervals fit between two dates. EXACT — month-stepped
// plans count calendar months, not days/30. Estimating with the nominal
// length overshot by ~1 interval per 68 monthly cycles, which on a plan
// dormant since 2011 landed the catch-up two months past where it belonged.
function intervalsBetween(series, fromISO, toISO) {
  const f = FREQ_BY_KEY.get(series?.frequency);
  if (f && f.unit === 'month') {
    const a = parseISO(fromISO), b = parseISO(toISO);
    let months = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
    if (b.getDate() < a.getDate()) months -= 1;   // a partial month doesn't count
    return Math.max(0, Math.floor(months / f.step));
  }
  const step = f ? f.step : (freqDays(series?.frequency) || 30);
  return Math.max(0, Math.floor(daysBetween(fromISO, toISO) / step));
}

// The date a NEW plan should suggest booking first: one interval past the
// anchor, but never in the past — if the anchor is old, roll forward by
// whole intervals until it lands on or after today.
export function firstOccurrence(series, todayIso = null) {
  const today = normISO(todayIso) || todayISO();
  let next = computeNextDate(series);
  if (next >= today) return next;
  // Close the gap in one exact hop, then walk the ≤1-interval remainder.
  // The old code stepped one cycle at a time behind a 200-iteration guard:
  // a weekly plan dormant four years exhausted the guard and returned a date
  // still in the past, so the plan read as permanently overdue and every
  // projection under it was wrong.
  const jumps = intervalsBetween(series, next, today);
  if (jumps > 0) {
    const hop = advance(series, next, jumps);
    if (hop > next) next = hop;
  }
  let guard = 0;
  while (next < today && guard++ < 400) next = computeNextDate(series, next);
  return next;
}

// Human "due" status for a series relative to today.
//   overdue  — nextDate is in the past
//   due      — today
//   due-soon — within `horizonDays`
//   upcoming — further out
// `todayIso` is an optional pre-resolved anchor so a caller looping over many
// series (dueSeries) resolves the date ONCE instead of building a Date and
// formatting it per row. Omitted = today, exactly as before.
export function seriesStatus(series, horizonDays = 14, todayIso = null) {
  const next = normISO(series?.nextDate) || (series ? computeNextDate(series) : '');
  if (!series?.active) return { key: 'paused', label: 'Paused', days: null, next };
  const today = normISO(todayIso) || todayISO();
  const days = daysBetween(today, next);
  // In words — "1d overdue" / "Due in 3d" were the last abbreviations on the
  // client sheet, beside "5 days ago".
  const dd = (n) => (n === 1 ? '1 day' : n + ' days');
  if (days < 0)   return { key: 'overdue',  label: `${dd(Math.abs(days))} overdue`, days, next };
  if (days === 0) return { key: 'due',      label: 'Due today',                     days, next };
  if (days === 1) return { key: 'due-soon', label: 'Due tomorrow',                  days, next };
  if (days <= horizonDays) return { key: 'due-soon', label: `Due in ${dd(days)}`,   days, next };
  return { key: 'upcoming', label: `Next in ${dd(days)}`, days, next };
}

// The next N occurrences of a series from its current nextDate — the
// projected schedule shown in the RecurringPanel so a plan feels real.
export function nextNOccurrences(series, n = 3, fromISO = null) {
  const out = [];
  let cursor = normISO(fromISO) || normISO(series?.nextDate) || firstOccurrence(series);
  for (let i = 0; i < n && cursor; i++) {
    out.push(cursor);
    cursor = computeNextDate(series, cursor);
  }
  return out;
}

// Every series across the book that is due within the horizon, sorted
// most-overdue first. Powers the Dashboard "recurring due" surface.
export function dueSeries(seriesArr, horizonDays = 14) {
  // Resolve "today" once for the whole sweep — seriesStatus used to call
  // todayISO() (a Date allocation plus string formatting) per series, and it
  // also meant a sweep that straddled midnight could mix two anchors.
  const today = todayISO();
  const out = [];
  for (const s of (seriesArr || [])) {
    if (!s?.active) continue;
    const status = seriesStatus(s, horizonDays, today);
    if (status.days == null || status.days > horizonDays) continue;
    out.push({ series: s, status });
  }
  return out.sort((a, b) => (a.status.days ?? 0) - (b.status.days ?? 0));
}

// ─── What a plan is worth ────────────────────────────────────────
// Price per visit × visits per year. The single number that answers "is
// this client worth keeping on cadence".
export function annualValue(series) {
  return (Number(series?.total) || 0) * freqPerYear(series?.frequency);
}
// Standing revenue across a set of plans. Paused plans are excluded: they
// are not producing, and counting them inflates the book.
export function standingValue(seriesArr) {
  return (seriesArr || []).reduce((sum, s) => sum + (s?.active ? annualValue(s) : 0), 0);
}

// ─── Booking target ──────────────────────────────────────────────
// The date the Book button should actually create a job on. You cannot
// schedule work in the past, so an overdue plan books forward from today
// (still honouring the crew's route day) rather than dropping a scheduled
// job weeks behind the calendar cursor. Callers pass this to
// bookSeriesOccurrence(id, overrideDate) so the series re-anchors to the
// date the work will really happen.
export function bookTarget(series, todayIso = null) {
  const today = normISO(todayIso) || todayISO();
  const next = normISO(series?.nextDate);
  if (next && next >= today) return next;
  return snapToDow(today, series?.dayOfWeek);
}

// ─── Cadence health ──────────────────────────────────────────────
// Compare the plan's promised interval against the gap actually observed
// between real visits. `observedGapDays` comes from pay.js avgGapDays() so
// the panel and the Dashboard "regulars overdue" radar reason about cadence
// with the same number.
export const CADENCE_BEHIND = 1.30;   // >30% slower than planned = drifting
export const CADENCE_AHEAD  = 0.70;   // >30% faster = being served early

export function cadenceHealth(series, observedGapDays) {
  const planned = freqDays(series?.frequency);
  const observed = Number(observedGapDays);
  if (!planned || !Number.isFinite(observed) || observed <= 0) {
    return { key: 'unknown', label: '', ratio: null, observed: null, planned };
  }
  const ratio = observed / planned;
  const obs = Math.round(observed);
  if (ratio >= CADENCE_BEHIND) {
    return { key: 'behind', label: `Serviced every ${obs}d — plan says ${planned}d`, ratio, observed: obs, planned };
  }
  if (ratio <= CADENCE_AHEAD) {
    return { key: 'ahead', label: `Serviced every ${obs}d — ahead of the ${planned}d plan`, ratio, observed: obs, planned };
  }
  return { key: 'on', label: `On cadence · ${obs}d between visits`, ratio, observed: obs, planned };
}

// Closest frequency to an observed average gap, by absolute distance.
export function frequencyForGap(gapDays) {
  const g = Number(gapDays);
  if (!Number.isFinite(g) || g <= 0) return null;
  let best = null, bestErr = Infinity;
  for (const f of FREQUENCIES) {
    const err = Math.abs(g - f.days);
    if (err < bestErr) { bestErr = err; best = f; }
  }
  return best?.key || null;
}

// ─── Plan ↔ calendar reconciliation ──────────────────────────────
// The plan projects dates; the calendar holds the jobs those projections
// created. They can silently disagree, and every way they do is a real
// operational failure:
//
//   · book the Aug 6 occurrence, then drag the job to Aug 20 — the plan
//     still thinks it served Aug 6 and schedules the next visit from there
//   · delete a booked job — the plan already advanced past that occurrence,
//     so the visit is quietly lost
//   · a job already sitting on the date Book would create — tapping Book
//     double-books the client
//
// Nothing here writes. It returns the disagreements so the UI can state
// them and offer a one-tap resync.
export function reconcileSeries(series, jobs, todayIso = null) {
  const today = normISO(todayIso) || todayISO();
  const mine = (jobs || [])
    .filter(j => j && series?.id != null && j.recurringSeriesId === series.id)
    .filter(j => String(j.status || '') !== 'cancelled')
    .map(j => ({ job: j, date: normISO(j.date) }))
    .filter(x => x.date)
    .sort((a, b) => a.date.localeCompare(b.date));

  const anchor = normISO(series?.lastServiced);
  const lastBooked = mine.length ? mine[mine.length - 1] : null;
  const upcoming = mine.filter(x => x.date >= today);
  const target = bookTarget(series, today);
  const flags = [];

  // Only a plan that has actually been booked through the app can disagree
  // with the calendar. A fresh plan's lastServiced is just its anchor.
  if (series?.lastBookedAt) {
    if (!mine.length) {
      flags.push({
        key: 'missing',
        label: 'This plan booked a job before, but none are on the calendar now',
        resyncTo: null
      });
    } else if (anchor && !mine.some(x => x.date === anchor)) {
      flags.push({
        key: 'moved',
        label: `This plan counts from ${shortDate(anchor)}, but its last visit on the calendar is ${shortDate(lastBooked.date)}`,
        resyncTo: lastBooked.date
      });
    }
  }

  const clash = mine.find(x => x.date === target);
  if (clash) {
    flags.push({
      key: 'duplicate',
      label: `A job for this plan is already on ${target}`,
      jobId: clash.job.id
    });
  }

  return { jobs: mine, upcoming, lastBooked, target, flags, booked: new Set(mine.map(x => x.date)) };
}

// ─── Booked by hand ──────────────────────────────────────────────
// A visit the owner put straight on the calendar (New job, not the plan's
// Book button) carries no recurringSeriesId, so the plan never saw it: it
// kept saying "due today" over a job sitting on that very day, one tap from
// a double booking. A job for the same client — same service, unless the
// plan names none — not cancelled, within half a cycle of the due date IS
// that visit. Pure reads; the stored plan is untouched.
export function coveringJob(series, jobs) {
  const next = normISO(series?.nextDate);
  if (!series || !next || series.clientId == null) return null;
  const half = Math.max(1, Math.floor(freqDays(series.frequency) / 2));
  const lo = addDays(next, -half);
  const hi = addDays(next, half);
  const svc = String(series.service || '').trim().toLowerCase();
  // The visit the plan already counted (its lastServiced) is history, not
  // the next one: on a quarterly plan, September's clean sits inside the
  // window around October's due date.
  const last = normISO(series.lastServiced);
  for (const j of (jobs || [])) {
    if (!j || String(j.clientId) !== String(series.clientId)) continue;
    if (String(j.status || '') === 'cancelled') continue;
    // Another plan's visit is that plan's business.
    if (j.recurringSeriesId != null && j.recurringSeriesId !== series.id) continue;
    if (svc && String(j.service || '').trim().toLowerCase() !== svc) continue;
    const d = normISO(j.date);
    if (last && d && d <= last) continue;
    if (d && d >= lo && d <= hi) return j;
  }
  return null;
}

// The plan as the calendar actually has it: each covered occurrence moves
// the next due date one cycle past the job that covered it. `coveredBy` is
// the last such job (null when nothing covered it). Bounded, and every step
// must move forward, so a malformed plan can't loop.
export function effectiveSeries(series, jobs) {
  let s = series;
  let coveredBy = null;
  for (let i = 0; i < 6 && s; i++) {
    const cover = coveringJob(s, jobs);
    if (!cover) break;
    const next = computeNextDate(s, normISO(cover.date));
    if (!next || next <= normISO(s.nextDate)) break;
    coveredBy = cover;
    s = { ...s, nextDate: next, lastServiced: normISO(cover.date) };
  }
  return coveredBy ? { ...s, coveredBy } : series;
}

// ─── Seeding a new plan from history ─────────────────────────────
// Their observed cadence becomes the frequency, their usual route day the
// preferred weekday, and their last crew + service + price pre-fill. (The
// old version documented "most common gap becomes the frequency" but hard-
// coded 'monthly', so every plan started on the wrong cadence.)
function dominantDow(dates) {
  if (!dates || dates.length < 3) return '';
  const counts = new Array(7).fill(0);
  for (const d of dates) counts[parseISO(d).getDay()]++;
  let top = 0;
  for (let i = 1; i < 7; i++) if (counts[i] > counts[top]) top = i;
  // Only claim a route day when it's genuinely dominant — a client cleaned
  // on four different weekdays doesn't have one.
  return counts[top] / dates.length >= 0.6 ? String(top) : '';
}

export function suggestSeries(client, clientJobs, todayIso = null) {
  const today = normISO(todayIso) || todayISO();
  const dated = (clientJobs || [])
    .map(j => ({ job: j, date: normISO(j?.date) }))
    .filter(x => x.date);
  // Anchor on the most recent PAST job (not a future scheduled one) so the
  // first suggested occurrence lands sensibly ahead of today.
  const past = dated.filter(x => x.date <= today).map(x => x.date).sort();
  const last = past[past.length - 1] || today;
  // last crew + service + total from the most recent job overall
  const recent = dated.slice().sort((a, b) => b.date.localeCompare(a.date))[0]?.job;
  const gap = avgGapDays(past);
  return {
    service: recent?.service || client?.service || defaultService(),
    total: Number(recent?.total) || Number(client?.total) || 0,
    cleaner: recent?.cleaner || '',
    // No history to read a rhythm from: the trade's (a lawn weekly, gutters
    // twice a year), not a flat monthly.
    frequency: frequencyForGap(gap) || frequencyForGap(repeatDefaults().days) || 'monthly',
    dayOfWeek: dominantDow(past),
    time: recent?.time || '09:00',
    startDate: last,
    lastServiced: last,
    // Provenance so the editor can say WHY it guessed this cadence.
    _observedGap: gap,
    _visits: past.length
  };
}
