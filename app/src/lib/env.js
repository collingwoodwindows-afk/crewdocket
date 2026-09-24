/**
 * env.js — THE deploy-time configuration seam.
 * ============================================================================
 *
 * WHAT THIS FILE IS FOR
 * ---------------------
 * Everything in this file answers one question: "which Firebase project is this
 * build pointed at?" Before it existed the answer was smeared across eight
 * files — an object literal in `firestore.js`, a `PROJECT`/`REGION` pair in
 * `ai.svelte.js`, and three fully-spelled `https://us-central1-<project>
 * .cloudfunctions.net/<fn>` URLs in `comms.svelte.js`, `InvoiceDrill.svelte`
 * and `QuotePublic.svelte`. Standing up a second Firebase project meant a
 * hand-performed find-and-replace across all of them, per customer, with a
 * silent failure mode: miss the Twilio URL and the crew's texts stop sending
 * while Cloud Logging shows nothing at all, because the request never arrives.
 *
 * Now there is one file. Point a build at a different project by setting env
 * vars; touch no source.
 *
 * ── THIS FILE IS PUBLIC. IT SHIPS TO THE BROWSER. ───────────────────────────
 *
 * Vite inlines every `import.meta.env.VITE_*` reference into the JavaScript
 * bundle as a string literal at build time. Anyone who opens devtools, or
 * fetches `/assets/index-<hash>.js` with curl, can read every value below.
 * There is no such thing as a private value here.
 *
 *   SAFE HERE:   the Firebase web config (Google designs it to be public —
 *                it identifies the project, it does not authorise anything;
 *                Firestore/Storage rules and Auth are what protect the data),
 *                the functions base URL, the app origin, the region.
 *
 *   NEVER HERE:  STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, the Twilio auth
 *                token, ANTHROPIC_API_KEY, CWC_APP_SECRET, service-account
 *                JSON, or any other credential. Those belong in the functions
 *                runtime's secret manager and nowhere else. If you find
 *                yourself adding a var here whose name contains SECRET, KEY
 *                (other than the Firebase apiKey), TOKEN or PASSWORD, stop:
 *                you are about to publish it.
 *
 * ── UNCONFIGURED BUILDS ARE BYTE-IDENTICAL TO TODAY ─────────────────────────
 *
 * Every value below falls back to the literal that was compiled into the app
 * before this file existed. RE-VERIFIED 2026-08-03 against the commit that
 * introduced this file (`e081735^`): all eleven emitted values are still
 * character-for-character what shipped before —
 *
 *   the six FB_CONFIG fields   vs the object literal at `firestore.js:28-35`
 *   FN_REGION, FN_BASE         vs the PROJECT/REGION pair at `ai.svelte.js:9-11`
 *   fnUrl('twilioSend')        vs the literal at `comms.svelte.js:412`
 *   fnUrl('stripeCreate…')     vs the literal at `InvoiceDrill.svelte:439`
 *   fnUrl('quoteAccept')       vs the literal at `QuotePublic.svelte:507`
 *
 * `v2/scripts/deploy-config.test.mjs` pins all eleven so the next edit that
 * moves one fails a suite instead of repointing a live business.
 *
 * WHAT CHANGED SINCE THIS PARAGRAPH WAS FIRST WRITTEN. It used to say "there
 * is no `.env` file in this repo". There is now: `v2/.env` and
 * `v2/.env.crewdocket`. NEITHER sets a `VITE_FB_*` var, so the sentence's
 * CONCLUSION still holds for the house build — but read the next block before
 * assuming that means nothing is configured.
 *
 * ── ⚠ `v2/.env` IS GIT-IGNORED AND IT IS LOAD-BEARING ───────────────────────
 *
 * `.gitignore:66` ignores `.env`, which matches `v2/.env`. `git ls-files`
 * confirms it is UNTRACKED: it exists on one machine and in no clone.
 *
 * That file is the only place `VITE_PRODUCT_NAME` is set, and `v2/index.html`
 * consumes it through Vite's HTML substitution (`%VITE_PRODUCT_NAME%`) for
 * `<title>` and `apple-mobile-web-app-title`. Vite's `htmlEnvHook` does NOT
 * fail on an unset token: it logs a yellow warning and emits the token
 * VERBATIM. So a build from a fresh clone ships a live app whose browser tab
 * and iOS home-screen label both read, literally, `%VITE_PRODUCT_NAME%`.
 *
 * This file cannot fix that — index.html, .gitignore and the env files are all
 * outside this module. `v2/scripts/deploy-config.test.mjs` fails loudly the
 * moment the file is missing, so the failure is a red suite on the machine
 * that lacks it rather than a cosmetic disaster discovered by a customer.
 * The real fix is one line, and it belongs to whoever owns `.gitignore`:
 * either `!v2/.env` there, or move `VITE_PRODUCT_NAME` into a TRACKED
 * `v2/.env.production` (`.env.crewdocket` is already tracked and already
 * carries its own copy, which is why the CrewDocket build is reproducible and
 * the house build is not).
 *
 * ── VARS A NEW TENANT SETS ──────────────────────────────────────────────────
 *
 * Create `v2/.env.production.local` (git-ignored; Vite loads `.env*` from the
 * directory holding vite.config.js) or export them in the deploy shell — Vite
 * reads `VITE_`-prefixed vars from `process.env` too:
 *
 *   VITE_FB_API_KEY               Firebase console → Project settings →
 *   VITE_FB_AUTH_DOMAIN           "Your apps" → Web app → SDK setup and
 *   VITE_FB_PROJECT_ID            configuration. Copy all six verbatim; do
 *   VITE_FB_STORAGE_BUCKET        not hand-derive authDomain or
 *   VITE_FB_MESSAGING_SENDER_ID   storageBucket from the project id — newer
 *   VITE_FB_APP_ID                projects use `.firebasestorage.app`, older
 *                                 ones `.appspot.com`, and a wrong bucket
 *                                 breaks photo upload with a 404.
 *
 *   VITE_FN_REGION                Optional. The region the functions are
 *                                 deployed to. Default `us-central1`, which is
 *                                 what `functions/index.js` pins. A tenant in
 *                                 northamerica-northeast1 sets this.
 *
 *   VITE_FN_BASE                  Optional, and it WINS over the derived URL.
 *                                 Use it for a functions custom domain, a
 *                                 hosting rewrite, or the local emulator
 *                                 (`http://127.0.0.1:5001/<project>/<region>`).
 *                                 No trailing slash — one is stripped anyway.
 *
 *   VITE_APP_ORIGIN               Optional. The origin customer share links
 *                                 are built against. Unset (the norm) means
 *                                 "wherever the app is being served from",
 *                                 which is correct for every deployment that
 *                                 serves the app and the share pages from one
 *                                 host — i.e. all of them today. Set it only
 *                                 when those genuinely differ.
 *
 * TWO THINGS THIS FILE DOES NOT COVER, so nobody assumes it did:
 *   1. The server side. `functions/` has its own project/region/CORS config
 *      and does not import this file (it cannot — different runtime, no Vite).
 *      A tenant's CORS allowlist is a separate change.
 *   2. The operator's IDENTITY — business name, e-transfer address, phone,
 *      HST number. That is `business.js` + `settings.business.*`, and it is
 *      deliberately NOT build configuration: it is editable by the operator at
 *      runtime. If you are looking for where the invoice footer comes from,
 *      it is not here.
 */

