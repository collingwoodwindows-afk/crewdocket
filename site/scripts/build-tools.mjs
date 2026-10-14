#!/usr/bin/env node
// Free tools on crewdocket.com — useful on their own, each ending at "try it".
//   /hst-gst-calculator   sales tax for contractors, every province, from the
//                         same tax table the app uses (functions/lib/tax-regions.json)
//   node site/scripts/build-tools.mjs     then stamp.mjs and check.mjs
import { writeFileSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shell, ARROW } from './build-pages.mjs';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TAX = JSON.parse(readFileSync(join(SITE, '..', 'functions', 'lib', 'tax-regions.json'), 'utf8')).regions;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pct = (r) => `${Math.round(r * 100000) / 1000}%`;

// The provincial sales taxes the app leaves to the owner (whether a service
// is taxable under them varies): the calculator adds one only when ticked.
const PST = { BC: { name: 'PST', rate: 0.07 }, SK: { name: 'PST', rate: 0.06 }, MB: { name: 'RST', rate: 0.07 } };
const GST = 0.05;

/** The taxes a province charges, as separate lines the way an invoice shows them. */
export function partsFor(code) {
  const r = TAX[code];
  if (!r) return [];
  if (r.label === 'HST') return [{ name: 'HST', rate: r.rate }];
  if (code === 'QC') return [{ name: 'GST', rate: GST }, { name: 'QST', rate: Math.round((r.rate - GST) * 100000) / 100000 }];
  return [{ name: 'GST', rate: r.rate }];
}

const ORDER = ['ON', 'QC', 'BC', 'AB', 'MB', 'SK', 'NS', 'NB', 'NL', 'PE', 'YT', 'NT', 'NU'];
const codes = ORDER.filter((c) => TAX[c]).concat(Object.keys(TAX).filter((c) => !ORDER.includes(c)));

const FAQ = [
  ['Which province’s rate do I charge?', 'Generally the province where the work is done. For work on a customer’s home or property, that’s the province the property is in — so a crew based in Ottawa working in Gatineau charges GST and QST, not HST.'],
  ['Do I have to charge GST or HST?', 'Once your taxable sales go over $30,000 in a calendar quarter, or over four consecutive quarters, you are no longer a small supplier and have to register and charge it. Under that, registering is your choice. The CRA has the details.'],
  ['What about PST in British Columbia, Saskatchewan and Manitoba?', 'Whether provincial sales tax applies depends on the service and the province. Tick it in the calculator only if your service is taxable under it — check with the province or your accountant if you’re not sure.'],
  ['How does CrewDocket handle tax?', 'Pick where you work once and every quote and invoice adds the right tax. At filing time, Profit shows the tax you charged, the tax you paid on expenses, and a CSV for your accountant.']
];
const faqLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) };

