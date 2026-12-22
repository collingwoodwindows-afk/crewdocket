<script>
  // A join or signup link opened on a phone that is already signed in.
  //
  // #/join and #/signup live on the signed-out screen (LoginScreen's doors),
  // so a signed-in phone that opened a crew member's join link — or an owner
  // trying their own invite — used to get "Nothing lives at #/join". This says
  // who the phone is signed in as and offers the one move that works: sign out
  // (the URL, with its invite, stays put, so the join screen picks it up) —
  // or go back to the business they are already in.

  import Icon from './Icon.svelte';
  import { store } from './store.svelte.js';
  import { businessName } from './business.js';
  import { signOut } from './firestore.js';
  import { navigate } from './router.svelte.js';
  import { toast } from './toast.svelte.js';

  let { which = '/join' } = $props();

  const isJoin = $derived(which === '/join');
  const who = $derived(store.currentUser?.displayName || store.currentUser?.email || 'someone');
  const biz = $derived(businessName());
  let busy = $state(false);

  async function signOutAndGo() {
    if (busy) return;
    busy = true;
    try {
      await signOut();   // App.svelte swaps to the signed-out screen, which opens the door on this same URL
    } catch (e) {
      console.error(e);
      toast.error("Couldn't sign you out. Try again, or close the app.");
      busy = false;
    }
  }
</script>

<!-- Wrapped: the shell styles every direct child of <main>. -->
<div class="sid-wrap"><div class="sid">
  <span class="sid-mark" aria-hidden="true"><Icon name={isJoin ? 'crew' : 'plus'} size={18} /></span>
  <h1 class="sid-title">{isJoin ? 'This link is for joining a team' : 'Starting another business?'}</h1>
  <p class="sid-lead">
    This phone is signed in as <strong>{who}</strong>{biz ? ` at ${biz}` : ''}.
    {isJoin
      ? 'To use the join link here, sign out first — your own sign-in stays safe and you can come back to it any time.'
      : 'To sign up a new business on this phone, sign out first. Your account here stays as it is.'}
  </p>
  <div class="sid-acts">
    <button class="sid-btn sid-primary" type="button" onclick={signOutAndGo} disabled={busy}>
      {busy ? 'Signing out…' : (isJoin ? 'Sign out and join' : 'Sign out and sign up')}
    </button>
    <button class="sid-btn" type="button" onclick={() => navigate('/dashboard')} disabled={busy}>
      Stay{biz ? ` in ${biz}` : ''}
    </button>
  </div>
</div></div>

<style>
  .sid-wrap { width: 100%; }
  .sid { max-width: 440px; margin: clamp(32px, 10vh, 96px) auto 0; padding: 0 16px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: var(--s-3); color: var(--ink-2); }
  .sid-mark { width: 44px; height: 44px; border-radius: var(--r-lg); display: inline-flex; align-items: center; justify-content: center; color: var(--ink-0); background: rgba(15, 23, 42, 0.06); border: 1px solid var(--line-2); }
  .sid-title { margin: var(--s-2) 0 0; font-family: var(--font-display); font-size: var(--t-lg); font-weight: 600; color: var(--ink-0); letter-spacing: -.008em; }
  .sid-lead { margin: 0; font-size: var(--t-sm); line-height: 1.6; }
  .sid-lead strong { color: var(--ink-1); font-weight: 600; }
  .sid-acts { display: flex; flex-direction: column; gap: 8px; width: 100%; margin-top: var(--s-3); }
  .sid-btn { appearance: none; font: inherit; font-size: var(--t-sm); font-weight: 600; min-height: 46px; padding: 10px 16px; border-radius: var(--r-md); border: 1px solid var(--line-2); background: rgba(15, 23, 42, 0.048); color: var(--ink-1); cursor: pointer; }
  .sid-btn:hover:not(:disabled) { border-color: var(--line-3); color: var(--ink-0); }
  .sid-primary { background: var(--accent-solid); border-color: transparent; color: #fff; }
  .sid-primary:hover:not(:disabled) { background: var(--accent-solid-hover); color: #fff; }
  .sid-btn:disabled { opacity: 0.6; cursor: default; }
</style>
