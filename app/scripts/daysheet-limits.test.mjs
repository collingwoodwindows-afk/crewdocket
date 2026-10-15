// THE DAY SHEET HAS TO SEND ON THE BUSIEST DAY OF THE YEAR.
//
// ═══════════════════════════════════════════════════════════════════════════
// THE BUG THIS SUITE EXISTS FOR
// ═══════════════════════════════════════════════════════════════════════════
// `functions/index.js` twilioSend refuses any body over 1600 characters:
//
//     if (text.length > 1600) return res.status(400).json(
//       {ok: false, error: "Body too long (max 1600 chars)"});
//
// A MEASURED twelve-stop day sheet — full street addresses across four
// towns, real-length access notes, ASCII throughout — is over 1,600
// characters. So `textCrew()` failed for EVERY crew member on exactly the days
// the crew most needs the sheet, and what reached the phone was "Send failed".
//
// A four-stop Tuesday is 680 characters and always worked. That is what makes
// this the worst shape of bug: it is invisible until the morning it matters,
// and the morning it matters is the morning nobody has time to debug it.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHAT IS ACTUALLY UNDER TEST, AND WHAT IS A FIXTURE — STATED, NOT BLURRED
// ═══════════════════════════════════════════════════════════════════════════
// UNDER TEST, as the real shipped code: `planMessageParts` from
// `v2/src/lib/sms-encoding.js`. That is the function DaySheet.svelte calls; it
// is imported here, not reimplemented. Every splitting assertion below drives
// the same bytes the crew's phone gets.
//
// A FIXTURE: the twelve-stop sheet itself. `sheetBlocks` is a `$derived` inside
// a Svelte component that reads the store, the weather cache and the pay
// engine — a plain-node suite cannot evaluate it. So the sheet is rebuilt here
// line-for-line in the shape DaySheet composes (`time - name - address -
// service - money - cleaner`, with a `   - notes` line), from records shaped
// like a real operator's book. The number it produces (just over 1,600) is a measurement of that
// fixture, and the fixture's fidelity to the component is held by the SOURCE
// ASSERTIONS in section 7 — which check that DaySheet still composes blocks the
// same way and still hands them to this planner.
//
// Run: node v2/scripts/daysheet-limits.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  planMessageParts, smsParts, toGsm7,
  SERVER_BODY_LIMIT, SEGMENT_COST_CAD, SEGMENT_COST_CAD_LOW,
  segmentCostCAD, formatSegmentCost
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

// ═════════════════════ THE FIXTURE — A REAL SATURDAY ═════════════════════
// Twelve stops across four towns: the far ones in the morning, finishing
// close to home. Invented names and addresses, at the length a real
// operator's book
// carries — the shortest of them ("Windows", no notes) and the longest
// ("Interior + exterior windows" with a buzzer code) both appear, because a
// sheet of uniformly short stops would not reproduce the bug.
const LONG_DATE = 'Saturday, September 27';

const STOPS = [
  { time: '8:00 AM',  name: 'Marguerite Vandersloot',   addr: '112 Hollow Valley Crescent, Northfield', svc: 'Exterior windows + screens',   money: '$420',   crew: 'Marcus', notes: ['Gate code 4417', 'Dog in the back yard'] },
  { time: '9:00 AM',  name: 'Blaine Moretti',           addr: '25 Lantern Lane, Northfield',            svc: 'Interior + exterior windows',  money: '$1,130', crew: 'Marcus', notes: ['Key under the flowerpot'] },
  { time: '10:15 AM', name: 'Cheryl Ann Fitzwilliam',   addr: '9 Snowberry Way, Pine Hills',            svc: 'Eavestrough cleaning',         money: '$385',   crew: 'Priya',  notes: [] },
  { time: '11:00 AM', name: 'Northgate Property Mgmt',  addr: '1 County Road 19, Pine Hills',           svc: 'Commercial storefront glass',  money: '$640',   crew: 'Priya',  notes: ['Park in the loading bay'] },
  { time: '12:00 PM', name: 'Doug Pettersen',           addr: '447 Oxford Park Drive, Lakeview Beach',  svc: 'Exterior windows',             money: '$295',   crew: 'Marcus', notes: ['Cat gets out - keep the door shut'] },
  { time: '1:00 PM',  name: 'Sandra Whitcombe',         addr: '88 Seventh Street, Riverbend',           svc: 'Windows + track detail',       money: '$340',   crew: 'Tomas',  notes: [] },
  { time: '1:45 PM',  name: 'Ron and Jen Cavanaugh',    addr: '203 Lakeshore Street, Riverbend',        svc: 'Interior windows',             money: '$260',   crew: 'Tomas',  notes: ['Side door only'] },
  { time: '2:30 PM',  name: 'Lakeside Dental Clinic',   addr: '15 Birchwood Street, Riverbend',         svc: 'Storefront + entry glass',     money: '$180',   crew: 'Priya',  notes: [] },
  { time: '3:15 PM',  name: 'Patricia Loughran',        addr: '61 Maple Street, Riverbend',             svc: 'Exterior windows + eaves',     money: '$510',   crew: 'Marcus', notes: ['Ladder goes down the east side'] },
  { time: '4:00 PM',  name: 'Hank Vanderberg',          addr: '7 Silver Birch Boulevard, Riverbend',    svc: 'Windows',                      money: '$225',   crew: 'Tomas',  notes: [] },
  { time: '4:45 PM',  name: 'Melanie Cartwright',       addr: '340 Mariners Way, Riverbend',            svc: 'Interior + exterior windows',  money: '$475',   crew: 'Priya',  notes: ['Buzz 340, code 1188'] },
  { time: '5:30 PM',  name: 'Ted Brubaker',             addr: '19 Trailwood Place, Riverbend',          svc: 'Skylights + windows',          money: '$390',   crew: 'Marcus', notes: ['Two skylights over the stairwell'] }
];

