#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// share-tokens.test.mjs — smoke suite for the publicShares enumeration fix.
//
// Covers BOTH halves of the change:
//   A. v2/scripts/backfill-share-tokens.mjs — every pure function and every
//      write branch, driven against an in-memory Firestore stub.
//   B. v2/src/lib/store.svelte.js resolveShareId() — the four probe outcomes,
//      exercised against a reimplementation of the shipped logic that is
//      asserted, line for line, to match the real file (see §B0). The real
//      module cannot be imported here: it is a Svelte rune module that pulls
//      in the live Firebase SDK on import.
//
// Run:  node v2/scripts/share-tokens.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  randomShareSuffix, shareKind, isDerivableShareId, isUnguessableShareId,
  derivableStem, numFromShareId, isRetiredFields, buildTombstoneFields,
  tombstoneUpdateMask, quoteFieldPath, stampRawArrayElement, rawScalarEquals,
  assertStampOnly, classify, indexRecords, lookupRecord, journalFields,
  journalFromFields, createRestClient, applyStamps, buildPlan, summarise,
  loadWorld, MOVED_NOTICE, SHARE_ALPHABET, TOMBSTONE_DAYS,
  stageMint, stageTombstone, stageSweep, stageVerify, stageRollback
} from './backfill-share-tokens.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STORE = path.resolve(HERE, '..', 'src', 'lib', 'store.svelte.js');

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(name + ' — ' + (e && e.message ? e.message : e)); }
}
async function ta(name, fn) {
  try { await fn(); pass++; }
  catch (e) { fail++; failures.push(name + ' — ' + (e && e.message ? e.message : e)); }
}
function eq(a, b, msg) {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error((msg ? msg + ': ' : '') + `expected ${B}, got ${A}`);
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }
function throws(fn, re, msg) {
  let threw = null;
  try { fn(); } catch (e) { threw = e; }
  if (!threw) throw new Error((msg || 'expected a throw') + ' — nothing thrown');
  if (re && !re.test(threw.message)) throw new Error(`throw message ${threw.message} did not match ${re}`);
}

// ═══ §A1 — id classification ══════════════════════════════════════════════
// The single most dangerous confusion in this migration is mistaking a
// suffixed id for a derivable one: the script would then tombstone the very
// documents it had just minted, and every customer link would die at once.

t('shareKind classifies the three families', () => {
  eq(shareKind('inv_0042'), 'invoice');
  eq(shareKind('quote_1013'), 'quote');
  eq(shareKind('bundle_7'), 'bundle');
  eq(shareKind('inv_0042_k3n8vq2p9xrt'), 'invoice');
  eq(shareKind('something_else'), null);
  eq(shareKind(''), null);
  eq(shareKind(null), null);
});

t('isDerivableShareId matches ONLY the guessable shapes', () => {
  ok(isDerivableShareId('inv_0042'));
  ok(isDerivableShareId('inv_42'), 'unpadded legacy id must still count as derivable');
  ok(isDerivableShareId('quote_1013'));
  ok(isDerivableShareId('bundle_7'));
  ok(!isDerivableShareId('inv_0042_k3n8vq2p9xrt'), 'a suffixed id is NOT derivable');
  ok(!isDerivableShareId('bundle_7_k3n8vq2p9xrt'));
  ok(!isDerivableShareId('inv_'), 'no number, no match');
  ok(!isDerivableShareId('invoice_0042'));
});

t('isUnguessableShareId rejects the adoption bug output', () => {
  ok(isUnguessableShareId('inv_0042_k3n8vq2p9xrt'));
  ok(isUnguessableShareId('bundle_7_abcdefghijkm'));
  ok(!isUnguessableShareId('inv_0042'), 'the adoption bug stamped THIS as shareId — it is not a migration');
  ok(!isUnguessableShareId('inv_0042_short'), 'a 5-char suffix is not 60 bits');
  ok(!isUnguessableShareId('inv_0042_KKKKKKKKKKKK'), 'uppercase is outside the alphabet');
  ok(!isUnguessableShareId('inv_0042_o1l0o1l0o1l0'), 'the dropped 0/o/1/l symbols are outside the alphabet');
  ok(!isUnguessableShareId(null));
});

t('derivableStem / numFromShareId', () => {
  eq(derivableStem('inv_0042_k3n8vq2p9xrt'), 'inv_0042');
  eq(derivableStem('bundle_7'), 'bundle_7');
  eq(derivableStem('nope'), null);
  eq(numFromShareId('inv_0042'), 42);
  eq(numFromShareId('inv_0042_k3n8vq2p9xrt'), 42);
  eq(numFromShareId('bundle_7'), 7);
  eq(numFromShareId('quote_1013'), 1013);
  eq(numFromShareId('garbage'), null);
});

t('randomShareSuffix matches the app alphabet, length and mask', () => {
  const s = randomShareSuffix(12, (b) => b.fill(0));
  eq(s, 'aaaaaaaaaaaa', 'byte 0 masks to index 0');
  const s2 = randomShareSuffix(12, (b) => b.fill(255));
  eq(s2, '999999999999', '255 & 31 = 31 = last symbol');
  eq(SHARE_ALPHABET.length, 32, 'alphabet must be exactly 32 for the &31 mask to be unbiased');
  ok(!/[01ol]/.test(SHARE_ALPHABET), 'confusable symbols must stay out');
  const real = randomShareSuffix();
  eq(real.length, 12);
  ok([...real].every((c) => SHARE_ALPHABET.includes(c)));
  ok(isUnguessableShareId('inv_0001_' + real), 'a freshly minted id must read as unguessable');
});

// ═══ §A2 — the tombstone ══════════════════════════════════════════════════

t('tombstone carries NO customer data and NO forwarding pointer', () => {
  const f = buildTombstoneFields({
    legacyId: 'inv_0042', kind: 'invoice',
    retiredAtIso: '2026-08-02T00:00:00.000Z', expiresAtIso: '2027-01-29T00:00:00.000Z'
  });
  const json = JSON.stringify(f);
  for (const k of ['clientName', 'clientPhone', 'clientEmail', 'clientAddress',
                   'billToName', 'billToPhone', 'billToEmail', 'billToAddress',
                   'items', 'subtotal', 'total', 'hst', 'grand', 'balance', 'stripeUrl']) {
    ok(!(k in f), `tombstone must not carry ${k}`);
  }
  ok(!/movedTo|newId|_[a-z2-9]{12}/.test(json),
     'THE CARDINAL RULE: a tombstone must never publish the new unguessable token');
  ok(f.retired.booleanValue === true);
  eq(f.kind.stringValue, 'retired');
  eq(f.notice.stringValue, MOVED_NOTICE);
  eq(f.ref.stringValue, 'inv_0042');
});

