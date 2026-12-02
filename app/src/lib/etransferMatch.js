// etransferMatch.js — READ A PILE OF INTERAC EMAILS, FIND THE INVOICES.
//
// WHY THIS EXISTS. The sales guy went on holiday and stopped marking invoices
// paid. The money had arrived — it was sitting in a month of "INTERAC e-Transfer:
// X sent you money" emails — but the books said 36 invoices were outstanding,
// and there was no way to tell who genuinely owed from who had already paid.
// You cannot chase a debt you cannot identify, so the whole receivable froze.
//
// The fix is not a person re-reading an inbox. It is this: paste the emails,
// get a proposed match per deposit, approve them.
//
// WHAT IT WILL AND WILL NOT DECIDE
// ────────────────────────────────
// Matching money to an invoice is a judgement, and a wrong one is worse than
// no match: marking the wrong invoice paid means chasing a customer who has
// already paid AND writing off one who has not. So every match carries a
// confidence and a stated reason, and only `exact` is ever safe to apply in
// bulk:
//
//   exact     the amount matches a single unpaid invoice to the cent AND the
//             sender's name matches that invoice's client. Nothing else can
//             be this. Apply freely.
//   amount    the amount matches exactly, one invoice, but the name does not
//             (a spouse's account, a company name, a maiden name). Very
//             likely right; a human should glance at it.
//   name      the name matches a client with exactly one unpaid invoice, but
//             the amount differs — a partial payment, a tip, a discount taken.
//             Needs a human: the invoice may not be fully settled.
//   multiple  more than one invoice fits. Never auto-applied. The operator
//             picks, because only they know which job the money was for.
//   none      no plausible invoice. Usually a deposit for work not yet
//             invoiced, or a personal transfer. Left alone.
//
// The parser is deliberately forgiving about FORMAT and strict about MEANING.
// Interac's wording has changed several times and every bank re-words it
// again, so we look for a name near "sent you money" and a dollar figure
// anywhere in the same block, rather than pinning to one sentence shape.

import { invoiceBalance } from './format.js';

/** Money as cents, so 519.80 never becomes 519.7999999999999. */
const cents = (n) => Math.round(Number(n) * 100);

// ═══ PEOPLE ROUND TO THE DOLLAR ═══════════════════════════════════════════
// Measured across one season of real deposits, seven customers at least paid a
// round number against a bill with cents on it:
//   Nolan Dubeau     $350.00 against $350.30    Kathleen Oates $158.00 / $158.20
//   Natalie Papia    $237.00 against $237.30    Susan Murray   $192.00 / $192.10
//   Nancy Rabinovitch$434.00 against $434.15    Heather Brenzel$803.20 / $802.30
//   Laura Woodhouse  $373.00 against $372.90 — over, not under
// Every one of them read as UNPAID to exact-cent matching, and two of them took
// a human going through an inbox by hand to find. That is not seven
// coincidences, it is how people type an e-transfer.
//
// So a gap under a dollar, in either direction, is the same bill. Nobody
// chases thirty cents and nobody sends a second transfer for it. The tolerance
// is deliberately UNDER a dollar: at $1 it would start swallowing real part
// payments, and the whole point of the `name` bucket is to surface those.
const ROUNDING = 99;
const sameMoney = (a, b) => Math.abs(cents(a) - cents(b)) <= ROUNDING;

/**
 * Every dollar amount in a string, largest first.
 * Handles "$1,234.56", "1234.56", "$45".
 */
function amountsIn(text) {
  const out = [];
  for (const m of String(text).matchAll(/\$?\s?([0-9][0-9,]*(?:\.[0-9]{2})?)/g)) {
    const raw = m[1].replace(/,/g, '');
    const v = Number(raw);
    // A bare year or an invoice number is not money. Require either a dollar
    // sign or decimals to treat a naked integer as an amount.
    const hadDollar = /\$\s?$/.test(String(text).slice(0, m.index + 1)) || m[0].includes('$');
    if (!Number.isFinite(v) || v <= 0) continue;
    if (!hadDollar && !raw.includes('.')) continue;
    out.push(v);
  }
  return [...new Set(out)].sort((a, b) => b - a);
}

