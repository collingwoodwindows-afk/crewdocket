// Give the newest local test business a crew member with work today, and print
// their join link — to see the app the way the crew does.
//
//   node app/scripts/tools/local-crew.mjs [name]
//
// Uses the last business in .emulator-local/local-owners.json (make one with
// local-owner.mjs), signs in as its owner, adds two clients and books two
// jobs today for the crew member, then invites them the way the Crew page
// does. Open the printed link on a phone-sized window. Emulators only.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, terminate } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
import { createDataLayer } from '../../src/lib/data/layer.js';
import { firestoreBackend } from '../../src/lib/data/backends.js';
import { nextId } from '../../src/lib/data/core.js';

const PROJECT = 'demo-crewdocket';
const PAGE = process.env.PAGE_ORIGIN || 'http://localhost:5321';
const owners = JSON.parse(readFileSync(fileURLToPath(new URL('../../../.emulator-local/local-owners.json', import.meta.url)), 'utf8'));
const owner = [...owners].reverse().find((o) => o.password && o.org);
if (!owner) { console.error('No local business yet — run app/scripts/tools/local-owner.mjs first.'); process.exit(1); }
const name = process.argv[2] || 'Marcus';

const app = initializeApp({ apiKey: 'demo', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` }, 'local-crew');
const auth = getAuth(app);
connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
const db = initializeFirestore(app, {});
connectFirestoreEmulator(db, '127.0.0.1', 8080);
const fns = getFunctions(app, 'us-central1');
connectFunctionsEmulator(fns, '127.0.0.1', 5001);
await signInWithEmailAndPassword(auth, owner.email, owner.password);
const claims = (await auth.currentUser.getIdTokenResult(true)).claims;

const invite = (await httpsCallable(fns, 'createInvite')({ name, role: 'cleaner', phone: '' })).data;

const L = createDataLayer({ backend: firestoreBackend(db, () => ({ role: claims.role, key: claims.key })), onChange: () => {}, onError: () => {}, log: { error: () => {} } });
L.start(owner.org);
for (let i = 0; i < 60 && !L.ready(); i++) await new Promise((r) => setTimeout(r, 100));
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
const people = [
  { name: 'Dana Whitfield', phone: '(705) 555-0142', address: '14 Birch Lane', service: 'House wash', total: 320, time: '09:00', dur: 3 },
  { name: 'Pat Doyle', phone: '(705) 555-0143', address: '8 Cedar Court', service: 'Driveway and flatwork', total: 180, time: '13:30', dur: 2 }
];
await L.write((raw) => {
  const clients = [...raw.clients];
  const jobs = [...raw.jobs];
  for (const p of people) {
    const cid = nextId({ clients }, 'clients');
    clients.push({ id: cid, name: p.name, phone: p.phone, address: p.address, createdAt: new Date().toISOString() });
    const jid = nextId({ jobs }, 'jobs');
    jobs.push({ id: jid, clientId: cid, date: today, time: p.time, dur: p.dur, service: p.service, total: p.total, cleaner: invite.key || name, status: 'scheduled', payStatus: 'unpaid', paid: false });
  }
  return { clients, jobs };
});
L.stop();
console.log(`${name} joins at: ${PAGE}/#/join?invite=${invite.link}   (code ${invite.code})`);
await terminate(db); await deleteApp(app);
process.exit(0);
