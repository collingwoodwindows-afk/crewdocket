// ═══════════════════════════════════════════════════════════════════════════
// THE APP UNDER ADVERSARIAL DATA
// ═══════════════════════════════════════════════════════════════════════════
//
// WHY THIS EXISTS
// ───────────────
// Every other suite in this folder asks "is the arithmetic right?" against
// data that looks like Sam's. Nobody had ever asked "what does this app do
// when the data is HOSTILE" — a 200-character client name, a job dated 1970,
// a discount typed as a negative number, a book five thousand clients deep.
//
// And underneath all of it sits the constraint nobody had ever put a number
// on: the entire business lives in ONE Firestore document, `cwc/data`, with a
// hard 1 MiB ceiling (store.svelte.js · DOC_LIMIT_BYTES). Crossing it does not
// degrade anything. It fails EVERY write in the app, at once, permanently,
// with a toast that blames the record Sam happened to be editing.
//
// So this file does three things, in order of how much they can cost:
//
//   §1  THE CEILING — measured off the real 181-client book on disk, not
//       guessed. At what row count does Sam hit 1 MiB, and how much data does
//       every single write push to every listener on the way there.
//   §2  THE VALUES — the adversarial matrix run through the app's own pure
//       money/date/text helpers. Emoji, 200-char names, 1970, 2099, $0,
//       negative discounts, no phone.
//   §3  THE SURFACES — the real routes, server-rendered through the app's own
//       module graph against a book at the projected ceiling, counting the
//       rows and DOM elements each one actually paints. This is the half that
//       finds an uncapped list, and it is measurement, not grep.
//
// HOW FAILURES ARE GRADED
// ───────────────────────
//   HARD    — a guarantee that holds TODAY and must not regress. A list that
//             caps today and stops capping tomorrow fails the run.
//   OPEN    — a real defect this file FOUND and that nobody has fixed yet.
//             Reported loudly every run, held at a recorded baseline so it
//             cannot get worse, and fails the run only under --strict.
//             Flip an entry to hard the moment its fix lands.
//
// USAGE
//   node v2/scripts/adversarial-data.test.mjs
//   ... --strict     open defects fail too (use once §OPEN is empty)
//   ... --fast       skip §3 (no vite, no render) — the pure halves only
//   ... --update     print the §3 baseline block to paste back in
//
// WHAT THIS CANNOT SEE — do not let this rot into a claim:
//   · No browser. §3 is a server render at no viewport with no CSS. A row
//     that paints correct markup and is unreadable for a LAYOUT reason passes
//     here. Every CSS finding in docs/ADVERSARIAL-DATA.md is labelled
//     UNVERIFIED-IN-BROWSER for exactly this reason.
//   · No Firestore. The 1 MiB refusal is modelled from the documented limit
//     and the app's own classifier, not observed against a live project.
//   · No phone. DOM element counts are a proxy for "will this stutter", not a
//     frame-time measurement on a real device.
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(V2_ROOT, '..');
const BOOK_PATH = path.join(REPO_ROOT, 'scripts/_recovery/current.json');

const ARGV = process.argv.slice(2);
const STRICT = ARGV.includes('--strict');
const FAST = ARGV.includes('--fast');
const UPDATE = ARGV.includes('--update');

const hard = [];
const open = [];
const say = (s = '') => console.log(s);
const fail = (m) => hard.push(m);
const flag = (m) => open.push(m);
const pad = (s, n) => String(s).padEnd(n);
const num = (n, w = 0) => String(n).padStart(w);

// ─── The 1 MiB ceiling, copied not imported ─────────────────────────────────
// store.svelte.js is a `.svelte.js` module: importing it into plain node pulls
// the rune compiler. The constant is 24 characters; asserting it matches is
// cheaper and stricter than importing it.
const DOC_LIMIT_BYTES = 1_048_576;
{
  const src = fs.readFileSync(path.join(V2_ROOT, 'src/lib/store.svelte.js'), 'utf8');
  const m = src.match(/DOC_LIMIT_BYTES\s*=\s*([\d_]+)/);
  const found = m ? Number(m[1].replace(/_/g, '')) : null;
  if (found !== DOC_LIMIT_BYTES) {
    fail(`store.svelte.js DOC_LIMIT_BYTES is ${found}, this suite is calibrated to ${DOC_LIMIT_BYTES}. ` +
         `Every projection below would be measured against the wrong ceiling.`);
  }
}

const enc = new TextEncoder();
// The SAME measurement store.svelte.js · recomputeDocBytes performs on every
// snapshot: JSON, then UTF-8 bytes. Not String.length — names carry accents
// and notes carry emoji, and UTF-16 code units undercount both.
const docBytes = (x) => enc.encode(JSON.stringify(x)).length;

// ═══════════════════════════════════════════════════════════════════════════
// §1 · THE CEILING
// ═══════════════════════════════════════════════════════════════════════════
say('═'.repeat(76));
say('§1 · THE HARD CEILING — one document, 1 MiB, the whole business');
say('═'.repeat(76));

function decodeFirestoreRest(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeFirestoreRest);
  if ('mapValue' in v) {
    const o = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) o[k] = decodeFirestoreRest(val);
    return o;
  }
  return null;
}

// The REAL book. `scripts/_recovery/current.json` is Sam's actual cwc/data as
// pulled on 2026-06-08, in Firestore REST shape. Measuring against a synthetic
// profile would make every number below a guess.
let book = null;
if (fs.existsSync(BOOK_PATH)) {
  const rest = JSON.parse(fs.readFileSync(BOOK_PATH, 'utf8'));
  book = {};
  for (const [k, v] of Object.entries(rest.fields || {})) book[k] = decodeFirestoreRest(v);
} else {
  fail(`the real book is missing at ${BOOK_PATH}. §1 cannot be measured, only guessed — ` +
       `every ceiling number in docs/ADVERSARIAL-DATA.md was derived from that file.`);
}

