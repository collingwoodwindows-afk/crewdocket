<script>
  // ═══════════════════════════════════════════════════════════════════════
  // THE CREW MEMBER'S DOOR.
  //
  // `docs/onboarding-design.md` §4: "There is no invite. Not a weak one —
  // none." Adding a person to this product today means an ADMIN calling
  // `provisionUser` with a bearer token — or, without one, curling it with the
  // `CWC_PROVISION_SECRET` header. Roles are custom claims stamped by that same
  // function. It is a real endpoint doing a real job, and it is the wrong shape
  // for the person this screen serves: it assumes a caller who already has
  // administrative credentials, which a new hire standing beside a truck does
  // not. This screen is the other half of that being fixed.
  //
  // (An earlier note here described a hardcoded six-name array and a redeploy
  // per hire. That was `bootstrapUsers`; it is gone. Verify against
  // `functions/index.js`, not against this comment.)
  //
  // ── WHO IS ACTUALLY STANDING HERE ─────────────────────────────────────────
  // Not a knowledge worker at a desk with a corporate mailbox. Two facts from
  // the spec drive every decision below:
  //
  //   1. FIELD CREWS OFTEN HAVE NO WORK EMAIL. So this screen never asks for
  //      one, never sends one, and never waits on one. The whole credential is
  //      a six-digit code the owner can READ ALOUD across a truck cab.
  //   2. SOME CREWS SHARE ONE TRUCK PHONE. So the copy says out loud that each
  //      person joins with their own code, because every write in this app
  //      stamps the signed-in person's name — and a mis-attributed day is a
  //      corrupted pay input, not a cosmetic bug (`j.cleaner` drives `jobCut`).
  //
  // ── NO PASSWORD. EVER. ────────────────────────────────────────────────────
  // The crew member never sets, types, receives or is told a password. The
  // server returns a Firebase **custom token** for a valid code and this screen
  // exchanges it for a session. That is the whole point: the shared password
  // (`cwc-2026`, one string for six people, committed to this repository) must
  // not survive contact with a second paying customer, and it cannot be
  // replaced by a second shared string.
  //
  // ── IT IS BEHIND A FLAG AND THE FLAG IS OFF ───────────────────────────────
  // `CREW_INVITE_JOIN` in `lib/onboardingFlags.js` is false in every build,
  // because the endpoint this screen redeems against has not been written.
  // Read that file for the three conditions before it flips.
  //
  // It is off even on the CrewDocket build, where SIGNUP is now on, and the
  // asymmetry is deliberate rather than an oversight. Signup's missing endpoint
  // costs a stranger an honest apology on a screen they chose to open. This
  // one's would cost a crew member their morning: they are standing beside a
  // truck because their boss told them this would work, and the failure lands
  // on the person with the least power to fix it. This door opens in the same
  // change that deploys `redeemInvite`, not one commit earlier.
  //
  // ── HOW THIS DOOR AND THE OWNER'S DOOR DIVIDE ─────────────────────────────
  // `Signup.svelte` mints a WORKSPACE; this screen mints a MEMBER of one. They
  // are not two routes to the same place and they must never be presented as
  // alternatives — the whole adjudication is written out in the crossroad block
  // in `Signup.svelte` S1.
  //
  // The handoff between them is ONE-DIRECTIONAL, signup → join, because the
  // danger is: a crew member who wanders into signup gets a complete, working,
  // entirely WRONG workspace of their own, and nobody finds out until a payday.
  // A boss who wanders in here has no code, is told so in one sentence, and
  // leaves through "Already set up? Sign in". A failure that says what it is
  // needs no rescue link; a success at the wrong thing does.
  //
  // ── WHAT IS DELIBERATELY NOT HERE ─────────────────────────────────────────
  //   • The optional 4-digit PIN (§4 step 4). There is no lock screen to guard
  //     yet, and a PIN with nothing behind it is theatre. Deferred by name.
  //   • The Add-to-Home-Screen ritual. It is a hard dependency of Web Push on
  //     iOS and it is a PWA-install change to `manifest.json` and `sw.js` —
  //     the exact area `docs/onboarding-design.md` §8 says must be scheduled
  //     deliberately after a real-device pass, not as a side effect of an
  //     onboarding screen.
  //   • The shared-device roster / face-grid switcher. Specced at M; it needs a
  //     device-bound roster the server does not yet mint.
  //
  // MOBILE: every claim in this file is UNVERIFIED-ON-DEVICE.
  // ═══════════════════════════════════════════════════════════════════════

  import Icon from '../lib/Icon.svelte';
  import { route, navigate } from '../lib/router.svelte.js';
  import { fnUrl } from '../lib/env.js';
  import { auth } from '../lib/firestore.js';
  import { signInWithCustomToken } from 'firebase/auth';
  import { appName } from '../lib/business.js';
  import { tick, untrack } from 'svelte';

  let { onexit = () => {} } = $props();

  // ───────────────────────────────────────────────────────────────────────
  // THE SERVER CONTRACT — one endpoint, named once.
  //
  // POST { code }  (6 digits, read aloud)   or   { invite }  (link token)
  //   → 200 { ok:true, token, name?, workspace? }   token = Firebase CUSTOM token
  //   → 404 { ok:false, error:'no-such-code' }
  //   → 410 { ok:false, error:'used' | 'expired' }
  //   → 429 { ok:false, error:'rate-limit' }
  //
  // Hard requirements on the server side, restated here because this client
  // cannot enforce them and a reader of this file must not assume they are
  // someone else's problem:
  //   • The code is SINGLE-USE and EXPIRING. Burned on success.
  //   • Redemption is RATE-LIMITED per IP. Six digits is a 1-in-a-million
  //     guess and guessing is free without a throttle.
  //   • The ROLE CLAIM is stamped server-side at redemption. This client never
  //     sends a role and must never be believed about one.
  //   • The response NEVER contains a password. If a future version of that
  //     endpoint returns one, this screen is the wrong shape and the model is
  //     wrong, not the screen.
  // ───────────────────────────────────────────────────────────────────────
  const REDEEM_ENDPOINT = 'redeemInvite';

  const CODE_LEN = 6;

  // `fetch` has no timeout of its own, so a server that accepts the connection
  // and then goes quiet leaves this screen saying "Joining…" with a disabled
  // button under it, forever. On a truck, on one bar of signal, that is the
  // most likely failure on this screen and it was the one with no way out.
  const REDEEM_TIMEOUT_MS = 20000;

  let busy     = $state(false);
  // Inline and persistent. A toast is the one thing you cannot use on a screen
  // whose failure the reader must act on with cold hands.
  let errorMsg = $state(null);
  let codeInputEl = $state(null);
  // `null` means "they have not typed yet", which is different from "they
  // cleared the field" — only the first defers to the URL.
  let typed = $state(null);

  const product = $derived(appName());

  // ── The link IS the state ──────────────────────────────────────────────
  // Read straight off the URL as derivations rather than copied into local
  // state by an effect. An effect would be one frame late, would not survive
  // SSR, and would need its own guard against re-running — three problems
  // where there is no problem: the URL is already the source of truth.
  //
  // The owner's default delivery route is "copy the join link and send it from
  // your own phone" — the pattern `QuoteDrill.copyShareLink()` already uses,
  // and the one that works on day one with zero infrastructure (a brand new
  // workspace cannot text anyone until A2P 10DLC vetting clears).
  const linkInvite = $derived(String(route.query?.invite || route.query?.i || '').trim());
  const linkCode   = $derived(digitsOnly(route.query?.c || route.query?.code || ''));
  const workspace  = $derived(String(route.query?.w || '').trim().slice(0, 60));
  const fromLink   = $derived(!!linkInvite);

  // What is actually in the field: what they typed, or the code the link
  // carried until they touch it.
  const digits = $derived(digitsOnly(typed == null ? linkCode : typed));
  const ready  = $derived(fromLink ? !!linkInvite : digits.length === CODE_LEN);

  function digitsOnly(v) {
    return String(v || '').replace(/\D/g, '').slice(0, CODE_LEN);
  }

  // NOTHING HERE AUTO-SUBMITS. The code is single-use, and a link that redeems
  // itself on load gets burned by a messaging app's link preview, an email
  // scanner or a browser prefetch — and the crew member then sees "already
  // used" for a code nobody used. One deliberate tap protects it.

  // Desktop autofocus only — a phone must not have the keyboard thrown up
  // before the person has read the screen.
  $effect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (!window.matchMedia('(min-width: 721px)').matches) return;
    } catch { return; }
    if (!untrack(() => fromLink)) codeInputEl?.focus?.();
  });

  function clearError() { if (errorMsg) errorMsg = null; }

  function onCodeInput(e) {
    // Strip everything that is not a digit as they type. A crew member reading
    // a code aloud off a text message types spaces and dashes; rejecting the
    // whole entry for that is a screen blaming a person for its own format.
    const cleaned = digitsOnly(e.target.value);
    typed = cleaned;
    e.target.value = cleaned;
    clearError();
  }

  async function join(e) {
    e?.preventDefault?.();
    if (busy) return;
    if (!ready) {
      errorMsg = { text: `Enter the ${CODE_LEN}-digit code your boss gave you.` };
      codeInputEl?.focus?.();
      return;
    }
    errorMsg = null;
    busy = true;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => { try { ctrl?.abort(); } catch { /* already done */ } },
                             REDEEM_TIMEOUT_MS);
    try {
      const res = await fetch(fnUrl(REDEEM_ENDPOINT), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl?.signal,
        body: JSON.stringify(fromLink ? { invite: linkInvite } : { code: digits })
      });
      let body = null;
      try { body = await res.json(); } catch { /* non-JSON error page */ }
      if (!res.ok || !body?.ok || !body?.token) {
        throw Object.assign(new Error('redeem failed'), {
          status: res.status,
          code: body?.error || ''
        });
      }
      // Move the URL BEFORE signing in. The pre-auth router keeps this screen
      // mounted once it has opened, so the hash can move early without the
      // sign-in card flashing underneath — and the moment auth lands the app
      // renders the day rather than a Not Found for a path that only exists
      // before you have an account.
      navigate('/dashboard');
      await signInWithCustomToken(auth, body.token);
      // Nothing after this line: App.svelte's auth listener swaps the view.
    } catch (err) {
      busy = false;
      errorMsg = redeemError(err);
      await tick();
      if (!fromLink) { codeInputEl?.focus?.(); codeInputEl?.select?.(); }
    } finally {
      clearTimeout(timer);
    }
  }

  // Every message here has to survive being read on a phone, outdoors, by
  // someone who did not choose this software. No codes, no jargon, and every
  // dead end names the one person who can actually fix it.
  function redeemError(err) {
    const c = err?.code || '';
    const status = err?.status || 0;
    // ── THE TWO MEANINGS OF 404, AND THEY MUST NOT BE MERGED ────────────────
    // "no such code" and "no such endpoint" both arrive as 404, and this
    // function used to answer both with "That code doesn't match anything.
    // Check the digits and try again." That is the wrong sentence in the case
    // that is TRUE TODAY: `redeemInvite` does not exist in `functions/`, so
    // every redemption on this screen 404s, and a crew member would be told
    // their code was mistyped and sent to re-read six digits that were always
    // correct — while the boss, on the phone, insists the code is good.
    //
    // They are told apart by the BODY, not the status. Our own endpoint
    // answers a bad code with `{ok:false, error:'no-such-code'}`; a function
    // that was never deployed answers with the platform's own HTML, which
    // `join()` fails to parse, so `code` is ''. Missing-endpoint is therefore
    // "404 and nothing else", and it is checked FIRST because the branch below
    // it is the one that blames the reader.
    if (!c && (status === 404 || status === 501)) {
      return {
        text: 'Joining isn’t switched on yet — your code is fine.',
        hint: 'Nothing is wrong on your end. Ask your boss to sign you in the usual way for now.'
      };
    }
    if (c === 'no-such-code' || status === 404) {
      return {
        text: 'That code doesn’t match anything.',
        hint: 'Check the digits and try again, or ask your boss for a new one.'
      };
    }
    if (c === 'used' || c === 'expired' || status === 410) {
      return {
        text: 'That code has already been used, or it ran out.',
        hint: 'Ask your boss to send you a new one — it takes them a few seconds.'
      };
    }
    if (c === 'rate-limit' || status === 429) {
      return {
        text: 'Too many tries from this phone.',
        hint: 'Wait a few minutes, then try again.'
      };
    }
    if (status === 501) {
      return {
        text: 'Joining isn’t switched on yet — your code is fine.',
        hint: 'Nothing is wrong on your end. Ask your boss to sign you in the usual way for now.'
      };
    }
    if (status >= 500) {
      return { text: 'The server couldn’t finish that.', hint: 'Try again in a moment.' };
    }
    // The abort from REDEEM_TIMEOUT_MS. Said as a signal problem rather than a
    // code problem, because that is what it almost always is out here — and
    // because "your code is fine, the phone isn't" is the difference between
    // trying again and going to find the boss.
    if (c === 'timeout' || err?.name === 'AbortError') {
      return {
        text: 'That took too long to go through.',
        hint: 'Your code is still good. Try again when you have better signal.'
      };
    }
    if (String(err?.message || '').includes('fetch') || isOffline()) {
      return {
        text: 'Can’t reach the server — check your signal.',
        hint: 'Try again once you have a bar or two.'
      };
    }
    return { text: 'That didn’t go through.', hint: 'Try again in a moment.' };
  }

  /** `navigator.onLine`, defensively — an unguarded read here threw during a
      server render and took the whole error path down with it, turning a bad
      signal into a blank screen. */
  function isOffline() {
    try { return typeof navigator !== 'undefined' && navigator.onLine === false; }
    catch { return false; }
  }
