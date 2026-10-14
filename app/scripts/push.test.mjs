// Web Push core — the pure half of the closed-app channel, pinned.
//
// This suite grades functions/lib/push-core.js, the module functions/push-fns.js's
// sendPushToOwners and registerPush actually run — the same arrangement
// wipeguard.test.mjs has with functions/wipe-guard.js, and for the same
// reason: the logic that decides whether a phone buzzes at 3am must be
// testable without a Firestore, a push service, or a deployed function.
//
// WHAT IS PINNED, and why each one earns a section:
//   1. Quiet hours    the boundary contract (start inclusive, end exclusive,
//                     start===end disabled), the OVERNIGHT wrap, and the DST
//                     transitions — an America/Toronto window computed with a
//                     hardcoded UTC offset is wrong half the year, which is
//                     precisely the class of bug that only a date-pinned test
//                     catches.
//   2. Categories     default-ON semantics: a sub with no picks hears
//                     everything, a sub with picks hears exactly those.
//   3. Prune policy   404/410 = strike, third strike = delete, everything
//                     else = keep. A wrong 'delete' is a phone that silently
//                     stops buzzing forever; a wrong 'keep' is a fan-out loop
//                     paying for dead endpoints forever.
//   4. Payload shape  the contract with v2/public/sw.js's push handler:
//                     title/body cleaned (NO EMOJI — one voice with the SMS
//                     forward), data.id in notify.js's vocabulary, data.url
//                     same-origin-path-only.
//
//   5. Vocabulary     the client's PUSH_CATEGORIES (v2/src/lib/push.js, the
//                     toggles Settings renders) and the server's (the events
//                     that fan out) are the same list in the same order, so a
//                     toggle can never name an event nothing fires.
//
// Pure node, zero deps. Run: node v2/scripts/push.test.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_PUSH = path.join(HERE, '..', 'src', 'lib', 'push.js');
const {
  PUSH_CATEGORIES, DEFAULT_QUIET, DEFAULT_TZ,
  endpointDocId, hhmmToMinutes, normalizeQuiet, localMinutes,
  inQuietHours, normalizeCategories, wantsCategory,
  cleanLine, shapePushPayload, pruneDecision,
} = require('../../functions/lib/push-core.js');

let pass = 0, fail = 0;
const failures = [];
const sections = [];
function section(label) { sections.push(label); }

