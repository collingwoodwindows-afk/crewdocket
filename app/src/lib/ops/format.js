/**
 * THE CONTROL PLANE — formatters.
 *
 * DELIBERATELY DUPLICATED. docs/control-plane.md §1.3 rules that the console
 * shares zero code with `v2/src` "except pure formatters… the safe copy is
 * format.js-shaped pure functions, duplicated deliberately, with a comment
 * saying so." This is that comment.
 *
 * The reason is not tidiness. `v2/src/lib/format.js` is 626 lines that reach
 * into the product's vocabulary; importing it would be the first thread in a
 * rope that ends with the console importing the store — a module singleton
 * that would then be holding one tenant's data while the operator believes
 * he is looking at another's. The console's whole safety story is that it
 * cannot accidentally hold tenant state. So: no imports here, from anywhere.
 *
 * ── THE ONE RULE THAT MATTERS ─────────────────────────────────────────────
 * A MISSING NUMBER NEVER RENDERS AS A ZERO. Every function returns the em
 * dash for null/undefined/NaN and only for those. This console's most
 * dangerous failure is silence reading as health (docs/control-plane.md §3.1,
 * "the absence rule"), and a formatter that turns `undefined` into "0" is the
 * cheapest possible way to build exactly that lie into every screen at once.
 */

export const DASH = '—';

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

/** Cents → "$2,140". Whole dollars by default: this console never shows a
 *  tenant's money to the cent, because it is never reconciling — it is
 *  scanning, and cents are two characters of noise per figure. */
export function money(cents, { cents: showCents = false } = {}) {
  if (!isNum(cents)) return DASH;
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const v = showCents ? (abs / 100).toFixed(2) : String(Math.round(abs / 100));
  const [whole, frac] = v.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-$' : '$') + grouped + (frac ? '.' + frac : '');
}

/** Cents → "$2.1k" for row-density contexts. Never used where the exact
 *  figure is the point (billing), only where the magnitude is (a fleet row). */
export function moneyShort(cents) {
  if (!isNum(cents)) return DASH;
  const d = cents / 100;
  const abs = Math.abs(d);
  const sign = d < 0 ? '-' : '';
  if (abs >= 1000000) return `${sign}$${trimZero(abs / 1000000)}m`;
  if (abs >= 1000) return `${sign}$${trimZero(abs / 1000)}k`;
  return `${sign}$${Math.round(abs)}`;
}

/** Micro-dollars (the AI meter's unit) → "$41". A millionth of a dollar is
 *  the unit an LLM bills in and the unit nobody can read; the console's job
 *  is to translate once, here. */
export function microMoney(micros) {
  if (!isNum(micros)) return DASH;
  return money(Math.round(micros / 10000));
}

