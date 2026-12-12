#!/usr/bin/env node
// One page per trade on crewdocket.com (/window-cleaning-software …), built
// from the app's own starter price lists (functions/lib/trade-packs.json), so
// "your price list on day one" is exactly what signup gives that trade.
//   node site/scripts/build-trades.mjs     then stamp.mjs and check.mjs
// The per-trade words below are the only hand-written part; every claim in
// them is something the app does today.
import { readFileSync, writeFileSync } from 'node:fs';
const clipDesc = (d, n = 155) => { const t = String(d); if (t.length <= n) return t; const c = t.slice(0, n - 1); return c.slice(0, c.lastIndexOf(' ')).replace(/[,;:—–-]\s*$/, '') + '…'; };
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKS = JSON.parse(readFileSync(join(SITE, '..', 'functions', 'lib', 'trade-packs.json'), 'utf8')).trades;

export const TRADES = [
  { key: 'window-cleaning', slug: 'window-cleaning-software', name: 'Window cleaning', search: 'window cleaning software',
    h1: 'Window cleaning software that quotes by the pane.',
    lede: 'Quote interior, exterior or both by the window, add screens and tracks, and keep your regulars coming back every spring and fall — from the truck or the kitchen table.',
    points: [
      ['Packages your customers pick from', 'Exterior only, inside and out, or the full service with tracks and screens — Good, Better, Best on one quote, with extras they tick themselves.'],
      ['Regulars who come back on time', 'Put a client on a plan and they show up on your dashboard when they’re due. You decide when to book them; nothing books itself.'],
      ['Rain on the calendar', 'The forecast sits on every day, so you see the wet Thursday before you’ve booked three houses on it.'],
      ['Crew paid fairly', 'A share of each job or an hourly rate, per person. Their pay adds up as jobs are marked done.']
    ],
    faq: [
      ['Can I price per window and per screen?', 'Yes. Your starting price list already has per-window, per-screen and per-track services; set your rates once and they fill in on every quote.'],
      ['Does it handle eavestroughs and pressure washing too?', 'Yes — most window crews sell both, so they’re in the starting list for window cleaning. Add or remove services any time.']
    ] },
  { key: 'pressure-washing', slug: 'pressure-washing-software', name: 'Pressure washing', search: 'pressure washing software',
    h1: 'Pressure washing software that prices by the square foot.',
    lede: 'Driveways, decks, house washes and roofs by the square foot, sealing as an add-on, and a quote your customer accepts from their phone.',
    points: [
      ['Square-foot and linear-foot pricing', 'Set a rate per square foot for flatwork and soft washes, per foot for fences — the quote does the arithmetic.'],
      ['Sealing and staining as extras', 'Offer them as optional add-ons on the same quote. The total updates as your customer ticks them.'],
      ['Know when they’re reading it', 'You get an alert the first time they open your quote, and another when they say yes.'],
      ['Invoice from the finished job', 'Mark it done and the invoice is written, with your province’s tax on it.']
    ],
    faq: [
      ['Can I quote a house wash and a driveway on one quote?', 'Yes — one quote, as many lines as the job needs, or packages with optional extras.'],
      ['Does it show the weather?', 'Yes. Every day on the calendar carries the forecast, with a heads-up when rain is likely.']
    ] },
  { key: 'gutters', slug: 'gutter-cleaning-software', name: 'Gutters & eavestroughs', search: 'gutter cleaning software',
    h1: 'Gutter cleaning software for the fall rush.',
    lede: 'Per-foot or flat-rate cleanings, guards and repairs, and a list of every customer who’s due — so the fall rush books itself into your week, not your inbox.',
    points: [
      ['Per-foot or flat rate', 'Price cleanings by the linear foot or a flat rate for a standard home. Guards, rehangs and downspouts are already in the list.'],
      ['Every customer who’s due', 'Put regulars on a spring or fall plan; they come up on your dashboard when it’s time.'],
      ['Request form for your website', 'A link for your site or Facebook page. Every request lands as a lead with what they need.'],
      ['Before-and-after photos', 'Saved on the job from your phone, with location data stripped out before they’re stored.']
    ],
    faq: [
      ['Is it “eavestrough” or “gutter” on my quotes?', 'Whatever you call it. Your service names are yours to edit; the starting list just gets you going.'],
      ['Can customers book through a form?', 'They can ask for a quote through your request form; you send the price and book them.']
    ] },
  { key: 'landscaping', slug: 'lawn-care-software', name: 'Lawn care & landscaping', search: 'lawn care software',
    h1: 'Lawn care software for weekly routes and seasonal contracts.',
    lede: 'Weekly mows on a standing plan, seasonal contracts, cleanups by the hour — and a crew that sees their day and their pay on their own phone.',
    points: [
      ['Weekly and bi-weekly plans', 'A client on a plan comes up when they’re due. Booking the next visit is one tap.'],
      ['Seasonal contracts', 'Per-season pricing sits next to per-visit and hourly work in the same price list.'],
      ['Your crew’s day on their phone', 'Each person signs in on their own phone and sees where to be, what the job is, and what they’ve earned.'],
      ['Profit by week', 'What came in, what the crew earned, what you spent on fuel, mulch and dump fees, and what’s left — week by week and job by job.']
    ],
    faq: [
      ['Can I run a mowing route every week?', 'Yes. Put each client on a plan; they come up on the day they’re due and you book them in a tap. Nothing books itself without you.'],
      ['Does it work for landscaping jobs too?', 'Yes — hourly cleanups, mulch by the yard, aeration, hedges and bed maintenance are in the starting list.']
    ] },
  { key: 'snow-removal', slug: 'snow-removal-software', name: 'Snow removal', search: 'snow removal software',
    h1: 'Snow removal software for season contracts and storm days.',
    lede: 'Residential season contracts, per-visit clears, salting and commercial lots by the hour — with every visit recorded so the invoice writes itself.',
    points: [
      ['Season or per visit', 'Season contracts, per-visit driveways and walkways, salting, and commercial plowing by the hour — all in your starting list.'],
      ['Every visit on the record', 'Each clear is a job with a time stamp, so a per-visit invoice has the visits behind it.'],
      ['Weather on every day', 'The forecast is on the calendar, so you see the storm coming.'],
      ['Crew pay by the hour', 'Pay each person a share or an hourly rate; it adds up as jobs are marked done.']
    ],
    faq: [
      ['Can I bill per visit?', 'Yes. Each visit is a job; mark it done and the invoice is written with your province’s tax.'],
      ['Can I sell season contracts?', 'Yes — residential and commercial season contracts are in the starting price list for snow removal.']
    ] },
  { key: 'holiday-lighting', slug: 'holiday-lighting-software', name: 'Holiday lighting', search: 'Christmas light installation software',
    h1: 'Christmas light installation software, from quote to takedown.',
    lede: 'Quote rooflines by the foot, lights supplied or install only, wreaths and trees by the piece — then takedown and storage when the season ends.',
    points: [
      ['Price by the foot', 'Roofline install and supplied lights per linear foot; trees, wreaths and shrubs per piece.'],
      ['Takedown and storage', 'Takedown and off-season storage are already services in the list — book the takedown when you book the install.'],
      ['Quotes they accept from their phone', 'Your customer picks a package, ticks extras and accepts. You get an alert when they do.'],
      ['Photos of every install', 'Before-and-after photos saved on the job, from your phone.']
    ],
    faq: [
      ['Can I offer lights supplied or install-only?', 'Yes — both are in the starting list, priced separately, so one quote can offer either.'],
      ['Can I book the takedown at the same time?', 'Yes. Book a second job for the takedown date on the same client.']
    ] },
  { key: 'painting', slug: 'painting-contractor-software', name: 'Painting', search: 'painting contractor software',
    h1: 'Painting contractor software that quotes rooms, feet and trim.',
    lede: 'Price by the room, the square foot or the linear foot, take a deposit on the quote, and invoice the balance when the job’s done.',
    points: [
      ['Room, square foot or linear foot', 'Interior rooms, walls and ceilings by the foot, trim and doors by the piece, exterior siding and fascia — all in your starting list.'],
      ['Deposits on quotes', 'Ask for a deposit on the quote; the balance is what’s left on the invoice.'],
      ['Packages for bigger jobs', 'Offer good, better and best finishes on one quote, with extras your customer ticks.'],
      ['Every job in one place', 'Address, notes, photos and who’s on it, with one tap to call, text or get directions.']
    ],
    faq: [
      ['Can I take a deposit?', 'Yes — set a deposit percentage on the quote. Card payments aren’t live yet; customers pay by e-transfer, cash or cheque.'],
      ['Does it do exterior work too?', 'Yes. Exterior siding, trim, soffit and fascia, and deck and fence staining are in the starting list.']
    ] },
  { key: 'pools', slug: 'pool-service-software', name: 'Pools & spas', search: 'pool service software',
    h1: 'Pool service software for weekly routes, openings and closings.',
    lede: 'Weekly service visits on a plan, monthly plans, openings and closings each season — and chemicals on the visit where they belong.',
    points: [
      ['Weekly visits on a plan', 'Put each pool on a weekly or monthly plan; it comes up when it’s due and booking is one tap.'],
      ['Openings and closings', 'Flat-rate openings, closings and green-pool recoveries are already in your price list.'],
      ['Your crew on their own phones', 'Each tech sees the day’s stops in order and marks each one done.'],
      ['Invoices that get paid', 'Every invoice says whether it’s been sent, opened or paid, and a chase list keeps the reminders written.']
    ],
    faq: [
      ['Can I bill monthly service plans?', 'Yes — monthly plans are a service in the starting list, next to per-visit service.'],
      ['Can I add chemicals to a visit?', 'Yes. Chemicals are their own line, so you can add them to any visit’s invoice.']
    ] },
  { key: 'property-maintenance', slug: 'property-maintenance-software', name: 'Property maintenance', search: 'property maintenance software',
    h1: 'Property maintenance software for site contracts and service calls.',
    lede: 'Monthly site contracts, scheduled visits, handyman hours and seasonal work — every property, every visit and every invoice in one place.',
    points: [
      ['Contracts and visits', 'Monthly and seasonal contracts sit next to scheduled visits and hourly handyman work.'],
      ['Recurring visits', 'Put each site on a plan; visits come up when they’re due.'],
      ['Notes on every property', 'Gate codes, keys, pets and photos stay on the record, so whoever shows up next has seen it.'],
      ['Crew and their pay', 'Each person signs in on their own phone; pay adds up as jobs are marked done.']
    ],
    faq: [
      ['Can I keep notes for each site?', 'Yes — access notes, pets and property photos live on the client’s record for the whole crew to see.'],
      ['Does it handle snow and grounds too?', 'Yes. Snow clearing, salting and grounds upkeep are in the starting list for property maintenance.']
    ] }
];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const prose = (s) => esc(s).replace(/’/g, '&rsquo;').replace(/—/g, '&mdash;').replace(/“/g, '&ldquo;').replace(/”/g, '&rdquo;');

