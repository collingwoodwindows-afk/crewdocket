<script module>
  import { releaseMs } from './motion.js';
  import { HAPTIC, haptic } from './haptics.js';

  // ═══ THE OVERLAY KERNEL ═══════════════════════════════════════════════
  // Every floating layer in this app imports from here: Modal (and every
  // drill built on it), ActionMenu, PayoutModal, CashCollectorPicker,
  // QuickScheduleModal. They were written at different times by different
  // hands and each grew its own scroll lock, its own Escape handler and
  // its own Tab trap. That is why a confirm sheet could unlock the page out
  // from under the drill behind it, and why one Escape closed two layers.
  //
  // One census owns the document scroll lock. One stack decides who hears
  // Escape. One helper decides what is actually reachable. One ghost plays
  // every exit. Nothing else in the app may write these.
  //
  // The DOM contract a layer opts into (used by the shared ghost, the
  // focus rules and the stacking checks) is three attributes:
  //   data-ovl="root"   the position:fixed full-viewport container
  //   data-ovl="scrim"  the dark, a SIBLING of the panel so it fades
  //                     independently while the panel travels
  //   data-ovl="panel"  the dialog itself
  //   data-ovl="body"   (optional) the scrolling region inside the panel

  /** The one breakpoint where every layer becomes a sheet. */
  export const SHEET_MQ = '(max-width: 720px)';

  /**
   * ─── The thumb-zone commit bar ────────────────────────────────────
   * Context key for the phone commit slot. Every Modal publishes a
   * `{ slot }` holder under it; a descendant that owns a primary action
   * (DrillShell, today) parks its CTA snippet there while the viewport is
   * in sheet territory and Modal renders it into the fixed footer strip
   * instead — "Mark paid" / "Send" / "Book" land under the thumb rather
   * than at the top of a scroll the user has to climb back up.
   *
   * Kernel-level on purpose: it costs the fourteen drills zero edits, and
   * a Modal with no such descendant (pickers, editors, composers) never
   * sees a commit slot at all.
   *
   * CONTRACT for the drills: a drill footer holds ACTIONS THAT COMMIT and
   * nothing else. Dismissal has three doors already — the × in the header,
   * the swipe down, and hardware Back — so a footer whose only content is a
   * ghost "Close" is a row of thumb zone spent on a fourth. Drills that pass
   * no footer snippet render this strip as the commit bar alone: one 44px
   * row of exactly what commits.
   */
  export const SHEET_COMMIT = Symbol('cwc.sheet.commit');

  // ─── Scroll lock census ─────────────────────────────────────────────
  // Per-instance locking let a stacked confirm modal unlock the page out
  // from under the drill still standing behind it; the census only
  // releases at zero. body.sheet-open / body.sheet-right are the hook for
  // the shell's background-recede treatment.
  let sheetCount = 0;
  let rightCount = 0;
  // Document offset at the moment the FIRST lock engaged. In this shell the
  // page normally scrolls inside <main>, not the document — but wherever the
  // root scroller does carry an offset (short viewports, in-app webviews),
  // flipping the root to overflow:hidden can clamp it to 0: the classic
  // body-lock jump, where dismissing a sheet lands the user at the top of a
  // page they never scrolled. Capture at 0→1, restore exactly at 1→0.
  let pageScrollY = 0;
  /** The ONLY writer of documentElement.style.overflow in the app. */
  export function lockScroll(delta, isRight = false) {
    if (typeof document === 'undefined') return;
    const wasLocked = sheetCount > 0;
    sheetCount = Math.max(0, sheetCount + delta);
    if (isRight) rightCount = Math.max(0, rightCount + delta);
    const locked = sheetCount > 0;
    if (locked && !wasLocked) {
      pageScrollY = window.scrollY || document.documentElement.scrollTop || 0;
    }
    document.body.classList.toggle('sheet-open', locked);
    document.body.classList.toggle('sheet-right', rightCount > 0);
    document.documentElement.style.overflow = locked ? 'hidden' : '';
    if (!locked && wasLocked) {
      const now = window.scrollY || document.documentElement.scrollTop || 0;
      if (now !== pageScrollY) {
        // Instant on purpose: html carries `scroll-behavior: smooth`, and a
        // glide back to where the page already was would read as a jump.
        try { window.scrollTo({ top: pageScrollY, left: 0, behavior: 'instant' }); }
        catch (_) { window.scrollTo(0, pageScrollY); }
      }
    }
  }

  // ─── Dismissal stack ────────────────────────────────────────────────
  // Every open layer used to act on Escape unconditionally. With a confirm
  // dialog stacked over a drill — the exact scenario the census above was
  // written for — one Escape fired both handlers and closed BOTH sheets,
  // so a user cancelling a confirmation also lost the record behind it.
  // Only the topmost layer may consume Escape, and only the topmost may
  // run its focus trap (a background modal trapping Tab would fight the
  // one the user is actually in). Tokens are pushed in open order and
  // removed by identity, so an out-of-order teardown can't corrupt it.
  const layers = [];

  /**
   * Register an open layer: joins the dismissal stack and (unless opted
   * out) takes a scroll-lock ticket. Returns the token to test with
   * isTopSheet() and the release() every caller must run on close.
   *
   * A dropdown passes lock:false on desktop — a menu is not a sheet and
   * must not freeze the page — and lock:true once it becomes a bottom
   * sheet on a phone, where it is.
   *
   * `onBack` opts the layer into the hardware-back contract below: the
   * kernel parks one synthetic history entry while any participating layer
   * is open and calls this back on the pop. Pass the same function the ×
   * runs — Back and the close button must be the one code path. Omitted,
   * the layer behaves exactly as it did before.
   */
  export function acquireSheet({ right = false, lock = true, onBack = null } = {}) {
    const token = {};
    layers.push(token);
    if (lock) lockScroll(1, right);
    let rec = null;
    if (typeof onBack === 'function') {
      rec = { token, onBack };
      backStack.push(rec);
      armBackEntry();
    }
    let released = false;
    return {
      token,
      release() {
        if (released) return;
        released = true;
        const i = layers.lastIndexOf(token);
        if (i > -1) layers.splice(i, 1);
        if (rec) {
          const j = backStack.lastIndexOf(rec);
          if (j > -1) backStack.splice(j, 1);
          // The entry outlives an individual sheet: it belongs to whoever
          // is on top. Only the LAST participant leaving rewinds it.
          if (backStack.length === 0) releaseBackEntry();
        }
        if (lock) lockScroll(-1, right);
      }
    };
  }
  export function isTopSheet(token) {
    return layers.length > 0 && layers[layers.length - 1] === token;
  }

  // ─── Hardware back ──────────────────────────────────────────────────
  // On a phone a sheet IS the screen, so the system Back gesture has to
  // dismiss it. Without an entry to pop, Back walks the user off the page
  // the sheet was opened from — they asked to close a panel and lost their
  // list instead.
  //
  // Two other owners already park synthetic entries for exactly this, and
  // both are proven: the drill back-stop (drills.svelte.js, routed through
  // the router's popstate) and Comms' conversation pane.
  //
  // ONE Back press belongs to ONE LAYER — and the layer that owns it is the
  // one on TOP. This kernel used to stand down whenever a foreign marker was
  // the current entry, which read as caution and behaved as a bug: a sheet
  // opened over a drill (an ActionMenu, the payout sheet, the cash picker, a
  // confirm) got no entry of its own, so Back popped the DRILL's stop and
  // unmounted the record underneath the sheet the user was actually looking
  // at. The entry therefore STACKS: ours sits above theirs, our pop closes
  // our sheet, and theirs is still there for the next press. The owners
  // below cooperate — the router treats landing on the drill-stop entry as
  // "a layer above me was popped" and leaves the drill standing, and the
  // drill's own stop never carries our marker (drills.svelte.js strips
  // cwcSheet when it spreads history.state).
  //
  // ONE entry at a time, re-armed after each pop, rather than one per open
  // sheet: the depth stays honest under out-of-order teardown (a buried
  // sheet destroyed while the one above it is still up), and the press
  // count is identical either way — the entry always belongs to whichever
  // participating sheet is currently on top.
  const backStack = [];      // participating layers, innermost last
  let entrySeq = null;       // seq of OUR live history entry, or null
  let seqCounter = 0;
  let backPending = 0;       // history.back() calls WE fired, still in flight
  let popBound = false;

  // Hardware Back / edge-swipe is a touch-device affordance. Desktop keeps
  // the browser Back button pointed at pages, exactly as it is today.
  function backContractWanted() {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    if (typeof history === 'undefined') return false;
    try { return window.matchMedia('(hover: none)').matches; }
    catch (_) { return false; }
  }
  function armBackEntry() {
    if (entrySeq != null || backStack.length === 0) return;
    if (!backContractWanted()) return;
    const seq = seqCounter + 1;
    // Two args: the URL never moves, so the hash router sees nothing and no
    // route re-render (and no drill teardown) rides along with the push.
    try { history.pushState({ cwcSheet: seq }, ''); }
    catch (_) { return; }   // webviews that refuse pushState keep old behaviour
    seqCounter = seq;
    entrySeq = seq;
    if (!popBound && typeof window !== 'undefined') {
      popBound = true;
      window.addEventListener('popstate', onSheetPop);
    }
  }
  function releaseBackEntry() {
    if (entrySeq == null) return;
    let mine = false;
    try { const st = history.state; mine = !!(st && st.cwcSheet === entrySeq); } catch (_) {}
    entrySeq = null;
    // Something got pushed ON TOP of ours while the sheet was up (a
    // navigation fired from inside it). Rewinding now would pop THAT entry
    // and undo the move the user just asked for. Ours is left behind
    // instead: it carries the same URL as the page under it, so a later
    // Back lands on that page — one extra press, never a dead one.
    if (!mine) return;
    backPending++;
    try { history.back(); }
    catch (_) { backPending = Math.max(0, backPending - 1); }
  }
  function onSheetPop(e) {
    if (backPending > 0) { backPending--; return; }
    if (entrySeq == null) return;
    // Still standing on our own entry: what the browser just unwound was
    // stacked ABOVE us and belongs to someone else.
    const st = e && e.state;
    if (st && st.cwcSheet === entrySeq) return;
    entrySeq = null;
    const rec = backStack.pop();
    if (!rec) return;
    try { rec.onBack?.(); } catch (_) {}
    // A sheet was still open underneath — re-arm so its own Back works too.
    if (backStack.length) armBackEntry();
  }

  export function reducedMotion() {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch (_) { return false; }
  }

  /** True when the viewport is in sheet territory. */
  export function isSheetViewport() {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    try { return window.matchMedia(SHEET_MQ).matches; }
    catch (_) { return false; }
  }
  /** Subscribe to sheet/desktop flips. Returns an unsubscribe. */
  export function watchSheetViewport(cb) {
    if (typeof window === 'undefined' || !window.matchMedia) return () => {};
    let mq;
    try { mq = window.matchMedia(SHEET_MQ); } catch (_) { return () => {}; }
    const on = (e) => cb(e.matches);
    if (mq.addEventListener) mq.addEventListener('change', on);
    else mq.addListener(on);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', on);
      else mq.removeListener(on);
    };
  }

  // ─── Swipe-to-dismiss ───────────────────────────────────────────────
  // The grabber a sheet paints was decoration for years: it looked draggable
  // and wasn't. Then Modal grew a real gesture — and kept it in its own
  // component script, so ActionMenu went on painting a 36x4 handle nothing
  // could pull and the Shell's more-sheet refused to paint one at all,
  // truthfully, because it had no gesture either. One kernel, one gesture:
  // this is a Svelte action on the layer ROOT (data-ovl="root"), finding the
  // panel and the scrim through the same three-attribute DOM contract every
  // other kernel service uses.
  //
  // Touch only (`hover: none`) and only where the panel is genuinely a bottom
  // sheet (SHEET_MQ, or the layer's own breakpoint via `mq`) — a desktop
  // dialog has no down to be flicked to, and a mouse has the x and Escape.
  //
  // Grab zone: the head strip, the top 56px of the panel (the grabber's own
  // neighbourhood), and the scrolling body ONCE IT IS AT THE TOP and the
  // finger is heading down. Anything already scrolled — the body or any
  // nested scroller between the touch and the panel — keeps its gesture.
  // Controls are excluded outright, so a drag never eats a tap.
  const GRAB_TOP = 56;          // px of panel below its top edge that grabs
  const LOCK_PX = 6;            // travel before the axis is decided
  const COMMIT_FRACTION = 0.30; // past 30% of panel height commits
  const COMMIT_VELOCITY = 0.5;  // or a downward flick over 0.5 px/ms
  const NO_GRAB = 'button, a, input, textarea, select, [role="button"], ' +
    '[role="menuitem"], [role="tab"], [contenteditable]:not([contenteditable="false"])';

  /**
   * Swipe-to-dismiss for one layer.
   *
   * Usage: `<div data-ovl="root" use:sheetDrag={{ isTop, onCommit }}>`
   *   isTop()    - true while this layer is topmost (isTopSheet(token)).
   *   onCommit() - the SAME close the x runs. Called with the panel still
   *                painted where the finger left it, so the exit ghost
   *                samples that transform and the sheet leaves from under
   *                the thumb for free.
   *   noGrab     - extra CSS selector whose subtree must never start a drag.
   *   mq         - the layer's sheet breakpoint, when it is not SHEET_MQ
   *                (the Shell's more-sheet is a sheet up to 960px).
   */
  export function sheetDrag(node, params = {}) {
    let p = params || {};
    let drag = null;        // live gesture, or null
    let dragPanel = null;   // nodes we painted, held past the gesture
    let dragScrim = null;
    let springTimer = null;

    function swipeAllowed() {
      if (typeof window === 'undefined' || !window.matchMedia) return false;
      try {
        return window.matchMedia('(hover: none)').matches &&
               window.matchMedia(p.mq || SHEET_MQ).matches;
      } catch (_) { return false; }
    }

    function inGrabZone(e, panel) {
      const t = e.target;
      if (!panel || !t || typeof t.closest !== 'function') return false;
      if (!panel.contains(t)) return false;
      if (t.closest(NO_GRAB)) return false;
      if (p.noGrab && t.closest(p.noGrab)) return false;
      // Any scroller between the touch and the panel that is off its top owns
      // the gesture — pulling a half-read tab list down must scroll it back,
      // not dismiss the record.
      let n = t;
      while (n && n !== panel) {
        if (n.scrollTop > 0) return false;
        n = n.parentElement;
      }
      if (t.closest('.modal-head')) return true;
      const r = panel.getBoundingClientRect();
      if (e.clientY - r.top <= GRAB_TOP) return true;
      const body = t.closest('[data-ovl="body"]');
      return !!body && body.scrollTop <= 0;
    }

    function onPointerDown(e) {
      if (drag) return;
      if (e.pointerType === 'mouse') return;
      if (!swipeAllowed()) return;
      if (p.isTop && !p.isTop()) return;
      const panel = node.querySelector('[data-ovl="panel"]');
      if (!inGrabZone(e, panel)) return;
      const h = panel.getBoundingClientRect().height || 1;
      drag = {
        id: e.pointerId,
        x0: e.clientX, y0: e.clientY, h,
        locked: false, y: 0, vy: 0,
        lastY: 0, lastT: e.timeStamp || Date.now(),
        crossed: false
      };
      window.addEventListener('pointermove', onDragMove, { passive: false });
      window.addEventListener('pointerup', onDragEnd);
      window.addEventListener('pointercancel', onDragEnd);
    }

    function onDragMove(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x0;
      const dy = e.clientY - drag.y0;
      if (!drag.locked) {
        if (Math.abs(dy) < LOCK_PX && Math.abs(dx) < LOCK_PX) return;
        // Up, or mostly sideways: not a dismissal. Hand the gesture back.
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) { endDrag(); return; }
        drag.locked = true;
        drag.y0 = e.clientY;                     // no jump at the lock point
        drag.lastT = e.timeStamp || Date.now();
        freezeForDrag();
      }
      const raw = e.clientY - drag.y0;
      const y = Math.max(0, raw);
      const t = e.timeStamp || Date.now();
      const dt = t - drag.lastT;
      if (dt > 0) drag.vy = (y - drag.lastY) / dt;
      drag.lastY = y;
      drag.lastT = t;
      drag.y = y;
      paintDrag(raw);
      // A tick the first time the gesture becomes a commit — the sheet tells
      // the thumb it will let go before the thumb has to guess.
      const willCommit = y > drag.h * COMMIT_FRACTION;
      if (willCommit !== drag.crossed) {
        drag.crossed = willCommit;
        if (willCommit) haptic(HAPTIC.cross);
      }
      if (e.cancelable) e.preventDefault();
    }

    function onDragEnd(e) {
      if (!drag) return;
      if (e && e.pointerId != null && e.pointerId !== drag.id) return;
      const d = drag;
      detachDrag();
      drag = null;
      if (!d.locked) return;                    // nothing was ever painted
      const cancelled = !!e && e.type === 'pointercancel';
      const commitIt = !cancelled &&
        (d.y > d.h * COMMIT_FRACTION || d.vy > COMMIT_VELOCITY);
      if (commitIt) {
        haptic(HAPTIC.commit);
        // The exit runs on RELEASE PHYSICS, not a fixed timer: what is left
        // of the panel's travel divided by the speed the finger was actually
        // moving. The custom property survives the ghost clone —
        // spawnSheetGhost clears animation/transform/transition only — so the
        // departing panel finishes the gesture at the speed it was thrown.
        const ms = releaseMs(d.h - d.y, d.vy);
        dragPanel?.style.setProperty('--exit-ms', ms + 'ms');
        dragScrim?.style.setProperty('--exit-ms', ms + 'ms');
        // The transform STAYS. onCommit runs the same path as the x — and the
        // exit ghost samples the live panel, so --exit-from is wherever the
        // finger let go and the sheet leaves from under it for free.
        p.onCommit?.();
        return;
      }
      springBack();
    }

    function freezeForDrag() {
      // Re-grabbed mid-springback: the pending cleanup belongs to a gesture
      // that is over. Left running it would fire ~300ms into the NEW drag and
      // blank the transform out from under the finger.
      clearTimeout(springTimer);
      springTimer = null;
      dragPanel = node.querySelector('[data-ovl="panel"]');
      dragScrim = node.querySelector('[data-ovl="scrim"]');
      if (dragPanel) {
        // A CSS animation outranks inline style, so the entrance keyframes are
        // cancelled before the finger can own the transform. That is also what
        // makes a mid-flight grab interruptible: the sheet lands under the
        // thumb instead of finishing its arrival first.
        dragPanel.style.animation = 'none';
        dragPanel.style.transition = 'none';
        dragPanel.style.touchAction = 'none';
        dragPanel.style.willChange = 'transform';
        // Attribute, not a bound prop: the gesture is kernel-owned now, so the
        // live-drag grabber treatment is a :global rule in each layer's style.
        dragPanel.setAttribute('data-drag', '1');
      }
      if (dragScrim) {
        dragScrim.style.animation = 'none';
        dragScrim.style.transition = 'none';
      }
    }

    function paintDrag(raw) {
      // Upward is resisted, not refused: a quarter of the travel says "this
      // sheet does not go that way" without the dead stop reading as a freeze.
      if (dragPanel) {
        const t = raw < 0 ? raw / 4 : raw;
        dragPanel.style.transform = `translateY(${t}px)`;
      }
      if (dragScrim) {
        const h = (drag && drag.h) || 1;
        const y = Math.max(0, raw);
        dragScrim.style.opacity = String(Math.max(0, Math.min(1, 1 - y / h)));
      }
    }

    function springBack() {
      const panel = dragPanel;
      const scrim = dragScrim;
      if (!panel) { clearDragPaint(); return; }
      const ease = 'var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1))';
      panel.style.transition = `transform 250ms ${ease}`;
      panel.style.transform = 'translateY(0)';
      if (scrim) {
        scrim.style.transition = `opacity 250ms ${ease}`;
        scrim.style.opacity = '1';
      }
      clearTimeout(springTimer);
      springTimer = setTimeout(clearDragPaint, 300);
    }

    function clearDragPaint() {
      clearTimeout(springTimer);
      springTimer = null;
      const panel = dragPanel;
      const scrim = dragScrim;
      dragPanel = null;
      dragScrim = null;
      if (panel) {
        panel.style.transform = '';
        panel.style.transition = '';
        panel.style.touchAction = '';
        panel.style.willChange = '';
        panel.removeAttribute('data-drag');
        // `animation: none` deliberately stays. Clearing it would re-apply the
        // stylesheet's entrance rule and the sheet would fly in a second time,
        // minutes after it arrived.
      }
      if (scrim) {
        scrim.style.opacity = '';
        scrim.style.transition = '';
      }
    }

    function detachDrag() {
      window.removeEventListener('pointermove', onDragMove);
      window.removeEventListener('pointerup', onDragEnd);
      window.removeEventListener('pointercancel', onDragEnd);
    }

    function endDrag() {
      detachDrag();
      drag = null;
      clearDragPaint();
    }

    node.addEventListener('pointerdown', onPointerDown);
    return {
      update(next) { p = next || {}; },
      destroy() {
        node.removeEventListener('pointerdown', onPointerDown);
        detachDrag();
        drag = null;
        // The PAINT is deliberately not cleared. A commit closes the layer
        // mid-drag on purpose, and the exit ghost has yet to sample the
        // transform the finger left behind.
        clearTimeout(springTimer);
        springTimer = null;
        dragPanel = null;
        dragScrim = null;
      }
    };
  }

  // ─── Focus ──────────────────────────────────────────────────────────
  /**
   * Everything focusable and ACTUALLY REACHABLE inside a layer. The naive
   * querySelectorAll happily includes controls in a display:none tab panel
   * or a collapsed section — so the "last" element a trap wraps from is
   * frequently an invisible one, and Tab appears to dump focus into
   * nowhere. getClientRects() is the reliable visibility test here
   * (offsetParent lies about position:fixed children, which drills have).
   * aria-hidden and inert subtrees are excluded for the same reason.
   */
  export function focusablesIn(root) {
    if (!root) return [];
    const sel = 'a[href], button:not([disabled]), input:not([disabled]), ' +
      'textarea:not([disabled]), select:not([disabled]), ' +
      '[contenteditable]:not([contenteditable="false"]), ' +
      '[tabindex]:not([tabindex="-1"])';
    return Array.from(root.querySelectorAll(sel)).filter(
      el => el.getClientRects().length > 0 &&
            !el.closest('[aria-hidden="true"]') &&
            !el.closest('[inert]')
    );
  }

  // Anything that owns its own focus. Used to tell "focus fell out onto the
  // page behind the sheet" (reclaim it) from "focus moved into another
  // layer" (leave it alone) — an ActionMenu portalled out of a drill, the
  // assistant panel, the command palette, KeyboardHelp.
  const LAYER_SEL = '[data-ovl="root"], [role="dialog"], [role="menu"], [aria-modal="true"]';

  /**
   * The house Tab trap. Cycles within `root`, and reclaims focus that has
   * FALLEN OUT of the layer — the user clicked the scrim, or the control
   * that had focus was deleted, so activeElement reset to <body> and Tab
   * was walking the whole app from the top underneath an open modal. That
   * is the failure aria-modal exists to prevent.
   */
  export function trapTab(e, root) {
    if (!root || typeof document === 'undefined') return;
    const f = focusablesIn(root);
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    const ae = document.activeElement;
    if (!ae || !root.contains(ae)) {
      // Focus living in a DIFFERENT layer is that layer's business.
      const other = ae && ae.closest ? ae.closest(LAYER_SEL) : null;
      if (other && other !== root && !root.contains(other)) return;
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
      return;
    }
    if (e.shiftKey && ae === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && ae === last) { e.preventDefault(); first.focus(); }
  }

  /**
   * Move focus INTO a layer once it paints. A field first, else a button,
   * else the dialog container — but only among controls that are actually
   * rendered, so focus never lands in a hidden tab panel (which reads to
   * the user as the sheet opening with focus nowhere).
   */
  export function focusInto(root, { preferField = true } = {}) {
    if (!root) return;
    queueMicrotask(() => {
      if (!root.isConnected) return;
      const pick = preferField
        ? focusablesIn(root).find(el => /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
        : null;
      const target = pick || focusablesIn(root)[0] || root;
      try { target.focus({ preventScroll: true }); } catch (_) { target.focus?.(); }
    });
  }

  /**
   * Return focus to the trigger — but only to a node still in the
   * document. Layers routinely close after deleting or replacing the row
   * that opened them, and focusing a detached element drops focus to
   * <body>: the user's place in the page is gone and the next Tab starts
   * from the top.
   *
   * preventScroll, always: the trigger is normally exactly where it was
   * (the page was locked the whole time), so scrolling is a no-op — but
   * when a background refresh HAS moved the row, a plain focus() yanks
   * the page to wherever it went. Closing a sheet must never shift the
   * page behind it by a pixel.
   */
  export function restoreFocus(node) {
    if (!node || typeof node.focus !== 'function') return;
    try {
      if (node.isConnected) node.focus({ preventScroll: true });
    } catch (_) {
      try { node.focus(); } catch (_) {}
    }
  }

  // ─── Portal ─────────────────────────────────────────────────────────
  /**
   * Move a layer's root to <body>. position:fixed is measured against the
   * nearest transformed/filtered/contained ancestor, not the viewport — so
   * a layer rendered inside a pane that happens to carry a transform (a
   * settle animation, a will-change hint) silently loses its full-viewport
   * backdrop. Reparenting to <body> makes that structurally impossible.
   * Svelte's scoped-style hashes ride on the element, and bindable props
   * are untouched: this moves DOM, not state.
   * Usage: <div use:portal> … </div>
   */
  export function portal(node, target) {
    const dest = target || (typeof document !== 'undefined' ? document.body : null);
    if (dest && node.parentNode !== dest) dest.appendChild(node);
    return {
      destroy() { try { node.remove(); } catch (_) {} }
    };
  }

  // ─── The exit ghost ─────────────────────────────────────────────────
  // The backstop that drops a ghost whose animationend never fires. It is
  // the longest sheet exit plus a margin — --d-sheet-out (280ms) + 170ms —
  // and it is written as a number rather than read off computed style
  // because it must hold even when the exit is not running at all (a hidden
  // tab, an animation:none override). Update it with the token.
  const GHOST_DROP_MS = 450;
  // Live-state sampling — the ingredient that makes the travel
  // INTERRUPTIBLE. A sheet dismissed while it is still flying in (mis-tap,
  // Esc on the way up) must leave from where it actually is; without this
  // the exit starts at the rest state, so the panel snaps to fully-open
  // for a frame and then departs. A detached source yields nothing and the
  // keyframes fall back to the rest state.
  function sampleStyle(el, prop) {
    if (!el || typeof window === 'undefined' || !window.getComputedStyle) return '';
    try {
      const v = window.getComputedStyle(el).getPropertyValue(prop);
      return v && v !== 'none' ? v.trim() : '';
    } catch (_) { return ''; }
  }

  /**
   * A real close animation without holding the component tree.
   *
   * Two facts make a plain {#if open || closing} hold impossible. (1) Drills
   * wrap their content in {#if record} and null the record inside close(),
   * so a held node would slide an EMPTY panel out. (2) DrillsHost mounts
   * each drill under {#if drills.jobId !== null} — closing a drill DESTROYS
   * the whole component, Modal included, so there is no "closing" state
   * left to render.
   *
   * So: at the instant the layer goes away we clone the fully-rendered
   * root, stamp it .is-closing (each component declares its own exit
   * keyframes under that class) and drop it when they end. The live layer
   * unmounts exactly as before — focus restore, scroll unlock and the
   * open/close API are untouched.
   *
   * Returns a cancel function, or null if no ghost was staged.
   */
  export function spawnSheetGhost(src, { scrollTop = 0 } = {}) {
    if (typeof document === 'undefined') return null;
    // Reduced motion: no travel, no ghost — the layer is simply gone.
    if (reducedMotion()) return null;
    // The source may already be detached (destroy removes DOM before
    // teardown runs). A detached node still clones perfectly — everything
    // that reads on screen is markup, classes and inline style.
    if (!src) return null;

    // Sample the live panel BEFORE cloning, so the numbers describe the
    // sheet the user is actually looking at rather than its rest state.
    const srcPanel = src.querySelector('[data-ovl="panel"]');
    const srcScrim = src.querySelector('[data-ovl="scrim"]');
    const fromTransform = sampleStyle(srcPanel, 'transform');
    const fromOpacity = sampleStyle(srcPanel, 'opacity');
    const fromScrimOpacity = sampleStyle(srcScrim, 'opacity');

    const ghost = src.cloneNode(true);
    ghost.classList.add('is-closing');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.setAttribute('inert', '');
    // One notch under a live layer: when closing one drill opens another
    // (client → job), the departing panel must pass BEHIND the arriving
    // one. Read from the source so this works at every z-band.
    const z = parseInt(sampleStyle(src, 'z-index'), 10);
    if (Number.isFinite(z)) ghost.style.zIndex = String(z - 1);
    for (const el of ghost.querySelectorAll('[id]')) el.removeAttribute('id');

    // cloneNode copies attributes, not live state — sync what reads on
    // screen so the departing panel is a faithful snapshot.
    const srcFields = src.querySelectorAll('input, textarea, select');
    const dstFields = ghost.querySelectorAll('input, textarea, select');
    for (let i = 0; i < srcFields.length && i < dstFields.length; i++) {
      const s = srcFields[i];
      const d = dstFields[i];
      if (s.type === 'checkbox' || s.type === 'radio') d.checked = s.checked;
      else d.value = s.value;
    }

    // Hand the sampled state to the exit keyframes (they read --exit-from /
    // --exit-op with rest-state fallbacks). Set before the append so the
    // ghost never paints a frame at the wrong position.
    const dstPanel = ghost.querySelector('[data-ovl="panel"]');
    const dstScrim = ghost.querySelector('[data-ovl="scrim"]');
    if (dstPanel) {
      if (fromTransform) dstPanel.style.setProperty('--exit-from', fromTransform);
      if (fromOpacity) dstPanel.style.setProperty('--exit-op', fromOpacity);
    }
    if (dstScrim && fromScrimOpacity) dstScrim.style.setProperty('--exit-op', fromScrimOpacity);

    // Drag residue. A panel the finger was holding carries inline
    // `animation:none` (that is how a grab interrupts the entrance) plus a
    // live transform and a transition. Cloned, ALL THREE outrank the
    // .is-closing exit keyframes — the ghost would sit frozen where the
    // finger left it and then vanish. Hand animation control back to the
    // stylesheet; the --exit-from sampled two lines up already carries the
    // position, so the sheet still departs from under the finger.
    if (dstPanel) {
      dstPanel.style.animation = '';
      dstPanel.style.transform = '';
      dstPanel.style.transition = '';
      dstPanel.style.touchAction = '';
      dstPanel.style.willChange = '';
      dstPanel.removeAttribute('data-drag');
    }
    if (dstScrim) {
      dstScrim.style.animation = '';
      dstScrim.style.opacity = '';
      dstScrim.style.transition = '';
    }

    document.body.appendChild(ghost);

    // Scroll position — the departing panel has to leave from the reading
    // position, not snap back to its top. A detached source reports 0, so
    // callers hand us the last value they saw.
    const srcBodies = src.querySelectorAll('[data-ovl="body"]');
    const dstBodies = ghost.querySelectorAll('[data-ovl="body"]');
    for (let i = 0; i < dstBodies.length; i++) {
      dstBodies[i].scrollTop = (srcBodies[i] && srcBodies[i].scrollTop) || scrollTop;
    }

    let done = false;
    const drop = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ghost.remove(); } catch (_) {}
    };
    // The panel's exit outlasts the scrim's — finish on the panel only.
    ghost.addEventListener('animationend', (e) => { if (e.target === dstPanel) drop(); });
    // Belt and braces: if animationend never fires (hidden tab, an
    // animation:none override), the ghost still leaves promptly.
    const timer = setTimeout(drop, GHOST_DROP_MS);
    return drop;
  }
