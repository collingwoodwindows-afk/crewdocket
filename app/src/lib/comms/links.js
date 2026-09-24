// links.js — the pure half of "a bubble is not a wall of dead text".
//
// THE JOB THIS DOES
// ─────────────────
// A customer texts "705-555-0142, gate code is 4482, we're at 4482 Cedar Ave,
// pics here https://imgur.com/a/x9". The pane rendered every one of those as
// inert characters: the operator could not dial the number without retyping it
// off the screen with a thumb, could not open the link, and could not put the
// address into a map. Every other messaging app on the phone has done this
// since 2009.
//
// It lives in its own file, not in comms/ui.js, for two reasons: ui.js belongs
// to another surface's owner, and this is the kind of function that only earns
// trust with a suite pointed straight at it (v2/scripts/bubble-links.test.mjs).
// Zero runes, zero DOM, one import — forms.js is itself import-free.
//
// THE SAFETY RULE, STATED ONCE
// ────────────────────────────
// A message body is the ONE string in this app that originates outside the
// business. It is untrusted text. So a span only becomes an <a href> when the
// href it would carry is one this file BUILT — `https://…`, `tel:+1…`, or a
// Google Maps search URL — never a scheme lifted out of the message. A
// `javascript:` "URL" therefore does not match at all: there is no branch that
// could turn it into an href, which is stronger than a branch that filters it.
// This is the same rule ConversationPane's SAFE_MEDIA applies to an MMS <img>.

import { parsePhone } from '../forms.js';
import { mapsUrl } from '../maps.js';

// The one scheme test, shared by both URL shapes. Mirrors SAFE_MEDIA in
// ConversationPane.svelte's module block on purpose: an anchor the operator
// taps and an image the pane loads answer to the same question.
const SAFE_URL = /^https?:\/\//i;

// http(s):// or a bare www. host. Deliberately narrow — a scheme this file
// does not name can never reach the template.
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

// A North American ten-digit number as people actually type it into a text:
// "705-555-0142", "(705) 555-0142", "705.555.0142", "+1 705 555 0142",
// "7055550142". The digit-boundary guards below are what keep a longer run of
// digits (an invoice number, a postal code with a stray space) from donating
// its middle ten characters to a phone link.
const PHONE_RE = /(?:\+?1[\s.\-]?)?\(?\d{3}\)?[\s.\-]?\d{3}[\s.\-]?\d{4}/g;

// Trailing punctuation belongs to the SENTENCE, not to the URL. "see
// https://cwc.ca/x." must link the path and leave the period as text, and a
// URL closing a parenthetical must not swallow the bracket.
const URL_TRAIL = /[.,;:!?)\]}'"]+$/;

/** The platform's map, by search string (business.mapsUrl — Apple Maps on an
 *  iPhone, Google elsewhere). No key, no geocode, no request from here. */
export function mapHref(address) {
  return mapsUrl(address);
}

/** tel: for a number this app is confident is dialable, else ''. */
export function telHref(raw) {
  const r = parsePhone(raw);
  return r && r.ok && r.e164 ? 'tel:' + r.e164 : '';
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// smartParse hands back addresses lowercased and whitespace-collapsed (it
// scrapes the lowercased body), so they are matched back into the original
// text case-insensitively and with elastic whitespace rather than by indexOf.
function addressRanges(text, addresses) {
  const out = [];
  const seen = new Set();
  for (const a of Array.isArray(addresses) ? addresses : []) {
    const raw = String(a || '').trim();
    if (!raw || seen.has(raw.toLowerCase())) continue;
    seen.add(raw.toLowerCase());
    const pattern = raw.split(/\s+/).map(escapeRe).join('\\s+');
    let re;
    try { re = new RegExp(pattern, 'gi'); } catch (_) { continue; }
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0]) out.push({ start: m.index, end: m.index + m[0].length, kind: 'map', href: mapHref(m[0]) });
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  return out;
}

/**
 * Every actionable span inside one message body.
 *
 * @param {string} text       the message body, verbatim.
 * @param {string[]} [addresses] smartParse's `entities.address` for this
 *        message, so a street address becomes a map link without this file
 *        owning a second address grammar.
 * @returns {{start:number,end:number,kind:'url'|'tel'|'map',href:string}[]}
 *        non-overlapping, in reading order. Every `href` was built here.
 */
export function detectLinks(text, addresses) {
  const body = typeof text === 'string' ? text : '';
  if (!body) return [];

  const found = [];

  URL_RE.lastIndex = 0;
  let m;
  while ((m = URL_RE.exec(body)) !== null) {
    let raw = m[0];
    const trail = raw.match(URL_TRAIL);
    if (trail) raw = raw.slice(0, raw.length - trail[0].length);
    if (!raw) continue;
    const href = SAFE_URL.test(raw) ? raw : 'https://' + raw;
    // Belt and braces: the href this file built is re-tested against the one
    // scheme rule before it is handed out.
    if (!SAFE_URL.test(href)) continue;
    found.push({ start: m.index, end: m.index + raw.length, kind: 'url', href });
  }

  PHONE_RE.lastIndex = 0;
  while ((m = PHONE_RE.exec(body)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    // A ten-digit run that is really the tail of a longer number is not a
    // phone number, and neither is one glued to a word character.
    if (start > 0 && /[\d]/.test(body[start - 1])) continue;
    if (end < body.length && /[\d]/.test(body[end])) continue;
    const href = telHref(m[0]);
    if (!href) continue;
    found.push({ start, end, kind: 'tel', href });
  }

  for (const r of addressRanges(body, addresses)) found.push(r);

  // One span, one meaning. Earliest wins; a tie goes to the longer reach, so
  // "4482 Cedar Ave" stays an address rather than being carved up.
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const out = [];
  let cursor = -1;
  for (const r of found) {
    if (r.start < cursor) continue;
    out.push(r);
    cursor = r.end;
  }
  return out;
}
