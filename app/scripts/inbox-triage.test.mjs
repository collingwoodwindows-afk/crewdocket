#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// inbox-triage.test.mjs — WHO NEEDS ME, IN WHAT ORDER, AND WHY
// ═══════════════════════════════════════════════════════════════════════════
//
// THE JOB THIS GUARDS
// ───────────────────
// The inbox answers one question. On 2026-08-20 it could not: 229 customers
// were blasted, 185 landed, 18 never arrived, 18 failed outright, several
// replied STOP, and the replies came back for hours into a list that sorted
// them oldest-first among ordinary traffic and said nothing about where they
// had come from. Every one of those is the same defect — the campaign knew,
// and nothing the operator was looking at did.
//
// So the order is now a written-down thing with a score and a sentence, and
// this suite drives the SHIPPED functions rather than describing them.
//
// WHAT IS ACTUALLY UNDER TEST
// ───────────────────────────
// REAL CODE, imported and executed: `campaignMembership`, `threadSignals`,
// `rankThread`, `orderThreads`, `threadState`, `shortAge`, `matchParts`,
// `rankBand` and the exported `RANK_RULES` table, all from
// v2/src/lib/comms/ui.js. Section 5 replays the Fall blast through all of them
// end to end; section 8 drives the two the reading of the list depends on.
//
// A FIXTURE: the threads, the campaign record and the money below. They are
// modelled on the real blast — 229 refs, a mixed outcome string, a client who
// owes $285 with a job tomorrow, a stranger who replied four minutes ago, a
// number that said STOP — but they are invented, and every number this suite
// prints is a measurement OF THEM.
//
// SOURCE ASSERTIONS, for everything a plain-node suite genuinely cannot run:
// `inboxIntel`, `listThreads`, `waveSummary` and the row markup are `$derived`
// runes and Svelte template inside .svelte files. This repo configures no
// jsdom, a suite that needed one would not run, and a suite that does not run
// certifies nothing. So the rules those runes must obey are asserted against
// the source, the same shape surfaces.test.mjs and campaign-tracking.test.mjs
// use.
//
// WHAT THIS SUITE CANNOT SEE — say it out loud, do not let it rot into a claim:
//   · Nothing about a phone. No viewport, no touch, no safe-area inset, no
//     scroll. Every mobile statement about this inbox is UNVERIFIED ON A REAL
//     DEVICE and stays that way until somebody opens it on a handset.
//   · No runtime and no Firestore. It cannot prove the window grows when a
//     thumb flicks, or that `selectThread` zeroes an unread counter; it proves
//     the list is wired to the one path that does.
//   · Nothing about Twilio. Whether a receipt ever arrives is a carrier
//     question. What is held here is that a character the campaign recorded is
//     never re-interpreted in this file — `outcomeMeta` stays the one reader.
//
// Run: node v2/scripts/inbox-triage.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  campaignMembership, threadSignals, rankThread, orderThreads, threadState,
  shortAge, RANK_RULES, WAVE_WINDOW_DAYS, matchParts, rankBand, RANK_BAND_LABEL,
  repliedAfter, senderLabel, topReason
} from '../src/lib/comms/ui.js';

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

// One frozen clock. Every age in this file is measured from it, so a run at
// 3am and a run at 3pm assert the same thing.
const NOW = Date.UTC(2026, 7, 21, 15, 0, 0);   // 2026-08-21 15:00 UTC
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

// A Firestore-shaped timestamp: the code reads `.toMillis?.()` first.
const at = (ms) => ({ toMillis: () => ms });

// ═══════════════ 1. shortAge — a duration, not an instant ════════════════
// The row's waiting phrases are built from an already-measured span, so they
// read the same every time they are rendered and can be asserted at all.
eq('shortAge 0',        shortAge(0), '0s');
eq('shortAge 45s',      shortAge(45 * 1000), '45s');
eq('shortAge 59s',      shortAge(59_999), '59s');
eq('shortAge 1m',       shortAge(60_000), '1m');
eq('shortAge 12m',      shortAge(12 * MIN), '12m');
eq('shortAge 4h',       shortAge(4 * HOUR), '4h');
eq('shortAge 5d',       shortAge(5 * DAY), '5d');
// Never negative, never NaN — a clock that skewed backwards must not print
// "-3s" onto a customer's row.
eq('shortAge negative clamps', shortAge(-5000), '0s');
eq('shortAge NaN clamps',      shortAge(NaN), '0s');
eq('shortAge undefined clamps', shortAge(undefined), '0s');

// ═══════════════ 2. RANK_RULES — the order, written down ═════════════════
// Every rule that can move a thread must be able to say why. That is the
// whole contract: an unexplained ranking is one the operator stops trusting
// the first time it is wrong.
ok('rules table is frozen', Object.isFrozen(RANK_RULES));
ok('there are rules at all', RANK_RULES.length >= 10, `${RANK_RULES.length}`);
for (const r of RANK_RULES) {
  ok(`rule ${r.key} has a weight fn`, typeof r.weight === 'function');
  ok(`rule ${r.key} has a say fn`,    typeof r.say === 'function');
  ok(`rule ${r.key} declares a tone`, typeof r.tone === 'string' && r.tone.length > 0);
}
{
  const keys = RANK_RULES.map(r => r.key);
  eq('rule keys are unique', new Set(keys).size, keys.length);
  // The four whose word is already a glyph on the row. Muting them is what
  // keeps the why-line to facts the row was not otherwise carrying.
  const muted = RANK_RULES.filter(r => r.mute).map(r => r.key).sort();
  ok('exactly the glyph-carried rules are muted',
    JSON.stringify(muted) === JSON.stringify(['pinned', 'resolved', 'snoozed', 'unread']),
    muted.join(','));
  // Opt-out reads FIRST. It is a small negative number and the most important
  // sentence on the row, which is exactly why prose order and weight order
  // are two different things in this table.
  eq('opt-out is the first rule authored', keys[0], 'opted-out');
}
// THE LADDER STAYS IN ONE PLACE. ui.js must never learn what 'd' or 'u' mean.
{
  const UI = src('app/src/lib/comms/ui.js');
  lacks('ui.js does not restate the delivery ladder', UI, "'d': { key: 'delivered'");
  lacks('ui.js does not branch on an outcome character', UI, "outcome === 'u'");
  lacks('ui.js does not branch on delivered', UI, "outcome === 'd'");
  has('ui.js says who the one reader is', UI, 'outcomeMeta');
}

// ═══════════════ 3. campaignMembership — the roster, per phone ═══════════
// 229 refs, index-aligned against an outcome string. What the walk has to get
// right: the alignment, the phone match, newest-blast-wins, and never
// inventing a member for a ref it cannot resolve.
const clients = new Map([
  [1, { id: 1, name: 'Sarah Miller',  phone: '705-555-0101' }],
  [2, { id: 2, name: 'Dave Chen',     phone: '(705) 555-0102' }],
  [3, { id: 3, name: 'Priya Nair',    phone: '7055550103' }],
  [4, { id: 4, name: 'Gone Away',     phone: '' }]              // no phone on file
]);
const leads = new Map([
  [90, { id: 90, name: 'New Enquiry', phone: '+1 705 555 0190' }]
]);
const resolve = (ref) => (ref.kind === 'lead' ? leads.get(ref.id)?.phone : clients.get(ref.id)?.phone);

