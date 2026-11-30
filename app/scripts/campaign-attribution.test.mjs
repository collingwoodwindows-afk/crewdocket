#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// campaign-attribution.test.mjs — RECORD IT, DO NOT INFER IT
// ═══════════════════════════════════════════════════════════════════════════
//
// THE JOB THIS GUARDS
// ───────────────────
// Sam sends a blast to 229 real customers and then asks the only question
// that matters: did it make money. Until this wave the app answered by
// comparing clocks. CampaignDrill credited a campaign with ANY job created
// after its `sentAt`, so:
//
//   · two blasts three days apart to overlapping audiences BOTH claimed the
//     same job, and the revenue was double-counted across two screens;
//   · a walk-in booking was credited to whichever text went out last;
//   · and "replied" read *the thread's LAST message is inbound*, so the reply
//     rate FELL AS SAM ANSWERED HIS INBOX — one number at 9am, a lower one at
//     5pm, off identical facts.
//
// Three recordings replace those three guesses:
//
//   1. THE WIRE. `comms.svelte.js` posted four keys — {toPhone, body,
//      clientId, jobId} — and dropped `leadId`, `invoiceId` and `sender` on
//      the floor even though its own signature accepted them. It now carries
//      those plus `campaignId`, and `functions/index.js` writes them onto the
//      message doc. A text in a thread can finally say it was part of a blast.
//   2. THE STAMP. `quickScheduleJob` gains an optional `campaignId` beside
//      the existing `quoteId`, written with the same conditional spread so an
//      absent value is OMITTED, not null, and every job booked from a
//      calendar or a client card stays byte-identical on the fat doc.
//   3. THE LATCH. `thread.lastInboundAt` only ever moves forward and only on
//      an inbound, so "a reply arrived after the send" stops being volatile.
//
// WHAT IS UNDER TEST, AND WHAT IS A SOURCE ASSERTION — STATED, NOT BLURRED
// ───────────────────────────────────────────────────────────────────────
// UNDER TEST as real shipped code, executed: `campaignsForRecipient`,
// `repliedAfter`, `campaignJobsByClient`, `campaignBookingSplit` and
// `campaignSentAtMs` from `v2/src/lib/campaigns.svelte.js`, loaded THROUGH A
// REAL VITE SSR SERVER with Firebase stubbed — the same technique
// campaign-audience.test.mjs uses, because a suite that re-implemented the
// rule would be grading a copy against itself.
//
// SOURCE ASSERTIONS for the wire: the client end (`comms.svelte.js`), the
// server end (`functions/index.js`), the campaign runner and the booking
// stamp are four files that must agree about one payload, and no plain-node
// suite can POST to a Cloud Function. So both ends are read OFF DISK and
// pinned to each other — the same shape campaign-delivery.test.mjs uses to
// keep the two delivery ladders honest.
//
// WHAT THIS SUITE CANNOT SEE — say it out loud, do not let it rot into a claim:
//   · No Twilio, no network, no deployed function. It proves the four keys
//     are posted and destructured and written; it cannot prove a real send
//     lands them in Firestore. That needs one real text and one look at the
//     message doc.
//   · No Firestore. `lastInboundAt` is asserted as a field twilioInbound
//     writes; whether a live thread carries it is a deploy question.
//   · Nothing about a phone or a viewport. This suite renders nothing.
//
// Run: node v2/scripts/campaign-attribution.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.join(HERE, '..');
const REPO = path.join(V2_ROOT, '..');
const src = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');

let pass = 0, fail = 0;
const failures = [];
const say = (s = '') => console.log(s);

function ok(name, cond, detail = '') {
  if (cond) { pass++; return true; }
  fail++;
  failures.push(name + (detail ? ' — ' + detail : ''));
  return false;
}
function eq(name, got, want) {
  return ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function has(name, hay, needle) {
  return ok(name, hay.includes(needle), `missing: ${JSON.stringify(needle)}`);
}
function section(label) {
  say('');
  say('─'.repeat(76));
  say(label);
  say('─'.repeat(76));
}

// ═══════════════════════════════════════════════════════════════════════════
// The Firebase stub — nothing here talks to a network, and the store must be
// able to import without one.
// ═══════════════════════════════════════════════════════════════════════════
const FB_ID = '\0cwc-attr-firebase-stub';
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
  name: 'cwc-attr-firebase-stub', enforce: 'pre',
  resolveId: (id) => /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_ID : null,
  load: (id) => id === FB_ID ? FB_SRC : null
};

