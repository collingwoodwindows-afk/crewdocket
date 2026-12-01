<script>
  // Add a person to the team, or give an existing one a code for a new phone.
  //
  // The owner types a name and picks a role; the server (functions
  // createInvite) puts them on the roster and hands back a six-digit code and
  // a link. The person opens the link — or types the code at #/join — and is
  // signed in with no password. Codes last a week and work once.
  import { untrack } from 'svelte';
  import Modal from './Modal.svelte';
  import TextField from './TextField.svelte';
  import Button from './Button.svelte';
  import SegmentedTabs from './SegmentedTabs.svelte';
  import Icon from './Icon.svelte';
  import { store } from './store.svelte.js';
  import { callFunction, actionFailed } from './firestore.js';
  import { appOrigin } from './env.js';
  import { businessName, examplePhone } from './business.js';
  import { toast } from './toast.svelte.js';
  import { DEMO } from './demo.js';
  import { saveSettings, defaultCleanerPct } from './settings.svelte.js';

  let {
    open = $bindable(false),
    name: presetName = '',      // prefill, e.g. a roster row without a login
    phone: presetPhone = '',
    reissueFor = '',            // a member's uid: a new code for a new phone
    onclose = null
  } = $props();

  let name = $state('');
  let phone = $state('');
  let role = $state('cleaner');
  let busy = $state(false);
  let error = $state('');
  let result = $state(null);   // { code, link, expiresAt, name, key }
  // How a new crew member is paid — asked here so there is no second trip to
  // settings: a share of each job (the default) or by the hour.
  let payBasis = $state('share');
  let payValue = $state('');

  const isOwner = $derived(store.currentUser?.role === 'owner');
  const canSetPay = $derived(['owner', 'admin'].includes(store.currentUser?.role));
  const defaultSharePct = () => String(Math.round(defaultCleanerPct() * 1000) / 10);
  function pickPay(b) {
    payBasis = b;
    payValue = b === 'hourly' ? '' : defaultSharePct();
  }
  const roleTabs = $derived([
    { key: 'cleaner', label: 'Crew' },
    { key: 'sales', label: 'Sales' },
    ...(isOwner ? [{ key: 'admin', label: 'Admin' }] : [])
  ]);
  const roleHelp = {
    cleaner: 'Sees their own jobs and what they earn — not your prices, anyone else’s pay or your leads.',
    sales: 'Runs leads, quotes and clients. Sees crew pay totals, never pay rates.',
    admin: 'Everything the owner can do, including pay.'
  };

  $effect(() => {
    if (open) {
      name = presetName || '';
      phone = presetPhone || '';
      role = 'cleaner';
      error = '';
      result = null;
      busy = false;
      payBasis = 'share';
      // untrack: saving this person's pay changes the settings this reads, and
      // must not re-run the reset and wipe the code they were just given.
      payValue = untrack(defaultSharePct);
    }
  });

  // `w` names the business on the join screen ("Join Ridgeline Gutters"). It is
  // only a heading: the invite token alone decides which business they join.
  const joinUrl = $derived(result ? `${appOrigin()}/#/join?invite=${result.link}${businessName() ? '&w=' + encodeURIComponent(businessName()) : ''}` : '');
  const message = $derived(result
    ? `You're on the ${businessName() || 'team'} app. Open this on your phone to join: ${joinUrl}\n(Or enter code ${result.code} at ${appOrigin()}/#/join — it works once, for a week.)`
    : '');
  const smsHref = $derived(result && phone
    ? `sms:${phone.replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(message)}`
    : '');
  // No number given: the phone's own share sheet (Messages, WhatsApp, email)
  // sends it in two taps, where "Copy the message" meant switching apps and
  // pasting. Only where the browser has one; desktop keeps Copy.
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  async function shareInvite() {
    try { await navigator.share({ text: message }); }
    catch (e) { if (e?.name !== 'AbortError') copy(message, 'Invite'); }
  }

  async function submit(e) {
    e?.preventDefault?.();
    if (busy) return;
    if (!reissueFor && !name.trim()) { error = 'Add their name — it is how jobs and pay find them.'; return; }
    const setsPay = !reissueFor && role === 'cleaner' && canSetPay;
    const payNum = Number(String(payValue).replace(/[$%,\s]/g, ''));
    if (setsPay && payBasis === 'hourly' && !(payNum > 0 && payNum <= 500)) { error = 'Enter what you pay an hour, e.g. 25.'; return; }
    if (setsPay && payBasis === 'share' && !(payNum >= 0 && payNum <= 100)) { error = 'Enter their share of each job, 0 to 100%.'; return; }
    error = '';
    busy = true;
    try {
      if (DEMO) {
        await new Promise((r) => setTimeout(r, 300));
        result = { code: String(100000 + Math.floor(Math.random() * 899999)), link: 'demo-link-not-real-0000', name: name.trim() };
      } else {
        result = await callFunction('createInvite', reissueFor
          ? { reissueFor }
          : { name: name.trim(), role, phone: phone.trim() });
        // Their pay, filed under the key the server gave them. A failure here
        // does not undo the invite — it says so, and the crew page can set it.
        if (setsPay && result?.key) {
          const k = String(result.key).toLowerCase();
          const writes = payBasis === 'hourly'
            ? [{ path: `pay.hourlyRate.${k}`, value: Math.round(payNum * 100) / 100 }]
            : (Math.abs(payNum / 100 - defaultCleanerPct()) > 1e-9 ? [{ path: `pay.cleanerPct.${k}`, value: Math.round(payNum * 10) / 1000 }] : []);
          if (writes.length) {
            try { await saveSettings(writes, { reason: `How ${name.trim()} is paid` }); }
            catch (e) { toast.warn(`Invite made — but their pay didn't save. Set it on their crew page.`); }
          }
        }
      }
    } catch (err) {
      error = String(err?.message || '') || actionFailed('add them', err);
    } finally {
      busy = false;
    }
  }

  async function copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${what} copied`);
    } catch {
      toast.warn('Copy did not work — select it and copy by hand.');
    }
  }

  function close() {
    open = false;
    onclose?.();
  }
</script>

<Modal bind:open title={reissueFor ? 'A code for a new phone' : (presetName ? `A join code for ${presetName}` : 'Add a person')} size="sm" onclose={close}>
  {#snippet children()}
    <div class="inv">
      {#if !result}
        <form class="inv-form" onsubmit={submit} novalidate>
          {#if reissueFor}
            <p class="inv-lede">
              {presetName || 'They'} will get a one-time code that signs them in on the new phone —
              same jobs, same pay history.
            </p>
          {:else}
            <TextField label="Name" bind:value={name} kind="name" placeholder="First name is fine"
              hint="Jobs and pay are matched on this name, so use the one the team uses." />
            <div class="inv-row">
              <span class="inv-label">Role</span>
              <SegmentedTabs bind:value={role} tabs={roleTabs} label="Role" />
              <p class="inv-help">{roleHelp[role]}</p>
            </div>
            {#if role === 'cleaner' && canSetPay}
              <div class="inv-row">
                <span class="inv-label">Pay</span>
                <SegmentedTabs value={payBasis} onchange={pickPay} tabs={[{ key: 'share', label: 'Share of each job' }, { key: 'hourly', label: 'By the hour' }]} label="How they are paid" />
                <label class="inv-pay" for="inv-pay">
                  {#if payBasis === 'hourly'}<span class="inv-affix">$</span>{/if}
                  <input id="inv-pay" class="inv-pay-in" type="text" inputmode="decimal" bind:value={payValue} placeholder={payBasis === 'hourly' ? '25' : ''} />
                  <span class="inv-affix">{payBasis === 'hourly' ? 'an hour' : '% of each job'}</span>
                </label>
              </div>
            {/if}
            <TextField label="Mobile (optional)" bind:value={phone} kind="phone"
              placeholder={examplePhone('0100') || 'Their mobile'}
              hint="Lets you text them the link in one tap." />
          {/if}
          {#if error}<p class="inv-error" role="alert">{error}</p>{/if}
        </form>
      {:else}
        <div class="inv-done">
          <p class="inv-lede">Send this to {result.name || 'them'}. It works once, for a week.</p>
          <!-- The code is its own copy button: the thing you'd reach for is the
               thing you tap. -->
          <button type="button" class="inv-code num" aria-label="Join code {result.code} — tap to copy"
            onclick={() => copy(result.code, 'Code')}>
            {result.code.slice(0, 3)} {result.code.slice(3)}
            <span class="inv-code-hint">tap to copy</span>
          </button>
          <div class="inv-link">{joinUrl}</div>
          <div class="inv-acts">
            {#if smsHref}
              <Button href={smsHref}>
                {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
                {#snippet children()}Text it to them{/snippet}
              </Button>
            {:else if canShare}
              <Button onclick={shareInvite}>
                {#snippet icon()}<Icon name="send" size={14} />{/snippet}
                {#snippet children()}Send it…{/snippet}
              </Button>
            {/if}
            <Button variant={smsHref || canShare ? 'secondary' : 'primary'} onclick={() => copy(message, 'Invite')}>
              {#snippet icon()}<Icon name="copy" size={14} />{/snippet}
              {#snippet children()}Copy the message{/snippet}
            </Button>
          </div>
          <p class="inv-help"><Icon name="smartphone" size={12} /> They open the link, tap Join, and they are in — no password to remember.</p>
        </div>
      {/if}
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="inv-foot">
      {#if result}
        <Button onclick={close}>Done</Button>
      {:else}
        <Button variant="ghost" onclick={close} disabled={busy}>Cancel</Button>
        <Button onclick={submit} loading={busy}>{reissueFor || presetName ? 'Make the code' : 'Add and get a code'}</Button>
      {/if}
    </div>
  {/snippet}
</Modal>

<style>
  .inv { display: flex; flex-direction: column; gap: var(--s-4); }
  .inv-form { display: flex; flex-direction: column; gap: var(--s-4); }
  .inv-row { display: flex; flex-direction: column; gap: var(--s-2); }
  .inv-pay { display: inline-flex; align-items: center; gap: 6px; align-self: flex-start; min-height: 44px; padding: 0 10px; border: 1px solid var(--line-2); border-radius: var(--r-md); }
  .inv-pay:focus-within { border-color: var(--accent-solid); }
  .inv-pay-in { font: inherit; font-size: 16px; width: 6ch; background: none; border: 0; outline: none; color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .inv-affix { color: var(--ink-3); font-size: var(--t-sm); }
  .inv-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .inv-lede { margin: 0; font-size: var(--t-sm); color: var(--ink-2); line-height: 1.5; }
  .inv-help { margin: 0; font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; display: flex; gap: 6px; align-items: flex-start; }
  .inv-error { margin: 0; font-size: var(--t-sm); color: var(--red); }
  .inv-done { display: flex; flex-direction: column; gap: var(--s-3); }
  .inv-code {
    display: flex; flex-direction: column; align-items: center; gap: 2px;
    width: 100%; border: 0; background: transparent; cursor: pointer; font: inherit;
    font-size: 40px; font-weight: 700; letter-spacing: 0.08em; color: var(--ink-0);
    font-variant-numeric: tabular-nums; text-align: center; padding: var(--s-3) 0;
    border-radius: var(--r-md);
  }
  .inv-code:hover { background: var(--bg-2, rgba(15, 23, 42, 0.036)); }
  .inv-code-hint { font-size: var(--t-xs); font-weight: 500; letter-spacing: 0; color: var(--ink-3); }
  .inv-link {
    font-size: var(--t-xs); color: var(--ink-3); word-break: break-all;
    padding: var(--s-2) var(--s-3); border: 1px solid var(--line); border-radius: var(--r-md);
  }
  .inv-acts { display: flex; flex-wrap: wrap; gap: var(--s-2); }
  .inv-foot { display: flex; justify-content: flex-end; gap: var(--s-2); width: 100%; }
</style>
