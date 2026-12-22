// Two quiet helpers that run inside the agent:
//  1. Phone alerts: when new cards land, one push to Sam's phone (never during quiet hours).
//  2. Payment reminders: once a day, invoices 14+ days unpaid become drafted reminder texts.
//     Drafts only. Each one is a card Sam sends or skips, like everything else in HQ.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const webpush = createRequire(import.meta.url)('web-push');
import { db, businesses, rehearsal } from './fire.mjs';
import { toHandle } from './act.mjs';

const WORK = path.join(os.homedir(), '.cullen-hq');
const log = (...a) => console.log(new Date().toISOString(), ...a);
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const tzNow = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Toronto' }));
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const cleanTitle = (t) => String(t || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();

// ── Phone alerts ─────────────────────────────────────────────────────────
function vapid() {
  const f = path.join(WORK, 'vapid.json');
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 });
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

function quiet(settings = {}, d = tzNow()) {
  if (settings.quietHours === false) return false;
  const hm = (s, dflt) => { const [h, m] = String(s || dflt).split(':').map(Number); return h * 60 + (m || 0); };
  const start = hm(settings.quietStart, '20:30'), end = hm(settings.quietEnd, '08:00'), mins = d.getHours() * 60 + d.getMinutes();
  return start > end ? (mins >= start || mins < end) : (mins >= start && mins < end);
}

export async function pushAll(HQ, payload) {
  const subs = await HQ.collection('push').get();
  let sent = 0;
  for (const d of subs.docs) {
    try { await webpush.sendNotification(d.get('sub'), JSON.stringify(payload)); sent++; }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await d.ref.delete(); else log('push', e.statusCode || e.message); }
  }
  return sent;
}

export async function startPush(HQ) {
  const k = vapid();
  webpush.setVapidDetails('mailto:collingwoodwindows@gmail.com', k.publicKey, k.privateKey);
  await HQ.collection('state').doc('pushkey').set({ publicKey: k.publicKey, at: Date.now() });
  let pending = [], timer = null, held = 0;
  const flush = async () => {
    const cards = pending; pending = [];
    if (!cards.length) return;
    const settings = (await HQ.collection('state').doc('settings').get()).data() || {};
    if (quiet(settings)) { held += cards.length; return; }        // cards wait in the app; one note in the morning
    const title = cards.length === 1 ? cleanTitle(cards[0].title) : `${cards.length} things need you`;
    const body = cards.length === 1 ? (cards[0].why || 'Tap to look it over.') : cards.slice(0, 3).map((c) => cleanTitle(c.title)).join(', ') + (cards.length > 3 ? ` and ${cards.length - 3} more` : '');
    const n = await pushAll(HQ, { title, body, url: './#/approvals', tag: 'cards' });
    log('push', title, '→', n);
  };
  HQ.collection('approvals').where('createdAt', '>', Date.now()).onSnapshot((s) => {
    const added = s.docChanges().filter((c) => c.type === 'added' && c.doc.get('status') === 'waiting');
    if (!added.length) return;
    pending.push(...added.map((c) => c.doc.data()));
    clearTimeout(timer); timer = setTimeout(() => flush().catch((e) => log('push', e.message)), 20 * 1000);   // one alert per burst
  }, (e) => log('push watch', e.message));
  // Morning: if cards came in overnight, say so once quiet hours end.
  setInterval(async () => {
    try {
      if (!held) return;
      const settings = (await HQ.collection('state').doc('settings').get()).data() || {};
      if (quiet(settings)) return;
      const waiting = (await HQ.collection('approvals').where('status', '==', 'waiting').get()).size;
      held = 0;
      if (waiting) await pushAll(HQ, { title: `Good morning. ${waiting} ${waiting === 1 ? 'thing needs' : 'things need'} you`, body: 'They came in overnight. Nothing went out.', url: './#/approvals', tag: 'cards' });
    } catch (e) { log('push morning', e.message); }
  }, 5 * 60 * 1000);
  // A test the app can ask for (state/pushtest written by the app).
  HQ.collection('state').doc('pushtest').onSnapshot(async (d) => {
    const at = d.get('at');
    if (!at || Date.now() - at > 60 * 1000 || d.get('done')) return;
    const n = await pushAll(HQ, { title: 'HQ alerts are on', body: 'You’ll get one alert when new cards come in. None during quiet hours.', url: './#/agents', tag: 'test' });
    log('push test →', n);
  }, (e) => log('pushtest watch', e.message));
}

