#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// campaign-tracking.test.mjs — WATCHING A BLAST GO OUT, AND KNOWING WHAT IT DID
// ═══════════════════════════════════════════════════════════════════════════
//
// THE JOB THIS GUARDS
// ───────────────────
// A 2014 Toolcat and a new snow-clearing service, sold to 181 window-cleaning
// customers who have never bought snow. One text each, one press of Send, no
// recall. CampaignDrill.svelte is the two instruments around that press: the
// live panel while it is in flight, and the ledger for the weeks afterwards.
//
// WHAT IS ACTUALLY UNDER TEST, AND WHAT IS A FIXTURE — STATED, NOT BLURRED
// ───────────────────────────────────────────────────────────────────────
// UNDER TEST as the real shipped code: `smsParts`, `segmentCostCAD` and
// `formatSegmentCost` from `v2/src/lib/sms-encoding.js`. Those three functions
// produce every dollar figure the drill shows, they are IMPORTED here rather
// than reimplemented, and section 2 drives them with the actual snow-launch
// copy at the actual head count.
//
// A FIXTURE: the two snow bodies themselves, and the head count. The numbers
// they produce ($6.52 for the lot blast, $16.29 for the same words written
// with em dashes) are measurements OF THOSE FIXTURES.
//
// SOURCE ASSERTIONS, everywhere else. `roster`, `stats`, `live`, `ledger` and
// `retryable` are `$derived` runes inside a Svelte component that reads the
// store, the live Firestore thread cache and the job book — a plain-node suite
// cannot evaluate them, and this repo configures no jsdom, so a suite that
// needed one would not run, and a suite that does not run certifies nothing.
// So the rules those runes must obey are asserted against the source, in the
// same shape as surfaces.test.mjs and route-guards.test.mjs.
//
// WHAT THIS SUITE CANNOT SEE — say it out loud, do not let it rot into a claim:
//   · Nothing about a phone. No viewport, no touch, no safe-area inset. Every
//     mobile statement here is UNVERIFIED-ON-DEVICE and stays that way until
//     somebody opens the drill on a real handset mid-blast.
//   · No runtime. It cannot prove the live panel counts correctly while 181
//     texts go out; it proves the panel is wired to the run state that counts
//     them, and that nothing on screen claims more than that state knows.
//   · Nothing about Twilio. Whether a delivery receipt ever arrives is a
//     server and carrier question; what this holds is that the drill never
//     prints "delivered" for a number nobody confirmed.
//
// Run: node v2/scripts/campaign-tracking.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  smsParts, segmentCostCAD, formatSegmentCost,
  SEGMENT_COST_CAD, SEGMENT_COST_CAD_LOW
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
function has(name, hay, needle) {
  ok(name, hay.includes(needle), `missing: ${JSON.stringify(needle)}`);
}
function lacks(name, hay, needle) {
  ok(name, !hay.includes(needle), `present but must not be: ${JSON.stringify(needle)}`);
}

const DRILL = src('app/src/lib/CampaignDrill.svelte');
// The three regions, kept apart so a CSS rule name cannot satisfy a logic
// assertion and a markup string cannot satisfy a wiring one.
const SCRIPT = DRILL.slice(0, DRILL.indexOf('</script>'));
const STYLE  = DRILL.slice(DRILL.lastIndexOf('<style>'));
const MARKUP = DRILL.slice(DRILL.indexOf('</script>'), DRILL.lastIndexOf('<style>'));