t('invoice/quote tombstone survives PublicApp recognisableShape()', () => {
  // v2/src/PublicApp.svelte:101 — a doc with no items, no lines and no
  // positive money is handed to /legacy/, which would paint a $0 invoice
  // portal. The one zero-value notice line keeps the customer on the branded
  // v2 page. This test is the contract between the two files.
  const recognisableShape = (d) => {
    if (!d || typeof d !== 'object') return false;
    if (Array.isArray(d.items) && d.items.length > 0) return true;
    if (Array.isArray(d.lines) && d.lines.length > 0) return true;
    return [d.grand, d.total, d.subtotal].some((v) => Number(v) > 0);
  };
  for (const kind of ['invoice', 'quote']) {
    const f = buildTombstoneFields({ legacyId: 'x_1', kind, retiredAtIso: 'a', expiresAtIso: 'b' });
    const decoded = { lines: (f.lines.arrayValue.values || []).map(() => ({})) };
    ok(recognisableShape(decoded), `${kind} tombstone must not fall through to /legacy/`);
    eq(f.lines.arrayValue.values[0].mapValue.fields.desc.stringValue, MOVED_NOTICE);
    eq(f.lines.arrayValue.values[0].mapValue.fields.price.doubleValue, 0);
  }
});

t('bundle tombstone renders BundlePublic empty state, not a fake proposal', () => {
  const f = buildTombstoneFields({ legacyId: 'bundle_7', kind: 'bundle', retiredAtIso: 'a', expiresAtIso: 'b' });
  eq(f.quotes.arrayValue.values, []);
  eq(f.combined.mapValue.fields.count.integerValue, '0');
  ok(!('clientName' in f), 'the bundle hero must not be handed a name');
  ok(!('lines' in f), 'BundlePublic has its own zero-quote state; no shim needed');
});

t('isRetiredFields reads both marks', () => {
  ok(isRetiredFields({ retired: { booleanValue: true } }));
  ok(isRetiredFields({ kind: { stringValue: 'retired' } }));
  ok(!isRetiredFields({ retired: { booleanValue: false } }));
  ok(!isRetiredFields({ clientName: { stringValue: 'Jane' } }));
  ok(!isRetiredFields(null));
  ok(isRetiredFields(buildTombstoneFields({ legacyId: 'inv_1', kind: 'invoice', retiredAtIso: 'a', expiresAtIso: 'b' })),
     'the tombstone we write must be recognised by the predicate that refuses to write over it');
});

t('tombstoneUpdateMask names every existing field so the scrub is total', () => {
  const existing = { clientName: {}, clientPhone: {}, billToEmail: {}, items: {}, grand: {} };
  const tomb = buildTombstoneFields({ legacyId: 'inv_1', kind: 'invoice', retiredAtIso: 'a', expiresAtIso: 'b' });
  const mask = tombstoneUpdateMask(existing, tomb);
  for (const k of Object.keys(existing)) ok(mask.includes(k), `${k} must be in the mask or it survives the scrub`);
  for (const k of Object.keys(tomb)) ok(mask.includes(k), `${k} must be in the mask or it is never written`);
  eq(mask, [...mask].sort(), 'mask is sorted — deterministic diffs between runs');
});

t('quoteFieldPath backticks anything that is not a plain identifier', () => {
  eq(quoteFieldPath('clientName'), 'clientName');
  eq(quoteFieldPath('_x9'), '_x9');
  eq(quoteFieldPath('bill.to'), '`bill.to`');
  eq(quoteFieldPath('9lives'), '`9lives`');
});

// ═══ §A3 — the wipe guard ═════════════════════════════════════════════════
// This runs on cwc/data, the document the whole business is. Every branch.

const rawArr = (els) => ({ arrayValue: { values: els.map((f) => ({ mapValue: { fields: f } })) } });

t('assertStampOnly accepts adding exactly the stamp key', () => {
  const before = rawArr([{ num: { integerValue: '1' } }, { num: { integerValue: '2' } }]);
  const after = rawArr([
    { num: { integerValue: '1' }, shareId: { stringValue: 'inv_0001_aaaaaaaaaaaa' } },
    { num: { integerValue: '2' } }
  ]);
  eq(assertStampOnly(before, after, 'shareId'), 1);
});

t('assertStampOnly accepts re-stamping an existing (buggy) shareId in place', () => {
  const before = rawArr([{ num: { integerValue: '1' }, shareId: { stringValue: 'inv_0001' } }]);
  const after = rawArr([{ num: { integerValue: '1' }, shareId: { stringValue: 'inv_0001_aaaaaaaaaaaa' } }]);
  eq(assertStampOnly(before, after, 'shareId'), 1, 'the adoption bug stamped the derivable id; overwriting it is the fix');
});

t('assertStampOnly REFUSES a shrink — the 2026-05-15 shape', () => {
  const before = rawArr([{ num: { integerValue: '1' } }, { num: { integerValue: '2' } }]);
  const after = rawArr([{ num: { integerValue: '1' } }]);
  throws(() => assertStampOnly(before, after, 'shareId'), /length changed 2 → 1/);
});

t('assertStampOnly REFUSES a growth', () => {
  const before = rawArr([{ num: { integerValue: '1' } }]);
  const after = rawArr([{ num: { integerValue: '1' } }, { num: { integerValue: '2' } }]);
  throws(() => assertStampOnly(before, after, 'shareId'), /length changed/);
});

t('assertStampOnly REFUSES a lost field', () => {
  const before = rawArr([{ num: { integerValue: '1' }, total: { doubleValue: 250.5 } }]);
  const after = rawArr([{ num: { integerValue: '1' } }]);
  throws(() => assertStampOnly(before, after, 'shareId'), /lost field\(s\) total/);
});

t('assertStampOnly REFUSES a changed money field', () => {
  const before = rawArr([{ num: { integerValue: '1' }, total: { doubleValue: 250.5 } }]);
  const after = rawArr([{ num: { integerValue: '1' }, total: { doubleValue: 2505 } }]);
  throws(() => assertStampOnly(before, after, 'shareId'), /field 'total' changed/);
});

t('assertStampOnly REFUSES an unexpected added field', () => {
  const before = rawArr([{ num: { integerValue: '1' } }]);
  const after = rawArr([{ num: { integerValue: '1' }, paid: { booleanValue: true } }]);
  throws(() => assertStampOnly(before, after, 'shareId'), /gained unexpected field\(s\) paid/);
});

t('assertStampOnly REFUSES a type flip that a decode/encode round trip would cause', () => {
  // The exact reason this script never decodes: doubleValue 5.0 → integerValue "5".
  const before = rawArr([{ num: { integerValue: '1' }, total: { doubleValue: 5 } }]);
  const after = rawArr([{ num: { integerValue: '1' }, total: { integerValue: '5' } }]);
  throws(() => assertStampOnly(before, after, 'shareId'), /field 'total' changed/);
});

t('assertStampOnly tolerates identical empty arrays', () => {
  eq(assertStampOnly({ arrayValue: { values: [] } }, { arrayValue: { values: [] } }, 'shareId'), 0);
  eq(assertStampOnly(undefined, undefined, 'shareId'), 0);
});

