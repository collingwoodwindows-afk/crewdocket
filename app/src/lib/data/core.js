// The pure half of the data layer: no Firebase, no Svelte. Everything here is
// a function of plain objects so it runs under `node` in the test suite.
//
// THE MODEL
// A business ("org") keeps its records as one Firestore document per record:
//   orgs/{orgId}/{collection}/{id}
// plus two small documents:
//   orgs/{orgId}/meta/shared    — settings, templates and other shared config
//   orgs/{orgId}/meta/counters  — the last id handed out, per collection
//
// The app above this layer still thinks in whole arrays: every mutation is a
// builder `(raw) => patch` where `raw.jobs` is the full job list and the patch
// returns replacement arrays. `diffPatch` turns that into the per-document
// writes, so none of the business logic had to change shape.

// store key → collection name on disk.
export const COLLECTIONS = Object.freeze({
  clients: 'clients',
  jobs: 'jobs',
  invoices: 'invoices',
  leads: 'leads',
  payments: 'payments',
  quotes: 'quotes',
  campaigns: 'campaigns',
  smsDrafts: 'smsDrafts',
  recurringSeries: 'recurring',
  cleanerExtras: 'crewExtras',
  payoutRecords: 'payouts',
  // Money out that isn't crew pay — materials, fuel, dump fees (expenses.js).
  expenses: 'expenses'
});

export const COLLECTION_KEYS = Object.freeze(Object.keys(COLLECTIONS));

// Keys that live on meta/shared rather than as collections.
export const SHARED_KEYS = Object.freeze([
  'settings',
  'templates',
  'emailSignature',
  'crewRoster',
  'campaignLease',      // campaigns.svelte.js — the one-sender-at-a-time lock
  'photoTombstones'     // photos.js — the record of every deleted job photo
]);

// Patch keys that are accepted and deliberately dropped: CWC-era counters and
// bookkeeping that the per-record model makes meaningless.
const IGNORED_KEYS = new Set(['savedAt', 'nextClientId', 'nextJobId', 'nextInvoiceNum', 'updatedAt']);

// Firestore document ids are strings. Numeric ids (the app's jobs, clients,
// invoices…) are stored as their decimal string.
export function docIdOf(row) {
  if (!row || typeof row !== 'object') return null;
  const id = row.id;
  if (id === undefined || id === null || id === '') return null;
  return String(id);
}

export function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// Deep equality over JSON-ish values (what Firestore stores).
export function sameValue(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') {
    return typeof a === 'number' && Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
    return true;
  }
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  // Firestore Timestamp and friends: compare by their own equality if they have one.
  if (typeof a.isEqual === 'function') return a.isEqual(b);
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!sameValue(a[k], b[k])) return false;
  }
  return true;
}

// ─── ID allocation ─────────────────────────────────────────────────────────
// Numeric ids are handed out as max+1. With one document per record, two
// phones can compute the same max+1 at the same moment, so the counter doc is
// part of every transaction that creates a record: whoever commits second
// re-runs against the bumped counter and takes the next number.
//
// `raw.__counters` carries the counter values into the builder. nextId() is
// the one function builders use to pick an id.
export function maxNumericId(rows, field = 'id') {
  let m = 0;
  for (const r of rows || []) {
    const n = Number(r?.[field]);
    if (Number.isFinite(n) && n > m) m = n;
  }
  return m;
}

export function nextId(raw, key, { floor = 0, field = 'id' } = {}) {
  const rows = Array.isArray(raw?.[key]) ? raw[key] : [];
  const fromRows = maxNumericId(rows, field);
  const fromCounter = Number(raw?.__counters?.[key]) || 0;
  return Math.max(fromRows, fromCounter, floor - 1) + 1;
}

// A string id for records that never had a numeric one (extras, payouts,
// drafts). Time-ordered so a directory listing reads oldest → newest.
let _seq = 0;
export function newStringId(prefix = 'r') {
  _seq = (_seq + 1) % 1296;
  return `${prefix}_${Date.now().toString(36)}${_seq.toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 6)}`;
}

