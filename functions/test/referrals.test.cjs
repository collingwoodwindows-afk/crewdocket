// Referrals, server side: the settings, codes and links, a referred request,
// the customer page's link, and that the app's config reads the same.
//
//   node functions/test/referrals.test.cjs
'use strict';
const R = require('../lib/referrals.js');
const L = require('../lib/leads.js');
const H = require('../lib/hub.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

eq(R.referralConfig({}), { on: false, reward: 0, friendReward: 0 }, 'off by default');
eq(R.referralConfig({ referrals: { on: true, reward: 20.4, friendReward: '10' } }), { on: true, reward: 20, friendReward: 10 }, 'whole dollars');
eq(R.referralConfig({ referrals: { on: 'yes', reward: 9999, friendReward: -5 } }), { on: false, reward: 0, friendReward: 0 }, 'only a real true; silly amounts are nothing');
ok(/^[a-z0-9]{8}$/.test(R.newRefCode(require('crypto').randomBytes)), 'codes: 8 base-36 characters');
eq(R.refLink('abcdefghijkl', 'k3x9p2qa'), '/r/abcdefghijkl?ref=k3x9p2qa', 'the friend\'s link');
eq([R.refLink('', 'k3x9p2qa'), R.refLink('abcdefghijkl', 'BAD!')], ['', ''], 'no form or a bad code: no link');
eq([R.readRef(' K3X9P2QA '), R.readRef('../x'), R.readRef(null)], ['k3x9p2qa', '', ''], 'reading a code off a request');

// A request through the link.
const form = { services: ['Mow'], referral: { friendReward: 10 } };
const v = L.validateRequest({ name: 'Alex Moreau', phone: '705-555-0199', services: ['Mow'], ref: 'k3x9p2qa', elapsedMs: 9000 }, form).value;
eq(v.ref, 'k3x9p2qa', 'the code rides through validation');
eq(L.validateRequest({ name: 'Alex', phone: '705-555-0199', ref: 'nope!', elapsedMs: 9000 }, form).value.ref, '', 'a junk code is dropped');
v.referredBy = { clientId: 2, name: 'Priya Nand', friendReward: 10 };
const lead = L.newLead(9, v, '2026-10-13T12:00:00Z', 'f');
eq(lead.referredBy, { clientId: 2, name: 'Priya Nand', friendReward: 10 }, 'the lead knows who sent them');
ok(/Referred by Priya Nand\. Promised \$10 off their first visit\./.test(lead.notes), 'and says so in its notes', lead.notes);
ok(/referred by Priya Nand/.test(L.pushText(v).body), 'and on the office\'s phone');

// The customer page.
const settings = { leadForm: { id: 'abcdefghijkl' }, referrals: { on: true, reward: 20, friendReward: 10 } };
const doc = H.hubDoc({ client: { id: 2, name: 'Priya Nand', refCode: 'k3x9p2qa' }, settings });
eq(doc.referral, { link: '/r/abcdefghijkl?ref=k3x9p2qa', reward: 20, friendReward: 10 }, 'their page carries their link and the rewards');
eq(H.hubDoc({ client: { id: 2, name: 'P', refCode: 'k3x9p2qa' }, settings: { ...settings, referrals: { on: false } } }).referral, null, 'program off: no link');
eq(H.hubDoc({ client: { id: 2, name: 'P' }, settings }).referral, null, 'no code yet: no link');
ok(H.letterheadChanged({ referrals: { on: false } }, { referrals: { on: true } }), 'turning the program on rebuilds every customer page');
ok(H.letterheadChanged({ referrals: { on: true, reward: 20 } }, { referrals: { on: true, reward: 25 } }), '…and so does changing the reward');

// The app reads the same settings the same way.
(async () => {
  const app = await import('../../app/src/lib/referrals.js');
  for (const s of [{}, { referrals: { on: true, reward: 20.4, friendReward: '10' } }, { referrals: { on: 'yes', reward: 9999, friendReward: -5 } }]) {
    eq(app.referralConfig(s), R.referralConfig(s), 'app and server agree on ' + JSON.stringify(s));
  }
  console.log(`referrals: ${pass} passed, ${fail} failed`);
  if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
})();