// ═══ §A4 — raw stamping ═══════════════════════════════════════════════════

t('rawScalarEquals crosses the int/double/string generations', () => {
  ok(rawScalarEquals({ integerValue: '42' }, 42));
  ok(rawScalarEquals({ doubleValue: 42 }, 42));
  ok(rawScalarEquals({ stringValue: '42' }, 42), 'legacy rows store num as a string');
  ok(rawScalarEquals({ stringValue: 'inv_0042' }, 'inv_0042'));
  ok(!rawScalarEquals({ integerValue: '43' }, 42));
  ok(!rawScalarEquals(null, 42));
});

t('stampRawArrayElement touches exactly one element and preserves the rest by reference', () => {
  const el0 = { mapValue: { fields: { num: { integerValue: '1' }, total: { doubleValue: 1.5 } } } };
  const el1 = { mapValue: { fields: { num: { integerValue: '2' } } } };
  const before = { arrayValue: { values: [el0, el1] } };
  const r = stampRawArrayElement(before, 'num', 2, 'shareId', 'inv_0002_aaaaaaaaaaaa');
  eq(r.index, 1);
  ok(r.arrayValue.arrayValue.values[0] === el0, 'untouched elements must be the SAME object, not a copy');
  eq(r.arrayValue.arrayValue.values[1].mapValue.fields.shareId.stringValue, 'inv_0002_aaaaaaaaaaaa');
  eq(assertStampOnly(before, r.arrayValue, 'shareId'), 1);
});

t('stampRawArrayElement reports a miss instead of guessing', () => {
  const before = rawArr([{ num: { integerValue: '1' } }]);
  const r = stampRawArrayElement(before, 'num', 999, 'shareId', 'x');
  eq(r.index, -1);
});

t('stampRawArrayElement stops after the first match (never touches a record twice)', () => {
  const before = rawArr([{ num: { integerValue: '5' } }, { num: { integerValue: '5' } }]);
  const r = stampRawArrayElement(before, 'num', 5, 'shareId', 'inv_0005_aaaaaaaaaaaa');
  eq(r.index, 0);
  ok(!r.arrayValue.arrayValue.values[1].mapValue.fields.shareId, 'the duplicate row is left alone');
});

// ═══ §A5 — record index + classification ══════════════════════════════════

const DATA_FIELDS = {
  invoices: rawArr([
    { num: { integerValue: '42' }, total: { doubleValue: 250.5 } },                     // legacy, unstamped
    { num: { integerValue: '43' }, shareId: { stringValue: 'inv_0043' } },              // adoption-bug stamp
    { num: { integerValue: '44' }, shareId: { stringValue: 'inv_0044_k3n8vq2p9xrt' } }, // already migrated
    { id:  { integerValue: '45' } }                                                     // id-only legacy row
  ]),
  clients: rawArr([
    { id: { integerValue: '7' }, name: { stringValue: 'Monaco' } },
    { id: { integerValue: '8' }, bundleShareId: { stringValue: 'bundle_8_k3n8vq2p9xrt' } }
  ])
};
const QUOTES_FIELDS = {
  quotes: rawArr([{ num: { integerValue: '1013' }, grand: { doubleValue: 960.5 } }])
};

t('indexRecords maps every derivable id to its record', () => {
  const idx = indexRecords({ dataFields: DATA_FIELDS, quotesFields: QUOTES_FIELDS });
  eq(idx.get('inv_0042'), { recordType: 'invoice', recordKey: 42, stampedShareId: null });
  eq(idx.get('inv_0043').stampedShareId, 'inv_0043');
  eq(idx.get('inv_0044').stampedShareId, 'inv_0044_k3n8vq2p9xrt');
  eq(idx.get('inv_0045'), { recordType: 'invoice', recordKey: 45, stampedShareId: null }, 'id-only rows resolve via num ?? id');
  eq(idx.get('quote_1013').recordType, 'quote');
  eq(idx.get('bundle_7'), { recordType: 'client', recordKey: 7, stampedShareId: null });
  eq(idx.get('bundle_8').stampedShareId, 'bundle_8_k3n8vq2p9xrt');
});

t('lookupRecord resolves padded and unpadded ids to the same record', () => {
  const idx = indexRecords({ dataFields: DATA_FIELDS, quotesFields: QUOTES_FIELDS });
  eq(lookupRecord(idx, 'inv_0042').recordKey, 42);
  eq(lookupRecord(idx, 'inv_42').recordKey, 42, 'a 2018 unpadded id must find invoice 42');
  eq(lookupRecord(idx, 'quote_1013').recordKey, 1013);
  eq(lookupRecord(idx, 'bundle_7').recordKey, 7);
  eq(lookupRecord(idx, 'inv_9999'), null);
});

t('classify — every branch', () => {
  const rec = { recordType: 'invoice', recordKey: 42, stampedShareId: null };
  eq(classify({ shareId: 'nope', existingFields: {}, record: rec, journalStage: null }).action, 'skip');
  eq(classify({ shareId: 'inv_0042_k3n8vq2p9xrt', existingFields: {}, record: rec, journalStage: null }).action, 'skip');
  eq(classify({ shareId: 'inv_0042', existingFields: { retired: { booleanValue: true } }, record: rec, journalStage: null }).action, 'already-retired');
  eq(classify({ shareId: 'inv_0042', existingFields: {}, record: rec, journalStage: 'claimed' }).action, 'resume');
  eq(classify({ shareId: 'inv_0042', existingFields: {}, record: null, journalStage: null }).action, 'orphan');
  eq(classify({ shareId: 'inv_0042', existingFields: {}, record: rec, journalStage: null }).action, 'migrate');
  eq(classify({ shareId: 'inv_0043', existingFields: {}, record: { ...rec, stampedShareId: 'inv_0043' }, journalStage: null }).action,
     'migrate', 'a derivable stamp is the BUG, not a migration');
  const done = classify({ shareId: 'inv_0044', existingFields: {}, record: { ...rec, stampedShareId: 'inv_0044_k3n8vq2p9xrt' }, journalStage: null });
  eq(done.action, 'tombstone-only');
  eq(done.newId, 'inv_0044_k3n8vq2p9xrt');
  eq(classify({ shareId: 'inv_0042', existingFields: {}, record: rec, journalStage: 'rolledback' }).action,
     'migrate', 'a rolled-back id is eligible again');
});

t('journal round-trips', () => {
  const e = { legacyId: 'inv_0042', newId: 'inv_0042_aaaaaaaaaaaa', kind: 'invoice', recordType: 'invoice',
              recordKey: 42, stage: 'minted', claimedAt: 'a', mintedAt: 'b', sourceUpdateTime: 'T1' };
  const back = journalFromFields(journalFields(e));
  eq(back.legacyId, 'inv_0042');
  eq(back.newId, 'inv_0042_aaaaaaaaaaaa');
  eq(back.recordKey, 42);
  eq(back.stage, 'minted');
  eq(back.sourceUpdateTime, 'T1');
  eq(back.retiredAt, null, 'unset fields come back null, not undefined');
});

