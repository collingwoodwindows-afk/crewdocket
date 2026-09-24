// route.js — the day as a DRIVE ORDER, not a booking order.
//
// Collingwood / Blue Mountain / Thornbury / Wasaga is a spread-out service
// area and windshield time is the real cost: a crew running the day in
// booking order burns fuel and daylight. The R&D verdict (docs/rnd-field-ops
// finding 3, rnd-competitors A5) is deliberate: at 4–8 stops a human ordering
// the run is close to optimal, so this module takes 80% of the value with
// NONE of the machinery — no geocoding, no distance matrix, no solver.
// It does exactly three things, all pure:
//
//   1. ORDER a day's stops — an explicit manual order (runOrder on the job)
//      wins; the default is scheduled time with a stable id tiebreak.
//   2. HAND OFF to Google Maps — one multi-stop directions URL for the whole
//      run, correctly encoded, honest about the ~10-address URL ceiling.
//   3. RESPECT the customer's words — parse the time-window phrases the
//      conversation brain already scrapes ("after 2pm", "before noon",
//      "between 9 and 11") and WARN when an order would violate one.
//      Warn, never prevent: Sam may know something the text doesn't.
//
// PURE MODULE. No Svelte, no store, no Firestore, no fetch — loadable under
// bare node like money.js and smartParse.js. Nothing here contacts a customer
// or books anything: the Maps URL opens a navigation app on the crew's own
// phone, and the order is data the owner saved on purpose.
//
// THE runOrder CONTRACT. A job carries { runOrder: 1..N, runOrderDate: 'YYYY-
// MM-DD' }. The date stamp exists because runOrder is only meaningful within
// the day it was drawn for: a job hand-ordered 3rd on Tuesday and then
// rescheduled to Friday must NOT arrive carrying "3rd" into a day nobody
// ordered — so an order is honored only while runOrderDate still matches the
// job's own date, and goes quietly inert the moment the job moves.

// ─── Time keys ─────────────────────────────────────────────────────────────

/** "HH:MM"-ish → minutes since midnight, or null when unparseable/missing. */
export function timeKey(t) {
  const m = String(t || '').match(/^(\d{1,2}):?(\d{2})?/);
  if (!m) return null;
  const min = Number(m[1]) * 60 + Number(m[2] || 0);
  return min >= 0 && min < 24 * 60 ? min : null;
}

/** Minutes since midnight → the app's clock style ("2pm", "9:30am"). */
export function fmtMin(min) {
  if (min == null || !Number.isFinite(min)) return '';
  const h24 = Math.floor(min / 60) % 24;
  const mm = Math.round(min % 60);
  const ampm = h24 >= 12 ? 'pm' : 'am';
  const h12 = h24 > 12 ? h24 - 12 : h24 === 0 ? 12 : h24;
  return h12 + (mm === 0 ? '' : ':' + String(mm).padStart(2, '0')) + ampm;
}

// ─── Ordering ──────────────────────────────────────────────────────────────

/** True when this job carries a LIVE manual position for its own day. */
export function hasRunOrder(j) {
  const n = Number(j?.runOrder);
  return Number.isFinite(n) && n > 0
    && String(j?.runOrderDate || '') === String(j?.date || '');
}

// Missing/unparseable times sink to the end, same rule the sheet always had.
function timeSortKey(j) {
  const t = timeKey(j?.time);
  return t == null ? 24 * 60 : t;
}
function idKey(j) {
  const n = Number(j?.id);
  return Number.isFinite(n) ? n : Infinity;
}

/**
 * Order one day's stops for the run. Hand-ordered stops come first, in their
 * saved order; anything without a live order (a stop booked after Sam last
 * ordered the day) falls back to scheduled time and follows — visible at the
 * end of the ordered block rather than silently interleaved into a sequence
 * a human drew on purpose. With no manual order anywhere this is exactly the
 * old sort: time, then id. Returns a new array; never mutates.
 */
export function sortRun(jobs) {
  const list = Array.isArray(jobs) ? [...jobs] : [];
  return list.sort((a, b) => {
    const ao = hasRunOrder(a), bo = hasRunOrder(b);
    if (ao !== bo) return ao ? -1 : 1;
    if (ao && bo) {
      const d = Number(a.runOrder) - Number(b.runOrder);
      if (d) return d;
    }
    return (timeSortKey(a) - timeSortKey(b)) || (idKey(a) - idKey(b));
  });
}

