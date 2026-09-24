// THE BACKUP — the one file standing between this business and total data
// loss, graded.
//
// WHAT THIS SUITE EXISTS TO STOP
// ------------------------------
// Until lib/backup.js there was no local copy of this business anywhere. The
// legacy download button is dead (legacy no longer loads firebase-auth, so its
// reads are unauthenticated and firestore.rules denies them), firebase.json
// declares no backup config, and there is no scheduled export. The whole
// disaster plan was Firestore PITR — 7 days, console-only, and it dies at the
// same moment as the data in the three cases that matter (project deletion,
// billing suspension, an account action against the owner).
//
// A backup that is wrong is worse than no backup, because it is believed. The
// four ways this one could be wrong:
//
//   1. A COLLECTION IS MISSING. Someone adds a business array to the app,
//      guards it against loss, and never adds it here. §2 pins the roster
//      against functions/wipe-guard.js's GUARDED_ARRAY_FIELDS so that cannot
//      happen quietly.
//   2. THE LEAD KEY IS WRONG. The array is stored on disk as `formspreeLeads`
//      and read into the store as `leads`. A file that writes the other name
//      holds the rows and cannot be restored — the app would not find them.
//      §4 pins the copy as VERBATIM and pins the count rule to the guard's own
//      prevLengthOf, against the same truth table aliasing.test.mjs uses.
//   3. IT IS SHORT AND NOBODY NOTICES. A file chopped mid-write does not
//      parse; a file whose arrays were shortened parses perfectly. §5 pins the
//      count cross-check that catches the second kind.
//   4. IT IS SOMEBODY ELSE'S FILE. §5 pins the refusals.
//
// backup.js imports NOTHING, which is what lets this suite exist at all —
// anything importing store.svelte.js stands up a real Firebase app and then
// dies on `$state` (see the importability note in aliasing.test.mjs).
//
// Pure node, zero deps. Run: node v2/scripts/backup.test.mjs
import { createRequire } from 'node:module';
import {
  BACKUP_FORMAT, BACKUP_VERSION, LAST_BACKUP_KEY,
  LEAD_FIELD_ALIASES, BACKUP_COLLECTIONS,
  rowsUnder, leadFieldOf, countFor,
  extraCollectionsIn, collectionsIn,
  buildBackup, summarizeBackup, validateBackup,
  backupFilename, downloadBackup,
  readLastBackup, recordLastBackup, formatBytes
} from '../src/lib/backup.js';

const require = createRequire(import.meta.url);
const guard = require('../../reference/cwc-functions/wipe-guard.js');

let pass = 0, fail = 0;
const failures = [];
const sections = [];
function section(label) { sections.push(label); }

