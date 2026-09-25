// The packs the server seeds a new business with must be the app's current
// trade packs, and must carry no prices.
//
//   node app/scripts/trade-packs.test.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderTradePacks } from './tools/export-trade-packs.mjs';
import { TRADE_KEYS } from '../src/lib/trades.js';
import { priceBook } from '../src/lib/catalog.js';

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else { fail++; failures.push(name); } }

const path = fileURLToPath(new URL('../../functions/lib/trade-packs.json', import.meta.url));
let onDisk = '';
try { onDisk = readFileSync(path, 'utf8'); } catch { /* missing */ }
ok(onDisk === renderTradePacks(),
  'functions/lib/trade-packs.json matches the app — run node app/scripts/tools/export-trade-packs.mjs');

const packs = JSON.parse(onDisk || '{"trades":{}}');
ok(JSON.stringify(Object.keys(packs.trades)) === JSON.stringify([...TRADE_KEYS]), 'one pack per signup trade, in picker order');
ok(TRADE_KEYS.includes(packs.defaultTrade), 'the default trade has a pack');
for (const [k, pack] of Object.entries(packs.trades)) {
  const book = priceBook(pack.pricing);
  ok(book.length > 0, `${k}: a new business starts with services`);
  ok(book.every((r) => r.rate === 0 && !r.rateOverridden), `${k}: every service starts unpriced`);
  ok(!JSON.stringify(pack).includes('"rate"'), `${k}: no rate is written anywhere in the pack`);
  ok(book.length === (pack.pricing.order || []).length, `${k}: the display order names every service`);
}

console.log(`\ntrade packs (server): ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
