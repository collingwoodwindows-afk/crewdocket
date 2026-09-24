/**
 * THE CONTROL PLANE — the access guard.
 *
 * ── READ THIS BEFORE YOU TRUST IT ─────────────────────────────────────────
 * THIS FILE IS NOT THE SECURITY BOUNDARY AND MUST NEVER BE TREATED AS ONE.
 *
 * docs/control-plane.md §1.1 rules that the console lives in its own Firebase
 * project (`crewdocket-control`) whose auth pool contains platform operators
 * and nobody else. That boundary holds STRUCTURALLY: a tenant's ID token is
 * issued by a different project, so its `iss`/`aud` are unverifiable there —
 * not "denied by a claim check", but incapable of being checked at all.
 *
 * What this file is, is the second half of §1.1's own recommendation: the
 * `platform` claim from docs/crewdocket-readiness.md §5.1 shipping "as
 * defence in depth INSIDE a boundary that already holds, not as the boundary
 * itself." It decides what this browser paints. It decides nothing about what
 * any server will hand over. Every screen behind it reads a registry whose
 * rules do the same check again, server-side, on every request.
 *
 * ── THE FAILURE MODE IS A 404, NOT A 403 ──────────────────────────────────
 * A "forbidden" page confirms the route exists, which tells a curious crew
 * member with devtools that there IS an operator console and that its address
 * is the one they just guessed. Denial here renders the same not-found page a
 * typo renders, says nothing about permissions, and never names the console.
 * `opsAccess.state === 'denied'` covers signed-out, wrong-claim, and
 * no-Firebase alike for exactly that reason: the console cannot distinguish
 * between them on screen without leaking which one it was.
 *
 * ── THE TENANT-BINDING ASSERTION ──────────────────────────────────────────
 * readiness §5.1: rules "read `request.auth.token.platform` and additionally
 * assert the account has NO tenant binding, so a compromised tenant token can
 * never accumulate it." This mirrors that assertion client-side — an account
 * carrying a tenant `role` claim is refused even if it somehow also carries
 * `platform`. That means TODAY, in this repo, nobody passes: every account in
 * the CWC project is a tenant account. That is the correct behaviour and not
 * a bug to work around. The console becomes reachable when it is deployed
 * against a pool that has platform accounts in it, which is the same day the
 * real boundary exists.
 */

import { getApps, initializeApp } from 'firebase/app';
import { getAuth, onIdTokenChanged } from 'firebase/auth';
import { getFirestore, collection, onSnapshot } from 'firebase/firestore';
import { startRegistryFeed, stopRegistryFeed } from './registry.svelte.js';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * THE CONSOLE'S OWN FIREBASE APP — why the connection lives in the guard
 * ═══════════════════════════════════════════════════════════════════════════
 * Because the boundary IS the auth pool. §1.1 puts the console in its own
 * Firebase project whose pool contains platform operators and nobody else,
 * and a tenant's ID token is not "denied" there — it is UNVERIFIABLE, issued
 * by a different project, `iss` and `aud` belonging to somewhere else. The
 * file that decides whether this browser paints is therefore the file that
 * must own which project it is talking to. Splitting those two across modules
 * is how a console ends up authenticating against one project and reading
 * from another.
 *
 * ── CONFIG IS BUILD-TIME, AND ABSENT BY DEFAULT ───────────────────────────
 * Read from `import.meta.env.VITE_OPS_*`, which Vite substitutes as literals
 * at build time. Unset — which is every build that exists today — leaves
 * `getApps()` empty and the guard denies exactly as it always has, rendering
 * the same not-found page a typo renders. There is no fallback to the
 * product's config and there must never be one: the console pointing at a
 * tenant's project is the failure §1.2 was written to prevent, arriving
 * through a convenience default instead of through a route.
 *
 *   VITE_OPS_API_KEY, VITE_OPS_AUTH_DOMAIN, VITE_OPS_PROJECT_ID,
 *   VITE_OPS_APP_ID  (VITE_OPS_STORAGE_BUCKET is not read — the console has
 *                     no business holding a storage handle)
 *
 * ── THE FEED IS ATTACHED HERE, ON GRANT, AND ONLY ON GRANT ────────────────
 * A Firestore listener opened before the guard has decided is an unauthorised
 * browser making a read attempt. The rules would refuse it; the correct
 * posture is not to ask. So the registry feed starts on the transition to
 * `granted` and is torn down on `denied` — including the `denied` that arrives
 * mid-session when a platform claim is revoked, which is the case that matters,
 * because that is a listener that would otherwise stay open on a live snapshot
 * of every business on the fleet.
 */