// ── Payment reminders ────────────────────────────────────────────────────
const SKIP_DAYS = 10;        // don't remind the same invoice again for this long
const MAX_PER_DAY = 4;
const OLDEST = '2026-10-01'; // older invoices came over from the old app and their paid flags aren't reliable

function first(name) { const n = cleanTitle(name).split(' ')[0]; return n && !/^\d/.test(n) ? n[0].toUpperCase() + n.slice(1) : 'there'; }
function day(iso) { return new Date(iso + 'T12:00:00').toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }); }

export async function reminders(HQ, { force = false } = {}) {
  if (await rehearsal()) return 0;
  const hour = tzNow().getHours();
  if (!force && (hour < 10 || hour > 16)) return 0;
  const ref = HQ.collection('state').doc('reminders');
  const seen = (await ref.get()).data() || {};
  if (!force && seen.lastRun === today()) return 0;
  let made = 0;
  for (const b of await businesses()) {
    if (b.org === 'hq-rehearsal') continue;
    const org = db.collection('orgs').doc(b.org);
    // The business's own connected link address, when CrewDocket has it live.
    const own = await db.collection('linkDomains').where('org', '==', b.org).where('live', '==', true).limit(1).get();
    const linkBase = own.empty ? 'https://app.crewdocket.com' : `https://${own.docs[0].id}`;
    const [inv, clients, threads, waiting] = await Promise.all([
      org.collection('invoices').get(), org.collection('clients').get(),
      org.collection('ambientThreads').where('updatedAt', '>', Date.now() - 7 * 864e5).get(),
      HQ.collection('approvals').where('status', '==', 'waiting').get()
    ]);
    const byClient = new Map(clients.docs.map((d) => [String(d.get('id') ?? d.id), d.data()]));
    const recent = new Set(threads.docs.filter((d) => (d.get('msgs') || []).some((m) => m.me && m.ts > Date.now() - 5 * 864e5)).map((d) => last10(d.get('phone') || d.get('title'))));
    const pendingPhones = new Set(waiting.docs.map((d) => last10(d.get('text')?.phone)));
    const list = inv.docs.map((d) => d.data())
      .filter((i) => i.paid !== true && i.payStatus !== 'paid' && !/void/i.test(i.payStatus || ''))
      .filter((i) => String(i.date || '') >= OLDEST)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    for (const i of list) {
      if (made >= MAX_PER_DAY) break;
      const owed = Number(i.balance ?? i.grand ?? i.total) || 0;
      const age = Math.floor((Date.now() - new Date(String(i.date).slice(0, 10) + 'T12:00:00').getTime()) / 864e5);
      if (owed <= 0 || age < 14) continue;
      const key = `${b.org}:${i.id}`;
      if (seen[key] && Date.now() - seen[key] < SKIP_DAYS * 864e5) continue;
      const c = byClient.get(String(i.clientId)) || {};
      const phone = c.phone;
      if (!phone || recent.has(last10(phone)) || pendingPhones.has(last10(phone))) continue;   // already talking to them
      const out = (await org.collection('leads').where('_phone', '==', toHandle(phone)).get()).docs.some((d) => d.get('smsOptOut'));
      if (out) continue;
      const what = String(i.items?.[0]?.description || i.notes || 'windows').toLowerCase();
      // Only link a share that actually exists: a shareId can be stamped on an
      // invoice before its public page was ever published, and a dead link in
      // a payment reminder is worse than none.
      const live = i.shareId ? (await db.doc('publicShares/' + i.shareId).get()).exists : false;
      const link = live ? ` Here's the invoice: ${linkBase}/s/${i.shareId}` : '';
      const body = `Hi ${first(c.name || i.billToName)}, it's Sam from Collingwood Window Cleaning. Just a friendly reminder about the invoice for the ${what} on ${day(i.date)}, $${owed.toFixed(2).replace(/\.00$/, '')}.${link} E-transfer to collingwoodwindows@gmail.com works great. Thanks!`;
      const name = cleanTitle(c.name || i.billToName || phone);
      await HQ.collection('approvals').doc().set({
        kind: 'text', org: b.org, orgName: b.name || 'Collingwood Window Cleaning', status: 'waiting', run: 'reminders', createdAt: Date.now(),
        batch: 'Payment reminders', title: `Text ${name}`,
        why: `Invoice ${i.num || i.id} for $${owed} has been unpaid for ${age} days. Skip it if they paid cash or you've already talked.`,
        context: [], text: { phone: toHandle(phone), name, body, thread: null }, jobId: i.jobId ?? null
      });
      seen[key] = Date.now(); made++; pendingPhones.add(last10(phone));   // one reminder per person, even with two invoices
    }
  }
  seen.lastRun = today();
  await ref.set(seen);
  if (made) log('reminders', made);
  return made;
}