/** The shape DaySheet.svelte's `sheetBlocks` produces: head, one block per
 *  stop, tail. Every line goes through toGsm7, exactly as it does there. */
function composeSheet(n, { flags = true, weather = true } = {}) {
  const head = [`Day sheet - ${LONG_DATE}`];
  if (weather) head.push('Weather: Clear 22C - clear window all day');
  head.push('');

  const blocks = STOPS.slice(0, n).map((s) => {
    const bits = [s.time, s.name, s.addr, s.svc, s.money, s.crew].filter(Boolean);
    const block = [bits.join(' - ')];
    if (s.notes.length) block.push('   - ' + s.notes.join(' - '));
    return block;
  });

  const tail = [];
  if (flags) {
    tail.push('', 'Flags', '- 3 stops not confirmed', '- Blaine Moretti owes $1,860 (2 invoices)');
  }
  return {
    head:   head.map(toGsm7),
    blocks: blocks.map((b) => b.map(toGsm7)),
    tail:   tail.map(toGsm7)
  };
}

const wholeText = (s) => [...s.head, ...s.blocks.flat(), ...s.tail].join('\n');

// The options DaySheet passes. Kept in one place here so section 7 can assert
// the component still passes the same ones.
const DAYSHEET_OPTS = {
  limit: SERVER_BODY_LIMIT,
  firstSuffix: (total) => ` (1 of ${total})`,
  partHeader: (n, total) => `Day sheet ${n} of ${total} - ${LONG_DATE}`
};
const planSheet = (sheet) => planMessageParts(sheet, DAYSHEET_OPTS);

// ═══════════════ 1. THE PREMISE — THE BUG IS REAL, MEASURED ═══════════════
// If this section ever goes quiet, the rest of the suite is guarding nothing.
{
  const twelve = composeSheet(12);
  const raw = wholeText(twelve);
  ok('a 12-stop sheet really does exceed the server ceiling',
     raw.length > SERVER_BODY_LIMIT,
     `${raw.length} chars vs limit ${SERVER_BODY_LIMIT}`);
  ok('and it is not a unicode problem — the sheet is already GSM-7',
     smsParts(raw).encoding === 'GSM-7',
     JSON.stringify(smsParts(raw).offenders));

  const four = wholeText(composeSheet(4));
  ok('a 4-stop day was always inside the ceiling (which is why nobody saw this)',
     four.length <= SERVER_BODY_LIMIT, `${four.length} chars`);
}

// ═══════════════ 2. THE 12-STOP SHEET SENDS AFTER THE FIX ═════════════════
{
  const sheet = composeSheet(12);
  const plan = planSheet(sheet);

  eq('12 stops: the plan is deliverable', plan.ok, true);
  ok('12 stops: it had to split', plan.split === true && plan.parts.length > 1,
     `parts=${plan.parts.length}`);

  // THE GATE ITSELF: nothing the crew is sent can be refused by the server.
  for (let i = 0; i < plan.parts.length; i++) {
    ok(`12 stops: part ${i + 1} of ${plan.parts.length} is inside the server ceiling`,
       plan.parts[i].length <= SERVER_BODY_LIMIT,
       `${plan.parts[i].length} chars`);
    ok(`12 stops: part ${i + 1} is not empty`, plan.parts[i].trim().length > 0);
  }

  // The trimmed length is what twilioSend actually measures.
  ok('12 stops: every part survives the server check as the server runs it',
     plan.parts.every((p) => p.trim().length <= SERVER_BODY_LIMIT));
}

