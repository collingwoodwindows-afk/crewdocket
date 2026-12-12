// Presentational helpers shared by the Comms surface (route + ThreadList /
// ConversationPane / ContextRail). Pure formatting — NO messaging logic here;
// sends/subscriptions live in comms.svelte.js and are not touched.
//
// Three sections:
//   1. formatting        — ts / fullTs / initials / dayLabel / isUnresponded
//   2. interaction       — the six Svelte actions (stickToBottom … rowSwipe)
//   3. TRIAGE            — campaignMembership / threadSignals / rankThread /
//                          topReason / orderThreads / rankBand / matchParts:
//                          the inbox's ORDER, the words it shows for it, and
//                          where a search hit. Pure, no DOM, no store — so
//                          v2/scripts/inbox-triage.test.mjs drives the real
//                          shipped functions rather than a re-description.

// ONE phone key in the app: forms.js owns the rule (parsePhone → E.164 →
// bare digits) and every duplicate-detection path already compares on it.
// The triage section matches a thread against a campaign roster on the
// PHONE, never on the card id — the same rule flagOptOut uses, because a
// blast and a STOP are both about the number, not the card it sits on.
import { phoneKey } from '../forms.js';
import { clockTime } from '../format.js';
// The two app-wide gesture primitives. See the release-physics note below.
import { releaseMs } from '../motion.js';
import { haptic } from '../haptics.js';

// Short relative timestamp for thread rows: 45s / 12m / 3h / 5d / "Jun 2".
export function ts(d) {
  try {
    const v = d?.toDate ? d.toDate() : (d ? new Date(d) : null);
    if (!v) return '';
    const now = new Date();
    const diff = (now - v) / 1000;
    if (diff < 60)        return Math.floor(diff) + 's';
    if (diff < 3600)      return Math.floor(diff / 60) + 'm';
    if (diff < 86400)     return Math.floor(diff / 3600) + 'h';
    if (diff < 86400 * 7) return Math.floor(diff / 86400) + 'd';
    return v.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
  } catch (e) { return ''; }
}

// Full timestamp for tooltips + message meta: "3:42 p.m." today, else
// "Jun 2 · 3:42 p.m.".
export function fullTs(d) {
  try {
    const v = d?.toDate ? d.toDate() : (d ? new Date(d) : null);
    if (!v) return '';
    const now = new Date();
    const sameDay = v.toDateString() === now.toDateString();
    if (sameDay) return clockTime(v);
    return v.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) + ' · ' + clockTime(v);
  } catch (e) { return ''; }
}

// Avatar initials. Phone-like strings collapse to their last two digits so
// unknown numbers still get a stable, readable badge.
export function initials(s) {
  if (!s) return '?';
  const raw = String(s).trim();
  if (/^[\d\s()+\-.]+$/.test(raw)) {
    const digits = raw.replace(/\D/g, '');
    if (digits.length >= 2) return digits.slice(-2);
    return '#' + (digits || '');
  }
  const p = raw.split(/\s+/);
  // First CODE POINT, not first code unit: a name that starts with an emoji
  // would otherwise yield half a surrogate pair, which renders as a broken
  // glyph and makes encodeURIComponent() throw.
  const first = (w) => (w ? [...w][0] : '') || '';
  return ((first(p[0]) || '?') + first(p[1])).toUpperCase();
}

/* ───────── WHO SENT THIS, when it was not you ─────────
   Every outbound message has carried a stamped `sentBy {uid,email,role}` and
   a `sender` provenance string since the send function was written, and no
   surface in the app has ever rendered either. On a one-person business that
   costs nothing. On a crew it is the difference between "the customer was
   told we're coming at nine" and "who told them that".

   The rules, in the order they are asked:

     · A CREW NAME beats everything, because it is the fact the reader cannot
       reconstruct. Crew accounts live on the internal @cwc-pro.local domain,
       so the local-part IS the name — no roster lookup, no second index that
       can disagree with the account.
     · Your OWN sends say nothing. A bubble on the right is already yours;
       labelling it is chrome.
     · `sentBy` is not always an object: a client-written scheduled doc stamps
       the string 'v2-app'. A string is not a person and never renders as one.
     · Only then, PROVENANCE — the two paths a person did not type into the
       composer, said as what happened rather than as a code. Campaign sends
       are deliberately absent: the bubble already carries the campaign line.

   @param {object} m           the message doc
   @param {string} viewerEmail the signed-in account's email
   @returns {string} a phrase, or '' when there is nothing worth saying */
export function senderLabel(m, viewerEmail = '') {
  const by = m?.sentBy;
  const email = (by && typeof by === 'object') ? String(by.email || '').trim() : '';
  if (email) {
    const mine = String(viewerEmail || '').trim().toLowerCase();
    if (mine && email.toLowerCase() === mine) return '';
    const local = email.split('@')[0].replace(/[._-]+/g, ' ').trim();
    if (local) return local.charAt(0).toUpperCase() + local.slice(1);
  }
  const from = String(m?.sender || '');
  if (from === 'v2-daysheet') return 'from the day sheet';
  if (from === 'v2-offline-flush') return 'sent when signal returned';
  return '';
}

// Date-divider label for the conversation: Today / Yesterday / weekday for
// the last week / short date beyond that.
export function dayLabel(d) {
  const now = new Date();
  const today = now.toDateString();
  const ydate = new Date(now); ydate.setDate(now.getDate() - 1);
  const yesterday = ydate.toDateString();
  const m = d.toDateString();
  if (m === today) return 'Today';
  if (m === yesterday) return 'Yesterday';
  const diff = (now - d) / 86_400_000;
  if (diff < 7) return d.toLocaleDateString('en-CA', { weekday: 'long' });
  return d.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: now.getFullYear() === d.getFullYear() ? undefined : 'numeric' });
}

// A thread "needs a reply" when the last message is inbound and has sat
// unanswered for more than 4 hours.
export function isUnresponded(t) {
  if (!t || t.lastMsgDirection !== 'in') return false;
  const ms = t.lastMsgAt?.toMillis?.() ?? 0;
  if (!ms) return false;
  return (Date.now() - ms) > (4 * 60 * 60 * 1000); // 4h
}

/* ═══════════════════════════════════════════════════════════════════════════
   INTERACTION PRIMITIVES — the physics of the Comms deck on a phone.

   Six Svelte actions, all pure DOM behaviour (no messaging logic, no state
   writes into comms.svelte.js). They are attached by the route to elements
   the route owns; each one is defensive — if the element it looks for isn't
   there, it no-ops and keeps watching, so a pane re-render never leaves a
   dead listener or a stuck transform behind.

     prefersReducedMotion()  — one honest read, checked at call time.
     stickToBottom(node)     — conversation canvas: open at the newest
                               message, follow new arrivals, NEVER yank the
                               reader who scrolled up into history.
     keyboardInset(node)     — publish the on-screen keyboard's height as a
                               CSS var so the composer can never hide under it.
     holdFocus(node)         — composer chrome keeps the keyboard up: a tap
                               on Send / a chip must not blur the textarea.
     keepActiveInView(node)  — horizontal rail keeps its active child visible.
     swipeBack(node)         — edge-drag pop, iOS-grade, with a real cancel.
     rowSwipe(node)          — list row drags sideways onto its actions; one
                               row open at a time, deck-wide.
   ═══════════════════════════════════════════════════════════════════════════ */

// Read live, not once at module load: the OS setting can change mid-session
// and every animation in this file has to honour it on the next gesture.
export function prefersReducedMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  catch (_) { return false; }
}

/* ───────── release physics and the haptic grammar — ONE system, elsewhere ───
   Both used to be defined here, which made this file the de-facto owner of
   two behaviours that are not about Comms at all: every sheet, drill and row
   in the app releases a gesture the same way and ticks the same way. They now
   live in lib/motion.js and lib/haptics.js, with their whole rationale (the
   80/220ms clamps, the 0.55px/ms floor, and why the tick is deliberately NOT
   gated on prefers-reduced-motion) carried over verbatim. Imported, never
   re-declared: a second copy is how two surfaces start disagreeing about what
   a flick feels like. */

