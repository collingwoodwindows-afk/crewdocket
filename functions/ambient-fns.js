// Ambient pickups: the owner's Android phone sends the customer messages it
// sees (notification listener in android/), CrewDocket notices what was
// agreed, and pings the owner: "Picked up: Sarah, Thu 10am, $260. Book it?"
// Tapping opens the assistant with that conversation; nothing is booked
// until the owner confirms the card it makes.
//
//   ambientPair   callable (office)       → { code, expiresAt }   8-character pairing code, 15 minutes
//   ambientClaim  POST /api/ambient/claim { code, label }   → { token, business }
//   ambientIngest POST /api/ambient/ingest  Bearer <token>  { items: [...] } → { ok, picked }
//
// Shadow mode is the default: every conversation is judged and the judgement
// kept (ambientThreads/{id}/judgements) but no card or push goes out until the
// owner turns it live in the brain view (orgs/{org}/meta/ambient.live).
//
// Tokens are stored only as hashes. Messages are kept per conversation (the
// last 20, in orgs/{org}/ambientThreads) so the model sees the context; the
// owner can unpair the phone from Settings, which revokes the token.
'use strict';

const crypto = require('crypto');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const AI = require('./lib/ai/gateway.js');
const AM = require('./lib/ambient.js');
const EN = require('./lib/ambient-engine.js');
const { phoneKey } = require('./lib/leads.js');
const { catalogForAi } = require('./lib/aiquote.js');
const H = require('./lib/http.js');
const { sendPush, PUSH_SECRETS } = require('./push-fns.js');

const { defineString } = require('firebase-functions/params');
const PLATFORM_ADMIN_UIDS = defineString('PLATFORM_ADMIN_UIDS', { default: '' });
const db = () => admin.firestore();
const rateLimited = (...a) => H.makeRateLimited(db())(...a);
const MANAGERS = ['owner', 'admin'];
const DAILY_CAP = 300;        // model calls a day per business
const CODE_MS = 15 * 60000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I/L

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const torontoDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });   // YYYY-MM-DD

/** Keep the last 30 judgements of a conversation (the brain view reads them). */
async function note(tRef, entry) {
  await tRef.collection('judgements').doc(String(Date.now())).set({ ...entry, at: Date.now() });
  const all = await tRef.collection('judgements').orderBy('at', 'desc').offset(30).limit(20).get();
  await Promise.all(all.docs.map((d) => d.ref.delete()));
}

/** What CrewDocket already has for this person: the saved client (by phone), their upcoming jobs, the price book. */
async function contextFor(org, phone, today) {
  const forModel = {};
  let client = null;
  const key = phoneKey(phone);
  try {
    const [cSnap, shared] = await Promise.all([
      key.length >= 11 ? db().collection(`orgs/${org}/clients`).where('_phone', '==', key).limit(1).get() : null,
      db().doc(`orgs/${org}/meta/shared`).get()
    ]);
    forModel.catalog = catalogForAi(shared.get('settings') || {});
    if (cSnap && !cSnap.empty) {
      const c = cSnap.docs[0].data() || {};
      if (!c.deletedAt) {
        client = { id: c.id ?? cSnap.docs[0].id, name: c.name || '' };
        forModel.client = { name: c.name || '', address: [c.address, c.city].filter(Boolean).join(', ') };
        const ids = [...new Set([client.id, String(client.id), Number(client.id)].filter((v) => v !== '' && !Number.isNaN(v)))].slice(0, 3);
        const jSnap = await db().collection(`orgs/${org}/jobs`).where('clientId', 'in', ids).limit(80).get();
        forModel.jobs = jSnap.docs.map((d) => d.data()).filter((j) => j && !j.deletedAt && String(j.date || '') >= today && !['done', 'complete', 'completed', 'cancelled', 'canceled'].includes(String(j.status || '').toLowerCase()))
          .sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(0, 5)
          .map((j) => ({ id: String(j.id), date: String(j.date).slice(0, 10), time: j.time || '', service: j.service || '', price: Number(j.total) || null }));
      }
    }
  } catch (e) {
    logger.warn('ambientIngest: context lookup failed', { org, err: e && e.message });
  }
  return { client, forModel };
}