// ─── Customer time windows ─────────────────────────────────────────────────
// The brain (comms/smartParse.js WINDOW_RE) scrapes phrases verbatim:
//   "after 2pm" · "only after 3" · "before noon" · "until 4" · "past lunch"
//   "no later than 2" · "between 9 and 11" · "after work" · "before school"
// This parses those same phrases into a minutes range. Open ends are null.
//
// MERIDIEM HEURISTIC for a bare hour ("after 2"): this is a service day, not
// a clock. 8–11 reads am, 12 is noon, 1–7 reads pm, 13–23 reads 24-hour.
// "after 2" → 2pm, "between 9 and 11" → morning. The customer's own words are
// always carried in `label`, so a wrong guess is visible, never silent.
//
// WORD ANCHORS are honest approximations, documented here and nowhere else:
//   noon/lunch → 12:00 · after work → 5pm · before/until work → 9am
//   after school → 3:30pm · before/until school → 8:30am

function clockToMin(numStr, mer) {
  const m = String(numStr || '').match(/^(\d{1,2})(?::(\d{2}))?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const mm = Number(m[2] || 0);
  if (mm > 59) return null;
  const mFlag = /p/.test(mer || '') ? 'pm' : /a/.test(mer || '') ? 'am' : null;
  if (mFlag === 'am') { if (h < 1 || h > 12) return null; if (h === 12) h = 0; }
  else if (mFlag === 'pm') { if (h < 1 || h > 12) return null; if (h !== 12) h += 12; }
  else {
    if (h === 12) { /* noon */ }
    else if (h >= 8 && h <= 11) { /* am */ }
    else if (h >= 1 && h <= 7) h += 12;
    else if (h >= 13 && h <= 23) { /* 24h already */ }
    else return null;
  }
  return h * 60 + mm;
}

// side: 'after' | 'before' — the word anchors resolve differently per side.
function phraseToMin(raw, side) {
  const s = String(raw || '').trim().replace(/[.,!?;]+$/, '');
  if (s === 'noon' || s === 'lunch') return 12 * 60;
  if (s === 'work')   return side === 'after' ? 17 * 60 : 9 * 60;
  if (s === 'school') return side === 'after' ? 15 * 60 + 30 : 8 * 60 + 30;
  const m = s.match(/^(\d{1,2}(?::\d{2})?)\s*(a\.?m\.?|p\.?m\.?)?$/);
  return m ? clockToMin(m[1], m[2]) : null;
}

/**
 * One scraped window phrase → { min, max, label } in minutes since midnight
 * (either end null for open), or null when the phrase doesn't parse. `label`
 * is always the customer's own words, trimmed.
 */
export function parseTimeWindow(raw) {
  const label = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!label) return null;
  const text = label.toLowerCase();

  let m = text.match(/\bbetween\s+(\d{1,2}(?::\d{2})?)\s*(a\.?m\.?|p\.?m\.?)?\s+and\s+(\d{1,2}(?::\d{2})?)\s*(a\.?m\.?|p\.?m\.?)?/);
  if (m) {
    let a = clockToMin(m[1], m[2]);
    let b = clockToMin(m[3], m[4]);
    if (a == null || b == null) return null;
    // "between 11 and 1": a bare second hour that lands at-or-before the
    // first means it crossed noon — push it 12h forward if that repairs it.
    if (b <= a && !m[4] && b + 12 * 60 < 24 * 60) b += 12 * 60;
    if (b < a) [a, b] = [b, a];
    return { min: a, max: b, label };
  }
  // Order matters: "no later/earlier than X" contains no other operator, but
  // the bare-word passes must not fire inside it.
  m = text.match(/\bno later than\s+(.+)$/) || text.match(/\b(?:before|until|till)\s+(.+)$/);
  if (m && !/\bno earlier than\b/.test(text)) {
    const t = phraseToMin(m[1], 'before');
    return t == null ? null : { min: null, max: t, label };
  }
  m = text.match(/\bno earlier than\s+(.+)$/) || text.match(/\b(?:after|past)\s+(.+)$/);
  if (m) {
    const t = phraseToMin(m[1], 'after');
    return t == null ? null : { min: t, max: null, label };
  }
  return null;
}