function trimZero(n) {
  const s = n.toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

/** Bytes → "781 KB". Binary units, because the thing being measured is a
 *  Firestore document against a 1 MiB hard ceiling and rendering that ceiling
 *  as "1.05 MB" would make the number Sam is watching disagree with the
 *  number Google enforces. */
export function bytes(n) {
  if (!isNum(n)) return DASH;
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${trimZero(n / (1024 * 1024))} MB`;
}

/** Bytes per week → "+38 KB/wk". Signed, because a shrinking document is
 *  real news (someone deleted history) and an unsigned rate hides it. */
export function bytesRate(perWeek) {
  if (!isNum(perWeek)) return DASH;
  const sign = perWeek >= 0 ? '+' : '-';
  return `${sign}${bytes(Math.abs(perWeek))}/wk`;
}

export function pct(n, { decimals = 0 } = {}) {
  if (!isNum(n)) return DASH;
  return `${n.toFixed(decimals)}%`;
}

export function count(n) {
  if (!isNum(n)) return DASH;
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function plural(n, one, many) {
  if (!isNum(n)) return DASH;
  return `${count(n)} ${n === 1 ? one : many || one + 's'}`;
}

/**
 * Elapsed time, compact: "just now" · "41m" · "6h" · "3d" · "5w".
 * Used everywhere staleness is rendered, so it is deliberately blunt at the
 * top end: past about a year the exact number stops changing the decision.
 */
export function ago(ts, now = Date.now()) {
  const ms = toMs(ts);
  if (ms === null) return DASH;
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 14) return `${d}d`;
  const w = Math.round(d / 7);
  if (w < 52) return `${w}w`;
  return `${Math.round(w / 52)}y`;
}

/** The long form, for a screen with room: "3 days ago". */
export function agoLong(ts, now = Date.now()) {
  const ms = toMs(ts);
  if (ms === null) return DASH;
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
  const d = Math.round(h / 24);
  if (d < 60) return `${d} ${d === 1 ? 'day' : 'days'} ago`;
  const mo = Math.round(d / 30);
  return `${mo} ${mo === 1 ? 'month' : 'months'} ago`;
}

/** Time remaining: "expires in 1h 24m". Returns null when already past, so a
 *  caller renders "expired" rather than a negative countdown — a support
 *  grant that reads "-4m" is a live grant to anyone reading quickly. */
export function until(ts, now = Date.now()) {
  const ms = toMs(ts);
  if (ms === null) return DASH;
  const s = Math.round((ms - now) / 1000);
  if (s <= 0) return 'expired';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 24) return rem ? `${h}h ${rem}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

/** Hours → "31h" / "3d 4h". The staged-send counter-metric's unit. */
export function hours(h) {
  if (!isNum(h)) return DASH;
  if (h < 48) return `${Math.round(h)}h`;
  const d = Math.floor(h / 24);
  const rem = Math.round(h % 24);
  return rem ? `${d}d ${rem}h` : `${d}d`;
}

/** An absolute date, for the two places a relative time is wrong: a stated
 *  deletion date and an audit line. Locale-stable, no time zone games. */
export function dateOnly(ts) {
  const ms = toMs(ts);
  if (ms === null) return DASH;
  const d = new Date(ms);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

export function dateTime(ts) {
  const ms = toMs(ts);
  if (ms === null) return DASH;
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${dateOnly(ms)} ${hh}:${mm}`;
}

/**
 * Accepts a millisecond number, a Date, an ISO string, or a Firestore-shaped
 * `{seconds}` / `{ _seconds }` timestamp — because the registry's documents
 * arrive through at least two of those and a formatter that only speaks one
 * of them fails silently as an em dash on a live number.
 */
export function toMs(ts) {
  if (ts === null || ts === undefined) return null;
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : null;
  if (ts instanceof Date) return Number.isFinite(ts.getTime()) ? ts.getTime() : null;
  if (typeof ts === 'string') {
    const p = Date.parse(ts);
    return Number.isNaN(p) ? null : p;
  }
  if (typeof ts === 'object') {
    if (typeof ts.toMillis === 'function') {
      try { return ts.toMillis(); } catch { return null; }
    }
    const s = ts.seconds ?? ts._seconds;
    if (typeof s === 'number') return s * 1000;
  }
  return null;
}

export function hoursSince(ts, now = Date.now()) {
  const ms = toMs(ts);
  if (ms === null) return null;
  return (now - ms) / 3600000;
}

export function daysSince(ts, now = Date.now()) {
  const h = hoursSince(ts, now);
  return h === null ? null : h / 24;
}

/**
 * The comparison direction glyph. Two numbers and an arrow replace a trend
 * line (docs/control-plane.md §3): "conversations 14 -> 6 /wk". The glyph is
 * the shape of the change, never a colour on its own — colour is decided by
 * the caller because DOWN is good news on AR and bad news on conversations,
 * and a formatter cannot know which it is looking at.
 */
export function direction(from, to) {
  if (!isNum(from) || !isNum(to)) return 'flat';
  if (to > from) return 'up';
  if (to < from) return 'down';
  return 'flat';
}

/** Share of a whole as a percent, guarding the zero denominator that would
 *  otherwise render Infinity% on a brand-new tenant's first day. */
export function share(part, whole) {
  if (!isNum(part) || !isNum(whole) || whole <= 0) return null;
  return (part / whole) * 100;
}
