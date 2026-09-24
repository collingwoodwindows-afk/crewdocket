#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// backfill-share-tokens.mjs — close the enumerable customer-PII hole in
// /publicShares, without breaking a single link already sitting in a
// customer's text messages.
//
// ─── THE DEFECT ────────────────────────────────────────────────────────────
// firestore.rules keeps `allow get: if true` on publicShares (correct — the
// customer is anonymous, the token IS the capability) and dropped `list`
// (correct — no bulk dump). But the ids of every share minted before
// 2026-07-30 are DERIVABLE:
//
//     inv_0042        quote_1013        bundle_7
//
// and resolveShareId() (store.svelte.js §8) adopted those ids forever: on a
// re-mint it probed for the derivable id, found it, adopted it, cached it and
// stamped it on the record. So every mark-paid / price edit / status flip
// rewrote that same walkable document with fresh data.
//
// What a walk of inv_0001..inv_0300 returns is not a stub. It is:
//     clientName, clientPhone, clientEmail, clientAddress
//   + billToName, billToPhone, billToEmail, billToAddress
//   + items, lines, subtotal, total, hst, grand, balance, payStatus
// Bundle tokens are worse: `bundle_<clientId>` over small integers, and ONE
// hit returns EVERY active quote for that client.
//
// ─── WHAT THIS SCRIPT DOES ─────────────────────────────────────────────────
// For every derivable share id in production:
//   1. MINT     — copy the document VERBATIM to a new, unguessable id
//                 (`inv_0042_k3n8vq2p9xrt`, 60 bits of crypto-random suffix),
//                 then stamp that id onto the record (`invoices[].shareId`,
//                 `quotes[].shareId`, `clients[].bundleShareId`) so every app
//                 surface — shareIdForInvoice/Quote/ClientBundle, every mint*,
//                 every "copy share link" — resolves to the new token from
//                 that moment on. The OLD document is untouched by this stage:
//                 every link already sent keeps rendering exactly as it does
//                 today. This stage is customer-invisible.
//   2. TOMBSTONE— only once the new document is proven to exist and the record
//                 is proven to carry the stamp, replace the old derivable
//                 document with a marker that carries NO customer data. A
//                 customer opening an old link lands on a branded page with a
//                 phone number, not on nothing — that is why this is a
//                 tombstone and not a deletion.
//   3. SWEEP    — after the tombstone window (TOMBSTONE_DAYS, below), delete
//                 the tombstones. A deleted id renders the SAME screen as a
//                 tombstone (PublicApp's `loadFailed === 'missing'`), so
//                 expiry is invisible to a customer; the tombstone exists to
//                 make the transition observable, supportable and reversible.
//
// ─── THE SAFETY MODEL ──────────────────────────────────────────────────────
// • DRY RUN BY DEFAULT. Nothing is written without --commit. Every stage
//   prints exactly what it would do first.
// • A JOURNAL, not a heuristic. Every id gets a record in `shareMigrations/`
//   BEFORE anything is written, carrying its new id and its stage. A re-run
//   resumes from the journal, so the script is idempotent across crashes,
//   Ctrl-C, and partial network failures, and it can never mint a second
//   random id for the same share. `shareMigrations` is NOT in firestore.rules,
//   so it is default-deny for every client — the old→new mapping is invisible
//   to the internet, which matters because publishing it would hand back the
//   very unguessability this script buys.
// • RAW VALUE FIDELITY. Documents are copied as raw Firestore `Value` JSON —
//   never decoded to JS and re-encoded. A decode/encode round trip turns
//   `doubleValue: 5.0` into `integerValue: "5"`, and this script runs over the
//   money book. Copies are byte-faithful; nothing is recomputed.
// • PRECONDITIONS ON THE FAT DOC. `cwc/data` is the entire business and Sam's
//   crew writes it from driveways while this runs. The stamping write is ONE
//   commit guarded by `currentDocument.updateTime`; if anything landed since
//   the read, the write is refused and retried from a fresh read. It also
//   carries an updateMask naming only the fields it touches.
// • A WIPE GUARD STRICTER THAN THE APP'S. Before any array is written back,
//   assertStampOnly() proves element-for-element that the ONLY difference is
//   the one added key. Any length change, any reorder, any other field
//   difference aborts the run.
// • MID-RUN WRITES ARE DETECTED. The journal stores the legacy document's
//   updateTime at copy time. The tombstone stage re-reads it; if the app
//   refreshed that share in between, the newer content is re-copied to the new
//   id BEFORE the old one is retired, so no customer-visible update is lost.
// • ROLLBACK. `--stage=rollback --only=<id>` copies the live content back from
//   the new id onto the old one and clears the retirement. One id at a time,
//   on purpose.
//
// ─── ORDER OF OPERATIONS (see docs / ownerAction) ──────────────────────────
//     --stage=plan                 read-only survey, no writes at all
//     --stage=mint                 dry run
//     --stage=mint --commit        writes new docs + one stamp commit
//     --stage=verify               proves every stamp and every new doc landed
//     --stage=tombstone            dry run
//     --stage=tombstone --commit   retires the old ids
//     --stage=verify               proves no derivable id still holds PII
//     ...180 days later...
//     --stage=sweep --commit       deletes expired tombstones
//
// ─── WHAT THIS SCRIPT DELIBERATELY DOES NOT DO ─────────────────────────────
// It never deletes a live share. It never edits money. It never touches a
// record that already carries an unguessable token. It never runs a stage out
// of order — tombstone refuses any id whose journal is not at `minted`.
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { webcrypto } from 'node:crypto';
import { pathToFileURL } from 'node:url';

// ─── Constants ─────────────────────────────────────────────────────────────

export const PROJECT_ID = 'cwc-pro-34d0f';
export const SHARES = 'publicShares';
export const JOURNAL = 'shareMigrations';

