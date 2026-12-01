// Owner-side operations on the live project, run from the owner's computer
// with the owner's own Firebase CLI login (no service-account key on disk).
//
//   node app/scripts/tools/ops.mjs orgs
//       every business: id, name, owner email, how many clients/jobs it has
//   node app/scripts/tools/ops.mjs invites --org <orgId> --people "Duk:cleaner,Chris,Ian:sales"
//       a join code + link for each person (same as Settings → Team → Add),
//       written to the screen and to crew-logins-<org>.txt
//
// --account <email> picks the CLI login (default collingwoodwindows@gmail.com).

import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { useCliLogin } from './cli-credential.mjs';

const require = createRequire(fileURLToPath(new URL('../../../functions/package.json', import.meta.url)));
const admin = require('firebase-admin');
const O = require('./lib/orgs.js');

const PROJECT = 'crewdocket';
const APP = 'https://app.crewdocket.com';

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[a.slice(2)] = next; i++; } else out[a.slice(2)] = true;
  }
  return out;
}

async function orgs(db) {
  // listDocuments also finds businesses whose top doc is missing (only subcollections).
  const refs = await db.collection('orgs').listDocuments();
  for (const ref of refs) {
    const d = await ref.get();
    const o = d.data() || {};
    if (!d.exists) { console.log(`${ref.id}  (no business doc — leftovers only)`); continue; }
    let email = '';
    try { email = o.ownerUid ? (await admin.auth().getUser(o.ownerUid)).email || '' : ''; } catch { email = '(no such user)'; }
    const [c, j] = await Promise.all(['clients', 'jobs'].map((x) => db.collection(`orgs/${d.id}/${x}`).count().get()));
    console.log(`${d.id}  ${String(o.name || o.businessName || JSON.stringify(Object.keys(o))).padEnd(32)} ${email.padEnd(32)} clients ${c.data().count}  jobs ${j.data().count}`);
  }
}

// The same business a signup makes (functions createOrg → lib/orgs.planOrg),
// for an existing login (e.g. the owner's Google account) that has none yet.
async function createBusiness(db, a) {
  const u = await admin.auth().getUserByEmail(a.email);
  if (u.customClaims && u.customClaims.org) throw new Error(`${a.email} is already in business ${u.customClaims.org}`);
  if (a['extra-file']) a.extra = (await import('node:fs')).readFileSync(a['extra-file'], 'utf8').replace(/^\uFEFF/, '');
  const extra = a.extra ? JSON.parse(a.extra) : null;   // checked before anything is written
  // A business half-made for this login (claims never set) is finished, not doubled.
  const prior = await db.collection('orgs').where('ownerUid', '==', u.uid).limit(1).get();
  let orgId;
  if (!prior.empty) {
    orgId = prior.docs[0].id;
    console.log(`Finishing ${orgId}, already made for this login.`);
  } else {
    const checked = O.validateSignup({ businessName: a.name, email: u.email, ownerName: a.owner || u.displayName || '', trade: a.trade || 'window-cleaning', phone: a.phone || '', timeZone: 'America/Toronto', password: '' }, { passwordless: true });
    if (checked.error) throw new Error('signup check: ' + checked.error);
    orgId = db.collection('orgs').doc().id;
    const plan = O.planOrg({ orgId, uid: u.uid, value: checked.value });
    const batch = db.batch();
    for (const [path, data] of plan.writes) batch.set(db.doc(path), data);
    await batch.commit();
  }
  if (extra) await db.doc(`orgs/${orgId}/meta/shared`).set({ settings: { business: extra } }, { merge: true });
  const key = (await db.doc(`orgs/${orgId}/members/${u.uid}`).get()).get('key');
  const claims = { org: orgId, role: 'owner', key };
  await admin.auth().setCustomUserClaims(u.uid, { ...(u.customClaims || {}), ...claims });
  console.log(`Ready: ${orgId} "${a.name}" owned by ${u.email} (claims ${JSON.stringify(claims)})`);
}

