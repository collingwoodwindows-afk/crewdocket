// Tiny hash router — works under any base path (/v2/, /, etc).
// State exposed via $state so Svelte components react automatically.

import { closeAllDrills, closeDrillsFromBack, backStopEngaged, consumeDrillSelfPop } from './drills.svelte.js';

// Query keys that auto-open a drill. DrillsHost reads them and strips them
// from the URL; the router needs the same list so that closing a sheet with
// Back doesn't land on a history entry that instantly re-opens it. Adding a
// deep-linkable drill means adding its key in both places.
const DRILL_QUERY_KEYS = [
  'job', 'client', 'invoice', 'lead', 'quote', 'commercial', 'cleaner',
  'sales', 'owner', 'reports', 'week', 'month', 'batch', 'campaign'
];

function parse() {
  const raw = location.hash.replace(/^#/, '') || '/';
  // Split off the query at the FIRST '?' only. A plain `split('?')` dropped
  // everything after a second one, and share/campaign links carry values that
  // can legitimately contain an encoded question mark.
  const q = raw.indexOf('?');
  const pathname = q === -1 ? raw : raw.slice(0, q);
  const search = q === -1 ? '' : raw.slice(q + 1);
  const segments = pathname.split('/').filter(Boolean);
  const query = Object.fromEntries(new URLSearchParams(search));
  return { hash: raw, pathname: '/' + segments.join('/'), segments, query };
}

export const route = $state(parse());

// ─── Per-page scroll memory ───────────────────────────────────────────
// The shell's <main class="main"> is the app's one page scroller and it
// PERSISTS across route swaps — so a new page inherited the previous
// page's scroll offset and opened mid-content. The old fix was an
// unconditional jump to the top. That is right for a FIRST visit and
// wrong for a return: on a phone the tab bar is the primary navigation,
// and hopping to Comms and back dropped you at the top of a list you had
// just scrolled halfway down. Native tab bars remember. So do we.
//
// ONE session Map of pathname → offset: saved as a page leaves, restored
// as it comes back, first visits land at the top (no entry = 0).
// Deliberately a Map and not sessionStorage — a reload is a new session
// and everyone lands at the top, which is what a reload means.
//
// Restores are instant (html carries `scroll-behavior: smooth`, so these
// calls pass behavior:'instant' — a glide here would read as the new page
// crawling, and instant is also the reduced-motion-safe default).
//
// Full-bleed pages (Calendar, Comms) scroll INSIDE themselves, so their
// outer offset is always 0: they store 0 and restore 0, exactly the
// no-op they got before. The Comms thread list keeps its own remembered
// offset by design and is untouched either way.
const pageScroll = new Map();

const mainScroller = () =>
  typeof document === 'undefined' ? null : document.querySelector('main.main');

// Read BEFORE route state moves, while the DOM still holds the outgoing
// page. `route.pathname` is therefore still the page being left.
function savePageScroll() {
  const el = mainScroller();
  if (!el) return;
  pageScroll.set(route.pathname, el.scrollTop || 0);
}

// Read AFTER route state moves — `route.pathname` is the page arriving.
function restorePageScroll() {
  if (typeof document === 'undefined') return;
  const y = pageScroll.get(route.pathname) || 0;
  const apply = () => {
    const el = mainScroller();
    // `y || el.scrollTop` — nothing to do only when the target is the top
    // AND we are already there; a remembered offset always applies.
    if (el && (y || el.scrollTop)) {
      try { el.scrollTo({ top: y, left: 0, behavior: 'instant' }); }
      catch (_) { el.scrollTop = y; }
    }
    // The document scroller is not per-page state — it only moves in edge
    // layouts and on boot, so it always goes to the top.
    const doc = document.scrollingElement || document.documentElement;
    if (doc && doc.scrollTop) {
      try { doc.scrollTo({ top: 0, left: 0, behavior: 'instant' }); }
      catch (_) { doc.scrollTop = 0; }
    }
  };
  apply();
  // Once more after the swap paints: lazy routes mount async, and a late
  // content swap can re-anchor the scroller after the sync pass lands.
  // For a restore this second pass is the load-bearing one — it is the
  // first moment the page is tall enough to actually hold the offset.
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
}

function update() {
  const next = parse();
  const pageChanged = next.pathname !== route.pathname;
  // One save site covers every way the app changes page: navigate(), a raw
  // `location.hash =` assignment (the `?t=` / `?share=` deep links), and
  // Back/Forward through onPopState — all of them land here, and all of
  // them land here before `route` moves.
  if (pageChanged) savePageScroll();
  route.hash = next.hash;
  route.pathname = next.pathname;
  route.segments = next.segments;
  route.query = next.query;
  // Navigating to a different page closes any open drill modal. Without
  // this, a drill opened on /invoices kept floating over /calendar etc.
  // (verified live: the #62 drill survived two route changes). Same-page
  // hash updates (query tweaks) leave drills alone — and keep their
  // scroll, so Comms' `?f=` folder links never yank the page.
  if (pageChanged) {
    closeAllDrills();
    restorePageScroll();
  }
}

// ─── Back ─────────────────────────────────────────────────────────────
// A drill is a full-screen sheet. Back used to walk the user off the page
// entirely: the drill did close (the page changed, so `update` cleared it) but
// they lost the list they were working from, which is not what "dismiss this
// sheet" means on a phone.
//
// So an open drill parks one synthetic history entry (see drills.svelte.js).
// Popping it lands here with the pathname unchanged, and the press belongs to
// the sheet. Anything else — a real page change, or our own rewind after the
// sheet was dismissed another way — falls through to the normal path.
function onPopState() {
  if (consumeDrillSelfPop()) return;   // our own rewind; URL never moved

  // We LANDED ON the drill's own stop entry. That means what the browser
  // just unwound was stacked ABOVE it — a sheet the overlay kernel parked
  // over the open drill (an ActionMenu, the payout sheet, the cash picker),
  // or the kernel's own rewind after that sheet was closed some other way.
  // The press belonged to that layer, not to the drill: closing the drill
  // here would unmount the record out from under the sheet the user was
  // actually looking at. `update()` still runs — a same-page pop can carry
  // a real query change with it.
  if (history.state && history.state.cwcDrillStop) { update(); return; }

  const next = parse();
  if (next.pathname === route.pathname && backStopEngaged()) {
    closeDrillsFromBack();
    // The entry we just landed on may be the deep link that opened the drill
    // in the first place (`?job=42`). Leaving it in the URL would let
    // DrillsHost re-open the sheet the moment the query resyncs, and the Back
    // press would look like it did nothing at all.
    stripDrillQuery();
  }
  // Always fall through to `update`. A same-page Back can still be carrying a
  // real query change (Comms' `?f=` folder links are same-pathname history
  // entries) — consuming the press for the sheet must not also swallow the
  // state change that came with it.
  update();
}

function stripDrillQuery() {
  const current = parse();
  const next = { ...current.query };
  let dirty = false;
  for (const k of DRILL_QUERY_KEYS) {
    if (k in next) { delete next[k]; dirty = true; }
  }
  if (!dirty) return;
  const qs = new URLSearchParams(next).toString();
  // replaceState, not push: the sheet's URL must not come back on the next
  // Back press. `update` re-reads location immediately after, so route state
  // does not need setting here.
  history.replaceState(history.state, '', '#' + current.pathname + (qs ? '?' + qs : ''));
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', update);
  window.addEventListener('popstate', onPopState);
  // Ensure default route on first load. `replace`, not assign — a pushed entry
  // here would sit under the whole session as a Back press that goes nowhere.
  if (!location.hash) {
    location.replace('#/dashboard');
  } else {
    update();
  }
}

function toHash(to) {
  if (to.startsWith('#')) return to;
  if (to.startsWith('/')) return '#' + to;
  return '#/' + to;
}

// The pathname a navigate() target will land on, normalized the same way
// `parse` normalizes the live URL — so `/jobs?filter=orphans` compares equal
// to the `/jobs` we are already on.
function targetPathname(to) {
  const raw = toHash(to).slice(1);
  const q = raw.indexOf('?');
  const pathname = q === -1 ? raw : raw.slice(0, q);
  return '/' + pathname.split('/').filter(Boolean).join('/');
}

export function navigate(to) {
  const hash = toHash(to);

  // Leaving the page with a drill open: the drill's synthetic back-stop entry
  // (see drills.svelte.js) is the CURRENT history entry, and it shadows the
  // page underneath at the SAME url. Pushing on top of it stranded it — the
  // user's first Back landed on the shadowed entry, where the pathname hasn't
  // changed and the back-stop is already spent, so the press visibly did
  // nothing. Replacing consumes the shadow instead, and one Back goes
  // straight back to the page they came from.
  //
  // Only when the PAGE actually changes. A same-pathname query navigate
  // leaves the drill open (the router doesn't close drills on a query tweak)
  // and its back-stop still has a press to catch.
  if (backStopEngaged() && targetPathname(to) !== route.pathname) {
    try {
      // Drop the markers: this entry is a real page now, not a shadow.
      //
      // BOTH of them. The overlay kernel stacks its own `cwcSheet` entry over
      // the drill stop, so on a phone the current entry during a drill is the
      // kernel's, not the drill's — and the kernel rewinds its entry on close
      // only while its marker is still standing on it (Modal.svelte
      // releaseBackEntry). Leave `cwcSheet` here and the sequence is: the user
      // taps a link inside the drill, this replaces the entry with the new
      // page, the drill closes, the kernel sees its own marker on the current
      // entry, calls history.back() — and the navigation the user just asked
      // for is undone. Deleting it puts the kernel on its "something took my
      // entry, leave it behind" path, which is exactly what happened.
      const st = { ...(history.state || {}) };
      delete st.cwcDrillStop;
      delete st.cwcSheet;
      history.replaceState(st, '', hash);
      update();   // replaceState doesn't fire hashchange
      return;
    } catch {
      // Webviews that refuse history writes fall through to the plain path.
    }
  }

  location.hash = hash;
}

// Aliases — one page reachable under a second pathname. `/messages` is the
// pre-v3 name for Comms; App.svelte serves the same component either way, so
// the chrome has to agree too. Without this the Comms rail item, the Comms
// bottom tab and the topbar crumb all read "nothing selected" on a page that
// plainly IS Comms.
// `/profit` is what the nav calls the /admin page.
const ALIASES = { '/messages': '/comms', '/profit': '/admin' };
const canonical = (p) => ALIASES[p] || p;

export function isActive(path) {
  const here = canonical(route.pathname);
  const target = canonical(path);
  if (target === '/dashboard') return here === '/' || here === '/dashboard';
  return here === target || here.startsWith(target + '/');
}
