// A fake Twilio for the emulators: just the calls CrewDocket makes.
//
//   node app/scripts/tools/fake-twilio.mjs        run it on :8765 (for trying
//                                                 the app locally: npm run dev:local)
//   import { startFakeTwilio } from './tools/fake-twilio.mjs'   (the texting e2e)
//
// The functions reach it through functions/.env.demo-crewdocket
// (TWILIO_API_BASE). It checks the master credentials from
// functions/.secret.local.example, makes subaccounts with their own tokens,
// offers three numbers in any area code, "buys" them, and records every text.
// Nothing leaves this machine.

import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const T = createRequire(import.meta.url)('../../../functions/lib/texting.js');

// A 1×1 PNG: what a "customer" texts in when a photo is asked for.
export const FAKE_PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

export const FAKE_MASTER = { sid: 'ACe2e0000000000000000000000000000', token: 'e2e-master-token-not-real-000000' };

/** POST a form to a webhook the way Twilio does: signed with the account's token. */
async function signedPost(url, params, token) {
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': T.twilioSignature(token, url, params) },
      body: new URLSearchParams(params).toString()
    });
  } catch { /* the emulator may be gone; a fake does not retry */ }
}

/**
 * @param {{ port?: number, log?: boolean, receipts?: boolean, stateFile?: string }} opts
 *   receipts — send "sent" then "delivered" callbacks for every text, like
 *   Twilio does (on for the standalone tool, off for the e2e, which sends its
 *   own to test ordering).
 *   stateFile — keep subaccounts and numbers across restarts (the standalone
 *   tool does, next to the emulator data, so a claimed number keeps working).
 */
