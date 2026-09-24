// SMS ENCODING — what a text actually costs, and why.
//
// ═══════════════════════════════════════════════════════════════════════════
// THE BUG THIS MODULE EXISTS FOR
// ═══════════════════════════════════════════════════════════════════════════
// A carrier bills SMS by SEGMENT, not by message. A segment holds 160
// characters when the whole body fits the GSM 03.38 alphabet, and only 70 when
// it does not — because a single out-of-alphabet character forces the entire
// message to UCS-2 (UTF-16), where every character costs two bytes.
//
// The em dash — U+2014 — is in NEITHER the GSM basic table NOR its extension
// table. It is not a hyphen. It is not "close enough". One of them anywhere in
// a body more than doubles the price of that body, silently, on every send,
// forever. This product's operational templates were written in good
// typography and were therefore billing 2-3x.
//
// So: this module knows the two real tables, counts the way a carrier counts,
// names the offending characters, and transliterates the ones whose meaning
// survives an ASCII substitution.
//
// ═══════════════════════════════════════════════════════════════════════════
// LEAF. IMPORTS NOTHING.
// ═══════════════════════════════════════════════════════════════════════════
// It is imported by Svelte components AND by a plain-node test suite, so it
// must stay free of `$state`, of the store, of format.js — of everything. Keep
// it that way: the moment it needs an import, it stops being testable without
// a bundler.

// ─── GSM 03.38 basic table ──────────────────────────────────────────────────
// The 128 default-alphabet positions, written out in table order so the set is
// auditable against the spec by eye. 0x1B (ESC) is DELIBERATELY OMITTED: it is
// the extension prefix, not content — a literal ESC in a message body is not a
// character an operator typed, and treating it as "safe" would let a control
// code through the safety check.
const GSM7_BASIC_TABLE =
  '@£$¥èéùìòÇ\nØø\rÅå' +
  'Δ_ΦΓΛΩΠΨΣΘΞÆæßÉ' +
  ' !"#¤%&\'()*+,-./' +
  '0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNO' +
  'PQRSTUVWXYZÄÖÑÜ§' +
  '¿abcdefghijklmno' +
  'pqrstuvwxyzäöñüà';

// ─── GSM 03.38 extension table ──────────────────────────────────────────────
// Reachable only behind an ESC byte, so each of these costs TWO septets, not
// one. That is the detail every naive "does it match this regex" counter drops,
// and it is the difference between one segment and two on a 160-character body
// that happens to contain a euro sign.
const GSM7_EXTENDED_TABLE = '\f^{}\\[~]|€';

/** The 127 content characters of the GSM 03.38 default alphabet. 1 septet each. */
export const GSM7_BASIC = new Set(GSM7_BASIC_TABLE);
/** The 10 escape-table characters. 2 septets each. */
export const GSM7_EXTENDED = new Set(GSM7_EXTENDED_TABLE);

/** Segment capacities. Single messages get the full frame; concatenated ones
 *  give up 6 septets / 1 code unit per part to the UDH that reassembles them. */
export const GSM7_SINGLE = 160;
export const GSM7_MULTI  = 153;
export const UCS2_SINGLE = 70;
export const UCS2_MULTI  = 67;

// THE SERVER'S CEILING, mirrored. functions/index.js twilioSend rejects any
// body over 1600 characters with a bare "Body too long (max 1600 chars)" —
// which reaches the operator as "Send failed" and nothing else. Surfaces that
// compose long bodies (the day sheet) check against this BEFORE sending so the
// refusal, or the split, happens where it can be explained.
export const SERVER_BODY_LIMIT = 1600;

// ─── WHAT A SEGMENT ACTUALLY COSTS, IN CANADA ───────────────────────────────
// Twilio's published Canadian outbound price is USD $0.0083 a segment. That is
// NOT what a segment costs here. Canadian carriers levy a per-message
// pass-through fee on A2P traffic which Twilio bills straight through, and on
// Ontario mobile numbers that lands the ALL-IN price between CAD $0.016 and
// $0.018 a segment — roughly double the sticker.
//
// Quoting the sticker to an operator about to tap "Text all ready (9)" at rung
// two understates the bill by half. So every money figure this product shows
// about SMS is computed from the TOP of the measured band: a bill that comes in
// under the estimate is a good surprise, and the other direction is not.
export const SEGMENT_COST_CAD_LOW  = 0.016;
export const SEGMENT_COST_CAD      = 0.018;

/** All-in CAD for a segment count. Never the $0.0083 sticker. */
export function segmentCostCAD(segments) {
  const n = Math.max(0, Math.round(Number(segments) || 0));
  return n * SEGMENT_COST_CAD;
}

/**
 * The all-in cost as an operator should read it. Sub-cent totals say so rather
 * than rounding to "$0.00", which reads as free and is the one thing a price
 * must never imply.
 */
