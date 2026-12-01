<script module>
  // ─── Landing memory ───
  // Within the Comms route the deck keeps this list MOUNTED while a
  // conversation is open on a phone, so backing out of a thread lands on
  // the untouched offset for free. Leaving the ROUTE unmounts the whole
  // page — and coming back used to land the inbox at its top, losing the
  // reader's place (the router deliberately resets the page scroller on
  // every route change; this list is the one designed exception). Module
  // scope survives the unmount. Keyed by folder label so a re-entry that
  // lands on a DIFFERENT folder (a `?f=` deep link, the default Inbox
  // after leaving from Snoozed) starts at its own top instead of
  // inheriting another folder's offset.
  let listMemory = { label: '', top: 0 };

  // ─── The second ask ───
  // threadInsight names ONE kind — the first its priority order matched — and
  // reports every other intent genuinely present as `secondaryKinds`. Nothing
  // rendered them, so a thread reading "damage" that ALSO carries a reschedule
  // looked identical in this list to one that did not, and the only way to
  // find the second ask was to open the conversation and read it.
  //
  // One extra chip. Muted, first secondary only, and no vocabulary of its own:
  // the labels below are threadInsight's own words, shortened only where the
  // primary spends a phrase a second chip cannot afford ('regular schedule' →
  // 'regular', 'happy · review?' → 'happy'). A wall of chips is how a list
  // stops being readable, so the wall is capped at one.
  //
  // Exported because the email lane renders this row verbatim (EmailDeck's
  // stated law: one brain, one chip vocabulary, one implementation — the two
  // lanes cannot drift apart because there is only one of it).
  const SECOND_ASK = {
    damage: 'damage',
    complaint: 'unhappy',
    cancel: 'cancel',
    reschedule: 'move it',
    eta: 'when?',
    book: 'booking',
    price: 'price?',
    referral: 'referral',
    payment: 'payment',
    recurring: 'regular',
    praise: 'happy',
    service: 'work?'
  };
  export function secondAsk(insight) {
    const k = insight && insight.secondaryKinds && insight.secondaryKinds[0];
    if (!k) return null;
    const label = SECOND_ASK[k];
    return label ? { kind: k, label } : null;
  }

  // ─── The one open swipe tray ───
  // MOVED (2026-08-03): the single-open-row rule now lives in ui.js's
  // `rowSwipe`, at ITS module scope, so it holds across every list that ever
  // adopts the gesture rather than only across this one. What stayed here is
  // the list's own handle on whoever is open — see `openRow` in the component
  // block below — because ui.js cannot know when the LIST decides the
  // question is over (a scroll, a tray button firing, selection mode opening).
</script>

