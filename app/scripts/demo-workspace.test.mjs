// ═══════════════════════════════════════════════════════════════════════════
// THE DEMO-WORKSPACE SUITE
// ═══════════════════════════════════════════════════════════════════════════
//
// WHAT THIS IS FOR
// ────────────────
// `fresh-workspace.test.mjs` proved that a brand-new workspace greets a
// stranger with SAM'S DATA. This file owns the answer to that: a small,
// complete, INVENTED window-cleaning company — Riverside Window Care — that
// exists so opening CrewDocket is neither an empty room nor Sam's business.
//
// Two of its assertions are the reason it exists, and neither is cosmetic:
//
//   THE COVENANT.  Every phone number is inside the 555-01xx range reserved
//                  for fiction and every email address is example.com (RFC
//                  2606) — including the business's own contact address and,
//                  the highest-severity field in business.js, its E-TRANSFER
//                  ADDRESS. A demo row that can be dialled or emailed is a
//                  demo row that can reach a stranger the operator never
//                  meant to contact, and "we'll be careful" is not a test.
//
//   CLEARABILITY.  Every row is stamped `demo: true` and the whole thing
//                  comes back out through `clearDemo()` WITHOUT the wipe
//                  guard refusing a single write. The guard has three rules,
//                  not one, and the third (a per-session removal budget) can
//                  only be satisfied by keeping the dataset small — so this
//                  suite measures the plan against all three, using the real
//                  numbers read back out of firestore.js's source.
//
// AND THE WEDGE. The single most valuable thing this product does that a
// spreadsheet cannot is read an inbound text and turn it into a booking. Every
// sample message is run through the REAL `parseMessage()` and asserted to
// produce the intent, the date and the time the demo claims it does. A demo
// that shows a parse the engine cannot really do is a lie that gets found in
// the first minute.
//
// HOW IT RUNS
// ───────────
// Same instrument as fresh-workspace.test.mjs: vite in middleware mode,
// SSR-loading the app's own module graph with the four `firebase/*` entry
// points replaced by an inert stub, so this test is structurally incapable of
// touching a network or a real project.
//
//   node v2/scripts/demo-workspace.test.mjs        from the repo root
//   node scripts/demo-workspace.test.mjs           from v2/
//   ... --routes    also server-render all 14 routes against the demo data
//   ... --dump=Crew print the rendered text of one route (implies --routes)
//
// NOT IN `npm test` YET. Adding it needs a line in package.json, which is not
// this scope's file. Run it by hand until then.
//
// WHAT IT CANNOT SEE — say it out loud, do not let it rot into a claim:
//   · Nothing about a phone. Server render, no viewport, no safe-area insets.
//     Every mobile statement stays UNVERIFIED-ON-DEVICE.
//   · No CSS, no effects, no onMount, no interaction.
//   · It does not write to Firestore, so it proves the clear is guard-LEGAL
//     by the guard's own arithmetic — it does not prove a live transaction
//     committed. The session-budget rule in particular is enforced by
//     process-lifetime state inside firestore.js that only a real session has.
// ═══════════════════════════════════════════════════════════════════════════

import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.resolve(HERE, '..');

const ARGV = process.argv.slice(2);
const DUMP = (ARGV.find(a => a.startsWith('--dump=')) || '').split('=')[1] || null;
const ROUTES_ON = ARGV.includes('--routes') || !!DUMP;

// ─── the fiction ranges, as regexes ─────────────────────────────────────────
// NANP reserves 555-0100 through 555-0199 for fiction. `starterRows()` already
// uses it; this is the same rule, applied to a whole workspace.
const FICTION_DISPLAY = /^\(?\d{3}\)?[-\s]?555[-\s]?01\d\d$/;
const FICTION_E164 = /^\+1\d{3}55501\d\d$/;
const RESERVED_EMAIL = /@example\.(com|net|org)$/i;

// Anything a stranger's workspace must not be able to say. Same list
// fresh-workspace.test.mjs uses, plus the two the demo seed is specifically
// responsible for keeping off a prospect's screen.
const LIVE_BUSINESS_TOKENS = [
  'Duk', 'Shiro', 'Dazzle', 'Chris', 'Kevin',
  'Collingwood', 'collingwoodwindows', 'collingwoodwindowcleaning',
  '561-9500', '6475619500', '705581569',
  'Sam Cullen'
];

// ─── report plumbing ────────────────────────────────────────────────────────
let pass = 0;
const failures = [];
const notes = [];
const say = (s = '') => console.log(s);

function ok(label, cond, detail = '') {
  if (cond) { pass++; say(`  ✓ ${label}${detail ? '  — ' + detail : ''}`); }
  else { failures.push(label + (detail ? ' — ' + detail : '')); say(`  ✗ ${label}${detail ? '  — ' + detail : ''}`); }
}
function section(t) { say(''); say(`── ${t} ${'─'.repeat(Math.max(0, 70 - t.length))}`); }

