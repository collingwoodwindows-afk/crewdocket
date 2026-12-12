// CORS for the public endpoints: the app's own pages may call in, nobody else —
// except the request form (leadSubmit), which any business's https site may post to.
//
//   node functions/test/http.test.cjs
//
// Not checkable on the emulators — the functions emulator wraps every HTTP
// function in its own allow-all CORS — so the answer lib/http.js gives is
// pinned here directly, in both modes.

'use strict';

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}

function load(emulated) {
  const key = require.resolve('../lib/http.js');
  delete require.cache[key];
  if (emulated) process.env.FUNCTIONS_EMULATOR = 'true'; else delete process.env.FUNCTIONS_EMULATOR;
  return require('../lib/http.js');
}
function call(H, origin, method = 'POST', fn = 'cors') {
  const headers = {};
  const res = {
    code: 200, sent: null,
    set(k, v) { headers[k.toLowerCase()] = v; return this; },
    status(c) { this.code = c; return this; },
    send(b) { this.sent = b; return this; }
  };
  const req = { method, get: (h) => (h.toLowerCase() === 'origin' ? origin : '') };
  const answered = H[fn](req, res);
  return { answered, headers, code: res.code };
}

// ─── production ─────────────────────────────────────────────────────────
{
  const H = load(false);
  for (const o of ['https://crewdocket.web.app', 'https://crewdocket.com', 'https://app.crewdocket.com']) {
    const r = call(H, o);
    ok(r.headers['access-control-allow-origin'] === o && !r.answered, `${o} may call in`);
  }
  for (const o of ['https://evil.example', 'https://crewdocket.com.evil.example', 'http://crewdocket.com', 'http://localhost:5173', 'null', '']) {
    const r = call(H, o);
    ok(!('access-control-allow-origin' in r.headers), `${o || '(no origin)'} gets no CORS pass`, JSON.stringify(r.headers));
  }
  const pre = call(H, 'https://crewdocket.web.app', 'OPTIONS');
  ok(pre.answered && pre.code === 204, 'a preflight is answered and ends there');
  ok(H.EMULATED === false, 'production is not the emulator');
}

// ─── public form endpoint (leadSubmit): any owner's https website ────────
{
  const H = load(false);
  for (const o of ['https://www.collingwoodwindowcleaning.ca', 'https://ontariowindowcleaning.ca', 'https://my-site.squarespace.com', 'https://crewdocket.com', 'https://example.com:8443']) {
    const r = call(H, o, 'POST', 'corsPublic');
    ok(r.headers['access-control-allow-origin'] === o && !r.answered, `${o} may post a request form`);
    ok(!('access-control-allow-credentials' in r.headers), `${o} gets no credentials`);
  }
  for (const o of ['http://collingwoodwindowcleaning.ca', 'null', '', 'https://evil.example/path', 'javascript:alert(1)', 'https://a b.com']) {
    const r = call(H, o, 'POST', 'corsPublic');
    ok(!('access-control-allow-origin' in r.headers), `${o || '(no origin)'} gets no public pass`, JSON.stringify(r.headers));
  }
  const pre = call(H, 'https://www.collingwoodwindowcleaning.ca', 'OPTIONS', 'corsPublic');
  ok(pre.answered && pre.code === 204, 'a public preflight is answered and ends there');
  ok(!('access-control-allow-origin' in call(H, 'https://www.collingwoodwindowcleaning.ca').headers), 'the app endpoints still refuse outside websites');
}

// ─── emulator ───────────────────────────────────────────────────────────
{
  const H = load(true);
  ok(call(H, 'http://localhost:5321').headers['access-control-allow-origin'] === 'http://localhost:5321', 'a local dev server may call the emulator');
  ok(call(H, 'http://127.0.0.1:4173').headers['access-control-allow-origin'] === 'http://127.0.0.1:4173', '…on 127.0.0.1 too');
  ok(!('access-control-allow-origin' in call(H, 'https://evil.example').headers), 'the emulator still refuses other websites');
  ok(!('access-control-allow-origin' in call(H, 'http://localhost.evil.example:80').headers), '…including look-alikes');
  load(false);
}

console.log(`http: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
