#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// bubble-links.test.mjs — THE DATA DETECTOR, AND THE SCHEME RULE UNDER IT
// ═══════════════════════════════════════════════════════════════════════════
//
// THE JOB THIS GUARDS
// ───────────────────
// A customer texts a phone number, a link to the photos, and the address of
// the house. In this app all three arrived as inert characters: the crew read
// the number off the screen and dialled it by hand, the link could not be
// opened, and the address could not be put into a map. Every phone messenger
// has done this since 2009 and the operators noticed.
//
// The detector is the kind of function that only earns trust with a suite
// pointed straight at it, because it runs over the ONE string in this product
// that originates outside the business — a message body is untrusted text.
//
// THE SCHEME RULE, WHICH IS THE WHOLE SAFETY STORY
// ────────────────────────────────────────────────
// A span becomes an <a href> only when the href it carries was BUILT by
// links.js — 'https://…', 'tel:+1…', or a Google Maps search URL. No scheme
// is ever lifted out of the message. That is stronger than filtering, because
// there is no branch that could produce a bad href to filter: a
// `javascript:` "URL" does not match anything, so it cannot become a link
// even if the filter were later deleted. §1 pins that by execution and §4
// pins it by source, so neither half can quietly go missing.
//
// WHAT IS UNDER TEST, AND WHAT IS A SOURCE ASSERTION — STATED, NOT BLURRED
// ───────────────────────────────────────────────────────────────────────
// UNDER TEST as real shipped code, executed: `detectLinks`, `telHref` and
// `mapHref` from v2/src/lib/comms/links.js, imported directly. They are pure
// and import only forms.js, which is itself import-free — that is the entire
// reason they live in their own file instead of inside the pane.
//
// SOURCE ASSERTIONS for the pane: `buildSegments`' third pass and the anchor
// it renders are inside a Svelte component that reads a live store, and this
// repo configures no jsdom. So the RULES that pass must obey — split only
// spans that are neither a scheduling mark nor a search hit, never split a
// link that straddles one, never hand `target="_blank"` to a tel: — are read
// off disk, the same shape thread-context.test.mjs uses for the same reason.
//
// WHAT THIS SUITE CANNOT SEE — said out loud, so it does not rot into a claim:
//   · No phone. Whether a 450ms hold on a detected number opens iOS's Call /
//     Add to Contacts sheet instead of the loupe is UNVERIFIED-ON-DEVICE, and
//     stays that way until somebody holds one on a real handset.
//   · No browser. It cannot prove an anchor is tappable, only that it is
//     rendered with a built href and the right rel/target.
//   · Nothing about smartParse's address grammar. This file consumes
//     `entities.address` as given; ADDRESS_RE is smartParse.test.mjs's.
//
// Run: node v2/scripts/bubble-links.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectLinks, telHref, mapHref } from '../src/lib/comms/links.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const src = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');

let pass = 0, fail = 0;
const failures = [];
const say = (s = '') => console.log(s);

