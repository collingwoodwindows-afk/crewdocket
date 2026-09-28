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

import http from 'node:http';
import { createRequire } from 'node:module';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, collection, terminate } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
import { createDataLayer } from '../src/lib/data/layer.js';
import { firestoreBackend } from '../src/lib/data/backends.js';
import { nextId } from '../src/lib/data/core.js';

const require = createRequire(import.meta.url);
const T = require('../../functions/lib/texting.js');

const PROJECT = 'demo-crewdocket';
const FN = `http://127.0.0.1:5001/${PROJECT}/us-central1`;
const MASTER = { sid: 'ACe2e0000000000000000000000000000', token: 'e2e-master-token-not-real-000000' };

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
const fake = { subs: new Map(), numbers: [], messages: [], seq: 0 };
const hex = (n) => (fake.seq++).toString(16).padStart(n, '0');
function json(res, status, body) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const auth = req.headers.authorization || '';
    if (auth !== 'Basic ' + Buffer.from(`${MASTER.sid}:${MASTER.token}`).toString('base64')) return json(res, 401, { code: 20003, message: 'Authenticate' });
    const url = new URL(req.url, 'http://fake');
    const form = new URLSearchParams(raw);
    const p = url.pathname.replace('/2010-04-01', '');
    let m;
    if (req.method === 'POST' && p === '/Accounts.json') {
      const sid = 'AC' + hex(32);
      const token = 'subtok' + hex(26);
      fake.subs.set(sid, { sid, token, name: form.get('FriendlyName') });
      return json(res, 201, { sid, auth_token: token, friendly_name: form.get('FriendlyName'), status: 'active' });
    }
    if (req.method === 'GET' && (m = p.match(/^\/Accounts\/([^/]+)\.json$/))) {
      const s = fake.subs.get(m[1]);
      return s ? json(res, 200, { sid: s.sid, auth_token: s.token, status: 'active' }) : json(res, 404, { code: 20404, message: 'not found' });
    }
    if (req.method === 'GET' && /\/AvailablePhoneNumbers\/CA\/Local\.json$/.test(p)) {
      const ac = url.searchParams.get('AreaCode') || '705';
      return json(res, 200, { available_phone_numbers: [1, 2, 3].map((i) => ({ phone_number: `+1${ac}555010${i}`, locality: 'Riverbend', region: 'ON' })) });
    }
    if (req.method === 'POST' && (m = p.match(/^\/Accounts\/([^/]+)\/IncomingPhoneNumbers\.json$/))) {
      if (!fake.subs.has(m[1])) return json(res, 404, { code: 20404, message: 'no such account' });
      const n = { sid: 'PN' + hex(32), phone_number: form.get('PhoneNumber'), sms_url: form.get('SmsUrl'), account: m[1] };
      fake.numbers.push(n);
      return json(res, 201, n);
    }
    if (req.method === 'POST' && (m = p.match(/^\/Accounts\/([^/]+)\/Messages\.json$/))) {
      const msg = { sid: 'SM' + hex(32), account: m[1], from: form.get('From'), to: form.get('To'), body: form.get('Body'), cb: form.get('StatusCallback'), status: 'queued', num_segments: '1' };
      fake.messages.push(msg);
      return json(res, 201, msg);
    }
    return json(res, 404, { code: 20404, message: `fake Twilio has no ${req.method} ${p}` });
  });
});
await new Promise((r) => server.listen(8765, '127.0.0.1', r));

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

  console.log('• reply');
  const inbound = { From: CLIENT_E164, To: want, Body: 'Thursday works, gate is open', MessageSid: 'SM' + 'c'.repeat(32), AccountSid: subSid, NumMedia: '0' };
  const in1 = await webhook('twilioInbound', inbound, subToken);
  ok(in1.status === 200 && in1.text.includes('<Response>'), 'a signed reply is accepted', `${in1.status} ${in1.text}`);
  const inMsg = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164, 'messages', inbound.MessageSid))).data();
  ok(inMsg?.direction === 'in' && inMsg?.body === inbound.Body && inMsg?.org === org, 'it lands in the conversation', JSON.stringify(inMsg));
  const t2 = (await getDoc(doc(owner.db, 'orgs', org, 'threads', CLIENT_E164))).data();
  ok(t2?.lastMsgDirection === 'in' && t2?.unread?.any === 1, 'the conversation shows it unread');
  const forged = await webhook('twilioInbound', { ...inbound, MessageSid: 'SM' + 'd'.repeat(32) }, subToken, { sig: 'forged' });
  ok(forged.status === 403, 'a forged webhook is refused', String(forged.status));
  const foreign = await webhook('twilioInbound', { ...inbound, MessageSid: 'SM' + 'e'.repeat(32), AccountSid: 'AC' + '9'.repeat(32) }, subToken);
  ok(foreign.status === 403, 'a webhook claiming another account is refused', String(foreign.status));
  await webhook('twilioInbound', inbound, subToken);
  const msgs = await getDocs(collection(owner.db, 'orgs', org, 'threads', CLIENT_E164, 'messages'));
  ok(msgs.size === 2, 'a Twilio retry is not a second message', String(msgs.size));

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

server.close();
console.log(`\ntexting e2e: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
process.exit(0);
