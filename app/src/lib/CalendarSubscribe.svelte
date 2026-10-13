<script>
  // "Phone calendar": the schedule in Google, Apple or Outlook Calendar
  // through a private subscription link (functions/calendar-fns.js). The
  // office's link carries every job; a crew member's only theirs. The link is
  // made on first open and reused after; Reset kills it and makes a new one.
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import { canManage } from './store.svelte.js';
  import { callFunction, actionFailed } from './firestore.js';
  import { copyText } from './share.js';
  import { toast } from './toast.svelte.js';
  import { DEMO } from './demo.js';

  let open = $state(false);
  let link = $state(/** @type {{ url: string, webcal: string, scope: string } | null} */ (null));
  let busy = $state('');
  let err = $state('');
  let confirmReset = $state(false);

  const google = $derived(link ? 'https://calendar.google.com/calendar/r?cid=' + encodeURIComponent(link.webcal) : '');
  const office = $derived(canManage());

  async function load(reset = false) {
    if (DEMO) { err = 'Calendar links work in your own business — not in the demo.'; return; }
    busy = reset ? 'reset' : 'load';
    err = '';
    try {
      const r = await callFunction('calendarLink', reset ? { reset: true } : {});
      link = { url: r.url, webcal: r.webcal, scope: r.scope };
      if (reset) toast.success('New link made — the old one has stopped working. Subscribe again with this one.');
    } catch (e) {
      err = actionFailed(reset ? 'make a new link' : 'get your calendar link', e);
    } finally {
      busy = '';
      confirmReset = false;
    }
  }
  function show() {
    open = true;
    if (!link) load();
  }
  async function copy() {
    if (!link) return;
    // copyText says "Calendar link copied", or offers an on-screen Copy when the clipboard refuses.
    await copyText(link.url, 'Calendar link');
  }
</script>

<button type="button" class="cs-btn" onclick={show} title="Put your jobs in your phone's calendar" aria-label="Phone calendar">
  <Icon name="smartphone" size={14} /><span class="cs-lbl">Phone calendar</span>
</button>

<Modal bind:open title={office ? 'Every job in your phone\'s calendar' : 'Your jobs in your phone\'s calendar'} size="sm" onclose={() => (open = false)}>
  {#snippet children()}
    <div class="cs">
      <p class="cs-lead">Subscribe once and {office ? 'every job shows' : 'the jobs you\'re on show'} up in Google Calendar, Apple Calendar or Outlook — with the address, phone and notes. When a job moves here, it moves there too.</p>
      {#if err}
        <p class="cs-err" role="alert">{err}</p>
      {:else if !link}
        <p class="cs-note">Making your link…</p>
      {:else}
        <div class="cs-opts">
          <a class="cs-opt" href={link.webcal}><Icon name="calendar" size={15} /><span><b>Apple Calendar</b><small>iPhone, iPad, Mac</small></span></a>
          <a class="cs-opt" href={google} target="_blank" rel="noopener"><Icon name="calendar" size={15} /><span><b>Google Calendar</b><small>Android, or any browser</small></span></a>
          <button type="button" class="cs-opt" onclick={copy}><Icon name="copy" size={15} /><span><b>Copy the link</b><small>Outlook and anything else: "subscribe from URL"</small></span></button>
        </div>
        <p class="cs-note">Calendar apps check for changes on their own schedule — usually every few hours, so a job moved this morning may take a while to move there.</p>
        <p class="cs-note">This link is private — anyone who has it can see {office ? 'the schedule' : 'your jobs'}.
          {#if confirmReset}
            <span class="cs-confirm">Make a new one? The old one stops working everywhere it's subscribed.
              <button type="button" class="cs-link danger" onclick={() => load(true)} disabled={busy === 'reset'}>{busy === 'reset' ? 'Making…' : 'Yes, new link'}</button>
              <button type="button" class="cs-link" onclick={() => (confirmReset = false)}>Keep it</button></span>
          {:else}
            <button type="button" class="cs-link" onclick={() => (confirmReset = true)}>Shared it by mistake? Make a new link</button>
          {/if}
        </p>
      {/if}
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="cs-foot"><Button onclick={() => (open = false)}>{#snippet children()}Done{/snippet}</Button></div>
  {/snippet}
</Modal>

<style>
  .cs-btn {
    appearance: none; display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 12px;
    border: 1px solid var(--line-2); border-radius: var(--r-md); background: none; color: var(--ink-2);
    font: inherit; font-size: var(--t-sm); font-weight: 600; cursor: pointer; white-space: nowrap;
  }
  .cs-btn:hover { color: var(--ink-0); border-color: var(--ink-3); }
  @media (max-width: 720px) { .cs-lbl { display: none; } .cs-btn { width: 44px; justify-content: center; padding: 0; min-height: 44px; } }
  .cs { display: flex; flex-direction: column; gap: var(--s-3); }
  .cs-lead { margin: 0; font-size: var(--t-sm); color: var(--ink-1); line-height: 1.55; }
  .cs-err { margin: 0; font-size: var(--t-sm); color: var(--ink-1); }
  .cs-note { margin: 0; font-size: var(--t-xs); color: var(--ink-3); line-height: 1.55; }
  .cs-opts { display: flex; flex-direction: column; gap: 8px; }
  .cs-opt {
    appearance: none; display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 10px 14px; text-align: left;
    border: 1px solid var(--line-2); border-radius: var(--r-md); background: var(--bg-1); color: var(--ink-0);
    font: inherit; text-decoration: none; cursor: pointer;
  }
  .cs-opt:hover { border-color: var(--ink-3); }
  .cs-opt span { display: flex; flex-direction: column; gap: 2px; }
  .cs-opt b { font-size: var(--t-sm); font-weight: 600; }
  .cs-opt small { font-size: var(--t-xs); color: var(--ink-3); }
  .cs-link { appearance: none; background: none; border: 0; padding: 0; font: inherit; color: var(--cwc-cobalt-2); cursor: pointer; }
  .cs-link.danger { color: var(--red); font-weight: 600; margin: 0 8px; }
  .cs-confirm { color: var(--ink-1); }
  .cs-foot { display: flex; justify-content: flex-end; width: 100%; }
</style>