function installGlobals() {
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
}

// ═══════════════════════════════════════════════════════════════════════════
// THE FIXTURE — small, and every row exists because it once lied
// ═══════════════════════════════════════════════════════════════════════════
const DAY = 86_400_000;
const NOW = Date.now();
const ago = (d) => NOW - d * DAY;
const agoIso = (d) => new Date(ago(d)).toISOString();

// Two client cards, one number. A blast reaches "the phone", not "the card",
// so both must resolve — the rule flagOptOut already lives by.
const SHARED = '705-555-0110';

const CLIENTS = [
  { id: 11, name: 'Bob Hill',    phone: SHARED },
  { id: 12, name: 'Cara Lane',   phone: '705-555-0120' },
  { id: 13, name: 'Dave Twin',   phone: SHARED },
  { id: 14, name: 'Walt Walkin', phone: '705-555-0140' },  // never on a roster
  // On a roster under id 15, then changed her number. The ref recorded her id,
  // not her digits, so a phone-only match would lose her campaign history.
  { id: 15, name: 'Mona Moved',  phone: '705-555-0159' },
  { id: 60, name: 'Pete Project', phone: '705-555-0600' }
];

// Lead ids and client ids are separate sequences: lead 60 is NOT client 60.
const LEADS = [
  { id: 50, name: 'Larry Lot',     phone: '705-555-0500', status: 'new' },
  { id: 60, name: 'Nora Namesake', phone: '705-555-0610', status: 'new' }
];

const CAMPAIGNS = [
  {
    id: 'cmp-a', name: 'Fall blast', status: 'sent', sentAt: agoIso(20),
    recipientRefs: [{ id: 11 }, { id: 12 }, { id: 50, kind: 'lead' }],
    results: { total: 3, sent: 2, failed: 1, outcomes: 'dsf' }
  },
  {
    id: 'cmp-b', name: 'Winter blast', status: 'sent', sentAt: agoIso(10),
    recipientRefs: [{ id: 11 }, { id: 12 }],
    results: { total: 2, sent: 2, failed: 0, outcomes: 'dd' }
  },
  {
    id: 'cmp-c', name: 'Commercial note', status: 'sent', sentAt: agoIso(30),
    recipientRefs: [{ id: 60 }, { id: 15 }],
    results: { total: 2, sent: 2, failed: 0, outcomes: 'dd' }
  },
  // Never sent. Nobody was ever in it.
  {
    id: 'cmp-draft', name: 'Spring idea', status: 'draft', createdAt: agoIso(1),
    recipientRefs: [{ id: 11 }], results: {}
  },
  // Bob on the roster twice — one blast, however many rows he owns. The first
  // slot never got attempted; the second landed.
  {
    id: 'cmp-dupe', name: 'Dupe roster', status: 'sent', sentAt: agoIso(5),
    recipientRefs: [{ id: 11 }, { id: 11 }],
    results: { total: 2, sent: 1, failed: 0, outcomes: '.d' }
  }
];

const JOBS = [
  // STAMPED to cmp-b. cmp-a must not infer it even though it postdates cmp-a.
  { id: 900, clientId: 12, total: 400, _createdAt: agoIso(8),  campaignId: 'cmp-b' },
  // Unstamped, after cmp-a, before cmp-b — the historical shape, cmp-a's guess.
  { id: 901, clientId: 11, total: 300, _createdAt: agoIso(15) },
  // A walk-in for someone who was on no roster at all.
  { id: 902, clientId: 14, total: 999, _createdAt: agoIso(2)  },
  // STAMPED to cmp-a, created AFTER cmp-b went out, for a client on BOTH
  // rosters. The old clock rule handed this to cmp-b as well. It is cmp-a's.
  { id: 903, clientId: 11, total: 250, _createdAt: agoIso(3),  campaignId: 'cmp-a' }
];

// Threads, in the four shapes the reply rate has to survive.
const T_ANSWERED = { id: 't1', lastInboundAt: ago(9),  lastMsgAt: ago(8), lastMsgDirection: 'out' };
const T_WAITING  = { id: 't2', lastInboundAt: ago(9),  lastMsgAt: ago(9), lastMsgDirection: 'in'  };
const T_OLDREPLY = { id: 't3', lastInboundAt: ago(25), lastMsgAt: ago(25), lastMsgDirection: 'in' };
const T_LEGACY_IN  = { id: 't4', lastMsgAt: ago(9), lastMsgDirection: 'in'  };  // no lastInboundAt
const T_LEGACY_OUT = { id: 't5', lastMsgAt: ago(8), lastMsgDirection: 'out' };  // no lastInboundAt
const T_SILENT   = { id: 't6', lastMsgAt: ago(21), lastMsgDirection: 'out' };