// ── COMMENTS ARE NOT CODE, AND THEY ARE NOT THE SCREEN ───────────────────
// This file is heavily commented on purpose, and several of those comments
// NAME the things that must not be in the code: the $0.0083 sticker, the
// regex counter it replaced, the literal namespace access rollup warns about.
// Asserted against raw source, every one of those bans would fire on its own
// explanation — and worse, every "the screen says X" assertion could be
// satisfied by a comment saying X. So the bans and the wiring checks run
// against a comment-stripped view, and only the two assertions that are
// deliberately ABOUT a comment read the raw text.
function stripComments(s) {
  return s
    .replace(/<!--[\s\S]*?-->/g, '')     // markup comments
    .replace(/\/\*[\s\S]*?\*\//g, '')    // block comments, JS and CSS
    .replace(/^[ \t]*\/\/.*$/gm, '');    // whole-line JS comments
}
const CODE        = stripComments(DRILL);
const CODE_SCRIPT = stripComments(SCRIPT);
const CODE_STYLE  = stripComments(STYLE);
// The resume engine — where the never-text-anybody-twice guarantees actually
// live since the drill stopped computing its own retry list.
const ENGINE      = stripComments(src('app/src/lib/campaigns.svelte.js'));
const ENGINE_RESUME = ENGINE.slice(ENGINE.indexOf('export function planResume'),
                                   ENGINE.indexOf('export function resumeCampaign'));
const CODE_MARKUP = stripComments(MARKUP);

// ═══════════════ 1. ONE SEGMENT COUNTER, AND ONE PRICE ═══════════════════
// sms-encoding.js knows the real GSM 03.38 tables and the real Canadian
// all-in rate. A second counter in a component is how a screen ends up
// quoting a different price from the one on the bill, and this drill used to
// carry campaigns.svelte.js's regex counter — which charges ONE septet for
// each of the ten GSM extension characters where a carrier charges two.
// `{first}` puts two of them in every campaign body ever written.
has('drill imports the real counter',            CODE_SCRIPT, "from './sms-encoding.js'");
has('drill imports smsParts',                    CODE_SCRIPT, 'smsParts');
has('drill imports segmentCostCAD',              CODE_SCRIPT, 'segmentCostCAD');
has('drill imports formatSegmentCost',           CODE_SCRIPT, 'formatSegmentCost');
lacks('drill no longer uses the regex counter',  CODE_SCRIPT, 'smsSegments');
// The sticker price, and the two ends of the measured band, must never be
// typed into a component. They live in sms-encoding.js so one edit moves
// every figure in the product at once.
lacks('no Twilio sticker rate in the drill',     CODE, '0.0083');
lacks('no hardcoded low-band rate',              CODE, '0.016');
lacks('no hardcoded top-band rate',              CODE, '0.018');
has('the rate on screen comes from the module',  CODE_SCRIPT, 'SEGMENT_COST_CAD');
// The GSM alphabet itself must not be re-transcribed here.
lacks('no second GSM table in the drill',        CODE, '£¥è');

// ═══════════════ 2. THE SNOW LAUNCH, PRICED FOR REAL ═════════════════════
// Fixtures: the two bodies the first snow blast actually splits into, written
// in the house voice with ASCII hyphens, and the real book size.
const BOOK = 181;

const LOT_BODY =
  "Hi {first}, it's Ray from Silverbrook Window Cleaning. New this winter: snow clearing. " +
  "We plow and salt commercial lots, sidewalks and entrances - seasonal contract or per storm, " +
  "on call 24/7. Want a price on your lot? Reply LOT and I'll come measure it. Reply STOP to opt out.";

const DRIVE_BODY =
  "Hi {first}, it's Ray from Silverbrook Window Cleaning. We're clearing driveways this winter - " +
  "same crew that does your windows, seasonal rate, done before you leave in the morning. " +
  "Reply SNOW for a price on yours. Reply STOP to opt out.";

const lot = smsParts(LOT_BODY);
eq('lot body stays GSM-7',            lot.encoding, 'GSM-7');
eq('lot body measures 277 characters', lot.chars, 277);
// 279 billable septets from 277 characters: the two braces of {first} are
// extension characters and cost two each. That gap is the entire reason the
// drill counts with this module and not with a regex.
eq('braces are billed as two septets each', lot.units, lot.chars + 2);
eq('lot body is 2 segments',          lot.segments, 2);

const lotSegments = lot.segments * BOOK;
eq('the lot blast is 362 segments',   lotSegments, 362);
eq('the lot blast reads $6.52',       formatSegmentCost(lotSegments), '$6.52');
// THE POINT OF THE WHOLE PRICING SEAM: the sticker is not the price.
const sticker = lotSegments * 0.0083;
ok('the shown price is at least double the sticker',
  segmentCostCAD(lotSegments) >= sticker * 2,
  `shown ${segmentCostCAD(lotSegments).toFixed(2)} vs sticker ${sticker.toFixed(2)}`);

const drive = smsParts(DRIVE_BODY);
eq('drive body is 2 segments',        drive.segments, 2);
eq('the drive blast reads $6.52',     formatSegmentCost(drive.segments * BOOK), '$6.52');

// The three-segment case the brief measures: 181 × 3 is ~$9-10, not ~$4.50.
eq('a 3-segment blast to the book reads $9.77', formatSegmentCost(3 * BOOK), '$9.77');
ok('and never the ~$4.51 sticker for the same blast',
  formatSegmentCost(3 * BOOK) !== '$4.51');

// ONE EM DASH. Same words, three punctuation marks changed, and the blast
// costs two and a half times as much because the whole body becomes UCS-2.
const emDashed = LOT_BODY.replace(/ - /g, ' — ');
const em = smsParts(emDashed);
eq('an em dash forces UCS-2',         em.encoding, 'UCS-2');
eq('and takes the body to 5 segments', em.segments, 5);
eq('the same blast then reads $16.29', formatSegmentCost(em.segments * BOOK), '$16.29');
ok('em dashes cost more than double',
  segmentCostCAD(em.segments * BOOK) > segmentCostCAD(lotSegments) * 2);

// A price must never round to free. One segment is two cents all-in; the
// "under $0.01" wording in the module is unreachable at this rate, which is
// itself worth knowing — it means no campaign figure can ever read as free.
eq('one segment is two cents',        formatSegmentCost(1), '$0.02');
ok('no campaign figure rounds to free', formatSegmentCost(1) !== '$0.00');
eq('zero segments is zero',           formatSegmentCost(0), '$0.00');
ok('the band is quoted low-to-high',  SEGMENT_COST_CAD_LOW < SEGMENT_COST_CAD);

// ═══════════════ 3. ZERO CHARTS, INCLUDING THE PROGRESS BAR ══════════════
// Sam's standing verdict on plotted lines. A live send is the classic excuse
// for one — a filling bar — and a bar states "some of it is done", which is
// the one thing four figures already say better and with the head count on.
for (const banned of ['<svg', '<canvas', 'polyline', 'sparkline', 'stroke-dasharray',
                      'linearGradient', 'chart']) {
  lacks('no ' + banned, CODE, banned);
}
lacks('no inline width-driven bar fill', CODE_MARKUP, 'style:width');
lacks('no percentage bar element',       CODE_STYLE, 'bar-fill');

// ═══════════════ 4. THE LIVE PANEL IS WIRED TO THE RUN ═══════════════════
// Every number in the panel is read off campaignRun, the module-level state
// the runner updates per recipient. Nothing here may be a guess.
has('panel reads the processed count',   CODE_SCRIPT, 'campaignRun.done');
has('panel reads the head count',        CODE_SCRIPT, 'campaignRun.total');
has('panel reads the failure count',     CODE_SCRIPT, 'campaignRun.failed');
has('panel reads the mid-run skips',     CODE_SCRIPT, 'campaignRun.skipped');
has('panel names who is being texted',   CODE_MARKUP, 'campaignRun.current');
// Four positions of ONE figure: level, share, rate, projection.
has('position 1 — level',                CODE_MARKUP, 'Attempted');
has('position 2 — share',                CODE_MARKUP, 'Through');
has('position 3 — rate',                 CODE_MARKUP, 'Pace');
has('position 4 — projection',           CODE_MARKUP, 'Still to go');
// A rate extrapolated from two sends is a made-up number.
has('refuses to state an unmeasured rate', CODE_SCRIPT, 'measurable');
has('says "measuring" instead',            CODE_SCRIPT, "'measuring'");
// A mid-run opt-out is counted `done` by the runner but is NOT an attempt.
has('accepted excludes skips and failures', CODE_SCRIPT, 'done - failed - skipped');
// The clock only runs while a blast does.
has('the tick is torn down',             CODE_SCRIPT, 'clearInterval');
// The panel says WHOSE run it is: this drill can be open on an old record
// while a different campaign (or a retry, which mints a new id) is sending.
has('the panel identifies the run',      CODE_SCRIPT, 'campaignRun.campaignId === campaignId');
has('and labels it on screen',           CODE_MARKUP, 'live.mine');
// A live region that fires once a second is chatter, not an instrument.
has('screen readers get a coarse announcement', CODE_SCRIPT, 'liveAnnounce');
has('announced on a tenth, not a tick',         CODE_SCRIPT, 'live.pct / 10');

// ═══════════════ 5. THE BRAKE ════════════════════════════════════════════
// A blast cannot be recalled, so stop is the only control on this screen that
// can still prevent harm.
has('a stop control exists',             CODE_MARKUP, 'cdl-stop');
has('it calls the run stopper',          CODE_MARKUP, 'onclick={stopRun}');
// NO CONFIRMATION. A confirm step on a brake costs the people it was pressed
// for. The confirm component in this file belongs to Delete, and only Delete.
{
  const stopBody = CODE_SCRIPT.slice(CODE_SCRIPT.indexOf('async function stopRun'),
                                CODE_SCRIPT.indexOf('async function stopRun') + 500);
  lacks('stop is not behind a confirmation', stopBody, 'confirm');
}
// The runner owns the loop, so the brake is PROBED, not assumed — and probed
// through a variable key, because a literal namespace property is resolved at
// build time and emits a rollup warning on every build until it exists.
has('the brake is probed for',           CODE_SCRIPT, 'BRAKE_EXPORTS');
lacks('never a literal namespace access', CODE_SCRIPT, 'campaignsApi.stopCampaign');
has('probed by variable key',            CODE_SCRIPT, 'campaignsApi[key]');
// A runner is at least as likely to ship a FLAG the loop checks between sends
// as an exported function — campaignRun is already module-level state. The key
// existing on that literal is the contract; probed with `in` so a runner that
// has not shipped one leaves the panel telling the truth.
has('the flag shape is probed for too',  CODE_SCRIPT, "'stopRequested' in campaignRun");
has('and both shapes drive one control', CODE_SCRIPT, 'const canStop');
has('the panel gates on canStop',        CODE_MARKUP, '{#if canStop}');
// Both branches must say what happens to the people already texted.
has('with a brake: names the irreversible half', CODE_MARKUP, 'cannot be taken back');
has('without one: names the only real halt',     CODE_MARKUP, 'Closing this tab');
has('without one: says it cannot be recalled',   CODE_MARKUP, 'cannot be recalled');
// A BRAKE THIS SCREEN DOES NOT OWN IS A REQUEST. Either shape above asks a
// loop in another file to stop, and a request that is ignored looks exactly
// like one that was never made — except the texts keep going out. So the press
// is timed, and a run still going after the grace window says so and names the
// halt that always works.
has('the press is timed',              CODE_SCRIPT, 'stopAskedAt');
has('with a stated grace window',      CODE_SCRIPT, 'STOP_GRACE_MS');
has('an ignored brake is called out',  CODE_MARKUP, 'still going');
has('and the always-works halt named', CODE_MARKUP, 'Close this tab or reload');
// A brake pressed on the last run is not a brake pressed on this one.
has('the timer resets between runs',   CODE_SCRIPT, 'stopAskedAt = 0');

// ═══════════ 5b. THE REASON A HUMAN PRESSES STOP ═════════════════════════
// Nobody watches a progress figure for three minutes and decides. What is
// actionable is a rate of failure that is not normal — a suspended account, an
// unverified sender, a carrier blocking the line all fail EVERY message, and at
// one send a second the difference between noticing at 8 and noticing at 181 is
// the whole cost of the blast plus a list of people who never heard from Sam.
has('a failure alarm exists',            CODE_SCRIPT, 'alarm');
has('it needs more than one bad number', CODE_SCRIPT, 'failed >= 3');
has('and a share, not a count alone',    CODE_SCRIPT, 'failShare >= 1 / 3');
// Skips are not attempts, so they cannot dilute the share into silence.
has('the share is over real attempts',   CODE_SCRIPT, 'done - skipped');
has('it names the likely cause',         CODE_MARKUP, 'suspended account');
has('and what is still preventable',     CODE_MARKUP, 'before the other');
// Two numbers and a direction — never a plotted rate.
has('stated as a share of a base',       CODE_MARKUP, 'live.failPct');

// ═══════════════ 6. ACCEPTED IS NOT DELIVERED ════════════════════════════
// THE MEASURED GAP THIS SCOPE EXISTS FOR. twilioSend answers {ok, sid, status}
// and the carrier confirms delivery later on a callback keyed to that sid.
// Until a campaign record carries that, "181 sent" means only that the line
// took 181 messages — an unknown number of which never reached a phone.
//
// THE BUG THIS SECTION WAS REWRITTEN OVER, because it is the exact shape the
// whole suite exists to catch: the drill used to read a `results.delivery`
// string — one character per recipient, d/u — and NOTHING in this codebase has
// ever written one. The receipt lands on `results.outcomes`, in place, by
// upgrading that slot's character up the ladder. So the readout said "not
// recorded" on every blast forever while the answer sat in the record beside
// it, and every customer whose number was dead rendered on the roster as
// "Quiet" — read by a human as "got your text, not interested".
//
// Both halves of that failure are now nailed down: the string is banned by
// name, and the alphabet is read through its accessor instead of by hand.
lacks('the phantom delivery string never comes back', CODE, 'results.delivery');
has('delivery is counted off the outcome string',  CODE_SCRIPT, 'campaign.results.outcomes');
has('counted with the module, not by hand',        CODE_SCRIPT, 'countOutcomes(str)');
has('and the plain counts remain a fallback',      CODE_SCRIPT, 'results?.delivered');
has('absent data is UNKNOWN, not zero',            CODE_SCRIPT, 'known: false');
has('and the ledger prints a dash for it',         CODE_SCRIPT, "delivery.known ? String(delivery.delivered) : '—'");
has('and explains what sent actually means',       CODE_SCRIPT, 'not that a phone lit up');
// A record can carry outcomes and still have heard nothing back — every slot
// 's'. Printing that as "0 delivered" would read as "none of them arrived",
// which is the same lie in the opposite direction.
has('all-sent-no-receipts is unknown too',   CODE_SCRIPT, 'heard > 0');
has('the awaiting middle is named',          CODE_SCRIPT, 'awaiting');
// Silence has two causes and they are not the same problem: receipts that have
// not landed yet, and receipts that are never coming (a misrouted callback, an
// unbound auth token) — under which a delivered blast and a dead one look
// identical. So the readout says when the carrier last spoke.
has('the last receipt time is read',         CODE_SCRIPT, 'results?.receiptsAt');
has('and rendered in the ledger',            CODE_SCRIPT, 'last receipt ');
// An accepted-then-undelivered number is a customer who is gone.
has('undelivered is surfaced per person',    CODE_MARKUP, 'Never arrived');
has('and folded into the unreachable list',  CODE_SCRIPT, 'r.failed || r.undelivered');
// Delivered-and-silent is a REAL silence worth a follow-up call; no-receipt-yet
// is not a silence at all. A chase list built out of late receipts is wasted
// afternoons.
has('the two quiets are told apart',         CODE_MARKUP, 'Quiet · it arrived');

// ═══════════ 6b. ONE ALPHABET, READ THROUGH ONE ACCESSOR ═════════════════
// campaigns.svelte.js owns six characters in results.outcomes and grew from
// four to six the day receipts started landing. Every reader that tested
// characters by hand kept compiling and started lying. This is a CROSS-FILE
// assertion — both files off disk — because two copies of one rule is the
// shape that caused the 2026-05-15 lead wipe.
const CAMPAIGNS = src('app/src/lib/campaigns.svelte.js');
{
  const block = CAMPAIGNS.slice(CAMPAIGNS.indexOf('export const OUTCOME = Object.freeze('));
  const alphabet = [...block.slice(0, block.indexOf('});')).matchAll(/'([.a-z])'/g)].map(m => m[1]);
  ok('the module still declares a six-character alphabet',
    alphabet.length === 6, `found ${alphabet.length}: ${alphabet.join('')}`);
  ok('the drill imports the accessor for it', CODE_SCRIPT.includes('outcomeMeta'));
  // THE GUARD. No raw comparison against any character of the alphabet may
  // appear in the drill — that is precisely what silently broke when `u` and
  // `d` were added, and it is what would break again on the seventh.
  for (const ch of alphabet) {
    lacks(`no hand-rolled test for '${ch}'`, CODE_SCRIPT, `=== '${ch}'`);
  }
  // The meanings are asked for by NAME, so a renamed character cannot slip by.
  for (const key of ['failed', 'undelivered', 'delivered', 'skipped', 'pending']) {
    has(`the drill asks for '${key}' by name`, CODE_SCRIPT, `'${key}'`);
    ok(`and the module still answers to '${key}'`, CAMPAIGNS.includes(`key: '${key}'`));
  }
}
// The Twilio error table belongs to campaigns.svelte.js, which knows that
// 30006 means CALL THEM and 30005 means FIX THE CARD. A second copy here is
// how one screen starts telling Sam to retry a landline.
for (const code of ['30003', '30005', '30006', '30007', '21610']) {
  lacks('no carrier code table in the drill: ' + code, CODE, code);
}
has('the reasons are asked for instead', CODE_SCRIPT, 'campaignUnreachable');

// ═══════════ 6c. UNDELIVERED IS NOT QUIET, AND NOT REACHED ═══════════════
// The single most misleading square on this screen before today. "Quiet" is
// read as "not interested"; this one means "you have lost the ability to
// contact this customer at all".
has('undelivered is excluded from quiet',    CODE_SCRIPT, '!r.undelivered');
// And it must not sit in the reply-rate denominator either — a message the
// carrier never delivered cannot be ignored by anybody, and leaving it in
// silently understates how well the blast actually landed.
has('and out of the reply-rate base',        CODE_SCRIPT, 'pending - undelivered');
// The clean-run headline cannot claim "nothing failed" when the carrier
// failed. `sent` counts what Twilio accepted, not what arrived.
has('the verdict head accounts for it',      CODE_SCRIPT, 'never arrived.');

// ═══════════════ 7. THE DEAD NUMBERS ARE A WORK LIST ═════════════════════
// The second most valuable output of a blast: a customer whose number is dead,
// found on the one day of the year the whole book gets dialled at once. Left as
// a statistic it is discovered by silence — six months of wondering why the
// Ferguson job never came back.
has('unreachable people get their own block',  CODE_MARKUP, 'can no longer text');
has('with the numbers on it',                  CODE_MARKUP, 'cdu-phone');
has('and a way to take them off the screen',   CODE_MARKUP, 'Copy the list');
has('the reason cap is admitted',              CODE_SCRIPT, 'failReasonsCapped');
has('and stated when it bites',                CODE_MARKUP, 'failures only');
// A REASON IS NOT AN INSTRUCTION. "30006" is a code; "call them, this number
// can never receive a text" is a next move, and the two are not interchangeable
// — one sends Sam to retry a landline forever.
has('the next move rides with the row',        CODE_MARKUP, 'r.todo');
has('and travels in the copied list',          CODE_SCRIPT, "r.todo || ''");
// A handset switched off during one blast is NOT a bad number. Only the
// permanently-dead half is worth changing a record over.
has('dead-for-good is separated out',          CODE_SCRIPT, 'deadNumber');
has('and counted for the operator',            CODE_MARKUP, 'deadNumbers.length');
// The flag WARNS the next campaign; it never blocks a send, and it is never
// automatic — an auto-flag would quietly shrink every future audience on the
// strength of one bad afternoon.
has('marking a number bad is offered',         CODE_MARKUP, 'onclick={markDeadNumbers}');
has('through the module, not a local write',   CODE_SCRIPT, 'flagUnreachable(');
has('it is reversible',                        CODE_SCRIPT, 'clearUnreachable(');
has('with the undo on the row',                CODE_MARKUP, 'onclick={() => unmarkNumber(r)}');
has('and says what it does and does not do',   CODE_MARKUP, 'Never blocks a send');
// NEVER AUTOMATIC. The flag must be reachable only from a press.
{
  const flagIdx = CODE_SCRIPT.indexOf('async function markDeadNumbers');
  ok('the flag lives behind a handler', flagIdx > 0);
  lacks('and is never armed by an effect',
    CODE_SCRIPT.replace(/async function markDeadNumbers[\s\S]*?\n  }/, ''),
    'flagUnreachable(');
}