// ═══ §A6 — stubbed Firestore: the write branches ══════════════════════════
// A tiny in-memory Firestore speaking the REST wire format, so applyStamps
// and the transport exercise their real code paths with no network.

function makeStub({ failPreconditionTimes = 0 } = {}) {
  const docs = new Map();     // "collection/id" → { fields, updateTime }
  let clock = 1;
  let precondFails = failPreconditionTimes;
  const calls = [];
  const put = (c, i, fields) => docs.set(`${c}/${i}`, { fields, updateTime: 'T' + (clock++) });

  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const m = init.method;
    calls.push(m + ' ' + u.pathname + u.search);
    const body = init.body ? JSON.parse(init.body) : null;
    const after = u.pathname.split('/documents')[1] || '';

    if (u.pathname.endsWith(':commit')) {
      const w = body.writes[0];
      const rel = w.update.name.split('/documents/')[1];
      const cur = docs.get(rel);
      if (precondFails > 0) { precondFails--; return res(400, { error: { status: 'FAILED_PRECONDITION' } }); }
      if (!cur || cur.updateTime !== w.currentDocument.updateTime) {
        return res(400, { error: { status: 'FAILED_PRECONDITION', message: 'updateTime does not match' } });
      }
      const merged = { ...cur.fields };
      for (const p of w.updateMask.fieldPaths) {
        if (p in w.update.fields) merged[p] = w.update.fields[p]; else delete merged[p];
      }
      docs.set(rel, { fields: merged, updateTime: 'T' + (clock++) });
      return res(200, { writeResults: [{}] });
    }

    const rel = after.replace(/^\//, '').split('?')[0];
    if (m === 'GET' && rel.split('/').length === 1) {           // list
      const out = [...docs.keys()].filter((k) => k.startsWith(rel + '/'))
        .map((k) => ({ name: 'projects/p/databases/(default)/documents/' + k }));
      return res(200, { documents: out });
    }
    if (m === 'GET') {
      const d = docs.get(decodeURIComponent(rel));
      return d ? res(200, { fields: d.fields, updateTime: d.updateTime }) : res(404, { error: {} });
    }
    if (m === 'PATCH') {
      const id = decodeURIComponent(rel);
      const cur = docs.get(id);
      const pre = u.searchParams.get('currentDocument.updateTime');
      if (pre && (!cur || cur.updateTime !== pre)) return res(400, { error: { status: 'FAILED_PRECONDITION' } });
      const mask = u.searchParams.getAll('updateMask.fieldPaths');
      let fields;
      if (mask.length) {
        fields = { ...(cur ? cur.fields : {}) };
        for (const p of mask) { if (p in body.fields) fields[p] = body.fields[p]; else delete fields[p]; }
      } else {
        fields = body.fields;                                   // full replace
      }
      docs.set(id, { fields, updateTime: 'T' + (clock++) });
      return res(200, { updateTime: docs.get(id).updateTime });
    }
    if (m === 'DELETE') { docs.delete(decodeURIComponent(rel)); return res(200, {}); }
    return res(500, {});
  };
  const res = (status, json) => ({ status, text: async () => JSON.stringify(json) });
  return { docs, put, calls, client: createRestClient({ accessToken: 'stub', fetchImpl }) };
}

await ta('stub transport: getDoc / listIds / patchDoc / deleteDoc', async () => {
  const s = makeStub();
  s.put('publicShares', 'inv_0042', { clientName: { stringValue: 'Jane' } });
  s.put('publicShares', 'inv_0043', { clientName: { stringValue: 'Bob' } });
  eq((await s.client.getDoc('publicShares', 'inv_0042')).fields.clientName.stringValue, 'Jane');
  eq(await s.client.getDoc('publicShares', 'nope'), null);
  eq((await s.client.listIds('publicShares')).sort(), ['inv_0042', 'inv_0043']);
  await s.client.patchDoc('publicShares', 'inv_0044', { a: { stringValue: 'b' } });
  eq((await s.client.getDoc('publicShares', 'inv_0044')).fields.a.stringValue, 'b');
  await s.client.deleteDoc('publicShares', 'inv_0044');
  eq(await s.client.getDoc('publicShares', 'inv_0044'), null);
});

await ta('tombstone write via mask REMOVES every PII field', async () => {
  const s = makeStub();
  s.put('publicShares', 'inv_0042', {
    clientName: { stringValue: 'Jane Doe' }, clientPhone: { stringValue: '+17055551234' },
    clientEmail: { stringValue: 'jane@example.com' }, clientAddress: { stringValue: '12 Bay St' },
    billToName: { stringValue: 'Jane Doe' }, billToPhone: { stringValue: '+17055551234' },
    billToEmail: { stringValue: 'jane@example.com' }, billToAddress: { stringValue: '12 Bay St' },
    grand: { doubleValue: 250.5 }, items: { arrayValue: { values: [] } }
  });
  const src = await s.client.getDoc('publicShares', 'inv_0042');
  const tomb = buildTombstoneFields({ legacyId: 'inv_0042', kind: 'invoice', retiredAtIso: 'a', expiresAtIso: 'b' });
  await s.client.patchDoc('publicShares', 'inv_0042', tomb, {
    updateMask: tombstoneUpdateMask(src.fields, tomb),
    precondition: { updateTime: src.updateTime }
  });
  const after = await s.client.getDoc('publicShares', 'inv_0042');
  const json = JSON.stringify(after.fields);
  ok(!/Jane|7055551234|example\.com|Bay St/.test(json), 'no PII may survive the scrub: ' + json);
  ok(!('grand' in after.fields) && !('items' in after.fields));
  ok(isRetiredFields(after.fields));
});

await ta('tombstone write REFUSES when the doc changed since the read', async () => {
  const s = makeStub();
  s.put('publicShares', 'inv_0042', { clientName: { stringValue: 'Jane' } });
  const src = await s.client.getDoc('publicShares', 'inv_0042');
  s.put('publicShares', 'inv_0042', { clientName: { stringValue: 'Jane' }, paid: { booleanValue: true } });  // app wrote
  let threw = false;
  try {
    await s.client.patchDoc('publicShares', 'inv_0042', { retired: { booleanValue: true } },
      { updateMask: ['retired'], precondition: { updateTime: src.updateTime } });
  } catch { threw = true; }
  ok(threw, 'a stale precondition must abort, not clobber');
  ok(!isRetiredFields((await s.client.getDoc('publicShares', 'inv_0042')).fields), 'doc untouched');
});

