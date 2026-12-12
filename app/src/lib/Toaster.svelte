<script>
  import { toasts, dismiss, toast } from './toast.svelte.js';
  // firestore.js imports toast.svelte.js, not this component, so this edge
  // closes no cycle: the error voice is one module, and the row that offers
  // Undo speaks it when the undo itself fails.
  import { actionFailed } from './firestore.js';
  import { fade } from 'svelte/transition';
  import Icon from './Icon.svelte';
  // ─── Above every sheet ─── app.css gives every child of <body> its own
  // stacking context at z 1, and the app mounts inside one of them; sheets and
  // drills reparent themselves to <body> and open at z 1000. A toast left in
  // the app's own context — whatever its z-index said — painted UNDER every
  // open sheet, so on a phone, where a drill is a full-screen sheet, 'Marked
  // done', 'Copied' and 'Sent' were never seen. The toaster now moves to
  // <body> at mount, the same way a sheet does (Modal.svelte's portal — copied
  // rather than imported, because this component rides the boot chunk and
  // Modal does not). DOM moves; state and scoped styles ride on the node.
  function portal(node) {
    try { if (document.body && node.parentNode !== document.body) document.body.appendChild(node); } catch (_) {}
    // ─── Above the keyboard ─── on an iPhone the on-screen keyboard shrinks
    // the visual viewport but not the layout viewport, so a fixed element at
    // the bottom of the layout sits BEHIND the keyboard. A confirmation for
    // the text you just sent was landing exactly there. The lift is measured
    // from the visual viewport (the same reading Comms' keyboardInset takes)
    // and applied here, so every page's toasts clear the keyboard, not only
    // the pages that carry that action. Android resizes the layout viewport
    // itself, and the lift reads zero there.
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    let raf = 0, applied = -1;
    const write = (px) => { if (px === applied) return; applied = px; node.style.setProperty('--kb', px + 'px'); };
    const measure = () => {
      raf = 0;
      if (!vv || vv.scale > 1.05) return write(0);
      const hidden = Math.round(window.innerHeight - vv.height - vv.offsetTop);
      write(hidden >= 100 ? hidden : 0);
    };
    const onChange = () => { if (!raf) raf = requestAnimationFrame(measure); };
    try { vv?.addEventListener('resize', onChange); vv?.addEventListener('scroll', onChange); } catch (_) {}
    onChange();   // the keyboard may already be up when the first toast mounts
    return {
      destroy() {
        try { vv?.removeEventListener('resize', onChange); vv?.removeEventListener('scroll', onChange); } catch (_) {}
        if (raf) cancelAnimationFrame(raf);
        try { node.remove(); } catch (_) {}
      }
    };
  }
  // WHY AN out: TRANSITION AND NOT A CSS ANIMATION. There was no exit at all:
  // the row entered on a keyframe and then disappeared on a single frame,
  // because dismissing removes it from the `toasts` store and Svelte deletes
  // the element in that same flush. CSS cannot animate a node that is already
  // gone; only a Svelte transition holds it long enough. So a tap the user
  // made — Dismiss — looked like the toast blinking out, and a timeout looked
  // like a rendering fault. Opacity only, no travel: the stack is
  // column-reverse and the rows below are already sliding up on .toast's own
  // transform transition; a leaver that also moved would cross them.
  // Duration is read live rather than captured at module load so a mid-session
  // OS change is honoured on the next dismissal, and app.css's global
  // reduced-motion block cannot reach a JS-driven transition — this is the
  // gate.
  const OUT_MS = 160;
  function outMs() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : OUT_MS; }
    catch (_) { return OUT_MS; }
  }

  // Screen-reader announcement is split off from the visual stack on purpose.
  // The old markup made the visual container itself `aria-live="polite"`,
  // which (a) announced failures at the same politeness as "Saved", so a lost
  // write waited behind whatever was being read, and (b) re-read the Retry
  // and Dismiss buttons as part of the announcement. Two dedicated, clipped
  // regions fix both: failures interrupt, confirmations wait their turn, and
  // the buttons stay ordinarily reachable in the visual stack.
  const urgent = $derived(toasts.filter((t) => t.assertive));
  const calm   = $derived(toasts.filter((t) => !t.assertive));

  // What a screen reader hears. The visual row states scope twice over — a
  // "×3" pill and a "+2 more" rail — and neither of those is text a reader
  // announces, so a collapsed burst was being read out as ONE failure. Spell
  // the scope, and say what tapping the row does when it does something.
  function spoken(t) {
    let s = t.message;
    if (t.count > 1) s += ` (${t.count} times)`;
    if (t.overflow > 0) s += `, and ${t.overflow} more`;
    // A message that already ends a sentence ("Keep $180 as your price?")
    // must not get a second stop: it was read out as "price?. Save price".
    const stop = /[.?!…]$/.test(s.trim()) ? ' ' : '. ';
    if (t.action && t.actionLabel) s += `${stop}${t.actionLabel} available.`;
    else if (t.onclick) s += `${stop}Activate to open.`;
    return s;
  }

  // Every Dismiss button on screen used to be called just "Dismiss" — with
  // four rows up, a reader heard four identical buttons and no way to tell
  // which failure each one erased.
  function dismissLabel(t) {
    const m = String(t.message || '');
    return 'Dismiss: ' + (m.length > 60 ? m.slice(0, 57).trimEnd() + '…' : m);
  }

  // Retry is awaited: the toast only clears if the write actually lands.
  // A failed retry leaves it up — firestore.js folds the fresh failure back
  // onto this same toast (bumping its count), so the crew sees the attempt
  // didn't take instead of watching the evidence disappear.
  //
  // An Undo that fails used to be silent here: the row stayed up, the button
  // came back, and nothing said why. Now the failure is explained in the one
  // app voice, naming the verb the row was offering (`undoVerb`, set by
  // toast.undo). A restore that already toasted its own failure marks the
  // error `toasted` before rethrowing, and is not explained twice.
  async function runAction(t) {
    if (t.busy || !t.action) return;
    t.busy = true;
    try {
      await t.action();
      dismiss(t.id);
    } catch (e) {
      console.error('[toast] action failed', e);
      if (!e?.toasted) {
        const verb = t.undoVerb || (t.actionLabel === 'Undo' ? 'put that back' : 'finish that');
        toast.error(actionFailed(verb, e));
      }
    } finally {
      t.busy = false;
    }
  }

  function runOnClick(t) {
    if (t.onclick) {
      try { t.onclick(); } catch (e) { console.error('[toast] onclick handler threw', e); }
    }
    dismiss(t.id);
  }
