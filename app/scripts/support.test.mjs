// ═══════════════════════════════════════════════════════════════════════════
// THE SUPPORT-ACCESS CONTRACT SUITE — one assertion per promise.
// ═══════════════════════════════════════════════════════════════════════════
//
// Run: node v2/scripts/support.test.mjs        (or from v2/: node scripts/support.test.mjs)
//
// WHAT THIS SUITE IS FOR, AND WHY IT IS SHAPED LIKE THIS
// ─────────────────────────────────────────────────────
// `docs/control-plane.md` §5.3 lists ten things the platform must not be able
// to do to a tenant, and says most of them should be IMPOSSIBLE rather than
// merely LOGGED — "a logged capability is still a capability a bad day or a
// compromised session can use." A promise written in a design document decays.
// A promise with a test named after it says, on the day someone adds a
// convenient send path to close a ticket faster, exactly which commitment they
// just broke:
//
//     FAIL  covenant.no-customer-contact — campaigns are writable under write:records
//
// That is a sentence nobody argues with at 6pm on a Friday, which is the only
// time it matters.
//
// THE THREE THINGS IT WATCHES
//   1. THE COVENANT AND THE OTHER NINE. pathPolicy() is the only function in
//      the system that says yes, so every prohibition is expressible as an
//      assertion over it, including the ones that must survive break-glass.
//   2. THE MIRROR. `functions/support.js` and `v2/src/lib/supportAccess.svelte.js`
//      carry the same vocabulary in two module systems. If the words on the
//      owner's consent screen and the scopes the token actually opens ever
//      drift, the consent is worthless. The suite compares them value by value.
//   3. THE EXPORT'S UNCONDITIONALITY, asserted structurally rather than by
//      behaviour: `exportAuthorization` is checked for arity AND its source is
//      grepped for the words that would mean somebody consulted money.
//
// Pure node, zero deps, no network, no Firestore, no credentials.
// ═══════════════════════════════════════════════════════════════════════════

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');

const S = require(path.join(REPO, 'functions', 'support.js'));
const C = await import(
  'file://' + path.join(REPO, 'v2', 'src', 'lib', 'supportAccess.svelte.js').replace(/\\/g, '/')
);

let pass = 0, fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond) { pass++; return true; }
  fail++;
  failures.push(name + (detail ? ' — ' + detail : ''));
  return false;
}
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  return ok(name, g === w, g === w ? '' : `got ${g}, want ${w}`);
}
function section(t) { console.log('\n' + t); }

const NOW = Date.parse('2026-08-02T12:00:00.000Z');
const liveGrant = (over = {}) => ({
  scopes: ['read:records'],
  readOnly: true,
  grantedAt: new Date(NOW - 60_000).toISOString(),
  lastAccessAt: new Date(NOW - 60_000).toISOString(),
  expiresAt: new Date(NOW + 60 * 60_000).toISOString(),
  revokedAt: null,
  breakGlass: false,
  ...over
});

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE TEN PROMISES (docs/control-plane.md §5.3)
// Each test is NAMED AFTER THE PROMISE IT KEEPS.
// ═══════════════════════════════════════════════════════════════════════════
section('1 · the promises');

// §5.3.3 — THE COVENANT. The one that ends the product if it is ever broken.
{
  const full = liveGrant({ scopes: ['read:records', 'write:records'], readOnly: false });
  for (const send of ['campaigns', 'chase', 'sendQueue', 'templates']) {
    const w = S.pathPolicy(send, 'write', full, NOW);
    ok(`covenant.no-customer-contact — ${send} is not writable under write:records`,
       !w.allow && w.promise === S.PROMISES.COVENANT, w.promise || 'ALLOWED');
    const r = S.pathPolicy(send, 'read', full, NOW);
    ok(`covenant.no-customer-contact — ${send} is not even readable`,
       !r.allow && r.promise === S.PROMISES.COVENANT, r.promise || 'ALLOWED');
  }
  // And under break-glass, which is the version that matters at 3am.
  const bg = liveGrant({ scopes: ['read:records', 'write:records'], readOnly: false, breakGlass: true });
  const bgSend = S.pathPolicy('campaigns', 'write', bg, NOW);
  ok('covenant.no-customer-contact — break-glass does not open a send path',
     !bgSend.allow && bgSend.promise === S.PROMISES.COVENANT, bgSend.promise || 'ALLOWED');
}

