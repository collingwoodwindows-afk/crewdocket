// Filling in a price list is type → Enter → type, and saves without a quiz.
//
//   node app/scripts/price-entry.test.mjs
//
// A new business starts with its trade's services and no prices. Pricing
// thirteen of them meant clicking into each box; Enter did nothing. Now Enter
// moves to the next service's price. The "N services have no price yet" line
// counts what's on screen, so it goes down as you type. And when all you did
// was fill in blank prices (nothing re-priced, removed, renamed or moved) the
// button says "Save prices" and saves — the "Save the price book?" review is
// for changing prices that documents already carry.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'routes', 'Settings.svelte'), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

ok(/enterkeyhint="next"\s*data-pb-rate[\s\S]{0,200}onkeydown=\{nextRateOnEnter\}/.test(src), 'price boxes go to the next one on Enter');
const fn = src.slice(src.indexOf('function nextRateOnEnter'), src.indexOf('function moveRow'));
ok(/querySelectorAll\('input\[data-pb-rate\]:not\(:disabled\)'\)/.test(fn) && /next\.focus\(\); next\.select\(\);/.test(fn), '…skipping removed rows, with the box selected to overtype');
ok(/const unpricedCount = \$derived\(pbRows\.filter\(r => !r\.hidden && !r\.priced && rateBlank\(r\)\)\.length\);/.test(src), 'the no-price count follows the list on screen');
ok(/pbChanges\.every\(c => c\.kind === 'rate' && \/\^priced at \/\.test\(c\.detail\)\)/.test(src), 'first prices only: nothing to review');
ok(/if \(pbOnlyFirstPrices\) \{ commitPriceBook\(\); return; \}/.test(src), '…so it saves straight away');
ok(/pbOnlyFirstPrices \? 'Save prices' : 'Review & save'/.test(src), '…and the button says so');

console.log(`price entry: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
