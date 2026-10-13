// CWC Pro v2 — JOB PHOTOS. The upload/list/delete pipeline over Firebase Storage.
//
// WHY THIS EXISTS. The bucket has been configured since day one (storageBucket
// in firestore.js) and nothing has ever written to it. Four real costs of that:
//
//   · A damage dispute ("your guy cracked my screen") has no pre-existing-
//     condition evidence. It is the customer's word against a memory.
//   · A four-person crew across three towns cannot be spot-checked. Sam finds
//     out a job was half-done when the client calls.
//   · A $4,000 commercial invoice ships with no completion documentation.
//   · Every marketing asset the business has was taken by accident.
//
// ─── THE FIELD CONSTRAINTS THAT SHAPED EVERY DECISION ────────────────────
//
// This runs on a cleaner's phone, in a driveway, on rural Ontario cell — the
// same network reality firestore.js's connectivity signal exists for. So:
//
//   COMPRESS BEFORE THE WIRE. A modern iPhone photo is 3–6 MB. Twelve of them
//   is 50 MB uploaded over a tethered LTE bar, which does not finish, and on a
//   metered plan the crew is paying for it. Everything is re-encoded to roughly
//   TARGET_BYTES at MAX_EDGE — a ~25× reduction that still reads clearly as
//   evidence of a screen, a frame, a streak.
//
//   RE-ENCODING IS ALSO THE PRIVACY FIX. A phone photo of a customer's house
//   carries EXIF: GPS coordinates to the metre, the device serial, the exact
//   timestamp. Uploading the original file would put a customer's home address
//   in a bucket behind a shareable URL. A canvas round-trip carries NO metadata
//   forward — that is the whole point, not a side effect. The one thing we must
//   consciously preserve is EXIF *orientation*, applied at decode time, or
//   stripping the tag would leave every portrait photo lying on its side.
//
//   OFFLINE MUST NOT LIE, AND MUST NOT LOSE. Firebase Storage has no offline
//   queue of its own — a resumable upload started with no data path just fails.
//   Silently dropping the photo is unacceptable (the crew has already driven
//   away), and pretending it uploaded is worse. So a NETWORK failure parks the
//   already-compressed blob in IndexedDB and flushes it the moment the radio
//   comes back, including across a reload. A PERMISSION failure never queues —
//   retrying that forever would just hide a broken rule from Sam.
//
//   HEIC IS A REAL FILE THE CREW WILL PICK. Safari decodes it; Chrome and
//   Firefox do not, at all. We fail that one honestly and tell the user the
//   exact iPhone setting that fixes it, rather than uploading a 4 MB blob the
//   app can never display.
//
// ─── PATH CONVENTION ──────────────────────────────────────────────────────
//
//   photos/{scope}/{ownerId}/{photoId}.{ext}
//
//   scope    'jobs' | 'clients' | 'batches' | 'commercial' | 'leads' | 'quotes'
//   ownerId  the record id (job id, client id, contractorBatch id…)
//   photoId  base36 millisecond stamp + 4 random chars — unique per device
//            without coordination, and lexicographically time-ordered, so a
//            plain name sort IS chronological order.
//
// ONE storage.rules block covers every scope because the shape is fixed. The
// segment count is load-bearing: `photos/{scope}/{ownerId}/{file}` matches four
// segments and nothing else, so a malformed id cannot write somewhere the rule
// does not cover. Both segments are validated here before any ref is minted.

// ─── WHY THIS IS STILL A STATIC IMPORT ────────────────────────────────────
// `firebase/storage` is not a boot dependency: this is the app's only importer
// of the subpackage, and its own two importers (DaySheet, PhotoStrip) are both
// authed-only. Because it is static, it is welded into the single `firebase`
// chunk — 593 KB raw / 138 KB gz, measured 2026-09-09 as fetched 1519-2050 ms
// on EVERY launch, before anyone has signed in. Nothing on a login screen can
// take a photo, so roughly 25-35 KB gz of that is spent for nothing.
//
// It stays static for one mechanical reason, not a design one:
// v2/scripts/photo-tombstone.test.mjs:188 loads this module under stubs by
// rewriting `from 'firebase/storage'`, and that rewrite cannot see an
// `import('firebase/storage')`. scripts/deploy.sh runs every v2/scripts/*.test
// suite as the deploy gate, so making this lazy without the matching one-line
// change in that harness takes the whole app's deploy down. The exact three-edit
// recipe is recorded in docs/MOBILE-PERF-PROGRAM.md under bundle-08.
//
// firestore and auth stay eager PERMANENTLY, for a real reason: firestore.js
// initialises app/auth/db at module evaluation and the store, the auth watcher
// and every operator-facing listener hang off that.
import {
  getStorage,
  connectStorageEmulator,
  ref as storageRef,
  uploadBytesResumable,
  getDownloadURL,
  getMetadata,
  deleteObject,
  listAll
} from 'firebase/storage';
import { auth, isOnline } from './firestore.js';
import { USE_EMULATORS, EMULATOR_HOST, EMULATOR_PORTS } from './env.js';
// The evidence ledger (see "Evidence record" below) rides on cwc/data through
// the app's ONE write path. patchData re-runs its builder inside a Firestore
// transaction, so a tombstone cannot be eaten by a concurrent writer, and it
// rolls the optimistic paint back if the server refuses — which is exactly the
// signal deletePhoto needs to know the removal was NOT recorded.
import { store, patchData, viewerName, canManage } from './store.svelte.js';
import { DEMO } from './demo.js';
import { askOwner, tellOwner } from './business.js';
import { toast } from './toast.svelte.js';

// ─── Tunables ─────────────────────────────────────────────────────────────

/** Longest edge after downscale. 1600 fills a laptop lightbox and still shows
 *  a hairline crack in a pane when you pinch into it on a phone. */
export const MAX_EDGE = 1600;
/** The size we aim for. Not a hard ceiling — see compressImage's ladder. */
export const TARGET_BYTES = 200 * 1024;
/** Anything past this we refuse to even decode. A 12 MP iPhone photo is ~5 MB;
 *  60 MB is a RAW or a video someone mis-picked, and decoding it on a phone is
 *  a browser crash, not a slow upload. */
export const MAX_SOURCE_BYTES = 60 * 1024 * 1024;
/** Files accepted in ONE pick. The crew genuinely selects 12; past 30 it is a
 *  mis-tap on "select all" in the camera roll. */
export const MAX_PER_BATCH = 30;
/** Photos held against one record. A job with 60 photos is a different feature
 *  (an album) and would make the strip unusable. */
export const MAX_PER_PREFIX = 60;
/** Two at a time. On one LTE bar, four parallel uploads all crawl and the first
 *  one finishes later than it would have alone. */
const UPLOAD_CONCURRENCY = 2;
/** Queued blobs older than this are dropped. A photo of a job from nine days
 *  ago that never found signal is not evidence anyone is still waiting for. */
const QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Hard ceiling on parked blobs (~8 MB at TARGET_BYTES each). */
const QUEUE_MAX = 40;

