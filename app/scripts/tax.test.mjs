// Sales tax: a crew charges its own province's tax, not Ontario's.
//
//   node app/scripts/tax.test.mjs
//
// CrewDocket was forked from a single Ontario business, where every quote and
// invoice added 13% HST. The owner's tax setting existed but nothing that
// created a document read it — so an Alberta crew would have billed its
// customers 13% "HST" instead of 5% GST. Now:
//   · signup reads the province off the business phone and seeds the tax,
//     the tax's name and the time zone (functions/lib/orgs.js);
//   · Settings → Tax → "Where you work" changes all three in one pick;
//   · every NEW quote and invoice is stamped with the owner's rate
//     (pay.newDocumentTax), and keeps it whatever the setting becomes.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TAX_REGIONS, TAX_REGION_CODES, AREA_CODE_REGION, TIME_ZONE_REGION, regionForPhone, regionForTimeZone, taxForRegion, taxSummary, regionMatching } from '../src/lib/tax.js';
import { TIME_ZONE_OPTIONS } from '../src/lib/business.js';
import { newDocumentTax, installPayResolvers, resetPayResolvers, hstStampMismatches } from '../src/lib/pay.js';
import { renderTaxRegions } from './tools/export-trade-packs.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// ─── 1. The table ─────────────────────────────────────────────────────────
eq(TAX_REGION_CODES.length, 13, 'ten provinces and three territories');
for (const [code, r] of Object.entries(TAX_REGIONS)) {
  ok(r.rate > 0 && r.rate < 0.2, `${code}: a plausible rate`, String(r.rate));
  ok(TIME_ZONE_OPTIONS.some((o) => o.value === r.timeZone), `${code}: its time zone is one Settings offers`, r.timeZone);
}
eq([TAX_REGIONS.ON.rate, TAX_REGIONS.ON.label], [0.13, 'HST'], 'Ontario: 13% HST');
eq([TAX_REGIONS.AB.rate, TAX_REGIONS.AB.label], [0.05, 'GST'], 'Alberta: 5% GST');
eq([TAX_REGIONS.NS.rate, TAX_REGIONS.NB.rate], [0.14, 0.15], 'Nova Scotia 14% (since April 2025), New Brunswick 15%');
ok(['BC', 'SK', 'MB'].every((k) => TAX_REGIONS[k].pst && TAX_REGIONS[k].rate === 0.05), 'separate-PST provinces start at GST and say so');
for (const ac of Object.keys(AREA_CODE_REGION)) ok(/^\d{3}$/.test(ac) && TAX_REGIONS[AREA_CODE_REGION[ac]], `area code ${ac} names a province`);

// ─── 2. Reading a phone ───────────────────────────────────────────────────
eq(regionForPhone('(705) 555-0100'), 'ON', '705 → Ontario');
eq(regionForPhone('+1 (587) 555-0100'), 'AB', '+1 587 → Alberta');
eq(regionForPhone('1-902-555-0100'), 'NS', '902 → Nova Scotia (shared with PEI; the larger is the guess)');
eq(regionForPhone('212 555 0100'), '', 'a US number is no province');
eq(regionForPhone('555-0100'), '', 'too short to say');
eq(taxForRegion('bc'), { region: 'BC', rate: 0.05, label: 'GST', timeZone: 'America/Vancouver' }, 'lower-case codes work');
eq(taxForRegion('XX'), null, 'an unknown code is null');