function ok(name, cond, detail = '') {
  if (cond) { pass++; return true; }
  fail++;
  failures.push(name + (detail ? ' — ' + detail : ''));
  return false;
}
function eq(name, got, want) {
  return ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function has(name, hay, needle) {
  return ok(name, hay.includes(needle), `missing: ${JSON.stringify(needle)}`);
}
function section(label) {
  say('');
  say('─'.repeat(76));
  say(label);
  say('─'.repeat(76));
}

// The span, spelled back out of the body it was found in — the only honest
// way to assert "it linked THAT text", since the caller slices by offset.
const spanOf = (body, r) => body.slice(r.start, r.end);
const kinds = (rs) => rs.map(r => r.kind).join(',');

const PANE = src('app/src/lib/comms/ConversationPane.svelte');
const LINKS = src('app/src/lib/comms/links.js');

say('═'.repeat(76));
say('BUBBLE LINKS — a number you can dial, and nothing you cannot trust');
say('═'.repeat(76));

// ═══════════════════════════════════════════════════════════════════════════
section('§1  THE TEN CASES — the ones that decided the shape of the function');
// ═══════════════════════════════════════════════════════════════════════════

// 1. A URL ending a sentence. The period belongs to the SENTENCE. Linking it
//    produces a 404 on a link the customer sent correctly.
{
  const body = 'photos here https://imgur.com/a/x9k2.';
  const [r, ...rest] = detectLinks(body, []);
  eq('1 · a trailing period is not part of the URL', spanOf(body, r), 'https://imgur.com/a/x9k2');
  eq('   ...and the href is the same string, unmangled', r.href, 'https://imgur.com/a/x9k2');
  eq('   ...and nothing else is claimed', rest.length, 0);
}

// 2/3. The two ways a phone number is actually typed into a text message.
{
  const parens = '(705) 555-0142';
  const [p] = detectLinks(parens, []);
  eq('2 · a parenthesised number is one dialable span', spanOf(parens, p), parens);
  eq('   ...and the href is E.164, not the typing', p.href, 'tel:+17055550142');

  const dashed = 'call 705-555-0142 when you get in';
  const [d] = detectLinks(dashed, []);
  eq('3 · a dashed number is found mid-sentence', spanOf(dashed, d), '705-555-0142');
  eq('   ...and normalises to the same handset', d.href, 'tel:+17055550142');
}

// 4. THE CASE THAT KILLED THE NAIVE VERSION. This inbox is full of gate
//    codes, window counts and invoice numbers. A detector that dialled them
//    would be worse than no detector, because a wrong tap is a phone call to
//    a stranger from the business's own line.
{
  const body = 'gate code is 4482, back door key in the lockbox 1120';
  eq('4 · a gate code is not a phone number', detectLinks(body, []).length, 0);
  eq('   ...nor is a 7-digit fragment', detectLinks('call 555-0142', []).length, 0);
  eq('   ...nor is the tail of a longer digit run',
     detectLinks('order 98887055550142001 shipped', []).length, 0);
  eq('   ...nor is an area code that cannot exist',
     detectLinks('ref 105-555-0142', []).length, 0);
}

// 5. The address, taken from smartParse's own scrape so this file never grows
//    a second address grammar. smartParse lowercases before it scrapes, so
//    the entity comes back in a case the body may not be in.
{
  const body = "We're at 4482 Cedar Ave, side gate";
  const [r] = detectLinks(body, ['4482 cedar ave']);
  eq('5 · the address entity becomes a map link', spanOf(body, r), '4482 Cedar Ave');
  eq('   ...and it is a map, not a phone number', r.kind, 'map');
  ok('   ...pointing at a search, with the address encoded',
     r.href.startsWith('https://www.google.com/maps/search/?api=1&query=') &&
     r.href.includes('4482%20Cedar%20Ave'), r.href);
}

// 6. THE SAFETY CASE. Not "it is filtered" — it is never produced.
{
  const body = 'javascript:alert(document.cookie)';
  eq('6 · a javascript: URL is not a link at all', detectLinks(body, []).length, 0);
  eq('   ...and neither is data:', detectLinks('data:text/html;base64,PHNjcmlwdD4=', []).length, 0);
  eq('   ...and neither is file:', detectLinks('file:///etc/passwd', []).length, 0);
  const sneaky = 'see JAVASCRIPT:alert(1) and vbscript:msgbox(1)';
  eq('   ...case and vbscript do not help either', detectLinks(sneaky, []).length, 0);
  ok('   ...every href produced anywhere is one this file built',
     detectLinks('a https://x.ca b 705-555-0142 c', []).every(
       r => /^https:\/\/|^http:\/\/|^tel:\+/.test(r.href)));
}

// 7. A bare host. People type it constantly and it is a real link; it just
//    has to be given a scheme rather than inheriting the page's.
{
  const body = 'our rates are on www.example.ca/rates';
  const [r] = detectLinks(body, []);
  eq('7 · a www. host is detected', spanOf(body, r), 'www.example.ca/rates');
  eq('   ...and gets https, never a relative href', r.href, 'https://www.example.ca/rates');
}

// 8. A link that straddles a scheduling mark or a search hit is left ALONE.
//    One span, one meaning: an anchor may not carve up a numbered find, and a
//    bookable date mark may not be half a link.
{
  const body = 'thursday https://cwc.ca/book works';
  const links = detectLinks(body, []);
  eq('8 · the detector reports the link with exact bounds', spanOf(body, links[0]), 'https://cwc.ca/book');
  // The pane's third pass then refuses to touch any span that is already a
  // mark or a hit, and refuses any link not FULLY inside the span it lands in.
  has('   ...and the pane splits only unmarked spans', PANE, 'if (s.hit || s.find) { final.push(s); continue; }');
  has('   ...and only a link wholly inside one',
      PANE, 'links.filter(l => l.start >= s.start && l.end <= s.end)');
}

// 9. Two detections in one bubble, in reading order, never overlapping.
{
  const body = 'call 705-555-0142 or book at https://cwc.ca/book';
  const rs = detectLinks(body, []);
  eq('9 · both are found', rs.length, 2);
  eq('   ...in reading order', kinds(rs), 'tel,url');
  ok('   ...and they do not overlap', rs[0].end <= rs[1].start);
  const three = 'https://a.ca then 705-555-0142 at 4482 cedar ave';
  eq('   ...three kinds in one body still come back sorted',
     kinds(detectLinks(three, ['4482 cedar ave'])), 'url,tel,map');
}

// 10. The empty and the malformed. A message body can be '', null, a number,
//     or a photo with no text at all.
{
  eq('10 · an empty body detects nothing', detectLinks('', []).length, 0);
  eq('   ...null body', detectLinks(null, null).length, 0);
  eq('   ...undefined body and undefined addresses', detectLinks(undefined, undefined).length, 0);
  eq('   ...a non-string body', detectLinks(12345, []).length, 0);
  eq('   ...a body of only whitespace', detectLinks('   \n  ', []).length, 0);
  eq('   ...an address list full of junk', detectLinks('hello', [null, '', 42]).length, 0);
}

// ═══════════════════════════════════════════════════════════════════════════
section('§2  THE EDGES — the shapes a real inbox actually contains');
// ═══════════════════════════════════════════════════════════════════════════

{
  const q = 'is it (https://cwc.ca/rates) or the other one?';
  eq('a URL inside brackets does not eat the bracket',
     spanOf(q, detectLinks(q, [])[0]), 'https://cwc.ca/rates');

  const intl = 'my cell is +1 705 555 0142';
  eq('a +1 with spaces still dials', detectLinks(intl, [])[0]?.href, 'tel:+17055550142');

  const bare = 'text 7055550142 anytime';
  eq('ten bare digits dial', detectLinks(bare, [])[0]?.href, 'tel:+17055550142');

  const dotted = 'ring 705.555.0142';
  eq('dots between the groups dial', detectLinks(dotted, [])[0]?.href, 'tel:+17055550142');

  const twice = 'at 4482 cedar ave, we said 4482 cedar ave';
  eq('an address named twice links twice', detectLinks(twice, ['4482 cedar ave']).length, 2);

  const spaced = 'we are at 4482   Cedar   Ave today';
  eq('elastic whitespace still matches the scrape',
     spanOf(spaced, detectLinks(spaced, ['4482 cedar ave'])[0]), '4482   Cedar   Ave');

  // An address whose civic number is also a phone-shaped run must resolve to
  // ONE thing. Earliest start wins; a tie goes to the longer reach.
  const both = 'meet at 4482 cedar ave';
  eq('one span, one meaning', detectLinks(both, ['4482 cedar ave']).length, 1);

  ok('a regex-special address does not throw',
     Array.isArray(detectLinks('at 12 a+b (st) rd', ['12 a+b (st) rd'])));
}

{
  eq('telHref refuses what parsePhone refuses', telHref('4482'), '');
  eq('telHref refuses an empty string', telHref(''), '');
  eq('telHref returns E.164 for a good number', telHref('(705) 555-0142'), 'tel:+17055550142');
  ok('mapHref encodes rather than interpolates',
     mapHref('4482 Cedar Ave & 1st').includes('%26'), mapHref('4482 Cedar Ave & 1st'));
  // No address, no link: an href to an empty search is a dead link, and the
  // detector never hands mapHref nothing — the guard is for callers that do.
  eq('mapHref on nothing is no link at all', mapHref(null), '');
}

// ═══════════════════════════════════════════════════════════════════════════
section('§3  THE ANCHOR — what the bubble actually renders');
// ═══════════════════════════════════════════════════════════════════════════

has('the pane runs the detector', PANE, "import { detectLinks } from './links.js';");
has('...over smartParse’s own address scrape', PANE, 'detectLinks(body, p?.entities?.address)');
has('...and never over an internal note', PANE, "if (m.direction === 'note') return out;");
has('the bubble renders a link segment as an anchor', PANE, 'class="bubble-link"');
has('...with the href the detector built', PANE, 'href={s.link.href}');
has('...opening a tel: in place, everything else in a new tab',
    PANE, "target={s.link.kind === 'tel' ? null : '_blank'}");
has('...with rel noopener on it', PANE, 'rel="noopener noreferrer"');
has('...and guarded so a long-press does not also fire it', PANE, 'onclick={guardClick}');

ok('the anchor inherits the bubble’s ink rather than inventing a link colour',
   /\.bubble-link \{[^}]*color: inherit;/.test(PANE));
ok('...and is underlined, which is the only decoration it gets',
   /\.bubble-link \{[^}]*text-decoration: underline;/.test(PANE));
ok('...with a focus ring, because it is a real control',
   /\.bubble-link:focus-visible \{[^}]*outline: 2px solid var\(--focus-ring\)/.test(PANE));

// ═══════════════════════════════════════════════════════════════════════════
section('§4  THE TOUCH CONTRACT — the hold, the loupe, and the callout');
// ═══════════════════════════════════════════════════════════════════════════
// iOS starts word selection at roughly the same moment the pane's 450ms hold
// opens its own sheet, so bubble text is not selectable on a coarse pointer.
// The detected links and the photo tiles are the deliberate exceptions: their
// native long-press menu (Call / Add to Contacts / Open in Maps / Save Image)
// is the entire point of detecting them. UNVERIFIED-ON-DEVICE.

const COARSE = PANE.slice(PANE.indexOf('@media (hover: none), (any-pointer: coarse)'));
ok('the coarse-pointer block exists at all', COARSE.length > 0);
ok('bubble text is not selectable on touch',
   /\.bubble, \.note \{\s*-webkit-user-select: none;\s*user-select: none;\s*\}/.test(COARSE));
ok('...and the links and photo tiles keep the native callout',
   /\.bubble-link, \.mms-tile \{[^}]*-webkit-touch-callout: default;/.test(COARSE));
has('...while the bubble itself still suppresses its own', COARSE, "-webkit-touch-callout: none");

// ═══════════════════════════════════════════════════════════════════════════
section('§5  THE BANS — what must never appear in this file');
// ═══════════════════════════════════════════════════════════════════════════

ok('links.js imports nothing that carries a rune or a store',
   !/from '\.\.\/(store|comms|campaigns|drills|settings)/.test(LINKS),
   'the detector must stay pure, or it cannot be suited');
ok('...and nothing from the DOM', !/\bdocument\.|\bwindow\./.test(LINKS));
ok('no scheme is ever taken from the message text',
   !/href:\s*(?:raw|m\[0\]|text)\b/.test(LINKS));
ok('no TODO/FIXME/HACK markers', !/\b(TODO|FIXME|HACK)\b/.test(LINKS));
has('the one scheme test is named and reused', LINKS, 'const SAFE_URL = /^https?:\\/\\//i;');

say('');
say('═'.repeat(76));
if (fail) {
  say(`FAIL — ${fail} of ${pass + fail}`);
  for (const f of failures) say('  ✗ ' + f);
  say('═'.repeat(76));
  process.exit(1);
}
say(`PASS — ${pass} assertions`);
say('═'.repeat(76));