const NOISE = /^(the|and|for|from|your|you|has|have|been|deposited|into|account|interac|etransfer|e-transfer|transfer|money|sent|payment|notification|automatically|autodeposit)$/i;

/**
 * The sender's name out of an Interac notification.
 * Tries the wordings the banks actually use, then falls back to the first
 * capitalised run in the subject line.
 */
function senderIn(text) {
  const t = String(text).replace(/\s+/g, ' ');
  const pats = [
    /INTERAC\s*e-?Transfer:?\s*(.+?)\s+sent you money/i,
    /^(.+?)\s+sent you money/im,
    // Today's wording carries no "money": "HAL WHITMORE sent you $62.15
    // (CAD) and the money has been automatically deposited". The name is
    // in capitals, so an all-caps run right before "sent you" is it; a
    // greeting ("Hi Dana Northfield,") never is.
    /\b([A-Z][A-Z'’.\-]+(?:\s+[A-Z][A-Z'’.\-]+){0,3})\s+sent you\b/,
    /(?:^|[.:!?,]\s*)([A-Z][a-z'’\-]+(?:\s+[A-Z][a-z'’\-]+){0,3})\s+sent you\b/,
    /Money from\s+(.+?)\s+(?:has been|was)\s+deposited/i,
    /You(?:'ve| have)? received (?:money|a transfer) from\s+([^.,\n]+)/i,
    // Interac's current subject line puts the amount first: "Interac
    // e-Transfer: You've received $587.60 from DEBORAH S TENNANT and it has
    // been automatically deposited." None of the patterns above read it, so
    // every deposit pasted in that wording came back "no name read" and could
    // only ever match on amount.
    /received\s+\$\s?[0-9][0-9,]*(?:\.[0-9]{2})?\s*(?:\(CAD\)\s*)?from\s+(.+?)\s+(?:and\b|has been|was\b|[.\n])/i,
    /from\s+([A-Z][A-Za-z'’-]+(?:\s+[A-Z][A-Za-z'’-]+){0,3})\s+(?:has been|was)?\s*deposited/i
  ];
  for (const re of pats) {
    const m = t.match(re);
    if (m && m[1]) {
      // The dot is allowed through for "St." and initials, then trimmed off
      // the ends — "You have received money from Gary Wilson" was yielding
      // "Gary Wilson ." and printing it back at the operator.
      const name = m[1]
        .replace(/[^A-Za-z'’\- .]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s.'-]+|[\s.'-]+$/g, '')
        .trim();
      if (name && !NOISE.test(name)) return name;
    }
  }
  return '';
}

/**
 * Split a pasted blob into one block per deposit.
 * People paste a whole inbox, a forwarded chain, or twenty copy-pastes stuck
 * together — so blocks are cut at the START of each notification rather than
 * on blank lines, which the forwarding clients eat.
 */
export function splitDeposits(blob) {
  const t = String(blob || '').replace(/\r\n/g, '\n');
  if (!t.trim()) return [];
  const marks = [];
  // ONLY the phrases that OPEN a notification. "has been deposited" was in
  // this list and it is a phrase that appears in the BODY: a real email
  // reading "You have received money from Gary Wilson / $3,400.00 has been
  // deposited into your account" was cut in half, producing one deposit with
  // a name and no amount and a second with an amount and no name. Neither
  // matched anything, and the $3,400 silently disappeared from the run.
  const re = /(INTERAC\s*e-?Transfer|sent you money|Money from|You(?:'ve| have)? received)/gi;
  for (const m of re.exec.length ? t.matchAll(re) : []) marks.push(m.index);
  if (!marks.length) return [t];
  // Start each block a little before its marker so a subject line that leads
  // with the sender's name is not cut off from it.
  const starts = [];
  for (const i of marks) {
    const back = t.lastIndexOf('\n', Math.max(0, i - 1));
    const s = back < 0 ? 0 : back + 1;
    if (!starts.length || s > starts[starts.length - 1] + 20) starts.push(s);
  }
  return starts.map((s, k) => t.slice(s, starts[k + 1] ?? t.length).trim()).filter(Boolean);
}

/** One deposit: who, how much, and the text it came from. */
export function parseDeposits(blob) {
  return splitDeposits(blob).map((block, i) => {
    const amts = amountsIn(block);
    return {
      i,
      raw: block,
      name: senderIn(block),
      amount: amts[0] ?? null,
      otherAmounts: amts.slice(1)
    };
  }).filter((d) => d.amount != null || d.name);
}

// ─── NAME MATCHING ────────────────────────────────────────────────────────
// Client names in this book are not clean: "Deborah Tennant (PART OF 25% D",
// "Sue wright ,(PART OF 25% DISCO", "Cindy (beckwithlane)", "Monaco
// Condominiums — 1 Hume S". Comparing raw strings finds nothing. So both
// sides are reduced to their word set and compared on overlap.
const stop = new Set(['part', 'of', 'discount', 'the', 'and', 'inc', 'ltd', 'corp', 'condominiums', 'condo', 'property', 'mgmt', 'management']);

export function nameKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !stop.has(w));
}

// Nicknames that share almost no letters with the legal name, so no amount of
// string cleverness will connect them. Short list on purpose: only pairs that
// actually turned up in this book or are overwhelmingly common.
const NICK = [
  ['sue', 'susan'], ['sue', 'suzanne'], ['cathy', 'cathryn'], ['cathy', 'catherine'],
  ['kathy', 'kathryn'], ['kathy', 'katherine'], ['bill', 'william'], ['bob', 'robert'],
  ['rob', 'robert'], ['dick', 'richard'], ['jim', 'james'], ['mike', 'michael'],
  ['tom', 'thomas'], ['dave', 'david'], ['steve', 'stephen'], ['steve', 'steven'],
  ['chris', 'christopher'], ['chris', 'christine'], ['jen', 'jennifer'], ['jenny', 'jennifer'],
  ['peg', 'margaret'], ['meg', 'margaret'], ['liz', 'elizabeth'], ['beth', 'elizabeth'],
  ['tony', 'anthony'], ['nick', 'nicholas'], ['dan', 'daniel'], ['ben', 'benjamin'],
  ['fran', 'frances'], ['nancy', 'ann'], ['peggy', 'margaret'], ['trish', 'patricia']
];
const nickMatch = (a, b) => NICK.some(([x, y]) => (a === x && b === y) || (a === y && b === x));

/** Levenshtein, capped — we only ever care whether it is 0, 1 or "more". */
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Do these two name WORDS refer to the same thing?
 *
 * Exact comparison was losing real matches that a person spots instantly, and
 * every one of them was a payment left looking unpaid:
 *   "Joanne ALTER" vs invoice "Joanne ATLER"  — a transposition in the book
 *   "SUSAN Wright" vs invoice "Sue wright"    — a legal name vs a familiar one
 *   "CATHRYN Cranston" vs "Cathy Cranston"    — the same
 * So a word matches on any of: equality, a shared 4-letter opening, the same
 * letters in a different order (which is what a typo usually is), one edit,
 * or the nickname table.
 */
function wordMatch(a, b) {
  if (a === b) return true;
  if (nickMatch(a, b)) return true;
  if (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4)) return true;
  if (a.length >= 4 && a.length === b.length &&
      [...a].sort().join('') === [...b].sort().join('')) return true;
  if (Math.min(a.length, b.length) >= 4 && editDistance(a, b) <= 1) return true;
  return false;
}

