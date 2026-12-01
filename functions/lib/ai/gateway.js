// The AI gateway — every model call in CrewDocket goes through here.
//
//   configured()            is a real key set? (AI surfaces hide when not)
//   client()                the Anthropic SDK client (AI_API_BASE points it at the fake in emulators)
//   model()                 AI_MODEL, default claude-sonnet-5-5
//   allow(org, feature, cap) the day's count for this business and feature, under its cap (transaction)
//   meter(org, feature, usage) add a call's tokens to the business's month (orgs/{org}/usage/ai-YYYY-MM)
//   platformOff()           the operator's kill switch (platform/ai {off: true}), cached a minute
//   aiHttpsError(e, what)   an SDK error as the HttpsError a callable throws
//
// The month's numbers are what AI will be priced on; /platform reads them.

'use strict';

const { HttpsError } = require('firebase-functions/v2/https');
const { defineSecret, defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const Anthropic = require('@anthropic-ai/sdk');

const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');
const AI_MODEL = defineString('AI_MODEL', { default: 'claude-sonnet-5-5' });
// Everyday turns (typed or spoken commands, lookups, drafts) go to the fast,
// cheap model; only screenshots and receipts get the bigger one.
const AI_MODEL_FAST = defineString('AI_MODEL_FAST', { default: 'claude-haiku-5-5' });
const AI_API_BASE = defineString('AI_API_BASE', { default: '' });
const SDK = Anthropic.default || Anthropic;
const db = () => admin.firestore();

const apiKey = () => String(ANTHROPIC_API_KEY.value() || '').trim();
const configured = () => /^sk-ant-/.test(apiKey());
const model = () => String(AI_MODEL.value() || 'claude-sonnet-5-5');
const fastModel = () => String(AI_MODEL_FAST.value() || 'claude-haiku-5-5');
/** The model for a conversation: the big one only when the latest turn carries a picture. */
function modelFor(messages) {
  const last = Array.isArray(messages) ? [...messages].reverse().find((m) => m && m.role === 'user') : null;
  const pic = last && Array.isArray(last.content) && last.content.some((b) => b && (b.type === 'image' || b.type === 'document'));
  return pic ? model() : fastModel();
}

function client({ timeout = 60000 } = {}) {
  const base = String(AI_API_BASE.value() || '').trim();
  return new SDK({ apiKey: apiKey(), ...(base ? { baseURL: base } : {}), timeout, maxRetries: 1 });
}

const dayKey = (now = new Date()) => now.toISOString().slice(0, 10);
const monthKey = (now = new Date()) => now.toISOString().slice(0, 7);

/** Count one call against the business's daily cap for a feature. False when the cap is reached. */
async function allow(org, feature, cap) {
  const ref = db().doc(`orgs/${org}/usage/ai-day-${dayKey()}`);
  return db().runTransaction(async (tx) => {
    const d = await tx.get(ref);
    const n = d.exists ? Number((d.data().calls || {})[feature]) || 0 : 0;
    if (n >= cap) return false;
    tx.set(ref, { calls: { [feature]: n + 1 }, at: FieldValue.serverTimestamp() }, { merge: true });
    return true;
  });
}

/** Add a call's usage to the business's month. Never throws (metering must not break the feature). */
async function meter(org, feature, usage) {
  try {
    const u = usage || {};
    const inc = (n) => FieldValue.increment(Math.max(0, Math.round(Number(n) || 0)));
    const fields = {
      calls: inc(1),
      inputTokens: inc(u.input_tokens),
      outputTokens: inc(u.output_tokens),
      cacheReadTokens: inc(u.cache_read_input_tokens),
      cacheWriteTokens: inc(u.cache_creation_input_tokens),
      features: { [feature]: { calls: inc(1), inputTokens: inc(u.input_tokens), outputTokens: inc(u.output_tokens) } },
      month: monthKey(),
      at: FieldValue.serverTimestamp()
    };
    await db().doc(`orgs/${org}/usage/ai-${monthKey()}`).set(fields, { merge: true });
  } catch (e) {
    logger.warn('ai meter failed', { org, feature, err: e.message });
  }
}

let offCache = { at: 0, off: false };
/** The operator's switch: platform/ai {off: true} stops every AI call within a minute. */
async function platformOff() {
  if (Date.now() - offCache.at < 60000) return offCache.off;
  try {
    const d = await db().doc('platform/ai').get();
    offCache = { at: Date.now(), off: d.exists && d.data().off === true };
  } catch (_) {
    offCache = { at: Date.now(), off: false };
  }
  return offCache.off;
}

/** Turn an SDK error into what a callable throws (the reason rides in details). */
function aiHttpsError(e, what, org) {
  if (e instanceof SDK.RateLimitError) { logger.warn(`${what}: rate limited`, { org }); return new HttpsError('resource-exhausted', 'busy', { reason: 'busy' }); }
  if (e instanceof SDK.AuthenticationError) { logger.error(`${what}: the API key was refused`, { org }); return new HttpsError('failed-precondition', 'not-configured', { reason: 'not-configured' }); }
  if (e instanceof SDK.BadRequestError) { logger.error(`${what}: bad request`, { org, msg: String(e.message).slice(0, 300) }); return new HttpsError('invalid-argument', 'bad-request', { reason: 'bad-request' }); }
  if (e instanceof SDK.APIError) { logger.error(`${what}: API error`, { org, status: e.status }); return new HttpsError('unavailable', 'ai-failed', { reason: 'ai-failed' }); }
  logger.error(`${what}: call failed`, { org, err: e && e.message });
  return new HttpsError('unavailable', 'ai-failed', { reason: 'ai-failed' });
}

/** The guards every AI callable runs first: on, keyed, under the cap. */
async function guard(org, feature, cap) {
  if (await platformOff()) throw new HttpsError('unavailable', 'ai-paused', { reason: 'ai-paused' });
  if (!configured()) throw new HttpsError('failed-precondition', 'not-configured', { reason: 'not-configured' });
  if (!(await allow(org, feature, cap))) throw new HttpsError('resource-exhausted', 'daily-cap', { reason: 'daily-cap' });
}

module.exports = { ANTHROPIC_API_KEY, SDK, configured, model, fastModel, modelFor, client, allow, meter, platformOff, aiHttpsError, guard, monthKey, dayKey };
