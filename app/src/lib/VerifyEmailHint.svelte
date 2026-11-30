<script>
  // ─── "Confirm your email" ───────────────────────────────────────────
  // An owner's address is how they get back in (password reset) and who
  // customers' replies and receipts go to. Firebase sends the confirmation
  // link the moment the account exists (Signup → sendVerifyEmail); this row
  // stays on the dashboard until the address is confirmed, with a resend.
  // Owners only — crew sign in with a join code, not an email.
  import { onMount } from 'svelte';
  import { auth } from './firestore.js';
  import { sendVerifyEmail } from './verifyEmail.js';
  import { store } from './store.svelte.js';
  import { DEMO } from './demo.js';
  import { guide } from './guideState.svelte.js';
  import { toast } from './toast.svelte.js';
  import Icon from './Icon.svelte';

  let unverified = $state(false);
  let sending = $state(false);
  const isOwner = $derived(['owner', 'admin'].includes(store.currentUser?.role));

  async function check() {
    const u = auth.currentUser;
    if (DEMO || !u || !u.email) { unverified = false; return; }
    try { await u.reload(); } catch (_) { /* offline: use what we have */ }
    unverified = auth.currentUser?.emailVerified === false;
  }

  async function resend() {
    if (sending) return;
    sending = true;
    try {
      await sendVerifyEmail();
      toast.success(`Sent — check ${auth.currentUser?.email || 'your inbox'}`);
    } catch (e) {
      toast.error(e?.code === 'auth/too-many-requests' ? 'Sent a moment ago — give it a minute, and check spam.' : 'Couldn’t send it just now. Try again in a minute.');
    } finally {
      sending = false;
    }
  }

  onMount(() => {
    check();
    // Back from the email app with it confirmed: the row goes on its own.
    const onFocus = () => { if (unverified) check(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  });
</script>

{#if unverified && isOwner && !guide.present}
  <div class="vh" data-span="12" role="note">
    <Icon name="mail" size={16} />
    <p class="vh-text">
      <strong>Confirm your email.</strong>
      We sent a link to {auth.currentUser?.email}. It’s how you get back in if you forget your password.
    </p>
    <button class="vh-btn" type="button" onclick={resend} disabled={sending}>{sending ? 'Sending…' : 'Resend'}</button>
  </div>
{/if}

<style>
  .vh {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-2) 0 var(--s-3);
    border-bottom: 1px solid var(--line);
    color: var(--ink-2);
  }
  .vh-text { margin: 0; font-size: var(--t-sm); line-height: 1.45; }
  .vh-text strong { color: var(--ink-0); font-weight: 600; }
  .vh-btn {
    appearance: none; background: transparent; border: 1px solid var(--line);
    color: var(--ink-1); font: inherit; font-size: var(--t-sm);
    min-height: 44px; padding: 0 var(--s-3); border-radius: var(--r-sm); cursor: pointer;
  }
  .vh-btn:disabled { opacity: .6; cursor: default; }
  .vh-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
</style>