/* ───────── stickToBottom ─────────
   Applied to the CELL that wraps ConversationPane. It finds the message
   scroller inside and gives it the behaviour every good messaging app has and
   this deck did not:

     • opening a thread lands on the NEWEST message, not the oldest;
     • a new message (or a growing composer, or the keyboard opening) keeps
       you pinned to the bottom — but only if you were already there;
     • if you scrolled up to read history, nothing moves under you. The
       arrivals are counted and handed back so the route can offer a quiet
       "jump to latest" instead of stealing the viewport;
     • focusing the composer means "I'm replying" — that lands you at the
       bottom, the way every thumb expects;
     • an MMS thumbnail decoding a beat after the thread painted re-lands a
       pinned reader instead of pushing the newest bubble off the bottom.

   params: { key, threshold, selector, onState, register }
     key      — active thread id; a change resets pin + jumps (the pane reuses
                the same scroller element between threads, so a DOM swap can
                NOT be relied on).
     onState  — ({ pinned, unseen }) => void
     register — (api) => void, called once with { jump(), holdHistory() }.

   holdHistory() is the counterpart to everything above: the pane windows a
   long thread and lets the reader ask for older messages, which PREPENDS
   rows. To this action a prepend looks exactly like ten texts arriving at
   once — it would inflate the unseen count and shove the reader down the
   page. Calling holdHistory() immediately before the growth says "this is
   history, not arrivals": the anchor is restored to the same message and the
   counter is left alone.
*/
export function stickToBottom(node, params = {}) {
  let opts = {
    key: null,
    threshold: 96,          // px from the bottom that still counts as "at the bottom"
    selector: '.cv-scroll',
    onState: null,
    register: null,
    ...params
  };

  let scroller = null;
  let pinned = true;
  let unseen = 0;
  let rows = 0;
  let lastKey = opts.key;
  let raf = 0;
  let settle = 0;
  let mo = null;
  let ro = null;
  let alive = true;
  // Opening a thread fills an empty canvas in one snapshot — that first fill
  // must LAND at the newest message, not animate a 40-message scroll past the
  // reader's eyes. Arrivals inside this window jump instantly.
  let warmUntil = 0;
  // Set by holdHistory() for exactly one mutation batch: { h, top, at }.
  let historyHold = null;

  // Message rows, so "unseen" is a real count. The classes belong to
  // ConversationPane; if they ever change we fall back to child count, which
  // is monotonic too — worst case the pill reads one high on a day boundary.
  function countRows() {
    if (!scroller) return 0;
    const n = scroller.querySelectorAll('.bubble-row, .note-row').length;
    return n || scroller.children.length;
  }
  function fromBottom() {
    if (!scroller) return 0;
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  }
  function report() { opts.onState?.({ pinned, unseen }); }

  function toBottom(smooth) {
    if (!scroller) return;
    const top = scroller.scrollHeight;
    if (smooth && !prefersReducedMotion()) {
      try { scroller.scrollTo({ top, behavior: 'smooth' }); return; } catch (_) { /* fall through */ }
    }
    scroller.scrollTop = top;
  }

  // Land at the bottom once layout has settled: one frame for the DOM, a
  // second for autogrow/font metrics, then a late catch for slow paints.
  function jumpSoon() {
    warmUntil = performance.now() + 450;
    cancelAnimationFrame(raf);
    clearTimeout(settle);
    raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        if (!alive) return;
        toBottom(false);
        measureFoot();
        settle = setTimeout(() => { if (alive && pinned) { toBottom(false); measureFoot(); } }, 80);
      });
    });
  }

  // Distance from the cell's bottom edge to the scroller's bottom edge — i.e.
  // exactly how tall the composer is right now. The route floats its
  // jump-to-latest chip on this var so it always sits just above the composer,
  // however many smart-reply rows it happens to be wearing.
  function measureFoot() {
    if (!scroller) return;
    try {
      const cell = node.getBoundingClientRect();
      const sc = scroller.getBoundingClientRect();
      node.style.setProperty('--convo-foot', Math.max(0, Math.round(cell.bottom - sc.bottom)) + 'px');
    } catch (_) {}
  }

  function onScroll() {
    if (!scroller) return;
    const near = fromBottom() <= opts.threshold;
    if (near) {
      if (!pinned || unseen) { pinned = true; unseen = 0; report(); }
    } else if (pinned) {
      pinned = false;
      report();
    }
  }

  // Tapping the composer is a declaration of intent: you're replying to the
  // newest message, so go there. STRICTLY the composer textarea: the pane
  // also mounts the in-thread search field and the schedule datetime input,
  // and focusing either of those means "I'm going somewhere else in the
  // thread" — yanking the reader to the bottom for them was a real jump.
  function onFocusIn(e) {
    const t = e.target;
    if (!t || !t.matches?.('textarea')) return;
    if (!scroller || !scroller.isConnected) return;
    setTimeout(() => {
      if (!alive) return;
      pinned = true; unseen = 0;
      toBottom(true);
      report();
    }, 60);
  }

  // A PHOTO ARRIVING LATE IS NOT A NEW MESSAGE, but it moves the floor.
  // MMS thumbnails are `loading="lazy"` and have no intrinsic size until they
  // decode, so a thread ending in three photos opens "at the bottom", lands,
  // and then each image resolves and pushes the newest bubble below the fold —
  // the reader is left staring at the middle of a picture with the last text
  // off screen. Nothing else here catches it: MutationObserver sees no DOM
  // change, and the ResizeObserver watches the SCROLLER's box, which did not
  // move — only its contents grew. `load` does not bubble, so this listens in
  // the capture phase, and it only ever re-lands a reader who was already
  // pinned. Someone reading history is untouched, and nothing is counted:
  // an image finishing is not an arrival.
  function onLoadInside(e) {
    if (!pinned || !scroller) return;
    const t = e.target;
    if (!t || (t.tagName !== 'IMG' && t.tagName !== 'VIDEO')) return;
    toBottom(false);
    measureFoot();
  }

  function detach() {
    if (!scroller) return;
    scroller.removeEventListener('scroll', onScroll);
    scroller.removeEventListener('load', onLoadInside, true);
    try { ro?.unobserve(scroller); } catch (_) {}
  }

  // Returns true when it adopted a NEW scroller (and therefore already jumped).
  function acquire() {
    const next = node.querySelector(opts.selector);
    if (next === scroller) return false;
    detach();
    scroller = next;
    if (!scroller) { rows = 0; return false; }
    scroller.addEventListener('scroll', onScroll, { passive: true });
    scroller.addEventListener('load', onLoadInside, true);
    try { ro?.observe(scroller); } catch (_) {}
    pinned = true;
    unseen = 0;
    rows = countRows();
    jumpSoon();
    report();
    return true;
  }

  function onMutate(records) {
    if (!scroller || !scroller.isConnected) { acquire(); return; }
    // Only the message canvas matters — composer keystrokes mutate the char
    // meter and must not move the reader's viewport.
    let touched = false;
    let ours = false;      // an OUTBOUND bubble appeared: we just sent something
    for (const r of records) {
      const t = r.target;
      if (t !== scroller && !scroller.contains(t)) continue;
      touched = true;
      if (ours) continue;
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches?.('.bubble-row.out') || n.querySelector?.('.bubble.out')) { ours = true; break; }
      }
    }
    if (!touched) return;
    // Older messages just landed ABOVE the reader. Put the message they were
    // looking at back under their eyes (scrollTop moves by exactly the height
    // the prepend added) and leave pinned/unseen untouched — nothing arrived.
    //
    // The hold is spent on GROWTH, not on the first batch that shows up: the
    // same flush that opens the window also re-renders search marks inside the
    // existing bubbles, and letting that batch claim the hold would hand the
    // real prepend straight to the arrivals counter. A hold whose growth never
    // comes expires instead of mis-firing later.
    if (historyHold) {
      const grew = scroller.scrollHeight - historyHold.h;
      if (grew > 0) {
        const top = historyHold.top;
        historyHold = null;
        rows = countRows();
        scroller.scrollTop = top + grew;
        measureFoot();
        return;
      }
      if (performance.now() - historyHold.at >= 600) historyHold = null;
      else { rows = countRows(); return; }
    }
    const next = countRows();
    const arrived = next - rows;   // message rows only — day dividers don't count
    rows = next;
    if (pinned) {
      // Smooth for a real arrival, instant for reflow (or for the first fill
      // of a freshly opened thread) — animating every relayout reads as drift.
      if (arrived > 0 && performance.now() > warmUntil) {
        requestAnimationFrame(() => { if (alive && pinned) toBottom(true); });
      } else {
        toBottom(false);
      }
      measureFoot();
    } else if (arrived > 0) {
      if (ours) {
        // You pressed send — you go to the bottom. Watching your own optimistic
        // bubble appear is the whole feedback loop of sending a text.
        pinned = true;
        unseen = 0;
        toBottom(true);
      } else {
        unseen += arrived;
      }
      report();
    }
  }

  // ResizeObserver on the scroller: the keyboard opening, the composer
  // autogrowing, a rotation — all shrink the canvas. Pinned means pinned.
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      if (!alive) return;
      measureFoot();
      if (pinned) toBottom(false);
    });
  }
  if (typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver(onMutate);
    mo.observe(node, { childList: true, subtree: true });
  }
  node.addEventListener('focusin', onFocusIn);
  acquire();
  opts.register?.({
    jump: () => { pinned = true; unseen = 0; toBottom(true); report(); },
    holdHistory: () => {
      if (!scroller) return;
      historyHold = { h: scroller.scrollHeight, top: scroller.scrollTop, at: performance.now() };
    }
  });

  return {
    update(next) {
      const prevSel = opts.selector;
      opts = { ...opts, ...next };
      if (opts.selector !== prevSel) { detach(); scroller = null; acquire(); return; }
      if (opts.key !== lastKey) {
        lastKey = opts.key;
        if (!acquire()) {
          // Same scroller, new conversation — reset the read state by hand.
          pinned = true;
          unseen = 0;
          rows = countRows();
          jumpSoon();
          report();
        }
      }
    },
    destroy() {
      alive = false;
      cancelAnimationFrame(raf);
      clearTimeout(settle);
      node.removeEventListener('focusin', onFocusIn);
      detach();
      try { mo?.disconnect(); } catch (_) {}
      try { ro?.disconnect(); } catch (_) {}
      scroller = null;
    }
  };
}

/* ───────── keyboardInset ─────────
   iOS does not shrink the layout viewport when the keyboard opens — it only
   shrinks the VISUAL viewport — so a bottom-docked composer sits happily
   underneath the keys. This publishes the covered height as a CSS custom
   property on <html> so any surface (the deck, the new-message sheet) can lift
   itself clear with one line of CSS.

   Writes 0 whenever there's no keyboard, so `var(--comms-kb, 0px)` is always
   safe to use. Cleans the property up on destroy. */