function sendJson(res, status, body) {
  res.set('Cache-Control', 'no-store');
  res.status(status).json(body);
}

exports.ambientPair = onCall(async (request) => {
  const me = H.requireMember(request);
  if (!MANAGERS.includes(me.role)) throw new HttpsError('permission-denied', 'Only the owner can connect a phone.');
  // Not open to businesses yet: only the CrewDocket team can pair a phone until it has been tested.
  if (!require('./lib/platform.js').isPlatformAdmin(request.auth.uid, PLATFORM_ADMIN_UIDS.value())) throw new HttpsError('permission-denied', 'Coming soon.');
  if (request.data?.revoke === true) {
    const snap = await db().collection('ambientDevices').where('org', '==', me.org).get();
    await Promise.all(snap.docs.map((d) => d.ref.delete()));
    return { ok: true, revoked: snap.size };
  }
  let code = '';
  for (let i = 0; i < 8; i++) code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  const expiresAt = Date.now() + CODE_MS;
  await db().doc(`ambientCodes/${sha(code)}`).set({ org: me.org, uid: request.auth.uid, expiresAt, expireAt: new Date(expiresAt) });
  const devices = (await db().collection('ambientDevices').where('org', '==', me.org).get()).docs
    .map((d) => ({ label: d.get('label') || 'Android phone', lastSeen: Number(d.get('lastSeen')) || 0 }));
  return { ok: true, code, expiresAt, devices };
});

exports.ambientClaim = onRequest({ invoker: 'public' }, async (req, res) => {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
  const ip = H.callerIp(req);
  if (await rateLimited('ambientClaim', ip, { windowMs: 15 * 60000, max: 20 })) return sendJson(res, 429, { error: 'Too many tries. Wait a few minutes.' });
  const code = String(req.body?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 8) return sendJson(res, 400, { error: 'That code is 8 letters and numbers.' });
  const ref = db().doc(`ambientCodes/${sha(code)}`);
  const snap = await ref.get();
  if (!snap.exists || Number(snap.get('expiresAt')) < Date.now()) return sendJson(res, 404, { error: 'That code has expired or is wrong. Get a new one in CrewDocket: open the assistant and tap Get a pairing code.' });
  const org = snap.get('org');
  const token = crypto.randomBytes(32).toString('base64url');
  const label = String(req.body?.label || 'Android phone').slice(0, 60);
  await db().doc(`ambientDevices/${sha(token)}`).set({ org, uid: snap.get('uid'), label, createdAt: Date.now(), lastSeen: Date.now() });
  await ref.delete();
  const orgDoc = await db().doc(`orgs/${org}`).get();
  logger.info('ambientClaim: paired', { org });
  return sendJson(res, 200, { ok: true, token, business: orgDoc.get('name') || 'your business' });
});