// How long a tombstone lives before --stage=sweep may delete it.
// 180 days = a full seasonal cycle plus a tax season. An invoice link gets
// re-opened months after it was sent (a customer looking up what they paid in
// April), and the rollout program's own instinct for the domain cutover is
// "keep the old origin resolving for a full seasonal cycle". Same reasoning.
// A tombstone costs a few hundred bytes; a prematurely dead link costs a phone
// call from a confused customer, so the window is deliberately generous.
export const TOMBSTONE_DAYS = 180;

// Mirrors randomShareSuffix() in v2/src/lib/store.svelte.js EXACTLY — same
// 32-symbol alphabet (0/o/1/l dropped so a token survives being read aloud or
// retyped off a screenshot), same &31 mask (uniform, no modulo bias), same
// length. 12 chars over 32 symbols = 60 bits. Kept byte-identical on purpose:
// a token minted by this script and a token minted by the app must be
// indistinguishable, or the shape of the id leaks how it was made.
export const SHARE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export const SUFFIX_LEN = 12;

// The customer-facing sentence a retired link renders.
export const MOVED_NOTICE =
  'This link has moved. Please contact us for a current copy of this document.';

// ─── Pure helpers (all unit-tested in v2/scripts/share-tokens.test.mjs) ────

/** Crypto-random suffix. `rng` is injectable so tests are deterministic. */
export function randomShareSuffix(len = SUFFIX_LEN, rng = null) {
  const bytes = new Uint8Array(len);
  if (rng) rng(bytes);
  else webcrypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += SHARE_ALPHABET[bytes[i] & 31];
  return out;
}

/**
 * Which document family a share id belongs to — or null if it is not a share
 * id shape this codebase has ever minted. Anything returning null is left
 * strictly alone: an id we cannot classify is an id we cannot reason about.
 */
export function shareKind(id) {
  if (typeof id !== 'string' || id === '') return null;
  if (/^inv_/.test(id)) return 'invoice';
  if (/^quote_/.test(id)) return 'quote';
  if (/^bundle_/.test(id)) return 'bundle';
  return null;
}

/**
 * A DERIVABLE id — the guessable shape. Exactly what the pre-2026-07-30 code
 * wrote and nothing more:  inv_0042 · quote_1013 · bundle_7
 * Note the anchors: `inv_0042_k3n8vq2p9xrt` is NOT derivable and must never be
 * matched here, or the script would tombstone the very docs it just minted.
 */
export function isDerivableShareId(id) {
  return /^inv_\d+$/.test(id) || /^quote_\d+$/.test(id) || /^bundle_\d+$/.test(id);
}

/**
 * An UNGUESSABLE id — a derivable stem plus a suffix drawn from the share
 * alphabet. This is the test for "has this record already been migrated?", and
 * it is deliberately NOT `record.shareId != null`: the adoption bug stamped
 * `shareId: 'inv_0042'` onto records, so a present shareId proves nothing. A
 * shareId equal to a derivable id is the BUG'S OUTPUT, not a migration.
 */
export function isUnguessableShareId(id) {
  if (typeof id !== 'string') return false;
  const m = id.match(/^(?:inv|quote|bundle)_\d+_([a-z2-9]+)$/);
  if (!m) return false;
  if (m[1].length < 10) return false;
  return [...m[1]].every((ch) => SHARE_ALPHABET.includes(ch));
}

/** The derivable stem of any share id. `inv_0042_abc…` → `inv_0042`. */
export function derivableStem(id) {
  const m = String(id || '').match(/^((?:inv|quote|bundle)_\d+)/);
  return m ? m[1] : null;
}

/** The document number / client id baked into a derivable id. */
export function numFromShareId(id) {
  const m = String(id || '').match(/^(?:inv|quote|bundle)_0*(\d+)/);
  return m ? Number(m[1]) : null;
}

/** Retirement marker, read off RAW Firestore fields (not decoded JS). */
export function isRetiredFields(fields) {
  if (!fields || typeof fields !== 'object') return false;
  if (fields.retired && fields.retired.booleanValue === true) return true;
  if (fields.kind && fields.kind.stringValue === 'retired') return true;
  return false;
}

/**
 * The tombstone document, in raw Firestore Value form.
 *
 * WHAT IS IN IT: the retirement marks, when it happened, when it expires, and
 * a customer-readable notice. That is all.
 *
 * WHAT IS DELIBERATELY *NOT* IN IT — read this before "improving" it:
 *   • NO customer data. Not the name, not a masked name, not the invoice
 *     total. The entire point is that walking this id space returns nothing.
 *   • NO forwarding pointer to the new share id. Putting `movedTo` on a
 *     world-readable document at a guessable id would hand every walker the
 *     unguessable token for free and undo the whole migration in one field.
 *     The old→new mapping lives in `shareMigrations/`, which no client can
 *     read. Support looks it up there.
 *
 * THE `lines` FIELD IS A COMPATIBILITY SHIM, not data. PublicApp.svelte's
 * recognisableShape() (v2/src/PublicApp.svelte:101) hands any doc with no
 * items, no lines and no positive money to /legacy/, whose renderer would then
 * paint a $0 invoice portal with no name. One zero-value line carrying the
 * notice text keeps the customer on the branded v2 page instead. When the
 * renderer branch lands (it keys off `retired === true` and shows a proper
 * "this link has moved" screen), this line becomes inert — it is never read.
 */
export function buildTombstoneFields({ legacyId, kind, retiredAtIso, expiresAtIso }) {
  const fields = {
    kind:      { stringValue: 'retired' },
    retired:   { booleanValue: true },
    retiredAt: { timestampValue: retiredAtIso },
    expiresAt: { timestampValue: expiresAtIso },
    notice:    { stringValue: MOVED_NOTICE },
    // The document number stays: it is not PII (it is printed on the paper the
    // customer is holding) and it is the one fact that makes the support call
    // short — "I'm looking at invoice 42" resolves in one lookup.
    ref:       { stringValue: String(legacyId) },
    updatedAt: { stringValue: retiredAtIso }
  };
  if (kind === 'bundle') {
    // BundlePublic renders its own "Nothing to show yet · get in touch" state
    // for an empty quotes array, so a bundle tombstone needs no shim line.
    fields.quotes = { arrayValue: { values: [] } };
    fields.combined = { mapValue: { fields: { count: { integerValue: '0' } } } };
  } else {
    fields.lines = {
      arrayValue: {
        values: [{
          mapValue: {
            fields: {
              qty:   { integerValue: '1' },
              desc:  { stringValue: MOVED_NOTICE },
              price: { doubleValue: 0 }
            }
          }
        }]
      }
    };
    fields.service = { stringValue: 'This link has moved' };
    fields.notes = { stringValue: MOVED_NOTICE };
  }
  return fields;
}

