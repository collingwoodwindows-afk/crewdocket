<script>
  // The Settings surface for push.js — phone notifications when the app is
  // fully CLOSED. Per DEVICE, like AlertSettings above it: the subscription
  // belongs to this browser on this phone, which is why there is no admin
  // gate. The one thing that IS server-side is enforcement: category picks
  // and quiet hours are stored on the subscription doc and honoured in
  // functions/index.js sendPushToOwners, because a closed app can't decline
  // anything on its own behalf.
  //
  // Permission law: nothing here asks on load. The master toggle is the ONE
  // caller of enablePush(), which routes the browser prompt through
  // notify.js's requestNotifyPermission so the ask bookkeeping stays a
  // single system.
  import Icon from './Icon.svelte';
  import { toast } from './toast.svelte.js';
  import { invoiceCardLinks } from './features.js';
  import { store } from './store.svelte.js';
  import { inAppTexting } from './comms.svelte.js';
  import {
    pushState, enablePush, disablePush, updatePushPrefs, pushFailed,
    iosNeedsInstall, PUSH_CATEGORIES, DEFAULT_QUIET
  } from './push.js';

  let supported = $state(false);
  let configured = $state(false);
  let subscribed = $state(false);
  let checking = $state(true);
  let busy = $state(false);

  // Local editing copies. categories: a Set of ON keys (all on by default).
  let cats = $state(new Set(PUSH_CATEGORIES.map(c => c.key)));
  let quietStart = $state(DEFAULT_QUIET.start);
  let quietEnd = $state(DEFAULT_QUIET.end);

  const iosHint = $derived(iosNeedsInstall());

  async function refresh() {
    const s = await pushState();
    supported = s.supported;
    configured = s.configured;
    subscribed = s.subscribed;
    const p = s.prefs || {};
    cats = new Set(Array.isArray(p.categories) && p.categories.length
      ? p.categories
      : PUSH_CATEGORIES.map(c => c.key));
    quietStart = p.quiet?.start || DEFAULT_QUIET.start;
    quietEnd = p.quiet?.end || DEFAULT_QUIET.end;
    checking = false;
  }

  $effect(() => { refresh(); });

  // null when everything is on — the server's "all categories" default, so a
  // category added later is heard without every phone re-registering.
  function catsPayload() {
    return cats.size === PUSH_CATEGORIES.length ? null : [...cats];
  }
  function quietPayload() {
    return { start: quietStart || DEFAULT_QUIET.start, end: quietEnd || DEFAULT_QUIET.end };
  }

  async function toggleMaster() {
    if (busy || checking) return;
    busy = true;
    try {
      if (subscribed) {
        await disablePush();
        subscribed = false;
        toast.info('Push off on this device. Nothing reaches this phone while the app is closed.', { duration: 6000 });
      } else {
        await enablePush(catsPayload(), quietPayload());
        subscribed = true;
        toast.success('Push on. This phone hears about texts, leads, payments and quotes even with the app closed.', { duration: 6000 });
      }
    } catch (e) {
      toast(pushFailed(subscribed ? 'turn push off' : 'turn push on', e), { type: 'warn', icon: 'bell', duration: 8000 });
    } finally {
      busy = false;
      refresh();
    }
  }

  async function savePrefs() {
    if (!subscribed || busy) return;
    busy = true;
    try {
      await updatePushPrefs(catsPayload(), quietPayload());
    } catch (e) {
      toast(pushFailed('save those push settings', e), { type: 'warn', icon: 'bell', duration: 8000 });
    } finally {
      busy = false;
    }
  }

  function toggleCat(key) {
    if (!subscribed || busy) return;
    const next = new Set(cats);
    if (next.has(key)) next.delete(key); else next.add(key);
    if (next.size === 0) {
      // Zero categories is push that never fires — that's the master toggle's
      // job, said honestly, not a subscription that lies about being on.
      toast.info('That was the last one — use the main switch to turn push off entirely.', { duration: 5000 });
      return;
    }
    cats = next;
    savePrefs();
  }
</script>

