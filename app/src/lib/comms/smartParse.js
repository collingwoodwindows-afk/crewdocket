// smartParse — conversation intelligence for SMS.
//
// Reads a message the way a dispatcher would: finds WHEN the customer is
// talking about (dates, weekdays, times, casual phrases) and WHAT they want
// (book, confirm, reschedule, cancel, price). Everything resolves relative
// to the MESSAGE timestamp, not "now" — a "tomorrow" texted last night
// means today.
//
// Pure module: NO IMPORTS, no store, no side effects — and that is a hard
// constraint, not a style preference. The suite loads this file under bare
// `node`; one import of the settings layer (→ store → firebase → `$state`)
// turns a green suite into a ReferenceError before the first assertion. The
// settings dials reach it by injection instead — see setInsightTuningSource.
// Tested by v2/scripts/smartParse.test.mjs (node, zero deps) — run it after
// any edit:
//   node v2/scripts/smartParse.test.mjs
//
// API:
//   parseMessage(text, atMs?) → {
//     candidates: [{ dateISO, time, label, confidence, index, length, source }],
//     intent:    'damage'|'cancel'|'complaint'|'eta'|'reschedule'|'confirm'
//              | 'referral'|'payment'|'recurring'|'book'|'price'|'service'
//              | 'praise'| null,                            // first match wins
//     intentSource: matched phrase or null,
//     secondaryIntents: OTHER intents genuinely present in the same message,
//                same priority order, deduped, [] for single-intent texts.
//                Additive — intent/intentSource are byte-identical to the
//                single-intent contract, so legacy consumers are unaffected.
//                A secondary clears the SAME pattern bar as a primary and must
//                sit in an unclaimed clause, so the OBJECT of the primary ask
//                ("cancel our appointment") is never read as a second ask,
//     urgent:    true when a drop-everything signal rides alongside the intent,
//     entities:  { access[], presence[], pets[], addOns[], windows[], address[] }
//                scraped for the dispatcher
//   }
//   best(parsed) → highest-confidence candidate or null
//
// `index`/`length` are char offsets into the ORIGINAL text so the UI can
// highlight the scheduling phrase inside the bubble.

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAY_ABBR = { sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, weds: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6 };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_ABBR = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

// Day-part words → a sensible default clock time (crew starts at 9).
const DAYPARTS = {
  'morning': '09:00', 'am': '09:00',
  'noon': '12:00', 'midday': '12:00', 'lunch': '12:00',
  'afternoon': '13:00',
  'evening': '17:00', 'tonight': '17:00', 'night': '17:00',
  'end of day': '16:00', 'eod': '16:00',
  'first thing': '08:00'
};

// ─── Hoisted scanners ────────────────────────────────────────────────────
// Everything below used to be built INSIDE findTimes/findDates, i.e. on every
// parse: a regex literal allocates a fresh RegExp each time the literal is
// evaluated, `new RegExp(...)` also compiles the pattern, and Object.entries /
// object literals allocate. A 200-thread inbox parses a message per row.
//
// These carry the /g flag, so lastIndex is now shared state between calls.
// Every scan loop below runs to exhaustion (exec → null resets lastIndex to
// 0), and each loop additionally resets lastIndex before it starts — so a
// throw mid-scan can never leak a cursor into the next parse.
// `before` and `after` joined the anchor list for SNOW. Snow work is sold as a
// DEADLINE, not an appointment — "can you get the lot before 7" is the shape of
// nearly every commercial storm text, and none of it resolved because the only
// anchors were appointment words. Safe to widen only because the unit veto
// below landed in the same pass: "before 6 inches" and "after 3 hours" would
// otherwise have become 6pm and 3pm the moment these were added.
//
// `until`/`till` are POINTEDLY ABSENT. `before 7` and `after 2` bound the slot
// from the side the crew arrives on, so the hour named is a time to aim at.
// `until 4` bounds it from the other side — "we are home until 4" means they
// LEAVE at four, and treating that hour as the slot books the crew to an empty
// house. WINDOW_RE already scrapes it as an availability window, which is the
// honest place for it, so nothing is lost by refusing to make it a time.
const CLOCK_RE   = /\b(?:at|around|about|after|by|before|for|@)?\s*\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?\b/g;
const ANCHOR_RE  = /^(at|around|about|after|by|before|for|@)\b/;
const FOR_RE     = /^for\b/;
const ALNUM_RE   = /[a-z0-9]/;
const ENDS_DIGIT_RE = /\d$/;
const DAYPART_ENTRIES = Object.entries(DAYPARTS);

