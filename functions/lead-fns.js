// A customer asking for a quote: leadSubmit.
//
//   POST { form, name, phone, email, address, services[], message,
//          website (honeypot), elapsedMs }
//
// Every business gets a request form (its link: /?form=<id>) to put on its
// website, Google profile and Facebook. The form id names the business
// through publicForms/{id}, which the business's own app writes; the request
// never names one. A submission becomes a lead in orgs/{org}/leads — or, from
// someone already in the pipeline, a new line on their lead — and the office
// is buzzed.
//
// Answers { ok: true, message } (also to a bot, which gets nothing written),
// or { ok: false, code, field?, message }.

'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const L = require('./lib/leads.js');
// Public CORS: a business's own website form (any domain) posts straight in.
const { corsPublic, callerIp } = require('./lib/http.js');
const { sendPush, PUSH_SECRETS } = require('./push-fns.js');

const db = () => admin.firestore();

// ── Rate limits: in memory, before any Firestore read ──────────────────────
const WINDOW_MS = 10 * 60 * 1000;
// Raised only in the emulator env, where every test run comes from one address.
const SUBMITS_PER_IP = defineString('LEAD_SUBMITS_PER_IP', { default: '8' });
const perIp = () => { const n = Number(SUBMITS_PER_IP.value()); return Number.isFinite(n) && n > 0 ? n : 8; };
const buckets = new Map();
function limited(key, max) {
  const now = Date.now();
  let hits = buckets.get(key);
  if (!hits) { hits = []; buckets.set(key, hits); }
  while (hits.length && now - hits[0] > WINDOW_MS) hits.shift();
  if (hits.length >= max) return true;
  hits.push(now);
  if (buckets.size > 2000) {
    for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > WINDOW_MS) buckets.delete(k);
    if (buckets.size > 4000) buckets.clear();
  }
  return false;
}

const MESSAGES = {
  name: 'Please add your name.',
  contact: 'Please add a phone number or an email so they can reach you.',
  phone: "That phone number doesn't look complete — please check it.",
  email: "That email address doesn't look right — please check it.",
  badForm: "This form isn't taking requests right now. Please get in touch with the business directly.",
  rateLimited: 'Too many requests from this connection. Give it a few minutes and try again.',
  full: "This form has had a lot of requests today. Please get in touch with the business directly.",
  error: 'Something went wrong on our end. Please try again in a moment.'
};