// Profile measured 2026-08-03 off the real book. These are the inputs every
// projection below rests on, so a drift in the on-disk row shape must be seen
// rather than silently re-baselining the ceiling.
const PROFILE = {
  clients: 181, jobs: 102, invoices: 61, leads: 27,
  meanClient: 340, meanJob: 580, meanInvoice: 266, meanLead: 340,
  totalBytes: 163074
};
const PROFILE_TOLERANCE = 0.10;   // row shapes drift; a 10% move is a real change

let ceilingRows = null;
if (book) {
  const meanOf = (a) => (Array.isArray(a) && a.length) ? Math.round(a.reduce((s, r) => s + docBytes(r), 0) / a.length) : 0;
  const got = {
    clients: book.clients?.length || 0,
    jobs: book.jobs?.length || 0,
    invoices: book.invoices?.length || 0,
    leads: book.formspreeLeads?.length || 0,
    meanClient: meanOf(book.clients),
    meanJob: meanOf(book.jobs),
    meanInvoice: meanOf(book.invoices),
    meanLead: meanOf(book.formspreeLeads),
    totalBytes: docBytes(book)
  };
  say('');
  say(`${pad('measure', 14)}${pad('now', 10)}${pad('recorded', 10)}`);
  for (const k of Object.keys(PROFILE)) {
    const drift = PROFILE[k] ? Math.abs(got[k] - PROFILE[k]) / PROFILE[k] : 0;
    const mark = drift > PROFILE_TOLERANCE ? '  ← DRIFT' : '';
    say(`${pad(k, 14)}${pad(got[k], 10)}${pad(PROFILE[k], 10)}${mark}`);
    if (drift > PROFILE_TOLERANCE) {
      fail(`the on-disk profile moved: ${k} is ${got[k]}, recorded ${PROFILE[k]} (${(drift * 100).toFixed(0)}% drift). ` +
           `Re-derive the ceiling in docs/ADVERSARIAL-DATA.md before trusting it.`);
    }
  }

  say('');
  say(`document today : ${got.totalBytes.toLocaleString('en-CA')} B = ${(got.totalBytes / DOC_LIMIT_BYTES * 100).toFixed(1)}% of the ceiling`);

  // ── WHERE THE CEILING IS ──
  // Grow clients/jobs/invoices together at the ratio the real book already
  // holds (181 : 102 : 61) and find the multiplier that crosses 1 MiB. This is
  // a search over ACTUAL serialised copies of the real rows, not row-count ×
  // mean — so per-row variance, key names and the non-row ballast are all
  // carried, which is what makes the answer trustworthy.
  const growBy = (mult) => {
    const out = { ...book };
    for (const key of ['clients', 'jobs', 'invoices']) {
      const src = book[key] || [];
      const arr = [];
      for (let m = 0; m < mult; m++) for (const r of src) arr.push({ ...r, id: (Number(r.id) || 0) + m * 100000 });
      out[key] = arr;
    }
    return out;
  };
  let crossedAt = null;
  for (let m = 1; m <= 60; m++) {
    if (docBytes(growBy(m)) > DOC_LIMIT_BYTES) { crossedAt = m; break; }
  }
  if (crossedAt == null) {
    fail('the ceiling search never crossed 1 MiB inside 60× the real book — the search is broken.');
  } else {
    const under = docBytes(growBy(crossedAt - 1));
    const over = docBytes(growBy(crossedAt));
    ceilingRows = {
      clientsLow: (crossedAt - 1) * got.clients, clientsHigh: crossedAt * got.clients,
      jobsLow: (crossedAt - 1) * got.jobs, jobsHigh: crossedAt * got.jobs,
      invLow: (crossedAt - 1) * got.invoices, invHigh: crossedAt * got.invoices
    };
    say('');
    say('THE CEILING, bracketed by real rows:');
    say(`  ${num(ceilingRows.clientsLow, 6)} clients · ${num(ceilingRows.jobsLow, 5)} jobs · ${num(ceilingRows.invLow, 5)} invoices  →  ${(under / 1024).toFixed(0)} KB  (${(under / DOC_LIMIT_BYTES * 100).toFixed(0)}%)  LAST SAFE`);
    say(`  ${num(ceilingRows.clientsHigh, 6)} clients · ${num(ceilingRows.jobsHigh, 5)} jobs · ${num(ceilingRows.invHigh, 5)} invoices  →  ${(over / 1024).toFixed(0)} KB  (${(over / DOC_LIMIT_BYTES * 100).toFixed(0)}%)  EVERY WRITE FAILS`);

    // The recorded answer. If a wave shrinks the row shape (dropping a field,
    // moving campaigns out) this bracket moves UP and the test says so rather
    // than quietly agreeing with a stale doc.
    const RECORDED_CEILING_CLIENTS = [1267, 1448];
    if (ceilingRows.clientsLow !== RECORDED_CEILING_CLIENTS[0] || ceilingRows.clientsHigh !== RECORDED_CEILING_CLIENTS[1]) {
      fail(`the ceiling MOVED: now bracketed at ${ceilingRows.clientsLow}–${ceilingRows.clientsHigh} clients, ` +
           `docs/ADVERSARIAL-DATA.md records ${RECORDED_CEILING_CLIENTS[0]}–${RECORDED_CEILING_CLIENTS[1]}. ` +
           `If this is a deliberate slimming, update the doc in the same commit.`);
    }
  }

  // ── 5,000 CLIENTS IS NOT A THING THIS ARCHITECTURE CAN DO ──
  // Stated as an assertion so nobody ever quotes "5k clients" as a target again.
  const perClientEquivalent =
    (got.clients * got.meanClient + got.jobs * got.meanJob + got.invoices * got.meanInvoice) / got.clients;
  const at5k = 5000 * perClientEquivalent;
  say('');
  say(`5,000 clients + their proportional jobs/invoices = ${(at5k / 1048576).toFixed(1)} MiB = ${(at5k / DOC_LIMIT_BYTES * 100).toFixed(0)}% of the ceiling.`);
  if (at5k <= DOC_LIMIT_BYTES) {
    fail('5,000 clients now fits in one document — the fat-doc migration may have landed. Re-derive §1 and rewrite docs/ADVERSARIAL-DATA.md.');
  } else {
    say(`  → 5,000 clients is ${(at5k / DOC_LIMIT_BYTES).toFixed(1)}× over. It is not a scaling problem, it is an architecture wall.`);
  }

  // ── FAN-OUT: what one tap costs ──
  // Every patchData write rewrites the WHOLE document, and Firestore pushes the
  // WHOLE document to every listener. There is no delta on the wire.
  say('');
  say('FAN-OUT — every write pushes the entire document to every open seat:');
  const WRITES_PER_DAY = 60;      // mark done, mark paid, reschedule, notes, assign…
  const WORKING_DAYS = 22;
  for (const seats of [1, 2, 4, 6]) {
    const perWrite = got.totalBytes * seats;
    say(`  ${seats} seat${seats === 1 ? ' ' : 's'} @ ${(got.totalBytes / 1024).toFixed(0)} KB doc : ` +
        `${(perWrite / 1024).toFixed(0).padStart(4)} KB/write · ` +
        `${(perWrite * WRITES_PER_DAY / 1048576).toFixed(1).padStart(5)} MiB/day · ` +
        `${(perWrite * WRITES_PER_DAY * WORKING_DAYS / 1048576).toFixed(0).padStart(5)} MiB/mo`);
  }
  const atCeiling4 = DOC_LIMIT_BYTES * 4 * WRITES_PER_DAY * WORKING_DAYS;
  say(`  at the 1 MiB ceiling, 4 seats            : 4096 KB/write · ${(DOC_LIMIT_BYTES * 4 * WRITES_PER_DAY / 1048576).toFixed(0)} MiB/day · ${(atCeiling4 / 1073741824).toFixed(1)} GiB/mo`);
  say('  (Firestore bills egress past 10 GiB/mo. The seat count is the multiplier, not the row count.)');

  // ── THE PROBE ITSELF COSTS SOMETHING ──
  // recomputeDocBytes stringifies + UTF-8 encodes the whole doc once per
  // snapshot — i.e. once per write, from every seat. Deferred 400 ms so it
  // cannot hold up a frame, but it still lands on the main thread.
  const timeProbe = (doc) => {
    let t = 0;
    for (let i = 0; i < 15; i++) { const t0 = performance.now(); docBytes(doc); t += performance.now() - t0; }
    return t / 15;
  };
  const nowMs = timeProbe(book);
  const ceilMs = crossedAt ? timeProbe(growBy(crossedAt)) : null;
  say('');
  say(`doc-size probe (store.svelte.js · recomputeDocBytes), once per snapshot:`);
  say(`  today  ${nowMs.toFixed(1)} ms   at the ceiling  ${ceilMs == null ? '—' : ceilMs.toFixed(1) + ' ms'}   (this desktop; a mid Android is ~4–6×)`);
}

