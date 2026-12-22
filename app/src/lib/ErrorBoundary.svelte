<script module>
  // ─── ErrorBoundary — what the app says when its own code breaks ───────
  //
  // Until this existed, an unexpected throw inside a route or a drill left
  // one of two things on screen: a blank region where the content should be,
  // or a sheet frozen half-open with no chrome and no way out. Neither said
  // anything. On a phone in a driveway that is the difference between "the
  // app hiccuped" and "the app is broken, call Sam".
  //
  // WHAT THIS CATCHES, HONESTLY: <svelte:boundary> catches errors thrown
  // while rendering its subtree and while running that subtree's effects.
  // It does NOT catch throws inside event handlers, timers, or async
  // callbacks that resolve later — those never pass through the renderer.
  // That is not a gap we can close from here; it is why main.js also carries
  // window-level handlers for uncaught errors and unhandled rejections. The
  // two layers are deliberately different jobs: this one can put a recovery
  // panel exactly where the broken thing was, the global one can only say
  // that something happened.
  //
  // TWO WAYS IN, ONE SURFACE OUT:
  //   • wrap children  — a render/effect crash inside the subtree
  //   • `error` prop   — a failure the caller already holds, typically a
  //                      dynamic import that rejected, so a chunk that never
  //                      downloaded lands on the same panel as code that
  //                      threw instead of on a different-looking one.

  /**
   * Did the code never ARRIVE, or did it arrive and throw? The two need
   * completely different words: one is a network problem the user can wait
   * out or retry, the other is a bug they can only step around.
   */
  function isLoadError(err) {
    const s = String((err && (err.message || err.name)) || err || '');
    return /dynamically imported module|failed to fetch|loading chunk|networkerror|importing a module script|chunkloaderror|module script failed/i.test(s);
  }

  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

  // Instance ids for aria-labelledby. Client-only app, so a counter is enough.
  let seq = 0;
</script>

