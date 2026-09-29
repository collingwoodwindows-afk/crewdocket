// The getting-started guide stays out of the way of the work.
//
//   node app/scripts/guide-dock.test.mjs
//
// Open, the guide is a panel in the bottom-left corner — over every list's
// first rows, where it ate taps meant for an invoice or a job. It is now
// full-size only on the dashboard; on every other page it is the one-line pill
// until someone taps it (then it opens on that page, until they move on).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'Onboarding.svelte'), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

ok(/const awayFromHome = \$derived\(route\.pathname !== '\/dashboard' && route\.pathname !== '\/'\);/.test(src), 'away from the dashboard is known');
ok(/const collapsed = \$derived\(phase === 'min' \|\| kbUp \|\| \(awayFromHome && openedOn !== route\.pathname\)\);/.test(src), 'away from it, the guide is the pill');
const reopen = src.slice(src.indexOf('function reopen()'), src.indexOf('function dismiss()'));
ok(/openedOn = route\.pathname;/.test(reopen), 'tapping the pill opens it on the page you are on');
ok(!/persist\([^)]*openedOn/.test(src), 'that is never saved — the dashboard still shows it whole');

console.log(`guide dock: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