export function keyboardInset(node, params = {}) {
  // min: the floor that separates a keyboard from browser chrome. iOS reports
  // a 44–88px gap while its toolbars are showing; the shortest real keyboard
  // (landscape SE) is ~145px. 100 sits safely between the two.
  const opts = { varName: '--comms-kb', min: 100, ...params };
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  let raf = 0;
  let applied = -1;

  function write(px) {
    if (px === applied || !root) return;
    applied = px;
    root.style.setProperty(opts.varName, px + 'px');
  }
  function measure() {
    raf = 0;
    if (!vv) return write(0);
    // A pinch-zoom also shrinks the visual viewport — that's not a keyboard.
    if (vv.scale > 1.05) return write(0);
    const hidden = Math.round(window.innerHeight - vv.height - vv.offsetTop);
    write(hidden >= opts.min ? hidden : 0);
  }
  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(measure);
  }

  write(0);
  if (vv) {
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    schedule();
  }
  return {
    destroy() {
      cancelAnimationFrame(raf);
      if (vv) {
        vv.removeEventListener('resize', schedule);
        vv.removeEventListener('scroll', schedule);
      }
      if (root) root.style.removeProperty(opts.varName);
    }
  };
}

/* ───────── holdFocus ─────────
   The other half of the keyboard moment: pressing Send (or a smart-reply
   chip, or the mode toggle) is a BUTTON tap, and a button tap steals focus
   from the textarea. On a phone that blur drops the keyboard, the refocus
   raises it again, and the whole deck bounces ~300px between every message.

   Attached to the composer footer. Canceling pointerdown on a control
   prevents exactly one default: the focus transfer. The click still fires
   (click is not a compatibility mouse event), touch scrolling is untouched
   (panning is governed by touch-action, not pointerdown), and anything the
   user genuinely types into — the schedule datetime field — is exempt, so
   it can still take focus. Keyboard (Tab/Enter) users never produce a
   pointerdown at all, so focus-visible navigation is unaffected. */
export function holdFocus(node) {
  function onDown(e) {
    const t = e.target;
    if (!t?.closest) return;
    if (t.closest('input, textarea, select, [contenteditable]')) return;
    if (t.closest('button, a')) e.preventDefault();
  }
  node.addEventListener('pointerdown', onDown);
  return {
    destroy() { node.removeEventListener('pointerdown', onDown); }
  };
}

/* ───────── keepActiveInView ─────────
   A horizontal rail (the folder strip) that always shows you where you are:
   when the active child changes — by tap, by deep link, by coming back from a
   thread — it centres that child instead of leaving it off past the fade.
   Measured off bounding rects, not offsetLeft, so it doesn't care whether the
   rail happens to be a positioned ancestor. */
export function keepActiveInView(node, params = {}) {
  let opts = { key: null, selector: '[data-on="true"]', ...params };
  let last = opts.key;
  let raf = 0;

  function run() {
    raf = 0;
    if (!node.clientWidth) return;         // hidden (e.g. band collapsed) — nothing to centre
    const el = node.querySelector(opts.selector);
    if (!el) return;
    const rail = node.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const delta = (box.left - rail.left) - (rail.width - box.width) / 2;
    const max = Math.max(0, node.scrollWidth - node.clientWidth);
    const left = Math.max(0, Math.min(node.scrollLeft + delta, max));
    if (Math.abs(left - node.scrollLeft) < 2) return;
    try {
      node.scrollTo({ left, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    } catch (_) { node.scrollLeft = left; }
  }
  function schedule() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(run);
  }

  schedule();
  return {
    update(next) {
      opts = { ...opts, ...next };
      if (opts.key === last) return;
      last = opts.key;
      schedule();
    },
    destroy() { cancelAnimationFrame(raf); }
  };
}

/* ───────── swipeBack ─────────
   The signature phone gesture: drag from the left edge to pop the conversation
   and reveal the list behind it. Deliberately conservative so it can never eat
   a scroll:

     • only starts inside `edge` px of the container's left edge;
     • only starts when the caller says a pop is available;
     • locks to horizontal only after the finger has clearly committed, and
       bails permanently the moment the drag reads as vertical;
     • preventDefault ONLY after that lock, so vertical scrolling and the
       horizontal chip rails inside the pane are untouched.

   Drives two custom properties on the node — no classes, no data attributes,
   so nothing here can be pruned by the CSS compiler:
     --swipe   0…1, the live drag position; the route's CSS turns it into the
               paired translate. Absent = at rest.
     --pane-t  the panes' transition duration; 0s while a finger is down, so
               the pane tracks the touch instead of easing behind it, then the
               velocity-projected release time (see releaseMs) for the
               commit/cancel animation.
   On commit it animates to 1 and calls onBack at the END of that projected
   travel — the route flips the pane in the same flush the var clears, so the
   handoff is invisible however fast the flick was. */
export function swipeBack(node, params = {}) {
  let opts = {
    enabled: false,
    pane: 'threads',
    edge: 32,
    threshold: 0.3,
    // Never pop out from under an open overlay. This is the house layer
    // selector (Modal.svelte's LAYER_SEL) plus the conversation's own message
    // sheet, which is fixed-positioned rather than portalled.
    blockedBy: '[data-ovl="root"], [role="dialog"], [role="menu"], [aria-modal="true"], .qs-backdrop, .msg-menu',
    onBack: null,
    ...params
  };
  // Sheets portal themselves to <body> (Modal.svelte's `portal` action), so
  // asking the deck node whether an overlay is open misses exactly the ones
  // that matter — the book-from-conversation modal answered "no" every time
  // and an edge-drag popped the pane out from under it. Ask the document.
  function blocked() {
    if (!opts.blockedBy) return false;
    try {
      const root = (typeof document !== 'undefined' && document) || node;
      return !!root.querySelector(opts.blockedBy);
    } catch (_) { return false; }
  }
  let touchId = null;
  let x0 = 0, y0 = 0, w = 1;
  let lastX = 0, lastT = 0, vx = 0;
  let tracking = false, locked = false;
  // Has this drag already passed the point where letting go would pop? The
  // tick that says so fires once per gesture — re-arming it on every re-cross
  // turns a hesitant thumb into a machine gun.
  let crossed = false;
  let commitTimer = 0;
  let cleanTimer = 0;

  function setP(p) { clearTimeout(cleanTimer); node.style.setProperty('--swipe', String(p)); }
  function clearP() {
    clearTimeout(cleanTimer);
    node.style.removeProperty('--swipe');
    node.style.removeProperty('--pane-t');
  }
  // Settling back to rest: drop the variables once the spring is over. The
  // resting pane must carry NO transform at all (see the route's CSS note on
  // fixed-position descendants), and --swipe:0 is still a transform. --pane-t
  // goes with it: the release sets it AFTER stop(), so nobody else clears it,
  // and 280ms is past the longest projected travel (REL_MAX_MS).
  function clearSoon() {
    clearTimeout(cleanTimer);
    cleanTimer = setTimeout(() => {
      node.style.removeProperty('--swipe');
      node.style.removeProperty('--pane-t');
    }, 280);
  }
  // Ends the finger-tracking phase and hands the panes back their transition
  // (the commit/cancel animation runs after this — which is why the release
  // writes --pane-t once stop() has returned, never before). The non-passive
  // touchmove listener only exists between onStart and here — leaving one
  // attached permanently opts the whole deck out of the browser's fast scroll
  // path.
  function stop() {
    if (tracking) node.removeEventListener('touchmove', onMove, { passive: false });
    tracking = false;
    locked = false;
    crossed = false;
    touchId = null;
    node.style.removeProperty('--pane-t');
  }

  function onStart(e) {
    if (!opts.enabled || tracking || e.touches.length !== 1) return;
    const t = e.touches[0];
    const r = node.getBoundingClientRect();
    if (t.clientX - r.left > opts.edge) return;
    if (blocked()) return;
    touchId = t.identifier;
    x0 = t.clientX; y0 = t.clientY; w = r.width || 1;
    lastX = x0; lastT = e.timeStamp || performance.now(); vx = 0;
    tracking = true; locked = false;
    node.addEventListener('touchmove', onMove, { passive: false });
  }

  function onMove(e) {
    if (!tracking) return;
    let t = null;
    for (const c of e.touches) if (c.identifier === touchId) { t = c; break; }
    if (!t) return;
    const dx = t.clientX - x0;
    const dy = t.clientY - y0;
    if (!locked) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { stop(); return; }  // it's a scroll — let it go
      if (dx < 12) return;
      locked = true;
      node.style.setProperty('--pane-t', '0s');
    }
    const now = e.timeStamp || performance.now();
    const dt = Math.max(1, now - lastT);
    vx = (t.clientX - lastX) / dt;   // px per ms
    lastX = t.clientX; lastT = now;
    if (e.cancelable) e.preventDefault();
    const p = Math.max(0, Math.min(1, dx / w));
    // The one honest signal a drag can give a thumb: you are now past the
    // line, let go and it pops.
    if (!crossed && p >= opts.threshold) { crossed = true; haptic(8); }
    setP(p);
  }

  function onEnd() {
    if (!tracking) return;
    if (!locked) { stop(); return; }
    const p = Math.max(0, Math.min(1, (lastX - x0) / w));
    const commit = p >= opts.threshold || vx > 0.4;
    // Project the finger's exit speed into the rest of the journey: a flick
    // finishes in ~80ms, a slow release takes the full 220. The distance left
    // is what remains to the edge on a commit, or back to zero on a cancel.
    const ms = releaseMs((commit ? 1 - p : p) * w, vx);
    stop();                                  // clears --pane-t …
    node.style.setProperty('--pane-t', ms + 'ms');   // … so this must come after it
    if (commit) {
      setP(1);
      clearTimeout(commitTimer);
      // The pane flip happens at the END of the slide, and the route's update()
      // clears --swipe in the same flush the new pane state paints — the two
      // positions are identical, so the handoff is invisible.
      const fire = () => { opts.onBack?.(); clearSoon(); };
      if (prefersReducedMotion()) fire();
      else commitTimer = setTimeout(fire, ms);
    } else {
      setP(0);
      clearSoon();
    }
  }
  function onCancel() { if (!tracking) return; stop(); setP(0); clearSoon(); }

  node.addEventListener('touchstart', onStart, { passive: true });
  node.addEventListener('touchend', onEnd, { passive: true });
  node.addEventListener('touchcancel', onCancel, { passive: true });

  return {
    update(next) {
      const wasPane = opts.pane;
      opts = { ...opts, ...next };
      // The pop landed (or the pane changed under us) — drop the drag offset in
      // the same flush the new pane state paints, so nothing snaps.
      if (opts.pane !== wasPane || !opts.enabled) { stop(); clearP(); }
    },
    destroy() {
      clearTimeout(commitTimer);
      clearTimeout(cleanTimer);
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
      node.removeEventListener('touchend', onEnd);
      node.removeEventListener('touchcancel', onCancel);
      clearP();
    }
  };
}

