// ═══════════════════════════════════════════════════════════════════════════
// THE FRESH-WORKSPACE SMOKE TEST
// ═══════════════════════════════════════════════════════════════════════════
//
// WHAT THIS IS FOR
// ────────────────
// Until this file existed, nobody had ever booted this app against a genuinely
// empty database. `demo.js` made DEMO unconditional in dev, so `npm run dev`
// could not talk to a real Firestore, and the only data the app had ever been
// started with was the 36-client sandbox book. Every day-one empty state —
// and `Onboarding.svelte`'s `empty-db` branch, the code that decides whether a
// brand-new operator sees any guidance at all — had, as far as the code can
// tell, never executed.
//
// That is the same shape of mistake as `docs/mobile-why-it-keeps-missing.md`:
// a whole program shipped against an instrument that was structurally
// incapable of seeing the defect. This file is the instrument.
//
// WHAT IT ACTUALLY DOES
// ─────────────────────
// It renders all fourteen routes, for real, server-side, through the app's own
// module graph, with the store holding a genuinely empty `cwc/data`:
//
//   1. Boots vite in middleware mode and SSR-loads the real modules. No
//      bundling, no build output, no dev server port, no browser.
//   2. Replaces the four `firebase/*` entry points with a stub, so the test is
//      structurally incapable of touching a network or a real project. Every
//      other line of code — store, normalizers, resolvers, components — is the
//      app's own.
//   3. Drives the app's REAL boot path: `startSubscription()` → (DEMO) →
//      `import('./seed.js')` → `buildSeed()` → `applyData()`. With
//      VITE_DEMO_SEED=empty that seed is zero rows, so what gets normalised
//      and painted is exactly what a brand-new workspace has.
//   4. `render()`s each route and measures what a first-time operator sees.
//
// WHAT IT ASSERTS
// ───────────────
//   HARD (always fails the run):
//     · the fixture itself is honest — seed mode plumbed through, store
//       reached `ready`, row counts really are zero. An instrument that
//       quietly tests the wrong thing is worse than no instrument.
//     · every route loads and renders without throwing.
//     · every route paints something (a blank route is a hole, not a state).
//     · no route REGRESSES against the recorded baseline below — no new
//       crash, no new money-zero, no empty state that disappeared.
//     · the clearDemo() contract: the demo stamp, the planner, and the
//       wipe-guard collision it has to survive.
//
//   OUTSTANDING (reported loudly, fails only under --strict):
//     · routes that still paint a wall of $0 instead of an empty state.
//       Those surfaces belong to scope E (the empty-state map). When E lands,
//       flip the baseline and run with --strict in CI.
//
// USAGE
// ─────
//   node scripts/fresh-workspace.test.mjs              from v2/
//   node v2/scripts/fresh-workspace.test.mjs           from the repo root
//   ... --strict          outstanding $0-walls fail too
//   ... --seed=starter    walk the one-client/two-stop sliver instead
//   ... --update          print a baseline block to paste back in
//   ... --dump=Jobs       print the rendered text of one route
//
// WHAT IT CANNOT SEE — say this out loud, do not let it rot into a claim:
//   · Nothing about a phone. This is a server render at no viewport, with no
//     software keyboard and no safe-area insets. Every mobile statement about
//     these surfaces stays UNVERIFIED-ON-DEVICE.
//   · No CSS. A route that renders correct markup and is invisible for a
//     styling reason passes here.
//   · No effects, no onMount, no interaction. `$effect` does not run in a
//     server render, so a first-paint-only defect is what this catches.
// ═══════════════════════════════════════════════════════════════════════════

import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.resolve(HERE, '..');

// ─── args ───────────────────────────────────────────────────────────────────
const ARGV = process.argv.slice(2);
const STRICT = ARGV.includes('--strict');
const UPDATE = ARGV.includes('--update');
const SEED = (ARGV.find(a => a.startsWith('--seed=')) || '--seed=empty').split('=')[1];
const DUMP = (ARGV.find(a => a.startsWith('--dump=')) || '').split('=')[1] || null;