// ─── Diff ──────────────────────────────────────────────────────────────────
/**
 * Turn a builder's patch into per-document operations.
 *
 * @param {object} base   the raw state the builder ran against
 * @param {object} patch  what the builder returned
 * @returns {{
 *   collections: Record<string, { upserts: Map<string, object>, deletes: Set<string> }>,
 *   shared: Record<string, any>,
 *   counters: Record<string, number>,
 *   unknownKeys: string[],
 *   empty: boolean
 * }}
 */
export function diffPatch(base, patch) {
  const out = { collections: {}, shared: {}, counters: {}, unknownKeys: [], empty: true };
  if (!isPlainObject(patch)) return out;

  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || IGNORED_KEYS.has(key) || key === '__counters') continue;

    if (COLLECTIONS[key]) {
      if (!Array.isArray(value)) {
        out.unknownKeys.push(key);
        continue;
      }
      const ops = diffRows(base?.[key], value, key);
      if (ops.upserts.size || ops.deletes.size) {
        out.collections[key] = ops;
        out.empty = false;
        // Any new numeric id moves the counter forward.
        let top = 0;
        for (const id of ops.created) {
          const n = Number(id);
          if (Number.isFinite(n) && n > top) top = n;
        }
        if (top > 0) out.counters[key] = top;
      }
      continue;
    }

    if (key === 'nextQuoteNum') {
      const n = Number(value) - 1;
      if (Number.isFinite(n) && n > 0) {
        out.counters.quotes = Math.max(out.counters.quotes || 0, n);
        out.empty = false;
      }
      continue;
    }

    if (SHARED_KEYS.includes(key)) {
      if (!sameValue(base?.[key], value)) {
        out.shared[key] = value;
        out.empty = false;
      }
      continue;
    }

    out.unknownKeys.push(key);
  }
  return out;
}

function diffRows(prevRows, nextRows, key) {
  const upserts = new Map();
  const deletes = new Set();
  const created = [];
  const prev = new Map();
  for (const r of Array.isArray(prevRows) ? prevRows : []) {
    const id = docIdOf(r);
    if (id != null) prev.set(id, r);
  }
  const seen = new Set();
  for (const r of nextRows) {
    if (!r || typeof r !== 'object') continue;
    let id = docIdOf(r);
    if (id == null) {
      throw new Error(`[data] a ${key} row has no id — every record needs one before it can be saved`);
    }
    if (seen.has(id)) {
      throw new Error(`[data] two ${key} rows share id ${id}`);
    }
    seen.add(id);
    const before = prev.get(id);
    if (!before) {
      upserts.set(id, r);
      created.push(id);
    } else if (before !== r && !sameValue(before, r)) {
      upserts.set(id, r);
    }
  }
  for (const id of prev.keys()) if (!seen.has(id)) deletes.add(id);
  return { upserts, deletes, created };
}

// ─── The delete guard ──────────────────────────────────────────────────────
// A builder bug that returns a short array would, in this model, delete every
// record it left out. The guard refuses a single write that removes more than
// a small share of a collection, and a session that keeps nibbling past a
// larger budget. Deliberate bulk deletes name the collection in `allowShrink`.
export function allowedDrop(size) {
  return Math.max(3, Math.floor(size * 0.1));
}

export function sessionBudget(size) {
  return Math.max(10, Math.floor(size * 0.2));
}

// Every refusal this session, newest first — shown on the owner's Profit page.
const guardTrips = [];
export function getGuardTrips() { return guardTrips.slice(); }

export class GuardError extends Error {
  constructor(message, detail) {
    super(message);
    this.code = 'wipe-guard';
    // firestore.js classifyError reads this for the toast.
    this.guardMessage = message;
    Object.assign(this, detail);
    guardTrips.unshift({ at: new Date().toISOString(), field: detail?.field, kind: detail?.guardKind, removed: detail?.removed });
    if (guardTrips.length > 50) guardTrips.length = 50;
  }
}

const LABEL = {
  clients: 'clients', jobs: 'jobs', invoices: 'invoices', leads: 'leads',
  payments: 'payments', quotes: 'quotes', campaigns: 'campaigns',
  smsDrafts: 'drafts', recurringSeries: 'recurring plans',
  cleanerExtras: 'crew adjustments', payoutRecords: 'payouts'
};

/**
 * @param diff        output of diffPatch
 * @param sizes       current record count per collection key
 * @param spent       Map of rows already deleted this session, per key
 * @param opts.allowShrink  collection keys exempt from the per-write share
 * @returns the deletions this write would add to the session tally
 */