/**
 * Read one `VITE_*` var defensively.
 *
 * `import.meta.env` is Vite's and is undefined under a plain node harness, so
 * the whole read is optional-chained and wrapped — the same pattern
 * `business.js:556` already uses for VITE_PRODUCT_NAME. An unset var arrives
 * as `undefined`; a var set to the empty string (easy to do in a shell script
 * with an unexpanded variable) is treated as unset rather than as an override,
 * because "" as a project id is worse than the fallback.
 */
function envStr(key, fallback) {
  let raw;
  try { raw = import.meta.env?.[key]; } catch { raw = undefined; }
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return trimmed === '' ? fallback : trimmed;
}

/**
 * The Firebase web config.
 *
 * Fallbacks are verbatim the object literal that lived at `firestore.js:28-35`.
 * Frozen because it is read by module-scope init in exactly one place and a
 * mutation would be a bug that only shows up as a cross-project write.
 */
export const FB_CONFIG = Object.freeze({
  apiKey:            envStr('VITE_FB_API_KEY',             'AIzaSyBZMTti60FdxAxQXv5T04phDG4HGnUJvJE'),
  authDomain:        envStr('VITE_FB_AUTH_DOMAIN',         'cwc-pro-34d0f.firebaseapp.com'),
  projectId:         envStr('VITE_FB_PROJECT_ID',          'cwc-pro-34d0f'),
  storageBucket:     envStr('VITE_FB_STORAGE_BUCKET',      'cwc-pro-34d0f.appspot.com'),
  messagingSenderId: envStr('VITE_FB_MESSAGING_SENDER_ID', '68951619696'),
  appId:             envStr('VITE_FB_APP_ID',              '1:68951619696:web:694ff3372ba3028bcc5cb5')
});