export function formatSegmentCost(segments) {
  const v = segmentCostCAD(segments);
  if (v <= 0) return '$0.00';
  return v < 0.01 ? 'under $0.01' : '$' + v.toFixed(2);
}

/**
 * The band as a sentence, for the one place that shows the RATE rather than a
 * total. Both edges are measured; the headline figure everywhere else is the
 * top of it, deliberately.
 */
export function segmentRateLine() {
  return '$' + SEGMENT_COST_CAD.toFixed(3) + ' a segment (measured band $' +
         SEGMENT_COST_CAD_LOW.toFixed(3) + '-$' + SEGMENT_COST_CAD.toFixed(3) + ')';
}

/**
 * WHAT A WHOLE BLAST COSTS, before anyone presses anything.
 *
 * One call so the composer, the plan builder and the test all read the same
 * arithmetic. Segments per person come from smsParts — the carrier's count,
 * including the escape table where one character costs two septets — and are
 * multiplied by heads. Never characters, never messages.
 *
 * @param {string} body       the composed message, unrendered
 * @param {number} recipients how many people it goes to
 * @returns {{segments:number, perPerson:number, recipients:number,
 *            low:number, high:number, label:string, lowLabel:string,
 *            encoding:string, unicode:boolean}}
 */
export function blastCost(body, recipients) {
  const heads = Math.max(0, Math.round(Number(recipients) || 0));
  const parts = smsParts(body);
  const segments = parts.segments * heads;
  return {
    segments,
    perPerson: parts.segments,
    recipients: heads,
    low: Math.round(segments * SEGMENT_COST_CAD_LOW * 1e6) / 1e6,
    high: segmentCostCAD(segments),
    label: formatSegmentCost(segments),
    lowLabel: (() => {
      const v = segments * SEGMENT_COST_CAD_LOW;
      if (v <= 0) return '$0.00';
      return v < 0.01 ? 'under $0.01' : '$' + v.toFixed(2);
    })(),
    encoding: parts.encoding,
    unicode: parts.encoding === 'UCS-2'
  };
}

// ─── SPLITTING A LONG BODY AT BLOCK BOUNDARIES ──────────────────────────────
//
// ═══ THE BUG THIS FUNCTION EXISTS FOR ═════════════════════════════════════
// twilioSend refuses any body over SERVER_BODY_LIMIT characters and answers
// with a bare "Body too long (max 1600 chars)". A MEASURED twelve-stop day
// sheet — real Collingwood / Thornbury / Wasaga addresses, real access notes —
// is 1,625 characters. So the crew text failed for EVERY crew member on exactly
// the days the crew most needs the sheet, and the operator was told "Send
// failed" and nothing else.
//
// SPLIT, DO NOT TRUNCATE, DO NOT REFUSE. Truncating loses a stop, which is a
// missed job. Refusing hands a twelve-stop Saturday crew nothing at all. So the
// body is cut into numbered parts at BLOCK boundaries — never inside one — and
// every part is individually under the ceiling.
//
// A block is an atomic unit of meaning the caller defines: for the day sheet it
// is one stop and its access-note line. This module knows nothing about stops;
// it knows that `blocks[i]` must not be broken.
//
// ═══ WHY THE BUDGET IS COMPUTED AND NOT A CONSTANT ════════════════════════
// Parts 2..m carry a "Day sheet 2 of 3 - Saturday, September 27" line that does
// not exist while the split is being planned, and the part count it names is
// not known until the planning is finished. A hardcoded headroom is therefore a
// guess, and a guess here ships a body the server refuses.
//
// The bound is real instead: every part holds at least one block, plus at most
// one extra part for an orphaned tail, so `blocks.length + 1` is a genuine
// ceiling on the part count — which makes the widest possible header string
// computable up front. Reserve exactly that.

const toLines = (v) => (Array.isArray(v) ? v.map((s) => String(s ?? '')) : []);

/**
 * @param {{head?: string[], blocks?: string[][], tail?: string[]}} sections
 * @param {{
 *   limit?: number,
 *   partHeader?: (n: number, total: number) => string,
 *   firstSuffix?: (total: number) => string
 * }} [options]
 * @returns {{
 *   ok: boolean,
 *   parts: string[],
 *   split: boolean,
 *   tooLongAt: number|null,   // index into `blocks` when one block cannot fit
 *   reason: ''|'block'|'tail'|'overflow'
 * }}
 *
 * When the whole body already fits, `parts` is the body UNCHANGED — byte for
 * byte what the caller composed, with no numbering added. That is what keeps a
 * four-stop day sending as exactly one message, exactly as it does today.
 */
