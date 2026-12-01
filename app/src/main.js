import './app.css';
import './v2.css';
import './v2-screens.css';
import { mount } from 'svelte';
// ─── Identity ───
// The boot-failure screen and the error report both name the PRODUCT (class P
// — see lib/business.js), and both used to spell it out as a literal. Resolved
// here so a white-labelled build renames them with everything else.
//
// STATIC, not dynamic, and that is the point: Vite folds a statically-imported
// leaf into this entry chunk, so business.js (which imports only format.js,
// which imports nothing) shares main.js's fate exactly. It cannot introduce a
// second network request that fails while this file survives — which is the
// only scenario the fallback screen exists for. A dynamic import here would,
// and an `await` inside the failure path is precisely what must not exist when
// the failure path is what is running.
//
// The screen stays otherwise self-contained: every style is inline because it
// renders when app.css did not.
import { productName } from './lib/business.js';
import { isShareLocation, isFormLocation } from './lib/env.js';

// ─── Entry split ───
// External customers open `?share=` links — bundle_ proposals, quote_ quotes,
// inv_ invoices — and need ONLY the read-only public document page, not the
// admin CRM. We branch here at the entry and dynamically import the matching
// root, so each lands in its own chunk: a customer never downloads the admin
// route/drill/AI graph, and the admin app never ships the public page. Both
// roots share the already-split firebase + svelte chunks.
//
// ANY `?share=` link boots the public root — a known token family or not — and
// so does a business's request form (`/r/` or `?form=`). A
// link a messaging app truncated, or one retyped by hand, must land on the
// "this link isn't available" page (PublicApp → BundlePublic), never on the
// sign-in screen of software the customer has never heard of.
const target = document.getElementById('app') || (() => {
  const el = document.createElement('div');
  el.id = 'app';
  document.body.appendChild(el);
  return el;
})();

// A customer link (`/s/<token>`, or `?share=<token>` on links sent before it)
// or the request form (`/r/<id>`, or `?form=<id>`).
const isPublicShare = isFormLocation() || isShareLocation();

// Has the root chunk actually mounted? Guards the boot-failure paths below
// so they can never fire for a LATER failure — App.svelte owns route-chunk
// recovery (one-shot reload per route) and two healers fighting over
// location.reload() is how you get a reload loop in the field.
let booted = false;

const app = (isPublicShare
  ? import('./PublicApp.svelte')
  : bootAdminRoot()
)
  .then(({ default: Root }) => {
    // ─── The placeholder hand-off ───
    // index.html's body writes a static picture of the sign-in card (or a
    // neutral skeleton for a session that already exists) into #app at parse
    // time, so the screen is answered at TTFB instead of at the 2484ms this
    // graph used to cost. Two things have to happen here, in this order:
    //
    //   1. Read back anything the user typed into the picture. Someone on a
    //      driveway starts typing the moment a field appears; those keystrokes
    //      are in the placeholder's inputs, and the next line deletes them.
    //   2. CLEAR the target. Svelte 5's mount() APPENDS to its target — skip
    //      this and the real app stacks underneath the picture and the user
    //      sees two sign-in cards.
    harvestPlaceholderFields();
    target.innerHTML = '';
    const instance = mount(Root, { target });
    booted = true;
    return instance;
  })
  .catch(handleBootFailure);

// Carry a half-typed credential across the swap. The values are already in
// this document's DOM; this hands them to the component that is about to
// replace it, which reads the handle once and deletes it (LoginScreen.svelte).
// Nothing is stored, nothing is sent, and nothing survives the tick.
function harvestPlaceholderFields() {
  try {
    const user = document.getElementById('cwcp-user');
    const pw = document.getElementById('cwcp-pw');
    if (!user && !pw) return;
    const typed = { user: user ? String(user.value || '') : '', pw: pw ? String(pw.value || '') : '' };
    if (typed.user || typed.pw) window.__cwcBootFields = typed;
  } catch (e) {
    // A picture that can't be read back is a convenience lost, never a boot
    // failure — the real field renders empty, exactly as it did before.
  }
}

// Vite fires this when a <link rel=modulepreload> fails — the usual cause is
// a deploy that swept the old hashed chunks while this tab sat open. We only
// claim it during boot; afterwards the router's own handler is the one that
// knows which route failed and whether it already retried.
// Android Chrome's install offer fires once, early; kept so the help guide
// "Put it on your home screen" can offer a one-tap Install (HelpSheet.svelte).
// iOS Safari only shows :active (the pressed look) when the page listens for
// touches. Without this every button and row felt dead under the finger.
try { document.addEventListener('touchstart', () => {}, { passive: true }); } catch (_) { /* old browser */ }

