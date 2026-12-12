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
      <p class="sub">Start a 30-day CrewDocket trial with a card. Then $49 CAD a month for your whole crew.</p>
      <div class="hero-cta">
        <a class="btn btn-white" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="/">See everything CrewDocket does</a>
      </div>
    </div>
  </section>
  <script src="/js/tax-calc.js" defer></script>`;
}

// ── Job price calculator ────────────────────────────────────────────────────
const JOB_FAQ = [
  ['What’s the difference between markup and margin?', 'Markup is added on top of what the job costs you; margin is the share of the price that’s profit. A 25% margin means a quarter of what the customer pays is profit — which takes a 33% markup on cost. The calculator works in margin.'],
  ['What goes in overhead?', 'What it costs to run the business that no single job pays for: insurance, the truck, fuel, gear, phones, software. Add up a year of it, divide by a year of billing, and that’s your percentage.'],
  ['Should travel time count?', 'Yes. The crew is paid for the drive, so the job has to pay for it.'],
  ['How does CrewDocket help with pricing?', 'Your price book holds your rates, so every quote starts priced. Profit shows what each job actually kept after crew pay and expenses — so you can see which prices are working.']
];
const jobFaqLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: JOB_FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) };
const field = (id, label, value, hint = '') => `          <div class="calc-field">
            <label for="${id}">${label}</label>
            <input id="${id}" name="${id}" type="text" inputmode="decimal" autocomplete="off" value="${value}">${hint ? `\n            <span class="calc-hint">${hint}</span>` : ''}
          </div>`;

function jobMain(signup) {
  return `  <section class="hero trade-hero help-hero" aria-labelledby="hero-h">
    <div class="wrap">
      <span class="eyebrow"><b>Free tool</b><span class="long">For crews that work outside</span></span>
      <h1 id="hero-h" class="lit">Job price calculator</h1>
      <p class="lede">What a job really costs you &mdash; crew time, the drive, materials, overhead &mdash; and what to quote for the profit you want.</p>
    </div>
  </section>

  <section class="section tight-top" aria-label="Calculator">
    <div class="wrap calc-wrap">
      <form class="glass calc" id="job-calc" novalidate>
        <p class="calc-note">Example numbers &mdash; put in yours.</p>
        <div class="calc-grid">
${field('jc-crew', 'People on the job', '2')}
${field('jc-hours', 'Hours on site', '3')}
${field('jc-travel', 'Hours driving', '0.5', 'there and back')}
${field('jc-pay', 'Pay per person, an hour ($)', '25')}
${field('jc-materials', 'Materials and dump fees ($)', '20')}
${field('jc-overhead', 'Overhead (%)', '15', 'insurance, truck, fuel, gear')}
${field('jc-margin', 'Profit you want (% of the price)', '25')}
        </div>
        <output class="calc-out" id="jc-out" aria-live="polite"></output>
      </form>
      <div class="calc-side">
        <h2 class="h3">Know what every job kept</h2>
        <p class="sub">In CrewDocket your rates live in your price book, so quotes start priced &mdash; and Profit shows what each job kept after crew pay and expenses.</p>
        <div class="hero-cta left">
          <a class="btn btn-primary" href="${signup}">Start free ${ARROW}</a>
          <a class="btn btn-glass" href="/help/expenses-and-profit">How it works</a>
        </div>
      </div>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="faq-h">
    <div class="wrap qa">
      <div class="qa-side">
        <span class="kicker">Questions</span>
        <h2 class="h2 lit" id="faq-h">Pricing, briefly.</h2>
        <p class="sub">Need the tax on top? The <a href="/hst-gst-calculator">HST &amp; GST calculator</a> does every province.</p>
      </div>
      <div class="faq">
