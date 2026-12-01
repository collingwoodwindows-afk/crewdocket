// CWC Pro — service worker. Scoped to the site root (v2 lives at / now).
//
// ─── THE CONTRACT ─────────────────────────────────────────────────────
// 1. The SHELL is network-first for manifest, icons and sub-resource
//    requests. A deploy MUST land — Sam kept seeing yesterday's skin back
//    when the whole file was stale-while-revalidate.
//    THE ONE EXCEPTION, and it is written here rather than buried: a
//    DOCUMENT NAVIGATION answers from cache immediately when we hold one,
//    and the network refresh lands in the cache for the next launch. See
//    shellNetworkFirst(). Measured 2026-09-09 on a repeat launch with a
//    warm worker: deliveryType "cache", transferSize 0, workerStart 1 ms —
//    and responseStart 293 ms, because the network won a race for bytes
//    already on disk. Freshness did not move to nowhere; it moved to the
//    update pill, which is posted from activate() below and rendered by
//    the app. A new sw.js is still checked on every navigation, installs,
//    sweeps the old cache and posts CWC_SW_UPDATED, so the crew is TOLD a
//    new build is ready instead of silently running yesterday's.
// 2. Hashed /assets/* are cache-first + immutable. New builds mint new
//    hashes, so cache-first can never serve stale code; the whole cache
//    is keyed on VERSION and swept on activate.
// 3. respondWith() is ALWAYS handed a real Response. Every path through
//    this file returns a Response object — `caches.match()` resolving to
//    undefined inside respondWith throws a TypeError and the crew gets
//    the browser's error page instead of ours. That is the single worst
//    failure mode a field SW has, so it is closed by construction here:
//    the shell path ends at offlineDocument(), the asset path ends at a
//    synthesized 504.
// 4. Install is TOLERANT. One 404 or one flaky precache request must
//    never fail install — a SW that never installs means no offline
//    shell at all, forever.
//
// ─── WHAT WE NEVER TOUCH ──────────────────────────────────────────────
//   - cross-origin anything (Firestore, Identity Toolkit)
//     NOTE: Google Fonts used to be the headline entry on this line, and it
//     was the reason an installed PWA on a no-signal driveway rendered the
//     whole product in the system fallback permanently — a SW can only cache
//     same-origin, so a rented typeface can never be offline. The typeface is
//     self-hosted now (/fonts/*.woff2) and precached below. This app makes no
//     font request to any other origin.
//   - every non-GET (Firestore writes, Twilio sends)
//   - /__/*      Firebase Hosting's reserved auth endpoints, same-origin:
//                /__/auth/handler, /__/firebase/init.js. Auth state MUST
//                come off the wire, always.
//   - /legacy/*, /dist/*, /cwc-*.js  the old app owns its own caching
//   - /sw.js, /version.json          never serve a cached updater
//   - ?share=…   customer invoice/quote links. Those must be live, and
//                index.html's sync shim redirects them to /legacy/ before
//                we would ever see them again.

const VERSION = 'cwc-2026-10-13-231';
const CACHE = VERSION;

// How long a shell request waits on the wire before we answer from cache
// instead. See shellNetworkFirst() — this is the ONE bar case, not the no
// bars case, and it was the difference between the app opening and the app
// appearing to be broken.
const SHELL_NET_TIMEOUT_MS = 3500;

// ─── INSTALL WAITS FOR THE APP TO FINISH OPENING ──────────────────────
// Registration is scheduled from index.html on `load`, which measured at
// 1989 ms on 2026-09-09 — and the app's own boot fetches were still in
// flight until 2794 ms. So install's precache loops were opening dozens of
// connections directly on top of the fetches the human is actually waiting
// for. On broadband that is invisible; on one bar of rural LTE they share
// the same pipe and the app opens slower because it is saving itself.
// Nothing here is urgent: a precache that lands a second and a half later
// is a precache that lands. The shell loop above it is NOT delayed — that
// one is small, and it is the thing a no-signal launch needs most.
const PRECACHE_DEFER_MS = 1500;

// ─── HOW DEEP THE PRECACHE WALK GOES, AND WHY IT STOPS ────────────────
// The walk follows `__vite__mapDeps` tables, and it follows them TWO
// levels: the chunks the shell's tags name, then the chunks those tables
// name. Two and not one because when the app's own root moves behind a
// dynamic import — the auth boundary split — its chunk is not named by any
// tag and not listed in any entry table either, so a one-level walk leaves
// an offline crew phone booting a shell with no app inside it. Two and not
// unlimited because the third level IS the route catalogue.
//
// EVERY TABLE IS BOUNDED, AND THE BOUND IS THE WHOLE POINT. Measured
// 2026-09-09: the entry chunk's table is 21 entries, and the App chunk's is
// 116 entries / 3.5 MB raw, because App lists all 103 lazy ROUTE chunks.
// Precaching those on every deploy would spend a crew member's metered
// rural data on screens they never open — routes stay cache-on-first-visit,
// which is what assetCacheFirst already does. So each table is counted
// BEFORE a byte is fetched: a handful of new files means a boot-critical
// closure and it is taken whole; a catalogue means route chunks and it is
// declined whole. Judging a table by its size rather than by the names in
// it is what keeps this true across any re-split of the app.
const DEP_TABLE_MAX_NEW = 24;

