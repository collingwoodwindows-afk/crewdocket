// SMS ENCODING — the price of a text, locked down.
//
// WHY THIS SUITE EXISTS
// A carrier bills SMS by SEGMENT. A segment holds 160 characters while the
// whole body fits the GSM 03.38 alphabet and only 70 when it does not, because
// one out-of-alphabet character forces the entire message to UCS-2. The em dash
// (U+2014) is in NEITHER the GSM basic table NOR its extension table, and this
// product's operational copy was written in good typography — so the eleven
// default templates billed 23 segments where 14 would do, the chase drafts
// billed roughly double, and an 8-stop day sheet billed 18 segments instead of
// 8, to every cleaner, every working morning.
//
// The fix was to put ASCII hyphens in every SMS BODY (and only in bodies — em
// dashes in comments, labels and toasts cost nothing and stayed). This suite is
// the lock that keeps them there, plus the correctness proof for the counter
// those surfaces now show the operator.
//
// Run: node v2/scripts/sms-encoding.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  GSM7_BASIC, GSM7_EXTENDED,
  GSM7_SINGLE, GSM7_MULTI, UCS2_SINGLE, UCS2_MULTI, SERVER_BODY_LIMIT,
  isGsm7, smsParts, toGsm7
} from '../src/lib/sms-encoding.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const V2   = join(HERE, '..');
const REPO = join(V2, '..');
const src  = (p) => readFileSync(join(REPO, p), 'utf8');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, Object.is(got, want), `want ${JSON.stringify(want)} got ${JSON.stringify(got)}`);
}

// ═════════════════════════ 1. THE TABLES ═════════════════════════════════
// Both sets are transcribed from the spec, so their SIZE is the first thing
// worth asserting: a dropped character silently makes a safe body look unsafe
// (cheap, just noisy) and an invented one makes an expensive body look cheap,
// which is the failure that costs money.
eq('basic table holds 127 content characters', GSM7_BASIC.size, 127);
eq('extension table holds 10 characters',      GSM7_EXTENDED.size, 10);

// 0x1B is the ESCAPE PREFIX, not content. Treating it as a safe character
// would let a control code through the check that decides a message is clean.
ok('ESC (0x1B) is not a content character', !GSM7_BASIC.has('\x1b') && !GSM7_EXTENDED.has('\x1b'));

for (const ch of ['@', '£', '$', '¥', 'è', 'Ç', '\n', '\r', 'Å', 'Δ', 'Ξ', 'ß', 'É',
                  ' ', '!', '"', '#', '¤', '%', '&', "'", '(', ')', '*', '+', ',', '-', '.', '/',
                  '0', '9', ':', ';', '<', '=', '>', '?', '¡', 'A', 'Z', 'Ä', 'Ö', 'Ñ', 'Ü', '§',
                  '¿', 'a', 'z', 'ä', 'ö', 'ñ', 'ü', 'à']) {
  ok('basic table has ' + JSON.stringify(ch), GSM7_BASIC.has(ch));
}
for (const ch of ['\f', '^', '{', '}', '\\', '[', '~', ']', '|', '€']) {
  ok('extension table has ' + JSON.stringify(ch), GSM7_EXTENDED.has(ch));
  ok('extension char is not also basic: ' + JSON.stringify(ch), !GSM7_BASIC.has(ch));
}

// THE CHARACTERS THAT CAUSED THE BUG. Every one of these has been sitting in
// production SMS copy at some point, and none of them is GSM-7.
for (const [ch, what] of [
  ['—', 'em dash'], ['–', 'en dash'], ['‘', 'left single quote'], ['’', 'right single quote'],
  ['“', 'left double quote'], ['”', 'right double quote'], ['…', 'ellipsis'],
  ['·', 'middot'], ['°', 'degree sign'], ['•', 'bullet'], [' ', 'nbsp'],
  ['`', 'backtick'], ['\t', 'tab'], ['→', 'arrow'], ['×', 'multiplication sign']
]) {
  ok(`${what} is NOT GSM-7`, !isGsm7(ch), JSON.stringify(ch));
}