const VALID_SCOPE = /^[a-z][a-z0-9-]{0,23}$/;
const VALID_ID = /^[A-Za-z0-9_.-]{1,80}$/;

/** The scopes the storage rules block is written for. Extending this list means
 *  extending the rule in the same breath, or writes to the new scope 403. */
export const PHOTO_SCOPES = ['jobs', 'clients', 'batches', 'commercial', 'leads', 'quotes'];

// ─── Path helpers ─────────────────────────────────────────────────────────

/**
 * Build the storage prefix for a record. Throws on anything that would escape
 * the four-segment shape the rules match — a `/` or a `..` in an id is either a
 * bug upstream or an attempt to write outside the scope, and both must be loud.
 */
export function photoPrefix(scope, ownerId) {
  const s = String(scope || '').trim();
  const id = String(ownerId ?? '').trim();
  if (!VALID_SCOPE.test(s)) throw new Error(`[photos] invalid scope "${scope}"`);
  if (!VALID_ID.test(id) || id === '.' || id === '..') {
    throw new Error(`[photos] invalid record id "${ownerId}"`);
  }
  return `photos/${s}/${id}`;
}

/**
 * Normalize whatever the caller handed us into a prefix string. Components take
 * either a `jobId` (the common case) or an explicit prefix, so both land here.
 * Returns null rather than throwing — a drill that has not loaded its record
 * yet legitimately passes an empty id, and that is a "render nothing" state,
 * not an error.
 */
export function resolvePrefix(input, scope = 'jobs') {
  if (!input) return null;
  const raw = String(input).trim();
  if (!raw) return null;
  try {
    // Already a prefix (`photos/jobs/j_123`)? Re-validate its parts rather than
    // trusting the string — this is what a caller-built path has to clear.
    if (raw.startsWith('photos/')) {
      const parts = raw.replace(/\/+$/, '').split('/');
      if (parts.length !== 3) return null;
      return photoPrefix(parts[1], parts[2]);
    }
    return photoPrefix(scope, raw);
  } catch (e) {
    console.warn('[photos] bad prefix', input, e);
    return null;
  }
}

function newPhotoId() {
  return Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
}

// ─── Storage handle ───────────────────────────────────────────────────────
// Lazy, and hung off `auth.app` rather than getApp(). firestore.js owns
// initializeApp(); reading the app off the Auth instance it already exported
// makes the init order a compile-time fact instead of an import-order hope.

// ─── HOW LONG A DEAD RADIO IS ALLOWED TO LOOK LIKE A LIVE ONE ─────────────
// The SDK's defaults are written for a datacentre, not a basement:
// maxUploadRetryTime is TEN MINUTES and maxOperationRetryTime is two. On the
// one-bar connection this whole file is built around, that is exactly how long
// "Adding…" sits on screen before the offline queue below is ever reached.
//
// Which is the wrong way round. The queue is not a consolation prize — it is
// the good outcome: the blob is already compressed, already EXIF-stripped, and
// flushQueue() will send it by itself the moment the radio comes back. Failing
// FAST costs the crew nothing and buys them an honest answer while they are
// still standing there, in the cold, in gloves, wondering whether to tap again.
// Ten minutes of spinner is how a crew member learns to take the photo twice.
//
// 45s is comfortably longer than a ~200 KB upload needs on a genuinely working
// link, so a healthy phone never reaches it. 20s covers the metadata and
// download-URL calls, which are single small round-trips.
const MAX_UPLOAD_RETRY_MS = 45 * 1000;
const MAX_OPERATION_RETRY_MS = 20 * 1000;

let _storage = null;
// Every business's photos live under its own prefix in the bucket. The app
// keeps the short logical path (`photos/jobs/j_1/…`) everywhere else —
// records, tombstones, prefixes — and this is the one place it becomes a
// storage location. Storage rules check the same `orgs/{org}` prefix.
function fileRef(path) {
  const org = store.currentUser?.org;
  if (!org) throw new Error('Not signed in to a business.');
  return storageRef(storage(), `orgs/${org}/${String(path).replace(/^\/+/, '')}`);
}

/** The logical path for a storage location this file handed out. */
function logicalPath(fullPath) {
  return String(fullPath || '').replace(/^orgs\/[^/]+\//, '');
}

function storage() {
  if (!_storage) {
    _storage = getStorage(auth.app);
    if (USE_EMULATORS) connectStorageEmulator(_storage, EMULATOR_HOST, EMULATOR_PORTS.storage);
    // Writable properties on the Storage instance; set once, here, so every
    // call in this file inherits them and no caller has to remember.
    try {
      _storage.maxUploadRetryTime = MAX_UPLOAD_RETRY_MS;
      _storage.maxOperationRetryTime = MAX_OPERATION_RETRY_MS;
    } catch (_) { /* a future SDK that seals these is not a reason to fail */ }
  }
  return _storage;
}

// ─── Error classification ─────────────────────────────────────────────────
// The same discipline firestore.js applies to writes. Three outcomes only:
//   'queue'  — the network failed. Park the blob, flush on reconnect.
//   'fail'   — the server answered NO (rules, quota, bad file). Tell the user.
//   'cancel' — the user or an unmount stopped it. Say nothing.

const NET_CODES = new Set([
  'storage/retry-limit-exceeded',
  'storage/server-file-wrong-size'
]);
const NET_RE = /network|offline|unreachable|timed? ?out|failed to fetch|econn|retry limit/i;

const UPLOAD_COPY = {
  offline:     "No signal — the photo is saved on this phone and will upload by itself once you're back in range.",
  get unauthorized() { return `Couldn't upload — your account isn't allowed to add photos. ${askOwner()}`; },
  unauthenticated: "Couldn't upload — you've been signed out. Sign in again and try once more.",
  get quota() { return `Photo storage is full, so nothing was uploaded — ${tellOwner()}`; },
  toolarge:    'That file is too big to process on a phone. Take the photo with the camera instead of picking a video or a RAW file.',
  heic:        "This browser can't read iPhone HEIC photos. On the iPhone: Settings → Camera → Formats → Most Compatible, then take the photo again.",
  decode:      "That file isn't a photo this app can read.",
  unknown:     "Couldn't upload that photo. Try again."
};

function classifyUpload(err) {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || err || '');
  if (code === 'storage/canceled' || err?.name === 'AbortError') {
    return { outcome: 'cancel', kind: 'cancelled', message: '' };
  }
  if (code === 'storage/unauthorized') {
    return { outcome: 'fail', kind: 'unauthorized', message: UPLOAD_COPY.unauthorized };
  }
  if (code === 'storage/unauthenticated') {
    return { outcome: 'fail', kind: 'unauthenticated', message: UPLOAD_COPY.unauthenticated };
  }
  if (code === 'storage/quota-exceeded') {
    return { outcome: 'fail', kind: 'quota', message: UPLOAD_COPY.quota };
  }
  if (err?.cwcKind && UPLOAD_COPY[err.cwcKind]) {
    // Thrown by our own decode/compress stage — it already knows exactly what
    // went wrong and its copy is more useful than anything we could infer.
    return { outcome: 'fail', kind: err.cwcKind, message: UPLOAD_COPY[err.cwcKind] };
  }
  if (NET_CODES.has(code) || NET_RE.test(msg) || !isOnline()) {
    return { outcome: 'queue', kind: 'offline', message: UPLOAD_COPY.offline };
  }
  return { outcome: 'fail', kind: 'unknown', message: UPLOAD_COPY.unknown };
}

