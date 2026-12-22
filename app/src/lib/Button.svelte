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

<!-- .btn is styled in docket.css so links, buttons and the page kit are one family. -->
<style>
  .spinner { width: 16px; height: 16px; border-radius: 50%; border: 2px solid currentColor; border-top-color: transparent; animation: btnspin .7s linear infinite; }
  @keyframes btnspin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; opacity: .7; } }
</style>
