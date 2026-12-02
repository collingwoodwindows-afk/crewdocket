#!/usr/bin/env node
// Price guides: "what to charge for <trade> in Ontario". Market ranges come
// from named, linked public sources (dated on the page); nothing invented.
// Each guide ends at the job price calculator and the price book in the app.
//   node site/scripts/build-guides.mjs     then stamp.mjs and check.mjs
import { writeFileSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shell, ARROW, CHECK } from './build-pages.mjs';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const AS_OF = 'November 2026';

const GUIDES = [
  {
    slug: 'window-cleaning-prices-ontario', ref: 'site-guide-price-windows', trade: 'window-cleaning-software',
    name: 'window cleaning', short: 'Window cleaning',
    title: 'Window cleaning prices in Ontario (2026) | CrewDocket',
    desc: 'Window cleaning prices in Ontario for 2026: what homeowners pay for exterior, interior and exterior, and per window, from public price guides — and how to set your own price.',
    lede: 'What homeowners in Ontario pay for window cleaning in 2026, from the public price guides they read before they call you — and how to turn that into a price that pays your crew.',
    rows: [
      ['Small house, exterior only (up to about 10 windows)', '$100 – $200', 'HomeStars'],
      ['Average detached house, exterior only', '$150 – $300', 'HomeStars'],
      ['Average detached house, inside and out', '$250 – $500', 'HomeStars'],
      ['Two-storey Toronto home under 2,500 sq ft', '$170 – $245', 'Jiffy'],
      ['Per window, Ontario', '$5 – $10', 'Jiffy']
    ],
    sources: [
      ['HomeStars — Window Cleaning Cost in Canada: 2026 Guide', 'https://www.homestars.com/cleaning/price-guides/window-cleaning-cost'],
      ['Jiffy — How Much Does Window Cleaning Cost in Toronto, Ontario?', 'https://jiffyondemand.com/learn-more/window-cleaning-cost-in-toronto-ontario']
    ],
    drivers: [
      ['Window count and size', 'Most crews price per window or per pane once a house is past a minimum; French panes and large picture windows take longer.'],
      ['Height and access', 'Second- and third-storey glass, skylights and anything over a roof means ladders, a water-fed pole or both.'],
      ['Inside and out', 'Interior work roughly doubles the time on site: moving furniture, drop sheets, screens and sills.'],
      ['Screens, tracks and hard water', 'Add-ons customers will pay for if you list them; hard-water staining often needs its own line.'],
      ['Recurring visits', 'Spring and fall regulars usually get a lower per-visit price, which you earn back in a fuller calendar.']
    ]
  },
  {
    slug: 'eavestrough-cleaning-prices-ontario', ref: 'site-guide-price-gutters', trade: 'gutter-cleaning-software',
    name: 'eavestrough cleaning', short: 'Eavestrough cleaning',
    title: 'Eavestrough cleaning prices in Ontario (2026) | CrewDocket',
    desc: 'Eavestrough and gutter cleaning prices in Ontario for 2026: what a typical house pays, what pushes it up, and how to set your own price.',
    lede: 'What an eavestrough cleaning costs an Ontario homeowner in 2026, from the public price guides — and how to price yours so the ladder work pays.',
    rows: [
      ['Full house, Ontario (low – high)', '$150 – $400', 'Niagara Stands Out'],
      ['Full house, Ontario average', '$250', 'Niagara Stands Out'],
      ['Typical detached home, Toronto', '$150 – $400', 'RenoHouse'],
      ['Residential, Canada (and up)', '$150 – $550+', 'HomeStars']
    ],
    sources: [
      ['Niagara Stands Out — Eavestrough & Gutters cost in Ontario (Feb 2026)', 'https://niagarastandsout.ca/directory/cost-guides/gutters'],
      ['RenoHouse — Eavestrough Cleaning Toronto 2026', 'https://renohouse.ca/blog/eavestrough-cleaning-toronto-cost'],
      ['HomeStars — Eavestrough Cleaning Prices', 'https://www.homestars.com/roofing/price-guides/eavestrough-cleaning-cost']
    ],
    drivers: [
      ['Storeys and roof pitch', 'Two-storey and steep roofs mean longer ladders, tie-offs and slower work.'],
      ['Linear feet', 'Many crews price by the foot of trough once past a minimum charge.'],
      ['How full they are', 'A first clean after years of neglect, or under big maples in fall, can take twice as long.'],
      ['Downspouts and flushing', 'Clearing and flushing downspouts is worth its own line on the quote.'],
      ['Guards', 'Removing and refitting gutter guards adds real time; price it in, or quote guards as an upsell.']
    ]
  },
  {
    slug: 'pressure-washing-prices-ontario', ref: 'site-guide-price-pressure', trade: 'pressure-washing-software',
    name: 'pressure washing', short: 'Pressure washing',
    title: 'Pressure washing prices in Ontario (2026) | CrewDocket',
    desc: 'Pressure washing prices in Ontario for 2026: driveways, decks and siding, per job and per square foot, from public price guides — and how to set your own price.',
    lede: 'What Ontario homeowners pay for pressure washing in 2026, surface by surface, from the public price guides — and how to price yours by the job or by the square foot.',
    rows: [
      ['Single-car driveway, Toronto', '$100 – $200', 'RenoHouse'],
      ['Double-car driveway, Toronto', '$150 – $300', 'RenoHouse'],
      ['Deck up to 300 sq ft, Toronto', '$150 – $300', 'RenoHouse'],
      ['House siding, bungalow / two-storey, Toronto', '$200 – $350 / $300 – $500', 'RenoHouse'],
      ['Per job, Canada', '$150 – $600+', 'HomeStars'],
      ['Per square foot, Canada', '$0.15 – $0.75', 'HomeStars']
    ],
    sources: [
      ['RenoHouse — Pressure Washing Guide Toronto (April 2026)', 'https://renohouse.ca/blog/pressure-washing-guide-toronto'],
      ['HomeStars — Pressure Washing Costs', 'https://www.homestars.com/gardening-outdoors/price-guides/pressure-washing-cost']
    ],
    drivers: [
      ['Surface', 'Concrete takes pressure; wood, composite and siding need low pressure or soft washing, which is slower.'],
      ['Square footage', 'Big flat areas go fast, so the per-foot price drops as the job grows; set a minimum charge.'],
      ['Stains and sealing', 'Oil, rust and efflorescence treatments, and sealing after, are separate lines.'],
      ['Water and access', 'No outdoor tap, long hose runs or tight backyards add time.'],
      ['Bundles', 'Driveway, walkway and deck together book better than three separate quotes.']
    ]
  },
  {
    slug: 'snow-removal-prices-ontario', ref: 'site-guide-price-snow', trade: 'snow-removal-software',
    name: 'snow removal', short: 'Snow removal',
    title: 'Snow removal prices in Ontario (2026) | Seasonal contract vs per visit | CrewDocket',
    desc: 'Snow removal prices in Ontario for 2026: seasonal contracts, per-visit plowing, salting and roofs, from public price guides, and how to price your own routes.',
    lede: 'What Ontario homeowners pay for snow removal in 2026, seasonal contract or per push, from the public price guides they read before they sign. Then how to price your routes so a big winter still pays.',
    rows: [
      ['Residential seasonal contract, Ontario', '$400 – $1,200 (avg $700)', 'Niagara Stands Out'],
      ['Seasonal contract, single-car driveway', '$600 – $800', 'Lambton Lawn'],
      ['Seasonal contract, double driveway', '$700 – $1,200', 'Lambton Lawn'],
      ['Driveway, per visit', '$30 – $90', 'HomeStars'],
      ['Long or large driveway, per visit', '$85 – $175+', 'HomeStars'],
      ['Salting, per application', '$50 – $200', 'Niagara Stands Out'],
      ['Roof snow removal, per visit', '$300 – $1,200', 'Niagara Stands Out']
    ],
    sources: [
      ['Niagara Stands Out — How Much Does Snow Removal Cost in Ontario? (Feb 2026)', 'https://niagarastandsout.ca/directory/cost-guides/snow-removal'],
      ['Lambton Lawn — Residential Snow Removal Cost Per Season in Ontario', 'https://lambtonlawn.com/blog/?p=1371'],
      ['HomeStars — Snow Removal Costs for Driveways and Roofs', 'https://www.homestars.com/gardening-outdoors/price-guides/snow-removal-cost']
    ],
    drivers: [
      ['Seasonal or per push', 'A seasonal price smooths your cash and fills a route, but a heavy winter eats the margin. Many crews cap visits or add a surcharge past a set total snowfall.'],
      ['Trigger depth', 'Whether you come out at 2 cm, 5 cm or 8 cm changes your visit count more than anything else. Put it on the contract.'],
      ['Driveway size and shape', 'Single, double, long rural lanes and steep grades all take different time and equipment.'],
      ['Walkways, steps and salt', 'Hand shovelling and salting are slow. Price them as their own lines, not as free extras.'],
      ['Route density', 'Ten driveways on one street beat ten across town. Neighbour discounts can pay for themselves in drive time.']
    ]
  },
  {
    slug: 'lawn-mowing-prices-ontario', ref: 'site-guide-price-lawn', trade: 'lawn-care-software',
    name: 'lawn mowing', short: 'Lawn mowing',
    title: 'Lawn mowing prices in Ontario (2026) | Per cut, weekly and seasonal | CrewDocket',
    desc: 'Lawn mowing prices in Ontario for 2026: per cut, weekly vs bi-weekly, by lawn size and by season, from public price guides, and how to price your own route.',
    lede: 'What Ontario homeowners pay to have their lawn cut in 2026, per visit, by lawn size and by the season, from the public price guides. Then how to price a route that still pays when the grass is growing fast in June.',
    rows: [
      ['Standard mow, Ontario, per visit', '$50 – $100', 'Green Building Canada'],
      ['Weekly service, per visit', '$25 – $55', 'Green Building Canada, HomeStars'],
      ['Bi-weekly service, per visit', '$40 – $80', 'Green Building Canada'],
      ['One-time cut', '$65 – $100+', 'Green Building Canada'],
      ['Lawn up to 1,000 sq ft, per visit', '$25 – $50', 'Green Building Canada'],
      ['Lawn 3,000 – 5,000 sq ft, per visit', '$70 – $100', 'Green Building Canada'],
      ['Seasonal basic maintenance, Ontario', '$1,100 – $2,000', 'Green Building Canada'],
      ['Hourly, Ontario', '$50 – $150+', 'Green Building Canada']
    ],
    sources: [
      ['Green Building Canada — Average Lawn Cutting Cost in Canada (2026)', 'https://greenbuildingcanada.ca/average-lawn-cutting-cost-in-canada/'],
      ['HomeStars — Lawn Mowing Cost', 'https://www.homestars.com/gardening-outdoors/price-guides/lawn-mowing-cost']
    ],
    drivers: [
      ['Weekly or bi-weekly', 'Bi-weekly grass is taller and slower to cut, so it costs more per visit. Price the second week in, or steer customers to weekly.'],
      ['Lawn size', 'Most crews set a minimum per stop, then step up by square footage or by how long the lot takes.'],
      ['Trimming, edging and blowing', 'Say whether they are included. Edging along long driveways and beds adds real minutes.'],
      ['Seasonal contracts', 'A season price spreads the spring rush and the August slowdown into one number, and locks in your route.'],
      ['Route density', 'Stops on the same street cut drive time; a neighbour price can still raise what you make per hour.']
    ]
  }
];