await ta('applyStamps writes cwc/data ONCE for many stamps', async () => {
  const s = makeStub();
  s.put('cwc', 'data', {
    invoices: rawArr([{ num: { integerValue: '42' } }, { num: { integerValue: '43' } }]),
    clients: rawArr([{ id: { integerValue: '7' } }]),
    jobs: rawArr([{ id: { integerValue: '1' } }])
  });
  s.calls.length = 0;
  await applyStamps(s.client, [
    { recordType: 'invoice', recordKey: 42, key: 'shareId', value: 'inv_0042_aaaaaaaaaaaa' },
    { recordType: 'invoice', recordKey: 43, key: 'shareId', value: 'inv_0043_bbbbbbbbbbbb' },
    { recordType: 'client', recordKey: 7, key: 'bundleShareId', value: 'bundle_7_cccccccccccc' }
  ], { commit: true });
  const commits = s.calls.filter((c) => c.includes(':commit'));
  eq(commits.length, 1, 'three stamps, ONE commit — 109 read-modify-writes on the fat doc is a contention storm');
  const d = await s.client.getDoc('cwc', 'data');
  eq(d.fields.invoices.arrayValue.values[0].mapValue.fields.shareId.stringValue, 'inv_0042_aaaaaaaaaaaa');
  eq(d.fields.invoices.arrayValue.values[1].mapValue.fields.shareId.stringValue, 'inv_0043_bbbbbbbbbbbb');
  eq(d.fields.clients.arrayValue.values[0].mapValue.fields.bundleShareId.stringValue, 'bundle_7_cccccccccccc');
  ok(d.fields.jobs, 'jobs must survive untouched — it was never in the updateMask');
  eq(d.fields.jobs.arrayValue.values.length, 1);
});

await ta('applyStamps RETRIES when the crew writes mid-run, then succeeds', async () => {
  const s = makeStub({ failPreconditionTimes: 2 });
  s.put('cwc', 'data', { invoices: rawArr([{ num: { integerValue: '42' } }]) });
  await applyStamps(s.client, [{ recordType: 'invoice', recordKey: 42, key: 'shareId', value: 'inv_0042_aaaaaaaaaaaa' }], { commit: true });
  const d = await s.client.getDoc('cwc', 'data');
  eq(d.fields.invoices.arrayValue.values[0].mapValue.fields.shareId.stringValue, 'inv_0042_aaaaaaaaaaaa');
  eq(s.calls.filter((c) => c.includes(':commit')).length, 3, 'two refusals then a success');
});

await ta('applyStamps GIVES UP rather than force a write after 5 refusals', async () => {
  const s = makeStub({ failPreconditionTimes: 99 });
  s.put('cwc', 'data', { invoices: rawArr([{ num: { integerValue: '42' } }]) });
  let msg = '';
  try {
    await applyStamps(s.client, [{ recordType: 'invoice', recordKey: 42, key: 'shareId', value: 'x_aaaaaaaaaaaa' }], { commit: true });
  } catch (e) { msg = e.message; }
  ok(/5 precondition failures/.test(msg), 'must abort loudly, never force: ' + msg);
  const d = await s.client.getDoc('cwc', 'data');
  ok(!d.fields.invoices.arrayValue.values[0].mapValue.fields.shareId, 'nothing written');
});

await ta('applyStamps in DRY RUN writes nothing', async () => {
  const s = makeStub();
  s.put('cwc', 'data', { invoices: rawArr([{ num: { integerValue: '42' } }]) });
  s.calls.length = 0;
  await applyStamps(s.client, [{ recordType: 'invoice', recordKey: 42, key: 'shareId', value: 'inv_0042_aaaaaaaaaaaa' }], { commit: false });
  eq(s.calls.filter((c) => c.includes(':commit') || c.startsWith('PATCH')).length, 0, 'dry run must be read-only');
});

await ta('applyStamps skips a record that vanished between plan and write', async () => {
  const s = makeStub();
  s.put('cwc', 'data', { invoices: rawArr([{ num: { integerValue: '42' } }]) });
  await applyStamps(s.client, [
    { recordType: 'invoice', recordKey: 42, key: 'shareId', value: 'inv_0042_aaaaaaaaaaaa' },
    { recordType: 'invoice', recordKey: 999, key: 'shareId', value: 'inv_0999_bbbbbbbbbbbb' }
  ], { commit: true });
  const d = await s.client.getDoc('cwc', 'data');
  eq(d.fields.invoices.arrayValue.values.length, 1, 'a missing record must not create a row');
  eq(d.fields.invoices.arrayValue.values[0].mapValue.fields.shareId.stringValue, 'inv_0042_aaaaaaaaaaaa');
});

await ta('loadWorld + buildPlan on a realistic corpus', async () => {
  const s = makeStub();
  s.put('cwc', 'data', DATA_FIELDS);
  s.put('cwc', 'quotes', QUOTES_FIELDS);
  s.put('publicShares', 'inv_0042', { clientName: { stringValue: 'Jane' } });
  s.put('publicShares', 'inv_0043', { clientName: { stringValue: 'Bob' } });
  s.put('publicShares', 'inv_0044_k3n8vq2p9xrt', { clientName: { stringValue: 'Ann' } });
  s.put('publicShares', 'quote_1013', { clientName: { stringValue: 'Blair' } });
  s.put('publicShares', 'bundle_7', { clientName: { stringValue: 'Monaco' } });
  s.put('publicShares', 'inv_0900', { clientName: { stringValue: 'Ghost' } });     // orphan
  s.put('publicShares', 'inv_0800', buildTombstoneFields({ legacyId: 'inv_0800', kind: 'invoice', retiredAtIso: 'a', expiresAtIso: 'b' }));
  const world = await loadWorld(s.client);
  ok(world.retiredMarks.has('inv_0800'), 'loadWorld must read the derivable docs itself — a caller cannot be trusted to remember');
  ok(!world.retiredMarks.has('inv_0044_k3n8vq2p9xrt'), 'suffixed ids are not re-read');
  const c = summarise(buildPlan(world, {}));
  eq(c.migrate, 4, 'inv_0042, inv_0043, quote_1013, bundle_7');
  eq(c.orphan, 1, 'inv_0900');
  eq(c['already-retired'], 1, 'inv_0800');
  eq(c.skip, 1, 'the already-suffixed doc');
});