// ── A MEASUREMENT IS NOT A CLOCK TIME ────────────────────────────────────
// The oldest and most expensive bug in this file, and snow only made it
// visible. `about` is an anchor, and bare 1–6 resolves to PM, so:
//     "we got about 6 inches overnight"   → Tue 6:00pm
//     "we have about 20 windows"          → Wed 8:00pm
//     "we moved in about 6 months ago"    → 6:00pm
//     "it took around 3 hours last time"  → 3:00pm
// Every one of those minted a 0.5-confidence booking candidate, which clears
// the shipped confidence floor, which means an inbox chip and a pre-filled
// booking screen for a message that named no time at all. Confidently wrong.
//
// The fix is a suffix veto rather than a smarter number reader: if the thing
// immediately after the digits is a UNIT or a COUNTED NOUN, the digits are a
// quantity and the parse yields nothing. Deliberately only applied when there
// is no explicit am/pm — "6pm" is never a measurement, and an operator who
// wrote the meridiem gets believed.
//
// `of` is included ("about 6 of the windows") with `of course` carved out, the
// one phrase where `of` can legitimately follow a real time. Bare `in` is
// deliberately ABSENT even though people write "6in of snow": "at 6 in the
// morning" is far more common and vetoing it would cost a real time.
const UNIT_AFTER_RE = /^\s*(?:["″”°]|inch\w*|cm|mm|centimet\w*|millimet\w*|f(?:oo|ee)t|ft|degrees?|deg|min(?:ute)?s?|hours?|hrs?|days?|weeks?|months?|years?|windows?|panes?|screens?|doors?|stor(?:e?ys?|ies)|floors?|houses?|units?|dogs?|cats?|pets?|kids?|people|guys?|bucks|dollars?|bags?|tons?|yards?|cars?|spots?|stalls?|times|more|less|of(?! course))\b/;

// ── VOICE-TO-TEXT SPELLS ITS NUMBERS ─────────────────────────────────────
// A 5am storm text is dictated, not typed: "can you get the lot done before
// seven thanks" carried no digits at all, so the deadline was invisible.
// Anchor-only by construction — a bare "seven" is a count ("seven windows on
// that side"), never a time — and the same unit veto applies, so "about six
// inches" and "around three hours" stay quantities.
const WORD_HOUR = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const WORD_CLOCK_RE = /\b(?:at|around|about|after|by|before)\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s*(a\.?m\.?|p\.?m\.?))?\b/g;

// ── A QUOTED MESSAGE IS NOT THE CUSTOMER'S ASK ───────────────────────────
// The Gmail→app pipeline delivers real replies carrying the whole prior
// thread, and SMS clients quote too. `> can you do thursday at 9` followed by
// `no we cant` parsed as BOOK THURSDAY AT 9 at 0.98 — this module's maximum
// confidence, achieved by reading Sam's own outbound back to him and ignoring
// the four words the customer actually wrote.
//
// Quoted spans are BLANKED TO SPACES rather than removed, because every index
// this module returns is a char offset into the original text that the UI
// highlights against. Same length in, same length out, every offset still true.
// Newlines survive blanking so clause boundaries do not silently merge.
const QUOTED_LINE_RE = /^[ \t]*>.*$/gm;
// Line-anchored on purpose: an unanchored `on … wrote:` would fire on "are you
// guys on the way? i wrote:", and these two are the literal shapes email
// clients emit, not a guess at one.
const QUOTE_CUT_RE = /^[ \t]*(?:-{2,}\s*original message\s*-{2,}|on\b[^\n]{0,120}?\bwrote:)/im;

// ── A DATE THE CUSTOMER IS REFUSING ──────────────────────────────────────
// "we wont need you thursday" minted a `book · Thu` chip. "any day but friday"
// offered Friday. "not tomorrow, the day after" offered tomorrow at 0.95. In
// every case the parser handed the dispatcher the ONE day the customer had
// just ruled out, at the confidence it reserves for an explicit request.
//
// Both windows are deliberately tight — a few chars either side of the date
// phrase — and both are anchored hard against the date itself. The cost of
// over-firing here is only ever a dropped date (a tap); the cost of the bug is
// a truck. Note that a comma between the negator and the day breaks the match,
// which is what keeps "sorry no, thursday is fine" intact.
const NEG_BEFORE_RE = /\b(?:not|no|never|nope|any(?:thing| day| time)? but|but not|other than|instead of|rather than|except|besides|can'?t do|cannot do|can'?t make|couldn'?t do)\s*(?:on\s|for\s)?$/;
const NEG_AFTER_RE  = /^[\s,]*(?:is\s|was\s)?(?:doesn'?t|does not|don'?t|do not|won'?t|wont|will not|wouldn'?t|would not)\s+(?:work|suit|fly|be good)\b|^[\s,]*(?:is|was)\s+(?:no good|not good|not great|bad\b|out\b)|^[\s,]*(?:no good|not good)\b/;
const NEG_BEFORE_WINDOW = 16;
const NEG_AFTER_WINDOW  = 24;

const SIMPLE_DATES = [
  { re: /\bday after tomorrow\b/g, days: 2, conf: 0.95 },
  { re: /\btomorrow\b|\btmrw\b|\btomm?orow\b/g, days: 1, conf: 0.95 },
  { re: /\btoday\b/g, days: 0, conf: 0.9 },
  { re: /\btonight\b/g, days: 0, conf: 0.85 }
];
const WEEKDAY_RE = /\b(next|this)?\s*\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat)\b/g;
const ANCHOR_BEFORE_RE = /\b(on|for|by|until|till)\s*$/;
const ANCHOR_AFTER_RE  = /^\s*(?:at\s|\d|noon|morning|afternoon|evening|am\b|pm\b|[?.!,]|$)/;
const NEXT_WEEK_RE = /\bnext week\b/g;
const IN_N_RE  = /\bin (\d{1,2}|a few|a couple(?: of)?|a|two|three|four|five|couple(?: of)?|few) (day|week)s?\b/g;
const WORD_NUM = { a: 1, two: 2, three: 3, four: 4, five: 5, couple: 2, 'couple of': 2, few: 3, 'a few': 3, 'a couple': 2, 'a couple of': 2 };
// The month-name alternation was re-joined and re-compiled on every parse.
const MONTH_DAY_RE = new RegExp(
  '\\b(?:(?:the )?(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(' + [...MONTHS, ...Object.keys(MONTH_ABBR)].join('|') + ')|('
  + [...MONTHS, ...Object.keys(MONTH_ABBR)].join('|') + ')\\.? (\\d{1,2})(?:st|nd|rd|th)?)\\b', 'g');
const ORDINAL_RE = /\b(?:on )?the (\d{1,2})(?:st|nd|rd|th)\b(?! of)/g;
const NUMERIC_RE = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b|\b(\d{1,2})-(\d{1,2})-(\d{2,4})\b/g;
const WEEKEND_RE = /\b(?:this |the )?weekend\b/g;
const EOM_RE     = /\bend of (?:the )?month\b/g;

function pad(n) { return String(n).padStart(2, '0'); }
function toISO(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }

// Below this hour the message itself was sent before the working day began,
// and the working-day heuristic under resolveTime stops describing reality.
const SMALL_HOURS_END = 7;

// Format 'HH:MM' from hour/minute with am/pm inference for bare hours:
// texts say "at 9" meaning 9am for a cleaning company; "at 4" means 4pm.
// Rule: bare 1–6 → PM, bare 7–11 → AM, 12 → noon (unless am/pm given).
//
// …EXCEPT IN THE SMALL HOURS, and this is the whole snow problem in one line.
// That rule is a WORKING-DAY heuristic: it assumes the message is about a
// normal day and was sent during one. Snow is nocturnal and reactive — the
// customer texts at 4:50am about a lot that has to be clear before the store
// opens — and at 4:50am "by 6" is seventy minutes away, not thirteen hours.
// The parser answered 18:00, which is not a late crew, it is a missed contract.
//
// So when the MESSAGE ITSELF was sent before the working day (`refHour` below
// SMALL_HOURS_END), the next occurrence of the hour wins over the working-day
// occurrence — but ONLY when the AM reading is still ahead of the message.
// "at 3" texted at 4:50am keeps its PM read, because 3am has already gone.
// That guard is what stops this from becoming a second confident guess: it can
// only ever move an hour the customer could still plausibly mean.
//
// refHour is the real local hour of the message timestamp, threaded down from
// parseMessage. Absent (null), behaviour is byte-identical to the original.
function resolveTime(hourStr, minStr, meridiem, refHour = null) {
  let h = parseInt(hourStr, 10);
  const m = minStr ? parseInt(minStr, 10) : 0;
  if (Number.isNaN(h) || h > 23 || m > 59) return null;
  const mer = (meridiem || '').toLowerCase().replace(/\./g, '');
  if (mer === 'pm' && h < 12) h += 12;
  else if (mer === 'am' && h === 12) h = 0;
  else if (!mer) {
    const smallHours = refHour !== null && refHour < SMALL_HOURS_END;
    if (smallHours && h > refHour && h <= 11) {
      // "by 6" texted at 04:50 → 06:00. Still ahead this morning; leave it AM.
    } else if (h >= 1 && h <= 6) h += 12;   // "at 4" → 16:00
    // 7–11 stay AM; 12 stays noon; 13+ already 24h
  }
  return pad(h) + ':' + pad(m);
}

function fmtLabel(dateISO, time) {
  const d = new Date(dateISO + 'T12:00:00');
  const day = d.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
  if (!time) return day;
  const [h, m] = time.split(':').map(Number);
  const ampm = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return day + ' · ' + h12 + (m ? ':' + pad(m) : '') + ampm;
}

// Next occurrence of a weekday strictly after (or equal when allowSame) ref.
function nextWeekday(ref, dow, { next = false, allowSame = false } = {}) {
  const cur = ref.getDay();
  let delta = (dow - cur + 7) % 7;
  if (delta === 0 && !allowSame) delta = 7;
  if (next && delta < 7 && dow <= cur) delta += 0; // "next friday" handled by caller adding 7 when ambiguous-same-week
  return addDays(ref, delta);
}

// ─────────────────────────────────────────────────────────────────────
// Time extraction — returns [{ time, index, length, source, strong }]
// strong = explicit clock time; weak = day-part word.
// ─────────────────────────────────────────────────────────────────────
// `lower` is the caller's already-lowercased text (parseMessage lowercases
// once and hands the same string to every scanner — it used to be recomputed
// here, in findDates, in extractEntities and again for the intent match).
function findTimes(lower, refHour = null) {
  const out = [];

  // Explicit clock: "9am", "9:30", "9.30pm", "at 9", "around 10:15"
  CLOCK_RE.lastIndex = 0;
  let m;
  while ((m = CLOCK_RE.exec(lower)) !== null) {
    const [full, hh, mm, mer] = m;
    // A bare number with no meridiem, no minutes AND no "at/around/by/@"
    // anchor is too ambiguous ("we have 3 dogs") — require an anchor word
    // or explicit am/pm or minutes.
    const trimmed = full.trim();
    const anchored = ANCHOR_RE.test(trimmed);
    if (!mer && !mm && !anchored) continue;
    // "for 2" is usually a duration/quantity, not 2pm — require pm/am or minutes on "for".
    if (FOR_RE.test(trimmed) && !mer && !mm) continue;
    // …and the same judgement generalised: an anchored number followed by a
    // UNIT is a measurement, not a clock. "about 6 inches", "about 20 windows",
    // "around 3 hours". See UNIT_AFTER_RE — this is the veto that kept a
    // snowfall depth from becoming a 6pm booking.
    if (!mer && UNIT_AFTER_RE.test(lower.slice(m.index + full.length))) continue;
    const t = resolveTime(hh, mm, mer, refHour);
    if (!t) continue;
    out.push({ time: t, index: m.index, length: full.length, source: trimmed, strong: true });
  }

  // Spelled-out hours, anchor-only: "before seven", "at nine thirty" → "at nine".
  // Dictated storm texts have no digits and no punctuation at all.
  WORD_CLOCK_RE.lastIndex = 0;
  while ((m = WORD_CLOCK_RE.exec(lower)) !== null) {
    const [full, word, mer] = m;
    if (!mer && UNIT_AFTER_RE.test(lower.slice(m.index + full.length))) continue;
    const t = resolveTime(String(WORD_HOUR[word]), null, mer, refHour);
    if (!t) continue;
    out.push({ time: t, index: m.index, length: full.length, source: full.trim(), strong: true });
  }

  // Day-part words
  for (const [word, t] of DAYPART_ENTRIES) {
    let idx = lower.indexOf(word);
    while (idx !== -1) {
      const before = idx === 0 ? ' ' : lower[idx - 1];
      const after = lower[idx + word.length] || ' ';
      if (ALNUM_RE.test(before) || ALNUM_RE.test(after)) { idx = lower.indexOf(word, idx + 1); continue; }
      // Standalone "am" counts as morning ("thurs am ok?") — but only when
      // the previous non-space char isn't a digit (CLOCK_RE owns "9 am").
      if (word === 'am') {
        const prev = lower.slice(0, idx).trimEnd();
        if (ENDS_DIGIT_RE.test(prev)) { idx = lower.indexOf(word, idx + 1); continue; }
      }
      out.push({ time: t, index: idx, length: word.length, source: word, strong: false });
      idx = lower.indexOf(word, idx + 1);
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────
// Date extraction — returns [{ dateISO, index, length, source, confidence }]
// ─────────────────────────────────────────────────────────────────────
// `kind` is internal only — it never reaches a caller. It exists so
// reconcileDayVsDate below can tell "thursday" (a WEEKDAY the parser resolved)
// from "the 15th" (a CALENDAR DATE the customer stated), which is the only way
// to notice that a customer has named two things that cannot both be true.
function findDates(lower, ref) {
  const out = [];
  const push = (dateISO, index, length, source, confidence, kind = null) => {
    out.push({ dateISO, index, length, source, confidence, kind });
  };

  // today / tomorrow / day after tomorrow
  for (const s of SIMPLE_DATES) {
    let m;
    s.re.lastIndex = 0;
    while ((m = s.re.exec(lower)) !== null) {
      push(toISO(addDays(ref, s.days)), m.index, m[0].length, m[0], s.conf);
    }
  }

  // Weekdays, full + abbreviated, with optional "next"/"this" modifier.
  const wdRe = WEEKDAY_RE;
  wdRe.lastIndex = 0;
  let m;
  while ((m = wdRe.exec(lower)) !== null) {
    const [full, mod, wdRaw] = m;
    // English trap: "sat" (we sat down), "sun" (the sun), "wed" (we wed),
    // "mon" (mon ami). Three-letter abbreviations only count when ANCHORED:
    // a modifier ("next sat"), a preceding on/for/by, or a following
    // time/daypart/comma-ish continuation ("sat 9am", "sat morning", "sat?").
    if (wdRaw.length === 3 && !mod) {
      const before = lower.slice(Math.max(0, m.index - 12), m.index);
      const after = lower.slice(m.index + full.length, m.index + full.length + 14);
      const anchoredBefore = ANCHOR_BEFORE_RE.test(before);
      const anchoredAfter = ANCHOR_AFTER_RE.test(after);
      if (!anchoredBefore && !anchoredAfter) continue;
    }
    const dow = WEEKDAYS.indexOf(wdRaw) !== -1 ? WEEKDAYS.indexOf(wdRaw) : WEEKDAY_ABBR[wdRaw];
    if (dow == null) continue;
    let d = nextWeekday(ref, dow, { allowSame: mod === 'this' });
    // "next X" = the occurrence in NEXT calendar week (week starts Monday).
    // Said on a Wednesday: "next saturday" = the one after this weekend;
    // "next monday" = the coming Monday (it's already in next week).
    if (mod === 'next') {
      const plain = nextWeekday(ref, dow);
      const daysToNextMonday = ((1 - ref.getDay()) + 7) % 7 || 7;
      const nextMonday = addDays(ref, daysToNextMonday);
      d = plain < nextMonday ? addDays(plain, 7) : plain;
    }
    const conf = wdRaw.length > 3 ? 0.9 : 0.75; // full word beats abbreviation
    push(toISO(d), m.index, full.length, full.trim(), conf, 'weekday');
  }

  // "next week" (Monday of next week, low confidence — no exact day)
  const nwRe = NEXT_WEEK_RE;
  nwRe.lastIndex = 0;
  while ((m = nwRe.exec(lower)) !== null) {
    const mon = nextWeekday(addDays(ref, 1), 1, { allowSame: true });
    push(toISO(mon), m.index, m[0].length, m[0], 0.45);
  }

  // "in N days/weeks"
  const inRe = IN_N_RE;
  inRe.lastIndex = 0;
  const wordNum = WORD_NUM;
  while ((m = inRe.exec(lower)) !== null) {
    const n = wordNum[m[1]] ?? parseInt(m[1], 10);
    if (!n || n > 60) continue;
    const days = m[2] === 'week' ? n * 7 : n;
    push(toISO(addDays(ref, days)), m.index, m[0].length, m[0], 0.7);
  }

  // Month-name dates: "july 15", "15 july", "jul 15th", "the 15th of july"
  const mdRe = MONTH_DAY_RE;
  mdRe.lastIndex = 0;
  while ((m = mdRe.exec(lower)) !== null) {
    const day = parseInt(m[1] || m[4], 10);
    const mon = (m[2] || m[3] || '');
    const monIdx = MONTHS.indexOf(mon) !== -1 ? MONTHS.indexOf(mon) : MONTH_ABBR[mon];
    if (monIdx == null || !day || day > 31) continue;
    let d = new Date(ref.getFullYear(), monIdx, day, 12);
    if (d < addDays(ref, -1)) d = new Date(ref.getFullYear() + 1, monIdx, day, 12); // past → next year
    push(toISO(d), m.index, m[0].length, m[0], 0.92, 'calendar');
  }

  // Bare ordinals: "the 15th", "on the 3rd" → this month (or next if past)
  const ordRe = ORDINAL_RE;
  ordRe.lastIndex = 0;
  while ((m = ordRe.exec(lower)) !== null) {
    const day = parseInt(m[1], 10);
    if (!day || day > 31) continue;
    let d = new Date(ref.getFullYear(), ref.getMonth(), day, 12);
    if (d < addDays(ref, -1)) d = new Date(ref.getFullYear(), ref.getMonth() + 1, day, 12);
    push(toISO(d), m.index, m[0].length, m[0], 0.7, 'calendar');
  }

  // Numeric dates. Slash form ("7/15") is safe; dash form is ONLY a date
  // with a year ("7-15-26") — bare "9-11" is a time range or an address,
  // not September 11th.
  const numRe = NUMERIC_RE;
  numRe.lastIndex = 0;
  while ((m = numRe.exec(lower)) !== null) {
    const a = parseInt(m[1] ?? m[4], 10), b = parseInt(m[2] ?? m[5], 10);
    const yRaw = m[3] ?? m[6];
    if (a >= 1 && a <= 12 && b >= 1 && b <= 31) {
      let year = yRaw ? parseInt(yRaw.length === 2 ? '20' + yRaw : yRaw, 10) : ref.getFullYear();
      let d = new Date(year, a - 1, b, 12);
      if (!yRaw && d < addDays(ref, -1)) d = new Date(year + 1, a - 1, b, 12);
      push(toISO(d), m.index, m[0].length, m[0], 0.8, 'calendar');
    }
  }

  // "this weekend" / "the weekend" → the coming Saturday.
  const wkndRe = WEEKEND_RE;
  wkndRe.lastIndex = 0;
  while ((m = wkndRe.exec(lower)) !== null) {
    const sat = nextWeekday(ref, 6, { allowSame: true });
    push(toISO(sat), m.index, m[0].length, m[0], 0.6);
  }

  // "end of (the) month"
  const eomRe = EOM_RE;
  eomRe.lastIndex = 0;
  while ((m = eomRe.exec(lower)) !== null) {
    const eom = new Date(ref.getFullYear(), ref.getMonth() + 1, 0, 12);
    push(toISO(eom), m.index, m[0].length, m[0], 0.55);
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────
// Three passes that all exist for ONE reason: a MISSED parse costs a tap, a
// WRONG parse rolls a truck. Each of them can only ever remove or demote a
// read — none can invent one — and each closes a case where the parser was
// handing the dispatcher a confident answer to a question nobody asked.
// ─────────────────────────────────────────────────────────────────────

// Blank quoted text to spaces, preserving length so every char offset this
// module reports still indexes the ORIGINAL string (see QUOTED_LINE_RE).
function blankQuoted(s) {
  let out = s;
  const cut = QUOTE_CUT_RE.exec(out);
  if (cut) out = out.slice(0, cut.index) + out.slice(cut.index).replace(/[^\n]/g, ' ');
  return out.replace(QUOTED_LINE_RE, mm => ' '.repeat(mm.length));
}

// Drop dates the customer is REFUSING. "any day but friday" was offering
// Friday; "not tomorrow, the day after" was offering tomorrow at 0.95.
function dropNegatedDates(dates, lower) {
  return dates.filter(d => {
    const before = lower.slice(Math.max(0, d.index - NEG_BEFORE_WINDOW), d.index);
    if (NEG_BEFORE_RE.test(before)) return false;
    const after = lower.slice(d.index + d.length, d.index + d.length + NEG_AFTER_WINDOW);
    if (NEG_AFTER_RE.test(after)) return false;
    return true;
  });
}

// A weekday sitting directly against a calendar date is ONE date said twice,
// and the two halves are not equally trustworthy.
//
// They AGREE ("monday the 20th", and the 20th is a Monday): the customer fully
// specified the day, so the calendar date wins outright and the weekday span is
// the same phrase counted twice. This is not a tidy-up — the bare weekday
// resolves to the NEXT Monday, so "monday the 20th" was answering the 13th, a
// full week early, at 0.9.
//
// They DISAGREE ("thursday the 15th", where the 15th is a Wednesday): the
// customer made a mistake, and there is no way to know which half of it they
// meant. The parser was answering Thursday the 9th — neither the weekday nor
// the number, six days out, stated as fact. Both readings drop below the
// confidence floor so no chip is minted and nothing pre-fills, and `ambiguous`
// carries the reason out so a surface can say WHY it is asking.
//
// Adjacency is required, and a conjunction between them cancels the whole test:
// "thursday or the 20th" is two options a customer is offering, not one date
// they got wrong.
const CONFLICT_GAP = 12;
const CONJUNCTION_RE = /[,;]|\b(?:or|and)\b/;
function reconcileDayVsDate(dates, lower) {
  let ambiguous = null;
  const dropped = new Set();
  for (const w of dates) {
    if (w.kind !== 'weekday' || dropped.has(w)) continue;
    for (const c of dates) {
      if (c.kind !== 'calendar' || dropped.has(c)) continue;
      const [a, b] = w.index < c.index ? [w, c] : [c, w];
      const gap = lower.slice(a.index + a.length, b.index);
      if (gap.length > CONFLICT_GAP || CONJUNCTION_RE.test(gap)) continue;
      const agree = new Date(w.dateISO + 'T12:00:00').getDay()
                 === new Date(c.dateISO + 'T12:00:00').getDay();
      if (agree) {
        c.confidence = Math.max(c.confidence, 0.95);
        dropped.add(w);
        break;
      }
      w.confidence = Math.min(w.confidence, 0.3);
      c.confidence = Math.min(c.confidence, 0.3);
      ambiguous = 'weekday-date mismatch';
    }
  }
  return { dates: dates.filter(d => !dropped.has(d)), ambiguous };
}

// ─────────────────────────────────────────────────────────────────────
// Intent
// ─────────────────────────────────────────────────────────────────────
const INTENTS = [
  // Order matters: first match wins. Damage sits ABOVE everything — a broken
  // window or scratched frame is the single most urgent thing an operator can
  // hear, and it must never be swallowed by a co-occurring "cancel"/"unhappy".
  // Reschedule outranks book ("can we rebook" is a reschedule); cancel outranks
  // book. Complaint sits high — an unhappy customer is time-sensitive. Praise
  // sits LAST — it only fires when nothing actionable did, so it can never
  // steal a real request, but a thrilled customer is a review goldmine.
  //
  // Damage is anchored two ways to dodge "our furnace broke, reschedule?":
  //   (a) a subject (you / your crew / someone) shortly before a break-verb, or
  //   (b) a break-verb shortly before a property object (window/screen/glass…).
  { intent: 'damage',     re: /\b((?:you|your (?:crew|guys|team|worker|cleaners?)|the (?:crew|guys|team|cleaner|cleaners?)|someone|somebody)[^.!?]{0,24}(?:broke|cracked|scratch\w*|damag\w*|chipp?ed|shattered|dented|knocked (?:over|off))|(?:broke|cracked|scratched|damaged|chipp?ed|shattered|dented)[^.!?]{0,16}(?:window|screen|glass|pane|frame|sill|door|siding|gutter|light|fixture|planter|railing|blind)|(?:broken|cracked|scratched|damaged|chipp?ed|shattered) (?:window|screen|glass|pane|frame|sill))\b/ },
  // Cancel's vocabulary was a third of what customers actually send. "we wont
  // need you thursday" carried no cancel word at all, fell through to null, and
  // — because it still names a day — minted a `book · Thu` chip: the inbox told
  // the dispatcher to BOOK the exact job the customer had just called off.
  // The `need` alternatives are object-anchored, and the object list is a
  // SERVICE list rather than a bare article. An early draft accepted "need
  // the …" and promptly read "we dont need the tall ladder" — an equipment
  // note — as a cancelled job. Naming the nouns is what separates "we dont
  // need the lot done today" (a cancellation) from "you dont need to bring
  // the ladder" and "we dont need the tall ladder" (crew instructions).
  { intent: 'cancel',     re: /\b(cancel|don'?t come|do not come|not (?:gonna|going to) work out|call it off|skip (?:this|us)|(?:won'?t|wont|will not|do not|don'?t|doesn'?t|no longer) need (?:you|ya|yous|us|it|service|to come|to clean|to plow|the (?:lot|walk\w*|sidewalks?|drive\w*|clean\w*|service|visit|job|appointment|windows?|gutters?|plow\w*|salt\w*))|no need to (?:come|clean|plow|salt|do)|don'?t bother|do not bother)\b/ },
  { intent: 'complaint',  re: /\b(streak\w*|smear\w*|(?:missed|skipped|forgot) (?:a|an|some|the|my|our|one|couple)|(?:still|left)[^.!?,]{0,14}(?:dirty|streaky|streaks|spots?|marks?|smudg\w*|grimy|filthy)|re-?do\b|not (?:happy|satisfied|impressed)|unhappy|disappointed|dissatisf\w*|poor job|bad job|sloppy|terrible job|unacceptable|come back (?:and|to)|wasn'?t (?:clean|done|great|good)|refund|complain\w*)\b/ },
  // ETA — the day-of "where are you" read. Sits above reschedule because a
  // customer standing at their window needs an answer NOW. Deliberately does
  // NOT claim "are you still coming" (that's confirm's — the reply differs:
  // confirm reassures the booking, eta states a clock time).
  { intent: 'eta',        re: /\b(what time (?:will|are|do) (?:you|they|the (?:crew|guys))|when (?:will|do|are) (?:you|they|the (?:crew|guys)) (?:arriv\w*|get here|be here|show|coming)|how far (?:away|out)|on (?:your|the) way\b|eta\b|how long (?:until|till|before))\b/ },
  // The "that day is out" family. A customer rejecting a proposed day IS asking
  // for a different one, and reading it as nothing at all left the thread with
  // no chip while the date-drop above (correctly) removed the day they refused.
  // Deliberately DAY-ANCHORED — a bare "doesn't work" would fire on "the gate
  // code doesn't work", which is an access problem, not a scheduling one.
  { intent: 'reschedule', re: /\b(reschedul\w*|re-?book|rain ?check|push (?:it|us|to)|move (?:it|us|the appointment|to)|(?:can|could) we (?:do|move|change).{0,20}instead|another (?:day|time)|different (?:day|time)|any (?:day|time) but|(?:today|tonight|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|that day|that time|that|this) (?:doesn'?t|does not|do not|don'?t|wo ?n'?t|will not) work|(?:today|tonight|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday) is (?:no good|not good|bad)|can'?t do (?:today|tonight|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday))\b/ },
  { intent: 'confirm',    re: /\b(confirm\w*|yes\b|yep|yup|yeah|sounds good|(?<!time )works(?! for you)|perfect|see you\b|we'?ll be here|are you (?:still )?coming|still on\b|ok(?:ay)? (?:great|perfect|good|thanks)|👍)\b|^(?:ok|okay|sure)[.!\s]*$/ },
  // Referral before price — "my neighbour wants a quote" is a lead-gen gift,
  // more valuable to flag than the embedded price ask.
  { intent: 'referral',   re: /\b((?:neighbou?r|friend|buddy|co-?worker|colleague|mom|dad|mother|father|sister|brother|parents?|aunt|uncle|cousin)\b[^.!?]{0,30}\b(?:wants?|needs?|looking|interested|asked|too|also)|recommend(?:ed|ing)? you|gave (?:[a-z]+ )?your (?:number|info|name|details)|referred (?:by |you |me |us )?|passed (?:along |on )?your (?:number|info|name))\b/ },
  { intent: 'payment',    re: /\b(e-?transfer|etransfer|interac|(?:sent|send|sending) (?:you |the |your |over )*(?:the )?(?:payment|money|e-?transfer|funds)|paid (?:the |your |you |my |it )*(?:invoice|bill|balance|already|now)|how (?:do|can|should) (?:i|we) pay|pay(?:ment)? (?:link|method)|resend (?:the )?invoice|send (?:me |us |over )*(?:the |an |my )?invoice)\b/ },
  // RECURRING — the standing-plan read, and it has to sit ABOVE book because
  // book owns the bare word `schedul\w*`: "can we get on a regular schedule"
  // is not a request for one Thursday, it is a request for every Thursday
  // forever, and the app has a whole recurring engine that answers it. Booking
  // it as a single job throws away the most valuable thing a window cleaner
  // can hear. Every alternative is cadence-anchored — a bare "monthly" or
  // "yearly" is NOT enough on its own (it lands in "the monthly invoice"), so
  // those two only count next to a service noun or a service verb, and the
  // bare cadence adverbs carry a book-keeping veto so "we pay quarterly taxes"
  // is not read as a standing plan.
  //
  // It stays BELOW confirm and referral, and that costs something knowingly:
  // "twice a year works for us" reads as confirm, and "my neighbour wants to
  // get on a regular schedule" reads as referral. Both are the right call —
  // a yes and a new lead are each worth more than a cadence hint that will
  // still be sitting in the thread when Sam replies — and both are pinned by
  // guard cases in the suite so a later widening cannot quietly take them.
  { intent: 'recurring',  re: /\b(every (?:other )?(?:month|week|year|spring|fall|autumn|season|\d{1,2} (?:months?|weeks?|years?))|each (?:spring|fall|year|season|month)|(?:twice|two|three|four) times a year|(?:\d{1,2}|a few|a couple(?: of)?)\s*(?:-|to|or)?\s*(?:\d{1,2} )?times a year|twice (?:a year|yearly|annually)|(?:bi-?monthly|bi-?annual\w*|semi-?annual\w*|quarterly)(?!\s+(?:tax\w*|invoic\w*|bill\w*|payment\w*|report\w*|statement\w*|fee\w*|remittance\w*))|spring and fall|fall and spring|spring & fall|spring\/fall|(?:monthly|yearly|annual|seasonal|quarterly) (?:clean\w*|service|visits?|basis|plan|schedule|rotation)|(?:done|come out|clean\w*|serviced?|visit) (?:it |them |us |me )?(?:monthly|yearly|annually|quarterly|seasonally)|(?:regular|recurring|standing|ongoing|maintenance|repeat) (?:schedule|basis|cleaning|clean|service|customer|client|plan|rotation|visits?|thing)|on a (?:regular|recurring|standing) (?:schedule|basis|rotation)|(?:sign|set) (?:us|me) up for (?:a |the |your )?(?:regular|recurring|standing|schedule|plan|season)|put (?:us|me) on (?:the |a |your )?(?:regular|recurring|schedule|list|rotation|plan)|keep (?:us|me) on (?:the |a |your )?(?:schedule|list|rotation)|same (?:as|time as|thing as) last (?:year|spring|fall|time|season|storm|snowfall|snow|winter|visit|week|month|clean\w*))\b/ },
  // BOOK, with the snow trade folded in. Everything added here is either a
  // REQUEST frame ("can you plow…", "we need the lot plowed") or a statement of
  // work needed ("just needs salt") — never a capability question, because
  // "do you plow driveways" belongs to `service` two ranks below and book,
  // ranking first, would otherwise swallow every pre-sales snow enquiry.
  //
  // `taking/accepting … accounts|clients|customers` is here and not in service
  // on purpose: for a business that just bought the machine and is launching
  // the line, "are you taking new accounts" is the single most valuable text in
  // the inbox, and it is a request to be onboarded, not a question about scope.
  { intent: 'book',       re: /\b(book\w*|schedul\w*|set (?:me|us) up|(?:can|could|will|would) (?:you|u|ya|yous)(?: guys| folks)? (?:come|do|make|handle|plow|plough|salt|sand|shovel|clear|scrape)|come (?:by|out|over|at|today|tomorrow)|swing by|pop (?:by|over)|available|availability|free (?:on|this|next|to)|fit (?:me|us) in|get (?:me|us) in|appointment|slot|when can you|what time works|when works|any time|earliest|(?:plow|plough|salt|sand|shovel|scrape) (?:us|me)\b|need(?:s|ed)? (?:the |our |my |it |them |us )?(?:lot|walk|walkways?|sidewalks?|drive|driveways?|entrance|steps|it) (?:plowed|ploughed|salted|sanded|shovell?ed|cleared|scraped|done)|needs? (?:salt\w*|sand\w*|plow\w*|shovel\w*|clearing|scraping)|get (?:the|our|my) (?:lot|walk|walkways?|sidewalks?|drive|driveways?|entrance)|(?:send|get) (?:someone|somebody|a truck|the truck|a guy|a crew)|(?:taking|accepting) (?:on )?[^.!?]{0,14}(?:accounts?|clients?|customers?))\b/ },
  { intent: 'price',      re: /\b(how much|price|pricing|cost|quote|estimate|ballpark|charge)\b/ },
  // SERVICE — "do you guys do gutters?" / "do you service Wasaga?". The
  // pre-sales question that is NOT yet a price ask and NOT yet a booking, and
  // that today falls through to null and shows no chip at all.
  //
  // Ranked BELOW price and book on purpose, because both of those are further
  // down the same funnel: "do you do eaves, and how much?" is a price ask, and
  // "can you do the gutters thursday" is a booking. Only the bare capability
  // question — nothing about money, nothing about a day — lands here.
  //
  // Deliberately NOT `do you have…`: "do you have any openings" is a booking
  // question wearing the same first three words. The verb list is capability
  // verbs only, and "can you do…" is left to book.
  { intent: 'service',    re: /\b(do (?:you|ya|yous|u)(?: guys| folks| people| all)?\s+(?:also |still |ever |even )?(?:do|clean|wash|handle|offer|service|cover|take care of|work on|plow|plough|salt|sand|shovel|clear)\b|(?:are|is|r) (?:you|u|yous|ya) able to (?:do|clean|reach|handle|plow|salt)|would (?:you|u) be able to (?:do|clean|reach|handle|plow|salt)|is (?:that|this|it) something (?:you|u|yous|you guys) (?:do|offer|handle))\b/ },
  // Praise LAST — work-quality compliments only. 'perfect' is deliberately left
  // out (it belongs to confirm: "perfect, see you then"); complaint's "not
  // impressed/happy" outranks the bare "impressed"/"happy" here, so a negated
  // compliment still reads as a complaint. Fires the review-request draft.
  { intent: 'praise',     re: /\b(look(?:s|ed|in['g]?)? (?:great|amazing|fantastic|wonderful|incredible|awesome|spotless|brand[- ]?new|so much better|so good|so clean|beautiful)|(?:amazing|great|fantastic|wonderful|excellent|awesome|incredible|beautiful|superb|outstanding|terrific) (?:job|work|service)|(?:so|really|super|absolutely) (?:clean|shiny|clear)|spotless|sparkl(?:ing|ed|y)|(?:very |really |so |quite )?impressed|best (?:they|it|these)(?:'?ve| have| had|'?s)? (?:ever )?(?:looked|been)|love (?:it|them|how (?:clean|they))|thrilled|nailed it|10\/10|(?:five|5)[- ]stars?|couldn'?t be happier|happy with (?:the|your|our) (?:job|work|service|result|clean))\b/ }
];

// Global twins of INTENTS, used ONLY by the secondary-intent scan. The primary
// read stays the exact non-global first-match above (byte-identical contract).
// These exist because a secondary must be able to look PAST a span the primary
// — or an earlier secondary — already claimed: "re-book" matches reschedule
// AND book on the same seven characters, and that is one ask, not two, while
// "cancel friday, book us next week" carries two genuinely distinct asks.
// lastIndex is reset before every scan; a scan either runs to exhaustion or
// breaks right after consuming a hit, so no cursor leaks between parses.
const INTENTS_MULTI = INTENTS.map(it => ({ intent: it.intent, re: new RegExp(it.re.source, 'g') }));

// ── ONE CLAUSE CARRIES ONE ASK ───────────────────────────────────────────
// The span-overlap guard alone is not enough, and the gap it leaves is the
// single biggest source of phantom second intents: the OBJECT of the primary
// ask is itself intent vocabulary. "cancel our appointment" carries book's
// word `appointment`; "we need to reschedule our appointment" carries it too;
// "cancel the recurring cleaning" carries recurring's whole phrase; "my sister
// wants a quote" carries price's `quote`. None of those spans overlap the
// primary's, so overlap lets all four through as a second ask — and every one
// of them is one ask wearing two vocabularies.
//
// So a secondary must land in a clause NOTHING has claimed yet. A customer
// making two requests punctuates or conjoins them ("cancel friday, book us
// next week"); a customer making one request names its object in the same
// breath. This is a tightening, never a loosening: it can only ever drop a
// secondary, and it cannot touch the primary read at all.
//
// The cost is knowingly taken: "book me thursday how much" — two asks welded
// into one clause with no punctuation — reports only `book`. A missed
// secondary is a chip that doesn't appear; a false secondary is a chip that
// lies. The first is cheap and the second is not.
const CLAUSE_BREAK_RE = /[.!?;,\n]+|\s+(?:and|but|also|then|plus|however|though|although|while|so|or)\s+/g;

function clauseStarts(lower) {
  const out = [];
  CLAUSE_BREAK_RE.lastIndex = 0;
  let m;
  while ((m = CLAUSE_BREAK_RE.exec(lower)) !== null) {
    out.push(m.index + m[0].length);
    if (m.index === CLAUSE_BREAK_RE.lastIndex) CLAUSE_BREAK_RE.lastIndex++; // zero-width guard
  }
  return out;
}

// Which clause a char offset falls in. Offsets are the match START, so a
// pattern that legitimately spans a break ("you, uh, broke a pane") is filed
// under the clause it began in rather than being split in half.
function clauseOf(starts, idx) {
  let n = 0;
  for (const s of starts) { if (s <= idx) n++; else break; }
  return n;
}

// ── Funnel siblings ──────────────────────────────────────────────────────
// One more suppression, and it is the same judgement INTENTS already documents
// in prose: service is ranked below price and book *because both are further
// down the same funnel*. "do you do gutters, how much?" is a price ask; a
// second `service` chip riding alongside it restates the first and tells the
// dispatcher nothing new. The relation is one-directional — price and book
// both outrank service, so service can never be the primary here — and it is
// deliberately the ONLY pair listed. recurring+service ("do you do gutters?
// and can we get on a regular schedule") stays two asks, because a capability
// question and a standing-plan request are answered differently.
const SECONDARY_VETO = { price: ['service'], book: ['service'] };

// Urgency — a same-day / drop-everything signal that rides ALONGSIDE any
// intent (an urgent reschedule is still a reschedule, just louder).
const URGENT_RE = /\b(asap|a\.?s\.?a\.?p\.?|urgent(?:ly)?|emergency|right away|right now|as soon as (?:possible|you can)|need (?:it|this|you|to get)[^.!?]{0,16}(?:today|now|asap|right away)|today if (?:possible|you can)|before (?:the )?(?:weekend|end of day)|by (?:end of day|eod|tonight))\b/;

// Entity extraction — structured facts a dispatcher wants surfaced without
// reading the whole thread: how to get in (access), what to watch for (pets),
// and extra work being mentioned (add-on services). Pure string scrape; these
// never affect date/time/intent, they just enrich the read.
const PET_RE   = /\b(dogs?|puppy|puppies|cats?|kittens?|beware of (?:the )?dog|pet[s]?\b)\b/g;
// Time-window constraints — "after 2pm", "before noon", "between 9 and 11".
// Scraped verbatim so the dispatcher (and the booking suggestion UI) can see
// the customer's availability window without re-reading the thread.
const WINDOW_RE = /\b((?:only |anytime )?(?:after|before|past|until|till|no (?:earlier|later) than) (?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?|noon|lunch|work|school)|between \d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)? and \d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)\b/g;
// Add-ons carry the snow line too: what surface, and what treatment. `parking
// lot` is spelled out rather than bare `lot` ("thanks a lot"), and `walkway`/
// `sidewalk` are spelled out rather than bare `walk` ("we walk the dog").
const ADDON_RE = /\b(gutters?|eaves?(?:trough)?|soffit|fascia|screens?|skylights?|solar panels?|siding|pressure wash\w*|deck|driveways?|snow|plow\w*|plough\w*|salt\w*|sand(?:ing)?|shovel\w*|scrap(?:e|ing)|ice|walkways?|sidewalks?|parking lot|loading dock|entrance|steps)\b/g;
const ACCESS_RE = /\b(gate code(?: is)?\s*\d{2,6}|code(?: is)?\s*\d{3,6}|key(?: is)?\s*(?:under|in|beneath|behind|with)[^.!?,]{0,26}|(?:side|back|front|garage|basement) (?:door|gate|entrance)|buzz(?:er)?\s*(?:code\s*)?\d{1,6}|lock ?box[^.!?,]{0,18}|park (?:in|on|out|around)[^.!?,]{0,22}|leave (?:the )?(?:gate|door)[^.!?,]{0,18})\b/g;

// ── Presence — "we won't be home", "nobody's here Thursday", "gate'll be open"
// This is the single most common thing a crew gets blindsided by, and it is
// NOT the same fact as `access`. Access is DURABLE ("the key is under the mat",
// "come to the side door") — it is true on every future visit and ThreadIntel
// offers to write it onto the client's permanent profile. Presence is
// EPHEMERAL: "we won't be home Thursday" is true for one job and pollutes the
// profile forever if it is saved. Hence its own key, deliberately excluded
// from ThreadIntel's Save-to-profile payload.
const PRESENCE_RE = /\b((?:we|i)\s*(?:'?ll|will|'?re|are|'?m|am)?\s*(?:won'?t|wont|will not|are not|aren'?t|am not|'?m not|not)\s*(?:going to |gonna )?(?:be\s+)?(?:home|here|there|around)|(?:no ?one|nobody)\s*(?:is |will be |'?ll be )?(?:home|here|there|around)|(?:we|i)\s*(?:'?ll|will)\s*be\s*(?:at work|out|away|gone|home|here|around)|out of town|(?:we|i)\s*(?:am|'?m|are|'?re)\s+(?:home|here)\b|(?:someone|somebody|my (?:wife|husband|son|daughter|mom|dad|mother|father|tenant|renter))\s+(?:will be|'?ll be|is|should be)\s+(?:home|here|there|around)|(?:the )?(?:back |side |front )?(?:door|gate|garage)\s+(?:will be|'?ll be|is)\s+(?:open|unlocked)|(?:i'?ll|we'?ll) leave (?:it|the (?:back |side |front )?(?:gate|door))\s+(?:open|unlocked))\b/g;

// ── Address / postal code — the answer to "send me your address".
// Suffix-anchored: a number, one to three name words, then a real street type.
// The name words carry a stop-word veto so money and counts can't wear the
// shape of an address — "$250 for the whole way" dies on "for", "we're 2 min up
// the road" dies on "up". Deliberately an ENTITY and never an intent: an
// address is a fact the customer volunteered, not a request, and the suite's
// `address number not date` trap pins that a bare address must still read as
// no-intent. Canadian postal codes ride the second alternative.
const STREET_SUFFIX = 'street|st|road|rd|avenue|ave|drive|dr|lane|ln|court|ct|crescent|cres|boulevard|blvd|way|place|pl|trail|trl|terrace|terr|circle|cir|square|sq|highway|hwy|route|concession|sideroad|parkway|pkwy|heights|hts|ridge|close|gardens|gdns|bay|grove|row';
// Two vetoes in one list. The first half is ordinary English glue ("$250 for
// the whole way", "we're 2 min up the road"). The second half is this trade's
// own vocabulary — a window cleaner's inbox is wall-to-wall "20 windows",
// "2 storey", "3 dogs", "5 houses down", and every one of those can otherwise
// wear the shape of a civic number followed by a street name.
const ADDRESS_STOPWORDS = 'the|a|an|of|for|and|or|to|is|it|we|i|my|our|your|his|her|their|on|in|at|be|do|did|all|so|but|if|as|by|no|not|too|out|up|down|per|was|were|are|has|have|more|less|each|from|about|around|just|only'
  + '|windows?|panes?|screens?|storeys?|stor(?:y|ies)|floors?|doors?|houses?|units?|dogs?|cats?|pets?|kids?|min(?:s|utes?)?|hours?|days?|weeks?|bucks|dollars?|people|guys';
const ADDRESS_RE = new RegExp(
  '\\b\\d{1,6}[a-z]?(?:\\s*-\\s*\\d{1,6}[a-z]?)?\\s+'
  + '(?:(?!(?:' + ADDRESS_STOPWORDS + ')\\b)[a-z][a-z\'\\-]{1,16}\\s+){1,3}'
  + '(?:' + STREET_SUFFIX + ')\\b'
  + '(?:\\s+(?:north|south|east|west|ne|nw|se|sw)\\b)?'
  + '|\\b[a-z]\\d[a-z]\\s?\\d[a-z]\\d\\b',
  'g');

function uniqScrape(re, text) {
  const out = [];
  const seen = new Set();
  let m;
  re.lastIndex = 0;
  while ((m = re.exec(text)) !== null) {
    const v = m[0].trim().replace(/\s+/g, ' ');
    const k = v.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(v); }
    if (m.index === re.lastIndex) re.lastIndex++; // guard zero-width
  }
  return out;
}

// Takes the already-lowercased text (see findTimes).
function extractEntities(lower) {
  return {
    access: uniqScrape(ACCESS_RE, lower),
    pets:   uniqScrape(PET_RE, lower),
    addOns: uniqScrape(ADDON_RE, lower),
    windows: uniqScrape(WINDOW_RE, lower),
    // Additive keys — a caller that only knows the first four is unaffected.
    presence: uniqScrape(PRESENCE_RE, lower),
    address:  uniqScrape(ADDRESS_RE, lower)
  };
}

export function parseMessage(text, atMs = Date.now()) {
  const src = String(text || '');
  if (!src.trim()) return { candidates: [], intent: null, intentSource: null, secondaryIntents: [], ambiguous: null };
  const ref = new Date(atMs);
  ref.setHours(12, 0, 0, 0); // date math at noon — DST-proof
  // The REAL local hour of the message. `ref` is pinned to noon for DST-proof
  // date math and cannot answer "was this sent at five in the morning", which
  // is the whole question a nocturnal trade turns on. See resolveTime.
  const refHour = new Date(atMs).getHours();

  // ONE lowercase pass for the whole parse. findDates, findTimes,
  // extractEntities and the intent matcher each used to run their own
  // src.toLowerCase() — four full copies of every message body. toLowerCase
  // preserves length, so the char offsets the scanners report still index the
  // original `src` exactly as before.
  //
  // blankQuoted preserves length for the same reason: quoted text is replaced
  // char-for-char with spaces rather than removed, so nothing downstream — the
  // scanners, the clause splitter, highlightSegments in the UI — sees a shifted
  // offset. Everything below this line reads only what the CUSTOMER wrote.
  const lower = blankQuoted(src).toLowerCase();

  const rawDates = findDates(lower, ref);
  const reconciled = reconcileDayVsDate(dropNegatedDates(rawDates, lower), lower);
  const dates = reconciled.dates;
  const ambiguous = reconciled.ambiguous;
  const times = findTimes(lower, refHour);

  // Pair each date with the nearest time mention within 40 chars (either
  // side) — "thursday at 9" pairs; "9am works, or friday?" pairs 9am→friday
  // only if nothing closer.
  const usedTimes = new Set();
  const candidates = dates.map(d => {
    let bestT = null, bestDist = Infinity;
    for (const t of times) {
      const dist = Math.abs(t.index - d.index);
      if (dist < bestDist && dist <= 40) { bestDist = dist; bestT = t; }
    }
    if (bestT) usedTimes.add(bestT);
    const conf = Math.min(0.98, d.confidence + (bestT ? (bestT.strong ? 0.08 : 0.03) : 0));
    return {
      dateISO: d.dateISO,
      time: bestT ? bestT.time : null,
      label: fmtLabel(d.dateISO, bestT ? bestT.time : null),
      confidence: Math.round(conf * 100) / 100,
      index: d.index,
      length: d.length,
      // The paired time's own span — highlighting covers BOTH phrases.
      timeIndex: bestT ? bestT.index : null,
      timeLength: bestT ? bestT.length : null,
      source: d.source + (bestT ? ' + ' + bestT.source : '')
    };
  });

  // A STRONG time with no date ("can you come at 9?") → assume soonest
  // sensible day: today if before 5pm at ref, else tomorrow.
  for (const t of times) {
    if (usedTimes.has(t) || !t.strong) continue;
    const hour = parseInt(t.time.split(':')[0], 10);
    const refReal = new Date(atMs);
    const day = (refReal.getHours() >= 17 || hour < refReal.getHours()) ? addDays(ref, 1) : ref;
    candidates.push({
      dateISO: toISO(day),
      time: t.time,
      label: fmtLabel(toISO(day), t.time),
      confidence: 0.5,
      index: t.index,
      length: t.length,
      source: t.source
    });
  }

  // Dedupe (same date+time keeps highest confidence), sort by confidence.
  const seen = new Map();
  for (const c of candidates) {
    const k = c.dateISO + '|' + (c.time || '');
    if (!seen.has(k) || seen.get(k).confidence < c.confidence) seen.set(k, c);
  }
  const finalCandidates = [...seen.values()].sort((a, b) => b.confidence - a.confidence);

  // Intent — the primary keeps the exact first-match-wins contract (every
  // consumer and the whole legacy suite ride on it). The OTHER intents
  // genuinely present land in secondaryIntents: same priority order, deduped,
  // [] for single-intent messages. Conservative by construction — three gates,
  // every one of them a tightening:
  //   1. the SAME pattern bar as a primary (the identical regexes, zero
  //      loosening — INTENTS_MULTI is a global twin, not a looser twin),
  //   2. no span overlap with text an earlier intent already claimed, so
  //      "re-book" is never read as reschedule AND book,
  //   3. one clause, one ask (see CLAUSE_BREAK_RE) — the object of the primary
  //      ask can't moonlight as a second ask,
  // plus the single funnel-sibling veto. Praise sits last in the priority
  // order, so it can only ever be a secondary to a real ask, never demote one;
  // urgency stays a flag (URGENT_RE below), never an intent.
  let intent = null, intentSource = null;
  const secondaryIntents = [];
  const claimed = [];
  const claimedClauses = new Set();
  const starts = clauseStarts(lower);
  const overlapsClaimed = (s, e) => claimed.some(sp => s < sp[1] && e > sp[0]);
  for (let i = 0; i < INTENTS.length; i++) {
    if (!intent) {
      const m = lower.match(INTENTS[i].re);
      if (m) {
        intent = INTENTS[i].intent;
        intentSource = m[0].trim();
        claimed.push([m.index, m.index + m[0].length]);
        claimedClauses.add(clauseOf(starts, m.index));
      }
      continue;
    }
    // Secondary scan — only intents ranked BELOW the primary can get here
    // (anything above it already had its first-match chance and missed).
    if (SECONDARY_VETO[intent]?.includes(INTENTS[i].intent)) continue;
    const re = INTENTS_MULTI[i].re;
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(lower)) !== null) {
      if (m[0].length === 0) { re.lastIndex++; continue; } // zero-width guard
      const s = m.index, e = s + m[0].length;
      // Keep scanning rather than bailing: an intent's FIRST hit can be the
      // primary's object ("cancel our appointment, and book us next week"
      // hits `appointment` before `book`), and the real second ask is the
      // later one, sitting in a clause of its own.
      if (overlapsClaimed(s, e)) continue;
      const c = clauseOf(starts, s);
      if (claimedClauses.has(c)) continue;
      secondaryIntents.push(INTENTS[i].intent);
      claimed.push([s, e]);
      claimedClauses.add(c);
      break;
    }
  }
  // A date with no verb still implies booking interest on inbound texts —
  // leave intent null though; the UI treats candidates as the signal.

  // Urgency + entities ride alongside the intent (additive — legacy callers
  // that only read candidates/intent are unaffected).
  const urgent = URGENT_RE.test(lower);
  const entities = extractEntities(lower);

  // `ambiguous` is the "say why" half of extracting nothing. A demoted date
  // still appears in `candidates` so a surface can offer the reader a choice,
  // but it sits below the confidence floor so nothing pre-fills and no chip is
  // minted. Null on every clean parse — additive, no consumer needs a guard.
  return { candidates: finalCandidates, intent, intentSource, secondaryIntents, urgent, entities, ambiguous };
}

export function best(parsed) {
  return parsed?.candidates?.[0] || null;
}

// ─────────────────────────────────────────────────────────────────────
// draftReply — the brain doesn't just READ, it RESPONDS. Given the parsed
// read of a customer's inbound text + a little context, returns a ready-
// to-send SMS reply (or null when there's nothing worth auto-drafting).
// Human always reviews + presses send — this just fills the composer.
//   ctx = { firstName, jobDate?, jobTime?, hasUpcoming?, reviewUrl?,
//           campaignKeywords?, campaignOffers?, serviceAnswer? }
// reviewUrl (optional) is dropped into the praise reply so a thrilled
// customer gets a one-tap Google-review link.
// ─────────────────────────────────────────────────────────────────────
// A customer saying the money already went: "sent the e-transfer", "just paid",
// "it's done", "transferred it this morning". A promise ("I'll send it
// friday") is NOT a claim, and neither is a question ("did you get it?" still
// reads as a claim on purpose: they are telling us they sent it). Kept small
// and literal; a miss falls back to the how-to-pay reply, which is merely
// redundant, while a false hit would thank someone for money never sent.
const PAID_CLAIM_RE = /\b(?:(?:just|already|i(?:'ve| have)?|we(?:'ve| have)?)\s+)?(?:sent|paid|e-?transferred|transferred|etransfered)\b(?![^.!?]*\b(?:tomorrow|tonight|later|friday|monday|tuesday|wednesday|thursday|saturday|sunday|next week)\b)/i;
const PAID_PROMISE_RE = /\b(?:will|'ll|going to|gonna|can)\s+(?:send|pay|e-?transfer|transfer)\b/i;
export function claimsPaid(text) {
  const t = String(text || '');
  if (!t.trim() || PAID_PROMISE_RE.test(t)) return false;
  return PAID_CLAIM_RE.test(t);
}

export function draftReply(parsed, ctx = {}, atMs = Date.now()) {
  const name = (ctx.firstName || '').trim();
  const hi = name ? `Hi ${name}, ` : 'Hi, ';

  // ── CAMPAIGN ANSWERS COME FIRST ────────────────────────────────────────
  // When a blast asks "Reply SNOW, LIGHTS or BOTH", the answers arrive as
  // one-word texts that every other branch below reads as noise: "SNOW" has
  // no date, no intent and no sentiment, so the parser correctly finds
  // nothing and the composer stayed empty for the fifty most predictable
  // replies of the year.
  //
  // ctx.campaignKeywords is what THIS person actually answered, matched
  // against what the campaign asked for (campaigns.matchedKeywords). It is
  // passed in rather than re-derived here because only the caller knows which
  // campaign the message is a reply to.
  //
  // THE COPY IS DELIBERATELY NOT A CONFIRMATION. An interest check has not
  // promised the service — saying "you're booked in" would be a lie the
  // customer acts on. "On the list" plus the same week-ish timeline the blast
  // gave is the honest read, and it matches what they were already told.
  // A QUESTION BEATS A KEYWORD. "do you supply the lights or rent them" is a
  // real question that happens to contain LIGHTS; answering it with "got you
  // down for lights" ignores what the person actually asked. ctx.serviceAnswer
  // is a stored, owner-written answer (lib/serviceFacts.js) and it wins.
  if (ctx.serviceAnswer) {
    // The stored answer is written as its own sentence and starts with a
    // capital; after "Hi Dana, " that reads as a typo. Lowercase only the
    // first letter, and only when the second character is lowercase — so
    // "We supply" becomes "we supply" while "I'll" and proper nouns survive.
    const a = String(ctx.serviceAnswer);
    const joined = /^[A-Z][a-z]/.test(a) ? a[0].toLowerCase() + a.slice(1) : a;
    return `${hi}${joined}`;
  }

  const kws = Array.isArray(ctx.campaignKeywords) ? ctx.campaignKeywords.filter(Boolean) : [];
  if (kws.length) {
    // ALL-CAPS keywords ("SNOW") lowercase cleanly; anything the caller has
    // already written properly ("Christmas lights") is left exactly as given,
    // because lowercasing it produces "christmas".
    // "BOOK", "WASH", "YES" — a hand up. The reply used to read "I've got you
    // down for book. I'll come back with a price within the week", one
    // business's interest-check promise sent on every business's behalf. The
    // next step every keyword shares is the day.
    return `${hi}thanks for getting back to me! What day works best for you? I'll get you on the schedule.`;
  }
  // An AMBIGUOUS parse must not reach the composer as a date. This is the same
  // asymmetry the parse side is built around, and the reply is where it bites
  // hardest: "can you do thursday the 15th" (the 15th is a Wednesday) was
  // drafting "tomorrow works for us — want me to book it in?", which is a
  // confident answer to a question the parser had just declared unanswerable,
  // sitting in the send box under a human's thumb. Dropping the candidate here
  // falls through to the intent reply — "what day and time works best for
  // you?" — which is both honest and the question that resolves it.
  const cand = parsed?.ambiguous ? null : best(parsed);
  const when = cand ? whenPhrase(cand, atMs) : '';

  if (parsed.intent === 'confirm' && ctx.hasUpcoming) {
    const slot = ctx.jobDate ? whenPhrase({ dateISO: ctx.jobDate, time: ctx.jobTime }, atMs) : 'your appointment';
    return `${hi}perfect — you're all set for ${slot}. We'll text when we're on the way. Thanks!`;
  }
  if (parsed.intent === 'reschedule') {
    return cand
      ? `${hi}no problem — I can do ${when} instead. Want me to lock that in?`
      : `${hi}no problem at all. What day works better for you?`;
  }
  if (parsed.intent === 'cancel') {
    return `${hi}no worries, I'll take that off the schedule. Just reach out whenever you'd like to rebook — thanks!`;
  }
  if (parsed.intent === 'complaint') {
    return `${hi}I'm really sorry to hear that — that's not the standard we hold ourselves to. I'd like to make it right: we'll come back and re-do it at no charge. What day works to have us out?`;
  }
  if (parsed.intent === 'damage') {
    return `${hi}I'm so sorry — that should never happen and I want to make it right. We're fully insured. Could you text a quick photo? I'll arrange a repair or replacement right away.`;
  }
  if (parsed.intent === 'eta') {
    if (ctx.hasUpcoming && ctx.jobTime) {
      const slot = whenPhrase({ dateISO: ctx.jobDate, time: ctx.jobTime }, atMs);
      return `${hi}you're on the books for ${slot} — I'll text you the moment the crew is on the way!`;
    }
    return `${hi}let me check with the crew and get you an exact time — I'll text you right back.`;
  }
  if (parsed.intent === 'referral') {
    return `${hi}thank you so much for thinking of us — we really appreciate the referral! Send their name and number and I'll reach out, or have them text this line anytime.`;
  }
  if (parsed.intent === 'payment') {
    // "Just sent the e-transfer" is a payment that already happened. Answering
    // it with how-to-pay instructions and "want me to resend it?" told a
    // customer who had just paid that we hadn't noticed. ctx.body is the raw
    // text; without it we cannot tell a claim from a question, so the old
    // how-to-pay reply stays the fallback.
    if (claimsPaid(ctx.body)) {
      return `${hi}got it, thank you! I'll watch for it and send your receipt as soon as it lands.`;
    }
    // Only what every business can do: how to pay is on the invoice page.
    return `${hi}thank you! How to pay is right on the invoice — e-transfer details and all. Want me to resend it?`;
  }
  if (parsed.intent === 'praise') {
    const link = (ctx.reviewUrl || '').trim();
    return link
      ? `${hi}that honestly makes our day — thank you! If you have 30 seconds, a quick Google review would mean the world to us: ${link}`
      : `${hi}that honestly makes our day — thank you so much! If you ever have a spare 30 seconds, a quick Google review would mean the world to a small local business like ours. 🙏`;
  }
  if (parsed.intent === 'recurring') {
    return cand
      ? `${hi}love that — a standing schedule is the easiest way to do it, and regulars get first pick of dates. I'll put you on the rotation. Want to start with ${when}?`
      : `${hi}love that — a standing schedule is the easiest way to do it, and regulars get first pick of dates. Tell me how often you'd like us and I'll put you on the rotation.`;
  }
  if (parsed.intent === 'price') {
    return `${hi}happy to give you a price! Can you send your address and a photo or two? I'll get a quote right back to you.`;
  }
  // Service question. Never answers yes or no — the reply must not promise work
  // this business may not do (roof cleaning, chimneys, an address two towns
  // over). It asks for the two things that let Sam answer properly in one go.
  if (parsed.intent === 'service') {
    return `${hi}good question — send me your address and a photo or two and I'll confirm exactly what we can do there and get you a price.`;
  }
  if (cand) {
    // A date with no explicit verb — treat as a booking offer.
    return `${hi}${when} works for us — want me to book it in? Reply YES and you're set.`;
  }
  if (parsed.intent === 'book') {
    return `${hi}we'd love to get you booked. What day and time works best for you?`;
  }
  return null;
}

// "Thursday" / "Thursday at 9am" — friendly, no year. Anchors today/tomorrow
// on the SAME reference the parse used (atMs), not wall-clock now.
function whenPhrase(cand, atMs = Date.now()) {
  if (!cand?.dateISO) return '';
  const d = new Date(cand.dateISO + 'T12:00:00');
  const today = new Date(atMs); today.setHours(12, 0, 0, 0);
  const diff = Math.round((d - today) / 86400000);
  let day;
  if (diff === 0) day = 'today';
  else if (diff === 1) day = 'tomorrow';
  else day = d.toLocaleDateString('en-CA', { weekday: 'long' });
  if (!cand.time) return day;
  const [h, m] = cand.time.split(':').map(Number);
  const ampm = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${day} at ${h12}${m ? ':' + String(m).padStart(2, '0') : ''}${ampm}`;
}

// ─────────────────────────────────────────────────────────────────────
// Thread-level insight — parse a thread's last inbound preview into a
// tiny actionable chip for lists (inbox rows, campaign rosters, dashboard
// counts). Cached per thread+message so scrolling a 200-thread inbox
// costs zero re-parses.
// Returns null (nothing actionable) or:
//   { kind: 'book'|'reschedule'|'cancel'|'price'|'complaint'|'damage'
//          |'eta'|'referral'|'payment'|'recurring'|'service'|'praise',
//     label,           // chip text, e.g. 'Thu · 9am', 'damage', 'happy · review?'
//     cand,            // best date candidate or null
//     secondaryKinds,  // other asks genuinely present (same kind vocabulary,
//                      // priority order, deduped; never 'confirm', never the
//                      // primary kind again; [] for single-intent threads)
//     urgent?, hasNotes? }  // additive flags (see below)
//
// The two judgement calls it makes — how old is too old, and how confident is
// confident enough — resolve in this order:
//   1. an explicit `tuning` argument, when a caller passes one
//   2. the registered tuning source (see setInsightTuningSource below)
//   3. INSIGHT_DEFAULTS — the shipped values
// With no source registered and no argument (which is exactly how the node
// suite runs it) the behaviour is byte-identical to the hard-coded original.
// ─────────────────────────────────────────────────────────────────────
const _insightCache = new Map();

// ─── The two numbers threadInsight judges a thread by ────────────────────
// These were hard-coded literals. The automation control surface needs to be
// able to dial them, but this module MUST stay import-free: the suite
// (v2/scripts/smartParse.test.mjs) runs it under bare `node`, so a single
// import of settings.svelte.js — which reaches store.svelte.js → firebase →
// `$state` — turns a green suite into a ReferenceError before the first
// assertion.
//
// So this follows settings.svelte.js's own prescribed wiring, option (b): the
// pure helper never reaches for a setting, it is HANDED the numbers and ships
// the defaults itself. The resolver that reads the owner's saved override
// lives in AutomationSettings.svelte (`insightTuning()`) and arrives either as
// an explicit argument or through setInsightTuningSource (see below).
// With neither — which is exactly how the node suite runs — behaviour is
// byte-identical to the hard-coded original.
//
// DELIBERATELY NOT TUNABLE, and this is not an oversight: the parse-side
// constants (DAYPARTS' clock times, resolveTime's bare-hour 1–6→PM rule, the
// 40-char date↔time pairing window, the 3-letter-abbreviation anchoring). Each
// one is pinned by named cases in the suite, and each one changes what a
// customer's text is understood to MEAN. A settings screen may change what the
// app DOES with a read; it may not quietly change the read.
export const INSIGHT_DEFAULTS = Object.freeze({
  maxAgeDays: 14,      // older asks are history, not a work queue
  minConfidence: 0.5   // below this a date candidate is a guess, not a booking
});

/**
 * Fail-closed numeric gate, same contract as the settings coercers: a value
 * that is missing, the wrong type or out of range yields the shipped default.
 * Deliberately refuses strings — a bad Firestore value must never be able to
 * widen the recency gate by coercion.
 */
function tuned(v, min, max, fallback) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) return fallback;
  return v;
}

// ─── The wire ────────────────────────────────────────────────────────────
// Five surfaces read conversations — ThreadList, ThreadIntel, CampaignDrill,
// inboundNotifier, and the drills behind them — and every one of them calls
// `threadInsight(thread)` with no second argument. Threading a tuning object
// through all five by hand means five edits that can rot apart the moment a
// sixth surface is added, and the sixth surface silently runs on defaults.
//
// So the module accepts ONE registration instead: the app hands smartParse a
// READER, and every call site picks the owner's dials up for free.
//
//   import { setInsightTuningSource } from './comms/smartParse.js';
//   import { insightTuning } from './AutomationSettings.svelte';
//   setInsightTuningSource(insightTuning);      // once, at app level
//
// WHY A FUNCTION AND NOT A VALUE — this is the whole point, and getting it
// backwards silently breaks the settings screen. settings.svelte.js's wiring
// law (option "c") forbids a module-level mutable holding a VALUE that
// settings pushes in: a `$derived` has no dependency on a plain module
// variable, so the inbox would keep rendering yesterday's dial until something
// unrelated invalidated it. What is stored here is not a value, it is a
// reader — `insightTuning()` calls readDial → settingsDoc() → `store.settings`,
// which is `$state`. Because threadInsight INVOKES it inside the caller's
// `$derived`, that `$state` read is tracked by the caller, and moving the dial
// re-renders every chip on screen. This is settings.svelte.js option (a)
// reached through one indirection, not option (c).
//
// Registering is idempotent and clears the chip cache, so reads computed under
// the defaults before the source landed are recomputed under the owner's
// numbers rather than being served stale out of the map.
//
// Nothing here imports anything: the node suite loads this module bare, no
// source is ever registered there, and the defaults apply.
let _tuningSource = null;

/**
 * Register (or with `null`, unregister) the resolver threadInsight consults
 * when a caller passes no explicit tuning. Returns true when a reader is now
 * installed. Must be a function — a plain object would be a stale snapshot and
 * is rejected rather than quietly freezing the dials at boot values.
 */
export function setInsightTuningSource(fn) {
  _tuningSource = typeof fn === 'function' ? fn : null;
  _insightCache.clear();
  return _tuningSource !== null;
}

// Fail-open to the defaults: a resolver that throws (Firestore mid-flight, a
// settings doc shaped wrong) must degrade to shipped behaviour, never take the
// inbox down with it.
function resolveTuning(explicit) {
  if (explicit && typeof explicit === 'object') return explicit;
  if (!_tuningSource) return null;
  try {
    const t = _tuningSource();
    return t && typeof t === 'object' ? t : null;
  } catch {
    return null;
  }
}

// Today, resolved once per calendar day instead of once per call. threadInsight
// runs per thread per render (inbox rows, folder filters, dashboard counts), and
// it was building a Date + running toDateString()'s locale formatting for the
// cache key, then a SECOND Date for the ISO compare — twice per row, every pass,
// for two values that don't change all day. `_dayEndsMs` is the next local
// midnight, so the stamp refreshes exactly when the day turns over.
let _dayKey = '', _dayIso = '', _dayEndsMs = 0;
function refreshDayStamp(nowMs) {
  if (nowMs < _dayEndsMs) return;
  const d = new Date(nowMs);
  _dayKey = d.toDateString();
  _dayIso = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  _dayEndsMs = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

export function threadInsight(thread, tuning = null) {
  if (!thread || thread.lastMsgDirection !== 'in' || !thread.lastMsgPreview) return null;
  const t = resolveTuning(tuning);
  const maxAgeDays    = tuned(t?.maxAgeDays,    1, 365, INSIGHT_DEFAULTS.maxAgeDays);
  const minConfidence = tuned(t?.minConfidence, 0,   1, INSIGHT_DEFAULTS.minConfidence);
  const ms = thread.lastMsgAt?.toMillis?.() ?? 0;
  // Recency gate: a "can you come at 12:30" from five weeks ago is history.
  // (Found live on day one — a June text minted a past-date chip in July.)
  const now = Date.now();
  if (!ms || now - ms > maxAgeDays * 86400000) return null;
  refreshDayStamp(now);
  // The tuning is part of the cache identity. Without it, a chip computed
  // under a 14-day gate would keep being served after the gate moved to 30 —
  // the owner would change the dial and see nothing happen.
  const key = thread.id + '|' + ms + '|' + thread.lastMsgPreview.length + '|' + _dayKey
            + '|' + maxAgeDays + '|' + minConfidence;
  if (_insightCache.has(key)) return _insightCache.get(key);
  const p = parseMessage(thread.lastMsgPreview, ms);
  // Only FUTURE dates are bookable — resolved-to-the-past candidates drop.
  const todayIso = _dayIso;
  const cand = (p.candidates || []).find(c => c.confidence >= minConfidence && c.dateISO >= todayIso) || null;
  let out = null;
  if (p.intent === 'damage') {
    out = { kind: 'damage', label: 'damage', cand };
  } else if (p.intent === 'eta') {
    out = { kind: 'eta', label: 'asking when', cand: null };
  } else if (p.intent === 'complaint') {
    out = { kind: 'complaint', label: 'unhappy', cand };
  } else if (p.intent === 'reschedule' || p.intent === 'cancel') {
    out = { kind: p.intent, label: p.intent === 'cancel' ? 'wants to cancel' : 'wants to move it', cand };
  } else if (p.intent === 'referral') {
    out = { kind: 'referral', label: 'referral', cand };
  } else if (p.intent === 'payment') {
    out = { kind: 'payment', label: 'about payment', cand };
  } else if (p.intent === 'recurring') {
    // Checked BEFORE the bare-date branch below: "every spring, start friday"
    // is a standing plan that happens to name a start date, not a one-off.
    out = { kind: 'recurring', label: 'wants it regular', cand };
  } else if (p.intent === 'praise') {
    out = { kind: 'praise', label: 'happy customer', cand: null };
  } else if (cand) {
    out = { kind: 'book', label: cand.label, cand };
  } else if (p.intent === 'book') {
    out = { kind: 'book', label: 'wants a booking', cand: null };
  } else if (p.intent === 'price') {
    out = { kind: 'price', label: 'asking price', cand: null };
  } else if (p.intent === 'service') {
    // Sits with price, below the bare-date branch: a capability question that
    // also names a day is a booking lead, and the day is the actionable half.
    out = { kind: 'service', label: 'asking about work', cand: null };
  }
  // Urgency + entity counts ride along so a list chip can shout when needed.
  if (out) {
    // Secondary asks ride along the same additive way: `kind` stays exactly
    // the one the priority order chose (no consumer changes), secondaryKinds
    // lists the other intents genuinely present. Two filters keep the chip
    // vocabulary honest: 'confirm' is parse vocabulary with no chip branch
    // above, and a kind equal to the one already shown is noise (a
    // confirm-with-date thread mints a 'book' chip and must not also list
    // 'book' as secondary).
    out.secondaryKinds = (p.secondaryIntents || []).filter(k => k !== 'confirm' && k !== out.kind);
    if (p.urgent) out.urgent = true;
    // Presence counts as a note: "we won't be home Thursday" is exactly the
    // kind of thing that costs a crew a wasted drive. Address does NOT — it is
    // useful in the drill, but it is not something the crew has to be warned
    // about from an inbox row.
    const eCount = (p.entities?.access?.length || 0) + (p.entities?.pets?.length || 0)
                 + (p.entities?.presence?.length || 0);
    if (eCount > 0) out.hasNotes = true;
  }
  if (_insightCache.size > 500) _insightCache.clear();
  _insightCache.set(key, out);
  return out;
}

/**
 * The same read, for one EMAIL.
 *
 * The email hub built this wrapper inline and the notifier needed it too —
 * two copies of "shape an email like a thread" is exactly how the two lanes
 * start disagreeing about what a message means. So it lives here, beside the
 * function it wraps, and both callers get the identical object: same kinds,
 * same labels, same tone, same urgency flag, same recency gate.
 *
 * WHAT THE BRAIN READS. The subject carries as much intent as the body
 * ("Re: rescheduling Thursday"), so it leads. `mainBody` is the reply chain
 * stripped off — a quoted "Thursday at 9" from three weeks ago must never
 * mint a booking chip on today's email — and the caller that has already
 * split it passes it in. Without one, the snippet is what there is.
 *
 * @param {object} email     an /emails doc: { id, subject, snippet, bodyText, receivedAt }
 * @param {string} [mainBody] the message with the quoted chain removed
 * @returns the threadInsight object, or null
 */
export function emailInsight(email, mainBody = '') {
  if (!email || !email.receivedAt) return null;
  const body = mainBody || email.snippet || String(email.bodyText || '');
  const preview = ((email.subject || '') + '. ' + body.slice(0, 400)).trim();
  if (!preview || preview === '.') return null;
  return threadInsight({
    id: 'em:' + email.id,
    lastMsgDirection: 'in',
    lastMsgPreview: preview,
    lastMsgAt: { toMillis: () => email.receivedAt }
  });
}

// Split `text` into segments for in-bubble highlighting: [{ text, hit }]
// where hit=true spans are the scheduling phrases. Non-overlapping, sorted.
export function highlightSegments(text, parsed) {
  const src = String(text || '');
  const spans = (parsed?.candidates || [])
    .flatMap(c => [
      { start: c.index, end: c.index + c.length },
      ...(c.timeIndex != null ? [{ start: c.timeIndex, end: c.timeIndex + c.timeLength }] : [])
    ])
    .sort((a, b) => a.start - b.start)
    // merge overlaps
    .reduce((acc, s) => {
      const last = acc[acc.length - 1];
      if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
      else acc.push({ ...s });
      return acc;
    }, []);
  if (!spans.length) return [{ text: src, hit: false }];
  const out = [];
  let pos = 0;
  for (const s of spans) {
    if (s.start > pos) out.push({ text: src.slice(pos, s.start), hit: false });
    out.push({ text: src.slice(s.start, s.end), hit: true });
    pos = s.end;
  }
  if (pos < src.length) out.push({ text: src.slice(pos), hit: false });
  return out;
}
