<script module>
  // ═══════════════════════════════════════════════════════════════════════
  // THE FRONT DOOR'S DECISIONS, HOISTED SO THEY CAN BE PROVED.
  //
  // Same reason `LoginScreen.svelte` hoists its credential rules into its own
  // module block, in that file's words: "A rule about credentials that only
  // exists inside a component's closure is a rule nothing can test and
  // everything can drift from."
  //
  // Everything here is a pure function of its input — no DOM, no Firebase, no
  // build step — so `v2/scripts/front-door.test.mjs` asserts it directly. The
  // component below is the only caller; nothing changed about what it does.
  // ═══════════════════════════════════════════════════════════════════════

  // ───────────────────────────────────────────────────────────────────────
  // THE SERVER CONTRACT — one endpoint, named once.
  //
  // POST { trade, businessName, phone, email, password }
  //   → 200 { ok: true }                      account + workspace created
  //   → 409 { ok:false, error:'email-taken' } already an account
  //   → 429 { ok:false, error:'rate-limit' }  throttled
  //   → 400 { ok:false, error:'email'|'password'|'business-name'|'trade' }
  //   → 413 { ok:false, error:'too-large' }   body over the ceiling
  //   → 405 { ok:false, error:'method' }      not a POST
  //   → 4xx { ok:false, error:'<code>' }      anything else, message below
  //
  // ⚠ THOSE 400 CODES ARE READ OFF `functions/tenant.js parseSignupRequest()`,
  // NOT INVENTED HERE. This line used to read
  // `'weak-password' | 'invalid-email' | 'invalid-request'` — words this
  // screen's branches were written against and the server has never once sent.
  // The codes did not match, nothing crashed, and three designed screens below
  // were simply unreachable: a refused password fell through to the generic
  // 4xx copy, which tells the person to check the business name and the email.
  // `SERVER_CODE_ALIASES` translates them now. If the server's spelling ever
  // changes, change that table — and do NOT "tidy" this comment back to the
  // outcome names, because this half of it is a report on somebody else's file.
  //
  // It must create the Auth user, stamp the owner role claim, create the
  // workspace/tenant doc, write `settings.business.{name,phone}`, install
  // `TRADES[trade].pricing` as the `settings.pricing` node, and stamp
  // `onboarding.startedAt` — all server-side, in that order, per §S4. The
  // client then signs in with the same credentials through the ordinary path.
  //
  // ── WHERE THE FIELD NAMES LAND, read off the server's own module ──────────
  // `functions/tenant.js` already carries the pure half of this endpoint and it
  // is the authority on shape, not this comment. `newWorkspaceSettings(intake)`
  // takes `{ tenantId, business:{...}, trade, taxRate, crewPct, taxRegistered }`
  // and returns the `settings` node to commit. This screen's four keys map onto
  // exactly three of its inputs:
  //
  //     businessName  → intake.business.name     (TENANT_INTAKE key 'name')
  //     phone         → intake.business.phone    (always '' from here — see S2)
  //     trade         → intake.trade             (a `lib/trades.js` key)
  //     email         → the AUTH identity. NOT `business.email` by default:
  //                     that one is "where customer replies go", which an
  //                     operator may well want somewhere else. The server may
  //                     seed it from this and the operator may change it; what
  //                     it may NOT do is treat the two as the same field.
  //     password      → Auth only. Never written to a document.
  //
  // `newWorkspaceSettings` will return `ok:false` with `missing` listing the
  // eleven required intake fields this screen does not ask (etransferEmail,
  // ownerName, phoneE164 …). THAT IS CORRECT AND IS NOT AN ERROR. The intake
  // list is written for the concierge call `v2/scripts/provision-tenant.mjs`
  // makes; a self-serve workspace is deliberately born incomplete and is
  // finished in the first-run guide, which is why `identityReady()` — not this
  // screen — is what gates issuing a customer-facing document. A 200 here
  // means "the workspace exists", never "the workspace is ready to invoice".
  //
  // The password travels once, over TLS, to our own function — the same shape
  // Firebase's own signUp endpoint uses. It is never stored client-side and is
  // dropped from memory the moment sign-in resolves.
  //
  // AS OF THIS WRITING NO SUCH FUNCTION IS DEPLOYED. `functions/index.js`
  // exports thirteen and none of them is this one, so the flow below reaches
  // its 404 branch and says so honestly. The front-door test reports that as
  // an OUTSTANDING item every run; it is the last thing between this screen
  // and a stranger becoming a customer.
  //
  // DO NOT POINT THIS AT `provisionUser`. It is the near-miss, it is the one
  // wrong turn available here, and it is wrong in the direction that costs the
  // most. It does mint an Auth user and stamp a role claim — but it is an
  // ADMINISTRATIVE endpoint: `resolveProvisionCaller` demands either a bearer
  // ID token that already carries an admin role, or the `CWC_PROVISION_SECRET`
  // break-glass header. A stranger at the front door has neither and never can.
  // Making it answer them means either shipping that secret in the browser
  // bundle or relaxing the caller check on the endpoint that can mint an owner
  // of Sam's live workspace. `createTenant` is a SEPARATE function with a
  // different auth posture — no caller identity, but rate limiting, abuse
  // controls and one workspace per call — precisely so that the admin path
  // never has to be widened to serve the public one.
  // ───────────────────────────────────────────────────────────────────────
  export const PROVISION_ENDPOINT = 'createOrg';

  // Firebase's own floor is 6 (`LoginScreen.MIN_PW_LEN`). This is 8 because
  // the owner credential is the one that can see every customer's address.
  export const MIN_PW = 8;

  // ── THE TWO CEILINGS, READ OFF THE SERVER ──────────────────────────────
  // `functions/tenant.js` refuses a password over `SIGNUP_MAX_PW` (200) and a
  // business name over `SIGNUP_MAX_NAME` (120). Both refusals arrive as the
  // ordinary field codes, and BOTH of them used to produce advice that was
  // actively wrong:
  //
  //   · a 240-character passphrase out of a password manager came back
  //     `password` → `weak-password` → "Try a LONGER one — at least 8
  //     characters". The one instruction that cannot possibly work.
  //   · a pasted 200-character business name cost the whole S4 wait and then
  //     surfaced as an error on S3 about a field two screens back.
  //
  // Stated here so both are caught before the request leaves, with the true
  // sentence. THE SERVER IS STILL THE AUTHORITY — `invalid-name` and
  // `weak-password` keep their branches below, because a build shipped before
  // a ceiling moves must still say something sane. These numbers are a
  // courtesy, not the enforcement.
  //
  // NOT ENFORCED WITH `maxlength` ON THE PASSWORD FIELD, ever: a maxlength
  // silently truncates a paste, so the account would be created with half of
  // what the password manager saved and the operator would be locked out of
  // their own workspace on day two by a field that looked like it worked.
  export const MAX_PW = 200;
  export const MAX_NAME = 120;

  /**
   * WHERE THE SIGN-IN SCREEN LOOKS FOR A REMEMBERED USERNAME.
   *
   * The literal is `LoginScreen.svelte`'s `REMEMBER_KEY`, restated rather than
   * imported: that file dynamically imports THIS one, and importing back would
   * close the cycle. `front-door.test.mjs` asserts the two spellings agree, so
   * the duplication cannot rot.
   *
   * WHY THIS SCREEN WRITES IT. Signing in happens here, through `signIn()`
   * directly — the sign-in card never runs, so nothing was ever remembered for
   * the one person in the product who has typed their address exactly once.
   * They retype it tomorrow morning, and — worse — the post-create sign-in
   * failure below tells them to "sign in with the email you just chose" onto a
   * blank form. Written the instant the workspace is real, so both endings land
   * on a screen that already knows who they are.
   */
  export const REMEMBER_KEY = 'cwc.lastUser';

  // Provisioning does real work — an Auth user, a workspace doc, a price pack —
  // so the ceiling is generous. It exists because `fetch` has none at all, and
  // a screen with no button on it that never resolves is the worst failure this
  // flow can produce: the person cannot retry, cannot go back, and cannot tell
  // whether they now have an account.
  export const PROVISION_TIMEOUT_MS = 30000;

  // ── S1 tiles ───────────────────────────────────────────────────────────
  // One label each, NO icons, NO descriptions. This is a recognition task;
  // prose turns it back into a reading task and an icon set competes with the
  // one cobalt accent on the screen. `general` is a quiet text link below
  // rather than a final tile, because it is the skip and not a peer.
  //
  // THE COUNT IS NOT A BUDGET. It is however many trades `trades.js` defines,
  // minus the one that is the skip — and `front-door.test.mjs` asserts that
  // relationship against the registry rather than against a number, because a
  // hardcoded count is only right until the next trade lands and its failure
  // mode is to leave that trade unreachable.
  //
  // Keys are `lib/trades.js`'s keys — that module owns the trade registry and
  // the price packs, and the key we send is the key the server writes. Names
  // resolve from the registry with a compiled fallback so a rename over there
  // cannot render a blank tile here.
  //
  // Every trade `trades.js` offers except `general`, which is the "Something
  // else" link below rather than a tile. signup-client.test.mjs asserts this
  // list against the registry, so a trade added there cannot go missing here.
  export const TILE_KEYS = [
    'window-cleaning', 'pressure-washing', 'gutters', 'landscaping',
    'snow-removal', 'holiday-lighting', 'painting', 'pools', 'property-maintenance'
  ];
  export const FALLBACK_NAMES = {
    'window-cleaning': 'Window cleaning',
    'pressure-washing': 'Pressure washing',
    'gutters': 'Gutters',
    'landscaping': 'Lawn care & landscaping',
    'snow-removal': 'Snow removal',
    'holiday-lighting': 'Holiday lighting',
    'painting': 'Painting',
    'pools': 'Pools',
    'property-maintenance': 'Property maintenance'
  };
  export const SOMETHING_ELSE = 'general';

  /** Lower-cased, trimmed. The server is sent this, never the raw field. */
  export function normalizeSignupEmail(raw) {
    return String(raw ?? '').trim().toLowerCase();
  }

  /** The one address test on this screen. Same shape the sign-in screen uses. */
  export function isValidSignupEmail(raw) {
    const s = normalizeSignupEmail(raw);
    return !!s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
  }

  // ── The error vocabulary ───────────────────────────────────────────────
  // Server and network failures translated into something a person standing
  // in a driveway can act on. Never the raw code.
  //
  // THE INVARIANT, and it is the whole reason these are separate functions:
  // a message is allowed to promise "nothing was created" ONLY when the
  // server actually said so. The moment provisioning succeeds, that promise
  // becomes a lie and `signInAfterCreateError` takes over.

  /**
   * HOW SURE ARE WE THAT NO WORKSPACE EXISTS? Three answers, and the copy
   * below is not free to pick its own.
   *
   *   'refused'  the server ANSWERED and the answer was no. It received the
   *              request, declined it, and created nothing. Only this tier
   *              may print "Nothing was created."
   *   'unknown'  we never got a usable answer — the connection dropped, the
   *              clock ran out, the server 500'd halfway through, or it
   *              answered 200 with a body we could not read. THE REQUEST MAY
   *              HAVE BEEN CARRIED OUT. Saying "nothing was created" here is
   *              a guess dressed as a fact, and it is the guess that makes
   *              somebody type a second email address.
   *   'created'  we have since learned the workspace is real (see the
   *              `maybeCreated` branch on 409 below).
   *
   * THE HOLE THIS CLOSES. Every non-answer used to print "Nothing was
   * created." A dropped connection after the server had already minted the
   * account therefore told the operator a falsehood, and their retry came
   * back `409 email-taken` — which read as "a stranger owns your email
   * address" for a workspace they had made themselves thirty seconds earlier.
   * That is a lost customer produced entirely by copy.
   *
   * A 5xx counts as UNKNOWN, not refused: the server accepted the request and
   * fell over somewhere inside it, and "somewhere" includes after the Auth
   * user was minted. Every 4xx counts as refused — a validation failure is a
   * decision, and a decision is an answer.
   */
  /**
   * THE SPELLING SEAM. `functions/tenant.js` and this file are two halves of
   * one contract and they did not agree on the words.
   *
   * `parseSignupRequest()` over there refuses with `error:'password'`,
   * `'email'`, `'business-name'` and `'trade'`. Every branch below was written
   * against `'weak-password'` and `'invalid-email'`. Nothing crashed — the
   * codes simply never matched, so a refused password fell all the way to the
   * generic 4xx sentence, which reads:
   *
   *     "The server wouldn’t accept that."
   *     "Check the business name and email for anything unusual…"
   *
   * — naming the two fields that were fine and not the one that was wrong.
   * Three designed screens on this file were unreachable on the live contract.
   *
   * Mapped here rather than renamed over there because the server's codes are
   * FIELD NAMES, which is the right vocabulary for an API, and this screen's
   * are OUTCOMES, which is the right vocabulary for a person. Both spellings
   * stay accepted forever: the server's, and the ones this file already used,
   * so neither side can break the other by landing first.
   */
  export const SERVER_CODE_ALIASES = Object.freeze({
    'password': 'weak-password',
    'email': 'invalid-email',
    'business-name': 'invalid-name',
    'trade': 'invalid-trade',
    // Neither is reachable from this screen — the body is four short fields and
    // the method is always POST. They are mapped so that a hand-rolled client or
    // a future field cannot land in a branch that promises the wrong thing.
    'too-large': 'invalid-request',
    'method': 'invalid-request'
  });

  /** A server refusal code in this screen's vocabulary. Total: anything
   *  unrecognised passes through unchanged rather than being blanked. */
  export function normalizeProvisionCode(raw) {
    const c = String(raw ?? '').trim();
    return Object.prototype.hasOwnProperty.call(SERVER_CODE_ALIASES, c)
      ? SERVER_CODE_ALIASES[c] : c;
  }

  /**
   * WHICH BOX IS WRONG — so `aria-invalid` lands on that box and no other.
   *
   * THE DEFECT: every error on S3 set `aria-invalid="true"` on BOTH inputs,
   * because the only test either of them ran was `errorMsg ? 'true' : …`. A
   * refused password therefore announced the email field as invalid too, and a
   * screen-reader user was sent to correct an address that was never the
   * problem. The red border did the same thing to everybody else.
   *
   * Total by design: an error we cannot pin on one field returns null, and a
   * null field marks NOTHING invalid rather than guessing. The rail underneath
   * still carries the sentence, and `aria-describedby` still points at it — so
   * nothing is lost by declining to blame a box.
   */
  export function errorFieldFor(code) {
    const c = normalizeProvisionCode(code);
    if (c === 'weak-password') return 'password';
    if (c === 'invalid-email' || c === 'email-taken') return 'email';
    if (c === 'invalid-owner-name') return 'owner-name';
    return null;
  }

  export function provisionCertainty(err) {
    const code = normalizeProvisionCode(err?.code);
    const status = Number(err?.status) || 0;
    // `not-enabled` is the server's own switch being off; `workspace-exists`
    // and `in-progress` are the other two 409s. All are decisions the server
    // reached before touching anything, so all are refusals.
    if (code === 'email-taken' || code === 'rate-limit' || code === 'weak-password' ||
        code === 'invalid-email' || code === 'invalid-request' ||
        code === 'invalid-name' || code === 'invalid-trade' ||
        code === 'workspace-exists' || code === 'not-enabled') return 'refused';
    // NOT `in-progress`. The request it names is at that moment still running,
    // so "nothing was created" is exactly the thing nobody can promise about
    // it — and its own branch returns 'created' rather than this.
    if (code === 'in-progress') return 'unknown';
    if (status >= 400 && status < 500) return 'refused';
    return 'unknown';
  }

  /**
   * The one sentence every 'unknown' failure ends on. It is a single constant
   * because four branches saying nearly-the-same thing is how one of them
   * drifts back into promising something it cannot know.
   *
   * It does two jobs: it stops them retyping (nothing was lost), and it warns
   * them in advance that a retry may come back "already taken" — so that when
   * it does, it reads as the good news it is rather than as a wall.
   */
  export const RETRY_TAIL =
    'Everything you typed is still here. If the workspace did get made, you’ll be told to sign in instead.';

  /**
   * A failure before this screen saw a 200.
   *
   * @param err  the thrown provisioning error
   * @param ctx  { maybeCreated } — true when an EARLIER attempt on this same
   *             email address ended 'unknown'. It changes exactly one message
   *             (409) and it changes it from a wall into a door.
   */
  export function provisionError(err, ctx) {
    const code = normalizeProvisionCode(err?.code);
    const status = Number(err?.status) || 0;
    const certainty = provisionCertainty(err);

    // ── THE THREE 409s, AND THEY ARE THREE DIFFERENT FACTS ─────────────────
    // `createTenant` throws 409 with `workspace-exists`, `in-progress` and
    // `email-taken`. This screen used to match on `status === 409` FIRST, so
    // all three rendered "There is already an account on that email — start
    // again with a different address."
    //
    // For `workspace-exists` that sentence is not merely imprecise, it is a
    // trap: the deployment holds one workspace and it is somebody else's, so
    // NO address will ever work, and the copy's only instruction was to go and
    // try more of them. Someone would sit there burning three addresses on a
    // door that can never open. For `in-progress` it is worse — it tells them
    // to abandon a signup that is at that moment succeeding.
    //
    // So the codes are matched before the status, always, and the status-only
    // 409 keeps the email reading because that is the one an older server
    // build sends bare.
    if (code === 'workspace-exists') {
      return {
        certainty,
        text: 'This workspace is already set up — it belongs to a business.',
        hint: 'A different email won’t help; there is only room for one business here. If you work for them, tap “Already have an account? Sign in” below. If you were promised one of your own, whoever sent you this link needs to send you a different one.'
      };
    }
    if (code === 'in-progress') {
      return {
        // Not 'refused' in any sense the reader cares about: the request they
        // are waiting on is still running, and the worst thing they can do is
        // start a second one.
        certainty: 'created',
        text: 'That signup is already going through.',
        hint: 'Give it about ten seconds, then tap “Already have an account? Sign in” below and use the email and password you just chose. Don’t start again — you would only be queueing behind the same one.'
      };
    }
    if (code === 'email-taken' || status === 409) {
      // THE ORPHANED ACCOUNT. The server adopts an interrupted signup by a
      // breadcrumb it wrote itself — but it can be killed between minting the
      // account and recording that breadcrumb, and its own comments name the
      // result: "an account exists with no workspace". The next attempt then
      // gets a plain `email-taken` for an account THIS PERSON caused thirty
      // seconds ago.
      //
      // Which is why the copy here does not promise a workspace — only an
      // account, which is all we know exists — and carries the fallback for
      // when signing in lands them somewhere empty.
      if (ctx?.maybeCreated) {
        return {
          certainty: 'created',
          text: 'That last try got further than it looked — there is already an account on this email.',
          hint: 'It is almost certainly yours. Tap “Already have an account? Sign in” below and use the email and password you just chose. If that doesn’t let you in, start again with a different address.'
        };
      }
      return {
        certainty,
        text: 'There is already an account on that email.',
        hint: 'Tap “Already have an account? Sign in” below, or start again with a different address.'
      };
    }
    if (code === 'rate-limit' || status === 429) {
      return {
        certainty,
        text: 'Too many tries from this connection.',
        hint: 'Wait a few minutes and try again. Nothing was created.'
      };
    }
    // WEAK PASSWORD, SERVER-SIDE. The field is already floored at MIN_PW here,
    // so reaching this means the server applied a rule this screen does not
    // know — a length it raised, or a breached-password list. Naming our own
    // floor would then be advice that fails again, so the copy asks for a
    // better password rather than a longer one.
    if (code === 'weak-password') {
      return {
        certainty,
        text: 'That password was refused.',
        hint: `Try a longer one — at least ${MIN_PW} characters, and not a word or a date anyone could guess. Nothing was created.`
      };
    }
    // The address passed `isValidSignupEmail` and the server still would not
    // take it: a domain that does not resolve, or a disposable-mail block.
    if (code === 'invalid-email') {
      return {
        certainty,
        text: 'That email address was refused.',
        hint: 'Check it for a typo, or use a different one. It has to be an address you can actually receive mail at. Nothing was created.'
      };
    }
    // THE NAME AND THE TRADE ARE TWO SCREENS BACK. Both are validated here
    // before the request leaves, so reaching either of these means the server
    // applied a limit this screen does not know — a length ceiling, or a trade
    // key that has been retired from the price-pack registry since this bundle
    // was built. The copy's whole job is to say WHICH SCREEN to go back to,
    // because the error rail renders on S3 and the field it is about is not on
    // it. Without that sentence the person is looking at an email box being
    // told their business name is wrong.
    if (code === 'invalid-name') {
      return {
        certainty,
        text: 'That business name wasn’t accepted.',
        hint: 'Tap Back and try a shorter one — write it the way you’d write it on an invoice. Nothing was created.'
      };
    }
    if (code === 'invalid-owner-name') {
      return {
        certainty,
        text: 'That name is reserved in the app.',
        hint: 'Use your own first name — it signs your texts and heads the crew list. Nothing was created.'
      };
    }
    if (code === 'invalid-trade') {
      return {
        certainty,
        text: 'That trade isn’t one we can set up a price list for.',
        hint: 'Tap Back twice and choose again — if the one you picked has gone, “Something else” gives you a blank price list you can fill in. Nothing was created.'
      };
    }
    // THE TWO WAYS THE DOOR IS SHUT, and they read identically on purpose.
    //   404          the function is not deployed at all.
    //   501 not-enabled  it IS deployed and its own env switch is off — the
    //                server-side twin of VITE_SELF_SERVE_SIGNUP, and the whole
    //                point of there being two is that a client flag protects
    //                nobody. `functions/tenant.js` sends this on every
    //                deployment where the variable is unset, which today is
    //                all of them.
    // The person on the other end cannot act on the difference and should not
    // be asked to; the code is matched as well as the status only so that a
    // future 503-flavoured refusal cannot slip past into the 5xx branch and be
    // reported as an outage.
    if (code === 'not-enabled' || status === 404 || status === 501) {
      return {
        certainty,
        text: 'Signing up isn’t switched on for this deployment yet.',
        hint: 'Nothing was created, and this one is on us rather than on you. If somebody has already made your workspace, tap “Already have an account? Sign in” below.'
      };
    }
    // Any other refusal in the 4xx band — a missing field, a payload the
    // server would not parse. It is our bug, not theirs, so the copy does not
    // ask them to hunt for the mistake.
    if (status >= 400 && status < 500) {
      return {
        certainty,
        text: 'The server wouldn’t accept that.',
        hint: 'Nothing was created. Check the business name and email for anything unusual, then try again.'
      };
    }
    if (status >= 500) {
      return {
        certainty,
        text: 'The server couldn’t finish that.',
        hint: 'Try again in a moment. ' + RETRY_TAIL
      };
    }
    // ANSWERED 200 WITH SOMETHING UNREADABLE — a hosting rewrite serving an
    // HTML error page, or a proxy that ate the body. The status says yes and
    // the body says nothing, so this is the least knowable failure on the
    // screen and it must not be flattened into the generic tail.
    if (status >= 200 && status < 300) {
      return {
        certainty,
        text: 'The server answered with something we couldn’t read.',
        hint: 'Try again. ' + RETRY_TAIL
      };
    }
    // THE SCREEN THAT NEVER CAME BACK. `fetch` has no default timeout, so a
    // server that accepts the connection and then says nothing leaves S4
    // spinning "Nearly there" forever — a dead screen with no button on it, on
    // the first minute of the product. `PROVISION_TIMEOUT_MS` aborts it; this
    // is the sentence that abort turns into.
    if (code === 'timeout' || err?.name === 'AbortError') {
      return {
        certainty,
        text: 'The server took too long to answer.',
        hint: 'Try again. ' + RETRY_TAIL
      };
    }
    if (String(err?.message || '').includes('fetch') || isOffline()) {
      return {
        certainty,
        text: 'Can’t reach the server — check your signal.',
        hint: 'Try again once you have a bar or two. ' + RETRY_TAIL
      };
    }
    return { certainty, text: 'That didn’t go through.', hint: 'Try again in a moment. ' + RETRY_TAIL };
  }

  /**
   * A failure AFTER the server answered 200 — the workspace is real and the
   * sign-in is what fell over.
   *
   * THE DEFECT THIS EXISTS TO CLOSE: this branch used to run through
   * `provisionError` too. A Firebase auth error carries none of the codes it
   * looks for, so every one of them fell to the generic tail — which told the
   * operator "Nothing was created" about a workspace that had just been
   * created, and invited a retry that could only ever come back
   * `409 email-taken`. The account exists; saying otherwise is the one lie
   * this screen cannot afford, because it is the lie that makes someone type
   * a second email address.
   */
  export function signInAfterCreateError(err) {
    const code = err?.code || '';
    if (code === 'auth/network-request-failed' || isOffline()) {
      return {
        certainty: 'created',
        text: 'Your workspace was created — then the signal dropped before you were signed in.',
        hint: 'Nothing was lost. When you have a bar or two, sign in with the email and password you just chose.'
      };
    }
    if (code === 'auth/too-many-requests') {
      return {
        certainty: 'created',
        text: 'Your workspace was created — this device is just locked out for a few minutes.',
        hint: 'Nothing was lost. Wait about five minutes, then sign in with the email and password you just chose.'
      };
    }
    return {
      certainty: 'created',
      text: 'Your workspace was created — signing you in is what didn’t go through.',
      hint: 'Nothing was lost. Tap “Already have an account? Sign in” and use the email and password you just chose.'
    };
  }

  /** navigator.onLine, defensively — this module is loaded under SSR too. */
  function isOffline() {
    try { return typeof navigator !== 'undefined' && navigator.onLine === false; }
    catch { return false; }
  }

  /** The browser's IANA time zone ('' when it won't say) — signup's only hint at the province. */
  export function browserTimeZone() {
    try { return String(Intl.DateTimeFormat().resolvedOptions().timeZone || ''); }
    catch { return ''; }
  }
