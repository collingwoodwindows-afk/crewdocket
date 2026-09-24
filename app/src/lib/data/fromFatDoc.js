// Convert a CWC-era business — everything in one `cwc/data` document plus a
// `cwc/quotes` document — into the per-record shape the data layer stores:
//   { rows: { clients: [...], jobs: [...], ... }, shared: {...}, counters: {...} }
//
// Used by demo mode (the seed is written in the old shape) and by the import
// that moves an existing business in. Pure: no Firebase, no clock except for
// ids it has to invent.

import { COLLECTION_KEYS, SHARED_KEYS, maxNumericId, isPlainObject } from './core.js';

// Old top-level names that map onto a collection under a different key.
const ALIASES = { leads: ['formspreeLeads', 'leads'] };

/**
 * @param {object} data    the cwc/data document
 * @param {object} quotes  the cwc/quotes document ({ quotes: [], nextQuoteNum })
 * @returns {{ rows: object, shared: object, counters: object, report: object }}
 */
export function fromFatDoc(data = {}, quotes = {}) {
  const rows = {};
  const report = { invented: {}, dropped: {}, duplicates: {} };

  for (const key of COLLECTION_KEYS) {
    let src;
    if (key === 'quotes') {
      src = Array.isArray(quotes?.quotes) ? quotes.quotes : (Array.isArray(data?.quotes) ? data.quotes : []);
    } else {
      const names = ALIASES[key] || [key];
      src = [];
      for (const n of names) if (Array.isArray(data?.[n]) && data[n].length) { src = data[n]; break; }
    }
    rows[key] = withIds(key, src, report);
  }

  const shared = {};
  for (const k of SHARED_KEYS) {
    if (data?.[k] !== undefined) shared[k] = data[k];
  }
  if (!isPlainObject(shared.settings)) shared.settings = {};

  const counters = {};
  for (const key of COLLECTION_KEYS) {
    const field = key === 'quotes' ? 'num' : 'id';
    const top = Math.max(maxNumericId(rows[key], 'id'), maxNumericId(rows[key], field));
    if (top > 0) counters[key] = top;
  }
  const nq = Number(quotes?.nextQuoteNum);
  if (Number.isFinite(nq) && nq - 1 > (counters.quotes || 0)) counters.quotes = nq - 1;

  // Keys in the old document that have no home in the new model.
  const known = new Set([...COLLECTION_KEYS, ...SHARED_KEYS, 'formspreeLeads', 'quotes']);
  for (const k of Object.keys(data || {})) {
    if (!known.has(k)) report.dropped[k] = Array.isArray(data[k]) ? data[k].length : typeof data[k];
  }

  return { rows, shared, counters, report };
}

// Every stored record needs a unique id. Rows that arrive without one (the
// old payout ledger never had them) get a stable one derived from their
// position, so converting the same document twice gives the same ids.
function withIds(key, src, report) {
  const out = [];
  const seen = new Set();
  let top = maxNumericId(src);
  for (let i = 0; i < src.length; i++) {
    const r = src[i];
    if (!r || typeof r !== 'object') continue;
    let id = r.id;
    if (id === undefined || id === null || id === '') {
      if (key === 'quotes' && r.num != null && r.num !== '') id = r.num;
      else if (typeof top === 'number' && top > 0 && typeof src.find((x) => x && x.id != null)?.id === 'number') id = ++top;
      else id = `${key}_${i + 1}`;
      report.invented[key] = (report.invented[key] || 0) + 1;
    }
    if (seen.has(String(id))) {
      report.duplicates[key] = (report.duplicates[key] || 0) + 1;
      id = `${id}_dup${i + 1}`;
    }
    seen.add(String(id));
    out.push(id === r.id ? r : { ...r, id });
  }
  return out;
}
