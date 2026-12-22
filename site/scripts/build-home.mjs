#!/usr/bin/env node
// The home page (/). One made-up job, docket 1006, carried from the text to paid.
//   node site/scripts/build-home.mjs     then stamp.mjs and check.mjs
// Every claim here is something the app does today; the price list comes from
// the app's own starter lists (functions/lib/trade-packs.json).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shell, btn, stamp, amt, line, faq, esc, TRADES, TOOLS, GUIDES, DEMO, MAIL } from './lib/ui.mjs';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKS = JSON.parse(readFileSync(join(SITE, '..', 'functions', 'lib', 'trade-packs.json'), 'utf8')).trades;

// ── The docket: three copies of one form, so everything stays put when you peel ──
const WHAT = [['Interior + exterior windows', 430, '24 windows, screens and tracks'], ['Eavestrough cleaning', 180, 'Downspouts flushed']];
const when = (states, html, tag = 'p', cls = '') => `<${tag} data-when="${states}"${cls ? ` class="${cls}"` : ''}${states.split(' ').includes('0') ? '' : ' hidden'}>${html}</${tag}>`;
const STAMPS = `<div class="stamps" aria-hidden="true">${stamp('Accepted', '', 'data-at="1"')}${stamp('Booked', '', 'data-at="2"')}${stamp('Done', '', 'data-at="4"')}${stamp('Paid', 'paid', 'data-at="5"')}</div>`;
const form = (copy, box, foot) => `<div class="leaf" data-copy="${copy}"><article class="sheet doc doc-${copy}" id="copy-${copy}" role="tabpanel" aria-labelledby="tab-${copy}">
            <header class="doc-top"><div><b>Riverside Window Care</b><small>Riverbend, Ontario</small></div><p><small>Docket</small>1006</p></header>
            <div class="doc-who"><p><small>Customer</small><b>Marguerite Han</b>7 Quarry Lane, Fairhaven</p><p><small>Day</small><b>Thursday</b>1:00 pm</p></div>
            <ul class="work">
${WHAT.map(([w, n, s]) => '              ' + line(w, n, s)).join('\n')}
              <li class="blank"></li>
              <li class="tax"><span>HST 13%</span>${amt(79.3)}</li>
              <li class="total"><span>Total</span>${amt(689.3)}</li>
            </ul>
            <div class="box">${box}</div>
            <p class="doc-foot">${foot}</p>
            ${STAMPS}
          </article><div class="flap" aria-hidden="true"></div></div>`;

const pad = `<div class="pad" id="pad" data-state="0">
        <div class="pad-bind" aria-hidden="true"></div>
        <div class="pad-stack">
          ${form('office', `
              ${when('0', 'Marguerite opened this at 2:10 pm.')}${when('1', '<b>Marguerite said yes at 2:14 pm.</b>')}${when('2', 'Booked. It’s on Priya’s phone.')}${when('3', 'Priya is on her way.')}${when('4', '<b>Done at 2:55 pm. The bill is out.</b>')}${when('5', '<b>Paid by e-transfer.</b>')}
              <ul class="led"><li><span>Priya’s pay, 30%</span>${amt(183)}</li><li><span>You keep</span>${amt(427)}</li></ul>
              <button class="btn btn-s" type="button" data-do="2" data-when="1" hidden>Book it for Thursday</button><button class="btn btn-s" type="button" data-do="5" data-when="4" hidden>Mark it paid</button>`, 'White, office')}
          ${form('customer', `
              ${when('0', 'Sign here to go ahead')}${when('1 2 3', 'Signed <b>Marguerite Han</b>')}${when('4', 'E-transfer <b>$689.30</b> to<br><b>payments@example.com</b>')}${when('5', '<b>Paid in full. Thank you.</b>')}
              ${when('0', '<span class="x">X</span>', 'div', 'sign')}${when('1 2 3', 'Riverside will see you Thursday at 1:00.')}
              <button class="btn" type="button" data-do="1" data-when="0">Accept $689.30</button><button class="btn btn-s" type="button" data-copy-text="payments@example.com" data-when="4" hidden>Copy the address</button>
              ${when('0', 'Press hard. You are making three copies.', 'p', 'press')}`, 'Canary, customer')}
          ${form('crew', `
              ${when('0 1 2 3', 'Side gate code <b>4471</b>. The dog is friendly.')}${when('4 5', '<b>Done at 2:55 pm.</b> Photos are on the job.')}
              <ul class="led"><li><span>Your pay</span>${amt(183)}</li></ul>
              <div class="two-b"><button class="btn btn-s" type="button" data-do="3" data-when="0 1 2">I’m on my way</button><button class="btn btn-s" type="button" data-do="4" data-when="3" hidden>Mark it done</button><span class="btn btn-s btn-plain" data-when="0 1 2 3">Directions</span></div>`, 'Pink, crew')}
        </div>
        <button class="corner" type="button" aria-hidden="true" tabindex="-1"></button>
        <div class="route" role="tablist" aria-label="Whose copy">
          <button role="tab" id="tab-office" aria-controls="copy-office" aria-selected="true" data-go="office"><i class="chip"></i><span>White<b>Office</b></span></button>
          <button role="tab" id="tab-customer" aria-controls="copy-customer" aria-selected="false" tabindex="-1" data-go="customer"><i class="chip chip-canary"></i><span>Canary<b>Customer</b></span></button>
          <button role="tab" id="tab-crew" aria-controls="copy-crew" aria-selected="false" tabindex="-1" data-go="crew"><i class="chip chip-pink"></i><span>Pink<b>Crew</b></span></button>
        </div>
        <p class="pad-say" aria-live="polite">Try it. Peel to the customer’s copy and say yes for her.</p>
      </div>`;

