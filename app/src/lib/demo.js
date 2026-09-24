// ─── Dev / preview SANDBOX flag ────────────────────────────────────────────
// When DEMO is true, the app skips Firebase auth entirely and runs on in-memory
// SEED data — it performs NO Firestore reads and NO Firestore writes. This lets
// Sam, Ian (and Claude) click through the whole CRM with no login and ZERO risk
// to production data or real customers.
//
// Activation — production is NEVER affected:
//   • `npm run dev`            → import.meta.env.DEV === true  → DEMO on (local).
//   • build with VITE_DEMO=1   → the deployed preview-channel sandbox  → DEMO on.
//   • plain `npm run build`    → DEV false + VITE_DEMO unset → DEMO === false.
//
// Both inputs are Vite BUILD-TIME constants, so in a production build `DEMO`
// collapses to the literal `false`. Vite then dead-code-eliminates every
// `if (DEMO)` branch and tree-shakes the dynamically-imported seed chunk out of
// the production bundle completely. The live app ships not one byte of this.
//
// ── The escape hatch: VITE_DEMO=0 ──────────────────────────────────────────
// Dev mode used to be UNCONDITIONALLY demo, which meant `npm run dev` could
// never talk to a real Firestore — fine while the only real project was the
// live business (pointing a dev server at it is exactly the accident this flag
// was invented to prevent), but wrong the moment a STAGING project exists:
// developing against staging is the entire reason staging exists, and the only
// way to get there was to edit this line.
//
// So an explicit `VITE_DEMO=0` now wins over the DEV default. It is opt-IN and
// deliberately ugly to type, because the danger is real: run
// `VITE_DEMO=0 npm run dev` with env.js's fallbacks unchanged and the dev
// server writes to the LIVE business. Pair it with the VITE_FB_* vars in
// `v2/.env.development.local` — never on the command line alone.
//
// Precedence, most specific first:
//   VITE_DEMO=0  → sandbox OFF  (real Firestore, whichever project env.js names)
//   VITE_DEMO=1  → sandbox ON   (preview-channel builds)
//   unset        → sandbox follows DEV: on for `npm run dev`, off for `build`
//
// Still all build-time constants, so a production build with VITE_DEMO unset
// collapses this to the literal `false` and every `if (DEMO)` branch — and the
// seed chunk behind it — is eliminated exactly as before.
export const DEMO =
  import.meta.env.VITE_DEMO === '0'
    ? false
    : (import.meta.env.VITE_DEMO === '1' || !!import.meta.env.DEV);

// ─── WHICH sandbox — the fresh-workspace switch ────────────────────────────
// DEMO answers "is this the sandbox". This answers "which sandbox", and it is
// the flag that makes a brand-new workspace testable for the first time.
//
// Until now `npm run dev` was unconditionally the full 36-client book, so the
// app had never once booted against a genuinely empty database — and every
// day-one empty state, plus Onboarding.svelte's `empty-db` branch, had as far
// as the code could tell never executed. Same class of blind spot as
// `docs/mobile-why-it-keeps-missing.md`: a whole program shipped against an
// instrument that could not see the defect.
//
//   'book'     (default, and what unset means) — the 36-client sandbox. What
//              `npm run dev` has always shown. UNCHANGED.
//   'starter'  the one-client / two-stop sliver a real new workspace is
//              seeded with. `npm run try:starter`.
//   'empty'    zero rows. The fresh-workspace fixture. `npm run try:fresh`,
//              and what `npm run test:fresh` walks all 14 routes against.
//   'demo'     THE PRODUCT DEMO. A small, complete, INVENTED window-cleaning
//              company — Riverside Window Care — with enough history that the
//              dashboard, the calendar, Comms and the money screens all have
//              something true to show. This is the one that exists so opening
//              CrewDocket is not an empty room AND is not Sam's real business.
//              See seed.js `demoWorkspaceSeed()`.
//
//              It differs from 'book' in the only way that matters here:
//              'book' is an ANONYMOUS sandbox that borrows the live business's
//              vocabulary (its crew names, its towns, its price list) because
//              nothing in it is the visitor's. 'demo' is a DIFFERENT COMPANY —
//              its own identity block, its own crew, its own town — because a
//              product demo that renders the vendor's own customers is a demo
//              that tells a prospect their data will be mixed in with someone
//              else's. Every row is stamped `demo: true` and every contact
//              detail is inside a reserved fiction range.
//
// A build-time constant like DEMO, so a production build collapses it to the
// literal 'book' and the seed chunk it selects is tree-shaken out regardless.
// An unrecognised value falls back to 'book' rather than booting an operator
// into a shape nobody named.
export const SEED_MODES = ['book', 'starter', 'empty', 'demo'];

export const SEED_MODE =
  SEED_MODES.includes(import.meta.env.VITE_DEMO_SEED)
    ? import.meta.env.VITE_DEMO_SEED
    : 'book';

// Synthetic authenticated owner. Mirrors the { uid, email, displayName, role,
// claims } shape watchAuth() produces, with role 'owner' so canManage() and
// isAdminView() unlock the full operator + money cockpit experience.
//
// MODE-AWARE, and only in the one direction that is safe. 'book', 'starter'
// and 'empty' get the identical object they have always got — byte for byte,
// same uid, same email, same displayName — so nothing that has ever been
// screenshotted, tested or reasoned about changes.
//
// 'demo' gets Riverside Window Care's owner instead, because the signed-in
// name is not decoration: it is stamped into `createdBy` / `lastEditedBy` on
// every row the viewer touches, it is what `viewerName()` returns, and it is
// the name a prospect reads in the top-left corner of a product demo. A demo
// of a multi-tenant product that greets its prospect as "Sam" from
// collingwoodwindowcleaning.ca has answered the only question that matters —
// whose app is this — with the wrong name.
//
// DEMO-MODE ONLY in every branch. This object is read at exactly one call
// site (App.svelte:110, inside `if (DEMO)`), and a production build collapses
// DEMO to the literal `false` and eliminates it.
const DEMO_OWNERS = {
  demo: {
    uid: 'demo-owner',
    email: 'jordan@example.com',
    displayName: 'Jordan',
    role: 'owner',
    claims: { role: 'owner' }
  },
  default: {
    uid: 'demo-owner',
    email: 'demo@collingwoodwindowcleaning.ca',
    displayName: 'Sam',
    role: 'owner',
    claims: { role: 'owner' }
  }
};

export const DEMO_USER = DEMO_OWNERS[SEED_MODE] || DEMO_OWNERS.default;