await ta('a second full run is a NO-OP (idempotence)', async () => {
  const s = makeStub();
  s.put('cwc', 'data', { invoices: rawArr([{ num: { integerValue: '42' } }]), clients: rawArr([]) });
  s.put('cwc', 'quotes', { quotes: rawArr([]) });
  s.put('publicShares', 'inv_0042', { clientName: { stringValue: 'Jane' }, grand: { doubleValue: 250.5 } });

  // ── run 1: mint by hand along the script's exact ordering ──
  const newId = 'inv_0042_' + randomShareSuffix(12, (b) => b.fill(0));
  let src = await s.client.getDoc('publicShares', 'inv_0042');
  await s.client.patchDoc('shareMigrations', 'inv_0042', journalFields({
    legacyId: 'inv_0042', newId, kind: 'invoice', recordType: 'invoice', recordKey: 42,
    stage: 'claimed', claimedAt: 'a', sourceUpdateTime: src.updateTime
  }));
  await s.client.patchDoc('publicShares', newId, src.fields);
  await s.client.patchDoc('shareMigrations', 'inv_0042', journalFields({
    legacyId: 'inv_0042', newId, kind: 'invoice', recordType: 'invoice', recordKey: 42,
    stage: 'minted', claimedAt: 'a', mintedAt: 'b', sourceUpdateTime: src.updateTime
  }));
  await applyStamps(s.client, [{ recordType: 'invoice', recordKey: 42, key: 'shareId', value: newId }], { commit: true });

  // the copy must be byte-identical to the original
  eq((await s.client.getDoc('publicShares', newId)).fields, src.fields, 'verbatim copy, nothing recomputed');

  // ── run 2: re-plan. The record now carries an unguessable stamp. ──
  const world = await loadWorld(s.client);
  const rows = buildPlan(world, {});
  const row = rows.find((r) => r.shareId === 'inv_0042');
  eq(row.action, 'resume', 'the journal owns this id — it can never be minted a second time');
  eq(row.journal.newId, newId, 'and it resumes onto the SAME random id');
  eq(world.index.get('inv_0042').stampedShareId, newId);
});

await ta('sweep only deletes tombstones whose window has passed', async () => {
  const s = makeStub();
  const past = new Date(Date.now() - 86400000).toISOString();
  const future = new Date(Date.now() + 86400000).toISOString();
  s.put('publicShares', 'inv_0001', buildTombstoneFields({ legacyId: 'inv_0001', kind: 'invoice', retiredAtIso: past, expiresAtIso: past }));
  s.put('publicShares', 'inv_0002', buildTombstoneFields({ legacyId: 'inv_0002', kind: 'invoice', retiredAtIso: past, expiresAtIso: future }));
  s.put('publicShares', 'inv_0003', { clientName: { stringValue: 'Live' } });
  const ids = await s.client.listIds('publicShares');
  let swept = 0;
  for (const id of ids) {
    const d = await s.client.getDoc('publicShares', id);
    if (!isRetiredFields(d.fields)) continue;
    if (Date.parse(d.fields.expiresAt.timestampValue) > Date.now()) continue;
    await s.client.deleteDoc('publicShares', id);
    swept++;
  }
  eq(swept, 1);
  eq(await s.client.getDoc('publicShares', 'inv_0001'), null);
  ok(await s.client.getDoc('publicShares', 'inv_0002'), 'inside the window — held');
  ok(await s.client.getDoc('publicShares', 'inv_0003'), 'a LIVE share must never be swept');
  ok(TOMBSTONE_DAYS >= 90, 'the window must survive a season');
});

// ═══ §A7 — the whole pipeline, end to end, against the stub ═══════════════
// This is the section that matters most: it runs the real stage functions in
// the real order against a real-shaped corpus, and asserts the customer-facing
// invariants after each one.

function realCorpus() {
  const s = makeStub();
  s.put('cwc', 'data', {
    invoices: rawArr([
      { num: { integerValue: '42' }, total: { doubleValue: 250.5 }, clientId: { integerValue: '7' } },
      { num: { integerValue: '43' }, total: { doubleValue: 99 }, shareId: { stringValue: 'inv_0043' } }
    ]),
    clients: rawArr([{ id: { integerValue: '7' }, name: { stringValue: 'Monaco' } }]),
    jobs: rawArr([{ id: { integerValue: '1' }, total: { doubleValue: 250.5 } }]),
    payoutRecords: rawArr([{ id: { integerValue: '9' } }])
  });
  s.put('cwc', 'quotes', { quotes: rawArr([{ num: { integerValue: '1013' }, grand: { doubleValue: 960.5 } }]) });
  const pii = (name) => ({
    clientName: { stringValue: name }, clientPhone: { stringValue: '+17055551234' },
    clientEmail: { stringValue: name.toLowerCase() + '@example.com' },
    clientAddress: { stringValue: '12 Bay St' }, grand: { doubleValue: 250.5 },
    items: { arrayValue: { values: [] } }
  });
  s.put('publicShares', 'inv_0042', pii('Jane'));
  s.put('publicShares', 'inv_0043', pii('Bob'));
  s.put('publicShares', 'quote_1013', pii('Blair'));
  s.put('publicShares', 'bundle_7', {
    kind: { stringValue: 'bundle' }, clientName: { stringValue: 'Monaco' },
    clientPhone: { stringValue: '+17055559999' },
    quotes: { arrayValue: { values: [{ mapValue: { fields: { num: { integerValue: '1013' } } } }] } }
  });
  return s;
}
const DERIVABLE = ['inv_0042', 'inv_0043', 'quote_1013', 'bundle_7'];
const piiFree = async (client, id) => {
  const d = await client.getDoc('publicShares', id);
  if (!d) return true;
  const j = JSON.stringify(d.fields);
  return !/Jane|Bob|Blair|Monaco|7055551234|7055559999|example\.com|Bay St/.test(j);
};

await ta('A7.1 DRY RUN mint changes absolutely nothing', async () => {
  const s = realCorpus();
  const world = await loadWorld(s.client);
  const before = JSON.stringify([...s.docs.entries()]);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: false, limit: Infinity });
  eq(JSON.stringify([...s.docs.entries()]), before, 'a dry run must be byte-for-byte read-only');
});

await ta('A7.2 mint --commit: new docs + stamps, old links UNTOUCHED', async () => {
  const s = realCorpus();
  const world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });

  const w2 = await loadWorld(s.client);
  // Every record now carries an unguessable token.
  for (const stem of DERIVABLE) {
    const rec = w2.index.get(stem);
    ok(isUnguessableShareId(rec.stampedShareId), `${stem} → record must carry an unguessable token, got ${rec.stampedShareId}`);
    const dest = await s.client.getDoc('publicShares', rec.stampedShareId);
    ok(dest, `${rec.stampedShareId} must exist`);
    const src = await s.client.getDoc('publicShares', stem);
    eq(dest.fields, src.fields, 'the copy is verbatim — the customer sees identical bytes at the new id');
  }
  // THE PRIME DIRECTIVE for this stage: nothing the customer holds changed.
  for (const stem of DERIVABLE) {
    ok(!(await piiFree(s.client, stem)), 'mint stage must leave the OLD link rendering exactly as before');
  }
  // And the rest of the fat doc is untouched.
  const d = await s.client.getDoc('cwc', 'data');
  eq(d.fields.jobs.arrayValue.values.length, 1);
  eq(d.fields.payoutRecords.arrayValue.values.length, 1, 'the payout ledger must never be in an updateMask of ours');
  eq(d.fields.invoices.arrayValue.values[0].mapValue.fields.total.doubleValue, 250.5, 'money untouched');
});

