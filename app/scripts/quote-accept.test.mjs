// The customer's "Accept quote" — the server's figure is the page's figure.
//
//   node app/scripts/quote-accept.test.mjs
//
// quoteAccept (functions/quote-fns.js) records the total a customer agreed
// to. It computes that total itself, from the stored quote, with the helpers
// in functions/lib/quotes.js — and those must price every quote exactly the
// way the customer's page (QuotePublic.svelte's module script, on top of
// format.js) priced it on their screen. This suite loads BOTH and compares
// them across every line shape the app writes: plain lines, flat and percent
// discounts, good/better/best packages, ticked and unticked add-ons, a total
// override, tax off, and a non-13% rate.
//
// Then the accept rules themselves: what a request may choose (and what it
// may not invent), when a changed price refuses, expiry, and the wording the
// customer reads.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const Q = createRequire(import.meta.url)(path.join(REPO, 'functions', 'lib', 'quotes.js'));

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// ─── The page's own math, lifted out of QuotePublic.svelte ────────────────
const PAGE = path.join(REPO, 'app', 'src', 'lib', 'QuotePublic.svelte');
const FORMAT = path.join(REPO, 'app', 'src', 'lib', 'format.js');
const src = fs.readFileSync(PAGE, 'utf8');
const m = /<script module>([\s\S]*?)<\/script>/.exec(src);
if (!m) { console.log('QuotePublic.svelte has no <script module> block'); process.exit(1); }
const moduleJs = m[1].replace(/from '\.\/format\.js'/, `from '${pathToFileURL(FORMAT).href}'`);
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cd-quote-')), 'page-math.mjs');
fs.writeFileSync(tmp, moduleJs);
const P = await import(pathToFileURL(tmp).href);

/** The page's total for a selection: tier key, and the add-on lines ticked. */
function pageTotal(q, { tier, ticked } = {}) {
  const items = q.items || [];
  const sel = {};
  if (tier !== undefined) sel.tier = tier;
  if (ticked) sel.optionKeys = new Set(items.map((it, i) => (ticked.includes(it) ? P.optionKeyOf(it, i) : null)).filter(Boolean));
  return P.computeQuoteTotals(q, items, sel).grand;
}
/** The same selection in the server's words (what serverAddOnKeys sends). */
function serverTotal(q, { tier, ticked } = {}) {
  const body = {};
  if (ticked) body.addOns = ticked.map(Q.optionalLineKey);
  if (tier) body.selection = { tier };
  const sel = Q.validateSelection(q, body);
  return Q.computeQuoteMoney(q, ticked || tier ? sel : {}).total;
}

// ─── Fixtures: the shapes QuoteDrill writes ───────────────────────────────
const line = (description, qty, rate, extra = {}) => ({ description, qty, rate, amount: qty * rate, ...extra });
const plain = { num: 1001, includeHst: true, items: [line('Windows — exterior', 1, 240), line('Screens', 14, 4.5)] };
const withDiscounts = {
  num: 1002, includeHst: true,
  items: [line('Gutter clean', 1, 180), line('Downspout flush', 4, 15),
    { kind: 'discount', description: 'Repeat customer', rate: 10, percent: true },
    { kind: 'discount', description: 'Neighbour deal', amount: 20 }]
};
const tierLine = (tier, rate, on) => ({ description: `${tier} package`, qty: 1, tier, optRate: rate, rate: on ? rate : 0, amount: on ? rate : 0, _key: 'k-' + tier });
const addOn = (description, rate, selected, key) => ({ description, qty: 1, optional: true, optRate: rate, selected, rate: selected ? rate : 0, amount: selected ? rate : 0, _key: key, key });
const packages = {
  num: 1003, includeHst: true, selectedTier: 'better',
  items: [tierLine('good', 300, false), tierLine('better', 420, true), tierLine('best', 560, false),
    addOn('Screen wash', 45, true, 'screens'), addOn('Track vacuum', 30, false, 'tracks'), line('Travel', 1, 25)]
};
const override = { num: 1004, includeHst: true, totalOverride: 999, items: [line('Whatever', 1, 500), addOn('Extra', 50, true, 'x')] };
const noTax = { num: 1005, includeHst: false, items: [line('Lawn cut', 1, 65), line('Edging', 1, 20)] };
const fivePct = { num: 1006, includeHst: true, hstRate: 0.05, items: [line('Pressure wash — deck', 1, 385.5)] };
const zeroTax = { num: 1007, includeHst: true, hstRate: 0, items: [line('Snow — on call', 1, 60)] };
const oddCents = { num: 1008, includeHst: true, items: [line('Panes', 37, 3.33), line('Sills', 11, 1.17)] };
const overDiscount = { num: 1009, includeHst: true, items: [line('Small job', 1, 40), { kind: 'discount', description: 'Goodwill', amount: 90 }] };