const OPS_APP_NAME = 'crewdocket-control';

function opsFirebaseConfig() {
  const e = import.meta.env || {};
  const cfg = {
    apiKey: e.VITE_OPS_API_KEY || '',
    authDomain: e.VITE_OPS_AUTH_DOMAIN || '',
    projectId: e.VITE_OPS_PROJECT_ID || '',
    appId: e.VITE_OPS_APP_ID || ''
  };
  // All four or none. A partial config produces an app that initialises and
  // then fails on first use with a message nobody reads, which is strictly
  // worse than the honest 404 an absent config produces.
  return Object.values(cfg).every(Boolean) ? cfg : null;
}

/**
 * The console's app, or null. Idempotent, and it never touches an app it did
 * not create: if something already initialised a default app in this document
 * — which in a correct deployment never happens, because nothing else runs on
 * this origin — the named app keeps the two apart rather than adopting one
 * whose project is unknown.
 */
function opsApp() {
  const existing = getApps().find((a) => a.name === OPS_APP_NAME);
  if (existing) return existing;
  const cfg = opsFirebaseConfig();
  if (!cfg) return null;
  try {
    return initializeApp(cfg, OPS_APP_NAME);
  } catch {
    return null;
  }
}

/** Claims that may open the console. `support` is on paper until Sam answers
 *  open question 5 (is there ever a second operator); it is listed here so
 *  the day it exists the guard does not have to be re-reasoned. */
const PLATFORM_CLAIMS = ['operator', 'support'];

export const opsAccess = $state({
  /** 'checking' | 'granted' | 'denied' — and 'denied' is deliberately one
   *  state covering several causes. See the header. */
  state: 'checking',
  /** { uid, email, platform } once granted; null otherwise. Nothing about a
   *  denied identity is retained — there is no reason for this module to hold
   *  the email address of someone it just refused. */
  operator: null
});

let started = false;

/**
 * Idempotent. Called from OpsRoot's mount; safe to call again on remount.
 * Returns a teardown so a route swap does not leave a token listener alive.
 */
