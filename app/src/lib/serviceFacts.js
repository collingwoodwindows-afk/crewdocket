// serviceFacts.js — WHAT THE BUSINESS ACTUALLY OFFERS, in the owner's words.
//
// WHY THIS FILE EXISTS. A customer answered the winter interest check with
// "do you supply the lights or rent them?" — a completely ordinary question
// that neither the parser nor an AI can answer, because the answer is not in
// the conversation, not in the price book, and not derivable from anything.
// It is a business decision that lives in one person's head.
//
// So it lives here instead, once, and three consumers read it:
//   1. draftReply() — answers the common questions with no AI call at all
//   2. the AI drafting endpoint — as ground truth in its prompt, so it can
//      answer a phrasing nobody predicted WITHOUT inventing the facts
//   3. the operator — this is the honest, readable statement of the offer
//
// THE RULE: every line here is something the owner has actually said is true.
// Nothing aspirational, nothing inferred from a competitor. If an answer is
// not yet decided, it is absent, and the drafter falls through to "let me
// check and come back to you" — which is the correct reply to an open
// question, and infinitely better than a confident guess a customer books on.

/**
 * @typedef {object} ServiceFact
 * @property {string}   key       stable id
 * @property {string}   label     human name
 * @property {string}   status    'offered' | 'exploring'  — exploring means an
 *                                interest check is out and nothing is promised
 * @property {string[]} cues      words that NAME this service in a customer's
 *                                text; used to break ties between services
 *                                that answer the same generic question
 * @property {Array<{what: string, price: number, per?: string}>} [pricing]
 * @property {string[]} includes  what the customer gets, plainly
 * @property {Array<{q: string, a: string, match: string[]}>} answers
 *                                common questions, the owner's answer, and the
 *                                words that identify the question in a text
 */

/** @type {ServiceFact[]} */
// EMPTY, ON PURPOSE. This file came over from CWC Pro holding one business's
// snow and Christmas-lights offer — its prices, its machine, its January
// takedown — and every CrewDocket business then drafted those answers, with
// those prices, to its own customers. Facts belong to the business that
// states them, so the product ships with none: answerFor() finds nothing,
// and a question gets a blank draft for a person to write, which is the
// honest output. When owners can write their own answers, they land here.
export const SERVICE_FACTS = [];

const norm = (s) => String(s || '').toLowerCase();

// ═══ WORD BOUNDARIES, NOT SUBSTRINGS ═══════════════════════════════════════
// A customer wrote "Thanks for including me in your service texts. The Blue
// Water community has snow removal included in our fees" — a polite no. The
// drafter answered "yes, salting is included in the price, not an extra."
//
// The cue that fired was 'ice', matching inside "serv-ICE-  texts". One
// accidental substring was enough to produce a confident, completely
// unrelated answer, aimed at a customer, with a price in it.
//
// It was not the only collision. Auditing every cue under seven characters:
//   'ice'   also inside service, services, nice, price, invoice, office, advice
//   'store' also inside STOREY  — "two storey" would have fired the storage answer
//   'own'   also inside owner, downtown
//   'fix'   also inside fixed, fixing
//   'buy'   also inside buying
//
// So cues match WORDS. Multi-word cues ("how much", "take down") keep their
// internal spacing flexible, because people type "how  much" and "how much?".
// Cues that are ordinary English before they are question cues. Each one is
// real vocabulary for its answer, and each one also turns up in sentences that
// are asking nothing: "I own the house", "the light by the dead tree", "we can
// fix a time", "what's your rate for windows". They count as evidence only
// alongside a cue that carries the question by itself.
const WEAK_CUES = new Set([
  'own', 'mine', 'buy', 'dead', 'fix', 'rate', 'cost', 'charge', 'quote',
  'provide', 'store', 'ice', 'sand', 'around', 'based', 'always', 'local',
  'season', 'contract', 'monthly', 'clearing', 'winter', 'storm', 'path'
]);