// Signup sends no phone, so the browser's time zone is what names the province.
for (const [tz, code] of Object.entries(TIME_ZONE_REGION)) ok(!!TAX_REGIONS[code] && /^America\//.test(tz), `${tz} names a province`);
eq([regionForTimeZone('America/Edmonton'), regionForTimeZone('America/Halifax'), regionForTimeZone('America/Regina')], ['AB', 'NS', 'SK'], 'Calgary, Halifax, Regina');
eq(regionForTimeZone('America/New_York'), '', 'a US zone is no province');
eq(regionForTimeZone(undefined), '', 'no zone, no guess');
ok(/timeZone: browserTimeZone\(\),/.test(read('routes/Signup.svelte')), 'signup sends the browser time zone');

// ─── 3. How it reads ──────────────────────────────────────────────────────
eq(taxSummary(0.13, 'HST'), '13% HST', '13% HST');
eq(taxSummary(0.14975, 'GST + QST'), '14.975% GST + QST', 'Quebec reads exactly');
eq(taxSummary(0.12, 'GST + PST'), '12% GST + PST', 'a combined rate the owner typed');
eq(regionMatching(0.13, 'HST'), 'ON', 'the settings an Ontario business has match Ontario');
eq(regionMatching(0.15, 'HST'), 'NB', 'a 15% HST matches the first Atlantic province');
eq(regionMatching(0.12, 'GST + PST'), '', 'a custom rate matches no province');

// ─── 4. The tax a new document is stamped with ────────────────────────────
resetPayResolvers();
eq(newDocumentTax(), { hstRate: 0.13, includeHst: true }, 'nothing installed: the compiled 13%, tax on');
installPayResolvers({ hstRate: () => 0.05, includeHstByDefault: () => false });
eq(newDocumentTax(), { hstRate: 0.05, includeHst: false }, "the owner's 5% GST, tax off by default");
installPayResolvers({ hstRate: () => 0 });
eq(newDocumentTax().hstRate, 0, 'a real 0% is honoured');
installPayResolvers({ hstRate: () => 13 });
eq(newDocumentTax().hstRate, 0.13, 'a percent-shaped 13 cannot bill 1300% — it falls back');
installPayResolvers({ hstRate: () => { throw new Error('boom'); } });
eq(newDocumentTax().hstRate, 0.13, 'a broken reader falls back');
resetPayResolvers();

// ─── 5. Wiring ────────────────────────────────────────────────────────────
{
  const store = read('lib/store.svelte.js');
  const createQuote = store.slice(store.indexOf('export async function createQuote'), store.indexOf('export async function createQuote') + 1500);
  ok(/\.\.\.newDocumentTax\(\),/.test(createQuote) && !/includeHst: true,/.test(createQuote), 'a new quote takes the owner\'s tax');
  const createInvoice = store.slice(store.indexOf('export async function createInvoice'), store.indexOf('export async function createInvoice') + 1200);
  ok(/\.\.\.newDocumentTax\(\),/.test(createInvoice) && !/includeHst: true,/.test(createInvoice), 'a new invoice takes the owner\'s tax');
  const autoAt = store.indexOf('function ensureInvoiceForJob');
  const auto = store.slice(autoAt, store.indexOf('\nexport async function', autoAt));
  ok(/const \{ hstRate, includeHst \} = newDocumentTax\(\);/.test(auto) && /computeInvoiceTotals\(job\.total, includeHst, hstRate\)/.test(auto) && /^\s*hstRate,\s*$/m.test(auto),
    'the invoice a finished job raises is taxed and stamped at the owner\'s rate');
  ok(/computeInvoiceTotals\(updatedJob\.total, includeHst, documentHstRate\(linkedInv\)\)/.test(store), 'a re-priced job re-totals its invoice at the invoice\'s own rate');
  ok(!/computeInvoiceTotals\([^)]*includeHst\)/.test(store), 'no totals are computed at the compiled 13% by omission');
  const main = read('main.js');
  ok(/hstRate:\s+settings\.hstRate,/.test(main) && /includeHstByDefault:\s+settings\.includeHstByDefault,/.test(main), 'main.js installs the owner\'s tax reader');
  for (const f of ['lib/QuoteDrill.svelte', 'lib/InvoiceDrill.svelte']) {
    const s = read(f);
    ok(/taxLabel\(\) \+ ' \('/.test(s) && !/'HST \('/.test(s), `${f}: the tax line is called what the business calls it`);
  }
  const settings = read('routes/Settings.svelte');
  ok(/Where you work/.test(settings) && ['tax.hstRate', 'business.taxLabel', 'business.regionCode', 'business.timeZone'].every((p) => settings.includes(`path: '${p}'`)),
    'Settings: one pick sets the rate, the name and the clock');
  ok(!/HST on new documents/.test(settings), 'Settings no longer calls every tax HST');
}

// ─── 6. The server seeds from the same table ──────────────────────────────
{
  const onDisk = fs.readFileSync(path.resolve(HERE, '..', '..', 'functions', 'lib', 'tax-regions.json'), 'utf8');
  ok(onDisk === renderTaxRegions(), 'functions/lib/tax-regions.json matches app/src/lib/tax.js — run node app/scripts/tools/export-trade-packs.mjs');
}

// ─── 7. The stamp check reads a quote's pre-tax amount ────────────────────
// A quote keeps it in `subtotal` (no `total`); reading only `total` priced
// it at $0 and reported every quote's tax as "disagreeing with its rate".
{
  const quote = { num: 1001, subtotal: 50, hst: 6.5, grand: 56.5, hstRate: 0.13, status: 'draft' };
  const invoice = { num: 1002, total: 55, hst: 7.15, grand: 62.15, hstRate: 0.13 };
  ok(hstStampMismatches([quote, invoice]).count === 0, 'a quote and an invoice stamped at their own rate raise no alarm');
  ok(hstStampMismatches([{ ...invoice, hst: 0 }]).count === 1, '…and a real mismatch still does');
}

console.log(`tax: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
