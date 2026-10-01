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

// While the full guide is up, the dashboard's day-one empties stop repeating
// it: no second copy of the steps behind the panel, no "Show me around" for
// the guide that is already open.
ok(/guide\.open = phase === 'open' && !collapsed;/.test(src), 'the guide says when it is fully open');
const dash = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'routes', 'Dashboard.svelte'), 'utf8');
ok(/guide\.present = phase === 'open' \|\| phase === 'min';/.test(src), 'the guide says when it is on screen at all, open or folded');
ok(/steps=\{guide\.present \? \[\] : \[/.test(dash), 'the empty board drops its steps while the guide is on screen');
ok(/actionLabel=\{guide\.present \? '' : 'Show me around'\}/.test(dash), 'no "Show me around" while the guide is on screen');

// "Text the payment link" is a hand tick (the app can't see a text leave a
// phone) — but a paid invoice settles it: that is what the link was for, and
// cash on the spot needed none. It sat unticked under "Get paid ✓".
const settled = src.slice(src.indexOf('settled: () => {'), src.indexOf('settled: () => {') + 500);
ok(/store\.invoices\.filter\(\(i\) => i\.sentAt\)/.test(settled), 'a sent invoice settles "Text the payment link"');
ok(/const n = store\.invoices\.filter\(isInvoicePaid\)\.length;/.test(settled), '…and so does a paid one');
ok(/const auto = s\.check \? s\.check\(\) : \(settledNote \? \{ done: true, note: settledNote \} : null\);/.test(src), '…without taking away its "I\'ve done this" tick');
ok(/const n = store\.invoices\.filter\(\(i\) => !isInvoicePaid\(i\)\)\.length;/.test(src), 'and "waiting to go out" counts unpaid invoices only');

console.log(`guide dock: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
