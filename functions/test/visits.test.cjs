'use strict';
const V = require('../lib/visits.js');
let pass = 0, fail = 0; const failures = [];
const eq = (a, b, m) => { if (JSON.stringify(a) === JSON.stringify(b)) pass++; else { fail++; failures.push(`${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); } };
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1';

eq(V.hitOf({ p: '/', r: 'www.google.com', s: 'Google Ads', c: 'ontario-pilot', n: '1' }, UA),
  { page: 'home', ref: 'google-com', source: 'google-ads', campaign: 'ontario-pilot', newSession: true }, 'a first visit from Google');
eq(V.hitOf({ p: '/window-cleaning-software', n: '0' }, UA).page, 'window-cleaning-software', 'a page path becomes its key');
eq(V.hitOf({ p: '/x', r: '' }, UA).ref, 'direct', 'no referrer is direct');
eq(V.hitOf({ p: '/' }, 'Googlebot/2.1'), null, 'bots are not counted');
eq(V.hitOf({ p: '/' }, ''), null, 'no user agent is not counted');
eq(V.hitOf({ p: 'https://evil.example/' }, UA), null, 'a path that is not a path is dropped');
eq(V.hitOf({ p: '/' + 'a'.repeat(200) }, UA), null, 'a huge path is dropped');
eq(V.keyOf('a.b/c$d', 'x'), 'a-b-c-d', 'odd characters become dashes');
eq(V.keyOf('', 'x'), 'x', 'empty falls back');

const now = Date.parse('2026-12-02T15:00:00Z');
const today = V.dayKey(now);
eq(today, '2026-12-02', 'day key is Ontario time');
const s = V.summarizeVisits([{ day: today, data: { sessions: 5, views: 9, page: { home: 6, 'snow-removal-prices-ontario': 3 }, ref: { 'google-com': 4, direct: 1 } } },
  { day: '2026-11-20', data: { sessions: 2, views: 2, ref: { direct: 2 } } }], now);
eq([s.visits, s.views, s.visits7], [7, 11, 5], 'totals over 30 days and the last 7');
eq(s.byDay.length, 30, 'thirty days, oldest first');
eq(s.byDay[29], { day: today, n: 5, views: 9 }, 'today is last');
eq(s.refs[0], { key: 'google-com', n: 4 }, 'top referrer first');
eq(s.pages.map((p) => p.key), ['home', 'snow-removal-prices-ontario'], 'pages by views');

if (fail) console.error(failures.map((f) => '  ✗ ' + f).join('\n'));
console.log(`visits: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
