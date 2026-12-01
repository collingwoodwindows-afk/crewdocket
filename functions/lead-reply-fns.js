// leadReplyDraft — a new request arrives with its first reply already written.
//
// Firestore trigger on orgs/{org}/leads/{id} created. For requests from
// outside (the request form, a customer's page), where AI is switched on:
// the model writes the reply in the owner's voice from the request and the
// days the business has room on, and it's stamped on the lead as aiReply
// for the owner to edit and send. Nothing is sent. Where AI is off, or the
// draft breaks a rule (lib/aireply.js), the app shows its plain reply.

'use strict';

const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const AI = require('./lib/ai/gateway.js');
const RP = require('./lib/aireply.js');
const { todayIn } = require('./lib/hub.js');
const { openDays } = require('./hub-ask-fns.js');

const db = () => admin.firestore();
const DAILY_CAP = 150;

exports.leadReplyDraft = onDocumentCreated({ document: 'orgs/{org}/leads/{id}', secrets: [AI.ANTHROPIC_API_KEY], timeoutSeconds: 90 }, async (event) => {
  const lead = event.data && event.data.data();
  const org = event.params.org;
  if (!RP.wantsReply(lead)) return;
  if (!AI.configured() || await AI.platformOff()) return;
  if (!(await AI.allow(org, 'reply', DAILY_CAP))) return;

  const shared = (await db().doc(`orgs/${org}/meta/shared`).get()).data() || {};
  const settings = shared.settings || {};
  const biz = settings.business || {};
  const today = todayIn(biz.timeZone);
  let days = [];
  try { days = (await openDays(org, settings, today)).slice(0, 3).map((d) => d.date); } catch (_) { days = []; }

  let response;
  try {
    response = await AI.client({ timeout: 60000 }).beta.messages.create({
      model: AI.fastModel(),   // a short friendly reply: the cheap model does it fine
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: RP.SYSTEM,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: RP.SCHEMA } },
      messages: [{ role: 'user', content: RP.replyPrompt({ lead, business: biz.name, owner: biz.ownerFirstName || String(biz.ownerName || '').split(/\s+/)[0], trade: settings.trade && settings.trade.key, days, today }) }]
    });
  } catch (e) {
    logger.warn('leadReplyDraft: model call failed', { org, lead: event.params.id, err: e.message });
    return;
  }
  await AI.meter(org, 'reply', response.usage);
  if (response.stop_reason === 'refusal') return;
  let text = null;
  for (const b of response.content || []) {
    if (b.type === 'text' && b.text) { try { text = JSON.parse(b.text).reply; } catch (_) { text = null; } }
  }
  const reply = RP.cleanReply(text, lead);
  if (!reply) { logger.info('leadReplyDraft: draft dropped by the rules', { org, lead: event.params.id }); return; }
  await event.data.ref.update({ aiReply: { text: reply, at: new Date().toISOString(), days } });
  logger.info('leadReplyDraft', { org, lead: event.params.id });
});
