<script>
  // The Settings surface for notify.js — the interrupt layer.
  //
  // Everything here is PER DEVICE (localStorage + this browser's notification
  // permission), not a business setting: the phone in Sam's pocket and the
  // laptop in the office each get their own switch. That is why this section
  // has no admin gate and writes nothing to Firestore.
  //
  // The policy list is INTERRUPT_REASONS from notify.js itself — stated once
  // there, rendered here — so this screen can never drift from what the
  // interrupt layer actually does.
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  import { toast } from './toast.svelte.js';
  import {
    notifyState, setNotifyEnabled, requestNotifyPermission,
    chime, INTERRUPT_REASONS
  } from './notify.js';

  let ns = $state(notifyState());
  let asking = $state(false);

  function refresh() { ns = notifyState(); }

  // Permission can change outside this page — the browser's own site
  // settings, another tab. Re-read whenever this tab regains attention.
  $effect(() => {
    const onWake = () => refresh();
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  });

  function toggleMaster() {
    setNotifyEnabled(!ns.enabled);
    refresh();
    if (!ns.enabled) {
      toast.info('Alerts off on this device. No badge, no sound, no phone buzz until it\'s back on.', { duration: 6000 });
    }
  }

  async function ask() {
    if (asking) return;
    asking = true;
    try { await requestNotifyPermission(); } finally {
      asking = false;
      refresh();
    }
  }

  function previewSound() {
    chime('interrupt');
    toast.info('That\'s the sound — one two-tone ding, said firmly. Routine messages stay silent.', {
      icon: 'bell', duration: 5000, group: 'alert-preview', key: 'alert-preview'
    });
  }

  const osLabel = $derived(
    !ns.supported ? 'Not available'
    : ns.permission === 'granted' ? (ns.enabled ? 'Live' : 'Paused by the switch above')
    : ns.permission === 'denied' ? 'Blocked by the browser'
    : 'Not turned on yet'
  );
  const osState = $derived(
    !ns.supported || ns.permission === 'denied' ? 'off'
    : ns.permission === 'granted' && ns.enabled ? 'live'
    : 'idle'
  );
</script>