/**
 * updateMask for a tombstone write.
 *
 * Firestore REST semantics: a field named in the mask but absent from the body
 * is DELETED. So the mask is the union of (every field the old document has)
 * and (every field the tombstone has) — that makes the write a proven, total
 * replacement, and every PII field is removed by name rather than by relying
 * on the undocumented behaviour of a mask-less PATCH. On a security scrub that
 * distinction is the whole ballgame.
 */
export function tombstoneUpdateMask(existingFields, tombstoneFields) {
  const names = new Set([
    ...Object.keys(existingFields || {}),
    ...Object.keys(tombstoneFields || {})
  ]);
  return [...names].sort().map(quoteFieldPath);
}

/** Firestore field paths must be backtick-quoted unless they are plain idents. */
export function quoteFieldPath(name) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
    ? name
    : '`' + String(name).replace(/[\\`]/g, (c) => '\\' + c) + '`';
}

/**
 * Stamp `key: value` onto the element of a RAW arrayValue whose `matchKey`
 * decodes to `matchValue`. Returns { arrayValue, index } or { index: -1 }.
 * Everything else in the array is passed through by reference — untouched raw
 * Value objects — so nothing can drift.
 */
export function stampRawArrayElement(rawArray, matchKey, matchValue, key, value) {
  const values = (rawArray && rawArray.arrayValue && rawArray.arrayValue.values) || [];
  let index = -1;
  const out = values.map((el, i) => {
    if (index !== -1) return el;
    const f = el && el.mapValue && el.mapValue.fields;
    if (!f) return el;
    if (rawScalarEquals(f[matchKey], matchValue)) {
      index = i;
      return { mapValue: { fields: { ...f, [key]: { stringValue: String(value) } } } };
    }
    return el;
  });
  if (index === -1) return { arrayValue: rawArray, index: -1 };
  return { arrayValue: { arrayValue: { values: out } }, index };
}

/** Numeric-or-string equality against a raw Firestore Value. */
export function rawScalarEquals(v, target) {
  if (!v || typeof v !== 'object') return false;
  if ('integerValue' in v) return Number(v.integerValue) === Number(target);
  if ('doubleValue' in v) return Number(v.doubleValue) === Number(target);
  if ('stringValue' in v) {
    if (v.stringValue === String(target)) return true;
    const n = Number(v.stringValue);
    return Number.isFinite(n) && n === Number(target);
  }
  return false;
}

/**
 * THE WIPE GUARD — stricter than the app's, on purpose.
 *
 * The app's assertNoArrayLoss tolerates small shrinks because a UI delete is
 * legitimate. This script only ever ADDS ONE KEY to some elements, so ANY
 * other difference is provably a bug in this file, and a bug in this file
 * lands on the document the whole business runs on. Refuse the write.
 *
 * Throws with the first offending index. Returns the number of stamped
 * elements on success.
 */
export function assertStampOnly(beforeRaw, afterRaw, key) {
  const a = (beforeRaw && beforeRaw.arrayValue && beforeRaw.arrayValue.values) || [];
  const b = (afterRaw && afterRaw.arrayValue && afterRaw.arrayValue.values) || [];
  if (a.length !== b.length) {
    throw new Error(`wipe-guard: array length changed ${a.length} → ${b.length} — refusing the write`);
  }
  let stamped = 0;
  for (let i = 0; i < a.length; i++) {
    const fa = (a[i] && a[i].mapValue && a[i].mapValue.fields) || null;
    const fb = (b[i] && b[i].mapValue && b[i].mapValue.fields) || null;
    if (fa === null || fb === null) {
      if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) {
        throw new Error(`wipe-guard: non-map element ${i} changed — refusing the write`);
      }
      continue;
    }
    const ka = Object.keys(fa).sort();
    const kb = Object.keys(fb).sort();
    const added = kb.filter((k) => !ka.includes(k));
    const removed = ka.filter((k) => !kb.includes(k));
    if (removed.length) {
      throw new Error(`wipe-guard: element ${i} lost field(s) ${removed.join(',')} — refusing the write`);
    }
    if (added.length > 1 || (added.length === 1 && added[0] !== key)) {
      throw new Error(`wipe-guard: element ${i} gained unexpected field(s) ${added.join(',')} — refusing the write`);
    }
    for (const k of ka) {
      if (JSON.stringify(fa[k]) !== JSON.stringify(fb[k])) {
        // The one legal in-place change: re-stamping a shareId that the
        // adoption bug had set to the derivable id.
        if (k === key) { stamped++; continue; }
        throw new Error(`wipe-guard: element ${i} field '${k}' changed — refusing the write`);
      }
    }
    if (added.length === 1) stamped++;
  }
  return stamped;
}

/**
 * Decide what to do with one derivable share id.
 *
 * `record` is the matching invoice / quote / client (raw fields) or null.
 * `journalStage` is the journal's recorded stage, or null.
 *
 * Actions:
 *   already-retired  the old doc already carries the tombstone marks
 *   resume           the journal has this id part-done — pick up where it left off
 *   migrate          copy → stamp → (later) tombstone
 *   tombstone-only   the record already carries an unguessable token; the old
 *                    derivable doc is a leftover and only needs retiring
 *   orphan           no record matches this id. Its content is still live PII,
 *                    but nothing points at it and no stamp is possible. NOT
 *                    touched unless --include-orphans, because "I do not
 *                    understand this document" is not a reason to break it.
 *   skip             not a share id shape we mint
 */