function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function deepEq(name, got, want) {
  ok(name, JSON.stringify(got) === JSON.stringify(want),
     `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function throws(name, fn) {
  let threw = null;
  try { fn(); } catch (e) { threw = e; }
  ok(name, threw !== null, 'it returned instead of refusing');
  return threw;
}
/** validateBackup must refuse, and the refusal must say something. */
function rejects(name, input, expectFragment = '') {
  const r = validateBackup(input);
  const said = typeof r?.error === 'string' && r.error.length > 0;
  const matched = !expectFragment || (said && r.error.toLowerCase().includes(expectFragment.toLowerCase()));
  ok(name, r?.ok === false && said && matched,
     r?.ok ? 'IT ACCEPTED THE FILE' : `error was ${JSON.stringify(r?.error)}`);
}

const rows = (n, tag = 'r') => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `${tag} ${i + 1}` }));
const clone = (v) => JSON.parse(JSON.stringify(v));

// ═══════════════════════════════════════════════════════════════════════════
// THE FIXTURE — a small but complete cwc/data document
// ═══════════════════════════════════════════════════════════════════════════
// Shaped like the real one: leads under `formspreeLeads` (the on-disk name),
// a `settings` map, an `emailSignature` string that no collection counts, and
// a stale empty `data.quotes` beside the real quotes that live in the separate
// cwc/quotes doc. Every count below is deliberately distinct so a
// cross-wired key shows up as a wrong number rather than a coincidence.
const FIXTURE_DATA = {
  clients: rows(36, 'client'),
  jobs: rows(812, 'job'),
  invoices: rows(214, 'inv'),
  formspreeLeads: rows(27, 'lead'),
  payments: rows(19, 'pay'),
  commercialJobs: rows(7, 'comm'),
  recurringSeries: rows(5, 'series'),
  contractorBatches: rows(3, 'batch'),
  campaigns: rows(11, 'camp'),
  crewRoster: rows(6, 'crew'),
  cleanerExtras: rows(23, 'extra'),
  payoutRecords: rows(41, 'payout'),
  templates: rows(9, 'tpl'),
  // The stale empty legacy field. applyData stopped reading it; the real
  // quotes arrive on the separate doc. It must survive verbatim AND must not
  // be what the quote count is taken from.
  quotes: [],
  settings: { pricing: {}, tax: {}, pay: {}, business: {} },
  emailSignature: '— Sam, Collingwood Window Cleaning'
};
const FIXTURE_QUOTES = rows(48, 'quote');
const SOURCE = { data: FIXTURE_DATA, quotes: FIXTURE_QUOTES };
const AT = '2026-08-02T14:35:09.000Z';

const EXPECTED_COUNTS = {
  clients: 36, jobs: 812, invoices: 214, quotes: 48, formspreeLeads: 27,
  payments: 19, commercialJobs: 7, recurringSeries: 5, contractorBatches: 3,
  campaigns: 11, crewRoster: 6, cleanerExtras: 23, payoutRecords: 41,
  templates: 9, settings: 4
};
// Every array collection, settings excluded (it is a map, not records).
const EXPECTED_TOTAL_ROWS = 36 + 812 + 214 + 48 + 27 + 19 + 7 + 5 + 3 + 11 + 6 + 23 + 41 + 9;

const backup = buildBackup(SOURCE, { now: AT });

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE ENVELOPE
// ═══════════════════════════════════════════════════════════════════════════

section('envelope');
eq('format marker is stamped', backup.format, BACKUP_FORMAT);
eq('schema version is stamped', backup.version, BACKUP_VERSION);
eq('generatedAt is the clock it was handed, as ISO', backup.generatedAt, AT);
ok('generatedAt parses as a date', !Number.isNaN(Date.parse(backup.generatedAt)));
ok('appVersion is a non-empty string', typeof backup.appVersion === 'string' && backup.appVersion.length > 0,
   JSON.stringify(backup.appVersion));
ok('data is a plain object', !!backup.data && typeof backup.data === 'object' && !Array.isArray(backup.data));
ok('quotes is an array', Array.isArray(backup.quotes));
ok('counts is a plain object', !!backup.counts && typeof backup.counts === 'object' && !Array.isArray(backup.counts));
eq('totalRows adds up every record collection', backup.totalRows, EXPECTED_TOTAL_ROWS);
ok('the settings map is NOT counted as records', backup.totalRows !== EXPECTED_TOTAL_ROWS + EXPECTED_COUNTS.settings);

section('byte size');
ok('data bytes are measured', backup.bytes.data > 0, JSON.stringify(backup.bytes));
ok('quote bytes are measured', backup.bytes.quotes > 0, JSON.stringify(backup.bytes));
eq('total is data + quotes', backup.bytes.total, backup.bytes.data + backup.bytes.quotes);
// A rough sanity floor: the fixture is well over a thousand records, so a
// measurement in the low hundreds of bytes would mean we measured the wrapper
// and not the payload.
ok('the measurement is of the payload, not the wrapper', backup.bytes.total > 10_000, String(backup.bytes.total));

section('clock');
{
  const a = buildBackup(SOURCE);
  ok('an un-stamped build still dates itself', !Number.isNaN(Date.parse(a.generatedAt)));
  const b = buildBackup(SOURCE, { now: 'not-a-date' });
  ok('a junk clock falls back to now rather than writing an undated file',
     !Number.isNaN(Date.parse(b.generatedAt)));
  const c = buildBackup(SOURCE, { appVersion: 'sw-134' });
  eq('an explicit appVersion wins', c.appVersion, 'sw-134');
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · EVERY TOP-LEVEL COLLECTION IS IN THE FILE
// ═══════════════════════════════════════════════════════════════════════════
// The roster must cover everything the wipe guard defends. If a future
// collection is added to the app and guarded, and nobody adds it here, the
// only copy of it silently stops containing it.

section('the roster covers the guarded roster');
{
  // leads / formspreeLeads are two names for one array — the roster carries
  // the on-disk name, so the alias resolves to the same entry.
  const covered = new Set(BACKUP_COLLECTIONS.map(s => s.key));
  for (const field of guard.GUARDED_ARRAY_FIELDS) {
    const hit = covered.has(field) || covered.has(LEAD_FIELD_ALIASES[field]);
    ok(`guarded array "${field}" is in the backup roster`, hit,
       'the wipe guard defends a collection the backup does not save');
  }
  for (const field of guard.GUARDED_MAP_FIELDS) {
    ok(`guarded map "${field}" is in the backup roster`, covered.has(field));
  }
  ok('the roster adds nothing the guard has never heard of',
     BACKUP_COLLECTIONS.every(s =>
       guard.GUARDED_ARRAY_FIELDS.includes(s.key) || guard.GUARDED_MAP_FIELDS.includes(s.key)),
     JSON.stringify(BACKUP_COLLECTIONS.map(s => s.key)));
  ok('the roster names no collection twice', covered.size === BACKUP_COLLECTIONS.length);
  ok('every entry has a human label',
     BACKUP_COLLECTIONS.every(s => typeof s.label === 'string' && s.label.length > 0));
  // Quotes live in cwc/quotes, not in the fat doc. Sourcing them from `data`
  // would report the stale empty legacy array as the quote count.
  eq('quotes are sourced from the quotes doc',
     BACKUP_COLLECTIONS.find(s => s.key === 'quotes')?.source, 'quotes');
}

section('every collection is counted, and the counts are right');
for (const spec of BACKUP_COLLECTIONS) {
  ok(`counts carries ${spec.key}`, Object.prototype.hasOwnProperty.call(backup.counts, spec.key));
  eq(`${spec.key} count`, backup.counts[spec.key], EXPECTED_COUNTS[spec.key]);
}
eq('the stale empty data.quotes is NOT what the quote count came from',
   backup.counts.quotes, FIXTURE_QUOTES.length);

section('the payload is verbatim');
{
  const keysIn = Object.keys(FIXTURE_DATA).sort();
  const keysOut = Object.keys(backup.data).sort();
  deepEq('no field is added or dropped from the data doc', keysOut, keysIn);
  ok('every field is the same value it was',
     keysIn.every(k => backup.data[k] === FIXTURE_DATA[k]));
  // A string field no collection counts. It is real business content (it goes
  // under every curated email) and an allowlist-shaped copy would lose it.
  eq('an uncounted scalar field survives', backup.data.emailSignature, FIXTURE_DATA.emailSignature);
  eq('the settings map survives', backup.data.settings, FIXTURE_DATA.settings);
  deepEq('the quote rows are the ones handed in', backup.quotes, FIXTURE_QUOTES);
  ok('the copy is detached from the source object',
     backup.data !== FIXTURE_DATA && backup.quotes !== FIXTURE_QUOTES);
}

section('a collection nobody rostered is still counted, and still checked');
{
  // THE DRIFT TEST. Tomorrow someone adds `subcontractors` to the app and
  // nobody edits backup.js. The PAYLOAD was always safe — `data` is a verbatim
  // copy — but with a hand-written roster the array had no stated count, so a
  // file that lost the whole collection validated perfectly clean. That silent
  // pass is what this pins shut.
  const future = { ...FIXTURE_DATA, subcontractors: rows(14, 'sub'), warranties: rows(2, 'wty') };
  const b = buildBackup({ data: future, quotes: FIXTURE_QUOTES }, { now: AT });

  eq('an unrostered array is counted anyway', b.counts.subcontractors, 14);
  eq('…and so is a second one', b.counts.warranties, 2);
  eq('they land in the row total', b.totalRows, EXPECTED_TOTAL_ROWS + 16);
  eq('the rows are in the file', b.data.subcontractors.length, 14);
  ok('the file validates as written', validateBackup(b).ok, validateBackup(b).error);

  const s = summarizeBackup(b);
  const row = s.rows.find(r => r.key === 'subcontractors');
  ok('the panel would show it', !!row, 'an unrostered collection is invisible in the panel');
  eq('…with its count', row?.count, 14);
  ok('…flagged as unrostered so the raw key reads as a signal', row?.unrostered === true);
  ok('rostered rows are not flagged', s.rows.find(r => r.key === 'jobs')?.unrostered === false);

  // The whole point: damage to a collection this file has never heard of.
  const short = clone(b);
  short.data.subcontractors = short.data.subcontractors.slice(0, 3);
  rejects('an unrostered collection truncated', short, 'subcontractors: says 14, holds 3');

  const gone = clone(b);
  delete gone.data.subcontractors;
  rejects('an unrostered collection deleted outright', gone, 'subcontractors');
}

section('the derivation does not invent collections');
{
  // Both spellings of the lead array are ONE collection, and the fat doc's
  // stale empty `quotes` is not a second quote list. Neither may surface as a
  // mysterious extra row in the panel.
  eq('the fixture has no extras at all', extraCollectionsIn(backup).length, 0);
  eq('`leads` is not a new collection', extraCollectionsIn({ data: { leads: rows(27) } }).length, 0);
  eq('…nor is the incident shape',
     extraCollectionsIn({ data: { leads: rows(27), formspreeLeads: [] } }).length, 0);
  eq('the stale data.quotes is not a second quote list',
     extraCollectionsIn({ data: { quotes: [] } }).length, 0);
  eq('a map is not a collection', extraCollectionsIn({ data: { someMap: { a: 1 } } }).length, 0);
  eq('a scalar is not a collection', extraCollectionsIn({ data: { emailSignature: 'x' } }).length, 0);
  for (const junk of [null, undefined, 'x', 42, [], { data: null }, { data: [] }]) {
    eq(`extraCollectionsIn(${JSON.stringify(junk)}) is safe`, extraCollectionsIn(junk).length, 0);
  }
  eq('collectionsIn is just the roster when there is nothing extra',
     collectionsIn(backup).length, BACKUP_COLLECTIONS.length);
}

section('every array the wipe guard would defend is one the backup counts');
{
  // The strongest available form of "a new collection cannot be silently
  // omitted". Take the guard's OWN derived field set for a document — the
  // roster floor plus every top-level array actually present — and assert the
  // backup counted every one of them. The guard derives from the live shape;
  // so, now, does the backup. Neither list can drift from the document.
  const live = { ...FIXTURE_DATA, subcontractors: rows(14, 'sub') };
  const b = buildBackup({ data: live, quotes: FIXTURE_QUOTES }, { now: AT });
  const counted = new Set(Object.keys(b.counts));
  for (const field of guard.guardedArrayFieldsFor(live)) {
    ok(`the guard defends "${field}" and the backup counts it`,
       counted.has(field) || counted.has(LEAD_FIELD_ALIASES[field]),
       'the wipe guard would protect this array but the backup does not count it');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 3 · REFUSING TO PRETEND
// ═══════════════════════════════════════════════════════════════════════════

section('nothing to copy');
{
  const e1 = throws('no data at all is refused, not written as an empty file', () => buildBackup({}));
  ok('…and the refusal says why', /loading/i.test(e1?.message || ''), e1?.message);
  throws('a null data doc is refused', () => buildBackup({ data: null }));
  throws('an array masquerading as the doc is refused', () => buildBackup({ data: [] }));
  throws('a string data doc is refused', () => buildBackup({ data: 'nope' }));
  throws('no argument at all is refused', () => buildBackup());
}

section('an empty workspace is a legitimate backup');
{
  const b = buildBackup({ data: {} }, { now: AT });
  eq('totalRows is zero', b.totalRows, 0);
  ok('every collection reports zero', BACKUP_COLLECTIONS.every(s => b.counts[s.key] === 0),
     JSON.stringify(b.counts));
  ok('it still validates', validateBackup(b).ok, validateBackup(b).error);
  eq('quotes default to an empty list', b.quotes.length, 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · THE LEAD ALIAS — the one that makes a file restorable or not
// ═══════════════════════════════════════════════════════════════════════════

section('the alias map has not drifted from the wipe guard');
deepEq('LEAD_FIELD_ALIASES matches functions/wipe-guard.js FIELD_ALIASES',
       LEAD_FIELD_ALIASES, guard.FIELD_ALIASES);
for (const k of Object.keys(LEAD_FIELD_ALIASES)) {
  eq(`${k} round-trips through the alias map`, LEAD_FIELD_ALIASES[LEAD_FIELD_ALIASES[k]], k);
  ok(`${k} does not alias itself`, LEAD_FIELD_ALIASES[k] !== k);
}

section('rowsUnder IS prevLengthOf');
{
  // The same truth table aliasing.test.mjs grades the guard against, asserted
  // against BOTH implementations at once. A backup that counts leads by a
  // different rule than the guard measures them by is a backup that disagrees
  // with the app about how much data exists.
  const table = [
    [{ formspreeLeads: rows(27) }, 'formspreeLeads', 27],
    [{ leads: rows(27) }, 'formspreeLeads', 27],
    [{ formspreeLeads: rows(27) }, 'leads', 27],
    [{ leads: rows(9), formspreeLeads: rows(3) }, 'leads', 9],
    [{ leads: rows(3), formspreeLeads: rows(9) }, 'leads', 9],
    // THE 2026-05-15 SHAPE — an empty-but-present own field beside a
    // populated alias. A naive `doc[field]?.length ?? 0` answers 0 here.
    [{ formspreeLeads: [], leads: rows(27) }, 'formspreeLeads', 27],
    [{ leads: [], formspreeLeads: rows(27) }, 'leads', 27],
    [{ leads: [], formspreeLeads: [] }, 'leads', 0],
    [{}, 'leads', 0],
    [null, 'leads', 0],
    [undefined, 'leads', 0],
    [{ leads: 'nope' }, 'leads', 0],
    [{ leads: { 0: 'a' } }, 'leads', 0],
    [{ leads: null }, 'leads', 0],
    [{ leads: 'nope', formspreeLeads: rows(5) }, 'leads', 5],
    // Un-aliased fields resolve to themselves and nothing else.
    [{ jobs: rows(80) }, 'jobs', 80],
    [{ leads: rows(27) }, 'jobs', 0],
    [{ clients: rows(40) }, 'jobs', 0]
  ];
  for (const [doc, field, want] of table) {
    const mine = rowsUnder(doc, field);
    const theirs = guard.prevLengthOf(doc, field);
    eq(`rowsUnder(${JSON.stringify(doc)?.slice(0, 44)}…, '${field}')`, mine, want);
    ok(`…and the wipe guard agrees ('${field}')`, mine === theirs, `guard says ${theirs}, backup says ${mine}`);
  }
}

section('the lead key is never rewritten');
{
  // (a) The normal shape. The on-disk name goes out as the on-disk name and
  //     the store's in-memory name is not invented.
  const a = buildBackup({ data: { formspreeLeads: rows(27) } }, { now: AT });
  ok('formspreeLeads survives under its own name', Array.isArray(a.data.formspreeLeads));
  eq('…with every row', a.data.formspreeLeads.length, 27);
  ok('`leads` is NOT invented alongside it',
     !Object.prototype.hasOwnProperty.call(a.data, 'leads'),
     'the backup added a second name for the same array');
  eq('the count resolves', a.counts.formspreeLeads, 27);
  eq('leadFieldOf names the on-disk key', leadFieldOf(a.data), 'formspreeLeads');

  // (b) A doc that keeps its leads under `leads`. THE KEY MUST NOT BE
  //     CANONICALIZED — a file that renames it holds rows the app cannot find.
  const b = buildBackup({ data: { leads: rows(27) } }, { now: AT });
  ok('`leads` survives under ITS own name', Array.isArray(b.data.leads));
  eq('…with every row', b.data.leads.length, 27);
  ok('formspreeLeads is NOT invented alongside it',
     !Object.prototype.hasOwnProperty.call(b.data, 'formspreeLeads'),
     'the backup renamed the lead array — those rows would not be found on restore');
  eq('the count still resolves through the alias', b.counts.formspreeLeads, 27);
  eq('leadFieldOf names the key actually used', leadFieldOf(b.data), 'leads');

  // (c) THE INCIDENT SHAPE. Both names present, one of them empty. Both must
  //     survive byte for byte and the count must be the real number.
  const c = buildBackup({ data: { formspreeLeads: [], leads: rows(27) } }, { now: AT });
  ok('both names survive', Array.isArray(c.data.formspreeLeads) && Array.isArray(c.data.leads));
  eq('the empty one stays empty', c.data.formspreeLeads.length, 0);
  eq('the populated one keeps all 27', c.data.leads.length, 27);
  eq('the count is 27, not 0', c.counts.formspreeLeads, 27);
  eq('leadFieldOf points at the populated name', leadFieldOf(c.data), 'leads');
  ok('and it validates', validateBackup(c).ok, validateBackup(c).error);

  // (d) The mirror image.
  const d = buildBackup({ data: { leads: [], formspreeLeads: rows(27) } }, { now: AT });
  eq('mirror image: the count is 27', d.counts.formspreeLeads, 27);
  eq('mirror image: leadFieldOf points at formspreeLeads', leadFieldOf(d.data), 'formspreeLeads');

  // (e) Neither present.
  const e = buildBackup({ data: { clients: rows(4) } }, { now: AT });
  eq('a doc with no leads counts zero', e.counts.formspreeLeads, 0);
  eq('leadFieldOf has nothing to name', leadFieldOf(e.data), null);
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 · validateBackup — is this ours, and is all of it here
// ═══════════════════════════════════════════════════════════════════════════

section('it accepts our own output');
{
  const r = validateBackup(backup);
  ok('the object we just built passes', r.ok, r.error);
  eq('…and hands the backup back', r.backup, backup);
  eq('…with no error text', r.error, '');

  const text = JSON.stringify(backup, null, 2);
  const round = validateBackup(text);
  ok('the serialized file passes as raw text', round.ok, round.error);
  ok('the parsed file passes as an object', validateBackup(JSON.parse(text)).ok);
  deepEq('the round trip loses nothing', JSON.parse(text), clone(backup));
}

section('it refuses a foreign file');
rejects('null', null);
rejects('undefined', undefined);
rejects('a number', 42);
rejects('a bare string that is not JSON', 'nope', 'json');
rejects('an array', []);
rejects('an empty object', {});
rejects('somebody else\'s export', { version: 1, exportedAt: AT, records: [] }, 'not written by this app');
rejects('a JSON file from another tool, as text', '{"users":[{"id":1}]}', 'not written by this app');
rejects('our shape with the wrong marker', { ...backup, format: 'some-other-app' }, 'not written by this app');
rejects('no marker at all', (() => { const b = { ...backup }; delete b.format; return b; })());

section('it refuses a damaged envelope');
rejects('no version stamp', (() => { const b = { ...backup }; delete b.version; return b; })(), 'version');
rejects('a version of zero', { ...backup, version: 0 }, 'version');
rejects('a non-integer version', { ...backup, version: 1.5 }, 'version');
rejects('a version from the future', { ...backup, version: BACKUP_VERSION + 1 }, 'newer version');
rejects('no date', (() => { const b = { ...backup }; delete b.generatedAt; return b; })(), 'date');
rejects('an unparseable date', { ...backup, generatedAt: 'sometime last week' }, 'date');
rejects('no records', (() => { const b = { ...backup }; delete b.data; return b; })(), 'no records');
rejects('data is an array', { ...backup, data: [] }, 'no records');
rejects('no quote list', (() => { const b = { ...backup }; delete b.quotes; return b; })(), 'quote list');
rejects('quotes is an object', { ...backup, quotes: {} }, 'quote list');
rejects('no counts', (() => { const b = { ...backup }; delete b.counts; return b; })(), 'row counts');
rejects('counts is an array', { ...backup, counts: [] }, 'row counts');

section('it refuses a truncated file');
{
  const text = JSON.stringify(backup);

  // (a) Chopped mid-write — a download interrupted, a disk that filled. This
  //     never parses, and the refusal has to say so rather than throwing.
  rejects('a file chopped in half', text.slice(0, Math.floor(text.length / 2)), 'cut off');
  rejects('a file missing its last byte', text.slice(0, -1), 'cut off');
  rejects('an empty file', '', 'cut off');

  // (b) THE DANGEROUS ONE. Structurally valid JSON whose arrays are short.
  //     It parses, it opens, it looks like a backup. Only the count
  //     cross-check catches it.
  const short = clone(backup);
  short.data.jobs = short.data.jobs.slice(0, 400);
  rejects('half the jobs missing, everything else intact', short, 'incomplete');
  ok('…and the refusal names the collection and both numbers',
     /Jobs: says 812, holds 400/.test(validateBackup(short).error),
     validateBackup(short).error);

  const gone = clone(backup);
  delete gone.data.invoices;
  rejects('a whole collection deleted from the payload', gone, 'Invoices');

  const emptied = clone(backup);
  emptied.data.payoutRecords = [];
  rejects('a collection emptied in place', emptied, 'Payouts');

  const quotesGone = clone(backup);
  quotesGone.quotes = quotesGone.quotes.slice(0, 2);
  rejects('the quote list shortened', quotesGone, 'Quotes');

  const settingsGone = clone(backup);
  settingsGone.data.settings = { pricing: {} };
  rejects('the settings map hollowed out', settingsGone, 'Settings');

  // A count that LIES upward is caught by the same check from the other side.
  const inflated = clone(backup);
  inflated.counts.clients = 500;
  rejects('a count that overstates what is in the file', inflated, 'Clients');

  const missingCount = clone(backup);
  delete missingCount.counts.crewRoster;
  rejects('a missing count', missingCount, 'Crew has no count');
}

section('re-keying the leads does not make the file unreadable');
{
  // Both names are the same array, so a file whose leads were moved from one
  // name to the other is still whole — the count rule resolves through the
  // alias exactly as the wipe guard does. This is the deliberate flip side of
  // §4: we never RENAME on the way out, but we do not reject a file that was
  // renamed by something else either.
  const moved = clone(backup);
  moved.data.leads = moved.data.formspreeLeads;
  delete moved.data.formspreeLeads;
  ok('leads under the other name still validates', validateBackup(moved).ok, validateBackup(moved).error);

  // …but losing rows in the move is still caught.
  const lossy = clone(moved);
  lossy.data.leads = lossy.data.leads.slice(0, 1);
  rejects('27 leads down to 1 during the move', lossy, 'Leads: says 27, holds 1');
}

// ═══════════════════════════════════════════════════════════════════════════
// 6 · summarizeBackup — what the panel renders
// ═══════════════════════════════════════════════════════════════════════════

section('summary');
{
  const s = summarizeBackup(backup);
  eq('one row per collection', s.rows.length, BACKUP_COLLECTIONS.length);
  ok('every row carries a label and a count',
     s.rows.every(r => typeof r.label === 'string' && r.label.length > 0 && Number.isFinite(r.count)));
  eq('totals agree with the backup', s.totalRows, backup.totalRows);
  eq('bytes come off the backup', s.bytes, backup.bytes.total);
  eq('the date is carried through', s.generatedAt, AT);
  eq('the app version is carried through', s.appVersion, backup.appVersion);
  eq('it names the lead key', s.leadField, 'formspreeLeads');
  ok('quotes are marked as included', s.quotesIncluded === true);
  for (const spec of BACKUP_COLLECTIONS) {
    eq(`summary row ${spec.key}`, s.rows.find(r => r.key === spec.key)?.count, EXPECTED_COUNTS[spec.key]);
  }

  // The panel previews live counts off `{ data, quotes }` WITHOUT building a
  // backup, so it never serializes the fat doc on a render. Same numbers.
  const live = summarizeBackup(SOURCE);
  eq('a bare source summarizes to the same totals', live.totalRows, s.totalRows);
  deepEq('…and the same per-collection counts',
         live.rows.map(r => r.count), s.rows.map(r => r.count));
  eq('a bare source has no date to report', live.generatedAt, null);
  eq('a bare source reports no measured size', live.bytes, 0);

  // Junk must render as an empty summary rather than throw — this runs inside
  // a $derived on a live page.
  for (const junk of [null, undefined, 'x', 42, []]) {
    const j = summarizeBackup(junk);
    ok(`summarizeBackup(${JSON.stringify(junk)}) is safe`, j.totalRows === 0 && j.rows.length === BACKUP_COLLECTIONS.length);
  }
  eq('countFor with no spec is zero, not a throw', countFor(null, backup), 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// 7 · THE FILE ITSELF
// ═══════════════════════════════════════════════════════════════════════════

section('filename');
{
  const name = backupFilename(backup);
  ok('it is dated and .json', /^cwc-pro-backup-\d{4}-\d{2}-\d{2}-\d{4}\.json$/.test(name), name);
  // Local time, deliberately: the date the operator will look for in his
  // Downloads folder. Assert against the same local rendering rather than
  // pinning a UTC string that only passes in one timezone.
  const d = new Date(AT);
  const p = (n) => String(n).padStart(2, '0');
  eq('it carries the local calendar date and time',
     name, `cwc-pro-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`);
  eq('the prefix is settable', backupFilename(backup, 'cwc-books'),
     name.replace('cwc-pro-backup', 'cwc-books'));
  ok('an undated object still gets a filename', /\.json$/.test(backupFilename({})));
  ok('a junk date does not produce a broken name', /\.json$/.test(backupFilename({ generatedAt: 'zzz' })));
}

section('download refuses before it writes');
{
  // Under node there is no document, so the browser guard fires — but ONLY
  // after validation. An invalid backup must be refused on its own terms, so
  // the person reading the error learns what was actually wrong with it.
  const e1 = throws('an invalid backup is refused', () => downloadBackup({ nope: true }));
  ok('…for being the wrong file, not for the missing browser',
     /not written by this app/i.test(e1?.message || ''), e1?.message);
  const e2 = throws('a truncated backup is refused', () => {
    const short = clone(backup);
    short.data.jobs = [];
    return downloadBackup(short);
  });
  ok('…for being incomplete', /incomplete/i.test(e2?.message || ''), e2?.message);
  const e3 = throws('a valid backup with no browser to save it', () => downloadBackup(backup));
  ok('…says the browser cannot save it', /can't save a file/i.test(e3?.message || ''), e3?.message);
}

section('the per-device stamp');
{
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
  try {
    eq('nothing recorded yet', readLastBackup(), null);
    const rec = recordLastBackup(backup, 'cwc-pro-backup-2026-08-02-1035.json');
    eq('the stamp carries the backup date', rec.at, AT);
    eq('…the record count', rec.totalRows, EXPECTED_TOTAL_ROWS);
    eq('…the size', rec.bytes, backup.bytes.total);
    ok('it wrote under the documented key', store.has(LAST_BACKUP_KEY), [...store.keys()].join(','));
    const back = readLastBackup();
    deepEq('it reads back whole', back, rec);

    store.set(LAST_BACKUP_KEY, '{not json');
    eq('a corrupt stamp reads as none, not a crash', readLastBackup(), null);
    store.set(LAST_BACKUP_KEY, JSON.stringify({ at: 'never' }));
    eq('a stamp with an unreadable date reads as none', readLastBackup(), null);

    globalThis.localStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); }
    };
    eq('a locked-down localStorage reads as none', readLastBackup(), null);
    ok('…and a full one still returns the record rather than failing the save',
       recordLastBackup(backup, 'x.json').totalRows === EXPECTED_TOTAL_ROWS);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  }
  ok('with no localStorage at all, reading is still safe', readLastBackup() === null);
}

section('byte formatting');
eq('zero', formatBytes(0), '0 KB');
eq('negative', formatBytes(-5), '0 KB');
eq('junk', formatBytes('x'), '0 KB');
eq('bytes', formatBytes(512), '512 B');
eq('kilobytes', formatBytes(148_231), '145 KB');
eq('megabytes', formatBytes(2_411_724), '2.3 MB');

// ─── report ────────────────────────────────────────────────────────────────
if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
console.log(`\nbackup: ${pass} passed, ${fail} failed  (${sections.length} sections)\n`);
process.exit(fail ? 1 : 0);
