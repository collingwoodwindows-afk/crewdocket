// The site's HST/GST calculator (site/js/tax-calc.js + build-tools.mjs): the
// arithmetic, the taxes each province shows, and the page built from the
// app's own tax table.
//   node app/scripts/tax-calc.test.mjs
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

let pass = 0, fail = 0;
const failures = [];
const ok = (c, name, detail = '') => { if (c) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } };
const eq = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

// Run the browser script with no document: it only defines window.CDTax.
const sandbox = { window: {} };
vm.runInNewContext(read('site/js/tax-calc.js'), sandbox);
const { calc } = sandbox.window.CDTax;

const HST13 = [{ name: 'HST', rate: 0.13 }];
const QC = [{ name: 'GST', rate: 0.05 }, { name: 'QST', rate: 0.09975 }];
eq(calc(250, HST13, 'add'), { base: 250, taxes: [{ name: 'HST', rate: 0.13, amount: 32.5 }], tax: 32.5, total: 282.5 }, 'Ontario: $250 + 13%');
eq(calc(282.5, HST13, 'remove'), { base: 250, taxes: [{ name: 'HST', rate: 0.13, amount: 32.5 }], tax: 32.5, total: 282.5 }, 'and back out of the total');
const q = calc(100, QC, 'add');
eq([q.taxes.map((t) => t.amount), q.total], [[5, 9.98], 114.98], 'Quebec: GST and QST each to the cent, on the price before tax');
const qr = calc(114.98, QC, 'remove');
eq([qr.base, qr.total], [100, 114.98], 'Quebec backed out of a total');
const odd = calc(99.99, HST13, 'remove');
eq(Math.round((odd.base + odd.tax) * 100) / 100, 99.99, 'backing out always adds back up to the total (the cent goes on the price)');
eq(calc(0, HST13, 'add').total, 0, 'zero is fine');
eq(calc(-5, HST13, 'add'), null, 'a negative is not an amount');
eq(calc(NaN, HST13, 'add'), null, 'nor is nothing');
const bc = calc(100, [{ name: 'GST', rate: 0.05 }, { name: 'PST', rate: 0.07 }], 'add');
eq(bc.total, 112, 'BC with PST ticked');

// ── Job price calculator ──────────────────────────────────────────────────
const js = { window: {} };
vm.runInNewContext(read('site/js/job-calc.js'), js);
const job = js.window.CDJob.calc;
eq(job({ crew: 2, hours: 3, travel: 0.5, pay: 25, materials: 20, overhead: 15, margin: 25 }),
  { crewHours: 7, labour: 175, materials: 20, overheadAmount: 29.25, cost: 224.25, price: 299, profit: 74.75, perCrewHour: 42.71 },
  'the example: 7 crew-hours, cost $224.25, quote $299 for a 25% margin');
ok(Math.abs(job({ crew: 1, hours: 1, pay: 100, margin: 25 }).profit / job({ crew: 1, hours: 1, pay: 100, margin: 25 }).price - 0.25) < 0.001, 'margin is a share of the price, not a markup');
eq(job({ crew: '1', hours: '2', pay: '$30', materials: '', overhead: '', margin: '' }).price, 60, 'typed money and blanks read sensibly');
eq(job({ crew: 0, hours: 3, pay: 25 }), null, 'nobody on the job: no answer');
eq(job({ crew: 2, hours: 3, pay: 25, margin: 100 }), null, 'a 100% margin is impossible');
eq(job({ crew: 2, hours: -1, pay: 25 }), null, 'no negative hours');

// ── The page ──────────────────────────────────────────────────────────────
const { TOOL_PAGES, partsFor } = await import('../../site/scripts/build-tools.mjs');
const { shell } = await import('../../site/scripts/build-pages.mjs');
eq(partsFor('ON'), [{ name: 'HST', rate: 0.13 }], 'Ontario shows HST');
eq(partsFor('QC'), [{ name: 'GST', rate: 0.05 }, { name: 'QST', rate: 0.09975 }], 'Quebec shows GST and QST separately');
eq(partsFor('AB'), [{ name: 'GST', rate: 0.05 }], 'Alberta shows GST');
const TAX = JSON.parse(read('functions/lib/tax-regions.json')).regions;
for (const [code, r] of Object.entries(TAX)) {
  const sum = partsFor(code).reduce((s, p) => s + p.rate, 0);
  ok(Math.abs(sum - r.rate) < 1e-9, `${r.name}: the parts add up to the app's rate`, `${sum} vs ${r.rate}`);
}
const unstamp = (s) => s.replace(/\?v=[0-9a-f]{10}/g, '');
for (const p of TOOL_PAGES) {
  ok(unstamp(read(`site/${p.slug}.html`)) === unstamp(shell(p)), `site/${p.slug}.html is current — run node site/scripts/build-tools.mjs`);
  ok(read('site/sitemap.xml').includes(`<loc>https://crewdocket.com/${p.slug}</loc>`), `the sitemap lists /${p.slug}`);
}
const page = read('site/hst-gst-calculator.html');
ok(/<script src="\/js\/tax-calc\.js(\?v=[0-9a-f]+)?" defer><\/script>/.test(page) && !/<script>[^<]/.test(page.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '')), 'the page runs one script from the site, nothing inline (the CSP forbids it)');
ok(!/onclick=|oninput=|onsubmit=/.test(page), 'no inline handlers');
ok(/not tax advice/.test(page), 'it says it is a calculator, not advice');
const jpage = read('site/job-price-calculator.html');
ok(/<script src="\/js\/job-calc\.js(\?v=[0-9a-f]+)?" defer><\/script>/.test(jpage) && !/onclick=|oninput=|onsubmit=/.test(jpage), 'the job page runs its one script, nothing inline');
ok(/Example numbers/.test(jpage), 'the starting numbers say they are examples');

console.log(`tax calculator: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
