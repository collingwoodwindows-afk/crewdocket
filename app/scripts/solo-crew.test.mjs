// A one-person business isn't asked about a crew it doesn't have.
//
//   node app/scripts/solo-crew.test.mjs
//
// With nobody on the roster: the schedule and New job sheets drop the crew
// chips (one "Unassigned" chip is not a choice); the job sheet says "Just
// you" and how to add crew instead of a lone "— unassign" chip; and an
// unassigned job's split no longer invents a 30% crew cut ("crew $14 ·
// business keeps $32" on a $45 mow nobody else touches). The booking sheet
// also starts at the trade's own job length, not a flat two hours.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib');
const read = (f) => fs.readFileSync(path.join(LIB, f), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

const sched = read('QuickScheduleModal.svelte');
ok(/\{#if cleaners\.length > 0\}\s*<div class="field">\s*<span class="field-label">\{Worker\}/.test(sched), 'schedule sheet: crew chips only with a crew');
ok(/dur\s+= defaultJobHours\(\);/.test(sched), "schedule sheet: the trade's job length");
ok(/if \(svc\.key && dur === durSeeded\) \{ dur = defaultJobHours\(svc\.key\); durSeeded = dur; \}/.test(sched), '…re-seeded by a service unless typed');
ok(/\{#if cleaners\.length > 0\}\s*<div>\s*<p class="micro">Crew<\/p>/.test(read('QuickAdds.svelte')), 'New job sheet: same');

const job = read('JobDrill.svelte');
ok(/const crewPaid = \$derived\(!!job\?\.cleaner && !isOwner\(job\.cleaner\)\);/.test(job) && /const crewShare = \$derived\(crewPaid \? myCut : 0\);/.test(job), "no crew cut on an unassigned job or the owner's own");
ok(/\(crewPaid \|\| saleCutDollars > 0 \|\| jobCostTotal > 0\)\}/.test(job), 'no split row when there is nothing to split (a job cost counts as something)');
ok(/\{#if cleaners\.length === 0 && \(!job\.cleaner \|\| isOwner\(job\.cleaner\)\)\}\s*<!--[\s\S]*?-->\s*<p class="crew-none">Just you for now\./.test(job), '"Just you for now" instead of a lone unassign chip');
ok(/\? 'Just you' : job\.cleaner \? displayCleaner\(job\.cleaner\) : 'Unassigned'/.test(job), 'the facts strip says Just you');
ok(/noCrew = \$derived\(!String\(job\?\.cleaner \|\| ''\)\.trim\(\) && cleaners\.length > 0\)/.test(job), 'no "nobody is assigned" warning without a crew');

ok(/\{#if skipped\.length > 0 && cleaners\.length > 0 && canEdit\}/.test(job), 'no "moved past on my way, arrived, started" scolding without a crew (and only to the office)');
const jobsPage = fs.readFileSync(path.join(LIB, '..', 'routes', 'Jobs.svelte'), 'utf8');
ok(/\.\.\.\(cleanerNames\.length > 0 \? \[\{ k: 'orphans', l: 'Nobody assigned'/.test(jobsPage), 'Jobs: no "Missing cleaner" alarm without a crew');
const statement = read('crewStatement.js');
ok(!/'Cleaner — percentage/.test(statement) && !/'Sales' : 'Cleaner'/.test(statement) && /'Sales' : 'Crew'/.test(statement), "pay statements say Crew, not one trade's word");

// Cash with no crew: nothing to reconcile and one possible answer, so no
// "Who collected the $45?" sheet — in the job, the invoice, or the Comms rail.
ok(/if \(cleaners\.length === 0\) \{ pendingPayMethod = 'cash'; await onCashCollected\(null\); return; \}/.test(job), 'job: cash without a crew skips the picker');
ok(/if \(cleanerOptions\(\)\.length === 0\) \{ await onCashCollected\(null\); return; \}/.test(read('InvoiceDrill.svelte')), 'invoice: same');
ok((read('comms/ContextRail.svelte').match(/if \(cleanerOptions\(\)\.length === 0\) \{ await ccpResolve\(null\); return; \}/g) || []).length === 2, 'Comms rail: same, for jobs and invoices');
ok(/amount=\{headlineAmount\}/.test(job), 'and when it does ask, it names what the customer paid (tax in), not the pre-tax job total');

// The owner holding their own customer's cash is not money owed back: the
// store no longer defaults the collector to the owner, and the job shows no
// "robin test kept $45 cash — offsets what we owe back" banner.
const storeSrc = read('store.svelte.js');
ok((storeSrc.match(/cashCollector \|\| \(job\.cleaner && !isOwner\(job\.cleaner\) \? job\.cleaner : null\)/g) || []).length === 2
   && /cashCollector \|\| \(linkedJob\?\.cleaner && !isOwner\(linkedJob\.cleaner\) \? linkedJob\.cleaner : null\)/.test(storeSrc), 'cash never defaults to the owner as collector');
ok(/=== 'cash' && cleaners\.length > 0 && !isOwner\(job\.cashCollector\)\}/.test(job), 'no owes-back banner for the owner or a crewless business');
ok(/\{displayCleaner\(job\.cashCollector\)\} kept/.test(job), 'the banner names a person, not a raw key');

// Repeat work opens on the trade's rhythm, with one-tap presets.
ok(/let recurInterval = \$state\(repeatDefaults\(\)\.days\)/.test(job) && /class="recur-preset"/.test(job), 'recurring: trade rhythm + presets');
const trades = read('trades.js');
ok(/landscaping: \[7, 12\]/.test(trades) && /'snow-removal': null/.test(trades), 'lawn care weekly; snow not on a calendar');

// ─── STORE: the money ────────────────────────────────────────────────────
// Unassigned, a done job snapshotted the default 30% for a blank name — a
// crew cost owned by nobody, taken off every solo owner's profit. With no
// crew at all, it is the owner's own work; with a crew, nothing changes.
const { loadStore, startBusiness } = await import('./tools/ssr-store.mjs');
const { server, S, memoryBackend, pay } = await loadStore();
try {
  ok(await startBusiness(S, memoryBackend), 'a business loads');
  ok(S.cleanerOptions().length === 0, 'it has no crew');
  const soloId = await S.createJob({ clientId: 1, date: '2026-10-01', service: 'Mow', total: 45 });
  await S.markJobDone(soloId);
  await new Promise((r) => setTimeout(r, 50));
  const solo = S.store.jobs.find((j) => j.id === soloId);
  ok(solo.status === 'done' && pay.isOwner(solo.cleaner), "no crew: the owner's own work", JSON.stringify({ cleaner: solo.cleaner }));

  const crewId = await S.createJob({ clientId: 1, date: '2026-10-01', service: 'Mow', total: 45, cleaner: 'Marcus' });
  const openId = await S.createJob({ clientId: 1, date: '2026-10-01', service: 'Mow', total: 45 });
  await S.markJobDone(openId);
  await new Promise((r) => setTimeout(r, 50));
  const open = S.store.jobs.find((j) => j.id === openId);
  ok(S.cleanerOptions().length > 0 && !open.cleaner, 'with a crew, an unassigned job stays unassigned (the sheet warns first)');
  ok(crewId != null, 'crew job booked');
} catch (e) {
  ok(false, 'store section could not run: ' + (e.stack || e.message));
} finally {
  await server.close();
}

console.log(`solo crew: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
process.exit(0);