// Call one of our callables AS a business owner (their own account; the
// owner asked for it): a custom token → an ID token → the callable.
async function callAs(email, name, data) {
  const u = await admin.auth().getUserByEmail(email);
  const custom = await admin.auth().createCustomToken(u.uid);
  const key = 'AIzaSyAP5MOko5gJ6PDtPa0vkj8JBJqvJlHSpvk';   // the web app's public key (app/src/lib/env.js)
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: custom, returnSecureToken: true }) });
  const j = await r.json();
  if (!j.idToken) throw new Error('sign-in failed: ' + JSON.stringify(j.error || j));
  const res = await fetch(`https://us-central1-${PROJECT}.cloudfunctions.net/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${j.idToken}` }, body: JSON.stringify({ data }) });
  const out = await res.json();
  console.log(JSON.stringify(out));
}

async function orgDetail(db, id) {
  const ref = db.doc(`orgs/${id}`);
  const cols = await ref.listCollections();
  for (const c of cols) console.log(`  ${c.id}: ${(await c.count().get()).data().count}`);
  const members = await db.collection(`orgs/${id}/members`).get();
  for (const m of members.docs) console.log(`  member ${m.id} ${JSON.stringify(m.data()).slice(0, 160)}`);
  const sh = (await db.doc(`orgs/${id}/meta/shared`).get()).data();
  if (sh) console.log(`  shared.settings.business: ${JSON.stringify((sh.settings || {}).business || {}).slice(0, 200)}  roster ${(sh.crewRoster || []).length}`);
}

async function user(email) {
  const u = await admin.auth().getUserByEmail(email);
  console.log(`${u.uid}  ${u.email}  claims ${JSON.stringify(u.customClaims || {})}  providers ${u.providerData.map((p) => p.providerId).join(',')}  last sign-in ${u.metadata.lastSignInTime}`);
}

async function invites(db, org, people) {
  const rand = (n) => crypto.randomInt(n);
  const sharedRef = db.doc(`orgs/${org}/meta/shared`);
  const orgSnap = await db.doc(`orgs/${org}`).get();
  if (!orgSnap.exists) throw new Error(`No business ${org}`);
  const out = [];
  for (const raw of people) {
    const [name, roleIn] = raw.split(':').map((s) => s.trim());
    if (!name) continue;
    const res = await db.runTransaction(async (tx) => {
      const shared = (await tx.get(sharedRef)).data() || {};
      const members = await tx.get(db.collection(`orgs/${org}/members`));
      const memberKeys = members.docs.filter((d) => d.get('active') !== false).map((d) => d.get('key'));
      const planned = O.planInvite({ body: { name, role: roleIn || 'cleaner' }, roster: shared.crewRoster, memberKeys, callerRole: 'owner' });
      if (planned.error) return { name, error: planned.error };
      let code = null;
      for (let i = 0; i < 8 && !code; i++) {
        const c = O.makeCode(rand);
        const s = await tx.get(db.doc(`invites/${c}`));
        if (!s.exists || O.checkInvite(s.data()).error) code = c;
      }
      const now = Date.now();
      const link = O.makeLinkToken(rand);
      tx.set(db.doc(`invites/${code}`), {
        org, key: planned.value.key, name: planned.value.name, role: planned.value.role,
        link, createdBy: orgSnap.get('ownerUid') || 'ops', createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + O.INVITE_TTL_MS).toISOString()
      });
      if (planned.value.entry) tx.set(sharedRef, { crewRoster: O.withRosterEntry(shared.crewRoster, planned.value.entry) }, { merge: true });
      return { name: planned.value.name, role: planned.value.role, code, url: `${APP}/#/join?invite=${link}`, expires: new Date(now + O.INVITE_TTL_MS).toDateString() };
    });
    out.push(res);
  }
  const lines = out.map((r) => r.error ? `${r.name}: not made (${r.error})` : `${r.name} (${r.role})  code ${r.code}  ${r.url}  — good until ${r.expires}`);
  console.log(lines.join('\n'));
  const file = `crew-logins-${org}.txt`;
  writeFileSync(file, `CrewDocket logins — open ${APP} on the phone, tap "I have a code", enter the 6 digits (or just open the link).\nEach code works once and signs that phone in for good.\n\n${lines.join('\n')}\n`);
  console.log(`\nSaved ${file}`);
}

