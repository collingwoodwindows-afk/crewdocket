<script>
  import { isPlatformAdmin } from './platformAdmin.js';
  import { route, navigate, isActive } from './router.svelte.js';
  import { store, setViewAs, cleanerOptions, viewerName, scopedJobs, scopedInvoices, canManage, isAdminView, isSalesView } from './store.svelte.js';
  import { comms } from './comms.svelte.js';
  import { isInvoicePaid, isJobDone } from './pay.js';
  import { signOut, onNetChange } from './firestore.js';
  import { MOD_KEY, initials } from './format.js';
  // "Owner", "Admin", "Crew" — the menu printed the raw role ("owner", "cleaner").
  const roleWord = (r) => r === 'owner' ? 'Owner' : r === 'admin' ? 'Admin' : 'Crew';
  // Identity seam (lib/business.js — a LEAF; it imports only format.js, so this
  // edge cannot start a cycle). The chrome used to spell the operator's company
  // name into a `title` attribute on every screen of every session; it now asks
  // the resolvers, so a second crew sees their own name and never Sam's.
  import { businessName, appName, shortName } from './business.js';
  import { toast } from './toast.svelte.js';
  import Icon from './Icon.svelte';
  import ActionMenu from './ActionMenu.svelte';
  import { guide } from './guideState.svelte.js';
  import { toolbarItems } from './quickAdd.js';
  import MoneyConfirm from './MoneyConfirm.svelte';
  import GlobalSheets from './GlobalSheets.svelte';
  // The overlay kernel — the more-sheet is a real layer like every other:
  // it takes a scroll-lock ticket, joins the dismissal stack, traps Tab and
  // leaves through the shared exit ghost. No parallel machinery.
  import {
    acquireSheet, isTopSheet, trapTab, focusInto, restoreFocus, portal,
    spawnSheetGhost, sheetDrag
  } from './Modal.svelte';

  async function doSignOut() {
    try {
      await signOut();
      // Auth watcher in App.svelte will swap to LoginScreen.
      toast.success('Signed out');
    } catch (e) {
      // The raw exception text told the user nothing they could act on, and
      // a sign-out that fails has exactly two remedies. Say those.
      console.error(e);
      toast.error("Couldn't sign you out. Try again, or close the app.");
    }
  }

  // `demo` is the sandbox build's flag (App.svelte passes DEMO). It buys one
  // quiet badge in the chrome instead of a fixed amber slab floating over the
  // lift bar and the bulk bar at the bottom of the screen.
  let { children, demo = false } = $props();

  // Routes that should escape the standard content max-width and padding.
  // Used for "cockpit" pages that want the entire viewport (Comms).
  const FULLBLEED = new Set(['/comms', '/messages', '/calendar', '/tell']);
  const isFullBleed = $derived(FULLBLEED.has(route.pathname));

  // ─── Identity ────────────────────────────────────────────────────────────
  // TWO NAMES, AND THE SIDEBAR USED TO MIX THEM. The wordmark is the OPERATOR'S
  // ("CWC") and the badge beside it is the PRODUCT'S ("PRO", the part of
  // "CWC Pro" the wordmark has not already said). They were both typed in as
  // literals, and the tooltip spelled out a company name in full — on a `title`
  // that hangs on every screen of every session.
  //
  // Ported from LoginScreen.svelte:56, which already solved this exactly: read
  // through the resolvers inside `$derived` so saving a new name in Settings
  // repaints the rail without a reload, and derive the badge rather than typing
  // it so a white-labelled build renames it instead of shipping someone else's
  // mark. A one-word product name gets NO badge rather than a duplicate of the
  // wordmark — same rule, same file, so the two chrome surfaces cannot drift.
  const bizName  = $derived(businessName());
  const wordmark = $derived(shortName());
  const brandTitle = $derived(`${bizName} · ${appName()}`);

  // ─── The Legacy escape hatch — CWC ONLY (rollout item 10) ────────────────
  // v3 IA — nav grouped by the owner's mental model, not a flat list:
  // OPERATE (the daily loop) · SELL (pipeline -> relationship) ·
  // MONEY (what's owed in + out) · PROJECTS (multi-day tracks).
  // Mirrors the v2 design: the daily three unlabelled, then People, then
  // the assistant. Comms joins People (it is who you talk to); Sales stands
  // in for the design's Quotes and owns /leads + /quotes.
  const adminNav = [
    { path: '/dashboard', label: 'Today',     icon: 'home',      also: ['/', '/today'] },
    { path: '/schedule',  label: 'Schedule',  icon: 'calendar',  also: ['/calendar', '/jobs'] },
    { path: '/money',     label: 'Money',     icon: 'wallet',    also: ['/invoices', '/admin'] },
    { path: '/comms',     label: 'Comms',     icon: 'messages',  group: 'People', also: ['/campaigns', '/drafts'] },
    { path: '/clients',   label: 'Clients',   icon: 'clients',   group: 'People' },
    { path: '/crew',      label: 'Crew',      icon: 'crew',      group: 'People', also: ['/my-pay'] },
    { path: '/sales',     label: 'Quotes',    icon: 'quote-doc',     group: 'People', also: ['/leads', '/quotes'] },
    { path: '/tell',      label: 'Tell CrewDocket', icon: 'pen', group: 'Assistant' }
  ];

  const cleanerNav = [
    { path: '/dashboard', label: 'Today',     icon: 'dashboard' },   // "My Today" read oddly in the top bar
    { path: '/calendar',  label: 'My Calendar', icon: 'calendar' },
    { path: '/jobs',      label: 'My Jobs',   icon: 'jobs' },
    { path: '/my-pay',    label: 'My Pay',    icon: 'dollar' }
  ];
  // Sales role: full operator — same nav as admin, but the Crew page
  // hides the Owner-money cockpit (kept gated by isAdminView()). Sales
  // gets a "Commissions" tab instead of "Crew" so they can still see
  // their own payout.
  const salesNav = [
    { path: '/dashboard', label: 'Today',      icon: 'dashboard', group: 'Daily' },
    { path: '/schedule',  label: 'Schedule',   icon: 'calendar',  group: 'Daily', also: ['/calendar', '/jobs'] },
    { path: '/sales',     label: 'Sales',      icon: 'leads',     group: 'Daily', also: ['/leads', '/quotes'] },
    { path: '/comms',     label: 'Comms',      icon: 'messages',  group: 'Daily' },
    { path: '/drafts',    label: 'Drafts',     icon: 'edit',      group: 'Daily' },
    { path: '/clients',   label: 'Clients',    icon: 'clients',   group: 'Sell' },
    { path: '/money',     label: 'Money',      icon: 'wallet',    group: 'Money', also: ['/invoices'] },
    { path: '/my-pay',    label: 'Commissions', icon: 'dollar',   group: 'Money' }
  ];

  const nav = $derived.by(() => {
    const base = store.viewAs === 'admin' ? adminNav : isSalesView() ? salesNav : cleanerNav;
    // Drafts only has anything in it once a campaign's replies have been
    // drafted; until then it is a nav item for an empty page. It shows the
    // moment there is a draft (and while you're on it).
    if ((store.smsDrafts || []).length === 0 && !isActive('/drafts')) return base.filter(n => n.path !== '/drafts');
    return base;
  });

  // Keep the inbox one tap away and group its campaign and draft routes under it.
  const adminMobile = [
    { path: '/dashboard', label: 'Today',    icon: 'home' },
    { path: '/schedule',  label: 'Schedule', icon: 'calendar', also: ['/calendar', '/jobs', '/commercial', '/contractors'] },
    { path: '/tell',      label: 'Tell',     icon: 'pen', fab: true },
    { path: '/comms',     label: 'Inbox',    icon: 'messages', also: ['/messages', '/campaigns', '/drafts'] },
    { path: '/money',     label: 'Money',    icon: 'wallet',   also: ['/invoices', '/admin'] }
  ];
  const cleanerMobile = [
    { path: '/dashboard', label: 'Today',    icon: 'home' },
    { path: '/calendar',  label: 'Calendar', icon: 'calendar' },
    { path: '/jobs',      label: 'Jobs',     icon: 'jobs' },
    { path: '/my-pay',    label: 'My Pay',   icon: 'dollar' }
  ];
  // Sales mobile gets the same 5 tabs as admin (Money tab → Invoices, same)
  // plus their own Commissions accessible via the menu / dashboard chip.
  const salesMobile = [
    { path: '/dashboard', label: 'Home',     icon: 'home' },
    { path: '/calendar',  label: 'Calendar', icon: 'calendar' },
    { path: '/clients',   label: 'Clients',  icon: 'clients' },
    { path: '/invoices',  label: 'Money',    icon: 'dollar' },
    { path: '/comms',     label: 'Comms',    icon: 'messages' }
  ];
  const mobileNav = $derived(
    store.viewAs === 'admin'              ? adminMobile
    : isSalesView() ? salesMobile
    : cleanerMobile
  );

  let viewerOpen = $state(false);

  // ─── What's new ───────────────────────────────────────────────────────
  // A dot on Help until the office has looked at the newest update. NEWS is
  // the newest date in lib/help/whatsNew.js (help.test keeps them equal),
  // inlined so the updates themselves stay off the boot path. The help sheet
  // stamps the date and says so with 'help:news-seen'.
  const NEWS = '2026-10-20';
  const readSeen = () => { try { return localStorage.getItem('crewdocket.newsSeen') || ''; } catch { return ''; } };
  let newsSeen = $state(readSeen());
  $effect(() => {
    const on = () => { newsSeen = readSeen(); };
    window.addEventListener('help:news-seen', on);
    return () => window.removeEventListener('help:news-seen', on);
  });
  const newsDot = $derived(canManage() && newsSeen < NEWS);

  // The CrewDocket team's console (signups, paying businesses, crashes).
  const platformDoor = $derived(isPlatformAdmin(store.currentUser?.uid) && !demo);

  // ─── More-sheet ───────────────────────────────────────────────────────
  // The ≤960 replacement for the desktop-sidebar-as-left-drawer (the
  // canonical squeezed-desktop pattern). Trigger: the viewer avatar on the
  // topbar's right edge. It opens a bottom sheet on the overlay kernel —
  // viewer card + view-as at the top, a 2-column grid of the destinations
  // that have no bottom tab (carrying the same badgeFor counts), sign-out.
  let moreOpen = $state(false);
  let moreLayerEl = $state(null);
  let morePanelEl = $state(null);
  let moreToken = null;
  let moreLastFocused = null;

  function closeMore() { moreOpen = false; }
  // What the More sheet holds that has a count: on the avatar and the More tab.
  const moreCount = $derived(moreDests.reduce((n, d) => n + (badgeFor(d.path) || 0), 0));

  // Destinations = everything in the role's nav that has no tab in the
  // role's tab bar, plus Settings for the owner (deliberately absent from
  // every nav array — see the sidebar-foot note). Cleaners get an empty
  // grid by construction: their four destinations are all tabs.
  const moreDests = $derived.by(() => {
    const tabs = new Set(mobileNav.map(t => t.path));
    const list = nav.filter(n => !tabs.has(n.path))
      .map(n => ({ path: n.path, label: n.label, icon: n.icon }));
    if (isAdminView()) list.push({ path: '/settings', label: 'Settings', icon: 'settings' });
    if (platformDoor) list.push({ path: '/platform', label: 'CrewDocket admin', icon: 'dashboard', plain: true });
    return list;
  });

  // Kernel registration — dismissal stack + scroll-lock ticket + Escape/Tab,
  // the same shape as every other layer. Only the topmost layer reacts.
  //
  // `onBack` is the hardware-Back half, and it is not optional here: this
  // sheet is the ONLY phone door to Leads / Quotes / Clients / Crew /
  // Settings, so a Back press that walks off the page instead of closing it
  // costs the user the page they opened the menu from. Same closeMore() the
  // scrim tap and Escape already run — one code path, three gestures.
  // UNVERIFIED-ON-DEVICE: no hardware Back exists in a desktop browser.
  $effect(() => {
    if (!moreOpen) return;
    const layer = acquireSheet({ onBack: closeMore });
    moreToken = layer.token;
    const onKey = (e) => {
      if (!isTopSheet(moreToken)) return;
      if (e.key === 'Escape') { e.preventDefault(); closeMore(); return; }
      if (e.key === 'Tab') trapTab(e, morePanelEl);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      moreToken = null;
      layer.release();
    };
  });

  // Focus moves INTO the sheet on open and back to the avatar on close.
  $effect(() => {
    if (typeof document === 'undefined') return;
    if (moreOpen) {
      moreLastFocused = document.activeElement;
      focusInto(morePanelEl, { preferField: false });
    } else if (moreLastFocused) {
      restoreFocus(moreLastFocused);
      moreLastFocused = null;
    }
  });

  // Exit ghost — the sheet leaves the way it arrived (see Modal's kernel).
  let moreWasOpen = false;
  let liveMoreLayer = null;
  let dropMoreGhost = null;
  $effect(() => { if (moreLayerEl) liveMoreLayer = moreLayerEl; });
  $effect.pre(() => {
    if (moreOpen) {
      moreWasOpen = true;
      if (dropMoreGhost) { dropMoreGhost(); dropMoreGhost = null; }
      return;
    }
    if (!moreWasOpen) return;
    moreWasOpen = false;
    dropMoreGhost = spawnSheetGhost(liveMoreLayer);
  });

  // Crossing back above 960 while the sheet is up: the trigger no longer
  // exists — close rather than strand a phone sheet over desktop chrome.
  $effect(() => {
    if (!moreOpen) return;
    if (typeof window === 'undefined' || !window.matchMedia) return;
    let mq;
    try { mq = window.matchMedia('(max-width: 960px)'); } catch (_) { return; }
    const on = (e) => { if (!e.matches) closeMore(); };
    if (mq.addEventListener) mq.addEventListener('change', on);
    else mq.addListener(on);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', on);
      else mq.removeListener(on);
    };
  });

  // ─── Page-enter stamp ─────────────────────────────────────────────────
  // Non-tab navigations (a more-sheet tile, a palette jump) get the 180ms
  // rise; tab-bar switches stay INSTANT — native-correct (iOS tab bars
  // don't animate). The class is consumed only inside the ≤960 media block
  // below, so desktop navigation never animates.
  let pageEnter = $state(false);
  let enterTimer = 0;
  let prevPath = route.pathname;
  $effect(() => {
    const p = route.pathname;
    const tabs = mobileNav;   // dep — role flips re-evaluate the tab set
    if (p === prevPath) return;
    prevPath = p;
    clearTimeout(enterTimer);
    // Normalize the two aliases so '/' and '/messages' count as their tabs.
    const canon = p === '/' ? '/dashboard' : (p === '/messages' ? '/comms' : p);
    if (tabs.some(t => t.path === canon)) { pageEnter = false; return; }
    // Restamp: drop the class, let a frame paint, re-apply — so back-to-back
    // hierarchy jumps each get their own rise.
    pageEnter = false;
    requestAnimationFrame(() => { pageEnter = true; });
    enterTimer = setTimeout(() => { pageEnter = false; }, 300);
  });

  // ─── The update moment ────────────────────────────────────────────────
  // sw.js posts { type: 'CWC_SW_UPDATED', version } to every open window
  // after activating a new build — at which point the OLD build's lazy
  // chunks have been swept from the cache and this running page is living
  // on borrowed time. Nothing listened until now, which is how a crew phone
  // stayed on yesterday's build all day. The answer is a quiet chip beside
  // the sync pill: one tap reloads, the × dismisses it for that version,
  // and it never steals focus or interrupts typing — reload only ever
  // happens on the user's own tap.
  // ─── The large title ─────────────────────────────────────────────────
  // A phone opened Jobs with "Jobs" in the bar and "Dispatch" in large type
  // directly under it — two titles, 40px apart, for one page. The way a
  // phone's own apps do it: while the page's large title is on screen the
  // bar's small title stands down, and it fades in the moment the large one
  // scrolls away, so there is always exactly one title in view.
  //
  // Only real page titles count (the route headings' own classes). The
  // Dashboard's h1 is a label over a figure ("On the board today"), not a
  // name for the page, so it is not matched and the bar keeps "Dashboard".
  // Routes load lazily, so the heading is looked for over a few ticks
  // after each navigation; a route with none simply keeps the bar's title.
  // IntersectionObserver with the viewport as root respects every scrolling
  // ancestor's clip, so it works for .main and for Calendar's inner scroller.
  const LARGE_TITLE = 'h1.cmd-title, h1.page-title, h1.band-title, h1.dr-title';
  let largeTitleInView = $state(false);
  $effect(() => {
    void route.pathname;
    largeTitleInView = false;
    if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') return;
    let io = null;
    let tries = 0;
    let timer = 0;
    const find = () => {
      const h = document.getElementById('main')?.querySelector(LARGE_TITLE);
      if (h) {
        io = new IntersectionObserver((entries) => {
          largeTitleInView = entries[entries.length - 1].isIntersecting;
        }, { threshold: 0 });
        io.observe(h);
        return;
      }
      if (++tries < 60) timer = setTimeout(find, 50);
    };
    timer = setTimeout(find, 0);
    return () => { clearTimeout(timer); io?.disconnect(); };
  });

  let updateVersion = $state(null);
  let updateDismissed = $state(null);
  const updateReady = $derived(!!updateVersion && updateVersion !== updateDismissed);

  $effect(() => {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : null;
    if (!sw) return;   // insecure context / unsupported — nothing to hear
    const onMsg = (e) => {
      if (e.data?.type === 'CWC_SW_UPDATED') updateVersion = e.data.version || 'update';
    };
    // ONE NOTICE, NOT TWO. main.js raises its own floating "New version ready"
    // pill off the same message, for screens with no shell (sign-in, public
    // pages). With the shell up, that pill was a second copy of this chip,
    // pinned over the top of the screen — on a phone it sat on the page title,
    // and inside a conversation it covered the contact's name and actions.
    // The flag tells main.js the shell is carrying it.
    window.__cwcShellUpdateChip = true;
    sw.addEventListener('message', onMsg);
    // The browser QUEUES messages posted before the page opts into delivery.
    // The SW activates during boot — usually before this component mounts —
    // so without startMessages() the one message that matters would sit in
    // that queue forever and the chip would never show.
    sw.startMessages?.();
    return () => { sw.removeEventListener('message', onMsg); window.__cwcShellUpdateChip = false; };
  });

  // ─── Keyboard-aware chrome ────────────────────────────────────────────
  // The bottom tab bar is the element at the physical bottom edge — exactly
  // where the soft keyboard rises. On Android (and iOS with a resizing
  // visual viewport) that left the bar floating ON TOP of the keyboard,
  // eating a row of the already-shrunken space and sitting one accidental
  // tap under the composer's send button. There is no keyboard event on the
  // web; the honest proxy is "an editable element holds focus". focusin/
  // focusout bubble (focus/blur don't), so two document listeners cover
  // every input the app will ever mount. The focusout check is deferred one
  // beat because focus moving BETWEEN two fields passes through a moment of
  // no-focus — hiding and re-showing the bar in that gap would make the
  // whole chrome flinch on every field hop.
  // The state is also mirrored to body.kb-open so surfaces outside this
  // component (the Comms composer, the quick-add FAB) can yield to the
  // keyboard off the same signal instead of re-deriving it.
  // The tab bar stays put. (A hide-on-scroll version flickered in and out
  // with iOS momentum and rubber-band scrolling — removed 2026-12-01.)
  let mainEl = $state(null);
  let navEl = $state(null);

  // iPhone keyboards cover the page without shrinking it, so a full-screen
  // page (the assistant chat, an inbox thread) had its text box hidden behind
  // the keys. Track the VISIBLE height and size the app to it.
  $effect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    const root = document.documentElement;
    let raf = 0;
    const fit = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // Only while typing: Safari's address bar shrinking on scroll also
        // changes the visible height, and resizing the app for THAT made the
        // page jump mid-scroll.
        const a = document.activeElement;
        const typing = !!a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable);
        const covered = typing && window.innerHeight - vv.height > 120;
        if (covered) { root.style.setProperty('--app-h', Math.round(vv.height) + 'px'); window.scrollTo(0, 0); }
        else {
          root.style.removeProperty('--app-h');
          // iOS can leave the page nudged up after the keyboard goes away
          // (a gap under the tab bar until you drag it down). Put it back.
          if (window.scrollY || document.documentElement.scrollTop) window.scrollTo(0, 0);
        }
      });
    };
    vv.addEventListener('resize', fit);
    // Belt and braces: iOS doesn't always report the keyboard closing, so
    // leaving a field also re-measures.
    const left = () => setTimeout(fit, 120);
    document.addEventListener('focusout', left);
    return () => { document.removeEventListener('focusout', left); vv.removeEventListener('resize', fit); cancelAnimationFrame(raf); root.style.removeProperty('--app-h'); };
  });

  let kbUp = $state(false);
  const EDITABLE_SEL =
    'input:not([type="checkbox"]):not([type="radio"]):not([type="range"])' +
    ':not([type="file"]):not([type="button"]):not([type="submit"]):not([type="reset"]), ' +
    'textarea, [contenteditable]:not([contenteditable="false"])';
  $effect(() => {
    if (typeof document === 'undefined') return;
    const isEditable = (el) => !!(el && el.matches && el.matches(EDITABLE_SEL));
    let settle = 0;
    const onFocusIn = (e) => {
      if (!isEditable(e.target)) return;
      clearTimeout(settle);
      kbUp = true;
    };
    const onFocusOut = () => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (!isEditable(document.activeElement)) kbUp = false;
      }, 120);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      clearTimeout(settle);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.body.classList.remove('kb-open');
    };
  });
  $effect(() => {
    document.body.classList.toggle('kb-open', kbUp);
  });

  // ─── Ambient offline state ────────────────────────────────────────────
  // firestore.js folds navigator.onLine with OBSERVED transport health (a
  // rural handset holds the tower while every round-trip dies, so onLine
  // alone lies). Individual writes already report their own failures; this
  // is the ambient signal those one-shot toasts can't provide — one calm,
  // persistent chip while disconnected, gone the moment we reconnect.
  let net = $state({ online: true, reason: null });
  $effect(() => onNetChange((s) => { net = s; }));

  function go(path, e) {
    e?.preventDefault();
    moreOpen = false;
    // A TAP ON THE TAB YOU ARE ALREADY ON IS "TAKE ME HOME" — the phone's
    // own rule (Mail, Messages, Photos all do it): the page's scroller goes
    // back to its top, and a page with somewhere deeper to come back from
    // gets first refusal through one event (Comms pops an open conversation
    // back to the list; the Calendar returns to today). Never with a sheet
    // up — a sheet has its own way out. Only the tab's own page counts: the
    // Jobs tab is lit on Commercial too, and a tap there should still go
    // to Jobs.
    if (isActive(path) && route.pathname !== '/' ) {
      try {
        if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
        const ev = new CustomEvent('tab:retap', { detail: { path }, cancelable: true });
        if (!window.dispatchEvent(ev)) return;
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const main = document.querySelector('main.main');
        // Full-bleed pages own their scroll inside; whichever element is
        // actually scrolled is the one to bring home.
        let target = main;
        if (main) {
          for (const el of main.querySelectorAll('*')) {
            if (el.scrollTop > 0 && /auto|scroll/.test(getComputedStyle(el).overflowY)) { target = el; break; }
          }
        }
        target?.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
      } catch (_) {}
      return;
    }
    navigate(path);
  }

  function pickViewer(v) {
    const before = store.viewAsOverride;
    setViewAs(v);
    viewerOpen = false;
    moreOpen = false;
    // setViewAs is a no-op for anyone who isn't an admin/owner (the store
    // refuses to set an override for them). Nothing changed, so nothing may
    // be rerouted — the old code ran the bounce regardless, which is a
    // dashboard redirect fired by a button that did nothing.
    if (store.viewAsOverride === before) return;
    // Picking a new view → reroute if the current path isn't available in the
    // new role's nav. `nav` is already derived off store.viewAs and setViewAs
    // recomputes that synchronously, so read the real nav rather than
    // re-deriving it: the local copy this replaced had drifted (it matched
    // sales on a hardcoded 'ian' and missed the role check `nav` uses, so a
    // second salesperson would be bounced off their own pages).
    const allowed = nav.map(n => n.path);
    // /settings is deliberately absent from every nav array (it lives in the
    // sidebar foot, not the rail) — so it has to be allow-listed here by hand,
    // or an owner switching back to himself while on Settings gets bounced to
    // the dashboard. Owner only: any other view-as must still be redirected.
    if (isAdminView()) allowed.push('/settings');
    if (!allowed.includes(route.pathname)) navigate('/dashboard');
  }

  const todayISO = () => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };

  // Reply-radar red thresholds — hoisted invariants (todayISO-style) so the
  // badge derive stays one cheap pass. A lead's inbound goes red at 5 minutes
  // (speed-to-lead); everyone else at 4 hours. Mirrors Comms' radar lanes.
  const RED_REPLY_MS = 4 * 60 * 60 * 1000;
  const RED_LEAD_MS  = 5 * 60 * 1000;

  // Minute clock so the time-derived Comms badge can cross its thresholds
  // while the app sits idle (thread data alone wouldn't retrigger it).
  let badgeClock = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => { badgeClock = Date.now(); }, 60_000);
    return () => clearInterval(id);
  });

  // ─── Badges ───────────────────────────────────────────────────────────
  // TWO derivations, not one, because they update at different rates. The
  // counts below move only when a collection does; the Comms number is
  // TIME-derived and re-runs every minute off badgeClock. Folded together,
  // that minute tick re-walked jobs, invoices, quotes AND leads — four full
  // passes a minute, forever, for a number none of them feed.
  //
  // Counted with loops rather than `.filter().length`: these run on every
  // store snapshot, and four throwaway arrays built only to read `.length`
  // is garbage the phone has to collect for nothing.
  const countBadges = $derived.by(() => {
    const today = todayISO();
    if (!canManage()) {
      // Cleaner: one number, their day. (Their nav is Today / Calendar /
      // Jobs / My Pay — the old cleaner branch also computed an unread-Comms
      // total, but no cleaner nav has ever had a Comms row to hang it on, so
      // it was a full walk of every thread whose result was never rendered.)
      // Jobs LEFT today, on Today only. It used to count every job today —
      // done ones too — and print it on Today AND Jobs, so one booking read
      // as two red "1"s that never went away after the work was finished.
      let mine = 0;
      for (const j of scopedJobs()) if (j.date === today && !isJobDone(j)) mine++;
      return { '/dashboard': mine };
    }
    let due = 0, unpaid = 0, openQuotes = 0, warmLeads = 0;
    // Today's jobs still to do — a finished day stops badging.
    for (const j of (store.jobs || []))     if (j.date === today && !isJobDone(j)) due++;
    for (const i of (store.invoices || [])) if (!isInvoicePaid(i)) unpaid++;
    for (const q of (store.quotes || [])) {
      const s = q.status;
      if (!s || s === 'draft' || s === 'sent' || s === 'viewed') openQuotes++;
    }
    for (const l of (store.leads || [])) {
      const s = l.status;
      if (!s || s === 'new' || s === 'contacted') warmLeads++;
    }
    return { '/jobs': due, '/invoices': unpaid, '/quotes': openQuotes, '/leads': warmLeads, '/sales': openQuotes + warmLeads, '/schedule': due, '/money': unpaid };
  });

  // Comms badge = RED needs-reply threads (inbound-last, unresolved,
  // unsnoozed, past the red threshold) — the "someone is waiting on you"
  // number, not raw unread volume. Manager-only: Comms isn't in the cleaner
  // nav at all, so there is nothing to badge.
  const commsBadge = $derived.by(() => {
    if (!canManage()) return 0;
    const now = badgeClock;
    let n = 0;
    for (const t of (comms.threads || [])) {
      if (!t || t.archived || t.resolved || t.lastMsgDirection !== 'in') continue;
      if (t.snoozedUntil && t.snoozedUntil > now) continue;
      const ms = t.lastMsgAt?.toMillis?.() ?? 0;
      if (!ms) continue;
      if ((now - ms) >= (t.matchedKind === 'lead' ? RED_LEAD_MS : RED_REPLY_MS)) n++;
    }
    return n;
  });

  // Email half of the same number. The Comms deck holds two inboxes — texts
  // and the Gmail bridge's mail — and the badge counted only one, so a
  // customer who replied by email showed up nowhere in the chrome. Same gate
  // as the thread count (manager-only) and the same threshold, so the badge
  // keeps meaning "a reply is overdue" rather than "unread volume".
  const emailBadge = $derived(
    canManage()
      ? (comms.emails || []).filter(
          (e) => e && !e.read && !e.archived &&
                 (badgeClock - Number(e.receivedAt || 0)) >= RED_REPLY_MS
        ).length
      : 0
  );

  // One lookup for both navs. `/messages` never appears in a nav array, but
  // route it anyway so the alias can't quietly lose its count.
  function badgeFor(path) {
    if (path === '/comms' || path === '/messages') return commsBadge + emailBadge;
    return countBadges[path] || 0;
  }

  // Current nav entry for the topbar breadcrumb (group / page).
  const currentNavItem = $derived(
    nav.find(n => isActive(n.path)) || null
  );

  // Pages in no nav array (reachable via the more-sheet / palette only)
  // still need a name in the phone topbar. Rendered ≤960 only — see the
  // crumb markup — so the desktop crumb stays exactly as it was.
  const OFF_NAV = [
    { path: '/settings', label: 'Settings' },
    { path: '/my-pay',   label: 'My Pay' },
    { path: '/admin',    label: 'Profit' }
  ];
  const OFF_NAV_TITLES = Object.fromEntries(OFF_NAV.map((n) => [n.path, n.label]));
  const offNavTitle = $derived(currentNavItem ? '' : (OFF_NAV_TITLES[route.pathname] || ''));

  // The person's own initials ("RT" for Robin Test). The owner's read "SC"
  // — the forked app's owner, hard-coded — on every business.
  function viewerInitials(v) {
    if (!v) return '?';
    return initials(viewerName()) || v.slice(0, 2).toUpperCase();
  }
  // Skip-to-content. Moves focus INTO the page rather than only scrolling to
  // it: the whole point of the control is that the next Tab press continues
  // from the content, not from the sidebar the user just skipped. Scrolls to
  // the top of the region as well, because focusing an element that is
  // already in view must not leave the reader mid-page.
  function focusMain() {
    const el = typeof document !== 'undefined' && document.getElementById('main');
    if (!el) return;
    el.focus({ preventScroll: true });
    try { el.scrollTo({ top: 0, left: 0, behavior: 'instant' }); }
    catch (_) { el.scrollTop = 0; }
  }
