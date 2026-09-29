// An open hour on the Calendar's day view books a job at that hour.
//
//   node app/scripts/calendar-hour-book.test.mjs
//
// The day ledger's empty hours were only drop targets for a drag. Now an
// empty hour is a button: tap it and the job sheet opens on that day at that
// hour (the same quickadd:job event the day's "Book a job" button fires).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'routes', 'Calendar.svelte'), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

const block = src.slice(src.indexOf('<button class="hour-add"') - 400, src.indexOf('<button class="hour-add"') + 600);
ok(/\{#if isAdmin && !armed && jobs\.length === 0 && ghosts\.length === 0\}/.test(block), 'only an empty hour, only for the office, never while moving a job');
ok(/new CustomEvent\('quickadd:job', \{ detail: \{ date: selectedDay, time: String\(h\)\.padStart\(2, '0'\) \+ ':00' \} \}\)/.test(block), 'it books that day at that hour');
ok(/aria-label="Book a job/.test(block), 'it says what it does to a screen reader');

console.log(`calendar hour book: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