exports.ambientIngest = onRequest({ invoker: 'public', secrets: [AI.ANTHROPIC_API_KEY, ...PUSH_SECRETS], timeoutSeconds: 60, memory: '256MiB' }, async (req, res) => {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' });
  const token = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (token.length < 30) return sendJson(res, 401, { error: 'Not paired.' });
  const devRef = db().doc(`ambientDevices/${sha(token)}`);
  const dev = await devRef.get();
  if (!dev.exists) return sendJson(res, 401, { error: 'This phone was disconnected. Pair it again.' });
  const org = dev.get('org');
  if (await rateLimited('ambientIngest', devRef.id, { windowMs: 3600000, max: 240 })) return sendJson(res, 429, { error: 'Slow down.' });

  const items = AM.cleanItems(req.body?.items);
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : null;
  // An empty list is the Mac's heartbeat: it marks the device as one that
  // checks in on its own, so the watchdog can tell when it goes quiet.
  const seen = { lastSeen: Date.now(), offlineAlertAt: FieldValue.delete() };
  if (rawItems && rawItems.length === 0) seen.beats = Date.now();
  // The Mac says whether it can read Messages. macOS ties Full Disk Access to
  // the exact app build, so a rebuild can leave the switch showing on while
  // the listener is refused: tell the owner once, plainly, instead of going quiet.
  if (typeof req.body?.access === 'boolean') {
    seen.access = req.body.access;
    if (req.body.access) seen.accessAlertAt = FieldValue.delete();
    else if (!dev.get('accessAlertAt')) {
      seen.accessAlertAt = Date.now();
      sendPush(org, 'sms', `${dev.get('label') || 'Your Mac'} can't read your texts`,
        'macOS is blocking Messages. In System Settings › Privacy & Security › Full Disk Access, remove CrewDocket Listener with the minus button, then add it again.',
        { id: 'ambient:all', url: '/#/tell?card=all' }, { budgetMs: 4000 }).catch(() => {});
    }
  }
  devRef.update(seen).catch(() => {});
  if (!items.length) return sendJson(res, 200, { ok: true, picked: 0 });

  // Group by conversation and keep each conversation's recent history.
  const byThread = new Map();
  for (const it of items) {
    const id = AM.threadKey(it.app, it.title);
    if (!byThread.has(id)) byThread.set(id, { app: it.app, title: it.title, items: [] });
    byThread.get(id).items.push(it);
  }

  const live = (await db().doc(`orgs/${org}/meta/ambient`).get()).get('live') === true;
  const today = torontoDay();
  let picked = 0;
  for (const [id, t] of byThread) {
    const tRef = db().doc(`orgs/${org}/ambientThreads/${id}`);
    const old = await tRef.get();
    const prev = old.exists ? (old.get('deal') || null) : null;
    const msgs = AM.mergeThread(old.exists ? old.get('msgs') : [], t.items);
    const phone = t.items.map((x) => x.phone).find(Boolean) || (old.exists ? old.get('phone') : '') || '';
    const thread = { app: t.app, title: t.title, msgs };
    await tRef.set({ app: t.app, title: t.title, msgs, phone, updatedAt: Date.now() }, { merge: true });
    if (!AM.worthAsking(msgs)) { await note(tRef, { gate: 'no-job-words' }); continue; }
    if (await AI.platformOff() || !AI.configured() || !(await AI.allow(org, 'ambient', DAILY_CAP))) { await note(tRef, { gate: 'ai-off-or-cap' }); continue; }

    let out;
    const context = await contextFor(org, phone, today);
    try {
      const t0 = Date.now();
      out = await EN.judge(AI.client({ timeout: 30000 }), { thread, today, previous: prev, context: context.forModel, model: AI.fastModel() });
      out.ms = Date.now() - t0;
      await AI.meter(org, 'ambient', out.usage);
    } catch (e) {
      logger.warn('ambientIngest: model call failed', { org, err: e && e.message });
      await note(tRef, { gate: 'model-error', error: String(e && e.message).slice(0, 200) });
      continue;
    }
    const r = out.report;
    const decision = EN.decide(r, today, thread);
    // The brain: every judgement is kept with what it was based on, so a miss
    // can be read back exactly (Platform → Ambient).
    await note(tRef, { gate: 'judged', report: r, raw: r ? null : out.raw, decision, live, client: context.client?.name || null, jobs: (context.forModel.jobs || []).map((j) => j.id), msgs: msgs.length, usage: out.usage || null, ms: out.ms });
    if (!r) continue;
    await tRef.set({ deal: { stage: r.stage, action: r.action, summary: r.summary, date: r.date, price: r.price, job: r.job, at: Date.now() }, clientId: context.client?.id ?? null }, { merge: true });
    if (decision === 'quiet') continue;
    // Shadow mode (the default): judged and recorded, nothing shown, until the
    // owner turns it on after reading the brain for a while.
    if (!live) continue;

    // One card per conversation while it waits: a deal that moves again
    // updates the same card instead of stacking a second one.
    const card = {
      kind: 'pickup', status: 'new', mediaUrls: [],
      text: r.summary, prompt: EN.seedPrompt(thread, r),
      action: r.action, stage: r.stage, changes: r.changes, missing: r.missing, evidence: AM.evidence(thread),
      date: r.date, time: r.time, price: r.price, jobId: r.job, clientId: context.client?.id ?? null,
      appName: AM.APPS[t.app] || t.app, title: t.title, customer: context.client?.name || r.customer || t.title, confidence: r.confidence,
      facts: EN.factsKey(r), updatedAt: Date.now()
    };
    const openId = old.exists ? old.get('pickup') : null;
    const openRef = openId ? db().doc(`orgs/${org}/sidekickInbox/${openId}`) : null;
    const open = openRef ? await openRef.get() : null;
    let cardId = openId;
    if (open && open.exists && open.get('status') === 'new') {
      if (open.get('facts') === card.facts) continue;   // same deal, nothing new
      await openRef.update(card);
    } else {
      if (open && open.exists && open.get('facts') === card.facts) continue;   // this exact deal was already handled
      const newId = 'pickup-' + id.slice(0, 12) + '-' + Date.now().toString(36);
      await db().doc(`orgs/${org}/sidekickInbox/${newId}`).set({ ...card, ts: FieldValue.serverTimestamp() });
      await tRef.set({ pickup: newId }, { merge: true });
      cardId = newId;
    }
    picked++;
    // Quiet by default: only today/tomorrow or a cancellation buzzes; the rest waits for the roundup.
    if (decision !== 'interrupt') continue;
    const ask = { book: 'Book it?', quote: 'Quote it?', reschedule: 'Update it?', cancel: 'Cancel it?', lead: 'Add the lead?', review: 'Take a look?' }[r.action] || '';
    await sendPush(org, 'sms', r.summary, `${r.changes.length ? r.changes.join(' · ') + '. ' : ''}${ask} Nothing happens until you tap.`.trim(),
      { id: 'ambient:' + cardId, url: '/#/tell?card=' + encodeURIComponent(cardId) }, { budgetMs: 4000 }).catch(() => {});
  }
  logger.info('ambientIngest', { org, items: items.length, threads: byThread.size, picked });
  return sendJson(res, 200, { ok: true, picked });
});