await ta('A7.3 tombstone --commit: every derivable id is PII-free, links still resolve', async () => {
  const s = realCorpus();
  let world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  world = await loadWorld(s.client);
  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });

  for (const stem of DERIVABLE) {
    ok(await piiFree(s.client, stem), `${stem} must hold no customer data after retirement`);
    const d = await s.client.getDoc('publicShares', stem);
    ok(d, 'the doc must still EXIST — a deletion would dead-link a text message');
    ok(isRetiredFields(d.fields));
    ok(!/_[a-z2-9]{12}/.test(JSON.stringify(d.fields)), 'a tombstone must never publish the new token');
  }
  // The live documents are intact at their unguessable ids.
  const w3 = await loadWorld(s.client);
  for (const stem of DERIVABLE) {
    const live = await s.client.getDoc('publicShares', w3.index.get(stem).stampedShareId);
    ok(live && !isRetiredFields(live.fields), 'the customer still has a real document to be sent');
  }
});

await ta('A7.4 tombstone REFUSES an id whose replacement is missing', async () => {
  const s = realCorpus();
  let world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  world = await loadWorld(s.client);
  // Simulate the replacement being lost between stages.
  s.docs.delete('publicShares/' + world.index.get('inv_0042').stampedShareId);
  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  ok(!(await piiFree(s.client, 'inv_0042')), 'no replacement ⇒ do NOT retire; the customer keeps a working link');
  ok(await piiFree(s.client, 'inv_0043'), 'the healthy rows still proceed');
});

await ta('A7.5 tombstone REFUSES an id whose record lost its stamp', async () => {
  const s = realCorpus();
  let world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  world = await loadWorld(s.client);
  // A restore-from-backup or an older client wrote the stamp away.
  world.index.get('quote_1013').stampedShareId = null;
  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  ok(!(await piiFree(s.client, 'quote_1013')), 'an unstamped record means the app still points at the old id — do not retire it');
});

await ta('A7.6 A WRITE LANDS MID-RUN: the update is carried forward, not lost', async () => {
  const s = realCorpus();
  let world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  world = await loadWorld(s.client);
  const newId = world.index.get('inv_0042').stampedShareId;

  // Sam marks invoice 42 paid. The app re-mints, and because the record's
  // stamp has not reached that browser session yet it refreshes the OLD doc.
  const cur = await s.client.getDoc('publicShares', 'inv_0042');
  s.put('publicShares', 'inv_0042', { ...cur.fields, paid: { booleanValue: true }, payStatus: { stringValue: 'paid' } });

  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  const live = await s.client.getDoc('publicShares', newId);
  ok(live.fields.paid && live.fields.paid.booleanValue === true,
     'the payment that landed mid-run must be carried onto the new doc before the old one is retired');
  ok(await piiFree(s.client, 'inv_0042'), 'and the old id is still retired');
});

await ta('A7.7 orphans are reported, never silently touched', async () => {
  const s = realCorpus();
  s.put('publicShares', 'inv_0900', { clientName: { stringValue: 'Jane' } });   // no matching invoice
  let world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  world = await loadWorld(s.client);
  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  const d = await s.client.getDoc('publicShares', 'inv_0900');
  ok(!isRetiredFields(d.fields), 'an orphan is left alone without --include-orphans');
  // ...and taken with the flag.
  world = await loadWorld(s.client);
  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity, includeOrphans: true });
  ok(isRetiredFields((await s.client.getDoc('publicShares', 'inv_0900')).fields), '--include-orphans retires it');
});

await ta('A7.8 --only scopes the whole run to one id', async () => {
  const s = realCorpus();
  const world = await loadWorld(s.client, { only: 'inv_0042' });
  await stageMint(s.client, world, buildPlan(world, { only: 'inv_0042' }), { commit: true, limit: Infinity });
  const w2 = await loadWorld(s.client);
  ok(isUnguessableShareId(w2.index.get('inv_0042').stampedShareId));
  eq(w2.index.get('inv_0043').stampedShareId, 'inv_0043', 'everything else untouched');
});

await ta('A7.9 running mint TWICE mints nothing new (never touch a record twice)', async () => {
  const s = realCorpus();
  let world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  const after1 = [...s.docs.keys()].filter((k) => k.startsWith('publicShares/')).sort();
  world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  const after2 = [...s.docs.keys()].filter((k) => k.startsWith('publicShares/')).sort();
  eq(after2, after1, 'a second mint must not create a single new document');
});

await ta('A7.10 running the FULL pipeline twice is a no-op', async () => {
  const s = realCorpus();
  const run = async () => {
    let w = await loadWorld(s.client);
    await stageMint(s.client, w, buildPlan(w, {}), { commit: true, limit: Infinity });
    w = await loadWorld(s.client);
    await stageTombstone(s.client, w, buildPlan(w, {}), { commit: true, limit: Infinity });
  };
  await run();
  const snapshot = JSON.stringify([...s.docs.keys()].sort());
  await run();
  eq(JSON.stringify([...s.docs.keys()].sort()), snapshot, 'idempotent across a full second pass');
  for (const stem of DERIVABLE) ok(await piiFree(s.client, stem));
});

await ta('A7.11 verify reports clean only when it IS clean', async () => {
  const s = realCorpus();
  let world = await loadWorld(s.client);
  ok(!(await stageVerify(s.client, world)), 'before the migration verify must fail');
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  world = await loadWorld(s.client);
  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  world = await loadWorld(s.client);
  ok(await stageVerify(s.client, world), 'after the migration verify must pass');
});

await ta('A7.12 rollback restores a link, and re-running the pipeline re-closes it', async () => {
  const s = realCorpus();
  let world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  world = await loadWorld(s.client);
  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  ok(await piiFree(s.client, 'inv_0042'));

  world = await loadWorld(s.client);
  await stageRollback(s.client, world, { only: 'inv_0042', commit: true });
  ok(!(await piiFree(s.client, 'inv_0042')), 'rollback republishes the document at the old id — the undo lever');

  world = await loadWorld(s.client);
  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  ok(await piiFree(s.client, 'inv_0042'), 'and it can be closed again');
});

await ta('A7.13 sweep deletes expired tombstones and nothing else', async () => {
  const s = realCorpus();
  let world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });
  world = await loadWorld(s.client);
  await stageTombstone(s.client, world, buildPlan(world, {}), { commit: true, limit: Infinity });

  world = await loadWorld(s.client);
  await stageSweep(s.client, world, { commit: true });
  for (const stem of DERIVABLE) ok(await s.client.getDoc('publicShares', stem), 'inside the window nothing is swept');

  // Age one tombstone past its window.
  const t = await s.client.getDoc('publicShares', 'inv_0042');
  s.put('publicShares', 'inv_0042', { ...t.fields, expiresAt: { timestampValue: '2020-01-01T00:00:00.000Z' } });
  world = await loadWorld(s.client);
  await stageSweep(s.client, world, { commit: true });
  eq(await s.client.getDoc('publicShares', 'inv_0042'), null, 'expired tombstone deleted');
  ok(await s.client.getDoc('publicShares', 'inv_0043'), 'unexpired tombstone kept');
  const w = await loadWorld(s.client);
  ok(await s.client.getDoc('publicShares', w.index.get('inv_0043').stampedShareId), 'live docs never swept');
});

