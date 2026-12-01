<script>
  // The dialog behind lib/moneyConfirm.svelte.js. Mounted once, in App.
  import { onMount } from 'svelte';
  import { moneyAsk, answerMoney, registerMoneyDialog } from './moneyConfirm.svelte.js';
  let yesBtn = $state(null);
  onMount(() => registerMoneyDialog());
  $effect(() => { if (moneyAsk.open) queueMicrotask(() => yesBtn?.focus()); });
  function onKey(e) {
    if (!moneyAsk.open) return;
    if (e.key === 'Escape') { e.preventDefault(); answerMoney(false); }
  }
</script>

<svelte:window onkeydown={onKey} />

{#if moneyAsk.open}
  <div class="mc-scrim" role="presentation" onclick={() => answerMoney(false)}></div>
  <div class="mc" role="alertdialog" aria-modal="true" aria-labelledby="mc-t" aria-describedby="mc-b">
    <h2 id="mc-t">{moneyAsk.title}</h2>
    {#if moneyAsk.body}<p id="mc-b">{moneyAsk.body}</p>{/if}
    <div class="mc-acts">
      <button type="button" class="mc-no" onclick={() => answerMoney(false)}>Cancel</button>
      <button type="button" class="mc-yes" class:danger={moneyAsk.danger} bind:this={yesBtn} onclick={() => answerMoney(true)}>{moneyAsk.confirmLabel}</button>
    </div>
  </div>
{/if}

<style>
  .mc-scrim { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.42); z-index: 9998; }
  .mc { position: fixed; z-index: 9999; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(420px, calc(100vw - 32px)); background: var(--bg-1, #fff); color: var(--ink-0, #0f172a); border-radius: 16px; padding: 22px 22px 18px; box-shadow: 0 24px 70px rgba(15, 23, 42, 0.28); }
  .mc h2 { margin: 0 0 6px; font-size: 18px; line-height: 1.3; letter-spacing: -0.01em; }
  .mc p { margin: 0; color: var(--ink-2, #475569); font-size: 14px; line-height: 1.5; }
  .mc-acts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
  .mc-acts button { appearance: none; font: inherit; font-size: 14px; font-weight: 600; min-height: 44px; padding: 0 16px; border-radius: 10px; cursor: pointer; }
  .mc-no { background: transparent; border: 1px solid var(--line-2, #cbd5e1); color: var(--ink-1, #1e293b); }
  .mc-yes { background: var(--accent-solid, #059669); border: 0; color: #fff; }
  .mc-yes.danger { background: var(--red, #dc2626); }
  .mc-acts button:focus-visible { outline: 2px solid var(--focus-ring, #059669); outline-offset: 2px; }
</style>