const FALL = {
  id: 'cmp-fall',
  name: 'Fall blast',
  status: 'sent',
  sentAt: new Date(NOW - 4 * DAY).toISOString(),
  recipientRefs: [
    { kind: 'client', id: 1 },
    { kind: 'client', id: 2 },
    { kind: 'client', id: 3 },
    { kind: 'client', id: 4 },
    { kind: 'lead',   id: 90 }
  ],
  //          Sarah  Dave  Priya  GoneAway  Lead
  results: { outcomes: 'd' + 'u' + 'd' + 'f' + 'd' }
};
const SPRING = {
  id: 'cmp-spring',
  name: 'Spring blast',
  status: 'sent',
  sentAt: new Date(NOW - 60 * DAY).toISOString(),   // outside the wave window
  recipientRefs: [{ kind: 'client', id: 1 }],
  results: { outcomes: 'd' }
};
const DRAFT = {
  id: 'cmp-draft',
  name: 'Never sent',
  status: 'draft',
  sentAt: new Date(NOW - 1 * DAY).toISOString(),
  recipientRefs: [{ kind: 'client', id: 2 }],
  results: { outcomes: '.' }
};

const wave = campaignMembership([SPRING, FALL, DRAFT], { resolve, now: NOW });

eq('four resolvable recipients became members', wave.byPhone.size, 4);
eq('the unresolvable ref did not', wave.byPhone.has(''), false);
ok('a client is found by phone, in any spelling', !!wave.byPhone.get('7055550101'));
ok('brackets and spaces are the same number',    !!wave.byPhone.get('7055550102'));
ok('bare digits are the same number',            !!wave.byPhone.get('7055550103'));
ok('E.164 with spaces is the same number',       !!wave.byPhone.get('7055550190'));
eq('outcomes stay index-aligned · Sarah', wave.byPhone.get('7055550101').outcome, 'd');
eq('outcomes stay index-aligned · Dave',  wave.byPhone.get('7055550102').outcome, 'u');
eq('outcomes stay index-aligned · Priya', wave.byPhone.get('7055550103').outcome, 'd');
eq('outcomes stay index-aligned · lead',  wave.byPhone.get('7055550190').outcome, 'd');
eq('the newest blast owns the row', wave.byPhone.get('7055550101').id, 'cmp-fall');
eq('a draft puts nobody in a wave', wave.byPhone.has('7055550102') && wave.byPhone.get('7055550102').id, 'cmp-fall');
eq('the draft never becomes a wave', wave.waves.has('cmp-draft'), false);
eq('the wave counts resolvable recipients', wave.waves.get('cmp-fall').size, 4);
eq('a blast older than the window is not a wave', wave.waves.has('cmp-spring'), false);
eq('the wave window is three weeks', WAVE_WINDOW_DAYS, 21);
// Defensive: garbage in the records must not take the inbox down.
{
  const junk = campaignMembership(
    [null, {}, { id: 'x', sentAt: 'not a date', recipientRefs: 'nope' },
     { id: 'y', sentAt: new Date(NOW).toISOString(), recipientRefs: [null, { id: null }] }],
    { resolve, now: NOW });
  eq('malformed records yield no members', junk.byPhone.size, 0);
  eq('malformed records yield no waves',   junk.waves.size, 0);
  eq('a null record list is survivable',   campaignMembership(null, { resolve, now: NOW }).byPhone.size, 0);
}

// ═══════════════ 4. threadSignals — facts, flattened ═════════════════════
{
  const t = {
    id: 'th1', phone: '705-555-0101', matchedKind: 'client', matchedId: 1,
    lastMsgDirection: 'in', lastMsgAt: at(NOW - 3 * HOUR),
    // The RECORDED inbound stamp. Attribution latches on this and not on who
    // spoke last, which is the whole point of `repliedAfter`.
    lastInboundAt: at(NOW - 3 * HOUR),
    unread: { any: 2 }
  };
  const member = wave.byPhone.get('7055550101');
  const s = threadSignals(t, { owed: 285, owedLabel: '$285', jobInDays: 1, jobLabel: 'tomorrow', campaign: member, campaignReached: true }, NOW);
  eq('waiting time is measured from the last inbound', s.waitingMs, 3 * HOUR);
  eq('a thread waiting on us is not also quiet',       s.quietMs, 0);
  eq('unread survives the flattening',                 s.unread, 2);
  eq('the campaign name comes with it',                s.campaignName, 'Fall blast');
  eq('a reply after the blast is attributed to it',    s.campaignReply, true);
  // The attribution must NOT be "who spoke last". The old expression here was
  // exactly that, so the reply tally on the wave strip fell as the inbox got
  // worked — the label on this assertion said one thing and the assertion
  // said the opposite. ONE rule now, `repliedAfter`, shared with the campaign
  // records.
  const answered = threadSignals(
    { ...t, lastMsgDirection: 'out', lastMsgAt: at(NOW - 1 * MIN) },
    { campaign: member }, NOW);
  eq('answering it does not un-attribute the reply', answered.campaignReply, true);
  eq('but the thread is now waiting on them',        answered.quietMs, 1 * MIN);

  // The other half of the same rule: an outbound-last thread whose only
  // recorded inbound predates the blast never replied to it, however recently
  // WE spoke.
  const neverReplied = threadSignals(
    { ...t, lastMsgDirection: 'out', lastMsgAt: at(NOW - 1 * MIN), lastInboundAt: at(NOW - 9 * DAY) },
    { campaign: member }, NOW);
  eq('an inbound older than the blast is not its reply', neverReplied.campaignReply, false);

  // A blast that went out AFTER the last inbound message did not cause it.
  const before = threadSignals(t, { campaign: { ...member, sentAt: NOW - 1 * HOUR } }, NOW);
  eq('a reply older than the blast is not its reply', before.campaignReply, false);

  // INFERRED fallback — a thread from before `lastInboundAt` was stamped has
  // only direction + lastMsgAt, and that is what it gets judged on.
  const legacy = { id: 'th-legacy', lastMsgDirection: 'in', lastMsgAt: at(NOW - 2 * HOUR) };
  eq('a thread with no recorded inbound falls back to direction',
    threadSignals(legacy, { campaign: member }, NOW).campaignReply, true);
  eq('and an outbound-last legacy thread is not attributed',
    threadSignals({ ...legacy, lastMsgDirection: 'out' }, { campaign: member }, NOW).campaignReply, false);
  eq('repliedAfter with no send date is false', repliedAfter(legacy, 0), false);
  eq('repliedAfter with no thread is false',    repliedAfter(null, NOW - DAY), false);
}
{
  // Opt-out is stamped in three places and until this work the app read one
  // of them, in one component, and only when the number matched a card.
  const stopped = threadSignals(
    { id: 'th9', phone: '705-555-0999', matchedKind: 'unknown', smsOptOut: true,
      lastMsgDirection: 'in', lastMsgAt: at(NOW - 2 * HOUR) },
    { optedOut: true }, NOW);
  eq('an unmatched thread can still be opted out', stopped.optedOut, true);
  eq('and it is treated as a stranger',            stopped.isUnknown, true);
}
{
  // A snooze in the future is a snooze; a snooze that has expired is not.
  const live = threadSignals({ id: 'a', snoozedUntil: NOW + HOUR }, {}, NOW);
  const dead = threadSignals({ id: 'a', snoozedUntil: NOW - HOUR }, {}, NOW);
  eq('a future snooze holds',   live.snoozed, true);
  eq('an expired snooze does not', dead.snoozed, false);
}