// Precache = the minimum a cold, no-signal launch needs to paint.
// Icons are best-effort; the app boots fine without them.
//
// ─── /v2/ IS A SHELL TOO ──────────────────────────────────────────────
// isShellPath() has always treated /v2/ and /v2/index.html as shells, and
// firebase.json serves a full second copy of the app there, but neither was
// precached. Crew phones that installed from /v2/ (the original install URL)
// therefore had NO offline shell at all — the one population most likely to
// be on a driveway with no signal. Both entry points are cached now.
const PRECACHE = [
  '/',
  '/index.html',
  '/v2/',
  '/v2/index.html',
  '/manifest.json',
  '/icon-192.svg',
  '/icon-512.svg',
  // The PNG face of the installed app. The push icon and badge are cached
  // with the rest because a notification that arrives with no signal still
  // has to draw: a push handler cannot fetch, and an uncached icon path
  // renders as the browser's own generic bell on the crew's lock screen.
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-192-maskable.png',
  '/icon-512-maskable.png',
  '/badge-96.png',
];

// ─── THE TYPEFACE IS PART OF THE OFFLINE SHELL ────────────────────────
// A service worker can only cache same-origin, so for as long as Geist came
// from fonts.googleapis.com an installed app on a driveway with no signal
// rendered the ENTIRE product in Segoe UI / SF — permanently, not for a
// beat — with every tracking value in app.css still tuned for Geist's
// advance widths. That is the single largest offline-quality defect this
// file could fix, and it is fixed by these eight lines.
//
// Eight and not four because the app is served from TWO roots: `/` and the
// legacy `/v2/` install path, and vite emits a full copy of public/ under
// each. Whether the v2 shell ends up naming `/fonts/…` or `/v2/fonts/…`
// depends on vite's public-asset base rewriting, so BOTH are listed and
// install is tolerant of whichever set 404s. 84 KB per root.
//
// Filenames carry the upstream font version (v5 / v6), so these are
// immutable by construction: a future Geist release lands on a new path and
// can never collide with a cached copy of the old one.
const FONT_PRECACHE = [
  '/fonts/instrument-sans-v4-latin.woff2',
  '/fonts/instrument-sans-v4-latin-ext.woff2',
  '/fonts/geist-mono-v6-latin.woff2',
  '/fonts/geist-mono-v6-latin-ext.woff2',
  '/v2/fonts/instrument-sans-v4-latin.woff2',
  '/v2/fonts/instrument-sans-v4-latin-ext.woff2',
  '/v2/fonts/geist-mono-v6-latin.woff2',
  '/v2/fonts/geist-mono-v6-latin-ext.woff2',
];

// ─── WHY THE SHELL ALONE WAS NOT ENOUGH ───────────────────────────────
// A cached index.html without its JS is a blank screen with a spinner.
// Every deploy mints new asset hashes, activate() sweeps the previous
// cache, and the ONLY thing that ever refilled /assets/* was a user
// happening to load each route while online. So the reliable end state on
// a crew phone was: shell cached, code gone. Offline, assetCacheFirst
// then synthesizes a 504 for every chunk and main.js declines to reload
// because navigator.onLine is false — the crew reads "CWC Pro can't reach
// the network" while holding a fully installed app.
//
// Fix: at install, read each shell we just cached, pull the URLs it
// actually boots from — the entry <script type="module">, every
// <link rel="modulepreload">, and every <link rel="stylesheet"> — and
// cache those too. The build stamps those tags, so this always matches
// the deploy it shipped with and needs no manifest of its own.
// Regex rather than DOMParser: a service worker has no DOM.
const BOOT_TAG_RE = /(?:<script[^>]+src="([^"]+)"|<link[^>]+href="([^"]+)"[^>]*rel="(?:modulepreload|stylesheet)"|<link[^>]+rel="(?:modulepreload|stylesheet)"[^>]*href="([^"]+)")/gi;

function bootAssetsFrom(html, shellPath) {
  const out = new Set();
  let m;
  BOOT_TAG_RE.lastIndex = 0;
  while ((m = BOOT_TAG_RE.exec(html))) {
    const raw = m[1] || m[2] || m[3];
    if (!raw) continue;
    let url;
    try { url = new URL(raw, new URL(shellPath, self.location.origin)); }
    catch (err) { continue; }
    if (url.origin !== self.location.origin) continue;   // never a CDN
    if (!isAssetPath(url.pathname)) continue;            // only hashed bundles
    out.add(url.pathname);
  }
  return [...out];
}

