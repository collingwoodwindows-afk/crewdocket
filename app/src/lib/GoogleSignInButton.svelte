<script>
  // "Continue with Google" on the sign-in screen, loaded after first paint so
  // the screen's boot budget (scripts/mobile-standard.test.mjs) stays put.
  // Owners who started with Google sign in the same way; a Google login with
  // no business is turned back (lib/googleSignup.js) with the way in.
  let disabled = $state(false);
  let err = $state(null);
  const onerror = (e) => { err = e; };
  const onbusy = (v) => { disabled = v; };

  // Load the Google code right after first paint, NOT on tap. Phones (iOS
  // Safari above all) only allow a popup straight from a tap; waiting on a
  // network import first spends that permission and the window is blocked,
  // which read on a phone as "Google sign-in does nothing".
  import { onMount } from 'svelte';
  let mod = null;      // the promise
  let ready = null;    // the loaded module, so a tap can use it with no await
  const load = () => (mod ||= import('./googleSignup.js').then((m) => (ready = m)));
  onMount(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); });

  async function go() {
    if (disabled) return;
    onerror(null);
    onbusy(true);
    try {
      const { googleSignIn } = ready || (await load());
      await googleSignIn();
      // The auth listener takes it from here.
    } catch (err) {
      onbusy(false);
      const c = String(err?.code || '');
      if (c.includes('popup-closed') || c.includes('cancelled-popup')) return;
      onerror(c === 'no-business'
        ? { text: `${err.email || 'That Google account'} isn’t connected to a business yet.`, hint: 'Tap “Start a workspace” below to set one up with it, or sign in with your email and password.' }
        : c.includes('popup-blocked')
          ? { text: 'Your browser blocked the Google window.', hint: 'Allow pop-ups for this page and try again.' }
          : { text: 'Google sign-in didn’t finish.', hint: 'Try again, or use your email and password.' });
    }
  }
</script>

<button type="button" class="gb" onclick={go} {disabled}>
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#047857" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
  Continue with Google
</button>
{#if err}<p class="gb-err" role="alert">{err.text} <span>{err.hint}</span></p>{/if}

<style>
  .gb {
    display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%;
    min-height: 46px; margin-top: 10px; border-radius: var(--r-md, 12px); border: 1px solid var(--line-2);
    background: transparent; color: var(--ink-0); font: inherit; font-weight: 600; cursor: pointer;
  }
  .gb:hover:not(:disabled) { border-color: var(--ink-3); }
  .gb:disabled { opacity: .6; cursor: progress; }
  .gb:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .gb-err { margin: 8px 0 0; font-size: var(--t-sm); color: var(--ink-1); }
  .gb-err span { display: block; color: var(--ink-3); font-size: var(--t-xs); }
</style>