<script>
  import { isAdminView } from './store.svelte.js';
  import { isOnline } from './firestore.js';

  let {
    /** The subtree to protect. Omit when passing `error` directly. */
    children = null,
    /**
     * What failed, in the words a crew member would use — lowercase, as it
     * appears mid-sentence: 'job details', 'the profit cockpit'.
     */
    label = 'this section',
    /** 'sheet' — a full overlay, for a drill that never opened.
     *  'region' — an inline panel, for a slice of a page. */
    variant = 'region',
    /** A failure the caller already caught (a rejected import). */
    error = null,
    /** Re-arm whatever produced `error`. Called on Try again. */
    onretry = null,
    /** The way back. Given one, we offer it; without one we offer a reload. */
    onclose = null,
    closeLabel = 'Close',
    /** Optional notification hook for the caller. */
    onfail = null,
    /**
     * Failures of this same thing the CALLER already watched happen. A retry
     * that works by remounting its block hands the next failure to a fresh
     * instance of this component — without the carried count, every panel
     * would be attempt #1 and would promise "one more try" forever.
     */
    attempt = 0
  } = $props();

  const uid = 'eb-' + ++seq;

  // How many times the user has asked for a retry — including retries a
  // remounting caller watched fail before this instance existed (`attempt`).
  // One failed retry is enough to stop promising that another tap will help.
  // The initial-value capture is the point: this seeds from the prop once
  // and counts locally from there.
  // svelte-ignore state_referenced_locally
  let attempts = $state(attempt);
  let copied = $state(false);
  let primaryEl = $state(null);

  // Technical detail is for the owner only. A cleaner gets plain language;
  // a stack trace on a driveway is noise that reads as "this is broken
  // beyond your help". isAdminView() (not canManage()) on purpose: sales is
  // a full operator for money and records, not a debugger.
  const ownerHere = $derived.by(() => {
    try { return isAdminView(); } catch { return false; }
  });

  // The last error object we reported, so a re-render can't file it twice.
  let reported = null;

  function report(err) {
    try {
      if (reported === err) return;
      reported = err;
      console.error('[boundary] ' + label + ' failed', err);
      // The recorder is installed by main.js. Optional on purpose — the
      // boundary must still work if it isn't there, and a reporter is never
      // allowed to be the thing that breaks.
      window.__cwcErrors?.record?.('boundary', err, { label, variant, attempt: attempts });
      onfail?.(err);
    } catch (e) {
      try { console.warn('[boundary] could not record failure', e); } catch { /* nothing left to try */ }
    }
    unwedge();
  }

  // ─── The wedge ────────────────────────────────────────────────────────
  // Modal.svelte keeps a scroll-lock census and is the only writer of
  // documentElement.style.overflow. A sheet that throws while its own effect
  // is setting up can take a ticket and never release it: the drill is gone,
  // body.sheet-open stays on, the page can't scroll and the shell stays
  // receded. That is the "wedged app" with nothing on screen to explain it.
  //
  // We only intervene on proof, never on suspicion: the page is locked AND
  // there is no overlay left in the document. A stacked confirm still up
  // behind us keeps its lock. The import is dynamic so Modal stays out of
  // the main bundle — by the time we need it, it is already in the module
  // cache anyway (something mounted it to get here).
  function unwedge() {
    if (variant !== 'sheet' || typeof document === 'undefined') return;
    setTimeout(async () => {
      try {
        const locked = document.documentElement.style.overflow === 'hidden'
          || document.body.classList.contains('sheet-open');
        if (!locked) return;
        if (document.querySelector('[data-ovl="root"]')) return;   // a real sheet is still open
        const m = await import('./Modal.svelte');
        m.lockScroll?.(-999, true);   // the census clamps at zero
        console.warn('[boundary] released an orphaned scroll lock after ' + label + ' failed');
      } catch { /* the page stays locked; the panel still offers a reload */ }
    }, 0);
  }

  // A caller-supplied failure is filed the same way a caught one is.
  $effect(() => { if (error) report(error); });

  function retry(reset) {
    attempts += 1;
    copied = false;
    reported = null;      // a failure that survives a retry is news again
    try { onretry?.(); } catch (e) { console.error('[boundary] retry handler threw', e); }
    try { reset?.(); }   catch (e) { console.error('[boundary] reset threw', e); }
  }

  function close() {
    try { onclose?.(); } catch (e) { console.error('[boundary] close handler threw', e); }
  }

  function reload() { location.reload(); }

  // Keyboard parity with a real sheet: Escape is the way out, and it must not
  // reach anything underneath.
  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (onclose) close();
  }

  // The failure panel is where the user is now looking, so it takes focus —
  // but only as a sheet. Stealing focus into an inline region would yank a
  // reader out of the page around it.
  $effect(() => {
    if (variant === 'sheet' && primaryEl) primaryEl.focus({ preventScroll: true });
  });

  // ─── Words ────────────────────────────────────────────────────────────
  // Three failures, three different next actions, so three different things
  // to say. Never "an error occurred".
  function words(err) {
    const load = isLoadError(err);
    const offline = load && !isOnline();
    const sheet = variant === 'sheet';
    const subject = sheet ? label : 'this section';
    const stuck = attempts >= 1;

    let kind = 'Error';
    let tone = 'bad';
    let title;
    let body;

    if (offline) {
      kind = 'Offline';
      tone = 'warn';
      title = "You're offline";
      // No subject here on purpose: labels are plural as often as not
      // ("job details") and "details hasn't" reads broken.
      body = "This part of the app isn't on this phone yet, so it needs a connection the first time. Everything already loaded still works.";
    } else if (load) {
      kind = 'Not downloaded';
      title = sheet ? 'Couldn’t open ' + subject : 'Couldn’t load this section';
      body = 'The code for it didn’t finish downloading. That usually means a new version went out while the app was open — one more try normally picks it up.';
    } else {
      title = sheet ? cap(subject) + ' hit a problem' : 'This section stopped';
      body = 'It stopped instead of showing you something wrong. Nothing else in the app is affected.';
    }

    if (stuck && !offline) {
      body = 'Trying again didn’t fix it. ' + (onclose
        ? 'Close this and carry on — the rest of the app is working.'
        : 'The rest of the app is working; reloading is the next thing to try.');
    }

    return { kind, tone, title, body, stuck, load, offline };
  }

  // What Sam actually needs: this error, plus everything else that has gone
  // wrong in the session, plus which build it happened on. main.js assembles
  // it; we fall back to the bare error if the recorder isn't there.
  function detailText(err) {
    const name = err?.name || 'Error';
    const msg = err?.message ?? String(err ?? 'unknown');
    const out = [name + ': ' + msg];
    const lines = String(err?.stack || '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length && msg && lines[0].includes(msg)) lines.shift();  // V8 repeats the message
    if (lines.length) out.push(lines.slice(0, 6).join('\n'));
    return out.join('\n');
  }

  async function copyDetail(err) {
    let text;
    try { text = window.__cwcErrors?.text?.() || detailText(err); }
    catch { text = detailText(err); }
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      setTimeout(() => { copied = false; }, 2400);
    } catch {
      // Clipboard refused (insecure context, permission). The <pre> is
      // selectable — say so rather than pretending it worked.
      copied = false;
      console.info('[boundary] clipboard unavailable — detail below is selectable');
    }
  }
</script>

