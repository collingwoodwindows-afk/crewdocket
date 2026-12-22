<script>
  // 3-dot dropdown menu for secondary actions. Keyboard accessible.
  // Items: [{ key, label, icon?, kbd?, danger?, disabled?, sep?, onclick }]
  // `icon` is either an Icon name string (preferred) or a raw glyph.
  // `sep: true` draws a hairline divider instead of a row (still needs a
  // unique `key`); everything else on that item is ignored.
  // `disabled: true` renders the row inert. This was ALREADY assumed by the
  // roving-focus query below (`button.am-item:not([disabled])`) — the
  // keyboard was skipping a state the template had no way to produce, so a
  // caller passing `disabled` got a fully live row.
  //
  // The menu is PORTALLED to <body>. It used to render as an absolutely
  // positioned child of the trigger — which put it inside `.modal-body`
  // whenever a drill opened one (DrillShell's overflow menu is the common
  // case). That element is `overflow-y: auto`, so the menu was clipped to
  // the scroll box: the bottom items of a long menu near the foot of a
  // drill were simply unreachable, and a z-index above the modal could not
  // fix it because clipping is not a stacking problem. Reparenting to
  // <body> and positioning against the trigger's viewport rect removes the
  // clip and the stacking question at once (--z-menu 1050 > --z-modal 1000).
  //
  // On a phone it stops being a dropdown at all and becomes a bottom sheet,
  // with the same scrim, travel and safe-area rules as every other layer.

  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import {
    acquireSheet, isTopSheet, portal, spawnSheetGhost, sheetDrag,
    isSheetViewport, watchSheetViewport
  } from './Modal.svelte';
  import { HAPTIC, haptic } from './haptics.js';

  // `trigger` is an optional snippet that replaces the default 3-dot mark —
  // a caller with its own affordance (the quick-add disc) composes this menu
  // instead of re-declaring one. It renders the trigger's CONTENT: this
  // component still supplies the <button> (bind:this, aria-haspopup /
  // -expanded / -controls, the open handlers, the disabled state), so focus
  // return and the outside-click test are unchanged and no caller can nest a
  // button inside a button. The default chrome is dropped in that mode, so
  // whatever the snippet paints is the whole control.
  // Items may also carry a `hint`: one quiet line under the label saying what
  // the row will do, in --ink-3.
  // headless — no trigger of its own: the caller opens it with show() (a
  // long-press on a row does) and it comes up as the phone sheet, which
  // needs no anchor. Close returns focus nowhere, because nothing was pressed.
  let { items = [], align = 'right', label = 'Actions', trigger = null, headless = false } = $props();

  /** Open from outside — the long-press context menu's door. */
  export function show() { openWith(null); }

  // Heuristic: if icon string contains a letter or hyphen, treat as Icon name.
  function isIconName(s) {
    return typeof s === 'string' && /^[a-z-]+$/.test(s);
  }

  // A trigger that opens onto nothing is a dead end. Separators do not count
  // as actions — a menu of nothing but rules is still empty.
  const actionable = $derived(items.filter((it) => it && !it.sep).length);
  // Where the roving tabindex starts. Hard-coding index 0 put the single
  // tab stop on a separator or a disabled row whenever the menu opened with
  // one — a menu you could reach but not enter.
  const firstIdx = $derived(items.findIndex((it) => it && !it.sep && !it.disabled));

  let open = $state(false);
  let btnEl = $state(null);
  let menuEl = $state(null);
  let layerEl = $state(null);
  // Where focus should land the next time the menu paints. Opening with
  // ArrowUp starts at the bottom of the list, everything else at the top —
  // the standard menu-button behaviour.
  let pendingFocus = null;

  const uid = $props.id();
  const menuId = `${uid}-menu`;

  // Sheet vs dropdown. Decided at open time and held for the life of the
  // open menu so the scroll-lock ticket can't drift; a viewport flip while
  // the menu is up (rotation, a resized window) closes it.
  let sheet = $state(false);
  let layerToken = null;

  // Anchored position, in viewport coordinates. `ready` gates the entry
  // animation so the menu never paints a frame at the wrong place.
  let pos = $state({ top: 0, left: 0, maxH: 0, ready: false });
  // The menu's height BEFORE any max-height clamp. Measured once per open:
  // re-reading it after a clamp returns the clamped height, which would let
  // the flip-above decision oscillate as the page scrolls.
  let naturalH = 0;

  function close() {
    open = false;
    pendingFocus = null;
  }
  function toggle() {
    if (open) { close(); return; }
    openWith(null);
  }

  // Open and hand focus to the menu. A menu button that opens without
  // moving focus leaves keyboard users to Tab their way in, and Escape
  // then has nothing to return focus FROM.
  function openWith(where) {
    sheet = headless ? true : isSheetViewport();
    pos = { top: 0, left: 0, maxH: 0, ready: false };
    naturalH = 0;
    pendingFocus = where;
    open = true;
  }

  function items_() {
    return menuEl ? Array.from(menuEl.querySelectorAll('button.am-item:not([disabled])')) : [];
  }
  function focusItem(idx) {
    const els = items_();
    if (!els.length) return;
    const i = ((idx % els.length) + els.length) % els.length;
    els.forEach((el, n) => el.setAttribute('tabindex', n === i ? '0' : '-1'));
    els[i].focus();
  }
  function currentIdx() {
    return items_().indexOf(document.activeElement);
  }

  // ─── Anchoring ──────────────────────────────────────────────────────
  // Flip above the trigger when there isn't room below, clamp to the
  // viewport on both axes, and cap the height so a long menu scrolls
  // inside itself instead of running off the screen.
  // The four screen insets, read off the custom properties the layer declares
  // from env() (see --am-sa-* in the style block). env() is substituted at
  // computed-value time, so getComputedStyle hands back real pixels on a
  // notched device and 0 everywhere else. Anything unreadable falls back to
  // 0, which is exactly today's behaviour — this can only add clearance,
  // never take it away.
  function safeInsets(el) {
    const zero = { t: 0, r: 0, b: 0, l: 0 };
    if (typeof getComputedStyle !== 'function') return zero;
    let cs;
    try { cs = getComputedStyle(el); } catch (_) { return zero; }
    const px = (name) => {
      const n = parseFloat(cs.getPropertyValue(name));
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    return { t: px('--am-sa-t'), r: px('--am-sa-r'), b: px('--am-sa-b'), l: px('--am-sa-l') };
  }

  function place() {
    if (!btnEl || !menuEl || typeof window === 'undefined') return;
    const r = btnEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    const pad = 8;
    // An anchored menu is fixed-positioned against the VIEWPORT, and the
    // viewport on a notched phone runs under the cutout, the status bar and
    // the home indicator. The 8px pad below was measured from those physical
    // edges, so a menu clamped to one landed underneath them; this is the
    // dropdown form, which is what a phone held SIDEWAYS gets (812-932px wide
    // never reaches the 720px sheet breakpoint) — precisely the orientation
    // with the biggest side insets. Every clamp is now measured from the SAFE
    // edge instead.
    const sa = safeInsets(menuEl);
    const padT = pad + sa.t, padB = pad + sa.b, padL = pad + sa.l, padR = pad + sa.r;
    // The trigger scrolled out of its container — an anchored menu with no
    // visible anchor is just a floating slab. Let it go.
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) { close(); return; }
    const w = menuEl.offsetWidth;
    if (!naturalH) naturalH = menuEl.scrollHeight;
    const h = naturalH;
    const below = vh - r.bottom - gap - padB;
    const above = r.top - gap - padT;
    const up = h > below && above > below;
    const maxH = Math.max(120, up ? above : below);
    let left = align === 'right' ? r.right - w : r.left;
    left = Math.max(padL, Math.min(left, vw - w - padR));
    const top = up ? Math.max(padT, r.top - gap - Math.min(h, maxH)) : r.bottom + gap;
    pos = { top, left, maxH, ready: true };
  }

  // Measure once the menu is in the DOM, then keep it pinned to the trigger
  // while anything scrolls (capture phase — the scroller is usually an
  // inner pane, not the window).
  $effect(() => {
    if (!open || sheet || !menuEl) return;
    place();
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; place(); });
    };
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  });

  // Focus the requested end once the menu is actually in the DOM. Opening
  // by mouse still moves focus into the layer — nothing behind it should
  // be the next Tab stop.
  $effect(() => {
    if (!open || !menuEl) return;
    const where = pendingFocus;
    pendingFocus = null;
    queueMicrotask(() => {
      if (!menuEl) return;
      if (where === 'last') focusItem(items_().length - 1);
      else if (where === 'first') focusItem(0);
      // Mouse-opened: focus the menu container, not an item — no ring
      // flashes on a pointer interaction, but the layer still owns focus
      // so the next Tab starts inside it rather than behind it.
      else try { menuEl.focus({ preventScroll: true }); } catch (_) { menuEl.focus?.(); }
    });
  });

  // Join the dismissal stack so a menu opened inside a drill takes Escape
  // for itself instead of closing the drill underneath it. The scroll lock
  // is only taken in sheet mode — a dropdown must not freeze the page.
  //
  // `onBack` is passed in sheet mode only, and for the same reason Escape is
  // gated: one gesture, one layer. As a bottom sheet this menu IS the screen,
  // so Android's Back has to dismiss it rather than walk off the page behind
  // it — the same contract the × and Escape already honour, routed through
  // the same close() so the three can never diverge. A dropdown gets null:
  // parking a history entry for a desktop menu would make Back a no-op press.
  // The kernel stands down by itself whenever a drill or Comms already owns
  // the current history entry. UNVERIFIED ON DEVICE — no hardware Back exists
  // in a desktop browser to exercise this path.
  $effect(() => {
    if (!open) return;
    const layer = acquireSheet({
      lock: sheet,
      onBack: sheet ? () => { close(); btnEl?.focus(); } : null
    });
    layerToken = layer.token;
    return () => { layerToken = null; layer.release(); };
  });

  // A viewport flip changes what this layer IS. Close rather than morph.
  $effect(() => {
    if (!open) return;
    return watchSheetViewport(() => { if (open) close(); });
  });

  // ─── Exit ───
  // Same ghost as every other layer, so the sheet leaves the way it
  // arrived. (Reduced motion stages no ghost at all.)
  let wasOpen = false;
  let dropGhost = null;
  $effect.pre(() => {
    if (open) {
      wasOpen = true;
      if (dropGhost) { dropGhost(); dropGhost = null; }
      return;
    }
    if (!wasOpen) return;
    wasOpen = false;
    dropGhost = spawnSheetGhost(layerEl);
  });

  function onDocClick(e) {
    if (!open) return;
    if (btnEl?.contains(e.target)) return;
    if (menuEl?.contains(e.target)) return;
    close();
  }
  function onKey(e) {
    if (!open) return;
    // Topmost layer only — otherwise one Escape closed the menu AND the
    // drill it was opened from.
    if (!isTopSheet(layerToken)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      btnEl?.focus();
    }
  }

  // Trigger keys. Down/Up/Enter/Space all open the menu with focus placed —
  // Enter and Space arrive as a click on a <button>, so only the arrows
  // need handling here, and they must not scroll the page.
  function onTriggerKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const last = e.key === 'ArrowUp';
    // Already open (mouse-clicked it, then reached for the keyboard):
    // `open` would not change, so the effect above would never fire and
    // the arrow key would do nothing. Move focus directly instead.
    if (open) { focusItem(last ? items_().length - 1 : 0); return; }
    openWith(last ? 'last' : 'first');
  }

  // In-menu navigation: the role="menu" contract. Arrows wrap, Home/End
  // jump to the ends, Tab closes (menus are not part of the page tab
  // sequence), Escape is handled by the document listener above.
  function onMenuKey(e) {
    const els = items_();
    if (!els.length) return;
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusItem(currentIdx() + 1); break;
      case 'ArrowUp':   e.preventDefault(); focusItem(currentIdx() - 1); break;
      case 'Home':      e.preventDefault(); focusItem(0); break;
      case 'End':       e.preventDefault(); focusItem(els.length - 1); break;
      case 'Tab':       close(); btnEl?.focus(); break;
    }
  }

  onMount(() => {
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  });

  function pick(it) {
    if (it.disabled) return;
    close();
    // Return focus to the trigger BEFORE running the action. If the action
    // opens a Modal, the Modal records document.activeElement as its
    // restore target — so this is what makes focus come back to the menu
    // button when that sheet closes, instead of to a menu item that no
    // longer exists.
    btnEl?.focus();
    // A destructive row gets the commit tick — the same one a committed drag
    // and a confirmed ConfirmInline fire. It is often the only feedback the
    // thumb gets before the row is gone.
    if (it.danger) haptic(HAPTIC.commit);
    it.onclick?.();
  }