// ─── the firebase boundary ──────────────────────────────────────────────────
const FB_STUB_ID = '\0cwc-demo:firebase-stub';
const FB_STUB_SRC = `
const noop = () => {};
export const initializeApp = () => ({ name: 'demo-workspace-test' });
export const initializeFirestore = () => ({ type: 'stub-db' });
export const persistentLocalCache = () => ({});
export const persistentSingleTabManager = () => ({});
export const doc = (...a) => ({ path: a.slice(1).join('/') });
export const collection = (...a) => ({ path: a.slice(1).join('/') });
export const onSnapshot = () => noop;
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const getDoc = async () => ({ exists: () => false, data: () => null });
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
export const runTransaction = async () => {};
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const orderBy = () => ({});
export const limit = () => ({});
export const getAuth = () => ({ currentUser: null });
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const signOut = async () => {};
export const onAuthStateChanged = () => noop;
export const onIdTokenChanged = () => noop;
export const getStorage = () => ({});
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const getMetadata = async () => ({});
export const deleteObject = async () => {};
export const listAll = async () => ({ items: [], prefixes: [] });
`;
const firebaseStub = {
  name: 'cwc-demo-firebase-stub',
  enforce: 'pre',
  resolveId(id) { return /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_STUB_ID : null; },
  load(id) { return id === FB_STUB_ID ? FB_STUB_SRC : null; }
};