/* ───────── rowSwipe ─────────
   The other half of the phone gesture vocabulary: a list row that drags
   sideways onto its own actions. Same skeleton as swipeBack — that skeleton is
   proven against the two things that kill row swipes, a gesture that eats the
   list's vertical scroll and a drag that also fires the row's click — with the
   same release physics, so the deck has ONE feel and not two.

     • the drag locks horizontal only after `lock` px, and bails PERMANENTLY
       the moment the finger reads as vertical, so scrolling always wins ties;
     • preventDefault happens only after that lock (and never before), which
       is what keeps the list on the browser's fast scroll path;
     • a side with no action zone doesn't move at all — the gesture is handed
       straight back to the page rather than rubber-banding onto nothing;
     • at most ONE row is open across the whole app: opening a second closes
       the first, and a tap anywhere on an open row shuts it instead of
       following the row's own click.

   MARKUP CONTRACT (the consumer owns all of it; this action owns none):

     <li use:rowSwipe={{ … }}>            ← position:relative; overflow:hidden
       <div class="rs-lead">  Pin      </div>   ← behind the row, left edge
       <div class="rs-trail"> Archive  </div>   ← behind the row, right edge
       <div class="rs-slide"> …row… </div>      ← opaque; this is what moves
     </li>

   Like swipeBack it drives custom properties and NOTHING else — no classes,
   no data attributes, so nothing here can be pruned by the CSS compiler:
     --row-x  signed px offset of the sliding wrapper. Absent = at rest.
     --row-p  0…1, how far the drag is toward committing; zones can light up
              on it. Absent = at rest.
     --row-t  the wrapper's transition duration: 0s while a finger is down,
              then the velocity-projected release time.

   The consumer's half is two declarations:
     .rs-slide { transform: translateX(var(--row-x));
                 transition: transform var(--row-t, var(--d-norm)) var(--ease-out); }
   Deliberately NO fallback inside translateX(): with --row-x unset the whole
   declaration is invalid at computed-value time and resolves to `none`, so a
   resting row carries no transform — the same discipline the deck's cells use.

   params:
     enabled       — false while the list is in selection mode, on desktop, …
     leadSelector  — zone revealed by dragging RIGHT  (null = no leading side)
     trailSelector — zone revealed by dragging LEFT   (null = no trailing side)
     lock          — px of horizontal travel before the gesture commits (12)
     threshold     — fraction of ROW width that counts as a full commit (0.4)
     flick         — px/ms release speed that commits regardless of distance;
                     the same speed INWARD closes an open tray regardless of
                     how far back toward home the finger actually got
     onCommit(side)— full swipe: 'lead' | 'trail'. Fires on RELEASE.
     onOpen(side)  — rested open on its zone, or null when it closed again.
     register(api) — once, with { close(), isOpen() } so the list can shut the
                     open row on scroll / mode change.

   onCommit fires on release and the row then settles home, rather than
   sliding off and calling back at the end: the list underneath is reactive, so
   an archived row is unmounted by its own optimistic write before the
   snapback can paint, while a pinned row SURVIVES — and a surviving row must
   never be left parked off-screen waiting for an animation with nothing to
   land on. */

// WIRED 2026-08-03. Consumer: `ThreadList.svelte` — the action sits on its
// `.th-swipe` container with `.th-zone.lead` / `.th-zone.trail` as the zones
// and `.thread` as the sliding element. Its local twin (the one written to
// these same numbers while this was being written in another scope) is gone;
// there is one row-swipe in the app again. Anything else adopting this reads
// the MARKUP CONTRACT above and supplies its own zones — this action styles
// nothing and owns no DOM.

// Deck-wide, deliberately module-level: two open rows is a state nobody can
// read, and the list that owns the rows may be re-created (folder switch, tab
// return) while a row sits open.
let openRow = null;