window.addEventListener('beforeinstallprompt', (e) => { window.__cdInstall = e; });
window.addEventListener('appinstalled', () => { window.__cdInstall = null; });

window.addEventListener('vite:preloadError', (event) => {
  if (booted) return;
  event.preventDefault();
  handleBootFailure(event.payload || new Error('preload failed'));
});

export default app;

// ─── The console handle ───────────────────────────────────────────────
// `App.svelte` puts the store module on `window.cwc` at mount, as the ops
// escape hatch. This adds ONE more entry to it: `campaignRetentionReport()`,
// whose own docblock describes a reading an owner takes before deciding a
// blast has stopped mattering, and which — until this line — had no importer
// and no console address at all.
//
// WHY AN ACCESSOR AND NOT AN ASSIGNMENT. `App.svelte` does `window.cwc = {
// ...storeMod, store }` inside its `onMount`, which Svelte 5 flushes on a
// microtask AFTER `mount()` returns — so anything written to `window.cwc` from
// out here, before or after the mount call, is replaced by that object a tick
// later. Rather than guess at the ordering (and be silently wrong the day the
// flush timing changes), the property intercepts the assignment and folds the
// extra key back in. Whatever App writes wins for every key it owns; this one
// survives.
//
// IT IS A READING, NEVER AN ACTION. The report deletes nothing and schedules
// nothing. Acting on it is `cwc.deleteCampaign(id)`, typed by a human who has
// read the reason — which is why the report is a promise: the campaigns module
// is not on the boot path and there is no reason to make it so for a console
// tool. `await cwc.campaignRetentionReport()`.
//
// ADMIN PATH ONLY. `bootAdminRoot()` calls it; the `?share=` branch does not.
// A customer opening a quote link has no business being handed an ops handle,
// and — the mechanical half — a dynamic import from this file's top level would
// put an edge from the SHARED entry chunk into the admin data layer.
function installConsoleExtras() {
  if (typeof window === 'undefined') return;
  const extras = {
    // Via consoleExtras.js, not the campaigns module directly: the boot-graph
    // plugin preloads every dynamic import of this entry, and the direct import
    // put 19 KB of campaign code in front of the sign-in screen's first paint.
    campaignRetentionReport: async (opts) => {
      const m = await import('./lib/consoleExtras.js');
      return m.campaignRetentionReport(opts);
    }
  };
  let held = Object.assign({}, extras);
  try {
    Object.defineProperty(window, 'cwc', {
      configurable: true,
      enumerable: true,
      get() { return held; },
      set(v) {
        held = (v && typeof v === 'object') ? Object.assign(v, extras) : v;
      }
    });
  } catch (e) {
    // A browser that refuses the redefine still gets the tool, just without
    // the ordering guarantee. Never worth a boot failure.
    console.error('[boot] could not install the console handle', e);
    window.cwc = Object.assign(window.cwc || {}, extras);
  }
}

// ─── The owner's settings, wired into the money layer ─────────────────
// THIS FILE IS THE COMPOSITION ROOT. It is the only module allowed to import
// both `settings.svelte.js` and the compiled-constant modules it feeds, and
// that is not a style preference — it is the fix for a real ESM cycle.
//
// `settings.svelte.js` imports pay.js (SALES_PCT, the cadence constants) and
// catalog.js (CATALOG) to use them as its DEFAULTS, and imports
// store.svelte.js, which itself reads pay.js at module-eval time. So the
// natural-looking `pay.js → settings.svelte.js` import closes the loop
// pay → settings → store → pay: whichever module the bundler enters first
// throws a ReferenceError on a `const` that has not initialised yet. Both
// leaf modules therefore expose an INSTALL point instead, and the resolvers
// are pushed in from out here.
//
// FUNCTIONS, NOT VALUES. Every resolver below reads `store.settings` — which
// is `$state` — at CALL time. A `$derived` that calls jobCut() or
// livePriceBook() registers the dependency during its own evaluation and
// re-runs the instant the owner saves a rate. Passing the NUMBERS in here
// instead would install a snapshot of the rates as they were at boot: the
// settings screen would show one figure and Crew, MyPay, Profit and every new
// invoice would keep paying another, with nobody told. That is the exact
// silent-money-drift this whole layer exists to prevent.
//
// BEFORE mount(), NOT AFTER. Two reasons, both load-bearing:
//   • A `$derived` computed under the compiled rates does NOT re-run when the
//     install lands afterwards — nothing it tracks changed. The first render
//     would be right or wrong depending on network timing.
//   • PaySettings.svelte reads payResolverStatus() at instance init and hides
//     the rate editor when it reports un-wired. That check is only honest if
//     the install is complete before the first component is constructed.
//
// FAILING TO INSTALL IS NOT A BOOT FAILURE. If the settings chunk can't load,
// the app still runs — on the compiled constants, exactly as it did before
// settings existed — and the settings screen refuses to save rather than
// offering a control that writes to nothing. A price book must never be able
// to take down the crew's job list on a driveway.
//
// FIVE INSTALLS, ONE CONTRACT. pay (crew rates), catalog (the price book),
// business (who the business is), trades (what it does and what it calls
// things) and workspace (which account this is). Every one of them answers
// with a compiled window-cleaning literal when its reader is absent or its
// stored value is junk, so this whole block is a no-op for a workspace that
// has never set a trade — which is every workspace that exists today.
async function bootAdminRoot() {
  // Before mount, for the same reason the settings install below is:
  // App.svelte assigns window.cwc from its own onMount, and the accessor has
  // to be in place to catch that assignment. (Written without naming the
  // settings installer, because tenancy-identity.test.mjs counts that name's
  // occurrences in this file to prove it is called exactly once.)
  installConsoleExtras();
  const [root] = await Promise.all([
    import('./App.svelte'),
    installOwnerSettings().catch((err) => {
      console.error('[boot] settings resolvers not installed — running on compiled defaults', err);
    })
  ]);
  return root;
}

