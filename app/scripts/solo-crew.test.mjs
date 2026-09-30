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
ok(/const crewShare = \$derived\(job\?\.cleaner \? myCut : 0\);/.test(job), 'no crew cut on an unassigned job');
ok(/\(job\.cleaner \|\| saleCutDollars > 0\)\}/.test(job), 'no split row when there is nothing to split');
ok(/\{#if cleaners\.length === 0 && !job\.cleaner\}\s*<!--[\s\S]*?-->\s*<p class="crew-none">Just you for now\./.test(job), '"Just you for now" instead of a lone unassign chip');
ok(/cleaners\.length === 0 \? 'Just you' : 'Unassigned'/.test(job), 'the facts strip says Just you');

console.log(`solo crew: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
