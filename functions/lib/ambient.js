// Ambient: CrewDocket picks up what customers agree to in the owner's own
// messaging apps (Android listener → ambientIngest) and asks before acting.
// Everything here is pure, for the tests; ambient-fns.js does the I/O.
//
//   cleanItems(raw)          the messages a phone sent, checked and trimmed
//   threadKey(app, title)    one stable id per conversation
//   mergeThread(old, items)  the conversation's last MAX_KEEP messages, no repeats
//   worthAsking(msgs)        cheap gate before any model call
//   prompt(thread, today)    what the model is asked
//   parseVerdict(text)       the model's JSON answer, checked
//   summaryKey(v)            what "the same pickup" means, for de-duplication
'use strict';

const crypto = require('crypto');

const MAX_ITEMS = 25;      // per upload
const MAX_KEEP = 20;       // per conversation
const MAX_TEXT = 600;      // per message

const APPS = {
  'com.google.android.apps.messaging': 'Messages',
  'com.samsung.android.messaging': 'Samsung Messages',
  'com.whatsapp': 'WhatsApp',
  'com.whatsapp.w4b': 'WhatsApp Business',
  'com.facebook.orca': 'Messenger',
  'com.facebook.mlite': 'Messenger Lite',
  'org.thoughtcrime.securesms': 'Signal',
  'com.textra': 'Textra',
  'com.apple.MobileSMS': 'iMessage'
};

const clip = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

function cleanItems(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw.slice(0, MAX_ITEMS)) {
    if (!r || typeof r !== 'object') continue;
    const app = clip(r.app, 80);
    const text = clip(r.text, MAX_TEXT);
    const title = clip(r.title || r.sender, 80);
    if (!APPS[app] || !text || !title) continue;
    const ts = Number(r.ts);
    out.push({
      app, title, text,
      sender: clip(r.sender, 80) || title,
      phone: clip(r.phone, 60),
      me: r.me === true,
      ts: Number.isFinite(ts) && ts > 0 ? Math.round(ts) : Date.now()
    });
  }
  return out;
}

function threadKey(app, title) {
  return crypto.createHash('sha256').update(`${app}\u0000${String(title).toLowerCase()}`).digest('hex').slice(0, 32);
}

