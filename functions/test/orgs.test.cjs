// Account logic: signup validation, the documents a new business starts with,
// invite planning, code redemption rules and rate limiting.
//
//   node functions/test/orgs.test.cjs

'use strict';
const O = require('../lib/orgs.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// ─── signup validation ────────────────────────────────────────────────────
const good = { businessName: 'Northside Exteriors', email: ' Priya@Example.com ', password: 'hunter22x', trade: 'pressure-washing', ownerName: 'Priya' };
{
  const r = O.validateSignup(good);
  ok(!r.error, 'a complete signup is accepted', r.error);
  eq(r.value.email, 'priya@example.com', 'email is trimmed and lowercased');
  eq(r.value.key, 'priya', 'the owner key is the lowercase name');
  eq(r.value.trade, 'pressure-washing', 'trade kept');
}
eq(O.validateSignup({ ...good, businessName: 'A' }).error, 'invalid-name', 'one-letter business name refused');
eq(O.validateSignup({ ...good, email: 'nope' }).error, 'invalid-email', 'bad email refused');
eq(O.validateSignup({ ...good, password: 'short' }).error, 'weak-password', 'short password refused');
eq(O.validateSignup({ ...good, password: 'x'.repeat(201) }).error, 'password', 'overlong password refused');
eq(O.validateSignup({ ...good, trade: 'Window Cleaning!' }).error, 'invalid-trade', 'malformed trade refused');
eq(O.validateSignup({ ...good, trade: 'hvac' }).error, 'invalid-trade', 'a trade we do not offer is refused');
eq(O.validateSignup({ ...good, trade: 'snow-removal' }).value.trade, 'snow-removal', 'snow removal is a trade');
eq(O.validateSignup({ ...good, trade: '' }).value.trade, 'window-cleaning', 'no trade means the default');
eq(O.validateSignup({ ...good, ownerName: '' }).value.ownerName, 'Priya', 'no name falls back to the email');
eq(O.validateSignup({ ...good, ownerName: 'Owner' }).error, 'invalid-owner-name', "a reserved name ('owner') is refused");
eq(O.validateSignup(null).error, 'invalid-name', 'an empty body is refused, not thrown on');
eq(O.cleanText('  a\u0000b \n c  '), 'a b c', 'control characters and runs of space collapse');

// ─── a new business ───────────────────────────────────────────────────────
{
  const value = O.validateSignup(good).value;
  const plan = O.planOrg({ orgId: 'org1', uid: 'u1', value, now: Date.parse('2026-09-24T12:00:00Z') });
  const paths = plan.writes.map(([p]) => p);
  eq(paths, ['orgs/org1', 'orgs/org1/members/u1', 'orgs/org1/meta/shared', 'orgs/org1/meta/private',
    'orgs/org1/meta/counters', 'users/u1'], 'exactly the six starting documents');
  const org = plan.writes[0][1];
  eq(org.status, 'trial', 'starts on a trial');
  eq(org.trialEndsAt, '2026-10-24T12:00:00.000Z', 'thirty-day trial');
  const shared = plan.writes[2][1];
  eq(shared.settings.business.name, 'Northside Exteriors', 'business name seeded into settings');
  eq(shared.settings.business.ownerName, 'Priya', 'owner name seeded');
  eq(shared.settings.trade.key, 'pressure-washing', 'trade seeded where trades.js reads it');
  const book = shared.settings.pricing;
  ok(book && book.order && book.order.length > 5, "the price book starts with the trade's services", JSON.stringify(book?.order));
  ok(book.order.includes('driveway-wash') && !book.order.includes('wc-int'), '…the pressure-washing ones, not window cleaning');
  ok(!JSON.stringify(book).includes('"rate"'), '…and no prices');
  const again = O.planOrg({ orgId: 'org2', uid: 'u2', value, now: 0 }).writes[2][1].settings.pricing;
  again.catalog['driveway-wash'].label = 'changed';
  ok(book.catalog['driveway-wash'].label !== 'changed', 'each business gets its own copy of the pack');
  eq(shared.crewRoster[0].role, 'owner', 'the roster starts with the owner');
  ok(shared.crewRoster[0].notCrew, 'the owner is not a crew pay line');
  eq(plan.writes[3][1], { pay: {} }, 'pay rates start empty, owner-only');
  eq(plan.claims, { org: 'org1', role: 'owner', key: 'priya' }, 'claims carry org, role and key');
  ok(!JSON.stringify(plan).includes('hunter22x'), 'the password is written nowhere');
}

// ─── invites ──────────────────────────────────────────────────────────────
const roster = [
  { key: 'priya', name: 'Priya', role: 'owner' },
  { key: 'marcus', name: 'Marcus', role: 'cleaner', phone: '+17055550110' }
];
{
  const r = O.planInvite({ body: { name: 'Tomas', role: 'cleaner' }, roster, memberKeys: ['priya'], callerRole: 'owner' });
  eq(r.value.key, 'tomas', 'a new person gets their own key');
  eq(r.value.entry, { key: 'tomas', name: 'Tomas', role: 'cleaner', phone: '', notCrew: false }, 'and a crew roster row');
}
{
  const r = O.planInvite({ body: { name: 'marcus', role: 'cleaner' }, roster, memberKeys: ['priya'], callerRole: 'owner' });
  eq(r.value.name, 'Marcus', 'inviting someone already on the roster keeps their spelling');
  eq(r.value.entry.phone, '+17055550110', '…and their phone');
}
eq(O.planInvite({ body: { name: 'Marcus' }, roster, memberKeys: ['priya', 'marcus'], callerRole: 'owner' }).error,
  'already-member', 'someone who already has a login is not invited twice');
eq(O.planInvite({ body: { name: 'Priya' }, roster, memberKeys: [], callerRole: 'owner' }).error,
  'invalid-name', 'the owner cannot be invited as crew');
eq(O.planInvite({ body: { name: 'Dana' }, roster, memberKeys: [], callerRole: 'cleaner' }).error,
  'permission-denied', 'crew cannot invite');
eq(O.planInvite({ body: { name: 'Dana', role: 'admin' }, roster, memberKeys: [], callerRole: 'admin' }).error,
  'permission-denied', 'only the owner makes an admin');
eq(O.planInvite({ body: { name: 'Dana', role: 'sales' }, roster, memberKeys: [], callerRole: 'admin' }).value.entry.notCrew,
  true, 'a salesperson is not a crew pay line');
eq(O.planInvite({ body: { name: 'Dana', role: 'emperor' }, roster, memberKeys: [], callerRole: 'owner' }).value.role,
  'cleaner', 'an unknown role becomes crew');
eq(O.planInvite({ body: { name: '' }, roster, memberKeys: [], callerRole: 'owner' }).error, 'invalid-name', 'a name is required');

eq(O.withRosterEntry(roster, { key: 'marcus', name: 'Marcus', role: 'cleaner', uid: 'u2' })[1].uid, 'u2',
  'withRosterEntry updates a row in place');
eq(O.withRosterEntry(roster, { key: 'tomas', name: 'Tomas', role: 'cleaner' }).length, 3,
  'withRosterEntry appends a new row');

// ─── codes and redemption ─────────────────────────────────────────────────
{
  let i = 0;
  const seq = [0, 4, 2, 9, 1, 7, 5];
  const code = O.makeCode(() => seq[i++ % seq.length]);
  eq(code.length, 6, 'codes are six digits');
  ok(code[0] !== '0', 'a code never starts with 0', code);
  ok(/^[a-z2-9]{22}$/.test(O.makeLinkToken(() => 3)), 'link tokens are 22 unambiguous characters');
}
const now = Date.parse('2026-09-24T12:00:00Z');
const live = { org: 'o', key: 'tomas', expiresAt: '2026-09-30T00:00:00Z' };
eq(O.checkInvite(live, now), { ok: true }, 'a live code redeems');
eq(O.checkInvite(null, now).error, 'no-such-code', 'a missing code is no-such-code');
eq(O.checkInvite({ ...live, usedAt: 'x' }, now).status, 410, 'a used code is 410');
eq(O.checkInvite({ ...live, expiresAt: '2026-09-01T00:00:00Z' }, now).error, 'expired', 'an old code is expired');
eq(O.checkInvite({ ...live, revokedAt: 'x' }, now).error, 'no-such-code', 'a revoked code reads as missing');

// ─── rate limiting ────────────────────────────────────────────────────────
{
  let state = null;
  const results = [];
  for (let k = 0; k < 7; k++) {
    const r = O.rateStep(state, { now: 1000 + k, windowMs: 3600e3, max: 5 });
    results.push(r.allowed); state = r.next;
  }
  eq(results, [true, true, true, true, true, false, false], 'the sixth call in a window is refused');
  eq(O.rateStep(state, { now: 1000 + 3600e3, windowMs: 3600e3, max: 5 }).allowed, true, 'a new window starts fresh');
}

// ─── where a new business works: tax and clock from its phone ─────────────
{
  eq(O.regionForPhone('(705) 555-0100'), 'ON', 'a 705 number is Ontario');
  eq(O.regionForPhone('+1 403 555 0100'), 'AB', 'a +1 403 number is Alberta');
  eq(O.regionForPhone('604-555-0100'), 'BC', 'a 604 number is BC');
  eq(O.regionForPhone('212-555-0100'), '', 'a New York number is not a province');
  eq(O.regionForPhone(''), '', 'no phone, no guess');
  const plan = (phone) => O.planOrg({ orgId: 'o1', uid: 'u1', value: { ...O.validateSignup({ ...good, phone }).value } }).writes
    .find(([p]) => p === 'orgs/o1/meta/shared')[1].settings;
  const ab = plan('403-555-0100');
  eq([ab.tax && ab.tax.hstRate, ab.business.taxLabel, ab.business.timeZone, ab.business.regionCode], [0.05, 'GST', 'America/Edmonton', 'AB'],
    'an Alberta crew starts at 5% GST on Mountain time');
  const on = plan('705-555-0100');
  eq([on.tax.hstRate, on.business.taxLabel, on.business.timeZone], [0.13, 'HST', 'America/Toronto'], 'an Ontario crew starts at 13% HST');
  const qc = plan('514-555-0100');
  eq([qc.tax.hstRate, qc.business.taxLabel], [0.14975, 'GST + QST'], 'a Quebec crew starts at GST + QST');
  const none = plan('');
  ok(!('tax' in none) && !('taxLabel' in none.business) && !('timeZone' in none.business), 'no phone: nothing guessed, the app asks');
  const us = plan('212-555-0100');
  ok(!('tax' in us), 'a US phone: no Canadian tax is assumed');

  // Signup sends no phone today — the browser's time zone is the signal.
  const planTz = (timeZone, phone = '') => O.planOrg({ orgId: 'o1', uid: 'u1', value: { ...O.validateSignup({ ...good, phone, timeZone }).value } }).writes
    .find(([p]) => p === 'orgs/o1/meta/shared')[1].settings;
  const cal = planTz('America/Edmonton');
  eq([cal.tax && cal.tax.hstRate, cal.business.taxLabel, cal.business.regionCode, cal.business.timeZone], [0.05, 'GST', 'AB', 'America/Edmonton'],
    'a browser in Calgary: Alberta, 5% GST');
  const hfx = planTz('America/Halifax');
  eq([hfx.tax.hstRate, hfx.business.regionCode], [0.14, 'NS'], 'a browser in Halifax: Nova Scotia, 14% HST');
  const tb = planTz('America/Thunder_Bay');
  eq([tb.business.regionCode, tb.business.timeZone], ['ON', 'America/Thunder_Bay'], "the browser's own zone is kept when it is in the province");
  const both = planTz('America/Vancouver', '403-555-0100');
  eq([both.business.regionCode, both.business.timeZone], ['AB', 'America/Edmonton'], 'a phone outranks the browser (and the clock follows the province)');
  ok(!('tax' in planTz('America/New_York')), 'a US browser: no Canadian tax is assumed');
  ok(!('tax' in planTz('../../etc/passwd')), 'a junk time zone is ignored');
  eq(O.validateSignup({ ...good, timeZone: 'America/Edmonton' }).value.timeZone, 'America/Edmonton', 'the time zone is kept through validation');
  eq(O.validateSignup({ ...good, timeZone: '<script>' }).value.timeZone, '', '…and junk is dropped');
}

// ── Where they came from ─────────────────────────────────────────────────
{
  const src = O.validateSignup({ ...good, source: { ref: 'Site-Hero', utm_source: 'reddit', referrer: 'google.com', evil: 'x' } }).value.source;
  eq(src, { ref: 'site-hero', utm_source: 'reddit', referrer: 'google.com' }, 'known source tags are kept, lowercased; others dropped');
  eq(O.validateSignup({ ...good, source: { ref: '<script>' } }).value.source, null, 'a junk tag is dropped, never stored');
  eq(O.validateSignup({ ...good, source: 'site' }).value.source, null, 'a source that is not an object is ignored');
  ok(!!O.validateSignup({ ...good, source: { ref: '../../x' } }).value, 'a bad source never blocks a signup');
  const v = O.validateSignup({ ...good, source: { ref: 'made-with' } }).value;
  eq(O.planOrg({ orgId: 'o', uid: 'u', value: v, now: 0 }).writes[0][1].source, { ref: 'made-with' }, 'the business record keeps its source');
  const none = O.validateSignup(good).value;
  ok(!('source' in O.planOrg({ orgId: 'o', uid: 'u', value: none, now: 0 }).writes[0][1]), 'no source, no field');
}

// ── Google signup: no password, everything else still checked ────────────
{
  const g = { businessName: 'Test Co', email: 'Al@Example.ca', ownerName: 'Al Smith' };
  const v = O.validateSignup(g, { passwordless: true });
  ok(!v.error, 'a Google signup needs no password');
  eq(v.value && v.value.password, '', 'and carries none');
  eq(O.validateSignup(g).error, 'weak-password', 'the password route still demands one');
  eq(O.validateSignup({ ...g, businessName: '' }, { passwordless: true }).error, 'invalid-name', 'a Google signup still needs a business name');
}

console.log(`\norgs: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
