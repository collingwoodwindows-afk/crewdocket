// Ask CrewDocket, the function's half: the fixed prompt and tools, what it
// accepts from the app, and what it hands back.
//
//   node functions/test/assistant.test.cjs
'use strict';
const A = require('../lib/ai/assistant.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

// ── The fixed half ─────────────────────────────────────────────────────────
ok(!/\d{4}-\d{2}-\d{2}/.test(A.SYSTEM) && !/today is/i.test(A.SYSTEM), 'the system prompt has no date in it (it would break the cache and the thinking blocks daily)');
ok(/Nothing happens until the owner taps Confirm/.test(A.SYSTEM) && /never say it is done/.test(A.SYSTEM), 'the model is told writes wait for Confirm');
ok(/Never guess a number, name, date, price/.test(A.SYSTEM) && /If neither has one, book it with no price/.test(A.SYSTEM), 'and never to guess numbers or prices');
ok(/no markdown/i.test(A.SYSTEM), 'plain text, the way the panel shows it');
eq(A.READ_TOOLS.length + A.WRITE_TOOLS.length, A.TOOLS.length, 'every tool is a read or a write');
ok(A.TOOLS.every((t) => /^[a-z_]+$/.test(t.name) && t.description.length > 30 && t.input_schema && t.input_schema.type === 'object'), 'every tool has a name, a description and a schema');
ok(A.TOOLS.every((t) => (t.input_schema.required || []).every((r) => r in (t.input_schema.properties || {}))), 'required fields exist in each schema');
eq(JSON.stringify(A.TOOLS), JSON.stringify(require('../lib/ai/assistant.js').TOOLS), 'the tool set is the same object every request (cacheable)');

// ── What the app may send ──────────────────────────────────────────────────
const u = (text) => ({ role: 'user', content: [{ type: 'text', text }] });
const thinking = { type: 'thinking', thinking: '', signature: 'sig-1' };
const call = { type: 'tool_use', id: 'tu_1', name: 'money_owed', input: {} };
const result = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: '{"total":5}' }] };
ok(!A.checkMessages([u('who owes me?')]).error, 'a first question');
ok(!A.checkMessages([u('who owes me?'), { role: 'assistant', content: [thinking, call] }, result]).error, 'a tool round, thinking blocks and all');
eq(A.checkMessages([u('who owes me?'), { role: 'assistant', content: [thinking, call] }, result]).messages[1].content[0], thinking, 'the model\'s blocks come back exactly as given');
eq(A.checkMessages([]).error, 'empty', 'nothing');
eq(A.checkMessages([{ role: 'assistant', content: [{ type: 'text', text: 'hi' }] }]).error, 'bad-order', 'must start with the owner');
eq(A.checkMessages([u('a'), u('b')]).error, 'bad-order', 'turns alternate');
eq(A.checkMessages([u('a'), { role: 'assistant', content: [{ type: 'text', text: 'b' }] }]).error, 'bad-order', 'and end with the owner');
eq(A.checkMessages([{ role: 'system', content: 'x' }]).error, 'bad-role', 'no system turns from the app');
eq(A.checkMessages([{ role: 'user', content: [{ type: 'document', source: {} }] }]).error, 'bad-block', 'only text, photos and tool results from the owner\'s side');
eq(A.checkMessages([u('a'), { role: 'assistant', content: [{ type: 'server_tool_use' }] }, u('b')]).error, 'bad-block', 'only known blocks from the model\'s side');
eq(A.checkMessages([{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'http://x' } }] }]).error, 'bad-image', 'photos come as data, not links');
eq(A.checkMessages([{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: 'x' } }] }]).error, 'bad-image', 'only real photo formats');
const img = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } };
eq(A.checkMessages([{ role: 'user', content: Array(7).fill(img) }]).error, 'too-many-images', 'six photos a conversation');
eq(A.checkMessages(Array.from({ length: 81 }, (_, i) => (i % 2 ? { role: 'assistant', content: [{ type: 'text', text: 'x' }] } : u('x')))).error, 'too-long', 'a conversation has an end');
eq(A.checkMessages([u('x'.repeat(20000))]).messages[0].content[0].text.length, 8000, 'long text is clipped');
eq(A.checkMessages([{ role: 'user', content: 'plain string' }]).messages[0].content, [{ type: 'text', text: 'plain string' }], 'a plain string is a text block');

// ── What goes back ─────────────────────────────────────────────────────────
const t = (x) => ({ type: 'text', text: x });
eq(A.echoable([thinking, t('hi'), call]), [thinking, t('hi'), call], 'a normal turn comes back untouched');
eq(A.echoable([thinking, call, { type: 'fallback', from: {}, to: {} }, { type: 'thinking', thinking: '', signature: 's2' }, t('done')]).map((b) => b.type), ['thinking', 'text'], 'after a fallback, the declined model\'s thinking and calls are dropped, and the marker');
eq(A.echoable([t('a'), { type: 'fallback' }, t('b')]).map((b) => b.text), ['a', 'b'], 'text on both sides of a fallback stays');
eq(A.echoable([{ type: 'mystery' }, t('x')]).map((b) => b.type), ['text'], 'unknown blocks are left out');

// ── The app runs the same tools ────────────────────────────────────────────
(async () => {
  const app = await import('../../app/src/lib/aiTools.js');
  eq(app.READ_TOOLS, A.READ_TOOLS, 'the app answers exactly the read tools the model has');
  eq(app.WRITE_TOOLS, A.WRITE_TOOLS, 'and turns exactly the write tools into Confirm cards');
  console.log(`assistant: ${pass} passed, ${fail} failed`);
  if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
})();
