// The help guides — one source for the app's help sheet and the site's
// /help pages (site/scripts/build-help.mjs). Short task guides, each step a
// thing on the screen today; **bold** is a button or screen name as the app
// shows it. Nothing here describes a feature that isn't live: AI features
// stay out until they're switched on for everyone, and card payments say
// they're coming. Checked by app/scripts/help.test.mjs.

export const GROUPS = ['Getting started', 'Quotes and jobs', 'Getting paid', 'Your crew', 'Customers', 'Your books'];

// On a phone, five screens are in the bar at the bottom; everything else is
// under your initials at the top right. Said once, on the index.
export const FINDING = 'On a phone, **Home**, **Calendar**, **Jobs**, **Money** and **Comms** are along the bottom. Clients, Quotes, Leads, Crew, Profit and Settings are under your initials at the top right. On a computer they’re all in the menu on the left.';

export const ARTICLES = [
  // ── Getting started ──────────────────────────────────────────────────────
  {
    slug: 'set-up-your-business', group: 'Getting started',
    title: 'Set up your business',
    summary: 'Your name, contact details, trade and tax — what customers see on every quote and invoice.',
    keywords: ['setup', 'settings', 'business name', 'address', 'phone', 'contact', 'start', 'first'],
    open: { label: 'Open Business details', path: '/settings?s=set-business' },
    steps: [
      'Go to **Settings** → **Business details**. Put in your business name, phone, email, address and e-transfer address — what you save is what customers see on quotes, invoices and texts.',
      'Your trade was set when you signed up, and your price book started from it. Under **Your trade** you can change the words the app uses for your crew and your work — prices aren’t touched.',
      'Under **Tax**, pick **Where you work**. It sets the tax rate, what the tax is called and your time zone. Not registered for GST/HST yet? Turn off **Add tax by default**.',
      'Then set your prices (see **Set your prices**) and you’re ready to quote.'
    ],
    tips: ['Everything here can be changed later; past quotes and invoices keep what they were sent with.']
  },
  {
    slug: 'phone-alerts', group: 'Getting started',
    title: 'Alerts on your phone',
    summary: 'New leads, quote answers and the Monday brief on your phone, even with the app closed.',
    keywords: ['alerts', 'notifications', 'push', 'buzz', 'monday brief', 'brief', 'quiet hours', 'weekly', 'summary'],
    open: { label: 'Open Push notifications', path: '/settings?s=set-push' },
    steps: [
      'Go to **Settings** → **Push notifications** and turn on **Push when the app is closed**. Your phone asks once — say yes.',
      'Each kind of alert has its own switch — **New leads**, **Quotes**, **Monday brief** and the rest. Turn off what you don’t want.',
      'Set **Quiet hours**. Nothing buzzes between them; it all waits in the app for the morning.',
      'On an iPhone, put CrewDocket on your home screen first (see **Put it on your home screen**) — Apple only sends alerts to the installed app.'
    ],
    tips: ['The **Monday brief** comes Monday morning: last week’s jobs and money in, anything not marked done, this week’s bookings, what’s owed and the quotes waiting. A quiet week sends nothing.']
  },
  {
    slug: 'import-your-customers', group: 'Getting started',
    title: 'Bring your customers over',
    summary: 'Import a CSV from Jobber, Housecall Pro, QuickBooks, Google Contacts or a spreadsheet.',
    keywords: ['import', 'csv', 'jobber', 'housecall', 'quickbooks', 'spreadsheet', 'contacts', 'move', 'switch'],
    open: { label: 'Open Clients', path: '/clients' },
    steps: [
      'Export your client list from your old system as a CSV file.',
      'Go to **Clients** → **Import** and pick the file.',
      'Columns are matched by their names — names, phones, emails, billing or service address, notes. You see who’s coming in before anything is saved.',
      'Tap **Add** to bring them in. Anyone already here with the same phone number or email is skipped.'
    ],
    tips: [
      'Nobody is texted or emailed when you import.',
      'Columns that don’t match anything go into that customer’s notes, so nothing you kept is lost.'
    ]
  },
  {
    slug: 'set-your-prices', group: 'Getting started',
    title: 'Set your prices',
    summary: 'Your price book: the services you sell and what you charge for each.',
    keywords: ['price book', 'prices', 'rates', 'services', 'catalog', 'raise prices', 'increase'],
    open: { label: 'Open Price book', path: '/settings?s=set-pricebook' },
    steps: [
      'Go to **Settings** → **Price book**. It starts with your trade’s usual services.',
      'Type each price — **Next** on the keyboard moves to the next service. Tap a name to rename it, or **⋯** to move or remove it. Add your own at the bottom.',
      'Tap **Save prices**. New quotes pick lines from this list; quotes already sent don’t change.',
      'Putting prices up for the season? **Raise prices** in the same section raises the book — and, if you choose, your regular customers’ plans — by the percent you set, with a preview first.'
    ],
    tips: []
  },

  // ── Quotes and jobs ──────────────────────────────────────────────────────
  {
    slug: 'send-a-quote', group: 'Quotes and jobs',
    title: 'Send a quote',
    summary: 'Build it from your price book, send it by text or email, and see when it’s opened.',
    keywords: ['quote', 'estimate', 'proposal', 'send', 'accept', 'template', 'templates'],
    open: { label: 'Open Sales', path: '/sales' },
    steps: [
      'Tap **Quick add** → **New quote**, or open the customer in **Clients** and tap **New quote** there. New customer? Type their name in the client box and tap **Add**.',
      'Tap services under **Add a service** — each comes in at your price. Quote the same job often? **Save as template**, and the next new quote offers it under **Start from a template**.',
      'Under **Send**, tap **Text quote** or **Email it**. Text opens the message on your phone with the link already in it; **Copy the quote link** puts it anywhere else.',
      'The customer opens a page with your quote and an **Accept** button. You see when it’s opened and when it’s accepted.',
      'If they say yes on the phone instead, tap **Mark accepted**.'
    ],
    tips: ['**Quotes** → **Follow up** lists quotes that were opened and went quiet, so you know who to call.']
  },
  {
    slug: 'book-a-job', group: 'Quotes and jobs',
    title: 'Book a job',
    summary: 'Put work on the calendar and give it to someone on your crew.',
    keywords: ['job', 'book', 'schedule', 'calendar', 'assign', 'crew', 'new job'],
    open: { label: 'Open Calendar', path: '/calendar' },
    steps: [
      'Tap **Quick add** → **New job**, or pick a day on the **Calendar** and tap **Book**.',
      'Choose the customer, the service and the time. Prices come from your price book — a service priced per window or per square foot asks **How many** and works out the total.',
      'Pick who’s doing it. It shows on their phone under **Today**.',
      'On the day, the job steps through **On my way**, **I’m here**, **Start** and **Mark done** — marking it done makes the invoice.'
    ],
    tips: ['Each job has a checklist of what “done” means for that service, ticked off on the phone.']
  },
  {
    slug: 'move-a-rain-day', group: 'Quotes and jobs',
    title: 'Move a rain day',
    summary: 'Move a whole day of jobs at once, with each customer’s text already written.',
    keywords: ['rain', 'weather', 'move', 'reschedule', 'postpone', 'day', 'snow'],
    open: { label: 'Open Calendar', path: '/calendar' },
    steps: [
      'On the **Calendar**, pick the day and tap **Move day**. When the forecast is poor, **Home** offers to move that day’s jobs too.',
      'Pick the jobs and the day they move to. Each day shows its forecast and how many jobs are already on it; the first clear working day is picked for you.',
      'Move them. Every job keeps its time and crew.',
      'Each customer’s text is already written — tap **Text** beside each one to send it from your phone.'
    ],
    tips: ['Nothing is sent by itself; you send each text.']
  },
  {
    slug: 'regular-customers', group: 'Quotes and jobs',
    title: 'Regular customers',
    summary: 'Put a customer on a plan — every two weeks, monthly, seasonal — and book each visit in one tap.',
    keywords: ['recurring', 'plan', 'regular', 'repeat', 'subscription', 'weekly', 'biweekly', 'monthly'],
    open: { label: 'Open Clients', path: '/clients' },
    steps: [
      'Open the customer and tap **Set up recurring**. If they’ve had a few visits already, it offers **Set up from their history**.',
      'Set how often, the price per visit, the crew and the usual day.',
      'When a visit is due, it shows on **Home**. Booking it is one tap.'
    ],
    tips: ['A plan never books on its own — you decide each visit.']
  },
  {
    slug: 'photos-and-sign-off', group: 'Quotes and jobs', crew: true,
    title: 'Job photos and sign-off',
    summary: 'Before-and-after photos on the job, and the customer’s signature when it’s done.',
    keywords: ['photos', 'pictures', 'before', 'after', 'signature', 'sign off', 'sign-off', 'proof'],
    open: { label: 'Open Jobs', path: '/jobs' },
    steps: [
      'Open the job and tap **Take photo** (or **Choose** to pick from the phone). Location data is stripped out before they’re stored.',
      'The photos sit under the total on the customer’s invoice. To leave them off one, open the invoice → **Actions** → **Hide job photos from their invoice**.',
      'When the work is done, tap **Get their sign-off** and hand the customer the phone. Their name and signature go on the job and on their invoice.'
    ],
    tips: []
  },

  // ── Getting paid ─────────────────────────────────────────────────────────
  {
    slug: 'send-an-invoice', group: 'Getting paid',
    title: 'Send an invoice',
    summary: 'Marking a job done makes the invoice; send it by text or email.',
    keywords: ['invoice', 'bill', 'send', 'receipt', 'pdf', 'print'],
    open: { label: 'Open Invoices', path: '/invoices' },
    steps: [
      'Open the job and tap **Mark done**. The invoice is made from the job’s lines.',
      'Invoices not sent yet show on **Home**. Open one and, under **Send**, tap **Text invoice** or **Email it** — or **Copy link**.',
      'The customer opens a page with the invoice, how to pay you, and the job photos.',
      '**Print / Save PDF** gives you a paper or PDF copy.'
    ],
    tips: ['Turn on card payments in **Settings → Card payments** and any invoice can carry a Pay by card link. E-transfer details always show too.']
  },
  {
    slug: 'record-a-payment', group: 'Getting paid',
    title: 'Record a payment',
    summary: 'Mark an invoice paid by e-transfer, cash, cheque or card — and match a pile of e-transfers at once.',
    keywords: ['paid', 'payment', 'e-transfer', 'etransfer', 'interac', 'cash', 'cheque', 'card', 'owing', 'unpaid'],
    open: { label: 'Open Invoices', path: '/invoices' },
    steps: [
      'Open the invoice and tap **Mark paid…**, then how they paid: **E-transfer**, **Cash**, **Cheque** or **Card**.',
      'Paid on the spot? After **Mark done**, tap how they paid right on the job.',
      'Lots of e-transfers to catch up on? **Invoices** → **Match e-transfers**: paste the Interac emails, check the matches, approve.',
      'Marked by mistake? **Unmark paid** on the invoice.'
    ],
    tips: ['**Invoices** → **Unpaid** is everyone who owes you, and the **Chase queue** lists who to follow up with.']
  },

  // ── Your crew ────────────────────────────────────────────────────────────
  {
    slug: 'add-your-crew', group: 'Your crew',
    title: 'Add your crew',
    summary: 'Give each person their own sign-in — no shared password — and set how they’re paid.',
    keywords: ['crew', 'team', 'employee', 'staff', 'invite', 'add', 'sign in', 'pay', 'helper'],
    open: { label: 'Open Crew', path: '/crew' },
    steps: [
      'Go to **Crew** → **Add a person**. Put in their name, pick their role, and set how they’re paid — a share of each job or by the hour.',
      'You get a link and a six-digit code. Send it to them; they open it and they’re in — no password to remember.',
      'Codes work once and last a week. New phone? Open them in **Crew** and give them a new code.',
      'Their pay adds up as jobs are marked done, and they see it under **My Pay**. Change their rate any time from their page in **Crew**; jobs already done keep the rate they were paid at.'
    ],
    tips: ['When someone leaves, remove them and they can’t sign back in.']
  },
  {
    slug: 'home-screen', group: 'Your crew', crew: true,
    title: 'Put it on your home screen',
    summary: 'CrewDocket opens full-screen from an icon, like any other app — nothing to download from a store.',
    keywords: ['install', 'home screen', 'app', 'iphone', 'android', 'download', 'icon', 'alerts', 'notifications', 'store'],
    open: { label: 'Open Home', path: '/dashboard' },
    steps: [
      'On an iPhone, open CrewDocket in Safari, tap **Share**, then **Add to Home Screen**.',
      'On Android, open it in Chrome. Inside CrewDocket, this guide (in Help) often has an **Install CrewDocket on this phone** button — tap it. If not, tap Chrome’s ⋮ menu, then “Install app” or “Add to Home screen”.',
      'From then on, tap the icon. It opens full-screen, stays signed in, and on an iPhone it’s what lets CrewDocket send you alerts.'
    ],
    tips: ['Everyone on the crew does this once, on their own phone.']
  },
  {
    slug: 'calendar-sync', group: 'Your crew', crew: true,
    title: 'Jobs in your phone’s calendar',
    summary: 'Every job in Google, Apple or Outlook Calendar — each crew member sees just theirs.',
    keywords: ['calendar', 'google', 'apple', 'outlook', 'ical', 'sync', 'subscribe', 'phone calendar'],
    open: { label: 'Open Calendar', path: '/calendar' },
    steps: [
      'On the **Calendar**, tap **Phone calendar**.',
      'Pick **Apple Calendar** (iPhone, iPad, Mac) or **Google Calendar** (Android, or any browser). For Outlook, tap **Copy the link** and subscribe from the URL.',
      'Each person on the crew does the same on their own phone and sees only their jobs.'
    ],
    tips: ['Calendar apps check for changes on their own schedule — usually every few hours — so a job moved this morning may take a while to move there.']
  },

  // ── Customers ────────────────────────────────────────────────────────────
  {
    slug: 'customer-page', group: 'Customers',
    title: 'Your customer’s own page',
    summary: 'One link with their visits, bills and quotes — where they can ask for another day or book again.',
    keywords: ['customer page', 'portal', 'hub', 'their page', 'link', 'change day', 'book again'],
    open: { label: 'Open Clients', path: '/clients' },
    steps: [
      'Open the customer and tap **Their page**. The link is ready to send.',
      'They see what’s coming up, past visits with photos, what they owe, and open quotes.',
      'They can ask for a different day — picking from days you have room on — or book past work again. You answer from **Home** with a tap.'
    ],
    tips: ['Nothing they ask for lands on the schedule until you say yes.']
  },
  {
    slug: 'request-form', group: 'Customers',
    title: 'Take requests online',
    summary: 'A request form for your website, Google profile and Facebook — every request lands in Leads.',
    keywords: ['request form', 'website', 'leads', 'online', 'booking', 'enquiry', 'form', 'google', 'facebook'],
    open: { label: 'Open Sales', path: '/sales' },
    steps: [
      'Go to **Leads** → **Request form** and copy the link.',
      'Put it on your website, your Google business profile and Facebook. No website? The link is a page of its own.',
      'Each request arrives in **Leads** with what they asked for. Call, text or quote from there.',
      'To let customers pick a day when they accept a quote, turn on **Settings** → **Online booking**. Their pick comes to you as a request; you book it with a tap.'
    ],
    tips: []
  },
  {
    slug: 'referrals', group: 'Customers',
    title: 'Customers who send you work',
    summary: 'Give every customer a link to send a friend, and get reminded to thank them.',
    keywords: ['referral', 'refer', 'friend', 'word of mouth', 'reward', 'thank'],
    open: { label: 'Open Referrals', path: '/settings?s=set-referrals' },
    steps: [
      'Go to **Settings** → **Referrals** and turn it on. Say what the friend gets, if anything.',
      'Each customer’s page gets a **Send a friend** link of its own.',
      'When a friend asks for a quote through it, the request says who sent them. When the friend books, **Home** reminds you to thank the customer.'
    ],
    tips: []
  },

  // ── Your books ───────────────────────────────────────────────────────────
  {
    slug: 'expenses-and-profit', group: 'Your books',
    title: 'Expenses and profit',
    summary: 'Log fuel, materials and dump fees; see what’s left after the crew and costs.',
    keywords: ['expense', 'receipt', 'fuel', 'gas', 'materials', 'profit', 'costs', 'money'],
    open: { label: 'Open Profit', path: '/admin' },
    steps: [
      'Tap **Quick add** → **Log expense**. Put in what it cost, what it was for, and the tax on the receipt if there was any.',
      '**Profit** shows what came in, what the crew earned, what you spent and what’s left — by week, by month and by job.'
    ],
    tips: []
  },
  {
    slug: 'sales-tax', group: 'Your books',
    title: 'Sales tax at filing time',
    summary: 'The tax you charged, the tax you paid on expenses, and the CSV for your bookkeeper.',
    keywords: ['tax', 'hst', 'gst', 'qst', 'pst', 'filing', 'cra', 'return', 'bookkeeper', 'accountant', 'csv'],
    open: { label: 'Open Profit', path: '/admin' },
    steps: [
      'Check **Where you work** under **Settings** → **Tax** — it sets the rate on new quotes and invoices.',
      'At filing time, open **Profit** and pick the period. It shows the tax on every invoice dated in it, paid or not, and your sales before tax.',
      'The tax on expenses you logged is shown as credits, so you see what’s actually owed.',
      'Export the invoices and expenses as CSV for your bookkeeper.'
    ],
    tips: []
  },
  {
    slug: 'keep-a-copy', group: 'Your books',
    title: 'Keep a copy of your records',
    summary: 'Save your clients, jobs, quotes, invoices and settings to your own device.',
    keywords: ['backup', 'export', 'download', 'copy', 'data', 'records', 'leave'],
    open: { label: 'Open Backup', path: '/settings?s=set-backup' },
    steps: [
      'Go to **Settings** → **Keep a copy**. It lists what goes in the file and how many records.',
      'Tap **Save a copy**. One readable file saves to the device you’re on: clients, jobs, invoices, quotes, leads, crew pay and your settings.'
    ],
    tips: ['Job photos and text-message history aren’t in the file. It’s a copy of the moment you tap, so take a fresh one when it matters.']
  }
];

