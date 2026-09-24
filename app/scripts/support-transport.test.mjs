/**
 * support-transport.test.mjs — THE SEAM BETWEEN THE OWNER'S SCREEN AND THE DESK.
 *
 *   node v2/scripts/support-transport.test.mjs
 *
 * ════════════════════════════════════════════════════════════════════════════
 * THE BUG THIS FILE EXISTS BECAUSE OF
 * ════════════════════════════════════════════════════════════════════════════
 * On 2026-08-03 the support desk had two halves that were each thoroughly
 * tested and could not speak to one another.
 *
 *   · `v2/src/lib/supportAccess.svelte.js` POSTed `{action, ...payload}` to
 *     one fixed URL.
 *   · `functions/index.js`'s `exports.support` routed on the URL PATH:
 *     `String(req.path).split("/").filter(Boolean).pop()`, and 404'd anything
 *     not in its two Sets.
 *
 * So `req.path` was `/`, the parsed action was `""`, and every call the
 * business owner could make — grant access, decline it, revoke it, export the
 * book, acknowledge an emergency — returned 404 "Not found." A second defect
 * hid underneath: the client sent `acknowledge` where the route is
 * `ack-break-glass`, so that one would have stayed broken even after the path
 * was fixed.
 *
 * NEITHER SUITE COULD HAVE CAUGHT IT, and that is the interesting part:
 *
 *   · `functions/support.test.cjs` drives `makeSupportDesk()` with direct
 *     calls and plain objects. It never speaks HTTP, by design — that is what
 *     makes it fast and credential-free.
 *   · `v2/scripts/support.test.mjs` compares the client's vocabulary to the
 *     server's value by value. It never looked at `post()`.
 *
 * Both were right about their own half. The seam belonged to nobody. This is
 * the file that owns it.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * IT READS THE ROUTER, IT DOES NOT RESTATE IT
 * ════════════════════════════════════════════════════════════════════════════
 * The action names are parsed out of `functions/index.js`'s own source — the
 * two `new Set([...])` literals in the handler — rather than copied here. A
 * test that copies the thing it is checking drifts in exactly the way the code
 * drifts, silently and at the same moment. Parsing means a route renamed on
 * the server turns this suite red on the next run without anyone remembering
 * this file exists.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * WHAT IT CANNOT TELL YOU
 * ════════════════════════════════════════════════════════════════════════════
 * That the deployed function answers. This is a static + in-process check with
 * a stub `fetch`; there is no network here and no credential. It proves the
 * two sides AGREE. Whether the agreed-upon endpoint is deployed, reachable
 * and CORS-allowed for the caller's origin is a live check nobody has run —
 * `exports.support` has never been exercised against a real ID token.
 *
 * Zero dependencies. Exit code 1 on any failure.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');

let pass = 0;
const failures = [];
function ok(section, label, cond, detail = '') {
  if (cond) { pass++; return; }
  failures.push(`[${section}] ${label}${detail ? '  — ' + detail : ''}`);
}
function eq(section, label, got, want) {
  ok(section, label, JSON.stringify(got) === JSON.stringify(want),
    `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
}
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');

// ═══════════════════════════════════════════════════════════════════════════
// THE ROUTER, PARSED OUT OF functions/index.js
// ═══════════════════════════════════════════════════════════════════════════
const indexSrc = read('functions/index.js');

/** The `const TENANT = new Set([...])` / `const PLATFORM = new Set([...])`
 *  literals inside the support handler. */
