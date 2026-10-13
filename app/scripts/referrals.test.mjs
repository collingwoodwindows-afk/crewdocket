// Referrals, the app's half: who's due a thank-you, the text, the credit
// and where each piece lives.
//
//   node scripts/referrals.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import * as R from '../src/lib/referrals.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n, d = '') => { if (c) pass++; else failures.push(n + (d ? ' — ' + d : '')); };
const eq = (n, g, w) => ok(JSON.stringify(g) === JSON.stringify(w), n, `got ${JSON.stringify(g)}, want ${JSON.stringify(w)}`);

const clients = [{ id: 2, name: 'Priya Nand', phone: '705-555-0181' }, { id: 7, name: 'Alex Moreau' }, { id: 8, name: 'Sam Lee' }];
const leads = [
  { id: 1, name: 'Alex Moreau', referredBy: { clientId: 2, name: 'Priya Nand' }, _convertedTo: 7, createdAt: '2026-10-01' },
  { id: 2, name: 'Sam Lee', referredBy: { clientId: 2, name: 'Priya Nand' }, _convertedTo: 8, createdAt: '2026-10-02' },
  { id: 3, name: 'Jo', referredBy: { clientId: 2, name: 'Priya Nand' }, createdAt: '2026-10-03' },
  { id: 4, name: 'Thanked', referredBy: { clientId: 2 }, _convertedTo: 7, referralThankedAt: 'x' },
  { id: 5, name: 'Gone referrer', referredBy: { clientId: 99 }, _convertedTo: 7 },
  { id: 6, name: 'Not referred', _convertedTo: 7 }
];
const jobs = [{ clientId: 7, status: 'done' }, { clientId: 8, status: 'scheduled' }];
eq('due a thank-you: the friend became a client and their first job is done', R.pendingThanks(leads, clients, jobs).map((p) => [p.lead.id, p.referrer.name, p.friend.name]), [[1, 'Priya Nand', 'Alex Moreau']]);
eq('the thank-you text', R.thanksText({ name: 'Priya', friend: 'Alex Moreau', reward: 20, business: 'Northfield Lawn' }),
  'Hi Priya, thanks for sending Alex our way! As a thank-you, $20 comes off your next visit. — Northfield Lawn');
eq('no reward set: just thanks', R.thanksText({ name: 'Priya', friend: '', reward: 0 }), 'Hi Priya, thanks for sending your friend our way!');
eq('credit owed', [R.creditOf({ referralCredit: 20 }), R.creditOf({}), R.creditOf({ referralCredit: -5 }), R.creditOf(null)], [20, 0, 0, 0]);
eq('…as a line on their bill', R.creditLine(20), { kind: 'discount', description: 'Referral thank-you', percent: false, qty: 1, rate: 20, amount: 20 });

// Wiring.
ok(/<ReferralSettings \/>/.test(read('routes/Settings.svelte')) && /'set-referrals'/.test(read('routes/Settings.svelte')), 'Settings has Referrals');
ok(/referral: referralOn\(\)/.test(read('lib/leadForm.js')) && /store\.settings\?\.referrals/.test(read('lib/LeadFormSync.svelte')), 'the public form says when the program is on, and republishes when it changes');
const form = read('lib/LeadFormPublic.svelte');
ok(/get\('ref'\)/.test(form) && /\.\.\.\(ref \? \{ ref \} : \{\}\)/.test(form), 'the form passes the link\'s code along');
ok(/A friend sent you/.test(form), 'and tells the friend what they get');
ok(/Send a friend/.test(read('lib/ClientHubPublic.svelte')) && /navigator\.share/.test(read('lib/ClientHubPublic.svelte')), 'every customer page has their link, shareable');
ok(/<ReferralBlock \{lead\}/.test(read('lib/LeadDrill.svelte')), 'the lead shows who referred it');
const inv = read('lib/InvoiceDrill.svelte');
ok(/creditLine\(amount\)/.test(inv) && /referralCredit: 0/.test(inv), 'the thank-you comes off their next bill in one tap');
ok(/key: 'referral-thanks'/.test(read('routes/Dashboard.svelte')), 'the dashboard says who to thank');

console.log(`referrals: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
