// Ask CrewDocket end to end on the emulators, against the fake Messages API.
//
//   node app/scripts/assistant.e2e.mjs      (emulators running; the fake is started here)
//
// The app's side of the loop is played here: send the history, run the tool
// the model asked for, send the result. Checks what reaches the model (fixed
// prompt and tools, caching, the binding and fallback betas, effort), that
// thinking blocks survive the round trip unchanged (the fake rejects a broken
// one), the fallback echo rule, refusals, the refusals of bad input, metering.

import { createRequire } from 'node:module';
import { startFakeAnthropic } from './tools/fake-anthropic.mjs';

const require = createRequire(import.meta.url);
const owners = require('../../.emulator-local/local-owners.json');
const A = require('../../functions/lib/ai/assistant.js');
const AUTH = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1';
const FN = 'http://127.0.0.1:5001/demo-crewdocket/us-central1';
const FS = 'http://127.0.0.1:8080/v1/projects/demo-crewdocket/databases/(default)/documents';
const ADMIN = { authorization: 'Bearer owner', 'content-type': 'application/json' };

let pass = 0, fail = 0;
const ok = (c, n, d = '') => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (d ? ' — ' + d : '')); } };
async function chat(token, data) {
  const r = await fetch(`${FN}/aiChat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ data }) });
  const j = await r.json();
  return j.result !== undefined ? j.result : { error: j.error && j.error.message, status: j.error && j.error.status };
}
function crewToken(org) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${b({ alg: 'none', typ: 'JWT' })}.${b({ iss: 'https://securetoken.google.com/demo-crewdocket', aud: 'demo-crewdocket', sub: 'e2e-crew', user_id: 'e2e-crew', iat: now, exp: now + 3600, auth_time: now, org, role: 'cleaner', key: 'jules', firebase: { sign_in_provider: 'custom', identities: {} } })}.`;
}
const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });

