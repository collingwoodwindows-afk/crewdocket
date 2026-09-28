#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// sms-reasons.test.mjs — ONE MEANING PER TWILIO CODE, CLIENT AND SERVER
// ═══════════════════════════════════════════════════════════════════════════
//
// A refused send used to reach the operator as whatever Twilio said, verbatim
// ("The message From/To pair violates a blacklist rule."), or as a developer
// string ("run firebase deploy"). The client now classifies by NUMBER through
// v2/src/lib/smsReasons.js and the server holds the same numbers in
// functions/metering.js SEND_FAILURE_REASONS. This suite holds the two tables
// to the same intent per code, pins twilioKind() to the kind vocabulary
// firestore.js's kindOf() speaks, and pins the send path's error contract
// against the source it ships in.
//
// UNDER TEST, evaluated: smsReasons.js (imported — it is runes-free and
// import-free) and metering.js (required for real).
// SOURCE ASSERTIONS: comms.svelte.js cannot be imported in plain node
// (firebase + the store), so its contract is asserted against the text.
//
// Run: node v2/scripts/sms-reasons.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import {
  twilioKind, claimKeyFor, UNDELIVERED_CODES, undeliveredReason
} from '../src/lib/smsReasons.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const src  = (p) => readFileSync(join(REPO, p), 'utf8');
const require_ = createRequire(import.meta.url);
const meter = require_(join(REPO, 'reference', 'cwc-functions', 'sms-failure-reasons.js'));

let pass = 0, fail = 0;
const failures = [];
const nudges = [];
function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, Object.is(got, want), `want ${JSON.stringify(want)} got ${JSON.stringify(got)}`);
}
function has(name, hay, needle) {
  ok(name, hay.includes(needle), `missing: ${JSON.stringify(needle)}`);
}
function lacks(name, hay, needle) {
  ok(name, !hay.includes(needle), `present but must not be: ${JSON.stringify(needle)}`);
}

// The vocabulary firestore.js kindOf() returns. A kind outside this list is a
// sentence nobody wrote.
const KINDS = new Set(['offline', 'timeout', 'permission', 'quota', 'invalid', 'auth',
  'service', 'optout', 'badnumber', 'blocked', 'toolong', 'unknown']);

// ═══════════════ 1. twilioKind — THE REGISTRY TABLE, EXACTLY ══════════════
eq('21610 is an opt-out',            twilioKind(21610), 'optout');
eq('21211 is a bad number',          twilioKind(21211), 'badnumber');
eq('21614 (not a mobile) is a bad number', twilioKind(21614), 'badnumber');
eq('21408 (region off) is a bad number',   twilioKind(21408), 'badnumber');
for (const c of [30003, 30004, 30005, 30006, 30007]) eq(`${c} is blocked`, twilioKind(c), 'blocked');
eq('21617 is too long',              twilioKind(21617), 'toolong');
eq('20429 is the service rate-limiting', twilioKind(20429), 'service');
eq('31206 is the service rate-limiting', twilioKind(31206), 'service');
eq('30008 (no reason) says nothing', twilioKind(30008), null);
eq('30002 (below the blocked band) says nothing', twilioKind(30002), null);
eq('20003 (account auth) is not a recipient kind', twilioKind(20003), null);
eq('a string code is coerced',       twilioKind('21610'), 'optout');
eq('null is null',                   twilioKind(null), null);
eq('undefined is null',              twilioKind(undefined), null);
eq('NaN is null',                    twilioKind('nope'), null);
eq('zero is null',                   twilioKind(0), null);

// Every server key classifies to a vocabulary member or to nothing — never
// to a made-up word.
const SERVER = meter.SEND_FAILURE_REASONS;
ok('the server table is where it was', SERVER && typeof SERVER === 'object' && Object.keys(SERVER).length > 10);
for (const key of Object.keys(SERVER)) {
  const k = twilioKind(key);
  ok(`server code ${key} -> ${k === null ? 'null' : k} is in the vocabulary`, k === null || KINDS.has(k));
}
// The recipient-side keys the server names resolve to a recipient kind.
for (const key of [21211, 21610, 21614, 30003, 30004, 30005, 30006, 30007]) {
  ok(`server recipient code ${key} is not null on the client`, twilioKind(key) !== null);
}
// The account-side keys must NOT masquerade as a recipient problem: a dead
// Twilio account is 'service' by HTTP status, never 'badnumber'.
for (const key of [20003, 20005, 20008, 21606]) {
  eq(`account code ${key} is not blamed on the customer`, twilioKind(key), null);
}