// ─── the fourteen ───────────────────────────────────────────────────────────
// Every destination in `App.svelte`'s route table that is a real page.
// NotFound is excluded: it is not a workspace surface. `/messages` is an alias
// of `/comms` and is the same component.
const ROUTES = [
  { name: 'Dashboard',   path: '/',            file: 'Dashboard' },
  { name: 'Calendar',    path: '/calendar',    file: 'Calendar' },
  { name: 'Jobs',        path: '/jobs',        file: 'Jobs' },
  { name: 'Clients',     path: '/clients',     file: 'Clients' },
  { name: 'Invoices',    path: '/invoices',    file: 'Invoices' },
  { name: 'Quotes',      path: '/quotes',      file: 'Quotes' },
  { name: 'Leads',       path: '/leads',       file: 'Leads' },
  { name: 'Comms',       path: '/comms',       file: 'Comms' },
  { name: 'Commercial',  path: '/commercial',  file: 'Commercial' },
  { name: 'Contractors', path: '/contractors', file: 'Contractors' },
  { name: 'Crew',        path: '/crew',        file: 'Crew' },
  { name: 'MyPay',       path: '/my-pay',      file: 'MyPay' },
  { name: 'Admin',       path: '/admin',       file: 'Admin' },
  { name: 'Settings',    path: '/settings',    file: 'Settings' }
];

// Routes a crew member can actually reach (`Shell.svelte`'s cleanerNav). They
// fork on `isAdmin` in dozens of places and the crew branch is the one nobody
// looks at, so it gets its own pass.
const CREW_ROUTES = ['Dashboard', 'Jobs', 'Calendar', 'MyPay'];

// ═══════════════════════════════════════════════════════════════════════════
// THE BASELINE — measured, not guessed
// ═══════════════════════════════════════════════════════════════════════════
// `zeros` is how many money-zero tokens ($0 / $0.00) a brand-new operator sees
// on that surface. `empty` is whether any empty-state block rendered at all.
// A run that beats the baseline is fine; a run that is worse fails.
//
// Regenerate with --update after a deliberate change, and only then.
// MEASURED 2026-08-02 against a zero-row workspace, 14 routes, owner + crew,
// on the tree as it stood mid-wave (other scopes were editing routes at the
// time). `zeros` is a CEILING, not an equality: a surface that improves passes
// silently, a surface that gets worse fails loudly. Re-run with --update when
// scope E's empty-state map lands, and then run --strict in CI.
// Read the `zeros` column as the day-one defect ledger, not as a target:
// Crew 23, Admin 11, MyPay 8 are the money-zero walls the empty-state map
// (scope E) exists to close. `leaks` is the count of live-business literals
// a stranger's empty workspace still renders.
const BASELINE = {
  owner: {
    Dashboard:   { zeros: 1,  empty: true, leaks: 0 },
    Calendar:    { zeros: 4,  empty: true, leaks: 0 },
    Jobs:        { zeros: 4,  empty: true, leaks: 0 },
    Clients:     { zeros: 3,  empty: true, leaks: 0 },
    Invoices:    { zeros: 4,  empty: true, leaks: 0 },
    Quotes:      { zeros: 3,  empty: true, leaks: 0 },
    Leads:       { zeros: 2,  empty: true, leaks: 0 },
    Comms:       { zeros: 0,  empty: true, leaks: 0 },
    Commercial:  { zeros: 5,  empty: true, leaks: 0 },
    Contractors: { zeros: 3,  empty: true, leaks: 1 },
    Crew:        { zeros: 23, empty: true, leaks: 2 },
    MyPay:       { zeros: 8,  empty: true, leaks: 0 },
    Admin:       { zeros: 11, empty: true, leaks: 0 },
    Settings:    { zeros: 0,  empty: true, leaks: 8 }
  },
  crew: {
    Dashboard:   { zeros: 2,  empty: true, leaks: 0 },
    Jobs:        { zeros: 4,  empty: true, leaks: 0 },
    Calendar:    { zeros: 4,  empty: true, leaks: 0 },
    MyPay:       { zeros: 8,  empty: true, leaks: 0 }
  }
};

// How many money-zero tokens make a "$0.00 wall". One zero on a page is a
// number; four is a wall telling a new operator his business is worth nothing.
const WALL = 3;