// ─── 1. Parity: the default selection ─────────────────────────────────────
for (const q of [plain, withDiscounts, packages, override, noTax, fivePct, zeroTax, oddCents, overDiscount]) {
  eq(serverTotal(q), pageTotal(q), `quote ${q.num}: server total = page total (as sent)`);
}
eq(serverTotal(overDiscount), 0, 'a discount bigger than the job bills $0, never a negative');
eq(serverTotal(noTax), 85, 'tax off bills the subtotal');
eq(serverTotal(fivePct), 404.78, 'a 5% document rate is honoured');
eq(serverTotal(override), 999, 'a total override is the total');

// ─── 2. Parity: what the customer picked ──────────────────────────────────
{
  const [good, , best, screens, tracks] = packages.items;
  // The page always sends its live ticks, which start as the persisted ones.
  eq(serverTotal(packages, { tier: 'best', ticked: [screens] }), pageTotal(packages, { tier: 'best' }), 'switching to the Best package: same figure both sides');
  eq(serverTotal(packages, { tier: 'good', ticked: [screens, tracks] }), pageTotal(packages, { tier: 'good', ticked: [screens, tracks] }),
    'Good package + both add-ons: same figure both sides');
  eq(serverTotal(packages, { tier: 'better', ticked: [] }), pageTotal(packages, { tier: 'better', ticked: [] }),
    'un-ticking every add-on: same figure both sides');
  ok(serverTotal(packages, { tier: 'best', ticked: [tracks] }) > serverTotal(packages, { tier: 'good', ticked: [tracks] }),
    'the bigger package costs more');
  eq(serverTotal(packages, { tier: 'best', ticked: [tracks] }), pageTotal(packages, { tier: 'best', ticked: [tracks] }),
    'an add-on that was not pre-ticked is billed at its menu price, not its zeroed row');
  void good; void best;
}

// The page leaves addOns out when nothing is ticked (QuotePublic:
// `if (addOns.length) body.addOns = addOns`), so the server must read a missing
// list as "none ticked", not as "whatever was pre-ticked".
ok(/if \(addOns\.length\) body\.addOns = addOns;/.test(src), 'the page omits addOns when none are ticked');
eq(Q.validateSelection(packages, {}).addOns, [], 'the server reads a missing addOns list as none ticked');

// ─── 3. A request can choose, never invent ────────────────────────────────
{
  const sel = Q.validateSelection(packages, {
    addOns: ['screens', 'screens', 'free-pressure-wash', 42], optionKey: 'platinum', selection: { tier: 'ultra', grand: 1 }
  });
  eq(sel, { optionKey: null, addOns: ['screens'], tier: null }, 'unknown add-ons, packages and tiers are dropped; duplicates collapse');
  eq(Q.validateSelection(packages, { selection: { tier: 'best' } }).tier, 'best', 'a package the quote offers is kept');
  eq(Q.validateSelection(plain, { selection: { tier: 'best' } }).tier, null, 'a package on a quote with none is dropped');
  const many = Array.from({ length: 200 }, (_, i) => 'k' + i);
  ok(Q.validateSelection(packages, { addOns: many }).addOns.length === 0, 'a flood of made-up add-ons selects nothing');
}

// ─── 4. A changed price refuses — and only refuses ────────────────────────
{
  const figures = Q.computeQuoteMoney(plain, {});
  eq(Q.reconcileAcceptTotal(plain, { grand: figures.total }, false, 1001, figures, {}), null, 'unchanged quote: accept proceeds');
  const edited = { ...plain, items: [...plain.items, line('Added after sending', 1, 100)] };
  const drift = Q.reconcileAcceptTotal(edited, { grand: figures.total }, false, 1001, Q.computeQuoteMoney(edited, {}), {});
  eq(drift && drift.kind, 'snapshot', 'a quote edited after the link went out refuses');
  eq(Q.reconcileAcceptTotal(plain, { grand: figures.total }, false, 1001, figures, { selection: { grand: figures.total + 50 } })?.kind,
    'page', 'a page that showed a different figure refuses');
  eq(Q.reconcileAcceptTotal(plain, { grand: figures.total }, false, 1001, figures, { selection: { grand: figures.total + 0.01 } }), null,
    'a one-cent rounding difference does not refuse');
  eq(Q.reconcileAcceptTotal(plain, {}, false, 1001, figures, {}), null, 'an old snapshot with no stamped total does not block');
  const bundle = { quotes: [{ num: 1001, grand: figures.total }, { num: 1002, grand: 1 }] };
  eq(Q.reconcileAcceptTotal(plain, bundle, true, 1001, figures, {}), null, 'bundle: checks the right quote in the bundle');
  ok(!!Q.reconcileAcceptTotal(withDiscounts, bundle, true, 1002, Q.computeQuoteMoney(withDiscounts, {}), {}), 'bundle: a drifted quote in it refuses');
}

