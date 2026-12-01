<script>
  // Messages, for a business that has no texting number yet.
  //
  // Without a number nothing can arrive here, so an empty inbox that says
  // "texts will land here" is a promise the app cannot keep. This says what
  // actually happens today — every Text button hands the message to the
  // phone — and what a number adds, in two short blocks, with the one action
  // that works right now.
  import Icon from '../Icon.svelte';
  import { textingDoor, checkTextingDoor } from '../textingDoor.svelte.js';
  import { store } from '../store.svelte.js';

  let { onnew = null } = $props();
  checkTextingDoor();
</script>

<section class="nn" aria-labelledby="nn-title">
  <header class="nn-head">
    <span class="eyebrow">Messages</span>
    <h1 id="nn-title" class="nn-title">Texts go out from your phone</h1>
    <p class="nn-lede">
      Every Text button in the app — on a job, a quote, an invoice — opens your phone's
      Messages app with the text already written. You press send. Nothing to set up.
    </p>
    {#if onnew}
      <button type="button" class="nn-go" onclick={onnew}>
        <Icon name="messages" size={15} /> Text someone now
      </button>
    {/if}
    <p class="nn-fine">On a computer the text is copied instead, with the number to send it to.</p>
  </header>

  <div class="nn-next">
    <p class="nn-next-head"><Icon name="phone" size={14} /> Your own business number</p>
    <p class="nn-next-body">
      A number customers text your business at. Replies land here for the whole office,
      reminders go out on time on their own, and you can text a list of customers at once.
    </p>
    {#if textingDoor.known && textingDoor.open}
      <a class="nn-link" href="#/settings?s=set-texting">Get a business number <Icon name="arrow-right" size={13} /></a>
    {:else if textingDoor.known && textingDoor.requested}
      <p class="nn-soon"><Icon name="check" size={13} /> You've asked for one. We'll set it up and let you know.</p>
    {:else if textingDoor.known && store.currentUser?.role === 'owner'}
      <!-- Not a search that can only say "not open yet": the owner asks, the
           CrewDocket team opens it from the platform console. -->
      <a class="nn-link" href="#/settings?s=set-texting">Ask for a business number <Icon name="arrow-right" size={13} /></a>
    {:else if textingDoor.known}
      <p class="nn-soon"><Icon name="clock" size={13} /> The owner can ask for one in Settings. Until then, texts go out from your phone.</p>
    {/if}
  </div>
</section>

<style>
  .nn {
    max-width: 640px;
    margin: 0 auto;
    padding: var(--s-6, 32px) var(--s-4, 16px);
    display: flex;
    flex-direction: column;
    gap: var(--s-5, 24px);
  }
  .nn-head { display: flex; flex-direction: column; gap: var(--s-3, 12px); align-items: flex-start; }
  .nn-title { margin: 0; font-size: var(--t-xl, 22px); font-weight: 700; color: var(--ink-0); line-height: 1.25; }
  .nn-lede { margin: 0; max-width: 60ch; font-size: var(--t-sm, 14px); line-height: 1.6; color: var(--ink-2); }
  .nn-go {
    display: inline-flex; align-items: center; gap: 8px;
    min-height: 44px; padding: 0 18px;
    border: 0; border-radius: var(--r-md, 10px);
    background: var(--cobalt, #1F6FB2); color: #fff;
    font: inherit; font-size: var(--t-sm, 14px); font-weight: 600; cursor: pointer;
  }
  .nn-fine { margin: 0; font-size: var(--t-xs, 12px); color: var(--ink-3); }
  .nn-next {
    border-top: 1px solid var(--line);
    padding-top: var(--s-4, 16px);
  }
  .nn-next-head {
    margin: 0 0 6px; display: flex; align-items: center; gap: 8px;
    font-size: var(--t-sm, 14px); font-weight: 600; color: var(--ink-1);
  }
  .nn-link { display: inline-flex; align-items: center; gap: 6px; margin-top: 10px; font-size: var(--t-sm, 14px); font-weight: 600; color: var(--cobalt, #1F6FB2); text-decoration: none; }
  .nn-next-body { margin: 0; max-width: 60ch; font-size: var(--t-sm, 14px); line-height: 1.6; color: var(--ink-3); }
  .nn-soon { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; font-size: var(--t-sm, 14px); color: var(--ink-2); }
</style>