</script>

<!-- Clipped live regions — text only, no controls. -->
<div class="toast-sr" aria-live="assertive" aria-atomic="false">
  {#each urgent as t (t.id)}<div>{spoken(t)}</div>{/each}
</div>
<div class="toast-sr" aria-live="polite" aria-atomic="false">
  {#each calm as t (t.id)}<div>{spoken(t)}</div>{/each}
</div>

{#snippet body(t)}
  <span class="toast-icon">
    {#if t.icon}<Icon name={t.icon} size={16} />
    {:else if t.type === 'success'}<Icon name="check-circle" size={16} />
    {:else if t.type === 'error'}<Icon name="bell" size={16} />
    {:else if t.type === 'warn'}<Icon name="bell" size={16} />
    {:else}<Icon name="info" size={16} />
    {/if}
  </span>
  <span class="toast-msg">{t.message}</span>
  {#if t.count > 1}<span class="toast-count">×{t.count}</span>{/if}
  {#if t.overflow > 0}<span class="toast-more">+{t.overflow} more</span>{/if}
{/snippet}

<div class="toaster" role="region" aria-label="Notifications" use:portal>
  {#each toasts as t (t.id)}
    <!-- data-sticky: this one never times out, because the UI is still
         showing an optimistic result that did not persist. -->
    <div class="toast" data-type={t.type} data-sticky={t.duration === 0 ? 'true' : null} out:fade={{ duration: outMs() }}>
      {#if t.onclick}
        <button class="toast-body" type="button" onclick={() => runOnClick(t)}>
          {@render body(t)}
        </button>
      {:else}
        <!-- No handler = not a button. Tapping the message used to dismiss
             the toast, which on a phone meant a thumb could wipe out an
             unacknowledged failure by accident. Dismissal is the × now. -->
        <div class="toast-body toast-body-static">
          {@render body(t)}
        </div>
      {/if}
      {#if t.actionLabel && t.action}
        <button
          class="toast-action"
          type="button"
          disabled={t.busy}
          onclick={() => runAction(t)}
        >
          {t.busy ? (t.busyLabel || 'Retrying…') : t.actionLabel}
        </button>
      {/if}
      <button class="toast-close" type="button" aria-label={dismissLabel(t)} onclick={() => dismiss(t.id)}><Icon name="close" size={11} /></button>
    </div>
  {/each}
</div>

<style>
  /* Clipped, not display:none — hidden content is not announced. */
  .toast-sr {
    position: absolute;
    width: 1px; height: 1px;
    margin: -1px; padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  /* --z-toast (1200) is the top of the overlay ladder bar the command
     palette: modals 1000, ActionMenu 1050, money/compose overlays 1100. A
     sticky failure therefore cannot end up behind the sheet that caused it.
     Reparented to <body> (see portal above), so it shares the sheets' own
     stacking context and no ancestor can re-anchor or bury it. --kb is the
     on-screen keyboard's height on an iPhone, zero elsewhere. */
  /* Spans the screen and centres its toasts. It used to sit at left:50% and
     shift back by half its width — which also capped its width at HALF the
     screen (an absolutely placed box with only `left` set can't grow past
     the space to its right): ~195px on a phone, so a toast with a button
     squeezed its sentence into a one-letter column. */
  .toaster {
    position: fixed;
    bottom: calc(var(--s-5) + var(--kb, 0px) + env(safe-area-inset-bottom));
    left: max(16px, env(safe-area-inset-left, 0px));
    right: max(16px, env(safe-area-inset-right, 0px));
    z-index: var(--z-toast);
    display: flex;
    flex-direction: column-reverse;
    align-items: center;
    gap: var(--s-2);
    pointer-events: none;
  }
  /* Lift above the mobile bottom-nav so toasts aren't hidden by it — THE
     clearance formula (tab-bar height + safe area + one step of air), at
     the breakpoint where the bar appears. Was a hand-guessed 80px. */
  @media (max-width: 960px) {
    .toaster {
      bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px) + var(--s-3));
      gap: 12px;
    }
    /* Keyboard up: the bottom half of the screen belongs to the keyboard,
       and the stack was rendering behind it — a "send failed" toast that
       nobody can see is worse than no toast at all. Move the whole stack
       to the top edge, clear of the topbar. Top placement, not --comms-kb
       math: that variable only lives while the Comms keyboard watcher is
       running, and toasts fire app-wide.
       `column-reverse` still puts the NEWEST row nearest the anchor, so
       the freshest failure is the one against the top edge.
       Gated to the phone band: body.kb-open is set by any editable focus,
       including a desktop mouse clicking a search field. */
    :global(body.kb-open) .toaster {
      top: calc(env(safe-area-inset-top, 0px) + 54px);
      bottom: auto;
    }
    /* A phone conversation hides the tab bar and puts the composer on the
       bottom edge, so the bottom anchor landed ON the composer and covered
       the draft a toast had just written ("Booked · Open job" over "Hi
       Wendy, you're booked…"). Same move as the keyboard: top edge, under
       the conversation header. */
    :global(body.comms-convo) .toaster {
      top: calc(env(safe-area-inset-top, 0px) + 64px);
      bottom: auto;
    }
  }
  /* CARBON: flat near-opaque neutral fill — no blur (invisible at this
     alpha, and blur + the entry transform re-filters every frame), one
     real drop shadow (toasts are overlays). Tone is stated once, by the
     icon. */
  .toast {
    pointer-events: auto;
    /* Solid: at 0.96 the row under a toast still read through it. */
    background: var(--v2-bg, #fff);
    border: 1px solid var(--v2-line-2, rgba(15,23,42,.13));
    border-radius: 14px;
    color: var(--v2-ink, #0F172A);
    padding: 4px 6px 4px 4px;
    box-shadow: 0 1px 2px rgba(15,23,42,.06), 0 16px 40px -12px rgba(15,23,42,.22);
    display: flex;
    align-items: center;
    gap: 4px;
    animation: toastIn 280ms var(--ease-spring);
    /* The stack's own left/right already clear the safe-area insets (a
       landscape notch), so a toast just fills up to 460px of it. */
    max-width: min(100%, 460px);
    position: relative;
    transition: transform var(--d-fast) var(--ease-out);
  }
  /* A failure that's still standing gets a firmer edge — the same hairline
     language, one step up. No glow, no colour wash. */
  .toast[data-sticky="true"] { border-color: var(--line-3); }

  .toast-body {
    appearance: none; background: none; border: none; color: inherit;
    font: inherit; font-size: var(--t-sm); font-weight: 500;
    display: flex; align-items: center; gap: var(--s-3);
    padding: 6px 8px; cursor: pointer;
    /* Shrinkable so a full sentence wraps inside the toast instead of
       shoving Retry off the edge on a 375px screen. */
    flex: 1 1 auto; min-width: 0;
    text-align: left;
  }
  .toast-body-static { cursor: default; }
  /* Phones: the message row is itself the primary target on a tappable
     toast (open the thread), so it carries the 44px minimum rather than
     relying on whatever the copy happens to wrap to. */
  @media (max-width: 960px) {
    .toast-body { min-height: 44px; }
  }

  .toast-action {
    appearance: none; flex: none;
    background: rgba(15, 23, 42, 0.096); border: 1px solid var(--line-2);
    color: var(--cwc-cobalt-2); font: inherit; font-size: var(--t-xs); font-weight: 600;
    padding: 5px 12px; border-radius: var(--r-md); cursor: pointer;
    position: relative;
    /* Wins the overlap with the close button's own expanded target below.
       Both pseudo-targets grow past their glyphs to reach 44px and they meet
       in a ~14px seam; without this the later-in-DOM close took the seam, so
       a thumb landing on the right edge of "Retry" dismissed the failure
       instead of retrying it. */
    z-index: 1;
    transition: color var(--d-fast) var(--ease-out),
                background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out);
  }
  .toast-action:hover:not(:disabled) { color: var(--ink-0); background: var(--accent-fill); border-color: var(--accent-edge); }
  .toast-action:active:not(:disabled) { transition-duration: 0s; color: var(--ink-0); background: var(--accent-edge); }
  .toast-action:disabled { color: var(--ink-3); cursor: default; }
  /* 44px touch target without inflating the pill — same idiom as the close.
     The inset used to be -8px top/bottom, which on an --t-xs pill with 5px
     of padding measured ~41px: SIX PIXELS SHORT, on the Retry that puts a
     lost write back. The close button beside it was already getting the full
     44 (-10px, below), so the two neighbours were being held to different
     bars. Pinning the height explicitly instead of guessing from padding is
     the only version of this that cannot drift when the type scale moves. */
  .toast-action::after {
    content: '';
    position: absolute;
    left: -4px; right: -4px;
    top: 50%; height: 44px;
    transform: translateY(-50%);
  }

  /* No hover lift. A toast is already moving (it flies in and out); adding a
     second, contrary motion under the cursor made the one control on it —
     the undo/action button — a moving target. */
  .toast[data-type="success"] .toast-icon { color: var(--green); }
  .toast[data-type="error"]   .toast-icon { color: var(--red); }
  .toast[data-type="warn"]    .toast-icon { color: var(--amber); }
  .toast[data-type="info"]    .toast-icon { color: var(--indigo-2); }

  .toast-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  /* Sentences wrap — never truncate a failure message. A rail on the measure
     keeps the line length readable instead of letting it run the full width. */
  .toast-msg {
    line-height: 1.35;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* Collapsed duplicates. Quiet — it's a footnote on the message, not a
     number worth reading first. */
  .toast-count {
    flex: none;
    font-size: var(--t-xs);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--ink-3);
  }
  /* OTHER events merged into this row. Says the stack is standing in for
     more than it shows, in the same quiet register as the count. */
  .toast-more {
    flex: none;
    font-size: var(--t-xs);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .toast-close {
    appearance: none; background: none; border: none;
    width: 24px;
    height: 24px;
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
    color: var(--ink-3);
    cursor: pointer;
    position: relative;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  /* 44px touch target (toasts show above the thumb zone on phones) without
     inflating the 24px visual glyph. Asymmetric: it reaches further right,
     into the toast's own padding and the screen edge beyond it, and barely
     left, where the Retry pill lives. */
  .toast-close::after {
    content: '';
    position: absolute;
    inset: -10px -12px -10px -6px;
  }
  .toast-close:hover {
    color: var(--ink-0);
    background: rgba(15, 23, 42, 0.072);
  }

  @keyframes toastIn {
    from { opacity: 0; transform: translateY(8px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  /* THE EXIT. There wasn't one: toasts flew in and then vanished on a single
     frame, so a dismiss — a tap the user MADE — read as the row blinking out
     of existence, and an auto-timeout looked like a glitch. A Svelte `out:`
     transition is what actually holds the node long enough to animate it
     (removing it from the store deletes the element immediately), so the fade
     lives on the markup as out:fade and this class is its resting state. The
     stack itself is column-reverse flex, so the survivors slide up on their
     own `transform` transition instead of jumping. */
  .toast { will-change: opacity, transform; }
  /* The entry slide is decoration; the row appearing is the message. */
  @media (prefers-reduced-motion: reduce) {
    .toast { animation: none; }
    /* The hover-lift override that used to sit here has nothing left to
       override — the lift is gone at every setting, not just this one. */
  }
</style>