</script>

<script>
  // ═══════════════════════════════════════════════════════════════════════
  // THE FRONT DOOR THAT DOES NOT EXIST YET.
  //
  // `grep -rn "createUserWith" v2/src` returns zero, this file included.
  //
  // The only account-creation path in the product is `provisionUser`, and it is
  // an administrator's tool, not a door: a caller must present an admin ID
  // token or the break-glass secret, and it refuses the burned shared password
  // outright. (An earlier note here described `bootstrapUsers` — a hardcoded
  // six-name array handing every human the same password. That is gone;
  // `provisionUser` replaced it. Anyone reading this to decide what still needs
  // building should verify against `functions/index.js` rather than this line.)
  //
  // This is `docs/onboarding-design.md` §2, screens S1–S4, built exactly as
  // specced: three screens, three taps, four typed fields, no credit card, no
  // import, no settings screen, and NOTHING asked for our benefit.
  //
  // ── IT IS BEHIND A FLAG, AND THE FLAG IS PER-BUILD ────────────────────────
  // `SELF_SERVE_SIGNUP` in `lib/onboardingFlags.js` now resolves differently
  // in the two builds this repository produces, through the same env seam that
  // carries the product name:
  //
  //   v2/.env             VITE_SELF_SERVE_SIGNUP=0   Sam's live company app.
  //                       OFF, and it is a hard gate, not a default. There is
  //                       one database behind that build; a stranger who
  //                       completed this form would land in the book that pays
  //                       six people.
  //   v2/.env.crewdocket  VITE_SELF_SERVE_SIGNUP=1   the CrewDocket product,
  //                       pointed at its own Firebase project with no other
  //                       operator's data in it — which is condition 1's
  //                       project-per-tenant branch, satisfied.
  //
  // Read `onboardingFlags.js` for the full five conditions and which of them
  // each build meets. `createTenant` now EXISTS in `functions/tenant.js`, but
  // it carries its own server-side switch and that switch is off everywhere —
  // unset, it answers 501 `not-enabled`. So the most likely ending this screen
  // has today is still the shut-door branch below, and that branch is not
  // decoration. Two switches, deliberately: a client flag protects nobody,
  // because the client is a file a stranger can edit.
  //
  // ── THIS SCREEN DOES NOT MINT ACCOUNTS ────────────────────────────────────
  // There is no `createUserWithEmailAndPassword` here and there must never be
  // one. Client-side account creation works against the PUBLIC Firebase API
  // key, which means the only thing standing between a stranger and an account
  // is a console toggle — the exact toggle that was found ENABLED on
  // 2026-08-02 and switched off by hand. Instead the whole payload goes to one
  // server endpoint that decides, in one place, on the server, whether an
  // account and a workspace are created at all. Console self-signup stays off
  // forever and this screen still works.
  //
  // ── THE ANTI-PATTERN THIS SCREEN IS DEFINED AGAINST ───────────────────────
  // Reviewers report Jobber's signup asks how you heard about them, why you
  // need it, and your ESTIMATED ANNUAL REVENUE — none of which affect setup —
  // then interrupts with a limited-time-offer screen before the user has
  // received anything at all. Nothing between the front door and the first
  // booked job may exist for our benefit. No qualification questions, no
  // upsell interstitial, no trial banner, no "how did you hear about us".
  // Attribution is asked after the first invoice is PAID, in-app, where the
  // answer is also more honest. Cost to comply: zero. (§8 of the spec.)
  //
  // MOBILE: every claim in this file is UNVERIFIED-ON-DEVICE. Nothing here has
  // been opened on real hardware — see docs/mobile-why-it-keeps-missing.md. A
  // resized desktop window has no software keyboard and cannot see the class
  // of defect that matters most on this screen.
  // ═══════════════════════════════════════════════════════════════════════

  import Icon from '../lib/Icon.svelte';
  import { navigate } from '../lib/router.svelte.js';
  import { fnUrl } from '../lib/env.js';
  import { signIn } from '../lib/firestore.js';
  import { sendVerifyEmail } from '../lib/verifyEmail.js';
  import { appName } from '../lib/business.js';
  import { TRADES } from '../lib/trades.js';
  import { CREW_INVITE_JOIN } from '../lib/onboardingFlags.js';
  import { captureSignupSource, signupSource } from '../lib/signupSource.js';
  import { tick } from 'svelte';

  // Which link brought them (website button, a customer page, a referral):
  // kept from the first visit, sent with the signup — see signupSource.js.
  captureSignupSource();

  // Called when the visitor chooses the ordinary sign-in screen instead.
  // Owned by LoginScreen (the pre-auth router) — see its header.
  let { onexit = () => {} } = $props();

  // PROVISION_ENDPOINT, MIN_PW, TILE_KEYS, FALLBACK_NAMES, SOMETHING_ELSE, the
  // two validators and the two error vocabularies all live in the module block
  // at the top of this file, where a headless harness can reach them. They are
  // in scope here without an import.
  const tiles = TILE_KEYS.map(key => ({
    key,
    name: TRADES?.[key]?.name || FALLBACK_NAMES[key] || key
  }));

  // ── State ──────────────────────────────────────────────────────────────
  // ARRIVED FROM A TRADE PAGE. "Start with this list" on crewdocket.com's
  // lawn-care page links here with ref=site-trade-landscaping, and the first
  // screen then asked "What do you do?" of someone who had just told us. The
  // trade comes pre-picked and the flow opens on S2; Back still changes it.
  const refTrade = (() => {
    try {
      const m = /^site-trade-([a-z-]+)$/.exec(String(signupSource()?.ref || ''));
      return m && TILE_KEYS.includes(m[1]) ? m[1] : '';
    } catch { return ''; }
  })();
  let step   = $state(refTrade ? 2 : 1);          // 1 trade · 2 name · 3 account · 4 building
  let trade  = $state(refTrade);
  let bizName = $state('');
  let ownerName = $state('');
  let email   = $state('');
  let password = $state('');
  let showPw  = $state(false);
  let busy    = $state(false);
  // Inline, persistent error — never a toast. Same law as the sign-in screen:
  // a message you cannot afford to have time out while the user is looking at
  // the keyboard does not belong in a toast.
  //
  // `{ text, hint, field }`. `field` is the ONE box the sentence is about, or
  // null when it is about neither — see `errorFieldFor` in the module block.
  let errorMsg = $state(null);

  // THE ADDRESS WE KNOW A WORKSPACE EXISTS FOR.
  //
  // Set the moment the server answers ok — before sign-in is even attempted,
  // because the workspace is real from that instant whatever happens next.
  //
  // THE DEFECT IT CLOSES, and it is the one this screen's own header spends
  // forty lines warning about, one step further along. Provisioning succeeds,
  // `signIn` then fails (signal drops in the two seconds between), and the
  // screen correctly says "Your workspace was created — signing you in is what
  // didn't go through." Underneath that sentence sat a live, enabled button
  // reading CREATE WORKSPACE. Pressing it — which is the loudest thing on the
  // screen and the verb they came here for — sent a second request, got the
  // inevitable 409, and printed "There is already an account on that email …
  // or start again with a different address."
  //
  // Told, thirty seconds after making a workspace, to go and make another one
  // on another address. Two fixes, because one of them is the door and the
  // other is the wall behind it:
  //   · the button stops being "Create workspace" once we know one exists, and
  //   · this address folds into `maybeCreated`, so even a route back into that
  //     409 reads as "that was you" rather than as a stranger's account.
  let createdEmail = $state('');

  // THE ADDRESS A PREVIOUS ATTEMPT MIGHT HAVE CREATED A WORKSPACE FOR.
  //
  // Set whenever an attempt ends `certainty: 'unknown'` — a timeout, a dropped
  // connection, a 500, an unreadable body. Not $state: nothing renders it, it
  // only has to survive from one submit to the next.
  //
  // It is STICKY on purpose. A later refusal does not disprove an earlier
  // maybe: a 429 on attempt two says nothing whatsoever about whether attempt
  // one's request reached the database before the signal died. The one thing
  // that clears it is typing a DIFFERENT email — at which point a 409 really
  // is a stranger's account and must read like one — and storing the address
  // rather than a boolean is what makes that comparison free.
  let unknownEmail = '';

  let bizInputEl   = $state(null);
  let emailInputEl = $state(null);
  let ownerInputEl = $state(null);

  // ── WHERE FOCUS GOES WHEN THE SCREEN CHANGES ────────────────────────────
  // Nothing moved it on a touch device. `pickTrade` focused the business-name
  // input only `if (isDesktop())` — correctly, since autofocusing on a phone
  // throws the keyboard up over the card — and there was no other branch. So
  // on a phone the tapped tile was destroyed with focus still on it, focus
  // fell back to <body>, and a VoiceOver user was left at the top of the
  // document with no announcement that the screen had changed at all. Three
  // times in a four-tap flow.
  //
  // A heading is the right landing place: it is not editable, so it cannot
  // raise the keyboard, and focusing it reads the new screen's own title —
  // which is the sentence that says where you now are. One ref per step so
  // the value can never be the *other* branch's teardown null.
  let s1TitleEl = $state(null);
  let s2TitleEl = $state(null);
  let s3TitleEl = $state(null);
  function focusStepTitle(n) {
    const el = n === 1 ? s1TitleEl : n === 2 ? s2TitleEl : s3TitleEl;
    try { el?.focus?.({ preventScroll: false }); } catch { /* older browsers */ }
  }
  // The way out after a post-create sign-in failure. See `createdEmail`.
  let signInBtnEl = $state(null);

  /**
   * Hand the address to the sign-in screen so it is already in the box.
   *
   * Storage can throw (private mode, storage disabled, a full quota) and this
   * is a convenience on the single most important request in the product — it
   * may never be the reason a workspace fails to be created. Same posture, and
   * the same key, as `LoginScreen.writeRemembered`.
   */
  function rememberOwner(em) {
    try { localStorage.setItem(REMEMBER_KEY, em); } catch { /* non-fatal */ }
  }

  // ── THE WAIT, MEASURED ──────────────────────────────────────────────────
  // S4 said "This takes a few seconds" and then held that sentence for up to
  // PROVISION_TIMEOUT_MS — thirty of them. Past about eight seconds the copy
  // has stopped being reassurance and become the thing the screen is lying
  // about, at the exact moment the person is deciding whether their password
  // went somewhere real.
  //
  // ELAPSED TIME IS A FACT WE ACTUALLY HAVE. It is the only one: the call is a
  // single round trip and nothing reports back from inside it, which is why
  // there is no percentage here and no list that ticks itself off on a timer.
  // A checklist lighting up on a `setInterval` is a fake progress bar wearing
  // different clothes, and this flow's whole posture is that it does not lie
  // about work it cannot see. So the only thing that changes with time is a
  // sentence about time.
  let waited = $state(0);
  $effect(() => {
    if (step !== 4) { waited = 0; return; }
    const started = Date.now();
    const id = setInterval(() => { waited = Math.round((Date.now() - started) / 1000); }, 1000);
    return () => clearInterval(id);
  });
  const waitLine = $derived(
    waited < 8  ? 'Nearly there'
    : waited < 20 ? 'Still going — this one is slower than usual.'
    : 'Still going. If it can’t finish, you’ll be told exactly what happened and nothing you typed will be lost.'
  );

  const product = $derived(appName());

  /**
   * A trade label placed MID-SENTENCE — "Your ___ price list is going in."
   *
   * The registry labels are sentence-case ("Window cleaning", "Pools & spas").
   * Lowercase the FIRST WORD ONLY, and only when it is not already all-caps, so
   * an acronym in a future label ("HVAC") never reads "hvac".
   */
  function tradeInSentence(label) {
    const s = String(label || '').trim();
    if (!s) return 'trade';
    const [first, ...rest] = s.split(' ');
    const kept = /^[A-Z0-9&]+$/.test(first) ? first : first.toLowerCase();
    return [kept, ...rest].join(' ');
  }

  const chosenTrade = $derived(
    trade ? (TRADES?.[trade]?.name || FALLBACK_NAMES[trade] || 'your trade') : ''
  );
  // The S2 placeholder builds an example from the trade — "e.g. Roofing Co."
  // The generic pack's registry name is "General service", which would render
  // "e.g. General service Co.", an example of nothing. Someone who tapped
  // "Something else" is precisely the person the example cannot be guessed for,
  // so they get a shape rather than a wrong guess.
  // Title-cased like a real sign on a truck: "e.g. Northside Pressure
  // Washing", not "e.g. Pressure washing Co.".
  const titleCase = (s) => String(s).split(' ').map(w => w === '&' ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  // Short enough to show whole in a phone-width field: the trade's first half
  // ("Lawn care & landscaping" → "Lawn Care"), so it never ends mid-word.
  const namePlaceholder = $derived.by(() => {
    if (!trade || trade === SOMETHING_ELSE) return 'Your business name';
    const short = String(chosenTrade || '').split(/\s+&\s+|,/)[0].replace(/^Property maintenance$/i, 'Property care');
    return `e.g. Northside ${titleCase(short)}`;
  });

  // Desktop autofocus only. Autofocusing on a phone throws the soft keyboard
  // up before the user has seen the screen and shoves the card off-viewport —
  // the same rule the sign-in screen already follows.
  const isDesktop = () => {
    try { return window.matchMedia('(min-width: 721px)').matches; }
    catch { return false; }
  };

  function clearError() { if (errorMsg) errorMsg = null; }

  // ── S1 → S2. One tap, no confirm, no Continue button. ───────────────────
  async function pickTrade(key) {
    trade = key;
    errorMsg = null;
    step = 2;
    await tick();
    // Desktop: straight into the field, which is where the typing happens and
    // where a screen reader hears the label. Touch: the heading, because the
    // field would drag the keyboard up over a screen nobody has read yet.
    if (isDesktop()) bizInputEl?.focus?.();
    else focusStepTitle(2);
  }

  async function back() {
    if (busy) return;
    errorMsg = null;
    if (step <= 1) return;
    step -= 1;
    await tick();
    // Back is a screen change too. It used to move nothing at all — on touch
    // the Back button itself survives the change, so focus stayed on a control
    // whose meaning had silently shifted by one screen.
    if (isDesktop() && step === 2) bizInputEl?.focus?.();
    else focusStepTitle(step);
  }

  // ── S2 → S3 ────────────────────────────────────────────────────────────
  // ONE FIELD. It used to be two — the business name plus an optional mobile,
  // labelled "optional", with a note admitting "Nothing texts anyone."
  //
  // That note was the argument for cutting it. A field whose own helper text
  // says it does nothing today is, by this flow's governing rule, a field that
  // can be filled in later — and a field that can be filled in later does not
  // belong on the first screen. It cost a line of chrome, a decision, and a
  // second look at a screen that should be answerable without one.
  //
  // IT IS A HANDOFF, NOT A HOLE. The number is still asked for, by name, in the
  // first-run guide's opening step: `lib/Onboarding.svelte` OWNER_STEPS[0]
  // "Make it yours" reads "Your business name, your number, your e-transfer
  // address" and opens Settings, which is where it can actually be checked
  // against what prints on an invoice. That is a better place to ask than in
  // front of someone who has not yet seen the product.
  //
  // The business name stays, and stays required: a quote headed "My Business"
  // is worse than the field that prevents it, and unlike the number it has no
  // honest default — see `identityStepState` in Onboarding for what a resolver
  // with a compiled fallback does to a brand-new workspace.
  async function submitName(e) {
    e.preventDefault();
    if (busy) return;
    if (!bizName.trim()) {
      errorMsg = { text: 'What is the business called? It goes on every quote and invoice you send.', field: 'name' };
      bizInputEl?.focus?.();
      return;
    }
    // THE CEILING, CAUGHT ON THE SCREEN THAT OWNS THE FIELD. The server
    // refuses over MAX_NAME — and that refusal arrives two screens later, at
    // the end of the S4 wait, as an error rail on S3 that has to open by
    // telling the person to tap Back. Everything about that is worse than one
    // sentence here, next to the box, before anything is created.
    if (bizName.trim().length > MAX_NAME) {
      errorMsg = {
        text: `That name is longer than ${MAX_NAME} characters.`,
        hint: 'Write it the way you would write it at the top of an invoice — the trading name, not the legal one. There is room for the rest in Settings.',
        field: 'name'
      };
      bizInputEl?.focus?.();
      return;
    }
    errorMsg = null;
    step = 3;
    await tick();
    // The first empty field — Your name sits above Email.
    if (isDesktop()) (String(ownerName || '').trim() ? emailInputEl : ownerInputEl)?.focus?.();
    else focusStepTitle(3);
  }

  // ── S3 → S4 ────────────────────────────────────────────────────────────
  // Email, not phone + OTP. `docs/multi-tenant.md` warns that onboarding must
  // work without SMS: Twilio is per-operator config and a brand-new workspace
  // has no sending number and no A2P 10DLC registration on day one. Phone-first
  // identity would make the front door depend on a carrier queue measured in
  // days. The CREW never sees a password at all — that is `Join.svelte`.
  // MIN_PW is defined in the module block above.

  // ─── Continue with Google ────────────────────────────────────────────
  // No password to invent on a phone. The popup runs on a throwaway auth
  // instance (lib/googleSignup.js); createOrg verifies Google's token and makes
  // the business on that login; only then does the app itself sign in.
  async function submitGoogle() {
    if (busy || createdEmail) return;
    errorMsg = null;
    let g;
    try {
      const { googlePopup } = await import('../lib/googleSignup.js');
      g = await googlePopup();
    } catch (err) {
      const c = String(err?.code || '');
      if (c.includes('popup-closed') || c.includes('cancelled-popup')) return;
      errorMsg = c.includes('popup-blocked')
        ? { text: 'Your browser blocked the Google window.', hint: 'Allow pop-ups for this page and tap Continue with Google again, or use an email and password below.' }
        : { text: 'Google sign-in didn’t finish.', hint: 'Try again, or use an email and password below.' };
      return;
    }
    busy = true;
    step = 4;
    try {
      const res = await fetch(fnUrl(PROVISION_ENDPOINT), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trade,
          businessName: bizName.trim(),
          ownerName: (ownerName.trim() || g.name || '').slice(0, 60),
          phone: '',
          timeZone: browserTimeZone(),
          idToken: g.idToken,
          source: signupSource()
        })
      });
      let body = null;
      try { body = await res.json(); } catch { /* non-JSON */ }
      if (!res.ok || !body?.ok) throw Object.assign(new Error('provision failed'), { status: res.status, code: body?.error || '' });
      createdEmail = g.email;
      rememberOwner(g.email);
      navigate('/dashboard');
      const { signInMainWithGoogle } = await import('../lib/googleSignup.js');
      await signInMainWithGoogle(g.credential);
      // Nothing after this line: the auth listener swaps the view.
    } catch (err) {
      busy = false;
      step = 3;
      errorMsg = (err?.code === 'email-taken' || err?.status === 409)
        ? { text: 'That Google account already has a CrewDocket business.', hint: 'Tap “Already have an account? Sign in” below and choose Continue with Google there.' }
        : provisionError(err, {});
    }
  }

  async function submitAccount(e) {
    e.preventDefault();
    if (busy) return;
    // THE WORKSPACE ALREADY EXISTS. Swapping the button was not enough on its
    // own: Enter inside a readonly field still submits the form it is in, so
    // the form had a second, invisible route to a request that can only come
    // back 409. The guard belongs on the action, not only on the control.
    if (createdEmail) return;
    if (!ownerName.trim()) {
      errorMsg = { text: 'Add your name — it signs your texts and heads the crew list.', field: 'owner-name' };
      return;
    }
    const em = normalizeSignupEmail(email);
    if (!isValidSignupEmail(em)) {
      errorMsg = { text: 'That email doesn’t look right.', field: 'email' };
      emailInputEl?.focus?.();
      return;
    }
    if (String(password || '').length < MIN_PW) {
      // The hint says WHY, because this is the one rule on the screen that
      // looks arbitrary and is not: this credential opens a book containing
      // every customer's address.
      errorMsg = {
        text: `Passwords are at least ${MIN_PW} characters.`,
        hint: 'This is the login that opens your whole customer list, so it gets a couple more characters than most.',
        field: 'password'
      };
      return;
    }
    // THE OTHER END OF THE SAME RULE, and the server's answer to it is advice
    // that cannot be followed. Over MAX_PW it refuses with `password`, which
    // this screen reads as `weak-password` and renders as "Try a LONGER one".
    // A password manager's 240-character passphrase is the one input that
    // reaches it, and telling that person to add characters is the worst
    // sentence the flow can produce: correct-looking, confident, impossible.
    if (String(password || '').length > MAX_PW) {
      errorMsg = {
        text: `That password is longer than ${MAX_PW} characters.`,
        hint: 'Nothing is wrong with it — it is past what the sign-in service will store. Trim it, or let your password manager make a shorter one.',
        field: 'password'
      };
      return;
    }
    errorMsg = null;
    busy = true;
    step = 4;
    // Did an EARLIER attempt on this exact address end without an answer — or
    // did one of them actually SUCCEED and only the sign-in fall over? Either
    // way a 409 below is our own workspace, not a stranger's. `createdEmail`
    // is the stronger of the two and the one the old code had no answer for.
    const maybeCreated = (!!unknownEmail && unknownEmail === em) ||
                         (!!createdEmail && createdEmail === em);
    // Flips the instant the server says the workspace is real. Everything
    // after that point is a DIFFERENT failure with a different true sentence —
    // see `signInAfterCreateError` in the module block.
    let created = false;
    // Aborts the request rather than letting S4 spin forever. Cleared in
    // `finally` so a fast success never leaves a timer holding the component.
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => { try { ctrl?.abort(); } catch { /* already done */ } },
                             PROVISION_TIMEOUT_MS);
    try {
      const res = await fetch(fnUrl(PROVISION_ENDPOINT), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl?.signal,
        body: JSON.stringify({
          trade,
          businessName: bizName.trim(),
          ownerName: ownerName.trim(),
          // Always empty from this screen — the mobile field was cut from S2,
          // see `submitName`. The key stays so the server contract keeps one
          // shape whether or not a later screen fills it.
          phone: '',
          // Where the business probably is: the server reads the province
          // (tax, tax name, clock) off this. Shown to the owner afterwards.
          timeZone: browserTimeZone(),
          email: em,
          password,
          source: signupSource()
        })
      });
      // The provisioning call is done; the clock it was on stops here. Left
      // running it would still be armed during `signIn` below, where aborting
      // is a no-op on an already-settled fetch but the intent would read as
      // though sign-in were on a 30-second budget too. `finally` clears it
      // again on every path — clearTimeout on a fired timer is harmless.
      clearTimeout(timer);
      let body = null;
      try { body = await res.json(); } catch { /* non-JSON error page */ }
      if (!res.ok || !body?.ok) {
        throw Object.assign(new Error('provision failed'), {
          status: res.status,
          code: body?.error || ''
        });
      }
      created = true;
      // THE WORKSPACE IS REAL FROM HERE. Both of the things that depend on that
      // fact are done now, before sign-in is even attempted, because sign-in is
      // exactly what might not happen.
      createdEmail = em;
      rememberOwner(em);
      // Move the URL BEFORE signing in. The pre-auth router keeps this screen
      // mounted once it has opened (see LoginScreen), so the hash can move
      // early without the sign-in card flashing underneath — and the moment
      // auth lands, the app renders the dashboard rather than a Not Found for
      // a path that only exists before you have an account.
      navigate('/dashboard');
      await signIn(em, password);
      // The confirmation email, sent now while the account is brand new; not
      // awaited — a hiccup here must never hold up the dashboard.
      sendVerifyEmail().catch(() => {});
      // Nothing after this line: the auth listener in App.svelte swaps the
      // whole view out from under this component.
      password = '';
    } catch (err) {
      busy = false;
      step = 3;
      // THE FORK. Before the 200 the workspace may or may not exist and the
      // message says which of those we actually know; after it, the account is
      // real and the only honest thing to say is "sign in with what you just
      // chose".
      const msg = created ? signInAfterCreateError(err) : provisionError(err, { maybeCreated });
      // Remember an unanswered attempt so the NEXT one can tell "a stranger
      // owns that address" from "that was you, thirty seconds ago".
      if (msg.certainty === 'unknown') unknownEmail = em;
      // Blame the box the sentence is actually about, and no other. A
      // post-create failure is about neither field — the credentials were
      // accepted; it is the sign-in round trip that fell over — so it marks
      // nothing invalid rather than reddening two correct answers.
      errorMsg = { ...msg, field: created ? null : errorFieldFor(err?.code) };
      await tick();
      // Once the workspace exists there is nothing to fix in the email box, and
      // parking the caret in it is an instruction to edit it. The way out is
      // the button that replaced Create workspace; put them on that instead.
      if (createdEmail) signInBtnEl?.focus?.();
      else emailInputEl?.focus?.();
    } finally {
      clearTimeout(timer);
    }
  }