function fail(kind, extra = '') {
  const e = new Error(`[photos] ${kind}${extra ? ': ' + extra : ''}`);
  e.cwcKind = kind;
  return e;
}

// ─── Decode ───────────────────────────────────────────────────────────────

function isHeic(file) {
  const t = String(file?.type || '').toLowerCase();
  const n = String(file?.name || '').toLowerCase();
  return t.includes('heic') || t.includes('heif') || /\.(heic|heif)$/.test(n);
}

const DECODE_TIMEOUT_MS = 25000;

/**
 * Decode to something drawable, with EXIF orientation APPLIED to the pixels.
 *
 * `imageOrientation: 'from-image'` is the load-bearing option: because we are
 * about to throw the metadata away, a photo shot in portrait would otherwise be
 * baked sideways forever. The <img> fallback gets the same behaviour for free —
 * browsers honour the orientation tag when rendering.
 */
async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (bmp && bmp.width > 0 && bmp.height > 0) {
        return {
          src: bmp,
          width: bmp.width,
          height: bmp.height,
          release: () => { try { bmp.close?.(); } catch (_) {} }
        };
      }
      try { bmp?.close?.(); } catch (_) {}
    } catch (_) {
      // Falls through to the <img> path. Safari has historically been the one
      // that decodes a file createImageBitmap refuses, and vice versa.
    }
  }
  return await decodeViaImg(file);
}

function decodeViaImg(file) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = URL.createObjectURL(file); }
    catch (e) { reject(fail('decode', 'object URL')); return; }
    const img = new Image();
    let settled = false;
    // A corrupt or truncated file can leave an <img> in limbo with neither
    // event firing — on a phone that reads as the app hanging on "Adding…".
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      img.src = '';
      URL.revokeObjectURL(url);
      reject(fail('decode', 'timed out'));
    }, DECODE_TIMEOUT_MS);
    img.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!img.naturalWidth || !img.naturalHeight) {
        URL.revokeObjectURL(url);
        reject(fail('decode', 'zero dimensions'));
        return;
      }
      resolve({
        src: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        release: () => URL.revokeObjectURL(url)
      });
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      reject(fail(isHeic(file) ? 'heic' : 'decode'));
    };
    img.src = url;
  });
}

// ─── Encode ───────────────────────────────────────────────────────────────

let _webpOk = null;
async function webpSupported() {
  if (_webpOk !== null) return _webpOk;
  try {
    const c = document.createElement('canvas');
    c.width = 1; c.height = 1;
    const b = await canvasToBlob(c, 'image/webp', 0.8);
    _webpOk = !!b && b.type === 'image/webp';
  } catch (_) {
    _webpOk = false;
  }
  return _webpOk;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    try { canvas.toBlob((b) => resolve(b), type, quality); }
    catch (_) { resolve(null); }
  });
}

function releaseCanvas(c) {
  // iOS holds canvas backing stores far longer than the JS object lives.
  // Zeroing the dimensions is the documented way to hand the memory back —
  // it is the difference between twelve photos and a reloaded tab.
  if (!c) return;
  try { c.width = 0; c.height = 0; } catch (_) {}
}

/**
 * Downscale with stepped halving. A single drawImage from 4032px straight to
 * 1600px uses a 2-tap filter and produces visible aliasing on exactly the
 * high-frequency detail this feature is for (screen mesh, frame edges, a
 * hairline crack). Halving first costs two extra draws and looks correct.
 */
function drawScaled(src, sw, sh, dw, dh) {
  let cur = src, cw = sw, ch = sh, scratch = null;
  while (cw >= dw * 2 && ch >= dh * 2) {
    const nw = Math.max(dw, Math.round(cw / 2));
    const nh = Math.max(dh, Math.round(ch / 2));
    const step = document.createElement('canvas');
    step.width = nw; step.height = nh;
    const sx = step.getContext('2d');
    if (!sx) break;
    sx.imageSmoothingEnabled = true;
    sx.imageSmoothingQuality = 'high';
    sx.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh);
    if (scratch) releaseCanvas(scratch);
    scratch = step; cur = step; cw = nw; ch = nh;
  }
  const out = document.createElement('canvas');
  out.width = dw; out.height = dh;
  const ox = out.getContext('2d');
  if (!ox) { releaseCanvas(scratch); releaseCanvas(out); throw fail('decode', 'no 2d context'); }
  ox.imageSmoothingEnabled = true;
  ox.imageSmoothingQuality = 'high';
  ox.drawImage(cur, 0, 0, cw, ch, 0, 0, dw, dh);
  if (scratch) releaseCanvas(scratch);
  return out;
}

// Quality ladder, then dimension ladder. We walk quality down first because
// 1600px at q0.5 reads better than 1024px at q0.82 for the thing we care about
// (is there a crack in that pane?).
const QUALITY_STEPS = [0.82, 0.72, 0.62, 0.5, 0.4];
const EDGE_STEPS = [MAX_EDGE, 1280, 1024];

/**
 * File → { blob, ext, mime, width, height, bytes, origBytes, scaled }.
 *
 * The returned blob carries NO metadata of any kind — no GPS, no device, no
 * timestamp. That is a guarantee of the canvas round-trip, and it is the reason
 * we never upload the original bytes even when they are already small.
 */
export async function compressImage(file, opts = {}) {
  const targetBytes = opts.targetBytes || TARGET_BYTES;
  const maxEdge = opts.maxEdge || MAX_EDGE;

  if (!file) throw fail('decode', 'no file');
  if (file.size > MAX_SOURCE_BYTES) throw fail('toolarge');
  // Caught before the decode attempt so the message names HEIC specifically,
  // rather than the generic "isn't a photo this app can read" a failed decode
  // would produce in Chrome.
  if (isHeic(file) && typeof createImageBitmap !== 'function') throw fail('heic');

  let decoded;
  try {
    decoded = await decodeImage(file);
  } catch (e) {
    if (e?.cwcKind) throw e;
    throw fail(isHeic(file) ? 'heic' : 'decode', String(e?.message || e));
  }

  const useWebp = await webpSupported();
  const mime = useWebp ? 'image/webp' : 'image/jpeg';
  const ext = useWebp ? 'webp' : 'jpg';

  let best = null, bestW = 0, bestH = 0;
  try {
    for (const edge of EDGE_STEPS) {
      if (edge > maxEdge) continue;
      const scale = Math.min(1, edge / Math.max(decoded.width, decoded.height));
      const dw = Math.max(1, Math.round(decoded.width * scale));
      const dh = Math.max(1, Math.round(decoded.height * scale));
      let canvas;
      try {
        canvas = drawScaled(decoded.src, decoded.width, decoded.height, dw, dh);
      } catch (e) {
        if (best) break;           // a smaller step already produced something
        throw e;
      }
      try {
        for (const q of QUALITY_STEPS) {
          const blob = await canvasToBlob(canvas, mime, q);
          if (!blob) continue;
          if (!best || blob.size < best.size) { best = blob; bestW = dw; bestH = dh; }
          if (blob.size <= targetBytes) {
            return {
              blob, ext, mime,
              width: dw, height: dh,
              bytes: blob.size,
              origBytes: file.size,
              scaled: scale < 1
            };
          }
        }
      } finally {
        releaseCanvas(canvas);
      }
      // Still over target at this edge — the next EDGE_STEP is the lever left.
    }
  } finally {
    decoded.release();
  }

  if (!best) throw fail('decode', 'encoder returned nothing');
  // Over target but as small as this pipeline gets. Ship it: a 340 KB photo
  // that exists beats a perfect one that was refused. (Still re-encoded, so
  // still stripped of EXIF — the privacy guarantee never bends.)
  return {
    blob: best, ext, mime,
    width: bestW, height: bestH,
    bytes: best.size,
    origBytes: file.size,
    scaled: true
  };
}

