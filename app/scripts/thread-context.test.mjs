// ═══════════════════════════════════════════════════════════════════════════
// THREAD CONTEXT — what the conversation knows about the person it is with
// ═══════════════════════════════════════════════════════════════════════════
//
// WHY THIS FILE EXISTS
// ────────────────────
// Two facts were on disk, correct, paid for, and unreadable from the one
// screen where an operator makes decisions.
//
//   CONSENT. When a customer texts STOP the server stamps it in three places
//   (functions/index.js): the CRM row, the THREAD DOCUMENT, and an append-only
//   consentEvents ledger. The comment above the thread write reads, verbatim,
//   "Make it VISIBLE, not just recorded. The thread doc is what the operator
//   has open when they type." The client never read the field. Worse, the
//   server has an explicit DEGRADE PATH where the thread is flagged and the
//   CRM row is not — it texts the owner "thread flagged; CRM row NOT flagged -
//   check the app", and there was no app screen able to show him what to
//   check. Worst case, and the common one for a blast to a cold list: an
//   UNMATCHED number replies STOP, there is no client or lead row, the rail's
//   consent toggle renders only inside a client/lead branch, and so the
//   operator saw nothing at all over a live composer.
//
//   CAMPAIGN. A campaign send goes down the same sendSMS as a personal text,
//   so in the thread a message sent to 229 people looked exactly like one Sam
//   typed. And A REPLY THAT ARRIVES AFTER A BLAST IS A RESULT: if the thread
//   cannot say "this came 20 minutes after the Fall blast, which was
//   delivered", nobody can ever answer whether a campaign made money.
//
// THE REAL RUN THIS IS DESIGNED AGAINST
// ─────────────────────────────────────
// 229 texts. 185 delivered, 18 undelivered, 18 failed, 8 unconfirmed. Credit
// ran out mid-run. Two people pressed retry and it double-sent. Replies came
// back for hours to a phone that was switched off. Several customers replied
// STOP. Every fixture below is shaped like a row out of that run.
//
// WHAT IT ACTUALLY DOES
// ─────────────────────
//   PURE     — the <script module> block of ConversationPane.svelte
//              (phoneKey10 / stampMs / consentOf / consentSentence /
//              campaignsForPhone / bodyFitsTemplate / attributeThread /
//              gapLabel) exercised directly. No vite render, no DOM.
//              Includes a TWIN-RULE check: the phone-key rule is duplicated
//              from campaigns.svelte.js (module-private there, and that file
//              belongs to another wave), so this reads that file off disk and
//              fails if the two ever drift — the same instrument
//              campaign-delivery.test.mjs points at the outcome ladder.
//
//   WIRING   — both component sources read as text, asserted to actually CALL
//              those helpers, to REFUSE the send, and to have removed the
//              duplicate consent control rather than adding a second one.
//
//   RENDER   — the REAL ConversationPane and the REAL ContextRail, server-
//              rendered through the app's own module graph with the firebase
//              SDK stubbed out, against a hand-built blast + STOP + reply.
//              This is the pass that answers the questions the scope was
//              opened for:
//                 · does a STOP'd UNMATCHED thread say so anywhere?
//                 · is the composer's send control actually disabled?
//                 · does the reply name the blast that caused it?
//
// WHAT IT CANNOT SEE — say it out loud, do not let it rot into a claim
// ────────────────────────────────────────────────────────────────────
//   · No browser. `render()` is a server render: `$effect` never runs and no
//     click ever happens. That doSend() refuses is proven by reading the
//     guard (WIRING) and by the disabled attribute reaching the DOM (RENDER);
//     the actual refusal on a real tap is UNVERIFIED-IN-BROWSER.
//   · No CSS. A block that renders correct markup and is invisible for a
//     styling reason passes here.
//   · No phone. Server render, no viewport, no safe-area insets, no keyboard.
//   · No Twilio. Whether a real 21610 is avoided is not testable here.
//
// USAGE
// ─────
//   node scripts/thread-context.test.mjs          from v2/
//   node v2/scripts/thread-context.test.mjs       from the repo root
//   ... --dump      print the rendered markup
//   ... --stack     print full stack traces on a render crash
// ═══════════════════════════════════════════════════════════════════════════

import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.resolve(HERE, '..');
const PANE = path.join(V2_ROOT, 'src', 'lib', 'comms', 'ConversationPane.svelte');
const RAIL = path.join(V2_ROOT, 'src', 'lib', 'comms', 'ContextRail.svelte');
const CAMPAIGNS = path.join(V2_ROOT, 'src', 'lib', 'campaigns.svelte.js');
const CHIP = path.join(V2_ROOT, 'src', 'lib', 'OptOutChip.svelte');

const ARGV = process.argv.slice(2);
const DUMP = ARGV.includes('--dump');
const STACK = ARGV.includes('--stack');

// ─── assertion plumbing ─────────────────────────────────────────────────────
let passed = 0;
const failures = [];
let group = '';

const section = (s) => { group = s; console.log(`\n── ${s} ${'─'.repeat(Math.max(0, 68 - s.length))}`); };

function ok(cond, what, detail = '') {
  if (cond) { passed++; return true; }
  failures.push(`[${group}] ${what}${detail ? `\n      ${detail}` : ''}`);
  console.log(`  ✗ ${what}${detail ? `\n      ${detail}` : ''}`);
  return false;
}
function eq(actual, expected, what) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  return ok(a === e, what, a === e ? '' : `expected ${e}\n      got      ${a}`);
}
function throwsNot(fn, what) {
  try { fn(); return ok(true, what); }
  catch (e) { return ok(false, what, `threw: ${e.message}`); }
}

// ─── fixtures ───────────────────────────────────────────────────────────────
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// A Firestore Timestamp as the SDK hands it to the client — the shape the
// thread's consent stamps actually arrive in, which is not an ISO string.
const tstamp = (ms) => ({
  toMillis: () => ms,
  toDate: () => new Date(ms),
  seconds: Math.floor(ms / 1000),
  nanoseconds: (ms % 1000) * 1e6
});

const hex = (seed) => (seed.repeat(32)).slice(0, 32);
const SID_A = hex('a1b2c3d4');
const SID_B = hex('9f8e7d6c');
const SID_C = hex('00112233');
const packed3 = SID_A + SID_B + SID_C;

const FALL_BODY = 'Hi {first}, we have fall window cleaning spots left this month — reply YES and I will book you in. Reply STOP to opt out.';
const rendered = (first) => FALL_BODY.replace('{first}', first);