async function installOwnerSettings() {
  const [settings, pay, catalog, business, trades, workspace, { store }] = await Promise.all([
    import('./lib/settings.svelte.js'),
    import('./lib/pay.js'),
    import('./lib/catalog.js'),
    import('./lib/business.js'),
    import('./lib/trades.js'),
    import('./lib/workspace.svelte.js'),
    import('./lib/store.svelte.js')
  ]);

  // The memoisation key. store.svelte.js replaces `store.settings` wholesale on
  // every write — both the optimistic patch and the snapshot apply — so its
  // identity is a sound cache token. Reading it is also what registers the
  // reactive dependency, and it happens on EVERY resolver call, so the cache
  // can never cost reactivity. If the identity ever turns out to be unstable,
  // every lookup misses and the cache degrades to nothing: slower, never wrong.
  const version = () => store.settings;

  // Pay: crew rates, commission table, contractor splits, cadence thresholds.
  // Historical pay does NOT move — jobCut()'s precedence chain is untouched and
  // only its step 4 (jobs that never got a done-time snapshot) reads live.
  pay.installPayResolvers({
    cleanerPct:               settings.cleanerPct,
    hourlyRate:               settings.hourlyRate,
    salesTable:               settings.salesTable,
    contractorOwnerPct:       settings.contractorOwnerPct,
    staleLeadDays:            settings.staleLeadDays,
    overdueCadenceMultiplier: settings.overdueCadenceMultiplier,
    overdueMinDays:           settings.overdueMinDays,
    maxPlausibleGapDays:      settings.maxPlausibleGapDays,
    // The tax a new quote/invoice is issued with (pay.newDocumentTax).
    hstRate:                  settings.hstRate,
    includeHstByDefault:      settings.includeHstByDefault,
    version
  });

  // Price book: the rate that fills in when a service is tapped in the quote or
  // invoice builder. `catalogRate` is the VALIDATED resolver — range-checked and
  // rounded to cents in the settings layer — never a raw Firestore read.
  // No `version` here on purpose: catalog.js does not memoise (a price book is
  // ~12 rows built once per picker open, not the tens of thousands of calls
  // jobCut() takes per render), and handing it a token it silently ignores
  // would read as a cache that exists.
  catalog.installPriceBookResolvers({
    rate:    settings.catalogRate,
    pricing: () => settings.rawOverride('pricing')
  });

  // Identity: who the business is. Same leaf-module pattern as pay/catalog —
  // business.js must never import settings itself, because the customer-facing
  // public chunk imports business.js and the settings→store edge would drag
  // the whole admin data layer into the customer's page. Uninstalled (the
  // public root never runs this) it serves compiled literals, which is what
  // that unauthenticated page always rendered anyway.
  business.installBusinessResolvers({
    rawOverride: settings.rawOverride,
    reviewUrl:   settings.reviewUrl
  });

  // Trade vocabulary: what this business DOES, and therefore what the product
  // is allowed to call things — the worker noun, the job noun, the service
  // title stamped onto a new row, the default booking length. Same leaf-module
  // pattern, same reason: trades.js imports format.js and catalog.js only, so
  // it can be read by the customer-facing public chunk, and an import of
  // settings.svelte.js here would close the pay → settings → store → pay cycle
  // through a module settings already depends on.
  //
  // THE ONE READER IT TAKES IS `rawOverride`, and it is passed as the FUNCTION,
  // not a snapshot: every resolver reads `settings.trade.*` at CALL time, so a
  // `$derived` that calls workerNoun() re-runs the moment an operator picks a
  // different trade. (No `version` token: these are string lookups behind a
  // frozen registry, not jobCut()'s tens of thousands of calls per render.)
  //
  // BYTE-IDENTICAL FOR THIS BUSINESS, BY CONSTRUCTION AND BY TEST — and the
  // reason has CHANGED, so read this rather than the version you remember.
  // `trade.*` IS writable now: settings.svelte.js merges TRADE_SETTINGS_SPECS
  // into SETTINGS_SPECS, and routes/Settings.svelte renders the group as a
  // real picker. The guarantee no longer rests on "nothing can write it". It
  // rests on the resolver chain: `settings.trade` does not EXIST in cwc/data
  // for this business, so `rawOverride('trade.key')` returns undefined,
  // tradeKey() falls to DEFAULT_TRADE_KEY ('window-cleaning'), and every
  // resolver returns the literal it returned before this line existed.
  // Nothing moves for Sam until Sam himself picks a different trade — which
  // is the point of the layer, and is one explicit Save behind a row that
  // names its own consequence.
  // v2/scripts/tenancy-identity.test.mjs deep-equals the whole vocabulary, the
  // whole price book and defaultJobHours() across this install to prove the
  // unset case; settings-identity.test.mjs guards the manifest side.
  trades.installTradeResolvers({
    rawOverride: settings.rawOverride
  });

  // Workspace: WHICH account this is (id, plan, created-at) and the UI-chrome
  // words that go with it. The trade LIST it offers is compiled from trades.js
  // — one registry, not a second copy — so what an onboarding wizard persists
  // and what the app renders can never disagree.
  //
  // `record` is passed as `() => null` DELIBERATELY, not omitted: there is no
  // `tenants/{id}` document yet, and workspaceResolverStatus() reports a reader
  // that was never supplied as MISSING. Passing the honest "there is no record"
  // reader is what makes the DEV check below mean "wired", and it is the one
  // line the fat-doc migration replaces when it lands.
  //
  // `businessName` is passed so the workspace name has ONE source — business.js.
  // Nothing here owns a second name field.
  workspace.installWorkspaceResolvers({
    record:       () => null,
    rawOverride:  settings.rawOverride,
    businessName: business.businessName
  });

  // DEV-only: say out loud whether the money layer is actually reading the
  // owner's numbers. A partial install is the dangerous state — the settings
  // screen would show a rate no other page honours — and it is otherwise
  // invisible until someone notices a payout is wrong.
  if (import.meta.env?.DEV) {
    const payStatus   = pay.payResolverStatus();
    const bookStatus  = catalog.priceBookResolverStatus();
    const bizStatus   = business.businessResolverStatus();
    const tradeStatus = trades.tradeResolverStatus();
    const wsStatus    = workspace.workspaceResolverStatus();
    if (!payStatus.installed)   console.error('[settings] pay resolvers INCOMPLETE — missing:', payStatus.missing);
    if (!bookStatus.installed)  console.error('[settings] price-book resolvers INCOMPLETE — missing:', bookStatus.missing);
    if (!bizStatus.installed)   console.error('[settings] business resolvers INCOMPLETE — missing:', bizStatus.missing);
    if (!tradeStatus.installed) console.error('[settings] trade resolvers INCOMPLETE — missing:', tradeStatus.missing);
    if (!wsStatus.installed)    console.error('[settings] workspace resolvers INCOMPLETE — missing:', wsStatus.missing);
    if (payStatus.installed && bookStatus.installed && bizStatus.installed
        && tradeStatus.installed && wsStatus.installed) {
      console.info('[settings] read-through wired · pay + price book + identity + trade + workspace'
        + (payStatus.memoised ? ' · memoised' : ''));
    }
  }
}