<script>
  /* ThreadList — the inbox column of the Comms deck. Pure presentation:
   * receives the already-filtered/sorted thread array from the route and
   * reports selection + bulk actions back up. No messaging logic here.
   *
   * CARBON row anatomy — every row is a strict THREE-ZONE grid:
   *   [identity: selection rail · checkbox · avatar+unread dot]
   *   [facts: name + brain read on line 1, direction + preview on line 2]
   *   [trailing: time (tone-carried) over unread count / state glyphs]
   * The middle zone is the only elastic one (min-width:0 on every rail), so
   * a long name, a long brain label and a long preview all truncate — no
   * phrase ever wraps mid-sentence at any pane width.
   *
   * TRIAGE WITHOUT OPENING — hover (mouse) or focus (keyboard) reveals the
   * accelerator rail in the trailing zone: pin · snooze · resolve · archive.
   * It is an opaque overlay sized to the row's own fill, so revealing it
   * never reflows a single pixel of the three zones.
   *
   * KEYBOARD — the list owns j/k/Enter/Space/x/a/⇧J/⇧K/p/s/d/e while focus is
   * inside it (each handled key calls stopPropagation, so the route's
   * window-level shortcuts never double-fire). ⇧J/⇧K tick the row and step,
   * `a` takes the whole visible list, and the four bulk verbs act on the
   * selection whenever one is live — the legend says so out loud once it is.
   * Keys the route owns — / r n Escape — are
   * deliberately left to bubble. Roving tabindex: exactly one row is a tab
   * stop, so Tab never walks 200 rows. Enter and Space both ACTIVATE the row
   * (the role="button" contract); `x` is the select key in every mode.
   *
   * SELECTION is deliberate on both inputs: checkbox / ⌘-click / shift-range
   * on mouse, an explicit Select toggle or a 480ms long-press on touch. A
   * plain tap never selects unless selection mode is already engaged.
   *
   * Props:
   *   threads     — filtered + sorted thread array (route owns filtering).
   *   activeId    — currently open thread id.
   *   folderLabel — display name of the active folder ("Inbox", "Snoozed"…).
   *   emptyCopy   — { icon, title, sub } for the folder-tuned empty state.
   *   loading     — the threads subscription has not delivered yet. Renders
   *                 skeleton rows INSTEAD of the empty state: "Inbox zero"
   *                 over a cold boot on field LTE is a lie, not a state.
   *   onListScroll(top) — the list scroller's live offset, so the route can
   *                 lift its command band the way a phone inbox does.
   *   searchActive— true when the band search has a term (empty state CTA).
   *   showNewCta  — folder allows the "New message" empty-state CTA.
   *   replyAges   — { [threadId]: { age, tone } } for needs-reply threads;
   *                 the route derives it (reply radar), we just tone the
   *                 time in the trailing slot.
   *   drafts      — { [threadId]: text }. An unsent reply left in the
   *                 composer. Per device by nature (localStorage), so it is
   *                 the route that reads it and hands it down — a list that
   *                 read storage itself would be a second reader of a key
   *                 the composer owns. The open thread is excluded by the
   *                 row: its draft is already visible in the box.
   *   dueTexts    — { [threadId]: preview }. A staged reminder whose time has
   *                 passed. A LABEL and nothing else: nothing in this app
   *                 sends one, a person does.
   *   intel       — { [threadId]: { reasons, state, campaignId, campaignName,
   *                 canBook, confirmJob, recordKind, recordId } }. THE
   *                 CONNECTIVITY PROP: everything the row needs to say WHY it
   *                 is where it is and what it can reach. The route owns the
   *                 gathering (only it can read the job book, the invoice
   *                 book and the campaign records); the scoring itself is
   *                 lib/comms/ui.js §TRIAGE. Absent → the row renders exactly
   *                 as it did before this prop existed.
   *   searchTerm  — the band's live search term, verbatim. Empty = not
   *                 searching, and every search affordance below goes away.
   *   searchHits    — { [threadId]: { where, text } }. WHERE THE MATCH WAS.
   *                 The route already runs the three predicates to build the
   *                 filtered list, so it hands the answer over rather than
   *                 making 200 rows re-derive it — the same division of labour
   *                 as `intel`. `where` is the operator's word for the field
   *                 ('message', 'number'); a name match carries no `text`
   *                 because the name is already on the row and gets marked in
   *                 place.
   *   searchAllCount/onSearchAll — how many threads the term matches OUTSIDE
   *                 this folder, and the way out. A folder-scoped search that
   *                 finds nothing while the inbox holds nine matches is the
   *                 one empty state that must never be a dead end.
   *   waveId      — the campaign the list is currently filtered to, or null.
   *                 Used only to stop marking every row with a wave it is
   *                 already, by definition, part of.
   *   listKey     — an opaque string that changes when the list's CONTENTS
   *                 are replaced (folder, search, sort, wave). Resets the
   *                 render window; see WINDOWED RENDERING below.
   *   density     — bindable 'comfy' | 'compact'.
   *   sortMode    — bindable 'priority' | 'recent' | 'name' | 'unread'.
   *   selectedIds — bindable Set of thread ids (bulk select).
   *   onSelect(id), onNewMessage(), onBulk(action), onClearSelection(),
   *   onClearSearch() — callbacks up to the route.
   *   onPin/onSnooze/onResolve/onArchive(thread) — optional per-row
   *   accelerators (the same handlers the conversation header uses). When a
   *   host does not supply them the row rail degrades to a single-row
   *   onBulk() call — no new backend surface either way.
   *   onMarkRead/onBook/onConfirm/onOpenRecord(thread) — the four verbs that
   *   have no bulk equivalent. Each is offered ONLY when the row can actually
   *   do it (unread / a parsed date on a client / a job inside 48h / a matched
   *   record), so the rail never shows a control that would do nothing.
   */
  import { onDestroy } from 'svelte';
  import Panel from '../Panel.svelte';
  import Icon from '../Icon.svelte';
  import Button from '../Button.svelte';
  import { formatPhone } from '../comms.svelte.js';
  import { ts, fullTs, initials, isUnresponded, rowSwipe, longPress } from './ui.js';
  import ActionMenu from '../ActionMenu.svelte';
  // The app-wide tick. It used to be re-declared here, which made two files
  // the owner of one 10ms buzz.
  import { haptic, HAPTIC } from '../haptics.js';
  // The triage core's one-phrase picker (compact density — see the row
  // below). Its own line on purpose: inbox-triage.test.mjs pins the import
  // above verbatim as the proof that this list uses the SHARED row swipe and
  // never grew a second copy of it, so that line must not be edited.
  import { topReason, matchParts, rankBand, RANK_BAND_LABEL } from './ui.js';
  import { threadInsight } from './smartParse.js';

  let {
    threads = [],
    activeId = null,
    folderLabel = 'Inbox',
    emptyCopy = { icon: 'inbox', title: 'Nothing here', sub: '' },
    loading = false,
    onListScroll = null,
    searchActive = false,
    showNewCta = false,
    replyAges = {},
    drafts = {},
    dueTexts = {},
    intel = {},
    searchTerm = '',
    searchHits = {},
    searchAllCount = 0,
    onSearchAll = null,
    onFocusSearch = null,
    waveId = null,
    listKey = '',
    density = $bindable('comfy'),
    sortMode = $bindable('priority'),
    selectedIds = $bindable(new Set()),
    onSelect,
    onNewMessage,
    onBulk,
    onClearSelection,
    onClearSearch,
    onPin = null,
    onSnooze = null,
    onResolve = null,
    onArchive = null,
    onMarkRead = null,
    onBook = null,
    onConfirm = null,
    onOpenRecord = null
  } = $props();

  /* ─────────── ONE MARK ON A PHONE ───────────
     THE MEASURED PROBLEM, 2026-08-31, 375x812: a comfy row could carry FOUR
     marks — the brain read and the second ask on line 1, then two ranking
     reasons on line 3 — over a preview already truncated to ~25 characters
     by the nested-card insets. Read back, a screenful said "unhappy /
     urgent / damage reported / waiting 9m / new lead · waiting / waiting…"
     and almost nothing a customer had actually written. The operator's words
     were "it's just a big list".

     iOS Messages gives a row four things: who, what they said, when, and one
     state mark. That is the bar, and this codebase already had the answer —
     COMPACT density has picked exactly one mark since it shipped
     (`compactLead` → ui.js `topReason`, the reason that moved the row
     furthest, falling through to the brain read when the ranking found
     nothing). The phone does not need a different rule; it needs the rule
     compact already uses.

     So `narrow` makes the PHONE a density in this one respect: one mark on
     line 1, the preview on line 2, no why-line. Comfy on a desktop is
     untouched — the space is free there and the why-line is how the ranking
     explains itself to somebody who can see all of it at once.

     Matched in JS rather than CSS because this is not "hide the extra
     chips": a `display: none` why-line is still three chips rendered, still
     three nodes per row on the device with the least to spare, and it would
     leave line 1 showing the BRAIN read when the strongest signal is a
     ranking reason CSS cannot promote. Fails closed — no matchMedia, no
     `narrow`, and the row renders exactly as it did before. */
  let narrow = $state(false);
  $effect(() => {
    let mq = null;
    const onChange = (e) => { narrow = e.matches; };
    try {
      mq = window.matchMedia('(max-width: 720px)');
      narrow = mq.matches;
      mq.addEventListener('change', onChange);
    } catch (_) {}
    return () => { try { mq?.removeEventListener('change', onChange); } catch (_) {} };
  });
  const oneMark = $derived(density === 'compact' || narrow);

  /* ─── The compact row's one phrase ───
     `topReason` picks the reason that moved the thread furthest. One of them
     is already on the row: 'waiting 3h' is the exact string the trailing zone
     prints two inches to the right, toned by the reply radar. Spending a
     one-line row's only phrase on a repeat of the number beside it is the
     slot wasted, so it is filtered out before the pick — and a thread whose
     ONLY reason is that it is waiting correctly falls through to the brain
     chip, which is where 'Reply' already lives.

     A NOTE never takes the slot either. ui.js marks a rule `note` when it
     contributes nothing to the score — 'paid $285' is the first — and the one
     phrase on a compact row is for the reason that MOVED it. Filtered on the
     weight rather than on a second list of keys, so the next note added to
     the ranking is handled without touching this file. */
  const COMPACT_SKIP = new Set(['waiting']);
  const compactLead = (reasons) =>
    topReason((reasons || []).filter((r) => !COMPACT_SKIP.has(r.key) && r.w !== 0));

  /* ─── The row never says the same word twice ───
     THE MEASURED BUG, 2026-08-31: a row reading "unhappy" as its line-1 brain
     chip ALSO printed "unhappy" in the why-line underneath it, because the
     two vocabularies overlap by design — the loud brain kinds ARE ranking
     reasons (damage → 'damage reported', complaint → 'unhappy', book →
     'wants a booking'), which is exactly why COMPACT can spend its one slot
     on the reason instead of the read. Overlap is fine when only one of them
     is on screen. It is a defect when both are.

     ui.js closed its own half of this (the lead rule's words already carry
     the waiting age, so the `waiting` rule now says nothing). This is the
     other half, and it belongs here rather than in the ranking: the ranking
     does not know what line 1 is showing — the same reasons ride a compact
     row, an email row and a phone row, each of which spends line 1
     differently. Matched on the LABEL, not the key, because the labels are
     the thing the reader compares. */
  function whyFor(reasons, spoken) {
    const list = reasons || [];
    if (!spoken) return list;
    const s = String(spoken).trim().toLowerCase();
    return list.filter((r) => String(r.label).trim().toLowerCase() !== s);
  }

  // A row with no intel behaves exactly as it did before the prop existed —
  // frozen so a missing entry can never be written into by accident.
  const NO_INTEL = Object.freeze({
    reasons: [], score: 0,
    state: Object.freeze({ unread: false, awaitingUs: false, awaitingThem: false, optedOut: false, undelivered: false }),
    optedOut: false, unreachable: false, undelivered: false,
    campaignId: null, campaignName: '', canBook: false, confirmJob: null,
    recordKind: 'unknown', recordId: null, recordName: ''
  });
  const intelFor = (id) => intel?.[id] || NO_INTEL;

  // A single-row accelerator that has to borrow the bulk rail parks its
  // thread in the selection for the length of one write. That is plumbing,
  // not a mode — soloBusy keeps the bulk bar from flashing open for it.
  let soloBusy = $state(false);
  const bulkMode = $derived(selectedIds.size > 0 && !soloBusy);
  const allSelected = $derived(threads.length > 0 && selectedIds.size >= threads.length);

  // Explicit selection mode — the touch equivalent of "hover reveals the
  // checkbox". Off by default so a stray tap can never select anything.
  let selectMode = $state(false);

  /* ─────────── WINDOWED RENDERING ───────────
     PERFORMANCE IS PART OF BEAUTIFUL, and this list is read on a cold phone,
     outdoors, on LTE. Every row is a grid with an avatar, up to three lines,
     a marks column and (on touch) a swipe shell — so rendering all of a
     600-thread folder costs thousands of nodes to show the twelve that fit on
     screen, and every Firestore tick re-diffs all of them.

     What this is, stated exactly: a GROWING WINDOW, not a recycling
     virtualiser. The first `WINDOW_FIRST` rows render; scrolling within
     `WINDOW_TRIGGER_PX` of the bottom extends by `WINDOW_STEP`; rows that
     scroll off the TOP stay mounted. That is a deliberate trade — a recycling
     virtualiser needs a fixed row height, and these rows are honestly
     variable (comfy/compact, an optional group rule, an optional why-line),
     so a fixed-height virtualiser would either lie about the scrollbar or
     jitter on every re-measure. The window is O(what you have actually
     looked at) instead of O(folder), which is the whole win on the cold-phone
     case, and it keeps the scroll offset, the scroll memory and the keyboard
     walk exactly honest because every rendered row is a real row.

     `listKey` resets it: a folder switch, a search, a re-sort or a wave
     filter REPLACES the contents, so the window starts again at the top. */
  const WINDOW_FIRST = 40;
  const WINDOW_STEP = 40;
  const WINDOW_TRIGGER_PX = 800;
  const ROW_MIN_PX = 56;            // only used to size a scroll-memory restore
  let windowN = $state(WINDOW_FIRST);
  $effect(() => { listKey; windowN = WINDOW_FIRST; });

  const shown = $derived(threads.length > windowN ? threads.slice(0, windowN) : threads);
  const hiddenN = $derived(Math.max(0, threads.length - shown.length));
  function growWindow(to = windowN + WINDOW_STEP) {
    const next = Math.min(threads.length, Math.max(WINDOW_FIRST, to));
    if (next > windowN) windowN = next;
  }

  // ─────────── Roving focus ───────────
  // Keyed by thread id, not index: the list re-sorts under us on every
  // inbound message, and an index cursor would silently jump rows.
  let focusId = $state(null);
  let anchorId = $state(null);      // shift-range anchor
  // $state, not a bare object: Svelte 5 warns on a bind:this into a plain
  // property (binding_property_non_reactive), once per row, every render.
  const rowEls = $state({});        // id → row element (bind:this)

  // Indexed against the RENDERED rows: a tab stop pointing at a row the
  // window has not reached yet is a list Tab cannot enter.
  const focusIndex = $derived(focusId ? shown.findIndex((t) => t.id === focusId) : -1);
  const activeIndex = $derived(shown.findIndex((t) => t.id === activeId));
  // Exactly ONE row is a tab stop: the focused row, else the open row, else
  // the first. Tab lands in the list, arrows/j/k drive it from there.
  const tabStop = $derived(focusIndex >= 0 ? focusIndex : (activeIndex >= 0 ? activeIndex : 0));

  function focusRow(i) {
    const n = threads.length;
    if (!n) return;
    const idx = Math.max(0, Math.min(n - 1, i));
    const t = threads[idx];
    if (!t) return;
    // Walking off the end of the window pulls the next page in rather than
    // stopping dead — j/k must be able to reach every row in the folder.
    if (idx >= windowN) growWindow(idx + WINDOW_STEP);
    focusId = t.id;
    const land = () => {
      const el = rowEls[t.id];
      if (!el) return false;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: 'nearest' });
      return true;
    };
    // The row may not be in the DOM yet when the window just grew; one frame
    // later it is.
    queueMicrotask(() => { if (!land()) requestAnimationFrame(land); });
  }

  /* THE SEARCH FIELD IS THE TOP OF THIS LIST, on a keyboard.
     `/` has focused the band search since the route shipped, and that was the
     whole of the story: once the term was typed the hands had to leave the
     keyboard, find the mouse and click a row, which is the exact moment the
     shortcut stopped paying for itself. ArrowDown out of the field lands here;
     ArrowUp off row 0 goes back (see onRowKey). Exported rather than driven by
     a prop because focus is a DOM fact and the route holds the instance. */
  export function focusFirst() { focusRow(0); }
  /** Selection mode, from outside — the phone's folder sheet carries the
   *  control now that the list's own tool row is gone there. */
  export function startSelecting() { if (!selectMode) toggleSelectMode(); }

  // ─────────── Selection ───────────
  function toggleBulk(id) {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    selectedIds = next;
    anchorId = id;
  }
  function selectRange(fromId, toId) {
    const a = threads.findIndex((t) => t.id === fromId);
    const b = threads.findIndex((t) => t.id === toId);
    if (a < 0 || b < 0) { toggleBulk(toId); return; }
    const next = new Set(selectedIds);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(threads[i].id);
    selectedIds = next;
  }
  function selectAll() { selectedIds = new Set(threads.map((t) => t.id)); }
  function clearAll() {
    selectMode = false;
    anchorId = null;
    // Clear both ends: the bound set here, and the host's own bookkeeping.
    if (selectedIds.size) selectedIds = new Set();
    onClearSelection?.();
  }
  function toggleSelectMode() {
    selectMode = !selectMode;
    if (!selectMode) clearAll();
  }

  // ─────────── Row accelerators ───────────
  // Prefer the host's per-thread handlers (they toggle, and they own the
  // toast + failure copy). Without them, borrow the bulk rail for exactly
  // one row — same callback, same writes, nothing new invented.
  const ACTS = [
    { key: 'pin',     icon: 'pin' },
    { key: 'snooze',  icon: 'snooze' },
    { key: 'resolve', icon: 'check-circle' },
    { key: 'archive', icon: 'archive' }
  ];
  // The four verbs that only make sense one row at a time. `bulk()` has no
  // branch for any of them, so they must never be routed through it — a
  // silent no-op is worse than no button.
  const BULK_VERBS = new Set(['pin', 'snooze', 'resolve', 'archive']);

  // ─── Hold a thread for its menu (touch) ─── what Messages does. The swipe
  // trays carry Pin and Archive; the menu carries the whole triage set in
  // words: Open, Call, Pin/Unpin, Snooze, Mark read, Archive.
  let ctxThread = $state(null);
  let ctxMenu = $state(null);
  const ctxItems = $derived.by(() => {
    const t = ctxThread;
    if (!t) return [];
    const who = t.matchedName || formatPhone(t.phone || '') || 'this thread';
    const digits = String(t.phone || '').replace(/[^\d+]/g, '');
    const out = [{ key: 'open', label: 'Open', icon: 'external', onclick: () => onSelect?.(t.id) }];
    if (digits) out.push({ key: 'call', label: 'Call ' + who, icon: 'phone', onclick: () => { location.href = 'tel:' + digits; } });
    if (onPin) out.push({ key: 'pin', label: t.pinned ? 'Unpin' : 'Pin', icon: 'pin', onclick: () => accel('pin', t) });
    if (onSnooze) out.push({ key: 'snooze', label: 'Snooze', icon: 'clock', onclick: () => accel('snooze', t) });
    if ((t.unread?.any || 0) > 0 && onMarkRead) out.push({ key: 'read', label: 'Mark read', icon: 'eye', onclick: () => accel('read', t) });
    if (onArchive) out.push({ key: 'archive', label: 'Archive', icon: 'archive', onclick: () => accel('archive', t) });
    return out;
  });
  function holdRow(t) { ctxThread = t; ctxMenu?.show(); }
  function directFor(action) {
    if (action === 'pin')     return onPin;
    if (action === 'snooze')  return onSnooze;
    if (action === 'resolve') return onResolve;
    if (action === 'archive') return onArchive;
    if (action === 'read')    return onMarkRead;
    if (action === 'book')    return onBook;
    if (action === 'confirm') return onConfirm;
    if (action === 'record')  return onOpenRecord;
    return null;
  }

  /* ─────────── TRIAGE WITHOUT OPENING — the contextual verbs ───────────
     Read · Book · Confirm · Snooze · Open the client, from the row.

     Which of them a row shows is a property OF THAT ROW: a read thread has
     nothing to mark, a stranger's number has no client to open, and a text
     that named no date cannot be booked. A rail that always shows seven
     buttons and greys four of them is a rail nobody reads.

     Order is by how often the verb is the right one, and it is stable: the
     contextual slots come first, then the four that every row has. When two
     or more contextual verbs apply, `resolve` steps out — it is the least
     used of the four, it keeps the rail under six controls on a narrow pane,
     and it is still on `d` and in the bulk bar. */
  function actsFor(t, it) {
    const extra = [];
    if (it.canBook && onBook)         extra.push({ key: 'book',    icon: 'calendar' });
    else if (it.confirmJob && onConfirm) extra.push({ key: 'confirm', icon: 'check' });
    if ((t.unread?.any || 0) > 0 && onMarkRead) extra.push({ key: 'read', icon: 'eye' });
    if (it.recordId && onOpenRecord)  extra.push({ key: 'record',  icon: it.recordKind === 'lead' ? 'leads' : 'client' });
    if (!extra.length) return ACTS;
    const base = extra.length >= 2 ? ACTS.filter(a => a.key !== 'resolve') : ACTS;
    return extra.concat(base);
  }
  // The one verb a right-drag offers on a phone, where a tray can hold two
  // controls and no more. Same order as the rail.
  function primaryFor(t, it) {
    if (it.canBook && onBook)            return { key: 'book',    icon: 'calendar', label: 'Book' };
    if (it.confirmJob && onConfirm)       return { key: 'confirm', icon: 'check',    label: 'Confirm' };
    if ((t.unread?.any || 0) > 0 && onMarkRead) return { key: 'read', icon: 'eye',  label: 'Read' };
    if (it.recordId && onOpenRecord)      return { key: 'record',  icon: it.recordKind === 'lead' ? 'leads' : 'client', label: it.recordKind === 'lead' ? 'Lead' : 'Client' };
    return null;
  }
  function actState(action, t) {
    if (action === 'pin')     return !!t.pinned;
    if (action === 'resolve') return !!t.resolved;
    if (action === 'archive') return !!t.archived;
    if (action === 'snooze')  return !!(t.snoozedUntil && t.snoozedUntil > Date.now());
    return false;
  }
  const ACT_TITLE = {
    read:    'Mark read, stay here  ·  U',
    book:    'Book the date they named  ·  B',
    confirm: 'Mark the job confirmed  ·  C',
    record:  'Open their record  ·  I'
  };
  // Bulk-fallback only applies a state, it cannot lift one — so a row that
  // is already pinned/resolved/archived shows the accelerator inert instead
  // of pretending it will toggle.
  function actInert(action, t) {
    return !directFor(action) && action !== 'snooze' && actState(action, t);
  }
  function actTitle(action, t) {
    if (ACT_TITLE[action]) return ACT_TITLE[action];
    const on = actState(action, t);
    if (action === 'pin')     return (on ? (onPin ? 'Unpin' : 'Pinned') : 'Pin to top') + '  ·  P';
    if (action === 'snooze')  return 'Snooze 24h  ·  S';
    if (action === 'resolve') return (on ? (onResolve ? 'Reopen' : 'Resolved') : 'Mark resolved') + '  ·  D';
    return (on ? (onArchive ? 'Unarchive' : 'Archived') : 'Archive') + '  ·  E';
  }
  function accel(action, t) {
    if (!t) return;
    // A live selection owns the four bulk verbs — acting on one row while
    // twenty are ticked is exactly the accident this mode exists to prevent.
    // The contextual four have no bulk form and are left alone.
    if (selectedIds.size && BULK_VERBS.has(action)) { onBulk?.(action); return; }
    const fn = directFor(action);
    if (fn) { fn(t); return; }
    if (!onBulk || !BULK_VERBS.has(action)) return;
    // Borrow the bulk rail for exactly one row. The host clears the set when
    // the write lands; if it fails, the row stays ticked and the bar opens —
    // which is the truth of what happened.
    soloBusy = true;
    selectedIds = new Set([t.id]);
    Promise.resolve(onBulk(action)).catch(() => {}).finally(() => { soloBusy = false; });
  }

  // ─────────── Row swipe — triage without opening ───────────
  // Touch has no hover, so the accelerator rail (which IS the desktop triage
  // surface) is unreachable on the primary device. The gesture replaces it:
  //   drag left  → Snooze · Archive
  //   drag right → Pin
  // The gesture itself is `rowSwipe` from lib/comms/ui.js — the SHARED one.
  //
  // CLOSED 2026-08-03. This file used to carry its own local copy of the whole
  // action, ~120 lines, written to the same physics as the export while the
  // export was being written in another scope. Two implementations of one
  // gesture is how two rows on the same phone end up feeling different, and
  // the note that sat here said the swap needed a markup + CSS restructure.
  // It did — and the restructure is now done. For the record, what moved:
  //
  //   • the action attaches to `.th-swipe` (the container), not `.thread`.
  //     `.th-swipe.on` was ALREADY `position: relative; overflow: hidden` with
  //     `.th-zones` absolutely filling it, which is exactly ui.js's markup
  //     contract; only the attachment point was wrong. It must NOT go on the
  //     `<li>` — the `<li>` also holds the `Pinned / Everything else` group
  //     heading, and `overflow: hidden` on it would clip that.
  //   • the container is the ancestor of `.thread`, so ui.js's capture-phase
  //     click swallow now beats the row's own `onclick`. That is what killed
  //     the old `onLock → suppressClick` hand-off (see onRowClick).
  //   • custom properties `--rs`/`--rs-t` → `--row-x`/`--row-t`, inherited
  //     down to `.thread`. No `0px` fallback inside translateX(), on purpose:
  //     with `--row-x` unset the declaration is invalid at computed-value time
  //     and resolves to `none`, so a resting row carries NO transform.
  //   • tray width: was the fixed 92/176 constants, is now MEASURED off the
  //     rendered zone. The CSS already capped it at `min(92px, 40% - 12px)`,
  //     so the detent now lands on the tray that is actually on screen — the
  //     one case the old `restFor()` could disagree with was a phone narrow
  //     enough for its `Math.max(64, …)` floor to overrun the painted zone.
  //
  // What the shared one adds that the local one did not have: the `blockedBy`
  // overlay guard (never drag a row out from under an open sheet), the 400ms
  // capture-phase tap swallow, tap-an-open-row-to-close, and
  // prefers-reduced-motion on the release.
  //
  // Zero desktop surface: gated on `hover: none`, so on a mouse the action
  // attaches passive touch listeners that return on the first line and the
  // zones are never rendered at all.
  const SWIPE_FLICK = 0.4;   // px/ms — a flick commits regardless of distance
  const SWIPE_COMMIT = 0.4;  // fraction of row width that means "do it"

  let swipeOn = $state(false);
  $effect(() => {
    let mq = null;
    const onChange = (e) => { swipeOn = e.matches; if (!e.matches) closeOpenRow(); };
    try {
      mq = window.matchMedia('(hover: none)');
      swipeOn = mq.matches;
      mq.addEventListener('change', onChange);
    } catch (_) {}
    return () => { try { mq?.removeEventListener('change', onChange); } catch (_) {} };
  });
  // Selection mode owns the verbs — the bulk bar is the surface then, exactly
  // as it already is for the hover rail.
  const swipeReady = $derived(swipeOn && !selectMode && !bulkMode);
  $effect(() => { if (!swipeReady) closeOpenRow(); });

  // ─── The list's handle on the one open tray ───
  // ui.js keeps the single-open-row rule itself (module-level, so a touch on
  // any row shuts whoever else is holding one). These two exist only for the
  // moments the LIST — not the gesture — decides the question is over: a
  // scroll, a tray button firing, selection mode opening, unmount.
  // `register` hands the api over once per row; `isOpen()` is ASKED rather
  // than assumed, so a handle left behind by an unmounted row can never eat a
  // live tap.
  const rowApis = new Map();
  let openRow = { id: null, api: null };

  function bindRow(id, api) { rowApis.set(id, api); }
  function noteRowOpen(id, side) {
    if (side) openRow = { id, api: rowApis.get(id) || null };
    else if (openRow.id === id) openRow = { id: null, api: null };
  }
  function closeOpenRow(exceptId = null) {
    const { id, api } = openRow;
    if (!id || id === exceptId) return false;
    openRow = { id: null, api: null };
    try { if (api?.isOpen?.()) { api.close(); return true; } } catch (_) {}
    return false;
  }
  // A tray button acts through the SAME accelerator path as the hover rail
  // and the keyboard: one set of handlers, one set of toasts, one truth.
  function zoneAct(action, t) {
    closeOpenRow();
    haptic(HAPTIC.commit);
    accel(action, t);
  }

  // ─────────── Pointer ───────────
  // Long-press (touch only) enters selection mode. Movement, lift or cancel
  // all abort it, so it can never fight a scroll.
  let pressTimer = null;
  let pressAt = null;
  let suppressClick = false;
  let lastPointer = 'mouse';

  function cancelPress() {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
    pressAt = null;
  }
  function onRowPointerDown(e, t) {
    lastPointer = e.pointerType || 'mouse';
    suppressClick = false;
    cancelPress();
    if (e.pointerType !== 'touch') return;
    pressAt = { x: e.clientX, y: e.clientY };
    pressTimer = setTimeout(() => {
      pressTimer = null;
      suppressClick = true;
      selectMode = true;
      toggleBulk(t.id);
      // The hold tick, from the one grammar: 8 crossing a line, 10 committing,
      // 12 when a press-and-hold takes hold. The last raw vibrate in this file.
      haptic(HAPTIC.hold);
    }, 480);
  }
  function onRowPointerMove(e) {
    if (!pressTimer || !pressAt) return;
    if (Math.abs(e.clientX - pressAt.x) > 10 || Math.abs(e.clientY - pressAt.y) > 10) cancelPress();
  }

  function onRowClick(e, t) {
    cancelPress();
    if (suppressClick) { suppressClick = false; return; }
    // A row holding its swipe tray open is asking a question. The next tap
    // answers "no" — it closes the tray, it does not open the conversation.
    // ui.js's rowSwipe owns that on touch now: it closes on touchend and
    // swallows the resulting click in the capture phase on `.th-swipe`, an
    // ANCESTOR of this element, so on a phone this handler is never reached
    // for that tap at all. What is left here is the backstop for any pointer
    // that produces a click without a touch sequence, and it asks the action
    // whether a tray is genuinely open rather than trusting the id.
    if (closeOpenRow()) return;
    if (e.shiftKey && anchorId) { selectRange(anchorId, t.id); return; }
    if (e.metaKey || e.ctrlKey) { toggleBulk(t.id); return; }
    // In selection mode (or a touch selection already in flight) a tap
    // ticks the row — it never navigates out from under the user.
    if (selectMode || (bulkMode && lastPointer === 'touch')) { toggleBulk(t.id); return; }
    focusId = t.id;
    anchorId = t.id;
    onSelect?.(t.id);
  }

  // ─────────── Keyboard ───────────
  // Handled keys stop propagating so the route's window listener cannot
  // also act on them; everything else (/ r n Escape) bubbles untouched.
  function onRowKey(e, t, i) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    const own = () => { e.preventDefault(); e.stopPropagation(); };

    if (k === 'j' || k === 'ArrowDown') { own(); focusRow(i + 1); return; }
    // ArrowUp off the top row hands focus back to the search field — the
    // return leg of the walk `/` starts. `k` deliberately does NOT: it is a
    // vim key for driving the list, and a list-driving key that silently
    // parks the cursor in a text input types the next `j` into the search box.
    if (k === 'ArrowUp' && i === 0 && onFocusSearch) { own(); onFocusSearch(); return; }
    if (k === 'k' || k === 'ArrowUp')   { own(); focusRow(i - 1); return; }
    if (k === 'Home')                   { own(); focusRow(0); return; }
    if (k === 'End')                    { own(); focusRow(threads.length - 1); return; }
    if (k === 'Enter' || k === 'o' || k === 'O') { own(); anchorId = t.id; onSelect?.(t.id); return; }
    // The row IS a role="button", so Space must do what a click does — and
    // what a click does here is mode-dependent (see onRowClick): tick the row
    // while selecting, open it otherwise. It used to always tick, which both
    // broke the button contract and contradicted the pane's own legend, where
    // `x` is the select key and Space is not advertised at all.
    if (k === ' ' || k === 'Spacebar') {
      own();
      if (selectMode || bulkMode) toggleBulk(t.id);
      else { focusId = t.id; anchorId = t.id; onSelect?.(t.id); }
      return;
    }
    if (k === 'x' || k === 'X') { own(); toggleBulk(t.id); return; }
    /* ─── Working a wave with the left hand ───
       Sixty rows ticked with `x` then `j`, `x` then `j`, is two keys a row and
       a hand that never leaves the keyboard for the bar. Shift+J/K is one:
       tick this row and step. It writes to the SAME selection state the
       checkbox, the ⌘-click and the 480ms long-press write to — no second
       notion of "selected" — and it turns selection mode on so the bulk bar
       (and its "All {n}") is already open when the walk stops.
       Deliberately ADD-only: passing back over a ticked row must not untick
       it, or a repeat that overshoots by one silently drops a row. `x` is
       still the toggle. */
    if (k === 'J' || k === 'K') {
      own();
      selectMode = true;
      if (!selectedIds.has(t.id)) toggleBulk(t.id);
      focusRow(k === 'J' ? i + 1 : i - 1);
      return;
    }
    // Everything the list is currently showing — which is the folder, the
    // search and the wave filter the route has already applied, so it can
    // never reach past what is on screen.
    if (k === 'a' || k === 'A') { own(); selectMode = true; selectAll(); return; }
    if (k === 'p' || k === 'P') { own(); accel('pin', t); return; }
    if (k === 's' || k === 'S') { own(); accel('snooze', t); return; }
    if (k === 'd' || k === 'D') { own(); accel('resolve', t); return; }
    if (k === 'e' || k === 'E') { own(); accel('archive', t); return; }
    // The contextual four. Each is a no-op on a row that cannot do it, so
    // the key never fires a verb the row was not offering.
    if (k === 'u' || k === 'U') { own(); accel('read', t); return; }
    if (k === 'b' || k === 'B') { own(); accel('book', t); return; }
    if (k === 'c' || k === 'C') { own(); accel('confirm', t); return; }
    if (k === 'i' || k === 'I') { own(); accel('record', t); return; }
    if (k === 'Escape' && selectMode) { selectMode = false; /* let the route clear the set */ }
  }

  // Seven — one screenful on a phone, so the skeleton fills the pane instead
  // of hinting at a short list that then grows.
  const SKELETON_ROWS = [0, 1, 2, 3, 4, 5, 6];

  /* ─────────── Section rules — the two seams that earn their line ───────────

     'recent': the route sorts pinned first, so the list is genuinely two
     lists. Saying so once beats leaving the reader to infer it from a glyph.

     'priority' (THE DEFAULT, and the one that had nothing): `orderThreads`
     returns a continuum, and a continuum on a phone reads as one long list in
     an order taken on faith. The seam is RANK_RULES' own zero — see
     `rankBand` in ui.js — so "Needs you" means "the table found a reason",
     not a number somebody tuned.

     WHAT A HEADING COSTS, and why both are gated: a rule is ~30px, which on a
     375x812 phone is most of a row, and the mobile pass that cut this route's
     chrome from 497px to 298px did it to fit seven. So a heading has to be
     paying for itself before it is drawn:
       • never while SEARCHING — the reader is looking for one person, and
         splitting eleven results into two labelled piles helps nobody;
       • never when one side is empty — a heading over the whole list is a
         label for "the list", which the pane header already is;
       • never under SECTION_MIN rows — at five rows the whole list is on
         screen at once and the seam is visible without being drawn. */
  const SECTION_MIN = 6;
  const pinnedCount = $derived(threads.reduce((n, t) => n + (t.pinned ? 1 : 0), 0));
  const showGroups = $derived(sortMode === 'recent' && pinnedCount > 0 && pinnedCount < threads.length);
  const workCount = $derived.by(() => {
    if (sortMode !== 'priority') return 0;
    let n = 0;
    for (const t of threads) if (rankBand(intelFor(t.id).score) === 'work') n++;
    return n;
  });
  const showBands = $derived(
    sortMode === 'priority' && !searchTerm &&
    threads.length >= SECTION_MIN && workCount > 0 && workCount < threads.length
  );
  const sectioned = $derived(showGroups || showBands);
  // One vocabulary for both modes: 'rest' is 'Everything else' either way, so
  // a reader who flips the sort does not have to learn a second word for the
  // same pile.
  const sectionOf = (t) => (showGroups ? (t.pinned ? 'pinned' : 'rest') : rankBand(intelFor(t.id).score));
  const sectionLabel = (k) => (k === 'pinned' ? 'Pinned' : RANK_BAND_LABEL[k] || '');
  function sectionCount(k) {
    if (showGroups) return k === 'pinned' ? pinnedCount : threads.length - pinnedCount;
    return k === 'work' ? workCount : threads.length - workCount;
  }

  // ─────────── Scroll memory (see the module block up top) ───────────
  // Saved continuously from the scroller itself; restored ONCE per mount,
  // and only after rows actually exist — the threads subscription delivers
  // async, and restoring against an empty list just clamps to 0 and the
  // remembered place is silently gone.
  let listEl = $state(null);
  let memoryRestored = false;
  function rememberScroll(e) {
    const el = e.currentTarget;
    const top = el.scrollTop;
    listMemory = { label: folderLabel, top };
    // Scrolling is "not this one" — the open tray closes with the movement.
    closeOpenRow();
    // Approaching the end of the window: pull the next page in BEFORE the
    // reader reaches the bottom, so a fast flick never lands on a wall.
    if (hiddenN > 0 && (el.scrollHeight - top - el.clientHeight) < WINDOW_TRIGGER_PX) growWindow();
    // The route lifts its command band off these two numbers: how far we are
    // down, and how much room is left. Lifting the band GROWS this scroller,
    // so a list with barely anything to scroll must not lift — it would clamp
    // straight back to the top and bounce the header.
    onListScroll?.(top, Math.max(0, el.scrollHeight - el.clientHeight));
  }
  $effect(() => {
    if (memoryRestored || !listEl || threads.length === 0) return;
    memoryRestored = true;
    const { label, top } = listMemory;
    if (!top || label !== folderLabel) return;
    // The window has to reach the remembered place before the scroller can:
    // restoring against 40 rows just clamps to the bottom of those 40 and
    // the reader's place is quietly gone. ROW_MIN_PX is a floor, so this
    // over-estimates the rows needed rather than landing short.
    growWindow(Math.ceil(top / ROW_MIN_PX) + WINDOW_STEP);
    listEl.scrollTop = top;   // instant — the ul carries no smooth behavior
    // Re-assert after first paint: late-arriving rows can grow scrollHeight
    // past what the sync write could reach, leaving the restore one screen
    // short. Guard on the label so a folder change inside the same frame
    // (a ?f= deep link resolving) is never overridden.
    requestAnimationFrame(() => {
      if (listEl && listMemory.label === folderLabel) listEl.scrollTop = top;
    });
  });

  onDestroy(() => { cancelPress(); closeOpenRow(); });
