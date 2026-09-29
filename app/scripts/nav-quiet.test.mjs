// The sidebar names only places with something in them, and the avatar is you.
//
//   node app/scripts/nav-quiet.test.mjs
//
// · Drafts (written-not-sent campaign replies) was a nav item on every
//   business from day one, for a page that only fills after a campaign's
//   replies are drafted. It shows once there is a draft, and while you're on
//   it; the route itself always works.
// · The owner's avatar read "SC" — the forked app's owner, hard-coded — on
//   every business. It is the signed-in person's own initials now.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const shell = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'Shell.svelte'), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

ok(/if \(\(store\.smsDrafts \|\| \[\]\)\.length === 0 && !isActive\('\/drafts'\)\) return base\.filter\(n => n\.path !== '\/drafts'\);/.test(shell), 'Drafts waits for a draft');
ok(!/return 'SC'/.test(shell), 'no hard-coded owner initials');
ok(/return initials\(viewerName\(\)\)/.test(shell), 'the avatar is the viewer\'s own initials');

console.log(`nav quiet: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