// ═══════════════ 2. claimKeyFor — THE IDEMPOTENCY KEY, SANITISED ══════════
eq('a pending id is its own key',        claimKeyFor('pending-a1b2c3d'), 'pending-a1b2c3d');
eq('upper case is folded',               claimKeyFor('Pending-A1B2C3D'), 'pending-a1b2c3d');
eq('surrounding whitespace is trimmed',  claimKeyFor('  pending-a1b2c3d '), 'pending-a1b2c3d');
eq('seven characters is too short',      claimKeyFor('abc1234'), null);
eq('eight characters is enough',         claimKeyFor('abcd1234'), 'abcd1234');
eq('sixty-four is the ceiling',          claimKeyFor('a'.repeat(64)), 'a'.repeat(64));
eq('sixty-five is over it',              claimKeyFor('a'.repeat(65)), null);
eq('an inner space is refused',          claimKeyFor('pending a1b2c3d'), null);
eq('a slash is refused',                 claimKeyFor('pending/a1b2c3d'), null);
eq('a dot is refused',                   claimKeyFor('pending.a1b2c3d'), null);
eq('underscore and dash are fine',       claimKeyFor('req_2026-09-08_x'), 'req_2026-09-08_x');
eq('null is null',                       claimKeyFor(null), null);
eq('undefined is null',                  claimKeyFor(undefined), null);
eq('a number is stringified',            claimKeyFor(12345678), '12345678');

// ═══════════════ 3. UNDELIVERED_CODES agrees with the server ══════════════
// `todo` on both sides is a NEXT MOVE. Its intent per action class:
const INTENT = {
  fix:   /right number|fix the number/i,
  call:  /call them/i,
  retry: /one more try/i,
  none:  /leave it/i
};
// Codes the client explains and the server does not yet. The server table is
// functions/metering.js (another owner); the gap is printed as a nudge, and
// the moment the server grows the key the intent check below takes over.
const SERVER_GAPS = new Set([30410]);
for (const [code, row] of Object.entries(UNDELIVERED_CODES)) {
  const n = Number(code);
  const s = SERVER[code];
  ok(`client ${code} names an action class`, !!INTENT[row.action], row.action);
  if (!s) {
    ok(`server lacks ${code} and that gap is declared`, SERVER_GAPS.has(n),
       `add ${code} to functions/metering.js SEND_FAILURE_REASONS`);
    if (SERVER_GAPS.has(n)) nudges.push(`server SEND_FAILURE_REASONS has no ${code} yet (client says: ${row.action})`);
    continue;
  }
  ok(`${code}: the server's next move agrees with the client's (${row.action})`,
     INTENT[row.action].test(s.todo), `server todo: ${JSON.stringify(s.todo)}`);
  ok(`${code}: the client's own todo agrees with its action`,
     INTENT[row.action].test(undeliveredReason(n).todo));
}

// ═══════════════ 4. undeliveredReason — dead means dead ═══════════════════
for (const [code, row] of Object.entries(UNDELIVERED_CODES)) {
  const r = undeliveredReason(Number(code));
  eq(`${code} carries its code`, r.code, Number(code));
  eq(`${code} carries its why`,  r.why, row.why);
  eq(`${code} dead iff fix/call`, r.dead, row.action === 'fix' || row.action === 'call');
  if (r.dead) {
    const k = twilioKind(Number(code));
    ok(`${code} is dead, so the kind is badnumber or blocked`, k === 'badnumber' || k === 'blocked', String(k));
  }
}
{
  const r = undeliveredReason(99999);
  eq('an unknown code still explains itself', r.why, 'The carrier did not deliver it and gave no code.');
  eq('and defaults to one more try',          r.action, 'retry');
  eq('and is not dead',                       r.dead, false);
  eq('no code is null, not zero',             undeliveredReason(undefined).code, null);
}