</script>

<script>
  import { setContext } from 'svelte';
  import Icon from './Icon.svelte';

  let {
    open = $bindable(false),
    title = '',
    size = 'md',
    placement = 'center',   // 'center' | 'right' — 'right' = slide-panel
    onclose = null,
    children,
    footer = null
  } = $props();

  let modalEl = $state(null);
  let overlayEl = $state(null);
  let lastFocused = null;

  // The heading id was the hard-coded literal 'modal-title'. Modal is
  // mounted many times over (the module comment above counts 6+ instances
  // live at once), so every titled sheet on the page shipped the SAME id —
  // duplicate ids in the document, and aria-labelledby resolving to
  // whichever one the browser found first. A screen reader could announce
  // a payout sheet with a client drill's name. Per-instance id fixes it.
  const uid = $props.id();
  const titleId = `${uid}-title`;

  // Identity for the dismissal stack — handed out by acquireSheet() while
  // this sheet is open, null the rest of the time (so a closed Modal can
  // never test as topmost).
  let sheetToken = null;

  // Non-reactive mirror of the overlay node. bind:this nulls overlayEl the
  // instant the element is torn down; this keeps the node itself in hand so
  // the exit can still be staged from a destroy path.
  let liveOverlay = null;
  $effect(() => { if (overlayEl) liveOverlay = overlayEl; });

  // Where the body was scrolled to — the departing panel has to leave from
  // the reading position, not snap back to its top.
  let bodyScroll = 0;

  // The phone commit slot (see SHEET_COMMIT in the kernel). Published for
  // every Modal; stays null unless a descendant parks a CTA in it.
  const commit = $state({ slot: null });
  setContext(SHEET_COMMIT, commit);

  function close() {
    open = false;
    onclose?.();
  }


  // ─── Scrim dismissal — press-origin guard ───
  // A drag that STARTS inside the panel (scrolling the sheet, selecting
  // text) and ends over the dark fires a click on the OVERLAY — the
  // browser targets the common ancestor of pointerdown and pointerup. The
  // old target-only test read that as a scrim tap and closed the sheet
  // mid-scroll, work in hand. Dismissal now requires the press to have
  // BEGUN on the scrim, so only a true tap on the dark closes.
  let scrimPress = false;
  function isScrimTarget(e) {
    return e.target === e.currentTarget || e.target.dataset?.ovl === 'scrim';
  }
  function onOverlayPointerDown(e) {
    scrimPress = isScrimTarget(e);
  }
  function onOverlayClick(e) {
    const armed = scrimPress;
    scrimPress = false;
    if (armed && isScrimTarget(e)) close();
  }

  function onKey(e) {
    if (!open) return;
    // Only the topmost layer reacts — see the dismissal stack in the kernel.
    if (!isTopSheet(sheetToken)) return;
    if (e.key === 'Escape') { close(); return; }
    if (e.key === 'Tab') trapTab(e, modalEl);
  }

  // ─── Exit ghost ───
  // The mechanics live in the kernel (spawnSheetGhost); this is the local
  // handle so a re-open can cancel a ghost still in flight.
  let wasOpen = false;
  let dropGhost = null;

  function cancelExitGhost() {
    if (dropGhost) { dropGhost(); dropGhost = null; }
  }

  function spawnExitGhost() {
    cancelExitGhost();
    dropGhost = spawnSheetGhost(liveOverlay, { scrollTop: bodyScroll });
  }

  // Pre-effect: runs before the DOM update that removes the overlay, so
  // the clone still carries the full drill content (record already nulled
  // in state, but the old DOM is intact until this flush lands). This is
  // the path for modals that stay mounted across close — confirm dialogs,
  // pickers, anything whose parent keeps rendering it.
  $effect.pre(() => {
    if (open) {
      wasOpen = true;
      // The body element remounts fresh at scrollTop 0 on every open — the
      // mirror must agree. Left stale, a close-without-scrolling handed the
      // ghost the PREVIOUS session's offset (the live body reports 0, which
      // is falsy, so spawnSheetGhost fell back to it) and the departing
      // sheet visibly snapped to an old reading position mid-flight.
      bodyScroll = 0;
      cancelExitGhost();
      return;
    }
    if (!wasOpen) return;
    wasOpen = false;
    spawnExitGhost();
  });

  // Destroy path — the one that matters for drills. If we are being pulled
  // out while still open, this teardown is the last moment the panel exists,
  // so the exit is staged from here. A ghost already in flight is left to
  // finish: it owns its own animationend + timeout, so it cleans up after
  // the component is long gone.
  $effect(() => {
    return () => {
      if (!wasOpen) return;
      wasOpen = false;
      spawnExitGhost();
    };
  });

  // One registration covers the dismissal stack AND the scroll-lock census
  // (see the kernel). Runs on open, releases on close-START — the canvas
  // recede must let go while the exit ghost plays, not after. Only the
  // visible modal listens for keys: with 6+ instances mounted at once,
  // permanent listeners made every keystroke run through all of them.
  //
  // onBack hands the kernel the SAME close() the × runs, so the hardware
  // Back gesture and the button are one code path (see the back contract in
  // the kernel — the entry stacks above whatever a drill or Comms parked, so
  // one press closes exactly one layer).
  //
  // The swipe gesture is the kernel's too (use:sheetDrag on the root below);
  // its own destroy drops the pointer listeners without clearing the paint,
  // because a commit closes the sheet mid-drag on purpose and the exit ghost
  // has yet to sample the transform the finger left behind.
  $effect(() => {
    if (!open) return;
    const sheet = acquireSheet({ right: placement === 'right', onBack: close });
    sheetToken = sheet.token;
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      sheetToken = null;
      sheet.release();
    };
  });

  // Focus moves INTO the sheet on open and back to the trigger on close.
  $effect(() => {
    if (typeof document === 'undefined') return;
    if (open) {
      lastFocused = document.activeElement;
      // First reachable control — which is the close ×, by construction:
      // the header strip is always rendered and always comes first. That
      // is deliberate (its focus ring is the user's confirmation that
      // focus moved into the dialog at all) and it keeps a sheet full of
      // date inputs from popping a native picker the instant it opens.
      focusInto(modalEl, { preferField: false });
    } else {
      restoreFocus(lastFocused);
    }
  });