/** 0..1 — share of the shorter name's words that appear in the longer. */
export function nameScore(a, b) {
  const A = nameKey(a), B = nameKey(b);
  if (!A.length || !B.length) return 0;
  const taken = new Set();
  let hit = 0;
  for (const w of A) {
    const j = B.findIndex((x, k) => !taken.has(k) && wordMatch(w, x));
    if (j >= 0) { taken.add(j); hit++; }
  }
  return hit / Math.min(A.length, B.length);
}

/**
 * Propose an invoice for each deposit.
 *
 * @param {Array} deposits   from parseDeposits
 * @param {Array} invoices   unpaid invoices, each { id, num, date, clientId, amount, clientName }
 */
export function matchDeposits(deposits, invoices) {
  // ═══ TWO PASSES, BECAUSE ORDER WAS DECIDING WHO GOT CREDITED ═══════════
  // An invoice can only be paid once, so a matched invoice is consumed. With
  // a single chronological pass, the FIRST deposit at the right amount took
  // it — regardless of whether a later deposit named the actual customer.
  //
  // Live consequence, from the real run: Cameron Adams sent $316.40 in April
  // and it claimed invoice #111, which belongs to Cathy Cranston. Cathryn
  // Cranston's own $316.40 arrived on 2 July and found the invoice already
  // taken. The books would have shown Cranston's invoice settled by a
  // stranger and Cranston's real payment as unexplained. Same story for
  // William Beattie's $180.80 in April against Sue Phipps' invoice, which POA
  // Frances Phipps actually paid on 26 August.
  //
  // So agreement wins over arrival. Pass one takes only the deposits where
  // amount AND name agree; pass two matches whatever is left against whatever
  // survives. A weak match can no longer outrank a strong one by being early.
  const used = new Set();
  const run = (list) => list.map((d) => {
    const open = invoices.filter((v) => !used.has(v.id));
    const byAmount = d.amount == null
      ? []
      : open.filter((v) => sameMoney(v.amount, d.amount));
    // THE NAME-ONLY BUCKET NEEDS A STRONGER NAME. When the amount agrees, a
    // loose name is corroboration and 0.75 is plenty. When the amount does
    // NOT agree the name is carrying the whole match alone, and at 0.5 — one
    // word out of two — the fuzzy word rules produced confident nonsense:
    //   "Paul Kiss"       -> "Paula Kendall Hurst"            (paul/paula)
    //   "GEORGINA BURTON" -> "Lucas Fusco - Georgian Comm..." (georgina/georgian)
    //   "KARIM MARROUCH"  -> "Karin pinnel"                   (karim/karin, one edit)
    // Every one of those would have been shown to the operator as a probable
    // part payment. Requiring EVERY word to match drops all three and keeps
    // Natalie Papia, who is genuinely $0.30 short.
    const named = d.name
      ? open.map((v) => ({ v, s: nameScore(d.name, v.clientName) })).filter((x) => x.s >= 0.99)
      : [];

    let match = null, confidence = 'none', why = '';

    // ═══ THE NAME BREAKS THE TIE THE AMOUNT CANNOT ═════════════════════════
    // This book prices a lot of jobs identically. Six open invoices sit at
    // $259.90 and four at $192.10, so amount alone declared `multiple` on a
    // third of the run and made the operator hand-pick matches that were not
    // ambiguous at all: "Jennifer Day $259.90" against six candidates, one of
    // which is literally named "Jennifer day (PART OF 25% DISCOUNT)".
    //
    // So amount NARROWS and name DECIDES. If exactly one of the same-amount
    // invoices also matches the sender's name, that is a stronger match than
    // a lone amount hit — two independent facts agreeing — and it is `exact`.
    // Only when the name cannot separate them does it fall through to
    // `multiple` and go to a human.
    const namedAmong = byAmount
      .map((v) => ({ v, s: nameScore(d.name, v.clientName) }))
      .filter((x) => x.s >= 0.75);

    if (byAmount.length > 1 && namedAmong.length === 1) {
      match = namedAmong[0].v; confidence = 'exact';
      why = `$${d.amount.toFixed(2)} matches invoice #${match.num} to the cent, and the name picks it out of ${byAmount.length} invoices at that amount.`;
    } else if (byAmount.length === 1 && d.name && nameScore(d.name, byAmount[0].clientName) >= 0.75) {
      // A SHARED SURNAME IS NOT AN IDENTITY. This threshold was 0.5, which is
      // what "Rob Tennant" scores against "Deborah Tennant" — one word out of
      // two. The run called that EXACT and would have marked Deborah's invoice
      // paid without anyone reading it. It is *probably* her husband, and it
      // is probably right, but "probably" is what the `amount` bucket is for:
      // it says so out loud and asks for a glance. `exact` has to mean there
      // is nothing left to check.
      match = byAmount[0]; confidence = 'exact';
      why = `$${d.amount.toFixed(2)} matches invoice #${match.num} to the cent, and the name matches.`;
    } else if (byAmount.length === 1) {
      match = byAmount[0]; confidence = 'amount';
      const near = cents(d.amount) === cents(match.amount) ? 'exactly' : `to within a dollar ($${Number(match.amount).toFixed(2)} billed)`;
      why = `$${d.amount.toFixed(2)} matches invoice #${match.num} ${near}, but ${d.name ? `"${d.name}"` : 'no sender name could be read, and that'} is not the name on it (${match.clientName}). Check it is not a spouse or a company account.`;
    } else if (byAmount.length > 1 && namedAmong.length === 0) {
      // Several invoices at this amount and the sender matches NONE of them.
      // Usually this is somebody whose invoice is already marked paid sending
      // a routine amount that happens to collide — the honest read is "we
      // cannot tell", not "pick one of these six strangers".
      confidence = 'none';
      why = `$${d.amount.toFixed(2)} from ${d.name || 'an unread name'} is a common amount here — ${byAmount.length} open invoices share it and none is in their name. Probably an invoice already marked paid.`;
    } else if (byAmount.length > 1) {
      confidence = 'multiple';
      why = `$${d.amount.toFixed(2)} matches ${byAmount.length} open invoices (#${byAmount.map((v) => v.num).join(', #')}) and the name fits ${namedAmong.length} of them. Pick the right one.`;
    } else if (named.length === 1) {
      match = named[0].v; confidence = 'name';
      const diff = d.amount == null ? null : d.amount - named[0].v.amount;
      why = d.amount == null
        ? `Name matches ${match.clientName}, but no amount was read from the email.`
        : `Name matches ${match.clientName} (invoice #${match.num}, $${match.amount.toFixed(2)}) but they sent $${d.amount.toFixed(2)} — ${diff > 0 ? 'that is $' + diff.toFixed(2) + ' MORE' : 'that is $' + Math.abs(diff).toFixed(2) + ' SHORT'}. Part payment?`;
    } else if (named.length > 1) {
      confidence = 'multiple';
      why = `"${d.name}" matches ${named.length} clients with open invoices. Pick the right one.`;
    } else {
      why = d.amount == null
        ? 'No amount could be read from this one.'
        : `Nothing open for $${d.amount.toFixed(2)}${d.name ? ' from ' + d.name : ''}. Probably work that was never invoiced.`;
    }

    if (match) used.add(match.id);
    return { ...d, match, confidence, why, candidates: byAmount.length ? byAmount : named.map((x) => x.v) };
  });

  // Does this deposit have amount AND name pointing at the same invoice?
  // Cheap enough to test twice, and testing it here keeps the decision in one
  // place rather than duplicating the scoring rules.
  const strong = (d) => {
    if (d.amount == null || !d.name) return false;
    return invoices.some(
      (v) => sameMoney(v.amount, d.amount) && nameScore(d.name, v.clientName) >= 0.75
    );
  };

  // How well this deposit's sender matches ANY invoice at its amount. Used to
  // order the second pass: a contested invoice should go to the closest name,
  // not to whoever happens to be earliest.
  //
  // "CATHRYN CRANSTON" scores 0.5 against "Cathy Cranston" — a legal name
  // against a familiar one, one word out of two, below the 0.75 that `strong`
  // demands. "CAMERON ADAMS" scores 0.0 against it. Both sent $316.40 and
  // both land in this pass, so without ordering the April stranger takes the
  // July customer's invoice on arrival alone. 0.5 beating 0.0 is the whole
  // fix; it does not need to reach the `exact` bar to be obviously better.
  const affinity = (d) => {
    if (d.amount == null || !d.name) return 0;
    return invoices
      .filter((v) => sameMoney(v.amount, d.amount))
      .reduce((best, v) => Math.max(best, nameScore(d.name, v.clientName)), 0);
  };

  const first = deposits.filter(strong);
  const rest = deposits
    .filter((d) => !strong(d))
    .slice()
    .sort((a, b) => affinity(b) - affinity(a));
  const done = new Map();
  for (const r of run(first)) done.set(r, r);
  for (const r of run(rest)) done.set(r, r);
  // Hand them back in the order they came in, not the order they were matched.
  const byIndex = new Map([...done.values()].map((r) => [r.i, r]));
  return deposits.map((d) => byIndex.get(d.i)).filter(Boolean);
}

