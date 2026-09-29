// A customer asking for a quote through a business's request form, end to end,
// on the emulators.
//
//   firebase emulators:exec --only auth,firestore,functions --project demo-crewdocket \
//     "node app/scripts/leads.e2e.mjs"
//
// (or run it against emulators you already started). A business publishes its
// form; a customer asks for a quote (a lead, numbered, findable by phone, the
// office buzzed); asks again (the same lead, a new line, buzzed once); asks
// the identical thing a third time (nothing new, no buzz). A bot, a made-up
// form, a switched-off form. And the app's own "New lead" numbering carries
// on past the server's — the two never pick the same number.

import https from 'node:https';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, terminate } from 'firebase/firestore';
import { createDataLayer } from '../src/lib/data/layer.js';
import { firestoreBackend } from '../src/lib/data/backends.js';
import { nextId } from '../src/lib/data/core.js';

const PROJECT = 'demo-crewdocket';
const FN = `http://127.0.0.1:5001/${PROJECT}/us-central1`;
const APP_ORIGIN = 'http://localhost:5321';

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return true; await settle(150); }
  return false;
}

// ─── a fake push service (HTTPS, throwaway certificate) ────────────────────
const pushed = [];
const certDir = mkdtempSync(join(tmpdir(), 'cd-lead-push-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(certDir, 'k.pem'),
  '-out', join(certDir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
const pushServer = https.createServer({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (req, res) => {
  req.on('data', () => {});
  req.on('end', () => { pushed.push(req.url); res.writeHead(201); res.end(); });
});
await new Promise((r) => pushServer.listen(8769, '127.0.0.1', r));

async function post(name, body, headers = {}) {
  const res = await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, ...headers }, body: JSON.stringify(body) });
  let j = null; try { j = await res.json(); } catch { /* not json */ }
  return { status: res.status, body: j };
}
const ask = (body) => post('leadSubmit', { elapsedMs: 30000, ...body });

const run = Date.now().toString(36);
const OWNER = { businessName: 'Ridgeline Gutters', ownerName: 'Jordan Blake', email: `jordan.l.${run}@example.com`, password: 'downspout-2026', trade: 'gutters', timeZone: 'America/Edmonton' };
const FORM = 'form' + crypto.randomBytes(8).toString('hex').slice(0, 12);

try {
  console.log('• a business and its form');
  const r = await post('createOrg', OWNER);
  const org = r.body?.org;
  ok(!!org, 'a business signs up', JSON.stringify(r.body));
  const app = initializeApp({ apiKey: 'demo', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` }, 'leads-e2e');
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = initializeFirestore(app, {});
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  await signInWithEmailAndPassword(auth, OWNER.email, OWNER.password);
  const claims = (await auth.currentUser.getIdTokenResult(true)).claims;
  await setDoc(doc(db, 'publicForms', FORM), { org, business: { name: 'Ridgeline Gutters', ownerName: 'Jordan Blake', phone: '403-555-0199' }, services: ['Gutter cleaning', 'Downspout clearing', 'Gutter guards'], active: true });
  ok(true, 'the office publishes its request form');

  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const sub = { endpoint: 'https://127.0.0.1:8769/push/jordan', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  const reg = await post('registerPush', { action: 'subscribe', sub, categories: null, quiet: { start: '00:00', end: '00:00' } },
    { Authorization: 'Bearer ' + await auth.currentUser.getIdToken() });
  ok(reg.status === 200, "Jordan's phone signs up for notifications");

  console.log('• a customer asks for a quote');
  const first = await ask({ form: FORM, name: 'Dana Whitfield', phone: '(403) 555-0142', address: '14 Birch Lane', services: ['Gutter cleaning', 'Roof replacement'], message: 'Two storey, steep at the back.' });
  ok(first.status === 200 && first.body?.ok, 'the request is taken', JSON.stringify(first.body));
  ok(first.body?.message === 'Thanks, Dana! Ridgeline Gutters will be in touch — usually the same day.', 'the thank-you names the business', first.body?.message);
  const lead1 = (await getDoc(doc(db, 'orgs', org, 'leads', '1'))).data();
  ok(lead1 && lead1.name === 'Dana Whitfield' && lead1.status === 'new' && lead1.source === 'web' && lead1.webLead === true, 'it is lead #1: new, from the web', JSON.stringify(lead1));
  ok(lead1?._phone === '+14035550142' && lead1?.service === 'Gutter cleaning', 'findable by phone; only a service the business offers', JSON.stringify(lead1));
  ok(String(lead1?.notes || '').includes('Two storey, steep at the back.'), 'the message is in the notes');
  const counters1 = (await getDoc(doc(db, 'orgs', org, 'meta', 'counters'))).data();
  ok(counters1?.leads === 1, 'the lead counter moved to 1', JSON.stringify(counters1));
  ok(await until(() => pushed.length === 1), "Jordan's phone is buzzed", JSON.stringify(pushed));

  console.log('• the same person asks again');
  const again = await ask({ form: FORM, name: 'Dana W', phone: '403.555.0142', services: ['Downspout clearing'], message: 'Also the downspouts please.' });
  ok(again.status === 200, 'the follow-up is taken');
  const lead1b = (await getDoc(doc(db, 'orgs', org, 'leads', '1'))).data();
  ok(lead1b?.name === 'Dana Whitfield' && String(lead1b.notes).includes('Also the downspouts please.'), 'it lands on the same lead, as a new line', lead1b?.notes);
  ok(!(await getDoc(doc(db, 'orgs', org, 'leads', '2'))).exists(), 'no second lead for the same person');
  ok(await until(() => pushed.length === 2), 'the phone is buzzed about the follow-up', String(pushed.length));
  await ask({ form: FORM, name: 'Dana W', phone: '403.555.0142', services: ['Downspout clearing'], message: 'Also the downspouts please.' });
  await settle(800);
  ok(pushed.length === 2, 'the identical request again: no new line, no buzz', String(pushed.length));

  console.log('• bots and bad forms');
  const bot = await ask({ form: FORM, name: 'Buy Pills', email: 'x@spam.example', website: 'http://spam.example' });
  ok(bot.status === 200 && bot.body?.ok, 'a bot is thanked…');
  const fast = await ask({ form: FORM, name: 'Speedy Bot', email: 'y@spam.example', elapsedMs: 300 });
  ok(fast.status === 200, '…and so is a form filled in faster than a person can');
  ok(!(await getDoc(doc(db, 'orgs', org, 'leads', '2'))).exists(), '…and neither is filed');
  const missing = await ask({ form: FORM, name: 'Pat Doyle' });
  ok(missing.status === 400 && missing.body?.code === 'contact', 'no phone and no email is refused, saying why', JSON.stringify(missing.body));
  const made = await ask({ form: 'notarealformid00', name: 'Pat Doyle', phone: '403-555-0143' });
  ok(made.status === 404 && made.body?.code === 'bad-form', 'a made-up form is refused');
  const shaped = await ask({ form: '../../orgs', name: 'Pat Doyle', phone: '403-555-0143' });
  ok(shaped.status === 404, 'a malformed form id is refused before any read');

  console.log('• the app and the server share one numbering');
  const L = createDataLayer({ backend: firestoreBackend(db, () => ({ role: claims.role, key: claims.key })), onChange: () => {}, onError: () => {}, log: { error: () => {} } });
  L.start(org);
  await until(() => L.ready());
  let appId;
  await L.write((raw) => { appId = nextId(raw, 'leads'); return { leads: [...raw.leads, { id: appId, name: 'Walk-in', status: 'new', source: 'direct' }] }; });
  ok(appId === 2, "the office's own New lead is #2", String(appId));
  const second = await ask({ form: FORM, name: 'Ali Chen', email: 'ali@example.com', services: ['Gutter guards'] });
  ok(second.status === 200, 'another customer asks');
  const lead3 = (await getDoc(doc(db, 'orgs', org, 'leads', '3'))).data();
  ok(lead3?.name === 'Ali Chen' && lead3?.email === 'ali@example.com', "the server's next lead is #3 — after the app's", JSON.stringify(lead3));
  ok((await getDoc(doc(db, 'orgs', org, 'leads', '2'))).data()?.name === 'Walk-in', "the app's lead is untouched");
  L.stop();

  console.log('• the office switches the form off');
  await updateDoc(doc(db, 'publicForms', FORM), { active: false });
  const off = await ask({ form: FORM, name: 'Late Larry', phone: '403-555-0150' });
  ok(off.status === 404 && off.body?.code === 'bad-form', 'a switched-off form takes no requests');

  await terminate(db); await deleteApp(app);
} catch (e) {
  fail++; failures.push('the run threw: ' + (e?.stack || e));
  console.log('✗ threw', e);
}

pushServer.close();
console.log(`\nleads e2e: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
process.exit(0);