// ─── what a stranger's empty workspace must not be able to say ──────────────
// Compiled-in values belonging to the live business. A zero-row workspace has
// no data to render, so ANY of these appearing in a render came from a code
// literal — which is precisely the class of defect that only a genuinely empty
// database can expose, and which no amount of clicking around the 36-client
// sandbox would ever show.
//
// This is the RENDERED half of the same question `identity.test.mjs` asks of
// the source (rollout scope C). Different instrument, different failure: that
// one finds a literal in a file, this one finds a literal on a screen a new
// operator is looking at. Do not merge them; do not build either twice.
const LIVE_BUSINESS_TOKENS = [
  'Duk', 'Shiro', 'Dazzle',
  'Collingwood', 'collingwoodwindows',
  '561-9500', '6475619500', '705581569'
];

// ─── the firebase boundary ──────────────────────────────────────────────────
// A virtual module, so the test needs no fixture file on disk and cannot be
// pointed at a real project by an env var. Everything is inert and synchronous.
const FB_STUB_ID = '\0cwc-fresh:firebase-stub';
const FB_STUB_SRC = `
const noop = () => {};
export const initializeApp = () => ({ name: 'fresh-workspace-test' });
export const initializeFirestore = () => ({ type: 'stub-db' });
export const persistentLocalCache = () => ({});
export const persistentSingleTabManager = () => ({});
export const doc = (...a) => ({ path: a.slice(1).join('/') });
export const collection = (...a) => ({ path: a.slice(1).join('/') });
export const onSnapshot = () => noop;
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const getDoc = async () => ({ exists: () => false, data: () => null });
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
export const runTransaction = async () => {};
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const orderBy = () => ({});
export const limit = () => ({});
export const getAuth = () => ({ currentUser: null });
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const signOut = async () => {};
export const onAuthStateChanged = () => noop;
export const onIdTokenChanged = () => noop;
export const getStorage = () => ({});
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const getMetadata = async () => ({});
export const deleteObject = async () => {};
export const listAll = async () => ({ items: [], prefixes: [] });
`;

const firebaseStub = {
  name: 'cwc-fresh-firebase-stub',
  enforce: 'pre',
  resolveId(id) { return /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_STUB_ID : null; },
  load(id) { return id === FB_STUB_ID ? FB_STUB_SRC : null; }
};

// ─── the minimum browser this app touches during a render ───────────────────
// Deliberately NOT a DOM. Two things are needed and nothing else:
//
//   location  — `router.svelte.js` parses `location.hash` at module scope.
//   window    — Svelte 5 runs `onDestroy` at the END of a server render (it
//               does NOT run `onMount` or `$effect`), and several routes tear
//               down listeners there with a bare `window.removeEventListener`.
//               In a browser `window` always exists, so that is an artefact of
//               rendering outside one, not a product defect — but without the
//               shim it reads as a crash and would send someone hunting a bug
//               that is not there. The shim is inert: every method is a no-op.
//
// `document` stays undefined on purpose. Everything that touches the DOM in
// this app guards on `typeof document`, and leaving it undefined keeps those
// branches on their no-DOM path instead of half-simulating a browser this test
// does not have. That is also the honest boundary of what this file can see.
function installMinimalGlobals(hash = '#/') {
  if (!globalThis.location) {
    globalThis.location = {
      hash, pathname: '/', search: '', host: 'localhost',
      origin: 'http://localhost', href: 'http://localhost/'
    };
  } else {
    globalThis.location.hash = hash;
  }
  if (!globalThis.window) {
    const noop = () => {};
    globalThis.window = {
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: () => true,
      matchMedia: () => ({
        matches: false, media: '',
        addEventListener: noop, removeEventListener: noop,
        addListener: noop, removeListener: noop
      }),
      clearInterval: (id) => clearInterval(id),
      clearTimeout: (id) => clearTimeout(id),
      get location() { return globalThis.location; }
    };
  }
}

// ─── measuring what an operator sees ────────────────────────────────────────
const stripTags = (html) =>
  html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();

// `money(0)` renders `$0` (maximumFractionDigits: 0) and `moneyCents(0)`
// renders `$0.00`. Both are the wall. `$0.5` or `$0.99` is not.
const ZERO_MONEY = /\$0\.00(?!\d)|\$0(?![\d.])/g;
const countZeros = (text) => (text.match(ZERO_MONEY) || []).length;