// ── WHAT THE APP SAYS AT 100% ──
// The single most expensive question in this file. Answer, read off the source:
// one grey <p> on the Profit/Admin page, and nothing else anywhere.
{
  const adminSrc = fs.readFileSync(path.join(V2_ROOT, 'src/routes/Admin.svelte'), 'utf8');
  const srcFiles = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(svelte|js)$/.test(e.name)) srcFiles.push(p);
    }
  };
  walk(path.join(V2_ROOT, 'src'));
  // Surfaces that READ the reading. `ops/` is the fleet console — a different
  // product, looking at other people's tenants, and not something Sam sees.
  const readers = srcFiles.filter(f => {
    if (f.includes(`${path.sep}ops${path.sep}`) || /tenantRegistry|fixture\.js|attention\.js/.test(f)) return false;
    const s = fs.readFileSync(f, 'utf8');
    return /store\.docPct|store\.docBytes/.test(s);
  }).map(f => path.relative(V2_ROOT, f).replace(/\\/g, '/'));

  say('');
  say(`operator-facing surfaces that read the doc-size reading: ${readers.length}`);
  for (const r of readers) say(`  · ${r}`);

  const warnsAt = adminSrc.match(/docPct[^\n]*>=\s*(\d+)\s*\?\s*'red'/);
  say(`Admin turns the line red at ${warnsAt ? warnsAt[1] : '?'}% and says "approaching Firestore's 1 MB document limit".`);
  say('There is no toast, no banner, no dashboard tile, and no notification anywhere else.');

  if (readers.length <= 2) {
    flag(`THE CEILING IS INVISIBLE: the 1 MiB limit is surfaced on ${readers.length} surface(s) ` +
         `(${readers.join(', ')}) — a grey footnote on /admin. An operator who never opens Profit learns about ` +
         `the ceiling when every write in the app starts failing at once.`);
  }

  // And what the failing write actually SAYS. Firestore returns
  // INVALID_ARGUMENT for a document over 1 MiB; firestore.js maps that to
  // 'invalid', whose copy blames the record.
  const fsSrc = fs.readFileSync(path.join(V2_ROOT, 'src/lib/firestore.js'), 'utf8');
  const invalidCopy = fsSrc.match(/invalid:\s*"([^"]+)"/);
  say('');
  say('What Sam sees on the first write past the ceiling (firestore.js · COPY.write.invalid):');
  say(`  "${invalidCopy ? invalidCopy[1] : '(not found)'}"`);
  if (!invalidCopy) {
    fail('firestore.js no longer carries a COPY.write.invalid string — the over-ceiling write now has no user-facing copy at all.');
  } else if (/this record/i.test(invalidCopy[1])) {
    flag('THE OVER-CEILING MESSAGE MISDIRECTS: firestore.js:COPY.write.invalid says "this record is too big", ' +
         'but at the ceiling NOTHING is wrong with the record — the document is full and every write in the app ' +
         'fails identically. Sam will delete the row he was editing, which frees ~340 bytes and changes nothing.');
  }
  // It is also not retryable, so the toast carries no Retry — correct, but it
  // means the only affordance offered is one that cannot help.
  if (!/kind === 'offline' \|\| kind === 'timeout' \|\|\s*kind === 'conflict' \|\| kind === 'unknown'/.test(fsSrc)) {
    say('  (retryable set changed — re-check whether an over-ceiling write now offers a Retry it cannot honour.)');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 · THE VALUES
// ═══════════════════════════════════════════════════════════════════════════
say('');
say('═'.repeat(76));
say('§2 · ADVERSARIAL VALUES through the app\'s own helpers');
say('═'.repeat(76));

const F = await import('../src/lib/format.js');
const PAY = await import('../src/lib/pay.js');

// The matrix. Every one of these is a record Sam could create today.
// `exactly` pads with real words rather than a repeated character, so the
// strings still LOOK like something a person typed when they land in a render.
const exactly = (n, seed, filler) => {
  let s = seed;
  while (s.length < n) s += ' ' + filler;
  return s.slice(0, n);
};
export const LONG_NAME = exactly(200,
  'Bartholomew Fitzgerald-Wetherby-Montague de la Rochefoucauld Windows and Glass Restoration ' +
  'International Holdings Company Limited Partnership Number Seventeen Incorporated Ontario',
  'Canada Established Nineteen Seventy Four Limited');
export const EMOJI_NAME = '\u{1F9FC} Café Ñoño \u{1FA9F} Ltd.';
export const LONG_NOTE = exactly(400,
  'Gate code 4471 then left round the back, big dog is friendly but the small one bites, ' +
  'ladder will not clear the hedge so bring the pole, second floor bathroom window is painted ' +
  'shut do not force it, invoice goes to the daughter not the owner, park on the street.',
  'Back deck rail is rotten, do not lean the ladder on it. Ring twice, she is hard of hearing.');

let vp = 0, vf = 0;
function v(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) vp++;
  else { vf++; fail(`§2 ${label}: want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
}

// ── names ──
v('LONG_NAME is 200 chars', LONG_NAME.length, 200);
v('initials(LONG_NAME) stays two letters', F.initials(LONG_NAME), 'BF');
v('initials(no name) is a placeholder, never a crash', F.initials(''), '?');
v('colorFor never returns empty', F.colorFor(EMOJI_NAME).startsWith('#'), true);

// THE EMOJI SPLIT — a real defect, found here.
// format.js:672 · initials() is `(p[0]?.[0] || '?') + (p[1]?.[0] || '')`, i.e.
// one UTF-16 CODE UNIT per word. For any name beginning with an astral emoji
// that is the lone HIGH SURROGATE of a pair: an ill-formed string that renders
// as the replacement glyph and that encodeURIComponent REFUSES. It is not the
// multi-word case only — a single-word emoji name breaks identically.
{
  let broke = 0;
  for (const name of [EMOJI_NAME, '\u{1F9FC}Soap', '\u{1F9FC} Soap Co']) {
    const ini = F.initials(name);
    const wellFormed = typeof ini.isWellFormed === 'function'
      ? ini.isWellFormed()
      : !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(ini);
    let uriThrows = false;
    try { encodeURIComponent(ini); } catch { uriThrows = true; }
    say(`initials(${JSON.stringify(name)}) = ${JSON.stringify(ini)}  wellFormed=${wellFormed}  encodeURIComponent throws=${uriThrows}`);
    if (!wellFormed || uriThrows) broke++;
  }
  if (broke) {
    flag(`EMOJI NAMES PRODUCE AN ILL-FORMED AVATAR (${broke} of 3 shapes): format.js:672 initials() takes ` +
         '`p[0]?.[0]` — one UTF-16 code unit — so any name starting with an astral emoji yields a lone high ' +
         'surrogate. It renders as the replacement glyph and encodeURIComponent() throws URIError on it. ' +
         'Fix: index code points ([...name][0]), not code units.');
  } else {
    say('  (fixed — promote this to a HARD assertion.)');
  }
}

// ── money ──
v('money($0)', F.money(0), '$0');
v('money(NaN) never renders NaN', F.money(NaN), '$0');
v('money(negative) keeps the sign', F.money(-150), '-$150');
v('a $0 job subtotal', F.subtotalOf([{ description: 'Scope note', qty: 1, rate: 0, amount: 0 }]), 0);
v('60 line items at $27.50', F.subtotalOf(Array.from({ length: 60 }, () => ({ description: 'Window', qty: 1, rate: 27.5, amount: 27.5 }))), 1650);

// THE NEGATIVE DISCOUNT — the money document contradicts itself.
// format.js:335 refuses to APPLY a negative discount (subtotal stays gross),
// which is right. But it still REPORTS it, and the two customer-facing
// documents render the line's amount as `-discountValueOf(...)` — which for a
// −$50 row is +$50 in the Amount column, sitting above a subtotal that does
// not contain it.
{
  const rows = [{ description: 'Windows', qty: 1, rate: 300, amount: 300 },
                { kind: 'discount', description: 'Loyalty', rate: -50, amount: -50 }];
  const b = F.subtotalBreakdown(rows);
  v('a negative discount is never applied', b.subtotal, 300);
  const lineAmountAsRendered = -F.discountValueOf(rows[1], b.gross);   // InvoicePublic.svelte:340
  say('');
  say(`negative discount: gross ${b.gross} · reported discount ${b.discount} · subtotal ${b.subtotal} · line renders ${F.money(lineAmountAsRendered)}`);
  const tiesOut = Math.abs((b.gross + lineAmountAsRendered) - b.subtotal) < 0.005;
  if (!tiesOut) {
    flag('A NEGATIVE DISCOUNT BREAKS THE CUSTOMER\'S ARITHMETIC: with one −$50 discount row, ' +
         'InvoicePublic.svelte:340 (and QuotePublic.svelte:890) render "+$50.00" in the Amount column while ' +
         'format.js:335 holds the Subtotal at the gross. The customer sees $300 + $50 = $300 on a document ' +
         'they are being asked to pay. Fix at the source: refuse a negative magnitude on the discount input.');
  } else {
    say('  (fixed — promote this to a HARD assertion.)');
  }
}

// ── dates: 1970 and 2099 ──
say('');
{
  const epoch = '1970-01-01', far = '2099-12-31';
  v('toDateString survives 1970', F.toDateString(epoch), '1970-01-01');
  v('toDateString survives 2099', F.toDateString(far), '2099-12-31');
  v('daysSince(1970) is a large positive', F.daysSince(epoch) > 20000, true);
  v('daysSince(2099) is negative, not NaN', F.daysSince(far) < -20000, true);
  const relEpoch = F.relativeDay(epoch), relFar = F.relativeDay(far);
  const agoFar = F.timeAgo(far);
  say(`relativeDay(1970-01-01) = "${relEpoch}"    relativeDay(2099-12-31) = "${relFar}"    timeAgo(2099-12-31) = "${agoFar}"`);
  if (!/1970/.test(relEpoch) || !/2099/.test(relFar)) {
    flag('OUT-OF-ERA DATES LOSE THEIR YEAR: format.js:481 relativeDay() renders "1970-01-01" as ' +
         `"${relEpoch}" and "2099-12-31" as "${relFar}" — no year — so a job typo\'d into 1970 or 2099 ` +
         'reads on every list row as though it were this year. Fix: append the year once the date is ' +
         'outside the current one.');
  }
  if (/just now|ago/.test(agoFar) && !/in /.test(agoFar)) {
    flag(`FUTURE TIMESTAMPS READ AS PAST: format.js:547 timeAgo("${far}") returns "${agoFar}" for a date ` +
         '73 years in the future. Anything stamped with a bad clock reads as fresh.');
  }
}