// ─── Boot failure ─────────────────────────────────────────────────────
// The root chunk failing means a permanently blank screen — #app never gets
// a single node, so there is nothing to explain itself. That is the worst
// thing a crew member can be handed on a driveway. Two answers, in order:
//
//   1. ONE automatic reload. A deploy invalidates the hashed chunk URLs this
//      document was built against; a reload fetches the fresh manifest and
//      heals it. Guarded in sessionStorage so a genuinely broken deploy or a
//      dead connection can never spin.
//   2. If the reload already happened, say so plainly and offer a retry.
let bootFailureHandled = false;

function handleBootFailure(err) {
  // A modulepreload failure fires BOTH vite:preloadError and the import()
  // rejection. One answer, not two.
  if (bootFailureHandled) return;
  bootFailureHandled = true;

  console.error('[boot] root chunk failed to load', err);

  const KEY = 'cwc-boot-reload';
  let alreadyTried = true;
  try {
    alreadyTried = sessionStorage.getItem(KEY) === '1';
    if (!alreadyTried) sessionStorage.setItem(KEY, '1');
  } catch (e) {
    // Private mode / storage disabled — treat as "already tried" so we never
    // reload forever without a way to record that we did.
  }

  if (!alreadyTried && navigator.onLine !== false) {
    location.reload();
    return;
  }

  renderBootFailure();
}

