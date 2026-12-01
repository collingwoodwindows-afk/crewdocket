<script>
  // Inline confirmation. Replaces a primary action button with a
  // "Sure? [Yes] [Cancel]" pill. Use for destructive operations.

  import { HAPTIC, haptic } from './haptics.js';

  let {
    open = $bindable(false),
    label = 'Are you sure?',
    confirmLabel = 'Yes',
    cancelLabel = 'Cancel',
    onconfirm = null,
    oncancel = null,
    danger = true
  } = $props();

  let busy = $state(false);
  let confirmEl = $state(null);
  let opener = null;
  let openerSlot = null;

  // Capture the trigger BEFORE the DOM update that removes it. Most callers
  // render `{#if !confirming}<button>{:else}<ConfirmInline>{/if}`, so by the
  // time the pill has mounted the button is already gone and
  // document.activeElement has fallen to <body> — there was nothing left to
  // hand focus back to. A pre-effect runs while the trigger is still there
  // and still focused. (Same trick Modal's exit ghost uses to clone a panel
  // that is about to be destroyed.) We also keep its parent, because that
  // is the slot the trigger gets rendered straight back into.
  $effect.pre(() => {
    if (!open) return;
    const ae = typeof document !== 'undefined' ? document.activeElement : null;
    if (ae && ae !== document.body && ae !== document.documentElement) {
      opener = ae;
      openerSlot = ae.parentElement;
    }
  });

  // Focus the confirm button the moment the pill appears: a confirmation you
  // can't answer from the keyboard isn't a confirmation, it's a mouse trap.
  $effect(() => {
    if (!confirmEl) return;
    confirmEl.focus();
  });

  function restoreFocus() {
    const el = opener;
    const slot = openerSlot;
    opener = null;
    openerSlot = null;
    if (el && el.isConnected && typeof el.focus === 'function') {
      try { el.focus(); } catch (_) {}
      return;
    }
    // The trigger did not survive — it was swapped out for this pill. It is
    // about to be swapped back into the same slot, so wait a frame for that
    // render and land on it, rather than leaving the keyboard user on <body>
    // with the next Tab starting from the top of the page.
    if (!slot || !slot.isConnected || typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => {
      const ae = document.activeElement;
      // Only if focus is still nowhere — never yank it off something the
      // user has since chosen.
      if (ae && ae !== document.body && ae !== document.documentElement) return;
      if (!slot.isConnected) return;
      const back = slot.querySelector(
        'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (back && back.getClientRects().length) { try { back.focus(); } catch (_) {} }
    });
  }

  async function confirm() {
    // Some call sites pass a literal `open={true}` and clear their own state
    // in the handler, so the pill does NOT unmount when we set open = false.
    // That left a live "Send" button sitting under the cursor for the whole
    // await — and a second click sent the same SMS twice.
    if (busy) return;
    busy = true;
    open = false;
    // This pill is the last gate before money moves or a text goes out, and
    // on a phone the toast that follows is often behind the keyboard. The
    // commit tick is the confirmation the thumb actually gets.
    haptic(HAPTIC.commit);
    try {
      await onconfirm?.();
    } finally {
      busy = false;
      restoreFocus();
    }
  }
  function cancel() {
    if (busy) return;
    open = false;
    oncancel?.();
    restoreFocus();
  }
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions a11y_no_static_element_interactions -->
  <span class="ci" class:danger class:busy role="group" aria-label={label} onkeydown={onKey}>
    <span class="ci-label">{label}</span>
    <button
      bind:this={confirmEl}
      class="ci-btn"
      data-tone={danger ? 'danger' : 'go'}
      type="button"
      disabled={busy}
      onclick={confirm}
    >{confirmLabel}</button>
    <button class="ci-btn ci-cancel" type="button" disabled={busy} onclick={cancel}>{cancelLabel}</button>
  </span>
{/if}

<style>
  .ci {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px 4px 12px;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: rgba(15, 23, 42, 0.048);
    font-size: var(--t-xs);
    animation: ciIn var(--d-norm) var(--ease-spring);
  }
  .ci.danger { background: rgba(248,113,113,0.08); border-color: rgba(248,113,113,0.30); }
  .ci-label { font-weight: 600; color: var(--ink-1); padding-right: 4px; }
  .ci.danger .ci-label { color: var(--negative); }

  .ci-btn {
    appearance: none;
    background: rgba(15, 23, 42, 0.072);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    padding: 4px 12px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    /* Was `transition: all` — which animates layout properties too, and
       makes every future style change on this button a performance guess. */
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  /* CARBON: solid fills, no gradients. The commit button was a two-stop
     vertical gradient that lifted 1px on hover — the loudest thing on any
     screen it appeared on, for the action we least want fired by reflex.
     Flat --danger-2 also clears 4.5:1 against its white label, which the
     lighter --danger top stop did not. */
  .ci-btn[data-tone="danger"] {
    color: white;
    background: var(--danger-2);
    border-color: transparent;
  }
  .ci-btn[data-tone="danger"]:hover { background: color-mix(in srgb, var(--danger-2) 84%, white); }
  /* Non-destructive commit (send / go). --accent-solid, not --cwc-cobalt:
     the brand blue is a rail-and-dot colour and only clears ~3.5:1 under a
     white label. --accent-solid exists for exactly this case. */
  .ci-btn[data-tone="go"] {
    color: white;
    background: var(--accent-solid);
    border-color: transparent;
  }
  .ci-btn[data-tone="go"]:hover { background: color-mix(in srgb, var(--accent-solid) 86%, white); }
  .ci-cancel:hover { background: rgba(15, 23, 42, 0.12); }
  /* --focus-ring, the same token every other layer's controls use.
     --accent-edge is a 0.38-alpha hairline colour — as a focus ring on a
     tinted danger pill it was the faintest ring in the overlay family, on
     the one control that deletes things. */
  .ci-btn:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 2px;
  }
  .ci-btn:disabled { cursor: default; opacity: 0.55; }
  .ci.busy { opacity: 0.75; }

  /* No local reduced-motion override needed — app.css zeroes animation
     duration and delay globally under the preference. */
  @keyframes ciIn {
    from { opacity: 0; transform: scale(0.9); }
    to   { opacity: 1; transform: scale(1); }
  }

  /* Phones: the confirm pill is the last gate before money moves or a text
     goes out — its buttons must not be 26px tall. */
  /* The question on its own line, then two equal buttons — Cancel on the
     left, the commit on the right, the order every phone sheet uses. Wrapped
     inline, the commit sat beside the question and Cancel fell to a line of
     its own. */
  @media (max-width: 720px) {
    .ci { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px; width: 100%; box-sizing: border-box; }
    .ci-label { flex: 1 1 100%; padding: 2px 2px 0; }
    .ci-btn { flex: 1 1 0; padding: 10px 16px; min-height: 44px; }
    .ci-cancel { order: 1; }
    .ci-btn:not(.ci-cancel) { order: 2; }
  }
</style>
