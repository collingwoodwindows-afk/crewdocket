// aiQuoteDraft — the AI quote writer.
//
//   callable { text, book }  → { ok, lines: [{key, description, qty, rate, amount, priced}], questions }
//   callable { probe: true } → { ok, configured }
//
// The owner describes the job in a sentence; Claude picks the matching
// services from the business's own price book and the quantities, and asks
// what it can't tell. lib/aiquote.js prices every line from the price book —
// the model never sets a price. Office roles only; a daily cap per business
// keeps a runaway loop from running up the bill.
//
// Inert until ANTHROPIC_API_KEY is real (Secret Manager). Model: AI_MODEL
// (default claude-opus-5-5) at low effort — this is matching, not deep
// reasoning. A safety decline is retried on Anthropic's recommended fallback
// model server-side (fallbacks: "default").

'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret, defineString } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { FieldValue } = require('firebase-admin/firestore');
const Anthropic = require('@anthropic-ai/sdk');
const AQ = require('./lib/aiquote.js');
const { requireMember } = require('./lib/http.js');

const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');
const AI_MODEL = defineString('AI_MODEL', { default: 'claude-opus-5-5' });
const AI_API_BASE = defineString('AI_API_BASE', { default: '' });

const db = () => admin.firestore();
const OFFICE = ['owner', 'admin', 'sales'];
const DAILY_CAP = 100;
const AnthropicClient = Anthropic.default || Anthropic;

function apiKey() { return String(ANTHROPIC_API_KEY.value() || '').trim(); }
const configured = () => /^sk-ant-/.test(apiKey());

function client() {
  const base = String(AI_API_BASE.value() || '').trim();
  return new AnthropicClient({ apiKey: apiKey(), ...(base ? { baseURL: base } : {}), timeout: 45000, maxRetries: 1 });
}

exports.aiQuoteDraft = onCall({ secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 90, memory: '256MiB' }, async (request) => {
  const me = requireMember(request);
  if (!OFFICE.includes(me.role)) throw new HttpsError('permission-denied', 'Only the office can draft quotes.');
  if (request.data?.probe === true) return { ok: true, configured: configured() };
  if (!configured()) throw new HttpsError('failed-precondition', 'not-configured', { reason: 'not-configured' });

  const text = String(request.data?.text || '').trim();
  if (text.length < 3) throw new HttpsError('invalid-argument', 'Say what the job is.');

  const shared = (await db().doc(`orgs/${me.org}/meta/shared`).get()).data() || {};
  const settings = shared.settings || {};
  // The app sends its live price book (built-in services included); the
  // settings map is the fallback.
  const catalog = Array.isArray(request.data?.book) ? AQ.catalogFromBook(request.data.book) : AQ.catalogForAi(settings);
  if (!catalog.length) throw new HttpsError('failed-precondition', 'no-price-book', { reason: 'no-price-book' });

  // The day's cap, counted before the call.
  const dayRef = db().doc(`orgs/${me.org}/usage/ai-${new Date().toISOString().slice(0, 10)}`);
  const allowed = await db().runTransaction(async (tx) => {
    const d = await tx.get(dayRef);
    const n = d.exists ? Number(d.data().drafts) || 0 : 0;
    if (n >= DAILY_CAP) return false;
    tx.set(dayRef, { drafts: n + 1, at: FieldValue.serverTimestamp() }, { merge: true });
    return true;
  });
  if (!allowed) throw new HttpsError('resource-exhausted', 'daily-cap', { reason: 'daily-cap' });

  const tradeName = String((settings.trade && settings.trade.key) || '').replace(/-/g, ' ');
  let response;
  try {
    response = await client().beta.messages.create({
      model: String(AI_MODEL.value() || 'claude-opus-5-5'),
      max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: AQ.systemPrompt(tradeName),
      output_config: { effort: 'low', format: { type: 'json_schema', schema: AQ.draftSchema(catalog.map((c) => c.key)) } },
      messages: [{ role: 'user', content: AQ.userPrompt(catalog, text) }]
    });
  } catch (e) {
    if (e instanceof AnthropicClient.RateLimitError) {
      logger.warn('aiQuoteDraft: rate limited', { org: me.org });
      throw new HttpsError('resource-exhausted', 'busy', { reason: 'busy' });
    } else if (e instanceof AnthropicClient.AuthenticationError) {
      logger.error('aiQuoteDraft: the API key was refused', { org: me.org });
      throw new HttpsError('failed-precondition', 'not-configured', { reason: 'not-configured' });
    } else if (e instanceof AnthropicClient.APIError) {
      logger.error('aiQuoteDraft: API error', { org: me.org, status: e.status });
      throw new HttpsError('unavailable', 'ai-failed', { reason: 'ai-failed' });
    }
    logger.error('aiQuoteDraft: call failed', { org: me.org, err: e.message });
    throw new HttpsError('unavailable', 'ai-failed', { reason: 'ai-failed' });
  }

  if (response.stop_reason === 'refusal') {
    logger.warn('aiQuoteDraft: declined', { org: me.org, category: response.stop_details && response.stop_details.category });
    return { ok: true, lines: [], questions: ["That description couldn't be drafted — try describing the work plainly."] };
  }
  let raw = null;
  for (const block of response.content || []) {
    if (block.type === 'text' && block.text) {
      try { raw = JSON.parse(block.text); } catch (_) { raw = null; }
    }
  }
  if (!raw) {
    logger.warn('aiQuoteDraft: no usable answer', { org: me.org, stop: response.stop_reason });
    throw new HttpsError('unavailable', 'ai-failed', { reason: 'ai-failed' });
  }
  const draft = AQ.priceDraft(raw, catalog);
  logger.info('aiQuoteDraft', { org: me.org, lines: draft.lines.length, questions: draft.questions.length, model: response.model });
  return { ok: true, ...draft };
});