// ═══════════════ 8. NEVER TEXT ANYBODY TWICE ═════════════════════════════
// The runner checkpoints the record every tenth send, so a run killed by a
// closed tab records everyone processed since the last checkpoint as never
// attempted — having actually been texted. "Send the rest" would then blast
// them the same marketing message a second time, which cannot be recalled
// twice. An outbound message dated after the blast started is the evidence.
has('the gap is detected',              CODE_SCRIPT, 'maybeSent');
has('defined as pending + an outbound after the blast', CODE_SCRIPT, 'pending && inConvo');
// 2026-08-23: these four assertions used to read the drill's OWN retry filter
// (`retryable`, `!r.maybeSent`). That filter is deliberately GONE — it could
// not see two roster slots sharing one phone, so it double-texted. The
// guarantees now live in campaigns.svelte.js planResume(), which claims by
// PHONE and fails closed, and that is where they are now asserted. The drill's
// job is only to display the plan and never to compute a second opinion.
// The engine's guard is STRONGER than the drill's old per-row heuristic: a
// number that already left the building is claimed and skipped, so two
// roster slots sharing one phone cannot both send.
has('and anyone already reached is skipped', ENGINE_RESUME, 'outcomeLeft');
has('the resume still refuses opt-outs', ENGINE_RESUME, 'smsOptOut');
// An undelivered number has already been paid for and already gone as far as
// it can go. Bulk-retrying it spends the money again for the same nothing —
// and WHICH ones are worth one more try depends on the carrier's code, which
// is a judgement made one person at a time in the dead-numbers list, not by a
// button making it for 181 people at once.
{
  // An undelivered number has already been paid for and gone as far as it can.
  // It counts toward "already left" and is NEVER re-sent in bulk.
  has('undelivered counts as already left', ENGINE_RESUME, 'counts.undelivered');
  has('resume claims by PHONE, not row',    ENGINE_RESUME, 'optedOutPhoneKeys');
}
has('they get a bucket of their own',   CODE_SCRIPT, "'Check first'");
has('and the drill never recomputes the plan itself', CODE_SCRIPT, 'planResume');