// ═══════════ 3. NO STOP IS EVER BROKEN, DROPPED OR DUPLICATED ═════════════
// A truncated day sheet is a missed job. This is the assertion that whole
// class of failure is impossible, not merely unlikely.
{
  const sheet = composeSheet(12);
  const plan = planSheet(sheet);
  const joined = plan.parts.join('\n');

  for (let i = 0; i < sheet.blocks.length; i++) {
    const blockText = sheet.blocks[i].join('\n');
    const holders = plan.parts.filter((p) => p.includes(blockText));
    eq(`stop ${i + 1} lands whole and in exactly one part`, holders.length, 1);
  }

  // Every stop's NAME appears exactly once across the whole send — a stop
  // silently dropped at a part boundary would show up here even if the block
  // matching above were somehow fooled.
  //
  // Matched inside its STOP-LINE context (` - Name - `) rather than bare,
  // because a client on today's route can legitimately be named a second time
  // in the Flags footer ("Blaine Moretti owes $1,860"). A bare name count called
  // that a duplicate; it is the sheet working correctly.
  for (const s of STOPS.slice(0, 12)) {
    const hits = joined.split(` - ${s.name} - `).length - 1;
    eq(`${s.name} appears exactly once as a stop`, hits, 1);
  }
  ok('the Flags footer still names the debtor it always did',
     joined.includes('Blaine Moretti owes $1,860'));

  // Access notes ride with their own stop, never orphaned onto the next part.
  for (let i = 0; i < sheet.blocks.length; i++) {
    if (sheet.blocks[i].length < 2) continue;
    const stopLine = sheet.blocks[i][0];
    const noteLine = sheet.blocks[i][1];
    const holder = plan.parts.find((p) => p.includes(noteLine));
    ok(`the access note for stop ${i + 1} is in the same part as its stop`,
       !!holder && holder.includes(stopLine));
  }

  // No part may BEGIN with a continuation line (the "   - notes" shape). That
  // is what a mid-stop cut would look like from the crew's end.
  for (let i = 1; i < plan.parts.length; i++) {
    const firstBodyLine = plan.parts[i].split('\n').find((l) => l.trim().length > 0 && !l.startsWith('Day sheet'));
    ok(`part ${i + 1} does not open on an orphaned note line`,
       !firstBodyLine || !firstBodyLine.startsWith('   - '),
       JSON.stringify(firstBodyLine));
    // The header, one blank line, then content — no stack of empty lines from
    // a section separator that has nothing above it to separate from.
    const lines = plan.parts[i].split('\n');
    eq(`part ${i + 1} opens on its numbering line`, lines[0], `Day sheet ${i + 1} of ${plan.parts.length} - ${LONG_DATE}`);
    eq(`part ${i + 1} has exactly one blank line under the header`, lines[1], '');
    ok(`part ${i + 1} starts its content on line 3`, (lines[2] || '').trim().length > 0, JSON.stringify(lines.slice(0, 4)));
  }
}

// ═══════════ 4. A 4-STOP DAY STILL SENDS AS ONE, BYTE FOR BYTE ════════════
// The commonest day in the book must not change at all. Not "still one text" —
// the SAME text, with no numbering bolted on.
{
  const sheet = composeSheet(4);
  const raw = wholeText(sheet);
  const plan = planSheet(sheet);

  eq('4 stops: still exactly one message', plan.parts.length, 1);
  eq('4 stops: not marked as a split',     plan.split, false);
  eq('4 stops: the body is unchanged, byte for byte', plan.parts[0], raw);
  ok('4 stops: no "(1 of n)" was added to a single message',
     !plan.parts[0].includes(' of '), plan.parts[0].split('\n')[0]);

  // Same for the other ordinary shapes.
  for (const n of [1, 2, 6, 8, 10]) {
    const s = composeSheet(n);
    const r = wholeText(s);
    if (r.length > SERVER_BODY_LIMIT) continue;   // only asserting the fitting ones
    const p = planSheet(s);
    eq(`${n} stops: one message, untouched`, p.parts.length, 1);
    eq(`${n} stops: body identical to the clipboard copy`, p.parts[0], r);
  }
}

