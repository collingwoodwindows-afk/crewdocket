// Asking from the customer page, end to end on the emulators.
//
//   node app/scripts/hub-ask.e2e.mjs      (emulators running; seed-day.mjs data on the walk business)
//
// The page lists open days; a customer asks to move their own visit to one
// (the job carries the ask, their page shows it, nothing moves by itself);
// they can't move someone else's visit or pick a full or made-up day; "same
// again" files a request in Leads tied to their client record.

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
async function get(path) {
  const r = await fetch(`${FS}/${path}`, { headers: ADMIN });
  if (!r.ok) return null;
  const j = await r.json();
  return Object.fromEntries(Object.entries(j.fields || {}).map(([k, f]) => [k, val(f)]));
}
async function list(path) {
  const r = await fetch(`${FS}/${path}?pageSize=300`, { headers: ADMIN });
  const j = await r.json();
  return (j.documents || []).map((d) => Object.fromEntries(Object.entries(d.fields || {}).map(([k, f]) => [k, val(f)])));
}
const ask = async (body) => {
  const r = await fetch(`${FN}/hubAsk`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:5321' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const r0 = await fetch(`${AUTH}/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: owners[1].email, password: owners[1].password, returnSecureToken: true }) });
const me = await r0.json();
const org = JSON.parse(Buffer.from(me.idToken.split('.')[1], 'base64url').toString()).org;
console.log('hub ask e2e');

// A customer with an upcoming visit, and someone else's.
const today = new Date().toISOString().slice(0, 10);
const jobs = (await list(`orgs/${org}/jobs`)).filter((j) => j.date >= today && j.status !== 'done' && !j.completedAt);
const mine = jobs.find((j) => j.clientId != null);
const theirs = jobs.find((j) => j.clientId != null && j.clientId !== mine?.clientId);
if (!mine || !theirs) { console.log('  needs two customers with upcoming visits: node .emulator-local/tools/seed-day.mjs 1 <a date this week>'); process.exit(1); }
const link = await (await fetch(`${FN}/clientHubLink`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + me.idToken }, body: JSON.stringify({ data: { clientId: mine.clientId } }) })).json();
const token = link.result && link.result.token;
ok(/^hub_/.test(token || ''), 'the office makes the customer\'s page', JSON.stringify(link));
const leadsBefore = (await list(`orgs/${org}/leads`)).length;

try {
  const d = await ask({ token, kind: 'days' });
  const days = (d.body?.days || []).map((x) => x.date);
  ok(d.status === 200 && days.length > 0 && days.every((x) => x > today), 'the page gets the open days (none today)', JSON.stringify(d.body));
  const to = days.find((x) => x !== mine.date);

  const bad = await ask({ token, kind: 'move', job: mine.id, date: '2031-01-01' });
  ok(bad.status === 409 && bad.body?.code === 'bad-day', 'a day that isn\'t open is refused', JSON.stringify(bad.body));
  const other = await ask({ token, kind: 'move', job: theirs.id, date: to });
  ok(other.status === 409 && other.body?.code === 'gone', 'someone else\'s visit can\'t be asked about', JSON.stringify(other.body));

  const mv = await ask({ token, kind: 'move', job: mine.id, date: to, note: 'Kids home Friday' });
  ok(mv.status === 200 && mv.body?.ok, 'they ask to move their visit', JSON.stringify(mv.body));
  const job = await get(`orgs/${org}/jobs/${mine.id}`);
  ok(job.date === mine.date, 'nothing moved by itself');
  ok(job.changeAsk?.date === to && job.changeAsk?.from === mine.date && job.changeAsk?.note === 'Kids home Friday', 'the job carries the ask for the office', JSON.stringify(job.changeAsk));
  let hub = null;
  for (let i = 0; i < 20; i++) { hub = await get(`publicShares/${token}`); if ((hub.upcoming || []).some((u) => u.asked === to)) break; await sleep(500); }
  ok((hub.upcoming || []).some((u) => String(u.id) === String(mine.id) && u.asked === to), 'their page shows what they asked for', JSON.stringify(hub.upcoming));

  const svc = mine.service;
  const ag = await ask({ token, kind: 'again', service: svc, note: 'Same as last time' });
  ok(ag.status === 200 && ag.body?.ok, '"same again" goes through', JSON.stringify(ag.body));
  const leads = await list(`orgs/${org}/leads`);
  const lead = leads.find((l) => l._createdBy === 'hubAsk' && l._hub === token);
  ok(leads.length === leadsBefore + 1 && lead, 'a request lands in Leads');
  ok(lead && lead.clientId === mine.clientId && lead._convertedTo === mine.clientId && lead.source === 'customer page' && lead.service === svc, 'tied to their client record, from their page', JSON.stringify(lead));
  ok(lead && /Asked from their page: .* again\. Same as last time/.test(lead.notes), 'their words in the notes', lead?.notes);
  const made = await ask({ token, kind: 'again', service: 'Gold-plated gutters' });
  ok(made.status === 400, 'only something on their page can be asked for again');
  ok((await ask({ token: 'hub_1_doesnotexist0000', kind: 'days' })).status === 404, 'a made-up link gets nothing');
  ok((await ask({ token, kind: 'delete-everything' })).status === 400, 'an unknown ask is refused');

  // Cleanup: the ask off the job, the request out of Leads.
  await fetch(`${FS}/orgs/${org}/jobs/${mine.id}?updateMask.fieldPaths=changeAsk`, { method: 'PATCH', headers: ADMIN, body: JSON.stringify({ fields: {} }) });
  if (lead) await fetch(`${FS}/orgs/${org}/leads/${lead.id}`, { method: 'DELETE', headers: ADMIN });
} catch (e) {
  fail++; console.log('  ✗ threw: ' + e.message);
}
console.log(`hub ask: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