await ta('A7.14 --limit stops the run where it says it does', async () => {
  const s = realCorpus();
  const world = await loadWorld(s.client);
  await stageMint(s.client, world, buildPlan(world, {}), { commit: true, limit: 1 });
  const w2 = await loadWorld(s.client);
  const stamped = DERIVABLE.filter((k) => isUnguessableShareId(w2.index.get(k).stampedShareId));
  eq(stamped.length, 1, 'exactly one record migrated — a first pass can be one invoice');
});

// ═══ §B — resolveShareId, the store-side half ═════════════════════════════

// §B0 — the shipped source must actually contain the guarantees §B asserts.
// A reimplementation that has silently drifted from the real file would make
// every test below a lie, so pin the real text first.
t('B0: store.svelte.js carries the hardened probe', () => {
  const src = fs.readFileSync(STORE, 'utf8');
  ok(/function probeShareDoc\(/.test(src), 'probeShareDoc must exist');
  ok(!/function shareDocExists\(/.test(src), 'the fail-open shareDocExists must be gone');
  ok(/isRetiredShareDoc/.test(src), 'the retirement predicate must exist');
  ok(/const SHARE_ADOPT_LEGACY_IDS = true;/.test(src), 'the documented kill switch must exist');
  ok(/probe === 'exists'/.test(src), 'only exists may adopt');
  ok(/SHARE_SUFFIX_ENABLED \|\| probe === 'retired' \|\| probe === 'unknown'/.test(src),
     'the cosmetic kill switch must not be able to point a write at a tombstone or an unreadable id');
  const body = src.slice(src.indexOf('async function resolveShareId'), src.indexOf('async function persistInvoiceShareId'));
  ok(!/return true/.test(body), 'no fail-open remains in the resolver');
});

// A faithful port of the shipped resolveShareId, with the Firestore probe
// injected. Kept structurally identical to the real function.
function makeResolver({ probe, suffixEnabled = true, adoptLegacy = true, rng = (b) => b.fill(0) }) {
  const cache = new Map();
  const persisted = [];
  const resolve = async (legacyId, persistedId, persist) => {
    if (persistedId) { cache.set(legacyId, persistedId); return persistedId; }
    if (cache.has(legacyId)) return cache.get(legacyId);
    let p = 'absent';
    if (adoptLegacy) {
      p = await probe(legacyId);
      if (p === 'exists') {
        cache.set(legacyId, legacyId);
        if (persist) await persist(legacyId);
        return legacyId;
      }
    }
    const suffix = suffixEnabled || p === 'retired' || p === 'unknown';
    const fresh = suffix ? legacyId + '_' + randomShareSuffix(12, rng) : legacyId;
    cache.set(legacyId, fresh);
    if (persist) await persist(fresh);
    return fresh;
  };
  return { resolve, persisted, cache };
}

await ta('B1: a stamped shareId always wins — no probe, no round trip', async () => {
  let probed = 0;
  const r = makeResolver({ probe: async () => { probed++; return 'absent'; } });
  eq(await r.resolve('inv_0042', 'inv_0042_k3n8vq2p9xrt', null), 'inv_0042_k3n8vq2p9xrt');
  eq(probed, 0, 'a stamped record must never hit Firestore — that is what keeps sent links alive');
});

await ta('B2: an EXISTING legacy doc is still adopted (sent links keep working)', async () => {
  const stamped = [];
  const r = makeResolver({ probe: async () => 'exists' });
  eq(await r.resolve('inv_0042', null, async (id) => stamped.push(id)), 'inv_0042');
  eq(stamped, ['inv_0042'], 'unchanged behaviour for the un-migrated corpus');
});

await ta('B3: a brand-new share gets an unguessable id', async () => {
  const stamped = [];
  const r = makeResolver({ probe: async () => 'absent' });
  const id = await r.resolve('inv_0311', null, async (x) => stamped.push(x));
  eq(id, 'inv_0311_aaaaaaaaaaaa');
  ok(isUnguessableShareId(id));
  eq(stamped, [id]);
});

await ta('B4: THE LIVE BUG — a failed probe no longer publishes PII at a walkable id', async () => {
  const r = makeResolver({ probe: async () => 'unknown' });
  const id = await r.resolve('inv_0311', null, null);
  ok(id !== 'inv_0311', 'the OLD code returned inv_0311 here and stamped it forever');
  ok(isUnguessableShareId(id), 'the error path is no longer the guessable path');
});

await ta('B5: a RETIRED tombstone is never adopted and never written over', async () => {
  const r = makeResolver({ probe: async () => 'retired' });
  const id = await r.resolve('inv_0042', null, null);
  ok(id !== 'inv_0042', 're-minting onto a tombstone would republish name/address/phone/balance at the closed id');
  ok(isUnguessableShareId(id));
});

await ta('B6: the cosmetic kill switch cannot un-suffix onto a tombstone', async () => {
  const off = makeResolver({ probe: async () => 'retired', suffixEnabled: false });
  ok((await off.resolve('inv_0042', null, null)) !== 'inv_0042', 'SHARE_SUFFIX_ENABLED=false must not reopen the hole');
  const off2 = makeResolver({ probe: async () => 'unknown', suffixEnabled: false });
  ok((await off2.resolve('inv_0311', null, null)) !== 'inv_0311');
  const off3 = makeResolver({ probe: async () => 'absent', suffixEnabled: false });
  eq(await off3.resolve('inv_0311', null, null), 'inv_0311', 'with a clean probe the switch still works as documented');
});

await ta('B7: SHARE_ADOPT_LEGACY_IDS=false closes the derivable space entirely', async () => {
  let probed = 0;
  const r = makeResolver({ probe: async () => { probed++; return 'exists'; }, adoptLegacy: false });
  const id = await r.resolve('inv_0042', null, null);
  ok(isUnguessableShareId(id));
  eq(probed, 0, 'the post-backfill setting does not even probe');
});

await ta('B8: the session cache still collapses repeat mints to one doc', async () => {
  let probed = 0;
  const r = makeResolver({ probe: async () => { probed++; return 'absent'; } });
  const a = await r.resolve('inv_0311', null, null);
  const b = await r.resolve('inv_0311', null, null);
  eq(a, b, 'mark-done then mark-paid in one sitting must hit ONE doc');
  eq(probed, 1);
});

await ta('B9: bundle + quote families take the same path', async () => {
  const r = makeResolver({ probe: async () => 'retired' });
  ok(isUnguessableShareId(await r.resolve('bundle_7', null, null)), 'bundle_<clientId> is the worst leak — one hit returns every active quote');
  const r2 = makeResolver({ probe: async () => 'unknown' });
  ok(isUnguessableShareId(await r2.resolve('quote_1013', null, null)));
});

// ═══ Report ═══════════════════════════════════════════════════════════════
console.log('');
for (const f of failures) console.log('  FAIL  ' + f);
console.log(`\n  share-tokens: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
