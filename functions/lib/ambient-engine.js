// Ambient engine v2: the judgement. Pure — the model client is passed in — so
// the same code runs on the server and on the test bench
// (functions/eval/ambient-bench.mjs). Intake (cleaning, threads, the cheap
// gate) stays in ./ambient.js.
//
// Three versions of the truth, kept apart on purpose:
//   discussed  what the conversation is about right now      (stage)
//   agreed     what both sides actually committed to          (date, time, price)
//   recorded   what CrewDocket already has                    (context: client, jobs)
// A card is the gap between agreed and recorded, never the chat itself.
'use strict';

const { APPS } = require('./ambient.js');

const clip = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

const STAGES = ['none', 'inquiry', 'quote_requested', 'negotiating', 'agreed', 'changed', 'cancelled', 'issue'];
const ACTIONS = ['none', 'book', 'quote', 'reschedule', 'cancel', 'lead', 'review'];
/** Stages the owner is asked about; the rest are followed quietly. */
const ACTIONABLE = new Set(['inquiry', 'quote_requested', 'agreed', 'changed', 'cancelled', 'issue']);
/** Stages that only matter while the customer is waiting on the owner. */
const WAITING = new Set(['inquiry', 'quote_requested', 'issue']);
const MISSING = ['day', 'time', 'price', 'address', 'service'];

const SYSTEM = `You are the office manager for a small outdoor service business in Canada (window cleaning, gutters, pressure washing, lawn care, snow removal and similar). You read the owner's text conversation with one person and report the CURRENT state of any business deal in it with the report_deal tool.

How to judge:
- Read the whole conversation, oldest first. The latest word wins: if the price or day changed along the way, report the final one and list what moved in "changes".
- "agreed" needs a proposal and a yes from the OTHER side, either way round:
  * The customer asks for something specific ("can you do the gutters Friday?", "while you're here can you add the gutters?") and the owner says yes to it ("Friday works", "yep, $340 total"). That is agreed: the customer does not need to reply again. Whatever the owner added (a time, a price) is part of the deal.
  * The owner offers something specific and the customer accepts: "works", "perfect", "see you then", "sign us up", "booked", "ok see u then", or a bare thumbs up / 👍 / 👌 reply to the offer.
  A missing price never blocks "agreed": report it in missing.
- "negotiating": still open. The owner offered and the customer has not answered, or answered with "might", "should", "if", "let me check", "I'll talk to my wife", "I'll get back to you", a counter-offer or a new question.
- "quote_requested" is only while nobody has given them a price yet. Once a price was given, it is "negotiating" until they accept.
- If CrewDocket already has a booked job for this person and the conversation moves it, adds or removes work, or changes its price, the stage is "changed" with action "reschedule" and existing_job_id set. If they call it off, "cancelled" with action "cancel" and existing_job_id.
- If the conversation only confirms or chats about a booked job with the same day, time and price, the stage is "none": nothing new to record.
- "quote_requested": they asked what something costs (action "quote"). "inquiry": a new person asking about services (action "lead"). "issue": a complaint, a fix-it request, a refund or billing problem (action "review").
- "none": personal or family chat, friends, suppliers selling to the owner, wrong numbers, thanks after a job, day-of logistics like "running late". Anything that is not a customer deal for this business.
- Dates: use the calendar to turn "Thursday", "tmrw", "next Tuesday", "the 15th" into YYYY-MM-DD. A weekday name means the next one from today. If the day is truly unclear, leave date null and add "day" to missing.
- Price: only a total someone actually wrote for this job. Add stated parts if they did ("$180 plus $48" = 228). Never fill a price from the price book; leave price null and add "price" to missing.
- summary: under 70 characters, as the owner would say it: "<Name>: <day> <time>, <work>, <price>". Use the saved client name when known.
- confidence: how sure you are of the stage and the details, 0 to 1.
- reason: one short sentence quoting the deciding words.
Never invent a name, address, day, time or price.`;

const TOOL = {
  name: 'report_deal',
  description: 'Report the current state of the business deal in this conversation.',
  input_schema: {
    type: 'object',
    required: ['stage', 'action', 'summary', 'confidence', 'reason'],
    properties: {
      stage: { type: 'string', enum: STAGES },
      action: { type: 'string', enum: ACTIONS },
      summary: { type: 'string' },
      customer_name: { type: ['string', 'null'] },
      service: { type: ['string', 'null'] },
      address: { type: ['string', 'null'] },
      date: { type: ['string', 'null'], description: 'YYYY-MM-DD' },
      time: { type: ['string', 'null'], description: 'HH:MM 24h, or morning / afternoon / evening' },
      price: { type: ['number', 'null'], description: 'Total agreed before tax, only if someone wrote it' },
      existing_job_id: { type: ['string', 'null'] },
      changes: { type: 'array', items: { type: 'string' } },
      missing: { type: 'array', items: { type: 'string', enum: MISSING } },
      confidence: { type: 'number' },
      reason: { type: 'string' }
    }
  }
};