</script>

<Panel span={12} class="pane pane-threads">
  {#snippet header()}
    <div class="tl-id">
      <span class="tl-folder">{folderLabel}</span>
      <span class="tl-count">{threads.length}</span>
    </div>
    <div class="tl-actions">
      <button
        class="tl-tool"
        class:on={selectMode || bulkMode}
        aria-label="Selection mode"
        aria-pressed={selectMode || bulkMode}
        title={selectMode || bulkMode ? 'Leave selection mode' : 'Select threads'}
        onclick={toggleSelectMode}
        type="button"
      >
        <Icon name="check-circle" size={13} />
      </button>
      <button
        class="tl-tool"
        aria-label="Density"
        title="Density toggle ({density === 'comfy' ? 'comfortable' : 'compact'})"
        onclick={() => density = density === 'comfy' ? 'compact' : 'comfy'}
        type="button"
      >
        {#if density === 'comfy'}
          <Icon name="menu" size={13} />
        {:else}
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><line x1="3" y1="8" x2="21" y2="8"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="16" x2="21" y2="16"/></svg>
        {/if}
      </button>
      <select class="tl-sort" bind:value={sortMode} aria-label="Sort threads">
        <option value="priority">Who needs you</option>
        <option value="recent">Recent first</option>
        <option value="unread">Unread first</option>
        <option value="name">Name A→Z</option>
      </select>
    </div>
  {/snippet}

  <!-- ─────────── The bulk bar ───────────
       THE MEASURED PROBLEM: after a blast the highest-value action is "these
       forty are answers I have already counted — resolve the lot". The bar
       could do it, but it only existed once something was already selected,
       so reaching it from a wave-filtered list cost four steps and the second
       one was a tap on a ROW: mis-hit it and the conversation opens instead,
       and on a phone that pushes the whole list off-screen.

       Now the bar opens with SELECTION MODE, before anything is ticked, with
       "All N" as its first control — Select · All 40 · Resolve, three taps,
       and none of them lands on a row. N is `threads.length`, which is the
       list the route has already filtered (folder, search, wave), so "All"
       means exactly what the operator can see and nothing behind it.

       Resolve leads the verbs because it is the one the wave is worked with;
       Pin moves to the end because a bulk pin is the rarest of the four. The
       verbs sit disabled until something is selected rather than vanishing —
       a bar whose contents move as you use it is a bar you have to re-read. -->
  {#if bulkMode || selectMode}
    {@const n = selectedIds.size}
    <div class="bulk-bar">
      <span class="bulk-count" class:idle={n === 0}>
        {n > 0 ? n + ' selected' : 'Nothing selected yet'}
      </span>
      <div class="bulk-acts">
        {#if !allSelected && threads.length > 0}
          <button class="bulk-btn all" type="button" onclick={selectAll} title="Select every conversation in this list">All {threads.length}</button>
        {/if}
        <button class="bulk-btn primary" type="button" disabled={n === 0} title="Mark resolved  ·  D" onclick={() => onBulk?.('resolve')}>Resolve</button>
        <button class="bulk-btn" type="button" disabled={n === 0} title="Snooze 24h  ·  S" onclick={() => onBulk?.('snooze')}>Snooze 24h</button>
        <button class="bulk-btn" type="button" disabled={n === 0} title="Archive  ·  E" onclick={() => onBulk?.('archive')}>Archive</button>
        <button class="bulk-btn" type="button" disabled={n === 0} title="Pin to top  ·  P" onclick={() => onBulk?.('pin')}>Pin</button>
        <button class="bulk-btn ghost" type="button" onclick={clearAll}>{n > 0 ? 'Clear' : 'Done'}</button>
      </div>
    </div>
  {/if}

  <ul
    bind:this={listEl}
    class="tl-list"
    class:compact={density === 'compact'}
    class:picking={selectMode || bulkMode}
    aria-label="{folderLabel} conversations"
    aria-busy={loading && threads.length === 0 ? 'true' : undefined}
    onscroll={rememberScroll}
  >
    {#each shown as t, i (t.id)}
      {@const snoozed = t.snoozedUntil && t.snoozedUntil > Date.now()}
      {@const needsReply = isUnresponded(t)}
      {@const unreadN = t.unread?.any || 0}
      {@const insight = threadInsight(t)}
      {@const it = intelFor(t.id)}
      {@const primary = primaryFor(t, it)}
      <!-- THE ONE FACT, at compact density AND ON EVERY PHONE (`oneMark`,
           see the block above the compact helper). A compact row has no
           preview and no why-line — it is the density the operator drops
           into to work sixty campaign replies, and it was the density that
           could not tell
           a counted "SNOW" from a person asking a question. So the single
           mark after the name becomes the reason that moved the row furthest
           (ui.js's topReason), not the brain read.

           Why the reason wins that slot over the brain: the loud brain kinds
           ARE reasons already — damage, complaint, book, reschedule, price
           all come back out of `asking`/`trouble` in the operator's own
           words — while the reason vocabulary can also say the four things
           the brain has no way to know: "opted out", "counted on the
           campaign", "waiting 3h", "owes $285". Comfy is untouched: it keeps
           the brain, the second ask, the preview and the full why-line. -->
      {@const lead = oneMark ? compactLead(it.reasons) : null}
      <!-- SEARCH, MADE LEGIBLE — and MARKED IN PLACE wherever the row is
           already showing the field that matched.

           The first cut of this printed a context line under every hit, and
           on a comfy row that made the commonest case read:

               message  how much for gutters on a 2 store…
               ↳        how much for gutters on a 2 storey?

           the same sentence twice, once ellipsed. A row that repeats itself
           is the noise this whole pass is removing, so the rule is: if the
           field that matched is ALREADY on the row, highlight it there —
           the name on line 1, the preview on line 2 — and the extra line is
           only spent on what the row genuinely cannot show. That leaves two
           cases for it: a message hit at COMPACT density, which has no
           preview at all, and a NUMBER hit at any density, because the row
           prints the name and never the digits that matched. -->
      {@const nameTxt = t.matchedName || formatPhone(t.phone) || 'Unknown'}
      {@const hit = searchTerm ? (searchHits[t.id] || null) : null}
      {@const nameParts = hit && hit.where === 'name' ? matchParts(nameTxt, searchTerm, { pad: 10, max: 80 }) : null}
      {@const previewParts = hit && hit.where === 'message' && density === 'comfy' ? matchParts(t.lastMsgPreview || '', searchTerm) : null}
      {@const hitLine = hit && hit.text && !previewParts ? hit : null}
      <!-- AN UNSENT REPLY. Not on the row you have OPEN — its draft is in the
           box in front of you, and a row marking text you can see is the list
           talking to itself. Not during a search either: line 2 is then
           answering "where did the term match", and one line cannot answer two
           questions without lying about one of them. -->
      {@const draft = t.id !== activeId && !previewParts ? String(drafts[t.id] || '').trim() : ''}
      <!-- A STAGED REMINDER THAT HAS COME DUE. A label; a person sends it. -->
      {@const due = String(dueTexts[t.id] || '').trim()}
      {@const sect = sectioned ? sectionOf(t) : null}
      {@const groupHead = sect !== null && (i === 0 || sectionOf(threads[i - 1]) !== sect)}
      <li class:has-group={groupHead}>
        {#if groupHead}
          <p class="tl-group">
            <span class="tl-group-l">{sectionLabel(sect)}</span>
            <span class="tl-group-n">{sectionCount(sect)}</span>
          </p>
        {/if}
        <!-- SWIPE SHELL — `display: contents` until the gesture is live, so
             on a mouse this element does not exist as far as layout is
             concerned and the row is the same box it has always been.
             It is also the gesture's node: ui.js's rowSwipe wants the action
             on the clipping container, an ANCESTOR of the row, so its
             capture-phase click swallow lands before the row's own onclick.
             Not the <li> — that carries the group heading too. -->
        <div
          class="th-swipe"
          class:on={swipeReady}
          use:rowSwipe={{
            enabled: swipeReady,
            leadSelector: '.th-zone.lead',
            trailSelector: '.th-zone.trail',
            threshold: SWIPE_COMMIT,
            flick: SWIPE_FLICK,
            onCommit: (side) => accel(side === 'lead' ? 'pin' : 'archive', t),
            onOpen: (side) => noteRowOpen(t.id, side),
            register: (api) => bindRow(t.id, api)
          }}
          use:longPress={{ enabled: swipeReady, onHold: () => holdRow(t) }}
        >
          {#if swipeReady}
            <!-- Action zones: flat CARBON fills, semantic ink, no gradients.
                 They sit BEHIND the row and are revealed by it moving. Real
                 buttons (the tray rests open), out of the tab order — the
                 keyboard has p/s/e for exactly these verbs. -->
            <div class="th-zones" aria-hidden="true">
              <!-- LEAD (drag right): the row's own best verb, then Pin. The
                   verb changes with the row — Book a named date, Confirm a
                   job inside 48h, mark it Read, open the record — but the
                   FULL-swipe commit stays Pin on every row, always. A commit
                   gesture whose meaning changes per row is how muscle memory
                   archives the wrong conversation. -->
              <span class="th-zone lead" class:two={!!primary}>
                {#if primary}
                  <button
                    class="th-zbtn primary"
                    type="button"
                    tabindex="-1"
                    aria-label="{primary.label} — {t.matchedName || formatPhone(t.phone) || 'unknown number'}"
                    onclick={(e) => { e.stopPropagation(); zoneAct(primary.key, t); }}
                  >
                    <Icon name={primary.icon} size={15} />
                    <span class="th-zl">{primary.label}</span>
                  </button>
                {/if}
                <button
                  class="th-zbtn pin"
                  type="button"
                  tabindex="-1"
                  aria-label="{t.pinned ? 'Unpin' : 'Pin'} conversation with {t.matchedName || formatPhone(t.phone) || 'unknown number'}"
                  onclick={(e) => { e.stopPropagation(); zoneAct('pin', t); }}
                >
                  <Icon name="pin" size={15} />
                  <span class="th-zl">{t.pinned ? 'Unpin' : 'Pin'}</span>
                </button>
              </span>
              <span class="th-zone trail">
                <button
                  class="th-zbtn snooze"
                  type="button"
                  tabindex="-1"
                  aria-label="Snooze conversation 24 hours"
                  onclick={(e) => { e.stopPropagation(); zoneAct('snooze', t); }}
                >
                  <Icon name="snooze" size={15} />
                  <span class="th-zl">Snooze</span>
                </button>
                <button
                  class="th-zbtn archive"
                  type="button"
                  tabindex="-1"
                  aria-label="{t.archived ? 'Unarchive' : 'Archive'} conversation"
                  onclick={(e) => { e.stopPropagation(); zoneAct('archive', t); }}
                >
                  <Icon name="archive" size={15} />
                  <span class="th-zl">{t.archived ? 'Unarchive' : 'Archive'}</span>
                </button>
              </span>
            </div>
          {/if}
          <div
            bind:this={rowEls[t.id]}
            class="thread"
            class:active={activeId === t.id}
            class:unread={unreadN > 0}
            class:selected={selectedIds.has(t.id)}
            data-kind={t.matchedKind || 'unknown'}
            role="button"
            tabindex={i === tabStop ? 0 : -1}
            aria-current={activeId === t.id ? 'true' : undefined}
            aria-label="Conversation with {t.matchedName || formatPhone(t.phone) || 'unknown number'}"
            onclick={(e) => onRowClick(e, t)}
            onmousedown={(e) => { if (e.shiftKey) e.preventDefault(); }}
            onpointerdown={(e) => onRowPointerDown(e, t)}
            onpointermove={onRowPointerMove}
            onpointerup={cancelPress}
            onpointercancel={cancelPress}
            onpointerleave={cancelPress}
            onfocus={() => { focusId = t.id; }}
            onkeydown={(e) => onRowKey(e, t, i)}
          >
            <!-- ZONE 1 — identity. Fixed width, never reflows. -->
            <span class="thread-rail" aria-hidden="true"></span>
            <input
              type="checkbox"
              class="th-check"
              tabindex="-1"
              checked={selectedIds.has(t.id)}
              onclick={(e) => {
                e.stopPropagation();
                if (e.shiftKey && anchorId) selectRange(anchorId, t.id); else toggleBulk(t.id);
              }}
              aria-label="Select conversation with {t.matchedName || formatPhone(t.phone) || 'unknown number'}"
            />
            <span class="avatar" data-kind={t.matchedKind || 'unknown'}>
              {initials(t.matchedName || t.phone)}
              {#if unreadN > 0}<span class="avatar-dot" aria-hidden="true"></span>{/if}
            </span>

            <!-- ZONE 2 — facts. The only elastic zone; everything truncates. -->
            <div class="th-main">
              <div class="th-line1">
                <span class="th-name">{#if nameParts}{#each nameParts as p, pi (pi)}{#if p.hit}<mark class="th-mark">{p.text}</mark>{:else}{p.text}{/if}{/each}{:else}{nameTxt}{/if}</span>
                <!-- ONE loud brain read — insight wins, then Reply, then New
                     — plus, only when the same text carried a second ask, one
                     muted chip behind it. One chip vocabulary either way: a
                     tone dot plus a truncating label. No fills, no borders,
                     no per-intent chip palette. -->
                {#if lead}
                  <!-- Compact only. Same dot+label unit as everything else on
                       this line; the tone comes from the rule that earned it,
                       so red still means "this changes what you may do". -->
                  <span class="why why-lead" data-tone={lead.tone} title="Why this is here — the strongest reason the inbox ranked it">
                    <span class="why-dot" aria-hidden="true"></span>
                    <span class="why-l">{lead.label}</span>
                  </span>
                {:else if insight}
                  <span class="brain" data-kind={insight.kind} class:urgent={insight.urgent} title={insight.urgent ? 'Urgent — detected in their last text' : 'Detected in their last text'}>
                    <span class="brain-dot" aria-hidden="true"></span>
                    <span class="brain-txt">{insight.label}</span>
                    {#if insight.hasNotes}<span class="brain-note" title="Access / pet note in this thread"></span>{/if}
                  </span>
                  <!-- The SECOND ask, when the same text carries one. Same
                       chip, muted: ink-3 label, a smaller tone dot, and the
                       air a boxless mark needs so two dot+label units never
                       read as one phrase. -->
                  {@const second = oneMark ? null : secondAsk(insight)}
                  {#if second}
                    <span class="brain brain-2" data-kind={second.kind} title="Also in their last text">
                      <span class="brain-dot" aria-hidden="true"></span>
                      <span class="brain-txt">{second.label}</span>
                    </span>
                  {/if}
                {:else if needsReply}
                  <span class="brain" data-kind="reply" title="No reply for >4h">
                    <span class="brain-dot" aria-hidden="true"></span>
                    <span class="brain-txt">Reply</span>
                  </span>
                {:else if t.matchedKind === 'unknown'}
                  <span class="brain" data-kind="new" title="Number not in the CRM yet">
                    <span class="brain-dot" aria-hidden="true"></span>
                    <span class="brain-txt">New</span>
                  </span>
                {/if}
              </div>
              {#if hitLine}
                <p class="th-hit">
                  <span class="th-hit-k">{hitLine.where}</span>
                  <span class="th-hit-t">{#each matchParts(hitLine.text, searchTerm) as p, pi (pi)}{#if p.hit}<mark class="th-mark">{p.text}</mark>{:else}{p.text}{/if}{/each}</span>
                </p>
              {/if}
              {#if density === 'comfy'}
                <div class="th-line2">
                  {#if draft}
                    <!-- THE UNSENT REPLY, said before the preview it replaces.
                         What the operator needs from this row is not what the
                         customer last said — the row said that yesterday —
                         it is that there are words here nobody has sent. So
                         the marker leads the line and the draft becomes the
                         preview. Amber: unfinished, not wrong. -->
                    <span class="why th-draft" data-tone="amber" title="You have an unsent reply on this conversation, on this device">
                      <span class="why-dot" aria-hidden="true"></span>
                      <span class="why-l">Draft</span>
                    </span>
                  {:else if t.lastMsgDirection === 'out'}
                    <!-- "You:" — what every messaging app says. An arrow on
                         every row (in one way, out the other) was a glyph to
                         decode, and on an inbox where they spoke last it was
                         the same arrow eleven times. -->
                    <span class="dir-you" title="You sent last — waiting on them">You:</span>
                  {/if}
                  <!-- Windowed when the search hit is in here: `matchParts`
                       cuts from the FRONT so a match 180 characters into a
                       preview CSS truncates at ~50 is still the part you can
                       see. Without that the highlight existed and was
                       off-screen, which is the same as not existing. -->
                  <span class="th-preview" class:strong={unreadN > 0} class:draft={!!draft}>{#if previewParts}{#each previewParts as p, pi (pi)}{#if p.hit}<mark class="th-mark">{p.text}</mark>{:else}{p.text}{/if}{/each}{:else if draft}{draft}{:else}{t.lastMsgPreview || 'No preview yet'}{/if}</span>
                </div>
                <!-- WHY THIS ROW IS WHERE IT IS, in words.
                     Ranking that cannot explain itself is ranking the
                     operator stops trusting the first time it is wrong, so
                     the reasons the score was built from are printed on the
                     row that the score lifted. Each is a tone dot plus a
                     phrase — the chip vocabulary line 1 already uses, one
                     step quieter. Only rendered when there is something to
                     say: an ordinary read thread with no money, no job and no
                     blast behind it stays the two-line row it has always
                     been. -->
                {@const why = oneMark ? [] : whyFor(it.reasons, insight?.label)}
                {#if why.length > 0 || due || (insight && !oneMark)}
                  <div class="th-why">
                    <!-- The brain read again, for a NARROW list only (see the
                         container rule): there line 1 is the name alone and
                         the read prints whole down here, instead of "refe…"
                         squeezed beside it. Hidden everywhere else. -->
                    {#if insight && !oneMark}
                      <span class="brain brain-inline" data-kind={insight.kind} class:urgent={insight.urgent}>
                        <span class="brain-dot" aria-hidden="true"></span>
                        <span class="brain-txt">{insight.label}</span>
                      </span>
                    {/if}
                    <!-- THE STAGED TEXT THAT IS NOW DUE, first, because it is
                         the only phrase on this line that is a thing to DO
                         rather than a thing that is true. It is still only a
                         label: opening the thread shows the staged message
                         with its own Send, and a human presses it. -->
                    {#if due}
                      <span class="why" data-tone="amber" title="A staged reminder on this conversation has come due. Nothing sends it but you.">
                        <span class="why-dot" aria-hidden="true"></span>
                        <span class="why-l">Text due: {due}</span>
                      </span>
                    {/if}
                    {#each why as r (r.key)}
                      <span class="why" data-tone={r.tone}>
                        <span class="why-dot" aria-hidden="true"></span>
                        <span class="why-l">{r.label}</span>
                      </span>
                    {/each}
                  </div>
                {/if}
              {/if}
            </div>

            <!-- ZONE 3 — trailing. Fixed, right-aligned, tabular. -->
            <div class="th-trail">
              {#if replyAges[t.id]}
                <!-- Reply-radar age takes the time slot: same string, now
                     urgency-toned, so the row still carries exactly one time. -->
                <span class="th-time" data-tone={replyAges[t.id].tone} title="Waiting {replyAges[t.id].age} for a reply · {fullTs(t.lastMsgAt)}">{replyAges[t.id].age}</span>
              {:else}
                <span class="th-time" title={fullTs(t.lastMsgAt)}>{ts(t.lastMsgAt)}</span>
              {/if}
              <span class="th-marks">
                <!-- The two facts that change what you are ALLOWED to do next
                     lead the marks column, and they are here rather than only
                     in the why-line because COMPACT density has no why-line —
                     a one-line row must still be able to say "do not text
                     this number". Red, and red is spent on nothing else in
                     this column. -->
                {#if it.optedOut}<span class="th-glyph th-glyph-stop" title="Opted out — texts to this number are blocked"><Icon name="close" size={10} /></span>
                {:else if it.unreachable}<span class="th-glyph th-glyph-stop" title="Carrier says this number cannot receive texts"><Icon name="close" size={10} /></span>{/if}
                {#if it.undelivered}<span class="th-glyph th-glyph-stop" title="The last campaign text to this number never arrived"><Icon name="flag" size={10} /></span>{/if}
                {#if t.pinned}<span class="th-glyph th-glyph-pin" title="Pinned"><Icon name="pin" size={10} /></span>{/if}
                {#if snoozed}<span class="th-glyph" title="Snoozed"><Icon name="snooze" size={10} /></span>{/if}
                {#if t.resolved}<span class="th-glyph th-glyph-done" title="Resolved"><Icon name="check" size={10} /></span>{/if}
                <!-- THE COUNT, ONLY WHEN IT COUNTS. "1" beside an unread dot
                     is the dot said twice: the row already carries unread as a
                     600-weight name and a cobalt dot on the avatar, and a
                     figure that can only ever read "1" on most of the list is
                     a third mark saying the same thing. From two up it says
                     something neither of the others can. -->
                {#if unreadN > 1}<span class="th-n" title="{unreadN} unread">{unreadN}</span>{/if}
              </span>
            </div>

            <!-- ACCELERATORS — an opaque overlay sized to the row's own fill.
                 Revealed by hover or keyboard focus; zero layout shift because
                 it sits above zone 3 rather than inside the grid. -->
            <!-- Not built at all on a device that cannot hover. The rail is a
                 MOUSE affordance and only ever was — every button in it is
                 `tabindex="-1"`, so a keyboard has never been able to reach
                 one (it has p/s/d/e/u/b/c/i instead), and the swipe tray is
                 the touch equivalent. It used to render on every row and then
                 be hidden by CSS: ~15 nodes per row, on the device with the
                 least to spare. Fails OPEN — if matchMedia is unavailable,
                 `swipeOn` stays false and the rail is built exactly as before. -->
            <div class="th-acts" aria-hidden="true">
              {#each (swipeOn ? [] : actsFor(t, it)) as a (a.key)}
                <button
                  class="th-act"
                  type="button"
                  tabindex="-1"
                  data-on={actState(a.key, t) ? 'true' : 'false'}
                  disabled={actInert(a.key, t)}
                  title={actTitle(a.key, t)}
                  onclick={(e) => { e.stopPropagation(); accel(a.key, t); }}
                  onpointerdown={(e) => e.stopPropagation()}
                >
                  <Icon name={a.icon} size={12} />
                </button>
              {/each}
            </div>
          </div>
        </div>
      </li>
    {/each}

    <!-- The window's honest edge. Scrolling toward it pulls the next page in
         on its own; the control exists for the reader who is not scrolling —
         a keyboard, a screen reader, or a search that put the row they want
         past the window. It says the real number, never "more". -->
    {#if hiddenN > 0}
      <li class="tl-more">
        <button class="tl-more-btn" type="button" onclick={() => growWindow()}>
          Show {hiddenN} more
        </button>
        <span class="tl-more-n">{shown.length} of {threads.length} shown</span>
      </li>
    {/if}

    {#if loading && threads.length === 0}
      <!-- HONEST LOADING. Seven rows of the real geometry — avatar block, a
           60% line and an 85% line — pulsing on opacity alone (no gradient
           sweep: CARBON has no gradients, and a shimmer is a lie about
           progress anyway). This replaces the empty state, never overlaps it:
           "Inbox zero" while Firestore is still in flight is the one message
           the inbox must never show. -->
      {#each SKELETON_ROWS as k (k)}
        <li class="tl-skel" aria-hidden="true">
          <span class="sk-av"></span>
          <span class="sk-lines">
            <span class="sk-bar a"></span>
            <span class="sk-bar b"></span>
          </span>
        </li>
      {/each}
    {:else if threads.length === 0}
      <li class="tl-empty">
        <span class="tl-empty-ic" aria-hidden="true"><Icon name={emptyCopy.icon} size={18} /></span>
        <p class="tl-empty-title">{emptyCopy.title}</p>
        <p class="tl-empty-sub">{emptyCopy.sub}</p>
        {#if searchActive}
          <!-- NEVER A DEAD END. Searching inside Leads for a name that is a
               client returns "No matches" and, before this, nothing else — the
               operator's own inbox held the answer and the screen said the
               opposite. The count is real (the route counts the term across
               every un-archived thread), so the button is only offered when
               there is genuinely something to go to. -->
          {#if searchAllCount > 0 && onSearchAll}
            <Button variant="primary" size="sm" onclick={() => onSearchAll()}>
              {#snippet icon()}<Icon name="search" size={12} />{/snippet}
              {#snippet children()}Search all conversations ({searchAllCount}){/snippet}
            </Button>
          {/if}
          <Button variant="secondary" size="sm" onclick={() => onClearSearch?.()}>
            {#snippet children()}Clear search{/snippet}
          </Button>
        {:else if showNewCta}
          <Button variant="primary" size="sm" onclick={() => onNewMessage?.()}>
            {#snippet icon()}<Icon name="edit" size={12} />{/snippet}
            {#snippet children()}New message{/snippet}
          </Button>
        {/if}
      </li>
    {/if}
  </ul>

  <!-- Keyboard legend — appears only while the list actually has focus, so
       it teaches the driver and stays invisible to everyone else. -->
  <p class="tl-legend" aria-hidden="true">
    <span><kbd>j</kbd><kbd>k</kbd> move</span>
    <span><kbd>↵</kbd> open</span>
    <span><kbd>x</kbd> select</span>
    <span><kbd>⇧J</kbd> tick + move</span>
    <span><kbd>a</kbd> all</span>
    <span><kbd>u</kbd> read</span>
    <span><kbd>b</kbd> book</span>
    <span><kbd>c</kbd> confirm</span>
    <span><kbd>i</kbd> record</span>
    <span><kbd>p</kbd> pin</span>
    <span><kbd>s</kbd> snooze</span>
    <span><kbd>d</kbd> resolve</span>
    <span><kbd>e</kbd> archive</span>
    <!-- The four bulk verbs have ALWAYS hijacked to the whole selection while
         one is live (see `accel`) — the legend just never said so, and a key
         that silently resolves forty threads instead of one is the kind of
         surprise that stops an operator using the keyboard at all. -->
    {#if bulkMode}<span class="tl-legend-note">p s d e act on all {selectedIds.size}</span>{/if}
  </p>
</Panel>

<!-- The held thread's menu — one for the list, filled by whichever row was held. -->
{#if swipeReady}
  <ActionMenu bind:this={ctxMenu} headless items={ctxItems} label="Thread actions" />
{/if}

<style>
  /* Panel plumbing — the pane fills whatever the deck cell has left after
     the reply-radar lanes (flex, not height:100%, so the radar above never
     pushes the pane past the track); the list scrolls inside. */
  :global(.pane-threads) { flex: 1; min-height: 0; padding: var(--s-4) !important; }
  :global(.pane-threads .panel-head) {
    align-items: center;
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  :global(.pane-threads .panel-body) {
    flex: 1;
    min-height: 0;
    gap: var(--s-2);
  }

  /* ───────── Pane header — folder identity + quiet tools ───────── */
  .tl-id { display: inline-flex; align-items: baseline; gap: 7px; min-width: 0; }
  .tl-folder {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
  }
  .tl-count {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .tl-actions { display: inline-flex; align-items: center; gap: 2px; }
  /* Tools are ghosts — no boxes stacked inside the pane's box. */
  .tl-tool {
    appearance: none;
    width: 28px; height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: var(--ink-3);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .tl-tool:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  .tl-tool:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  /* Selection mode is a held state — cobalt ink, no filled chip. */
  .tl-tool.on { color: var(--cwc-cobalt-2); background: var(--accent-fill); }
  .tl-sort {
    appearance: none;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 5px 6px;
    height: 28px;
    cursor: pointer;
    color-scheme: light;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .tl-sort:hover { color: var(--ink-0); border-color: var(--line); }
  .tl-sort:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

  /* ───────── Bulk bar — a hairline-ruled command line, not a cobalt box. */
  .bulk-bar {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    flex-wrap: wrap;
    padding: 7px 0 9px;
    border-bottom: 1px solid var(--line);
  }
  .bulk-count {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .bulk-acts { display: inline-flex; gap: 2px; flex-wrap: wrap; margin-left: auto; }
  .bulk-btn {
    appearance: none;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 4px 8px;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  /* `:not(:disabled)` rather than a second rule undoing the first: a button
     that lights up under the cursor and then does nothing is a lie. */
  .bulk-btn:not(:disabled):hover { background: rgba(15, 23, 42, 0.072); color: var(--ink-0); }
  .bulk-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .bulk-btn.ghost { color: var(--ink-3); }
  /* Resolve leads: the verb the wave is actually worked with. Ink weight and
     the cobalt the count already wears — no fill, no box, CARBON's own way of
     saying "this one first". */
  .bulk-btn.primary { color: var(--cwc-cobalt-2); font-weight: 600; }
  /* "All 40" is the entry point when nothing is ticked yet, so it reads as a
     control rather than an afterthought. */
  .bulk-btn.all { color: var(--ink-1); }
  /* Present but inert until there is something to act on. Dimmed, not hidden:
     a bar whose contents shuffle as you use it has to be re-read every time. */
  .bulk-btn:disabled { opacity: 0.4; cursor: default; }
  .bulk-count.idle { color: var(--ink-3); font-weight: 500; }

  /* ═══════════ Thread rows ═══════════
     Flat editorial rows on the pane surface: hairline separators, a flat
     hover fill, and a cobalt selection rail on the open row. No per-row
     card, no vertical rules, no radius fighting the separators. */
  .tl-list {
    /* Measured by its own width, not the window's: on the three-pane desk
       the list is ~300px inside a 1440px screen. */
    container: tl / inline-size;
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    flex: 1;
    min-height: 0;
    /* Keyboard walking must never park a row half-under the pane edge. */
    scroll-padding-block: 8px;
  }
  .tl-list > li + li { border-top: 1px solid var(--line); }
  /* A group rule already carries the separation — don't double it. */
  .tl-list > li + li.has-group { border-top: none; }

  /* Group rule — one quiet line, count right. Only rendered when the list
     is genuinely mixed (pinned + not), never as decoration. */
  .tl-group {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin: 0;
    padding: 10px 4px 5px 10px;
    border-bottom: 1px solid var(--line);
  }
  .tl-group-l { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); }
  .tl-group-n {
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3);
    font-variant-numeric: tabular-nums; font-feature-settings: "tnum";
  }

  .thread {
    position: relative;
    display: grid;
    /* Zone 3 carries a 50px floor so times/counts stack into a real column
       across every row (the spec's shared vertical grid) but still grows for
       a pin + snooze + count run instead of clipping. */
    grid-template-columns: 14px 34px minmax(0, 1fr) minmax(50px, max-content);
    align-items: center;
    column-gap: 10px;
    padding: 11px 4px 11px 10px;
    cursor: pointer;
    /* kind accent — tints the avatar only; the rail is selection state. */
    --kind: var(--ink-3);
    /* The row's own fill is a variable so the accelerator overlay can wear
       the exact same value and disappear into the row. */
    --row-fill: transparent;
    background: var(--row-fill);
    transition: background var(--d-fast) var(--ease-out);
  }
  /* PRESSED BELONGS TO THE POINTER, NOT TO THE VIEWPORT. Unconditional, and
     it must stay unconditional: the hover fill below is correctly gated on
     (hover: hover), so this is the ONLY response a finger gets — and the row
     is also the long-press target, where the entire 480ms hold has to read as
     a hold rather than as nothing followed by a menu. */
  .thread:active { --row-fill: rgba(15, 23, 42, 0.09); }
  .thread.selected:active { --row-fill: var(--accent-fill); }
  .thread[data-kind="client"]  { --kind: var(--cwc-cobalt-2); }
  .thread[data-kind="lead"]    { --kind: var(--amber); }
  .thread[data-kind="unknown"] { --kind: var(--ink-2); }
  @media (hover: hover) {
    .thread:hover { --row-fill: rgba(15, 23, 42, 0.042); }
    .thread.active:hover { --row-fill: rgba(15, 23, 42, 0.084); }
  }
  .thread:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  /* Selected-row anchor: 2px cobalt rail + one background step, held for as
     long as the conversation is open. */
  .thread.active { --row-fill: rgba(15, 23, 42, 0.066); }
  .thread.active .thread-rail { background: var(--cwc-cobalt); }
  .thread.active .th-name { color: var(--ink-0); }
  /* Ticked rows win over open rows — the selection is the current verb. */
  .thread.selected,
  .thread.selected:hover { --row-fill: var(--accent-fill); }
  .thread-rail {
    position: absolute;
    left: 0; top: 7px; bottom: 7px;
    width: 2px;
    border-radius: 2px;
    background: transparent;
    transition: background var(--d-fast) var(--ease-out);
  }
  .thread.selected .thread-rail { background: var(--cwc-cobalt-2); }

  /* Checkbox holds its 14px column at all times — revealing it must never
     shift the row. */
  .th-check {
    width: 14px; height: 14px;
    accent-color: var(--accent);
    cursor: pointer;
    opacity: 0;
    /* Anchors the phone hit area below. Costs nothing here. */
    position: relative;
    transition: opacity var(--d-fast) var(--ease-out);
  }
  .thread:hover .th-check,
  .thread:focus-visible .th-check,
  .tl-list.picking .th-check,
  .thread.selected .th-check { opacity: 1; }

  .avatar {
    position: relative;
    width: 34px; height: 34px;
    border-radius: var(--r-md);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-weight: 600;
    font-size: var(--t-xs);
    letter-spacing: 0;
    color: var(--kind);
    background: rgba(15, 23, 42, 0.054);
    border: 1px solid var(--line);
    flex-shrink: 0;
  }
  .avatar-dot {
    position: absolute;
    top: -3px; right: -3px;
    width: 8px; height: 8px;
    border-radius: 50%;
    background: var(--cwc-cobalt);
    border: 2px solid var(--panel-fill);
  }

  /* ── Zone 2: facts. Every child carries a truncation rail. ── */
  .th-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .th-line1 {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  /* --t-base, not a 13px literal: the customer's name is what the row is
     about, and 13px is on no rung of the ramp — it did not move with either
     large-display step and it would not have moved with the phone step. */
  /* The name does not shrink. It grows (pushing the reason to the right edge
     on a wide row) but never gives width back, so an overflowing line comes
     entirely out of the reason, whose label ellipsizes. A shrink RATIO could
     not do this: flexbox splits overflow proportionally, so the name always
     lost a few pixels however heavily the reason was weighted — measured at
     320px, seven of eleven names still truncated at a 4:1 ratio.
     The max-width is the guard for a genuinely enormous name: it still
     ellipsizes, and the 18px it leaves is the reason's 6px tone dot plus its
     gap, so triage colour survives even when its words cannot. */
  .th-name {
    flex: 1 0 auto;
    min-width: 0;
    max-width: calc(100% - 18px);
    font-size: var(--t-base);
    font-weight: 500;
    color: var(--ink-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .thread.unread .th-name { font-weight: 600; color: var(--ink-0); }

  /* The brain read — ONE chip vocabulary for every intent: a semantic dot
     plus a label that truncates. Labels can run long ("Thu Jul 31 · 9:30am")
     so the unit shrinks and ellipses rather than crushing the name. */
  .brain {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 58%;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-2);
    --tone: var(--cwc-cobalt-2);
  }
  .brain-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
  }
  .brain-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .brain-note {
    width: 5px; height: 5px;
    border-radius: 50%;
    background: var(--ink-2);
    display: inline-block;
    flex: none;
  }
  /* Semantic tone lives in the dot alone — the label stays ink. */
  .brain[data-kind="reschedule"],
  .brain[data-kind="cancel"]    { --tone: var(--amber); }
  .brain[data-kind="eta"]       { --tone: var(--amber); }
  .brain[data-kind="complaint"] { --tone: var(--red); }
  .brain[data-kind="damage"]    { --tone: var(--red); }
  .brain[data-kind="reply"]     { --tone: var(--red); }
  .brain[data-kind="referral"]  { --tone: var(--amber); }
  .brain[data-kind="payment"]   { --tone: var(--green); }
  .brain[data-kind="praise"]    { --tone: var(--green); }
  .brain[data-kind="new"]       { --tone: var(--ink-3); }
  /* The second ask whispers. It keeps the semantic dot — that IS the signal,
     and it is the one thing that makes "reschedule + damage" readable at a
     glance — but the label drops to ink-3 and the dot to 5px, so the row
     still has exactly one loud read on it. The extra 3px is the air a boxless
     mark needs (line-1 gap 7px + 3 = the deck's 10px rule for dot+label
     units); without it two chips read as one phrase. */
  /* `.brain.brain-2`, not `.brain-2`: the second chip IS a `.brain`, and the
     phone block below re-caps `.brain` at 52%. One class of extra weight
     means the whisper keeps its own cap even where `:has()` is unsupported
     and the pairing rules underneath never apply. */
  .brain.brain-2 {
    max-width: 34%;
    margin-left: 3px;
    color: var(--ink-3);
    font-weight: 500;
  }
  .brain-2 .brain-dot { width: 5px; height: 5px; }
  /* Two chips share the line — the primary yields half its cap so the name
     never gets crushed to make room for the quieter read. */
  .th-line1:has(.brain-2) .brain { max-width: 40%; }
  .th-line1:has(.brain-2) .brain-2 { max-width: 34%; }

  /* Damage and urgency are the only reads that raise the label — in WEIGHT
     and ink, not in red letters: the red dot beside it is the tone (G3), and
     a column of red words down the inbox read as an error log. Never on the
     second chip: the primary read owns the row's one loud voice. */
  .brain[data-kind="damage"]:not(.brain-2) .brain-txt,
  .brain.urgent .brain-txt { color: var(--ink-0); font-weight: 600; }
  .brain.urgent .brain-dot { animation: brainPulse 1.8s ease-in-out 3; }
  @keyframes brainPulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }

  .th-line2 {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .dir-you { flex-shrink: 0; color: var(--ink-3); font-weight: 500; }
  .th-preview {
    min-width: 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .th-preview.strong { color: var(--ink-2); }
  /* An unsent reply on line 2. The marker takes the direction arrow's slot —
     the arrow says who spoke last, and when there are words of yours sitting
     unsent that is no longer the useful fact — and the draft text stands one
     ink step up from the customer's preview it replaces, because it is yours
     and it is not finished. */
  .th-draft {
    font-size: var(--t-xs);
    color: var(--ink-2);
  }
  .th-preview.draft { color: var(--ink-2); }

  /* ── Where the search hit ──
     A qualifier and the customer's own words, with the term marked. The
     qualifier is a word, not an icon: 'message' and 'number' are the two
     fields a row cannot already be showing, and two words are cheaper to read
     than two glyphs nobody has seen before. Sits at the why-line's weight
     (11.5/12px, ink-3 label) because it is the same KIND of thing — the row
     explaining itself — and it truncates like everything else in zone 2.

     The mark is --accent-fill and nothing else. A <mark> left to the UA is
     the one yellow in the app, and a highlight that changes the ink weight
     would fight the 600 the name wears for unread. */
  .th-hit { display: flex; align-items: center; gap: 6px; min-width: 0; margin: 0; }
  .th-hit-k { flex: none; font-size: var(--t-label); font-weight: 600; color: var(--ink-3); }
  .th-hit-t {
    min-width: 0;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .th-mark {
    background: var(--accent-fill);
    color: var(--ink-0);
    border-radius: var(--r-sm);
    padding: 0 1px;
  }
  /* AWAITING US vs AWAITING THEM is carried by the direction arrow's own ink
     step (in = ink-2, out = ink-3) plus the reply-radar tone on the time, and
     deliberately NOT by a third colour: an amber arrow on every inbound row
     would put amber on most of the list, and a tone that is everywhere is a
     tone that says nothing. The titles above name both states out loud for a
     pointer and a screen reader.

     ── The why-line ──
     The row's third line, and the only one that is not the customer's own
     words: the reasons the ranking lifted this thread. Same dot+label unit as
     the brain chip, one step quieter (11.5px, ink-3 label), because the read
     on line 1 owns the row's loud voice. Everything truncates — three facts
     have to survive a 320px pane without wrapping a phrase. */
  .th-why {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
    overflow: hidden;
    margin-top: 1px;
  }
  /* The reason is the only thing on the line that yields — see .th-name. It
     used to share the loss: "Sharon Kowalski" needed 119px, got 118, and read
     "Sharon Kowals…" beside a reason that kept all 129 of its pixels. The name
     is who the row is about; the reason is a label about them. */
  .why {
    flex: 0 1 auto;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    --tone: var(--ink-3);
    white-space: nowrap;
  }
  .why-dot {
    width: 5px; height: 5px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
  }
  .why-l { min-width: 0; overflow: hidden; text-overflow: ellipsis; }

  /* A NARROW LIST SAYS ONE THING WHOLE. On the desk the list column is
     ~300px, and every row tried to fit two reads on line 1 and three
     reasons under the preview — "refe…", "damag… wai… jo…", "wai… want…
     ow…": fragments of facts, the worst of both. Under 420px the second
     read and every reason after the first wait for a wider list, and the
     one that stays has room to print. */
  .brain.brain-inline { display: none; }
  @container tl (max-width: 420px) {
    /* Line 1 is the name; the read moves down beside the first reason, and
       prints whole. One reason after it, which yields (ellipsis) first. */
    .th-line1 .brain { display: none; }
    .brain.brain-inline { display: inline-flex; max-width: none; flex: none; }
    .th-why > .why ~ .why { display: none; }
    /* With the read printed here, it is the line's one fact. A reason
       squeezed in after it printed as "w…" or "waitin…" (the wait is the
       row's toned time anyway), or repeated it: "damage · damage re…". */
    .th-why > .brain-inline ~ .why { display: none; }
  }
  .why[data-tone="accent"]  { --tone: var(--cwc-cobalt-2); }
  .why[data-tone="amber"]   { --tone: var(--amber); }
  /* Red raises the label as well as the dot — "opted out" and "didn't
     arrive" change what the operator may do next — but it raises it to full
     ink and weight, not to red letters. The dot is the colour. */
  .why[data-tone="red"]     { --tone: var(--red); color: var(--ink-0); font-weight: 600; }

  /* ── The compact row's ONE mark ──
     Same unit, promoted. It stands in the brain chip's slot on line 1, so it
     takes the brain chip's weight (12px, ink-2, a 6px dot) rather than the
     why-line's whisper: at compact density this is not a footnote under the
     row's loud voice, it IS the row's loud voice. Capped exactly like the
     brain so a long phrase shortens itself rather than eating the name, and
     the red tone rule above still wins on specificity — "opted out" must not
     be quieted by sharing a line with the name. */
  .why-lead { font-size: var(--t-label); color: var(--ink-2); max-width: 58%; }
  .why-lead .why-dot { width: 6px; height: 6px; }

  /* ── Zone 3: trailing. Fixed, right-aligned, never wraps. ── */
  .th-trail {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    padding-left: 4px;
  }
  .th-time {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  /* Reply-radar urgency: the wait steps up in ink and weight as it ages —
     not in colour. An amber "2h" and a red "5h" were coloured numbers, and
     the row's own dot already says a reply is owed. */
  .th-time[data-tone="green"] { color: var(--ink-3); }
  .th-time[data-tone="amber"] { color: var(--ink-1); font-weight: 600; }
  .th-time[data-tone="red"]   { color: var(--ink-0); font-weight: 600; }
  .th-marks { display: inline-flex; align-items: center; gap: 5px; min-height: 14px; }
  .th-glyph { color: var(--ink-3); display: inline-flex; }
  .th-glyph-pin { color: var(--cwc-cobalt-2); }
  .th-glyph-done { color: var(--green); }
  /* Blocked, unreachable, or never arrived. The only red in this column. */
  .th-glyph-stop { color: var(--red); }
  /* Unread count — an ink figure in the accent, not a filled badge. The
     avatar's cobalt dot already carries "unread"; this says how many. */
  .th-n {
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }

  /* ── Accelerator rail ──
     Absolute, so the three zones never move. Opaque panel fill + the row's
     own --row-fill as an inset flood = it wears the exact colour of the row
     it covers, with no gradient mask and no ghosting. */
  .th-acts {
    position: absolute;
    top: 4px; bottom: 4px; right: 3px;
    display: flex;
    align-items: center;
    gap: 1px;
    padding-left: 12px;
    border-radius: var(--r-md);
    background: var(--panel-fill);
    box-shadow: inset 0 0 0 999px var(--row-fill);
    opacity: 0;
    visibility: hidden;
    transition: opacity var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .thread:hover .th-acts { opacity: 1; visibility: visible; }
  }
  .thread:focus-visible .th-acts { opacity: 1; visibility: visible; }
  /* Selection mode owns the verbs — the bulk bar is the surface then. */
  .tl-list.picking .th-acts { display: none; }
  /* Inline icon button — the deck's smallest of three sizes (24 / 28 / 32).
     Comfy and compact now agree instead of differing by 2px. */
  .th-act {
    appearance: none;
    width: 24px; height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: var(--r-sm);
    color: var(--ink-3);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .th-act:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.096); }
  .th-act[data-on="true"] { color: var(--cwc-cobalt-2); }
  .th-act:disabled { opacity: 0.32; cursor: default; }
  .th-act:disabled:hover { color: var(--ink-3); background: transparent; }

  /* ═══════════ Row swipe — the touch triage surface ═══════════
     The hover rail's twin for the primary device. The shell is
     `display: contents` until the gesture is actually live, so on a mouse
     this element is not a box at all and the row keeps the exact geometry it
     has always had — zero desktop surface, by construction.

     The zones sit BEHIND the row and are revealed by it travelling; that is
     why the row has to be opaque here, and why it wears the panel colour with
     the row's own fill flooded over it by an inset shadow (the .th-acts
     trick) instead of as a background. Flat fills, semantic ink, no
     gradients — CARBON holds at the gesture layer too. */
  .th-swipe { display: contents; }
  .th-swipe.on {
    display: block;
    position: relative;
    /* A revealed zone can never bleed past the row's own box. */
    overflow: hidden;
    /* We take the X axis; the browser keeps Y, so a scroll is never fought.
       Declared on the container as well as the row because the gesture's
       listeners live here now, and a touch that lands on a revealed tray
       button has to read the same way as one that lands on the row. */
    touch-action: pan-y;
  }
  /* --row-x / --row-t are written by ui.js's rowSwipe onto `.th-swipe` and
     INHERIT down to here. Deliberately no fallback inside translateX(): with
     --row-x unset the declaration is invalid at computed-value time and
     resolves to `none`, so a resting row carries no transform at all — the
     same discipline the deck's cells use. */
  .th-swipe.on .thread {
    background-color: var(--panel-fill);
    box-shadow: inset 0 0 0 999px var(--row-fill);
    transform: translateX(var(--row-x));
    /* --row-t is 0s while a finger is down (the row tracks the touch), and
       the velocity-projected settle time on release. */
    transition: background var(--d-fast) var(--ease-out),
                grid-template-columns var(--d-norm) var(--ease-out),
                transform var(--row-t, var(--d-norm)) var(--ease-out);
    touch-action: pan-y;
  }
  .th-zones {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: stretch;
    justify-content: space-between;
  }
  .th-zone { display: flex; align-items: stretch; }
  /* Never wider than the commit line, so there is always a resting position
     short of "do it" — even on a 320px phone. The lead side widens only when
     the row actually earned a second control; a one-button tray keeps the
     92px it has always had. */
  .th-zone.lead  { width: min(92px, calc(40% - 12px)); }
  .th-zone.lead.two { width: min(150px, calc(40% - 12px)); }
  .th-zone.trail { width: min(176px, calc(40% - 12px)); }
  .th-zbtn {
    appearance: none;
    flex: 1;
    min-width: 0;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 0 4px;
    background: var(--bg-3);
    border: none;
    border-radius: 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    cursor: pointer;
  }
  .th-zbtn + .th-zbtn { border-left: 1px solid var(--line); }
  .th-zbtn:active { background: var(--bg-2); }
  .th-zl { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* Semantic ink — the verb's meaning, carried by the type, not by a fill. */
  .th-zbtn.pin     { color: var(--cwc-cobalt-2); }
  .th-zbtn.snooze  { color: var(--amber); }
  .th-zbtn.archive { color: var(--red); }
  /* The row's own best verb. It is the constructive one on the tray, so it
     carries the deck's one accent at full strength — and it is the only
     control here whose LABEL changes per row, which is exactly why the label
     is always rendered beside the glyph. */
  .th-zbtn.primary { color: var(--accent); }

  /* ───────── Loading skeleton ─────────
     Row geometry, no content: an avatar block and two bars. Opacity pulse
     only — a gradient shimmer is both off-language and a lie about progress. */
  .tl-skel {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 11px 4px 11px 10px;
    /* Matched to the row it stands in for, not to a round number. A skeleton
       that is 58 while the thing it becomes is 60 means the whole list
       shuffles 2px per row the instant data lands — on twenty rows that is a
       40px lurch at exactly the moment the reader starts reading. The phone
       row's floor is `min-height: 60px` (see .thread in the touch block); the
       desktop row computes to the same 60 from 11+11 padding around a 34px
       avatar, which is why one number covers both. */
    min-height: 60px;
    animation: skPulse 1.5s ease-in-out infinite;
  }
  /* Compact density shortens the real row to 44; the placeholder follows it
     or the same lurch comes back for anyone who works in compact. */
  .tl-list.compact .tl-skel { min-height: 44px; padding-top: 6px; padding-bottom: 6px; }
  .tl-skel:nth-of-type(2) { animation-delay: 0.09s; }
  .tl-skel:nth-of-type(3) { animation-delay: 0.18s; }
  .tl-skel:nth-of-type(4) { animation-delay: 0.27s; }
  .tl-skel:nth-of-type(5) { animation-delay: 0.36s; }
  .tl-skel:nth-of-type(6) { animation-delay: 0.45s; }
  .tl-skel:nth-of-type(7) { animation-delay: 0.54s; }
  .sk-av {
    width: 34px; height: 34px;
    flex: none;
    border-radius: var(--r-md);
    background: var(--bg-2);
  }
  .sk-lines { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 7px; }
  .sk-bar { height: 9px; border-radius: 3px; background: var(--bg-2); }
  .sk-bar.a { width: 60%; }
  .sk-bar.b { width: 85%; }
  @keyframes skPulse { 0%, 100% { opacity: 0.6; } 50% { opacity: 0.25; } }

  /* Compact density — one line, trailing collapses to a single row. */
  .tl-list.compact .thread {
    padding: 7px 4px 7px 10px;
    grid-template-columns: 14px 26px minmax(0, 1fr) minmax(50px, max-content);
  }
  .tl-list.compact .avatar { width: 26px; height: 26px; font-size: var(--t-xs); border-radius: var(--r-sm); }
  .tl-list.compact .th-trail { flex-direction: row; align-items: center; gap: 7px; }
  .tl-list.compact .th-acts { top: 2px; bottom: 2px; }

  /* ───────── Keyboard legend ─────────
     Only while the list holds focus. One hairline-ruled line of ink-3 —
     it teaches the shortcuts to the person already using them. */
  .tl-legend {
    display: none;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 12px;
    margin: 0;
    padding-top: var(--s-2);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
  }
  /* :focus-visible only — a mouse click must not make the panel jump. */
  .tl-list:has(:focus-visible) + .tl-legend { display: flex; }
  .tl-legend span { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  .tl-legend kbd {
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    background: rgba(15, 23, 42, 0.06);
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 0 4px;
    min-width: 15px;
    text-align: center;
  }
  /* The one line in the legend that is a warning rather than a mapping. */
  .tl-legend-note { color: var(--cwc-cobalt-2); font-weight: 600; }

  /* ───────── Empty state ─────────
     The bottom rung of the deck's one empty-state voice. Same structure
     everywhere — glyph, state title, one led sentence, at most one CTA — on a
     three-step scale sized to what the empty thing is:
       LIST   18 · 13px/600 · 12px/500   ← here, and EmailDeck's `.ed-empty`
       PANE   24 · 16px/600 · 12.5px/500 ← `.cv-none`, `.ctx-empty`
       READER 30 · 16px/600 · 12.5px/500 ← `.empty-pane`, `.edr-empty`
     The two lanes share every rung; don't move one without the other. */
  .tl-empty {
    text-align: center;
    padding: var(--s-8) var(--s-4);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--s-2);
    color: var(--ink-2);
  }
  /* No tile — a bordered box inside a bordered pane is double chrome. The
     glyph is a quiet mark, the copy does the work. */
  .tl-empty-ic {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
    opacity: 0.7;
    margin-bottom: 2px;
  }
  /* ───────── The window's edge ─────────
     A hairline row, not a button-shaped thing: the list continues, it just
     has not been drawn yet. Ink-3 count on the right so the honest number is
     always visible even when nobody presses anything. */
  .tl-more {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    padding: 8px 4px 8px 10px;
  }
  .tl-more-btn {
    appearance: none;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: var(--accent);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 4px 6px;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .tl-more-btn:hover { background: var(--bg-3); }
  }
  .tl-more-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .tl-more-n {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }

  .tl-empty-title { font-size: var(--t-base); font-weight: 600; color: var(--ink-0); margin: 0; }
  .tl-empty-sub { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); max-width: 240px; margin: 0 0 var(--s-2); line-height: 1.5; }

  @media (max-width: 900px) {
    .tl-list {
    /* ═══ THE FAB RUNWAY ═════════════════════════════════════════════
       Two cobalt discs float over the bottom-right of every screen — the
       quick-add FAB and the assistant — and they re-base off the tab-bar
       clearance formula on this exact band, which puts them ON TOP of the
       last ~136px of this scroller. Measured on a real 375x812 phone: the
       final rows sit under them and their per-row actions cannot be pressed
       AT ALL. There is nothing to discover here — the row looks normal, the
       tap just goes to the FAB instead, so the operator concludes the row is
       broken.
       The list already ends above the tab bar, so the discs sit 12px and
       80px up from ITS bottom edge; 148px is the taller disc's top plus one
       step of air, i.e. enough runway to scroll any row clear of both. It is
       padding, not margin: the separator hairlines stop at the last real row
       instead of ruling off a band of nothing. */
    padding-bottom: calc(56px + 56px + var(--s-3) * 3);
    }
    /* ── The folder identity, said once ──
       Comms.svelte tried to write this rule and could not: `.tl-id` is scoped
       to THIS component and `.panel-head` to Panel, so a selector in the route
       matched neither and compiled away as dead CSS. The duplicate it was
       written to remove survived, and it is worse than a repeat — the lit
       folder tab two rows up counts the whole FOLDER, while this header counts
       `threads`, the list after the route has applied search and the wave
       filter. Search "snow" in a 42-thread inbox and the two numbers read 42
       and 7, in the same typeface, inches apart. On a phone the tab is always
       visible directly above, so the header cedes the fact to it. Desktop
       keeps both: there the tab rail and the pane header are far enough apart
       to read as the two different questions they answer. */
    .tl-id { display: none; }

    /* Touch: 44px rows and tools.
       THE CHECKBOX LANE — the row used to reserve 22px plus an 11px gap for a
       checkbox that is invisible except in selection mode: 33px of a 360px
       screen, permanently, so that entering edit mode would shift nothing.
       That is a desktop trade (mouse users hover-reveal it) charged to the
       device with the least room. The lane now defaults to a true ZERO and
       opens under `.picking` — and because grid-template-columns animates in
       current engines, entering selection mode SLIDES the content right
       instead of jumping. Fallback where it doesn't: today's instant swap.
       The column gaps are folded into the tracks themselves (a gap belongs to
       the grid, not to a column — it cannot be collapsed with one). */
    .thread {
      min-height: 60px;
      padding: 10px 4px 10px 12px;
      column-gap: 0;
      grid-template-columns: 0px 47px minmax(0, 1fr) minmax(48px, max-content);
      transition: background var(--d-fast) var(--ease-out),
                  grid-template-columns var(--d-norm) var(--ease-out);
      /* A long press must read as a press, not a text selection. */
      -webkit-user-select: none;
      user-select: none;
      -webkit-touch-callout: none;
      -webkit-tap-highlight-color: transparent;
    }
    /* (The system tap flash is suppressed here; the row's own press fill now
       lives OUTSIDE this query — see .thread:active near the base rule. It
       stayed in here for a while and the effect was that a touch screen wider
       than 900px — iPad in landscape, any touchscreen laptop — matched
       neither the hover rule nor this one, so a finger on a 60px inbox row,
       including a 480ms hold, got nothing but the global opacity flicker.) */
    .tl-list.compact .thread { min-height: 44px; grid-template-columns: 0px 39px minmax(0, 1fr) minmax(48px, max-content); }
    /* Selection mode opens the lane: 22px of checkbox + the 11px lead-in the
       avatar track carries for itself. */
    .tl-list.picking .thread { grid-template-columns: 33px 47px minmax(0, 1fr) minmax(48px, max-content); }
    .tl-list.compact.picking .thread { grid-template-columns: 33px 39px minmax(0, 1fr) minmax(48px, max-content); }
    /* Zero-width and clipped until selection mode is on — a checkbox on every
       row reads as a form, and now it costs the rows nothing to say so. */
    .th-check {
      width: 0; height: 22px;
      justify-self: start;
      overflow: hidden;
      opacity: 0;
      transition: width var(--d-norm) var(--ease-out), opacity var(--d-fast) var(--ease-out);
    }
    .tl-list.picking .th-check, .thread.selected .th-check { width: 22px; opacity: 1; overflow: visible; }
    /* THE TAP TARGET. Measured on the live build: 2px × 22px collapsed, and
       22px × 22px once selection mode opens the lane — a thumb target under
       the 44px floor on the one surface that is triaged with a thumb. The
       pad is the DataTable.svelte:502-509 pattern (an invisible ::before,
       the drawn box untouched), and it exists ONLY while the box does: the
       collapsed state keeps `overflow: hidden`, which clips this pseudo, so
       a row that is not in selection mode still gives its whole width to the
       tap that opens the thread. */
    .tl-list.picking .th-check::before,
    .thread.selected .th-check::before {
      content: '';
      position: absolute;
      inset: -13px;
    }
    /* The avatar track carries the 11px that used to be a grid gap. */
    .avatar { width: 36px; height: 36px; justify-self: start; }
    .th-trail { padding-left: 11px; }
    .tl-tool { width: 44px; height: 44px; }
    .tl-sort { height: 44px; }
    /* Hover can't happen here — selection mode is the triage surface, and
       the bulk bar rides the top of the pane so it's always in reach. */
    .th-acts { display: none; }
    .bulk-bar {
      position: sticky;
      top: 0;
      z-index: 3;
      row-gap: 4px;
      padding: 8px 0 9px;
      background: var(--panel-fill);
    }
    .bulk-btn { min-height: 44px; padding: 8px 12px; }
    .bulk-acts { gap: 0; }
    /* The window's edge is a thumb target like everything else. */
    .tl-more { min-height: 44px; padding: 4px 4px 4px 10px; }
    .tl-more-btn { min-height: 44px; padding: 8px 12px; }
    .brain { max-width: 52%; }
    /* Restated inside the query: the rule above is `.brain`, which the second
       chip also is, so without these two the phone would hand the whisper the
       same 52% as the read it sits behind. */
    .th-line1:has(.brain-2) .brain { max-width: 36%; }
    .th-line1:has(.brain-2) .brain-2 { max-width: 30%; }
    /* The compact mark shares the brain's ceiling on a phone for the same
       reason the brain has one: at 375px the name is the identity and must
       never be the thing that ellipses first. */
    .why-lead { max-width: 52%; }
    .tl-legend { display: none !important; }

    /* ═══ THE CARD COMES OFF. ═══
       MEASURED 2026-08-31 on 375x812: this list rendered 309px wide inside a
       375px screen. `.atlas-panel.pane` is a CARD — surface, hairline,
       radius, --s-4 of padding — and it earns every bit of that on a desktop
       three-pane deck, where the walls are what stop the list, the
       conversation and the rail reading as one undifferentiated field. On a
       phone there is one pane. There is nothing to wall it off from, and the
       walls cost 34px of the 375 (padding on both sides plus the two
       hairlines) on top of the 32 the deck was taking — one character in six
       of every preview on the screen.

       So: no card. The list runs edge to edge, the way the phone inbox it is
       imitating does, and the separation that used to come from the card's
       hairline comes from the command band's own border-bottom above it.
       Matched to the route's own full-bleed rule at this exact breakpoint: a
       zero-padding deck around a still-carded pane is the worst of both.
       `!important` throughout because these fight `.atlas-panel.pane` in
       another component's stylesheet, where source order between the two is
       not something either file can promise. */
    :global(.pane-threads) {
      padding: 0 !important;
      background: none !important;
      border: none !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      gap: 0 !important;
    }
    /* The pane header was 77px: 16px of card padding above it, a 44px row of
       tools, 12px of hairline padding under it, and a folder name the LIT
       FOLDER TAB two rows up was already saying. What is left is the 44px
       row and the rule under it. The tools stay — selection mode and the
       sort are the two a phone operator genuinely reaches for — and they
       keep their full 44px targets. */
    /* THE TOOL ROW LEAVES THE PHONE. Three stacked bars sat over the list —
       the app bar, the folder bar, and this row of a select icon, a density
       icon and a sort menu. Sort and Select now live in the folder sheet
       (the button that already names where you are), and density is a desk
       preference: the phone row always carries its preview. */
    :global(.pane-threads .panel-head) {
      display: none !important;
    }
    :global(.pane-threads .panel-body) { gap: 0 !important; }

    /* Two facts, not three — the tablet band (721-900px), where the why-line
       still renders because the width is genuinely there for it. The third
       reason is by construction the lowest one the ranking found, and
       squeezing it to "owes $2…" is worse than a clean handoff: every fact is
       still in the conversation and in the context rail one tap away. Below
       720 this is moot; `oneMark` has already taken the whole line. */
    .th-why > .why:nth-child(n+3) { display: none; }
    .th-why { gap: 10px; }

    /* The gutter that was actually doing the reading work. With the card
       gone the row owns its own lead-in — 14px, the iOS list inset, with the
       safe-area on top of it so a landscape notch never sits on a name. */
    .thread,
    .tl-skel,
    .tl-group {
      padding-left: max(14px, env(safe-area-inset-left, 0px));
      padding-right: max(12px, env(safe-area-inset-right, 0px));
    }
    .tl-more { padding-left: max(14px, env(safe-area-inset-left, 0px)); }
  }

  @media (max-width: 720px) {
    /* The rule that TRIMMED the why-line to two facts used to live here. It
       is gone because the why-line is gone: below this width `oneMark` (see
       the script) gives the row ONE mark, chosen by the ranking that earned
       it, and hiding chips in CSS would still have rendered three of them
       per row on the device with the least to spare — and would still have
       left line 1 showing the brain read when the strongest signal was a
       ranking reason no stylesheet can promote.

       What the mark gets instead is the room the second chip used to take.
       52% was a ceiling sized for TWO units sharing line 1; with one unit on
       it the name still ellipses last, which is the rule that ceiling exists
       to protect. */
    .why-lead, .brain { max-width: 58%; }
  }

  @media (prefers-reduced-motion: reduce) {
    .brain.urgent .brain-dot { animation: none; }
    /* Skeletons stop pulsing and just sit there being honest. */
    .tl-skel { animation: none; opacity: 0.42; }
    /* Finger-tracking stays (it is direct manipulation, not animation) —
       only the release animation goes. */
    .th-swipe.on .thread { transition: none; }
    .thread,
    .thread-rail,
    .th-check,
    .th-acts,
    .th-act,
    .tl-tool,
    .tl-sort,
    .bulk-btn { transition: none; }
  }
</style>