// ─── THE SHELL NAMES THREE FILES. THE APP IS THE OTHER NINETEEN ───────
// bootAssetsFrom() above caches what the HTML TAGS name. Measured against the
// real built bundle, that is exactly three files — the entry chunk, the svelte
// chunk, and the entry stylesheet — and they are enough to PAINT and nothing
// more. Every line of the actual product sits behind main.js's
// `import('./App.svelte')`, and a dynamic import is not a tag, so nothing above
// has ever seen it. Same for `firebase`, for `store`, and for App's own
// stylesheet, which is 218 KB of the app's entire appearance.
//
// So the end state on a crew phone was: shell cached, three files cached, the
// app itself absent. Offline, assetCacheFirst synthesizes a 504 for App.js, the
// dynamic import rejects, main.js's handleBootFailure sees navigator.onLine
// false, skips its heal-reload, and paints "can't reach the network" — on a
// phone holding a complete, installed PWA. That is the third time this file has
// shipped an offline story with a hole in it, and it is the same hole as the
// first two, one layer further down.
//
// Vite already emits the answer. Every entry chunk carries a `__vite__mapDeps`
// table — the exact JS *and CSS* its dynamic imports need, written by the
// bundler, so it always matches the deploy it shipped with and needs no
// manifest of its own. We read it out of the entry we just cached, exactly as
// the tag pass reads the shell we just cached.
//
// RESOLVED AGAINST THE SHELL'S DIRECTORY, not the origin root: the table stores
// paths relative to the build's `base`, so the root build's "assets/App-x.js"
// is /assets/App-x.js and the /v2/ copy's is /v2/assets/App-x.js. Verified —
// both trees emit the same relative form and only the base differs.
//
// RECURSED EXACTLY ONE LEVEL, AND ONLY WHEN THAT LEVEL IS SMALL. App.js
// carries its own table listing all 103 lazy route chunks — measured 116
// entries / 3.5 MB raw on 2026-09-09 — and precaching every route on every
// deploy would spend a crew member's metered rural data on screens they never
// open. But when the app's ROOT moves behind a dynamic import of its own, that
// root is only reachable one level down, and not walking it means a cached
// shell with no app inside it. So pass 3 in install() takes that level whole if
// it is a handful and declines it whole if it is a catalogue: DEP_TABLE_MAX_NEW.
// Routes stay cache-on-first-visit, which is what assetCacheFirst already does.
function depTableFrom(js, shellPath) {
  const at = js.indexOf('__vite__mapDeps');
  if (at < 0) return [];
  // The table is a flat array of quoted strings with no nested brackets, so the
  // first ']' after the first '[' closes it. Parsed rather than regexed for the
  // contents, and every failure returns [] — a missing dep table must cost a
  // network fetch later, never an install.
  const open = js.indexOf('[', at);
  if (open < 0) return [];
  const close = js.indexOf(']', open);
  if (close < 0) return [];
  let rows;
  try { rows = JSON.parse(js.slice(open, close + 1)); }
  catch (err) { return []; }
  if (!Array.isArray(rows)) return [];

  const base = new URL(shellPath, self.location.origin);
  const out = new Set();
  for (const raw of rows) {
    if (typeof raw !== 'string' || !raw) continue;
    let url;
    try { url = new URL(raw, base); } catch (err) { continue; }
    if (url.origin !== self.location.origin) continue;
    if (!isAssetPath(url.pathname)) continue;
    out.add(url.pathname);
  }
  return [...out];
}

// ─── THE CUSTOMER BRANCH IS NOT THE CREW'S SHELL ──────────────────────
// The entry's dep table carries BOTH branches of main.js: the admin/crew
// app, and the `?share=` customer document renderers. Measured 2026-09-09
// the second branch is 165,000 B raw — PublicApp, QuotePublic,
// InvoicePublic and their three stylesheets — fetched at install on every
// deploy, on every crew phone, for a screen an admin session never renders.
//
// It costs a customer nothing to drop them. An offline customer still needs
// the share DOCUMENT out of Firestore, which is a network read whatever is
// cached, so a precached PublicApp alone never rendered anybody's invoice.
// assetCacheFirst backfills all three on the first real share-link visit.
//
// Names, not hashes: these are SOURCE component names the build stamps into
// its chunk filenames, so they survive every rehash. vite.config.js's boot
// preload plugin excludes the same three for the same reason.
const CUSTOMER_BRANCH = ['PublicApp', 'QuotePublic', 'InvoicePublic'];

function isCustomerBranchAsset(path) {
  const base = path.split('/').pop();
  return CUSTOMER_BRANCH.some((n) => base === n || base.startsWith(n + '-') || base.startsWith(n + '.'));
}

// ─── Path classification ──────────────────────────────────────────────
// `/v2/` is still served (firebase.json rewrites /v2/** and the build emits
// a full copy there) and some crew phones installed from that URL before the
// app moved to the root. Both entry points get the same offline treatment.

function isShellPath(p) {
  return p === '/' || p === '/index.html' ||
         p === '/v2' || p === '/v2/' || p === '/v2/index.html';
}

function isAssetPath(p) {
  return p.startsWith('/assets/') || p.startsWith('/v2/assets/');
}

