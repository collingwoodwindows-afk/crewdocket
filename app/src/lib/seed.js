// ─── SANDBOX SEED DATA ──────────────────────────────────────────────────────
// Synthetic dataset that mirrors the real cwc/data + cwc/quotes schema EXACTLY
// (field names, enum values, cross-collection relationships) but contains ZERO
// real customer data — every name, phone, email and address here is invented.
//
// Loaded ONLY in DEMO mode, and ONLY via dynamic import() so this whole chunk
// is tree-shaken out of the production bundle. Deterministic (fixed PRNG seed)
// so the sandbox renders identically on every load — stable for screenshots and
// side-by-side redesign comparisons. Dates are anchored to the real "today" at
// load time so the Today / Upcoming / Done buckets always line up.
//
// ═══════════════════════════════════════════════════════════════════════════
// FOUR SEEDS, ONE MODULE — and why
// ═══════════════════════════════════════════════════════════════════════════
// `buildSeed()` is the only entry point the store knows about
// (store.svelte.js:1032 destructures exactly that name). It dispatches on
// `SEED_MODE` from demo.js, which is `'book'` unless something sets
// VITE_DEMO_SEED. So `npm run dev` is byte-identical to what it has always
// been, and the two new shapes are opt-in:
//
//   book     fullBookSeed()  — 36 clients, ~80 jobs, invoices, quotes, crew
//                              ledger. THE ANONYMOUS SANDBOX. Depth is the
//                              point: nothing here is the visitor's, so a
//                              shallow workspace would show them nothing.
//   starter  starterSeed()   — ONE client, TWO stops tomorrow. What gets
//                              written into a REAL new operator's workspace.
//                              A wall of fake data in a book that is supposed
//                              to be yours reads as a screenshot; two stops
//                              read as "this is nearly mine".
//   empty    blankSeed()     — zero rows. The fresh-workspace fixture. This is
//                              the one that had never existed: DEMO used to be
//                              unconditional in dev, so `npm run dev` could not
//                              talk to a real Firestore and no one had ever
//                              booted this app against a genuinely empty
//                              database. Every day-one empty state, and
//                              Onboarding.svelte's `empty-db` branch, had — as
//                              far as the code could tell — never executed.
//                              `npm run try:fresh` boots it;
//                              `npm run test:fresh` walks all 14 routes on it.
//   demo     demoWorkspaceSeed() — THE PRODUCT DEMO. A small, complete,
//                              INVENTED window-cleaning company (Riverside
//                              Window Care) with its own identity block, its
//                              own crew and roughly three months of history.
//                              `book` borrows the live business's vocabulary
//                              because nothing in it is the visitor's; `demo`
//                              deliberately does not, because the visitor here
//                              is a PROSPECT and the first question a prospect
//                              asks a multi-tenant product is whose data they
//                              are looking at. Sized and shaped so
//                              `clearDemo()` can remove every row of it —
//                              see THE CLEARABILITY BUDGET below.
//                              `node scripts/demo-workspace.test.mjs` pins it.
//
// ── THE DEMO STAMP ─────────────────────────────────────────────────────────
// EVERY row this module produces carries `demo: true`. That flag is the named
// cross-scope contract: it is what `clearDemo()` filters on, and it is the only
// thing standing between a starter sliver and an operator invoicing a sample
// client for real. Phone numbers use the 555-01xx range reserved for fiction
// and emails use example.com (RFC 2606), so a mis-tap cannot dial or mail a
// stranger.
//
// ── RATES ARE NOT INVENTED ─────────────────────────────────────────────────
// The starter sliver's stops carry `total: 0`. trades.js is deliberate that
// window cleaning is the only trade with real prices (they are catalog.js's
// compiled CATALOG — the live business's actual price list) and every other
// pack ships `rate: null`. Writing a plausible-looking number into a stranger's
// workspace would be inventing their prices for them. A zero here is a stop
// waiting for its price, which is the first real thing the operator does.

import { SEED_MODE } from './demo.js';
import { allowedDrop, sessionBudget } from './data/core.js';
import { TRADES, DEFAULT_TRADE_KEY } from './trades.js';
import { tradeServices, tradePricing } from './tradePacks.js';
import { pricingFromServices } from './catalog.js';

// Riverside's own prices — invented for the demo business, like everything
// else about it. The product ships no rates; a real business sets its own.
const DEMO_RATES = Object.freeze({
  'wc-int': 6, 'wc-ext': 7, 'wc-both': 12, gutters: 175, eaves: 175,
  pressure: 110, softwash: 275, screens: 3, tracks: 3, skylights: 35,
  postcon: 85, commercial: 95, 'minimum-visit': 120
});
function demoPricing() {
  return pricingFromServices(
    tradeServices('window-cleaning').map((s) => ({ ...s, rate: DEMO_RATES[s.key] }))
  ).pricing;
}

/** What a business's settings hold the moment signup creates it: its trade
 *  and that trade's services, unpriced (functions/lib/orgs.js planOrg). */
function freshSettings(tradeKey = DEFAULT_TRADE_KEY) {
  const key = Object.prototype.hasOwnProperty.call(TRADES, tradeKey) ? tradeKey : DEFAULT_TRADE_KEY;
  return { trade: { key }, pricing: JSON.parse(JSON.stringify(tradePricing(key))) };
}

/** The field every seeded row carries. The contract, in one place. */
export const DEMO_FLAG = 'demo';

/** Stamp `demo: true` on every row of an array. Returns the same array. */
function stampDemo(rows) {
  if (!Array.isArray(rows)) return rows;
  for (const r of rows) { if (r && typeof r === 'object') r[DEMO_FLAG] = true; }
  return rows;
}

/** Stamp every array on a cwc/data-shaped doc. */
function stampDoc(data) {
  for (const v of Object.values(data)) stampDemo(v);
  return data;
}

// Deterministic PRNG (mulberry32) — fixed seed ⇒ identical data every run.
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─── pools (all invented) ───
const FIRST = ['James','Mary','Robert','Linda','Michael','Patricia','David','Jennifer','Wendy','Susan','Daniel','Karen','Paul','Nancy','Mark','Lisa','Brian','Sandra','Kyle','Donna','George','Carol','Edward','Ruth','Ronald','Sharon','Anthony','Michelle','Kenneth','Laura','Gregory','Diane','Frank','Heather','Raymond','Cynthia'];
const LAST  = ['Marsh','Caldwell','Whitfield','Brennan','Holloway','Abernathy','Lockhart','Sinclair','Pemberton','Hartley','Ashford','Donnelly','Fairbanks','Kowalski','Mercer','Ridley','Stamford','Vance','Ainsworth','Bramble','Crandall','Ellery','Frobisher','Garrick','Hawkridge','Ingleby','Jardine','Kingsley','Lambourne','Maddox','Norcross','Oakley','Prendergast','Quill','Radcliffe','Thornton'];
const STREETS = ['Birch View Trail','Sixth Street','Maple Lane','Pine Ridge Rd','Alder Cres','Heron Dr','Willow Cres','Silver Glen Blvd','Cranberry Trail','Fox Hollow Rd','Ridge Rd','Quarry Lane','Sunset Blvd','Harbour St','Orchard Way','Mill Pond Pkwy','Wharf St','Stewart Rd','Cedar St','Escarpment Cres','Fairway Cres','High St','Balsam St','Linden Ave','Spruce Crt'];
const TOWNS = ['Riverbend','Fairhaven','Eastport','Millgrove','Cedar Point','Lakeview','Stonebridge'];
const SERVICES = ['Exterior Windows','Interior + Exterior Windows','Full service — windows, tracks & screens','Eavestrough cleaning','Window + gutter package','Post-construction window clean','Storefront glass','Skylights + hard-to-reach glass','Screens + tracks','Pressure washing + windows'];
const CLEANERS = ['Marcus','Priya','Tomas','Ana'];
const CLEANER_PCT = { marcus: 0.30, ana: 0.30, jordan: 0.35, priya: 0.30, tomas: 0.25, dana: 0 };
const COMPLETION_NOTES = ['All glass streak-free, screens wiped.','Customer home, very happy.','Gate code 4821, back deck access.','Hard water spots on south side — flagged.','Tracks vacuumed, sills wiped down.','Two storm windows reseated.',''];
const SUBJECTS = ['Hi, looking for a quote on exterior windows','Eavestroughs overflowing — can you help?','Referred by a neighbour, need full service','Storefront needs weekly glass cleaning','Spring clean for a 2-storey','Post-reno construction clean-up'];

function pctFor(name) { return CLEANER_PCT[String(name || '').toLowerCase().trim()] ?? 0.30; }
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * THE ENTRY POINT. `store.svelte.js`'s startDemoSubscription() calls this with
 * no arguments, so the default IS the behaviour — and the default is `'book'`,
 * exactly what this module has always returned.
 *
 * @param {'book'|'starter'|'empty'} [mode]
 * @returns {{ data: object, quotes: object }} a cwc/data + cwc/quotes pair
 */
export function buildSeed(mode = SEED_MODE) {
  if (mode === 'empty') return blankSeed();
  if (mode === 'starter') return starterSeed();
  if (mode === 'demo') return demoWorkspaceSeed();
  return fullBookSeed();
}

