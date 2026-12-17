<script>
  import { signIn, resetPassword } from '../lib/hq.svelte.js';
  let email = $state('');
  let password = $state('');
  let busy = $state(false);
  let msg = $state('');
  let bad = $state(false);
  async function submit(e) {
    e.preventDefault();
    busy = true; msg = ''; bad = false;
    try { await signIn(email, password); }
    catch (err) {
      bad = true;
      msg = /wrong-password|invalid-credential|user-not-found/.test(err?.code || '') ? 'That email and password don’t match your CrewDocket login.' : 'Couldn’t sign in. Check your signal and try again.';
    } finally { busy = false; }
  }
  async function reset() {
    if (!email.trim()) { bad = true; msg = 'Type your email first.'; return; }
    try { await resetPassword(email); bad = false; msg = 'Check your email for a reset link.'; }
    catch { bad = true; msg = 'Couldn’t send the reset email.'; }
  }
</script>

<main>
  <h1>Cullen HQ</h1>
  <p class="muted">Sign in with your CrewDocket login.</p>
  <form onsubmit={submit}>
    <label>Email<input type="email" autocomplete="username" bind:value={email} required></label>
    <label>Password<input type="password" autocomplete="current-password" bind:value={password} required></label>
    {#if msg}<p class="msg" class:bad role="status">{msg}</p>{/if}
    <button class="btn btn-go" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    <button class="btn btn-plain" type="button" onclick={reset}>Forgot password</button>
  </form>
</main>

<style>
  main { max-width: 420px; margin: 0 auto; min-height: 100%; padding: calc(env(safe-area-inset-top) + 72px) var(--space-4) 40px; display: flex; flex-direction: column; gap: 8px; }
  h1 { margin: 0; font-size: 34px; line-height: 38px; font-weight: 600; letter-spacing: -0.02em; }
  p { margin: 0 0 24px; }
  form { display: flex; flex-direction: column; gap: var(--space-3); }
  label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; line-height: 18px; font-weight: 500; color: var(--ink-muted); }
  input { min-height: var(--target); padding: 0 14px; border-radius: var(--radius-sm); border: 1px solid var(--line-strong); background: var(--surface-raised); color: var(--ink); font: inherit; font-size: 16px; }
  .msg { margin: 0; font-size: 13px; line-height: 18px; color: var(--bay); }
  .msg.bad { color: var(--danger); }
</style>