// Deliberately self-contained CARBON literals, no design tokens: app.css is
// its own network request and this screen exists precisely for the case where
// requests are failing. It has to render with nothing but the document.
function renderBootFailure() {
  const offline = navigator.onLine === false;

  target.innerHTML = '';
  const card = document.createElement('main');
  card.setAttribute('role', 'alert');
  card.style.cssText = [
    'max-width:380px',
    'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%)',
    'width:calc(100% - 40px)',
    'background:#121A22',
    'border:1px solid rgba(255,255,255,0.08)',
    'border-radius:14px',
    'padding:22px 20px',
    'font:400 13px/1.5 Geist,Inter,-apple-system,BlinkMacSystemFont,system-ui,sans-serif',
    'color:rgba(237,242,246,0.64)',
    '-webkit-font-smoothing:antialiased'
  ].join(';');

  const status = document.createElement('div');
  status.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:14px';
  const dot = document.createElement('span');
  dot.style.cssText = `width:7px;height:7px;border-radius:50%;flex:none;background:${offline ? '#f59e0b' : '#ef4444'}`;
  const statusLabel = document.createElement('span');
  statusLabel.style.cssText = 'font-size:11.5px;font-weight:600;color:rgba(237,242,246,0.50)';
  statusLabel.textContent = offline ? 'No connection' : 'Load failed';
  status.append(dot, statusLabel);

  const h = document.createElement('h1');
  h.style.cssText = 'margin:0 0 8px;font-size:19px;font-weight:600;letter-spacing:-0.01em;color:rgba(237,242,246,0.84)';
  const app_ = productName();
  h.textContent = offline ? `${app_} can't reach the network` : `${app_} didn't finish loading`;

  const p = document.createElement('p');
  p.style.cssText = 'margin:0 0 18px;font-size:13px';
  p.textContent = offline
    ? 'Reconnect and try again — everything already synced to this phone comes back with it.'
    : 'This usually means a new version just went out while the app was open. One more try should pick it up.';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Try again';
  btn.style.cssText = [
    'width:100%',
    'min-height:44px',
    'background:#1F6FB2',
    'color:#fff',
    'border:0',
    'border-radius:10px',
    'font:600 13px/1 Geist,Inter,-apple-system,system-ui,sans-serif',
    'cursor:pointer',
    '-webkit-tap-highlight-color:transparent'
  ].join(';');
  btn.addEventListener('click', () => {
    try { sessionStorage.removeItem('cwc-boot-reload'); } catch (e) { /* noop */ }
    location.reload();
  });

  card.append(status, h, p, btn);
  target.appendChild(card);

  // If signal comes back on its own, take the retry for them.
  window.addEventListener('online', () => {
    try { sessionStorage.removeItem('cwc-boot-reload'); } catch (e) { /* noop */ }
    location.reload();
  }, { once: true });
}

// ─── When something breaks after boot ─────────────────────────────────
// The boot path above owns "the app never started". This owns everything
// after: a throw in an event handler, a timer, a `.then()` nobody caught.
// None of it passes through the renderer, so ErrorBoundary cannot see it —
// the browser logs it to a console no one on a driveway will ever open and
// the app carries on in whatever half-finished state the throw left behind.
//
// THREE RULES, because a global error handler is the easiest thing in a
// codebase to turn into the problem it was written to solve:
//
//   1. IT CANNOT LOOP. It never reloads, never re-enters itself, stops
//      notifying under a storm, and everything it does is inside a try. A
//      handler that throws would be re-caught by itself, forever.
//   2. IT CANNOT NAG. One notice per distinct failure, one every 45s at
//      most, and none at all when something on screen already said it —
//      firestore.js reports its own write failures in human copy and then
//      re-throws, and that re-throw arrives here as an unhandled rejection.
//      Two reports of one event is how a user learns to ignore both.
//   3. IT CANNOT INVENT A DESTINATION. There is no error-reporting service
//      wired to this app and this is not the place to add one — a business
//      app should not start posting its customers' names to a third party
//      because an agent thought monitoring was a good idea. So it reports
//      to the two places that exist: the console, and an in-memory log the
//      owner can copy out of the failure panel in one tap.
const errorLog = [];
const LOG_LIMIT = 30;          // enough to see a pattern, never a leak