</script>

<div class="su-shell auth-glow">
 <div class="su-stack">
  <div class="su-card">
    <header class="su-head">
      <div class="su-headline">
        {#if step > 1 && step < 4}
          <button type="button" class="su-back" onclick={back} disabled={busy} aria-label="Back">
            <Icon name="arrow-left" size={16} />
          </button>
        {/if}
        <span class="su-mark" aria-hidden="true"></span>
        <span class="su-eyebrow">{product}</span>
      </div>

      <!-- Progress: three page dots and a literal count — where you are, not a
           bar filling up. No ring, no percentage, no confetti: the design law
           is explicit that gamified pressure on an obligated user reads as
           insulting, and it retired progress rails outright. -->
      {#if step < 4}
        <div class="su-progress" role="group" aria-label="Step {step} of 3">
          <span class="su-dots" aria-hidden="true">{#each [1, 2, 3] as n (n)}<span class="su-dot" class:is-on={n === step} class:is-past={n < step}></span>{/each}</span>
          <span class="su-count">Step {step} of 3</span>
        </div>
      {/if}
    </header>

    {#if step === 1}
      <!-- ═══ S1 — What do you do? ═══════════════════════════════════════
           The single highest-value question in the flow. Its answer stamps a
           complete working configuration — a price book in the operator's own
           trade — not a theme. One tap, no fields, no Back needed because
           nothing has been created yet. -->
      <!-- tabindex="-1" is not a tab stop; it makes the heading a place focus
           can be PUT when the screen changes under a thumb. See focusStepTitle. -->
      <h1 class="su-title" bind:this={s1TitleEl} tabindex="-1">What do you do?</h1>
      <p class="su-sub">This sets up your price list. Do more than one? Pick the main one — the others' lists are one tap away later.</p>

      <div class="su-tiles">
        {#each tiles as t (t.key)}
          <button type="button" class="su-tile" onclick={() => pickTrade(t.key)}>
            {t.name}
          </button>
        {/each}
      </div>

      <button type="button" class="su-quiet" onclick={() => pickTrade(SOMETHING_ELSE)}>
        Something else
      </button>

      <!-- ═══ THE CROSSROAD — the one place the two doors could contradict ══
           ADJUDICATED HERE, and this is the whole of it: `Signup` mints a
           WORKSPACE, `Join` mints a MEMBER of one. They are not two routes to
           the same place and they never merge.

           The danger is one-directional, which is why the link is too. A crew
           member who reads the sign-in card's "No account yet? Start a
           workspace" is telling the truth — they have no account — and lands
           here, where every screen works perfectly and hands them their own
           empty book with none of their boss's jobs in it. Signup SUCCEEDS at
           the wrong thing, silently, and the mistake only surfaces on a
           payday. The reverse mistake cannot happen: an owner who wanders into
           Join has no code, and Join simply says so and goes nowhere.

           So the handoff sits on S1, before the first tap, and it uses the
           words the crew member was actually given ("your boss", "code") —
           the same vocabulary as `Join.svelte`, so the two screens read as one
           product rather than two teams' work.

           It renders ONLY while the join door is open. A link to a screen this
           build cannot reach is worse than no link, which is the same rule
           `LoginScreen` applies to the signup link itself. -->
      {#if CREW_INVITE_JOIN}
        <p class="su-crossroad">
          Joining a crew that already uses {product}?
          <button type="button" class="su-crossroad-link" onclick={() => navigate('/join')}>
            Use the code your boss gave you
          </button>
        </p>
      {/if}

    {:else if step === 2}
      <!-- ═══ S2 — Name it ═══════════════════════════════════════════════
           Everything the customer sees carries this name. ONE field is the
           whole ask. Every other identity field in Settings — legal name,
           tagline, e-transfer address, mobile, website, review URL, business
           number, tax label, city, region, coordinates — has either a working
           fallback or a named home in the first-run guide, so every one of
           them waits. -->
      <h1 class="su-title" bind:this={s2TitleEl} tabindex="-1">Name it</h1>
      <p class="su-sub">This is what your customers see on every quote and invoice.</p>

      <form onsubmit={submitName} class="su-form" novalidate>
        <div class="su-field">
          <label class="su-label" for="su-biz">Business name</label>
          <input
            bind:this={bizInputEl}
            id="su-biz"
            class="su-input"
            type="text"
            bind:value={bizName}
            oninput={clearError}
            autocomplete="organization"
            autocapitalize="words"
            enterkeyhint="go"
            placeholder={namePlaceholder}
            aria-invalid={errorMsg?.field === 'name' ? 'true' : undefined}
            aria-describedby={errorMsg ? 'su-error' : undefined}
            disabled={busy}
          />
        </div>

        {#if errorMsg}
          <div class="su-error" id="su-error" role="alert">
            <span class="dot"></span>
            <span class="su-error-text">
              {errorMsg.text}
              {#if errorMsg.hint}<span class="su-error-hint">{errorMsg.hint}</span>{/if}
            </span>
          </div>
        {/if}

        <button type="submit" class="su-submit" disabled={busy}>Continue</button>
      </form>

    {:else if step === 3}
      <!-- ═══ S3 — Account ═══════════════════════════════════════════════
           Save the thing they are about to make. Nothing before this point is
           lost — the trade and the name are held in memory and written by the
           server in one call. -->
      <h1 class="su-title" bind:this={s3TitleEl} tabindex="-1">Your account</h1>
      <!-- WAS: "So {bizName} is here tomorrow." — a sentence built by dropping
           whatever the operator typed into a slot that assumed a proper noun
           arriving somewhere. Sam signed up as "peter pan" and the screen said
           "So peter pan is here tomorrow", which reads as broken software at
           the exact moment a stranger is deciding whether to trust it with
           their customer list.
           A name the user typed is DATA, not grammar. It goes in a slot where
           any string reads correctly, or it does not go in at all. This says
           what the credential is for and nothing else. -->
      <p class="su-sub">This is how you sign in from now on.</p>

      {#if !createdEmail}
        <button type="button" class="su-google" onclick={submitGoogle} disabled={busy}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#047857" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
          Continue with Google
        </button>
        <p class="su-or"><span>or with an email</span></p>
      {/if}
      <form onsubmit={submitAccount} class="su-form" novalidate>
        <div class="su-field">
          <label class="su-label" for="su-owner">Your name</label>
          <input
            id="su-owner"
            name="name"
            class="su-input"
            type="text"
            bind:this={ownerInputEl}
            bind:value={ownerName}
            oninput={clearError}
            autocomplete="name"
            enterkeyhint="next"
            placeholder="First and last name"
            aria-invalid={errorMsg?.field === 'owner-name' ? 'true' : undefined}
            aria-describedby={errorMsg ? 'su-error' : undefined}
            disabled={busy}
            readonly={!!createdEmail}
          />
        </div>

        <div class="su-field">
          <label class="su-label" for="su-email">Email</label>
          <input
            bind:this={emailInputEl}
            id="su-email"
            name="email"
            class="su-input"
            type="email"
            bind:value={email}
            oninput={clearError}
            autocomplete="email"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            inputmode="email"
            enterkeyhint="next"
            placeholder="you@yourbusiness.ca"
            aria-invalid={errorMsg?.field === 'email' ? 'true' : undefined}
            aria-describedby={errorMsg ? 'su-error' : undefined}
            disabled={busy}
            readonly={!!createdEmail}
          />
        </div>

        <div class="su-field">
          <label class="su-label" for="su-pw">Password</label>
          <div class="su-pw">
            <input
              id="su-pw"
              name="new-password"
              class="su-input"
              type={showPw ? 'text' : 'password'}
              bind:value={password}
              oninput={clearError}
              autocomplete="new-password"
              autocapitalize="none"
              autocorrect="off"
              spellcheck="false"
              enterkeyhint="go"
              placeholder="At least {MIN_PW} characters"
              aria-invalid={errorMsg?.field === 'password' ? 'true' : undefined}
              aria-describedby={errorMsg ? 'su-error' : undefined}
              disabled={busy}
              readonly={!!createdEmail}
            />
            <button
              type="button"
              class="su-pw-toggle"
              onclick={() => { showPw = !showPw; }}
              aria-pressed={showPw}
              aria-label={showPw ? 'Hide password' : 'Show password'}
              disabled={busy}
            >
              <Icon name={showPw ? 'eye-off' : 'eye'} size={15} />
            </button>
          </div>
        </div>

        {#if errorMsg}
          <div class="su-error" id="su-error" role="alert">
            <span class="dot"></span>
            <span class="su-error-text">
              {errorMsg.text}
              {#if errorMsg.hint}<span class="su-error-hint">{errorMsg.hint}</span>{/if}
            </span>
          </div>
        {/if}

        <!-- ONCE THE WORKSPACE EXISTS, THE VERB CHANGES.
             The screen used to keep a live "Create workspace" button under the
             sentence "Your workspace was created — signing you in is what
             didn't go through." Pressing it could only ever return 409, and
             that 409's copy invited them to start again on a different
             address — thirty seconds after making the one they wanted.
             A button that cannot succeed is not a button. This one goes where
             the sentence above already points, and the address is already
             waiting in the sign-in box (see `rememberOwner`). -->
        {#if createdEmail}
          <button
            bind:this={signInBtnEl}
            type="button"
            class="su-submit"
            onclick={onexit}
          >Go to sign in</button>
        {:else}
          <button type="submit" class="su-submit" disabled={busy}>Create workspace</button>
        {/if}
      </form>

    {:else}
      <!-- ═══ S4 — The workspace builds itself ═══════════════════════════
           The payoff for three screens. Everything real happens on the server
           in one call; this is the two-to-four seconds it takes. No progress
           percentage — a fake one is a lie about work we cannot see. -->
      <h1 class="su-title">Setting up {bizName.trim()}…</h1>
      <p class="su-sub">Nothing goes out to anyone — this only sets up your side.</p>

      <!-- WHAT IS ACTUALLY BEING MADE, NAMED.
           The old screen said "This takes a few seconds" and then held that
           sentence for up to thirty of them, over a spinner and the word
           "Nearly". Two things were wrong with it and only one was the timing:
           the person had just handed over a password and had nothing to look at
           that said what they were getting for it.

           So the wait shows the three things the call creates. It is a LIST,
           NOT A PROGRESS BAR, and the difference is the whole point — no ticks,
           no highlight walking down it, no timer lighting each row. The server
           does all of this in one round trip and reports nothing from inside;
           a checklist that animated itself would be exactly the fake percentage
           this flow refuses, wearing a different shape.

           `.toLowerCase()` on the raw trade label printed "Your hvac price
           list". A blanket case transform is only safe over words and this list
           contains an acronym — `tradeInSentence` lowercases the first word
           only when it is not already one. -->
      <ul class="su-making">
        <li>Your sign-in, on <span class="su-making-em">{normalizeSignupEmail(email)}</span></li>
        <li><span class="su-making-em">{bizName.trim()}</span> — the name every quote and invoice goes out under</li>
        <li>A {tradeInSentence(chosenTrade)} price list, with every price yours to change</li>
      </ul>

      <!-- The only thing on this screen that changes with time, and it changes
           because ELAPSED TIME IS THE ONE FACT WE HAVE. See `waitLine`. -->
      <div class="su-building" role="status" aria-live="polite">
        <span class="su-spin" aria-hidden="true"></span>
        <span class="su-building-text">{waitLine}</span>
      </div>
    {/if}
  </div>

  {#if step < 4}
    <p class="su-foot">
      <button type="button" class="su-foot-link" onclick={onexit}>
        Already have an account? Sign in
      </button>
    </p>
    <!-- The covenant, on the first screen of the product. It is real, it is
         enforced throughout the codebase, and it is the largest trust moment
         in the funnel — so it is said before anything is asked. -->
    <p class="su-covenant">Nothing is sent to a customer until you press send.</p>
  {/if}
 </div>
</div>

<style>
  .su-shell {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    /* Safe-area insets on all four edges: this is a screen-edge surface and
       the card must never sit under a notch or a home indicator. */
    padding: calc(var(--s-5) + env(safe-area-inset-top))
             calc(var(--s-5) + env(safe-area-inset-right))
             calc(var(--s-5) + env(safe-area-inset-bottom))
             calc(var(--s-5) + env(safe-area-inset-left));
    background: var(--bg-0);
    /* Scroll, never clip. A short viewport (landscape phone, or a phone with
       the keyboard up and an error rail showing) must not hide the submit. */
    overflow-y: auto;
  }
  .su-stack {
    width: 100%;
    max-width: 420px;
    margin: auto;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .su-card {
    width: 100%;
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    padding: var(--s-6) var(--s-6) var(--s-6);
    box-shadow: 0 4px 14px rgba(15, 23, 42, 0.06), 0 32px 80px rgba(15, 23, 42, 0.11);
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
    .su-card { animation: none; }
  }

  .su-head { display: flex; flex-direction: column; gap: var(--s-3); margin-bottom: var(--s-5); }
  .su-headline { display: flex; align-items: center; gap: var(--s-2); min-height: 44px; }
  /* Sentence case, not caps. The house eyebrow (`app.css` .eyebrow) is
     explicitly `text-transform: none` since the chroma diet; this one was
     still shipping 0.16em uppercase, which is the one typographic tell the
     design law names outright. Same tokens as the house rule so it cannot
     drift from it again. */
  .su-eyebrow {
    font-family: var(--font-display);
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ink-1);
  }
  /* The CrewDocket mark on its dark tile — the app icon's drawing, as on the
     sign-in card and the sidebar. */
  .su-mark {
    width: 22px;
    height: 22px;
    flex-shrink: 0;
    border-radius: 6px;
    background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0.5 0.65 32 32' fill='none' stroke-width='4' stroke-linecap='round'%3E%3Cpath d='M6 16v10M14 16h12M14 26h12' stroke='%23F4F4F6'/%3E%3Cpath d='M14 6h12' stroke='%233B82F6'/%3E%3C/svg%3E") center / 16px 16px no-repeat, linear-gradient(180deg, #F1F5F9, #EEF2F6);
    box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.108);
  }
  .su-back {
    appearance: none;
    background: none;
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    color: var(--ink-3);
    /* 44px target, not a 16px glyph with a prayer. */
    width: 44px;
    height: 44px;
    margin-left: -12px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .su-back:hover:not(:disabled) { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  .su-back:disabled { opacity: 0.4; cursor: not-allowed; }
  .su-back:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .su-progress { display: flex; align-items: center; gap: var(--s-3); }
  /* Page dots — the phone's own way of saying "this is page 2 of 3". The
     current page is ink, pages behind you a step quieter, pages ahead a
     hairline. Position, not tone: no colour is spent here. */
  .su-dots { display: inline-flex; align-items: center; gap: 6px; }
  .su-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--line-2); transition: background var(--d-fast) var(--ease-out); }
  .su-dot.is-past { background: var(--ink-3); }
  .su-dot.is-on { background: var(--ink-0); }
  @media (prefers-reduced-motion: reduce) {
    .su-dot { transition: none; }
  }
  .su-count {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .su-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    margin: 0 0 6px;
    /* S4's title carries whatever the operator typed ("Setting up ____…").
       The card is `overflow: hidden`, so an unbroken 60-character name was
       silently CLIPPED at the card edge rather than wrapping — their own
       business name, cut in half, on the screen where they are deciding
       whether this software is any good. */
    overflow-wrap: anywhere;
  }
  /* The heading is a focus TARGET on a step change, never a tab stop (see
     focusStepTitle). A ring on a programmatic focus reads as an error to a
     sighted user who did not press Tab; the announcement is the whole payload
     and it happens either way. Keyboard users still get every real control's
     ring, because none of them is this. */
  .su-title[tabindex]:focus { outline: none; }
  .su-title[tabindex]:focus-visible { outline: none; }
  .su-sub {
    color: var(--ink-3);
    margin: 0 0 var(--s-5);
    font-size: var(--t-sm);
    line-height: 1.5;
  }

  /* ── S1 tiles ───────────────────────────────────────────────────────────
     Two columns on a phone, two on desktop. Recognition, not reading: one
     label, no icon, no description, no chevron. */
  .su-tiles {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--s-2);
  }
  .su-tile {
    appearance: none;
    display: flex;
    align-items: center;
    /* Comfortably past the 44px floor — this is the one tap that matters. */
    min-height: 60px;
    padding: 12px 14px;
    background: var(--bg-3);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    line-height: 1.35;
    text-align: left;
    cursor: pointer;
    transition: border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out),
                background var(--d-fast) var(--ease-out);
  }
  .su-tile:hover { border-color: var(--accent-edge); color: var(--ink-0); }
  /* THE PRESS THAT ERASED THE TILE. This was `background: var(--bg-2)` — and
     `--panel-2-fill`, the card these tiles sit on, IS `--bg-2`. So the one tap
     that matters in the whole flow made the tile you were pressing take the
     exact fill of the surface behind it: the tile vanished under your thumb at
     the moment of feedback. A press must move UP the ladder or carry the
     accent, never down onto its own container. `--accent-fill` is the house
     cobalt wash (12%), the same one focused inputs ring with. */
  .su-tile:active {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    color: var(--ink-0);
  }
  .su-tile:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  /* Nine tiles in two columns leaves one on its own. Let it take the row
     rather than sit beside a hole. */
  .su-tile:last-child:nth-child(odd) { grid-column: 1 / -1; }

  /* The ninth option is a link, not a tile — it is the skip, not a peer. */
  .su-quiet {
    appearance: none;
    background: none;
    border: none;
    padding: 0;
    margin: var(--s-4) 0 0;
    min-height: 44px;
    width: 100%;
    text-align: left;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .su-quiet:hover { color: var(--ink-1); }
  .su-quiet:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 3px; }

  /* ── The crossroad ──────────────────────────────────────────────────────
     A DIFFERENT QUESTION, not a tenth trade — so it sits below a hairline and
     one step further down the ink ladder than "Something else". If it read as
     a peer of the tiles it would pull taps away from the choice this screen
     exists to collect; if it were any quieter it would not be found by the
     person it is for. The hairline is what carries that distinction, not
     weight or colour. */
  .su-crossroad {
    margin: var(--s-4) 0 0;
    padding-top: var(--s-4);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs);
    line-height: 1.55;
    color: var(--ink-4);
  }
  .su-crossroad-link {
    appearance: none;
    background: none;
    border: none;
    /* Inline with the sentence, but the padding buys a target the law's size
       without a button-shaped box interrupting the line. */
    padding: 10px 0;
    margin: 0;
    font: inherit;
    font-weight: 600;
    color: var(--ink-2);
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-color: var(--line-2);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out),
                text-decoration-color var(--d-fast) var(--ease-out);
  }
  .su-crossroad-link:hover { color: var(--ink-0); text-decoration-color: var(--accent-edge); }
  .su-crossroad-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 3px; }

  /* ── Forms ─────────────────────────────────────────────────────────────── */
  .su-form { display: flex; flex-direction: column; gap: var(--s-3); }
  .su-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  /* `.su-label-row`, `.su-optional` and `.su-note` went with the mobile field
     — they styled its "optional" tag and its helper line and nothing else, so
     they were dead selectors the moment S2 became one field. */
  .su-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
  }
  .su-input {
    width: 100%;
    background: var(--bg-3);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    padding: 12px 14px;
    color: var(--ink-0);
    font: inherit;
    font-size: 16px;            /* the iOS zoom floor — a platform constant, not a rung */
    outline: none;
    transition: border-color var(--d-fast) var(--ease-out);
    min-height: 44px;    /* iOS HIG tap target */
  }
  .su-input::placeholder { color: var(--ink-3); }
  .su-input:hover:not(:disabled) { border-color: var(--line-2); }
  .su-input:focus { border-color: var(--accent-edge); }
  .su-input:disabled { opacity: 0.55; cursor: not-allowed; }
  /* READONLY, NOT DISABLED, once the workspace is real.
     Both boxes are settled at that point and neither may be edited — but the
     sentence on screen asks the person to go and sign in with THESE, so they
     have to be able to read them, select them, and copy them. `disabled` costs
     all three: 0.55 opacity puts the one address they need under AA, and a
     disabled field is neither selectable nor focusable at all. Readonly keeps
     the ink and the selection and still refuses the keystroke.

     NO FILL CHANGE, deliberately. The obvious move — drop the field to the
     step below — is the one the design law forbids: this card is
     `--panel-2-fill`, which IS `--bg-2`, so a "quieter" readonly field would
     take the exact fill of the surface behind it and dissolve into the card.
     Same mistake `.su-tile:active` above is a monument to. What says "settled"
     is the button under it no longer offering to create anything.

     `:not(:disabled)` because `:read-only` ALSO matches a disabled input —
     the selector means "not user-editable", not "has the readonly attribute" —
     and without it this rule would sit after `.su-input:disabled` at equal
     specificity and quietly take the not-allowed cursor off every busy field
     on the screen. */
  .su-input:read-only:not(:disabled) { cursor: default; }
  .su-input[aria-invalid="true"] { border-color: rgba(221,122,110,0.45); }

  .su-pw { position: relative; display: flex; align-items: stretch; }
  .su-pw .su-input { padding-right: 48px; }
  .su-pw-toggle {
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
  .su-pw-toggle:hover:not(:disabled) { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  .su-pw-toggle:disabled { opacity: 0.4; cursor: not-allowed; }
  /* Invisible hit rail — a 44px target without a 44px box crowding the input. */
  .su-pw-toggle::after { content: ''; position: absolute; inset: -4px; }

  /* Error rail — flat wash, muted tokens, tone carried by the dot only. */
  .su-error {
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
  .su-error-text { min-width: 0; }
  .su-error-hint { display: block; margin-top: 3px; color: var(--ink-3); font-size: var(--t-xs); }

  .su-google {
    display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%;
    min-height: 48px; border-radius: var(--r-md, 12px); border: 1px solid var(--line-2);
    background: var(--bg-0); color: var(--ink-0); font: inherit; font-weight: 600; cursor: pointer;
  }
  .su-google:hover:not(:disabled) { background: var(--bg-1, var(--bg-0)); border-color: var(--ink-3); }
  .su-google:disabled { opacity: .6; cursor: progress; }
  .su-google:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .su-or { display: flex; align-items: center; gap: 10px; margin: 14px 0 4px; color: var(--ink-3); font-size: var(--t-xs); }
  .su-or::before, .su-or::after { content: ''; flex: 1; height: 1px; background: var(--line); }
  .su-submit {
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
    min-height: 48px;
  }
  .su-submit:hover:not(:disabled)  { background: var(--accent-solid-hover); }
  .su-submit:active:not(:disabled) { background: var(--accent-solid-press); }
  .su-submit:disabled { opacity: 0.6; cursor: progress; }

  /* ── S4 ──────────────────────────────────────────────────────────────────
     WHAT IS BEING MADE. Copy, not a widget: no card, no tint, no border box.
     A bordered panel here would out-weigh the three sentences it contains and
     turn the payoff into chrome. One hairline above it separates it from the
     title, which is the same device the crossroad on S1 uses. */
  .su-making {
    list-style: none;
    margin: 0;
    padding: var(--s-4) 0 0;
    border-top: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 9px;
    min-width: 0;
  }
  .su-making li {
    position: relative;
    padding-left: 16px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    line-height: 1.5;
    /* A pasted business name or a long address must wrap, not push the card
       wider than the viewport. */
    overflow-wrap: anywhere;
    min-width: 0;
  }
  /* A DOT, NEVER A TICK. A tick claims the line is done, and nothing here
     knows that — the whole list is one round trip we cannot see inside. It is
     ink, not accent: the one cobalt on this screen is the spinner's arc. */
  .su-making li::before {
    content: '';
    position: absolute;
    left: 0;
    top: 7px;
    width: 5px; height: 5px;
    border-radius: 50%;
    background: var(--line-3);
  }
  /* The two things that are THEIRS, one step up the ink ladder. Their address
     and their business name are the proof the screen got it right. */
  .su-making-em { color: var(--ink-1); }

  .su-building {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: var(--s-4) 0 var(--s-2);
    font-size: var(--t-sm);
    color: var(--ink-2);
  }
  /* The line grows from two words to a sentence as the wait runs on, so it
     wraps under itself rather than shoving the spinner off the row. */
  .su-building-text { min-width: 0; line-height: 1.5; }
  .su-spin {
    width: 14px; height: 14px;
    border: 2px solid var(--line-2);
    border-top-color: var(--cwc-cobalt);
    border-radius: 50%;
    animation: spin 700ms linear infinite;
    flex: none;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .su-spin { animation-duration: 2s; }
  }

  /* ── Under the card ────────────────────────────────────────────────────── */
  .su-foot { margin: var(--s-5) 0 0; text-align: center; }
  .su-foot-link {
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
  .su-foot-link:hover { color: var(--ink-1); }
  .su-foot-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }
  .su-covenant {
    margin: 2px 0 0;
    text-align: center;
    font-size: var(--t-xs);
    color: var(--ink-4);
    line-height: 1.5;
  }

  /* ── Phones ──────────────────────────────────────────────────────────────
     720, which is the law's breakpoint. This block was at 480 and the tile
     grid had a third stop at 359 — three breakpoints on one screen, none of
     them the two this codebase uses everywhere else. The grid needs no stop of
     its own: `minmax(0, 1fr)` columns cannot overflow their track, so two
     columns hold down to 320px with a label wrapping to a second line, which
     the 60px min-height already has room for. */
  @media (max-width: 720px) {
    .su-card { padding: var(--s-5); }
    .su-pw-toggle { width: 40px; height: 40px; }
    /* Every step starts at the same place on a phone. Centred, the short
       steps (name, account) floated mid-screen while the long one (trade)
       sat at the top, so the header hopped on every Continue — and a
       centred form is the one the keyboard covers. */
    .su-shell { align-items: flex-start; }
    .su-stack { margin: 0 auto; }
  }

  /* ── Touch ───────────────────────────────────────────────────────────────
     WIDTH IS THE WRONG QUESTION FOR HOVER. A tapped element keeps :hover until
     something else is tapped, so every hover rule above is a state that STICKS
     on a phone — the tile you chose on S1 stays lit behind the next screen, and
     a phone held sideways (721-960px, which no width query here covers) gets it
     too. Neutralised at the pointer, which is the thing actually being asked
     about. Focus-visible is untouched: a Bluetooth keyboard on a tablet is
     exactly the case that needs it. */
  @media (hover: none), (any-pointer: coarse) {
    .su-tile:hover { border-color: var(--line); color: var(--ink-1); }
    .su-quiet:hover { color: var(--ink-3); }
    .su-crossroad-link:hover { color: var(--ink-2); text-decoration-color: var(--line-2); }
    .su-back:hover:not(:disabled) { color: var(--ink-3); background: none; }
    .su-pw-toggle:hover:not(:disabled) { color: var(--ink-3); background: transparent; }
    .su-input:hover:not(:disabled) { border-color: var(--line); }
    .su-submit:hover:not(:disabled) { background: var(--accent-solid); }
    .su-foot-link:hover { color: var(--ink-3); }
  }

  /* ── v2 onboarding ── */
  .su-shell { background: var(--v2-canvas); }
  .su-card { padding: clamp(24px, 4vw, 40px); border: 1px solid var(--v2-line); border-radius: 24px; background: var(--v2-bg); box-shadow: var(--v2-sh2); }
  .su-mark { width: 30px; height: 30px; border-radius: 0; background: url('/crewdocket-mark.svg') center / contain no-repeat; -webkit-mask: none; mask: none; }
  .su-eyebrow { font-size: 15px; font-weight: 650; letter-spacing: -.02em; text-transform: none; color: var(--v2-ink); }
  .su-back { width: 36px; height: 36px; border-radius: 10px; border: 1px solid var(--v2-line); background: var(--v2-bg); color: var(--v2-ink); }
  .su-dots { gap: 6px; }
  .su-dot { width: 28px; height: 4px; border-radius: 99px; background: var(--v2-line); }
  .su-dot.is-past { background: var(--v2-brand-soft-2, var(--v2-brand)); opacity: .55; }
  .su-dot.is-on { background: var(--v2-brand); opacity: 1; }
  .su-count { font-size: 12.5px; font-weight: 500; color: var(--v2-mute); letter-spacing: 0; text-transform: none; }
  .su-title { font-size: clamp(28px, 4vw, 36px); font-weight: 700; letter-spacing: -.04em; line-height: 1.05; color: var(--v2-ink); }
  .su-sub { font-size: 15px; line-height: 1.55; color: var(--v2-mute); }
  .su-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
  .su-tile { min-height: 64px; padding: 14px 16px; border: 1px solid var(--v2-line); border-radius: 14px; background: var(--v2-bg); color: var(--v2-ink); font-size: 14.5px; font-weight: 600; text-align: left; box-shadow: var(--v2-sh1); transition: border-color .15s ease, box-shadow .15s ease, transform .15s ease; }
  .su-tile:hover { border-color: var(--v2-brand); box-shadow: 0 0 0 3px var(--v2-brand-soft); }
  .su-tile:active { transform: scale(.98); }
  .su-tile:focus-visible { outline: 2px solid var(--v2-brand); outline-offset: 2px; }
  .su-quiet, .su-crossroad-link { color: var(--v2-brand); font-weight: 600; }
  .su-label { font-size: 13px; font-weight: 600; color: var(--v2-ink); }
  .su-input { min-height: 48px; padding: 0 14px; border: 1px solid var(--v2-line); border-radius: 12px; background: var(--v2-bg); font-size: 16px; color: var(--v2-ink); box-shadow: none; }
  .su-input:focus { border-color: var(--v2-brand); box-shadow: 0 0 0 3px var(--v2-brand-soft); outline: none; }
  .su-submit { min-height: 50px; border: 0; border-radius: 14px; background: var(--v2-brand); color: var(--v2-bg); font-size: 15px; font-weight: 650; box-shadow: var(--v2-sh2); }
  .su-submit:hover:not(:disabled) { background: var(--v2-brand-ink); }
  .su-google { min-height: 50px; border: 1px solid var(--v2-line); border-radius: 14px; background: var(--v2-bg); color: var(--v2-ink); font-weight: 600; box-shadow: var(--v2-sh1); }
  .su-or { color: var(--v2-mute); font-size: 13px; }
  .su-error { border-radius: 12px; background: var(--v2-warn-soft, var(--v2-soft)); }
</style>