</script>

<div class="am">
  {#if headless}
    <!-- Nothing to press: show() is the door. -->
  {:else if trigger}
    <!-- Caller-supplied affordance. Same node identity as the default
         button (bind:this, aria, the open/close handlers), so nothing about
         the menu's behaviour is duplicated at the call site. -->
    <button
      bind:this={btnEl}
      class="am-trigger am-trigger-custom"
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      aria-label={label}
      disabled={actionable === 0 || undefined}
      onclick={toggle}
      onkeydown={onTriggerKey}
    >{@render trigger()}</button>
  {:else}
    <button
      bind:this={btnEl}
      class="am-trigger"
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      aria-label={label}
      disabled={actionable === 0 || undefined}
      onclick={toggle}
      onkeydown={onTriggerKey}
    >
      <!-- Was a literal "⋯" typed into the markup at 18px/600 — a text glyph
           whose shape, weight and optical size came from whatever font the OS
           resolved, sitting inside an app that has an icon set with TWO
           overflow marks in it ('more', 'more-horizontal'). It draws from the
           set now, so it carries the same painted stroke weight as every other
           glyph beside it and moves with the set if the set moves. -->
      <Icon name="more-horizontal" size={16} />
    </button>
  {/if}
</div>

{#if open}
  <!-- Portalled to <body>: see the note at the top of this file. On desktop
       the layer is click-through (the document listener closes on an
       outside click, so one click can also hit whatever was under it); as a
       sheet it takes the clicks itself, like every other sheet. -->
  <div
    bind:this={layerEl}
    class="am-layer"
    class:sheet
    data-ovl="root"
    use:portal
    use:sheetDrag={{ isTop: () => isTopSheet(layerToken), onCommit: () => { close(); btnEl?.focus(); } }}
    role="presentation"
    onclick={(e) => { if (e.target === e.currentTarget || e.target.dataset?.ovl === 'scrim') { close(); btnEl?.focus(); } }}
  >
    {#if sheet}
      <div class="am-scrim" data-ovl="scrim" aria-hidden="true"></div>
    {/if}
    <div
      bind:this={menuEl}
      id={menuId}
      class="am-menu"
      class:ready={sheet || pos.ready}
      data-ovl="panel"
      data-align={align}
      style={sheet ? '' : `top:${pos.top}px; left:${pos.left}px;${pos.ready ? ` max-height:${pos.maxH}px;` : ''}`}
      role="menu"
      aria-orientation="vertical"
      aria-label={label}
      tabindex="-1"
      onkeydown={onMenuKey}
    >
      {#if sheet}
        <p class="am-sheet-title">{label}</p>
      {/if}
      <div class="am-list" data-ovl="body">
        {#each items as it, i (it.key)}
          {#if it.sep}
            <hr class="am-sep" aria-hidden="true" />
          {:else}
            <button
              type="button"
              class="am-item"
              class:danger={it.danger}
              role="menuitem"
              disabled={it.disabled || undefined}
              title={it.hint || undefined}
              tabindex={i === firstIdx ? 0 : -1}
              onclick={() => pick(it)}
            >
              {#if it.icon}<span class="am-ic">{#if isIconName(it.icon)}<Icon name={it.icon} size={14} />{:else}{it.icon}{/if}</span>{/if}
              <span class="am-text">
                <span class="am-label">{it.label}</span>
                {#if it.hint}<span class="am-hint">{it.hint}</span>{/if}
              </span>
              {#if it.kbd}<span class="am-kbd">{it.kbd}</span>{/if}
            </button>
          {/if}
        {/each}
      </div>
      {#if sheet}
        <!-- The sheet's always-reachable dismissal, sized for a thumb. -->
        <button class="am-cancel" type="button" onclick={() => { close(); btnEl?.focus(); }}>Cancel</button>
      {/if}
    </div>
  </div>
{/if}

<style>
  .am { position: relative; display: inline-flex; }
  .am-trigger {
    appearance: none;
    width: 34px;
    height: 34px;
    border-radius: var(--r-md);
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line);
    color: var(--ink-1);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition:
      background var(--d-fast) var(--ease-out),
      border-color var(--d-fast) var(--ease-out),
      color var(--d-fast) var(--ease-out);
  }
  /* Touch floor at 44px iOS HIG. */
  @media (hover: none), (any-pointer: coarse) {
    .am-trigger {
      min-width: 44px;
      min-height: 44px;
    }
  }
  .am-trigger:hover:not(:disabled) { color: var(--ink-0); background: rgba(15, 23, 42, 0.096); border-color: var(--line-2); }
  .am-trigger:active:not(:disabled) { transform: scale(0.95); }
  /* A caller-supplied trigger owns its own look — this button is only the
     behaviour. No fill, no hairline, no box of its own, and no press scale
     of ours fighting the caller's.
     DECLARED AFTER the .am-trigger state rules, and it has to be: every one
     of these pairs is the same specificity, so the cascade is what decides,
     and left above them the default hover fill would paint a box behind the
     caller's art. The 44px coarse floor above is min-width/min-height and so
     survives width/height:auto — the touch target is unchanged. */
  .am-trigger-custom {
    width: auto;
    height: auto;
    padding: 0;
    background: none;
    border: none;
    border-radius: var(--r-pill);
  }
  .am-trigger-custom:hover:not(:disabled),
  .am-trigger-custom:active:not(:disabled) { color: inherit; background: none; border-color: transparent; }
  .am-trigger-custom:active:not(:disabled) { transform: none; }
  /* An overflow menu with nothing in it. Better to say so at rest than to
     open a 200px empty slab over the page. */
  .am-trigger:disabled { opacity: 0.4; cursor: not-allowed; }
  /* Owned ring, same reason Button owns one: a consumer class must not be
     able to reset the only thing that tells a keyboard user where they are. */
  .am-trigger:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }

  /* ─── The layer ───
     House vocabulary, shared with Modal: the same scrim colour, the same
     drawer curve, the same flat fill + hairline + neutral drop shadow. */
  .am-layer {
    position: fixed;
    inset: 0;
    z-index: var(--z-menu);
    --ease-drawer: var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
    /* Published for place() to read — see safeInsets(). Custom properties
       inherit, so the menu itself resolves them; they carry no layout of
       their own, which is the point: putting real padding on this layer
       would move the origin of the absolutely-positioned menu inside it and
       throw off the viewport coordinates place() computes. */
    --am-sa-t: env(safe-area-inset-top, 0px);
    --am-sa-r: env(safe-area-inset-right, 0px);
    --am-sa-b: env(safe-area-inset-bottom, 0px);
    --am-sa-l: env(safe-area-inset-left, 0px);
    /* Desktop: click-through. Only the menu itself takes pointer events. */
    pointer-events: none;
  }
  .am-layer.sheet {
    pointer-events: auto;
    display: flex;
    align-items: flex-end;
    justify-content: stretch;
  }
  .am-scrim {
    position: absolute;
    inset: 0;
    background: rgba(7, 7, 10, 0.72);
    animation: amScrimIn var(--d-sheet-in, 500ms) var(--ease-drawer) both;
  }
  @keyframes amScrimIn { from { opacity: 0; } to { opacity: 1; } }

  .am-menu {
    position: absolute;
    pointer-events: auto;
    min-width: 200px;
    max-width: min(280px, calc(100vw - 24px));
    /* CARBON: flat elevated fill, uniform hairline, deep neutral shadow.
       Was a two-stop gradient with a backdrop blur and a cobalt light
       across the top edge — three things the design law rules out, and the
       blur re-rasterised whatever was behind it on every frame of the
       drill animations underneath.
       Opaque, so the measured contrast is real:
       ink-1 label 11.4:1 · ink-3 shortcut 4.9:1 · danger 5.8:1. */
    background: var(--surface-overlay, var(--panel-fill));
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    box-shadow:
      0 18px 54px rgba(15, 23, 42, 0.33),
      0 4px 12px rgba(15, 23, 42, 0.18);
    padding: var(--s-1);
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: hidden;
    animation: amIn 200ms var(--ease-out) both;
  }
  /* Held dark and still until the first measurement lands — an anchored
     popover must never paint a frame at the wrong coordinates. */
  .am-menu:not(.ready) { opacity: 0; animation: none; }

  .am-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }

  @keyframes amIn {
    from { opacity: 0; transform: translateY(-6px); }
    to   { opacity: 1; transform: translateY(0); }
  }

  .am-item {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-1);
    text-align: left;
    cursor: pointer;
    padding: 8px 10px 8px 14px;
    border-radius: var(--r-sm);
    font: inherit;
    font-size: var(--t-sm);
    display: flex;
    align-items: center;
    gap: 10px;
    position: relative;
    flex: none;
    /* No padding transition — animating a layout property to move a label
       2px is jank you pay for on every hover. The rail carries the state. */
    transition: background var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  /* Cobalt rail slides in from the left on hover. Transform + opacity only. */
  .am-item::before {
    content: '';
    position: absolute;
    left: 5px;
    top: 50%;
    transform: translateY(-50%) scaleY(0.4);
    width: 2px;
    height: 14px;
    background: var(--cwc-cobalt);
    border-radius: 2px;
    opacity: 0;
    transition: opacity var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  .am-item:hover  { background: rgba(15, 23, 42, 0.06); color: var(--ink-0); }
  /* KEPT DELIBERATELY — same reasoning as DataTable's `.dt-row:hover::before`.
     The `translateY(-50%)` is the rail's vertical centring and is present at
     rest too; the only thing hover changes is `scaleY(0) → scaleY(1)`, a
     reveal of a 2px rail in place. Nothing moves. */
  .am-item:hover::before { opacity: 1; transform: translateY(-50%) scaleY(1); }
  /* Keyboard focus gets the SAME treatment as hover, plus a ring. Without
     the fill, arrowing down the list moved a thin outline through items
     that otherwise looked identical — and the ring was being clipped:
     .am-menu is `overflow: hidden` with padding, so a 2px-offset outline
     on the first or last item lost its outer edge. Drawn inward it survives. */
  .am-item:focus-visible {
    background: rgba(15, 23, 42, 0.06);
    color: var(--ink-0);
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .am-item:focus-visible::before { opacity: 1; transform: translateY(-50%) scaleY(1); }
  /* Inert row. No rail, no fill, no pointer — it stays VISIBLE because the
     fact that an action exists but is currently unavailable is information
     ("Send invoice" greyed on an unpriced job tells you what to fix); a row
     that vanishes just makes the menu look different every time you open it. */
  .am-item:disabled {
    opacity: 0.4;
    cursor: not-allowed;
    pointer-events: none;
  }
  /* Hairline divider between action groups. Zero margins on the sides so it
     spans the menu's padding box, and it is aria-hidden in the template —
     a separator inside role="menu" that announces itself is noise. */
  .am-sep {
    flex: none;
    height: 0;
    margin: 4px 6px;
    border: 0;
    border-top: 1px solid var(--line);
  }
  .am-item.danger { color: var(--negative); }
  .am-item.danger:hover,
  .am-item.danger:focus-visible { background: rgba(221,122,110,0.12); color: var(--negative); }
  .am-item.danger::before { background: var(--negative); }
  /* Truncation rail — a long label yields, the shortcut chip holds. */
  .am-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .am-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Provenance line: what the row will do, said once, quietly. --ink-3 is
     the provenance role — never the label's colour, never a second answer. */
  .am-hint {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--t-xs);
    font-weight: 400;
    color: var(--ink-3);
  }
  .am-ic { font-size: var(--t-base); flex-shrink: 0; display: inline-flex; }
  .am-kbd {
    margin-left: auto;
    flex-shrink: 0;
    font-family: var(--font-mono);
    font-size: var(--t-xs);
    color: var(--ink-3);
    background: rgba(15, 23, 42, 0.048);
    padding: 2px 6px;
    border-radius: 4px;
  }

  .am-sheet-title,
  .am-cancel { display: none; }

  /* ─── Phone: a real bottom sheet ───
     Identical to every other layer at this width — full-bleed, rounded top
     corners, drag handle, drawer travel, safe-area padding, and a thumb
     -sized dismissal pinned at the bottom of the reach zone. */
  @media (max-width: 720px) {
    .am-layer.sheet .am-menu {
      position: relative;
      width: 100%;
      min-width: 0;
      max-width: 100%;
      max-height: 80dvh;
      border-radius: var(--r-lg) var(--r-lg) 0 0;
      border-bottom: none;
      box-shadow: 0 -12px 40px rgba(15, 23, 42, 0.11);
      padding: var(--s-4) var(--s-3)
               calc(var(--s-3) + env(safe-area-inset-bottom, 0px));
      padding-left: calc(var(--s-3) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
      gap: var(--s-2);
      animation: amSheetUp var(--d-sheet-in, 500ms) var(--ease-drawer) both;
    }
    /* The title strip is a handle, not a scroll surface — touch-action
       claims its gestures up front so a downward drag from it is never
       handed to the browser's scroller mid-flight. The list keeps its own:
       it has to scroll, and the grab there only arms at scrollTop 0. */
    .am-layer.sheet .am-sheet-title {
      display: block;
      margin: 6px 0 2px;
      padding: 0 6px;
      font-size: var(--t-label);
      font-weight: 600;
      color: var(--ink-3);
      touch-action: none;
    }
    /* ONE GROUPED LIST, the iOS action sheet: the rows share a single
       rounded surface with hairlines between them, and Cancel stands apart
       below. Each row used to be its own bordered card — a stack of boxes. */
    .am-layer.sheet .am-list {
      background: rgba(15, 23, 42, 0.036);
      border: 1px solid var(--line);
      border-radius: var(--r-lg);
      /* auto, not hidden: a long menu still scrolls inside the 80dvh sheet,
         and a scroller clips to its own rounded corners just the same. */
      overflow-y: auto;
      gap: 0;
    }
    .am-layer.sheet .am-item {
      min-height: 50px;
      padding: 12px 16px;
      font-size: var(--t-md);
      border-radius: 0;
      background: transparent;
      border: none;
      border-bottom: 1px solid var(--line);
    }
    .am-layer.sheet .am-item:last-child { border-bottom: none; }
    .am-layer.sheet .am-item:active { background: rgba(15, 23, 42, 0.072); }
    /* No hover rail inside a grouped list — the press fill is the feedback. */
    .am-layer.sheet .am-item::before { display: none; }
    .am-layer.sheet .am-sep { margin: 0; border: none; height: 6px; background: var(--bg-0); }
    .am-layer.sheet .am-cancel {
      display: block;
      appearance: none;
      width: 100%;
      min-height: 48px;
      margin-top: 2px;
      background: rgba(15, 23, 42, 0.048);
      border: 1px solid var(--line-2);
      border-radius: var(--r-md);
      color: var(--ink-1);
      font: inherit;
      font-size: var(--t-md);
      font-weight: 600;
      cursor: pointer;
    }
    .am-layer.sheet .am-cancel:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: -2px;
    }
  }
  /* ─── The honest grabber ───────────────────────────────────────────
     The handle used to paint on every <=720px sheet, including a narrow
     desktop window, where nothing could ever drag it — a control that isn't
     one. It now appears exactly where the gesture exists: touch devices in
     sheet territory, matching the kernel's swipeAllowed() one for one (the
     gesture itself is use:sheetDrag on the layer, see Modal's kernel).
     While the finger has the sheet it thickens and brightens, so the grabber
     is a live readout of the drag rather than a picture of one. */
  @media (max-width: 720px) and (hover: none) {
    .am-layer.sheet .am-menu::after {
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
      /* scaleX rather than width: a layout property animated on the
         pseudo-element of a panel that is being transformed every
         pointermove is the one frame budget this component cannot spare.
         1.28 is 46/36 exactly. transform-origin has to be restated because
         the base rule centres with translateX(-50%). */
      transform-origin: center;
      transition:
        transform var(--d-fast) var(--ease-out),
        background var(--d-fast) var(--ease-out);
    }
    /* :global on the attribute half — data-drag is stamped by the kernel's
       action with setAttribute, so the compiler cannot see it in the
       template. The class keeps its scoping hash. */
    .am-layer.sheet .am-menu:global([data-drag="1"])::after {
      transform: translateX(-50%) scaleX(1.28);
      background: rgba(15, 23, 42, 0.36);
    }
  }

  /* Menu rows are 8px/10px padding around 12.5px type — under the 44px
     touch floor on any coarse pointer, including a tablet that never hits
     the sheet breakpoint. */
  @media (hover: none), (any-pointer: coarse) {
    .am-item { min-height: 44px; padding-top: 11px; padding-bottom: 11px; }
  }

  @keyframes amSheetUp {
    from { transform: translateY(100%); }
    to   { transform: translateY(0); }
  }

  /* ─── Exit — played by the ghost clone (see Modal's kernel) ───
     .is-closing is stamped on the clone at spawn time, never in the
     template, hence :global(). Exit keyframes start from --exit-from /
     --exit-op, the live values sampled the instant the menu was dismissed,
     so a menu closed mid-entry leaves from where it actually is. */
  .am-layer:global(.is-closing) { pointer-events: none; }
  .am-layer:global(.is-closing) .am-menu :global(*) { animation: none !important; }
  .am-layer:global(.is-closing) .am-scrim {
    animation: amScrimOut var(--exit-ms, var(--d-scrim-out, 250ms)) var(--ease-drawer) both;
  }
  .am-layer:global(.is-closing) .am-menu {
    animation: amOut 140ms var(--ease-out) both;
  }
  @keyframes amScrimOut {
    from { opacity: var(--exit-op, 1); }
    to   { opacity: 0; }
  }
  @keyframes amOut {
    from { opacity: var(--exit-op, 1); transform: var(--exit-from, translateY(0)); }
    to   { opacity: 0; transform: translateY(-4px); }
  }
  @media (max-width: 720px) {
    .am-layer:global(.is-closing).sheet .am-menu {
      animation: amSheetDown var(--exit-ms, var(--d-sheet-out, 280ms)) var(--ease-drawer) both;
    }
  }
  @keyframes amSheetDown {
    from { transform: var(--exit-from, translateY(0)); }
    to   { transform: translateY(100%); }
  }

  /* Reduced motion — no travel at all. The ghost is never staged under the
     preference, and app.css zeroes durations globally; this keeps the
     guarantee local to the layer even if one is somehow in flight. */
  @media (prefers-reduced-motion: reduce) {
    .am-menu,
    .am-scrim {
      animation-duration: 0.001ms !important;
      animation-delay: 0ms !important;
    }
  }
</style>