// The hero phone: the trade's own quote, from an invented business in that
// trade (seed-trades.cjs in the shots kit writes them; window cleaning uses the
// home page's quote). Two alerts flank it — what the owner's phone showed.
const SCENES = {
  'window-cleaning':      { shot: 'quote-phone', num: 1006, client: 'Marguerite Han', total: '$689.30', pkg: 'Better package', req: 'Interior + exterior windows' },
  'pressure-washing':     { shot: 'trade-pressure-washing', num: 1042, client: 'Owen Pratt', total: '$452.00', pkg: 'Better package', req: 'House wash & driveway' },
  'gutters':              { shot: 'trade-gutters', num: 1088, client: 'Wendy Latimer', total: '$355.95', pkg: 'Better package', req: 'Eavestrough cleaning' },
  'landscaping':          { shot: 'trade-landscaping', num: 1124, client: 'Gil Ferraro', total: '$791.00', pkg: 'Better package', req: 'Spring cleanup' },
  'snow-removal':         { shot: 'trade-snow-removal', num: 1203, client: 'Hana Vogel', total: '$1,028.30', pkg: 'Best package', req: 'Winter season contract' },
  'holiday-lighting':     { shot: 'trade-holiday-lighting', num: 1311, client: 'Nadia Osei', total: '$1,356.00', pkg: 'Better package', req: 'Holiday lights' },
  'painting':             { shot: 'trade-painting', num: 1407, client: 'Ted Falkner', total: '$3,130.10', pkg: 'Better package', req: 'Main floor repaint' },
  'pools':                { shot: 'trade-pools', num: 1502, client: 'Bruno Achterberg', total: '$920.95', pkg: 'Better package', req: 'Pool opening' },
  'property-maintenance': { shot: 'trade-property-maintenance', num: 1609, client: 'Harbour Point Dental', total: '$689.30', pkg: 'Better package', req: 'Monthly site care' }
};

