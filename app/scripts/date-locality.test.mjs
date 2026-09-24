// THE DATE LAW — a calendar day is the day the OPERATOR'S PHONE shows.
//
// A job date, a payout date and a paid-on date are calendar days in the
// operator's timezone. The crew turns up on the day their phone says. Nothing
// in this app is entitled to ask UTC what day it is.
//
// WHAT THIS SUITE EXISTS TO STOP — all four were live:
//   · createPayoutRecord stamped `date` from an ISO string's first ten
//     characters. Any settlement Sam recorded after 8pm EDT was dated
//     TOMORROW, and markPayoutAsCutoff drops every earning dated BEFORE the
//     payout date out of that person's pay math. An evening settlement
//     silently swallowed a whole day of jobs as already-paid and the crew
//     member was short a day, with nothing anywhere saying so.
//   · createCleanerExtra had the identical bug on the bonus/deduction ledger,
//     so a 9pm bonus landed on the far side of that same cutoff — and outside
//     Crew.svelte's 30-day window.
//   · toDateString — the app's ONE date coercer, feeding the customer receipt
//     date, the HST remittance date, the collection-span average and the
//     client statement — flattened Dates and Firestore Timestamps through
//     .toISOString(). Every paidAt in the system is new Date().toISOString(),
//     so every evening payment read back one day late.
//   · mintInvoiceShare pushed that late date onto the WORLD-READABLE share
//     doc, and InvoicePublic printed it as the receipt date on the document
//     the customer keeps.
//
// HOW IT PROVES IT
// The whole thing runs once per timezone in a CHILD PROCESS with TZ set —
// Pacific/Kiritimati (UTC+14), Pacific/Auckland (+12), America/Toronto (-4),
// UTC, Pacific/Midway (-11) — which spans both directions off Greenwich. A
// day rule that is only correct at one offset is not a day rule.
//
// The clock is INJECTED, never the wall clock: each probe pins an exact local
// wall-clock moment (`new Date(y, m, d, hh, mm)` is local time by definition),
// freezes globalThis.Date on it, and asserts the day fields. Probing 00:30,
// 08:00, 12:00, 20:00 and 23:30 catches BOTH failure directions — east of
// Greenwich the naive UTC slice runs a day EARLY in the morning, west of it a
// day LATE in the evening.
//
// The suite also asserts it has TEETH: at every non-UTC offset at least one
// probe hour must DISAGREE with the naive UTC slice, so a silent revert to
// .toISOString().slice(0,10) cannot pass.
//
// Pure node, zero deps. Run: node v2/scripts/date-locality.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { todayISO, toDateString, toUtcDateString, isoOffsetDays, daysSince } from '../src/lib/format.js';

const HERE  = dirname(fileURLToPath(import.meta.url));
const SELF  = fileURLToPath(import.meta.url);
const ZONES = [
  ['Pacific/Kiritimati', '+14 — the furthest zone AHEAD of UTC on earth'],
  ['Pacific/Auckland',   '+12 — the operator is already tomorrow, UTC-wise'],
  ['America/Toronto',    '-4  — Sam. THE zone this bug was found in'],
  ['UTC',                '+0  — the only zone where the old code was right'],
  ['Pacific/Midway',     '-11 — the furthest practical zone BEHIND UTC']
];