const hero = (signup) => `  <section class="hero" aria-labelledby="hero-h">
    <div class="wrap hero-in">
      <div class="hero-say">
        <h1 class="h1" id="hero-h"><span>One job.</span> <span>Three copies.</span> <span>No paper.</span></h1>
        <p class="lede">Paste your customer’s text and CrewDocket fills in the docket. The <button type="button" class="hl" data-go="office">office copy</button> has the whole job and the money. The <button type="button" class="hl hl-canary" data-go="customer">customer’s copy</button> has the price and a button to say yes. The <button type="button" class="hl hl-pink" data-go="crew">crew’s copy</button> has the address and the gate code.</p>
        <div class="acts">${btn('Start your 30 days free', signup)}${btn('Try a sample business', DEMO, 'plain')}</div>
        <p class="fine">Your card isn’t charged for 30 days. Then it’s $49 CAD a month for the whole business, however many people you have on.</p>
      </div>
      ${pad}
    </div>
  </section>`;

// ── It starts with a text ──
const field = (k, label, value) => `<p data-f="${k}"><small>${label}</small><b>${value}</b></p>`;
const m = (k, t) => `<mark data-m="${k}">${t}</mark>`;
const text = `  <section class="sec text" id="how" aria-labelledby="text-h">
    <div class="wrap">
      <div class="sec-h"><h2 class="h2" id="text-h">Nobody fills in the docket.</h2>
        <p class="lede">The job is already in your texts. Paste a screenshot and CrewDocket reads the name, the address, the work and the price you agreed on. It adds your province’s tax and finds the day. You check it over and tap confirm.</p></div>
      <div class="read" id="read">
        <div class="thread" role="img" aria-label="A text conversation. Marguerite asks for windows inside and out and the eavestroughs at 7 Quarry Lane in Fairhaven. You quote $610 plus HST and Thursday at 1. She says that is perfect.">
          <p class="them">Hi! Got your number from my neighbour. Can you do our ${m('work', 'windows inside and out, and the eavestroughs')}? It’s ${m('who', 'Marguerite')}, ${m('where', '7 Quarry Lane in Fairhaven')}</p>
          <p class="you">Hi Marguerite, for sure. That’d be ${m('price', '$610 plus HST')}. Would ${m('day', 'Thursday at 1')} work?</p>
          <p class="them">Thursday at 1 is perfect, thank you!</p>
        </div>
        <div class="sheet slip" aria-label="The booking CrewDocket prepares from those texts">
          <header><b>New booking</b><span class="needs">Needs your OK</span></header>
          <div class="slip-f">${field('who', 'Customer', 'Marguerite Han')}${field('where', 'Address', '7 Quarry Lane, Fairhaven')}${field('work', 'Work', 'Interior + exterior windows, eavestrough cleaning')}${field('day', 'Day', 'Thursday, 1:00 pm')}${field('price', 'Price', '$610.00 + $79.30 HST = $689.30')}</div>
          <button class="btn" type="button" id="slip-ok">Confirm and book</button>
        </div>
      </div>
      <div class="ask">
        <h3 class="h3">Or just say it, the way you’d text the office.</h3>
        <dl class="says">
${[['Move Thursday to Friday', 'Every job that day moves over at the same times. Ask, and the heads-up texts are ready too.'],
    ['Put Marcus on tomorrow', 'Assigns the crew and confirms the jobs in one go.'],
    ['Quote the Hendersons for gutters', 'Lines from your price book, tax right for your province, ready to send.'],
    ['Mike paid cash', 'Marks the invoice paid and records who is holding the cash.'],
    ['Who owes me?', 'Answers straight away. Questions never need a confirm.']]
    .map(([q, a]) => `          <div><dt>“${q}”</dt><dd>${a}</dd></div>`).join('\n')}
        </dl>
        <p class="rule-say"><b>Nothing happens until you tap.</b> Every booking, text and charge shows up first with the client, the time, the price and the tax. Money asks twice, and Undo is right there.</p>
      </div>
    </div>
  </section>`;

