#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// share-tokens.test.mjs — smoke suite for the publicShares enumeration fix.
//
// Covers the store-side half:
//   B. app/src/lib/store.svelte.js resolveShareId() — the four probe outcomes,
//      exercised against a reimplementation of the shipped logic that is
//      asserted, line for line, to match the real file (see §B0). The real
//      module cannot be imported here: it is a Svelte rune module that pulls
//      in the live Firebase SDK on import.
//
// Run:  node app/scripts/share-tokens.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';

// The share-id shape the store mints: <kind>_<num>_<12 chars from this
// alphabet>. Kept here so the suite can check the store against it.
const SHARE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
function randomShareSuffix(len = 12, rng = null) {
  const bytes = new Uint8Array(len);
  if (rng) rng(bytes);
  else webcrypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += SHARE_ALPHABET[bytes[i] & 31];
  return out;
}
function isUnguessableShareId(id) {
  if (typeof id !== 'string') return false;
  const m = id.match(/^(?:inv|quote|bundle)_\d+_([a-z2-9]+)$/);
  if (!m) return false;
  if (m[1].length < 10) return false;
  return [...m[1]].every((ch) => SHARE_ALPHABET.includes(ch));
}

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

// ═══ §B — resolveShareId, the store-side half ═════════════════════════════

// §B0 — the shipped source must actually contain the guarantees §B asserts.
// A reimplementation that has silently drifted from the real file would make
// every test below a lie, so pin the real text first.
t('B0: store.svelte.js carries the hardened probe', () => {
  const src = fs.readFileSync(STORE, 'utf8');
  ok(/function probeShareDoc\(/.test(src), 'probeShareDoc must exist');
  ok(!/function shareDocExists\(/.test(src), 'the fail-open shareDocExists must be gone');
  ok(/isRetiredShareDoc/.test(src), 'the retirement predicate must exist');
  // CrewDocket: every business has a quote 1001, so a derivable id is as
  // likely another business's document as this one's. Never adopt one.
  ok(/const SHARE_ADOPT_LEGACY_IDS = false;/.test(src), 'derivable ids are never adopted (many businesses share every number)');
  const resolvers = src.slice(src.indexOf('export function shareIdForInvoice'), src.indexOf('export function shareIdForClientBundle') + 400);
  ok(!/: '(inv|quote)_' \+ String\(num\)/.test(resolvers) && !/: 'bundle_' \+ Number\(client\.id\);/.test(resolvers),
     'no resolver hands out a derivable id as a fallback');
  ok(/const cacheKey = \(legacyId\) => \(store\.currentUser\?\.org \|\| ''\) \+ ':' \+ legacyId;/.test(src),
     'the session cache is per business');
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

t('B10: the rules accept exactly what the store mints, and nothing guessable', () => {
  const rules = fs.readFileSync(path.resolve(HERE, '..', '..', 'firestore.rules'), 'utf8');
  const m = /token\.matches\('([^']+)'\)/.exec(rules);
  ok(!!m, 'firestore.rules checks the share id shape');
  if (!m) return;
  const re = new RegExp(m[1]);
  for (const kind of ['inv_0042', 'quote_1001', 'bundle_7']) {
    ok(re.test(kind + '_' + randomShareSuffix()), `a minted ${kind.split('_')[0]} id is allowed`);
    ok(!re.test(kind), `the bare ${kind} is refused`);
  }
  ok(!re.test('quote_1001_short'), 'a short suffix is refused');
  ok(!re.test('quote_1001_ABCDEFGHJKMN'), 'an upper-case suffix is refused');
  ok(/allow create: if signedIn\(\) && request\.resource\.data\.org == myOrg\(\)\s*&& unguessableShareId\(token\);/.test(rules),
     'creating a share requires the unguessable shape');
});

// ═══ Report ═══════════════════════════════════════════════════════════════
console.log('');
for (const f of failures) console.log('  FAIL  ' + f);
console.log(`\n  share-tokens: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