// ─── The offline queue ────────────────────────────────────────────────────
// IndexedDB, because it is the only browser store that takes a Blob and the
// only one that survives the tab being killed when the phone goes in a pocket.
// Everything degrades to memory-only if IDB is unavailable (Safari private
// mode) — degraded, but never silent: `durable:false` rides on the descriptor
// so the UI can say the photo is only held until the app is closed.

const DB_NAME = 'cwc-photos';
const DB_VERSION = 1;
const STORE = 'pending';

let dbPromise = null;
let idbUsable = true;

function openDb() {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    idbUsable = false;
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }
  dbPromise = new Promise((resolve) => {
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); }
    catch (_) { idbUsable = false; resolve(null); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { idbUsable = false; resolve(null); };
    req.onblocked = () => { idbUsable = false; resolve(null); };
  });
  return dbPromise;
}

function idbRun(mode, fn) {
  return openDb().then((db) => {
    if (!db) return null;
    return new Promise((resolve) => {
      let tx;
      try { tx = db.transaction(STORE, mode); }
      catch (_) { resolve(null); return; }
      const store = tx.objectStore(STORE);
      let result = null;
      try { result = fn(store); } catch (_) { /* resolved as null below */ }
      tx.oncomplete = () => resolve(result && result.__req ? result.__req.result : result);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  }).catch(() => null);
}

const wrapReq = (req) => ({ __req: req });

// Live mirror of the queue, keyed by id. Blobs stay here for the session so a
// retry never re-reads IDB, and object URLs for the pending thumbnails hang off
// it (created once, revoked on removal — an un-revoked blob URL is a leak that
// survives every navigation).
const pending = new Map();
const queueSubs = new Set();
let queueHydrated = false;

function descriptorOf(rec) {
  return {
    id: rec.id,
    prefix: rec.prefix,
    path: rec.path,
    name: rec.name,
    bytes: rec.bytes,
    width: rec.width,
    height: rec.height,
    queuedAt: rec.queuedAt,
    tries: rec.tries || 0,
    lastError: rec.lastError || null,
    durable: rec.durable !== false,
    previewUrl: rec.previewUrl || null,
    queued: true
  };
}

function emitQueue() {
  const list = [...pending.values()].map(descriptorOf);
  for (const fn of [...queueSubs]) {
    try { fn(list); } catch (e) { console.error('[photos] queue subscriber threw', e); }
  }
}

/**
 * Subscribe to the pending-upload queue. Fires immediately with the current
 * list, then on every change. Returns an idempotent unsubscribe.
 */
export function onPhotoQueueChange(fn) {
  if (typeof fn !== 'function') return () => {};
  queueSubs.add(fn);
  // Deliver what we know NOW, then kick hydration — anything a killed tab left
  // in IndexedDB arrives through the normal emit, so subscribers see one
  // consistent stream instead of a synchronous list plus a surprise.
  try { fn([...pending.values()].map(descriptorOf)); } catch (_) {}
  hydrateQueue().catch(() => {});
  let live = true;
  return () => {
    if (!live) return;
    live = false;
    queueSubs.delete(fn);
  };
}

/** Pending uploads for one prefix, oldest first. */
export function queuedFor(prefix) {
  if (!prefix) return [];
  return [...pending.values()]
    .filter((r) => r.prefix === prefix)
    .sort((a, b) => a.queuedAt - b.queuedAt)
    .map(descriptorOf);
}

/** Total photos waiting for signal, across every record. */
export function pendingCount() {
  return pending.size;
}

function previewFor(rec) {
  if (rec.previewUrl || !rec.blob) return rec.previewUrl;
  try { rec.previewUrl = URL.createObjectURL(rec.blob); } catch (_) { rec.previewUrl = null; }
  return rec.previewUrl;
}

function dropPending(id) {
  const rec = pending.get(id);
  if (rec?.previewUrl) { try { URL.revokeObjectURL(rec.previewUrl); } catch (_) {} }
  pending.delete(id);
  idbRun('readwrite', (s) => s.delete(id));
}

/** Read whatever survived a reload back into the live mirror. Idempotent. */
async function hydrateQueue() {
  if (queueHydrated) return;
  queueHydrated = true;
  const rows = await idbRun('readonly', (s) => wrapReq(s.getAll()));
  if (!Array.isArray(rows) || rows.length === 0) return;
  const now = Date.now();
  let changed = false;
  for (const rec of rows) {
    if (!rec?.id) continue;
    if (now - (rec.queuedAt || 0) > QUEUE_TTL_MS) {
      console.warn('[photos] dropping a queued photo older than the retention window', rec.path);
      idbRun('readwrite', (s) => s.delete(rec.id));
      continue;
    }
    if (pending.has(rec.id)) continue;
    pending.set(rec.id, rec);
    previewFor(rec);
    changed = true;
  }
  if (changed) emitQueue();
}

async function enqueue(rec) {
  await hydrateQueue();
  // Ceiling first, oldest out. A queue that grows without bound on a phone that
  // never regains signal eventually takes the origin's whole storage budget
  // with it — and Firestore's IndexedDB cache lives in the same budget.
  while (pending.size >= QUEUE_MAX) {
    const oldest = [...pending.values()].sort((a, b) => a.queuedAt - b.queuedAt)[0];
    if (!oldest) break;
    console.warn('[photos] queue full — dropping the oldest parked photo', oldest.path);
    dropPending(oldest.id);
  }
  rec.durable = idbUsable;
  pending.set(rec.id, rec);
  previewFor(rec);
  const stored = await idbRun('readwrite', (s) => s.put({
    id: rec.id, prefix: rec.prefix, path: rec.path, name: rec.name,
    blob: rec.blob, contentType: rec.contentType, meta: rec.meta,
    bytes: rec.bytes, width: rec.width, height: rec.height,
    queuedAt: rec.queuedAt, tries: rec.tries || 0, lastError: rec.lastError || null
  }));
  if (stored === null && idbUsable) {
    // put() failed even though the DB opened — quota, or a Blob the store
    // refused. The photo is still held in memory for this session; say so.
    rec.durable = false;
  }
  emitQueue();
  return descriptorOf(rec);
}

let flushing = false;

/**
 * Push everything parked back at the bucket. Safe to call at any time — it
 * no-ops while offline or already running, and each success is committed one at
 * a time so a mid-flush signal drop keeps the rest queued rather than losing
 * the batch.
 *
 * @returns {Promise<{ sent: number, left: number }>}
 */
export async function flushQueue({ quiet = false } = {}) {
  await hydrateQueue();
  if (flushing || DEMO) return { sent: 0, left: pending.size };
  if (pending.size === 0) return { sent: 0, left: 0 };
  if (!isOnline() || !auth.currentUser) return { sent: 0, left: pending.size };

  flushing = true;
  let sent = 0;
  try {
    const batch = [...pending.values()].sort((a, b) => a.queuedAt - b.queuedAt);
    for (const rec of batch) {
      if (!pending.has(rec.id)) continue;         // deleted while we worked
      if (!isOnline()) break;
      try {
        await putBlob(rec.path, rec.blob, rec.contentType, rec.meta);
        // It is in the bucket now, so it is evidence now — and the window in
        // which whoever took it can still take it back opens here.
        markTakenHere(rec.path);
        dropPending(rec.id);
        sent++;
        emitQueue();
      } catch (err) {
        const info = classifyUpload(err);
        rec.tries = (rec.tries || 0) + 1;
        rec.lastError = info.kind;
        if (info.outcome === 'queue') {
          // Still no usable path. Leave everything parked and stop — hammering
          // the rest of the batch against a dead radio just burns the tail.
          emitQueue();
          break;
        }
        // The server answered. Retrying forever would hide a broken rule, so
        // the photo leaves the queue and the failure is spoken once.
        console.error('[photos] queued upload refused — dropping', rec.path, err);
        dropPending(rec.id);
        if (!quiet) toast.warn(info.message, { key: 'photo:' + info.kind, duration: 9000, icon: 'image' });
        emitQueue();
      }
    }
  } finally {
    flushing = false;
  }
  if (sent > 0 && !quiet) {
    toast.success(sent === 1 ? 'Photo uploaded.' : `${sent} photos uploaded.`, { key: 'photo:flushed' });
  }
  return { sent, left: pending.size };
}

// Flush on reconnect. `online` is necessary but not sufficient on rural cell
// (see firestore.js) — it is a good moment to TRY, and a failure just re-parks
// everything, so an optimistic attempt costs nothing.
if (typeof window !== 'undefined' && !DEMO) {
  window.addEventListener('online', () => { flushQueue().catch(() => {}); });
  // And once on boot, after the first paint, for whatever a killed tab left.
  const boot = () => { hydrateQueue().then(() => flushQueue().catch(() => {})); };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(boot, { timeout: 4000 });
  else setTimeout(boot, 2500);
}

// ─── Upload ───────────────────────────────────────────────────────────────

function putBlob(path, blob, contentType, customMetadata, onTick) {
  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(fileRef(path), blob, {
      contentType,
      // Paths are unique forever, so the object at a path never changes and can
      // be cached hard. This is what makes a revisited job's strip paint from
      // disk instead of re-downloading twelve photos on cell data.
      cacheControl: 'public, max-age=31536000, immutable',
      customMetadata
    });
    onTick?.(task);
    task.on(
      'state_changed',
      (snap) => onTick?.(task, snap),
      (err) => reject(err),
      () => resolve(task.snapshot)
    );
  });
}

