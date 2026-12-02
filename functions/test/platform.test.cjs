// The platform view: who may see it, and how a business's facts become a row
// and the totals.
//
//   node functions/test/platform.test.cjs

'use strict';
const P = require('../lib/platform.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

const NOW = Date.parse('2026-10-06T16:00:00.000Z');
const daysAgo = (d) => new Date(NOW - d * 86400e3).toISOString();

// ── Who may look ───────────────────────────────────────────────────────────
ok(P.isPlatformAdmin('abc', 'abc,def'), 'a listed uid is let in');
ok(P.isPlatformAdmin('def', ' abc  def '), 'spaces and commas both separate the list');
ok(!P.isPlatformAdmin('xyz', 'abc,def'), 'an unlisted uid is refused');
ok(!P.isPlatformAdmin('abc', ''), 'an empty list lets nobody in');
ok(!P.isPlatformAdmin('', 'abc'), 'no uid is refused');
ok(!P.isPlatformAdmin('ab', 'abc'), 'a prefix of a listed uid is refused');
ok(!P.isPlatformAdmin(undefined, undefined), 'nothing set lets nobody in');

// ── Price book ─────────────────────────────────────────────────────────────
eq(P.pricedServices({ catalog: { a: { rate: 45 }, b: {}, c: { rate: 0 }, d: { rate: 10, hidden: true } } }), { priced: 2, total: 3 },
  'a $0 price counts as set; hidden services are left out');
eq(P.pricedServices(undefined), { priced: 0, total: 0 }, 'no price book is zero, not a crash');

// ── A row ──────────────────────────────────────────────────────────────────
const raw = {
  id: 'org1',
  org: { name: 'Northfield Lawn', trade: 'lawn', status: 'trial', createdAt: daysAgo(3), source: { ref: 'site-hero' } },
  owner: { email: 'dana@example.com', lastSignInTime: new Date(NOW - 2 * 86400e3).toUTCString(), lastRefreshTime: daysAgo(1) },
  members: 2,
  shared: { settings: { business: { regionCode: 'ON', city: 'Riverbend', ownerName: 'Dana' }, pricing: { catalog: { a: { rate: 45 }, b: {} } }, texting: null } },
  counts: { clients: 1, jobs: 1, quotes: 0, invoices: 1, paidInvoices: 0, leads: 0 },
  metaTimes: [daysAgo(10)]
};
const row = P.businessRow(raw, NOW);
eq([row.name, row.trade, row.region, row.ownerEmail, row.source], ['Northfield Lawn', 'lawn', 'ON', 'dana@example.com', 'site-hero'], 'the row carries who and where');
eq([row.priced, row.services, row.clients, row.invoices], [1, 2, 1, 1], 'the row carries the counts');
eq([row.stage, row.stageLabel], [4, 'first invoice'], 'the furthest step reached is the stage');
ok(row.activeThisWeek, 'a token refresh yesterday is active this week');
ok(Math.abs(row.lastActive - (NOW - 86400e3)) < 1000, 'last active is the latest of refresh, sign-in and writes');
eq(P.stageOf({ paidInvoices: 1 }), 5, 'a paid invoice is the last step');
eq(P.stageOf({}), 0, 'nothing done is signed up');

const quiet = P.businessRow({ id: 'org2', org: { name: 'Quiet Co', createdAt: daysAgo(40) }, owner: { lastSignInTime: daysAgo(30) } }, NOW);
ok(!quiet.activeThisWeek, 'a month without activity is not active');
eq(quiet.stage, 0, 'a business with nothing is at signed up');

// ── Totals ─────────────────────────────────────────────────────────────────
const s = P.summarize([row, quiet], NOW);
eq([s.businesses, s.new7, s.new30, s.active7], [2, 1, 1, 1], 'counts of businesses, new and active');
eq(s.funnel.map((f) => f.n), [2, 1, 1, 1, 1, 0], 'the funnel counts everyone who reached at least each step');
eq(s.crew, 1, 'crew is members other than the owner');
eq(s.signupsByDay.length, 30, 'thirty days of signups');
eq(s.signupsByDay.reduce((n, d) => n + d.n, 0), 1, 'only signups inside the 30 days are charted');
eq(s.bySource[0], { key: 'site-hero', n: 1 }, 'sources are tallied');

const campaign = { utm_source: 'google', utm_campaign: 'on-window-cleaning-search' };
const subscribed = P.businessRow({
  ...raw, org: { ...raw.org, source: campaign, billing: { status: 'active', subscriptionId: 'sub_1' } },
  counts: { quotes: 3, acceptedQuotes: 1 }
}, NOW);
const trialing = P.businessRow({
  ...raw, org: { ...raw.org, source: campaign, billing: { status: 'trialing', subscriptionId: 'sub_2' } }
}, NOW);
eq(P.summarize([subscribed, trialing, quiet], NOW).campaigns,
  [{ name: campaign.utm_campaign, signups: 2, quoted: 1, accepted: 1, active: 1 }],
  'campaign conversions count each business once and distinguish trialing from active');

// ── Texting accounts ─────────────────────────────────────────────────────
eq(P.textingAccountRow(null, null), { number: '', allowed: false, suspended: false, requestedAt: 0, requestedArea: '', dailyCap: 0, textsMonth: 0, segmentsMonth: 0 }, 'no texting account reads as nothing');
const ta = P.textingAccountRow({ number: '+17055550100', status: 'active', subSid: 'ACsecret', allowed: true, dailyCap: 300, requestedAt: '2026-10-01T12:00:00Z', requestedArea: '705' }, { textsOut: 41, segmentsOut: 57 });
eq([ta.number, ta.allowed, ta.dailyCap, ta.textsMonth, ta.segmentsMonth, ta.requestedArea], ['+17055550100', true, 300, 41, 57, '705'], 'a live number with its month of use');
ok(ta.requestedAt > 0, 'the request time is millis');
ok(!JSON.stringify(ta).includes('ACsecret'), 'the subaccount id never reaches the console');
eq(P.textingAccountRow({ number: '+17055550100', status: 'pending' }).number, '', 'a half-bought number is not shown as live');
const asked = P.businessRow({ id: 'o3', org: { name: 'Asked' }, textingAcct: { requestedAt: NOW - 1000 } }, NOW);
const granted = P.businessRow({ id: 'o4', org: { name: 'Granted' }, textingAcct: { requestedAt: NOW - 1000, allowed: true } }, NOW);
const has = P.businessRow({ id: 'o5', org: { name: 'Has' }, textingAcct: { number: '+17055550199', status: 'active' }, textingMonth: { segmentsOut: 12 } }, NOW);
const ts = P.summarize([asked, granted, has], NOW);
eq([ts.numbers, ts.numberRequests, ts.segmentsMonth], [1, 1, 12], 'numbers live, requests waiting on the team, and the month of segments');

console.log(`platform: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