// ═══════════════ 5. THE FALL BLAST, REPLAYED ═════════════════════════════
// Eight threads, all landing in the same list on the same afternoon. This is
// the scenario the whole ranking exists for, and the assertions below are the
// sentences a person would say about it.
const money = (n) => '$' + n;
const threads = [
  // Sarah: replied to the blast, unread, owes $285, job tomorrow.
  { id: 'sarah', phone: '705-555-0101', matchedKind: 'client', matchedId: 1, matchedName: 'Sarah Miller',
    lastMsgDirection: 'in', lastMsgAt: at(NOW - 40 * MIN), unread: { any: 1 } },
  // A stranger who texted four minutes ago and is in nobody's book.
  { id: 'stranger', phone: '705-555-0777', matchedKind: 'unknown',
    lastMsgDirection: 'in', lastMsgAt: at(NOW - 4 * MIN), unread: { any: 1 } },
  // Dave: the blast never reached his handset. He has said nothing since.
  { id: 'dave', phone: '705-555-0102', matchedKind: 'client', matchedId: 2, matchedName: 'Dave Chen',
    lastMsgDirection: 'out', lastMsgAt: at(NOW - 4 * DAY), unread: { any: 0 } },
  // Priya: replied STOP. The thread carries the flag; there is no card here.
  { id: 'priya', phone: '705-555-0103', matchedKind: 'client', matchedId: 3, matchedName: 'Priya Nair',
    smsOptOut: true, lastMsgDirection: 'in', lastMsgAt: at(NOW - 2 * HOUR), unread: { any: 1 } },
  // A damage report from this morning.
  { id: 'damage', phone: '705-555-0400', matchedKind: 'client', matchedId: 40, matchedName: 'Ray Poulin',
    lastMsgDirection: 'in', lastMsgAt: at(NOW - 90 * MIN), unread: { any: 1 } },
  // An ordinary read thread with nothing on it. This is the control.
  { id: 'quiet', phone: '705-555-0500', matchedKind: 'client', matchedId: 50, matchedName: 'Old Regular',
    lastMsgDirection: 'out', lastMsgAt: at(NOW - 9 * DAY), unread: { any: 0 } },
  // Snoozed until tomorrow, and it is unread and owed money. Still not now.
  { id: 'snoozed', phone: '705-555-0600', matchedKind: 'client', matchedId: 60, matchedName: 'Later',
    snoozedUntil: NOW + 20 * HOUR, lastMsgDirection: 'in', lastMsgAt: at(NOW - 5 * HOUR), unread: { any: 3 } },
  // Pinned. The operator asked for it at the top and gets it.
  { id: 'pinned', phone: '705-555-0700', matchedKind: 'client', matchedId: 70, matchedName: 'Pinned Co',
    pinned: true, lastMsgDirection: 'out', lastMsgAt: at(NOW - 6 * DAY), unread: { any: 0 } }
];

const FACTS = {
  sarah:    { owed: 285, owedLabel: money(285), jobInDays: 1, jobLabel: 'tomorrow', campaign: wave.byPhone.get('7055550101'), campaignReached: true },
  stranger: {},
  dave:     { campaign: wave.byPhone.get('7055550102'), campaignLost: true },
  priya:    { optedOut: true, campaign: wave.byPhone.get('7055550103'), campaignReached: true },
  damage:   { insightKind: 'damage', urgent: false },
  quiet:    {},
  snoozed:  { owed: 120, owedLabel: money(120) },
  pinned:   {}
};

const rows = threads.map((t) => {
  const sig = threadSignals(t, FACTS[t.id] || {}, NOW);
  return { t, sig, rank: rankThread(sig) };
});
const ordered = orderThreads(rows);
const order = ordered.map(r => r.t.id);
const scoreOf = (id) => rows.find(r => r.t.id === id).rank.score;
const wordsOf = (id) => rows.find(r => r.t.id === id).rank.reasons.map(x => x.label);
const idx = (id) => order.indexOf(id);

// ── The sentences ──
ok('the pin the operator asked for is first', order[0] === 'pinned', order.join(' > '));
ok('a damage report outranks everything that is not pinned',
  idx('damage') === 1, order.join(' > '));
// The brief's own sentence, as a test.
ok('an unread reply from a customer with a job tomorrow outranks an unread from a stranger',
  idx('sarah') < idx('stranger'), `${idx('sarah')} vs ${idx('stranger')}`);
ok('a stranger who just texted still beats an ordinary quiet thread',
  idx('stranger') < idx('quiet'), order.join(' > '));
ok('a text that never arrived is in the working set, not at the bottom',
  idx('dave') < idx('quiet'), order.join(' > '));
ok('someone who said STOP drops below the ordinary thread',
  idx('priya') > idx('quiet'), order.join(' > '));
ok('snoozed is last, unread and owed money notwithstanding',
  order[order.length - 1] === 'snoozed', order.join(' > '));
ok('nothing scored above the pin', scoreOf('pinned') > scoreOf('damage'));
ok('a snooze outweighs everything it is hiding', scoreOf('snoozed') < 0, String(scoreOf('snoozed')));
ok('a STOP outweighs the whole stack a STOP arrives with', scoreOf('priya') < 0, String(scoreOf('priya')));
{
  // Two instructions on one thread. Snooze subtracts more than a pin adds, so
  // on an ordinary thread "not today" wins — it is the later thought.
  const ordinary = { id: 'ps', matchedKind: 'client', matchedId: 7, pinned: true,
                     snoozedUntil: NOW + HOUR, lastMsgDirection: 'in',
                     lastMsgAt: at(NOW - HOUR), unread: { any: 1 } };
  const both = rankThread(threadSignals(ordinary, {}, NOW));
  ok('a pin the operator then snoozed sinks anyway', both.score < 0, String(both.score));
  // Deliberately NOT absolute: an urgent damage report can still climb out of
  // a snooze, and should — that is the one case where the app is allowed to
  // overrule "not today", and it is stated here so nobody reads the rule above
  // as a promise it does not make.
  const emergency = rankThread(threadSignals(ordinary, { insightKind: 'damage', urgent: true }, NOW));
  ok('but an urgent damage report still climbs out of one', emergency.score > 0, String(emergency.score));
}

// ── The words ──
// Every row the ranking lifted has to be able to say why, in words a person
// would use. This is the half that keeps the operator trusting the order.
{
  const w = wordsOf('sarah');
  ok('Sarah says she is waiting',      w.some(x => x.startsWith('waiting ')), w.join(' · '));
  ok('Sarah says the job is tomorrow', w.includes('job tomorrow'), w.join(' · '));
  ok('Sarah says what she owes',       w.includes('owes $285'), w.join(' · '));
  ok('Sarah says which blast she answered', w.includes('replied to Fall blast'), w.join(' · '));
  ok('and never says "unread" — the count already does', !w.includes('unread'), w.join(' · '));
}
eq('the stranger is named as a stranger', wordsOf('stranger')[0], 'unknown number · waiting 4m');
ok('Dave says the blast never reached him', wordsOf('dave').includes('didn’t arrive · Fall blast'), wordsOf('dave').join(' · '));
eq('Priya says it first and plainly', wordsOf('priya')[0], 'opted out');
ok('the damage row says damage', wordsOf('damage').includes('damage reported'), wordsOf('damage').join(' · '));
eq('the control row says nothing at all', wordsOf('quiet').length, 0);
ok('the pinned row does not spend a word on the pin glyph',
  !wordsOf('pinned').includes('pinned'), wordsOf('pinned').join(' · '));
// A blast member who has NOT replied still gets the context, quietly.
{
  const s = threadSignals(
    { id: 'z', phone: '705-555-0102', matchedKind: 'client', matchedId: 2,
      lastMsgDirection: 'out', lastMsgAt: at(NOW - 4 * DAY) },
    { campaign: wave.byPhone.get('7055550102') }, NOW);
  const r = rankThread(s);
  ok('a silent blast member is still marked as in it',
    r.reasons.some(x => x.label === 'in Fall blast'), r.reasons.map(x => x.label).join(' · '));
  ok('and being in it is worth almost nothing on its own', r.score <= 1, String(r.score));
}
// Red is reserved. Only the three facts that change what you are ALLOWED to
// do next may wear it.
{
  const reds = new Set();
  for (const r of rows) for (const x of r.rank.reasons) if (x.tone === 'red') reds.add(x.key);
  const list = [...reds].sort().join(',');
  ok('red is spent only on opt-out, non-delivery and trouble',
    list === 'opted-out,trouble,undelivered', list);
}

