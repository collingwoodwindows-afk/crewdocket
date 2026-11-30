#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// comms-links.test.mjs — THE CONNECTIVE TISSUE, AND THE ONE RULE UNDER IT
// ═══════════════════════════════════════════════════════════════════════════
//
// THE JOB THIS GUARDS
// ───────────────────
// 229 customers were blasted. Several replied STOP. The server recorded each
// of those three times — the CRM row, the thread doc, and an append-only
// consent ledger — and the app read exactly one of them, in exactly one
// component. Meanwhile the Chase Queue looped `sendSMS` over every ready row
// with no consent check of any kind, and would happily text somebody who had
// replied an hour earlier.
//
// This suite holds the three record surfaces — ClientDrill, LeadDrill and
// ChaseQueue — to one rule about who may be texted, and holds that rule to
// the SAME phone-key law the campaign audience builder uses. If those two
// ever disagree, a person is opted out on one screen and in the audience on
// another, which is the whole defect this wave exists to close.
//
// WHAT IS ACTUALLY UNDER TEST, AND WHAT IS A FIXTURE — STATED, NOT BLURRED
// ───────────────────────────────────────────────────────────────────────
// UNDER TEST as the real shipped code, read off disk and EVALUATED:
//   · the REACH block (reachAt / reachKey / reachStopOnNumber / reachOf),
//     lifted verbatim out of ClientDrill.svelte between its sentinels
//   · the CAMPAIGN block (campaignsForRecipientLocal / campaignsFor), same
//   · `digitsOf` / `isSendablePhone` / `phoneKey` / `optedOutPhoneKeys`,
//     lifted out of campaigns.svelte.js — the audience builder's own rule
//   · `outcomeMeta` and its OUTCOME_META table, lifted out of the same file
// None of those is reimplemented here. They are the shipped text, run.
//
// A FIXTURE: the six-person book below and the three campaign records. The
// interesting rows are deliberate — two cards sharing one number, a landline,
// a seven-digit fragment, and a thread whose consent stamp disagrees with the
// record it belongs to.
//
// SOURCE ASSERTIONS everywhere else. `reach`, `chaseLinks`, `groups` and
// `readyCalc` are `$derived` runes inside Svelte components that read a live
// store and a live Firestore thread cache; a plain-node suite cannot evaluate
// them, and this repo configures no jsdom, so a suite that needed one would
// not run — and a suite that does not run certifies nothing. The rules those
// runes must obey are asserted against the source, in the same shape as
// surfaces.test.mjs and campaign-tracking.test.mjs.
//
// WHAT THIS SUITE CANNOT SEE — said out loud, so it does not rot into a claim:
//   · Nothing about a phone. No viewport, no touch, no safe-area inset. Every
//     mobile statement about these three surfaces is UNVERIFIED-ON-DEVICE and
//     stays that way until somebody opens them on a real handset.
//   · No runtime. It cannot prove the Chase Queue refuses a live send; it
//     proves the refusal is wired, that the batch derivation excludes the row,
//     and that the send loop re-reads consent one row before it texts.
//   · Nothing server-side. Whether `threads/{id}.smsOptOut` is written at all
//     is functions/index.js's business; this holds the CLIENTS to reading it.
//   · It cannot make campaigns.svelte.js read the thread doc — that file
//     belongs to another wave. Section 4 pins the exact seam where the
//     audience builder and these surfaces still disagree, and pins the human
//     control the drills now ship to close it by hand.
//
// Run: node v2/scripts/comms-links.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import * as consent from '../src/lib/consent.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const V2   = join(HERE, '..');
const REPO = join(V2, '..');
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

const CLIENT_DRILL = src('app/src/lib/ClientDrill.svelte');
const LEAD_DRILL   = src('app/src/lib/LeadDrill.svelte');
const CHASE        = src('app/src/lib/ChaseQueue.svelte');
const CAMPAIGNS    = src('app/src/lib/campaigns.svelte.js');

// ── COMMENTS ARE NOT CODE ────────────────────────────────────────────────
// These three files are heavily commented, and several comments NAME the
// things that must not be in the code ("no scheduler", "sendSMS with no
// consent check"). Asserted against raw source, a ban would fire on its own
// explanation and a "the screen says X" check could be satisfied by a comment
// saying X. Bans and wiring checks run against a comment-stripped view.
function stripComments(s) {
  return s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}