function metaStrings(obj) {
  // customMetadata values must be strings, and a number sneaking in fails the
  // whole upload with an unhelpful invalid-argument.
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === '') continue;
    out[k] = String(v);
  }
  return out;
}

/**
 * Compress and upload a set of files under `prefix`.
 *
 * @param prefix   'photos/jobs/j_123' — from photoPrefix() / resolvePrefix()
 * @param files    FileList or File[]
 * @param opts.onProgress  ({ index, total, name, phase, pct, overallPct }) => void
 *                 phase: 'compressing' | 'uploading' | 'done' | 'queued' | 'failed'
 * @param opts.onPhoto     (photo) => void — fired per finished upload, so the
 *                 strip can paint each one as it lands instead of all at the end
 * @param opts.signal      AbortSignal — cancels the pending files and the
 *                 in-flight task (a closed drill must not keep uploading)
 * @param opts.existingCount  how many photos the record already holds, for the
 *                 MAX_PER_PREFIX ceiling
 * @param opts.caption     optional note stored on every file in the batch
 *
 * @returns { uploaded: Photo[], queued: Descriptor[], failed: [{name,kind,message}], skipped: [] }
 */
export async function uploadPhotos(prefix, files, opts = {}) {
  const list = Array.from(files || []).filter((f) => f && f.size > 0);
  const result = { uploaded: [], queued: [], failed: [], skipped: [] };
  if (!prefix || list.length === 0) return result;

  // Anything the file picker handed us that is not an image at all — a PDF, a
  // video, a .zip. Rejected before decode so the message names the file.
  const images = [];
  for (const f of list) {
    const looksImage = /^image\//i.test(f.type || '') || isHeic(f) ||
                       /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif)$/i.test(f.name || '');
    if (!looksImage) result.skipped.push({ name: f.name || 'file', kind: 'notimage', message: 'Not a photo — skipped.' });
    else images.push(f);
  }

  let queue = images;
  if (queue.length > MAX_PER_BATCH) {
    for (const f of queue.slice(MAX_PER_BATCH)) {
      result.skipped.push({ name: f.name || 'photo', kind: 'batch', message: `Only ${MAX_PER_BATCH} photos at a time.` });
    }
    queue = queue.slice(0, MAX_PER_BATCH);
  }
  const room = Math.max(0, MAX_PER_PREFIX - (opts.existingCount || 0));
  if (queue.length > room) {
    for (const f of queue.slice(room)) {
      result.skipped.push({ name: f.name || 'photo', kind: 'full', message: `This record already holds ${MAX_PER_PREFIX} photos.` });
    }
    queue = queue.slice(0, room);
  }
  if (queue.length === 0) return result;

  const total = queue.length;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const signal = opts.signal || null;
  const uploadedBy = String(opts.uploadedBy || '').slice(0, 60);

  // Per-file fraction, so overall progress moves smoothly rather than in
  // 1/12ths. Compression is a fifth of the work a phone actually notices.
  const frac = new Array(total).fill(0);
  const overall = () => Math.round((frac.reduce((a, b) => a + b, 0) / total) * 100);
  const tick = (i, phase, pct, name) => {
    frac[i] = Math.max(0, Math.min(1, pct / 100));
    onProgress?.({ index: i, total, name, phase, pct: Math.round(pct), overallPct: overall() });
  };

  let nextIndex = 0;
  const workers = new Array(Math.min(UPLOAD_CONCURRENCY, total)).fill(0).map(async () => {
    while (true) {
      const i = nextIndex++;
      if (i >= total) return;
      if (signal?.aborted) return;
      const file = queue[i];
      const name = file.name || `photo-${i + 1}`;
      try {
        tick(i, 'compressing', 2, name);
        const shot = await compressImage(file, opts);
        if (signal?.aborted) return;
        tick(i, 'compressing', 18, name);

        const id = newPhotoId();
        const path = `${prefix}/${id}.${shot.ext}`;
        const meta = metaStrings({
          uploadedBy,
          uploadedAt: new Date().toISOString(),
          w: shot.width,
          h: shot.height,
          origBytes: shot.origBytes,
          origName: name.slice(0, 80),
          caption: opts.caption || ''
        });

        if (DEMO) {
          // Sandbox: `npm run dev` is always DEMO, so this is the path every
          // local click takes. Real Storage is never touched — the photo lives
          // as an object URL for the session, exactly like the seeded data.
          const photo = demoPut(prefix, path, shot, meta, name);
          markTakenHere(path);
          tick(i, 'done', 100, name);
          result.uploaded.push(photo);
          opts.onPhoto?.(photo);
          continue;
        }

        try {
          await putBlob(path, shot.blob, shot.mime, meta, (task, snap) => {
            if (signal?.aborted) { try { task.cancel(); } catch (_) {} return; }
            if (!snap || !snap.totalBytes) return;
            tick(i, 'uploading', 18 + (snap.bytesTransferred / snap.totalBytes) * 80, name);
          });
        } catch (err) {
          const info = classifyUpload(err);
          if (info.outcome === 'cancel') return;
          if (info.outcome === 'queue') {
            // Compressed, EXIF-stripped, and parked. The crew's work is not
            // lost — it goes up by itself the moment the phone finds a tower.
            const desc = await enqueue({
              id, prefix, path, name,
              blob: shot.blob, contentType: shot.mime, meta,
              bytes: shot.bytes, width: shot.width, height: shot.height,
              queuedAt: Date.now(), tries: 1, lastError: 'offline'
            });
            result.queued.push(desc);
            tick(i, 'queued', 100, name);
            continue;
          }
          result.failed.push({ name, kind: info.kind, message: info.message });
          tick(i, 'failed', 100, name);
          continue;
        }

        // In the bucket, so it is evidence — and the self-remove window for
        // the person who just took it starts here. See canRemovePhoto().
        markTakenHere(path);

        // ─── THE BYTES ARE SAFE; THE URL IS A SEPARATE ROUND TRIP ─────────
        // getDownloadURL() is its own REST call AFTER the upload has committed,
        // so on a degraded link it is entirely possible for the photo to be in
        // the bucket and this call to still time out. Letting that throw fell
        // into the catch below and reported the file as FAILED — which is a lie
        // the crew acts on: they tap again and the record gets the same photo
        // twice, under two ids, because the path is minted per attempt.
        //
        // So a missing URL is never an upload failure. The photo counts as
        // uploaded (it is), and onPhoto is simply not fired for it — painting a
        // tile with an empty src would show the crew a broken image for
        // something that worked. It resolves normally through listPhotos() the
        // next time the record is opened.
        let url = '';
        try {
          url = await getDownloadURL(fileRef(path));
        } catch (e) {
          console.warn('[photos] uploaded, but the download URL did not resolve', path, e);
        }
        const photo = {
          path, url, id,
          name,
          bytes: shot.bytes,
          width: shot.width,
          height: shot.height,
          contentType: shot.mime,
          uploadedAt: meta.uploadedAt,
          uploadedBy: meta.uploadedBy || '',
          caption: meta.caption || ''
        };
        result.uploaded.push(photo);
        if (url) opts.onPhoto?.(photo);
        tick(i, 'done', 100, name);
      } catch (err) {
        const info = classifyUpload(err);
        if (info.outcome === 'cancel') return;
        console.error('[photos] upload failed', name, err);
        result.failed.push({ name, kind: info.kind, message: info.message });
        tick(i, 'failed', 100, name);
      }
    }
  });

  await Promise.all(workers);
  result.uploaded.sort((a, b) => a.path.localeCompare(b.path));
  return result;
}