export function planMessageParts(sections, options = {}) {
  const head   = toLines(sections?.head);
  const blocks = (Array.isArray(sections?.blocks) ? sections.blocks : []).map(toLines);
  const tail   = toLines(sections?.tail);

  const limit = Number.isFinite(options?.limit) && options.limit > 0
    ? Math.floor(options.limit)
    : SERVER_BODY_LIMIT;
  const partHeader  = typeof options?.partHeader  === 'function' ? options.partHeader  : null;
  const firstSuffix = typeof options?.firstSuffix === 'function' ? options.firstSuffix : null;

  const join = (lines) => lines.join('\n');
  const whole = join([...head, ...blocks.flat(), ...tail]);
  if (whole.length <= limit) {
    return { ok: true, parts: [whole], split: false, tooLongAt: null, reason: '' };
  }

  // The widest numbering this split could possibly produce. `+ 2` is the blank
  // line the header sits above ("hdr\n\n" costs the header plus two newlines).
  const maxParts = Math.max(2, blocks.length + 1);
  let reserve = 0;
  if (partHeader)  reserve = Math.max(reserve, String(partHeader(maxParts, maxParts) ?? '').length + 2);
  if (firstSuffix) reserve = Math.max(reserve, String(firstSuffix(maxParts) ?? '').length);
  const budget = limit - reserve;
  if (budget <= 0) {
    return { ok: false, parts: [], split: false, tooLongAt: null, reason: 'overflow' };
  }

  const parts = [];
  let cur = [...head];
  let curHasBlock = false;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    // Can this block stand alone in a part? Block 0 has to carry the head with
    // it, because the head only ever rides on part 1. A block that fails this
    // is the ONE case that cannot be split — it is named and refused rather
    // than truncated, so the operator knows which record to shorten.
    const alone = (i === 0 && head.length) ? [...head, ...block] : block;
    if (join(alone).length > budget) {
      return { ok: false, parts: [], split: false, tooLongAt: i, reason: 'block' };
    }
    if (curHasBlock && join([...cur, ...block]).length > budget) {
      parts.push(cur);
      cur = [...block];
    } else {
      cur.push(...block);
    }
    curHasBlock = true;
  }

  if (tail.length) {
    if (join(tail).length > budget) {
      return { ok: false, parts: [], split: false, tooLongAt: null, reason: 'tail' };
    }
    if (cur.length && join([...cur, ...tail]).length > budget) {
      parts.push(cur);
      cur = [...tail];
    } else {
      cur.push(...tail);
    }
  }
  if (cur.length) parts.push(cur);

  const total = parts.length;
  if (total <= 1) {
    return { ok: true, parts: [join(parts[0] || [])], split: false, tooLongAt: null, reason: '' };
  }

  // NUMBERED ON THE FIRST LINE OF EVERY PART. SMS delivery order is not
  // guaranteed, so a crew member holding one text has to be able to see it is
  // not the whole day.
  const out = parts.map((lines, i) => {
    if (i === 0) {
      if (!firstSuffix || lines.length === 0) return join(lines);
      return join([String(lines[0] ?? '') + String(firstSuffix(total) ?? ''), ...lines.slice(1)]);
    }
    // Blank lines are SEPARATORS between sections, and a part that starts on
    // one has nothing above to separate from. The footer block opens with one
    // (it spaces "Flags" off the last stop), so without this a part carrying
    // only the footer arrived as a header, two empty lines, then the content.
    let body = lines;
    let k = 0;
    while (k < body.length && body[k].trim() === '') k++;
    body = body.slice(k);
    const hdr = partHeader ? String(partHeader(i + 1, total) ?? '') : '';
    return hdr ? join([hdr, '', ...body]) : join(body);
  });

  // The reserve above makes this unreachable. It is checked anyway, because the
  // alternative to an honest refusal here is a body the server rejects with a
  // message the operator cannot act on — which is the bug this whole function
  // was written to end.
  if (out.some((p) => p.length > limit)) {
    return { ok: false, parts: [], split: false, tooLongAt: null, reason: 'overflow' };
  }
  return { ok: true, parts: out, split: true, tooLongAt: null, reason: '' };
}

// ─── Transliteration table ──────────────────────────────────────────────────
// ONLY characters whose meaning survives the substitution. A character not in
// this map is left exactly as it was — mangling an unknown character is worse
// than an expensive message, because the operator can see the price and cannot
// see a silently corrupted word. smsParts() flags whatever survives.
//
// The degree sign is deliberately absent: it is context-dependent and handled
// in toGsm7 below.
const TRANSLITERATE = new Map([
  ['—', '-'],    // em dash        — THE bug
  ['–', '-'],    // en dash
  ['‒', '-'],    // figure dash
  ['―', '-'],    // horizontal bar
  ['−', '-'],    // minus sign
  ['‘', "'"],    // left single quote
  ['’', "'"],    // right single quote / apostrophe
  ['‚', "'"],    // single low quote
  ['‛', "'"],    // single high-reversed quote
  ['“', '"'],    // left double quote
  ['”', '"'],    // right double quote
  ['„', '"'],    // double low quote
  ['…', '...'],  // horizontal ellipsis
  [' ', ' '],    // non-breaking space
  [' ', ' '],    // narrow no-break space
  [' ', ' '],    // thin space
  [' ', ' '],    // figure space
  ['·', '-'],    // middot — used as a separator everywhere in this app
  ['•', '-'],    // bullet
  ['‐', '-'],    // hyphen (the typographic one, not ASCII 0x2D)
  ['‑', '-'],    // non-breaking hyphen
  ['′', "'"],    // prime
  ['″', '"'],    // double prime
  ['→', '->'],   // rightwards arrow
  ['←', '<-'],   // leftwards arrow
  ['≤', '<='],
  ['≥', '>='],
  ['×', 'x'],    // multiplication sign
  ['─', '-']     // box drawing light horizontal (comment rules)
]);

