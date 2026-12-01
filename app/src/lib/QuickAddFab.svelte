<script>
  // Thumb-reach command menu. Mounted for managers only (App.svelte gates on
  // canManage), and it is the primary action affordance on a phone — the
  // topbar's +Job / +Client cluster is desktop-only.
  //
  // Scope rule: this menu carries things you DO. It used to carry three
  // rows that only navigated (Open leads / quotes / invoices) — the sidebar
  // and the bottom tab bar already own navigation, and duplicating it here
  // pushed the real actions further from the thumb. The two brain sheets
  // took their place: the morning brief and the chase list are the two
  // surfaces Sam opens away from a desk.

  // THE FLOATING LAYER'S TWO CONTRACTS, both body classes, both the same
  // shape as Shell's `comms-convo`: the route sets the class, this file
  // decides what to do about it, neither imports the other.
  //   body.floating-bar   a route has pinned its own bar in the thumb corner
  //                       (Calendar's lift bar, the Jobs bulk bar) — the disc
  //                       stands down so it cannot cover Cancel / Clear.
  //   assistant:open      a CustomEvent this menu fires and AssistantPanel
  //                       listens for, so the phone carries ONE cobalt disc
  //                       instead of two stacked ones.
  //
  // The menu itself is ActionMenu's, not a second implementation: the
  // `trigger` snippet lets this file paint the disc and hand every layer
  // behaviour — the phone sheet, the scrim, the scroll lock, the Back entry,
  // the ghost exit, the desktop dropdown, roving focus and Escape — to the
  // one component that already owns them.
  import { route } from './router.svelte.js';
  import { canManage } from './store.svelte.js';
  import { discItems } from './quickAdd.js';
  import ActionMenu from './ActionMenu.svelte';
  import Icon from './Icon.svelte';

  // Phone band = where this disc is the door (≥961px the toolbar's New menu
  // is, and this disc does not paint). The assistant row appears here because
  // on a phone the menu is the assistant's only door. Same seed/listener shape
  // as Calendar's isPhone.
  let phone = $state(false);
  let phoneMq = null;
  function onPhoneChange(e) { phone = e.matches; }
  $effect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    phoneMq = window.matchMedia('(max-width: 960px)');
    phone = phoneMq.matches;
    phoneMq.addEventListener('change', onPhoneChange);
    return () => {
      try { phoneMq?.removeEventListener('change', onPhoneChange); } catch (_) {}
      phoneMq = null;
    };
  });

  // Every row opens a capture sheet or a local draft (see quickAdd.js) — the
  // FAB used to createJob({}) on tap and dumped "Unknown / $0" rows into
  // Firestore. ActionMenu closes the menu and returns focus before it runs a
  // row's action.
  const items = $derived(discItems(route.pathname, phone && canManage()));
</script>