export function startOpsGuard() {
  if (started) return () => {};
  started = true;

  // No Firebase app at all (a build that never initialised one, or a unit
  // render). Denied, and denied QUIETLY — a console error naming the ops
  // console is itself a small disclosure in a shared browser.
  //
  // `started` is released before returning, and that is not tidiness. This
  // branch is reached when the guard mounts BEFORE `initializeApp` has run —
  // an ordering race, not a permanent state. Leaving the latch set would make
  // the very first mount poison every later one: the idempotence check at the
  // top would return this same no-op teardown forever, `onIdTokenChanged`
  // would never be attached, and a real platform operator would be held at
  // 'denied' for the life of the tab with no way to retry. Failing closed is
  // right; failing closed PERMANENTLY on a transient condition is not.
  //
  // `opsApp()` is what makes this branch reachable at all now: it returns null
  // when `VITE_OPS_*` is unset, which is every build today, so the console
  // still denies every visitor including Sam. That remains the correct
  // behaviour and not a bug to work around — it becomes reachable the day it
  // is built against a project that has platform accounts in it, which is the
  // same day the real boundary exists.
  const app = opsApp();
  if (!app) {
    started = false;
    opsAccess.state = 'denied';
    opsAccess.operator = null;
    stopRegistryFeed();
    return () => {};
  }

  let stop = () => {};
  try {
    const auth = getAuth(app);
    stop = onIdTokenChanged(auth, async (user) => {
      if (!user) {
        opsAccess.state = 'denied';
        opsAccess.operator = null;
        // A sign-out must close the snapshot. Left open, the tab keeps a live
        // subscription to the whole fleet after the operator has walked away
        // from it.
        stopRegistryFeed();
        return;
      }
      try {
        // `false` — do not force a refresh. A revoked platform claim lands
        // within the hour on the token's own refresh, and every server-side
        // check is re-run per request anyway; forcing a network round-trip
        // here would make the console's first paint depend on connectivity
        // for a decision that is not the real one.
        const res = await user.getIdTokenResult(false);
        const claims = res?.claims || {};
        const platform = claims.platform;
        const hasTenantBinding = Boolean(claims.role);
        if (PLATFORM_CLAIMS.includes(platform) && !hasTenantBinding) {
          opsAccess.state = 'granted';
          opsAccess.operator = {
            uid: user.uid,
            email: user.email || '',
            platform
          };
          // THE DATA, ATTACHED ONLY NOW. `startRegistryFeed` is idempotent, so
          // an hourly token refresh replaces the listener rather than stacking
          // a second one on the same collection.
          //
          // The SDK handles are passed IN rather than imported by
          // registry.svelte.js, so the module that owns the fleet's shape
          // holds no connection and can be driven by a test — and so the
          // question "what does this console connect to" has exactly one
          // answer, in this file.
          startRegistryFeed(getFirestore(app), { collection, onSnapshot });
        } else {
          opsAccess.state = 'denied';
          opsAccess.operator = null;
          // A REVOKED CLAIM MID-SESSION IS THE CASE THAT MATTERS. Without
          // this, an account that loses `platform` keeps a live snapshot of
          // every business on the fleet open until the tab is closed.
          stopRegistryFeed();
        }
      } catch {
        opsAccess.state = 'denied';
        opsAccess.operator = null;
        stopRegistryFeed();
      }
    });
  } catch {
    // Same reasoning as the no-app branch: `getAuth()` throwing is a
    // condition of THIS moment, not of the session. Release the latch so a
    // remount can try again.
    started = false;
    opsAccess.state = 'denied';
    opsAccess.operator = null;
    stopRegistryFeed();
  }

  return () => {
    try { stop(); } catch { /* listener already gone */ }
    // The teardown closes the DATA too. A route swap that left a fleet-wide
    // snapshot open would be a listener with no screen behind it, billing
    // reads and holding every tenant's row in memory for nobody.
    stopRegistryFeed();
    started = false;
  };
}

/**
 * PREVIEW MODE — a design harness, and it cannot exist in production.
 *
 * The guard above means nobody in this repo can open the console, which would
 * make it unreviewable. So: `?preview=1` renders the screens against the
 * fixture in fixture.js, under a permanent banner that says the data is not
 * real, and ONLY when `import.meta.env.DEV` is true. Vite compiles that to a
 * literal `false` in every production build, so this function can never
 * return true in a deployed app. There is no flag, cookie, claim or URL that
 * turns it on.
 *
 * ── WHAT THIS FUNCTION DOES *NOT* DO, CORRECTED 2026-08-03 ────────────────
 * This comment used to also claim that "the fixture module it pulls is dead
 * code the bundler removes." THAT WAS FALSE, and it stayed false for as long
 * as it did because the console had never once been built — the first real
 * build emitted `assets/fixture-*.js` alongside the app. Rollup code-splits a
 * dynamic import eagerly and only drops the chunk when it can prove the call
 * site is unreachable, which it cannot do through a call into this module.
 *
 * The removal now comes from the CALL SITE: `OpsRoot.svelte` guards the
 * import with `import.meta.env.DEV &&` directly, which substitutes to a
 * literal `false &&` and takes the branch and the chunk with it. This
 * function is the second half of that check and not the whole of it. Do not
 * "simplify" the call site back to a single condition; the build output is
 * the proof, and it is one grep:
 *
 *     npm --prefix v2 exec -- vite build src/routes/ops
 *     grep -rl previewTenants control-dist/        # must print nothing
 */
export function previewRequested(query) {
  if (!import.meta.env.DEV) return false;
  return query?.preview === '1' || query?.preview === 'true';
}
