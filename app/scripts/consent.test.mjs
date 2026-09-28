#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// consent.test.mjs — ONE RULE ABOUT WHO MAY BE TEXTED, IN ONE FILE
// ═══════════════════════════════════════════════════════════════════════════
//
// Consent used to be computed in five places: a REACH block copied byte-for-
// byte into three components (held together by comms-links.test.mjs), a
// different shape inside the conversation pane, and a fifth one-liner in the
// inbox that ignored the other-card-same-number rule. v2/src/lib/consent.js
// is now the leaf they all import, and this suite drives it directly.
//
// UNDER TEST, evaluated: consent.js (imported — it is runes-free and
// import-free) and campaigns.svelte.js's private `phoneKey`, sliced off disk
// and run, so the drills and the audience builder can never disagree about
// which digits identify a person.
//
// Nothing here has seen a phone. UNVERIFIED-ON-DEVICE applies to every
// surface that renders these answers.
//
// Run: node v2/scripts/consent.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as consent from '../src/lib/consent.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const src  = (p) => readFileSync(join(REPO, p), 'utf8');

let pass = 0, fail = 0;
const failures = [];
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

// ═══════════════ 0. THE LEAF IS A LEAF ════════════════════════════════════
const LEAF = src('app/src/lib/consent.js').replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
lacks('consent.js imports nothing',       LEAF, '\nimport ');
lacks('consent.js never reads the store', LEAF, 'store.');
lacks('consent.js is runes-free',         LEAF, '$state');
for (const fn of ['reachAt', 'reachKey', 'reachStopOnNumber', 'reachOf', 'stampMs', 'consentOf', 'consentSentence']) {
  ok(`exports ${fn}`, typeof consent[fn] === 'function');
}

// THE BOOK. Two cards on one number (Pat Lang, client 4 + lead 91) is the
// case the whole "opt-out belongs to the number" rule exists for.
const BOOK = {
  clients: [
    { id: 1, name: 'Blaine Moretti', phone: '(705) 555-0331' },
    { id: 2, name: 'Dana Reid',    phone: '705-555-0102',
      smsOptOut: true, smsOptOutAt: '2026-08-01T12:00:00.000Z', smsOptOutVia: 'sms-stop' },
    { id: 3, name: 'Kim Novak',    phone: '7055550103',
      smsUnreachable: true, smsUnreachableAt: '2026-08-04T10:00:00.000Z',
      smsUnreachableCode: 30006, smsUnreachableWhy: 'Landline — cannot receive SMS' },
    { id: 4, name: 'Pat Lang',     phone: '+1 705 555 0104' },
    { id: 5, name: 'Old Import',   phone: '555-1234' }
  ],
  leads: [
    { id: 91, name: 'Pat Lang (enquiry)', phone: '705.555.0104',
      smsOptOut: true, smsOptOutAt: '2026-07-04T09:00:00.000Z', smsOptOutVia: 'sms-stop' },
    { id: 92, name: 'Terry Ash', phone: '705-555-0192' }
  ]
};
const reachOf = (a) => consent.reachOf({ ...a, clients: BOOK.clients, leads: BOOK.leads });
const T = (ms) => ({ toMillis: () => ms, toDate: () => new Date(ms) });

