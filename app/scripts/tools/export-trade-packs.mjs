// Writes what a new business starts with, for the server to seed at signup:
//   functions/lib/trade-packs.json  its price book, per trade (from the app's
//                                   trade registry and starter kits)
//   functions/lib/tax-regions.json  its tax and time zone, per province, and
//                                   the area codes that name the province
//                                   (from app/src/lib/tax.js)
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
import { TAX_REGIONS, AREA_CODE_REGION, TIME_ZONE_REGION } from '../../src/lib/tax.js';

const OUT = fileURLToPath(new URL('../../../functions/lib/trade-packs.json', import.meta.url));
const TAX_OUT = fileURLToPath(new URL('../../../functions/lib/tax-regions.json', import.meta.url));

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

export function renderTaxRegions() {
  return JSON.stringify({
    _generated: 'By app/scripts/tools/export-trade-packs.mjs from app/src/lib/tax.js. Do not edit by hand.',
    regions: TAX_REGIONS,
    areaCodes: AREA_CODE_REGION,
    timeZones: TIME_ZONE_REGION
  }, null, 2) + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = [[OUT, renderTradePacks()], [TAX_OUT, renderTaxRegions()]];
  if (process.argv.includes('--check')) {
    for (const [file, next] of files) {
      let cur = '';
      try { cur = readFileSync(file, 'utf8'); } catch { /* missing */ }
      if (cur !== next) {
        console.error(`${file} is stale — run: node app/scripts/tools/export-trade-packs.mjs`);
        process.exit(1);
      }
    }
    console.log('trade packs + tax regions: up to date');
  } else {
    for (const [file, next] of files) writeFileSync(file, next, 'utf8');
    console.log(`wrote ${OUT} (${TRADE_KEYS.length} trades) and ${TAX_OUT}`);
  }
}