<div class="push">
  <!-- Master switch -->
  <div class="row">
    <button
      type="button"
      role="switch"
      class="sw"
      aria-checked={subscribed}
      aria-label="Push on this device — {subscribed ? 'on' : 'off'}"
      disabled={checking || !supported || !configured}
      onclick={toggleMaster}
    ><span class="sw-knob"></span></button>

    <div class="row-id">
      <h4 class="row-name"><Icon name="smartphone" size={13} /> Push when the app is closed</h4>
      {#if checking}
        <p class="row-what">Checking this device…</p>
      {:else if !supported}
        <p class="row-what">{iosHint
          ? 'On iPhone this needs the installed app (iOS 16.4 or later): open Share, then Add to Home Screen, and turn this on from there.'
          : 'This browser can’t receive push. The in-app alerts above still work while a window is open.'}</p>
      {:else if !configured}
        <p class="row-what">Alerts aren’t switched on for CrewDocket yet. Everything still shows in the app.</p>
      {:else if subscribed}
        <p class="row-what">This phone gets a notification even with the app fully closed. Tap it to land on what it’s about.</p>
      {:else}
        <p class="row-what">One browser prompt, then {inAppTexting() ? 'texts, leads, payments, quotes' : 'new leads, quote answers'} and the Monday brief reach this phone with the app closed.</p>
      {/if}
    </div>

    <span class="state" data-state={subscribed ? 'live' : 'off'}>
      <span class="dot" aria-hidden="true"></span>{checking ? '…' : subscribed ? 'On' : 'Off'}
    </span>
  </div>

  <!-- Per-category picks -->
  <!-- Only switches for things that can happen: "a customer texted the
       business line" with no business line, and card payments with no card
       payments, were toggles for events that never fire. -->
  {#each PUSH_CATEGORIES.filter((c) => (c.key !== 'sms' || inAppTexting()) && (c.key !== 'money' || invoiceCardLinks(store.settings))) as c (c.key)}
    <div class="row" class:dim={!subscribed}>
      <button
        type="button"
        role="switch"
        class="sw sw-sm"
        aria-checked={subscribed && cats.has(c.key)}
        aria-label="{c.label} — {subscribed && cats.has(c.key) ? 'on' : 'off'}"
        disabled={!subscribed || busy}
        onclick={() => toggleCat(c.key)}
      ><span class="sw-knob"></span></button>
      <div class="row-id">
        <h4 class="row-name">{c.label}</h4>
        <p class="row-what">{c.what}</p>
      </div>
    </div>
  {/each}

  <!-- Quiet hours — enforced server-side, so they hold even when this phone
       is off in a drawer. -->
  <div class="quiet" class:dim={!subscribed}>
    <div class="quiet-id">
      <h4 class="row-name"><Icon name="snooze" size={13} /> Quiet hours</h4>
      <p class="row-what">No push between these times, where your business is. Everything still lands in the app for the morning.</p>
    </div>
    <div class="quiet-times">
      <label class="qt">
        <span class="qt-k">From</span>
        <input type="time" bind:value={quietStart} disabled={!subscribed || busy} onchange={savePrefs} />
      </label>
      <label class="qt">
        <span class="qt-k">Until</span>
        <input type="time" bind:value={quietEnd} disabled={!subscribed || busy} onchange={savePrefs} />
      </label>
    </div>
  </div>
</div>

<style>
  .push { display: flex; flex-direction: column; }

  .row {
    display: flex;
    align-items: flex-start;
    gap: var(--s-3);
    padding: var(--s-3) 0;
    border-bottom: 1px solid var(--line);
  }
  .row.dim, .quiet.dim { opacity: 0.55; }
  /* Words, then the switch at the row's end — the Settings way. The master
     switch says on or off itself; the "● Off" beside it goes. */
  .row > .sw { order: 3; }
  .row > .sw ~ .state { display: none; }
  .row-id { flex: 1; min-width: 0; }
  .row-name {
    margin: 0 0 var(--s-1);
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    display: flex;
    align-items: center;
    gap: var(--s-2);
  }
  .row-what { margin: 0; font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; }

  .state {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    padding-top: 2px;
  }
  .state .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4); }
  .state[data-state="live"] .dot { background: var(--accent); }
  .state[data-state="live"] { color: var(--ink-2); }

  /* The same switch AlertSettings draws, restated locally because Svelte
     styles are component-scoped. */
  .sw {
    position: relative;
    width: 38px; height: 22px;
    /* The app's 44px touch floor (a min-height on every button) beat the
       22px height and stretched the track into a 38×44 upright oval with the
       knob stuck at the top. The finger gets its 44px from the ::after halo. */
    min-height: 0;
    flex: none;
    margin-top: 1px;
    padding: 0;
    border-radius: var(--r-pill);
    border: 1px solid var(--line-2);
    background: var(--bg-3);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .sw:disabled { cursor: default; }
  .sw-knob {
    position: absolute;
    top: 3px; left: 3px;
    width: 14px; height: 14px;
    border-radius: 50%;
    background: var(--ink-3);
    transition: transform var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .sw[aria-checked="true"] { background: var(--accent-solid); border-color: var(--accent-solid); }
  .sw[aria-checked="true"] .sw-knob { transform: translateX(16px); background: var(--ink-0); }
  .sw:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  .quiet {
    display: flex;
    align-items: flex-start;
    gap: var(--s-3);
    padding: var(--s-3) 0 var(--s-2);
    flex-wrap: wrap;
  }
  .quiet-id { flex: 1; min-width: 220px; }
  .quiet-times { display: flex; gap: var(--s-3); flex: none; }
  .qt { display: flex; flex-direction: column; gap: var(--s-1); }
  .qt-k { font-size: var(--t-xs); font-weight: 500; color: var(--ink-2); }
  .qt input {
    /* 16px floor: below it iOS zooms the page on focus. */
    font: inherit; font-size: max(16px, var(--t-sm));
    font-variant-numeric: tabular-nums;
    color: var(--ink-1);
    background: var(--bg-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-sm);
    padding: var(--s-1) var(--s-2);
    min-height: 36px;
  }
  .qt input:disabled { color: var(--ink-3); }
  .qt input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }

  /* Touch: the same 44px hit-halo AlertSettings gives its switch. */
  @media (hover: none), (any-pointer: coarse) {
    .sw::after { content: ''; position: absolute; inset: -11px; }
    .qt input { min-height: 44px; }
  }

  @media (max-width: 560px) {
    .row { flex-wrap: wrap; }
    .state { margin-left: 50px; }
    .quiet-times { width: 100%; }
    .qt { flex: 1; }
  }
</style>