// ═══════════════ 1. THE KEY AGREES WITH THE AUDIENCE BUILDER ══════════════
function sliceFn(text, startNeedle, label) {
  const a = text.indexOf(startNeedle);
  if (a < 0) { fail++; failures.push(`${label}: not found in campaigns.svelte.js`); return ''; }
  const open = text.indexOf('{', a);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth !== 0) continue;
      let end = i + 1;
      while (text[end] === ')') end++;
      while (text[end] === ' ' || text[end] === '\t') end++;
      if (text[end] === ';') end++;
      return text.slice(a, end);
    }
  }
  fail++; failures.push(`${label}: unbalanced braces`);
  return '';
}
const CAMPAIGNS = src('app/src/lib/campaigns.svelte.js');
const campRule = new Function(
  `${sliceFn(CAMPAIGNS, 'function digitsOf(raw)', 'digitsOf')}\n` +
  `${sliceFn(CAMPAIGNS, 'function isSendablePhone(raw)', 'isSendablePhone')}\n` +
  `${sliceFn(CAMPAIGNS, 'function phoneKey(raw)', 'phoneKey')}\n` +
  'return { phoneKey };'
)();
const KEY_CASES = [
  '(705) 555-0331', '705-555-0331', '7055550331', '+17055550331', '17055550331',
  '+1 705 555 0104', '705.555.0104', '555-1234', '', null, undefined,
  '705-555-0331 x12', '+442071838750', '+4420718387501234567',
  ...BOOK.clients.map(c => c.phone), ...BOOK.leads.map(l => l.phone)
];
let keyAgree = 0;
for (const raw of KEY_CASES) {
  const a = campRule.phoneKey(raw);
  const b = consent.reachKey(raw);
  ok(`phone key agrees with the audience builder for ${JSON.stringify(raw)}`,
    a === b, `campaigns ${JSON.stringify(a)} vs consent ${JSON.stringify(b)}`);
  if (a === b) keyAgree++;
}
eq('two cards, one key', consent.reachKey('+1 705 555 0104'), consent.reachKey('705.555.0104'));
eq('a seven-digit fragment is not a key', consent.reachKey('555-1234'), '');