export function fullBookSeed() {
  const rand = makeRng(0xC0FFEE);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const randint = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

  // Date anchor — real today, so Today/Upcoming/Done buckets always align.
  const TODAY = new Date();
  TODAY.setHours(12, 0, 0, 0);
  const dayMs = 86_400_000;
  const iso = (offsetDays) => {
    const d = new Date(TODAY.getTime() + offsetDays * dayMs);
    return d.toISOString().slice(0, 10);
  };
  const ts = (offsetDays, hour = 10) => {
    const d = new Date(TODAY.getTime() + offsetDays * dayMs);
    d.setHours(hour, randint(0, 59), 0, 0);
    return d.toISOString();
  };

  // ─── CLIENTS ───
  const TYPES = ['recurring', 'recurring', 'one-time', 'one-time', 'client', 'recurring', 'commercial'];
  const clients = [];
  const usedNames = new Set();
  for (let i = 0; i < 36; i++) {
    let first = pick(FIRST), last = pick(LAST), name = `${first} ${last}`;
    let guard = 0;
    while (usedNames.has(name) && guard++ < 12) { first = pick(FIRST); last = pick(LAST); name = `${first} ${last}`; }
    usedNames.add(name);
    const id = 401 + i;
    const town = pick(TOWNS);
    const type = i < 30 ? pick(TYPES) : (i < 33 ? 'commercial' : 'lead');
    const soldBy = rand() < 0.32 ? pick(['dana-direct', 'dana-online']) : 'admin';
    clients.push({
      id,
      name,
      phone: `705-${randint(200, 899)}-${randint(1000, 9999)}`,
      phoneE164: `+1705${randint(2000000, 8999999)}`,
      email: `${first}.${last}@example.com`.toLowerCase(),
      address: `${randint(8, 980)} ${pick(STREETS)}, ${town}, ON`,
      service: pick(SERVICES),
      type,
      soldBy,
      notes: '',
      total: 0,                 // filled from jobs below
      lastServiceDate: null,    // filled below
      lastInvoiceNum: null,
      lastInvoicePayStatus: null,
      lastInvoicePayMethod: null,
      createdAt: ts(-randint(40, 760))
    });
  }
  const realClients = clients.filter(c => c.type !== 'lead' && c.type !== 'commercial');

  // ─── JOBS ───
  const jobs = [];
  let jobId = 2200;
  const TIMES = ['08:00', '09:00', '10:00', '11:00', '13:00', '14:00', '15:00'];
  const newJob = (offsetDays, status) => {
    const client = pick(realClients);
    const cleaner = pick(CLEANERS);
    const total = randint(12, 62) * 10;       // $120–$620 in $10 steps
    const soldBy = client.soldBy !== 'admin' && rand() < 0.7 ? client.soldBy : (rand() < 0.18 ? pick(['dana-direct', 'dana-online']) : 'admin');
    const id = jobId++;
    const j = {
      id,
      clientId: client.id,
      date: iso(offsetDays),
      time: pick(TIMES),
      dur: pick([2, 2, 2, 3]),
      service: client.service,
      cleaner,
      total,
      status,
      soldBy,
      payStatus: 'unpaid',
      payMethod: null,
      paid: false,
      paidAt: null,
      cashCollector: null,
      cleanerPayout: round2(total * pctFor(cleaner)),
      cleanerPctApplied: pctFor(cleaner),
      rating: 0,
      notes: '',
      completionNotes: '',
      invoiceNum: null,
      sortOrder: id,
      createdAt: ts(offsetDays - randint(3, 20)),
      createdBy: 'Jordan',
      lastEditedAt: ts(offsetDays),
      lastEditedBy: 'Jordan'
    };
    return j;
  };

  // Past — mostly done. Mix of paid methods; some cash collected by Dana (the
  // \"Dana drove out after the job and pocketed the cash" case) and some by the
  // cleaner. A few done-but-unpaid to feed the AR / outstanding views.
  for (let k = 0; k < 46; k++) {
    const off = -randint(1, 150);
    const j = newJob(off, 'done');
    j.completionNotes = pick(COMPLETION_NOTES);
    j.rating = rand() < 0.5 ? 5 : (rand() < 0.5 ? 4 : 0);
    const paidRoll = rand();
    if (paidRoll < 0.82) {
      j.paid = true;
      j.payStatus = 'paid';
      j.paidAt = ts(off + randint(0, 4));
      const method = pick(['etransfer', 'etransfer', 'cash', 'cheque']);
      j.payMethod = method;
      if (method === 'cash') {
        // ~45% of cash jobs: Dana went out and collected (kept the cash →
        // deducted from his sales pay). Otherwise the cleaner collected.
        j.cashCollector = rand() < 0.45 ? 'Dana' : j.cleaner;
      }
    }
    jobs.push(j);
  }
  // Today — a few confirmed jobs on the books.
  for (let k = 0; k < 3; k++) { jobs.push(newJob(0, 'confirmed')); }
  // Upcoming — scheduled / confirmed.
  for (let k = 0; k < 22; k++) {
    jobs.push(newJob(randint(1, 35), rand() < 0.6 ? 'scheduled' : 'confirmed'));
  }

  // ─── INVOICES ───
  // Built from done jobs (auto-created on completion) + a couple manual ones.
  const invoices = [];
  let invNum = 1050;
  const doneJobs = jobs.filter(j => j.status === 'done');
  for (const j of doneJobs) {
    if (rand() < 0.45 && invoices.length >= 6) continue; // not every done job is invoiced
    const client = clients.find(c => c.id === j.clientId);
    const sub = j.total;
    const hst = round2(sub * 0.13);
    const grand = round2(sub + hst);
    const num = invNum++;
    const paid = j.paid;
    // A handful intentionally overdue (issued long ago, still unpaid).
    const issuedOff = j.date ? Math.round((new Date(j.date + 'T12:00:00') - TODAY) / dayMs) : -10;
    const inv = {
      id: num,
      num,
      clientId: j.clientId,
      jobId: j.id,
      date: j.date,
      service: j.service,
      items: [{ desc: j.service, price: sub, qty: 1 }],
      total: sub,
      hst,
      grand,
      payStatus: paid ? 'paid' : 'unpaid',
      payMethod: j.payMethod,
      paid,
      paidAt: j.paidAt,
      cashCollector: j.cashCollector,
      autoCreated: true,
      billToName: client?.name || '',
      billToAddress: client?.address || '',
      billToPhone: client?.phone || '',
      billToEmail: client?.email || '',
      notes: '',
      shared: rand() < 0.3
    };
    j.invoiceNum = num;
    j.payStatus = inv.payStatus;
    invoices.push(inv);
    if (invoices.length >= 28) break;
  }

  // ─── back-fill client lifetime totals + last-service rollups ───
  for (const c of clients) {
    const cj = jobs.filter(j => j.clientId === c.id && j.status === 'done');
    c.total = round2(cj.reduce((s, j) => s + (Number(j.total) || 0), 0));
    const last = cj.map(j => j.date).sort().pop() || null;
    c.lastServiceDate = last;
    const ci = invoices.filter(i => i.clientId === c.id).sort((a, b) => String(a.date).localeCompare(String(b.date))).pop();
    if (ci) {
      c.lastInvoiceNum = ci.num;
      c.lastInvoicePayStatus = ci.payStatus;
      c.lastInvoicePayMethod = ci.payMethod;
    }
  }

  // ─── LEADS (on-disk: formspreeLeads) ───
  const LEAD_STATUS = ['new', 'new', 'quoted', 'quoted', 'booked', 'won', 'lost'];
  const formspreeLeads = [];
  for (let i = 0; i < 14; i++) {
    const first = pick(FIRST), last = pick(LAST);
    const status = LEAD_STATUS[i % LEAD_STATUS.length];
    const source = pick(['web', 'web', 'direct', 'referral']);
    const off = -randint(0, 40);
    const quoted = status === 'quoted' || status === 'booked' || status === 'won';
    const total = quoted ? randint(18, 90) * 10 : 0;
    formspreeLeads.push({
      id: 9000 + i,
      name: `${first} ${last}`,
      phone: `705-${randint(200, 899)}-${randint(1000, 9999)}`,
      email: `${first}.${last}@example.com`.toLowerCase(),
      address: `${randint(8, 980)} ${pick(STREETS)}, ${pick(TOWNS)}, ON`,
      service: pick(SERVICES),
      message: pick(SUBJECTS),
      status,
      total,
      source,
      sourceForm: source === 'web' ? 'website-contact' : null,
      webLead: source === 'web',
      assignedTo: source === 'web' && rand() < 0.7 ? 'Dana' : null,
      assignedAt: source === 'web' ? ts(off) : null,
      soldBy: quoted ? pick(['dana-direct', 'dana-online']) : null,
      quotedAt: quoted ? ts(off + 1) : null,
      sentAt: quoted ? ts(off + 1) : null,
      wonAt: status === 'won' ? ts(off + 3) : null,
      lostAt: status === 'lost' ? ts(off + 5) : null,
      lostReason: status === 'lost' ? pick(['Went with a cheaper quote', 'No response', 'Out of service area']) : null,
      lastContacted: ts(off + 1),
      matchedClientId: status === 'booked' || status === 'won' ? pick(realClients).id : null,
      createdAt: ts(off),
      dateReceived: ts(off)
    });
  }

  // ─── COMMERCIAL PROJECTS (4, across the stage spectrum) ───
  const commercialJobs = [
    {
      id: 7001, clientId: clients.find(c => c.type === 'commercial')?.id || 433,
      projectName: 'Cranberry Resort — atrium glass', contactCompany: 'Cranberry Resort',
      contactName: 'Operations Mgr', contactEmail: 'ops@cranberryresort.example.com', contactPhone: '705-445-0100',
      siteAddress: '19 Keel Ave, Riverbend, ON', stage: 'active',
      scheduleStart: iso(-2), scheduleEnd: iso(3), daysCount: 6, crewSize: 3,
      assignedCleaners: ['Marcus', 'Priya', 'Tomas'],
      preTaxTotal: 12500, taxTotal: 1625, contractAmount: 12500, amount: 12500, priceTotal: 12500,
      invoiceTotal: 0, holdbackAmount: 0, deposit: 3000, payStatus: 'deposit',
      invoiceNum: null, notes: 'Lift required for atrium. Booked through Aug.', docs: [],
      createdAt: ts(-30), updatedAt: ts(-2), completedAt: null
    },
    {
      id: 7002, clientId: 434,
      projectName: 'Blue Mountain Lodge — exterior', contactCompany: 'Blue Mountain Lodge',
      contactName: 'Facilities', contactEmail: 'facilities@bmlodge.example.com', contactPhone: '705-445-0200',
      siteAddress: '108 Jozo Weider Blvd, Blue Mountains, ON', stage: 'scheduled',
      scheduleStart: iso(9), scheduleEnd: iso(12), daysCount: 4, crewSize: 2,
      assignedCleaners: ['Marcus', 'Ana'],
      preTaxTotal: 8200, taxTotal: 1066, contractAmount: 8200, amount: 8200, priceTotal: 8200,
      invoiceTotal: 0, holdbackAmount: 0, deposit: 0, payStatus: 'unpaid',
      invoiceNum: null, notes: 'Quote accepted, scheduling crew.', docs: [],
      createdAt: ts(-12), updatedAt: ts(-4), completedAt: null
    },
    {
      id: 7003, clientId: 435,
      projectName: 'Georgian storefront row — quarterly', contactCompany: 'Georgian Retail Group',
      contactName: 'Property Mgr', contactEmail: 'pm@georgianretail.example.com', contactPhone: '705-445-0300',
      siteAddress: '50 Harbour St, Riverbend, ON', stage: 'invoiced',
      scheduleStart: iso(-16), scheduleEnd: iso(-14), daysCount: 3, crewSize: 2,
      assignedCleaners: ['Priya', 'Tomas'],
      preTaxTotal: 4251, taxTotal: 552.63, contractAmount: 4251, amount: 4251, priceTotal: 4251,
      invoiceTotal: 4803.63, holdbackAmount: 0, deposit: 1000, payStatus: 'unpaid',
      invoiceNum: 1048, notes: 'Invoiced — net 30. Deposit received.', docs: [],
      createdAt: ts(-40), updatedAt: ts(-14), completedAt: ts(-14)
    },
    {
      id: 7004, clientId: 436,
      projectName: 'Westin condo tower — annual', contactCompany: 'Westin Residences',
      contactName: 'Board Chair', contactEmail: 'board@westinres.example.com', contactPhone: '705-445-0400',
      siteAddress: '220 Beach Dr, Lakeview, ON', stage: 'done',
      scheduleStart: iso(-50), scheduleEnd: iso(-46), daysCount: 5, crewSize: 3,
      assignedCleaners: ['Marcus', 'Priya', 'Ana'],
      preTaxTotal: 9800, taxTotal: 1274, contractAmount: 9800, amount: 9800, priceTotal: 9800,
      invoiceTotal: 11074, holdbackAmount: 0, deposit: 9800, payStatus: 'paid',
      invoiceNum: 1041, notes: 'Paid in full. Rebook next spring.', docs: [],
      createdAt: ts(-70), updatedAt: ts(-44), completedAt: ts(-46)
    }
  ];

  // ─── QUOTES (cwc/quotes doc) ───
  const QSTATUS = ['draft', 'sent', 'sent', 'accepted', 'sent', 'draft', 'accepted', 'sent', 'sent', 'accepted', 'draft', 'sent'];
  const quotes = [];
  let qnum = 1006;
  for (let i = 0; i < 12; i++) {
    const target = pick(realClients);
    const status = QSTATUS[i % QSTATUS.length];
    const off = -randint(0, 30);
    const lineCount = randint(1, 3);
    const lines = [];
    for (let l = 0; l < lineCount; l++) {
      lines.push({ desc: pick(SERVICES), price: randint(15, 70) * 10, qty: pick([1, 1, 2]) });
    }
    const subtotal = round2(lines.reduce((s, ln) => s + ln.price * ln.qty, 0));
    const hst = round2(subtotal * 0.13);
    const grand = round2(subtotal + hst);
    const depositPct = pick([0, 0, 15, 15, 25]);
    const deposit = round2(grand * depositPct / 100);
    const num = qnum++;
    quotes.push({
      num, id: num,
      clientId: target.id,
      clientName: target.name,
      clientPhone: target.phone,
      clientEmail: target.email,
      clientAddress: target.address,
      contactName: target.name,
      contactPhone: target.phone,
      contactEmail: target.email,
      contactAddress: target.address,
      service: lines[0].desc,
      title: lines[0].desc,
      lines,
      includeHst: true,
      hstRate: 0.13,
      subtotal, hst, grand, total: grand, totalOverride: null,
      depositPct, deposit, balance: round2(grand - deposit),
      bulletsTitle: 'What\'s included',
      bullets: ['Interior + exterior glass', 'Tracks & sills wiped', 'Screens cleaned', 'Fully insured, satisfaction guaranteed'],
      status,
      date: iso(off),
      expires: iso(off + 30),
      sentAt: status !== 'draft' ? ts(off) : null,
      acceptedAt: status === 'accepted' ? ts(off + 2) : null,
      createdAt: ts(off),
      updatedAt: ts(off),
      createdBy: 'Jordan',
      lastEditedBy: 'Jordan',
      lastEditedAt: ts(off),
      notes: ''
    });
  }

  // ─── CREW LEDGER — extras (adjustments) + a settled payout ───
  const cleanerExtras = [
    { id: 'ex1', cleaner: 'marcus',   cleanerName: 'Marcus',   type: 'add',    amount: 45,  label: 'Gas reimbursement', note: 'Fairhaven round trip', date: iso(-6),  createdAt: ts(-6),  createdBy: 'Jordan' },
    { id: 'ex2', cleaner: 'priya', cleanerName: 'Priya', type: 'deduct', amount: 30,  label: 'Squeegee replacement', note: '', date: iso(-9),  createdAt: ts(-9),  createdBy: 'Jordan' },
    { id: 'ex3', cleaner: 'marcus',   cleanerName: 'Marcus',   type: 'add',    amount: 100, label: 'Bonus — 5-star month', note: '', date: iso(-3),  createdAt: ts(-3),  createdBy: 'Jordan' },
    { id: 'ex4', cleaner: 'tomas', cleanerName: 'Tomas', type: 'extra',  amount: 60,  label: 'Extra haul-away', note: 'Construction debris', date: iso(-12), createdAt: ts(-12), createdBy: 'Jordan' },
    { id: 'ex5', cleaner: 'ana', cleanerName: 'Ana', type: 'deduct', amount: 50,  label: 'Cash advance', note: '', date: iso(-15), createdAt: ts(-15), createdBy: 'Jordan' },
    { id: 'ex6', cleaner: 'priya', cleanerName: 'Priya', type: 'add',    amount: 40,  label: 'Gas reimbursement', note: '', date: iso(-2),  createdAt: ts(-2),  createdBy: 'Jordan' }
  ];
  const payoutRecords = [
    { cleaner: 'marcus',   crewMember: 'Marcus',   method: 'etransfer', amount: 620, notes: 'Week of ' + iso(-21), date: iso(-18), recordedAt: ts(-18) },
    { cleaner: 'priya', crewMember: 'Priya', method: 'etransfer', amount: 540, notes: 'Week of ' + iso(-21), date: iso(-18), recordedAt: ts(-18) },
    { cleaner: 'tomas', crewMember: 'Tomas', method: 'cash',      amount: 300, notes: '', date: iso(-11), recordedAt: ts(-11) }
  ];

  // ─── CONTRACTOR BATCH (Dazzle) — sub-jobs tagged so they stay OUT of the
  //     Calendar / Jobs / Dashboard (filtered by !j.contractorId) and only
  //     surface on the Contractors page. ───
  const batchId = 'batch_dazzle_1';
  const contractorBatches = [{
    id: batchId,
    contractorId: 'dazzle',
    label: 'Dazzle — May residential block',
    status: 'invoiced',
    date: iso(-8),
    notes: '16-home block, Tomas crew.',
    photoUrl: null,
    invoiceId: null,
    invoicedAt: ts(-7),
    paidAt: null,
    createdAt: ts(-9),
    updatedAt: ts(-7),
    createdBy: 'Jordan'
  }];
  for (let k = 0; k < 6; k++) {
    const j = newJob(-randint(8, 14), 'done');
    j.contractorId = 'dazzle';
    j.contractorBatchId = batchId;
    j.cleaner = 'Tomas';
    j.cleanerPayout = round2(j.total * pctFor('tomas'));
    j.soldBy = 'admin';
    j.paid = true; j.payStatus = 'paid'; j.payMethod = 'etransfer'; j.paidAt = ts(-7);
    jobs.push(j);
  }

  // ─── CREW ROSTER — phone book layer over the derived cleaner names ───
  // Same shape applyData expects (d.crewRoster: [{ name, phone }]); names
  // match the pre-seeded cleaner keys so recomputeCleaners overlays phones
  // onto every crew-texting surface (Day Sheet, Crew page) in the sandbox.
  const crewRoster = [
    { key: 'jordan', name: 'Jordan', role: 'owner', phone: '+17055550140', notCrew: true },
    { key: 'marcus', name: 'Marcus', role: 'cleaner', phone: '+17055550141' },
    { key: 'tomas', name: 'Tomas', role: 'cleaner', phone: '+17055550142' },
    { key: 'ana', name: 'Ana', role: 'cleaner', phone: '+17055550143' },
    { key: 'priya', name: 'Priya', role: 'cleaner', phone: '+17055550144' },
    { key: 'dana', name: 'Dana', role: 'sales', phone: '+17055550145', notCrew: true }
  ];

  // ─── assemble cwc/data doc + cwc/quotes doc ───
  const data = {
    clients,
    jobs,
    invoices,
    formspreeLeads,
    commercialJobs,
    payments: [],
    templates: [],
    cleanerExtras,
    payoutRecords,
    crewRoster,
    contractorBatches,
    contractorJobs: [],
    cleanerRateBands: {},
    // The same invented business as the demo, with this crew's rates.
    settings: {
      business: { ...DEMO_BUSINESS },
      trade: { key: 'window-cleaning' },
      pricing: demoPricing(),
      pay: {
        cleanerPct: { marcus: 0.30, ana: 0.30, jordan: 0.35, priya: 0.30, tomas: 0.25 },
        salesPct: { dana: { online: 0.30, direct: 0.40 } }
      }
    },
    blockedDays: [],
    activityLog: [],
    nextClientId: 507,
    nextJobId: 2401,
    nextInvoiceNum: invNum,
    savedAt: TODAY.toISOString()
  };

  return {
    data: stampDoc(data),
    quotes: { quotes: stampDemo(quotes), nextQuoteNum: qnum, updatedAt: TODAY.toISOString() }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE EMPTY DOC — the shape of a workspace on its first second
// ═══════════════════════════════════════════════════════════════════════════
// Every top-level key `applyData()` reads, present and empty. Not `{}`: a doc
// with the keys missing and a doc with the keys empty are different inputs to
// the normalizer, and the one a brand-new workspace actually has after its
// first write is this one. The id counters start where a fresh book starts.
export function blankSeed() {
  const now = new Date().toISOString();
  return {
    data: {
      clients: [],
      jobs: [],
      invoices: [],
      formspreeLeads: [],
      commercialJobs: [],
      payments: [],
      templates: [],
      cleanerExtras: [],
      payoutRecords: [],
      crewRoster: [],
      contractorBatches: [],
      contractorJobs: [],
      recurringSeries: [],
      campaigns: [],
      cleanerRateBands: {},
      blockedDays: [],
      activityLog: [],
      settings: freshSettings(),
      nextClientId: 1,
      nextJobId: 1,
      nextInvoiceNum: 1001,
      savedAt: now
    },
    quotes: { quotes: [], nextQuoteNum: 1001, updatedAt: now }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE STARTER SLIVER — what lands in a real operator's workspace
// ═══════════════════════════════════════════════════════════════════════════
// One client, two stops on tomorrow. The whole point is RECOGNITION: the
// operator opens the app and tomorrow's day is already laid out in his own
// trade's words, so he learns the loop by reading it instead of by being told.
//
// Deliberately NOT a book. Twelve fake clients in a workspace that is supposed
// to be yours is a screenshot you cannot delete; two stops are a thing you
// finish or clear in one tap.
//
// Nothing here can reach a human: 705-555-01xx is the reserved fiction range
// and example.com is reserved by RFC 2606. Every row carries `demo: true`.

const SAMPLE_CLIENT_NAME = 'Sample Client';

/**
 * Tomorrow, as the app's own YYYY-MM-DD.
 *
 * Read from LOCAL date parts, never through toISOString(). A job date is a
 * calendar day in the operator's own timezone — the crew shows up on the day
 * their phone says, not the day UTC says. Pinning to local noon and slicing
 * the ISO string looks equivalent and is, but only for offsets inside ±12h;
 * a tenant at UTC+13 (Auckland in summer) or UTC+14 (Kiritimati) would seed
 * the wrong day. Local parts are correct at every offset. Mirrors
 * format.js todayISO().
 */
function tomorrowISO(from = new Date()) {
  const d = new Date(from.getTime() + 86_400_000);
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

/**
 * The two rows a new workspace is seeded with, as a patch-ready pair.
 * Scope A writes these at S4 through the existing `patchData` path; nothing
 * here needs a new writer, a new collection or a migration.
 *
 * @param {string} [tradeKey] a TRADES key; defaults to window cleaning
 * @returns {{ clients: object[], jobs: object[] }}
 */
export function starterRows(tradeKey = DEFAULT_TRADE_KEY) {
  const key = Object.prototype.hasOwnProperty.call(TRADES, tradeKey) ? tradeKey : DEFAULT_TRADE_KEY;
  const t = TRADES[key];
  const services = tradeServices(key);
  const now = new Date();
  const nowIso = now.toISOString();
  const date = tomorrowISO(now);

  const client = {
    id: 1,
    name: SAMPLE_CLIENT_NAME,
    phone: '705-555-0142',
    phoneE164: '+17055550142',
    email: 'sample@example.com',
    address: '12 Sample Street',
    service: t.serviceTitle,
    type: 'one-time',
    soldBy: 'admin',
    notes: 'Sample data — clear it from the dashboard whenever you like.',
    total: 0,
    lastServiceDate: null,
    lastInvoiceNum: null,
    lastInvoicePayStatus: null,
    lastInvoicePayMethod: null,
    createdAt: nowIso
  };

  // Two stops, two different services from the trade's own pack when it has
  // two — so the day reads like a day, not like the same job twice.
  const first = services[0]?.label || t.serviceTitle;
  const second = services[1]?.label || services[0]?.label || t.serviceTitle;

  const mkJob = (id, time, service, notes) => ({
    id,
    clientId: client.id,
    date,
    time,
    // The trade's own default booking length, not the hardcoded 2h that a
    // 45-minute lawn cut and a two-day shingle job were both getting.
    dur: Math.max(1, Math.round((t.jobMinutes || 120) / 60)),
    durMin: t.jobMinutes || 120,
    service,
    cleaner: '',
    total: 0,                 // see "RATES ARE NOT INVENTED" in the header
    status: 'scheduled',
    soldBy: 'admin',
    payStatus: 'unpaid',
    payMethod: null,
    paid: false,
    paidAt: null,
    cashCollector: null,
    cleanerPayout: 0,
    cleanerPctApplied: null,
    rating: 0,
    notes,
    completionNotes: '',
    invoiceNum: null,
    sortOrder: id,
    createdAt: nowIso,
    createdBy: 'Setup',
    lastEditedAt: nowIso,
    lastEditedBy: 'Setup'
  });

  const jobs = [
    mkJob(1, '09:00', first, 'Sample stop — open it and put your own price in.'),
    mkJob(2, '13:00', second, 'Sample stop — drag it to another day to see how the calendar moves.')
  ];

  return { clients: stampDemo([client]), jobs: stampDemo(jobs) };
}

/**
 * The starter sliver as a full cwc/data + cwc/quotes pair, so it can be fed
 * through the identical path the sandbox uses (`npm run try:starter`).
 */
export function starterSeed(tradeKey = DEFAULT_TRADE_KEY) {
  const seed = blankSeed();
  seed.data.settings = freshSettings(tradeKey);
  const rows = starterRows(tradeKey);
  seed.data.clients = rows.clients;
  seed.data.jobs = rows.jobs;
  seed.data.nextClientId = 2;
  seed.data.nextJobId = 3;
  return seed;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE DEMO WORKSPACE — Riverside Window Care
// ═══════════════════════════════════════════════════════════════════════════
// What Sam opens on the CrewDocket staging project. It has to satisfy two
// requirements that pull against each other, and the whole design below is
// the reconciliation:
//
//   1. IT MUST NOT BE EMPTY. A product whose demo is an empty room shows a
//      prospect nothing. The dashboard, the calendar, Comms and every money
//      screen need something true on them.
//   2. IT MUST NOT BE SAM. Not his crew, not his customers, not his town, not
//      his phone number, and above all not his e-transfer address. The whole
//      reason `crewdocket` exists as a separate project is that
//      cwc-pro-34d0f is a real company.
//
// ── A WHOLE INVENTED BUSINESS ───────────────────────────────────────────────
// Its own identity block in `settings.business`, its own crew, town and book,
// so a prospect never wonders whose data they are looking at.
//
// ── THE COVENANT, APPLIED TO FAKE DATA ─────────────────────────────────────
// Nothing here can reach a human, by construction and by test:
//   · every phone is `NNN-555-01xx` / `+1NNN555 01xx` — the NANP range
//     reserved for fiction. Same convention `starterRows()` already uses.
//   · every email address, including the business's own and its e-transfer
//     address, is `example.com` (RFC 2606, reserved and unroutable).
//   · the CRA business number is all zeros, which cannot pass the BN
//     check-digit, so the demo cannot print a real registration on a document.
//   · every row carries `demo: true` (DEMO_FLAG), and so does the identity
//     block, so `clearDemo()` can take all of it back out.
// A demo row that can be dialled or emailed is a demo row that can reach a
// stranger the operator never meant to contact.
//
// ── THE CLEARABILITY BUDGET — why the counts are what they are ─────────────
// This is the constraint that shaped the dataset, and it is not obvious.
// `firestore.js`'s wipe guard enforces THREE rules on every write, not one:
//
//   wipe        array → [] is refused when the array held two or more.
//   truncation  one write may remove at most `max(3, ceil(prevLen × 0.10))`.
//   drain       a SESSION may remove at most `max(10, ceil(hiWater × 0.05))`
//               rows from any one array, cumulatively, across every write.
//
// `clearDemoPlan()` has always predicted the first. The second is handled by
// clearing in bounded chunks (see clearDemoSteps below). THE THIRD CANNOT BE
// PLANNED AROUND AT ALL: it is a per-session ceiling of ten rows for any
// array smaller than 200, and the only way past it is a page reload.
//
// So every array here holds AT MOST TEN demo rows. That is not a stylistic
// choice about how much data looks good — it is the largest demo workspace
// that an operator can actually delete in one sitting. Going bigger requires
// `patchData` to forward the guard's existing `allowShrink` waiver (it takes
// no options today; `writeDataPatchTx` already accepts one), which is a change
// to store.svelte.js and is NOT in this scope. Until then: ten.
//
// ── WHAT IS DELIBERATELY ABSENT ────────────────────────────────────────────
//   contractorBatches / contractorJobs — the contractor registry
//     (`lib/contractors.js`) is a compiled list of Sam's REAL subcontract
//     partners. Seeding a batch would render one of their names onto a
//     prospect's screen. Left empty on purpose; the Contractors page shows its
//     empty state, which is the honest thing for a business that has none.
//   campaigns — a mass-SMS blast, even a fake one, is the one row shape whose
//     presence suggests the app might send something. THE COVENANT: nothing
//     contacts a customer without a human pressing send. Left empty.
//   templates — empty means "use the built-in templates", which is a chosen
//     state, not a gap.
//   job photos — photos live in Firebase STORAGE under `photos/jobs/<id>`,
//     not in this document, so a seed cannot create them. Job 5104 carries
//     `photoCount: 3` (the count field PhotoStrip's `onchange` exists to let a
//     host stamp) and says so in its completion notes; the three JPEGs
//     themselves are a provisioning step, not a seed row. See DEMO_PHOTO_JOB.

/** The invented business this workspace belongs to. Not a real company. */
export const DEMO_COMPANY = Object.freeze({
  name: 'Riverside Window Care',
  owner: 'Jordan Blake',
  town: 'Riverbend'
});

/** The job whose photos a provisioning step must upload, and where. */
export const DEMO_PHOTO_JOB = Object.freeze({
  jobId: 5104,
  prefix: 'photos/jobs/5104',
  count: 3
});

// The identity block written into `settings.business`. Every key here is a
// `TENANT_REQUIRED` field in business.js, so the demo's documents are complete.
//
// `demo: true` is inert to every resolver (business.js reads named keys only,
// never enumerates) and is what `stripDemoSettings()` matches on, so the
// identity comes back out with the rows.
const DEMO_BUSINESS = {
  [DEMO_FLAG]: true,
  name: 'Riverside Window Care',
  legalName: 'Riverside Window Care Ltd.',
  shortName: 'Riverside',
  tagline: 'Residential window cleaning · Riverbend, ON',
  ownerName: 'Jordan Blake',
  ownerFirstName: 'Jordan',
  signoff: 'Jordan — Riverside Window Care',
  phone: '(705) 555-0100',
  phoneE164: '+17055550100',
  email: 'hello@example.com',
  // Its own field for a reason (business.js): a second operator plausibly
  // banks somewhere other than their inbox. Reserved domain either way.
  etransferEmail: 'payments@example.com',
  website: 'example.com',
  smsFromNumber: '+17055550101',
  city: 'Riverbend',
  region: 'Ontario',
  regionCode: 'ON',
  serviceArea: 'Riverbend, Ontario',
  // Resolved as a PAIR by business.coordinates() — a half-applied override
  // puts the crew's forecast in the Atlantic. Both, or neither.
  latitude: 44.05,
  longitude: -79.25,
  // All zeros cannot pass the CRA check-digit, so this cannot collide with a
  // real registration. RT is the GST/HST account, which is the one an invoice
  // footer is actually supposed to carry.
  businessNumber: '000000000 RT0001'
};

/** Fictional crew. First names only — the shape `j.cleaner` carries. */
const DEMO_CREW = [
  { name: 'Marcus', phone: '+17055550110', pct: 0.30 },
  { name: 'Priya',  phone: '+17055550111', pct: 0.30 },
  { name: 'Tomas',  phone: '+17055550112', pct: 0.25 }
];
const DEMO_PCT = Object.fromEntries(DEMO_CREW.map(c => [c.name.toLowerCase(), c.pct]));

/**
 * THE DEMO WORKSPACE, as a cwc/data + cwc/quotes pair.
 *
 * Deterministic in shape and money; only the DATES move, and they are anchored
 * to the real today so the Today / Upcoming / Overdue buckets line up whenever
 * it is opened. Dates are read from LOCAL parts, never through toISOString() —
 * a job date is a calendar day in the operator's own timezone (see
 * `tomorrowISO` above for the offset that breaks the UTC shortcut).
 */
export function demoWorkspaceSeed() {
  const now = new Date();
  const nowIso = now.toISOString();
  const noon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);

  /** YYYY-MM-DD `n` days from today, in the operator's own timezone. */
  const day = (n) => {
    const d = new Date(noon.getTime() + n * 86_400_000);
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  };
  /** An ISO instant `n` days from now at `hour` local. */
  const at = (n, hour = 10) => {
    const d = new Date(noon.getTime() + n * 86_400_000);
    d.setHours(hour, 0, 0, 0);
    return d.toISOString();
  };
  const cut = (total, cleaner) =>
    round2(total * (DEMO_PCT[String(cleaner || '').toLowerCase()] ?? 0.30));

  // ─── CLIENTS (9) ─────────────────────────────────────────────────────────
  // Eight households and one commercial contact. Ordered deliberately: the
  // Comms demo builder (comms.svelte.js) picks clients BY INDEX to hang its
  // sample conversations on, so the first nine here are the nine a visitor
  // sees named in the message list.
  const C = [
    ['Wendy Latimer',  '0120', '84 Alder Street',      'Riverbend',  'recurring',  'Interior + exterior windows'],
    ['Owen Pratt',     '0121', '17 Ferry Road',        'Riverbend',  'recurring',  'Exterior windows'],
    ['Nadia Osei',     '0122', '233 Quarry Lane',      'Fairhaven',  'one-time',   'Full service — windows, tracks & screens'],
    ['Gil Ferraro',    '0123', '9 Sumac Crescent',     'Riverbend',  'recurring',  'Window + gutter package'],
    ['Hana Vogel',     '0124', '61 Wharf Street',      'Eastport',   'one-time',   'Exterior windows'],
    ['Curtis Behn',    '0125', '408 Linden Avenue',    'Millgrove',  'client',     'Interior + exterior windows'],
    ['Rosalie Mbeki',  '0126', '12 Bell Hill Road',    'Riverbend',  'recurring',  'Eavestrough cleaning'],
    ['Ted Falkner',    '0127', '75 Orchard Way',       'Fairhaven',  'one-time',   'Post-construction window clean'],
    ['Harbour Point Dental', '0128', '3 Dockside Blvd', 'Eastport',  'commercial', 'Storefront glass']
  ];
  const clients = C.map(([name, last4, street, town, type, service], i) => ({
    id: 5001 + i,
    name,
    phone: `705-555-${last4}`,
    phoneE164: `+1705555${last4}`,
    email: name.toLowerCase().replace(/[^a-z]+/g, '.') + '@example.com',
    address: `${street}, ${town}, ON`,
    service,
    type,
    soldBy: 'admin',
    notes: '',
    total: 0,                 // back-filled from jobs below
    lastServiceDate: null,
    lastInvoiceNum: null,
    lastInvoicePayStatus: null,
    lastInvoicePayMethod: null,
    createdAt: at(-(120 - i * 9))
  }));
  const byId = (id) => clients.find(c => c.id === id);

  // ─── JOBS (10) ───────────────────────────────────────────────────────────
  // Four done (three paid across three methods, one done-and-unpaid so the
  // AR / chase surfaces have a real row), two today, four upcoming across the
  // next two weeks so the calendar reads like a working month.
  const mkJob = (o) => {
    const j = {
      id: o.id,
      clientId: o.clientId,
      date: o.date,
      time: o.time,
      dur: o.dur ?? 2,
      service: o.service ?? byId(o.clientId)?.service ?? 'Exterior windows',
      cleaner: o.cleaner,
      total: o.total,
      status: o.status,
      soldBy: o.soldBy ?? 'admin',
      payStatus: o.payStatus ?? 'unpaid',
      payMethod: o.payMethod ?? null,
      paid: o.paid ?? false,
      paidAt: o.paidAt ?? null,
      cashCollector: o.cashCollector ?? null,
      cleanerPayout: cut(o.total, o.cleaner),
      cleanerPctApplied: DEMO_PCT[String(o.cleaner || '').toLowerCase()] ?? 0.30,
      rating: o.rating ?? 0,
      notes: o.notes ?? '',
      completionNotes: o.completionNotes ?? '',
      invoiceNum: o.invoiceNum ?? null,
      sortOrder: o.id,
      createdAt: o.createdAt,
      createdBy: 'Jordan',
      lastEditedAt: o.lastEditedAt ?? o.createdAt,
      lastEditedBy: 'Jordan'
    };
    if (o.photoCount) j.photoCount = o.photoCount;
    return j;
  };

  const jobs = [
    mkJob({ id: 5101, clientId: 5001, date: day(-21), time: '09:00', cleaner: 'Marcus', total: 310,
            status: 'done', paid: true, payStatus: 'paid', payMethod: 'etransfer', paidAt: at(-20),
            rating: 5, completionNotes: 'All glass streak-free, screens wiped. Customer home and happy.',
            invoiceNum: 1001, createdAt: at(-34) }),
    mkJob({ id: 5102, clientId: 5002, date: day(-14), time: '11:00', cleaner: 'Priya', total: 240,
            status: 'done', paid: true, payStatus: 'paid', payMethod: 'cash', paidAt: at(-14),
            cashCollector: 'Priya', rating: 5, completionNotes: 'Paid cash on the day.',
            invoiceNum: 1002, createdAt: at(-25) }),
    mkJob({ id: 5104, clientId: 5004, date: day(-9), time: '08:00', cleaner: 'Marcus', total: 420, dur: 3,
            status: 'done', paid: true, payStatus: 'paid', payMethod: 'etransfer', paidAt: at(-8),
            rating: 5, photoCount: 3,
            completionNotes: 'Gutters cleared, downspouts flushed. Three before/after photos on the record.',
            invoiceNum: 1003, createdAt: at(-19) }),
    mkJob({ id: 5105, clientId: 5003, date: day(-4), time: '13:00', cleaner: 'Tomas', total: 265,
            status: 'done', rating: 4,
            completionNotes: 'Hard water spots on the south side — flagged for the customer.',
            invoiceNum: 1004, createdAt: at(-12) }),
    mkJob({ id: 5106, clientId: 5007, date: day(0), time: '09:00', cleaner: 'Marcus', total: 190,
            status: 'confirmed', notes: 'Side gate is open, dog is friendly.', createdAt: at(-6) }),
    mkJob({ id: 5107, clientId: 5006, date: day(0), time: '13:00', cleaner: 'Priya', total: 350,
            status: 'confirmed', createdAt: at(-5) }),
    mkJob({ id: 5108, clientId: 5005, date: day(2), time: '10:00', cleaner: 'Tomas', total: 275,
            status: 'scheduled', createdAt: at(-3) }),
    mkJob({ id: 5109, clientId: 5008, date: day(5), time: '08:00', cleaner: 'Marcus', total: 210,
            status: 'confirmed', createdAt: at(-2) }),
    mkJob({ id: 5110, clientId: 5001, date: day(9), time: '09:00', cleaner: 'Priya', total: 310,
            status: 'scheduled', createdAt: at(-1) }),
    mkJob({ id: 5111, clientId: 5002, date: day(12), time: '11:00', cleaner: 'Tomas', total: 240,
            status: 'scheduled', createdAt: at(-1) })
  ];

  // ─── INVOICES (5) ────────────────────────────────────────────────────────
  // Four auto-created from done jobs (three settled, one still owing so the
  // money screens have a real receivable), plus a manual deposit invoice for
  // the commercial project — the one shape the sandbox book never showed.
  const mkInv = (o) => {
    const client = byId(o.clientId);
    const sub = o.total;
    const hst = round2(sub * 0.13);
    const grand = round2(sub + hst);
    return {
      id: o.num, num: o.num,
      clientId: o.clientId,
      jobId: o.jobId ?? null,
      date: o.date,
      service: o.service,
      items: o.items ?? [{ desc: o.service, price: sub, qty: 1 }],
      total: sub, hst, grand,
      payStatus: o.paid ? 'paid' : 'unpaid',
      payMethod: o.payMethod ?? null,
      paid: !!o.paid,
      paidAt: o.paidAt ?? null,
      cashCollector: o.cashCollector ?? null,
      autoCreated: o.autoCreated !== false,
      billToName: client?.name || '',
      billToAddress: client?.address || '',
      billToPhone: client?.phone || '',
      billToEmail: client?.email || '',
      notes: o.notes ?? '',
      shared: !!o.shared,
      ...(o.deposit
        ? { deposit: o.deposit, depositPct: o.depositPct, depositPaid: true, depositPaidAt: o.depositPaidAt }
        : {})
    };
  };
  const invoices = [
    mkInv({ num: 1001, clientId: 5001, jobId: 5101, date: day(-21), service: 'Interior + exterior windows',
            total: 310, paid: true, payMethod: 'etransfer', paidAt: at(-20), shared: true }),
    mkInv({ num: 1002, clientId: 5002, jobId: 5102, date: day(-14), service: 'Exterior windows',
            total: 240, paid: true, payMethod: 'cash', paidAt: at(-14), cashCollector: 'Priya' }),
    mkInv({ num: 1003, clientId: 5004, jobId: 5104, date: day(-9), service: 'Window + gutter package',
            total: 420, paid: true, payMethod: 'etransfer', paidAt: at(-8), shared: true }),
    mkInv({ num: 1004, clientId: 5003, jobId: 5105, date: day(-4),
            service: 'Full service — windows, tracks & screens',
            total: 265, notes: 'Sent by text. Follow up if it is still open on Friday.', shared: true }),
    // THE DEPOSIT INVOICE — a commercial project billed half up front.
    mkInv({ num: 1005, clientId: 5009, date: day(-6), service: 'Storefront glass — quarterly contract',
            total: 2400, autoCreated: false, deposit: 1356, depositPct: 50, depositPaidAt: at(-5),
            items: [
              { desc: 'Storefront glass — exterior, quarterly', price: 1600, qty: 1 },
              { desc: 'Interior glass + entry doors', price: 800, qty: 1 }
            ],
            notes: '50% deposit received. Balance due on completion of the second visit.' })
  ];

  // ─── back-fill client rollups from the jobs above ────────────────────────
  for (const c of clients) {
    const done = jobs.filter(j => j.clientId === c.id && j.status === 'done');
    c.total = round2(done.reduce((s, j) => s + (Number(j.total) || 0), 0));
    c.lastServiceDate = done.map(j => j.date).sort().pop() || null;
    const inv = invoices
      .filter(i => i.clientId === c.id)
      .sort((a, b) => String(a.date).localeCompare(String(b.date))).pop();
    if (inv) {
      c.lastInvoiceNum = inv.num;
      c.lastInvoicePayStatus = inv.payStatus;
      c.lastInvoicePayMethod = inv.payMethod;
    }
  }

  // ─── LEADS (4) — on disk as `formspreeLeads` ─────────────────────────────
  // The lead pipeline in miniature: two untouched, one quoted and waiting,
  // one won and already a client.
  const mkLead = (o) => ({
    id: o.id,
    name: o.name,
    phone: `705-555-${o.last4}`,
    email: o.name.toLowerCase().replace(/[^a-z]+/g, '.') + '@example.com',
    address: o.address,
    service: o.service,
    message: o.message,
    status: o.status,
    total: o.total ?? 0,
    source: o.source,
    sourceForm: o.source === 'web' ? 'website-contact' : null,
    webLead: o.source === 'web',
    assignedTo: null,
    assignedAt: null,
    soldBy: null,
    quotedAt: o.quotedAt ?? null,
    sentAt: o.quotedAt ?? null,
    wonAt: o.wonAt ?? null,
    lostAt: null,
    lostReason: null,
    lastContacted: o.lastContacted ?? null,
    matchedClientId: o.matchedClientId ?? null,
    createdAt: o.createdAt,
    dateReceived: o.createdAt
  });
  const formspreeLeads = [
    mkLead({ id: 5201, name: 'Priscilla Vance', last4: '0131', address: '40 Alder Street, Riverbend, ON',
             service: 'Exterior windows', message: 'Hi, looking for a quote on exterior windows — two storey.',
             status: 'new', source: 'web', createdAt: at(-1, 9) }),
    mkLead({ id: 5202, name: 'Desmond Kerr', last4: '0132', address: '118 Wharf Street, Eastport, ON',
             service: 'Eavestrough cleaning', message: 'Eavestroughs are overflowing — can you help?',
             status: 'new', source: 'referral', createdAt: at(-2, 16) }),
    mkLead({ id: 5203, name: 'Marguerite Han', last4: '0133', address: '7 Quarry Lane, Fairhaven, ON',
             service: 'Interior + exterior windows', message: 'Referred by a neighbour — need full service before we host.',
             status: 'quoted', total: 690, source: 'referral',
             quotedAt: at(-5, 11), lastContacted: at(-5, 11), createdAt: at(-7, 10) }),
    mkLead({ id: 5204, name: 'Bruno Achterberg', last4: '0134', address: '75 Orchard Way, Fairhaven, ON',
             service: 'Post-construction window clean', message: 'Post-reno construction clean-up, whole house.',
             status: 'won', total: 210, source: 'web',
             quotedAt: at(-16, 14), wonAt: at(-13, 9), lastContacted: at(-13, 9),
             matchedClientId: 5008, createdAt: at(-18, 8) })
  ];

  // ─── COMMERCIAL (2) ──────────────────────────────────────────────────────
  const commercialJobs = [
    {
      id: 5301, clientId: 5009,
      projectName: 'Harbour Point Dental — storefront glass',
      contactCompany: 'Harbour Point Dental', contactName: 'Office Manager',
      contactEmail: 'office@example.com', contactPhone: '705-555-0128',
      siteAddress: '3 Dockside Blvd, Eastport, ON', stage: 'active',
      scheduleStart: day(-6), scheduleEnd: day(4), daysCount: 4, crewSize: 2,
      assignedCleaners: ['Marcus', 'Priya'],
      preTaxTotal: 2400, taxTotal: 312, contractAmount: 2400, amount: 2400, priceTotal: 2400,
      invoiceTotal: 2712, holdbackAmount: 0, deposit: 1356, payStatus: 'deposit',
      invoiceNum: 1005, notes: 'Quarterly contract. Deposit in, balance on the second visit.', docs: [],
      createdAt: at(-20), updatedAt: at(-5), completedAt: null
    },
    {
      id: 5302, clientId: 5009,
      projectName: 'Riverbend Curling Club — annual exterior',
      contactCompany: 'Riverbend Curling Club', contactName: 'Facilities',
      contactEmail: 'facilities@example.com', contactPhone: '705-555-0129',
      siteAddress: '2 Bell Hill Road, Riverbend, ON', stage: 'scheduled',
      scheduleStart: day(16), scheduleEnd: day(18), daysCount: 3, crewSize: 3,
      assignedCleaners: ['Marcus', 'Priya', 'Tomas'],
      preTaxTotal: 3800, taxTotal: 494, contractAmount: 3800, amount: 3800, priceTotal: 3800,
      invoiceTotal: 0, holdbackAmount: 0, deposit: 0, payStatus: 'unpaid',
      invoiceNum: null, notes: 'Quote accepted, crew booked. Lift needed for the north face.', docs: [],
      createdAt: at(-11), updatedAt: at(-4), completedAt: null
    }
  ];

  // ─── QUOTES (3) — cwc/quotes ─────────────────────────────────────────────
  // 1006 is the one worth opening: a THREE-TIER proposal with two optional
  // add-ons, encoded exactly the way QuotePublic's engine requires — an
  // ACTIVE flagged line carries rate = optRate and amount = qty × optRate; an
  // INACTIVE one carries rate: 0, amount: 0 with its menu price parked in
  // optRate. Anything else and the stamped total stops matching what the
  // customer sees (see applyQuoteSelection in QuotePublic.svelte).
  const tierLine = (key, tier, desc, menu, active) => ({
    _key: key, desc, description: desc, qty: 1,
    tier,
    optRate: menu,
    rate: active ? menu : 0,
    amount: active ? menu : 0
  });
  const optLine = (key, desc, menu, selected) => ({
    _key: key, desc, description: desc, qty: 1,
    optional: true, selected,
    optRate: menu,
    rate: selected ? menu : 0,
    amount: selected ? menu : 0
  });

  const tierItems = [
    tierLine('t1', 'good',   'Exterior windows only', 280, false),
    tierLine('t2', 'better', 'Interior + exterior windows', 430, true),
    tierLine('t3', 'best',   'Full service — windows, tracks, screens & sills', 610, false),
    optLine('o1', 'Eavestrough cleaning', 180, true),
    optLine('o2', 'Skylights — two, from the roof', 90, false)
  ];
  const tierSub = 430 + 180;
  const mkQuote = (o) => ({
    num: o.num, id: o.num,
    clientId: o.clientId,
    clientName: o.name, clientPhone: o.phone, clientEmail: o.email, clientAddress: o.address,
    contactName: o.name, contactPhone: o.phone, contactEmail: o.email, contactAddress: o.address,
    service: o.service, title: o.service,
    lines: o.lines, items: o.lines,
    includeHst: true, hstRate: 0.13,
    subtotal: o.subtotal, hst: round2(o.subtotal * 0.13), grand: round2(o.subtotal * 1.13),
    total: round2(o.subtotal * 1.13), totalOverride: null,
    depositPct: o.depositPct ?? 0,
    deposit: o.depositPct ? round2(round2(o.subtotal * 1.13) * o.depositPct / 100) : 0,
    balance: o.depositPct
      ? round2(round2(o.subtotal * 1.13) - round2(round2(o.subtotal * 1.13) * o.depositPct / 100))
      : round2(o.subtotal * 1.13),
    ...(o.selectedTier ? { selectedTier: o.selectedTier } : {}),
    bulletsTitle: "What's included",
    bullets: ['Interior + exterior glass', 'Tracks & sills wiped', 'Screens cleaned', 'Every pane hand-finished'],
    status: o.status,
    date: o.date,
    expires: o.expires,
    sentAt: o.status !== 'draft' ? o.sentAt : null,
    acceptedAt: o.acceptedAt ?? null,
    createdAt: o.sentAt ?? o.date, updatedAt: o.sentAt ?? o.date,
    createdBy: 'Jordan', lastEditedBy: 'Jordan', lastEditedAt: o.sentAt ?? o.date,
    notes: ''
  });

  const q3 = byId(5003), q6 = byId(5006);
  const quotes = [
    mkQuote({
      num: 1006, clientId: null,
      name: 'Marguerite Han', phone: '705-555-0133', email: 'marguerite.han@example.com',
      address: '7 Quarry Lane, Fairhaven, ON',
      service: 'Interior + exterior windows',
      lines: tierItems, subtotal: tierSub, selectedTier: 'better',
      status: 'sent', date: day(-5), expires: day(25), sentAt: at(-5, 11)
    }),
    mkQuote({
      num: 1007, clientId: 5006,
      name: q6?.name, phone: q6?.phone, email: q6?.email, address: q6?.address,
      service: 'Interior + exterior windows',
      lines: [
        { desc: 'Interior + exterior windows', description: 'Interior + exterior windows', price: 350, rate: 350, qty: 1, amount: 350 }
      ],
      subtotal: 350, depositPct: 25,
      status: 'accepted', date: day(-8), expires: day(22), sentAt: at(-8, 10), acceptedAt: at(-7, 15)
    }),
    mkQuote({
      num: 1008, clientId: 5003,
      name: q3?.name, phone: q3?.phone, email: q3?.email, address: q3?.address,
      service: 'Post-construction window clean',
      lines: [
        { desc: 'Post-construction window clean', description: 'Post-construction window clean', price: 480, rate: 480, qty: 1, amount: 480 }
      ],
      subtotal: 480,
      status: 'draft', date: day(-1), expires: day(29), sentAt: null
    })
  ];

  // ─── CREW LEDGER ─────────────────────────────────────────────────────────
  // Adjustments and settled payouts, so MyPay and the Crew page have a real
  // running balance rather than a wall of zeros. Marcus is deliberately left
  // with money OWING — a crew page where everyone is square shows nothing.
  const cleanerExtras = [
    { id: 'dx1', cleaner: 'marcus', cleanerName: 'Marcus', type: 'add',    amount: 40, label: 'Gas reimbursement', note: 'Eastport round trip', date: day(-7),  createdAt: at(-7),  createdBy: 'Jordan' },
    { id: 'dx2', cleaner: 'priya',  cleanerName: 'Priya',  type: 'deduct', amount: 25, label: 'Squeegee replacement', note: '',                 date: day(-11), createdAt: at(-11), createdBy: 'Jordan' },
    { id: 'dx3', cleaner: 'marcus', cleanerName: 'Marcus', type: 'add',    amount: 75, label: 'Bonus — 5-star month', note: '',                 date: day(-3),  createdAt: at(-3),  createdBy: 'Jordan' },
    { id: 'dx4', cleaner: 'tomas',  cleanerName: 'Tomas',  type: 'extra',  amount: 55, label: 'Extra haul-away', note: 'Construction debris',   date: day(-9),  createdAt: at(-9),  createdBy: 'Jordan' }
  ];
  const payoutRecords = [
    { cleaner: 'marcus', crewMember: 'Marcus', method: 'etransfer', amount: 285, notes: 'Week of ' + day(-28), date: day(-24), recordedAt: at(-24) },
    { cleaner: 'priya',  crewMember: 'Priya',  method: 'etransfer', amount: 210, notes: 'Week of ' + day(-28), date: day(-24), recordedAt: at(-24) },
    { cleaner: 'tomas',  crewMember: 'Tomas',  method: 'cash',      amount: 140, notes: '',                    date: day(-17), recordedAt: at(-17) }
  ];
  // The team: the owner, the three crew, and a salesperson on commission.
  const crewRoster = [
    { key: 'jordan', name: 'Jordan', role: 'owner', phone: DEMO_BUSINESS.phoneE164, notCrew: true },
    ...DEMO_CREW.map(c => ({ key: c.name.toLowerCase(), name: c.name, role: 'cleaner', phone: c.phone })),
    { key: 'dana', name: 'Dana', role: 'sales', phone: '+17055550113', notCrew: true }
  ];
  // Two of the finished jobs came in through Dana.
  const doneJobs = jobs.filter(j => j.status === 'done');
  if (doneJobs[0]) doneJobs[0].soldBy = 'dana-online';
  if (doneJobs[1]) doneJobs[1].soldBy = 'dana-direct';

  // ─── RECURRING (3) ───────────────────────────────────────────────────────
  // The standing plans behind the three `recurring` clients. Nothing here
  // fires on its own — booking is always a separate human tap. THE COVENANT.
  const recurringSeries = [
    { id: 'demo-rec-1', clientId: 5001, service: 'Interior + exterior windows', total: 310,
      frequency: 'quarterly', dayOfWeek: '', time: '09:00', cleaner: 'Priya',
      startDate: day(-112), lastServiced: day(-21), nextDate: day(9), active: true,
      createdAt: at(-112), createdBy: 'Jordan' },
    { id: 'demo-rec-2', clientId: 5002, service: 'Exterior windows', total: 240,
      frequency: 'seasonal', dayOfWeek: '', time: '11:00', cleaner: 'Tomas',
      startDate: day(-190), lastServiced: day(-14), nextDate: day(12), active: true,
      createdAt: at(-190), createdBy: 'Jordan' },
    { id: 'demo-rec-3', clientId: 5007, service: 'Eavestrough cleaning', total: 190,
      frequency: 'seasonal', dayOfWeek: '', time: '09:00', cleaner: 'Marcus',
      startDate: day(-186), lastServiced: day(-184), nextDate: day(0), active: true,
      createdAt: at(-186), createdBy: 'Jordan' }
  ];

  const seed = blankSeed();
  Object.assign(seed.data, {
    clients,
    jobs,
    invoices,
    formspreeLeads,
    commercialJobs,
    cleanerExtras,
    payoutRecords,
    crewRoster,
    recurringSeries,
    // Deliberately empty — see WHAT IS DELIBERATELY ABSENT above.
    contractorBatches: [],
    contractorJobs: [],
    campaigns: [],
    templates: [],
    payments: [],
    nextClientId: 5010,
    nextJobId: 5112,
    nextInvoiceNum: 1006,
    savedAt: nowIso
  });
  // The identity block is NOT an array and is NOT stamped by stampDoc — it
  // carries its own DEMO_FLAG and comes out through stripDemoSettings().
  seed.data.settings = {
    business: { ...DEMO_BUSINESS },
    trade: { key: 'window-cleaning' },
    pricing: demoPricing(),
    pay: {
      cleanerPct: DEMO_PCT,
      salesPct: { dana: { online: 0.10, direct: 0.15 } }
    }
  };

  return {
    data: stampDoc(seed.data),
    quotes: { quotes: stampDemo(quotes), nextQuoteNum: 1009, updatedAt: nowIso }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE DEMO CONVERSATION — the wedge, in one thread
// ═══════════════════════════════════════════════════════════════════════════
// The single most valuable thing this product does that a spreadsheet cannot
// is read an inbound text and turn it into a booking. A demo that shows a
// parse the engine cannot really do is a lie that gets found in the first
// minute, so every body below was written against `comms/smartParse.js`'s
// actual patterns and is asserted, message by message, against the REAL
// `parseMessage()` in `scripts/demo-workspace.test.mjs`.
//
// WHAT CONSUMES THIS TODAY: nothing, and that is stated plainly rather than
// hidden. `comms.svelte.js`'s own DEMO branch builds sample threads by picking
// `store.clients` BY INDEX and hanging fixed bodies off them, so in sandbox
// mode the demo workspace's Comms page already fills with Riverside's clients
// and their 555-01xx numbers — the wedge demos without this export.
//
// This exists for the case the sandbox cannot cover: a demo workspace WRITTEN
// to a real project (crewdocket). There `DEMO` is false, `comms.svelte.js`
// subscribes to the `threads` collection, and Comms is empty unless somebody
// wrote thread documents. This is that payload, in the shape those two
// subscriptions read: `threads/{id}` and `threads/{id}/messages`.
//
// `tsMs` is epoch milliseconds, NOT a Firestore Timestamp — a seed module
// cannot mint one without importing the SDK, and this file is imported by the
// sandbox path that must never touch firebase. The writer converts.

/**
 * Sample SMS threads for a written demo workspace.
 * @returns {{ threads: object[], messages: Record<string, object[]> }}
 */
export function demoThreads() {
  const min = (n) => Date.now() - n * 60_000;
  const thread = (clientId, name, phoneE164, mins, preview, unread) => ({
    id: phoneE164,                 // threadIdForPhone() = the E.164 digits
    phone: phoneE164,
    matchedKind: 'client', matchedId: clientId, matchedName: name,
    lastMsgAt: min(mins), lastMsgPreview: preview, lastMsgDirection: 'in',
    unread: { any: unread },
    [DEMO_FLAG]: true
  });
  const msg = (dir, body, mins) => ({
    direction: dir, body, tsMs: min(mins),
    from: dir === 'in' ? 'them' : 'us', to: dir === 'in' ? 'us' : 'them',
    status: dir === 'out' ? 'delivered' : 'received',
    [DEMO_FLAG]: true
  });

  const threads = [
    // THE WEDGE. Intent `book`, plus a concrete date AND a concrete time the
    // parser resolves, plus an access detail it scrapes. One tap books it.
    thread(5005, 'Hana Vogel', '+17055550124', 6,
      'can you come thursday at 9? gate code is 4482', 1),
    // A confirmation — the reply that closes a reminder loop.
    thread(5007, 'Rosalie Mbeki', '+17055550126', 55,
      'sounds good, see you then!', 0),
    // A reschedule with a named alternative day.
    thread(5003, 'Nadia Osei', '+17055550122', 180,
      'can we reschedule to next tuesday morning?', 1),
    // Money: an e-transfer claim that lands on the unpaid invoice.
    thread(5004, 'Gil Ferraro', '+17055550123', 300,
      'just sent the e-transfer for the invoice, thanks!', 0)
  ];

  const messages = {
    '+17055550124': [
      msg('out', "Hi Hana, it's Jordan from Riverside Window Care — we're due for your exterior windows. Does this week work?", 130),
      msg('in',  'can you come thursday at 9? gate code is 4482', 6)
    ],
    '+17055550126': [
      msg('out', 'Hi Rosalie, quick reminder — your eavestrough clean is on our schedule for today at 9. Reply YES to confirm.', 240),
      msg('in',  'sounds good, see you then!', 55)
    ],
    '+17055550122': [
      msg('in',  'can we reschedule to next tuesday morning? something came up', 180)
    ],
    '+17055550123': [
      msg('out', 'Hi Gil, invoice #1003 is ready — e-transfer to payments@example.com is easiest. Thanks!', 420),
      msg('in',  'just sent the e-transfer for the invoice, thanks!', 300)
    ]
  };

  return { threads, messages };
}

// ═══════════════════════════════════════════════════════════════════════════
// clearDemo() — THE NAMED CONTRACT
// ═══════════════════════════════════════════════════════════════════════════
// Consumed by the dashboard's "Sample day — tap to clear it" rail (scope E).
// Removes every row stamped `demo: true` from cwc/data and cwc/quotes and
// touches nothing else. Pure planner + thin writer, so the planner is testable
// without a store.

/** Top-level cwc/data arrays a demo row can live in. */
const DEMO_ARRAY_FIELDS = [
  'clients', 'jobs', 'invoices', 'formspreeLeads', 'leads', 'payments',
  'commercialJobs', 'templates', 'cleanerExtras', 'payoutRecords',
  'crewRoster', 'contractorBatches', 'contractorJobs', 'recurringSeries',
  'campaigns'
];

const isDemoRow = (r) => !!(r && typeof r === 'object' && r[DEMO_FLAG] === true);

/**
 * The patch that removes every demo row from `raw`. Only fields that actually
 * contain a demo row appear in the patch — a builder that returns arrays it did
 * not change is exactly what the wipe guard exists to catch.
 *
 * @returns {object} a patchData-shaped object (possibly `{}` — nothing to do)
 */
export function stripDemoRows(raw) {
  const patch = {};
  if (!raw || typeof raw !== 'object') return patch;
  for (const f of DEMO_ARRAY_FIELDS) {
    const arr = raw[f];
    if (!Array.isArray(arr) || !arr.some(isDemoRow)) continue;
    patch[f] = arr.filter((r) => !isDemoRow(r));
  }
  return patch;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE GUARD, MIRRORED — all three of its rules, not one
// ═══════════════════════════════════════════════════════════════════════════
// The data layer (lib/data/core.js checkDeletes) refuses a write on THREE
// independent grounds, and a caller that only knows about the first plans a
// clear that gets refused halfway.
//
//   WIPE        `array → []` when the array held TWO OR MORE. Emptying an
//               array of one is "deleting the last record" and is allowed.
//               So clearing a starter sliver — one client (1 → 0, fine) and
//               two stops (2 → 0, REFUSED) — trips on `jobs` in a workspace
//               where the operator has booked nothing real yet. That is not a
//               bug in the guard and not a bug here: it is two correct safety
//               rules meeting, and the resolution needs no waiver — peel all
//               but one row first, then remove the last one.
//
//   TRUNCATION  one write may remove at most `max(3, floor(prevLen × 0.10))`
//               rows from an array. THIS IS THE ONE THE ORIGINAL TWO-PASS
//               PLAN MISSED. It never showed up because the only thing that
//               had ever been cleared was a three-row sliver, where the
//               allowance of three covers the whole job. A demo workspace of
//               ten jobs would have had its very first pass refused: nine
//               removals against an allowance of three.
//
//   DRAIN       a SESSION may remove at most `max(10, floor(size × 0.2))`
//               rows from any one array, cumulatively, across every write.
//               THIS ONE CANNOT BE PLANNED AROUND. Chunking does not help —
//               the budget is on the total, not the write — and the only
//               escape is a page reload, which is deliberate (a human can
//               reload; a runaway loop cannot). It is why every array in
//               `demoWorkspaceSeed()` holds at most ten rows, and why
//               `clearDemoPlan()` reports `overBudget` instead of pretending.
//
// The limits are the data layer's own (lib/data/core.js), imported rather
// than copied so the clear can never plan against different numbers than the
// guard enforces.
const GUARD_EMPTIABLE = new Set(['templates']);

/** Rows one write may remove from a collection of `prevLen`. */
export function guardAllowedDrop(prevLen) {
  return allowedDrop(prevLen);
}
/** Rows one SESSION may remove from a collection. */
export function guardSessionBudget(hiWater) {
  return sessionBudget(hiWater);
}

/**
 * The demo identity block, removed. Returns a patch or null.
 *
 * `settings` is a MAP, not an array, so `stripDemoRows()` cannot see it — and
 * an identity block left behind after a clear is not cosmetic: it is a
 * business name, a phone number and an e-transfer address on every document
 * the operator sends next. The map guard refuses `settings: {}` only when the
 * map held two or more keys, and a demo workspace's map holds exactly one, so
 * this patch is legitimate in both the fresh case and the case where the
 * operator has already saved settings of their own.
 */
export function stripDemoSettings(raw) {
  const s = raw?.settings;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const biz = s.business;
  if (!biz || typeof biz !== 'object' || biz[DEMO_FLAG] !== true) return null;
  const next = { ...s };
  delete next.business;
  return { settings: next };
}

/**
 * ONE guard-legal pass of the clear, computed against whatever `raw` holds
 * right now. Removes as many demo rows from each field as a single write is
 * allowed to, never landing an array on zero from two or more.
 *
 * Pure, and re-derived from fresh state on every call — which is what makes it
 * safe to hand straight to `patchData`, whose builder Firestore re-runs on
 * contention. Replaying a precomputed array here would clobber a concurrent
 * writer; recomputing cannot.
 *
 * @returns {object} a patchData-shaped object; `{}` when there is nothing left
 */
export function clearDemoPass(raw) {
  const target = stripDemoRows(raw);
  const patch = {};
  for (const [f, final] of Object.entries(target)) {
    const rows = Array.isArray(raw?.[f]) ? raw[f] : [];
    const prevLen = rows.length;
    const want = prevLen - final.length;
    if (want <= 0) continue;
    let take = Math.min(want, guardAllowedDrop(prevLen));
    // The wipe rule is the one waiver cannot reach. Stop one short.
    if (prevLen - take === 0 && prevLen > 1 && !GUARD_EMPTIABLE.has(f)) take = prevLen - 1;
    if (take <= 0) continue;
    let dropped = 0;
    patch[f] = rows.filter((r) => {
      if (dropped < take && isDemoRow(r)) { dropped++; return false; }
      return true;
    });
  }
  return patch;
}

/**
 * The whole clear as a sequence of guard-legal patches, without writing any
 * of them. Each entry is what one `patchData` call would send.
 *
 * The last data pass also carries the identity-block removal, so clearing the
 * demo costs no extra write for it.
 *
 * @returns {{ steps: object[], chunked: string[] }}
 */
export function clearDemoSteps(raw) {
  const steps = [];
  const chunked = new Set();
  // A local shadow of the doc, advanced by each pass, so the sequence is
  // computed the same way the live loop will actually experience it.
  let cur = raw && typeof raw === 'object' ? { ...raw } : {};
  // Bounded hard. 64 passes × 3 rows is 192 removals, far past the session
  // budget of any array this can legitimately be asked about — so hitting it
  // means a bug, not a big workspace, and an infinite loop is not a way to
  // report one.
  for (let i = 0; i < 64; i++) {
    const patch = clearDemoPass(cur);
    if (!Object.keys(patch).length) break;
    for (const f of Object.keys(patch)) {
      const finalLen = (stripDemoRows(cur)[f] || []).length;
      if (patch[f].length > finalLen) chunked.add(f);
    }
    steps.push(patch);
    cur = { ...cur, ...patch };
  }
  const settings = stripDemoSettings(raw);
  if (settings) {
    if (steps.length) Object.assign(steps[steps.length - 1], settings);
    else steps.push(settings);
  }
  return { steps, chunked: [...chunked] };
}

/**
 * What `clearDemo()` is about to do, without doing it.
 *
 * The first four fields are the ORIGINAL contract and are unchanged —
 * `removed`, `total`, `twoStep` and `empty` mean exactly what they always
 * meant, and `twoStep` is still computed from the final patch alone. The rest
 * is added, not substituted:
 *
 *   passes      how many writes to cwc/data the clear actually takes, once
 *               the truncation rule is respected. Was implicitly 1 or 2.
 *   chunked     fields that need more than one shrink pass to get there.
 *   overBudget  fields whose TOTAL removal exceeds the session loss budget.
 *               These cannot be cleared in one sitting at all; the operator
 *               has to reload between halves. A demo workspace built by
 *               `demoWorkspaceSeed()` never lands here — that is the whole
 *               reason its arrays are capped at ten rows — but an operator
 *               who imported a large sample book can, and a planner that
 *               stayed silent about it would be predicting a clear that gets
 *               refused two thirds of the way through.
 *   settings    whether the demo identity block comes out with the rows.
 *
 * @returns {{ removed: object, total: number, twoStep: string[], empty: boolean,
 *             passes: number, chunked: string[], overBudget: string[],
 *             settings: boolean }}
 */
export function clearDemoPlan(raw) {
  const patch = stripDemoRows(raw);
  const removed = {};
  const twoStep = [];
  const overBudget = [];
  let total = 0;
  for (const [f, next] of Object.entries(patch)) {
    const prevLen = raw[f]?.length || 0;
    const gone = prevLen - next.length;
    removed[f] = gone;
    total += gone;
    // Would this patch empty a guarded collection of two or more?
    if (next.length === 0 && prevLen > 1 && !GUARD_EMPTIABLE.has(f)) {
      twoStep.push(f);
    }
    // `templates` is an override list whose empty state is a chosen state, so
    // the guard exempts it from the budget entirely.
    if (!GUARD_EMPTIABLE.has(f) && gone > guardSessionBudget(prevLen)) {
      overBudget.push(f);
    }
  }
  const { steps, chunked } = clearDemoSteps(raw);
  return {
    removed, total, twoStep, empty: total === 0,
    passes: steps.length, chunked, overBudget,
    settings: !!stripDemoSettings(raw)
  };
}

/**
 * Remove every demo row from the live workspace.
 *
 * Writes through `patchData` — the same transactional path every other
 * mutation uses — so the wipe guard, the optimistic ledger and the rollback
 * all apply. Never touches a row the operator created.
 *
 * ONE PASS PER GUARD-LEGAL CHUNK, driven off `store.raw` between writes
 * (patchData paints the optimistic result there before it returns, so the next
 * pass sees the previous one's effect). For the starter sliver this is the
 * identical TWO writes it has always been — one client emptied and one of two
 * stops peeled, then the last stop — because `clearDemoPass()` degenerates to
 * exactly the old shape when the allowance covers the whole array. For a demo
 * workspace it is four.
 *
 * @returns {Promise<{ removed: object, total: number, writes: number,
 *                     overBudget: string[] }>}
 */
export async function clearDemo() {
  const { store, patchData, deleteQuote } = await import('./store.svelte.js');
  const plan = clearDemoPlan(store.raw);
  let writes = 0;

  // Bounded by the same 64 the planner uses. The loop re-reads `store.raw`
  // rather than replaying the plan: patchData's builder is re-run inside the
  // transaction against fresh server state, so every pass has to be a function
  // of what is there, not of what was there when the button was tapped.
  for (let i = 0; i < 64; i++) {
    const next = clearDemoPass(store.raw);
    if (!Object.keys(next).length) break;
    await patchData((raw) => clearDemoPass(raw));
    writes++;
  }

  // The identity block, on its own write. Not folded into the last data pass
  // here (the planner counts it that way because it CAN be) — the passes above
  // are re-derived inside patchData and a settings key smuggled into one of
  // them would be re-derived too, on a raw that may already have had it
  // removed. One explicit write is a write, not a race.
  const settingsPatch = stripDemoSettings(store.raw);
  if (settingsPatch) {
    await patchData((raw) => stripDemoSettings(raw) || {});
    writes++;
  }

  // Quotes live in their own doc (cwc/quotes) and `patchQuotes` is private to
  // the store — the only exported door is `deleteQuote(id)`, one row at a time.
  // The starter sliver ships zero quotes; the demo workspace ships three. Each
  // single-row delete is a shrink of one, which is what the wipe guard calls
  // legitimate, and three is comfortably inside the session budget of ten.
  const demoQuotes = Array.isArray(store.quotes) ? store.quotes.filter(isDemoRow) : [];
  for (const q of demoQuotes) {
    await deleteQuote(q.num ?? q.id);
    writes++;
  }

  return { removed: plan.removed, total: plan.total, writes, overBudget: plan.overBudget };
}