</script>

<div class="jn-shell">
 <div class="jn-stack">
  <div class="jn-card">
    <div class="jn-brand">
      <span class="jn-mark" aria-hidden="true"></span>
      <span class="jn-eyebrow">{product}</span>
    </div>

    <h1 class="jn-title">
      {#if workspace}Join {workspace}{:else}Join your crew{/if}
    </h1>
    <p class="jn-sub">
      {#if fromLink}
        Your boss sent you this link. One tap and this phone is yours.
      {:else}
        Type the {CODE_LEN}-digit code your boss gave you. No email, no password.
      {/if}
    </p>

    <form onsubmit={join} class="jn-form" novalidate>
      {#if !fromLink}
        <div class="jn-field">
          <label class="jn-label" for="jn-code">Your code</label>
          <input
            bind:this={codeInputEl}
            id="jn-code"
            name="one-time-code"
            class="jn-code"
            type="text"
            value={digits}
            oninput={onCodeInput}
            inputmode="numeric"
            pattern="[0-9]*"
            autocomplete="one-time-code"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            enterkeyhint="go"
            maxlength={CODE_LEN}
            placeholder="000000"
            aria-invalid={errorMsg ? 'true' : undefined}
            aria-describedby={errorMsg ? 'jn-error' : 'jn-code-hint'}
            disabled={busy}
          />
          <p class="jn-note" id="jn-code-hint">
            They can read it out to you — you don’t need a text.
          </p>
        </div>
      {/if}

      {#if errorMsg}
        <div class="jn-error" id="jn-error" role="alert">
          <span class="dot"></span>
          <span class="jn-error-text">
            {errorMsg.text}
            {#if errorMsg.hint}<span class="jn-error-hint">{errorMsg.hint}</span>{/if}
          </span>
        </div>
      {/if}

      <!-- Disabled ONLY while the request is in flight. It used to also be
           disabled until six digits were in, which made the button inert with
           nothing on screen explaining why — and made `join()`'s own "Enter the
           6-digit code your boss gave you" branch unreachable code. A control
           that does nothing and says nothing is the worst of the two: the
           person cannot tell whether they mistyped, whether the app is broken,
           or whether they are allowed to be here. Now it always answers. -->
      <button type="submit" class="jn-submit" disabled={busy} aria-disabled={!ready}>
        {#if busy}
          <span class="jn-spin" aria-hidden="true"></span> Joining…
        {:else if workspace}
          Join {workspace}
        {:else}
          Join
        {/if}
      </button>
    </form>

    <!-- ── The shared truck phone ───────────────────────────────────────────
         Two-person crews running one phone is normal in this trade, and the
         app has no identity switcher — every OMW, Start, Done, photo and
         completion note is attributed to whoever signed in that morning, which
         feeds the pay engine. So the screen says it plainly rather than
         letting it be discovered on a payout. -->
    <div class="jn-aside">
      <p class="jn-aside-line">
        <strong>Sharing a phone?</strong> Each person needs their own code, so the
        work lands under the right name — and the right pay.
      </p>
    </div>
  </div>

  <p class="jn-foot">
    <button type="button" class="jn-foot-link" onclick={onexit}>
      Already set up? Sign in
    </button>
  </p>
 </div>
</div>

<style>
  .jn-shell {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    /* Safe-area insets on all four edges — screen-edge surface. */
    padding: calc(var(--s-5) + env(safe-area-inset-top))
             calc(var(--s-5) + env(safe-area-inset-right))
             calc(var(--s-5) + env(safe-area-inset-bottom))
             calc(var(--s-5) + env(safe-area-inset-left));
    background: var(--bg-0);
    overflow-y: auto;   /* never clip the submit on a short viewport */
  }
  .jn-stack {
    width: 100%;
    max-width: 400px;
    margin: auto;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .jn-card {
    width: 100%;
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    padding: var(--s-7) var(--s-6) var(--s-6);
    box-shadow: 0 4px 14px rgba(0,0,0,0.30), 0 32px 80px rgba(0,0,0,0.55);
    position: relative;
    overflow: hidden;
    animation: cardIn var(--d-slow) var(--ease-out);
  }
  /* (The 56×2 cobalt tab on the card's top edge is gone — the same ornament
     the panels and eyebrows dropped. The card is the one object on the
     screen; it does not need a coloured corner to say so.) */
  @keyframes cardIn {
    from { opacity: 0; transform: translateY(8px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .jn-card { animation: none; }
  }

  .jn-brand { display: inline-flex; align-items: center; gap: 10px; margin-bottom: var(--s-5); }
  .jn-mark {
    position: relative;
    width: 28px; height: 28px;
    background: var(--cwc-cobalt);
    border-radius: 7px;
    flex-shrink: 0;
    box-shadow: 0 1px 0 rgba(255,255,255,0.22) inset;
  }
  .jn-mark::before, .jn-mark::after {
    content: '';
    position: absolute;
    background: rgba(255,255,255,0.45);
    pointer-events: none;
  }
  .jn-mark::before { left: 50%; top: 4px; bottom: 4px; width: 1px; transform: translateX(-0.5px); }
  .jn-mark::after  { top: 50%; left: 4px; right: 4px; height: 1px; transform: translateY(-0.5px); }
  /* Sentence case — the house eyebrow (`app.css` .eyebrow) is explicitly
     `text-transform: none`. Same tokens, so it cannot drift from it again. */
  .jn-eyebrow {
    font-family: var(--font-display);
    font-size: var(--t-sm);
    font-weight: 500;
    letter-spacing: 0.01em;
    color: var(--ink-3);
  }

  .jn-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    margin: 0 0 6px;
  }
  .jn-sub {
    color: var(--ink-3);
    margin: 0 0 var(--s-5);
    font-size: var(--t-sm);
    line-height: 1.5;
  }

  .jn-form { display: flex; flex-direction: column; gap: var(--s-3); }
  .jn-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .jn-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
  }
  .jn-note { margin: 2px 0 0; font-size: var(--t-xs); line-height: 1.5; color: var(--ink-4); }

  /* One field, six digits, thumb-sized. Deliberately NOT six separate boxes:
     six inputs on a phone means six focus jumps, a broken paste, and a
     backspace that does not go where anyone expects. */
  .jn-code {
    width: 100%;
    background: var(--bg-3);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    padding: 14px 16px;
    color: var(--ink-0);
    font: inherit;
    font-family: var(--font-display);
    font-size: 24px;             /* well above the 16px iOS zoom floor */
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.32em;
    text-align: center;
    outline: none;
    min-height: 56px;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .jn-code::placeholder { color: var(--ink-4); letter-spacing: 0.32em; }
  .jn-code:hover:not(:disabled) { border-color: var(--line-2); }
  .jn-code:focus { border-color: var(--accent-edge); }
  .jn-code:disabled { opacity: 0.55; cursor: not-allowed; }
  .jn-code[aria-invalid="true"] { border-color: rgba(221,122,110,0.45); }

  .jn-error {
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
  .dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--red);
    flex: none;
    margin-top: 6px;
  }
  .jn-error-text { min-width: 0; }
  .jn-error-hint { display: block; margin-top: 3px; color: var(--ink-3); font-size: var(--t-xs); }

  .jn-submit {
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
  .jn-submit:hover:not(:disabled)  { background: var(--accent-solid-hover); }
  .jn-submit:active:not(:disabled) { background: var(--accent-solid-press); }
  /* Disabled now means one thing only: the request is in flight. `progress`,
     not `not-allowed` — the tap WAS allowed, it is being worked on. */
  .jn-submit:disabled { opacity: 0.6; cursor: progress; }
  /* Not-yet-six-digits. Quieter than a full button, still solid, still
     tappable — and tapping it is what produces the sentence that explains
     itself. This is the visual difference between "not yet" and "never". */
  .jn-submit[aria-disabled="true"]:not(:disabled) { opacity: 0.75; }
  .jn-spin {
    width: 14px; height: 14px;
    border: 2px solid rgba(255,255,255,0.30);
    border-top-color: #fff;
    border-radius: 50%;
    animation: spin 700ms linear infinite;
    flex: none;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .jn-spin { animation-duration: 2s; }
  }

  .jn-aside {
    margin-top: var(--s-5);
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
  }
  .jn-aside-line {
    margin: 0;
    font-size: var(--t-xs);
    line-height: 1.55;
    color: var(--ink-3);
  }
  .jn-aside-line strong { color: var(--ink-2); font-weight: 600; }

  .jn-foot { margin: var(--s-5) 0 0; text-align: center; }
  .jn-foot-link {
    appearance: none;
    background: none;
    border: none;
    padding: 10px 12px;
    min-height: 44px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .jn-foot-link:hover { color: var(--ink-1); }
  .jn-foot-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }

  /* 720 — the law's breakpoint. This was at 480, which is neither of the two
     this codebase uses and left the whole 481-720 band on desktop padding. */
  @media (max-width: 720px) {
    .jn-card { padding: var(--s-6) var(--s-5) var(--s-5); }
  }

  /* Touch: hover sticks after a tap, so every hover rule above is a state that
     stays lit on the device this screen is actually read on. Neutralised at the
     pointer rather than at a width — a phone held sideways reports 721-960px
     and no width query here would have covered it. */
  @media (hover: none), (any-pointer: coarse) {
    .jn-code:hover:not(:disabled) { border-color: var(--line); }
    .jn-submit:hover:not(:disabled) { background: var(--accent-solid); }
    .jn-foot-link:hover { color: var(--ink-3); }
  }
</style>