export function classify({ shareId, existingFields, record, journalStage }) {
  const kind = shareKind(shareId);
  if (!kind) return { action: 'skip', reason: 'unrecognised id shape' };
  if (!isDerivableShareId(shareId)) return { action: 'skip', reason: 'already unguessable' };
  if (isRetiredFields(existingFields)) return { action: 'already-retired', kind };
  if (journalStage && journalStage !== 'rolledback') return { action: 'resume', kind, journalStage };
  if (!record) return { action: 'orphan', kind, reason: 'no matching record in cwc/data or cwc/quotes' };
  const stamped = record.stampedShareId;
  if (isUnguessableShareId(stamped)) {
    return { action: 'tombstone-only', kind, newId: stamped, reason: 'record already carries an unguessable token' };
  }
  return { action: 'migrate', kind };
}

// ─── Firestore REST transport ──────────────────────────────────────────────
// Injectable so the smoke tests can drive every branch with a stub and no
// network. Raw Value JSON in, raw Value JSON out — nothing is decoded.

export function createRestClient({ projectId = PROJECT_ID, accessToken, fetchImpl = globalThis.fetch }) {
  const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  const headers = { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' };

  async function call(method, url, body) {
    const res = await fetchImpl(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* keep raw */ }
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Firestore returned ${res.status}. The access token is expired or lacks scope.\n` +
        `Run \`firebase login --reauth\` (or export GOOGLE_OAUTH_ACCESS_TOKEN=…) and try again.\n${text.slice(0, 300)}`
      );
    }
    return { status: res.status, json, raw: text };
  }

  return {
    async getDoc(collection, id) {
      const r = await call('GET', `${base}/${collection}/${encodeURIComponent(id)}`);
      if (r.status === 404) return null;
      if (r.status !== 200) throw new Error(`getDoc ${collection}/${id} → ${r.status} ${r.raw.slice(0, 200)}`);
      return { fields: r.json.fields || {}, updateTime: r.json.updateTime };
    },

    /** Every document id in a collection. Paginates to exhaustion — a partial
     *  listing would silently leave live PII behind, which is the one failure
     *  this script exists to prevent. */
    async listIds(collection, { mask = true } = {}) {
      const ids = [];
      let pageToken = '';
      for (let page = 0; page < 500; page++) {
        const q = new URLSearchParams({ pageSize: '300' });
        if (mask) q.set('mask.fieldPaths', '__name__');
        if (pageToken) q.set('pageToken', pageToken);
        const r = await call('GET', `${base}/${collection}?${q}`);
        if (r.status !== 200) throw new Error(`listIds ${collection} → ${r.status} ${r.raw.slice(0, 200)}`);
        for (const d of (r.json.documents || [])) ids.push(d.name.split('/').pop());
        pageToken = r.json.nextPageToken || '';
        if (!pageToken) return ids;
      }
      throw new Error(`listIds ${collection}: pagination did not terminate — refusing to proceed on a partial listing`);
    },

    /** Create-or-replace with an explicit mask. `precondition` may carry
     *  { exists } or { updateTime }. */
    async patchDoc(collection, id, fields, { updateMask = null, precondition = null } = {}) {
      const q = new URLSearchParams();
      if (updateMask) for (const p of updateMask) q.append('updateMask.fieldPaths', p);
      if (precondition && precondition.exists !== undefined) q.set('currentDocument.exists', String(precondition.exists));
      if (precondition && precondition.updateTime) q.set('currentDocument.updateTime', precondition.updateTime);
      const r = await call('PATCH', `${base}/${collection}/${encodeURIComponent(id)}?${q}`, { fields });
      if (r.status !== 200) throw new Error(`patchDoc ${collection}/${id} → ${r.status} ${r.raw.slice(0, 300)}`);
      return { updateTime: r.json.updateTime };
    },

    async deleteDoc(collection, id, { precondition = null } = {}) {
      const q = new URLSearchParams();
      if (precondition && precondition.updateTime) q.set('currentDocument.updateTime', precondition.updateTime);
      const r = await call('DELETE', `${base}/${collection}/${encodeURIComponent(id)}?${q}`);
      if (r.status !== 200) throw new Error(`deleteDoc ${collection}/${id} → ${r.status} ${r.raw.slice(0, 200)}`);
      return true;
    },

    /**
     * One atomic commit with a precondition. This is how the fat doc is
     * written: if ANYTHING landed on cwc/data since we read it, the whole
     * commit is refused (400/409) and the caller re-reads. A cleaner marking a
     * job done mid-run costs one retry, never a lost write.
     */
    async commitUpdate({ collection, id, fields, updateMask, updateTime }) {
      const r = await call('POST', `${base}:commit`, {
        writes: [{
          update: { name: `projects/${projectId}/databases/(default)/documents/${collection}/${id}`, fields },
          updateMask: { fieldPaths: updateMask },
          currentDocument: { updateTime }
        }]
      });
      if (r.status === 200) return { ok: true, json: r.json };
      // FAILED_PRECONDITION / ABORTED — someone else wrote first.
      const stale = r.status === 400 || r.status === 409 ||
        /FAILED_PRECONDITION|ABORTED|does not match/i.test(r.raw);
      if (stale) return { ok: false, stale: true, raw: r.raw };
      throw new Error(`commitUpdate ${collection}/${id} → ${r.status} ${r.raw.slice(0, 300)}`);
    }
  };
}

// ─── Journal ───────────────────────────────────────────────────────────────
// shareMigrations/{legacyId}. Written BEFORE the first side effect for an id,
// so a crash always leaves a resumable state rather than an orphaned random id.

export function journalFields(entry) {
  const f = {};
  const s = (k, v) => { if (v !== undefined && v !== null) f[k] = { stringValue: String(v) }; };
  s('legacyId', entry.legacyId);
  s('newId', entry.newId);
  s('kind', entry.kind);
  s('recordType', entry.recordType);
  s('stage', entry.stage);
  s('claimedAt', entry.claimedAt);
  s('mintedAt', entry.mintedAt);
  s('retiredAt', entry.retiredAt);
  s('expiresAt', entry.expiresAt);
  s('sourceUpdateTime', entry.sourceUpdateTime);
  if (entry.recordKey !== undefined && entry.recordKey !== null) {
    f.recordKey = { integerValue: String(entry.recordKey) };
  }
  return f;
}

