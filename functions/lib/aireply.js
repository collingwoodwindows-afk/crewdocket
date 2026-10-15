// Speed to lead, the AI half — the first reply to a new request (tested in node).
//
// Written in the owner's voice from the request (name, what they asked, the
// estimate the form showed, when they want it, their message) and the days
// the business has room on. The model never makes a price or a promise: a
// reply naming any dollar figure other than the estimate the customer was
// already shown is thrown away (the app then offers its plain reply).

'use strict';

const SYSTEM = [
  'You write the first reply to a new customer request for a small outdoor service business (window cleaning, lawn care, gutters and the like), in the owner\'s voice, to be sent by text.',
  'Rules:',
  '- Warm and plain, like a tradesperson texting: first name, thanks, what they asked about, then the next step. Under 320 characters. No emojis, no exclamation-mark pile-ups, no corporate phrasing.',
  '- If the request shows an estimate, you may say the form showed about that amount before tax and that the owner will confirm it after a look. Never state any other price, discount or promise.',
  '- If open days are given, offer the first two as options ("I could come by Tuesday or Wednesday — would either work?"). Otherwise ask when suits them.',
  '- If their message raises something that changes the job (a second storey, a dog, a locked gate), acknowledge it in a few words.',
  '- Sign with the owner\'s first name and the business name.',
  '- Plain text only.'
].join('\n');

const SCHEMA = { type: 'object', additionalProperties: false, required: ['reply'], properties: { reply: { type: 'string' } } };

const clip = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

/** The user turn: the business, the open days, the request. */
function replyPrompt({ lead, business, owner, trade, days, today }) {
  const lines = [
    `Business: ${clip(business, 80) || 'the business'}${trade ? ' (' + clip(trade, 40) + ')' : ''}. Owner's first name: ${clip(owner, 30) || '(none)'}.`,
    `Today: ${today}. Open days: ${(days || []).length ? days.join(', ') : 'none given'}.`,
    `Request from: ${clip(lead.name, 80) || '(no name)'}.`,
    `Asked about: ${clip(lead.service, 160) || '(not said)'}.`
  ];
  if (lead.estimate && Number(lead.estimate.total) > 0) lines.push(`The form showed them an estimate of $${Math.round(Number(lead.estimate.total))} before tax.`);
  if (lead.timing) lines.push(`When they want it: ${clip(lead.timing, 40)}.`);
  const said = clip(String(lead.notes || '').replace(require('./leads.js').NOTE_DAY_RE, '').replace(/Estimate shown:[^.]*\.(\s*[^.]*·[^.]*\.)*/g, ''), 600);
  if (said) lines.push(`Their request, as filed: ${said}`);
  return lines.join('\n');
}

/** The model's reply, kept only if it holds to the rules. */
function cleanReply(text, lead) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length < 20) return null;
  const allowed = lead && lead.estimate && Number(lead.estimate.total) > 0 ? Math.round(Number(lead.estimate.total)) : null;
  for (const m of t.matchAll(/\$\s?([\d,]+(?:\.\d{1,2})?)/g)) {
    const n = Math.round(Number(m[1].replace(/,/g, '')));
    if (allowed == null || n !== allowed) return null;
  }
  if (/\b\d{1,2}\s?% off|\bdiscount|\bfree of charge|\bguarantee/i.test(t)) return null;
  return t.slice(0, 480);
}

/** Which new leads get one: requests that came in from outside (form, customer page). */
function wantsReply(lead) {
  if (!lead || lead.aiReply || lead.lastContacted) return false;
  if (!(lead.phone || lead.email)) return false;
  return ['web', 'customer page'].includes(String(lead.source || '')) || lead.webLead === true;
}

module.exports = { SYSTEM, SCHEMA, replyPrompt, cleanReply, wantsReply };