let inHandler = false;         // rule 1: no re-entry
let handledTotal = 0;
const HANDLE_CAP = 300;        // rule 1: a hard stop, whatever happens

// Storm control. Fifteen errors in three seconds is one broken thing firing
// in a loop, not fifteen things worth fifteen words.
const STORM_WINDOW_MS = 3000;
const STORM_COUNT = 15;
let windowStart = 0;
let windowCount = 0;
let stormed = false;

let lastSurfacedAt = 0;
const SURFACE_COOLDOWN_MS = 45000;

// Noise with nothing honest to say. Kept deliberately short — anything not
// on this list gets logged, because a filter is a decision to never find out.
//   • ResizeObserver loop — benign by spec, fires on ordinary layout work.
//   • "Script error." — a cross-origin script with zero detail attached.
//   • AbortError — a cancelled fetch is usually us cancelling it.
const IGNORE = [
  /resizeobserver loop/i,
  /^script error\.?$/i,
  /aborterror|the operation was aborted|the user aborted a request/i
];

function messageOf(err) {
  if (err == null) return '';
  if (typeof err === 'string') return err;
  return String(err.message || err.reason || err) || '';
}

function ignorable(text, extra) {
  if (IGNORE.some((re) => re.test(text))) return true;
  // Browser extensions inject scripts into the page and their failures are
  // not this app's failures.
  const file = String(extra?.file || '');
  return /^(chrome|moz|safari-web)-extension:/.test(file);
}

function describe(err) {
  const name = (err && err.name) || (err instanceof Error ? 'Error' : typeof err === 'object' ? 'Rejection' : 'Error');
  const message = messageOf(err) || '(no message)';
  const stack = String((err && err.stack) || '');
  const lines = stack.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length && lines[0].includes(message)) lines.shift();   // V8 repeats it
  return { name, message, stack: lines.slice(0, 8).join('\n'), frame: lines[0] || '' };
}

/**
 * File one failure. Same failure twice = one entry with a count, so a thing
 * firing on every render can't push everything else out of the log.
 */
function record(source, err, meta) {
  try {
    const info = describe(err);
    const sig = source + '|' + info.name + '|' + info.message + '|' + info.frame;
    const hit = errorLog.find((e) => e.sig === sig);
    if (hit) {
      hit.count++;
      hit.last = Date.now();
      if (meta) hit.meta = meta;
      return hit;
    }
    const entry = { sig, source, first: Date.now(), last: Date.now(), count: 1, meta: meta || null, ...info };
    errorLog.push(entry);
    // A new failure goes to the CrewDocket team too (lib/errorReport.js,
    // loaded only now, so the boot path carries none of it).
    import('./lib/errorReport.js').then((m) => m.reportError(entry)).catch(() => {});
    if (errorLog.length > LOG_LIMIT) errorLog.splice(0, errorLog.length - LOG_LIMIT);
    return entry;
  } catch (e) {
    return null;
  }
}

// The build this happened on. There is no version constant in the app, but
// the entry chunk is content-hashed, which identifies a deploy exactly.
function buildId() {
  try {
    const src = document.querySelector('script[type="module"][src]')?.getAttribute('src') || '';
    return src.split('/').pop() || 'unknown';
  } catch { return 'unknown'; }
}

/** The artifact Sam pastes to whoever is fixing it. */
function reportText() {
  const lines = [];
  try {
    lines.push(productName() + ' — error report');
    lines.push('when:   ' + new Date().toISOString());
    lines.push('where:  ' + location.href);
    lines.push('build:  ' + buildId());
    lines.push('mode:   ' + (import.meta.env?.MODE || 'unknown'));
    lines.push('online: ' + (navigator.onLine === false ? 'no' : 'yes'));
    lines.push('screen: ' + window.innerWidth + '×' + window.innerHeight + ' @' + (window.devicePixelRatio || 1) + 'x');
    lines.push('ua:     ' + navigator.userAgent);
    lines.push('');
    if (!errorLog.length) {
      lines.push('(no errors recorded this session)');
    } else {
      lines.push('— ' + errorLog.length + ' distinct error' + (errorLog.length === 1 ? '' : 's') + ' this session —');
      errorLog.forEach((e, i) => {
        const when = new Date(e.first).toLocaleTimeString();
        lines.push('');
        lines.push('[' + (i + 1) + '] ' + when + (e.count > 1 ? '  ×' + e.count : '') + '  ' + e.source
          + (e.meta?.label ? ' · ' + e.meta.label : ''));
        lines.push(e.name + ': ' + e.message);
        if (e.stack) lines.push(e.stack);
      });
    }
  } catch (e) {
    lines.push('(report assembly failed: ' + e + ')');
  }
  return lines.join('\n');
}

