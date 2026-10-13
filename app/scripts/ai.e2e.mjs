// The AI quote writer end to end on the emulators, against a fake Claude.
//
//   node app/scripts/ai.e2e.mjs      (emulators running; the fake is started here)
//
// A description in → lines from the business's own price book out, every
// price from the price book. What reaches the model (no prices, the right
// model, low effort, a strict schema, the fallback beta), the refusals (crew,
// empty text, the daily cap), a declined answer and a dead API.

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

async function signIn(o) {
  const r = await fetch(`${AUTH}/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: o.email, password: o.password, returnSecureToken: true }) });
  const j = await r.json();
  return { token: j.idToken, org: JSON.parse(Buffer.from(j.idToken.split('.')[1], 'base64url').toString()).org };
}
async function callable(token, data) {
  const r = await fetch(`${FN}/aiQuoteDraft`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ data }) });
  const j = await r.json();
  return j.result !== undefined ? j.result : { error: j.error && j.error.message, status: j.error && j.error.status };
}
// An unsigned token the emulator accepts: same business, crew role.
function crewToken(org) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b({ alg: 'none', typ: 'JWT' })}.${b({ iss: 'https://securetoken.google.com/demo-crewdocket', aud: 'demo-crewdocket', sub: 'e2e-crew', user_id: 'e2e-crew', iat: now, exp: now + 3600, auth_time: now, org, role: 'cleaner', key: 'e2e', firebase: { sign_in_provider: 'custom', identities: {} } })}.`;
}
const today = () => new Date().toISOString().slice(0, 10);

const fake = await startFakeAnthropic({ port: 8767 });
try {
  const me = await signIn(owners[1]);
  const org = me.org;
  console.log('ai quote e2e');
  await fetch(`${FS}/orgs/${org}/usage/ai-day-${today()}`, { method: 'DELETE', headers: ADMIN });

  const probe = await callable(me.token, { probe: true });
  ok(probe.ok && probe.configured === true, 'probe: the key is set', JSON.stringify(probe));

  const crew = await callable(crewToken(org), { text: 'mow the lawn' });
  ok(crew.status === 'PERMISSION_DENIED', 'crew can\'t run it', JSON.stringify(crew));
  ok(fake.state.calls.length === 0, '…and nothing reached the model');

  const empty = await callable(me.token, { text: '  ' });
  ok(empty.status === 'INVALID_ARGUMENT', 'an empty description is refused', JSON.stringify(empty));

  const job = 'Spring tidy at the Kowalski place: lay 400 sod out back, core aeration on the front, spring cleanup, and pull a wasp nest off the shed.';
  const d = await callable(me.token, { text: job });
  ok(d.ok === true && Array.isArray(d.lines), 'a draft comes back', JSON.stringify(d));
  const sod = d.lines.find((l) => l.key === 'sod-install');
  ok(sod && sod.qty === 400 && sod.rate === 2.25 && sod.amount === 900 && sod.priced, '400 sq ft of sod at the price-book $2.25 = $900', JSON.stringify(sod));
  const aer = d.lines.find((l) => l.key === 'aeration');
  ok(aer && aer.qty === 1 && aer.rate === 90 && aer.amount === 90, 'aeration once at the price-book $90', JSON.stringify(aer));
  const custom = d.lines.find((l) => l.key === null);
  ok(custom && custom.priced === false && custom.rate === 0 && custom.description, 'the wasp nest matches nothing: a line the owner prices', JSON.stringify(custom));
  ok(d.questions.some((q) => /spring cleanup/i.test(q)), 'what it can\'t count comes back as a question', JSON.stringify(d.questions));

  const call = fake.state.calls[fake.state.calls.length - 1];
  const body = call.body;
  ok(body.model === 'claude-opus-5-5', 'the model is claude-opus-5-5', body.model);
  ok(String(call.headers['anthropic-beta'] || '').includes('server-side-fallback-2026-07-01') && body.fallbacks === 'default', 'a declined answer falls back server-side');
  ok(body.output_config && body.output_config.effort === 'low' && body.output_config.format.type === 'json_schema', 'low effort, structured output');
  const keys = body.output_config.format.schema.properties.lines.items.properties.key.enum;
  ok(keys.includes('sod-install') && keys.includes('custom') && keys.length === 14, 'the schema only allows the price book\'s keys or "custom"', JSON.stringify(keys));
  const shown = JSON.stringify(body.messages) + body.system;
  ok(!shown.includes('2.25') && !/"rate"/.test(shown), 'the model is never shown a price');
  ok(shown.includes('Kowalski'), 'it is shown the job');
  ok(!('thinking' in body) && !('temperature' in body), 'no stale sampling or thinking params');

  const usage = await (await fetch(`${FS}/orgs/${org}/usage/ai-day-${today()}`, { headers: ADMIN })).json();
  ok(Number(usage.fields?.calls?.mapValue?.fields?.quote?.integerValue) === 1, "the day's count went up", JSON.stringify(usage.fields));
  const month = await (await fetch(`${FS}/orgs/${org}/usage/ai-${today().slice(0, 7)}`, { headers: ADMIN })).json();
  ok(Number(month.fields?.inputTokens?.integerValue) >= 100 && Number(month.fields?.features?.mapValue?.fields?.quote?.mapValue?.fields?.calls?.integerValue) >= 1, 'the month is metered: tokens, by feature', JSON.stringify(month.fields).slice(0, 200));

  // From photos.
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const snap = await callable(me.token, { book: [{ key: 'sod-install', label: 'Sod supply and install', unit: 'per sq ft', rate: 2.25, priced: true }, { key: 'aeration', label: 'Core aeration', unit: 'per visit', rate: 90, priced: true }], images: [{ media_type: 'image/png', data: PNG }, { media_type: 'image/png', data: PNG }] });
  const counted = (snap.lines || []).find((l) => /counted from the photos/.test(l.description));
  ok(counted && counted.key === 'sod-install' && counted.qty === 18 && counted.amount === 40.5, 'photos alone: it counts, priced from the price book', JSON.stringify(snap));
  ok((snap.questions || []).some((q) => /back of the house/.test(q)), "…and asks about what the photos don't show");
  const snapCall = fake.state.calls[fake.state.calls.length - 1].body;
  ok(snapCall.messages[0].content.filter((b) => b.type === 'image').length === 2 && snapCall.output_config.effort === 'medium', 'the photos reach the model, at more effort than words');
  ok((await callable(me.token, { text: 'x', images: [{ media_type: 'image/svg+xml', data: 'AAAA' }] })).error === 'bad-photo', "a file that isn't a photo is refused");

  // Receipt scan.
  const rc = async (token, data) => {
    const r = await fetch(`${FN}/aiReceipt`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ data }) });
    const j = await r.json();
    return j.result !== undefined ? j.result : { error: j.error && j.error.message, status: j.error && j.error.status };
  };
  ok((await rc(me.token, { probe: true })).configured === true, 'receipt scan: switched on');
  ok((await rc(crewToken(org), { image: { media_type: 'image/png', data: PNG } })).status === 'PERMISSION_DENIED', 'receipt scan is the owner\'s');
  const receipt = await rc(me.token, { image: { media_type: 'image/png', data: PNG } });
  ok(receipt.isReceipt && receipt.total === 84.75 && receipt.tax === 9.75 && receipt.date === '2026-10-10' && receipt.category === 'materials' && /Home Hardware/.test(receipt.note), 'a receipt fills the sheet: total, tax, day, category, vendor', JSON.stringify(receipt));
  const rcCall = fake.state.calls[fake.state.calls.length - 1].body;
  ok(rcCall.output_config.format.type === 'json_schema' && rcCall.messages[0].content.some((b) => b.type === 'image'), 'the photo reaches the model with a strict schema');
  ok((await rc(me.token, { image: { media_type: 'image/webp', data: PNG } })).isReceipt === false, 'something that isn\'t a receipt says so');
  ok((await rc(me.token, { image: { media_type: 'image/gif', data: PNG } })).error === 'bad-photo', 'only real photos');

  const declined = await callable(me.token, { text: 'refuse-me please' });
  ok(declined.ok && declined.lines.length === 0 && declined.questions.length === 1, 'a declined answer: no lines, one plain note', JSON.stringify(declined));

  await fetch(`${FS}/orgs/${org}/usage/ai-day-${today()}?updateMask.fieldPaths=calls`, { method: 'PATCH', headers: ADMIN, body: JSON.stringify({ fields: { calls: { mapValue: { fields: { quote: { integerValue: '100' } } } } } }) });
  const before = fake.state.calls.length;
  const capped = await callable(me.token, { text: 'mow the lawn' });
  ok(capped.status === 'RESOURCE_EXHAUSTED' && capped.error === 'daily-cap', 'the daily cap holds', JSON.stringify(capped));
  ok(fake.state.calls.length === before, '…before the model is called');
  await fetch(`${FS}/orgs/${org}/usage/ai-day-${today()}`, { method: 'DELETE', headers: ADMIN });

  fake.close();
  const dead = await callable(me.token, { text: 'mow the lawn' });
  ok(dead.status === 'UNAVAILABLE' && dead.error === 'ai-failed', 'the API down: a plain failure, no crash', JSON.stringify(dead));
  await fetch(`${FS}/orgs/${org}/usage/ai-day-${today()}`, { method: 'DELETE', headers: ADMIN });
} finally {
  fake.close();
}
console.log(`ai quote: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