<!-- Settings is a place you configure, not a place you capture from: the disc
     floated over the grouped index and the last row of every settings list. -->
{#if route.pathname !== '/settings'}
<div class="fab-wrap">
  <ActionMenu {items} label="Quick add" align="right">
    {#snippet trigger()}
      <!-- ActionMenu supplies the <button> (aria, focus return, open state);
           this paints its face. A <span>, not a nested button. -->
      <span class="fab">
        <span class="fab-icon"><Icon name="plus" size={22} /></span>
      </span>
    {/snippet}
  </ActionMenu>
</div>
{/if}

<style>
  .fab-wrap {
    position: fixed;
    bottom: var(--s-5);
    right: var(--s-5);
    z-index: var(--z-fab);
    display: flex;
    align-items: flex-end;
    justify-content: flex-end;
  }
  /* DESKTOP HAS NO DISC. Above the tab-bar breakpoint this was one of two
     56px cobalt circles stacked in the bottom-right corner — floating over
     the Dashboard's Needs-attention counts, the Invoices amount column and
     the last row of every list. A desktop app keeps its create actions in the
     toolbar, and this one does now: Shell's "+ Job" and "New" menu open the
     same rows from quickAdd.js. */
  @media (min-width: 961px) {
    .fab-wrap { display: none; }
  }
  /* CARBON: the one cobalt object in the room — a FLAT fill with a hairline,
     not a gradient with a coloured halo. Elevation is a neutral drop shadow
     (this floats over content, so it earns one); it is not a glow.
     --accent-solid, the same token the assistant disc uses: the two used to
     be --cwc-cobalt and --accent-solid, one notch apart, stacked. */
  .fab {
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--accent-solid);
    color: #fff;
    border: 1px solid rgba(15, 23, 42, 0.168);
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.1);
    transition: background var(--d-fast) var(--ease-out);
  }
  /* The states live on the BUTTON, which ActionMenu owns: :hover reaches a
     descendant, :active does not. Hover is a mouse treatment — on touch iOS
     leaves it lit until the next tap. No hover lift: a press is feedback for
     something the user did; a hover lift is decoration for something they
     have not done yet. */
  @media (hover: hover) {
    :global(.fab-wrap button:hover) .fab { background: var(--accent-solid-hover); }
  }
  :global(.fab-wrap button:active) .fab {
    background: var(--accent-solid-press);
    transition-duration: 0s;
  }
  .fab-icon {
    display: inline-flex;
    transition: transform var(--d-norm) var(--ease-spring);
  }
  /* The plus becomes a close mark while the menu is up. Read off the
     button's own aria-expanded rather than a local `open` flag — the menu's
     open state belongs to ActionMenu now, and the ARIA is the one copy of
     it that both the screen reader and the stylesheet can see. */
  :global(.fab-wrap button[aria-expanded='true']) .fab-icon { transform: rotate(135deg); }

  /* Tab-bar clearance — THE formula, at the breakpoint where the bar
     actually appears (Shell shows .bottom-nav at 960px). This used to
     start at 720px with a hand-guessed 76px, which left the FAB sitting
     ON the tab bar for the whole 721–960px band. */
  @media (max-width: 960px) {
    .fab-wrap {
      bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px) + var(--s-3));
      /* The bottom edge was covered; the RIGHT edge wasn't. Held sideways,
         a notched phone puts 34-47px of unusable strip down the trailing
         edge — the disc, and the sheet that opens from it, sat under it.
         env() is 0 in portrait and on every desktop, so this is inert
         until it isn't. */
      right: calc(var(--s-5) + env(safe-area-inset-right, 0px));
    }
    /* Keyboard up (body.kb-open, set by Shell off editable focus): the tab
       bar has already yielded, and a cobalt disc floating over a
       half-height composer is one mis-tap from losing what you typed. It
       is back the moment the field blurs. Gated to the phone band on
       purpose — a desktop mouse focusing a search box is not a keyboard. */
    :global(body.kb-open) .fab-wrap { display: none; }
    /* A PHONE CONVERSATION HAS ITS OWN BOTTOM-RIGHT BUTTON, AND IT IS SEND.
       Comms sets body.comms-convo when the conversation owns the whole phone
       viewport (Shell already hides the topbar and the tab bar off the same
       class). With the tab bar gone the FAB re-bases lower — and lands
       squarely on the composer's send disc, which is a 44px circle pinned to
       bottom-right of the field. The kb-open rule above only saved us while
       something was focused: read a thread without typing, reach for Send,
       and the cobalt disc under your thumb was Quick Add. */
    :global(body.comms-convo) .fab-wrap { display: none; }
    /* THE FLOATING-BAR CONTRACT. Calendar's lift bar and the Jobs bulk bar
       are pinned to the same corner off the same clearance formula, and
       their trailing control is the one you reach for first — Cancel,
       Clear. The disc sat on it. While a bar is floating the disc is not:
       there is exactly one thing in the thumb corner at a time, and while
       something is in hand it is the bar. */
    :global(body.floating-bar) .fab-wrap { display: none; }
    :global(body.tell-open) .fab-wrap { display: none; }
  }

  @media (max-width: 720px) {
    .fab-wrap { right: calc(var(--s-4) + env(safe-area-inset-right, 0px)); }
    .fab { width: 52px; height: 52px; }
  }

  /* Phones: the tab bar's raised centre button (Tell CrewDocket) is the one
     floating action, as in the v2 design. Quick add stays in the topbar. */
  @media (max-width: 960px) { .fab-wrap { display: none; } }
</style>