const splitParts = (f) => {
  const endScript = f.indexOf('</script>');
  const startStyle = f.lastIndexOf('<style>');
  return {
    script: f.slice(0, endScript),
    markup: f.slice(endScript, startStyle > 0 ? startStyle : f.length),
    style:  startStyle > 0 ? f.slice(startStyle) : ''
  };
};
const CD = splitParts(CLIENT_DRILL);
const LD = splitParts(LEAD_DRILL);
const CQ = splitParts(CHASE);
const CODE = {
  cdScript: stripComments(CD.script), cdMarkup: stripComments(CD.markup), cdStyle: stripComments(CD.style),
  ldScript: stripComments(LD.script), ldMarkup: stripComments(LD.markup), ldStyle: stripComments(LD.style),
  cqScript: stripComments(CQ.script), cqMarkup: stripComments(CQ.markup), cqStyle: stripComments(CQ.style)
};

// ═══════════════ 1. ONE RULE, ONE FILE (transitional) ════════════════════
// The rule now lives in v2/src/lib/consent.js (driven directly by
// consent.test.mjs). The three surfaces carried a verbatim copy while
// campaigns.svelte.js kept the rule private; each of them now either imports
// the leaf or still carries its copy, and every copy still standing must be
// byte-identical to the others still standing. The count of copies left is
// printed on the last line; the close-out flips this section strict (zero).
const REACH_START = '// ══ REACH-BLOCK-START ══';
const REACH_END   = '// ══ REACH-BLOCK-END ══';
const CAMP_START  = '// ══ CAMPAIGN-BLOCK-START ══';
const CAMP_END    = '// ══ CAMPAIGN-BLOCK-END ══';

// null when the sentinels are absent (the file has moved to the leaf);
// the block text when both are present and in order; a failure otherwise.
function extract(text, startTag, endTag, label) {
  const a = text.indexOf(startTag);
  const b = text.indexOf(endTag);
  if (a < 0 && b < 0) return null;
  if (a < 0 || b < 0 || b < a) {
    fail++; failures.push(`${label}: sentinels missing or out of order`);
    return null;
  }
  return text.slice(a, b + endTag.length);
}

const reachCD = extract(CLIENT_DRILL, REACH_START, REACH_END, 'ClientDrill reach block');
const reachLD = extract(LEAD_DRILL,   REACH_START, REACH_END, 'LeadDrill reach block');
const reachCQ = extract(CHASE,        REACH_START, REACH_END, 'ChaseQueue reach block');
const campCD  = extract(CLIENT_DRILL, CAMP_START,  CAMP_END,  'ClientDrill campaign block');
const campLD  = extract(LEAD_DRILL,   CAMP_START,  CAMP_END,  'LeadDrill campaign block');

const SURFACES = [
  ['ClientDrill', CODE.cdScript, reachCD],
  ['LeadDrill',   CODE.ldScript, reachLD],
  ['ChaseQueue',  CODE.cqScript, reachCQ]
];
const reachCopies = SURFACES.filter(([, , block]) => !!block);
for (const [label, script, block] of SURFACES) {
  const importsLeaf = script.includes("from './consent.js'");
  ok(`${label} either imports consent.js or still carries its REACH block`,
    importsLeaf || !!block, 'neither the import nor the block is present');
  ok(`${label} does not carry BOTH the leaf import and a local copy`, !(importsLeaf && block));
  // Each surface has to actually ask the rule, or a dead import / dead block
  // passes while the surface reads nothing.
  has(`${label} actually calls reachOf`, script, 'reachOf({');
  if (block) ok(`${label}'s copy is substantial, not an empty pair of sentinels`,
    block.length > 1500, `length ${block.length}`);
}
for (let i = 1; i < reachCopies.length; i++) {
  ok(`reach block: ${reachCopies[0][0]} and ${reachCopies[i][0]} are byte-identical`,
    reachCopies[0][2] === reachCopies[i][2]);
}
if (campCD && campLD) ok('campaign block: ClientDrill and LeadDrill are byte-identical', campCD === campLD);

// ═══════════════ 2. THE KEY AGREES WITH THE AUDIENCE BUILDER ═════════════
// If `reachKey` and campaigns.svelte.js's `phoneKey` ever disagree about
// which digits identify a person, a customer is opted out on the drill and
// still counted in the blast. The audience rule is lifted off disk and
// driven against whichever reach rule the surfaces read today: the last
// verbatim copy still standing, or the leaf itself once none is left.
function sliceFn(text, startNeedle, label) {
  const a = text.indexOf(startNeedle);
  if (a < 0) { fail++; failures.push(`${label}: not found in campaigns.svelte.js`); return ''; }
  // Walk braces from the first '{' after the signature.
  const open = text.indexOf('{', a);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth !== 0) continue;
      // `Object.freeze({…})` closes with `);` past the brace — a slice that
      // stops at the brace is a syntax error the moment it is evaluated.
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

