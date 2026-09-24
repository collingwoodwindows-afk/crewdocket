#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// credit-meter.test.mjs — THE BLIND SPOT THAT COST THE FALL BLAST
// ═══════════════════════════════════════════════════════════════════════════
//
// WHAT HAPPENED, AS THE THING THIS SUITE GUARDS
// ─────────────────────────────────────────────
// Sam pressed send on 229 recipients. Twilio ran out of credit partway
// through and began answering every `messages.create` with error 20003, whose
// `message` field is the single word "Authenticate". The campaign runner
// caught it exactly the way it catches a wrong phone number — counted a
// failure, slept its throttle, asked again — and did that for the rest of the
// list. Fourteen people never got the message. The progress bar ran to
// 229/229. Sam found out from a report, days later.
//
// Two separate failures, and this suite covers both:
//
//   1. NOTHING TOLD HIM WHAT WAS AVAILABLE. The composer could say what a
//      blast COSTS — it has said so, correctly, in segments at the real
//      Ontario all-in rate, since before this wave. It had nothing at all to
//      say about the balance, and a blank reads as "fine".
//   2. NOTHING DISTINGUISHED "this account is dead" FROM "this number is
//      bad". Both directions of that mistake are expensive: treat an account
//      failure as per-recipient and you burn the blast; treat a bad number as
//      account-level and you abandon a healthy one over one typo.
//
// WHAT IS UNDER TEST AS REAL SHIPPED CODE
// ───────────────────────────────────────
//   · v2/src/lib/sms-encoding.js   imported directly. It is a leaf with no
//                                  imports, which is why a plain-node suite
//                                  can run it with no bundler.
//   · functions/metering.js        `require`d for real through createRequire.
//                                  It is declared LEAF/REQUIRES NOTHING and
//                                  holds to it, so this works with no
//                                  credentials, no emulator and no network.
//   · v2/src/lib/CampaignComposer.svelte — read as TEXT. §5 greps it, which
//     proves the surface exists and nothing about how it renders. That
//     limitation is stated rather than blurred: a grep cannot prove a
//     component paints, and no test in this repo can. The composer's cost and
//     balance rendering is UNVERIFIED IN A BROWSER.
//
// WHY §1 READS TWO FILES OFF DISK
// ───────────────────────────────
// The classification tables exist twice — in `functions/metering.js` (the
// meter, a separate deploy bundle) and in `v2/src/lib/sms-encoding.js` (the
// browser, where the campaign runner actually is). Neither can import the
// other; there is no build step in functions/. A rule living in two files is
// the shape that destroyed 27 leads on 2026-05-15, so §1 asserts the two
// copies are identical, code for code and pattern for pattern. Edit one, edit
// both, or go red.
//
// Run: node v2/scripts/credit-meter.test.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

import {
  SEND_FAILURE_CLASSES, SEND_FAILURE_CODES, SEND_FAILURE_HTTP,
  ACCOUNT_FATAL_PATTERNS, RECIPIENT_PATTERNS, SEND_STREAK_HALT,
  classifySendFailure, newSendGuard, guardSendOk, guardSendFailed,
  TWILIO_BALANCE, RUN_HALT_WIRING,
  blastCost, smsParts, formatSegmentCost,
  SEGMENT_COST_CAD, SEGMENT_COST_CAD_LOW
} from '../src/lib/sms-encoding.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const V2   = join(HERE, '..');
const REPO = join(V2, '..');
const src  = (p) => readFileSync(join(REPO, p), 'utf8');
const require_ = createRequire(import.meta.url);
const meter = require_(join(REPO, 'functions', 'metering.js'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, Object.is(got, want), `want ${JSON.stringify(want)} got ${JSON.stringify(got)}`);
}
function same(name, got, want) {
  ok(name, JSON.stringify(got) === JSON.stringify(want),
     `want ${JSON.stringify(want)} got ${JSON.stringify(got)}`);
}
const sig = (patterns) => patterns.map((r) => r.source + '/' + r.flags);

// ═══════════════════════════════════════════════════════════════════════════
// §1 · THE TWIN — two files, one table
// ═══════════════════════════════════════════════════════════════════════════

same('account codes are identical in both files',
     SEND_FAILURE_CODES.account, meter.SEND_FAILURE_CODES.account);
same('throttle codes are identical in both files',
     SEND_FAILURE_CODES.throttle, meter.SEND_FAILURE_CODES.throttle);