// ═══════════ 5. THE BOUNDARY, AND THE DAYS BIGGER THAN TWELVE ═════════════
{
  // Exactly at the ceiling sends as one; one character over splits.
  const atLimit = { head: [], blocks: [['x'.repeat(SERVER_BODY_LIMIT)]], tail: [] };
  const at = planMessageParts(atLimit, DAYSHEET_OPTS);
  eq('a body of exactly 1600 characters is one message', at.parts.length, 1);
  eq('...and is returned unchanged', at.parts[0].length, SERVER_BODY_LIMIT);

  // One character over, in a body that CANNOT be split — a single stop longer
  // than a whole message. This refuses by name rather than truncating.
  const over = planMessageParts(
    { head: [], blocks: [['y'.repeat(SERVER_BODY_LIMIT + 1)]], tail: [] },
    DAYSHEET_OPTS
  );
  eq('a single unsplittable block refuses', over.ok, false);
  eq('...and names which block',            over.tooLongAt, 0);
  eq('...and says why',                     over.reason, 'block');
  eq('...and sends nothing',                over.parts.length, 0);

  // The refusal points at the RIGHT stop when it is buried in a real day.
  const bad = composeSheet(12);
  bad.blocks[7] = ['3:00 PM - The Pathological Estate - ' + 'note '.repeat(400)];
  const badPlan = planSheet(bad);
  eq('a pathological stop mid-run refuses', badPlan.ok, false);
  eq('...and names stop 8, not stop 1',     badPlan.tooLongAt, 7);

  // Days bigger than any crew realistically runs. Every invariant must still hold.
  for (const mult of [2, 3, 5]) {
    const big = composeSheet(12);
    big.blocks = Array.from({ length: mult }, () => big.blocks).flat();
    const p = planSheet(big);
    ok(`${12 * mult} stops: still deliverable`, p.ok, JSON.stringify(p.reason));
    ok(`${12 * mult} stops: every part inside the ceiling`,
       p.parts.every((x) => x.length <= SERVER_BODY_LIMIT),
       'max ' + Math.max(...p.parts.map((x) => x.length)));
    ok(`${12 * mult} stops: every block lands whole`,
       big.blocks.every((b) => p.parts.some((x) => x.includes(b.join('\n')))));
    // Numbering has to be right or a crew member cannot tell what is missing.
    ok(`${12 * mult} stops: part 1 says how many parts there are`,
       p.parts[0].split('\n')[0].endsWith(`(1 of ${p.parts.length})`),
       p.parts[0].split('\n')[0]);
    for (let i = 1; i < p.parts.length; i++) {
      ok(`${12 * mult} stops: part ${i + 1} is numbered on its first line`,
         p.parts[i].startsWith(`Day sheet ${i + 1} of ${p.parts.length} - `),
         p.parts[i].split('\n')[0]);
    }
  }
}

// ═══════════ 6. PROPERTY SWEEP — RANDOM DAYS, SAME INVARIANTS ═════════════
// The shapes above are the ones a human thought of. This is the one that finds
// the boundary nobody pictured: 300 randomly-sized runs, checked against the
// four rules that actually matter.
{
  let seed = 20260803;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  let checked = 0, broke = 0, over = 0, lost = 0, unnumbered = 0;

  for (let t = 0; t < 300; t++) {
    const n = 1 + Math.floor(rnd() * 40);
    const blocks = Array.from({ length: n }, (_, i) => {
      const line = `${i}:00 - Stop ${i} - ` + 'a'.repeat(10 + Math.floor(rnd() * 180));
      return rnd() < 0.4 ? [line, '   - ' + 'n'.repeat(5 + Math.floor(rnd() * 60))] : [line];
    });
    const sheet = { head: [`Day sheet - ${LONG_DATE}`, ''], blocks, tail: ['', 'Flags', '- 1 stop not confirmed'] };
    const p = planSheet(sheet);
    if (!p.ok) continue;               // a giant single block legitimately refuses
    checked++;
    if (p.parts.some((x) => x.length > SERVER_BODY_LIMIT)) over++;
    if (!blocks.every((b) => p.parts.some((x) => x.includes(b.join('\n'))))) broke++;
    const all = p.parts.join('\n');
    if (!blocks.every((b) => all.split(b[0]).length - 1 >= 1)) lost++;
    if (p.parts.length > 1) {
      const numbered = p.parts.every((x, i) =>
        i === 0
          ? x.split('\n')[0].endsWith(`(1 of ${p.parts.length})`)
          : x.startsWith(`Day sheet ${i + 1} of ${p.parts.length} - `));
      if (!numbered) unnumbered++;
    }
  }
  ok('property sweep actually ran', checked > 250, `${checked} plans`);
  eq('no random day produced an over-limit part', over, 0);
  eq('no random day broke a stop across parts',   broke, 0);
  eq('no random day lost a stop',                 lost, 0);
  eq('no random day shipped an unnumbered part',  unnumbered, 0);
}