function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, Object.is(got, want) || JSON.stringify(got) === JSON.stringify(want),
     `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

// A UTC instant whose TORONTO wall clock reads h:m on a given date. Built by
// asking the implementation's own localMinutes to verify, but CONSTRUCTED
// independently: start from the date's UTC midnight, then scan offsets. This
// keeps the fixture honest — if Intl is broken the scan fails loudly rather
// than agreeing with the code under test by construction.
function torontoInstant(y, mo, d, h, mi) {
  // Toronto is UTC-5 or UTC-4; try both candidate instants and keep the one
  // whose Toronto rendering matches the requested wall clock.
  for (const offset of [4, 5]) {
    const ms = Date.UTC(y, mo - 1, d, h + offset, mi);
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Toronto', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(ms));
    const get = (t) => parts.find((p) => p.type === t)?.value;
    if (Number(get('year')) === y && Number(get('month')) === mo &&
        Number(get('day')) === d && Number(get('hour')) === h &&
        Number(get('minute')) === mi) return ms;
  }
  throw new Error(`no UTC instant renders ${y}-${mo}-${d} ${h}:${mi} in Toronto (nonexistent local time?)`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 · QUIET HOURS
// ═══════════════════════════════════════════════════════════════════════════

section('hh:mm parsing');
eq('21:00 parses', hhmmToMinutes('21:00'), 1260);
eq('07:00 parses', hhmmToMinutes('07:00'), 420);
eq('00:00 parses', hhmmToMinutes('00:00'), 0);
eq('23:59 parses', hhmmToMinutes('23:59'), 1439);
eq('9:30 (one-digit hour) parses', hhmmToMinutes('9:30'), 570);
eq('24:00 is refused', hhmmToMinutes('24:00'), null);
eq('21:60 is refused', hhmmToMinutes('21:60'), null);
eq('garbage is refused', hhmmToMinutes('nine pm'), null);
eq('empty is refused', hhmmToMinutes(''), null);
eq('undefined is refused', hhmmToMinutes(undefined), null);

section('normalizeQuiet — malformed falls back to the DEFAULT, never to "no quiet"');
eq('valid window kept', normalizeQuiet({ start: '22:30', end: '06:15' }), { start: '22:30', end: '06:15' });
eq('missing → default', normalizeQuiet(null), DEFAULT_QUIET);
eq('half-missing → default', normalizeQuiet({ start: '22:00' }), DEFAULT_QUIET);
eq('garbage start → default', normalizeQuiet({ start: '25:00', end: '06:00' }), DEFAULT_QUIET);
eq('numbers not strings → default', normalizeQuiet({ start: 21, end: 7 }), DEFAULT_QUIET);
eq('the default is 21:00–07:00', DEFAULT_QUIET, { start: '21:00', end: '07:00' });
eq('the default tz is Toronto', DEFAULT_TZ, 'America/Toronto');

section('overnight window 21:00–07:00 — the boundary contract, minute by minute');
const q = { start: '21:00', end: '07:00' };
// Mid-January: Toronto is solidly EST (UTC-5).
ok('20:59 delivers', !inQuietHours(torontoInstant(2026, 1, 15, 20, 59), q));
ok('21:00 exactly is quiet (start inclusive)', inQuietHours(torontoInstant(2026, 1, 15, 21, 0), q));
ok('23:59 is quiet', inQuietHours(torontoInstant(2026, 1, 15, 23, 59), q));
ok('00:00 is quiet (the wrap)', inQuietHours(torontoInstant(2026, 1, 16, 0, 0), q));
ok('03:00 is quiet', inQuietHours(torontoInstant(2026, 1, 16, 3, 0), q));
ok('06:59 is quiet', inQuietHours(torontoInstant(2026, 1, 16, 6, 59), q));
ok('07:00 exactly delivers (end exclusive)', !inQuietHours(torontoInstant(2026, 1, 16, 7, 0), q));
ok('noon delivers', !inQuietHours(torontoInstant(2026, 1, 16, 12, 0), q));

section('same-day window 09:00–17:00 (no wrap)');
const day = { start: '09:00', end: '17:00' };
ok('08:59 delivers', !inQuietHours(torontoInstant(2026, 1, 15, 8, 59), day));
ok('09:00 is quiet', inQuietHours(torontoInstant(2026, 1, 15, 9, 0), day));
ok('16:59 is quiet', inQuietHours(torontoInstant(2026, 1, 15, 16, 59), day));
ok('17:00 delivers', !inQuietHours(torontoInstant(2026, 1, 15, 17, 0), day));
ok('23:00 delivers', !inQuietHours(torontoInstant(2026, 1, 15, 23, 0), day));

section('start === end means NO quiet window');
const off = { start: '21:00', end: '21:00' };
ok('21:00 delivers', !inQuietHours(torontoInstant(2026, 1, 15, 21, 0), off));
ok('03:00 delivers', !inQuietHours(torontoInstant(2026, 1, 16, 3, 0), off));

section('malformed quiet falls back to the default window at run time');
ok('3am with garbage quiet is still quiet', inQuietHours(torontoInstant(2026, 1, 16, 3, 0), { start: 'zz', end: '07:00' }));
ok('noon with garbage quiet still delivers', !inQuietHours(torontoInstant(2026, 1, 16, 12, 0), { start: 'zz', end: '07:00' }));
ok('3am with NO quiet field is quiet (default)', inQuietHours(torontoInstant(2026, 1, 16, 3, 0), undefined));

section('DST — spring forward (2026-03-08, 02:00 EST → 03:00 EDT in Toronto)');
// The UTC offset changes from -5 to -4 during the night INSIDE the quiet
// window. A hardcoded-offset implementation puts these instants an hour off.
ok('01:59 EST that night is quiet', inQuietHours(torontoInstant(2026, 3, 8, 1, 59), q));
ok('03:00 EDT (one UTC-minute later) is quiet', inQuietHours(torontoInstant(2026, 3, 8, 3, 0), q));
ok('06:59 EDT is quiet', inQuietHours(torontoInstant(2026, 3, 8, 6, 59), q));
ok('07:00 EDT delivers', !inQuietHours(torontoInstant(2026, 3, 8, 7, 0), q));
// The same UTC instant as Toronto's 07:00 EDT is 11:00 UTC; under the OLD
// EST offset it would read 06:00 — still quiet. Pin the wall-clock read.
eq('localMinutes reads 07:00, not 06:00, after the spring jump',
   localMinutes(torontoInstant(2026, 3, 8, 7, 0), 'America/Toronto'), 420);

section('DST — fall back (2026-11-01, 02:00 EDT → 01:00 EST in Toronto)');
// The night is 25 hours long; the whole doubled 01:xx hour is inside
// 21:00–07:00 and must stay quiet on BOTH sides of the transition.
const beforeFallBack = Date.UTC(2026, 10, 1, 5, 30);  // 01:30 EDT (UTC-4)
const afterFallBack = Date.UTC(2026, 10, 1, 6, 30);   // 01:30 EST (UTC-5) — same wall clock again
eq('01:30 EDT reads 90 minutes', localMinutes(beforeFallBack, 'America/Toronto'), 90);
eq('01:30 EST (an hour of UTC later) reads 90 minutes again', localMinutes(afterFallBack, 'America/Toronto'), 90);
ok('first 01:30 is quiet', inQuietHours(beforeFallBack, q));
ok('second 01:30 is quiet', inQuietHours(afterFallBack, q));
ok('07:00 EST that morning delivers', !inQuietHours(torontoInstant(2026, 11, 1, 7, 0), q));

// ═══════════════════════════════════════════════════════════════════════════
// 2 · CATEGORY FILTERING
// ═══════════════════════════════════════════════════════════════════════════

section('normalizeCategories — stored shape');
eq('the vocabulary is sms/lead/money/quote/brief, in display order', PUSH_CATEGORIES, ['sms', 'lead', 'money', 'quote', 'brief']);
eq('a real subset is kept', normalizeCategories(['sms', 'money']), ['sms', 'money']);
eq('a single pick is kept', normalizeCategories(['lead']), ['lead']);
eq('unknown strings are dropped', normalizeCategories(['sms', 'fax']), ['sms']);
eq('all five stores null (default-on survives new categories)', normalizeCategories(['sms', 'lead', 'money', 'quote', 'brief']), null);
eq('the four from before the brief are a real list now', normalizeCategories(['sms', 'lead', 'money', 'quote']), ['sms', 'lead', 'money', 'quote']);
// A phone that picked the three pre-quote categories explicitly stored a
// list, and a list is a list: it does not hear 'quote' until re-saved. The
// Settings client sends null for "everything on", so only a phone that had
// already deselected something is in this state, and honestly so.
eq('the three legacy picks are now a real subset', normalizeCategories(['sms', 'lead', 'money']), ['sms', 'lead', 'money']);
ok('a null-stored sub hears the new category', wantsCategory({ categories: null }, 'quote'));
ok('the legacy three-pick sub does not hear quote', !wantsCategory({ categories: ['sms', 'lead', 'money'] }, 'quote'));
eq('empty array stores null', normalizeCategories([]), null);
eq('non-array stores null', normalizeCategories('sms'), null);
eq('duplicates collapse', normalizeCategories(['sms', 'sms']), ['sms']);

section('wantsCategory — default-ON');
ok('no categories field hears everything', wantsCategory({}, 'money'));
ok('null categories hears everything', wantsCategory({ categories: null }, 'sms'));
ok('empty array hears everything', wantsCategory({ categories: [] }, 'lead'));
ok('a pick hears its pick', wantsCategory({ categories: ['sms'] }, 'sms'));
ok('a pick does NOT hear the others', !wantsCategory({ categories: ['sms'] }, 'lead'));
ok('two picks hear both', wantsCategory({ categories: ['lead', 'money'] }, 'money'));
ok('two picks exclude the third', !wantsCategory({ categories: ['lead', 'money'] }, 'sms'));

// ═══════════════════════════════════════════════════════════════════════════
// 3 · PRUNE POLICY
// ═══════════════════════════════════════════════════════════════════════════

section('pruneDecision — three GONE strikes, then out');
eq('success clears strikes', pruneDecision(201, 2), { action: 'ok', failCount: 0 });
eq('200 also clears', pruneDecision(200, 1), { action: 'ok', failCount: 0 });
eq('first 410 is a strike', pruneDecision(410, 0), { action: 'fail', failCount: 1 });
eq('second 410 is a strike', pruneDecision(410, 1), { action: 'fail', failCount: 2 });
eq('third 410 deletes', pruneDecision(410, 2), { action: 'delete', failCount: 3 });
eq('404 counts like 410', pruneDecision(404, 2), { action: 'delete', failCount: 3 });
eq('a pile of prior strikes still deletes', pruneDecision(410, 9), { action: 'delete', failCount: 10 });
eq('429 is not the subscriber\'s fault — keep, no strike', pruneDecision(429, 2), { action: 'keep', failCount: 2 });
eq('500 keeps', pruneDecision(500, 2), { action: 'keep', failCount: 2 });
eq('413 (our payload too big) keeps', pruneDecision(413, 0), { action: 'keep', failCount: 0 });
eq('undefined status (network timeout) keeps', pruneDecision(undefined, 1), { action: 'keep', failCount: 1 });
eq('garbage prior failCount is treated as zero', pruneDecision(410, NaN), { action: 'fail', failCount: 1 });
eq('negative prior failCount is treated as zero', pruneDecision(410, -3), { action: 'fail', failCount: 1 });

// ═══════════════════════════════════════════════════════════════════════════
// 4 · PAYLOAD SHAPING — the contract with sw.js
// ═══════════════════════════════════════════════════════════════════════════

section('cleanLine — no emoji, one line, honest clipping');
eq('plain text passes through', cleanLine('Jane Doe: can we do friday?', 80), 'Jane Doe: can we do friday?');
eq('emoji are stripped', cleanLine('Thanks! \u{1F600}\u{1F44D}', 80), 'Thanks!');
eq('checkmark-class symbols are stripped', cleanLine('done \u{2705} ok', 80), 'done ok');
eq('accented names survive', cleanLine('Chloé Côté paid', 80), 'Chloé Côté paid');
eq('newlines collapse to a space', cleanLine('line one\nline two', 80), 'line one line two');
eq('control chars collapse', cleanLine('a\u0000b	c', 80), 'a b c');
ok('long text is clipped with an ellipsis', cleanLine('x'.repeat(300), 180).length === 180);
ok('...and ends in dots', cleanLine('x'.repeat(300), 180).endsWith('...'));
eq('null is empty', cleanLine(null, 80), '');

section('shapePushPayload — what sw.js receives');
{
  const p = shapePushPayload('sms', 'Jane Doe', 'can we move friday?', { id: 'thread:15551234567', url: '/comms' });
  eq('title rides through', p.title, 'Jane Doe');
  eq('body rides through', p.body, 'can we move friday?');
  eq('category rides through', p.category, 'sms');
  eq('data.id speaks notify.js vocabulary untouched', p.data.id, 'thread:15551234567');
  eq('data.url rides through', p.data.url, '/comms');
  // The wire format is JSON — the roundtrip must be lossless.
  eq('JSON roundtrip is lossless', JSON.parse(JSON.stringify(p)), p);
}
{
  const p = shapePushPayload('lead', '', '', null);
  eq('empty title becomes the generic headline', p.title, 'New activity');
  eq('empty body stays empty', p.body, '');
  eq('missing data → id null', p.data.id, null);
  eq('missing data → url /', p.data.url, '/');
}
{
  const p = shapePushPayload('money', 'Payment received', 'Invoice 118 paid $11074.00 by card.', { id: 'invoice:118', url: '/invoices' });
  eq('money payload keeps its id', p.data.id, 'invoice:118');
  eq('money payload keeps its url', p.data.url, '/invoices');
}
{
  // The app is a HASH router: the only url that lands on a thread from a
  // closed phone is the '/#/...' form, and shaping must not strip or refuse
  // it (it begins with one slash, not two).
  const p = shapePushPayload('sms', 'Jane Doe', 'hi', { id: 'thread:15551234567', url: '/#/comms?t=%2B15551234567' });
  eq('a hash-router url survives shaping', p.data.url, '/#/comms?t=%2B15551234567');
  const q = shapePushPayload('quote', 'Quote 1013 accepted by Blair', 'Total $960.50.', { id: 'quote:1013', url: '/#/quotes?id=1013' });
  eq('quote is a real category', q.category, 'quote');
  eq('quote payload keeps its id', q.data.id, 'quote:1013');
  eq('quote payload keeps its hash url', q.data.url, '/#/quotes?id=1013');
}

section('shapePushPayload — a payload is not a place to trust a string');
eq('protocol-relative url is refused', shapePushPayload('sms', 't', 'b', { url: '//evil.example' }).data.url, '/');
eq('absolute url is refused', shapePushPayload('sms', 't', 'b', { url: 'https://evil.example' }).data.url, '/');
eq('non-string url is refused', shapePushPayload('sms', 't', 'b', { url: 42 }).data.url, '/');
eq('non-string id is nulled', shapePushPayload('sms', 't', 'b', { id: { $ne: 1 } }).data.id, null);
ok('a huge id is capped', shapePushPayload('sms', 't', 'b', { id: 'x'.repeat(9000) }).data.id.length === 200);
eq('an unknown category grades as sms', shapePushPayload('fax', 't', 'b', {}).category, 'sms');
eq('emoji in the title are stripped (one voice with the SMS forward)',
   shapePushPayload('sms', '\u{1F6A8} Jane', 'hi', {}).title, 'Jane');

section('endpointDocId — stable upsert identity');
{
  const a = endpointDocId('https://fcm.googleapis.com/fcm/send/abc123');
  const b = endpointDocId('https://fcm.googleapis.com/fcm/send/abc123');
  const c = endpointDocId('https://fcm.googleapis.com/fcm/send/abc124');
  ok('same endpoint, same doc', a === b);
  ok('different endpoint, different doc', a !== c);
  ok('64 hex chars (sha256)', /^[0-9a-f]{64}$/.test(a));
  eq('empty endpoint has no id', endpointDocId(''), null);
  eq('non-string endpoint has no id', endpointDocId(undefined), null);
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 · VOCABULARY — client and server say the same four words
// ═══════════════════════════════════════════════════════════════════════════

section('PUSH_CATEGORIES — v2/src/lib/push.js matches functions/push-core.js');
{
  // push.js imports browser modules, so it is read as text: the keys inside
  // its `export const PUSH_CATEGORIES = Object.freeze([ ... ])` block, in
  // source order.
  const src = fs.readFileSync(CLIENT_PUSH, 'utf8');
  const block = /export const PUSH_CATEGORIES = Object\.freeze\(\[([\s\S]*?)\]\);/.exec(src);
  ok('push.js declares PUSH_CATEGORIES', !!block);
  const clientKeys = block ? [...block[1].matchAll(/key:\s*'([a-z]+)'/g)].map((m) => m[1]) : [];
  eq('client keys equal server keys, same order', clientKeys, [...PUSH_CATEGORIES]);
  const labels = block ? [...block[1].matchAll(/label:\s*'([^']+)'/g)].map((m) => m[1]) : [];
  eq('every client category carries a label', labels.length, PUSH_CATEGORIES.length);
  const whats = block ? [...block[1].matchAll(/what:\s*'([^']+)'/g)].map((m) => m[1]) : [];
  eq('every client category says what fires it', whats.length, PUSH_CATEGORIES.length);
  ok('the quote toggle says what it is for', whats.some((w) => /accepted or declined a quote/.test(w)));
}

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nweb push core: ${pass} passed, ${fail} failed  (${sections.length} sections)\n`);
process.exit(fail ? 1 : 0);
