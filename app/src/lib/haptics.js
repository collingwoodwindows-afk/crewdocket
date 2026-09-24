// ─── The haptic grammar — ONE implementation ─────────────────────────────
// Three ticks, and they mean three different things:
//   cross  (8ms)  a drag has just crossed the line where releasing commits;
//                 the sheet tells the thumb it will let go before the thumb
//                 has to guess.
//   commit (10ms) it committed: the sheet left, the money moved, the text
//                 went out.
//   hold   (12ms) a press-and-hold was recognised.
//
// The three-line helper existed in four places (the overlay kernel, the comms
// deck, the thread list, the conversation pane) plus loose navigator.vibrate
// calls in five more, so "what does a tick mean here" had no answer. It has
// one now, and this file imports nothing: any layer can hold it.
//
// Optional everywhere — desktop, iOS Safari and locked-down devices all
// return undefined or throw, and a missing tick is never worth an exception.
//
// AND IT IS NOT GATED ON prefers-reduced-motion — ON PURPOSE. Two review
// passes have flagged this as an ungated motion channel; it is not one, and
// the next pass should stop here rather than "fix" it. That setting is about
// VISUAL motion: parallax, slides, spins, the things that trigger vestibular
// symptoms in the eye. A 10ms tick under a fingertip triggers none of that,
// and iOS itself keeps haptics on under Reduce Motion for exactly this
// reason. More to the point, the tick is the ONLY feedback a send gets when
// the toast is behind the on-screen keyboard — suppressing it for the users
// most likely to have other accessibility settings on would take away a
// confirmation, not a distraction. If a user wants no vibration they turn
// vibration off at the OS, which is the switch that actually means it and
// which navigator.vibrate already honours.
export const HAPTIC = Object.freeze({ cross: 8, commit: 10, hold: 12 });

// ─── iPhone ──────────────────────────────────────────────────────────────
// navigator.vibrate does not exist in iOS Safari, so on the phone this app is
// built for every tick above was silent. What iOS DOES give a web page is the
// system haptic that fires when a native switch control flips: since 17.4 a
// checkbox with the `switch` attribute is that control, and flipping it from
// inside a user gesture plays the same short tap the Settings app makes. One
// hidden switch, flipped by a label click, is the whole mechanism — no
// permission, no API, no library. It is one haptic (the grammar's three
// lengths collapse to it), and it only plays inside a user activation, which
// is where every tick here is fired from anyway: a touchend, a click.
// Engines without the control (`switch` is not on HTMLInputElement) never
// build it, and vibrate() carries Android exactly as before.
let iosSwitch = null;   // null = not tried; false = not available; element = ready
function iosSwitchLabel() {
  if (iosSwitch !== null) return iosSwitch;
  iosSwitch = false;
  try {
    if (typeof document === 'undefined' || typeof HTMLInputElement === 'undefined') return iosSwitch;
    if (!('switch' in HTMLInputElement.prototype)) return iosSwitch;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') return iosSwitch;
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    label.setAttribute('aria-hidden', 'true');
    // Off-canvas and inert to the pointer, but NOT display:none — a control
    // that is not rendered does not flip, and a flip is the whole point.
    label.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;';
    label.appendChild(input);
    (document.body || document.documentElement).appendChild(label);
    iosSwitch = label;
  } catch (_) { iosSwitch = false; }
  return iosSwitch;
}

/** Fire one tick. Never throws, never blocks, never required. */
export function haptic(ms) {
  try {
    if (typeof navigator === 'undefined') return;
    // Before the first tap of a session a browser refuses to vibrate and
    // Chrome writes a console error for the attempt; a tick fired from a
    // programmatic close or a timer on a fresh page is not worth that noise.
    if (navigator.userActivation && navigator.userActivation.hasBeenActive === false) return;
    if (typeof navigator.vibrate === 'function') { navigator.vibrate(ms); return; }
    const label = iosSwitchLabel();
    if (label) label.click();
  } catch (_) { /* haptics are a nicety */ }
}