// ── The sort is total ──
// This list re-ranks every 30 seconds as ages escalate. Two equal rows must
// never swap past each other and lose the reader their place.
{
  const a = { t: { id: 'a' }, sig: { id: 'a', lastMs: 100 }, rank: { score: 5, reasons: [] } };
  const b = { t: { id: 'b' }, sig: { id: 'b', lastMs: 100 }, rank: { score: 5, reasons: [] } };
  const one = orderThreads([a, b]).map(r => r.t.id).join('');
  const two = orderThreads([b, a]).map(r => r.t.id).join('');
  eq('identical rows sort identically whatever order they arrive in', one, two);
  eq('and they break on id, not on luck', one, 'ab');
  eq('orderThreads does not mutate its input', orderThreads(rows) === rows, false);
}

// ═══════════════ 6. threadState — one state vocabulary ═══════════════════
{
  const s = (id) => threadState(rows.find(r => r.t.id === id).sig);
  eq('Sarah reads as unread',        s('sarah').unread, true);
  eq('Sarah is awaiting US',         s('sarah').awaitingUs, true);
  eq('Dave is awaiting THEM',        s('dave').awaitingThem, true);
  eq('Dave reads as undelivered',    s('dave').undelivered, true);
  eq('Priya reads as opted out',     s('priya').optedOut, true);
  eq('a snoozed thread is not awaiting us', s('snoozed').awaitingUs, false);
  eq('the control row is in no state at all',
    Object.values(s('quiet')).filter(Boolean).length, 1);   // awaitingThem only
}

// ═══════════════ 7. WIRING — what the runes must do ══════════════════════
// $derived inside a .svelte file cannot be executed here. These are the rules
// those derives have to obey, asserted against the source.
const COMMS = src('app/src/routes/Comms.svelte');
const CS = COMMS.slice(0, COMMS.indexOf('</script>'));
const CM = COMMS.slice(COMMS.indexOf('</script>'), COMMS.lastIndexOf('<style>'));
const CSS = COMMS.slice(COMMS.lastIndexOf('<style>'));

const TL = src('app/src/lib/comms/ThreadList.svelte');
const TLS = TL.slice(0, TL.lastIndexOf('</script>'));
const TLM = TL.slice(TL.lastIndexOf('</script>'), TL.lastIndexOf('<style>'));
const TLC = TL.slice(TL.lastIndexOf('<style>'));

// The route uses the shipped triage core rather than a second copy of it.
has('the route imports the triage core', CS, "from '../lib/comms/ui.js'");
has('the route ranks with rankThread',   CS, 'rankThread(sig)');
has('the route orders with orderThreads', CS, 'orderThreads(rows)');
has('the route builds signals from the shipped flattener', CS, 'threadSignals(t, facts, now)');
lacks('the route does not sort by hand in priority mode', CS, 'priority-sort');

// ONE reader of the delivery ladder.
has('the route asks campaigns.svelte.js what an outcome meant', CS, "import { outcomeMeta } from '../lib/campaigns.svelte.js'");
lacks('and never decides for itself', CS, "member.outcome === 'd'");
lacks('nor the other way',            CS, "member.outcome === 'u'");

// ONE phone key.
has('the route matches campaigns on the phone key', CS, "import { phoneKey } from '../lib/forms.js'");
has('and looks the thread up by it',                CS, 'byPhone.get(phoneKey(t.phone))');

// Opt-out: every stamp, and through the ONE leaf that reads them. The route
// used to test `t.smsOptOut || rec?.smsOptOut` inline, which was three of the
// four cases — it could not see a STOP recorded on this NUMBER under a
// different card. consent.js is the shared reading; the route asks it.
has('the row asks the consent leaf', CS, 'import { consentOf, consentSentence, reachOf } from ' + "'../lib/consent" + ".js'");
has('and hands it every stamp it needs', CS, 'record: rec, kind: t.matchedKind, phone: t.phone, thread: t,');
has('the blocked verdict comes back from it', CS, 'optedOut: reach.blocked');
has('and so does the carrier verdict',        CS, 'unreachable: !!reach.dead');
lacks('the route no longer decides consent itself', CS, "optedOut: !!(t.smsOptOut || rec?.smsOptOut)");
{
  // The leaf itself must still read all three, or "one place" just means the
  // bug moved.
  const CONSENT = src('app/src/lib/consent.js');
  has('the leaf reads the THREAD stamp', CONSENT, 'thread?.smsOptOut === true');
  has('and the CRM card stamp too',      CONSENT, 'record?.smsOptOut');
  has('and the carrier verdict',         CONSENT, 'record?.smsUnreachable');
}