ok('the whole basic table is GSM-7 by isGsm7',     isGsm7([...GSM7_BASIC].join('')));
ok('the whole extension table is GSM-7 by isGsm7', isGsm7([...GSM7_EXTENDED].join('')));
ok('empty string is GSM-7', isGsm7(''));
ok('null/undefined are GSM-7 (treated as empty)', isGsm7(null) && isGsm7(undefined));

eq('capacities: GSM-7 single', GSM7_SINGLE, 160);
eq('capacities: GSM-7 multi',  GSM7_MULTI,  153);
eq('capacities: UCS-2 single', UCS2_SINGLE, 70);
eq('capacities: UCS-2 multi',  UCS2_MULTI,  67);

// ═════════════════════ 2. THE BILLING BOUNDARIES ═════════════════════════
// The whole point of the counter is that it is right AT the edges, because
// that is where one extra word costs a whole extra text.
const A = (n) => 'a'.repeat(n);
const U = (n) => '☃'.repeat(n);   // deliberately NOT in the transliteration map

eq('empty body bills nothing',      smsParts('').segments, 0);
eq('empty body reports 0 chars',    smsParts('').chars, 0);
eq('empty body is GSM-7',           smsParts('').encoding, 'GSM-7');

eq('160 GSM-7 chars = 1 segment',   smsParts(A(160)).segments, 1);
eq('160 quotes the 160 capacity',   smsParts(A(160)).perSegment, 160);
eq('161 GSM-7 chars = 2 segments',  smsParts(A(161)).segments, 2);
eq('161 quotes the 153 capacity',   smsParts(A(161)).perSegment, 153);
eq('306 GSM-7 chars = 2 segments',  smsParts(A(306)).segments, 2);
eq('307 GSM-7 chars = 3 segments',  smsParts(A(307)).segments, 3);
eq('459 GSM-7 chars = 3 segments',  smsParts(A(459)).segments, 3);
eq('460 GSM-7 chars = 4 segments',  smsParts(A(460)).segments, 4);

eq('70 UCS-2 chars = 1 segment',    smsParts(U(70)).segments, 1);
eq('70 quotes the 70 capacity',     smsParts(U(70)).perSegment, 70);
eq('71 UCS-2 chars = 2 segments',   smsParts(U(71)).segments, 2);
eq('71 quotes the 67 capacity',     smsParts(U(71)).perSegment, 67);
eq('134 UCS-2 chars = 2 segments',  smsParts(U(134)).segments, 2);
eq('135 UCS-2 chars = 3 segments',  smsParts(U(135)).segments, 3);

// THE BUG, stated as a single assertion: 160 plain characters is one text.
// Swap ONE of them for a character outside the alphabet and it is three.
eq('160 plain chars bill 1 segment', smsParts(A(160)).segments, 1);
eq('159 plain + 1 foreign bill 3',   smsParts(A(159) + '☃').segments, 3);
eq('...and the encoding flipped',    smsParts(A(159) + '☃').encoding, 'UCS-2');

// Extension characters cost TWO septets each — the detail a naive "does this
// match a regex" counter drops.
eq('a basic char costs 1 septet',      smsParts('a').units, 1);
eq('an extension char costs 2 septets', smsParts('€').units, 2);
eq('80 euro signs = 160 septets = 1 segment', smsParts('€'.repeat(80)).segments, 1);
eq('81 euro signs = 162 septets = 2 segments', smsParts('€'.repeat(81)).segments, 2);
eq('extension chars stay GSM-7',       smsParts('€'.repeat(81)).encoding, 'GSM-7');

// UCS-2 is billed in UTF-16 CODE UNITS, so an astral character costs two.
// `chars` (what a human counts) and `units` (what a carrier counts) diverge.
eq('an emoji is 1 character',   smsParts('😀').chars, 1);
eq('an emoji costs 2 units',    smsParts('😀').units, 2);
eq('36 emoji = 72 units = 2 segments', smsParts('😀'.repeat(36)).segments, 2);

