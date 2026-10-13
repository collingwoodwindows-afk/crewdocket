// A fake Anthropic Messages API for the emulators: answers POST /v1/messages
// with a structured-output reply built by matching the job text against the
// price book in the prompt. Nothing leaves this machine.
//
//   node app/scripts/tools/fake-anthropic.mjs        run it on :8767
//   import { startFakeAnthropic } from './tools/fake-anthropic.mjs'

import http from 'node:http';
import { fileURLToPath } from 'node:url';

export const FAKE_KEY = 'sk-ant-e2e-fake-key-not-real';

export function startFakeAnthropic({ port = 8767, log = false } = {}) {
  const state = { calls: [] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (code, json) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
      if (req.headers['x-api-key'] !== FAKE_KEY) return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      if (!req.url.startsWith('/v1/messages')) return send(404, { type: 'error', error: { type: 'not_found_error', message: 'not faked' } });
      const p = JSON.parse(body || '{}');
      state.calls.push({ headers: req.headers, body: p });
      if (log) console.log('messages', p.model, (req.headers['anthropic-beta'] || ''));
      const user = String(p.messages?.[0]?.content || '');
      const book = JSON.parse((user.match(/Price book:\n(\[.*\])/) || [])[1] || '[]');
      const job = (user.split('The job:\n')[1] || '').toLowerCase();
      const lines = [];
      const questions = [];
      for (const b of book) {
        const word = String(b.service).toLowerCase().split(/[\s·]+/)[0];
        if (!word || !job.includes(word)) continue;
        const n = (job.match(new RegExp('(\\d+)\\s+' + word)) || [])[1];
        if (/^per\s/.test(b.unit) && !/visit|season|job|month/.test(b.unit) && !n) { questions.push(`How many for ${b.service}?`); continue; }
        lines.push({ key: b.key, qty: n ? Number(n) : 1, description: b.service + (n ? ' — ' + n : '') });
      }
      if (/nest|odd job|extra/.test(job)) lines.push({ key: 'custom', qty: 1, description: 'Extra work as described' });
      if (/refuse-me/.test(job)) return send(200, { id: 'msg_fake', type: 'message', role: 'assistant', model: p.model, content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: null, explanation: 'fake' }, usage: { input_tokens: 10, output_tokens: 0 } });
      send(200, {
        id: 'msg_fake_' + state.calls.length, type: 'message', role: 'assistant', model: p.model,
        content: [{ type: 'text', text: JSON.stringify({ lines, questions }) }],
        stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 }
      });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ state, close: () => server.close() })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startFakeAnthropic({ log: true }).then(() => console.log('fake Anthropic on :8767'));
}