const campDigits    = sliceFn(CAMPAIGNS, 'function digitsOf(raw)', 'digitsOf');
const campSendable  = sliceFn(CAMPAIGNS, 'function isSendablePhone(raw)', 'isSendablePhone');
const campPhoneKey  = sliceFn(CAMPAIGNS, 'function phoneKey(raw)', 'phoneKey');
const campOptedKeys = sliceFn(CAMPAIGNS, 'function optedOutPhoneKeys()', 'optedOutPhoneKeys');
const outcomeTable  = sliceFn(CAMPAIGNS, 'const OUTCOME_META = Object.freeze(', 'OUTCOME_META');
const outcomeUnknown= sliceFn(CAMPAIGNS, 'const OUTCOME_UNKNOWN = Object.freeze(', 'OUTCOME_UNKNOWN');
const outcomeMetaFn = sliceFn(CAMPAIGNS, 'export function outcomeMeta(ch)', 'outcomeMeta')
  .replace(/^export\s+/, '');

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
  ],
  campaigns: [
    { id: 'c-fall', name: 'Fall blast', status: 'sent', sentAt: '2026-08-10T14:00:00.000Z',
      recipientRefs: [{ id: 1 }, { id: 4 }, { id: 91, kind: 'lead' }],
      results: { outcomes: 'dus' } },
    { id: 'c-snow', name: 'Snow launch', status: 'sent', sentAt: '2026-07-02T14:00:00.000Z',
      recipientRefs: [{ id: 2 }, { id: 1 }],
      results: { outcomes: 'od' } },
    { id: 'c-draft', name: 'Spring draft', status: 'draft',
      recipientRefs: [{ id: 1 }], results: {} }
  ]
};

// The shipped campaign rule, run.
const campRule = new Function(
  'store',
  `${campDigits}\n${campSendable}\n${campPhoneKey}\n${campOptedKeys}\n` +
  'return { phoneKey, optedOutPhoneKeys };'
)(BOOK);

// The shipped reach rule, run. While a verbatim copy still stands it is the
// copy (the surfaces read it); once every surface imports the leaf, it is
// the leaf, bound to the same book so §3 and §4 read unchanged.
const reachRule = reachCopies.length
  ? new Function(
      'store',
      `${reachCopies[0][2]}\nreturn { reachAt, reachKey, reachStopOnNumber, reachOf };`
    )(BOOK)
  : {
      reachAt: consent.reachAt,
      reachKey: consent.reachKey,
      reachStopOnNumber: (key, skipKind, skipId) => consent.reachStopOnNumber(key, skipKind, skipId, BOOK.clients, BOOK.leads),
      reachOf: (a) => consent.reachOf({ ...a, clients: BOOK.clients, leads: BOOK.leads })
    };
// And whichever one the surfaces read, the leaf must answer the same on the
// key — that is the whole reason a copy was ever tolerated.
for (const raw of ['(705) 555-0331', '+1 705 555 0104', '705.555.0104', '555-1234', '']) {
  eq(`the leaf's reachKey agrees with the surfaces' for ${JSON.stringify(raw)}`,
    consent.reachKey(raw), reachRule.reachKey(raw));
}

const KEY_CASES = [
  '(705) 555-0331', '705-555-0331', '7055550331', '+17055550331', '17055550331',
  '+1 705 555 0104', '705.555.0104', '555-1234', '', null, undefined,
  '705-555-0331 x12', '+442071838750', '+4420718387501234567'
];
let keyAgree = 0;
for (const raw of KEY_CASES) {
  const a = campRule.phoneKey(raw);
  const b = reachRule.reachKey(raw);
  ok(`phone key agrees with the audience builder for ${JSON.stringify(raw)}`,
    a === b, `campaigns ${JSON.stringify(a)} vs reach ${JSON.stringify(b)}`);
  if (a === b) keyAgree++;
}
// The two cards really are one number under that rule — the premise of §3.
eq('two cards, one key', reachRule.reachKey('+1 705 555 0104'), reachRule.reachKey('705.555.0104'));
eq('a seven-digit fragment is not a key', reachRule.reachKey('555-1234'), '');

// ═══════════════ 3. CONSENT, EXERCISED ═══════════════════════════════════
// Five real shapes, one of which had no screen in the app at all.
const T = (ms) => ({ toMillis: () => ms, toDate: () => new Date(ms) });