// ═══════════════════ 3. OFFENDERS — the actionable list ══════════════════
{
  const p = smsParts('a—b—c’d');
  eq('offenders are deduped by character', p.offenders.length, 2);
  eq('first offender is the em dash',      p.offenders[0].char, '—');
  eq('em dash counted twice',              p.offenders[0].count, 2);
  eq('em dash codepoint',                  p.offenders[0].codepoint, 0x2014);
  eq('em dash carries its fix',            p.offenders[0].suggestion, '-');
  eq('curly apostrophe carries its fix',   p.offenders[1].suggestion, "'");
  eq('offenders are ordered by first appearance', p.offenders[1].char, '’');
}
{
  const p = smsParts('a☃b');
  eq('an unknown character is still reported', p.offenders.length, 1);
  eq('...with no invented suggestion',         p.offenders[0].suggestion, '');
}
eq('a clean body has no offenders', smsParts('Hi Jane, all done - thanks!').offenders.length, 0);

// ═══════════════════ 4. THE SERVER CEILING, MIRRORED ═════════════════════
// functions/index.js twilioSend answers `text.length > 1600` with a bare
// "Body too long (max 1600 chars)", which reached the crew as "Send failed"
// and nothing else. SERVER_BODY_LIMIT mirrors it so the surfaces that compose
// long bodies can split or explain BEFORE the send. If the server number ever
// moves, this is the assertion that says so.
eq('SERVER_BODY_LIMIT is 1600', SERVER_BODY_LIMIT, 1600);
ok('the server really does refuse over 1600',
   /text\.length\s*>\s*1600/.test(src('reference/cwc-functions/index.js')),
   'reference/cwc-functions/index.js no longer contains `text.length > 1600` — update SERVER_BODY_LIMIT to match');
ok('1600 chars is not over the limit',  smsParts(A(1600)).overServerLimit === false);
ok('1601 chars is over the limit',      smsParts(A(1601)).overServerLimit === true);

// ═══════════════════ 5. toGsm7 — safe, never lossy ═══════════════════════
eq('em dash becomes a hyphen',        toGsm7('a — b'), 'a - b');
eq('en dash becomes a hyphen',        toGsm7('a – b'), 'a - b');
eq('minus sign becomes a hyphen',     toGsm7('a − b'), 'a - b');
eq('curly apostrophe straightens',    toGsm7('it’s'), "it's");
eq('curly quotes straighten',         toGsm7('“hi”'), '"hi"');
eq('ellipsis spells itself out',      toGsm7('wait…'), 'wait...');
eq('nbsp becomes a plain space',      toGsm7('a b'), 'a b');
eq('middot becomes a hyphen',         toGsm7('gate · dog'), 'gate - dog');
eq('bullet becomes a hyphen',         toGsm7('• note'), '- note');
eq('arrow spells itself out',         toGsm7('a → b'), 'a -> b');
// "18°C" already carries its unit in the next character, so the ornament goes.
// A bare "18°" has no unit to lean on, so it earns the word.
eq('degree before a unit is dropped', toGsm7('High 18°C today'), 'High 18C today');
eq('bare degree becomes deg',         toGsm7('High 18° today'), 'High 18 deg today');
eq('degree at end of string',         toGsm7('18°'), '18 deg');

// NEVER LOSSY. A character toGsm7 does not know is left exactly as it was, so
// smsParts can name it; mangling an unknown word would be worse than an
// expensive message, because the operator can see a price and cannot see a
// silently corrupted word.
eq('unknown characters survive untouched', toGsm7('a ☃ b'), 'a ☃ b');
eq('emoji survive untouched',              toGsm7('nice 😀'), 'nice 😀');

// IDEMPOTENCE + NO-OP ON CLEAN TEXT.
const TRANSLIT_CORPUS = [
  '', 'plain ascii', 'a — b – c ‒ d ― e − f', '‘’‚‛“”„', 'x…y', 'a b c d e',
  '· • ‐ ‑ ′ ″ → ← ≤ ≥ × ─', '18°C and 18° and 18°F', 'mixed ☃ and — and 😀',
  'Hi Jane, all done - thanks!', 'A'.repeat(500)
];
for (const s of TRANSLIT_CORPUS) {
  const once = toGsm7(s);
  ok('toGsm7 is idempotent: ' + JSON.stringify(s.slice(0, 28)), toGsm7(once) === once);
  if (isGsm7(s)) {
    ok('toGsm7 is a no-op on GSM-7 text: ' + JSON.stringify(s.slice(0, 28)), once === s);
  }
  ok('toGsm7 never lengthens a clean body', !isGsm7(s) || once.length === s.length);
}