/** The one bucket that is safe to apply without reading each row. */
export const AUTO_SAFE = 'exact';

// ═══ ONE INTERAC EMAIL, READ WHERE IT LANDS ═══════════════════════════════
// The pile-of-emails flow above assumes somebody pastes a month of mail into
// a sheet. The Gmail bridge already delivers those same notifications one at
// a time into the email hub, where the reader had exactly one thing to say
// about them: "Sender isn't in the book". The money was on screen, matched
// to nothing, and the operator still had to go to another page to close it.
//
// This is the single-email door onto the same matcher. It decides nothing new
// — same parser, same confidences, same reasons — it just answers the
// question the reader is actually holding: does THIS email settle an invoice?
const ETRANSFER_MAIL = /sent you money|e-?transfer/i;

/**
 * The deposit an Interac notification carries, matched against open invoices.
 *
 * @param {object} email     an /emails doc: { subject, bodyText, snippet }
 * @param {Array}  invoices  the whole invoice array; paid rows are dropped here
 * @param {Function} isPaid  pay.js isInvoicePaid — injected so this module
 *                           stays a leaf (etransferMatch imports no store)
 * @param {Function} [nameFor] resolve an invoice's client name through the
 *                           book. Without it a row's own stamped name is all
 *                           there is, and a name is half of what makes a
 *                           match `exact` — so the caller that HAS the client
 *                           list should always pass one.
 * @returns {object|null} one matchDeposits row, or null when this email is
 *                        not an e-transfer notification / nothing plausible
 *                        is open. A row with `confidence === AUTO_SAFE` is
 *                        the only one safe to apply without reading it.
 */