same('recipient codes are identical in both files',
     SEND_FAILURE_CODES.recipient, meter.SEND_FAILURE_CODES.recipient);
same('the HTTP status table is identical in both files',
     SEND_FAILURE_HTTP, meter.SEND_FAILURE_HTTP);
same('the account-fatal patterns are identical in both files',
     sig(ACCOUNT_FATAL_PATTERNS), sig(meter.ACCOUNT_FATAL_PATTERNS));
same('the per-recipient patterns are identical in both files',
     sig(RECIPIENT_PATTERNS), sig(meter.RECIPIENT_PATTERNS));
eq('the streak threshold is identical in both files',
   SEND_STREAK_HALT, meter.SEND_STREAK_HALT);
same('the class enum is identical in both files',
     SEND_FAILURE_CLASSES, meter.SEND_FAILURE_CLASSES);

// The classes must not overlap. A code in two lists is a code whose verdict
// depends on iteration order, which is not a rule, it is a coincidence.
{
  const seen = new Map();
  let dupes = 0;
  for (const cls of ['account', 'throttle', 'recipient']) {
    for (const c of SEND_FAILURE_CODES[cls]) {
      if (seen.has(c)) { dupes++; failures.push(`code ${c} is in both ${seen.get(c)} and ${cls}`); }
      seen.set(c, cls);
    }
  }
  ok('no error code appears in two classes', dupes === 0);
  ok('every code is a numeric string', [...seen.keys()].every((c) => /^\d{5}$/.test(c)));
}