// A · nobody said stop anywhere.
{
  const r = reachRule.reachOf({ record: BOOK.clients[0], kind: 'client', phone: BOOK.clients[0].phone, thread: null });
  eq('clean client is not blocked', r.blocked, false);
  eq('clean client is batchable',   r.batchable, true);
  eq('clean client reads OK to text', r.label, 'OK to text');
  eq('clean client tone is green',  r.tone, 'green');
}
// B · the stop is on this very record.
{
  const c = BOOK.clients[1];
  const r = reachRule.reachOf({ record: c, kind: 'client', phone: c.phone, thread: null });
  eq('own opt-out blocks',            r.blocked, true);
  eq('own opt-out is not batchable',  r.batchable, false);
  eq('own opt-out names its source',  r.stop.source, 'record');
  ok('own opt-out carries its timestamp', Number.isFinite(r.stop.at));
  eq('own opt-out is not a degrade',  r.degraded, false);
}
// C · the stop is on ANOTHER card carrying the same number.
{
  const c = BOOK.clients[3];             // Pat Lang, client card, clean
  const r = reachRule.reachOf({ record: c, kind: 'client', phone: c.phone, thread: null });
  eq('a stop on the other card blocks this one', r.blocked, true);
  eq('and says the stop came from the book',     r.stop.source, 'book');
  eq('and names who it was recorded on',         r.stop.who, 'Pat Lang (enquiry)');
  eq('and it is not a degrade',                  r.degraded, false);
}
// D · THE DEGRADE PATH. The thread took the flag; the CRM row did not.
//     functions/index.js texts the owner "check the app" for exactly this —
//     and until this wave the app had no screen that could show him.
{
  const c = BOOK.clients[0];
  const thread = {
    id: '+17055550331', smsOptOut: true, smsConsentKeyword: 'STOP',
    smsConsentSource: 'inbound-sms', smsOptOutAt: T(Date.parse('2026-08-18T20:00:00.000Z'))
  };
  const r = reachRule.reachOf({ record: c, kind: 'client', phone: c.phone, thread });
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
  const r = reachRule.reachOf({ record: c, kind: 'client', phone: c.phone, thread });
  eq('a resume unblocks the send',       r.blocked, false);
  eq('but flags the record as stale',    r.stale, true);
  eq('and stays out of the batch',       r.batchable, true);
  eq('and says so in one sentence',      r.label,
    'They texted back to resume — the record still says opted out');
}
// F · the carrier's verdict. Not a consent event, and not a hard block.
{
  const c = BOOK.clients[2];
  const r = reachRule.reachOf({ record: c, kind: 'client', phone: c.phone, thread: null });
  eq('an unreachable number is not "opted out"', r.blocked, false);
  ok('but it is flagged',                        !!r.dead);
  eq('it carries the carrier code',              r.dead.code, 30006);
  eq('and it never joins a batch',               r.batchable, false);
}
// G · not a phone number at all.
{
  const c = BOOK.clients[4];
  const r = reachRule.reachOf({ record: c, kind: 'client', phone: c.phone, thread: null });
  eq('a seven-digit fragment is not sendable', r.sendable, false);
  eq('and is never batchable',                 r.batchable, false);
  eq('and says which of the two it is',        r.label, 'Not a textable number');
}
// H · no record at all — an unmatched thread. The rail renders nothing for
//     these (it needs a client or a lead); the reach rule still answers.
{
  const thread = { id: '+17055550192', smsOptOut: true, smsConsentKeyword: 'STOP' };
  const r = reachRule.reachOf({ record: null, kind: 'client', phone: '+1 705 555 0192', thread });
  eq('an unmatched number that said STOP is blocked', r.blocked, true);
  eq('and is reported as a degrade',                  r.degraded, true);
}

// ═══════════════ 4. THE SEAM THAT IS STILL OPEN, PINNED ══════════════════
// Where the record carries the stop, the drills and the audience builder
// agree — asserted, not assumed.
{
  const keys = campRule.optedOutPhoneKeys();
  for (const rec of [BOOK.clients[1], BOOK.clients[3]]) {
    const r = reachRule.reachOf({ record: rec, kind: 'client', phone: rec.phone, thread: null });
    ok(`${rec.name}: blocked on the drill AND excluded from the audience`,
      r.blocked === true && keys.has(reachRule.reachKey(rec.phone)));
  }
  // And where ONLY the thread carries it, they do not — because
  // campaigns.svelte.js reads the two books and never the thread doc. That is
  // a real, open gap owned by another wave (docs/COMMS-CONNECTIVITY.md §2.9).
  // It is pinned here rather than wished away, together with the human
  // control the drills now ship so an operator can close it by hand.
  const degradedKey = reachRule.reachKey(BOOK.clients[0].phone);
  ok('KNOWN SEAM: a thread-only stop is NOT excluded by the audience builder',
    !keys.has(degradedKey));
  has('but ClientDrill ships the control that records it', CODE.cdScript, 'adoptThreadStop');
  has('and LeadDrill ships it too',                        CODE.ldScript, 'adoptThreadStop');
  has('ClientDrill writes the field the audience builder reads',
    CODE.cdScript, 'smsOptOut: true');
  has('LeadDrill writes the field the audience builder reads',
    CODE.ldScript, 'smsOptOut: true');
  // And the reverse control, so a resume is not a one-way door.
  has('ClientDrill can clear a stale opt-out', CODE.cdScript, 'clearStaleStop');
  has('LeadDrill can clear a stale opt-out',   CODE.ldScript, 'clearStaleStop');
}

