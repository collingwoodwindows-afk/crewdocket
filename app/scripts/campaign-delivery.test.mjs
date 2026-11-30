#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// campaign-delivery.test.mjs — MAKING "SENT" MEAN IT ARRIVED
// ═══════════════════════════════════════════════════════════════════════════
//
// THE JOB THIS GUARDS
// ───────────────────
// A 2014 Toolcat, a new snow-clearing service, and 181 window-cleaning
// customers who have never bought snow. One text each, one press of Send, no
// recall. Until the delivery loop landed, the number on the record after that
// press was TWILIO ACCEPTED IT — wrong numbers, disconnected lines, landlines
// in the phone field and carrier spam blocks all read as "sent", and the only
// way to find them was silence six months later.
//
// The loop that closes it has three moving parts, in two files that cannot
// import each other:
//
//   v2/src/lib/campaigns.svelte.js   the runner packs Twilio's message ids into
//                                    results.sids, and reconciles its own
//                                    checkpoints against the server's writes
//   functions/index.js               twilioStatus stages each receipt, folds
//                                    batches of them onto the outcome strip,
//                                    and refuses to walk a state backwards
//
// A rule that lives in two files is the shape that destroyed 27 leads on
// 2026-05-15. So §1 reads BOTH files and fails if their ladders ever disagree.
//
// WHAT IS ACTUALLY UNDER TEST, AND WHAT IS A FIXTURE — STATED, NOT BLURRED
// ───────────────────────────────────────────────────────────────────────
// UNDER TEST AS THE REAL SHIPPED CODE, both sides of the wire:
//
//   · THE SERVER. The whole delivery region of functions/index.js is lifted
//     OUT OF THE FILE BY TEXT and evaluated with `db`, `logger`, `phoneTail`
//     and `assertNoArrayLoss` injected — the same technique
//     functions/lead-notify.test.cjs uses, and for the same reason (index.js
//     calls admin.initializeApp() at module scope and cannot be required).
//     Nothing here re-implements the fold. `foldReceiptsIntoCampaigns`,
//     `stageCampaignReceipt`, `claimReceiptFoldLease`, `runReceiptFold` and
//     `handleCampaignReceipt` are index.js's own bytes. If somebody edits the
//     precedence table in index.js, these tests run the edit.
//
//   · THE WIPE GUARD. functions/wipe-guard.js is `require`d and injected for
//     real, so §7 proves the fold's patch survives the guard that every other
//     server write into cwc/data goes through, rather than a stub of it.
//
//   · THE CLIENT. campaigns.svelte.js is loaded THROUGH A REAL VITE SSR SERVER
//     with the Firebase SDK stubbed — the technique campaign-audience.test.mjs
//     and adversarial-data.test.mjs use. `reconcileCampaignRecord`,
//     `sweepCampaignSids`, `packSids`, `countOutcomes` and the unreachable book
//     are the shipped functions, not copies.
//
// A FIXTURE: the Firestore behind the server code. §7 runs against an
// in-memory fake — a transaction mutex, buffered writes that are discarded on
// throw, and a write counter. It is faithful about the four properties the
// fold depends on (atomic transactions, all reads before any write, a merge
// set, ordered queries) and it is NOT Firestore. It cannot prove contention
// behaviour, retry semantics, or that a 1 MiB document actually accepts the
// patch. Those are UNVERIFIED-AGAINST-A-REAL-BACKEND and stay that way.
//
// A FIXTURE: the head count and the numbers. 181 is Sam's book as of
// 2026-08-20. The byte figures in §6 are measurements OF THAT COUNT.
//
// WHAT THIS SUITE CANNOT SEE — say it out loud, do not let it rot into a claim:
//   · No Twilio. Whether a receipt ever arrives for a given carrier, and how
//     long it takes, is not knowable from here. Every timing statement is
//     about the debounce, never about the network.
//   · No phone, no viewport, no drill. Nothing here renders anything. What the
//     operator SEES of an undelivered number is CampaignDrill's business and is
//     unverified by this file.
//   · No deploy. That twilioStatus is reachable, signed, and pointed at by
//     twilioSend's statusCallback is configuration, not code, and is not
//     tested here.
//
// Run: node v2/scripts/campaign-delivery.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.join(HERE, '..');
const REPO = path.join(V2_ROOT, '..');
const require_ = createRequire(import.meta.url);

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
function section(label) {
  say('');
  say('─'.repeat(76));
  say(label);
  say('─'.repeat(76));
}
function fatal(msg) {
  say('');
  say('  FATAL: ' + msg);
  say('═'.repeat(76));
  process.exit(1);
}

// ═══════════════════════════════════════════════════════════════════════════
// LIFTING THE REAL SERVER CODE OUT OF functions/index.js
// ═══════════════════════════════════════════════════════════════════════════
// The delivery region is one contiguous block of declarations between the
// CAMPAIGN_RECEIPTS_COLL constant and `exports.twilioStatus`. Everything it
// reaches for outside itself is injected, so it evaluates standalone.

const FN_SRC = fs.readFileSync(path.join(REPO, 'reference', 'cwc-functions', 'index.js'), 'utf8');
const CAMPAIGNS_SRC = fs.readFileSync(path.join(V2_ROOT, 'src', 'lib', 'campaigns.svelte.js'), 'utf8');

const REGION_A = FN_SRC.indexOf('const CAMPAIGN_RECEIPTS_COLL');
const REGION_B = FN_SRC.indexOf('exports.twilioStatus');
if (REGION_A < 0 || REGION_B < 0 || REGION_B <= REGION_A) {
  fatal('could not find the delivery region in functions/index.js — the anchors moved.');
}
const REGION = FN_SRC.slice(REGION_A, REGION_B);

const RETURNS = `
return { foldReceiptsIntoCampaigns, campaignSidSlots, countOutcomeChars, sidBodyOf,
         receiptRank, outcomeMergeRank, stageCampaignReceipt, claimReceiptFoldLease,
         releaseReceiptFoldLease, runReceiptFold, foldCampaignReceiptsSoon,
         handleCampaignReceipt,
         OUTCOME_MERGE_RANK, RECEIPT_STATUS_RANK, RECEIPT_CHAR, RECEIPT_WRITABLE,
         SID_BODY_LEN, RECEIPT_FOLD_INTERVAL_MS, RECEIPT_FOLD_WAIT_MS,
         RECEIPT_FOLD_LEASE_MS, RECEIPT_FOLD_MAX, RECEIPT_ORPHAN_TTL_MS,
         UNDELIVERED_CODE_CAP, CAMPAIGN_RECEIPTS_COLL, CAMPAIGN_RECEIPT_LEASE_COLL };
`;

function makeLogger() {
  const lines = { info: [], warn: [], error: [] };
  return {
    lines,
    info: (m, d) => lines.info.push([m, d]),
    warn: (m, d) => lines.warn.push([m, d]),
    error: (m, d) => lines.error.push([m, d])
  };
}

function sandbox(src, { db = {}, logger = makeLogger(), phoneTail = (p) => String(p || '').slice(-4), guard } = {}) {
  const factory = new Function('db', 'logger', 'phoneTail', 'assertNoArrayLoss', src + RETURNS);
  return factory(db, logger, phoneTail, guard);
}

const REAL_GUARD = require_(path.join(REPO, 'reference', 'cwc-functions', 'wipe-guard.js')).assertNoArrayLoss;
if (typeof REAL_GUARD !== 'function') fatal('reference/cwc-functions/wipe-guard.js no longer exports assertNoArrayLoss.');

// The pure-core sandbox: shipped constants, no Firestore, no clock of its own.
// Every §2–§6 test drives foldReceiptsIntoCampaigns directly with an explicit
// `nowMs`, so nothing in this sandbox ever sleeps.
const SRV = sandbox(REGION, { guard: REAL_GUARD });

// ═══════════════════════════════════════════════════════════════════════════
// FIXTURES
// ═══════════════════════════════════════════════════════════════════════════
const HEADS = 181;                      // Sam's book, 2026-08-20
const T0 = Date.parse('2026-11-04T14:00:00.000Z');

/** A well-formed Twilio message id for row n. Twilio writes 32 lowercase hex. */
const sidOf = (n) => 'SM' + n.toString(16).padStart(32, '0');
const bodyOf = (n) => n.toString(16).padStart(32, '0');
const FILL = '-'.repeat(32);