function scene(t) {
  const s = SCENES[t.key];
  if (!s) throw new Error('no hero scene for ' + t.key);
  const notif = (cls, when, title, text, label) => `        <div class="notif ${cls}" role="img" aria-label="${esc(label)}">
          <span class="notif-icon" aria-hidden="true"><svg><use href="#mark-app"/></svg></span>
          <div aria-hidden="true">
            <div class="notif-app"><span>CrewDocket</span><span>${when}</span></div>
            <p class="notif-title">${esc(title)}</p>
            <p class="notif-text">${esc(text)}</p>
          </div>
        </div>`;
  return `      <div class="trade-scene">
${notif('ts-left', '2h ago', `New request: ${s.client}`, s.req, `A phone alert, two hours ago: New request: ${s.client}. ${s.req}.`)}
        <div class="device"><div class="frame">
          <div class="screen">
            <div class="status" aria-hidden="true"><span>9:41</span><span class="icons"><svg viewBox="0 0 18 12"><use href="#sb-signal"/></svg><svg viewBox="0 0 16 12"><use href="#sb-wifi"/></svg><svg viewBox="0 0 27 12"><use href="#sb-batt"/></svg></span></div>
            <span class="island" aria-hidden="true"></span>
            <img src="/assets/shots/${s.shot}.webp" srcset="/assets/shots/${s.shot}-600.webp 600w, /assets/shots/${s.shot}.webp 1170w" sizes="(max-width: 860px) 64vw, 280px" width="390" height="763" fetchpriority="high"
                 alt="${esc(`A ${t.name.toLowerCase()} quote on the customer's phone: quote #${s.num} for ${s.client}, ${s.total}, ${s.pkg}, awaiting their decision.`)}">
            <span class="home" aria-hidden="true"></span>
          </div>
        </div></div>
${notif('ts-right', 'now', `Quote #${s.num} accepted by ${s.client}`, `Total ${s.total} · ${s.pkg}.`, `A phone alert: Quote #${s.num} accepted by ${s.client}. Total ${s.total}, ${s.pkg}.`)}
      </div>`;
}

const MARK = '<svg viewBox="0 0 64 64" fill="none" aria-hidden="true"><rect width="64" height="64" rx="16" fill="#065F46"/><g stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M17 22.5l4.5 4.5 8-9" stroke="#6EE7B7"/><path d="M36 22.5h11M17 35h30" stroke="#FFFFFF"/><path d="M17 46h19" stroke="#FFFFFF" stroke-opacity="0.55"/></g></svg>';
const CHECK = '<svg aria-hidden="true"><use href="#i-check"/></svg>';
const ARROW = '<svg aria-hidden="true"><use href="#i-arrow"/></svg>';

function page(t) {
  const pack = PACKS[t.key];
  if (!pack) throw new Error('no trade pack for ' + t.key);
  const services = Object.values(pack.pricing.catalog || {});
  const url = `https://crewdocket.com/${t.slug}`;
  const signup = `https://app.crewdocket.com/#/signup?ref=site-trade-${t.key}`;
  const title = `${t.name} software for Canadian crews — CrewDocket`;
  const desc = clipDesc(`${t.name} software built in Canada: quotes, scheduling, crew pay and invoices in one app. ${t.lede.split(' — ')[0].replace(/\.$/, '')}.`);
  const ld = {
    '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'CrewDocket',
    applicationCategory: 'BusinessApplication', operatingSystem: 'Web', url: 'https://app.crewdocket.com/',
    description: `${t.name} software: ${t.lede}`
  };
  const faqLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: t.faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) };
  return `<!doctype html>
<html lang="en-CA">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}">
  <link rel="canonical" href="${url}">
  <meta name="theme-color" content="#050506">
  <meta name="color-scheme" content="dark">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="CrewDocket">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:image" content="https://crewdocket.com/og.jpg">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="preload" href="/assets/fonts/geist-v5-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/styles/site.css">
  <script type="application/ld+json">${JSON.stringify(ld)}</script>
  <script type="application/ld+json">${JSON.stringify(faqLd)}</script>
  <script src="/js/site.js" defer></script>
  <script src="/js/hit.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <symbol id="i-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></symbol>
  <symbol id="i-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></symbol>
  <symbol id="mark-app" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#065F46"/><g stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M17 22.5l4.5 4.5 8-9" stroke="#6EE7B7"/><path d="M36 22.5h11M17 35h30" stroke="#FFFFFF"/><path d="M17 46h19" stroke="#FFFFFF" stroke-opacity="0.55"/></g></symbol>
  <symbol id="sb-signal" viewBox="0 0 18 12"><g fill="currentColor"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></g></symbol>
  <symbol id="sb-wifi" viewBox="0 0 16 12"><path fill="currentColor" d="M8 2.2c2.4 0 4.6.9 6.3 2.5l1.1-1.2A10.6 10.6 0 0 0 8 .5 10.6 10.6 0 0 0 .6 3.5l1.1 1.2A9 9 0 0 1 8 2.2Zm0 3.3c1.5 0 2.9.6 4 1.6l1.1-1.2A7.4 7.4 0 0 0 8 3.8a7.4 7.4 0 0 0-5.1 2.1L4 7.1a5.8 5.8 0 0 1 4-1.6Zm0 3.3c.7 0 1.3.3 1.8.7L8 11.5 6.2 9.5c.5-.4 1.1-.7 1.8-.7Z"/></symbol>
  <symbol id="sb-batt" viewBox="0 0 27 12"><rect x=".5" y=".5" width="23" height="11" rx="3.2" fill="none" stroke="currentColor" stroke-opacity=".4"/><rect x="2" y="2" width="20" height="8" rx="2" fill="currentColor"/><path d="M25 4v4c.8-.3 1.3-1.1 1.3-2S25.8 4.3 25 4Z" fill="currentColor" fill-opacity=".45"/></symbol>
</svg>
<header class="site-head">
  <div class="wrap">
    <a class="brand" href="/" aria-label="CrewDocket home">${MARK}<span>CrewDocket</span></a>
    <nav class="nav" aria-label="Sections">
      <a href="/#how">How it works</a>
      <a href="/#features">Features</a>
      <a href="/#pricing">Pricing</a>
      <a href="/#questions">Questions</a>
    </nav>
    <div class="head-cta">
      <a class="signin" href="https://app.crewdocket.com/">Sign in</a>
      <a class="btn btn-primary btn-sm" href="${signup}">Start free</a>
    </div>
  </div>
</header>

<main id="main">
  <section class="hero trade-hero" aria-labelledby="hero-h">
    <div class="wrap">
      <span class="eyebrow"><b>${esc(t.name)}</b><span class="long">Built in Canada for outdoor service crews</span></span>
      <h1 id="hero-h" class="lit">${prose(t.h1)}</h1>
      <p class="lede">${prose(t.lede)}</p>
      <div class="hero-cta">
        <a class="btn btn-primary" href="${signup}">Start free ${ARROW}</a>
        ${t.key === 'window-cleaning'
          // The public sample is a window-cleaning company — the one trade it matches exactly.
          ? '<a class="btn btn-glass" href="https://crewdocket-demo.web.app/">Try a sample business</a>'
          : '<a class="btn btn-glass" href="/#how">See how it works</a>'}
      </div>
      <p class="hero-note">
        <span>${CHECK}30-day trial · card required</span>
        <span>${CHECK}Your ${esc(t.name.toLowerCase())} price list on day one</span>
      </p>
${scene(t)}
    </div>
  </section>

${t.key === 'window-cleaning' ? `  <section class="section tight-top" aria-labelledby="screenshot-h">
    <div class="wrap">
      <h2 class="h2 lit" id="screenshot-h">Book the job from the customer’s text</h2>
      <p class="sub">Open Ask CrewDocket and add a screenshot. It can pull out the address and agreed date, look up your window-cleaning rates, and prepare the booking. Review the details before you confirm.</p>
      <figure style="max-width:300px;margin:28px auto 28px;text-align:center">
        <video src="/video/crewdocket-screenshot-to-booked.mp4" poster="/video/crewdocket-screenshot-to-booked.jpg" autoplay muted loop playsinline preload="none" style="width:100%;aspect-ratio:9/16;border-radius:28px;display:block" aria-label="A customer's text screenshot becomes a booked job in CrewDocket"></video>
        <figcaption class="small-note" style="margin-top:10px">Filmed in the real app with a made-up customer.</figcaption>
      </figure>
      <a class="btn btn-glass" href="https://crewdocket-demo.web.app/">Explore the sample business</a>
      <a class="btn btn-glass" href="/window-cleaning-quote-template">Get the free quote template</a>
    </div>
  </section>` : ''}

  <section class="section" aria-labelledby="what-h">
    <div class="wrap">
      <span class="kicker">For ${esc(t.name.toLowerCase())}</span>
      <h2 class="h2 lit" id="what-h">What it does for a ${esc(t.name.toLowerCase())} crew.</h2>
      <div class="bento trade-points">
${t.points.map(([h, p]) => `        <article class="glass"><h3>${prose(h)}</h3><p>${prose(p)}</p></article>`).join('\n')}
      </div>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="list-h">
    <div class="wrap feature">
      <div class="feature-copy">
        <span class="kicker">Day one</span>
        <h2 class="h2 lit" id="list-h">Your price list is already started.</h2>
        <p class="sub">Pick ${esc(t.name.toLowerCase())} when you sign up and these ${services.length} services are waiting, priced the way the trade prices them. Put in your rates, rename anything, remove what you don&rsquo;t sell.</p>
        <div class="hero-cta left"><a class="btn btn-primary" href="${signup}">Start with this list ${ARROW}</a></div>
      </div>
      <div class="glass price-sheet">
        <div class="ps-head"><span>Service</span><span>Priced</span></div>
${services.map((s) => `        <div class="ps-row"><span>${esc(s.label)}</span><span>${esc(s.unit || 'flat')}</span></div>`).join('\n')}
      </div>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="also-h">
    <div class="wrap">
      <span class="kicker">The whole office</span>
      <h2 class="h2 lit" id="also-h">Everything else comes with it.</h2>
      <ul class="checks two-col">
        <li>${CHECK}<span><b>Quotes customers accept from their phone,</b> with packages, extras and the day they want &mdash; and an alert when they open it.</span></li>
        <li>${CHECK}<span><b>Templates</b> for the jobs you quote every week, and an instant estimate on your request form.</span></li>
        <li>${CHECK}<span><b>A page for every customer:</b> visits, bills and quotes, where they can pick another day or book again.</span></li>
        <li>${CHECK}<span><b>Rain day? Move the whole day</b> &mdash; every customer&rsquo;s text already written.</span></li>
        <li>${CHECK}<span><b>Photos on the bill:</b> the crew&rsquo;s before-and-after shots under the total.</span></li>
        <li>${CHECK}<span><b>Referrals:</b> customers send friends; you&rsquo;re reminded to thank them.</span></li>
        <li>${CHECK}<span><b>Every job in your phone&rsquo;s calendar,</b> each crew member just theirs.</span></li>
        <li>${CHECK}<span><b>Sales tax for your province</b> on every quote and invoice, and the report at filing time.</span></li>
        <li>${CHECK}<span><b>Import your clients</b> from Jobber, Housecall Pro, QuickBooks or a spreadsheet &mdash; <a href="/moving-from-jobber">how the move works</a>.</span></li>
        <li>${CHECK}<span><b>Your data, any time:</b> one button downloads a copy of your whole business.</span></li>
      </ul>
      <p class="sub small-note">Not live yet: texting from a business number inside CrewDocket, and card payments on invoices. Today every Text button opens the message on your own phone.</p>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="faq-h">
    <div class="wrap qa">
      <div class="qa-side">
        <span class="kicker">Questions</span>
        <h2 class="h2 lit" id="faq-h">${esc(t.name)} questions.</h2>
        <p class="sub">More on the <a href="/#questions">main questions page</a>, or email <a href="mailto:crewdocket@gmail.com">crewdocket@gmail.com</a>.</p>
      </div>
      <div class="faq">
${t.faq.map(([q, a]) => `        <details>\n          <summary>${prose(q)}</summary>\n          <p>${prose(a)}</p>\n        </details>`).join('\n')}
        <details>
          <summary>What does it cost?</summary>
          <p>Your 30-day trial starts when you sign up. Add a card through Stripe to get access. CrewDocket is $49 CAD a month for your whole business, including every crew member. Stripe shows your first charge date before you subscribe.</p>
        </details>
      </div>
    </div>
  </section>

  <section class="final" aria-labelledby="final-h">
    <div>
      <h2 class="h2 lit" id="final-h">Run tomorrow from your phone.</h2>
      <p class="sub">Your trade, your business name, an email and a password. That&rsquo;s the whole sign-up.</p>
      <div class="hero-cta">
        <a class="btn btn-white" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="/">See everything CrewDocket does</a>
      </div>
    </div>
  </section>
</main>

${footer()}
</body>
</html>
`;
}

