<script>
  // Tiny "Who collected the cash?" overlay. Used inline by any place we
  // mark a job/invoice paid via cash. Picks a cleaner name → fires onpick.
  //
  // Usage:
  //   <CashCollectorPicker bind:open onpick={(name) => markPaid('cash', { cashCollector: name })} suggested={job.cleaner} />
  //
  // `amount` + `clientName` are OPTIONAL context: when a call site passes
  // them the header asks "Who collected the $220?" with the client named
  // under it, so the person tapping is confirming a specific handful of
  // cash, not an abstract attribution. Both degrade to nothing — a call
  // site that passes neither renders exactly the sheet it always did.

  import { store } from './store.svelte.js';
  import Icon from './Icon.svelte';
  import { haptic, HAPTIC } from './haptics.js';
  import { colorFor, initials, money } from './format.js';
  import { normCleaner, CLEANER_PCT, SALES_PCT } from './pay.js';
  // The overlay kernel — one scroll-lock census, one Escape stack, one Tab
  // trap, one exit ghost, shared with Modal and every other layer.
  import {
    acquireSheet, isTopSheet, trapTab, focusInto, restoreFocus, portal, spawnSheetGhost,
    sheetDrag
  } from './Modal.svelte';

  let {
    open = $bindable(false),
    suggested = '',
    amount = null,      // optional: the cash figure being attributed (dollars)
    clientName = '',    // optional: whose job/invoice the cash came from
    oncancel = null,
    onpick
  } = $props();

  // Guarded: only a real positive number makes it into the header — a call
  // site passing 0 / null / NaN gets the plain "Who collected?" question.
  const amtNum = $derived(Number(amount) || 0);
  const client = $derived(String(clientName || '').trim());

  // Recall who collected cash last time — cash runs tend to streak with the
  // same person, so they bubble up right after the job's own cleaner.
  const LAST_KEY = 'v2.cash.lastCollector';
  let lastCollector = $state('');
  $effect(() => {
    if (!open) return;
    try { lastCollector = localStorage.getItem(LAST_KEY) || ''; } catch (_) {}
  });

  // Build the collector roster. Sources, in priority order:
  //   1. The canonical PAY roster — everyone the business can owe money to:
  //      cleaners (CLEANER_PCT) AND salespeople (SALES_PCT). This is what
  //      makes Ian selectable. Ian is sales-only (CLEANER_PCT.ian === 0 —
  //      "Ian doesn't clean, he sells"), so he's never a j.cleaner and the
  //      old "distinct j.cleaner values" source silently excluded him. Sam
  //      couldn't record that Ian drove out after a job and pocketed the
  //      client's cash. The pay math already handles it — computeSalesStats
  //      subtracts cashCollected from Ian's netOwed — but only once cash can
  //      actually be attributed to him here.
  //   2. Any cleaner name present in real job data but missing from the
  //      constant (legacy / one-off crew), so nobody who's worked vanishes.
  //   3. Sam (owner) always.
  // normCleaner folds legacy Sam aliases ('Me (Owner)' / 'Me' / 'Owner') into
  // one 'sam' key so he shows as a single row.
  const cleaners = $derived.by(() => {
    const seen = new Set();
    const out = [];
    const add = (raw) => {
      const key = normCleaner(raw);
      if (!key || seen.has(key)) return;
      seen.add(key);
      // Display label: capitalize first letter (matches Crew page convention)
      out.push(key.charAt(0).toUpperCase() + key.slice(1));
    };
    for (const k of Object.keys(CLEANER_PCT)) add(k);   // cleaners (+ Ian @ 0)
    for (const k of Object.keys(SALES_PCT))   add(k);   // salespeople (Ian)
    for (const j of store.jobs || [])         add(j.cleaner); // legacy crew
    add('sam');                                          // owner always
    out.sort((a, b) => a.localeCompare(b));
    // Move suggested (the cleaner on this job) to the front, then the most
    // recent collector right behind them.
    const front = (raw, pos) => {
      if (!raw) return;
      const key = normCleaner(raw);
      const i = out.findIndex(n => normCleaner(n) === key);
      if (i >= 0 && i !== pos) {
        const picked = out[i];
        out.splice(i, 1);
        out.splice(pos, 0, picked);
      }
    };
    front(suggested, 0);
    if (!suggested || normCleaner(lastCollector) !== normCleaner(suggested)) {
      front(lastCollector, suggested ? 1 : 0);
    }
    return out;
  });

  // The roster is built from canonical lowercase keys and rendered
  // capitalised, while `suggested` arrives raw off j.cleaner — which is
  // 'duk' in some rows, 'Duk' in others and 'Me (Owner)' for Sam. Comparing
  // the rendered label to the raw prop meant the "on this job" tag (and the
  // cobalt rail marking the safe default) silently vanished for exactly the
  // rows where picking wrong is easiest. Compare normalised keys, like every
  // other identity test in the app.
  const suggestedKey = $derived(normCleaner(suggested));
  function isSuggested(name) {
    return !!suggestedKey && normCleaner(name) === suggestedKey;
  }

  function isRecent(name) {
    if (!lastCollector) return false;
    const k = normCleaner(name);
    if (isSuggested(name)) return false;
    return normCleaner(lastCollector) === k;
  }

  // Role hint shown beside sales-only crew (e.g. Ian) so it's obvious why a
  // non-cleaner is offered in a "who collected the cash?" list. Suppressed for
  // the suggested cleaner, which already carries the "on this job" tag.
  function roleHint(name) {
    const k = normCleaner(name);
    const isSales   = !!SALES_PCT[k];
    const isCleaner = (CLEANER_PCT[k] || 0) > 0;
    return (isSales && !isCleaner) ? 'sales' : '';
  }

  let modalEl = $state(null);
  let overlayEl = $state(null);
  let lastFocused = null;
  let sheetToken = null;
  let bodyScroll = 0;

  // Non-reactive mirror of the overlay node, so the exit can still be
  // staged from a teardown after bind:this has nulled it.
  let liveOverlay = null;
  $effect(() => { if (overlayEl) liveOverlay = overlayEl; });

  function pick(name) {
    haptic(HAPTIC.commit);
    if (name) { try { localStorage.setItem(LAST_KEY, name); } catch (_) {} }
    open = false;
    onpick?.(name);
  }
  function cancel() {
    open = false;
    oncancel?.();
  }

  // Esc closes; Tab cycles focus within the sheet — both from the kernel,
  // so this layer behaves identically to Modal and the payout sheet.
  function onKey(e) {
    if (!open) return;
    // Only the topmost layer reacts. This picker opens over job and invoice
    // drills; without the check one Escape dismissed both.
    if (!isTopSheet(sheetToken)) return;
    if (e.key === 'Escape') { cancel(); return; }
    if (e.key === 'Tab') trapTab(e, modalEl);
  }

  // Registration + listener live and die with the sheet.
  //
  // The scroll lock used to be a direct write to
  // document.documentElement.style.overflow here, while Modal managed the
  // same property with a counter — so closing this picker over an open
  // drill unlocked the page underneath it. acquireSheet() takes a ticket
  // from that one counter instead.
  $effect(() => {
    if (!open || typeof window === 'undefined') return;
    // onBack hands the kernel the SAME cancel() the × runs: as a bottom sheet
    // this IS the screen, so the hardware Back has to dismiss it rather than
    // walk off the page behind it. The kernel stacks its entry above whatever
    // the drill underneath parked, so one press closes exactly one layer.
    // UNVERIFIED-ON-DEVICE.
    const sheet = acquireSheet({ onBack: cancel });
    sheetToken = sheet.token;
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      sheetToken = null;
      sheet.release();
    };
  });

  // Focus moves INTO the sheet on open (the close × — first reachable
  // control) and back to the trigger on close.
  $effect(() => {
    if (typeof document === 'undefined') return;
    if (open) {
      lastFocused = document.activeElement;
      focusInto(modalEl, { preferField: false });
    } else {
      restoreFocus(lastFocused);
    }
  });

  // Exit ghost — the same clone-and-play mechanism every other layer uses.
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
    dropGhost = spawnSheetGhost(liveOverlay, { scrollTop: bodyScroll });
  });
