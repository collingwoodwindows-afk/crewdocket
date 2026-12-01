<script>
  let {
    variant = 'primary', // primary | secondary | ghost | danger
    size = 'md',         // sm | md | lg
    type = 'button',
    href = null,
    icon = null,
    iconRight = null,
    disabled = false,
    loading = false,
    full = false,
    onclick = null,
    children,
    ...rest
  } = $props();

  // "Not actionable right now" — disabled OR mid-flight. Both states must
  // read the same to assistive tech and to the keyboard.
  const isOff = $derived(disabled || loading);
</script>

{#if href && !isOff}
  <!-- A disabled <a> is the classic keyboard hole. Guarding `onclick` and
       dropping the tab stop (what this used to do) closes the keyboard and
       the primary-click routes, and leaves two open: middle-click and the
       context menu's "Open in new tab" both navigate straight off an `href`
       without ever firing a click handler. There is no attribute that
       disables a link — so a disabled one stops being a link. It renders as
       the <button> below instead: identical styling, honest semantics, no
       href in the DOM to aux-click, and the native `disabled` that a real
       button gets for free. -->
  <a
    {href}
    class="btn"
    data-variant={variant}
    data-size={size}
    class:full
    {...rest}
  >
    {#if icon}<span class="btn-ic">{@render icon()}</span>{/if}
    <span class="btn-label">{@render children?.()}</span>
    {#if iconRight}<span class="btn-ic">{@render iconRight()}</span>{/if}
  </a>
{:else}
  <button
    {type}
    class="btn"
    data-variant={variant}
    data-size={size}
    class:full
    disabled={isOff}
    aria-busy={loading ? 'true' : undefined}
    onclick={onclick}
    {...rest}
  >
    <!-- The spinner REPLACES the leading icon rather than joining it. Two
         indicators on one control is one too many, and — measured on the 33
         call sites that pass both — inserting a 14px ring plus its gap beside
         a 14px icon widened the button by 20px the instant it went busy,
         shoving every sibling in the action row sideways. Swapping keeps the
         width identical from rest to in-flight. -->
    {#if loading}<span class="spinner" aria-hidden="true"></span>
    {:else if icon}<span class="btn-ic">{@render icon()}</span>{/if}
    <span class="btn-label">{@render children?.()}</span>
    {#if iconRight}<span class="btn-ic">{@render iconRight()}</span>{/if}
  </button>
{/if}

<style>
  .btn {
    -webkit-appearance: none;
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    font-family: inherit;
    font-weight: 600;
    letter-spacing: -0.005em;
    text-decoration: none;
    cursor: pointer;
    user-select: none;
    /* CARBON: buttons are machined rectangles (10px), not pills. Pills read
       consumer-mobile; tight radii read pro tool. */
    border-radius: var(--r-md);
    border: 1px solid transparent;
    line-height: 1;
    white-space: nowrap;
    transition:
      background var(--d-fast) var(--ease-out),
      border-color var(--d-fast) var(--ease-out),
      color var(--d-fast) var(--ease-out);
    /* `box-shadow var(--d-norm)` used to be in that list. This is the most
       instanced control in the app, and the primary/secondary hover states
       step a BLUR RADIUS (0 1px 2px → 0 4px 12px -2px). A blur change cannot
       be composited: every frame of that 220ms is a full re-raster of the
       button and the pixels under it, and on a dashboard with a dozen buttons
       a cursor sweeping the row re-rasters each one in turn. The shadows
       still change on hover — they just land rather than animate, which at
       these tiny deltas is indistinguishable except in the profiler. */
  }
  /* `[aria-disabled="true"]` used to be in this selector list for the link
     branch. That branch can no longer be disabled (it renders as a button
     instead), so the selector matched nothing and only earned a compile
     warning. Native :disabled is the whole rule now. */
  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
    /* `pointer-events: none` used to be here, and it was quietly the most
       expensive line in the file. A disabled <button> already refuses click,
       keydown and focus — the browser guarantees that, so this declaration
       bought nothing for safety. What it DID buy was silence: pointer-events
       none means no hover, and no hover means the `title` never renders. Five
       call sites on the campaign send path hang their entire explanation off
       that attribute — CampaignComposer's arm button (`title={sendBlockedWhy}`),
       its danger send (`Type N to confirm`), both foreign-send guards, and
       CampaignDrill's resume — so every one of them presented as a dead dark
       button with no reason given. That is the exact shape that made two
       people press send on two devices and text 229 customers twice. The
       cursor still says not-allowed; the title now actually appears. */
  }
  /* Owned focus ring rather than inheriting the 0-specificity global one.
     Two reasons it has to live here: (1) --focus-ring is the brighter
     cobalt-2, which is what makes the ring legible when it lands 2px off a
     cobalt-filled primary button (the accent-on-accent version measured
     1.45:1 against the button it was outlining); (2) an owned rule cannot
     be knocked out by a consumer passing a class that resets `outline`. */
  .btn:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }

  /* Sizes. The icon↔label gap is part of the size, not a constant: 8px beside
     an 11px label on a 28px button is the same optical distance as ~11px
     beside a 16px label on a 44px one. A single 8px looked airy at sm and
     cramped at lg — the gap now steps with the control. */
  .btn[data-size="sm"] { padding: 6px 12px;  font-size: var(--t-xs); height: 28px; gap: 6px; }
  .btn[data-size="md"] { padding: 10px 16px; font-size: var(--t-sm); height: 36px; gap: 8px; }
  .btn[data-size="lg"] { padding: 12px 22px; font-size: var(--t-md); height: 44px; gap: 10px; }
  /* On touch devices, floor every button at 44px iOS HIG. Small buttons
     keep their visual size via padding adjustment — the height bump just
     enlarges the hit area. */
  @media (hover: none), (any-pointer: coarse) {
    .btn[data-size="sm"] { min-height: 44px; padding: 10px 14px; }
    .btn[data-size="md"] { min-height: 44px; }
  }
  /* Press feedback is a FILL step, never a transform. The rule this replaces
     was `transform: translateY(0) scale(0.97)`, which rastered the label at a
     non-integer scale for the whole duration of every press — text visibly
     SOFTENED on tap, and on touch that is the entire impression the control
     leaves. Every variant below owns an :active fill, so colour carries the
     press; this rule only makes it land on contact instead of easing in over
     --d-fast, plus a hair of dim so a variant that ever lands here without a
     fill still answers. Release runs back through the resting transition. */
  .btn:active:not(:disabled) {
    transition-duration: 0s;
    opacity: 0.92;
  }

  /* Variants — flat pro fintech style. No gradient on solid backgrounds;
     shadow does the depth lift on hover. Matches Stripe/Linear button feel. */
  /* Primary — premium cobalt with subtle vertical gradient + inner light
     highlight + signature cobalt glow on hover. The vertical gradient is
     what reads as "pressed metal" / "button hardware" instead of a flat
     fill — single most important detail to feel custom. */
  .btn[data-variant="primary"] {
    /* CARBON: solid cobalt, one inner top-light, quiet shadow. No halo.
       a11y: the fill is --accent-solid, one step deeper than the accent —
       white on #059669 was 3.68:1, under AA for a 11-16px label. See the
       token block in app.css for the measured set. */
    color: white;
    background: var(--accent-solid);
    box-shadow:
      0 1px 0 rgba(15, 23, 42, 0.216) inset,
      0 1px 2px rgba(15, 23, 42, 0.21);
    font-weight: 600;
  }
  /* Hover is a DEFINED lighter fill, not `filter: brightness()`. The filter
     was multiplying the whole surface toward 3.2:1 — a state that looks
     more prominent while reading less. This pair moves the same direction
     visually and holds 4.8:1. */
  .btn[data-variant="primary"]:hover:not(:disabled) {
    background: var(--accent-solid-hover);
    box-shadow:
      0 1px 0 rgba(15, 23, 42, 0.264) inset,
      0 4px 12px -2px rgba(5, 150, 105,0.35);
  }
  .btn[data-variant="primary"]:active:not(:disabled) {
    background: linear-gradient(180deg, var(--accent-solid) 0%, var(--accent-solid-press) 100%);
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.144) inset;
  }

  /* Secondary — glass surface, subtle inner light, lifts to a hint of
     cobalt border on hover. Premium counterpart to primary. */
  .btn[data-variant="secondary"] {
    color: var(--ink-0);
    background: var(--glass-1);
    border-color: var(--line-2);
    box-shadow: 0 1px 0 var(--edge) inset, 0 2px 6px rgba(15, 23, 42, 0.06);
  }
  .btn[data-variant="secondary"]:hover:not(:disabled) {
    background: var(--glass-2);
    border-color: var(--accent-edge);
    box-shadow:
      0 1px 0 var(--edge) inset,
      0 6px 16px rgba(15, 23, 42, 0.24),
      0 0 0 1px rgba(5, 150, 105,0.20);
    color: var(--ink-0);
  }
  .btn[data-variant="secondary"]:active:not(:disabled) {
    background: var(--glass-1);
  }

  /* Ghost — the quiet rung. At rest it is deliberately just text: that is
     what makes the three-step ladder (solid cobalt → glass + hairline →
     nothing) legible in a dark palette. What it was missing is the moment of
     becoming a control: 4% white with no edge is barely a state change on
     --bg-1, and a ghost sitting in a row beside a secondary read as a label
     you had mis-clicked. It now takes the hairline on hover, so pointing at
     it resolves it into the same object class as its neighbour. */
  .btn[data-variant="ghost"] {
    color: var(--ink-1);
    background: transparent;
    border-color: transparent;
  }
  .btn[data-variant="ghost"]:hover:not(:disabled) {
    color: var(--ink-0);
    background: rgba(15, 23, 42, 0.072);
    border-color: var(--line);
  }
  .btn[data-variant="ghost"]:active:not(:disabled) {
    background: rgba(15, 23, 42, 0.036);
  }

  /* Danger — same CARBON recipe as primary: solid fill, one inner top-light,
     quiet neutral shadow. Hover = brightness lift, never a red halo. */
  /* Same correction as primary: #e11d48 passed at rest (4.70:1) but the
     brightness hover dropped it to 4.03:1. Rest deepens one step so hover
     can still brighten and land on the old rest colour, both above AA. */
  .btn[data-variant="danger"] {
    color: white;
    background: var(--danger-solid);
    box-shadow:
      0 1px 0 rgba(15, 23, 42, 0.18) inset,
      0 1px 2px rgba(15, 23, 42, 0.21);
  }
  .btn[data-variant="danger"]:hover:not(:disabled) {
    background: var(--danger-solid-hover);
    box-shadow:
      0 1px 0 rgba(15, 23, 42, 0.216) inset,
      0 4px 12px -2px rgba(15, 23, 42, 0.27);
  }
  /* Danger had no :active of its own, so the only press feedback was the
     shared scale — the fill stayed at its rest colour while every other
     variant darkened. On the one variant where the user most wants to know
     the press registered. */
  .btn[data-variant="danger"]:active:not(:disabled) {
    background: var(--danger-solid);
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.12) inset;
  }

  .btn.full { width: 100%; }
  .btn-ic { display: inline-flex; align-items: center; }
  .btn-label { display: inline-flex; align-items: center; }
  /* Icon-only buttons pass no children. The label span then rendered as a
     zero-width flex item that STILL took the flex gap, so the glyph sat
     6-10px left of centre inside its own box. */
  .btn-label:empty { display: none; }

  .spinner {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 2px solid currentColor;
    border-top-color: transparent;
    animation: btnspin 0.7s linear infinite;
    /* No margin — the spinner sits in the icon's slot now and the flex gap
       spaces it. The old 6px margin stacked on top of the 8px gap for a
       14px trench that matched nothing else in the button. */
  }
  @keyframes btnspin { to { transform: rotate(360deg); } }
  /* Reduced motion: the global reset drops every animation to 0.001ms,
     which on an `infinite` spinner leaves a smear rather than an honest
     indicator. Stop it outright — the ring still reads as a busy marker,
     and `aria-busy` is what actually announces the state. */
  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation: none;
      opacity: 0.75;
    }
  }
  /* Press feedback is a fill (plus a 0ms paint), not a transform or an
     animation, so the global reduced-motion reset does not touch it — the
     tactile "received" cue survives vestibular-safe by construction. */
</style>