// §5.3.4 — money redirection is not an action that exists.
{
  const full = liveGrant({ scopes: ['read:records', 'write:records'], readOnly: false });
  for (const key of ['settings.business', 'settings.stripe', 'settings.etransfer', 'settings.twilio']) {
    const w = S.pathPolicy(key, 'write', full, NOW);
    ok(`money.no-payment-identity-change — ${key} is not writable`,
       !w.allow && w.promise === S.PROMISES.PAYMENT_IDENTITY, w.promise || 'ALLOWED');
  }
  ok('money.no-payment-identity-change — but reading it IS allowed (a wrong descriptor is a real support call)',
     S.pathPolicy('settings.business', 'read', full, NOW).allow);
}

// §5.3.5 — the ledger cannot be edited by the party it records.
{
  const full = liveGrant({ scopes: ['read:records', 'write:records'], readOnly: false, breakGlass: true });
  for (const led of ['supportHistory', 'supportGrants', 'opsLog']) {
    const w = S.pathPolicy(led, 'write', full, NOW);
    ok(`ledger.append-only-server-only — ${led} is not writable, break-glass included`,
       !w.allow && w.promise === S.PROMISES.LEDGER_APPEND_ONLY, w.promise || 'ALLOWED');
  }
}

// §5.3.1 — no read without a live grant. The default state is nothing.
{
  const none = S.pathPolicy('clients', 'read', null, NOW);
  ok('consent.no-read-without-grant — no grant means no rows',
     !none.allow && none.promise === S.PROMISES.NO_READ_WITHOUT_GRANT, none.promise || 'ALLOWED');
  const diagOnly = liveGrant({ scopes: ['read:diagnostics'] });
  const r = S.pathPolicy('clients', 'read', diagOnly, NOW);
  ok('consent.no-read-without-grant — read:diagnostics does not reach customer records',
     !r.allow && r.promise === S.PROMISES.NO_READ_WITHOUT_GRANT, r.promise || 'ALLOWED');
  ok('consent.no-read-without-grant — read:diagnostics does reach counts',
     S.pathPolicy('counts', 'read', diagOnly, NOW).allow);
}

// §5.3.2 — a write is a separate escalation, never a bundled one.
{
  const readOnly = liveGrant({ scopes: ['read:records'], readOnly: true });
  const w = S.pathPolicy('clients', 'write', readOnly, NOW);
  ok('consent.no-write-without-escalation — a read grant cannot write',
     !w.allow && w.promise === S.PROMISES.READ_ONLY, w.promise || 'ALLOWED');

  const mislabelled = liveGrant({ scopes: ['read:records'], readOnly: false });
  const w2 = S.pathPolicy('clients', 'write', mislabelled, NOW);
  ok('consent.no-write-without-escalation — readOnly:false without write:records still cannot write',
     !w2.allow && w2.promise === S.PROMISES.NO_WRITE_WITHOUT_CONSENT, w2.promise || 'ALLOWED');

  const blind = liveGrant({ scopes: ['write:records'], readOnly: false });
  const w3 = S.pathPolicy('clients', 'write', blind, NOW);
  ok('consent.no-write-without-matching-read — nobody writes into a book they cannot see',
     !w3.allow && w3.promise === S.PROMISES.NO_BLIND_WRITE, w3.promise || 'ALLOWED');
}