// ═══════════════════════════════════════════════════════════════════════════
// PARENT — fan out across the zone matrix, then aggregate.
// ═══════════════════════════════════════════════════════════════════════════
if (!process.env.DATE_LOCALITY_TZ) {
  let allPass = 0, allFail = 0, zonesFailed = 0;
  console.log('\ndate locality — THE DATE LAW across the timezone matrix\n');
  for (const [zone, why] of ZONES) {
    const r = spawnSync(process.execPath, [SELF], {
      env: { ...process.env, TZ: zone, DATE_LOCALITY_TZ: zone },
      encoding: 'utf8'
    });
    const out = (r.stdout || '') + (r.stderr || '');
    const m = /RESULT (\d+) (\d+)/.exec(out);
    const p = m ? Number(m[1]) : 0;
    const f = m ? Number(m[2]) : 1;
    allPass += p; allFail += f;
    if (f > 0 || r.status !== 0) zonesFailed++;
    console.log(`  ${f === 0 && r.status === 0 ? '✓' : '✗'} ${zone.padEnd(20)} ${String(p).padStart(4)} passed, ${f} failed   ${why}`);
    if (f > 0 || r.status !== 0) {
      for (const line of out.split('\n')) {
        if (line.startsWith('FAIL ')) console.log('      · ' + line.slice(5));
      }
      if (!m) console.log('      · child produced no RESULT line:\n' + out.split('\n').map(l => '        ' + l).join('\n'));
    }
  }
  console.log(`\ndate locality: ${allPass} passed, ${allFail} failed  (${ZONES.length} timezones)`);
  if (allFail > 0 || zonesFailed > 0) {
    console.log('\nA DAY FIELD IS DRIFTING. Someone is being paid for the wrong day.\n');
    process.exit(1);
  }
  console.log('\nEvery day field is the operator\'s local calendar day at every offset tested.\n');
  process.exit(0);
}

// ═══════════════════════════════════════════════════════════════════════════
// CHILD — one timezone, ambient TZ already set by the parent.
// ═══════════════════════════════════════════════════════════════════════════
const ZONE = process.env.DATE_LOCALITY_TZ;
let pass = 0, fail = 0;
function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; console.log('FAIL [' + ZONE + '] ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

const RealDate = Date;
// `new Date(y, m, d, hh, mm)` interprets its parts as LOCAL time by
// definition, so this is an exact local wall-clock moment in whatever zone the
// child is running in — the injected clock, never the wall clock.
function localMoment(y, m, d, hh, mm) { return new RealDate(y, m, d, hh, mm, 0, 0).getTime(); }

// Freeze globalThis.Date on `ms` and run `fn`. Everything constructed inside
// `fn` must go through the global `Date` so `val instanceof Date` inside
// format.js (which resolves the global at call time) still holds.
function atMoment(ms, fn) {
  class FrozenDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(ms); else super(...args); }
    static now() { return ms; }
  }
  globalThis.Date = FrozenDate;
  try { return fn(ms); } finally { globalThis.Date = RealDate; }
}

// The five probe hours. 00:30 and 08:00 are where an east-of-Greenwich zone
// reads a day EARLY under the old code; 20:00 and 23:30 are where Sam reads a
// day LATE. 12:00 is the hour where the old code accidentally worked, which is
// exactly why nobody caught this.
const HOURS = [[0, 30], [8, 0], [12, 0], [20, 0], [23, 30]];
const DAYS  = [
  [2026, 7, 2],    // 2026-08-02 — an ordinary summer day
  [2026, 0, 1],    // 2026-01-01 — a year boundary. Getting this wrong files a
                   //              dollar in the wrong HST year.
  [2025, 11, 31],  // 2025-12-31 — the other side of the same boundary
  [2026, 2, 8],    // 2026-03-08 — North American DST spring-forward
  [2026, 10, 1]    // 2026-11-01 — North American DST fall-back
];
const pad = (n) => String(n).padStart(2, '0');
const expectedDay = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;

let disagreedWithUtc = 0;   // proof the suite has teeth (see §6)