// ─── List ─────────────────────────────────────────────────────────────────

/**
 * Every photo under `prefix`, oldest first (the photoId is a sortable time
 * stamp, so name order IS chronological — which is what a before/after strip
 * needs to read correctly).
 *
 * A single object that fails to resolve (deleted by another device between the
 * list and the fetch) is skipped rather than failing the whole strip.
 */
export async function listPhotos(prefix) {
  if (!prefix) return [];
  if (DEMO) return demoList(prefix);
  const res = await listAll(fileRef(prefix));
  const items = res.items.slice().sort((a, b) => a.name.localeCompare(b.name));
  const out = await Promise.all(items.map(async (item) => {
    try {
      const [url, md] = await Promise.all([getDownloadURL(item), getMetadata(item)]);
      const cm = md.customMetadata || {};
      return {
        path: logicalPath(item.fullPath),
        id: item.name.replace(/\.[^.]+$/, ''),
        url,
        name: cm.origName || item.name,
        bytes: md.size || 0,
        width: Number(cm.w) || 0,
        height: Number(cm.h) || 0,
        contentType: md.contentType || '',
        uploadedAt: cm.uploadedAt || md.timeCreated || '',
        uploadedBy: cm.uploadedBy || '',
        caption: cm.caption || ''
      };
    } catch (e) {
      console.warn('[photos] skipping an unreadable object', item.fullPath, e);
      return null;
    }
  }));
  return out.filter(Boolean);
}

// ─── Evidence record ──────────────────────────────────────────────────────
//
// A job photo is damage-dispute evidence. storage.rules opens by saying so in
// its own words — the integrity of one of these objects matters as much as its
// confidentiality — and nothing in firebase.json turns on bucket Object
// Versioning or soft-delete retention. So until now a deleteObject() was the
// end of the story: no version to restore, no row anywhere saying the object
// had ever existed. A week later, when the customer calls about a cracked
// pane, there was nothing to look at and nothing to say.
//
// THIS IS NOT A SUSPICION OF THE CREW. They delete mis-shots — a thumb over
// the lens, a photo of a boot, the same window twice — many times a season,
// and that has to stay a one-tap thing. What changes is only that the FACT of
// a removal outlives the file. Six fields, all about the object; the only
// thing recorded about the person is the name already stamped on every upload.
//
// TWO RULES, and the order of the first one is the whole point:
//
//   1. EVIDENCE FIRST. The tombstone is written BEFORE deleteObject(). If that
//      write is refused — no signal, a rules failure, the doc guard — the
//      photo is NOT deleted and the failure is spoken plainly. This inverts
//      the usual optimistic order on purpose: the one state we can never
//      recover from is "gone, and unrecorded".
//
//   2. RECENT AND YOURS. See canRemovePhoto().