const cueCache = new Map();
function cueRe(cue) {
  let re = cueCache.get(cue);
  if (!re) {
    const esc = norm(cue).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    // \b is wrong against a cue like '$' that starts with a non-word char, so
    // the boundary is only asserted on the sides that are actually wordy.
    const lead = /^\w/.test(norm(cue)) ? '\\b' : '';
    const tail = /\w$/.test(norm(cue)) ? '\\b' : '';
    re = new RegExp(lead + esc + tail, 'i');
    cueCache.set(cue, re);
  }
  return re;
}

/**
 * The best stored answer for a customer's question, or null.
 *
 * WHY THE SERVICE BONUS EXISTS. Both services answer "how much does it cost?",
 * and both question entries match on the same generic cues — 'how much',
 * 'price', 'cost'. With a flat score the first service in the array won every
 * pricing question, so "how much for the lights?" was answered with the price
 * of a driveway plow. A wrong price is worse than no answer: a customer books
 * on it and then it is an argument in December.
 *
 * WHY `confident` EXISTS, separately. Scoring picks the BEST match; it says
 * nothing about whether the best is any good.
 *
 * Word boundaries stop ACCIDENTAL matches ('ice' inside "service"). They do
 * nothing about cues that match correctly and still mean nothing: a customer
 * writing "I own the house next door" really does contain the word 'own', a
 * cue on the do-you-supply-the-lights answer. The word is there; it just is
 * not a question about who buys the bulbs.
 *
 * So each answer's cues are split by whether they identify the question ON
 * THEIR OWN. 'salt', 'supply', 'storage', 'how much' do — a text containing
 * one is asking that question. WEAK_CUES do not: they are ordinary words that
 * happen to appear in the answer's vocabulary, and they only count as evidence
 * alongside something else.
 *
 * Callers putting text in front of a customer must check `confident`;
 * `bodyAnswer` in drafts.svelte.js does, and falls through to an empty draft
 * for a human to write rather than guessing.
 *
 * @param {string} text        the customer's message
 * @param {string[]} [scope]   limit to these service keys (e.g. what they
 *                             replied to). Omit to search everything.
 */
export function answerFor(text, scope = null) {
  const t = norm(text);
  if (!t) return null;
  let best = null;
  for (const svc of SERVICE_FACTS) {
    if (scope && scope.length && !scope.includes(svc.key)) continue;
    let named = 0;
    for (const cue of svc.cues || []) if (cueRe(cue).test(t)) named++;
    for (const a of svc.answers) {
      const matched = a.match.filter((cue) => cueRe(cue).test(t));
      if (!matched.length) continue;
      // Cap the bonus so a message stuffed with six snow words cannot drown
      // out the question cue that identifies WHICH question was asked.
      const score = matched.length + Math.min(named, 3) * 4;
      if (!best || score > best.score) {
        const specific = matched.some((c) => !WEAK_CUES.has(norm(c)));
        best = {
          score,
          hits: matched.length,
          matched,
          named,
          confident: matched.length >= 2 || specific,
          service: svc.key,
          label: svc.label,
          question: a.q,
          answer: a.a
        };
      }
    }
  }
  return best;
}

/**
 * The whole offer as plain lines — what the AI drafting endpoint is handed as
 * ground truth, and what a human can read to check it is still true.
 */
export function factSheet() {
  return SERVICE_FACTS.map(s => {
    const head = `${s.label} (${s.status === 'exploring' ? 'gauging interest, nothing promised yet' : 'offered'})`;
    const inc = s.includes.map(i => `  - ${i}`).join('\n');
    const price = (s.pricing || [])
      .map(p => `  $${p.price}${p.per ? ' per ' + p.per : ''} — ${p.what}`)
      .join('\n');
    const qa = s.answers.map(a => `  Q: ${a.q}\n  A: ${a.a}`).join('\n');
    return [head, inc, price, qa].filter(Boolean).join('\n');
  }).join('\n\n');
}
