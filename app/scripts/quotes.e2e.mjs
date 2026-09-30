// A customer answering a quote, end to end, on the emulators.
//
//   firebase emulators:exec --only auth,firestore,functions --project demo-crewdocket \
//     "node app/scripts/quotes.e2e.mjs"
//
// (or run it against emulators you already started). Two businesses, each
// with a quote numbered 1001 — the collision every new business has. A
// customer accepts one through its share link: the right business's quote
// flips, the other's does not, the office's phone is buzzed once, the figure
// recorded is the figure the page showed. Then the refusals: no name, a made-
// up link, a price edited after sending, an expired quote, a second answer.
// A decline, and a bundle link.

import { createRequire } from 'node:module';
import https from 'node:https';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, terminate } from 'firebase/firestore';

const require = createRequire(import.meta.url);
const Q = require('../../functions/lib/quotes.js');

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
const certDir = mkdtempSync(join(tmpdir(), 'cd-quote-push-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(certDir, 'k.pem'),
  '-out', join(certDir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
const pushServer = https.createServer({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (req, res) => {
  req.on('data', () => {});
  req.on('end', () => { pushed.push(req.url); res.writeHead(201); res.end(); });
});
await new Promise((r) => pushServer.listen(8768, '127.0.0.1', r));

// ─── helpers ───────────────────────────────────────────────────────────────
let seq = 0;
function device() {
  const app = initializeApp({ apiKey: 'demo', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` }, `q${++seq}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const db = initializeFirestore(app, {});
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return { app, auth, db };
}
async function post(name, body, headers = {}) {
  const res = await fetch(`${FN}/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, ...headers }, body: JSON.stringify(body) });
  let j = null; try { j = await res.json(); } catch { /* not json */ }
  return { status: res.status, body: j, headers: res.headers };
}
const accept = (body) => post('quoteAccept', body);
const suffix = () => crypto.randomBytes(8).toString('hex');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
const daysFrom = (n) => { const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Sign a business up and sign its owner in. */
async function business(profile) {
  const r = await post('createOrg', profile);
  const d = device();
  await signInWithEmailAndPassword(d.auth, profile.email, profile.password);
  await d.auth.currentUser.getIdToken(true);
  return { org: r.body?.org, ...d };
}
/** Save a quote and its share link the way the app does. */
async function sendQuote(b, q, token = `quote_${String(q.num).padStart(4, '0')}_${suffix()}`) {
  await setDoc(doc(b.db, 'orgs', b.org, 'quotes', String(q.num)), q);
  const grand = Q.computeQuoteMoney(q, {}).total;
  await setDoc(doc(b.db, 'publicShares', token), {
    org: b.org, num: q.num, clientName: q.clientName || '', items: q.items, grand,
    depositPct: q.depositPct || 0, includeHst: q.includeHst !== false, date: q.date, expires: q.expires || '', status: 'sent'
  });
  return { token, grand };
}
const quoteDoc = async (b, num) => (await getDoc(doc(b.db, 'orgs', b.org, 'quotes', String(num)))).data();

const run = Date.now().toString(36);
const A = { businessName: 'Harbour Window Co', ownerName: 'Sasha Reid', email: `sasha.q.${run}@example.com`, password: 'squeegee-2026', trade: 'window-cleaning', phone: '705-555-0100' };
const B = { businessName: 'Ridgeline Gutters', ownerName: 'Jordan Blake', email: `jordan.q.${run}@example.com`, password: 'downspout-2026', trade: 'gutters', phone: '705-555-0199' };

const line = (description, qty, rate) => ({ description, qty, rate, amount: qty * rate });
const tier = (t, rate, on) => ({ description: `${t} package`, qty: 1, tier: t, optRate: rate, rate: on ? rate : 0, amount: on ? rate : 0, _key: 'k-' + t });
const addOn = (description, rate, key) => ({ description, qty: 1, optional: true, optRate: rate, selected: false, rate: 0, amount: 0, _key: key, key });

try {
  console.log('• two businesses, both with quote #1001');
  const a = await business(A);
  const b = await business(B);
  ok(!!a.org && !!b.org && a.org !== b.org, 'two businesses sign up');

  const qa = {
    id: 1001, num: 1001, status: 'sent', clientName: 'Dana Whitfield', date: today, expires: daysFrom(30), includeHst: true, depositPct: 25,
    selectedTier: 'good', items: [tier('good', 300, true), tier('better', 420, false), tier('best', 560, false), addOn('Screen wash', 45, 'screens')]
  };
  const qb = { id: 1001, num: 1001, status: 'sent', clientName: 'Morgan Lee', date: today, includeHst: true, items: [line('Gutter clean', 1, 180)] };
  const sa = await sendQuote(a, qa);
  const sb = await sendQuote(b, qb);

  console.log('• the office phone');
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const sub = { endpoint: 'https://127.0.0.1:8768/push/sasha', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  const reg = await post('registerPush', { action: 'subscribe', sub, categories: null, quiet: { start: '00:00', end: '00:00' } },
    { Authorization: 'Bearer ' + await a.auth.currentUser.getIdToken() });
  ok(reg.status === 200, "Sasha's phone signs up for notifications", JSON.stringify(reg.body));

  console.log('• refusals before anything is read');
  const noName = await accept({ token: sa.token, decision: 'accept', name: '  ' });
  ok(noName.status === 400 && noName.body?.code === 'name-required', 'accepting needs a name', JSON.stringify(noName.body));
  const badShape = await accept({ token: 'inv_0001_abc', decision: 'accept', name: 'X' });
  ok(badShape.status === 400 && badShape.body?.code === 'bad-token', 'an invoice link cannot accept anything');
  const unknown = await accept({ token: 'quote_1001_' + suffix(), decision: 'accept', name: 'X' });
  ok(unknown.status === 404 && unknown.body?.code === 'bad-token', 'a made-up link is refused', JSON.stringify(unknown.body));
  const garbage = await accept({ token: sa.token, decision: 'yes please', name: 'Dana' });
  ok(garbage.status === 400 && garbage.body?.code === 'bad-decision', 'only accept or decline');
  // (Whether another website gets a CORS pass cannot be seen here: the
  // functions emulator wraps every function in its own allow-all CORS.
  // functions/test/http.test.cjs pins the function's own answer.)
  const pre = await fetch(`${FN}/quoteAccept`, { method: 'OPTIONS', headers: { Origin: APP_ORIGIN, 'Access-Control-Request-Method': 'POST' } });
  ok(pre.status === 204 && pre.headers.get('access-control-allow-origin') === APP_ORIGIN, "the app's own page gets its preflight");

  console.log('• the page showed a different figure');
  const wrongFigure = await accept({ token: sa.token, decision: 'accept', name: 'Dana Whitfield', selection: { tier: 'best', grand: 123.45 } });
  ok(wrongFigure.status === 409 && wrongFigure.body?.code === 'price-changed', 'refused: the recorded total would not be what they read', JSON.stringify(wrongFigure.body));
  ok(wrongFigure.body?.message?.includes('Call or text Sasha at 705-555-0100'), 'the refusal names Sasha and her number', wrongFigure.body?.message);
  ok(await until(() => pushed.length === 1), "Sasha's phone is told a customer hit a wall", JSON.stringify(pushed));
  ok((await quoteDoc(a, 1001)).status === 'sent', 'nothing flipped');

  console.log('• Dana accepts the Best package with screens');
  const want = Q.computeQuoteMoney(qa, { tier: 'best', addOns: ['screens'] });
  const yes = await accept({ token: sa.token, decision: 'accept', name: 'Dana Whitfield', addOns: ['screens', 'free-roof'], selection: { tier: 'best', grand: want.total } });
  ok(yes.status === 200 && yes.body?.ok && yes.body.status === 'accepted' && !yes.body.already, 'accepted', JSON.stringify(yes.body));
  ok(yes.body?.total === want.total && yes.body?.deposit === want.deposit && yes.body?.balance === want.balance,
    `the recorded figures are the page's: $${want.total} (deposit $${want.deposit})`, JSON.stringify(yes.body));
  ok(yes.body?.depositUrl === null, 'no payment link is promised');
  const qaAfter = await quoteDoc(a, 1001);
  ok(qaAfter.status === 'accepted' && qaAfter.acceptedBy === 'Dana Whitfield' && qaAfter.acceptedVia === 'share-link', 'the quote reads accepted, signed by Dana', JSON.stringify(qaAfter));
  ok(qaAfter.acceptedTier === 'best' && JSON.stringify(qaAfter.acceptedOptions) === '["screens"]' && qaAfter.acceptedTotal === want.total && qaAfter.depositDue === want.deposit,
    'it records the package, the add-on (not the made-up one) and the figures', JSON.stringify(qaAfter));
  const shareAfter = (await getDoc(doc(a.db, 'publicShares', sa.token))).data();
  ok(shareAfter.status === 'accepted' && shareAfter.acceptedBy === 'Dana Whitfield', "the customer's link shows it settled");
  ok((await quoteDoc(b, 1001)).status === 'sent', "the OTHER business's quote #1001 is untouched");
  ok(await until(() => pushed.length === 2), "Sasha's phone is buzzed", JSON.stringify(pushed));

  console.log('• a second tap');
  const again = await accept({ token: sa.token, decision: 'accept', name: 'Dana Whitfield' });
  ok(again.status === 200 && again.body?.already === true, 'a double-tap is "already accepted", not an error', JSON.stringify(again.body));
  const change = await accept({ token: sa.token, decision: 'decline', name: 'Dana Whitfield' });
  ok(change.status === 409 && change.body?.code === 'settled', 'an accepted quote cannot then be declined from the link');
  await settle(800);
  ok(pushed.length === 2, 'no second buzz', String(pushed.length));

  console.log('• the other business: edited after sending, expired, declined');
  await updateDoc(doc(b.db, 'orgs', b.org, 'quotes', '1001'), { items: [line('Gutter clean', 1, 180), line('Guards', 1, 240)] });
  const edited = await accept({ token: sb.token, decision: 'accept', name: 'Morgan Lee' });
  ok(edited.status === 409 && edited.body?.code === 'price-changed', 'a quote edited after its link went out cannot be accepted at the old figure', JSON.stringify(edited.body));
  ok(edited.body?.message?.includes('Call or text Jordan at 705-555-0199'), "…and the customer is pointed at Jordan, not Sasha", edited.body?.message);

  const qExpired = { id: 1002, num: 1002, status: 'sent', clientName: 'Pat Doyle', date: daysFrom(-60), expires: daysFrom(-1), includeHst: true, items: [line('Gutter clean', 1, 150)] };
  const sExpired = await sendQuote(b, qExpired);
  const late = await accept({ token: sExpired.token, decision: 'accept', name: 'Pat Doyle' });
  ok(late.status === 409 && late.body?.code === 'expired', 'an expired quote asks for a refresh', JSON.stringify(late.body));

  const qNo = { id: 1003, num: 1003, status: 'sent', clientName: 'Ali Chen', date: today, includeHst: true, items: [line('Gutter clean', 1, 210)] };
  const sNo = await sendQuote(b, qNo);
  const no = await accept({ token: sNo.token, decision: 'decline', name: 'Ali Chen', reason: 'competitor', note: 'Went with my brother-in-law' });
  ok(no.status === 200 && no.body?.status === 'declined', 'a decline is recorded', JSON.stringify(no.body));
  const noDoc = await quoteDoc(b, 1003);
  ok(noDoc.status === 'declined' && noDoc.declineReason === 'competitor' && noDoc.declineNote === 'Went with my brother-in-law', '…with the reason and note');
  const no2 = await accept({ token: sNo.token, decision: 'decline', name: 'Ali Chen' });
  ok(no2.status === 200 && no2.body?.already === true, 'declining twice is fine');

  console.log('• a bundle link');
  const qb4 = { id: 1004, num: 1004, status: 'sent', clientName: 'Morgan Lee', date: today, includeHst: true, items: [line('Downspout flush', 4, 15)] };
  await setDoc(doc(b.db, 'orgs', b.org, 'quotes', '1004'), qb4);
  const bundleToken = 'bundle_7_' + suffix();
  await setDoc(doc(b.db, 'publicShares', bundleToken), { org: b.org, kind: 'bundle', quotes: [{ num: 1004, grand: Q.computeQuoteMoney(qb4, {}).total, status: 'sent' }] });
  const which = await accept({ token: bundleToken, decision: 'accept', name: 'Morgan Lee' });
  ok(which.status === 400 && which.body?.code === 'bad-quote', 'a bundle answer must say which quote');
  const notIn = await accept({ token: bundleToken, decision: 'accept', name: 'Morgan Lee', num: 1003 });
  ok(notIn.status === 400, 'a quote that is not in the bundle is refused');
  const fromBundle = await accept({ token: bundleToken, decision: 'accept', name: 'Morgan Lee', num: 1004 });
  ok(fromBundle.status === 200 && fromBundle.body?.total === 67.8, 'accepted from the bundle', JSON.stringify(fromBundle.body));
  const bundleAfter = (await getDoc(doc(b.db, 'publicShares', bundleToken))).data();
  ok(bundleAfter.quotes[0].status === 'accepted' && bundleAfter.quotes.length === 1, "the bundle's copy reads accepted");

  console.log('• one business cannot answer for another');
  const squat = 'quote_1001_' + suffix();
  await setDoc(doc(b.db, 'publicShares', squat), { org: b.org, num: 1001, grand: 1 });
  const cross = await accept({ token: squat, decision: 'decline', name: 'Mallory' });
  ok((await quoteDoc(a, 1001)).status === 'accepted', "a share in business B can never touch business A's quote", JSON.stringify(cross.body));

  console.log('• the customer opens their link (shareViewed)');
  const viewed = (n) => ({ id: n, num: n, status: 'sent', clientName: 'Riley Chen', contactName: 'Riley Chen', date: today, includeHst: true, items: [line('Gutter clean', 1, 180)] });
  const { token: vt } = await sendQuote(b, viewed(1005));
  const v1 = await post('shareViewed', { token: vt });
  const afterV = await quoteDoc(b, 1005);
  ok(v1.status === 200 && v1.body?.recorded === 1 && afterV.status === 'viewed' && !!afterV.viewedAt && afterV.viewCount === 1,
    'opening a sent quote moves it to Viewed and stamps it', JSON.stringify({ res: v1.body, status: afterV.status, viewCount: afterV.viewCount }));
  const v2 = await post('shareViewed', { token: vt });
  ok(v2.status === 200 && v2.body?.recorded === 0 && (await quoteDoc(b, 1005)).viewCount === 1, 'a refresh right after is the same look');
  const settled = { ...viewed(1006), status: 'accepted', acceptedAt: new Date().toISOString() };
  const { token: st } = await sendQuote(b, settled);
  await post('shareViewed', { token: st });
  const settledAfter = await quoteDoc(b, 1006);
  ok(settledAfter.status === 'accepted' && !settledAfter.viewedAt, 'an accepted quote is left alone');
  const madeUp = await post('shareViewed', { token: 'quote_9999_' + suffix() });
  ok(madeUp.status === 404 && madeUp.body?.ok === false, 'a made-up link records nothing');
  const junk = await post('shareViewed', { token: '../orgs/x' });
  ok(junk.status === 400, 'a malformed token is refused before any read');
  const invTok = 'inv_1001_' + suffix();
  await setDoc(doc(b.db, 'orgs', b.org, 'invoices', '1001'), { id: 1001, num: 1001, total: 80, paid: false, date: today });
  await setDoc(doc(b.db, 'publicShares', invTok), { org: b.org, num: 1001, total: 80, grand: 84 });
  const vi = await post('shareViewed', { token: invTok });
  const invAfter = (await getDoc(doc(b.db, 'orgs', b.org, 'invoices', '1001'))).data();
  ok(vi.body?.recorded === 1 && !!invAfter.viewedAt && invAfter.viewCount === 1 && invAfter.status === undefined, 'an invoice records being opened', JSON.stringify(vi.body));

  for (const d of [a, b]) { await terminate(d.db); await deleteApp(d.app); }
} catch (e) {
  fail++; failures.push('the run threw: ' + (e?.stack || e));
  console.log('✗ threw', e);
}

pushServer.close();
console.log(`\nquotes e2e: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
process.exit(0);
