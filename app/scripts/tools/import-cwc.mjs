// Move a CWC Pro business into a CrewDocket business.
//
//   node app/scripts/tools/import-cwc.mjs --data cwc-data.json --quotes cwc-quotes.json \
//        --org <orgId> --project demo-crewdocket            (dry run: prints the plan)
//   … --write                                               (writes, emulator)
//   … --project crewdocket --live --write                   (writes, the real project)
//
// INPUT is two JSON files: the cwc/data and cwc/quotes documents exported
// from the CWC Pro project (Firebase console → Firestore → the document →
// export, or `gcloud firestore export`). This tool never connects to CWC Pro
// itself — the two businesses stay separate, and the export is the owner's
// own act.
//
// TARGET is an existing CrewDocket business (sign it up first — that makes
// the owner's login, business name and trade). The import refuses a business
// that already has records in it: it adds a history, it never merges two.
//
// WHAT MOVES: clients, jobs, invoices, leads, payments, quotes, campaigns,
// drafts, standing plans, crew extras and payouts (every record keeps its
// number), the price book and templates, pay rates (owner-only), the crew
// roster (by name — crew get join codes afterwards), counters.
// With --collections (export-cwc.mjs's collections.json) it also moves the
// text history: every thread, message and opt-in/opt-out record (opt-outs
// MUST follow the number — texting someone who said STOP is the one mistake
// a texting business can't make). Photos on old texts stay where they are
// (the links point at CWC Pro's storage, which stays up).
// The crew roster is rebuilt from the names on jobs, extras and payouts.
// Anything with no home here yet (commercial contracts, contractor batches,
// web-form leads never brought in) is kept whole in meta/legacy, owner-only.
// WHAT DOESN'T: logins (people re-join with a code) and the settings the new
// business already set at signup (its name, trade, tax, time zone win).
//
// Records are stamped exactly as the app stamps them (data/storage.js), so an
// imported client is found by phone the same as one typed in.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fromFatDoc } from '../../src/lib/data/fromFatDoc.js';
import { COLLECTIONS, COLLECTION_KEYS } from '../../src/lib/data/core.js';
import { forStorage } from '../../src/lib/data/storage.js';

// Settings the new business owns from signup; an import never overwrites them.
const TARGET_OWNS = new Set(['business', 'trade', 'tax', 'leadForm', 'texting']);
const BATCH = 400;
const OWNER_WORDS = new Set(['me', 'owner', 'sam', 'self']);

/** Crew names as they appear on records → roster entries. Pure. */
export function rosterFromRecords(rows, ownerKey = '') {
  const count = new Map();
  const add = (raw) => {
    for (const part of String(raw || '').split(/,|&|\/|\band\b/i)) {
      const name = part.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (OWNER_WORDS.has(key) || key === ownerKey) continue;
      const cur = count.get(key);
      // Keep the most-used spelling ("Duk" over "duk").
      if (!cur) count.set(key, { name, n: 1, spellings: { [name]: 1 } });
      else { cur.n++; cur.spellings[name] = (cur.spellings[name] || 0) + 1; }
    }
  };
  for (const j of rows.jobs || []) { add(j.cleaner); for (const c of (Array.isArray(j.cleaners) ? j.cleaners : [])) add(c); }
  for (const e of rows.cleanerExtras || []) add(e.cleanerName);
  for (const p of rows.payoutRecords || []) add(p.crewMember);
  return [...count.entries()].sort((a, b) => b[1].n - a[1].n).map(([key, v]) => ({
    key, name: Object.entries(v.spellings).sort((a, b) => b[1] - a[1])[0][0], role: 'cleaner'
  }));
}

/** export-cwc's collections.json → thread, message and consent docs for orgs/{org}. Pure. */
export function planTexts(collections, org) {
  const docs = [];
  let messages = 0, optOuts = 0;
  for (const t of (collections && collections.threads) || []) {
    const { id, _messages = [], _consentEvents = [], ...thread } = t;
    if (!id) continue;
    if (thread.smsOptOut === true) optOuts++;
    docs.push({ path: `threads/${id}`, row: { ...thread, org } });
    for (const m of _messages) { const { id: mid, ...row } = m; docs.push({ path: `threads/${id}/messages/${mid}`, row: { ...row, org } }); messages++; }
    for (const c of _consentEvents) { const { id: cid, ...row } = c; docs.push({ path: `threads/${id}/consentEvents/${cid}`, row: { ...row, org } }); }
  }
  return { docs, counts: { threads: ((collections && collections.threads) || []).length, messages, optOuts } };
}