/** The region the Cloud Functions are deployed to. `functions/index.js:44`. */
export const FN_REGION = envStr('VITE_FN_REGION', 'us-central1');

/**
 * THE Cloud Functions base URL — no trailing slash.
 *
 * Derived as `https://<region>-<projectId>.cloudfunctions.net`, which with
 * today's fallbacks resolves to exactly
 * `https://us-central1-cwc-pro-34d0f.cloudfunctions.net` — the string that was
 * spelled out by hand in three files and assembled from a PROJECT/REGION pair
 * in a fourth.
 *
 * VITE_FN_BASE overrides the derivation outright, because an emulator URL and
 * a custom domain are not `<region>-<project>` shaped.
 */
export const FN_BASE = envStr(
  'VITE_FN_BASE',
  `https://${FN_REGION}-${FB_CONFIG.projectId}.cloudfunctions.net`
).replace(/\/+$/, '');

/**
 * Build the URL for one deployed function.
 *
 * Prefer this over interpolating FN_BASE at the call site: it is the single
 * place a trailing slash, a proxy prefix or a rewrite would ever need to be
 * handled, and it makes every function this client calls greppable by name.
 *
 *   fnUrl('twilioSend') → 'https://us-central1-cwc-pro-34d0f.cloudfunctions.net/twilioSend'
 */
export function fnUrl(name) {
  return `${FN_BASE}/${String(name || '').replace(/^\/+/, '')}`;
}

/**
 * The origin customer-facing share links are built against.
 *
 * Resolved at CALL time, not module load: `location` does not exist in a node
 * harness, and reading it lazily keeps this module importable there. With
 * VITE_APP_ORIGIN unset — which is every build today — this returns
 * `location.origin`, byte-identical to the inline reads it replaces.
 *
 * Why it is a seam at all: a share link is texted to a customer and lives in
 * their phone for months. If the app is ever served from a host that is not
 * the host those links should point at (a preview channel, a staging box, an
 * app subdomain split from the marketing apex), `location.origin` silently
 * mints links to the wrong place and nobody notices until a customer calls.
 */
export function appOrigin() {
  const override = envStr('VITE_APP_ORIGIN', null);
  if (override) return override.replace(/\/+$/, '');
  try { return location.origin; } catch { return ''; }
}

// ─── DEV-only sanity check ────────────────────────────────────────────────
// The failure this catches is the one that made this file necessary: someone
// stands up a tenant, sets the project id, and forgets one of the other five
// fields — so the app authenticates against their project and reads its data
// out of Sam's. It is a warning, not a throw, because refusing to boot on a
// config smell would be a worse outage than the smell. `import.meta.env.DEV`
// is statically false in a production build, so Vite eliminates this whole
// block from the shipped bundle.
if (import.meta.env?.DEV) {
  const derivedFromDefault = FB_CONFIG.projectId === 'cwc-pro-34d0f';
  const mixed = Object.entries({
    authDomain:    FB_CONFIG.authDomain,
    storageBucket: FB_CONFIG.storageBucket
  }).filter(([, v]) => derivedFromDefault !== /cwc-pro-34d0f/.test(String(v)));
  if (mixed.length) {
    console.warn(
      '[env] Firebase config looks half-overridden — projectId is "' +
      FB_CONFIG.projectId + '" but ' + mixed.map(([k]) => k).join(', ') +
      ' still points elsewhere. Set every VITE_FB_* var, not just the project id.'
    );
  }
}