// ═══════════════ 2. reachOf — THE RECORD-FIRST ANSWER, EXERCISED ══════════
// A · nobody said stop anywhere.
{
  const r = reachOf({ record: BOOK.clients[0], kind: 'client', phone: BOOK.clients[0].phone, thread: null });
  eq('clean client is not blocked', r.blocked, false);
  eq('clean client is batchable',   r.batchable, true);
  eq('clean client reads OK to text', r.label, 'OK to text');
  eq('clean client tone is green',  r.tone, 'green');
}
// B · the stop is on this very record.
{
  const c = BOOK.clients[1];
  const r = reachOf({ record: c, kind: 'client', phone: c.phone, thread: null });
  eq('own opt-out blocks',            r.blocked, true);
  eq('own opt-out is not batchable',  r.batchable, false);
  eq('own opt-out names its source',  r.stop.source, 'record');
  eq('own opt-out names how',         r.stop.via, 'sms-stop');
  ok('own opt-out carries its timestamp', Number.isFinite(r.stop.at));
  eq('own opt-out is not a degrade',  r.degraded, false);
}
// C · the stop is on ANOTHER card carrying the same number.
{
  const c = BOOK.clients[3];
  const r = reachOf({ record: c, kind: 'client', phone: c.phone, thread: null });
  eq('a stop on the other card blocks this one', r.blocked, true);
  eq('and says the stop came from the book',     r.stop.source, 'book');
  eq('and names who it was recorded on',         r.stop.who, 'Pat Lang (enquiry)');
  eq('and which book',                           r.stop.kind, 'lead');
  eq('and it is not a degrade',                  r.degraded, false);
}
// C' · the same question with the books EMPTY: no other card, no block.
{
  const c = BOOK.clients[3];
  const r = consent.reachOf({ record: c, kind: 'client', phone: c.phone, thread: null });
  eq('without the books there is no other card to find', r.blocked, false);
}
// D · THE DEGRADE PATH. The thread took the flag; the CRM row did not.
{
  const c = BOOK.clients[0];
  const thread = {
    id: '+17055550331', smsOptOut: true, smsConsentKeyword: 'STOP',
    smsConsentSource: 'inbound-sms', smsOptOutAt: T(Date.parse('2026-08-18T20:00:00.000Z'))
  };
  const r = reachOf({ record: c, kind: 'client', phone: c.phone, thread });
  eq('a thread-only stop still blocks',        r.blocked, true);
  eq('and is reported as a degrade',           r.degraded, true);
  eq('and names the thread as the source',     r.stop.source, 'thread');
  eq('and carries the keyword they texted',    r.stop.via, 'STOP');
  ok('and carries the Firestore timestamp as ms', Number.isFinite(r.stop.at));
}
// E · they texted back to resume, and a record still says stop.
{
  const c = BOOK.clients[1];
  const thread = {
    id: '+17055550102', smsOptOut: false, smsConsentKeyword: 'START',
    smsConsentAt: T(Date.parse('2026-08-19T15:00:00.000Z'))
  };
  const r = reachOf({ record: c, kind: 'client', phone: c.phone, thread });
  eq('a resume unblocks the send',       r.blocked, false);
  eq('but flags the record as stale',    r.stale, true);
  eq('and is batchable again',           r.batchable, true);
  eq('and says so in one sentence',      r.label,
    'They texted back to resume — the record still says opted out');
  eq('and tones it amber',               r.tone, 'amber');
}
// F · the carrier's verdict. Not a consent event, and not a hard block.
{
  const c = BOOK.clients[2];
  const r = reachOf({ record: c, kind: 'client', phone: c.phone, thread: null });
  eq('an unreachable number is not "opted out"', r.blocked, false);
  ok('but it is flagged',                        !!r.dead);
  eq('it carries the carrier code',              r.dead.code, 30006);
  eq('and it never joins a batch',               r.batchable, false);
  eq('and says so',                              r.label, 'Carrier says this number is unreachable');
}
// G · not a phone number at all.
{
  const c = BOOK.clients[4];
  const r = reachOf({ record: c, kind: 'client', phone: c.phone, thread: null });
  eq('a seven-digit fragment is not sendable', r.sendable, false);
  eq('and is never batchable',                 r.batchable, false);
  eq('and says which of the two it is',        r.label, 'Not a textable number');
  eq('no number at all says so too',
     reachOf({ record: { id: 9, name: 'Nobody' }, kind: 'client', phone: '', thread: null }).label, 'No number on file');
}
// H · no record at all — an unmatched thread.
{
  const thread = { id: '+17055550192', smsOptOut: true, smsConsentKeyword: 'STOP' };
  const r = reachOf({ record: null, kind: 'client', phone: '+1 705 555 0192', thread });
  eq('an unmatched number that said STOP is blocked', r.blocked, true);
  eq('and is reported as a degrade',                  r.degraded, true);
}
// I · the lead side of the shared number, asked from the lead.
{
  const l = BOOK.leads[0];
  const r = reachOf({ record: l, kind: 'lead', phone: l.phone, thread: null });
  eq('the lead that said stop is blocked on its own record', r.stop.source, 'record');
  eq('and its own card is skipped when scanning for another', r.stop.who, 'Pat Lang (enquiry)');
}
// J · default arguments.
{
  const r = consent.reachOf();
  eq('no arguments: nothing to send to', r.sendable, false);
  eq('no arguments: not blocked',        r.blocked, false);
}