// ═══════════════ 5. CAMPAIGN MEMBERSHIP, EXERCISED (transitional) ════════
// "Have I blasted this person, and did it land" — unanswerable anywhere in
// the app before this wave. The one shipped walk is `campaignsForPhone` in
// lib/comms/ConversationPane.svelte's module block (campaign-attribution
// .test.mjs pins that there is exactly one). The drills carried a local copy
// (`campaignsForRecipientLocal`) probing an export campaigns.svelte.js never
// ships; each drill now either imports the shipped walk or still carries its
// copy. The behavioural cases run against the shipped walk, loaded the way
// campaign-attribution.test.mjs loads it: through vite, Firebase stubbed.
const outcomeRule = new Function(
  `${outcomeTable}\n${outcomeUnknown}\n${outcomeMetaFn}\nreturn outcomeMeta;`
)();

for (const [label, script, block] of [['ClientDrill', CODE.cdScript, campCD], ['LeadDrill', CODE.ldScript, campLD]]) {
  const importsWalk = /import\s*\{[^}]*\bcampaignsForPhone\b[^}]*\}\s*from\s*'\.\/comms\/ConversationPane\.svelte'/.test(script);
  ok(`${label} either imports campaignsForPhone from the pane or still carries its CAMPAIGN block`,
    importsWalk || !!block, 'neither the import nor the block is present');
  ok(`${label} does not carry BOTH the shipped walk and a local copy`, !(importsWalk && block));
  if (block) has(`${label}'s copy still reaches the surface`, script, 'campaignsFor(');
  else has(`${label} actually asks the shipped walk`, script, 'campaignsForPhone(');
}
const campCopies = [campCD, campLD].filter(Boolean).length;

