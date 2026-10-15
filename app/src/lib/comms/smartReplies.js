// Quick replies for the Comms composer. Its own module, one hop off the
// boot path: only the conversation pane reads it, and it sat in
// comms.svelte.js, which the sign-in screen loads.
import { businessName, ownerFirstName } from '../business.js';

// ─────────────── Smart replies ───────────────
// Quick one-tap replies surfaced above the composer. Per-context aware.
//
// These render as their own button label, so each one is doing two jobs: it
// has to read as a chip AND stand on its own as a whole sent message. Keep
// them short, complete sentences — no fragments like "Confirming for
// tomorrow" that land in someone's phone as half a thought. No internal
// shorthand either: a stranger does not know what "CWC" is.
//
// ASCII HYPHENS for the same reason DEFAULT_TEMPLATES uses them: applySmartReply
// drops the chip's text into the composer verbatim, so every string here is a
// sent SMS body and an em dash in one doubles its price.
export const SMART_REPLIES = {
  // Each client line says WHEN it fits. They used to show on every client
  // conversation in this order, so the first thing offered under a complaint
  // about streaky windows was "On our way now." The pane shows only the
  // lines the moment calls for (ConversationPane smartRepliesForActive).
  // No apostrophes in these comments: the encoding test scans this block.
  client: [
    { when: 'sorry',    text: "So sorry about that - we'll make it right. When can we come back?" },
    { when: 'today',    text: "On our way now." },
    { when: 'today',    text: "Running about 15 min behind - sorry." },
    { when: 'done',     text: "All done for today - thanks!" },
    { when: 'tomorrow', text: "Confirmed for tomorrow, see you then." },
    { when: 'any',      text: "Thanks!" },
    { when: 'booked',   text: "Sorry - can we move this to another day?" }
  ],
  lead: [
    "Thanks for reaching out - happy to help.",
    "What day works best for a quote?",
    "What's the address? I'll price it up.",
    "We're booking about two weeks out."
  ],
  // `unknown` is a getter, not a frozen array: the intro chip names the owner
  // and the business, and those are settings-backed (business.js) — a second
  // operator must never introduce themselves as somebody else. With an empty
  // settings map the resolvers return today's compiled literals, so the chip
  // is byte-identical for the current business. Reading it inside a $derived
  // tracks store.settings like any other read, so the chip re-renders the
  // moment the owner saves a new name.
  get unknown() {
    return [
      "Hi, sorry - who's this?",
      "Thanks - can you tell me a bit more?",
      `Hi, it's ${ownerFirstName()} from ${businessName()} - how can I help?`
    ];
  }
};