export function journalFromFields(fields) {
  if (!fields) return null;
  const g = (k) => (fields[k] && fields[k].stringValue) || null;
  return {
    legacyId: g('legacyId'),
    newId: g('newId'),
    kind: g('kind'),
    recordType: g('recordType'),
    stage: g('stage'),
    claimedAt: g('claimedAt'),
    mintedAt: g('mintedAt'),
    retiredAt: g('retiredAt'),
    expiresAt: g('expiresAt'),
    sourceUpdateTime: g('sourceUpdateTime'),
    recordKey: fields.recordKey ? Number(fields.recordKey.integerValue) : null
  };
}

// ─── Record index — which invoice / quote / client owns a derivable id ──────

/**
 * Build a lookup from derivable share id → { recordType, recordKey,
 * stampedShareId }. Reads RAW arrays; never decodes money.
 *
 * Matching mirrors the app exactly:
 *   invoices → Number(num ?? id)         (mintInvoiceShare)
 *   quotes   → Number(num ?? id)         (mintQuoteShare)
 *   clients  → Number(id)                (mintBundleShare)
 */
export function indexRecords({ dataFields, quotesFields }) {
  const idx = new Map();
  const add = (stem, recordType, recordKey, stampedShareId) => {
    if (idx.has(stem)) return;                    // first match wins, never twice
    idx.set(stem, { recordType, recordKey, stampedShareId });
  };
  const arr = (f, k) => (f && f[k] && f[k].arrayValue && f[k].arrayValue.values) || [];
  const num = (f, k) => {
    const v = f && f[k];
    if (!v) return null;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('stringValue' in v) { const n = Number(v.stringValue); return Number.isFinite(n) ? n : null; }
    return null;
  };
  const str = (f, k) => (f && f[k] && f[k].stringValue) || null;

  for (const el of arr(dataFields, 'invoices')) {
    const f = el && el.mapValue && el.mapValue.fields;
    if (!f) continue;
    const n = num(f, 'num') ?? num(f, 'id');
    if (n == null) continue;
    add('inv_' + String(n).padStart(4, '0'), 'invoice', n, str(f, 'shareId'));
  }
  for (const el of arr(quotesFields, 'quotes')) {
    const f = el && el.mapValue && el.mapValue.fields;
    if (!f) continue;
    const n = num(f, 'num') ?? num(f, 'id');
    if (n == null) continue;
    add('quote_' + String(n).padStart(4, '0'), 'quote', n, str(f, 'shareId'));
  }
  for (const el of arr(dataFields, 'clients')) {
    const f = el && el.mapValue && el.mapValue.fields;
    if (!f) continue;
    const n = num(f, 'id');
    if (n == null) continue;
    add('bundle_' + n, 'client', n, str(f, 'bundleShareId'));
  }
  return idx;
}

/**
 * The pad4 wrinkle. The app writes `inv_` + String(num).padStart(4,'0'), so
 * invoice 42 is `inv_0042`. But a five-digit number pads to itself, and the
 * 2018 legacy app wrote some ids unpadded. Resolve a live share id to a record
 * by NUMBER, not by string, so `inv_42` and `inv_0042` both find invoice 42.
 */
export function lookupRecord(idx, shareId) {
  const kind = shareKind(shareId);
  const n = numFromShareId(shareId);
  if (kind == null || n == null) return null;
  const canonical =
    kind === 'invoice' ? 'inv_' + String(n).padStart(4, '0') :
    kind === 'quote'   ? 'quote_' + String(n).padStart(4, '0') :
                         'bundle_' + n;
  return idx.get(canonical) || null;
}

// ─── Stages ────────────────────────────────────────────────────────────────

const nowIso = () => new Date().toISOString();
const plusDaysIso = (days, from = Date.now()) => new Date(from + days * 86400000).toISOString();

/**
 * Read everything the run needs, once. Returns raw fields + updateTimes so the
 * stamping commit can carry a precondition.
 */
export async function loadWorld(client, opts = {}) {
  const [data, quotes, shareIds, journalIds] = await Promise.all([
    client.getDoc('cwc', 'data'),
    client.getDoc('cwc', 'quotes'),
    client.listIds(SHARES),
    client.listIds(JOURNAL).catch(() => [])
  ]);
  if (!data) throw new Error('cwc/data not found — refusing to run');
  const journal = new Map();
  for (const id of journalIds) {
    const d = await client.getDoc(JOURNAL, id);
    if (d) journal.set(id, journalFromFields(d.fields));
  }
  // Read the derivable docs' own fields so classify() can see an existing
  // tombstone. Populated HERE rather than at the call site: a caller that
  // forgot would re-migrate ids that are already retired, and the whole point
  // of this script is that running it twice is a no-op.
  const retiredMarks = new Map();
  for (const id of shareIds) {
    if (!isDerivableShareId(id)) continue;
    if (opts.only && id !== opts.only && derivableStem(id) !== opts.only) continue;
    const d = await client.getDoc(SHARES, id);
    if (d) retiredMarks.set(id, d.fields);
  }
  return {
    data,
    quotes: quotes || { fields: {}, updateTime: null },
    shareIds,
    journal,
    retiredMarks,
    index: indexRecords({ dataFields: data.fields, quotesFields: (quotes || {}).fields })
  };
}

/** The full plan. Read-only; every stage starts here so dry runs and commits
 *  see byte-identical decisions. */
export function buildPlan(world, opts = {}) {
  const rows = [];
  const ids = world.shareIds
    .filter((id) => (opts.only ? id === opts.only || derivableStem(id) === opts.only : true))
    .sort();
  for (const shareId of ids) {
    if (!isDerivableShareId(shareId)) {
      rows.push({ shareId, action: 'skip', reason: shareKind(shareId) ? 'already unguessable' : 'unrecognised id shape' });
      continue;
    }
    const j = world.journal.get(shareId) || null;
    const record = lookupRecord(world.index, shareId);
    const c = classify({
      shareId,
      existingFields: world.retiredMarks ? world.retiredMarks.get(shareId) : null,
      record,
      journalStage: j ? j.stage : null
    });
    rows.push({ shareId, record, journal: j, ...c });
  }
  return rows;
}