// ═══════════ 7. THE SHIPPED PATH — DaySheet AND comms STILL USE IT ════════
// Every assertion above is worthless if the component quietly keeps its own
// copy of the splitter. These check the wiring in the files that send.
{
  const ds = src('app/src/lib/DaySheet.svelte');

  ok('DaySheet imports the shared planner', /planMessageParts/.test(ds) && /from '\.\/sms-encoding\.js'/.test(ds));
  ok('DaySheet plans against the SERVER limit, not a local number',
     /limit:\s*SERVER_BODY_LIMIT/.test(ds));
  ok('DaySheet no longer keeps its own budget constant',
     !/PART_BUDGET/.test(ds));
  ok('DaySheet still passes stop blocks, not flattened lines',
     /blocks:\s*sheetBlocks\.stops/.test(ds));
  ok('DaySheet numbers part 1 the way this suite asserts',
     /\(1 of \$\{total\}\)/.test(ds));
  ok('DaySheet numbers later parts the way this suite asserts',
     /Day sheet \$\{n\} of \$\{total\} - \$\{longDate\}/.test(ds));

  // The composition shape the fixture mirrors. If DaySheet changes its
  // separator or drops the note line, this fails and the fixture gets fixed
  // WITH it instead of silently drifting away from the product.
  ok("DaySheet still joins a stop's fields with ' - '", /bits\.join\(' - '\)/.test(ds));
  ok('DaySheet still emits the indented access-note line', /'   - ' \+ notes\.join/.test(ds));
  ok('DaySheet still runs every line through toGsm7', /\.map\(toGsm7\)/.test(ds));

  // ── The send loop: sequential, throttled, reported per person.
  ok('textCrew sends one crew member at a time', /for \(const t of textable\)/.test(ds));
  ok('textCrew leaves a gap between requests', /SEND_GAP_MS/.test(ds) && /await sleep\(SEND_GAP_MS\)/.test(ds));
  ok('textCrew records who got it and who did not', /sendReport\s*=\s*\{\s*ok,\s*failed\s*\}/.test(ds));
  ok('textCrew records how many parts each person actually received', /failed\.push\(\{ name: t\.name, why, got, of \}\)/.test(ds));
  ok('the footer renders the per-person failures', /sendReport\.failed as f/.test(ds));

  // ── Cost, beside the button.
  ok('DaySheet prices the send before the tap', /formatSegmentCost\(sheetSpend\.total\)/.test(ds));
  ok('DaySheet prices the TAP, not the body (every crew member pays)',
     /perPerson \* Math\.max\(1, textable\.length\)/.test(ds));

  const cq = src('app/src/lib/ChaseQueue.svelte');
  ok('ChaseQueue counts each row with the real counter', /smsParts\(r\.sms\)/.test(cq));
  ok('ChaseQueue shows the per-row length when a draft is more than one text', /sends as \{seg\.segments\} texts/.test(cq));
  ok('ChaseQueue prices the batch all-in', /formatSegmentCost\(segments\)/.test(cq));
  ok('ChaseQueue shows that price beside the send button', /about <span class="num">\{batchSeg\.cost\}<\/span>/.test(cq));
  ok('ChaseQueue names who missed a batch send', /missed\.push\(row\.name\)/.test(cq));

  const cm = src('app/src/lib/comms.svelte.js');
  ok('sendSMS refuses an over-limit body before the network call',
     /SERVER_BODY_LIMIT/.test(cm) && /trimmed\.length > SERVER_BODY_LIMIT/.test(cm));
  ok('...measuring it exactly as the server does (trim, then length)',
     /const trimmed = body\.trim\(\);/.test(cm));

  // The ceiling itself, against the function that owns it. If someone raises or
  // lowers twilioSend's limit, this suite says so on the next run.
  const fn = src('reference/cwc-functions/index.js');
  const m = fn.match(/text\.length\s*>\s*(\d+)/);
  ok('the mirrored ceiling still matches twilioSend', !!m && Number(m[1]) === SERVER_BODY_LIMIT,
     m ? `server says ${m[1]}, sms-encoding.js says ${SERVER_BODY_LIMIT}` : 'no length check found in functions/index.js');
}