// The receipt-side table and the send-side table answer different questions
// and must not be confused. 30034 (unregistered A2P sender) arrives on a
// delivery receipt minutes after the send — halting a run on it would halt
// long after the sends it describes had already left the building.
{
  const sendSide = new Set([
    ...SEND_FAILURE_CODES.account,
    ...SEND_FAILURE_CODES.throttle,
    ...SEND_FAILURE_CODES.recipient
  ]);
  ok('30034 is a RECEIPT code and stays out of the send-time table', !sendSide.has('30034'));
  ok('30032 is a RECEIPT code and stays out of the send-time table', !sendSide.has('30032'));
  ok('the receipt table still knows 30034', meter.BLOCKED_ERROR_CODES.has('30034'));
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 · THE HALT — every remaining send will fail identically
// ═══════════════════════════════════════════════════════════════════════════
// THE EXACT STRING THE FALL BLAST RECEIVED, and the reason it has to be
// matched as a string rather than as a code: functions/index.js twilioSend
// answers `{ok:false, error: err.message}`, which strips Twilio's `code` and
// HTTP `status`. A 20003 reaches the browser as seven letters.

{
  const authn = classifySendFailure(new Error('Authenticate'));
  eq('"Authenticate" — the Fall blast, verbatim — is account-level', authn.class, 'account');
  eq('and it HALTS the run', authn.halt, true);
  ok('and it names what matched', authn.matched.startsWith('pattern:'));
  same('both files classify it the same way',
       [authn.class, authn.halt],
       [meter.classifySendFailure(new Error('Authenticate')).class,
        meter.classifySendFailure(new Error('Authenticate')).halt]);
}

const ACCOUNT_CASES = [
  ['Authenticate',                                    'Twilio 20003, verbatim'],
  ['Authentication Error - invalid username',         'the longer 20003 wording'],
  ['20003',                                           'the bare code'],
  [{ code: 20003, message: 'Authenticate' },          'code carried through'],
  [{ code: 20005, message: 'Account not active' },    'suspended account'],
  [{ code: 21606, message: 'The From number is not a valid, SMS-capable number' }, 'dead From number'],
  [{ code: 21408, message: 'Permission to send has not been enabled for the region' }, 'geo permissions'],
  [{ status: 402, message: 'Payment Required' },      'HTTP 402 — the money one'],
  [{ status: 401, message: 'nope' },                  'HTTP 401'],
  ['Account is suspended',                            'suspension, in words'],
  ['Insufficient funds on the account',               'out of credit, in words'],
  ['Twilio credentials not configured',               'index.js 503'],
  ['send auth not configured',                        'index.js 503'],
  ['SMS backend not deployed — run firebase deploy',  'comms.svelte.js'],
  ['SMS backend offline — run firebase deploy',       'comms.svelte.js'],
  ['Not signed in',                                   'comms.svelte.js'],
  ['No signal — message queued',                      'the phone, not the account'],
  ['Body too long (max 1600 chars)',                  'one body, every recipient'],
  ['unauthorized',                                    'index.js 401'],
  ['invalid token',                                   'index.js 401']
];
for (const [err, why] of ACCOUNT_CASES) {
  const c = classifySendFailure(err);
  ok(`HALTS: ${why}`, c.class === 'account' && c.halt === true,
     `got class=${c.class} halt=${c.halt}`);
  const m = meter.classifySendFailure(err);
  ok(`  and the server agrees: ${why}`, m.class === c.class && m.halt === c.halt,
     `server got ${m.class}/${m.halt}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// §3 · THE CONTINUE — one bad number is not one dead account
// ═══════════════════════════════════════════════════════════════════════════
// Getting THIS half wrong is the opposite failure and just as expensive: a
// blast abandoned at recipient 3 because someone typed a landline in 2019.

const RECIPIENT_CASES = [
  [{ code: 21211, message: "The 'To' number is not a valid phone number" }, 'invalid number'],
  [{ code: 21610, message: 'The message From/To pair violates a blacklist rule.' }, 'STOP, with the code'],
  ['The message From/To pair violates a blacklist rule.', 'STOP, code stripped — the common shape'],
  [{ code: 21614, message: "'To' number is not a valid mobile number" }, 'not a mobile'],
  [{ code: 30006, message: 'Landline or unreachable carrier' }, 'landline'],
  [{ code: 30005, message: 'Unknown destination handset' }, 'dead number'],
  [{ code: 21612, message: 'not currently reachable via SMS' }, 'unreachable'],
  ['Missing toPhone or body', 'a record with no number on it'],
  ['That is a landline', 'landline, in words']
];
for (const [err, why] of RECIPIENT_CASES) {
  const c = classifySendFailure(err);
  ok(`KEEPS GOING: ${why}`, c.class === 'recipient' && c.halt === false,
     `got class=${c.class} halt=${c.halt}`);
  const m = meter.classifySendFailure(err);
  ok(`  and the server agrees: ${why}`, m.class === c.class && m.halt === c.halt,
     `server got ${m.class}/${m.halt}`);
}

const THROTTLE_CASES = [
  [{ code: 20429, message: 'Too Many Requests' }, '20429'],
  [{ status: 429, message: 'slow down' },         'HTTP 429'],
  [{ code: 21611, message: 'queue is full' },     'queued-message maximum'],
  [{ code: 31206, message: 'Rate exceeded' },     '31206']
];
for (const [err, why] of THROTTLE_CASES) {
  const c = classifySendFailure(err);
  ok(`BACKS OFF, does not halt: ${why}`, c.class === 'throttle' && c.halt === false,
     `got class=${c.class} halt=${c.halt}`);
}

// An error nobody has seen classifies as unknown and does NOT halt on its own.
{
  const c = classifySendFailure('ECONNRESET while talking to something');
  eq('an unrecognised error is `unknown`', c.class, 'unknown');
  eq('and does not halt a run by itself', c.halt, false);
  const empty = classifySendFailure(null);
  eq('a null error does not throw and does not halt', empty.halt, false);
  eq('an empty error is unknown', empty.class, 'unknown');
}

// ═══════════════════════════════════════════════════════════════════════════
// §4 · THE STREAK GUARD — the account failure nobody has seen yet
// ═══════════════════════════════════════════════════════════════════════════

{
  // Five identical unrecognised failures in a row is one condition repeating.
  const g = newSendGuard();
  let halted = null;
  for (let i = 0; i < 10 && !halted; i++) {
    const v = guardSendFailed(g, 'ECONNRESET', i);
    if (v.halt) halted = v;
  }
  ok('five identical unknown failures in a row halt the run', !!halted);
  eq('and it halts on exactly the fifth, not later', halted && halted.stoppedAt, SEND_STREAK_HALT);
  ok('and the reason names the recipient it stopped on',
     !!halted && /recipient 5/.test(halted.reason), halted && halted.reason);
}
{
  // A successful send between them clears it. The line demonstrably works.
  const g = newSendGuard();
  let halted = false;
  for (let i = 0; i < 40; i++) {
    if (i % 3 === 0) { guardSendOk(g); continue; }
    if (guardSendFailed(g, 'ECONNRESET', i).halt) halted = true;
  }
  ok('a success in between clears the streak — no halt', !halted);
}
{
  // THE ONE THAT WOULD HAVE ABANDONED A GOOD BLAST. Twilio's 21610 message
  // contains neither "STOP" nor the number 21610, so with `code` stripped it
  // matches nothing obvious. Without RECIPIENT_PATTERNS it lands in `unknown`,
  // and ten opted-out numbers in a row on a cold list would halt the run.
  const g = newSendGuard();
  let halted = false;
  for (let i = 0; i < 12; i++) {
    if (guardSendFailed(g, 'The message From/To pair violates a blacklist rule.', i).halt) halted = true;
  }
  ok('twelve consecutive opt-outs do NOT abandon the blast', !halted);
}
{
  // Nor do twelve consecutive bad numbers.
  const g = newSendGuard();
  let halted = false;
  for (let i = 0; i < 12; i++) {
    if (guardSendFailed(g, { code: 21211, message: 'invalid' }, i).halt) halted = true;
  }
  ok('twelve consecutive invalid numbers do NOT abandon the blast', !halted);
}
{
  // Nor does a long rate-limited stretch.
  const g = newSendGuard();
  let halted = false;
  for (let i = 0; i < 30; i++) {
    if (guardSendFailed(g, { code: 20429, message: 'Too Many Requests' }, i).halt) halted = true;
  }
  ok('a long rate-limited stretch does NOT abandon the blast', !halted);
}
{
  // THE FALL BLAST, REPLAYED. 229 recipients, credit gone at index 214.
  const g = newSendGuard();
  let stop = null;
  for (let i = 0; i < 229 && !stop; i++) {
    if (i < 214) { guardSendOk(g); continue; }
    const v = guardSendFailed(g, new Error('Authenticate'), i);
    if (v.halt) stop = v;
  }
  ok('the Fall blast stops on the FIRST refusal, not the last', !!stop);
  eq('and it names recipient 215 — 1-based, the roster row a person reads',
     stop && stop.stoppedAt, 215);
  eq('215 sent, 14 never went out', 229 - (stop ? stop.stoppedAt : 0) + 1 - 1, 14);
  ok('and the reason is a sentence, not a code',
     !!stop && stop.reason.length > 30 && /Stopped at recipient 215/.test(stop.reason),
     stop && stop.reason);
  ok('the guard remembers the halt for the record',
     !!g.halted && g.halted.stoppedAt === 215);
  same('the server-side guard agrees, step for step', (() => {
    const gg = meter.newSendGuard();
    for (let i = 0; i < 214; i++) meter.guardSendOk(gg);
    const v = meter.guardSendFailed(gg, new Error('Authenticate'), 214);
    return [v.halt, v.stoppedAt, v.class];
  })(), [true, 215, 'account']);
}

// ═══════════════════════════════════════════════════════════════════════════
// §5 · THE COMPOSER — cost before the click, and the balance beside it
// ═══════════════════════════════════════════════════════════════════════════
// A GREP, AND ONLY A GREP. It proves the surface is in the file. It cannot
// prove the component paints, that the copy is legible at 375px, or that the
// panel appears when a run halts. Those are UNVERIFIED IN A BROWSER.

{
  const composer = src('v2/src/lib/CampaignComposer.svelte');

  ok('the composer imports the segment counter, not a character count',
     /import\s*\{[^}]*smsParts[^}]*\}\s*from\s*'\.\/sms-encoding\.js'/s.test(composer));
  ok('the composer states the balance from the shared declaration',
     /TWILIO_BALANCE/.test(composer));
  ok('the balance appears in the cost block as its own row',
     /<dt>Balance<\/dt>/.test(composer));
  ok('the composer states the cost before the send button',
     /<dt>All in<\/dt>/.test(composer) && /costLabel/.test(composer));
  ok('a stopped run gets a panel, not just a toast',
     /haltNotice/.test(composer) && /cc-halt/.test(composer));
  ok('the stop panel names the recipient a resume starts from',
     /Resume from/.test(composer));
  ok('the stop panel warns against re-running the whole list',
     /texts them twice/.test(composer));
  // The sticker rate appears ONCE, in the comment explaining why the composer
  // does not use it. It must never reach the markup — a rendered $0.0083
  // understates an Ontario blast by half.
  ok('the sticker rate is only ever discussed in a comment, never rendered',
     composer.split('</script>')[1] === undefined || !/0\.0083/.test(composer.split('</script>')[1]));
  ok('the rate the operator reads comes from the shared band constant',
     /SEGMENT_COST_CAD\.toFixed\(3\)/.test(composer));
  ok('breakpoints stay on the design law (720 / 960 only, plus the two that predate it)',
     [...composer.matchAll(/@media\s*\(max-width:\s*(\d+)px\)/g)]
       .map((m) => Number(m[1])).every((w) => [560, 720, 860, 960].includes(w)));
}

// The declaration itself must be a sentence, not a blank. This is the whole
// point of §2 of the scope: an unknown balance shown as nothing is what let
// the Fall blast happen.
{
  eq('the balance is declared UNREADABLE, honestly', TWILIO_BALANCE.readable, false);
  ok('and it carries an operator-facing line rather than an empty string',
     typeof TWILIO_BALANCE.line === 'string' && TWILIO_BALANCE.line.length > 20);
  ok('and the line says it cannot be read, in words',
     /can'?t be read|cannot be read/i.test(TWILIO_BALANCE.line), TWILIO_BALANCE.line);
  ok('and it names the fix, so this is a task and not a shrug',
     /twilioBalance/.test(TWILIO_BALANCE.fix));
  ok('the server-side declaration agrees it is unreadable',
     meter.BALANCE_READ.readable === false);
  ok('and names the same fix', /twilioBalance/.test(meter.BALANCE_READ.fix));
}

// ═══════════════════════════════════════════════════════════════════════════
// §5b · THE HANDOFF — the halt mechanism exists; the loop that calls it does not
// ═══════════════════════════════════════════════════════════════════════════
// STATED PLAINLY BECAUSE IT IS THE LIMIT OF THIS WAVE. `runCampaign` lives in
// campaigns.svelte.js, which belongs to another owner. Everything above is the
// mechanism and the surface; the three-line call inside the send loop is the
// only part not yet in the tree. Until it lands, an account-level failure is
// classified correctly by code that nothing calls, and the run still walks the
// whole list. This assertion is here so the gap cannot be quietly forgotten.

{
  const runner = src('v2/src/lib/campaigns.svelte.js');
  const wired = /guardSendFailed/.test(runner);
  ok('the wiring recipe names the file, the function and the fields',
     RUN_HALT_WIRING.file === 'v2/src/lib/campaigns.svelte.js' &&
     RUN_HALT_WIRING.fn === 'runCampaign' &&
     RUN_HALT_WIRING.imports.includes('guardSendFailed'));
  ok('the server records the twilioSend response widening it wants, without doing it',
     meter.SEND_FAILURE_WIRING.file === 'functions/index.js' &&
     /err\.code/.test(meter.SEND_FAILURE_WIRING.why));
  ok('the composer reads the halt fields whether or not the runner writes them yet',
     /record\.halt/.test(src('v2/src/lib/CampaignComposer.svelte')));
  if (!wired) {
    console.log('  NOTE: campaigns.svelte.js does not call guardSendFailed yet — the halt is ' +
                'not live in the send loop. See RUN_HALT_WIRING in v2/src/lib/sms-encoding.js.');
  } else {
    ok('the runner clears the streak on a successful send', /guardSendOk/.test(runner));
    ok('the runner stamps the stop onto the record', /record\.halt\s*=/.test(runner));
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §6 · WHAT A BLAST COSTS — segments, never messages, never the sticker
// ═══════════════════════════════════════════════════════════════════════════

{
  eq('the all-in rate is the top of the measured Ontario band', SEGMENT_COST_CAD, 0.018);
  eq('and the low edge is the bottom of it', SEGMENT_COST_CAD_LOW, 0.016);
  ok('neither edge is the $0.0083 sticker',
     SEGMENT_COST_CAD !== 0.0083 && SEGMENT_COST_CAD_LOW !== 0.0083);

  // The rate table in functions/metering.js is sourced independently (blended
  // from two carrier tables). It must land inside the band this app quotes, or
  // one of the two is telling an operator a number the other disputes.
  const caOut = meter.RATES.sms.out.CA;
  ok('the meter\'s blended CA band sits inside the band the app quotes',
     caOut.low >= SEGMENT_COST_CAD_LOW - 0.0005 && caOut.low <= SEGMENT_COST_CAD + 0.0005,
     `meter low ${caOut.low}`);
  ok('and its high edge does too',
     caOut.high >= SEGMENT_COST_CAD_LOW && caOut.high <= SEGMENT_COST_CAD + 0.0005,
     `meter high ${caOut.high}`);
}

{
  // 229 people, a plain one-segment body. The Fall blast's own arithmetic.
  const plain = 'Hi Jane - Sam here. Snow clearing is booking up for the season. Want a quote?';
  const c = blastCost(plain, 229);
  eq('a plain body is one segment a person', c.perPerson, 1);
  eq('229 people is 229 segments', c.segments, 229);
  eq('at the all-in rate that is $4.12', c.label, '$4.12');
  ok('and the low edge of the band is lower', c.low < c.high);
  eq('the low edge reads as money too', c.lowLabel, '$3.66');

  // ONE EM DASH. The bug sms-encoding.js exists for, priced across 229 people.
  const dashed = plain.replace(' - ', ' — ');
  const d = blastCost(dashed, 229);
  eq('one em dash flips the whole body to unicode', d.encoding, 'UCS-2');
  eq('and that is two segments a person, not one', d.perPerson, 2);
  eq('which doubles the blast', d.segments, 458);
  ok('and the price with it', d.high > c.high * 1.9);
}

{
  // blastCost must agree with the counter the composer already showed, or the
  // review screen and the footer would quote two numbers for one blast.
  const bodies = [
    '', 'x', 'a'.repeat(160), 'a'.repeat(161), '€'.repeat(81), '😀'.repeat(40),
    'Hi {name} — your clean is Thursday.', 'a'.repeat(1600)
  ];
  let agree = 0;
  for (const b of bodies) {
    const parts = smsParts(b);
    const c = blastCost(b, 37);
    if (c.perPerson === parts.segments &&
        c.segments === parts.segments * 37 &&
        c.label === formatSegmentCost(parts.segments * 37)) agree++;
  }
  eq('blastCost and smsParts agree on every body', agree, bodies.length);

  eq('an empty body costs nothing and says so', blastCost('', 200).label, '$0.00');
  eq('zero recipients cost nothing', blastCost('hello', 0).segments, 0);
  eq('a negative head count is floored, not negated', blastCost('hello', -5).segments, 0);
  eq('a junk head count does not produce NaN', blastCost('hello', 'lots').segments, 0);
}

{
  // Sub-cent totals must never render as "$0.00" — free is the one thing a
  // price may not imply. One segment is $0.018, which rounds to $0.02 and is
  // therefore printable; there is no sub-cent SMS total at this rate, and that
  // is worth pinning: if the rate ever drops below a cent a segment, the
  // "under $0.01" branch starts firing and this test says which.
  eq('one segment prints as real money, not free', formatSegmentCost(1), '$0.02');
  eq('and blastCost carries the same label', blastCost('hi', 1).label, '$0.02');
  eq('zero prints as zero, not as "under a cent"', formatSegmentCost(0), '$0.00');
  ok('the sub-cent branch exists for the day the rate falls below a cent',
     SEGMENT_COST_CAD >= 0.01);
}

// ═══════════════════════════════════════════════════════════════════════════
// §7 · THE SEGMENT COUNTER IS THE SAME COUNTER ON BOTH SIDES
// ═══════════════════════════════════════════════════════════════════════════
// The composer estimates before the send; functions/metering.js counts after
// it. If those two disagreed, the estimate an operator approved would not be
// the number he was billed against.

{
  const corpus = [
    '', 'Hi', 'a'.repeat(70), 'a'.repeat(160), 'a'.repeat(161), 'a'.repeat(306),
    '€', '€'.repeat(81), '😀', '😀'.repeat(40),
    'Hi {name} — it’s Sam', 'Ω'.repeat(100), '\n\n\n', '{}[]~|^\\'
  ];
  let agree = 0;
  for (const b of corpus) {
    if (meter.smsSegments(b).segments === smsParts(b).segments) agree++;
    else failures.push(`segment count differs on ${JSON.stringify(b.slice(0, 20))}: ` +
      `meter ${meter.smsSegments(b).segments} vs app ${smsParts(b).segments}`);
  }
  eq('the pre-send estimate and the post-send meter count identically', agree, corpus.length);
}

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\ncredit meter: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
