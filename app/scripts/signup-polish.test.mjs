// Signup reads like it was made for this person.
//
//   node app/scripts/signup-polish.test.mjs
//
// · The business-name example is a believable sign ("e.g. Northside
//   Pressure Washing"), not "e.g. Pressure washing Co.".
// · Step 1 says what to do if you do more than one trade.
// · Step 3 focuses the first empty field (Your name sits above Email), and
//   the name field asks autofill for a full name, not a first name — it is
//   printed as the contact on quotes and invoices.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'routes', 'Signup.svelte'), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

ok(/`e\.g\. Northside \$\{titleCase\(short\)\}`/.test(src), 'the example name is title-cased like a real business');
ok(src.includes(".split(/\\s+&\\s+|,/)[0]"), "the example name keeps only the trade's first half, so it shows whole on a phone");
ok(/Do more than one\? Pick the main one/.test(src), 'more than one trade is answered');
ok(/\(String\(ownerName \|\| ''\)\.trim\(\) \? emailInputEl : ownerInputEl\)\?\.focus\?\.\(\)/.test(src), 'step 3 starts at Your name');
ok(/bind:this=\{ownerInputEl\}[\s\S]{0,120}autocomplete="name"/.test(src), 'full-name autofill');

ok(/site-trade-\(\[a-z-\]\+\)/.test(src) && /TILE_KEYS\.includes\(m\[1\]\)/.test(src) && /\$state\(refTrade \? 2 : 1\)/.test(src),
   'arriving from a trade page (ref=site-trade-<key>) starts on Name it with that trade picked');

console.log(`signup polish: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
