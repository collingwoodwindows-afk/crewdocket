<script>
  // The dialog behind lib/moneyConfirm.svelte.js. Mounted once, in the Shell.
  // A NATIVE <dialog> opened with showModal(): it goes on the browser's top
  // layer, above every other popup. A plain fixed div sat UNDER the Pay /
  // Settle modals (themselves top-layer dialogs), so its Yes button could not
  // be tapped and the payment hung.
  import { onMount } from 'svelte';
  import { moneyAsk, answerMoney, registerMoneyDialog } from './moneyConfirm.svelte.js';
  let dlg = $state(null);
  let yesBtn = $state(null);
  // Lives straight under <body>: an open popup (Modal.svelte) makes the rest of
  // the app inert, and a confirm inside the app would be inert with it.
  onMount(() => {
    const off = registerMoneyDialog();
    if (dlg && dlg.parentNode !== document.body) document.body.appendChild(dlg);
    return () => { off(); try { dlg?.remove(); } catch { /* gone */ } };
  });
  $effect(() => {
    if (!dlg) return;
    if (moneyAsk.open && !dlg.open) { try { dlg.showModal(); } catch { dlg.setAttribute('open', ''); } queueMicrotask(() => yesBtn?.focus()); }
    if (!moneyAsk.open && dlg.open) dlg.close();
  });
</script>

<dialog bind:this={dlg} class="mc" aria-labelledby="mc-t" aria-describedby="mc-b"
  oncancel={(e) => { e.preventDefault(); answerMoney(false); }}
  onclick={(e) => { if (e.target === dlg) answerMoney(false); }}>
  {#if moneyAsk.open}
    <div class="mc-in" role="alertdialog" aria-modal="true">
      <h2 id="mc-t">{moneyAsk.title}</h2>
      {#if moneyAsk.body}<p id="mc-b">{moneyAsk.body}</p>{/if}
      <div class="mc-acts">
        <button type="button" class="mc-no" onclick={() => answerMoney(false)}>Cancel</button>
        <button type="button" class="mc-yes" class:danger={moneyAsk.danger} bind:this={yesBtn} onclick={() => answerMoney(true)}>{moneyAsk.confirmLabel}</button>
      </div>
    </div>
  {/if}
</dialog>

<style>
  .mc { border: 0; padding: 0; background: transparent; max-width: none; max-height: none; }
  .mc::backdrop { background: rgba(15, 23, 42, 0.42); }
  .mc-in { width: min(420px, calc(100vw - 32px)); background: var(--bg-1, #fff); color: var(--ink-0, var(--ink)); border-radius: var(--r-lg); padding: 22px 22px 18px; box-shadow: 0 24px 70px rgba(15, 23, 42, 0.28); }
  .mc h2 { margin: 0 0 6px; font-size: 18px; line-height: 1.3; letter-spacing: -.008em; }
  .mc p { margin: 0; color: var(--ink-2, var(--ink-1)); font-size: 14px; line-height: 1.5; }
  .mc-acts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
  .mc-acts button { appearance: none; font: inherit; font-size: 14px; font-weight: 600; min-height: 44px; padding: 0 16px; border-radius: var(--r-lg); cursor: pointer; }
  .mc-no { background: transparent; border: 1px solid var(--line-2, #cbd5e1); color: var(--ink-1, #1e293b); }
  .mc-yes { background: var(--accent-solid, var(--accent)); border: 0; color: #fff; }
  .mc-yes.danger { background: var(--red, var(--stamp-red)); }
  .mc-acts button:focus-visible { outline: 2px solid var(--focus-ring, var(--accent)); outline-offset: 2px; }
</style>