// The seam ErrorBoundary reports through, and the one Sam opens a console to
// read. Deliberately a plain global rather than an import: main.js is the
// composition root, and nothing downstream should have to depend on it.
window.__cwcErrors = {
  version: 1,
  record,
  list: () => errorLog.slice(),
  text: reportText,
  dump() { try { console.table(errorLog.map(({ sig, stack, ...r }) => r)); } catch { console.log(errorLog); } return errorLog.length; },
  clear() { errorLog.length = 0; handledTotal = 0; stormed = false; lastSurfacedAt = 0; return 'cleared'; }
};

function handle(source, err, extra) {
  if (inHandler) return;
  inHandler = true;
  try {
    if (handledTotal >= HANDLE_CAP) return;
    handledTotal++;

    const text = messageOf(err);
    if (ignorable(text, extra)) return;

    const entry = record(source, err, extra);

    const now = Date.now();
    if (now - windowStart > STORM_WINDOW_MS) { windowStart = now; windowCount = 0; stormed = false; }
    windowCount++;
    if (windowCount > STORM_COUNT) {
      if (!stormed) {
        stormed = true;
        console.error('[' + source + '] error storm — ' + windowCount + '+ in ' + STORM_WINDOW_MS
          + 'ms. Still recording to window.__cwcErrors; no longer notifying.');
      }
      return;
    }

    console.error('[' + source + ']', err, extra || '');
    // Only the FIRST occurrence of a given failure is worth interrupting for.
    if (entry && entry.count === 1) surface();
  } catch (e) {
    // Nothing in here may reach the window — that is the loop.
    try { console.warn('[error] handler failed', e); } catch { /* give up quietly */ }
  } finally {
    inHandler = false;
  }
}

function surface() {
  // Before boot completes, the boot-failure screen owns the whole window.
  if (!booted) return;
  const now = Date.now();
  if (now - lastSurfacedAt < SURFACE_COOLDOWN_MS) return;
  lastSurfacedAt = now;
  import('./lib/toast.svelte.js').then((m) => {
    // Something already told them. Don't say it twice in different words.
    if (m.toasts.some((t) => t.type === 'error' || t.type === 'warn')) {
      lastSurfacedAt = 0;   // the budget wasn't spent
      return;
    }
    m.toast('Something went wrong in the background. If the screen looks stuck, reload.', {
      type: 'warn',
      // Its own fold lane: an inbound customer text is also a `warn`, and
      // this must never swallow one.
      group: 'app-error',
      key: 'uncaught-error',
      duration: 12000,
      countLabel: '{n} background errors. If the screen looks stuck, reload.',
      actionLabel: 'Reload',
      // Never resolves on purpose — the row stays busy while the page goes
      // away, so a second tap can't fire mid-unload.
      action: () => { location.reload(); return new Promise(() => {}); }
    });
  }).catch(() => { /* toast chunk unavailable; the console entry stands */ });
}

// Capture phase: resource errors (a failed <img>/<script>/<link>) don't
// bubble, so a listener without it never sees them.
window.addEventListener('error', (event) => {
  if (!event) return;
  const el = event.target;
  if (el && el !== window && el.tagName) {
    // An asset that 404'd. Worth a log line — it is often the first sign of
    // a half-swept deploy — but never worth a notice: the app is still fine.
    record('resource', new Error(el.tagName.toLowerCase() + ' failed to load'), {
      url: String(el.currentSrc || el.src || el.href || '')
    });
    return;
  }
  handle('uncaught', event.error || event.message, { file: event.filename, line: event.lineno });
}, true);

window.addEventListener('unhandledrejection', (event) => {
  // Not prevented: the browser's own "Uncaught (in promise)" line carries
  // devtools affordances ours can't, and suppressing it would cost more
  // than the duplicate console entry does.
  handle('rejection', event?.reason);
});