// ── a $0 invoice is still chased as overdue ──
{
  const zero = { id: 1, num: 2002, clientId: 3, date: '2026-05-01', total: 0, status: 'sent', items: [] };
  const paid = PAY.isInvoicePaid(zero);
  const due = F.invoiceDue(zero);
  say('');
  say(`$0 invoice, status 'sent': isInvoicePaid=${paid} · invoiceDue=${F.money(due)}`);
  v('a $0 invoice owes nothing', due, 0);
  if (!paid && due === 0) {
    flag('A $0 INVOICE IS CHASED AS OVERDUE: pay.js:534 isInvoicePaid() reads status flags only, so an ' +
         'invoice for nothing stays "unpaid" forever. Invoices.svelte:106 increments overdueCount and an ' +
         'aging bucket for it with no `amt > 0` guard, so the AR count on the page is inflated by ghosts. ' +
         '(ChaseQueue.svelte:276 DOES guard with `if (due <= 0) continue`, so nobody gets texted — that ' +
         'guard is the reason this is a counting bug and not a customer-facing one.)');
  }
}

// ── an invoice paid twice ──
// The one thing that must hold: two payment rows against one invoice must not
// double the collected figure or turn the balance negative on the receipt.
{
  const inv = { id: 9, num: 2000, clientId: 1, date: '2026-05-01', total: 300, status: 'paid', paidAt: '2026-05-02', payMethod: 'card' };
  v('a paid invoice reads paid', PAY.isInvoicePaid(inv), true);
  v('a paid invoice still carries its grand', F.invoiceDue(inv), 339);
  say('two payment rows against invoice #2000 → invoiceDue stays ' + F.money(F.invoiceDue(inv)) +
      ' (invoiceDue is stateless over `payments`; the double is a ledger question, not a math one)');
}