const bySlug = new Map(ARTICLES.map((a) => [a.slug, a]));
export const article = (slug) => bySlug.get(String(slug || '')) || null;

/** Where each app screen points its help first. */
export const ROUTE_HELP = {
  '/dashboard': ['book-a-job', 'send-an-invoice', 'regular-customers'],
  '/calendar': ['book-a-job', 'move-a-rain-day', 'calendar-sync'],
  '/jobs': ['book-a-job', 'photos-and-sign-off', 'send-an-invoice'],
  '/invoices': ['send-an-invoice', 'record-a-payment'],
  '/clients': ['import-your-customers', 'customer-page', 'regular-customers'],
  '/sales': ['send-a-quote', 'request-form', 'set-your-prices'],
  '/crew': ['add-your-crew', 'calendar-sync'],
  '/admin': ['expenses-and-profit', 'sales-tax'],
  '/settings': ['set-up-your-business', 'set-your-prices', 'keep-a-copy']
};

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const WORDS = new Set(['how', 'do', 'i', 'to', 'a', 'an', 'the', 'my', 'me', 'can', 'is', 'of', 'on', 'in', 'for', 'and', 'with', 'what', 'where', 'get', 'set']);

/** The guides matching what someone typed, best first. */
export function searchHelp(q, limit = 5) {
  const words = norm(q).split(' ').filter((w) => w.length > 1 && !WORDS.has(w));
  if (!words.length) return [];
  const scored = [];
  for (const a of ARTICLES) {
    const title = norm(a.title), keys = a.keywords.map(norm), body = norm(a.summary + ' ' + a.steps.join(' '));
    let score = 0, hit = 0;
    for (const w of words) {
      let s = 0;
      if (keys.some((k) => k === w || k.split(' ').includes(w))) s = 6;
      else if (title.split(' ').some((t) => t.startsWith(w))) s = 5;
      else if (keys.some((k) => k.startsWith(w))) s = 4;
      else if (w.length > 3 && body.includes(w)) s = 1;
      if (s) hit++;
      score += s;
    }
    if (hit && score >= 4) scored.push({ a, score: score + hit * 2 });
  }
  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, limit).map((x) => x.a);
}

/** The text in runs, bold or not — the app renders these without any HTML. */
export function parts(s) {
  return String(s || '').split(/\*\*([^*]+)\*\*/).map((t, i) => ({ t, b: i % 2 === 1 })).filter((p) => p.t);
}

/** **bold** → <b>, everything else escaped. For the site's pages. */
export function richText(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
}