export function checkDeletes(diff, sizes, spent, opts = {}) {
  const waived = new Set(opts.allowShrink || []);
  const charge = {};
  for (const [key, ops] of Object.entries(diff.collections)) {
    const n = ops.deletes.size;
    if (!n) continue;
    const size = Number(sizes?.[key]) || 0;
    const label = LABEL[key] || key;
    if (size > 1 && n >= size && !waived.has(key)) {
      throw new GuardError(
        `Save blocked — that change would have erased all ${size} ${label}. Nothing was saved.`,
        { field: key, guardKind: 'wipe', removed: n, prevLen: size }
      );
    }
    if (!waived.has(key) && n > allowedDrop(size)) {
      throw new GuardError(
        `Save blocked — that change would have deleted ${n} of ${size} ${label}. Nothing was saved.`,
        { field: key, guardKind: 'truncation', removed: n, prevLen: size }
      );
    }
    const already = spent?.get?.(key) || 0;
    const budget = sessionBudget(size + already);
    if (!waived.has(key) && already + n > budget) {
      throw new GuardError(
        `Save blocked — ${already} ${label} have already been removed since the app opened and this would remove ${n} more. Nothing was saved. Reload the app if that was you.`,
        { field: key, guardKind: 'drain', removed: n, spent: already, budget }
      );
    }
    charge[key] = n;
  }
  return charge;
}

// ─── Overlays ──────────────────────────────────────────────────────────────
// What the screen shows = what the server confirmed + every write still in
// flight, applied in order. A write that fails is simply dropped from the
// list and the screen recomputes; nothing needs "undoing".
export function applyOverlays(key, serverRows, overlays) {
  let rows = serverRows;
  for (const ov of overlays) {
    const ops = ov.diff.collections[key];
    if (!ops) continue;
    const byId = new Map();
    for (const r of rows) byId.set(docIdOf(r), r);
    for (const id of ops.deletes) byId.delete(id);
    for (const [id, r] of ops.upserts) byId.set(id, r);
    rows = [...byId.values()];
  }
  return rows === serverRows ? rows : sortRows(rows);
}

export function applySharedOverlays(serverShared, overlays) {
  let shared = serverShared;
  for (const ov of overlays) {
    const keys = Object.keys(ov.diff.shared);
    if (!keys.length) continue;
    shared = { ...shared, ...ov.diff.shared };
  }
  return shared;
}

export function applyCounterOverlays(serverCounters, overlays) {
  let c = serverCounters;
  for (const ov of overlays) {
    const keys = Object.keys(ov.diff.counters);
    if (!keys.length) continue;
    c = { ...c };
    for (const k of keys) c[k] = Math.max(Number(c[k]) || 0, ov.diff.counters[k]);
  }
  return c;
}

// Records keep the order they were created in: numeric ids ascending, then
// string ids by their `_pos` stamp (or the id itself, which is time-ordered).
export function sortRows(rows) {
  return [...rows].sort(compareRows);
}

function compareRows(a, b) {
  const pa = Number(a?._pos), pb = Number(b?._pos);
  const hasA = Number.isFinite(pa), hasB = Number.isFinite(pb);
  if (hasA && hasB && pa !== pb) return pa - pb;
  const na = Number(a?.id), nb = Number(b?.id);
  const numA = Number.isFinite(na), numB = Number.isFinite(nb);
  if (numA && numB) return na - nb;
  if (numA !== numB) return numA ? -1 : 1;
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

// Which existing documents a builder touched — the transaction reads these
// fresh before re-running the builder, so a concurrent edit to the same record
// is merged instead of overwritten.
export function footprint(diff) {
  const reads = [];
  for (const [key, ops] of Object.entries(diff.collections)) {
    for (const id of ops.upserts.keys()) if (!ops.created.includes(id)) reads.push([key, id]);
    for (const id of ops.deletes) reads.push([key, id]);
  }
  return {
    reads,
    needsCounters: Object.values(diff.collections).some((ops) => ops.created.length > 0) ||
      Object.keys(diff.counters).length > 0,
    needsShared: Object.keys(diff.shared).length > 0
  };
}