// Any empty-state block, whether it came from EmptyState.svelte (`empty-state`
// + `es-*`) or from one of the eight surfaces that still hand-roll their own
// (`.empty`, `.empty-head`, `.empty-line`, `.tl-empty`, `.rec-empty`, …).
const EMPTY_MARK = /class="[^"]*\b(empty-state|es-title|empty|empty-head|empty-sub|empty-line|empty-pane|[a-z]+-empty)\b[^"]*"/;
const CTA_MARK = /class="[^"]*\b(es-cta|empty-act)\b[^"]*"/;

// ─── report plumbing ────────────────────────────────────────────────────────
const hard = [];        // must-fix failures
const outstanding = []; // real defects owned by another scope
const lines = [];
const say = (s = '') => { lines.push(s); console.log(s); };
const pad = (s, n) => String(s).padEnd(n);

function fail(msg) { hard.push(msg); }

// ═══════════════════════════════════════════════════════════════════════════
async function main() {
  installMinimalGlobals('#/');
  // Read by demo.js through `import.meta.env`. Set before the server is
  // created so vite picks it up with the rest of the VITE_ prefixed env.
  process.env.VITE_DEMO_SEED = SEED;

  const server = await createServer({
    root: V2_ROOT,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    plugins: [firebaseStub, svelte()]
  });

  try {
    await run(server);
  } finally {
    await server.close();
  }

  // ─── verdict ──────────────────────────────────────────────────────────────
  say('');
  say('─'.repeat(72));
  if (outstanding.length) {
    say(`OUTSTANDING — ${outstanding.length} real day-one defect${outstanding.length === 1 ? '' : 's'} (scope E owns the empty-state map):`);
    for (const o of outstanding) say(`  · ${o}`);
    say('');
  }
  if (hard.length) {
    say(`FAILED — ${hard.length} hard failure${hard.length === 1 ? '' : 's'}:`);
    for (const f of hard) say(`  ✗ ${f}`);
    say('─'.repeat(72));
    process.exit(1);
  }
  if (STRICT && outstanding.length) {
    say(`FAILED (--strict) — ${outstanding.length} outstanding day-one defect(s).`);
    say('─'.repeat(72));
    process.exit(1);
  }
  say(`PASSED — 14 routes rendered against a ${SEED === 'empty' ? 'zero-row' : SEED} workspace, no regression.`);
  say('MOBILE: UNVERIFIED-ON-DEVICE. This is a server render at no viewport.');
  say('─'.repeat(72));
}

async function run(server) {
  const results = { owner: {}, crew: {} };

  // ── 1. the fixture must be honest about itself ────────────────────────────
  const demo = await server.ssrLoadModule('/src/lib/demo.js');
  say(`seed mode   : ${demo.SEED_MODE}   (DEMO=${demo.DEMO})`);
  if (demo.SEED_MODE !== SEED) {
    fail(`VITE_DEMO_SEED did not reach the app: asked for '${SEED}', demo.js reports '${demo.SEED_MODE}'. ` +
         `Every result below would have been measured against the wrong workspace.`);
    return;
  }
  if (!demo.DEMO) {
    fail('DEMO is false under the test server — this run would have tried to reach a real Firestore.');
    return;
  }

  // ── 2. boot the app's real data path ──────────────────────────────────────
  const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
  const { store, setCurrentUser, startSubscription } = storeMod;

  setCurrentUser({
    uid: 'fresh-owner', email: 'owner@example.com', displayName: 'Owner',
    role: 'owner', claims: { role: 'owner' }
  });
  startSubscription();

  const deadline = Date.now() + 8000;
  while (store.loadState !== 'ready' && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 20));
  }
  if (store.loadState !== 'ready') {
    fail(`the store never reached 'ready' (stuck at '${store.loadState}'). ` +
         `Nothing below was measured against a loaded workspace.`);
    return;
  }

  const counts = {
    clients: store.clients.length, jobs: store.jobs.length,
    invoices: store.invoices.length, leads: store.leads.length,
    quotes: store.quotes.length
  };
  say(`workspace   : ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ')}`);

  if (SEED === 'empty') {
    const nonZero = Object.entries(counts).filter(([, v]) => v > 0);
    if (nonZero.length) {
      fail(`--seed=empty did not produce an empty workspace: ${nonZero.map(([k, v]) => `${k}=${v}`).join(', ')}.`);
      return;
    }
  }
  if (SEED === 'starter') {
    if (counts.clients !== 1 || counts.jobs !== 2) {
      fail(`--seed=starter should be one client and two stops; got clients=${counts.clients}, jobs=${counts.jobs}.`);
    }
  }
  say('');

  // ── 3. walk the routes ────────────────────────────────────────────────────
  const { render } = await server.ssrLoadModule('svelte/server');
  const router = await server.ssrLoadModule('/src/lib/router.svelte.js');

  const goto = (p) => {
    const segments = p.split('/').filter(Boolean);
    installMinimalGlobals('#' + p);
    Object.assign(router.route, {
      hash: p, pathname: '/' + segments.join('/'), segments, query: {}
    });
  };

  const walk = async (who, list) => {
    say(`── ${who} ${'─'.repeat(66 - who.length)}`);
    say(`${pad('route', 14)}${pad('paint', 9)}${pad('$0', 5)}${pad('empty', 7)}${pad('cta', 5)}note`);
    for (const r of list) {
      const spec = ROUTES.find(x => x.name === r) || r;
      goto(spec.path);
      let html = '';
      let err = null;
      try {
        const mod = await server.ssrLoadModule(`/src/routes/${spec.file}.svelte`);
        html = render(mod.default, {}).body;
      } catch (e) {
        err = e;
      }
      if (err) {
        results[who][spec.name] = { crashed: true, zeros: 0, empty: false };
        if (ARGV.includes('--stack')) say(String(err.stack || '').split('\n').slice(0, 12).join('\n'));
        const frame = String(err.stack || '').split('\n').find(l => l.includes('/src/')) || '';
        say(`${pad(spec.name, 14)}${pad('CRASH', 9)}${pad('-', 5)}${pad('-', 7)}${pad('-', 5)}${err.message}`);
        if (frame) say(`${' '.repeat(14)}${frame.trim()}`);
        fail(`${who}/${spec.name} threw on first paint against a ${SEED} workspace: ${err.message}${frame ? '  ' + frame.trim() : ''}`);
        continue;
      }
      const text = stripTags(html);
      const zeros = countZeros(text);
      const empty = EMPTY_MARK.test(html);
      const cta = CTA_MARK.test(html);
      const leaked = SEED === 'empty'
        ? LIVE_BUSINESS_TOKENS.filter(t => text.includes(t))
        : [];
      results[who][spec.name] = { crashed: false, zeros, empty, cta, chars: text.length, leaked };

      if (DUMP === spec.name) { say(''); say(text.slice(0, 4000)); say(''); }

      const notes = [];
      if (leaked.length) notes.push(`LIVE-BUSINESS LEAK: ${leaked.join(', ')}`);
      if (text.length < 40) notes.push('paints nothing');
      if (zeros >= WALL && !empty) notes.push(`$0 WALL (${zeros}) and no empty state`);
      else if (zeros >= WALL) notes.push(`$0 wall (${zeros})`);
      else if (!empty) notes.push('no empty state');
      else if (!cta) notes.push('empty state with no way out');

      say(`${pad(spec.name, 14)}${pad(text.length + 'c', 9)}${pad(zeros, 5)}${pad(empty ? 'yes' : 'NO', 7)}${pad(cta ? 'yes' : '—', 5)}${notes.join('; ')}`);

      // HARD — a route that paints nothing is a hole, not a state.
      if (text.length < 40) {
        fail(`${who}/${spec.name} painted ${text.length} characters against a ${SEED} workspace — that is a hole, not an empty state.`);
      }
      // The OUTSTANDING ledger is about what a brand-new operator sees, so it
      // only means anything on an empty (or starter) workspace. A route with
      // 36 clients on it is supposed to have no empty state and is supposed to
      // render money.
      const dayOne = SEED !== 'book';
      // OUTSTANDING — a stranger's empty workspace naming the live business.
      if (dayOne && leaked.length) {
        outstanding.push(`${who}/${spec.name} renders live-business literals into an EMPTY workspace: ${leaked.join(', ')}`);
      }
      // OUTSTANDING — the $0 wall the day-one map exists to close.
      if (dayOne && zeros >= WALL) {
        outstanding.push(`${who}/${spec.name} paints ${zeros} money-zeros to a brand-new operator${empty ? '' : ' and shows no empty state at all'}`);
      } else if (dayOne && !empty && text.length >= 40) {
        outstanding.push(`${who}/${spec.name} renders no empty-state block on an empty workspace`);
      }
    }
    say('');
  };

  await walk('owner', ROUTES.map(r => r.name));

  setCurrentUser({
    uid: 'fresh-crew', email: 'crew@example.com', displayName: 'Crew',
    role: 'cleaner', claims: { role: 'cleaner' }
  });
  await walk('crew', CREW_ROUTES);

  setCurrentUser({
    uid: 'fresh-owner', email: 'owner@example.com', displayName: 'Owner',
    role: 'owner', claims: { role: 'owner' }
  });

  // ── 4. regression check against the recorded baseline ─────────────────────
  if (SEED === 'empty') {
    for (const who of ['owner', 'crew']) {
      for (const [name, base] of Object.entries(BASELINE[who] || {})) {
        const got = results[who][name];
        if (!got) continue;
        if (got.zeros > base.zeros) {
          fail(`${who}/${name} REGRESSED: ${got.zeros} money-zeros, baseline was ${base.zeros}.`);
        }
        if (base.empty && !got.empty) {
          fail(`${who}/${name} REGRESSED: its empty state disappeared (baseline had one).`);
        }
        if ((got.leaked?.length || 0) > (base.leaks ?? 0)) {
          fail(`${who}/${name} REGRESSED: ${got.leaked.length} live-business literals rendered into an empty workspace ` +
               `(baseline ${base.leaks ?? 0}): ${got.leaked.join(', ')}.`);
        }
      }
    }
  }

  // ── 5. the clearDemo() contract ───────────────────────────────────────────
  await checkSeedContract(server);

  if (UPDATE) {
    say('── paste this over BASELINE ' + '─'.repeat(45));
    const fmt = (o) => Object.entries(o).map(([k, v]) =>
      `    ${pad(k + ':', 13)}{ zeros: ${pad(v.zeros + ',', 3)} empty: ${v.empty ? 'true ' : 'false'}, leaks: ${v.leaked?.length || 0} }`).join(',\n');
    say('const BASELINE = {');
    say('  owner: {'); say(fmt(results.owner)); say('  },');
    say('  crew: {');  say(fmt(results.crew));  say('  }');
    say('};');
    say('');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// The seed module's own contracts. These are cheap, they are the things other
// scopes are about to build against, and a broken one is silent otherwise.
// ═══════════════════════════════════════════════════════════════════════════
async function checkSeedContract(server) {
  say('── seed contract ' + '─'.repeat(55));
  const seed = await server.ssrLoadModule('/src/lib/seed.js');
  const { buildSeed, starterSeed, starterRows, blankSeed, stripDemoRows, clearDemoPlan, DEMO_FLAG } = seed;

  const check = (ok, label, detail = '') => {
    say(`  ${ok ? '✓' : '✗'} ${label}${detail ? '  — ' + detail : ''}`);
    if (!ok) fail(`seed contract: ${label}${detail ? ' — ' + detail : ''}`);
  };

  // The default must be the behaviour this module has always had.
  const book = buildSeed('book');
  check(book.data.clients.length === 36 && book.data.jobs.length > 60,
    'buildSeed() default is the unchanged 36-client sandbox book',
    `${book.data.clients.length} clients, ${book.data.jobs.length} jobs`);

  const blank = blankSeed();
  check(Object.values(blank.data).filter(Array.isArray).every(a => a.length === 0),
    'blankSeed() has zero rows in every array');
  check(Array.isArray(blank.data.clients) && Array.isArray(blank.data.jobs) &&
        Array.isArray(blank.data.formspreeLeads) && Array.isArray(blank.data.recurringSeries),
    'blankSeed() carries the keys present rather than an absent-key doc');

  const sliver = starterSeed();
  check(sliver.data.clients.length === 1 && sliver.data.jobs.length === 2,
    'starterSeed() is one client and two stops');
  // LOCAL date parts, not toISOString(). A job date is a calendar day in the
  // operator's timezone. Computing it through UTC made this assertion flip
  // every night after 20:00 EDT — the test was wrong, not the seed.
  const tmrD = new Date(Date.now() + 86_400_000);
  const tmr = tmrD.getFullYear() + '-' +
    String(tmrD.getMonth() + 1).padStart(2, '0') + '-' +
    String(tmrD.getDate()).padStart(2, '0');
  check(sliver.data.jobs.every(j => j.date === tmr),
    'starterSeed() puts both stops on tomorrow', sliver.data.jobs.map(j => j.date).join(', '));

  // THE COVENANT. A sample row that can be dialled or mailed is a sample row
  // that can reach a stranger the operator never meant to contact.
  const allRows = [...sliver.data.clients, ...sliver.data.jobs];
  check(allRows.every(r => r[DEMO_FLAG] === true),
    'every starter row carries demo: true');
  check(book.data.clients.every(c => c[DEMO_FLAG] === true) && book.data.jobs.every(j => j[DEMO_FLAG] === true),
    'every sandbox-book row carries demo: true');
  const phones = sliver.data.clients.map(c => String(c.phone || '') + ' ' + String(c.phoneE164 || ''));
  check(phones.every(p => /555-01\d\d/.test(p) && /\+1\d{3}5550\d{3}/.test(p)),
    'the sample number is inside the 555-01xx fiction range', phones.join(' '));
  check(sliver.data.clients.every(c => /@example\.com$/.test(String(c.email || ''))),
    'the sample email is example.com (RFC 2606)');

  // Per-trade: the sliver must speak the operator's trade, and must not invent
  // his prices (trades.js ships rate: null for every pack but window cleaning).
  const trades = await server.ssrLoadModule('/src/lib/trades.js');
  for (const key of trades.TRADE_KEYS) {
    const rows = starterRows(key);
    const svc = rows.jobs.map(j => j.service).join(' | ');
    const ok = rows.jobs.length === 2 && rows.jobs.every(j => j.service && j.total === 0);
    check(ok, `starterRows('${key}') seeds two priced-by-the-operator stops`, svc);
  }

  // clearDemo()'s planner, and the wipe-guard collision it has to survive.
  const raw = {
    clients: [{ id: 1, demo: true }, { id: 2 }],
    jobs: [{ id: 1, demo: true }, { id: 2, demo: true }],
    invoices: [{ id: 1 }]
  };
  const patch = stripDemoRows(raw);
  check(patch.clients.length === 1 && patch.clients[0].id === 2,
    'stripDemoRows() removes demo rows and keeps the operator\'s');
  check(!('invoices' in patch),
    'stripDemoRows() does not return arrays it did not change');

  const plan = clearDemoPlan(raw);
  check(plan.total === 3, 'clearDemoPlan() counts every demo row', `total ${plan.total}`);
  check(plan.twoStep.includes('jobs') && !plan.twoStep.includes('clients'),
    'clearDemoPlan() predicts the wipe-guard trip on jobs (2 → 0) and not on clients (2 → 1)',
    `twoStep: ${plan.twoStep.join(',') || 'none'}`);

  // And the case that actually happens: a fresh workspace holding only the
  // sliver. One client (1 → 0, the guard allows deleting a last record) and
  // two stops (2 → 0, refused) — so the clear has to run as two writes.
  const sliverRaw = { clients: sliver.data.clients, jobs: sliver.data.jobs };
  const sliverPlan = clearDemoPlan(sliverRaw);
  check(sliverPlan.total === 3 && sliverPlan.twoStep.join() === 'jobs',
    'clearing a fresh starter sliver is planned as a two-pass write',
    `removes ${sliverPlan.total}, two-step on [${sliverPlan.twoStep.join(',')}]`);

  check(clearDemoPlan({ clients: [{ id: 1 }] }).empty,
    'clearDemoPlan() is a no-op on a workspace with no demo rows');
  say('');
}

main().catch((e) => {
  console.error('\nfresh-workspace test could not run:\n', e);
  process.exit(1);
});
