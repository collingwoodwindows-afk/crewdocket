<script>
  // "Add a card to start your free trial" — shown to the owner of a business
  // that signed up after cards became required (orgs/{o}.cardRequired, set by
  // createOrg) and hasn't added one yet. Billing status supplies the trial
  // end that Stripe Checkout can honor. Crew and older businesses never see this.
  import { onMount } from 'svelte';
  import { store } from './store.svelte.js';
  import { callFunction, actionFailed } from './firestore.js';
  import { route } from './router.svelte.js';
  import { toast } from './toast.svelte.js';
  import { DEMO } from './demo.js';

  let needed = $state(false);
  let info = $state(null);
  let busy = $state(false);
  let finishing = $state(false);

  const isOwner = () => ['owner', 'admin'].includes(store.currentUser?.role);
  const backFromCheckout = () => { const q = route.query; if (q && typeof q === 'object' && 'get' in q) return q.get('billing'); if (q && typeof q === 'object') return q.billing || null; return new URLSearchParams(String(q || location.hash.split('?')[1] || '')).get('billing'); };

  async function check() {
    try { info = await callFunction('billingStatus', {}); needed = !!info?.cardNeeded; }
    catch { needed = false; }   // never lock anyone out because a check failed
  }

  onMount(async () => {
    if (DEMO || !isOwner()) return;
    await check();
    // Just back from Stripe: the webhook that records the card can land a
    // second or two after the redirect. Wait for it instead of re-asking.
    if (needed && backFromCheckout() === 'done') {
      finishing = true;
      for (let i = 0; i < 8 && needed; i++) { await new Promise((r) => setTimeout(r, 1500)); await check(); }
      finishing = false;
      if (!needed && info) toast.success('You’re all set.');
    }
  });

  async function go() {
    if (busy) return;
    busy = true;
    try {
      const r = await callFunction('billingCheckout', { requireTrial: !!info?.checkoutTrialEnd });
      if (!r?.url) throw new Error('Stripe checkout link unavailable');
      location.assign(r.url);
    } catch (e) {
      toast.error(actionFailed('open checkout', e));
      await check();
      busy = false;
    }
  }

  const endDay = $derived(info?.checkoutTrialEnd
    ? new Date(info.checkoutTrialEnd * 1000).toLocaleDateString('en-CA', { month: 'long', day: 'numeric' })
    : '');
  const price = $derived(info?.priceCents ? `$${(info.priceCents / 100).toFixed(info.priceCents % 100 ? 2 : 0)} ${String(info.currency || 'cad').toUpperCase()}` : '$49 CAD');
</script>

{#if needed}
  <div class="cg" role="dialog" aria-modal="true" aria-labelledby="cg-t">
    <div class="cg-card">
      <img src="/icon-192.png" alt="" width="56" height="56" class="cg-logo" />
      {#if finishing}
        <h1 id="cg-t">Finishing up…</h1>
        <p class="cg-sub">Saving your card with Stripe. This takes a few seconds.</p>
      {:else}
        <h1 id="cg-t">{endDay ? 'Start your free trial' : 'Subscribe to CrewDocket'}</h1>
        <p class="cg-sub">{endDay ? `Add a card to get access now. Your first charge is scheduled for ${endDay}.` : `Stripe will charge ${price} when you subscribe.`}</p>
        <ul class="cg-list">
          <li>Full access for your whole crew</li>
          <li>{price} a month</li>
          <li>{endDay ? 'Cancel in Settings before the first charge and pay nothing' : 'Manage or cancel your plan in Settings'}</li>
        </ul>
        <button type="button" class="cg-go" disabled={busy} onclick={go}>{busy ? 'Opening secure checkout…' : endDay ? 'Add card and start' : 'Continue to subscription checkout'}</button>
        <p class="cg-fine">Secure checkout by Stripe. CrewDocket never sees your card number.</p>
      {/if}
    </div>
  </div>
{/if}

<style>
  .cg { position: fixed; inset: 0; z-index: 4500; display: grid; place-items: center; padding: 20px; background: var(--v2-bg, var(--desk)); overflow: auto; }
  .cg-card { width: min(440px, 100%); background: var(--v2-bg, #fff); border: 1px solid var(--v2-line, #e2e8f0); border-radius: var(--r-lg); padding: 28px 24px 22px; box-shadow: 0 24px 60px rgba(15, 23, 42, .10); text-align: center; }
  .cg-logo { border-radius: var(--r-lg); }
  h1 { margin: 16px 0 6px; font-size: 24px; letter-spacing: -.008em; color: var(--v2-ink, var(--ink)); }
  .cg-sub { margin: 0; color: var(--v2-mute, var(--ink-1)); font-size: 15px; line-height: 1.5; }
  .cg-list { list-style: none; margin: 18px 0 20px; padding: 0; display: grid; gap: 8px; text-align: left; }
  .cg-list li { position: relative; padding-left: 26px; font-size: 14px; color: var(--v2-ink, var(--ink)); }
  .cg-list li::before { content: ''; position: absolute; left: 4px; top: 4px; width: 12px; height: 7px; border-left: 2px solid var(--v2-brand, var(--accent)); border-bottom: 2px solid var(--v2-brand, var(--accent)); transform: rotate(-45deg); }
  .cg-go { width: 100%; min-height: 50px; border: 0; border-radius: var(--r-lg); background: var(--v2-brand, var(--accent)); color: #fff; font: inherit; font-size: 16px; font-weight: 600; cursor: pointer; }
  .cg-go:disabled { opacity: .7; cursor: progress; }
  .cg-fine { margin: 12px 0 0; font-size: var(--t-label); color: var(--v2-mute, var(--ink-soft)); }
</style>
