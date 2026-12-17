// The practice copy for Cullen HQ. Real customers are never texted from here.
//
//   node rehearsal.mjs setup [from] [to]   copy jobs in that range (default this
//                                          week + next) with their clients and
//                                          real text history into the sandbox,
//                                          phone numbers swapped for fake ones
//   node rehearsal.mjs on | off            rehearsal mode (agent sees only the sandbox)
//   node rehearsal.mjs reply "<name>" "<text>"   a customer texts back
//   node rehearsal.mjs status              sandbox jobs and waiting cards
//   node rehearsal.mjs teardown            delete the sandbox and its cards
import { db, uid, hqRef, SANDBOX } from './lib/fire.mjs';

const REAL = 'YbX6PFH0WMQd6O6yIYX5';
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const fake = (i) => `+1555010${String(1000 + i).slice(-4)}`;
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });

async function wipe(path) {
  const s = await db.collection(path).get();
  for (let i = 0; i < s.docs.length; i += 400) {
    const b = db.batch(); s.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref)); await b.commit();
  }
}

async function setup(from = day(-7), to = day(10)) {
  const u = await uid();
  await db.doc(`orgs/${SANDBOX}`).set({ name: 'Rehearsal (practice copy of Collingwood Window Cleaning)', ownerUid: u, trade: 'window-cleaning', sandbox: true, createdAt: new Date().toISOString() });
  for (const c of ['jobs', 'clients', 'ambientThreads']) await wipe(`orgs/${SANDBOX}/${c}`);
  const jobs = (await db.collection(`orgs/${REAL}/jobs`).where('date', '>=', from).where('date', '<=', to).get()).docs.map((d) => d.data());
  const clientIds = [...new Set(jobs.map((j) => j.clientId).filter((x) => x != null))];
  const clients = [];
  for (const id of clientIds) { const s = await db.doc(`orgs/${REAL}/clients/${id}`).get(); if (s.exists) clients.push(s.data()); }
  const threads = (await db.collection(`orgs/${REAL}/ambientThreads`).get()).docs;
  const swap = new Map();
  let b = db.batch();
  clients.forEach((c, i) => {
    const f = fake(i);
    swap.set(last10(c.phone || c._phone), f);
    b.set(db.doc(`orgs/${SANDBOX}/clients/${c.id}`), { ...c, phone: f, _phone: f, phoneE164: f, email: '' });
  });
  for (const j of jobs) b.set(db.doc(`orgs/${SANDBOX}/jobs/${j.id}`), j);
  let n = 0;
  for (const t of threads) {
    const f = swap.get(last10(t.get('phone')));
    if (!f) continue;
    const c = clients.find((x) => last10(x.phone || x._phone) === last10(t.get('phone')));
    b.set(db.doc(`orgs/${SANDBOX}/ambientThreads/${t.id}`), { ...t.data(), phone: f, title: c?.name || t.get('title'), clientId: c?.id ?? null, pickup: null });
    n++;
  }
  // Clients with jobs but no text history yet still get an (empty) conversation.
  clients.forEach((c, i) => {
    if ([...threads].some((t) => last10(t.get('phone')) === last10(c.phone || c._phone))) return;
    b.set(db.doc(`orgs/${SANDBOX}/ambientThreads/sb-${c.id}`), { app: 'com.apple.MobileSMS', title: c.name, phone: fake(i), clientId: c.id, msgs: [], updatedAt: 0 });
  });
  const counters = await db.doc(`orgs/${REAL}/meta/counters`).get();
  b.set(db.doc(`orgs/${SANDBOX}/meta/counters`), counters.exists ? counters.data() : {});
  await b.commit();
  console.log(`Sandbox ready: ${jobs.length} jobs ${from} to ${to}, ${clients.length} clients, ${n} real conversations copied (numbers swapped).`);
}

async function mode(on) {
  await (await hqRef()).collection('state').doc('settings').set({ rehearsal: on, rehearsalAt: Date.now() }, { merge: true });
  console.log(`Rehearsal mode ${on ? 'ON: the agent sees only the sandbox; texts go to your phone' : 'OFF: real businesses'}.`);
}

async function reply(name, text) {
  const s = await db.collection(`orgs/${SANDBOX}/ambientThreads`).get();
  const t = s.docs.find((d) => String(d.get('title') || '').toLowerCase().includes(name.toLowerCase()));
  if (!t) throw new Error(`No sandbox conversation for "${name}"`);
  await t.ref.update({ msgs: [...(t.get('msgs') || []), { me: false, sender: t.get('title'), text, ts: Date.now() }], updatedAt: Date.now() });
  console.log(`${t.get('title')} texted: ${text}`);
}

async function status() {
  const jobs = (await db.collection(`orgs/${SANDBOX}/jobs`).get()).docs.map((d) => d.data()).sort((a, b) => (a.date + a.time < b.date + b.time ? -1 : 1));
  jobs.forEach((j) => console.log(`${j.date} ${j.time}  #${j.id}  ${j.clientName}  $${j.total}  ${j.status}${j.lastEditedBy === 'Cullen HQ' ? '  (changed by HQ)' : ''}`));
  const cards = (await (await hqRef()).collection('approvals').get()).docs.map((d) => d.data()).filter((c) => c.org === SANDBOX);
  console.log(`\nCards: ${cards.map((c) => `${c.status}:${c.title}`).join(' | ') || 'none'}`);
}

async function teardown() {
  for (const c of ['jobs', 'clients', 'ambientThreads']) await wipe(`orgs/${SANDBOX}/${c}`);
  await db.doc(`orgs/${SANDBOX}/meta/counters`).delete().catch(() => {});
  await db.doc(`orgs/${SANDBOX}`).delete();
  const cards = (await (await hqRef()).collection('approvals').get()).docs.filter((d) => d.get('org') === SANDBOX);
  for (const d of cards) await d.ref.delete();
  await mode(false);
  console.log('Sandbox removed.');
}

const [cmd, a, b2] = process.argv.slice(2);
const run = { setup: () => setup(a, b2), on: () => mode(true), off: () => mode(false), reply: () => reply(a, b2), status, teardown }[cmd];
if (!run) { console.log('setup | on | off | reply "<name>" "<text>" | status | teardown'); process.exit(1); }
run().then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