</script>

<div class="shell" class:kb-up={kbUp}>

  <!-- SKIP TO CONTENT — WCAG 2.4.1 (Bypass Blocks).
       The CSS has been sitting in app.css since the sidebar was built
       (`.skip-link:focus` at :627, `.sr-only-focusable` at :610, and
       printStyles.css:235 already hides it on paper). The control itself was
       never added, and app.css:620 says so in as many words. Until now the
       first Tab press of every keyboard session began a walk through the
       whole sidebar — viewer button, every nav item, the legacy link —
       before reaching the page.
       FIRST IN THE DOM on purpose: a skip link that is not the first
       focusable element skips nothing.
       A <button>, NOT an <a href="#main">. This app is on a HASH router
       (lib/router.svelte.js parses `location.hash` as the route), so the
       canonical skip-link anchor would set the hash to `#main`, which parses
       to the pathname `/main` — the link would navigate a keyboard user to
       the 404 page. The two classes compose exactly as app.css:607 intends:
       `.sr-only-focusable:not(:focus)` keeps it out of sight and out of
       layout, `.skip-link:focus` paints it. Nothing changes for a pointer
       user. -->
  <button
    type="button"
    class="skip-link sr-only-focusable"
    onclick={focusMain}
  >Skip to content</button>

  <aside class="sidebar">
    <div class="brand-mark" title={brandTitle}>
      <span class="brand-sq" aria-hidden="true"></span>
      <span class="brand-text">
        <span class="brand-wmk">{bizName || wordmark}</span>
        <span class="brand-sub">{demo ? 'Sample business' : 'CrewDocket'}</span>
      </span>
    </div>

    <nav class="nav" aria-label="Main">
      {#each nav as item, i (item.path)}
        {@const count = badgeFor(item.path)}
        {#if item.group && (i === 0 || nav[i - 1].group !== item.group)}
          <p class="nav-group">{item.group}</p>
        {/if}
        <a
          href="#{item.path}"
          class="nav-link"
          class:active={isActive(item.path)}
          onclick={(e) => go(item.path, e)}
        >
          <Icon name={item.icon} size={18} />
          <span class="nav-label">{item.label}</span>
          {#if count}
            <span class="nav-badge num">{count}</span>
          {/if}
        </a>
      {/each}
    </nav>

    <div class="sidebar-foot">
      <!-- Settings — owner only, and deliberately NOT in the nav rail above.
           Sam opens this twice a year (seasonal re-pricing, a changed Google
           listing); giving it a slot beside Jobs and Comms would overstate it.
           It sits with the chassis links instead, one tap from anywhere and
           reachable on a phone through the same drawer. -->
      {#if isAdminView()}
        <a
          href="#/settings"
          class="foot-link"
          class:active={isActive('/settings')}
          onclick={(e) => go('/settings', e)}
        >
          <Icon name="settings" size={18} />
          <span>Settings</span>
        </a>
      {/if}
      {#if platformDoor}
        <a href="#/platform" class="foot-link">
          <Icon name="dashboard" size={14} />
          <span>CrewDocket admin</span>
        </a>
      {/if}
      <!-- Help — the how-to guides, in a sheet over whatever you're on. -->
      <button type="button" class="foot-link foot-btn" onclick={() => window.dispatchEvent(new CustomEvent('help:open'))}>
        <Icon name="help" size={18} />
        <span>Help</span>
        {#if newsDot}<span class="news-dot" title="Something new"></span>{/if}
      </button>

    {#if viewerOpen}
      <div class="viewer-menu">
        <p class="vm-label">Signed in as</p>
        <div class="vm-current">
          <span class="vm-mark" data-role={(store.currentUser?.role === 'admin' || store.currentUser?.role === 'owner') ? 'admin' : 'cleaner'}>
            {initials(store.currentUser?.displayName || store.currentUser?.email || '?')}
          </span>
          <span class="vm-current-text">
            <span class="vm-current-name">{store.currentUser?.displayName || store.currentUser?.email || ''}</span>
            <span class="vm-current-role">{roleWord(store.currentUser?.role)}</span>
          </span>
        </div>

        {#if (store.currentUser?.role === 'admin' || store.currentUser?.role === 'owner') && cleanerOptions().length > 0}
          <p class="vm-label">View as</p>
          <button
            class="vm-item"
            class:active={!store.viewAsOverride}
            onclick={() => pickViewer('admin')}
            type="button"
          >
            <span class="vm-mark" data-role="admin">{initials(store.currentUser?.displayName || store.currentUser?.email || '?')}</span>
            <span class="vm-label-text">You</span>
            {#if !store.viewAsOverride}<Icon name="check" size={14} />{/if}
          </button>
          {#each cleanerOptions() as cn}
            <button
              class="vm-item"
              class:active={store.viewAsOverride === cn}
              onclick={() => pickViewer(cn)}
              type="button"
            >
              <span class="vm-mark" data-role="cleaner">{initials(cn)}</span>
              <span class="vm-label-text">{cn.charAt(0).toUpperCase() + cn.slice(1)}</span>
              {#if store.viewAsOverride === cn}<Icon name="check" size={14} />{/if}
            </button>
          {/each}
        {/if}

        <button class="vm-item vm-signout" onclick={doSignOut} type="button">
          <span class="vm-mark vm-mark-out"><Icon name="arrow-left" size={12} /></span>
          <span class="vm-label-text">Sign out</span>
        </button>
      </div>
    {/if}

    <button class="viewer-btn" type="button" onclick={() => viewerOpen = !viewerOpen} aria-expanded={viewerOpen}>
      <span class="viewer-mark" data-role={store.viewAs === 'admin' ? 'admin' : 'cleaner'}>{viewerInitials(store.viewAs)}</span>
      <span class="viewer-text">
        <span class="viewer-name">{viewerName()}</span>
        <span class="viewer-role">{
          store.viewAs === 'admin' ? 'Owner'
          : isSalesView() ? 'Sales'
          : 'Crew'
        }</span>
      </span>
      <span class="viewer-caret" class:open={viewerOpen}><Icon name="chevron-right" size={16} /></span>
    </button>

    </div>
  </aside>

  <div class="content">
    <header class="topbar" class:viewing={!!store.viewAsOverride}>
      <!-- Place identity: group / page. Fills what was dead topbar space and
           anchors "where am I" without waiting for the band to render. On
           phones this IS the page title — the one line of chrome text. -->
      <div class="crumb" class:under-large={largeTitleInView} aria-hidden="true">
        {#if currentNavItem}
          {#if currentNavItem.group}<span class="crumb-group">{currentNavItem.group}</span><span class="crumb-sep">/</span>{/if}
          <span class="crumb-page">{currentNavItem.label}</span>
        {:else if offNavTitle}
          <!-- Sheet-only destinations that live in no nav array (Settings)
               still name themselves, on every width — the desktop crumb read
               "• Live" with no page in it. -->
          <span class="crumb-page">{offNavTitle}</span>
        {/if}
      </div>

      <!-- Folds in the ambient connectivity signal: data can be 'ready'
           (served from cache) while the phone has no working network — the
           pill saying "Live" in that state was a lie. -->
      <div class="sync-pill" class:syncing={store.loadState === 'loading'} class:offline={store.loadState === 'error' || !net.online}>
        <span class="sync-dot"></span>
        <span class="sync-label">
          {#if store.loadState === 'loading'}Connecting…
          {:else if store.loadState === 'error' || !net.online}Offline
          {:else}Live
          {/if}
        </span>
      </div>

      {#if demo}
        <!-- Phone/tablet half of the same fact: below 960 the sidebar (and
             its badge) is gone, so the chip rides the topbar instead of a
             fixed slab over the bottom of the screen, where it covered the
             Calendar lift bar and the Jobs bulk bar. -->
        <button type="button" class="demo-chip" title="A sample business — nothing here is real. Tap for more." onclick={() => window.dispatchEvent(new CustomEvent('demo:about'))}>Sample</button>
      {/if}

      {#if updateReady}
        <!-- A new build is live and this page's old chunks are gone from the
             cache. Quiet chip, not a modal: the tap is theirs to take. -->
        <span class="update-chip">
          <button class="update-btn" type="button" onclick={() => location.reload()} title="A new version is ready — tap to reload">
            <span class="update-dot"></span>
            <span class="uw-long">Update ready — Reload</span>
            <span class="uw-short">Update</span>
          </button>
          <button class="update-dismiss" type="button" onclick={() => updateDismissed = updateVersion} aria-label="Dismiss update reminder">
            <Icon name="close" size={10} />
          </button>
        </span>
      {/if}

      <!-- Impersonation warning. Gated on the OVERRIDE, not on `viewAs !==
           'admin'`: viewAs is a cleaner's or salesperson's own name when they
           are signed in as themselves, so the old test showed every non-owner
           a permanent "Viewing as Duk" banner about themselves — with an exit
           × that the store then refused to act on, because there was no
           impersonation to exit. Only an owner can be in this state. -->
      {#if store.viewAsOverride}
        <span class="view-pill">
          <span class="vp-word">Viewing as</span> <strong>{viewerName()}</strong>
          <button class="view-pill-exit" type="button" onclick={() => pickViewer('admin')} aria-label="Exit view-as mode">
            <Icon name="close" size={10} />
          </button>
        </span>
      {/if}

      <div class="topbar-spacer"></div>

      {#if nav !== cleanerNav}
        <!-- The desktop toolbar's create cluster. "Job" is the capture Sam
             makes most, one click from any page; "New" opens every other
             create flow and the two sheets — the same rows the phone's
             quick-add disc carries (quickAdd.js), which on a desktop no
             longer floats over the page. -->
        <span class="qa-cluster" role="group" aria-label="Create">
          <button class="qa-btn" type="button" title="Schedule a new job"
            onclick={() => window.dispatchEvent(new CustomEvent('quickadd:job'))}>
            <Icon name="plus" size={11} /> Job
          </button>
          {#if canManage()}
            <ActionMenu items={toolbarItems(route.pathname)} label="Create something new" align="right">
              {#snippet trigger()}
                <span class="qa-btn qa-new">New <Icon name="chevron-down" size={11} /></span>
              {/snippet}
            </ActionMenu>
          {:else}
            <button class="qa-btn" type="button" title="Add a new client"
              onclick={() => window.dispatchEvent(new CustomEvent('quickadd:client'))}>
              <Icon name="plus" size={11} /> Client
            </button>
          {/if}
        </span>
      {/if}

      <button
        class="cmdk-btn"
        type="button"
        title="Open command palette"
        onclick={() => window.dispatchEvent(new CustomEvent('cmdk:open'))}
      >
        <Icon name="search" size={12} />
        <span>Search & actions</span>
        <kbd>{MOD_KEY}K</kbd>
      </button>

      {#if canManage()}
        <!-- The assistant's desktop door. It was a second 56px cobalt disc
             floating above the quick-add disc; it is a toolbar glyph now, and
             Cmd/Ctrl+I still opens it. AuthedRoot listens for the event. -->
        <button class="tb-assist" type="button"
          title="Ask a question ({MOD_KEY}+I)" aria-label="Ask a question"
          onclick={() => window.dispatchEvent(new CustomEvent('assistant:open'))}>
          <Icon name="pulse" size={14} />
        </button>
      {/if}

      <span class="today-pill" title="Today's date">
        <Icon name="calendar" size={11} />
        {new Date().toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' })}
      </span>

      <!-- Phone topbar (≤960 only): the faux search field dies; a 44px
           search glyph keeps the palette one tap away, and the viewer
           avatar — rightmost, the thumb corner — opens the more-sheet. -->
      <button
        class="tb-search"
        type="button"
        title="Search & actions"
        aria-label="Search & actions"
        onclick={() => window.dispatchEvent(new CustomEvent('cmdk:open'))}
      >
        <Icon name="search" size={18} />
      </button>
      <button
        class="tb-avatar"
        type="button"
        aria-label="Menu"
        aria-haspopup="dialog"
        aria-expanded={moreOpen}
        onclick={() => moreOpen = true}
      >
        <span class="viewer-mark" data-role={store.viewAs === 'admin' ? 'admin' : 'cleaner'}>{viewerInitials(store.viewAs)}</span>
        {#if moreCount}<span class="tb-badge num" aria-label="{moreCount} waiting in the menu">{moreCount > 9 ? '9+' : moreCount}</span>{/if}
      </button>
    </header>

    <!-- The skip link's target; see the button at the top of this file.
         `tabindex="-1"` makes <main> programmatically focusable WITHOUT
         adding it to the tab order, so nobody's Tab sequence gains a stop —
         and it is the half that makes the skip actually work: focus has to
         MOVE, or the next Tab press resumes in the sidebar the user just
         asked to skip. -->
    <main id="main" bind:this={mainEl} tabindex="-1" class="main" class:bleed={isFullBleed} class:page-enter={pageEnter} class:fab-clear={canManage() && route.pathname !== '/settings'} class:guide-clear={guide.present && !guide.open && !guide.hush}>
      {@render children?.()}
    </main>

    <nav class="bottom-nav" class:bn-compact={store.viewAs === 'admin'} bind:this={navEl} aria-label="Mobile">
      {#each mobileNav as item (item.path)}
        {@const count = badgeFor(item.path)}
        <a
          href="#{item.path}"
          class="bn-link"
          class:bn-fab={item.fab}
          aria-label={item.fab ? 'Tell CrewDocket' : undefined}
          class:active={isActive(item.path) || (item.also || []).some(isActive)}
          aria-current={isActive(item.path) ? 'page' : undefined}
          onclick={(e) => go(item.path, e)}
        >
          <!-- The same counts the rail carries. Sam runs the day from this
               bar; a badge only the desktop sidebar renders is a number he
               never actually sees. Capped at 9+ so five tabs at 375px can't
               reflow. -->
          <span class="bn-icon">
            <Icon name={item.icon} size={20} />
            {#if count}
              <span class="bn-badge num">{count > 9 ? '9+' : count}</span>
            {/if}
          </span>
          <span class="bn-label">{item.label}</span>
        </a>
      {/each}
      <!-- The owner's bar is five: Today, Schedule, the assistant in the
           centre, Inbox, Money. A sixth "More" pushed the assistant off
           centre, and the top-bar avatar already opens the same sheet (with
           its count), so owners reach More there. Crew and sales keep it. -->
      {#if moreDests.length && store.viewAs !== 'admin'}
        <button
          type="button"
          class="bn-link"
          class:active={moreDests.some(d => isActive(d.path))}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          onclick={() => moreOpen = true}
        >
          <span class="bn-icon">
            <Icon name="more" size={20} />
            {#if moreCount}<span class="bn-badge num">{moreCount > 9 ? '9+' : moreCount}</span>{/if}
          </span>
          <span class="bn-label">More</span>
        </button>
      {/if}
    </nav>
  </div>

  {#if !net.online}
    <!-- Ambient offline state — information, never alarm. pointer-events
         off: it can't block a tap on whatever sits under it. -->
    <div class="offline-chip" role="status">
      <span class="oc-dot"></span>
      <span class="oc-text">Offline — showing what this phone has</span>
    </div>
  {/if}
</div>

{#if moreOpen}
  <!-- ─── More-sheet — the phone drawer replacement (≤960 only: the avatar
       trigger doesn't exist on desktop). A real layer on the overlay
       kernel: kernel scrim, --ease-sheet travel, dismissal stack, exit
       ghost. Portalled to <body> so the shell's recede can never scale it. -->
  <div
    bind:this={moreLayerEl}
    class="more-layer"
    data-ovl="root"
    use:portal
    use:sheetDrag={{ isTop: () => isTopSheet(moreToken), onCommit: closeMore, mq: '(max-width: 960px)' }}
    role="presentation"
    onclick={(e) => { if (e.target === e.currentTarget || e.target.dataset?.ovl === 'scrim') closeMore(); }}
  >
    <div class="more-scrim" data-ovl="scrim" aria-hidden="true"></div>
    <div
      bind:this={morePanelEl}
      class="more-sheet"
      data-ovl="panel"
      role="dialog"
      aria-modal="true"
      aria-label="Menu"
      tabindex="-1"
    >
      <div class="more-body" data-ovl="body">
        <p class="vm-label">Signed in as</p>
        <div class="vm-current">
          <span class="vm-mark" data-role={(store.currentUser?.role === 'admin' || store.currentUser?.role === 'owner') ? 'admin' : 'cleaner'}>
            {initials(store.currentUser?.displayName || store.currentUser?.email || '?')}
          </span>
          <span class="vm-current-text">
            <span class="vm-current-name">{store.currentUser?.displayName || store.currentUser?.email || ''}</span>
            <span class="vm-current-role">{roleWord(store.currentUser?.role)}</span>
          </span>
        </div>

        {#if (store.currentUser?.role === 'admin' || store.currentUser?.role === 'owner') && cleanerOptions().length > 0}
          <p class="vm-label">View as</p>
          <button
            class="vm-item"
            class:active={!store.viewAsOverride}
            onclick={() => pickViewer('admin')}
            type="button"
          >
            <span class="vm-mark" data-role="admin">{initials(store.currentUser?.displayName || store.currentUser?.email || '?')}</span>
            <span class="vm-label-text">You</span>
            {#if !store.viewAsOverride}<Icon name="check" size={14} />{/if}
          </button>
          {#each cleanerOptions() as cn}
            <button
              class="vm-item"
              class:active={store.viewAsOverride === cn}
              onclick={() => pickViewer(cn)}
              type="button"
            >
              <span class="vm-mark" data-role="cleaner">{initials(cn)}</span>
              <span class="vm-label-text">{cn.charAt(0).toUpperCase() + cn.slice(1)}</span>
              {#if store.viewAsOverride === cn}<Icon name="check" size={14} />{/if}
            </button>
          {/each}
        {/if}

        {#if moreDests.length}
          <p class="vm-label">Go to</p>
          <nav class="ms-grid" aria-label="More destinations">
            {#each moreDests as d (d.path)}
              {@const count = badgeFor(d.path)}
              <a
                href="#{d.path}"
                class="ms-tile"
                class:active={isActive(d.path)}
                onclick={(e) => { if (d.plain) { closeMore(); return; } go(d.path, e); }}
              >
                <Icon name={d.icon} size={18} />
                <span class="ms-tile-label">{d.label}</span>
                {#if count}<span class="ms-tile-badge num">{count > 9 ? '9+' : count}</span>{/if}
              </a>
            {/each}
          </nav>
        {/if}

        <button class="vm-item" onclick={() => { closeMore(); window.dispatchEvent(new CustomEvent('help:open')); }} type="button">
          <span class="vm-mark vm-mark-help"><Icon name="help" size={13} /></span>
          <span class="vm-label-text">Help</span>
          {#if newsDot}<span class="news-dot" title="Something new"></span>{/if}
        </button>
        <button class="vm-item vm-signout" onclick={() => { closeMore(); doSignOut(); }} type="button">
          <span class="vm-mark vm-mark-out"><Icon name="arrow-left" size={12} /></span>
          <span class="vm-label-text">Sign out</span>
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Every money action asks first (lib/moneyConfirm.svelte.js). -->
<MoneyConfirm />
<GlobalSheets />

<style>
  /* THE BINDING. A docket book is held along its top edge, so the one dark
     thing on screen is the strip across the top; the desk starts under its
     punched edge. Same strip on a phone and on a desktop. */
  .shell { display: grid; grid-template-columns: var(--sidebar-w) minmax(0, 1fr); min-height: 100vh; min-height: 100dvh; }
  .brand-mark, .topbar { position: relative; background: var(--ink); color: #fff; }
  .brand-mark::after, .topbar::after {
    content: ''; position: absolute; inset: auto 0 0; height: 5px; pointer-events: none;
    background: radial-gradient(circle at 50% 100%, var(--desk) 0 3px, transparent 3.5px) 0 0 / 13px 5px repeat-x;
  }

  /* ── Side: index tabs ── */
  .sidebar { position: sticky; top: 0; height: 100vh; height: 100dvh; display: flex; flex-direction: column; background: var(--desk); border-right: 1px solid var(--rule-2); z-index: 50; overflow: hidden; }
  .brand-mark { display: flex; align-items: center; gap: 10px; min-height: calc(var(--topbar-h) + var(--safe-t)); padding: var(--safe-t) 14px 3px calc(14px + var(--safe-l)); flex: none; }
  .brand-sq { width: 30px; height: 30px; flex: none; background: url("/crewdocket-mark.svg") center / contain no-repeat; border-radius: 5px; box-shadow: 0 0 0 1px rgba(255, 255, 255, .16); }
  .brand-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.15; }
  .brand-wmk { font-size: var(--t-base); font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .brand-sub { font-size: var(--t-xs); color: #B9C2D6; }

  .nav { display: flex; flex-direction: column; gap: 2px; flex: 1; overflow-y: auto; overscroll-behavior-y: contain; padding: 14px 0 10px calc(10px + var(--safe-l)); }
  .nav-group { font-size: var(--t-xs); font-weight: 500; color: var(--ink-faint); margin: 14px 0 2px; padding: 0 12px; }
  .nav-group:first-child { margin-top: 0; }
  .nav-link { display: flex; align-items: center; gap: 11px; min-height: 42px; padding: 0 14px 0 12px; border: 1px solid transparent; border-right: 0; border-radius: var(--r-lg) 0 0 var(--r-lg); color: #2D364C; text-decoration: none; font-size: var(--t-base); font-weight: 500; position: relative; }
  .nav-link :global(svg) { color: var(--ink-soft); }
  @media (hover: hover) { .nav-link:hover { background: rgba(255, 255, 255, .6); } }
  .nav-link:active { background: #fff; }
  .nav-link.active { background: #fff; border-color: var(--rule-2); color: var(--ink); font-weight: 700; box-shadow: inset 4px 0 0 var(--carbon); }
  .nav-link.active :global(svg) { color: var(--carbon); }
  .nav-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .nav-badge { flex: none; font-size: var(--t-sm); font-weight: 600; color: var(--ink-soft); }
  .nav-link.active .nav-badge { color: var(--ink); }

  .sidebar-foot { border-top: 1px solid var(--rule-2); display: flex; flex-direction: column; gap: 2px; padding: 8px 10px calc(10px + var(--safe-b)) calc(10px + var(--safe-l)); }
  .foot-btn { appearance: none; background: none; border: 0; font: inherit; cursor: pointer; text-align: left; }
  .foot-link { display: flex; align-items: center; gap: 11px; min-height: 38px; padding: 0 12px; border-radius: var(--r-lg); color: var(--ink-soft); font-size: var(--t-base); font-weight: 500; text-decoration: none; }
  .foot-link :global(svg) { width: 18px; height: 18px; }
  @media (hover: hover) { .foot-link:hover { color: var(--ink); background: rgba(255, 255, 255, .6); } }
  .foot-link.active { color: var(--ink); font-weight: 700; background: #fff; box-shadow: inset 4px 0 0 var(--carbon); }
  .news-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--carbon); margin-left: auto; flex: none; }

  .viewer-btn { appearance: none; display: flex; align-items: center; gap: 10px; margin-top: 6px; padding: 8px 10px; min-height: 52px; background: #fff; border: 1px solid var(--rule-2); border-radius: var(--r-lg); color: inherit; font: inherit; text-align: left; cursor: pointer; }
  @media (hover: hover) { .viewer-btn:hover { border-color: var(--line-3); } }
  .viewer-mark, .vm-mark { width: 34px; height: 34px; flex: none; display: grid; place-items: center; border-radius: var(--r-md); font-weight: 700; font-size: var(--t-sm); background: var(--ink); color: #fff; }
  .viewer-mark[data-role="cleaner"], .vm-mark[data-role="cleaner"] { background: var(--pink); color: var(--ink); box-shadow: inset 0 0 0 1px var(--pink-2); }
  .viewer-text { display: flex; flex-direction: column; min-width: 0; flex: 1; line-height: 1.2; }
  .viewer-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .viewer-role { font-size: var(--t-sm); color: var(--ink-soft); }
  .viewer-caret { display: inline-flex; color: var(--ink-soft); transform: rotate(90deg); transition: transform var(--d-fast); }
  .viewer-caret.open { transform: rotate(-90deg); }
  .viewer-menu { background: #fff; border: 1px solid var(--rule-2); border-radius: var(--r-lg); padding: 6px; display: flex; flex-direction: column; gap: 1px; box-shadow: var(--shadow-2); }
  .vm-label { font-size: var(--t-xs); font-weight: 500; color: var(--ink-soft); padding: 8px 8px 3px; margin: 0; }
  .vm-item { appearance: none; display: flex; align-items: center; gap: 10px; min-height: 42px; padding: 4px 8px; background: none; border: 0; border-radius: var(--r-md); color: var(--ink); font: inherit; font-weight: 500; text-align: left; cursor: pointer; }
  .vm-item .vm-mark { width: 28px; height: 28px; font-size: var(--t-xs); }
  @media (hover: hover) { .vm-item:hover { background: var(--sheet-2); } }
  .vm-item:active { background: var(--sheet-2); }
  .vm-item.active { background: var(--carbon-wash); font-weight: 700; }
  .vm-mark.vm-mark-help, .vm-mark.vm-mark-out { background: none; color: var(--ink-soft); box-shadow: inset 0 0 0 1px var(--rule-2); }
  .vm-label-text { flex: 1; }
  .vm-current { display: flex; align-items: center; gap: 10px; padding: 8px; }
  .vm-current-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.2; }
  .vm-current-name { font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .vm-current-role { font-size: var(--t-sm); color: var(--ink-soft); }

  /* ── Content and the strip above it ── */
  .content { display: flex; flex-direction: column; min-width: 0; height: 100vh; height: var(--app-h, 100dvh); overflow: hidden; }
  .topbar { z-index: 40; display: flex; align-items: center; gap: 12px; flex-shrink: 0; min-height: calc(var(--topbar-h) + var(--safe-t)); padding: var(--safe-t) calc(20px + var(--safe-r)) 3px 24px; }
  .crumb { display: inline-flex; align-items: baseline; gap: 8px; min-width: 0; overflow: hidden; white-space: nowrap; }
  .crumb-group, .crumb-sep { display: none; }
  .crumb-page { font-size: var(--t-md); font-weight: 700; color: #fff; overflow: hidden; text-overflow: ellipsis; }
  .topbar-spacer { flex: 1; }
  .sync-pill { display: inline-flex; align-items: center; gap: 7px; font-size: var(--t-sm); font-weight: 600; color: #fff; white-space: nowrap; flex-shrink: 0; }
  .sync-pill:not(.syncing, .offline) { display: none; }          /* says something only when something is wrong */
  .sync-pill.offline { padding: 4px 9px; background: var(--stamp-red); border-radius: var(--r-md); }
  .sync-dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
  .view-pill { display: inline-flex; align-items: center; gap: 7px; min-height: 32px; padding: 0 6px 0 11px; font-size: var(--t-sm); font-weight: 500; color: var(--ink); background: var(--pink); border-radius: var(--r-md); white-space: nowrap; flex-shrink: 0; }
  .view-pill strong { font-weight: 700; }
  .view-pill-exit { appearance: none; position: relative; width: 24px; height: 24px; min-height: 24px; display: inline-flex; align-items: center; justify-content: center; background: none; border: 0; color: var(--ink); cursor: pointer; }
  .view-pill-exit::after { content: ''; position: absolute; inset: -10px; }
  .update-chip { display: inline-flex; align-items: center; white-space: nowrap; flex-shrink: 0; background: #fff; border-radius: var(--r-md); }
  .update-btn { appearance: none; display: inline-flex; align-items: center; min-height: 32px; padding: 0 6px 0 11px; background: none; border: 0; color: var(--carbon); font: inherit; font-size: var(--t-sm); font-weight: 700; cursor: pointer; }
  .update-dot, .uw-short { display: none; }
  .update-dismiss { appearance: none; width: 30px; height: 32px; min-height: 32px; display: inline-flex; align-items: center; justify-content: center; background: none; border: 0; color: var(--ink-soft); cursor: pointer; }
  .demo-chip { appearance: none; display: none; min-height: 28px; padding: 0 9px; background: none; border: 1px solid rgba(255, 255, 255, .34); border-radius: var(--r-md); color: #DDE3F0; font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer; }
  .today-pill { font-size: var(--t-sm); color: #B9C2D6; white-space: nowrap; flex-shrink: 0; }
  .today-pill :global(svg) { display: none; }

  .cmdk-btn { appearance: none; display: inline-flex; align-items: center; gap: 10px; flex: 0 1 270px; min-width: 150px; height: 38px; padding: 0 8px 0 12px; background: rgba(255, 255, 255, .10); border: 1px solid rgba(255, 255, 255, .20); border-radius: var(--r-lg); color: #DDE3F0; font: inherit; font-size: var(--t-sm); white-space: nowrap; cursor: pointer; }
  .cmdk-btn span { flex: 1; text-align: left; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .cmdk-btn kbd { font: inherit; font-size: var(--t-xs); color: #B9C2D6; padding: 2px 6px; border: 1px solid rgba(255, 255, 255, .22); border-radius: 3px; }
  @media (hover: hover) { .cmdk-btn:hover, .tb-assist:hover, .qa-btn:not(.qa-new):hover { background: rgba(255, 255, 255, .18); } }
  .qa-cluster { display: inline-flex; gap: 8px; flex-shrink: 0; }
  .qa-btn, .tb-assist { appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 38px; padding: 0 14px; background: rgba(255, 255, 255, .10); border: 1px solid rgba(255, 255, 255, .20); border-radius: var(--r-lg); color: #fff; font: inherit; font-size: var(--t-sm); font-weight: 600; white-space: nowrap; cursor: pointer; }
  .qa-new { background: #fff; border-color: #fff; color: var(--ink); }
  .tb-assist { width: 38px; padding: 0; flex-shrink: 0; }
  .tb-search, .tb-avatar { display: none; appearance: none; width: 46px; height: 46px; padding: 0; align-items: center; justify-content: center; background: none; border: 0; border-radius: var(--r-lg); color: #fff; flex-shrink: 0; cursor: pointer; position: relative; }
  .tb-avatar .viewer-mark { background: #fff; color: var(--ink); }
  .tb-avatar .viewer-mark[data-role="cleaner"] { background: var(--pink); }
  .tb-badge, .bn-badge { position: absolute; min-width: 19px; height: 19px; padding: 0 5px; border-radius: 10px; background: var(--carbon); color: #fff; font-size: 12px; font-weight: 700; line-height: 19px; text-align: center; pointer-events: none; }
  .tb-badge { top: 1px; right: -2px; box-shadow: 0 0 0 2px var(--ink); }
  .topbar :global(:is(button, a):focus-visible), .brand-mark :global(:focus-visible) { outline-color: #fff; }

  .skip-link { font: inherit; cursor: pointer; }
  .main { flex: 1; width: 100%; min-height: 0; overflow-y: auto; overscroll-behavior-y: contain; -webkit-overflow-scrolling: touch; padding: 26px calc(28px + var(--safe-r)) calc(64px + var(--safe-b)) 28px; }
  .main:focus { outline: none; }
  .main > :global(*) { max-width: var(--content-max); margin-inline: auto; }
  .main.bleed { padding: 0; display: flex; flex-direction: column; overflow: hidden; }
  .main.bleed > :global(*) { max-width: none; margin-inline: 0; }

  /* ── Phone tab bar ── */
  .bottom-nav { display: none; position: relative; z-index: 60; background: #fff; border-top: 1px solid var(--rule-2); padding: 0 var(--safe-r) var(--safe-b) var(--safe-l); }
  .bn-link { flex: 1; min-width: 0; min-height: 60px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; padding: 6px 2px 5px; color: var(--ink-soft); text-decoration: none; font-size: var(--t-xs); font-weight: 600; position: relative; }
  button.bn-link { appearance: none; background: none; border: 0; font-family: inherit; line-height: inherit; cursor: pointer; }
  .bn-label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bn-icon { position: relative; display: inline-flex; }
  .bn-icon :global(svg) { width: 23px; height: 23px; }
  .bn-badge { top: -7px; left: 100%; margin-left: -9px; background: var(--ink); box-shadow: 0 0 0 2px #fff; }
  .bn-link.active { color: var(--carbon); }
  .bn-link.active::before { content: ''; position: absolute; top: -1px; left: 14%; right: 14%; height: 4px; border-radius: 0 0 3px 3px; background: var(--carbon); }
  .bn-link.bn-fab { flex: 0 0 68px; }
  .bn-link.bn-fab .bn-label, .bn-link.bn-fab::before { display: none; }
  .bn-link.bn-fab .bn-icon { width: 54px; height: 48px; display: grid; place-items: center; border-radius: var(--r-xl); background: var(--carbon); color: #fff; }
  .bn-link.bn-fab.active .bn-icon { background: var(--carbon-2); }

  .offline-chip { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(14px + var(--safe-b)); z-index: 70; display: inline-flex; align-items: center; gap: 8px; max-width: calc(100vw - var(--safe-l) - var(--safe-r) - 24px); padding: 8px 13px; background: var(--ink); color: #fff; border-radius: var(--r-lg); font-size: var(--t-sm); font-weight: 600; white-space: nowrap; box-shadow: var(--shadow-2); pointer-events: none; }
  .oc-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--canary-2); flex: none; }
  .oc-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }

  @media (max-width: 1180px) { .today-pill { display: none; } }
  @media (max-width: 960px) {
    /* Pinned to the screen's edges, not sized by 100dvh: iOS can report a
       stale height after the app comes back from the background. With the
       keyboard up, --app-h is the visible height. */
    .shell { grid-template-columns: minmax(0, 1fr); position: fixed; inset: 0; min-height: 0; }
    .content { height: 100%; }
    :global(html[style*="--app-h"]) .shell { bottom: auto; height: var(--app-h); }
    .sidebar, .cmdk-btn, .qa-cluster, .tb-assist, .topbar-spacer, .vp-word, .uw-long, .update-dismiss { display: none; }
    .topbar { gap: 8px; padding: var(--safe-t) calc(8px + var(--safe-r)) 3px calc(16px + var(--safe-l)); }
    .crumb { flex-shrink: 0; transition: opacity 160ms; }
    .crumb.under-large { opacity: 0; }
    .crumb-page { font-size: 20px; }
    .demo-chip { display: inline-flex; align-items: center; }
    .topbar.viewing :is(.demo-chip, .update-chip) { display: none; }
    .view-pill strong { max-width: 96px; overflow: hidden; text-overflow: ellipsis; }
    .uw-short { display: inline; } .update-btn { padding: 0 11px; }
    .tb-search, .tb-avatar { display: inline-flex; } .tb-search { margin-left: auto; }
    .main { padding: 16px calc(14px + var(--safe-r)) 40px calc(14px + var(--safe-l)); }
    .main.guide-clear:not(.bleed) { padding-bottom: 150px; }
    .bottom-nav { display: flex; }
    .kb-up :is(.bottom-nav, .offline-chip) { display: none; }
    .kb-up .main:not(.bleed) { padding-bottom: calc(48px + var(--safe-b)); }
    .offline-chip { bottom: calc(var(--tabbar-h) + var(--safe-b) + 12px); }
    :global(body.comms-convo) :is(.topbar, .bottom-nav) { display: none; }
    .main.page-enter > :global(*) { animation: pageEnter 160ms var(--ease-out) backwards; }
  }
  @keyframes pageEnter { from { opacity: 0; } to { opacity: 1; } }
  @media (max-height: 450px) and (pointer: coarse) { .topbar { min-height: calc(46px + var(--safe-t)); } .bn-link { flex-direction: row; gap: 10px; min-height: 46px; } .bn-link.bn-fab .bn-icon { height: 40px; } }

  /* ── Menu sheet (phone) ── */
  .more-layer { position: fixed; inset: 0; z-index: var(--z-modal); display: flex; align-items: flex-end; justify-content: center; }
  .more-scrim { position: absolute; inset: 0; background: rgba(18, 24, 43, .55); animation: msScrimIn var(--d-sheet-in) var(--ease-sheet) both; }
  .more-sheet { position: relative; width: 100%; max-width: 640px; max-height: calc(88dvh - var(--safe-t)); background: var(--desk); border-radius: 10px 10px 0 0; box-shadow: var(--shadow-3); display: flex; flex-direction: column; overflow: hidden; animation: msSheetUp var(--d-sheet-in) var(--ease-sheet) both; }
  .more-body { padding: 20px calc(14px + var(--safe-r)) calc(16px + var(--safe-b)) calc(14px + var(--safe-l)); overflow-y: auto; overscroll-behavior-y: contain; display: flex; flex-direction: column; gap: 2px; min-height: 0; }
  .more-body .vm-item { min-height: 52px; } .more-body .vm-label { font-size: var(--t-sm); padding-top: 12px; }
  .ms-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 4px 0 8px; }
  .ms-tile { display: flex; align-items: center; gap: 11px; min-height: 60px; padding: 10px 14px; background: #fff; border: 1px solid var(--rule-2); border-radius: var(--r-lg); color: var(--ink); text-decoration: none; font-weight: 600; }
  .ms-tile :global(svg) { color: var(--ink-soft); flex: none; width: 21px; height: 21px; }
  .ms-tile:active { background: var(--sheet-2); }
  .ms-tile.active { border-color: var(--carbon); box-shadow: inset 4px 0 0 var(--carbon); }
  .ms-tile-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ms-tile-badge { font-size: var(--t-sm); font-weight: 700; color: var(--ink-soft); }
  .more-sheet::after { content: ''; position: absolute; top: 8px; left: 50%; width: 40px; height: 4px; margin-left: -20px; border-radius: 2px; background: #A9B2C2; pointer-events: none; }
  @keyframes msScrimIn { from { opacity: 0; } to { opacity: 1; } }
  @keyframes msSheetUp { from { transform: translateY(100%); } to { transform: none; } }
  .more-layer:global(.is-closing) { pointer-events: none; }
  .more-layer:global(.is-closing) .more-sheet :global(*) { animation: none !important; }
  .more-layer:global(.is-closing) .more-scrim { animation: msScrimOut var(--exit-ms, var(--d-scrim-out)) var(--ease-sheet) both; }
  .more-layer:global(.is-closing) .more-sheet { animation: msSheetDown var(--exit-ms, var(--d-sheet-out)) var(--ease-sheet) both; }
  @keyframes msScrimOut { from { opacity: var(--exit-op, 1); } to { opacity: 0; } }
  @keyframes msSheetDown { from { transform: var(--exit-from, translateY(0)); } to { transform: translateY(100%); } }
</style>
