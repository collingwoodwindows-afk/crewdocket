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

console.log(`platform: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