// ── a client with no phone ──
v('formatPhone("") is empty, not "undefined"', F.formatPhone(''), '');
v('toE164("") is empty', F.toE164(''), '');
v('formatPhone(null) is empty', F.formatPhone(null), '');

// ── a 400-character note ──
// Job notes are NOT run through coerceText — that validator belongs to the
// settings/business layer and caps at 200 chars. Asserting both here so the
// day a note starts going through it, the truncation is a visible change
// rather than a field that silently empties.
v('LONG_NOTE is 400 chars', LONG_NOTE.length, 400);
v('coerceText REFUSES 400 chars (200-char cap)', F.coerceText(LONG_NOTE), null);
v('coerceText accepts 200 chars', typeof F.coerceText(LONG_NOTE.slice(0, 200)), 'string');
// The one surface that shortens free text before it leaves the app.
{
  const notifier = fs.readFileSync(path.join(V2_ROOT, 'src/lib/inboundNotifier.svelte.js'), 'utf8');
  if (!/clip\(l\.notes,\s*\d+\)/.test(notifier)) {
    flag('inboundNotifier no longer clips lead notes before building a push body — a 400-character note ' +
         'now goes out whole. (It clipped at 90 when this suite was written.)');
  }
}

say('');
say(`§2 value assertions: ${vp} passed, ${vf} failed`);

