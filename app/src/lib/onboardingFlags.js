/**
 * onboardingFlags.js — ONE SWITCH ON, ONE SWITCH OFF, AND WHICH BUILD IS WHICH.
 * ============================================================================
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `v2/src/routes/Signup.svelte` and `v2/src/routes/Join.svelte` are built, and
 * this file is the only thing standing between "built" and "live". Both flags
 * default to FALSE and both are read from `import.meta.env` at build time.
 *
 * THE STATE OF THEM, per build, as of this writing:
 *
 *   SIGNUP   ON in the CrewDocket build, OFF in Sam's.
 *            `v2/.env.crewdocket` sets VITE_SELF_SERVE_SIGNUP=1; `v2/.env`
 *            sets it to 0. Vite layers `.env.<mode>` on top of `.env`, so the
 *            crewdocket build gets 1 and every other build gets 0 — including
 *            `npm --prefix v2 run build`, which is what ships to Sam's crew.
 *            THE HOUSE BUILD MUST NEVER GET 1. There is one database behind it
 *            and it holds a live company's whole book. `front-door.test.mjs`
 *            reads the env FILES on every run and fails if that inverts.
 *
 *   JOIN     OFF everywhere. `redeemInvite` does not exist in `functions/`.
 *
 * This paragraph used to say both were off in every build and that the flags
 * were set nowhere. That was true and is no longer; do not restore it from
 * memory. Check `v2/.env*` — the files are the authority, not this comment.
 *
 * MEASURED, because the sentence that used to be here was wrong. It claimed
 * "Vite eliminates the doors from the shipped bundle's reachable graph". It
 * does not. `preAuthDoor()` is a RUNTIME call, so rollup cannot prove the
 * `import('../routes/Signup.svelte')` branch is dead, and `Signup-<hash>.js`
 * and `Join-<hash>.js` are both emitted into `public/assets/` and served.
 * What is true — and what actually matters — is that nothing in the app ever
 * FETCHES them: the path is not a route, no link renders, and the dynamic
 * import sits behind a constant that is false. The cost of the mistake is two
 * unused chunks nobody downloads, not an open door. Do not "fix" it by
 * deleting this note; verify with `ls public/assets | grep -i signup`.
 *
 * ── WHY SIGNUP CANNOT BE ON ────────────────────────────────────────────────
 *
 * There is one database. `v2/src/lib/firestore.js` reads `doc(db,'cwc','data')`
 * — ONE document, holding one company's whole book.
 *
 * ⚠ THIS PARAGRAPH USED TO SAY the rules "grant read/create/update on
 * /cwc/{doc} to any signed-in account". THAT IS NO LONGER TRUE and the
 * correction matters more than the original claim did. `firestore.rules`
 * now defines `isStaff()` as `role() in ['admin','owner','sales','cleaner']`
 * — a CUSTOM CLAIM, not a session. A signed-in account with no role claim is
 * refused.
 *
 * Do not read that as the gate having opened. It moved the lock; it did not
 * scope the data. The path is still `/cwc/{doc}` with no workspace segment in
 * it, so the role claim answers "may this person act as staff" and nothing
 * answers "staff of WHICH business". The moment a provisioning endpoint stamps
 * a new operator `owner` — which is exactly what it must do for them to use
 * the product at all — that claim is read against Sam's document, because
 * Sam's document is the only one there is.
 *
 * So condition 2 below is PARTLY met and must not be ticked. What closes it is
 * a workspace segment in the path and an `isStaff()` scoped to it, or a
 * separate Firebase project per tenant (condition 1). Anyone who checks the
 * rules file, sees a role gate where this file once promised none, and flips
 * the flag on that basis will hand a stranger owner rights over the book that
 * pays six people.
 *
 * That is not a bug in the signup screen. It is the tenancy gate, and no amount
 * of care in `Signup.svelte` can close it.
 *
 * **VITE_SELF_SERVE_SIGNUP may not be set to '1' until ALL of these are true:**
 *
 *   1. Tenancy stages 1–3 of `docs/multi-tenant.md` have landed, OR the build
 *      is pointed at a project-per-tenant Firebase project that contains no
 *      other operator's data (`VITE_FB_PROJECT_ID` in `env.js`).
 *      → MET on the CrewDocket build, by the OR. `.env.crewdocket` points
 *        VITE_FB_PROJECT_ID at `crewdocket`, a separate Firebase project whose
 *        Firestore holds no other operator's data. NOT MET, and not meetable,
 *        on Sam's build — which is the whole reason the flag is per-build
 *        rather than per-repo.
 *   2. `isStaff()` is scoped to a WORKSPACE THE CALLER BELONGS TO — not merely
 *      to a role claim, which is where it stands today. See the correction
 *      above: a role gate on an unscoped path is a lock on a door with one
 *      room behind it.
 *      → MOOT on the CrewDocket build, and only there. An unscoped path is
 *        harmless when there is exactly one workspace behind it and it belongs
 *        to whoever just signed up. This condition comes BACK the moment that
 *        project holds a second operator, which is the same moment tenancy
 *        stages 1-3 have to have landed. It is not ticked; it is deferred by
 *        the same OR that satisfies condition 1, and it expires.
 *   3. A server endpoint named by `PROVISION_ENDPOINT` in `Signup.svelte`
 *      (`createTenant`) exists, is deployed, and is the ONLY way an account
 *      gets minted. `provisionUser` is not it and must not be made into it —
 *      that endpoint requires an admin bearer token or the break-glass secret,
 *      and the only ways to let a stranger through it are to ship the secret
 *      in the browser bundle or to remove the caller check from the function
 *      that can mint an owner. Signup.svelte's endpoint contract says the same
 *      thing at more length.
 *      → WRITTEN, NOT YET LIVE. `functions/tenant.js` now carries it, with a
 *        rate limit, one-workspace-per-data-root, a claim document taken
 *        before the first side effect, and roll-forward on an interrupted
 *        attempt. Two things still stand between that and a workspace, and
 *        both are OWNER ACTIONS rather than code: the functions have to be
 *        deployed to the `crewdocket` project, and the endpoint's OWN env
 *        switch has to be set. Unset it answers 501 `not-enabled`.
 *
 *        THERE ARE TWO SWITCHES AND THAT IS THE DESIGN. This client flag makes
 *        the screen reachable; the server one makes it work. A client flag
 *        protects nobody — it lives in a file a stranger can edit — so the
 *        thing that actually decides whether an account is minted is on the
 *        server, and turning this one on first is the safe order rather than
 *        the risky one. Every ending the screen can reach today is a sentence
 *        somebody wrote on purpose.
 *   4. Firebase Auth self-signup stays DISABLED in the console. It was found
 *      enabled on 2026-08-02 and switched off by hand; leaving it off is what
 *      makes item 3 enforceable rather than advisory. The signup screen does
 *      not call `createUserWithEmailAndPassword` for exactly this reason — see
 *      the header of `Signup.svelte`.
 *      → INDEPENDENT OF THE FLAG, and it stays that way. This screen has no
 *        client-side account-minting call for any build, so flipping the flag
 *        cannot widen that hole. Verified by `front-door.test.mjs` on the
 *        source, every run. It remains an OWNER ACTION on the `crewdocket`
 *        console and nothing in this repository can check it.
 *   5. A rate limit and an abuse story exist for that endpoint. A public
 *      account-minting URL with none is a spam vector aimed at a live business.
 *      → OWNED BY THE ENDPOINT, so it lands with condition 3 or not at all.
 *        The client's contribution is that it cannot mint anything itself, so
 *        an unthrottled endpoint is a cost problem on an empty staging project
 *        rather than a way into anyone's data.
 *
 * ── WHY JOIN CANNOT BE ON ──────────────────────────────────────────────────
 *
 * `Join.svelte` redeems a crew invite into an EXISTING workspace, so it does
 * not carry the tenancy problem — but the endpoint it redeems against does not
 * exist yet. `functions/index.js` exports thirteen functions and none of them
 * is an invite path. The only account-creation code in the product is
 * `provisionUser`, which is administrative: it needs an admin bearer token or
 * the `CWC_PROVISION_SECRET` header, so it cannot serve a new hire holding
 * nothing but a six-digit code. (This paragraph used to name `bootstrapUsers`
 * and a six-name array. That is gone — `provisionUser` replaced it.)
 *
 * **VITE_CREW_INVITE_JOIN may not be set to '1' until:**
 *
 *   1. The endpoint named by `REDEEM_ENDPOINT` in `Join.svelte` is deployed and
 *      returns a Firebase **custom token** (never a password) for a valid,
 *      unexpired, single-use code.
 *   2. Codes are single-use, expiring, and rate-limited per IP. A six-digit
 *      code with no throttle is a 1-in-a-million guess repeated cheaply.
 *   3. The role custom claim is stamped SERVER-side at redemption. The client
 *      never sends a role and must never be believed about one.
 *
 * ── HOW TO TURN ONE ON ─────────────────────────────────────────────────────
 *
 * IN THE ENV FILE FOR THE BUILD THAT SHOULD HAVE IT, and nowhere else. Vite
 * loads `.env*` from the directory holding vite.config.js (`v2/`), layering
 * `.env` → `.env.local` → `.env.<mode>` → `.env.<mode>.local`, later winning:
 *
 *     v2/.env             every build           → keep these at 0
 *     v2/.env.crewdocket  --mode crewdocket     → the product build
 *
 * Any value other than the literal '1' — unset, '', '0', 'true', 'yes' — is
 * OFF. The check is a strict equality on purpose: a flag that turns itself on
 * for a typo is not a flag, and the thing behind this one is a live business's
 * book.
 *
 * ⚠ NOT IN `.env.local` OR `.env.production*`. Those load for Sam's build too.
 * A flag switched on there reaches the crew's phones on the next deploy, and
 * it is the one mistake here that cannot be walked back — an account created
 * inside a live workspace is a person with a role claim on somebody else's
 * customers. `front-door.test.mjs` scans every `v2/.env*` on disk and fails
 * the run if any file other than `.env.crewdocket` enables signup. If you are
 * a developer who needs the door open locally, use `--mode crewdocket`; it
 * already has it, and it points at the empty project as well.
 *
 * ── WHAT IS *NOT* GATED ────────────────────────────────────────────────────
 *
 * The sign-in form six people use every morning. It is untouched by both flags
 * and renders exactly as it does today whether they are on or off.
 */

