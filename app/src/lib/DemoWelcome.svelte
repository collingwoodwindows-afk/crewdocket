<script>
  // The public sample (the DEMO build with the 'demo' seed — an invented
  // company, every contact in a fiction range). Says so once per visit, and
  // again whenever the topbar's "Sample" chip is tapped ('demo:about'), with
  // the way into a real workspace. Loaded only when the app runs as the
  // sandbox; a real workspace never fetches this file.
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import { businessName } from './business.js';

  const SIGNUP = 'https://app.crewdocket.com/#/signup?ref=demo';
  const KEY = 'crewdocket.demoWelcomed';
  let open = $state(false);

  $effect(() => {
    let seen = false;
    try { seen = sessionStorage.getItem(KEY) === '1'; } catch (_) {}
    if (!seen) open = true;
    const on = () => { open = true; };
    window.addEventListener('demo:about', on);
    return () => window.removeEventListener('demo:about', on);
  });
  function close() {
    open = false;
    try { sessionStorage.setItem(KEY, '1'); } catch (_) {}
  }
</script>

<Modal bind:open title={businessName() || 'A sample business'} size="sm" onclose={close}>
  {#snippet children()}
    <div class="dw">
      <p class="dw-lead">A sample business, so you can try CrewDocket with nothing of your own in it.</p>
      <p>Open a job, build a quote, move a rainy day, mark something paid — tap anything. Nothing here is real, nothing is sent for you, and it all resets when you reload.</p>
      <p class="dw-small">When you start your own, it starts empty — your trade’s services are in the price book, ready for your prices.</p>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="dw-foot">
      <Button variant="ghost" onclick={close}>{#snippet children()}Look around{/snippet}</Button>
      <a class="dw-cta" href={SIGNUP}>Start your own — free</a>
    </div>
  {/snippet}
</Modal>

<style>
  .dw { display: flex; flex-direction: column; gap: 10px; }
  .dw p { margin: 0; font-size: var(--t-sm); line-height: 1.6; color: var(--ink-2); }
  .dw .dw-lead { font-size: var(--t-md, 16px); color: var(--ink-0); line-height: 1.5; }
  .dw .dw-small { font-size: var(--t-xs); color: var(--ink-3); }
  .dw-foot { display: flex; justify-content: flex-end; align-items: center; gap: 8px; width: 100%; flex-wrap: wrap; }
  .dw-cta { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 18px; border-radius: var(--r-sm); background: var(--cwc-cobalt, var(--accent)); color: #fff; font-weight: 600; font-size: var(--t-sm); text-decoration: none; }
  .dw-cta:hover { filter: brightness(1.08); }
  .dw-cta:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
</style>
