<script>
  // ─── The signed-in application ────────────────────────────────────────
  // Everything below this line is code a signed-OUT visitor must never pay
  // for. App.svelte holds the auth state machine, the route table and the
  // login screen; it dynamic-imports this file only once
  // `store.authState === 'authed'`, so the login form no longer waits on
  // Shell, the dashboard, the drills, the campaign composer or the
  // assistant to arrive and parse.
  //
  // WHAT STAYS IN App.svelte, ON PURPOSE: the Firebase auth watcher and
  // every live subscription it starts — the store, the comms threads, the
  // email listener and the inbound notifier, all wired in App's second
  // onMount. None of that wiring may appear in this file: a signed-in phone
  // must begin subscribing at the moment auth resolves, not at the moment
  // this chunk finishes arriving over the network.
  //
  // The page itself is rendered by a snippet App.svelte passes in: route
  // resolution, the on-demand chunk loader and its error surface all stay
  // with the router, so this file is only the chrome and the overlays.
  import '../v2-screens.css';
  import { store, canManage, isAdminView, isSalesView } from './store.svelte.js';
  import { route } from './router.svelte.js';
  import { MOD_KEY } from './format.js';
  import Shell from './Shell.svelte';
  import DrillsHost from './DrillsHost.svelte';
  import CardGate from './CardGate.svelte';
  import CommandPalette from './CommandPalette.svelte';
  import QuickAdds from './QuickAdds.svelte';
  import ExpenseSheet from './ExpenseSheet.svelte';
  import LeadFormSync from './LeadFormSync.svelte';
  import Onboarding from './Onboarding.svelte';
  import QuickAddFab from './QuickAddFab.svelte';

  let { demo = false, page } = $props();

  // ─── The assistant, on demand ─────────────────────────────────────────
  // AssistantPanel is 80 KB of source and pulls the AI client with it, for a
  // surface that is closed on every boot. The PARENT owns the ways in — the
  // toolbar glyph (Shell), Cmd/Ctrl+I, and the `assistant:open` event the
  // toolbar and the phone quick-add menu fire — so the chunk is fetched on the
  // intent instead of on the render, and the keys keep working with the
  // panel never loaded at all.
  //
  // MOUNT-ONCE, not an open-gate: once opened the panel stays mounted for the
  // session, so a half-typed question, the chat thread and the
  // chat-reachability state survive a close exactly as they do today.
  //
  // FETCH FIRST, LATCH ON SUCCESS. Each latch below arms an {#await} that is
  // created exactly once, so arming it on a chunk that never arrived — a
  // phone that dropped signal, a deploy that swept the old hashes — would
  // leave the surface dead for the rest of the session with every later
  // press doing nothing. Awaiting the import before the latch means a
  // failure costs one press and the next one tries again; a chunk already in
  // the module cache resolves in the same beat, so a reopen stays instant.
  let assistantOpen = $state(false);
  let assistantEverOpened = $state(false);
  let assistantLoading = false;

  async function openAssistant() {
    if (assistantOpen) return;
    if (!assistantEverOpened) {
      if (assistantLoading) return;
      assistantLoading = true;
      try {
        await import('./AssistantPanel.svelte');
      } catch {
        assistantLoading = false;
        return;
      }
      assistantLoading = false;
      assistantEverOpened = true;
    }
    assistantOpen = true;
  }

  function toggleAssistant() {
    if (!canManage()) return;
    if (assistantOpen) { assistantOpen = false; return; }
    openAssistant();
  }

  // Opening only: a second tap on the quick-add row is not a request to close
  // a panel that is covering the row.
  $effect(() => {
    function onOpenRequest() {
      if (!canManage()) return;
      openAssistant();
    }
    window.addEventListener('assistant:open', onOpenRequest);
    return () => window.removeEventListener('assistant:open', onOpenRequest);
  });

  // ─── The shortcut sheet, on demand ────────────────────────────────────
  // Same shape: this file owns every global key KeyboardHelp used to listen
  // for — `?`, the `g <key>` nav spine and bare `/` — so the nav chords work
  // on the first press whether or not the sheet has ever been opened. The
  // sheet itself (and the table it renders) arrives only when asked for.
  let helpOpen = $state(false);
  let helpEverOpened = $state(false);
  let helpLoading = false;

  // Move the day (the rain day) — 'moveday:open' with { date }. Same
  // fetch-then-latch contract: the sheet's chunk arrives on the first ask.
  let moveDay = $state(null);
  $effect(() => {
    const on = async (e) => {
      try { await import('./MoveDaySheet.svelte'); } catch { return; }
      moveDay = { date: String(e?.detail?.date || ''), n: (moveDay?.n || 0) + 1 };
    };
    window.addEventListener('moveday:open', on);
    return () => window.removeEventListener('moveday:open', on);
  });

  // The help guides — 'help:open' with { slug?, q? }, from search, the menu
  // under your initials and the sidebar. Same fetch-then-latch contract.
  let helpSheet = $state(null);
  $effect(() => {
    const on = async (e) => {
      try { await import('./HelpSheet.svelte'); } catch { return; }
      helpSheet = { slug: String(e?.detail?.slug || ''), q: String(e?.detail?.q || ''), view: String(e?.detail?.view || ''), n: (helpSheet?.n || 0) + 1 };
    };
    window.addEventListener('help:open', on);
    return () => window.removeEventListener('help:open', on);
  });

  // Same fetch-then-latch contract as the assistant above.
  async function toggleHelp() {
    if (helpOpen) { helpOpen = false; return; }
    if (!helpEverOpened) {
      if (helpLoading) return;
      helpLoading = true;
      try {
        await import('./KeyboardHelp.svelte');
      } catch {
        helpLoading = false;
        return;
      }
      helpLoading = false;
      helpEverOpened = true;
    }
    helpOpen = true;
  }

  // The RAIL's predicate, mirrored exactly (Shell.svelte's `nav` derive) —
  // the chords and the sheet must agree with the nav, not with canManage().
  // canManage() goes false the moment the owner impersonates ANYONE, but the
  // rail deliberately keeps the full sales nav when viewing as a salesperson.
  const isManagerView = $derived(store.viewAs === 'admin' || isSalesView());
  // The assistant keeps its own, stricter gate: it renders off canManage()
  // and stays hidden during any impersonation, so its keys are only
  // advertised where the panel actually exists.
  const hasAssistant = $derived(canManage());

  // ── The nav spine: `g` then a letter ──────────────────────────────────
  // Role-gated. A cleaner pressing `g l` used to land on /leads — a route
  // absent from their nav, whose data scope renders empty. Each role only
  // gets keys for pages it actually owns, and the sheet lists exactly these.
  // Letters: d(ashboard) a(calendar) j(obs) c(omms) l(eads) q(uotes)
  //          k = clients (c was taken) · i(nvoices) · r = crew · p = money.
  const CLEANER_GO = [
    ['d', '/dashboard', 'My today'],
    ['a', '/calendar',  'My calendar'],
    ['j', '/jobs',      'My jobs'],
    ['p', '/my-pay',    'My pay']
  ];
  const GO = $derived.by(() => {
    if (!isManagerView) return CLEANER_GO;
    const rows = [
      ['d', '/dashboard', 'Dashboard'],
      ['a', '/calendar',  'Calendar'],
      ['j', '/jobs',      'Jobs'],
      ['c', '/comms',     'Comms'],
      ['l', '/leads',     'Leads'],
      ['q', '/quotes',    'Quotes'],
      ['k', '/clients',   'Clients'],
      ['i', '/invoices',  'Invoices']
    ];
    // r → /crew only for someone Crew.svelte actually admits: the owner as
    // himself, or a REAL salesperson. An owner impersonating Ian is bounced
    // by Crew's mount guard, so that state isn't offered the chord.
    if (isAdminView() || store.currentUser?.role === 'sales') rows.push(['r', '/crew', 'Crew']);
    // Sales can't enter the owner cockpit (Admin.svelte bounces on
    // isAdminView) — the same key lands them on their commissions.
    rows.push(isAdminView() ? ['p', '/admin', 'Profit'] : ['p', '/my-pay', 'Commissions']);
    return rows;
  });

  // "g d" style two-key navigation.
  let gPending = false;
  let gTimer = null;

  function onGlobalKey(e) {
    // Cmd/Ctrl+I toggles the assistant. Deliberately ABOVE the typing guard
    // and manager-gated: the chord has always worked from inside a composer,
    // and we intercept it so the browser default (page-info / italic) doesn't
    // fire. Escape belongs to whoever is on top, so the panel keeps that one.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'i' || e.key === 'I')) {
      if (!canManage()) return;
      e.preventDefault();
      toggleAssistant();
      return;
    }

    const t = e.target;
    const typing = t && (t.matches?.('input, textarea, select') || t.isContentEditable);
    if (typing) return;

    // ? opens the sheet (Shift+/ on most layouts).
    if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
      e.preventDefault();
      toggleHelp();
      return;
    }

    // g-prefixed navigation — resolved against the SAME table the sheet
    // renders, so an unbound letter simply drops the chord.
    if (gPending) {
      gPending = false;
      clearTimeout(gTimer);
      if (e.key === 'Escape') return;
      const hit = GO.find(([k]) => k === e.key.toLowerCase());
      if (hit) { e.preventDefault(); location.hash = '#' + hit[1]; }
      return;
    }
    if (e.key === 'g' || e.key === 'G') {
      gPending = true;
      clearTimeout(gTimer);
      gTimer = setTimeout(() => { gPending = false; }, 900);
      return;
    }

    // Bare "/" opens the palette — the one-key path into search AND the
    // answer queries ("unpaid 30", "today"). Comms owns / for its own thread
    // search, so we stand down on that route rather than double-firing.
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (route.pathname === '/comms' || route.pathname === '/messages') return;
      e.preventDefault();
      helpOpen = false;
      window.dispatchEvent(new CustomEvent('cmdk:open'));
    }
  }

  $effect(() => {
    window.addEventListener('keydown', onGlobalKey);
    return () => {
      window.removeEventListener('keydown', onGlobalKey);
      clearTimeout(gTimer);
    };
  });