async function main() {
  const a = args(process.argv.slice(2));
  useCliLogin(a.account || 'collingwoodwindows@gmail.com');
  admin.initializeApp({ projectId: PROJECT });
  const db = admin.firestore();
  const cmd = a._[0];
  if (cmd === 'orgs') return orgs(db);
  if (cmd === 'call') return callAs(a.as, a._[1], a['data-file'] ? JSON.parse((await import('node:fs')).readFileSync(a['data-file'], 'utf8').replace(/^\uFEFF/, '')) : {});
  if (cmd === 'recent') {
    // Everything in a business touched in the last --min minutes (default 30), any collection.
    const since = Date.now() - (Number(a.min) || 30) * 60000;
    for (const col of await db.doc(`orgs/${a.org}`).listCollections()) {
      const snap = await col.get();
      for (const d of snap.docs) {
        const x = d.data();
        const t = [x.lastEditedAt, x.updatedAt, x.paidAt, x.createdAt, x.at, x.savedAt].map((v) => (v && v.toMillis ? v.toMillis() : Date.parse(v))).filter((n) => n > 0);
        if (t.some((n) => n >= since)) console.log(`${col.id}/${d.id}  ${JSON.stringify(x).slice(0, 700)}`);
      }
    }
    return;
  }
  if (cmd === 'unpay') {
    // Put jobs + their invoices back to how they were in the CWC export
    // (payment fields only). --jobs 1,2 --export <cwc-data.json>
    const FieldValue = admin.firestore.FieldValue;
    const src = JSON.parse((await import('node:fs')).readFileSync(a.export, 'utf8'));
    const PAY = ['paid', 'payStatus', 'payMethod', 'paidAt', 'paidBy', 'cashCollector', 'cashCollectedBy', 'chase'];
    for (const id of String(a.jobs).split(',').map(Number)) {
      const job = src.jobs.find((j) => j.id === id);
      const inv = src.invoices.find((i) => i.jobId === id);
      for (const [path, orig] of [[`orgs/${a.org}/jobs/${id}`, job], inv ? [`orgs/${a.org}/invoices/${inv.id}`, inv] : null].filter(Boolean)) {
        const upd = {};
        for (const k of PAY) upd[k] = orig && k in orig ? orig[k] : FieldValue.delete();
        await db.doc(path).update(upd);
        console.log(`restored ${path}: ${JSON.stringify(Object.fromEntries(PAY.filter((k) => orig && k in orig).map((k) => [k, orig[k]])))}`);
      }
    }
    return;
  }
  if (cmd === 'doc') { console.log(JSON.stringify((await db.doc(a._[1]).get()).data() || null, null, 1)); return; }
  if (cmd === 'create-business') return createBusiness(db, a);
  if (cmd === 'org') return orgDetail(db, a._[1]);
  if (cmd === 'user') { for (const e of a._.slice(1)) await user(e).catch((x) => console.log(e, x.message)); return; }
  if (cmd === 'invites') {
    if (!a.org || !a.people) throw new Error('invites needs --org and --people');
    return invites(db, a.org, String(a.people).split(','));
  }
  console.error('commands: orgs | invites --org <id> --people "Name[:role],…"');
  process.exit(2);
}

main().then(() => process.exit(0)).catch((e) => { console.error('ops failed:', e.message); process.exit(1); });