// ─── the minimum browser a server render touches ────────────────────────────
function installMinimalGlobals(hash = '#/') {
  if (!globalThis.location) {
    globalThis.location = {
      hash, pathname: '/', search: '', host: 'localhost',
      origin: 'http://localhost', href: 'http://localhost/'
    };
  } else {
    globalThis.location.hash = hash;
  }
  if (!globalThis.window) {
    const noop = () => {};
    globalThis.window = {
      addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
      matchMedia: () => ({ matches: false, media: '', addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
      clearInterval: (id) => clearInterval(id),
      clearTimeout: (id) => clearTimeout(id),
      get location() { return globalThis.location; }
    };
  }
}

// ─── walking a seed ─────────────────────────────────────────────────────────
/** Every row of every top-level array on a cwc/data-shaped doc, as [field, row]. */
function everyRow(data) {
  const out = [];
  for (const [field, v] of Object.entries(data || {})) {
    if (!Array.isArray(v)) continue;
    for (const row of v) if (row && typeof row === 'object') out.push([field, row]);
  }
  return out;
}

/** Every string value anywhere in a value, deeply. */
function everyString(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) everyString(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) everyString(x, out);
  return out;
}

// Keys whose value is a phone number. Checked by NAME rather than by pattern
// so a number that is NOT in a phone field (a gate code, an invoice number)
// cannot accidentally satisfy the rule, and a phone in a field nobody thought
// of cannot slip past it — the deep digit sweep below covers that half.
const PHONE_KEYS = ['phone', 'phoneE164', 'contactPhone', 'clientPhone', 'billToPhone', 'smsFromNumber'];
const EMAIL_KEYS = ['email', 'contactEmail', 'clientEmail', 'billToEmail', 'etransferEmail', 'fromEmail'];

/** Any 10/11-digit North-American-looking number in a string, normalized. */
function scrapeNANP(s) {
  const out = [];
  const re = /(\+?1[-.\s]?)?\(?(\d{3})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})\b/g;
  let m;
  while ((m = re.exec(s)) !== null) out.push({ raw: m[0], exchange: m[3], line: m[4] });
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
async function main() {
  installMinimalGlobals('#/');
  process.env.VITE_DEMO_SEED = 'demo';

  const server = await createServer({
    root: V2_ROOT, configFile: false, logLevel: 'silent', appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: [firebaseStub, svelte()]
  });

  try {
    await run(server);
  } finally {
    await server.close();
  }

  say('');
  say('─'.repeat(74));
  if (notes.length) {
    say('NOTES — true, and owned by someone else:');
    for (const n of notes) say(`  · ${n}`);
    say('');
  }
  if (failures.length) {
    say(`FAILED — ${pass} passed, ${failures.length} failed:`);
    for (const f of failures) say(`  ✗ ${f}`);
    say('─'.repeat(74));
    process.exit(1);
  }
  say(`PASSED — ${pass} assertions.`);
  say('MOBILE: UNVERIFIED-ON-DEVICE. This is a server render at no viewport.');
  say('─'.repeat(74));
}

async function run(server) {
  // ═════════════════════════════════════════════════════════════════════════
  section('1 · the fixture is honest about itself');
  // ═════════════════════════════════════════════════════════════════════════
  const demo = await server.ssrLoadModule('/src/lib/demo.js');
  ok('VITE_DEMO_SEED=demo reaches the app', demo.SEED_MODE === 'demo', `demo.js reports '${demo.SEED_MODE}'`);
  if (demo.SEED_MODE !== 'demo') { failures.push('nothing below was measured against the demo workspace'); return; }
  ok('DEMO is on, so no path here can reach a real project', demo.DEMO === true);
  ok("the sandbox owner is the demo company's, not Sam",
    demo.DEMO_USER.displayName !== 'Sam' && RESERVED_EMAIL.test(demo.DEMO_USER.email),
    `${demo.DEMO_USER.displayName} <${demo.DEMO_USER.email}>`);

  const seedMod = await server.ssrLoadModule('/src/lib/seed.js');
  const {
    buildSeed, demoWorkspaceSeed, demoThreads, blankSeed, starterSeed, fullBookSeed,
    stripDemoRows, stripDemoSettings, clearDemoPlan, clearDemoPass, clearDemoSteps,
    guardAllowedDrop, guardSessionBudget, DEMO_FLAG, DEMO_COMPANY, DEMO_PHOTO_JOB
  } = seedMod;

  const seed = demoWorkspaceSeed();
  const data = seed.data;
  const quotes = seed.quotes.quotes;

  ok("buildSeed('demo') dispatches to the demo workspace",
    buildSeed('demo').data.clients.length === data.clients.length && data.clients.length > 0);

  // The three seeds that existed before this one must be untouched. A demo
  // mode that quietly changed what `npm run dev` shows would be a regression
  // wearing a feature's clothes.
  ok('buildSeed() default is still the unchanged 36-client sandbox book',
    fullBookSeed().data.clients.length === 36);
  ok('blankSeed() is still zero rows in every array',
    Object.values(blankSeed().data).filter(Array.isArray).every(a => a.length === 0));
  ok('starterSeed() is still one client and two stops',
    starterSeed().data.clients.length === 1 && starterSeed().data.jobs.length === 2);

  // ═════════════════════════════════════════════════════════════════════════
  section('2 · THE COVENANT — nothing here can reach a human');
  // ═════════════════════════════════════════════════════════════════════════
  const rows = [
    ...everyRow(data),
    ...quotes.map(q => ['quotes', q])
  ];
  const threads = demoThreads();
  const threadRows = [
    ...threads.threads.map(t => ['threads', t]),
    ...Object.values(threads.messages).flat().map(m => ['messages', m])
  ];

  ok('the workspace is not empty', rows.length > 30, `${rows.length} rows`);

  const unflagged = rows.filter(([, r]) => r[DEMO_FLAG] !== true);
  ok('EVERY row carries demo: true', unflagged.length === 0,
    unflagged.length ? unflagged.slice(0, 4).map(([f, r]) => `${f}#${r.id ?? r.num ?? '?'}`).join(', ') : `${rows.length} rows stamped`);

  const unflaggedThreads = threadRows.filter(([, r]) => r[DEMO_FLAG] !== true);
  ok('every sample thread and message carries demo: true', unflaggedThreads.length === 0);

  // Phones — by field name.
  const phoneFields = [];
  for (const [field, r] of [...rows, ...threadRows, ['settings', data.settings.business]]) {
    for (const k of PHONE_KEYS) {
      const v = r?.[k];
      if (typeof v !== 'string' || !v.trim()) continue;
      const good = v.startsWith('+') ? FICTION_E164.test(v) : FICTION_DISPLAY.test(v);
      phoneFields.push({ field, k, v, good });
    }
  }
  const badPhones = phoneFields.filter(p => !p.good);
  ok('every phone field is inside the 555-01xx fiction range', badPhones.length === 0,
    badPhones.length ? badPhones.slice(0, 4).map(p => `${p.field}.${p.k}=${p.v}`).join(', ')
                     : `${phoneFields.length} phone fields checked`);

  // Phones — the deep sweep. Catches a number written into free text (a note,
  // a message body, an invoice line) where no field name would find it.
  const strayNumbers = [];
  for (const s of everyString({ data, quotes, threads })) {
    for (const hit of scrapeNANP(s)) {
      if (hit.exchange === '555' && /^01\d\d$/.test(hit.line)) continue;
      strayNumbers.push(hit.raw);
    }
  }
  ok('no dialable-looking number anywhere in free text either', strayNumbers.length === 0,
    strayNumbers.length ? strayNumbers.slice(0, 5).join(', ') : 'deep sweep clean');

  // Emails — by field name, then deep.
  const emailFields = [];
  for (const [field, r] of [...rows, ...threadRows, ['settings', data.settings.business]]) {
    for (const k of EMAIL_KEYS) {
      const v = r?.[k];
      if (typeof v !== 'string' || !v.trim()) continue;
      emailFields.push({ field, k, v, good: RESERVED_EMAIL.test(v) });
    }
  }
  const badEmails = emailFields.filter(e => !e.good);
  ok('every email field is example.com (RFC 2606)', badEmails.length === 0,
    badEmails.length ? badEmails.slice(0, 4).map(e => `${e.field}.${e.k}=${e.v}`).join(', ')
                     : `${emailFields.length} email fields checked`);

  const strayEmails = [];
  for (const s of everyString({ data, quotes, threads })) {
    const m = s.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi);
    if (m) for (const addr of m) if (!RESERVED_EMAIL.test(addr)) strayEmails.push(addr);
  }
  ok('no non-reserved address anywhere in free text either', strayEmails.length === 0,
    strayEmails.length ? strayEmails.slice(0, 5).join(', ') : 'deep sweep clean');

  // The e-transfer address is called out on its own because business.js calls
  // it the highest-severity field in the file: money follows it, Interac
  // auto-deposit accepts it without a security question, and it cannot be
  // clawed back.
  ok('the e-transfer address is reserved and unroutable',
    RESERVED_EMAIL.test(data.settings.business.etransferEmail),
    data.settings.business.etransferEmail);

  // The live business, by name, anywhere in the seed.
  const blob = JSON.stringify({ data, quotes, threads });
  const leaked = LIVE_BUSINESS_TOKENS.filter(t => blob.includes(t));
  ok('the seed names the live business nowhere', leaked.length === 0,
    leaked.length ? leaked.join(', ') : `${LIVE_BUSINESS_TOKENS.length} tokens checked`);

  // ═════════════════════════════════════════════════════════════════════════
  section('3 · it is a different company, and the app reads it as one');
  // ═════════════════════════════════════════════════════════════════════════
  const biz = data.settings.business;
  ok('the workspace ships its own identity block', !!biz && typeof biz === 'object');
  ok('the identity block is itself stamped demo', biz[DEMO_FLAG] === true);
  ok('the company is not Collingwood Window Cleaning',
    biz.name === DEMO_COMPANY.name && !/Collingwood/i.test(biz.name), biz.name);
  ok('the owner is not Sam', !/\bSam\b/.test(biz.ownerName) && !/\bSam\b/.test(biz.signoff),
    `${biz.ownerName} · "${biz.signoff}"`);
  ok('the CRA number cannot be a real registration',
    /^0{9}\s/.test(biz.businessNumber), biz.businessNumber);

  // Install the identity resolvers exactly the way main.js does, then ask
  // business.js what the app would actually print on a document.
  const business = await server.ssrLoadModule('/src/lib/business.js');
  const settings = await server.ssrLoadModule('/src/lib/settings.svelte.js');
  const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
  business.installBusinessResolvers({ rawOverride: settings.rawOverride, reviewUrl: settings.reviewUrl });

  const { store, setCurrentUser, startSubscription } = storeMod;
  setCurrentUser({ uid: 'demo-owner', email: 'jordan@example.com', displayName: 'Jordan', role: 'owner', claims: { role: 'owner' } });
  startSubscription();
  const deadline = Date.now() + 8000;
  while (store.loadState !== 'ready' && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
  ok('the store boots against the demo workspace', store.loadState === 'ready', `loadState=${store.loadState}`);

  say(`  workspace   : clients ${store.clients.length} · jobs ${store.jobs.length} · invoices ${store.invoices.length} · leads ${store.leads.length} · quotes ${store.quotes.length}`);

  ok('business.js resolves the demo name, not the compiled literal',
    business.businessName() === DEMO_COMPANY.name, business.businessName());
  ok('every customer-facing contact resolves to the fiction ranges',
    RESERVED_EMAIL.test(business.email()) &&
    RESERVED_EMAIL.test(business.etransferEmail()) &&
    FICTION_E164.test(business.phoneE164()),
    `${business.email()} · ${business.etransferEmail()} · ${business.phoneE164()}`);
  const gaps = business.tenantIdentityGaps();
  ok('no TENANT_REQUIRED identity field is left on a compiled literal',
    gaps.length === 0,
    gaps.length ? gaps.map(g => `${g.severity}:${g.key}`).join(', ') : 'all answered');

  // ═════════════════════════════════════════════════════════════════════════
  section('4 · it shows what the product DOES');
  // ═════════════════════════════════════════════════════════════════════════
  const today = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
  const done = data.jobs.filter(j => j.status === 'done');
  const todayJobs = data.jobs.filter(j => j.date === today);
  const upcoming = data.jobs.filter(j => j.date > today);
  ok('there is history to show', done.length >= 3, `${done.length} completed jobs`);
  ok("today's board is not empty", todayJobs.length >= 1, `${todayJobs.length} jobs today`);
  ok('the calendar has a forward horizon', upcoming.length >= 3, `${upcoming.length} upcoming`);
  ok('the money screens have a real receivable',
    data.invoices.some(i => !i.paid && i.payStatus === 'unpaid'),
    `${data.invoices.filter(i => !i.paid).length} unpaid of ${data.invoices.length}`);

  // The four things the scope named by hand.
  const tiered = quotes.find(q => (q.items || []).some(l => ['good', 'better', 'best'].includes(l.tier)));
  ok('there is a quote with tiers', !!tiered, tiered ? `#${tiered.num}` : '');
  if (tiered) {
    const qp = await server.ssrLoadModule('/src/lib/QuotePublic.svelte');
    const keys = qp.quoteTierKeys(tiered.items);
    const active = qp.activeTierOf(tiered, tiered.items);
    const totals = qp.computeQuoteTotals(tiered, tiered.items);
    ok('the tiered quote reads as three real packages through the app\'s own engine',
      keys.length === 3 && !!active, `${keys.join(' → ')}, showing ${active}`);
    // THE INVARIANT the tier encoding exists to protect: what the customer's
    // page adds up to and what is stamped on the document are one number.
    ok('the stamped grand total equals what the customer\'s page computes',
      Math.abs(totals.grand - tiered.grand) < 0.005,
      `stamped ${tiered.grand}, computed ${totals.grand}`);
  }

  const depositInv = data.invoices.find(i => Number(i.deposit) > 0);
  ok('there is an invoice with a deposit', !!depositInv,
    depositInv ? `#${depositInv.num}, $${depositInv.deposit} of $${depositInv.grand}` : '');
  ok('the deposit is recorded as received, not just quoted',
    !!depositInv && depositInv.depositPaid === true && !!depositInv.depositPaidAt);

  const photoJob = data.jobs.find(j => j.id === DEMO_PHOTO_JOB.jobId);
  ok('there is a completed job carrying photos',
    !!photoJob && photoJob.status === 'done' && photoJob.photoCount === DEMO_PHOTO_JOB.count,
    photoJob ? `job ${photoJob.id}, ${photoJob.photoCount} photos at ${DEMO_PHOTO_JOB.prefix}` : '');

  // Crew pay, through the REAL pay math rather than a re-derivation.
  const pay = await server.ssrLoadModule('/src/lib/pay.js');
  const owing = {};
  for (const j of done) {
    const key = String(j.cleaner || '').toLowerCase();
    if (!key) continue;
    owing[key] = (owing[key] || 0) + pay.jobCut(j);
  }
  for (const e of data.cleanerExtras) {
    const key = pay.extraCleanerOf(e);
    owing[key] = (owing[key] || 0) + pay.extraSignedAmount(e);
  }
  for (const p of data.payoutRecords) {
    const key = pay.payoutCleanerOf(p);
    owing[key] = (owing[key] || 0) - (Number(p.amount) || 0);
  }
  const withPay = Object.entries(owing).filter(([, v]) => Math.round(v * 100) / 100 > 0);
  ok('at least one crew member has pay owing', withPay.length > 0,
    withPay.map(([k, v]) => `${k} $${Math.round(v * 100) / 100}`).join(', ') || 'everyone is square');
  ok('the crew roster carries the phones the day sheet texts',
    data.crewRoster.length >= 3 && data.crewRoster.every(c => FICTION_E164.test(c.phone)),
    data.crewRoster.map(c => c.name).join(', '));

  // The Comms demo builder (comms.svelte.js) hangs its sample conversations on
  // `store.clients` and `store.leads` BY INDEX. It is not this file's to edit,
  // so what is asserted is that the demo workspace gives it enough to work
  // with — nine named clients and two leads, all with phones.
  const commsReady = store.clients.filter(c => c.phone).length;
  const commsLeads = store.leads.filter(l => l.phone).length;
  ok("Comms' demo builder has enough clients and leads to fill its thread list",
    commsReady >= 9 && commsLeads >= 2, `${commsReady} clients, ${commsLeads} leads with phones`);

  // ═════════════════════════════════════════════════════════════════════════
  section('5 · THE WEDGE — the parser really does what the demo shows');
  // ═════════════════════════════════════════════════════════════════════════
  const sp = await server.ssrLoadModule('/src/lib/comms/smartParse.js');

  // What each inbound body claims to be. Asserted against the REAL parser, so
  // a widening or a tightening in smartParse.js fails HERE rather than being
  // discovered by a prospect.
  const CLAIMS = [
    { phone: '+17055550124', body: 'can you come thursday at 9? gate code is 4482', intent: 'book',       needsDate: true,  needsTime: true },
    { phone: '+17055550126', body: 'sounds good, see you then!',                    intent: 'confirm',    needsDate: false, needsTime: false },
    { phone: '+17055550122', body: 'can we reschedule to next tuesday morning? something came up', intent: 'reschedule', needsDate: true, needsTime: false },
    { phone: '+17055550123', body: 'just sent the e-transfer for the invoice, thanks!', intent: 'payment', needsDate: false, needsTime: false }
  ];

  // The claims table and the seed must not drift apart.
  const inbound = Object.entries(threads.messages)
    .flatMap(([id, list]) => list.filter(m => m.direction === 'in').map(m => ({ phone: id, body: m.body })));
  ok('every inbound sample message is covered by a claim',
    inbound.length === CLAIMS.length &&
    inbound.every(m => CLAIMS.some(c => c.phone === m.phone && c.body === m.body)),
    `${inbound.length} inbound, ${CLAIMS.length} claims`);

  for (const c of CLAIMS) {
    const parsed = sp.parseMessage(c.body);
    const best = sp.best(parsed);
    ok(`"${c.body.slice(0, 44)}${c.body.length > 44 ? '…' : ''}" parses as ${c.intent}`,
      parsed.intent === c.intent, `got ${parsed.intent ?? 'null'}`);
    if (c.needsDate) {
      ok('   … and yields a bookable date', !!best?.dateISO,
        best?.dateISO ? `${best.label} (${best.dateISO}${best.time ? ' ' + best.time : ''}, conf ${best.confidence})` : 'no date candidate');
    }
    if (c.needsTime) {
      ok('   … and a clock time, so the booking is one tap', !!best?.time, best?.time || 'no time');
    }
  }

  // The access detail the crew needs is scraped too — that is the difference
  // between a chip that books a job and a chip that books a job the crew can
  // actually get to.
  const wedge = sp.parseMessage(CLAIMS[0].body);
  ok('the gate code is scraped as an access entity',
    (wedge.entities?.access || []).some(a => /4482/.test(a)),
    (wedge.entities?.access || []).join(' | ') || 'none');

  // ═════════════════════════════════════════════════════════════════════════
  section('6 · CLEARABILITY — the whole thing comes back out');
  // ═════════════════════════════════════════════════════════════════════════
  // The guard's real numbers, read out of firestore.js's SOURCE. seed.js
  // duplicates them (it must stay importable by the sandbox, which never loads
  // firestore.js); this is what stops the duplicate drifting.
  const fsSrc = fs.readFileSync(path.join(V2_ROOT, 'src/lib/firestore.js'), 'utf8');
  const num = (name) => {
    const m = fsSrc.match(new RegExp(`const\\s+${name}\\s*=\\s*([\\d.]+)\\s*;`));
    return m ? Number(m[1]) : null;
  };
  const realFloor = num('SHRINK_FLOOR');
  const realFraction = num('SHRINK_FRACTION');
  const realBudgetFloor = num('LOSS_BUDGET_FLOOR');
  const realBudgetFraction = num('LOSS_BUDGET_FRACTION');
  ok("seed.js's mirrored guard arithmetic still matches firestore.js",
    guardAllowedDrop(100) === Math.max(realFloor, Math.ceil(100 * realFraction)) &&
    guardAllowedDrop(4) === Math.max(realFloor, Math.ceil(4 * realFraction)) &&
    guardSessionBudget(400) === Math.max(realBudgetFloor, Math.ceil(400 * realBudgetFraction)),
    `floor ${realFloor}/${realFraction}, budget ${realBudgetFloor}/${realBudgetFraction}`);

  // A fresh workspace holding nothing but the demo: what the operator taps
  // "clear the sample data" on.
  const raw = JSON.parse(JSON.stringify(data));
  const plan = clearDemoPlan(raw);
  ok('the planner sees every demo row', plan.total === everyRow(data).length,
    `${plan.total} rows across ${Object.keys(plan.removed).length} collections`);
  ok('the planner knows the identity block comes out too', plan.settings === true);
  ok('no collection exceeds the guard\'s per-session removal budget',
    plan.overBudget.length === 0,
    plan.overBudget.length ? plan.overBudget.join(', ') : 'every array inside its budget');

  const { steps } = clearDemoSteps(raw);
  say(`  clear plan  : ${steps.length} write(s) to cwc/data, then ${quotes.length} quote delete(s)`);

  // REPLAY the plan and check every write against all three guard rules.
  let cur = JSON.parse(JSON.stringify(data));
  const spent = {};
  const hiWater = {};
  const refusals = [];
  for (let i = 0; i < steps.length; i++) {
    const patch = clearDemoPass(cur);
    const settingsPatch = i === steps.length - 1 ? stripDemoSettings(cur) : null;
    if (!Object.keys(patch).length && !settingsPatch) break;
    for (const [f, next] of Object.entries(patch)) {
      const prev = Array.isArray(cur[f]) ? cur[f] : [];
      const prevLen = prev.length;
      hiWater[f] = Math.max(hiWater[f] || 0, prevLen);
      const lost = prevLen - next.length;
      if (next.length === 0 && prevLen > 1) {
        refusals.push(`WIPE: ${f} ${prevLen} → 0 on write ${i + 1}`);
      } else if (next.length > 0 && lost > guardAllowedDrop(prevLen)) {
        refusals.push(`TRUNCATION: ${f} lost ${lost} on write ${i + 1}, allowance ${guardAllowedDrop(prevLen)}`);
      }
      // Same-length replacement — the id rule. A clear only ever removes, so
      // this should be identical to the length loss; if it is not, the patch
      // is swapping records and the guard would refuse it as a replacement.
      const prevIds = new Set(prev.map(r => String(r?.id ?? r?.num ?? '')).filter(Boolean));
      const nextIds = new Set(next.map(r => String(r?.id ?? r?.num ?? '')).filter(Boolean));
      let gone = 0;
      for (const id of prevIds) if (!nextIds.has(id)) gone++;
      if (next.length > 0 && gone > guardAllowedDrop(prevLen)) {
        refusals.push(`REPLACEMENT: ${f} dropped ${gone} ids on write ${i + 1}`);
      }
      spent[f] = (spent[f] || 0) + Math.max(lost, gone);
      cur[f] = next;
    }
    if (settingsPatch) {
      const prevKeys = Object.keys(cur.settings || {}).length;
      const nextKeys = Object.keys(settingsPatch.settings).length;
      if (prevKeys > 1 && nextKeys === 0) refusals.push(`MAP WIPE: settings ${prevKeys} → 0`);
      cur.settings = settingsPatch.settings;
    }
  }
  ok('no write in the clear would be refused by the wipe guard', refusals.length === 0,
    refusals.length ? refusals.join(' | ') : `${steps.length} writes, all legal`);

  const drained = Object.entries(spent).filter(([f, n]) => n > guardSessionBudget(hiWater[f]));
  ok('the clear stays inside the session loss budget on every array',
    drained.length === 0,
    drained.length ? drained.map(([f, n]) => `${f} ${n} > ${guardSessionBudget(hiWater[f])}`).join(', ')
                   : Object.entries(spent).map(([f, n]) => `${f} ${n}/${guardSessionBudget(hiWater[f])}`).join(' · '));

  const left = everyRow(cur).filter(([, r]) => r[DEMO_FLAG] === true);
  ok('after the clear there is not one demo row left', left.length === 0,
    left.length ? left.slice(0, 4).map(([f]) => f).join(', ') : 'clean');
  ok('after the clear the demo identity block is gone too',
    !cur.settings?.business,
    cur.settings?.business ? 'business block survived' : 'settings clean');

  // The operator's own rows must survive. Same demo workspace with three real
  // rows mixed in — the case that actually happens once someone has started
  // using the staging project.
  const mixed = JSON.parse(JSON.stringify(data));
  mixed.clients = [...mixed.clients, { id: 9001, name: 'A Real Client' }];
  mixed.jobs = [...mixed.jobs, { id: 9101, clientId: 9001 }, { id: 9102, clientId: 9001 }];
  let mixedCur = mixed;
  for (let i = 0; i < 64; i++) {
    const p = clearDemoPass(mixedCur);
    if (!Object.keys(p).length) break;
    mixedCur = { ...mixedCur, ...p };
  }
  ok("the operator's own rows are never touched",
    mixedCur.clients.length === 1 && mixedCur.clients[0].id === 9001 && mixedCur.jobs.length === 2,
    `${mixedCur.clients.length} client, ${mixedCur.jobs.length} jobs left`);
  ok('a mixed workspace still ends with zero demo rows',
    everyRow(mixedCur).every(([, r]) => r[DEMO_FLAG] !== true));

  // The original contract, unchanged. These four assertions are copied from
  // fresh-workspace.test.mjs on purpose: extending the planner must not move
  // what `twoStep`, `total` and `empty` already meant.
  const fixture = {
    clients: [{ id: 1, demo: true }, { id: 2 }],
    jobs: [{ id: 1, demo: true }, { id: 2, demo: true }],
    invoices: [{ id: 1 }]
  };
  const fp = clearDemoPlan(fixture);
  ok('clearDemoPlan() still counts every demo row', fp.total === 3);
  ok('clearDemoPlan() still predicts the wipe trip on jobs and not on clients',
    fp.twoStep.includes('jobs') && !fp.twoStep.includes('clients'), `twoStep: ${fp.twoStep.join(',')}`);
  ok('clearDemoPlan() is still a no-op on a workspace with no demo rows',
    clearDemoPlan({ clients: [{ id: 1 }] }).empty);
  const sliverPlan = clearDemoPlan({ clients: starterSeed().data.clients, jobs: starterSeed().data.jobs });
  ok('clearing a starter sliver is still exactly two writes',
    sliverPlan.passes === 2 && sliverPlan.twoStep.join() === 'jobs',
    `${sliverPlan.passes} passes, two-step on [${sliverPlan.twoStep.join(',')}]`);
  ok('stripDemoRows() still does not return arrays it did not change',
    !('invoices' in stripDemoRows(fixture)));
  ok('stripDemoSettings() is null when there is no demo identity block',
    stripDemoSettings({ settings: { business: { name: 'Theirs' } } }) === null &&
    stripDemoSettings({}) === null);

  // ═════════════════════════════════════════════════════════════════════════
  if (ROUTES_ON) await walkRoutes(server, storeMod);
  else notes.push('routes not rendered this run — pass --routes to walk all 14 against the demo data');
}

// ─── the 14 routes, against the demo workspace ──────────────────────────────
const ROUTES = [
  ['Dashboard', '/', 'Dashboard'], ['Calendar', '/calendar', 'Calendar'],
  ['Jobs', '/jobs', 'Jobs'], ['Clients', '/clients', 'Clients'],
  ['Invoices', '/invoices', 'Invoices'], ['Quotes', '/quotes', 'Quotes'],
  ['Leads', '/leads', 'Leads'], ['Comms', '/comms', 'Comms'],
  ['Commercial', '/commercial', 'Commercial'], ['Contractors', '/contractors', 'Contractors'],
  ['Crew', '/crew', 'Crew'], ['MyPay', '/my-pay', 'MyPay'],
  ['Admin', '/admin', 'Admin'], ['Settings', '/settings', 'Settings']
];

const stripTags = (html) =>
  html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ').trim();

async function walkRoutes(server, storeMod) {
  section('7 · all 14 routes, rendered against the demo workspace');
  const { render } = await server.ssrLoadModule('svelte/server');
  const router = await server.ssrLoadModule('/src/lib/router.svelte.js');
  const goto = (p) => {
    const segments = p.split('/').filter(Boolean);
    installMinimalGlobals('#' + p);
    Object.assign(router.route, { hash: p, pathname: '/' + segments.join('/'), segments, query: {} });
  };

  const crashed = [];
  const leaks = [];
  const blank = [];
  for (const [name, p, file] of ROUTES) {
    goto(p);
    let html = '';
    try {
      const mod = await server.ssrLoadModule(`/src/routes/${file}.svelte`);
      html = render(mod.default, {}).body;
    } catch (e) {
      const frame = String(e.stack || '').split('\n').find(l => l.includes('/src/')) || '';
      crashed.push(`${name}: ${e.message}${frame ? '  ' + frame.trim() : ''}`);
      say(`  ${name.padEnd(13)} CRASH  ${e.message}`);
      continue;
    }
    const text = stripTags(html);
    const found = LIVE_BUSINESS_TOKENS.filter(t => text.includes(t));
    if (found.length) leaks.push(`${name}: ${found.join(', ')}`);
    if (text.length < 40) blank.push(name);
    if (DUMP === name) { say(''); say(text.slice(0, 4000)); say(''); }
    say(`  ${name.padEnd(13)}${String(text.length + 'c').padEnd(9)}${found.length ? 'LEAK: ' + found.join(', ') : ''}`);
  }

  ok('every route renders against the demo workspace without throwing',
    crashed.length === 0, crashed.join(' | '));
  ok('every route paints something', blank.length === 0, blank.join(', '));

  // The leaks that remain are COMPILED-IN literals in files this scope does
  // not own, and they are reported rather than asserted away, because a green
  // suite that hides them is worse than a red one that names them.
  if (leaks.length) {
    for (const l of leaks) {
      notes.push(`live-business literal still rendered — ${l} (compiled into an unowned component, not seed data)`);
    }
    say('');
    say('  These are NOT seed data. A zero-row workspace renders them too');
    say('  (fresh-workspace.test.mjs baseline: Contractors 1, Crew 2, Settings 8),');
    say('  so they come from code literals in files outside this scope.');
  } else {
    ok('no route renders a live-business literal', true);
  }
}

main().catch((e) => {
  console.error('\ndemo-workspace test could not run:\n', e);
  process.exit(1);
});
