// A plan's visit booked by hand counts.
//
// The Calendar and the Dashboard asked to book Rosalie's eavestrough plan
// "due today" while she sat on the calendar at 9am for exactly that — booked
// with New job, so the job had no recurringSeriesId and the plan never saw
// it. One tap on Book was a second visit on the same day.
//
//   node scripts/recurring-covered.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { coveringJob, effectiveSeries, seriesStatus } from '../src/lib/recurring.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

let pass = 0;
const failures = [];
const ok = (cond, name, detail = '') => { if (cond) pass++; else failures.push(name + (detail ? ' — ' + detail : '')); };

const plan = {
  id: 'rec-1', clientId: 7, service: 'Eavestrough cleaning', frequency: 'monthly',
  dayOfWeek: '', nextDate: '2026-10-07', lastServiced: '2026-09-07', active: true, total: 190
};
const job = (p) => ({ id: 1, clientId: 7, service: 'Eavestrough cleaning', date: '2026-10-07', status: 'scheduled', ...p });

// ─── 1. What covers a visit ───────────────────────────────────────────────
ok(coveringJob(plan, [job()])?.id === 1, 'a hand-booked job on the due day covers it');
ok(coveringJob(plan, [job({ date: '2026-10-15' })])?.id === 1, 'so does one a week either side on a monthly plan');
ok(coveringJob(plan, [job({ date: '2026-10-30' })]) === null, 'but not one a cycle away');
ok(coveringJob(plan, [job({ clientId: 8 })]) === null, 'another client never covers it');
ok(coveringJob(plan, [job({ service: 'Window cleaning' })]) === null, 'a different service never covers it');
ok(coveringJob({ ...plan, service: '' }, [job({ service: 'Anything' })])?.id === 1, 'a plan that names no service is covered by any visit');
ok(coveringJob(plan, [job({ status: 'cancelled' })]) === null, 'a cancelled job covers nothing');
ok(coveringJob(plan, [job({ recurringSeriesId: 'rec-2' })]) === null, "another plan's visit is that plan's");
ok(coveringJob({ ...plan, clientId: null }, [job()]) === null, 'a plan with no client is never covered');
ok(coveringJob({ ...plan, lastServiced: '2026-10-01' }, [job({ date: '2026-10-01', status: 'done' })]) === null, "the visit the plan already counted (lastServiced) isn't the next one");
ok(coveringJob({ ...plan, lastServiced: '2026-10-01' }, [job({ date: '2026-09-28', status: 'done' })]) === null, '…nor anything before it');

// ─── 2. The plan as the calendar has it ───────────────────────────────────
{
  const eff = effectiveSeries(plan, [job()]);
  ok(eff.coveredBy?.id === 1, 'the covering job is named');
  ok(eff.nextDate === '2026-11-07', 'the next due date moves one cycle past it', eff.nextDate);
  ok(seriesStatus(eff, 14, '2026-10-07').key === 'upcoming', 'so on Oct 7 it is not "due today"');
  ok(plan.nextDate === '2026-10-07', 'the stored plan is untouched');
}
ok(effectiveSeries(plan, []) === plan, 'with nothing on the calendar, the plan is the plan');
{
  // Two months booked by hand, back to back: both count.
  const eff = effectiveSeries(plan, [job(), job({ id: 2, date: '2026-11-06' })]);
  ok(eff.nextDate === '2026-12-06', 'consecutive hand-booked visits each count', eff.nextDate);
}

// ─── 3. Every surface that asks to book reads it ──────────────────────────
ok(/dueSeries\(\(store\.recurringSeries \|\| \[\]\)\.map\(\(s\) => effectiveSeries\(s, store\.jobs \|\| \[\]\)\), 14\)/.test(read('routes/Dashboard.svelte')), 'the dashboard due list');
ok(/\.map\(s => effectiveSeries\(s, store\.jobs \|\| \[\]\)\)/.test(read('routes/Calendar.svelte')), 'the calendar ghosts');
ok(/const eff = effectiveSeries\(s, clientJobs\);[\s\S]{0,80}seriesStatus\(eff/.test(read('lib/RecurringPanel.svelte')), "the client's plan panel");
ok(/bookTarget\(eff, today\)/.test(read('lib/RecurringPanel.svelte')), "and its Book button's date");

console.log(`recurring covered: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