export function startFakeTwilio({ port = 8765, log = false, receipts = false, stateFile = '' } = {}) {
  const state = { subs: new Map(), numbers: [], messages: [], seq: 0 };
  if (stateFile) {
    try {
      const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
      for (const sub of saved.subs || []) state.subs.set(sub.sid, sub);
      state.numbers = saved.numbers || [];
      state.seq = saved.seq || 0;
    } catch { /* first run */ }
  }
  const save = () => {
    if (!stateFile) return;
    try {
      mkdirSync(dirname(stateFile), { recursive: true });
      writeFileSync(stateFile, JSON.stringify({ subs: [...state.subs.values()], numbers: state.numbers, seq: state.seq }, null, 2));
    } catch { /* best effort */ }
  };
  const hex = (n) => (state.seq++).toString(16).padStart(n, '0');
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (log) console.log(`[fake-twilio] ${req.method} ${req.url}`);
      // Not a Twilio API: the local tool's way to have a "customer" text in.
      //   curl -X POST localhost:8765/_simulate/inbound -d '{"from":"+17055550142","to":"+17055550102","body":"Hi"}'
      if (req.method === 'POST' && req.url === '/_simulate/inbound') {
        let q = {};
        try { q = JSON.parse(raw || '{}'); } catch { /* empty */ }
        const to = T.normalizePhone(q.to);
        const n = state.numbers.find((x) => x.phone_number === to);
        const sub = n && state.subs.get(n.account);
        if (!n || !sub) return json(res, 404, { error: `no number ${to} was bought here` });
        const sid = 'SM' + hex(32);
        const params = { From: T.normalizePhone(q.from), To: to, Body: String(q.body || ''), MessageSid: sid, AccountSid: sub.sid, NumMedia: q.photo ? '1' : '0' };
        if (q.photo) {
          params.MediaUrl0 = `http://127.0.0.1:${port}/2010-04-01/Accounts/${sub.sid}/Messages/${sid}/Media/ME${hex(32)}`;
          params.MediaContentType0 = 'image/png';
        }
        signedPost(n.sms_url, params, sub.token);
        return json(res, 200, { ok: true, sid: params.MessageSid });
      }
      const auth = req.headers.authorization || '';
      if (auth !== 'Basic ' + Buffer.from(`${FAKE_MASTER.sid}:${FAKE_MASTER.token}`).toString('base64')) {
        return json(res, 401, { code: 20003, message: 'Authenticate' });
      }
      const url = new URL(req.url, 'http://fake');
      const form = new URLSearchParams(raw);
      const p = url.pathname.replace('/2010-04-01', '');
      let m;
      if (req.method === 'POST' && p === '/Accounts.json') {
        const sid = 'AC' + hex(32);
        const token = 'subtok' + hex(26);
        state.subs.set(sid, { sid, token, name: form.get('FriendlyName') });
        save();
        return json(res, 201, { sid, auth_token: token, friendly_name: form.get('FriendlyName'), status: 'active' });
      }
      if (req.method === 'GET' && (m = p.match(/^\/Accounts\/([^/]+)\.json$/))) {
        const s = state.subs.get(m[1]);
        return s ? json(res, 200, { sid: s.sid, auth_token: s.token, status: 'active' }) : json(res, 404, { code: 20404, message: 'not found' });
      }
      if (req.method === 'GET' && /^\/Accounts\/[^/]+\/Messages\/[^/]+\/Media\/[^/]+$/.test(p)) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': FAKE_PHOTO.length });
        return res.end(FAKE_PHOTO);
      }
      if (req.method === 'GET' && /\/AvailablePhoneNumbers\/(CA|US)\/Local\.json$/.test(p)) {
        const ac = url.searchParams.get('AreaCode') || '705';
        return json(res, 200, { available_phone_numbers: [1, 2, 3].map((i) => ({ phone_number: `+1${ac}555010${i}`, locality: 'Riverbend', region: 'ON' })) });
      }
      if (req.method === 'POST' && (m = p.match(/^\/Accounts\/([^/]+)\/IncomingPhoneNumbers\.json$/))) {
        if (!state.subs.has(m[1])) return json(res, 404, { code: 20404, message: 'no such account' });
        const n = { sid: 'PN' + hex(32), phone_number: form.get('PhoneNumber'), sms_url: form.get('SmsUrl'), account: m[1] };
        state.numbers.push(n);
        save();
        return json(res, 201, n);
      }
      if (req.method === 'POST' && (m = p.match(/^\/Accounts\/([^/]+)\/Messages\.json$/))) {
        const msg = { sid: 'SM' + hex(32), account: m[1], from: form.get('From'), to: form.get('To'), body: form.get('Body'), cb: form.get('StatusCallback'), status: 'queued', num_segments: '1' };
        state.messages.push(msg);
        if (log) console.log(`[fake-twilio] text ${msg.from} → ${msg.to}: ${msg.body}`);
        const sub = state.subs.get(m[1]);
        if (receipts && msg.cb && sub) {
          const base = { MessageSid: msg.sid, To: msg.to, From: msg.from, AccountSid: sub.sid };
          setTimeout(() => signedPost(msg.cb, { ...base, MessageStatus: 'sent' }, sub.token), 800);
          setTimeout(() => signedPost(msg.cb, { ...base, MessageStatus: 'delivered' }, sub.token), 2000);
        }
        return json(res, 201, msg);
      }
      return json(res, 404, { code: 20404, message: `fake Twilio has no ${req.method} ${p}` });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', (e) => reject(e.code === 'EADDRINUSE'
      ? new Error(`Port ${port} is taken — a fake Twilio is probably already running (node app/scripts/tools/fake-twilio.mjs). Stop it first.`)
      : e));
    server.listen(port, '127.0.0.1', () => resolve({ state, close: () => server.close() }));
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const stateFile = fileURLToPath(new URL('../../../.emulator-local/fake-twilio.json', import.meta.url));
  await startFakeTwilio({ log: true, receipts: true, stateFile });
  console.log('fake Twilio on http://127.0.0.1:8765 — Ctrl+C to stop');
}
