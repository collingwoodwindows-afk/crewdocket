// Plays a scripted conversation against the LIVE assistant (aiChat) as the
// owner, answering its tool calls with canned results. Nothing is written:
// write tools only ever produce a Confirm card on the device, and here they
// get the same "waiting_for_owner" answer the app gives.
//
//   node app/scripts/tools/ai-trial/run.mjs [scenario]
//
// Prints every turn: what the model said, which tools it called with what,
// and a verdict (questions asked, turns to the card, the card it made).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { useCliLogin } from '../cli-credential.mjs';

const require = createRequire(fileURLToPath(new URL('../../../../functions/package.json', import.meta.url)));
const admin = require('firebase-admin');
const here = (f) => fileURLToPath(new URL(f, import.meta.url));

const today = new Date();
const iso = (d) => d.toISOString().slice(0, 10);
const lead = `[Context: business Collingwood Window Cleaning (window cleaning). Today is ${today.toLocaleDateString('en-CA', { weekday: 'long' })} ${iso(today)}, time zone America/Toronto. Crew: Chris, Duk, Kevin, Shiro. I am the owner.]`;

const img = readFileSync(here('./thread.png')).toString('base64');
const SCENARIOS = {
  screenshot: [{ role: 'user', content: [{ type: 'text', text: lead }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: img } }, { type: 'text', text: 'book this' }] }],
  oneline: [{ role: 'user', content: [{ type: 'text', text: lead }, { type: 'text', text: 'new guy 705 555 0199 wants gutters done friday $180' }] }],
  bare: [{ role: 'user', content: [{ type: 'text', text: lead }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: img } }] }],
};

const CANNED = {
  search_clients: () => ({ clients: [], note: 'No customer matches.' }),
  price_book: () => ({ services: [{ key: 'win_inout', name: 'Windows inside + out', price: 240, unit: 'flat' }, { key: 'win_out', name: 'Exterior windows', price: 150, unit: 'flat' }, { key: 'gutters', name: 'Gutter cleaning', price: 160, unit: 'flat' }] }),
  open_days: () => ({ days: [] }),
  schedule: () => ({ jobs: [] }),
  crew_list: () => ({ crew: [{ name: 'Chris' }, { name: 'Duk' }, { name: 'Kevin' }, { name: 'Shiro' }] }),
};
const WRITES = new Set(['book_job', 'move_jobs', 'create_client', 'create_quote', 'send_text', 'update_client', 'assign_crew', 'confirm_jobs', 'mark_invoice_paid', 'log_expense']);

async function token(email) {
  const u = await admin.auth().getUserByEmail(email);
  const custom = await admin.auth().createCustomToken(u.uid);
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=AIzaSyAP5MOko5gJ6PDtPa0vkj8JBJqvJlHSpvk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: custom, returnSecureToken: true }) });
  return (await r.json()).idToken;
}

useCliLogin('collingwoodwindows@gmail.com');
admin.initializeApp({ projectId: 'crewdocket', serviceAccountId: 'crewdocket@appspot.gserviceaccount.com' });   // signs the custom token through IAM with the CLI login
const idToken = await token('collingwoodwindows@gmail.com');

for (const name of (process.argv[2] ? [process.argv[2]] : Object.keys(SCENARIOS))) {
  const api = structuredClone(SCENARIOS[name]);
  console.log(`\n=== ${name}`);
  const t0 = Date.now();
  let questions = 0, cards = [];
  for (let step = 0; step < 8; step++) {
    const res = await fetch('https://us-central1-crewdocket.cloudfunctions.net/aiChat', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` }, body: JSON.stringify({ data: { messages: api } }) });
    const out = (await res.json()).result;
    if (!out) { console.log('  ERROR', res.status); break; }
    const content = out.content || [];
    api.push({ role: 'assistant', content });
    const said = content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
    if (said) { console.log(`  [${step}] says: ${said.replace(/\s+/g, ' ').slice(0, 300)}`); if (/\?\s*$/.test(said)) questions++; }
    const calls = content.filter((b) => b.type === 'tool_use');
    for (const c of calls) console.log(`  [${step}] tool ${c.name} ${JSON.stringify(c.input).slice(0, 260)}`);
    if (out.stop !== 'tool_use' || !calls.length) break;
    api.push({ role: 'user', content: calls.map((c) => {
      if (WRITES.has(c.name)) { cards.push(c.name); return { type: 'tool_result', tool_use_id: c.id, content: JSON.stringify({ status: 'waiting_for_owner', note: 'Not done yet: the owner sees this as a Confirm card. Tell them it is ready to confirm.' }) }; }
      const fn = CANNED[c.name];
      return { type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(fn ? fn(c.input) : { note: 'nothing' }) };
    }) });
  }
  console.log(`  -> ${((Date.now() - t0) / 1000).toFixed(1)}s, cards: ${cards.join(', ') || 'NONE'}, questions: ${questions}`);
}
process.exit(0);