<div class="alerts">
  <!-- Master switch — the one that kills every channel at once -->
  <div class="row">
    <button
      type="button"
      role="switch"
      class="sw"
      aria-checked={ns.enabled}
      aria-label="Alerts on this device — {ns.enabled ? 'on' : 'off'}"
      onclick={toggleMaster}
    ><span class="sw-knob"></span></button>

    <div class="row-id">
      <h4 class="row-name"><Icon name="bell" size={13} /> Alerts on this device</h4>
      <p class="row-what">Badge, chime and phone alerts together. Per device — set it on the phone you actually carry.</p>
    </div>

    <span class="state" data-state={ns.enabled ? 'live' : 'off'}>
      <span class="dot" aria-hidden="true"></span>{ns.enabled ? 'On' : 'Off'}
    </span>
  </div>

  <!-- The OS channel — the only one that needs the browser's permission -->
  <div class="row">
    <span class="row-spacer" aria-hidden="true"></span>
    <div class="row-id">
      <h4 class="row-name"><Icon name="smartphone" size={13} /> Phone alerts when you're away</h4>
      {#if !ns.supported}
        <p class="row-what">This browser can't raise phone alerts. The badge and in-app chime still work.</p>
      {:else if ns.permission === 'granted'}
        <p class="row-what">Your phone buzzes only when you're not looking at the app, and only for the list below.</p>
      {:else if ns.permission === 'denied'}
        <p class="row-what warn-text">The browser has alerts blocked for this site. Turn them back on in the site settings beside the address bar, then come back here.</p>
      {:else}
        <p class="row-what">One browser prompt, then your phone can speak up when something on the list below happens while you're away.</p>
      {/if}
    </div>

    {#if ns.supported && ns.permission === 'default' && ns.enabled}
      <!-- The app's own button: a bare "btn btn-primary" here had no styles
           in this component and drew as a grey block. -->
      <span class="btn-ask"><Button variant="primary" size="sm" loading={asking} onclick={ask}>{#snippet children()}Turn on{/snippet}</Button></span>
    {:else}
      <span class="state" data-state={osState}>
        <span class="dot" aria-hidden="true"></span>{osLabel}
      </span>
    {/if}
  </div>

  <!-- The policy — read from notify.js, never restated -->
  <div class="policy">
    <p class="policy-head">Your phone only buzzes for</p>
    <ul class="policy-list">
      {#each INTERRUPT_REASONS as r (r)}
        <li class="policy-item"><span class="wdot wdot-cobalt" aria-hidden="true"></span>{r}</li>
      {/each}
    </ul>
    <p class="policy-rest">
      Real asks — a reschedule, a cancel, a date, a price — stay inside the app as a badge and a chime.
      Thanks, praise and payment notes stay quiet. Aged money owing raises a message one step, never to a buzz.
    </p>
    <span class="btn-sound"><Button variant="ghost" size="sm" onclick={previewSound}>
      {#snippet icon()}<Icon name="volume-2" size={12} />{/snippet}
      {#snippet children()}Preview the sound{/snippet}
    </Button></span>
  </div>
</div>

<style>
  .alerts { display: flex; flex-direction: column; }

  .row {
    display: flex;
    align-items: flex-start;
    gap: var(--s-3);
    padding: var(--s-3) 0;
    border-bottom: 1px solid var(--line);
  }
  /* Settings rows read words-then-switch, the switch at the row's end like
     every other on/off in Settings; the switch already says on or off, so
     the "● On" beside it goes. (The spacer held the old left column.) */
  .row > .sw { order: 3; }
  .row > .sw ~ .state { display: none; }
  .row-spacer { display: none; }
  .row-id { flex: 1; min-width: 0; }
  .row-name {
    margin: 0 0 3px;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    display: flex;
    align-items: center;
    gap: 7px;
  }
  .row-what { margin: 0; font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; }
  /* --warn is defined nowhere in the codebase, so the old
     `var(--warn, #f59e0b)` always resolved to raw Tailwind amber-500 — a
     pre-chroma-diet neon. The muted token is the law. */
  /* The status beside it already carries the amber dot; the sentence is ink. */
  .warn-text { color: var(--ink-1); }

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
  .state[data-state="off"] .dot { background: var(--ink-4); }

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
    /* Anchor for the touch hit-halo below — the switch stays 38x22 on
       screen, the finger gets 44. */
    border-radius: var(--r-pill);
    border: 1px solid var(--line-2);
    background: var(--bg-3);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .sw-knob {
    position: absolute;
    top: 3px; left: 3px;
    width: 14px; height: 14px;
    border-radius: 50%;
    background: var(--ink-3);
    transition: transform var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .sw[aria-checked="true"] { background: var(--accent-solid); border-color: var(--accent-solid); }
  .sw[aria-checked="true"] .sw-knob { transform: translateX(16px); background: #fff; }
  .sw:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  .btn-ask { flex: none; min-height: 32px; }

  /* Touch devices: the master switch is the single most important control on
     this screen and it was a 38x22 target — under the 44px floor every other
     control in the app clears. Invisible ::after halo (the pattern Shell uses
     for its exit-x), so the switch keeps its size and the thumb gets its
     rail. The button and the sound preview get real height at the same time. */
  @media (hover: none), (any-pointer: coarse) {
    .sw::after { content: ''; position: absolute; inset: -11px; }
    .btn-ask { min-height: 44px; }
    .btn-sound { min-height: 44px; }
  }

  .policy { padding: var(--s-3) 0 var(--s-2); }
  .policy-head {
    margin: 0 0 var(--s-2);
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
  }
  .policy-list {
    list-style: none;
    margin: 0 0 var(--s-2);
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .policy-item {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    padding: 5px 0;
    border-bottom: 1px solid var(--line);
  }
  .policy-item:last-child { border-bottom: 0; }
  .policy-rest { margin: 0 0 var(--s-3); font-size: var(--t-xs); color: var(--ink-3); line-height: 1.55; }
  .btn-sound { display: inline-flex; align-items: center; gap: 6px; }

  /* Page-local cosmetic collapse. 560, not 640: the breakpoint law allows
     exactly two system widths (960 chrome, 720 sheets) plus page-local
     560/480 for cosmetics, and this row wrap is cosmetic. */
  @media (max-width: 560px) {
    .row { flex-wrap: wrap; }
    .row > .state, .btn-ask { margin-left: 0; }
    .row-spacer { display: none; }
    .row:nth-child(2) .row-id { padding-left: 0; }
  }
</style>
