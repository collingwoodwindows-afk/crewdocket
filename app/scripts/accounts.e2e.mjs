// Accounts, end to end, on the emulators: the real functions, the real rules,
// and the app's real data layer.
//
//   firebase emulators:exec --only auth,firestore,functions --project demo-crewdocket \
//     "node app/scripts/accounts.e2e.mjs"
//
// An owner signs up, saves a job and a pay rate through the data layer,
// invites a crew member; the crew member joins with the code and works; a
// second business cannot see the first; a removed member is locked out.

import { initializeApp, deleteApp } from 'firebase/app';
import {
  getAuth, connectAuthEmulator, signInWithEmailAndPassword, signInWithCustomToken, signOut
} from 'firebase/auth';
import {
  initializeFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, terminate
} from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
import { createDataLayer } from '../src/lib/data/layer.js';
import { firestoreBackend } from '../src/lib/data/backends.js';
import { nextId } from '../src/lib/data/core.js';

const PROJECT = 'demo-crewdocket';
const FN = `http://127.0.0.1:5001/${PROJECT}/us-central1`;

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

// One Firebase app per person, like one phone each.
let appSeq = 0;
function device() {
  const app = initializeApp({ apiKey: 'demo', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` }, `d${++appSeq}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = initializeFirestore(app, {});
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const fns = getFunctions(app, 'us-central1');
  connectFunctionsEmulator(fns, '127.0.0.1', 5001);
  return { app, auth, db, fns };
}

async function post(name, body) {
  const res = await fetch(`${FN}/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5320' },
    body: JSON.stringify(body)
  });
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { status: res.status, body: json };
}

async function claimsOf(auth) {
  const t = await auth.currentUser.getIdTokenResult(true);
  return t.claims;
}

function layerFor(dev, claims) {
  const layer = createDataLayer({
    backend: firestoreBackend(dev.db, () => ({ role: claims.role, key: claims.key })),
    onChange: () => {}, onError: () => {}, log: { error: () => {} }
  });
  layer.start(claims.org);
  return layer;
}

async function until(fn, ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await settle(100); }
  return false;
}

const run = Date.now().toString(36);
const OWNER = { businessName: 'Northside Exteriors', ownerName: 'Priya', email: `priya.${run}@example.com`, password: 'correct-horse-9', trade: 'pressure-washing' };

try {
  // ─── 1 · an owner signs up ─────────────────────────────────────────────────
  console.log('• sign up');
  const r = await post('createOrg', OWNER);
  ok(r.status === 200 && r.body?.ok && r.body?.org, 'createOrg makes the business', JSON.stringify(r));
  const org = r.body?.org;

  const again = await post('createOrg', OWNER);
  ok(again.status === 409 && again.body?.error === 'email-taken', 'the same email cannot sign up twice', JSON.stringify(again));
  const bad = await post('createOrg', { ...OWNER, email: `x.${run}@example.com`, password: 'short' });
  ok(bad.status === 400 && bad.body?.error === 'weak-password', 'a short password is refused before anything is made');

  const owner = device();
  await signInWithEmailAndPassword(owner.auth, OWNER.email, OWNER.password);
  const oc = await claimsOf(owner.auth);
  ok(oc.org === org && oc.role === 'owner' && oc.key === 'priya', 'the owner signs in carrying org, role and key', JSON.stringify(oc));

  // ─── 2 · the owner works through the real data layer ──────────────────────
  console.log('• owner works');
  const L = layerFor(owner, oc);
  ok(await until(() => L.ready()), 'the data layer loads the new business');
  ok(L.shared().settings?.business?.name === 'Northside Exteriors', 'settings carry the business name');
  ok(L.shared().crewRoster?.[0]?.key === 'priya', 'the roster starts with the owner');
  let jobId;
  await L.write((raw) => {
    jobId = nextId(raw, 'jobs');
    return { jobs: [...raw.jobs, { id: jobId, cleaner: 'Marcus', total: 240, status: 'scheduled', clientId: null }] };
  });
  const jobSnap = await getDoc(doc(owner.db, 'orgs', org, 'jobs', String(jobId)));
  ok(jobSnap.exists() && jobSnap.data().total === 240, 'a job is saved as its own record', `id ${jobId}`);
  const counters = await getDoc(doc(owner.db, 'orgs', org, 'meta', 'counters'));
  ok(counters.data()?.jobs === jobId, 'the id counter moved with it');
  await L.write((raw) => ({ settings: { ...raw.settings, pay: { cleanerPct: { marcus: 0.3 } } } }));
  const priv = await getDoc(doc(owner.db, 'orgs', org, 'meta', 'private'));
  ok(priv.data()?.pay?.cleanerPct?.marcus === 0.3, 'pay rates land in the owner-only document');
  const pub = await getDoc(doc(owner.db, 'orgs', org, 'meta', 'shared'));
  ok(!('pay' in (pub.data()?.settings || {})), '…and not in the settings the crew can read');
  await L.write((raw) => ({ payoutRecords: [...raw.payoutRecords, { id: 'p1', crewMember: 'Marcus', amount: 100, date: '2026-09-20' }] }));
  const payout = await getDoc(doc(owner.db, 'orgs', org, 'payouts', 'p1'));
  ok(payout.data()?._who === 'marcus', 'a payout is stamped with whose it is');
  L.stop();

  // ─── 3 · the owner invites crew ───────────────────────────────────────────
  console.log('• invite');
  const invite = await httpsCallable(owner.fns, 'createInvite')({ name: 'Marcus', role: 'cleaner' });
  const code = invite.data?.code;
  ok(/^\d{6}$/.test(code || ''), 'the owner gets a six-digit code', JSON.stringify(invite.data));
  const rosterNow = (await getDoc(doc(owner.db, 'orgs', org, 'meta', 'shared'))).data()?.crewRoster || [];
  ok(rosterNow.some((m) => m.key === 'marcus' && m.role === 'cleaner'), 'Marcus is on the roster before he joins');

  // ─── 4 · the crew member joins ────────────────────────────────────────────
  console.log('• join');
  const joined = await post('redeemInvite', { code });
  ok(joined.status === 200 && joined.body?.token, 'the code redeems for a session', JSON.stringify(joined.body));
  const reuse = await post('redeemInvite', { code });
  ok(reuse.status === 410 && reuse.body?.error === 'used', 'the same code cannot be used twice', JSON.stringify(reuse));
  const nope = await post('redeemInvite', { code: '000000' });
  ok(nope.status === 404, 'a made-up code is refused');

  const crew = device();
  await signInWithCustomToken(crew.auth, joined.body.token);
  const cc = await claimsOf(crew.auth);
  ok(cc.org === org && cc.role === 'cleaner' && cc.key === 'marcus', 'the crew member carries the business and crew role', JSON.stringify(cc));

  const C = layerFor(crew, cc);
  ok(await until(() => C.ready()), 'the crew phone loads the business');
  ok(C.rows('jobs').some((j) => j.id === jobId), 'crew see the job');
  ok(!('pay' in (C.shared().settings || {})), 'crew do not see pay rates');
  ok(C.rows('payoutRecords').length === 1 && C.rows('payoutRecords')[0].id === 'p1', 'crew see their own payout');
  await C.write((raw) => ({ jobs: raw.jobs.map((j) => (j.id === jobId ? { ...j, status: 'done' } : j)) }));
  ok((await getDoc(doc(crew.db, 'orgs', org, 'jobs', String(jobId)))).data()?.status === 'done', 'crew mark the job done');
  let refused = null;
  try { await C.write((raw) => ({ payoutRecords: [...raw.payoutRecords, { id: 'p9', crewMember: 'Marcus', amount: 9999 }] })); }
  catch (e) { refused = e; }
  ok(!!refused, 'crew cannot write themselves a payout');
  ok(!C.rows('payoutRecords').some((p) => p.id === 'p9'), '…and the refused write does not linger on screen');
  C.stop();

  // ─── 5 · a second business cannot see the first ───────────────────────────
  console.log('• isolation');
  const other = await post('createOrg', { ...OWNER, businessName: 'Lakeview Lawns', ownerName: 'Kim', email: `kim.${run}@example.com` });
  ok(other.status === 200, 'a second business signs up', JSON.stringify(other.body));
  const kim = device();
  await signInWithEmailAndPassword(kim.auth, `kim.${run}@example.com`, OWNER.password);
  let blocked = false;
  try { await getDoc(doc(kim.db, 'orgs', org, 'jobs', String(jobId))); } catch { blocked = true; }
  ok(blocked, "the second business cannot read the first's jobs");
  let blockedW = false;
  try { await setDoc(doc(kim.db, 'orgs', org, 'jobs', '999'), { id: 999 }); } catch { blockedW = true; }
  ok(blockedW, "…or write into them");

  // ─── 6 · removing a member locks them out ─────────────────────────────────
  console.log('• remove');
  const crewUid = crew.auth.currentUser.uid;
  let crewSaw = null;
  try { await httpsCallable(crew.fns, 'removeMember')({ uid: owner.auth.currentUser.uid }); } catch (e) { crewSaw = e; }
  ok(!!crewSaw, 'crew cannot remove anyone');
  await httpsCallable(owner.fns, 'removeMember')({ uid: crewUid });
  let refreshFailed = false;
  try { await crew.auth.currentUser.getIdToken(true); } catch { refreshFailed = true; }
  ok(refreshFailed, 'a removed member cannot get a fresh token');

  await signOut(owner.auth);
  for (const d of [owner, crew, kim]) { await terminate(d.db); await deleteApp(d.app); }
} catch (e) {
  fail++; failures.push('the run threw: ' + (e?.stack || e));
  console.log('✗ threw', e);
}

console.log(`\naccounts e2e: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
process.exit(0);
