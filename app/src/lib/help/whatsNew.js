// What's new — the ship log in the owner's words, newest first. One source
// for the app (the top of the help sheet, "What's new" in search) and
// crewdocket.com/whats-new (site/scripts/build-help.mjs).
//
// Only what's live for every business. AI features are added the day they're
// switched on for everyone; card payments and business texting numbers the
// day those are. Each entry is a real ship (git log), dated the day it went
// out. `help` names the guide that shows how it works.
// Checked by app/scripts/help.test.mjs.

export const UPDATES = [
  { date: '2026-10-20', title: 'Send it from your phone in a tap', help: 'send-an-invoice',
    body: 'Invoice, quote and crew-invite links open your phone’s share sheet — Messages, WhatsApp, email. A job done for someone with no number on file offers “Send invoice”, and a new client’s sheet says “Add their number”.' },
  { date: '2026-10-20', title: 'Dates and amounts you can trust', help: 'customer-page',
    body: 'Your customer’s page drops a visit from “Coming up” once its day has gone by, even in a quiet week. And every job, lead and plan row shows the exact amount: $82.50, not $83.' },
  { date: '2026-10-20', title: 'Templates you can read at a glance',
    body: 'Message templates open on the templates themselves; {name}, {total} and the rest sit under the message while you write. New job puts the client you pick where the search was, with their last visit and price.' },
  { date: '2026-10-19', title: 'From yes to booked', help: 'send-a-quote',
    body: 'When a customer accepts, the note they leave — a gate code, the dog — lands on the job, “this week” books your next working day, and the job is named for everything they bought. The quote then reads “Booked tomorrow”.' },
  { date: '2026-10-19', title: 'Quotes and invoices on paper', help: 'send-a-quote',
    body: 'Print or save a PDF and each count prints with its unit — 1,800 sq ft at $0.35 — and nothing on the page points at a button paper doesn’t have.' },
  { date: '2026-10-15', title: 'Quote by the square foot', help: 'send-a-quote',
    body: 'Add a service sold by the square foot, the window or the hour and the quote asks how many right under the line: 1,800 × $0.25 = $450. The line reads “Sq ft 1,800”, not “Qty”.' },
  { date: '2026-10-15', title: 'Booking, one screen', help: 'book-a-job',
    body: 'Pick the day from a row — Today, Tomorrow, Sat — and a service priced by the square foot asks how many and works out the price. A job days away offers “Ask them to confirm”, the text already written.' },
  { date: '2026-10-15', title: 'A price book you fill in a minute', help: 'set-your-prices',
    body: 'On a phone, your price book reads like a price list: each service and its unit on the left, one price box on the right. Type a price, tap Next, type the next. Tap a name to rename it.' },
  { date: '2026-10-15', title: 'Texting, tidied up',
    body: 'Start a text by typing a name or a number. Quick replies fit the moment — an apology under a complaint, “On our way” only on a job day — and “Remind me to send” offers tomorrow morning in one tap.' },
  { date: '2026-10-14', title: 'Accept and pay without scrolling', help: 'send-a-quote',
    body: 'On a phone, the quote your customer opens keeps “Accept · $56.50” at the bottom of the screen, and an unpaid invoice keeps “How to pay”. One tap from the price.' },
  { date: '2026-10-14', title: 'Your crew sees their pay, not your prices', help: 'add-your-crew',
    body: 'On Jobs and Home, a crew member sees what each job pays them — “$17”, “$149 your pay” — never what you charge. Times read in words: “a week ago”, not “1w ago”.' },
  { date: '2026-10-14', title: 'New leads open on the reply', help: 'request-form',
    body: 'A new request opens with its first reply in view — no scrolling past three Text buttons to reach it. Tap their number to call; the board says “no reply in 6 days”.' },
  { date: '2026-10-14', title: 'A client sheet that agrees with itself', help: 'regular-customers',
    body: 'A customer on a recurring plan reads “Weekly plan · 1 day overdue” everywhere on their sheet. Tap their number to call, or their next visit to open it.' },
  { date: '2026-10-14', title: 'Invoices you can read at a glance', help: 'send-an-invoice',
    body: 'Every invoice says where it stands in words: “Due in 6 days · not sent yet”, “Paid Tue, Oct 6 · e-transfer”. On an invoice, tap the job to open it or the number to call.' },
  { date: '2026-10-13', title: 'Help, in the app and on the web',
    body: 'Short guides for every screen. Tap Help under your initials or in the sidebar — or just search for what you’re stuck on.' },
  { date: '2026-10-13', title: 'Quotes build top to bottom', help: 'send-a-quote',
    body: 'Add a service sits right under the lines instead of below the total, and the “What’s included” example always matches your own trade.' },
  { date: '2026-10-13', title: 'A clearer job sheet', help: 'photos-and-sign-off',
    body: 'Who it’s for leads, with one strip to call, text or get directions. The checklist, photos and sign-off come first; the schedule reads as one tidy list.' },
  { date: '2026-10-13', title: 'Monday brief', help: 'phone-alerts',
    body: 'Monday morning, your week on your phone: last week’s jobs and money in, anything not marked done, this week’s bookings, what’s owed and quotes waiting.' },
  { date: '2026-10-13', title: 'Book by the count', help: 'book-a-job',
    body: 'Pick a service priced per window or per square foot and you’re asked how many; the total works itself out, and the invoice reads “12 × $6.00”.' },
  { date: '2026-10-13', title: 'Add a customer from the quote', help: 'send-a-quote',
    body: 'Type a name you don’t have yet into a quote or invoice and add them right there — no trip to Clients first.' },
  { date: '2026-10-13', title: 'Customer sign-off', help: 'photos-and-sign-off',
    body: 'When the job’s done, hand the customer the phone. Their name and signature go on the job and on the invoice they open.' },
  { date: '2026-10-13', title: 'Photos on the customer’s page', help: 'customer-page',
    body: 'Each finished visit on their page shows the crew’s before-and-after photos.' },
  { date: '2026-10-13', title: 'The crew can flag more work',
    body: '“Spotted more work here?” on any job. The office sees it on Home and starts the quote in one tap, priced from the book.' },
  { date: '2026-10-13', title: 'A first reply for every new request', help: 'request-form',
    body: 'A new lead opens with the reply already written — their name, what they asked about, the estimate if your form showed one, and two days you have room. Edit it, then text or email.' },
  { date: '2026-10-13', title: 'Customers who send you work', help: 'referrals',
    body: 'Turn on referrals and every customer’s page gets a Send a friend link. Their friend’s request says who sent them, and Home reminds you to say thanks.' },
  { date: '2026-10-13', title: 'Jobs in your phone’s calendar', help: 'calendar-sync',
    body: 'Every job in Google, Apple or Outlook Calendar, kept up to date. Each person on the crew sees just theirs.' },
  { date: '2026-10-13', title: 'Raise prices in one go', help: 'set-your-prices',
    body: 'Put the season’s increase on the whole price book — and on your regular customers’ plans, if you choose — with a preview first.' },
  { date: '2026-10-13', title: 'Quote templates', help: 'send-a-quote',
    body: 'Save the jobs you quote again and again, and start any quote from one.' },
  { date: '2026-10-13', title: 'Customers can ask for another day', help: 'customer-page',
    body: 'From their page, a customer can pick a different day from the days you have room on, or book past work again. You answer from Home with a tap.' },
  { date: '2026-10-13', title: 'Job photos on the invoice', help: 'photos-and-sign-off',
    body: 'The crew’s before-and-after photos sit under the total on the invoice your customer opens.' },
  { date: '2026-10-13', title: 'Notifications open what they’re about',
    body: 'Tap a notification and you land on that job, lead or quote — not on the list.' },

  { date: '2026-10-12', title: 'Move a rained-out day', help: 'move-a-rain-day',
    body: 'Move every job on a day at once, to the next clear day, with each customer’s text already written.' },
  { date: '2026-10-12', title: 'A free website page', help: 'request-form',
    body: 'Your request-form link opens as your own page: your services and prices, where you work, and buttons to get an estimate, call or text.' },
  { date: '2026-10-12', title: 'Customers pick the day as they accept', help: 'request-form',
    body: 'Turn on online booking and customers choose from the days you have room on when they accept a quote. You confirm it with a tap.' },
  { date: '2026-10-12', title: 'Opens faster',
    body: 'Less loads before your first screen, so CrewDocket opens quicker on a phone.' },

  { date: '2026-10-08', title: 'Instant estimates on your request form', help: 'request-form',
    body: 'Turn on prices for your form and customers see each service priced from your price book as they choose. The request arrives with the estimate on it.' },
  { date: '2026-10-08', title: 'Job checklists', help: 'book-a-job',
    body: 'Each service has its steps, ticked off on the job. Every trade starts with checklists for its core services.' },
  { date: '2026-10-08', title: 'Expenses and sales tax at filing time', help: 'sales-tax',
    body: 'Log fuel, materials and dump fees with the tax on the receipt. Profit shows the tax you charged, the tax you paid, and CSVs for your accountant.' },
  { date: '2026-10-08', title: 'A page for every customer', help: 'customer-page',
    body: 'One link with their visits, bills and quotes, kept up to date.' },
  { date: '2026-10-08', title: 'Home shows what’s next',
    body: 'An empty day offers the next day with work, and Home tells you when an earlier job was never marked done.' },

  { date: '2026-10-07', title: 'Receipts by text', help: 'record-a-payment',
    body: 'A paid invoice texts a receipt, and Mark paid asks how they paid.' },
  { date: '2026-10-07', title: 'Match a pile of e-transfers', help: 'record-a-payment',
    body: 'Paste your Interac emails and each deposit is matched to its invoice for you to approve.' },
  { date: '2026-10-07', title: 'Made for the phone in your hand',
    body: 'The price book, client sheet and quote builder fit a phone, and dates read in words — “Oct 6”, not 2026-10-06.' },

  { date: '2026-09-30', title: 'CrewDocket opens',
    body: 'Quotes, jobs, invoices, crew pay and customer pages in one app, for crews who work outside.' }
];

/** The newest ship date — what "seen" is measured against. */
export const LATEST = UPDATES[0].date;

/** The updates by day, newest first: [{ date, items }]. */
export function byDay(list = UPDATES) {
  const out = [];
  for (const u of list) {
    const last = out[out.length - 1];
    if (last && last.date === u.date) last.items.push(u);
    else out.push({ date: u.date, items: [u] });
  }
  return out;
}

/** "Tuesday, October 13" — dates are calendar days, read without a time zone. */
export function dayLabel(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', year: y === new Date().getFullYear() ? undefined : 'numeric', timeZone: 'UTC' });
}
