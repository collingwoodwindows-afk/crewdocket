// Referrals end to end on the emulators.
//
//   node app/scripts/referrals.e2e.mjs      (emulators running; the walk business has a request form)
//
// Program on → a customer's page gets their own link and they get a code →
// a request through the link lands as "Referred by" them (with the friend's
// promised discount) → they can't refer themselves → off again, links gone.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const owners = require('../../.emulator-local/local-owners.json');
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FN = 'http://127.0.0.1:5001/demo-crewdocket/us-central1';
const FS = 'http://127.0.0.1:8080/v1/projects/demo-crewdocket/databases/(default)/documents';
const ADMIN = { authorization: 'Bearer owner', 'content-type': 'application/json' };

let pass = 0, fail = 0;
const ok = (c, n, d = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (d ? ' — ' + d : '')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const val = (f) => f == null ? undefined : ('stringValue' in f ? f.stringValue : 'integerValue' in f ? Number(f.integerValue) : 'doubleValue' in f ? f.doubleValue : 'booleanValue' in f ? f.booleanValue : 'nullValue' in f ? null : 'mapValue' in f ? Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, val(x)])) : 'arrayValue' in f ? (f.arrayValue.values || []).map(val) : undefined);
const enc = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } } : { stringValue: String(v) };
async function get(path) {
  const r = await fetch(`${FS}/${path}`, { headers: ADMIN });
  if (!r.ok) return null;
  const j = await r.json();
  return Object.fromEntries(Object.entries(j.fields || {}).map(([k, f]) => [k, val(f)]));
}
async function list(path) {
  const j = await (await fetch(`${FS}/${path}?pageSize=300`, { headers: ADMIN })).json();
  return (j.documents || []).map((d) => Object.fromEntries(Object.entries(d.fields || {}).map(([k, f]) => [k, val(f)])));
}
const patch = (path, field, value) => fetch(`${FS}/${path}?updateMask.fieldPaths=${encodeURIComponent(field)}`, { method: 'PATCH', headers: ADMIN, body: JSON.stringify({ fields: field.includes('.') ? { [field.split('.')[0]]: { mapValue: { fields: { [field.split('.')[1]]: enc(value) } } } } : { [field]: enc(value) } }) });

const r0 = await fetch(`${AUTH}/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: owners[1].email, password: owners[1].password, returnSecureToken: true }) });
const me = await r0.json();
const org = JSON.parse(Buffer.from(me.idToken.split('.')[1], 'base64url').toString()).org;
console.log('referrals e2e');

const shared = await get(`orgs/${org}/meta/shared`);
const formId = shared?.settings?.leadForm?.id;
if (!formId) { console.log('  needs the request form switched on for the walk business'); process.exit(1); }
const form = await get(`publicForms/${formId}`);
const clients = await list(`orgs/${org}/clients`);
const priya = clients.find((c) => /Priya/.test(c.name || ''));
if (!priya) { console.log('  needs seed-day.mjs data (Priya Nand)'); process.exit(1); }
const leadsBefore = new Set((await list(`orgs/${org}/leads`)).map((l) => l.id));

try {
  await patch(`orgs/${org}/meta/shared`, 'settings.referrals', { on: true, reward: 20, friendReward: 10 });
  await patch(`publicForms/${formId}`, 'referral', { friendReward: 10 });

  const link = await (await fetch(`${FN}/clientHubLink`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + me.idToken }, body: JSON.stringify({ data: { clientId: priya.id } }) })).json();
  const token = link.result?.token;
  let hub = null;
  for (let i = 0; i < 20; i++) { hub = await get(`publicShares/${token}`); if (hub?.referral?.link) break; await sleep(500); }
  const code = (await get(`orgs/${org}/clients/${priya.id}`)).refCode;
  ok(/^[a-z0-9]{8}$/.test(code || ''), 'the customer gets a referral code', code);
  ok(hub?.referral?.link === `/r/${formId}?ref=${code}` && hub.referral.reward === 20 && hub.referral.friendReward === 10, 'their page carries their link and the rewards', JSON.stringify(hub?.referral));

  const svc = (form.services || [])[0];
  const send = (body) => fetch(`${FN}/leadSubmit`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:5321' }, body: JSON.stringify({ form: formId, services: svc ? [svc] : [], elapsedMs: 9000, ...body }) });
  const res = await send({ name: 'Alex Moreau', phone: '613-555-0142', ref: code });
  ok(res.status === 200, 'a friend sends a request through the link', String(res.status));
  const fresh = (await list(`orgs/${org}/leads`)).filter((l) => !leadsBefore.has(l.id));
  const alex = fresh.find((l) => l.name === 'Alex Moreau');
  if (!alex?.referredBy) console.log('    lead:', JSON.stringify(fresh.map((l) => [l.id, l.name, l.referredBy])));
  ok(alex && alex.referredBy && Number(alex.referredBy.clientId) === Number(priya.id) && alex.referredBy.friendReward === 10, 'it lands as referred by her, with the friend\'s discount', JSON.stringify(alex?.referredBy));
  ok(alex && /Referred by Priya Nand\. Promised \$10 off/.test(alex.notes || ''), 'and says so in its notes');

  await send({ name: 'Priya Again', phone: priya.phone, ref: code });
  const self = (await list(`orgs/${org}/leads`)).filter((l) => !leadsBefore.has(l.id)).find((l) => l.name === 'Priya Again');
  ok(self && !self.referredBy, 'a customer can\'t refer themselves', JSON.stringify(self?.referredBy));

  await send({ name: 'Bogus Code', phone: '613-555-0143', ref: 'zzzzzzzz' });
  const bogus = (await list(`orgs/${org}/leads`)).filter((l) => !leadsBefore.has(l.id)).find((l) => l.name === 'Bogus Code');
  ok(bogus && !bogus.referredBy, 'a code nobody has is ignored (the request still lands)');

  await patch(`orgs/${org}/meta/shared`, 'settings.referrals', { on: false, reward: 20, friendReward: 10 });
  for (let i = 0; i < 20; i++) { hub = await get(`publicShares/${token}`); if (!hub?.referral) break; await sleep(500); }
  ok(!hub?.referral, 'program off: the link comes off their page');
} catch (e) {
  fail++; console.log('  ✗ threw: ' + e.message);
} finally {
  for (const l of (await list(`orgs/${org}/leads`)).filter((x) => !leadsBefore.has(x.id))) await fetch(`${FS}/orgs/${org}/leads/${l.id}`, { method: 'DELETE', headers: ADMIN });
  await patch(`publicForms/${formId}`, 'referral', null);
}
console.log(`referrals: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