// ═══════════ 8. WHAT IT COSTS — ALL-IN, NOT THE STICKER ═══════════════════
// Ontario A2P traffic carries a Canadian carrier pass-through fee on top of
// Twilio's USD $0.0083 list price, which puts the real number at $0.016-$0.018
// a segment. A product that quotes the sticker understates an operator's bill
// by half.
{
  ok('the quoted rate is inside the measured Ontario band',
     SEGMENT_COST_CAD >= 0.016 && SEGMENT_COST_CAD <= 0.018, String(SEGMENT_COST_CAD));
  ok('and it is the top of that band, not the bottom',
     SEGMENT_COST_CAD >= SEGMENT_COST_CAD_LOW);
  ok('it is roughly double the US sticker, which is the whole point',
     SEGMENT_COST_CAD > 0.0083 * 1.8, String(SEGMENT_COST_CAD));

  eq('nothing costs nothing',              formatSegmentCost(0), '$0.00');
  eq('one segment',                        formatSegmentCost(1), '$0.02');
  eq('ten segments',                       formatSegmentCost(10), '$0.18');
  eq('a hundred segments',                 formatSegmentCost(100), '$1.80');
  eq('segments are counted, not chars',    segmentCostCAD(50), 50 * SEGMENT_COST_CAD);
  eq('a negative count cannot invent money', segmentCostCAD(-5), 0);

  // THE INVARIANT THE SUB-CENT BRANCH PROTECTS, asserted as an invariant
  // rather than as a string. At today's rate no positive count can round to
  // "$0.00", so that branch is currently unreachable — it exists so that
  // dropping SEGMENT_COST_CAD can never make a real send read as free, and
  // this is the assertion that would still hold if it did.
  let readsFree = 0;
  for (let n = 1; n <= 500; n++) if (formatSegmentCost(n) === '$0.00') readsFree++;
  eq('no send that costs something ever reads as free', readsFree, 0);

  // The real bill for the real bad day: a 12-stop sheet to a 3-person crew.
  const plan = planSheet(composeSheet(12));
  const perPerson = plan.parts.reduce((n, b) => n + smsParts(b).segments, 0);
  ok('a 12-stop sheet to a 3-person crew is priced, not guessed',
     segmentCostCAD(perPerson * 3) > 0);
  ok('and it is billed by segment, not by text',
     perPerson > plan.parts.length,
     `${perPerson} segments across ${plan.parts.length} texts`);
}

// ═══════════ 9. DEGENERATE INPUT CANNOT CRASH THE MORNING ═════════════════
{
  const empty = planMessageParts({}, DAYSHEET_OPTS);
  eq('no sections at all is one empty body, not a throw', empty.ok, true);
  eq('...and it is empty',                                empty.parts[0], '');

  const noBlocks = planMessageParts({ head: ['Day sheet - x'], blocks: [], tail: [] }, DAYSHEET_OPTS);
  eq('a day with no stops still plans', noBlocks.ok, true);
  eq('...as one message',               noBlocks.parts.length, 1);

  ok('null is survivable', planMessageParts(null, DAYSHEET_OPTS).ok === true);
  ok('no options is survivable', planMessageParts(composeSheet(4)).ok === true);

  // A tail longer than a whole message refuses rather than shipping a part the
  // server will bounce.
  const fatTail = planMessageParts(
    { head: ['h'], blocks: [['a'.repeat(500)], ['b'.repeat(500)], ['c'.repeat(500)], ['d'.repeat(500)]],
      tail: ['t'.repeat(SERVER_BODY_LIMIT)] },
    DAYSHEET_OPTS
  );
  eq('an over-long footer refuses instead of overflowing', fatTail.ok, false);
  eq('...and says it was the footer',                      fatTail.reason, 'tail');
}

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  x ' + f);
}
const twelve = wholeText(composeSheet(12));
const twelvePlan = planSheet(composeSheet(12));
console.log(
  `\nday sheet limits: ${pass} passed, ${fail} failed` +
  `  (12-stop sheet ${twelve.length} chars > ${SERVER_BODY_LIMIT} limit, ` +
  `sends as ${twelvePlan.parts.length} parts, longest ${Math.max(...twelvePlan.parts.map((p) => p.length))} chars)\n`
);
process.exit(fail ? 1 : 0);
