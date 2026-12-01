// The truck sidekick: the owner texts their own business number from the
// truck and CrewDocket answers. Pure — no Firestore, no Twilio — so every
// sentence it can send is tested (test/sidekick.test.cjs).
//
// What answers right away, by text (reads only):
//   today / tomorrow        the day's stops, one line
//   help                    what it understands
// What waits for a tap in the app (anything that changes the books):
//   done Smith              → "Mark Smith's job done" card on Tell CrewDocket
//   spent $45 gas           → "Log $45 for fuel" card
//   a screenshot / photo    → read by the AI on Tell CrewDocket, then cards
//   anything else           → asked of the AI on Tell CrewDocket
// Writes never happen from a text: they go through the app's own write path
// (numbering, audit stamps, invoices) and the owner's Confirm.
'use strict';

const MAX_SMS = 160;
const TELL_URL = 'app.crewdocket.com/#/tell';

const HELP = 'Text me: today, tomorrow, done Smith, spent $45 gas, or send a screenshot. Changes wait for your tap in CrewDocket.';

function parse(body, mediaCount = 0) {
  const raw = String(body || '').replace(/\s+/g, ' ').trim();
  const t = raw.toLowerCase().replace(/[?!.]+$/, '');
  if (mediaCount > 0) return { kind: 'photo', text: raw };
  if (!t) return { kind: 'help' };
  if (/^(help|commands|\?|menu)$/.test(t)) return { kind: 'help' };
  if (/^(today|today'?s jobs|what'?s on today|who'?s on today)$/.test(t)) return { kind: 'day', when: 'today' };
  if (/^(tomorrow|tmrw|tmr|tomorrow'?s jobs|what'?s on tomorrow|who'?s on tomorrow)$/.test(t)) return { kind: 'day', when: 'tomorrow' };
  let m = /^(?:done|finished|complete[d]?)\s+(?:at\s+|with\s+)?(.{2,60})$/i.exec(raw.replace(/[.!]+$/, ''));
  if (m) return { kind: 'done', name: m[1].trim() };
  m = /^(?:spent|paid|bought|expense)\s+\$?\s*(\d{1,6}(?:\.\d{1,2})?)\s*(?:on|for)?\s*(.{0,80})$/i.exec(raw);
  if (m) {
    const amount = Math.round(parseFloat(m[1]) * 100) / 100;
    if (amount > 0) return { kind: 'spent', amount, item: m[2].trim() };
  }
  return { kind: 'ask', text: raw.slice(0, 600) };
}

/** '13:30' → '1:30', '09:00' → '9', '' → ''. */
function clock(hm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hm || ''));
  if (!m) return '';
  const h = Number(m[1]) % 12 || 12;
  return m[2] === '00' ? String(h) : `${h}:${m[2]}`;
}

const off = (j) => /^(cancell?ed|skipped)$/i.test(String((j && j.status) || '')) || !!(j && j.deletedAt);
const surname = (name) => { const parts = String(name || '').trim().split(/\s+/); return parts.length > 1 ? parts[parts.length - 1] : parts[0] || ''; };

/**
 * One text for a day's stops: "Tomorrow, 3 stops: 9 Miller, 1:30 Lee, 3 Patel · $780".
 * names: Map(clientId → name) for jobs that carry only an id.
 */
function dayReply(jobs, when, names = new Map()) {
  const label = when === 'tomorrow' ? 'Tomorrow' : 'Today';
  const list = (jobs || []).filter((j) => !off(j)).sort((a, b) => String(a.time || '99').localeCompare(String(b.time || '99')));
  if (!list.length) return `${label}: nothing booked.`;
  const total = Math.round(list.reduce((s, j) => s + (Number(j.total) || 0), 0));
  const head = `${label}, ${list.length} stop${list.length === 1 ? '' : 's'}: `;
  const tail = total > 0 ? ` · $${total.toLocaleString('en-CA')}` : '';
  const bits = list.map((j) => {
    const who = surname(j.clientName || names.get(String(j.clientId)) || 'Job');
    return [clock(j.time), who].filter(Boolean).join(' ');
  });
  let out = '';
  for (let i = 0; i < bits.length; i++) {
    const more = bits.length - i - 1;
    const next = (out ? out + ', ' : '') + bits[i];
    const room = MAX_SMS - head.length - tail.length - (more ? ` +${more} more`.length : 0);
    if (next.length > room) { out += ` +${bits.length - i} more`; break; }
    out = next;
  }
  return head + out + tail;
}

/** The answer to anything that waits for a Confirm in the app. */
function queuedReply(cmd) {
  const what = cmd.kind === 'done' ? `Mark ${cmd.name} done`
    : cmd.kind === 'spent' ? `Log $${cmd.amount.toFixed(2)}${cmd.item ? ' ' + cmd.item : ''}`
    : cmd.kind === 'photo' ? 'Got your screenshot'
    : 'Got it';
  return clip(`${what}. Tap Confirm in CrewDocket: ${TELL_URL}`);
}

/** The prompt the app hands the AI for a queued text. */
function promptFor(cmd) {
  switch (cmd.kind) {
    case 'done': return `Mark today's job for ${cmd.name} as done. If there's more than one match, ask me which.`;
    case 'spent': return `Log an expense: $${cmd.amount.toFixed(2)}${cmd.item ? ' for ' + cmd.item : ''}, today. Pick the category.`;
    case 'photo': return cmd.text
      ? `I texted this screenshot with: "${cmd.text}". Do what it asks — show me each change to confirm.`
      : 'I texted this screenshot. If it is a customer message, make or find the client, price it from my price book and book or quote it. If it is a receipt, log it. Show me each change to confirm.';
    default: return cmd.text || '';
  }
}

function clip(s) { s = String(s || ''); return s.length <= MAX_SMS ? s : s.slice(0, MAX_SMS - 1) + '…'; }

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function twimlMessage(text) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${esc(clip(text))}</Message></Response>`;
}

/** Is this sender one of the business's own sidekick phones? */
function isSidekick(from, phones, normalize) {
  if (!from || !Array.isArray(phones)) return false;
  return phones.some((p) => normalize(p) === from);
}

module.exports = { parse, dayReply, queuedReply, promptFor, twimlMessage, isSidekick, clock, HELP, MAX_SMS };
