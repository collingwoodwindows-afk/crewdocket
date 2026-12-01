<script>
  // KeyboardHelp — press ? anywhere to see every shortcut. The signal of a
  // tool built for people who live in it. Mounted on first open by
  // AuthedRoot, which owns the global chords and keeps them after close.
  //
  // THE SHEET IS GENERATED FROM THE BINDINGS, not typed alongside them.
  // Every row below is either produced from the same GO table the handler
  // reads (handed in as `go`), or was verified against the component that
  // owns the key:
  //   ⌘/Ctrl K  CommandPalette.onKey            /        AuthedRoot
  //   ⌘/Ctrl I  AuthedRoot (manager-only)       ?        AuthedRoot
  //   Esc       Modal.onKey (drills + modals)   g <key>  AuthedRoot
  //   j k r n e s p / Esc   Comms.onKey (manager route only)
  //   ⌘/Ctrl ⏎  SendComposer      ⏎  AssistantPanel composer
  // If a key moves, it moves here — the sheet cannot drift out of sync.

  import Icon from './Icon.svelte';
  // The overlay kernel. This sheet used to be the last hand-rolled layer in
  // the app: no scroll lock, no focus trap, no focus return, and an Escape
  // handler that fired regardless of what was open on top of it — so ? over
  // an open drill, then Esc, closed BOTH. It is a layer like any other now.
  import { acquireSheet, isTopSheet, trapTab, focusInto, restoreFocus } from './Modal.svelte';
  import { MOD_KEY } from './format.js';

  // THE PARENT OWNS THE KEYS. AuthedRoot listens for `?`, for the `g <key>`
  // nav spine and for bare `/`, and hands the resolved GO table down here —
  // so the chords work on the first press whether or not this sheet has ever
  // been opened, and this file (17 KB plus its stylesheet) is not on the boot
  // path for a shortcut list nobody has asked to see. The sheet is still
  // generated from the SAME table the chord handler resolves against, so it
  // cannot drift out of sync with the keys.
  let {
    open = $bindable(false),
    go = [],
    isManagerView = false,
    hasAssistant = false
  } = $props();

  const GROUPS = $derived.by(() => {
    // Every label says what the key DOES, in the words the app uses
    // elsewhere — not the name of the component behind it. "Focus the note
    // composer" is our word for it; "Jump to the internal note box" is what
    // actually happens on screen.
    const global = [
      { k: [MOD_KEY, 'K'], label: 'Command palette — search, ask, jump anywhere' },
      { k: ['/'],          label: 'Command palette — in Comms this searches threads instead' },
      { k: ['?'],          label: 'Show this list of shortcuts' },
      { k: ['Esc'],        label: 'Close whatever is on top — a sheet, a dialog or search' }
    ];
    // The assistant is canManage()-only — AssistantPanel returns early for
    // everyone else (including an impersonating owner), so we never
    // advertise a key that does nothing.
    if (hasAssistant) global.splice(2, 0, { k: [MOD_KEY, 'I'], label: 'Open or close the assistant' });

    const groups = [
      { title: 'Global', keys: global },
      { title: 'Go to',  keys: go.map(([key, , label]) => ({ k: ['G', 'then', key.toUpperCase()], label })) }
    ];

    // Comms is in the rail for every manager VIEW (owner, sales, and the
    // owner viewing as Ian) — its keys live in the page component, so they
    // work wherever the page can render.
    if (isManagerView) groups.push({
      title: 'Comms',
      keys: [
        { k: ['J', 'or', 'K'], label: 'Next / previous conversation — ↓ ↑ work too' },
        { k: ['R'], label: 'Jump to the reply box' },
        { k: ['N'], label: 'Jump to the internal note box — notes are never sent' },
        { k: ['E'], label: 'Archive the open thread' },
        { k: ['S'], label: 'Snooze it for 24 hours' },
        { k: ['P'], label: 'Pin it to the top of the list' },
        { k: ['/'], label: 'Search threads' },
        { k: ['Esc'], label: 'Close the side rail, then clear the selection' }
      ]
    });

    const composers = [
      { k: [MOD_KEY, 'Return'], label: 'Send what you are writing' }
    ];
    if (hasAssistant) composers.push({ k: ['Return'], label: 'Send to the assistant — Shift+Return for a new line' });
    composers.push({ k: ['Esc'], label: 'Leave the message box, or close the panel' });
    // "Writing", not "Composers" — the composer is our word for the widget,
    // not the reader's word for what they're doing in it.
    groups.push({ title: 'Writing', keys: composers });

    return groups;
  });

  // Only the branches that belong to an OPEN sheet live here; every global
  // chord is the parent's (see the note at the top of this file).
  function onKey(e) {
    if (!open) return;
    // Tab cycles INSIDE the sheet. Without this, Tab from the close button
    // walked into the page behind an opaque scrim — the failure aria-modal
    // exists to prevent. focusablesIn() filters unreachable controls, which
    // a raw querySelectorAll does not.
    if (e.key === 'Tab' && isTopSheet(sheetToken)) { trapTab(e, panelEl); return; }
    // Escape belongs to whoever is on TOP. This used to fire unconditionally,
    // so one press closed this sheet AND the drill underneath it.
    if (e.key === 'Escape' && isTopSheet(sheetToken)) { open = false; }
  }

  $effect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ── The sheet as a kernel layer ───────────────────────────────────────
  let panelEl = $state(null);
  let sheetToken = $state(null);
  let lastFocused = null;

  // One scroll-lock ticket, one place in the dismissal stack. Taken while
  // open, released on close — the same contract every other layer signs.
  $effect(() => {
    if (!open || typeof window === 'undefined') return;
    const sheet = acquireSheet();
    sheetToken = sheet.token;
    return () => { sheetToken = null; sheet.release(); };
  });

  // Focus goes IN on open and comes BACK to whatever had it on close. `?` is
  // pressed from the keyboard by definition, so a keyboard user who opened
  // this sheet and closed it used to land back at the top of the document.
  $effect(() => {
    if (typeof document === 'undefined') return;
    if (open) {
      lastFocused = document.activeElement;
      focusInto(panelEl, { preferField: false });
    } else {
      restoreFocus(lastFocused);
      lastFocused = null;
    }
  });

  // A scrim dismissal is ARMED BY THE PRESS. A drag that starts on the sheet
  // (selecting a shortcut to copy) and releases over the dark used to fire a
  // click on the overlay and close it — the press-origin bug Modal's own
  // scrim guard exists to solve.
  let scrimArmed = false;
  function onScrimDown(e) { scrimArmed = e.target === e.currentTarget; }
  function onScrimClick(e) {
    const armed = scrimArmed;
    scrimArmed = false;
    if (armed && e.target === e.currentTarget) open = false;
  }