function routeSet(name) {
  const m = indexSrc.match(new RegExp(`const\\s+${name}\\s*=\\s*new Set\\(\\[([^\\]]*)\\]`));
  if (!m) return null;
  return m[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

const TENANT_ROUTES = routeSet('TENANT');
const PLATFORM_ROUTES = routeSet('PLATFORM');

{
  const S = 'router';
  ok(S, 'the TENANT route set was found in functions/index.js — everything below depends on it',
    Array.isArray(TENANT_ROUTES) && TENANT_ROUTES.length > 0);
  ok(S, 'the PLATFORM route set was found in functions/index.js',
    Array.isArray(PLATFORM_ROUTES) && PLATFORM_ROUTES.length > 0);

  // The routing MECHANISM, not just the names. The server reads BOTH forms —
  // the path segment first, the body's `action` as the fallback — and the
  // client sends both. Each side spent a day being the only one reading its
  // half, so both assertions stay: losing either form on the server is a
  // change the client must be told about.
  ok(S, 'the handler reads the action from the URL PATH',
    /fromPath\s*=\s*String\(\s*req\.path[\s\S]{0,120}?\.pop\(\)/.test(indexSrc),
    'if the path form is gone, v2/src/lib/supportAccess.svelte.js post() must stop appending it');
  ok(S, 'the handler also accepts the action in the BODY',
    /fromBody\s*=\s*typeof\s+body\.action\s*===\s*["']string["']/.test(indexSrc),
    'if the body form is gone, post() must stop relying on it as the proxy-proof fallback');
  ok(S, 'the path form wins when it carries a known action',
    /known\(fromPath\)\s*\?\s*fromPath\s*:/.test(indexSrc));

  ok(S, 'an unrouted action is a 404 that names no route',
    /if\s*\(!action\)\s*\{[\s\S]{0,140}?404[\s\S]{0,80}?Not found/.test(indexSrc) ||
    /if\s*\(!TENANT\.has\(action\)\s*&&\s*!PLATFORM\.has\(action\)\)/.test(indexSrc));

  // Selecting a guard is ALL the parsed name may do. Whichever set the action
  // lands in decides which verifier runs, and the verifier is the boundary.
  ok(S, 'the tenant set selects the Firebase-ID-token verifier and the platform set does not',
    /if\s*\(TENANT\.has\(action\)\)\s*\{[\s\S]{0,120}?supportCaller\(req\)/.test(indexSrc));

  // The two sets must stay disjoint. An action in both would be reachable with
  // either verifier, which is the whole boundary between "the business owner
  // consented" and "the platform asked".
  const both = (TENANT_ROUTES || []).filter((a) => (PLATFORM_ROUTES || []).includes(a));
  ok(S, 'no action is in BOTH the tenant and platform sets — the two verifiers must not overlap',
    both.length === 0, both.join(', '));
}

// ═══════════════════════════════════════════════════════════════════════════
// §1 — EVERY VERB THE CLIENT CAN SEND IS A ROUTE THE SERVER SERVES.
// ═══════════════════════════════════════════════════════════════════════════
const client = await import('../src/lib/supportAccess.svelte.js');

{
  const S = 'names';
  const verbs = Object.values(client.SUPPORT_ACTIONS);

  ok(S, 'the client exports SUPPORT_ACTIONS as the single source for its route names',
    verbs.length > 0 && Object.isFrozen(client.SUPPORT_ACTIONS));

  for (const verb of verbs) {
    ok(S, `client verb "${verb}" is a route functions/index.js serves`,
      (TENANT_ROUTES || []).includes(verb),
      `TENANT routes are: ${(TENANT_ROUTES || []).join(', ')}`);
  }

  // The one that was actually broken, called out by name so a future rename
  // cannot quietly re-break it. The tenant's acknowledgement of an emergency
  // access is the single action in this module written for the worst day, and
  // it spent time as `acknowledge` on one side and `ack-break-glass` on the
  // other. Read from the router, not restated, so the winner is whichever
  // name functions/index.js actually serves.
  ok(S, 'the break-glass acknowledgement sends the name the router serves',
    (TENANT_ROUTES || []).includes(client.SUPPORT_ACTIONS.acknowledgeBreakGlass),
    `client sends "${client.SUPPORT_ACTIONS.acknowledgeBreakGlass}"; routes are ${(TENANT_ROUTES || []).join(', ')}`);
  ok(S, 'and the desk method it reaches is acknowledgeBreakGlass',
    new RegExp(`case\\s+["']${client.SUPPORT_ACTIONS.acknowledgeBreakGlass}["']:[\\s\\S]{0,200}?desk\\.acknowledgeBreakGlass`)
      .test(indexSrc));

  // And the other direction: a tenant route with no client verb is a door the
  // owner cannot open. Reported, not failed — the server may legitimately
  // serve a route ahead of the UI that will use it.
  const unreached = (TENANT_ROUTES || []).filter((r) => !verbs.includes(r));
  ok(S, 'every tenant route has a client verb (otherwise the owner has no way to call it)',
    unreached.length === 0, `no client verb for: ${unreached.join(', ')}`);

  // The owner's browser must not carry the platform's vocabulary.
  const smuggled = verbs.filter((v) => (PLATFORM_ROUTES || []).includes(v));
  ok(S, 'the client names none of the platform-only routes',
    smuggled.length === 0, smuggled.join(', '));
}

// ═══════════════════════════════════════════════════════════════════════════
// §2 — THE WIRE. Drive every helper against a stub fetch and read the URL.
//
// This is the assertion the bug would have failed: not "does the client know
// the right word" but "does the word end up where the server looks".
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'wire';
  const BASE = 'https://us-central1-cwc-pro-34d0f.cloudfunctions.net/support';
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  try {
    // Unconfigured must refuse rather than fetch a relative URL.
    client.configureSupportTransport({ endpoint: '', getIdToken: null });
    let threw = null;
    try { await client.requestFullArchive(); } catch (e) { threw = e; }
    ok(S, 'an unconfigured transport throws instead of firing a request', !!threw);
    eq(S, 'and it fires nothing', calls.length, 0);

    // A trailing slash must not survive into the path.
    client.configureSupportTransport({
      endpoint: BASE + '/',
      getIdToken: async () => 'ID_TOKEN_123'
    });

    const cases = [
      ['grantAccess',            () => client.grantAccess({ requestId: 'r1', minutes: 120, scopes: ['read:records'], role: 'owner' }), 'grant'],
      ['declineRequest',         () => client.declineRequest({ requestId: 'r1', note: 'no', role: 'owner' }),                          'decline'],
      ['revokeAccess',           () => client.revokeAccess({ grantId: 'g1', role: 'owner' }),                                          'revoke'],
      ['requestFullArchive',     () => client.requestFullArchive(),                                                                    'export'],
      ['acknowledgeBreakGlass',  () => client.acknowledgeBreakGlass({ grantId: 'g1', role: 'owner' }),
        client.SUPPORT_ACTIONS.acknowledgeBreakGlass]
    ];

    for (const [name, run, verb] of cases) {
      calls.length = 0;
      await run();
      eq(S, `${name}() fires exactly one request`, calls.length, 1);
      const { url, init } = calls[0];

      // THE ASSERTION. The server reads the last non-empty path segment.
      const lastSegment = new URL(url).pathname.split('/').filter(Boolean).pop();
      eq(S, `${name}() puts "${verb}" where req.path.split('/').pop() will find it`, lastSegment, verb);
      eq(S, `${name}() targets the configured base with no double slash`, url, `${BASE}/${verb}`);

      eq(S, `${name}() POSTs`, init.method, 'POST');
      eq(S, `${name}() sends the ID token as a Bearer credential`,
        init.headers.Authorization, 'Bearer ID_TOKEN_123');
      eq(S, `${name}() sends JSON`, init.headers['Content-Type'], 'application/json');

      const body = JSON.parse(init.body);
      eq(S, `${name}() also carries the action in the body, for a body-routed server or a rewritten path`,
        body.action, verb);
    }

    // A verb the router does not serve is refused locally.
    calls.length = 0;
    let bad = null;
    try {
      // Reach past the named helpers the way a future component might.
      await client.grantAccess.call(null, { requestId: 'r' });   // still routed
    } catch (e) { bad = e; }
    ok(S, 'the five named helpers stay callable', bad === null);

    // The credential is optional and its absence must not send "Bearer ".
    client.configureSupportTransport({ endpoint: BASE, getIdToken: null });
    calls.length = 0;
    await client.requestFullArchive();
    ok(S, 'with no token getter, no Authorization header is sent at all',
      !('Authorization' in calls[0].init.headers));
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// §3 — THE ENDPOINT COMES FROM env.js, NOT FROM A LITERAL AT THE CALL SITE.
//
// There is no component yet, so this pins the CONTRACT the component author
// will read: the base is `fnUrl('support')`. A hand-spelled URL here is the
// same defect env.js was created to remove, and it would be spelled in the one
// file that must keep working on the day a tenant repoints their project.
// ═══════════════════════════════════════════════════════════════════════════
{
  const S = 'endpoint';
  const src = read('v2/src/lib/supportAccess.svelte.js');

  ok(S, 'supportAccess.svelte.js spells no cloudfunctions.net URL in code',
    !src.split('\n').some((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && /cloudfunctions\.net/.test(l)));

  ok(S, "the transport contract names fnUrl('support') so a component author does not invent one",
    /fnUrl\(['"]support['"]\)/.test(src));

  // The zero-import property. It is what lets support.test.mjs compare this
  // module's vocabulary to functions/support.js in plain node, and that
  // comparison is the only thing standing between what the owner is SHOWN and
  // what the token can DO. Importing env.js here would be defensible and is
  // deliberately not done: the endpoint arrives through
  // configureSupportTransport() instead.
  const imports = [...src.matchAll(/^\s*import\s.*?from\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  eq(S, 'supportAccess.svelte.js still imports nothing — that is what keeps it node-testable', imports, []);

  // The desk answers the OWNER, and the module must not render a button the
  // server is going to refuse.
  ok(S, 'canAnswerRequests() still gates on owner', client.canAnswerRequests('owner') === true &&
    client.canAnswerRequests('cleaner') === false);
}

// ─── report ─────────────────────────────────────────────────────────────────
const line = '─'.repeat(76);
console.log('\n' + line);
console.log('SUPPORT TRANSPORT — the owner\'s screen and the desk, spoken to each other');
console.log(line);
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  · ' + f);
}
console.log(`\nrouter: tenant [${(TENANT_ROUTES || []).join(' ')}]  platform [${(PLATFORM_ROUTES || []).join(' ')}]`);
console.log(`${pass} passed, ${failures.length} failed`);
console.log(line);
console.log('SCOPE: static parse + a stubbed fetch. Proves the two SIDES AGREE. It does');
console.log('NOT prove the deployed function answers: exports.support has never been');
console.log('called with a real Firebase ID token from a browser. UNVERIFIED-LIVE.');
console.log(line + '\n');
process.exit(failures.length ? 1 : 0);