// ── The same docket, all the way to paid ──
const stage = (n, key, word, tone, h, p, screen) => `        <section class="stage" data-stage="${n}" aria-labelledby="st-${key}">
          <div class="stage-say">${stamp(word, tone, 'aria-hidden="true"')}<h3 class="h3" id="st-${key}">${h}</h3>${p}</div>
          ${screen}
        </section>`;
const pk = (id, name, what, n, on) => `<label class="pk"><input type="radio" name="pk" value="${n}"${on ? ' checked' : ''}><span><b>${name}</b>${what}</span><em>$${(n * 1.13).toFixed(2)}</em></label>`;
const ex = (what, n, on) => `<label class="pk"><input type="checkbox" value="${n}"${on ? ' checked' : ''}><span>${what}</span><em>+$${(n * 1.13).toFixed(2)}</em></label>`;
const day = (d, sky, rain, jobs, k = '') => `<li${k ? ` data-d="${k}"` : ''}><p><b>${d}</b><span${rain ? ' class="wet"' : ''}>${sky}</span></p><ul>${jobs.map((j) => `<li>${j}</li>`).join('')}</ul></li>`;
const tick = (t, on) => `<label class="tick"><input type="checkbox"${on ? ' checked' : ''}><span>${t}</span></label>`;
const life = `  <section class="sec life" aria-labelledby="life-h">
    <div class="wrap">
      <h2 class="h2" id="life-h">Then follow it around.</h2>
      <div class="life-in" id="life">
        <div class="pin"><div class="sheet pin-doc">
          <p class="pin-n"><small>Docket</small>1006</p><p class="pin-who"><b>Marguerite Han</b>7 Quarry Lane, Fairhaven</p>
          <ul class="pin-log"><li data-at="1"><span>Quoted</span>Monday</li><li data-at="2"><span>Booked</span><span class="pin-day">Thursday, 1:00 pm</span></li><li data-at="3"><span>Done</span>Priya, 2:55 pm</li><li data-at="4"><span>Paid</span>E-transfer</li></ul>
          <p class="pin-t"><span>Total</span>${amt(689.3)}</p>
          <div class="stamps" aria-hidden="true">${stamp('Quoted', '', 'data-at="1"')}${stamp('Booked', '', 'data-at="2"')}${stamp('Done', '', 'data-at="3"')}${stamp('Paid', 'paid', 'data-at="4"')}</div>
        </div></div>
        <div class="stages">
${stage(1, 'quote', 'Quoted', '', 'Priced from your own book.', '<p>Your rates live in your price book, so a quote is priced before you start. Give them good, better and best on one page and let them tick the extras. You see when it’s opened, and your phone tells you when it’s a yes.</p>', `<form class="sheet canary scr" id="pick" aria-label="What the customer sees">
            <header><b>Riverside Window Care</b><span>Quote 1006</span></header>
            <fieldset><legend>Pick one</legend>${pk('a', 'Good', 'Exterior windows only', 280)}${pk('b', 'Better', 'Interior + exterior windows', 430, true)}${pk('c', 'Best', 'Windows, tracks, screens and sills', 610)}</fieldset>
            <fieldset><legend>Add if you like</legend>${ex('Eavestrough cleaning', 180, true)}${ex('Skylights, two, from the roof', 90)}</fieldset>
            <output class="btn" id="pick-out">Accept $689.30</output><p class="scr-by">HST is in every price. What Marguerite sees on her phone.</p>
          </form>`)}
${stage(2, 'book', 'Booked', '', 'On the calendar, with the weather.', '<p>The forecast sits on every day, so you see the wet Thursday before you’ve put three houses on it. If it turns anyway, move the whole day at once. Everyone keeps their time, and each customer’s text is already written.</p>', `<div class="sheet scr week" id="week" aria-label="What the office sees">
            <header><b>This week</b><span>Office</span></header>
            <ul class="days">${day('Wednesday', '14° sunny', 0, ['9:00 Gil Ferraro', '1:00 Hana Vogel'])}${day('Thursday', '80% rain', 1, ['9:00 Rosalie Mbeki', '11:00 Owen Pratt', '<b>1:00 Marguerite Han</b>'], 'thu')}${day('Friday', '15° clear', 0, [], 'fri')}</ul>
            <button class="btn btn-s" type="button" id="move">Move Thursday to Friday</button><p class="scr-by" aria-live="polite">Three jobs are in the rain.</p>
          </div>`)}
${stage(3, 'done', 'Done', '', 'Everything they need. Never your prices.', '<p>Each person signs in on their own phone and sees where to be, how to get in, what done looks like and what the job pays them. The photos go on the job, and the customer can sign right on the phone.</p>', `<div class="sheet pink scr" id="crew" aria-label="What the crew sees">
            <header><b>Marguerite Han</b><span>Stop 3 of 3</span></header>
            <p class="scr-lead">7 Quarry Lane, Fairhaven<br>Side gate code <b>4471</b>. The dog is friendly.</p>
            <div class="ticks">${tick('Outside glass', true)}${tick('Inside glass, tracks and sills', true)}${tick('Screens washed and back in')}${tick('Eavestroughs cleared, downspouts flushed')}</div>
            <div class="pics"><figure><img src="/assets/job/eavestrough-before.webp" alt="An eavestrough full of moss and leaves before cleaning" width="560" height="700" loading="lazy"><figcaption>Before</figcaption></figure><figure><img src="/assets/job/eavestrough-after.webp" alt="The same eavestrough cleaned right out" width="560" height="700" loading="lazy"><figcaption>After</figcaption></figure></div>
            <p class="scr-pay"><span>Your pay for this one</span><b>$183.00</b></p>
          </div>`)}
${stage(4, 'paid', 'Paid', 'paid', 'Done means billed.', '<p>Marking it done makes the invoice, with the photos under the total and your e-transfer address ready to copy. Turn on card payments if you want them. If it runs late, the reminder is already written.</p>', `<div class="sheet canary scr bill" aria-label="The invoice the customer opens">
            <header><b>Invoice 1006</b><span>Due in 7 days</span></header>
            <p class="bill-t">$689.30</p>
            <div class="bill-pay"><p><small>E-transfer to</small><b>payments@example.com</b></p><button class="btn btn-s" type="button" data-copy-text="payments@example.com">Copy</button></div>
            <p class="scr-by">Marguerite taps copy, pays from her bank app, and you mark it paid. The receipt is written too.</p>
          </div>`)}
        </div>
      </div>
    </div>
  </section>`;

