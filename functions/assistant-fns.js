// aiChat — one turn of Ask CrewDocket.
//
//   callable { probe: true }   → { ok, configured }
//   callable { messages }      → { ok, content, stop, usage }
//
// The app runs the conversation: it sends the history (append-only), gets
// back the model's turn, runs any read tools against its own data, turns
// write tools into Confirm cards, and sends the results on the next call.
// This function holds the key and the fixed prompt and tools, checks what
// it's sent, caps and meters each business, and never touches business data.

'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const AI = require('./lib/ai/gateway.js');
const A = require('./lib/ai/assistant.js');
const { requireMember } = require('./lib/http.js');

const OFFICE = ['owner', 'admin', 'sales'];
const DAILY_CAP = 400;   // model calls a day (a question is usually two or three)

exports.aiChat = onCall({ secrets: [AI.ANTHROPIC_API_KEY], timeoutSeconds: 120, memory: '512MiB' }, async (request) => {
  const me = requireMember(request);
  if (!OFFICE.includes(me.role)) throw new HttpsError('permission-denied', 'The assistant is for the office.');
  if (request.data?.probe === true) return { ok: true, configured: AI.configured() && !(await AI.platformOff()) };

  const checked = A.checkMessages(request.data?.messages);
  if (checked.error) throw new HttpsError('invalid-argument', checked.error, { reason: checked.error });

  await AI.guard(me.org, 'assistant', DAILY_CAP);

  let response;
  try {
    response = await AI.client({ timeout: 100000 }).beta.messages.create({
      model: AI.modelFor(checked.messages),
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01'],
      fallbacks: 'default',
      // Thinking stays on; a block that no longer matches its conversation
      // (a thread cut short on the device) is dropped rather than failing.
      thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
      output_config: { effort: 'low' },   // commands, not essays: thinks only when it has to
      cache_control: { type: 'ephemeral' },
      system: A.SYSTEM,
      tools: A.TOOLS,
      messages: checked.messages
    });
  } catch (e) {
    throw AI.aiHttpsError(e, 'aiChat', me.org);
  }
  await AI.meter(me.org, 'assistant', response.usage);

  if (response.stop_reason === 'refusal') {
    logger.warn('aiChat: declined', { org: me.org, category: response.stop_details && response.stop_details.category });
    return { ok: true, stop: 'refusal', content: [{ type: 'text', text: "I can't help with that one — ask me about your jobs, customers, money or quotes." }], usage: null };
  }
  const content = A.echoable(response.content);
  logger.info('aiChat', { org: me.org, stop: response.stop_reason, tools: content.filter((b) => b.type === 'tool_use').map((b) => b.name), in: response.usage && response.usage.input_tokens, out: response.usage && response.usage.output_tokens, cached: response.usage && response.usage.cache_read_input_tokens });
  return {
    ok: true,
    stop: response.stop_reason,
    content,
    usage: { input: response.usage?.input_tokens || 0, output: response.usage?.output_tokens || 0 }
  };
});