// A third party's words get their own consent, their own clock, and no
// emergency override.
{
  const records = liveGrant({ scopes: ['read:records'] });
  const c = S.pathPolicy('threads', 'read', records, NOW);
  ok('consent.comms-is-its-own-scope — read:records does not open message bodies',
     !c.allow && c.promise === S.PROMISES.COMMS_NEEDS_ITS_OWN, c.promise || 'ALLOWED');

  const comms = liveGrant({ scopes: ['read:comms'] });
  ok('consent.comms-is-its-own-scope — read:comms does open them', S.pathPolicy('threads', 'read', comms, NOW).allow);

  const bgComms = liveGrant({ scopes: ['read:comms'], breakGlass: true });
  const bgc = S.pathPolicy('threads', 'read', bgComms, NOW);
  ok('breakglass.never-reaches-a-third-party — no emergency opens a customer\'s words',
     !bgc.allow && bgc.promise === S.PROMISES.BREAKGLASS_NO_COMMS, bgc.promise || 'ALLOWED');
  ok('breakglass.never-reaches-a-third-party — the class table cannot even name read:comms',
     !Object.values(S.BREAK_GLASS_CLASSES).some((c2) => c2.scopes.includes('read:comms')));
}

// Deny by default. A collection added to the product next year and forgotten
// here must fail closed.
{
  const full = liveGrant({ scopes: ['read:records', 'write:records'], readOnly: false });
  for (const unknown of ['someNewCollection', '', 'clients/../campaigns', 'CLIENTS']) {
    const r = S.pathPolicy(unknown, 'read', full, NOW);
    ok(`policy.deny-by-default — "${unknown}" is denied`,
       !r.allow && r.promise === S.PROMISES.UNKNOWN_RESOURCE, r.promise || 'ALLOWED');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE CLOCK — expiry, idle, revocation, and the absence of extension
// ═══════════════════════════════════════════════════════════════════════════
section('2 · the clock');

eq('a fresh grant is live', S.grantState(liveGrant(), NOW), 'live');
eq('past its expiry it is expired', S.grantState(liveGrant(), NOW + 61 * 60_000), 'expired');
eq('revoked outranks everything', S.grantState(liveGrant({ revokedAt: new Date(NOW).toISOString() }), NOW), 'revoked');
eq('15 minutes with nothing happening closes it', S.grantState(liveGrant(), NOW + 16 * 60_000), 'idle');
eq('a grant with no clock is not a grant', S.grantState(liveGrant({ expiresAt: null }), NOW), 'expired');
eq('a grant with a garbage clock is not a grant', S.grantState(liveGrant({ expiresAt: 'soon' }), NOW), 'expired');

ok('an expired grant denies reads it would otherwise allow', (() => {
  const g = liveGrant();
  const r = S.pathPolicy('clients', 'read', g, NOW + 61 * 60_000);
  return !r.allow && r.promise === S.PROMISES.EXPIRED;
})());

// LAW 2: nothing extends. Asserted as the ABSENCE of a capability, because a
// silent slide is the specific failure the design exists to prevent.
{
  const desk = S.makeSupportDesk({
    db: { collection: () => ({ doc: () => ({ id: 'x' }) }), runTransaction: async () => {} },
    auth: { createCustomToken: async () => 't' },
    now: () => NOW,
    platformServiceAccount: 'ops@example.iam.gserviceaccount.com'
  });
  const verbs = Object.keys(desk);
  ok('clock.nothing-extends — the desk exposes no extend/renew/prolong verb',
     !verbs.some((v) => /extend|renew|prolong|bump|refresh/i.test(v)), verbs.join(','));
  ok('clock.nothing-extends — "until revoked" is not an offered duration',
     S.GRANT_DURATIONS_MIN.every((m) => Number.isFinite(m) && m > 0 && m <= 480));
}

// Silence is not consent. There is no edge from pending to any access state.
{
  const req = { state: 'pending', expiresAt: new Date(NOW + S.REQUEST_TTL_MS).toISOString() };
  eq('an unanswered request is pending', S.requestState(req, NOW), 'pending');
  eq('an unanswered request lapses — it never ripens', S.requestState(req, NOW + S.REQUEST_TTL_MS + 1), 'expired');
  eq('72 hours is the request lifetime', S.REQUEST_TTL_MS, 72 * 60 * 60 * 1000);
}

// ═══════════════════════════════════════════════════════════════════════════
// 3 · THE REQUEST PARSER — refuses rather than trims
// ═══════════════════════════════════════════════════════════════════════════
section('3 · the request');

const parse = (b) => S.parseAccessRequest(b, NOW);
const good = { reason: 'invoice 118 total disagrees with its line items', scopes: ['read:records'], minutes: 120, requestedBy: 'sam@crewdocket.com' };

ok('a well-formed request parses', parse(good).ok);
ok('a one-word reason is refused', !parse({ ...good, reason: 'bug' }).ok);
ok('no scope is refused', !parse({ ...good, scopes: [] }).ok);
ok('an invented scope is refused', !parse({ ...good, scopes: ['read:everything'] }).ok);
ok('a free-form duration is refused', !parse({ ...good, minutes: 10080 }).ok);
ok('8h of message access is REFUSED, not silently trimmed to 30m',
   !parse({ reason: 'looking into a delivery complaint from a customer', scopes: ['read:comms'], minutes: 480, requestedBy: 'sam' }).ok);
ok('read:comms cannot be bundled with anything',
   !parse({ ...good, scopes: ['read:records', 'read:comms'], minutes: 30 }).ok);
ok('write without its matching read is refused at parse time',
   !parse({ ...good, scopes: ['write:records'], minutes: 30 }).ok);
ok('write WITH its matching read parses',
   parse({ ...good, scopes: ['read:records', 'write:records'], minutes: 30 }).ok);
ok('a parsed request starts pending with an expiry', (() => {
  const r = parse(good);
  return r.ok && r.request.state === 'pending' && Date.parse(r.request.expiresAt) === NOW + S.REQUEST_TTL_MS;
})());

// ═══════════════════════════════════════════════════════════════════════════
// 4 · BREAK-GLASS — louder, shorter, narrower
// ═══════════════════════════════════════════════════════════════════════════
section('4 · break-glass');

{
  const bgOk = { class: 'lockout', justification: 'owner locked out since 06:40, cannot reach the grant screen at all', actor: 'sam' };
  ok('a justified lockout parses', S.parseBreakGlass(bgOk, NOW).ok);
  ok('"urgent" is not a justification', !S.parseBreakGlass({ ...bgOk, justification: 'urgent' }, NOW).ok);
  ok('an invented class is refused', !S.parseBreakGlass({ ...bgOk, class: 'because' }, NOW).ok);
  ok('the dataloss class demands the tenant short code',
     !S.parseBreakGlass({ class: 'dataloss', justification: 'jobs array shrinking on every write since 05:10 this morning', actor: 'sam' }, NOW).ok);

  const p = S.parseBreakGlass(bgOk, NOW);
  ok('breakglass.shorter-than-consent — lockout is capped at 60 minutes', p.ok && p.breakGlass.minutes === 60);
  ok('breakglass.narrower-than-consent — lockout opens diagnostics only',
     p.ok && p.breakGlass.scopes.length === 1 && p.breakGlass.scopes[0] === 'read:diagnostics');
  ok('breakglass.justification-is-verbatim — it is carried, not summarised',
     p.ok && p.breakGlass.justification === bgOk.justification);

  const dl = S.BREAK_GLASS_CLASSES.dataloss;
  ok('breakglass.shorter-than-consent — even dataloss is 30 minutes', dl.minutes === 30);
  ok('breakglass.write-needs-its-read — dataloss carries the read alongside the write',
     dl.scopes.includes('read:records') && dl.scopes.includes('write:records'));
}

// The two keys. An empty configured secret must never match anything —
// including an empty supplied one, which is the classic way this goes wrong.
ok('breakglass.two-keys — an unset secret matches nothing', !S.secretEquals('', ''));
ok('breakglass.two-keys — an unset secret matches no guess', !S.secretEquals('anything', ''));
ok('breakglass.two-keys — a wrong key does not match', !S.secretEquals('nope', 'correct-horse'));
ok('breakglass.two-keys — the right key matches', S.secretEquals('correct-horse', 'correct-horse'));

// ═══════════════════════════════════════════════════════════════════════════
// 5 · THE RECORD — counts, never contents; diffs, never blank assertions
// ═══════════════════════════════════════════════════════════════════════════
section('5 · the record');

eq('reads are recorded as counts by resource',
   S.summariseReads(['clients/a', 'clients/b', 'jobs/c']), { clients: 2, jobs: 1 });
ok('a read summary carries no row content', (() => {
  const s = JSON.stringify(S.summariseReads(['clients/cust_9', 'clients/cust_10']));
  return !s.includes('cust_9');
})());
eq('a write diff names the field and both sides',
   S.diffFields({ phone: '705-111-2222' }, { phone: '705-333-4444' }),
   [{ field: 'phone', from: '705-111-2222', to: '705-333-4444' }]);
eq('an unchanged field produces no diff row', S.diffFields({ a: 1 }, { a: 1 }), []);
ok('every history entry is tenant-visible by construction',
   S.historyEntry({ kind: 'read', actor: 'x', summary: 's' }).tenantVisible === true);
ok('an unknown history kind throws rather than filing a mystery row', (() => {
  try { S.historyEntry({ kind: 'peeked' }); return false; } catch (_) { return true; }
})());
ok('declined and expired are first-class history kinds — a non-event is still a record',
   S.HISTORY_KINDS.includes('declined') && S.HISTORY_KINDS.includes('expired'));

// ═══════════════════════════════════════════════════════════════════════════
// 6 · EXPORT — unblockable by construction, not by policy
// ═══════════════════════════════════════════════════════════════════════════
section('6 · export');

// The structural assertions. This is the grep-shaped test the architecture asks
// for: the guarantee is that the function CANNOT see account state, so the
// check is over the signature and the source, not over behaviour.
{
  ok('export.never-blocked — exportAuthorization takes exactly one argument',
     S.exportAuthorization.length === 1, 'arity ' + S.exportAuthorization.length);
  const src = S.exportAuthorization.toString();
  for (const word of ['billing', 'plan', 'suspend', 'cancel', 'pastDue', 'past_due', 'stripe', 'invoiceOverdue']) {
    ok(`export.never-blocked — the word "${word}" does not appear in exportAuthorization`,
       !new RegExp(word, 'i').test(src));
  }
  ok('export.never-blocked — the client says so too, in a named function',
     C.exportBlockedReason() === null && C.EXPORT_IS_UNCONDITIONAL === true);
  const clientSrc = readFileSync(path.join(REPO, 'v2', 'src', 'lib', 'supportAccess.svelte.js'), 'utf8');
  const fn = clientSrc.slice(clientSrc.indexOf('export function exportBlockedReason'));
  ok('export.never-blocked — exportBlockedReason\'s body is still just `return null`',
     /export function exportBlockedReason\(\)\s*\{\s*return null;\s*\}/.test(fn.slice(0, 200)));
}

// Membership, and only membership, decides.
eq('an owner may export', S.exportAuthorization({ uid: 'u1', role: 'owner' }).ok, true);
eq('an admin may export', S.exportAuthorization({ uid: 'u1', role: 'admin' }).ok, true);
eq('a cleaner may not walk out with the client list', S.exportAuthorization({ uid: 'u2', role: 'cleaner' }).ok, false);
eq('a signed-out caller may not', S.exportAuthorization(null).ok, false);
// The one that matters: identical answers whatever else is on the object.
for (const hostile of [
  { uid: 'u1', role: 'owner', billing: { state: 'cancelled' } },
  { uid: 'u1', role: 'owner', billing: { state: 'suspended' }, plan: null },
  { uid: 'u1', role: 'owner', pastDueSince: '2024-01-01', suspended: true }
]) {
  eq('export.never-blocked — a ' + (hostile.billing?.state || 'past-due') + ' account exports identically',
     S.exportAuthorization(hostile).ok, true);
}

// The bundle itself.
{
  const raw = {
    clients: [{ id: 'c1', name: 'Adriana, "A" St', phone: '705-555-0100', tags: ['vip', 'north'] }],
    jobs: [{ id: 'j1', clientId: 'c1', date: '2026-07-01', price: 240 }],
    invoices: [{ id: 'i1', num: 118, billToName: 'Adriana', total: 240, hst: 31.2, grand: 271.2,
                 items: [{ description: 'Windows', qty: 1, rate: 200 }, { desc: 'Screens', qty: 2, price: 20 }] }],
    payments: [{ id: 'p1', invoiceId: 'i1', amount: 271.2 }],
    formspreeLeads: [{ id: 'l1', name: 'Ken' }, { id: 'l2', name: 'Bo' }],
    leads: [],
    settings: { pay: { defaultCleanerPct: 0.3 } },
    campaigns: [{ id: 'ca1' }]
  };
  const src = { raw, quotes: [{ id: 'q1', num: 1013, total: 960.5 }], messages: [{ threadId: 't1', body: 'hi, "quoted" 2 windows\nthanks' }],
                photos: [{ path: 'photos/jobs/j1/abc.jpg', bytes: 190_000 }], business: 'Collingwood Window Cleaning', now: NOW };

  const server = S.buildExportBundle(src);
  const client = C.buildBookExport(src);

  const names = server.files.map((f) => f.name).sort();
  ok('the archive carries all eight tables plus the full-fidelity copy',
     names.includes('clients.csv') && names.includes('invoices.csv') && names.includes('messages.csv') &&
     names.includes('photos-manifest.csv') && names.includes('book.json'), names.join(','));

  // THE MIRROR, where it counts: the same rows out of both builders.
  for (const spec of S.EXPORT_TABLES) {
    const a = server.files.find((f) => f.name === spec.file)?.text;
    const b = client.files.find((f) => f.name === spec.file)?.text;
    ok(`export.one-book — ${spec.file} is byte-identical from the server and the browser`, a === b);
  }

  const inv = server.files.find((f) => f.name === 'invoices.csv').text.trim().split('\r\n');
  eq('an invoice fans out to one row per line item', inv.length, 3); // header + 2 lines
  ok('the second line item reads through the desc/price fallback chain', inv[2].includes('Screens') && inv[2].includes('20'));

  const cli = server.files.find((f) => f.name === 'clients.csv').text;
  ok('a client name containing a comma and a quote survives CSV escaping', cli.includes('"Adriana, ""A"" St"'));
  ok('an array field is joined, not JSON-dumped, for a spreadsheet', cli.includes('vip; north'));

  const leadsCsv = server.files.find((f) => f.name === 'leads.csv').text.trim().split('\r\n');
  eq('the formspreeLeads/leads alias is resolved to the LONGER array — the 2026-05-15 confusion, in the export',
     leadsCsv.length, 3);

  const book = JSON.parse(server.files.find((f) => f.name === 'book.json').text);
  ok('book.json carries fields no CSV column covers — "everything" means everything',
     Array.isArray(book.campaigns) && book.settings?.pay?.defaultCleanerPct === 0.3);
  ok('book.json is parseable — no BOM was baked into the archive member', typeof book === 'object');

  const readme = server.files.find((f) => f.name === 'README.txt').text;
  ok('the README states the promise on the one day it matters',
     /suspended/i.test(readme) && /cancelled/i.test(readme) && /no retention fee/i.test(readme));
  ok('the README never sends the archive link to the platform', /never sent to us/i.test(readme));

  ok('the browser bundle reports counts the owner can check against their screen',
     client.counts.clients === 1 && client.counts.leads === 2 && client.counts.quotes === 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// 7 · THE MIRROR — what the owner is shown vs. what the token can do
// ═══════════════════════════════════════════════════════════════════════════
section('7 · the mirror');

eq('schema version', C.SUPPORT_SCHEMA_VERSION, S.SUPPORT_SCHEMA_VERSION);
eq('scope names', C.SCOPE_NAMES, S.SCOPE_NAMES);
eq('scope table', C.SCOPES, S.SCOPES);
eq('the plain words on the consent screen are the plain words in the SMS', C.SCOPE_PLAIN, S.SCOPE_PLAIN);
eq('offered durations', C.GRANT_DURATIONS_MIN, S.GRANT_DURATIONS_MIN);
eq('request lifetime', C.REQUEST_TTL_MS, S.REQUEST_TTL_MS);
eq('idle close', C.IDLE_CLOSE_MS, S.IDLE_CLOSE_MS);
eq('break-glass classes', C.BREAK_GLASS_CLASSES, S.BREAK_GLASS_CLASSES);
eq('export column spec', C.EXPORT_TABLES, S.EXPORT_TABLES);

// The clock has to agree too, or the countdown on the tenant's screen is a
// different promise from the one the rules enforce.
for (const [label, g, t] of [
  ['live', liveGrant(), NOW],
  ['expired', liveGrant(), NOW + 61 * 60_000],
  ['idle', liveGrant(), NOW + 16 * 60_000],
  ['revoked', liveGrant({ revokedAt: new Date(NOW).toISOString() }), NOW]
]) {
  eq(`grantState agrees across both modules (${label})`, C.grantState(g, t), S.grantState(g, t));
}
eq('plainScopes agrees', C.plainScopes(['read:records', 'write:records']), S.plainScopes(['read:records', 'write:records']));
eq('plainMinutes agrees', C.plainMinutes(480), S.plainMinutes(480));

// ═══════════════════════════════════════════════════════════════════════════
// 8 · THE OWNER'S SCREEN
// ═══════════════════════════════════════════════════════════════════════════
section('8 · the owner\'s screen');

{
  const req = { requestedBy: 'sam@crewdocket.com', reason: 'invoice 118 disagrees with its lines', scopes: ['read:records'], minutes: 120,
                expiresAt: new Date(NOW + S.REQUEST_TTL_MS).toISOString() };
  const copy = C.consentCopy(req, { now: NOW });
  ok('the reason is shown verbatim, not summarised', copy.reason === req.reason);
  ok('the screen volunteers what support CANNOT do', copy.cannot.length >= 4);
  ok('a read request says read-only, unprompted', copy.cannot.some((c) => /read-only/i.test(c)));
  ok('the covenant is stated to the owner in their own words',
     copy.cannot.some((c) => /message, call or email any of your customers/i.test(c)));
  ok('the money-identity guarantee is stated to the owner',
     copy.cannot.some((c) => /where your money goes/i.test(c)));
  ok('"if you do nothing" is answered honestly and completely',
     /lapses in 3 days/i.test(copy.ifYouDoNothing) && /complete answer/i.test(copy.ifYouDoNothing));
  ok('the owner is told revocation is immediate, not at session end',
     /next thing they try to load/i.test(copy.revokeNote));
  ok('the owner is told only they can answer', /Only you, the owner/i.test(copy.ownerOnly));
  ok('offered durations never exceed the scope cap', copy.durationChoices.every((m) => m <= 120));

  const commsCopy = C.consentCopy({ ...req, scopes: ['read:comms'], minutes: 30 });
  ok('a comms request warns that the words belong to a third party',
     /your customers' words, not yours/i.test(commsCopy.thirdPartyWarning));
  ok('a comms request does not claim read-only reassurance it has not earned',
     !commsCopy.cannot.some((c) => /read your messages/i.test(c)));

  const writeCopy = C.consentCopy({ ...req, scopes: ['read:records', 'write:records'], minutes: 30 });
  ok('a write request says so loudly and promises attribution',
     /CHANGE your records/i.test(writeCopy.writeWarning) && /never to you or your crew/i.test(writeCopy.writeWarning));
  ok('a write request does not tell the owner it is read-only',
     !writeCopy.cannot.some((c) => /^change anything/i.test(c)));
}

// The banner.
{
  ok('no grant, no banner', C.bannerFor(null, NOW) === null);
  const live = C.bannerFor(liveGrant(), NOW);
  ok('a live read session shows a banner with a countdown and a revoke',
     live && !live.dismissible && live.actions.some((a) => a.id === 'revoke') && /left$/.test(live.countdown));
  const write = C.bannerFor(liveGrant({ scopes: ['read:records', 'write:records'], readOnly: false }), NOW);
  ok('a write session banners in --negative, not the accent', write.tone === 'negative');

  const bg = liveGrant({ breakGlass: true, reason: 'owner locked out since 06:40, cannot reach the grant screen', acknowledgedAt: null });
  const bgLive = C.bannerFor(bg, NOW);
  ok('a break-glass banner quotes the justification word for word',
     bgLive.lines.some((l) => l.includes('owner locked out since 06:40')));
  const bgOver = C.bannerFor(bg, NOW + 10 * 60 * 60_000);
  ok('breakglass.never-silent — the notice OUTLIVES the session until it is acknowledged',
     bgOver !== null && bgOver.tone === 'negative' && bgOver.actions.some((a) => a.id === 'ack'));
  ok('an acknowledged, finished break-glass finally clears',
     C.bannerFor({ ...bg, acknowledgedAt: new Date(NOW).toISOString() }, NOW + 10 * 60 * 60_000) === null);
  const pattern = C.bannerFor({ ...bg, patternFlag: true }, NOW);
  ok('a pattern of emergencies is surfaced to the tenant, not hidden',
     pattern.lines.some((l) => /not the first/i.test(l)));
}

// The history.
{
  const entries = [
    { kind: 'requested', at: new Date(NOW - 7200_000).toISOString(), actor: 'sam', summary: 'asked' },
    { kind: 'read', at: new Date(NOW - 3600_000).toISOString(), actor: 'CrewDocket support', summary: 'read clients', detail: { counts: { clients: 42 } } },
    { kind: 'wrote', at: new Date(NOW - 60_000).toISOString(), actor: 'CrewDocket support', summary: 'changed 1 field',
      detail: { changes: [{ field: 'total', from: '240', to: '260' }] } }
  ];
  const rows = C.historyRows(entries, NOW);
  eq('history is newest first', rows[0].kind, 'wrote');
  ok('a write row is toned negative so it cannot be scrolled past', rows[0].tone === 'negative');
  ok('a read row renders the counts, not the rows', rows[1].countLines[0] === '42 clients');
  ok('a write row renders the before and after', rows[0].changes[0].from === '240' && rows[0].changes[0].to === '260');

  const csv = C.historyCsv(entries);
  ok('the history is exportable — a record they keep after they leave',
     csv.includes('justification') && csv.includes('total: 240 → 260'));

  eq('a workspace nobody has ever looked at says so plainly', C.historySummary([], NOW).tone, 'muted');
  ok('a workspace nobody has looked at is not confused with one that failed to load',
     C.historySummary([], NOW).text !== C.historySummary(null, NOW).text);
  ok('a loading failure never renders as "all clear"', /has not loaded/i.test(C.historySummary(null, NOW).text));
  ok('a history containing an emergency reads negative at a glance',
     C.historySummary([{ kind: 'breakglass', breakGlass: true, at: new Date(NOW).toISOString() }], NOW).tone === 'negative');
}

// Role.
ok('only the owner can answer', C.canAnswerRequests('owner') && !C.canAnswerRequests('admin') && !C.canAnswerRequests('cleaner'));
ok('crew see the whole record even though they cannot answer', /can see everything/i.test(C.crewNotice('cleaner')));
ok('the owner gets no such notice', C.crewNotice('owner') === '');

// ═══════════════════════════════════════════════════════════════════════════
console.log('\n' + '─'.repeat(72));
if (failures.length) {
  console.log(`FAILED — ${failures.length} of ${pass + fail}:`);
  for (const f of failures) console.log('  ✗ ' + f);
  console.log('─'.repeat(72));
  process.exit(1);
}
console.log(`PASSED — ${pass} assertions across the support-access contract.`);
console.log('Every §5.3 prohibition is asserted by name. The export is asserted structurally.');
console.log('─'.repeat(72));