// ── What needs you ──
const chore = (what, why, act, done) => `<li><p><b>${what}</b>${why}</p><button class="btn btn-s btn-plain" type="button" data-done="${done}">${act}</button></li>`;
const morning = `  <section class="sec morning" aria-labelledby="morn-h">
    <div class="wrap morn-in">
      <div><h2 class="h2" id="morn-h">It remembers so you don’t have to.</h2>
        <p class="lede">CrewDocket keeps an eye on the forecast, your quotes, your bills and who’s due again. When something needs you it’s at the top of the screen, with the work already done.</p></div>
      <div class="sheet chores"><header><b>Needs you today</b><span id="left" aria-live="polite">4 left</span></header>
        <ul id="chores">${chore('Rain on Thursday', 'Three outdoor jobs. Friday is clear.', 'Move them', 'Moved. Three texts are ready to send.')}${chore('Bruno Achterberg’s quote', 'Sent four days ago, not opened yet.', 'Nudge him', 'The follow-up is written.')}${chore('Nadia Osei’s invoice', '$299.45, and it was due last week.', 'Remind her', 'The reminder is written, with your e-transfer address.')}${chore('Rosalie Mbeki is due again', 'Eavestroughs, twice a year. $190 last time.', 'Book her', 'Booked for Tuesday at 9:00.')}</ul>
      </div>
    </div>
  </section>`;