/**
 * Read one build-time flag. Strict: only the literal string '1' is on.
 *
 * `import.meta.env` is Vite's and is undefined under a plain node harness, so
 * the read is optional-chained and wrapped — the same defensive shape
 * `env.js:103` uses. Written as a direct member expression rather than a
 * computed lookup because Vite only guarantees static replacement of the
 * literal form (`env.js:22` explains this at length).
 */
function on(raw) {
  try { return String(raw ?? '').trim() === '1'; } catch { return false; }
}

/**
 * Self-serve owner signup — `#/signup`. ON in the CrewDocket build only.
 * See the gate above for which of the five conditions each build meets.
 *
 * When false: `#/signup` is not a route at all. The pre-auth router in
 * `LoginScreen.svelte` does not recognise the path, the "Start a workspace"
 * link is not rendered, and the chunk is never fetched. That is Sam's build.
 *
 * When true: the path routes, the link renders on the sign-in card, and the
 * flow ends either in a workspace or — until `createTenant` is deployed — in
 * the 404 branch of `provisionError`, which says so and creates nothing.
 */
export const SELF_SERVE_SIGNUP = on(import.meta.env?.VITE_SELF_SERVE_SIGNUP);

/**
 * Crew invite redemption — `#/join`. OFF in every build. See the gate above.
 *
 * When false: `#/join` is not a route, a crew member who somehow received an
 * invite link lands on the ordinary sign-in screen rather than a dead form,
 * and Signup's S1 does not offer the "use your join code" crossroad — a link
 * to a door this build cannot open would be worse than no link.
 */