export function rowSwipe(node, params = {}) {
  let opts = {
    enabled: true,
    leadSelector: '.rs-lead',
    trailSelector: '.rs-trail',
    lock: 12,
    threshold: 0.4,
    flick: 0.4,
    // Same house layer selector swipeBack uses: never drag a row out from
    // under an open sheet, menu or modal.
    blockedBy: '[data-ovl="root"], [role="dialog"], [role="menu"], [aria-modal="true"], .qs-backdrop, .msg-menu',
    onCommit: null,
    onOpen: null,
    register: null,
    ...params
  };

  let touchId = null;
  let x0 = 0, y0 = 0, w = 1;
  let lastX = 0, lastT = 0, vx = 0;
  let tracking = false, locked = false, crossed = false;
  let side = null;        // 'lead' | 'trail' — which zone this drag is revealing
  let zoneW = 0;          // that zone's measured width, taken once per gesture
  let restX = 0;          // where the row sits between gestures: 0, or ±zoneW
  let curX = 0;           // where it is right now — the start of any settle
  let fromZone = false;   // the finger came down ON an action button
  let swallowUntil = 0;   // a drag must never also read as a tap
  let cleanTimer = 0;

  function blocked() {
    if (!opts.blockedBy) return false;
    try {
      const root = (typeof document !== 'undefined' && document) || node;
      return !!root.querySelector(opts.blockedBy);
    } catch (_) { return false; }
  }

  function zoneSel(s) { return (s === 'lead' ? opts.leadSelector : opts.trailSelector) || ''; }

  // Measured, never configured: the zone is as wide as the actions the
  // consumer put in it, and that changes with copy, count and font scale.
  function zoneWidth(s) {
    const sel = zoneSel(s);
    if (!sel) return 0;
    try {
      const el = node.querySelector(sel);
      if (!el) return 0;
      return Math.round(el.getBoundingClientRect().width) || 0;
    } catch (_) { return 0; }
  }

  function clampSide(x) {
    if (side === 'lead')  return Math.max(0, Math.min(w, x));
    if (side === 'trail') return Math.min(0, Math.max(-w, x));
    return 0;
  }

  function setX(px) {
    clearTimeout(cleanTimer);
    curX = Math.round(px);
    node.style.setProperty('--row-x', curX + 'px');
    const span = Math.max(1, opts.threshold * w);
    node.style.setProperty('--row-p', String(Math.min(1, Math.abs(curX) / span)));
  }
  function clearX() {
    clearTimeout(cleanTimer);
    curX = 0;
    node.style.removeProperty('--row-x');
    node.style.removeProperty('--row-p');
    node.style.removeProperty('--row-t');
  }
  // A row at rest carries no transform at all — drop the variables once the
  // settle is over, the same way the deck drops --swipe.
  function clearSoon(ms) {
    clearTimeout(cleanTimer);
    cleanTimer = setTimeout(() => {
      curX = 0;
      node.style.removeProperty('--row-x');
      node.style.removeProperty('--row-p');
      node.style.removeProperty('--row-t');
    }, ms + 60);
  }

  // The release animation. --row-t is written AFTER stop() has cleared it,
  // never before, or stop() would erase the duration the release just chose.
  function settleTo(target, ms) {
    node.style.setProperty('--row-t', ms + 'ms');
    restX = target;
    setX(target);
    if (target === 0) clearSoon(ms);
  }

  function stop() {
    if (tracking) node.removeEventListener('touchmove', onMove, { passive: false });
    tracking = false;
    locked = false;
    crossed = false;
    side = null;
    touchId = null;
    node.style.removeProperty('--row-t');
  }

  function close() {
    if (openRow === api) openRow = null;
    if (restX === 0 && curX === 0) { clearX(); return; }
    const was = restX !== 0;
    settleTo(0, prefersReducedMotion() ? 0 : releaseMs(Math.abs(curX), 0));
    if (was) opts.onOpen?.(null);
  }

  const api = { close, isOpen: () => restX !== 0 };

  function onStart(e) {
    if (!opts.enabled || tracking || e.touches.length !== 1) return;
    if (blocked()) return;
    const t = e.touches[0];
    // A NEW touch sequence disarms the previous one's click swallow. Without
    // this the 400ms window outlives the gesture that armed it and eats the
    // first tap that follows — which on this list is the tap on the tray
    // button the drag just revealed, i.e. the whole point of opening it.
    swallowUntil = 0;
    const r = node.getBoundingClientRect();
    w = r.width || 1;
    const sel = [zoneSel('lead'), zoneSel('trail')].filter(Boolean).join(', ');
    fromZone = !!(sel && t.target?.closest?.(sel));
    // Somebody else is open. Shut them now, on touch DOWN — waiting for the
    // release would leave two rows open for the length of a drag.
    if (openRow && openRow !== api) openRow.close();
    touchId = t.identifier;
    x0 = t.clientX; y0 = t.clientY;
    lastX = x0; lastT = e.timeStamp || performance.now(); vx = 0;
    tracking = true; locked = false; crossed = false; side = null;
    node.addEventListener('touchmove', onMove, { passive: false });
  }

  function onMove(e) {
    if (!tracking) return;
    let t = null;
    for (const c of e.touches) if (c.identifier === touchId) { t = c; break; }
    if (!t) return;
    const dx = t.clientX - x0;
    const dy = t.clientY - y0;
    if (!locked) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { stop(); return; }  // it's a scroll — let it go
      if (Math.abs(dx) < opts.lock) return;
      // An already-open row is being dragged shut, so it keeps its own side; a
      // closed row takes the direction the finger went.
      side = restX !== 0 ? (restX > 0 ? 'lead' : 'trail') : (dx > 0 ? 'lead' : 'trail');
      zoneW = zoneWidth(side);
      if (!zoneW) { stop(); return; }        // nothing lives that way — hand the gesture back
      locked = true;
      node.style.setProperty('--row-t', '0s');
    }
    const now = e.timeStamp || performance.now();
    const dt = Math.max(1, now - lastT);
    vx = (t.clientX - lastX) / dt;   // px per ms
    lastX = t.clientX; lastT = now;
    if (e.cancelable) e.preventDefault();
    const x = clampSide(restX + dx);
    if (!crossed && Math.abs(x) / w >= opts.threshold) { crossed = true; haptic(8); }
    setX(x);
  }

  function onEnd() {
    if (!tracking) return;
    if (!locked) {
      const wasOpen = restX !== 0;
      stop();
      // A tap on an open row closes it — and that tap must not ALSO open the
      // thread underneath. Taps on the action buttons themselves pass through.
      if (wasOpen && !fromZone) { swallowUntil = performance.now() + 400; close(); }
      return;
    }
    const s = side;
    const dir = s === 'lead' ? 1 : -1;
    const x = clampSide(restX + (lastX - x0));
    const p = Math.abs(x) / w;
    const commit = p >= opts.threshold || (dir * vx) > opts.flick;
    const wasOpen = restX !== 0;
    stop();                                   // clears --row-t → the release can set its own
    swallowUntil = performance.now() + 400;   // a drag is not a tap
    const reduce = prefersReducedMotion();
    if (commit) {
      haptic(10);
      settleTo(0, reduce ? 0 : releaseMs(Math.abs(x), vx));
      if (openRow === api) openRow = null;
      if (wasOpen) opts.onOpen?.(null);
      opts.onCommit?.(s);
    } else if ((dir * vx) < -opts.flick) {
      // A fast flick back the way it came is the thumb saying "no". Close,
      // even when the row is still sitting past the tray — without this the
      // only way to dismiss an open tray by dragging is to haul it most of
      // the way home, and a flick that lands short re-opens it instead.
      settleTo(0, reduce ? 0 : releaseMs(Math.abs(x), vx));
      if (openRow === api) openRow = null;
      if (wasOpen) opts.onOpen?.(null);
    } else if (Math.abs(x) >= zoneW * 0.5) {
      // Short of a commit but past the zone: rest open on the actions, the
      // detent that makes two trailing buttons tappable at all.
      //
      // The detent MUST sit short of the commit line. A row resting at or past
      // it starts every subsequent touch already committed, so the smallest
      // nudge on an open row fires the destructive verb behind it. Consumers
      // are expected to size their zones under `threshold × row width`
      // (ThreadList caps its trail zone at `min(176px, 40% - 12px)` for
      // exactly this reason, and never reaches this clamp); the clamp means a
      // consumer that gets it wrong shows a slightly clipped tray instead of
      // archiving a conversation the operator only meant to peek at.
      const target = dir * Math.min(zoneW, Math.max(0, w * opts.threshold - 8));
      settleTo(target, reduce ? 0 : releaseMs(Math.abs(target - x), vx));
      openRow = api;
      if (!wasOpen) opts.onOpen?.(s);
    } else {
      settleTo(0, reduce ? 0 : releaseMs(Math.abs(x), vx));
      if (openRow === api) openRow = null;
      if (wasOpen) opts.onOpen?.(null);
    }
  }

  function onCancel() {
    if (!tracking) return;
    const had = locked;
    stop();
    if (!had) return;
    settleTo(restX, prefersReducedMotion() ? 0 : releaseMs(Math.abs(restX - curX), 0));
  }

  // Capture phase, because the row's own click handler is on a descendant and
  // fires first otherwise. Engines that already suppress the compatibility
  // click after a cancelled touchmove simply never reach this.
  function onClick(e) {
    if (!swallowUntil || performance.now() > swallowUntil) { swallowUntil = 0; return; }
    swallowUntil = 0;
    e.stopPropagation();
    e.preventDefault();
  }

  node.addEventListener('touchstart', onStart, { passive: true });
  node.addEventListener('touchend', onEnd, { passive: true });
  node.addEventListener('touchcancel', onCancel, { passive: true });
  node.addEventListener('click', onClick, true);
  opts.register?.(api);

  return {
    update(next) {
      opts = { ...opts, ...next };
      // Selection mode (or a re-render that disables swiping) must not leave a
      // row parked open with no way back.
      if (!opts.enabled) { stop(); if (openRow === api) openRow = null; restX = 0; clearX(); }
    },
    destroy() {
      clearTimeout(cleanTimer);
      if (openRow === api) openRow = null;
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
      node.removeEventListener('touchend', onEnd);
      node.removeEventListener('touchcancel', onCancel);
      node.removeEventListener('click', onClick, true);
      restX = 0;
      clearX();
    }
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   TRIAGE — WHO NEEDS ME, IN WHAT ORDER, AND WHY

   The inbox answers one question. Everything below is the answer, and it is
   deliberately pure: no DOM, no Firestore, no store, no Svelte. The route
   gathers the facts (it is the only thing that can read the job book, the
   invoice book and the campaign records); these functions turn facts into a
   SCORE and, in the same pass, into the WORDS the row shows for that score.

   THE RULE THAT SHAPES ALL OF IT: an unexplained ranking is one the operator
   stops trusting the first time it is wrong. So there is no hidden weight —
   every rule that moves a thread up or down carries a phrase, `rankThread`
   returns them alongside the number, and the row prints them. A rule whose
   word is ALREADY on the row as a glyph (pinned, unread, snoozed, resolved)
   is marked `mute`: it still moves the thread, and the glyph is its word.

   WHY THIS LIVES HERE and not in the route: a node suite cannot evaluate a
   `$derived` inside a .svelte file, so a ranking written in Comms.svelte
   could only ever be tested by re-describing it. Written here, the suite
   imports and runs the shipped code — including the Fall-blast scenario that
   caused this work.
   ═══════════════════════════════════════════════════════════════════════════ */

// How far back a campaign still counts as "the wave you are working". Past
// this a blast is history: the replies have landed, the inbox has moved on,
// and marking every row with a six-week-old campaign name is noise.
export const WAVE_WINDOW_DAYS = 21;

/**
 * Campaign membership, per PHONE, newest blast wins.
 *
 * A campaign record stores `recipientRefs` index-aligned against
 * `results.outcomes` — one character per recipient. This walk is the same one
 * `recentlyMessagedPhoneKeys` does for blast fatigue, without the discard:
 * it keeps the campaign, when it went, and the recipient's own outcome
 * character.
 *
 * The character is carried THROUGH, never interpreted here. `outcomeMeta()`
 * in campaigns.svelte.js is the one reader of the delivery ladder in the app
 * and it stays that way — this file must never grow a second copy of it.
 * (The lead wipe of 2026-05-15 and the outcomeRank / RECEIPT_STATUS_RANK pair
 * are the standing warnings: one rule, one place.)
 *
 * @param records  the campaign records (store.campaigns)
 * @param resolve  (ref) => phone — only the app can resolve a ref to a live
 *                 client/lead, so the caller supplies it. A ref that resolves
 *                 to nothing is skipped rather than guessed at.
 * @returns { byPhone: Map<phoneKey, member>, waves: Map<id, wave> }
 *          member = { id, name, sentAt, outcome, index }
 *          wave   = { id, name, sentAt, size }  size = resolvable recipients
 */
export function campaignMembership(records, { resolve = null, now = Date.now(), days = WAVE_WINDOW_DAYS } = {}) {
  const byPhone = new Map();
  const waves = new Map();
  const cutoff = now - (Number(days) || 0) * 86_400_000;
  for (const rec of records || []) {
    // A draft was never sent — nobody is in it, whatever the roster says.
    if (!rec || !rec.id || rec.status === 'draft') continue;
    const sentAt = new Date(rec.sentAt || rec.createdAt || 0).getTime();
    if (!Number.isFinite(sentAt) || sentAt <= 0 || sentAt < cutoff) continue;
    const refs = Array.isArray(rec.recipientRefs) ? rec.recipientRefs : [];
    const outcomes = String(rec.results?.outcomes || '');
    let size = 0;
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      if (!ref || ref.id == null) continue;
      const key = phoneKey(resolve ? resolve(ref) : ref.phone);
      if (!key) continue;
      size++;
      const prev = byPhone.get(key);
      // Newest blast wins the row. Two campaigns three days apart to
      // overlapping audiences is the normal case, and the row can only carry
      // one name — it carries the one the reply in front of you answers.
      if (prev && prev.sentAt >= sentAt) continue;
      byPhone.set(key, {
        id: rec.id,
        name: rec.name || 'Campaign',
        sentAt,
        outcome: outcomes[i] || '',
        index: i
      });
    }
    if (size) waves.set(rec.id, { id: rec.id, name: rec.name || 'Campaign', sentAt, size });
  }
  return { byPhone, waves };
}

