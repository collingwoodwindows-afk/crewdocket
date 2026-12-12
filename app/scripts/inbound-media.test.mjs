// ═══════════════════════════════════════════════════════════════════════════
// INBOUND MMS PHOTOS — the evidence a customer texts in
// ═══════════════════════════════════════════════════════════════════════════
//
// WHY THIS FILE EXISTS
// ────────────────────
// `functions/index.js` copies every inbound MMS attachment into this
// business's own Storage bucket (`functions/media-rehost.js`) and writes the
// durable tokened download URLs onto the message document as `mediaUrls`,
// alongside Twilio's `NumMedia` as `mediaCount`. That half has been live and
// correct for a long time. For most of that time NOTHING IN THE APP READ
// EITHER FIELD: a customer photographed a cracked pane, texted it, the shot
// was stored permanently and paid for, and the operator opened the thread to
// a bubble with nothing in it.
//
// The bubble now renders them. This file is the instrument that keeps it
// rendering them — because the failure mode was silent, and a silent failure
// that nothing measures comes back.
//
// WHAT IT ACTUALLY DOES
// ─────────────────────
// Three passes, in increasing cost and decreasing reach:
//
//   PURE     — the module block at the top of ConversationPane.svelte
//              (`mediaOf` / `addBroken` / `isBroken` / `mediaAltFor` /
//              `lostLine`) exercised directly against every document shape
//              Firestore has ever held here. No vite, no render, no DOM.
//
//   WIRING   — the component source, read as text, asserted to actually CALL
//              those helpers at the bubble. Without this, the pure pass could
//              go on passing forever against code the template stopped using.
//
//   RENDER   — the REAL ConversationPane, server-rendered through the app's
//              own module graph with the firebase SDK stubbed out, against a
//              thread of hand-built messages. Same instrument as
//              `fresh-workspace.test.mjs`. This is the pass that answers the
//              three questions the scope was opened for:
//                 · does a PHOTO-ONLY message render at all?
//                 · does a message with BODY AND MEDIA render both?
//                 · does a DEAD URL take the thread down with it?
//
// WHAT IT CANNOT SEE — say this out loud, do not let it rot into a claim
// ─────────────────────────────────────────────────────────────────────
//   · No browser. `render()` is a server render: `$effect` never runs, no
//     image is ever fetched, and an <img> `onerror` therefore CANNOT fire
//     here. The dead-URL fallback is proven in two halves instead — the
//     predicate that gates it (PURE) and the fact that the template consults
//     that predicate and hands it the failing url (WIRING). A real 404
//     against a real expired Twilio link stays UNVERIFIED-IN-BROWSER.
//   · No CSS. A tile that renders correct markup and is invisible for a
//     styling reason passes here.
//   · No phone. Server render, no viewport, no safe-area insets.
//
// USAGE
// ─────
//   node scripts/inbound-media.test.mjs          from v2/
//   node v2/scripts/inbound-media.test.mjs       from the repo root
//   ... --dump      print the rendered thread HTML
//   ... --stack     print full stack traces on a render crash
// ═══════════════════════════════════════════════════════════════════════════

import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.resolve(HERE, '..');
const PANE = path.join(V2_ROOT, 'src', 'lib', 'comms', 'ConversationPane.svelte');

const ARGV = process.argv.slice(2);
const DUMP = ARGV.includes('--dump');
const STACK = ARGV.includes('--stack');

// ─── assertion plumbing ─────────────────────────────────────────────────────
let passed = 0;
const failures = [];
let group = '';

const section = (s) => { group = s; console.log(`\n── ${s} ${'─'.repeat(Math.max(0, 68 - s.length))}`); };

function ok(cond, what, detail = '') {
  if (cond) { passed++; return true; }
  failures.push(`[${group}] ${what}${detail ? `\n      ${detail}` : ''}`);
  console.log(`  ✗ ${what}${detail ? `\n      ${detail}` : ''}`);
  return false;
}
function eq(actual, expected, what) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  return ok(a === e, what, a === e ? '' : `expected ${e}\n      got      ${a}`);
}
function throwsNot(fn, what) {
  try { fn(); return ok(true, what); }
  catch (e) { return ok(false, what, `threw: ${e.message}`); }
}

// ─── fixtures: the URLs ─────────────────────────────────────────────────────
// A rehosted URL is what media-rehost.js mints — a tokened Firebase download
// URL, the same species getDownloadURL() returns for job photos. It carries
// its own auth, never expires, and loads in a bare <img> with no SDK call.
const REHOST = (n) =>
  `https://firebasestorage.googleapis.com/v0/b/cwc-pro.appspot.com/o/` +
  `photos%2Fmms%2Fth_marla%2FMM${n}.jpg?alt=media&token=b1f2c3d4-0000-4000-8000-00000000000${n}`;

// What the rehost falls back to when Twilio's media API is unreachable or the
// 5s budget blows. Auth-gated and dead after ~4 hours — the real dead link an
// old thread holds.
const TWILIO_EXPIRED =
  'https://api.twilio.com/2010-04-01/Accounts/ACdead/Messages/MMdead/Media/MEdead';

const R1 = REHOST(1), R2 = REHOST(2), R3 = REHOST(3), R4 = REHOST(4);