/** Where the ledger lives on cwc/data. */
export const TOMBSTONE_FIELD = 'photoTombstones';

/** Ceiling on the ledger. A tombstone is ~200 bytes and real deletions are
 *  rare, so this is years of them — the cap exists only so a runaway caller
 *  cannot eat the fat doc's 1 MB budget. Trimming drops the OLDEST rows and
 *  says so loudly, because that is itself a loss of record. */
export const TOMBSTONE_MAX = 250;

/**
 * One ledger row. Pure — no clock, no auth, no I/O — so its shape can be
 * pinned by a test and read by a human a year later with no decoder.
 *
 * `by` is the display name Sam knows them by; `uid` is the account, which the
 * display name can be changed under. Both, or the row answers half a question.
 */
export function tombstoneFor(photoOrPath, actor = {}) {
  const path = typeof photoOrPath === 'string' ? photoOrPath : String(photoOrPath?.path || '');
  const photo = typeof photoOrPath === 'object' && photoOrPath ? photoOrPath : null;
  // photos/{scope}/{ownerId}/{file} — the same four segments photoPrefix()
  // mints and storage.rules matches. Anything else records what it can.
  const parts = path.split('/');
  const four = parts.length === 4 && parts[0] === 'photos';
  const row = {
    path,
    scope: four ? parts[1] : '',
    // The record the photo belonged to. For scope 'jobs' — which is every
    // PhotoStrip on a job — this IS the job id.
    jobId: four ? parts[2] : '',
    by: String(actor.by || '').slice(0, 60),
    uid: String(actor.uid || ''),
    at: actor.at || new Date().toISOString()
  };
  const bytes = Number(photo?.bytes);
  if (Number.isFinite(bytes) && bytes > 0) row.sizeBytes = Math.round(bytes);
  const takenAt = photo?.uploadedAt ? String(photo.uploadedAt) : '';
  if (takenAt) row.takenAt = takenAt;
  return row;
}

/**
 * Append one row to the ledger held on `raw`. Returns the NEW array, or null
 * when this path is already recorded — which is the caller's signal to skip
 * the write entirely rather than tombstone the same object twice.
 *
 * Pure over `raw` on purpose: patchData runs its builder twice (once to paint,
 * once inside the transaction), so a builder that accumulated would double-
 * write. Assign, never accumulate.
 */
export function appendTombstone(raw, row) {
  const prev = Array.isArray(raw?.[TOMBSTONE_FIELD]) ? raw[TOMBSTONE_FIELD] : [];
  if (prev.some((t) => t && t.path === row.path)) return null;
  const next = [...prev, row];
  if (next.length > TOMBSTONE_MAX) {
    console.warn(
      `[photos] the photo-removal ledger is at its ${TOMBSTONE_MAX}-row ceiling — ` +
      'the oldest rows are being dropped; this is a loss of record.'
    );
    return next.slice(-TOMBSTONE_MAX);
  }
  return next;
}

/**
 * How long the person who took a photo can still take it back themselves.
 * Long enough to cover the visit it was taken on (a two-hour job, a re-shoot
 * after walking the property again); short enough that last week's evidence
 * is not one tap away from anyone who happens to open the record.
 */
export const SELF_REMOVE_WINDOW_MS = 2 * 60 * 60 * 1000;

const TAKEN_KEY = 'cwc-v2:photosTakenHere';
let takenHere = null;   // Map<path, msUploaded> — what THIS device put up

function loadTakenHere() {
  if (takenHere) return takenHere;
  takenHere = new Map();
  try {
    const saved = JSON.parse(localStorage.getItem(TAKEN_KEY) || '{}');
    const now = Date.now();
    for (const [p, t] of Object.entries(saved || {})) {
      if (typeof t === 'number' && now - t <= SELF_REMOVE_WINDOW_MS) takenHere.set(p, t);
    }
  } catch (_) {
    // Private mode, no storage, a corrupt value. The window degrades to this
    // session only — narrower, never wider.
  }
  return takenHere;
}

function saveTakenHere() {
  try {
    localStorage.setItem(TAKEN_KEY, JSON.stringify(Object.fromEntries(takenHere)));
  } catch (_) { /* memory-only for this session; see above */ }
}

/** Remember that this device just put this object in the bucket. */
function markTakenHere(path) {
  if (!path) return;
  const m = loadTakenHere();
  const now = Date.now();
  for (const [p, t] of m) if (now - t > SELF_REMOVE_WINDOW_MS) m.delete(p);
  m.set(path, now);
  saveTakenHere();
}

function forgetTakenHere(path) {
  const m = loadTakenHere();
  if (m.delete(path)) saveTakenHere();
}

/**
 * May this viewer remove this photo?
 *
 * THE CALL, and why it is drawn here. storage.rules lets any signed-in staff
 * member delete in the app's own scopes, and that rule is not this file's to
 * change — so this is an affordance, not a security boundary, and it is worth
 * saying that out loud. What it buys is that the ordinary, honest reason to
 * delete a photo (I just shot my boot) stays a one-tap thing, while a photo
 * that has settled into the record is no longer something a passing tap can
 * take off it.
 *
 * The narrow rule beat the alternative — "block delete once the job is marked
 * complete" — on two counts. Job status is not knowable from a prefix, so it
 * would only ever have covered PhotoStrip-on-a-job and left client, quote and
 * commercial records wide open. And it points the wrong way: a photo from a
 * job three weeks ago that nobody has closed out yet is exactly the one worth
 * protecting. Recency of the upload, on this device, is the honest proxy for
 * "this is the shot I just took".
 *
 * Sam (and anyone else with manager rights) is unrestricted — with a tombstone
 * every time, same as everyone.
 */
export function canRemovePhoto(photoOrPath, opts = {}) {
  const path = typeof photoOrPath === 'string' ? photoOrPath : String(photoOrPath?.path || '');
  if (!path) return { ok: false, reason: 'none', message: '' };
  // Still parked on this phone: it never reached the bucket, so there is no
  // evidence to lose and nothing to record. Always the crew's to discard.
  for (const rec of pending.values()) {
    if (rec.path === path) return { ok: true, reason: 'queued', message: '' };
  }
  const manager = opts.isManager === undefined ? canManage() : !!opts.isManager;
  if (manager) return { ok: true, reason: 'manager', message: '' };
  const now = opts.now === undefined ? Date.now() : opts.now;
  const took = loadTakenHere().get(path);
  if (typeof took === 'number' && now - took <= SELF_REMOVE_WINDOW_MS) {
    return { ok: true, reason: 'own-recent', message: '' };
  }
  return {
    ok: false,
    reason: 'settled',
    message: "This one is part of the job's record now — ask the office if it needs to come off."
  };
}

/**
 * Write the tombstone. Throws if it does not land, and deletePhoto treats that
 * throw as "the photo stays".
 *
 * Idempotent on the path: a second attempt against a ledger that already holds
 * the row writes nothing at all, so a retry, a second crew member's tap, and a
 * re-run against an object the bucket has already lost all leave exactly one
 * row behind.
 */
