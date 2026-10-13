// Online booking — which days a customer may pick. Pure, tested in node.
//
// A business that turns booking on (settings.booking) says which weekdays it
// works, how many jobs a day it takes, and how much notice it needs. A
// customer accepting a quote is offered the days inside the next three weeks
// that still have room; the day they pick goes on the quote (requestedDate)
// and the office books it in one tap. Nothing is put on the schedule without
// the office: a pick is a request, never a booking.

'use strict';

const DEFAULTS = Object.freeze({ days: [1, 2, 3, 4, 5, 6], perDay: 4, noticeDays: 1, horizonDays: 21 });
const MAX_OFFERED = 12;

/** The business's booking settings, cleaned, with defaults. */
function bookingConfig(settings) {
  const b = (settings && typeof settings.booking === 'object' && settings.booking) || {};
  const days = Array.isArray(b.days) ? [...new Set(b.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : DEFAULTS.days.slice();
  const perDay = Number.isInteger(Number(b.perDay)) && Number(b.perDay) >= 1 && Number(b.perDay) <= 50 ? Number(b.perDay) : DEFAULTS.perDay;
  const noticeDays = Number.isInteger(Number(b.noticeDays)) && Number(b.noticeDays) >= 0 && Number(b.noticeDays) <= 14 ? Number(b.noticeDays) : DEFAULTS.noticeDays;
  const closed = Array.isArray(b.closed) ? b.closed.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d))) : [];
  return { enabled: b.enabled === true, days: days.length ? days : DEFAULTS.days.slice(), perDay, noticeDays, horizonDays: DEFAULTS.horizonDays, closed };
}

/** 'YYYY-MM-DD' plus n days. */
function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** 0 = Sunday … 6 = Saturday, for a calendar day. */
function weekdayOf(iso) { return new Date(iso + 'T12:00:00Z').getUTCDay(); }

/** The window of days to count jobs over: [first offered, last offered]. */
function bookingWindow(today, cfg) {
  return { from: addDays(today, cfg.noticeDays), to: addDays(today, cfg.horizonDays) };
}

/**
 * Days a customer may pick.
 * @param {{ today: string, counts: Object<string, number>, cfg: object }} input
 *   counts — jobs already on each day (cancelled ones not counted)
 * @returns {Array<{ date: string, left: number }>}
 */
function availableDays({ today, counts = {}, cfg }) {
  const out = [];
  if (!cfg || !/^\d{4}-\d{2}-\d{2}$/.test(String(today))) return out;
  const { from, to } = bookingWindow(today, cfg);
  const closed = new Set(cfg.closed || []);
  for (let d = from; d <= to && out.length < MAX_OFFERED; d = addDays(d, 1)) {
    if (!cfg.days.includes(weekdayOf(d)) || closed.has(d)) continue;
    const left = cfg.perDay - (Number(counts[d]) || 0);
    if (left > 0) out.push({ date: d, left });
  }
  return out;
}

/** Count jobs per day from job records (cancelled and skipped don't take room). */
function countByDay(jobs) {
  const counts = {};
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (!j || typeof j.date !== 'string') continue;
    const s = String(j.status || '').toLowerCase();
    if (s === 'cancelled' || s === 'canceled' || s === 'skipped') continue;
    const d = j.date.slice(0, 10);
    counts[d] = (counts[d] || 0) + 1;
  }
  return counts;
}

module.exports = { DEFAULTS, MAX_OFFERED, bookingConfig, addDays, weekdayOf, bookingWindow, availableDays, countByDay };
