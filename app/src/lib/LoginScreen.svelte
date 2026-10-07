<script module>
  // Module scope: the two decisions on this screen that are pure functions of
  // their input and nothing else. They live here so a headless harness can
  // assert them directly — no DOM, no Firebase project, no build step. A rule
  // about credentials that only exists inside a component's closure is a rule
  // nothing can test and everything can drift from.

  /**
   * The synthetic domain crew accounts live on.
   *
   * It is the same suffix `functions/auth.js` exports as `EMAIL_SUFFIX`. It
   * exists so Firebase Auth, which requires an email-shaped identifier, will
   * accept a first name — the domain has no mail server and never will.
   */

  /**
   * Firebase Auth's own password floor. Stated, never worked around.
   *
   * This screen used to expand a too-short entry into the real stored
   * credential on the client. That is gone; this constant is what replaced it.
   */
  export const MIN_PW_LEN = 6;

  /**
   * Can Firebase's own reset email reach this person? True for anything shaped
   * like a real address. Owners and office staff sign in with the email they
   * were set up with; crew have no password at all (they join with a code).
   */
  /**
   * Where the last successful email is kept, so tomorrow morning is one
   * field of typing instead of two. Never a password, never a token.
   *
   * HOISTED OUT OF THE COMPONENT because it is no longer only this file's. The
   * signup screen writes it the instant a workspace is created — it signs in
   * through `signIn()` directly, so this card never runs and never remembered
   * the one person in the product who has typed their address exactly once.
   * `Signup.svelte` restates the literal rather than importing it (this file
   * dynamically imports that one; importing back would close the cycle), and
   * `front-door.test.mjs` asserts the two spellings agree.
   */
  export const REMEMBER_KEY = 'cwc.lastUser';

  export function isDeliverableIdentifier(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
  }
</script>

