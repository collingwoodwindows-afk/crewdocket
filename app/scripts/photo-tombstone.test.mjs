// Photo removal — the evidence ledger. This suite pins the delete half of
// v2/src/lib/photos.js.
//
// WHAT THIS SUITE EXISTS TO STOP
// ------------------------------
// A job photo is damage-dispute evidence. storage.rules says so in its own
// header — the integrity of one of these objects matters as much as its
// confidentiality — and nothing in firebase.json turns on bucket Object
// Versioning or soft-delete retention. deletePhoto() used to be a bare
// deleteObject(), and PhotoStrip offers delete on any non-readonly strip, i.e.
// to a cleaner. So: a pane cracks, the two photos showing it are deleted, the
// customer calls a week later, and there is nothing. No version. No row. No
// record that the objects had ever existed. Recoverable from: nothing.
//
// The fix is an order of operations, and the order is the whole thing:
//
//     tombstone  →  deleteObject
//
// If the tombstone does not land, the photo does not go. A deletion that could
// not be recorded does not happen. That inversion is what this suite guards,
// along with the shape of the row (a row nobody can read is not a record) and
// its idempotence (one object, one row, however many taps it took).
//
// It also pins canRemovePhoto(), the narrower rule: managers unrestricted,
// everyone else only within SELF_REMOVE_WINDOW_MS of putting the photo up from
// this device. Mis-shots stay one tap. Last week's evidence does not.
//
// ─── HOW IT LOADS THE REAL MODULE ────────────────────────────────────────
// photos.js imports firebase/storage, firestore.js, store.svelte.js (runes),
// demo.js and toast.svelte.js — none of which plain node can take. So the
// suite copies the REAL source into a temp dir beside five stub modules,
// rewriting only the ONE bare specifier ('firebase/storage'), and imports
// that. Every line under test is the shipped line; only the edges are fake.
// The stubs delegate to globalThis.__PT, so a scenario is set up by assigning
// to that object rather than by re-importing.
//
// Pure node, zero deps. Run: node v2/scripts/photo-tombstone.test.mjs
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));

let pass = 0, fail = 0;
const failures = [];
const sections = [];
function section(label) { sections.push(label); }