/** { __ts: iso } (export-cwc) → a real timestamp, everywhere in a row. */
function reviveTs(v, Timestamp) {
  if (Array.isArray(v)) return v.map((x) => reviveTs(x, Timestamp));
  if (v && typeof v === 'object') {
    if (typeof v.__ts === 'string' && Object.keys(v).length === 1) return Timestamp.fromDate(new Date(v.__ts));
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = reviveTs(x, Timestamp);
    return out;
  }
  return v;
}

/**
 * Everything the import would write, and nothing written. Pure.
 * @param {object} data    the cwc/data document
 * @param {object} quotes  the cwc/quotes document
 * @param {{ targetShared?: object, targetCounters?: object }} target what the business already has
 */
export function planImport(data, quotes, { targetShared = {}, targetCounters = {} } = {}) {
  const { rows, shared, counters, report } = fromFatDoc(data, quotes);

  const docs = [];
  const counts = {};
  for (const key of COLLECTION_KEYS) {
    counts[key] = rows[key].length;
    for (const r of rows[key]) docs.push({ collection: COLLECTIONS[key], id: String(r.id), row: forStorage(key, r) });
  }

  // Settings: the imported ones, under whatever the new business set itself.
  const imported = { ...(shared.settings || {}) };
  const pay = imported.pay;
  delete imported.pay;
  const mine = targetShared.settings || {};
  const settings = { ...imported };
  for (const [k, v] of Object.entries(mine)) {
    if (TARGET_OWNS.has(k) || !(k in imported)) settings[k] = v;
  }
  const kept = Object.keys(mine).filter((k) => TARGET_OWNS.has(k));

  // The roster: the new business's people (the owner who signed up) first, by key.
  const roster = [];
  const seen = new Set();
  for (const p of [...(targetShared.crewRoster || []), ...(shared.crewRoster || []), ...rosterFromRecords(rows)]) {
    const key = String(p?.key || p?.name || '').toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    roster.push(p);
  }

  const sharedDoc = { settings, crewRoster: roster };
  for (const k of ['templates', 'emailSignature', 'photoTombstones']) {
    if (shared[k] !== undefined) sharedDoc[k] = shared[k];
  }

  const counterDoc = { ...targetCounters };
  for (const [k, v] of Object.entries(counters)) counterDoc[k] = Math.max(Number(targetCounters[k]) || 0, v);

  // Kept whole, owner-only, for anything with no CrewDocket home yet.
  const legacy = {};
  for (const k of ['commercialJobs', 'contractorBatches', 'contractorJobs', 'cleanerRateBands', 'blockedDays']) {
    const v = data && data[k];
    if (v && (Array.isArray(v) ? v.length : Object.keys(v).length)) legacy[k] = v;
  }

  return {
    docs,
    legacy,
    shared: sharedDoc,
    private: pay !== undefined ? { pay } : null,
    counters: counterDoc,
    counts,
    keptFromTarget: kept,
    report
  };
}

/** Write a plan into orgs/{org} with an admin Firestore. Refuses a business that already has records. */
export async function writeImport(db, org, plan, { allowNonEmpty = false, texts = null, Timestamp = null } = {}) {
  const orgRef = db.doc(`orgs/${org}`);
  if (!(await orgRef.get()).exists) throw new Error(`No business ${org} — sign it up first.`);
  if (!allowNonEmpty) {
    for (const col of Object.values(COLLECTIONS)) {
      const snap = await db.collection(`orgs/${org}/${col}`).limit(1).get();
      if (!snap.empty) throw new Error(`orgs/${org}/${col} already has records — the import adds a history to a new business, it does not merge two.`);
    }
  }
  let batch = db.batch();
  let n = 0;
  let written = 0;
  for (const d of plan.docs) {
    batch.set(db.doc(`orgs/${org}/${d.collection}/${d.id}`), d.row);
    n++; written++;
    if (n >= BATCH) { await batch.commit(); batch = db.batch(); n = 0; }
  }
  if (n) await batch.commit();
  if (texts && texts.docs.length) {
    batch = db.batch(); n = 0;
    for (const d of texts.docs) {
      batch.set(db.doc(`orgs/${org}/${d.path}`), Timestamp ? reviveTs(d.row, Timestamp) : d.row);
      n++; written++;
      if (n >= BATCH) { await batch.commit(); batch = db.batch(); n = 0; }
    }
    if (n) await batch.commit();
  }
  if (plan.legacy && Object.keys(plan.legacy).length) {
    await db.doc(`orgs/${org}/meta/legacy`).set({ ...plan.legacy, importedAt: new Date().toISOString(), from: 'cwc-pro-34d0f' });
  }
  await db.doc(`orgs/${org}/meta/shared`).set(plan.shared, { merge: true });
  if (plan.private) await db.doc(`orgs/${org}/meta/private`).set(plan.private, { merge: true });
  await db.doc(`orgs/${org}/meta/counters`).set(plan.counters, { merge: true });
  return { written };
}

