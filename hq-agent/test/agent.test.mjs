// Smoke test: start the tool server the way Claude Code does and call the
// read-only tools against the live data. Proposes nothing, changes nothing.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { toHandle } from '../lib/act.mjs';

assert.equal(toHandle('(705) 555-0100'), '+17055550100');
assert.equal(toHandle('1-705-555-0100'), '+17055550100');
assert.equal(toHandle('sam@example.com'), 'sam@example.com');

const here = path.dirname(fileURLToPath(import.meta.url));
const client = new Client({ name: 'hq-test', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(here, '../tools.mjs')], env: { ...process.env, HQ_RUN: 'test' } }));
const names = (await client.listTools()).tools.map((t) => t.name).sort();
assert.deepEqual(names, ['businesses', 'clients', 'conversation', 'conversations', 'dismiss_pickup', 'jobs', 'propose_job_change', 'propose_new_job', 'propose_text', 'unpaid_invoices', 'waiting_cards']);
const call = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
const biz = await call('businesses');
assert.ok(biz.length >= 1);
const convs = await call('conversations', { days: 7 });
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const jobs = await call('jobs', { from: day(-7), to: day(14) });
const owed = await call('unpaid_invoices');
console.log(`agent tools: ${names.length} tools · ${biz.length} business · ${convs.length} conversations this week · ${jobs.length} jobs ±2 weeks · ${owed.length} unpaid invoices`);
if (convs[0]) console.log('newest conversation:', convs[0].name, '·', convs[0].messages.length, 'messages');
await client.close();
process.exit(0);