</script>

<Shell {demo}>
  {@render page()}
</Shell>

<DrillsHost />
<CardGate />
<QuickAdds />
<!-- Log a spend (quickadd:expense) — managers only; it checks canManage. -->
<ExpenseSheet />
<LeadFormSync />
<!-- First-run guide. Self-placing and non-blocking. "first-run" opens it on
     a genuinely empty business AND once for a crew member who has never
     dismissed it — the new hire who just tapped an invite link joins a
     business that already has clients, and the empty-book test alone left
     them on a bare page with no word of welcome. It still never opens by
     itself for a manager on a business with work in it. Open it deliberately
     with window.dispatchEvent(new CustomEvent('onboarding:open')). -->
<Onboarding autoOpen="first-run" />
<CommandPalette />

{#if moveDay}
  {#await import('./MoveDaySheet.svelte') then M}
    <M.default request={moveDay} />
  {/await}
{/if}

{#if demo}
  <!-- The public sample: what it is, and the way into a real workspace. -->
  {#await import('./DemoWelcome.svelte') then M}
    <M.default />
  {/await}
{/if}

{#if helpSheet}
  {#await import('./HelpSheet.svelte') then M}
    <M.default request={helpSheet} />
  {/await}
{/if}

{#if helpEverOpened}
  {#await import('./KeyboardHelp.svelte') then M}
    <M.default bind:open={helpOpen} go={GO} {isManagerView} {hasAssistant} />
  {/await}
{/if}

{#if canManage() && store.loadState === 'ready'}
  <!-- QuickAdd FAB is now ALSO shown on Comms — Sam's most common
       outcome from reading an inbound text is "schedule them", so we
       keep the +Job action reachable from every route. -->
  <QuickAddFab />
{/if}

<!-- (The floating assistant disc that sat here is gone. On a desktop the
     assistant's door is Shell's toolbar glyph; on a phone it is the quick-add
     menu's "Ask the assistant" row. Both fire `assistant:open`, which the
     effect above listens for, and Cmd/Ctrl+I still toggles it.) -->
{#if assistantEverOpened}
  {#await import('./AssistantPanel.svelte') then M}
    <M.default bind:open={assistantOpen} />
  {/await}
{/if}