function main(g) {
  return (signup) => `  <section class="hero trade-hero help-hero" aria-labelledby="hero-h">
    <div class="wrap">
      <span class="eyebrow"><b>Price guide</b><span class="long">Ontario · ${AS_OF}</span></span>
      <h1 id="hero-h" class="lit">What to charge for ${esc(g.name)} in Ontario.</h1>
      <p class="lede">${esc(g.lede)}</p>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="range-h">
    <div class="wrap">
      <span class="kicker">The market</span>
      <h2 class="h2 lit" id="range-h">What homeowners are told to expect.</h2>
      <div class="rates-wrap">
        <table class="rates">
          <thead><tr><th>Job</th><th class="num">Typical price</th><th>Source</th></tr></thead>
          <tbody>
${g.rows.map(([a, b, c]) => `          <tr><td>${esc(a)}</td><td class="num">${esc(b)}</td><td>${esc(c)}</td></tr>`).join('\n')}
          </tbody>
        </table>
      </div>
      <p class="sub small-note">Ranges as published by each source, in Canadian dollars, before tax, as of ${AS_OF}. They are what customers read before they call, not a rule: your costs, your area and your work set your price. Sources: ${g.sources.map(([t, u]) => `<a href="${u}" rel="nofollow noopener" target="_blank">${esc(t)}</a>`).join('; ')}.</p>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="drivers-h">
    <div class="wrap">
      <span class="kicker">What moves the price</span>
      <h2 class="h2 lit" id="drivers-h">Price the job, not the house.</h2>
      <div class="bento trade-points">
${g.drivers.map(([h, p]) => `        <article class="glass"><h3>${esc(h)}</h3><p>${esc(p)}</p></article>`).join('\n')}
      </div>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="own-h">
    <div class="wrap two-lists">
      <div>
        <span class="kicker">Your price</span>
        <h2 class="h3" id="own-h">Start from your costs, then check the market</h2>
        <ul class="checks">
          <li>${CHECK}<span><b>Crew time and the drive,</b> at what you pay per hour.</span></li>
          <li>${CHECK}<span><b>Materials and overhead</b> &mdash; insurance, the truck, fuel, gear.</span></li>
          <li>${CHECK}<span><b>The margin you want,</b> as a share of the price.</span></li>
          <li>${CHECK}<span><b>Then compare</b> with the ranges above. Under them, you&rsquo;re leaving money; well over, list what makes yours worth it.</span></li>
        </ul>
        <div class="hero-cta left"><a class="btn btn-glass" href="/job-price-calculator">Job price calculator ${ARROW}</a>${g.trade === 'window-cleaning-software' ? ' <a class="btn btn-glass" href="/window-cleaning-quote-template">Free window cleaning quote template</a>' : ''}</div>
      </div>
      <div>
        <span class="kicker">In CrewDocket</span>
        <h2 class="h3">Set it once, quote it in seconds</h2>
        <ul class="checks">
          <li>${CHECK}<span><b>Your price book</b> starts with ${esc(g.name)} services already listed &mdash; put in your rates.</span></li>
          <li>${CHECK}<span><b>Good, Better, Best</b> quotes customers accept from their phone.</span></li>
          <li>${CHECK}<span><b>Profit per job</b> after crew pay and expenses, so you see which prices work.</span></li>
        </ul>
        <div class="hero-cta left"><a class="btn btn-primary" href="${signup}">Start free ${ARROW}</a> <a class="btn btn-glass" href="/${g.trade}">CrewDocket for ${esc(g.name)}</a></div>
      </div>
    </div>
  </section>

  <section class="final" aria-labelledby="final-h">
    <div>
      <h2 class="h2 lit" id="final-h">Quote it right, every time.</h2>
      <p class="sub">30-day trial with a card. Then $49 CAD a month for your whole crew. Built in Canada.</p>
      <div class="hero-cta">
        <a class="btn btn-white" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="/free-invoice-maker">Free invoice maker</a>
      </div>
    </div>
  </section>`;
}

export const GUIDE_PAGES = GUIDES.map((g) => ({
  slug: g.slug, ref: g.ref, title: g.title, desc: g.desc, main: main(g),
  ld: [{ '@context': 'https://schema.org', '@type': 'Article', headline: g.title.replace(/ \| CrewDocket$/, ''), dateModified: '2026-11-30', author: { '@type': 'Organization', name: 'CrewDocket' } }]
}));

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  for (const p of GUIDE_PAGES) writeFileSync(join(SITE, p.slug + '.html'), shell(p));
  const smPath = join(SITE, 'sitemap.xml');
  let sm = readFileSync(smPath, 'utf8');
  for (const p of GUIDE_PAGES) {
    if (!sm.includes(`<loc>https://crewdocket.com/${p.slug}</loc>`)) sm = sm.replace('</urlset>', `  <url><loc>https://crewdocket.com/${p.slug}</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>\n</urlset>`);
  }
  writeFileSync(smPath, sm);
  console.log('wrote', GUIDE_PAGES.map((p) => p.slug + '.html').join(', '));
}