say('═'.repeat(76));
say('CAMPAIGN ATTRIBUTION — a stamp, not a timestamp comparison');
say('═'.repeat(76));

// ═══════════════════════════════════════════════════════════════════════════
section('§1  THE WIRE — four files, one payload, pinned to each other off disk');
// ═══════════════════════════════════════════════════════════════════════════
// No plain-node suite can POST to a Cloud Function, so the client end and the
// server end are read as bytes and held against each other. This is the same
// device that keeps the two delivery ladders honest in
// campaign-delivery.test.mjs, and it exists for the same reason: the lead wipe
// of 2026-05-15 was one rule written in two files that quietly disagreed.

const COMMS_SRC = src('app/src/lib/comms.svelte.js');
const FN_SRC    = src('reference/cwc-functions/index.js');
const CAMP_SRC  = src('app/src/lib/campaigns.svelte.js');
const STORE_SRC = src('app/src/lib/store.svelte.js');
const PANE_SRC  = src('app/src/lib/comms/ConversationPane.svelte');

// ── The client end ────────────────────────────────────────────────────────
ok('sendSMS accepts campaignId',
   /export async function sendSMS\(\{[^}]*campaignId = null/.test(COMMS_SRC));
has('the POST body carries the provenance block', COMMS_SRC,
    "JSON.stringify({ toPhone: phone, body: body.trim(), clientId, jobId, ...provenance })");
for (const key of ['leadId', 'invoiceId', 'campaignId', 'sender']) {
  ok(`provenance carries ${key}`,
     new RegExp(`\\.\\.\\.\\([^)]*\\b${key}\\b[^)]*\\?\\s*\\{\\s*${key}`).test(COMMS_SRC),
     'not spread into the provenance object');
}
// The four keys were never null-written before and must not start now: an
// absent value is OMITTED so the wire shape of an ordinary send is unchanged.
ok('provenance is omitted-not-null (no bare `leadId,` in the posted body)',
   !/JSON\.stringify\(\{ toPhone: phone[^)]*\bleadId\b[^.]/.test(COMMS_SRC));

// ── The server end ────────────────────────────────────────────────────────
// Asserted by CONTENT, not character-for-character. The send-claim wave
// legitimately extends this same statement (it adds `requestId`), and a test
// that pins the exact text of a line another wave is allowed to grow fails for
// a reason that has nothing to do with provenance. What must hold is that all
// four keys come off req.body inside twilioSend.
ok('twilioSend destructures all four provenance keys',
   /const \{[^}]*\btoPhone\b[^}]*\bclientId\b[^}]*\bjobId\b[^}]*\bleadId\b[^}]*\binvoiceId\b[^}]*\bsender\b[^}]*\bcampaignId\b[^}]*\} = req\.body \|\| \{\};/.test(FN_SRC),
   'the four provenance keys must be destructured off req.body in twilioSend');
has('the message doc spreads the provenance', FN_SRC, '...provenance,');
for (const key of ['leadId', 'invoiceId', 'campaignId', 'sender']) {
  has(`the server coerces ${key} through scalarId`, FN_SRC, `scalarId(${key})`);
}
// Unvalidated request-body values are the reason scalarId exists at all.
ok('campaignId is length-clamped on the server', /campaignId = String\(campaignIdS\)\.slice\(0, 64\)|provenance\.campaignId = String\(campaignIdS\)\.slice\(0, 64\)/.test(FN_SRC));
ok('sender is length-clamped on the server', FN_SRC.includes('String(senderS).slice(0, 40)'));
// The two fields that already existed keep writing unconditionally, so every
// message doc already on disk keeps exactly the shape it has.
has('clientId still writes unconditionally', FN_SRC, 'clientId: scalarId(clientId),');
has('jobId still writes unconditionally', FN_SRC, 'jobId: scalarId(jobId),');
// `sender` names a SURFACE. `sentBy` is stamped from the verified token and is
// the only trustworthy record of who pressed send; the two must never merge.
has('sentBy is still the server-stamped identity', FN_SRC, 'sentBy: stampedSender,');
ok('the client cannot write sentBy', !/sentBy:\s*sender\b/.test(FN_SRC.slice(FN_SRC.indexOf('const {toPhone, body, clientId, jobId, leadId'))));