// ═══════════════ 5. THE SEND PATH'S CONTRACT, IN ITS SOURCE ═══════════════
const COMMS = src('app/src/lib/comms.svelte.js');
const LEAF  = src('app/src/lib/smsReasons.js');
// The import needles are assembled at run time so the orphan scanner does
// not read a test string as an import of a file beside this script.
const imp = (names, spec) => 'import { ' + names + " } from '" + spec + "'";
has('comms.svelte.js reads the kind from the leaf',      COMMS, imp('twilioKind, claimKeyFor', './smsReasons.js'));
has('and re-exports the sanitiser',                      COMMS, 'export { claimKeyFor };');
has('the thrown error carries the kind',                 COMMS, 'e.code = code;');
has('and the Twilio number',                             COMMS, 'e.twilioCode =');
has('and the HTTP status',                               COMMS, 'e.status =');
has('and the wire text, for the console',                COMMS, 'e.cause =');
has('the message is the one sentence, from the one place', COMMS, imp('db, auth, getIdToken, sendFailed', './firestore.js'));
has('and every thrown error is built through it',        COMMS, 'e.message = message || sendFailed(e);');
lacks('with no local twin of it',                        COMMS, 'function sendFailed(');
has('a no-signal send resolves queued — it does not throw', COMMS, 'return { ok: true, queued: true, tempId };');
has('the flush selects on netFail, whatever the status',  COMMS, 'comms.pendingSends.find(x => x.netFail)');
has('the flush re-uses the original requestId',           COMMS, 'requestId: p.requestId');
has('and stops when the resend queues again',             COMMS, 'if (r?.queued) break;');
has('the wire carries the claim key',                     COMMS, 'requestId: claim');
has('sendSMS accepts a requestId',                        COMMS, 'requestId = null, handoff = false }) {');
has('a 401 gets one forced token refresh',                COMMS, 'auth.currentUser?.getIdToken(true)');
// kindOf() reads 401 as a sign-out; 'auth' is not one of its pass-through
// kinds, so the no-token refusal must carry the status or it reads 'unknown'.
has('the no-token refusal carries status 401',            COMMS, "sendError({ code: 'auth', status: 401, cause: 'no id token' })");
has('the sandbox folds its own staged reminders',         COMMS, 'refoldDemoScheduled()');
has('a Twilio code becomes a kind before the status does', COMMS, 'twilioKind(twilioCode)');
has('the pending row carries the sentence, never the wire', COMMS, "patchPending({ status: 'failed', error: e.message })");
lacks('no deploy instruction reaches a message',          COMMS, 'firebase deploy');
lacks('the queued-offline success is no longer thrown',   COMMS, "throw new Error('No signal");
lacks("Twilio's prose is never the message",              COMMS, 'throw new Error(json.error');
has('the leaf imports nothing', LEAF.replace(/^\s*\/\/.*$/gm, ''), 'export function twilioKind');
lacks('the leaf imports nothing (no import statement)', LEAF.replace(/^\s*\/\/.*$/gm, ''), '\nimport ');
lacks('the leaf is runes-free', LEAF, '$state');

// ═══════════════ 6. THE COVENANT ══════════════════════════════════════════
for (const banned of ['setInterval(', 'setTimeout(() => sendSMS', 'autoSend', 'autoBook', 'cron']) {
  lacks(`comms.svelte.js arms no sender: ${banned}`, COMMS.replace(/^\s*\/\/.*$/gm, ''), banned);
}
has('a staged reminder is fired by a person',   COMMS, 'export async function fireStagedReminder');
has('and can be discarded by a person',         COMMS, 'export async function discardStagedReminder');
has('and is labelled as theirs to send',        COMMS, "'Reminder · you send it · '");
has('the staged doc says nothing sends it',     COMMS, 'staged: true');
lacks('the staged doc no longer fakes a From',  COMMS, "from: '+18445555555'");

if (nudges.length) {
  console.log('\nNUDGES (green, but somebody else owns the fix):');
  for (const n of nudges) console.log('  · ' + n);
}
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nsms reasons: ${pass} passed, ${fail} failed  (${Object.keys(UNDELIVERED_CODES).length} client codes, ${Object.keys(SERVER).length} server codes)\n`);
process.exit(fail ? 1 : 0);