<script>
  // THE FRONT DOOR. First screen anyone sees — crew on a phone in a driveway,
  // Sam on a desktop. CARBON: one card on one canvas, flat cobalt, hairlines.
  //
  // Failure is the common case here (typo'd password on a cold morning), so
  // the error state is designed, not delegated to a toast that vanishes:
  // it renders inline under the fields, announces itself, marks the field
  // invalid, and puts the cursor back where the fix happens.

  import { signIn, auth } from './firestore.js';
  import { sendPasswordResetEmail } from 'firebase/auth';
  import Icon from './Icon.svelte';
  import { toast } from './toast.svelte.js';
  import { tick, untrack } from 'svelte';
  import { route, navigate } from './router.svelte.js';
    import { SELF_SERVE_SIGNUP, CREW_INVITE_JOIN, preAuthDoor } from './onboardingFlags.js';
  // WHITE-LABEL: the first screen of the product cannot name one business in
  // its source. Everything identity-shaped here resolves through business.js,
  // which falls through to today's compiled literals — so this screen renders
  // byte-for-byte what it rendered before for the current operator, and
  // renders the NEXT operator's name the moment they save one.
  import {
    shortName, appName, websiteUrl, website
  } from './business.js';

  // ─── THE FIRST-PAINT HAND-OFF ────────────────────────────────────────────
  // `v2/index.html` writes a static picture of this card into #app at parse
  // time, because measured on the deployed build this screen's first pixel
  // arrived at 2484ms — the whole delay was an empty <body>, not the network.
  // `main.js` reads the picture's two fields back out and clears it a tick
  // before this component mounts. Two things cross that seam, and both are
  // read ONCE, synchronously, at init — before the first render — so nothing
  // on screen moves after the user can see it:
  //
  //   • what they had already typed. A crew member starts typing the instant
  //     a field appears; without this those keystrokes die with the picture.
  //   • whether the picture was actually shown. If it was, this card must not
  //     play its 8px entrance — animating in over pixels that are already
  //     there is a flicker, and stillness is the law anyway.
  //
  // The handle is deleted on read. Nothing is stored and nothing is sent.
  function readBootHandoff() {
    const empty = { user: '', pw: '', fromPlaceholder: false };
    if (typeof window === 'undefined') return empty;
    let fromPlaceholder = false;
    try {
      fromPlaceholder = document.documentElement.getAttribute('data-cwc-ph') === 'login';
      if (fromPlaceholder) document.documentElement.removeAttribute('data-cwc-ph');
    } catch { /* nothing here is worth a broken login screen */ }
    let typed = null;
    try {
      typed = window.__cwcBootFields || null;
      delete window.__cwcBootFields;
    } catch { /* noop */ }
    return {
      user: String(typed?.user || ''),
      pw: String(typed?.pw || ''),
      fromPlaceholder
    };
  }
  const bootHandoff = readBootHandoff();

  // ─── `cwc:lastSession` — A PAINT HINT, AND ONLY THAT ─────────────────────
  // index.html's placeholder chooser is the ONLY reader of this key in the
  // repository, and all it decides is which picture to paint before any of
  // the app's JavaScript has run. Three values, and the third is the point:
  //
  //   '1'      a sign-in landed on this device  → neutral skeleton
  //   '0'      this device is KNOWN signed out  → the static sign-in card
  //   absent   unknown — never ran this build   → neutral skeleton
  //
  // SIGN-OUT WRITES '0', IT DOES NOT REMOVE THE KEY, and that is deliberate.
  // "Absent" has to keep meaning "I don't know", because on the first launch
  // after this ships every crew phone already holding a live Firebase session
  // is absent — and reading that as "signed out" would flash a sign-in card
  // at an operator standing at a customer's door. The card requires positive
  // evidence; everything else paints the neutral shape.
  //
  // No guard, no route decision and no data read may ever consult this. The
  // moment it is read anywhere else it has become an auth decision, and it is
  // not one — real auth state comes from the single watchAuth callback in
  // App.svelte.
  const SESSION_HINT_KEY = 'cwc:lastSession';

  function markSession(on) {
    try { localStorage.setItem(SESSION_HINT_KEY, on ? '1' : '0'); }
    catch { /* private mode: the chooser falls back to the neutral shape */ }
  }

  let identifier = $state(bootHandoff.user);
  let password   = $state(bootHandoff.pw);
  let busy       = $state(false);
  // Inline, persistent error — NOT a toast. A toast on a login screen is the
  // one message you cannot afford to have time out while the user is looking
  // at the keyboard. { text, hint } so the escalation copy is separable.
  let errorMsg   = $state(null);
  let showPw     = $state(false);
  let capsOn     = $state(false);
  let attempts   = $state(0);
  let offline    = $state(false);
  // The help disclosure. Closed by default (a login screen is not a support
  // page) but it opens itself after the second miss, which is the moment the
  // answer stops being "type it again".
  let helpOpen   = $state(false);

  // $state (not plain `let`) so the autofocus effect below re-runs the moment
  // bind:this lands the node, instead of racing it.
  let userInputEl = $state(null);
  let pwInputEl   = $state(null);

  // ─── THE PRE-AUTH ROUTER ─────────────────────────────────────────────────
  // App.svelte renders exactly one thing when `store.authState === 'unauthed'`:
  // this component. `LAZY_ROUTES` there is the *authed* route table — it is
  // only consulted inside <Shell>, behind the auth gate — so there was no such
  // thing as a route you could reach without an account.
  //
  // The two new doors need to be reachable without an account, and they are the
  // only two that ever will be. Rather than teach App.svelte a second route
  // table (a ~30-line change to a file three other work streams are near), the
  // front door dispatches to the other two doors. App.svelte is untouched.
  //
  // The doors are loaded as their own chunks so the boot bundle a crew phone
  // downloads every morning does not carry screens a signed-in person never
  // opens.
  const doorTarget = $derived(preAuthDoor(route.pathname));

  // STICKY, on purpose. Once a door has opened it stays open until this whole
  // component unmounts (i.e. until auth lands). Signup and Join both move the
  // URL to /dashboard *before* they sign in, so that the instant the auth
  // listener fires the app renders the dashboard rather than a Not Found for a
  // path that only exists before you have an account. Without stickiness that
  // early hash move would yank the door out and flash this card underneath
  // mid-signup. `exitDoor` is the one deliberate way back.
  let doorPath = $state(null);
  let DoorComponent = $state(null);

  $effect(() => {
    const t = doorTarget;
    if (t && t !== untrack(() => doorPath)) doorPath = t;
  });

  $effect(() => {
    const p = doorPath;
    if (!p) { DoorComponent = null; return; }
    let stale = false;
    const load = p === '/signup'
      ? import('../routes/Signup.svelte')
      : import('../routes/Join.svelte');
    load
      .then(m => { if (!stale) DoorComponent = m.default; })
      .catch((e) => {
        // The chunk never arrived. Fall back to the door that always works
        // rather than leaving a blank screen — this form is the one thing on
        // this origin that must never be unavailable.
        console.error('[login] pre-auth door failed to load', p, e);
        if (stale) return;
        DoorComponent = null;
        doorPath = null;
        navigate('/dashboard');
      });
    return () => { stale = true; };
  });

  function exitDoor() {
    doorPath = null;
    DoorComponent = null;
    // RE-READ ON THE WAY BACK. The prefill effect below is a one-shot: it runs
    // at mount, and at mount this card had nothing to remember. Signup can
    // write the key AFTER that — it does so the instant the workspace exists —
    // and the person arriving here from a post-create sign-in failure has been
    // told, by that screen, to "sign in with the email you just chose". Without
    // this line they are told that over an empty box.
    try {
      const saved = readRemembered();
      if (saved) {
        remembered = saved;
        if (!identifier) identifier = saved;
      }
    } catch { /* the prefill is a convenience, never a blocker */ }
    navigate('/dashboard');
  }

  // ─── Identity ────────────────────────────────────────────────────────────
  // Read through the resolvers inside $derived so a saved settings change
  // repaints the brand without a reload.
  const wordmark = $derived(shortName());
  // The small badge beside the wordmark is the PRODUCT name minus the part the
  // wordmark already says — "CWC Pro" → "PRO". Derived rather than typed, so a
  // white-labelled build renames it instead of shipping someone else's mark.
  // One-word product names get no badge rather than a duplicate of the mark.
  const badge = $derived.by(() => {
    const parts = String(appName() || '').trim().split(/\s+/).filter(Boolean);
    return parts.length > 1 ? parts.slice(1).join(' ').toUpperCase() : '';
  });
  const siteUrl    = $derived(websiteUrl());
  const siteHost   = $derived(website());

  // Sign-in happens before any business is known, so nothing here can name
  // one: the line under the title is the product's own.
  const signInSub = 'Sign in to your workspace.';

  // ─── Remembered username ─────────────────────────────────────────────────
  // A crew member signs in on the same phone every morning with the same six
  // letters. Storing the USERNAME (never the password, never a token) turns
  // that into one field of typing instead of two, and the "Not <name>?" control
  // makes the prefill reversible — a remembered value you cannot clear is a
  // trap on a shared truck phone.
  // REMEMBER_KEY is in the module block above — see its note for why it left
  // this closure.
  let remembered = $state('');

  function readRemembered() {
    try { return String(localStorage.getItem(REMEMBER_KEY) || '').trim(); }
    catch { return ''; }   // private mode / storage disabled — just don't.
  }
  function writeRemembered(v) {
    try {
      if (v) localStorage.setItem(REMEMBER_KEY, v);
      else localStorage.removeItem(REMEMBER_KEY);
    } catch { /* non-fatal: the prefill is a convenience, not a feature */ }
  }
  function forgetUser() {
    remembered = '';
    identifier = '';
    password = '';
    errorMsg = null;
    writeRemembered('');
    userInputEl?.focus?.();
  }

  // Sign-in is by email. Nothing is appended or rewritten: what was typed is
  // what Firebase is asked about, lowercased.
  function normalizeEmail(raw) {
    return String(raw || '').trim().toLowerCase();
  }

  // ─── Password reset ──────────────────────────────────────────────────────
  // Only people with an email sign in with a password, so there is one path:
  // Firebase's own reset email. It answers the same way whether or not the
  // address has an account, so this form is never an account oracle.
  let resetBusy = $state(false);
  let resetNote = $state(null);   // { kind: 'ok' | 'err', text }

  // A typed identifier that is a real, external mailbox — not the synthetic
  // crew domain, and not a bare first name. The predicate itself lives in the
  // module block above so it can be asserted without mounting anything.
  const canResetByEmail = $derived(isDeliverableIdentifier(identifier));

  async function sendReset() {
    if (resetBusy) return;
    const em = normalizeEmail(identifier);
    if (!canResetByEmail) return;
    resetBusy = true;
    resetNote = null;
    try {
      // The link in the email lands on Firebase's reset page; `url` gives that
      // page a Continue button back to this app instead of a dead end. The
      // origin must be an authorized domain (app.crewdocket.com, the
      // web.app/firebaseapp.com defaults, localhost); anywhere else — a
      // preview channel — the email still goes, just without the way back.
      try {
        await sendPasswordResetEmail(auth, em, { url: `${location.origin}/` });
      } catch (e) {
        if (!/continue-uri/.test(e?.code || '')) throw e;
        await sendPasswordResetEmail(auth, em);
      }
      // Deliberately the same message whether or not that account exists.
      // A reset form that says "no such account" is an account-enumeration
      // oracle, and this one is reachable by anybody on the internet.
      resetNote = { kind: 'ok', text: `If there’s an account on ${em}, a reset link is on its way. Check spam.` };
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/too-many-requests') {
        resetNote = { kind: 'err', text: 'Too many requests — wait a few minutes and try again.' };
      } else if (code === 'auth/network-request-failed') {
        resetNote = { kind: 'err', text: 'Can’t reach the server — check your signal.' };
      } else if (code === 'auth/user-not-found' || code === 'auth/invalid-email') {
        // Same copy as success, on purpose. See above.
        resetNote = { kind: 'ok', text: `If there’s an account on ${em}, a reset link is on its way. Check spam.` };
      } else {
        resetNote = { kind: 'err', text: 'Couldn’t send that just now. Try again in a moment.' };
      }
    } finally {
      resetBusy = false;
    }
  }

  // The one control that opens recovery from the form itself. It opens the
  // help panel rather than doing anything on its own, because "forgot" has two
  // different real answers here and the panel is where both live.
  function openRecovery() {
    helpOpen = true;
    resetNote = null;
  }

  // THIS COMPONENT MOUNTING IS THE SIGN-OUT SIGNAL, and its unmount is the
  // sign-in one. App.svelte renders this card for exactly one state —
  // `store.authState === 'unauthed'` — so arriving here IS the one real auth
  // watcher's verdict that no session exists, and leaving here is that same
  // watcher having received a user. Reading the seam this way adds no second
  // subscription and resolves no user; it also covers the signup door, which
  // calls signIn() itself and never runs this card's submit handler.
  $effect(() => {
    markSession(false);
    return () => markSession(true);
  });

  // Prefill from the remembered username, ONCE, before the focus effect below
  // reads it. Runs untracked of the inputs it writes — this is a one-shot
  // hydration, not a binding.
  $effect(() => {
    if (typeof window === 'undefined') return;
    const saved = readRemembered();
    if (!saved) return;
    remembered = saved;
    if (!untrack(() => identifier)) identifier = saved;
  });

  // Desktop autofocus only. Autofocusing on a phone throws the soft keyboard
  // up before the user has seen the screen and shoves the card off-viewport.
  //
  // With a remembered username the username field is already answered, so the
  // caret goes where the typing actually happens: the password.
  $effect(() => {
    if (typeof window === 'undefined') return;
    if (!window.matchMedia('(min-width: 721px)').matches) return;
    if (untrack(() => identifier)) pwInputEl?.focus?.();
    else userInputEl?.focus?.();
  });

  // Connectivity is worth knowing BEFORE a 30-second Firebase timeout. The
  // banner is advisory (navigator.onLine lies about captive portals), so it
  // never blocks the attempt — it just explains the likely failure up front.
  $effect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => { offline = navigator.onLine === false; };
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  });

  function clearError() { if (errorMsg) errorMsg = null; }

  // Caps Lock is the single most common cause of "my password stopped
  // working". Read the real modifier state off any key event in the field.
  function pwKeyState(e) {
    if (typeof e.getModifierState !== 'function') return;
    capsOn = e.getModifierState('CapsLock');
  }

  // Enter on the username field should ADVANCE, not submit. Without this the
  // most natural typing rhythm (name → Enter → password) fires a sign-in with
  // an empty password and greets the user with a failure they didn't cause.
  function onUserKey(e) {
    if (e.key !== 'Enter') return;
    if (password.trim()) return;   // both filled — let the form submit
    e.preventDefault();
    pwInputEl?.focus?.();
  }

  function toggleShowPw() {
    showPw = !showPw;
    // Keep the caret where it was — the toggle is an aid, not a detour.
    pwInputEl?.focus?.();
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const email = normalizeEmail(identifier);
    const pw = String(password || '');
    if (!email) {
      errorMsg = { text: 'Enter your email.' };
      userInputEl?.focus?.();
      return;
    }
    if (!email.includes('@')) {
      errorMsg = {
        text: 'Sign in with your email address.',
        hint: 'On a crew? You don’t need a password — use the join code you were sent.'
      };
      userInputEl?.focus?.();
      return;
    }
    if (!pw) {
      errorMsg = { text: 'Enter your password.' };
      pwInputEl?.focus?.();
      return;
    }
    errorMsg = null;
    busy = true;
    try {
      await signIn(email, pw);
      // Auth state listener in App.svelte will swap the view.
      // Stamp the paint hint HERE too, not only on the unmount above: this is
      // the line the next cold start's placeholder chooser is reading, and it
      // must be true before anything else can go wrong.
      markSession(true);
      attempts = 0;
      // Remember the email so tomorrow is one field. Never the password,
      // never a token.
      writeRemembered(String(identifier || '').trim());
      toast.success('Welcome back');
    } catch (err) {
      // Firebase error codes are human-hostile — translate the common ones.
      const code = err.code || '';
      let text = 'Sign-in failed. Try again in a moment.';
      let hint = null;
      let refocus = 'password';
      if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' ||
          code === 'auth/user-not-found' || code === 'auth/invalid-email') {
        text = 'That email and password don’t match.';
        refocus = 'password';
      } else if (code === 'auth/too-many-requests') {
        text = 'Too many tries — this device is locked out for a few minutes.';
        hint = 'Wait about five minutes, then try again. Nothing is wrong with your account.';
        refocus = null;
      } else if (code === 'auth/network-request-failed') {
        text = 'Can’t reach the server — check your signal.';
        hint = 'Your data is safe. Sign in again once you have a bar or two.';
        refocus = null;
      } else if (code === 'auth/user-disabled') {
        text = 'This account is turned off.';
        hint = 'Whoever runs your workspace can switch it back on.';
        refocus = null;
      }
      attempts += 1;
      // Two misses is the point where "try harder" stops being useful advice:
      // the help panel opens itself so the reset link is on screen.
      if (attempts >= 2) {
        if (!hint) hint = 'Forgot it? A reset link is one tap below.';
        helpOpen = true;
      }
      errorMsg = { text, hint };
      // Drop `busy` BEFORE refocusing: the inputs are disabled while busy, and
      // focus() on a disabled input is a no-op — the old code called it inside
      // the catch and silently left the cursor nowhere.
      busy = false;
      await tick();
      if (refocus === 'password') { pwInputEl?.focus?.(); pwInputEl?.select?.(); }
    } finally {
      busy = false;
    }
  }