/**
 * A Firestore Timestamp / Date / ISO string / epoch ms -> ms, 0 for anything
 * else. Local because §TRIAGE is a leaf: it may not import the store, and the
 * two callers below both need one clock.
 */
function stampMs(v) {
  if (v == null) return 0;
  if (typeof v?.toMillis === 'function') { try { return v.toMillis() || 0; } catch (_) { return 0; } }
  if (v instanceof Date) return v.getTime() || 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * DID THEY REPLY TO THE BLAST — the one rule, now in the one place.
 *
 * Two versions of this existed and they disagreed. This one, moved here from
 * campaigns.svelte.js (which now re-exports it), latches on the thread's
 * RECORDED last inbound stamp, so answering the reply does not un-attribute
 * it. The volatile version — "the newest message is inbound and newer than
 * the send" — fell to false the moment the operator typed back, which made
 * the inbox row, the wave strip's reply tally and the campaign drill all
 * disagree about the same afternoon.
 *
 *   RECORDED — `thread.lastInboundAt` exists: the answer is that stamp
 *              against the send, and nothing the operator does after moves it.
 *   INFERRED — no recorded stamp (older threads): fall back to direction +
 *              lastMsgAt, which is the best a thread without the field has.
 */
export function repliedAfter(thread, sinceMs) {
  const since = Number(sinceMs) || 0;
  if (!thread || !since) return false;
  const inbound = stampMs(thread.lastInboundAt);
  if (inbound) return inbound > since;                          // RECORDED
  return thread.lastMsgDirection === 'in' && stampMs(thread.lastMsgAt) > since; // INFERRED
}

/**
 * Flatten one thread plus the facts the route gathered into the flat signal
 * bag `rankThread` reads. Every field is a plain number/boolean/string — no
 * Firestore objects survive this boundary, which is what makes the ranking
 * testable without a browser.
 *
 * `facts` is supplied by the route:
 *   owed, owedLabel, jobInDays, jobLabel, insightKind, urgent, bookable,
 *   optedOut, unreachable, campaign, campaignLost, campaignReached, paidLabel
 */
export function threadSignals(t, facts = {}, now = Date.now()) {
  const raw = t?.lastMsgAt;
  const ms = raw?.toMillis?.() ?? (raw ? new Date(raw).getTime() : 0);
  const lastMs = Number.isFinite(ms) ? ms : 0;
  const inbound = t?.lastMsgDirection === 'in';
  const cmp = facts.campaign || null;
  return {
    id: t?.id || '',
    lastMs,
    pinned: !!t?.pinned,
    resolved: !!t?.resolved,
    snoozed: !!(t?.snoozedUntil && t.snoozedUntil > now),
    unread: Number(t?.unread?.any) || 0,
    inbound,
    // Waiting on US vs waiting on THEM: the same elapsed time means two
    // opposite things, so they are two fields and never one.
    waitingMs: inbound && lastMs ? Math.max(0, now - lastMs) : 0,
    quietMs: !inbound && lastMs ? Math.max(0, now - lastMs) : 0,
    isLead: t?.matchedKind === 'lead',
    isUnknown: !t?.matchedKind || t.matchedKind === 'unknown',
    insight: facts.insightKind || null,
    paidClaim: !!facts.paidClaim,
    urgent: !!facts.urgent,
    bookable: !!facts.bookable,
    owed: Number(facts.owed) || 0,
    owedLabel: facts.owedLabel || '',
    jobInDays: Number.isFinite(facts.jobInDays) ? facts.jobInDays : null,
    jobLabel: facts.jobLabel || '',
    optedOut: !!facts.optedOut,
    unreachable: !!facts.unreachable,
    // A PAYMENT THAT LANDED. Not a reason to answer sooner and deliberately
    // carries no weight — it is the fact that changes what you SAY: thanking
    // somebody who just paid, instead of opening with the balance they no
    // longer owe. The route only fills it when nothing is owed.
    paidLabel: facts.paidLabel || '',
    campaignId: cmp?.id || null,
    campaignName: cmp?.name || '',
    campaignSentAt: cmp?.sentAt || 0,
    campaignLost: !!facts.campaignLost,
    campaignReached: !!facts.campaignReached,
    // The only honest way to say "this reply was caused by the blast", and it
    // is `repliedAfter` above — the RECORDED last-inbound stamp against the
    // send, not who spoke last. It stays true after the operator answers,
    // because attribution is a property of the reply. The old expression here
    // read `inbound && lastMs > sentAt`, which claimed the same thing in a
    // comment and did the opposite in code: the reply tally on the wave strip
    // fell as the inbox got worked.
    campaignReply: !!(cmp && repliedAfter(t, cmp.sentAt)),
    // ── POLL ANSWER vs A PERSON TALKING ──────────────────────────────────
    // After a 200-head blast asking "Reply SNOW, LIGHTS or BOTH", the inbox
    // fills with one-word answers. They are DATA — already counted on the
    // campaign's own tally — and every one of them outranked the handful of
    // real questions, which is what made the inbox unworkable.
    //
    // A poll answer is: a campaign reply, no question mark, short, and every
    // word in it is one the campaign asked for (plus filler like "please" or
    // "yes"). Anything else — a question, a sentence, a keyword with a real
    // question attached — is a person talking and must not be demoted.
    pollAnswer: (() => {
      if (!(cmp && inbound)) return false;
      const asked = Array.isArray(facts.campaignAsked) ? facts.campaignAsked : [];
      if (!asked.length) return false;
      const text = String(t?.lastMsgPreview || '').trim();
      if (!text || text.includes('?')) return false;
      if (text.length > 40) return false;
      const words = text.toUpperCase().split(/[^A-Z]+/).filter(Boolean);
      if (!words.length) return false;
      const FILLER = new Set(['YES', 'YEP', 'YEAH', 'PLEASE', 'THANKS', 'THANK', 'YOU', 'SURE', 'OK', 'OKAY', 'AND', 'BOTH', 'IM', 'I', 'IN']);
      const askedSet = new Set(asked);
      let hitAsked = false;
      for (const w of words) {
        if (askedSet.has(w)) { hitAsked = true; continue; }
        if (!FILLER.has(w)) return false;   // a word we did not ask for = real
      }
      return hitAsked;
    })()
  };
}

const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * An ELAPSED span in the row vocabulary — 45s / 12m / 3h / 5d. `ts()` above
 * formats an instant against the wall clock; this formats a duration that has
 * already been measured, so a phrase computed from a signal bag reads the same
 * every time it is rendered and can be asserted in a test.
 */
export function shortAge(ms) {
  const s = Math.max(0, Number(ms) || 0) / 1000;
  if (s < 60) return Math.floor(s) + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'd';
}

/**
 * THE ORDER, WRITTEN DOWN. Authored top-to-bottom in the order the phrases
 * should READ on a row, which is not the same as the order of their weights —
 * "opted out" is a small negative number and the first thing a human needs to
 * see. Score and prose are deliberately decoupled.
 *
 *   weight(s) → number, 0 = rule does not apply to this thread
 *   say(s)    → the phrase, in words
 *   mute      → the row already carries this as a glyph; score only
 *   tone      → 'red' | 'amber' | 'accent' | 'neutral' (the dot beside it)
 */
/* Speed-to-lead, hoisted out of its rule.
   THE BUG IT CLOSES (2026-08-31, measured on a 375x812 screenshot): a
   stranger's row printed BOTH of the phrases this table has for the same
   clock — "new lead · waiting 3h" from the rule below, and "waiting 3h" from
   the one after it, side by side, in the same colour, on a row 375px wide.
   Sam read that screen and said "I can't find any messages". Two chips for
   one fact is not redundancy, it is the row lying about how much it knows.

   The lead rule's own words already carry the age, so when it fires the
   `waiting` rule stays SILENT — its weight still counts (the escalation is
   real and the order depends on it), it simply does not spend a second chip
   saying a number that is already on the line. Hoisted rather than
   re-tested inside `waiting.say` because the condition is subtle enough that
   two copies of it would drift the first time either is touched. */
function leadBonus(s) {
  if (s.optedOut || s.pollAnswer) return 0;
  if (!s.isLead && !s.isUnknown) return 0;
  if (!(s.waitingMs > 0)) return 0;
  return s.waitingMs >= 5 * 60_000 ? 620 : 340;
}

export const RANK_RULES = Object.freeze([
  {
    key: 'opted-out', tone: 'red',
    // The one fact that changes what you are ALLOWED to do, so it reads first
    // and it drops the thread out of the working set entirely. Sized to beat
    // the whole positive stack a STOP normally arrives with — the reply is
    // inbound, unread, and attributable to the blast, which between them are
    // worth about 900 — because a thread you may not text is not work.
    weight: (s) => (s.optedOut ? -1400 : 0),
    say: () => 'opted out'
  },
  {
    key: 'unreachable', tone: 'red',
    weight: (s) => (s.unreachable ? -200 : 0),
    say: () => 'number unreachable'
  },
  {
    key: 'undelivered', tone: 'red',
    // 18 of the Fall blast never arrived and he found out by reading a
    // report. A text that did not land is a person to phone, so it is a
    // small POSITIVE — it belongs in the working set, near the top of it.
    weight: (s) => (s.campaignLost ? 150 : 0),
    say: (s) => (s.campaignName ? 'didn’t arrive · ' + s.campaignName : 'didn’t arrive')
  },
  {
    key: 'urgent', tone: 'red',
    weight: (s) => (s.urgent ? 900 : 0),
    say: () => 'urgent'
  },
  {
    key: 'trouble', tone: 'red',
    weight: (s) => (s.insight === 'damage' ? 820 : s.insight === 'complaint' ? 700 : 0),
    say: (s) => (s.insight === 'damage' ? 'damage reported' : 'unhappy')
  },
  {
    key: 'lead', tone: 'amber',
    // Speed-to-lead: a stranger's first text is worth more than a regular's
    // fourth, and it decays fast. Five minutes is the line the reply radar
    // already draws.
    //
    // ── SIZED AGAINST THE WRONG STACK. Corrected 2026-08-31. ──
    // This bonus rode on top of the two rules that exist to pull a thread OUT
    // of the working set ('opted-out' and 'poll-answer'), and BOTH of them
    // were sized against a matched client's arithmetic. Run a stranger
    // through it instead:
    //
    //   a stranger who replied STOP to the blast
    //     620 lead + 520 waiting a day + 420 unread + 200 campaign reply
    //     = 1760, less 1400 for the opt-out  =  +360
    //
    // +360 is ABOVE the ordinary read thread at 0 — the one thing "opted out"
    // promises never to do, and the exact case the 200-head blast produced
    // twenty times over. The same 620 put a stranger's one-word "SNOW"
    // (1760 − 500 = 1260) above a client asking a real question (~1120),
    // which is the inversion the poll rule was written to prevent.
    //
    // The fix belongs here, not in their magnitudes: inflating two negatives
    // to out-shout a positive that should never have applied leaves the
    // numbers unreadable. A number that has just told us to STOP is not a
    // lead — it is a number we may not text. And a one-word answer to a
    // question WE asked is not a stranger's first contact; it is our own
    // question coming back, already counted on the campaign. Neither is
    // speed-to-lead, so neither collects it.
    //
    // Nothing about who they are is lost from the row: an unmatched number
    // still wears its own "New" chip, and the poll answer still says
    // "counted on the campaign" in words.
    weight: leadBonus,
    say: (s) => (s.isLead ? 'new lead · waiting ' : 'unknown number · waiting ') + shortAge(s.waitingMs)
  },
  {
    key: 'waiting', tone: 'amber',
    // Waiting on us, escalating: fresh 140, an hour 300, four hours 480, a
    // day 520. Clamped so a two-week-old unanswered text cannot outrank
    // today's damage report.
    weight: (s) => {
      if (!s.inbound || s.resolved || !s.waitingMs) return 0;
      const w = s.waitingMs;
      if (w >= DAY) return 520;
      if (w >= 4 * HOUR) return 480;
      if (w >= HOUR) return 300;
      return 140;
    },
    // SILENT when the lead rule above already said this exact number in its
    // own words (see `leadBonus`). An empty label is not a missing reason —
    // `rankThread` counts the weight and skips the chip — so the order is
    // untouched and the row stops printing "new lead · waiting 3h · waiting
    // 3h".
    say: (s) => (leadBonus(s) > 0 ? '' : 'waiting ' + shortAge(s.waitingMs))
  },
  {
    // A counted poll answer is not a conversation. It stays in the list and
    // keeps its unread dot, but it must never sit above a person asking a
    // question. The demotion is smaller than 'urgent' or 'trouble' on
    // purpose: if the same text ALSO reports damage, that still wins.
    key: 'poll-answer', tone: 'neutral',
    weight: (s) => (s.pollAnswer ? -500 : 0),
    say: () => 'counted on the campaign'
  },
  {
    key: 'unread', tone: 'accent', mute: true,
    weight: (s) => (s.unread > 0 ? 420 : 0),
    say: (s) => (s.unread > 1 ? s.unread + ' unread' : 'unread')
  },
  {
    key: 'job', tone: 'accent',
    // "An unread reply from a customer with a job tomorrow outranks an
    // unread from a stranger" — this is that sentence, as a number.
    weight: (s) => {
      const d = s.jobInDays;
      if (d == null || d < 0) return 0;
      if (d === 0) return 480;
      if (d === 1) return 420;
      if (d <= 7) return 240;
      return 0;
    },
    say: (s) => (s.jobLabel ? 'job ' + s.jobLabel : s.jobInDays === 0 ? 'job today' : 'job tomorrow')
  },
  {
    key: 'asking', tone: 'accent',
    weight: (s) => {
      if (s.insight === 'book' || s.bookable) return 300;
      if (s.insight === 'reschedule' || s.insight === 'cancel') return 280;
      if (s.insight === 'recurring') return 260;
      if (s.insight === 'eta') return 240;
      if (s.insight === 'price' || s.insight === 'service') return 200;
      return 0;
    },
    say: (s) => {
      if (s.insight === 'book' || s.bookable) return 'wants a booking';
      if (s.insight === 'reschedule') return 'wants to move it';
      if (s.insight === 'cancel') return 'wants to cancel';
      if (s.insight === 'recurring') return 'wants a regular';
      if (s.insight === 'eta') return 'asking when';
      return 'asking a price';
    }
  },
  {
    key: 'campaign-reply', tone: 'accent',
    // The only way "did the blast make money" is ever answerable is if a
    // reply can be attributed to the blast that caused it. This is the row
    // saying so out loud.
    weight: (s) => (s.campaignReply ? 200 : 0),
    say: (s) => 'replied to ' + (s.campaignName || 'a campaign')
  },
  {
    key: 'owes', tone: 'amber',
    // Money is a reason to answer sooner, not a reason to jump the damage
    // report — capped at 250 so it can never own the top of the list.
    weight: (s) => (s.owed > 0 ? Math.min(250, 90 + Math.round(s.owed / 25)) : 0),
    // "just sent the e-transfer" from someone who owes: the row says what
    // they said, so the owner goes to match it instead of chasing it.
    say: (s) => (s.paidClaim ? 'says paid · ' : 'owes ') + (s.owedLabel || '$' + Math.round(s.owed))
  },
  {
    key: 'paid', tone: 'neutral', note: true,
    // A NOTE, not a signal. It scores nothing on purpose — money that has
    // already arrived is not a reason to answer this thread before another
    // one — but it changes the first sentence the operator writes, so the row
    // says it. `note` rules are the one kind rankThread keeps at weight zero.
    weight: () => 0,
    // ONE string, two voices: the route computes the phrase once (the header
    // says "Paid $285"), and the why-line speaks in lower case like every
    // other chip on the row. A transform, never a second money figure.
    say: (s) => {
      const l = s.paidLabel || '';
      return l ? l.charAt(0).toLowerCase() + l.slice(1) : '';
    }
  },
  {
    key: 'quiet', tone: 'neutral',
    weight: (s) => (!s.inbound && s.owed > 0 && s.quietMs >= 3 * DAY ? 80 : 0),
    say: (s) => { const d = Math.floor(s.quietMs / DAY); return 'quiet ' + (d === 1 ? '1 day' : d + ' days'); }
  },
  {
    key: 'campaign', tone: 'neutral',
    // Being IN a blast is not a reason to answer sooner — it is context, and
    // the weight says so: 1 point, enough to exist, never enough to move a
    // row past a real signal. It earns its place because after 229 sends the
    // difference between "a stranger texted" and "a stranger we texted on
    // Tuesday texted back" is the whole of what the operator needs to know.
    // Suppressed once the reply itself is attributed above.
    weight: (s) => (s.campaignId && !s.campaignReply ? 1 : 0),
    say: (s) => 'in ' + (s.campaignName || 'a campaign')
  },
  {
    key: 'pinned', tone: 'accent', mute: true,
    // A pin is not a signal, it is an INSTRUCTION — the operator has already
    // answered the question this whole table is trying to answer. It has to
    // dominate every positive below it (the loudest real stack, a damage
    // report on an unread thread that has waited a day, is about 1,700) or
    // the one row a person deliberately parked at the top wanders off it.
    weight: (s) => (s.pinned ? 5000 : 0),
    say: () => 'pinned'
  },
  {
    key: 'resolved', tone: 'neutral', mute: true,
    weight: (s) => (s.resolved ? -600 : 0),
    say: () => 'resolved'
  },
  {
    key: 'snoozed', tone: 'neutral', mute: true,
    // Snooze means "not now" everywhere in Comms, and it is the LAST
    // instruction the operator gave — so it subtracts more than the pin adds
    // and an ordinary snoozed thread sinks even when it is pinned, unread and
    // owed money. Deliberately not absolute: an URGENT damage report still
    // climbs out, which is the one case worth overruling "not today" for.
    weight: (s) => (s.snoozed ? -6000 : 0),
    say: () => 'snoozed'
  }
]);

/**
 * Score one thread, and say why. Returns `{ score, reasons }` where reasons
 * are in RANK_RULES order (the order they read, not the order of weights)
 * and exclude the muted ones — those are already glyphs on the row.
 *
 * Each reason also carries `w`, the signed weight the rule contributed. The
 * row prints labels, never the number — `w` exists so a surface with room for
 * exactly ONE phrase (see `topReason`) can pick the phrase that actually
 * moved the thread, instead of guessing from position.
 *
 * A rule marked `note` is the exception to "no weight, no phrase": it always
 * gets asked, always contributes zero, and speaks only when it has something
 * to say. That is how a fact which must not reorder the list ("paid $285")
 * still reaches the row, and its `w: 0` keeps `topReason` from ever picking it
 * over a reason that actually moved the thread.
 */
export function rankThread(sig) {
  let score = 0;
  const reasons = [];
  for (const rule of RANK_RULES) {
    let w = 0;
    try { w = rule.weight(sig) || 0; } catch (_) { w = 0; }
    if (!w && !rule.note) continue;
    score += w;
    if (rule.mute) continue;
    let label = '';
    try { label = rule.say(sig) || ''; } catch (_) { label = ''; }
    if (label) reasons.push({ key: rule.key, label, tone: rule.tone || 'neutral', w: Math.round(w) });
  }
  return { score: Math.round(score), reasons };
}

/**
 * THE ONE PHRASE, when there is only room for one.
 *
 * COMPACT density is a single line: no preview, no why-line. That is the
 * density the operator drops into to work sixty campaign replies, and it was
 * the density that could not tell a counted "SNOW" from a person asking a
 * question. This picks the reason that moved the row FURTHEST — by magnitude,
 * so "opted out" (−1400) and "counted on the campaign" (−500) win exactly as
 * loudly as "damage reported" (820). Read order breaks ties, which is why the
 * comparison is strict: the table is authored in the order a human reads it.
 *
 * Takes the reasons array rather than the rank so a caller holding a TRIMMED
 * list (the route hands the row its top three) gets the strongest of what it
 * actually has. Read order front-loads the loud rules — opt-out, unreachable,
 * undelivered, urgent, trouble, lead, waiting — so a trim to three has never
 * yet dropped the strongest, and if it ever did the row would still be
 * showing one of the reasons that lifted it.
 */
export function topReason(reasons) {
  let best = null;
  let bestW = -1;
  for (const r of reasons || []) {
    if (!r || !r.label) continue;
    const w = Math.abs(Number(r.w) || 0);
    if (w > bestW) { best = r; bestW = w; }
  }
  return best;
}

/**
 * The order itself. Rows are `{ t, sig, rank }`. Ties break on the newest
 * message and then on id, so the sort is TOTAL — a list that re-sorts every
 * 30 seconds as ages escalate must never shuffle two equal rows past each
 * other and make the operator lose their place.
 */
export function orderThreads(rows) {
  return (rows || []).slice().sort((a, b) =>
    (b.rank.score - a.rank.score) ||
    (b.sig.lastMs - a.sig.lastMs) ||
    (a.sig.id < b.sig.id ? -1 : a.sig.id > b.sig.id ? 1 : 0)
  );
}

/**
 * The at-a-glance state of one thread, as five booleans. This is the row's
 * state vocabulary and the header's — one definition, so a row and a vital
 * can never disagree about what "awaiting reply" means.
 */
export function threadState(sig) {
  return {
    unread: sig.unread > 0,
    awaitingUs: !!sig.inbound && !sig.resolved && !sig.snoozed,
    awaitingThem: !sig.inbound && !!sig.lastMs,
    optedOut: !!sig.optedOut || !!sig.unreachable,
    undelivered: !!sig.campaignLost
  };
}
/* ═══════════════════════════════════════════════════════════════════════════
   §TRIAGE, part 3 — THE TWO THINGS THE LIST COULD NOT SAY
   ═══════════════════════════════════════════════════════════════════════════ */

/* ───────── Where a search actually matched ─────────

   The band search has filtered on three fields since it shipped — the matched
   name, the phone in any format, and the last message preview — and the row
   rendered as though none of that had happened. Type "roof" into a 200-thread
   inbox and eleven rows survive whose names do not contain "roof" and whose
   previews are ellipsed at ~45 characters that may not contain it either, so
   the only way to learn WHY a row was still there was to open it and read.
   That is the whole of the gap against iOS Messages, which prints the line
   that matched and marks the term inside it.

   This is the pure half of closing it — the half a node suite can drive. It
   splits a string around every case-insensitive occurrence of a term and
   returns segments carrying `hit`; the caller decides what a highlight looks
   like, and nothing here knows what a DOM is.

   WINDOWED, and that is the load-bearing part: a preview can be 300 characters
   and the row has one line. When the first hit sits past `pad` characters the
   string is cut back to `pad` before it, with an ellipsis standing in for what
   was dropped. Cutting from the FRONT is the point — a match at character 180
   of a string that CSS truncates at 60 is a match nobody ever sees, which is
   exactly the bug that made the old row useless during a search.

   Returns [] for empty input so `{#each}` renders nothing rather than an empty
   mark; returns one un-hit segment when the term is absent, so a caller that
   guessed wrong about which field matched degrades to plain text.
*/
export function matchParts(text, term, { pad = 24, max = 140 } = {}) {
  const s = String(text ?? '');
  if (!s) return [];
  const q = String(term ?? '').trim();
  const clip = (v) => (v.length > max ? v.slice(0, max).trimEnd() + '\u2026' : v);
  if (!q) return [{ text: clip(s), hit: false }];
  const hay = s.toLowerCase();
  const needle = q.toLowerCase();
  const first = hay.indexOf(needle);
  if (first < 0) return [{ text: clip(s), hit: false }];

  const start = first > pad ? first - pad : 0;
  const end = Math.min(s.length, start + max);
  const win = s.slice(start, end);
  const winLow = win.toLowerCase();

  const out = [];
  if (start > 0) out.push({ text: '\u2026', hit: false });
  let i = 0;
  for (;;) {
    const at = winLow.indexOf(needle, i);
    if (at < 0) break;
    if (at > i) out.push({ text: win.slice(i, at), hit: false });
    out.push({ text: win.slice(at, at + needle.length), hit: true });
    i = at + needle.length;
  }
  if (i < win.length) out.push({ text: win.slice(i), hit: false });
  if (end < s.length) out.push({ text: '\u2026', hit: false });
  return out;
}

/* ───────── The seam in the priority order ─────────

   `orderThreads` returns a continuum. On a phone that reads as one long list
   of rows in an order the operator is asked to take on faith — the why-line
   explains each row, but nothing on screen says where the work STOPS. Scroll
   far enough into any folder and you are reading resolved threads and counted
   poll answers with the same attention you gave the damage report at the top,
   because nothing drew the line.

   The line is not invented for this: it is RANK_RULES' own zero. A thread the
   table found no positive reason for scores exactly 0 — an ordinary read,
   already-replied conversation — and everything the table deliberately pushed
   DOWN (resolved −600, opted out −1400, snoozed −6000) sits below it. So
   "score > 0" means "the ranking found at least one reason you are needed
   here", which is a sentence, not a threshold somebody tuned.

   Two bands and no more. A third ("urgent") would need a magnitude nobody can
   defend, and a list with three headings in twelve rows is a list where the
   headings cost more vertical space than they return — the caller is expected
   to suppress them entirely on a short list for the same reason.
*/
export const RANK_BANDS = Object.freeze([
  { key: 'work', label: 'Needs you' },
  { key: 'rest', label: 'Everything else' }
]);
export function rankBand(score) {
  return (Number(score) || 0) > 0 ? 'work' : 'rest';
}
export const RANK_BAND_LABEL = Object.freeze(
  RANK_BANDS.reduce((m, b) => { m[b.key] = b.label; return m; }, {})
);

// ─── Long-press ──────────────────────────────────────────────────────────
// The phone's other row gesture: hold a finger still on a row for a beat and
// its context menu comes up (Mail, Messages, Photos all do it). Touch only.
// Movement past the slop cancels — that is a scroll or a swipe starting, and
// rowSwipe on the same row takes it from there. When the hold fires, the
// finger is still down: the click that a lift would send the row is
// swallowed (capture phase, the same window rowSwipe uses), and the
// contextmenu event an engine may raise for the hold is refused so no
// selection callout competes with the sheet.
export function longPress(node, params = {}) {
  let opts = { enabled: true, ms: 480, slop: 10, onHold: null, ...params };
  let timer = 0, x0 = 0, y0 = 0, fired = false, swallowUntil = 0;
  function clear() { if (timer) { clearTimeout(timer); timer = 0; } }
  function onStart(e) {
    if (!opts.enabled || e.touches.length !== 1) return;
    fired = false;
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    clear();
    timer = setTimeout(() => {
      timer = 0; fired = true;
      swallowUntil = performance.now() + 700;
      haptic(12);
      try { opts.onHold?.(); } catch (_) {}
    }, opts.ms);
  }
  function onMove(e) {
    const t = e.touches[0];
    if (!t) return;
    if (Math.abs(t.clientX - x0) > opts.slop || Math.abs(t.clientY - y0) > opts.slop) clear();
  }
  function onEnd() { clear(); }
  function onClick(e) {
    if (swallowUntil && performance.now() < swallowUntil) { e.stopPropagation(); e.preventDefault(); }
    swallowUntil = 0;
  }
  function onCtx(e) { if (fired || timer) e.preventDefault(); }
  node.addEventListener('touchstart', onStart, { passive: true });
  node.addEventListener('touchmove', onMove, { passive: true });
  node.addEventListener('touchend', onEnd, { passive: true });
  node.addEventListener('touchcancel', onEnd, { passive: true });
  node.addEventListener('click', onClick, true);
  node.addEventListener('contextmenu', onCtx);
  return {
    update(p) { opts = { ...opts, ...p }; },
    destroy() {
      clear();
      node.removeEventListener('touchstart', onStart);
      node.removeEventListener('touchmove', onMove);
      node.removeEventListener('touchend', onEnd);
      node.removeEventListener('touchcancel', onEnd);
      node.removeEventListener('click', onClick, true);
      node.removeEventListener('contextmenu', onCtx);
    }
  };
}