// Suggestions shown to an operator for characters we know but do not silently
// rewrite. The degree sign is the whole list.
const SUGGESTION_ONLY = new Map([
  ['°', ' deg']
]);

/** True when every character of `text` is billable as GSM-7. Empty is true. */
export function isGsm7(text) {
  const s = String(text ?? '');
  for (const ch of s) {
    if (!GSM7_BASIC.has(ch) && !GSM7_EXTENDED.has(ch)) return false;
  }
  return true;
}

/** Billable septets: 1 per basic character, 2 per extension character. */
function septetsOf(s) {
  let n = 0;
  for (const ch of s) n += GSM7_EXTENDED.has(ch) ? 2 : 1;
  return n;
}

function segmentsFor(units, single, multi) {
  if (units <= 0) return 0;
  return units <= single ? 1 : Math.ceil(units / multi);
}

/**
 * What this body actually costs, and what is making it cost that.
 *
 * @returns {{
 *   encoding: 'GSM-7'|'UCS-2',
 *   chars: number,        // characters a human would count (code points)
 *   units: number,        // BILLABLE units — septets, or UTF-16 code units
 *   segments: number,     // what the carrier charges for
 *   perSegment: number,   // the capacity that applies to THIS message
 *   overServerLimit: boolean,
 *   offenders: Array<{char, codepoint, index, count, suggestion}>
 * }}
 *
 * `perSegment` is the capacity in force, not a constant: a one-segment GSM-7
 * message gets 160, a concatenated one gets 153. Quoting 153 on a 40-character
 * text would be a lie about how much room is left.
 *
 * `offenders` is DEDUPED by character and ordered by first appearance, because
 * an operator fixing a body needs the distinct list ("you have an em dash and
 * a curly apostrophe"), not 57 rows saying em dash.
 */
export function smsParts(text) {
  const s = String(text ?? '');

  let chars = 0;
  let gsm = true;
  const seen = new Map();   // char -> { char, codepoint, index, count, suggestion }
  let i = 0;
  for (const ch of s) {
    chars++;
    if (!GSM7_BASIC.has(ch) && !GSM7_EXTENDED.has(ch)) {
      gsm = false;
      const hit = seen.get(ch);
      if (hit) hit.count++;
      else {
        seen.set(ch, {
          char: ch,
          codepoint: ch.codePointAt(0),
          index: i,
          count: 1,
          suggestion: TRANSLITERATE.get(ch) ?? SUGGESTION_ONLY.get(ch) ?? ''
        });
      }
    }
    i += ch.length;
  }

  // UCS-2 is billed in UTF-16 CODE UNITS, so an astral character (an emoji)
  // costs two — which is why `chars` and `units` diverge and why `chars` alone
  // can never be the basis of a price.
  const units = gsm ? septetsOf(s) : s.length;
  const single = gsm ? GSM7_SINGLE : UCS2_SINGLE;
  const multi  = gsm ? GSM7_MULTI  : UCS2_MULTI;
  const segments = segmentsFor(units, single, multi);

  return {
    encoding: gsm ? 'GSM-7' : 'UCS-2',
    chars,
    units,
    segments,
    perSegment: segments > 1 ? multi : single,
    overServerLimit: s.length > SERVER_BODY_LIMIT,
    offenders: [...seen.values()]
  };
}

/**
 * A SAFE transliteration — never a lossy one.
 *
 * Rewrites only the characters in TRANSLITERATE (plus the degree sign, below).
 * Anything else is left untouched for smsParts() to flag: an operator can act
 * on "there is a → in this body"; nobody can act on a word that quietly lost a
 * letter.
 *
 * Guarantees, all locked by the test suite:
 *   • idempotent — toGsm7(toGsm7(x)) === toGsm7(x)
 *   • never lengthens a body that was already GSM-7 safe (it is a no-op there)
 */