// ═══════════════════════════════════════════════════════════════════════════
// §3 · THE SURFACES — real routes, real render, book at the projected ceiling
// ═══════════════════════════════════════════════════════════════════════════
//
// A list that renders every row it is handed is a phone-killer long before the
// document ceiling arrives, because DOM element count is what a browser
// actually chokes on. These numbers are the app's OWN render, measured — not a
// grep for `.slice(`.
//
// BASELINE measured 2026-08-03 at 1,350 clients (the projected ceiling), owner
// role, default filters. `rows` is what the list paints; `elements` is the
// whole route's DOM. `capped` records whether the surface refuses to grow.
//
// ONE THING THIS CANNOT REACH, said out loud: a route's filter chips are LOCAL
// component state, so `Invoices` is only ever measured on its default filter
// ('unpaid' — Invoices.svelte:22). Its 153 rows here are the unpaid slice of
// 458. Switch it to "all" at 1,700 invoices and the same page renders 1,700
// rows / ~29,000 elements — measured separately, recorded in
// docs/ADVERSARIAL-DATA.md, and NOT guarded by this file.
const BASELINE = {
  Clients:  { rows: 200,  capped: true,  maxElements: 8500 },
  Jobs:     { rows: 120,  capped: true,  maxElements: 4000 },
  Invoices: { rows: null, capped: false, maxElements: 3500 },
  Quotes:   { rows: null, capped: false, maxElements: 12000 },
  Leads:    { rows: null, capped: false, maxElements: 6000 },
  Calendar: { rows: 42,   capped: true,  maxElements: 1500 }
};
// Past this many elements a mid-range phone stops scrolling smoothly. Not a
// frame-time measurement — a threshold, chosen so the number means something.
const ELEMENT_BUDGET = 6000;

if (FAST) {
  say('');
  say('§3 SKIPPED (--fast). The uncapped-list guard did not run.');
} else {
  say('');
  say('═'.repeat(76));
  say('§3 · THE SURFACES — 1,350 clients, server-rendered through the app\'s own graph');
  say('═'.repeat(76));
  await renderSweep();
}

async function renderSweep() {
  const { createServer } = await import('vite');
  const { svelte } = await import('@sveltejs/vite-plugin-svelte');

  // Same boundary fresh-workspace.test.mjs uses: a virtual module, so this
  // file is structurally incapable of reaching a network or a real project.
  const FB_ID = '\0cwc-adv:firebase-stub';
  const FB_SRC = `
const noop = () => {};
export const initializeApp = () => ({ name: 'adversarial-data-test' });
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
export const orderBy = () => ({});
export const limit = () => ({});
export const getAuth = () => ({ currentUser: null });
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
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
    name: 'cwc-adv-firebase-stub', enforce: 'pre',
    resolveId: (id) => /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_ID : null,
    load: (id) => id === FB_ID ? FB_SRC : null
  };

  const installGlobals = (hash = '#/') => {
    if (!globalThis.location) {
      globalThis.location = { hash, pathname: '/', search: '', host: 'localhost', origin: 'http://localhost', href: 'http://localhost/' };
    } else globalThis.location.hash = hash;
    if (!globalThis.window) {
      const noop = () => {};
      globalThis.window = {
        addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
        matchMedia: () => ({ matches: false, media: '', addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
        clearInterval: (id) => clearInterval(id), clearTimeout: (id) => clearTimeout(id),
        get location() { return globalThis.location; }
      };
    }
  };

  installGlobals('#/');
  process.env.VITE_DEMO_SEED = 'empty';
  const server = await createServer({
    root: V2_ROOT, configFile: false, logLevel: 'silent', appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: [firebaseStub, svelte()]
  });

  const measured = {};
  try {
    const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
    const { store, setCurrentUser, startSubscription } = storeMod;
    setCurrentUser({ uid: 'adv-owner', email: 'owner@example.com', displayName: 'Owner', role: 'owner', claims: { role: 'owner' } });
    startSubscription();
    const deadline = Date.now() + 10000;
    while (store.loadState !== 'ready' && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
    if (store.loadState !== 'ready') {
      fail(`§3: the store never reached 'ready' (stuck at '${store.loadState}'). Nothing below was measured.`);
      return;
    }

    // ── the adversarial book, at the projected ceiling ──
    const N = 1350;
    const b = buildAdversarialBook(N);
    store.clients = b.clients; store.jobs = b.jobs; store.invoices = b.invoices;
    store.quotes = b.quotes; store.leads = b.leads; store.payments = b.payments;
    store.raw = { ...b, formspreeLeads: b.leads };
    say('');
    say(`workspace: ${b.clients.length} clients · ${b.jobs.length} jobs · ${b.invoices.length} invoices · ` +
        `${b.quotes.length} quotes · ${b.leads.length} leads  (+ the 11 hostile specials)`);
    say(`as a document that would be ${(docBytes(store.raw) / 1024).toFixed(0)} KB = ` +
        `${(docBytes(store.raw) / DOC_LIMIT_BYTES * 100).toFixed(0)}% of the ceiling`);
    say('');

    const { render } = await server.ssrLoadModule('svelte/server');
    const router = await server.ssrLoadModule('/src/lib/router.svelte.js');
    const goto = (p) => {
      const segments = p.split('/').filter(Boolean);
      installGlobals('#' + p);
      Object.assign(router.route, { hash: p, pathname: '/' + segments.join('/'), segments, query: {} });
    };

    // Row marks are the class each list actually stamps on a row. If a
    // redesign renames one, `rows` reads 0 and the cap assertion below says so
    // rather than passing by accident.
    // Svelte emits `class="roster-row is-open"` — the row class is always the
    // FIRST token. Anchoring on `class="<cls>` and requiring a quote or space
    // after it stops `qrow-btn` being counted as a second `qrow`, which is
    // exactly the kind of silent 2× that makes a cap assertion useless.
    const rowMark = (...classes) =>
      new RegExp(`class="(?:${classes.join('|')})(?=["\\s])`, 'g');
    const SURFACES = [
      { name: 'Clients',  path: '/clients',  mark: rowMark('roster-row') },
      { name: 'Jobs',     path: '/jobs',     mark: rowMark('job-li') },
      { name: 'Invoices', path: '/invoices', mark: rowMark('dt-row') },
      { name: 'Quotes',   path: '/quotes',   mark: rowMark('qrow') },
      { name: 'Leads',    path: '/leads',    mark: rowMark('card', 'crow') },
      { name: 'Calendar', path: '/calendar', mark: rowMark('day') }
    ];

    say(`${pad('route', 11)}${pad('ms', 7)}${pad('html', 9)}${pad('elements', 10)}${pad('rows', 7)}note`);
    for (const s of SURFACES) {
      goto(s.path);
      let html = '', ms = 0, err = null;
      try {
        const mod = await server.ssrLoadModule(`/src/routes/${s.name}.svelte`);
        const t0 = performance.now();
        html = render(mod.default, {}).body;
        ms = performance.now() - t0;
      } catch (e) { err = e; }
      if (err) {
        fail(`§3 ${s.name} threw while rendering a ${N}-client book: ${err.message}`);
        say(`${pad(s.name, 11)}CRASH  ${String(err.message).slice(0, 60)}`);
        continue;
      }
      const elements = (html.match(/<[a-zA-Z]/g) || []).length;
      const rows = (html.match(s.mark) || []).length;
      measured[s.name] = { rows, elements, kb: Math.round(html.length / 1024), ms: Math.round(ms) };

      const base = BASELINE[s.name];
      const notes = [];
      if (elements > ELEMENT_BUDGET) notes.push(`${elements} elements — past the ${ELEMENT_BUDGET} phone budget`);
      if (base && !base.capped) notes.push('UNCAPPED');
      say(`${pad(s.name, 11)}${pad(Math.round(ms), 7)}${pad(measured[s.name].kb + 'KB', 9)}${pad(elements, 10)}${pad(rows, 7)}${notes.join('; ')}`);

      if (!base) continue;

      // HARD — a cap that exists today must keep existing.
      if (base.capped && base.rows != null) {
        if (rows === 0) {
          fail(`§3 ${s.name}: the row marker ${s.mark} matched nothing. Either the list stopped rendering or ` +
               `a redesign renamed the row class — either way this cap is no longer being guarded. Fix the marker.`);
        } else if (rows > base.rows) {
          fail(`§3 ${s.name} LOST ITS RENDER CAP: painted ${rows} rows against a ${N}-row book; ` +
               `the cap was ${base.rows}. Every row is ~${Math.round(elements / Math.max(1, rows))} DOM elements.`);
        }
      }
      // HARD — a route must not balloon past its recorded element ceiling.
      if (elements > base.maxElements) {
        fail(`§3 ${s.name} GREW: ${elements} DOM elements at ${N} clients, recorded ceiling ${base.maxElements}. ` +
             `${base.capped ? 'This surface is capped, so this is new weight per row.' : 'This surface is uncapped, so it grows with the book forever.'}`);
      }
      // OPEN — the uncapped ones. Held at baseline, reported every run.
      if (!base.capped && elements > ELEMENT_BUDGET) {
        flag(`${s.name.toUpperCase()} IS UNCAPPED: ${elements} DOM elements at ${N} clients ` +
             `(${rows} rows, ${measured[s.name].kb} KB of HTML, ${Math.round(ms)} ms to render on a desktop). ` +
             `It has no slice and no "showing first N" — unlike Clients (200) and Jobs (120). ` +
             `A phone stops scrolling smoothly around ${ELEMENT_BUDGET}.`);
      }
    }

    if (UPDATE) {
      say('');
      say('── paste over BASELINE ' + '─'.repeat(50));
      say('const BASELINE = {');
      for (const [k, m] of Object.entries(measured)) {
        const capped = BASELINE[k]?.capped ?? false;
        say(`  ${pad(k + ':', 10)}{ rows: ${capped ? m.rows : 'null'}, capped: ${capped}, maxElements: ${Math.ceil(m.elements * 1.1 / 500) * 500} },`);
      }
      say('};');
    }
  } finally {
    await server.close();
  }
}

