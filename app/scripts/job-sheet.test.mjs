// Booking a job from the price book: a whole-job price fills the total, a
// per-unit price ("$6 / window") asks "How many?" and fills count × rate.
// It used to only name a per-unit service, and the job saved at $0. Both
// sheets that book a job (New job, and Book from a client or campaign).
//   node app/scripts/job-sheet.test.mjs
import { readFileSync } from 'node:fs';
import { isWholeJob, unitWord, unitPlural, perLabel, countTotal } from '../src/lib/unitPrice.js';

let pass = 0, fail = 0;
const failures = [];
const ok = (c, name) => { if (c) pass++; else { fail++; failures.push(name); } };
const eq = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), `${name} (want ${JSON.stringify(want)}, got ${JSON.stringify(got)})`);

// ── The rules ─────────────────────────────────────────────────────────────
for (const u of ['flat', 'each', 'per visit', 'per season', 'per month', '', undefined, 'Flat']) ok(isWholeJob(u), `${u}: a whole-job price`);
for (const u of ['per window', 'per sq ft', 'per hour', 'per linear foot']) ok(!isWholeJob(u), `${u}: needs a count`);
eq(unitWord('per window'), 'window', 'unit word');
for (const [u, want] of [['per window', 'windows'], ['per sq ft', 'sq ft'], ['per linear foot', 'linear feet'], ['per hour', 'hours'], ['per screen', 'screens'], ['per unit', 'units'], ['per yard', 'yards'], ['per glass', 'glass']]) eq(unitPlural(u), want, `${u} plural`);
eq(perLabel('per window'), ' / window', 'chip: per window');
eq(perLabel('flat'), '', 'chip: flat says nothing more');
eq(countTotal('20', 6), 120, '20 × $6');
eq(countTotal('2.5', 0.25), 0.63, 'to the cent');
eq(countTotal('1,200', 0.25), 300, 'a count with a comma');
eq(countTotal('', 6), null, 'no count yet');
eq(countTotal('0', 6), null, 'zero is not a count');
eq(countTotal('abc', 6), null, 'not a number');

