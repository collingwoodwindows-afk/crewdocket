<script>
  import { onMount, untrack } from 'svelte';
  import * as storeMod from './lib/store.svelte.js';
  const { store, startSubscription, stopSubscription, setCurrentUser } = storeMod;
  import { startThreadsSubscription, stopThreadsSubscription, startEmailSubscription } from './lib/comms.svelte.js';
  // The inbound notifier (sounds, alerts, badge) only ever runs for a
  // signed-in business, so it loads then — not before the sign-in screen
  // (scripts/mobile-standard.test.mjs boot-budget). Start/stop calls are
  // queued on the one load in the order they were made.
  let notifierWanted = false;
  let notifierP = null;
  const loadNotifier = () => (notifierP ||= import('./lib/inboundNotifier.svelte.js'));
  function startInboundNotifier() {
    notifierWanted = true;
    loadNotifier().then((m) => { if (notifierWanted) m.startInboundNotifier(); })
      .catch((e) => console.warn('[app] notifier failed to load', e));
  }
  function stopInboundNotifier() {
    notifierWanted = false;
    if (notifierP) notifierP.then((m) => m.stopInboundNotifier()).catch(() => {});
  }
  import { doc, onSnapshot } from 'firebase/firestore';
  import { setCustomerShareHost } from './lib/env.js';
  import { db, watchAuth, isOnline, refreshMembership, signOut as fbSignOut } from './lib/firestore.js';
  import { DEMO, DEMO_USER } from './lib/demo.js';
  import { route } from './lib/router.svelte.js';
  import DashboardSkeleton from './lib/DashboardSkeleton.svelte';
  import Toaster from './lib/Toaster.svelte';
  import LoginScreen from './lib/LoginScreen.svelte';
  import NotFound from './routes/NotFound.svelte';


  // ─── The auth boundary ───
  // This file is what a signed-OUT visitor downloads: the auth state machine,
  // the router, the login screen and the toaster. Everything that only ever
  // renders for a signed-IN operator — Shell, the dashboard, the drills, the
  // quick-adds, the campaign composer, the palette, the assistant — lives in
  // lib/AuthedRoot.svelte and is dynamic-imported below, once
  // store.authState === 'authed'. Measured 2026-09-09 on the deployed build
  // at 375x812, the login form was blocked on 1.6 MB of that code and painted
  // at 2484ms; it no longer waits on any of it.
  //
  // The auth watcher and every listener it starts stay HERE, unconditionally
  // (see the second onMount). A signed-in phone begins subscribing when auth
  // resolves, not when the AuthedRoot chunk finishes arriving.

  // ─── Route code-splitting ───
  // Every route, the dashboard included, loads on demand as its own chunk.
  // The dashboard used to ship inside this file — 37 KB of stylesheet alone —
  // which meant a login screen waited on the code behind it.
  // Aliased routes share ONE loader: two import() sites for the same module
  // ship its whole preload list twice in this boot chunk.
  const dashboardRoute = () => import('./routes/Today.svelte');
  const commsRoute = () => import('./routes/Comms.svelte');
  const adminRoute = () => import('./routes/Admin.svelte');
  const LAZY_ROUTES = {
    '/':            dashboardRoute,
    '/dashboard':   dashboardRoute,
    '/today':       dashboardRoute,
    '/schedule':    () => import('./routes/Schedule.svelte'),
    '/money':       () => import('./routes/Money.svelte'),
    // Old addresses land on the v2 screens (Sam, 2026-12-01: new design only).
    '/calendar':    () => import('./routes/Schedule.svelte'),
    '/clients':     () => import('./routes/Clients.svelte'),
    '/jobs':        () => import('./routes/Schedule.svelte'),
    '/invoices':    () => import('./routes/Money.svelte'),
    '/sales':       () => import('./routes/Sales.svelte'),
    '/leads':       () => import('./routes/Sales.svelte'),
    '/quotes':      () => import('./routes/Sales.svelte'),
    '/campaigns':   () => import('./routes/Campaigns.svelte'),
    '/comms':       commsRoute,
    '/drafts':      () => import('./routes/Drafts.svelte'),
    '/messages':    commsRoute,   // legacy alias
    '/crew':        () => import('./routes/Crew.svelte'),
    '/my-pay':      () => import('./routes/MyPay.svelte'),
    '/admin':       adminRoute,
    '/profit':      adminRoute,   // what the nav calls it
    // Owner-only. The route component redirects a non-admin on mount, same as
    // /admin; this map is only about which chunk to fetch.
    '/tell':        () => import('./routes/Tell.svelte'),
    '/settings':    () => import('./routes/Settings.svelte')
  };
  // Two paths, one component — resolving either fills both so a jump between
  // them is synchronous. Same contract /comms and /messages have had.
  const ALIASES = { '/': '/dashboard', '/dashboard': '/', '/comms': '/messages', '/messages': '/comms', '/admin': '/profit', '/profit': '/admin' };
  // Loaded route components, keyed by path. Once resolved, navigation back
  // to a route is fully synchronous again (no flash, no skeleton).
  const loadedRoutes = new Map();
  let routeVersion = $state(0);   // bumped when an async chunk resolves
  let routeLoading = $state(false);
  // A route whose chunk we've given up on: { path, offline }. Rendered as a
  // real destination (see below) rather than left as a silent no-op.
  let routeError = $state(null);
  let routeRetry = $state(0);     // bumped by the Try again button

  function retryRoute() {
    routeError = null;
    routeRetry++;
  }

  // ─── The signed-in application's chunk ───
  // One promise, cached, so a re-render never re-awaits a fresh import and
  // flashes the skeleton at somebody already looking at their day.
  let authedRootP = null;
  const loadAuthedRoot = () => (authedRootP ||= import('./lib/AuthedRoot.svelte'));
  let rootRetry = $state(0);
  function retryRoot() {
    authedRootP = null;
    rootRetry++;
  }

  // ─── The idle warm-up ───
  // Warm EVERYTHING once the operator is signed in and the network is idle:
  // first the hot routes, then the rest, then every drill chunk. Within
  // seconds the whole app is in the module cache and every click after that
  // is synchronous.
  //
  // THE GATE IS THE POINT. This used to be a bare onMount, so a visitor who
  // had not signed in downloaded Settings, Comms and OptOutChip before the
  // login form had painted. Measured 2026-09-09 on the live deployed build at
  // 375x812, BEFORE this gate: 629 KB across 47 JavaScript files fetched
  // ahead of sign-in, with first contentful paint at 2484ms. The warm now
  // begins only at store.authState === 'authed'. The post-fix figure is to be
  // filled in from the orchestrator's build and re-measurement — do not
  // restate a byte budget here without the measurement that produced it.
  //
  // The fetches go out a few at a time rather than all at once: 30-odd
  // speculative chunks on one pipe is the same pipe the dashboard's own
  // Firestore reads are on, and on LTE the operator's data loses that race.
  const WARM_BATCH = 3;
  function warmable() {
    // Android/Chrome only — navigator.connection does not exist on iOS
    // Safari, so this is a bonus, never the fix. The serial pump above is
    // what actually protects the phone this app is written for.
    const c = typeof navigator !== 'undefined' ? navigator.connection : null;
    if (c?.saveData) return false;
    if (/2g/.test(c?.effectiveType || '')) return false;
    return true;
  }
  // One routeVersion bump per group (not per chunk) — each bump re-resolves
  // Page and re-runs the LastPage effect. Per-chunk failures are swallowed:
  // the on-demand loader below retries with real handling when the route is
  // actually visited.
  async function warm(paths) {
    for (let i = 0; i < paths.length; i += WARM_BATCH) {
      await Promise.all(paths.slice(i, i + WARM_BATCH).map(p => LAZY_ROUTES[p]?.()
        .then(m => { loadedRoutes.set(p, m.default); })
        .catch(() => {})));
    }
    routeVersion++;
  }
  function startWarm() {
    if (!warmable()) return;
    const hot = ['/jobs', '/calendar', '/comms', '/invoices'];
    const rest = Object.keys(LAZY_ROUTES).filter(p => !hot.includes(p));
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1200));
    idle(() => {
      warm(hot);
      idle(() => {
        warm(rest);
        // Drills last — window.__warmDrills is registered by DrillsHost,
        // which lives inside AuthedRoot; `?.` keeps a not-yet-mounted host a
        // silent no-op, exactly as it was when the host was eager.
        idle(() => { window.__warmDrills?.(); });
      });
    });
  }
  // One shot for the life of the tab: a sign-out/sign-in swap must not
  // re-run it.
  let warmed = false;
  $effect(() => {
    if (store.authState !== 'authed' || warmed) return;
    warmed = true;
    untrack(startWarm);
  });

  // Track which Firestore-auth UID we currently have live subscriptions
  // for. Restart on user change (sign in/out/swap user) so stale auth
  // contexts don't keep listeners returning "Missing or insufficient
  // permissions" against the new identity.
  let subscribedUid = null;
  let stopShareDomain = () => {};
  let notifierStarted = false;

  onMount(() => {
    // Admin escape hatch — exposes the store module on window for occasional
    // one-off ops scripts from the dev console (creating a client via PDF
    // import, bulk patches, etc.). Read-only by access pattern — the store
    // itself enforces permissions via patchData → Firestore rules.
    if (typeof window !== 'undefined') {
      window.cwc = { ...storeMod, store };
    }
    // ─── Sandbox: no login. Inject a synthetic owner + load seed, skip the
    // Firebase auth watcher and all live (Firestore/SMS) subscriptions. Prod
    // builds compile DEMO to a literal false, so this branch is stripped. ───
    if (DEMO) {
      setCurrentUser(DEMO_USER);
      startSubscription();
      return;
    }
    const unwatch = watchAuth((user) => {
      setCurrentUser(user);
      // This device belongs to someone in a business (owner, office, crew):
      // when they open a customer link here — checking what they just sent —
      // it is not the customer opening it (PublicApp skips the "opened" ping).
      // Not an auth signal; nothing but that ping reads it.
      if (user && user.org) { try { localStorage.setItem('cd:staffDevice', '1'); } catch { /* storage off */ } }
      const newUid = user ? user.uid : null;
      // Re-subscribe when the person OR their business changes — a fresh
      // signup's token gains its business a beat after the first sign-in.
      const newKey = user ? `${user.uid}|${user.org || ''}` : null;
      if (newKey !== subscribedUid) {
        stopShareDomain();
        setCustomerShareHost('');
        stopShareDomain = user?.org ? onSnapshot(doc(db, 'orgs', user.org), (snapshot) => {
          const domain = snapshot.get('customerShareDomain');
          setCustomerShareHost(domain?.active === true ? domain.host : '');
        }, () => setCustomerShareHost('')) : () => {};
        // Tear down whatever's running.
        if (subscribedUid) {
          stopSubscription();
          // Stops threads, the active thread's messages, the staged-reminder
          // listener AND the email listener — one teardown for every comms
          // subscription, so email cannot outlive the identity that opened it.
          stopThreadsSubscription();
          // The notifier holds an effect root, two window listeners and a
          // per-identity seen map. Leaving it running across a user swap
          // graded the next person's inbox against the last one's history.
          stopInboundNotifier();
          notifierStarted = false;
        }
        subscribedUid = newKey;
        if (newUid) startSubscription();
        // Conversations, email and the notifier all live under the business;
        // a login with no business yet has none to open.
        if (newUid && user.org) {
          startThreadsSubscription();
          // Email is a live source of its own, not a Comms-route detail. It
          // was started only when Comms mounted, so the chrome's email badge
          // and the inbound notifier's email watcher both read an empty
          // array until somebody opened the hub — which is exactly the mail
          // nobody had noticed yet.
          startEmailSubscription();
          if (!notifierStarted) {
            startInboundNotifier();
            notifierStarted = true;
          }
        }
      }
    });
    return () => {
      unwatch();
      stopShareDomain();
      setCustomerShareHost('');
    };
  });

  // A brand-new signup can land a beat before its token carries the business.
  // Pull a fresh token; the auth watcher above takes it from there.
  async function recheckMembership() {
    try {
      await refreshMembership();
    } catch (e) {
      console.warn('[app] membership recheck failed', e);
    }
  }

  // The last successfully-rendered page — shown (frozen) while the next
  // route's chunk streams in, so navigation never flashes a skeleton.
  let LastPage = $state(null);
  $effect(() => { const p = Page(); if (p) LastPage = p; });

  // Page resolution. Lazy routes resolve through loadedRoutes (populated on
  // demand below); NotFound is the only page that is always here, because a
  // 404 must be able to render when nothing else can.
  const Page = $derived(() => {
    routeVersion; // dep — re-resolve when a chunk lands
    const p = route.pathname;
    if (loadedRoutes.has(p)) return loadedRoutes.get(p);
    if (LAZY_ROUTES[p]) return null;      // chunk still loading
    return NotFound;
  });
  const PageComponent = $derived(Page());

  // Kick off the chunk load for the current route if it isn't in yet.
  // Gated on a resolved, signed-in viewer: every route below is an authed
  // surface, so fetching one while auth is still 'loading' spends a phone's
  // bandwidth on a page a signed-out visitor will never be shown.
  // `stale` guards the two side effects that must NOT fire for a route the
  // user already navigated away from: clearing the progress bar (which
  // belongs to whatever route is loading NOW) and — far worse — the
  // one-shot location.reload() heal, which would yank the page out from
  // under the user because a chunk they abandoned failed in the background.
  $effect(() => {
    if (store.authState !== 'authed') return;
    const p = route.pathname;
    routeRetry;   // dep — a manual retry re-runs the import for the same path
    if (!LAZY_ROUTES[p] || loadedRoutes.has(p)) { routeLoading = false; routeError = null; return; }
    let stale = false;
    routeLoading = true;
    routeError = null;
    LAZY_ROUTES[p]().then(m => {
      loadedRoutes.set(p, m.default);
      // The alias shares its twin's component either way.
      if (ALIASES[p]) loadedRoutes.set(ALIASES[p], m.default);
      routeVersion++;
      // Chunk loaded fine — re-arm the one-shot heal for a future deploy.
      try { sessionStorage.removeItem('chunk-reload:' + p); } catch {}
      if (stale) return;
      routeLoading = false;
      routeError = null;
    }).catch((e) => {
      console.error('[router] route chunk failed to load', p, e);
      if (stale) return;
      routeLoading = false;
      // A deploy can invalidate old chunk URLs mid-session — a reload picks
      // up the fresh manifest and heals it. ONE attempt per route: if the
      // reload didn't fix it (offline, misdeploy), every retry fails the
      // same way — don't reload forever.
      if (/Failed to fetch dynamically imported module|import/.test(String(e))) {
        try {
          const key = 'chunk-reload:' + p;
          if (sessionStorage.getItem(key) !== '1') {
            sessionStorage.setItem(key, '1');
            location.reload();
            return;   // the page is going away; don't also paint an error
          }
        } catch {}
      }
      // The heal has had its one shot. Everything past here is the honest
      // path: the tap did something, it failed, and the user is told which
      // failure it was. Without this the reload was the ONLY feedback — a
      // page that flickered and left them exactly where they started, or (on
      // a cold deep link, where there is no previous page to fall back to) a
      // skeleton that never resolved.
      routeError = { path: p, offline: !isOnline() };
    });
    return () => { stale = true; };
  });

  // NOTE: the public `?share=bundle_<clientId>` proposal page is handled at
  // the entry (main.js → PublicApp.svelte), NOT here — so a customer never
  // downloads this admin bundle. This root only ever renders the authed app.