/** Human-readable summary of a plan. */
export function summarise(rows) {
  const counts = {};
  for (const r of rows) counts[r.action] = (counts[r.action] || 0) + 1;
  return counts;
}

// ─── main() ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const o = { stage: 'plan', commit: false, only: null, limit: Infinity, includeOrphans: false, yes: false };
  for (const a of argv) {
    if (a === '--commit') o.commit = true;
    else if (a === '--include-orphans') o.includeOrphans = true;
    else if (a.startsWith('--stage=')) o.stage = a.slice(8);
    else if (a.startsWith('--only=')) o.only = a.slice(7);
    else if (a.startsWith('--limit=')) o.limit = Number(a.slice(8));
    else if (a.startsWith('--token=')) o.token = a.slice(8);
  }
  return o;
}

function readAccessToken(opts) {
  if (opts.token) return opts.token;
  if (process.env.GOOGLE_OAUTH_ACCESS_TOKEN) return process.env.GOOGLE_OAUTH_ACCESS_TOKEN;
  const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
  const p = path.join(home, '.config', 'configstore', 'firebase-tools.json');
  if (!fs.existsSync(p)) {
    throw new Error(`No credentials. Expected ${p} (run \`firebase login\`) or --token=… / GOOGLE_OAUTH_ACCESS_TOKEN.`);
  }
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
  const t = cfg && cfg.tokens && cfg.tokens.access_token;
  if (!t) throw new Error('firebase-tools.json has no tokens.access_token — run `firebase login --reauth`.');
  return t;
}

const log = (...a) => console.log(...a);

export async function stageMint(client, world, rows, opts) {
  let claimed = 0, copied = 0, skipped = 0;
  const stamps = [];   // { recordType, recordKey, key, value }

  for (const r of rows) {
    if (claimed >= opts.limit) break;
    if (r.action === 'skip' || r.action === 'already-retired') { skipped++; continue; }
    if (r.action === 'orphan') { skipped++; continue; }
    if (r.action === 'tombstone-only') { skipped++; continue; }
    // A journal past the mint stage is done. Re-minting would copy a tombstone
    // over a live share doc, which is the worst thing this script could do.
    if (r.journal && ['retired', 'swept'].includes(r.journal.stage)) {
      log(`  ~ ${r.shareId} journal stage '${r.journal.stage}' — already finished, skipping`);
      skipped++; continue;
    }

    // The record must still exist. A resumed run whose invoice was deleted in
    // between has nothing to stamp; leave the old doc alone and report it.
    const rec = r.record;
    if (!rec) {
      log(`  ! ${r.shareId}: record no longer exists — nothing to stamp. Left untouched (see --stage=verify).`);
      skipped++; continue;
    }

    // Resume: reuse the id the journal already claimed. NEVER mint a second.
    let newId = r.journal && r.journal.newId;
    if (!newId) newId = r.shareId + '_' + randomShareSuffix();

    const src = await client.getDoc(SHARES, r.shareId);
    if (!src) { log(`  ~ ${r.shareId} vanished between listing and read — skipping`); skipped++; continue; }
    if (isRetiredFields(src.fields)) { log(`  ~ ${r.shareId} already retired — skipping`); skipped++; continue; }

    const key = rec.recordType === 'client' ? 'bundleShareId' : 'shareId';

    log(`  ${opts.commit ? '→' : 'would'} mint ${r.shareId} → ${newId}  (${rec.recordType} #${rec.recordKey})`);

    if (opts.commit) {
      // 1. Journal the claim FIRST. A crash after this leaves a resumable id.
      await client.patchDoc(JOURNAL, r.shareId, journalFields({
        legacyId: r.shareId, newId, kind: r.kind, recordType: rec.recordType,
        recordKey: rec.recordKey, stage: 'claimed', claimedAt: nowIso(),
        sourceUpdateTime: src.updateTime
      }));
      // 2. Copy the document VERBATIM. Raw Value JSON, nothing recomputed.
      //    exists=false is NOT set: a resumed run must be able to re-copy.
      await client.patchDoc(SHARES, newId, src.fields);
      copied++;
      // 3. Journal the mint. The stamp lands in one batched commit below.
      await client.patchDoc(JOURNAL, r.shareId, journalFields({
        legacyId: r.shareId, newId, kind: r.kind, recordType: rec.recordType,
        recordKey: rec.recordKey, stage: 'minted', claimedAt: nowIso(), mintedAt: nowIso(),
        sourceUpdateTime: src.updateTime
      }));
    }
    stamps.push({ recordType: rec.recordType, recordKey: rec.recordKey, key, value: newId });
    claimed++;
  }

  log(`\n  ${opts.commit ? 'minted' : 'would mint'} ${claimed}, copied ${copied}, skipped ${skipped}`);
  if (!stamps.length) return;

  // ── ONE write to cwc/data and ONE to cwc/quotes ──────────────────────────
  // 109 read-modify-writes on a 150 KB document is a contention storm and a
  // quota event (the rollout program says so about the CSV importer, and it
  // is the same document). Batch every stamp into a single guarded commit.
  await applyStamps(client, stamps, opts);
}