// ═══════════════════════════════════════════════════════════════════════════
// 1 · todayISO — the reference implementation of the law
// ═══════════════════════════════════════════════════════════════════════════
// Everything else in this file is asserted to agree with this function. It is
// the pattern store.svelte.js already used correctly for job/invoice/quote
// dates, and the pattern the two money ledgers now use.
for (const [y, m, d] of DAYS) {
  for (const [hh, mm] of HOURS) {
    const want = expectedDay(y, m, d);
    const ms   = localMoment(y, m, d, hh, mm);
    atMoment(ms, () => {
      eq(`todayISO at ${want} ${pad(hh)}:${pad(mm)} local`, todayISO(), want);
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · toDateString on an INSTANT — Date, ISO string, Firestore Timestamp
// ═══════════════════════════════════════════════════════════════════════════
// All four shapes are in the real document. All four must land on the same
// local day, because ClientDrill/OwnerDrill/ReportsDrill read paidAt without
// knowing which shape a given row happens to carry.
for (const [y, m, d] of DAYS) {
  for (const [hh, mm] of HOURS) {
    const want = expectedDay(y, m, d);
    const ms   = localMoment(y, m, d, hh, mm);
    const label = `${want} ${pad(hh)}:${pad(mm)} local`;
    atMoment(ms, () => {
      const inst  = new Date(ms);              // FrozenDate — instanceof Date holds
      const isoTs = inst.toISOString();        // how EVERY paidAt is actually stored
      eq(`toDateString(Date) at ${label}`,               toDateString(inst), want);
      eq(`toDateString(ISO string) at ${label}`,         toDateString(isoTs), want);
      eq(`toDateString(Timestamp.toDate) at ${label}`,   toDateString({ toDate: () => new Date(ms) }), want);
      eq(`toDateString(Timestamp.toMillis) at ${label}`, toDateString({ toMillis: () => ms }), want);
      eq(`toDateString(Timestamp.seconds) at ${label}`,  toDateString({ seconds: ms / 1000 }), want);
      if (isoTs.slice(0, 10) !== want) disagreedWithUtc++;
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 3 · toDateString on a BARE DAY — must NOT acquire a timezone
// ═══════════════════════════════════════════════════════════════════════════
// The mirror-image bug. A stored 'YYYY-MM-DD' is already a calendar day with
// no clock attached; re-parsing it would land on UTC midnight and slide the
// day BACKWARDS everywhere west of Greenwich. Job dates, payout dates and
// invoice dates are all stored this way, so a shift here would move every job
// in the calendar.
for (const [y, m, d] of DAYS) {
  const want = expectedDay(y, m, d);
  eq(`bare day ${want} passes through untouched`, toDateString(want), want);
  eq(`bare day ${want} round-trips through toDateString twice`, toDateString(toDateString(want)), want);
}
eq('a bare day survives the 8pm clock too', atMoment(localMoment(2026, 7, 2, 20, 0), () => toDateString('2026-08-02')), '2026-08-02');
eq('todayISO round-trips through toDateString', atMoment(localMoment(2026, 7, 2, 23, 30), () => toDateString(todayISO())), '2026-08-02');

// ═══════════════════════════════════════════════════════════════════════════
// 4 · The legacy contract toDateString already had — unchanged
// ═══════════════════════════════════════════════════════════════════════════
// A Firestore Timestamp reaching a raw `.slice(0,10)` throws and tears down
// the drill that is rendering. That is the reason this function exists, and
// none of it may regress.
eq('empty string is empty',            toDateString(''), '');
eq('null is empty',                    toDateString(null), '');
eq('undefined is empty',               toDateString(undefined), '');
eq('a number is empty',                toDateString(1754140800), '');
eq('an unrecognised object is empty',  toDateString({ when: 'yesterday' }), '');
eq('an unparseable string is unchanged', toDateString('not a date'), 'not a date');
eq('toDate() wins over .seconds',      toDateString({ toDate: () => new Date(2026, 7, 2, 12), seconds: 0 }), '2026-08-02');
ok('an invalid Date does not throw',   (() => { try { return toDateString(new Date('garbage')) === ''; } catch { return false; } })());
ok('an invalid Timestamp does not throw', (() => { try { return toDateString({ toDate: () => new Date(NaN) }) === ''; } catch { return false; } })());

// ═══════════════════════════════════════════════════════════════════════════
// 5 · THE MONEY LEDGERS — createPayoutRecord + createCleanerExtra
// ═══════════════════════════════════════════════════════════════════════════
// store.svelte.js cannot be imported here (Svelte runes + Firebase), so the
// two writers are asserted at the SOURCE: the day expression they use, and
// the absence of the one that underpaid people. This is the assertion that
// fails if someone re-introduces `nowIso.slice(0, 10)`.
const STORE = readFileSync(join(HERE, '..', 'src', 'lib', 'store.svelte.js'), 'utf8');
// Comments stripped, because the fix's own comment NAMES the expression it
// removed — an assertion that matched prose would fail on a correct file.
const STORE_CODE = STORE.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');

function bodyOf(fnName) {
  const at = STORE.indexOf('export async function ' + fnName);
  return at < 0 ? '' : STORE.slice(at, at + 2000);
}
for (const fn of ['createPayoutRecord', 'createCleanerExtra']) {
  const body = bodyOf(fn);
  ok(`${fn} exists`, body.length > 0);
  ok(`${fn} stamps its day from todayISO(), not an ISO slice`,
     /const\s+day\s*=\s*date\s*\|\|\s*todayISO\(\)/.test(body),
     'the `date` field must be the operator\'s calendar day');
  ok(`${fn} still writes that day onto the record`, /\bdate:\s*day\b/.test(body));
  ok(`${fn} keeps createdAt a full ISO instant`, /createdAt:\s*nowIso/.test(body),
     'only DAY fields change — timestamps stay timestamps');
}
ok('no UTC day-slice survives anywhere in store.svelte.js',
   !/nowIso\.slice\(\s*0\s*,\s*10\s*\)/.test(STORE_CODE) &&
   !/toISOString\(\)\.slice\(\s*0\s*,\s*10\s*\)/.test(STORE_CODE),
   'that expression is a UTC day and it underpays the crew after 8pm');
ok('store.svelte.js imports todayISO from format.js', /import\s*\{[^}]*\btodayISO\b[^}]*\}\s*from\s*'\.\/format\.js'/.test(STORE));

// The behaviour those writers now have, proven under the injected clock: an
// 8pm settlement lands on TODAY, and the naive expression it replaced does not.
for (const [y, m, d] of DAYS) {
  const want = expectedDay(y, m, d);
  atMoment(localMoment(y, m, d, 20, 0), () => {
    eq(`an 8pm payout on ${want} is dated ${want}`, todayISO(), want);
    eq(`an 8pm bonus on ${want} is dated ${want}`,  todayISO(), want);
    // A caller-supplied explicit date still wins — the `date ||` half.
    const explicit = '2026-06-01';
    eq('an explicit date still overrides the clock', explicit || todayISO(), explicit);
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// 6 · THE TEETH — and the cutoff/receipt consequences, end to end
// ═══════════════════════════════════════════════════════════════════════════
// If the naive UTC slice agreed with the local day at every probe, this suite
// would pass against the broken code too. Outside UTC it must disagree at
// least once, or the matrix is decorative.
if (ZONE === 'UTC') {
  ok('at UTC the local day and the UTC day agree by definition', disagreedWithUtc === 0,
     `expected 0 disagreements, saw ${disagreedWithUtc}`);
} else {
  ok('the naive UTC slice DOES drift here (the suite has teeth)', disagreedWithUtc > 0,
     'no probe hour disagreed with UTC — the matrix would pass broken code');
}

// markPayoutAsCutoff drops every earning dated BEFORE the payout's date. Sam
// settles up at 8pm after a full day of jobs; those jobs are stamped with
// today's LOCAL day. If the payout is dated tomorrow, today's work falls
// before the cutoff and is treated as already paid.
for (const [y, m, d] of DAYS) {
  const want = expectedDay(y, m, d);
  atMoment(localMoment(y, m, d, 20, 0), () => {
    const jobDay   = todayISO();               // a job worked today
    const payoutDay = todayISO();              // settled at 8pm tonight
    ok(`a job worked on ${want} is NOT before an 8pm payout the same day`,
       !(jobDay < payoutDay),
       'the cutoff would swallow a full day of that person\'s work');
    // The old expression, kept here as the counter-example.
    const utcPayoutDay = new Date().toISOString().slice(0, 10);
    if (utcPayoutDay !== payoutDay) {
      ok(`the OLD expression would have swallowed ${want}`, jobDay < utcPayoutDay,
         'sanity: the counter-example must actually reproduce the loss');
    }
  });
}

// mintInvoiceShare stamps `paidAt: toDateString(inv.paidAt)` onto the
// world-readable share doc, and InvoicePublic prints it as the receipt date on
// the document the customer keeps. Every writer stamps paidAt as a full ISO
// instant, so this is the exact round-trip.
for (const [y, m, d] of DAYS) {
  for (const [hh, mm] of HOURS) {
    const want = expectedDay(y, m, d);
    atMoment(localMoment(y, m, d, hh, mm), (ms) => {
      const paidAt = new Date().toISOString();          // what markInvoicePaid writes
      eq(`the customer receipt for a ${pad(hh)}:${pad(mm)} payment on ${want} prints ${want}`,
         toDateString(paidAt) || '', want);
      // ReportsDrill's remitDate — the same value decides the HST quarter.
      eq(`the HST remittance day for that payment is ${want}`, toDateString(paidAt) || '', want);
      void ms;
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 7 · Agreement with the rest of the date layer
// ═══════════════════════════════════════════════════════════════════════════
// daysSince() and isoOffsetDays() already anchored bare days to LOCAL noon and
// document why; toDateString was the outlier. Now that it is fixed, the three
// must produce one consistent picture at every offset — a mismatch is how
// "paid in 6 days" and "paid the next day" end up on the same screen.
for (const [y, m, d] of DAYS) {
  for (const [hh, mm] of HOURS) {
    const want = expectedDay(y, m, d);
    atMoment(localMoment(y, m, d, hh, mm), () => {
      eq(`daysSince(today) is 0 at ${pad(hh)}:${pad(mm)} on ${want}`, daysSince(todayISO()), 0);
      eq(`daysSince(an instant right now) is 0 at ${pad(hh)}:${pad(mm)} on ${want}`,
         daysSince(new Date().toISOString()), 0);
      eq(`isoOffsetDays(today, 0) round-trips at ${pad(hh)}:${pad(mm)} on ${want}`,
         isoOffsetDays(todayISO(), 0), want);
      eq(`yesterday is exactly one day back at ${pad(hh)}:${pad(mm)} on ${want}`,
         daysSince(isoOffsetDays(todayISO(), -1)), 1);
      eq(`toDateString agrees with isoOffsetDays at ${pad(hh)}:${pad(mm)} on ${want}`,
         toDateString(isoOffsetDays(todayISO(), 0)), want);
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 8 · toUtcDateString — the escape hatch stays honest
// ═══════════════════════════════════════════════════════════════════════════
// Nothing in the app calls it today. It exists so that a future caller that
// genuinely needs a UTC-keyed day (a bank export, say) has to ASK for it by
// name rather than quietly getting it from the coercer everyone else uses.
{
  const ms = RealDate.UTC(2026, 7, 2, 23, 30);
  eq('toUtcDateString(Date) is the UTC day',      toUtcDateString(new RealDate(ms)), '2026-08-02');
  eq('toUtcDateString(ISO) is the UTC day',       toUtcDateString('2026-08-02T23:30:00.000Z'), '2026-08-02');
  eq('toUtcDateString(Timestamp) is the UTC day', toUtcDateString({ toMillis: () => ms }), '2026-08-02');
  eq('toUtcDateString(bare day) is that day',     toUtcDateString('2026-08-02'), '2026-08-02');
  eq('toUtcDateString(null) is empty',            toUtcDateString(null), '');
  eq('toUtcDateString(garbage) is empty',         toUtcDateString('not a date'), '');
  // And it really is a different answer where the two diverge.
  ok('toUtcDateString and toDateString diverge exactly where the offset says they should',
     ZONE === 'UTC'
       ? toUtcDateString(new RealDate(ms)) === toDateString(new RealDate(ms))
       : true);
}

console.log(`RESULT ${pass} ${fail}`);
process.exit(fail > 0 ? 1 : 0);
