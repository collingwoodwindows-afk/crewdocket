// The two storage backends the data layer runs on.
//
//   firestoreBackend — a real business: orgs/{orgId}/… in Firestore.
//   memoryBackend    — demo mode and tests: the same operations on an
//                      in-memory copy, with nothing leaving the device.
//
// Both implement:
//   subscribe(orgId, handlers) → unsubscribe
//   transact(orgId, fn)        → fn receives { get, getShared, getCounters,
//                                 set, delete, setShared, setCounters }

import {
  collection, doc, query, where, onSnapshot, runTransaction
} from 'firebase/firestore';
import { COLLECTIONS, COLLECTION_KEYS, isPlainObject } from './core.js';
import { normCleaner } from '../pay.js';

// Who can read what. Rules enforce this server-side (firestore.rules); the
// client mirrors it so a crew phone never asks for a collection it would be
// refused, and so the one it can read in part is queried by the right filter.
export const MANAGER_ROLES = new Set(['owner', 'admin', 'sales']);
export const OWNER_ROLES = new Set(['owner', 'admin']);

const CREW_HIDDEN = new Set(['leads', 'payments', 'campaigns', 'smsDrafts']);
const CREW_OWN = new Set(['payoutRecords', 'cleanerExtras']);

// Pay rates live in a document only owners can read. The app still reads them
// as `settings.pay`, so the split happens here and nowhere else.
function splitSettings(fields) {
  if (!isPlainObject(fields.settings) || !('pay' in fields.settings)) return { pub: fields, pay: undefined };
  const { pay, ...rest } = fields.settings;
  return { pub: { ...fields, settings: rest }, pay };
}

function joinShared(pub, priv) {
  const out = { ...(pub || {}) };
  if (priv && priv.pay !== undefined) {
    out.settings = { ...(isPlainObject(out.settings) ? out.settings : {}), pay: priv.pay };
  }
  return out;
}

// The crew-member a payout or adjustment belongs to, stamped on the stored
// document so the rules can let each person read only their own.
function whoOf(key, row) {
  if (key === 'payoutRecords') return normCleaner(row?.crewMember ?? row?.cleaner ?? row?.cleanerName ?? '');
  if (key === 'cleanerExtras') return normCleaner(row?.cleanerName ?? row?.cleaner ?? row?.crewMember ?? '');
  return null;
}

// A client's or lead's phone in one comparable form (+1XXXXXXXXXX), stamped
// on the stored document so the server can find who a text came from with
// one indexed query. Same normalisation as comms.svelte.js normalizePhone.
function phoneKeyOf(key, row) {
  if (key !== 'clients' && key !== 'leads') return null;
  const raw = row?.phone ?? row?.phoneE164 ?? '';
  const d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return '+' + d;
}

function forStorage(key, row) {
  const who = whoOf(key, row);
  const phone = phoneKeyOf(key, row);
  let out = row;
  if (who != null) out = { ...out, _who: who };
  if (phone != null) out = { ...out, _phone: phone };
  return out;
}