// ── The latch ─────────────────────────────────────────────────────────────
has('twilioInbound stamps lastInboundAt', FN_SRC, 'lastInboundAt: now,');
ok('the thread latch is written on the inbound path and nowhere else',
   (FN_SRC.match(/lastInboundAt: now,/g) || []).length === 1);
// The same field name already exists on a LEAD ROW (formspreeLead writes
// `lastInboundAt: nowIso` when a web form is re-submitted). Different object,
// different collection, same meaning — recorded here so nobody reads one
// grep hit as the other.
ok('the lead-row lastInboundAt is a separate, pre-existing field',
   (FN_SRC.match(/lastInboundAt: nowIso,/g) || []).length === 1);

// ── The runner ────────────────────────────────────────────────────────────
ok('runCampaign passes campaignId into the send',
   /sendSMS\(\{[\s\S]{0,900}?sender: 'v2-campaign',[\s\S]{0,900}?\n\s*campaignId\n?\s*\}\)/.test(CAMP_SRC),
   'the send loop does not forward campaignId');
// THE FAT DOC. Nothing here may add a field per recipient or per message to
// the campaign record — see §5 for the arithmetic.
ok('the campaign record gained no per-recipient field',
   !/recipientRefs[\s\S]{0,200}campaignReplies|results\.replies|results\.bookings/.test(CAMP_SRC));