// ─── Update flow ──────────────────────────────────────────────────────
// An installed PWA is resumed, not reloaded — a crew phone can run a build
// that's days old. index.html re-checks /sw.js each time the app comes to the
// foreground; when a newer service worker activates it sweeps the old cache
// and posts CWC_SW_UPDATED to every open window. That is this app's ONE
// honest moment to say "there's a newer version" — so it says it, quietly,
// and lets the user choose when to take it. No ambush reload mid-invoice.
if ('serviceWorker' in navigator) {
  for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => { window.__cwcTouched = true; }, { once: true, capture: true });
  // A phone app is rarely LAUNCHED: it's resumed from the background, so the
  // "first 15 seconds" rule below never fired and phones sat on an old build
  // for days. Coming back after a while counts as a fresh start too, as long
  // as nothing is being typed.
  let resumedAt = 0, hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 120000) resumedAt = Date.now();
  });
  const typing = () => { const a = document.activeElement; return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || !!a?.isContentEditable; };
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (!event.data || event.data.type !== 'CWC_SW_UPDATED') return;
    // A page that just loaded IS the new build — the worker activating right
    // behind it isn't news. Only an update that lands on a session already in
    // progress is worth interrupting for.
    // BUT the page answered from the old worker's cache is the OLD build. In
    // those first seconds, before anyone has typed or tapped, swap to the new
    // one at once (once per session) — otherwise a deploy only reaches people
    // on their NEXT launch, and Sam watched fixes "not land" for a whole night.
    const justResumed = resumedAt && Date.now() - resumedAt < 20000 && !typing() && !document.querySelector('dialog[open]');
    if (performance.now() < 15000 || justResumed) {
      let reloaded = false;
      try { reloaded = sessionStorage.getItem('cwc:swReload') === event.data.version; } catch { /* private mode */ }
      if (!reloaded && (justResumed || !window.__cwcTouched)) {
        try { sessionStorage.setItem('cwc:swReload', event.data.version || '1'); } catch { /* private mode */ }
        location.reload();
      }
      return;
    }
    showUpdateReady();
  });
}

let updatePill = null;

function showUpdateReady() {
  if (updatePill) return;
  // The signed-in shell carries its own update chip (Shell.svelte sets this
  // flag while mounted). This pill is for the screens without one.
  if (window.__cwcShellUpdateChip) return;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  updatePill = document.createElement('div');
  updatePill.setAttribute('role', 'status');
  updatePill.style.cssText = [
    'position:fixed',
    'top:calc(env(safe-area-inset-top, 0px) + 10px)',
    'left:50%',
    // Above --z-toast (1200), below --z-command (2000).
    'z-index:1250',
    'display:flex;align-items:center;gap:10px',
    'padding:5px 5px 5px 13px',
    'background:#18222C',
    'border:1px solid rgba(255,255,255,0.11)',
    'border-radius:10px',
    'box-shadow:0 8px 28px -10px rgba(0,0,0,0.7)',
    'font:400 12.5px/1 Geist,Inter,-apple-system,BlinkMacSystemFont,system-ui,sans-serif',
    'color:rgba(237,242,246,0.84)',
    'max-width:calc(100vw - 32px)',
    reduced
      ? 'transform:translateX(-50%)'
      : 'transform:translate(-50%,-14px);opacity:0;transition:transform 220ms cubic-bezier(0.2,0,0,1),opacity 220ms ease'
  ].join(';');

  const dot = document.createElement('span');
  dot.style.cssText = 'width:5px;height:5px;border-radius:50%;background:#4AA8E8;flex:none';

  const label = document.createElement('span');
  label.style.cssText = 'font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
  label.textContent = 'New version ready';

  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Reload';
  reload.style.cssText = [
    'min-height:44px',
    'padding:0 14px',
    'background:#1F6FB2',
    'color:#fff',
    'border:0',
    'border-radius:8px',
    'font:600 12.5px/1 Geist,Inter,-apple-system,system-ui,sans-serif',
    'cursor:pointer',
    'flex:none',
    '-webkit-tap-highlight-color:transparent'
  ].join(';');
  reload.addEventListener('click', () => location.reload());

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.setAttribute('aria-label', 'Dismiss update notice');
  dismiss.textContent = '×';
  dismiss.style.cssText = [
    'min-width:44px;min-height:44px',
    'background:none',
    'border:0',
    'color:rgba(237,242,246,0.50)',
    'font:400 17px/1 -apple-system,system-ui,sans-serif',
    'cursor:pointer',
    'flex:none',
    '-webkit-tap-highlight-color:transparent'
  ].join(';');
  dismiss.addEventListener('click', () => {
    updatePill.remove();
    // Left non-null on purpose: dismissing means "not now", and re-raising
    // the same notice on the next foreground check would be nagging.
  });

  updatePill.append(dot, label, reload, dismiss);
  document.body.appendChild(updatePill);

  if (!reduced) {
    requestAnimationFrame(() => {
      updatePill.style.transform = 'translate(-50%,0)';
      updatePill.style.opacity = '1';
    });
  }
}