export const CREW_INVITE_JOIN = on(import.meta.env?.VITE_CREW_INVITE_JOIN);

/**
 * THE PRE-AUTH ROUTE TABLE — pure, and the only place the mapping is written.
 *
 * There are exactly two paths a person can reach without an account, and each
 * one is a route only while its flag is on. Everything else — including a
 * hand-typed `#/signup` on a build where signup is off — resolves to `null`,
 * which the caller renders as the ordinary sign-in screen.
 *
 * Split into a pure function plus a thin reader so the mapping can be asserted
 * in a test harness without a build step, a DOM, or a Firebase project. The
 * flags are build-time constants; the pathname is not.
 *
 * @param {string} pathname            e.g. '/signup'
 * @param {{signup?: boolean, join?: boolean}} flags
 * @returns {'/signup'|'/join'|null}
 */
export function preAuthDoorFor(pathname, flags = {}) {
  const p = String(pathname || '');
  if (flags.signup && p === '/signup') return '/signup';
  if (flags.join && p === '/join') return '/join';
  return null;
}

/** `preAuthDoorFor` against this build's compiled flags. */
export function preAuthDoor(pathname) {
  return preAuthDoorFor(pathname, { signup: SELF_SERVE_SIGNUP, join: CREW_INVITE_JOIN });
}

/**
 * DEV-only visibility. A flag you cannot see is a flag someone re-implements.
 * Statically eliminated from production builds.
 */
if (import.meta.env?.DEV && (SELF_SERVE_SIGNUP || CREW_INVITE_JOIN)) {
  console.warn(
    '[onboarding] pre-auth doors ENABLED — signup:' + SELF_SERVE_SIGNUP +
    ' join:' + CREW_INVITE_JOIN +
    '. Read v2/src/lib/onboardingFlags.js before shipping this build.'
  );
}