const FB_ID = '\0cwc-links-firebase-stub';
const FB_SRC = `
const noop = () => {};
export const initializeApp = () => ({});
export const getApps = () => [];
export const getApp = () => ({});
export const getFirestore = () => ({});
export const initializeFirestore = () => ({});
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const memoryLocalCache = () => ({});
export const doc = () => ({});
export const collection = () => ({});
export const collectionGroup = () => ({});
export const getDoc = async () => ({ exists: () => false, data: () => ({}) });
export const getDocs = async () => ({ docs: [], forEach: noop });
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const deleteDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const onSnapshot = () => noop;
export const writeBatch = () => ({ set: noop, update: noop, delete: noop, commit: async () => {} });
export const runTransaction = async () => {};
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const where = () => ({});
export const orderBy = () => ({});
export const limit = () => ({});
export const getAuth = () => ({ currentUser: null });
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const sendEmailVerification = async () => {};
export const signOut = async () => {};
export const onAuthStateChanged = () => noop;
export const onIdTokenChanged = () => noop;
export const getStorage = () => ({});
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const getMetadata = async () => ({});
export const deleteObject = async () => {};
export const listAll = async () => ({ items: [], prefixes: [] });
`;
const firebaseStub = {
  name: 'cwc-links-firebase-stub', enforce: 'pre',
  resolveId: (id) => /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_ID : null,
  load: (id) => id === FB_ID ? FB_SRC : null
};
if (!globalThis.location) {
  globalThis.location = { hash: '#/', pathname: '/', search: '', host: 'localhost', origin: 'http://localhost', href: 'http://localhost/' };
}
if (!globalThis.window) {
  const noop = () => {};
  globalThis.window = {
    addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
    matchMedia: () => ({ matches: false, media: '', addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
    clearInterval: (id) => clearInterval(id), clearTimeout: (id) => clearTimeout(id),
    get location() { return globalThis.location; }
  };
}
if (!globalThis.navigator) globalThis.navigator = { onLine: true, userAgent: 'node' };
process.env.VITE_DEMO_SEED = 'empty';

const server = await createServer({
  root: V2, configFile: false, logLevel: 'silent', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  plugins: [firebaseStub, svelte()]
});
try {
  const C  = await server.ssrLoadModule('/src/lib/campaigns.svelte.js');
  const CP = await server.ssrLoadModule('/src/lib/comms/ConversationPane.svelte');
  ok('the shipped walk exists and is importable', typeof CP.campaignsForPhone === 'function');
  ok('and the real sidAt is beside it', typeof C.sidAt === 'function');
  const forPhone = (o) => CP.campaignsForPhone({
    campaigns: BOOK.campaigns, clients: BOOK.clients, leads: BOOK.leads, sidAt: C.sidAt, ...o
  });
  const reached = (row) => !!outcomeRule(row.outcome).reached;

  {
    const list = forPhone({ id: 1, kind: 'client', phone: '(705) 555-0331' });
    eq('a client sees every blast they were in', list.length, 2);
    eq('newest first',            list[0].name, 'Fall blast');
    eq('and then the older one',  list[1].name, 'Snow launch');
    eq('the outcome is index-aligned to recipientRefs', list[0].outcome, 'd');
    eq('and read through the shipped ladder, not a literal', reached(list[0]), true);
    eq('the older blast reached them too', list[1].outcome, 'd');
    ok('a DRAFT is never reported as a blast',
      !list.some(c => c.id === 'c-draft'));
  }
  {
    // The lead shares a number with client 4. Phone first, id second — so the
    // lead resolves to the slot the NUMBER occupied, which is the slot that was
    // actually texted. Reading the lead's own id would have reported 's' (its
    // own ref) instead of the 'u' the number really got.
    const list = forPhone({ id: 91, kind: 'lead', phone: '705.555.0104' });
    eq('a lead sharing a number resolves through the number', list.length, 1);
    eq('and reads the outcome that number actually got', list[0].outcome, 'u');
    eq('which the ladder calls a loss', outcomeRule(list[0].outcome).lost, true);
    eq('and never a delivery',          reached(list[0]), false);
  }
  {
    const list = forPhone({ id: 92, kind: 'lead', phone: '705-555-0192' });
    eq('somebody who was never blasted gets an empty list', list.length, 0);
  }
  {
    // Id-only fallback: no phone on the record at all.
    const list = forPhone({ id: 2, kind: 'client', phone: '' });
    eq('an id-only lookup still finds the blast', list.length, 1);
    eq('and reads its own slot', list[0].outcome, 'o');
  }
  {
    // A lead id must never match a client ref of the same number — the two
    // id sequences are separate books.
    const list = forPhone({ id: 1, kind: 'lead', phone: '' });
    eq('a lead id never attaches a client\'s blast', list.length, 0);
  }
} finally {
  await server.close();
}
// Nobody may branch on a raw outcome character — that is what breaks the next
// time the alphabet grows, and it has grown once already.
for (const [label, code] of [['ClientDrill', CODE.cdScript], ['LeadDrill', CODE.ldScript]]) {
  has(`${label} reads the ladder through outcomeMeta`, code, 'outcomeMeta(');
  for (const literal of ["outcome === 'd'", 'outcome === "d"', "outcome === 'u'", "ch === 'd'"]) {
    lacks(`${label} never branches on a raw outcome character: ${literal}`, code, literal);
  }
}

// ═══════════════ 6. THE CHASE QUEUE IS A COMMS SURFACE ═══════════════════
// It was a list apart: no rung could reach a thread, and the batch texted
// people who had already answered.
has('every rung can reach the conversation', CODE.cqScript, 'function openThread(row)');
has('and creates one when none exists yet',  CODE.cqScript, 'ensureThreadForPhone(row.phone)');
has('the row menu offers it',                CODE.cqScript, "key: 'thread'");
has('named for what it will do',             CODE.cqScript, "'Open conversation' : 'Start conversation'");
lacks('and the old dead end is gone',        CODE.cqScript, 'no thread yet for ');

// Answered rows leave the chase — as a HANDOFF, into their own group, never
// as a hole. A silently hidden $2,000 invoice would be worse than the bug.
has('rows are resolved against their thread', CODE.cqScript, 'function linkFor(row)');
has('a reply after the last chase counts',    CODE.cqScript, 'answeredAfterChase');
has('so does an unread inbound',              CODE.cqScript, 'freshUnread');
has('bounded, so one forgotten text cannot reroute a row forever',
  CODE.cqScript, 'UNREAD_PULLS_DAYS');
has('and they land in their own group',       CODE.cqScript, "key: 'answered'");
has('at the TOP of the sheet',                CODE.cqScript, 'out.unshift(');
has('the group says what it is',              CODE.cqMarkup, 'g.answered');
has('and the row offers the reply, not a chase draft', CODE.cqMarkup, 'Read reply');

// The batch. Four exclusions, each counted separately so the gap between the
// queue count and the button count is always accounted for.
for (const needle of ['link?.answered', 'link?.reach?.blocked', 'link?.reach?.dead']) {
  has('the ready batch excludes ' + needle, CODE.cqScript, needle);
}
has('and the header states each exclusion', CODE.cqMarkup, 'readyCalc.optedOut');
has('including the unreachable ones',       CODE.cqMarkup, 'readyCalc.unreachable');
has('including the ones who replied',       CODE.cqMarkup, 'readyCalc.answered');
// Dedupe now keys on the same last-ten rule the audience builder uses.
has('the batch dedupes on the shared phone key', CODE.cqScript, 'link?.reach?.key');
lacks('not on every digit of the stored string',
  CODE.cqScript, "const key = String(r.phone).replace(/\\D/g, '');");

// THE MID-RUN RE-READ. The Fall blast is the reason: consent changed WHILE
// the run was going out, and a snapshot taken before the first send cannot
// know that.
has('the send loop re-reads consent per row', CODE.cqScript, 'const live = linkFor(row);');
has('and refuses rather than sending',        CODE.cqScript, 'refused.push(');
has('and names who it held back',             CODE.cqScript, 'held back ');
// A draft to somebody who said stop is a draft that cannot be sent.
has('drafting to a blocked number is refused', CODE.cqScript, 'Nothing was copied.');

// ═══════════════ 7. ONE MONEY RULE, EVERYWHERE ═══════════════════════════
// format.quoteValue is THE precedence (override → stamped grand → computed
// from the lines). A lead that shows its own typed price while the quote says
// something else is the same defect as two "lifetime" numbers a tap apart.
has('LeadDrill imports the canonical quote value', CODE.ldScript, 'quoteValue');
has('and prices the linked quote with it',         CODE.ldScript, 'quoteValue(linkedQuote)');
has('and the hero prefers the quote over the typed asking price',
  CODE.ldScript, 'linkedQuoteValue > 0');
has('and says so out loud when the two disagree',  CODE.ldScript, 'quoteDrift');
has('ClientDrill still prices open quotes with it', CODE.cdScript, 'quoteValue(q)');
has('and invoices with the shared invoiceDue',      CODE.cdScript, 'invoiceDue(i)');
has('and lifetime is money COLLECTED, not booked',
  CODE.cdScript, 'isJobDone(j) && isJobPaid(j)');
has('the chase queue prices quotes the same way',   CODE.cqScript, 'quoteValue(q)');

// ═══════════════ 8. CONSENT IS VISIBLE ON EVERY SURFACE ══════════════════
// The rule from the brief: the same fact must never be able to disagree with
// itself in two places, and every surface that shows a person shows it.
for (const [label, script, markup] of [
  ['ClientDrill', CODE.cdScript, CODE.cdMarkup],
  ['LeadDrill',   CODE.ldScript, CODE.ldMarkup]
]) {
  // Read directly while the local copy stands; through the leaf once it
  // imports consent.js (the leaf reads both, consent.test.mjs proves it).
  const viaLeaf = script.includes("from './consent.js'");
  ok(`${label} reads the thread's own consent stamp`, viaLeaf || script.includes('thread?.smsOptOut === true'));
  ok(`${label} reads the carrier verdict too`,        viaLeaf || script.includes('smsUnreachable'));
  has(`${label} states the consent on the status row`, markup, 'reach?.blocked');
  has(`${label} refuses to compose into a blocked number`, markup, 'reach?.blocked');
  // The campaign import is in the script; the call is in the markup, on the
  // row itself — so this one reads both halves.
  has(`${label} imports the campaign drill opener`, script, 'openCampaign');
  has(`${label} can reach the campaign that texted them`, markup, 'openCampaign(');
  has(`${label} can reach the conversation`,           script, "'#/comms?t=' + encodeURIComponent(");
}
has('ChaseQueue shows the block on the row', CODE.cqMarkup, 'link?.reach?.blocked');

// ═══════════════ 9. THE COVENANT ═════════════════════════════════════════
// Nothing contacts a customer without a human pressing send. These three
// files are where a timer would be least visible, so the ban lives here.
for (const [label, code] of [
  ['ClientDrill', CODE.cdScript], ['LeadDrill', CODE.ldScript], ['ChaseQueue', CODE.cqScript]
]) {
  for (const banned of ['setInterval(', 'setTimeout(() => sendSMS', 'autoSend', 'autoChase']) {
    lacks(`${label} arms no timer: ${banned}`, code, banned);
  }
}
// The consent WRITES are the only new writes this wave adds, and each one
// hangs off a button. Nothing recomputes consent into the record on its own.
lacks('ClientDrill never writes consent from an effect',
  CODE.cdScript.replace(/async function (adoptThreadStop|clearStaleStop)[\s\S]*?\n  }/g, ''),
  'smsOptOut:');
has('the queue says the covenant on the surface that sends most',
  CQ.markup, 'Nothing sends until you press it');

// ═══════════════ 10. CARBON, ON WHAT THIS WAVE ADDED ═════════════════════
// Not a full audit of three large files — a ban on the four things this wave
// could plausibly have introduced.
for (const [label, style] of [
  ['ClientDrill', CODE.cdStyle], ['LeadDrill', CODE.ldStyle], ['ChaseQueue', CODE.cqStyle]
]) {
  lacks(`${label} adds no uppercase label`, style, 'text-transform: uppercase');
  // Gradients as a FILL are banned; a mask fade on a scroll rail is not a fill.
  const fillGradients = (style.match(/(?:^|[^-])background(?:-image)?:\s*[^;]*gradient/g) || []);
  ok(`${label} paints no gradient fill`, fillGradients.length === 0, fillGradients.join(' | '));
  const heavy = (style.match(/font-weight:\s*(?:7\d\d|8\d\d|9\d\d|bold)/g) || []);
  ok(`${label} never goes above 650 weight`, heavy.length === 0, heavy.join(' | '));
  // Breakpoints exactly 960 and 720 (plus hover:none). These three files ship
  // 720 only; anything else is a new one that has to justify itself.
  const bps = [...new Set((style.match(/max-width:\s*(\d+)px/g) || []))];
  const illegal = bps.filter(b => !/(?:960|720)px/.test(b));
  ok(`${label} adds no off-law breakpoint`, illegal.length === 0, illegal.join(' | '));
}
// Reserved-slot chevrons cannot be hover-only, because a phone has no hover.
has('LeadDrill reveals its campaign chevron without hover', CODE.ldStyle, '@media (hover: none)');
// A hover fill must never equal its container fill; --bg-3 is the hover step.
for (const [label, style] of [['ClientDrill', CODE.cdStyle], ['LeadDrill', CODE.ldStyle]]) {
  has(`${label} hovers onto the --bg-3 step`, style, 'var(--bg-3)');
}

// ═══════════════ 11. THE BLIND SPOT, ADMITTED IN THE FILES ═══════════════
// Nothing in this suite has seen a phone. Say so where the work lives, not
// only here — a claim that only exists in a test file rots silently.
has('this suite admits it has never seen a handset',
  src('app/scripts/comms-links.test.mjs'), 'UNVERIFIED-ON-DEVICE');

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
// ══ PAID IS PAID, WHICHEVER RECORD CARRIES THE STAMP ═══════════════════════
// The chase guard read the INVOICE and only the invoice. Cash collected at the
// door is stamped on the JOB, because that is the record the crew touch — so
// the one payment channel with no digital trail was the one the chase ladder
// could not see.
//
// Cindy on Beckwith Lane, 2026-06-09: Colin took $170 cash and marked the job
// paid three seconds after marking it done. Invoice #95 never moved. She sat
// in this queue for 83 days, batchable, with a phone on file, for money she
// had already handed over. That is the owner's reported symptom, and this is
// the line that stops it happening again.
has('the chase queue imports the job-side paid test', CHASE, 'isJobPaid');
has('and refuses to chase an invoice whose job is paid', CHASE,
    'if (inv.jobId != null && isJobPaid(jobsById.get(String(inv.jobId)))) continue;');
// The invoice-side guard must still be there — this is an ADDITIONAL gate, not
// a replacement. Losing it would chase every paid invoice with no linked job.
has('the invoice-side guard survives alongside it', CHASE, 'if (isInvoicePaid(inv)) continue;');

console.log(
  `\ncomms links: ${pass} passed, ${fail} failed` +
  `  (${reachCopies.length} local reach cop${reachCopies.length === 1 ? 'y' : 'ies'} and ` +
  `${campCopies} local campaign cop${campCopies === 1 ? 'y' : 'ies'} still to retire; ` +
  `${keyAgree}/${KEY_CASES.length} phone-key cases agree with the audience builder)\n`
);
process.exit(fail ? 1 : 0);