// ─── the adversarial book ───────────────────────────────────────────────────
// Bulk rows in the real book's proportions (181 : 102 : 61), plus every hostile
// record the brief named. The specials sit at the END of each array so a list
// that sorts by id renders them last and a list that does not still hits them.
function buildAdversarialBook(N) {
  const clients = [], jobs = [], invoices = [], quotes = [], leads = [], payments = [];
  for (let i = 1; i <= N; i++) {
    clients.push({
      id: i, name: 'Client ' + i, phone: '705444' + String(1000 + (i % 9000)),
      email: `c${i}@example.com`, address: `${i} Hurontario St, Collingwood ON L9Y 1A1`,
      service: 'Windows', notes: '', type: 'client', createdAt: '2026-04-01',
      lastServiceDate: '2026-05-01', total: 300
    });
  }
  // ── the specials ──
  const A = N + 1, B = N + 2, C = N + 3;
  clients.push({ id: A, name: LONG_NAME, phone: '7054441234', email: 'long@example.com', address: '1 Long Rd', type: 'client', createdAt: '2026-04-01' });
  clients.push({ id: B, name: EMOJI_NAME, phone: '7054441235', email: 'emoji@example.com', address: '2 Emoji Rd', type: 'client', createdAt: '2026-04-01' });
  clients.push({ id: C, name: 'No Phone Nancy', phone: '', email: '', address: '', type: 'client', createdAt: '2026-04-01' });

  // Half the jobs land in the FUTURE, relative to whenever this runs. The Jobs
  // page defaults to filter='upcoming' (Jobs.svelte:32), so a fixture of only
  // historical work paints an empty list and the 120-row cap assertion below
  // would pass by rendering nothing at all.
  const iso = (offsetDays) => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return d.toISOString().slice(0, 10);
  };
  const J = Math.round(N * 102 / 181);
  for (let i = 1; i <= J; i++) {
    const offset = i % 2 ? (i % 90) + 1 : -((i % 90) + 1);   // half ahead, half behind
    const upcoming = offset > 0;
    jobs.push({
      id: i, clientId: (i % N) + 1, date: iso(offset),
      time: '09:00', dur: 2, cleaner: ['Duk', 'Chris', 'Jess'][i % 3], service: 'Windows',
      total: 300, status: upcoming ? 'scheduled' : 'done',
      payStatus: upcoming ? '' : 'paid', payMethod: upcoming ? '' : 'cash', notes: '',
      cleanerPayout: 120, createdAt: '2026-04-01', sortOrder: i
    });
  }
  const jb = jobs.length;
  jobs.push({ id: jb + 1, clientId: A, date: '1970-01-01', time: '09:00', total: 300, status: 'done', cleaner: 'Duk', service: 'Windows', notes: 'epoch', sortOrder: jb + 1 });
  jobs.push({ id: jb + 2, clientId: A, date: '2099-12-31', time: '09:00', total: 300, status: 'scheduled', cleaner: 'Duk', service: 'Windows', notes: 'far future', sortOrder: jb + 2 });
  jobs.push({ id: jb + 3, clientId: B, date: '2026-05-10', time: '09:00', total: 0, status: 'done', payStatus: 'paid', cleaner: 'Duk', service: 'Windows', notes: 'zero dollar', sortOrder: jb + 3 });
  jobs.push({ id: jb + 4, clientId: B, date: '2026-05-11', time: '09:00', total: 300, status: 'done', cleaner: 'Duk', service: 'Windows', notes: LONG_NOTE, completionNotes: LONG_NOTE, sortOrder: jb + 4 });
  jobs.push({ id: jb + 5, clientId: C, date: '2026-05-12', time: '09:00', total: -150, status: 'done', cleaner: 'Duk', service: 'Windows', notes: 'negative total', sortOrder: jb + 5 });

  const I = Math.round(N * 61 / 181);
  for (let i = 1; i <= I; i++) {
    invoices.push({ id: i, num: 1000 + i, clientId: (i % N) + 1, date: '2026-05-01', total: 300,
      status: i % 3 ? 'paid' : 'sent', payStatus: i % 3 ? 'paid' : '',
      items: [{ description: 'Windows', qty: 1, rate: 300, amount: 300 }] });
  }
  const ib = invoices.length;
  // paid twice — two settlement stamps AND two payment rows
  invoices.push({ id: ib + 1, num: 2000, clientId: A, date: '2026-05-01', total: 300, status: 'paid', payStatus: 'paid',
    paidAt: '2026-05-02T10:00:00Z', paidDate: '2026-05-09', payMethod: 'card',
    items: [{ description: 'Windows', qty: 1, rate: 300, amount: 300 }] });
  payments.push({ id: 'p1', invoiceId: ib + 1, invoiceNum: 2000, amount: 339, date: '2026-05-02', method: 'card' });
  payments.push({ id: 'p2', invoiceId: ib + 1, invoiceNum: 2000, amount: 339, date: '2026-05-09', method: 'card' });
  // negative discount
  invoices.push({ id: ib + 2, num: 2001, clientId: B, date: '2026-05-01', total: 300, status: 'sent',
    items: [{ description: 'Windows', qty: 1, rate: 300, amount: 300 },
            { kind: 'discount', description: 'Loyalty', rate: -50, amount: -50 }] });
  // $0, still 'sent' — the ghost that inflates the overdue count
  invoices.push({ id: ib + 3, num: 2002, clientId: C, date: '2026-05-01', total: 0, status: 'sent', items: [] });

  const Q = Math.round(N * 0.33);
  for (let i = 1; i <= Q; i++) {
    quotes.push({ id: 'q' + i, num: 1000 + i, clientId: (i % N) + 1, clientName: 'Client ' + ((i % N) + 1),
      date: '2026-05-01', status: ['draft', 'sent', 'accepted'][i % 3], total: 300, grand: 339,
      items: [{ description: 'Windows', qty: 1, rate: 300, amount: 300 }] });
  }
  // the 60-line quote
  const lines = Array.from({ length: 60 }, (_, i) => ({
    description: `Window ${i + 1} — exterior + screen + track, second storey, storm pane`,
    qty: 1, rate: 27.5, amount: 27.5
  }));
  quotes.push({ id: 'q-long', num: 1999, clientId: A, clientName: LONG_NAME, date: '2026-05-01',
    status: 'sent', items: lines, lines, total: 1650, grand: 1864.5 });

  const L = Math.round(N * 0.15);
  for (let i = 1; i <= L; i++) {
    leads.push({ id: i, name: 'Lead ' + i, phone: '289777' + String(1000 + i), email: `l${i}@example.com`,
      address: `${i} Lead Rd`, service: 'Windows', message: '', createdAt: '2026-07-01',
      status: ['new', 'contacted', 'quoted', 'won', 'lost'][i % 5], total: 400 });
  }
  leads.push({ id: L + 1, name: EMOJI_NAME, phone: '', email: '', address: '', service: '', message: LONG_NOTE, createdAt: '2026-07-01', status: 'new', total: 0 });

  return { clients, jobs, invoices, quotes, leads, payments };
}

// ═══════════════════════════════════════════════════════════════════════════
// VERDICT
// ═══════════════════════════════════════════════════════════════════════════
say('');
say('═'.repeat(76));
if (open.length) {
  say(`OPEN — ${open.length} defect${open.length === 1 ? '' : 's'} this file found and nobody has fixed:`);
  for (const o of open) say(`  · ${o}`);
  say('');
}
if (hard.length) {
  say(`FAILED — ${hard.length} hard failure${hard.length === 1 ? '' : 's'}:`);
  for (const f of hard) say(`  x ${f}`);
  say('═'.repeat(76));
  process.exit(1);
}
if (STRICT && open.length) {
  say(`FAILED (--strict) — ${open.length} open defect(s).`);
  say('═'.repeat(76));
  process.exit(1);
}
say(`PASSED — the ceiling, the values and ${FAST ? '(§3 skipped)' : 'the surfaces'} all held at their recorded shape.`);
say('MOBILE: UNVERIFIED-ON-DEVICE. CSS: UNVERIFIED-IN-BROWSER. See docs/ADVERSARIAL-DATA.md.');
say('═'.repeat(76));
