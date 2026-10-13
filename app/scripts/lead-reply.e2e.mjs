// Speed to lead end to end on the emulators: a request through the form
// gets its first reply drafted by the trigger (against the fake model); a
// draft that names a price nobody showed is thrown away.
//
//   node app/scripts/lead-reply.e2e.mjs      (emulators running; the walk business has a request form)

import { createRequire } from 'node:module';
import { startFakeAnthropic } from './tools/fake-anthropic.mjs';

const require = createRequire(import.meta.url);
const owners = require('../../.emulator-local/local-owners.json');
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FN = 'http://127.0.0.1:5001/demo-crewdocket/us-central1';
const FS = 'http://127.0.0.1:8080/v1/projects/demo-crewdocket/databases/(default)/documents';
const ADMIN = { authorization: 'Bearer owner', 'content-type': 'application/json' };

let pass = 0, fail = 0;
const ok = (c, n, d = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (d ? ' — ' + d : '')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const val = (f) => f == null ? undefined : ('stringValue' in f ? f.stringValue : 'integerValue' in f ? Number(f.integerValue) : 'doubleValue' in f ? f.doubleValue : 'booleanValue' in f ? f.booleanValue : 'mapValue' in f ? Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, val(x)])) : 'arrayValue' in f ? (f.arrayValue.values || []).map(val) : undefined);
async function list(path) {
  const j = await (await fetch(`${FS}/${path}?pageSize=300`, { headers: ADMIN })).json();
  return (j.documents || []).map((d) => Object.fromEntries(Object.entries(d.fields || {}).map(([k, f]) => [k, val(f)])));
}

const fake = await startFakeAnthropic({ port: 8767 });
const r0 = await fetch(`${AUTH}/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: owners[1].email, password: owners[1].password, returnSecureToken: true }) });
const me = await r0.json();
const org = JSON.parse(Buffer.from(me.idToken.split('.')[1], 'base64url').toString()).org;
const shared = await (await fetch(`${FS}/orgs/${org}/meta/shared`, { headers: ADMIN })).json();
const formId = shared.fields?.settings?.mapValue?.fields?.leadForm?.mapValue?.fields?.id?.stringValue;
// Leftovers from an interrupted run would swallow this run's requests (same names): clear them first.
for (const l of (await list(`orgs/${org}/leads`)).filter((x) => /^(Jordan Ashe|Casey Trap)$/.test(x.name || ''))) await fetch(`${FS}/orgs/${org}/leads/${l.id}`, { method: 'DELETE', headers: ADMIN });
const before = new Set((await list(`orgs/${org}/leads`)).map((l) => l.id));
const tail = () => String(Math.floor(Math.random() * 9000) + 1000);
console.log('lead reply e2e');
try {
  if (!formId) throw new Error('needs the request form switched on for the walk business');
  const send = (body) => fetch(`${FN}/leadSubmit`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:5321' }, body: JSON.stringify({ form: formId, elapsedMs: 9000, ...body }) });
  ok((await send({ name: 'Jordan Ashe', phone: '613-555-' + tail(), message: 'Front and back lawn please' })).status === 200, 'a request comes in');
  ok((await send({ name: 'Casey Trap', phone: '613-556-' + tail(), message: 'price-trap' })).status === 200, 'and another');
  let jordan = null, casey = null;
  for (let i = 0; i < 30; i++) {
    const fresh = (await list(`orgs/${org}/leads`)).filter((l) => !before.has(l.id));
    jordan = fresh.find((l) => l.name === 'Jordan Ashe');
    casey = fresh.find((l) => l.name === 'Casey Trap');
    if (jordan?.aiReply) break;
    await sleep(500);
  }
  ok(jordan?.aiReply?.text && /^Hi Jordan,/.test(jordan.aiReply.text), 'it arrives with its first reply written', JSON.stringify(jordan?.aiReply));
  ok(Array.isArray(jordan?.aiReply?.days), '…offering the days the business has room on');
  const call = fake.state.calls.find((c) => /first reply to a new customer request/.test(String(c.body.system || '')) && /Jordan Ashe/.test(String(c.body.messages?.[0]?.content || '')));
  ok(call && /Front and back lawn please/.test(call.body.messages[0].content) && call.body.output_config.effort === 'low', 'the model saw what they wrote');
  await sleep(1500);
  casey = (await list(`orgs/${org}/leads`)).find((l) => l.name === 'Casey Trap');
  ok(casey && !casey.aiReply, 'a draft naming a price nobody showed is thrown away (the app offers its plain reply)');
} catch (e) {
  fail++; console.log('  ✗ ' + e.message);
} finally {
  for (const l of (await list(`orgs/${org}/leads`)).filter((x) => !before.has(x.id))) await fetch(`${FS}/orgs/${org}/leads/${l.id}`, { method: 'DELETE', headers: ADMIN });
  fake.close();
}
console.log(`lead reply: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
