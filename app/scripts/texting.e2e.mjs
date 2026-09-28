// Texting, end to end, on the emulators against a FAKE Twilio.
//
//   cp functions/.secret.local.example functions/.secret.local   (once)
//   firebase emulators:exec --only auth,firestore,functions --project demo-crewdocket \
//     "node app/scripts/texting.e2e.mjs"
//
// (or run it against emulators you already started). The functions read
// functions/.env.demo-crewdocket, which points their Twilio calls at the fake
// server this script starts on :8765. No real text is sent, no account needed.
//
// An owner claims a number; texts a client (the thread finds the client by
// phone); a retry is not a second text; the client replies (signature checked,
// forged and foreign webhooks refused, a Twilio retry not duplicated); the
// client texts STOP (thread and client card both flip); the next send is
// refused; a delivery receipt lands and a late one cannot undo it.

import { createRequire } from 'node:module';
import https from 'node:https';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, collection, terminate } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
import { createDataLayer } from '../src/lib/data/layer.js';
import { firestoreBackend } from '../src/lib/data/backends.js';
import { nextId } from '../src/lib/data/core.js';
import { startFakeTwilio, FAKE_PHOTO } from './tools/fake-twilio.mjs';

const require = createRequire(import.meta.url);
const T = require('../../functions/lib/texting.js');

const PROJECT = 'demo-crewdocket';
const FN = `http://127.0.0.1:5001/${PROJECT}/us-central1`;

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

// ─── the fake Twilio ───────────────────────────────────────────────────────
const twilioFake = await startFakeTwilio();
const fake = twilioFake.state;

