<script>
  // ─── "Put it on your home screen" ───────────────────────────────────
  // Safari on an iPhone has no install prompt — the browser never offers one
  // and the app cannot ask. A crew member who opens the sign-in link in
  // Safari and stays there works in a tab: browser chrome top and bottom,
  // no icon, and no push (iOS only hands Web Push to the installed app).
  // This is the one sentence that tells them the two taps that fix all of
  // it. iPhone-in-Safari only, once, and it stands down for good on ×.
  import { iosNeedsInstall } from './push.js';
  import { DEMO } from './demo.js';
  import { guide } from './guideState.svelte.js';
  import Icon from './Icon.svelte';

  const KEY = 'cwc.installHint.dismissed';
  let show = $state(false);
  $effect(() => {
    try {
      const forced = localStorage.getItem('cwc.installHint.force') === '1';   // a debug hand
      const dismissed = localStorage.getItem(KEY) === '1';
      // Not in the sample business: nobody installs a demo.
      show = !DEMO && (forced || iosNeedsInstall()) && !dismissed;
    } catch (_) { show = false; }
  });
  function dismiss() {
    show = false;
    try { localStorage.setItem(KEY, '1'); } catch (_) {}
  }
</script>

<!-- One prompt at a time: while the getting-started guide is open (a new
     owner's first minutes), the install tip waits its turn. -->
{#if show && !guide.present}
  <div class="ih" data-span="12" role="note">
    <!-- The iOS share glyph, drawn here: the icon set has no reason to carry
         a symbol that only ever means "the button below Safari's address bar". -->
    <svg class="ih-glyph" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 15V4" /><path d="M8.5 7.5 12 4l3.5 3.5" /><path d="M6 11v8a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-8" />
    </svg>
    <p class="ih-text">
      <strong>Put it on your home screen.</strong>
      Tap Share, then <em>Add to Home Screen</em> — it opens full-screen and can send you alerts.
    </p>
    <button class="ih-x" type="button" onclick={dismiss} aria-label="Not now">
      <Icon name="close" size={12} />
    </button>
  </div>
{/if}

<style>
  /* A quiet row on the canvas, ruled below — the house's own "one line of
     guidance", not a card and not a banner. */
  .ih {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-2) 0 var(--s-3);
    border-bottom: 1px solid var(--line);
    color: var(--ink-2);
  }
  .ih-glyph { flex: none; color: var(--ink-1); }
  .ih-text { margin: 0; font-size: var(--t-sm); line-height: 1.45; }
  .ih-text strong { color: var(--ink-0); font-weight: 600; }
  .ih-text em { font-style: normal; color: var(--ink-1); }
  .ih-x {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-3);
    width: 44px; height: 44px;
    margin-right: -10px;
    display: inline-flex; align-items: center; justify-content: center;
    border-radius: var(--r-sm);
    cursor: pointer;
  }
  .ih-x:active { color: var(--ink-0); }
  .ih-x:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
</style>
