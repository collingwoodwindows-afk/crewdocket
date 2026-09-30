// "They opened it": what one look at a customer link records.
//
//   node functions/test/views.test.cjs

'use strict';
const V = require('../lib/views.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

const T0 = '2026-10-01T15:00:00.000Z';
const plus = (min) => new Date(Date.parse(T0) + min * 60000).toISOString();

// ── Which record a token names ─────────────────────────────────────────────
eq(V.shareKind('quote_1001_ab12cd'), 'quote', 'quote_ token');
eq(V.shareKind('inv_1001_ab12cd'), 'invoice', 'inv_ token');
eq(V.shareKind('bundle_ab12cd'), 'bundle', 'bundle_ token');
eq(V.shareKind('quote_1001_ab12cd', { kind: 'bundle' }), 'bundle', "the share doc's own kind wins");
eq(V.shareKind('lead_1'), '', 'anything else: nothing');
ok(V.TOKEN_RE.test('quote_1001_e3ew9hjdvban') && V.TOKEN_RE.test('inv_0042_k3n8vq2p9xrt'), 'real tokens are well-formed');
ok(!V.TOKEN_RE.test('quote_1001/../x') && !V.TOKEN_RE.test('') && !V.TOKEN_RE.test('x'.repeat(300)), 'junk is not');

// ── A quote ─────────────────────────────────────────────────────────────────
const sent = { status: 'sent', sentAt: '2026-09-30T12:00:00.000Z' };
const r1 = V.viewPatch(sent, 'quote', T0);
eq(r1 && r1.patch, { lastViewedAt: T0, viewCount: 1, viewedAt: T0, status: 'viewed' }, 'first look at a sent quote: viewed, stamped, counted');
ok(r1 && r1.first === true, '…and it is the first look');
const afterFirst = { ...sent, ...r1.patch };
eq(V.viewPatch(afterFirst, 'quote', plus(5)), null, 'a refresh five minutes later is the same look');
const r2 = V.viewPatch(afterFirst, 'quote', plus(90));
eq(r2 && r2.patch, { lastViewedAt: plus(90), viewCount: 2 }, 'coming back later counts again; the first look and the stage stay put');
ok(r2 && r2.first === false, '…and is not "first"');
eq(V.viewPatch({ status: 'draft' }, 'quote', T0).patch.status, 'viewed', 'a draft someone sent without marking it: viewed');
eq(V.viewPatch({ status: 'accepted' }, 'quote', T0), null, 'an accepted quote is left alone');
eq(V.viewPatch({ status: 'declined' }, 'quote', T0), null, 'so is a declined one');

// ── An invoice ──────────────────────────────────────────────────────────────
const bill = { total: 80, paid: false };
eq(V.viewPatch(bill, 'invoice', T0).patch, { lastViewedAt: T0, viewCount: 1, viewedAt: T0 }, 'an invoice gets the stamps, no stage');
eq(V.viewPatch({ total: 80, paid: true }, 'invoice', T0), null, 'a paid invoice (a receipt re-read) is not news');
eq(V.viewPatch(null, 'invoice', T0), null, 'no record, nothing');

console.log(`views: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