/** Apply every stamp in one precondition-guarded commit per document. */
export async function applyStamps(client, stamps, opts = {}) {
  const byDoc = {
    data: stamps.filter((s) => s.recordType !== 'quote'),
    quotes: stamps.filter((s) => s.recordType === 'quote')
  };

  for (const [docId, list] of Object.entries(byDoc)) {
    if (!list.length) continue;
    for (let attempt = 0; attempt < 5; attempt++) {
      const snap = await client.getDoc('cwc', docId);
      if (!snap) throw new Error(`cwc/${docId} missing — refusing to stamp`);
      const touched = new Set();
      let fields = snap.fields;
      let applied = 0;

      for (const s of list) {
        const arrKey = s.recordType === 'invoice' ? 'invoices'
                     : s.recordType === 'client'  ? 'clients'
                     : 'quotes';
        const before = fields[arrKey];
        const matchKey = s.recordType === 'client' ? 'id' : 'num';
        let res = stampRawArrayElement(before, matchKey, s.recordKey, s.key, s.value);
        if (res.index === -1 && s.recordType !== 'client') {
          res = stampRawArrayElement(before, 'id', s.recordKey, s.key, s.value);
        }
        if (res.index === -1) {
          log(`  ! ${arrKey} #${s.recordKey} not found on re-read — skipping this stamp`);
          continue;
        }
        assertStampOnly(before, res.arrayValue, s.key);
        fields = { ...fields, [arrKey]: res.arrayValue };
        touched.add(arrKey);
        applied++;
      }

      if (!applied) break;
      const mask = [...touched].map(quoteFieldPath);
      log(`  ${opts.commit ? '→' : 'would'} stamp ${applied} record(s) on cwc/${docId} [${[...touched].join(', ')}]`);
      if (!opts.commit) break;

      const out = await client.commitUpdate({
        collection: 'cwc', id: docId,
        fields: Object.fromEntries([...touched].map((k) => [k, fields[k]])),
        updateMask: mask,
        updateTime: snap.updateTime
      });
      if (out.ok) { log(`  ✓ cwc/${docId} stamped`); break; }
      log(`  … cwc/${docId} changed under us (attempt ${attempt + 1}/5) — re-reading and retrying`);
      if (attempt === 4) throw new Error(`cwc/${docId}: 5 precondition failures — the app is writing hard right now. Re-run when it is quiet.`);
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
}

export async function stageTombstone(client, world, rows, opts) {
  let retired = 0, blocked = 0;
  for (const r of rows) {
    if (retired >= opts.limit) break;
    if (r.action === 'skip' || r.action === 'already-retired') continue;
    if (r.action === 'orphan' && !opts.includeOrphans) {
      log(`  ! ${r.shareId} is an ORPHAN (no matching record). Still holds live customer data.`);
      log(`      Re-run with --include-orphans once you have decided it can be retired.`);
      blocked++;
      continue;
    }

    const j = r.journal;
    const isOrphan = r.action === 'orphan';
    const newId = (j && j.newId) || (r.action === 'tombstone-only' ? r.newId : null);
    // An orphan has no record and therefore no replacement to point at — that
    // is what makes it an orphan. Every other row must have one.
    if (!newId && !isOrphan) { log(`  ! ${r.shareId}: no new id recorded — run --stage=mint first. Skipping.`); blocked++; continue; }
    if (j && j.stage === 'claimed') { log(`  ! ${r.shareId}: journal says 'claimed', not 'minted' — re-run --stage=mint. Skipping.`); blocked++; continue; }

    // PROOF, not assumption: the replacement must exist and must not itself be
    // a tombstone before we retire the id a customer may be holding.
    if (!isOrphan) {
      const dest = await client.getDoc(SHARES, newId);
      if (!dest || isRetiredFields(dest.fields)) {
        log(`  ! ${r.shareId}: replacement ${newId} missing or retired — refusing to tombstone.`);
        blocked++; continue;
      }
      const rec = lookupRecord(world.index, r.shareId);
      if (!rec || rec.stampedShareId !== newId) {
        log(`  ! ${r.shareId}: record does not carry the stamp yet (has ${rec ? rec.stampedShareId : 'no record'}) — refusing.`);
        blocked++; continue;
      }
    }

    const src = await client.getDoc(SHARES, r.shareId);
    if (!src) { log(`  ~ ${r.shareId} already gone`); continue; }
    if (isRetiredFields(src.fields)) { log(`  ~ ${r.shareId} already retired`); continue; }

    // MID-RUN WRITE DETECTION. If the app refreshed this share between the
    // mint stage and now, our copy is stale and retiring the old id would
    // throw away a customer-visible update (a payment, a price change).
    // Re-copy the newer content to the new id first, then retire.
    if (!isOrphan && j && j.sourceUpdateTime && src.updateTime !== j.sourceUpdateTime) {
      log(`  ↻ ${r.shareId} changed since mint — re-copying to ${newId} before retiring`);
      if (opts.commit) {
        await client.patchDoc(SHARES, newId, src.fields);
        await client.patchDoc(JOURNAL, r.shareId, journalFields({ ...j, sourceUpdateTime: src.updateTime }));
      }
    }

    const retiredAt = nowIso();
    const expiresAt = plusDaysIso(TOMBSTONE_DAYS);
    const tomb = buildTombstoneFields({ legacyId: r.shareId, kind: r.kind, retiredAtIso: retiredAt, expiresAtIso: expiresAt });
    const mask = tombstoneUpdateMask(src.fields, tomb);

    log(`  ${opts.commit ? '→' : 'would'} retire ${r.shareId}  (scrubbing ${Object.keys(src.fields).length} fields, expires ${expiresAt.slice(0, 10)})`);
    if (opts.commit) {
      // updateTime precondition: if the app wrote in the last few ms, refuse
      // rather than race.
      await client.patchDoc(SHARES, r.shareId, tomb, { updateMask: mask, precondition: { updateTime: src.updateTime } });
      if (j) {
        await client.patchDoc(JOURNAL, r.shareId, journalFields({ ...j, stage: 'retired', retiredAt, expiresAt }));
      }
    }
    retired++;
  }
  log(`\n  ${opts.commit ? 'retired' : 'would retire'} ${retired}, blocked ${blocked}`);
  if (blocked) log('  Blocked rows are SAFE — they were left exactly as they were. Resolve each and re-run.');
}

export async function stageSweep(client, world, opts) {
  const now = Date.now();
  let swept = 0, held = 0;
  for (const id of world.shareIds) {
    const d = await client.getDoc(SHARES, id);
    if (!d || !isRetiredFields(d.fields)) continue;
    const exp = d.fields.expiresAt && d.fields.expiresAt.timestampValue;
    if (!exp || Date.parse(exp) > now) { held++; continue; }
    log(`  ${opts.commit ? '→' : 'would'} delete expired tombstone ${id} (expired ${String(exp).slice(0, 10)})`);
    if (opts.commit) {
      await client.deleteDoc(SHARES, id, { precondition: { updateTime: d.updateTime } });
      const j = world.journal.get(id);
      if (j) await client.patchDoc(JOURNAL, id, journalFields({ ...j, stage: 'swept' }));
    }
    swept++;
  }
  log(`\n  ${opts.commit ? 'swept' : 'would sweep'} ${swept}, still inside the ${TOMBSTONE_DAYS}-day window ${held}`);
  log('  A swept id renders the SAME customer screen as a tombstone ("this link is no longer active,');
  log('  get in touch"), so this is invisible to anyone still holding an old link.');
}

export async function stageVerify(client, world) {
  let leaks = 0, migrated = 0, orphans = 0;
  const PII = ['clientName', 'clientPhone', 'clientEmail', 'clientAddress',
               'billToName', 'billToPhone', 'billToEmail', 'billToAddress'];
  for (const id of world.shareIds.sort()) {
    if (!isDerivableShareId(id)) continue;
    const d = await client.getDoc(SHARES, id);
    if (!d) continue;
    if (isRetiredFields(d.fields)) { migrated++; continue; }
    const found = PII.filter((k) => d.fields[k] && String(d.fields[k].stringValue || '').trim() !== '');
    const hasQuotes = d.fields.quotes && (d.fields.quotes.arrayValue.values || []).length > 0;
    if (found.length || hasQuotes) {
      const rec = lookupRecord(world.index, id);
      log(`  LEAK  ${id.padEnd(22)} ${found.join(', ')}${hasQuotes ? ' +quotes[]' : ''}${rec ? '' : '  (ORPHAN — no record)'}`);
      if (!rec) orphans++;
      leaks++;
    }
  }
  log(`\n  derivable ids still holding customer data: ${leaks}  (of which orphans: ${orphans})`);
  log(`  derivable ids retired: ${migrated}`);
  // Stamp coverage
  let unstamped = 0;
  for (const [stem, rec] of world.index) {
    if (!world.shareIds.includes(stem)) continue;
    if (!isUnguessableShareId(rec.stampedShareId)) {
      unstamped++;
      if (unstamped <= 20) log(`  UNSTAMPED  ${rec.recordType} #${rec.recordKey}  shareId=${rec.stampedShareId || '(none)'}`);
    }
  }
  log(`  records with a shared doc but no unguessable stamp: ${unstamped}`);
  return leaks === 0 && unstamped === 0;
}

export async function stageRollback(client, world, opts) {
  if (!opts.only) throw new Error('--stage=rollback requires --only=<legacyId>. One id at a time, on purpose.');
  const id = opts.only;
  const j = world.journal.get(id);
  if (!j || !j.newId) throw new Error(`no journal entry for ${id} — nothing to roll back`);
  const dest = await client.getDoc(SHARES, j.newId);
  if (!dest) throw new Error(`${j.newId} does not exist — cannot restore ${id} from it`);
  const cur = await client.getDoc(SHARES, id);
  const mask = tombstoneUpdateMask(cur ? cur.fields : {}, dest.fields);
  log(`  ${opts.commit ? '→' : 'would'} restore ${id} from ${j.newId} (${Object.keys(dest.fields).length} fields)`);
  log('  NOTE: this republishes customer data at a GUESSABLE id. Use it to unbreak a link, then re-run mint/tombstone.');
  if (opts.commit) {
    await client.patchDoc(SHARES, id, dest.fields, { updateMask: mask });
    await client.patchDoc(JOURNAL, id, journalFields({ ...j, stage: 'rolledback' }));
    log('  ✓ restored');
  }
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const client = createRestClient({ accessToken: readAccessToken(opts) });

  log('');
  log('  ══ backfill-share-tokens ══════════════════════════════════════════');
  log(`  project ${PROJECT_ID} · stage ${opts.stage} · ${opts.commit ? 'COMMIT (writes are real)' : 'DRY RUN (no writes)'}`);
  if (opts.only) log(`  only ${opts.only}`);
  if (opts.limit !== Infinity) log(`  limit ${opts.limit}`);
  log('');

  const world = await loadWorld(client, opts);
  log(`  publicShares: ${world.shareIds.length} · derivable: ${world.shareIds.filter(isDerivableShareId).length} · journal: ${world.journal.size}`);

  const rows = buildPlan(world, opts);
  log('  plan: ' + JSON.stringify(summarise(rows)));
  log('');

  if (opts.stage === 'plan') {
    for (const r of rows) {
      if (r.action === 'skip') continue;
      log(`  ${r.action.padEnd(16)} ${r.shareId.padEnd(22)} ${r.reason || ''}`);
    }
    log('\n  Read-only. Nothing was written.');
    return;
  }
  if (opts.stage === 'mint')      return void await stageMint(client, world, rows, opts);
  if (opts.stage === 'tombstone') return void await stageTombstone(client, world, rows, opts);
  if (opts.stage === 'sweep')     return void await stageSweep(client, world, opts);
  if (opts.stage === 'verify') {
    // Exit non-zero when anything is still leaking, so `verify` is usable as a
    // gate in a shell chain rather than something a human has to eyeball.
    const clean = await stageVerify(client, world);
    if (!clean) { log('\n  ✗ NOT CLEAN — see the LEAK/UNSTAMPED lines above.'); process.exitCode = 2; }
    else log('\n  ✓ CLEAN — no derivable id holds customer data, every shared record carries an unguessable token.');
    return;
  }
  if (opts.stage === 'rollback')  return void await stageRollback(client, world, opts);
  throw new Error(`unknown --stage=${opts.stage} (plan | mint | tombstone | verify | sweep | rollback)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error('\n  ✗ ' + (e && e.message ? e.message : e) + '\n'); process.exit(1); });
}
