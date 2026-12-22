<script>
  // The business's own CrewDocket plan: the free trial, subscribing, and
  // Stripe's page for card changes, receipts and cancelling
  // (functions/billing-fns.js). Shows nothing at all until billing is
  // switched on for CrewDocket (billingStatus answers open: false).
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import Button from './Button.svelte';
  import { store } from './store.svelte.js';
  import { callFunction, actionFailed } from './firestore.js';
  import { toast } from './toast.svelte.js';
  import { DEMO } from './demo.js';

  let { onState = () => {} } = $props();

  const isOwner = $derived(['owner', 'admin'].includes(store.currentUser?.role));
  let info = $state(null);
  let busy = $state('');
  let loadFailed = $state(false);

  async function load() {
    loadFailed = false;
    if (DEMO) { info = { open: false }; onState(info); return; }
    try { info = await callFunction('billingStatus', {}); onState(info); }
    catch { loadFailed = true; }
  }

  async function go(fn) {
    if (busy) return;
    busy = fn;
    try {
      const res = await callFunction(fn, fn === 'billingCheckout' ? { requireTrial: !!info?.checkoutTrialEnd } : {});
      if (!res?.url) throw new Error('Stripe link unavailable');
      location.href = res.url;
    } catch (e) {
      toast.error(actionFailed(fn === 'billingCheckout' ? 'open checkout' : 'open your billing page', e));
      if (fn === 'billingCheckout') await load();
    } finally {
      busy = '';
    }
  }

  onMount(async () => {
    await load();
    const q = location.hash.split('?')[1] || '';
    const back = new URLSearchParams(q).get('billing');
    if (back) {
      history.replaceState(null, '', location.pathname + location.search + '#/settings?s=set-plan');
      if (back === 'done') toast.success('Thanks — your CrewDocket plan is set up');
    }
  });

  const price = $derived(info?.priceCents ? `$${(info.priceCents / 100).toFixed(info.priceCents % 100 ? 2 : 0)}` : '');
  const cur = $derived(String(info?.currency || 'cad').toUpperCase());
  const day = (iso) => iso ? new Date(iso).toLocaleDateString('en-CA', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
</script>

{#if loadFailed}
  <p class="pl-line">Couldn’t check your plan just now. <button class="pl-link" type="button" onclick={load}>Try again</button></p>
{:else if !info}
  <p class="pl-line pl-dim" aria-busy="true">Checking…</p>
{:else if !info.open}
  <p class="pl-line"><Icon name="check" size={13} /> CrewDocket is free right now — for you and your whole crew.</p>
{:else}
  <div class="pl">
    {#if info.state === 'free'}
      <div class="pl-have"><span class="pl-dot"></span><b>Free plan</b></div>
      <p class="pl-line">This business uses CrewDocket free. Nothing to pay.</p>
    {:else if info.state === 'active'}
      <div class="pl-have"><span class="pl-dot"></span><b>{info.cancelAtPeriodEnd ? `Ends ${day(info.paidThrough)}` : 'Subscribed'}</b></div>
      <p class="pl-line">
        {price} {cur} a month, your whole team included.
        {#if info.paidThrough && !info.cancelAtPeriodEnd}Next payment {day(info.paidThrough)}.{/if}
        {#if info.cancelAtPeriodEnd}Everything keeps working until then; you can turn it back on any time.{/if}
      </p>
    {:else if info.state === 'trial'}
      <div class="pl-have"><span class="pl-dot amber"></span><b>Free trial · {info.daysLeft} day{info.daysLeft === 1 ? '' : 's'} left</b></div>
      <p class="pl-line">
        Your trial runs until {day(info.trialEndsAt)}. After that CrewDocket is {price} {cur} a month for the whole
        business — every crew member included, no per-user fees.
        {#if info.checkoutTrialEnd === null}If you subscribe now, Stripe will charge you at checkout.{/if}
      </p>
    {:else if info.state === 'past_due'}
      <div class="pl-have"><span class="pl-dot red"></span><b>Payment didn’t go through</b></div>
      <p class="pl-line">Update your card to keep things running smoothly. Nothing has been switched off.</p>
    {:else}
      <div class="pl-have"><span class="pl-dot red"></span><b>Your free trial has ended</b></div>
      <p class="pl-line">
        Your jobs, clients and invoices are all still here. Subscribe to keep using CrewDocket —
        {price} {cur} a month for the whole business.
      </p>
    {/if}

    {#if isOwner && info.state !== 'free'}
      <div class="pl-acts">
        {#if info.state !== 'active' || info.cancelAtPeriodEnd}
          {#if info.state === 'past_due' && info.hasCustomer}
            <Button variant="primary" size="md" loading={busy === 'billingPortal'} onclick={() => go('billingPortal')} disabled={!info.configured}>
              {#snippet icon()}<Icon name="credit-card" size={14} />{/snippet}
              {#snippet children()}Update card{/snippet}
            </Button>
          {:else}
            <Button variant="primary" size="md" loading={busy === 'billingCheckout'} onclick={() => go('billingCheckout')} disabled={!info.configured}>
              {#snippet icon()}<Icon name="credit-card" size={14} />{/snippet}
              {#snippet children()}{info.cancelAtPeriodEnd ? 'Keep my plan' : 'Subscribe'}{/snippet}
            </Button>
          {/if}
        {/if}
        {#if info.hasCustomer}
          <Button variant="secondary" size="md" loading={busy === 'billingPortal' && info.state !== 'past_due'} onclick={() => go('billingPortal')} disabled={!info.configured}>
            {#snippet children()}Card, receipts and cancelling{/snippet}
          </Button>
        {/if}
      </div>
      <p class="pl-fine">Payments are handled by Stripe. Cancel any time from the same page; you keep everything you paid for until the end of the month.</p>
    {:else if !isOwner}
      <p class="pl-fine">The owner manages the plan.</p>
    {/if}
  </div>
{/if}

<style>
  .pl { display: flex; flex-direction: column; gap: var(--s-3); }
  .pl-have { display: flex; align-items: center; gap: 8px; color: var(--ink-0); font-size: var(--t-sm); }
  .pl-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--green, var(--stamp-green)); flex-shrink: 0; }
  .pl-dot.amber { background: var(--amber); }
  .pl-dot.red { background: var(--red, #ef4444); }
  .pl-line { margin: 0; max-width: 62ch; font-size: var(--t-sm); line-height: 1.6; color: var(--ink-2); display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
  .pl-dim { color: var(--ink-3); }
  .pl-fine { margin: 0; font-size: var(--t-xs); color: var(--ink-3); max-width: 62ch; line-height: 1.5; }
  .pl-acts { display: flex; gap: var(--s-2); flex-wrap: wrap; }
  .pl-link { appearance: none; background: none; border: 0; padding: 0; font: inherit; color: var(--cwc-cobalt-2, #5e9bff); cursor: pointer; text-decoration: underline; }
</style>