// ═══════════════════════════════════════════════════════════════════════════
// PASS 1 — PURE
// ═══════════════════════════════════════════════════════════════════════════
async function purePass(mod) {
  const { mediaOf, addBroken, isBroken, mediaAltFor, lostLine } = mod;

  section('PURE · the module block is exported at all');
  ok(typeof mediaOf === 'function', 'mediaOf is exported from <script module>');
  ok(typeof addBroken === 'function', 'addBroken is exported');
  ok(typeof isBroken === 'function', 'isBroken is exported');
  ok(typeof mediaAltFor === 'function', 'mediaAltFor is exported');
  ok(typeof lostLine === 'function', 'lostLine is exported');
  if (typeof mediaOf !== 'function') return;

  section('PURE · mediaOf — the shapes Firestore actually holds');

  // The happy path, exactly as functions/index.js writes it.
  eq(mediaOf({ mediaCount: 1, mediaUrls: [R1] }),
     { urls: [R1], count: 1, missing: 0, lost: false },
     'one rehosted photo → one url, nothing lost');
  eq(mediaOf({ mediaCount: 3, mediaUrls: [R1, R2, R3] }).urls.length, 3,
     'three photos survive in order');
  eq(mediaOf({ mediaCount: 3, mediaUrls: [R1, R2, R3] }).urls, [R1, R2, R3],
     'order is the order they arrived — a before/after pair read backwards is wrong evidence');

  // Every field-absent shape. A message written before the field existed, a
  // plain SMS, an internal note — none of them may throw or invent an
  // attachment.
  const EMPTY = { urls: [], count: 0, missing: 0, lost: false };
  eq(mediaOf({}), EMPTY, 'no media fields at all → nothing');
  eq(mediaOf({ body: 'hi' }), EMPTY, 'a plain SMS → nothing');
  eq(mediaOf(null), EMPTY, 'null message → nothing (never throws)');
  eq(mediaOf(undefined), EMPTY, 'undefined message → nothing');
  eq(mediaOf({ mediaUrls: null }), EMPTY, 'mediaUrls null → nothing');
  eq(mediaOf({ mediaUrls: undefined }), EMPTY, 'mediaUrls undefined → nothing');
  eq(mediaOf({ mediaUrls: [] }), EMPTY, 'mediaUrls empty array → nothing');
  eq(mediaOf({ mediaCount: 0, mediaUrls: [] }), EMPTY, 'count 0 with empty array → nothing');

  // A bare string instead of an array. Firestore will hold it if anything ever
  // writes it, and Array.isArray is the only thing standing between that and a
  // .map() on a string.
  eq(mediaOf({ mediaUrls: R1 }), EMPTY, 'mediaUrls as a bare string → nothing, no crash');
  eq(mediaOf({ mediaUrls: { 0: R1 } }), EMPTY, 'mediaUrls as an object → nothing');
  eq(mediaOf({ mediaUrls: 7 }), EMPTY, 'mediaUrls as a number → nothing');

  // Junk INSIDE the array.
  eq(mediaOf({ mediaUrls: [R1, null, R2] }).urls, [R1, R2], 'nulls inside the array are dropped');
  eq(mediaOf({ mediaUrls: [R1, undefined] }).urls, [R1], 'undefined inside the array is dropped');
  eq(mediaOf({ mediaUrls: ['', '   ', R1] }).urls, [R1], 'empty and whitespace-only entries are dropped');
  eq(mediaOf({ mediaUrls: [123, {}, [], R1] }).urls, [R1], 'non-strings inside the array are dropped');
  eq(mediaOf({ mediaUrls: ['  ' + R1 + '  '] }).urls, [R1], 'a padded url is trimmed, not discarded');

  section('PURE · mediaOf — the security rail');
  // THIS FIELD ORIGINATES OUTSIDE THE BUSINESS. The Twilio webhook writes it,
  // so it is untrusted text, and it lands in an <img src> and an <a href> the
  // operator taps. A javascript: href would run in the app's own origin with
  // the operator's session.
  const HOSTILE = [
    'javascript:alert(document.cookie)',
    'JavaScript:alert(1)',
    '  javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'data:image/png;base64,iVBORw0KGgo=',
    'vbscript:msgbox(1)',
    'file:///C:/Users/culle/secrets.txt',
    'blob:https://evil.example/deadbeef',
    '//evil.example/x.jpg',
    '/relative/x.jpg',
    'x.jpg',
    'ftp://evil.example/x.jpg'
  ];
  for (const bad of HOSTILE) {
    eq(mediaOf({ mediaUrls: [bad] }).urls, [], `refused: ${bad.slice(0, 42)}`);
  }
  eq(mediaOf({ mediaUrls: [R1, 'javascript:alert(1)', R2] }).urls, [R1, R2],
     'a hostile entry is dropped WITHOUT taking its honest siblings with it');
  eq(mediaOf({ mediaUrls: ['http://example.com/a.jpg'] }).urls, ['http://example.com/a.jpg'],
     'plain http is allowed — Twilio has served it, and refusing it would hide real evidence');
  eq(mediaOf({ mediaUrls: ['HTTPS://EXAMPLE.COM/A.JPG'] }).urls, ['HTTPS://EXAMPLE.COM/A.JPG'],
     'the scheme test is case-insensitive');
  eq(mediaOf({ mediaUrls: [TWILIO_EXPIRED] }).urls, [TWILIO_EXPIRED],
     'an expired Twilio fallback still passes the filter — it is dead, not hostile');

  section('PURE · mediaOf — silence is the wrong answer');
  // The operator is looking at EVIDENCE. If the text carried three photos and
  // two can be shown, the bubble has to say one is gone. Showing two quietly
  // is how a partial record becomes a complete-looking one.
  eq(mediaOf({ mediaCount: 3, mediaUrls: [R1, R2] }),
     { urls: [R1, R2], count: 3, missing: 1, lost: true },
     'count 3 with 2 urls → one missing, said out loud');
  eq(mediaOf({ mediaCount: 1, mediaUrls: [] }),
     { urls: [], count: 1, missing: 1, lost: true },
     'count 1 with no urls → the whole attachment is gone, said out loud');
  eq(mediaOf({ mediaCount: 4, mediaUrls: ['javascript:alert(1)'] }).missing, 4,
     'a refused url counts as missing — the rail must not silence the report');
  eq(mediaOf({ mediaCount: 2, mediaUrls: [R1, R2, R3] }).missing, 0,
     'more urls than count → never negative');
  eq(mediaOf({ mediaCount: 2, mediaUrls: [R1, R2, R3] }).lost, false,
     'more urls than count → nothing claimed lost');

  section('PURE · mediaOf — a count that is not a count');
  eq(mediaOf({ mediaCount: '2', mediaUrls: [R1] }).missing, 1, 'count as a numeric string is read');
  eq(mediaOf({ mediaCount: 'lots', mediaUrls: [R1] }).count, 0, 'count as junk text → 0, not NaN');
  eq(mediaOf({ mediaCount: 'lots', mediaUrls: [R1] }).lost, false, 'junk count never invents a loss');
  eq(mediaOf({ mediaCount: NaN, mediaUrls: [R1] }).count, 0, 'NaN count → 0');
  eq(mediaOf({ mediaCount: Infinity, mediaUrls: [R1] }).count, 0, 'Infinity count → 0');
  eq(mediaOf({ mediaCount: -5, mediaUrls: [] }).count, 0, 'negative count → 0, never a negative missing');
  eq(mediaOf({ mediaCount: -5, mediaUrls: [] }).lost, false, 'negative count claims no loss');
  eq(mediaOf({ mediaCount: 2.7, mediaUrls: [] }).count, 2, 'fractional count truncates');
  eq(mediaOf({ mediaCount: null, mediaUrls: [R1] }).count, 0, 'null count → 0');
  // MMS caps at 10 attachments; nothing legitimate exceeds it, but the shape
  // still has to be arithmetic rather than a crash.
  eq(mediaOf({ mediaCount: 10, mediaUrls: [] }).missing, 10, 'a full 10-attachment MMS, all gone');

  section('PURE · mediaOf — purity');
  const frozenIn = Object.freeze({ mediaCount: 2, mediaUrls: Object.freeze([R1, R2]) });
  throwsNot(() => mediaOf(frozenIn), 'a frozen message document does not throw');
  const src = [R1, R2];
  const outUrls = mediaOf({ mediaUrls: src }).urls;
  ok(outUrls !== src, 'the returned array is a new array, not the document field');
  outUrls.push('mutated');
  eq(src, [R1, R2], 'mutating the result does not reach back into the message document');

  section('PURE · addBroken / isBroken — the failed-URL ledger');
  const s0 = new Set();
  const s1 = addBroken(s0, R1);
  ok(s1 instanceof Set, 'addBroken returns a Set');
  ok(s1 !== s0, 'a real addition swaps identity — Svelte needs a new object to repaint');
  ok(s1.has(R1), 'the failed url is in the set');
  ok(!s0.has(R1), 'the original set is not mutated');
  const s2 = addBroken(s1, R1);
  ok(s2 === s1, 'adding the SAME url again returns the same set — a retrying <img> must not repaint the thread');
  const s3 = addBroken(s1, R2);
  ok(s3 !== s1 && s3.has(R1) && s3.has(R2), 'a second distinct failure adds without losing the first');
  ok(addBroken(s1, '') === s1, 'an empty url is not recorded');
  ok(addBroken(s1, null) === s1, 'a null url is not recorded');
  ok(addBroken(s1, undefined) === s1, 'an undefined url is not recorded');
  throwsNot(() => addBroken(null, R1), 'addBroken tolerates a non-Set (never throws)');
  ok(addBroken(null, R1) instanceof Set, 'addBroken on a non-Set still yields a usable Set');
  ok(addBroken(null, R1).has(R1), '...containing the url');

  ok(isBroken(s1, R1) === true, 'isBroken finds a recorded url');
  ok(isBroken(s1, R2) === false, 'isBroken is false for a url that has not failed');
  ok(isBroken(new Set(), R1) === false, 'isBroken on an empty set is false');
  ok(isBroken(null, R1) === false, 'isBroken tolerates a non-Set');
  ok(isBroken(undefined, R1) === false, 'isBroken tolerates undefined');
  ok(isBroken(s1, null) === false, 'isBroken tolerates a null url');
  // The set is keyed on the url, not on the message — the same rehosted photo
  // quoted into two threads goes dark in both, which is correct.
  ok(isBroken(addBroken(new Set(), R1), R1) === true, 'the ledger is keyed on the url itself');

  section('PURE · mediaAltFor — it is evidence, so it gets a sentence');
  eq(mediaAltFor('in', 0, 1, 'Marla Quinn'), 'Photo from Marla Quinn',
     'a single inbound photo names who sent it');
  eq(mediaAltFor('in', 0, 3, 'Marla Quinn'), 'Photo 1 of 3 from Marla Quinn',
     'one of several is numbered');
  eq(mediaAltFor('in', 2, 3, 'Marla Quinn'), 'Photo 3 of 3 from Marla Quinn',
     'the index is 1-based for the reader');
  eq(mediaAltFor('out', 0, 1, ''), 'Photo you sent', 'an outbound photo says so');
  eq(mediaAltFor('out', 1, 2, ''), 'Photo 2 of 2 you sent', 'outbound is numbered too');
  eq(mediaAltFor('in', 0, 1, ''), 'Photo from this number',
     'an unmatched number still gets a real sentence, not "image"');
  eq(mediaAltFor('in', 0, 1, null), 'Photo from this number', 'a null name falls back');
  eq(mediaAltFor('in', 0, 1, undefined), 'Photo from this number', 'an undefined name falls back');
  for (const [dir, i, n, who] of [['in', 0, 1, 'X'], ['out', 0, 1, ''], ['in', 4, 5, 'Y']]) {
    const alt = mediaAltFor(dir, i, n, who);
    ok(typeof alt === 'string' && alt.trim().length > 6,
       `alt is a real sentence, never empty (${dir} ${i + 1}/${n})`);
  }

  section('PURE · lostLine — plural-correct, and it never accuses');
  ok(/^An attachment came with this text/.test(lostLine(1)), 'one lost attachment is singular');
  ok(lostLine(2).startsWith('2 attachments'), 'two lost attachments is plural and counted');
  ok(lostLine(10).startsWith('10 attachments'), 'ten lost attachments is counted');
  for (const n of [1, 2, 3, 10]) {
    ok(lostLine(n).length > 20, `the lost line for ${n} is a sentence, not a code`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// PASS 2 — WIRING
// ═══════════════════════════════════════════════════════════════════════════
// The pure pass above can go on passing forever against helpers the template
// stopped calling. This reads the component source and asserts the bubble
// actually consults them — and, specifically, that the <img> that dies hands
// its url to the ledger the pure pass just proved.
function wiringPass() {
  section('WIRING · the bubble consults the helpers it is tested against');
  const src = fs.readFileSync(PANE, 'utf8');

  ok(src.includes('{@const media = mediaOf(m)}'),
     'the bubble derives its media from mediaOf(m)');
  ok(/\{#if media\.urls\.length\}/.test(src),
     'the tile grid is gated on media.urls.length');
  ok(/\{#if media\.lost\}/.test(src),
     'the "an attachment was not saved" line is gated on media.lost');
  ok(src.includes('lostLine(media.missing)'),
     'that line is rendered by lostLine, with the measured count');

  // THE DEAD-URL PATH. Two halves that have to meet: the <img> reports its own
  // failure, and the tile asks the ledger before rendering.
  ok(/onerror=\{\(\) => markMediaBroken\(url\)\}/.test(src),
     'a tile <img> that fails calls markMediaBroken(url)');
  ok(/brokenMedia = addBroken\(brokenMedia, url\)/.test(src),
     'markMediaBroken records it through addBroken (identity-swap, so the tile repaints)');
  ok(/\{#if isBroken\(brokenMedia, url\)\}/.test(src),
     'each tile asks isBroken BEFORE it renders an <img>');
  ok(/class="mms-gone"/.test(src),
     'the failed tile has an explanation element, not a broken-image glyph');

  // The photo-only case. `{#if m.body}` around the text span is the whole
  // reason a caption-less photo does not render an empty pill.
  ok(/\{#if m\.body\}<span class="bubble-text">/.test(src),
     'the text span is gated on m.body — a photo-only text renders no empty pill');
  ok(/\{#if !m\.body && !media\.urls\.length && !media\.lost\}/.test(src),
     'the "(empty message)" fallback fires ONLY when there is genuinely nothing');

  // Tap to open full size, and it has to be a real link: middle-click,
  // open-in-new-tab and save-image-as are how a photo reaches a dispute email.
  ok(/<a class="mms-tile" href=\{url\} target="_blank" rel="noopener noreferrer"/.test(src),
     'the tile is an <a href> to the full-size original, target=_blank, rel=noopener noreferrer');
  ok(/aria-label=\{mediaAlt\(m, i, media\.urls\.length\) \+ ' — open full size'\}/.test(src),
     'the link says what it opens');
  ok(/alt=\{mediaAlt\(m, i, media\.urls\.length\)\}/.test(src),
     'the <img> carries real alt text');
  ok(/loading="lazy"/.test(src), 'tiles are lazy — a long thread must not fetch every photo at once');

  // The render pass is a WINDOW, not a filter. If a body filter ever lands in
  // groupedMessages, a photo-only text stops existing on screen entirely —
  // the exact defect this scope was opened for.
  const grouped = src.slice(src.indexOf('const groupedMessages'), src.indexOf('const lastOutId'));
  ok(grouped.length > 100, 'found the groupedMessages block to inspect');
  ok(!/m\.body/.test(grouped),
     'groupedMessages does NOT filter on m.body — a photo-only text must reach the DOM');
  ok(/if \(!tsv\) continue;/.test(grouped),
     'the only thing groupedMessages drops is a message with no usable timestamp');

  // The four &&-m.body filters that are CORRECT and must stay: they pick the
  // newest message with text worth parsing — for the suggestion bar, the
  // drafted reply, which quick replies fit the moment, and which access or
  // pet notes the bar offers to save to the client's card.
  const brainFilters = (src.match(/m\.direction !== 'note' && m\.body/g) || []).length;
  ok(brainFilters === 4,
     'the smartParse brain filters are still exactly four — they read text, not photos',
     `found ${brainFilters}`);

  // Copy/Quote on a photo-only message: an enabled control that silently
  // copies "" is worse than no control.
  ok(/\{#if m\.body\}<button class="ma-btn" type="button" onclick=\{\(\) => copyMsg\(m\.body\)\}/.test(src),
     'Copy is hidden on a message with no text');
  ok(/\{#if !isOut && m\.body\}<button class="ma-btn" type="button" onclick=\{\(\) => quoteMsg\(m\.body\)\}/.test(src),
     'Quote is hidden on a message with no text');

  // CARBON: hover is a mouse treatment, and every tap target clears 44px.
  const css = src.slice(src.indexOf('.mms {'), src.indexOf('/* Run geometry'));
  ok(css.length > 100, 'found the .mms style block to inspect');
  ok(/@media \(hover: hover\) \{\s*\.mms-tile:hover/.test(css),
     'the tile hover sits behind (hover: hover) — iOS leaves an ungated :hover lit after a tap');
  ok(/\.mms-tile \{[^}]*min-height: 44px/s.test(css), 'a tile clears the 44px tap floor');
  ok(/\.mms-gone \{ min-height: 44px/.test(css), 'so does the failed-tile row');
  ok(!/gradient|box-shadow|text-transform: uppercase/.test(css),
     'no gradient, no glow, no uppercase in the media block');
}

// ═══════════════════════════════════════════════════════════════════════════
// PASS 3 — RENDER
// ═══════════════════════════════════════════════════════════════════════════

// A virtual module, so this test needs no fixture on disk and cannot be
// pointed at a real Firebase project by an env var. Everything is inert.
const FB_STUB_ID = '\0cwc-media:firebase-stub';
const FB_STUB_SRC = `
const noop = () => {};
export const initializeApp = () => ({ name: 'inbound-media-test' });
export const initializeFirestore = () => ({ type: 'stub-db' });
export const persistentLocalCache = () => ({});
export const persistentSingleTabManager = () => ({});
export const doc = (...a) => ({ path: a.slice(1).join('/') });
export const collection = (...a) => ({ path: a.slice(1).join('/') });
export const onSnapshot = () => noop;
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const getDoc = async () => ({ exists: () => false, data: () => null });
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
export const runTransaction = async () => {};
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const where = () => ({});
export const orderBy = () => ({});
export const limit = () => ({});
export const getAuth = () => ({ currentUser: null });
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const sendEmailVerification = async () => {};
export const signOut = async () => {};
export const onAuthStateChanged = () => noop;
export const onIdTokenChanged = () => noop;
export const getStorage = () => ({});
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const getMetadata = async () => ({});
export const deleteObject = async () => {};
export const listAll = async () => ({ items: [], prefixes: [] });
`;

const firebaseStub = {
  name: 'cwc-inbound-media-firebase-stub',
  enforce: 'pre',
  resolveId(id) { return /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_STUB_ID : null; },
  load(id) { return id === FB_STUB_ID ? FB_STUB_SRC : null; }
};

// The minimum browser this component touches during a server render. NOT a
// DOM: `document` stays undefined on purpose so every `typeof document` guard
// takes its no-DOM path instead of half-simulating a browser this test does
// not have.
function installMinimalGlobals() {
  const noop = () => {};
  if (!globalThis.location) {
    globalThis.location = {
      hash: '#/comms', pathname: '/', search: '', host: 'localhost',
      origin: 'http://localhost', href: 'http://localhost/'
    };
  }
  if (!globalThis.window) {
    globalThis.window = {
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: () => true,
      innerHeight: 900,
      matchMedia: () => ({
        matches: false, media: '',
        addEventListener: noop, removeEventListener: noop,
        addListener: noop, removeListener: noop
      }),
      clearInterval: (id) => clearInterval(id),
      clearTimeout: (id) => clearTimeout(id),
      get location() { return globalThis.location; }
    };
  }
}

// ─── the thread ─────────────────────────────────────────────────────────────
// Hand-built to the exact shape functions/index.js writes at the inbound
// transaction (direction / body / mediaCount / mediaUrls / twilioSid / from /
// to / ts / status), plus the `id` the store's spread adds.
const DAY = '2026-07-30T';
const msg = (id, over) => ({
  id,
  direction: 'in',
  body: '',
  from: '+17055551212',
  to: '+17055619500',
  status: 'received',
  ...over
});

const THREAD_MESSAGES = [
  // The canary. If the thread survives everything below, this is still here.
  msg('m-plain', { body: 'Hi Sam, are you around Thursday?', ts: DAY + '14:00:00Z' }),

  // ── THE HEADLINE CASE ── a customer photographs a cracked pane and sends
  // it with no caption at all. This is the message that was invisible.
  msg('m-photo-only', { mediaCount: 1, mediaUrls: [R1], ts: DAY + '14:20:00Z' }),

  // Caption + two shots.
  msg('m-body-media', {
    body: 'Cracked pane on the back slider — see both angles',
    mediaCount: 2, mediaUrls: [R2, R3], ts: DAY + '14:40:00Z'
  }),

  // A dead link: the rehost fell back to the raw Twilio url and it has since
  // expired. Renders as a tile here (SSR cannot fire onerror); the point of
  // this row is that its presence does not take the thread down.
  msg('m-dead', { mediaCount: 1, mediaUrls: [TWILIO_EXPIRED], ts: DAY + '15:00:00Z' }),

  // Partial loss: three came, one survived.
  msg('m-lost', {
    body: 'and the gate',
    mediaCount: 3, mediaUrls: [R4], ts: DAY + '15:20:00Z'
  }),

  // Every hostile / malformed shape at once, in one document.
  msg('m-hostile', {
    mediaCount: 'four',
    mediaUrls: ['javascript:alert(document.cookie)', null, '', '   ', { u: R1 }, 42],
    ts: DAY + '15:40:00Z'
  }),

  // Total loss: Twilio said an attachment came and we kept nothing.
  msg('m-allgone', { mediaCount: 2, mediaUrls: [], ts: DAY + '16:00:00Z' }),

  // Outbound with a photo — different alt text, and the dark bubble's own
  // hairline overrides.
  msg('m-out-photo', {
    direction: 'out', body: '', status: 'delivered',
    mediaCount: 1, mediaUrls: [R1], ts: DAY + '16:20:00Z'
  }),

  // An internal note in the middle of it all. Notes take a different row and
  // must not sprout a photo grid.
  msg('m-note', { direction: 'note', body: 'Quoted $180 for the pane', author: 'Sam', ts: DAY + '16:40:00Z' }),

  // Genuinely empty: no body, no media, no claim of media. Rare, but it exists
  // and it is the ONE case that earns the "(empty message)" line.
  msg('m-nothing', { ts: DAY + '17:00:00Z' })
];

const ACTIVE_THREAD = {
  id: 'th_marla',
  phone: '+17055551212',
  matchedName: 'Marla Quinn',
  matchedKind: 'client',
  matchedId: 'c_marla',
  unread: 0,
  lastTs: DAY + '17:00:00Z'
};

// ─── html helpers ───────────────────────────────────────────────────────────
// Svelte escapes `&` in attribute values, so a tokened download URL appears as
// `?alt=media&amp;token=…`. Check both spellings rather than pretending the
// raw one is what lands in the markup.
const escAttr = (s) => s.replace(/&/g, '&amp;');
const hasUrl = (html, url) => html.includes(url) || html.includes(escAttr(url));

// Svelte's scoped styles inject a build-specific hash class into every class
// attribute (`class="mms svelte-ps7rac solo"`), and its position moves with
// the compiler. Match the class as a WORD inside the attribute rather than
// pinning the whole string, or this suite starts failing on a Svelte bump
// that changed nothing an operator can see.
const hasClass = (frag, cls) =>
  new RegExp(`class="[^"]*\\b${cls.replace(/[-]/g, '\\-')}\\b[^"]*"`).test(frag);

// Everything the renderer emitted for one message. `data-mid` is not the first
// attribute on the row element, so anchor on the element that OPENS the row:
// walk back from the data-mid to its own `<div`, and stop at the `<div` that
// opens the next row.
function rowFor(html, id) {
  const at = html.indexOf(`data-mid="${id}"`);
  if (at < 0) return '';
  const start = html.lastIndexOf('<div ', at);
  const nextAt = html.indexOf('data-mid="', at + 10);
  const end = nextAt < 0 ? html.length : html.lastIndexOf('<div ', nextAt);
  return html.slice(start < 0 ? 0 : start, end > start ? end : html.length);
}

const stripTags = (html) =>
  html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ')
      .trim();

async function renderPass(server, mod) {
  section('RENDER · booting the app against the real module graph');

  const { render } = await server.ssrLoadModule('svelte/server');
  const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
  const commsMod = await server.ssrLoadModule('/src/lib/comms.svelte.js');

  storeMod.setCurrentUser({
    uid: 'media-owner', email: 'owner@example.com', displayName: 'Owner',
    role: 'owner', claims: { role: 'owner' }
  });
  storeMod.startSubscription();
  const deadline = Date.now() + 8000;
  while (storeMod.store.loadState !== 'ready' && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 20));
  }
  if (!ok(storeMod.store.loadState === 'ready',
          "the store reached 'ready' before rendering",
          `stuck at '${storeMod.store.loadState}'`)) return;

  const { comms } = commsMod;
  comms.activeThreadId = ACTIVE_THREAD.id;
  comms.activeMessages = THREAD_MESSAGES;
  comms.messagesLoadState = 'ready';
  comms.pendingSends = [];
  comms.threads = [ACTIVE_THREAD];

  let html = '';
  try {
    html = render(mod.default, { props: { activeThread: ACTIVE_THREAD } }).body;
  } catch (e) {
    if (STACK) console.log(e.stack);
    ok(false, 'ConversationPane rendered a thread carrying photos without throwing',
       `${e.message}${STACK ? '' : '  (re-run with --stack)'}`);
    return;
  }
  ok(html.length > 500, 'ConversationPane painted a thread carrying photos');
  if (DUMP) console.log('\n' + html + '\n');

  const text = stripTags(html);

  // ── the question this scope was opened for ────────────────────────────────
  section('RENDER · does a PHOTO-ONLY message render AT ALL?');
  const photoOnly = rowFor(html, 'm-photo-only');
  ok(photoOnly !== '', 'the photo-only message reached the DOM (data-mid="m-photo-only")');
  ok(hasClass(photoOnly, 'bubble-row'), '...as a real bubble row');
  ok(/<img\b/.test(photoOnly), '...carrying an <img>');
  ok(hasUrl(photoOnly, R1), '...whose src is the rehosted Storage url');
  ok(hasClass(photoOnly, 'mms'), '...inside the .mms grid');
  ok(hasClass(photoOnly, 'solo'), 'a lone photo takes the single-column .solo layout');
  ok(!hasClass(photoOnly, 'with-text'),
     'with no caption it does not carry the with-text spacing');
  ok(!photoOnly.includes('bubble-text'),
     'NO empty text span — the bubble is the photo, not a blank pill beside it');
  ok(!photoOnly.includes('bubble-empty'),
     'it is NOT reported as "(empty message)" — the photo is the message');
  ok(!/class="mms-lost"/.test(photoOnly), 'nothing is claimed lost — count 1, url 1');

  section('RENDER · tap to open full size, and alt text that means something');
  ok(/<a class="mms-tile[^"]*" href="/.test(photoOnly), 'the tile is an anchor, not a div');
  ok(hasUrl(photoOnly, R1) && photoOnly.includes('href="'), '...pointing at the full-size original');
  ok(photoOnly.includes('target="_blank"'), '...opening in a new tab');
  ok(photoOnly.includes('rel="noopener noreferrer"'), '...with noopener noreferrer');
  ok(photoOnly.includes('alt="Photo from Marla Quinn"'),
     'the alt names the customer who sent it, not "image"');
  ok(photoOnly.includes('open full size'), 'the link tells a screen reader what it opens');
  ok(photoOnly.includes('loading="lazy"'), 'the tile is lazy-loaded');
  ok(photoOnly.includes('decoding="async"'), 'and decoded off the main thread');

  // No <img> anywhere in this thread may ship without alt text. This is
  // evidence; an unlabelled photo is unreadable to anyone using a screen
  // reader and unsearchable to everyone else.
  const imgs = html.match(/<img\b[^>]*>/g) || [];
  ok(imgs.length >= 5, `every photo in the thread rendered a tile (${imgs.length} <img> tags)`);
  const unlabelled = imgs.filter(t => !/\salt="[^"]+"/.test(t));
  ok(unlabelled.length === 0, 'every <img> in the thread carries non-empty alt text',
     unlabelled.slice(0, 2).join('\n      '));

  section('RENDER · a message with BODY AND MEDIA renders both');
  const both = rowFor(html, 'm-body-media');
  ok(both !== '', 'the captioned message reached the DOM');
  ok(hasClass(both, 'bubble-text'), 'the caption span is present');
  ok(stripTags(both).includes('Cracked pane on the back slider'), '...and holds the customer\u2019s words');
  ok(hasUrl(both, R2), 'the first photo is present');
  ok(hasUrl(both, R3), 'the second photo is present');
  eq((both.match(/<img\b/g) || []).length, 2, 'both photos rendered, not one');
  ok(hasClass(both, 'with-text'),
     'the grid carries .with-text so the photos sit below the caption, not against it');
  ok(!hasClass(both, 'solo'), 'two photos take the two-column grid, not .solo');
  ok(both.includes('alt="Photo 1 of 2 from Marla Quinn"'), 'the first photo is numbered in its alt');
  ok(both.includes('alt="Photo 2 of 2 from Marla Quinn"'), 'the second photo is numbered in its alt');
  ok(both.indexOf('bubble-text') < both.indexOf('class="mms'),
     'the caption comes BEFORE the photos in the document order a screen reader walks');

  section('RENDER · a DEAD URL does not break the thread');
  const dead = rowFor(html, 'm-dead');
  ok(dead !== '', 'the message holding an expired Twilio link still rendered');
  ok(hasUrl(dead, TWILIO_EXPIRED), 'its url is emitted as-is — it is dead, not hostile');
  ok(/<img\b/.test(dead), 'it renders a tile that will report its own failure at runtime');
  // The whole point: everything AFTER the dead row is still on screen.
  for (const id of ['m-lost', 'm-hostile', 'm-allgone', 'm-out-photo', 'm-note', 'm-nothing']) {
    ok(rowFor(html, id) !== '', `...and ${id} — every message after it — still rendered`);
  }
  ok(rowFor(html, 'm-plain') !== '', '...and the plain text before it is untouched');
  ok(text.includes('Hi Sam, are you around'), 'the canary message is still readable');
  ok(hasClass(html, 'composer'),
     'the composer below the thread is still there — the pane did not half-render');
  // The photo markup sits inside the same bubble as the scheduling highlights.
  // If it ever swallowed them, the one-tap booking this app is built around
  // would go quiet in exactly the threads that carry evidence.
  const plain = rowFor(html, 'm-plain');
  ok(hasClass(plain, 'sched-hit'),
     'smartParse still highlights "Thursday" — the media block did not swallow the segment pass');
  ok(stripTags(plain).includes('Thursday'), '...and the phrase is still readable');

  section('RENDER · a hostile url never reaches an href or an src');
  const hostile = rowFor(html, 'm-hostile');
  ok(hostile !== '', 'the message carrying only hostile urls still rendered — it is not hidden');
  ok(!/javascript:/i.test(html), 'NO javascript: anywhere in the rendered thread');
  ok(!/vbscript:/i.test(html), 'no vbscript: anywhere');
  ok(!/\bdata:text\/html/i.test(html), 'no data:text/html anywhere');
  ok(!/<img\b/.test(hostile), 'the hostile message renders no <img> at all');
  ok(!hasClass(hostile, 'mms-tile'), 'and no tile grid');

  section('RENDER · silence is the wrong answer — a partial loss says so');
  const lost = rowFor(html, 'm-lost');
  const lostText = stripTags(lost);
  ok(lost !== '', 'the partially-lost message rendered');
  ok(hasUrl(lost, R4), 'the one photo that survived is shown');
  ok(hasClass(lost, 'mms-lost'), 'and the loss line is rendered');
  ok(lostText.includes('attachments came with this text'),
     'it says attachments came and were not saved');
  ok(/\b2 attachments\b/.test(lostText), 'it says HOW MANY are missing (3 claimed, 1 kept)');
  ok(lostText.includes('still be in your phone'),
     'and tells the operator where the originals may still be');
  ok(/class="mms-lost[^"]*\bwith-text\b/.test(lost),
     'the loss line is spaced off the caption above it');

  const allgone = rowFor(html, 'm-allgone');
  ok(allgone !== '', 'a message whose attachments ALL failed to keep still renders');
  ok(!/<img\b/.test(allgone), '...with no tile');
  ok(hasClass(allgone, 'mms-lost'), '...and the loss line instead');
  ok(!allgone.includes('bubble-empty'),
     '...and it is NOT called an empty message — an attachment really did arrive');

  section('RENDER · outbound photos, notes, and the genuinely empty');
  const out = rowFor(html, 'm-out-photo');
  ok(out !== '', 'an outbound photo renders');
  ok(out.includes('alt="Photo you sent"'), '...with alt text that says who sent it');
  ok(hasClass(out, 'out'), '...in the outbound bubble');
  ok(hasUrl(out, R1), '...carrying its url');

  const note = rowFor(html, 'm-note');
  ok(note !== '', 'the internal note still renders');
  ok(hasClass(note, 'note-row'), '...as a note row');
  ok(!/<img\b/.test(note), '...and grows no photo grid');
  ok(stripTags(note).includes('Quoted $180 for the pane'), '...with its text intact');

  const nothing = rowFor(html, 'm-nothing');
  ok(nothing !== '', 'a genuinely empty message renders');
  ok(nothing.includes('bubble-empty'), '...and THIS is the one that says "(empty message)"');
  ok(stripTags(nothing).includes('(empty message)'), '...in words');
  ok(!/<img\b/.test(nothing), '...with no tile');

  section('RENDER · the thread is whole');
  const rows = (html.match(/data-mid="/g) || []).length;
  eq(rows, THREAD_MESSAGES.length,
     `every one of the ${THREAD_MESSAGES.length} messages reached the DOM — none was filtered out`);
  const tiles = (html.match(/<a class="mms-tile\b/g) || []).length;
  eq(tiles, 6, 'six renderable photos across the thread (1 + 2 + 1 dead + 1 partial + 1 outbound)');
  ok(!/undefined/.test(text), 'no "undefined" leaked into anything the operator reads');
  ok(!/\[object Object\]/.test(text), 'no "[object Object]" leaked into anything the operator reads');
  ok(!/NaN/.test(text), 'no NaN leaked into anything the operator reads');
}

// ═══════════════════════════════════════════════════════════════════════════
async function main() {
  installMinimalGlobals();

  const server = await createServer({
    root: V2_ROOT,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: [firebaseStub, svelte()]
  });

  try {
    const mod = await server.ssrLoadModule('/src/lib/comms/ConversationPane.svelte');
    await purePass(mod);
    wiringPass();
    await renderPass(server, mod);
  } catch (e) {
    if (STACK) console.log(e.stack);
    ok(false, 'the suite itself could not run', e.message);
  } finally {
    await server.close();
  }

  console.log('');
  console.log('─'.repeat(72));
  if (failures.length) {
    console.log(`FAILED — ${passed} passed, ${failures.length} failed:`);
    for (const f of failures) console.log(`  ✗ ${f}`);
    console.log('─'.repeat(72));
    process.exit(1);
  }
  console.log(`PASSED — ${passed} assertions.`);
  console.log('  Inbound MMS photos render: photo-only, caption+photos, partial loss,');
  console.log('  total loss, hostile urls refused, dead url survivable.');
  console.log('  BROWSER: the <img> onerror path is UNVERIFIED-IN-BROWSER — a server');
  console.log('  render fetches nothing. Its two halves are covered by PURE + WIRING.');
  console.log('─'.repeat(72));
}

main().catch((e) => { console.error(e); process.exit(1); });