// ═══════════════════════════════════════════════════════════════════════════
// PASS 1 — PURE
// ═══════════════════════════════════════════════════════════════════════════
function purePass(mod) {
  const {
    phoneKey10, stampMs, consentOf, consentSentence,
    campaignsForPhone, bodyFitsTemplate, attributeThread, gapLabel,
    SEND_WINDOW_MS, REPLY_WINDOW_MS
  } = mod;

  section('PURE · the module block is exported at all');
  for (const [n, f] of Object.entries({
    phoneKey10, stampMs, consentOf, consentSentence,
    campaignsForPhone, bodyFitsTemplate, attributeThread, gapLabel
  })) {
    ok(typeof f === 'function', `${n} is exported from <script module>`);
  }
  if (typeof consentOf !== 'function') return;
  ok(Number.isFinite(SEND_WINDOW_MS) && SEND_WINDOW_MS > 0, 'SEND_WINDOW_MS is a real window');
  ok(Number.isFinite(REPLY_WINDOW_MS) && REPLY_WINDOW_MS > SEND_WINDOW_MS,
     'a reply window is longer than a send window');

  // ── phoneKey10 ────────────────────────────────────────────────────────────
  section('PURE · phoneKey10 — a STOP is about the NUMBER, not the card');
  eq(phoneKey10('+17055551212'), '7055551212', 'E.164 → last ten');
  eq(phoneKey10('705-555-1212'), '7055551212', 'dashes → last ten');
  eq(phoneKey10('(705) 555 1212'), '7055551212', 'brackets and spaces → last ten');
  eq(phoneKey10('17055551212'), '7055551212', '11 digits leading 1 → last ten');
  eq(phoneKey10('7055551212'), '7055551212', 'bare ten digits pass through');
  eq(phoneKey10('+447700900123'), '7700900123', 'an explicit international number still keys');
  eq(phoneKey10(''), '', 'empty → unusable');
  eq(phoneKey10(null), '', 'null → unusable, never a crash');
  eq(phoneKey10(undefined), '', 'undefined → unusable');
  eq(phoneKey10('555'), '', 'a fragment is NOT a key — it must never collide with a customer');
  eq(phoneKey10('27055551212'), '', '11 digits NOT leading 1 is refused, not silently truncated');
  eq(phoneKey10('n/a'), '', 'junk text → unusable');
  eq(phoneKey10(7055551212), '7055551212', 'a number-typed phone still keys');
  // The two cards sharing one phone — the reason the rule is phone-first.
  ok(phoneKey10('705-555-1212') === phoneKey10('+1 (705) 555-1212'),
     'two spellings of one number produce ONE key');

  section('PURE · TWIN RULE — phoneKey10 has not drifted from campaigns.svelte.js');
  // campaigns.svelte.js owns the canonical rule and is module-private about
  // it, in a file this wave may not edit. This is the tie that keeps the copy
  // honest. It proves the two SHAPES agree, not that the code is identical —
  // say so rather than overclaiming.
  const campSrc = fs.readFileSync(CAMPAIGNS, 'utf8');
  const paneSrc = fs.readFileSync(PANE, 'utf8');
  ok(/function phoneKey\(raw\)[\s\S]{0,240}slice\(-10\)/.test(campSrc),
     'campaigns.svelte.js still keys on the last ten digits');
  ok(/export function phoneKey10[\s\S]{0,420}slice\(-10\)/.test(paneSrc),
     '...and so does phoneKey10');
  ok(/d\.length === 11 && d\.startsWith\("1"\)|d\.length === 11 && d\.startsWith\('1'\)/.test(campSrc),
     'campaigns.svelte.js treats an 11-digit leading 1 as North American');
  ok(/d\.length === 11 && d\.startsWith\('1'\)/.test(paneSrc), '...and so does phoneKey10');
  ok(/thread-context\.test\.mjs/.test(paneSrc),
     'the duplication is DOCUMENTED as measured, and names this file');

  // ── stampMs ───────────────────────────────────────────────────────────────
  section('PURE · stampMs — every timestamp shape this app has ever held');
  const NOW = Date.UTC(2026, 7, 21, 15, 0, 0);
  eq(stampMs(NOW), NOW, 'an epoch number passes through');
  eq(stampMs(new Date(NOW).toISOString()), NOW, 'an ISO string (every campaign record)');
  eq(stampMs(new Date(NOW)), NOW, 'a Date');
  eq(stampMs(tstamp(NOW)), NOW, 'a Firestore Timestamp (the thread consent stamps)');
  eq(stampMs({ seconds: Math.floor(NOW / 1000), nanoseconds: 0 }), Math.floor(NOW / 1000) * 1000,
     'a raw {seconds,nanoseconds} — what a Timestamp looks like after JSON');
  eq(stampMs(null), 0, 'null → 0');
  eq(stampMs(undefined), 0, 'undefined → 0');
  eq(stampMs(''), 0, 'empty string → 0');
  eq(stampMs('not a date'), 0, 'junk text → 0, NEVER NaN');
  eq(stampMs(NaN), 0, 'NaN → 0');
  eq(stampMs({}), 0, 'a bare object → 0');
  eq(stampMs({ toMillis: () => { throw new Error('boom'); } }), 0,
     'a Timestamp whose accessor throws is a MISSING date, not a crash');
  ok(!Number.isNaN(stampMs('2026-13-45')), 'an impossible date never yields NaN');

  // ── consentOf ─────────────────────────────────────────────────────────────
  section('PURE · consentOf — the fact the app knew and never said');
  const stopMs = NOW - 4 * DAY;
  const stoppedThread = {
    id: 'th_1', phone: '+17055551212',
    smsOptOut: true, smsConsentKeyword: 'stop',
    smsConsentAt: tstamp(stopMs), smsConsentSource: 'inbound-sms',
    smsOptOutAt: tstamp(stopMs)
  };
  const clean = consentOf({ id: 'th_0', phone: '+17055551212' }, null);
  eq(clean.blocked, false, 'a thread with no consent stamp is not blocked');
  eq(clean.degraded, '', '...and reports no disagreement');
  eq(clean.unreachable, null, '...and no carrier verdict');

  // THE CASE THE RAIL COULD NOT RENDER: no client, no lead, just a thread.
  const cold = consentOf(stoppedThread, null);
  eq(cold.blocked, true, 'AN UNMATCHED NUMBER THAT REPLIED STOP IS BLOCKED');
  eq(cold.keyword, 'STOP', '...and the word they used is carried, upper-cased');
  eq(cold.at, stopMs, '...and when they said it');
  eq(cold.source, 'inbound-sms', '...and that they said it themselves');
  eq(cold.degraded, '', '...with nothing to disagree with, because there is no record');

  const optedClient = { id: 41, name: 'Marla Quinn', phone: '+17055551212', smsOptOut: true };
  const agreeing = consentOf(stoppedThread, optedClient);
  eq(agreeing.blocked, true, 'thread and record agreeing → blocked');
  eq(agreeing.degraded, '', '...and no disagreement reported');

  // THE DEGRADE PATH. functions/index.js flags the thread, cannot flag the fat
  // doc, and texts the owner "check the app".
  const liveClient = { id: 41, name: 'Marla Quinn', phone: '+17055551212' };
  const degraded = consentOf(stoppedThread, liveClient);
  eq(degraded.blocked, true, 'thread flagged + record NOT flagged → still blocked');
  eq(degraded.degraded, 'crm', '...and the CRM row is named as the one out of step');

  // The reverse: they sent START, the row still says stop.
  const resumedThread = { id: 'th_1', smsOptOut: false, smsConsentKeyword: 'start', smsConsentAt: tstamp(NOW) };
  const resumed = consentOf(resumedThread, optedClient);
  eq(resumed.blocked, true, 'record still opted out → still blocked (the safe direction)');
  eq(resumed.degraded, 'thread', '...and the disagreement points the other way');

  // Record-only: set by hand in the rail, or by a Twilio 21610 mid-blast.
  const byHand = consentOf({ id: 'th_2' }, optedClient);
  eq(byHand.blocked, true, 'a record-only opt-out blocks');
  eq(byHand.source, 'crm', '...and says it came off the record, not from them');
  eq(byHand.degraded, '', '...and a thread with no stamp at all is not a disagreement');

  section('PURE · consentOf — the carrier verdict is a different question');
  const deadNumber = {
    id: 42, phone: '+17055550000',
    smsUnreachable: true, smsUnreachableAt: new Date(NOW - DAY).toISOString(),
    smsUnreachableCode: 30006, smsUnreachableWhy: 'Landline or unreachable carrier'
  };
  const un = consentOf({ id: 'th_3' }, deadNumber);
  eq(un.blocked, false, 'an unreachable number has NOT opted out — it is a different fact');
  ok(!!un.unreachable, '...but the carrier verdict is carried');
  eq(un.unreachable.code, 30006, '...with the code');
  eq(un.unreachable.why, 'Landline or unreachable carrier', '...and the reason in words');

  section('PURE · consentOf — it never throws on a shape from the wild');
  throwsNot(() => consentOf(null, null), 'null thread and null record');
  throwsNot(() => consentOf(undefined, undefined), 'undefined both');
  throwsNot(() => consentOf({ smsOptOut: 'true' }, null), 'a STRING "true" opt-out');
  eq(consentOf({ smsOptOut: 'true' }, null).blocked, false,
     'a string "true" is NOT a true — only the boolean the server writes blocks');
  eq(consentOf({ smsOptOut: 1 }, null).blocked, false, 'a 1 is not a true');
  eq(consentOf({ smsConsentKeyword: 12345 }, null).keyword, '', 'a non-string keyword is dropped');
  ok(consentOf({ smsOptOut: true, smsConsentKeyword: 'x'.repeat(200) }, null).keyword.length <= 16,
     'a hostile-length keyword is clamped before it reaches the header');

  section('PURE · consentSentence — a reason, never a Twilio code');
  const s = consentSentence(cold);
  ok(s.includes('STOP'), 'it names the word they sent');
  ok(/blocked/i.test(s), 'it says texts are blocked');
  ok(/note/i.test(s) && /call/i.test(s), 'and it says what STILL works — notes and calls');
  ok(!/21610|error|failed/i.test(s), 'no error code, no "failed" — this is a state, not a fault');
  eq(consentSentence(clean), '', 'an un-blocked thread gets no sentence at all');
  eq(consentSentence(null), '', 'null → no sentence, no crash');
  ok(consentSentence(byHand).startsWith('Marked opted out'),
     'a record-only opt-out does not claim the customer said anything');

  // ── campaignsForPhone ─────────────────────────────────────────────────────
  section('PURE · campaignsForPhone — the edge that only ran one way');
  const sentMs = NOW - 5 * DAY;
  const olderMs = NOW - 40 * DAY;
  const CLIENTS = [
    { id: 41, name: 'Marla Quinn', phone: '+17055551212' },
    { id: 44, name: 'Second card, same phone', phone: '705 555 1212' },
    { id: 99, name: 'Someone else', phone: '+17055559999' }
  ];
  const LEADS = [{ id: 41, name: 'A LEAD whose id collides with a client', phone: '+17055557777' }];
  const CAMPAIGNS_FIXTURE = [
    {
      id: 'cmp_fall', name: 'Fall blast', body: FALL_BODY, status: 'sent',
      sentAt: new Date(sentMs).toISOString(),
      recipientRefs: [{ id: 99 }, { id: 41 }, { id: 41, kind: 'lead' }],
      results: { total: 3, outcomes: 'ddu', sids: packed3 }
    },
    {
      id: 'cmp_spring', name: 'Spring blast', body: 'Old body', status: 'sent',
      sentAt: new Date(olderMs).toISOString(),
      recipientRefs: [{ id: 41 }],
      results: { total: 1, outcomes: 'u' }
    },
    {
      id: 'cmp_draft', name: 'Never sent', body: FALL_BODY, status: 'draft',
      recipientRefs: [{ id: 41 }], results: { total: 1, outcomes: '.' }
    }
  ];
  const sidAt = (packed, i) => (typeof packed === 'string' ? packed.slice(i * 32, (i + 1) * 32) : '');
  const forMarla = campaignsForPhone({
    campaigns: CAMPAIGNS_FIXTURE, clients: CLIENTS, leads: LEADS,
    phone: '+17055551212', kind: 'client', id: 41, sidAt
  });
  eq(forMarla.length, 2, 'two sent campaigns reached this number; the DRAFT is not one of them');
  eq(forMarla[0].id, 'cmp_fall', 'newest first');
  eq(forMarla[1].id, 'cmp_spring', '...then the older one');
  eq(forMarla[0].index, 1, 'the roster slot is found by phone, not by position luck');
  eq(forMarla[0].outcome, 'd', "...and the outcome read is THAT slot's, not slot 0's");
  eq(forMarla[0].sid, SID_B, '...and so is the Twilio message id');
  eq(forMarla[0].name, 'Fall blast', 'the campaign is named');
  eq(forMarla[0].total, 3, 'and how many it went to');
  eq(forMarla[1].outcome, 'u', 'the older blast never arrived, and says so');

  section('PURE · campaignsForPhone — the id is a FALLBACK, never a shortcut');
  // Client ids and lead ids are separate sequences. Matching a lead's id
  // against a client roster attaches a stranger's blast to this thread.
  const forLead41 = campaignsForPhone({
    campaigns: CAMPAIGNS_FIXTURE, clients: CLIENTS, leads: LEADS,
    phone: '+17055557777', kind: 'lead', id: 41, sidAt
  });
  eq(forLead41.length, 1, 'the LEAD with id 41 matches only the campaign that carried a lead ref');
  eq(forLead41[0].index, 2, '...at the lead slot');
  eq(forLead41[0].outcome, 'u', "...and reads the lead's own outcome");
  // Two client cards, one phone: both must resolve.
  const forSecondCard = campaignsForPhone({
    campaigns: CAMPAIGNS_FIXTURE, clients: CLIENTS, leads: LEADS,
    phone: '705-555-1212', kind: 'client', id: 44, sidAt
  });
  eq(forSecondCard.length, 2, 'a SECOND card sharing the number sees the same history');
  eq(forSecondCard[0].id, 'cmp_fall', '...the same campaign');
  // A record whose live row is gone: only the id can save it.
  const orphan = campaignsForPhone({
    campaigns: CAMPAIGNS_FIXTURE, clients: [], leads: [],
    phone: '', kind: 'client', id: 41, sidAt
  });
  eq(orphan.length, 2, 'with the CRM row deleted, the id fallback still finds the history');

  section('PURE · campaignsForPhone — it refuses to invent a link');
  eq(campaignsForPhone({ campaigns: CAMPAIGNS_FIXTURE, clients: CLIENTS, leads: LEADS,
                         phone: '+17055558888', kind: 'unknown', id: null, sidAt }).length, 0,
     'a number on nobody roster gets nothing');
  eq(campaignsForPhone({}).length, 0, 'no arguments at all → nothing, no crash');
  eq(campaignsForPhone({ campaigns: null, phone: '+17055551212' }).length, 0, 'null campaigns → nothing');
  eq(campaignsForPhone({ campaigns: [{ id: 'x' }], phone: '+17055551212', id: 41 }).length, 0,
     'a campaign with no roster is skipped');
  eq(campaignsForPhone({ campaigns: [{ id: 'x', recipientRefs: [{ id: 41 }] }],
                        phone: '', kind: 'client', id: 41 })[0].outcome, '',
     'a campaign with no outcomes string yields an EMPTY outcome, not a guessed one');
  throwsNot(() => campaignsForPhone({ campaigns: [null, undefined, {}], phone: '+17055551212', id: 41 }),
            'junk campaign records never throw');

  // ── bodyFitsTemplate ──────────────────────────────────────────────────────
  section('PURE · bodyFitsTemplate — the durable half of the link');
  ok(bodyFitsTemplate(rendered('Marla'), FALL_BODY), 'the rendered body fits its own template');
  ok(bodyFitsTemplate(rendered(''), FALL_BODY), 'an empty first name still fits');
  ok(bodyFitsTemplate(rendered('Jean-Luc'), FALL_BODY), 'a hyphenated name fits');
  ok(!bodyFitsTemplate('Totally different text', FALL_BODY), 'an unrelated text does not fit');
  ok(!bodyFitsTemplate(rendered('Marla') + ' PS call me', FALL_BODY),
     'a body with extra text on the end does not fit — the tail is anchored');
  ok(!bodyFitsTemplate('', FALL_BODY), 'an empty body fits nothing');
  ok(!bodyFitsTemplate(rendered('Marla'), ''), 'an empty template matches nothing');
  ok(!bodyFitsTemplate(null, null), 'null both → false, no crash');
  ok(bodyFitsTemplate('Same exact words', 'Same exact words'),
     'a template with no placeholder is an exact compare');
  ok(!bodyFitsTemplate('same exact words', 'Same exact words'),
     '...and it is case-sensitive; a hand-typed lookalike is not the blast');
  ok(bodyFitsTemplate('  ' + rendered('Marla') + '  ', FALL_BODY),
     'surrounding whitespace is tolerated');
  ok(bodyFitsTemplate('Hi Marla, thanks Marla', 'Hi {first}, thanks {name}'),
     'two placeholders in one template');

  // ── attributeThread ───────────────────────────────────────────────────────
  section('PURE · attributeThread — THE ONE THAT MATTERS MOST');
  const camps = forMarla;
  const sidOf = (m) => (typeof m?.twilioSid === 'string' ? m.twilioSid.slice(-32) : '');
  const msg = (id, direction, ms, over = {}) => ({ id, direction, ms, ts: ms, body: '', ...over });
  const tsOf = (m) => m.ms;

  // The run, as it actually happened: the blast goes out, they answer 20
  // minutes later, Sam replies, they answer him.
  const thread = [
    msg('m1', 'in', sentMs - 30 * DAY, { body: 'thanks for last time' }),
    msg('m2', 'out', sentMs + 90_000, { body: rendered('Marla'), twilioSid: 'SM' + SID_B }),
    msg('m3', 'in', sentMs + 20 * MIN, { body: 'YES please, Thursday works' }),
    msg('m4', 'in', sentMs + 22 * MIN, { body: 'morning if you can' }),
    msg('m5', 'out', sentMs + 30 * MIN, { body: 'Thursday 9am, see you then' }),
    msg('m6', 'in', sentMs + 40 * MIN, { body: 'perfect' })
  ];
  const A = attributeThread(thread, camps, { sidOf, tsOf });
  ok(A.sends.has('m2'), 'the outbound that WAS the blast is identified');
  eq(A.sends.get('m2').campId, 'cmp_fall', '...as the Fall blast');
  eq(A.sends.get('m2').how, 'exact', '...matched on the Twilio message id, which is certain');
  eq(A.sends.get('m2').outcome, 'd', '...carrying the roster outcome for THIS person');
  ok(!A.sends.has('m5'), 'the personal text Sam typed is NOT claimed by the campaign');

  ok(A.replies.has('m3'), 'THE REPLY IS ATTRIBUTED TO THE BLAST THAT CAUSED IT');
  eq(A.replies.get('m3').campId, 'cmp_fall', '...by name');
  // MEASURED FROM THEIR COPY, NOT FROM THE RUN. A 229-person run throttles for
  // minutes; the person at slot 180 got their text long after `sentAt`. The gap
  // that means anything is the one from the message THEY received, so it is
  // measured off the outbound message (sentMs + 90s here), not off the record.
  eq(A.replies.get('m3').gapMs, 20 * MIN - 90_000,
     '...with the exact gap, measured from the text THEY got, not from the run start');
  eq(A.replies.get('m3').first, true, '...and it is the first answer of the burst');
  ok(A.replies.has('m4'), 'the second text of the same burst is still attributed');
  eq(A.replies.get('m4').first, false, '...but it does NOT repeat the chip');
  ok(!A.replies.has('m6'), 'a reply that follows SAM is not credited to the campaign');
  ok(!A.replies.has('m1'), 'a message from before the blast is never credited to it');

  section('PURE · attributeThread — the body match, for when the sid is swept');
  // The sid strip is swept 24 hours after the run. After that the body and
  // the window are all that is left, and they must still work.
  const noSid = [
    msg('n1', 'out', sentMs + 60_000, { body: rendered('Marla') }),
    msg('n2', 'in', sentMs + 3 * HOUR, { body: 'sounds good' })
  ];
  const B = attributeThread(noSid, camps.map(c => ({ ...c, sid: '' })), { sidOf, tsOf });
  eq(B.sends.get('n1')?.how, 'match', 'without a sid it falls back to body + window');
  eq(B.sends.get('n1')?.campId, 'cmp_fall', '...and still names the right campaign');
  ok(B.replies.has('n2'), '...and the reply three hours later is still a result');

  section('PURE · attributeThread — it refuses the attributions that would LIE');
  // Out of the window: same body, next week. Somebody re-sent it by hand.
  const late = [msg('l1', 'out', sentMs + 5 * DAY, { body: rendered('Marla') })];
  ok(!attributeThread(late, camps.map(c => ({ ...c, sid: '' })), { sidOf, tsOf }).sends.has('l1'),
     'the same body a week later is NOT the blast');
  // Before the run started.
  const early = [msg('e1', 'out', sentMs - 2 * HOUR, { body: rendered('Marla') })];
  ok(!attributeThread(early, camps.map(c => ({ ...c, sid: '' })), { sidOf, tsOf }).sends.has('e1'),
     'a message sent BEFORE the run is not part of it');
  // Skipped on the roster: this person was never texted by that run.
  const skippedCamp = camps.map(c => ({ ...c, sid: '', outcome: 'o' }));
  ok(!attributeThread(noSid, skippedCamp, { sidOf, tsOf }).sends.has('n1'),
     'a roster row marked SKIPPED cannot have sent this message');
  const pendingCamp = camps.map(c => ({ ...c, sid: '', outcome: '.' }));
  ok(!attributeThread(noSid, pendingCamp, { sidOf, tsOf }).sends.has('n1'),
     'nor can one that was never reached');
  // A reply far outside the window.
  const stale = [
    msg('s1', 'out', sentMs + 60_000, { body: rendered('Marla'), twilioSid: 'SM' + SID_B }),
    msg('s2', 'in', sentMs + 200 * DAY, { body: 'hi again' })
  ];
  const C = attributeThread(stale, camps, { sidOf, tsOf });
  ok(C.sends.has('s1'), 'the send is still identified');
  ok(!C.replies.has('s2'), 'a reply seven months later is NOT an answer to that blast');

  section('PURE · attributeThread — shape tolerance');
  eq(attributeThread([], camps, { sidOf, tsOf }).sends.size, 0, 'an empty thread yields nothing');
  eq(attributeThread(thread, [], { sidOf, tsOf }).sends.size, 0, 'no campaigns → nothing claimed');
  eq(attributeThread(null, null).sends.size, 0, 'nulls → nothing, no crash');
  throwsNot(() => attributeThread([{ id: 'x' }, null, {}], camps, { sidOf, tsOf }),
            'junk messages never throw');
  const notes = attributeThread(
    [msg('t1', 'note', sentMs + 60_000, { body: rendered('Marla') })], camps, { sidOf, tsOf });
  eq(notes.sends.size, 0, 'an internal note is never a campaign send');
  // Order independence: the same facts shuffled must produce the same answer.
  const shuffled = [thread[3], thread[0], thread[5], thread[2], thread[4], thread[1]];
  const D = attributeThread(shuffled, camps, { sidOf, tsOf });
  eq(D.replies.get('m3')?.gapMs, 20 * MIN - 90_000,
     'messages arriving out of order are sorted before reading');
  ok(!D.replies.has('m6'), '...and the ordering rule still holds after the sort');

  // ── gapLabel ──────────────────────────────────────────────────────────────
  section('PURE · gapLabel — a shape, never a decimal');
  eq(gapLabel(20 * MIN), '20 min', 'twenty minutes');
  eq(gapLabel(30_000), 'under a minute', 'under a minute says so');
  eq(gapLabel(3 * HOUR), '3 hours', 'three hours');
  eq(gapLabel(HOUR), '1 hour', 'one hour');
  eq(gapLabel(4 * DAY), '4 days', 'four days');
  eq(gapLabel(21 * DAY), '3 weeks', 'three weeks');
  eq(gapLabel(90 * DAY), '3 months', 'three months');
  eq(gapLabel(0), 'under a minute', 'zero is not blank');
  eq(gapLabel(-5), '', 'a negative gap says nothing rather than lying');
  eq(gapLabel(NaN), '', 'NaN says nothing');
  eq(gapLabel(null), '', 'null says nothing');
  for (const v of [MIN, HOUR, DAY, 400 * DAY]) {
    ok(!/NaN|undefined|\./.test(gapLabel(v)), `no NaN, no decimal in "${gapLabel(v)}"`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// PASS 2 — WIRING
// ═══════════════════════════════════════════════════════════════════════════
function wiringPass() {
  const pane = fs.readFileSync(PANE, 'utf8');
  const rail = fs.readFileSync(RAIL, 'utf8');

  section('WIRING · the conversation consults the helpers it is tested against');
  ok(/consentOf\(activeThread, ctxClient \|\| ctxLead\)/.test(pane),
     'consent is derived from the THREAD first and the record second');
  ok(/campaignsForPhone\(\{/.test(pane) && /sidAt\s*\n?\s*\}\)/.test(pane),
     'campaign membership is derived through campaignsForPhone, with the real sidAt');
  ok(/attributeThread\(comms\.activeMessages, threadCampaigns/.test(pane),
     'the thread is attributed against the campaigns this number was on');
  ok(/sidOf: \(m\) => sidBody\(m\?\.twilioSid\)/.test(pane),
     '...using the REAL sid reader from campaigns.svelte.js, not a local copy');
  // tsMs() falls back to Date.now() for an unrecognised shape, which would
  // stamp an unreadable message as "just now" and hand a campaign an
  // attribution it did not earn. stampMs returns 0, and a 0 is dropped.
  ok(!/tsOf: tsMs/.test(pane),
     'attribution does NOT read timestamps through the Date.now()-defaulting reader');

  section('WIRING · THE COVENANT — the composer refuses, it does not auto-anything');
  ok(/if \(composeMode === 'sms' && consent\.blocked\) \{[\s\S]{0,160}return;/.test(pane),
     'doSend REFUSES an SMS into a blocked number before anything leaves the building');
  ok(/toast\.error\(consentSentence\(consent\)\)/.test(pane),
     '...and explains why, in the sentence the pure pass proved');
  ok(/disabled=\{sending \|\| sendBlocked \|\|/.test(pane),
     'the phone send button is disabled while blocked');
  ok(/disabled=\{sendBlocked \|\| !compose\.trim\(\)/.test(pane),
     'and so is the desktop Send button');
  ok(/if \(consent\.blocked\) \{ toast\.error\(consentSentence\(consent\)\); return; \}/.test(pane),
     'RETRY is guarded too — the control that double-sent in the real run');
  ok(/composeMode === 'sms' && !sendBlocked &&/.test(pane),
     'smart replies are withdrawn while blocked — an affordance that cannot work is worse than none');
  ok(/addInternalNote/.test(pane) && !/composeMode === 'note'[\s\S]{0,80}consent\.blocked/.test(pane),
     'an INTERNAL NOTE is never blocked — the operator keeps working the conversation');
  // No scheduler, no auto-send, no auto-book anywhere near this work.
  ok(!/setInterval|setTimeout\([^)]*sendSMS/.test(pane),
     'nothing in this pane schedules a send');

  section('WIRING · the conversation shows both facts');
  ok(/class="consent-bar"/.test(pane), 'the composer carries a consent bar');
  ok(/data-kind="stopped"/.test(pane), 'the header carries a Stopped mark');
  ok(/data-kind="unreachable"/.test(pane), 'and a carrier-refused mark');
  ok(/consent\.degraded === 'crm'/.test(pane),
     'the thread/CRM disagreement — the thing the owner is TEXTED to check — has a surface');
  ok(/class="msg-camp"/.test(pane), 'a message can say it was a blast');
  ok(/openCampaign\(camp\.campId\)/.test(pane), '...and that mark reaches the campaign');
  ok(/Reply · \{gapLabel\(camp\.gapMs\)\} after \{camp\.name\}/.test(pane),
     'AND AN INBOUND REPLY NAMES THE BLAST IT ANSWERS, WITH THE GAP');
  ok(/openCampaign\(headCampaign\.id\)/.test(pane), 'the header mark reaches the campaign too');

  section('WIRING · the rail reads the same code, not a second copy of it');
  ok(/from '\.\/ConversationPane\.svelte'/.test(rail),
     'ContextRail imports the pure layer rather than restating it');
  ok(/consentOf, consentSentence, campaignsForPhone, stampMs, gapLabel/.test(rail),
     '...all five of them');
  ok(/threadContext\.js/.test(rail),
     'and the next wave is told where to lift them to');

  section('WIRING · the rail gained a block and LOST a duplicate control');
  ok(/\{#snippet consentBlock\(\)\}/.test(rail), 'there is a consent block');
  ok(/\{#snippet campaignBlock\(\)\}/.test(rail), 'and a campaigns block');
  const consentRenders = (rail.match(/\{@render consentBlock\(\)\}/g) || []).length;
  ok(consentRenders === 5, 'consent renders on all three branches (high when wrong, low when fine)',
     `found ${consentRenders}`);
  const campRenders = (rail.match(/\{@render campaignBlock\(\)\}/g) || []).length;
  ok(campRenders === 3, 'campaigns render on client, lead AND the unmatched branch',
     `found ${campRenders}`);
  // The two hand-rolled toggles are gone: one control, one field, one place.
  // The survivor is the shared <OptOutChip>, mounted once from the block.
  const chipSrc = fs.readFileSync(CHIP, 'utf8');
  const toggles = (rail.match(/<OptOutChip record=\{consentRecord\}/g) || []).length;
  ok(toggles === 1, 'exactly ONE consent control survives, inside the block', `found ${toggles}`);
  ok(/async function setConsent\(next\)/.test(chipSrc),
     'and it goes through one named writer, not two inline handlers');
  ok(!/updateClient\(c\.id, \{ smsOptOut/.test(rail), 'the inline client toggle is gone');
  ok(!/updateLead\(l\.id, \{ smsOptOut/.test(rail), 'the inline lead toggle is gone');

  section('WIRING · the rail stopped calling two different numbers "Lifetime"');
  ok(/const collected = \$derived\(/.test(rail), 'the rail derives what was COLLECTED');
  ok(/isJobDone\(j\) && isJobPaid\(j\)/.test(rail),
     '...using the drill’s definition: done jobs, marked paid');
  ok(/<span class="ctxs-l">Collected<\/span>/.test(rail), 'and the cell is labelled Collected');
  ok(!/<span class="ctxs-l">Lifetime<\/span>/.test(rail),
     'the word that meant two things one tap apart is gone');
  ok(/Booked across every job/.test(rail),
     'the booked figure survives in the cell title, where the two can be compared');

  section('WIRING · CARBON — no gradient, no glow, no uppercase, nothing moves');
  for (const [name, src] of [['ConversationPane', pane], ['ContextRail', rail]]) {
    const css = src.slice(src.lastIndexOf('<style>'));
    const blocks = [];
    for (const cls of ['.consent-bar', '.msg-camp', '.consent-read', '.cr-line', '.rh-open']) {
      const at = css.indexOf(cls + ' {');
      if (at >= 0) blocks.push(css.slice(at, at + 700));
    }
    const joined = blocks.join('\n');
    if (!joined) continue;
    ok(!/linear-gradient|radial-gradient/.test(joined), `${name}: no gradients in the new blocks`);
    ok(!/text-transform:\s*uppercase/.test(joined), `${name}: no uppercase labels`);
    ok(!/box-shadow/.test(joined), `${name}: no glow — these are flat surfaces`);
    ok(!/font-weight:\s*(700|800|900|bold)/.test(joined), `${name}: font-weight never above 650`);
    ok(!/:hover[^{]*\{[^}]*transform/.test(joined), `${name}: nothing moves under the cursor`);
  }
  // Hover treatments are for mice. iOS leaves an ungated :hover lit after a tap.
  ok(/@media \(hover: hover\) \{\s*\.msg-camp:hover/.test(pane),
     'the campaign mark’s hover sits behind (hover: hover)');
  ok(/@media \(hover: hover\) \{\s*\.cv-mark-act:hover/.test(pane),
     'and so does the header mark’s');

  section('WIRING · 375px — every new destination clears the tap floor');
  // ConversationPane's touch-target block is its ≤900px one (the file ships
  // 1280 / 900 / 720). Those breakpoints predate this wave and belong to
  // whoever consolidates the deck layout to the mandated 960 / 720 — flagged,
  // not touched here. Either block covers 375px, so slice from the first.
  const paneMobile = pane.slice(pane.indexOf('@media (max-width: 900px)'));
  ok(/\.msg-camp \{ min-height: 44px/.test(paneMobile), 'the campaign footnote is a 44px target');
  // The header mark takes its 44px as a halo (::after), not as a min-height:
  // a 44px-tall mark made the header's second line 44px and pushed the
  // contact's name against the top edge. Either shape clears the floor.
  ok(/\.cv-mark-act \{ min-height: 44px/.test(paneMobile)
     || /\.cv-mark-act::after \{[^}]*height: 44px/.test(paneMobile), 'so is the header campaign mark');
  const railMobile = rail.slice(rail.indexOf('@media (max-width: 720px)'));
  ok(/\.rh-open \{ min-height: 44px/.test(railMobile), 'so is the paid-invoice link in the rail');
  ok(/\.led-row \{ min-height: 44px/.test(railMobile), 'campaign rows reuse the 44px ledger row');
  // The consent control is the shared chip, and it is 44px on EVERY pointer —
  // not only under 720px — so the floor is asserted where the chip lives.
  ok(/\.optout-chip \{[^}]*min-height: 44px/s.test(chipSrc), 'and the consent chip');
  // Long content in a narrow rail must clip, not push the pane sideways.
  ok(/\.cr-text \{[^}]*text-overflow: ellipsis/s.test(rail),
     'a long consent line ellipsises rather than overflowing a 290px rail');
  ok(/\.msg-camp \.mc-l \{[^}]*text-overflow: ellipsis/s.test(pane),
     'a long campaign name ellipsises rather than widening the bubble column');
  ok(/@media \(prefers-reduced-motion: reduce\) \{\s*\.msg-camp \{ transition: none/.test(pane),
     'the new mark answers reduced-motion like the rest of the pane');

  section('WIRING · the inbound-photo path was NOT disturbed');
  // Verified on disk this run: `grep -rn mediaUrls v2/src` is no longer zero —
  // the MMS grid landed with its own suite (inbound-media.test.mjs). This work
  // sits in the same bubble, so it has to prove it did not swallow it.
  ok(/\{@const media = mediaOf\(m\)\}/.test(pane), 'the bubble still derives its media');
  ok(/class="mms-tile"/.test(pane), 'the photo tiles are still there');
  ok(/\{#if media\.lost\}/.test(pane), 'and the "an attachment was not saved" line');
  const grouped = pane.slice(pane.indexOf('const groupedMessages'), pane.indexOf('const lastOutId'));
  ok(!/m\.body/.test(grouped), 'groupedMessages still does not filter on m.body');
}

// ═══════════════════════════════════════════════════════════════════════════
// PASS 3 — RENDER
// ═══════════════════════════════════════════════════════════════════════════
const FB_STUB_ID = '\0cwc-thread-ctx:firebase-stub';
const FB_STUB_SRC = `
const noop = () => {};
export const initializeApp = () => ({ name: 'thread-context-test' });
export const initializeFirestore = () => ({ type: 'stub-db' });
export const persistentLocalCache = () => ({});
export const persistentSingleTabManager = () => ({});
export const doc = (...a) => ({ path: a.slice(1).join('/') });
export const collection = (...a) => ({ path: a.slice(1).join('/') });
export const onSnapshot = () => noop;
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const getDoc = async () => ({ exists: () => false, data: () => null });
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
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
  name: 'cwc-thread-context-firebase-stub',
  enforce: 'pre',
  resolveId(id) { return /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_STUB_ID : null; },
  load(id) { return id === FB_STUB_ID ? FB_STUB_SRC : null; }
};

function installMinimalGlobals() {
  const noop = () => {};
  if (!globalThis.location) {
    globalThis.location = {
      hash: '#/comms', pathname: '/', search: '', host: 'localhost',
      origin: 'http://localhost', href: 'http://localhost/'
    };
  }
  if (!globalThis.window) {
    globalThis.window = {
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: () => true,
      innerHeight: 900,
      matchMedia: () => ({
        matches: false, media: '',
        addEventListener: noop, removeEventListener: noop,
        addListener: noop, removeListener: noop
      }),
      clearInterval: (id) => clearInterval(id),
      clearTimeout: (id) => clearTimeout(id),
      get location() { return globalThis.location; }
    };
  }
}

const stripTags = (html) =>
  html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ')
      .trim();

const hasClass = (frag, cls) =>
  new RegExp(`class="[^"]*\\b${cls.replace(/[-]/g, '\\-')}\\b[^"]*"`).test(frag);

async function renderPass(server) {
  section('RENDER · booting the app against the real module graph');

  const { render } = await server.ssrLoadModule('svelte/server');
  const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
  const commsMod = await server.ssrLoadModule('/src/lib/comms.svelte.js');
  const paneMod = await server.ssrLoadModule('/src/lib/comms/ConversationPane.svelte');
  const railMod = await server.ssrLoadModule('/src/lib/comms/ContextRail.svelte');

  storeMod.setCurrentUser({
    uid: 'ctx-owner', email: 'owner@example.com', displayName: 'Owner',
    role: 'owner', claims: { role: 'owner' }
  });
  storeMod.startSubscription();
  const deadline = Date.now() + 8000;
  while (storeMod.store.loadState !== 'ready' && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 20));
  }
  if (!ok(storeMod.store.loadState === 'ready',
          "the store reached 'ready' before rendering",
          `stuck at '${storeMod.store.loadState}'`)) return;

  const NOW = Date.now();
  const SENT = NOW - 4 * DAY;

  // ── the book ──────────────────────────────────────────────────────────────
  const MARLA = {
    id: 41, name: 'Marla Quinn', phone: '+17055551212',
    email: 'marla@example.com', address: '12 Bay St', service: 'Window Cleaning',
    _createdAt: new Date(NOW - 900 * DAY).toISOString()
  };
  storeMod.store.clients = [MARLA];
  storeMod.store.leads = [];
  storeMod.store.jobs = [
    { id: 900, clientId: 41, date: new Date(NOW - 400 * DAY).toISOString().slice(0, 10),
      service: 'Window Cleaning', total: 280, status: 'done', payStatus: 'paid' },
    { id: 901, clientId: 41, date: new Date(NOW - 60 * DAY).toISOString().slice(0, 10),
      service: 'Window Cleaning', total: 300, status: 'done', payStatus: 'paid' },
    // Booked but never collected: the exact difference the old "Lifetime"
    // silently folded into the same word the drill used for money in hand.
    { id: 902, clientId: 41, date: new Date(NOW + 6 * DAY).toISOString().slice(0, 10),
      service: 'Window Cleaning', total: 1000, status: 'scheduled', payStatus: 'unpaid' }
  ];
  storeMod.store.invoices = [];
  storeMod.store.quotes = [];
  storeMod.store.recurringSeries = [];
  storeMod.store.campaigns = [{
    id: 'cmp_fall', name: 'Fall blast', body: FALL_BODY, status: 'sent',
    sentAt: new Date(SENT).toISOString(),
    recipientRefs: [{ id: 41 }],
    results: { total: 229, outcomes: 'd', sids: SID_A }
  }];

  // ── the thread ────────────────────────────────────────────────────────────
  const BLAST_THREAD = {
    id: 'th_marla', phone: '+17055551212',
    matchedKind: 'client', matchedId: 41, matchedName: 'Marla Quinn'
  };
  const BLAST_MESSAGES = [
    // Slot 0 of the run, so their copy went out at `sentAt` and the gap below
    // is a clean twenty minutes.
    { id: 'b1', direction: 'out', body: rendered('Marla'),
      twilioSid: 'SM' + SID_A, status: 'delivered', ts: new Date(SENT).toISOString() },
    { id: 'b2', direction: 'in', body: 'YES please, Thursday works',
      ts: new Date(SENT + 20 * MIN).toISOString() }
  ];

  const { comms } = commsMod;
  comms.activeThreadId = BLAST_THREAD.id;
  comms.activeMessages = BLAST_MESSAGES;
  comms.messagesLoadState = 'ready';
  comms.pendingSends = [];
  comms.threads = [BLAST_THREAD];
  comms.emails = [];

  let html = '';
  try {
    html = render(paneMod.default, { props: { activeThread: BLAST_THREAD } }).body;
  } catch (e) {
    if (STACK) console.log(e.stack);
    ok(false, 'ConversationPane rendered a campaign thread without throwing',
       `${e.message}${STACK ? '' : '  (re-run with --stack)'}`);
    return;
  }
  ok(html.length > 500, 'ConversationPane painted a thread carrying a blast');
  if (DUMP) console.log('\n=== PANE (campaign) ===\n' + html + '\n');
  let text = stripTags(html);

  section('RENDER · A REPLY AFTER A BLAST IS A RESULT');
  ok(hasClass(html, 'msg-camp'), 'the campaign mark reached the DOM');
  ok(text.includes('Fall blast'), 'the blast is NAMED inside the conversation');
  ok(/Reply · 20 min after Fall blast/.test(text),
     'AND THE REPLY SAYS SO: "Reply · 20 min after Fall blast"');
  ok(text.includes('delivered'), 'the outbound mark carries the roster outcome for this person');
  ok(hasClass(html, 'reply'), 'the inbound mark is distinguished from the outbound one');
  ok(!/undefined|NaN|\[object Object\]/.test(text),
     'nothing leaked into what the operator reads');
  const campMarks = (html.match(/class="msg-camp/g) || []).length;
  ok(campMarks === 2, 'exactly two marks: the send and the first reply', `found ${campMarks}`);

  section('RENDER · the header reaches the campaign in one tap');
  ok(/data-kind="campaign"/.test(html), 'the header carries a campaign mark');
  ok(hasClass(html, 'cv-mark-act'), '...and it is a button, not a label');
  // The demoted mark: "client" is said by the name, the avatar and the rail.
  ok(!/<span class="cv-mark[^"]*" data-kind="client"/.test(html),
     'the redundant "client" mark is gone — that is the pixel budget this was paid from');
  ok(/data-kind="client"/.test(html), '...while the avatar still carries the kind as colour');

  // ── the canvas rhythm: blocks, one delivery read, and a live dead end ────
  // Three separate claims the conversation surface makes, and all three used
  // to be wrong in a way that only a multi-message thread shows:
  //
  //   1. A DAY was the only thing that opened a new block, so an eleven-hour
  //      silence inside one day was drawn with the same 12px of air as two
  //      texts four minutes apart. The gap is often the most important fact on
  //      the screen — it is the difference between "we answered" and "we left
  //      them hanging" — so an hour or more of nothing breaks the block and
  //      the pill names the time the new one opens at.
  //   2. …and the meta line under that block's first run would then print the
  //      very minute the pill just printed, 20px above it.
  //   3. A message the CARRIER bounced (accepted by Twilio, `undelivered`
  //      hours later) wore a red "Not delivered" and offered nothing. Eighteen
  //      of those from the Fall blast were found by reading a report days
  //      afterwards; the only way to try again was to retype the text off a
  //      bubble you cannot select with a thumb.
  section('RENDER · block seams, ONE delivery read, and a retryable failure');
  // Anchored to local midnight so the two blocks are the same calendar day
  // whatever hour this suite is run at.
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const AT = (h, m) => new Date(midnight.getTime() + h * HOUR + m * MIN).toISOString();
  const GAP_THREAD = {
    id: 'th_gap', phone: '+17055557777',
    matchedKind: 'client', matchedId: 41, matchedName: 'Marla Quinn'
  };
  comms.activeThreadId = GAP_THREAD.id;
  comms.activeMessages = [
    { id: 'g1', direction: 'in',  body: 'Morning — are you around Thursday?', ts: AT(9, 0) },
    { id: 'g2', direction: 'out', body: 'Checking the book now.', status: 'delivered', ts: AT(9, 2) },
    { id: 'g3', direction: 'out', body: 'Thursday at 10 works.', status: 'undelivered', ts: AT(19, 30) }
  ];
  comms.threads = [GAP_THREAD];

  let gap = '';
  try {
    gap = render(paneMod.default, { props: { activeThread: GAP_THREAD } }).body;
  } catch (e) {
    if (STACK) console.log(e.stack);
    ok(false, 'ConversationPane rendered a multi-block thread without throwing', e.message);
    return;
  }
  if (DUMP) console.log('\n=== PANE (gap) ===\n' + gap + '\n');
  // Every class match below is written `[^"]*` after the name: Svelte appends
  // its own scope class (`class="date-divider svelte-ps7rac"`), so an exact
  // `class="date-divider"` matches nothing and the assertion passes or fails
  // for a reason that has nothing to do with the pane.
  const gapText = stripTags(gap);
  const gapPills = (gap.match(/class="date-divider[^"]*"/g) || []).length;
  ok(gapPills === 2, 'a 10-hour silence inside ONE day opens a second block',
     `expected 2 pills, found ${gapPills}`);
  const pillText = [...gap.matchAll(/class="date-divider[^"]*">\s*<span[^>]*>([^<]*)</g)].map(m => m[1]);
  ok(pillText[0] === 'Today', 'the day\'s first pill is still just the day', JSON.stringify(pillText));
  ok(/^Today · \d/.test(pillText[1] || ''),
     '...and the continuation pill NAMES THE TIME the silence ended', JSON.stringify(pillText));

  const times = (gap.match(/class="mm-time[^"]*"/g) || []).length;
  ok(times === 2, 'the continuation block does not reprint the minute its own pill just printed',
     `expected 2 timestamps for 3 messages in 3 runs, found ${times}`);

  const stateSpans = (gap.match(/class="mm-state[^"]*"/g) || []).length;
  ok(stateSpans === 1, 'the delivery read appears ONCE, not down the whole thread',
     `found ${stateSpans}`);
  ok(/Not delivered/.test(gapText), '...on the newest outbound, and it is the one that failed');
  ok(!/>Delivered</.test(gap),
     'the older delivered message stays silent — a settled send is not news');

  ok(hasClass(gap, 'bubble-retry'), 'THE BOUNCED MESSAGE IS RETRYABLE WHERE IT SITS');
  const retries = (gapText.match(/Send again/g) || []).length;
  ok(retries === 1, 'only the bounced one — a delivered message is not offered a resend',
     `found ${retries}`);

  // ── the STOP, on an UNMATCHED number: the dead end this scope names ───────
  section('RENDER · an UNMATCHED number that replied STOP');
  const STOP_MS = NOW - 3 * DAY;
  const COLD_THREAD = {
    id: 'th_cold', phone: '+17055554444',
    matchedKind: 'unknown', matchedId: null, matchedName: '',
    smsOptOut: true, smsConsentKeyword: 'stop',
    smsConsentAt: tstamp(STOP_MS), smsOptOutAt: tstamp(STOP_MS),
    smsConsentSource: 'inbound-sms'
  };
  comms.activeThreadId = COLD_THREAD.id;
  comms.activeMessages = [
    { id: 'c1', direction: 'in', body: 'STOP', ts: new Date(STOP_MS).toISOString() }
  ];
  comms.threads = [COLD_THREAD];

  let cold = '';
  try {
    cold = render(paneMod.default, { props: { activeThread: COLD_THREAD } }).body;
  } catch (e) {
    if (STACK) console.log(e.stack);
    ok(false, 'ConversationPane rendered a STOP’d unmatched thread without throwing', e.message);
    return;
  }
  if (DUMP) console.log('\n=== PANE (stopped) ===\n' + cold + '\n');
  const coldText = stripTags(cold);
  ok(hasClass(cold, 'consent-bar'), 'THE CONSENT BAR RENDERS FOR A NUMBER WITH NO CRM RECORD');
  ok(/They replied STOP/.test(coldText), 'it says what they actually sent');
  ok(/3 days ago/.test(coldText), 'and when');
  ok(/blocked/i.test(coldText), 'it says texts are blocked');
  ok(/Notes and calls still work/.test(coldText), 'and what still works');
  ok(/data-kind="stopped"/.test(cold), 'the header carries the Stopped mark too');

  section('RENDER · and the composer will not send');
  // The desktop Send and the phone circle both have to be off. This is the
  // disabled ATTRIBUTE in the markup — the click refusal itself is proven by
  // the WIRING pass, because a server render never clicks anything.
  const sendControls = cold.match(/<button[^>]*class="ce-send[^>]*>/g) || [];
  ok(sendControls.length === 1, 'the phone send control rendered', `found ${sendControls.length}`);
  ok(/disabled/.test(sendControls[0] || ''), 'the phone send control is DISABLED');
  ok(/Texts blocked/.test(cold), 'the composer placeholder says so where the cursor lands');
  ok(!hasClass(cold, 'smart-replies'),
     'the smart-reply chips are withdrawn — they only exist to become a text');
  ok(/Internal note/.test(coldText), 'and the escape that still works is offered');
  // THE COVENANT, restated as a test: no path here sends anything by itself.
  ok(!/auto-?send|autoSend/i.test(cold), 'nothing on this surface claims to send by itself');

  // ── the rail ──────────────────────────────────────────────────────────────
  section('RENDER · the rail on that same unmatched, STOP’d number');
  let railHtml = '';
  try {
    railHtml = render(railMod.default, { props: { activeThread: COLD_THREAD } }).body;
  } catch (e) {
    if (STACK) console.log(e.stack);
    ok(false, 'ContextRail rendered an unmatched STOP’d thread without throwing', e.message);
    return;
  }
  if (DUMP) console.log('\n=== RAIL (stopped, unmatched) ===\n' + railHtml + '\n');
  const railText = stripTags(railHtml);
  ok(railText.includes('Consent'), 'THE RAIL NOW HAS A CONSENT BLOCK ON AN UNMATCHED THREAD');
  ok(/They replied STOP/.test(railText), '...naming the keyword');
  ok(/Blocked/.test(railText), '...and the state');
  ok(/nothing to toggle/.test(railText),
     '...and it explains WHY there is no control: there is no record to toggle');
  ok(!hasClass(railHtml, 'optout-chip'),
     'no toggle is rendered for a record that does not exist');
  ok(railText.includes('New contact'), 'the onboarding pitch is still available below it');
  const consentAt = railText.indexOf('Consent');
  const onboardAt = railText.indexOf('New contact');
  ok(consentAt >= 0 && onboardAt > consentAt,
     'consent comes FIRST — you should not be invited to add someone who just asked to be left alone');

  section('RENDER · the rail on the campaign client');
  // Put the blast thread back in front — the rail reads the OPEN thread's
  // messages to answer "did anything come back", and will not borrow another
  // conversation's replies to do it.
  comms.activeThreadId = BLAST_THREAD.id;
  comms.activeMessages = BLAST_MESSAGES;
  comms.threads = [BLAST_THREAD];
  const ctxAllJobs = storeMod.store.jobs.filter(j => j.clientId === 41);
  let railC = '';
  try {
    railC = render(railMod.default, {
      props: {
        activeThread: BLAST_THREAD,
        ctxClient: MARLA,
        ctxLead: null,
        ctxAllJobs,
        ctxJobs: ctxAllJobs.slice(0, 6),
        ctxUnpaidInvoices: [],
        ctxLifetime: 1580,   // the OLD definition: every job, any status
        ctxUnpaid: 0,
        ctxNextJob: ctxAllJobs[2]
      }
    }).body;
  } catch (e) {
    if (STACK) console.log(e.stack);
    ok(false, 'ContextRail rendered the campaign client without throwing', e.message);
    return;
  }
  if (DUMP) console.log('\n=== RAIL (client) ===\n' + railC + '\n');
  const railCText = stripTags(railC);
  ok(railCText.includes('Campaigns'), 'THE RAIL REACHES BACK TO THE CAMPAIGN');
  ok(railCText.includes('Fall blast'), '...by name');
  ok(railCText.includes('Delivered'), '...with what happened to THEIR copy');
  ok(/They replied/.test(railCText),
     '...and whether anything came back, which is the whole question');
  ok(/4 days ago/.test(railCText), '...and when it went out');

  section('RENDER · "Lifetime" no longer means two things one tap apart');
  ok(railCText.includes('Collected'), 'the stat is labelled Collected');
  ok(!/\bLifetime\b/.test(railCText), 'the ambiguous word is gone from the rail');
  ok(/\$580/.test(railCText),
     'and the figure is money actually collected ($280 + $300), not the $1,580 booked');
  ok(/Booked across every job/.test(railC),
     'the booked figure is preserved in the title, so the two can still be compared');
  ok(/customer/.test(railCText), 'and the rhythm line now says how long they have been one');

  section('RENDER · consent renders on a healthy client too, low in the rail');
  ok(railCText.includes('OK to text'), 'a clean number reads "OK to text"');
  ok(hasClass(railC, 'optout-chip'), 'and the one surviving toggle is present');
  const toggleCount = (railC.match(/class="optout-chip/g) || []).length;
  ok(toggleCount === 1, 'exactly one consent control in the whole rail', `found ${toggleCount}`);
  ok(!/undefined|NaN|\[object Object\]/.test(railCText),
     'nothing leaked into what the operator reads');
}

// ═══════════════════════════════════════════════════════════════════════════
async function main() {
  installMinimalGlobals();

  const server = await createServer({
    root: V2_ROOT,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: [firebaseStub, svelte()]
  });

  try {
    const mod = await server.ssrLoadModule('/src/lib/comms/ConversationPane.svelte');
    purePass(mod);
    wiringPass();
    await renderPass(server);
  } catch (e) {
    if (STACK) console.log(e.stack);
    ok(false, 'the suite itself could not run', e.message);
  } finally {
    await server.close();
  }

  console.log('');
  console.log('─'.repeat(72));
  if (failures.length) {
    console.log(`FAILED — ${passed} passed, ${failures.length} failed:`);
    for (const f of failures) console.log(`  ✗ ${f}`);
    console.log('─'.repeat(72));
    process.exit(1);
  }
  console.log(`PASSED — ${passed} assertions.`);
  console.log('  The thread carries consent (thread doc first, so an UNMATCHED');
  console.log('  number that replied STOP is finally visible) and campaign');
  console.log('  provenance — including the one that matters: a reply naming');
  console.log('  the blast that caused it, with the gap.');
  console.log('  BROWSER: the click-time send refusal is UNVERIFIED-IN-BROWSER —');
  console.log('  a server render never clicks. Its two halves are covered by');
  console.log('  WIRING (the guard) and RENDER (the disabled attribute).');
  console.log('─'.repeat(72));
}

main().catch((e) => { console.error(e); process.exit(1); });
