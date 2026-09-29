// The CWC import, for real, on the emulators.
//
//   firebase emulators:exec --only auth,firestore,functions --project demo-crewdocket \
//     "node app/scripts/import-cwc.e2e.mjs"
//
// Signs a business up, writes the demo book out as CWC Pro's two documents,
// runs the actual CLI — a dry run first (nothing may be written), then
// --write — and reads the business back as its owner would: the records, the
// kept name and trade, the owner-only pay rates. Then runs it again: a
// business that already has a history must refuse a second one.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, collection, terminate } from 'firebase/firestore';
import { loadStore } from './tools/ssr-store.mjs';

const PROJECT = 'demo-crewdocket';
const FN = `http://127.0.0.1:5001/${PROJECT}/us-central1`;
const TOOL = fileURLToPath(new URL('./tools/import-cwc.mjs', import.meta.url));

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}
const run = (args) => {
  try { return { code: 0, out: execFileSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: { ...process.env, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' } }) }; }
  catch (e) { return { code: e.status, out: String(e.stdout || '') + String(e.stderr || '') }; }
};

// The fixture: the demo book, in CWC Pro's shape.
const { server } = await loadStore();
let seed;
try { seed = (await server.ssrLoadModule('/src/lib/seed.js')).buildSeed('demo'); } finally { await server.close(); }
const dir = mkdtempSync(join(tmpdir(), 'cd-import-'));
const data = { ...seed.data, settings: { ...(seed.data.settings || {}), pay: { cleanerPct: { marcus: 0.35 } } } };
writeFileSync(join(dir, 'data.json'), JSON.stringify(data));
writeFileSync(join(dir, 'quotes.json'), JSON.stringify(seed.quotes));

const stamp = Date.now().toString(36);
const OWNER = { businessName: 'Harbour Window Co', ownerName: 'Sasha Reid', email: `sasha.import.${stamp}@example.com`, password: 'squeegee-2026', trade: 'window-cleaning', timeZone: 'America/Toronto' };

try {
  const r = await fetch(`${FN}/createOrg`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5321' }, body: JSON.stringify(OWNER) });
  const org = (await r.json()).org;
  ok(!!org, 'a business signs up');
  const common = ['--data', join(dir, 'data.json'), '--quotes', join(dir, 'quotes.json'), '--org', org, '--project', PROJECT];

  const refusedLive = run([...common.slice(0, -1), 'crewdocket', '--write']);
  ok(refusedLive.code === 2 && /real project/.test(refusedLive.out), 'the real project needs --live (and the owner’s go-ahead)', refusedLive.out.slice(0, 120));

  const dry = run(common);
  ok(dry.code === 0 && /DRY RUN/.test(dry.out) && /clients\s+\d+/.test(dry.out), 'a dry run prints the plan', dry.out.slice(0, 200));

  const app = initializeApp({ apiKey: 'demo', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` }, 'import-e2e');
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = initializeFirestore(app, {});
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  await signInWithEmailAndPassword(auth, OWNER.email, OWNER.password);
  await auth.currentUser.getIdToken(true);
  ok((await getDocs(collection(db, 'orgs', org, 'clients'))).empty, '…and writes nothing');

  const wrote = run([...common, '--write']);
  ok(wrote.code === 0 && /Wrote \d+ records/.test(wrote.out), 'the import writes', wrote.out.slice(-200));
  const clients = await getDocs(collection(db, 'orgs', org, 'clients'));
  const jobs = await getDocs(collection(db, 'orgs', org, 'jobs'));
  ok(clients.size === seed.data.clients.length, `every client arrives (${clients.size})`);
  ok(jobs.size === seed.data.jobs.length, `every job arrives (${jobs.size})`);
  const withPhone = clients.docs.map((d) => d.data()).find((c) => c.phone);
  ok(!withPhone || /^\+\d{11,}$/.test(withPhone._phone), 'imported clients are findable by phone');
  const shared = (await getDoc(doc(db, 'orgs', org, 'meta', 'shared'))).data();
  ok(shared.settings.business.name === 'Harbour Window Co' && shared.settings.trade.key === 'window-cleaning', "the business keeps the name and trade it signed up with");
  ok(!('pay' in shared.settings), 'pay rates are not on the shared document');
  const priv = (await getDoc(doc(db, 'orgs', org, 'meta', 'private'))).data();
  ok(priv?.pay?.cleanerPct?.marcus === 0.35, 'they are on the owner-only one');
  const counters = (await getDoc(doc(db, 'orgs', org, 'meta', 'counters'))).data();
  ok(counters.clients >= clients.size, 'the counters are past every imported number', JSON.stringify(counters));

  const again = run([...common, '--write']);
  ok(again.code === 1 && /already has records/.test(again.out), 'a second import into the same business is refused', again.out.slice(-160));

  await terminate(db); await deleteApp(app);
} catch (e) {
  fail++; failures.push('the run threw: ' + (e?.stack || e));
  console.log('✗ threw', e);
}

console.log(`\nimport e2e: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
process.exit(0);
