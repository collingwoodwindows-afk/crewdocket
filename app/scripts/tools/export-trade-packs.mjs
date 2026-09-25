// Writes functions/lib/trade-packs.json — what a new business's price book
// starts as, per trade — from the app's own trade registry and starter kits.
//
//   node app/scripts/tools/export-trade-packs.mjs          write the file
//   node app/scripts/tools/export-trade-packs.mjs --check  exit 1 if it is stale
//
// The functions are CommonJS on their own dependency tree and cannot import the
// app's modules, so the packs cross over as data. app/scripts/trade-packs.test.mjs
// runs --check, so a kit edited without re-running this fails the suite rather
// than signing new businesses up with last month's services.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TRADES, TRADE_KEYS, DEFAULT_TRADE_KEY } from '../../src/lib/trades.js';
import { tradePricing } from '../../src/lib/tradePacks.js';

const OUT = fileURLToPath(new URL('../../../functions/lib/trade-packs.json', import.meta.url));

export function buildTradePacks() {
  return {
    _generated: 'By app/scripts/tools/export-trade-packs.mjs from app/src/lib/tradePacks.js (the starter kits). Do not edit by hand.',
    defaultTrade: DEFAULT_TRADE_KEY,
    trades: Object.fromEntries(TRADE_KEYS.map((k) => [k, {
      name: TRADES[k].name,
      pricing: JSON.parse(JSON.stringify(tradePricing(k)))
    }]))
  };
}

export function renderTradePacks() {
  return JSON.stringify(buildTradePacks(), null, 2) + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const next = renderTradePacks();
  if (process.argv.includes('--check')) {
    let cur = '';
    try { cur = readFileSync(OUT, 'utf8'); } catch { /* missing */ }
    if (cur !== next) {
      console.error('functions/lib/trade-packs.json is stale — run: node app/scripts/tools/export-trade-packs.mjs');
      process.exit(1);
    }
    console.log('trade packs: up to date');
  } else {
    writeFileSync(OUT, next, 'utf8');
    console.log(`wrote ${OUT} (${TRADE_KEYS.length} trades)`);
  }
}