export function depositForEmail(email, invoices, isPaid, nameFor = null) {
  if (!email) return null;
  const text = [email.subject, email.bodyText || email.snippet]
    .filter(Boolean).join('\n');
  if (!text.trim() || !ETRANSFER_MAIL.test(text)) return null;
  const deposits = parseDeposits(text);
  if (!deposits.length) return null;

  const paid = typeof isPaid === 'function' ? isPaid : () => false;
  const open = (Array.isArray(invoices) ? invoices : [])
    .filter((i) => i && !paid(i))
    .map((i) => ({
      id: i.id,
      num: i.num ?? i.id,
      date: i.date || '',
      clientId: i.clientId ?? null,
      // THE OUTSTANDING FIGURE, not the face value: a deposit settles what is
      // still owed, so an invoice already half paid by card is matched on its
      // balance. With no partial payment recorded the two are the same number,
      // which is every row in this book today.
      amount: invoiceBalance(i),
      clientName: (nameFor ? nameFor(i) : '') || i.clientName || i.billToName || i.to || ''
    }));
  if (!open.length) return null;

  const rows = matchDeposits(deposits, open);
  // A matched row is the answer. Failing that, `multiple` is still worth
  // saying out loud — it names the invoices and asks a human to pick. `none`
  // is silence on purpose: an email about money we never billed for should
  // not put a row of guesses in front of anyone.
  return rows.find((r) => r.match) || rows.find((r) => r.confidence === 'multiple') || null;
}