// ─── CLI ─────────────────────────────────────────────────────────────────
function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[k] = next; i++; } else out[k] = true;
  }
  return out;
}

async function main() {
  const a = args(process.argv.slice(2));
  if (!a.data || !a.quotes || !a.org || !a.project) {
    console.error('usage: import-cwc.mjs --data <cwc-data.json> --quotes <cwc-quotes.json> [--collections <collections.json>] --org <orgId> --project <projectId> [--write] [--live]');
    process.exit(2);
  }
  const emulated = String(a.project).startsWith('demo-');
  if (!emulated && !a.live) {
    console.error(`${a.project} is a real project. Add --live to write to it (and only with the owner's go-ahead).`);
    process.exit(2);
  }
  if (emulated) process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';

  const data = JSON.parse(readFileSync(a.data, 'utf8'));
  const quotes = JSON.parse(readFileSync(a.quotes, 'utf8'));
  const admin = createRequire(fileURLToPath(new URL('../../../functions/package.json', import.meta.url)))('firebase-admin');
  if (!admin.apps.length) {
    // Live: the owner's own Firebase CLI login (no key file). Emulator: none needed.
    const credential = emulated ? undefined : (await import('./cli-credential.mjs')).cliCredential(a.account || 'collingwoodwindows@gmail.com');
    admin.initializeApp({ projectId: a.project, ...(credential ? { credential } : {}) });
  }
  const db = admin.firestore();

  const sharedSnap = await db.doc(`orgs/${a.org}/meta/shared`).get();
  const countersSnap = await db.doc(`orgs/${a.org}/meta/counters`).get();
  const texts = a.collections ? planTexts(JSON.parse(readFileSync(a.collections, 'utf8')), a.org) : null;
  const plan = planImport(data, quotes, {
    targetShared: sharedSnap.exists ? sharedSnap.data() : {},
    targetCounters: countersSnap.exists ? countersSnap.data() : {}
  });

  console.log(`Import into orgs/${a.org} on ${a.project}${a.write ? '' : ' (DRY RUN — add --write to write)'}`);
  for (const [k, n] of Object.entries(plan.counts)) if (n) console.log(`  ${k.padEnd(16)} ${n}`);
  console.log(`  settings from CWC: ${Object.keys(plan.shared.settings).filter((k) => !plan.keptFromTarget.includes(k)).join(', ') || 'none'}`);
  console.log(`  kept from the new business: ${plan.keptFromTarget.join(', ') || 'none'}`);
  console.log(`  crew roster: ${plan.shared.crewRoster.map((p) => p.key || p.name).join(', ')}`);
  console.log(`  pay rates: ${plan.private ? 'yes (owner-only)' : 'none'}`);
  if (texts) console.log(`  texts: ${texts.counts.threads} conversations, ${texts.counts.messages} messages, ${texts.counts.optOuts} opted out (kept opted out)`);
  if (Object.keys(plan.legacy).length) console.log(`  kept in meta/legacy (no home yet): ${Object.entries(plan.legacy).map(([k, v]) => `${k} ${Array.isArray(v) ? v.length : 'map'}`).join(', ')}`);
  if (Object.keys(plan.report.dropped).length) console.log(`  not moved (no home here): ${JSON.stringify(plan.report.dropped)}`);
  if (Object.keys(plan.report.invented).length) console.log(`  ids made up for rows that had none: ${JSON.stringify(plan.report.invented)}`);
  if (Object.keys(plan.report.duplicates).length) console.log(`  duplicate ids renamed: ${JSON.stringify(plan.report.duplicates)}`);

  if (!a.write) return;
  const { written } = await writeImport(db, a.org, plan, { allowNonEmpty: !!a['allow-nonempty'], texts, Timestamp: admin.firestore.Timestamp });
  console.log(`Wrote ${written} records and the business's settings.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error('import failed:', e.message); process.exit(1); });
}