const fake = await startFakeAnthropic({ port: 8767 });
try {
  const r0 = await fetch(`${AUTH}/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: owners[1].email, password: owners[1].password, returnSecureToken: true }) });
  const me = await r0.json();
  const org = JSON.parse(Buffer.from(me.idToken.split('.')[1], 'base64url').toString()).org;
  const month = new Date().toISOString().slice(0, 7);
  const monthDoc = async () => (await (await fetch(`${FS}/orgs/${org}/usage/ai-${month}`, { headers: ADMIN })).json()).fields || {};
  const before = Number((await monthDoc()).features?.mapValue?.fields?.assistant?.mapValue?.fields?.calls?.integerValue || 0);
  console.log('assistant e2e');

  ok((await chat(me.idToken, { probe: true })).configured === true, 'probe: switched on');
  ok((await chat(crewToken(org), { messages: [user('hi')] })).status === 'PERMISSION_DENIED', 'the crew can\'t use it');
  ok(fake.state.calls.length === 0, '…and nothing reached the model');
  ok((await chat(me.idToken, { messages: [] })).status === 'INVALID_ARGUMENT', 'an empty conversation is refused');
  ok((await chat(me.idToken, { messages: [user('a'), user('b')] })).status === 'INVALID_ARGUMENT', 'a malformed one too');

  // A question that needs a tool.
  const history = [user('[Context: Northfield Lawn. Today is Tuesday 2026-10-13 (America/Toronto).]'), ];
  history[0].content.push({ type: 'text', text: 'Who owes me money?' });
  let t = await chat(me.idToken, { messages: history });
  const use = (t.content || []).find((b) => b.type === 'tool_use');
  ok(t.ok && t.stop === 'tool_use' && use?.name === 'money_owed', 'the model asks for money_owed', JSON.stringify(t));
  ok((t.content || []).some((b) => b.type === 'thinking' && /^fake-sig-/.test(b.signature)), 'its thinking comes back to the app to keep');
  history.push({ role: 'assistant', content: t.content });
  history.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: JSON.stringify({ total: 113.85, count: 2 }) }] });
  t = await chat(me.idToken, { messages: history });
  ok(t.stop === 'end_turn' && /\$113\.85 across 2 bills/.test(t.content.find((b) => b.type === 'text')?.text || ''), 'with the app\'s numbers it answers', JSON.stringify(t));
  history.push({ role: 'assistant', content: t.content });

  // What reached the model.
  const sent = fake.state.calls[fake.state.calls.length - 1];
  ok(sent.body.system === A.SYSTEM && sent.body.tools.length === A.TOOLS.length, 'the fixed prompt and the full tool set, every call');
  ok(sent.body.cache_control?.type === 'ephemeral', 'cached (the prefix is the same for every business)');
  const betas = String(sent.headers['anthropic-beta'] || '');
  ok(/server-side-fallback-2026-07-01/.test(betas) && sent.body.fallbacks === 'default', 'declines fall back server-side');
  ok(/thinking-binding-controls-2026-08-01/.test(betas) && sent.body.thinking?.block_binding?.prefix_mismatch_behavior === 'drop_block', 'a thread cut short drops stale thinking instead of failing');
  ok(sent.body.output_config?.effort === 'medium' && sent.body.model === 'claude-opus-5-5', 'claude-opus-5-5 at medium effort');

  // Thinking must come back exactly as given.
  const tampered = JSON.parse(JSON.stringify(history));
  tampered[1].content[0].signature = 'forged';
  tampered.push(user('thanks'));
  const bad = await chat(me.idToken, { messages: tampered });
  ok(bad.status === 'INVALID_ARGUMENT' && bad.error === 'bad-request', 'an altered thinking block is caught (the app must never edit history)', JSON.stringify(bad));
  history.push(user('thanks'));
  ok((await chat(me.idToken, { messages: history })).ok, 'the untouched history keeps working');

  // A write: search, then a Confirm card.
  const h2 = [user('book hal for a mow')];
  let s = await chat(me.idToken, { messages: h2 });
  const search = s.content.find((b) => b.type === 'tool_use');
  ok(search?.name === 'search_clients' && search.input.query === 'hal', 'it finds the customer first');
  h2.push({ role: 'assistant', content: s.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: search.id, content: JSON.stringify({ matches: [{ id: 1, name: 'Hal Whitmore' }] }) }] });
  s = await chat(me.idToken, { messages: h2 });
  const book = s.content.find((b) => b.type === 'tool_use');
  ok(book?.name === 'book_job' && book.input.client_id === 1, 'then asks to book — which the app turns into a Confirm card');
  h2.push({ role: 'assistant', content: s.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: book.id, content: JSON.stringify({ status: 'waiting_for_owner', card: 'Book Mow for Hal Whitmore' }) }] });
  s = await chat(me.idToken, { messages: h2 });
  ok(/Ready to confirm: Book Mow for Hal Whitmore/.test(s.content.find((b) => b.type === 'text')?.text || ''), 'and says it\'s ready to confirm, not done');

  // A fallback mid-answer: the declined model's thinking and calls are not echoed.
  const fb = await chat(me.idToken, { messages: [user('fallback-me')] });
  ok(fb.content.map((b) => b.type).join(',') === 'thinking,text' && !fb.content.some((b) => b.type === 'fallback'), 'after a fallback the app gets only what can be echoed', JSON.stringify(fb.content.map((b) => b.type)));
  ok((await chat(me.idToken, { messages: [user('fallback-me'), { role: 'assistant', content: fb.content }, user('ok')] })).ok, '…and echoing it works');

  const no = await chat(me.idToken, { messages: [user('refuse-me')] });
  ok(no.stop === 'refusal' && /jobs, customers, money or quotes/.test(no.content[0].text), 'a decline is a plain sentence');

  const after = Number((await monthDoc()).features?.mapValue?.fields?.assistant?.mapValue?.fields?.calls?.integerValue || 0);
  ok(after - before >= 9, 'every call is metered to the business\'s month', `${before} → ${after}`);
} catch (e) {
  fail++; console.log('  ✗ threw: ' + e.stack);
} finally {
  fake.close();
}
console.log(`assistant: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