// One reminder on request (the Money screen's Remind button). Same wording
// and the same refusals as the daily run: STOP numbers, a card already
// waiting for that person, no phone. It ignores the age and daily caps,
// because Sam asked for this one.
export async function remindOne(HQ, invoiceId) {
  if (await rehearsal()) return 'rehearsal';
  for (const b of await businesses()) {
    if (b.org === 'hq-rehearsal') continue;
    const org = db.collection('orgs').doc(b.org);
    const hit = (await org.collection('invoices').where('id', '==', Number(invoiceId)).get()).docs[0]
      || (await org.collection('invoices').doc(String(invoiceId)).get());
    const i = hit && (hit.data ? hit.data() : null);
    if (!i) continue;
    const owed = Number(i.balance ?? i.grand ?? i.total) || 0;
    if (owed <= 0 || i.paid === true || i.payStatus === 'paid') return 'paid';
    const c = (await org.collection('clients').where('id', '==', i.clientId).get()).docs[0]?.data()
      || (await org.collection('clients').doc(String(i.clientId)).get()).data() || {};
    const phone = c.phone || i.billToPhone || i.clientPhone;
    if (!phone) return 'no phone';
    const waiting = await HQ.collection('approvals').where('status', '==', 'waiting').get();
    if (waiting.docs.some((d) => last10(d.get('text')?.phone) === last10(phone))) return 'already waiting';
    const out = (await org.collection('leads').where('_phone', '==', toHandle(phone)).get()).docs.some((d) => d.get('smsOptOut'));
    if (out) return 'stop';
    const own = await db.collection('linkDomains').where('org', '==', b.org).where('live', '==', true).limit(1).get();
    const linkBase = own.empty ? 'https://app.crewdocket.com' : `https://${own.docs[0].id}`;
    const live = i.shareId ? (await db.doc('publicShares/' + i.shareId).get()).exists : false;
    const link = live ? ` Here's the invoice: ${linkBase}/s/${i.shareId}` : '';
    const what = String(i.items?.[0]?.description || i.notes || 'windows').toLowerCase();
    const body = `Hi ${first(c.name || i.billToName)}, it's Sam from Collingwood Window Cleaning. Just a friendly reminder about the invoice for the ${what} on ${day(i.date)}, $${owed.toFixed(2).replace(/\.00$/, '')}.${link} E-transfer to collingwoodwindows@gmail.com works great. Thanks!`;
    const name = cleanTitle(c.name || i.billToName || phone);
    await HQ.collection('approvals').doc().set({
      kind: 'text', org: b.org, orgName: b.name || 'Collingwood Window Cleaning', status: 'waiting', run: 'reminders', createdAt: Date.now(),
      batch: 'Payment reminders', title: `Text ${name}`,
      why: `You asked for this one from Money. Invoice ${i.num || i.id}, $${owed}, still unpaid.`,
      context: [], text: { phone: toHandle(phone), name, body, thread: null }, jobId: i.jobId ?? null
    });
    const ref = HQ.collection('state').doc('reminders');
    await ref.set({ [`${b.org}:${i.id}`]: Date.now() }, { merge: true });
    return 'made';
  }
  return 'not found';
}

export function startReminders(HQ) {
  HQ.collection('state').doc('remind').onSnapshot(async (d) => {
    const id = d.get('id'), at = d.get('at');
    if (!id || !at || Date.now() - at > 2 * 60 * 1000 || d.get('done')) return;
    try { const r = await remindOne(HQ, id); log('remind one', id, r); await d.ref.set({ done: r }, { merge: true }); }
    catch (e) { log('remind one', e.message); }
  }, (e) => log('remind watch', e.message));
  const run = () => reminders(HQ).catch((e) => log('reminders', e.message));
  setTimeout(run, 90 * 1000);
  setInterval(run, 60 * 60 * 1000);
}
