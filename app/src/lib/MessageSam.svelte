<script>
  // "Message Sam" — the founder, from inside the app. Goes to supportMessage
  // (functions/support-fns.js): Sam's phone buzzes, and the message waits on
  // /platform with the sender's email so he can answer. Lives at the foot of
  // the help sheet, under the guides.
  import { callFunction, actionFailed } from './firestore.js';
  import { route } from './router.svelte.js';
  import { DEMO } from './demo.js';
  import { toast } from './toast.svelte.js';
  import Icon from './Icon.svelte';

  let open = $state(false);
  let text = $state('');
  let phone = $state('');
  let busy = $state(false);
  let sent = $state(false);

  async function send() {
    if (busy || text.trim().length < 2) return;
    if (DEMO) { toast.info('The sample business can’t send messages — email crewdocket@gmail.com.'); return; }
    busy = true;
    try {
      await callFunction('supportMessage', { text, phone, route: String(route?.path || location.hash || '').slice(0, 80) });
      sent = true; text = '';
    } catch (e) {
      toast.error(actionFailed('send that', e));
    } finally {
      busy = false;
    }
  }
</script>

<div class="ms">
  {#if sent}
    <p class="ms-done"><Icon name="check" size={13} /> Sent. Sam usually answers the same day, by email{phone ? ' or text' : ''}.</p>
  {:else if !open}
    <button class="ms-open" type="button" onclick={() => open = true}>
      <Icon name="messages" size={14} /> Still stuck, or have an idea? <b>Message Sam</b>, who built CrewDocket
    </button>
  {:else}
    <label class="ms-l" for="ms-text">Message Sam</label>
    <textarea id="ms-text" rows="4" maxlength="2000" bind:value={text} placeholder="What’s going on, or what would make CrewDocket better for you?"></textarea>
    <input class="ms-phone" type="tel" bind:value={phone} placeholder="Phone (optional, if a text back is easier)" autocomplete="tel">
    <div class="ms-acts">
      <button class="ms-send" type="button" onclick={send} disabled={busy || text.trim().length < 2}>{busy ? 'Sending…' : 'Send'}</button>
      <button class="ms-cancel" type="button" onclick={() => open = false}>Not now</button>
    </div>
  {/if}
</div>

<style>
  .ms { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; }
  .ms-open { appearance: none; background: none; border: 0; padding: 6px 0; text-align: left; font: inherit; font-size: var(--t-sm); color: var(--ink-2); cursor: pointer; display: flex; gap: 8px; align-items: center; min-height: 44px; }
  .ms-open b { color: var(--cwc-cobalt-2, #5e9bff); font-weight: 600; }
  .ms-l { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .ms textarea, .ms-phone { width: 100%; box-sizing: border-box; border: 1px solid var(--line-2); border-radius: var(--r-sm); background: var(--bg-0); color: var(--ink-0); font: inherit; font-size: 16px; padding: 10px 12px; }
  .ms textarea { resize: vertical; min-height: 96px; }
  .ms-acts { display: flex; gap: 8px; }
  .ms-send { appearance: none; border: 0; border-radius: var(--r-sm); background: var(--cwc-cobalt, var(--accent)); color: #fff; font: inherit; font-weight: 600; min-height: 44px; padding: 0 18px; cursor: pointer; }
  .ms-send:disabled { opacity: .5; cursor: default; }
  .ms-cancel { appearance: none; background: none; border: 0; color: var(--ink-3); font: inherit; min-height: 44px; padding: 0 10px; cursor: pointer; }
  .ms-done { margin: 0; font-size: var(--t-sm); color: var(--ink-1); display: flex; gap: 8px; align-items: center; }
  .ms textarea:focus-visible, .ms-phone:focus-visible, .ms-open:focus-visible, .ms-send:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
</style>
