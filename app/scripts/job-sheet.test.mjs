// The New job sheet: a service from the price book fills the total — a whole
// job price at once, a per-unit price ("$6 / window") after "How many?".
// It used to only name a per-unit service, and the job saved at $0.
//   node app/scripts/job-sheet.test.mjs
import { readFileSync } from 'node:fs';
let pass = 0, fail = 0;
const failures = [];
const ok = (c, name) => { if (c) pass++; else { fail++; failures.push(name); } };
const s = readFileSync(new URL('../src/lib/QuickAdds.svelte', import.meta.url), 'utf8');

ok(/if \(r\.priced && WHOLE_JOB_UNITS\.has\(r\.unit\)\) \{ nj\.total = r\.rate; njAutoTotal = Number\(r\.rate\); return; \}/.test(s), 'a flat or per-visit price fills the total');
ok(/if \(r\.priced\) \{\s*njPer = r;/.test(s), 'a per-unit price asks for a count');
ok(/const njQtyTotal = \$derived\(njPer && njQtyN > 0 \? Math\.round\(njQtyN \* Number\(njPer\.rate\) \* 100\) \/ 100 : null\)/.test(s), 'count × rate, to the cent');
ok(/untrack\(\(\) => \{ nj\.total = t; njAutoTotal = t; \}\)/.test(s), 'the count sets the total without looping on it');
ok(/label="How many \{unitPlural\(njPer\.unit\)\}\?" kind="number" bind:value=\{njQty\}/.test(s), '"How many windows?" with the number keypad');
ok(/' \/ ' \+ unitWord\(r\.unit\)/.test(s), 'the chip says what the price is per');
ok(/if \(\/hour\/i\.test\(String\(r\.unit\)\) && Number\(nj\.dur\) > 0\) njQty = String\(nj\.dur\);/.test(s), 'by the hour: the job’s hours are the count');
ok(/if \(njPer && nj\.service !== njPer\.label\) \{ njPer = null; njQty = ''; \}/.test(s), 'typing another service drops the count');
ok(/njCandidates\.some\(\(c\) => jobsByClient\.get\(c\.id\)\) \? 'Recently booked' : 'Your clients'/.test(s), '"Recently booked" only over clients who have been');

// The plural rule, run.
const m = /const unitWord = [\s\S]*?const unitPlural = \(u\) => \{[\s\S]*?\n  \};/.exec(s);
ok(!!m, 'unit words are defined');
if (m) {
  const { unitPlural } = new Function(m[0] + '; return { unitPlural };')();
  const cases = [['per window', 'windows'], ['per sq ft', 'sq ft'], ['per linear foot', 'linear feet'], ['per hour', 'hours'], ['per screen', 'screens'], ['per unit', 'units'], ['per yard', 'yards']];
  for (const [u, want] of cases) ok(unitPlural(u) === want, `${u} → ${want} (got ${unitPlural(u)})`);
}

console.log(`job sheet: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