</script>

{#if open}
  <!-- Portalled to <body>: position:fixed is measured against the nearest
       transformed ancestor, and this picker is mounted from inside drills
       and table rows that animate. -->
  <div
    bind:this={overlayEl}
    class="ccp-backdrop"
    data-ovl="root"
    use:portal
    use:sheetDrag={{ isTop: () => isTopSheet(sheetToken), onCommit: cancel }}
    onclick={(e) => { if (e.target === e.currentTarget || e.target.dataset?.ovl === 'scrim') cancel(); }}
    role="presentation"
  >
    <!-- Scrim is a SIBLING of the panel — the panel travels at full
         opacity while the dark fades independently. -->
    <div class="ccp-scrim" data-ovl="scrim" aria-hidden="true"></div>
    <div bind:this={modalEl} class="ccp-modal" data-ovl="panel" role="dialog" aria-modal="true" aria-label="Who collected the cash?" tabindex="-1">
      <header class="ccp-head">
        <div class="ccp-head-text">
          <p class="ccp-eyebrow"><Icon name="dollar" size={10} /> Cash payment</p>
          <!-- The amount rides in the question itself — "Who collected the
               $220?" is a confirmable fact; "Who collected?" is a quiz.
               Renders as the plain question when no amount was passed. -->
          <h3>Who collected{amtNum > 0 ? ' the ' + money(amtNum) : ''}?</h3>
          {#if client}<p class="ccp-client">Cash from {client}</p>{/if}
        </div>
        <button class="ccp-close" type="button" onclick={cancel} aria-label="Close" title="Close (Esc)"><Icon name="close" size={14} /></button>
      </header>
      <div class="ccp-body" data-ovl="body" onscroll={(e) => { bodyScroll = e.currentTarget.scrollTop; }}>
        <div class="ccp-options">
        {#each cleaners as name (name)}
          {@const onJob  = isSuggested(name)}
          {@const hint   = roleHint(name)}
          {@const recent = isRecent(name)}
          <button class="ccp-option" class:suggested={onJob} type="button" onclick={() => pick(name)}>
            <span class="ccp-avatar" style="background: {colorFor(name)}" aria-hidden="true">{initials(name)}</span>
            <span class="ccp-name">{name}</span>
            {#if onJob || hint || recent}
              <!-- Tags are additive now. Previously an {:else if} chain meant
                   Ian, who is always tagged "sales", could never also show
                   "recent" — the one hint that would have surfaced him as the
                   likely collector on a cash run. -->
              <span class="ccp-tags">
                {#if onJob}<span class="ccp-tag">on this job</span>{/if}
                {#if hint}<span class="ccp-tag ccp-tag-quiet">{hint}</span>{/if}
                {#if recent}<span class="ccp-tag ccp-tag-quiet">recent</span>{/if}
              </span>
            {/if}
          </button>
        {/each}
        </div>
      </div>
      <footer class="ccp-foot">
        <!-- Skipping is what creates the cash-orphan pile the Crew page has a
             whole radar panel for, so it says what it costs instead of
             reading like a neutral "not now". -->
        <button class="ccp-skip" type="button" onclick={() => pick('')}>Skip — nobody's pay gets credited</button>
      </footer>
    </div>
  </div>
{/if}

<style>
  /* ─── House overlay vocabulary ───
     Identical to Modal and the payout sheet: same scrim colour and curve,
     same flat elevated fill, same hairline, same 14px radius, same neutral
     drop shadow, same 280ms entry. */
  .ccp-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-overlay-action);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--s-5);
    padding-bottom: max(var(--s-5), env(safe-area-inset-bottom));
    --ease-drawer: var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
  }
  .ccp-scrim {
    position: absolute;
    inset: 0;
    background: rgba(7, 7, 10, 0.72);
    animation: ccpScrimIn 280ms var(--ease-out) both;
  }
  @keyframes ccpScrimIn { from { opacity: 0; } to { opacity: 1; } }

  .ccp-modal {
    position: relative;
    width: 100%;
    max-width: 420px;
    max-height: calc(100dvh - var(--s-6));
    background: var(--surface-overlay, var(--panel-fill));
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: 0 32px 90px rgba(0,0,0,0.66), 0 10px 30px rgba(0,0,0,0.42);
    display: flex;
    flex-direction: column;
    min-height: 0;
    animation: ccpIn 280ms var(--ease-out);
  }
  @keyframes ccpIn { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }

  /* ─── Exit — played by the ghost clone (see Modal's kernel) ───
     Starts from --exit-from / --exit-op, the live values sampled at the
     moment of dismissal. */
  .ccp-backdrop:global(.is-closing) { pointer-events: none; }
  .ccp-backdrop:global(.is-closing) .ccp-modal :global(*) { animation: none !important; }
  .ccp-backdrop:global(.is-closing) .ccp-scrim {
    animation: ccpScrimOut 200ms var(--ease-out) both;
  }
  .ccp-backdrop:global(.is-closing) .ccp-modal {
    animation: ccpOut 200ms var(--ease-in-out, cubic-bezier(0.77, 0, 0.175, 1)) both;
  }
  @keyframes ccpScrimOut {
    from { opacity: var(--exit-op, 1); }
    to   { opacity: 0; }
  }
  @keyframes ccpOut {
    from { opacity: var(--exit-op, 1); transform: var(--exit-from, translateY(0) scale(1)); }
    to   { opacity: 0; transform: translateY(6px) scale(0.98); }
  }

  .ccp-head {
    padding: var(--s-4) var(--s-5);
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--s-3);
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .ccp-head-text { min-width: 0; }
  /* Optional client context under the question — quiet ink-3 label, one
     truncation rail so a long client name yields before the close ×. */
  .ccp-client {
    margin: 3px 0 0;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ccp-head h3 {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ccp-eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
    margin: 0;
  }
  .ccp-head h3 { margin: 4px 0 0; font-size: var(--t-lg); }
  .ccp-close {
    appearance: none;
    flex: none;
    width: 30px; height: 30px;
    border-radius: 50%;
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--line);
    color: var(--ink-2);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .ccp-close:hover { color: var(--ink-0); background: rgba(255,255,255,0.10); }

  .ccp-body {
    padding: var(--s-3) var(--s-4);
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-height: 0;
    max-height: 60vh;
    overflow-y: auto;
    /* Keeps a flick at the end of the list from scrolling the page behind
       the sheet on iOS. */
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
  .ccp-options { display: contents; }
  .ccp-option {
    appearance: none;
    background: rgba(255,255,255,0.02);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: inherit;
    text-align: left;
    cursor: pointer;
    display: grid;
    grid-template-columns: 32px minmax(0, 1fr) auto;
    gap: 12px;
    align-items: center;
    padding: 10px 12px;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  /* CARBON: hover is a fill + hairline step, not a lift. */
  .ccp-option:hover { background: var(--accent-fill); border-color: var(--accent-edge); }
  /* Keyboard users had no visible target at all here — a money attribution
     screen is the last place to lose the focus ring. */
  .ccp-option:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* The job's own cleaner is the safe default. It leads by ORDER — the list
     puts it first — and by its hairline stepping up, not by a cobalt edge. */
  .ccp-option.suggested { border-color: var(--line-2); }
  .ccp-avatar {
    width: 32px; height: 32px;
    border-radius: 8px;
    color: white;
    font-weight: 600;
    font-size: var(--t-xs);
    display: flex;
    align-items: center;
    justify-content: center;
    letter-spacing: 0.02em;
  }
  .ccp-name {
    font-size: var(--t-sm);
    font-weight: 600;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ccp-tags { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }
  .ccp-tag {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    background: transparent;
    border: none;
    padding: 2px 0;
    border-radius: 0;
    text-transform: none;
    letter-spacing: 0.01em;
  }
  /* Quiet context tags ("recent", "sales") — neutral, so only the job's own
     cleaner carries the green "on this job" tone. */
  .ccp-tag-quiet {
    color: var(--ink-3);
    background: rgba(255,255,255,0.05);
    border-color: var(--line);
  }

  .ccp-foot {
    padding: var(--s-3) var(--s-4);
    border-top: 1px solid var(--line);
    text-align: center;
    flex: none;
  }
  .ccp-skip {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-3);
    cursor: pointer;
    font: inherit;
    font-size: var(--t-xs);
    text-decoration: underline;
    transition: color var(--d-fast) var(--ease-out);
  }
  .ccp-skip:hover { color: var(--ink-1); }
  .ccp-skip:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: var(--r-sm); }
  .ccp-close:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  /* ─── Phone: a real bottom sheet ───
     The roster is a thumb list, so it belongs at the bottom of the screen
     rather than floating in the middle of a padded backdrop. Same drawer
     travel, drag handle and safe-area insets as every other layer. */
  @media (max-width: 720px) {
    .ccp-backdrop {
      align-items: flex-end;
      justify-content: stretch;
      padding: 0;
    }
    .ccp-scrim { animation: ccpScrimIn var(--d-sheet-in, 500ms) var(--ease-drawer) both; }
    .ccp-modal {
      max-width: 100%;
      max-height: 88dvh;
      border-radius: var(--r-lg) var(--r-lg) 0 0;
      border-bottom: none;
      box-shadow: 0 -12px 40px rgba(0,0,0,0.55);
      animation: ccpSheetUp var(--d-sheet-in, 500ms) var(--ease-drawer);
    }
    .ccp-backdrop:global(.is-closing) .ccp-scrim {
      animation-duration: var(--exit-ms, var(--d-scrim-out, 250ms));
      animation-timing-function: var(--ease-drawer);
    }
    .ccp-backdrop:global(.is-closing) .ccp-modal {
      animation: ccpSheetDown var(--exit-ms, var(--d-sheet-out, 280ms)) var(--ease-drawer) both;
    }
    .ccp-head {
      padding-top: calc(var(--s-4) + 8px);
      padding-left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
    }
    .ccp-body {
      padding-left: calc(var(--s-3) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
    }
    .ccp-foot {
      padding-left: calc(var(--s-3) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
      padding-bottom: calc(var(--s-3) + env(safe-area-inset-bottom, 0px));
    }
    .ccp-close { width: 44px; height: 44px; }
    /* A tall roster (six cleaners + Sam + Ian) needs more than 60vh once the
       rows grow to a real thumb size, or the last name sits under the fold
       with no scroll cue. The sheet frame caps the total. */
    .ccp-body { max-height: none; }
    /* ONE GROUPED LIST, NOT A STACK OF CARDS — the same rounded group with
       hairline rules the action sheet and the quick-add sheet use on a
       phone. Six bordered boxes with 4px of air between them read as six
       decisions; one list reads as one question with six answers. */
    .ccp-body { gap: 0; }
    .ccp-options {
      background: rgba(255,255,255,0.03);
      border: 1px solid var(--line);
      border-radius: var(--r-lg);
      display: flex;
      flex-direction: column;
    }
    .ccp-option {
      min-height: 52px;
      background: transparent;
      border: none;
      border-radius: 0;
      border-bottom: 1px solid var(--line);
    }
    .ccp-option:first-child { border-radius: var(--r-lg) var(--r-lg) 0 0; }
    .ccp-option:last-child { border-radius: 0 0 var(--r-lg) var(--r-lg); border-bottom: none; }
    .ccp-option:active { background: rgba(255,255,255,0.06); }
    .ccp-option.suggested { border-color: var(--line); }
    .ccp-skip { min-height: 44px; padding: 10px 12px; display: inline-flex; align-items: center; }
    /* Tags wrap under the name rather than squeezing it to an ellipsis. */
    /* The tag stays on the name line, at the right — a detail, the way a
       grouped list carries one ("Kevin ········ on this job"). It used to
       drop under the name and make those rows two lines deep. */
    .ccp-option { grid-template-columns: 32px minmax(0, 1fr) auto; }
    .ccp-tags { grid-column: 3; justify-content: flex-end; }
  }
  @keyframes ccpSheetUp {
    from { transform: translateY(100%); }
    to   { transform: translateY(0); }
  }
  @keyframes ccpSheetDown {
    from { transform: var(--exit-from, translateY(0)); }
    to   { transform: translateY(100%); }
  }

  /* Reduced motion — instant in and out. */
  @media (prefers-reduced-motion: reduce) {
    .ccp-scrim,
    .ccp-modal {
      animation-duration: 0.001ms !important;
      animation-delay: 0ms !important;
    }
  }

  /* ─── The honest grabber ───────────────────────────────────────────
     This sheet painted a 36x4 handle on every viewport under 720px, a narrow
     desktop window included, and nothing could ever pull it — a control that
     isn't one. The gesture is real now (use:sheetDrag on the layer, the
     overlay kernel's own action), so the handle appears exactly where the
     gesture does: the same two conditions swipeAllowed() tests, a touch
     pointer and sheet territory. While the finger has the sheet it thickens
     and brightens, so the grabber is a live readout of the drag rather than
     a picture of one.
     :global on the attribute half — data-drag is stamped by the kernel's
     action with setAttribute, so the compiler cannot see it in the template;
     the class keeps its scoping hash. */
  @media (max-width: 720px) and (hover: none) {
    .ccp-modal::after {
      content: '';
      position: absolute;
      top: 8px;
      left: 50%;
      transform: translateX(-50%);
      transform-origin: center;
      width: 36px;
      height: 4px;
      border-radius: 999px;
      background: rgba(255,255,255,0.18);
      pointer-events: none;
      /* scaleX, not width: a LAYOUT property animated on the pseudo-element
         of a panel that is being transformed on every pointermove is the one
         frame budget this sheet cannot spare. 1.28 is 46/36 exactly, and
         transform-origin has to be restated because the base rule centres
         with translateX(-50%). */
      transition:
        transform var(--d-fast) var(--ease-out),
        background var(--d-fast) var(--ease-out);
    }
    .ccp-modal:global([data-drag="1"])::after {
      transform: translateX(-50%) scaleX(1.28);
      background: rgba(255,255,255,0.36);
    }
  }
</style>