function ok(name, cond, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, got === want, `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
}

/** Await a promise that is supposed to reject. Returns the error, or null. */
async function rejects(p) {
  try { await p; return null; } catch (e) { return e; }
}

// ═══════════════════════════════════════════════════════════════════════════
// HARNESS
// ═══════════════════════════════════════════════════════════════════════════

// A localStorage that lives in this process. photos.js reaches for it inside a
// try/catch (private mode is a real thing on a crew phone), so a missing one
// would silently narrow the self-remove window to nothing and half this suite
// would pass for the wrong reason. Give it a real one and control it.
const lsMem = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsMem.has(k) ? lsMem.get(k) : null),
  setItem: (k, v) => { lsMem.set(k, String(v)); },
  removeItem: (k) => { lsMem.delete(k); },
  clear: () => lsMem.clear()
};

// Seeded BEFORE the module is imported: loadTakenHere() reads once and caches,
// exactly as it does on a phone that was reloaded mid-visit.
const NOW = Date.now();
const RECENT_PATH = 'photos/jobs/j_recent/mine.webp';
const STALE_PATH  = 'photos/jobs/j_stale/old.webp';
lsMem.set('cwc-v2:photosTakenHere', JSON.stringify({
  [RECENT_PATH]: NOW,
  // Older than any plausible window — must be pruned on load, which is the
  // "I took this on Tuesday's job" case.
  [STALE_PATH]: NOW - (48 * 60 * 60 * 1000)
}));

const PT = {
  raw: {},
  patchCalls: 0,
  patchThrows: null,
  lastPatch: null,
  builderRuns: 0,
  online: true,
  isManager: true,
  viewerName: 'Ben',
  currentUser: { uid: 'uid_duk', org: 'org_t' },
  meta: null,
  metaError: null,
  deleteError: null,
  deleted: [],
  log: []
};
globalThis.__PT = PT;

function resetPT(over = {}) {
  PT.raw = {};
  PT.patchCalls = 0;
  PT.patchThrows = null;
  PT.lastPatch = null;
  PT.builderRuns = 0;
  PT.online = true;
  PT.isManager = true;
  PT.viewerName = 'Ben';
  PT.currentUser = { uid: 'uid_duk', org: 'org_t' };
  PT.meta = null;
  PT.metaError = null;
  PT.deleteError = null;
  PT.deleted = [];
  PT.log = [];
  Object.assign(PT, over);
}

const STUBS = {
  'demo.js': `export const DEMO = false;\n`,
  'env.js':
    `export const USE_EMULATORS = false;\n` +
    `export const EMULATOR_HOST = '127.0.0.1';\n` +
    `export const EMULATOR_PORTS = {};\n`,
  'business.js':
    `export function askOwner() { return 'Ask Jordan.'; }\n` +
    `export function tellOwner() { return 'tell Jordan.'; }\n`,

  'toast.svelte.js':
    `export const toast = { success(){}, warn(){}, error(){}, info(){} };\n`,

  'firestore.js':
    `export const auth = {\n` +
    `  app: { name: 'test' },\n` +
    `  get currentUser() { return globalThis.__PT.currentUser; }\n` +
    `};\n` +
    `export function isOnline() { return globalThis.__PT.online; }\n` +
    `export function onNetChange() { return () => {}; }\n`,

  // The real patchData runs its builder TWICE — once to paint optimistically,
  // once inside the Firestore transaction. So does this one: a builder that
  // accumulated instead of assigning would produce two rows here and the shape
  // tests below would catch it. That is not incidental; it is the bug class
  // store.svelte.js warns about in patchData's own doc comment.
  'store.svelte.js':
    `export const store = { get raw() { return globalThis.__PT.raw; }, get currentUser() { return globalThis.__PT.currentUser; } };\n` +
    `export function viewerName() { return globalThis.__PT.viewerName; }\n` +
    `export function canManage() { return globalThis.__PT.isManager; }\n` +
    `export async function patchData(makePatch) {\n` +
    `  const T = globalThis.__PT;\n` +
    `  T.log.push('patch');\n` +
    `  T.patchCalls++;\n` +
    `  if (T.patchThrows) throw new Error(T.patchThrows);\n` +
    `  const raw = T.raw;\n` +
    `  makePatch(raw); T.builderRuns++;\n` +
    `  const patch = makePatch(raw) || {}; T.builderRuns++;\n` +
    `  T.lastPatch = patch;\n` +
    `  if (Object.keys(patch).length) T.raw = { ...raw, ...patch };\n` +
    `}\n`,

  'firebase-storage.js':
    `export function getStorage(app) { return { app }; }\n` +
    `export function connectStorageEmulator() {}\n` +
    `export function ref(_s, path) { return { fullPath: path, name: String(path).split('/').pop() }; }\n` +
    `export async function deleteObject(r) {\n` +
    `  const T = globalThis.__PT;\n` +
    `  T.log.push('delete');\n` +
    `  T.deleted.push(r.fullPath);\n` +
    `  if (T.deleteError) throw T.deleteError;\n` +
    `}\n` +
    `export async function getMetadata() {\n` +
    `  const T = globalThis.__PT;\n` +
    `  T.log.push('meta');\n` +
    `  if (T.metaError) throw T.metaError;\n` +
    `  return T.meta;\n` +
    `}\n` +
    `export async function getDownloadURL() { return 'https://example.invalid/o'; }\n` +
    `export function uploadBytesResumable() { throw new Error('upload not exercised here'); }\n` +
    `export async function listAll() { return { items: [] }; }\n`
};

const dir = mkdtempSync(join(tmpdir(), 'cwc-photo-tombstone-'));
let photos;
try {
  for (const [name, body] of Object.entries(STUBS)) writeFileSync(join(dir, name), body, 'utf8');

  const src = readFileSync(join(here, '..', 'src', 'lib', 'photos.js'), 'utf8');
  const rewritten = src.replace(/from ['"]firebase\/storage['"]/g, "from './firebase-storage.js'");
  // If photos.js ever stops importing firebase/storage the rewrite is a no-op
  // and the import below fails loudly — but say so here rather than making the
  // reader decode a module-resolution stack trace.
  ok('harness: the firebase/storage specifier was rewritten',
     rewritten !== src && !/from ['"]firebase\/storage['"]/.test(rewritten),
     'photos.js no longer imports firebase/storage the way this harness expects');
  writeFileSync(join(dir, 'photos.js'), rewritten, 'utf8');

  photos = await import(pathToFileURL(join(dir, 'photos.js')).href);
} catch (e) {
  console.error('\nphoto tombstone: could not load photos.js under stubs\n', e);
  try { rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  process.exit(1);
}

const {
  deletePhoto, canRemovePhoto, tombstoneFor, appendTombstone,
  TOMBSTONE_FIELD, TOMBSTONE_MAX, SELF_REMOVE_WINDOW_MS
} = photos;

// photos.js console.warns and console.errors on the failure paths ON PURPOSE —
// that noise is a diagnostic Sam's browser console should carry. In a test run
// it is just noise, so silence it around the cases that expect it.
const realWarn = console.warn, realError = console.error;
function quiet() { console.warn = () => {}; console.error = () => {}; }
function loud() { console.warn = realWarn; console.error = realError; }

const JOB_PATH = 'photos/jobs/j_1042/mfz3k1_a7b2.webp';
const ledger = () => (Array.isArray(PT.raw[TOMBSTONE_FIELD]) ? PT.raw[TOMBSTONE_FIELD] : []);

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE ROW — a record nobody can read is not a record
// ═══════════════════════════════════════════════════════════════════════════
section('row shape');
{
  const row = tombstoneFor(
    { path: JOB_PATH, bytes: 184320, uploadedAt: '2026-07-30T14:02:11.000Z' },
    { by: 'Ben', uid: 'uid_duk', at: '2026-08-02T09:15:00.000Z' }
  );

  eq('path is carried verbatim', row.path, JOB_PATH);
  eq('scope comes out of the path', row.scope, 'jobs');
  eq('jobId is the owner segment', row.jobId, 'j_1042');
  eq('by is the display name', row.by, 'Ben');
  eq('uid is the account behind the name', row.uid, 'uid_duk');
  eq('at is when the removal happened', row.at, '2026-08-02T09:15:00.000Z');
  eq('sizeBytes comes off the photo', row.sizeBytes, 184320);
  eq('takenAt is when the photo was taken', row.takenAt, '2026-07-30T14:02:11.000Z');

  // Every field the finding asked for, and nothing about the person beyond the
  // name already stamped on the upload.
  const keys = Object.keys(row).sort();
  ok('exactly the eight fields, no more',
     keys.join(',') === 'at,by,jobId,path,scope,sizeBytes,takenAt,uid',
     'keys were ' + keys.join(','));

  // A default clock, so a caller that forgets `at` still produces a dated row
  // rather than an undefined one.
  const auto = tombstoneFor(JOB_PATH, { by: 'Sam', uid: 'u1' });
  ok('at defaults to now, as a real ISO string',
     typeof auto.at === 'string' && !Number.isNaN(Date.parse(auto.at)),
     String(auto.at));

  // Unknown is honest. A zero size or an empty takenAt would read as a fact.
  ok('a bare path omits sizeBytes rather than claiming 0', !('sizeBytes' in auto));
  ok('a bare path omits takenAt rather than claiming ""', !('takenAt' in auto));

  const zero = tombstoneFor({ path: JOB_PATH, bytes: 0, uploadedAt: '' });
  ok('a zero byte count is omitted, not recorded', !('sizeBytes' in zero));
  ok('an empty takenAt is omitted, not recorded', !('takenAt' in zero));

  const nan = tombstoneFor({ path: JOB_PATH, bytes: 'lots' });
  ok('a non-numeric size is omitted rather than written as NaN', !('sizeBytes' in nan));

  // A malformed path still gets a row — the path itself is the evidence, and
  // refusing to record it would be the one failure mode we cannot afford.
  const odd = tombstoneFor('inbound/whatever.jpg', { by: 'Sam' });
  eq('an off-convention path still records the path', odd.path, 'inbound/whatever.jpg');
  eq('…with an empty scope rather than a guess', odd.scope, '');
  eq('…and an empty jobId rather than a guess', odd.jobId, '');

  const long = tombstoneFor(JOB_PATH, { by: 'x'.repeat(200) });
  eq('a runaway display name is capped at 60', long.by.length, 60);

  eq('a missing actor yields an empty name, not undefined', tombstoneFor(JOB_PATH).by, '');
  eq('a missing actor yields an empty uid, not undefined', tombstoneFor(JOB_PATH).uid, '');
  eq('no path at all yields an empty path, not undefined', tombstoneFor(null).path, '');
}

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE LEDGER — append, dedupe, ceiling, purity
// ═══════════════════════════════════════════════════════════════════════════
section('ledger');
{
  const row = tombstoneFor(JOB_PATH, { by: 'Ben', uid: 'u', at: 'T1' });

  const fresh = appendTombstone({}, row);
  ok('a doc with no ledger yet gets one', Array.isArray(fresh) && fresh.length === 1);
  eq('…holding the row', fresh[0].path, JOB_PATH);

  const prior = [tombstoneFor('photos/jobs/j_9/a.webp', { at: 'T0' })];
  const grown = appendTombstone({ [TOMBSTONE_FIELD]: prior }, row);
  eq('an existing ledger is appended to', grown.length, 2);
  eq('…newest last, so the array reads chronologically', grown[1].path, JOB_PATH);
  eq('…and the input array is not mutated', prior.length, 1);
  ok('…and the input array is not the output array', grown !== prior);

  // THE DOUBLE-TOMBSTONE GUARD. Two crew members on the same photo, a retry
  // after a flaky write, a re-run against an object the bucket already lost.
  const already = appendTombstone({ [TOMBSTONE_FIELD]: grown }, row);
  eq('a path already in the ledger returns null — the signal to write nothing', already, null);

  const sameObjectDifferentRow = appendTombstone(
    { [TOMBSTONE_FIELD]: grown },
    tombstoneFor(JOB_PATH, { by: 'Sam', uid: 'u2', at: 'T5' })
  );
  eq('…dedupe is on the object, not on who tapped or when', sameObjectDifferentRow, null);

  // A ledger with junk in it (a hand-edit, a partial write) must not throw on
  // the one path that has to work.
  const junk = appendTombstone({ [TOMBSTONE_FIELD]: [null, 3, { nope: 1 }] }, row);
  ok('junk rows are stepped over rather than thrown on', Array.isArray(junk) && junk.length === 4);
  const notArray = appendTombstone({ [TOMBSTONE_FIELD]: 'corrupt' }, row);
  ok('a non-array ledger is replaced, not appended to', Array.isArray(notArray) && notArray.length === 1);

  // The ceiling. Trimming is itself a loss of record, so it drops the OLDEST
  // and warns — but a full ledger must never block the write that follows it.
  const full = Array.from({ length: TOMBSTONE_MAX }, (_, i) =>
    tombstoneFor(`photos/jobs/j_x/${i}.webp`, { at: 'T' + i }));
  quiet();
  const trimmed = appendTombstone({ [TOMBSTONE_FIELD]: full }, row);
  loud();
  eq('the ledger stops at its ceiling', trimmed.length, TOMBSTONE_MAX);
  eq('…keeping the newest row', trimmed[trimmed.length - 1].path, JOB_PATH);
  eq('…and dropping the oldest', trimmed[0].path, 'photos/jobs/j_x/1.webp');
  ok('the ceiling is years of real deletions, not a week of them', TOMBSTONE_MAX >= 100);
}

// ═══════════════════════════════════════════════════════════════════════════
// 3 · EVIDENCE FIRST — the order of operations, and what happens when it fails
// ═══════════════════════════════════════════════════════════════════════════
section('evidence first');
{
  resetPT();
  const out = await deletePhoto({
    path: JOB_PATH, bytes: 184320, uploadedAt: '2026-07-30T14:02:11.000Z'
  });

  eq('a normal delete reports success', out, true);
  eq('the tombstone was written once', PT.patchCalls, 1);
  eq('the object was deleted once', PT.deleted.length, 1);
  eq('…at the right path, inside the business', PT.deleted[0], 'orgs/org_t/' + JOB_PATH);

  // THE INVERSION. This single assertion is the finding.
  ok('the tombstone is written BEFORE the object is deleted',
     PT.log.indexOf('patch') >= 0 &&
     PT.log.indexOf('patch') < PT.log.indexOf('delete'),
     'call order was ' + PT.log.join(' → '));

  eq('the patch touches exactly the ledger field',
     Object.keys(PT.lastPatch || {}).join(','), TOMBSTONE_FIELD);
  eq('one photo, one row', ledger().length, 1);
  eq('…the row is for the photo that went', ledger()[0].path, JOB_PATH);
  eq('…stamped with the person', ledger()[0].by, 'Ben');
  eq('…and their account', ledger()[0].uid, 'uid_duk');
  eq('…carrying the size it was', ledger()[0].sizeBytes, 184320);
  eq('…and when it was taken', ledger()[0].takenAt, '2026-07-30T14:02:11.000Z');

  // The real patchData runs the builder twice. Two runs, one row.
  eq('the builder ran twice, as the real write path runs it', PT.builderRuns, 2);
  ok('…and still produced one row, not two — the builder assigns, never accumulates',
     ledger().length === 1);
}

section('a tombstone that will not land blocks the delete');
{
  resetPT({ patchThrows: 'permission-denied' });
  quiet();
  const err = await rejects(deletePhoto({ path: JOB_PATH, bytes: 1000 }));
  loud();

  ok('deletePhoto refuses rather than resolving', err !== null);
  eq('THE OBJECT WAS NOT DELETED', PT.deleted.length, 0);
  ok('…and nothing in the call log says otherwise', !PT.log.includes('delete'),
     PT.log.join(' → '));
  eq('the failure is classified so callers can branch on it', err?.cwcKind, 'unrecorded');
  ok('the message says the photo was left alone',
     /left alone/i.test(String(err?.message)), String(err?.message));
  ok('…and does not shout at anyone',
     !/[A-Z]{3,}/.test(String(err?.message)) && !String(err?.message).includes('!'),
     String(err?.message));
}

section('offline is its own sentence, because it leads somewhere else');
{
  resetPT({ patchThrows: 'offline', online: false });
  quiet();
  const err = await rejects(deletePhoto(JOB_PATH));
  loud();
  eq('still no delete', PT.deleted.length, 0);
  ok('the copy names signal, not a mystery',
     /no signal/i.test(String(err?.message)), String(err?.message));
  ok('…and tells them what to do instead',
     /back in range/i.test(String(err?.message)), String(err?.message));
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · IDEMPOTENCE — one object, one row, however many taps
// ═══════════════════════════════════════════════════════════════════════════
section('an already-deleted path does not double-tombstone');
{
  resetPT();
  await deletePhoto({ path: JOB_PATH, bytes: 500 });
  eq('first tap: one row', ledger().length, 1);
  eq('first tap: one write', PT.patchCalls, 1);

  // Second tap. The object is gone from the bucket, which is what the second
  // crew member's phone reports — a normal Tuesday, per deletePhoto's own doc.
  PT.deleteError = Object.assign(new Error('not found'), { code: 'storage/object-not-found' });
  const again = await deletePhoto({ path: JOB_PATH, bytes: 500 });

  eq('second tap still reports success, not an error the crew must decode', again, true);
  eq('STILL ONE ROW', ledger().length, 1);
  eq('…and the second tap wrote nothing at all', PT.patchCalls, 1);

  // A third tap from a different person, in case the fast path is uid-shaped.
  PT.viewerName = 'Sam';
  PT.currentUser = { uid: 'uid_sam', org: 'org_t' };
  await deletePhoto({ path: JOB_PATH, bytes: 500 });
  eq('a different person tapping the same gone photo adds no row', ledger().length, 1);
  eq('…and the row still names whoever actually removed it', ledger()[0].by, 'Ben');
}

section('two different photos are two different rows');
{
  resetPT();
  await deletePhoto({ path: 'photos/jobs/j_1042/a.webp', bytes: 1 });
  await deletePhoto({ path: 'photos/jobs/j_1042/b.webp', bytes: 2 });
  eq('the ledger grows per object', ledger().length, 2);
  eq('…oldest first', ledger()[0].path, 'photos/jobs/j_1042/a.webp');
  eq('both writes happened', PT.patchCalls, 2);
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 · THE NARROWER RULE — mis-shots stay one tap, last week's does not
// ═══════════════════════════════════════════════════════════════════════════
section('who may remove what');
{
  ok('the self-remove window covers a visit, not a week',
     SELF_REMOVE_WINDOW_MS >= 30 * 60 * 1000 && SELF_REMOVE_WINDOW_MS <= 12 * 60 * 60 * 1000,
     String(SELF_REMOVE_WINDOW_MS));

  resetPT({ isManager: true });
  const asManager = canRemovePhoto(JOB_PATH);
  ok('a manager may remove any photo', asManager.ok);
  eq('…and the reason says why', asManager.reason, 'manager');

  resetPT({ isManager: false });
  const settled = canRemovePhoto(JOB_PATH);
  ok('a cleaner may NOT remove a photo that has settled into the record', !settled.ok);
  eq('…with a reason a caller can branch on', settled.reason, 'settled');
  ok('…and a sentence that points at the record, not at them',
     /job's record/i.test(settled.message) && /ask the office/i.test(settled.message),
     settled.message);
  ok('…which does not shout',
     !/[A-Z]{3,}/.test(settled.message) && !settled.message.includes('!'),
     settled.message);

  // The mis-shot: taken from this device, minutes ago. Still one tap.
  const mine = canRemovePhoto(RECENT_PATH, { isManager: false, now: NOW + 60_000 });
  ok('the shot they just took is still theirs to remove', mine.ok, JSON.stringify(mine));
  eq('…for the right reason', mine.reason, 'own-recent');

  // The boundary, both sides of it.
  ok('…right up to the edge of the window',
     canRemovePhoto(RECENT_PATH, { isManager: false, now: NOW + SELF_REMOVE_WINDOW_MS }).ok);
  ok('…and not one millisecond past it',
     !canRemovePhoto(RECENT_PATH, { isManager: false, now: NOW + SELF_REMOVE_WINDOW_MS + 1 }).ok);

  // Yesterday's upload, still sitting in this device's own record. Pruned on
  // load, so it reads exactly like a photo this device never touched.
  ok('a photo this device put up two days ago is no longer theirs to remove',
     !canRemovePhoto(STALE_PATH, { isManager: false, now: NOW }).ok);

  // Being a manager is checked live, not frozen at import — Sam switching to
  // "view as" a cleaner must lose the affordance with them.
  resetPT({ isManager: false });
  ok('the rule reads the CURRENT viewer, not one cached at import',
     !canRemovePhoto(JOB_PATH).ok);
  PT.isManager = true;
  ok('…and follows them back', canRemovePhoto(JOB_PATH).ok);

  eq('no path is not removable', canRemovePhoto('').ok, false);
  eq('…and says nothing about it', canRemovePhoto('').message, '');
}

section('the rule is enforced on the way to the bucket, not just in the UI');
{
  resetPT({ isManager: false });
  quiet();
  const err = await rejects(deletePhoto({ path: JOB_PATH, bytes: 900 }));
  loud();

  ok('a refused removal rejects', err !== null);
  eq('…deletes nothing', PT.deleted.length, 0);
  eq('…and writes NO tombstone, because nothing happened', PT.patchCalls, 0);
  eq('…classified for the caller', err?.cwcKind, 'settled');
  ok('…carrying the same sentence the strip shows',
     /ask the office/i.test(String(err?.message)), String(err?.message));

  // And the photo they just took still goes, from the same code path.
  resetPT({ isManager: false });
  const out = await deletePhoto({ path: RECENT_PATH, bytes: 900 });
  eq('the mis-shot they just took still deletes', out, true);
  eq('…and is still recorded', ledger().length, 1);
  eq('…against the path they took', ledger()[0].path, RECENT_PATH);
}

// ═══════════════════════════════════════════════════════════════════════════
// 6 · COMPLETING THE ROW — a bare path still produces a full record
// ═══════════════════════════════════════════════════════════════════════════
section('a bare path is filled in from the bucket');
{
  resetPT({
    meta: { size: 204800, timeCreated: '2026-07-01T00:00:00.000Z',
            customMetadata: { uploadedAt: '2026-06-30T18:44:00.000Z' } }
  });
  await deletePhoto(JOB_PATH);
  eq('the object metadata was consulted', PT.log.filter((x) => x === 'meta').length, 1);
  eq('…before the tombstone', PT.log.indexOf('meta') < PT.log.indexOf('patch'), true);
  eq('the row carries the real size', ledger()[0].sizeBytes, 204800);
  eq('…and the real taken-at, preferring the upload stamp', ledger()[0].takenAt, '2026-06-30T18:44:00.000Z');

  // A caller that already knows must not pay for a round trip.
  resetPT({ meta: { size: 1 } });
  await deletePhoto({ path: JOB_PATH, bytes: 700, uploadedAt: '2026-07-02T00:00:00.000Z' });
  eq('a complete photo row skips the metadata fetch', PT.log.includes('meta'), false);
  eq('…and records what the caller knew', ledger()[0].sizeBytes, 700);
}

section('a metadata failure never blocks the record');
{
  resetPT({ metaError: new Error('offline') });
  quiet();
  const out = await deletePhoto(JOB_PATH);
  loud();
  eq('the delete still goes through', out, true);
  eq('the tombstone is still written', ledger().length, 1);
  ok('…with the size simply absent rather than invented', !('sizeBytes' in ledger()[0]));
}

section('a bucket refusal after the record leaves the record standing');
{
  resetPT({ deleteError: Object.assign(new Error('nope'), { code: 'storage/unauthorized' }) });
  quiet();
  const err = await rejects(deletePhoto({ path: JOB_PATH, bytes: 50 }));
  loud();
  ok('the failure is surfaced', err !== null);
  eq('…classified', err?.cwcKind, 'unauthorized');
  // The row stays. It is the honest account: someone tried to remove this and
  // the bucket said no. A row without a matching gap is far cheaper than a gap
  // without a matching row.
  eq('the tombstone stays on the record', ledger().length, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// 7 · THE LEDGER IS PROTECTED
// ═══════════════════════════════════════════════════════════════════════════
section('handoff');
{
  eq('the ledger field is named for humans reading a JSON dump', TOMBSTONE_FIELD, 'photoTombstones');

  // The ledger is the only record a photo was removed. Crew can write it, so
  // the rules must let them add rows and never take any away.
  const rules = readFileSync(join(here, '..', '..', 'firestore.rules'), 'utf8');
  ok('the rules make the ledger append-only for crew',
     /function tombstonesOnlyGrow\(\)/.test(rules) && /&& tombstonesOnlyGrow\(\)/.test(rules));
  ok('…with the same ceiling photos.js trims to',
     new RegExp(`after\\.size\\(\\) <= ${TOMBSTONE_MAX}\\s`).test(rules)
       && rules.includes(`before.size() >= ${TOMBSTONE_MAX} &&`));
}

// ─── report ────────────────────────────────────────────────────────────────
try { rmSync(dir, { recursive: true, force: true }); } catch (_) {}

if (failures.length) {
  console.log('\nFAILURES:');
  for (const f of failures) console.log('  ✗ ' + f);
}
for (const s of sections) if (s.startsWith('NOTE:')) console.log('\n  ' + s);
console.log(`\nphoto tombstone: ${pass} passed, ${fail} failed  (${sections.filter((s) => !s.startsWith('NOTE:')).length} sections)\n`);
process.exit(fail ? 1 : 0);