async function recordRemoval(photo) {
  const row = tombstoneFor(photo, {
    by: viewerName() || 'Unknown',
    uid: auth.currentUser?.uid || '',
    at: new Date().toISOString()
  });
  const held = store.raw?.[TOMBSTONE_FIELD];
  if (Array.isArray(held) && held.some((t) => t && t.path === row.path)) return row;
  await patchData((raw) => {
    const next = appendTombstone(raw, row);
    // null = a concurrent writer got there first. An empty patch is a no-op
    // all the way down (firestore.js skips the commit outright).
    return next ? { [TOMBSTONE_FIELD]: next } : {};
  });
  return row;
}

// ─── Delete ───────────────────────────────────────────────────────────────

/**
 * Remove one photo, and record that it was removed.
 *
 * ORDER OF OPERATIONS — the whole contract:
 *   parked?      → drop it from the queue. It never reached the bucket, there
 *                  is no evidence, and nothing is recorded.
 *   allowed?     → canRemovePhoto(). Refused removals never touch the ledger.
 *   tombstone    → written FIRST. If it fails, we return without deleting.
 *   deleteObject → only now.
 *
 * Idempotent: an object that is already gone counts as deleted, because two
 * crew members tapping delete on the same photo is a normal Tuesday and the
 * second one must not see an error — and the ledger dedupes on path, so that
 * Tuesday leaves one row, not two.
 *
 * Pass the whole photo object where you have one: `sizeBytes` and `takenAt`
 * come off it. A bare path still produces a complete row (we ask the bucket),
 * and produces a row either way.
 */
export async function deletePhoto(photoOrPath) {
  let photo = typeof photoOrPath === 'string' ? { path: photoOrPath } : photoOrPath;
  const path = photo?.path ? String(photo.path) : '';
  if (!path) return false;

  // Still parked? Then it never reached the bucket and this is the whole job.
  for (const rec of pending.values()) {
    if (rec.path === path) { dropPending(rec.id); emitQueue(); return true; }
  }

  const verdict = canRemovePhoto(path);
  if (!verdict.ok) {
    const e = new Error(verdict.message || "This photo isn't yours to remove.");
    e.cwcKind = 'settled';
    throw e;
  }

  // A caller that handed us a bare path still deserves a complete row. Best
  // effort only — a missing size is a nicety, a missing tombstone is not.
  if (!DEMO && (!photo.bytes || !photo.uploadedAt)) {
    try {
      const md = await getMetadata(fileRef(path));
      const cm = md?.customMetadata || {};
      photo = {
        ...photo,
        bytes: photo.bytes || md?.size || 0,
        uploadedAt: photo.uploadedAt || cm.uploadedAt || md?.timeCreated || ''
      };
    } catch (_) { /* the tombstone is written either way */ }
  }

  // ─── EVIDENCE FIRST ───────────────────────────────────────────────────
  // Nothing past this line runs unless the removal is on the record.
  try {
    await recordRemoval(photo);
  } catch (err) {
    console.error('[photos] refusing to delete — the removal could not be recorded', path, err);
    const e = new Error(
      isOnline()
        ? "Couldn't note this removal, so the photo was left alone. Try again."
        : "No signal — a photo only comes off once the removal is noted. Try again when you're back in range."
    );
    e.cwcKind = 'unrecorded';
    throw e;
  }

  if (DEMO) { forgetTakenHere(path); return demoDelete(path); }
  try {
    await deleteObject(fileRef(path));
    forgetTakenHere(path);
    return true;
  } catch (err) {
    if (String(err?.code) === 'storage/object-not-found') { forgetTakenHere(path); return true; }
    const info = classifyUpload(err);
    console.error('[photos] delete failed', path, err);
    const e = new Error(info.kind === 'unauthorized'
      ? `Couldn't delete — your account isn't allowed to remove photos. ${askOwner()}`
      : (info.outcome === 'queue'
        ? "Couldn't delete — no signal. Try again when you're back in range."
        : "Couldn't delete that photo. Try again."));
    e.cwcKind = info.kind;
    throw e;
  }
}

/** Cancel a parked upload before it ever goes out. */
export function discardQueued(id) {
  if (!pending.has(id)) return false;
  dropPending(id);
  emitQueue();
  return true;
}

// ─── Demo sandbox ─────────────────────────────────────────────────────────
// DEMO is true for every `npm run dev` session, so this is the path Sam, Ian
// and any agent clicking through the app actually exercise. It must behave
// identically to the real one — same shapes, same ordering — while touching
// nothing outside this tab.

const demoStore = new Map();   // prefix -> photo[]

function demoPut(prefix, path, shot, meta, name) {
  let url = '';
  try { url = URL.createObjectURL(shot.blob); } catch (_) {}
  const photo = {
    path, url,
    id: path.split('/').pop().replace(/\.[^.]+$/, ''),
    name,
    bytes: shot.bytes,
    width: shot.width,
    height: shot.height,
    contentType: shot.mime,
    uploadedAt: meta.uploadedAt,
    uploadedBy: meta.uploadedBy || 'Demo',
    caption: meta.caption || '',
    demo: true
  };
  const arr = demoStore.get(prefix) || [];
  arr.push(photo);
  demoStore.set(prefix, arr);
  return photo;
}

function demoList(prefix) {
  return (demoStore.get(prefix) || []).slice().sort((a, b) => a.path.localeCompare(b.path));
}

function demoDelete(path) {
  for (const [prefix, arr] of demoStore) {
    const i = arr.findIndex((p) => p.path === path);
    if (i < 0) continue;
    const [gone] = arr.splice(i, 1);
    if (gone?.url) { try { URL.revokeObjectURL(gone.url); } catch (_) {} }
    demoStore.set(prefix, arr);
    return true;
  }
  return true;
}

// ─── Small shared helpers the UI needs ────────────────────────────────────

/** "184 KB" / "2.1 MB". Kept here so the strip and any future gallery agree. */
export function photoSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// ─── Sign-off ─────────────────────────────────────────────────────────────
// The customer's signature when the job's done (SignOff.svelte). A small PNG
// under photos/signoffs/<jobId>/, kept apart from the job's photo strip so it
// never shows up as a "photo from the job".
/** Upload a sign-off signature → { path, url }. */
export async function uploadSignoff(jobId, blob) {
  if (DEMO) return { path: '', url: '' };
  if (!blob || !/^image\/png$/.test(blob.type || '')) throw new Error('The signature couldn\'t be saved — try again.');
  const prefix = photoPrefix('signoffs', jobId);
  const name = `signoff-${Date.now()}.png`;
  const r = fileRef(`${prefix}/${name}`);
  await uploadBytesResumable(r, blob, { contentType: 'image/png', customMetadata: { kind: 'signoff', uploadedBy: String(viewerName() || '').slice(0, 60), uploadedAt: new Date().toISOString() } });
  return { path: `${prefix}/${name}`, url: await getDownloadURL(r) };
}
