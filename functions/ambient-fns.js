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
const todayLabel = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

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
  devRef.update({ lastSeen: Date.now() }).catch(() => {});
  if (!items.length) return sendJson(res, 200, { ok: true, picked: 0 });

  // Group by conversation and keep each conversation's recent history.
  const byThread = new Map();
  for (const it of items) {
    const id = AM.threadKey(it.app, it.title);
    if (!byThread.has(id)) byThread.set(id, { app: it.app, title: it.title, items: [] });
    byThread.get(id).items.push(it);
  }

  let picked = 0;
  for (const [id, t] of byThread) {
    const tRef = db().doc(`orgs/${org}/ambientThreads/${id}`);
    const old = await tRef.get();
    const prev = old.exists ? (old.get('deal') || null) : null;
    const msgs = AM.mergeThread(old.exists ? old.get('msgs') : [], t.items);
    const thread = { app: t.app, title: t.title, msgs };
    await tRef.set({ app: t.app, title: t.title, msgs, updatedAt: Date.now() }, { merge: true });
    if (!AM.worthAsking(msgs)) { logger.info('ambientIngest: no job words', { org, thread: id }); continue; }
    if (await AI.platformOff() || !AI.configured() || !(await AI.allow(org, 'ambient', DAILY_CAP))) { logger.warn('ambientIngest: AI off or over the daily cap', { org }); continue; }

    let verdict = null;
    try {
      const r = await AI.client({ timeout: 30000 }).messages.create({
        model: AI.fastModel(),
        max_tokens: 400,
        system: AM.SYSTEM,
        messages: [{ role: 'user', content: AM.prompt(thread, todayLabel(), prev) }]
      });
      await AI.meter(org, 'ambient', r.usage);
      const raw = (r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      verdict = AM.parseVerdict(raw);
      // Beta (Sam only): log what it decided so misses can be traced.
      logger.info('ambientIngest: verdict', { org, thread: id, msgs: msgs.length, stage: verdict?.stage, action: verdict?.action, confidence: verdict?.confidence, summary: verdict?.summary, unparsed: verdict ? undefined : raw.slice(0, 300) });
    } catch (e) {
      logger.warn('ambientIngest: model call failed', { org, err: e && e.message });
      continue;
    }
    if (!verdict) continue;
    // The living state of this deal, kept even while it's still being
    // negotiated, so the next message is read against it.
    await tRef.set({ deal: { stage: verdict.stage, action: verdict.action, summary: verdict.summary, at: Date.now() } }, { merge: true });
    if (!AM.worthPinging(verdict)) continue;

    // One card per conversation while it waits: a deal that moves again
    // (Tuesday → Thursday, $420 → $280) updates the same card instead of
    // stacking a second one. Once handled, the next agreement gets a new card.
    const card = {
      kind: 'pickup', status: 'new', mediaUrls: [],
      text: verdict.summary, prompt: AM.seedPrompt(thread, verdict),
      action: verdict.action, stage: verdict.stage, changes: verdict.changes, evidence: AM.evidence(thread),
      appName: AM.APPS[t.app] || t.app, title: t.title, customer: verdict.customer || t.title, confidence: verdict.confidence,
      updatedAt: Date.now()
    };
    const openId = old.exists ? old.get('pickup') : null;
    const openRef = openId ? db().doc(`orgs/${org}/sidekickInbox/${openId}`) : null;
    const open = openRef ? await openRef.get() : null;
    let ping = true;
    if (open && open.exists && open.get('status') === 'new') {
      if (open.get('text') === card.text && open.get('action') === card.action) continue;   // nothing new
      ping = open.get('action') !== card.action || open.get('text') !== card.text;
      await openRef.update(card);
    } else {
      if (prev && prev.summary === verdict.summary && prev.action === verdict.action && openId) continue;   // already handled this exact deal
      const newId = 'pickup-' + id.slice(0, 12) + '-' + Date.now().toString(36);
      await db().doc(`orgs/${org}/sidekickInbox/${newId}`).set({ ...card, ts: FieldValue.serverTimestamp() });
      await tRef.set({ pickup: newId }, { merge: true });
    }
    picked++;
    // Quiet by default: only something today or tomorrow, or a cancellation,
    // buzzes the phone. The rest waits for the roundup (ambientDigest).
    if (!ping || !AM.urgent(verdict)) continue;
    const ask = { book: 'Book it?', quote: 'Quote it?', reschedule: 'Move it?', cancel: 'Cancel it?', lead: 'Add the lead?' }[verdict.action] || '';
    await sendPush(org, 'lead', verdict.summary, `${verdict.changes.length ? verdict.changes.join(' · ') + '. ' : ''}${ask} Nothing happens until you tap.`.trim(),
      { id: 'ambient:' + id, url: '/#/tell' }, { budgetMs: 4000 }).catch(() => {});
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
      await sendPush(org, 'lead', title, `${n} deal${n === 1 ? '' : 's'} from your messages ${n === 1 ? 'is' : 'are'} ready to check. One tap each.`,
        { id: 'ambient-digest', url: '/#/tell' }, { budgetMs: 4000 });
    } catch (e) {
      logger.warn('ambientDigest: skipped', { org, err: e && e.message });
    }
  }
});