// ── Trades, with the app's own starter price lists ──
const list = (key) => Object.values(PACKS[key].pricing.catalog || {}).map((s) => `<li><span>${esc(s.label.replace(' · ', ', '))}</span><i>${esc(s.unit || 'flat')}</i></li>`).join('');
const trades = `  <section class="sec trades" id="trades" aria-labelledby="tr-h">
    <div class="wrap">
      <div class="sec-h"><h2 class="h2" id="tr-h">Your price list is already started.</h2>
        <p class="lede">Pick your trade when you sign up and its services are waiting, priced the way the trade prices them. Put in your rates, rename anything, bin what you don’t sell.</p></div>
      <div class="tr-in"><ul class="tr-list" id="tr-list">${TRADES.map(([k, t, h], i) => `<li><a href="${h}" data-t="${k}"${i ? '' : ' class="on"'}>${t}</a></li>`).join('')}</ul>
        <div class="sheet book"><header><b>Price book</b><span id="book-n">${TRADES[0][1]}</span></header>${TRADES.map(([k], i) => `<ul data-t="${k}"${i ? ' hidden' : ''}>${list(k)}</ul>`).join('')}</div></div>
    </div>
  </section>`;

// ── The price, on a docket made out to you ──
const INCLUDED = ['Every crew member, no charge per person', 'The assistant that reads texts and drafts the work', 'Quotes, scheduling, crew pay and invoices', 'HST, GST and PST for your province', 'E-transfer details on every bill, cards if you want them', 'A request form for your website', 'Your colours on quotes and invoices', 'Client import from Jobber or QuickBooks'];
const price = (signup) => `  <section class="sec price" id="pricing" aria-labelledby="pr-h">
    <div class="wrap price-in">
      <div class="price-say"><h2 class="h2" id="pr-h">Here’s ours.</h2>
        <p class="lede">One price for the whole business. Put five people on or fifteen, it doesn’t change.</p>
        <p>You add a card through Stripe to start. It isn’t charged during the 30 days, and Stripe shows you the date of the first charge before you confirm. Cancel before then and you pay nothing. Cancel later and take a copy of everything with you.</p>
        <div class="acts">${btn('Start your 30 days free', signup)}</div></div>
      <div class="sheet doc due"><header class="doc-top"><div><b>CrewDocket</b><small>Collingwood, Ontario</small></div><p><small>Made out to</small>You</p></header>
        <ul class="work">
          ${line('CrewDocket for the whole business', 49, 'One month')}
${INCLUDED.map((t) => `          <li class="inc"><span>${t}</span><em>Included</em></li>`).join('\n')}
          ${line('First 30 days', -49)}
          <li class="total"><span>Due today</span>${amt(0)}</li>
        </ul>
        <p class="due-then">Then <b>$49 CAD</b> a month.</p></div>
    </div>
  </section>`;

const ROWS = [['Price', '$49 CAD a month for the whole business', 'Varies by plan and team size'], ['Crew members', 'Unlimited, no per-user fees', 'Per-user limits by plan'], ['HST, GST and PST', 'Built in for every province and territory', 'Set up tax rates yourself'], ['E-transfer', 'On every invoice, with one-tap copy. Cards too, when you want them', 'Card payments first, e-transfer tracked by hand'], ['Working from texts', 'Reads a customer’s screenshot and prepares the booking', 'Voice and chat for supported tasks']];
const compare = `  <section class="sec compare" id="compare" aria-labelledby="cmp-h">
    <div class="wrap">
      <div class="sec-h"><h2 class="h2" id="cmp-h">If you’re on Jobber now.</h2>
        <p class="lede">Export your clients, drop the file in and invite your crew. Names, numbers and addresses come across and nobody gets a message. Keep the old account until you’re happy.</p></div>
      <div class="sheet tbl-wrap"><table class="tbl"><caption class="vh">CrewDocket compared with Jobber</caption><thead><tr><td></td><th scope="col">CrewDocket</th><th scope="col">Jobber</th></tr></thead><tbody>
${ROWS.map(([a, b, c]) => `        <tr><th scope="row">${a}</th><td data-l="CrewDocket"><b>${b}</b></td><td data-l="Jobber">${c}</td></tr>`).join('\n')}
      </tbody></table></div>
      <p class="fine">Jobber details are from its public team plans. Check jobber.com for current pricing. Jobber is a trademark of its owner. <a href="/moving-from-jobber">How the move works, and what a crew of five costs</a></p>
    </div>
  </section>`;