// ─── Firestore ─────────────────────────────────────────────────────────────
export function firestoreBackend(db, scope) {
  const role = () => scope().role;
  const isManager = () => MANAGER_ROLES.has(role());
  const isOwner = () => OWNER_ROLES.has(role());

  const colRef = (orgId, key) => collection(db, 'orgs', orgId, COLLECTIONS[key]);
  const docRef = (orgId, key, id) => doc(db, 'orgs', orgId, COLLECTIONS[key], String(id));
  const metaRef = (orgId, name) => doc(db, 'orgs', orgId, 'meta', name);

  return {
    subscribe(orgId, h) {
      const stops = [];
      const manager = isManager();
      const me = scope().key || '';
      for (const key of COLLECTION_KEYS) {
        if (!manager && CREW_HIDDEN.has(key)) {
          queueMicrotask(() => h.collection(key, [], { fromCache: false }));
          continue;
        }
        const ref = !manager && CREW_OWN.has(key)
          ? query(colRef(orgId, key), where('_who', '==', me))
          : colRef(orgId, key);
        stops.push(onSnapshot(ref, { includeMetadataChanges: false },
          (snap) => h.collection(key, snap.docs.map((d) => d.data()), { fromCache: snap.metadata.fromCache }),
          (err) => h.error(err, key)));
      }
      let pub = null, priv = null, pubIn = false, privIn = !isOwner();
      const pushShared = () => { if (pubIn && privIn) h.shared(joinShared(pub, priv)); };
      stops.push(onSnapshot(metaRef(orgId, 'shared'),
        (s) => { pub = s.exists() ? s.data() : {}; pubIn = true; pushShared(); },
        (err) => h.error(err, 'shared')));
      if (isOwner()) {
        stops.push(onSnapshot(metaRef(orgId, 'private'),
          (s) => { priv = s.exists() ? s.data() : {}; privIn = true; pushShared(); },
          (err) => { privIn = true; pushShared(); h.error(err, 'private'); }));
      }
      stops.push(onSnapshot(metaRef(orgId, 'counters'),
        (s) => h.counters(s.exists() ? s.data() : {}),
        (err) => h.error(err, 'counters')));
      return () => stops.forEach((s) => s());
    },

    transact(orgId, fn) {
      return runTransaction(db, async (tx) => {
        const api = {
          async get(key, id) {
            const s = await tx.get(docRef(orgId, key, id));
            return s.exists() ? s.data() : null;
          },
          async getShared() {
            const s = await tx.get(metaRef(orgId, 'shared'));
            let priv = null;
            if (isOwner()) {
              const p = await tx.get(metaRef(orgId, 'private'));
              priv = p.exists() ? p.data() : {};
            }
            return joinShared(s.exists() ? s.data() : {}, priv);
          },
          async getCounters() {
            const s = await tx.get(metaRef(orgId, 'counters'));
            return s.exists() ? s.data() : {};
          },
          set(key, id, row) { tx.set(docRef(orgId, key, id), forStorage(key, row)); },
          delete(key, id) { tx.delete(docRef(orgId, key, id)); },
          setShared(fields) {
            const { pub, pay } = splitSettings(fields);
            if (Object.keys(pub).length) tx.set(metaRef(orgId, 'shared'), pub, { mergeFields: Object.keys(pub) });
            if (pay !== undefined) tx.set(metaRef(orgId, 'private'), { pay }, { mergeFields: ['pay'] });
          },
          setCounters(c) { tx.set(metaRef(orgId, 'counters'), c, { mergeFields: Object.keys(c) }); }
        };
        return fn(api);
      }, { maxAttempts: 8 });
    }
  };
}

