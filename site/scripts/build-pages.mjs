#!/usr/bin/env node
// The site's guide pages (/moving-from-jobber …), on the same chrome as the
// trade pages. Every claim is something the app does today; anything about
// another company is limited to what moving from it involves, and to their
// published prices, sourced and dated on the page.
//   node site/scripts/build-pages.mjs     then stamp.mjs and check.mjs
import { writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { footer } from './build-trades.mjs';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const MARK = '<svg viewBox="0 0 64 64" fill="none" aria-hidden="true"><rect width="64" height="64" rx="16" fill="#065F46"/><g stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M17 22.5l4.5 4.5 8-9" stroke="#6EE7B7"/><path d="M36 22.5h11M17 35h30" stroke="#FFFFFF"/><path d="M17 46h19" stroke="#FFFFFF" stroke-opacity="0.55"/></g></svg>';
export const CHECK = '<svg aria-hidden="true"><use href="#i-check"/></svg>';
export const ARROW = '<svg aria-hidden="true"><use href="#i-arrow"/></svg>';

/** A whole page: head, sprite, header, the page's own main, footer. */
// Search results show about 155 characters of a description: cut on a word.
export const clipDesc = (d, n = 155) => { const t = String(d); if (t.length <= n) return t; const c = t.slice(0, n - 1); return c.slice(0, c.lastIndexOf(' ')).replace(/[,;:—–-]\s*$/, '') + '…'; };
export function shell({ slug, title, desc: fullDesc, ref, main, ld = [] }) {
  const desc = clipDesc(fullDesc);
  const url = `https://crewdocket.com/${slug}`;
  const signup = `https://app.crewdocket.com/#/signup?ref=${ref}`;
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
${ld.map((x) => `  <script type="application/ld+json">${JSON.stringify(x)}</script>`).join('\n')}
  <script src="/js/site.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <symbol id="i-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></symbol>
  <symbol id="i-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></symbol>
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
${main(signup)}
</main>

${footer()}
</body>
</html>
`;
}

const faqLd = (qa) => ({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: qa.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) });
const faqHtml = (qa) => qa.map(([q, a]) => `        <details>\n          <summary>${esc(q)}</summary>\n          <p>${esc(a)}</p>\n        </details>`).join('\n');

// ── Moving from Jobber ──────────────────────────────────────────────────────
const JOBBER_FAQ = [
  ['Will my customers hear from you when I import them?', 'No. Importing makes customer records and nothing else — no texts, no emails. They hear from you when you send them something.'],
  ['Can I run both for a while?', 'Yes. Import your customers, quote and book new work in CrewDocket, and keep your old account until you’re sure. There’s nothing to cancel on our side.'],
  ['Do my past jobs and invoices come over?', 'Your customer list does — names, phone numbers, emails, addresses and notes, plus any extra columns in your file, kept in each customer’s notes. Past jobs and invoices stay in your old account’s exports; CrewDocket starts your books from the day you move.'],
  ['What if my file has columns you don’t know?', 'They aren’t dropped: anything we can’t place goes into that customer’s notes, so nothing you kept is lost.'],
  ['What about duplicates?', 'Anyone already in CrewDocket with the same phone number or email is skipped, and duplicates inside the file are only added once. You see the list before anything is saved.'],
  ['What does it cost?', 'Nothing during early access, and you aren’t asked for a card. After that it’s $49 CAD a month for the whole business, every crew member included, with 30 days’ notice before it starts.']
];

function jobberMain(signup) {
  return `  <section class="hero trade-hero" aria-labelledby="hero-h">
    <div class="wrap">
      <span class="eyebrow"><b>Moving from Jobber</b><span class="long">Built in Canada for outdoor service crews</span></span>
      <h1 id="hero-h" class="lit">Bring your customers over in a minute.</h1>
      <p class="lede">Export your client list from Jobber, drop the file into CrewDocket, and everyone&rsquo;s here &mdash; names, numbers, emails, addresses and notes. Nobody gets a message. You see the list before anything is saved.</p>
      <div class="hero-cta">
        <a class="btn btn-primary" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="#steps">How the move works</a>
      </div>
      <p class="hero-note">
        <span>${CHECK}Free right now</span>
        <span>${CHECK}No card needed</span>
        <span>${CHECK}Run both side by side as long as you like</span>
      </p>
    </div>
  </section>

  <section class="section" id="steps" aria-labelledby="steps-h">
    <div class="wrap">
      <span class="kicker">The move</span>
      <h2 class="h2 lit" id="steps-h">Three steps, one evening.</h2>
      <ol class="steps-row">
        <li class="glass"><span class="n">1</span><h3>Export your clients</h3><p>Download your client list from Jobber as a CSV file. Housecall Pro, QuickBooks, Google Contacts and spreadsheets export the same kind of file &mdash; any of them works.</p></li>
        <li class="glass"><span class="n">2</span><h3>Import it here</h3><p>Clients &rarr; Import, pick the file. Columns are matched by their names &mdash; display name or first and last, mobile and other phones, emails, billing or service address &mdash; and you see who&rsquo;s coming in before you save.</p></li>
        <li class="glass"><span class="n">3</span><h3>Set your prices and crew</h3><p>Pick your trade and your price list is already started &mdash; put in your rates. Invite your crew with a link; each gets their own sign-in.</p></li>
      </ol>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="carry-h">
    <div class="wrap two-lists">
      <div>
        <span class="kicker">Comes over</span>
        <h2 class="h3" id="carry-h">Your customer list</h2>
        <ul class="checks">
          <li>${CHECK}<span><b>Names, phones, emails, addresses</b> &mdash; service address first when your file has both.</span></li>
          <li>${CHECK}<span><b>Notes,</b> and any column we don&rsquo;t recognise, kept in that customer&rsquo;s notes.</span></li>
          <li>${CHECK}<span><b>No duplicates:</b> anyone already here by phone or email is skipped.</span></li>
        </ul>
      </div>
      <div>
        <span class="kicker">You set up once</span>
        <h2 class="h3">About ten minutes</h2>
        <ul class="checks">
          <li>${CHECK}<span><b>Your prices,</b> starting from your trade&rsquo;s list.</span></li>
          <li>${CHECK}<span><b>Your crew,</b> by invite link.</span></li>
          <li>${CHECK}<span><b>Your request form</b> &mdash; one switch, and it&rsquo;s a page of its own if you have no website.</span></li>
        </ul>
        <p class="sub small-note">Past jobs and invoices stay in your old account&rsquo;s exports; your books here start the day you move.</p>
      </div>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="cost-h">
    <div class="wrap">
      <span class="kicker">What it costs</span>
      <h2 class="h2 lit" id="cost-h">A crew of five, side by side.</h2>
      <div class="rates-wrap">
        <table class="rates">
          <thead><tr><th>For five people</th><th>Plan</th><th class="num">Monthly, no commitment</th><th>Two-way texting</th></tr></thead>
          <tbody>
          <tr><td><b>CrewDocket</b></td><td>One plan, everyone included</td><td class="num"><b>CA$49</b></td><td>Included</td></tr>
          <tr><td>Jobber</td><td>Grow, 5 users</td><td class="num">US$299</td><td>Included on Grow</td></tr>
          <tr><td>Jobber</td><td>Connect, 5 users</td><td class="num">US$199</td><td>Not on Connect</td></tr>
          <tr><td>Housecall Pro</td><td>Essentials, up to 5 users</td><td class="num">US$189</td><td>See their plan page</td></tr>
          </tbody>
        </table>
      </div>
      <p class="sub small-note">Other companies&rsquo; prices are from their own pricing pages (getjobber.com/pricing, housecallpro.com/pricing) as listed in November 2026, in US dollars; they change, so check before you decide. CrewDocket is free during early access, then CA$49 a month with 30 days&rsquo; notice. Card payments are extra everywhere; ours are Stripe&rsquo;s 2.9% + 30&cent; plus 1%.</p>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="why-h">
    <div class="wrap">
      <span class="kicker">What you get</span>
      <h2 class="h2 lit" id="why-h">The office, from your phone.</h2>
      <div class="bento trade-points">
        <article class="glass"><h3>Canadian tax, built in</h3><p>HST, GST, GST + QST or PST for your province on every quote and invoice, and the tax report at filing time.</p></article>
        <article class="glass"><h3>A page for every customer</h3><p>Their visits, bills and quotes in one link. They can pick another day from the days you have room on, or book past work again &mdash; you answer with a tap.</p></article>
        <article class="glass"><h3>Rain day? Move the whole day</h3><p>Pick the next clear day and every job moves at once, with each customer&rsquo;s text already written.</p></article>
        <article class="glass"><h3>Photos on the bill</h3><p>The crew&rsquo;s before-and-after shots sit under the total on the invoice your customer opens.</p></article>
        <article class="glass"><h3>Customers who send you work</h3><p>Turn on referrals and every customer has a link to send a friend; you&rsquo;re reminded to thank them when the friend books.</p></article>
        <article class="glass"><h3>In your phone&rsquo;s calendar</h3><p>Every job in Google, Apple or Outlook Calendar &mdash; each crew member sees just theirs.</p></article>
      </div>
      <p class="sub small-note">Not live yet: texting from a business number inside CrewDocket, and card payments on invoices. Today every Text button opens the message on your own phone.</p>
    </div>
  </section>

  <section class="section tight-top" aria-labelledby="faq-h">
    <div class="wrap qa">
      <div class="qa-side">
        <span class="kicker">Questions</span>
        <h2 class="h2 lit" id="faq-h">Moving questions.</h2>
        <p class="sub">Stuck on your file? Email <a href="mailto:crewdocket@gmail.com">crewdocket@gmail.com</a> and we&rsquo;ll look at it with you.</p>
      </div>
      <div class="faq">
${faqHtml(JOBBER_FAQ)}
      </div>
    </div>
  </section>

  <section class="final" aria-labelledby="final-h">
    <div>
      <h2 class="h2 lit" id="final-h">Move tonight. Quote tomorrow.</h2>
      <p class="sub">Your trade, your business name, an email and a password. Then Clients &rarr; Import.</p>
      <div class="hero-cta">
        <a class="btn btn-white" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="/">See everything CrewDocket does</a>
      </div>
    </div>
  </section>`;
}

export const PAGES = [
  { slug: 'moving-from-jobber', ref: 'site-guide-jobber',
    title: 'A Jobber alternative built in Canada | CrewDocket',
    desc: 'Looking for a Jobber alternative in Canada? Bring your client list over in a minute, and run a crew of five for CA$49 a month with texting included. Free during early access, built in Canada.',
    main: jobberMain, ld: [faqLd(JOBBER_FAQ)] }
];

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  for (const p of PAGES) {
    writeFileSync(join(SITE, p.slug + '.html'), shell(p));
    console.log('wrote', p.slug + '.html');
  }
}