// ─── a fake push service ───────────────────────────────────────────────────
// Real push services speak HTTPS only, so this one does too, on a throwaway
// certificate (the emulator project trusts it: functions/.env.demo-crewdocket).
const pushed = [];
const certDir = mkdtempSync(join(tmpdir(), 'cd-push-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(certDir, 'k.pem'),
  '-out', join(certDir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
const pushServer = https.createServer({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    pushed.push({ url: req.url, headers: req.headers, bytes: Buffer.concat(chunks).length });
    res.writeHead(201); res.end();
  });
});
await new Promise((r) => pushServer.listen(8767, '127.0.0.1', r));
const secretsFile = ['../../functions/.secret.local', '../../functions/.secret.local.example']
  .map((f) => new URL(f, import.meta.url)).find((u) => existsSync(u));
const VAPID_PUBLIC = (readFileSync(secretsFile, 'utf8').match(/^VAPID_PUBLIC_KEY=(.+)$/m) || [])[1] || '';

// ─── a device ──────────────────────────────────────────────────────────────
let seq = 0;
function device() {
  const app = initializeApp({ apiKey: 'demo', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` }, `t${++seq}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = initializeFirestore(app, {});
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  const fns = getFunctions(app, 'us-central1');
  connectFunctionsEmulator(fns, '127.0.0.1', 5001);
  return { app, auth, db, fns };
}
async function post(name, body, headers = {}) {
  const res = await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5321', ...headers }, body: JSON.stringify(body) });
  let j = null; try { j = await res.json(); } catch { /* not json */ }
  return { status: res.status, body: j };
}
async function webhook(path, params, token, { sig } = {}) {
  const url = `${FN}/${path}`;
  const signature = sig ?? T.twilioSignature(token, url, params);
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': signature }, body: new URLSearchParams(params).toString() });
  return { status: res.status, text: await res.text() };
}

const run = Date.now().toString(36);
const OWNER = { businessName: 'Harbour Lawn Co', ownerName: 'Sasha', email: `sasha.${run}@example.com`, password: 'lawn-mowing-99', trade: 'landscaping' };
const CLIENT_PHONE = '705-555-0142';
const CLIENT_E164 = '+17055550142';

try {
  console.log('• setup');
  const r = await post('createOrg', OWNER);
  const org = r.body?.org;
  ok(!!org, 'a business signs up', JSON.stringify(r));
  const owner = device();
  await signInWithEmailAndPassword(owner.auth, OWNER.email, OWNER.password);
  const claims = (await owner.auth.currentUser.getIdTokenResult(true)).claims;
  const bearer = { Authorization: 'Bearer ' + await owner.auth.currentUser.getIdToken() };

  const early = await post('twilioSend', { toPhone: CLIENT_PHONE, body: 'hi' }, bearer);
  ok(early.status === 409 && early.body?.error === 'no-number', 'without a number the server refuses to send', JSON.stringify(early));

  console.log('• get a number');
  const avail = await httpsCallable(owner.fns, 'textingNumbersAvailable')({ areaCode: '705' });
  ok(avail.data?.numbers?.length === 3 && avail.data.numbers[0].number.startsWith('+1705'), 'numbers in the owner\'s area code are offered', JSON.stringify(avail.data));
  const want = avail.data.numbers[0].number;
  const claimed = await httpsCallable(owner.fns, 'textingClaimNumber')({ number: want });
  ok(claimed.data?.number === want, 'the owner claims one', JSON.stringify(claimed.data));
  ok(fake.subs.size === 1 && [...fake.subs.values()][0].name.includes('Harbour Lawn Co'), 'the business got its own Twilio subaccount, named for it');
  const bought = fake.numbers[0];
  ok(bought && bought.phone_number === want && fake.subs.has(bought.account), 'the number was bought into that subaccount');
  ok(bought && bought.sms_url === `${FN}/twilioInbound`, 'its texts are pointed at our webhook');
  const shared = (await getDoc(doc(owner.db, 'orgs', org, 'meta', 'shared'))).data();
  ok(shared?.settings?.texting?.number === want, 'the app can see the business number', JSON.stringify(shared?.settings?.texting));
  let twice = null;
  try { await httpsCallable(owner.fns, 'textingClaimNumber')({ number: avail.data.numbers[1].number }); } catch (e) { twice = e; }
  ok(twice && /has-number/.test(twice.message), 'a business cannot buy a second number by accident', String(twice));
  const subSid = bought.account;
  const subToken = fake.subs.get(subSid).token;

  console.log('• send');
  const L = createDataLayer({ backend: firestoreBackend(owner.db, () => ({ role: claims.role, key: claims.key })), onChange: () => {}, onError: () => {}, log: { error: () => {} } });
  L.start(org);
  await until(() => L.ready());
  let clientId;
  await L.write((raw) => { clientId = nextId(raw, 'clients'); return { clients: [...raw.clients, { id: clientId, name: 'Dana Whitfield', phone: CLIENT_PHONE }] }; });
  const cdoc = (await getDoc(doc(owner.db, 'orgs', org, 'clients', String(clientId)))).data();
  ok(cdoc?._phone === CLIENT_E164, 'a client is stored with a comparable phone', JSON.stringify(cdoc));

  const s1 = await post('twilioSend', { toPhone: CLIENT_PHONE, body: 'Hi Dana, we can cut Thursday.', clientId, requestId: 'req_' + run + '_1' }, bearer);
  ok(s1.status === 200 && s1.body?.ok && s1.body?.sid, 'a text goes out', JSON.stringify(s1));
  const out = fake.messages[0];
  ok(out && out.account === subSid && out.from === want && out.to === CLIENT_E164, 'from the business number, on its subaccount', JSON.stringify(out));
  ok(out && out.cb === `${FN}/twilioStatus?org=${org}`, 'delivery receipts come back addressed to the business');
  const thread = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164))).data();
  ok(thread?.matchedKind === 'client' && thread?.matchedName === 'Dana Whitfield', 'the conversation knows it is Dana', JSON.stringify(thread));
  const outMsg = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164, 'messages', s1.body.sid))).data();
  ok(outMsg?.org === org && outMsg?.direction === 'out' && outMsg?.sentBy?.uid === owner.auth.currentUser.uid, 'the sent text is recorded, with who sent it', JSON.stringify(outMsg));
  const s1b = await post('twilioSend', { toPhone: CLIENT_PHONE, body: 'Hi Dana, we can cut Thursday.', clientId, requestId: 'req_' + run + '_1' }, bearer);
  ok(s1b.body?.dedup === true && fake.messages.length === 1, 'a retry of the same request is not a second text', JSON.stringify(s1b));

  console.log('• push');
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const phoneSub = {
    endpoint: 'https://127.0.0.1:8767/push/owner-phone',
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }
  };
  const reg = await post('registerPush', { action: 'subscribe', sub: phoneSub, categories: null, quiet: { start: '00:00', end: '00:00' } }, bearer);
  ok(reg.status === 200 && reg.body?.ok, "the owner's phone signs up for notifications", JSON.stringify(reg));

  console.log('• reply');
  const inbound = { From: CLIENT_E164, To: want, Body: 'Thursday works, gate is open', MessageSid: 'SM' + 'c'.repeat(32), AccountSid: subSid, NumMedia: '0' };
  const in1 = await webhook('twilioInbound', inbound, subToken);
  ok(in1.status === 200 && in1.text.includes('<Response>'), 'a signed reply is accepted', `${in1.status} ${in1.text}`);
  const inMsg = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164, 'messages', inbound.MessageSid))).data();
  ok(inMsg?.direction === 'in' && inMsg?.body === inbound.Body && inMsg?.org === org, 'it lands in the conversation', JSON.stringify(inMsg));
  const t2 = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164))).data();
  ok(t2?.lastMsgDirection === 'in' && t2?.unread?.any === 1, 'the conversation shows it unread');
  ok(pushed.length === 1 && pushed[0].url === '/push/owner-phone', "the owner's phone is buzzed", JSON.stringify(pushed.map((p) => p.url)));
  ok(pushed[0] && pushed[0].headers.ttl === '3600' && String(pushed[0].headers['content-encoding']) === 'aes128gcm' && pushed[0].bytes > 0,
    '…with an encrypted notification that expires in an hour', JSON.stringify(pushed[0] && pushed[0].headers));
  ok(pushed[0] && String(pushed[0].headers.authorization || '').includes('k=' + VAPID_PUBLIC),
    "…signed with CrewDocket's own push key", String(pushed[0] && pushed[0].headers.authorization).slice(0, 60));
  const forged = await webhook('twilioInbound', { ...inbound, MessageSid: 'SM' + 'd'.repeat(32) }, subToken, { sig: 'forged' });
  ok(forged.status === 403, 'a forged webhook is refused', String(forged.status));
  const foreign = await webhook('twilioInbound', { ...inbound, MessageSid: 'SM' + 'e'.repeat(32), AccountSid: 'AC' + '9'.repeat(32) }, subToken);
  ok(foreign.status === 403, 'a webhook claiming another account is refused', String(foreign.status));
  await webhook('twilioInbound', inbound, subToken);
  const msgs = await getDocs(collection(owner.db, 'orgs', org, 'threads', CLIENT_E164, 'messages'));
  ok(msgs.size === 2, 'a Twilio retry is not a second message', String(msgs.size));
  ok(pushed.length === 1, '…and does not buzz the phone again', String(pushed.length));

  console.log('• photo');
  const photoSid = 'SM' + '7'.repeat(32);
  const photo = { ...inbound, Body: 'Here is the gutter that came loose', MessageSid: photoSid, NumMedia: '1',
    MediaUrl0: `http://127.0.0.1:8765/2010-04-01/Accounts/${subSid}/Messages/${photoSid}/Media/ME${'1'.repeat(32)}`, MediaContentType0: 'image/png' };
  const ph = await webhook('twilioInbound', photo, subToken);
  ok(ph.status === 200, 'a text with a photo is accepted', String(ph.status));
  const phMsg = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164, 'messages', photoSid))).data();
  const photoUrl = phMsg?.mediaUrls?.[0] || '';
  ok(phMsg?.mediaCount === 1 && /\/v0\/b\//.test(photoUrl) && photoUrl.includes(encodeURIComponent(`orgs/${org}/photos/inbound-mms/`)),
    "the photo is copied into the business's own storage", photoUrl);
  let bytesOk = false;
  try {
    const got = await fetch(photoUrl);
    bytesOk = got.ok && Buffer.from(await got.arrayBuffer()).equals(FAKE_PHOTO);
  } catch { /* stays false */ }
  ok(bytesOk, '…and the copy opens without any Twilio password');

  console.log('• STOP');
  const stop = { ...inbound, Body: 'STOP', MessageSid: 'SM' + 'f'.repeat(32) };
  const st = await webhook('twilioInbound', stop, subToken);
  ok(st.status === 200, 'STOP is accepted');
  const t3 = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164))).data();
  ok(t3?.smsOptOut === true && t3?.smsConsentKeyword === 'STOP', 'the conversation is marked opted out');
  ok(await until(async () => (await getDoc(doc(owner.db, 'orgs', org, 'clients', String(clientId)))).data()?.smsOptOut === true),
    'Dana\'s client card is marked opted out too');
  const ledger = await getDocs(collection(owner.db, 'orgs', org, 'threads', CLIENT_E164, 'consentEvents'));
  ok(ledger.size === 1 && ledger.docs[0].data().keyword === 'STOP', 'the STOP is in the consent ledger');
  const refused = await post('twilioSend', { toPhone: CLIENT_PHONE, body: 'One more thing' }, bearer);
  ok(refused.status === 409 && refused.body?.code === 21610 && fake.messages.length === 1, 'the next text to her is refused', JSON.stringify(refused));

  console.log('• delivery');
  const cb = { MessageSid: s1.body.sid, MessageStatus: 'delivered', To: CLIENT_E164, From: want, AccountSid: subSid };
  const d1 = await webhook(`twilioStatus?org=${org}`, cb, subToken);
  ok(d1.status === 200, 'a signed receipt is accepted', String(d1.status));
  const afterD = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164, 'messages', s1.body.sid))).data();
  ok(afterD?.status === 'delivered', 'the text reads delivered', afterD?.status);
  await webhook(`twilioStatus?org=${org}`, { ...cb, MessageStatus: 'sent' }, subToken);
  const afterLate = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164, 'messages', s1.body.sid))).data();
  ok(afterLate?.status === 'delivered', 'a late "sent" cannot undo "delivered"', afterLate?.status);
  const forgedCb = await webhook(`twilioStatus?org=${org}`, { ...cb, MessageStatus: 'failed' }, 'not-the-token');
  ok(forgedCb.status === 403, 'a forged receipt is refused');

  const usage = (await getDoc(doc(owner.db, 'orgs', org, 'usage', T.monthKey()))).data();
  ok(usage?.textsOut === 1 && usage?.segmentsOut === 1, 'the month counts one text', JSON.stringify(usage));

  L.stop();
  await terminate(owner.db); await deleteApp(owner.app);
} catch (e) {
  fail++; failures.push('the run threw: ' + (e?.stack || e));
  console.log('✗ threw', e);
}

twilioFake.close();
pushServer.close();
console.log(`\ntexting e2e: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
process.exit(0);
