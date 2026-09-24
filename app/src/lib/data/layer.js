// The data layer: holds one business's records, keeps them live, and turns
// the app's `(raw) => patch` builders into per-document transactions.
//
// It is backend-agnostic. `backends.js` supplies Firestore (real) and memory
// (demo mode and tests); both run through exactly this code, so the demo
// exercises the same write path a real business does.

import {
  COLLECTION_KEYS, SHARED_KEYS, diffPatch, checkDeletes, footprint,
  applyOverlays, applySharedOverlays, applyCounterOverlays, sortRows, docIdOf
} from './core.js';

const COMMITTED_OVERLAY_TTL_MS = 8000;

export function createDataLayer({ backend, onChange = () => {}, onError = () => {}, log = console }) {
  let orgId = null;
  let unsubscribe = null;
  let epoch = 0;

  // What the server has confirmed.
  let server = emptyServerState();
  // Writes not yet confirmed by a snapshot, in the order they were made.
  let overlays = [];
  // One transaction at a time from this tab: each one then reads state that
  // already includes its predecessor instead of racing it.
  let chain = Promise.resolve();
  let inFlight = 0;
  // Rows deleted this session, per collection — see checkDeletes.
  const spent = new Map();

  function emptyServerState() {
    const rows = {};
    for (const k of COLLECTION_KEYS) rows[k] = [];
    return { rows, shared: {}, counters: {}, loaded: new Set(), sharedLoaded: false, countersLoaded: false };
  }

  // ── Reads ────────────────────────────────────────────────────────────────
  function rows(key) {
    return applyOverlays(key, server.rows[key] || [], overlays);
  }
  function shared() {
    return applySharedOverlays(server.shared, overlays);
  }
  function counters() {
    return applyCounterOverlays(server.counters, overlays);
  }
  function raw() {
    const out = {};
    for (const k of COLLECTION_KEYS) out[k] = rows(k);
    const s = shared();
    for (const k of SHARED_KEYS) if (s[k] !== undefined) out[k] = s[k];
    out.__counters = counters();
    return out;
  }
  function ready() {
    return server.sharedLoaded && server.countersLoaded &&
      COLLECTION_KEYS.every((k) => server.loaded.has(k));
  }

  function emit(keys) {
    try { onChange(keys); } catch (e) { log.error('[data] onChange threw', e); }
  }

  // ── Subscription ─────────────────────────────────────────────────────────
  function start(id) {
    if (unsubscribe && id === orgId) return;
    stop();
    orgId = id;
    const myEpoch = ++epoch;
    unsubscribe = backend.subscribe(orgId, {
      collection(key, docs, meta = {}) {
        if (myEpoch !== epoch) return;
        server.rows[key] = sortRows(docs);
        server.loaded.add(key);
        settleCommitted(key);
        emit([key]);
      },
      shared(data) {
        if (myEpoch !== epoch) return;
        server.shared = data || {};
        server.sharedLoaded = true;
        settleCommitted('__shared');
        emit(['__shared']);
      },
      counters(data) {
        if (myEpoch !== epoch) return;
        server.counters = data || {};
        server.countersLoaded = true;
        settleCommitted('__counters');
        emit(['__counters']);
      },
      error(err, where) {
        if (myEpoch !== epoch) return;
        onError(err, where);
      }
    });
  }

  function stop() {
    if (unsubscribe) { try { unsubscribe(); } catch { /* already gone */ } }
    unsubscribe = null;
    orgId = null;
    epoch++;
    server = emptyServerState();
    overlays = [];
    spent.clear();
    inFlight = 0;
    chain = Promise.resolve();
    emit(['*']);
  }

  // A committed write stays painted until the server's own snapshot of every
  // collection it touched has arrived — otherwise the screen would flick back
  // to the old value for the moment between commit and snapshot.
  function settleCommitted(key) {
    if (!overlays.some((o) => o.committed)) return;
    let changed = false;
    overlays = overlays.filter((o) => {
      if (!o.committed) return true;
      o.waiting.delete(key);
      if (o.waiting.size === 0) { changed = true; return false; }
      return true;
    });
    if (changed) emit(['*']);
  }

  function touchedKeys(diff) {
    const keys = Object.keys(diff.collections);
    if (Object.keys(diff.shared).length) keys.push('__shared');
    if (Object.keys(diff.counters).length) keys.push('__counters');
    return keys;
  }

  function dropOverlay(ov) {
    const before = overlays.length;
    overlays = overlays.filter((o) => o !== ov);
    if (overlays.length !== before) emit(touchedKeys(ov.diff));
  }

  function sizesOf(base) {
    const sizes = {};
    for (const k of COLLECTION_KEYS) sizes[k] = (base[k] || []).length;
    return sizes;
  }

  function reportUnknown(diff) {
    if (diff.unknownKeys.length) {
      log.error('[data] builder returned keys this layer does not store — dropped:', diff.unknownKeys.join(', '));
    }
  }

  // The state a transaction re-runs its builder against: what the server has
  // confirmed, plus writes this tab already committed that the listener has
  // not echoed yet, with the documents the transaction just read substituted
  // in fresh.
  function txBase(freshDocs, freshShared, freshCounters) {
    const committed = overlays.filter((o) => o.committed);
    const base = {};
    for (const k of COLLECTION_KEYS) {
      let r = applyOverlays(k, server.rows[k] || [], committed);
      const fresh = freshDocs.get(k);
      if (fresh) {
        const byId = new Map(r.map((row) => [docIdOf(row), row]));
        for (const [id, doc] of fresh) {
          if (doc) byId.set(id, doc); else byId.delete(id);
        }
        r = sortRows([...byId.values()]);
      }
      base[k] = r;
    }
    const s = freshShared ?? applySharedOverlays(server.shared, committed);
    for (const k of SHARED_KEYS) if (s[k] !== undefined) base[k] = s[k];
    base.__counters = freshCounters ?? applyCounterOverlays(server.counters, committed);
    return base;
  }

  // ── Writes ───────────────────────────────────────────────────────────────
  /**
   * Run a builder, paint its result immediately, then commit it in a
   * transaction that re-runs the builder against fresh server state.
   * Rejects (and unpaints) if the write is refused.
   *
   * opts.allowShrink  collection keys a deliberate bulk delete may shrink
   * opts.readShared   always read meta/shared fresh (locks that decide on it)
   * opts.optimistic   false to skip the immediate paint
   * opts.capture      called with the builder's result on the attempt that commits
   */
  async function write(build, opts = {}) {
    if (!orgId) throw new Error('data not loaded');
    const myEpoch = epoch;
    const local = raw();
    let pre;
    if (opts.noPreRun) {
      // The decision must be made on fresh server state only (see decide()).
      pre = diffPatch(local, {});
    } else {
      const prePatch = build(local);
      if (prePatch == null) return { written: false };
      pre = diffPatch(local, prePatch);
      reportUnknown(pre);
      if (pre.empty && !opts.readShared) return { written: false };
      // Refuse a destructive write before it is ever painted.
      checkDeletes(pre, sizesOf(local), spent, opts);
    }

    const overlay = { diff: pre, committed: false, waiting: null };
    if (opts.optimistic !== false && !pre.empty) {
      overlays.push(overlay);
      emit(touchedKeys(pre));
    }

    inFlight++;
    const run = chain.then(() => commit(build, pre, opts, myEpoch));
    chain = run.then(() => {}, () => {});
    try {
      const { diff, charge } = await run;
      if (myEpoch !== epoch) return { written: false };
      for (const [k, n] of Object.entries(charge)) spent.set(k, (spent.get(k) || 0) + n);
      if (!diff || diff.empty) {
        dropOverlay(overlay);
        return { written: false };
      }
      // Paint what actually committed, and hold it until the server echoes it.
      overlay.diff = diff;
      overlay.committed = true;
      overlay.waiting = new Set(touchedKeys(diff));
      if (!overlays.includes(overlay)) overlays.push(overlay);
      emit(touchedKeys(diff));
      setTimeout(() => {
        if (overlays.includes(overlay)) dropOverlay(overlay);
      }, COMMITTED_OVERLAY_TTL_MS);
      return { written: true, diff };
    } catch (e) {
      dropOverlay(overlay);
      throw e;
    } finally {
      inFlight = Math.max(0, inFlight - 1);
    }
  }

  async function commit(build, pre, opts, myEpoch) {
    if (myEpoch !== epoch) return { diff: null, charge: {} };
    const fp = footprint(pre);
    try {
      return await attempt(build, fp, opts);
    } catch (e) {
      // The builder created a record on the server-fresh run that its local
      // pre-run did not, so the counter was never read. Run it once more with
      // the counter in the transaction's read set.
      if (e?.code !== 'needs-counters') throw e;
      return attempt(build, { ...fp, needsCounters: true }, opts);
    }
  }

  async function attempt(build, fp, opts) {
    let result = { diff: null, charge: {} };
    await backend.transact(orgId, async (tx) => {
      result = { diff: null, charge: {} };
      const freshCounters = fp.needsCounters ? await tx.getCounters() : null;
      const freshShared = (fp.needsShared || opts.readShared) ? await tx.getShared() : null;
      const freshDocs = new Map();
      await Promise.all(fp.reads.map(async ([key, id]) => {
        const doc = await tx.get(key, id);
        if (!freshDocs.has(key)) freshDocs.set(key, new Map());
        freshDocs.get(key).set(id, doc);
      }));
      const base = txBase(freshDocs, freshShared, freshCounters);
      const patch = build(base);
      if (opts.capture) opts.capture(patch);
      if (patch == null) return;
      const diff = diffPatch(base, patch);
      reportUnknown(diff);
      if (diff.empty) { result = { diff, charge: {} }; return; }
      const charge = checkDeletes(diff, sizesOf(base), spent, opts);

      // Counters only move forward, and an id is only safe if it was picked
      // against a counter this transaction read.
      if (Object.keys(diff.counters).length) {
        if (!freshCounters) throw Object.assign(new Error('needs counters'), { code: 'needs-counters' });
        const current = freshCounters;
        // An id at or below the counter is either a restore (undo of a delete
        // puts the record back under its own id) or a collision. Only a
        // document that already exists makes it a collision.
        for (const [key, ops] of Object.entries(diff.collections)) {
          for (const id of ops.created) {
            const n = Number(id);
            if (!Number.isFinite(n) || n > (Number(current?.[key]) || 0)) continue;
            if (await tx.get(key, id)) {
              throw new Error(`[data] ${key} id ${id} is already taken — the builder did not pick it with nextId()`);
            }
          }
        }
        const next = {};
        for (const [k, v] of Object.entries(diff.counters)) {
          next[k] = Math.max(Number(current?.[k]) || 0, v);
        }
        tx.setCounters(next);
      }
      for (const [key, ops] of Object.entries(diff.collections)) {
        for (const [id, row] of ops.upserts) tx.set(key, id, row);
        for (const id of ops.deletes) tx.delete(key, id);
      }
      if (Object.keys(diff.shared).length) tx.setShared(diff.shared);
      result = { diff, charge };
    });
    return result;
  }

  /**
   * Read, decide, write — atomically — and hand back what was decided.
   * `decide(raw)` returns `{ patch, value }` or throws to refuse. Always reads
   * meta/shared fresh, never paints, and never offers a retry: the one caller
   * is the campaign send lock, which must fail closed.
   */
  async function decide(fn) {
    let value = null;
    await write((r) => {
      value = null;
      const d = fn(r);
      if (d == null) return null;
      value = d.value ?? null;
      return d.patch ?? null;
    }, { readShared: true, optimistic: false, noPreRun: true });
    return { ran: true, value };
  }

  return {
    start, stop, write, decide,
    rows, shared, counters, raw, ready,
    get orgId() { return orgId; },
    get pending() { return inFlight; }
  };
}
