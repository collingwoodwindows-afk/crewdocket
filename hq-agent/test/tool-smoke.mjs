// Calls HQ's proposal tools directly (no model) on the practice copy, to catch a
// tool that throws while the model reports success. Cleans up its own cards.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { hqRef } from '../lib/fire.mjs';
const c = new Client({ name: 'smoke', version: '1' });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [new URL('../tools.mjs', import.meta.url).pathname], env: { ...process.env, HQ_RUN: 'smoke' } }));
const call = async (name, args) => { const r = await c.callTool({ name, arguments: args }); console.log(name, r.isError ? 'ERROR' : 'ok', '→', r.content[0].text.slice(0, 160)); return r; };
await call('propose_text', { org: 'hq-rehearsal', why: 'smoke test', group: 'smoke', phone: '+15550101007', name: 'Rebecca', body: 'smoke test' });
await call('propose_text', { org: 'hq-rehearsal', why: 'smoke test', group: 'smoke', phone: '+15550101099', name: 'there', body: 'smoke test, no name' });
await call('propose_job_change', { org: 'hq-rehearsal', why: 'smoke test', group: 'smoke', job_id: 100167, date: '2026-12-23', time: '13:00', status: 'confirmed' });
const r = await hqRef();
const q = await r.collection('approvals').where('run', '==', 'smoke').get();
console.log('cards made:', q.size, q.docs.map((d) => d.get('title')).join(' | '));
for (const d of q.docs) await d.ref.delete();
process.exit(0);