// ── New job (QuickAdds) ───────────────────────────────────────────────────
const qa = readFileSync(new URL('../src/lib/QuickAdds.svelte', import.meta.url), 'utf8');
ok(/import \{ isWholeJob, unitPlural, perLabel, countTotal \} from '\.\/unitPrice\.js'/.test(qa), 'New job uses the shared rules');
ok(/if \(r\.priced && isWholeJob\(r\.unit\)\) \{ nj\.total = r\.rate; njAutoTotal = Number\(r\.rate\); return; \}/.test(qa), 'New job: a whole-job price fills the total');
ok(/if \(r\.priced\) \{\s*njPer = r;/.test(qa), 'New job: a per-unit price asks for a count');
ok(/const njQtyTotal = \$derived\(njPer \? countTotal\(njQty, njPer\.rate\) : null\)/.test(qa) && /untrack\(\(\) => \{ nj\.total = t; njAutoTotal = t; \}\)/.test(qa), 'New job: the count fills the total');
ok(/label="How many \{unitPlural\(njPer\.unit\)\}\?" kind="number" bind:value=\{njQty\}/.test(qa), 'New job: "How many windows?" on the number keypad');
ok(/\{moneyExact\(r\.rate\)\}\{perLabel\(r\.unit\)\}/.test(qa), 'New job: the chip says what the price is per, to the cent');
ok(/if \(njPer && nj\.service !== njPer\.label\) \{ njPer = null; njQty = ''; \}/.test(qa), 'New job: typing another service drops the count');
ok(/njCandidates\.some\(\(c\) => jobsByClient\.get\(c\.id\)\) \? 'Recently booked' : 'Your clients'/.test(qa), '"Recently booked" only over clients who have been');

// ── Book (QuickScheduleModal) ─────────────────────────────────────────────
const qs = readFileSync(new URL('../src/lib/QuickScheduleModal.svelte', import.meta.url), 'utf8');
ok(/import \{ isWholeJob, unitPlural, perLabel, countTotal \} from '\.\/unitPrice\.js'/.test(qs), 'Book uses the shared rules');
ok(/if \(svc\.priced && Number\(svc\.rate\) > 0 && !flat && \(Number\(total\) === 0 \|\| chipSeededTotal\)\) \{\s*perSvc = svc;/.test(qs), 'Book: a per-unit price asks for a count — never over a total someone typed or brought from the quote');
ok(/const countSum = \$derived\(perSvc \? countTotal\(count, perSvc\.rate\) : null\)/.test(qs) && /untrack\(\(\) => \{ total = t; chipSeededTotal = true; \}\)/.test(qs), 'Book: the count fills the total');
ok(/How many \{unitPlural\(perSvc\.unit\)\}\?/.test(qs) && /inputmode="decimal"[^>]*bind:value=\{count\}/.test(qs), 'Book: "How many windows?" on the number keypad');
ok(/\{moneyExact\(svc\.rate\)\}\{perLabel\(svc\.unit\)\}/.test(qs), 'Book: the chip says what the price is per, to the cent ($0.35, not $0)');
ok(/if \(preset && !Number\(total\)\) pickService\(preset\);/.test(qs), 'Book: a service handed in prices itself the way a tap would');

// ── The count reaches the invoice ─────────────────────────────────────────
ok(/\.\.\.\(njPer && njQtyTotal != null && tot\.value === njQtyTotal \? \{ qty: parseFloat\(String\(njQty\)\.replace\(\/,\/g, ''\)\), unitRate: Number\(njPer\.rate\), unit: njPer\.unit \} : \{\}\)/.test(qa), 'New job keeps the count and its unit, while the total is still that count');
ok(/\.\.\.\(perSvc && countSum != null && Number\(total\) === countSum \? \{ qty: parseFloat\(String\(count\)\.replace\(\/,\/g, ''\)\), unitRate: Number\(perSvc\.rate\), unit: perSvc\.unit \} : \{\}\)/.test(qs), 'Book keeps the count and its unit, while the total is still that count');
const store = readFileSync(new URL('../src/lib/store.svelte.js', import.meta.url), 'utf8');
ok(/\.\.\.\(Number\(qty\) > 0 && Number\(unitRate\) > 0 \? \{ qty: Number\(qty\), unitRate: Number\(unitRate\), \.\.\.\(unit \? \{ unit: String\(unit\)\.slice\(0, 24\) \} : \{\}\) \} : \{\}\)/.test(store), 'quickScheduleJob stores it, unit too (omitted otherwise)');
ok((store.match(/jobLine\(job, totals\.total, /g) || []).length === 2, 'both the new auto-invoice and its refresh bill through jobLine');
const jl = /function jobLine\(job, total, description\) \{[\s\S]*?\n\}/.exec(store);
ok(!!jl, 'jobLine is defined');
if (jl) {
  const jobLine = new Function(jl[0] + '; return jobLine;')();
  eq(jobLine({ qty: 20, unitRate: 6 }, 120, 'Windows'), { description: 'Windows', qty: 20, rate: 6, amount: 120 }, '20 × $6 bills as the count');
  eq(jobLine({ qty: 1800, unitRate: 0.35, unit: 'per sq ft' }, 630, 'House wash'), { description: 'House wash', qty: 1800, rate: 0.35, amount: 630, unit: 'per sq ft' }, 'a counted job carries its unit onto the bill');
  eq(jobLine({ qty: 3, unitRate: 0.335 }, 1.01, 'x'), { description: 'x', qty: 3, rate: 0.335, amount: 1.01 }, 'rounded to the cent still counts');
  eq(jobLine({ qty: 20, unitRate: 6 }, 150, 'Windows'), { description: 'Windows', qty: 1, rate: 150, amount: 150 }, 'a total changed since bills as one line');
  eq(jobLine({}, 95, 'Mow'), { description: 'Mow', qty: 1, rate: 95, amount: 95 }, 'a job with no count is one line, as before');
}

// A service inside a text reads like a word in a sentence — and stays GSM-7.
{
  const comms = readFileSync(new URL('../src/lib/comms.svelte.js', import.meta.url), 'utf8');
  const m = comms.match(/export function serviceInText[\s\S]*?\n}\n/);
  ok(!!m, 'comms has serviceInText');
  const serviceInText = m ? new Function(m[0].replace('export ', '') + '; return serviceInText;')() : () => '';
  eq(serviceInText('House wash · soft wash'), 'house wash, soft wash', 'the price book dot becomes a comma, lower case');
  eq(serviceInText('Window Cleaning · Interior'), 'window cleaning, interior', 'Title Case reads as words');
  eq(serviceInText('BBQ cleaning'), 'BBQ cleaning', 'an acronym keeps its capitals');
  ok(/\.replace\(\/\\\{service\\\}\/g, serviceInText\(ctx\?\.service\) \|\| 'service'\)/.test(comms), 'every template fills {service} through it');
  const jd = readFileSync(new URL('../src/lib/JobDrill.svelte', import.meta.url), 'utf8');
  ok(/if \(isFutureDated && !hasOmw && !hasArrived && !hasStarted\)/.test(jd), 'a job days out is not "On my way" yet');
  ok(/label: 'Ask them to confirm'/.test(jd) && /initialBody=\{linkedInvoice && isDone \? invoiceSmsBody : confirmSmsBody\}/.test(jd), '…it asks the customer to confirm, the wording already in');
}

console.log(`job sheet: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
