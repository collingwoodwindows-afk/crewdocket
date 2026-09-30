#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════════════════
   proof-count.mjs — measure the test suites and stamp the real figures into
   site/index.html.

       node site/scripts/proof-count.mjs          # measure and stamp
       node site/scripts/proof-count.mjs --check  # measure, stamp nothing,
                                                  # exit 1 if the page is stale

   ── WHY THIS EXISTS ──────────────────────────────────────────────────────
   site/index.html prints two figures a stranger can check: how many automated
   assertions stand behind the money and scheduling maths, and how many stand
   behind the text-reading engine alone. Both were hand-typed. Both went stale
   inside a single day, repeatedly — the count read 1,006, then 2,656, then
   2,799, then 3,414 as suites landed, and every one of those transitions left
   a number in the shipped markup that was true when someone typed it and
   false by the time a buyer read it.

   A hand-typed number that drifts is a fabrication with a delay on it. So the
   number is measured instead.

   ── THE LINE THIS SCRIPT DOES NOT CROSS ──────────────────────────────────
   docs/marketing-site.md §4 forbids a JavaScript-computed number on the page,
   and it is right to. A counter that runs in the visitor's browser is
   unfalsifiable theatre — it is the exact shape of the Math.random() live
   counter this rebuild deleted.

   This is the opposite of that, and the difference is where the code runs.
   This script runs on a developer's machine BEFORE deploy. What ships is
   static HTML containing a static number, carrying the date it was taken,
   produced by a command the reader can run themselves against the same
   repository to get the same answer. Nothing in scripts/site.js touches these
   figures, and nothing may.

   ── THE REFUSAL, WHICH IS THE POINT ──────────────────────────────────────
   If ANY suite exits non-zero, reports a non-zero failure count, or prints no
   parseable result at all, this script writes NOTHING and exits 1. A green
   number on a red repository is the worst of both worlds: it is false, and it
   is false in the direction that flatters us. There is deliberately no
   --force.
   ═══════════════════════════════════════════════════════════════════════════ */

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const SUITE_DIR = path.join(ROOT, 'v2', 'scripts');
const PAGE = path.join(ROOT, 'site', 'index.html');

const CHECK_ONLY = process.argv.includes('--check');

/* The canonical result line every counting suite prints, e.g.
   "money math: 214 passed, 0 failed  (14 sections)". The last one in the
   output wins — suites print per-section lines above their summary. */
const RESULT = /([\d,]+)\s+passed,\s+(\d+)\s+failed/g;

/* A suite that reports in a unit other than assertions still has to PASS, but
   its figure is NOT added to the total. Mixing "routes rendered" into a count
   of assertions would make the headline number mean nothing. */
const PASS_ONLY = /^\s*PASSED\b/m;

const fail = (msg) => { console.error('\n  REFUSING TO WRITE — ' + msg + '\n'); process.exit(1); };

const suites = readdirSync(SUITE_DIR).filter((f) => f.endsWith('.test.mjs')).sort();
if (!suites.length) fail('no *.test.mjs found in ' + SUITE_DIR);

console.log('\n  Running ' + suites.length + ' suites from v2/scripts/\n');

let total = 0;
const counted = [];
const uncounted = [];
let smartParse = null;

for (const file of suites) {
  const full = path.join(SUITE_DIR, file);
  const run = spawnSync(process.execPath, [full], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });

  if (run.error) fail(file + ' could not be run: ' + run.error.message);
  const out = (run.stdout || '') + (run.stderr || '');

  if (run.status !== 0) fail(file + ' exited ' + run.status + '. The repository is not green.');

  const hits = [...out.matchAll(RESULT)];

  if (hits.length) {
    const last = hits[hits.length - 1];
    const passed = Number(last[1].replace(/,/g, ''));
    const failed = Number(last[2]);

    if (!Number.isFinite(passed)) fail(file + ' printed an unparseable pass count: ' + last[1]);
    if (failed > 0) fail(file + ' reports ' + failed + ' failing. The repository is not green.');

    total += passed;
    counted.push({ file, passed });
    if (file === 'smartParse.test.mjs') smartParse = passed;
    console.log('    ' + file.padEnd(32) + String(passed).padStart(6) + ' passed');
  } else if (PASS_ONLY.test(out)) {
    /* Green, but reports in a different unit. Excluded from the headline. */
    uncounted.push(file);
    console.log('    ' + file.padEnd(32) + '     — passed, different unit (not counted)');
  } else {
    fail(file + ' exited 0 but printed no result line this script understands. ' +
         'Either it prints "N passed, M failed" or it prints "PASSED". ' +
         'An unreadable suite is not a passing suite.');
  }
}

if (!counted.length) fail('no suite produced a countable figure');
if (smartParse === null) fail('smartParse.test.mjs produced no figure — index.html prints it by name');

/* ── the stamp ─────────────────────────────────────────────────────────── */
const now = new Date();
const stampDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric'
}).format(now);

const values = {
  total: total.toLocaleString('en-CA'),
  suites: String(counted.length),
  smartparse: smartParse.toLocaleString('en-CA'),
  date: stampDate
};

let html;
try { html = readFileSync(PAGE, 'utf8'); }
catch (e) { fail('cannot read ' + PAGE + ': ' + e.message); }

const before = html;
const changes = [];

for (const [key, value] of Object.entries(values)) {
  /* Replace only the text between the tags of an element carrying
     data-proof="<key>". Attributes and markup are left alone, and a figure
     may appear more than once. */
  const re = new RegExp('(<([a-z]+)[^>]*\\bdata-proof="' + key + '"[^>]*>)([^<]*)(</\\2>)', 'g');
  const seen = [...html.matchAll(re)];
  if (!seen.length) fail('index.html has no element with data-proof="' + key + '". ' +
                        'The markup and this script have drifted apart; fix the markup.');

  for (const m of seen) if (m[3] !== value) changes.push(key + ': "' + m[3] + '" -> "' + value + '"');
  html = html.replace(re, '$1' + value + '$4');
}

console.log('\n    ' + 'TOTAL'.padEnd(32) + String(total).padStart(6) +
            ' passed, 0 failed, across ' + counted.length + ' suites');
if (uncounted.length) console.log('    not counted (different unit): ' + uncounted.join(', '));

if (!changes.length) {
  console.log('\n  index.html is already current. Nothing written.\n');
  process.exit(0);
}

console.log('\n  Stale figures found:');
for (const c of changes) console.log('    ' + c);

if (CHECK_ONLY) {
  console.error('\n  --check: index.html is STALE. Run without --check to stamp it.\n');
  process.exit(1);
}

if (html === before) fail('nothing changed after substitution, which should be impossible here');
writeFileSync(PAGE, html);
console.log('\n  Stamped site/index.html.\n');