function mergeThread(old, items) {
  const seen = new Set();
  const all = [...(Array.isArray(old) ? old : []), ...items]
    .filter((m) => { const k = `${m.me ? 1 : 0}|${m.text}|${Math.round(m.ts / 60000)}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.ts - b.ts);
  return all.slice(-MAX_KEEP).map(({ sender, text, me, ts }) => ({ sender, text, me, ts }));
}

// Words and shapes that show up when a job is being arranged. A thread with
// none of them in its newest messages never costs a model call.
const SIGNAL = /\b(book|booked|booking|quote|estimate|price|cost|how much|\$\s?\d|\d+\s?(?:dollars|bucks)|tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|next week|this week|am\b|pm\b|\d{1,2}(?::\d{2})?\s?(?:am|pm)|o'?clock|works|perfect|sounds good|see you|confirm|cancel|reschedule|move it|rain|windows?|gutters?|eaves|eavestroughs?|lawn|snow|plow|lights|pressure wash|clean)/i;

function worthAsking(msgs) {
  const recent = (msgs || []).slice(-4);
  if (!recent.length) return false;
  // The owner's own last word often settles it ("Thursday at 10 then, $280"),
  // so either side can open the question; nothing is booked from this alone.
  return recent.some((m) => SIGNAL.test(m.text));
}

const SYSTEM = `You keep track of a service business owner's deals with customers (window cleaning, gutters, lawn care, snow removal, pressure washing and similar), one conversation at a time. Customers change their minds all day: days move, services get added or dropped, prices change. You keep the CURRENT state of the deal and say whether the owner should act now.

Answer with ONE JSON object and nothing else:
{"stage":"inquiry"|"negotiating"|"agreed"|"changed"|"cancelled"|"quote_requested"|"none","action":"book"|"quote"|"reschedule"|"cancel"|"lead"|"none","summary":"...","customer":"...","service":"...","when":"...","price":number|null,"changes":["..."],"confidence":0.0-1.0}

Stages:
- "agreed": both sides settled a job (a day, the work, and a price if one was discussed). action "book".
- "changed": an already agreed or booked job moved, or its work or price changed, and the customer accepted. action "reschedule" (or "book" if it was never booked).
- "cancelled": the customer called it off. action "cancel".
- "quote_requested": they asked what something costs. action "quote".
- "inquiry": a new person asking about services, nothing settled. action "lead".
- "negotiating": still going back and forth ("Thursday might work", "let me check with my husband", conditional answers). action "none". Do NOT ask the owner to act yet.
- "none": personal chat, small talk, or nothing new. action "none".

Rules:
- "Thursday works" or "let's do Thursday" from the customer settles a day. "Might", "should", "if", "let me check" do not.
- The latest word wins. If the owner offered $420 and later $280 for less work and the customer said yes, the price is $280.
- summary: under 70 characters, the final deal as an owner reads it on a lock screen, e.g. "Sarah: Thu afternoon, windows only, $280".
- changes: up to 3 short notes of what moved since it started, e.g. "Tuesday → Thursday", "Gutters dropped", "$420 → $280". Empty if nothing changed.
- Only report what the messages say. Never guess a price, a day or an acceptance. Use null or leave it out.
- Personal or family conversations are always stage "none".`;

function transcript(thread) {
  return (thread.msgs || []).map((m) => `${m.me ? 'Owner' : (m.sender || thread.title)}: ${m.text}`).join('\n');
}

function prompt(thread, todayLabel, previous) {
  const before = previous && previous.summary ? `\n\nWhat you understood before these newest messages: ${previous.stage || previous.action}: ${previous.summary}` : '';
  return `Today is ${todayLabel}. App: ${APPS[thread.app] || thread.app}. Conversation with "${thread.title}" (oldest first; "Owner" is the business owner):\n\n${transcript(thread)}${before}\n\nWhat is the deal now, and should the owner act?`;
}

const ACTIONS = new Set(['book', 'quote', 'reschedule', 'cancel', 'lead', 'none']);
const STAGES = new Set(['inquiry', 'negotiating', 'agreed', 'changed', 'cancelled', 'quote_requested', 'none']);

function parseVerdict(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let v;
  try { v = JSON.parse(m[0]); } catch (_) { return null; }
  if (!v || !ACTIONS.has(v.action)) return null;
  const confidence = Math.max(0, Math.min(1, Number(v.confidence) || 0));
  const price = Number.isFinite(Number(v.price)) && Number(v.price) > 0 ? Math.round(Number(v.price) * 100) / 100 : null;
  const stage = STAGES.has(v.stage) ? v.stage : (v.action === 'none' ? 'none' : 'agreed');
  // A deal still being worked out never asks the owner to act.
  const action = stage === 'negotiating' || stage === 'none' ? 'none' : v.action;
  return {
    stage,
    action,
    service: clip(v.service, 60),
    changes: Array.isArray(v.changes) ? v.changes.map((c) => clip(c, 40)).filter(Boolean).slice(0, 3) : [],
    summary: clip(v.summary, 90),
    customer: clip(v.customer, 60),
    when: clip(v.when, 60),
    price,
    confidence
  };
}

/** Same customer, same kind of thing, same words → the same pickup. */
function summaryKey(threadId, v) {
  return crypto.createHash('sha256').update(`${threadId}|${v.action}|${String(v.summary).toLowerCase().replace(/\s+/g, ' ')}`).digest('hex').slice(0, 24);
}

/** A pickup worth a ping: something to do, and the model is sure enough. */
const worthPinging = (v) => !!v && v.action !== 'none' && v.confidence >= 0.6 && !!v.summary;

/**
 * Whether a pickup is worth buzzing the phone now, or can wait for the
 * midday / end-of-day roundup. Quiet is the default: only a cancellation or
 * something happening today or tomorrow interrupts.
 */
const SOON = /\b(today|tonight|this (morning|afternoon|evening)|tomorrow|tmrw|asap|right now|in an hour|in \d+ (min|minutes|hours?))\b/i;
function urgent(v) {
  if (!v) return false;
  if (v.stage === 'cancelled') return true;
  return SOON.test(`${v.when || ''} ${v.summary || ''}`);
}

/** The customer's own latest words, shown on the card as the proof. */
function evidence(thread) {
  return (thread.msgs || []).filter((m) => !m.me).slice(-2).map((m) => clip(m.text, 140));
}

/** The words the assistant starts from when the owner taps the pickup. */
function seedPrompt(thread, v) {
  const what = { book: 'Book this', quote: 'Prepare a quote for this', reschedule: 'Move this visit', cancel: 'Cancel this visit', lead: 'Add this as a lead' }[v.action] || 'Handle this';
  return `${what}. From my ${APPS[thread.app] || 'messages'} conversation with ${thread.title}:\n\n${transcript(thread)}`;
}

module.exports = { urgent, evidence, STAGES, APPS, MAX_ITEMS, MAX_KEEP, cleanItems, threadKey, mergeThread, worthAsking, SYSTEM, prompt, parseVerdict, summaryKey, worthPinging, seedPrompt, transcript };
