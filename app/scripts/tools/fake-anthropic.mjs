// A fake Anthropic Messages API for the emulators. Nothing leaves this machine.
//
//   node app/scripts/tools/fake-anthropic.mjs        run it on :8767
//   import { startFakeAnthropic } from './tools/fake-anthropic.mjs'
//
// Two modes, by what the request carries:
//   structured output (the quote writer) — matches the job text against the
//     price book in the prompt and answers in the schema.
//   tools (the assistant) — a scripted agent: "owe" asks money_owed; "book
//     <name>" asks search_clients then book_job; a tool result gets a short
//     answer. Every turn carries a thinking block with a signature the fake
//     remembers; a history that comes back with one altered or missing gets a
//     400, the way the real API treats a broken prefix. "refuse-me" declines;
//     "fallback-me" answers with a mid-turn fallback.

import http from 'node:http';
import { fileURLToPath } from 'node:url';

export const FAKE_KEY = 'sk-ant-e2e-fake-key-not-real';

export function startFakeAnthropic({ port = 8767, log = false } = {}) {
  const state = { calls: [], signatures: new Map() };
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (code, json) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
      if (req.headers['x-api-key'] !== FAKE_KEY) return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      if (!req.url.startsWith('/v1/messages')) return send(404, { type: 'error', error: { type: 'not_found_error', message: 'not faked' } });
      const p = JSON.parse(body || '{}');
      state.calls.push({ headers: req.headers, body: p });
      if (log) console.log('messages', p.model, (req.headers['anthropic-beta'] || ''), p.tools ? 'tools' : 'schema');
      const usage = { input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: state.calls.length > 1 ? 1000 : 0, cache_creation_input_tokens: state.calls.length > 1 ? 0 : 1000 };
      const reply = (content, stop_reason = 'end_turn', extra = {}) => send(200, { id: 'msg_fake_' + state.calls.length, type: 'message', role: 'assistant', model: p.model, content, stop_reason, usage, ...extra });

      if (Array.isArray(p.tools)) {
        // Every thinking block coming back must be one we issued, unchanged, in the same place.
        for (let i = 0; i < (p.messages || []).length; i++) {
          const m = p.messages[i];
          if (m.role !== 'assistant') continue;
          for (const b of m.content || []) {
            if (b.type !== 'thinking') continue;
            const where = state.signatures.get(b.signature);
            if (where === undefined || where !== i) return send(400, { type: 'error', error: { type: 'invalid_request_error', message: `messages.${i}.content: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation.` } });
          }
        }
        const at = (p.messages || []).length;   // where this answer will sit in the history
        const think = () => { const sig = 'fake-sig-' + (++n); state.signatures.set(sig, at); return { type: 'thinking', thinking: '', signature: sig }; };
        const last = p.messages[p.messages.length - 1];
        const results = (last.content || []).filter((b) => b.type === 'tool_result');
        const words = (last.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(' ').toLowerCase();
        const lastAsk = [...p.messages].reverse().find((m) => m.role === 'assistant');
        const asked = lastAsk ? (lastAsk.content || []).filter((b) => b.type === 'tool_use').map((b) => b.name) : [];

        if (results.length) {
          const r = JSON.parse(results[0].content || '{}');
          if (asked[0] === 'search_clients' && r.matches && r.matches.length) {
            return reply([think(), { type: 'tool_use', id: 'tu_' + n, name: 'book_job', input: { client_id: r.matches[0].id, date: '2099-01-05', time: '09:00', service: 'Mow · standard lot' } }], 'tool_use');
          }
          if (r.status === 'waiting_for_owner') return reply([think(), { type: 'text', text: `Ready to confirm: ${r.card}` }]);
          if (r.error) return reply([think(), { type: 'text', text: `I couldn't: ${r.error}` }]);
          if (typeof r.total === 'number') return reply([think(), { type: 'text', text: `You're owed $${r.total.toFixed(2)} across ${r.count} bills.` }]);
          return reply([think(), { type: 'text', text: 'Done looking.' }]);
        }
        if (/refuse-me/.test(words)) return reply([], 'refusal', { stop_details: { type: 'refusal', category: null, explanation: 'fake' } });
        if (/fallback-me/.test(words)) return reply([think(), { type: 'tool_use', id: 'tu_x', name: 'pipeline', input: {} }, { type: 'fallback', from: { model: p.model }, to: { model: 'fallback-model' } }, think(), { type: 'text', text: 'Answered by the fallback.' }]);
        if (/owe/.test(words)) return reply([think(), { type: 'tool_use', id: 'tu_' + n, name: 'money_owed', input: {} }], 'tool_use');
        const book = /book ([a-z]+)/.exec(words);
        if (book) return reply([think(), { type: 'tool_use', id: 'tu_' + n, name: 'search_clients', input: { query: book[1] } }], 'tool_use');
        return reply([think(), { type: 'text', text: 'Ask me about your jobs, customers or money.' }]);
      }

      // The first-reply writer: a plain reply, or one that names a price the customer was never shown ("price-trap").
      if (/first reply to a new customer request/.test(String(p.system || ''))) {
        const u = String(p.messages?.[0]?.content || '');
        const name = (/Request from: ([^ .]+)/.exec(u) || [])[1] || 'there';
        const draft = /price-trap/.test(u)
          ? `Hi ${name}, we can do it for $999 flat. — Dana`
          : `Hi ${name}, thanks for reaching out! I could come by Tuesday or Wednesday — would either work? — Dana, Northfield Lawn & Garden`;
        return reply([{ type: 'text', text: JSON.stringify({ reply: draft }) }]);
      }

      // The receipt reader: a fixed receipt, or "not a receipt" for a webp photo.
      if (/You read receipts/.test(String(p.system || ''))) {
        const img = (p.messages?.[0]?.content || []).find((b) => b.type === 'image');
        if (img && img.source.media_type === 'image/webp') return reply([{ type: 'text', text: JSON.stringify({ is_receipt: false, vendor: null, date: null, total: null, tax: null, category: 'other', note: null }) }]);
        return reply([{ type: 'text', text: JSON.stringify({ is_receipt: true, vendor: 'Home Hardware', date: '2026-10-10', total: 84.75, tax: 9.75, category: 'materials', note: 'Squeegee rubbers and soap' }) }]);
      }

      // The quote writer.
      const first = p.messages?.[0]?.content;
      const user = typeof first === 'string' ? first : (first || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      const photos = Array.isArray(first) ? first.filter((b) => b.type === 'image').length : 0;
      state.lastPhotos = photos;
      const bookList = JSON.parse((user.match(/Price book:\n(\[.*\])/) || [])[1] || '[]');
      const job = (user.split('The job:\n')[1] || '').toLowerCase();
      const lines = [];
      const questions = [];
      for (const b of bookList) {
        const word = String(b.service).toLowerCase().split(/[\s·]+/)[0];
        if (!word || !job.includes(word)) continue;
        const qty = (job.match(new RegExp('(\\d+)\\s+' + word)) || [])[1];
        if (/^per\s/.test(b.unit) && !/visit|season|job|month/.test(b.unit) && !qty) { questions.push(`How many for ${b.service}?`); continue; }
        lines.push({ key: b.key, qty: qty ? Number(qty) : 1, description: b.service + (qty ? ' — ' + qty : '') });
      }
      if (photos) {
        // "Counts" from the photos: the first per-window (or per-unit) service, 18 of them, and a question about the side not shown.
        const countable = bookList.find((b) => /^per\s/.test(b.unit) && !/hour|visit|season|job|month/.test(b.unit));
        if (countable && !lines.some((l) => l.key === countable.key)) lines.push({ key: countable.key, qty: 18, description: `${countable.service} — 18, counted from the photos` });
        questions.push("The back of the house isn't in the photos — how many windows are on that side?");
      }
      if (/nest|odd job|extra/.test(job)) lines.push({ key: 'custom', qty: 1, description: 'Extra work as described' });
      if (/refuse-me/.test(job)) return reply([], 'refusal', { stop_details: { type: 'refusal', category: null, explanation: 'fake' } });
      reply([{ type: 'text', text: JSON.stringify({ lines, questions }) }]);
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ state, close: () => server.close() })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startFakeAnthropic({ log: true }).then(() => console.log('fake Anthropic on :8767'));
}
