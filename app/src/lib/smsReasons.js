// smsReasons.js — what a Twilio code MEANS, in one runes-free leaf.
//
// Imports nothing, exports plain functions and frozen tables, so the send
// path (comms.svelte.js), the conversation pane, the campaign records and a
// plain-node test can all read the same answer without dragging the store
// or Firebase in behind it.
//
// Two questions live here:
//   twilioKind(code)        — which error KIND a refused send belongs to, in
//                             the vocabulary firestore.js's kindOf() speaks
//                             ('optout' | 'badnumber' | 'blocked' | 'toolong'
//                             | 'service' | null). The send path stamps it on
//                             the thrown Error's `.code`; every toast site
//                             then reads a sentence, never a number.
//   undeliveredReason(code) — plain English for a delivery receipt that came
//                             back undelivered, with what to DO about it.
//
// The server's own table (functions/metering.js SEND_FAILURE_REASONS) is the
// other half of this; v2/scripts/sms-reasons.test.mjs holds the two to the
// same intent per code.

/**
 * Which error kind a Twilio error code belongs to. Null when the code says
 * nothing about the recipient or the service — the caller then falls back to
 * the HTTP status, and finally to 'unknown'.
 *
 *   21610             they texted STOP                          -> 'optout'
 *   21211 21614 21408 not a number / not a mobile / region off  -> 'badnumber'
 *   30003..30007      the carrier could not deliver to it        -> 'blocked'
 *   21617             the body is over Twilio's ceiling          -> 'toolong'
 *   20429 31206       Twilio is rate-limiting us                 -> 'service'
 */
export function twilioKind(code) {
  const n = Number(code);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n === 21610) return 'optout';
  if (n === 21211 || n === 21614 || n === 21408) return 'badnumber';
  if (n >= 30003 && n <= 30007) return 'blocked';
  if (n === 21617) return 'toolong';
  if (n === 20429 || n === 31206) return 'service';
  return null;
}

/**
 * The idempotency key a composed message carries to twilioSend, sanitised.
 * Lowercase, [a-z0-9_-], 8 to 64 characters; anything else is null and the
 * POST goes out without one (an old server ignores the key anyway). The key
 * is minted ONCE per composed message and re-used on every retry of it, so a
 * retry whose first attempt actually left can never text the customer twice.
 */
export function claimKeyFor(requestId) {
  const s = String(requestId ?? '').trim().toLowerCase();
  return /^[a-z0-9_-]{8,64}$/.test(s) ? s : null;
}

// A number that hard-fails is not a line in a report. It is a customer the
// owner has LOST THE ABILITY TO CONTACT and does not know it: the phone
// changed, the digits were typed wrong at the door three years ago, or the
// field holds a landline. Left as a statistic it is discovered by silence —
// six months of wondering why a job never came back.
//
// So the blast is the moment it gets found, and it gets found with the reason
// attached. Twilio names the cause on the receipt and the causes are not
// interchangeable: 30006 means CALL THEM, this is a landline and no amount of
// texting will ever work; 30005 means the number is dead and the record needs
// a new one; 30007 is a spam filter and is worth one more try.

export const UNDELIVERED_CODES = Object.freeze({
  30003: { why: 'The handset was unreachable — switched off, out of coverage, or blocking us.', action: 'retry' },
  30004: { why: 'That number has blocked messages from this line.',                            action: 'call'  },
  30005: { why: 'The number does not exist — disconnected, or a digit is wrong.',              action: 'fix'   },
  30006: { why: 'That is a landline, or a carrier that cannot receive texts.',                 action: 'call'  },
  30007: { why: 'The carrier filtered it as spam.',                                            action: 'retry' },
  30008: { why: 'The carrier gave no reason.',                                                 action: 'retry' },
  30410: { why: 'The carrier never answered — it timed out in the queue.',                     action: 'retry' },
  21610: { why: 'That number has texted STOP.',                                                action: 'none'  }
});

const UNDELIVERED_ACTIONS = Object.freeze({
  fix:   'Get the right number — this one is not a working line.',
  call:  'Call them instead. This number cannot receive a text, ever.',
  retry: 'Worth one more try, or a phone call.',
  none:  'Leave it. They opted out.'
});

/** Plain English for a Twilio delivery error, with what to DO about it. */
export function undeliveredReason(code) {
  const n = Number(code) || 0;
  const hit = UNDELIVERED_CODES[n];
  const action = hit?.action || 'retry';
  return {
    code: n || null,
    why: hit?.why || 'The carrier did not deliver it and gave no code.',
    action,
    todo: UNDELIVERED_ACTIONS[action],
    // A number that can NEVER receive a text, as opposed to one that happened
    // not to this time. Only this half is worth changing a record over.
    dead: action === 'fix' || action === 'call'
  };
}