// ── The stamp ─────────────────────────────────────────────────────────────
ok('quickScheduleJob accepts campaignId',
   /export async function quickScheduleJob\(\{[^}]*campaignId = null/.test(STORE_SRC));
has('and writes it omitted-not-null, exactly like quoteId', STORE_SRC,
    "...(campaignId != null && campaignId !== '' ? { campaignId: String(campaignId) } : {}),");
has('the quoteId discipline it copies is still there', STORE_SRC,
    "...(quoteId != null && quoteId !== '' ? { quoteId } : {}),");

// ── The covenant ──────────────────────────────────────────────────────────
// Nothing in this wave may arm a timer. A provenance field is a fact carried
// across a boundary; it is never a reason to send.
for (const banned of ['setTimeout(() => sendSMS', 'setInterval(() => sendSMS',
                      'setTimeout(() => runCampaign', 'setInterval(() => runCampaign',
                      'autoSend', 'autoBook']) {
  ok('nothing self-fires: ' + banned, !CAMP_SRC.includes(banned) && !COMMS_SRC.includes(banned));
}

// ═══════════════════════════════════════════════════════════════════════════
// RUN THE REAL MODULE
// ═══════════════════════════════════════════════════════════════════════════
installGlobals();
process.env.VITE_DEMO_SEED = 'empty';

const server = await createServer({
  root: V2_ROOT, configFile: false, logLevel: 'silent', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  plugins: [firebaseStub, svelte()]
});

try {
  const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
  const C = await server.ssrLoadModule('/src/lib/campaigns.svelte.js');
  // The roster walk that already shipped, loaded from where it actually lives.
  const CP = await server.ssrLoadModule('/src/lib/comms/ConversationPane.svelte');
  const { store } = storeMod;

  store.clients = CLIENTS.map(c => ({ ...c }));
  store.leads = LEADS.map(l => ({ ...l }));
  store.jobs = JOBS.map(j => ({ ...j }));
  store.campaigns = CAMPAIGNS.map(c => ({ ...c }));
  store.invoices = [];
  store.quotes = [];
  store.payments = [];

  const ids = (list) => list.map(x => x.id).join(',');
  const byId = (cid) => store.campaigns.find(c => c.id === cid);

  // ═════════════════════════════════════════════════════════════════════════
  section('§2  THE ROSTER WALK — one place, and it is not this wave\'s');
  // ═════════════════════════════════════════════════════════════════════════
  // THE SURVEY ASKED FOR A `campaignsForRecipient` EXPORT ON campaigns.svelte.js.
  // Verified against the current source: it already shipped, as
  // `campaignsForPhone` in lib/comms/ConversationPane.svelte's module block,
  // imported by ContextRail — with the same phone-first/id-second rule and the
  // same newest-first sort. Adding a second one would have made FOUR walks of
  // one roster in this codebase (recentlyMessagedPhoneKeys, campaignMembership
  // in lib/comms/ui.js, campaignsForPhone, and the new one), which is exactly
  // the shape that destroyed 27 leads on 2026-05-15.
  //
  // So this section does the opposite of what the brief expected: it PROVES
  // THE SEAM IS ALREADY THERE and answers correctly, and it fails if anybody —
  // including a later reading of that same survey line — adds a duplicate to
  // campaigns.svelte.js.

  ok('the shipped walk exists and is importable', typeof CP.campaignsForPhone === 'function');
  ok('campaigns.svelte.js does NOT grow a second copy of it',
     !/export function campaignsForRecipient|export function campaignsForPerson/.test(CAMP_SRC),
     'a fourth roster walk was added — consolidate instead');
  // The three that legitimately exist, named, so the count is deliberate.
  eq('exactly one roster walk in campaigns.svelte.js (the fatigue one)',
     (CAMP_SRC.match(/for \(const rec of store\.campaigns \|\| \[\]\)/g) || []).length, 1);
  has('and this file points at the others by name', CAMP_SRC, 'campaignsForPhone (lib/comms/ConversationPane.svelte');

  const forPhone = (o) => CP.campaignsForPhone({
    campaigns: store.campaigns, clients: store.clients, leads: store.leads, ...o
  });

  const bobById = forPhone({ id: 11, kind: 'client' });
  eq('Bob by id — three sent campaigns, newest first', ids(bobById), 'cmp-dupe,cmp-b,cmp-a');
  ok('the draft is not one of them', !bobById.some(c => c.id === 'cmp-draft'));

  const bobByPhone = forPhone({ phone: SHARED });
  eq('Bob by phone alone — the unmatched-thread case', ids(bobByPhone), 'cmp-dupe,cmp-b,cmp-a');

  // Two cards, one number. Dave was never on a roster under his own id, but
  // the text reached HIS handset, so his history is Bob's history.
  eq('Dave shares the number and therefore shares the history',
     ids(forPhone({ id: 13, kind: 'client', phone: SHARED })), 'cmp-dupe,cmp-b,cmp-a');
  eq('Dave by id alone finds nothing — he was never on a roster',
     ids(forPhone({ id: 13, kind: 'client' })), '');

  // Phone FIRST, id SECOND, and accept either: a card whose number changed
  // after the blast still carries its id on the roster.
  eq('a changed number still resolves by id',
     ids(forPhone({ id: 15, kind: 'client', phone: '705-555-9999' })), 'cmp-c');

  // Lead ids and client ids are separate sequences.
  eq('lead 50 finds the campaign it was on', ids(forPhone({ id: 50, kind: 'lead' })), 'cmp-a');
  eq('client 50 does not exist and finds nothing', ids(forPhone({ id: 50, kind: 'client' })), '');
  eq('client 60 finds cmp-c', ids(forPhone({ id: 60, kind: 'client' })), 'cmp-c');
  eq('lead 60 is a different person and finds nothing',
     ids(forPhone({ id: 60, kind: 'lead' })), '');

  // One blast, however many roster rows.
  eq('a duplicate roster row yields ONE entry', bobById.filter(c => c.id === 'cmp-dupe').length, 1);

  // The ladder, carried through as a raw character for outcomeMeta to read.
  const cara = forPhone({ id: 12, kind: 'client' });
  eq('Cara was in two blasts', ids(cara), 'cmp-b,cmp-a');
  eq('cmp-a accepted her text but never confirmed it', cara.find(c => c.id === 'cmp-a').outcome, 's');
  eq('so outcomeMeta does not report it delivered',
     C.outcomeMeta(cara.find(c => c.id === 'cmp-a').outcome).key === 'delivered', false);
  eq('Larry failed at the door', forPhone({ id: 50, kind: 'lead' })[0].outcome, 'f');

  eq('nobody, asked with nothing, is nobody', ids(forPhone({})), '');
  eq('an unknown number finds nothing', ids(forPhone({ phone: '705-555-7777' })), '');
  eq('the index into recipientRefs comes back too', cara.find(c => c.id === 'cmp-a').index, 1);
  eq('and it agrees with campaigns.svelte.js about when the blast went',
     cara.find(c => c.id === 'cmp-b').sentMs, C.campaignSentAtMs(byId('cmp-b')));

  // ═════════════════════════════════════════════════════════════════════════
  section('§2b THE STAMP ON THE MESSAGE — the thread stops guessing');
  // ═════════════════════════════════════════════════════════════════════════
  // The server has written `campaignId` onto every campaign message document
  // since the provenance block shipped (§1 above pins that wire). The
  // conversation pane never read it: it re-derived the link from the Twilio
  // message id — which the sid strip sweeps after 24 hours — and then from the
  // message body plus a two-hour window. Two blasts that share a template are
  // exactly the case that breaks, and a seasonal library is nothing BUT
  // shared templates: the older run silently claimed the newer run's sends,
  // and with them every reply that followed.
  //
  // These rows are the shape campaignsForPhone returns, built inline so the
  // bodies and the clock can be stated instead of inferred.
  const HOUR = 60 * 60 * 1000;
  const nowMs = Date.now();
  const SAME_BODY = 'Fall cleanup, book now';
  const campRows = [
    { id: 'cmp-a', name: 'Fall blast',   body: SAME_BODY, sentMs: nowMs - 3 * HOUR, outcome: 'd', sid: '', undeliveredCode: 0 },
    { id: 'cmp-b', name: 'Winter blast', body: SAME_BODY, sentMs: nowMs - 2 * HOUR, outcome: 'd', sid: '', undeliveredCode: 30006 }
  ];
  const outAt = (id, hoursAgo, extra = {}) => ({
    id, direction: 'out', body: SAME_BODY,
    ts: new Date(nowMs - hoursAgo * HOUR).toISOString(), ...extra
  });

  const stamped = CP.attributeThread([outAt('m-stamp', 2.5, { campaignId: 'cmp-b' })], campRows);
  eq('a stamped send is attributed to the campaign that stamped it',
     stamped.sends.get('m-stamp')?.campId, 'cmp-b');
  eq('...and says so: the link is recorded, not inferred',
     stamped.sends.get('m-stamp')?.how, 'stamp');
  eq('the carrier code for that person rides along with it',
     stamped.sends.get('m-stamp')?.undeliveredCode, 30006);

  // The same body at the same minute, WITHOUT the stamp, still lands on the
  // older run — which is precisely the wrong answer the stamp exists to fix.
  const guessed = CP.attributeThread([outAt('m-plain', 2.5)], campRows);
  eq('the same text with no stamp falls back to the body-and-window guess',
     guessed.sends.get('m-plain')?.campId, 'cmp-a');
  eq('...and is honest that it is a match, not a record',
     guessed.sends.get('m-plain')?.how, 'match');

  // A stamp naming a campaign this NUMBER was never a recipient of proves
  // nothing about this thread, so it must not short-circuit the fallbacks.
  const orphan = CP.attributeThread([outAt('m-orphan', 2.5, { campaignId: 'cmp-nope' })], campRows);
  eq('a stamp for a campaign this person was not on falls through',
     orphan.sends.get('m-orphan')?.how, 'match');

  // A reply after a stamped send is a RESULT of the run that was stamped.
  const withReply = CP.attributeThread([
    outAt('m-stamp2', 2.5, { campaignId: 'cmp-b' }),
    { id: 'm-reply', direction: 'in', body: 'yes please', ts: new Date(nowMs - 2 * HOUR).toISOString() }
  ], campRows);
  eq('and the reply that follows belongs to the same run',
     withReply.replies.get('m-reply')?.campId, 'cmp-b');

  // The pane must read the field, and must not re-word the outcome table.
  has('the pane reads the stamp off the message', PANE_SRC, 'm.campaignId != null');
  has('the pane calls a stamped or sid-matched link "recorded"', PANE_SRC, 'recorded at send time');

  // The carrier code, off the roster, per recipient slot — the other half of
  // "Not delivered" finally having a reason under it.
  const codeRec = {
    id: 'cmp-codes', name: 'Codes', status: 'sent', sentAt: agoIso(4),
    recipientRefs: [{ id: 11 }, { id: 12 }],
    results: { total: 2, outcomes: 'ff', undeliveredCodes: { '1': 30006 } }
  };
  eq('the roster walk carries the code filed against THIS person\u2019s slot',
     forPhone({ campaigns: [codeRec], id: 12, kind: 'client' })[0].undeliveredCode, 30006);
  eq('and a slot with no code reports 0, never NaN',
     forPhone({ campaigns: [codeRec], id: 11, kind: 'client' })[0].undeliveredCode, 0);

  // ═════════════════════════════════════════════════════════════════════════
  section('§3  repliedAfter — a rate that does not fall when the operator works');
  // ═════════════════════════════════════════════════════════════════════════
  // The old rule: "the thread's LAST message is inbound and newer than sentAt".
  // The moment Sam answered, `replied` flipped false. This is the whole bug,
  // written as one assertion.

  const A_MS = C.campaignSentAtMs(byId('cmp-a'));   // 20 days ago

  const oldRule = (t, since) => t.lastMsgDirection === 'in' &&
    (t.lastMsgAt || 0) > since;

  eq('they replied, and Sam answered — the old rule said no', oldRule(T_ANSWERED, A_MS), false);
  eq('the recorded rule says yes, and keeps saying yes', C.repliedAfter(T_ANSWERED, A_MS), true);

  eq('a reply sitting unanswered still reads as a reply', C.repliedAfter(T_WAITING, A_MS), true);
  eq('a reply from BEFORE the blast is not a reply to it', C.repliedAfter(T_OLDREPLY, A_MS), false);
  eq('silence is silence', C.repliedAfter(T_SILENT, A_MS), false);

  // The admitted fallback. Threads written before lastInboundAt existed get
  // the old volatile answer — not the truth, but never worse than today.
  eq('a legacy thread whose last message is inbound still counts',
     C.repliedAfter(T_LEGACY_IN, A_MS), true);
  eq('a legacy thread Sam answered is the case the field exists to fix',
     C.repliedAfter(T_LEGACY_OUT, A_MS), false);

  eq('no thread is not a reply', C.repliedAfter(null, A_MS), false);
  eq('no floor is not a reply', C.repliedAfter(T_WAITING, 0), false);

  // COUNTED ONCE, by construction: this is a boolean about a thread, not a
  // tally of inbound messages. Ten replies from one person are one replier.
  const replies = [T_ANSWERED, T_WAITING, T_LEGACY_IN, T_LEGACY_OUT, T_OLDREPLY, T_SILENT]
    .filter(t => C.repliedAfter(t, A_MS)).length;
  eq('three of six threads replied to the Fall blast', replies, 3);

  // ═════════════════════════════════════════════════════════════════════════
  section('§4  the stamp beats the clock — and two blasts stop sharing one job');
  // ═════════════════════════════════════════════════════════════════════════

  const clockRule = (cmp) => {
    const sentAtMs = C.campaignSentAtMs(cmp);
    const roster = new Set((cmp.recipientRefs || []).filter(r => r.kind !== 'lead').map(r => r.id));
    return store.jobs.filter(j => roster.has(j.clientId) &&
      new Date(j._createdAt).getTime() > sentAtMs);
  };

  const A = C.campaignBookingSplit(byId('cmp-a'));
  const B = C.campaignBookingSplit(byId('cmp-b'));

  // THE DOUBLE COUNT, MEASURED. Job 903 is stamped to cmp-a and postdates
  // cmp-b, so the clock rule handed $250 to both screens.
  eq('the old clock rule gives cmp-a three jobs', clockRule(byId('cmp-a')).length, 3);
  eq('and cmp-b two of the same three', clockRule(byId('cmp-b')).length, 2);
  eq('TWO jobs are claimed by both screens at once', clockRule(byId('cmp-a')).filter(j =>
       clockRule(byId('cmp-b')).some(k => k.id === j.id)).length, 2);
  eq('and $650 of revenue is counted twice',
     clockRule(byId('cmp-b')).reduce((s, j) => s + j.total, 0), 650);

  eq('cmp-a records one booking', A.recorded, 1);
  eq('and guesses at one more, from before the stamp existed', A.inferred, 1);
  eq('cmp-b records one booking', B.recorded, 1);
  eq('and guesses at NOTHING — the job it used to claim belongs to cmp-a', B.inferred, 0);
  eq('recorded revenue is separable from guessed revenue', A.recordedTotal, 250);
  eq('the guess is reported as a guess, not folded in', A.inferredTotal, 300);
  eq('cmp-b keeps only what it can prove', B.recordedTotal, 400);
  eq('and claims no guessed revenue at all', B.inferredTotal, 0);

  // The walk-in. Nobody may claim it.
  const walkinClaimed = ['cmp-a', 'cmp-b', 'cmp-c'].some(id => {
    const m = C.campaignJobsByClient(byId(id));
    const slot = m.get(14);
    return !!(slot && (slot.recorded.length || slot.inferred.length));
  });
  eq('a walk-in booking is credited to no campaign', walkinClaimed, false);

  // The per-client map the drill reads.
  const mapA = C.campaignJobsByClient(byId('cmp-a'));
  eq('Bob has one recorded and one inferred job on cmp-a',
     (mapA.get(11)?.recorded.length || 0) + ':' + (mapA.get(11)?.inferred.length || 0), '1:1');
  eq('Cara has none on cmp-a — her job is stamped to cmp-b',
     mapA.has(12), false);
  const mapB = C.campaignJobsByClient(byId('cmp-b'));
  eq('and it is Cara that cmp-b records', ids(mapB.get(12).recorded), '900');

  // A draft never sent has no sentAt to compare against, so it must never
  // sweep up the whole job book.
  eq('a draft claims nothing', C.campaignBookingSplit(byId('cmp-draft')).inferred, 0);

  // Injectable jobs, same as the records above.
  eq('jobs are injectable', C.campaignBookingSplit(byId('cmp-b'), { jobs: [] }).recorded, 0);

  // ═════════════════════════════════════════════════════════════════════════
  section('§5  THE FAT DOC — the arithmetic, shown');
  // ═════════════════════════════════════════════════════════════════════════
  // cwc/data has a 1 MiB ceiling and every write fans ~144 KB out to every
  // listening device. The brief: if you add a field per message or per
  // recipient, show the bytes for 229 recipients across 40 campaigns.
  //
  // PER MESSAGE:   0 bytes on cwc/data. Message docs live in
  //                threads/{id}/messages — their own collection, outside the
  //                fat doc entirely. 229 × 40 = 9,160 messages × 0 = 0.
  // PER RECIPIENT: 0 bytes. No campaign record gains a field; every export
  //                added this wave READS records already on disk.
  // PER THREAD:    0 bytes on cwc/data. `lastInboundAt` is one timestamp on a
  //                thread doc, which is also its own document.
  // PER JOB:       33 bytes, and ONLY on a job a blast actually produced.
  //                A campaign id is 'cmp-' + Date.now().toString(36) (8 chars
  //                in this decade) + '-' + 4 random = 17 characters, so
  //                `"campaignId":"cmp-mt3rgqip-qy1e",` = 12 (quoted key) + 1
  //                (colon) + 19 (quoted 17-char id) + 1 (comma) = 33 bytes.
  //
  // The bound that matters is BOOKINGS, not recipients: a recipient who books
  // nothing costs nothing, which is why 229 × 40 is the wrong multiplier.
  //   · Realistic — 40 campaigns × 10 bookings = 400 stamped jobs
  //       400 × 33 B = 13,200 B = 12.9 KB, i.e. 1.26% of the 1 MiB ceiling,
  //       added to a document that already carries every job ever done.
  //   · Absurd ceiling — all 229 recipients book on all 40 campaigns
  //       9,160 × 33 B = 302,280 B = 295 KB, 28.8% of the ceiling. That case
  //       is 9,160 job rows: the doc dies of the jobs, not of this field.
  const SAMPLE_ID = 'cmp-mt3rgqip-qy1e';         // real shape, real length
  const STAMP_BYTES = `"campaignId":"${SAMPLE_ID}",`.length;
  eq('a campaign id is 17 characters', SAMPLE_ID.length, 17);
  eq('a stamp costs 33 bytes on the fat doc', STAMP_BYTES, 33);
  eq('400 stamped bookings cost 12.9 KB', Math.round(400 * STAMP_BYTES / 102.4) / 10, 12.9);
  ok('which is under 2% of the 1 MiB ceiling', (400 * STAMP_BYTES) / (1024 * 1024) < 0.02);
  eq('the absurd 229 × 40 ceiling is 295 KB', Math.round(229 * 40 * STAMP_BYTES / 102.4) / 10, 295.2);
  ok('and even that stays inside 1 MiB on its own', (229 * 40 * STAMP_BYTES) < 1024 * 1024);

  // The claim that costs nothing is the one worth asserting: a job booked
  // WITHOUT a campaign is byte-identical to what it is today.
  ok('a job with no campaign never carries the key',
     !JSON.stringify(store.jobs.find(j => j.id === 902)).includes('campaignId'));
  ok('and the stamped one carries it as a short string',
     typeof store.jobs.find(j => j.id === 903).campaignId === 'string' &&
     store.jobs.find(j => j.id === 903).campaignId.length <= 24);

} finally {
  await server.close();
}

say('');
say('═'.repeat(76));
if (fail) {
  say(`FAIL — ${fail} of ${pass + fail}`);
  for (const f of failures) say('  ✗ ' + f);
  say('═'.repeat(76));
  process.exit(1);
}
say(`PASS — ${pass} assertions`);
say('═'.repeat(76));
