// Can a business get its own texting number yet? Asked of the server once per
// session (functions/texting-fns.js textingNumbersAvailable, `probe: true`),
// so Comms and Settings can say "coming soon" up front. Before this, an owner
// followed "Get a business number", typed an area code, pressed Show numbers,
// and only THEN learned numbers weren't open — a door painted on a wall.
//
// `known` stays false until the answer is in; callers render neither the
// offer nor the "coming soon" line until then, so nothing flips on screen.
import { callFunction } from './firestore.js';
import { DEMO } from './demo.js';

export const textingDoor = $state({ known: false, open: false, requested: false });

let asked = false;

export function checkTextingDoor() {
  if (asked) return;
  asked = true;
  if (DEMO) { textingDoor.open = true; textingDoor.known = true; return; }
  callFunction('textingNumbersAvailable', { probe: true })
    .then((r) => { textingDoor.open = r?.open === true; textingDoor.requested = r?.requested === true; })
    // A server that predates the probe answers with its "not-open" refusal;
    // anything else (offline, a cold start that failed) leaves the offer up —
    // the search itself still reports exactly what went wrong.
    .catch((e) => { textingDoor.open = !/not-open|not-configured/.test(String(e?.message || '')); })
    .finally(() => { textingDoor.known = true; });
}