// Self-hosted typeface. Treated like a hashed asset rather than like the
// shell: the version lives in the filename, so the file at a given path never
// changes and cache-first is always correct.
function isFontPath(p) {
  return /^\/(?:v2\/)?fonts\/[^/]+\.woff2$/.test(p);
}

// The icon set, under either root: vite copies public/ into every outDir, so
// the same file answers at /icon-192.png and /v2/icon-192.png.
function isIconPath(p) {
  return /^\/(?:v2\/)?(?:apple-touch-icon|icon-192|icon-512|icon-192-maskable|icon-512-maskable|badge-96)\.(?:png|svg)$/.test(p);
}

function isOwnedPath(p) {
  return isShellPath(p) || isAssetPath(p) || isFontPath(p) ||
         p === '/manifest.json' || p === '/v2/manifest.json' ||
         isIconPath(p);
}

// Explicit denylist, checked BEFORE the allowlist. Belt and braces: if the
// allowlist ever widens, these still can't be intercepted.
function isNeverIntercepted(p) {
  return p.startsWith('/__/') ||        // Firebase Auth + init — live only
         p.startsWith('/legacy/') ||
         p.startsWith('/dist/') ||
         p === '/sw.js' ||
         p === '/version.json';
}

// The index that backs a given path, so a /v2/ install falls back to the
// /v2/ shell and a root install falls back to the root shell.
function indexFor(p) {
  return p.startsWith('/v2') ? '/v2/index.html' : '/index.html';
}

// Only store responses we are certain are ours. `type === 'basic'` means
// same-origin and non-opaque; `redirected` catches a captive-portal splash
// bouncing us somewhere else — caching that would pin a hotel wifi login
// page in place of the app until the next version bump.
function isStorable(res) {
  return !!res && res.ok && res.type === 'basic' && !res.redirected;
}

// ─── Install ──────────────────────────────────────────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Deliberately NOT cache.addAll(): addAll is all-or-nothing, so a single
    // 404 or one dropped packet aborts install and leaves the crew with no
    // offline shell. Each entry stands or falls on its own.
    const shellHtml = new Map();   // shellPath -> html, for the boot-asset pass
    await Promise.all(PRECACHE.map(async (path) => {
      try {
        // cache: 'reload' bypasses the HTTP cache so we can never precache
        // yesterday's index.html on top of a fresh deploy.
        const res = await fetch(new Request(path, { cache: 'reload' }));
        if (!isStorable(res)) return;
        // Read the body BEFORE caching: a Response body can only be consumed
        // once, so clone for the cache and keep the text for parsing.
        if (isShellPath(path)) {
          try { shellHtml.set(path, await res.clone().text()); } catch (err) { /* parse is best-effort */ }
        }
        await cache.put(path, res);
      } catch (err) {
        // Swallowed on purpose. Runtime caching backfills on the first
        // successful load of each path.
      }
    }));

    // Now cache the code each shell boots from, plus the typeface. Best-effort
    // and per-asset, for the same reason the shell loop is: one 404 or one
    // dropped packet must never fail install, because a SW that never installs
    // means no offline app at all. Missing a chunk here costs a network fetch
    // later; failing install costs the whole offline story. The fonts ride in
    // this loop rather than PRECACHE: only one of the two font roots is ever
    // referenced by a given shell, and if the /v2/ copy wasn't rebuilt this
    // deploy its four paths 404 — which this loop shrugs off and PRECACHE's
    // `cache: 'reload'` fetches would only make more expensive.
    const bootAssets = new Set(FONT_PRECACHE);
    const entries = [];              // entry chunks, for the dep-table pass
    for (const [shellPath, html] of shellHtml) {
      for (const asset of bootAssetsFrom(html, shellPath)) {
        bootAssets.add(asset);
        // The entry chunk is the one that carries __vite__mapDeps. Its own
        // stylesheet and the svelte chunk do not, and reading them costs a
        // pointless text decode of 54 KB.
        if (asset.endsWith('.js')) entries.push([shellPath, asset]);
      }
    }

    const fetchInto = async (path) => {
      // Already-hashed and immutable, so the HTTP cache is safe to reuse here —
      // no 'reload'. This is the same file the shell just named. Returns the
      // body text for anything we need to read, null for everything else.
      // Only JS bodies are ever read — decoding a 21 KB woff2 as text would
      // cost a real allocation on a phone to produce a string nobody looks at.
      const wantText = path.endsWith('.js');
      try {
        const hit = await cache.match(path);
        if (hit) return wantText ? await hit.clone().text().catch(() => null) : null;
        const res = await fetch(path);
        if (!isStorable(res)) return null;
        // Read BEFORE caching — a body is consumable once.
        const text = wantText ? await res.clone().text().catch(() => null) : null;
        await cache.put(path, res);
        return text;
      } catch (err) {
        // backfilled by assetCacheFirst on first online load
        return null;
      }
    };

    // Nothing below this line is urgent, and all of it competes with the boot
    // fetches of the page that just registered us. See PRECACHE_DEFER_MS.
    await new Promise((resolve) => setTimeout(resolve, PRECACHE_DEFER_MS));

    // Pass 1 — everything the shells' TAGS name, plus the typeface.
    const entryText = new Map();
    await Promise.all([...bootAssets].map(async (path) => {
      const text = await fetchInto(path);
      if (text) entryText.set(path, text);
    }));

    // Passes 2 and 3 are ONE walk run twice, because they do the same job at
    // two depths and a second copy of it would be a second thing to keep
    // honest. Each source is [shellPath, assetPath, jsText]; the shell rides
    // along so a /v2/ install resolves its next level against /v2/ too.
    //
    // A table that would add more than DEP_TABLE_MAX_NEW files is declined
    // WHOLE and before anything is fetched — that is the route catalogue, not
    // the shell. Everything taken is fetched with the same per-asset tolerance
    // as pass 1: one 404 must never fail install.
    const walked = new Set(bootAssets);
    const walkLevel = async (sources) => {
      const next = new Map();          // assetPath -> shellPath
      for (const [shellPath, , text] of sources) {
        const table = depTableFrom(text, shellPath).filter(
          (dep) => !walked.has(dep) && !next.has(dep) && !isCustomerBranchAsset(dep)
        );
        if (table.length > DEP_TABLE_MAX_NEW) continue;
        for (const dep of table) next.set(dep, shellPath);
      }
      const out = [];
      await Promise.all([...next].map(async ([path, shellPath]) => {
        walked.add(path);
        const text = await fetchInto(path);
        if (text) out.push([shellPath, path, text]);
      }));
      return out;
    };

    // Pass 2 — everything the tagged chunks' DYNAMIC imports name, minus the
    // customer branch. This is the app itself: App.js, firebase, the store, and
    // App's stylesheet. Without it the cache holds a shell that paints a boot
    // dot and then fails.
    const tagged = [];
    for (const [shellPath, entryPath] of entries) {
      const text = entryText.get(entryPath);
      if (text) tagged.push([shellPath, entryPath, text]);
    }
    const level2 = await walkLevel(tagged);

    // Pass 3 — one level deeper, for an app root that is itself behind a
    // dynamic import. See DEP_TABLE_MAX_NEW.
    await walkLevel(level2);

    await self.skipWaiting();
  })());
});