export function footer() {
  return `<footer class="site-foot">
  <div class="wrap">
    <div class="foot-grid">
      <div class="foot-brand">
        <a class="brand" href="/" aria-label="CrewDocket home">${MARK}<span>CrewDocket</span></a>
        <p>The office for crews who work outside. Made in Collingwood, Ontario.</p>
      </div>
      <nav class="foot-col" aria-label="Trades">
        <h2 class="foot-h">Trades</h2>
        <ul>
${TRADES.map((t) => `          <li><a href="/${t.slug}">${esc(t.name)}</a></li>`).join('\n')}
        </ul>
      </nav>
      <nav class="foot-col" aria-label="Product">
        <h2 class="foot-h">Product</h2>
        <ul>
          <li><a href="/#how">How it works</a></li>
          <li><a href="/#features">Features</a></li>
          <li><a href="/#pricing">Pricing</a></li>
          <li><a href="/#questions">Questions</a></li>
          <li><a href="/moving-from-jobber">Moving from Jobber</a></li>
          <li><a href="/help">Help</a></li>
          <li><a href="/whats-new">What&rsquo;s new</a></li>
          <li><a href="/hst-gst-calculator">HST &amp; GST calculator</a></li>
          <li><a href="/free-invoice-maker">Free invoice maker</a></li>
          <li><a href="/window-cleaning-prices-ontario">Window cleaning prices</a></li>
          <li><a href="/eavestrough-cleaning-prices-ontario">Eavestrough cleaning prices</a></li>
          <li><a href="/pressure-washing-prices-ontario">Pressure washing prices</a></li>
          <li><a href="/snow-removal-prices-ontario">Snow removal prices</a></li>
          <li><a href="/lawn-mowing-prices-ontario">Lawn mowing prices</a></li>
          <li><a href="/window-cleaning-quote-template">Window cleaning quote template</a></li>
          <li><a href="/job-price-calculator">Job price calculator</a></li>
        </ul>
      </nav>
      <nav class="foot-col" aria-label="Company">
        <h2 class="foot-h">Company</h2>
        <ul>
          <li><a href="https://app.crewdocket.com/#/signup?ref=site-footer">Start free</a></li>
          <li><a href="https://app.crewdocket.com/">Sign in</a></li>
          <li><a href="mailto:crewdocket@gmail.com">Contact</a></li>
          <li><a href="/privacy">Privacy</a></li>
          <li><a href="/terms">Terms</a></li>
        </ul>
      </nav>
    </div>
    <div class="foot-base">
      <span>&copy; 2026 CrewDocket</span>
      <span>Screens show a made-up business. Its names and numbers aren&rsquo;t real.</span>
    </div>
  </div>
</footer>`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  for (const t of TRADES) {
    writeFileSync(join(SITE, t.slug + '.html'), page(t));
    console.log('wrote', t.slug + '.html');
  }
}
