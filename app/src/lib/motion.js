// ─── Release physics — ONE system ────────────────────────────────────────
// Every dismissal gesture in this app ends the same way: the distance still
// to travel is divided by the speed the finger was actually moving when it
// let go. A flick snaps; a slow release eases; nothing runs on a fixed timer,
// which is the difference between "animated" and "physical".
//
// It was written for the comms deck (lib/comms/ui.js) and used by four
// gestures there while the sheet kernel, the one layer people drag most,
// closed on a fixed 280ms whatever the release speed — two release laws in
// one app. This file is the single home: a runes-free leaf that imports
// nothing, so both the overlay kernel (Modal.svelte) and the comms deck can
// hold the same physics without either importing the other.
//
// The clamps are the whole law: below ~80ms a transition reads as a jump cut,
// above ~220ms the panel feels like it is dragging the phone behind it, and
// the 0.55px/ms velocity floor stops a dead-stop release (v ~ 0) from
// dividing by nothing and producing a half-second crawl.
const REL_MIN_MS = 80;
const REL_MAX_MS = 220;
const REL_V_FLOOR = 0.55;   // px per ms

/**
 * How long the rest of a released gesture should take.
 * @param {number} remainingPx distance still to travel
 * @param {number} vx          release velocity, px/ms (sign ignored)
 * @returns {number} milliseconds, clamped to [80, 220]
 */
export function releaseMs(remainingPx, vx) {
  const v = Math.max(Math.abs(vx) || 0, REL_V_FLOOR);
  const ms = (Math.max(0, remainingPx) || 0) / v;
  return Math.round(Math.max(REL_MIN_MS, Math.min(REL_MAX_MS, ms)));
}