// ─── Memory ────────────────────────────────────────────────────────────────
// Holds one org's data in plain objects. Snapshots are delivered on a
// microtask, like a real listener, so nothing downstream can come to depend
// on them arriving synchronously.
//
// opts.afterRead(path, attempt) — awaited after every transactional read, so a
// test can hold two devices inside the same transaction window.
export function memoryBackend(seed = {}, opts = {}) {
  const orgs = new Map();
  const subs = new Map();
  const stats = { commits: 0, conflicts: 0 };

  function org(orgId) {
    if (!orgs.has(orgId)) {
      const init = typeof seed === 'function' ? seed(orgId) : seed;
      const data = {
        rows: {}, versions: new Map(),
        shared: { ...(init.shared || {}) }, counters: { ...(init.counters || {}) }
      };
      for (const k of COLLECTION_KEYS) {
        data.rows[k] = new Map();
        for (const r of init.rows?.[k] || []) data.rows[k].set(String(r.id), clone(r));
      }
      orgs.set(orgId, data);
    }
    return orgs.get(orgId);
  }

  function publish(orgId, keys) {
    const set = subs.get(orgId);
    if (!set) return;
    const d = org(orgId);
    for (const h of set) {
      queueMicrotask(() => {
        for (const k of keys) {
          if (k === '__shared') h.shared(clone(d.shared));
          else if (k === '__counters') h.counters({ ...d.counters });
          else h.collection(k, [...d.rows[k].values()].map(clone), { fromCache: false });
        }
      });
    }
  }

  return {
    subscribe(orgId, h) {
      if (!subs.has(orgId)) subs.set(orgId, new Set());
      subs.get(orgId).add(h);
      publish(orgId, [...COLLECTION_KEYS, '__shared', '__counters']);
      return () => subs.get(orgId)?.delete(h);
    },

    // Optimistic concurrency, like Firestore: every document read inside the
    // transaction is re-checked at commit, and if another writer changed it
    // in the meantime the whole function runs again against the new state.
    async transact(orgId, fn, { maxAttempts = 8 } = {}) {
      const d = org(orgId);
      for (let attempt = 1; ; attempt++) {
        const staged = { sets: [], deletes: [], shared: null, counters: null };
        const readAt = new Map();
        const note = (path) => readAt.set(path, d.versions.get(path) || 0);
        const api = {
          async get(key, id) {
            note(`${key}/${id}`);
            const r = d.rows[key].get(String(id));
            if (opts.afterRead) await opts.afterRead(`${key}/${id}`, attempt);
            return r ? clone(r) : null;
          },
          async getShared() {
            note('__shared');
            const v = clone(d.shared);
            if (opts.afterRead) await opts.afterRead('__shared', attempt);
            return v;
          },
          async getCounters() {
            note('__counters');
            const v = { ...d.counters };
            if (opts.afterRead) await opts.afterRead('__counters', attempt);
            return v;
          },
          set(key, id, row) { staged.sets.push([key, String(id), clone(row)]); },
          delete(key, id) { staged.deletes.push([key, String(id)]); },
          setShared(fields) { staged.shared = { ...(staged.shared || {}), ...clone(fields) }; },
          setCounters(c) { staged.counters = { ...(staged.counters || {}), ...c }; }
        };
        const out = await fn(api);
        const stale = [...readAt].some(([path, v]) => (d.versions.get(path) || 0) !== v);
        if (stale) {
          stats.conflicts++;
          if (attempt >= maxAttempts) {
            throw Object.assign(new Error('transaction contention'), { code: 'aborted' });
          }
          continue;
        }
        const touched = new Set();
        const bump = (path) => d.versions.set(path, (d.versions.get(path) || 0) + 1);
        for (const [key, id, row] of staged.sets) { d.rows[key].set(id, row); bump(`${key}/${id}`); touched.add(key); }
        for (const [key, id] of staged.deletes) { d.rows[key].delete(id); bump(`${key}/${id}`); touched.add(key); }
        if (staged.shared) { d.shared = { ...d.shared, ...staged.shared }; bump('__shared'); touched.add('__shared'); }
        if (staged.counters) { d.counters = { ...d.counters, ...staged.counters }; bump('__counters'); touched.add('__counters'); }
        d.attempts = (d.attempts || 0) + attempt;
        stats.commits++;
        publish(orgId, [...touched]);
        return out;
      }
    },

    // Test helpers: poke the "server" directly, as another device would.
    // `silent` leaves this device's listener un-notified — a slow snapshot.
    _serverSet(orgId, key, row, { silent = false } = {}) {
      const d = org(orgId);
      d.rows[key].set(String(row.id), clone(row));
      d.versions.set(`${key}/${row.id}`, (d.versions.get(`${key}/${row.id}`) || 0) + 1);
      if (!silent) publish(orgId, [key]);
    },
    _serverCounters_set(orgId, c, { silent = false } = {}) {
      const d = org(orgId);
      d.counters = { ...d.counters, ...c };
      d.versions.set('__counters', (d.versions.get('__counters') || 0) + 1);
      if (!silent) publish(orgId, ['__counters']);
    },
    _attempts(orgId) { return org(orgId).attempts || 0; },
    _stats() { return stats; },
    // Throw away an org's data and start it again from `next` (same shape as
    // the seed). Listeners stay attached and receive the new state.
    _reset(orgId, next = {}) {
      orgs.delete(orgId);
      const prevSeed = seed;
      seed = next;
      org(orgId);
      seed = prevSeed;
      stats.commits = 0;
      stats.conflicts = 0;
      publish(orgId, [...COLLECTION_KEYS, '__shared', '__counters']);
    },
    // Replace shared fields directly, as another device's commit would.
    _serverSetShared(orgId, fields, { silent = false } = {}) {
      const d = org(orgId);
      d.shared = { ...d.shared, ...clone(fields) };
      d.versions.set('__shared', (d.versions.get('__shared') || 0) + 1);
      if (!silent) publish(orgId, ['__shared']);
    },
    _serverDelete(orgId, key, id) {
      const d = org(orgId);
      d.rows[key].delete(String(id));
      d.versions.set(`${key}/${id}`, (d.versions.get(`${key}/${id}`) || 0) + 1);
      publish(orgId, [key]);
    },
    _serverRows(orgId, key) {
      return [...org(orgId).rows[key].values()].map(clone);
    },
    _serverShared(orgId) { return clone(org(orgId).shared); },
    _serverCounters(orgId) { return { ...org(orgId).counters }; }
  };
}

function clone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}