</script>

<!-- One of the two pre-auth doors, when its flag is on and its path is live.
     Both are flagged OFF today, so this branch is unreachable in every build
     that exists and the sign-in form below is what the app renders. -->
{#if doorPath}
  {#if DoorComponent}
    <DoorComponent onexit={exitDoor} />
  {:else}
    <!-- The door's chunk is in flight. Hold the canvas rather than flashing
         the sign-in card at someone who asked for a different screen. -->
    <div class="login-shell auth-glow" aria-busy="true"></div>
  {/if}
{:else}
<div class="login-shell auth-glow">
 <div class="login-stack">
  <!-- `no-intro`: the static placeholder in index.html already painted this
       card's pixels, so playing the 8px entrance over them is a flicker. -->
  <div class="login-card" class:no-intro={bootHandoff.fromPlaceholder}>
    <!-- Brand mark — the CrewDocket mark on its dark tile + wordmark: the
         same drawing as the app icon and the sidebar, so the first thing
         anyone sees matches the icon they tapped. -->
    <div class="brand">
      <span class="brand-mark" aria-hidden="true"></span>
      <div class="brand-wordmark">
        <span class="brand-cwc">{wordmark}</span>
        {#if badge}<span class="brand-pro">{badge}</span>{/if}
      </div>
    </div>
    <!-- "Sign in" was the heading, the first words of the line under it and
         the button: one phrase three times. The heading greets. -->
    <h1 class="login-title">Welcome back</h1>
    <p class="login-sub">{signInSub}</p>

    {#if offline}
      <p class="login-offline" role="status">
        <span class="dot"></span>
        You look offline — sign-in needs a connection.
      </p>
    {/if}

    <form onsubmit={submit} class="login-form" autocomplete="on" novalidate>
      <div class="lf-field">
        <div class="lf-label-row">
          <label class="lf-label" for="login-user">Email</label>
          <!-- The escape hatch for the prefill. Without it, a remembered name
               on a shared phone is a wall, not a shortcut. -->
          {#if remembered}
            <button type="button" class="lf-switch" onclick={forgetUser} disabled={busy}>
              Not {remembered}?
            </button>
          {/if}
        </div>
        <input
          bind:this={userInputEl}
          id="login-user"
          name="username"
          class="lf-input"
          type="email"
          bind:value={identifier}
          oninput={clearError}
          onkeydown={onUserKey}
          autocomplete="username"
          autocapitalize="none"
          autocorrect="off"
          spellcheck="false"
          inputmode="email"
          enterkeyhint="next"
          placeholder="you@yourbusiness.ca"
          aria-invalid={errorMsg ? 'true' : undefined}
          aria-describedby={errorMsg ? 'login-error' : undefined}
          disabled={busy}
        />
      </div>

      <div class="lf-field">
        <div class="lf-label-row">
          <label class="lf-label" for="login-pw">Password</label>
          <!-- Recovery, from the form itself: opens the reset panel below. -->
          <button
            type="button"
            class="lf-switch"
            onclick={openRecovery}
            aria-expanded={helpOpen}
            aria-controls="login-help-body"
            disabled={busy}
          >
            Forgot password?
          </button>
        </div>
        <div class="lf-pw">
          <input
            bind:this={pwInputEl}
            id="login-pw"
            name="password"
            class="lf-input"
            type={showPw ? 'text' : 'password'}
            bind:value={password}
            oninput={clearError}
            onkeydown={pwKeyState}
            onkeyup={pwKeyState}
            onblur={() => capsOn = false}
            autocomplete="current-password"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            enterkeyhint="go"
            placeholder="Your password"
            aria-invalid={errorMsg ? 'true' : undefined}
            aria-describedby={errorMsg ? 'login-error' : undefined}
            disabled={busy}
          />
          <button
            type="button"
            class="lf-pw-toggle"
            onclick={toggleShowPw}
            aria-pressed={showPw}
            aria-label={showPw ? 'Hide password' : 'Show password'}
            title={showPw ? 'Hide password' : 'Show password'}
            disabled={busy}
          >
            <Icon name={showPw ? 'eye-off' : 'eye'} size={15} />
          </button>
        </div>
        {#if capsOn}
          <p class="lf-caps" role="status">
            <span class="dot"></span> Caps Lock is on
          </p>
        {/if}
      </div>

      <!-- Inline error rail. role="alert" so a screen reader hears it the
           moment it lands; it persists until the next keystroke. -->
      {#if errorMsg}
        <div class="lf-error" id="login-error" role="alert">
          <span class="dot"></span>
          <span class="lf-error-text">
            {errorMsg.text}
            {#if errorMsg.hint}<span class="lf-error-hint">{errorMsg.hint}</span>{/if}
          </span>
        </div>
      {/if}

      <button type="submit" class="lf-submit" disabled={busy}>
        {#if busy}
          <span class="lf-spin" aria-hidden="true"></span> Signing in…
        {:else}
          Sign in
        {/if}
      </button>
    </form>

    <!-- ───────── The crew's door ─────────
         Crew never have a password: they join with the code their boss sends,
         and stay signed in on that phone. It sits right under the form, as a
         peer of it, so nobody has to find it inside "trouble signing in". -->
    {#if CREW_INVITE_JOIN}
      <button type="button" class="login-join" onclick={() => navigate('/join')}>
        <Icon name="crew" size={15} />
        <span>On a crew? <strong>Enter your join code</strong></span>
      </button>
    {/if}

    <!-- ───────── Reset ─────────
         Opened by "Forgot password?" on the form (or by itself after two
         misses). One way in, not a second disclosure saying the same thing. -->
    <div class="login-help">
      {#if helpOpen}
        <div class="help-body" id="login-help-body">
          {#if canResetByEmail}
            <p class="help-line">
              We can email a reset link to <strong>{String(identifier).trim().toLowerCase()}</strong>.
            </p>
            <div class="help-actions">
              <button type="button" class="help-btn" onclick={sendReset} disabled={resetBusy}>
                <Icon name="mail" size={14} />
                {resetBusy ? 'Sending…' : 'Email me a reset link'}
              </button>
            </div>
            {#if resetNote}
              <p class="help-line help-note" role="status">
                <span class="dot" class:dot-ok={resetNote.kind === 'ok'}></span>
                <span>{resetNote.text}</span>
              </p>
            {/if}
          {:else}
            <p class="help-line">
              Type your email in the box above and we'll send you a link to set a new password.
            </p>
          {/if}
          <p class="help-line help-quiet">
            Crew members don't have a password. New phone? Ask whoever runs your crew for a new join code.
          </p>
        </div>
      {/if}
    </div>
  </div>

  <!-- Quiet footprint under the card — the operator's own site, nothing more.
       It is the one thing on the screen that says "this belongs to a real
       business" without occupying any of the form's attention. -->
  <!-- The way to the other front door. Rendered only when self-serve signup is
       actually switched on — a link to a screen a build cannot reach is worse
       than no link, and this one is off in every build that exists today. -->
  {#if SELF_SERVE_SIGNUP}
    <p class="login-alt">
      <span class="login-alt-lead">No account yet?</span>
      <button type="button" class="login-alt-link" onclick={() => navigate('/signup')}>
        Start a workspace
      </button>
    </p>
  {/if}

  {#if siteHost}
    <p class="login-foot">
      <a href={siteUrl} target="_blank" rel="noopener noreferrer">{siteHost}</a>
    </p>
  {/if}
 </div>
</div>
{/if}

<style>
  .login-join {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    min-height: 44px;
    margin-top: var(--s-3, 12px);
    padding: 0 14px;
    border: 1px solid var(--line);
    border-radius: var(--r-md, 10px);
    background: transparent;
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-sm, 14px);
    cursor: pointer;
  }
  .login-join strong { font-weight: 600; }
  .login-join:hover { border-color: var(--ink-3); }
  .login-shell {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    /* All FOUR insets, through the app's own tokens (app.css --safe-*). The
       horizontal pair used to be a bare var(--s-5): in portrait that reads the
       same, but a notched handset held sideways puts a 44px inset on one edge,
       and this is the one screen in the product with no chrome to absorb it. */
    padding: calc(var(--s-5) + var(--safe-t))
             calc(var(--s-5) + var(--safe-r))
             calc(var(--s-5) + var(--safe-b))
             calc(var(--s-5) + var(--safe-l));
    /* CARBON: the first screen speaks the same still, pure language as the
       app — no aurora, no grid, no gold thread. One card on one canvas. */
    background: var(--bg-0);
    position: relative;
    /* Was `overflow: hidden` — on a short viewport (landscape phone, or a
       phone with the keyboard up and the error rail showing) that CLIPPED the
       submit button with no way to reach it. Scroll instead. */
    overflow-y: auto;
  }
  /* Card + footprint move as one block so the card stays optically centred
     and the footer never becomes a second centring constraint. */
  .login-stack {
    width: 100%;
    max-width: 400px;
    margin: auto;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .login-card {
    width: 100%;
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    padding: var(--s-7) var(--s-6) var(--s-6);
    /* Overlay tier owns the shadow; the card itself stays flat. */
    box-shadow: 0 4px 14px rgba(0,0,0,0.30), 0 32px 80px rgba(0,0,0,0.55);
    animation: cardIn var(--d-slow) var(--ease-out);
    position: relative;
    z-index: 1;
    overflow: hidden;
  }
  /* (The 56×2 cobalt tab on the card's top edge is gone — the same ornament
     the panels and eyebrows dropped. The card is the one object on the
     screen; it does not need a coloured corner to say so.) */
  @keyframes cardIn {
    from { opacity: 0; transform: translateY(8px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .login-card { animation: none; }
  }
  /* Arrived on top of the first-paint placeholder — the pixels are already
     on screen, so there is nothing to enter. */
  .login-card.no-intro { animation: none; }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 11px;
    margin-bottom: var(--s-5);
  }
  /* The CrewDocket mark on its dark tile — the app icon's drawing
     (scripts/tools/render-icons.mjs), and the index.html placeholder's. */
  .brand-mark {
    position: relative;
    width: 34px;
    height: 34px;
    background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0.5 0.65 32 32' fill='none' stroke-width='4' stroke-linecap='round'%3E%3Cpath d='M6 16v10M14 16h12M14 26h12' stroke='%23F4F4F6'/%3E%3Cpath d='M14 6h12' stroke='%233B82F6'/%3E%3C/svg%3E") center / 23px 23px no-repeat, linear-gradient(180deg, #232429, #0c0c0f);
    border-radius: 9px;
    flex-shrink: 0;
    box-shadow: inset 0 0 0 1px rgba(255,255,255,0.09), 0 1px 2px rgba(0,0,0,0.4);
  }
  .brand-wordmark {
    display: inline-flex;
    align-items: baseline;
    gap: 7px;
  }
  /* Logotype, not a label — the letterforms are the mark (same as Shell). */
  .brand-cwc {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 650;
    color: var(--ink-0);
    /* Tight, as crewdocket.com sets it. The old 0.16em was an all-caps
       logotype's tracking; on mixed case it spaced the word apart. */
    letter-spacing: -0.02em;
  }
  /* The product badge: a neutral hairline tag, the same one the sidebar
     wordmark wears. Cobalt is for controls; this is identity. */
  .brand-pro {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    letter-spacing: 0.02em;
    padding: 1px 5px;
    border: 1px solid var(--line-2);
    border-radius: 3px;
    background: transparent;
  }
  .login-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    margin: 0 0 6px;
  }
  .login-sub {
    color: var(--ink-3);
    margin: 0 0 var(--s-5);
    font-size: var(--t-sm);
    line-height: 1.5;
  }

  /* Advisory connectivity rail — dot carries the tone, text stays ink. */
  .login-offline {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin: 0 0 var(--s-4);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .login-offline .dot { background: var(--amber); }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-3);
    flex: none;
    margin-top: 6px;
  }

  .login-form {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
  }
  .lf-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .lf-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0.01em;
  }
  /* Label + the prefill escape hatch share one baseline row. */
  .lf-label-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    min-width: 0;
  }
  .lf-switch {
    appearance: none;
    position: relative;
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--accent);
    cursor: pointer;
    white-space: nowrap;
    max-width: 55%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Invisible hit rail — a 12px control still needs a thumb-sized target. */
  .lf-switch::after { content: ''; position: absolute; inset: -12px -8px; }
  .lf-switch:hover:not(:disabled) { color: var(--ink-0); }
  .lf-switch:disabled { opacity: 0.45; cursor: not-allowed; }
  .lf-switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 3px; }
  .lf-input {
    width: 100%;
    background: var(--bg-3);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    padding: 12px 14px;
    color: var(--ink-0);
    font: inherit;
    font-size: 16px;            /* the iOS zoom floor — a platform constant, not a rung */
    outline: none;
    transition: border-color var(--d-fast) var(--ease-out),
                background var(--d-fast) var(--ease-out);
    min-height: 44px;    /* iOS HIG tap target */
  }
  .lf-input::placeholder { color: var(--ink-3); }
  .lf-input:hover:not(:disabled) { border-color: var(--line-2); }
  /* Flat focus — border shift only. The app's global :focus-visible ring
     draws the keyboard affordance; a second cobalt glow here was a treatment
     the design law doesn't allow. */
  .lf-input:focus { border-color: var(--accent-edge); background: var(--bg-3); }
  .lf-input:disabled { opacity: 0.55; cursor: not-allowed; }
  .lf-input[aria-invalid="true"] { border-color: rgba(221,122,110,0.45); }

  /* Password field + reveal toggle share one well. */
  .lf-pw { position: relative; display: flex; align-items: stretch; }
  .lf-pw .lf-input { padding-right: 48px; }
  .lf-pw-toggle {
    position: absolute;
    right: 4px;
    top: 50%;
    transform: translateY(-50%);
    appearance: none;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    color: var(--ink-3);
    width: 36px;
    height: 36px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .lf-pw-toggle:hover:not(:disabled) { color: var(--ink-0); background: rgba(255,255,255,0.05); }
  .lf-pw-toggle:disabled { opacity: 0.4; cursor: not-allowed; }
  /* Invisible hit rail — keeps a 44px target without a 44px visual box
     crowding the 44px-tall input. */
  .lf-pw-toggle::after { content: ''; position: absolute; inset: -4px; }

  .lf-caps {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    margin: 2px 0 0;
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .lf-caps .dot { background: var(--amber); margin-top: 5px; }

  /* Error rail — flat red wash, muted tokens, tone in the dot. */
  .lf-error {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: rgba(221,122,110,0.08);
    border: 1px solid rgba(221,122,110,0.32);
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-1);
  }
  .lf-error .dot { background: var(--red); margin-top: 6px; }
  .lf-error-text { min-width: 0; }
  .lf-error-hint {
    display: block;
    margin-top: 3px;
    color: var(--ink-3);
    font-size: var(--t-xs);
  }

  /* Flat solid cobalt — --accent-solid is the token that clears AA under a
     white label (the old gradient + glow measured 3.68:1 and broke the law
     three ways). No transform, no brightness filter. */
  .lf-submit {
    appearance: none;
    margin-top: var(--s-2);
    background: var(--accent-solid);
    color: #fff;
    border: 1px solid transparent;
    border-radius: var(--r-md);
    padding: 13px 16px;
    font: inherit;
    font-family: var(--font-display);
    font-weight: 600;
    font-size: var(--t-base);
    letter-spacing: -0.005em;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 48px;
  }
  .lf-submit:hover:not(:disabled)  { background: var(--accent-solid-hover); }
  .lf-submit:active:not(:disabled) { background: var(--accent-solid-press); }
  .lf-submit:disabled { opacity: 0.6; cursor: progress; }
  .lf-spin {
    width: 14px;
    height: 14px;
    border: 2px solid rgba(255,255,255,0.30);
    border-top-color: #fff;
    border-radius: 50%;
    animation: spin 700ms linear infinite;
    flex: none;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .lf-spin { animation-duration: 2s; }
  }

  /* ───────── Help disclosure ─────────
     Open hairline-ruled section, not a card and not a banner. Closed it is one
     quiet line; open it is the two things that actually resolve a lockout. */
  .login-help {
    margin-top: var(--s-4);
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .help-toggle {
    appearance: none;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    background: none;
    border: none;
    padding: 8px 0;
    min-height: 40px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .help-toggle:hover { color: var(--ink-1); }
  .help-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }
  .help-chev {
    display: inline-flex;
    color: var(--ink-3);
    transition: transform var(--d-fast) var(--ease-out);
  }
  .help-chev.open { transform: rotate(180deg); }

  .help-body { display: flex; flex-direction: column; gap: var(--s-3); padding-bottom: var(--s-2); }
  .help-line {
    margin: 0;
    font-size: var(--t-xs);
    line-height: 1.55;
    color: var(--ink-2);
  }
  .help-quiet { color: var(--ink-3); }
  .help-line strong { color: var(--ink-1); font-weight: 600; word-break: break-word; }
  /* Reset-status rail. Tone lives in the dot, never in the text colour. */
  .help-note { display: flex; align-items: flex-start; gap: 7px; color: var(--ink-2); }
  .help-note .dot { background: var(--amber); margin-top: 5px; }
  .help-note .dot-ok { background: var(--positive); }
  /* An inline word-in-a-sentence control. Not a button shape — it lives inside
     running text — but it still carries a thumb-sized invisible hit rail. */
  .help-inline-link {
    appearance: none;
    position: relative;
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    font-weight: 600;
    color: var(--accent);
    cursor: pointer;
  }
  .help-inline-link::after { content: ''; position: absolute; inset: -12px -6px; }
  .help-inline-link:hover { color: var(--ink-0); }
  .help-inline-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 3px; }
  .help-actions { display: flex; flex-wrap: wrap; gap: var(--s-2); }
  /* The dialer/composer entries are plain links that hand off to the phone —
     nothing is sent by the app. The reset entry is a <button> and shares the
     same shape, so the rule carries the button resets too. */
  .help-btn {
    appearance: none;
    font: inherit;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-md);
    border: 1px solid var(--line-2);
    background: rgba(255,255,255,0.03);
    color: var(--ink-1);
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    text-decoration: none;
    white-space: nowrap;
    transition: border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .help-btn:hover { color: var(--ink-0); border-color: var(--line-3); background: rgba(255,255,255,0.05); }
  .help-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .help-btn:disabled { opacity: 0.5; cursor: progress; }
  .help-btn-quiet { color: var(--ink-3); border-color: var(--line); background: none; font-variant-numeric: tabular-nums; }

  /* ───────── The other front door ─────────
     Rendered only when self-serve signup is switched on. Quiet by design: the
     six people who open this screen every morning already have accounts, and
     the sign-in form must stay the loudest thing on the canvas. */
  .login-alt {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 4px;
    margin: var(--s-4) 0 0;
    font-size: var(--t-xs);
    line-height: 1.4;
  }
  .login-alt-lead { color: var(--ink-4); }
  .login-alt-link {
    appearance: none;
    background: none;
    border: none;
    padding: 10px 8px;
    min-height: 44px;
    font: inherit;
    font-weight: 600;
    color: var(--accent);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .login-alt-link:hover { color: var(--ink-0); }
  .login-alt-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }

  /* ───────── Footprint under the card ───────── */
  .login-foot {
    margin: var(--s-5) 0 0;
    text-align: center;
    font-size: var(--t-xs);
    color: var(--ink-4);
    line-height: 1.4;
  }
  .login-foot a {
    color: inherit;
    text-decoration: none;
    transition: color var(--d-fast) var(--ease-out);
  }
  .login-foot a:hover { color: var(--ink-2); }
  .login-foot a:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 3px; }

  @media (max-width: 480px) {
    /* ON A PHONE THE SCREEN IS THE CARD. A bordered, shadowed panel floating
       in a black void at 375px is a desktop dialog shrunk to fit; the phone's
       own sign-in shape is the form sitting on the canvas, top-anchored so
       the keyboard has room to rise under it instead of pushing a centred
       card off the top. */
    .login-shell { align-items: flex-start; }
    .login-stack { margin: calc(var(--s-8) + 4vh) auto 0; }
    .login-card {
      padding: var(--s-2) 0 0;
      background: transparent;
      border: none;
      border-radius: 0;
      box-shadow: none;
      overflow: visible;
    }
    .lf-pw-toggle { width: 40px; height: 40px; }
    /* One column of full-width targets rather than two half-width ones. */
    .help-actions { flex-direction: column; align-items: stretch; }
    .help-btn { justify-content: center; }
  }

  /* ───────── The touch floor ─────────
     MEASURED, not assumed: three controls on this card cleared 44px in the
     stylesheet and three did not. `.help-toggle` is 40px of declared height;
     `.lf-switch` ("Forgot password?", "Not Ian?") is ~13px of text inside a
     ±12px rail, i.e. ~37px; the footer link had no rail at all. All three are
     on the ONE screen every crew member taps before 7am with a glove half off.
     `hover: none` rather than a width — the same control is undersized on a
     phone held sideways, which reports 721-960px and matches no phone
     breakpoint. UNVERIFIED-ON-DEVICE: these are stylesheet measurements, not
     a thumb on real hardware. */
  @media (hover: none), (any-pointer: coarse) {
    .help-toggle { min-height: 44px; }
    .lf-switch::after { inset: -16px -10px; }
    .help-inline-link::after { inset: -16px -8px; }
    .login-foot a {
      position: relative;
      display: inline-block;
      padding: 12px 8px;
    }
  }
</style>
