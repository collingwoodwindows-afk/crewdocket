// aiQuoteDraft — the AI quote writer.
//
//   callable { text, book, images? } → { ok, lines: [{key, description, qty, rate, amount, priced}], questions }
//     images: up to 4 photos of the property ({ media_type, data }) — what to count, never what to charge
//   callable { probe: true } → { ok, configured }
//
// The owner describes the job in a sentence; Claude picks the matching
// services from the business's own price book and the quantities, and asks
// what it can't tell. lib/aiquote.js prices every line from the price book —
// the model never sets a price. Office roles only. The gateway
// (lib/ai/gateway.js) holds the key, the model, the daily cap, the kill
// switch and the metering.
//
// Low effort: this is matching, not deep reasoning. A safety decline is
// retried on Anthropic's recommended fallback model server-side.

'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const AQ = require('./lib/aiquote.js');
const AI = require('./lib/ai/gateway.js');
const { requireMember } = require('./lib/http.js');

const db = () => admin.firestore();
const OFFICE = ['owner', 'admin', 'sales'];
const DAILY_CAP = 100;

exports.aiQuoteDraft = onCall({ secrets: [AI.ANTHROPIC_API_KEY], timeoutSeconds: 90, memory: '256MiB' }, async (request) => {
  const me = requireMember(request);
  if (!OFFICE.includes(me.role)) throw new HttpsError('permission-denied', 'Only the office can draft quotes.');
  if (request.data?.probe === true) return { ok: true, configured: AI.configured() && !(await AI.platformOff()) };

  const text = String(request.data?.text || '').trim();
  const photos = AQ.photoBlocks(request.data?.images);
  if (photos.error) throw new HttpsError('invalid-argument', photos.error, { reason: photos.error });
  if (text.length < 3 && !photos.blocks.length) throw new HttpsError('invalid-argument', 'Say what the job is.');

  const shared = (await db().doc(`orgs/${me.org}/meta/shared`).get()).data() || {};
  const settings = shared.settings || {};
  // The app sends its live price book (built-in services included); the
  // settings map is the fallback.
  const catalog = Array.isArray(request.data?.book) ? AQ.catalogFromBook(request.data.book) : AQ.catalogForAi(settings);
  if (!catalog.length) throw new HttpsError('failed-precondition', 'no-price-book', { reason: 'no-price-book' });

  await AI.guard(me.org, 'quote', DAILY_CAP);

  const tradeName = String((settings.trade && settings.trade.key) || '').replace(/-/g, ' ');
  let response;
  try {
    response = await AI.client({ timeout: 80000 }).beta.messages.create({
      model: AI.model(),
      max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: AQ.systemPrompt(tradeName),
      // Counting from photos needs more care than matching words.
      output_config: { effort: photos.blocks.length ? 'medium' : 'low', format: { type: 'json_schema', schema: AQ.draftSchema(catalog.map((c) => c.key)) } },
      messages: [{ role: 'user', content: photos.blocks.length
        ? [...photos.blocks, { type: 'text', text: AQ.userPrompt(catalog, text, { photos: photos.blocks.length }) }]
        : AQ.userPrompt(catalog, text) }]
    });
  } catch (e) {
    throw AI.aiHttpsError(e, 'aiQuoteDraft', me.org);
  }
  await AI.meter(me.org, 'quote', response.usage);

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
