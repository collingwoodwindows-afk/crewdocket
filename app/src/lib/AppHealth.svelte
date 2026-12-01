<script>
  // App health — the field-recovery lever for "the app is totally fucked".
  //
  // The failure this exists for (documented in docs/mobile-why-it-keeps-missing
  // and burned three times): an installed PWA wedges in a half-upgraded state —
  // old shell out of the SW cache, new hashed chunks 404ing or vice versa —
  // and NOTHING in the UI says which build the phone is actually running, so
  // every field report is "it's broken" with no version to pin it to.
  //
  // Two jobs, both phone-first:
  //   1. SAY which service-worker generation this page is running, and check
  //      the wire for the currently-deployed one (fetch('/sw.js') is in the
  //      SW's own never-cache list, so this read is always live).
  //   2. ONE TAP that performs the full unstick recipe: unregister every SW,
  //      delete every Cache Storage bucket, hard reload. This is exactly the
  //      manual "delete the icon, hard-reload, reinstall" walk-through — as a
  //      button that a crew member can be told to press over the phone.
  //
  // No props, no store writes — safe to mount anywhere. Lives in Settings now;
  // if crew phones need it, mount the same component on My Pay.
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { toast } from './toast.svelte.js';

  let running = $state('');       // SW generation controlling THIS page
  let deployed = $state('');      // SW generation live on the server
  let checking = $state(true);
  let busy = $state(false);

  const swVersionOf = (text) => (String(text).match(/VERSION\s*=\s*'([^']+)'/) || [])[1] || '';

  onMount(async () => {
    // Which generation is this page actually running under? The active SW's
    // cache name IS its VERSION (const CACHE = VERSION in sw.js).
    try {
      const keys = await caches.keys();
      // Newest cwc-* bucket = the generation that owns the page.
      running = keys.filter(k => k.startsWith('cwc-')).sort().pop() || '(no cache — first load)';
    } catch (_) { running = '(cache API unavailable)'; }
    try {
      const res = await fetch('/sw.js', { cache: 'no-store' });
      deployed = swVersionOf(await res.text()) || '(unreadable)';
    } catch (_) { deployed = '(offline)'; }
    checking = false;
  });

  // The cache key is an internal name ("cwc-2026-10-07-229" — the fork's
  // prefix, which every customer read here). Shown as what it means.
  function versionLabel(v) {
    const m = /^[a-z]+-(\d{4})-(\d{2})-(\d{2})-(\d+)$/.exec(String(v || ''));
    if (!m) return v;
    const d = new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00`);
    const day = isNaN(d.getTime()) ? `${m[1]}-${m[2]}-${m[3]}` : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
    return `${day} · build ${m[4]}`;
  }
  const stale = $derived(!checking && running && deployed
    && !running.startsWith('(') && !deployed.startsWith('(')
    && running !== deployed);

  async function forceUpdate() {
    if (busy) return;
    busy = true;
    toast.info('Clearing caches and reloading…');
    try {
      const regs = await navigator.serviceWorker?.getRegistrations?.() || [];
      await Promise.all(regs.map(r => r.unregister().catch(() => {})));
    } catch (_) { /* keep going — cache clear alone usually unsticks */ }
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k).catch(() => {})));
    } catch (_) { /* ignore */ }
    // Cache-busting query so even an intermediary can't replay the old shell.
    location.replace(location.pathname + '?fresh=' + Date.now() + location.hash);
  }
</script>

<div class="ah">
  <div class="ah-rows">
    <div class="ah-row">
      <span class="ah-k">This device is running</span>
      <span class="ah-v num">{checking ? 'checking…' : versionLabel(running)}</span>
    </div>
    <div class="ah-row">
      <span class="ah-k">Latest deployed</span>
      <span class="ah-v num">{checking ? 'checking…' : versionLabel(deployed)}</span>
    </div>
    {#if stale}
      <p class="ah-warn"><Icon name="clock" size={12} /> This device is behind — tap Update to pull the current build.</p>
    {:else if !checking}
      <p class="ah-ok"><Icon name="check" size={12} /> Up to date.</p>
    {/if}
  </div>
  <button class="ah-btn" class:urgent={stale} type="button" onclick={forceUpdate} disabled={busy}>
    <Icon name="refresh" size={13} /> {busy ? 'Updating…' : 'Update now'}
  </button>
  <p class="ah-hint">Fixes a stuck or half-updated app: clears every cached file and reloads fresh from the server. Sign-in and data are untouched.</p>
</div>

<style>
  .ah { display: flex; flex-direction: column; gap: var(--s-3); }
  .ah-rows { display: flex; flex-direction: column; gap: var(--s-2); }
  .ah-row {
    display: flex; justify-content: space-between; align-items: baseline; gap: var(--s-3);
    padding: 8px 12px;
    border: 1px solid var(--line); border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.024);
    flex-wrap: wrap;
  }
  /* These are whole sentences ('This device is running', 'Latest deployed'),
     not chip captions — set in 10px tracked-out caps they were the least
     readable strings in the product. They name the value beside them, which
     is the --ink-2 role. Sentence case is narrower here, not wider: measured
     at 375px 'This device is running' goes 145.8px → 118.6px. */
  .ah-k { font-size: var(--t-label); font-weight: 600; letter-spacing: 0; color: var(--ink-2); }
  .ah-v { font-size: var(--t-xs); color: var(--ink-1); font-weight: 600; word-break: break-all; }
  .ah-warn, .ah-ok {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-xs); font-weight: 700; margin: 0;
  }
  .ah-warn { color: var(--ink-0); font-weight: 600; }
  .ah-ok { color: var(--ink-1); }
  .ah-btn {
    appearance: none;
    display: inline-flex; align-items: center; justify-content: center; gap: 7px;
    font: inherit; font-size: var(--t-sm); font-weight: 700;
    color: var(--ink-1);
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line-2);
    min-height: 44px;
    padding: 0 18px;
    border-radius: var(--r-md);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
    align-self: flex-start;
  }
  .ah-btn:hover { background: rgba(15, 23, 42, 0.084); }
  .ah-btn.urgent {
    color: #fff;
    background: linear-gradient(180deg, var(--cwc-cobalt-2), var(--cwc-cobalt));
    border-color: var(--accent-edge);
  }
  .ah-btn:disabled { opacity: 0.6; cursor: default; }
  .ah-hint { font-size: var(--t-xs); color: var(--ink-3); margin: 0; line-height: 1.5; }
  @media (max-width: 720px) {
    .ah-btn { align-self: stretch; }
  }
</style>