const QA = [
  ['What does it cost?', 'Your 30-day trial starts at signup. Add a card through Stripe to get access. It’s $49 CAD a month after the trial for your whole crew. Stripe shows your first charge date before you subscribe, and you can cancel before then.'],
  ['Do I really never have to type?', 'For many daily tasks, you can paste a screenshot, tap a prompt or use dictation in a supported browser. You can also edit the details by hand.'],
  ['What if the AI gets something wrong?', 'Anything that books, sends or charges shows up as a confirmation card first. You see the exact client, address, time, price and tax, and nothing happens until you tap confirm. Questions like “who’s on tomorrow?” just get answered.'],
  ['Does it handle HST, GST and PST?', 'Yes. Set your province once and quotes, invoices and expenses use the right rates automatically, including split GST and PST provinces.'],
  ['How do customers pay me?', 'Invoices show your Interac e-Transfer email with a one-tap copy button, so customers can pay from their banking app. Overdue invoices get a friendly reminder with one tap.'],
  ['Can I bring my clients over from Jobber or QuickBooks?', 'Yes. Export a CSV and import it in one click. Your clients, addresses and phone numbers come across.'],
  ['Does my whole crew need to pay?', 'No. Add as many crew members as you want. They see their stops, checklists and what they earned. There are no per-user fees.']
];
const questions = `  <section class="sec quest" id="questions" aria-labelledby="qa-h">
    <div class="wrap quest-in"><div><h2 class="h2" id="qa-h">Questions crews ask us.</h2><p>Something else? <a href="mailto:${MAIL}">Email us</a>. A real person in Ontario replies.</p></div>
        ${faq(QA)}</div>
  </section>`;

const tools = `  <section class="sec tools" id="tools" aria-labelledby="tl-h">
    <div class="wrap tools-in"><h2 class="h2" id="tl-h">Free, whether you sign up or not.</h2>
      <ul class="tool-list">${TOOLS.map(([t, h, d]) => `<li><a href="${h}">${t}</a><span>${d}</span></li>`).join('')}<li><b>What to charge in Ontario</b><span class="guides">${GUIDES.map(([t, h]) => `<a href="${h}">${t.replace(' prices', '')}</a>`).join('')}</span></li></ul></div>
  </section>`;

const last = (signup) => `  <section class="last" aria-labelledby="last-h"><div class="wrap"><h2 class="h1" id="last-h">Get the dockets off your dash.</h2><div><p class="lede">Your next booking is already in your texts. Paste it in and watch the docket fill itself out.</p><div class="acts">${btn('Start your 30 days free', signup, 'white')}</div></div></div></section>`;

const LD = { '@context': 'https://schema.org', '@graph': [
  { '@type': 'Organization', '@id': 'https://crewdocket.com/#org', name: 'CrewDocket', url: 'https://crewdocket.com/', logo: 'https://crewdocket.com/icon-512.png', email: MAIL, address: { '@type': 'PostalAddress', addressLocality: 'Collingwood', addressRegion: 'ON', addressCountry: 'CA' } },
  { '@type': 'SoftwareApplication', name: 'CrewDocket', url: 'https://app.crewdocket.com/', applicationCategory: 'BusinessApplication', operatingSystem: 'Web', description: 'Quotes customers accept from their phone, a schedule your crew can read, crew pay and invoices, in one app for outdoor service crews. Built in Canada.', publisher: { '@id': 'https://crewdocket.com/#org' } }
] };

export const HOME = { slug: '', ref: 'site-home', title: 'CrewDocket | Zero-typing office software for Canadian outdoor crews',
  desc: 'Prepare quotes and bookings from customer screenshots, then manage crew schedules and invoices online. Built for Canadian outdoor service crews.',
  ogTitle: 'CrewDocket: one job, three copies, no paper', ogDesc: 'Turn customer screenshots into quotes and bookings you can review. Manage crew schedules and invoices online.',
  head: '  <meta name="google-site-verification" content="qMbBN-ZZEZH3N-rtfuJHvoNBfCB75p63o-v3-3FVFGA">\n  <meta name="google-site-verification" content="r9XIxs3oAcJHXHXM2rmWzT2f9gth8C0BNTE4WaP9I-Q">\n',
  ld: [LD], main: (s) => [hero(s), text, life, morning, trades, price(s), compare, questions, tools, last(s)].join('\n\n') };

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  writeFileSync(join(SITE, 'index.html'), shell(HOME)); console.log('wrote index.html');
}