// ─── Activate ─────────────────────────────────────────────────────────
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // Only sweep OUR caches — never touch a cache belonging to the legacy
    // app or anything else living on this origin.
    const stale = keys.filter((k) => k !== CACHE && k.startsWith('cwc-'));
    await Promise.all(stale.map((k) => caches.delete(k)));
    await self.clients.claim();

    // If we swept something, this is an UPDATE, not a first install: there
    // are open windows still running the previous build's JS whose lazy
    // chunks were just deleted from hosting. Tell them, so the app can offer
    // a calm "update ready" instead of ambushing the user with a surprise
    // reload the moment they open a route.
    // ONE-TIME RESCUE. Builds before Dec 1 shipped with VERSION frozen at
    // 'cwc-2026-10-13-231' and page code that never reloads itself, so phones
    // holding one stayed on the old look. If that cache is what we swept,
    // reload those windows from here; their own code can't.
    if (stale.includes('cwc-2026-10-13-231')) {
      const windows = await self.clients.matchAll({ type: 'window' });
      for (const client of windows) { try { await client.navigate(client.url); } catch (e) { /* not ours */ } }
      return;
    }
    if (stale.length) {
      const windows = await self.clients.matchAll({ type: 'window' });
      for (const client of windows) {
        client.postMessage({ type: 'CWC_SW_UPDATED', version: VERSION });
      }
    }
  })());
});