function calcMain(signup) {
  const options = codes.map((c) => {
    const p = PST[c];
    return `            <option value="${c}"${c === 'ON' ? ' selected' : ''} data-parts="${esc(JSON.stringify(partsFor(c)))}"${p ? ` data-pst="${p.name}" data-pst-rate="${p.rate}"` : ''}>${esc(TAX[c].name)} — ${esc(TAX[c].label)} ${pct(TAX[c].rate)}</option>`;
  }).join('\n');
  const rows = codes.map((c) => {
    const p = PST[c];
    const parts = partsFor(c).map((x) => `${x.name} ${pct(x.rate)}`).join(' + ');
    return `          <tr><td>${esc(TAX[c].name)}</td><td>${esc(parts)}</td><td class="num">${pct(TAX[c].rate)}</td><td>${p ? `${p.name} ${pct(p.rate)} on taxable services` : '—'}</td></tr>`;
  }).join('\n');
  return `  <section class="hero trade-hero help-hero" aria-labelledby="hero-h">
    <div class="wrap">
      <span class="eyebrow"><b>Free tool</b><span class="long">For contractors and crews across Canada</span></span>
      <h1 id="hero-h" class="lit">HST &amp; GST calculator</h1>
      <p class="lede">Add tax to a price or take it back out of a total, for any province &mdash; with GST and QST shown separately, the way an invoice prints them.</p>
    </div>
  </section>

  <section class="section tight-top" aria-label="Calculator">
    <div class="wrap calc-wrap">
      <form class="glass calc" id="tax-calc" novalidate>
        <div class="calc-field">
          <label for="tc-prov">Where the work is</label>
          <select id="tc-prov" name="tc-prov">
${options}
          </select>
        </div>
        <div class="calc-field">
          <label for="tc-amt">Amount</label>
          <input id="tc-amt" name="tc-amt" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" value="250.00">
        </div>
        <fieldset class="calc-mode">
          <legend>The amount is</legend>
          <label><input type="radio" name="tc-mode" value="add" checked> the price before tax</label>
          <label><input type="radio" name="tc-mode" value="remove"> the total, tax included</label>
        </fieldset>
        <label class="calc-pst" id="tc-pst-row" hidden><input type="checkbox" id="tc-pst"> Add <span id="tc-pst-name">PST</span> &mdash; only if your service is taxable under it</label>
        <output class="calc-out" id="tc-out" for="tc-prov tc-amt" aria-live="polite"></output>
      </form>
      <div class="calc-side">
        <h2 class="h3">Tax on every quote, done for you</h2>
        <p class="sub">In CrewDocket you pick where you work once. Every quote and invoice adds the right tax, and Profit totals what you charged and what you paid at filing time.</p>
        <div class="hero-cta left">
          <a class="btn btn-primary" href="${signup}">Start free ${ARROW}</a>
          <a class="btn btn-glass" href="/help/sales-tax">How it works</a>
        </div>
      </div>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="rates-h">
    <div class="wrap">
      <span class="kicker">Rates by province</span>
      <h2 class="h2 lit" id="rates-h">What each province charges.</h2>
      <div class="rates-wrap">
        <table class="rates">
          <thead><tr><th>Province or territory</th><th>Sales tax</th><th class="num">Total</th><th>Provincial sales tax</th></tr></thead>
          <tbody>
${rows}
          </tbody>
        </table>
      </div>
      <p class="sub small-note">The rates CrewDocket puts on quotes and invoices. This is a calculator, not tax advice &mdash; the CRA and your accountant have the last word.</p>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="faq-h">
    <div class="wrap qa">
      <div class="qa-side">
        <span class="kicker">Questions</span>
        <h2 class="h2 lit" id="faq-h">Sales tax, briefly.</h2>
      </div>
      <div class="faq">
${FAQ.map(([q, a]) => `        <details>\n          <summary>${esc(q)}</summary>\n          <p>${esc(a)}</p>\n        </details>`).join('\n')}
      </div>
    </div>
  </section>

  <section class="final" aria-labelledby="final-h">
    <div>
      <h2 class="h2 lit" id="final-h">Quote with the tax already on.</h2>
      <p class="sub">Your trade, your business name, an email and a password. Free right now, no card.</p>
      <div class="hero-cta">
        <a class="btn btn-white" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="/">See everything CrewDocket does</a>
      </div>
    </div>
  </section>
  <script src="/js/tax-calc.js" defer></script>`;
}

export const TOOL_PAGES = [
  { slug: 'hst-gst-calculator', ref: 'site-tool-tax',
    title: 'HST & GST calculator for contractors — every province | CrewDocket',
    desc: 'Add HST, GST or GST + QST to a price, or take it out of a total, for any Canadian province — with each tax shown separately the way an invoice prints it. Free, from CrewDocket.',
    main: calcMain, ld: [faqLd] }
];

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  for (const p of TOOL_PAGES) writeFileSync(join(SITE, p.slug + '.html'), shell(p));
  const smPath = join(SITE, 'sitemap.xml');
  let sm = readFileSync(smPath, 'utf8');
  for (const p of TOOL_PAGES) {
    const line = `  <url><loc>https://crewdocket.com/${p.slug}</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>\n`;
    if (!sm.includes(`<loc>https://crewdocket.com/${p.slug}</loc>`)) sm = sm.replace('</urlset>', line + '</urlset>');
  }
  writeFileSync(smPath, sm);
  console.log('wrote', TOOL_PAGES.map((p) => p.slug + '.html').join(', '));
}