/** A staged-receipt row, in the shape stageCampaignReceipt writes. */
function receipt(n, status, { errorCode = 0, atMs = T0, id = null } = {}) {
  const sid = typeof n === 'string' ? n : sidOf(n);
  const rank = SRV.receiptRank(status);
  return {
    id: id || sid,
    sid,
    body: SRV.sidBodyOf(sid),
    status,
    rank,
    errorCode,
    toTail: '0110',
    atMs
  };
}

/** A sent campaign record with `n` heads, an explicit outcome string, and a
 *  sid strip that is index-aligned to it. */
function campaign(outcomes, { id = 'cmp-snow', base = 0, sids = true, sentAt = null } = {}) {
  const n = outcomes.length;
  const refs = [];
  let strip = '';
  for (let i = 0; i < n; i++) {
    refs.push({ id: 100 + base + i });
    strip += sids ? bodyOf(base + i) : FILL;
  }
  const results = {
    total: n,
    attempted: n,
    sent: n,
    failed: 0,
    outcomes
  };
  if (sids) results.sids = strip;
  return {
    id,
    name: 'Snow — commercial lots',
    status: 'sent',
    sentAt: new Date(sentAt ?? T0).toISOString(),
    recipientRefs: refs,
    results
  };
}

const outcomesOf = (res, ci = 0) => res.campaigns?.[ci]?.results?.outcomes ?? null;

// ═══════════════════════════════════════════════════════════════════════════
say('═'.repeat(76));
say('CAMPAIGN DELIVERY — a receipt is the only thing that turns "sent" into "arrived"');
say('═'.repeat(76));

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

