// Pull the CWC Pro business out of its own Firebase project, as the plain
// JSON files import-cwc.mjs takes. Runs on the owner's computer with the
// owner's own Firebase CLI login (the account that owns cwc-pro-34d0f); it
// only READS CWC Pro.
//
//   node app/scripts/tools/export-cwc.mjs --out cwc-export [--account collingwoodwindows@gmail.com]
//   node app/scripts/tools/export-cwc.mjs --from-rest <backup.json> --out x.json   (convert an old REST backup)
//
// Writes into --out/:
//   cwc-data.json      the cwc/data document
//   cwc-quotes.json    the cwc/quotes document
//   collections.json   every other top-level collection's documents, by name
//                      (texts, emails, …) — for the parts import-cwc doesn't move yet
//   summary.txt        what was read

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const PROJECT = 'cwc-pro-34d0f';
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
/** A Firestore REST value → plain JSON. Pure. With keepTs, timestamps come out
 *  as { __ts: iso } so an import can write them back as real timestamps (the
 *  app sorts texts by them; a string would sort apart from every new one). */
export function fromRestValue(v, keepTs = false) {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return keepTs ? { __ts: v.timestampValue } : v.timestampValue;
  if ('referenceValue' in v) return v.referenceValue;
  if ('bytesValue' in v) return v.bytesValue;
  if ('geoPointValue' in v) return { ...v.geoPointValue };
  if ('arrayValue' in v) return (v.arrayValue.values || []).map((x) => fromRestValue(x, keepTs));
  if ('mapValue' in v) return fromRestFields(v.mapValue.fields || {}, keepTs);
  return null;
}
/** A REST document's `fields` → a plain object. Pure. */
export function fromRestFields(fields, keepTs = false) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = fromRestValue(v, keepTs);
  return out;
}
/** A whole REST document (or a backup of one) → plain object, or the input if it's already plain. */
export function fromRestDoc(doc) {
  return doc && typeof doc === 'object' && doc.fields && typeof doc.name === 'string' ? fromRestFields(doc.fields) : doc;
}

// The owner's own Firebase CLI login: run any `firebase` command for the
// account (that refreshes its token), then read the token the CLI saved.
function accessToken(account) {
  execSync(`firebase projects:list${account ? ' --account ' + account : ''}`, { stdio: 'ignore', shell: true });
  const cfg = JSON.parse(readFileSync(join(homedir(), '.config', 'configstore', 'firebase-tools.json'), 'utf8'));
  const all = [{ user: cfg.user, tokens: cfg.tokens }, ...(cfg.additionalAccounts || [])];
  const hit = account ? all.find((x) => x.user && x.user.email === account) : all[0];
  const t = hit && hit.tokens;
  if (!t || !t.access_token) throw new Error(`No Firebase CLI login for ${account || 'the default account'} — run: firebase login:add`);
  if (t.expires_at && t.expires_at < Date.now() + 60000) throw new Error('The Firebase CLI token is stale — run any firebase command for that account and try again.');
  return t.access_token;
}

async function get(token, url, init = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${r.status} ${url}: ${j.error && j.error.message}`);
  return j;
}

const enc = (path) => path.split('/').map(encodeURIComponent).join('/');   // thread ids are phone numbers: '+' must not become a space

async function listCollection(token, path) {
  const docs = [];
  let page = '';
  do {
    const j = await get(token, `${BASE}/${enc(path)}?pageSize=300${page ? '&pageToken=' + encodeURIComponent(page) : ''}`);
    for (const d of j.documents || []) docs.push({ id: decodeURIComponent(d.name.split('/').pop()), ...fromRestFields(d.fields, true) });
    page = j.nextPageToken || '';
  } while (page);
  return docs;
}

async function subcollections(token, docPath) {
  const j = await get(token, `${BASE}/${enc(docPath)}:listCollectionIds`, { method: 'POST', body: JSON.stringify({ pageSize: 100 }) });
  return j.collectionIds || [];
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[argv[i].slice(2)] = next; i++; } else out[argv[i].slice(2)] = true;
  }
  return out;
}

async function main() {
  const a = args(process.argv.slice(2));
  if (a['from-rest']) {
    writeFileSync(a.out || 'out.json', JSON.stringify(fromRestDoc(JSON.parse(readFileSync(a['from-rest'], 'utf8')))));
    console.log('converted →', a.out || 'out.json');
    return;
  }
  const out = a.out || 'cwc-export';
  mkdirSync(out, { recursive: true });
  const token = accessToken(a.account || 'collingwoodwindows@gmail.com');

  const data = fromRestDoc(await get(token, `${BASE}/cwc/data`));
  const quotes = fromRestDoc(await get(token, `${BASE}/cwc/quotes`));
  writeFileSync(join(out, 'cwc-data.json'), JSON.stringify(data));
  writeFileSync(join(out, 'cwc-quotes.json'), JSON.stringify(quotes));

  // Every top-level collection (and one level of subcollections) — texts,
  // emails and the rest import-cwc doesn't move yet.
  const top = (await get(token, `${BASE}:listCollectionIds`, { method: 'POST', body: JSON.stringify({ pageSize: 100 }) })).collectionIds || [];
  const collections = {};
  const lines = [`cwc/data: ${Object.keys(data).length} fields`, `cwc/quotes: ${Object.keys(quotes).length} fields`];
  for (const c of top) {
    if (c === 'cwc') continue;
    const docs = await listCollection(token, c);
    collections[c] = docs;
    lines.push(`${c}: ${docs.length}`);
    // Subcollections (e.g. a thread's messages), sampled from the first doc.
    const subs = [...new Set((await Promise.all(docs.slice(0, 5).map((d) => subcollections(token, `${c}/${d.id}`)))).flat())];
    for (const s of subs) {
      let n = 0;
      for (const d of docs) {
        const kids = await listCollection(token, `${c}/${d.id}/${s}`);
        if (kids.length) { (d['_' + s] = kids); n += kids.length; }
      }
      lines.push(`  ${c}/*/${s}: ${n}`);
    }
  }
  writeFileSync(join(out, 'collections.json'), JSON.stringify(collections));
  writeFileSync(join(out, 'summary.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  console.log(`\nSaved to ${out}/ — nothing in CWC Pro was changed.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error('export failed:', e.message); process.exit(1); });
}
