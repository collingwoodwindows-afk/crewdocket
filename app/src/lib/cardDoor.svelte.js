// Can a business take card payments yet? Asked of the server once per
// session (functions/stripe-fns.js stripeConnect `status`), so the Settings
// index can say "Coming soon" — the same thing the Card payments section says
// — instead of "Off", which reads as a switch the owner could flip today.
//
// `known` stays false until the answer is in; callers keep their neutral
// wording until then, so nothing flips on screen. A failed probe answers
// `configured: true` — an unknown is not a claim that it's coming.
import { callFunction } from './firestore.js';
import { DEMO } from './demo.js';

export const cardDoor = $state({ known: false, configured: false });

let asked = false;

export function checkCardDoor() {
  if (asked) return;
  asked = true;
  if (DEMO) { cardDoor.configured = true; cardDoor.known = true; return; }
  callFunction('stripeConnect', { action: 'status' })
    .then((r) => { cardDoor.configured = r?.configured === true; })
    .catch(() => { cardDoor.configured = true; })
    .finally(() => { cardDoor.known = true; });
}