const FB_ID = '\0cwc-del-firebase-stub';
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
  name: 'cwc-del-firebase-stub', enforce: 'pre',
  resolveId: (id) => /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_ID : null,
  load: (id) => id === FB_ID ? FB_SRC : null
};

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
  const { store } = storeMod;

  // ═════════════════════════════════════════════════════════════════════════
  section('§1  ONE RULE, TWO FILES — the ladder must be identical on both sides');
  // ═════════════════════════════════════════════════════════════════════════
  // A Cloud Function cannot import a runes module, so the precedence table is
  // written twice: OUTCOME_RANK in campaigns.svelte.js, OUTCOME_MERGE_RANK in
  // index.js. Both files' comments promise this file pins them together. This
  // is that promise, kept. Neither side is re-implemented here — the client's
  // `outcomeRank` comes from the SSR module and the server's
  // `outcomeMergeRank` from index.js's own bytes.

  const ALPHABET = ['.', 'o', 'f', 's', 'u', 'd'];
  for (const ch of ALPHABET) {
    eq(`rank('${ch}') agrees across client and server`, C.outcomeRank(ch), SRV.outcomeMergeRank(ch));
  }
  eq('an unknown character ranks 0 on the client', C.outcomeRank('z'), 0);
  eq('an unknown character ranks 0 on the server', SRV.outcomeMergeRank('z'), 0);
  eq('undefined ranks 0 on the client', C.outcomeRank(undefined), 0);
  eq('undefined ranks 0 on the server', SRV.outcomeMergeRank(undefined), 0);

  // The shape of the ladder itself, asserted rather than assumed. If somebody
  // "tidies" f up to rank 2 the whole idempotence argument collapses silently.
  ok('the ladder is strictly ordered  . < (o = f) < s < u < d',
     C.outcomeRank('.') < C.outcomeRank('o') &&
     C.outcomeRank('o') === C.outcomeRank('f') &&
     C.outcomeRank('f') < C.outcomeRank('s') &&
     C.outcomeRank('s') < C.outcomeRank('u') &&
     C.outcomeRank('u') < C.outcomeRank('d'),
     ALPHABET.map(c => c + '=' + C.outcomeRank(c)).join(' '));

  const clientWritable = [...C.RECEIPT_WRITABLE].sort().join('');
  const serverWritable = [...SRV.RECEIPT_WRITABLE].sort().join('');
  eq('the writable set agrees across client and server', clientWritable, serverWritable);
  eq('and it is exactly s, u, d', clientWritable, 'dsu');

  eq('the client alphabet is the six characters the server can produce or read',
     Object.values(C.OUTCOME).sort().join(''), '.dfosu');

  // ═════════════════════════════════════════════════════════════════════════
  section('§2  PRECEDENCE — the whole table, driven through the real fold');
  // ═════════════════════════════════════════════════════════════════════════
  // Every (character already on the record) × (status Twilio just sent) pair,
  // with the answer written out literally rather than recomputed from the same
  // table the code uses. A test that derives its expectation from the code
  // under test grades a copy against itself.
  //
  // Reading the table: `.`, `o` and `f` are NOT WRITABLE — a receipt addresses
  // a slot by message id and those slots never got one, so a receipt landing
  // there means the read shape is wrong and we refuse. `s` is the only state a
  // receipt normally finds. `d` is terminal.

  const PRECEDENCE = [
    // from   delivered  read  undelivered  failed  sent  queued
    ['.',     '.',       '.',  '.',         '.',    '.',  '.'],
    ['o',     'o',       'o',  'o',         'o',    'o',  'o'],
    ['f',     'f',       'f',  'f',         'f',    'f',  'f'],
    ['s',     'd',       'd',  'u',         'u',    's',  's'],
    ['u',     'd',       'd',  'u',         'u',    'u',  'u'],
    ['d',     'd',       'd',  'd',         'd',    'd',  'd']
  ];
  const STATUSES = ['delivered', 'read', 'undelivered', 'failed', 'sent', 'queued'];

  for (const row of PRECEDENCE) {
    const from = row[0];
    for (let s = 0; s < STATUSES.length; s++) {
      const status = STATUSES[s];
      const want = row[s + 1];
      const rec = campaign(from);
      const out = SRV.foldReceiptsIntoCampaigns([rec], [receipt(0, status)], T0);
      const got = out.campaigns ? outcomesOf(out) : from;
      eq(`'${from}' + ${status} → '${want}'`, got, want);
    }
  }

  // The two directions that matter most, said in words as well as in the table.
  {
    const out = SRV.foldReceiptsIntoCampaigns([campaign('d')], [receipt(0, 'undelivered', { errorCode: 30006 })], T0);
    eq('a confirmed delivery is never walked back by a late undelivered', out.campaigns, null);
    eq('and the late receipt is settled, not left to be retried forever', out.settled.has(sidOf(0)), true);
  }
  {
    const out = SRV.foldReceiptsIntoCampaigns([campaign('u')], [receipt(0, 'delivered')], T0);
    eq('a delivery AFTER an undelivered upgrades — the number is not dead after all', outcomesOf(out), 'd');
  }

  // ═════════════════════════════════════════════════════════════════════════
  section('§3  OUT OF ORDER, AND TWICE — Twilio retries and does not queue');
  // ═════════════════════════════════════════════════════════════════════════

  {
    // The classic: sent → delivered arrive in the wrong order in ONE batch.
    const rec = campaign('sss');
    const batch = [
      receipt(0, 'delivered'),
      receipt(1, 'sent'),          // rank 1 — never staged in production, and
      receipt(2, 'undelivered', { errorCode: 30005 })
    ];
    const out = SRV.foldReceiptsIntoCampaigns([rec], batch, T0);
    eq('a batch applies each receipt to its own head', outcomesOf(out), 'dsu');
    eq('the rank-1 `sent` is not applied to anything', out.applied, 2);
  }

  {
    // The same head, two receipts, in the wrong order, in one batch. Both are
    // rank ≥ 2, so both actually reach the fold.
    const rec = campaign('s');
    const out = SRV.foldReceiptsIntoCampaigns(
      [rec],
      [receipt(0, 'delivered'), receipt(0, 'undelivered', { errorCode: 30006, id: 'late-u' })],
      T0
    );
    eq('within one batch the stronger receipt still wins regardless of position', outcomesOf(out), 'd');
    eq('the weaker one is counted as ignored, not applied', out.ignored, 1);
    eq('and both are settled — neither comes back', out.settled.size, 2);
    eq('the loser leaves no stale reason behind', out.campaigns[0].results.undeliveredCodes, undefined);
  }

  {
    // A LATE `sent` AFTER `delivered` is the case the precedence rule was
    // written for, and it is answered TWICE — first at the door, then in the
    // fold. At the door is the one that matters: `sent` carries no information
    // the record does not already have (the runner wrote `s` at send time), so
    // it is refused before it costs a staged document, and roughly two thirds
    // of a blast's callback traffic disappears there.
    eq('`sent` ranks below the staging threshold', SRV.receiptRank('sent') < 2, true);
    eq('so does `queued`', SRV.receiptRank('queued') < 2, true);
    eq('and `accepted`, and `sending`', SRV.receiptRank('accepted') < 2 && SRV.receiptRank('sending') < 2, true);
    eq('while `delivered` and `undelivered` are above it',
       SRV.receiptRank('delivered') >= 2 && SRV.receiptRank('undelivered') >= 2, true);
    eq('an unknown status ranks 0 and is refused too', SRV.receiptRank('teleported'), 0);
    // (§7 proves the gate end-to-end: a `sent` callback after a `delivered`
    //  stages nothing, writes nothing, and leaves the record alone.)

    // And if one ever DID reach the fold — a hand-written row, a future edit
    // that stages more statuses — it still cannot walk the record backwards.
    const rec = campaign('s');
    const first = SRV.foldReceiptsIntoCampaigns([rec], [receipt(0, 'delivered')], T0);
    eq('fold 1 records the delivery', outcomesOf(first), 'd');
    const second = SRV.foldReceiptsIntoCampaigns(first.campaigns, [receipt(0, 'sent', { id: 'retry-2' })], T0 + 5000);
    eq('fold 2 with a retried `sent` writes nothing at all', second.campaigns, null);
    eq('it is held as an unrecognised row rather than applied to anything', second.unmatched, 1);
    // Held, not settled — the fold cannot tell a rank-1 row from a receipt
    // whose record has not caught up yet, so it ages out on the orphan TTL
    // like any other. That path is unreachable in production (nothing below
    // rank 2 is ever staged) and this is what it does if it is ever reached.
    const aged = SRV.foldReceiptsIntoCampaigns(first.campaigns, [receipt(0, 'sent', { id: 'retry-2' })], T0 + SRV.RECEIPT_ORPHAN_TTL_MS + 1);
    eq('and the queue still cannot grow without bound', aged.expired, 1);
  }

  {
    // A DUPLICATE — byte-for-byte the same receipt, twice.
    const rec = campaign('s');
    const first = SRV.foldReceiptsIntoCampaigns([rec], [receipt(0, 'delivered')], T0);
    const second = SRV.foldReceiptsIntoCampaigns(first.campaigns, [receipt(0, 'delivered')], T0 + 1000);
    eq('a duplicate delivered is idempotent — no second write', second.campaigns, null);
    eq('a duplicate delivered is ignored, not applied', second.ignored, 1);
  }

  {
    // THE FOLD MAY NOT MUTATE WHAT IT WAS GIVEN. runReceiptFold hands it
    // `raw.campaigns` straight off the snapshot and then asks the wipe guard
    // to compare `raw` against the patch. An in-place edit would leave the
    // guard comparing the new shape against the new shape — blind, on the one
    // write path that is supposed to be incapable of losing a row.
    const rec = campaign('sss');
    const before = JSON.stringify(rec);
    const input = [rec];
    const out = SRV.foldReceiptsIntoCampaigns(input, [
      receipt(0, 'delivered'),
      receipt(1, 'undelivered', { errorCode: 30005 })
    ], T0);
    eq('the fold produced a real change', outcomesOf(out), 'dus');
    eq('and the record it was handed is byte-for-byte what it was', JSON.stringify(rec), before);
    eq('the input array is not rewritten either', input[0], rec);
    ok('the patch is a different array from the input', out.campaigns !== input);
    ok('and the changed record is a different object', out.campaigns[0] !== rec);
  }

  {
    // Applying the SAME batch twice — the shape a Firestore transaction retry
    // takes if the fold's delete half were ever to be lost.
    const rec = campaign('ssss');
    const batch = [receipt(0, 'delivered'), receipt(1, 'undelivered', { errorCode: 30006 }),
                   receipt(2, 'delivered'), receipt(3, 'delivered')];
    const once = SRV.foldReceiptsIntoCampaigns([rec], batch, T0);
    const twice = SRV.foldReceiptsIntoCampaigns(once.campaigns, batch, T0 + 100);
    eq('the batch converges on the first pass', outcomesOf(once), 'dudd');
    eq('replaying the whole batch changes nothing', twice.campaigns, null);
  }

  {
    // Counts are RECOMPUTED, never incremented — otherwise a replay inflates
    // them and the blast appears to have reached more phones than it has.
    const rec = campaign('ssss');
    const out = SRV.foldReceiptsIntoCampaigns([rec], [receipt(0, 'delivered'), receipt(1, 'undelivered')], T0);
    const r = out.campaigns[0].results;
    eq('`sent` still means "Twilio accepted it" and does not decay', r.sent, 4);
    eq('delivered is counted separately', r.delivered, 1);
    eq('undelivered is counted separately', r.undelivered, 1);
    eq('and the two heads nobody has heard about are still `s`', r.outcomes, 'duss');
    eq('attempted is accepted + failed', r.attempted, 4);
    ok('a receipt stamp is written so the drill can say when it last heard anything',
       typeof r.receiptsAt === 'string' && r.receiptsAt.startsWith('2026-11-04'), r.receiptsAt);
  }

  // ═════════════════════════════════════════════════════════════════════════
  section('§4  A RECEIPT FOR A SID NOBODY KNOWS');
  // ═════════════════════════════════════════════════════════════════════════
  // Three different things wear this disguise and only one of them is a bug:
  //   1. an ORDINARY OPS TEXT — Sam texting a customer from Comms. Every one
  //      of those fires a delivered receipt through the same endpoint.
  //   2. a receipt that OVERTOOK ITS OWN RECORD — the runner checkpoints every
  //      ten sends, so a delivery can beat its sid onto disk by seconds.
  //   3. garbage.
  // The endpoint cannot tell them apart when it looks, so an unmatched receipt
  // is KEPT until it is too old to be case 2, then dropped so the queue stays
  // bounded. Dropping it immediately would lose real deliveries on every blast.

  {
    const rec = campaign('sss');
    const stranger = receipt(9999, 'delivered');
    const fresh = SRV.foldReceiptsIntoCampaigns([rec], [stranger], T0);
    eq('an unknown sid writes nothing', fresh.campaigns, null);
    eq('an unknown sid is counted as unmatched', fresh.unmatched, 1);
    eq('a FRESH unknown receipt is NOT settled — it stays staged for the record to catch up',
       fresh.settled.has(stranger.id), false);

    const later = SRV.foldReceiptsIntoCampaigns([rec], [stranger], T0 + SRV.RECEIPT_ORPHAN_TTL_MS + 1);
    eq('past the orphan TTL it is settled and dropped', later.settled.has(stranger.id), true);
    eq('and counted as expired rather than unmatched', later.expired, 1);

    const edge = SRV.foldReceiptsIntoCampaigns([rec], [stranger], T0 + SRV.RECEIPT_ORPHAN_TTL_MS);
    eq('exactly AT the TTL it is still held (the boundary is strictly greater-than)', edge.unmatched, 1);
  }

  {
    // Case 2, played out: the receipt arrives, is held, and lands the moment
    // the runner's checkpoint writes the sid.
    const early = campaign('ss', { sids: false });     // no strip written yet
    const held = SRV.foldReceiptsIntoCampaigns([early], [receipt(0, 'delivered')], T0);
    eq('a receipt that overtakes its own record is held, not lost', held.unmatched, 1);
    const arrived = campaign('ss');                    // the checkpoint landed
    const now = SRV.foldReceiptsIntoCampaigns([arrived], [receipt(0, 'delivered')], T0 + 8000);
    eq('and it applies as soon as the sid is on disk', outcomesOf(now), 'ds');
  }

  {
    const rec = campaign('s');
    const junk = [
      { id: 'no-body', sid: 'not-a-sid', body: '', rank: 3, atMs: T0 },
      { id: 'short', sid: 'SM123', body: SRV.sidBodyOf('SM123'), rank: 3, atMs: T0 },
      { id: 'nonhex', sid: 'SM' + 'z'.repeat(32), body: '', rank: 3, atMs: T0 },
      null,
      { rank: 3, atMs: T0 }                     // no id at all
    ];
    const out = SRV.foldReceiptsIntoCampaigns([rec], junk, T0);
    eq('malformed sids write nothing', out.campaigns, null);
    eq('malformed sids never crash the fold', out.unmatched, 3);
  }

  {
    // Case-insensitivity across the wire. The strip is written lowercase by
    // the client; matching lowercases the INCOMING id, never the stored one.
    const rec = campaign('s');
    const upper = receipt(sidOf(0).toUpperCase(), 'delivered');
    const out = SRV.foldReceiptsIntoCampaigns([rec], [upper], T0);
    eq('an uppercase message id still matches the lowercase strip', outcomesOf(out), 'd');
  }

  {
    // Two campaigns, one receipt. The strip is a routing table and it must
    // route to exactly one row.
    const a = campaign('ss', { id: 'cmp-a', base: 0 });
    const b = campaign('ss', { id: 'cmp-b', base: 50 });
    const out = SRV.foldReceiptsIntoCampaigns([a, b], [receipt(51, 'delivered')], T0);
    eq('the untouched campaign is untouched', outcomesOf(out, 0), 'ss');
    eq('the receipt lands on the right head of the right campaign', outcomesOf(out, 1), 'sd');
    ok('the untouched campaign is the SAME OBJECT, not a rewritten copy',
       out.campaigns[0] === a);
  }

  // ═════════════════════════════════════════════════════════════════════════
  section('§5  A RECEIPT AFTER RETENTION DROPPED THE ROSTER');
  // ═════════════════════════════════════════════════════════════════════════
  // A sid is not history. Its whole job is to route a receipt to a row, and
  // once receipts can no longer arrive it is a dead identifier costing 5.7 KB
  // of a 1 MiB ceiling. sweepCampaignSids drops it at 24 hours. A receipt that
  // shows up after that has nowhere to land — and must degrade to "still
  // waiting", which is exactly what the record said before today, rather than
  // to a crash or to a write on the wrong row.

  {
    const rec = campaign('ss');
    const swept = C.sweepCampaignSids([rec], T0 + (C.SID_RETENTION_HOURS + 1) * 3_600_000);
    eq('past retention the strip is gone', swept[0].results.sids, undefined);
    eq('but the outcome string is untouched', swept[0].results.outcomes, 'ss');
    eq('and so is the roster', swept[0].recipientRefs.length, 2);

    const out = SRV.foldReceiptsIntoCampaigns(swept, [receipt(0, 'delivered', { atMs: T0 })], T0 + 25 * 3_600_000);
    eq('a receipt for a swept campaign writes nothing', out.campaigns, null);
    eq('it is aged out rather than held forever', out.expired, 1);
    eq('the head stays `s` — still waiting, which is the honest answer', swept[0].results.outcomes[0], 's');
  }

  {
    const kept = campaign('ss');
    const live = C.sweepCampaignSids([kept], T0 + (C.SID_RETENTION_HOURS - 1) * 3_600_000);
    ok('inside retention the strip survives', typeof live[0].results.sids === 'string' && live[0].results.sids.length === 64);
    ok('and the record is the SAME OBJECT — an untouched record costs no allocation',
       live[0] === kept);

    const dropped = campaign('ss');
    const swept = C.sweepCampaignSids([dropped], T0 + (C.SID_RETENTION_HOURS + 1) * 3_600_000);
    ok('a swept record is a new object rather than an edit in place', swept[0] !== dropped);
    ok('so the record the sweep was handed still has its strip', typeof dropped.results.sids === 'string');
  }

  {
    // The cap is what makes the worst case PROVABLE rather than hoped for.
    const many = [];
    for (let i = 0; i < C.MAX_SID_CAMPAIGNS + 3; i++) {
      many.push(campaign('ss', { id: 'cmp-' + i, base: i * 10 }));
    }
    const swept = C.sweepCampaignSids(many, T0);
    const carrying = swept.filter(r => typeof r.results.sids === 'string' && r.results.sids).length;
    eq(`at most ${C.MAX_SID_CAMPAIGNS} records may carry a strip, however fresh they are`, carrying, C.MAX_SID_CAMPAIGNS);
    eq('the ones past the cap keep their outcomes', swept[swept.length - 1].results.outcomes, 'ss');
  }

  {
    // A record with no sentAt (a hand-edited row, a legacy record) must not
    // keep a strip forever on the strength of an unparseable date.
    const orphan = campaign('ss');
    delete orphan.sentAt;
    const swept = C.sweepCampaignSids([orphan], T0);
    eq('a record with no date loses its strip rather than keeping it forever', swept[0].results.sids, undefined);
  }

  // ═════════════════════════════════════════════════════════════════════════
  section('§6  THE BYTES, AND THE UNDELIVERED CODES');
  // ═════════════════════════════════════════════════════════════════════════

  {
    const bodies = [];
    for (let i = 0; i < HEADS; i++) bodies.push(sidOf(i));
    const packed = C.packSids(bodies, HEADS);
    eq(`a ${HEADS}-head strip is exactly ${HEADS} × 32 characters`, packed.length, HEADS * C.SID_BODY_LEN);
    eq('which is 5,792 bytes of a 1 MiB document — 0.55%', packed.length, 5792);
    eq('sidAt round-trips every slot', C.sidAt(packed, 180), bodyOf(180));
    eq('sidAt off the end is empty, not a crash', C.sidAt(packed, HEADS), '');
    eq('sidAt on a negative index is empty', C.sidAt(packed, -1), '');
  }

  {
    // The all-fill case: a DEMO run, or a run where every send was refused.
    // 5.7 KB of dashes is the one shape that buys nothing at full price.
    eq('a strip with nothing in it is not written at all', C.packSids(['', '', ''], 3), '');
    eq('one real sid among fill is written', C.packSids(['', sidOf(7), ''], 3).length, 96);
    eq('and the fill slots read back as empty', C.sidAt(C.packSids(['', sidOf(7), ''], 3), 0), '');
    eq('while the real one reads back', C.sidAt(C.packSids(['', sidOf(7), ''], 3), 1), bodyOf(7));
  }

  {
    // The honest steady-state cost, measured rather than asserted from the
    // comment: what one blast's record weighs with and without the strip.
    const withStrip = campaign('s'.repeat(HEADS));
    const withoutStrip = campaign('s'.repeat(HEADS), { sids: false });
    delete withoutStrip.results.sids;
    const cost = C.campaignRecordBytes(withStrip) - C.campaignRecordBytes(withoutStrip);
    say(`      measured: the sid strip costs ${cost} B on a ${HEADS}-head record`
        + ` (${(100 * cost / 1_048_576).toFixed(2)}% of 1 MiB)`);
    ok(`the strip costs ${cost} B on a ${HEADS}-head record — under 6 KB`, cost > 5700 && cost < 6000, String(cost));

    // THE BOUND IS PROVEN, NOT HOPED FOR — and it is proven from the two caps
    // that actually enforce it, so raising either one fails this line rather
    // than quietly spending another 100 KB of a document that dies at a cliff.
    const worst = C.MAX_SID_CAMPAIGNS * C.MAX_RECIPIENTS_PER_RUN * C.SID_BODY_LEN;
    eq('at most 6 records may carry a strip', C.MAX_SID_CAMPAIGNS, 6);
    eq('and a single run is capped at 500 heads', C.MAX_RECIPIENTS_PER_RUN, 500);
    eq('so the absolute worst case is 96,000 B', worst, 96_000);
    ok('which is 9.2% of a 1 MiB document, and only reachable by sending 3,000 texts in 24 hours',
       worst / 1_048_576 < 0.10, (100 * worst / 1_048_576).toFixed(1) + '%');

    // The alternative that was refused, priced here rather than asserted from
    // the comment: keeping a strip on all 40 retained records instead.
    const ifNeverSwept = C.MAX_CAMPAIGNS * HEADS * C.SID_BODY_LEN;
    ok('holding a strip on all 40 records would be 22% of the ceiling — the reason for the sweep',
       ifNeverSwept / 1_048_576 > 0.20, (100 * ifNeverSwept / 1_048_576).toFixed(1) + '%');
  }

  {
    // Error codes are the most actionable bytes a blast produces. 30006 is
    // "call them, that is a landline" and it is worth carrying.
    const rec = campaign('sss');
    const out = SRV.foldReceiptsIntoCampaigns([rec], [
      receipt(0, 'undelivered', { errorCode: 30006 }),
      receipt(1, 'undelivered', { errorCode: 30005 }),
      receipt(2, 'delivered')
    ], T0);
    const codes = out.campaigns[0].results.undeliveredCodes;
    eq('the landline code is kept against its slot', codes['0'], 30006);
    eq('the dead-number code is kept against its slot', codes['1'], 30005);
    eq('a delivered slot carries no code', codes['2'], undefined);

    // …and it is dropped the moment the slot upgrades, because carrying it
    // would send Sam to fix a number that works.
    const upgraded = SRV.foldReceiptsIntoCampaigns(out.campaigns, [receipt(0, 'delivered', { id: 'late-d' })], T0 + 2000);
    eq('an upgrade to delivered clears the stale reason', upgraded.campaigns[0].results.undeliveredCodes['0'], undefined);
    eq('and leaves the other slot alone', upgraded.campaigns[0].results.undeliveredCodes['1'], 30005);
  }

  {
    // A pathological run must not grow an unbounded map on the fat doc.
    const n = SRV.UNDELIVERED_CODE_CAP + 40;
    const rec = campaign('s'.repeat(n));
    const batch = [];
    for (let i = 0; i < n; i++) batch.push(receipt(i, 'undelivered', { errorCode: 30005 }));
    const out = SRV.foldReceiptsIntoCampaigns([rec], batch, T0);
    eq('every head is still marked undelivered', out.campaigns[0].results.outcomes, 'u'.repeat(n));
    eq(`the code map is capped at ${SRV.UNDELIVERED_CODE_CAP}`,
       Object.keys(out.campaigns[0].results.undeliveredCodes).length, SRV.UNDELIVERED_CODE_CAP);
  }

  {
    eq('30006 is a landline and the answer is to CALL', C.undeliveredReason(30006).action, 'call');
    eq('and it is dead for texting, forever', C.undeliveredReason(30006).dead, true);
    eq('30005 is a wrong number and the answer is to FIX the record', C.undeliveredReason(30005).action, 'fix');
    eq('30007 is a spam filter — worth one more try, not a dead number', C.undeliveredReason(30007).dead, false);
    eq('21610 is an opt-out and the answer is to leave it alone', C.undeliveredReason(21610).action, 'none');
    ok('an unknown code still says something an operator can act on',
       C.undeliveredReason(99999).why.length > 10 && C.undeliveredReason(99999).todo.length > 10);
    ok('a missing code does not produce "undefined" on screen',
       !/undefined/.test(C.undeliveredReason(undefined).why + C.undeliveredReason(undefined).todo));
  }

  // ═════════════════════════════════════════════════════════════════════════
  section('§7  END TO END THROUGH twilioStatus — and what it costs');
  // ═════════════════════════════════════════════════════════════════════════
  // The real hazard here is not the Twilio bill. cwc/data is a ~144 KB
  // document that fans out to EVERY listening device on every write and is
  // rated at one sustained write per second. A 181-person blast fires 181+
  // callbacks in about three minutes; a naive write-per-callback would starve
  // the write path the runner itself is using.
  //
  // THE FAKE FIRESTORE below is faithful about the four properties the fold
  // depends on and is not Firestore. See the header.

  function makeDb() {
    const docs = new Map();                 // "coll/id" → object
    const writes = [];                      // committed doc paths, in order
    let chain = Promise.resolve();
    let readAfterWrite = 0;
    const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

    function docRef(coll, id) {
      const p = coll + '/' + id;
      return {
        __doc: true, __coll: coll, __id: id, __path: p,
        async set(v, opts) { commit([{ op: 'set', path: p, v, opts }]); }
      };
    }
    function collRef(coll) {
      const q = (order, lim) => ({
        __query: true, __coll: coll, __order: order, __limit: lim,
        orderBy: (f) => q(f, lim),
        limit: (n) => q(order, n)
      });
      return { doc: (id) => docRef(coll, id), orderBy: (f) => q(f, 0), limit: (n) => q(null, n) };
    }
    function docGet(ref) {
      const raw = docs.get(ref.__path);
      return { exists: raw !== undefined, id: ref.__id, ref, data: () => clone(raw) };
    }
    function queryGet(q) {
      const rows = [];
      for (const [p, v] of docs) {
        if (!p.startsWith(q.__coll + '/')) continue;
        rows.push({ id: p.slice(q.__coll.length + 1), path: p, v });
      }
      if (q.__order) rows.sort((a, b) => (Number(a.v?.[q.__order]) || 0) - (Number(b.v?.[q.__order]) || 0));
      const cut = q.__limit ? rows.slice(0, q.__limit) : rows;
      const snap = cut.map(r => ({ id: r.id, ref: docRef(q.__coll, r.id), data: () => clone(r.v) }));
      return { empty: snap.length === 0, size: snap.length, docs: snap };
    }
    function commit(pending) {
      for (const w of pending) {
        if (w.op === 'delete') { docs.delete(w.path); }
        else if (w.opts && w.opts.merge && docs.has(w.path)) {
          docs.set(w.path, Object.assign({}, docs.get(w.path), clone(w.v)));
        } else {
          docs.set(w.path, clone(w.v));
        }
        writes.push(w.path);
      }
    }
    async function runTransaction(fn) {
      // A mutex, because the fold's correctness argument assumes its read and
      // its write are one atomic step. Real Firestore gets there by contention
      // detection and retry; serialising is the same guarantee, cheaper.
      const run = chain.then(async () => {
        const pending = [];
        let wrote = false;
        const tx = {
          get: async (t) => {
            // Firestore REFUSES a read after a write inside a transaction.
            // Counting them here catches the deploy-time failure that a
            // node harness would otherwise sail straight past.
            if (wrote) readAfterWrite++;
            return t.__query ? queryGet(t) : docGet(t);
          },
          set: (ref, v, opts) => { wrote = true; pending.push({ op: 'set', path: ref.__path, v, opts }); },
          delete: (ref) => { wrote = true; pending.push({ op: 'delete', path: ref.__path }); }
        };
        const out = await fn(tx);
        commit(pending);            // never reached if fn threw — the point
        return out;
      });
      chain = run.then(() => {}, () => {});
      return run;
    }
    return {
      collection: collRef,
      runTransaction,
      // test-side handles
      _docs: docs, _writes: writes,
      _readAfterWrite: () => readAfterWrite,
      _writesTo: (p) => writes.filter(w => w === p).length,
      _staged: (coll) => [...docs.keys()].filter(k => k.startsWith(coll + '/')).length,
      _data: () => docs.get('cwc/data')
    };
  }

  // The debounce is driven at 1/100th scale so the suite finishes in seconds.
  // The SHIPPED constants are asserted separately, immediately below, so a
  // change to them cannot hide behind this substitution.
  eq('shipped debounce interval is 6s', SRV.RECEIPT_FOLD_INTERVAL_MS, 6_000);
  eq('shipped wait is 7s — inside Twilio 15s callback timeout', SRV.RECEIPT_FOLD_WAIT_MS, 7_000);
  eq('shipped crash-guard lease is 45s', SRV.RECEIPT_FOLD_LEASE_MS, 45_000);
  ok('the wait exceeds the interval, or the last receipt of a blast could never land',
     SRV.RECEIPT_FOLD_WAIT_MS > SRV.RECEIPT_FOLD_INTERVAL_MS);
  ok('a fold drains 400 receipts, under the 500-write transaction ceiling',
     SRV.RECEIPT_FOLD_MAX === 400 && SRV.RECEIPT_FOLD_MAX + 1 < 500);

  const FAST_SRC = REGION
    .replace(/RECEIPT_FOLD_INTERVAL_MS(\s*)= 6_000/, 'RECEIPT_FOLD_INTERVAL_MS$1= 20')
    .replace(/RECEIPT_FOLD_WAIT_MS(\s*)= 7_000/, 'RECEIPT_FOLD_WAIT_MS$1= 30')
    .replace(/RECEIPT_FOLD_LEASE_MS(\s*)= 45_000/, 'RECEIPT_FOLD_LEASE_MS$1= 200');

  function scenario({ guard = REAL_GUARD, data = null } = {}) {
    const db = makeDb();
    const logger = makeLogger();
    const S = sandbox(FAST_SRC, { db, logger, guard });
    if (data) db._docs.set('cwc/data', JSON.parse(JSON.stringify(data)));
    return { db, logger, S };
  }

  {
    const probe = scenario();
    eq('the scaled sandbox really is scaled (the substitution matched)', probe.S.RECEIPT_FOLD_INTERVAL_MS, 20);
    eq('and so is the wait', probe.S.RECEIPT_FOLD_WAIT_MS, 30);
    eq('and the lease', probe.S.RECEIPT_FOLD_LEASE_MS, 200);
  }

  {
    // A WEBHOOK MAY NEVER MINT cwc/data. If the CRM document is absent,
    // something is badly wrong and a status callback is not the thing that
    // should be inventing the business.
    const { db, S } = scenario();
    await S.handleCampaignReceipt({ sid: sidOf(0), status: 'delivered', errorCode: 0, toE164: '+17055550110' });
    eq('no cwc/data is created by a receipt', db._docs.has('cwc/data'), false);
    eq('and the receipt is left staged rather than dropped', db._staged(S.CAMPAIGN_RECEIPTS_COLL), 1);
  }

  {
    // The happy path, all the way through, against the REAL wipe guard.
    const { db, S } = scenario({ data: { clients: [{ id: 1 }], leads: [], campaigns: [campaign('sss')] } });
    await S.handleCampaignReceipt({ sid: sidOf(0), status: 'delivered', errorCode: 0, toE164: '+17055550110' });
    await S.handleCampaignReceipt({ sid: sidOf(1), status: 'undelivered', errorCode: 30006, toE164: '+17055550111' });
    await S.handleCampaignReceipt({ sid: sidOf(2), status: 'queued', errorCode: 0, toE164: '+17055550112' });

    const out = db._data();
    eq('the record carries the real outcome of each head', out.campaigns[0].results.outcomes, 'dus');
    eq('the landline reason rode along', out.campaigns[0].results.undeliveredCodes['1'], 30006);
    eq('the real wipe guard passed the fold patch', db._writesTo('cwc/data') > 0, true);
    eq('the clients array the guard protects is untouched', out.clients.length, 1);
    eq('a rank-1 status was never even staged', db._staged(S.CAMPAIGN_RECEIPTS_COLL), 0);
    eq('no read followed a write inside any transaction', db._readAfterWrite(), 0);
  }

  {
    // AN ORDINARY OPS TEXT. Sam texts one customer from Comms; its delivered
    // receipt comes through this same endpoint. It must cost ZERO writes to
    // the fat document, or every text Sam sends fans 144 KB out to the crew.
    const { db, S } = scenario({ data: { campaigns: [campaign('ss')] } });
    await S.handleCampaignReceipt({ sid: sidOf(4242), status: 'delivered', errorCode: 0, toE164: '+17055559999' });
    eq('an ops text costs no write to cwc/data', db._writesTo('cwc/data'), 0);
    eq('and it is held briefly in case a campaign record is still catching up', db._staged(S.CAMPAIGN_RECEIPTS_COLL), 1);
  }

  {
    // Twilio retries the same callback. The staging layer must swallow it
    // before it can cost anything.
    const { db, S } = scenario({ data: { campaigns: [campaign('ss')] } });
    await S.handleCampaignReceipt({ sid: sidOf(0), status: 'delivered', errorCode: 0, toE164: '+17055550110' });
    const after = db._writesTo('cwc/data');
    await S.handleCampaignReceipt({ sid: sidOf(0), status: 'delivered', errorCode: 0, toE164: '+17055550110' });
    await S.handleCampaignReceipt({ sid: sidOf(0), status: 'sent', errorCode: 0, toE164: '+17055550110' });
    eq('a retried callback costs no further write', db._writesTo('cwc/data'), after);
    eq('and the record is unchanged', db._data().campaigns[0].results.outcomes, 'ds');
  }

  {
    // THE BLAST. 181 receipts arriving at once, which is what the endpoint
    // actually sees a couple of minutes after Sam presses send.
    const { db, S } = scenario({ data: { clients: [], leads: [], campaigns: [campaign('s'.repeat(HEADS))] } });
    const jobs = [];
    for (let i = 0; i < HEADS; i++) {
      const bad = i % 20 === 3;
      jobs.push(S.handleCampaignReceipt({
        sid: sidOf(i),
        status: bad ? 'undelivered' : 'delivered',
        errorCode: bad ? 30006 : 0,
        toE164: '+1705555' + String(1000 + i)
      }));
      // Twilio does not fire 181 callbacks in one tick; nor do we.
      if (i % 25 === 0) await new Promise(r => setTimeout(r, 5));
    }
    await Promise.all(jobs);

    // Drain whatever the last debounce window left staged. This is a real
    // assertion, not a fixup: the fold must empty the queue in a bounded
    // number of passes, and the tail behaviour it exercises is the same FIFO
    // recovery any later receipt would have triggered.
    let passes = 0;
    while (db._staged(S.CAMPAIGN_RECEIPTS_COLL) > 0 && passes < 5) {
      await S.runReceiptFold(Date.now());
      passes++;
    }
    eq('every staged receipt drains within a handful of folds', db._staged(S.CAMPAIGN_RECEIPTS_COLL), 0);

    const rec = db._data().campaigns[0];
    const counts = C.countOutcomes(rec.results.outcomes);
    const expectedBad = Array.from({ length: HEADS }, (_, i) => i).filter(i => i % 20 === 3).length;
    eq('every one of the 181 heads has a real answer', counts.sent, 0);
    eq('the numbers that reached a phone are counted', counts.delivered, HEADS - expectedBad);
    eq('the numbers that did not are counted separately', counts.undelivered, expectedBad);
    eq('and `sent` still reads as "Twilio accepted 181"', rec.results.sent, HEADS);
    eq('no read followed a write in any transaction', db._readAfterWrite(), 0);

    const dataWrites = db._writesTo('cwc/data');
    say(`      measured: ${HEADS} receipts → ${dataWrites} writes to cwc/data`
        + ` (~${dataWrites * 144} KB of fan-out, vs ~${HEADS * 144} KB unbatched)`);
    ok(`181 receipts cost ${dataWrites} writes to cwc/data, not 181`,
       dataWrites > 0 && dataWrites <= 25, String(dataWrites));
    ok('which is a fan-out of well under 4 MB rather than 26 MB',
       dataWrites * 144 < 4000, String(dataWrites * 144) + ' KB');
  }

  {
    // THE GUARD TRIPS. Nothing may be written, and — just as important —
    // nothing may be DELETED, or the receipts are gone before the next fold.
    const tripping = () => { const e = new Error('array loss'); e.code = 'wipe-guard'; throw e; };
    const { db, logger, S } = scenario({ guard: tripping, data: { campaigns: [campaign('ss')] } });
    await S.handleCampaignReceipt({ sid: sidOf(0), status: 'delivered', errorCode: 0, toE164: '+17055550110' });
    eq('cwc/data is untouched when the guard trips', db._writesTo('cwc/data'), 0);
    eq('the record still says what it said', db._data().campaigns[0].results.outcomes, 'ss');
    eq('and the receipt is STILL STAGED for the next fold — nothing is lost', db._staged(S.CAMPAIGN_RECEIPTS_COLL), 1);
    ok('the trip is logged loudly', logger.lines.error.some(l => /WIPE-GUARD TRIPPED/.test(l[0])));
  }

  {
    // Nothing in this path may break a callback. A non-2xx puts Twilio into a
    // retry loop, so every failure below the endpoint has to be swallowed.
    const broken = {
      collection: () => { throw new Error('firestore is down'); },
      runTransaction: async () => { throw new Error('firestore is down'); }
    };
    const logger = makeLogger();
    const S = sandbox(FAST_SRC, { db: broken, logger, guard: REAL_GUARD });
    let threw = null;
    try {
      await S.handleCampaignReceipt({ sid: sidOf(0), status: 'delivered', errorCode: 0, toE164: '+17055550110' });
    } catch (e) { threw = e; }
    eq('a dead Firestore never reaches the callback', threw, null);
    ok('it is logged instead', logger.lines.warn.some(l => /campaign receipt handling failed/.test(l[0])));
  }

  // ═════════════════════════════════════════════════════════════════════════
  section('§8  THE RUNNER AND THE SERVER SHARE ONE RECORD');
  // ═════════════════════════════════════════════════════════════════════════
  // Three writers now touch a campaign record: the runner's checkpoints (every
  // ten sends), the runner's final write, and the server's receipt fold. The
  // runner is the only one of the three that does not know about the other
  // two — it rebuilds `outcomes` from an in-memory array that has never heard
  // of a receipt. Without reconcileCampaignRecord, checkpoint #2 stamps every
  // confirmed delivery back down to `s` roughly every ten seconds for the
  // length of a blast.

  {
    const fromDisk = campaign('dud');                    // what receipts made of it
    const fromMemory = campaign('sss');                  // what the runner knows
    const merged = C.reconcileCampaignRecord(fromMemory, fromDisk);
    eq('a checkpoint never walks a delivery back to sent', merged.results.outcomes, 'dud');
    eq('and the counts are recomputed from the merged truth', merged.results.delivered, 2);
    eq('undelivered survives the checkpoint too', merged.results.undelivered, 1);
    eq('`sent` keeps meaning accepted', merged.results.sent, 3);
  }

  {
    // The runner learns something the server never can: a sid for a head that
    // had none at the last checkpoint.
    const disk = campaign('ss');
    const mem = campaign('ss');
    mem.results.sids = C.packSids([sidOf(0), ''], 2);     // only slot 0 known
    disk.results.sids = C.packSids(['', sidOf(1)], 2);    // only slot 1 known
    const merged = C.reconcileCampaignRecord(mem, disk);
    eq('the strips union rather than overwrite — slot 0', C.sidAt(merged.results.sids, 0), bodyOf(0));
    eq('the strips union rather than overwrite — slot 1', C.sidAt(merged.results.sids, 1), bodyOf(1));
  }

  {
    // A length mismatch is not the same roster. Merging index-by-index there
    // would credit one customer's delivery to another.
    const disk = campaign('ddd');
    const mem = campaign('ss');
    const merged = C.reconcileCampaignRecord(mem, disk);
    eq('a roster of a different length is never merged head-to-head', merged.results.outcomes, 'ss');
  }

  {
    const disk = campaign('us');
    disk.results.undeliveredCodes = { '0': 30006 };
    const mem = campaign('ss');
    const merged = C.reconcileCampaignRecord(mem, disk);
    eq('the server error code survives a runner checkpoint', merged.results.undeliveredCodes['0'], 30006);

    const later = campaign('ds');
    later.results.undeliveredCodes = { '0': 30006 };
    const cleaned = C.reconcileCampaignRecord(later, null);
    eq('a code on a slot that is no longer undelivered is dropped', cleaned.results.undeliveredCodes, undefined);
  }

  {
    const draft = { id: 'cmp-draft', results: null, recipientRefs: [] };
    eq('a draft with no results passes through untouched', C.reconcileCampaignRecord(draft, null), draft);
  }

  // ═════════════════════════════════════════════════════════════════════════
  section('§9  UNDELIVERED IS A LEAD, NOT A STATISTIC');
  // ═════════════════════════════════════════════════════════════════════════
  // A number that hard-fails is a customer Sam has LOST THE ABILITY TO CONTACT
  // and does not know it. Left as a count in a report it is discovered by
  // silence — six months of wondering why the Ferguson job never came back.

  store.clients = [
    { id: 100, name: 'Acme Plaza', phone: '705-555-0100', type: 'commercial' },
    { id: 101, name: 'Bob Hill', phone: '705-555-0101', type: 'recurring' },
    { id: 102, name: 'Cara Lane', phone: '705-555-0102', type: 'recurring' }
  ];
  store.leads = [];
  store.jobs = [];
  store.invoices = [];
  store.quotes = [];
  store.payments = [];
  store.commercialJobs = [];
  store.campaigns = [];

  {
    const rec = campaign('duf');
    rec.results.undeliveredCodes = { '1': 30006 };
    rec.results.failures = [{ name: 'Cara Lane', phone: '705-555-0102', error: 'Invalid To number' }];
    const un = C.campaignUnreachable(rec);
    eq('the delivered head is not on the list', un.rows.some(r => r.id === 100), false);
    eq('the undelivered head is', un.rows.some(r => r.id === 101), true);
    eq('and so is the one Twilio refused outright', un.rows.some(r => r.id === 102), true);
    eq('two of three heads could not be reached', un.count, 2);
    eq('both are numbers that will not work again until the record changes', un.dead, 2);
    ok('the headline says it in a sentence rather than a chart',
       /never reached a phone/.test(un.headline), un.headline);
    const bob = un.rows.find(r => r.id === 101);
    eq('the row carries the REASON, not just a red dot', bob.reason.why, C.undeliveredReason(30006).why);
    eq('and the next move', bob.reason.action, 'call');
    eq('the two failure kinds stay distinguishable', bob.state, 'undelivered');
    eq('the refused-at-send row reads as failed, not undelivered',
       un.rows.find(r => r.id === 102).state, 'failed');
  }

  {
    // The same question asked of the whole book. Two misses across two blasts
    // is not bad luck, it is a wrong number.
    const a = campaign('us', { id: 'cmp-oct', sentAt: T0 - 30 * 86_400_000 });
    a.results.undeliveredCodes = { '0': 30003 };
    const b = campaign('us', { id: 'cmp-nov', sentAt: T0 });
    b.results.undeliveredCodes = { '0': 30003 };
    const book = C.unreachableBook({ records: [a, b], days: 120, now: T0 + 1000 });
    eq('the same number failing twice collapses to one row', book.count, 1);
    eq('with the miss count on it', book.rows[0].misses, 2);
    eq('two misses makes it dead even though 30003 alone would not', book.dead, 1);
    ok('and the headline tells an operator what to do about it',
       /could not be texted/.test(book.headline), book.headline);

    const stale = C.unreachableBook({ records: [a], days: 5, now: T0 + 1000 });
    eq('a blast outside the window is not counted', stale.count, 0);

    const drafts = C.unreachableBook({ records: [{ ...b, status: 'draft' }], days: 120, now: T0 + 1000 });
    eq('a draft has no delivery history to read', drafts.count, 0);
  }

  {
    // A deleted client must not crash the panel or vanish silently.
    const rec = campaign('u', { base: 900 });
    rec.results.undeliveredCodes = { '0': 30005 };
    const un = C.campaignUnreachable(rec);
    eq('a head whose record is gone is still reported', un.count, 1);
    eq('and is named as gone rather than blank', un.rows[0].name, '(deleted client)');
    eq('and marked as not existing so nothing tries to open it', un.rows[0].exists, false);
  }

  {
    const clean = C.campaignUnreachable(campaign('ddd'));
    eq('a blast that reached everyone has no unreachable list', clean.count, 0);
    eq('and says nothing rather than saying zero', clean.headline, '');
    const nothing = C.campaignUnreachable(null);
    eq('a null campaign does not crash the panel', nothing.count, 0);
  }

  {
    eq('a `u` head is lost and not reached', C.outcomeMeta('u').lost && !C.outcomeMeta('u').reached, true);
    eq('a `d` head is reached and not lost', C.outcomeMeta('d').reached && !C.outcomeMeta('d').lost, true);
    eq('an `s` head is still awaiting an answer', C.outcomeMeta('s').awaiting, true);
    eq('a `d` head is not awaiting anything', C.outcomeMeta('d').awaiting, false);
    eq('an `f` head is lost — our side refused it', C.outcomeMeta('f').lost, true);
    eq('an `o` head was never attempted', C.outcomeMeta('o').attempted, false);
    eq('an unknown character does not claim to be anything', C.outcomeMeta('?').key, 'unknown');
    const counts = C.countOutcomes('.ofsud');
    eq('countOutcomes tallies the whole alphabet', counts.pending + counts.skipped + counts.failed + counts.sent + counts.undelivered + counts.delivered, 6);
    eq('accepted is s + u + d', counts.accepted, 3);
    eq('lost is f + u', counts.lost, 2);
  }

  // ═════════════════════════════════════════════════════════════════════════
  section('§10  THE COVENANT — nothing in this loop can send anything');
  // ═════════════════════════════════════════════════════════════════════════
  // Sam has said it directly and repeatedly, and it is a selling point: nothing
  // reaches a customer without a human pressing send. The delivery loop is the
  // first thing in this file with a TIMER in it, so the timer is the thing to
  // pin. It waits; it does not fire.

  ok('the delivery region contains no scheduler', !/onSchedule|pubsub|CloudScheduler/.test(REGION));
  ok('and no repeating timer', !/setInterval/.test(REGION));
  ok('and never calls Twilio', !/messages\.create|twilioClient|client\.messages/.test(REGION));
  ok('its only timer is the bounded lease wait',
     (REGION.match(/setTimeout/g) || []).length === 1 && /receiptSleep/.test(REGION));
  ok('and that wait is clamped to RECEIPT_FOLD_WAIT_MS',
     /Math\.min\([\s\S]{0,80}RECEIPT_FOLD_WAIT_MS\)/.test(REGION));
  ok('the sid sweep is not a timer either — it rides an existing write',
     !/setInterval|setTimeout/.test(CAMPAIGNS_SRC.slice(
       CAMPAIGNS_SRC.indexOf('export function sweepCampaignSids'),
       CAMPAIGNS_SRC.indexOf('export function reconcileCampaignRecord'))));

  // And the thing the whole delivery loop exists to make true, said once, as
  // an assertion: a record whose heads are all `s` is NOT a record that
  // reached 181 phones, and nothing in this codebase may report it as one.
  {
    const justAccepted = C.countOutcomes('s'.repeat(HEADS));
    eq('181 accepted is 181 awaiting', justAccepted.awaiting, HEADS);
    eq('and ZERO reached', justAccepted.delivered, 0);
    const afterReceipts = C.countOutcomes('d'.repeat(HEADS - 6) + 'u'.repeat(6));
    eq('only receipts turn that into an arrival count', afterReceipts.delivered, HEADS - 6);
    eq('and they are what find the six numbers Sam can no longer reach', afterReceipts.lost, 6);
  }

  // ══════════════════════════════════════════════════════════════════════════
  section('§11  THE STAMP — a booking made from a campaign is not a guess');
  // ══════════════════════════════════════════════════════════════════════════
  // `job.campaignId` is the difference between an attribution and a guess:
  // stamped, the job belongs to exactly one blast and no other campaign may
  // claim it; unstamped, every later blast to an overlapping audience infers
  // it, and two drills report the same revenue. The slot existed on
  // quickScheduleJob for a whole wave and NO UI EVER PASSED ONE — so every
  // booking made from inside a campaign landed unstamped, i.e. as a guess
  // about itself. This section pins the wire, end to end, by reading the
  // shipped sources rather than a fixture of them.

  {
    const QSM_SRC = fs.readFileSync(path.join(V2_ROOT, 'src', 'lib', 'QuickScheduleModal.svelte'), 'utf8');
    const DRILL_SRC = fs.readFileSync(path.join(V2_ROOT, 'src', 'lib', 'CampaignDrill.svelte'), 'utf8');
    const STORE = fs.readFileSync(path.join(V2_ROOT, 'src', 'lib', 'store.svelte.js'), 'utf8');

    ok('quickScheduleJob still takes a campaignId', /campaignId/.test(
      STORE.slice(STORE.indexOf('export async function quickScheduleJob'),
                  STORE.indexOf('export async function quickScheduleJob') + 4000)));
    ok('QuickScheduleModal declares a campaignId prop', /campaignId\s*=\s*null/.test(QSM_SRC));
    // Not "the file mentions campaignId somewhere" — that is true of a prop
    // declared and then dropped on the floor, which is the exact bug this
    // section exists to catch. The name has to be INSIDE the call payload.
    const qsCall = QSM_SRC.slice(QSM_SRC.indexOf('quickScheduleJob('));
    ok('and hands it to quickScheduleJob in the call payload',
       qsCall.length > 0 && /campaignId/.test(qsCall.slice(0, qsCall.indexOf('});') + 3)));
    ok('CampaignDrill mounts the modal WITH the campaign id',
       /campaignId=\{campaign\?\.id/.test(DRILL_SRC));
    ok('and no longer walks the jobs itself by clock',
       !/created after the blast matter/.test(DRILL_SRC) &&
       !/_createdAt \|\| j\.createdAt \|\| 0\)\.getTime\(\) <= sentAtMs/.test(DRILL_SRC));
    ok('it asks campaigns.svelte.js for the split instead',
       /campaignJobsByClient\(campaign\)/.test(DRILL_SRC) &&
       /campaignBookingSplit\(campaign\)/.test(DRILL_SRC));
  }

  // The collected half. A blast that books eleven jobs and collects on four
  // is a different campaign from one that collects on eleven, and until this
  // there was no surface in the app that could tell them apart.
  {
    const cmp = {
      id: 'cmp-stamp',
      sentAt: '2026-02-01T15:00:00.000Z',
      recipientRefs: [{ id: 11 }, { id: 12 }]
    };
    const jobs = [
      { id: 901, clientId: 11, total: 400, campaignId: 'cmp-stamp', _createdAt: '2026-02-02T10:00:00.000Z' },
      { id: 902, clientId: 12, total: 300, _createdAt: '2026-02-03T10:00:00.000Z' }
    ];
    const invoices = [
      { id: 5001, jobId: 901, total: 400, payStatus: 'paid' },
      { id: 5002, jobId: 902, total: 300, payStatus: 'unpaid' }
    ];
    // The expectation comes from the shipped invoiceDue, not a literal: a
    // paid invoice is worth its DUE (line total plus whatever tax the price
    // book charges), and hardcoding 400 here would pin the tax rate into a
    // delivery test that has no opinion about tax.
    const F = await server.ssrLoadModule('/src/lib/format.js');
    const split = C.campaignBookingSplit(cmp, { jobs, invoices });
    eq('the stamped booking is RECORDED', split.recorded, 1);
    eq('the unstamped one is a GUESS, and stays labelled as one', split.inferred, 1);
    eq('booked is still both of them', split.recordedTotal + split.inferredTotal, 700);
    eq('collected is only the invoice that was actually paid',
       split.collected, Math.round(F.invoiceDue(invoices[0]) * 100) / 100);
    ok('and it is NOT the whole booked figure',
       split.collected < split.recordedTotal + split.inferredTotal);
    eq('and every booked job carries its invoice', split.invoiceRows.length, 2);
    ok('including the one that has not been paid yet',
       split.invoiceRows.some(r => r.jobId === 902 && r.invId === 5002 && r.paid === false));
  }

  // ══════════════════════════════════════════════════════════════════════════
  section('§12  ONE ROW ABOUT ONE CAMPAIGN — two lists, one ladder');
  // ══════════════════════════════════════════════════════════════════════════
  // The composer's History tab and the /campaigns route show the same four
  // states. An interrupted run is NOT a send — it is the one state whose
  // meaning a second copy of the ladder would quietly lose.

  {
    const facts = (c) => C.campaignRowFacts(c);
    eq('a draft is a draft', facts({ status: 'draft', name: 'x' }).status, 'draft');
    eq('a run that never finished is interrupted, not sent',
       facts({ status: 'sending', results: { attempted: 40, total: 181 } }).status, 'sending');
    eq('a finished run with failures says so',
       facts({ status: 'sent', results: { sent: 175, failed: 6 } }).status, 'partial');
    eq('and a clean one is simply sent',
       facts({ status: 'sent', results: { sent: 181, failed: 0 } }).status, 'sent');
    eq('the head count survives the ladder',
       facts({ status: 'sent', results: { sent: 181 } }).sent, 181);
    ok('a record with no name still renders a name',
       facts({ status: 'draft' }).name.length > 0);
    eq('a record with no date renders no date', facts({ status: 'draft' }).when, '');
    ok('a bad date renders no date, not "Invalid Date"',
       facts({ status: 'sent', sentAt: 'not-a-date' }).when === '');

    const ROUTE = fs.readFileSync(path.join(V2_ROOT, 'src', 'routes', 'Campaigns.svelte'), 'utf8');
    const COMPOSER = fs.readFileSync(path.join(V2_ROOT, 'src', 'lib', 'CampaignComposer.svelte'), 'utf8');
    ok('both lists call the one function', /campaignRowFacts/.test(ROUTE) && /campaignRowFacts/.test(COMPOSER));
    ok('and neither keeps a local date formatter', !/function fmtWhen/.test(COMPOSER) && !/function fmtWhen/.test(ROUTE));
    // THE COVENANT, on the new surface. A list of past blasts with a Send
    // button on it is exactly the screen that makes a mis-tap unrecoverable.
    ok('the campaigns route cannot send anything',
       !/runCampaign|sendSMS|twilioSend/.test(ROUTE));
    ok('and schedules nothing', !/setInterval|onSchedule|cron/.test(ROUTE));
  }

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
