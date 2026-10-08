// Crash reports: what is kept, what is scrubbed, and how one failure is
// recognised across phones and deploys.
//
//   node functions/test/clientErrors.test.cjs

'use strict';
const E = require('../lib/clientErrors.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// ── Scrubbing ─────────────────────────────────────────────────────────────
eq(E.scrub('No client for hal@example.com'), 'No client for [email]', 'emails go');
eq(E.scrub('Texting (705) 555-0142 failed'), 'Texting [number] failed', 'phone numbers go');
eq(E.scrub('+17055550142 refused'), '[number] refused', 'e164 numbers go');
eq(E.scrub('opened /s/hub_7_k3n8vq2p9xrtab12'), 'opened /s/[link]', "a customer's link goes");
eq(E.scrub('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig'), 'Bearer [token]', 'sign-in tokens go');
eq(E.scrub('at index-CvWbpJyO.js:12:3456'), 'at index-CvWbpJyO.js:12:3456', 'file positions stay');
eq(E.scrub('Cannot read properties of undefined (reading 2026)'), 'Cannot read properties of undefined (reading 2026)', 'a short number stays');

// ── Cleaning ──────────────────────────────────────────────────────────────
const raw = {
  source: 'uncaught', name: 'TypeError', message: "Cannot read properties of undefined (reading 'total') for jo@x.ca",
  frame: 'at Ze (https://app.crewdocket.com/assets/JobDrill-B1WHiKKQ.js:3:1234)', stack: 'x'.repeat(5000),
  v: 'index-CvWbpJyO.js', route: '#/jobs', ua: 'Mozilla/5.0 (iPhone)', standalone: true, org: 'should-not-store', uid: 'nope'
};
const c = E.cleanReport(raw);
eq(c.message, "Cannot read properties of undefined (reading 'total') for [email]", 'the message is kept, scrubbed');
eq(c.stack.length, E.LIMITS.stack, 'a long stack is clipped');
eq([c.source, c.name, c.v, c.route, c.standalone], ['uncaught', 'TypeError', 'index-CvWbpJyO.js', '/jobs', true], 'the rest of the report');
ok(!('org' in c) && !('uid' in c), 'nothing that names a business or a person is kept');
eq(E.cleanReport(JSON.stringify(raw)).message, c.message, 'a text body (sendBeacon) is read the same');
eq(E.cleanReport({ message: '' }), null, 'no message, nothing kept');
eq(E.cleanReport('not json'), null, 'junk is dropped');
eq(E.cleanReport({ message: 'x', source: 'evil', v: '../../x', route: 'javascript:alert(1)' }), { source: 'other', name: 'Error', message: 'x', frame: '', stack: '', v: '', route: '', ua: '', standalone: false }, 'unknown sources, versions and routes are refused');

eq(E.cleanReport({ message: 'x', route: '/s/hub_7_k3n8vq2p9xrtab12' }).route, '/s', "a customer page's path is cut to /s — its key is never kept");
eq(E.cleanReport({ message: 'x', route: '/r/744rasurns9n7rtt' }).route, '/r', 'a request form path is cut to /r');

// ── Fingerprints ──────────────────────────────────────────────────────────
const a = E.cleanReport({ source: 'uncaught', name: 'TypeError', message: 'Job 1042 missing', frame: 'at x (https://app.crewdocket.com/assets/JobDrill-B1WHiKKQ.js:3:1234)' });
const b = E.cleanReport({ source: 'uncaught', name: 'TypeError', message: 'Job 1077 missing', frame: 'at x (https://app.crewdocket.com/assets/JobDrill-Zq81mmXp.js:3:9981)' });
const d = E.cleanReport({ source: 'uncaught', name: 'TypeError', message: 'Invoice missing', frame: 'at x (JobDrill-B1WHiKKQ.js:3:1)' });
eq(E.fingerprint(a), E.fingerprint(b), 'the same failure on another record and another deploy is one entry');
ok(E.fingerprint(a) !== E.fingerprint(d), 'a different failure is its own entry');
eq(E.normalizeFrame('at Ze (https://app.crewdocket.com/assets/JobDrill-B1WHiKKQ.js?v=2:3:1234)'), 'at Ze (/assets/JobDrill.js)', 'build hash, query and position come off a frame');

// ── The console row ───────────────────────────────────────────────────────
const NOW = Date.parse('2026-10-08T20:00:00Z');
const row = E.consoleRow('fp1', { message: 'x', count: 4, lastAt: NOW - 3600e3, resolvedAt: NOW - 7200e3, firstAt: NOW - 86400e3 }, NOW);
eq([row.open, row.reopened, row.recent], [true, true, true], 'fixed, then seen again: open and marked as back');
const quiet = E.consoleRow('fp2', { message: 'x', count: 1, lastAt: NOW - 9 * 86400e3, resolvedAt: NOW - 86400e3 }, NOW);
eq([quiet.open, quiet.reopened, quiet.recent], [false, false, false], 'fixed and not seen since: closed');
eq(E.dayKey(NOW), '2026-10-08', 'the daily counter key');

console.log(`client errors: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