// ─── 5. Deposits ──────────────────────────────────────────────────────────
{
  const d = Q.computeQuoteMoney({ ...plain, depositPct: 25 }, {});
  eq([d.hasLadder, d.deposit, Q.r2(d.deposit + d.balance)], [true, Q.r2(d.total * 0.25), d.total], '25% deposit + balance = total');
  const flat = Q.computeQuoteMoney({ ...plain, deposit: 100 }, {});
  eq([flat.deposit, flat.balance], [100, Q.r2(flat.total - 100)], 'a flat deposit');
  eq(Q.computeQuoteMoney({ ...plain, deposit: 100, depositPct: 10 }, {}).deposit, Q.r2(Q.computeQuoteMoney(plain, {}).total * 0.1), 'a percentage wins over a flat figure');
  eq(Q.computeQuoteMoney({ ...plain, deposit: 99999 }, {}).hasLadder, false, 'a deposit bigger than the job is no deposit');
  eq(Q.computeQuoteMoney(plain, {}).deposit, 0, 'no deposit by default');
}

// ─── 6. Expiry and the business's own clock ───────────────────────────────
eq(Q.quoteExpiryDay({ expires: '2026-10-15' }), '2026-10-15', 'an explicit valid-until date wins');
eq(Q.quoteExpiryDay({ date: '2026-09-01' }), '2026-10-01', 'otherwise 30 days from the quote date');
eq(Q.quoteExpiryDay({}), null, 'no dates at all: never expires');
ok(/^\d{4}-\d{2}-\d{2}$/.test(Q.todayIn('America/Vancouver')), 'today in the business time zone is a date');
ok(/^\d{4}-\d{2}-\d{2}$/.test(Q.todayIn('Not/AZone')), 'a bad time zone falls back instead of throwing');

// ─── 7. What the customer reads names the business ────────────────────────
{
  const msg = Q.acceptMessages({ ownerName: 'Priya Shah', businessName: 'Northside Exteriors', phone: '(705) 555-0100' });
  ok(msg.expired.includes('Call or text Priya at (705) 555-0100'), 'refusals name the owner and number', msg.expired);
  ok(Q.acceptMessages({ businessName: 'Northside Exteriors' }).notFound.includes('Get in touch with Northside Exteriors'), 'no owner name: the business name');
  ok(Q.acceptMessages({}).error.includes('Get in touch with us'), 'nothing set: still a sentence');
  ok(msg.declinedAlready.includes('call or text Priya'), 'mid-sentence contact is lower-cased');
  const all = JSON.stringify([msg, Q.acceptMessages({})]);
  ok(!/\bSam\b|Collingwood|CWC/.test(all), 'no trace of the business this was ported from');
  ok(!/undefined|null/.test(all), 'no "undefined" or "null" in anything a customer reads');
}

// ─── 8. Wiring: the function reads the business from the token ────────────
{
  const fn = fs.readFileSync(path.join(REPO, 'functions', 'quote-fns.js'), 'utf8');
  const index = fs.readFileSync(path.join(REPO, 'functions', 'index.js'), 'utf8');
  ok(/require\('\.\/quote-fns\.js'\)/.test(index), 'index.js exports quoteAccept');
  ok(fn.includes('orgs/${org}/quotes/${num}'), 'the quote is read inside the business the share names');
  ok(/const org = share && typeof share\.org === 'string'/.test(fn), 'the business comes from the share doc, never the request');
  ok(!/body\.org|body\.total|body\.grand/.test(fn), 'the request cannot name a business or a price');
  ok(/runTransaction/.test(fn), 'the status flip is a transaction (two taps flip once)');
  ok(/todayIn\(profile\.timeZone\)/.test(fn), 'expiry is judged in the business time zone');
  ok(/sendPush\(org, 'quote'/.test(fn), 'the office is told by push, in that business only');
  const page = src;
  ok(!/A secure link for the/.test(page), 'the page does not promise a payment link that is not coming');
}

// The in-app alert for a customer's answer recognises what the function
// actually writes. It checked only CWC's old 'quoteAccept-fn' stamp, while
// the port writes lastEditedBy 'customer' + acceptedVia/declinedVia
// 'share-link', so no in-app "Quote accepted" alert ever fired.
{
  const fnSrc = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'functions', 'quote-fns.js'), 'utf8');
  const notifier = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'inboundNotifier.svelte.js'), 'utf8');
  ok(/lastEditedBy: 'customer'/.test(fnSrc) && /acceptedVia: 'share-link'/.test(fnSrc), 'the function stamps the customer and the share link');
  ok(/by === 'customer'/.test(notifier) && /q\?\.acceptedVia === 'share-link'/.test(notifier), 'the in-app alert listens for exactly that');
}

console.log(`quote-accept: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