/**
 * Check a DISPLAYED order against the customers' stated windows — the "don't
 * silently violate what they told you" pass.
 *
 * Model (deliberately drive-time-free): the day's scheduled times, sorted
 * ascending, are the day's visit slots; driving the run in the displayed
 * order means the k-th timed stop happens at roughly the k-th slot. So moving
 * an "after 2pm" stop to the front of a day that starts at 9am estimates its
 * visit at 9am — and that's the warning. In plain time order every stop's
 * estimate is its own booked time, so this same pass also surfaces a stop
 * BOOKED outside its window, which is a flag Sam wants either way.
 *
 * @param stops [{ id, name, time, window }] in display order; `window` is the
 *        scraped phrase ('' / null when the stop carries none).
 * @returns [{ id, name, label, est, estLabel, early }] — one entry per
 *          violated stop, nothing for stops that are fine or unjudgeable
 *          (no time, no window, or a window that doesn't parse).
 */
export function runWarnings(stops) {
  const list = Array.isArray(stops) ? stops : [];
  const timed = [];
  for (const s of list) {
    const t = timeKey(s?.time);
    if (t != null) timed.push({ s, t });
  }
  const slots = timed.map(x => x.t).sort((a, b) => a - b);
  const out = [];
  timed.forEach((x, k) => {
    const w = parseTimeWindow(x.s.window);
    if (!w) return;
    const est = slots[k];
    const early = w.min != null && est < w.min;
    const late = w.max != null && est > w.max;
    if (!early && !late) return;
    out.push({
      id: x.s.id,
      name: x.s.name || '',
      label: w.label,
      est,
      estLabel: fmtMin(est),
      early: !!early
    });
  });
  return out;
}

// ─── The Maps hand-off ─────────────────────────────────────────────────────

// Google's Maps URLs API takes at most 9 `waypoints` plus a `destination` —
// 10 addresses total per link. That is a hard ceiling in the URL scheme
// itself, so a bigger day gets the FIRST 10 stops and an honest count of
// what didn't fit, never a silently broken route.
export const MAPS_MAX_STOPS = 10;

/**
 * Build one multi-stop Google Maps directions URL from a run's addresses,
 * in order. Origin is deliberately omitted: Maps then routes from the
 * device's current location, which is exactly right for a crew in the truck.
 * Consecutive duplicate addresses (two jobs at one building) collapse into a
 * single point so they don't waste a slot against the ceiling.
 *
 * @param addresses array of free-text addresses in drive order; blanks are
 *        the caller's problem (filter first — the caller knows which STOP
 *        lacks an address; this function only sees strings).
 * @returns { url, covered, skipped } — url null when there's nothing to map;
 *          `covered` = how many input addresses the link reaches,
 *          `skipped` = how many fell past the ceiling.
 */
export function mapsRunUrl(addresses) {
  const list = (Array.isArray(addresses) ? addresses : [])
    .map(a => String(a || '').trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  if (list.length === 0) return { url: null, covered: 0, skipped: 0 };

  // Collapse consecutive duplicates, remembering how many stops each
  // point covers so `covered` still counts STOPS, not points.
  const points = [];
  for (const a of list) {
    const k = a.toLowerCase();
    if (points.length && points[points.length - 1].k === k) points[points.length - 1].n++;
    else points.push({ a, k, n: 1 });
  }

  const used = points.slice(0, MAPS_MAX_STOPS);
  const covered = used.reduce((s, p) => s + p.n, 0);
  const skipped = list.length - covered;

  const dest = used[used.length - 1].a;
  let url = 'https://maps.google.com/maps/dir/?api=1&travelmode=driving'
    + '&destination=' + encodeURIComponent(dest);
  if (used.length > 1) {
    // Waypoints are pipe-separated; the pipe itself must be %7C-encoded.
    url += '&waypoints=' + used.slice(0, -1).map(p => encodeURIComponent(p.a)).join('%7C');
  }
  return { url, covered, skipped };
}