${JOB_FAQ.map(([q, a]) => `        <details>\n          <summary>${esc(q)}</summary>\n          <p>${esc(a)}</p>\n        </details>`).join('\n')}
      </div>
    </div>
  </section>

  <section class="final" aria-labelledby="final-h">
    <div>
      <h2 class="h2 lit" id="final-h">Price it once. Quote it every time.</h2>
      <p class="sub">Start a 30-day CrewDocket trial with a card. Then $49 CAD a month for your whole crew.</p>
      <div class="hero-cta">
        <a class="btn btn-white" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="/">See everything CrewDocket does</a>
      </div>
    </div>
  </section>
  <script src="/js/job-calc.js" defer></script>`;
}

// ── Free invoice maker ──────────────────────────────────────────────────────
// No sign-up, nothing leaves the browser (the site's CSP forbids it): fill it
// in, print or save it as a PDF. Business details are remembered on this
// device for next time. Every printed invoice carries one quiet CrewDocket line.
const INV_FAQ = [
  ['What has to be on an invoice in Canada?', 'Your business name, the date, the customer, what you did and what it cost. Once you’re registered for GST/HST, the CRA also expects your business number (BN) on it, and the tax shown — for bigger invoices, as its own line. The CRA has the full list for each invoice size.'],
  ['Which tax do I charge?', 'Generally the tax of the province where the work is done. Pick it in the form and the right tax goes on — HST, GST, or GST and QST shown separately for Quebec. Not registered yet? Choose “No tax”.'],
  ['Is my information saved anywhere?', 'Only on this device, so the form remembers your business next time. Nothing is sent to CrewDocket or anyone else — the page can’t send data.'],
  ['How do I send it?', 'Tap Save as PDF (or Print and choose “Save as PDF”), then attach it to a text or email. In CrewDocket the invoice is a link your customer opens on their phone, with your e-transfer details and a pay-by-card button, and it marks itself paid.']
];
const invFaqLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: INV_FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) };

function invMain(signup) {
  const options = ['<option value="">No tax (not registered)</option>'].concat(codes.map((c) =>
    `<option value="${c}"${c === 'ON' ? ' selected' : ''} data-parts="${esc(JSON.stringify(partsFor(c)))}">${esc(TAX[c].name)} — ${esc(TAX[c].label)} ${pct(TAX[c].rate)}</option>`)).join('\n            ');
  const f = (id, label, ph = '', type = 'text', extra = '') => `<div class="calc-field"><label for="${id}">${label}</label><input id="${id}" name="${id}" type="${type}" placeholder="${esc(ph)}" autocomplete="off"${extra}></div>`;
  return `  <section class="hero trade-hero help-hero no-print" aria-labelledby="hero-h">
    <div class="wrap">
      <span class="eyebrow"><b>Free tool</b><span class="long">For contractors and crews across Canada</span></span>
      <h1 id="hero-h" class="lit">Free invoice maker</h1>
      <p class="lede">A clean invoice with the right HST, GST or QST, ready to print or save as a PDF. No sign-up, nothing to install, and nothing you type leaves this device.</p>
    </div>
  </section>

  <section class="section tight-top" aria-label="Invoice maker">
    <div class="wrap inv-wrap">
      <form class="glass calc inv-form no-print" id="inv-form" novalidate>
        <h2 class="h3">From</h2>
        <div class="calc-grid">
          ${f('iv-biz', 'Your business name', 'Riverside Window Care')}
          ${f('iv-bphone', 'Phone', '(705) 555-0100', 'tel')}
          ${f('iv-bemail', 'Email', 'you@example.com', 'email')}
          ${f('iv-baddr', 'Address (optional)', '12 Main St, Collingwood ON')}
          ${f('iv-bn', 'GST/HST number (if registered)', '123456789 RT0001')}
        </div>
        <h2 class="h3">Bill to</h2>
        <div class="calc-grid">
          ${f('iv-cname', 'Customer', 'Marguerite Han')}
          ${f('iv-caddr', 'Address', '7 Quarry Lane, Fairhaven ON')}
          ${f('iv-cemail', 'Email (optional)', '', 'email')}
        </div>
        <h2 class="h3">Invoice</h2>
        <div class="calc-grid">
          ${f('iv-num', 'Invoice number', '1001')}
          ${f('iv-date', 'Date', '', 'date')}
          <div class="calc-field"><label for="iv-due">Payment due</label><select id="iv-due" name="iv-due"><option value="0">On receipt</option><option value="7">In 7 days</option><option value="15" selected>In 15 days</option><option value="30">In 30 days</option></select></div>
          <div class="calc-field"><label for="iv-prov">Tax</label><select id="iv-prov" name="iv-prov">
            ${options}
          </select></div>
        </div>
        <h2 class="h3">Work done</h2>
        <div id="iv-lines" class="inv-lines"></div>
        <button class="btn btn-glass btn-sm" type="button" id="iv-add">+ Add a line</button>
        <div class="calc-field"><label for="iv-notes">How to pay you</label><textarea id="iv-notes" name="iv-notes" rows="3" placeholder="E-transfer to you@example.com, or cheque to Riverside Window Care. Thank you!"></textarea></div>
        <div class="hero-cta left">
          <button class="btn btn-primary" type="button" id="iv-print">Save as PDF / Print</button>
          <button class="btn btn-glass" type="button" id="iv-next">Start the next invoice</button>
        </div>
      </form>

      <div class="inv-paper-wrap">
        <article class="inv-paper" id="inv-paper" aria-label="Invoice preview" aria-live="polite"></article>
        <div class="calc-side no-print">
          <h2 class="h3">Rather it sent itself, and told you who paid?</h2>
          <p class="sub">In CrewDocket an invoice is one tap from the finished job, goes to the customer as a link with your e-transfer details and a pay-by-card button, chases itself when it's late, and marks itself paid.</p>
          <div class="hero-cta left">
            <a class="btn btn-primary" href="${signup}">Start free ${ARROW}</a>
            <a class="btn btn-glass" href="/hst-gst-calculator">HST &amp; GST calculator</a>
          </div>
        </div>
      </div>
    </div>
  </section>

  <section class="section tight-top no-print" aria-labelledby="faq-h">
    <div class="wrap qa">
      <div class="qa-side">
        <span class="kicker">Questions</span>
        <h2 class="h2 lit" id="faq-h">Invoices, briefly.</h2>
      </div>
      <div class="faq">
