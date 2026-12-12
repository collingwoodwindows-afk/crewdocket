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
  const badge    = $derived.by(() => {
    const parts = String(appName() || '').trim().split(/\s+/).filter(Boolean);
    return parts.length > 1 ? parts.slice(1).join(' ').toUpperCase() : '';
  });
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
    { path: '/sales',     label: 'Quotes',    icon: 'leads',     group: 'People', also: ['/leads', '/quotes'] },
    { path: '/tell',      label: 'Tell CrewDocket', icon: 'sparkle', group: 'Assistant' }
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
    { path: '/tell',      label: 'Tell',     icon: 'sparkle', fab: true },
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
    // `also` too, as the tab bar does: /jobs and /calendar light the Schedule
    // tab, and the topbar named nothing on them (just "• Sample").
    nav.find(n => isActive(n.path)) || nav.find(n => (n.also || []).some((p) => isActive(p))) || null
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
      <span class="viewer-caret" class:open={viewerOpen}><Icon name="arrow-left" size={14} /></span>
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
          <Icon name="settings" size={14} />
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
        <Icon name="help" size={14} />
        <span>Help</span>
        {#if newsDot}<span class="news-dot" title="Something new"></span>{/if}
      </button>

      <!-- Brand mark — small wordmark above the legacy link. Anchors the
           sidebar visually. Operator's wordmark + product badge, resolved:
           see the Identity block in the script. -->
      <div class="brand-mark" title={brandTitle}>
        <span class="brand-sq"></span>
        <span class="brand-text">
          <span class="brand-wmk">{wordmark}</span>
          {#if badge}<span class="brand-sub">{badge}</span>{/if}
          {#if demo}<span class="brand-sub brand-sub-demo" title="Sandbox — synthetic data, no login. Changes reset on reload.">Sandbox</span>{/if}
        </span>
      </div>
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
  .shell {
    display: grid;
    grid-template-columns: var(--sidebar-w) 1fr;
    min-height: 100vh;
    min-height: 100dvh;
  }

  /* ─────── Sidebar — Atlas calm rail ───────
     A solid matte panel built into the chassis. No glass blur, no blueprint
     grid, no heavy shadow — just a clean dark rail with one hairline edge.
     Tighter padding than before so the nav reads as a confident, compact
     instrument list. */
  .sidebar {
    position: sticky;
    top: 0;
    height: 100vh;
    height: 100dvh;
    display: flex;
    flex-direction: column;
    /* INSET LAW rule 1 (app.css) — UNGATED, and that is the point. The rail
       is a 100dvh column that touches the top, left and bottom edges of the
       viewport, so it pays on all three. The insets used to live only inside
       the ≤960 block, which meant they were declared exactly where this
       element does not exist: the sidebar is display:none below 960. Every
       touch device WIDER than the breakpoint — an iPad in the crew's hands,
       which app.css:409 already names as a real device — rendered the viewer
       card under the status bar and the Legacy link under the home
       indicator. An inset written inside a media query is an inset that is
       missing on every device outside it. env() is 0px on a desktop browser,
       so this is byte-identical there. */
    padding: calc(var(--s-4) + var(--safe-t))
             10px
             calc(var(--s-4) + var(--safe-b))
             calc(10px + var(--safe-l));
    /* CARBON rail: flat, one shade below the canvas surfaces, hairline edge.
       The nav is furniture — it should disappear until needed. */
    background: rgba(255, 255, 255, 0.82);
    -webkit-backdrop-filter: saturate(180%) blur(16px);
    backdrop-filter: saturate(180%) blur(16px);
    border-right: 1px solid var(--line);
    z-index: 50;
    gap: var(--s-3);
    overflow: hidden;
  }

  /* Viewer card — top of the rail: identity + role + view-as switcher. Solid
     matte chip on the rail, calm hover. The cobalt monogram is the brand. */
  .viewer-btn {
    appearance: none;
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 9px 11px 9px 9px;
    border-radius: var(--r-md);
    background: var(--bg-3);
    border: 1px solid var(--panel-line);
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition:
      background var(--d-fast) var(--ease-out),
      border-color var(--d-fast) var(--ease-out);
    position: relative;
    z-index: 1;
  }
  /* Hover is a MOUSE treatment — on touch, iOS applies :hover on tap and
     leaves it lit until the next tap somewhere else, so every ungated hover
     in this chassis was a state that stuck. All of them now sit behind
     (hover: hover); the press answer on touch is the :active twin beside
     each one, which fires while the finger is down and releases cleanly. */
  @media (hover: hover) {
    .viewer-btn:hover {
      /* One step above --bg-3 on the true-neutral ramp (the old #21262F was
         blue-tinted pre-CARBON DNA). */
      background: #F1F5F9;
      border-color: var(--line-2);
    }
  }
  .viewer-btn:active {
    background: #F1F5F9;
    border-color: var(--line-2);
  }
  .viewer-mark {
    width: 34px;
    height: 34px;
    border-radius: var(--r-sm);
    color: white;
    font-weight: 600;
    font-size: var(--t-label);
    display: flex;
    align-items: center;
    justify-content: center;
    letter-spacing: 0.04em;
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.168) inset;
    flex-shrink: 0;
  }
  /* CARBON: flat fills — cobalt is the brand mark, cleaners get a quiet
     neutral chip. No gradients, no glow. */
  .viewer-mark[data-role="admin"]   { background: var(--cwc-cobalt); }
  .viewer-mark[data-role="cleaner"] { background: rgba(15, 23, 42, 0.12); color: var(--ink-1); }
  .viewer-text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
  .viewer-name { font-size: var(--t-sm); font-weight: 600; letter-spacing: -0.01em; }
  .viewer-role { font-size: var(--t-label); color: var(--ink-3); letter-spacing: 0; font-weight: 600; }
  .viewer-caret {
    transform: rotate(180deg);
    color: var(--ink-3);
    transition: transform var(--d-fast) var(--ease-out);
    display: inline-flex;
  }
  .viewer-caret.open { transform: rotate(-90deg); color: var(--ink-1); }

  .viewer-menu {
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    padding: var(--s-2);
    display: flex;
    flex-direction: column;
    gap: 2px;
    box-shadow: var(--shadow-2);
    animation: dropIn var(--d-norm) var(--ease-out);
  }
  @keyframes dropIn {
    from { opacity: 0; transform: translateY(-4px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  .vm-label {
    font-size: var(--t-label);
    color: var(--ink-3);
    letter-spacing: 0;
    font-weight: 600;
    padding: 4px 8px 2px;
  }
  .vm-item {
    appearance: none;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 8px;
    border-radius: var(--r-sm);
    background: transparent;
    border: none;
    color: var(--ink-1);
    cursor: pointer;
    font: inherit;
    font-size: var(--t-sm);
    text-align: left;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .vm-item:hover { background: rgba(15, 23, 42, 0.06); color: var(--ink-0); }
  }
  .vm-item:active { background: rgba(15, 23, 42, 0.084); color: var(--ink-0); }
  .vm-item.active { background: var(--accent-fill); color: var(--ink-0); }
  .vm-mark {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    color: white;
    font-weight: 600;
    font-size: var(--t-xs);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .vm-mark[data-role="admin"]   { background: var(--cwc-cobalt); }
  .vm-mark[data-role="cleaner"] { background: rgba(15, 23, 42, 0.12); color: var(--ink-1); }
  .vm-mark.vm-mark-help { background: rgba(15, 23, 42, 0.072); color: var(--ink-1); border: 1px solid var(--line-2); }
  .vm-mark.vm-mark-out { background: rgba(248,113,113,0.18); color: var(--negative); border: 1px solid rgba(248,113,113,0.40); }
  .vm-label-text { flex: 1; font-weight: 600; }
  .vm-signout { margin-top: 8px; border-top: 1px solid var(--line); padding-top: 10px; color: var(--negative); }
  @media (hover: hover) {
    .vm-signout:hover { background: rgba(248,113,113,0.10); color: var(--negative); }
  }
  .vm-signout:active { background: rgba(248,113,113,0.14); color: var(--negative); }

  .vm-current {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: var(--r-md);
    background: var(--accent-fill);
    border: 1px solid var(--accent-edge);
    margin-bottom: 8px;
  }
  .vm-current-text { display: flex; flex-direction: column; min-width: 0; }
  .vm-current-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vm-current-role {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0;
    color: var(--ink-3);
  }

  .nav {
    display: flex;
    flex-direction: column;
    gap: 1px;
    flex: 1;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    /* A fling that ends this short list must die here — chaining would
       scroll the page BEHIND the open drawer, so closing it revealed a
       page that had silently moved. */
    overscroll-behavior-y: contain;
    margin-top: var(--s-2);
  }
  .nav-link {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 8px 12px 8px 14px;
    border-radius: var(--r-md);
    color: var(--ink-2);
    text-decoration: none;
    font-size: var(--t-sm);
    font-weight: 500;
    transition:
      background var(--d-fast) var(--ease-out),
      color var(--d-fast) var(--ease-out);
    position: relative;
  }
  .nav-link :global(svg) { color: var(--ink-3); transition: color var(--d-fast) var(--ease-out), transform var(--d-norm) var(--ease-spring); }
  @media (hover: hover) {
    .nav-link:hover {
      color: var(--ink-0);
      background: rgba(15, 23, 42, 0.06);
    }
    /* No hover nudge on the nav glyph. It fired on the single most-hovered
       control in the app — every rail item, every time the pointer crosses
       the sidebar — and a 1px slide plus a 6% scale on a 16px icon reads as
       the icon wobbling. Colour alone. */
    .nav-link:hover :global(svg) { color: var(--ink-1); }
  }
  /* Press fill — declared BEFORE .nav-link.active on purpose: pressing the
     row you're already on stays cobalt (the .active rule wins the tie),
     while pressing any other row answers immediately. No icon nudge under
     a finger — nothing should move while being touched. */
  .nav-link:active {
    color: var(--ink-0);
    background: rgba(15, 23, 42, 0.084);
  }
  /* CARBON active nav: quiet cobalt-tinted fill + a solid 3px accent rail.
     No glow, no gradient — selection is stated once, precisely. */
  .nav-link.active {
    color: var(--accent-ink);
    font-weight: 600;
    background: #FFFFFF;
    box-shadow: 0 0 0 1px var(--line), 0 1px 2px rgba(15, 23, 42, 0.06);
  }
  .nav-link.active::before {
    content: '';
    position: absolute;
    left: 0;
    top: 9px;
    bottom: 9px;
    width: 3px;
    border-radius: 0 3px 3px 0;
    background: var(--cwc-cobalt);
  }
  .nav-link.active :global(svg) { color: var(--cwc-cobalt); }
  /* Truncation rail — long labels never push the badge; the badge never
     compresses. Atomic unit stays intact, the string gives way. */
  .nav-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* The sidebar count is a figure at the row's right edge — the Mail
     sidebar's grammar — not a capsule. On the active row it takes the row's
     cobalt so the number reads as part of the selection. */
  .nav-badge {
    flex: none;
    color: var(--ink-3);
    font-size: var(--t-xs);
    font-weight: 600;
    min-width: 18px;
    text-align: right;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
  .nav-link.active .nav-badge { color: var(--accent-ink); }

  .sidebar-foot {
    padding-top: var(--s-3);
    margin-top: auto;
    border-top: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    position: relative;
    z-index: 1;
  }
  /* Settings — a chassis link, not a nav destination. Quieter than a
     .nav-link (no badge slot, no 3px rail), louder than .back-link. */
  .foot-btn { appearance: none; background: none; border: 0; font: inherit; cursor: pointer; text-align: left; }
  .news-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--cwc-cobalt-2); margin-left: auto; flex: none; }
  .foot-link {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    margin: 0 var(--s-1);
    border-radius: var(--r-sm);
    color: var(--ink-3);
    font-size: var(--t-sm);
    font-weight: 500;
    text-decoration: none;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .foot-link :global(svg) { color: var(--ink-3); transition: color var(--d-fast) var(--ease-out); }
  @media (hover: hover) {
    .foot-link:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
    .foot-link:hover :global(svg) { color: var(--ink-1); }
  }
  .foot-link:active { color: var(--ink-0); background: rgba(15, 23, 42, 0.084); }
  .foot-link.active { color: var(--ink-0); font-weight: 600; background: rgba(5, 150, 105,0.12); }
  .foot-link.active :global(svg) { color: var(--cwc-cobalt-2); }

  /* Brand mark — the CrewDocket mark + the business's wordmark. */
  .brand-mark {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    padding: 4px 8px 4px 4px;
    color: var(--ink-3);
  }
  .brand-sq {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    /* The CrewDocket mark on its dark tile — the app icon's drawing
       (scripts/tools/render-icons.mjs), as on the sign-in card. */
    background: url("/crewdocket-mark.svg") center / contain no-repeat;
    box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.108);
    position: relative;
    flex-shrink: 0;
  }
  .brand-text {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
  }
  .brand-wmk {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ink-1);
  }
  /* Sandbox mark: the amber dot says "not the real books", the word says
     which kind. It was an amber capsule — a third boxed thing in a bar that
     already carries a title, a status dot and an update link, and the first
     to be cut off at 375px. */
  .demo-chip {
    appearance: none; background: none; border: 0; padding: 0; font: inherit; cursor: pointer;
    display: none;
    flex: none;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .demo-chip::before {
    content: ''; width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber); flex: none;
  }
  @media (max-width: 960px) { .demo-chip { display: inline-flex; align-items: center; } }
  /* The product badge beside the wordmark: a neutral hairline tag. Cobalt
     belongs to controls; the badge is identity, not a thing to press. */
  .brand-sub {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--ink-2);
    padding: 1px 5px;
    border: 1px solid var(--line-2);
    border-radius: 3px;
    background: transparent;
  }
  /* Sandbox — the same fact the topbar mark carries, in the same voice: an
     amber dot and the word. DECLARED AFTER .brand-sub, which sets the border
     shorthand and padding this has to undo. */
  .brand-sub-demo {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--ink-2);
    border: none;
    padding: 1px 0;
    letter-spacing: 0;
  }
  .brand-sub-demo::before {
    content: ''; width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber); flex: none;
  }
  .back-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    margin: 0 var(--s-1);
    border-radius: var(--r-sm);
    color: var(--ink-3);
    font-size: var(--t-label);
    text-decoration: none;
    font-weight: 600;
    letter-spacing: 0;
    opacity: 0.55;
    transition: all var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .back-link:hover {
      color: var(--ink-1);
      opacity: 1;
      background: rgba(15, 23, 42, 0.048);
    }
  }
  .back-link:active {
    color: var(--ink-1);
    opacity: 1;
    background: rgba(15, 23, 42, 0.072);
  }
  .back-link :global(svg) { opacity: 0.7; }

  /* ─────── Content ─────── */
  /* Bound content to the viewport so children can flex-fill (Calendar's
     month grid + day panel depend on a finite parent height).

     VIEWPORT UNIT — audited, and dvh is right. iOS Safari changes the
     viewport height mid-scroll as its toolbar collapses; 100vh freezes at
     the LARGE (toolbar-collapsed) height, so an app frame built on it is
     taller than the screen while the toolbar is showing and the last row of
     chrome — here, the tab bar — sits below the fold. 100dvh tracks the
     live value. The vh line above it is the fallback for engines without
     dvh and must stay FIRST; a browser that understands dvh overwrites it.
     (In practice this app never sees the collapse: .content is
     overflow:hidden and .main is the scroller, so the document itself never
     scrolls and the toolbar never retracts — and in the installed PWA there
     is no toolbar at all. dvh is still the correct unit: it is the one that
     stays true if that ever changes, and the one that shrinks with the
     Android soft keyboard. Nothing in this file may use a bare 100vh.) */
  .content {
    display: flex;
    flex-direction: column;
    min-width: 0;
    height: 100vh;
    height: var(--app-h, 100dvh);
    overflow: hidden;
  }
  /* ─── Topbar — Atlas minimal. A calm solid band with one bottom hairline.
     No glass blur, no saturate, no heavy shadow. The chrome recedes so the
     page below is the focus. */
  .topbar {
    position: sticky;
    top: 0;
    z-index: 40;
    display: flex;
    align-items: center;
    gap: var(--s-3);
    /* INSET LAW rule 1, ungated for the same reason as the sidebar: this bar
       touches the top edge at EVERY width, and the right edge at every width
       (the sidebar covers the left above 960 and pays that inset itself —
       rule 3, once per edge per chain). The ≤960 block below re-declares the
       same properties with the phone's tighter gutter; it re-states the
       insets rather than adding to them, so nothing doubles. */
    padding: calc(10px + var(--safe-t))
             calc(var(--s-5) + var(--safe-r))
             10px
             var(--s-5);
    /* CARBON chrome: solid canvas + one bottom hairline. No blur — cheap
       to scroll under, and the chrome reads as chassis, not glass. */
    background: rgba(246, 248, 250, 0.78);
    -webkit-backdrop-filter: saturate(180%) blur(16px);
    backdrop-filter: saturate(180%) blur(16px);
    border-bottom: 1px solid var(--line);
    flex-shrink: 0;
  }
  /* Sync status — silent when healthy (ink dot + 'Live'); color only when
     connecting/offline, so status speaks only when abnormal. No chrome. */
  .sync-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 2px;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .sync-pill.syncing { color: var(--cwc-cobalt-2); }
  .sync-pill.offline { color: var(--negative); }
  .sync-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  /* View-as: an amber dot, the words, the name in ink, and a plain × to
     leave. The amber capsule painted the whole state in warning colour; the
     dot is enough to say "this is not your own view", and the name is the
     part worth reading. */
  .view-pill {
    font-size: var(--t-xs);
    color: var(--ink-2);
    padding: 4px 0;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    /* State indicator — atomic. Never wraps, never crushed. */
    white-space: nowrap;
    flex-shrink: 0;
  }
  .view-pill::before {
    content: ''; width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber); flex: none;
  }
  .view-pill strong { color: var(--ink-0); font-weight: 600; }
  .view-pill-exit {
    appearance: none;
    background: var(--bg-3);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    position: relative;
    transition: background var(--d-fast) var(--ease-out);
  }
  /* 44px thumb target around the 20px glyph. */
  .view-pill-exit::after { content: ''; position: absolute; inset: -12px; }
  /* The phone floor (app.css: every button 44px tall) stretched this 20px
     circle into a 20×44 capsule. The halo above is its 44px target. */
  .view-pill-exit { min-height: 20px; flex: none; }
  @media (hover: hover) {
    .view-pill-exit:hover { background: var(--fill-hover); color: var(--ink-0); }
  }
  .view-pill-exit:active { background: var(--fill-hover); }

  /* ── Update chip — the deploy landed; this page is on the old build. Same
     quiet-pill grammar as .view-pill (state, stated once), cobalt because
     it's an invitation, not a warning. No gradient, no glow, no pulse. */
  /* A link, not a lozenge: accent words and an accent dot, no capsule. It is
     a control — the one kind of thing the accent belongs to — so the words
     carry it; the fill and ring said "tap me" a second and third time. */
  .update-chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding-right: 2px;
    background: transparent;
    border: none;
    white-space: nowrap;
    flex-shrink: 0;
    animation: chipIn var(--d-norm) var(--ease-out);
  }
  .update-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 4px 4px 10px;
    background: transparent;
    border: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }
  .update-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--accent);
    flex: none;
  }
  .uw-short { display: none; }
  .update-dismiss {
    appearance: none;
    background: rgba(5, 150, 105,0.14);
    border: none;
    color: var(--accent);
    width: 18px;
    height: 18px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .update-dismiss:hover { background: rgba(5, 150, 105,0.28); }
  }
  .update-dismiss:active { background: rgba(5, 150, 105,0.28); }
  @keyframes chipIn { from { opacity: 0; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) {
    .update-chip, .offline-chip { animation: none; }
  }

  .topbar-spacer { flex: 1; }

  /* Breadcrumb — quiet place identity on the topbar's left. Wrap discipline:
     the group/sep stay atomic, the page name truncates if the bar gets tight
     (the crumb yields before any control does). */
  .crumb {
    display: inline-flex;
    align-items: baseline;
    gap: 7px;
    min-width: 0;
    overflow: hidden;
    font-family: var(--font-display);
    letter-spacing: -0.01em;
    white-space: nowrap;
    transition: opacity 180ms var(--ease-out);
  }
  /* Phones only: the desktop crumb is a breadcrumb beside a sidebar, not a
     second title, so it always shows. The width is kept (opacity, not
     display) so nothing in the bar shifts as the title fades in. */
  @media (max-width: 960px) {
    .crumb.under-large { opacity: 0; }
    /* The sync dot rides the title (it is the title's status), so it stands
       down with it — a lone dot at the bar's left edge read as a stray mark.
       Offline or connecting, it stays: that state is never hidden. */
    .crumb.under-large + .sync-pill:not(.offline):not(.syncing) { opacity: 0; }
    .sync-pill { transition: opacity 180ms var(--ease-out); }
  }
  @media (max-width: 960px) and (prefers-reduced-motion: reduce) {
    .crumb { transition: none; }
  }
  .crumb-group {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0;
    color: var(--ink-3);
    flex: none;
  }
  .crumb-sep { color: var(--ink-3); opacity: 0.5; font-size: var(--t-xs); flex: none; }
  .crumb-page {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* The off-nav title (Settings et al) renders ≤960 only — desktop keeps
     its empty crumb for those pages, byte-for-byte. The group/sep spans
     hide on phones instead of the whole crumb: the page name IS the
     phone topbar's title now (topbar diet). */
  /* Today's date — information, not a control: quiet borderless text.
     Same voice + padding as .sync-pill (the other informational chip). */
  .today-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    padding: 4px 2px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .today-pill :global(svg) { color: var(--ink-3); }
  /* Topbar Cmd-K — Atlas: a calm solid search field. Quiet by default, a
     cobalt hairline on hover. The keycap stays a small machined chip. */
  .cmdk-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 0 8px 0 14px;
    height: 34px;
    /* Graceful shrink: sits at 260px, gives way down to 150px on tight
       mid-width bars instead of forcing the topbar to overflow. */
    flex: 0 1 260px;
    min-width: 150px;
    border-radius: var(--r-md);
    background: var(--panel);
    border: 1px solid var(--panel-line);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .cmdk-btn :global(svg) { color: var(--ink-3); transition: color var(--d-fast) var(--ease-out); flex: none; }
  .cmdk-btn span {
    flex: 1;
    text-align: left;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (hover: hover) {
    .cmdk-btn:hover {
      color: var(--ink-0);
      background: var(--bg-2);
      border-color: var(--accent-edge);
    }
    .cmdk-btn:hover :global(svg) { color: var(--cwc-cobalt-2); }
  }
  .cmdk-btn:active {
    color: var(--ink-0);
    background: var(--bg-2);
    border-color: var(--accent-edge);
  }
  /* Keycap chip — small machined key look. */
  .cmdk-btn kbd {
    font-family: var(--font-mono);
    font-size: var(--t-xs);
    background: var(--bg-3);
    padding: 3px 7px;
    border-radius: 5px;
    color: var(--ink-1);
    border: 1px solid var(--line-2);
    font-weight: 600;
    line-height: 1.2;
    box-shadow: 0 1px 0 rgba(15, 23, 42, 0.06);
    letter-spacing: 0.02em;
  }

  /* Phone topbar controls (≤960 only — the diet). Quiet 44px icon targets,
     no chrome: the glyph and the monogram carry themselves. The global
     press-opacity answers the finger. */
  .tb-search,
  .tb-avatar {
    display: none;
    appearance: none;
    background: transparent;
    border: none;
    padding: 0;
    width: 44px;
    height: 44px;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    color: var(--ink-1);
    border-radius: var(--r-md);
  }
  .tb-search:active { background: rgba(15, 23, 42, 0.072); }
  .tb-avatar { position: relative; }
  .tb-badge {
    position: absolute; top: 4px; right: 2px; min-width: 17px; height: 17px; padding: 0 4px;
    border-radius: 999px; background: var(--danger, #dc2626); color: #fff;
    font-size: 10px; font-weight: 700; line-height: 17px; text-align: center;
    box-shadow: 0 0 0 2px var(--bg-0, #fff); pointer-events: none;
  }

  /* The skip link is a <button>, so it needs the two properties a button does
     not inherit. Everything else it wears comes from app.css's
     `.skip-link:focus`, which is element-agnostic. */
  .skip-link { font: inherit; cursor: pointer; }
  /* <main> is `tabindex="-1"` purely as a focus TARGET, never a control. A
     ring drawn around the entire page region is not a useful indicator — the
     user has just pressed a control that says "skip to content", and the
     content moving under their next keypress is the confirmation. The ring
     stays on every real control. */
  .main:focus { outline: none; }
  .main {
    flex: 1;
    /* INSET LAW rule 2 — the bottom inset is a HANDOFF between .main and
       .bottom-nav, and it moves with the breakpoint:
         >960  the tab bar is display:none, so .main is the last element in
               the 100dvh column and IT owns the bottom inset (this rule);
         ≤960  the bar exists, carries its own, and the block below drops the
               inset here so it is never counted twice (rule 3);
         ≤960 + keyboard  the bar hides and hands it straight back — see the
               .kb-up rule in that block.
       Left edge above 960 belongs to the sidebar, which pays it; the right
       edge is .main's at every width. */
    padding: var(--s-5)
             calc(var(--s-6) + var(--safe-r))
             calc(var(--s-9) + var(--safe-b))
             var(--s-6);
    width: 100%;
    min-height: 0;
    overflow-y: auto;
    /* THE app scroller. Contain the fling: without this, hitting the top of
       a list hands the gesture to the document and Chrome-on-Android reads
       it as pull-to-refresh — a full app reload for overshooting a scroll.
       `contain` (not `none`) keeps the native top rubber-band physics. */
    overscroll-behavior-y: contain;
    -webkit-overflow-scrolling: touch;
  }
  /* The SCROLLER spans the full window; the CONTENT column is capped.
     max-width used to sit on .main itself, which parked the scrollbar at
     the content edge — a bar floating mid-screen on wide monitors. */
  .main > :global(*) {
    max-width: var(--content-max);
    margin-inline: auto;
  }
  /* Full-bleed pages (Calendar, Comms) own their own scroll inside.
     `flex: 1` against the viewport-bound `.content` gives the main area
     the exact remaining space after the (variable-height) topbar — more
     robust than calc(100dvh - 64px) which assumed a fixed topbar size
     and broke when the topbar grew or shrank by a couple pixels. */
  .main.bleed {
    padding: 0;
    max-width: none;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    flex: 1;
    min-height: 0;
    width: 100%;
  }
  /* Bleed pages own their full width — don't cap their children. */
  .main.bleed > :global(*) {
    max-width: none;
    margin-inline: 0;
  }

  /* ─────── Mobile bottom nav — Atlas: a calm solid bar with one top
     hairline. No glass blur. ─────── */
  .bottom-nav {
    display: none;
    position: sticky;
    bottom: 0;
    z-index: 60;
    background: var(--panel);
    border-top: 1px solid var(--panel-line);
    box-shadow: 0 -8px 24px -12px rgba(15, 23, 42, 0.12);
    /* The nav is the element at the physical bottom edge (a flex sibling of
       .main inside the 100dvh column), so IT carries the home-indicator
       inset. .main's bottom padding is plain scroll runway — safe-area was
       removed there so it isn't counted twice. Side insets cover the
       landscape notch. (Inset law rule 1 + rule 3 — app.css.) */
    padding: var(--s-2)
             var(--safe-r)
             calc(var(--s-2) + var(--safe-b))
             var(--safe-l);
  }
  .bn-link {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 8px 4px 6px;
    color: var(--ink-3);
    text-decoration: none;
    font-size: var(--t-label);
    font-weight: 600;
    transition: color var(--d-fast) var(--ease-out);
    position: relative;
  }
  /* Label rail — five tabs on a 375px screen leave ~72px each; a long
     label truncates instead of pushing its neighbours. */
  .bn-label {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Count chip on the tab icon. Anchored to the icon box, not the link, so
     it can't move when the label truncates. Solid accent under a white
     label (AA), tabular via .num, never a hit target. */
  .bn-icon { position: relative; display: inline-flex; }
  .bn-badge {
    position: absolute;
    top: -5px;
    left: 100%;
    margin-left: -8px;
    /* 18px, not 16: the count is the one number on the app's permanent phone
       chrome and it was the only type below the 11px ramp floor there. The
       pill grows with the type so the glyph keeps its breathing room. The
       anchor is `left: 100%` + a negative margin, so the extra 2px travels
       RIGHT, away from the first tab — measured at 375px the first badge's
       left edge is unmoved (39.5px inside the bar) and the last badge still
       stops 14.4px short of the bar's right edge. pointer-events: none
       below, so a bigger pill cannot eat a tap target. */
    min-width: 18px;
    height: 18px;
    padding: 0 4px;
    border-radius: var(--r-pill);
    background: var(--accent-solid);
    color: #fff;
    font-size: var(--t-xs);
    font-weight: 600;
    line-height: 18px;
    text-align: center;
    pointer-events: none;
  }
  /* Active state — cobalt label + a 2px top indicator bar so it reads at
     a glance even when the icons all look similar (calendar/clients/etc.).
     2px matches the system's horizontal indicators (tab underlines); the
     sidebar's vertical rail stays 3px. */
  /* ── Ambient offline chip — fixed bottom-center, above the tab bar on
     phones, out of every hit path. One shade up the fill ladder, one
     hairline, an amber DOT as the only colour (semantic colour as dots
     only). Calm by construction: no red, no motion beyond a fade.

     It is the one position:fixed element that lives INSIDE .shell, so while
     the recede below is running (body.sheet-open, ≤720) its fixed box is
     resolved against the scaled shell rather than the viewport. Checked and
     left alone: the recede scales about `50% 0`, so the bottom edge travels
     UP — the chip moves further from the home indicator, never onto it —
     and it recedes with the shell it belongs to, which is the intent. The
     more-sheet, which must NOT scale, is portalled to <body> instead. */
  .offline-chip {
    position: fixed;
    left: 50%;
    transform: translateX(-50%);
    bottom: calc(14px + var(--safe-b));
    z-index: 70;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 6px 12px;
    /* 100vw spans the FULL screen under viewport-fit=cover — cutout included
       — so a chip capped at 100vw-24px and centred ran its text under both
       landscape cutouts at exactly the moment the copy is longest ("Offline
       — showing what this phone has" is 260px+). The horizontal insets come
       out of the cap, not out of a gutter, because the chip is centred:
       taking them once each side keeps it symmetric. */
    max-width: calc(100vw - var(--safe-l) - var(--safe-r) - 24px);
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    border-radius: var(--r-pill);
    color: var(--ink-2);
    font-size: var(--t-label);
    font-weight: 500;
    white-space: nowrap;
    box-shadow: 0 8px 24px -12px rgba(15, 23, 42, 0.12);
    pointer-events: none;
    animation: chipIn var(--d-norm) var(--ease-out);
  }
  .oc-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
  }
  .oc-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .bn-link.active { color: var(--accent); }
  /* Solid cobalt bar — same voice as the sidebar's 3px rail. No gradient,
     no glow. */
  .bn-link.active::before {
    content: '';
    position: absolute;
    top: -1px;
    left: 50%;
    width: 24px;
    height: 2px;
    transform: translateX(-50%);
    border-radius: 0 0 2px 2px;
    background: var(--cwc-cobalt);
  }
  /* :not(.active) on both: this rule sits AFTER .bn-link.active at equal
     specificity, so an ungated hover here was the worst physics bug in the
     chassis — on iOS the tap-hover STUCK, and the tab you just switched to
     rendered grey instead of cobalt until you touched something else. The
     press twin answers the finger on the other four tabs only; the current
     tab never dims under its own tap. */
  @media (hover: hover) {
    .bn-link:hover:not(.active) { color: var(--ink-1); }
  }
  .bn-link:active:not(.active) { color: var(--ink-1); }

  /* ─────── Responsive ───────
     BREAKPOINT LAW (documented at the app.css token block): 960px is where
     chrome collapses — the sidebar dies (the more-sheet replaces it), the
     tab bar appears and the topbar goes on a diet. 720px is sheet and
     recomposition territory. Nothing here keys off any other width. */
  @media (max-width: 960px) {
    /* Pinned to the screen's edges instead of sized by 100dvh. iOS sometimes
       reports a stale dynamic viewport height (most often when the home-
       screen app comes back from the background), which left the tab bar
       floating above the bottom of the screen. Edges can't be stale. While
       the keyboard is up, Shell sets --app-h and the app takes that height. */
    .shell { grid-template-columns: minmax(0, 1fr); position: fixed; inset: 0; min-height: 0; }
    .content { height: 100%; }
    :global(html[style*="--app-h"]) .shell { bottom: auto; height: var(--app-h); }
    /* The desktop rail is desktop-only. Its old second life as a fixed left
       drawer was the canonical squeezed-desktop pattern — navigation below
       960 is the tab bar + the more-sheet (topbar avatar). */
    .sidebar { display: none; }
    /* Sheet rows: 44px thumb floors for the ported viewer/view-as block and
       the Legacy link, stated as floors so a type-scale change can't
       quietly shrink them. */
    .vm-item { padding-top: 10px; padding-bottom: 10px; min-height: 44px; }
    .back-link { padding-top: 10px; padding-bottom: 10px; min-height: 44px; }
    .topbar {
      /* Side insets as well as top: in landscape on a notched phone the
         menu button sat under the cutout. The sidebar is gone at this width,
         so the topbar owns the LEFT edge here as well as the right. Same
         four properties the base rule sets — a re-declaration with the
         phone's tighter gutter, not an addition to it (rule 3). */
      padding-left: calc(var(--s-3) + var(--safe-l));
      padding-right: calc(var(--s-3) + var(--safe-r));
      padding-top: calc(10px + var(--safe-t));
      gap: var(--s-2);
    }
    /* Bottom runway only — the bottom-nav (a flex sibling) carries the
       safe-area inset itself at this width, so no inset at the bottom edge:
       the base rule's `+ var(--safe-b)` is deliberately dropped here and
       handed to the bar (rule 2 in one direction, rule 3 in the other).
       Sides get theirs for the same landscape-notch reason as the topbar. */
    .main {
      padding: var(--s-4)
               calc(var(--s-4) + var(--safe-r))
               var(--s-8)
               calc(var(--s-4) + var(--safe-l));
    }
    /* Where the quick-add disc floats (managers, every page but Settings),
       the runway clears it: the last row's call and text buttons sat under
       the 56px disc at the end of every list. 20 + 56 + 20. */
    .main.fab-clear:not(.bleed) { padding-bottom: 96px; }
    /* The folded guide pill floats a row above the disc: the runway grows by
       its height so the last thing on a short page (an empty state's own
       button) can always be scrolled clear of it. Not while the pill has
       stepped aside for a page's Save bar (guide.hush): that runway is what
       a sticky Save bar measures from, and it parked the bar 130px above the
       tab bar with the list showing underneath. */
    .main.guide-clear:not(.bleed) { padding-bottom: 160px; }
    .bottom-nav { display: flex; }
    /* Keyboard up (an editable holds focus): the tab bar yields. On a
       resizing viewport it was sitting ON TOP of the keyboard — five nav
       targets one row above the space bar, stealing height from a composer
       that had almost none left. Navigation mid-sentence isn't a flow worth
       protecting; the bar is back the moment the field blurs. The floating
       offline chip yields too — its phone position is keyed to the bar it
       floats above. */
    .kb-up .bottom-nav { display: none; }
    .kb-up .offline-chip { display: none; }
    /* INSET LAW rule 2 — the bar that was carrying the bottom inset just
       vanished, so .main is the last element in the column again and takes
       it back. A handoff, never a hole.

       Rule 4 does NOT exempt this: it yields the bottom inset only where a
       keyboard inset already RESERVES that space, and .main reserves
       nothing — this is scroll runway inside a scroller, so when a keyboard
       really is up the extra ~34px sits behind the keys and costs nothing.
       Meanwhile `kb-up` is set by focusin on any editable, which is NOT the
       same thing as a keyboard actually rising: iOS raises it only on a user
       gesture (the overlay kernel's focusInto() focuses a field on open, and
       no keys appear), and an iPad under 960px with a hardware keyboard
       never raises one at all. In those cases the bar is hidden, no keyboard
       covers the edge, and without this line the last 34px of every page
       sits under the home indicator.

       :not(.bleed) because full-bleed pages get padding:0 here and own their
       own bottom edge — Comms already takes the four insets on .cell-convo
       and yields the bottom one to body.kb-open. Padding here would be the
       double of rule 3. */
    .kb-up .main:not(.bleed) {
      padding-bottom: calc(var(--s-8) + var(--safe-b));
    }
    .today-pill { display: none; }
    /* View-as pill stays visible on phones — being in view-as mode silently
       is worse than the space it costs. Compact: amber name only, truncated. */
    .vp-word { display: none; }
    /* The name is the part of the mark worth reading, so it holds its width;
       the words around it already left the phone. */
    .view-pill { min-width: 0; flex-shrink: 0; }
    /* Viewing as someone, the Sandbox mark and the update link step aside —
       at 375px the bar cannot hold a title, three marks and an exit, and
       whose screen this is outranks both. The update link is back the moment
       the view-as mode ends. */
    .topbar.viewing .demo-chip,
    .topbar.viewing .update-chip { display: none; }
    .view-pill strong {
      max-width: 88px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* Topbar on phones: the sync pill speaks only when something is wrong.
       Its word was hidden here, which left a grey dot beside the page title
       that nobody could read — a phone app says nothing while it is online.
       Offline keeps its dot AND its word. */
    .sync-pill:not(.offline) { display: none; }
    .sync-pill { padding: 4px 2px; }
    /* Update chip compacts to one word — the dot + cobalt carry "new", the
       tap still reloads. 44px thumb floor, chip stays visually small. */
    .uw-long { display: none; }
    .uw-short { display: inline; }
    .update-btn { min-height: 44px; padding-top: 0; padding-bottom: 0; padding-left: 2px; padding-right: 0; gap: 6px; }
    /* The dismiss × leaves the phone bar: the page title was being squeezed
       to "Jo…" to make room for it. Reloading is the dismissal on a phone. */
    .update-dismiss { display: none; }
    .update-chip { padding-right: 0; }
    /* The bottom tab bar owns the bottom edge on phones — lift the ambient
       chip above it with THE clearance formula (app.css breakpoint law).
       Written with env() verbatim, not --safe-b: this exact string is the
       one clearance formula and four other files carry a byte-identical
       copy of it (Toaster, QuickAddFab, App, Calendar). It stays greppable
       as one string until they all move together.
       Deliberately NOT re-based under body.comms-convo, where the tab bar is
       hidden: the phone composer that replaces the bar is about the same
       height, so the chip lands just above it either way. */
    .offline-chip { bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px) + var(--s-3)); }
    /* Topbar diet: [page title] [spacer] [search glyph] [avatar]. The faux
       search field dies; sync dot, view-as pill and update chip stay. */
    .cmdk-btn { display: none; }
    .tb-search, .tb-avatar { display: inline-flex; }
    .crumb-group, .crumb-sep { display: none; }
    /* THE TITLE NEVER TRUNCATES. It shrank first, so a Sandbox chip plus the
       update link cut "Jobs" to "Jo…" — the one line of chrome on the page,
       reduced to two letters to keep two status marks whole. Page names are
       one short word; the marks beside them yield instead. */
    .crumb { flex-shrink: 0; overflow: visible; }
    .crumb-page { font-size: var(--t-md); color: var(--ink-0); overflow: visible; }
    .demo-chip { flex: none; }
    /* The two thumb targets at the right edge never shrink either — in
       view-as mode the bar ran 29px past a 375px screen and clipped the
       avatar, which is the only way OUT of the mode on a phone. The status
       marks between the title and the buttons are what give way. */
    .tb-search, .tb-avatar { flex-shrink: 0; }
    .update-chip { flex-shrink: 1; min-width: 0; overflow: hidden; }
    /* The spacer's own gap was one more 8px the bar could not spare; the
       search glyph takes the slack as a margin instead. */
    .topbar-spacer { display: none; }
    .tb-search { margin-left: auto; }
    /* Chrome yields to a phone conversation. Comms sets body.comms-convo
       while its convo pane is up (the cross-scope contract); the shell
       consumes it — the thread gets the full viewport.

       THESE TWO LINES ARE THE ORIGINAL BUG, and they are only safe because
       of what is on the other side of them. Hiding the topbar removed the
       ONLY top inset in the shell and hiding the tab bar removed the only
       bottom one; for three build waves nothing took over, so on a real
       iPhone the conversation header rendered under the clock and the
       composer ran into the home indicator. The taker is
       Comms.svelte:2001 — `.deck[data-mobile-pane="convo"] .cell-convo`
       pays all four insets while the pane is up, and yields the bottom one
       to body.kb-open. Inset law rule 2, app.css.

       So: DO NOT add an inset to .main or .topbar here to "fix" a cutoff on
       a comms screen — that edge is already paid and you would be doubling
       it (rule 3). And if you ever hide this chrome for a SECOND reason,
       the new body class needs its own named taker before it ships. */
    :global(body.comms-convo) .topbar { display: none; }
    :global(body.comms-convo) .bottom-nav { display: none; }
  }

  /* ─── Page-enter — hierarchy jumps only (more-sheet tile, palette jump).
     Tab switches stay instant; consumed ≤960 so desktop never animates.
     Reduced motion: app.css zeroes every animation duration globally. */
  @media (max-width: 960px) {
    .main.page-enter > :global(*) {
      /* `backwards`, not `both`. The forwards half of `both` held the final
         keyframe — transform: translateY(0), which is a transform, not
         `none` — on the page root for the whole life of the class (300ms),
         and a transformed ancestor becomes the containing block for every
         position:fixed descendant inside it. Any page-level fixed bar that
         clears the home indicator with env() (Jobs' bulkbar, Calendar's
         lift bar) would have measured that clearance from the page box
         instead of the viewport for those 300ms. The final keyframe is
         byte-identical to the element's natural state, so dropping the
         forwards fill changes nothing visually and hands the containing
         block back the moment the rise ends. */
      animation: pageEnter 180ms var(--ease-out) backwards;
    }
  }
  @keyframes pageEnter {
    from { opacity: 0; transform: translateY(4px); }
    to   { opacity: 1; transform: translateY(0); }
  }

  /* (The "recede" — shrinking the whole app behind an open sheet — is gone,
     2026-12-01. It switched off on a count of open sheets; whenever that
     count drifted, the app stayed shrunk with the tab bar floating above the
     bottom of the screen until the next sheet reset it.) */
  /* Touch devices: pad the tiny exit-× hit areas without inflating the
     pills. -13px on an 18px button is exactly 44. */
  @media (hover: none), (any-pointer: coarse) {
    .view-pill-exit, .update-dismiss { position: relative; }
    .view-pill-exit::after, .update-dismiss::after {
      content: '';
      position: absolute;
      inset: -13px;
    }
    /* The × sits NEXT TO the tappable reload button — a full 13px left halo
       would steal taps aimed at the word beside it. Full height, short arm. */
    .update-dismiss::after { left: -4px; }
  }

  /* Group labels — exact same voice as the viewer menu's .vm-label
     (11.5px / 600 / ink-3), left edge aligned to the nav-link's 14px text
     padding so the whole rail reads as one column. */
  .nav-group {
    font-size: var(--t-label);
    font-weight: 600;
    letter-spacing: 0;
    color: var(--ink-3);
    margin: var(--s-4) 0 var(--s-1);
    padding: 0 var(--s-3) 0 14px;
  }
  .nav-group:first-child { margin-top: 0; }

  /* v3 topbar quick-create cluster — machined pills beside search. Same
     grammar as .cmdk-btn: 34px tall, r-md, panel fill, hairline, t-xs. The
     topbar's own gap spaces the cluster — no extra margins. */
  .qa-cluster { display: inline-flex; gap: var(--s-2); flex-shrink: 0; }
  .qa-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 14px;
    height: 34px;
    border-radius: var(--r-md);
    background: var(--panel);
    border: 1px solid var(--panel-line);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .qa-btn:hover { color: var(--ink-0); background: var(--bg-2); border-color: var(--accent-edge); }
  }
  .qa-btn:active { color: var(--ink-0); background: var(--bg-2); border-color: var(--accent-edge); }
  /* Glyphs in ink: cobalt plus-marks beside ink words were accent spent on
     decoration. The hover edge still lights. */
  .qa-btn :global(svg) { color: var(--ink-3); }
  /* ActionMenu supplies the (chromeless) button; this span is its face. */
  .qa-new { gap: 5px; padding: 0 10px 0 14px; }
  .tb-assist {
    appearance: none;
    display: inline-flex; align-items: center; justify-content: center;
    width: 34px; height: 34px; flex-shrink: 0;
    border-radius: var(--r-md);
    background: var(--panel);
    border: 1px solid var(--panel-line);
    color: var(--ink-2);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .tb-assist:hover { color: var(--ink-0); background: var(--bg-2); border-color: var(--accent-edge); }
  }
  @media (max-width: 960px) { .qa-cluster, .tb-assist { display: none; } }

  /* ─── More-sheet — the drawer's replacement (≤960; the avatar trigger is
     the only way in). House sheet vocabulary: kernel scrim, --ease-sheet
     travel (--d-sheet-in / --d-sheet-out), flat overlay fill, hairline, top
     radius — and now the kernel's real swipe gesture (use:sheetDrag on the
     layer), so the grabber below is a control rather than a picture of one.
     The gesture is handed this sheet's own breakpoint (960, not the kernel's
     720) so the handle and the drag agree exactly on where they exist. */
  .more-layer {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    align-items: flex-end;
    justify-content: center;
  }
  .more-scrim {
    position: absolute;
    inset: 0;
    background: rgba(7, 7, 10, 0.72);
    animation: msScrimIn var(--d-sheet-in, 500ms) var(--ease-sheet) both;
  }
  .more-sheet {
    position: relative;
    width: 100%;
    /* Full-bleed on phones; capped and centered on tablet widths so a
       960px viewport doesn't get a wall-to-wall menu. */
    max-width: 640px;
    /* INSET LAW rule 1, on the TOP edge of a bottom sheet. This sheet grows
       upward from the bottom (viewer card + view-as list + up to 8
       destination tiles + sign-out is easily taller than a phone), so when
       it is tall it stops at this cap — and the cap is what decides whether
       its top edge clears the notch. Bare 85dvh clears it on a portrait
       iPhone by arithmetic luck (15% of 844px is 126px against a 59px
       inset), but the remainder shrinks with the viewport while the inset
       does not: an Android viewport shrunk by the keyboard, or a small phone
       held in landscape, closes that gap. Subtracting the inset makes the
       clearance structural instead of coincidental, and costs nothing where
       there is no inset (0px on desktop). */
    max-height: calc(85dvh - var(--safe-t));
    background: var(--surface-overlay, var(--panel-fill));
    border: 1px solid var(--line-2);
    border-bottom: none;
    border-radius: var(--r-lg) var(--r-lg) 0 0;
    box-shadow: 0 -12px 40px rgba(15, 23, 42, 0.11);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: msSheetUp var(--d-sheet-in, 500ms) var(--ease-sheet) both;
  }
  /* Rule 5 — the sheet is a full-bleed overlay's panel: its FILL runs to the
     bottom edge and under the landscape cutouts (that is what makes it look
     native), and the CONTENT pulls back off all three edges it touches. The
     bottom inset lands inside the scroller, so it is runway the last row
     (Legacy) scrolls clear of the home indicator on. */
  .more-body {
    padding: var(--s-4)
             calc(var(--s-3) + var(--safe-r))
             calc(var(--s-3) + var(--safe-b))
             calc(var(--s-3) + var(--safe-l));
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-y: contain;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-height: 0;
  }

  /* Destination tiles — 2-column grid of the pages with no bottom tab.
     Flat CARBON fills + hairlines (ActionMenu's sheet-item vocabulary);
     the active page reads exactly like the rail: cobalt-tinted fill,
     accent edge, solid-fill badge. */
  .ms-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--s-2);
    margin: 2px 0 var(--s-2);
  }
  .ms-tile {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 56px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    background: rgba(15, 23, 42, 0.024);
    border: 1px solid var(--line);
    color: var(--ink-1);
    text-decoration: none;
    font-size: var(--t-sm);
    font-weight: 600;
    transition:
      background var(--d-fast) var(--ease-out),
      border-color var(--d-fast) var(--ease-out);
  }
  .ms-tile :global(svg) { color: var(--ink-3); flex: none; }
  .ms-tile:active { background: rgba(15, 23, 42, 0.072); }
  .ms-tile:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .ms-tile.active {
    background: rgba(5, 150, 105,0.12);
    border-color: var(--accent-edge);
    color: var(--ink-0);
  }
  .ms-tile.active :global(svg) { color: var(--cwc-cobalt-2); }
  .ms-tile-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ms-tile-badge {
    flex: none;
    color: var(--ink-3);
    font-size: var(--t-xs);
    font-weight: 600;
    min-width: 18px;
    text-align: right;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
  .ms-tile.active .ms-tile-badge { color: var(--cwc-cobalt-2); }
  .ms-legacy { align-self: center; margin-top: var(--s-2); }

  /* ─── The honest grabber ───────────────────────────────────────────
     Touch devices only, and only where this sheet actually is one: the same
     pair of conditions the kernel's swipeAllowed() tests before it lets a
     finger take the panel. While the finger has the sheet it thickens and
     brightens — a live readout of the drag, not decoration.
     :global on the attribute half: data-drag is stamped by the kernel's
     action with setAttribute, so the compiler cannot see it in the template;
     the class keeps its scoping hash. */
  @media (max-width: 960px) and (hover: none) {
    .more-sheet::after {
      content: '';
      position: absolute;
      top: 8px;
      left: 50%;
      transform: translateX(-50%);
      width: 36px;
      height: 4px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.216);
      pointer-events: none;
      transform-origin: center;
      transition:
        transform var(--d-fast) var(--ease-out),
        background var(--d-fast) var(--ease-out);
    }
    .more-sheet:global([data-drag="1"])::after {
      transform: translateX(-50%) scaleX(1.28);
      background: rgba(15, 23, 42, 0.36);
    }
    /* The handle's own neighbourhood is a grab surface, not a scroll one. */
    .more-body { padding-top: calc(var(--s-4) + 6px); }
  }

  @keyframes msScrimIn { from { opacity: 0; } to { opacity: 1; } }
  @keyframes msSheetUp { from { transform: translateY(100%); } to { transform: translateY(0); } }

  /* Exit — played by the kernel's ghost clone (.is-closing stamped on the
     clone at spawn, hence :global). --d-sheet-out down, unless the finger
     threw it: a committed drag stamps --exit-ms on the panel and the scrim
     and the ghost inherits it through the clone, so the sheet finishes at
     the speed it was released. Keyframes start from the sampled live
     transform, so a mid-flight dismissal leaves from where it actually is. */
  .more-layer:global(.is-closing) { pointer-events: none; }
  .more-layer:global(.is-closing) .more-sheet :global(*) { animation: none !important; }
  .more-layer:global(.is-closing) .more-scrim {
    animation: msScrimOut var(--exit-ms, var(--d-scrim-out, 250ms)) var(--ease-sheet) both;
  }
  .more-layer:global(.is-closing) .more-sheet {
    animation: msSheetDown var(--exit-ms, var(--d-sheet-out, 280ms)) var(--ease-sheet) both;
  }
  @keyframes msScrimOut {
    from { opacity: var(--exit-op, 1); }
    to   { opacity: 0; }
  }
  @keyframes msSheetDown {
    from { transform: var(--exit-from, translateY(0)); }
    to   { transform: translateY(100%); }
  }
  /* Reduced motion — no travel. The ghost is never staged under the
     preference, and app.css zeroes durations globally; this keeps the
     guarantee local even if one is somehow in flight. */
  @media (prefers-reduced-motion: reduce) {
    .more-sheet,
    .more-scrim {
      animation-duration: 0.001ms !important;
      animation-delay: 0ms !important;
    }
  }
  /* ─── A phone on its side ─── at 812×375 the top bar and the tab bar took
     36% of the height between them and left 240px for the page. iOS folds
     its chrome in landscape — labels beside icons, a shorter bar — and so
     does this. Coarse pointer only, so a short desktop window keeps its
     chrome as it is. The tab-bar token follows the real height, so the
     disc, the offline chip and the list runway sit on the shorter bar. */
  @media (max-height: 450px) and (pointer: coarse) {
    .shell { --tabbar-h: 44px; }
    .topbar { padding-top: calc(4px + var(--safe-t)); padding-bottom: 4px; }
    .bottom-nav { padding-top: 0; padding-bottom: var(--safe-b); }
    /* Beside the icon, the label needs room for the badge that hangs off
       the icon's corner; the row itself stays a full thumb tall. */
    .bn-link { flex-direction: row; gap: 14px; padding: 0 4px; min-height: 44px; }
  }


  /* v2 tab bar: the assistant is the raised centre button. */
  .bn-compact .bn-link { flex-direction: column; justify-content: center; gap: 2px; min-height: 48px; }
  button.bn-link { appearance: none; background: none; border: 0; font-family: inherit; font-size: var(--t-label); font-weight: 600; line-height: inherit; cursor: pointer; }
  .bn-link.bn-fab { flex: 0 0 auto; justify-content: center; }
  .bn-link.bn-fab .bn-label { display: none; }
  .bn-link.bn-fab .bn-icon { width: 52px; height: 52px; margin-top: -18px; border-radius: 18px; display: grid; place-items: center; background: var(--v2-brand, #059669); color: #fff; box-shadow: 0 10px 22px -8px color-mix(in srgb, var(--v2-brand, #059669) 70%, transparent), 0 0 0 5px var(--v2-bg, #fff); }
  .bn-link.bn-fab.active .bn-icon { background: var(--v2-brand-ink, #047857); }
  .bn-link.bn-fab::before { display: none !important; }
</style>
