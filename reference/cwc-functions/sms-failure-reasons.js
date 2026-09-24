// Operator-English explanations for Twilio send-failure codes, kept from
// CWC's functions/metering.js when it was retired. The new per-business
// texting functions reuse this table; app/scripts/sms-reasons.test.mjs holds
// it and the client's smsReasons.js in agreement.

/** Operator English per code. `todo` is the next move, not a restatement. */
const SEND_FAILURE_REASONS = {
  20003: { why: "Twilio refused the account — the credentials are wrong, the account is suspended, or THE BALANCE IS GONE. Twilio answers all three with the same word.",
           todo: "Check the Twilio balance and the account status before resuming." },
  20005: { why: "The Twilio account is not active — suspended or closed.", todo: "Open the Twilio console. Nothing sends until the account is live." },
  20008: { why: "Test credentials were used against the live sending endpoint.", todo: "The live Account SID and Auth Token need to be set on the function." },
  21408: { why: "This account is not permitted to send to that region.", todo: "Enable the region in Twilio's Messaging Geo Permissions." },
  21606: { why: "The business number cannot send texts — wrong number, or not SMS-capable.", todo: "Check the From number in the Twilio console." },
  20429: { why: "Twilio is rate-limiting the run.", todo: "Nothing. The run slows itself down and keeps going." },
  21611: { why: "The business number has too many texts already queued.", todo: "Nothing. The run slows itself down and keeps going." },
  31206: { why: "Twilio is rate-limiting the run.", todo: "Nothing. The run slows itself down and keeps going." },
  30410: { why: "The carrier never answered Twilio in time — the message expired in the queue. Common on a congested network, and it says nothing about the number itself.",
           todo: "Give it one more try. If the same number times out repeatedly, call them instead." },
  21211: { why: "That number is not a valid phone number.", todo: "Fix the number on the record." },
  21214: { why: "That number cannot be reached.", todo: "Call them, or get a new number." },
  21217: { why: "That number does not look valid.", todo: "Fix the number on the record." },
  21610: { why: "That number texted STOP.", todo: "Leave it. They opted out." },
  21612: { why: "That number cannot receive texts right now.", todo: "Call them instead." },
  21614: { why: "That is not a mobile number.", todo: "Call them instead. It will never receive a text." },
  30003: { why: "The handset was unreachable.", todo: "Worth one more try, or a phone call." },
  30004: { why: "That number blocked messages from this line.", todo: "Call them instead." },
  30005: { why: "The number does not exist.", todo: "Get the right number." },
  30006: { why: "That is a landline.", todo: "Call them instead. It will never receive a text." },
  30007: { why: "The carrier filtered it as spam.", todo: "Worth one more try." },
  30008: { why: "The carrier gave no reason.", todo: "Worth one more try." },
};

module.exports = { SEND_FAILURE_REASONS };