export function toGsm7(text) {
  const s = String(text ?? '');
  let out = '';
  const arr = [...s];
  for (let k = 0; k < arr.length; k++) {
    const ch = arr[k];
    if (ch === '°') {
      // "18°C" already carries its unit in the NEXT character, so the degree
      // sign is pure ornament there and simply goes ("18C"). A bare "18°" has
      // no unit to lean on, so it becomes "18 deg" — the meaning survives and
      // nothing is invented. Getting this backwards yields "18 degC", which is
      // how it read before.
      const next = arr[k + 1];
      out += (next === 'C' || next === 'F') ? '' : ' deg';
      continue;
    }
    const rep = TRANSLITERATE.get(ch);
    out += rep === undefined ? ch : rep;
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// WHY A SEND REFUSED — halt the run, or keep going
// ═══════════════════════════════════════════════════════════════════════════
//
// THE BUG THIS SECTION EXISTS FOR — the Fall blast, told exactly.
// 229 recipients. Twilio ran out of credit partway through and began refusing
// every message with error 20003, whose `message` field is the single word
// "Authenticate". The campaign runner caught it as a per-recipient failure,
// counted it, slept its throttle, and asked again. And again. Fourteen people
// never got the message, the progress bar ran cleanly to 229/229, and the
// operator found out from a report days later.
//
// ONE DISTINCTION, and both directions are expensive:
//
//   ACCOUNT-LEVEL  every remaining send fails identically — the balance is
//                  gone, the credential is wrong, the account is suspended,
//                  the From number cannot send, the body is refused. The next
//                  200 attempts cannot produce a different answer.
//                  → HALT, and record WHICH RECIPIENT, so a resume knows.
//   PER-RECIPIENT  this number is bad; the next may be fine. A landline, a
//                  typo, a STOP. → KEEP GOING. Halting here throws away a
//                  blast because one number was wrong.
//   THROTTLE       going too fast. → KEEP GOING, back off.
//
// ── THIS IS A TWIN, AND THE TWIN IS TESTED ────────────────────────────────
// `functions/metering.js` holds the same tables, because the runner that acts
// on them is in the browser and the meter that prices them is in a separate
// deploy bundle with no build step — neither can import the other. The tables
// are therefore declared twice and `v2/scripts/credit-meter.test.mjs` READS
// BOTH FILES OFF DISK and fails on any difference, the same arrangement that
// keeps the GSM alphabet tables honest. Edit one, edit both, or go red.

/** The four classes. Exhaustive; `unknown` is the honest fourth, not a gap. */
export const SEND_FAILURE_CLASSES = ['account', 'throttle', 'recipient', 'unknown'];

/**
 * TWILIO ERROR CODES BY CLASS, at the moment of the send.
 *
 * SEND-TIME ONLY. The A2P registration codes 30034 and 30032 are deliberately
 * ABSENT: those arrive on a delivery receipt, asynchronously, minutes later,
 * and halting a run on a receipt would halt it long after the sends it
 * describes had already left.
 */
export const SEND_FAILURE_CODES = {
  // Every remaining send fails identically. STOP THE RUN.
  account: [
    '20003', // Authenticate / Permission Denied. Bad credentials, suspended
             // account, OR INSUFFICIENT FUNDS — Twilio does not separate them,
             // and this is the code the Fall blast actually received.
    '20005', // Account not active — suspended or closed.
    '20008', // Test credentials used against the live endpoint.
    '21408', // Permission to send to this region is not enabled on the account.
    '21606'  // The From number is not a valid, SMS-capable number on this account.
  ],
  // Going too fast. Back off; do not halt.
  throttle: ['20429', '21611', '31206'],
  // This number. The next one may be fine. Do not halt.
  recipient: [
    '21211', '21214', '21217', '21610', '21612', '21614',
    '30003', '30004', '30005', '30006', '30007', '30008'
  ]
};

/** HTTP status, when a code did not survive the trip. 402 is the money one. */
export const SEND_FAILURE_HTTP = {
  account: [401, 402, 403],
  throttle: [429]
};

/**
 * ACCOUNT-LEVEL FAILURES THAT CARRY NO CODE AT ALL.
 *
 * Not an edge case — it is the normal case today. `functions/index.js`
 * twilioSend answers `{ok:false, error: err.message}` and nothing else, so
 * Twilio's `code` and HTTP `status` are both dropped on the floor and a 20003
 * reaches this file as the bare seven-letter string "Authenticate". Matching
 * the message is the only classification available on the client, and the
 * client is where the run is.
 *
 * Every pattern is anchored on wording that CANNOT occur in a per-recipient
 * refusal. A false positive abandons a good blast; a false negative repeats
 * the Fall blast. The list is short on purpose.
 */
export const ACCOUNT_FATAL_PATTERNS = [
  /\bauthenticat(e|ion)\b/i,                        // Twilio 20003, verbatim ("Authenticate")
  /\b(20003|20005|20008|21408|21606)\b/,            // the code, if it survived
  /permission\s+denied/i,
  /insufficient\s+funds/i,
  /not\s+enough\s+(funds|credit|balance)/i,
  /\baccount\s+(is\s+)?(suspended|not\s+active|closed|inactive)/i,
  /twilio\s+credentials\s+not\s+configured/i,       // index.js 503
  /send\s+auth\s+not\s+configured/i,                // index.js 503
  /sms\s+backend\s+(not\s+deployed|offline)/i,      // comms.svelte.js
  /\bnot\s+signed\s+in\b/i,                         // comms.svelte.js
  /\bno\s+signal\b/i,                               // the phone, not the account
  /\bunauthorized\b/i,
  /\binvalid\s+token\b/i,
  /body\s+too\s+long/i                              // one body, every recipient
];

/**
 * PER-RECIPIENT FAILURES THAT CARRY NO CODE EITHER — and this list is not
 * optional.
 *
 * Twilio's 21610 message is "The message From/To pair violates a blacklist
 * rule." The word STOP does not appear in it and neither does the number
 * 21610. With `code` stripped, that refusal matches nothing, classifies as
 * `unknown`, and five opted-out numbers in a row on a cold list would trip the
 * streak guard below and abandon a perfectly healthy blast.
 *
 * Matched AFTER the account patterns, so an account failure can never be
 * demoted by a coincidental word.
 */
export const RECIPIENT_PATTERNS = [
  /blacklist/i,                        // 21610, verbatim from Twilio
  /unsubscrib/i,
  /\bopt[ -]?out\b/i,
  /is not a valid phone number/i,      // 21211
  /not a mobile number/i,              // 21614
  /cannot receive (sms|text)/i,
  /\blandline\b/i,
  /missing\s+tophone/i                 // index.js 400 — a record with no number
];

/** Operator English per code. `todo` is the next move, not a restatement. */
export const SEND_FAILURE_REASONS = {
  20003: { why: 'Twilio refused the account - the credentials are wrong, the account is suspended, or THE BALANCE IS GONE. Twilio answers all three with the same word.',
           todo: 'Check the Twilio balance and the account status before resuming.' },
  20005: { why: 'The Twilio account is not active - suspended or closed.', todo: 'Open the Twilio console. Nothing sends until the account is live.' },
  20008: { why: 'Test credentials were used against the live sending endpoint.', todo: 'The live Account SID and Auth Token need to be set on the function.' },
  21408: { why: 'This account is not permitted to send to that region.', todo: "Enable the region in Twilio's Messaging Geo Permissions." },
  21606: { why: 'The business number cannot send texts - wrong number, or not SMS-capable.', todo: 'Check the From number in the Twilio console.' },
  20429: { why: 'Twilio is rate-limiting the run.', todo: 'Nothing. The run slows itself down and keeps going.' },
  21611: { why: 'The business number has too many texts already queued.', todo: 'Nothing. The run slows itself down and keeps going.' },
  31206: { why: 'Twilio is rate-limiting the run.', todo: 'Nothing. The run slows itself down and keeps going.' },
  21211: { why: 'That number is not a valid phone number.', todo: 'Fix the number on the record.' },
  21214: { why: 'That number cannot be reached.', todo: 'Call them, or get a new number.' },
  21217: { why: 'That number does not look valid.', todo: 'Fix the number on the record.' },
  21610: { why: 'That number texted STOP.', todo: 'Leave it. They opted out.' },
  21612: { why: 'That number cannot receive texts right now.', todo: 'Call them instead.' },
  21614: { why: 'That is not a mobile number.', todo: 'Call them instead. It will never receive a text.' },
  30003: { why: 'The handset was unreachable.', todo: 'Worth one more try, or a phone call.' },
  30004: { why: 'That number blocked messages from this line.', todo: 'Call them instead.' },
  30005: { why: 'The number does not exist.', todo: 'Get the right number.' },
  30006: { why: 'That is a landline.', todo: 'Call them instead. It will never receive a text.' },
  30007: { why: 'The carrier filtered it as spam.', todo: 'Worth one more try.' },
  30008: { why: 'The carrier gave no reason.', todo: 'Worth one more try.' }
};

/**
 * HOW MANY IDENTICAL, UNCLASSIFIED FAILURES IN A ROW MEAN "STOP".
 *
 * The tables above cover the failures that have been seen. This covers the one
 * that has not. Five consecutive failures carrying the SAME message, with no
 * success in between, is not five unlucky numbers — it is one condition
 * repeating, and the sixth attempt will produce a sixth copy of it.
 *
 * Only `unknown` failures accumulate. A run of bad numbers classifies as
 * `recipient` and never counts, so this rule cannot abandon a blast over its
 * audience. Five wasted sends out of 229 is the price of not abandoning one.
 */
export const SEND_STREAK_HALT = 5;

function firstMatch(patterns, text) {
  for (const re of patterns) if (re.test(text)) return re;
  return null;
}

/**
 * WHAT KIND OF FAILURE IS THIS, AND DOES THE RUN STOP?
 *
 * @param {*} err  an Error, a string, or {code, status, message}
 * @returns {{class:string, halt:boolean, code:number|null, status:number|null,
 *            why:string, todo:string, matched:string, message:string}}
 *
 * Never throws. An unreadable error classifies as `unknown` and does not halt
 * on its own — the streak guard is what stops a run of those.
 */
export function classifySendFailure(err) {
  const message = String((err && err.message) || err || '').trim();
  const raw = err && typeof err === 'object' ? err : {};
  const codeIn = raw.code != null ? raw.code : raw.errorCode;
  let code = Number(codeIn);
  if (!Number.isFinite(code) || code <= 0) {
    // The code did not survive twilioSend's `{error: err.message}`. Scrape it.
    const m = /\b([23]\d{4})\b/.exec(message);
    code = m ? Number(m[1]) : NaN;
  }
  const statusIn = raw.status != null ? raw.status : raw.statusCode;
  const status = Number.isFinite(Number(statusIn)) ? Number(statusIn) : null;
  const codeKey = Number.isFinite(code) && code > 0 ? String(code) : '';

  const reason = SEND_FAILURE_REASONS[codeKey];
  const out = (cls, why, todo, matched) => ({
    class: cls,
    halt: cls === 'account',
    code: codeKey ? Number(codeKey) : null,
    status,
    why: why || 'Twilio refused this send and gave no reason.',
    todo: todo || '',
    matched,
    message
  });

  for (const cls of ['account', 'throttle', 'recipient']) {
    if (SEND_FAILURE_CODES[cls].includes(codeKey)) {
      return out(cls, reason && reason.why, reason && reason.todo, 'code:' + codeKey);
    }
  }
  for (const cls of ['account', 'throttle']) {
    if (status != null && SEND_FAILURE_HTTP[cls].includes(status)) {
      return out(
        cls,
        cls === 'account'
          ? 'Twilio refused the account itself (HTTP ' + status + ')' +
            (status === 402 ? ' - that status means the balance is gone.' : '.')
          : 'Twilio is rate-limiting the run.',
        cls === 'account' ? 'Check the Twilio balance and account status before resuming.' : '',
        'http:' + status
      );
    }
  }
  const hit = message ? firstMatch(ACCOUNT_FATAL_PATTERNS, message) : null;
  if (hit) {
    return out(
      'account',
      'Every send is being refused the same way: ' + JSON.stringify(message.slice(0, 120)) + '.',
      'This is not one bad number. Fix the account or the connection, then resume.',
      'pattern:' + hit.source
    );
  }
  const rec = message ? firstMatch(RECIPIENT_PATTERNS, message) : null;
  if (rec) {
    return out('recipient', 'That number refused this text.', 'Check the number on the record.',
               'pattern:' + rec.source);
  }
  return out('unknown', '', '', 'none');
}

/**
 * THE STREAK GUARD — a run's memory of how the last few sends went.
 *
 * Pure and tiny on purpose: the runner owns the loop, this owns the verdict,
 * and the verdict is testable without a network. Feed it every outcome in
 * order; it answers `halt` exactly once, on the send that proves the pattern.
 */
export function newSendGuard() {
  return { streak: 0, lastKey: '', sent: 0, failed: 0, halted: null };
}

/** A send Twilio accepted. Clears the streak — the line is demonstrably working. */
export function guardSendOk(guard) {
  const g = guard || newSendGuard();
  g.sent += 1;
  g.streak = 0;
  g.lastKey = '';
  return g;
}

/**
 * A send that failed.
 * @param {*} guard  from newSendGuard()
 * @param {*} err
 * @param {number} index  0-based position in the recipient list
 * @returns {{class:string, halt:boolean, why:string, todo:string, code:number|null,
 *            streak:number, stoppedAt:number|null, reason:string}}
 *
 * `stoppedAt` is a 1-BASED recipient number, because a person reads it: "ran
 * out of credit at recipient 187", and recipient 187 is the 187th row on the
 * roster, not the 188th.
 */
export function guardSendFailed(guard, err, index) {
  const g = guard || newSendGuard();
  const c = classifySendFailure(err);
  g.failed += 1;

  const key = c.class + '|' + (c.code || '') + '|' + c.message.slice(0, 80);
  if (c.class === 'recipient' || c.class === 'throttle') {
    g.streak = 0;
    g.lastKey = '';
  } else {
    g.streak = key === g.lastKey ? g.streak + 1 : 1;
    g.lastKey = key;
  }

  const at = Number.isFinite(Number(index)) ? Math.max(0, Math.round(Number(index))) + 1 : null;
  let halt = c.halt;
  let why = c.why;
  let todo = c.todo;
  if (!halt && c.class === 'unknown' && g.streak >= SEND_STREAK_HALT) {
    halt = true;
    why = SEND_STREAK_HALT + ' sends in a row failed the same way' +
      (c.message ? ': ' + JSON.stringify(c.message.slice(0, 120)) : '') +
      '. That is one condition repeating, not a run of bad numbers.';
    todo = 'Check the Twilio account and the connection, then resume from here.';
  }

  const verdict = {
    class: c.class, halt, why, todo, code: c.code, streak: g.streak,
    stoppedAt: halt ? at : null,
    reason: halt && at ? 'Stopped at recipient ' + at + '. ' + why : why
  };
  if (halt && !g.halted) g.halted = verdict;
  return verdict;
}

/**
 * HOW THE RUNNER USES THE GUARD — written here because the loop is not.
 *
 * `runCampaign` lives in `v2/src/lib/campaigns.svelte.js`, which belongs to
 * another owner. The guard above is the mechanism; this is the recipe, kept
 * beside the thing it applies to so the two cannot drift into different rooms.
 *
 * Anchors read off disk 2026-08-21 against campaigns.svelte.js as it stands.
 * All five steps are additive; none touches the send itself, the send lease,
 * or the opt-out rail.
 *
 *   1. `let backoff = 0; let aborted = null;`               (~:2079)
 *      → add `const guard = newSendGuard();`
 *
 *   2. after `sids[i] = sidBody(res?.sid);`                 (~:2116)
 *      → add `guardSendOk(guard);`
 *      A success clears the streak. Without this the guard eventually halts a
 *      run that is working, on scattered failures spread across an hour.
 *
 *   3. in the per-send `catch (e)`, AFTER the existing `flagOptOut` and
 *      `looksRateLimited` handling                          (~:2131)
 *      → `const stop = guardSendFailed(guard, e, i);`
 *        `if (stop.halt) { aborted = stop.reason; halt = stop; break; }`
 *      AFTER, not before: a 21610 must still flag the opt-out on every record
 *      holding that number before the loop moves on, and the guard does not
 *      halt on a 21610 anyway.
 *
 *   4. the record, beside the existing `if (aborted) record.abortedReason`
 *                                                            (~:2160)
 *      → `if (halt) { record.halt = { stoppedAt: halt.stoppedAt,`
 *        `  why: halt.why, todo: halt.todo, class: halt.class, code: halt.code }; }`
 *      CampaignComposer already reads `record.halt`, `record.haltedAt` and
 *      today's `record.abortedReason`, in that order, and CampaignDrill can
 *      then say "ran out of credit at recipient 187" instead of showing 42
 *      mysterious failures.
 *
 *   5. the shared run state, so the strip is right while the modal is closed
 *      → `campaignRun.halt = { stoppedAt, why }` on halt, and clear it
 *        alongside `campaignRun.failures = []` at the top of a run (~:1996).
 *      The composer already reads `campaignRun.halt` and renders nothing when
 *      it is absent.
 *
 * WHAT MUST NOT CHANGE. `status` stays `'sending'` on a halted run — the row
 * then reads "attempted N of M, here is who", which is resumable, and that is
 * already what `finished` computes. And the loop must still `break`, never
 * `throw`: the texts already sent are real and the record has to be written.
 */
export const RUN_HALT_WIRING = {
  file: 'v2/src/lib/campaigns.svelte.js',
  fn: 'runCampaign',
  imports: ['newSendGuard', 'guardSendOk', 'guardSendFailed'],
  recordFields: ['halt.stoppedAt', 'halt.why', 'halt.todo', 'halt.class', 'halt.code'],
  runStateFields: ['campaignRun.halt'],
  readBy: 'v2/src/lib/CampaignComposer.svelte — haltFrom() and runHalt, already written',
  inertUntilWired: true
};

// ═══════════════════════════════════════════════════════════════════════════
// THE BALANCE — declared unreadable, rather than shown as a reassuring blank
// ═══════════════════════════════════════════════════════════════════════════
// The composer can say what a blast COSTS. It cannot say what is AVAILABLE,
// and the distance between those two sentences is the entire Fall blast. An
// unknown balance rendered as nothing is what let it happen, so this is the
// honest form: the surface reads this declaration and prints the reason.
//
// Kept here rather than in the composer so the composer, `functions/
// metering.js` (BALANCE_READ) and the test all quote one sentence. The day a
// `twilioBalance` function exists, `readable` flips and the surface changes on
// its own.

export const TWILIO_BALANCE = {
  readable: false,
  /** The line an operator reads, beside the cost. Never a blank. */
  line: "Can't be read — the app has never had a way to ask Twilio.",
  why:
    'Twilio publishes the balance at GET /v1/Balance, but that call needs the ' +
    'Account SID and Auth Token, both of which are function secrets and ' +
    'neither of which may reach a browser. So the read has to be a Cloud ' +
    'Function, and no such function exists.',
  fix:
    'Add a `twilioBalance` callable beside twilioSend: same Bearer auth, ' +
    'balance.fetch(), answer {ok, balance, currency, asOf} and nothing else.'
};