// The roundup: at noon and 5pm (Ontario), one quiet push per business with
// deals waiting — "2 deals from your messages are ready to check" — instead of
// a buzz per conversation.
exports.ambientDigest = onSchedule({ schedule: '0 12,17 * * *', timeZone: 'America/Toronto', secrets: [...PUSH_SECRETS] }, async () => {
  const devs = await db().collection('ambientDevices').get();
  const orgs = [...new Set(devs.docs.map((d) => d.get('org')).filter(Boolean))];
  for (const org of orgs) {
    try {
      const snap = await db().collection(`orgs/${org}/sidekickInbox`).where('status', '==', 'new').get();
      const n = snap.docs.filter((d) => d.get('kind') === 'pickup').length;
      if (!n) continue;
      const hour = Number(new Date().toLocaleString('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', hour12: false }));
      const title = hour < 15 ? 'Your morning is organized' : 'Your day is organized';
      await sendPush(org, 'sms', title, `${n} deal${n === 1 ? '' : 's'} from your messages ${n === 1 ? 'is' : 'are'} ready to check. One tap each.`,
        { id: 'ambient:all', url: '/#/tell?card=all' }, { budgetMs: 4000 });
    } catch (e) {
      logger.warn('ambientDigest: skipped', { org, err: e && e.message });
    }
  }
});

// The watchdog: a listener that sends heartbeats (the Mac app, every 10
// minutes) and has gone quiet for 35 minutes gets one push to its owner,
// once per outage, between 7am and 10pm Ontario time. Texts that arrive while
// it is quiet are not lost: the listener catches up when it is back.
const QUIET_MS = 35 * 60000;
exports.ambientWatchdog = onSchedule({ schedule: 'every 15 minutes', timeZone: 'America/Toronto', secrets: [...PUSH_SECRETS] }, async () => {
  const hour = Number(new Date().toLocaleString('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', hour12: false }));
  if (hour < 7 || hour >= 22) return;
  const now = Date.now();
  const devs = await db().collection('ambientDevices').where('beats', '>', 0).get();
  for (const d of devs.docs) {
    const lastSeen = Number(d.get('lastSeen')) || 0;
    if (now - lastSeen < QUIET_MS || d.get('offlineAlertAt')) continue;
    const at = new Date(lastSeen).toLocaleTimeString('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit' });
    const label = String(d.get('label') || 'Your Mac');
    try {
      await sendPush(d.get('org'), 'sms', `${label} stopped listening`,
        `Last heard from at ${at}. Texts since then will be caught up when it's awake again. Check it's plugged in and the listener is running.`,
        { id: 'ambient-offline', url: '/#/tell' }, { budgetMs: 4000 });
      await d.ref.update({ offlineAlertAt: now });
      logger.info('ambientWatchdog: offline alert', { org: d.get('org'), lastSeen });
    } catch (e) {
      logger.warn('ambientWatchdog: alert failed', { err: e && e.message });
    }
  }
});