// Lets the page trigger activation itself if skipWaiting is ever removed
// from install (e.g. if we move to a strict prompt-before-update flow).
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// ─── Server push — the app is CLOSED and something happened ───────────
// functions/index.js sendPushToOwners sends a Web Push (standard protocol,
// VAPID keys, no FCM) whose payload is shaped by functions/push-core.js:
// { title, body, category, data: { id, url } }. This handler's ONLY job is
// to put that on the notification shade — grading, category filtering and
// quiet hours all happened server-side, because no page exists to decide
// anything here.
//
// DEFENSIVE BY CONTRACT: a push event is the one entry point in this file
// that runs with no app alive to notice a throw, and a subscription with
// userVisibleOnly (ours) that receives a push and shows NOTHING earns the
// browser's punishment (Chrome shows "this site has been updated in the
// background" and eventually revokes). So every malformed payload — bad
// JSON, missing fields, a non-object — degrades to a generic "New activity"
// notification, and nothing in here is allowed to reject the waitUntil.
//
// data.id rides through UNTOUCHED into the notification's data: it speaks
// notify.js's id vocabulary ('thread:<id>', 'lead:<id>'), which is exactly
// what the notificationclick handler below posts back through the frozen
// 'CWC_NOTIFICATION_CLICK' protocol — so a tap on a server push deep-links
// through the same door as a tap on an in-app one, with zero changes below.
self.addEventListener('push', (event) => {
  let p = null;
  try { p = event.data ? event.data.json() : null; } catch (err) { p = null; }
  if (!p || typeof p !== 'object') p = {};
  const d = (p.data && typeof p.data === 'object') ? p.data : {};

  const title = (typeof p.title === 'string' && p.title.trim()) ? p.title.trim() : 'New activity';
  const body = (typeof p.body === 'string') ? p.body : '';
  const id = (typeof d.id === 'string' && d.id) ? d.id : null;
  // Same-origin path only — the identical rule notificationclick applies at
  // click time. Validated in both places because each is reachable alone.
  let url = '/';
  if (typeof d.url === 'string' && d.url.startsWith('/') && !d.url.startsWith('//')) {
    url = d.url;
  }

  const options = {
    body: body,
    // Tagged per id, exactly as notify.js tags its own OS notifications: a
    // chatty customer replaces their row instead of stacking the tray.
    tag: 'cwc-' + (id || 'push'),
    renotify: true,
    // PNG, not SVG: no mobile browser renders an SVG notification icon, and
    // the badge is the small monochrome shape Android tints for the status
    // bar — an app icon there arrives as a grey smear.
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    data: { id: id, url: url }
  };

  event.waitUntil(
    self.registration.showNotification(title, options).catch(() => {
      // Even the fallback must not reject — see the banner above.
      return self.registration.showNotification('New activity', {}).catch(() => {});
    })
  );
});

// ─── Tapping the notification ─────────────────────────────────────────
// notify.js has listened for 'CWC_NOTIFICATION_CLICK' since it was written, and
// until now NOTHING IN THIS REPO HAS EVER SENT IT — verified by grep across
// v2/src and v2/public. The comment beside that listener says it stays inert
// "until sw.js grows a notificationclick handler". It never grew one.
//
// What that meant in the field: `new Notification()` throws on Chrome for
// Android, so the owner's phone has always taken notify.js's service-worker
// delivery path — and a notification raised through a registration does NOT
// carry the constructor's `onclick`. So the 5am buzz saying a customer reported
// damage was real, and tapping it did nothing at all. No focus, no thread, no
// app. The one channel that reaches a person who is not looking at the phone
// dead-ended on the tap.
//
// THE PROTOCOL STRING IS NOT TOUCHED. docs/crewdocket-rollout.md §7 freezes
// 'CWC_NOTIFICATION_CLICK' because an installed worker and a fresh page must
// agree on it across a deploy; this adds the missing SENDER for the string the
// receiver already expects, which is the only change that can land safely.
self.addEventListener('notificationclick', (event) => {
  const data = (event.notification && event.notification.data) || {};
  // Close first: on Android the tray row survives the tap otherwise, and a
  // notification you have already acted on sitting there reads as unhandled.
  try { event.notification.close(); } catch (err) {}

  event.waitUntil((async () => {
    // includeUncontrolled: a window opened before this worker took control is
    // still the app, and still the window the owner wants raised.
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

    const target = windows.find((c) => typeof c.focus === 'function');
    if (target) {
      // Hand the id back to the page so notify.js's runOpen() lands on exactly
      // the thread the toast would have opened. Posted to every window, because
      // the handler is registered per page and only the one holding that id
      // will act on it.
      for (const client of windows) {
        try { client.postMessage({ type: 'CWC_NOTIFICATION_CLICK', id: data.id || null }); } catch (err) {}
      }
      try { await target.focus(); } catch (err) {}
      return;
    }

    // Nothing open — the app was closed, which at 5am is the normal case.
    // Only ever a same-origin path of our own making: `data.url` comes from
    // notify.js, but a notification payload is not a place to trust a string,
    // and openWindow() will happily leave this origin.
    if (typeof self.clients.openWindow !== 'function') return;
    let path = '/';
    if (typeof data.url === 'string' && data.url.startsWith('/') && !data.url.startsWith('//')) {
      path = data.url;
    }
    try { await self.clients.openWindow(path); } catch (err) {}
  })());
});

// ─── Fetch ────────────────────────────────────────────────────────────
self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;   // unparseable — hand it straight to the network
  }

  if (url.origin !== self.location.origin) return;
  if (isNeverIntercepted(url.pathname)) return;
  if (url.search.includes('share=')) return;
  // Customer links (/s/<token>) and request forms (/r/<id>) are served by the
  // sharePage function with their own preview tags — never the cached shell,
  // and never cached AS it. Calendar feeds (/cal/<token>.ics) are the
  // calendarFeed function's.
  if (url.pathname.startsWith('/s/') || url.pathname.startsWith('/r/') || url.pathname.startsWith('/cal/')) return;

  if (isAssetPath(url.pathname) || isFontPath(url.pathname)) {
    // Fonts take the asset path, not the shell path: network-first on a
    // typeface would mean every cold launch waits on the wire for something
    // that is immutable and already in the cache, and the 504 that
    // assetCacheFirst synthesizes when a font is genuinely missing degrades
    // exactly right — the browser drops to the metric-matched fallback face
    // declared in index.html and nothing reflows.
    event.respondWith(assetCacheFirst(request));
    return;
  }

  // Any same-origin document navigation that got this far is the app. This
  // catches stray deep links too (`/jobs` typed by hand, an old bookmark):
  // hosting rewrites those to index.html online, and offline we serve the
  // cached shell — the hash router sorts out where to land either way.
  if (request.mode === 'navigate') {
    event.respondWith(shellNetworkFirst(request, url));
    return;
  }

  if (!isOwnedPath(url.pathname)) return;

  event.respondWith(shellNetworkFirst(request, url));
});