</script>

{#if open}
  <!-- PORTALLED, and this is load-bearing, not tidiness. `position: fixed` is
       measured against the nearest TRANSFORMED ancestor, not the viewport.
       Under 720px the shell receds behind an open sheet — `body.sheet-open
       .shell { transform: scale(0.965) translateY(6px); overflow: hidden }`
       (Shell.svelte) — so any Modal rendered inside the route subtree became
       a fixed child of a scaled, clipped box: the dialog shrank 3.5% and its
       edges were cut off at the shell's rounded frame. Every Modal mounted
       from a ROUTE was affected (Settings' two price-book confirms, the Comms
       templates editor, DaySheet / ChaseQueue / NightBoard off Calendar and
       Dashboard) while drills — which mount from DrillsHost, a sibling of
       Shell — looked fine, which is why it read as random.
       Reparenting to <body> makes the whole class structurally impossible:
       no route can ever put a transform between a sheet and the viewport.
       It also aligns the exit ghost, which spawnSheetGhost has ALWAYS
       appended to <body> — a receded shell meant the live panel and its own
       departing clone were measured in two different coordinate spaces.
       Delegated events still fire: Svelte 5 registers each delegated type on
       `document` as well as the mount target precisely for manual portals
       (render.js "The document listener ensures we catch events that
       originate from elements that were manually moved outside").
       Nothing else moves — the census, the dismissal stack, the back
       contract, the focus trap and the scroll lock all key off state and
       node identity, never off where the node sits in the tree.

       mousedown arms the same guard for engines without PointerEvent; on
       modern browsers both fire with the same target, so it's idempotent. -->
  <div bind:this={overlayEl} class="overlay" data-ovl="root" data-placement={placement} use:portal use:sheetDrag={{ isTop: () => isTopSheet(sheetToken), onCommit: close }} onpointerdown={onOverlayPointerDown} onmousedown={onOverlayPointerDown} onclick={onOverlayClick} role="presentation">
    <!-- Scrim is a SIBLING of the panel, not its parent — the panel rides
         at full opacity while the dark fades independently (physical
         objects travel, they don't fade). -->
    <div class="scrim" data-ovl="scrim" aria-hidden="true"></div>
    <div
      bind:this={modalEl}
      class="modal"
      data-ovl="panel"
      data-size={size}
      data-placement={placement}
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? titleId : undefined}
      aria-label={title ? undefined : 'Details'}
      tabindex="-1"
    >
      <!-- Always render a header strip so the close × is reachable. When
           title is empty (drills that let DrillShell own the heading),
           render a minimal compact strip with just the button — no
           visible border, no extra vertical weight. -->
      <header class="modal-head" class:modal-head-bare={!title}>
        {#if title}<h3 id={titleId} class="modal-title">{title}</h3>{/if}
        <button class="modal-close" onclick={close} aria-label="Close" title="Close (Esc)">
          <Icon name="close" size={16} />
        </button>
      </header>
      <div class="modal-body" data-ovl="body" onscroll={(e) => { bodyScroll = e.currentTarget.scrollTop; }}>
        {@render children?.()}
      </div>
      {#if footer || commit.slot}
        <footer class="modal-foot">
          {#if footer}{@render footer()}{/if}
          <!-- Rendered LAST so on a phone it wraps onto its own row at the
               very bottom of the sheet: the commit is the closest thing to
               the thumb. In a footer-less drill it is the whole strip. -->
          {#if commit.slot}<div class="modal-commit">{@render commit.slot()}</div>{/if}
        </footer>
      {/if}
    </div>
  </div>
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--s-5);
    /* The sheet curve — fast launch, long soft landing (iOS drawer).
       Falls back to the literal until app.css grows the shared token. */
    --ease-drawer: var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
  }
  /* Plain rgba scrim, opacity-only entrance — animating backdrop-filter
     re-blurred the whole app every frame and janked drill open/close.
     280ms matches modalIn exactly: dark and panel arrive together. */
  .scrim {
    position: absolute;
    inset: 0;
    background: rgba(18, 24, 43, .55);
    animation: scrimIn 280ms var(--ease-out) both;
  }
  /* Right slide-panel placement: backdrop covers everything but the panel
     sits flush to the right edge with no surrounding padding. Click-through
     on the left dark area still closes (close() on scrim click). */
  .overlay[data-placement="right"] {
    padding: 0;
    align-items: stretch;
    justify-content: flex-end;
  }
  /* Right-drill scrim rides the same 500ms curve as the panel travel, so
     backdrop and sheet read as one coupled motion. */
  .overlay[data-placement="right"] .scrim {
    animation: scrimIn var(--d-sheet-in, 500ms) var(--ease-drawer) both;
  }
  @keyframes scrimIn {
    from { opacity: 0; }
    to   { opacity: 1; }
  }
  /* Exit keyframes start from --exit-from / --exit-op — the live values the
     ghost was stamped with at spawn. Unstamped (rest state, or a source
     that was already detached) they fall back to the resting values, which
     is exactly the old behaviour. */
  @keyframes scrimOut {
    from { opacity: var(--exit-op, 1); }
    to   { opacity: 0; }
  }
  /* CARBON drill modal — flat panel fill, uniform hairline, deep neutral
     drop shadow for elevation. No gradients, no shine, no tinted edges.
     --surface-overlay is the elevated-surface token (one lightness step
     up); until app.css defines it we stay on the page-panel fill. */
  .modal {
    background: var(--surface-overlay, var(--panel-fill));
    --ring-gap: var(--surface-overlay, var(--panel-fill));
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow:
      0 32px 90px rgba(15, 23, 42, 0.396),
      0 10px 30px rgba(15, 23, 42, 0.252);
    max-height: calc(100vh - 2 * var(--s-5));
    max-height: calc(100dvh - 2 * var(--s-5));
    width: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: modalIn 280ms var(--ease-out);
    position: relative;
  }
  /* Right slide-panel — full-height column attached to the right edge.
     Lives at a fixed pro width (560px) on desktop, expanding for xl drills.
     No top border-radius hairline — clean vertical column. */
  .modal[data-placement="right"] {
    border-radius: var(--r-lg) 0 0 var(--r-lg);
    border-right: none;
    max-height: 100vh;
    max-height: 100dvh;
    height: 100vh;
    height: 100dvh;
    width: 560px;
    box-shadow: -32px 0 80px rgba(15, 23, 42, 0.09);
    /* True sheet travel: enters from genuinely offscreen, opacity 1 the
       whole way — the scrim carries the fade. */
    animation: panelSlideIn var(--d-sheet-in, 500ms) var(--ease-drawer);
  }
  .modal[data-placement="right"][data-size="lg"] { width: 720px; }
  .modal[data-placement="right"][data-size="xl"] { width: 920px; }

  .modal[data-size="sm"] { max-width: 420px; }
  .modal[data-size="md"] { max-width: 640px; }
  .modal[data-size="lg"] { max-width: 880px; }
  .modal[data-size="xl"] { max-width: 1100px; }
  /* Drills scale with the large-display token steps — fixed laptop widths
     with the scaled-up type read cramped on big monitors. */
  @media (min-width: 1800px) {
    .modal[data-size="md"] { max-width: 720px; }
    .modal[data-size="lg"] { max-width: 1000px; }
    .modal[data-size="xl"] { max-width: 1260px; }
    .modal[data-placement="right"][data-size="lg"] { width: 800px; }
    .modal[data-placement="right"][data-size="xl"] { width: 1020px; }
  }
  @media (min-width: 2300px) {
    .modal[data-size="md"] { max-width: 780px; }
    .modal[data-size="lg"] { max-width: 1120px; }
    .modal[data-size="xl"] { max-width: 1420px; }
    .modal[data-placement="right"][data-size="lg"] { width: 880px; }
    .modal[data-placement="right"][data-size="xl"] { width: 1140px; }
  }

  @keyframes modalIn {
    0%   { opacity: 0; transform: translateY(12px); }
    100% { opacity: 1; transform: translateY(0); }
  }
  @keyframes panelSlideIn {
    from { transform: translateX(100%); }
    to   { transform: translateX(0); }
  }

  /* ─── Exit — the reverse animations the ghost clone plays ───
     .is-closing is stamped on the clone at spawn time, never in the
     template — hence :global(). The panel slides genuinely offscreen on
     the drawer curve while the scrim fades in parallel; centered modals
     sink and shrink out. transform/opacity only — compositor-safe. */
  .overlay:global(.is-closing) { pointer-events: none; }
  /* A clone re-triggers every CSS animation inside it — DrillShell's
     interior settle, riseIn utilities, skeleton shimmers. The departing
     panel must not re-stage its own arrival, so nothing inside the ghost
     animates: the sheet's travel is the only motion left. */
  .overlay:global(.is-closing) .modal :global(*) {
    animation: none !important;
  }
  .overlay:global(.is-closing) .scrim {
    animation: scrimOut 200ms var(--ease-out) both;
  }
  /* Right drills: the dark leaves on the SAME curve as the panel, 30ms
     ahead of it — one coupled motion, not two independent fades. */
  .overlay:global(.is-closing)[data-placement="right"] .scrim {
    animation-duration: var(--d-scrim-out, 250ms);
    animation-timing-function: var(--ease-drawer);
  }
  .overlay:global(.is-closing) .modal {
    animation: modalOut 200ms var(--ease-in-out, cubic-bezier(0.77, 0, 0.175, 1)) both;
  }
  .overlay:global(.is-closing) .modal[data-placement="right"] {
    animation: panelSlideOut var(--d-sheet-out, 280ms) var(--ease-drawer) both;
  }
  @keyframes modalOut {
    from { opacity: var(--exit-op, 1); transform: var(--exit-from, translateY(0) scale(1)); }
    to   { opacity: 0; transform: translateY(6px) scale(0.98); }
  }
  @keyframes panelSlideOut {
    from { transform: var(--exit-from, translateX(0)); }
    to   { transform: translateX(100%); }
  }

  .modal-head {
    padding: var(--s-4) var(--s-5);
    border-bottom: 1px solid var(--line);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    flex-shrink: 0;
  }
  /* Bare head — drills pass title="" and let DrillShell own the heading.
     Deliver what the markup promises: a compact strip with just the ×,
     right-aligned, no hairline, minimal vertical weight. The body pulls
     its top padding in to meet it. */
  .modal-head-bare {
    border-bottom: none;
    padding: var(--s-3) var(--s-3) 0;
    justify-content: flex-end;
  }
  .modal-head-bare + .modal-body { padding-top: var(--s-2); }
  .modal-title {
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -.008em;
    /* Truncation rail — a long title yields before the close button moves. */
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Quiet ghost close — transparent until hover, colour shift only. */
  .modal-close {
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: var(--ink-2);
    width: 36px;
    height: 36px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition:
      background var(--d-fast) var(--ease-out),
      color var(--d-fast) var(--ease-out);
  }
  /* THE FLOOR IS ABOUT THE FINGER, NOT THE WINDOW. This was 36px until
     `max-width: 720px` bumped it to 44 — so on an iPad or a touchscreen
     laptop, where every modal is still a centred dialog, the FIRST focusable
     control in every sheet in the app was a 36px target. Same question
     Button.svelte and SegmentedTabs.svelte already ask. */
  @media (hover: none), (any-pointer: coarse) {
    .modal-close { width: 44px; height: 44px; }
  }
  /* A press beat of its own: the global opacity dip against a transparent
     background is nothing, and this is the control people reach for when
     they want OUT of a sheet — the one that most needs to feel received. */
  .modal-close:active { transition-duration: 0s; background: rgba(15, 23, 42, 0.144); color: var(--ink-0); }
  .modal-close:hover {
    background: rgba(15, 23, 42, 0.06);
    color: var(--ink-0);
  }
  /* The × is the first thing keyboard focus lands on when a sheet opens,
     so its ring is the user's confirmation that focus moved into the
     dialog at all. It sits in the top-right corner of a panel with
     `overflow: hidden` and a 14px radius — the global 2px-OUTSET ring was
     being clipped by the rounded corner right where it needed to read.
     Drawn inward, with the hover fill so it registers even at a glance. */
  .modal-close:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
    background: rgba(15, 23, 42, 0.072);
    color: var(--ink-0);
  }

  .modal-body {
    padding: var(--s-5);
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    flex: 1;
    overscroll-behavior-y: contain;
  }
  .modal-foot {
    padding: var(--s-3) var(--s-5);
    border-top: 1px solid var(--line);
    display: flex;
    justify-content: flex-end;
    gap: var(--s-2);
    flex-shrink: 0;
    background: rgba(15, 23, 42, 0.024);
  }

  /* ─── Mobile bottom-sheet ───
     On phones, all modals (including right-placement drills) slide up from
     the bottom with rounded top corners. Reachable with one hand from the
     thumb; matches the iOS sheet pattern. */
  @media (max-width: 720px) {
    .overlay,
    .overlay[data-placement="right"] {
      align-items: flex-end;
      justify-content: stretch;
      padding: 0;
    }
    /* Every phone modal is a sheet — the scrim syncs to the sheet travel. */
    .overlay .scrim,
    .overlay[data-placement="right"] .scrim {
      animation: scrimIn var(--d-sheet-in, 500ms) var(--ease-drawer) both;
    }
    .modal,
    .modal[data-size="sm"],
    .modal[data-size="md"],
    .modal[data-size="lg"],
    .modal[data-size="xl"],
    .modal[data-placement="right"],
    .modal[data-placement="right"][data-size="lg"],
    .modal[data-placement="right"][data-size="xl"] {
      max-width: 100%;
      width: 100%;
      height: auto;
      /* Notch guard on the one edge a bottom-anchored sheet can still reach.
         92dvh leaves 8% of the screen above the panel, which on today's
         phones (65px on a 812pt iPhone) already clears a 47px top inset — the
         min() is the guarantee rather than the coincidence, for a future
         device whose inset is a larger share of a shorter viewport. Provably
         free everywhere else: for any viewport over 200px tall 0.92·dvh is
         already less than dvh − 16px, so this resolves to exactly 92dvh in
         every browser that reports env() as 0. */
      max-height: min(92dvh, calc(100dvh - max(16px, env(safe-area-inset-top, 0px))));
      border-radius: var(--r-lg) var(--r-lg) 0 0;
      border-right: 1px solid var(--line-2);
      /* Flush with the screen's bottom edge — no hairline under the sheet. */
      border-bottom: none;
      animation: sheetUp var(--d-sheet-in, 500ms) var(--ease-drawer);
      box-shadow: 0 -12px 40px rgba(15, 23, 42, 0.11);
    }
    /* Drills (right-placement) are full pages of content — give them a
       stable full-height sheet (small scrim reveal up top says "sheet")
       instead of a content-height one that jumps as tabs change. Plain
       centered modals stay content-height.

       THE KEYBOARD LIFTS THE SHEET, it does not merely shorten it. The
       overlay is align-items:flex-end, so a sheet is pinned to the layout
       viewport's bottom edge — which the on-screen keyboard then covers. The
       height term below keeps the panel short enough to fit above the keys;
       the margin is what actually moves it up there. Without the margin the
       sheet stayed pinned to the bottom and the commit bar — Send, Save,
       Mark paid — sat UNDER the keyboard on every drill opened from a Comms
       thread (--comms-kb is published on documentElement by the keyboardInset
       action, which is mounted on the Comms root, so this is exactly the set
       of drills whose footer holds the action).

       Margin, not translateY: stillness law, and a transform on the panel
       would also fight the drag gesture's own transform. */
    .modal[data-placement="right"],
    .modal[data-placement="right"][data-size="lg"],
    .modal[data-placement="right"][data-size="xl"] {
      height: calc(100dvh - max(16px, env(safe-area-inset-top, 0px)) - var(--comms-kb, 0px));
      max-height: calc(100dvh - max(16px, env(safe-area-inset-top, 0px)) - var(--comms-kb, 0px));
      margin-bottom: var(--comms-kb, 0px);
    }
    /* Home-indicator clearance — ONE inset per edge, paid by whichever
       element actually touches the edge.
       The body used to pay it unconditionally. But the body only reaches the
       screen's bottom on a footer-less sheet: with a footer (every drill, every
       quick-add) the footer is the bottom element, and the body's inset became
       ~34px of dead air ABOVE the footer's hairline on a notched phone —
       scroll space paid for a gesture bar two elements away. A resized desktop
       window resolves env() to 0 and showed nothing, which is exactly how it
       survived. `:last-child` is the honest test for "no footer": the template
       renders the footer after the body or not at all.
       The padding sits INSIDE the sheet's fill, so the panel still runs to the
       physical bottom edge (no dark strip under it). */
    .modal-body { padding-bottom: var(--s-4); }
    .modal-body:last-child { padding-bottom: calc(var(--s-4) + env(safe-area-inset-bottom, 0px)); }
    /* The footer is the element touching the bottom edge of the sheet, so
       the home-indicator inset is its to pay — always, including while the
       keyboard is up. The sheet is LIFTED by --comms-kb (see the drill rule
       above), and a lifted sheet's footer sits above the keys with the
       inset's worth of runway under it, which is exactly the clearance the
       gesture bar needs the moment the keyboard closes again. Paying it
       unconditionally also keeps this rule independent of body.kb-open,
       which no code path guarantees is in sync with --comms-kb. */
    .modal-foot { padding-bottom: calc(var(--s-2) + env(safe-area-inset-bottom, 0px)); }
    /* Exit — every phone modal leaves as a sheet, back down below the
       fold. Declared last in-file so it outranks both the grouped enter
       rule above and the desktop exit rules. */
    /* BOTH selectors, and the second is not redundant: the desktop
       right-drill scrim rule carries an extra attribute selector, so it
       outranks a bare `.overlay.is-closing .scrim` no matter how late this
       block is declared — and a drill is exactly the sheet a thumb throws.
       Matching its shape here is what lets --exit-ms reach the dark, so the
       scrim and the panel still leave as one coupled motion at whatever
       speed the finger released. */
    .overlay:global(.is-closing) .scrim,
    .overlay:global(.is-closing)[data-placement="right"] .scrim {
      animation-duration: var(--exit-ms, var(--d-scrim-out, 250ms));
      animation-timing-function: var(--ease-drawer);
    }
    .overlay:global(.is-closing) .modal,
    .overlay:global(.is-closing) .modal[data-placement="right"],
    .overlay:global(.is-closing) .modal[data-placement="right"][data-size="lg"],
    .overlay:global(.is-closing) .modal[data-placement="right"][data-size="xl"] {
      animation: sheetDown var(--exit-ms, var(--d-sheet-out, 280ms)) var(--ease-drawer) both;
    }
    .modal-close {
      width: 44px;
      height: 44px;
    }
    /* Titled sheets clear the drag handle with extra head padding; bare
       sheets keep the compact ×-only strip (the handle sits above it).
       The side insets are landscape-notch clearance: env() resolves to 0px
       in portrait, so the 375px column renders byte-for-byte as before —
       they only earn their keep when the phone is turned and the cutout
       eats the leading edge. Bottom inset is the home-indicator rule above. */
    .modal-head {
      padding-top: calc(var(--s-4) + 8px);
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
    }
    .modal-head-bare {
      padding: calc(var(--s-2) + 8px)
               calc(var(--s-3) + env(safe-area-inset-right, 0px))
               0
               calc(var(--s-3) + env(safe-area-inset-left, 0px));
    }
    .modal-body {
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-4) + env(safe-area-inset-right, 0px));
      padding-top: var(--s-4);
    }
    .modal-head-bare + .modal-body { padding-top: var(--s-2); }
    .modal-foot {
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-4) + env(safe-area-inset-right, 0px));
      padding-top: var(--s-2);
      /* The commit bar wraps onto its own row underneath the footer's own
         buttons — see the template note. Row gap comes from the shared
         `gap` already on this strip. */
      flex-wrap: wrap;
    }
    /* Full-width, thumb-height, equal shares. A drill hero can hold three
       CTAs; they split one row rather than fighting anything else for the
       right edge. In a drill that passes no footer snippet this row IS the
       footer. */
    .modal-commit {
      flex: 1 0 100%;
      align-items: stretch;
    }
    .modal-commit > :global(*) {
      flex: 1 1 0;
      min-width: 0;
      min-height: 44px;
    }
    .modal-title { font-size: var(--t-md); }
  }
  /* ─── The honest grabber ───────────────────────────────────────────
     The handle used to paint on every ≤720px sheet, including a narrow
     desktop window, where nothing could ever drag it — a control that
     isn't one. It now appears exactly where the gesture exists: touch
     devices in sheet territory, matching swipeAllowed() one-for-one.
     While the finger has the sheet it thickens and brightens, so the
     grabber is a live readout of the drag rather than a picture of one. */
  @media (max-width: 720px) and (hover: none) {
    .modal::after {
      content: '';
      position: absolute;
      top: 8px;
      left: 50%;
      transform: translateX(-50%);
      width: 36px;
      height: 4px;
      border-radius: var(--r-pill);
      background: rgba(15, 23, 42, 0.216);
      pointer-events: none;
      /* The grabber used to widen 36 -> 46 by animating `width`, which is a
         LAYOUT property, on the pseudo-element of a panel that is being
         transformed on every single pointermove of the drag. So the one
         moment in this component where the compositor is already doing real
         work per frame was also the one moment it was asked to re-lay-out.
         scaleX(1.28) is 46/36 exactly, and it rides the same GPU path the
         sheet travel does. transform-origin has to be restated because the
         base rule uses translateX(-50%) to centre it — the scale has to
         happen about the centre, not about a left edge that is not there. */
      transform-origin: center;
      transition:
        transform var(--d-fast) var(--ease-out),
        background var(--d-fast) var(--ease-out);
    }
    /* :global on the attribute half — the gesture is the kernel's now
       (use:sheetDrag), so it stamps data-drag with setAttribute and the
       compiler cannot see an attribute the template no longer declares. The
       class keeps its scoping hash, so this still only reaches this panel. */
    .modal:global([data-drag="1"])::after {
      transform: translateX(-50%) scaleX(1.28);
      background: rgba(15, 23, 42, 0.36);
    }
    /* The head is a handle, not a scroll surface — claim its gestures up
       front so a downward drag from the title is never handed to the
       browser's scroller mid-flight. The body keeps its own touch-action:
       it has to scroll, and the grab there only arms at scrollTop 0. */
    .modal-head { touch-action: none; }
  }

  /* ─── Thumb-zone commit bar ────────────────────────────────────────
     Set by a descendant through SHEET_COMMIT (DrillShell's hero primary,
     today) and only ever while the viewport is a sheet. On desktop it is
     never populated; the flat row below is the safe render if a viewport
     flip catches it mid-frame. */
  .modal-commit {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    min-width: 0;
  }
  @keyframes sheetUp {
    from { transform: translateY(100%); }
    to   { transform: translateY(0); }
  }
  @keyframes sheetDown {
    from { transform: var(--exit-from, translateY(0)); }
    to   { transform: translateY(100%); }
  }

  /* Reduced motion — instant swap in and out. spawnExitGhost() bails out
     entirely under the preference (no clone, no travel), and app.css
     zeroes durations globally; this keeps the guarantee local to the
     overlay system even if a ghost is somehow in flight. */
  @media (prefers-reduced-motion: reduce) {
    .scrim,
    .modal {
      animation-duration: 0.001ms !important;
      animation-delay: 0ms !important;
    }
  }

  /* A record (no title of its own) opens as a docket on the desk, so the close
     button floats in the docket's corner instead of taking a band to itself. */
  .modal { box-shadow: var(--shadow-3); border: 0; }
  .modal:has(> .modal-head-bare) { background: var(--desk); }
  .modal .modal-head-bare { position: absolute; top: 14px; right: 20px; z-index: 3; padding: 0; }
  .modal-head-bare + .modal-body { padding-top: 18px; }
  .modal-title { font-size: var(--t-lg); font-weight: 700; }
  .modal-close { width: 44px; height: 44px; color: var(--ink); }
  .modal-foot { background: var(--sheet); border-top: 1px solid var(--rule-2); }
  @media (max-width: 720px) {
    .modal, .modal[data-placement="right"] { border-radius: 10px 10px 0 0 !important; box-shadow: var(--shadow-3); }
    .modal .modal-head-bare { top: 24px; right: 10px; padding: 0; }
    .modal-head-bare + .modal-body { padding: 20px 10px 18px; }
  }
</style>