</script>

{#if store.authState === 'loading'}
  <div class="boot-splash"><DashboardSkeleton /></div>
{:else if store.authState === 'unauthed'}
  <LoginScreen />
  <Toaster />
{:else if route.pathname === '/platform'}
  <!-- The CrewDocket team's view of every business. Outside the business
       shell on purpose: the people who run CrewDocket may have no business of
       their own. The callable behind it is the gate (functions/platform-fns.js). -->
  {#await import('./routes/Platform.svelte')}
    <div class="boot-splash"><DashboardSkeleton /></div>
  {:then M}
    <M.default />
  {/await}
  <Toaster />
{:else}
  <!-- AUTHED. There is no path from here back to the login screen: while the
       chunk is in flight the operator sees the same skeleton a cold boot
       shows, and if it never arrives they get a retry — never a sign-in card
       in front of somebody who is already signed in. -->
  {#key rootRetry}
    {#await loadAuthedRoot()}
      <div class="boot-splash"><DashboardSkeleton /></div>
    {:then M}
      <M.default demo={DEMO} {page} />
      {#if store.loadState === 'loading' && route.pathname !== '/join' && route.pathname !== '/signup'}
        <!-- ONE loading screen. The app frame mounts underneath (so it's ready
             the instant data lands) but stays covered by the same splash the
             cold boot showed — no second "Loading your data" inside the frame. -->
        <div class="boot-splash boot-cover" aria-busy="true"><DashboardSkeleton /></div>
      {/if}
    {:catch}
      <div class="error-state">
        {#if !isOnline()}
          <h3>You're offline</h3>
          <p>The app's code hasn't finished downloading to this phone yet, so it needs a connection to open.</p>
        {:else}
          <h3>Couldn't open the app</h3>
          <p>Its code didn't finish loading. Try again in a moment.</p>
        {/if}
        <button onclick={retryRoot}>Try again</button>
      </div>
    {/await}
  {/key}
  <Toaster />
{/if}

<!-- The page itself, declared HERE so route resolution, the progress bar and
     the two error surfaces stay with the router that owns them. AuthedRoot
     renders it inside Shell. -->
{#snippet page()}
  {#if route.pathname === '/join' || route.pathname === '/signup'}
    <!-- A join/signup link opened on a phone that is already signed in.
         Rare, so it loads when it's needed rather than before sign-in. -->
    {#await import('./lib/SignedInDoor.svelte') then m}
      <m.default which={route.pathname} />
    {/await}
  {:else if store.loadState === 'loading'}
    <DashboardSkeleton />
  {:else if store.loadState === 'no-org'}
    <!-- Signed in, but the login belongs to no business: removed from a team,
         or a brand-new signup whose token hasn't caught up yet. -->
    <div class="error-state">
      <h3>This sign-in isn't connected to a business</h3>
      <p>If you just signed up, check again in a moment. If you were removed from a team, ask the owner for a new code.</p>
      <button onclick={recheckMembership}>Check again</button>
      <button onclick={() => fbSignOut()}>Sign out</button>
    </div>
  {:else if store.loadState === 'error'}
    <div class="error-state">
      <h3>Couldn't load data</h3>
      <p>{store.error?.message || String(store.error)}</p>
      <button onclick={() => location.reload()}>Try again</button>
    </div>
  {:else}
    {#if PageComponent}
      <PageComponent />
    {:else if routeError && routeError.path === route.pathname}
      <!-- This page's code never arrived and the one-shot reload heal is
           spent. Say so HERE, where they're looking, instead of silently
           parking them back on the page they tried to leave. -->
      <div class="error-state">
        {#if routeError.offline}
          <h3>You're offline</h3>
          <p>This page hasn't been downloaded to your phone yet, so it needs a connection to open. Everything already loaded still works.</p>
        {:else}
          <h3>Couldn't open this page</h3>
          <p>Its code didn't finish loading. Try again in a moment.</p>
        {/if}
        <button onclick={retryRoute}>Try again</button>
      </div>
    {:else if LastPage}
      <!-- Chunk in flight: keep the page you were on under a thin progress
           bar instead of flashing a skeleton — no layout blowout, no jank.
           (Rare anyway: everything preloads on idle within seconds.) -->
      <LastPage />
    {:else}
      <DashboardSkeleton />
    {/if}
    {#if routeLoading}
      <div class="route-progress" aria-hidden="true"></div>
    {/if}
  {/if}
{/snippet}

<style>
  .boot-cover { position: fixed; inset: 0; z-index: 4000; background: var(--bg, #f8fafc); overflow: hidden; }
  /* Thin indeterminate bar under the topbar while a route chunk streams. */
  .route-progress {
    position: fixed;
    top: 0; left: 0; right: 0;
    height: 2px;
    z-index: 9999;
    background: linear-gradient(90deg, transparent, var(--cwc-cobalt-2), transparent);
    background-size: 40% 100%;
    background-repeat: no-repeat;
    animation: routeSlide 0.9s ease-in-out infinite;
    pointer-events: none;
  }
  @keyframes routeSlide {
    0%   { background-position: -40% 0; }
    100% { background-position: 140% 0; }
  }

  .error-state {
    text-align: center;
    padding: var(--s-9) var(--s-4);
    background: rgba(248, 113, 113, 0.06);
    border: 1px solid rgba(248, 113, 113, 0.20);
    border-radius: var(--r-xl);
    margin-top: var(--s-5);
  }
  .error-state h3 { color: var(--negative); margin-bottom: var(--s-2); }
  .error-state p  { color: var(--ink-2); margin-bottom: var(--s-4); }
  .error-state button {
    background: rgba(248, 113, 113, 0.15);
    border: 1px solid rgba(248, 113, 113, 0.40);
    color: var(--negative);
    padding: 10px 18px;
    border-radius: var(--r-md);
    font-weight: 600;
    font-size: var(--t-sm);
    cursor: pointer;
  }
  .error-state button:hover { background: rgba(248, 113, 113, 0.25); }

  /* The sandbox marker used to be a floating amber pill down here — a second
     piece of chrome, in a colour the design language does not have, hovering
     over the tab bar it had to be hand-lifted above. Shell owns it now
     (`demo` prop): one "Sandbox" chip in the chrome, no fixed layer, no
     clearance formula to keep in sync with the bar's height. */
</style>