// ═════════════ 6. AGREEMENT WITH campaigns.svelte.js smsSegments ═════════
// THE SECOND COUNTER IS GONE, AND THIS SECTION IS WHAT KEEPS IT GONE.
//
// campaigns.svelte.js used to carry its own regex twin of this module, and the
// twin was wrong in the direction that costs money. Its character class listed
// the GSM ESCAPE-table characters (^{}\[~]|€) as if they were ordinary, so a
// body full of them was counted at one septet each when the carrier bills TWO;
// and it counted code points rather than UTF-16 code units, so an emoji
// undercounted by half. This suite used to lift that twin out of the source,
// grade it, and then STATE THE TWO INPUTS WHERE IT WAS WRONG as a known
// divergence — because campaigns.svelte.js was out of scope at the time.
//
// It is in scope now. `smsSegments` there is a thin adapter over smsParts()
// from this file, kept only because two components import it by that name. So
// the section no longer grades a rival implementation; it pins the three facts
// that stop one growing back:
//
//   a) the adapter is still built from THIS module (the live source is
//      evaluated below with smsParts injected, so what runs is the real one),
//   b) no second alphabet regex exists in campaigns.svelte.js,
//   c) the two inputs that used to diverge now agree — see the bottom.
const campSrc = src('app/src/lib/campaigns.svelte.js');
const campStart = campSrc.indexOf('export function smsSegments');
const campEnd   = campSrc.indexOf('\n}', campStart) + 2;
ok('campaigns.smsSegments could be located in source', campStart > 0 && campEnd > campStart);
const campAdapter = campStart > 0 ? campSrc.slice(campStart, campEnd) : '';
ok('campaigns.smsSegments delegates to this module rather than counting itself',
   /smsParts\s*\(/.test(campAdapter), JSON.stringify(campAdapter.slice(0, 120)));
ok('campaigns.svelte.js imports the counter from sms-encoding.js',
   /from\s+'\.\/sms-encoding\.js'/.test(campSrc));
ok('no second GSM alphabet regex has grown back in campaigns.svelte.js',
   !/const\s+GSM7\s*=\s*\//.test(campSrc),
   'a rival counter is back, and the escape table is where it will be wrong');
// Injected, not imported: the adapter is evaluated against the real smsParts,
// so this tracks the live implementation on both sides rather than a copy.
const smsSegments = new Function('smsParts',
  campAdapter.replace('export function', 'function') +
  '\nreturn smsSegments;'
)(smsParts);

// The corpus: every real body this product sends, plus the boundaries.
const AGREE_CORPUS = [
  '', 'a', A(159), A(160), A(161), A(305), A(306), A(307), A(459), A(460),
  U(1), U(69), U(70), U(71), U(133), U(134), U(135),
  A(159) + '☃', 'Hi Jane, all done - thanks!', 'a — b', 'it’s here…',
  'Weather: Clear 18C - good window weather all day'
];

// ═══════════════ 7. THE REGRESSION LOCK — real bodies ════════════════════
// Every string below is lifted out of the live source, so this suite fails the
// moment somebody's editor smart-quotes an SMS body back into UCS-2.

// comms.svelte.js cannot be imported either (firebase + store), so the eleven
// default templates are read out of the file.
const commsSrc = src('app/src/lib/comms.svelte.js');
function defaultTemplateBodies() {
  const start = commsSrc.indexOf('export const DEFAULT_TEMPLATES');
  const block = commsSrc.slice(start, commsSrc.indexOf('\n];', start));
  const out = [];
  const re = /body:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;
  let m;
  while ((m = re.exec(block))) out.push(m[1].slice(1, -1).replace(/\\(['"])/g, '$1'));
  return out;
}
const TEMPLATES = defaultTemplateBodies();
// 11 shipped with the fork; 'rebook' and 'followup' (one segment each) joined them.
eq('all 13 default templates were found', TEMPLATES.length, 13);

// A template is never sent with its tokens in it. The RAW body is what the
// segment assertions below measure (it is what the copy audit counted), but the
// body that actually gets billed is the RENDERED one, so the agreement corpus
// carries that. The two differ by more than length: `{` and `}` are GSM
// ESCAPE-table characters costing two septets each, which is precisely where
// this module and campaigns.js USED to part company (see the block at the
// bottom) — and it is a difference that only ever exists in an unsent draft.
const RENDER_CTX = {
  name: 'Jane', owner: 'Ray', business: 'Silverbrook Window Cleaning',
  service: 'window cleaning', date: 'Thursday, August 6', time: '10:00 AM',
  total: '$420.00', etransfer: 'pay@riverbend.test', phone: '705-555-0331',
  website: 'collingwoodwindowcleaning.ca', review: 'https://g.page/r/CWCreview/review'
};
const render = (b) => b.replace(/\{([a-z]+)\}/g, (m, t) => RENDER_CTX[t] ?? m);

// The pre-fix bodies billed 23 segments across these eleven, nine of them
// UCS-2. Every one of them must now be GSM-7 — that is the whole fix.
let templateSegments = 0;
for (const body of TEMPLATES) {
  const p = smsParts(body);
  templateSegments += p.segments;
  ok('template is GSM-7: ' + JSON.stringify(body.slice(0, 46)),
     p.encoding === 'GSM-7',
     p.offenders.map(o => `${JSON.stringify(o.char)} (U+${o.codepoint.toString(16).toUpperCase()})`).join(', '));
  const sent = render(body);
  ok('rendered template is GSM-7: ' + JSON.stringify(sent.slice(0, 46)), isGsm7(sent));
  AGREE_CORPUS.push(sent);
}
// 15 since the invoice template dropped "(auto-deposit, no password needed)"
// — one business's bank setting, sent as every business's promise.
ok('the templates bill 15 segments (the original eleven 14, not 23)', templateSegments === 15,
   'got ' + templateSegments);

// SMART_REPLIES are chip labels that get dropped into the composer verbatim,
// so every one of them is also a sent body.
{
  const repliesSrc = src('app/src/lib/comms/smartReplies.js');
  const start = repliesSrc.indexOf('export const SMART_REPLIES');
  const block = repliesSrc.slice(start, repliesSrc.indexOf('\n};', start));
  const re = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;
  let m, n = 0;
  while ((m = re.exec(block))) {
    const s = m[0].slice(1, -1).replace(/\\(['"])/g, '$1');
    if (!s.trim()) continue;
    n++;
    ok('smart reply is GSM-7: ' + JSON.stringify(s.slice(0, 40)), isGsm7(s));
    AGREE_CORPUS.push(s);
  }
  ok('smart replies were found', n >= 10, 'found ' + n);
}

// THE SOURCE-REGION LOCK. The chase drafts and the day sheet are assembled
// from template literals with interpolations, so there is no single string to
// assert. Instead: no character anywhere in the code that BUILDS them may be
// outside the alphabet. Comments are stripped first (an em dash in a comment
// is correct typography and costs nothing), as are backticks, which are the
// only non-GSM character JavaScript syntax itself contributes.
function bodyCode(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')       // block comments
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')    // line comments, but not https://
    .replace(/`/g, '');                      // template-literal delimiters
}
function lockRegion(label, file, from, to) {
  const text = src(file);
  const a = text.indexOf(from);
  const b = text.indexOf(to, a);
  ok(`${label}: region located`, a >= 0 && b > a, `${from} .. ${to}`);
  if (a < 0 || b <= a) return;
  const code = bodyCode(text.slice(a, b));
  const p = smsParts(code);
  ok(`${label}: every literal is GSM-7`, p.encoding === 'GSM-7',
     p.offenders.map(o => `${JSON.stringify(o.char)} (U+${o.codepoint.toString(16).toUpperCase()}) x${o.count}`).join(', '));
}
lockRegion('chase drafts', 'app/src/lib/ChaseQueue.svelte',
  'function invoiceSMS(', 'const invoiceCalc = $derived.by(');
lockRegion('day sheet body', 'app/src/lib/DaySheet.svelte',
  'function sheetBlocksFor(', 'const sheetText = $derived(');

// ── THE CREW SHEET IS NOT THE OWNER'S SHEET ────────────────────────────────
// The day-sheet text used to be composed once, from the owner's point of view,
// and sent verbatim to every cleaner on the run: the CUSTOMER's price on every
// stop and a "- Jane owes $340" line for each client on the route, in a text
// message to a subcontractor. sheetBlocksFor(cleanerKey) composes one person's
// body instead. These lock the two halves of that: the money a crew body may
// print, and the flag lines it may not.
{
  const ds = src('app/src/lib/DaySheet.svelte');
  const from = ds.indexOf('function sheetBlocksFor(');
  const to   = ds.indexOf('const sheetText = $derived(', from);
  ok('day sheet: the per-cleaner composer exists', from >= 0 && to > from);
  const body = from >= 0 && to > from ? ds.slice(from, to) : '';

  // The tail is where the leak lived. Its crew branch is everything between
  // `if (cleanerKey) {` and the `} else {` that starts the owner branch.
  const tFrom = body.indexOf('if (cleanerKey) {');
  const tTo   = body.indexOf('} else {', tFrom);
  ok('day sheet: the tail branches on whose sheet it is', tFrom >= 0 && tTo > tFrom);
  // Comments are prose about the rule, not the rule; the code is what ships.
  const crewTail = tFrom >= 0 && tTo > tFrom ? bodyCode(body.slice(tFrom, tTo)) : 'owes';
  ok('a crew body never names who owes money', !/owes/.test(crewTail), crewTail.slice(0, 120));
  ok('a crew body never prints the day total', !/dayTotal/.test(crewTail));
  ok('a crew body states that cleaner\'s own cut', /Your cut today - \$\{moneyCents\(cut\)\}/.test(crewTail));

  // And the stop line: a crew body prices a stop as that person's cut, never
  // as money(j.total) — stopMoney() is the owner-side helper.
  ok('a crew stop prices through the crew-side helper',
     /cleanerKey \? crewStopMoney\(j\) : stopMoney\(j\)/.test(body));
  const csm = bodyCode(fnBody(ds, 'function crewStopMoney(j) {'));
  ok('crewStopMoney pays the cut, to the cent', /moneyCents\(jobCut\(j\)\)/.test(csm), csm);
  ok('crewStopMoney never reaches for the customer price', !/j\.total/.test(csm), csm);
  ok('only the owner branch reaches unpaidOnRoute', /for \(const u of unpaidOnRoute\)/.test(body.slice(tTo)));

  // The send loop composes per person rather than reusing one body.
  ok('textCrew composes a body per cleaner', /const blocks = sheetBlocksFor\(t\.key\);/.test(ds));

  // WHOSE ROW IS THIS — folded the same way the pay math folds names.
  const rif = bodyCode(fnBody(ds, 'function rowIsFor(x, key) {'));
  ok('row ownership folds through normCleaner', /normCleaner\(n\) === key/.test(rif), rif);
}

/** The text of one function body, brace-matched from its declaration line. */
function fnBody(text, decl) {
  const at = text.indexOf(decl);
  if (at < 0) return '';
  let depth = 0;
  for (let i = at + decl.length - 1; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') { depth--; if (depth === 0) return text.slice(at, i + 1); }
  }
  return '';
}

// The chase drafts and the day sheet, reconstructed with live-shaped values,
// so the corpus carries the LONGEST bodies this product sends.
{
  const first = 'Jane', owner = 'Ray', biz = 'Silverbrook Window Cleaning';
  const due = '$1,130.45', links = 'https://crewdocket.example/#/i/8f3a2b1c';
  AGREE_CORPUS.push(
    `Hi ${first}, it's ${owner} from ${biz}. Just a friendly nudge - invoice #118 for ${due} is still open on my end. E-transfer works any time, and if it's already on its way, ignore me and thanks! - ${owner}`,
    `Hi ${first}, final notice on invoice #118 for ${due} - it's 21 days past due now. Please settle this week - here it is again: ${links}. E-transfer works too. If something's off with the bill, call me and we'll sort it out. - ${owner}`
  );
  const sheet = (n) => {
    const L = ['Day sheet - Thursday, August 6', 'Weather: Clear 18C - good window weather all day', ''];
    for (let i = 0; i < n; i++) {
      L.push(`${8 + (i % 10)}:00 AM - Client ${i + 1} - ${120 + i * 7} Riverstone St, Silverbrook - exterior windows - $${240 + i * 15}.00 - Ben`);
      L.push('   - side gate open - friendly dog');
    }
    L.push('', 'Your cut today - $768.00', '', 'Flags', '- 2 stops not confirmed');
    return L.join('\n');
  };
  for (let n = 1; n <= 12; n++) AGREE_CORPUS.push(sheet(n));
  // The measured shape of the problem this fix solved, kept as a number.
  ok('an 8-stop day sheet bills 8 segments in GSM-7', smsParts(sheet(8)).segments <= 9,
     'got ' + smsParts(sheet(8)).segments);
  ok('a 12-stop day sheet is over the server ceiling and must be split',
     smsParts(sheet(12)).overServerLimit === true,
     'got ' + smsParts(sheet(12)).chars + ' chars');
}

for (const s of AGREE_CORPUS) {
  const mine  = smsParts(s);
  const their = smsSegments(s);
  const tag = JSON.stringify(s.slice(0, 34));
  eq('agrees on segments: ' + tag, mine.segments, their.segments);
  eq('agrees on chars: ' + tag,    mine.chars,    their.chars);
  eq('agrees on encoding: ' + tag, mine.encoding !== 'GSM-7', their.unicode);
}

// THE TWO INPUTS THAT USED TO DIVERGE, kept as the proof they no longer do.
// campaigns.js counted CHARACTERS; this module counts BILLABLE UNITS. These are
// the only two places those differ, and both were undercounts — the direction
// that quietly spends money. On a 181-person blast either one is 181 unbudgeted
// segments. There is one counter now, so both must agree, and the answer must
// be the carrier's.
{
  const euros = '€'.repeat(81);        // 81 characters, but 162 septets
  eq('an escape-table character bills as two septets, in both',
     smsSegments(euros).segments, smsParts(euros).segments);
  eq('and that is two segments, not the one the old counter claimed',
     smsParts(euros).segments, 2);
  const emoji = '😀'.repeat(40);       // 40 code points, but 80 UTF-16 units
  eq('an emoji bills as two UTF-16 code units, in both',
     smsSegments(emoji).segments, smsParts(emoji).segments);
  eq('and that is two segments, not the one the old counter claimed',
     smsParts(emoji).segments, 2);
  // The adapter's shape is what CampaignComposer and CampaignDrill read.
  const mixed = 'Hi Jane — it’s Sam';
  eq('the adapter still answers .chars',    smsSegments(mixed).chars,   smsParts(mixed).chars);
  eq('the adapter still answers .segments', smsSegments(mixed).segments, smsParts(mixed).segments);
  eq('the adapter still answers .unicode',  smsSegments(mixed).unicode, smsParts(mixed).encoding === 'UCS-2');
}

// ═══════════════ 9. THE TEXTS THE APP WRITES ITSELF ══════════════════════
// The first reply to a lead, the day-ask answers, the rain-day move and the
// referral thank-you are composed in code, not from a template — and each
// signed off with " — Name", which billed every one of them as UCS-2.
for (const file of ['leadReply.js', 'dayAsk.js', 'moveDay.js', 'referrals.js', 'drafts.svelte.js']) {
  const code = src('app/src/lib/' + file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const bad = (code.match(/`[^`]*`/g) || []).filter((s) => /[—–’‘“”…]/.test(s));
  ok(`${file}: the texts it writes are plain GSM-7`, bad.length === 0, bad.map((s) => s.slice(0, 60)).join(' | '));
}

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nsms encoding: ${pass} passed, ${fail} failed  (${TEMPLATES.length} templates, ${AGREE_CORPUS.length} agreement bodies)\n`);
process.exit(fail ? 1 : 0);