${INV_FAQ.map(([q, a]) => `        <details>\n          <summary>${esc(q)}</summary>\n          <p>${esc(a)}</p>\n        </details>`).join('\n')}
      </div>
    </div>
  </section>

  <section class="final no-print" aria-labelledby="final-h">
    <div>
      <h2 class="h2 lit" id="final-h">Every invoice, one tap from the job.</h2>
      <p class="sub">Start a 30-day CrewDocket trial with a card. Then $49 CAD a month for your whole crew.</p>
      <div class="hero-cta">
        <a class="btn btn-white" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="/">See everything CrewDocket does</a>
      </div>
    </div>
  </section>
  <style>
    .inv-wrap { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 32px; align-items: start; }
    @media (max-width: 900px) { .inv-wrap { grid-template-columns: 1fr; } }
    .inv-form .h3 { margin: 18px 0 8px; }
    .inv-form .h3:first-child { margin-top: 0; }
    .inv-form textarea { min-height: 96px; padding: 12px 16px; font-size: 16px; line-height: 1.4; resize: vertical; }
    .inv-form input[type="text"], .inv-form input[type="tel"], .inv-form input[type="email"] { font-size: 17px; }
    .inv-form input[type="date"] { color-scheme: dark; }
    .inv-line input { min-height: 46px !important; font-size: 16px !important; }
    .inv-lines { display: grid; gap: 8px; margin-bottom: 10px; }
    .inv-line { display: grid; grid-template-columns: minmax(0, 1fr) 64px 96px 36px; gap: 6px; }
    .inv-line input { min-width: 0; }
    .inv-line .x { background: none; border: 0; color: inherit; opacity: .6; cursor: pointer; font-size: 18px; }
    .inv-paper-wrap { position: sticky; top: 90px; display: grid; gap: 24px; }
    .inv-paper { background: #fff; color: #111; border-radius: 10px; padding: 36px 34px; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 20px 60px rgba(0,0,0,.35); }
    .inv-paper h3 { margin: 0; font-size: 22px; letter-spacing: -.01em; }
    .inv-paper .muted { color: #666; }
    .inv-paper .top { display: flex; justify-content: space-between; gap: 16px; margin-bottom: 26px; }
    .inv-paper .title { font-size: 28px; font-weight: 700; letter-spacing: .04em; color: #1d4ed8; text-align: right; }
    .inv-paper table { width: 100%; border-collapse: collapse; margin: 18px 0; }
    .inv-paper th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: #666; border-bottom: 1px solid #ddd; padding: 6px 4px; }
    .inv-paper td { border-bottom: 1px solid #eee; padding: 8px 4px; vertical-align: top; }
    .inv-paper .num { text-align: right; white-space: nowrap; }
    .inv-paper .totals { margin-left: auto; width: 60%; }
    .inv-paper .totals div { display: flex; justify-content: space-between; padding: 4px 0; }
    .inv-paper .totals .grand { border-top: 2px solid #111; margin-top: 4px; padding-top: 8px; font-weight: 700; font-size: 17px; }
    .inv-paper .notes { margin-top: 22px; white-space: pre-wrap; }
    .inv-paper .made { margin-top: 30px; font-size: 11px; color: #6b6b6b; text-align: center; }
    @media print {
      body { background: #fff !important; }
      body * { visibility: hidden; }
      #inv-paper, #inv-paper * { visibility: visible; }
      #inv-paper { position: absolute; left: 0; top: 0; width: 100%; box-shadow: none; border-radius: 0; padding: 0; }
      @page { margin: 16mm; }
    }
  </style>
  <script src="/js/invoice-maker.js" defer></script>`;
}

function quoteTemplateMain(signup) {
  return `  <section class="hero trade-hero help-hero" aria-labelledby="quote-title">
    <div class="wrap">
      <span class="eyebrow"><b>Free template</b><span class="long">For window cleaning businesses</span></span>
      <h1 class="lit" id="quote-title">Window cleaning quote template</h1>
      <p class="lede">Copy a quote you can send from your phone. List the glass, screens and tracks you’re including so the customer can approve the same work you priced.</p>
      <div class="hero-cta"><a class="btn btn-primary" href="/window-cleaning-quote-template.txt" download>Download the free template ${ARROW}</a></div>
    </div>
  </section>
  <section class="section tight-top" aria-labelledby="scope-title">
    <div class="wrap">
      <h2 class="h2 lit" id="scope-title">What to put in the quote</h2>
      <div class="bento trade-points">
        <article class="glass"><h3>Count the work</h3><p>List exterior and interior glass separately. Say whether you counted windows, panes or both. Price screens, tracks and any stain removal separately.</p></article>
        <article class="glass"><h3>Spell out access</h3><p>Note storeys, skylights, locked gates and any areas you haven’t inspected. Say what changes the price before the crew arrives.</p></article>
        <article class="glass"><h3>Make it easy to accept</h3><p>Include the total, any applicable tax, the date the quote expires and how to accept it. Label optional extras and tentative dates clearly.</p></article>
      </div>
      <div class="hero-cta left"><a class="btn btn-glass" href="/job-price-calculator">Calculate a price from your costs</a><a class="btn btn-glass" href="/window-cleaning-prices-ontario">See Ontario pricing examples</a></div>
    </div>
  </section>
  <section class="final" aria-labelledby="use-price-book">
    <div>
      <h2 class="h2 lit" id="use-price-book">Send the next quote from your price book</h2>
      <p class="sub">CrewDocket can prepare a draft from a customer screenshot. Review the scope, rates and tax before you send it. Your whole crew is included for $49 CAD a month after a 30-day trial with a card.</p>
      <div class="hero-cta"><a class="btn btn-white" href="${signup}">Start a trial ${ARROW}</a><a class="btn btn-glass" href="https://crewdocket-demo.web.app/">Try the sample business</a></div>
    </div>
  </section>`;
}

export const TOOL_PAGES = [
  { slug: 'window-cleaning-quote-template', ref: 'site-tool-window-quote',
    title: 'Free window cleaning quote template for contractors | CrewDocket',
    desc: 'Download a free window cleaning quote template with space for panes, screens, tracks, access, optional extras and the approval instructions.',
    main: quoteTemplateMain },
  { slug: 'free-invoice-maker', ref: 'site-tool-invoice',
    title: 'Free invoice maker for Canadian contractors | CrewDocket',
    desc: 'Make a professional invoice with the right HST, GST or QST for any province, then print it or save it as a PDF. Free, no sign-up, nothing leaves your device. For window cleaners, landscapers, pressure washers and every crew.',
    main: invMain, ld: [invFaqLd] },
  { slug: 'job-price-calculator', ref: 'site-tool-price',
    title: 'Job price calculator for contractors | CrewDocket',
    desc: 'Work out what a job costs you — crew time, travel, materials, overhead — and what to quote for the margin you want. Free, for window cleaners, landscapers, pressure washers and every crew that works outside.',
    main: jobMain, ld: [jobFaqLd] },
  { slug: 'hst-gst-calculator', ref: 'site-tool-tax',
    title: 'HST & GST calculator for contractors | CrewDocket',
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