// ═══════════════ 3. consentOf — THE THREAD-FIRST ANSWER ═══════════════════
{
  const c = consent.consentOf(null, null);
  eq('nothing known: not blocked', c.blocked, false);
  eq('nothing known: no sentence', consent.consentSentence(c), '');
}
{
  // The owner-gets-texted case: thread flagged, record clean.
  const thread = { smsOptOut: true, smsConsentKeyword: ' stop ', smsConsentSource: 'inbound-sms',
                   smsOptOutAt: T(Date.parse('2026-08-18T20:00:00.000Z')) };
  const c = consent.consentOf(thread, BOOK.clients[0]);
  eq('thread stop blocks',                 c.blocked, true);
  eq('the keyword is normalised',          c.keyword, 'STOP');
  eq('the source is the inbound text',     c.source, 'inbound-sms');
  eq('and the CRM row is the one lagging', c.degraded, 'crm');
  eq('with the thread stamp as ms',        c.at, Date.parse('2026-08-18T20:00:00.000Z'));
  eq('the sentence quotes what they said',
     consent.consentSentence(c), 'They replied STOP — texts to this number are blocked. Internal notes and calls still work.');
}
{
  // Only the record carries it.
  const c = consent.consentOf({ smsOptOut: undefined }, BOOK.clients[1]);
  eq('record stop blocks',            c.blocked, true);
  eq('source is the record',          c.source, 'crm');
  eq('nothing is out of step',        c.degraded, '');
  eq('the stamp falls back to the record', c.at, Date.parse('2026-08-01T12:00:00.000Z'));
  eq('the sentence names the record',
     consent.consentSentence(c), 'Marked opted out on their record — texts to this number are blocked. Internal notes and calls still work.');
}
{
  // They sent START; the record still says stop.
  const thread = { smsOptOut: false, smsConsentKeyword: 'START', smsConsentAt: T(Date.parse('2026-08-19T15:00:00.000Z')) };
  const c = consent.consentOf(thread, BOOK.clients[1]);
  eq('the record still blocks (the thread-first shape trusts the record)', c.blocked, true);
  eq('and the thread is the one out of step', c.degraded, 'thread');
}
{
  // Cold number, no record, said STOP.
  const c = consent.consentOf({ smsOptOut: true }, null);
  eq('a cold STOP blocks with no record at all', c.blocked, true);
  eq('and reports no degrade — there is nothing to disagree', c.degraded, '');
  eq('and the sentence still reads',
     consent.consentSentence(c), 'They opted out — texts to this number are blocked. Internal notes and calls still work.');
}
{
  const c = consent.consentOf(null, BOOK.clients[2]);
  eq('the carrier verdict rides along',   c.unreachable?.code, 30006);
  eq('with its reason, capped',           c.unreachable?.why, 'Landline — cannot receive SMS');
  eq('and it is not a block',             c.blocked, false);
}

// ═══════════════ 4. THE TWO CLOCKS ════════════════════════════════════════
const MS = Date.parse('2026-08-18T20:00:00.000Z');
eq('stampMs: ISO',        consent.stampMs('2026-08-18T20:00:00.000Z'), MS);
eq('stampMs: number',     consent.stampMs(MS), MS);
eq('stampMs: Date',       consent.stampMs(new Date(MS)), MS);
eq('stampMs: Timestamp',  consent.stampMs(T(MS)), MS);
eq('stampMs: seconds',    consent.stampMs({ seconds: Math.floor(MS / 1000), nanoseconds: 0 }), Math.floor(MS / 1000) * 1000);
eq('stampMs: junk is 0',  consent.stampMs('yesterday-ish'), 0);
eq('stampMs: null is 0',  consent.stampMs(null), 0);
eq('reachAt: ISO',        consent.reachAt('2026-08-18T20:00:00.000Z'), MS);
eq('reachAt: Timestamp',  consent.reachAt(T(MS)), MS);
eq('reachAt: junk is null', consent.reachAt('yesterday-ish'), null);
eq('reachAt: null is null', consent.reachAt(null), null);

// ═══════════════ 5. THE CONSUMERS POINT HERE (transitional) ═══════════════
// Each surface either imports the leaf or still carries its verbatim copy;
// comms-links.test.mjs holds the copies identical while they last. This
// section only says how many are left, so the close-out can flip it strict.
let copies = 0;
for (const f of ['app/src/lib/ChaseQueue.svelte', 'app/src/lib/ClientDrill.svelte', 'app/src/lib/LeadDrill.svelte',
                 'app/src/lib/comms/ConversationPane.svelte']) {
  const text = src(f);
  const imports = text.includes("from './consent.js'") || text.includes("from '../consent.js'");
  const copy = text.includes('REACH-BLOCK-START') || /export function consentOf\(/.test(text);
  if (copy && !imports) copies++;
  ok(`${f} either imports consent.js or still carries a copy`, imports || copy);
}
has('this suite admits it has never seen a handset', src('app/scripts/consent.test.mjs'), 'UNVERIFIED-ON-DEVICE');

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(
  `\nconsent: ${pass} passed, ${fail} failed` +
  `  (${keyAgree}/${KEY_CASES.length} phone-key cases agree with the audience builder; ` +
  `${copies} local consent cop${copies === 1 ? 'y' : 'ies'} still to retire)\n`
);
process.exit(fail ? 1 : 0);
