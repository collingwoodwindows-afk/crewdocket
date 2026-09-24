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
export const SERVICE_FACTS = [
  {
    key: 'xmas-lights',
    label: 'Christmas lights',
    cues: ['light', 'lights', 'lighting', 'xmas', 'christmas', 'holiday', 'bulb', 'roofline', 'decorat'],
    status: 'offered',
    // PRICING — set by the owner 2026-08-31, and checked against the market
    // the same day. The check is worth recording, because the headline
    // comparison is misleading in a way that would be easy to panic over.
    //
    // The published Ontario range is $3-8 per linear foot, but that is almost
    // always the SELL model: the lights are bought in year one and become the
    // customer's property, so year two onward is labour only and drops 30-50%.
    // We run the LEASE model — we buy the lights, we store them, we test and
    // replace them, and the customer never owns or houses anything and pays
    // the same every year. Different product, so the per-foot numbers are not
    // like for like. Over three years on a 150ft roofline the customer pays us
    // roughly 2.4x what the sell model would cost them, and what they buy with
    // that is never touching a light, a ladder or a storage bin again.
    //
    // KNOWN SOFT SPOT: a two storey is about 62% more man-hours than a single
    // (19 vs 12 on 150ft) but only +22% in price, so the hardest and most
    // dangerous jobs earn the LEAST per hour (~$87/man-hr vs ~$113). If these
    // rates are ever revisited, that gap is the thing to fix — not the level.
    pricing: [
      { what: 'Single storey', price: 9, per: 'linear foot' },
      { what: 'Two storey', price: 11, per: 'linear foot' }
    ],
    includes: [
      'We supply the lights — you are not buying or storing anything',
      'We put them up',
      'We take them down in January',
      'We store them for you between seasons',
      'We test every set each year before it goes up, so a dead bulb is our problem, not yours'
    ],
    answers: [
      {
        q: 'How much do the lights cost?',
        a: 'It works out to $9 a foot for a single storey and $11 a foot if we are working two storeys, and that covers the lights themselves, putting them up, taking them down in January, and storing them the rest of the year. Most houses land somewhere between $900 and $1,600. Happy to come measure and give you the exact number before you decide — no charge for that.',
        match: ['how much', 'cost', 'price', 'pricing', 'rate', 'quote', 'charge', 'ballpark', 'per foot', 'a foot']
      },
      {
        q: 'Do you supply the lights or do I?',
        a: 'We supply them — you are not buying anything. We put them up, take them down in January, and store them for you in between. We test every set before it goes up, so if one does not work that is on us to sort out, not you.',
        match: ['supply', 'supplied', 'rent', 'rental', 'provide', 'own', 'mine', 'buy', 'purchase']
      },
      {
        q: 'What happens to them after Christmas / do I have to store them?',
        a: 'Nothing for you to do — we come back in January, take everything down, and store it all until next season. No boxes in your garage.',
        match: ['store', 'storage', 'january', 'takedown', 'take down', 'after christmas', 'garage']
      },
      {
        q: 'What if a bulb or a strand stops working?',
        a: 'We test every set each year before it goes up, and if something fails while it is up we come back and fix it. You are not troubleshooting lights in December.',
        match: ['broken', 'burn out', 'burnt', 'stop working', 'does not work', 'doesnt work', 'dead', 'bulb', 'fix']
      }
    ]
  },
  {
    key: 'snow',
    label: 'Snow clearing',
    cues: ['snow', 'plow', 'plough', 'driveway', 'shovel', 'salt', 'ice', 'walkway', 'clearing', 'winter', 'storm'],
    status: 'offered',
    // ON CALL ONLY — decided 2026-08-26 after the interest check came back at
    // nine real yeses. A seasonal contract in the Collingwood/Blue Mountains
    // snow belt (330cm+/yr) is unlimited visits for a fixed price, which hands
    // every heavy winter straight to the operator as a loss. Per-visit keeps
    // the revenue attached to the work.
    //
    // PRICE CHECK 2026-08-31: contracted Ontario route work runs $35-90 a
    // visit for a two-car driveway. We sit above the top of that, and that is
    // correct rather than greedy: on-call carries no volume guarantee and no
    // route density (a single dispatch, not the twelfth house on one street),
    // salting is included where others bill it separately, and snow-belt
    // events drop more per storm so each clear takes longer.
    //
    // RAISED 2026-08-31 by the owner, from $60/$110 to $80/$115 — before any
    // of it had been quoted to a customer. Nothing was under-priced out in
    // the world; the drafts carrying the old figures were rewritten the same
    // day.
    //
    // ═══ THE WALKWAY IS AN ADD-ON, NEVER A JOB ═══════════════════════════
    // $25 is the price of clearing a walk WHILE THE MACHINE IS ALREADY THERE.
    // It is not the price of a visit. Sending a truck and an operator across
    // Collingwood in a storm to hand-shovel one path earns $25 against an
    // hour of driving, and the first person who books it that way teaches
    // everyone else that it is on the menu. So the walkway price only ever
    // appears attached to a driveway, and the answer that quotes it says the
    // combined figure rather than the $25 on its own.
    pricing: [
      { what: 'Single-car driveway', price: 80 },
      { what: 'Double-car driveway', price: 115 },
      { what: 'Walkway', price: 25, per: 'each, added to a driveway clear' }
    ],
    includes: [
      'On call, per visit - no seasonal contract and no commitment',
      'Salting included in every price',
      'Walkways, steps and paths are $25 each, added on to a driveway',
      'Our Bobcat Toolcat stays in the area all winter'
    ],
    answers: [
      {
        q: 'How much / what does it cost?',
        a: 'On call, per visit: $80 for a single-car driveway and $115 for a double, salting included in both. Walkways, steps and paths are $25 each on top of a driveway. No seasonal contract, no commitment - you call when you need us.',
        match: ['how much', 'cost', 'price', 'pricing', 'rate', 'quote', 'charge']
      },
      {
        q: 'Is it seasonal or per visit?',
        a: 'Per visit, on call. We are not doing seasonal contracts this winter - you call when you want it cleared and you only pay for the visits you actually use.',
        match: ['per storm', 'seasonal', 'season', 'contract', 'monthly', 'per visit', 'on call']
      },
      {
        q: 'Do you do the walkway, the steps, a path round the back?',
        // Quotes the COMBINED figure, never the bare $25. See the walkway note
        // above: $25 is an add-on rate, and a customer who hears it on its own
        // reasonably books a $25 visit we cannot afford to make.
        a: 'Yes - we do walks, steps and paths by hand with salt down after. They are $25 each added to a driveway clear, so a driveway and a front walk together is $105 for a single-car and $140 for a double. We do not run out for a walkway on its own, only alongside the driveway.',
        match: ['walkway', 'walk way', 'walk', 'steps', 'step', 'path', 'pathway', 'porch', 'shovel', 'shovelling', 'shoveling', 'by hand', 'back door', 'side door']
      },
      {
        q: 'Do you salt too?',
        a: 'Yes - salting is included in the price, not an extra.',
        match: ['salt', 'salting', 'ice', 'sand']
      },
      {
        q: 'Are you around all winter / will you actually show up?',
        a: 'Our Toolcat stays in the area the whole season, so we are not driving in from somewhere else when a storm hits.',
        match: ['show up', 'reliable', 'all winter', 'always', 'around', 'based', 'local']
      }
    ]
  }
];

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