exports.leadSubmit = onRequest({ invoker: 'public', secrets: PUSH_SECRETS }, async (req, res) => {
  if (corsPublic(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false, code: 'method', message: 'POST only' });
  try {
    const ip = callerIp(req);
    if (limited('ip:' + ip, perIp())) {
      logger.warn('leadSubmit: IP rate-limited', { ip });
      return res.status(429).json({ ok: false, code: 'rate-limited', message: MESSAGES.rateLimited });
    }
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const formId = String(body.form || '').trim().toLowerCase();
    if (!L.FORM_ID_RE.test(formId)) return res.status(404).json({ ok: false, code: 'bad-form', message: MESSAGES.badForm });
    if (limited('form:' + formId, 60)) {
      return res.status(429).json({ ok: false, code: 'rate-limited', message: MESSAGES.rateLimited });
    }

    // ── The form names the business ──
    const formSnap = await db().doc(`publicForms/${formId}`).get();
    const form = formSnap.exists ? formSnap.data() || {} : null;
    const org = form && typeof form.org === 'string' ? form.org : '';
    if (!form || !org || form.active === false) {
      return res.status(404).json({ ok: false, code: 'bad-form', message: MESSAGES.badForm });
    }
    const businessName = String((form.business && form.business.name) || '');

    const checked = L.validateRequest(body, form);
    if (checked.spam) {
      logger.info('leadSubmit: dropped a bot', { org, ip });
      return res.json({ ok: true, message: L.thanks(businessName, body.name) });
    }
    if (checked.error) {
      return res.status(400).json({ ok: false, code: checked.error, field: checked.field, message: MESSAGES[checked.error] });
    }
    const value = checked.value;
    const nowIso = new Date().toISOString();
    // The business's own day, for the date on the note ("Oct 13, 2026"): an
    // evening request in Ontario isn't tomorrow's. Toronto if unset or unread.
    const tz = await db().doc(`orgs/${org}/meta/shared`).get()
      .then((s) => String(((s.data() || {}).settings || {}).business?.timeZone || ''))
      .catch(() => '');

    // Sent by a customer's referral link: who sent them, if the program is on
    // (the form publishes `referral` only then). A customer can't refer themselves.
    if (value.ref && form.referral) {
      const hit = await db().collection(`orgs/${org}/clients`).where('refCode', '==', value.ref).limit(1).get();
      const c = hit.empty ? null : hit.docs[0].data();
      if (c && L.phoneKey(c.phone) !== L.phoneKey(value.phone)) {
        const gift = Math.max(0, Math.min(500, Math.round(Number(form.referral.friendReward) || 0)));
        value.referredBy = { clientId: Number(c.id ?? hit.docs[0].id), name: String(c.name || '').slice(0, 80), ...(gift ? { friendReward: gift } : {}) };
      }
    }
    delete value.ref;
    const day = nowIso.slice(0, 10);

    // ── Someone already in the pipeline? (read outside the transaction; the
    //    transaction re-reads the one it picks) ──
    const leadsCol = db().collection(`orgs/${org}/leads`);
    const candidates = [];
    const key = L.phoneKey(value.phone);
    if (key) (await leadsCol.where('_phone', '==', key).limit(10).get()).forEach((d) => candidates.push(d.data()));
    if (!candidates.length && value.email) (await leadsCol.where('email', '==', value.email).limit(10).get()).forEach((d) => candidates.push(d.data()));
    const dup = L.findDuplicate(candidates, value);

    const countersRef = db().doc(`orgs/${org}/meta/counters`);
    const capRef = db().doc(`orgs/${org}/usage/leadform-${day}`);
    let outcome = null;
    await db().runTransaction(async (tx) => {
      outcome = null;
      if (dup) {
        const ref = leadsCol.doc(String(dup.id));
        const snap = await tx.get(ref);
        if (snap.exists && L.isOpen(snap.data())) {
          const { patch, appended } = L.mergePatch(snap.data(), value, nowIso, tz);
          tx.update(ref, patch);
          outcome = { action: 'merged', id: dup.id, appended };
          return;
        }
      }
      // A new lead: under the day's cap, at the next free number.
      const cap = await tx.get(capRef);
      const today = cap.exists ? Number(cap.data().newLeads) || 0 : 0;
      if (today >= L.DAILY_CAP) { outcome = { action: 'full' }; return; }
      const counters = await tx.get(countersRef);
      const counter = counters.exists ? Number(counters.data().leads) || 0 : 0;
      // Anything already stored past the counter is skipped; the app picks ids
      // the same way (data/core.js nextId), against the same counter.
      const taken = new Set();
      for (let n = counter + 1; n <= counter + 5; n++) {
        const s = await tx.get(leadsCol.doc(String(n)));
        if (s.exists) taken.add(n);
      }
      const id = L.nextLeadId(counter, (n) => taken.has(n), 5);
      tx.set(leadsCol.doc(String(id)), L.newLead(id, value, nowIso, formId, tz));
      tx.set(countersRef, { leads: id }, { merge: true });
      tx.set(capRef, { newLeads: today + 1, day }, { merge: true });
      outcome = { action: 'created', id };
    });

    if (outcome.action === 'full') {
      logger.warn('leadSubmit: daily cap reached', { org, formId });
      return res.status(429).json({ ok: false, code: 'full', message: MESSAGES.full });
    }
    // The office hears about a new request, or a follow-up that said something new.
    if (outcome.action === 'created' || outcome.appended) {
      const p = L.pushText(value, { merged: outcome.action === 'merged' });
      await sendPush(org, 'lead', p.title, p.body, { id: 'lead:' + outcome.id, url: '/#/leads?id=' + outcome.id });
    }
    logger.info('leadSubmit: ' + outcome.action, { org, id: outcome.id });
    return res.json({ ok: true, message: L.thanks(businessName, value.name) });
  } catch (err) {
    logger.error('leadSubmit failed', { err: err.message });
    return res.status(500).json({ ok: false, code: 'error', message: MESSAGES.error });
  }
});
