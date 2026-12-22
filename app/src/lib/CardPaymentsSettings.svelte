<script>
  // Card payments: connect the business's own Stripe account, then every
  // invoice can carry a "Pay by card" link and marks itself paid when the
  // money clears (functions/stripe-fns.js). Stripe hosts the sign-up — bank
  // details and ID never touch CrewDocket. Money lands with the business;
  // CrewDocket's fee is taken per card payment, stated here up front.
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  import { store } from './store.svelte.js';
  import { callFunction, actionFailed } from './firestore.js';
  import { toast } from './toast.svelte.js';
  import { DEMO } from './demo.js';

  const isOwner = $derived(store.currentUser?.role === 'owner');
  let info = $state(null);      // stripeConnect status
  let busy = $state('');        // '' | 'start' | 'refresh' | 'dashboard'
  let loadFailed = $state(false);

  async function load() {
    loadFailed = false;
    if (DEMO) { info = { configured: true, feePct: 1, status: 'none' }; return; }
    try { info = await callFunction('stripeConnect', { action: 'status' }); }
    catch { loadFailed = true; }
  }

  async function act(action) {
    if (busy) return;
    busy = action;
    try {
      if (DEMO) { toast.info('The demo can’t connect a Stripe account.'); return; }
      const res = await callFunction('stripeConnect', { action });
      if (action === 'start' || action === 'dashboard') {
        if (res?.url) location.href = res.url;
        return;
      }
      info = { ...info, ...res, accountId: true };
      toast[res?.chargesEnabled ? 'success' : 'info'](res?.chargesEnabled ? 'Card payments are on' : 'Stripe is still checking your details');
    } catch (e) {
      toast.error(actionFailed(action === 'start' ? 'open Stripe' : action === 'dashboard' ? 'open your Stripe dashboard' : 'check with Stripe', e));
    } finally {
      busy = '';
    }
  }

  // Coming back from Stripe's sign-up (or its link having expired).
  onMount(async () => {
    await load();
    const q = location.hash.split('?')[1] || '';
    const back = new URLSearchParams(q).get('stripe');
    if (back && info?.configured) {
      history.replaceState(null, '', location.pathname + location.search + '#/settings?s=set-payments');
      if (back === 'return') act('refresh');
      else if (back === 'refresh' && isOwner) act('start');
    }
  });

  const fee = $derived(Number(info?.feePct) || 0);
</script>

<div class="cp">
  {#if loadFailed}
    <p class="cp-line">Couldn’t check card payments just now. <button class="cp-link" type="button" onclick={load}>Try again</button></p>
  {:else if !info}
    <p class="cp-line cp-dim" aria-busy="true">Checking…</p>
  {:else if !info.configured}
    <p class="cp-line"><Icon name="clock" size={13} /> Card payments are coming soon. Until then, invoices show your e-transfer details.</p>
  {:else if info.chargesEnabled || info.status === 'ready'}
    <div class="cp-have"><span class="cp-dot"></span><b>Card payments are on</b></div>
    <p class="cp-line">
      Any invoice can carry a secure “Pay by card” link — open the invoice and turn it on. When the
      customer pays, the invoice marks itself paid and you get a notification. Money goes to your bank
      on Stripe’s payout schedule.
    </p>
    <p class="cp-fee">CrewDocket’s fee: {fee}% of each card payment, on top of Stripe’s processing fee. Nothing on e-transfer, cash or cheque.</p>
    {#if isOwner}
      <div class="cp-acts">
        <Button variant="secondary" size="md" loading={busy === 'dashboard'} onclick={() => act('dashboard')}>
          {#snippet icon()}<Icon name="external" size={13} />{/snippet}
          {#snippet children()}Open Stripe dashboard{/snippet}
        </Button>
      </div>
    {/if}
  {:else if info.accountId}
    <div class="cp-have"><span class="cp-dot amber"></span><b>{info.status === 'review' ? 'Stripe is checking your details' : 'Finish setting up with Stripe'}</b></div>
    <p class="cp-line">
      {info.status === 'review'
        ? 'This usually takes a few minutes, sometimes a day. Card links switch on as soon as Stripe says yes.'
        : 'A few details are still needed — your bank account and who owns the business. Stripe asks for them, not CrewDocket.'}
    </p>
    {#if isOwner}
      <div class="cp-acts">
        <Button variant="primary" size="md" loading={busy === 'start'} onclick={() => act('start')}>
          {#snippet children()}{info.status === 'review' ? 'Review with Stripe' : 'Continue with Stripe'}{/snippet}
        </Button>
        <Button variant="ghost" size="md" loading={busy === 'refresh'} onclick={() => act('refresh')}>
          {#snippet children()}Check again{/snippet}
        </Button>
      </div>
    {/if}
  {:else if isOwner}
    <p class="cp-line">
      Let customers pay invoices by card — Visa, Mastercard, Amex, Apple Pay and Google Pay — from the
      link on their invoice. Paid invoices mark themselves paid. Setup is a few minutes on Stripe’s own
      secure page; you’ll need your bank account details.
    </p>
    <p class="cp-fee">CrewDocket’s fee: {fee}% of each card payment, on top of Stripe’s processing fee. No monthly charge, nothing on e-transfer.</p>
    <div class="cp-acts">
      <Button variant="primary" size="md" loading={busy === 'start'} onclick={() => act('start')}>
        {#snippet icon()}<Icon name="credit-card" size={14} />{/snippet}
        {#snippet children()}Set up card payments{/snippet}
      </Button>
    </div>
  {:else}
    <p class="cp-line">The owner can turn on card payments here.</p>
  {/if}
</div>

<style>
  .cp { display: flex; flex-direction: column; gap: var(--s-3); }
  .cp-have { display: flex; align-items: center; gap: 8px; color: var(--ink-0); font-size: var(--t-sm); }
  .cp-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--green, var(--stamp-green)); flex-shrink: 0; }
  .cp-dot.amber { background: var(--amber); }
  .cp-line { margin: 0; max-width: 62ch; font-size: var(--t-sm); line-height: 1.6; color: var(--ink-2); display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .cp-dim { color: var(--ink-3); }
  .cp-fee { margin: 0; font-size: var(--t-xs); color: var(--ink-3); max-width: 62ch; line-height: 1.5; }
  .cp-acts { display: flex; gap: var(--s-2); flex-wrap: wrap; }
  .cp-link { appearance: none; background: none; border: 0; padding: 0; font: inherit; color: var(--cwc-cobalt-2, #5e9bff); cursor: pointer; text-decoration: underline; }
</style>
