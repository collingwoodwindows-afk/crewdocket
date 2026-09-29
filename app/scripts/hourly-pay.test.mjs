// Crew paid by the hour: hours worked × their rate, frozen when the job is done.
//
//   node app/scripts/hourly-pay.test.mjs
//
// CrewDocket came from a business that paid its crew a share of each job
// (30% by default). Plenty of crews pay by the hour instead. A person with an
// hourly rate (settings pay.hourlyRate.<key>) is paid hours × rate: the hours
// are what the owner entered, else their own Start → Done taps (to the
// quarter hour), else the job's booked length. The figure is frozen at "done"
// like every payout, and follows if the owner corrects the hours.
//
// PURE — pay.js on its own. STORE — the real store on an in-memory business:
// book, start, finish, correct.

import { loadStore, startBusiness } from './tools/ssr-store.mjs';

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

const { server, S, memoryBackend, pay } = await loadStore();
const at = (hh, mm = 0) => `2026-10-01T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00.000Z`;

try {
  // ─── PURE ────────────────────────────────────────────────────────────────
  const rates = { marcus: 25, priya: 0 };
  pay.installPayResolvers({ cleanerPct: () => 0.3, hourlyRate: (n) => rates[String(n || '').toLowerCase()] ?? 0 });

  eq(pay.hourlyRateFor('Marcus'), 25, 'Marcus is paid $25 an hour');
  eq(pay.hourlyRateFor('Priya'), 0, 'Priya is paid a share (no hourly rate)');
  rates.bogus = 9999;
  eq(pay.hourlyRateFor('bogus'), 0, 'an absurd hourly rate is refused');
  rates.bogus = -5;
  eq(pay.hourlyRateFor('bogus'), 0, 'a negative one too');

  eq(pay.jobHours({ startedAt: at(9), completedAt: at(12, 20) }), 3.25, 'Start 9:00 → Done 12:20 is 3¼ h (quarter hours)');
  eq(pay.jobHours({ arrivedAt: at(9), completedAt: at(9, 5) }), 0.25, 'a few minutes is a quarter hour, not nothing');
  eq(pay.jobHours({ startedAt: at(9) }, at(11, 30)), 2.5, 'finishing now counts to now');
  eq(pay.jobHours({ startedAt: '2026-10-01T09:00:00Z', completedAt: '2026-10-02T09:00:00Z', dur: 3 }), 3, 'a job left "started" overnight falls back to its booked length');
  eq(pay.jobHours({ hoursWorked: 4, startedAt: at(9), completedAt: at(10), dur: 3 }), 4, 'hours the owner entered win');
  eq(pay.jobHours({ dur: 2.5 }), 2.5, 'no taps: the booked length');
  eq(pay.jobHours({}), 0, 'nothing at all: 0');

  eq(pay.jobCut({ cleaner: 'Marcus', total: 400, dur: 3 }), 75, 'a booked 3 h job projects $75 for Marcus (not 30% = $120)');
  eq(pay.jobCut({ cleaner: 'Priya', total: 400, dur: 3 }), 120, 'Priya still gets her share');
  eq(pay.jobCut({ cleaner: 'Marcus', total: 400, dur: 3, cleanerPayout: 90 }), 90, 'a frozen payout is never recomputed');
  eq(pay.jobCut({ cleaner: 'Marcus', total: 400, dur: 3, cleanerPayoutOverride: 50 }), 50, 'a flat payout typed in still wins');

  // ─── STORE ───────────────────────────────────────────────────────────────
  ok(await startBusiness(S, memoryBackend), 'a business loads');
  const jobId = await S.createJob({ clientId: 1, date: '2026-10-01', service: 'Gutter clean', total: 400, cleaner: 'Marcus' });
  await S.startJob(jobId);
  // Pretend the start was two and a half hours ago.
  await S.updateJob(jobId, { startedAt: new Date(Date.now() - 2.5 * 3600e3).toISOString() });
  await S.markJobDone(jobId);
  await new Promise((r) => setTimeout(r, 50));
  let job = S.store.jobs.find((j) => j.id === jobId);
  eq([job.status, job.cleanerPayBasis, job.cleanerHoursApplied, job.cleanerRateApplied, job.cleanerPayout],
    ['done', 'hourly', 2.5, 25, 62.5], 'done: 2½ h × $25 = $62.50, frozen with its hours and rate');
  eq(job.cleanerPctApplied, null, 'no percentage is stamped on an hourly job');

  rates.marcus = 40;
  eq(pay.jobCut(job), 62.5, 'a later raise does not touch a finished job');
  await S.updateJob(jobId, { hoursWorked: 3 });
  await new Promise((r) => setTimeout(r, 50));
  job = S.store.jobs.find((j) => j.id === jobId);
  eq([job.cleanerHoursApplied, job.cleanerPayout], [3, 75], 'the owner corrects it to 3 h: $75, at the rate it was frozen with');

  const shareId = await S.createJob({ clientId: 1, date: '2026-10-01', service: 'Gutter clean', total: 400, cleaner: 'Priya' });
  await S.markJobDone(shareId);
  await new Promise((r) => setTimeout(r, 50));
  const shareJob = S.store.jobs.find((j) => j.id === shareId);
  eq([shareJob.cleanerPayout, shareJob.cleanerPctApplied, shareJob.cleanerPayBasis], [120, 0.3, undefined], 'a share-paid job is exactly as before');
  // ─── WAGES ARE OWED WHEN THE WORK IS DONE ────────────────────────────────
  // A share of a job is payable once the customer pays; hours are not.
  {
    const hourlyDone = { id: 1, cleaner: 'Marcus', total: 400, status: 'done', payStatus: 'unpaid', paid: false, cleanerPayBasis: 'hourly', cleanerPayout: 75, date: '2026-10-01' };
    const shareDone = { id: 2, cleaner: 'Priya', total: 400, status: 'done', payStatus: 'unpaid', paid: false, cleanerPayout: 120, cleanerPctApplied: 0.3, date: '2026-10-01' };
    const m = pay.computePayStats([hourlyDone], 'marcus');
    eq([m.readyToPayOut, m.owedNow, m.netOwed], [75, 0, 75], "Marcus's hours are payable though the customer hasn't paid");
    const p = pay.computePayStats([shareDone], 'priya');
    eq([p.readyToPayOut, p.owedNow], [0, 120], "Priya's share waits for the customer, as before");
  }

  // ─── WIRING ──────────────────────────────────────────────────────────────
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
  const invite = read('lib/InviteModal.svelte');
  ok(/pay\.hourlyRate\.\$\{k\}/.test(invite) && /result\?\.key/.test(invite), 'the invite files their pay under the key the server returns');
  ok(/payValue = untrack\(defaultSharePct\)/.test(invite), '…without the save re-running the reset and wiping their join code');
  const fnIndex = fs.readFileSync(path.resolve(SRC, '..', '..', 'functions', 'index.js'), 'utf8');
  ok(/name: planned\.value\.name, key: planned\.value\.key \}/.test(fnIndex), 'createInvite returns the roster key');
  ok(/hourlyRate:\s+settings\.hourlyRate,/.test(read('main.js')), 'main.js installs the hourly-rate reader');
  ok(/rateHourly > 0 \? money\(rateHourly\) \+ '\/h'/.test(read('lib/CleanerDrill.svelte')), "the crew member's page says $/h");
  ok(/hourlyRateFor\(c\.key\) > 0 \? '\$' \+ hourlyRateFor\(c\.key\) \+ '\/h'/.test(read('routes/Crew.svelte')), 'so does the crew list');
  ok(/an hour` : Math\.round\(ratePct \* 100\) \+ '% of job total'/.test(read('lib/crewStatement.js')), 'and their pay statement');
  ok(/updateJob\(jobId, \{ hoursWorked: h \}\)/.test(read('lib/JobDrill.svelte')), 'the job lets the office correct the hours');
  ok(/Your hours at \{money\(myHourly\)\} an hour/.test(read('routes/MyPay.svelte')), "the crew member's own pay page says hours, not a cut");
} catch (e) {
  ok(false, 'the suite itself could not run', e.stack || e.message);
} finally {
  pay.resetPayResolvers();
  await server.close();
}

console.log(`hourly pay: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
process.exit(0);