// The test bench (platform admins only): runs the engine over the written
// cases in eval/ambient-cases.js and keeps each scorecard, so every change to
// the prompt or the model is measured before it reaches a real conversation.
exports.ambientBench = onCall({ secrets: [AI.ANTHROPIC_API_KEY], timeoutSeconds: 300, memory: '512MiB' }, async (request) => {
  if (!request.auth || !require('./lib/platform.js').isPlatformAdmin(request.auth.uid, PLATFORM_ADMIN_UIDS.value())) throw new HttpsError('permission-denied', 'Not allowed.');
  if (!AI.configured()) throw new HttpsError('failed-precondition', 'AI is not set up.');
  const { runBench } = require('./eval/run.js');
  const model = typeof request.data?.model === 'string' && /^claude-[a-z0-9.-]{3,60}$/.test(request.data.model) ? request.data.model : AI.fastModel();
  const ids = Array.isArray(request.data?.ids) ? request.data.ids.map(String).slice(0, 100) : null;
  const out = await runBench(AI.client({ timeout: 45000 }), { model, ids });
  // JSON round trip: Firestore refuses undefined values.
  const keep = JSON.parse(JSON.stringify({ model, at: out.at, card: out.card, rows: out.rows.map(({ report, usage, ...r }) => ({ ...r, report: report || null })) }));
  await db().collection('platformBench').doc(String(out.at)).set(keep);
  logger.info('ambientBench', { model, score: out.card.score, cost: out.card.cost_usd });
  return keep;
});

// The brain view (platform admins only, their own business): every followed
// conversation, what the engine understood each time and why, the shadow /
// live switch, and the bench history.
exports.ambientBrain = onCall(async (request) => {
  const me = H.requireMember(request);
  if (!require('./lib/platform.js').isPlatformAdmin(request.auth.uid, PLATFORM_ADMIN_UIDS.value())) throw new HttpsError('permission-denied', 'Not allowed.');
  const metaRef = db().doc(`orgs/${me.org}/meta/ambient`);
  if (typeof request.data?.live === 'boolean') {
    await metaRef.set({ live: request.data.live, liveBy: request.auth.uid, liveAt: Date.now() }, { merge: true });
  }
  const since = Date.now() - 14 * 86400000;
  const [meta, tSnap, bSnap, devs] = await Promise.all([
    metaRef.get(),
    db().collection(`orgs/${me.org}/ambientThreads`).where('updatedAt', '>', since).orderBy('updatedAt', 'desc').limit(40).get(),
    db().collection('platformBench').orderBy('at', 'desc').limit(8).get(),
    db().collection('ambientDevices').where('org', '==', me.org).get()
  ]);
  const threads = await Promise.all(tSnap.docs.map(async (d) => {
    const j = await d.ref.collection('judgements').orderBy('at', 'desc').limit(6).get();
    const x = d.data();
    return {
      id: d.id, title: x.title, app: AM.APPS[x.app] || x.app, phone: x.phone || '', updatedAt: x.updatedAt,
      deal: x.deal || null, clientId: x.clientId ?? null,
      msgs: (x.msgs || []).slice(-10).map((m) => ({ me: !!m.me, text: m.text, ts: m.ts })),
      judgements: j.docs.map((k) => k.data())
    };
  }));
  return {
    live: meta.get('live') === true,
    devices: devs.docs.map((d) => ({ label: d.get('label') || 'Device', lastSeen: Number(d.get('lastSeen')) || 0 })),
    threads,
    bench: bSnap.docs.map((d) => { const b = d.data(); return { at: b.at, model: b.model, card: b.card }; })
  };
});
