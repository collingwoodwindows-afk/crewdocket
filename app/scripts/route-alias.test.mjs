// /profit opens the Profit page, and the Profit page speaks to owners.
//
//   node app/scripts/route-alias.test.mjs
//
// The nav item says "Profit" but the page lived only at /admin, so typing
// or sharing #/profit landed on "Nothing lives at #/profit". Both paths serve
// it now, and the chrome treats them as one page.
// Its integrity footnotes ("Refused writes 0 · the wipe guard has stopped
// nothing", "Campaign history 0 KB · nothing is prunable") only show when
// they have something to say.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

const app = read('App.svelte');
ok(/const adminRoute = \(\) => import\('\.\/routes\/Admin\.svelte'\)/.test(app) && /'\/profit':\s+adminRoute/.test(app), '/profit loads the Profit page');
ok(/'\/admin': '\/profit', '\/profit': '\/admin'/.test(app), '…as one page with /admin');
ok(/const ALIASES = \{ '\/messages': '\/comms', '\/profit': '\/admin' \};/.test(read('lib/router.svelte.js')), 'the nav lights up Profit on /profit');

const admin = read('routes/Admin.svelte');
ok(/\{#if guardTrips\.count > 0\}\s*<p class="db-line"/.test(admin), 'the wipe guard line only when it refused something');
ok(/\{#if retention\.reclaimable\.total\}\s*<p class="db-line">/.test(admin), 'campaign history only when there is something to let go of');
ok(/\{#if hstOff\.count > 0\}\s*<p class="db-line"/.test(admin), 'the tax-stamp line only when a document disagrees');

console.log(`route alias: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