{#snippet panel(err, reset)}
  {@const w = words(err)}
  <div
    class="eb"
    data-variant={variant}
    role={variant === 'sheet' ? 'alertdialog' : 'alert'}
    aria-modal={variant === 'sheet' ? 'true' : undefined}
    aria-labelledby={uid + '-t'}
    aria-describedby={uid + '-b'}
    onkeydown={onKey}
    tabindex="-1"
  >
    {#if variant === 'sheet'}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="eb-scrim" onclick={() => onclose && close()}></div>
    {/if}

    <div class="eb-panel">
      <div class="eb-status">
        <span class="eb-dot" data-tone={w.tone}></span>
        <span class="eb-kind">{w.kind}</span>
      </div>

      <h2 class="eb-title" id={uid + '-t'}>{w.title}</h2>
      <p class="eb-body" id={uid + '-b'}>{w.body}</p>

      <div class="eb-actions">
        {#if w.stuck}
          {#if onclose}
            <button class="eb-btn" data-kind="primary" bind:this={primaryEl} onclick={close}>{closeLabel}</button>
          {:else}
            <button class="eb-btn" data-kind="primary" bind:this={primaryEl} onclick={reload}>Reload the app</button>
          {/if}
          <button class="eb-btn" data-kind="ghost" onclick={() => retry(reset)}>Try again</button>
        {:else}
          <button class="eb-btn" data-kind="primary" bind:this={primaryEl} onclick={() => retry(reset)}>Try again</button>
          {#if onclose}
            <button class="eb-btn" data-kind="ghost" onclick={close}>{closeLabel}</button>
          {:else}
            <button class="eb-btn" data-kind="ghost" onclick={reload}>Reload the app</button>
          {/if}
        {/if}
      </div>

      {#if ownerHere}
        <details class="eb-detail">
          <summary>Technical detail</summary>
          <pre class="eb-trace mono">{detailText(err)}</pre>
          <button class="eb-copy" onclick={() => copyDetail(err)}>
            {copied ? 'Copied' : 'Copy full report'}
          </button>
        </details>
      {/if}
    </div>
  </div>
{/snippet}

{#if error}
  {@render panel(error, null)}
{:else if children}
  <svelte:boundary onerror={(e) => report(e)}>
    {@render children()}

    {#snippet failed(err, reset)}
      {@render panel(err, reset)}
    {/snippet}
  </svelte:boundary>
{/if}

<style>
  /* CARBON: flat surface, one hairline, semantic colour only as a 6px dot.
     A failure panel that is itself a wall of red is a panel that reads as
     worse than what happened. */
  .eb { outline: none; }

  .eb[data-variant="sheet"] {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    align-items: center;
    justify-content: center;
    /* Full-bleed overlay on a page that renders under the status bar
       (black-translucent). The card is centred so it clears the notch at
       normal heights, but a long error message or a landscape phone can
       reach the edges — and this is the screen that has to stay readable
       precisely when everything else has failed.
       ONE declaration, and it has to be one: this used to be a four-edge
       safe-area shorthand followed immediately by `padding: var(--s-5)`,
       which is not two rules that combine — the second shorthand REPLACED
       the first outright and the inset was silently gone. The comment above
       promised notch protection the CSS below it then deleted, so the file
       read as safe while a landscape iPhone put the panel edge under the
       camera housing. Inset and spacing are now summed per edge, so both
       actually apply. --safe-* are app.css's env() aliases and collapse to
       0px wherever there is no inset, which is every desktop. */
    box-sizing: border-box;
    padding: calc(var(--safe-t) + var(--s-5)) calc(var(--safe-r) + var(--s-5))
             calc(var(--safe-b) + var(--s-5)) calc(var(--safe-l) + var(--s-5));
  }
  .eb-scrim {
    position: absolute;
    inset: 0;
    background: rgba(7, 7, 10, 0.72);
  }

  .eb-panel {
    position: relative;
    background: var(--bg-1);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    padding: var(--s-5);
    width: 100%;
    max-width: 400px;
  }
  .eb[data-variant="sheet"] .eb-panel {
    border-color: var(--line-2);
    box-shadow: 0 32px 90px rgba(15, 23, 42, 0.132), 0 10px 30px rgba(15, 23, 42, 0.084);
    animation: ebIn 240ms var(--ease-out) both;
    /* The second half of the notch fix, and the half the padding above
       cannot do on its own. The container centres this panel with
       `align-items: center`; a flex item taller than its line overflows its
       container EQUALLY IN BOTH DIRECTIONS, so a tall panel pushes its own
       top edge up through the safe-area padding and under the status bar —
       and because .eb is `position: fixed` and does not scroll, that top
       edge is not merely ugly, it is unreachable. The title is the first
       thing off the screen, which on the one screen that has to stay
       readable means the user is told nothing at all.
       This is not hypothetical: with the owner's Technical detail open the
       panel carries a 168px trace, and a landscape phone is ~390px tall
       before insets. Clamping to the container's content box (which is
       already inset by --safe-*) means centring never has anything to
       overflow, and anything that does not fit scrolls INSIDE the card
       where it can still be read. */
    max-height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .eb[data-variant="region"] .eb-panel {
    margin: var(--s-5) auto;
  }
  @keyframes ebIn {
    from { opacity: 0; transform: translateY(6px) scale(0.99); }
    to   { opacity: 1; transform: none; }
  }
  /* app.css zeroes every duration globally under reduce; this states the
     resting position outright so the panel can never be caught mid-keyframe. */
  @media (prefers-reduced-motion: reduce) {
    .eb[data-variant="sheet"] .eb-panel { animation: none; opacity: 1; transform: none; }
  }

  .eb-status {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    margin-bottom: var(--s-3);
  }
  .eb-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: none;
    background: var(--negative);
  }
  .eb-dot[data-tone="warn"] { background: var(--warning); }
  .eb-kind {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0;
  }

  .eb-title {
    margin: 0 0 var(--s-2);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -.008em;
    color: var(--ink-0);
    /* A truncation rail, not a broken layout: a long label wraps, it never
       pushes the panel wider than the phone. */
    overflow-wrap: anywhere;
  }
  .eb-body {
    margin: 0 0 var(--s-5);
    font-size: var(--t-sm);
    line-height: 1.55;
    color: var(--ink-2);
  }

  .eb-actions {
    display: flex;
    gap: var(--s-2);
  }
  .eb-btn {
    flex: 1;
    min-height: 44px;
    padding: 0 var(--s-4);
    border-radius: var(--r-md);
    font-size: var(--t-sm);
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .eb-btn[data-kind="primary"] {
    /* --accent-solid, never plain --accent: a white label on var(--accent) is
       3.68:1 and under AA. */
    background: var(--accent-solid);
    color: #fff;
    border: 0;
  }
  .eb-btn[data-kind="primary"]:hover  { background: var(--accent-solid-hover); }
  .eb-btn[data-kind="primary"]:active { background: var(--accent-solid-press); }
  .eb-btn[data-kind="ghost"] {
    background: var(--bg-3);
    color: var(--ink-1);
    border: 1px solid var(--line-2);
  }
  .eb-btn[data-kind="ghost"]:hover { border-color: var(--line-3); }

  /* Owner-only. Closed by default — the detail is available, never shown at
     someone who can't use it. */
  .eb-detail {
    margin-top: var(--s-4);
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .eb-detail summary {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    cursor: pointer;
    list-style: none;
    min-height: 24px;
    display: flex;
    align-items: center;
  }
  .eb-detail summary::-webkit-details-marker { display: none; }
  .eb-detail summary::before {
    content: '';
    width: 5px;
    height: 5px;
    margin-right: var(--s-2);
    border-right: 1px solid currentColor;
    border-bottom: 1px solid currentColor;
    transform: rotate(-45deg);
    transition: transform var(--d-fast) var(--ease-out);
  }
  .eb-detail[open] summary::before { transform: rotate(45deg); }
  .eb-detail summary:hover { color: var(--ink-2); }

  .eb-trace {
    margin: var(--s-3) 0 var(--s-2);
    padding: var(--s-3);
    background: var(--bg-0);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-3);
    max-height: 168px;
    overflow: auto;
    /* Wide frames scroll inside their own box — the panel never grows. */
    white-space: pre;
    user-select: text;
    -webkit-user-select: text;
  }
  .eb-copy {
    min-height: 32px;
    padding: 0 var(--s-3);
    background: none;
    border: 1px solid var(--line-2);
    border-radius: var(--r-sm);
    color: var(--ink-2);
    font-size: var(--t-label);
    font-weight: 500;
    cursor: pointer;
  }
  .eb-copy:hover { color: var(--ink-1); border-color: var(--line-3); }

  @media (max-width: 420px) {
    /* Tighter gutter on a small phone — but this is the narrow-screen case,
       i.e. the one most likely to HAVE an inset, so it keeps the same summed
       shape. Overriding with a bare `padding: var(--s-4)` here would have
       re-introduced the exact bug fixed above, on precisely the devices that
       need it most. */
    .eb[data-variant="sheet"] {
      padding: calc(var(--safe-t) + var(--s-4)) calc(var(--safe-r) + var(--s-4))
               calc(var(--safe-b) + var(--s-4)) calc(var(--safe-l) + var(--s-4));
    }
    .eb-panel { padding: var(--s-4); }
  }
</style>