</script>

{#if open}
  <div class="kh-overlay" onpointerdown={onScrimDown} onclick={onScrimClick} role="presentation">
    <div bind:this={panelEl} class="kh" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" tabindex="-1">
      <header class="kh-head">
        <h2><Icon name="help" size={15} /> Keyboard shortcuts</h2>
        <button class="kh-close" type="button" onclick={() => open = false} aria-label="Close"><Icon name="close" size={16} /></button>
      </header>
      <div class="kh-grid">
        {#each GROUPS as g (g.title)}
          <section class="kh-group">
            <h3>{g.title}</h3>
            <ul>
              {#each g.keys as row (row.label)}
                <li>
                  <span class="kh-keys">
                    <!-- Only 'then' / 'or' are connectors. A literal "/" is a
                         real shortcut here (palette · thread search), so it
                         has to render as a key cap, not as a separator. -->
                    {#each row.k as key, ki (ki)}
                      {#if key === 'then' || key === 'or'}
                        <span class="kh-sep">{key}</span>
                      {:else}
                        <kbd>{key}</kbd>
                      {/if}
                    {/each}
                  </span>
                  <span class="kh-label">{row.label}</span>
                </li>
              {/each}
            </ul>
          </section>
        {/each}
      </div>
      <!-- The Help entry into the first-run guide. Closes this sheet FIRST:
           the guide docks below every modal layer by design, so dispatching
           without closing would open it underneath an aria-modal scrim with
           the scroll lock still held. -->
      <footer class="kh-foot">
        Press <kbd>?</kbd> anytime · <kbd>Esc</kbd> to close ·
        <button class="kh-foot-link" type="button" onclick={() => { open = false; window.dispatchEvent(new CustomEvent('onboarding:open')); }}>Show me around</button>
      </footer>
    </div>
  </div>
{/if}

<style>
  /* CARBON: plain scrim (no blur), flat panel fill, neutral drop shadow. */
  .kh-overlay {
    position: fixed; inset: 0; z-index: var(--z-modal);
    background: rgba(7,7,10,0.72);
    display: flex; align-items: center; justify-content: center;
    /* inset:0 means all four sides are physical screen edges. The panel is
       88dvh of a centred flex box, so on a notched phone the 6dvh of slack
       above it is ~48px against a ~47px cutout — the title row was landing
       ON the clock, and sideways the sheet ran under the camera. max() so the
       normal padding still wins wherever the inset is smaller (every desktop:
       env() resolves to 0 there, which is exactly why none of this was ever
       visible in a resized window). */
    padding: var(--s-5);
    padding-top: max(var(--s-5), env(safe-area-inset-top, 0px));
    padding-right: max(var(--s-5), env(safe-area-inset-right, 0px));
    padding-bottom: max(var(--s-5), env(safe-area-inset-bottom, 0px));
    padding-left: max(var(--s-5), env(safe-area-inset-left, 0px));
    animation: khIn 160ms var(--ease-out);
  }
  @keyframes khIn { from { opacity: 0; } to { opacity: 1; } }
  .kh {
    width: min(760px, 100%);
    max-height: 88dvh; overflow-y: auto;
    background: var(--panel-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: 0 32px 90px rgba(15, 23, 42, 0.132), 0 10px 30px rgba(15, 23, 42, 0.084);
    animation: khUp 220ms var(--ease-out);
  }
  @keyframes khUp { from { opacity: 0; transform: translateY(10px) scale(0.98); } to { opacity: 1; transform: translateY(0) scale(1); } }
  .kh-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: var(--s-5) var(--s-5) var(--s-4);
    border-bottom: 1px solid var(--line);
  }
  .kh-head h2 { margin: 0; display: inline-flex; align-items: center; gap: 8px; font-size: var(--t-lg); font-weight: 600; letter-spacing: -0.02em; }
  .kh-head :global(svg) { color: var(--cwc-cobalt-2); }
  .kh-close {
    appearance: none; width: 34px; height: 34px; border-radius: var(--r-md);
    background: rgba(15, 23, 42, 0.048); border: 1px solid var(--line); color: var(--ink-2);
    display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
    transition: all var(--d-fast) var(--ease-out);
  }
  /* Hover is a MOUSE treatment — ungated, iOS leaves the × lit after a tap. */
  @media (hover: hover) {
    .kh-close:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.12); }
  }
  .kh-close:active { color: var(--ink-0); background: rgba(15, 23, 42, 0.12); }
  .kh-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: var(--s-5); padding: var(--s-5);
  }
  .kh-group h3 {
    margin: 0 0 var(--s-3); font-size: var(--t-label); font-weight: 600;
    text-transform: none; letter-spacing: 0.01em; color: var(--ink-3);
    padding-bottom: var(--s-2); border-bottom: 1px solid var(--line);
  }
  .kh-group ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .kh-group li { display: flex; align-items: baseline; gap: var(--s-3); }
  .kh-keys { display: inline-flex; align-items: center; gap: 4px; flex: none; min-width: 92px; }
  .kh-sep { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }
  .kh-label { font-size: var(--t-xs); color: var(--ink-1); line-height: 1.4; min-width: 0; }
  kbd {
    display: inline-flex; align-items: center; justify-content: center;
    min-width: 20px; height: 22px; padding: 0 6px;
    font-family: var(--font-mono); font-size: var(--t-xs); font-weight: 600;
    color: var(--ink-0);
    background: var(--bg-3);
    border: 1px solid var(--line-2);
    border-bottom-width: 2px;
    border-radius: 6px;
  }
  .kh-foot {
    padding: var(--s-3) var(--s-5) var(--s-5);
    font-size: var(--t-xs); color: var(--ink-3); text-align: center;
  }
  .kh-foot kbd { height: 18px; min-width: 16px; }
  /* Reads as the third item in the footer's own sentence, not as a button. */
  .kh-foot-link {
    appearance: none;
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    color: var(--ink-2);
    cursor: pointer;
  }
  .kh-foot-link:hover { color: var(--ink-0); text-decoration: underline; text-underline-offset: 3px; }
  .kh-foot-link:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 2px; }

  /* ── Mobile: 44px close target, tighter frame ── */
  @media (max-width: 720px) {
    .kh-close { width: 44px; height: 44px; }
    .kh-head { padding: var(--s-4) var(--s-4) var(--s-3); }
    .kh-grid { padding: var(--s-4); gap: var(--s-4); }
  }
  /* The close × is the only tap target in this sheet; a touch pointer gets
     the floor at any width, not just under 720. */
  @media (hover: none), (any-pointer: coarse) {
    .kh-close { width: 44px; height: 44px; }
    .kh-foot-link { min-height: 44px; display: inline-flex; align-items: center; }
  }
  /* The sheet itself never scrolls the page behind it — the kernel's
     lockScroll owns that now — but the panel keeps its own scroll. */
  .kh { overscroll-behavior-y: contain; }
</style>