// Hashed bundles: cache-first, immutable, swept on activate.
async function assetCacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;

  try {
    const res = await fetch(request);
    if (isStorable(res)) cache.put(request, res.clone());
    return res;
  } catch (err) {
    // Nothing cached, no network. Return a REAL Response rather than letting
    // respondWith reject: a rejection surfaces as an opaque "Failed to fetch"
    // with no status, while a 504 lands cleanly in App.svelte's chunk-failure
    // handler, which does the one-shot reload heal.
    // statusText is a ByteString — any character above U+00FF makes the
    // Response constructor throw, which would reject respondWith and hand
    // the crew the browser error page. ASCII only, always.
    return new Response('', {
      status: 504,
      statusText: 'Offline asset not cached',
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}

// Manifest, icons and shell sub-resources: network-first, so a deploy lands on
// the first reload and the cache is strictly the offline answer. DOCUMENT
// NAVIGATIONS are the exception and take the cache first — see the branch
// inside, and contract item 1 at the top of this file.
// ─── ONE BAR IS THE REAL CASE, NOT ZERO ───────────────────────────────
// Total offline is easy: fetch rejects fast and the cache answers. What
// actually happens on a rural driveway or in a basement is WORSE — the handset
// stays attached to a tower with no usable data path, so the request neither
// succeeds nor fails. It hangs, for as long as the browser's own timeout, which
// is tens of seconds. `await fetch(request)` with nothing racing it meant a
// crew member with a fully populated cache stared at a blank screen for half a
// minute before the app they already have on the phone appeared. A spinner that
// never resolves is worse than an honest failure, and this was the app's
// largest source of them.
//
// So: still network-first, with a clock on it. If the wire has not answered in
// SHELL_NET_TIMEOUT_MS and we hold a cached answer, we serve the cached answer
// and let the fetch keep running to refresh the cache for next launch.
//
// THE COST, STATED PLAINLY: on a connection slow enough to blow the timeout, a
// fresh deploy lands on the SECOND launch instead of the first. That is the one
// contract at the top of this file being bent, deliberately, and only for
// people whose connection is already failing them. 3.5s is far past what a
// 5 KB no-store HTML answers in on any working link, so a healthy phone never
// reaches this path and the deploy rule holds exactly as written for it.
async function shellNetworkFirst(request, url) {
  const cache = await caches.open(CACHE);

  // What we could answer with right now. Resolved alongside the fetch rather
  // than after it, so the timeout below has something in hand the moment it
  // fires. ignoreSearch so a launch URL carrying a query (`/?utm=…`, a campaign
  // tag, an OS-appended param) still matches the cached `/`.
  const cachedPromise = cache
    .match(request, { ignoreSearch: true })
    .then((hit) => hit || cache.match(indexFor(url.pathname)))
    .catch(() => null);

  const net = fetch(request).then((res) => {
    // Only persist real shell paths. A stray deep link (`/jobs`) resolves to
    // index.html through a hosting rewrite; storing it under its own key
    // would grow one junk entry per URL anyone ever typed.
    if (isStorable(res) && isOwnedPath(url.pathname)) {
      cache.put(request, res.clone()).catch(() => {});
    }
    return res;
  });
  // Attached NOW, not later. If the timeout path returns the cached shell and
  // this fetch fails a minute afterwards, nothing is awaiting it any more — and
  // an unhandled rejection inside a service worker is invisible in the field.
  net.catch(() => {});

  const cached = await cachedPromise;

  if (cached) {
    // ─── A DOCUMENT WE ALREADY HOLD IS ANSWERED FROM DISK ─────────────────
    // Measured 2026-09-09 on a repeat launch with a warm worker: the browser
    // reported the navigation as deliveryType "cache" with transferSize 0 and
    // workerStart 1 ms — and responseStart 293 ms, because this function made
    // it race the wire for bytes that were already here. Hosting sends
    // index.html `no-store`, so the HTTP cache could not help either. That is a
    // third of a second of blank screen, on broadband, on every launch.
    //
    // `net` is already running and already refreshes the cache in its own
    // .then(), with its rejection handled above — so the next launch gets the
    // new document, and the crew is told about it by the update pill the
    // moment the new worker activates and sweeps. Sub-resources, the manifest
    // and the icons keep the network-first behaviour below untouched.
    if (request.mode === 'navigate') return cached;

    const raced = await Promise.race([
      net.then((res) => ({ res })).catch(() => ({ dead: true })),
      new Promise((resolve) => setTimeout(() => resolve({ slow: true }), SHELL_NET_TIMEOUT_MS))
    ]);
    if (raced.res) return raced.res;
    // Dead or merely too slow to be useful — either way the honest answer is
    // the app, now.
    return cached;
  }

  // Nothing cached at all, so the wire is the only answer that exists and it is
  // worth waiting the full browser timeout for.
  try {
    return await net;
  } catch (err) {
    // Cold launch with no signal and nothing cached — the only case the
    // crew could ever have seen a dinosaur. Give them a real answer.
    if (request.mode === 'navigate') return offlineDocument();

    return new Response('', {
      status: 504,
      statusText: 'Offline',
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}

// ─── The offline answer ───────────────────────────────────────────────
// Generated here rather than shipped as a file so it can never itself be
// the thing that's missing from the cache. CARBON: true-neutral canvas,
// flat panel, one hairline, one cobalt. Reduced-motion fallback included.
function offlineDocument() {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0B1117">
<meta name="color-scheme" content="dark">
<title>CrewDocket — no signal</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    background: #0B1117;
    color: rgba(237,242,246,0.84);
    /* No @font-face here on purpose. This document is only ever served when
       the cache is EMPTY — nothing is stored, so Geist isn't either, and
       declaring a face we cannot load would just cost a failed request on a
       phone that already has no signal. Inter is gone with the rest of the
       Google Fonts stack; Roboto covers Android. */
    font-family: Geist, -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", Roboto, sans-serif;
    font-size: 14px; line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    display: flex; align-items: center; justify-content: center;
    padding: calc(24px + env(safe-area-inset-top)) calc(20px + env(safe-area-inset-right))
             calc(24px + env(safe-area-inset-bottom)) calc(20px + env(safe-area-inset-left));
  }
  .card {
    width: 100%; max-width: 380px;
    background: #121A22;
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 14px;
    padding: 22px 20px;
  }
  .status { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
  .dot {
    width: 7px; height: 7px; border-radius: 50%;
    background: #f59e0b; flex: none;
    animation: pulse 2.4s ease-in-out infinite;
  }
  .label {
    font-size: 11.5px; font-weight: 600; letter-spacing: 0.01em;
    color: rgba(237,242,246,0.50);
  }
  h1 { margin: 0 0 8px; font-size: 19px; font-weight: 600; letter-spacing: -0.01em; color: rgba(237,242,246,0.84); }
  p { margin: 0 0 14px; font-size: 13px; color: rgba(237,242,246,0.64); }
  .rule { height: 1px; background: rgba(255,255,255,0.07); margin: 16px 0; }
  ul { margin: 0; padding: 0; list-style: none; }
  li {
    display: flex; gap: 9px; align-items: flex-start;
    font-size: 12.5px; color: rgba(237,242,246,0.64);
    padding: 5px 0;
  }
  li::before {
    content: ""; width: 5px; height: 5px; border-radius: 50%;
    background: #4AA8E8; flex: none; margin-top: 7px;
  }
  li.off::before { background: rgba(237,242,246,0.24); }
  button {
    margin-top: 18px; width: 100%; min-height: 44px;
    background: #1F6FB2; color: #fff;
    border: 0; border-radius: 10px;
    font: inherit; font-size: 13px; font-weight: 600;
    cursor: pointer; -webkit-tap-highlight-color: transparent;
  }
  button:active { background: #195C96; }
  .foot { margin: 12px 0 0; font-size: 11.5px; color: rgba(237,242,246,0.50); text-align: center; }
  @keyframes pulse { 0%,100% { opacity: 1 } 50% { opacity: 0.35 } }
  @media (prefers-reduced-motion: reduce) {
    .dot { animation: none; }
    * { transition: none !important; }
  }
</style>
</head>
<body>
  <main class="card">
    <div class="status"><span class="dot"></span><span class="label">No connection</span></div>
    <h1>CrewDocket can't reach the network</h1>
    <p>This phone doesn't have a saved copy of the app yet, so there's nothing to open offline.</p>
    <div class="rule"></div>
    <ul>
      <li>Open the app once with signal and it saves itself to the phone.</li>
      <li>After that, your schedule, clients and invoices load offline from the last sync.</li>
      <li class="off">Texts, payments and live updates always need signal.</li>
    </ul>
    <button type="button" id="retry">Try again</button>
    <p class="foot" id="foot">Retrying automatically when signal returns.</p>
  </main>
<script>
  var btn = document.getElementById('retry');
  var foot = document.getElementById('foot');
  btn.addEventListener('click', function () {
    btn.disabled = true;
    btn.textContent = 'Reconnecting\\u2026';
    location.reload();
  });
  window.addEventListener('online', function () {
    foot.textContent = 'Signal back \\u2014 reloading\\u2026';
    location.reload();
  });
</script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}