// The index maps are built once, not per row — the whole point of the pass.
has('money is indexed per client once', CS, 'const owedByClient = $derived.by');
has('jobs are indexed per client once', CS, 'const nextJobByClient = $derived.by');
has('one pass builds the intel',        CS, 'const inboxIntel = $derived.by');
// The campaign walk must not ride the 30-second radar clock.
ok('the campaign walk is not re-run on the radar tick',
  /campaignMembership\(store\.campaigns,\s*\{\s*\n\s*now: Date\.now\(\)/.test(CS),
  'campaignMembership must take Date.now(), not radarClock');

// The order is the default.
has('priority is the default order', CS, "let sortMode = $state('priority')");
has('and the list applies it',       CS, 'const listThreads = $derived.by');
has('the deck renders the ordered list', CM, 'threads={listThreads}');
has('and the keyboard walks the same list', CS, 'const arr = listThreads;');

// The wave.
has('the wave is summarised', CS, 'const waveSummary = $derived.by');
has('the wave strip exists',  CM, 'class="wave"');
has('it reaches the campaign record', CM, 'onclick={() => openCampaign(waveSummary.id)}');
has('it can filter the list to itself', CS, 'function toggleWave()');
has('and it hands the inbox back',      CM, "'Show everything'");
has('a filter never outlives its wave', CS, 'if (waveFilter && !waveTally.has(waveFilter)) waveFilter = null;');
// The campaign carried across the deep link. Inert until a sender appends it,
// which is the point — the reader must land before the writer does.
has('the route reads &cmp= off the hash', CS, "const cmp = params.get('cmp');");
has('and replays it once the wave is knowable', CS, 'if (waveTally.has(pendingWave))');

// Undelivered reaches the header, and only when it is real.
has('the header can say what never arrived', CS, "label: 'Not delivered'");
has('and only when there is something to say', CS, 'undeliveredCount > 0');

// ── THE COVENANT ──
// Nothing in the inbox may contact anybody or book anything on its own.
for (const banned of ['setInterval(() => sendSMS', 'setTimeout(() => sendSMS',
                      'autoSend', 'autoBook', 'autoReply', 'quickScheduleJob(']) {
  lacks('the inbox never acts on its own: ' + banned, CS, banned);
}
has('booking from a row opens a form a human presses', CM, '<QuickScheduleModal');
has('and the markup says so where the form is mounted', CM, 'THE COVENANT');
// The one write a row makes directly is a status flip on a job — no send.
has('confirm is a single-field write', CS, "{ ...j, status: 'confirmed' }");
ok('the row triage sends nothing at all',
  !/function row(MarkRead|Book|Confirm|OpenRecord)[\s\S]{0,600}?sendSMS/.test(CS));

// ── ThreadList: the row carries the facts ──
has('the row takes the intel prop', TLS, 'intel = {}');
has('a row without intel behaves as before', TLS, 'const NO_INTEL = Object.freeze');
has('the why-line is rendered', TLM, 'class="th-why"');
has('from the ranking\'s own reasons', TLM, '{#each why as r (r.key)}');
has('the why-line has a red tone', TLC, '.why[data-tone="red"]');
// COMPACT density has no why-line, so the marks column must still be able to
// say "do not text this number".
has('a blocked number is marked in the trailing column', TLM, 'title="Opted out — texts to this number are blocked"');
has('so is a carrier-dead one', TLM, 'title="Carrier says this number cannot receive texts"');
has('so is a text that never arrived', TLM, 'title="The last campaign text to this number never arrived"');
has('and those marks are the only red in that column', TLC, '.th-glyph-stop { color: var(--red); }');
// Triage without opening: all five verbs reach the row.
for (const [verb, prop] of [['read', 'onMarkRead'], ['book', 'onBook'], ['confirm', 'onConfirm'], ['record', 'onOpenRecord']]) {
  has(`the row can ${verb}`, TLS, `${prop} = null`);
  has(`and ${verb} is routed through the one accelerator path`, TLS, `if (action === '${verb}')`);
}
has('snooze was already there', TLS, "if (action === 'snooze')");
has('the contextual verbs are keyboard-reachable', TLS, "if (k === 'b' || k === 'B')");
has('and the legend teaches them', TLM, '<kbd>b</kbd> book');
// The four verbs with no bulk form must never be routed through bulk().
has('bulk verbs are named', TLS, "const BULK_VERBS = new Set(['pin', 'snooze', 'resolve', 'archive'])");
has('and a selection only hijacks those', TLS, 'if (selectedIds.size && BULK_VERBS.has(action))');

// The swipe gesture is the shared one, and the commit verb does not wander.
has('the row swipe is ui.js\'s', TLS, "import { ts, fullTs, initials, isUnresponded, rowSwipe, longPress } from './ui.js'");
has('a full swipe still means the same thing on every row', TLM, "onCommit: (side) => accel(side === 'lead' ? 'pin' : 'archive', t)");
lacks('and the list did not grow a second gesture', TLS, 'function rowSwipe(');
// The tray can never rest past the commit line, on any phone.
has('the two-button tray is still capped under the commit line', TLC, '.th-zone.lead.two { width: min(150px, calc(40% - 12px)); }');

// ── Windowing, and being honest about it ──
has('the list renders a window', TLS, 'let windowN = $state(WINDOW_FIRST)');
has('the window is what is rendered', TLM, '{#each shown as t, i (t.id)}');
has('scrolling grows it', TLS, 'growWindow()');
has('the keyboard can walk past it', TLS, 'if (idx >= windowN) growWindow(idx + WINDOW_STEP)');
has('the tab stop is inside it', TLS, 'const activeIndex = $derived(shown.findIndex');
has('the scroll memory can reach past it', TLS, 'growWindow(Math.ceil(top / ROW_MIN_PX) + WINDOW_STEP)');
has('and the edge says the real number', TLM, 'Show {hiddenN} more');
// Say what it is, out loud, in the file — not a virtualiser.
has('the file does not claim to virtualise', TLS, 'GROWING WINDOW, not a recycling');
// The hover rail is not built on a device that cannot hover.
has('the mouse rail is not built for a thumb', TLM, '{#each (swipeOn ? [] : actsFor(t, it)) as a (a.key)}');
// The route must tell the list when the contents were replaced.
has('the route supplies a list key', CM, 'listKey={activeFolder');
has('and the window resets on it', TLS, '$effect(() => { listKey; windowN = WINDOW_FIRST; });');

// ── Carbon ──
for (const [file, name] of [[CSS, 'Comms'], [TLC, 'ThreadList']]) {
  lacks(`${name}: no gradients`, file, 'linear-gradient(90deg, rgba');
  lacks(`${name}: no uppercase labels`, file, 'text-transform: uppercase');
  lacks(`${name}: no letter-spacing shouting`, file, 'letter-spacing: 0.08em');
}
// New chrome only ever uses the two mandated breakpoints.
{
  const newBps = (CSS.match(/@media \(max-width: (\d+)px\)/g) || []);
  ok('Comms adds no breakpoint below 720 for the new chrome',
    CSS.includes('@media (max-width: 720px)'), newBps.join(' '));
  ok('ThreadList\'s new chrome is at 720',
    TLC.includes('@media (max-width: 720px)'));
}
// Hover fill is a real step, never the container's own fill.
has('the wave strip hover is the --bg-3 step', CSS, '.wave-main:hover { background: var(--bg-3); }');
has('and it is gated on a device that can hover', CSS, '@media (hover: hover) {\n    .wave-main:hover');
// A phone target is a thumb target.
has('the wave strip reaches 44px on a phone', CSS, 'min-height: 44px;');
has('so does the window edge', TLC, '.tl-more-btn { min-height: 44px; padding: 8px 12px; }');

// ═══════════════ 8. READING THE LIST ═════════════════════════════════════
// Two pure functions the inbox's LEGIBILITY now rests on, driven for real.

// ── matchParts: where the search hit, and the window around it ──
{
  const flat = (ps) => ps.map(p => (p.hit ? '[' + p.text + ']' : p.text)).join('');
  const hits = (ps) => ps.filter(p => p.hit).length;

  eq('a plain match is split around the term',
    flat(matchParts('Can you do the roof gutters?', 'roof')),
    'Can you do the [roof] gutters?');
  eq('matching is case-insensitive and keeps the ORIGINAL casing',
    flat(matchParts('ROOF tiles cracked', 'roof')), '[ROOF] tiles cracked');
  eq('every occurrence is marked, not just the first',
    hits(matchParts('roof over roof over roof', 'roof')), 3);

  // THE BUG THIS EXISTS FOR: a preview is one CSS-truncated line, so a hit
  // 200 characters in is a hit nobody ever sees. The window cuts from the
  // FRONT and says so with a leading ellipsis.
  {
    const long = 'x'.repeat(200) + 'ROOF is leaking';
    const ps = matchParts(long, 'roof');
    ok('a late hit is windowed from the front', ps[0].text === '\u2026' && !ps[0].hit, flat(ps).slice(0, 40));
    ok('and the hit survives the window', hits(ps) === 1);
    ok('the window is bounded', flat(ps).length < 200, String(flat(ps).length));
  }

  // Degrade honestly rather than throwing or inventing a mark.
  eq('empty text renders nothing at all', matchParts('', 'roof').length, 0);
  eq('no term is plain text', hits(matchParts('hello', '')), 0);
  eq('a term that is not there is plain text', hits(matchParts('hello', 'zz')), 0);
  eq('null-ish input is survivable', matchParts(null, null).length, 0);
}

// ── rankBand: the seam is RANK_RULES' own zero, not a tuned number ──
{
  eq('a positive score is work',        rankBand(1), 'work');
  eq('an ordinary read thread is not',  rankBand(0), 'rest');
  eq('and neither is a resolved one',   rankBand(-600), 'rest');
  eq('nor a garbage score',             rankBand(undefined), 'rest');
  eq('the bands have exactly two labels', Object.keys(RANK_BAND_LABEL).length, 2);
  eq('and the working one is named for the question the inbox answers',
    RANK_BAND_LABEL.work, 'Needs you');

  // The seam must agree with the ORDER: everything above the boundary in the
  // Fall-blast fixture must be work, everything below it must be rest, or the
  // heading would sit in the middle of a band.
  const banded = ordered.map(r => rankBand(r.rank.score));
  const firstRest = banded.indexOf('rest');
  ok('the seam is a single crossing, never interleaved',
    firstRest < 0 || !banded.slice(firstRest).includes('work'), banded.join(','));
}

// ── The list renders both, and only where they pay ──
has('the row asks ui.js where the search hit', TLS, "import { topReason, matchParts, rankBand, RANK_BAND_LABEL } from './ui.js'");
has('the route hands the row the answer', CS, 'const searchHits = $derived.by');
has('and never makes 200 rows re-derive it', CM, '{searchHits}');
has('the hit line is rendered', TLM, 'class="th-hit"');
has('with the term marked', TLM, '<mark class="th-mark">');
// MARKED IN PLACE wherever the row already shows the field that matched — a
// context line under a preview that repeats the same sentence is the row
// saying it twice, which is the noise this whole pass exists to remove.
has('the name is marked in place when the NAME matched', TLM, "hit.where === 'name'");
has('and the preview is marked in place when the MESSAGE matched', TLM, "hit.where === 'message' && density === 'comfy'");
has('so the extra line is only spent on what the row cannot show', TLM, 'hit.text && !previewParts');
// It still has to reach compact, which has no preview at all: `.th-line2` is
// the first thing INSIDE the comfy-only block, so the hit line standing above
// it is the proof that compact gets one too.
ok('the hit line is rendered at BOTH densities',
  TLM.indexOf('class="th-hit"') < TLM.indexOf('<div class="th-line2">'),
  'th-hit must sit above the comfy gate');
// The mark is a token, not a UA yellow and not a second weight.
has('the highlight is the accent fill', TLC, '.th-mark {\n    background: var(--accent-fill);');
lacks('and never a bare <mark> left to the browser', TLM, '<mark>');

// A folder-scoped search that finds nothing is never a dead end.
has('the route counts matches outside the folder', CS, 'const searchAllCount = $derived.by');
has('only when this folder came back empty',       CS, 'if (!term || filtered.length > 0');
has('and the empty state offers the way out',      TLM, 'Search all conversations ({searchAllCount})');
has('through the ONE place the folder ever changes', CM, "onSearchAll={() => setFolder('inbox')}");

// Sections: gated so a heading never costs a row it does not repay.
has('the priority order gets a seam', TLS, 'const showBands = $derived');
has('never while searching',          TLS, "sortMode === 'priority' && !searchTerm");
has('never on a short list',          TLS, 'threads.length >= SECTION_MIN');
has('never with an empty side',       TLS, 'workCount > 0 && workCount < threads.length');
has('and the recent-mode pinned rule still stands', TLS, "const showGroups = $derived(sortMode === 'recent'");
has('one heading renderer for both modes', TLM, '{sectionLabel(sect)}');

// `/` walks BOTH ways now.
has('the route hands the search field to the list', CS, "(e.key === 'ArrowDown' || e.key === 'Enter')");
has('by asking the list to focus its first row',    CS, 'threadListApi?.focusFirst()');
has('the list exposes exactly that',                TLS, 'export function focusFirst()');
has('and hands focus back off the top row',         TLS, "k === 'ArrowUp' && i === 0 && onFocusSearch");
// `k` must NOT hand back: a vim key that parks the cursor in a text input
// types the next `j` into the search box.
has('but the vim key does not', TLS, "if (k === 'k' || k === 'ArrowUp')   { own(); focusRow(i - 1); return; }");

// ═══ ONE FACT, SAID ONCE ═══
// A 375px row printing "new lead · waiting 3h" beside "waiting 3h", and
// "unhappy" above "unhappy", is what "I can't find any messages" meant.
{
  // A stranger who has waited 3h: the lead rule says the number, so the
  // waiting rule must not say it again — and must still carry its weight.
  const strangerSig = threadSignals(
    { id: 'x', phone: '+15551234567', matchedKind: 'unknown', unread: { any: 1 },
      lastMsgDirection: 'in', lastMsgAt: Date.now() - 3 * 3600_000 },
    {}, Date.now());
  const r = rankThread(strangerSig);
  const labels = r.reasons.map(x => x.label);
  ok('the lead chip carries the age', labels.some(l => /waiting/.test(l)), labels.join(' | '));
  eq('and only one chip mentions it', labels.filter(l => /waiting/.test(l)).length, 1);
  ok('the waiting weight is still counted',
    r.score >= 620 + 520, 'score ' + r.score + ' — lead 620 + waiting 520 must both be in it');

  // A matched client waiting the same 3h collects no lead bonus, so the
  // waiting rule is the ONLY one that can say it, and it must.
  const clientSig = threadSignals(
    { id: 'y', phone: '+15557654321', matchedKind: 'client', matchedId: 'c1',
      lastMsgDirection: 'in', lastMsgAt: Date.now() - 3 * 3600_000 },
    {}, Date.now());
  const cl = rankThread(clientSig).reasons.map(x => x.label);
  ok('a client still hears the waiting clock', cl.some(l => /^waiting /.test(l)), cl.join(' | '));
}
// The row's half of the same rule: the brain read and the why-line share a
// vocabulary by design, so the row drops any reason line 1 has already said.
has('the row dedupes the why-line against line 1', TLS, 'function whyFor(reasons, spoken)');
has('on the LABEL, which is what the reader compares', TLS, 'String(r.label).trim().toLowerCase() !== s');
has('and the row is what applies it', TLM, 'whyFor(it.reasons, insight?.label)');
// Never a clipped chip: the tablet band trims to two, the phone to one.
has('the tablet band trims the why-line to two', TLC, '.th-why > .why:nth-child(n+3) { display: none; }');

// ── The phone row shows ONE mark ──
// Four marks over a 25-character preview is what "it's just a big list" meant.
has('the phone is a density for this one purpose', TLS, 'const oneMark = $derived');
has('and it is the rule compact already used', TLM, 'oneMark ? compactLead(it.reasons) : null');
has('the second ask stands down',  TLM, 'oneMark ? null : secondAsk(insight)');
has('and the why-line with it',    TLM, 'oneMark ? [] : whyFor');

// ── Full bleed: the 66px the nested cards were taking ──
has('the phone deck stops padding', CSS, 'FULL BLEED. THE 66 MISSING PIXELS.');
// The conversation is full bleed TOO, and this is the stronger claim.
//
// The pane originally took a --s-4 floor back onto itself when the deck went
// full bleed, to preserve the gutter width the deck used to supply. Measured,
// that rendered the conversation 343px wide inside a 375px viewport — the same
// nested-inset defect that cost the thread list 66 of its 375 pixels, just
// moved one box inward. A gutter on the PANE narrows every bubble and buys
// nothing; bubble margins are where breathing room belongs.
//
// So the inset is now the notch and nothing else: env() alone, which is 0 on a
// phone without one and exactly the notch width on a phone with one. Both the
// parked rule and the [data-mobile-pane="convo"] rule must agree, or the pane
// changes width as it slides in.
has('the conversation is full bleed too — notch only, no --s-4 floor', CSS,
    'padding-inline: env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px)');
has('and the live pane agrees with the parked one', CSS,
    'padding-left: env(safe-area-inset-left, 0px)');
// The floor is GONE from the PANE, not merely overridden later in the sheet.
//
// Scoped to the .cell-convo rule bodies on purpose. `.comms-band` uses the
// same max(--s-4, env()) floor and SHOULD: that is the search field and the
// folder tabs, which would otherwise run to the bare edge of the glass. The
// rule being asserted is about the conversation pane only, so a whole-file
// grep for the string would fail on a neighbour that is behaving correctly —
// it did, which is how this comment came to exist.
{
  const convoRules = [...CSS.matchAll(/\.cell-convo\s*\{([^}]*)\}/g)].map((m) => m[1]);
  ok('the conversation pane declares its inset at all', convoRules.length >= 2,
     `found ${convoRules.length} .cell-convo rule bodies, expected the parked one and the live one`);
  const floored = convoRules.filter((b) => b.includes('max(var(--s-4)'));
  ok('and none of them floors the side inset at --s-4', floored.length === 0,
     `${floored.length} .cell-convo rule(s) still floor it — the pane renders 343px inside 375px`);
}

// ══ THE PHONE BAND IS ONE ROW ═══════════════════════════════════════════════
// Measured at 375x812, the band was 113px carrying three separate jobs: a
// full-width search field, a filled New button, and a rail of eleven folder
// tabs holding 834px of content behind a 343px window — six folders always
// off-screen, and which six depended on where the rail happened to be
// scrolled. The owner's word for the result was "hard to find shit".
//
// Now it is 53px: the folder NAMES itself and opens a sheet listing all
// eleven with their counts, and search and compose are icons on the same row.
// These assertions exist so nobody puts a second band back.
has('the phone names its folder instead of railing them', COMMS, 'class="folder-pick"');
has('and the sheet lists every folder, not a scrollable six', COMMS, 'class="fsheet-row"');
has('the rail is gone below 721px', CSS, '.folder-tabs { display: none; }');
has('search and compose share the folder row', COMMS, 'class="cmd-bar-acts"');
has('so the row that held them collapses', CSS, '.cmd-fold { display: none; }');
// Opening search must bring back the FIELD and nothing else — un-hiding
// .cmd-actions wholesale grew a second filled New button under the field.
has('opening search reveals the field alone', CSS,
    '.comms-band.searching :global(.cmd-actions > *:not(.search)) { display: none; }');
has('the pane stops being a card', TLC, ':global(.pane-threads) {\n      padding: 0 !important;');
has('the pane header leaves the phone (sort and select live in the folder sheet)', TLC, ':global(.pane-threads .panel-head) {\n      display: none !important;');
has('and the row owns the gutter the card used to supply', TLC, 'padding-left: max(14px, env(safe-area-inset-left, 0px));');

// Unread is one weight and one dot; the figure only speaks when it can say
// something the dot cannot.
has('the unread count is withheld at one', TLM, '{#if unreadN > 1}<span class="th-n"');
has('the dot still marks every unread row', TLM, '{#if unreadN > 0}<span class="avatar-dot"');
has('and the name still carries the weight', TLC, '.thread.unread .th-name { font-weight: 600; color: var(--ink-0); }');

// ═══════════════ 9. THE INBOX'S OWN HOLES ════════════════════════════════
// Six defects that were all the same defect: the route knew something and no
// surface said it.

// ── senderLabel: who sent this, when it was not you ──
// REAL CODE, executed. Every outbound message has carried a stamped sentBy
// and a sender provenance since the send function was written, and nothing
// in the app rendered either.
{
  const mine = 'sam@cwc-pro.local';
  eq('my own send says nothing',
    senderLabel({ sentBy: { uid: 'u1', email: mine, role: 'owner' } }, mine), '');
  eq('and case never makes it somebody else',
    senderLabel({ sentBy: { email: 'Sam@CWC-Pro.local' } }, mine), '');
  eq('a crew send is named from the account itself',
    senderLabel({ sentBy: { email: 'ben@cwc-pro.local', role: 'cleaner' } }, mine), 'Ben');
  eq('a dotted local-part becomes a name, not an id',
    senderLabel({ sentBy: { email: 'colin.b@cwc-pro.local' } }, mine), 'Colin b');
  // A client-written scheduled doc stamps the STRING 'v2-app'. A string is
  // not a person and must never be rendered as one.
  eq('a string sentBy is not a person',
    senderLabel({ sentBy: 'v2-app' }, mine), '');
  eq('and neither is a missing one', senderLabel({}, mine), '');
  // Provenance, said as what happened rather than as a code.
  eq('the day sheet says so',
    senderLabel({ sentBy: 'v2-app', sender: 'v2-daysheet' }, mine), 'from the day sheet');
  eq('so does a queued send that finally went',
    senderLabel({ sender: 'v2-offline-flush' }, mine), 'sent when signal returned');
  // The bubble already carries the campaign line; a second one is noise.
  eq('a campaign send adds nothing here',
    senderLabel({ sender: 'v2-campaign' }, mine), '');
  eq('no viewer email still names the sender',
    senderLabel({ sentBy: { email: 'jana@cwc-pro.local' } }), 'Jana');
  eq('garbage in is an empty string out', senderLabel(null, mine), '');
}

// ── A payment that landed is a NOTE, never a reason to answer sooner ──
{
  const base = { id: 'p1', lastMsgDirection: 'in', lastMsgAt: Date.now() - 10 * MIN };
  const paid = rankThread(threadSignals(base, { paidLabel: 'Paid $285' }, Date.now()));
  const plain = rankThread(threadSignals(base, {}, Date.now()));
  eq('the paid note costs the row nothing', paid.score, plain.score);
  ok('but the row says it', paid.reasons.some(r => r.key === 'paid' && r.label === 'paid $285'),
    paid.reasons.map(r => r.label).join(' | '));
  ok('and it never claims a weight', paid.reasons.find(r => r.key === 'paid')?.w === 0);
  ok('a row with no payment says nothing', !plain.reasons.some(r => r.key === 'paid'));
  // A note must never outrank a real reason for the one compact slot.
  const loud = rankThread(threadSignals(
    { ...base, matchedKind: 'unknown' }, { paidLabel: 'Paid $285', optedOut: true }, Date.now()));
  ok('and it never wins the one-phrase slot', topReason(loud.reasons).key !== 'paid',
    String(topReason(loud.reasons)?.key));
  // The compact row (and every phone row) filters notes out by their weight,
  // so the next note added to the ranking needs no edit in the list.
  has('the compact one-mark rule skips notes by weight', TLS, "!COMPACT_SKIP.has(r.key) && r.w !== 0");
}

// ── ONE HAPTIC GRAMMAR, AND THE LIST DOES NOT KEEP ITS OWN ──
// 8ms crossing the line where releasing would commit, 10ms committing, 12ms
// when a press-and-hold takes hold. Three numbers, one module: a second copy
// is how two rows in the same app start feeling different under the thumb.
has('the list ticks through the shared grammar', TLS,
  'import { haptic, HAPTIC } from ' + "'../haptics" + ".js'");
lacks('and keeps no raw vibrate of its own', TLS, 'navigator.vibrate');
lacks('nor a second definition of the tick', TLS, 'function haptic(');
has('so does the route', CS, 'import { haptic, HAPTIC } from ' + "'../lib/haptics" + ".js'");
lacks('and it spells no tick of its own either', CS, 'navigator.vibrate');

// ── READ STATE: a text you are looking at is a text you have read ──
has('the route can zero an open thread', CS, "markThreadRead");
has('on the one path that does it', CS, "} from '../lib/comms.svelte.js'");
has('and it re-asks when the tab comes back', CS, "document.addEventListener('visibilitychange', markOpenThreadRead)");
for (const cond of ["document.visibilityState !== 'visible'",
                    "isPhone && mobilePane !== 'convo'",
                    '!convoPinned']) {
  has('reading is only reading when: ' + cond, CS, cond);
}
// Marking a row read must not swap the conversation out from under the reader.
lacks('marking a row read is not opening it', CS, 'function rowMarkRead(t) {\n    if (!t || !(t.unread?.any > 0)) return;\n    selectThread(t.id);');
has('it calls the one write and nothing else', CS, 'markThreadRead(t.id);\n    toast.info(\'Marked read\');');

// ── THE COLD TEXT: consent first, then a thread that exists ──
has('the modal refuses on the SAME rule the composer uses', CS, 'if (newMsgConsent?.blocked)');
has('and says it in the shared sentence', CS, 'toast.error(consentSentence(newMsgConsent))');
has('the dead Send explains that too', CS, 'newMsgConsent?.blocked ? consentSentence(newMsgConsent)');
has('and is actually disabled by it', COMMS, '|| newMsgBlocked}');
has('the thread doc exists before the send', CS, ': await ensureThreadForPhone(newMsgTo);');
// ...and the sandbox never creates it, because ensureThreadForPhone is a real
// read plus a real write against the live project with no DEMO branch of its
// own. The id is the normalised number either way — the same one sendSMS
// computes — so the demo loses nothing by deriving it.
has('but the sandbox never writes a thread to production', CS,
  'id = DEMO\n          ? threadIdForPhone(normalizePhone(newMsgTo))');
has('and a refused write gets its own verb, never raw text', CS, "toast.error(actionFailed('open that conversation', e));");
has('and the open is synchronous after it', CS, 'if (id) openThread(id);');
lacks('no 400ms guess at when the snapshot will land', CS, 'setTimeout(() => openThread');
lacks('and no promise the pane cannot keep', CS, "toast.success('Sent · thread opening");
has('a send failure speaks the one sentence', CS, 'toast.error(e.message);');
lacks('never the raw carrier text', CS, "toast.error('Send failed: '");

// ── AN UNSENT REPLY, VISIBLE FROM THE LIST ──
has('the route reads the drafts index', CS, 'import { draftsIndex } from ' + "'../lib/comms/drafts" + ".js'");
has('and refreshes on both ways it can change', CS, "window.addEventListener('storage', readDrafts)");
has('including this tab writing one', CS, "window.addEventListener('comms:draft', readDrafts)");
lacks('the list never reads storage itself', TLS, 'localStorage.getItem');
has('the row takes them as a prop', TLS, 'drafts = {}');
has('but never marks the thread you have open, nor a search hit', TLM, "t.id !== activeId && !previewParts ? String(drafts[t.id] || '').trim() : ''");
has('the marker is the shared chip unit', TLM, 'class="why th-draft" data-tone="amber"');
has('and the draft becomes the preview', TLM, '{:else if draft}{draft}');

// ── A STAGED REMINDER — every thread's, and only a label ──
has('the folder is the collectionGroup set', CS, 'comms.scheduledThreadIds.has(t.id)');
lacks('not a walk of the one open thread', CS, "if (m.status === 'scheduled' && comms.activeThreadId)");
has('the counts use the same set', CS, 'if (comms.scheduledThreadIds.has(t.id)) out.scheduled++;');
has('a due reminder reaches the row', CS, 'const dueTexts = $derived.by');
has('and the row says it in words', TLM, 'Text due: {due}');
has('the empty state says who sends it', CS, 'Reminder · you send it');
// THE COVENANT, at the surface most likely to break it.
lacks('nothing in the route fires a staged text', CS, 'sendScheduled');
lacks('and nothing arms a timer that could', CS, 'setTimeout(() => sendSMS');

// ── A RUN IN FLIGHT ──
has('the inbox reads the send lease', CS, "import { readSendLease } from '../lib/campaigns.svelte.js'");
has('a live run is named', CS, "if (l.status === 'held') return l;");
has('and a run that stopped is a different sentence', CS, 'l.stale && l.since');
has('the strip is rendered', COMMS, 'class="wave run"');
has('it reaches the record', COMMS, 'onclick={() => openCampaign(sending.campaignId)}');
has('and it is never chrome', COMMS, '{#if sending}');
// READ-ONLY. The lease belongs to the composer; this route may not touch it.
for (const banned of ['acquireSendLease', 'releaseSendLease', 'writeLease', 'refreshLease']) {
  lacks('the inbox never writes the lease: ' + banned, CS, banned);
}
// The tick exists only so an expiry can flip the strip, and it is cleaned up.
has('the lease clock is cleared on unmount', CS, 'return () => clearInterval(h);');

// ── BACK IS ONE PRESS, ONE THING ──
has('a drill that ate the back press keeps it', CS, 'if (drillConsumedBack()) return;');
has('and landing back on our own stamped entry is not a close', CS, 'if (history.state && history.state.cwcComms) return;');

// ── A STAGED COMPOSE IS REPLAYED, NOT PASTED ──
has('the route takes what another surface staged', CS, 'const staged = takeStagedCompose(id);');
has('into the composer, once', CS, 'tick().then(() => convoPane?.prefillCompose(staged))');
has('on the ONE open path', CS, 'openConvo();\n    replayStaged(id);');
has('and on the deep link that arrives late', CS, 'replayStaged(t);');

// ── THE HEADER GETS THE FACTS THE ROW ALREADY HAD ──
has('the pane receives the intel entry', CM, 'intel={inboxIntel[comms.activeThreadId] || null}');
for (const field of ['owed: facts.owed', 'owedLabel: facts.owedLabel', 'jobLabel: facts.jobLabel',
                     'nextJob: job', 'paidLabel: facts.paidLabel', 'campaign: member',
                     'paidInvoiceId: facts.paidLabel ? (rp?.inv?.id ?? null) : null']) {
  has('and it carries ' + field.split(':')[0], CS, field);
}
// ONE computation of owed, ever.
eq('the invoice book is walked exactly once', (CS.match(/const owedByClient = \$derived/g) || []).length, 1);
ok('and the header reads that map, not a second walk',
  !/intel[\s\S]{0,200}store\.invoices\.reduce/.test(CS));
// THE SAME LAW FOR THE OTHER TWO BOOKS. The header's payment mark and the
// row's consent verdict are both whole-book searches, and the per-thread loop
// is the one place in this route where a whole-book search is a quarter of a
// million iterations on a 30-second clock. Each is indexed once, above the
// loop, and the shared rule (format.js, consent.js) is still the only rule.
has('the paid book is indexed once as well', CS, 'const paidByClient = $derived.by');
has('and the payment search is handed one client', CS,
  'recentPaymentFor(t.matchedId, paidByClient.get(t.matchedId) || []');
lacks('never the whole invoice book per thread', CS, 'recentPaymentFor(t.matchedId, store.invoices');
has('the stopped cards are indexed once', CS, 'const stoppedClients = $derived.by');
has('and consent scans only those', CS, 'clients: stoppedClients, leads: stoppedLeads');
lacks('never both whole books per thread', CS, 'clients: store.clients, leads: store.leads');
// A payment only speaks when there is no balance to speak about instead.
has('paid is only said when nothing is owed', CS, "if (facts.owed > 0) facts.owedLabel = money(facts.owed);\n      else if (rp) facts.paidLabel =");

// ── THE DEAD PROP IS GONE ──
lacks('the route no longer computes an all-jobs lifetime', CS, 'const ctxLifetime');
lacks('nor passes one to a rail that ignores it', COMMS, '{ctxLifetime}');

// ── What this file will not pretend ──
has('the suite admits it never saw a phone', src('app/scripts/inbox-triage.test.mjs'), 'UNVERIFIED ON A REAL DEVICE');

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(
  `\ninbox triage: ${pass} passed, ${fail} failed` +
  `\n  Fall-blast fixture: ${threads.length} threads, ${FALL.recipientRefs.length} roster refs, ` +
  `${wave.byPhone.size} resolved members` +
  `\n  order: ${order.join(' > ')}\n`
);
process.exit(fail ? 1 : 0);