// ═══════════════ 9. THE MONEY IS THE HEADLINE ════════════════════════════
// The only question a campaign record exists to answer.
has('the hero leads with booked revenue', CODE_MARKUP, "money(stats.bookedRevenue)");
has('the ledger exists',                  CODE_SCRIPT, 'const ledger');
for (const row of ['Texted', 'Delivered', 'Replied', 'Booked', 'Cost', 'Made']) {
  has('ledger row: ' + row, CODE_SCRIPT, `label: '${row}'`);
}
has('and it states the return on the spend', CODE_SCRIPT, 'back for every $1 of texting');
has('return is revenue over the real cost',  CODE_SCRIPT, 'stats.bookedRevenue / blastCost');
// A rate is never printed without the base it is a rate OF.
has('reply rate names its denominator',      CODE_SCRIPT, 'who got it');
// Booking can outrun replies (people phone), so the share is only claimed
// when it is arithmetically a share.
has('booked share is guarded',               CODE_SCRIPT, 'stats.booked <= stats.replied');

// ═══════════════ 10. IT HAS TO HOLD AT 375px ═════════════════════════════
// UNVERIFIED-ON-DEVICE. This is a source read; no viewport was involved.
has('the phone breakpoint is 720',        CODE_STYLE, '@media (max-width: 720px)');
has('the live figures reflow to 2 columns', CODE_STYLE, '.cdl-four { grid-template-columns: repeat(2');
has('the ledger drops to label + figure',   CODE_STYLE, '.cdr-row { grid-template-columns: minmax(0, 1fr) auto');
has('with the explanation on its own line', CODE_STYLE, '.cdr-s { grid-column: 1 / -1; }');
has('the dead-number rows reflow too',      CODE_STYLE, '.cdu-list li { grid-template-columns: minmax(0, 1fr) auto');
// Text columns must be able to shrink or the sheet scrolls sideways.
ok('every new text column can shrink',
  (CODE_STYLE.match(/minmax\(0,/g) || []).length >= 6,
  `only ${(CODE_STYLE.match(/minmax\(0,/g) || []).length} shrinkable tracks`);
// 44px on everything a thumb has to hit.
has('the brake is 44px tall',             CODE_STYLE, '.cdl-stop {');
ok('the brake declares min-height 44px',
  /\.cdl-stop \{[^}]*min-height: 44px/s.test(CODE_STYLE));
ok('a dead number is a 44px target on a phone',
  /\.cdu-name \{ min-height: 44px/.test(CODE_STYLE));
// Everything added since: the next-move line, the undo chip, the alarm.
has('the next move gets its own full-width line', CODE_STYLE, '.cdu-todo {');
ok('and spans the row rather than sitting in a gutter',
  /\.cdu-todo \{[^}]*grid-column: 1 \/ -1/s.test(CODE_STYLE));
ok('undo is a 44px target on a phone',
  /\.cdu-undo \{ min-height: 44px/.test(CODE_STYLE));
has('the alarm has a phone rule',                 CODE_STYLE, '.cdl-alarm { align-items: flex-start; }');
// A flex item defaults to min-width:auto and refuses to shrink below its
// content — which on a 375px sheet is how one long sentence pushes a panel
// sideways. This is the single most common cause of the horizontal scroll this
// drill is not allowed to have.
ok('the alarm text can shrink inside its row',
  /\.cdl-alarm-t \{[^}]*min-width: 0/s.test(CODE_STYLE));
has('the action row wraps',                       CODE_STYLE, '.cdu-act { display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; }');
// Screen-edge insets are the Modal's job (it pays --safe-* on the sheet body,
// footer and both side rails). Nothing in this drill may pin itself outside
// that frame, because a fixed element inside a sheet pays no inset at all.
lacks('nothing is pinned to the viewport', CODE_STYLE, 'position: fixed');
// The blind spot is admitted in the file, not just here.
has('the file admits it is unverified on a device', STYLE, 'UNVERIFIED ON A REAL DEVICE');

// ═══════════════ 11. NOTHING SENDS ITSELF ════════════════════════════════
// The covenant. A drill that could arm a timer would break it from the read
// side, which is exactly where nobody would look for it.
for (const banned of ['setTimeout(() => runCampaign', 'setInterval(() => runCampaign',
                      'autoSend', 'scheduleCampaign', 'sendWhen']) {
  lacks('no self-firing send: ' + banned, CODE_SCRIPT, banned);
}
// The one interval in the file is the clock, and it only measures.
ok('the only interval is the display clock',
  (CODE_SCRIPT.match(/setInterval/g) || []).length === 1);
has('and it does nothing but read the time', CODE_SCRIPT, 'nowMs = Date.now()');

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(
  `\ncampaign tracking: ${pass} passed, ${fail} failed` +
  `  (snow blast fixture: ${BOOK} people, ${lot.segments} segments each, ` +
  `${formatSegmentCost(lotSegments)} all-in)\n`
);
process.exit(fail ? 1 : 0);