const DAY = 86400000;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const label = (t) => { const d = new Date(t); return `${WD[d.getUTCDay()]} ${MO[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const noon = (day) => Date.parse(day + 'T12:00:00Z');

/** Today and the next 15 days, each with its date, so the model never does calendar math. */
function calendar(today) {
  const out = [];
  for (let i = 0; i < 16; i++) {
    const t = noon(today) + i * DAY;
    out.push(`${label(t)}${i === 0 ? ' (today)' : i === 1 ? ' (tomorrow)' : ''} = ${iso(t)}`);
  }
  return out.join('\n');
}

const money = (n) => (n != null && Number.isFinite(Number(n)) ? `$${Math.round(Number(n) * 100) / 100}` : '');

/** What CrewDocket already has for this person, in a few lines. */
function contextBlock(ctx = {}) {
  const lines = [];
  if (ctx.client) lines.push(`Saved client: ${clip(ctx.client.name, 60)}${ctx.client.address ? ', ' + clip(ctx.client.address, 80) : ''} (matched by phone number).`);
  else lines.push('Not a saved client.');
  const jobs = Array.isArray(ctx.jobs) ? ctx.jobs.slice(0, 5) : [];
  if (jobs.length) {
    lines.push('Their booked jobs:');
    for (const j of jobs) lines.push(`- id ${j.id}: ${label(noon(j.date))}${j.time ? ' ' + j.time : ''} · ${clip(j.service, 50)}${j.price != null ? ' · ' + money(j.price) : ''}`);
  } else if (ctx.client) lines.push('No upcoming jobs booked for them.');
  const book = Array.isArray(ctx.catalog) ? ctx.catalog.filter((s) => s && s.rate != null).slice(0, 14) : [];
  if (book.length) lines.push('Price book (to name the work only, never to fill in a price): ' + book.map((s) => `${clip(s.label, 40)} ${money(s.rate)}${s.unit && s.unit !== 'flat' ? ' ' + s.unit : ''}`).join('; '));
  return lines.join('\n');
}

function transcript(thread) {
  const name = thread.title || 'Customer';
  return (thread.msgs || []).map((m) => `${m.me ? 'Owner' : name}: ${m.text}`).join('\n');
}

function prompt({ thread, today, previous, context }) {
  const before = previous && previous.summary
    ? `\n\nWhat you reported after the earlier messages: ${previous.stage}: ${previous.summary}. Update it from the whole conversation.`
    : '';
  return `Calendar:\n${calendar(today)}\n\nWhat CrewDocket already knows:\n${contextBlock(context)}\n\nConversation with "${thread.title}" via ${APPS[thread.app] || 'text'} (oldest first):\n${transcript(thread)}${before}`;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The tool input, checked and trimmed. Null when unusable. */
function parseReport(input, ctx = {}) {
  if (!input || typeof input !== 'object' || !STAGES.includes(input.stage)) return null;
  const jobIds = new Set((ctx.jobs || []).map((j) => String(j.id)));
  const stage = input.stage;
  let action = ACTIONS.includes(input.action) ? input.action : 'none';
  if (!ACTIONABLE.has(stage)) action = 'none';
  const p = Number(input.price);
  const price = input.price != null && Number.isFinite(p) && p > 0 && p < 100000 ? Math.round(p * 100) / 100 : null;
  const date = typeof input.date === 'string' && ISO_DAY.test(input.date) ? input.date : null;
  // The model sometimes leaves the summary out (most often on a move). Build
  // one from the facts it did give, so the card still says what changed.
  let summary = clip(input.summary, 90);
  if (!summary) {
    const who = clip(input.customer_name, 40) || clip(ctx.client && ctx.client.name, 40);
    const facts = [date && label(noon(date)), clip(input.time, 20), clip(input.service, 40), price != null && money(price)].filter(Boolean).join(', ');
    if (facts) summary = clip(`${who ? who + ': ' : ''}${{ changed: 'moved to ', cancelled: 'cancelled ' }[stage] || ''}${facts}`, 90);
  }
  return {
    stage, action,
    summary,
    customer: clip(input.customer_name, 60),
    service: clip(input.service, 60),
    address: clip(input.address, 120),
    date,
    time: clip(input.time, 20) || null,
    price,
    // Only a job that really is theirs: the model cannot point at someone else's.
    job: input.existing_job_id != null && jobIds.has(String(input.existing_job_id)) ? String(input.existing_job_id) : null,
    changes: Array.isArray(input.changes) ? input.changes.map((c) => clip(c, 40)).filter(Boolean).slice(0, 3) : [],
    missing: Array.isArray(input.missing) ? [...new Set(input.missing.filter((m) => MISSING.includes(m)))] : [],
    confidence: Math.max(0, Math.min(1, Number(input.confidence) || 0)),
    reason: clip(input.reason, 200)
  };
}

/**
 * Ask the model once. `client` has messages.create (the Anthropic SDK or a
 * stand-in). Returns { report, usage, raw }; report is null when unusable.
 */
async function judge(client, { thread, today, previous, context, model }) {
  const r = await client.messages.create({
    model,
    // 400 cut moves off before the summary and reason (seen Dec 17); only
    // tokens actually written are billed, so the headroom costs nothing.
    max_tokens: 1024,
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    tools: [TOOL],
    tool_choice: { type: 'tool', name: 'report_deal' },
    messages: [{ role: 'user', content: prompt({ thread, today, previous, context }) }]
  });
  const use = (r.content || []).find((b) => b.type === 'tool_use' && b.name === 'report_deal');
  return { report: parseReport(use && use.input, context), usage: r.usage || null, raw: use ? use.input : null };
}

const SOON = /\b(today|tonight|this (morning|afternoon|evening)|asap|right now|in an hour)\b/i;

/** A reply that only acknowledges: a tapback, "ok", "thanks", "no problem", a lone emoji. */
const ACK = /^(liked|loved|emphasi[sz]ed|laughed at|disliked|questioned|reacted\b)|^(ok(ay)?|k|kk|thanks?|thank you|ty|thx|no problem|np|no worries|sounds good|will do|perfect|great|cool|got it|understood|all good)\b/i;
const isAck = (m) => {
  const s = String(m && m.text != null ? m.text : '').trim();
  if (!s) return false;
  // A tapback quotes the owner's words, so it can be long; anything else that
  // asks or says more than a few words is a real reply, not an acknowledgement.
  if (/^(liked|loved|emphasi[sz]ed|laughed at|disliked|questioned)\s/i.test(s)) return true;
  if (s.includes('?') || s.length > 40) return false;
  if (ACK.test(s)) return true;
  return s.length <= 4 && !/[a-z0-9]/i.test(s);   // 👍 🙏 ok-emoji only
};

/**
 * True when the owner made the last real move and the other side only
 * acknowledged it, e.g. the owner called a job off for weather and the
 * customer said "Thank you for the update". The owner already knows, so a
 * card waits quietly instead of buzzing.
 */
function ownerMadeTheMove(thread) {
  const msgs = thread && Array.isArray(thread.msgs) ? thread.msgs : [];
  let i = msgs.length - 1;
  while (i >= 0 && !msgs[i].me) i--;
  if (i < 0) return false;
  const after = msgs.slice(i + 1);
  return after.every(isAck);
}

/**
 * The decision, kept out of the model:
 *   'quiet'     follow it, show nothing (negotiating, personal, unsure)
 *   'card'      a card waits in the assistant and the roundup mentions it
 *   'interrupt' a card and a buzz now (today or tomorrow, or a cancellation)
 */
function decide(report, today, thread) {
  if (!report || !ACTIONABLE.has(report.stage) || report.action === 'none') return 'quiet';
  if (report.confidence < 0.6) return 'quiet';
  // A card with nothing to say is worse than none.
  if (!String(report.summary || '').trim()) return 'quiet';
  // A question the owner already answered is not waiting on them: nothing to nudge.
  const last = thread && Array.isArray(thread.msgs) ? thread.msgs[thread.msgs.length - 1] : null;
  if (WAITING.has(report.stage) && last && last.me) return 'quiet';
  // The owner made this change himself (a weather call-off, a move he offered
  // and they acknowledged): record it, never buzz him about his own decision.
  if ((report.stage === 'cancelled' || report.stage === 'changed') && ownerMadeTheMove(thread)) return 'card';
  const tomorrow = iso(noon(today) + DAY);
  const soon = report.stage === 'cancelled'
    || report.date === today || report.date === tomorrow
    || SOON.test(report.summary);
  return soon ? 'interrupt' : 'card';
}

/** Same deal, same facts → same card; any fact changing makes a new version. */
function factsKey(r) {
  return [r.stage, r.action, r.date || '', r.time || '', r.price == null ? '' : r.price, r.job || ''].join('|');
}

/** The words the assistant starts from when the owner taps the card. */
function seedPrompt(thread, r) {
  const what = { book: 'Book this', quote: 'Prepare a quote for this', reschedule: 'Update the booked job for this', cancel: 'Cancel the booked job for this', lead: 'Add this as a lead', review: 'Help me handle this' }[r.action] || 'Handle this';
  const facts = [r.date && `day ${r.date}`, r.time && `time ${r.time}`, r.price != null && `price $${r.price}`, r.job && `existing job ${r.job}`, r.address && `address ${r.address}`].filter(Boolean).join(', ');
  return `${what}. ${facts ? `Understood so far: ${facts}. ` : ''}From my ${APPS[thread.app] || 'messages'} conversation with ${thread.title}:\n\n${transcript(thread)}`;
}

module.exports = { STAGES, ACTIONS, ACTIONABLE, SYSTEM, TOOL, calendar, contextBlock, transcript, prompt, parseReport, judge, decide, ownerMadeTheMove, factsKey, seedPrompt };
